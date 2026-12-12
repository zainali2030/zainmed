# ZainMed — install, deploy, backups (Phase 1)

## Local (Windows)
1. Install Node 22 and MySQL 8. Create a MySQL user (not root): `CREATE USER 'zainmed_app'@'localhost' IDENTIFIED BY '...'; GRANT ALL ON abraj_medical_center.* TO 'zainmed_app'@'localhost';`
2. Copy `.env.example` to `.env` (or fill `config.json`), set DB_*, then run `npm install`, `npm run security:secrets`, `npm test`, `npm start` (or double-click `start.bat`).
3. Open http://localhost:4000/ and http://localhost:4000/master.html.

## Linux production
`npm ci --omit=dev`, set the same variables in a systemd unit (or pm2), run behind nginx with Let's Encrypt (`certbot --nginx`), set `TRUST_PROXY=1`, force HTTP->HTTPS in nginx. Node serves HSTS when it sees https.

## Vercel
Add the variables above in Project Settings. `vercel.json` already has a daily cron (`/api/cron/backup`, 21:00 UTC = 02:00 Pakistan). It needs `CRON_SECRET`. Note: Vercel limits one response to ~4.5 MB; a backup bigger than that cannot be downloaded from the browser (it is still stored and can be restored from the Owner Panel).

## What starts automatically
* `schema_migrations` table: numbered, additive migrations (rate_limits, login_log, backups, owner_log ip/device). Each migration has its rollback SQL noted in `server.js` (`MIGRATIONS[].down`). A full backup is taken before pending migrations if the backups table already exists.
* Login / owner-panel / booking brute-force counters live in MySQL (`rate_limits`), so all server instances share them. If MySQL is unreachable the in-memory limiter takes over.
* Sessions: logout revokes the token on the server; "log out everywhere" (`POST /api/logout {"all":true}`); changing a user's password revokes that user's old sessions.

## Backups (Owner Panel > Security & Backups)
* Types: manual, daily (keep 7), weekly (keep 4), monthly (keep 6), before-restore (keep 10), before-migration (keep 5).
* Every backup is verified right after it is created (checksum + structure). `Check` re-verifies it later.
* With `BACKUP_KEY` set, stored backups are encrypted (AES-256-GCM). Lose the key = cannot restore. Store it in a password manager, separate from the server.
* Restore = ONE clinic (records + counters) from any stored backup. Steps run in this order: verify the backup, check the clinic exists, take a safety backup of that clinic, then replace data inside one transaction. Any error = rollback, live data untouched.
* Limitation: backups are stored in the same MySQL server. For a real off-site copy, download the file regularly (⬇️) and keep it elsewhere.

## Tests
`npm test` runs security, plans and ops tests (no database needed).
