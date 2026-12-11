// Flight details form — VISAS, FLIGHTS & INSURANCE tab.
//
// GET  ?dealId&portalId&programName&programTuition
//      → { status: "complete" | "incomplete" | "unavailable", details, options, ... }
//      Also drives the "flight details needed" alert on the portal home.
// POST same query string, JSON body = the form
//      → { success: true } or 400 { errors: { field: message } }
//
// Whose record: the contact labelled Student on the selected enrolment (deal),
// so a parent can fill it in on the student's behalf. Identity comes from the
// session token; the deal id from the browser is only honoured when it's one
// of the caller's own deals (resolveEnrolmentsForEmail enforces that).
//
// POST ...&action=scan, body { passportPhoto } → { status, reason, surname,
//      givenNames, dateOfBirth, passportNumber, passportExpiry } — runs the
//      AI check on a photo the student has just picked, before saving, so the
//      form can fill those fields in. Saves nothing.
// GET  ...&view=passport-photo → { url } short-lived signed link to the
//      student's passport photo (HubSpot private file).
//
// The passport number is never returned in full — see maskPassport().
// The passport photo is uploaded to HubSpot Files as PRIVATE, its id stored on
// the contact, and a note with it attached is added to the contact timeline so
// staff can see it in HubSpot. Requires the private app's `files` scope.
//
// While it uploads, an AI check (_shared/passport-check.js) confirms the file
// is a passport bio page and sets passport_photo_status to verified/rejected.
// If the check can't finish in time it stays pending_review and
// check-passport-photos.js (scheduled) picks it up.
//
// Requires the new HubSpot contact properties listed in FLIGHT-DETAILS.md.

import { authenticate, authError } from "./_shared/auth.js";
import { hubspotHeaders, resolveEnrolmentsForEmail, fetchContactsForDeal } from "./_shared/deal.js";
import { checkPassportPhoto, scanPassportPhoto } from "./_shared/passport-check.js";
import {
  P, READ_PROPERTIES, MEAL_OPTIONS, SEAT_OPTIONS, SEX_OPTIONS, TITLE_OPTIONS, MAX_FREQUENT_FLYER,
  toClient, fromClient, pickStudentContact, decodePhoto, overallStatus
} from "./_shared/flight-details.js";

const PHOTO_FOLDER = "/student-portal/passports";

const json = (statusCode, payload) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(payload)
});

const OPTIONS = {
  meals: MEAL_OPTIONS.map(([value, label]) => ({ value, label })),
  seats: SEAT_OPTIONS.map(([value, label]) => ({ value, label })),
  sex: SEX_OPTIONS,
  titles: TITLE_OPTIONS,
  maxFrequentFlyer: MAX_FREQUENT_FLYER
};

export async function handler(event) {
  const method = event.httpMethod || "GET";
  if (method !== "GET" && method !== "POST") return json(405, { error: "Method not allowed" });

  let identity;
  try { identity = await authenticate(event); } catch (e) { return authError(e); }

  // Scan-only: needs a signed-in user but no HubSpot lookups, which keeps it
  // fast. Nothing is stored; the photo is checked again when the form is saved.
  if (method === "POST" && (event.queryStringParameters || {}).action === "scan") {
    let body;
    try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Invalid JSON body" }); }
    const photo = decodePhoto(body.passportPhoto);
    if (photo.error) return json(400, { error: photo.error });
    const scan = await scanPassportPhoto({ mime: photo.mime, base64: photo.buffer.toString("base64") }, { timeoutMs: 8500 });
    if (!scan) return json(200, { status: null });
    const { result, ...fields } = scan;
    return json(200, { status: result.status, reason: result.reason, ...fields });
  }

  if (!process.env.HUBSPOT_API_KEY) return json(500, { error: "HubSpot is not configured" });

  try {
    const params = event.queryStringParameters || {};
    const headers = hubspotHeaders();

    const resolved = await resolveEnrolmentsForEmail(identity.email, {
      requestedDealId: params.dealId,
      program: {
        portalId: params.portalId,
        programName: params.programName,
        programTuition: params.programTuition
      },
      headers
    });

    // Staff (admin_role) viewing a trip have no enrolment of their own. Don't
    // show them the alert, and never let them write to their own record.
    if (!resolved.contactId || (!resolved.selected && identity.role)) {
      return method === "GET"
        ? json(200, { status: "unavailable", options: OPTIONS })
        : json(403, { error: "There's no enrolment on this account to save flight details against." });
    }

    let contacts = [];
    if (resolved.selected) contacts = await fetchContactsForDeal(resolved.selected.id, headers);
    const target = pickStudentContact(contacts, { contactId: resolved.contactId });

    if (target.error) {
      return method === "GET"
        ? json(200, { status: "unavailable", message: target.error, options: OPTIONS })
        : json(409, { error: target.error });
    }

    const existing = await readContact(target.contactId, headers);
    const studentName = `${existing.firstname || ""} ${existing.lastname || ""}`.trim();

    if (method === "GET" && params.view === "passport-photo") {
      const id = String(existing[P.passportPhotoFileId] || "").trim();
      if (!id) return json(404, { error: "No passport photo on file." });
      const r = await fetch(`https://api.hubapi.com/files/v3/files/${encodeURIComponent(id)}/signed-url`, { headers });
      if (!r.ok) return json(502, { error: "Couldn't open the passport photo." });
      const d = await r.json();
      return json(200, { url: d.url });
    }

    if (method === "GET") {
      const details = toClient(existing);
      return json(200, {
        status: overallStatus(details),
        onBehalf: target.onBehalf,
        studentName,
        details,
        options: OPTIONS
      });
    }

    let body;
    try { body = JSON.parse(event.body || "{}"); }
    catch { return json(400, { error: "Invalid JSON body" }); }

    const { properties, errors } = fromClient(body, existing);
    let photo = null;
    if (body.passportPhoto) {
      photo = decodePhoto(body.passportPhoto);
      if (photo.error) errors.passportPhoto = photo.error;
    }
    if (Object.keys(errors).length) return json(400, { errors });

    if (photo) {
      // Upload and AI check run side by side to stay inside the function's
      // 10-second limit.
      const [fileId, verdict] = await Promise.all([
        uploadPassportPhoto(photo, target.contactId, studentName),
        checkPassportPhoto({ mime: photo.mime, base64: photo.buffer.toString("base64") }, { timeoutMs: 6000 })
      ]);
      if (!fileId) {
        return json(502, { errors: { passportPhoto: "We couldn't upload the photo just now. Please try again." } });
      }
      properties[P.passportPhotoFileId] = fileId;
      if (verdict) {
        properties[P.photoStatus] = verdict.status;
        properties[P.photoRejectReason] = verdict.reason;
      }
      // Best effort: staff see it on the contact timeline. The property above
      // is the source of truth, so a failed note doesn't fail the save.
      await attachNote(target.contactId, fileId, headers);
    }

    const res = await fetch(`https://api.hubapi.com/crm/v3/objects/contacts/${encodeURIComponent(target.contactId)}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ properties })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      // Most likely cause on first deploy: a new property hasn't been created.
      console.error("[flight-details] HubSpot update failed", res.status, text.slice(0, 500));
      return json(502, { error: "We couldn't save your details just now. Please try again, or contact the Pacific Discovery team." });
    }

    return json(200, {
      success: true,
      submittedAt: properties[P.submittedAt],
      photoStatus: properties[P.photoStatus] || existing[P.photoStatus] || null
    });
  } catch (err) {
    console.error("[flight-details]", err?.message || err);
    return json(500, { error: "Something went wrong loading your flight details." });
  }
}

async function readContact(contactId, headers) {
  const qs = READ_PROPERTIES.map(p => `properties=${encodeURIComponent(p)}`).join("&");
  const res = await fetch(`https://api.hubapi.com/crm/v3/objects/contacts/${encodeURIComponent(contactId)}?${qs}`, { headers });
  if (!res.ok) throw new Error(`HubSpot contact read failed: HTTP ${res.status}`);
  const data = await res.json();
  return data.properties || {};
}

async function uploadPassportPhoto(photo, contactId, studentName) {
  const safeName = (studentName || "student").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "student";
  const fileName = `passport-${safeName}-${contactId}-${Date.now()}.${photo.ext}`;
  const form = new FormData();
  form.append("file", new Blob([photo.buffer], { type: photo.mime }), fileName);
  form.append("fileName", fileName);
  form.append("folderPath", PHOTO_FOLDER);
  form.append("options", JSON.stringify({ access: "PRIVATE", overwrite: false, duplicateValidationStrategy: "NONE" }));
  const res = await fetch("https://api.hubapi.com/files/v3/files", {
    method: "POST",
    // No Content-Type: fetch sets the multipart boundary itself.
    headers: { Authorization: `Bearer ${process.env.HUBSPOT_API_KEY}` },
    body: form
  });
  if (!res.ok) {
    console.error("[flight-details] passport upload failed", res.status, (await res.text().catch(() => "")).slice(0, 500));
    return null;
  }
  const data = await res.json();
  return data.id ? String(data.id) : null;
}

async function attachNote(contactId, fileId, headers) {
  try {
    const res = await fetch("https://api.hubapi.com/crm/v3/objects/notes", {
      method: "POST",
      headers,
      body: JSON.stringify({
        properties: {
          hs_timestamp: new Date().toISOString(),
          hs_note_body: "Passport photo uploaded via the student portal (flight details form).",
          hs_attachment_ids: fileId
        },
        // 202 = note → contact (HubSpot-defined)
        associations: [{ to: { id: contactId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] }]
      })
    });
    if (!res.ok) console.warn("[flight-details] note create failed", res.status);
  } catch (e) {
    console.warn("[flight-details] note create threw", e?.message || e);
  }
}
