# Flights dashboard: flight form details and tickets

The PD **Flights** dashboard (`/flights/`) shows each student's flight details from the student portal form, and lets the travel agent (or PD) upload tickets and itineraries. Uploaded tickets appear in the student's portal straight away.

## What's on the page

- **Flight Form** column, one of:
  - **Complete**: form submitted and the passport photo accepted
  - **Photo checking**: the automated check hasn't finished yet
  - **Photo not accepted**: the student has been asked for a new photo
  - **Not submitted**
  - **No student contact**: no contact on the deal could be identified as the student
- **Tickets** column: how many files are uploaded, with **Upload** or **Manage**.
- **View details** opens a panel showing:
  - title, passport name, date of birth, sex, passport number (in full), country and expiry
  - the passport photo (opens a short-lived private link)
  - airports, frequent flyer numbers, meals and seating
  - **Copy for booking**, which copies everything as plain text for a booking or email
- **Tickets & itineraries** in the same panel:
  - drop or choose PDF, JPG or PNG files, up to 4 MB each (several at once is fine)
  - **Open** or **Remove** each file
  - **Remove** takes a file off the student's portal, but the HubSpot note and file stay as a record

## Where things are stored

| What | Where |
|---|---|
| Flight form answers | The **student's contact**, written by the student portal (see `FLIGHT-DETAILS.md` in pd-student-portal) |
| Which contact is the student | The deal's contact labelled **Student**. If none is labelled, the only non-parent contact. If there are several, the one whose name appears in the deal name. |
| Tickets | Private HubSpot Files in `/flights/tickets`. They're listed on the **deal** in `flight_documents` (JSON), and each upload also adds a note with the file attached to the deal. |

The student portal reads `flight_documents` for the student's selected enrolment, so tickets belong to that trip and not to the student generally.

**Required HubSpot deal property:** `flight_documents`, multi-line text. Uploads fail until it exists.

## Access (and the travel agent)

`/api/flight-details`, `/api/flight-documents` and `/api/flights-update` all check the login with Identity (`_shared/flights-access.mjs`). The rule is the same as for opening the page: admin, the person's dashboard grants, or the dashboard's `allowedRoles`.

To give xtravel access: invite their login, then go to **Manage access → Dashboard access** and tick **Flights** only.

`/api/flights-update` used to accept edits from anyone, with no login. It now needs a login with Flights access.

**Not changed:** `/api/enrollment`, which this page and others load the student list from, still doesn't check the login. Anyone with the URL can read it, including student names, emails and (per `enrollment.js`) home addresses. Fixing it needs checking against every dashboard that calls it, so it's a separate change.

## Files

- `flights/index.html`: columns, the details panel and uploads
- `netlify/functions/flight-details.mjs`: `/api/flight-details`
- `netlify/functions/flight-documents.mjs`: `/api/flight-documents`
- `netlify/functions/_shared/flight-data.mjs`: mapping and validation, with no network calls
- `netlify/functions/_shared/flights-access.mjs`: the login and access check
- `netlify/functions/flights-update.js`: now login-checked
- `test/flight-data.test.mjs`: run with `npm run test:flights`

The Unearthed ticket tool (`ue-flights/`, `flight-tickets.js`) is unchanged.
