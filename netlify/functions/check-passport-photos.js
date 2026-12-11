// Scheduled: runs the AI passport-page check on photos still pending review
// (the inline check in flight-details.js timed out, the API was down, or
// ANTHROPIC_API_KEY was added after students had already uploaded).
//
// Every 10 minutes, up to 5 contacts per run, so a run stays well inside the
// scheduled-function time limit.

import { hubspotHeaders } from "./_shared/deal.js";
import { P, PHOTO_STATUS } from "./_shared/flight-details.js";
import { checkPassportPhoto } from "./_shared/passport-check.js";

const BATCH = 5;

export default async () => {
  if (!process.env.ANTHROPIC_API_KEY || !process.env.HUBSPOT_API_KEY) {
    return new Response("not configured", { status: 200 });
  }
  const headers = hubspotHeaders();

  const search = await fetch("https://api.hubapi.com/crm/v3/objects/contacts/search", {
    method: "POST",
    headers,
    body: JSON.stringify({
      filterGroups: [{ filters: [
        { propertyName: P.photoStatus, operator: "EQ", value: PHOTO_STATUS.PENDING },
        { propertyName: P.passportPhotoFileId, operator: "HAS_PROPERTY" }
      ] }],
      properties: [P.passportPhotoFileId],
      sorts: [{ propertyName: P.submittedAt, direction: "ASCENDING" }],
      limit: BATCH
    })
  });
  if (!search.ok) {
    console.error("[check-passport-photos] search failed", search.status);
    return new Response("search failed", { status: 200 });
  }
  const { results = [] } = await search.json();

  const outcomes = await Promise.all(results.map(async (c) => {
    try {
      const fileId = c.properties?.[P.passportPhotoFileId];
      const photo = await downloadFile(fileId, headers);
      if (!photo) return `${c.id}: download failed`;
      const verdict = await checkPassportPhoto(photo, { timeoutMs: 20000 });
      if (!verdict) return `${c.id}: no verdict`;
      const res = await fetch(`https://api.hubapi.com/crm/v3/objects/contacts/${c.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ properties: { [P.photoStatus]: verdict.status, [P.photoRejectReason]: verdict.reason } })
      });
      return `${c.id}: ${res.ok ? verdict.status : "update failed " + res.status}`;
    } catch (e) {
      return `${c.id}: ${e?.message || e}`;
    }
  }));
  console.log("[check-passport-photos]", outcomes.join("; ") || "nothing pending");
  return new Response("ok", { status: 200 });
};

async function downloadFile(fileId, headers) {
  if (!fileId) return null;
  const s = await fetch(`https://api.hubapi.com/files/v3/files/${encodeURIComponent(fileId)}/signed-url`, { headers });
  if (!s.ok) return null;
  const { url } = await s.json();
  if (!url) return null;
  const f = await fetch(url);
  if (!f.ok) return null;
  const buf = Buffer.from(await f.arrayBuffer());
  // Trust the bytes, not the header: these are the only types the portal accepts.
  const mime = buf[0] === 0xff && buf[1] === 0xd8 ? "image/jpeg"
    : buf[0] === 0x89 && buf[1] === 0x50 ? "image/png"
    : buf[0] === 0x25 && buf[1] === 0x50 ? "application/pdf"
    : null;
  return mime ? { mime, base64: buf.toString("base64") } : null;
}

export const config = { schedule: "*/10 * * * *" };
