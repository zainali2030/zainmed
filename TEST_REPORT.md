# ZainMed — Test Report (Passed / Failed / Pending)

Date: 2026-12-14. Environment: sandbox (Node only). No real MySQL/TiDB, no browser, no live Vercel.

## PASSED (automated, `npm test` = 62 tests, 0 failed)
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
- DICOM/image upload for radiology, true PDF file (print dialog → Save as PDF is used), drug-interaction database
- Relational tables with foreign keys (data is JSON in `records`), off-site automatic backups
- WebSockets, sharding, consistent hashing (not suitable for Vercel serverless)

## Staging checklist for owner
Login → new visit → admission → vitals → MAR dose → radiology verify → pharmacy sale → department record (ER/OT) → backup → restore on a test clinic.

## Known limits (pharmacy controls)
- Apply is 2–3 separate saves (stock, then status). If the network drops in between, the entry stays "Pending" — check stock before pressing Apply again.
