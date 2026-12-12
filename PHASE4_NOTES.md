# Phase 4 — Integrations & scalability (what was built, what was NOT)

## Built: outbound webhooks
- Menu: **Integrations (Webhooks)** (Owner or users with the Settings permission).
- Events: new visit, payment recorded, patient admitted / discharged, lab report approved, radiology report verified, prescription dispensed.
- Each delivery is an HTTPS POST with headers `X-ZainMed-Event`, `X-ZainMed-Delivery` (unique id, use for de-duplication), `X-ZainMed-Timestamp`, `X-ZainMed-Signature` = `sha256=HMAC_SHA256(secret, timestamp + "." + rawBody)`.
- Payloads contain ids / amounts / statuses only — no patient names.
- Safety: https only, no credentials in URL, ports 443/8443 only, DNS result checked against private / loopback / link-local ranges (SSRF), redirects not followed, 3 s timeout, max 5 webhooks per clinic, secret shown once.
- Reliability: first attempt inside the request (max ~3.5 s wait). Failed attempts are logged and retried by the daily Vercel cron (`/api/cron/webhooks`, needs `CRON_SECRET`) or by the **Retry** button; after 5 tries a delivery is marked `dead`.
- New tables (migration 6): `webhooks`, `webhook_log`. They are NOT part of the clinic backup/restore yet.

## Not built (and why)
- **WebSockets**: Vercel serverless functions cannot hold open connections. The app already refreshes other devices through the lightweight `/api/sync/pulse` poll. True push needs a separate always-on service or a managed provider (Pusher / Ably / Supabase Realtime). Decision for the owner.
- **Consistent hashing / sharding**: only useful with several database servers. One MySQL with indexes is correct at current scale; revisit when a single database is the bottleneck.
- **TLS/SSL**: Vercel terminates TLS; the app already sends HSTS and nosniff headers.
- Hourly retries: Vercel Hobby crons run once a day. A Pro plan allows more frequent crons.

## Scalability notes (honest)
- All clinic data sits in one JSON `records` table (clinic, store, id). Fine for thousands of records per clinic; very large clinics will need real indexed tables for visits / payments.
- Patient documents are stored in MySQL; moving them to object storage (S3 / R2) is the first scaling step.
- Rate limiting is already shared through MySQL so it works across serverless instances.
