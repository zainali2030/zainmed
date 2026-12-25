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
    if (N !== SCRYPT.N || salt.length !== 16 || want.length !== SCRYPT.keylen) return resolve(false);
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
    const raw = String(token || "");
    if (!raw || raw.length > 8192) return null;
    const parts = raw.split(".");
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    if (!body || !sig) return null;
    const want = crypto.createHmac("sha256", secret).update(body).digest();
    const got = unb64u(sig);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    const p = JSON.parse(unb64u(body).toString("utf8"));
    if (!p || !Number.isFinite(Number(p.exp)) || Number(p.exp) <= Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch (e) { return null; }
}

/* ---------- brute-force lock + rate limit (memory mein; har server instance ka apna) ---------- */
function makeLimiter({ max, windowMs, lockMs, maxEntries = 10000 }) {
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
      if (m.size > maxEntries) m.delete(m.keys().next().value);
    },
    ok(key) { m.delete(key); },
    /* simple counter: allow() true => request chalne do */
    hit(key) {
      const t = Date.now(); let v = m.get(key);
      if (!v || v.reset < t) v = { n: 0, reset: t + windowMs, lockUntil: 0 };
      v.n++; m.set(key, v);
      if (m.size > maxEntries) m.delete(m.keys().next().value);
      return v.n <= max;
    }
  };
}

/* ---------- permissions: index.html ke can() ka server-side copy ---------- */
function isDistClinic(clinicType) { return clinicType === "distributor"; }
function isMsClinic(clinicType) { return clinicType === "medicalstore"; }
function canUser(user, perm, clinicType) {
  if (!user) return false;
  if (user.role === "owner") return true;
  if (perm === "users") return user.role === "admin" && user.selfOwner === true;   /* self-signup hospital ka malik apna staff khud banata hai */
  if (isDistClinic(clinicType)) {
    if (["distributor", "settings", "backup", "delete", "users"].indexOf(perm) < 0) return false;
    if (user.role === "admin" && !user.custom) return true;
    if (user.role === "distributor" && perm === "distributor") return true;
    return (user.permissions || []).indexOf(perm) >= 0;
  }
  if (isMsClinic(clinicType)) {   /* Medical Store account: sirf store ki cheezen, clinic ke modules nahi */
    if (["inventory", "settings", "backup", "delete", "users"].indexOf(perm) < 0) return false;
    if (user.role === "admin" && !user.custom) return true;
    if (user.role === "medicalstore") return perm === "inventory" || (perm === "delete" && (user.permissions || []).indexOf("delete") >= 0);
    return (user.permissions || []).indexOf(perm) >= 0;
  }
  if (user.role === "medicalstore") return perm === "inventory";
  if (user.role === "lab") return perm === "lab";
  if (user.role === "distributor") return perm === "distributor" || (perm === "delete" && (user.permissions || []).indexOf("delete") >= 0);
  if (user.role === "admin" && !user.custom) return true;
  return (user.permissions || []).indexOf(perm) >= 0;
}
/* My Account / profile photo: owner + poora admin hamesha; baqi users ko Owner ki ijazat se. myAcc purane users mein set nahi => pehle ki tarah nazar aata rehta hai. */
const isFullAdmin = u => !!u && (u.role === "owner" || (u.role === "admin" && !u.custom));
const myAccOk = u => !!u && (isFullAdmin(u) || u.myAcc !== false);
const photoOk = u => !!u && (isFullAdmin(u) || u.picOk === true);
const canAny = (user, perms, clinicType) => perms.some(p => canUser(user, p, clinicType));

/* Store permissions: server-side checks are authoritative; UI hiding is not security. */
const STORE_WRITE = {
  patients: ["newvisit", "patients", "emr"], visits: ["newvisit", "emr", "billing"], payments: ["billing"], appointments: ["appointments", "newvisit"],
  doctors: ["doctors"], tests: ["lab", "ultrasound", "injection", "doctors"],
  usreports: ["ultrasound", "emr"], labreports: ["lab", "emr"],
  expenses: ["expenses"], staff: ["staff"], attendance: ["staff"],
  leads: ["emr", "leads", "billing"], inventory: ["inventory"],
  diststores: ["distributor"], distorders: ["distributor"], distledger: ["distributor"], distmaster: ["distributor"],
  patdocs: ["patients", "emr"], patdocdata: ["patients", "emr"], nursing: ["nursing", "emr"],
  xrayimg: ["ultrasound", "emr"], rxtemplates: ["newvisit", "emr"], radimg: ["ultrasound", "emr"], radimgdata: ["ultrasound", "emr"], trash: ["delete"], hms: ["ultrasound", "emr", "nursing", "inventory"],
  audit: null,                         /* users may append their own activity; API makes entries append-only */
  counters: [],                        /* counters are managed only by /api/seq */
  users: ["users"], settings: ["settings"]
};
/* Read permissions are separate from write permissions. */
const STORE_READ = {
  patients: ["patients", "newvisit", "emr"], visits: ["newvisit", "patients", "emr", "billing"],
  doctors: ["doctors", "appointments", "newvisit", "emr"], tests: ["lab", "ultrasound", "injection", "newvisit"],
  payments: ["billing"], expenses: ["expenses"], users: ["users"], settings: ["settings"],
  audit: ["reports"], counters: [], appointments: ["appointments", "newvisit"],
  leads: ["emr", "leads", "billing"], inventory: ["inventory"], staff: ["staff"], attendance: ["staff"],
  usreports: ["ultrasound", "emr"], labreports: ["lab", "emr"],
  diststores: ["distributor"], distorders: ["distributor"], distledger: ["distributor"], distmaster: ["distributor"],
  trash: ["delete"], xrayimg: ["ultrasound", "emr"], rxtemplates: ["newvisit", "emr"], radimg: ["ultrasound", "emr"], radimgdata: ["ultrasound", "emr"], patdocs: ["patients", "emr"], patdocdata: ["patients", "emr"], nursing: ["nursing", "emr"], hms: ["ultrasound", "emr", "nursing", "inventory"]
};
/* Hospital modules ("hms" store): har record-type (kind) ki apni read / write ijazat. Store-level check sirf pehla darwaza hai. */
const HMS_KINDS = {
  radiology:  { read: ["ultrasound", "emr"],  write: ["ultrasound", "emr"] },   /* request: emr/ultrasound; report+verify: sirf ultrasound (server check) */
  discharge:  { read: ["emr"],                write: ["emr"] },
  mar_order:  { read: ["emr", "nursing"],     write: ["emr"] },
  mar_dose:   { read: ["emr", "nursing"],     write: ["nursing"] },
  dispense:   { read: ["inventory"],          write: ["inventory"] },
  io:         { read: ["nursing", "emr"],     write: ["nursing"] },
  careplan:   { read: ["nursing", "emr"],     write: ["nursing", "emr"] },
  stockadj:   { read: ["inventory"],          write: ["inventory"] },   /* damage / expiry write-off / count correction: reason zaroori */
  sreturn:    { read: ["inventory"],          write: ["inventory"] },   /* pharmacy sale return */
  note:       { read: ["emr", "nursing"],     write: ["emr"] },   /* SOAP / round / follow-up / referral: sirf doctor (emr); append-only */
  escalation: { read: ["nursing", "emr"],     write: ["nursing", "emr"] }   /* Open: nursing; Acknowledged: emr (server check) */
};
/* departments.js ke har department ke liye "dept_<key>" kind khud ban jata hai */
try { require("./departments").DEPTS.forEach(d => { HMS_KINDS["dept_" + d.key] = { read: d.read, write: d.write }; }); } catch (e) { /* departments.js na ho to sirf purane kinds */ }
function hmsKindOk(user, kind, mode, clinicType) {
  const k = HMS_KINDS[kind]; if (!k || !user) return false;
  if (user.role === "owner") return true;
  return canAny(user, k[mode === "write" ? "write" : "read"], clinicType);
}
function canReadStore(user, store, clinicType) {
  if (!user) return false;
  if (user.role === "owner") return true;
  const need = STORE_READ[store];
  if (!need) return false;
  return canAny(user, need, clinicType);
}
function canWriteStore(user, store, clinicType) {
  if (!user) return false;
  const need = STORE_WRITE[store];
  if (need === null) return true;
  if (!Array.isArray(need)) return false;
  return canAny(user, need, clinicType);
}
/* Password / hash browser ko kabhi nahi jata */
function publicUser(u) {
  if (!u) return u;
  const o = Object.assign({}, u); delete o.password; delete o.pw; delete o.passwordHash; o.mfaEnabled = !!(u.mfa && u.mfa.enabled); delete o.mfa; delete o.sessions; return o;
}

/* ---- Per-action permissions (server-side): user.denied = ["add:lab","edit:billing","delete:patients","refund:billing","discount:billing"] ----
   Pehle ye sirf screen par chhupta tha; ab server bhi rok deta hai. Owner aur poora admin exempt. */
const ACT_EXEMPT = new Set(["audit", "counters", "hms", "nursing", "users", "settings", "trash", "notices"]);
function actDenied(user, store, act, clinicType) {
  if (!user || user.role === "owner" || (user.role === "admin" && !user.custom)) return false;
  const den = user.denied || []; if (!den.length || ACT_EXEMPT.has(store)) return false;
  const mods = (STORE_WRITE[store] || []).filter(m => canUser(user, m, clinicType));
  return mods.length > 0 && mods.every(m => den.indexOf(act + ":" + m) >= 0);
}
/* refund / discount: sirf wahi user jinhe mana kiya gaya (denied mein refund:billing / discount:billing) */
function moneyViolation(user, store, rec, old) {
  if (!user || user.role === "owner" || (user.role === "admin" && !user.custom)) return null;
  /* Purchase Order: approve / receive / cancel sirf Admin ya Owner (backend par, sirf button chupana kaafi nahi) */
  if (store === "inventory" && rec && rec.kind === "po" && ["Approved", "Received", "Cancelled"].indexOf(rec.status) >= 0 && !(old && old.status === rec.status))
    return "Only the Admin or Owner can approve, receive or cancel a purchase order.";
  const den = user.denied || []; if (!den.length || !rec) return null;
  const n = x => Number(x) || 0;
  if (den.indexOf("refund:billing") >= 0 && store === "payments" && rec.kind === "refund" && !(old && old.kind === "refund" && n(old.amount) === n(rec.amount)))
    return "You are not allowed to give refunds.";
  if (den.indexOf("discount:billing") >= 0 && ["visits", "leads"].indexOf(store) >= 0 && n(rec.discount) > n(old && old.discount))
    return "You are not allowed to give or increase discounts.";
  return null;
}

module.exports = { myAccOk, photoOk, actDenied, moneyViolation, hashPassword, hashPasswordSync, verifyPassword, isHashed, signToken, verifyToken, makeLimiter, canUser, canAny, canWriteStore, canReadStore, hmsKindOk, HMS_KINDS, publicUser, STORE_WRITE, STORE_READ };
