// Flight tickets / itineraries for the student's selected enrolment.
//
// Uploaded by the travel agent or PD staff from the Flights dashboard
// (pd-dashboard → /api/flight-documents), stored as private HubSpot files and
// listed on the deal in `flight_documents` (JSON).
//
// GET ?dealId&portalId&programName&programTuition       → { documents: [...] }
// GET  ...&file=<fileId>                                → { url } short-lived
//      download link, only for a file listed on the caller's own deal.
//
// The deal comes from resolveEnrolmentsForEmail, which only honours a dealId
// from the browser if it's one of the caller's own deals, so a student or
// parent only ever sees their own enrolment's tickets.

import { authenticate, authError } from "./_shared/auth.js";
import { hubspotHeaders, resolveEnrolmentsForEmail } from "./_shared/deal.js";

const DOCS_PROPERTY = "flight_documents";

const json = (statusCode, payload) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(payload)
});

export function parseDocs(raw) {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr)
      ? arr.filter(d => d && d.id).map(d => ({
          id: String(d.id),
          name: String(d.name || "Flight ticket"),
          size: Number(d.size) || 0,
          uploadedAt: String(d.uploadedAt || "")
        }))
      : [];
  } catch {
    return [];
  }
}

export async function handler(event) {
  let identity;
  try { identity = await authenticate(event); } catch (e) { return authError(e); }
  if (!process.env.HUBSPOT_API_KEY) return json(500, { error: "HubSpot is not configured" });

  try {
    const params = event.queryStringParameters || {};
    const headers = hubspotHeaders();
    const resolved = await resolveEnrolmentsForEmail(identity.email, {
      requestedDealId: params.dealId,
      program: { portalId: params.portalId, programName: params.programName, programTuition: params.programTuition },
      headers
    });
    const dealId = resolved.selected?.id;
    if (!dealId) return json(200, { documents: [] });

    const r = await fetch(
      `https://api.hubapi.com/crm/v3/objects/deals/${encodeURIComponent(dealId)}?properties=${DOCS_PROPERTY}`,
      { headers }
    );
    if (!r.ok) throw new Error(`deal read HTTP ${r.status}`);
    const deal = await r.json();
    const documents = parseDocs(deal.properties?.[DOCS_PROPERTY]);

    if (params.file) {
      if (!documents.some(d => d.id === String(params.file))) return json(404, { error: "That ticket isn't available." });
      const s = await fetch(`https://api.hubapi.com/files/v3/files/${encodeURIComponent(params.file)}/signed-url`, { headers });
      if (!s.ok) throw new Error(`signed-url HTTP ${s.status}`);
      const { url } = await s.json();
      return json(200, { url });
    }

    // Newest first.
    documents.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
    return json(200, { dealId: String(dealId), documents });
  } catch (err) {
    console.error("[get-flight-documents]", err?.message || err);
    return json(500, { error: "Couldn't load your flight tickets." });
  }
}
