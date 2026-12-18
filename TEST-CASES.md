# RentTrace — manual test cases

Load the data first: `npm run seed:demo -- --reset`, which keeps every real account. All demo passwords are `RentTrace-Demo-2026!`.

| Account | Email |
| --- | --- |
| Admin | admin@renttrace.demo |
| Staff | staff@renttrace.demo |
| Customer A | ananya@renttrace.demo |
| Customer B | rahul@renttrace.demo |
| Customer C | meera@renttrace.demo |
| New customer (no rentals) | kiran@renttrace.demo |

Tip: use a normal window for staff and an **Incognito** window (Ctrl + Shift + N) for the customer.

## Renter camera (pickup and return photos)

| # | Item | Sign in as | Steps | Expected |
| --- | --- | --- | --- | --- |
| R1 | CAM003 | Customer A | My rentals → yellow banner → **Take pickup photos** → **Open camera** → allow the camera → take 2 photos → add a caption → **Upload** | "2 pickup photo(s) saved". The row shows "2 pickup · 0 return". |
| R2 | CAM003 | Customer A | Open **Photos** for CAM003 | The **Return** section says photos can be added once you have collected the item; there's no return button. |
| R3 | CAM003 | Customer A | In the camera window, click **Block** when the browser asks for camera permission | A clear "permission denied" message. **Choose from device** still works. |
| R4 | any | Customer | Try to add an 11th photo to one step | "You can add at most 10 … photos". |
| R5 | TRI001 | Customer B | Open **Photos** | Pickup shows 2 photos and says it's closed after 24 hours. **Take return photos** is available. |
| R6 | GMB001 | Customer C | Open **Photos** (returned 3 hours ago) | Return photos can still be added (24-hour window). |
| R7 | GMB001 | Staff | Inspections → GMB001 post-rental | The **Renter's own photos** card shows the pickup and return photos next to the staff photos. |
| R8 | MIC001 / GMB001 | Customer B | Open another customer's booking photos (you can't reach them from the UI) | Not shown. The API returns 403. |
| R9 | any | Customer | Upload a renamed text file as `.jpg` via **Choose from device** | Rejected: "not a JPEG, PNG or WebP image". |
| R10 | CAM003 | Staff | Open the item → **Memory timeline** | A "Renter evidence" memory, labelled as customer-taken (not a staff inspection). |

## Bookings

| # | Item | Sign in as | Steps | Expected |
| --- | --- | --- | --- | --- |
| B1 | CAM003 | Staff | Bookings → approve Meera's request that overlaps Ananya's dates | Refused: "already booked for an overlapping period". |
| B2 | CAM003 | Staff | Approve Rahul's later request | Approved. |
| B3 | CAM003 | Staff | Ananya's approved booking → **Issue** without an inspection | Refused: "Complete the pre-rental inspection" (the button shows **Pre-rental inspection** instead). |
| B4 | CAM001 | Customer A | Book CAM001 starting today | Refused: CAM001 is booked until today (rented to Customer B). |
| B5 | any | Customer | Pick an end date before the start date, or a past start date | Error shown; nothing saved. |
| B6 | TRI001 | Staff | Today page | TRI001 is listed under **Expected returns** (overdue). Payment shows **Partially paid**. Record a payment until it shows **Paid**. |
| B7 | CAM003 | Customer C, then Customer B | My rentals → booking history | Meera sees her **Rejected** booking (staff see the reason in Bookings); Rahul sees his **Cancelled** one. |
| B8 | — | Kiran | Sign in | Empty states: "No active rentals", "No reports yet", "No disputes". |

## Inspections and damage

| # | Item | Sign in as | Steps | Expected |
| --- | --- | --- | --- | --- |
| I1 | GMB001 | Staff | Open the post-rental inspection → **Complete inspection** | Blocked until the possible scuff is verified. |
| I2 | GMB001 | Staff | **Verify** → "Was already there" with a reason → Complete | Allowed. The memory timeline shows the human-verified outcome. |
| I3 | GMB001 | Staff | **Run AI comparison** (needs a Groq key) | Findings labelled *previously recorded*, *possible new* or *uncertain*, with confidence. Nothing is charged automatically. |
| I4 | TRI001 | Staff | Open the pre-rental inspection | **Missing: quick-release plate**. |
| I5 | CAM001 | Staff | Today → Mark returned → Start return inspection | The right panel recalls the old scratch from Hindsight. |

## Disputes, repairs, items

| # | Item | Sign in as | Steps | Expected |
| --- | --- | --- | --- | --- |
| D1 | MIC001 | Staff | Disputes → MIC001 | There's no "Resolve" form ("Only an administrator can make the final decision"). |
| D2 | MIC001 | Admin | Resolve as Partial with an amount | Resolved. Customer A is notified. The decision appears in the MIC001 memory. |
| D3 | PRJ001 | Admin | Open the resolved dispute | The final decision and the memory evidence are shown. |
| M1 | MIC001 | Staff | Repairs → complete the in-progress repair | MIC001 becomes **Available**. The repair outcome is remembered. |
| E1 | LGT001 | Admin | Item → 🗑 delete | **Deleted** (no history). |
| E2 | CAM002 | Admin | Item → 🗑 delete | **Retired**, not deleted, because it has history. (CAM001 is refused while it is rented.) |
| E3 | DRN001 | Staff | Patterns → **Run reflection** (needs Hindsight Cloud) | Mentions the recurring gimbal fault and the repair that didn't hold. |

## Sign-in

| # | Steps | Expected |
| --- | --- | --- |
| A1 | Wrong password | "Invalid login credentials". |
| A2 | Customer opens `/app/admin` by typing the address | Redirected to their own dashboard. |
| A3 | **Continue with Google** | Lands in the app as a customer. If anything is misconfigured, the page now shows why. |
| A4 | Forgot password → open the newest email on the same computer | The "Choose a new password" page works. An old link shows "expired or already used". |

Automated coverage of these cases: `npm test` (integration suites `renter-photos`, `seed-scenarios`, `api`, `database`, `cam001-demo`, `resilience`).
