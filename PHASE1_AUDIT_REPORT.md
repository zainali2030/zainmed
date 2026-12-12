# ZainMed Phase 1 — report

Tested: `npm test` = 38 tests, all pass (security, plans, ops). NOT tested: a real MySQL server and a real browser (not available in my workspace). All new SQL is therefore untested on MySQL; please run the staging checklist at the bottom before using it with real patients.

## Done (Phase 1)
| Area | What was done |
|---|---|
| Tests / scripts | `npm test` fixed (was pointing at a missing folder); 38 tests; `security:secrets` path fixed |
| Store permissions | counters / audit / xrayimg / trash locked down (already in zip) + tests |
| Public API | no `adminUser`; real client IP (Vercel header, or TRUST_PROXY); fixes a bug where all Vercel users looked like one IP |
| Rate limiting | login, IP, owner-panel and booking limiters now stored in MySQL (`rate_limits`), memory fallback if DB fails |
| Owner key guessing | wrong owner key on ANY /api route is now counted and locked (was only counted on /api/master) |
| Sessions | token has version + id; `POST /api/logout` revokes it; logout-all; password change revokes old sessions; admin sync keeps revocations |
| Passwords | server-side policy (8+ chars, no common/username/repeated); clinic admin and users must differ from the Owner password |
| Login history | `login_log` table; Owner Panel shows recent logins + suspicious IPs (5+ failures / 24 h) |
| Owner audit | owner log now stores IP and device |
| Migrations | `schema_migrations` with numbered additive migrations, rollback SQL noted, backup before migrating |
| Backups | manual / daily / weekly / monthly, retention, verified on creation, AES-256-GCM with BACKUP_KEY, history, failed-backup banner, download |
| Restore | per-clinic restore: verify, identity check, safety backup, transaction with rollback |
| Config | `.env.example`, install/ops guide, placeholders replaced, `vercel.json` cron + `*.mp4` |

## Still open / honest limits
1. Backups live in the same MySQL server (not a separate location). Download copies regularly. Off-site storage (S3 etc.) needs credentials from you.
2. Vercel limits a response to ~4.5 MB, so large backups cannot be downloaded from the browser there.
3. Restore is per clinic; restoring the platform tables (accounts, plans, payments) is not included.
4. Patient documents are stored inside MySQL (`patdocdata`); a private object store is a Phase 2 decision. Upload type/size checks still need a detailed review.
5. Fixed role set (admin, receptionist, lab, medical store, distributor + custom permissions). Doctor/Nurse/Cashier/Pharmacist presets come with Phase 2.
6. Refresh-token rotation and CSRF are not needed (Bearer-token API, no cookies), so they were not added.
7. Redis is not used; MySQL is the shared store (simpler on Vercel).

## Staging checklist (do once on a COPY of your database)
1. Deploy, open the site: Vercel logs should show migrations 1–5 applied; Owner Panel opens.
2. Wrong password 8 times for one user: 9th attempt says "Too many failed attempts"; Security page lists the failures.
3. Login, press Logout, then reuse the old token (or use the back button): API must answer 401.
4. Owner Panel > Security & Backups > create backup > Check > Download.
5. Restore a TEST clinic from that backup (type its ID); confirm patients are back and a "Before restore" backup exists.
6. Set BACKUP_KEY, create another backup; the size column shows 🔒 and restore still works.
