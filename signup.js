/* ============================================================
   signup.js — hospital self-registration (Phase 1): email OTP + automatic 72-hour trial.
   Yahan koi express / MySQL nahi: sab kuch "deps" (store, mailer, hash, clock) se aata hai, is liye poora logic test hota hai.
   Server.js sirf MySQL store aur routes jodta hai.
   Mobile OTP / Google Sign-In baad ke phases ke liye: signup row mein mobile + "verify" ke methods alag rakhe gaye hain (verify.email / verify.mobile).
   ============================================================ */
"use strict";
const crypto = require("crypto");

const DEFAULT_CFG = {
  enabled: true,            /* Owner panel se band/chalu */
  trialHours: 72,           /* free trial ke ghante (server ka waqt) */
  otpTtlMin: 10,            /* OTP kitni der chalta hai */
  otpMaxAttempts: 5,        /* ghalat OTP ki hadd (phir naya OTP mangwana parta hai) */
  resendCooldownSec: 60,    /* dobara OTP ke beech kam az kam itna waqt */
  maxSendsPerSignup: 5,     /* ek registration par OTP ki kul hadd */
  maxStartsPerIpDay: 6,     /* ek IP se 24 ghante mein kitni registrations shuru */
  maxTrialsPerIpDay: 3,     /* ek IP se 24 ghante mein kitne trial */
  blockDisposable: true,    /* temporary / fake email domains band */
  signupTtlHours: 24,       /* adhoori registration itni der baad khatam */
  remindHoursBefore: 36     /* trial khatam hone se itne ghante pehle yaad-dahani email */
};
const clampInt = (v, d, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
function normalizeCfg(s) {
  s = s && typeof s === "object" ? s : {}; const d = DEFAULT_CFG;
  return {
    enabled: s.enabled === undefined ? d.enabled : !!s.enabled,
    trialHours: clampInt(s.trialHours, d.trialHours, 1, 24 * 90),
    otpTtlMin: clampInt(s.otpTtlMin, d.otpTtlMin, 2, 60),
    otpMaxAttempts: clampInt(s.otpMaxAttempts, d.otpMaxAttempts, 3, 10),
    resendCooldownSec: clampInt(s.resendCooldownSec, d.resendCooldownSec, 20, 600),
    maxSendsPerSignup: clampInt(s.maxSendsPerSignup, d.maxSendsPerSignup, 2, 10),
    maxStartsPerIpDay: clampInt(s.maxStartsPerIpDay, d.maxStartsPerIpDay, 1, 100),
    maxTrialsPerIpDay: clampInt(s.maxTrialsPerIpDay, d.maxTrialsPerIpDay, 1, 50),
    blockDisposable: s.blockDisposable === undefined ? d.blockDisposable : !!s.blockDisposable,
    signupTtlHours: clampInt(s.signupTtlHours, d.signupTtlHours, 1, 168),
    remindHoursBefore: clampInt(s.remindHoursBefore, d.remindHoursBefore, 1, 72)
  };
}

const HOSPITAL_TYPES = ["Hospital", "Clinic", "Medical Centre", "Diagnostic Centre", "Other healthcare facility", "Medical Store", "Distributor"];
const clinicTypeOf = t => t === "Medical Store" ? "medicalstore" : t === "Distributor" ? "distributor" : "clinic";
const DISPOSABLE = new Set(["mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com", "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com", "throwawaymail.com", "maildrop.cc", "fakeinbox.com", "mintemail.com", "mailnesia.com", "tempail.com", "emailondeck.com", "mohmal.com", "burnermail.io", "discard.email"]);

/* ---- email / phone / names ---- */
const EMAIL_RE = /^[a-z0-9._%+\-]+@[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?)+$/;
function normEmail(e) {
  const email = String(e == null ? "" : e).trim().toLowerCase();
  if (email.length > 120 || !EMAIL_RE.test(email)) return null;
  let [local, domain] = email.split("@");
  if (/\.\./.test(local) || /^\.|\.$/.test(local)) return null;
  let key = local + "@" + domain;
  if (domain === "gmail.com" || domain === "googlemail.com") key = local.split("+")[0].replace(/\./g, "") + "@gmail.com";   /* a.b+x@gmail.com == ab@gmail.com */
  else key = local.split("+")[0] + "@" + domain;
  return { email, key, domain };
}
function normMobile(m) {
  let s = String(m == null ? "" : m).replace(/[\s\-()]/g, "");
  if (!/^\+?\d{8,15}$/.test(s)) return null;
  if (/^03\d{9}$/.test(s)) s = "+92" + s.slice(1);                 /* 0300... -> +92300... */
  else if (/^923\d{9}$/.test(s)) s = "+" + s;
  else if (/^00\d+$/.test(s)) s = "+" + s.slice(2);
  else if (/^\d+$/.test(s)) return null;                           /* country code ke baghair doosre numbers qabool nahi */
  if (!/^\+\d{9,15}$/.test(s)) return null;
  if (s.startsWith("+92") && !/^\+923\d{9}$/.test(s)) return null; /* Pakistan mobile: +92 3xx xxxxxxx */
  return s;
}
const maskEmail = e => { const [l, d] = String(e).split("@"); return (l.length <= 2 ? l[0] + "*" : l[0] + "*".repeat(Math.min(5, l.length - 2)) + l.slice(-1)) + "@" + d; };
const alnum = s => String(s || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
const hospKey = (name, city) => alnum(name) + "|" + alnum(city);
const sha = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const esc = t => String(t == null ? "" : t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---- OTP ---- */
const makeOtp = (randInt) => String((randInt || (n => crypto.randomInt(n)))(1000000)).padStart(6, "0");
const hashOtp = (otp, id, secret) => crypto.createHmac("sha256", String(secret)).update("otp|" + id + "|" + otp).digest("hex");

/* ---- trial / code helpers ---- */
const trialEndMs = (startMs, hours) => Number(startMs) + Number(hours) * 3600000;
function clinicCodeBase(name) {
  const b = String(name || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "").slice(0, 16);
  return b.length >= 3 ? b : "hosp";
}

/* ---- email templates (ZainMed branding) ---- */
function layout(title, bodyHtml) {
  return '<div style="font-family:Arial,Helvetica,sans-serif;background:#f1f5f9;padding:24px"><div style="max-width:520px;margin:auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0">' +
    '<div style="background:#1d4ed8;color:#fff;padding:18px 24px;font-size:20px;font-weight:800">ZainMed</div><div style="padding:24px;color:#0f172a;font-size:15px;line-height:1.6"><h2 style="margin:0 0 12px;font-size:18px">' + esc(title) + "</h2>" + bodyHtml +
    '</div><div style="padding:14px 24px;background:#f8fafc;color:#64748b;font-size:12px">This email was sent by the ZainMed Hospital Management System. If you did not request it, you can safely ignore it.</div></div></div>';
}
const TPL = {
  otp: (o) => ({ subject: "ZainMed verification code: " + o.otp,
    text: "Hello " + o.name + ",\n\nYour ZainMed verification code is: " + o.otp + "\nIt is valid for " + o.ttlMin + " minutes. Please do not share this code with anyone.\n\n— ZainMed",
    html: layout("Email verification", "<p>Hello " + esc(o.name) + ",</p><p>Your verification code is:</p><p style=\"font-size:32px;letter-spacing:8px;font-weight:800;color:#1d4ed8;margin:8px 0\">" + esc(o.otp) + "</p><p>This code is valid for <b>" + o.ttlMin + " minutes</b>. Please do not share it with anyone.</p>") }),
  welcome: (o) => ({ subject: "Welcome to ZainMed — your " + o.hours + "-hour free trial has started",
    text: "Hello " + o.name + ",\n\nYour ZainMed account for " + o.hospital + " is ready.\n\nHospital ID: " + o.code + "\nUsername: " + o.username + "\nTrial ends: " + o.endsAt + "\n\nSign in with your Hospital ID, username and the password you created. After the trial your data stays safe; the account is read-only until you choose a plan.\n\n— ZainMed",
    html: layout("Your free trial has started 🎉", "<p>Hello " + esc(o.name) + ",</p><p>Your ZainMed account for <b>" + esc(o.hospital) + "</b> is ready.</p><table style=\"font-size:14px\"><tr><td style=\"padding:3px 12px 3px 0;color:#64748b\">Hospital ID</td><td><b>" + esc(o.code) + "</b></td></tr><tr><td style=\"padding:3px 12px 3px 0;color:#64748b\">Username</td><td><b>" + esc(o.username) + "</b></td></tr><tr><td style=\"padding:3px 12px 3px 0;color:#64748b\">Trial ends</td><td><b>" + esc(o.endsAt) + "</b></td></tr></table><p>Sign in with your Hospital ID, username and the password you created. After the trial your data stays safe; the account is read-only until you choose a plan.</p>") }),
  reminder: (o) => ({ subject: "ZainMed: your free trial ends in about " + o.hoursLeft + " hours",
    text: "Hello " + o.name + ",\n\nThe free trial for " + o.hospital + " ends in about " + o.hoursLeft + " hours (" + o.endsAt + "). To keep working without interruption, choose a plan from the Plan page inside ZainMed.\n\n— ZainMed",
    html: layout("Your trial is ending soon ⏳", "<p>Hello " + esc(o.name) + ",</p><p>The free trial for <b>" + esc(o.hospital) + "</b> ends in about <b>" + o.hoursLeft + " hours</b> (" + esc(o.endsAt) + ").</p><p>To keep working without interruption, choose a plan from the <b>Plan</b> page inside ZainMed.</p>") }),
  expired: (o) => ({ subject: "ZainMed: your free trial has ended",
    text: "Hello " + o.name + ",\n\nThe free trial for " + o.hospital + " has ended. All your data is safe and the account is now read-only. To use ZainMed fully again, choose a plan from the Plan page inside ZainMed.\n\n— ZainMed",
    html: layout("Your free trial has ended", "<p>Hello " + esc(o.name) + ",</p><p>The free trial for <b>" + esc(o.hospital) + "</b> has ended. <b>All your data is safe</b>; the account is now read-only.</p><p>To use ZainMed fully again, choose a plan from the <b>Plan</b> page inside ZainMed.</p>") })
};

const E = (status, error, extra) => Object.assign(new Error(error), { status, error }, extra || {});

/* ============================================================
   Service: store interface (async):
     getByHash(idHash) / insert(row) / update(idHash, patch)
     countStartsByIp(ip, sinceMs) / countTrialsByIp(ip, sinceMs)
     clinicByEmailKey(key) -> bool        (is email se koi clinic pehle se bani?)
     ledgerHas(keys[]) -> key | null
     createClinic(c) -> { code } | { dup: true }   (ledger + clinic + admin, ek saath)
     codeTaken(code)
   deps: { store, mailer, getCfg, now(), secret, hashPassword(pw), passwordProblem(pw,user), randToken(), randInt(n) }
   ============================================================ */
function createService(deps) {
  const { store, mailer, getCfg, secret } = deps;
  const now = deps.now || Date.now, randToken = deps.randToken || (() => crypto.randomBytes(32).toString("hex"));
  const idOf = token => sha("signup|" + token);

  async function sendOtp(row, cfg, patch) {
    const otp = makeOtp(deps.randInt);
    const upd = Object.assign({ otp_hash: hashOtp(otp, row.id, secret), otp_expires_ms: now() + cfg.otpTtlMin * 60000, otp_attempts: 0, sends: (row.sends || 0) + 1, last_sent_ms: now() }, patch || {});
    const m = TPL.otp({ name: row.full_name, otp, ttlMin: cfg.otpTtlMin });
    await mailer.send({ to: row.email, subject: m.subject, text: m.text, html: m.html });   /* fail ho to row update nahi hoti */
    await store.update(row.id, upd);
    return upd;
  }
  const mailFail = e => e && e.code === "MAIL_NOT_CONFIGURED" ? E(503, "The email service is not set up yet. Please contact the software provider.") : E(502, "The verification email could not be sent. Please try again in a moment.");
  async function load(token, wantStatus) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw E(400, "Invalid registration session. Please start again.");
    const row = await store.getByHash(idOf(token));
    if (!row) throw E(404, "Registration session not found. Please start again.");
    const cfg = await getCfg();
    if (now() > Number(row.created_ms) + cfg.signupTtlHours * 3600000 && row.status !== "completed") throw E(410, "This registration has expired. Please start again.");
    if (wantStatus && row.status !== wantStatus) throw E(409, row.status === "completed" ? "This registration is already complete. Please sign in." : row.status === "pending" ? "Please verify your email first." : "This step is not valid for your registration.");
    return { row, cfg };
  }

  return {
    async start(b, ctx) {
      b = b || {}; ctx = ctx || {};
      const cfg = await getCfg();
      if (!cfg.enabled) throw E(403, "New registrations are currently closed.");
      const fullName = String(b.fullName || "").trim().replace(/\s+/g, " ");
      if (fullName.length < 2 || fullName.length > 80) throw E(400, "Please enter your full name (2 to 80 characters).");
      const em = normEmail(b.email); if (!em) throw E(400, "Please enter a valid email address.");
      if (cfg.blockDisposable && DISPOSABLE.has(em.domain)) throw E(400, "Temporary email addresses are not accepted. Please use your real email (Gmail etc.).");
      const mobile = normMobile(b.mobile); if (!mobile) throw E(400, "Please enter your mobile number with country code, e.g. +923001234567.");
      const pw = String(b.password == null ? "" : b.password);
      if (pw !== String(b.confirm == null ? "" : b.confirm)) throw E(400, "The two passwords do not match.");
      const pp = deps.passwordProblem ? deps.passwordProblem(pw, em.email) : ""; if (pp) throw E(400, pp);
      if (b.terms !== true) throw E(400, "You must accept the Terms & Conditions.");
      const ip = String(ctx.ip || "").slice(0, 64);
      if (await store.countStartsByIp(ip, now() - 86400000) >= cfg.maxStartsPerIpDay) throw E(429, "Too many registrations from this network today. Please try again tomorrow.");
      if (await store.clinicByEmailKey(em.key)) throw E(409, "A hospital is already registered with this email. Please sign in.", { code: "EMAIL_REGISTERED" });
      const token = randToken(), id = idOf(token);
      const row = { id, email: em.email, email_key: em.key, full_name: fullName, mobile, pass_hash: await deps.hashPassword(pw), status: "pending",
        otp_hash: "", otp_expires_ms: 0, otp_attempts: 0, sends: 0, last_sent_ms: 0, ip, ua: String(ctx.ua || "").slice(0, 160), created_ms: now(), verified_ms: 0, terms_ms: now() };
      await store.insert(row);
      try { await sendOtp(row, cfg); } catch (e) { await store.update(id, { status: "mailfail" }); throw mailFail(e); }
      return { signupToken: token, emailMasked: maskEmail(em.email), otpTtlMin: cfg.otpTtlMin, resendAfterSec: cfg.resendCooldownSec };
    },
    async resend(b) {
      const { row, cfg } = await load(b && b.signupToken, "pending");
      const wait = Math.ceil((Number(row.last_sent_ms) + cfg.resendCooldownSec * 1000 - now()) / 1000);
      if (wait > 0) throw E(429, "You can request a new code in " + wait + " seconds.", { retryAfter: wait });
      if ((row.sends || 0) >= cfg.maxSendsPerSignup) throw E(429, "The limit for sending codes has been reached. Please start the registration again.");
      try { await sendOtp(row, cfg); } catch (e) { throw mailFail(e); }
      return { ok: true, otpTtlMin: cfg.otpTtlMin, resendAfterSec: cfg.resendCooldownSec };
    },
    async verify(b) {
      const { row, cfg } = await load(b && b.signupToken, "pending");
      const otp = String(b.otp == null ? "" : b.otp).trim();
      if (!/^\d{6}$/.test(otp)) throw E(400, "Please enter the 6-digit code.");
      if (!row.otp_hash || now() > Number(row.otp_expires_ms)) throw E(410, "This code has expired. Please request a new code.", { code: "OTP_EXPIRED" });
      if ((row.otp_attempts || 0) >= cfg.otpMaxAttempts) throw E(429, "Too many wrong attempts. Please request a new code.", { code: "OTP_LOCKED" });
      if (!safeEq(hashOtp(otp, row.id, secret), row.otp_hash)) {
        const att = (row.otp_attempts || 0) + 1; await store.update(row.id, { otp_attempts: att });
        const left = cfg.otpMaxAttempts - att;
        throw E(400, left > 0 ? "Incorrect code. " + left + " attempt(s) left." : "Too many wrong attempts. Please request a new code.", { code: left > 0 ? "OTP_BAD" : "OTP_LOCKED" });
      }
      await store.update(row.id, { status: "verified", verified_ms: now(), otp_hash: "", otp_attempts: 0 });
      return { ok: true, emailVerified: true };
    },
    async complete(b, ctx) {
      b = b || {}; ctx = ctx || {};
      const { row, cfg } = await load(b.signupToken, "verified");
      if (!cfg.enabled) throw E(403, "New registrations are currently closed.");
      const name = String(b.hospitalName || "").trim().replace(/\s+/g, " ");
      if (name.length < 3 || name.length > 120) throw E(400, "Please enter the business name (3 to 120 characters).");
      const type = String(b.hospitalType || ""); if (HOSPITAL_TYPES.indexOf(type) < 0) throw E(400, "Please choose a facility type.");
      const city = String(b.city || "").trim(), country = String(b.country || "").trim(), address = String(b.address || "").trim();
      if (city.length < 2 || city.length > 60) throw E(400, "Please enter the city."); if (country.length < 2 || country.length > 60) throw E(400, "Please enter the country.");
      if (address.length < 5 || address.length > 250) throw E(400, "Please enter the full address (5 to 250 characters).");
      let logo = "";
      if (b.logo) { logo = String(b.logo); if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(logo) || logo.length > 160000) throw E(400, "The logo must be a small JPG / PNG / WEBP image."); }
      const ip = String(ctx.ip || row.ip || "").slice(0, 64);
      if (await store.countTrialsByIp(ip, now() - 86400000) >= cfg.maxTrialsPerIpDay) throw E(429, "Too many free trials from this network today. Please contact us or try again tomorrow.", { code: "IP_LIMIT" });
      if (await store.clinicByEmailKey(row.email_key)) throw E(409, "A hospital is already registered with this email. Please sign in.", { code: "EMAIL_REGISTERED" });
      const keys = ["e:" + row.email_key, "m:" + row.mobile, "h:" + hospKey(name, city)];
      const used = await store.ledgerHas(keys);
      if (used) throw E(409, "This " + (used[0] === "e" ? "email" : used[0] === "m" ? "mobile number" : "hospital") + " has already been used for a free trial. Please contact ZainMed for a paid plan.", { code: "TRIAL_USED" });
      const start = now(), endMs = trialEndMs(start, cfg.trialHours);
      let code = "", dup = true;
      for (let i = 0; i < 8 && dup; i++) {
        code = clinicCodeBase(name) + String(crypto.randomInt(100, 1000)) + (i > 3 ? String(crypto.randomInt(10, 100)) : "");
        if (await store.codeTaken(code)) continue;
        const username = row.email.length <= 60 ? row.email : "owner" + crypto.randomInt(1000, 9999);
        const r = await store.createClinic({ code, name, type, clinicType: clinicTypeOf(type), city, country, address, logo, ownerName: row.full_name, email: row.email, emailKey: row.email_key, mobile: row.mobile,
          passHash: row.pass_hash, username, trialEndMs: endMs, startMs: start, ip, ledgerKeys: keys, emailVerifiedMs: row.verified_ms });
        if (r && r.dupLedger) throw E(409, "A free trial has already been used with this email / mobile / hospital.", { code: "TRIAL_USED" });
        dup = !!(r && r.dupCode);
        if (!dup) { await store.update(row.id, { status: "completed", clinic_code: code, pass_hash: "" }); row.__username = username; }
      }
      if (dup) throw E(500, "Could not generate a Hospital ID. Please try again.");
      const m = TPL.welcome({ name: row.full_name, hospital: name, code, username: row.__username, endsAt: new Date(endMs).toUTCString(), hours: cfg.trialHours });
      let mailed = true; try { await mailer.send({ to: row.email, subject: m.subject, text: m.text, html: m.html }); } catch (e) { mailed = false; }
      return { code, username: row.__username, trialEndMs: endMs, serverNow: start, trialHours: cfg.trialHours, welcomeEmailSent: mailed };
    }
  };
}

module.exports = { clinicTypeOf, DEFAULT_CFG, normalizeCfg, HOSPITAL_TYPES, DISPOSABLE, normEmail, normMobile, maskEmail, hospKey, makeOtp, hashOtp, trialEndMs, clinicCodeBase, TPL, createService, sha, esc };
