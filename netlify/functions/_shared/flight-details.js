// Flight details form (VISAS, FLIGHTS & INSURANCE tab) — pure helpers.
//
// Kept free of network calls so tests/flight-details.test.mjs can cover the
// mapping and validation. The handler is netlify/functions/flight-details.js.
//
// Storage: the STUDENT's HubSpot contact. Existing properties are reused where
// they already mean the same thing; the rest are new (see FLIGHT-DETAILS.md).

// Existing contact properties (all single-line text in HubSpot).
export const P = Object.freeze({
  nameOnPassport: "name_on_passport_last_first_name_middle_name", // "Surname, Given names"
  passportNumber: "passport_no_",
  passportCountry: "passport_country",
  passportExpiry: "passport_expiry_date",                         // stored YYYY-MM-DD
  dateOfBirth: "date_of_birth_",                                  // stored YYYY-MM-DD
  dietaryNotes: "dietary_notes",
  // New properties — create these before deploying (FLIGHT-DETAILS.md).
  passengerTitle: "passenger_title",
  passportSex: "passport_sex",
  departureAirport: "flight_departure_airport",
  returnAirport: "flight_return_airport",
  frequentFlyer: "frequent_flyer_programs",
  specialMeal: "special_meal_request",
  seatPreference: "seat_preference",
  seatingNotes: "seating_requests",
  passportPhotoFileId: "passport_photo_file_id",                 // HubSpot File id (private)
  photoStatus: "passport_photo_status",                           // pending_review | verified | rejected
  photoRejectReason: "passport_photo_rejection_reason",           // set by staff, shown to the student
  submittedAt: "flight_details_submitted_at"
});

// Read-only fallbacks used only to prefill when the primary property is empty.
export const DOB_FALLBACKS = ["date_of_birth", "date_of_birth__c"];

export const READ_PROPERTIES = Object.freeze([
  ...Object.values(P), ...DOB_FALLBACKS, "firstname", "lastname", "email"
]);

export const SEX_OPTIONS = Object.freeze(["M", "F", "X"]);

// Title as airlines take it on the booking.
export const TITLE_OPTIONS = Object.freeze(["Mr", "Ms", "Mrs", "Miss", "Mx", "Dr"]);

// Airline special-meal requests. Values double as the HubSpot enumeration
// internal values, so keep them in step with the property definition.
export const MEAL_OPTIONS = Object.freeze([
  ["none", "No special meal"],
  ["vegetarian", "Vegetarian"],
  ["vegan", "Vegan"],
  ["gluten_free", "Gluten free"],
  ["lactose_free", "Lactose free"],
  ["halal", "Halal (Muslim meal)"],
  ["kosher", "Kosher"],
  ["hindu", "Hindu"],
  ["diabetic", "Diabetic"],
  ["other", "Other (explain below)"]
]);
const MEAL_VALUES = new Set(MEAL_OPTIONS.map(([v]) => v));

export const SEAT_OPTIONS = Object.freeze([
  ["no_preference", "No preference"],
  ["window", "Window"],
  ["aisle", "Aisle"]
]);
const SEAT_VALUES = new Set(SEAT_OPTIONS.map(([v]) => v));

export const PHOTO_STATUS = Object.freeze({
  PENDING: "pending_review",
  VERIFIED: "verified",
  REJECTED: "rejected"
});

export const MAX_FREQUENT_FLYER = 4;

// Passport photo. Netlify functions reject request bodies over ~6 MB, and the
// photo travels as base64 (+33%), so the browser shrinks images to JPEG before
// sending. 4.5 MB decoded is the ceiling for anything that gets through.
export const PHOTO_MAX_BYTES = 4.5 * 1024 * 1024;
const PHOTO_TYPES = {
  "image/jpeg": { ext: "jpg", magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png":  { ext: "png", magic: b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  "application/pdf": { ext: "pdf", magic: b => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 }
};

// { mime, data: base64 } from the browser → { buffer, mime, ext } or { error }.
// The declared type must match the file's own first bytes.
export function decodePhoto(photo) {
  if (!photo || typeof photo !== "object") return { error: "Upload a photo of your passport." };
  const mime = String(photo.mime || "").toLowerCase();
  const kind = PHOTO_TYPES[mime];
  if (!kind) return { error: "Upload a JPG, PNG or PDF." };
  const b64 = String(photo.data || "").replace(/^data:[^,]*,/, "");
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) return { error: "That file couldn't be read. Please try again." };
  const buffer = Buffer.from(b64, "base64");
  if (buffer.length < 1024) return { error: "That file looks empty. Please try again." };
  if (buffer.length > PHOTO_MAX_BYTES) return { error: "That file is too large. Please upload one under 4 MB." };
  if (!kind.magic(buffer)) return { error: "That file isn't a JPG, PNG or PDF." };
  return { buffer, mime, ext: kind.ext };
}

const clean = (v, max = 200) =>
  String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// Multi-line text: keep line breaks, strip other control characters.
const cleanMultiline = (v, max = 1000) =>
  String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .split("\n").map(l => l.replace(/\s+/g, " ").trim()).join("\n").trim().slice(0, max);

// ---------------------------------------------------------------------------
// Passport number masking. The number is never sent back to the browser in
// full: the form shows "•••••123" and an untouched field means "keep".
// ---------------------------------------------------------------------------
export function maskPassport(n) {
  const s = clean(n, 40).replace(/\s/g, "");
  if (!s) return "";
  const tail = s.slice(-3);
  return "•".repeat(Math.max(3, s.length - 3)) + tail;
}

// ---------------------------------------------------------------------------
// Dates. HubSpot holds these as free text, written over the years by several
// forms, so reading accepts the common shapes and writing always uses ISO.
// ---------------------------------------------------------------------------
export function toIsoDate(v) {
  const s = clean(v, 40);
  if (!s) return "";
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return isoIfValid(+m[1], +m[2], +m[3]);
  if (/^\d{10,13}$/.test(s)) {                      // epoch ms (HubSpot date picker)
    const d = new Date(Number(s));
    return isNaN(d) ? "" : d.toISOString().slice(0, 10);
  }
  m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(s);
  if (m) {
    // Ambiguous day/month: only accept when one side is clearly a day (>12).
    const a = +m[1], b = +m[2], y = +m[3];
    if (a > 12) return isoIfValid(y, b, a);         // DD/MM/YYYY
    if (b > 12) return isoIfValid(y, a, b);         // MM/DD/YYYY
    return "";
  }
  return "";
}

function isoIfValid(y, mo, d) {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return "";
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Name on passport — stored as "Surname, Given names" in one property.
// ---------------------------------------------------------------------------
export function splitPassportName(stored) {
  const s = clean(stored, 200);
  if (!s) return { surname: "", givenNames: "" };
  const i = s.indexOf(",");
  if (i === -1) return { surname: "", givenNames: s };
  return { surname: s.slice(0, i).trim(), givenNames: s.slice(i + 1).trim() };
}

export function joinPassportName(surname, givenNames) {
  const a = clean(surname, 100), b = clean(givenNames, 100);
  if (!a && !b) return "";
  return `${a}, ${b}`;
}

// ---------------------------------------------------------------------------
// Frequent flyer — stored as one line per programme: "Airline: Number".
// ---------------------------------------------------------------------------
export function parseFrequentFlyer(stored) {
  return cleanMultiline(stored).split("\n").map(line => {
    const i = line.indexOf(":");
    return i === -1
      ? { airline: line.trim(), number: "" }
      : { airline: line.slice(0, i).trim(), number: line.slice(i + 1).trim() };
  }).filter(r => r.airline || r.number).slice(0, MAX_FREQUENT_FLYER);
}

export function formatFrequentFlyer(rows) {
  if (!Array.isArray(rows)) return "";
  return rows.slice(0, MAX_FREQUENT_FLYER)
    .map(r => ({ airline: clean(String(r?.airline ?? "").replace(/:/g, " "), 60), number: clean(r?.number, 40) }))
    .filter(r => r.airline || r.number)
    .map(r => `${r.airline}: ${r.number}`)
    .join("\n");
}

// ---------------------------------------------------------------------------
// HubSpot properties → what the form shows.
// ---------------------------------------------------------------------------
export function toClient(props = {}) {
  const name = splitPassportName(props[P.nameOnPassport]);
  let dob = toIsoDate(props[P.dateOfBirth]);
  for (const k of DOB_FALLBACKS) if (!dob) dob = toIsoDate(props[k]);
  const sex = clean(props[P.passportSex], 2).toUpperCase();
  const meal = clean(props[P.specialMeal], 40);
  const title = TITLE_OPTIONS.find(t => t.toLowerCase() === clean(props[P.passengerTitle], 10).toLowerCase().replace(/\.$/, "")) || "";
  return {
    title,
    surname: name.surname,
    givenNames: name.givenNames,
    dateOfBirth: dob,
    passportSex: SEX_OPTIONS.includes(sex) ? sex : "",
    passportNumberMasked: maskPassport(props[P.passportNumber]),
    hasPassportNumber: Boolean(clean(props[P.passportNumber], 40)),
    passportCountry: clean(props[P.passportCountry], 80),
    passportExpiry: toIsoDate(props[P.passportExpiry]),
    departureAirport: clean(props[P.departureAirport], 120),
    returnAirport: clean(props[P.returnAirport], 120),
    frequentFlyer: parseFrequentFlyer(props[P.frequentFlyer]),
    specialMeal: MEAL_VALUES.has(meal) ? meal : "",
    dietaryNotes: cleanMultiline(props[P.dietaryNotes], 1000),
    seatPreference: SEAT_VALUES.has(clean(props[P.seatPreference], 40)) ? clean(props[P.seatPreference], 40) : "",
    seatingNotes: cleanMultiline(props[P.seatingNotes], 500),
    hasPassportPhoto: Boolean(clean(props[P.passportPhotoFileId], 40)),
    photoStatus: clean(props[P.photoStatus], 40) || (clean(props[P.passportPhotoFileId], 40) ? PHOTO_STATUS.PENDING : ""),
    photoRejectReason: props[P.photoStatus] === PHOTO_STATUS.REJECTED ? cleanMultiline(props[P.photoRejectReason], 500) : "",
    submittedAt: props[P.submittedAt] || null
  };
}

// ---------------------------------------------------------------------------
// What the form sent → HubSpot properties, with validation.
//
// Returns { properties, errors }. errors is { field: message }; when it is
// non-empty nothing should be written.
//
// `existing` is the contact's current properties: a blank passport number is
// only allowed when one is already on file (blank = keep it).
// ---------------------------------------------------------------------------
export function fromClient(body = {}, existing = {}, { today = new Date() } = {}) {
  const errors = {};
  const props = {};

  const title = TITLE_OPTIONS.find(t => t === clean(body.title, 10));
  if (!title) errors.title = "Choose your title.";
  else props[P.passengerTitle] = title;

  const surname = clean(body.surname, 100);
  const givenNames = clean(body.givenNames, 100);
  if (!surname) errors.surname = "Enter your surname exactly as it appears on your passport.";
  if (!givenNames) errors.givenNames = "Enter your given names exactly as they appear on your passport.";
  if (surname && givenNames) props[P.nameOnPassport] = joinPassportName(surname, givenNames);

  const dob = toIsoDate(body.dateOfBirth);
  const todayIso = today.toISOString().slice(0, 10);
  if (!dob) errors.dateOfBirth = "Enter your date of birth.";
  else if (dob >= todayIso || dob < "1900-01-01") errors.dateOfBirth = "Check your date of birth.";
  else props[P.dateOfBirth] = dob;

  const sex = clean(body.passportSex, 2).toUpperCase();
  if (!SEX_OPTIONS.includes(sex)) errors.passportSex = "Choose the sex shown on your passport.";
  else props[P.passportSex] = sex;

  // Passport number: blank or still the mask = keep what's on file.
  const rawNumber = clean(body.passportNumber, 40);
  const unchanged = !rawNumber || rawNumber.includes("•");
  if (unchanged) {
    if (!clean(existing[P.passportNumber], 40)) errors.passportNumber = "Enter your passport number.";
  } else {
    const n = rawNumber.replace(/[\s-]/g, "").toUpperCase();
    if (!/^[A-Z0-9]{5,20}$/.test(n)) errors.passportNumber = "Passport numbers are 5–20 letters and numbers.";
    else props[P.passportNumber] = n;
  }

  const country = clean(body.passportCountry, 80);
  if (!country) errors.passportCountry = "Enter the country that issued your passport.";
  else props[P.passportCountry] = country;

  const expiry = toIsoDate(body.passportExpiry);
  if (!expiry) errors.passportExpiry = "Enter your passport's expiry date.";
  else if (expiry <= todayIso) errors.passportExpiry = "This passport has expired. You'll need to renew it before you travel.";
  else props[P.passportExpiry] = expiry;

  const dep = clean(body.departureAirport, 120);
  if (!dep) errors.departureAirport = "Tell us which airport you'd like to fly from.";
  else props[P.departureAirport] = dep;
  // Return airport is optional; blank means "same as departure".
  props[P.returnAirport] = clean(body.returnAirport, 120);

  props[P.frequentFlyer] = formatFrequentFlyer(body.frequentFlyer);

  const meal = clean(body.specialMeal, 40);
  if (!MEAL_VALUES.has(meal)) errors.specialMeal = "Choose a meal option (or \"No special meal\").";
  else props[P.specialMeal] = meal;

  const notes = cleanMultiline(body.dietaryNotes, 1000);
  if (meal === "other" && !notes) errors.dietaryNotes = "Tell us which special meal you need.";
  props[P.dietaryNotes] = notes;

  const seat = clean(body.seatPreference, 40);
  if (!SEAT_VALUES.has(seat)) errors.seatPreference = "Choose a seat preference (or \"No preference\").";
  else props[P.seatPreference] = seat;
  props[P.seatingNotes] = cleanMultiline(body.seatingNotes, 500);

  // Photo: a new one in this submission, or one already on file. The upload
  // itself happens in the handler; here we only check one exists.
  const hasNewPhoto = Boolean(body.passportPhoto);
  if (!hasNewPhoto && !clean(existing[P.passportPhotoFileId], 40)) {
    errors.passportPhoto = "Upload a photo of your passport's photo page.";
  } else if (!hasNewPhoto && existing[P.photoStatus] === PHOTO_STATUS.REJECTED) {
    errors.passportPhoto = "Your last passport photo couldn't be verified. Please upload a new one.";
  }

  // A new photo is checked again (AI: is it a passport bio page?). Typed
  // details aren't compared to the photo, so editing them doesn't reset it.
  if (hasNewPhoto) {
    props[P.photoStatus] = PHOTO_STATUS.PENDING;
    props[P.photoRejectReason] = "";
  }

  if (body.consent !== true) errors.consent = "Please confirm we can share these details with our travel agent.";

  props[P.submittedAt] = today.toISOString();

  return { properties: Object.keys(errors).length ? {} : props, errors };
}

// ---------------------------------------------------------------------------
// Whose details are these? The student on the selected enrolment.
//
// contacts: [{ id, email, label }] from fetchContactsForDeal (may be []).
// Returns { contactId, onBehalf } or { error } when the logged-in user is a
// parent/guardian and the deal has no contact marked Student — writing a
// passport onto the parent's own record would be worse than refusing.
// ---------------------------------------------------------------------------
export function pickStudentContact(contacts, loggedIn) {
  const list = Array.isArray(contacts) ? contacts : [];
  const isStudent = c => /student/i.test(String(c?.label || ""));
  const student = list.find(isStudent);
  if (student) return { contactId: String(student.id), onBehalf: String(student.id) !== String(loggedIn.contactId) };

  const me = list.find(c => String(c.id) === String(loggedIn.contactId));
  if (me && /parent|guardian/i.test(String(me.label || ""))) {
    return { error: "We couldn't work out which student this enrolment belongs to. Please ask the student to fill this in, or contact the Pacific Discovery team." };
  }
  return { contactId: String(loggedIn.contactId), onBehalf: false };
}

// Portal status for the alert and the form header.
//   incomplete — form never submitted, no photo, or photo rejected (red alert)
//   in_review  — all in, photo waiting for the AI check (no red alert)
//   complete   — submitted and photo verified
export function overallStatus(details) {
  if (!details.submittedAt || !details.hasPassportPhoto) return "incomplete";
  if (details.photoStatus === PHOTO_STATUS.REJECTED) return "incomplete";
  if (details.photoStatus === PHOTO_STATUS.VERIFIED) return "complete";
  return "in_review";
}
