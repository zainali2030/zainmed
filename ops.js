"use strict";
/* ZainMed — Phase 1 operations helpers (rate limit in MySQL, session revoke, password policy,
   backup pack/verify/restore, retention, migrations).
   Sab kuch `pool` (mysql2/promise) ke saath chalta hai; unit tests fake pool se chalte hain (ops.test.js). */
const crypto = require("crypto"), zlib = require("zlib");

/* ---------------------------------------------------------------- 1. SHARED RATE LIMITER (MySQL) ----
   Vercel jaise serverless par har instance ki apni memory hoti hai, isliye counters MySQL mein rakhe jate hain.
   Agar DB kisi wajah se na chale to purani in-memory limiter (fallback) khud kaam sambhal leti hai. */
function makeSharedLimiter({ getPool, name, max, windowMs, lockMs, fallback }) {
  const K = key => { const s = name + "|" + key; return s.length <= 150 ? s : name + "|" + crypto.createHash("sha1").update(key).digest("hex"); };
  const P = () => { const p = getPool && getPool(); if (!p) throw new Error("no pool"); return p; };
  const sweep = async p => { if (Math.random() < 0.01) { const t = Date.now(); await p.query("DELETE FROM rate_limits WHERE reset_at < ? AND lock_until < ?", [t, t]); } };
  return {
    async blocked(key) {
      try {
        const [r] = await P().query("SELECT lock_until FROM rate_limits WHERE k=?", [K(key)]);
        const l = r.length ? Number(r[0].lock_until) - Date.now() : 0; return l > 0 ? l : 0;
      } catch (e) { return fallback ? fallback.blocked(key) : 0; }
    },
    async fail(key) {
      try {
        const p = P(), t = Date.now();
        await p.query(
          "INSERT INTO rate_limits (k,n,reset_at,lock_until) VALUES (?,1,?,0) ON DUPLICATE KEY UPDATE " +
          "n = IF(reset_at < ?, 1, n + 1), " +
          "lock_until = IF(n >= ?, ?, IF(reset_at < ?, 0, lock_until)), " +
          "reset_at = IF(reset_at < ?, ?, reset_at)",
          [K(key), t + windowMs, t, max, t + lockMs, t, t, t + windowMs]);
        await sweep(p);
      } catch (e) { if (fallback) fallback.fail(key); }
    },
    async ok(key) {
      try { await P().query("DELETE FROM rate_limits WHERE k=?", [K(key)]); } catch (e) { if (fallback) fallback.ok(key); }
    },
    async hit(key) {
      try {
        const p = P(), t = Date.now();
        await p.query(
          "INSERT INTO rate_limits (k,n,reset_at,lock_until) VALUES (?,1,?,0) ON DUPLICATE KEY UPDATE " +
          "n = IF(reset_at < ?, 1, n + 1), reset_at = IF(reset_at < ?, ?, reset_at)", [K(key), t + windowMs, t, t, t + windowMs]);
        const [r] = await p.query("SELECT n FROM rate_limits WHERE k=?", [K(key)]);
        await sweep(p);
        return !r.length || Number(r[0].n) <= max;
      } catch (e) { return fallback ? fallback.hit(key) : true; }
    }
  };
}

/* ---------------------------------------------------------------- 2. SESSION REVOKE ---- */
const newTokenId = () => crypto.randomBytes(8).toString("hex");
/* token mein v (tokenVersion) aur j (token id) hota hai. Purane tokens (bina v/j) tab tak chalte hain jab tak user ka tokenVersion 0 hai */
function sessionRevoked(user, tok) {
  if (!user || !tok) return true;
  if ((Number(tok.v) || 0) !== (Number(user.tokenVersion) || 0)) return true;
  if (tok.j && Array.isArray(user.rev) && user.rev.some(r => r && r.j === tok.j)) return true;
  return false;
}
/* logout: is token ko revoked list mein daalo (list chhoti rakhi jati hai); all=true => user ke tamam sessions */
function withLogout(user, tok, all) {
  const u = Object.assign({}, user), now = Math.floor(Date.now() / 1000);
  if (all) { u.tokenVersion = (Number(u.tokenVersion) || 0) + 1; u.rev = []; return u; }
  const rev = (Array.isArray(u.rev) ? u.rev : []).filter(r => r && r.e > now);
  if (tok && tok.j) rev.push({ j: tok.j, e: Number(tok.exp) || now + 86400 });
  u.rev = rev.slice(-50);
  return u;
}

/* ---------------------------------------------------------------- 3. PASSWORD POLICY ---- */
const COMMON = new Set(["password", "password1", "password123", "12345678", "123456789", "1234567890", "qwertyui", "qwerty123", "iloveyou",
  "admin123", "admin@123", "admin1234", "abcd1234", "abc12345", "11111111", "00000000", "12341234", "pakistan", "pakistan123", "changeme", "changeme123", "letmein1", "welcome1", "zainmed", "zainmed123"]);
function passwordProblem(pw, username) {
  const p = String(pw == null ? "" : pw);
  if (p.length < 8) return "Password must be at least 8 characters.";
  if (p.length > 128) return "Password is too long (max 128 characters).";
  const l = p.toLowerCase();
  if (COMMON.has(l)) return "This password is too common. Choose a stronger one.";
  if (username && l === String(username).toLowerCase()) return "Password must not be the same as the username.";
  if (/^(.)\1+$/.test(p)) return "Password must not be one repeated character.";
  if (!(/[a-z]/i.test(p) && /[0-9]/.test(p)) && p.length < 12) return "Use letters and numbers (or make it 12+ characters).";
  return "";
}

/* ---------------------------------------------------------------- 4. BACKUPS ---- */
const FORMAT_CLINIC = "zainmed-clinic-backup", FORMAT_FULL = "zainmed-full-backup", SCHEMA_VERSION = 2;
const sha256 = b => crypto.createHash("sha256").update(b).digest("hex");
const tablesChecksum = tables => sha256(Buffer.from(JSON.stringify(tables), "utf8"));
/* clinic backup file ka andar ka object */
function makeClinicBackup(code, tables, meta) {
  return Object.assign({ format: FORMAT_CLINIC, schemaVersion: SCHEMA_VERSION, clinic: code, exportedAt: new Date().toISOString(), checksum: tablesChecksum(tables), tables }, meta || {});
}
function makeFullBackup(tables, meta) {
  return Object.assign({ format: FORMAT_FULL, schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), checksum: tablesChecksum(tables), tables }, meta || {});
}
/* gzip + (agar key ho to) AES-256-GCM. File ka shuru "ZMB1" (encrypted) ya gzip magic (plain) */
function encryptBuf(buf, key) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const k = crypto.scryptSync(String(key), salt, 32);
  const c = crypto.createCipheriv("aes-256-gcm", k, iv), ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from("ZMB1"), salt, iv, c.getAuthTag(), ct]);
}
function decryptBuf(buf, key) {
  if (buf.slice(0, 4).toString() !== "ZMB1") throw new Error("Not an encrypted ZainMed backup");
  if (!key) throw new Error("Backup is encrypted but no backup key is configured (BACKUP_KEY)");
  const salt = buf.slice(4, 20), iv = buf.slice(20, 32), tag = buf.slice(32, 48), ct = buf.slice(48);
  const k = crypto.scryptSync(String(key), salt, 32);
  const d = crypto.createDecipheriv("aes-256-gcm", k, iv); d.setAuthTag(tag);
  try { return Buffer.concat([d.update(ct), d.final()]); } catch (e) { throw new Error("Wrong backup key or the backup file is damaged"); }
}
function packBackup(obj, key) {
  const raw = Buffer.from(JSON.stringify(obj), "utf8");
  let buf = zlib.gzipSync(raw, { level: 6 });
  const enc = !!key; if (enc) buf = encryptBuf(buf, key);
  return { buf, enc, size: buf.length, rawSize: raw.length, sha256: sha256(buf) };
}
function unpackBackup(buf, key) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.slice(0, 4).toString() === "ZMB1") b = decryptBuf(b, key);
  if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
  return JSON.parse(b.toString("utf8"));
}
/* backup ki jaanch: shakal, checksum, store names, har row ka clinic. clinic ke saath ho to identity bhi match karta hai */
function verifyBackupObject(o, opts) {
  opts = opts || {}; const errors = [], warnings = [], summary = { tables: {}, clinics: [] };
  if (!o || typeof o !== "object") return { ok: false, errors: ["Backup is empty or not an object"], warnings, summary };
  if (o.format !== FORMAT_CLINIC && o.format !== FORMAT_FULL) errors.push("Unknown backup format");
  if (!o.tables || typeof o.tables !== "object") errors.push("Backup has no tables");
  if (Number(o.schemaVersion) > SCHEMA_VERSION) errors.push("Backup was made by a newer ZainMed version (schema " + o.schemaVersion + ")");
  if (errors.length) return { ok: false, errors, warnings, summary };
  if (o.checksum) { if (tablesChecksum(o.tables) !== o.checksum) errors.push("Checksum mismatch: the backup file is damaged or was edited"); }
  else warnings.push("This backup has no checksum (older format); structure was checked but integrity cannot be proven");
  const rec = Array.isArray(o.tables.records) ? o.tables.records : [];
  if (!Array.isArray(o.tables.records)) errors.push("Backup has no 'records' table");
  const clinics = new Set(), bad = [];
  for (const r of rec) {
    if (!r || typeof r.clinic !== "string" || typeof r.store !== "string" || r.id === undefined || r.id === null || r.data === undefined || r.data === null) { bad.push(r); continue; }
    if (opts.stores && opts.stores.indexOf(r.store) < 0) { warnings.push("Unknown store skipped: " + r.store); continue; }
    clinics.add(r.clinic); summary.tables[r.store] = (summary.tables[r.store] || 0) + 1;
  }
  if (bad.length) errors.push(bad.length + " record(s) are malformed (missing clinic / store / id / data)");
  summary.clinics = Array.from(clinics); summary.records = rec.length;
  if (opts.clinic) {
    if (o.format === FORMAT_CLINIC && o.clinic !== opts.clinic) errors.push("Backup belongs to clinic '" + o.clinic + "', not '" + opts.clinic + "'");
    if (summary.clinics.some(c => c !== opts.clinic)) errors.push("Backup contains data of other clinics; refusing to restore it into '" + opts.clinic + "'");
    if (!summary.clinics.length) errors.push("Backup has no records for clinic '" + opts.clinic + "'");
  }
  return { ok: errors.length === 0, errors, warnings: Array.from(new Set(warnings)), summary };
}
/* Restore: sirf ek clinic ke records + counters. Pehle verify, phir transaction (kuch bhi fail => rollback, live data waisa hi). */
async function restoreClinic(pool, obj, code, opts) {
  opts = opts || {};
  const v = verifyBackupObject(obj, { clinic: code, stores: opts.stores });
  if (!v.ok) { const e = new Error("Backup rejected: " + v.errors.join("; ")); e.status = 400; throw e; }
  const rows = obj.tables.records.filter(r => r.clinic === code && (!opts.stores || opts.stores.indexOf(r.store) >= 0));
  const counters = Array.isArray(obj.tables.counters) ? obj.tables.counters.filter(c => c && typeof c.ckey === "string" && (c.ckey === code || c.ckey.indexOf(code + ":") === 0 || opts.defaultClinic === code && c.ckey.indexOf(":") < 0)) : [];
  const conn = await pool.getConnection();
  let inTx = false;
  try {
    await conn.query("START TRANSACTION"); inTx = true;
    await conn.query("DELETE FROM records WHERE clinic=?", [code]);
    for (let i = 0; i < rows.length; i += 100) {
      const ch = rows.slice(i, i + 100);
      await conn.query("INSERT INTO records (clinic,store,id,data) VALUES " + ch.map(() => "(?,?,?,?)").join(","),
        ch.flatMap(r => [r.clinic, r.store, String(r.id), typeof r.data === "string" ? r.data : JSON.stringify(r.data)]));
    }
    if (counters.length) {
      await conn.query("DELETE FROM counters WHERE ckey LIKE ?" + (opts.defaultClinic === code ? "" : ""), [code + ":%"]);
      for (const c of counters) await conn.query("INSERT INTO counters (ckey,cval) VALUES (?,?) ON DUPLICATE KEY UPDATE cval=VALUES(cval)", [c.ckey, Number(c.cval) || 0]);
    }
    /* webhook settings (backup mein ho to) bhi wapas aate hain; purane backups mein ye table nahi hota — tab maujooda webhooks chhede nahi jate */
    let hooks = 0;
    if (Array.isArray(obj.tables.webhooks)) {
      const hk = obj.tables.webhooks.filter(h => h && h.clinic === code && typeof h.id === "string" && typeof h.url === "string" && typeof h.secret === "string");
      await conn.query("DELETE FROM webhooks WHERE clinic=?", [code]);
      for (const h of hk) await conn.query("INSERT INTO webhooks (id,clinic,url,secret,events,active) VALUES (?,?,?,?,?,?)", [h.id, code, h.url, h.secret, typeof h.events === "string" ? h.events : JSON.stringify(h.events || []), h.active ? 1 : 0]);
      hooks = hk.length;
    }
    await conn.query("COMMIT"); inTx = false;
    return { restoredRecords: rows.length, restoredCounters: counters.length, restoredWebhooks: hooks, warnings: v.warnings };
  } catch (e) {
    if (inTx) { try { await conn.query("ROLLBACK"); } catch (x) { /* ignore */ } }
    throw e;
  } finally { conn.release(); }
}
/* Retention: kis kind ke kitne naye backups rakhne hain; baqi purane mitane ki list (id) wapis */
const RETAIN = { daily: 7, weekly: 4, monthly: 6, manual: 20, "pre-restore": 10, "pre-migration": 5 };
function retentionDeletes(list, retain) {
  retain = Object.assign({}, RETAIN, retain || {});
  const by = {}; list.forEach(b => { (by[b.kind] = by[b.kind] || []).push(b); });
  const del = [];
  Object.keys(by).forEach(k => {
    const keep = retain[k] == null ? 20 : retain[k];
    by[k].filter(b => b.status === "ok").sort((a, b) => String(b.created).localeCompare(String(a.created))).slice(keep).forEach(b => del.push(b.id));
  });
  return del;
}

/* ---------------------------------------------------------------- 5. MIGRATIONS ---- */
async function runMigrations(pool, list, log, before) {
  await pool.query("CREATE TABLE IF NOT EXISTS schema_migrations (version INT NOT NULL PRIMARY KEY, name VARCHAR(100) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  const [done] = await pool.query("SELECT version FROM schema_migrations");
  const have = new Set(done.map(r => Number(r.version))), applied = [];
  const pending = list.filter(m => !have.has(m.version));
  if (pending.length && before) { try { await before(pending); } catch (e) { if (log) log("backup before migration failed (continuing, migrations are additive): " + (e && e.message)); } }
  for (const m of list.slice().sort((a, b) => a.version - b.version)) {
    if (have.has(m.version)) continue;
    await m.up(pool);
    await pool.query("INSERT INTO schema_migrations (version,name) VALUES (?,?)", [m.version, m.name]);
    applied.push(m.version); if (log) log("migration " + m.version + " applied: " + m.name);
  }
  return applied;
}

module.exports = { makeSharedLimiter, newTokenId, sessionRevoked, withLogout, passwordProblem,
  FORMAT_CLINIC, FORMAT_FULL, SCHEMA_VERSION, tablesChecksum, makeClinicBackup, makeFullBackup, packBackup, unpackBackup,
  encryptBuf, decryptBuf, verifyBackupObject, restoreClinic, retentionDeletes, RETAIN, runMigrations, sha256 };
