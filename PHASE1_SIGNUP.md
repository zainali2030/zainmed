# ZainMed — Phase 1: Self-registration + Email OTP + 72h Free Trial

## Kya bana
- **Login page par naya button** "🏥 Register karein — free trial" → 4-step wizard: Account → Email OTP → Hospital ki tafseel → Mubarak screen (Hospital ID + username) → seedha dashboard.
- **Server (server.js + signup.js + mailer.js)**: `/api/signup/config|start|resend|verify|complete`.
- **Trial**: `clinics.trial_end_ms` (server clock). Khatam hote hi `planStatus` read-only kar deta hai (data safe). Owner panel se ghante badalte hain (default 72).
- **Owner Panel**: naya tab **🆕 Naye Signups** (settings, email status, test email, stats, suspicious IPs, recent signups) + Accounts cards par self-signup info + "⏱ Trial barhayen" + "🔓 Trial lock hatayen".
- **Emails**: OTP, welcome (Hospital ID + trial end), reminder (khatam hone se ~36 ghante pehle), trial-expired. Daily cron (`/api/cron/webhooks`) + non-Vercel par har ghante.
- **Mail provider structure**: `mailer.js` registry — `smtp` (Gmail) abhi; `resend` aur `brevo` adapters tayyar (sirf `MAIL_PROVIDER` + key). Naya provider = ek function.

## Aap ko kya karna hai (deploy se PEHLE ki zaroorat nahi — deploy aap ki marzi)
1. **Database backup**: Owner Panel → Settings → Full backup download (migration se pehle app khud bhi auto-backup leta hai).
2. **Gmail App Password**: Google Account → Security → 2-Step Verification ON → App passwords → "ZainMed" → 16 huroof ka password.
3. **Vercel → Settings → Environment Variables** (Production):
   - `SMTP_USER` = aap ka Gmail address
   - `SMTP_PASS` = App Password (spaces chalte hain)
   - `MAIL_FROM` = `ZainMed <aap@gmail.com>` (optional)
   - (Resend baad mein: `MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `MAIL_FROM`)
4. GitHub par ye files upload: `server.js, plans.js, signup.js, mailer.js, index.html, master.html, sw.js, vercel.json, package.json` (+ tests). Phir Vercel redeploy.
5. **Live test**: Owner Panel → Naye Signups → "Email service" mein apna email likh kar **Test email bhejein**. Phir login page se asli registration karke dekhein.

## Rollback
- Purane code par wapas jane se kuch nahi bigarta: naye tables/columns ko purana code ignore karta hai.
- Pre-migration backup: Owner Panel → Security & Backups.

## Security notes
- OTP sirf HMAC hash ke taur par DB mein; 6 ank, 10 min, 5 ghalat koshish par lock; resend cooldown + cap; har IP par rate limit.
- Password signup ke waqt hi hash; registration mukammal hote hi `pass_hash` signups se mita diya jata hai.
- Signup token 32-byte random, DB mein sirf uska hash.
- Disposable email domains band (Owner se on/off). Gmail dots/+alias same email ginti hoti hai.
- `log` mail provider production mein refuse hota hai (fake OTP nahi).

## Abhi nahi (agle phases)
Mobile/SMS OTP, Google Sign-In, online payments, invoices, subscription dashboard, notification templates editor.
