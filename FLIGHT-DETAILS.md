# Flight details form

Lives at the top of **VISAS, FLIGHTS & INSURANCE**. It replaces the old Typeform "Student Fact Find for Flights", which still said details went to The Travellist.

## What students see

- At the top of the section: xtravel will be in touch when it's time to book flights. Students can contact xtravel directly at groups@xtravel.co.nz. Students can book their own flights, but must get approval from Pacific Discovery first by emailing info@pacificdiscovery.org. The address is a link that opens an email with the subject (student name and program) and a template for the outbound and return flights already filled in.

- A red **"Flight details needed"** banner above the tiles, plus a **FLIGHT DETAILS** badge on the VISAS, FLIGHTS & INSURANCE tile. Both stay until the form is submitted (the server checks `flight_details_submitted_at` on every page load, so the alert follows the student across devices).
- The form collects title, name exactly as on the passport, date of birth, sex on the passport, passport number, issuing country and expiry, **a photo of the passport photo page**, departure and return airports, up to 4 frequent flyer programmes, airline special meal, dietary notes, seat preference and other seating requests. The student must also consent to the details being shared with xtravel.
- The form warns (without blocking) when the passport expires less than 6 months after `program_end_date`. It refuses passports that have already expired.
- After saving, the photo is checked straight away. The student sees "accepted" or "not accepted" with a reason. If the check couldn't finish in time, they see "checking" until the scheduled job runs, at most about 10 minutes later. A rejected photo brings the red alert back, and the form won't save until a new photo is uploaded.

## Passport photo check (AI)

The AI does two things:
1. It answers **is this the bio page of a passport?**
2. It reads the **surname, given names, date of birth, passport number and expiry** so the form can fill them in.

It doesn't read anything else, and it doesn't compare the photo with what was typed. A person reviews the photo against the booking when flights are booked.

**Fill-in:** the photo upload is at the top of the passport section. Picking a photo sends it to `flight-details?action=scan`, which runs the check and returns those five fields without saving anything.
- Empty fields are filled in and highlighted, and the student is asked to check each one.
- If the student has already entered something different, the form lists the passport's values with a "Use the passport's details" button. It never overwrites what was typed. A stored passport number is compared on its last 3 characters only, because it's masked.
- Values the model can't read confidently, or dates that could be read either way (e.g. 02/04/2007), are left blank for the student to fill in.
- If the scan rejects the file, the student sees the reason straight away. The photo is checked again when the form is saved, so each photo costs two API calls.

- **Model:** Claude Haiku 5.5 (`claude-haiku-5-5`) through the Anthropic API. Override it with `PASSPORT_CHECK_MODEL`.
- **When it runs:** alongside the HubSpot upload when the student saves, with a 6-second limit so the request stays inside Netlify's 10-second function limit.
- **Outcomes:**
  - "yes" → `verified`
  - "no" or "unsure" (blurry, cropped, a cover page, a licence, a selfie…) → `rejected`, with a one-sentence reason the student sees
  - API error or timeout → stays `pending_review`
- **Retries:** `check-passport-photos.js` is a scheduled function that runs every 10 minutes and checks up to 5 `pending_review` photos per run. It also catches photos uploaded before the API key was set.
- **Prompt injection:** the system prompt tells the model to ignore any text in the upload that tries to tell it what to answer.
- **Overrides:** staff can still change `Passport photo status` by hand in HubSpot, e.g. to accept a photo the AI rejected.

**Environment variables (Netlify):**
- `ANTHROPIC_API_KEY` is required. Without it, photos stay "checking" and the alert stays clear, so nothing breaks but nothing gets checked.
- `PASSPORT_CHECK_MODEL` is optional.

**Upload handling:**
- The browser redraws images as JPEG with a 2000px long edge, which keeps requests well under Netlify's ~6 MB limit. PDFs are capped at 4 MB.
- The server checks that each file really is a JPG, PNG or PDF by reading its first bytes.
- Files go to HubSpot Files (`/student-portal/passports`) as **private**. The file id is saved on the contact, and a note with the file attached is added to the contact's timeline, so whoever books the flights can open it from the contact record.

## Whose record it writes to

The **student's** HubSpot contact, meaning the contact labelled `Student` on the selected enrolment (deal). That way a parent can fill it in for their child. If a parent logs in and no contact on the deal is labelled `Student`, the form refuses to save rather than writing a passport onto the parent's record. Staff with an `admin_role` see no alert and can't save.

The passport number is never sent back to the browser in full (it shows as `••••••678`). Leaving the masked value unchanged keeps the stored number.

## HubSpot contact properties

**Reused (already exist):**

| Field | Property |
|---|---|
| Name on passport (`Surname, Given names`) | `name_on_passport_last_first_name_middle_name` |
| Passport number | `passport_no_` |
| Issuing country | `passport_country` |
| Expiry (written as YYYY-MM-DD) | `passport_expiry_date` |
| Date of birth (YYYY-MM-DD; falls back to `date_of_birth` / `date_of_birth__c` for prefill) | `date_of_birth_` |
| Dietary requirements | `dietary_notes` |

**New, so create these before deploying** (Contact properties; a group such as "Flight details" is a good home for them):

| Label | Internal name | Type | Options (internal value) |
|---|---|---|---|
| Passenger title | `passenger_title` | Dropdown | Mr, Ms, Mrs, Miss, Mx, Dr |
| Sex on passport | `passport_sex` | Dropdown | M, F, X |
| Preferred departure airport | `flight_departure_airport` | Single-line text | |
| Preferred return airport | `flight_return_airport` | Single-line text | |
| Frequent flyer programs | `frequent_flyer_programs` | Multi-line text | one line per programme, `Airline: Number` |
| Special meal request | `special_meal_request` | Dropdown | none, vegetarian, vegan, gluten_free, lactose_free, halal, kosher, hindu, diabetic, other |
| Seat preference | `seat_preference` | Dropdown | no_preference, window, aisle |
| Seating requests | `seating_requests` | Multi-line text | |
| Flight details submitted at | `flight_details_submitted_at` | Date and time | |
| Passport photo file id | `passport_photo_file_id` | Single-line text | set by the portal (HubSpot File id) |
| Passport photo status | `passport_photo_status` | Dropdown | pending_review (Checking), verified (Accepted), rejected (Not accepted) |
| Passport photo rejection reason | `passport_photo_rejection_reason` | Multi-line text | written by the AI check (or staff); shown to the student |

The private app token (`HUBSPOT_API_KEY`) needs the **`files`** scope to upload. The portal already reads files with it, which uses the same scope, so [likely] nothing changes. If uploads fail with 403, add the scope.

If any of these properties are missing, saving fails with a generic error and the Netlify function log shows HubSpot's `PROPERTY_DOESNT_EXIST`.

Dropdown internal values must match exactly. They're defined in `netlify/functions/_shared/flight-details.js`.

## Getting the details to xtravel

This form doesn't send anything to xtravel. To do that, use a HubSpot workflow: trigger on `flight_details_submitted_at` is known/updated → notify the team, or send to xtravel once the CRM handoff is agreed.

## Files

- `netlify/functions/flight-details.js` handles GET (status plus prefill) and POST (save)
- `netlify/functions/_shared/flight-details.js` holds the mapping and validation (pure functions)
- `netlify/functions/_shared/passport-check.js` is the AI check
- `netlify/functions/check-passport-photos.js` runs the scheduled retry (every 10 min)
- `tests/flight-details.test.mjs` and `tests/passport-check.test.mjs`, run each with `node`
- `public/index.html` contains the form, the banner, the tile badge, and the `markInsuranceSeen()` call (see below)

Also fixed: the INSURANCE badge was meant to clear once the tab had been opened, but `markInsuranceSeen()` was never called, so the badge never cleared. Opening the tab now clears it.

## Flight tickets (from the Flights dashboard)

The travel agent or PD uploads tickets and itineraries on the PD dashboard's **Flights** tab (see `FLIGHTS.md` in pd-dashboard). They're stored as private HubSpot files and listed on the **deal** in `flight_documents`.

- `netlify/functions/get-flight-documents.js` returns the list for the student's selected enrolment, and a short-lived download link for a file. It only works for a file listed on the student's own deal.
- The portal shows a **"Your flight tickets & itineraries"** section at the top of VISAS, FLIGHTS & INSURANCE, with a download button for each file.
- New tickets bring up a blue **"Your flight tickets are here"** banner and a **NEW TICKETS** badge on the tile. Both clear once the student opens the tab (tracked per browser).
- The required HubSpot deal property is `flight_documents` (multi-line text), the same one the dashboard writes.
- Tests: `node tests/flight-documents.test.mjs`

## Program arrival details

On the Flights dashboard the team sets each program's **arrival window** (a date with from and to times), **arrival airport**, **departure date** and **departure airport**, either for the whole program or for one student. They're stored on the deal:
- `program_arrival_window_start` and `program_arrival_window_end` (date and time)
- `program_arrival_airport`
- `program_departure_date` (date)
- `program_departure_airport`

Arrival times are **local time at the airport**. They're stored as that wall-clock time with a Z and always formatted in UTC, so nobody's timezone shifts them.

`get-flight-documents.js` returns these values as `arrival`. The portal shows a **Program arrival & departure** section at the top of VISAS, FLIGHTS & INSURANCE. It reads like "Arrive on Mon, Feb 1, 2027, 8:00am – 2:00pm local time", and reminds students booking their own flights to get approval from info@ first. It's hidden until at least one value is set.
