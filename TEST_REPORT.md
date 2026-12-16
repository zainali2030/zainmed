# ZainMed — Test Report (Passed / Failed / Pending)

Date: 2026-12-14. Environment: sandbox (Node only). No real MySQL/TiDB, no browser, no live Vercel.

## PASSED (automated, `npm test` = 76 tests, 0 failed)
- Security: permissions (canUser/STORE_WRITE/STORE_READ), HMAC tokens, scrypt passwords, role checks
- Plans/subscription logic
- Ops: rate limiter, session revoke, password policy, encrypted backup (AES-256-GCM) round trip, per-clinic restore incl. webhooks table
- Hospital store (hms): MAR doses append-only, dispensing, I/O chart, care plan, escalation, radiology flow, discharge summary, locked records
- Lab: verify/approve rules, approved-report lock, critical value acknowledgement
- Webhooks: HMAC signature, SSRF blocking (private IP, http, bad ports), retry, no patient names in payload
- Departments (ER, ICU, OT, Blood Bank, Ambulance, Insurance, Diet, CSSD, Housekeeping, Infection): validation, lock rules, unique/double-booking, 403 without permission
- Permission change history (PERMISSION_CHANGE audit)
- Per-action add/edit/delete + refund/discount rules (logic tests; DB lookup part pending live test)
- Clinical notes (SOAP/round/referral/follow-up/addendum): validation, append-only, nurse blocked
- Pharmacy: stock adjustment, sale return (over-return blocked, refund cap, refund permission), controlled-drug rules
- Security Center alert rules (brute force, IP spread, backup age/failure)
- Pharmacy sales report + dashboard now net of returns (report case test)
- Lab sample label (Code128 barcode generation verified for Sample ID) + scan/find sample (UI not browser-tested)
- My Account & Sessions (device label parsing, own-history-only route; logout-all route existed and is reused)
- Radiology study images (JPG/PNG/PDF): store permissions + upload payload rules
- Branch / Ward / Shift scope: ward+branch resolution, overnight shifts, 30-min grace, row filtering, server write guards, history logging (logic + fake-DB tests); user-modal scope UI exercised in headless Chromium (branch→ward filtering, presets, custom shift)
- Bootstrap endpoint /api/stores now respects store permissions (it previously returned every store to any logged-in user)
- Multi-branch: per-clinic branch limit (Owner panel), branches API (limit, duplicates, no rename, permissions), branch stamping on new OPD/transaction records, branch-restricted users see/change only their branch, single-branch clinics untouched (server logic + fake-DB tests); client branch view filter logic tested
- New roles: Auditor cannot write clinical/financial data; Lab Supervisor limited to lab
- Syntax check: server.js and all 5 inline scripts of index.html compile; FEFO stock logic, vital flags, allergy warning, new reports and Excel export checked

## FAILED
- None in the automated tests above.

## PENDING (needs real environment — not tested)
- All SQL against real MySQL/TiDB: migrations 2–6, rate_limits, backups, restore, JSON_EXTRACT unique checks
- Browser click-through of every screen on iPhone/desktop
- Live Vercel: crons (backup 21:00 UTC, webhooks 21:30 UTC), response size limit (4.5 MB) with big backups
- Real webhook delivery to an external https endpoint
- Backup restore drill on a staging copy
- Load / concurrency testing

## NOT BUILT YET (honest list)
- Per-action permissions for view/approve/print/export (add/edit/delete/refund/discount are now server-enforced)
- Branch / ward / shift / assigned-patient restrictions; MFA; device/session list
- DICOM (real DICOM files; plain JPG/PNG/PDF attach is built), true PDF file (print dialog → Save as PDF is used), drug-interaction database
- Relational tables with foreign keys (data is JSON in `records`), off-site automatic backups
- WebSockets, sharding, consistent hashing (not suitable for Vercel serverless)

## Staging checklist for owner
Login → new visit → admission → vitals → MAR dose → radiology verify → pharmacy sale → department record (ER/OT) → backup → restore on a test clinic.

## Known limits (pharmacy controls)
- Apply is 2–3 separate saves (stock, then status). If the network drops in between, the entry stays "Pending" — check stock before pressing Apply again.

## Branch / Ward / Shift — how it works
- Ward has a **Branch** name (Admission → Wards). User has Branch, Wards (optional) and Shift (Morning 07–15, Evening 15–23, Night 23–07 or custom). Empty = no limit. Only the Owner edits users.
- Server hides other wards'/branches' admissions, beds, nursing charts and hospital records from that user, and refuses writes for them (403).
- Shift: clinical entries (nursing, MAR, I/O, care plan, notes) are refused outside the shift (+30 min handover). Reading is still allowed.
- Time zone: default Pakistan (UTC+5). Other zones: set Vercel env `CLINIC_TZ_OFFSET_MIN` (e.g. 240 for UTC+4).
- Branch-wise now: visits, payments, appointments, lab reports, radiology (ultrasound) reports, expenses, and hospital records that are not tied to a ward (radiology, departments, pharmacy returns). IPD is split by ward → branch.
- Shared by all branches (not split): patients list (one MR number), doctors, tests, staff, **pharmacy stock/sales (inventory)**.
- Pending (needs live test): real MySQL query behaviour of the filtered endpoints; all screens in a real browser.

## Multi-branch — how the Owner uses it
1. Owner panel → clinic → Edit → **Branches allowed** (1 = single branch, nothing changes for that clinic). Save.
2. In that clinic: sidebar **Branches** → Add branch (up to the limit). Names cannot be renamed; switch off instead.
3. Admission → Wards: give each ward its Branch.
4. Users → pick the user's Branch (and wards/shift). That user then sees only that branch; every record they create is stamped with it automatically.
5. Owner/Admin: choose a branch in the top bar to work in it (new records get that branch). "All branches" = view everything; new records stay unassigned.
6. Old records (made before branches): Branches page → "Assign old records" (Owner only). **Take a backup first.**
- Database change: migration 7 adds `clinics.max_branches` (default 1). A backup is taken automatically before migrations (needs the backups table, which exists since Phase 1).
- Pending live test: JSON_SET bulk update on real MySQL/TiDB; all screens in a real browser.

## Fix: baar baar refresh / ID cards (v82)
- Passed: apni likhi cheezein, audit noise aur 8 second ke andar touch par pulse page redraw nahi karta (ls_test.js)
- Passed: current page refresh ke baad yaad rehta hai (sessionStorage)
- Passed: Doctor / User ID card (A4, 58mm, 80mm) HTML check
- Pending: asli iPhone par click-through

## Package total, Transfer, ID cards (v84)
- Passed: Package / Fixed total (bill = likha hua amount; discount ya adjustment khud; clear karne par purana hisab) — ui_cards.js
- Passed: Billing se Transfer: doctor / department (visit history), branch (server route, visit + payments, permissions, audit) — transfer.test.js
- Passed: Ward transfer admission form ko patient bhar kar kholta hai (code check; asli click-through pending)
- Passed: Role ke hisab se 6 card designs (doctor, nurse, lab, pharmacy, accounts, patient, baqi staff) — A4 portrait front/back + 58/80mm
- Pending: asli iPhone/MySQL par click-through, photo upload, print

## User Management upgrade + temporary password + hygiene (v85)
- Passed: Users page dashboard (Total/Active/Disabled/Suspended/Archived, role-wise, department-wise, recent logins, security alerts), 8 filters, Staff ID / photo / designation / department / ward / shift / last login columns, Export CSV, Profile view (ui_users.js, Chromium)
- Passed: Suspend, Reactivate, Disable, Archive; fixed admin / own account / last active admin cannot be disabled (ui_users.js)
- Passed: Reset password (temporary password), edit keeps old fields (photo, wards, shift), validation of email / CNIC / mobile / duplicate Staff ID
- Passed: Temporary password -> forced change screen, server blocks every other API until changed (account.test.js), old sessions revoked, wrong-password rate limit, audit entry
- Passed: Suspended / Archived accounts cannot log in (login check)
- Passed: config.json removed from vercel.json includeFiles, added to .gitignore
- Pending: MFA / 2FA, per-device session list, Hospital Owner dashboard, custom role templates, approve / verify / print / export permission actions, real MySQL + iPhone click-through

## v86 — Two-step verification (MFA / TOTP)
Passed (automated, 87 unit tests + Chromium UI): RFC 6238 vectors, +-1 step window, replay rejection, secret sealed (AES-256-GCM), recovery codes hashed and single-use, login step 2 only accepts an `m` token (never usable as a session), wrong code logged as `mfa-bad`, rate limit, owner MFA reset (revokes sessions), MFASETUP gate for "MFA required" users, user record never exposes `mfa` (only `mfaEnabled`), client cannot overwrite `mfa` via /users, offline login refused for MFA users, UI: login prompt, setup (QR + key), recovery codes, forced setup not dismissable.
Pending (needs real environment): live Vercel/TiDB run, real Authenticator app scan on iPhone, phone clock drift case.

## v87 — Owner Dashboard
Passed (Chromium, sample data): OPD/IPD counts, bed occupancy, collection/expenses/net/outstanding, doctor and nursing activity, department bill, lab pending, pharmacy low/expired, attendance, backup + login status (Owner only), range switch, CSV button, no page errors.
Note: all figures come from data already loaded in the app for this hospital only (no cross-hospital data). Pending: real-data check on the live site.
