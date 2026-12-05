/* ============================================================
   ZainMed — SECURITY MODULE (koi bahar ki library nahi, sirf Node ka crypto)
   - Password hashing  : scrypt (salted, slow)  -> database mein asli password kabhi nahi
   - Login token       : HMAC-SHA256 signed, expiry ke saath (server ko session yaad nahi rakhna parta)
   - Brute-force rok   : galat password par login temporarily band
   - Rate limit        : AI / scan jaise mehenge endpoints par
   - Permissions       : client ke can() jaisa hi, lekin ab SERVER par bhi
============================================================ */
const crypto = require("crypto");

/* ---------- password hashing (scrypt) ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
const PREFIX = "scrypt$";
const isHashed = v => typeof v === "string" && v.startsWith(PREFIX);

function hashPasswordSync(plain) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(plain), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return PREFIX + SCRYPT.N + "$" + salt.toString("base64") + "$" + dk.toString("base64");
}
function hashPassword(plain) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(String(plain), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, (e, dk) =>
      e ? reject(e) : resolve(PREFIX + SCRYPT.N + "$" + salt.toString("base64") + "$" + dk.toString("base64")));
  });
}
/* stored purana plain-text ho ya naya hash — dono ko sahi tareeqe se check karta hai (constant-time) */
function verifyPassword(plain, stored) {
  return new Promise(resolve => {
    plain = String(plain == null ? "" : plain); stored = String(stored == null ? "" : stored);
    if (!isHashed(stored)) {                       /* legacy plain-text: sirf migration tak */
      const a = crypto.createHash("sha256").update(plain).digest(), b = crypto.createHash("sha256").update(stored).digest();
      return resolve(stored.length > 0 && crypto.timingSafeEqual(a, b));
    }
    const parts = stored.split("$");               /* scrypt$N$salt$hash */
    if (parts.length !== 4) return resolve(false);
    const N = parseInt(parts[1], 10), salt = Buffer.from(parts[2], "base64"), want = Buffer.from(parts[3], "base64");
    if (!N || !salt.length || !want.length) return resolve(false);
    crypto.scrypt(plain, salt, want.length, { N, r: SCRYPT.r, p: SCRYPT.p }, (e, dk) =>
      resolve(!e && dk.length === want.length && crypto.timingSafeEqual(dk, want)));
  });
}

/* ---------- signed token ---------- */
const b64u = b => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = s => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
function signToken(payload, secret, ttlSec) {
  const body = b64u(JSON.stringify(Object.assign({}, payload, { exp: Math.floor(Date.now() / 1000) + ttlSec })));
  const sig = b64u(crypto.createHmac("sha256", secret).update(body).digest());
  return body + "." + sig;
}
function verifyToken(token, secret) {
  try {
    const [body, sig] = String(token || "").split(".");
    if (!body || !sig) return null;
    const want = crypto.createHmac("sha256", secret).update(body).digest();
    const got = unb64u(sig);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    const p = JSON.parse(unb64u(body).toString("utf8"));
    if (!p || !p.exp || p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch (e) { return null; }
}

/* ---------- brute-force lock + rate limit (memory mein; har server instance ka apna) ---------- */
function makeLimiter({ max, windowMs, lockMs }) {
  const m = new Map();
  const sweep = () => { const t = Date.now(); for (const [k, v] of m) if (v.reset < t && (!v.lockUntil || v.lockUntil < t)) m.delete(k); };
  setInterval(sweep, 60000).unref();
  return {
    /* kitni der baad dobara try kar sakte hain (ms); 0 = theek hai */
    blocked(key) { const v = m.get(key); return v && v.lockUntil && v.lockUntil > Date.now() ? v.lockUntil - Date.now() : 0; },
    fail(key) {
      const t = Date.now(); let v = m.get(key);
      if (!v || v.reset < t) v = { n: 0, reset: t + windowMs, lockUntil: 0 };
      v.n++; if (v.n >= max) { v.lockUntil = t + lockMs; v.n = 0; v.reset = t + windowMs; }
      m.set(key, v);
    },
    ok(key) { m.delete(key); },
    /* simple counter: allow() true => request chalne do */
    hit(key) {
      const t = Date.now(); let v = m.get(key);
      if (!v || v.reset < t) v = { n: 0, reset: t + windowMs, lockUntil: 0 };
      v.n++; m.set(key, v); return v.n <= max;
    }
  };
}

/* ---------- permissions: index.html ke can() ka server-side copy ---------- */
function isDistClinic(clinicType) { return clinicType === "distributor"; }
function canUser(user, perm, clinicType) {
  if (!user) return false;
  if (user.role === "owner") return true;
  if (perm === "users") return false;
  if (isDistClinic(clinicType)) {
    if (["distributor", "settings", "backup", "delete", "users"].indexOf(perm) < 0) return false;
    if (user.role === "admin" && !user.custom) return true;
    if (user.role === "distributor" && perm === "distributor") return true;
    return (user.permissions || []).indexOf(perm) >= 0;
  }
  if (user.role === "medicalstore") return perm === "inventory";
  if (user.role === "lab") return perm === "lab";
  if (user.role === "distributor") return perm === "distributor" || (perm === "delete" && (user.permissions || []).indexOf("delete") >= 0);
  if (user.role === "admin" && !user.custom) return true;
  return (user.permissions || []).indexOf(perm) >= 0;
}
const canAny = (user, perms, clinicType) => perms.some(p => canUser(user, p, clinicType));

/* Har store mein likhne (PUT/bulk) ke liye kaun si permissions mein se KOI EK chahiye.
   Jaan-bujh kar thori khuli rakhi gayi hai taake purane kaam (offline sync, shared data) na toote;
   asal fayda: bina login koi kuch nahi likh sakta, aur role ke bahar ka store koi nahi badal sakta. */
const CLINIC_WRITE = ["newvisit", "patients", "emr", "billing", "lab", "ultrasound", "injection", "doctors", "reports", "expenses", "appointments", "dashboard"];
const STORE_WRITE = {
  patients: CLINIC_WRITE, visits: CLINIC_WRITE, payments: CLINIC_WRITE, appointments: CLINIC_WRITE,
  doctors: ["doctors"], tests: ["lab", "ultrasound", "injection", "doctors"],
  usreports: ["ultrasound", "lab", "emr"], labreports: ["lab", "emr"],
  expenses: ["expenses"], staff: ["staff"], attendance: ["staff"],
  leads: ["billing", "emr", "leads"],            /* delivery + MLC yahin save hote hain */
  inventory: ["inventory"],
  diststores: ["distributor"], distorders: ["distributor"], distledger: ["distributor"], distmaster: ["distributor"],
  patdocs: ["patients", "emr"], patdocdata: ["patients", "emr"],   /* patient documents (Task 2) */
  xrayimg: null,                                   /* asal X-Ray photos (har haddi ki) */
  trash: null,                                     /* delete se pehle record yahan jata hai (Recycle Bin) */
  audit: null, counters: null,                    /* null = koi bhi logged-in user */
  users: ["users"], settings: ["settings"]        /* in dono par owner-guard alag se bhi laga hai */
};
function canWriteStore(user, store, clinicType) {
  if (!user) return false;
  const need = STORE_WRITE[store];
  if (need === null) return true;
  if (!need) return false;
  return canAny(user, need, clinicType);
}
/* Password / hash browser ko kabhi nahi jata */
function publicUser(u) {
  if (!u) return u;
  const o = Object.assign({}, u); delete o.password; delete o.pw; delete o.passwordHash; return o;
}

module.exports = { hashPassword, hashPasswordSync, verifyPassword, isHashed, signToken, verifyToken, makeLimiter, canUser, canAny, canWriteStore, publicUser, STORE_WRITE };
