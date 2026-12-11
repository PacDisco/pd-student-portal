// netlify/functions/flight-documents.mjs — /api/flight-documents
//
// Tickets and itineraries the travel agent uploads from the Flights dashboard.
// They appear in the student portal's VISAS, FLIGHTS & INSURANCE tab for that
// enrolment.
//
//   POST { action: "upload", dealId, filename, mimeType, data(base64) }
//        → { documents }   file saved PRIVATE in HubSpot Files (/flights/tickets),
//                          listed on the deal's `flight_documents`, and attached
//                          to a note on the deal so it's visible in HubSpot too.
//   POST { action: "remove", dealId, fileId } → { documents }
//        Takes it off the deal's list (the student no longer sees it). The file
//        and the HubSpot note stay, as a record.
//   GET  ?action=open&dealId=…&fileId=… → { url } short-lived download link.
//        Only for a file listed on that deal.
//
// Login required + Flights dashboard access (flights-access.mjs).
// Token: HUBSPOT_TOKEN (deals read/write, notes, files).

import { requireFlightsUser, json } from "./_shared/flights-access.mjs";
import { DOCS_PROPERTY, DOCS_FOLDER, MAX_DOCS_PER_DEAL, parseDocs, serializeDocs, addDoc, removeDoc, decodeUpload } from "./_shared/flight-data.mjs";

const API = "https://api.hubapi.com";

let _fetch = (...a) => fetch(...a);
export function __setFetch(f) { _fetch = f; }

async function hs(path, { method = "GET", body, form } = {}) {
  const token = process.env.HUBSPOT_TOKEN;
  if (!token) throw new Error("HUBSPOT_TOKEN is not set");
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await _fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: form || (body ? JSON.stringify(body) : undefined)
    });
    if (res.status === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, 1100 * (attempt + 1))); continue; }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`HubSpot ${method} ${path.split("?")[0]} → ${res.status} ${detail.slice(0, 200)}`);
    }
    return res.status === 204 ? {} : res.json();
  }
}

async function readDocs(dealId) {
  const d = await hs(`/crm/v3/objects/deals/${encodeURIComponent(dealId)}?properties=${DOCS_PROPERTY},dealname`);
  return { docs: parseDocs(d.properties?.[DOCS_PROPERTY]), dealname: d.properties?.dealname || "" };
}

async function writeDocs(dealId, docs) {
  await hs(`/crm/v3/objects/deals/${encodeURIComponent(dealId)}`, {
    method: "PATCH",
    body: { properties: { [DOCS_PROPERTY]: serializeDocs(docs) } }
  });
}

async function uploadToHubSpot(file, dealId) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `${dealId}-${stamp}-${file.name}`;
  const form = new FormData();
  form.append("file", new Blob([file.buffer], { type: file.mime }), fileName);
  form.append("fileName", fileName);
  form.append("folderPath", DOCS_FOLDER);
  form.append("options", JSON.stringify({ access: "PRIVATE", overwrite: false, duplicateValidationStrategy: "NONE" }));
  const d = await hs("/files/v3/files", { method: "POST", form });
  if (!d.id) throw new Error("HubSpot didn't return a file id");
  return String(d.id);
}

async function noteOnDeal(dealId, fileId, name, actor) {
  try {
    await hs("/crm/v3/objects/notes", {
      method: "POST",
      body: {
        properties: {
          hs_timestamp: new Date().toISOString(),
          hs_note_body: `Flight ticket/itinerary uploaded from the Flights dashboard by ${actor}: ${name}. Visible to the student in the portal.`,
          hs_attachment_ids: fileId
        },
        // 214 = note → deal (HubSpot-defined)
        associations: [{ to: { id: dealId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }] }]
      }
    });
  } catch (e) {
    console.warn("[flight-documents] note failed:", e.message);   // the deal list is the source of truth
  }
}

export async function handleUpload(body, actor) {
  const dealId = String(body.dealId || "");
  if (!/^\d+$/.test(dealId)) return json({ error: "dealId required" }, 400);
  const file = decodeUpload(body);
  if (file.error) return json({ error: file.error }, 400);

  const { docs } = await readDocs(dealId);
  if (docs.length >= MAX_DOCS_PER_DEAL) return json({ error: `This student already has ${MAX_DOCS_PER_DEAL} documents. Remove some first.` }, 400);

  const id = await uploadToHubSpot(file, dealId);
  // Re-read just before writing, to keep a document another upload added in
  // the meantime (the page uploads one file at a time, but two people might not).
  const fresh = (await readDocs(dealId)).docs;
  const next = addDoc(fresh, {
    id, name: file.name, mime: file.mime, size: file.buffer.length,
    uploadedAt: new Date().toISOString(), uploadedBy: actor
  });
  await writeDocs(dealId, next);
  await noteOnDeal(dealId, id, file.name, actor);
  return json({ documents: next });
}

export async function handleRemove(body) {
  const dealId = String(body.dealId || "");
  const fileId = String(body.fileId || "");
  if (!/^\d+$/.test(dealId) || !fileId) return json({ error: "dealId and fileId required" }, 400);
  const { docs } = await readDocs(dealId);
  const next = removeDoc(docs, fileId);
  if (next.length !== docs.length) await writeDocs(dealId, next);
  return json({ documents: next });
}

export async function handleOpen(params) {
  const dealId = params.get("dealId") || "";
  const fileId = params.get("fileId") || "";
  if (!/^\d+$/.test(dealId) || !fileId) return json({ error: "dealId and fileId required" }, 400);
  const { docs } = await readDocs(dealId);
  if (!docs.some((d) => d.id === fileId)) return json({ error: "That document isn't on this student's record." }, 404);
  const signed = await hs(`/files/v3/files/${encodeURIComponent(fileId)}/signed-url`);
  return json({ url: signed.url });
}

export default async (req) => {
  const user = await requireFlightsUser(req, "flight-documents");
  if (user instanceof Response) return user;
  try {
    const url = new URL(req.url);
    if (req.method === "GET" && url.searchParams.get("action") === "open") return await handleOpen(url.searchParams);
    if (req.method === "POST") {
      let body;
      try { body = await req.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
      if (body.action === "upload") return await handleUpload(body, user.actor);
      if (body.action === "remove") return await handleRemove(body);
    }
    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    console.error("[flight-documents]", err.message);
    return json({ error: "Couldn't reach HubSpot. Please try again." }, 502);
  }
};

export const config = { path: "/api/flight-documents" };
