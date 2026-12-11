// Unit tests for the flight details form helpers in _shared/flight-details.js.
// Run with:  node tests/flight-details.test.mjs
//
// Must stay outside netlify/functions/ — see the note in payments.test.mjs.

import assert from "node:assert/strict";
import {
  P, toIsoDate, maskPassport, splitPassportName, joinPassportName,
  parseFrequentFlyer, formatFrequentFlyer, toClient, fromClient, pickStudentContact,
  decodePhoto, overallStatus, PHOTO_STATUS
} from "../netlify/functions/_shared/flight-details.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { console.error(`FAIL: ${name}\n`, e); process.exitCode = 1; }
}

const TODAY = new Date("2026-12-11T03:00:00Z");
const good = {
  title: "Ms", surname: "Nguyen", givenNames: "Anna Mai", dateOfBirth: "2007-04-02",
  passportSex: "F", passportNumber: "a1234 5678", passportCountry: "United States",
  passportExpiry: "2031-01-01", departureAirport: "Los Angeles (LAX)", returnAirport: "",
  frequentFlyer: [{ airline: "United MileagePlus", number: "AB123" }, { airline: "", number: "" }],
  specialMeal: "vegetarian", dietaryNotes: "Nut allergy\r\nsevere", seatPreference: "aisle",
  seatingNotes: "", consent: true, passportPhoto: { mime: "image/jpeg", data: "x" }
};
// What's on file after a verified first submission.
const onFile = {
  [P.nameOnPassport]: "Nguyen, Anna Mai", [P.passportNumber]: "A12345678",
  [P.passportCountry]: "United States", [P.passportExpiry]: "2031-01-01",
  [P.dateOfBirth]: "04/02/2007" /* ambiguous legacy → treated as a change */, [P.passportSex]: "F",
  [P.passportPhotoFileId]: "999", [P.photoStatus]: "verified"
};

test("dates: ISO, epoch, unambiguous D/M and M/D, rejects ambiguous and invalid", () => {
  assert.equal(toIsoDate("2031-1-5"), "2031-01-05");
  assert.equal(toIsoDate("1924992000000"), "2031-01-01");
  assert.equal(toIsoDate("25/12/2030"), "2030-12-25");
  assert.equal(toIsoDate("12/25/2030"), "2030-12-25");
  assert.equal(toIsoDate("05/06/2030"), "");
  assert.equal(toIsoDate("2030-02-30"), "");
});

test("passport mask keeps only the last three characters", () => {
  assert.equal(maskPassport("A12345678"), "••••••678");
  assert.equal(maskPassport(""), "");
});

test("name round-trips through the single HubSpot property", () => {
  assert.equal(joinPassportName("Nguyen", "Anna Mai"), "Nguyen, Anna Mai");
  assert.deepEqual(splitPassportName("Nguyen, Anna Mai"), { surname: "Nguyen", givenNames: "Anna Mai" });
  assert.deepEqual(splitPassportName("Anna Nguyen"), { surname: "", givenNames: "Anna Nguyen" });
});

test("frequent flyer rows round-trip and drop blanks", () => {
  const s = formatFrequentFlyer([{ airline: "Air NZ: Airpoints", number: "123" }, { airline: "", number: "" }]);
  assert.equal(s, "Air NZ Airpoints: 123");
  assert.deepEqual(parseFrequentFlyer(s), [{ airline: "Air NZ Airpoints", number: "123" }]);
});

test("valid submission maps to HubSpot properties", () => {
  const { properties, errors } = fromClient(good, {}, { today: TODAY });
  assert.deepEqual(errors, {});
  assert.equal(properties[P.passengerTitle], "Ms");
  assert.equal(properties[P.nameOnPassport], "Nguyen, Anna Mai");
  assert.equal(properties[P.passportNumber], "A12345678");
  assert.equal(properties[P.passportExpiry], "2031-01-01");
  assert.equal(properties[P.frequentFlyer], "United MileagePlus: AB123");
  assert.equal(properties[P.dietaryNotes], "Nut allergy\nsevere");
  assert.equal(properties[P.seatPreference], "aisle");
  assert.equal(properties[P.submittedAt], TODAY.toISOString());
});

test("masked passport number keeps the stored one; required when none stored", () => {
  const masked = { ...good, passportNumber: "••••••678" };
  let r = fromClient(masked, { [P.passportNumber]: "A12345678" }, { today: TODAY });
  assert.deepEqual(r.errors, {});
  assert.equal(P.passportNumber in r.properties, false);
  r = fromClient({ ...good, passportNumber: "" }, {}, { today: TODAY });
  assert.ok(r.errors.passportNumber);
  assert.deepEqual(r.properties, {});
});

test("rejects expired passport, missing consent, bad title/seat, 'other' meal without notes", () => {
  const r = fromClient({ ...good, passportExpiry: "2026-12-01", consent: false, title: "Lord",
    seatPreference: "cockpit", specialMeal: "other", dietaryNotes: "" }, {}, { today: TODAY });
  for (const k of ["passportExpiry", "consent", "title", "seatPreference", "dietaryNotes"]) assert.ok(r.errors[k], k);
});

test("toClient never returns the full passport number and reads DOB fallbacks", () => {
  const c = toClient({ [P.passportNumber]: "A12345678", date_of_birth: "02/28/2007", [P.passengerTitle]: "mr." });
  assert.equal(c.passportNumberMasked, "••••••678");
  assert.equal(JSON.stringify(c).includes("A12345678"), false);
  assert.equal(c.dateOfBirth, "2007-02-28");
  assert.equal(c.title, "Mr");
});

test("target contact: Student label wins; parent without a student is refused", () => {
  const me = { contactId: "1" };
  assert.deepEqual(pickStudentContact([{ id: "1", label: "Parent" }, { id: "2", label: "Student" }], me), { contactId: "2", onBehalf: true });
  assert.ok(pickStudentContact([{ id: "1", label: "Parent" }, { id: "3", label: null }], me).error);
  assert.deepEqual(pickStudentContact([], me), { contactId: "1", onBehalf: false });
});

test("photo: type must match the file's bytes; size limits", () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000)]);
  const ok = decodePhoto({ mime: "image/jpeg", data: jpeg.toString("base64") });
  assert.equal(ok.ext, "jpg");
  assert.ok(decodePhoto({ mime: "image/png", data: jpeg.toString("base64") }).error);
  assert.ok(decodePhoto({ mime: "image/gif", data: jpeg.toString("base64") }).error);
  assert.ok(decodePhoto({ mime: "image/jpeg", data: Buffer.alloc(10).toString("base64") }).error);
  assert.ok(decodePhoto(null).error);
});

test("new photo always goes back to pending review", () => {
  const { properties, errors } = fromClient(good, onFile, { today: TODAY });
  assert.deepEqual(errors, {});
  assert.equal(properties[P.photoStatus], PHOTO_STATUS.PENDING);
  assert.equal(properties[P.photoRejectReason], "");
});

test("re-saving identical details keeps the verified status", () => {
  const same = { ...good, passportPhoto: undefined, passportNumber: "••••••678", dateOfBirth: "2007-04-02" };
  const file = { ...onFile, [P.dateOfBirth]: "2007-04-02" };
  const { properties, errors } = fromClient(same, file, { today: TODAY });
  assert.deepEqual(errors, {});
  assert.equal(P.photoStatus in properties, false);
});

test("editing passport details keeps the photo status (AI only checks the page type)", () => {
  const changed = { ...good, passportPhoto: undefined, passportNumber: "B99999999" };
  const { properties, errors } = fromClient(changed, onFile, { today: TODAY });
  assert.deepEqual(errors, {});
  assert.equal(P.photoStatus in properties, false);
});

test("rejected photo must be replaced before saving", () => {
  const r = fromClient({ ...good, passportPhoto: undefined, passportNumber: "" },
    { ...onFile, [P.photoStatus]: "rejected" }, { today: TODAY });
  assert.ok(r.errors.passportPhoto);
});

test("overall status: incomplete / in_review / complete", () => {
  const base = { submittedAt: "x", hasPassportPhoto: true };
  assert.equal(overallStatus({}), "incomplete");
  assert.equal(overallStatus({ ...base, photoStatus: "rejected" }), "incomplete");
  assert.equal(overallStatus({ ...base, photoStatus: "pending_review" }), "in_review");
  assert.equal(overallStatus({ ...base, photoStatus: "verified" }), "complete");
  assert.equal(toClient({ [P.passportPhotoFileId]: "1", [P.photoStatus]: "rejected", [P.photoRejectReason]: "Blurry" }).photoRejectReason, "Blurry");
});

console.log(`flight-details: ${passed} passed`);
