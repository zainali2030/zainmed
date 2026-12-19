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

## v88 — Finance & Accounts
Passed: P&L (billed/received/receivable/expenses/purchases, accrual + cash profit, department revenue, expense categories), Supplier ledger (AP) with payments, Receivables aging (AR), Purchase Orders (draft, Admin/Owner approve/receive/cancel — enforced on the server in security.js `moneyViolation`, print), Cash Book with CSV. Chromium UI test + fin.test.js; full suite passes.
Not done yet (honest list): refund/discount approval workflow, full general ledger (double-entry), IPD dues inside AR, department cost allocation, PO "received" does not add stock automatically (purchase is entered separately in Medical Store).

## v89 — Role templates + permission preview
Passed (Chromium): save current permission set as a named template (stored in settings record `roletpl`), apply to a new user (role, modules, denied actions, refund/discount, sub-modules, settings allow-list), replace-on-same-name, delete, permission preview; saved user carries the template's permissions. Existing user-management UI test still passes.
Not done (honest): extra action permissions Approve / Verify / Print / Export and data scopes (department / assigned patient / own record) — Print/Export can only be hidden in the browser, so they are not added until they can be enforced on the server. Template changes do not alter users who already have it applied (by design).

## v90 — Double-save protection
Cause: the old click guard only blocked a second click within 1.8 s; on a slow network a second Save after that created a second record.
Fix: every Save/Add/Pay/Print-type button is now blocked while ANY write request is still running (up to 20 s); Supplier payment and Purchase Order also disable their button and refuse an identical record (supplier+amount+date+method / supplier+items on the same day).
Passed (Chromium): slow save (4 s) + second click at 2.3 s -> one record; identical supplier payment refused with a message; different amount accepted; in-flight counter counts writes only (GET not counted). Existing tests pass.
Pending: other old screens (visits, payments, expenses, patients) get the generic in-flight guard but have no data-level duplicate check; the server does not de-duplicate by content.

## v91 — One name = one record, faster medicine scan
Duplicate names: the server now refuses (HTTP 409 "already in the list") a second Lab / Ultrasound / Injection test with the same name+type, and a second medicine with the same name+company. Names are compared ignoring case, spaces, dots and dashes ("C.B.C" = "cbc"). Bulk saves (seed, common tests, import) silently skip duplicates, so two devices/tabs seeding at once can no longer create 2-3 copies (the likely cause of the triple entries). Editing the price of an old duplicate still works; renaming it into another existing name is refused. The browser shows the same check, a "N duplicates found" notice, and the existing "Duplicate Hatayein" button now uses the same name rule (old reports are not touched).
Scan speed: photos are sent at 1400 px / JPEG 75 % (was 1800 px / 85 %; live camera used to encode a full-size frame twice), several photos are prepared in parallel, barcode is still read from a larger 1920 px copy. Synthetic 4032x3024 photo: 1.33 MB -> ~0.28 MB per photo.
Passed: uniq.test.js (4), Chromium: duplicate refused in test modal, scan request size/parallel + form filled. Full suite passes.
Not measurable here: real AI answer time (depends on Gemini/network) and real camera photos; real TiDB run of the JSON_EXTRACT duplicate lookup.

## v92 — Faster scan (hedged AI call) + Refund/Discount approval
Scan: the AI request no longer waits for a slow/failed model: if the first model has not answered in 6 s the next model is started in parallel (first good answer wins), the last model that worked is tried first next time, the model list is not awaited on cold start, output capped at 600 tokens, temperature 0. gemini.test.js (3): slow first model -> answer in <800 ms of test time, error -> next model at once, sticky model, all-fail error, sequential path unchanged for other features. Real Gemini speed cannot be measured here.
Approval: owner sets limits (Finance -> Approval limits): refund above X, discount above Y % of bill (blank = off = old behaviour). A user without approval rights who exceeds a limit gets "Manager approval required"; an Admin or a user marked "Approver" types their username + password (+ authenticator code if their MFA is on) and the server issues a 5-minute, single-purpose token bound to kind, amount and the requesting user; approvers cannot approve themselves. Enforced on the server for single and bulk saves (approvedBy/approvedVia can only be set by the server); every grant is written to the audit log; the token can never be used as a login session. approval.test.js (7) + Chromium UI tests (approval modal, limits tab, user "Approver" tick).
Not covered (honest): discount approval is for OPD/visit bills only (admission discounts not yet); offline refunds above the limit are queued and refused when they sync.

## v93 — Duplicate tests cleanup + fast long lists
Why the list was 3x: duplicates created earlier (default list seeded more than once from different devices) were already in the database; v91 blocks new ones but did not remove old ones.
Fix: red banner "N duplicate naam mile" with one-click cleanup. Cleanup now runs on the server in one request (was one request per duplicate): keeps one record per type+name (prefers the one with a report format, then with price, then active, then oldest), deletes the rest in chunks, audit log entry DEDUPE_TESTS; needs delete permission. Old bills/reports are not touched (they carry their own copy of name/price).
Speed: price list draws 60 rows at a time ("Aur dikhayein"), search is debounced, one click handler for the whole list instead of thousands. Test with 1239 rows (413 names x 3): draw + banner + show-more + search + cleanup all pass in Chromium; dedupe.test.js (2) passes; full suite passes.
Not tested: real TiDB DELETE ... IN (...) on live data.

## v94 — IPD dues in Receivables + per-device sessions
| Item | Status |
|---|---|
| Finance > Receivables now lists OPD visit balances AND admission (IPD) balances (Cancelled excluded), Type column, aging, CSV | Passed (Chromium UI test: OPD Rs.300 + IPD Rs.2,600) |
| Each login (password and MFA) recorded in user's session list (max 10) | Passed (sessions.test.js) |
| GET /api/me/sessions marks current device; POST /api/me/sessions/revoke {id} or {others:true}; cannot revoke current via this route; audit SESSION_REVOKE | Passed (sessions.test.js, 3 tests) |
| Revoked token id rejected by existing ops.sessionRevoked | Passed |
| My Account "Logged-in devices" card with per-device Logout + "Logout all other devices" | Passed (Chromium UI test) |
| sessions list hidden from publicUser; preserved on admin user edit | Passed (code review + npm test 107/107) |
| Live MySQL/TiDB, real multi-device login on Vercel | Pending (staging) |

## v95 — Urdu UI coverage for new pages
| Item | Status |
|---|---|
| Urdu dictionary extended (+108 entries): Finance & Accounts (all tabs), Owner Dashboard, My Account, Logged-in devices | Passed (Chromium scan with Urdu selected: only dynamic/data strings remain English) |
| Translation length limit raised 80 → 220 chars so long help lines translate | Passed |
| Existing UI tests (finance, MFA, sessions, users, owner dash, templates) and npm test 107/107 | Passed |
| Modals (MFA setup, approval prompt, user form), Lab/Pharmacy deep screens, print/PDF outputs in Urdu | Pending (not scanned; right-to-left layout on real iPhone not checked) |

## v96 — Branch-wise pharmacy stock
| Item | Status |
|---|---|
| Product stock per branch (product.bstock); legacy stock = "Main / unassigned" (old data untouched) | Passed (bstock.test.js, Chromium ui_bstock) |
| Branch chosen => whole pharmacy (sale FEFO, purchase, return, adjust, scan-add) works on that branch's stock; saves back only to that branch | Passed (pxTake/pxAdd on view, raw round-trip) |
| Server merge: branch user can change only own-branch stock; other branches + Main come from server; forged/stale writes ignored | Passed (3 tests) |
| Sales / purchases / supplier payments / POs stamped with branch; branch user sees only own; products catalog shared | Passed |
| POST /api/inventory/transfer (Main<->branch<->branch): server-side, qty/batch checks, branch user can only send out of own branch, audit STOCK_TRANSFER, stocktransfer record | Passed (stock total conserved) |
| UI: banner, Stock Transfer modal, Branch Stock table | Passed (Chromium) |
| Backup/restore includes bstock + stocktransfer (same inventory store) | Passed by design (same store), restore drill Pending |
| Live MySQL/TiDB, real 2-branch concurrent sales | Pending (staging). Note: same-branch simultaneous writes to one product can still overwrite each other (as before); cross-branch cannot |
| ui_scope.js was already failing before this change (stale test harness) | Not related; unchanged |
