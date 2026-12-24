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

const HOSPITAL_TYPES = ["Hospital", "Clinic", "Medical Centre", "Diagnostic Centre", "Other healthcare facility"];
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
    '<div style="background:#0F766E;color:#fff;padding:18px 24px;font-size:20px;font-weight:800">ZainMed</div><div style="padding:24px;color:#0f172a;font-size:15px;line-height:1.6"><h2 style="margin:0 0 12px;font-size:18px">' + esc(title) + "</h2>" + bodyHtml +
    '</div><div style="padding:14px 24px;background:#f8fafc;color:#64748b;font-size:12px">Ye email ZainMed Hospital Management System ki taraf se hai. Agar ye aap ne nahi mangwayi to ise nazar-andaz kar dein.</div></div></div>';
}
const TPL = {
  otp: (o) => ({ subject: "ZainMed verification code: " + o.otp,
    text: "Assalam o Alaikum " + o.name + ",\n\nAap ka ZainMed verification code: " + o.otp + "\nYe code " + o.ttlMin + " minute tak chalega. Ye code kisi ko na batayein.\n\n— ZainMed",
    html: layout("Email verification", "<p>Assalam o Alaikum " + esc(o.name) + ",</p><p>Aap ka verification code:</p><p style=\"font-size:32px;letter-spacing:8px;font-weight:800;color:#0F766E;margin:8px 0\">" + esc(o.otp) + "</p><p>Ye code <b>" + o.ttlMin + " minute</b> tak chalega. Ye code kisi ko na batayein.</p>") }),
  welcome: (o) => ({ subject: "Welcome to ZainMed — aap ka " + o.hours + " ghante ka trial shuru ho gaya",
    text: "Assalam o Alaikum " + o.name + ",\n\n" + o.hospital + " ka ZainMed account tayyar hai.\n\nHospital ID: " + o.code + "\nUsername: " + o.username + "\nTrial khatam hone ka waqt: " + o.endsAt + "\n\nLogin ke liye Hospital ID, username aur apna password istemal karein. Trial ke baad data mehfooz rehta hai; sirf dekhna chalta hai jab tak plan na lein.\n\n— ZainMed",
    html: layout("Trial shuru ho gaya 🎉", "<p>Assalam o Alaikum " + esc(o.name) + ",</p><p><b>" + esc(o.hospital) + "</b> ka ZainMed account tayyar hai.</p><table style=\"font-size:14px\"><tr><td style=\"padding:3px 12px 3px 0;color:#64748b\">Hospital ID</td><td><b>" + esc(o.code) + "</b></td></tr><tr><td style=\"padding:3px 12px 3px 0;color:#64748b\">Username</td><td><b>" + esc(o.username) + "</b></td></tr><tr><td style=\"padding:3px 12px 3px 0;color:#64748b\">Trial khatam</td><td><b>" + esc(o.endsAt) + "</b></td></tr></table><p>Login ke liye Hospital ID, username aur apna password istemal karein. Trial ke baad aap ka data mehfooz rehta hai; plan lene tak sirf dekhna chalta hai.</p>") }),
  reminder: (o) => ({ subject: "ZainMed: aap ka trial " + o.hoursLeft + " ghante mein khatam ho raha hai",
    text: "Assalam o Alaikum " + o.name + ",\n\n" + o.hospital + " ka free trial taqreeban " + o.hoursLeft + " ghante mein (" + o.endsAt + ") khatam ho jaye ga. Kaam jari rakhne ke liye ZainMed ke andar Plan page se plan le lein.\n\n— ZainMed",
    html: layout("Trial khatam hone wala hai ⏳", "<p>Assalam o Alaikum " + esc(o.name) + ",</p><p><b>" + esc(o.hospital) + "</b> ka free trial taqreeban <b>" + o.hoursLeft + " ghante</b> mein (" + esc(o.endsAt) + ") khatam ho jaye ga.</p><p>Kaam jari rakhne ke liye ZainMed ke andar <b>Plan</b> page se plan le lein.</p>") }),
  expired: (o) => ({ subject: "ZainMed: aap ka free trial khatam ho gaya",
    text: "Assalam o Alaikum " + o.name + ",\n\n" + o.hospital + " ka free trial khatam ho gaya. Aap ka tamam data mehfooz hai. Abhi sirf dekhna (read-only) chalta hai. Dobara mukammal istemal ke liye ZainMed ke andar Plan page se plan le lein.\n\n— ZainMed",
    html: layout("Trial khatam ho gaya", "<p>Assalam o Alaikum " + esc(o.name) + ",</p><p><b>" + esc(o.hospital) + "</b> ka free trial khatam ho gaya. Aap ka <b>tamam data mehfooz</b> hai; abhi sirf dekhna (read-only) chalta hai.</p><p>Mukammal istemal ke liye ZainMed ke andar <b>Plan</b> page se plan le lein.</p>") })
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
  const mailFail = e => e && e.code === "MAIL_NOT_CONFIGURED" ? E(503, "Email service abhi set nahi hui. Software provider se rabta karein.") : E(502, "Verification email nahi ja saki. Thori der baad dobara koshish karein.");
  async function load(token, wantStatus) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw E(400, "Registration session sahi nahi. Dobara shuru karein.");
    const row = await store.getByHash(idOf(token));
    if (!row) throw E(404, "Registration session nahi mili. Dobara shuru karein.");
    const cfg = await getCfg();
    if (now() > Number(row.created_ms) + cfg.signupTtlHours * 3600000 && row.status !== "completed") throw E(410, "Registration ka waqt khatam ho gaya. Dobara shuru karein.");
    if (wantStatus && row.status !== wantStatus) throw E(409, row.status === "completed" ? "Ye registration mukammal ho chuki hai. Login karein." : row.status === "pending" ? "Pehle email verify karein." : "Registration ka marhala sahi nahi.");
    return { row, cfg };
  }

  return {
    async start(b, ctx) {
      b = b || {}; ctx = ctx || {};
      const cfg = await getCfg();
      if (!cfg.enabled) throw E(403, "Naye registrations abhi band hain.");
      const fullName = String(b.fullName || "").trim().replace(/\s+/g, " ");
      if (fullName.length < 2 || fullName.length > 80) throw E(400, "Apna poora naam likhein (2 se 80 huroof).");
      const em = normEmail(b.email); if (!em) throw E(400, "Email sahi nahi hai.");
      if (cfg.blockDisposable && DISPOSABLE.has(em.domain)) throw E(400, "Temporary email qabool nahi. Apni asli email (Gmail waghera) istemal karein.");
      const mobile = normMobile(b.mobile); if (!mobile) throw E(400, "Mobile number country code ke saath likhein, jaise +923001234567.");
      const pw = String(b.password == null ? "" : b.password);
      if (pw !== String(b.confirm == null ? "" : b.confirm)) throw E(400, "Dono password aik jaise nahi.");
      const pp = deps.passwordProblem ? deps.passwordProblem(pw, em.email) : ""; if (pp) throw E(400, pp);
      if (b.terms !== true) throw E(400, "Terms & Conditions qabool karna zaroori hai.");
      const ip = String(ctx.ip || "").slice(0, 64);
      if (await store.countStartsByIp(ip, now() - 86400000) >= cfg.maxStartsPerIpDay) throw E(429, "Is network se aaj bohat registrations ho chuki hain. Kal dobara koshish karein.");
      if (await store.clinicByEmailKey(em.key)) throw E(409, "Is email se hospital pehle se registered hai. Login karein.", { code: "EMAIL_REGISTERED" });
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
      if (wait > 0) throw E(429, "Naya code " + wait + " second baad mangwa sakte hain.", { retryAfter: wait });
      if ((row.sends || 0) >= cfg.maxSendsPerSignup) throw E(429, "Code bhejne ki hadd poori ho gayi. Dobara registration shuru karein.");
      try { await sendOtp(row, cfg); } catch (e) { throw mailFail(e); }
      return { ok: true, otpTtlMin: cfg.otpTtlMin, resendAfterSec: cfg.resendCooldownSec };
    },
    async verify(b) {
      const { row, cfg } = await load(b && b.signupToken, "pending");
      const otp = String(b.otp == null ? "" : b.otp).trim();
      if (!/^\d{6}$/.test(otp)) throw E(400, "6 ankon ka code likhein.");
      if (!row.otp_hash || now() > Number(row.otp_expires_ms)) throw E(410, "Code ka waqt khatam ho gaya. Naya code mangwayen.", { code: "OTP_EXPIRED" });
      if ((row.otp_attempts || 0) >= cfg.otpMaxAttempts) throw E(429, "Ghalat koshishon ki hadd poori ho gayi. Naya code mangwayen.", { code: "OTP_LOCKED" });
      if (!safeEq(hashOtp(otp, row.id, secret), row.otp_hash)) {
        const att = (row.otp_attempts || 0) + 1; await store.update(row.id, { otp_attempts: att });
        const left = cfg.otpMaxAttempts - att;
        throw E(400, left > 0 ? "Code ghalat hai. " + left + " koshish baqi." : "Ghalat koshishon ki hadd poori ho gayi. Naya code mangwayen.", { code: left > 0 ? "OTP_BAD" : "OTP_LOCKED" });
      }
      await store.update(row.id, { status: "verified", verified_ms: now(), otp_hash: "", otp_attempts: 0 });
      return { ok: true, emailVerified: true };
    },
    async complete(b, ctx) {
      b = b || {}; ctx = ctx || {};
      const { row, cfg } = await load(b.signupToken, "verified");
      if (!cfg.enabled) throw E(403, "Naye registrations abhi band hain.");
      const name = String(b.hospitalName || "").trim().replace(/\s+/g, " ");
      if (name.length < 3 || name.length > 120) throw E(400, "Hospital / clinic ka naam likhein (3 se 120 huroof).");
      const type = String(b.hospitalType || ""); if (HOSPITAL_TYPES.indexOf(type) < 0) throw E(400, "Hospital type chunein.");
      const city = String(b.city || "").trim(), country = String(b.country || "").trim(), address = String(b.address || "").trim();
      if (city.length < 2 || city.length > 60) throw E(400, "Shehar likhein."); if (country.length < 2 || country.length > 60) throw E(400, "Mulk likhein.");
      if (address.length < 5 || address.length > 250) throw E(400, "Poora pata likhein (5 se 250 huroof).");
      let logo = "";
      if (b.logo) { logo = String(b.logo); if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(logo) || logo.length > 160000) throw E(400, "Logo chhoti JPG/PNG/WEBP tasveer honi chahiye."); }
      const ip = String(ctx.ip || row.ip || "").slice(0, 64);
      if (await store.countTrialsByIp(ip, now() - 86400000) >= cfg.maxTrialsPerIpDay) throw E(429, "Is network se aaj bohat trials ho chuke hain. Rabta karein ya kal koshish karein.", { code: "IP_LIMIT" });
      if (await store.clinicByEmailKey(row.email_key)) throw E(409, "Is email se hospital pehle se registered hai. Login karein.", { code: "EMAIL_REGISTERED" });
      const keys = ["e:" + row.email_key, "m:" + row.mobile, "h:" + hospKey(name, city)];
      const used = await store.ledgerHas(keys);
      if (used) throw E(409, "Is " + (used[0] === "e" ? "email" : used[0] === "m" ? "mobile number" : "hospital") + " par free trial pehle istemal ho chuka hai. Paid plan ke liye ZainMed se rabta karein.", { code: "TRIAL_USED" });
      const start = now(), endMs = trialEndMs(start, cfg.trialHours);
      let code = "", dup = true;
      for (let i = 0; i < 8 && dup; i++) {
        code = clinicCodeBase(name) + String(crypto.randomInt(100, 1000)) + (i > 3 ? String(crypto.randomInt(10, 100)) : "");
        if (await store.codeTaken(code)) continue;
        const username = row.email.length <= 60 ? row.email : "owner" + crypto.randomInt(1000, 9999);
        const r = await store.createClinic({ code, name, type, city, country, address, logo, ownerName: row.full_name, email: row.email, emailKey: row.email_key, mobile: row.mobile,
          passHash: row.pass_hash, username, trialEndMs: endMs, startMs: start, ip, ledgerKeys: keys, emailVerifiedMs: row.verified_ms });
        if (r && r.dupLedger) throw E(409, "Is email / mobile / hospital par free trial pehle istemal ho chuka hai.", { code: "TRIAL_USED" });
        dup = !!(r && r.dupCode);
        if (!dup) { await store.update(row.id, { status: "completed", clinic_code: code, pass_hash: "" }); row.__username = username; }
      }
      if (dup) throw E(500, "Hospital ID nahi ban saki. Dobara koshish karein.");
      const m = TPL.welcome({ name: row.full_name, hospital: name, code, username: row.__username, endsAt: new Date(endMs).toUTCString(), hours: cfg.trialHours });
      let mailed = true; try { await mailer.send({ to: row.email, subject: m.subject, text: m.text, html: m.html }); } catch (e) { mailed = false; }
      return { code, username: row.__username, trialEndMs: endMs, serverNow: start, trialHours: cfg.trialHours, welcomeEmailSent: mailed };
    }
  };
}

module.exports = { DEFAULT_CFG, normalizeCfg, HOSPITAL_TYPES, DISPOSABLE, normEmail, normMobile, maskEmail, hospKey, makeOtp, hashOtp, trialEndMs, clinicCodeBase, TPL, createService, sha, esc };
