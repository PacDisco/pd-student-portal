// npm run test:flights
// Flights dashboard: student flight form details + ticket uploads.
// HubSpot is stubbed; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { toDetails, pickStudentContact, parseDocs, serializeDocs, addDoc, removeDoc, decodeUpload, splitName } from "../netlify/functions/_shared/flight-data.mjs";
import { requireFlightsUser } from "../netlify/functions/_shared/flights-access.mjs";
import { loadDetails, __setFetch as setDetailsFetch } from "../netlify/functions/flight-details.mjs";
import { handleUpload, handleRemove, handleOpen, __setFetch as setDocsFetch } from "../netlify/functions/flight-documents.mjs";

process.env.HUBSPOT_TOKEN = "t";
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(500, 120)]);
const R = (b, s = 200) => new Response(JSON.stringify(b), { status: s });

test("name split and details mapping (passport number in full, labels for codes)", () => {
  assert.deepEqual(splitName("Nguyen, Anna Mai"), { surname: "Nguyen", givenNames: "Anna Mai" });
  const d = toDetails("9", {
    firstname: "Anna", lastname: "Nguyen", passport_no_: "A12345678", special_meal_request: "gluten_free",
    seat_preference: "aisle", passport_photo_file_id: "55", frequent_flyer_programs: "United: AB1\nQantas: 9",
    flight_details_submitted_at: "2026-12-10T00:00:00Z"
  });
  assert.equal(d.passportNumber, "A12345678");
  assert.equal(d.specialMeal, "Gluten free");
  assert.equal(d.seatPreference, "Aisle");
  assert.equal(d.photoStatus, "pending_review");
  assert.equal(d.frequentFlyer.length, 2);
  assert.equal(d.submitted, true);
  assert.equal(toDetails("1", {}).submitted, false);
});

test("student contact: Student label, else single non-parent, else name in deal", () => {
  assert.equal(pickStudentContact([{ id: 1, labels: ["Parent"] }, { id: 2, labels: ["Student"] }]), "2");
  assert.equal(pickStudentContact([{ id: 1, labels: ["Parent"] }, { id: 2, labels: [] }]), "2");
  const contacts = { 3: { firstname: "Ben", lastname: "Ortiz" }, 4: { firstname: "Maria", lastname: "Ortiz" } };
  assert.equal(pickStudentContact([{ id: 3, labels: [] }, { id: 4, labels: [] }], contacts, "Ben Ortiz - Bali 2027"), "3");
  assert.equal(pickStudentContact([{ id: 3, labels: [] }, { id: 4, labels: [] }], contacts, "Bali 2027"), null);
});

test("documents list round-trips; junk JSON is empty", () => {
  const a = addDoc([], { id: "1", name: "a.pdf", mime: "application/pdf", size: 10, uploadedAt: "x", uploadedBy: "y" });
  assert.deepEqual(parseDocs(serializeDocs(a)), a);
  assert.deepEqual(removeDoc(a, "1"), []);
  assert.deepEqual(parseDocs("not json"), []);
});

test("uploads: type must match bytes, size capped, name cleaned", () => {
  const ok = decodeUpload({ filename: "../Fiji/ticket", mimeType: "application/pdf", data: pdf.toString("base64") });
  assert.equal(ok.name, "Fiji ticket.pdf");
  assert.ok(decodeUpload({ filename: "x.png", mimeType: "image/png", data: pdf.toString("base64") }).error);
  assert.ok(decodeUpload({ filename: "x.exe", mimeType: "application/x-msdownload", data: pdf.toString("base64") }).error);
  const big = Buffer.concat([Buffer.from("%PDF"), Buffer.alloc(4 * 1024 * 1024 + 10)]);
  assert.ok(decodeUpload({ filename: "b.pdf", mimeType: "application/pdf", data: big.toString("base64") }).error);
});

test("access: no session 401, no Flights access 403, granted user through", async () => {
  const deny = { accessInputs: async () => ({ grants: { users: { "a@x.com": ["enrollment"] } }, dashboard: { slug: "flights", allowedRoles: ["flights"] } }) };
  let r = await requireFlightsUser(new Request("http://x"), "t", { ...deny, verifiedUser: async () => null });
  assert.equal(r.status, 401);
  r = await requireFlightsUser(new Request("http://x"), "t", { ...deny, verifiedUser: async () => ({ email: "a@x.com", roles: ["flights"] }) });
  assert.equal(r.status, 403);
  const agent = { accessInputs: async () => ({ grants: { users: { "agent@xtravel.co.nz": ["flights"] } }, dashboard: null }) };
  r = await requireFlightsUser(new Request("http://x"), "t", { ...agent, verifiedUser: async () => ({ email: "agent@xtravel.co.nz", roles: [], name: "Agent" }) });
  assert.equal(r.email, "agent@xtravel.co.nz");
  assert.equal(r.actor, "Agent");
});

test("loadDetails: associations → student contact → details + documents", async () => {
  setDetailsFetch(async (url, init = {}) => {
    url = String(url);
    if (url.includes("/associations/deals/contacts/batch/read")) return R({ results: [{ from: { id: "101" }, to: [
      { toObjectId: 7, associationTypes: [{ label: "Parent" }] }, { toObjectId: 9, associationTypes: [{ label: "Student" }] }] }] });
    if (url.includes("/objects/deals/batch/read")) return R({ results: [{ id: "101", properties: { dealname: "Anna", flight_documents: '[{"id":"f1","name":"t.pdf"}]' } }] });
    if (url.includes("/objects/contacts/batch/read")) {
      const ids = JSON.parse(init.body).inputs.map((i) => i.id);
      assert.deepEqual(ids.sort(), ["7", "9"]);
      return R({ results: [{ id: "9", properties: { firstname: "Anna", passport_no_: "A1", flight_details_submitted_at: "2026-12-01" } }] });
    }
    throw new Error("unexpected " + url);
  });
  const d = await loadDetails(["101", "abc"]);
  assert.deepEqual(Object.keys(d), ["101"]);
  assert.equal(d["101"].student.contactId, "9");
  assert.equal(d["101"].student.passportNumber, "A1");
  assert.equal(d["101"].documents[0].id, "f1");
});

test("upload: private file, deal list updated, note on the deal", async () => {
  let dealDocs = '[{"id":"f0","name":"old.pdf"}]';
  const calls = [];
  setDocsFetch(async (url, init = {}) => {
    url = String(url); calls.push({ url, init });
    if (url.includes("/files/v3/files") && init.method === "POST") {
      const opts = JSON.parse(init.body.get("options"));
      assert.equal(opts.access, "PRIVATE");
      assert.equal(init.body.get("folderPath"), "/flights/tickets");
      return R({ id: "f9" });
    }
    if (url.includes("/objects/deals/101?properties")) return R({ properties: { flight_documents: dealDocs } });
    if (url.endsWith("/objects/deals/101") && init.method === "PATCH") { dealDocs = JSON.parse(init.body).properties.flight_documents; return R({}); }
    if (url.includes("/objects/notes")) {
      const b = JSON.parse(init.body);
      assert.equal(b.properties.hs_attachment_ids, "f9");
      assert.equal(b.associations[0].to.id, "101");
      return R({ id: "n1" });
    }
    throw new Error("unexpected " + url);
  });
  const res = await handleUpload({ dealId: "101", filename: "Fiji.pdf", mimeType: "application/pdf", data: pdf.toString("base64") }, "Agent");
  assert.equal(res.status, 200);
  const { documents } = await res.json();
  assert.deepEqual(documents.map((d) => d.id), ["f0", "f9"]);
  assert.equal(documents[1].uploadedBy, "Agent");
  assert.ok(calls.some((c) => c.url.includes("/objects/notes")));

  const bad = await handleUpload({ dealId: "101", filename: "x.pdf", mimeType: "application/pdf", data: "AAAA" }, "Agent");
  assert.equal(bad.status, 400);
  assert.equal((await handleUpload({ dealId: "../1", filename: "x.pdf", mimeType: "application/pdf", data: pdf.toString("base64") }, "A")).status, 400);
});

test("open only works for a file on that deal; remove takes it off the list", async () => {
  let dealDocs = '[{"id":"f1","name":"t.pdf"}]';
  setDocsFetch(async (url, init = {}) => {
    url = String(url);
    if (url.includes("/objects/deals/101?properties")) return R({ properties: { flight_documents: dealDocs } });
    if (url.includes("/signed-url")) return R({ url: "https://signed/" });
    if (init.method === "PATCH") { dealDocs = JSON.parse(init.body).properties.flight_documents; return R({}); }
    throw new Error("unexpected " + url);
  });
  let r = await handleOpen(new URLSearchParams("dealId=101&fileId=f1"));
  assert.equal((await r.json()).url, "https://signed/");
  r = await handleOpen(new URLSearchParams("dealId=101&fileId=999"));
  assert.equal(r.status, 404);
  r = await handleRemove({ dealId: "101", fileId: "f1" });
  assert.deepEqual((await r.json()).documents, []);
  assert.equal(dealDocs, "[]");
});
