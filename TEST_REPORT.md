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

## v97 — ZainMed Module Guide (internal)
| Item | Status |
|---|---|
| New menu "📖 Module Guide": 38 entries covering every existing module (purpose, why, tasks, who can use [computed from the real role permission presets], features, steps, hospital example, related modules, precautions) | Passed (Chromium: every NAV module has an entry; related links valid) |
| Search, category filter, detail view, related-module buttons, "Module kholen" (respects user permission) | Passed |
| Implemented vs partial marked separately; "Planned" list (ER/triage, OT, blood bank, ambulance, insurance, DICOM, double-entry ledger, real PDF, off-site backup, payroll/leave…) shown as NOT available | Passed |
| Guide text is Roman Urdu/English; not in the Urdu-script dictionary | Pending |
| Illustrations/diagrams per module | Not done (icons only) |

## v98 — Lab verify / doctor-approve permissions (server-enforced, optional strict mode)
| Item | Status |
|---|---|
| New user flag "Verifier"; "approver"/"verifier" changes now recorded in permission-change audit | Passed |
| Finance → Approval limits: "Strict" switch (default OFF so current workflow is unchanged) | Passed (UI) |
| Strict ON: verify / un-verify only Owner, real Admin, Lab Supervisor or Verifier; doctor approval only Owner, Admin, Doctor or Approver — enforced in labPrepare on the server (403) | Passed (hms.test.js, 9 cases) |
| verifiedBy / verifiedAt of an already-verified report cannot be overwritten by client (always) | Passed |
| Print / Export permissions | Not done: browser print/CSV cannot be enforced server-side; only data-read permissions are enforceable (already server-side) |
| Live TiDB + real roles on staging | Pending |

## v99 — Premium design layer + login upgrade
| Item | Status |
|---|---|
| Premium design system (tokens --zp-*): solid surfaces, navy sidebar, clean topbar, cards, stat cards, buttons, forms, tables, badges, modals — one CSS layer for every module; light + dark scheme | Passed (screenshots: phone 390, tablet 820, desktop 1366; no horizontal overflow) |
| Default ON; switch "Premium look" in Settings → Appearance (off = old glass look, nothing removed) | Passed |
| Login: professional branded layout (lamp gimmick hidden), show/hide password, Remember me (username only), Forgot password (explains admin/owner reset — no fake email reset), mobile layout | Passed (Chromium) |
| Mobile: modals become bottom sheets above the nav bar | Passed |
| All existing UI tests (finance, MFA, sessions, users, guide, branch stock, limits, approval, dup, templates, big list, cards) + npm test 113/113 | Passed |
| Whole-app visual review of EVERY module screen on real iPhone/Android/iPad | Pending — only dashboard, finance, guide, login, modals reviewed in sandbox; send screenshots of any screen that looks off |
| Global search, notifications centre, breadcrumbs, per-table sorting/pagination everywhere | Not done (sidebar menu search, bell and page titles already exist; per-table sort/page only on big lists) |
| Owner Panel (master.html) separate enterprise styling | Not done (separate file, not touched) |

## v100 — Owner Panel enterprise look
| Item | Status |
|---|---|
| master.html: solid navy/indigo "Enterprise" identity, dark navy menu, flat buttons, refined cards/stat cards/account cards (status-coloured edge), modals, login | Passed (Chromium screenshots phone 390 + desktop 1366; no overflow; script syntax ok; npm test 113/113) |
| Mobile: menu becomes a scrollable tab row | Passed |
| No Owner Panel logic/API touched | Passed (CSS only) |
| Revenue analytics charts, payment records redesign, per-clinic stats pages | Not done (existing pages restyled by shared CSS only; Dashboard/Payments/Plans/Security screens not individually reviewed with real data) |

## v101 — Admission (IPD) discount approval
| Item | Status |
|---|---|
| Same "Approval limits → discount %" now also applies to admissions (gross = room rate x days + other charges); above limit needs a manager (Approver/Admin password) | Passed (approval.test.js, 8 tests: boundary 10%, owner/approver stamp, CRM leads unaffected, limit off = unchanged, unchanged discount not re-asked, forged approvedBy ignored) |
| Client approval prompt reuses the existing qPut approval dialog | Passed by code path (saveRecord→qPut); live admission screen test on staging Pending |
| Day count uses server UTC date (clinic is UTC+5): can differ by one day near the exact limit | Known limitation |

## v102 — Duplicate tests: server auto-clean + stuck offline queue fix
| Item | Status |
|---|---|
| Root cause found: queued offline saves rejected by the server as DUPLICATE stayed in the local outbox as "failed" and were re-shown in the list by the overlay, so duplicates reappeared and could not be removed | Fixed + Passed (Chromium ui_obdup: duplicate-rejected and stale failed ops are dropped from the queue) |
| Server removes duplicate tests by itself when the test list is requested (once per 5 min per clinic, same keep-best rule, audit DEDUPE_TESTS_AUTO) | Passed (dedupe.test.js) |
| "EK CLICK MEIN HATAYEIN" now says clearly when offline or when server.js is old (404) instead of silently doing nothing | Passed |
| Live TiDB delete of the real 1240-row list | Pending (staging; needs new server.js + index.html uploaded) |
| Needs internet: dedupe cannot run while the app shows 📴 Offline | Note |

## v103 — Purchase Order "Maal mil gaya" -> stock auto
| Item | Status |
|---|---|
| Receive form: dawa auto-match by name, qty, unit (tablet/strip/box), rate, batch, expiry, invoice, paid | Passed (Chromium ui_porecv) |
| Stock batch-wise barhta hai (pxAdd, FEFO), Purchase record (source "po", poId) khud banta hai, PO Received (receivedBy/At/purchaseId) | Passed |
| Double receive block (status server se dobara check) — stock dobara nahi barhta | Passed |
| Item jis ka dawa na chuna jaye: sirf PO mein Received, stock nahi | Passed |
| Order of writes: PO Received -> purchase -> stock; beech mein fail ho to saaf message | By design (live TiDB failure drill Pending) |
| Multi-branch: stock selected branch mein jata hai (pxAdd view) | Live check Pending |

## v104 — Staff Leave management + Module Guide "Planned" list corrected
| Item | Status |
|---|---|
| Staff → 🏖 Leave tab: request (type, dates, reason), balance table (used/quota), approve / reject / cancel | Passed (Chromium ui_leave) |
| Days count skips roster "Off" days; approve writes attendance "L" (Unpaid -> "A", salary deduction); already-Present days are not overwritten | Passed |
| Server leaveGuard: only Owner / Admin / Approver can approve-reject or write leave-day attendance; new request must be Pending; decidedBy/At set by server; core fields locked; decided leave editable by owner only; overlap + yearly balance check; quotas (cfg_leave) approver-only | Passed (leave.test.js, 4 tests) |
| Planned list in Module Guide no longer claims ER / OT / Blood bank / Ambulance / Insurance / Diet / CSSD / Maintenance are missing (they exist under Departments) | Fixed |
| Live TiDB, real phone | Pending |

## v105 — Storage meter + smaller uploads (MB bachat)
| Item | Status |
|---|---|
| Backup page: "Storage (MB)" card — total, files share %, top stores with bars (read-only; no record content sent) | Passed (Chromium ui_stor) |
| GET /api/usage/storage: per-clinic COUNT/SUM(LENGTH) only; Owner or non-custom Admin only | Passed (storage.test.js) |
| Patient document / radiology photos now max 1280 px, JPEG q0.70 (was 1600 px, q0.82); PDF upload cap 2 MB -> 1 MB with clear message | Passed |
| PDFs / slips are NOT stored on server (made in browser at the moment of printing; CDN libs cached by service worker) | Verified by code review (makePDF/lastPDF client-only) |
| No data is deleted automatically | By design |
| Live TiDB sizes, real phone photos | Pending |

## v106 — Double-entry Ledger + Encrypted (off-site) backup
| Item | Status |
|---|---|
| Finance → 📚 Ledger: journal (Dr/Cr) from visit bills, patient receipts (IPD/advance/refund), expenses, stock purchases, supplier payments; Trial Balance (Debit = Credit), per-account khata with running balance, Journal CSV, data-check warnings | Passed (ledger.test.js 2 tests + Chromium ui_ledger) |
| Ledger is derived on screen only: nothing new stored in DB (no MB) | By design |
| Scope limit stated on screen: pharmacy counter sales and unpaid IPD accrual not included; purchases treated as expense; not a replacement for an audited accounts | Documented |
| 🔐 Encrypted backup (.zmbak): AES-256-GCM + PBKDF2-SHA256 (250k), gzip-compressed, header authenticated; password never leaves the browser | Passed (Chromium ui_encbk, ui_encbtn) |
| Wrong password, tampered file, short password, cancel: all rejected without touching data; plain .json and .zmbak both restore | Passed |
| Plain JSON backup now compact (no indentation) | Passed |
| Real server-side PDF generator | Deliberately NOT built (would store/transfer MB); PDF/slip stay browser-made |
| Patient/Doctor portal, DICOM, payroll tax/EOBI, automatic cloud upload | Not built (see Module Guide → Planned) |
| Live TiDB, real phone, large real backup (memory on phone) | Pending |

## v107 — Clean Clinical design (design option A) applied
| Item | Status |
|---|---|
| Clean Clinical layer on top of Premium look: hospital-white surfaces, calm teal accent (all former blue accents -> teal), white sidebar with teal active pill, flat white bottom nav, solid teal hero, no rainbow glow, light login with teal side panel | Screenshots reviewed: laptop (dashboard, finance, login) and phone (dashboard, finance, login); no horizontal overflow |
| Settings → Appearance → "Clean Clinical design" switch (default ON; OFF = previous navy premium look); applies in Light scheme only, dark scheme unchanged | Passed (class toggle verified in Chromium) |
| No logic / data / API change (CSS + one cfg flag `clinical`) | By design |
| Not yet reviewed on real iPhone/Android/iPad, and not every module page checked one by one | Pending |

## v108 — Token Display (Appointments → 📺 TOKEN DISPLAY)
- Fullscreen "now serving" screen per doctor, derived from today's appointments queue (no new storage, no public endpoint, login required).
- Patient privacy: only first name + initial shown. Auto-refresh every 12 s.
- Passed: Chromium logic test (tvCompute/tvHTML: now/next order, cancelled ignored, name masked, empty state), page loads without JS errors.
- Pending: real TV/tablet check, live data.

## v109 — Prescription Templates (New Visit → Structured Medication Prescription)
- New store `rxtemplates` (server STORES + security.js read/write perms: newvisit/emr). Included in backup/restore automatically. Template "hatana" = active:false (no hard delete), audit RXTPL_SAVE / RXTPL_REMOVE.
- Template: name, doctor (ya poore clinic ke liye), dawaiyan (medicine/dose/frequency/duration/instructions). Lagane par duplicate dawai skip, baad mein edit ho sakti hai. Koi dawai khud suggest nahi hoti.
- Passed: npm test 122/122, Chromium logic test (visibility per doctor, clean), Chromium UI test (save → lagana → duplicate nahi → hatana).
- Pending: live server par asli doctor user se test (permission), phone par look.

## v110 — My Account & Profile picture permissions
- User modal: do naye tick: "My Account dekh sakta hai" (purane users ke liye pehle se ON, yaani kuch nahi badla) aur "Apni profile picture laga sakta hai" (default OFF). Owner / poora admin ko dono hamesha.
- Server enforce: /api/me/sessions, /sessions/revoke, /logins band agar My Account off; naya POST /api/me/photo sirf ijazat walay (ya admin) ke liye, sirf jpeg/png/webp data-URL, max ~120 KB; owner users ki photo Users modal se lagata hai.
- Password badalna / MFA band nahi kiye (forced password change aur security ke liye zaroori).
- Photo upar user-chip aur sidebar avatar mein nazar aati hai.
- Passed: npm test 124/124 (naya myacc.test.js), Chromium: myacc UI test, ui_users (naye checkboxes save), page syntax.
- Pending: live par asli user se (My Account chhupna, photo lagana), phone look.

## v111 — PHASE 1: Self-registration + Email OTP + 72-hour Free Trial
Status key: PASSED = sandbox mein chala; PENDING = live (MySQL/TiDB, asli Gmail, asli phone) par aap ko chalana hai.

| # | Requirement | Result |
|---|---|---|
| 1 | Self-registration (naam, email, mobile +92, password+confirm, terms, hospital wizard, unique Hospital ID) | PASSED (signup.test.js, ui_signup.js: poora wizard asli service logic ke saath) |
| 2 | Email OTP: expiry, resend + cooldown + cap, ghalat attempts lock, abuse limits, HMAC-hashed OTP | PASSED (signup.test.js) |
| 3 | Automatic 72h trial (server time, Owner se badalne wala) | PASSED (signup.test.js, plans.test.js) |
| 4 | Server-side countdown (trial_end_ms, /api/plan msLeft + serverNow; client banner device clock par nahi) | PASSED (plans.test.js, ui_trialbar.js) |
| 5 | Duplicate-trial prevention (email incl. Gmail dots/+alias, mobile, hospital+city, IP/din cap; permanent ledger) | PASSED (signup.test.js) |
| 6 | Automatic expiry (har request par planStatus; read-only, data safe) + reminder/expired emails (cron) | PASSED logic (plans.test.js, signup.server.test.js); cron/asli email PENDING |
| 7 | Owner Panel: trial ghante, OTP/limits settings, email status + test email, trial barhana, trial-lock hatana | PASSED (ui_master_reg.js, route/SQL checks); live PENDING |
| 8 | Owner Panel mein naye hospitals ki info (owner, email verified?, mobile, shehar, qisam, IP, trial baqi) + Naye Signups tab | PASSED (ui_master_reg.js) |
| 9 | Hospital Owner ka alag account/dashboard (clinic admin role, apni clinic ka alag data) | PASSED logic; live login PENDING |
| 10 | Existing plans/pricing integration (trial plan ki limits Plans & Prices se, upgrade purane Plan page se) | PASSED (plan 'trial' reuse; koi pricing hardcode nahi) |

Automated: `npm test` 141/141 (naye: signup 8, mailer 5, signup.server 3, plans +1). Chromium: ui_signup (wizard: validation errors, OTP ghalat/sahi, hospital step, success + dashboard entry, duplicate email), ui_master_reg, ui_trialbar. Regression: ui_users, ui_myacc, ui_guide, ui_fin, ui_porecv, ui_leave, ui_rxt2, ui_tv, chk.js sab pass.
SMTP client: fake SMTP server (plain + implicit TLS 465 with self-signed cert) par AUTH LOGIN, ghalat password, rejected recipient, header-injection tests pass. STARTTLS (587) aur Resend/Brevo sirf mock-fetch se test hue.

Safety: migration v8 additive hai (do naye tables + clinics ke naye columns, koi purani row/password nahi badla); chalne se pehle app khud automatic backup leta hai. Purane clinics: source='manual', trial_end_ms NULL => bilkul pehle jaisa. Owner panel se plan/expiry badalne par hi ghanton wali ghari band hoti hai.
NOT built in Phase 1 (jaisa agree hua): mobile OTP, Google Sign-In, online payment, invoices, subscription dashboard, SMS.
