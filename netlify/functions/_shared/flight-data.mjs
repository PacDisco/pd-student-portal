// netlify/functions/_shared/flight-data.mjs
//
// Pure helpers for the Flights dashboard's student details and ticket uploads.
// No network here, so test/flight-data.test.mjs can cover it.
//
// Where the data lives (HubSpot):
//   - Flight details form (student portal) → the STUDENT's contact.
//   - Tickets / itineraries → private HubSpot Files, listed on the DEAL in
//     `flight_documents` (JSON). The deal, because tickets belong to one trip;
//     the student portal reads the same property for the selected enrolment.

// Contact properties written by the student portal's flight details form.
export const CONTACT_PROPS = Object.freeze([
  "firstname", "lastname", "email",
  "passenger_title",
  "name_on_passport_last_first_name_middle_name",
  "date_of_birth_",
  "passport_sex",
  "passport_no_",
  "passport_country",
  "passport_expiry_date",
  "passport_photo_file_id",
  "passport_photo_status",
  "passport_photo_rejection_reason",
  "flight_departure_airport",
  "flight_return_airport",
  "frequent_flyer_programs",
  "special_meal_request",
  "dietary_notes",
  "seat_preference",
  "seating_requests",
  "flight_details_submitted_at"
]);

export const DOCS_PROPERTY = "flight_documents";
export const DOCS_FOLDER = "/flights/tickets";
export const MAX_DOC_BYTES = 4 * 1024 * 1024;   // Netlify's ~6 MB body limit, after base64
export const MAX_DOCS_PER_DEAL = 30;

const MEAL_LABELS = {
  none: "No special meal", vegetarian: "Vegetarian", vegan: "Vegan", gluten_free: "Gluten free",
  lactose_free: "Lactose free", halal: "Halal (Muslim meal)", kosher: "Kosher", hindu: "Hindu",
  diabetic: "Diabetic", other: "Other"
};
const SEAT_LABELS = { no_preference: "No preference", window: "Window", aisle: "Aisle" };
const PHOTO_LABELS = { pending_review: "Checking", verified: "Accepted", rejected: "Not accepted" };

const s = (v) => (v == null ? "" : String(v)).trim();

// "Surname, Given names" (one property) → parts.
export function splitName(stored) {
  const v = s(stored);
  const i = v.indexOf(",");
  if (!v) return { surname: "", givenNames: "" };
  if (i === -1) return { surname: "", givenNames: v };
  return { surname: v.slice(0, i).trim(), givenNames: v.slice(i + 1).trim() };
}

export function parseFrequentFlyer(stored) {
  return s(stored).split(/\r?\n/).map((line) => {
    const i = line.indexOf(":");
    return i === -1 ? { airline: line.trim(), number: "" } : { airline: line.slice(0, i).trim(), number: line.slice(i + 1).trim() };
  }).filter((r) => r.airline || r.number);
}

// Contact properties → what the Flights dashboard shows. Staff and the travel
// agent see the passport number in full: they need it to book.
export function toDetails(contactId, p = {}) {
  const name = splitName(p.name_on_passport_last_first_name_middle_name);
  const photoStatus = s(p.passport_photo_status) || (s(p.passport_photo_file_id) ? "pending_review" : "");
  const submittedAt = s(p.flight_details_submitted_at) || null;
  return {
    contactId: String(contactId),
    contactName: `${s(p.firstname)} ${s(p.lastname)}`.trim(),
    email: s(p.email),
    submitted: Boolean(submittedAt),
    submittedAt,
    title: s(p.passenger_title),
    surname: name.surname,
    givenNames: name.givenNames,
    dateOfBirth: s(p.date_of_birth_),
    passportSex: s(p.passport_sex),
    passportNumber: s(p.passport_no_),
    passportCountry: s(p.passport_country),
    passportExpiry: s(p.passport_expiry_date),
    hasPassportPhoto: Boolean(s(p.passport_photo_file_id)),
    photoStatus,
    photoStatusLabel: PHOTO_LABELS[photoStatus] || "",
    photoRejectReason: photoStatus === "rejected" ? s(p.passport_photo_rejection_reason) : "",
    departureAirport: s(p.flight_departure_airport),
    returnAirport: s(p.flight_return_airport),
    frequentFlyer: parseFrequentFlyer(p.frequent_flyer_programs),
    specialMeal: MEAL_LABELS[s(p.special_meal_request)] || s(p.special_meal_request),
    dietaryNotes: s(p.dietary_notes),
    seatPreference: SEAT_LABELS[s(p.seat_preference)] || s(p.seat_preference),
    seatingNotes: s(p.seating_requests)
  };
}

// Deal's associated contacts → the student. Prefers the "Student" association
// label; otherwise, a deal with exactly one contact is that contact; otherwise
// a contact whose name appears in the deal name. Returns an id or null.
export function pickStudentContact(assocs = [], contactsById = {}, dealName = "") {
  const list = assocs.filter((a) => a && a.id != null);
  const labelled = list.find((a) => (a.labels || []).some((l) => /student/i.test(String(l || ""))));
  if (labelled) return String(labelled.id);
  const notParent = list.filter((a) => !(a.labels || []).some((l) => /parent|guardian/i.test(String(l || ""))));
  if (notParent.length === 1) return String(notParent[0].id);
  const dn = s(dealName).toLowerCase();
  if (dn) {
    const byName = notParent.find((a) => {
      const c = contactsById[String(a.id)] || {};
      const first = s(c.firstname).toLowerCase();
      const last = s(c.lastname).toLowerCase();
      return first && last && dn.includes(first) && dn.includes(last);
    });
    if (byName) return String(byName.id);
  }
  return list.length === 1 ? String(list[0].id) : null;
}

// ---------------------------------------------------------------------------
// Ticket / itinerary list stored on the deal (JSON array in a text property).
// Each entry: { id, name, mime, size, uploadedAt, uploadedBy }
// ---------------------------------------------------------------------------
export function parseDocs(raw) {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr)
      ? arr.filter((d) => d && d.id).map((d) => ({
          id: String(d.id), name: s(d.name) || "Ticket", mime: s(d.mime), size: Number(d.size) || 0,
          uploadedAt: s(d.uploadedAt), uploadedBy: s(d.uploadedBy)
        }))
      : [];
  } catch {
    return [];
  }
}

export function serializeDocs(docs) {
  return JSON.stringify(docs.map(({ id, name, mime, size, uploadedAt, uploadedBy }) =>
    ({ id, name, mime, size, uploadedAt, uploadedBy })));
}

export function addDoc(docs, doc) {
  return [...docs.filter((d) => d.id !== doc.id), doc];
}

export function removeDoc(docs, id) {
  return docs.filter((d) => d.id !== String(id));
}

const DOC_TYPES = {
  "application/pdf": { ext: "pdf", magic: (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 },
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 }
};

// Upload body → { buffer, mime, ext, name } or { error }. The declared type
// must match the file's first bytes, so a renamed file can't slip through.
export function decodeUpload({ filename, mimeType, data } = {}) {
  const mime = s(mimeType).toLowerCase();
  const kind = DOC_TYPES[mime];
  if (!kind) return { error: "Tickets must be PDF, JPG or PNG files." };
  const b64 = s(data).replace(/^data:[^,]*,/, "");
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return { error: "That file couldn't be read." };
  const buffer = Buffer.from(b64, "base64");
  if (buffer.length < 100) return { error: "That file is empty." };
  if (buffer.length > MAX_DOC_BYTES) return { error: "That file is over 4 MB." };
  if (!kind.magic(buffer)) return { error: "That file isn't really a PDF, JPG or PNG." };
  let name = s(filename).replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+/, "").trim().slice(0, 120);
  if (!name) name = `ticket.${kind.ext}`;
  if (!new RegExp(`\\.${kind.ext}$|\\.jpeg$`, "i").test(name)) name += `.${kind.ext}`;
  return { buffer, mime, ext: kind.ext, name };
}
