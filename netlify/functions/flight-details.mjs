// netlify/functions/flight-details.mjs — /api/flight-details
//
// Flights dashboard: each student's flight details (from the student portal
// form) and their uploaded tickets.
//
//   POST { dealIds: [...] }                → { details: { [dealId]: {...} } }
//   GET  ?action=passport-photo&dealId=…   → { url } short-lived link to the
//                                            student's passport photo
//
// Login required, and the caller must have the Flights dashboard
// (flights-access.mjs). Returns passport numbers in full — whoever books the
// flights needs them — so keep this behind that check.
//
// Token: HUBSPOT_TOKEN (contacts + deals read, files).

import { requireFlightsUser, json } from "./_shared/flights-access.mjs";
import { CONTACT_PROPS, DOCS_PROPERTY, toDetails, pickStudentContact, parseDocs } from "./_shared/flight-data.mjs";

const API = "https://api.hubapi.com";
const MAX_DEALS = 1500;

let _fetch = (...a) => fetch(...a);
export function __setFetch(f) { _fetch = f; }

async function hs(path, { method = "GET", body } = {}) {
  const token = process.env.HUBSPOT_TOKEN;
  if (!token) throw new Error("HUBSPOT_TOKEN is not set");
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await _fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, 1100 * (attempt + 1))); continue; }
    if (!res.ok) throw new Error(`HubSpot ${method} ${path.split("?")[0]} → ${res.status}`);
    return res.json();
  }
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function batchRead(objectType, ids, properties) {
  const out = {};
  for (const part of chunk(ids, 100)) {
    const d = await hs(`/crm/v3/objects/${objectType}/batch/read`, {
      method: "POST",
      body: { inputs: part.map((id) => ({ id: String(id) })), properties }
    });
    for (const r of d.results || []) out[String(r.id)] = r.properties || {};
  }
  return out;
}

// deal id → [{ id, labels }]
async function dealContacts(dealIds) {
  const out = {};
  for (const part of chunk(dealIds, 100)) {
    const d = await hs(`/crm/v4/associations/deals/contacts/batch/read`, {
      method: "POST",
      body: { inputs: part.map((id) => ({ id: String(id) })) }
    });
    for (const r of d.results || []) {
      out[String(r.from?.id)] = (r.to || []).map((t) => ({
        id: String(t.toObjectId),
        labels: (t.associationTypes || []).map((a) => a.label).filter(Boolean)
      }));
    }
  }
  return out;
}

// The core lookup, exported for tests: deal ids → details per deal.
export async function loadDetails(dealIds) {
  const ids = [...new Set(dealIds.map(String).filter((id) => /^\d+$/.test(id)))].slice(0, MAX_DEALS);
  if (!ids.length) return {};
  const [assoc, deals] = await Promise.all([
    dealContacts(ids),
    batchRead("deals", ids, ["dealname", DOCS_PROPERTY])
  ]);
  const contactIds = [...new Set(Object.values(assoc).flat().map((a) => a.id))];
  const contacts = contactIds.length ? await batchRead("contacts", contactIds, CONTACT_PROPS) : {};

  const details = {};
  for (const id of ids) {
    const deal = deals[id] || {};
    const studentId = pickStudentContact(assoc[id] || [], contacts, deal.dealname);
    details[id] = {
      student: studentId ? toDetails(studentId, contacts[studentId] || {}) : null,
      documents: parseDocs(deal[DOCS_PROPERTY])
    };
  }
  return details;
}

export default async (req) => {
  const user = await requireFlightsUser(req, "flight-details");
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);

    if (req.method === "GET" && url.searchParams.get("action") === "passport-photo") {
      const dealId = url.searchParams.get("dealId") || "";
      if (!/^\d+$/.test(dealId)) return json({ error: "dealId required" }, 400);
      // Resolve the photo from the deal's own student, never from an id the
      // browser sends, so this can't be pointed at an arbitrary HubSpot file.
      const d = (await loadDetails([dealId]))[dealId];
      if (!d?.student?.hasPassportPhoto) return json({ error: "No passport photo on file for this student." }, 404);
      const c = await batchRead("contacts", [d.student.contactId], ["passport_photo_file_id"]);
      const fileId = c[d.student.contactId]?.passport_photo_file_id;
      const signed = await hs(`/files/v3/files/${encodeURIComponent(fileId)}/signed-url`);
      return json({ url: signed.url });
    }

    if (req.method === "POST") {
      let body;
      try { body = await req.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
      if (!Array.isArray(body?.dealIds)) return json({ error: "dealIds required" }, 400);
      return json({ details: await loadDetails(body.dealIds) });
    }

    return json({ error: "Method not allowed" }, 405);
  } catch (err) {
    console.error("[flight-details]", err.message);
    return json({ error: "Couldn't load flight details from HubSpot." }, 502);
  }
};

export const config = { path: "/api/flight-details" };
