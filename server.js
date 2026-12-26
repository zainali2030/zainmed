/* ============================================================
   ZainMed — MULTI-CLINIC BACKEND SERVER
   Node.js + Express + MySQL
   Software developed by Zain Ali — 03702906075

   Run:  node server.js   ->  http://localhost:4000
   Master panel (clinics banane ke liye):  http://localhost:4000/master.html
   Settings: config.json (server.js ke saath wali file)
============================================================ */
const express = require("express");
const cors = require("cors");
const mysql = require("mysql2/promise");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const SEC = require("./security");
const OPS = require("./ops");
const MFA = require("./mfa");
const WH = require("./webhooks");
const DEPT = require("./departments");
const SCOPE = require("./scope");
const TZ_MIN = Number.isFinite(Number(process.env.CLINIC_TZ_OFFSET_MIN)) && process.env.CLINIC_TZ_OFFSET_MIN !== "" ? Number(process.env.CLINIC_TZ_OFFSET_MIN) : 300;   /* clinic ka UTC offset (Pakistan = +300 min) — shift ke liye */
const { AsyncLocalStorage } = require("async_hooks");
const reqCtx = new AsyncLocalStorage();
const PLANS = require("./plans");
const SIGNUP = require("./signup");
const MAILER = require("./mailer");

/* ---------- CONFIG: config.json ya environment variables ---------- */
let CFG = {};
try { CFG = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8")); } catch (e) { /* config.json optional */ }
/* Vercel mein variable ka naam MASTER_KEY ya masterKey (dono chalte hain) likh sakte hain */
const pick = (envName, key, def) => process.env[envName] || process.env[key] || CFG[key] || def;

const PORT        = pick("PORT", "port", 4000);
const DB = {
  host:     pick("DB_HOST", "dbHost", "127.0.0.1"),
  user:     pick("DB_USER", "dbUser", "root"),
  password: pick("DB_PASS", "dbPass", ""),
  database: pick("DB_NAME", "dbName", "abraj_medical_center"),
  port:     Number(pick("DB_PORT", "dbPort", 3306)),
  ssl:      ["1","true","yes"].includes(String(pick("DB_SSL", "dbSsl", "")).toLowerCase()) ? { minVersion: "TLSv1.2", rejectUnauthorized: true } : undefined
};
const IS_VERCEL = !!process.env.VERCEL;   /* Vercel par server.listen() nahi chalta, app export hoti hai */
const MASTER_KEY  = String(pick("MASTER_KEY", "masterKey", ""));   /* master panel ka password (config.json / env mein khud likhein; default koi nahi) */
const MASTER_USER = pick("MASTER_USER", "masterUser", "owner");                  /* owner ka naam */
const WEBHOOK_KEY = pick("WEBHOOK_KEY", "webhookKey", "");               /* WhatsApp / n8n webhook ki key */
const GEMINI_KEY  = pick("GEMINI_API_KEY", "geminiKey", "");
const GEMINI_MODEL= pick("GEMINI_MODEL", "geminiModel", "gemini-2.5-flash");
const CLAUDE_KEY  = pick("ANTHROPIC_API_KEY", "anthropicKey", "");
const CLAUDE_MODEL= pick("ANTHROPIC_MODEL", "anthropicModel", "claude-haiku-5-5");
const TZ          = pick("CLINIC_TZ", "timezone", "Asia/Karachi");
const DEV_CONTACT = "Zain Ali — 03702906075";
/* ---------- SECURITY config ---------- */
const WEAK_MASTER = !MASTER_KEY || MASTER_KEY === "ChangeMe@123" || MASTER_KEY.length < 8;       /* kamzor / khali key => owner panel band */
const SESSION_SECRET_EXPLICIT = String(pick("SESSION_SECRET", "sessionSecret", ""));
const SESSION_SECRET = SESSION_SECRET_EXPLICIT ||
  crypto.createHash("sha256").update("zainmed-session|" + MASTER_KEY + "|" + DB.password + "|" + DB.database).digest("hex");
const SECRET_OK = SESSION_SECRET_EXPLICIT.length >= 32 || !WEAK_MASTER;     /* secret andaza karna mumkin ho to login tokens ban hi nahi sakte */
const TOKEN_TTL_SEC = Number(pick("TOKEN_TTL_HOURS", "tokenTtlHours", 720)) * 3600;
const ALLOWED_ORIGINS = String(pick("ALLOWED_ORIGINS", "allowedOrigins", "")).split(",").map(x => x.trim()).filter(Boolean);
const safeEq = (a, b) => { const x = crypto.createHash("sha256").update(String(a == null ? "" : a)).digest(), y = crypto.createHash("sha256").update(String(b == null ? "" : b)).digest(); return crypto.timingSafeEqual(x, y); };
/* Asal client IP: Vercel par us ka apna header (client badal nahi sakta); doosre hosting par sirf tab jab TRUST_PROXY=1 ho */
const TRUST_PROXY = String(pick("TRUST_PROXY", "trustProxy", "")) === "1";
const clientIp = req => {
  const h = n => String(req.get(n) || "").split(",")[0].trim();
  let v = "";
  if (IS_VERCEL) v = h("x-vercel-forwarded-for") || h("x-real-ip");
  else if (TRUST_PROXY) v = h("x-forwarded-for") || h("x-real-ip");
  if (!v) v = String(req.socket && req.socket.remoteAddress || "");
  return v.replace(/^::ffff:/, "").slice(0, 64);
};
/* Limiters MySQL mein (sab server instances ke liye ek jaisi); DB na chale to in-memory fallback */
const sharedLim = (name, o) => OPS.makeSharedLimiter(Object.assign({ getPool: () => pool, name, fallback: SEC.makeLimiter(o) }, o));
const loginLimiter  = sharedLim("login", { max: 8,  windowMs: 15 * 60000, lockMs: 5 * 60000 });    /* ek account par 8 galat => 5 min lock */
const ipLimiter     = sharedLim("ip", { max: 40, windowMs: 15 * 60000, lockMs: 10 * 60000 });   /* ek IP se 40 galat => 10 min lock */
const masterLimiter = sharedLim("master", { max: 8,  windowMs: 15 * 60000, lockMs: 15 * 60000 });   /* owner panel par guess karne walon ke liye */
const aiLimiter     = SEC.makeLimiter({ max: 30, windowMs: 60000,      lockMs: 1000 });         /* AI / scan: 30 requests per minute per user */

const STORES = ["patients","visits","doctors","tests","payments","expenses","users","settings","audit","counters",
                "appointments","leads","inventory","staff","usreports","labreports","attendance","diststores","distorders","distledger","distmaster","trash","xrayimg","rxtemplates","patdocs","patdocdata","radimg","radimgdata","nursing","hms"];
const ALL_PERMS = ["distributor","dashboard","newvisit","patients","emr","doctors","lab","ultrasound","injection","billing","expenses","reports",
                   "appointments","leads","inventory","staff","agent","users","settings","backup","delete","nursing"];
const DEFAULT_CLINIC = "abraj";
const ADMIN_ID = "usr_faheem_admin";

let pool = null;

/* ---------- helpers ---------- */
const todayStr = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const parseRow = r => { try { return JSON.parse(r.data); } catch (e) { return null; } };
const recId = obj => String(obj && obj.id !== undefined ? obj.id : (obj && obj.key !== undefined ? obj.key : ""));
const errMsg = e => String((e && e.message) || e);
const cleanCode = s => String(s || "").trim().toLowerCase();
const validCode = s => /^[a-z0-9_-]{2,30}$/.test(s);
const ckey = (req, key) => (req.clinic === DEFAULT_CLINIC ? key : req.clinic + ":" + key);

/* ---------- Database + tables + purani data ki migration ---------- */
async function initDB() {
  /* Cloud MySQL par CREATE DATABASE ki ijazat aksar nahi hoti — wahan database pehle se bana hota hai, isliye error ignore */
  try {
    const conn = await mysql.createConnection({ host: DB.host, port: DB.port, user: DB.user, password: DB.password, ssl: DB.ssl });
    try { await conn.query("CREATE DATABASE IF NOT EXISTS `" + DB.database + "` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"); }
    catch (e) { console.log("CREATE DATABASE skip:", e.message); }
    await conn.end();
  } catch (e) { if (!IS_VERCEL) throw e; /* Vercel par neeche pool se hi asli error milega */ }
  pool = mysql.createPool({ host: DB.host, port: DB.port, user: DB.user, password: DB.password, database: DB.database, ssl: DB.ssl,
                            connectionLimit: IS_VERCEL ? 3 : 20, waitForConnections: true, queueLimit: 0, enableKeepAlive: true, charset: "utf8mb4_unicode_ci", connectTimeout: 15000 });
  await pool.query("SELECT 1");

  await pool.query(
    "CREATE TABLE IF NOT EXISTS records (" +
    "clinic VARCHAR(40) NOT NULL DEFAULT '" + DEFAULT_CLINIC + "', " +
    "store VARCHAR(32) NOT NULL, " +
    "id VARCHAR(64) NOT NULL, " +
    "data LONGTEXT NOT NULL, " +
    "updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
    "PRIMARY KEY (clinic,store,id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  /* Live Sync: "kya naya badla?" wali query tez rakhne ke liye index (peechay chalta hai, startup nahi rokta) */
  (async () => { try { const [ix] = await pool.query("SHOW INDEX FROM records WHERE Key_name='idx_clinic_upd'"); if (!ix.length) await pool.query("ALTER TABLE records ADD INDEX idx_clinic_upd (clinic, updated_at)"); } catch (e) { console.warn("idx_clinic_upd:", e.message); } })();

  /* Agar records table purani (bina clinic column) hai to khud upgrade ho jayegi — purana data 'abraj' clinic ka ban jayega */
  const [cols] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='records' AND COLUMN_NAME='clinic'",
    [DB.database]);
  if (!cols.length) {
    await pool.query("ALTER TABLE records ADD COLUMN clinic VARCHAR(40) NOT NULL DEFAULT '" + DEFAULT_CLINIC + "' FIRST, " +
                     "DROP PRIMARY KEY, ADD PRIMARY KEY (clinic,store,id)");
    console.log(" Purani database upgrade ho gayi (multi-clinic). Purana data clinic 'abraj' mein hai.");
  }

  await pool.query(
    "CREATE TABLE IF NOT EXISTS counters (" +
    "ckey VARCHAR(64) NOT NULL PRIMARY KEY, " +
    "cval BIGINT NOT NULL DEFAULT 1) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

  await pool.query(
    "CREATE TABLE IF NOT EXISTS clinics (" +
    "code VARCHAR(40) NOT NULL PRIMARY KEY, " +
    "name VARCHAR(200) NOT NULL, " +
    "address VARCHAR(300) NOT NULL DEFAULT '', " +
    "phone VARCHAR(60) NOT NULL DEFAULT '', " +
    "admin_user VARCHAR(60) NOT NULL, " +
    "admin_pass VARCHAR(100) NOT NULL, " +
    "active TINYINT NOT NULL DEFAULT 1, " +
    "expiry DATE NULL, " +
    "note VARCHAR(300) NOT NULL DEFAULT '', " +
    "clinic_type VARCHAR(20) NOT NULL DEFAULT 'clinic', " +
    "created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

  try { await pool.query("ALTER TABLE clinics MODIFY admin_pass VARCHAR(255) NOT NULL"); } catch (e) { console.log("admin_pass column:", e.message); }

  const [typeCols] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='clinics' AND COLUMN_NAME='clinic_type'",
    [DB.database]);
  if (!typeCols.length) {
    await pool.query("ALTER TABLE clinics ADD COLUMN clinic_type VARCHAR(20) NOT NULL DEFAULT 'clinic' AFTER note");
    console.log("Clinic type field add ho gaya; purane accounts Clinic ke taur par rahenge.");
  }

  const [planCols] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='clinics' AND COLUMN_NAME='plan'",
    [DB.database]);
  if (!planCols.length) {
    await pool.query("ALTER TABLE clinics ADD COLUMN plan VARCHAR(20) NOT NULL DEFAULT 'pro' AFTER clinic_type");
    console.log("Plan field add ho gaya; purane accounts Pro plan par (unlimited) rahenge.");
  }
  const [deletedCols] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='clinics' AND COLUMN_NAME='deleted_at'",
    [DB.database]);
  if (!deletedCols.length) {
    await pool.query("ALTER TABLE clinics ADD COLUMN deleted_at DATETIME NULL");
    console.log("Clinic archive field add ho gaya; existing accounts unchanged rahenge.");
  }
  await pool.query("CREATE TABLE IF NOT EXISTS platform_config (k VARCHAR(40) NOT NULL PRIMARY KEY, v MEDIUMTEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await pool.query("CREATE TABLE IF NOT EXISTS pay_requests (id VARCHAR(40) NOT NULL PRIMARY KEY, clinic VARCHAR(40) NOT NULL, plan VARCHAR(20) NOT NULL, period VARCHAR(10) NOT NULL, amount INT NOT NULL, trx VARCHAR(80) NOT NULL, sender VARCHAR(40) NOT NULL DEFAULT '', shot MEDIUMTEXT NULL, status VARCHAR(12) NOT NULL DEFAULT 'pending', note VARCHAR(200) NOT NULL DEFAULT '', created TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, decided TIMESTAMP NULL, INDEX (clinic), INDEX (status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await pool.query("CREATE TABLE IF NOT EXISTS ai_usage (clinic VARCHAR(40) NOT NULL, ym CHAR(7) NOT NULL, n INT NOT NULL DEFAULT 0, PRIMARY KEY (clinic, ym)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await pool.query("CREATE TABLE IF NOT EXISTS owner_log (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, actor VARCHAR(40) NOT NULL DEFAULT '', action VARCHAR(30) NOT NULL, target VARCHAR(60) NOT NULL DEFAULT '', detail VARCHAR(300) NOT NULL DEFAULT '', INDEX (action)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await pool.query("CREATE TABLE IF NOT EXISTS notices (id VARCHAR(40) NOT NULL PRIMARY KEY, title VARCHAR(120) NOT NULL, body TEXT NOT NULL, level VARCHAR(10) NOT NULL DEFAULT 'info', target VARCHAR(600) NOT NULL DEFAULT 'all', active TINYINT NOT NULL DEFAULT 1, expires DATE NULL, created TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  await pool.query("CREATE TABLE IF NOT EXISTS notice_reads (notice_id VARCHAR(40) NOT NULL, clinic VARCHAR(40) NOT NULL, ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (notice_id, clinic)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

  /* Naye server par koi default clinic (known password ke saath) nahi banti. Sirf config.json mein "seedDefaultClinic": true likhne par. */
  if (pick("SEED_DEFAULT_CLINIC", "seedDefaultClinic", false))
    await pool.query(
      "INSERT IGNORE INTO clinics (code,name,address,phone,admin_user,admin_pass) VALUES (?,?,?,?,?,?)",
      [DEFAULT_CLINIC, "Default Clinic", "", "", "admin", SEC.hashPasswordSync("Change-" + crypto.randomBytes(6).toString("hex"))]);

  await OPS.runMigrations(pool, MIGRATIONS, console.log, async () => {     /* migration se pehle (agar backups table maujood ho) poora backup */
    const [t] = await pool.query("SHOW TABLES LIKE 'backups'");
    if (t.length) await createBackup("pre-migration", null);
  });
  await migratePasswords();
  const [all] = await pool.query("SELECT * FROM clinics");
  for (const c of all) await syncAdmin(c);
}

/* Purane plain-text passwords ek baar hash mein badal diye jate hain (clinics.admin_pass + har clinic ke users) */
async function migratePasswords() {
  let n = 0;
  const [cl] = await pool.query("SELECT code,admin_pass FROM clinics");
  for (const c of cl) if (c.admin_pass && !SEC.isHashed(c.admin_pass)) {
    await pool.query("UPDATE clinics SET admin_pass=? WHERE code=?", [await SEC.hashPassword(c.admin_pass), c.code]); n++;
  }
  const [us] = await pool.query("SELECT clinic,id,data FROM records WHERE store='users'");
  for (const r of us) {
    const u = parseRow(r); if (!u || !u.password || SEC.isHashed(u.password)) continue;
    u.password = await SEC.hashPassword(u.password);
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='users' AND id=?", [JSON.stringify(u), r.clinic, r.id]); n++;
  }
  if (n) console.log(" Security: " + n + " purane plain-text password hash mein badal diye gaye.");
}

/* Har clinic ka admin account server khud bana/update kar deta hai */
async function syncAdmin(c) {
  const user = {
    id: ADMIN_ID, username: c.admin_user, password: SEC.isHashed(c.admin_pass) ? c.admin_pass : SEC.hashPasswordSync(c.admin_pass),
    fullName: c.owner_name ? c.owner_name : c.admin_user + " (Administrator)", role: "admin",
    permissions: ALL_PERMS.filter(p => p !== "users" && p !== "settings"), active: true, createdAt: "2025-01-01T00:00:00.000Z"
  };
  if (c.source === "self") user.selfOwner = true;   /* sirf self-signup hospital ke malik ko Users page */
  /* pehle ka tokenVersion / logout list barkarar rakho (warna har server start par logout wapis "khul" jata); password badla ho to purane sessions band */
  const [oldRows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users' AND id=?", [c.code, ADMIN_ID]);
  const old = oldRows.length ? parseRow(oldRows[0]) : null;
  user.tokenVersion = old ? (Number(old.tokenVersion) || 0) : 0;
  user.rev = old && Array.isArray(old.rev) ? old.rev : [];
  user.sessions = old && Array.isArray(old.sessions) ? old.sessions : [];
  if (old && old.password && old.password !== user.password) { user.tokenVersion += 1; user.rev = []; }
  await pool.query(
    "INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)",
    [c.code, "users", ADMIN_ID, JSON.stringify(user)]);
  dropUserCache(c.code);
}

/* ---------- clinic lookup (10 sec cache) ---------- */
const clinicCache = new Map();
let plansCache = null;
async function getPlansCfg() {
  if (plansCache && Date.now() - plansCache.t < 10000) return plansCache.v;
  let saved = null;
  try { const [r] = await pool.query("SELECT v FROM platform_config WHERE k='plans'"); if (r.length) saved = JSON.parse(r[0].v); } catch (e) { /* default plans */ }
  const v = PLANS.normalizePlans(saved);
  plansCache = { t: Date.now(), v };
  return v;
}
async function getClinic(code) {
  const hit = clinicCache.get(code);
  if (hit && Date.now() - hit.t < 10000) return hit.v;
  const [rows] = await pool.query(
    "SELECT code,name,address,phone,admin_user,admin_pass,active,deleted_at,DATE_FORMAT(expiry,'%Y-%m-%d') AS expiry,note,clinic_type,plan,max_branches,trial_end_ms,owner_name,owner_email,source FROM clinics WHERE code=?", [code]);
  const v = rows.length ? rows[0] : null;
  clinicCache.set(code, { t: Date.now(), v });
  return v;
}
function clinicProblem(c) {
  if (!c) return { status: 404, msg: "Clinic ID is wrong. Please check again." };
  if (c.deleted_at) return { status: 403, msg: "This clinic account is archived. Contact the software provider to restore access." };
  if (!c.active) return { status: 403, msg: "This clinic account is deactivated. Please contact the software provider: " + DEV_CONTACT };
  /* expiry par ab login band nahi hota: clinic "sirf dekhne" (read-only) mode mein chala jata hai (neeche plan guard dekhein) */
  return null;
}

/* ---------- express app ---------- */
const app = express();
const isLocalHost = h => /^(localhost|127\.0\.0\.1|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(String(h || ""));
app.disable("x-powered-by");
app.use(cors((req, cb) => {                       /* sirf apni hi site (ya allow-list) browser se API chala sakti hai */
  const o = req.get("origin");
  let ok = !o;
  if (o && ALLOWED_ORIGINS.includes(o)) ok = true;
  else if (o) { try { ok = new URL(o).host === req.get("host"); } catch (e) { ok = false; } }
  if (!ok && o === "null" && isLocalHost(req.get("host"))) ok = true;    /* index.html ko file:// se khol kar local server par chalana */
  cb(null, { origin: ok, allowedHeaders: ["Content-Type", "Authorization", "X-Clinic", "x-master-user", "x-master-key", "x-webhook-key"], maxAge: 600 });
}));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.secure || String(req.get("x-forwarded-proto") || "") === "https") res.setHeader("Strict-Transport-Security", "max-age=15552000");
  if (req.path.startsWith("/api")) res.setHeader("Cache-Control", "no-store");
  next();
});
/* database ke andar ki tafseel (SQL / host) kabhi browser ko nahi jati */
app.use((req, res, next) => {
  const j = res.json.bind(res);
  res.json = (o) => {
    if (res.statusCode >= 500 && o && typeof o.error === "string" && /(\bER_[A-Z_]+|ECONN\w+|ETIMEDOUT|ENOTFOUND|sqlState|Access denied|Unknown column|SQL syntax|mysql)/i.test(o.error)) {
      console.error("DB error (client ko chhupa diya):", o.error); o = Object.assign({}, o, { error: "Server / database problem. Please try again in a little while." });
    }
    return j(o);
  };
  next();
});
/* JSON jawab gzip ho kar jata hai (data 5-10 guna chhota => zyada clinics ho to bhi server/net halka rehta hai) */
app.use((req, res, next) => {
  if (!/gzip/.test(String(req.headers["accept-encoding"] || ""))) return next();
  const plain = res.json.bind(res);
  res.json = (obj) => {
    let s; try { s = JSON.stringify(obj); } catch (e) { return plain(obj); }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    if (s.length < 1500) return res.end(s);
    zlib.gzip(s, { level: 5 }, (err, buf) => {
      if (err) return res.end(s);
      res.setHeader("Content-Encoding", "gzip"); res.setHeader("Vary", "Accept-Encoding"); res.setHeader("Content-Length", buf.length);
      res.end(buf);
    });
    return res;
  };
  next();
});
app.use((req, res, next) => { res.setHeader("Permissions-Policy", "camera=(self), microphone=()"); next(); });
app.use((req, res, next) => reqCtx.run({ ip: clientIp(req), ua: String(req.get("user-agent") || "").slice(0, 160) }, next));
app.use(express.json({ limit: "25mb" }));
/* SECURITY: sirf ye files browser ko milengi (config.json, server.js waghera kabhi nahi) */
const PUBLIC_FILES = new Set(["index.html","booking.html","master.html","developer.html","robots.txt","sitemap.xml","login-bg.jpg","manifest.json","sw.js","distributor.js","icon-192.png","icon-512.png","demo-dashboard.jpg","demo-patients.jpg","demo-billing.jpg","demo-lab.jpg","demo-store.jpg","demo-video.mp4"]);
/* HTML / JS / JSON files gzip ho kar jati hain (index.html ~600KB se ~120KB) */
const gzCache = new Map();
/* Tasveer / video seedha apne headers ke saath (express ke sendFile par bharosa nahi: kuch hosts par type ghalat hone se <img> / <video> nahi chalte) */
const MEDIA_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", mp4: "video/mp4" };
function sendMedia(file, req, res) {
  let st; try { st = fs.statSync(file); if (!st.isFile()) return false; } catch (e) { return false; }
  const buf = fs.readFileSync(file);
  res.setHeader("Content-Type", MEDIA_TYPES[file.split(".").pop().toLowerCase()] || "application/octet-stream");
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "public, max-age=3600");
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
  if (m && (m[1] || m[2])) {
    const a = m[1] === "" ? st.size - parseInt(m[2], 10) : parseInt(m[1], 10);
    const b = (m[1] === "" || m[2] === "") ? st.size - 1 : Math.min(parseInt(m[2], 10), st.size - 1);
    if (!(a >= 0 && a <= b && a < st.size)) { res.statusCode = 416; res.setHeader("Content-Range", "bytes */" + st.size); res.end(); return true; }
    res.statusCode = 206; res.setHeader("Content-Range", "bytes " + a + "-" + b + "/" + st.size); res.setHeader("Content-Length", b - a + 1);
    res.end(buf.subarray(a, b + 1)); return true;
  }
  res.setHeader("Content-Length", st.size); res.end(buf); return true;
}

function sendPublic(name, req, res) {
  const file = path.join(__dirname, name);
  if (/\.(jpe?g|png|webp|gif|mp4)$/i.test(name) && sendMedia(file, req, res)) return;
  if (!/\.(html|js|json)$/.test(name) || !/gzip/.test(String(req.headers["accept-encoding"] || ""))) return res.sendFile(file);
  try {
    const st = fs.statSync(file);
    let hit = gzCache.get(name);
    if (!hit || hit.m !== st.mtimeMs) { hit = { m: st.mtimeMs, buf: zlib.gzipSync(fs.readFileSync(file), { level: 6 }) }; gzCache.set(name, hit); }
    const types = { html: "text/html; charset=utf-8", js: "application/javascript; charset=utf-8", json: "application/json; charset=utf-8" };
    res.setHeader("Content-Type", types[name.split(".").pop()]); res.setHeader("Content-Encoding", "gzip"); res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Cache-Control", "no-cache"); res.end(hit.buf);
  } catch (e) { res.sendFile(file); }
}
/* /zain-check diagnostic route hata diya gaya: wo server ki file-list public kar raha tha. */
app.get("/", (req, res) => sendPublic("index.html", req, res));
/* Patients ka public appointment booking page: /book  ya  /book/<clinic-code>  (login ki zaroorat nahi) */
app.get(["/book", "/book/:code"], (req, res) => sendPublic("booking.html", req, res));
/* Developer ka public page (Google ko dikhne ke liye): /zain ya /developer.html, aur uske screenshots /shots/... */
app.get(["/zain", "/developer"], (req, res) => sendPublic("developer.html", req, res));
app.get("/shots/:f", (req, res, next) => {
  if (!/^[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/.test(req.params.f)) return next();
  /* pehle shots/ folder, warna root (GitHub par photos kabhi folder ke bina flat upload ho jati hain) */
  const f1 = path.join(__dirname, "shots", req.params.f), f2 = path.join(__dirname, req.params.f);
  const file = fs.existsSync(f1) ? f1 : (fs.existsSync(f2) ? f2 : null);
  if (!file) return next();
  /* Content-Type seedha set (nosniff ke saath ghalat type ho to <img> me tasveer nahi dikhti, download ban jati hai) */
  const types = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
  res.set("Content-Type", types[req.params.f.split(".").pop().toLowerCase()]);
  res.set("Content-Disposition", "inline");
  res.set("Cache-Control", "public, max-age=86400");
  if (!sendMedia(file, req, res)) next();
});
/* ---------- Developer page ka profile (naam, text, photos): sirf owner login se badalta hai, /zain par sab ko final nazar aata hai ---------- */
app.get(["/zain-edit", "/developer-edit"], (req, res) => { res.setHeader("X-Robots-Tag", "noindex, nofollow"); sendPublic("developer-edit.html", req, res); });
const DEV_SLOTS = ["avatar", "portrait", "hero"];
async function devProfileGet() {
  await ensureReady();   /* Vercel par DB pehli request par connect hoti hai; yeh routes /api middleware se pehle hain */
  const [r] = await pool.query("SELECT v FROM platform_config WHERE k='dev_profile'");
  let v = {}; try { v = JSON.parse(r[0].v) || {}; } catch (x) { /* khali */ }
  return v;
}
app.get("/api/dev-profile", async (req, res) => {
  try { res.json(await devProfileGet()); } catch (e) { res.json({}); }   /* DB na ho to page apni default likhai dikhata hai */
});
app.get("/dev-photo/:slot", async (req, res, next) => {
  try {
    if (!DEV_SLOTS.includes(req.params.slot)) return next();
    await ensureReady();
    const [r] = await pool.query("SELECT v FROM platform_config WHERE k=?", ["dev_photo_" + req.params.slot]);
    const m = r[0] && /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(r[0].v);
    if (!m) return res.status(404).end();
    res.set("Content-Type", m[1]); res.set("Cache-Control", "public, max-age=31536000, immutable");
    res.end(Buffer.from(m[2], "base64"));
  } catch (e) { res.status(404).end(); }
});
app.get("/api/master/dev-profile", masterAuth, async (req, res) => {
  try { res.json(await devProfileGet()); } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/master/dev-profile", masterAuth, async (req, res) => {
  try {
    const b = req.body || {}, old = await devProfileGet();
    const t = (k, n) => String(b[k] == null ? (old[k] || "") : b[k]).replace(/[<>]/g, "").trim().slice(0, n);
    const v = Object.assign({}, old, { name: t("name", 60), role: t("role", 80), bio1: t("bio1", 600), bio2: t("bio2", 600) });
    if (b.hidePhotos !== undefined) v.hidePhotos = !!b.hidePhotos;
    await pool.query("INSERT INTO platform_config (k,v) VALUES ('dev_profile',?) ON DUPLICATE KEY UPDATE v=VALUES(v)", [JSON.stringify(v)]);
    await ownerLog("dev-profile", "-", "Developer page profile updated");
    res.json(v);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/master/dev-photo/:slot", masterAuth, async (req, res) => {
  try {
    if (!DEV_SLOTS.includes(req.params.slot)) return res.status(400).json({ error: "Galat photo slot" });
    const d = String((req.body || {}).data || "");
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(d);
    if (!m) return res.status(400).json({ error: "Sirf JPG, PNG ya WEBP photo chalti hai" });
    await ensureReady();
    const buf = Buffer.from(m[2], "base64");
    const okMagic = (m[1] === "image/jpeg" && buf[0] === 0xff && buf[1] === 0xd8) || (m[1] === "image/png" && buf[0] === 0x89 && buf[1] === 0x50) || (m[1] === "image/webp" && buf.slice(0, 4).toString() === "RIFF");
    if (!okMagic) return res.status(400).json({ error: "Yeh asli photo file nahi lagti" });
    if (buf.length > 3 * 1024 * 1024) return res.status(413).json({ error: "Photo 3 MB se chhoti rakhein" });
    await pool.query("INSERT INTO platform_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)", ["dev_photo_" + req.params.slot, d]);
    const v = await devProfileGet(); v.photos = Object.assign({}, v.photos, { [req.params.slot]: Date.now() });
    await pool.query("INSERT INTO platform_config (k,v) VALUES ('dev_profile',?) ON DUPLICATE KEY UPDATE v=VALUES(v)", [JSON.stringify(v)]);
    await ownerLog("dev-photo", req.params.slot, "Developer page photo changed");
    res.json(v);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.delete("/api/master/dev-photo/:slot", masterAuth, async (req, res) => {
  try {
    if (!DEV_SLOTS.includes(req.params.slot)) return res.status(400).json({ error: "Galat photo slot" });
    await ensureReady();
    await pool.query("DELETE FROM platform_config WHERE k=?", ["dev_photo_" + req.params.slot]);
    const v = await devProfileGet(); if (v.photos) delete v.photos[req.params.slot];
    await pool.query("INSERT INTO platform_config (k,v) VALUES ('dev_profile',?) ON DUPLICATE KEY UPDATE v=VALUES(v)", [JSON.stringify(v)]);
    res.json(v);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/:f", (req, res, next) => PUBLIC_FILES.has(req.params.f) ? sendPublic(req.params.f, req, res) : next());

/* ---------- PUBLIC routes (clinic ID ki zaroorat nahi) ---------- */
/* AI check: browser mein /api/ai-test kholein — AI key chal rahi hai ya nahi, saaf pata chal jata hai */
app.get("/api/ai-test", masterAuth, async (req, res) => {
  /* /api/ai-test?list=1  -> is key se kaun kaun se Gemini models milte hain
     /api/ai-test?model=gemini-2.5-flash -> koi bhi model seedha test karein */
  if (req.query.list || req.query.model) {
    const t1 = Date.now();
    try {
      if (!GEMINI_KEY) return res.json({ ok: false, error: "The server did not receive GEMINI_API_KEY" });
      if (req.query.list) {
        const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": GEMINI_KEY }, signal: AbortSignal.timeout(15000) });
        const j = await r.json();
        if (!r.ok) return res.json({ ok: false, status: r.status, ms: Date.now() - t1, error: (j.error && j.error.message) || "error" });
        return res.json({ ok: true, ms: Date.now() - t1, models: (j.models || []).filter(m => /generateContent/.test((m.supportedGenerationMethods || []).join())).map(m => String(m.name).replace("models/", "")).filter(n => /flash|pro/.test(n)) });
      }
      const mdl = String(req.query.model).replace(/[^a-zA-Z0-9._-]/g, "");
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + mdl + ":generateContent", {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY }, signal: AbortSignal.timeout(25000),
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with the single word OK." }] }] })
      });
      const j = await r.json();
      const t = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
      return res.json({ ok: r.ok, model: mdl, status: r.status, ms: Date.now() - t1, reply: t ? t.map(p => p.text || "").join("").slice(0, 40) : null, error: r.ok ? undefined : ((j.error && j.error.message) || "error") });
    } catch (e) { return res.json({ ok: false, ms: Date.now() - t1, error: errMsg(e) }); }
  }
  const t0 = Date.now();
  const prov = GEMINI_KEY ? "Gemini (" + GEMINI_MODEL + ")" : CLAUDE_KEY ? "Claude" : "none";
  try {
    const out = await askLLM("Reply with the single word OK.", [], "ping");
    res.json({ ok: true, provider: prov, ms: Date.now() - t0, reply: String(out || "").slice(0, 40) });
  } catch (e) { res.json({ ok: false, provider: prov, ms: Date.now() - t0, error: errMsg(e) }); }
});
app.get("/api/ping", (req, res) => res.json({ ok: true, service: "ZainMed API", time: new Date().toISOString() }));

/* Database ek hi baar connect hoti hai (pehli request par). Fail ho to server crash nahi hota — saaf error milta hai */
let readyP = null;
function ensureReady() {
  if (pool) return Promise.resolve();
  if (!readyP) readyP = initDB().catch(e => { readyP = null; pool = null; throw e; });
  return readyP;
}
app.get("/api/health", async (req, res) => {
  try { await ensureReady(); res.json(isOwnerReq(req) ? { ok: true, db: "connected", host: DB.host, port: DB.port, ssl: !!DB.ssl, database: DB.database } : { ok: true, db: "connected" }); }
  catch (e) { res.status(503).json(isOwnerReq(req) ? { ok: false, db: "FAILED", error: errMsg(e), host: DB.host, port: DB.port, ssl: !!DB.ssl, database: DB.database, user: DB.user } : { ok: false, db: "FAILED" }); }
});
app.use("/api", async (req, res, next) => {
  try { await ensureReady(); next(); }
  catch (e) { res.status(503).json({ error: "Could not connect to the database: " + errMsg(e) }); }
});

app.get("/api/clinic/:code", async (req, res) => {
  try {
    const code = cleanCode(req.params.code);
    if (!validCode(code)) return res.status(404).json({ error: "Clinic ID is wrong. Please check again." });
    const c = await getClinic(code);
    const p = clinicProblem(c);
    if (p) return res.status(p.status).json({ error: p.msg });
    res.set("Cache-Control", "no-store");
    res.json({ code: c.code, name: c.name, address: c.address, phone: c.phone, expiry: c.expiry, type: c.clinic_type || "clinic", plan: c.plan || "pro" });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ============================================================
   SELF-SIGNUP (Phase 1): hospital khud register ho, email OTP, 72 ghante ka free trial.
   Logic signup.js mein hai (test hota hai). Yahan sirf MySQL store, routes, Owner panel ke routes aur trial email cron hai.
   ============================================================ */
/* SIGNUP-BEGIN */
const mailer = MAILER.createMailer({
  MAIL_PROVIDER: pick("MAIL_PROVIDER", "mailProvider", ""), MAIL_FROM: pick("MAIL_FROM", "mailFrom", ""),
  SMTP_HOST: pick("SMTP_HOST", "smtpHost", ""), SMTP_PORT: pick("SMTP_PORT", "smtpPort", ""), SMTP_USER: pick("SMTP_USER", "smtpUser", ""), SMTP_PASS: pick("SMTP_PASS", "smtpPass", ""),
  RESEND_API_KEY: pick("RESEND_API_KEY", "resendApiKey", ""), BREVO_API_KEY: pick("BREVO_API_KEY", "brevoApiKey", "")
}, { production: !!(IS_VERCEL || process.env.NODE_ENV === "production") });
async function getSignupCfg() {
  try { const [r] = await pool.query("SELECT v FROM platform_config WHERE k='signup_cfg'"); return SIGNUP.normalizeCfg(r.length ? JSON.parse(r[0].v) : {}); }
  catch (e) { return SIGNUP.normalizeCfg({}); }
}
const SG_COLS = ["id", "email", "email_key", "full_name", "mobile", "pass_hash", "status", "otp_hash", "otp_expires_ms", "otp_attempts", "sends", "last_sent_ms", "ip", "ua", "created_ms", "verified_ms", "terms_ms", "clinic_code"];
const sgDb = {
  async getByHash(h) { const [r] = await pool.query("SELECT * FROM signups WHERE id=?", [String(h)]); return r[0] || null; },
  async insert(row) { const cols = SG_COLS.filter(k => row[k] !== undefined); await pool.query("INSERT INTO signups (" + cols.join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")", cols.map(k => row[k])); },
  async update(id, p) { const cols = Object.keys(p).filter(k => SG_COLS.indexOf(k) > 0); if (!cols.length) return; await pool.query("UPDATE signups SET " + cols.map(k => k + "=?").join(",") + " WHERE id=?", cols.map(k => p[k]).concat([id])); },
  async countStartsByIp(ip, since) { const [r] = await pool.query("SELECT COUNT(*) n FROM signups WHERE ip=? AND created_ms>=?", [ip, since]); return Number(r[0].n); },
  async countTrialsByIp(ip, since) { const [r] = await pool.query("SELECT COUNT(*) n FROM clinics WHERE source='self' AND signup_ip=? AND trial_started_ms>=?", [ip, since]); return Number(r[0].n); },
  async clinicByEmailKey(k) { const [r] = await pool.query("SELECT 1 FROM clinics WHERE owner_email_key=? LIMIT 1", [k]); return r.length > 0; },
  async ledgerHas(keys) { const [r] = await pool.query("SELECT k FROM trial_ledger WHERE k IN (" + keys.map(() => "?").join(",") + ") LIMIT 1", keys); return r.length ? r[0].k : null; },
  async codeTaken(code) { const [r] = await pool.query("SELECT 1 FROM clinics WHERE code=?", [code]); return r.length > 0; },
  async createClinic(c) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const k of c.ledgerKeys) {
        try { await conn.query("INSERT INTO trial_ledger (k,clinic,created_ms) VALUES (?,?,?)", [k, c.code, c.startMs]); }
        catch (e) { if (e && e.code === "ER_DUP_ENTRY") { await conn.rollback(); return { dupLedger: true }; } throw e; }
      }
      try {
        await conn.query("INSERT INTO clinics (code,name,address,phone,admin_user,admin_pass,active,expiry,note,clinic_type,plan,max_branches,trial_end_ms,trial_started_ms,owner_name,owner_email,owner_email_key,owner_mobile,email_verified_ms,source,facility_type,city,country,signup_ip) VALUES (?,?,?,?,?,?,1,?,?,?,?,1,?,?,?,?,?,?,?,'self',?,?,?,?)",
          [c.code, c.name, c.address, c.mobile, c.username, c.passHash, new Date(c.trialEndMs).toISOString().slice(0, 10), "Self-signup trial", c.clinicType || "clinic", "trial", c.trialEndMs, c.startMs, c.ownerName, c.email, c.emailKey, c.mobile, c.emailVerifiedMs || null, c.type, c.city, c.country, c.ip]);
      } catch (e) { if (e && e.code === "ER_DUP_ENTRY") { await conn.rollback(); return { dupCode: true }; } throw e; }
      if (c.logo) {
        const s = { key: "app", id: "app", clinicName: c.name, address: c.address, phone: c.mobile, footerText: "Thank you for visiting " + c.name + ".", logoDataUrl: c.logo };
        await conn.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)", [c.code, "settings", "app", JSON.stringify(s)]);
      }
      await conn.commit(); return { code: c.code };
    } catch (e) { try { await conn.rollback(); } catch (x) { /* ignore */ } throw e; }
    finally { conn.release(); }
  }
};
let sgSvc = null;
const sgService = () => sgSvc || (sgSvc = SIGNUP.createService({ store: sgDb, mailer, getCfg: getSignupCfg, secret: SESSION_SECRET, hashPassword: SEC.hashPassword, passwordProblem: (pw, u) => OPS.passwordProblem(pw, u) }));
const signupLim = sharedLim("sgn", { max: 40, windowMs: 10 * 60000, lockMs: 1000 });          /* ek IP: signup ke 40 calls / 10 min */
const sgRoute = fn => async (req, res) => {
  try {
    if (!SECRET_OK) return res.status(503).json({ error: "Server security setup is incomplete." });
    if (!(await signupLim.hit(clientIp(req)))) return res.status(429).json({ error: "Bohat zyada koshishein. Thori der baad dobara try karein.", code: "RATE" });
    const out = await fn(req); res.set("Cache-Control", "no-store"); res.json(out);
  } catch (e) {
    if (e && e.status && e.error) return res.status(e.status).json(Object.assign({ error: e.error }, e.code ? { code: e.code } : {}, e.retryAfter ? { retryAfter: e.retryAfter } : {}));
    console.error("signup error:", errMsg(e)); res.status(500).json({ error: "Kuch masla aa gaya. Dobara koshish karein." });
  }
};
const sgCtx = req => ({ ip: clientIp(req), ua: String(req.get("user-agent") || "") });
app.get("/api/signup/config", sgRoute(async () => { const c = await getSignupCfg(); return { enabled: c.enabled, trialHours: c.trialHours, otpTtlMin: c.otpTtlMin, resendCooldownSec: c.resendCooldownSec, hospitalTypes: SIGNUP.HOSPITAL_TYPES, mailReady: mailer.configured }; }));
app.post("/api/signup/start", sgRoute(req => sgService().start(req.body, sgCtx(req))));
app.post("/api/signup/resend", sgRoute(req => sgService().resend(req.body)));
app.post("/api/signup/verify", sgRoute(req => sgService().verify(req.body)));
app.post("/api/signup/complete", sgRoute(async req => {
  const r = await sgService().complete(req.body, sgCtx(req));
  clinicCache.delete(r.code);
  const c = await getClinic(r.code); await syncAdmin(c);
  const u = await freshUser(r.code, ADMIN_ID);
  await ownerLog("signup", r.code, "self-registration " + (c.owner_email || "") + " trial " + r.trialHours + "h");
  await logLogin(req, r.code, r.username, true, "signup");
  const login = await sessionReply(req, c, u);
  return Object.assign({}, r, { login });                      /* client seedha dashboard mein chala jata hai */
}));

/* ---- Trial reminder / expiry emails (cron/webhooks ke andar + non-Vercel par har ghante) ---- */
async function runTrialMail() {
  const out = { reminded: 0, expired: 0, failed: 0 };
  if (!mailer.configured) return Object.assign(out, { skipped: "mail not configured" });
  const cfg = await getSignupCfg(), now = Date.now();
  const [rows] = await pool.query("SELECT code,name,owner_name,owner_email,trial_end_ms,trial_reminded_ms,trial_expired_mail_ms FROM clinics WHERE source='self' AND plan='trial' AND trial_end_ms IS NOT NULL AND active=1 AND deleted_at IS NULL AND owner_email<>''");
  for (const r of rows) {
    const ends = Number(r.trial_end_ms), left = ends - now;
    const base = { name: r.owner_name || "Doctor", hospital: r.name, endsAt: new Date(ends).toUTCString() };
    try {
      if (left <= 0 && !r.trial_expired_mail_ms) { const m = SIGNUP.TPL.expired(base); await mailer.send({ to: r.owner_email, subject: m.subject, text: m.text, html: m.html }); await pool.query("UPDATE clinics SET trial_expired_mail_ms=? WHERE code=?", [now, r.code]); out.expired++; }
      else if (left > 0 && left <= cfg.remindHoursBefore * 3600000 && !r.trial_reminded_ms) { const m = SIGNUP.TPL.reminder(Object.assign({ hoursLeft: Math.max(1, Math.round(left / 3600000)) }, base)); await mailer.send({ to: r.owner_email, subject: m.subject, text: m.text, html: m.html }); await pool.query("UPDATE clinics SET trial_reminded_ms=? WHERE code=?", [now, r.code]); out.reminded++; }
    } catch (e) { out.failed++; console.error("trial mail failed for " + r.code + ": " + errMsg(e)); }
  }
  return out;
}

/* ---- Owner panel (sirf master) ---- */
app.get("/api/master/signup", masterAuth, async (req, res) => {
  try {
    const cfg = await getSignupCfg(), now = Date.now();
    const [rows] = await pool.query("SELECT id,email,full_name,mobile,status,sends,otp_attempts,ip,created_ms,verified_ms,clinic_code FROM signups ORDER BY created_ms DESC LIMIT 200");
    const [cnt] = await pool.query("SELECT status, COUNT(*) n FROM signups GROUP BY status");
    const [tr] = await pool.query("SELECT COUNT(*) total, SUM(plan='trial' AND trial_end_ms>?) activeTrials, SUM(plan='trial' AND trial_end_ms<=?) expiredTrials, SUM(plan<>'trial') converted, SUM(created_at>=DATE_SUB(NOW(), INTERVAL 1 DAY)) last24h FROM clinics WHERE source='self'", [now, now]);
    const [ipx] = await pool.query("SELECT ip, COUNT(*) n FROM signups WHERE created_ms>=? AND ip<>'' GROUP BY ip HAVING n>=3 ORDER BY n DESC LIMIT 20", [now - 86400000]);
    const by = {}; cnt.forEach(x => by[x.status] = Number(x.n));
    res.json({ cfg, mail: { configured: mailer.configured, provider: mailer.provider, from: mailer.from, reason: mailer.reason || "" },
      stats: { signups: by, selfClinics: Number(tr[0].total || 0), activeTrials: Number(tr[0].activeTrials || 0), expiredTrials: Number(tr[0].expiredTrials || 0), converted: Number(tr[0].converted || 0), last24h: Number(tr[0].last24h || 0) },
      suspicious: ipx.map(x => ({ ip: x.ip, count: Number(x.n) })),
      rows: rows.map(r => ({ id: String(r.id).slice(0, 8), email: r.email, name: r.full_name, mobile: r.mobile, status: r.status, sends: r.sends, ip: r.ip, created: Number(r.created_ms), verified: Number(r.verified_ms) || 0, clinic: r.clinic_code || "" })), serverNow: now });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/master/signup-config", masterAuth, async (req, res) => {
  try {
    const b = req.body || {}, old = await getSignupCfg(), v = SIGNUP.normalizeCfg(Object.assign({}, old, b));
    await pool.query("INSERT INTO platform_config (k,v) VALUES ('signup_cfg',?) ON DUPLICATE KEY UPDATE v=VALUES(v)", [JSON.stringify(v)]);
    const diff = Object.keys(v).filter(k => v[k] !== old[k]).map(k => k + " " + old[k] + "->" + v[k]).join(", ");
    await ownerLog("signup-cfg", "-", diff || "no change");
    res.json(v);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/mail-test", masterAuth, async (req, res) => {
  try {
    const to = String((req.body || {}).to || "").trim();
    if (!SIGNUP.normEmail(to)) return res.status(400).json({ error: "Email sahi nahi hai." });
    const m = SIGNUP.TPL.otp({ name: "Owner", otp: "000000", ttlMin: 10 });
    await mailer.send({ to, subject: "ZainMed test email", text: "Ye ZainMed ki test email hai. Email service theek chal rahi hai.", html: m.html.replace(/Email verification/, "Test email").replace(/<p>Aap ka verification code:.*?<\/p>/, "<p>Ye ZainMed ki test email hai. Email service theek chal rahi hai ✅</p>") });
    await ownerLog("mail-test", to, "provider " + mailer.provider);
    res.json({ ok: true });
  } catch (e) { res.status(e && e.code === "MAIL_NOT_CONFIGURED" ? 503 : 502).json({ error: errMsg(e) }); }
});
app.post("/api/master/clinics/:code/extend-trial", masterAuth, async (req, res) => {
  try {
    const code = cleanCode(req.params.code), hours = Math.floor(Number((req.body || {}).hours));
    if (!(hours >= 1 && hours <= 24 * 90)) return res.status(400).json({ error: "Ghante 1 se 2160 ke darmiyan likhein." });
    const [ex] = await pool.query("SELECT code,plan,trial_end_ms,DATE_FORMAT(expiry,'%Y-%m-%d') AS expiry FROM clinics WHERE code=? AND deleted_at IS NULL", [code]);
    if (!ex.length) return res.status(404).json({ error: "Clinic not found" });
    const c = ex[0], now = Date.now();
    if ((c.plan || "pro") !== "trial") return res.status(400).json({ error: "Ye clinic trial plan par nahi hai. Plan badalne ke liye Edit / Renew istemal karein." });
    const base = Math.max(now, c.trial_end_ms ? Number(c.trial_end_ms) : now), endMs = base + hours * 3600000;
    await pool.query("UPDATE clinics SET trial_end_ms=?,expiry=?,active=1,trial_reminded_ms=NULL,trial_expired_mail_ms=NULL WHERE code=?", [endMs, new Date(endMs).toISOString().slice(0, 10), code]);
    clinicCache.delete(code);
    await ownerLog("trial-extend", code, "+" + hours + "h -> " + new Date(endMs).toISOString());
    res.json({ ok: true, trialEndMs: endMs, serverNow: now });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/clinics/:code/reset-trial-lock", masterAuth, async (req, res) => {
  try {
    const code = cleanCode(req.params.code);
    const [r] = await pool.query("DELETE FROM trial_ledger WHERE clinic=?", [code]);
    await ownerLog("trial-unlock", code, "ledger rows removed: " + (r.affectedRows || 0));
    res.json({ ok: true, removed: r.affectedRows || 0 });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/trial-mail-run", masterAuth, async (req, res) => { try { res.json(await runTrialMail()); } catch (e) { res.status(500).json({ error: errMsg(e) }); } });
/* SIGNUP-END */



/* ============================================================
   TASK 3 (v1.3.0): PUBLIC ONLINE APPOINTMENT BOOKING  (bina login — sirf in 7 routes)
   Poora logic booking.js mein hai. Yahan sirf routes, rate-limit aur MySQL adapter hai.
   Slot double-booking: har doctor+din ke liye transaction mein row-lock (FOR UPDATE) lagta hai.
============================================================ */
const BOOKING = require("./booking");
/* Do not trust a client-supplied X-Forwarded-For header. Configure a trusted proxy explicitly before using req.ip. */
const pubIp = req => clientIp(req);
const bookWriteLim = sharedLim("bkw", { max: 15, windowMs: 10 * 60000, lockMs: 1000 });   /* ek IP: 15 booking/cancel/reschedule har 10 min */
const bookReadLim  = sharedLim("bkr", { max: 150, windowMs: 60000, lockMs: 1000 });       /* ek IP: 150 dekhne wali requests per minute */
const bookFindLim  = sharedLim("bkf", { max: 30, windowMs: 10 * 60000, lockMs: 1000 });   /* status check: ID guess karne walon ke liye sakht */
const BOOK_READ_STORES = new Set(["doctors", "patients", "appointments"]);
const bookDb = {
  async getClinic(code) {
    const c = await getClinic(code); if (!c) return null;
    let readOnly = false;
    try { readOnly = !!PLANS.planStatus(c, await getPlansCfg(), todayStr()).readOnly; } catch (e) { /* plan check fail ho to booking band nahi */ }
    return { name: c.name, address: c.address, phone: c.phone, active: !!c.active, readOnly };
  },
  async getSettings(code) {
    const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='settings' AND id='app'", [code]);
    return rows.length ? parseRow(rows[0]) : null;
  },
  async list(code, store) { if (!BOOK_READ_STORES.has(store)) throw new Error("store not allowed"); return loadStore(code, store); },
  async getRecord(code, store, id) {
    if (!BOOK_READ_STORES.has(store)) throw new Error("store not allowed");
    const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [code, store, id]);
    return rows.length ? parseRow(rows[0]) : null;
  },
  async put(code, store, rec) {
    if (store !== "appointments") throw new Error("store not allowed");
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)", [code, store, rec.id, JSON.stringify(rec)]);
  },
  /* transaction + row-lock: do log ek hi waqt par ek hi slot nahi le sakte */
  async locked(code, key, fn) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("INSERT IGNORE INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [code, "apptlocks", key.slice(0, 64), "{}"]);
      await conn.query("SELECT id FROM records WHERE clinic=? AND store=? AND id=? FOR UPDATE", [code, "apptlocks", key.slice(0, 64)]);
      const tx = {
        async list(store) { if (!BOOK_READ_STORES.has(store)) throw new Error("store not allowed"); const [rows] = await conn.query("SELECT data FROM records WHERE clinic=? AND store=?", [code, store]); return rows.map(parseRow).filter(Boolean); },
        async put(store, rec) { if (store !== "appointments") throw new Error("store not allowed"); await conn.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)", [code, store, rec.id, JSON.stringify(rec)]); }
      };
      const out = await fn(tx);
      await conn.commit();
      return out;
    } catch (e) { try { await conn.rollback(); } catch (x) { /* ignore */ } throw e; }
    finally { conn.release(); }
  }
};
const pubRoute = (lim, fn, fromBody) => async (req, res) => {
  try {
    if (!(await lim.hit(pubIp(req)))) return res.status(429).json({ ok: false, error: "Too many requests. Please wait a few minutes and try again.", code: "RATE" });
    let code = cleanCode(req.params.code); if (code === "default") code = DEFAULT_CLINIC;      /* /book (bina code) = default clinic */
    if (!validCode(code)) return res.status(404).json({ ok: false, error: "Clinic not found.", code: "NOCLINIC" });
    const out = await fn({ db: bookDb, tz: TZ }, code, fromBody ? (req.body || {}) : (req.query || {}));
    res.set("Cache-Control", "no-store"); res.status(out.status).json(out.body);
  } catch (e) { console.error("public booking error:", errMsg(e)); res.status(500).json({ ok: false, error: "Something went wrong. Please try again.", code: "ERR" }); }
};
app.get("/api/public/:code/info", pubRoute(bookReadLim, BOOKING.handlers.info, false));
app.get("/api/public/:code/availability", pubRoute(bookReadLim, BOOKING.handlers.availability, false));
app.get("/api/public/:code/slots", pubRoute(bookReadLim, BOOKING.handlers.slots, false));
app.post("/api/public/:code/status", pubRoute(bookFindLim, BOOKING.handlers.status, true));
app.post("/api/public/:code/book", pubRoute(bookWriteLim, BOOKING.handlers.book, true));
app.post("/api/public/:code/cancel", pubRoute(bookWriteLim, BOOKING.handlers.cancel, true));
app.post("/api/public/:code/reschedule", pubRoute(bookWriteLim, BOOKING.handlers.reschedule, true));

/* ---------- MASTER panel API (sirf Zain Ali ke liye) ---------- */
async function masterAuth(req, res, next) {
  try {
    if (WEAK_MASTER) return res.status(503).json({ error: "Owner panel is disabled: set 'masterKey' in config.json (at least 8 characters, not the default). Run 'npm run security:secrets'." });
    const ik = "m|" + clientIp(req), wait = await masterLimiter.blocked(ik);
    if (wait) return res.status(429).json({ error: "Too many failed attempts. Try again after " + Math.ceil(wait / 60000) + " minute(s)." });
    const u = String(req.get("x-master-user") || "").trim().toLowerCase();
    if (u !== String(MASTER_USER).toLowerCase() || !safeEq(req.get("x-master-key"), MASTER_KEY)) {
      await masterLimiter.fail(ik); await logLogin(req, "_owner", u.slice(0, 60), false, "owner-bad-credentials");
      return res.status(401).json({ error: "Owner name ya password galat hai" });
    }
    await masterLimiter.ok(ik);
    next();
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
}
app.get("/api/master/clinics", masterAuth, async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT code,name,address,phone,admin_user,active,deleted_at,DATE_FORMAT(expiry,'%Y-%m-%d') AS expiry,note,clinic_type,plan,max_branches," +
      "DATE_FORMAT(created_at,'%Y-%m-%d') AS created,trial_end_ms,source,owner_name,owner_email,owner_mobile,email_verified_ms,city,country,facility_type,signup_ip FROM clinics ORDER BY created_at");
    const [cnt] = await pool.query("SELECT clinic, store, COUNT(*) AS n FROM records WHERE store IN ('patients','visits') GROUP BY clinic, store");
    const cfgP = await getPlansCfg(), tdy = todayStr();
    rows.forEach(r => {
      const st = PLANS.planStatus(r, cfgP, tdy);
      r.planName = st.name; r.daysLeft = st.daysLeft; r.expired = st.expired; r.lifetime = st.lifetime; r.msLeft = st.msLeft; r.trialEndMs = st.trialEndMs;
      r.patients = 0; r.visits = 0;
      cnt.forEach(x => { if (x.clinic === r.code) r[x.store] = Number(x.n); });
    });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/clinics", masterAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const code = cleanCode(b.code);
    if (!validCode(code)) return res.status(400).json({ error: "Clinic ID must be English letters/numbers only (2-30), e.g. cityclinic" });
    if (!String(b.name || "").trim()) return res.status(400).json({ error: "Clinic / Medical Store ka naam likhein" });
    const clinicType = ["medicalstore","distributor"].includes(b.type) ? b.type : "clinic";
    { const pp = OPS.passwordProblem(String(b.adminPass || "").trim(), b.adminUser); if (String(b.adminPass || "").trim() && pp) return res.status(400).json({ error: pp }); if (!WEAK_MASTER && String(b.adminPass || "").trim() === String(MASTER_KEY)) return res.status(400).json({ error: "Clinic admin password must be different from the Owner password." }); }
    if (!String(b.adminUser || "").trim() || !String(b.adminPass || "").trim())
      return res.status(400).json({ error: "Enter the admin username and password" });
    const [ex] = await pool.query("SELECT code FROM clinics WHERE code=?", [code]);
    if (ex.length) return res.status(409).json({ error: "This Clinic ID already exists" });
    const cfgN = await getPlansCfg();
    const planKey = cfgN.plans[b.plan] ? b.plan : "trial";               /* naya account default Free Trial (30 din) */
    const expiryN = b.expiry || PLANS.startExpiry(planKey, todayStr(), cfgN);
    await pool.query(
      "INSERT INTO clinics (code,name,address,phone,admin_user,admin_pass,active,expiry,note,clinic_type,plan) VALUES (?,?,?,?,?,?,1,?,?,?,?)",
      [code, String(b.name).trim(), String(b.address || "").trim(), String(b.phone || "").trim(),
       String(b.adminUser).trim(), await SEC.hashPassword(String(b.adminPass).trim()), planKey === "lifetime" ? null : expiryN, String(b.note || "").trim(), clinicType, planKey]);
    clinicCache.delete(code);
    await syncAdmin(await getClinic(code).then(c => ({ code: c.code, admin_user: c.admin_user, admin_pass: c.admin_pass })));
    await ownerLog("create", code, String(b.name).trim() + " (" + clinicType + ", " + planKey + ")");
    res.json({ ok: true, code });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/master/clinics/:code", masterAuth, async (req, res) => {
  try {
    const code = cleanCode(req.params.code);
    const b = req.body || {};
    const [ex] = await pool.query("SELECT * FROM clinics WHERE code=?", [code]);
    if (!ex.length) return res.status(404).json({ error: "Clinic not found" });
    const c = ex[0];
    const [oe0] = await pool.query("SELECT DATE_FORMAT(expiry,'%Y-%m-%d') AS e FROM clinics WHERE code=?", [code]), oldExpiry = oe0[0] && oe0[0].e;
    const name = b.name !== undefined ? String(b.name).trim() || c.name : c.name;
    const address = b.address !== undefined ? String(b.address).trim() : c.address;
    const phone = b.phone !== undefined ? String(b.phone).trim() : c.phone;
    const adminUser = b.adminUser ? String(b.adminUser).trim() : c.admin_user;
    if (b.adminPass) { const pp = OPS.passwordProblem(String(b.adminPass).trim(), adminUser); if (pp) return res.status(400).json({ error: pp }); if (!WEAK_MASTER && String(b.adminPass).trim() === String(MASTER_KEY)) return res.status(400).json({ error: "Clinic admin password must be different from the Owner password." }); }
    const adminPass = b.adminPass ? await SEC.hashPassword(String(b.adminPass).trim()) : c.admin_pass;
    const active = b.active !== undefined ? (b.active ? 1 : 0) : c.active;
    const note = b.note !== undefined ? String(b.note).trim() : c.note;
    const clinicType = ["clinic","medicalstore","distributor"].includes(b.type) ? b.type : (c.clinic_type || "clinic");
    const cfgE = await getPlansCfg();
    const planKey = cfgE.plans[b.plan] ? b.plan : (c.plan || "pro");
    let expiry = b.expiry !== undefined ? (b.expiry || null) : null;
    if (planKey === "lifetime") expiry = null;
    if (b.expiry !== undefined || planKey === "lifetime")
      await pool.query("UPDATE clinics SET name=?,address=?,phone=?,admin_user=?,admin_pass=?,active=?,note=?,expiry=?,clinic_type=?,plan=? WHERE code=?",
        [name, address, phone, adminUser, adminPass, active, note, expiry, clinicType, planKey, code]);
    else
      await pool.query("UPDATE clinics SET name=?,address=?,phone=?,admin_user=?,admin_pass=?,active=?,note=?,clinic_type=?,plan=? WHERE code=?",
        [name, address, phone, adminUser, adminPass, active, note, clinicType, planKey, code]);
    {   /* sirf tab jab Owner ne plan ya expiry sach-much badli: ghanton wali trial ki ghari band, ab expiry date chalegi (sirf naam/phone badalne se kuch nahi hota) */
      if (planKey !== (c.plan || "pro") || (b.expiry !== undefined && (b.expiry || null) !== (oldExpiry || null))) await pool.query("UPDATE clinics SET trial_end_ms=NULL WHERE code=?", [code]);
    }
    if (b.maxBranches !== undefined) {
      const mb = Math.floor(Number(b.maxBranches));
      if (!(mb >= 1 && mb <= 200)) return res.status(400).json({ error: "Branches must be a number from 1 to 200." });
      await pool.query("UPDATE clinics SET max_branches=? WHERE code=?", [mb, code]);
      if (mb !== Number(c.max_branches || 1)) await ownerLog("branches", code, "max branches " + (c.max_branches || 1) + " -> " + mb);
    }
    clinicCache.delete(code);
    await syncAdmin({ code, admin_user: adminUser, admin_pass: adminPass, source: c.source, owner_name: c.owner_name });
    await ownerLog(active !== c.active ? (active ? "activate" : "suspend") : "edit", code, name + (b.plan ? " · plan " + planKey : ""));
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ---- OWNER CONTROL (har hospital): staff dekhna, password reset, sab ko logout, staff band/chalu. Patient data kabhi nahi dikhta. ---- */
const ctlClinic = async (req, res) => {
  const code = cleanCode(req.params.code);
  const [ex] = await pool.query("SELECT * FROM clinics WHERE code=?", [code]);
  if (!ex.length) { res.status(404).json({ error: "Clinic not found" }); return null; }
  return ex[0];
};
function makeTempPassword(username) {
  const U = "ABCDEFGHJKMNPQRSTUVWXYZ", L = "abcdefghijkmnpqrstuvwxyz", D = "23456789", S = "@#$%&*!?";
  const pick1 = set => set[crypto.randomInt(set.length)];
  for (let i = 0; i < 50; i++) {
    const a = [pick1(U), pick1(L), pick1(D), pick1(S)];
    const all = U + L + D;
    while (a.length < 12) a.push(pick1(all));
    for (let k = a.length - 1; k > 0; k--) { const j = crypto.randomInt(k + 1); [a[k], a[j]] = [a[j], a[k]]; }
    const pw = a.join("");
    if (!OPS.passwordProblem(pw, username)) return pw;
  }
  throw new Error("Could not generate a password.");
}
app.get("/api/master/clinics/:code/staff", masterAuth, async (req, res) => {
  try {
    const c = await ctlClinic(req, res); if (!c) return;
    const users = await loadStore(c.code, "users");
    const [ll] = await pool.query("SELECT LOWER(username) u, DATE_FORMAT(MAX(ts),'%Y-%m-%d %H:%i') ts FROM login_log WHERE clinic=? AND ok=1 GROUP BY LOWER(username)", [c.code]);
    const last = {}; ll.forEach(r => { last[r.u] = r.ts; });
    const [hist] = await pool.query("SELECT username, ok, reason, ip, DATE_FORMAT(ts,'%Y-%m-%d %H:%i') ts FROM login_log WHERE clinic=? ORDER BY ts DESC LIMIT 15", [c.code]);
    res.json({
      clinic: { code: c.code, name: c.name, admin_user: c.admin_user, source: c.source || "manual" },
      staff: users.map(u => ({ id: u.id, username: u.username, fullName: u.fullName || "", role: u.role || "", active: u.active !== false && u.status !== "Suspended" && u.status !== "Archived", status: u.status || "", isAdmin: u.id === ADMIN_ID, mfa: !!(u.mfa && u.mfa.enabled), lastLogin: last[String(u.username || "").toLowerCase()] || "" })),
      history: hist
    });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/clinics/:code/reset-password", masterAuth, async (req, res) => {
  try {
    const c = await ctlClinic(req, res); if (!c) return;
    if (c.deleted_at) return res.status(409).json({ error: "Archived account. Restore it first." });
    const pw = makeTempPassword(c.admin_user);
    await pool.query("UPDATE clinics SET admin_pass=? WHERE code=?", [await SEC.hashPassword(pw), c.code]);
    clinicCache.delete(c.code);
    const fresh = await getClinic(c.code);
    await syncAdmin(fresh);   /* password badla => tokenVersion barhta hai, purane sessions band */
    await ownerLog("reset-password", c.code, "Admin password reset by owner");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, username: c.admin_user, tempPassword: pw });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/clinics/:code/force-logout", masterAuth, async (req, res) => {
  try {
    const c = await ctlClinic(req, res); if (!c) return;
    const users = await loadStore(c.code, "users");
    let n = 0;
    for (const u of users) { u.tokenVersion = (Number(u.tokenVersion) || 0) + 1; u.rev = []; u.sessions = []; await saveUserRec(c.code, u); n++; }
    await ownerLog("force-logout", c.code, n + " users logged out by owner");
    res.json({ ok: true, users: n });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/clinics/:code/staff/:id/active", masterAuth, async (req, res) => {
  try {
    const c = await ctlClinic(req, res); if (!c) return;
    if (String(req.params.id) === ADMIN_ID) return res.status(400).json({ error: "Hospital admin ko yahan se band nahi kar sakte. Poore hospital ko Suspend karein." });
    const u = await freshUser(c.code, req.params.id);
    if (!u) return res.status(404).json({ error: "User not found" });
    const on = !!(req.body && req.body.active);
    u.active = on;
    if (on) { if (u.status === "Suspended") u.status = "Active"; } else { u.tokenVersion = (Number(u.tokenVersion) || 0) + 1; u.rev = []; u.sessions = []; }
    await saveUserRec(c.code, u);
    await ownerLog(on ? "staff-enable" : "staff-disable", c.code, String(u.username));
    res.json({ ok: true, active: on });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ---- Plans & Prices (sirf Owner) ---- */
app.get("/api/master/plans", masterAuth, async (req, res) => {
  try { plansCache = null; res.json(await getPlansCfg()); } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/master/plans", masterAuth, async (req, res) => {
  try {
    const cfg = PLANS.normalizePlans(req.body);
    await pool.query("INSERT INTO platform_config (k,v) VALUES ('plans',?) ON DUPLICATE KEY UPDATE v=VALUES(v)", [JSON.stringify(cfg)]);
    plansCache = null;
    await ownerLog("plans", "-", "Plans / prices / payment details updated");
    res.json(cfg);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Renew lagana (Owner ke button se ya payment approve hone par): 1 mahina / 1 saal / Lifetime */
async function applyRenew(code, period, wantPlan) {
  const [ex] = await pool.query("SELECT plan, DATE_FORMAT(expiry,'%Y-%m-%d') AS expiry FROM clinics WHERE code=?", [code]);
  if (!ex.length) throw Object.assign(new Error("Clinic not found"), { status: 404 });
  const cfg = await getPlansCfg();
  const paid = k => cfg.plans[k] && k !== "trial" && k !== "lifetime";
  let plan = ex[0].plan || "pro", expiry;
  if (period === "lifetime") { plan = "lifetime"; expiry = null; }
  else {
    if (paid(wantPlan)) plan = wantPlan; else if (!paid(plan)) plan = "basic";
    expiry = PLANS.renewExpiry(ex[0].expiry, todayStr(), period, cfg);
  }
  await pool.query("UPDATE clinics SET plan=?, expiry=?, active=1 WHERE code=?", [plan, expiry, code]);
  clinicCache.delete(code);
  await ownerLog("renew", code, plan + " → " + (expiry || "lifetime") + " (" + period + ")");
  return { plan, expiry };
}
app.post("/api/master/clinics/:code/renew", masterAuth, async (req, res) => {
  try {
    const period = String((req.body || {}).period || "");
    if (!["month", "year", "lifetime"].includes(period)) return res.status(400).json({ error: "period: month, year ya lifetime" });
    res.json(Object.assign({ ok: true }, await applyRenew(cleanCode(req.params.code), period, (req.body || {}).plan)));
  } catch (e) { res.status(e.status || 500).json({ error: errMsg(e) }); }
});
/* ---- Payment requests: clinic paise bhej kar transaction ID jama karwata hai, Owner approve karta hai ---- */
app.get("/api/master/payreqs", masterAuth, async (req, res) => {
  try {
    const st = req.query.status === "all" ? null : "pending";
    const [rows] = await pool.query("SELECT p.id,p.clinic,c.name AS clinic_name,p.plan,p.period,p.amount,p.trx,p.sender,p.shot,p.status,p.note,p.created FROM pay_requests p LEFT JOIN clinics c ON c.code=p.clinic" + (st ? " WHERE p.status='pending'" : "") + " ORDER BY p.created DESC LIMIT 100");
    res.json(rows);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/payreqs/:id/:act", masterAuth, async (req, res) => {
  try {
    const act = req.params.act;
    if (!["approve", "reject"].includes(act)) return res.status(400).json({ error: "approve ya reject" });
    const [r] = await pool.query("SELECT * FROM pay_requests WHERE id=?", [req.params.id]);
    if (!r.length) return res.status(404).json({ error: "Request not found" });
    if (r[0].status !== "pending") return res.status(409).json({ error: "This request has already been " + r[0].status });
    let out = {};
    if (act === "approve") out = await applyRenew(r[0].clinic, r[0].period, r[0].plan);
    await pool.query("UPDATE pay_requests SET status=?, note=?, decided=NOW() WHERE id=?", [act === "approve" ? "approved" : "rejected", String((req.body || {}).note || "").slice(0, 200), r[0].id]);
    await ownerLog(act, r[0].clinic, "Payment Rs " + r[0].amount + " · Trx " + r[0].trx);
    res.json(Object.assign({ ok: true }, out));
  } catch (e) { res.status(e.status || 500).json({ error: errMsg(e) }); }
});

/* ===== v1.9 OWNER PANEL: dashboard, payments history, activity log, messages, prefs, backup ===== */
async function ownerLog(action, target, detail) {
  const cx = reqCtx.getStore() || {};
  const vals = [String(MASTER_USER).slice(0, 40), String(action).slice(0, 30), String(target || "").slice(0, 60), String(detail || "").slice(0, 300)];
  try { await pool.query("INSERT INTO owner_log (actor,action,target,detail,ip,ua) VALUES (?,?,?,?,?,?)", vals.concat([String(cx.ip || "").slice(0, 64), String(cx.ua || "").slice(0, 160)])); }
  catch (e) { try { await pool.query("INSERT INTO owner_log (actor,action,target,detail) VALUES (?,?,?,?)", vals); } catch (x) { /* log fail hone se kaam nahi rukta */ } }
}

/* ============================================================
   PHASE 1 — login history, migrations, backups (verify / encrypt / restore / schedule)
============================================================ */
async function logLogin(req, clinic, username, ok, reason) {
  try {
    if (!pool) return;
    await pool.query("INSERT INTO login_log (clinic,username,ip,ua,ok,reason) VALUES (?,?,?,?,?,?)",
      [String(clinic || "").slice(0, 40), String(username || "").slice(0, 60), clientIp(req), String(req.get("user-agent") || "").slice(0, 200), ok ? 1 : 0, String(reason || "").slice(0, 30)]);
    if (Math.random() < 0.02) await pool.query("DELETE FROM login_log WHERE ts < (NOW() - INTERVAL 180 DAY)");
  } catch (e) { /* log fail hone se login nahi rukta */ }
}
const BACKUP_KEY = String(pick("BACKUP_KEY", "backupKey", "")), BK = BACKUP_KEY.length >= 12 ? BACKUP_KEY : "";
const CRON_SECRET = String(pick("CRON_SECRET", "cronSecret", ""));
const MIGRATIONS = [
  { version: 1, name: "baseline (tables created by initDB)", down: "-", up: async () => {} },
  { version: 2, name: "rate_limits (shared brute-force counters)", down: "DROP TABLE rate_limits",
    up: p => p.query("CREATE TABLE IF NOT EXISTS rate_limits (k VARCHAR(160) NOT NULL PRIMARY KEY, n INT NOT NULL DEFAULT 0, reset_at BIGINT NOT NULL, lock_until BIGINT NOT NULL DEFAULT 0, KEY idx_reset (reset_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4") },
  { version: 3, name: "login_log (login history)", down: "DROP TABLE login_log",
    up: p => p.query("CREATE TABLE IF NOT EXISTS login_log (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, clinic VARCHAR(40) NOT NULL DEFAULT '', username VARCHAR(60) NOT NULL DEFAULT '', ip VARCHAR(64) NOT NULL DEFAULT '', ua VARCHAR(200) NOT NULL DEFAULT '', ok TINYINT NOT NULL DEFAULT 0, reason VARCHAR(30) NOT NULL DEFAULT '', KEY idx_ts (ts), KEY idx_ip (ip,ts), KEY idx_clinic (clinic,ts)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4") },
  { version: 4, name: "backups (history + stored backups)", down: "DROP TABLE backups",
    up: p => p.query("CREATE TABLE IF NOT EXISTS backups (id VARCHAR(40) NOT NULL PRIMARY KEY, created TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, kind VARCHAR(20) NOT NULL, scope VARCHAR(40) NOT NULL DEFAULT '*', size BIGINT NOT NULL DEFAULT 0, sha256 CHAR(64) NOT NULL DEFAULT '', enc TINYINT NOT NULL DEFAULT 0, status VARCHAR(10) NOT NULL DEFAULT 'ok', note VARCHAR(250) NOT NULL DEFAULT '', data LONGBLOB NULL, KEY idx_created (created)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4") },
  { version: 5, name: "owner_log: ip + device columns", down: "ALTER TABLE owner_log DROP COLUMN ip, DROP COLUMN ua",
    up: async p => {
      const [c] = await p.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='owner_log' AND COLUMN_NAME='ip'", [DB.database]);
      if (!c.length) await p.query("ALTER TABLE owner_log ADD COLUMN ip VARCHAR(64) NOT NULL DEFAULT '', ADD COLUMN ua VARCHAR(160) NOT NULL DEFAULT ''");
    } },
  { version: 6, name: "webhooks + webhook_log", down: "DROP TABLE webhook_log, webhooks",
    up: async p => {
      await p.query("CREATE TABLE IF NOT EXISTS webhooks (id VARCHAR(40) NOT NULL PRIMARY KEY, clinic VARCHAR(40) NOT NULL, url VARCHAR(500) NOT NULL, secret VARCHAR(80) NOT NULL, events TEXT NOT NULL, active TINYINT(1) NOT NULL DEFAULT 1, created TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_clinic (clinic)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
      await p.query("CREATE TABLE IF NOT EXISTS webhook_log (id VARCHAR(90) NOT NULL PRIMARY KEY, ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, clinic VARCHAR(40) NOT NULL, hook_id VARCHAR(40) NOT NULL, event VARCHAR(40) NOT NULL, status VARCHAR(10) NOT NULL, http INT NOT NULL DEFAULT 0, ms INT NOT NULL DEFAULT 0, error VARCHAR(200) NOT NULL DEFAULT '', attempts INT NOT NULL DEFAULT 1, payload MEDIUMTEXT NOT NULL, KEY idx_clinic_ts (clinic, ts), KEY idx_status (status, ts)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    } },
  { version: 7, name: "clinics.max_branches (kitni branches ki ijazat)", down: "ALTER TABLE clinics DROP COLUMN max_branches",
    up: async p => {
      const [c] = await p.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='clinics' AND COLUMN_NAME='max_branches'", [DB.database]);
      if (!c.length) await p.query("ALTER TABLE clinics ADD COLUMN max_branches INT NOT NULL DEFAULT 1");
    } },
  { version: 8, name: "self-signup: signups + trial_ledger tables, clinics owner/trial columns", down: "DROP TABLE signups, trial_ledger; ALTER TABLE clinics DROP COLUMN trial_end_ms,... (purane clinics par koi asar nahi)",
    up: async p => {
      await p.query("CREATE TABLE IF NOT EXISTS signups (id CHAR(64) NOT NULL PRIMARY KEY, email VARCHAR(120) NOT NULL, email_key VARCHAR(120) NOT NULL, full_name VARCHAR(80) NOT NULL, mobile VARCHAR(20) NOT NULL, pass_hash VARCHAR(255) NOT NULL DEFAULT '', status VARCHAR(12) NOT NULL DEFAULT 'pending', otp_hash CHAR(64) NOT NULL DEFAULT '', otp_expires_ms BIGINT NOT NULL DEFAULT 0, otp_attempts INT NOT NULL DEFAULT 0, sends INT NOT NULL DEFAULT 0, last_sent_ms BIGINT NOT NULL DEFAULT 0, ip VARCHAR(64) NOT NULL DEFAULT '', ua VARCHAR(160) NOT NULL DEFAULT '', created_ms BIGINT NOT NULL DEFAULT 0, verified_ms BIGINT NOT NULL DEFAULT 0, terms_ms BIGINT NOT NULL DEFAULT 0, clinic_code VARCHAR(40) NOT NULL DEFAULT '', KEY idx_sg_ip (ip, created_ms), KEY idx_sg_email (email_key), KEY idx_sg_created (created_ms))");
      await p.query("CREATE TABLE IF NOT EXISTS trial_ledger (k VARCHAR(190) NOT NULL PRIMARY KEY, clinic VARCHAR(40) NOT NULL DEFAULT '', created_ms BIGINT NOT NULL DEFAULT 0, KEY idx_tl_clinic (clinic))");
      const want = { trial_end_ms: "BIGINT NULL", trial_started_ms: "BIGINT NULL", owner_name: "VARCHAR(80) NOT NULL DEFAULT ''", owner_email: "VARCHAR(120) NOT NULL DEFAULT ''", owner_email_key: "VARCHAR(120) NOT NULL DEFAULT ''", owner_mobile: "VARCHAR(20) NOT NULL DEFAULT ''", email_verified_ms: "BIGINT NULL", source: "VARCHAR(12) NOT NULL DEFAULT 'manual'", facility_type: "VARCHAR(30) NOT NULL DEFAULT ''", city: "VARCHAR(60) NOT NULL DEFAULT ''", country: "VARCHAR(60) NOT NULL DEFAULT ''", signup_ip: "VARCHAR(64) NOT NULL DEFAULT ''", trial_reminded_ms: "BIGINT NULL", trial_expired_mail_ms: "BIGINT NULL" };
      const [have] = await p.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='clinics'", [DB.database]);
      const names = new Set(have.map(x => x.COLUMN_NAME));
      for (const k of Object.keys(want)) if (!names.has(k)) await p.query("ALTER TABLE clinics ADD COLUMN " + k + " " + want[k]);
      try { await p.query("ALTER TABLE clinics ADD KEY idx_clinics_emailkey (owner_email_key)"); } catch (e) { /* pehle se hai */ }
    } }
];
const BACKUP_FULL_TABLES = ["clinics", "records", "counters", "platform_config", "pay_requests", "ai_usage", "owner_log", "notices", "notice_reads", "webhooks", "signups", "trial_ledger"];   /* webhooks mein secrets hain: BACKUP_KEY zaroor lagayein */
async function snapshotTables(code) {
  let conn, inTx = false;
  try {
    conn = await pool.getConnection();
    await conn.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT"); inTx = true;
    const t = {};
    if (code) {
      [t.clinics] = await conn.query("SELECT code,name,address,phone,admin_user,active,expiry,note,clinic_type,plan FROM clinics WHERE code=?", [code]);
      [t.records] = await conn.query("SELECT clinic,store,id,data FROM records WHERE clinic=?", [code]);
      [t.counters] = await conn.query("SELECT ckey,cval FROM counters WHERE ckey LIKE ?" + (code === DEFAULT_CLINIC ? " OR ckey NOT LIKE '%:%'" : ""), [code + ":%"]);
      [t.pay_requests] = await conn.query("SELECT * FROM pay_requests WHERE clinic=?", [code]);
      try { [t.webhooks] = await conn.query("SELECT id,clinic,url,secret,events,active FROM webhooks WHERE clinic=?", [code]); } catch (e) { t.webhooks = []; }
    } else {
      for (const name of BACKUP_FULL_TABLES) { const [rows] = await conn.query("SELECT * FROM `" + name + "`"); t[name] = rows; }
    }
    await conn.commit(); inTx = false;
    return t;
  } catch (e) { if (conn && inTx) { try { await conn.rollback(); } catch (x) { /* ignore */ } } throw e; }
  finally { if (conn) conn.release(); }
}
async function backupRetention() {
  try {
    const [list] = await pool.query("SELECT id,kind,status,created FROM backups");
    const del = OPS.retentionDeletes(list.map(b => ({ id: b.id, kind: b.kind, status: b.status, created: new Date(b.created).toISOString() })));
    if (del.length) await pool.query("DELETE FROM backups WHERE id IN (?)", [del]);
  } catch (e) { console.error("backup retention:", errMsg(e)); }
}
async function createBackup(kind, code) {
  const id = "bk_" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
  try {
    const tables = await snapshotTables(code || null);
    const obj = code ? OPS.makeClinicBackup(code, tables) : OPS.makeFullBackup(tables);
    const pk = OPS.packBackup(obj, BK);
    const chk = OPS.verifyBackupObject(OPS.unpackBackup(pk.buf, BK), {});          /* bana kar foran dobara khol kar jaanch */
    if (!chk.ok) throw new Error("Verification failed: " + chk.errors.join("; "));
    await pool.query("INSERT INTO backups (id,kind,scope,size,sha256,enc,status,note,data) VALUES (?,?,?,?,?,?,?,?,?)",
      [id, kind, code || "*", pk.size, pk.sha256, pk.enc ? 1 : 0, "ok", "records: " + (tables.records || []).length, pk.buf]);
    await backupRetention();
    return { id, kind, scope: code || "*", size: pk.size, records: (tables.records || []).length, encrypted: pk.enc };
  } catch (e) {
    try { await pool.query("INSERT INTO backups (id,kind,scope,size,sha256,enc,status,note,data) VALUES (?,?,?,?,?,?,?,?,NULL)", [id, kind, code || "*", 0, "", 0, "failed", String(errMsg(e)).slice(0, 240)]); } catch (x) { /* ignore */ }
    await ownerLog("backup-failed", code || "*", errMsg(e));
    throw e;
  }
}
async function runScheduledBackups() {
  const out = [];
  const none = async (kind, hours) => { const [r] = await pool.query("SELECT 1 FROM backups WHERE kind=? AND status='ok' AND created > (NOW() - INTERVAL ? HOUR) LIMIT 1", [kind, hours]); return !r.length; };
  if (await none("daily", 20)) out.push(await createBackup("daily", null));
  if (await none("weekly", 6 * 24)) out.push(await createBackup("weekly", null));
  if (await none("monthly", 27 * 24)) out.push(await createBackup("monthly", null));
  return out;
}
async function loadBackup(id) {
  const [r] = await pool.query("SELECT id,kind,scope,status,enc,data FROM backups WHERE id=?", [String(id)]);
  if (!r.length) throw Object.assign(new Error("Backup not found"), { status: 404 });
  if (r[0].status !== "ok" || !r[0].data) throw Object.assign(new Error("This backup failed earlier and has no data"), { status: 400 });
  return r[0];
}
app.get("/api/master/login-log", masterAuth, async (req, res) => {
  try {
    const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 100));
    const [rows] = await pool.query("SELECT id,DATE_FORMAT(ts,'%Y-%m-%d %H:%i:%s') AS ts,clinic,username,ip,ua,ok,reason FROM login_log ORDER BY id DESC LIMIT ?", [limit]);
    const [sus] = await pool.query("SELECT ip,COUNT(*) AS n,COUNT(DISTINCT CONCAT(clinic,'|',username)) AS accts,DATE_FORMAT(MAX(ts),'%Y-%m-%d %H:%i') AS last FROM login_log WHERE ok=0 AND ts > (NOW() - INTERVAL 24 HOUR) GROUP BY ip HAVING COUNT(*) >= 5 ORDER BY n DESC LIMIT 20");
    res.json({ rows, suspicious: sus });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/master/backups", masterAuth, async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id,DATE_FORMAT(created,'%Y-%m-%d %H:%i') AS created,kind,scope,size,sha256,enc,status,note FROM backups ORDER BY created DESC, id DESC LIMIT 100");
    res.json({ rows, encrypted: !!BK, scheduled: IS_VERCEL ? !!CRON_SECRET : String(pick("AUTO_BACKUP", "autoBackup", "on")) !== "off" });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/backups", masterAuth, async (req, res) => {
  try {
    const code = req.body && req.body.clinic ? cleanCode(req.body.clinic) : null;
    if (code) { if (!validCode(code)) return res.status(400).json({ error: "Invalid Clinic ID." }); const [ex] = await pool.query("SELECT 1 FROM clinics WHERE code=?", [code]); if (!ex.length) return res.status(404).json({ error: "Clinic not found" }); }
    const r = await createBackup("manual", code);
    await ownerLog("backup", code || "*", "Manual backup " + r.id + " (" + r.records + " records)");
    res.json(r);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/master/backups/:id/download", masterAuth, async (req, res) => {
  try {
    const b = await loadBackup(req.params.id);
    await ownerLog("backup-download", b.scope, b.id);
    res.set("Cache-Control", "no-store"); res.set("Content-Type", "application/octet-stream");
    res.set("Content-Disposition", 'attachment; filename="zainmed-' + String(b.scope).replace(/[^a-z0-9_-]/gi, "all") + "-" + String(b.id) + (b.enc ? ".zmbak" : ".json.gz") + '"');
    res.end(b.data);
  } catch (e) { res.status(e.status || 500).json({ error: errMsg(e) }); }
});
app.post("/api/master/backups/:id/verify", masterAuth, async (req, res) => {
  try {
    const b = await loadBackup(req.params.id);
    const v = OPS.verifyBackupObject(OPS.unpackBackup(b.data, BK), { stores: STORES });
    res.json(v);
  } catch (e) { res.status(e.status || 500).json({ ok: false, errors: [errMsg(e)], warnings: [], summary: {} }); }
});
/* Restore: sirf ek clinic (records + counters). Pehle verify, phir us clinic ka "pre-restore" backup, phir transaction. */
app.post("/api/master/backups/:id/restore", masterAuth, async (req, res) => {
  try {
    const code = cleanCode((req.body || {}).clinic);
    if (!validCode(code)) return res.status(400).json({ error: "Choose the clinic to restore." });
    if (cleanCode((req.body || {}).confirm) !== code) return res.status(400).json({ error: "To confirm the restore, type the Clinic ID exactly." });
    const [ex] = await pool.query("SELECT 1 FROM clinics WHERE code=?", [code]);
    if (!ex.length) return res.status(404).json({ error: "Clinic not found. Restore works only for an existing account." });
    const b = await loadBackup(req.params.id);
    const obj = OPS.unpackBackup(b.data, BK);
    const v0 = OPS.verifyBackupObject(obj, { stores: STORES });
    if (!v0.ok) return res.status(400).json({ error: "Backup rejected: " + v0.errors.join("; ") });
    const sub = obj.format === OPS.FORMAT_CLINIC ? obj
      : OPS.makeClinicBackup(code, { records: obj.tables.records.filter(r => r.clinic === code), counters: obj.tables.counters || [] });
    const pre = await createBackup("pre-restore", code);            /* live data ka bachao: restore fail ho to wapas mil sakta hai */
    const r = await OPS.restoreClinic(pool, sub, code, { stores: STORES, defaultClinic: DEFAULT_CLINIC });
    clinicCache.delete(code); dropUserCache(code);
    await ownerLog("restore", code, "Restored from " + b.id + " (" + r.restoredRecords + " records); safety copy " + pre.id);
    res.json(Object.assign({ ok: true, safetyBackup: pre.id }, r));
  } catch (e) { await ownerLog("restore-failed", String((req.body || {}).clinic || ""), errMsg(e)); res.status(e.status || 500).json({ error: errMsg(e) }); }
});
/* Automatic daily / weekly / monthly backup: Vercel Cron (CRON_SECRET zaroori) ya server khud har ghante check karta hai */

/* ===== Outbound webhooks: events -> signed POST to the clinic's own URLs (retry + log). Vercel mein background worker nahi hota, isliye
   pehli koshish request ke andar (max ~3 sec), phir fail hone par daily cron / "Retry" button. ===== */
const whCache = new Map();
async function whHooks(clinic) {
  const c = whCache.get(clinic); if (c && Date.now() - c.t < 30000) return c.hooks;
  const [rows] = await pool.query("SELECT id,url,secret,events FROM webhooks WHERE clinic=? AND active=1", [clinic]);
  whCache.set(clinic, { t: Date.now(), hooks: rows }); return rows;
}
async function whRecord(h, evt, r, attempt, logId) {
  const status = r.ok ? "ok" : (attempt >= WH.MAX_ATTEMPTS ? "dead" : "failed");
  try {
    if (logId) await pool.query("UPDATE webhook_log SET status=?, http=?, ms=?, error=?, attempts=? WHERE id=?", [status, r.status, r.ms, String(r.error || "").slice(0, 200), attempt, logId]);
    else await pool.query("INSERT INTO webhook_log (id,clinic,hook_id,event,status,http,ms,error,attempts,payload) VALUES (?,?,?,?,?,?,?,?,?,?)", [evt.id + "_" + h.id, evt.clinic, h.id, evt.type, status, r.status, r.ms, String(r.error || "").slice(0, 200), attempt, JSON.stringify(evt)]);
  } catch (e) { console.error("webhook log:", errMsg(e)); }
}
async function whSend(h, evt, attempt, logId) { const r = await WH.deliver(h, evt); await whRecord(h, evt, r, attempt, logId); return r; }
const WH_STORES = new Set(["visits", "payments", "leads", "labreports", "hms"]);
async function whDispatch(clinic, store, rec, old) {
  try {
    const evs = WH.eventsFor(store, rec, old); if (!evs.length) return;
    const hooks = await whHooks(clinic); if (!hooks.length) return;
    const jobs = [];
    for (const e of evs) for (const h of hooks) {
      let subs = []; try { subs = JSON.parse(h.events || "[]"); } catch (_) {}
      if (subs.indexOf(e.type) >= 0) jobs.push(whSend(h, WH.mkEvent(clinic, e.type, e.data), 1));
    }
    if (jobs.length) await Promise.race([Promise.all(jobs), new Promise(r => setTimeout(r, 3500))]);
  } catch (e) { console.error("webhook dispatch:", errMsg(e)); }
}
async function whRetryDue(clinic) {
  const [rows] = await pool.query("SELECT l.id,l.attempts,l.payload,l.hook_id,h.url,h.secret,h.active FROM webhook_log l JOIN webhooks h ON h.id=l.hook_id WHERE l.status='failed' AND l.attempts<? AND l.ts>DATE_SUB(NOW(), INTERVAL 3 DAY)" + (clinic ? " AND l.clinic=?" : "") + " ORDER BY l.ts LIMIT 50", clinic ? [WH.MAX_ATTEMPTS, clinic] : [WH.MAX_ATTEMPTS]);
  let done = 0;
  for (const r of rows) { if (!r.active) continue; let evt; try { evt = JSON.parse(r.payload); } catch (_) { continue; } await whSend({ id: r.hook_id, url: r.url, secret: r.secret }, evt, r.attempts + 1, r.id); done++; }
  return done;
}
app.get("/api/cron/webhooks", async (req, res) => {
  try {
    if (!CRON_SECRET) return res.status(503).json({ error: "CRON_SECRET is not configured" });
    if (!safeEq(String(req.get("authorization") || ""), "Bearer " + CRON_SECRET)) return res.status(401).json({ error: "Unauthorized" });
    res.json({ ok: true, retried: await whRetryDue(null), trialMail: await runTrialMail().catch(e => ({ error: errMsg(e) })) });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/cron/backup", async (req, res) => {
  try {
    if (!CRON_SECRET) return res.status(503).json({ error: "CRON_SECRET is not configured" });
    if (!safeEq(String(req.get("authorization") || ""), "Bearer " + CRON_SECRET)) return res.status(401).json({ error: "Unauthorized" });
    res.json({ ok: true, made: await runScheduledBackups() });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

function noticeMatch(c, t) {
  t = String(t || "all");
  if (t === "all") return true;
  if (t.indexOf("type:") === 0) return (c.clinic_type || "clinic") === t.slice(5);
  if (t.indexOf("codes:") === 0) return t.slice(6).split(",").indexOf(c.code) >= 0;
  return false;
}
app.get("/api/master/dashboard", masterAuth, async (req, res) => {
  try {
    const cfg = await getPlansCfg(), tdy = todayStr();
    const [rows] = await pool.query("SELECT code,name,phone,clinic_type,plan,active,deleted_at,trial_end_ms,DATE_FORMAT(expiry,'%Y-%m-%d') AS expiry FROM clinics");
    const out = { total: rows.length, active: 0, suspended: 0, archived: 0, expired: 0, trial: 0, expiring: [], byType: { clinic: 0, medicalstore: 0, distributor: 0 }, byPlan: {} };
    rows.forEach(r => {
      const st = PLANS.planStatus(r, cfg, tdy), ty = r.clinic_type || "clinic";
      out.byType[ty] = (out.byType[ty] || 0) + 1; out.byPlan[r.plan || "pro"] = (out.byPlan[r.plan || "pro"] || 0) + 1;
      if (r.deleted_at) { out.archived++; return; }
      if (!r.active) { out.suspended++; return; }
      if (st.readOnly || st.expired) { out.expired++; return; }
      out.active++;
      if (r.plan === "trial") out.trial++;
      if (!st.lifetime && st.daysLeft !== null && st.daysLeft <= 7) out.expiring.push({ code: r.code, name: r.name, phone: r.phone, plan: r.plan, expiry: r.expiry, daysLeft: st.daysLeft });
    });
    out.expiring.sort((a, b) => a.daysLeft - b.daysLeft);
    const [rev] = await pool.query("SELECT DATE_FORMAT(COALESCE(decided,created),'%Y-%m') AS ym, SUM(amount) AS amount, COUNT(*) AS n FROM pay_requests WHERE status='approved' GROUP BY ym ORDER BY ym DESC LIMIT 12");
    out.revenue = rev.map(r => ({ ym: r.ym, amount: Number(r.amount), n: Number(r.n) }));
    const cur = tdy.slice(0, 7), thisM = out.revenue.find(r => r.ym === cur);
    out.thisMonth = thisM ? thisM.amount : 0;
    const [[pn]] = await pool.query("SELECT COUNT(*) AS n FROM pay_requests WHERE status='pending'");
    out.pending = Number(pn.n);
    res.json(out);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/master/payments", masterAuth, async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT p.id,p.clinic,c.name AS clinic_name,p.plan,p.period,p.amount,p.trx,p.sender,p.status,p.note,DATE_FORMAT(p.created,'%Y-%m-%d %H:%i') AS created,DATE_FORMAT(p.decided,'%Y-%m-%d %H:%i') AS decided FROM pay_requests p LEFT JOIN clinics c ON c.code=p.clinic WHERE p.status<>'pending' ORDER BY p.created DESC LIMIT 300");
    res.json(rows);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/master/log", masterAuth, async (req, res) => {
  try {
    const act = String(req.query.action || "").replace(/[^a-z_-]/g, "");
    const [rows] = await pool.query("SELECT id,DATE_FORMAT(ts,'%Y-%m-%d %H:%i') AS ts,actor,action,target,detail,ip FROM owner_log" + (act ? " WHERE action=?" : "") + " ORDER BY id DESC LIMIT 300", act ? [act] : []);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/master/prefs", masterAuth, async (req, res) => {
  try { const [r] = await pool.query("SELECT v FROM platform_config WHERE k='owner_prefs'"); let v = {}; try { v = JSON.parse(r[0].v) || {}; } catch (x) { /* khali */ } res.json(v); }
  catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/master/prefs", masterAuth, async (req, res) => {
  try {
    const v = { waTemplate: String((req.body || {}).waTemplate || "").slice(0, 600) };
    await pool.query("INSERT INTO platform_config (k,v) VALUES ('owner_prefs',?) ON DUPLICATE KEY UPDATE v=VALUES(v)", [JSON.stringify(v)]);
    await ownerLog("prefs", "-", "WhatsApp reminder template updated");
    res.json(v);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/master/backup", masterAuth, async (req, res) => {
  try {
    const [clinics] = await pool.query("SELECT * FROM clinics");
    const [cfg] = await pool.query("SELECT k,v FROM platform_config");
    const [pay] = await pool.query("SELECT id,clinic,plan,period,amount,trx,sender,status,note,created,decided FROM pay_requests");
    const [nt] = await pool.query("SELECT * FROM notices");
    await ownerLog("backup", "-", "Accounts backup downloaded");
    res.set("Content-Disposition", 'attachment; filename="zainmed-accounts-backup-' + todayStr() + '.json"');
    res.json({ exported: new Date().toISOString(), note: "Accounts + settings only (patient data is not included - use mysqldump for the full database). Contains password hashes: keep private.", clinics, platform_config: cfg, pay_requests: pay, notices: nt });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Full owner-only backup: includes clinic medical/financial records and all platform tables. */
app.get("/api/master/backup/full", masterAuth, async (req, res) => {
  const tables = ["clinics", "records", "counters", "platform_config", "pay_requests", "ai_usage", "owner_log", "notices", "notice_reads"];
  let conn, inTx = false;
  try {
    conn = await pool.getConnection();
    await conn.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");
    inTx = true;
    const data = {};
    for (const table of tables) {
      const [rows] = await conn.query("SELECT * FROM `" + table + "`");
      data[table] = rows;
    }
    await conn.commit(); inTx = false;
    await ownerLog("full-backup", "-", "Complete database backup exported");
    res.set("Cache-Control", "no-store");
    res.set("Content-Disposition", 'attachment; filename="zainmed-full-backup-' + todayStr() + '.json"');
    res.json({ format: "zainmed-full-backup", schemaVersion: 1, exportedAt: new Date().toISOString(), timezone: TZ, tables: data });
  } catch (e) {
    if (conn && inTx) { try { await conn.rollback(); } catch (x) {} }
    res.status(500).json({ error: errMsg(e) });
  } finally { if (conn) conn.release(); }
});
/* ---- Messages: owner likhta hai, clinic ke admin ko software mein dikhta hai ---- */
app.get("/api/master/notices", masterAuth, async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id,title,body,level,target,active,DATE_FORMAT(expires,'%Y-%m-%d') AS expires,DATE_FORMAT(created,'%Y-%m-%d %H:%i') AS created FROM notices ORDER BY created DESC LIMIT 100");
    const [cl] = await pool.query("SELECT code,name,clinic_type FROM clinics");
    const [rd] = await pool.query("SELECT notice_id,clinic FROM notice_reads");
    rows.forEach(n => {
      const rec = cl.filter(c => noticeMatch(c, n.target));
      const seen = new Set(rd.filter(r => r.notice_id === n.id).map(r => r.clinic));
      n.total = rec.length; n.seen = rec.filter(c => seen.has(c.code)).length;
      n.notSeen = rec.filter(c => !seen.has(c.code)).map(c => c.name);
    });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/notices", masterAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const title = String(b.title || "").trim().slice(0, 120), body = String(b.body || "").trim().slice(0, 3000);
    if (!title || !body) return res.status(400).json({ error: "Title aur message dono likhein" });
    const level = ["info", "update", "warning"].includes(b.level) ? b.level : "info";
    let target = String(b.target || "all");
    if (target !== "all") {
      if (/^type:(clinic|medicalstore|distributor)$/.test(target)) { /* theek */ }
      else if (target.indexOf("codes:") === 0) {
        const codes = target.slice(6).split(",").map(cleanCode).filter(Boolean);
        if (!codes.length) return res.status(400).json({ error: "Kam az kam ek account chunein" });
        target = "codes:" + codes.join(",");
      } else return res.status(400).json({ error: "Bhejne ki jagah galat hai" });
    }
    const expires = /^\d{4}-\d{2}-\d{2}$/.test(String(b.expires || "")) ? b.expires : null;
    const id = "nt_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await pool.query("INSERT INTO notices (id,title,body,level,target,expires) VALUES (?,?,?,?,?,?)", [id, title, body, level, target, expires]);
    await ownerLog("message", id, title + " → " + target);
    res.json({ ok: true, id });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/master/notices/:id", masterAuth, async (req, res) => {
  try {
    await pool.query("UPDATE notices SET active=? WHERE id=?", [(req.body || {}).active ? 1 : 0, String(req.params.id)]);
    await ownerLog("message", req.params.id, (req.body || {}).active ? "Message shown again" : "Message hidden");
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.delete("/api/master/notices/:id", masterAuth, async (req, res) => {
  try {
    await pool.query("DELETE FROM notices WHERE id=?", [String(req.params.id)]);
    await pool.query("DELETE FROM notice_reads WHERE notice_id=?", [String(req.params.id)]);
    await ownerLog("message", req.params.id, "Message deleted");
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* Clinic archive: login band hota hai lekin medical/financial data preserve rehta hai. */
app.delete("/api/master/clinics/:code", masterAuth, async (req, res) => {
  try {
    const code = cleanCode(req.params.code);
    const b = req.body || {};
    if (!validCode(code)) return res.status(400).json({ error: "Invalid Clinic ID." });
    const [ex] = await pool.query("SELECT code,deleted_at FROM clinics WHERE code=?", [code]);
    if (!ex.length) return res.status(404).json({ error: "Clinic not found" });
    if (cleanCode(b.confirm) !== code) return res.status(400).json({ error: "To confirm archiving, type the Clinic ID exactly." });
    if (ex[0].deleted_at) return res.json({ ok: true, archived: true, alreadyArchived: true });
    await pool.query("UPDATE clinics SET active=0, deleted_at=NOW() WHERE code=?", [code]);
    clinicCache.delete(code);
    await ownerLog("archive", code, "Clinic archived; patient, medical, billing and inventory records preserved");
    res.json({ ok: true, archived: true, dataPreserved: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/master/clinics/:code/restore", masterAuth, async (req, res) => {
  try {
    const code = cleanCode(req.params.code);
    const b = req.body || {};
    if (!validCode(code)) return res.status(400).json({ error: "Invalid Clinic ID." });
    if (cleanCode(b.confirm) !== code) return res.status(400).json({ error: "To confirm restoration, type the Clinic ID exactly." });
    const [r] = await pool.query("UPDATE clinics SET active=1, deleted_at=NULL WHERE code=? AND deleted_at IS NOT NULL", [code]);
    if (!r.affectedRows) {
      const [ex] = await pool.query("SELECT code FROM clinics WHERE code=?", [code]);
      if (!ex.length) return res.status(404).json({ error: "Clinic not found" });
      return res.status(409).json({ error: "This account is not archived." });
    }
    clinicCache.delete(code);
    await ownerLog("restore", code, "Archived clinic restored; existing records retained");
    res.json({ ok: true, restored: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ---------- OWNER GUARD: users aur settings sirf owner badal sakta hai ---------- */
/* software Owner, ya self-signup hospital ka malik (sirf apne hospital ke andar) */
function ownerLike(req) { return !!(req.owner || (req.user && req.user.role === "admin" && req.user.selfOwner === true)); }
function isOwnerReq(req) {
  if (WEAK_MASTER) return false;
  const u = String(req.get("x-master-user") || "").trim().toLowerCase();
  return u === String(MASTER_USER).toLowerCase() && safeEq(req.get("x-master-key"), MASTER_KEY);
}
/* ============================================================
   AI AGENT
   - Clinic ka data (sirf usi clinic ka) snapshot ban kar AI ko diya jata hai
   - Agar Gemini / Claude key hai to AI jawab deta hai
   - Key na ho to "offline mode" mein seedhe database se jawab milta hai
============================================================ */
/* ===== Branches (har clinic: max_branches ki had; Owner panel se badhti hai) ===== */
async function loadBranches(clinic) {
  const [rows] = await pool.query("SELECT id, data FROM records WHERE clinic=? AND store='branches'", [clinic]);
  return rows.map(r => { try { const o = JSON.parse(r.data); return { id: String(r.id), name: String(o.name || ""), active: o.active !== false }; } catch (_) { return null; } }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}
const branchEditor = req => req.owner || SEC.canUser(req.user, "settings", req.clinicType);
/* ===== Branch / Ward / Shift scope (server-side) — scope.js ===== */
async function scopeCtx(req) {
  if (req.owner || !SCOPE.isRestricted(req.user)) return null;
  const leads = await loadStore(req.clinic, "leads");
  const allowed = SCOPE.allowedWards(req.user, leads.filter(x => x && x._admWard === 1));
  const admMap = {}; leads.forEach(x => { if (x && x._adm === 1) admMap[String(x.id)] = x; });
  return { allowed, admMap, branch: String(req.user.branch || "") };
}
async function scopeRows(req, store, rows) {
  if (store !== "leads" && store !== "nursing" && store !== "hms" && store !== "inventory" && SCOPE.BRANCH_STORES.indexOf(store) < 0) return rows;
  const sc = await scopeCtx(req); return sc ? SCOPE.filterRows(store, rows, sc.allowed, sc.admMap, sc.branch) : rows;
}
/* clinical write: shift ke andar + mareez apne ward/branch ka. Returns {code,msg} ya null. */
async function scopeWriteGuard(req, admissionId) {
  if (req.owner || !req.user) return null;
  const sh = SCOPE.inShift(req.user, Date.now(), TZ_MIN, 30);
  if (!sh.ok) return { code: 403, msg: "Outside your shift (" + sh.start + "–" + sh.end + "). Ask the Owner to change your shift if this is wrong." };
  if (admissionId && SCOPE.isRestricted(req.user)) {
    const sc = await scopeCtx(req);
    const adm = sc && sc.admMap[String(admissionId)];
    if (sc && !SCOPE.admissionAllowed(sc.allowed, adm)) return { code: 403, msg: "This patient is not in your assigned ward / branch." };
  }
  return null;
}
async function loadStore(clinic, store) {
  const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=?", [clinic, store]);
  return rows.map(parseRow).filter(Boolean);
}
const sum = (arr, f) => arr.reduce((t, x) => t + (Number(f(x)) || 0), 0);

async function buildSnapshot(code) {
  const [visitsAll, payments, expenses, doctors, tests, settingsArr, leads, appts, inv, staff, patients] = await Promise.all(
    ["visits","payments","expenses","doctors","tests","settings","leads","appointments","inventory","staff","patients"].map(s => loadStore(code, s)));
  const st = settingsArr.find(x => x.key === "app") || {};
  const cur = st.currency || "Rs.";
  const visits = visitsAll.filter(v => v.status !== "Cancelled");
  const today = todayStr(), month = today.slice(0, 7);
  const per = (from, to) => {
    const v = visits.filter(x => x.date >= from && x.date <= to);
    const ex = expenses.filter(x => x.date >= from && x.date <= to);
    const pay = payments.filter(x => x.date >= from && x.date <= to);
    const received = sum(v, x => x.received) + sum(pay, x => x.amount);
    return {
      patients: v.length, billed: sum(v, x => x.total), received, due: sum(v, x => x.due),
      opd: sum(v, x => x.opdFee), lab: sum(v, x => x.labTotal), ultrasound: sum(v, x => x.ultraTotal),
      other: sum(v, x => x.otherTotal), discount: sum(v, x => x.discount),
      expenses: sum(ex, x => x.amount), net: received - sum(ex, x => x.amount)
    };
  };
  const last7 = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toLocaleDateString("en-CA", { timeZone: TZ });
    const p = per(d, d); last7.push({ date: d, patients: p.patients, received: p.received });
  }
  const docStats = {};
  visits.filter(v => v.date >= month + "-01" && v.date <= today).forEach(v => {
    const n = v.doctorName || "No Doctor";
    docStats[n] = docStats[n] || { doctor: n, monthPatients: 0, monthBilled: 0, todayPatients: 0 };
    docStats[n].monthPatients++; docStats[n].monthBilled += Number(v.total) || 0;
    if (v.date === today) docStats[n].todayPatients++;
  });
  const expCats = {};
  expenses.filter(e => e.date >= month + "-01" && e.date <= today).forEach(e => { expCats[e.category] = (expCats[e.category] || 0) + (Number(e.amount) || 0); });
  const dues = visits.filter(v => Number(v.due) > 0).sort((a, b) => b.due - a.due).slice(0, 15)
    .map(v => ({ patient: v.patientName, mr: v.patientId, mobile: v.mobile || "", date: v.date, due: v.due }));
  const todayVisits = visits.filter(v => v.date === today).sort((a, b) => (a.token || 0) - (b.token || 0)).slice(0, 60)
    .map(v => ({ token: v.token, patient: v.patientName, doctor: v.doctorName || "-", total: v.total, received: v.received, due: v.due, status: v.status, time: v.time }));
  const lowStock = inv.filter(i => Number(i.stock) <= Number(i.reorder || 0)).map(i => ({ item: i.item, stock: i.stock, reorder: i.reorder }));
  return {
    clinic: { name: st.clinicName || code, address: st.address || "", phone: st.phone || "", timing: st.timing || "", currency: cur },
    today, month,
    todaySummary: per(today, today), monthSummary: per(month + "-01", today), last7Days: last7,
    totals: { patientsRegistered: patients.length, visitsAllTime: visits.length },
    doctors: doctors.map(d => ({ name: d.name, speciality: d.speciality || d.specialty || "", fee: d.opdFee || d.fee || "" })),
    doctorStats: Object.values(docStats), expensesThisMonthByCategory: expCats,
    topDues: dues, todayVisits,
    appointmentsToday: appts.filter(a => a.date === today).map(a => ({ time: a.time, patient: a.patientName, doctor: a.doctor, status: a.status })),
    leads: { total: leads.length, byStatus: leads.reduce((m, l) => (m[l.status] = (m[l.status] || 0) + 1, m), {}) },
    inventory: { items: inv.length, lowStock },
    staff: { count: staff.filter(s => s.status !== "Left").length, monthlyPayroll: sum(staff.filter(s => s.status === "Active"), s => s.salary) },
    labTests: tests.filter(t => t.active !== false).slice(0, 80).map(t => ({ name: t.name, type: t.type, price: t.price }))
  };
}

/* ---- offline mode: bina AI key ke seedhe jawab ---- */
function localAnswer(q, S) {
  const t = String(q || "").toLowerCase();
  const C = S.clinic.currency, M = n => C + " " + Math.round(n || 0).toLocaleString("en-US");
  const has = (...w) => w.some(x => t.includes(x));
  const T = S.todaySummary, Mo = S.monthSummary;
  if (has("due", "baqaya", "baaki", "udhaar", "udhar", "outstanding", "pending")) {
    if (!S.topDues.length) return "No dues / outstanding amounts. ✅";
    return "**Highest dues (top " + S.topDues.length + "):**\n" +
      S.topDues.map(d => "- " + d.patient + " (" + d.mr + ") — **" + M(d.due) + "** — " + d.date + (d.mobile ? " — " + d.mobile : "")).join("\n") +
      "\n\nKul due (is list ka): **" + M(S.topDues.reduce((a, b) => a + b.due, 0)) + "**";
  }
  if (has("low stock", "stock", "dawai", "medicine", "inventory")) {
    return S.inventory.lowStock.length
      ? "**Low stock items:**\n" + S.inventory.lowStock.map(i => "- " + i.item + " — stock **" + i.stock + "** (reorder " + i.reorder + ")").join("\n")
      : "Inventory has " + S.inventory.items + " items, none of them low on stock. ✅";
  }
  if (has("doctor", "dr.", "dr ")) {
    if (!S.doctorStats.length) return "No doctor has any patient record this month yet.";
    return "**Doctor-wise (this month):**\n| Doctor | Today | This month | Billing |\n|---|---|---|---|\n" +
      S.doctorStats.map(d => "| " + d.doctor + " | " + d.todayPatients + " | " + d.monthPatients + " | " + M(d.monthBilled) + " |").join("\n");
  }
  if (has("expense", "kharcha", "kharch", "akhrajat")) {
    const e = Object.entries(S.expensesThisMonthByCategory);
    return "**Is mahine ka kharcha: " + M(Mo.expenses) + "**" + (e.length ? "\n" + e.map(x => "- " + x[0] + ": " + M(x[1])).join("\n") : "");
  }
  if (has("profit", "munafa", "net", "faida")) {
    return "**Todays net:** " + M(T.net) + "\n**Net this month:** " + M(Mo.net) + "\n(Received − Expenses)";
  }
  if (has("lead", "whatsapp", "inquiry")) {
    return "Total leads: **" + S.leads.total + "**\n" + Object.entries(S.leads.byStatus).map(x => "- " + x[0] + ": " + x[1]).join("\n");
  }
  if (has("appointment", "apointment")) {
    return S.appointmentsToday.length
      ? "**Todays appointments:**\n" + S.appointmentsToday.map(a => "- " + (a.time || "") + " " + a.patient + " → " + (a.doctor || "-") + " (" + a.status + ")").join("\n")
      : "No appointments recorded today.";
  }
  if (has("staff", "salary", "payroll", "tankhwah")) {
    return "Active staff: **" + S.staff.count + "**\nMonthly payroll: **" + M(S.staff.monthlyPayroll) + "**";
  }
  if (has("last 7", "7 din", "hafta", "week")) {
    return "**Last 7 days:**\n| Date | Patients | Received |\n|---|---|---|\n" + S.last7Days.map(d => "| " + d.date + " | " + d.patients + " | " + M(d.received) + " |").join("\n");
  }
  if (has("month", "mahina", "mahine", "monthly")) {
    return "**This month summary:**\n- Patients: **" + Mo.patients + "**\n- Billing: **" + M(Mo.billed) + "**\n- Received: **" + M(Mo.received) + "**\n- Due: **" + M(Mo.due) + "**\n- Expenses: **" + M(Mo.expenses) + "**\n- Net: **" + M(Mo.net) + "**";
  }
  if (has("token", "visit", "patient", "mareez", "aaj", "today", "collection", "wasool", "amdan", "income", "received", "kitne")) {
    let out = "**Today (" + S.today + ") summary:**\n- Patients: **" + T.patients + "**\n- Billing: **" + M(T.billed) + "**\n- Received: **" + M(T.received) + "**\n- Due: **" + M(T.due) + "**\n- OPD " + M(T.opd) + " • Lab " + M(T.lab) + " • Ultrasound " + M(T.ultrasound) + "\n- Expenses: **" + M(T.expenses) + "** → Net **" + M(T.net) + "**";
    if (S.todayVisits.length && has("patient", "mareez", "token", "visit", "list"))
      out += "\n\n| Token | Patient | Doctor | Total | Status |\n|---|---|---|---|---|\n" + S.todayVisits.slice(0, 25).map(v => "| " + v.token + " | " + v.patient + " | " + v.doctor + " | " + M(v.total) + " | " + v.status + " |").join("\n");
    return out;
  }
  return "I answer from your clinic database. Ask things like:\n- **How much was collected today?**\n- **Show today's patients**\n- **Who has dues?**\n- **Doctor-wise report**\n- **This month's expenses / net**\n- **Low stock medicines**\n- **Last 7 days**\n\n_(Offline mode — for the full AI chat, set a Gemini or Claude key in config.json.)_";
}

/* Gemini: ek model busy ho (503 "high demand", 429, timeout) to khud agla model try karta hai */
const GEMINI_FALLBACKS = ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.1-flash-lite", "gemini-3-flash", "gemini-flash-lite-latest", "gemini-flash-latest", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"];
const geminiBad = new Map();            /* band / ghalat model: naam -> kab tak skip karna hai */
let geminiList = { at: 0, models: [] }; /* Google se mili chalne wali models ki list (cache) */
const geminiVer = n => { const m = /gemini-(\d+(?:\.\d+)?)/.exec(n); return m ? parseFloat(m[1]) : 0; };
async function discoverGeminiModels() {
  if (Date.now() - geminiList.at < 6 * 3600 * 1000 && geminiList.models.length) return geminiList.models;
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": GEMINI_KEY }, signal: AbortSignal.timeout(6000) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && Array.isArray(j.models)) {
      const list = j.models
        .filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map(m => String(m.name || "").replace(/^models\//, ""))
        .filter(n => /^gemini-/.test(n) && /flash/.test(n) && !/image|tts|live|audio|embed|thinking|robotics|computer|-exp|vision-only|8b/.test(n))
        .sort((x, y) => (geminiVer(y) - geminiVer(x)) || ((/lite/.test(y) ? 1 : 0) - (/lite/.test(x) ? 1 : 0)) || (/preview/.test(x) ? 1 : 0) - (/preview/.test(y) ? 1 : 0));
      if (list.length) geminiList = { at: Date.now(), models: list };
    }
  } catch (e) { /* list na mili to static list chalegi */ }
  return geminiList.models;
}
let geminiGood = "";                     /* aakhri model jis ne jaldi sahi jawab diya: agli dafa sab se pehle yahi */
async function geminiAttempt(model, body, opt) {   /* ek model ko ek dafa try: { t } ya { err } */
  try {
    let b = body;
    /* photo padhne ke liye "thinking" ki zaroorat nahi — band karne se jawab tez aata hai */
    if (opt.fast && /^gemini-2\.5-flash/.test(model)) b = Object.assign({}, body, { generationConfig: Object.assign({}, body.generationConfig, { thinkingConfig: { thinkingBudget: 0 } }) });
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      signal: AbortSignal.timeout(opt.timeoutMs || 14000), body: JSON.stringify(b)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const em = (j.error && j.error.message) || String(r.status), err = "Gemini(" + model + "): " + em; console.error(err);
      if (r.status === 404 || r.status === 400 || /no longer available|not found|not supported|deprecated/i.test(em)) geminiBad.set(model, Date.now() + 6 * 3600 * 1000);   /* band model 6 ghante skip */
      else if (r.status === 429 || r.status === 503) geminiBad.set(model, Date.now() + 60 * 1000);
      return { err };
    }
    const ps = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    const t = ps && ps.map(p => p.text || "").join("");
    if (t) return { t };
    const err = "Gemini(" + model + ") returned an empty answer"; console.error(err); return { err };
  } catch (e) { const err = "Gemini(" + model + "): " + (e && (e.name === "TimeoutError" || e.name === "AbortError") ? "timed out" : errMsg(e)); console.error(err); return { err }; }
}
async function geminiGenerate(body, opt) {
  opt = opt || {};
  let found = [];
  if (opt.hedgeMs && !(Date.now() - geminiList.at < 6 * 3600 * 1000 && geminiList.models.length)) { discoverGeminiModels().catch(() => {}); }   /* tez raste par list ka intezar nahi */
  else found = await discoverGeminiModels();
  const now = Date.now();
  const models = [opt.hedgeMs ? geminiGood : "", GEMINI_MODEL].concat(found.slice(0, 6), GEMINI_FALLBACKS).filter((m, i, a) => m && a.indexOf(m) === i && !(geminiBad.get(m) > now)).slice(0, opt.maxModels || 6);
  if (!models.length) { geminiBad.clear(); models.push(GEMINI_MODEL, "gemini-flash-latest"); }
  if (!opt.hedgeMs) {
    let lastErr = "Gemini could not answer";
    for (const model of models) { const r = await geminiAttempt(model, body, opt); if (r.t) return r.t; lastErr = r.err || lastErr; }
    throw new Error(lastErr);
  }
  /* HEDGED: pehla model hedgeMs tak jawab na de to doosra bhi saath chala do; jo pehle sahi jawab de wo jeete */
  return await new Promise((resolve, reject) => {
    let idx = 0, pending = 0, done = false, lastErr = "Gemini could not answer"; const timers = [];
    const finish = fn => { done = true; timers.forEach(clearTimeout); fn(); };
    const launch = () => {
      if (done || idx >= models.length) return false;
      const m = models[idx++]; pending++;
      timers.push(setTimeout(() => { if (!done) launch(); }, opt.hedgeMs));
      geminiAttempt(m, body, opt).then(r => {
        pending--; if (done) return;
        if (r.t) { geminiGood = m; return finish(() => resolve(r.t)); }
        lastErr = r.err || lastErr;
        if (!launch() && pending === 0) finish(() => reject(new Error(lastErr)));
      });
      return true;
    };
    launch();
  });
}
async function askLLM(system, history, message) {
  const turns = (history || []).slice(-8).filter(h => h && h.text).map(h => ({ role: h.role === "assistant" ? "assistant" : "user", text: String(h.text).slice(0, 3000) }));
  if (GEMINI_KEY) {
    const contents = turns.map(h => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: h.text }] }));
    contents.push({ role: "user", parts: [{ text: message }] });
    return await geminiGenerate({ systemInstruction: { parts: [{ text: system }] }, contents });
  }
  if (CLAUDE_KEY) {
    const messages = turns.map(h => ({ role: h.role, content: h.text }));
    messages.push({ role: "user", content: message });
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "Content-Type": "application/json", "x-api-key": CLAUDE_KEY, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(40000),
      body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: 1200, system, messages })
    });
    const j = await r.json();
    if (!r.ok) throw new Error("Claude: " + ((j.error && j.error.message) || r.status));
    return (j.content || []).map(b => b.text || "").join("");
  }
  return null;
}

const SOFTWARE_GUIDE = [
  "Login: Clinic ID + username + password. Admin account clinic ke owner (Zain Ali) ne banaya hota hai.",
  "New Visit: enter the patient name, age, gender and mobile, and choose the doctor; the Token No is generated AUTOMATICALLY. Add lab tests / ultrasound, enter the discount and received amount, then Save or Save & Print.",
  "Patients: search existing patients by MR number / name / mobile; the EMR has the visit history and clinical notes.",
  "Doctors: on the Doctors page use Add Doctor to enter the name, specialization, qualification, fee, shift and PHOTO. A commission % can also be set.",
  "Lab / Ultrasound: worklists and test prices (Tests). Billing: bills, dues, cancel/delete (with permission). Expenses: daily expenses. Reports: daily/monthly collection, doctor-wise, due reports, CSV and Print.",
  "Users (Admin only): create new users (reception, doctor) and give or remove permission for each module. Settings: clinic name, address, timing, slip size, currency. Backup: download / restore data.",
  "There are also Appointments, Leads, Inventory (low stock) and Staff modules. The AI Agent answers questions from the clinic data.",
  "Software developer: " + DEV_CONTACT
].join("\n");
const SYSTEM_PROMPT = S =>
  "You are the AI assistant of " + S.clinic.name + " (a medical clinic management system built by Zain Ali). " +
  "You can ALSO explain how to use this software using the SOFTWARE GUIDE below. " +
  "For data questions answer ONLY from the CLINIC DATA JSON below. Never invent numbers, patients or names; if the data does not contain the answer, say so. " +
  "Reply in the same language/script the user writes in (English, Urdu, or Roman Urdu). Be short and clear. " +
  "Use Markdown: **bold** for key numbers, bullet lists, and tables with | when listing rows. Currency is " + S.clinic.currency + ". " +
  "Do NOT give medical diagnosis or treatment advice; for clinical questions say the attending doctor must decide.\n\nCLINIC DATA:\n" + JSON.stringify(S) + "\n\nSOFTWARE GUIDE:\n" + SOFTWARE_GUIDE;

/* ---- WhatsApp / n8n webhook (sirf public info, maali data nahi) ---- */
async function publicInfo(code) {
  const [doctors, tests, settingsArr] = await Promise.all(["doctors", "tests", "settings"].map(s => loadStore(code, s)));
  const st = settingsArr.find(x => x.key === "app") || {};
  return {
    clinic: { name: st.clinicName, address: st.address, phone: st.phone, timing: st.timing, email: st.email },
    doctors: doctors.filter(d => d.active !== false).map(d => ({ name: d.name, speciality: d.speciality || d.specialty || "", fee: d.opdFee || d.fee || "" })),
    tests: tests.filter(t => t.active !== false).map(t => ({ name: t.name, type: t.type, price: t.price })),
    currency: st.currency || "Rs."
  };
}
app.post("/api/agent/public", async (req, res) => {
  try {
    if (!WEBHOOK_KEY || req.get("x-webhook-key") !== WEBHOOK_KEY)
      return res.status(401).json({ error: "Webhook key is wrong or not set (set webhookKey in config.json)" });
    const code = cleanCode(req.get("x-clinic") || req.body.clinic);
    const c = await getClinic(code); const p = clinicProblem(c);
    if (p) return res.status(p.status).json({ error: p.msg });
    const message = String((req.body && req.body.message) || "").slice(0, 1500);
    if (!message) return res.status(400).json({ error: "Type a message" });
    const info = await publicInfo(code);
    const sys = "You are the WhatsApp front-desk assistant of " + info.clinic.name + ". Use ONLY this data: " + JSON.stringify(info) +
      ". Answer timing, address, doctors, test prices politely and briefly in the patient's language (English/Urdu/Roman Urdu). " +
      "Never share patient or financial data. To book an appointment, ask for name, phone, preferred doctor and time. No medical diagnosis.";
    let reply = null;
    try { reply = await askLLM(sys, req.body.history, message); } catch (e) { console.error("agent/public:", errMsg(e)); }
    if (!reply) reply = "Assalam o Alaikum! " + info.clinic.name + " — Address: " + info.clinic.address + " — Timing: " + info.clinic.timing + " — Phone: " + info.clinic.phone;
    res.json({ reply });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ============================================================
   LOGIN (server par password check) — yahan se token milta hai; baqi sari API token ke baghair band hai
============================================================ */
const DUMMY_HASH = SEC.hashPasswordSync("zainmed-dummy-password");     /* user na mile tab bhi same time lagta hai (user enumeration se bachao) */
const userCache = new Map();
async function getUserCached(code, id) {
  const k = code + "|" + id, h = userCache.get(k);
  if (h && Date.now() - h.t < 15000) return h.v;
  const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users' AND id=?", [code, String(id)]);
  const v = rows.length ? parseRow(rows[0]) : null;
  userCache.set(k, { t: Date.now(), v });
  return v;
}
const dropUserCache = code => { for (const k of userCache.keys()) if (k.startsWith(code + "|")) userCache.delete(k); };

app.post("/api/login", async (req, res) => {
  try {
    if (!SECRET_OK) return res.status(503).json({ error: "Server security setup is incomplete: set sessionSecret or masterKey in config.json ('npm run security:secrets')." });
    const b = req.body || {};
    const code = cleanCode(b.clinic || req.get("x-clinic"));
    const un = String(b.username || "").trim();
    const pw = String(b.password == null ? "" : b.password);
    if (!validCode(code) || !un || !pw) return res.status(400).json({ error: "Enter the Clinic ID, username and password" });
    const c = await getClinic(code), prob = clinicProblem(c);
    if (prob) return res.status(prob.status).json({ error: prob.msg });
    const ak = "a|" + code + "|" + un.toLowerCase(), ik = "i|" + clientIp(req);
    const wait = Math.max(await loginLimiter.blocked(ak), await ipLimiter.blocked(ik));
    if (wait) { await logLogin(req, code, un, false, "locked"); return res.status(429).json({ error: "Too many failed attempts. Try again after " + Math.max(1, Math.ceil(wait / 60000)) + " minute(s)." }); }
    const users = await loadStore(code, "users");
    const u = users.find(x => String(x.username || "").toLowerCase() === un.toLowerCase());
    const good = await SEC.verifyPassword(pw, u && u.password ? u.password : DUMMY_HASH);
    if (!u || !u.password || !good) {
      await loginLimiter.fail(ak); await ipLimiter.fail(ik); await logLogin(req, code, un, false, u ? "bad-password" : "unknown-user");
      return res.status(401).json({ error: "Username ya password galat hai" });
    }
    await loginLimiter.ok(ak);
    if (u.active === false || u.status === "Suspended" || u.status === "Archived") { await logLogin(req, code, un, false, "disabled"); return res.status(403).json({ error: u.status === "Suspended" ? "This account is suspended. Contact the administrator." : u.status === "Archived" ? "This account is archived." : "This account is disabled" }); }
    if (b.role && u.role !== b.role) { await logLogin(req, code, un, false, "wrong-role"); return res.status(400).json({ error: "You selected the wrong Login As. The account type of this username: " + u.role }); }
    if (!SEC.isHashed(u.password)) {                 /* purana plain-text password pehle login par hi hash ho jata hai */
      u.password = await SEC.hashPassword(pw);
      await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='users' AND id=?", [JSON.stringify(u), code, String(u.id)]);
      dropUserCache(code);
    }
    if (mfaOn(u)) {                                  /* MFA wala user: password theek hai, ab authenticator ka code chahiye */
      return res.json({ mfaRequired: true, mfaToken: SEC.signToken({ c: code, u: String(u.id), m: 1 }, SESSION_SECRET, 300) });
    }
    await logLogin(req, code, un, true, "ok");
    res.json(await sessionReply(req, c, u));
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
const mfaOn = u => !!(u && u.mfa && u.mfa.enabled && u.mfa.secret);
function loginReply(c, u) {
  const token = SEC.signToken({ c: c.code, u: String(u.id), v: Number(u.tokenVersion) || 0, j: OPS.newTokenId() }, SESSION_SECRET, TOKEN_TTL_SEC);
  return { token, expiresIn: TOKEN_TTL_SEC, user: SEC.publicUser(u),
           clinic: { code: c.code, name: c.name, address: c.address, phone: c.phone, expiry: c.expiry, type: c.clinic_type || "clinic" } };
}
async function freshUser(code, id) {
  const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users' AND id=?", [code, String(id)]);
  return r.length ? JSON.parse(r[0].data) : null;
}
async function saveUserRec(code, u) {
  await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='users' AND id=?", [JSON.stringify(u), code, String(u.id)]);
  dropUserCache(code);
}
async function auditSrv(code, who, action, entityId, details) {
  const aid = "aud_" + action.toLowerCase().slice(0, 4) + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [code, "audit", aid, JSON.stringify({ id: aid, ts: new Date().toISOString(), user: who, action, entity: "users", entityId: String(entityId), details })]);
}

/* ---- Per-device sessions: har login ek entry (max 10) — user apni list dekh kar kisi device ko logout kar sakta hai ---- */
const SESS_MAX = 10;
function sessionsPrune(u, now) {
  now = now || Math.floor(Date.now() / 1000);
  const rv = new Set((Array.isArray(u.rev) ? u.rev : []).filter(r => r && r.e > now).map(r => r.j));
  return (Array.isArray(u.sessions) ? u.sessions : []).filter(x => x && x.j && x.e > now && !rv.has(x.j));
}
function sessionAdd(u, j, e, req) {
  const list = sessionsPrune(u);
  list.push({ j, e, at: new Date().toISOString(), ip: String(clientIp(req) || "").slice(0, 64), ua: String((req.headers && req.headers["user-agent"]) || "").slice(0, 200) });
  u.sessions = list.slice(-SESS_MAX);
  return u;
}
async function sessionReply(req, c, u) {
  const r = loginReply(c, u);
  try {
    const t = SEC.verifyToken(r.token, SESSION_SECRET), f = (await freshUser(c.code, u.id)) || u;
    if (t && t.j) { sessionAdd(f, t.j, t.exp, req); await saveUserRec(c.code, f); }
  } catch (e) { /* session list best-effort: login kabhi is wajah se band nahi hota */ }
  return r;
}
async function sessionsSelf(req, res) {
  if (req.owner || !req.user || !req.user.id) { res.status(403).json({ error: "Sessions list is for clinic users." }); return null; }
  const u = await freshUser(req.clinic, req.user.id);
  if (!u) { res.status(404).json({ error: "Account not found." }); return null; }
  if (!SEC.myAccOk(u)) { res.status(403).json({ error: "My Account is not enabled for you. Ask the owner." }); return null; }
  return u;
}
/* Storage meter: kaunsa store kitne MB le raha hai (sirf Owner / Admin). Sirf ginti aur size — koi record nahi bhejta. */
/* STORAGE-BEGIN */
async function storageUsage(clinic) {
  const [rows] = await pool.query("SELECT store, COUNT(*) AS n, COALESCE(SUM(LENGTH(data)),0) AS b FROM records WHERE clinic=? GROUP BY store", [clinic]);
  const stores = rows.map(r => ({ store: String(r.store), rows: Number(r.n) || 0, bytes: Number(r.b) || 0 })).sort((x, y) => y.bytes - x.bytes);
  return { stores, total: stores.reduce((t, x) => t + x.bytes, 0), rows: stores.reduce((t, x) => t + x.rows, 0) };
}
/* STORAGE-END */
app.get("/api/usage/storage", async (req, res) => {
  try {
    if (!req.owner && !(req.user && req.user.role === "admin" && !req.user.custom)) return res.status(403).json({ error: "Only the owner or an admin can see storage usage." });
    res.json(await storageUsage(req.clinic));
  } catch (e) { res.status(e.status || 500).json({ error: errMsg(e) }); }
});
app.get("/api/me/sessions", async (req, res) => {
  try {
    const u = await sessionsSelf(req, res); if (!u) return;
    const cur = req.tokenPayload && req.tokenPayload.j, list = sessionsPrune(u);
    if (cur && !list.some(x => x.j === cur)) list.push({ j: cur, e: Number(req.tokenPayload.exp) || 0, at: null, ip: clientIp(req), ua: String((req.headers && req.headers["user-agent"]) || "").slice(0, 200) });
    res.json({ rows: list.map(x => ({ id: x.j, at: x.at, ip: x.ip, ua: x.ua, current: x.j === cur })).reverse() });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* body: {id} => us device ko logout; {others:true} => baqi sab devices logout (ye wala chalta rehta hai) */
app.post("/api/me/sessions/revoke", async (req, res) => {
  try {
    const u = await sessionsSelf(req, res); if (!u) return;
    const b = req.body || {}, cur = req.tokenPayload && req.tokenPayload.j, now = Math.floor(Date.now() / 1000);
    const list = sessionsPrune(u);
    let kill = [];
    if (b.others) kill = list.filter(x => x.j !== cur);
    else if (b.id) { if (String(b.id) === cur) return res.status(400).json({ error: "Use Logout to sign out this device." }); kill = list.filter(x => x.j === String(b.id)); if (!kill.length) return res.status(404).json({ error: "Session not found or already ended." }); }
    else return res.status(400).json({ error: "Which session?" });
    const rev = (Array.isArray(u.rev) ? u.rev : []).filter(r => r && r.e > now);
    kill.forEach(x => rev.push({ j: x.j, e: x.e }));
    u.rev = rev.slice(-50); u.sessions = list.filter(x => !kill.some(k => k.j === x.j));
    await saveUserRec(req.clinic, u);
    await auditSrv(req.clinic, u.username, "SESSION_REVOKE", u.id, kill.length + " device session(s) logged out");
    res.json({ ok: true, revoked: kill.length });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Login ka doosra marhala: authenticator code (ya recovery code) */
app.post("/api/login/mfa", async (req, res) => {
  try {
    if (!SECRET_OK) return res.status(503).json({ error: "Server security setup is incomplete." });
    const b = req.body || {}, t = SEC.verifyToken(String(b.mfaToken || ""), SESSION_SECRET);
    if (!t || !t.m || !t.c || !t.u) return res.status(401).json({ error: "Verification expired. Please log in again.", code: "MFA_EXPIRED" });
    const code = t.c, c = await getClinic(code), prob = clinicProblem(c);
    if (prob) return res.status(prob.status).json({ error: prob.msg });
    const ak = "m|" + code + "|" + t.u, ik = "i|" + clientIp(req);
    const wait = Math.max(await loginLimiter.blocked(ak), await ipLimiter.blocked(ik));
    if (wait) return res.status(429).json({ error: "Too many wrong codes. Try again after " + Math.max(1, Math.ceil(wait / 60000)) + " minute(s)." });
    const u = await freshUser(code, t.u);
    if (!u || u.active === false || u.status === "Suspended" || u.status === "Archived") return res.status(403).json({ error: "This account is not active." });
    if (!mfaOn(u)) return res.status(400).json({ error: "MFA is not enabled for this account." });
    const secret = MFA.openSecret(u.mfa.secret, SESSION_SECRET), entered = String(b.code || "").trim();
    let ok = false, viaRecovery = false;
    const st = MFA.verifyTotp(secret, entered, Date.now(), u.mfa.lastStep);
    if (st > 0) { u.mfa.lastStep = st; ok = true; }
    else { const left = MFA.useRecovery(u.mfa.recovery, entered, SESSION_SECRET); if (left) { u.mfa.recovery = left; ok = true; viaRecovery = true; } }
    if (!ok) { await loginLimiter.fail(ak); await ipLimiter.fail(ik); await logLogin(req, code, u.username, false, "mfa-bad"); return res.status(401).json({ error: "Wrong verification code." }); }
    await loginLimiter.ok(ak);
    await saveUserRec(code, u);
    await logLogin(req, code, u.username, true, viaRecovery ? "ok-recovery" : "ok");
    res.json(Object.assign(await sessionReply(req, c, u), viaRecovery ? { recoveryLeft: u.mfa.recovery.length } : {}));
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ============================================================
   Is line ke baad har API ke liye Clinic ID (X-Clinic header) AUR login token zaroori hai
============================================================ */
app.use("/api", async (req, res, next) => {
  try {
    const code = cleanCode(req.get("x-clinic") || req.query.clinic);
    if (!validCode(code)) return res.status(403).json({ error: "Clinic ID missing. Please log in again." });
    const c = await getClinic(code);
    const p = clinicProblem(c);
    if (p) return res.status(p.status).json({ error: p.msg });
    req.clinic = code;
    req.clinicType = c.clinic_type || "clinic";
    req.maxBranches = Math.max(1, Number(c.max_branches) || 1);
    if (req.get("x-master-key")) {                           /* owner key ke andaze lagana yahan se bhi band: galat key = limiter mein ginti */
      const mk = "m|" + clientIp(req), mw = await masterLimiter.blocked(mk);
      if (mw) return res.status(429).json({ error: "Too many failed attempts. Try again after " + Math.ceil(mw / 60000) + " minute(s)." });
      if (!isOwnerReq(req)) { await masterLimiter.fail(mk); await logLogin(req, "_owner", String(req.get("x-master-user") || "").slice(0, 60), false, "owner-bad-credentials"); }
    }
    if (isOwnerReq(req)) {                                   /* master panel wala owner (master key ke saath) */
      req.owner = true; req.user = { id: "owner", username: String(req.get("x-master-user") || "owner"), role: "owner" };
    } else if (!(req.method === "GET" && req.path === "/agent/status")) {
      if (!SECRET_OK) return res.status(503).json({ error: "Server security setup is incomplete (sessionSecret / masterKey)." });
      const m = /^Bearer\s+(.+)$/i.exec(String(req.get("authorization") || ""));
      const t = m ? SEC.verifyToken(m[1].trim(), SESSION_SECRET) : null;
      if (!t || t.c !== code || t.m || t.ap) return res.status(401).json({ error: "Login required. Please log in again.", code: "AUTH" });
      const u = await getUserCached(code, t.u);
      if (!u || u.active === false) return res.status(401).json({ error: "Account is deactivated or does not exist. Please log in again.", code: "AUTH" });
      if (OPS.sessionRevoked(u, t)) return res.status(401).json({ error: "Session ended. Please log in again.", code: "AUTH" });
      req.user = (req.maxBranches > 1 || !u.branch) ? u : Object.assign({}, u, { branch: "" });   /* ek branch wali clinic mein branch ki pabandi nahi */
      req.tokenPayload = t;
      /* Owner ne MFA zaroori kiya hai magar abhi set nahi: pehle MFA set karwayen */
      if (u.mfaRequired === true && !mfaOn(u) && !/^\/(me\/(password|mfa\/[a-z]+)|logout)$/.test(req.path)) return res.status(403).json({ error: "Your administrator requires two-step verification (MFA). Set it up first.", code: "MFASETUP" });
      /* Temporary password: pehle apna password badlein, uske baghair koi aur API nahi chalti */
      if (u.mustChange === true && !/^\/(me\/password|logout)$/.test(req.path)) return res.status(403).json({ error: "You must change your temporary password first.", code: "MUSTCHANGE" });
    }
    /* Users: sirf Owner (plan ki limit owner ke haath mein). Settings: Admin (ya jis user ko "settings" ki ijazat ho) bhi badal sakta hai,
       yani owner aur admin ek hi settings dekhte aur badalte hain; ijazat ka asal check storeWriteOk() mein hota hai. */
    const gm = req.path.match(/^\/(users)(\/|$)/);
    if (gm && req.method !== "GET" && !ownerLike(req)) {
      return res.status(403).json({ error: "Only the Owner can change Users. Please contact the software provider: " + DEV_CONTACT });
    }
    next();
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});


/* Logout: is token ko server par bhi band kar deta hai (all:true => is user ke tamam devices) */
app.post("/api/logout", async (req, res) => {
  try {
    if (req.owner || !req.user) return res.json({ ok: true });
    const nu = OPS.withLogout(req.user, req.tokenPayload, !!(req.body && req.body.all));
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='users' AND id=?", [JSON.stringify(nu), req.clinic, String(req.user.id)]);
    dropUserCache(req.clinic);
    await logLogin(req, req.clinic, req.user.username, true, req.body && req.body.all ? "logout-all" : "logout");
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ---- PLAN GUARD: expire hone par sirf-dekhna (read-only), plan ke bahar ke modules aur limits ----
   Owner (aap) read-only aur modules par rok se azad hain, lekin users ki limit sab par lagti hai (plan upgrade karna hoga). */
const monthStart = () => todayStr().slice(0, 7) + "-01";
async function usageFor(code) {
  const ym = todayStr().slice(0, 7);
  const [[u]] = await pool.query("SELECT COUNT(*) AS n FROM records WHERE clinic=? AND store='users'", [code]);
  const [[pt]] = await pool.query("SELECT COUNT(*) AS n FROM records WHERE clinic=? AND store='patients' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.createdAt')) >= ?", [code, monthStart()]);
  const [ai] = await pool.query("SELECT n FROM ai_usage WHERE clinic=? AND ym=?", [code, ym]);
  return { users: Number(u.n), patients: Number(pt.n), ai: ai.length ? Number(ai[0].n) : 0 };
}
const planErr = (res, status, code, msg) => res.status(status).json({ error: msg, code });
app.get("/api/plan", async (req, res) => {
  try {
    const cfg = await getPlansCfg();
    const c = await getClinic(req.clinic);
    const st = PLANS.planStatus(c, cfg, todayStr());
    const all = PLANS.PLAN_ORDER.map(k => Object.assign({ key: k }, cfg.plans[k]));
    res.json(Object.assign({}, st, { serverNow: Date.now(), usage: await usageFor(req.clinic), plans: all, yearMonths: cfg.yearMonths, payInfo: cfg.payInfo || "", contact: DEV_CONTACT }));
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Owner ke messages: sirf clinic ke Admin ko (software ke andar bell mein dikhte hain) */
app.get("/api/notices", async (req, res) => {
  try {
    if (!(req.owner || (req.user && req.user.role === "admin"))) return res.json([]);
    const c = await getClinic(req.clinic);
    const [rows] = await pool.query("SELECT n.id,n.title,n.body,n.level,n.target,DATE_FORMAT(n.created,'%Y-%m-%d') AS created,(SELECT 1 FROM notice_reads r WHERE r.notice_id=n.id AND r.clinic=?) AS seen FROM notices n WHERE n.active=1 AND (n.expires IS NULL OR n.expires>=?) ORDER BY n.created DESC LIMIT 30", [req.clinic, todayStr()]);
    res.json(rows.filter(n => noticeMatch(c, n.target)).map(n => ({ id: n.id, title: n.title, body: n.body, level: n.level, created: n.created, seen: !!n.seen })));
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/notices/:id/seen", async (req, res) => {
  try {
    if (!req.owner && req.user && req.user.role === "admin")
      await pool.query("INSERT IGNORE INTO notice_reads (notice_id,clinic) VALUES (?,?)", [String(req.params.id), req.clinic]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/payreq", async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id,plan,period,amount,trx,sender,status,note,created FROM pay_requests WHERE clinic=? ORDER BY created DESC LIMIT 20", [req.clinic]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/payreq", async (req, res) => {
  try {
    const b = req.body || {}, cfg = await getPlansCfg();
    if (!req.owner && !(req.user && (req.user.role === "admin")))
      return res.status(403).json({ error: "Only the Admin can submit a payment." });
    const plan = String(b.plan || ""), period = String(b.period || "");
    if (!["basic", "pro", "lifetime"].includes(plan) || !cfg.plans[plan]) return res.status(400).json({ error: "Choose a plan" });
    if (!["month", "year", "lifetime"].includes(period) || (plan === "lifetime") !== (period === "lifetime")) return res.status(400).json({ error: "The plan and period do not match" });
    const trx = String(b.trx || "").trim().slice(0, 80);
    if (trx.length < 4) return res.status(400).json({ error: "Enter the Transaction ID (at least 4 characters)" });
    const shot = b.shot ? String(b.shot) : null;
    if (shot && (!/^data:image\/(jpeg|png|webp);base64,/.test(shot) || shot.length > 1500000)) return res.status(400).json({ error: "The screenshot must be a small image (JPG/PNG)" });
    const amount = plan === "lifetime" ? cfg.plans.lifetime.price : cfg.plans[plan].price * (period === "year" ? cfg.yearMonths : 1);
    const [[pn]] = await pool.query("SELECT COUNT(*) AS n FROM pay_requests WHERE clinic=? AND status='pending'", [req.clinic]);
    if (Number(pn.n) >= 5) return res.status(429).json({ error: "Your earlier requests have not been checked yet. Please wait a little." });
    const [dup] = await pool.query("SELECT 1 FROM pay_requests WHERE trx=? AND status<>'rejected' LIMIT 1", [trx]);
    if (dup.length) return res.status(409).json({ error: "This Transaction ID has already been submitted." });
    const id = "pr_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    await pool.query("INSERT INTO pay_requests (id,clinic,plan,period,amount,trx,sender,shot) VALUES (?,?,?,?,?,?,?,?)", [id, req.clinic, plan, period, amount, trx, String(b.sender || "").trim().slice(0, 40), shot]);
    res.json({ ok: true, id, amount });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.use("/api", async (req, res, next) => {
  try {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || req.path === "/payreq") return next();   /* payment jama karwana expired clinic ke liye bhi khula hai */
    const cfg = await getPlansCfg(), c = await getClinic(req.clinic);
    const st = PLANS.planStatus(c, cfg, todayStr());
    req.planSt = st;
    if (st.readOnly && !req.owner)
      return planErr(res, 402, "EXPIRED", "Your " + st.name + " plan expired on " + st.expiry + ". You can only view data now; new data will not be saved. To renew, contact: " + DEV_CONTACT);
    const store = (req.path.match(/^\/([a-z]+)(\/|$)/) || [])[1];
    const mod = PLANS.STORE_MODULE[store];
    if (mod && !req.owner && !st.modules[mod])
      return planErr(res, 402, "PLAN", (mod === "store" ? "Medical Store" : "Distributor") + " is only available in the Pro plan. To upgrade, contact: " + DEV_CONTACT);
    /* naye users ki limit */
    if (store === "users" && req.method === "PUT" && st.limits.users !== null) {
      const id = recId(req.body);
      const [ex] = await pool.query("SELECT 1 FROM records WHERE clinic=? AND store='users' AND id=?", [req.clinic, id]);
      if (!ex.length) {
        const [[n]] = await pool.query("SELECT COUNT(*) AS n FROM records WHERE clinic=? AND store='users'", [req.clinic]);
        if (Number(n.n) >= st.limits.users)
          return planErr(res, 402, "LIMIT", st.name + " plan mein sirf " + st.limits.users + " users ho sakte hain. Plan upgrade karein.");
      }
    }
    /* naye mareez (is mahine) ki limit */
    if (store === "patients" && st.limits.patients !== null && (req.method === "PUT" || (req.method === "POST" && /\/bulk$/.test(req.path)))) {
      const items = req.method === "PUT" ? [req.body] : (Array.isArray(req.body) ? req.body : []);
      const ids = items.map(recId).filter(Boolean);
      if (ids.length) {
        const [have] = await pool.query("SELECT id FROM records WHERE clinic=? AND store='patients' AND id IN (?)", [req.clinic, ids]);
        const hv = new Set(have.map(r => String(r.id)));
        const fresh = items.filter(it => recId(it) && !hv.has(String(recId(it)))).length;
        if (fresh) {
          const u = await usageFor(req.clinic);
          if (u.patients + fresh > st.limits.patients)
            return planErr(res, 402, "LIMIT", "The limit of " + st.limits.patients + " new patients this month is reached (" + st.name + " plan). To upgrade, contact: " + DEV_CONTACT);
        }
      }
    }
    /* AI sawalon ki limit */
    if (req.path === "/agent" && st.limits.ai !== null) {
      const ym = todayStr().slice(0, 7);
      const [r] = await pool.query("SELECT n FROM ai_usage WHERE clinic=? AND ym=?", [req.clinic, ym]);
      if ((r.length ? Number(r[0].n) : 0) >= st.limits.ai)
        return planErr(res, 402, "LIMIT", "The limit of " + st.limits.ai + " AI questions this month is reached (" + st.name + " plan). Please upgrade your plan.");
    }
    if (req.path === "/agent")
      await pool.query("INSERT INTO ai_usage (clinic,ym,n) VALUES (?,?,1) ON DUPLICATE KEY UPDATE n=n+1", [req.clinic, todayStr().slice(0, 7)]);
    next();
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* AI / scan endpoints: sahi permission + rate limit (AI key ka misuse nahi) */
app.use("/api", (req, res, next) => {
  const pth = req.path, isScan = pth === "/scan-medicine" || pth === "/scan-bill", isAgent = pth === "/agent" && req.method === "POST";
  if (!isScan && !isAgent) return next();
  if (!req.owner && !SEC.canUser(req.user, isScan ? "inventory" : "agent", req.clinicType))
    return res.status(403).json({ error: "You do not have permission for this." });
  if (!aiLimiter.hit("ai|" + req.clinic + "|" + (req.user && req.user.id))) return res.status(429).json({ error: "Too many requests. Please wait a minute." });
  next();
});

/* ---------- MEDICINE SCAN (camera photo -> auto-fill) ---------- */
async function askVision(system, images, prompt, opt) {
  opt = opt || {};
  const imgs = (images || []).slice(0, 3).map(i => ({ mime: String(i.mime || "image/jpeg"), data: String(i.data || "").replace(/^data:[^,]*,/, "") })).filter(i => i.data);
  if (!imgs.length) throw new Error("Photo not received");
  let gemErr = null;
  if (GEMINI_KEY) {
    const parts = imgs.map(i => ({ inlineData: { mimeType: i.mime, data: i.data } })); parts.push({ text: prompt });
    try { return await geminiGenerate({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: opt.maxTokens || 700, temperature: 0 } }, { fast: true, hedgeMs: opt.hedgeMs, timeoutMs: opt.timeoutMs, maxModels: Math.max(opt.maxModels || 0, 6) }); }
    catch (e) { if (!CLAUDE_KEY) throw e; gemErr = e; console.error("Gemini fail, Claude try:", errMsg(e)); }
  }
  if (CLAUDE_KEY) {
    const content = imgs.map(i => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })); content.push({ type: "text", text: prompt });
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "Content-Type": "application/json", "x-api-key": CLAUDE_KEY, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(opt.timeoutMs ? opt.timeoutMs * 2 : 40000),
      body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: opt.maxTokens || 800, system, messages: [{ role: "user", content }] })
    });
    const j = await r.json();
    if (!r.ok) throw new Error("Claude: " + ((j.error && j.error.message) || r.status));
    return (j.content || []).map(b => b.text || "").join("");
  }
  throw new Error(IS_VERCEL
    ? "AI key is not set. Add GEMINI_API_KEY (or ANTHROPIC_API_KEY) in Vercel → Project → Settings → Environment Variables, then Redeploy."
    : "AI key is not set. Set geminiKey or anthropicKey in config.json, then restart the server.");
}
function parseJsonLoose(raw) {
  let data = null;
  const t = String(raw || "").replace(/```json|```/g, "").trim();
  try { data = JSON.parse(t); } catch (e) { const m = t.match(/[\[{][\s\S]*[\]}]/); if (m) data = JSON.parse(m[0]); }
  return data;
}
const aiErrMsg = e => (e && (e.name === "TimeoutError" || e.name === "AbortError")) ? "The AI is busy right now. Please try again in 1 minute." : errMsg(e);

app.post("/api/scan-medicine", async (req, res) => {
  try {
    const cats = Array.isArray(req.body.categories) ? req.body.categories.slice(0, 80).map(x => String(x).slice(0, 60)) : [];
    const imgs = (Array.isArray(req.body.images) ? req.body.images : []).slice(0, 3);
    if (!imgs.length) throw new Error("Photo not received");
    const sys = "You read ONE photo of medicine packaging (it may be the front, back, side flap, strip or bottle; often Pakistani products with English and Urdu text). " +
      "Extract the printed facts and reply with ONE JSON object only, no markdown. Use null for anything not clearly visible in THIS photo; never guess prices, batch or dates.";
    const prompt = "Return JSON with keys: " +
      "name (brand name exactly as printed, e.g. 'Dexpril 20mg'), " +
      "generic (active ingredient/formula with strength, e.g. 'Piroxicam-beta-cyclodextrin 20mg'), " +
      "category (pick EXACTLY one from this list, the closest dosage form: " + JSON.stringify(cats) + "), " +
      "company (manufacturer / marketed by), " +
      "batch (the value after 'Batch No.', 'B.No', 'B. No.', 'Batch', 'Lot' or 'LOT'; usually inkjet-printed on the side flap or bottom of the box; copy the letters and digits exactly), " +
      "mfgDate (value after 'Mfg.', 'Mfd', 'Mfg. Date', 'Manufacturing Date', 'M.D.'), " +
      "expiry (value after 'Exp.', 'Expiry', 'Exp. Date', 'Use before', 'E.D.'), " +
      "mfgDate and expiry must be YYYY-MM-DD; dates are often printed like 03/2027, 03-27, MAR 2027, 2027-03 or 03.2027 - if only month and year are printed use the LAST day of that month, " +
      "mrp (number: price after 'M.R.P.', 'MRP', 'Retail Price', 'Rs.' for the whole pack; digits only), " +
      "packUnits (integer, total tablets/capsules/ml-units in the pack, e.g. '20 Tablets' -> 20, '3x10' -> 30; for a bottle use the ml), " +
      "barcode (digits printed under a 1D barcode or next to a 2D DataMatrix/QR code as GTIN / EAN, digits only). " +
      "The batch/mfg/expiry/MRP labels may be on one line and the values on the next line or in a separate column next to the labels: match them in order. " +
      "If the labels are there but the print is too blurry or cut off, return null for that key.";
    const results = await Promise.all(imgs.map(async img => {
      try { return { d: parseJsonLoose(await askVision(sys, [img], prompt, { timeoutMs: 20000, maxModels: 4, hedgeMs: 6000, maxTokens: 600 })) }; }
      catch (e) { return { err: e }; }
    }));
    const okr = results.filter(r => r.d && typeof r.d === "object" && !Array.isArray(r.d));
    if (!okr.length) throw (results.find(r => r.err) || {}).err || new Error("Could not understand the scan result, please take the photo again");
    const data = {};
    for (const r of okr) for (const k of Object.keys(r.d)) { const v = r.d[k]; if ((data[k] === undefined || data[k] === null || data[k] === "") && v !== null && v !== undefined && v !== "") data[k] = v; }
    res.json({ ok: true, data, photos: imgs.length, failed: results.length - okr.length });
  } catch (e) {
    const m = aiErrMsg(e);
    console.error("scan-medicine:", m);
    res.status(500).json({ error: m });
  }
});

/* ---------- BILL SCAN (supplier invoice photo -> lines) ---------- */
app.post("/api/scan-bill", async (req, res) => {
  try {
    const cats = Array.isArray(req.body.categories) ? req.body.categories.slice(0, 80).map(x => String(x).slice(0, 60)) : [];
    const img = req.body.image;
    if (!img || !img.data) throw new Error("Photo not received");
    const sys = "You read ONE photograph, screenshot or scan of a purchase bill / invoice / challan / handwritten stock list that a pharmacy or medical store received from a supplier in Pakistan. " +
      "Bills come in MANY different layouts: thermal receipts, computer invoices, handwritten slips, English or Urdu, with or without batch / expiry / discount / tax columns. The photo may be slightly curved or tilted, with fingers or clutter around it. " +
      "Your job: work out what each column means (use the column headings when there are any, otherwise the position and the numbers), then read every product row. Reply with ONE JSON object only, no markdown. Use null for anything not clearly visible. Never invent numbers.";
    const prompt = "Return JSON with keys: " +
      "supplier (name of the SELLER shop / distributor / company, usually the big title at the top; the 'Customer' / 'Buyer' / 'Bill to' lines are the store receiving the goods, NOT the supplier; null if this photo has no header), " +
      "invoiceNo (invoice / bill / challan / 'Number' value; null if absent), " +
      "date (YYYY-MM-DD; dates in Pakistan are normally DAY/MONTH/YEAR; null if absent), " +
      "grandTotal (final net payable total as a number, only if visible in this photo, else null), " +
      "items (array, ONE entry per product row, in printed order). Each item has: " +
      "name (product name with strength / form as printed, without the manufacturer word; e.g. 'GEN-M 20/120 TAB'), " +
      "company (manufacturer or brand-owner word if printed, else null), " +
      "generic (formula if printed, else null), " +
      "category (EXACTLY one from this list, the closest dosage form, else null: " + JSON.stringify(cats) + "), " +
      "qty (THE MOST IMPORTANT FIELD: how many units/packs of this product the buyer received, from the Qty / Pcs / Packs / Box / Carton / Unit column; whole packs only; if both cartons and pieces are given, give the total in pieces and put the unit word in 'unit'), " +
      "bonus (free / bonus / scheme quantity, including notations like '2+1' or '2, +1' where the number after + is free, else 0), " +
      "loose (loose single units when the quantity is written as 'packs,units' without a plus sign, e.g. '0,1' means 0 packs and 1 loose unit; else 0), " +
      "qtyText (the exact text printed in the quantity cell, copied as is), " +
      "unit (unit word printed for the quantity such as pcs, box, strip, carton, bottle, else null), " +
      "rate (price of ONE pack before discount: columns like Rate, T.P, Trade Price, Price, Unit Price), " +
      "mrp (retail price of ONE pack: columns like MRP, M.R.P, Retail, R.P), " +
      "disc (discount percent of that row as a number, 0 if none), " +
      "amount (net amount of that row: Amount, Net, Value, Total of the row), " +
      "packUnits (tablets / capsules / ml in ONE pack ONLY if explicitly printed, else null), " +
      "batch (only if a batch / lot column exists, else null), " +
      "expiry (YYYY-MM-DD only if an expiry column exists; if only month and year, use the LAST day of that month; else null). " +
      "Rules: include medicines AND other goods (sprays, condoms, supplements, devices, baby items). Skip header rows, sub-totals, tax / discount summary rows, signatures and stray handwriting. " +
      "Numbers must be plain numbers without commas or currency symbols. A row's numbers sit on the same line or on the line(s) directly under its name; never mix them with the next row. " +
      "Read every row down to the bottom edge; skip a row only if it is physically cut off. If the photo is a continuation without the header, set supplier / invoiceNo / date to null. " +
      "If you are unsure about the layout, still return every product with at least name and qty.";
    const raw = await askVision(sys, [img], prompt, { timeoutMs: 28000, maxModels: 2, maxTokens: 6000 });
    const d = parseJsonLoose(raw);
    if (!d || typeof d !== "object") throw new Error("Could not understand the bill, please take a clearer photo");
    const items = (Array.isArray(d.items) ? d.items : []).slice(0, 80).filter(x => x && x.name).map(x => ({
      name: String(x.name).slice(0, 120), generic: x.generic ? String(x.generic).slice(0, 120) : null, category: x.category ? String(x.category).slice(0, 60) : null,
      company: x.company ? String(x.company).slice(0, 60) : null, qtyText: x.qtyText ? String(x.qtyText).slice(0, 30) : null, unit: x.unit ? String(x.unit).slice(0, 20) : null, qty: x.qty, loose: x.loose, bonus: x.bonus, packUnits: x.packUnits, rate: x.rate, mrp: x.mrp, disc: x.disc, amount: x.amount,
      batch: x.batch ? String(x.batch).slice(0, 40) : null, expiry: x.expiry ? String(x.expiry).slice(0, 10) : null
    }));
    res.json({ ok: true, data: { supplier: d.supplier || null, invoiceNo: d.invoiceNo || null, date: d.date || null, grandTotal: d.grandTotal, items } });
  } catch (e) {
    const m = aiErrMsg(e);
    console.error("scan-bill:", m);
    res.status(500).json({ error: m });
  }
});

app.post("/api/agent", async (req, res) => {
  try {
    const message = String((req.body && req.body.message) || "").slice(0, 1500).trim();
    if (!message) return res.status(400).json({ error: "Type a question" });
    const S = await buildSnapshot(req.clinic);
    let reply = null, mode = "local", note = "";
    if (GEMINI_KEY || CLAUDE_KEY) {
      try { reply = await askLLM(SYSTEM_PROMPT(S), req.body.history, message); mode = "ai"; }
      catch (e) { note = errMsg(e); console.error("AI error:", note); }
    }
    if (!reply) reply = localAnswer(message, S);
    res.json({ reply, mode, note });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/agent/status", (req, res) => res.json({ ai: !!(GEMINI_KEY || CLAUDE_KEY), provider: GEMINI_KEY ? "Gemini" : CLAUDE_KEY ? "Claude" : "none" }));

/* ---------- full data ---------- */
app.get("/api/stores", async (req, res) => {
  try {
    const out = {};
    const BOOT = STORES.filter(s => s !== "trash" && s !== "xrayimg" && s !== "patdocs" && s !== "patdocdata" && s !== "radimg" && s !== "radimgdata");   /* ri-cycle bin sab ko bootstrap mein nahi jata */
    const all = await Promise.all(BOOT.map(s => storeReadOk(req, s) ? loadStore(req.clinic, s) : Promise.resolve([])));
    for (let i = 0; i < BOOT.length; i++) {
      const s = BOOT[i]; let rows = all[i];
      if (s === "hms" && !req.owner) rows = rows.filter(r => SEC.hmsKindOk(req.user, r && r.kind, "read", req.clinicType));
      rows = await scopeRows(req, s, rows);
      out[s] = s === "users" ? rows.map(SEC.publicUser) : rows;
    }
    res.json(out);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ---------- MR / token sequence (atomic, har clinic ka alag) ---------- */
function seqPermissions(key) {
  const k = String(key || "");
  if (/^patientSeq_\d{4}$/.test(k)) return ["patients", "newvisit"];
  if (k === "staffSeq") return ["staff"];
  if (k === "tokenSeq_all") return ["newvisit", "appointments"];
  if (k === "admissionSeq" || k === "mlcSeq" || k === "deliverySeq") return ["emr", "leads"];
  if (k === "receipt" || k === "refundno") return ["billing"];
  if (k === "distOrderSeq") return ["distributor", "distorders"];
  return null;
}
function seqAccess(req, res, key, isManualSet) {
  const perms = seqPermissions(key);
  if (!perms) { res.status(400).json({ error: "Unknown sequence key." }); return false; }
  if (req.owner) return true;
  if (isManualSet ? SEC.canUser(req.user, "settings", req.clinicType) : SEC.canAny(req.user, perms, req.clinicType)) return true;
  res.status(403).json({ error: "You do not have permission to access this sequence." }); return false;
}
app.get("/api/seq/:key", async (req, res) => {
  if (!seqAccess(req, res, req.params.key, false)) return;
  try {
    const start = parseInt(req.query.start || "1", 10) || 1;
    const [rows] = await pool.query("SELECT cval FROM counters WHERE ckey=?", [ckey(req, req.params.key)]);
    res.json({ value: rows.length ? rows[0].cval + 1 : start });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/seq/:key", async (req, res) => {
  const manualSet = !!(req.body && req.body.set !== undefined);
  if (!seqAccess(req, res, req.params.key, manualSet)) return;
  try {
    const start = parseInt((req.body && req.body.start) || "1", 10) || 1;
    const k = ckey(req, req.params.key);
    /* MANUAL SET: settings se agla token number seedha set karna (kam ya zyada, dono) -> agla number = set+1 */
    if (req.body && req.body.set !== undefined) {
      const setv = Math.max(0, parseInt(req.body.set, 10) || 0);
      await pool.query("INSERT INTO counters (ckey,cval) VALUES (?,?) ON DUPLICATE KEY UPDATE cval=VALUES(cval)", [k, setv]);
      return res.json({ value: setv });
    }
    /* OFFLINE SYNC: device ne offline rehte hue "last" tak number diye — server counter ko kam az kam wahan tak le jao (number issue nahi hota) */
    if (req.body && req.body.last !== undefined) {
      const last = parseInt(req.body.last, 10) || 0;
      await pool.query("INSERT INTO counters (ckey,cval) VALUES (?,?) ON DUPLICATE KEY UPDATE cval=GREATEST(cval,VALUES(cval))", [k, last]);
      const [r2] = await pool.query("SELECT cval FROM counters WHERE ckey=?", [k]);
      return res.json({ value: r2[0].cval });
    }
    await pool.query("INSERT INTO counters (ckey,cval) VALUES (?,?) ON DUPLICATE KEY UPDATE cval=cval+1", [k, start]);
    const [rows] = await pool.query("SELECT cval FROM counters WHERE ckey=?", [k]);
    res.json({ value: rows[0].cval });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ---------- generic store APIs ---------- */
const okStore = (req, res) => { if (STORES.indexOf(req.params.store) < 0) { res.status(404).json({ error: "Unknown store" }); return false; } return true; };
const storeReadOk = (req, store) => req.owner || SEC.canReadStore(req.user, store, req.clinicType);
/* SERVER-SIDE permission: browser ki buttons chhupane par bharosa nahi — server khud check karta hai */
const storeWriteOk = (req, res, store) => {
  if (req.owner || SEC.canWriteStore(req.user, store, req.clinicType)) return true;
  res.status(403).json({ error: "You do not have permission for this (" + store + ")." }); return false;
};
/* per-action + refund/discount rules (server-side). Naya record = add, purana = edit. Returns error text or null. */
async function actGuard(req, store, rec) {
  if (req.owner) return null;
  const den = (req.user && req.user.denied) || [];
  if (!den.length) return null;
  let old = null, exists = false;
  const id = recId(rec);
  if (id) { const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, store, id]); if (r.length) { exists = true; try { old = JSON.parse(r[0].data); } catch (_) {} } }
  if (SEC.actDenied(req.user, store, exists ? "edit" : "add", req.clinicType)) return "You do not have permission to " + (exists ? "edit" : "add") + " records here.";
  return SEC.moneyViolation(req.user, store, rec, old);
}
/* Controlled drugs: product.controlled sirf Owner/settings-permission wala badal sakta hai; controlled dawai ki sale par doctor + prescription no. zaroori. */
/* ---- Pharmacy branch stock: product.bstock = { "<branch>": [{batch,expiry,qty}] }; product.stock/batches = "Main / unassigned" stock.
   Server hamesha khud merge karta hai: branch ka user sirf apni branch ka stock badal sakta hai, doosri branches ka nahi (stale/forged write se bhi nahi). ---- */
const cleanBatches = a => (Array.isArray(a) ? a.slice(0, 300) : []).map(x => ({ batch: String(x && x.batch || "").slice(0, 60), expiry: String(x && x.expiry || "").slice(0, 10), qty: Math.max(0, Number(x && x.qty) || 0) })).filter(x => x.qty > 0);
const batchSum = a => a.reduce((t, x) => t + (Number(x.qty) || 0), 0);
async function invBranchPrep(req, obj) {
  if (!(req.maxBranches > 1) || !obj || typeof obj !== "object") return null;
  const names = (await loadBranches(req.clinic)).filter(b => b.active).map(b => b.name);
  if (!names.length) return null;
  if (obj.kind !== "product") {
    if (SCOPE.INV_BRANCH_KINDS.indexOf(obj.kind) >= 0 && !req.owner && String(req.user.branch || "").trim() && !String(obj.branch || "").trim()) obj.branch = SCOPE.stampBranch(req.user, "", names, null);
    return null;
  }
  const B = SCOPE.stampBranch(req.owner ? { role: "owner" } : req.user, req.get("x-branch"), names, null);
  if (!req.owner && String(req.user.branch || "").trim() && !B) return { code: 403, msg: "Your branch is not active. Contact the Owner." };
  const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='inventory' AND id=?", [req.clinic, String(obj.id || "")]);
  let old = null; try { old = r.length ? JSON.parse(r[0].data) : null; } catch (_) {}
  const oldB = old && old.bstock && typeof old.bstock === "object" ? old.bstock : {};
  const inB = obj.bstock && typeof obj.bstock === "object" ? obj.bstock : {};
  const nb = {}; Object.keys(oldB).forEach(k => { nb[k] = cleanBatches(oldB[k]); });
  if (B) {
    if (inB[B] !== undefined) nb[B] = cleanBatches(inB[B]);                  /* sirf apni branch */
    ["stock", "batches", "batch", "expiry"].forEach(k => { if (old && old[k] !== undefined) obj[k] = old[k]; else if (old) delete obj[k]; else obj[k] = k === "batches" ? [] : (k === "stock" ? 0 : ""); });
  }
  obj.bstock = nb;
  return null;
}
async function invGuard(req, b) {
  if (!b || typeof b !== "object") return null;
  if (b.kind === "product") {
    const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='inventory' AND id=?", [req.clinic, String(b.id || "")]);
    let old = null; try { old = r.length ? JSON.parse(r[0].data) : null; } catch (_) {}
    if (!!(old && old.controlled) !== !!b.controlled && !req.owner && !SEC.canUser(req.user, "settings", req.clinicType)) return { code: 403, msg: "Only the Owner / settings-permission user can mark a medicine as controlled." };
  } else if (b.kind === "sale" && Array.isArray(b.items) && b.items.length) {
    const ids = Array.from(new Set(b.items.map(i => String(i && i.productId || "")).filter(Boolean))).slice(0, 200);
    if (!ids.length) return null;
    const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='inventory' AND id IN (?)", [req.clinic, ids]);
    const ctl = rows.map(r => { try { return JSON.parse(r.data); } catch (_) { return null; } }).filter(p => p && p.kind === "product" && p.controlled);
    if (ctl.length && (!String(b.doctor || "").trim() || !String(b.rxNo || "").trim())) return { code: 400, msg: "Controlled medicine (" + ctl.map(p => p.name).slice(0, 3).join(", ") + ") needs the doctor name and prescription number on the bill." };
  }
  return null;
}
const DELETE_NEEDS_PERM = new Set(["trash","patients","visits","payments","doctors","tests","expenses","staff","attendance","diststores","distorders","distledger","distmaster","appointments","leads","patdocs","patdocdata","radimg","radimgdata"]);
/* users store: password hamesha hash ho kar jata hai; khali password = purana wala barkarar */
async function prepUser(code, u) {
  u = Object.assign({}, u); delete u.passwordHash;
  delete u.selfOwner;   /* browser ye flag nahi laga sakta; sirf server (syncAdmin) lagata hai */
  const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users' AND id=?", [code, recId(u)]);
  const old = r.length ? parseRow(r[0]) : null;
  if (u.password && !SEC.isHashed(u.password)) {
    const bad = OPS.passwordProblem(u.password, u.username);
    if (bad) throw Object.assign(new Error(bad), { status: 400 });
    if (!WEAK_MASTER && String(u.password) === String(MASTER_KEY)) throw Object.assign(new Error("Use a password different from the Owner password."), { status: 400 });
    u.password = await SEC.hashPassword(String(u.password));
    u.tokenVersion = (old ? (Number(old.tokenVersion) || 0) + 1 : 0);   /* password badla => purane sessions band */
    u.rev = [];
  } else {
    if (!u.password) u.password = old && old.password ? old.password : "";
    u.tokenVersion = old ? Number(old.tokenVersion) || 0 : 0;           /* browser yeh fields khud nahi badal sakta */
    u.rev = old && Array.isArray(old.rev) ? old.rev : []; u.sessions = old && Array.isArray(old.sessions) ? old.sessions : [];
  }
  if (old && old.selfOwner === true && recId(u) === ADMIN_ID) u.selfOwner = true;
  if (old && old.mfa) u.mfa = old.mfa; else delete u.mfa;   /* MFA secret browser se nahi badalta; reset sirf Owner ke route se */
  delete u.mfaEnabled;
  Object.assign(u, SCOPE.cleanScope(u));   /* branch / wards / shift saaf */
  Object.defineProperty(u, "__old", { value: old, enumerable: false });   /* sirf permission-change history ke liye; save nahi hota */
  return u;
}
/* Permission / role / account-status tabdeeli ka server-side record (kisne, kab, kya badla). audit store append-only hai. */
const PERM_FIELDS = ["role", "permissions", "denied", "subAllow", "setAllow", "active", "custom", "branch", "wards", "shiftName", "shiftStart", "shiftEnd", "mfaRequired", "approver", "verifier"];
function permDiff(old, nu) {
  const out = [];
  PERM_FIELDS.forEach(f => {
    const SC_F = ["branch", "wards", "shiftName", "shiftStart", "shiftEnd"], blank = x => (x === "" || (Array.isArray(x) && !x.length)) ? undefined : x;
    let a = old ? old[f] : undefined, b = nu[f];
    if (SC_F.indexOf(f) >= 0) { a = blank(a); b = blank(b); }
    if (JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b)) return;
    if (Array.isArray(a) || Array.isArray(b)) {
      const A = new Set(Array.isArray(a) ? a : []), B = new Set(Array.isArray(b) ? b : []);
      const add = [...B].filter(x => !A.has(x)), rem = [...A].filter(x => !B.has(x));
      out.push(f + (add.length ? " +[" + add.join(",") + "]" : "") + (rem.length ? " -[" + rem.join(",") + "]" : ""));
    } else out.push(f + ": " + (a == null ? "-" : a) + " -> " + (b == null ? "-" : b));
  });
  return out;
}
async function logPermChange(req, nu, old) {
  try {
    const d = old ? permDiff(old, nu) : ["new user, role " + nu.role];
    if (!d.length) return;
    const id = "aud_perm_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const rec = { id, ts: new Date().toISOString(), user: req.user.username, action: "PERMISSION_CHANGE", entity: "users", entityId: String(nu.id), details: (nu.username || "") + ": " + d.join("; ").slice(0, 600) };
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "audit", id, JSON.stringify(rec)]);
  } catch (e) { console.error("perm log:", errMsg(e)); }
}

const trashReadOk = (req, res) => { if (req.params.store !== "trash" || req.owner || SEC.canUser(req.user, "delete", req.clinicType)) return true; res.status(403).json({ error: "Recycle Bin dekhne ki ijazat nahi." }); return false; };
/* Patient documents (reports, CNIC, scans): sirf Patients / EMR ki ijazat wale users parh sakte hain */
const patdocReadOk = (req, res) => { if ((req.params.store !== "patdocs" && req.params.store !== "patdocdata") || req.owner || SEC.canAny(req.user, ["patients", "emr"], req.clinicType)) return true; res.status(403).json({ error: "You do not have permission to view patient documents." }); return false; };
/* ===== LIVE SYNC PULSE: dusre device par kya badla? (sirf store + id wapas, data nahi; data normal route se ijazat ke saath aata hai) ===== */
const PULSE_STORES = ["patients","visits","payments","doctors","tests","expenses","appointments","leads","staff","attendance","usreports","labreports","inventory","distorders","distledger","distmaster","diststores","patdocs","trash","settings","nursing","hms"];

/* ---- Integrations (webhooks) management: Owner ya "settings" permission wala user ---- */
const whAuth = (req, res) => { if (req.owner || SEC.canUser(req.user, "settings", req.clinicType)) return true; res.status(403).json({ error: "You do not have permission to manage integrations." }); return false; };
const whEvents = a => (Array.isArray(a) ? a : []).filter(e => WH.EVENTS.indexOf(e) >= 0);
app.get("/api/webhooks", async (req, res) => {
  if (!whAuth(req, res)) return;
  try {
    const [rows] = await pool.query("SELECT id,url,secret,events,active,created FROM webhooks WHERE clinic=? ORDER BY created", [req.clinic]);
    res.json({ allEvents: WH.EVENTS, hooks: rows.map(h => { let ev = []; try { ev = JSON.parse(h.events); } catch (_) {} return { id: h.id, url: h.url, secretHint: "…" + String(h.secret).slice(-4), events: ev, active: !!h.active, created: h.created }; }) });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/webhooks/log", async (req, res) => {
  if (!whAuth(req, res)) return;
  try { const [rows] = await pool.query("SELECT id,ts,hook_id,event,status,http,ms,error,attempts FROM webhook_log WHERE clinic=? ORDER BY ts DESC LIMIT 100", [req.clinic]); res.json(rows); }
  catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/webhooks/log/:id/retry", async (req, res) => {
  if (!whAuth(req, res)) return;
  try {
    const [rows] = await pool.query("SELECT l.id,l.attempts,l.payload,l.hook_id,h.url,h.secret FROM webhook_log l JOIN webhooks h ON h.id=l.hook_id WHERE l.id=? AND l.clinic=?", [req.params.id, req.clinic]);
    if (!rows.length) return res.status(404).json({ error: "Not found" });
    const r = rows[0]; let evt; try { evt = JSON.parse(r.payload); } catch (_) { return res.status(500).json({ error: "Stored payload is damaged" }); }
    const out = await whSend({ id: r.hook_id, url: r.url, secret: r.secret }, evt, Math.min(r.attempts + 1, WH.MAX_ATTEMPTS), r.id);
    res.json({ ok: out.ok, status: out.status, error: out.error });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/webhooks", async (req, res) => {
  if (!whAuth(req, res)) return;
  try {
    const b = req.body || {}, chk = await WH.checkUrl(b.url), events = whEvents(b.events);
    if (!chk.ok) return res.status(400).json({ error: chk.reason });
    if (!events.length) return res.status(400).json({ error: "Select at least one event." });
    const [[n]] = await pool.query("SELECT COUNT(*) AS n FROM webhooks WHERE clinic=?", [req.clinic]);
    if (n.n >= 5) return res.status(400).json({ error: "Maximum 5 webhooks per clinic." });
    const id = "wh_" + require("crypto").randomBytes(6).toString("hex"), secret = WH.newSecret();
    await pool.query("INSERT INTO webhooks (id,clinic,url,secret,events,active) VALUES (?,?,?,?,?,1)", [id, req.clinic, chk.url, secret, JSON.stringify(events)]);
    whCache.delete(req.clinic);
    res.json({ id, url: chk.url, events, secret, note: "Copy the secret now. It is shown only once." });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/webhooks/:id", async (req, res) => {
  if (!whAuth(req, res)) return;
  try {
    const b = req.body || {}, sets = [], vals = [];
    if (b.url !== undefined) { const chk = await WH.checkUrl(b.url); if (!chk.ok) return res.status(400).json({ error: chk.reason }); sets.push("url=?"); vals.push(chk.url); }
    if (b.events !== undefined) { const ev = whEvents(b.events); if (!ev.length) return res.status(400).json({ error: "Select at least one event." }); sets.push("events=?"); vals.push(JSON.stringify(ev)); }
    if (b.active !== undefined) { sets.push("active=?"); vals.push(b.active ? 1 : 0); }
    if (!sets.length) return res.json({ ok: true });
    const [r] = await pool.query("UPDATE webhooks SET " + sets.join(",") + " WHERE id=? AND clinic=?", vals.concat([req.params.id, req.clinic]));
    whCache.delete(req.clinic);
    if (!r.affectedRows) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.delete("/api/webhooks/:id", async (req, res) => {
  if (!whAuth(req, res)) return;
  try { await pool.query("DELETE FROM webhooks WHERE id=? AND clinic=?", [req.params.id, req.clinic]); whCache.delete(req.clinic); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/webhooks/:id/test", async (req, res) => {
  if (!whAuth(req, res)) return;
  try {
    const [rows] = await pool.query("SELECT id,url,secret FROM webhooks WHERE id=? AND clinic=?", [req.params.id, req.clinic]);
    if (!rows.length) return res.status(404).json({ error: "Not found" });
    const evt = WH.mkEvent(req.clinic, "ping", { message: "Test event from ZainMed" });
    const out = await whSend(rows[0], evt, 1);
    res.json({ ok: out.ok, status: out.status, ms: out.ms, error: out.error });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* Owner: kisi user ke tamam sessions band (force logout) aur uski login history */
app.post("/api/users/:id/revoke-sessions", async (req, res) => {
  if (!ownerLike(req)) return res.status(403).json({ error: "Only the Owner can force a logout." });
  try {
    const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users' AND id=?", [req.clinic, req.params.id]);
    if (!r.length) return res.status(404).json({ error: "User not found" });
    const u = parseRow(r[0]); u.tokenVersion = (Number(u.tokenVersion) || 0) + 1; u.rev = [];
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='users' AND id=?", [JSON.stringify(u), req.clinic, req.params.id]);
    dropUserCache(req.clinic);
    const id = "aud_sess_" + Date.now().toString(36);
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "audit", id, JSON.stringify({ id, ts: new Date().toISOString(), user: req.user.username, action: "FORCE_LOGOUT", entity: "users", entityId: String(u.id), details: "All sessions revoked for " + u.username })]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/branches", async (req, res) => {
  try { res.json({ max: req.maxBranches || 1, list: await loadBranches(req.clinic) }); } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/branches", async (req, res) => {
  if (!branchEditor(req)) return res.status(403).json({ error: "Only the Owner or a user with Settings permission can manage branches." });
  try {
    const name = String((req.body && req.body.name) || "").trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: "Branch name is required." });
    const list = await loadBranches(req.clinic);
    if (list.some(b => SCOPE.sameBranch(b.name, name))) return res.status(409).json({ error: "A branch with this name already exists." });
    if (list.filter(b => b.active).length >= (req.maxBranches || 1)) return res.status(403).json({ error: "Your plan allows " + (req.maxBranches || 1) + " branch(es). Contact the software provider to add more." });
    const id = "br_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "branches", id, JSON.stringify({ id, name, active: true, createdAt: new Date().toISOString(), createdBy: req.user.username })]);
    res.json({ ok: true, id });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.put("/api/branches/:id", async (req, res) => {
  if (!branchEditor(req)) return res.status(403).json({ error: "Only the Owner or a user with Settings permission can manage branches." });
  try {
    const list = await loadBranches(req.clinic), cur = list.find(b => b.id === req.params.id);
    if (!cur) return res.status(404).json({ error: "Branch not found." });
    const b = req.body || {}, name = b.name !== undefined ? String(b.name).trim().slice(0, 60) : cur.name, active = b.active !== undefined ? !!b.active : cur.active;
    if (!name) return res.status(400).json({ error: "Branch name is required." });
    if (list.some(x => x.id !== cur.id && SCOPE.sameBranch(x.name, name))) return res.status(409).json({ error: "A branch with this name already exists." });
    if (active && !cur.active && list.filter(x => x.active).length >= (req.maxBranches || 1)) return res.status(403).json({ error: "Your plan allows " + (req.maxBranches || 1) + " active branch(es)." });
    if (name !== cur.name) return res.status(400).json({ error: "Renaming is not allowed because records already carry the branch name. Add a new branch instead." });
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='branches' AND id=?", [JSON.stringify({ id: cur.id, name, active, updatedAt: new Date().toISOString() }), req.clinic, cur.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* purane (branch ke baghair) records ko ek branch mein daalna — sirf Owner; pehle backup lein */
app.post("/api/branches/assign-untagged", async (req, res) => {
  if (!ownerLike(req)) return res.status(403).json({ error: "Only the Owner can assign old records to a branch." });
  try {
    const name = String((req.body && req.body.branch) || "").trim();
    const list = await loadBranches(req.clinic), br = list.find(b => SCOPE.sameBranch(b.name, name));
    if (!br) return res.status(400).json({ error: "Choose an existing branch." });
    const [r] = await pool.query("UPDATE records SET data=JSON_SET(data,'$.branch',?) WHERE clinic=? AND store IN (?) AND (JSON_EXTRACT(data,'$.branch') IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(data,'$.branch'))='')", [br.name, req.clinic, SCOPE.BRANCH_STORES]);
    const [h] = await pool.query("UPDATE records SET data=JSON_SET(data,'$.branch',?) WHERE clinic=? AND store='hms' AND JSON_EXTRACT(data,'$.admissionId') IS NULL AND (JSON_EXTRACT(data,'$.branch') IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(data,'$.branch'))='')", [br.name, req.clinic]);
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "audit", "aud_br_" + Date.now().toString(36), JSON.stringify({ id: "aud_br_" + Date.now().toString(36), ts: new Date().toISOString(), user: req.user.username, action: "ASSIGN_BRANCH", entity: "branches", entityId: br.id, details: "Untagged records assigned to " + br.name })]);
    res.json({ ok: true, updated: (r.affectedRows || 0) + (h.affectedRows || 0) });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* Bill / visit ko doosri branch mein bhejna (transfer). Visit + uski payments ki branch badalti hai, history visit par likhi jati hai. */
app.post("/api/visits/:id/transfer-branch", async (req, res) => {
  try {
    if (!req.owner && !SEC.canUser(req.user, "billing", req.clinicType)) return res.status(403).json({ error: "Billing permission is required." });
    if ((req.maxBranches || 1) <= 1) return res.status(400).json({ error: "This clinic has a single branch." });
    const name = String((req.body && req.body.branch) || "").trim(), note = String((req.body && req.body.note) || "").slice(0, 300);
    const list = await loadBranches(req.clinic), br = list.find(b => b.active && SCOPE.sameBranch(b.name, name));
    if (!br) return res.status(400).json({ error: "Choose an active branch." });
    const id = String(req.params.id);
    const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='visits' AND id=?", [req.clinic, id]);
    if (!rows.length) return res.status(404).json({ error: "Visit not found." });
    let rec; try { rec = JSON.parse(rows[0].data); } catch (_) { return res.status(500).json({ error: "Visit record is damaged." }); }
    if (!req.owner && !SCOPE.branchAllowed(req.user, rec)) return res.status(403).json({ error: "This visit belongs to another branch." });
    if (SCOPE.sameBranch(rec.branch, br.name)) return res.status(400).json({ error: "The visit is already in this branch." });
    const who = req.owner ? "owner" : req.user.username, from = String(rec.branch || "");
    rec.transfers = (Array.isArray(rec.transfers) ? rec.transfers : []).concat([{ at: new Date().toISOString(), by: who, type: "Branch", from: from, to: br.name, note: note }]);
    rec.branch = br.name; rec.updatedAt = new Date().toISOString();
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='visits' AND id=?", [JSON.stringify(rec), req.clinic, id]);
    const [m] = await pool.query("UPDATE records SET data=JSON_SET(data,'$.branch',?) WHERE clinic=? AND store='payments' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.visitId'))=?", [br.name, req.clinic, id]);
    const aid = "aud_tr_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "audit", aid, JSON.stringify({ id: aid, ts: new Date().toISOString(), user: who, action: "TRANSFER", entity: "visits", entityId: id, details: "Visit moved from " + (from || "-") + " to " + br.name + " (" + (m.affectedRows || 0) + " payment records)" })]);
    res.json({ ok: true, visit: rec, payments: m.affectedRows || 0 });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* Apna account: recent logins (device/IP) — har user sirf apni history dekh sakta hai. */
app.get("/api/me/logins", async (req, res) => {
  if (req.owner || !req.user || !req.user.username) return res.json({ rows: [], note: "owner" });
  try {
    const me = await freshUser(req.clinic, req.user.id);
    if (!SEC.myAccOk(me)) return res.status(403).json({ error: "My Account is not enabled for you. Ask the owner." });
    const [rows] = await pool.query("SELECT DATE_FORMAT(ts,'%Y-%m-%d %H:%i') AS ts,ip,ua,ok,reason FROM login_log WHERE clinic=? AND username=? ORDER BY id DESC LIMIT 30", [req.clinic, req.user.username]);
    const mine = String(req.get("user-agent") || "").slice(0, 200);
    let marked = false;
    res.json({ rows: rows.map(r => { const cur = !marked && Number(r.ok) === 1 && r.reason === "ok" && r.ua === mine; if (cur) marked = true; return Object.assign({}, r, { thisDevice: cur }); }) });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Apna password badalna (temporary password ke baad zaroori). Purane sessions band, naya token wapis. */
app.post("/api/me/password", async (req, res) => {
  if (req.owner || !req.user || !req.user.id) return res.status(403).json({ error: "Owner password is changed from the Owner panel." });
  try {
    const b = req.body || {}, cur = String(b.current == null ? "" : b.current), nxt = String(b.next == null ? "" : b.next);
    const lk = "pw|" + req.clinic + "|" + String(req.user.username).toLowerCase();
    const wait = await loginLimiter.blocked(lk);
    if (wait) return res.status(429).json({ error: "Too many wrong attempts. Try again after " + Math.max(1, Math.ceil(wait / 60000)) + " minute(s)." });
    const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users' AND id=?", [req.clinic, String(req.user.id)]);
    if (!rows.length) return res.status(404).json({ error: "Account not found." });
    const u = JSON.parse(rows[0].data);
    if (!(await SEC.verifyPassword(cur, u.password || DUMMY_HASH)) || !u.password) { await loginLimiter.fail(lk); return res.status(400).json({ error: "Current password is wrong." }); }
    const bad = OPS.passwordProblem(nxt, u.username);
    if (bad) return res.status(400).json({ error: bad });
    if (nxt === cur) return res.status(400).json({ error: "The new password must be different from the old one." });
    if (!WEAK_MASTER && nxt === String(MASTER_KEY)) return res.status(400).json({ error: "Use a different password." });
    await loginLimiter.ok(lk);
    u.password = await SEC.hashPassword(nxt);
    u.tokenVersion = (Number(u.tokenVersion) || 0) + 1; u.rev = []; u.mustChange = false; u.pwChangedAt = new Date().toISOString();
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='users' AND id=?", [JSON.stringify(u), req.clinic, String(u.id)]);
    dropUserCache(req.clinic);
    const aid = "aud_pw_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "audit", aid, JSON.stringify({ id: aid, ts: new Date().toISOString(), user: u.username, action: "PASSWORD_CHANGE", entity: "users", entityId: String(u.id), details: "Password changed by the user" })]);
    const token = SEC.signToken({ c: req.clinic, u: String(u.id), v: Number(u.tokenVersion) || 0, j: OPS.newTokenId() }, SESSION_SECRET, TOKEN_TTL_SEC);
    res.json({ ok: true, token, expiresIn: TOKEN_TTL_SEC, user: SEC.publicUser(u) });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Apni profile photo (chhoti, browser mein 240px square bani hui). Sirf jise Owner ne ijazat di (ya admin). */
app.post("/api/me/photo", async (req, res) => {
  if (req.owner || !req.user || !req.user.id) return res.status(403).json({ error: "Owner sets staff photos from Users." });
  try {
    const u = await freshUser(req.clinic, req.user.id);
    if (!u) return res.status(404).json({ error: "Account not found." });
    if (!SEC.photoOk(u)) return res.status(403).json({ error: "Profile picture is not enabled for you. Ask the owner." });
    const img = String((req.body || {}).img == null ? "" : (req.body || {}).img);
    if (img && (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(img) || img.length > 120000)) return res.status(400).json({ error: "Photo must be a small JPG/PNG/WEBP picture." });
    u.photo = img; u.updatedAt = new Date().toISOString();
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='users' AND id=?", [JSON.stringify(u), req.clinic, String(u.id)]);
    dropUserCache(req.clinic);
    res.json({ ok: true, user: SEC.publicUser(u) });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* ---- MFA (apna) : setup -> enable -> disable ---- */
async function mfaSelf(req, res) {
  if (req.owner || !req.user || !req.user.id) { res.status(403).json({ error: "MFA is set up by each clinic user from My Account." }); return null; }
  const u = await freshUser(req.clinic, req.user.id);
  if (!u) { res.status(404).json({ error: "Account not found." }); return null; }
  return u;
}
async function mfaCheckPassword(req, res, u, pw, tag) {
  const lk = tag + "|" + req.clinic + "|" + String(u.username).toLowerCase(), wait = await loginLimiter.blocked(lk);
  if (wait) { res.status(429).json({ error: "Too many wrong attempts. Try again after " + Math.max(1, Math.ceil(wait / 60000)) + " minute(s)." }); return false; }
  if (!u.password || !(await SEC.verifyPassword(String(pw == null ? "" : pw), u.password))) { await loginLimiter.fail(lk); res.status(400).json({ error: "Password is wrong." }); return false; }
  await loginLimiter.ok(lk); return true;
}
/* code (totp ya recovery) theek ho to true; u.mfa update hota hai (caller save karta hai) */
function mfaCheckCode(u, entered) {
  const secret = MFA.openSecret(u.mfa.secret, SESSION_SECRET), st = MFA.verifyTotp(secret, entered, Date.now(), u.mfa.lastStep);
  if (st > 0) { u.mfa.lastStep = st; return true; }
  const left = MFA.useRecovery(u.mfa.recovery, entered, SESSION_SECRET);
  if (left) { u.mfa.recovery = left; return true; }
  return false;
}
app.post("/api/me/mfa/setup", async (req, res) => {
  try {
    const u = await mfaSelf(req, res); if (!u) return;
    if (!(await mfaCheckPassword(req, res, u, (req.body || {}).password, "mfapw"))) return;
    if (mfaOn(u)) return res.status(400).json({ error: "MFA is already on. Turn it off first to set it up again." });
    const secret = MFA.genSecret();
    u.mfa = { pending: MFA.sealSecret(secret, SESSION_SECRET) };
    await saveUserRec(req.clinic, u);
    res.json({ secret, url: MFA.otpauthUrl("ZainMed", u.username + "@" + req.clinic, secret) });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/me/mfa/enable", async (req, res) => {
  try {
    const u = await mfaSelf(req, res); if (!u) return;
    if (mfaOn(u)) return res.status(400).json({ error: "MFA is already on." });
    if (!u.mfa || !u.mfa.pending) return res.status(400).json({ error: "Start the setup first." });
    const lk = "mfaen|" + req.clinic + "|" + String(u.username).toLowerCase(), wait = await loginLimiter.blocked(lk);
    if (wait) return res.status(429).json({ error: "Too many wrong codes. Try again later." });
    const secret = MFA.openSecret(u.mfa.pending, SESSION_SECRET), st = MFA.verifyTotp(secret, (req.body || {}).code, Date.now(), 0);
    if (st < 0) { await loginLimiter.fail(lk); return res.status(400).json({ error: "That code is not correct. Check the phone clock and try the newest code." }); }
    await loginLimiter.ok(lk);
    const codes = MFA.newRecoveryCodes(8);
    u.mfa = { enabled: true, secret: MFA.sealSecret(secret, SESSION_SECRET), recovery: codes.map(c => MFA.hashRecovery(c, SESSION_SECRET)), lastStep: st, enrolledAt: new Date().toISOString() };
    await saveUserRec(req.clinic, u);
    await auditSrv(req.clinic, u.username, "MFA_ENABLE", u.id, "Two-step verification turned on");
    res.json({ ok: true, recovery: codes });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/me/mfa/disable", async (req, res) => {
  try {
    const u = await mfaSelf(req, res); if (!u) return;
    if (!mfaOn(u)) return res.status(400).json({ error: "MFA is not on." });
    if (u.mfaRequired === true) return res.status(400).json({ error: "Your administrator requires MFA for your account." });
    const b = req.body || {};
    if (!(await mfaCheckPassword(req, res, u, b.password, "mfapw"))) return;
    if (!mfaCheckCode(u, String(b.code || ""))) return res.status(400).json({ error: "Verification code is wrong." });
    delete u.mfa;
    await saveUserRec(req.clinic, u);
    await auditSrv(req.clinic, u.username, "MFA_DISABLE", u.id, "Two-step verification turned off by the user");
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.post("/api/me/mfa/recovery", async (req, res) => {
  try {
    const u = await mfaSelf(req, res); if (!u) return;
    if (!mfaOn(u)) return res.status(400).json({ error: "MFA is not on." });
    const b = req.body || {};
    if (!(await mfaCheckPassword(req, res, u, b.password, "mfapw"))) return;
    if (!mfaCheckCode(u, String(b.code || ""))) return res.status(400).json({ error: "Verification code is wrong." });
    const codes = MFA.newRecoveryCodes(8); u.mfa.recovery = codes.map(c => MFA.hashRecovery(c, SESSION_SECRET));
    await saveUserRec(req.clinic, u);
    await auditSrv(req.clinic, u.username, "MFA_RECOVERY", u.id, "New recovery codes generated");
    res.json({ ok: true, recovery: codes });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Owner: phone kho gaya to user ka MFA reset (purane sessions bhi band) */
app.post("/api/users/:id/mfa-reset", async (req, res) => {
  if (!ownerLike(req)) return res.status(403).json({ error: "Only the Owner can reset a user's MFA." });
  try {
    const u = await freshUser(req.clinic, req.params.id);
    if (!u) return res.status(404).json({ error: "User not found." });
    delete u.mfa; u.tokenVersion = (Number(u.tokenVersion) || 0) + 1; u.rev = [];
    await saveUserRec(req.clinic, u);
    await auditSrv(req.clinic, req.user.username || "owner", "MFA_RESET", u.id, "MFA reset for " + u.username);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Users page: har user ka aakhri successful login */
app.get("/api/users/last-logins", async (req, res) => {
  if (!req.owner && !SEC.canUser(req.user, "users", req.clinicType)) return res.status(403).json({ error: "Not allowed." });
  try {
    const [rows] = await pool.query("SELECT username, DATE_FORMAT(MAX(ts),'%Y-%m-%d %H:%i') AS ts FROM login_log WHERE clinic=? AND ok=1 GROUP BY username", [req.clinic]);
    const out = {}; rows.forEach(r => { out[String(r.username).toLowerCase()] = r.ts; });
    res.json(out);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* Owner security summary: login activity, alerts, permission changes, backup status (is clinic ke liye). */
function secAlerts(x) {
  const out = [];
  (x.userFails || []).forEach(u => { if (u.n >= 5) out.push({ level: "high", text: u.n + " failed logins for \"" + u.username + "\" in the last 24 hours." }); });
  (x.ipSpread || []).forEach(i => { if (i.accts >= 3) out.push({ level: "high", text: "IP " + i.ip + " tried " + i.accts + " different accounts (" + i.n + " failures) in 24 hours." }); });
  if (!x.lastOkBackupAgeH && x.lastOkBackupAgeH !== 0) out.push({ level: "high", text: "No successful backup found." });
  else if (x.lastOkBackupAgeH > 36) out.push({ level: "medium", text: "Last successful backup was " + Math.round(x.lastOkBackupAgeH) + " hours ago." });
  if (x.lastBackupFailed) out.push({ level: "medium", text: "The most recent backup attempt failed." });
  if (x.inactiveButRecent > 0) out.push({ level: "low", text: x.inactiveButRecent + " disabled account(s) still had a login attempt this week." });
  return out;
}
app.get("/api/security/summary", async (req, res) => {
  if (!ownerLike(req)) return res.status(403).json({ error: "Only the Owner can see the security summary." });
  try {
    const c = req.clinic;
    const [[tot]] = await pool.query("SELECT SUM(ok=1 AND ts > (NOW() - INTERVAL 24 HOUR)) AS ok24, SUM(ok=0 AND ts > (NOW() - INTERVAL 24 HOUR)) AS fail24, SUM(ok=1 AND ts > (NOW() - INTERVAL 7 DAY)) AS ok7, SUM(ok=0 AND ts > (NOW() - INTERVAL 7 DAY)) AS fail7 FROM login_log WHERE clinic=?", [c]);
    const [recent] = await pool.query("SELECT DATE_FORMAT(ts,'%Y-%m-%d %H:%i') AS ts,username,ip,ok,reason FROM login_log WHERE clinic=? ORDER BY id DESC LIMIT 25", [c]);
    const [userFails] = await pool.query("SELECT username, COUNT(*) AS n FROM login_log WHERE clinic=? AND ok=0 AND ts > (NOW() - INTERVAL 24 HOUR) GROUP BY username HAVING COUNT(*) >= 3 ORDER BY n DESC LIMIT 10", [c]);
    const [ipSpread] = await pool.query("SELECT ip, COUNT(*) AS n, COUNT(DISTINCT username) AS accts FROM login_log WHERE clinic=? AND ok=0 AND ts > (NOW() - INTERVAL 24 HOUR) GROUP BY ip HAVING COUNT(DISTINCT username) >= 2 ORDER BY n DESC LIMIT 10", [c]);
    const [perm] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='audit' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.action'))='PERMISSION_CHANGE' ORDER BY updated_at DESC LIMIT 15", [c]);
    const [dels] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='audit' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.action'))='DELETE' ORDER BY updated_at DESC LIMIT 10", [c]);
    const [[ok]] = await pool.query("SELECT TIMESTAMPDIFF(MINUTE, MAX(created), NOW())/60 AS h, DATE_FORMAT(MAX(created),'%Y-%m-%d %H:%i') AS at FROM backups WHERE status='ok' AND (scope=? OR scope='*')", [c]);
    const [last] = await pool.query("SELECT status FROM backups WHERE (scope=? OR scope='*') ORDER BY created DESC LIMIT 1", [c]);
    const [urows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users'", [c]);
    const users = urows.map(r => { try { return JSON.parse(r.data); } catch (_) { return null; } }).filter(Boolean);
    const off = new Set(users.filter(u => u.active === false).map(u => u.username));
    let inactiveButRecent = 0;
    if (off.size) { const [w] = await pool.query("SELECT DISTINCT username FROM login_log WHERE clinic=? AND ts > (NOW() - INTERVAL 7 DAY) AND username IN (?)", [c, Array.from(off)]); inactiveButRecent = w.length; }
    const pj = rows => rows.map(r => { try { const o = JSON.parse(r.data); return { ts: o.ts, user: o.user, details: o.details || "", entity: o.entity || "" }; } catch (_) { return null; } }).filter(Boolean);
    const lastOkBackupAgeH = ok && ok.h != null ? Number(ok.h) : null;
    const lastBackupFailed = !!(last[0] && last[0].status !== "ok");
    const alerts = secAlerts({ userFails, ipSpread, lastOkBackupAgeH, lastBackupFailed, inactiveButRecent });
    res.json({
      logins: { ok24: Number(tot.ok24) || 0, fail24: Number(tot.fail24) || 0, ok7: Number(tot.ok7) || 0, fail7: Number(tot.fail7) || 0, recent },
      alerts, permissionChanges: pj(perm), deletions: pj(dels),
      backup: { lastOkAt: ok && ok.at || null, ageHours: lastOkBackupAgeH == null ? null : Math.round(lastOkBackupAgeH * 10) / 10, lastFailed: lastBackupFailed },
      users: { total: users.length, active: users.filter(u => u.active !== false).length, disabled: off.size, admins: users.filter(u => u.role === "admin").length }
    });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/users/:id/logins", async (req, res) => {
  if (!ownerLike(req)) return res.status(403).json({ error: "Only the Owner can see login history." });
  try {
    const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='users' AND id=?", [req.clinic, req.params.id]);
    if (!r.length) return res.status(404).json({ error: "User not found" });
    const u = parseRow(r[0]);
    const [rows] = await pool.query("SELECT DATE_FORMAT(ts,'%Y-%m-%d %H:%i:%s') AS ts,ip,ua,ok,reason FROM login_log WHERE clinic=? AND username=? ORDER BY id DESC LIMIT 50", [req.clinic, u.username]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/dept-schema", (req, res) => res.json(DEPT.DEPTS));
app.get("/api/sync/pulse", async (req, res) => {
  try {
    const [[t]] = await pool.query("SELECT UNIX_TIMESTAMP() AS n");
    const now = Number(t.n), since = Number(req.query.since) || 0;
    if (!since) return res.json({ now, changed: [] });
    const visibleStores = req.owner ? PULSE_STORES : PULSE_STORES.filter(store => SEC.canReadStore(req.user, store, req.clinicType));
    if (!visibleStores.length) return res.json({ now, changed: [] });
    const [rows] = await pool.query("SELECT store AS s, id AS i, UNIX_TIMESTAMP(updated_at) AS u FROM records WHERE clinic=? AND updated_at>=FROM_UNIXTIME(?) AND store IN (?) ORDER BY updated_at DESC LIMIT 60",
      [req.clinic, Math.max(0, since - 3), visibleStores]);
    res.json({ now, changed: rows.map(r => ({ s: r.s, i: r.i, u: Number(r.u) })), more: rows.length >= 60 });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/:store", async (req, res) => {
  if (!okStore(req, res)) return;
  if (!storeReadOk(req, req.params.store)) return res.json([]);
  if (!trashReadOk(req, res) || !patdocReadOk(req, res)) return;
  try { if (req.params.store === "tests") await autoDedupeTests(req.clinic);
    let rows = await loadStore(req.clinic, req.params.store);
    if (req.params.store === "hms" && !req.owner) rows = rows.filter(r => SEC.hmsKindOk(req.user, r && r.kind, "read", req.clinicType));
    rows = await scopeRows(req, req.params.store, rows);
    res.json(req.params.store === "users" ? rows.map(SEC.publicUser) : rows); }
  catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.get("/api/:store/:id", async (req, res) => {
  if (!okStore(req, res)) return;
  if (!storeReadOk(req, req.params.store)) return res.json(null);
  if (!trashReadOk(req, res) || !patdocReadOk(req, res)) return;
  try {
    const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, req.params.store, req.params.id]);
    let rec = rows.length ? parseRow(rows[0]) : null;
    if (rec && req.params.store === "hms" && !req.owner && !SEC.hmsKindOk(req.user, rec.kind, "read", req.clinicType)) rec = null;
    if (rec) { const one = await scopeRows(req, req.params.store, [rec]); rec = one.length ? one[0] : null; }
    res.json(req.params.store === "users" ? SEC.publicUser(rec) : rec);
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ===== Hospital modules (store "hms"): radiology / discharge summary / MAR / dispensing — server-side rules ===== */
const HMS_APPEND_ONLY = new Set(["mar_dose", "dispense", "io", "note"]);
const isYMD = x => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ""));
const HMS_STATUS = { radiology: ["Requested","Scheduled","Done","Reported","Verified","Cancelled"], discharge: ["Draft","Finalized"], mar_order: ["Active","Stopped"], mar_dose: ["Given","Held","Refused"], dispense: ["Dispensed"], io: ["Recorded"], careplan: ["Active","Resolved","Cancelled"], escalation: ["Open","Acknowledged"], note: ["Final"], stockadj: ["Pending","Applied","Cancelled"], sreturn: ["Pending","Applied","Cancelled"] };
DEPT.DEPTS.forEach(d => { HMS_STATUS["dept_" + d.key] = d.statuses; });
async function hmsPrepare(req, res, id, b) {
  const fail = (m, c) => { res.status(c || 400).json({ error: m }); return null; };
  if (!b || typeof b !== "object") return fail("Invalid record.");
  const kind = b.kind;
  if (!SEC.HMS_KINDS[kind]) return fail("Unknown record type.");
  if (!req.owner && !SEC.hmsKindOk(req.user, kind, "write", req.clinicType)) return fail("You do not have permission for this record type.", 403);
  if (HMS_STATUS[kind].indexOf(b.status) < 0) return fail("Invalid status.");
  if (kind.indexOf("dept_") !== 0 && ["stockadj", "sreturn"].indexOf(kind) < 0 && (!b.patientId || !b.patientName)) return fail("A patient is required.");
  { const sg = await scopeWriteGuard(req, kind.indexOf("dept_") === 0 || ["stockadj", "sreturn", "radiology"].indexOf(kind) >= 0 ? "" : b.admissionId); if (sg) return fail(sg.msg, sg.code); }
  const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='hms' AND id=?", [req.clinic, id]);
  let old = null; if (rows.length) { try { old = JSON.parse(rows[0].data); } catch (_) {} }
  if (old) {
    if (old.kind !== kind) return fail("Record type cannot be changed.", 409);
    if (HMS_APPEND_ONLY.has(kind)) return fail("This record is final and cannot be edited.", 409);
    if (old.locked && !req.owner) return fail("This record is verified/finalized and locked. Create a new record or ask the Owner.", 409);
  }
  const now = new Date().toISOString();
  if (kind === "radiology") {
    if (!String(b.study || "").trim() || !String(b.modality || "").trim()) return fail("Modality and study are required.");
    if (["Reported", "Verified"].indexOf(b.status) >= 0) {
      if (!req.owner && !SEC.canUser(req.user, "ultrasound", req.clinicType)) return fail("Only the radiology staff can report or verify.", 403);
      if (!String(b.findings || "").trim() || !String(b.impression || "").trim()) return fail("Findings and impression are required before reporting.");
    }
    if (b.status === "Verified" && (!old || old.status !== "Reported")) return fail("A report must be saved as Reported before it is verified.");
    if (b.status === "Verified" && old && old.reportedBy === req.user.username && !req.owner) return fail("A report must be verified by a different person than the one who reported it.", 403);
    if (b.status === "Reported") b.reportedBy = req.user.username, b.reportedAt = now;
    if (b.status === "Verified") { b.verifiedBy = req.user.username; b.verifiedAt = now; b.reportedBy = old.reportedBy; b.reportedAt = old.reportedAt; }
    b.locked = b.status === "Verified";
  } else if (kind === "discharge") {
    if (b.status === "Finalized" && (!String(b.diagnosis || "").trim() || !String(b.condition || "").trim())) return fail("Final diagnosis and condition at discharge are required to finalize.");
    b.locked = b.status === "Finalized";
    if (b.status === "Finalized") { b.finalizedBy = req.user.username; b.finalizedAt = now; }
  } else if (kind === "mar_order") {
    if (!String(b.drug || "").trim() || !String(b.dose || "").trim() || !String(b.route || "").trim() || !String(b.frequency || "").trim()) return fail("Drug, dose, route and frequency are required.");
    if (!b.admissionId) return fail("An admission is required.");
  } else if (kind === "mar_dose") {
    if (!b.orderId || !b.admissionId || !isYMD(b.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.time || ""))) return fail("A valid order, date and time are required.");
    if (b.status !== "Given" && !String(b.reason || "").trim()) return fail("A reason is required when a dose is held or refused.");
    const [adm] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='leads' AND id=?", [req.clinic, String(b.admissionId)]);
    let a = null; try { a = adm.length ? JSON.parse(adm[0].data) : null; } catch (_) {}
    if (!a || a._adm !== 1 || a.status !== "Admitted" || String(a.patientId) !== String(b.patientId)) return fail("Doses can only be recorded for a currently admitted patient.");
    const [ord] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='hms' AND id=?", [req.clinic, String(b.orderId)]);
    let o = null; try { o = ord.length ? JSON.parse(ord[0].data) : null; } catch (_) {}
    if (!o || o.kind !== "mar_order" || o.status !== "Active" || String(o.admissionId) !== String(b.admissionId)) return fail("This medication order is not active for this admission.");
    b.drug = o.drug; b.dose = o.dose; b.route = o.route; b.locked = true;
  } else if (kind === "io" || kind === "careplan" || kind === "escalation") {
    if (!b.admissionId) return fail("An admission is required.");
    const [adm] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='leads' AND id=?", [req.clinic, String(b.admissionId)]);
    let a = null; try { a = adm.length ? JSON.parse(adm[0].data) : null; } catch (_) {}
    if (!a || a._adm !== 1 || String(a.patientId) !== String(b.patientId)) return fail("Admission not found for this patient.");
    if (!old && a.status !== "Admitted") return fail("This patient is not currently admitted.");
    if (kind === "io") {
      if (["Intake", "Output"].indexOf(b.direction) < 0 || !String(b.type || "").trim()) return fail("Direction and type are required.");
      const ml = Number(b.ml); if (!(ml > 0 && ml <= 10000)) return fail("Amount must be between 1 and 10000 ml.");
      if (!isYMD(b.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.time || ""))) return fail("A valid date and time are required.");
      b.ml = ml; b.locked = true;
    } else if (kind === "careplan") {
      if (!String(b.problem || "").trim() || !String(b.goal || "").trim() || !String(b.interventions || "").trim()) return fail("Problem, goal and interventions are required.");
    } else {
      if (!String(b.reason || "").trim()) return fail("A reason is required.");
      if (["Urgent", "Critical"].indexOf(b.priority) < 0) return fail("Priority must be Urgent or Critical.");
      if (b.status === "Open") { if (old) return fail("An escalation cannot be re-opened.", 409); if (!req.owner && !SEC.canUser(req.user, "nursing", req.clinicType)) return fail("Only nursing staff can raise an escalation.", 403); }
      if (b.status === "Acknowledged") {
        if (!old || old.status !== "Open") return fail("Only an open escalation can be acknowledged.", 409);
        if (!req.owner && !SEC.canUser(req.user, "emr", req.clinicType)) return fail("Only a doctor can acknowledge an escalation.", 403);
        if (!String(b.ackNote || "").trim()) return fail("Please write what action was taken.");
        b.ackBy = req.user.username; b.ackAt = now; b.locked = true;
        b.reason = old.reason; b.priority = old.priority; b.raisedBy = old.raisedBy;
      } else b.raisedBy = req.user.username;
    }
  } else if (kind === "stockadj" || kind === "sreturn") {
    /* Pending -> Applied / Cancelled. Core fields badalne nahi dete; Applied/Cancelled lock ho jata hai. */
    if (old) {
      if (old.status !== "Pending") return fail("This entry is already " + old.status + " and cannot change.", 409);
      b = Object.assign({}, old, { status: b.status });
    } else {
      if (b.status !== "Pending") return fail("A new entry must start as Pending.");
      const reason = String(b.reason || "").trim().slice(0, 500);
      if (reason.length < 3) return fail("A reason is required.");
      if (kind === "stockadj") {
        const TYPES = ["Damaged", "Expired write-off", "Returned to supplier", "Count correction", "Lost / missing"];
        if (TYPES.indexOf(b.adjType) < 0) return fail("Invalid adjustment type.");
        const qty = Number(b.qty); if (!(qty > 0 && qty <= 1000000)) return fail("Quantity must be above zero.");
        const dir = b.adjType === "Count correction" && b.direction === "Increase" ? "Increase" : "Decrease";
        if (!b.productId || !String(b.productName || "").trim()) return fail("A medicine is required.");
        b = { kind, status: "Pending", adjType: b.adjType, direction: dir, qty, productId: String(b.productId), productName: String(b.productName).slice(0, 200), batch: String(b.batch || "").slice(0, 60), expiry: isYMD(b.expiry) ? b.expiry : "", reason };
      } else {
        if (!b.saleId || !Array.isArray(b.items) || !b.items.length || b.items.length > 100) return fail("A sale and at least one item are required.");
        const [sr] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='inventory' AND id=?", [req.clinic, String(b.saleId)]);
        let sale = null; try { sale = sr.length ? JSON.parse(sr[0].data) : null; } catch (_) {}
        if (!sale || sale.kind !== "sale") return fail("Sale not found.");
        const [prev] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='hms' AND id<>? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.kind'))='sreturn' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.saleId'))=?", [req.clinic, id, String(b.saleId)]);
        const used = {}; let prevRefund = 0;
        for (const r of prev) { let o = null; try { o = JSON.parse(r.data); } catch (_) {} if (!o || o.status === "Cancelled") continue; prevRefund += Number(o.refundAmount) || 0; (o.items || []).forEach(i => { used[i.productId] = (used[i.productId] || 0) + (Number(i.qty) || 0); }); }
        const items = []; let value = 0; const seen = {};
        for (const it of b.items) {
          const si = (sale.items || []).find(x => x.productId === it.productId); const q = Number(it.qty);
          if (!si || seen[it.productId]) return fail("Invalid or repeated item in the return.");
          seen[it.productId] = 1;
          if (!(q > 0)) return fail("Return quantity must be above zero.");
          const sold = Number(si.baseQty != null ? si.baseQty : si.qty) || 0;
          if (q + (used[it.productId] || 0) > sold + 1e-9) return fail("Cannot return more than was sold (" + si.name + ").");
          const unit = sold > 0 ? (Number(si.price) || 0) * (Number(si.qty) || 0) / sold : 0;
          value += unit * q; items.push({ productId: si.productId, name: String(si.name || "").slice(0, 200), qty: q });
        }
        const refund = Number(b.refundAmount) || 0;
        if (refund < 0 || refund > Math.round(value * 100) / 100 + 0.01) return fail("Refund cannot be more than the value of the returned items.");
        if (refund > 0 && !req.owner && ((req.user && req.user.denied) || []).indexOf("refund:billing") >= 0) return fail("You are not allowed to give refunds.", 403);
        b = { kind, status: "Pending", saleId: String(b.saleId), billNo: String(sale.billNo || ""), customerName: String(sale.customerName || ""), items, refundAmount: refund, reason };
      }
    }
    b.locked = b.status !== "Pending";
  } else if (kind === "note") {
    if (!req.owner && req.user.role === "nurse") return fail("Nurses cannot write doctor notes.", 403);
    const TYPES = ["SOAP Note", "Progress Note", "Doctor Round", "Follow-up Plan", "Referral", "Addendum"];
    if (TYPES.indexOf(b.noteType) < 0) return fail("Invalid note type.");
    const T = k => String(b[k] == null ? "" : b[k]).trim().slice(0, 4000);
    const clean = { kind, status: "Final", noteType: b.noteType, patientId: String(b.patientId), patientName: String(b.patientName), age: b.age == null ? "" : String(b.age).slice(0, 12), gender: String(b.gender || "").slice(0, 12),
      subjective: T("subjective"), objective: T("objective"), assessment: T("assessment"), plan: T("plan"), referTo: T("referTo"), referReason: T("referReason"), followUpDate: T("followUpDate"), addendumTo: T("addendumTo").slice(0, 80), admissionId: "" };
    if (["SOAP Note", "Progress Note", "Doctor Round"].indexOf(b.noteType) >= 0 && !clean.assessment && !clean.plan) return fail("Assessment or plan is required.");
    if (b.noteType === "Referral" && (!clean.referTo || !clean.referReason)) return fail("Referral needs who to refer to and the reason.");
    if (b.noteType === "Follow-up Plan" && !isYMD(clean.followUpDate)) return fail("A valid follow-up date is required.");
    if (clean.followUpDate && !isYMD(clean.followUpDate)) return fail("Follow-up date is invalid.");
    if (b.noteType === "Addendum") {
      if (!clean.addendumTo || !(clean.assessment || clean.plan || clean.subjective || clean.objective)) return fail("An addendum needs the original note and some text.");
      const [orig] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='hms' AND id=?", [req.clinic, clean.addendumTo]);
      let o = null; try { o = orig.length ? JSON.parse(orig[0].data) : null; } catch (_) {}
      if (!o || o.kind !== "note" || String(o.patientId) !== clean.patientId) return fail("Original note not found for this patient.");
    }
    if (b.admissionId) {
      const [adm] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='leads' AND id=?", [req.clinic, String(b.admissionId)]);
      let a = null; try { a = adm.length ? JSON.parse(adm[0].data) : null; } catch (_) {}
      if (!a || a._adm !== 1 || String(a.patientId) !== clean.patientId) return fail("Admission not found for this patient.");
      clean.admissionId = String(b.admissionId); clean.admissionNo = a.admissionNo || ""; clean.wardName = a.wardName || ""; clean.bedNo = a.bedNo || "";
    } else if (b.noteType === "Doctor Round") return fail("A doctor round must be linked to an admission.");
    clean.locked = true;
    b = clean;
  } else if (kind.indexOf("dept_") === 0) {
    const def = DEPT.byKey(kind.slice(5));
    const clean = Object.assign(DEPT.pick(def, b), { kind, status: b.status });
    if (def.patient !== "none") { clean.patientId = String(b.patientId || ""); clean.patientName = String(b.patientName || ""); clean.age = b.age == null ? "" : String(b.age).slice(0, 12); clean.gender = String(b.gender || "").slice(0, 12); }
    const err = DEPT.validate(def, clean, old, todayStr());
    if (err) return fail(err);
    if (def.unique && (!def.unique.statuses || def.unique.statuses.indexOf(clean.status) >= 0)) {
      const conds = def.unique.fields.map(f => "JSON_UNQUOTE(JSON_EXTRACT(data,'$." + f + "'))=?").join(" AND ");
      const [dup] = await pool.query("SELECT id,data FROM records WHERE clinic=? AND store='hms' AND id<>? AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.kind'))=? AND " + conds, [req.clinic, id, kind].concat(def.unique.fields.map(f => clean[f])));
      const clash = dup.some(r => { if (!def.unique.statuses) return true; try { return def.unique.statuses.indexOf(JSON.parse(r.data).status) >= 0; } catch (_) { return false; } });
      if (clash) return fail(def.unique.msg, 409);
    }
    clean.locked = def.lockOn.indexOf(clean.status) >= 0;
    b = clean;
  } else if (kind === "dispense") {
    if (!Array.isArray(b.items) || !b.items.length) return fail("Nothing to dispense.");
    for (const it of b.items) if (!it || !it.name || !(Number(it.qty) > 0) || !(Number(it.price) >= 0)) return fail("Each item needs a name, a quantity above zero and a valid price.");
    b.locked = true;
  }
  b.by = (old && old.by) || req.user.username; b.at = (old && old.at) || now; b.updatedBy = req.user.username; b.updatedAt = now;
  b.id = id;
  return b;
}

/* Lab reports: approved report lock + verify/approve rules (client ke saath server par bhi) */
async function labPrepare(req, res, id, b) {
  const fail = (m, c) => { res.status(c || 400).json({ error: m }); return null; };
  if (!b || typeof b !== "object") return fail("Invalid report.");
  const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='labreports' AND id=?", [req.clinic, id]);
  let old = null; if (rows.length) { try { old = JSON.parse(rows[0].data); } catch (_) {} }
  if (old && old.doctorApprovalStatus === "Approved" && !req.owner) return fail("This report is doctor-approved and locked. Only the Owner can change it.", 409);
  const now = new Date().toISOString();
  /* Verify / Doctor-approve ki ijazat (strict mode: Owner/Admin ya Lab Supervisor / "Verifier"; approval: Admin / Doctor / Approver). Default band — purana tareeqa chalta rahe. */
  if (!req.owner) {
    const cfg = await approvalCfg(req.clinic), u = req.user || {}, isAdm = u.role === "admin" && !u.custom;
    const canVerify = isAdm || u.role === "labsupervisor" || u.verifier === true, canApprove = isAdm || u.role === "doctor" || u.approver === true;
    const wasV = !!old && old.verificationStatus === "Verified", nowV = b.verificationStatus === "Verified";
    const wasA = !!old && old.doctorApprovalStatus === "Approved", nowA = b.doctorApprovalStatus === "Approved";
    if (cfg.strictVerify) {
      if (wasV !== nowV && !canVerify) return fail("Only a Lab Supervisor / Admin / assigned Verifier can verify or un-verify a report.", 403);
      if (wasA !== nowA && !canApprove) return fail("Only a Doctor / Admin / Approver can approve a report.", 403);
    }
  }
  if (old && old.verificationStatus === "Verified" && b.verificationStatus === "Verified") { b.verifiedBy = old.verifiedBy; b.verifiedAt = old.verifiedAt; }   /* verify karne wala client se badla nahi ja sakta */
  if (b.verificationStatus === "Verified" && (!old || old.verificationStatus !== "Verified")) { b.verifiedBy = req.user.username; b.verifiedAt = now; }
  if (b.doctorApprovalStatus === "Approved" && (!old || old.doctorApprovalStatus !== "Approved")) {
    if (b.verificationStatus !== "Verified") return fail("Results must be verified before doctor approval.");
    if (!String(b.approvedBy || "").trim()) return fail("The approving doctor's name is required.");
    b.approvedAt = now; b.approvedByUser = req.user.username;
  }
  if ((b.verificationStatus === "Verified" || b.doctorApprovalStatus === "Approved") && Array.isArray(b.criticalValues) && b.criticalValues.length && !String(b.criticalNotifiedTo || "").trim())
    return fail("This report has critical values; record who was informed before verifying or approving.");
  if (old && old.doctorApprovalStatus !== "Approved" && b.doctorApprovalStatus !== "Approved" && old.criticalNotifiedTo && !b.criticalNotifiedTo && Array.isArray(b.criticalValues) && b.criticalValues.length) b.criticalNotifiedTo = old.criticalNotifiedTo;
  return b;
}
/* ---- Ek naam = ek record: Lab / Ultrasound / Injection tests aur dawai ka naam dobara save nahi hota (server par, browser bypass nahi kar sakta) ---- */
const nameKey = s => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
function uniqKind(store, o) { return store === "tests" ? "tests" : (store === "inventory" && o && o.kind === "product") ? "product" : null; }
function uniqKey(kind, o) { return kind === "tests" ? String(o.type || "lab") + "|" + nameKey(o.name) : nameKey(o.name) + "|" + nameKey(o.company); }
async function uniqLoad(req, kind) {
  const sql = kind === "tests"
    ? "SELECT id, JSON_UNQUOTE(JSON_EXTRACT(data,'$.name')) AS n, JSON_UNQUOTE(JSON_EXTRACT(data,'$.type')) AS t FROM records WHERE clinic=? AND store='tests'"
    : "SELECT id, JSON_UNQUOTE(JSON_EXTRACT(data,'$.name')) AS n, JSON_UNQUOTE(JSON_EXTRACT(data,'$.company')) AS c FROM records WHERE clinic=? AND store='inventory' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.kind'))='product'";
  const [rows] = await pool.query(sql, [req.clinic]);
  const m = new Map();
  for (const r of rows) { const k = uniqKey(kind, kind === "tests" ? { type: r.t || "lab", name: r.n } : { name: r.n, company: r.c == null || r.c === "null" ? "" : r.c }); if (!m.has(k)) m.set(k, String(r.id)); }
  return m;
}
async function uniqGuard(req, store, obj, id) {
  const kind = uniqKind(store, obj); if (!kind || !obj || typeof obj !== "object") return null;
  if (!nameKey(obj.name)) return kind === "tests" ? "Test name is required." : "Medicine name is required.";
  const key = uniqKey(kind, obj);
  const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, store, String(id)]);
  if (r.length) { try { const old = JSON.parse(r[0].data); if ((old.kind === "product" || kind === "tests") && uniqKey(kind, old) === key) return null; } catch (_) {} }
  const m = await uniqLoad(req, kind), hit = m.get(key);
  if (hit && hit !== String(id)) return "'" + String(obj.name).trim() + "' is already in the list — the same name cannot be added again.";
  return null;
}
app.put("/api/:store", async (req, res) => {
  if (!okStore(req, res) || !storeWriteOk(req, res, req.params.store)) return;
  const id = recId(req.body);
  if (!id) return res.status(400).json({ error: "Record needs id or key" });
  if (req.params.store === "audit") {
    const body = Object.assign({}, req.body, { user: req.user.username, ts: new Date().toISOString() });
    try { await pool.query("INSERT IGNORE INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "audit", id, JSON.stringify(body)]); }
    catch (e) { if (e && e.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "Audit entries are append-only." }); throw e; }
    return res.json(body);
  }
  if (req.params.store === "counters") return res.status(403).json({ error: "Counters can only be changed through the sequence API." });
  try {
    if (req.params.store === "radimgdata") {
      const d = req.body && req.body.data, m = req.body && req.body.mime;
      if (typeof d !== "string" || !/^data:(image\/(jpeg|png)|application\/pdf);base64,/.test(d) || ["image/jpeg", "image/png", "application/pdf"].indexOf(m) < 0 || d.length > 3.6e6) return res.status(400).json({ error: "Only JPG/PNG images or PDF up to about 2.6 MB are allowed." });
    }
    const gErr = await actGuard(req, req.params.store, req.body); if (gErr) return res.status(403).json({ error: gErr });
    { const aErr = await approvalGuard(req, req.params.store, req.body); if (aErr) return res.status(403).json(aErr); }
    { const lErr = await leaveGuard(req, req.params.store, req.body); if (lErr) return res.status(403).json({ error: lErr }); }
    if (req.params.store === "inventory") { const iErr = await invGuard(req, req.body); if (iErr) return res.status(iErr.code || 400).json({ error: iErr.msg }); }
    if (req.params.store === "inventory") { const bErr = await invBranchPrep(req, req.body); if (bErr) return res.status(bErr.code || 400).json({ error: bErr.msg }); }
    { const uErr = await uniqGuard(req, req.params.store, req.body, id); if (uErr) return res.status(409).json({ error: uErr, code: "DUPLICATE" }); }
    if (req.params.store === "users" && !req.owner && req.body && String(req.body.role) === "owner") return res.status(403).json({ error: "Owner role can only be assigned by the software owner." });
    let body = req.params.store === "users" ? await prepUser(req.clinic, req.body) : req.body;
    let oldRec = null;
    const branchStore = req.maxBranches > 1 && (SCOPE.BRANCH_STORES.indexOf(req.params.store) >= 0 || (req.params.store === "hms" && body && !body.admissionId) || (req.params.store === "inventory" && body && SCOPE.INV_BRANCH_KINDS.indexOf(body.kind) >= 0));
    let branchOld = null;
    if (branchStore) {
      const [bo] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, req.params.store, id]);
      if (bo.length) { try { branchOld = JSON.parse(bo[0].data); } catch (_) {} }
      if (branchOld && !req.owner && !SCOPE.branchAllowed(req.user, branchOld)) return res.status(403).json({ error: "This record belongs to another branch." });
    }
    if (WH_STORES.has(req.params.store)) { const [orr] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, req.params.store, id]); if (orr.length) { try { oldRec = JSON.parse(orr[0].data); } catch (_) {} } }
    if (req.params.store === "leads" && !req.owner && SCOPE.isRestricted(req.user) && body && (body._adm === 1 || body._admBed === 1 || body._admWard === 1)) {
      const sc = await scopeCtx(req);
      const [lo] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='leads' AND id=?", [req.clinic, id]);
      let lold = null; try { lold = lo.length ? JSON.parse(lo[0].data) : null; } catch (_) {}
      const wOf = r => r ? (r._admWard === 1 ? String(r.id) : String(r.wardId || "")) : null;
      if (sc && (!sc.allowed.has(wOf(body)) || (lold && !sc.allowed.has(wOf(lold))))) return res.status(403).json({ error: "This ward / admission is outside your assigned ward / branch." });
    }
    if (req.params.store === "labreports") { body = await labPrepare(req, res, id, body); if (!body) return; }
    if (req.params.store === "hms") { body = await hmsPrepare(req, res, id, body); if (!body) return; }
    if (branchStore && body && typeof body === "object") {
      const names = (await loadBranches(req.clinic)).filter(b => b.active).map(b => b.name);
      body.branch = SCOPE.stampBranch(req.owner ? { role: "owner" } : req.user, req.get("x-branch"), names, branchOld);
      if (!branchOld && !req.owner && String(req.user.branch || "").trim() && !body.branch) return res.status(403).json({ error: "Your branch is not active. Contact the Owner." });
    }
    if (req.params.store === "nursing") {
      const n = body || {}, numeric = [["systolic",0,300],["diastolic",0,200],["pulse",0,300],["tempC",25,45],["respRate",0,100],["spo2",0,100],["bloodSugar",0,1000],["painScore",0,10]];
      if (!n.admissionId || !n.patientId || !/^\d{4}-\d{2}-\d{2}$/.test(String(n.date||"")) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(n.time||""))) return res.status(400).json({ error: "A valid admission, patient, date and time are required." });
      for (const [k,min,max] of numeric) if (n[k] !== null && n[k] !== undefined && n[k] !== "" && (!Number.isFinite(Number(n[k])) || Number(n[k]) < min || Number(n[k]) > max)) return res.status(400).json({ error: "Invalid nursing observation value: " + k });
      if ((n.systolic == null || n.systolic === "") !== (n.diastolic == null || n.diastolic === "")) return res.status(400).json({ error: "Both systolic and diastolic blood pressure values are required together." });
      { const sg = await scopeWriteGuard(req, n.admissionId); if (sg) return res.status(sg.code).json({ error: sg.msg }); }
      const [admissions] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='leads' AND id=?", [req.clinic, String(n.admissionId)]);
      let admission = null; try { admission = admissions.length ? JSON.parse(admissions[0].data) : null; } catch (_) {}
      if (!admission || admission._adm !== 1 || admission.status !== "Admitted" || String(admission.patientId) !== String(n.patientId)) return res.status(400).json({ error: "Nursing observations must be linked to a currently admitted patient." });
      const [existing] = await pool.query("SELECT id FROM records WHERE clinic=? AND store='nursing' AND id=?", [req.clinic, id]);
      if (existing.length) return res.status(409).json({ error: "Nursing observations are append-only; create a new observation instead." });
      body = Object.assign({}, n, { patientName: admission.patientName, admissionNo: admission.admissionNo, wardName: admission.wardName, bedNo: admission.bedNo, recordedBy: req.user.username, recordedAt: new Date().toISOString() });
    }
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)" + (req.params.store === "nursing" ? "" : " ON DUPLICATE KEY UPDATE data=VALUES(data)"),
      [req.clinic, req.params.store, id, JSON.stringify(body)]);
    if (req.params.store === "users") { dropUserCache(req.clinic); await logPermChange(req, body, body && body.__old); }
    if (WH_STORES.has(req.params.store)) await whDispatch(req.clinic, req.params.store, body, oldRec);
    res.json(req.params.store === "users" ? SEC.publicUser(body) : body);
  } catch (e) { res.status(e.status || 500).json({ error: errMsg(e) }); }
});
app.post("/api/:store/bulk", async (req, res) => {
  if (!okStore(req, res) || !storeWriteOk(req, res, req.params.store)) return;
  if (req.params.store === "hms" && !req.owner) return res.status(403).json({ error: "Hospital module records must be saved one at a time." });
  if (req.params.store === "labreports" && !req.owner) return res.status(403).json({ error: "Lab reports must be saved one at a time." });
  const arr = Array.isArray(req.body) ? req.body : [];
  if (req.params.store === "counters") return res.status(403).json({ error: "Counters can only be changed through the sequence API." });
  if (req.params.store === "nursing" && !req.owner) return res.status(403).json({ error: "Nursing observations must be created one at a time and cannot be bulk edited." });
  try {
    /* ek ek record ki jagah chhote chhote batch mein (tez + database par kam load) */
    let chunk = [], bytes = 0, saved = 0, skipped = 0;
    let uMap = null, uKind = null;   /* tests / dawai: same naam wale record chup-chaap skip (seed, import, common-tests ke liye) */
    const flush = async () => {
      if (!chunk.length) return;
      const sql = "INSERT " + (["audit","nursing"].includes(req.params.store) ? "IGNORE " : "") + "INTO records (clinic,store,id,data) VALUES " + chunk.map(() => "(?,?,?,?)").join(",") + (["audit","nursing"].includes(req.params.store) ? "" : " ON DUPLICATE KEY UPDATE data=VALUES(data)");
      await pool.query(sql, chunk.flatMap(r => [req.clinic, req.params.store, r.id, r.data]));
      saved += chunk.length; chunk = []; bytes = 0;
    };
    const bulkBranch = req.maxBranches > 1 && SCOPE.BRANCH_STORES.indexOf(req.params.store) >= 0;
    if (bulkBranch && !req.owner && String(req.user.branch || "").trim()) return res.status(403).json({ error: "Branch users must save records one at a time." });
    const bulkNames = bulkBranch ? (await loadBranches(req.clinic)).filter(b => b.active).map(b => b.name) : [];
    for (let obj of arr) {
      const id = recId(obj); if (!id) continue;
      { const k0 = uniqKind(req.params.store, obj);
        if (k0) {
          if (!uMap || uKind !== k0) { uKind = k0; uMap = await uniqLoad(req, k0); }
          if (!nameKey(obj.name)) { skipped++; continue; }
          const k = uniqKey(k0, obj), hit = uMap.get(k);
          if (hit && hit !== String(id)) { skipped++; continue; }
          uMap.set(k, String(id));
        } }
      if (bulkBranch && obj && typeof obj === "object" && !String(obj.branch || "").trim()) obj.branch = SCOPE.stampBranch(req.owner ? { role: "owner" } : req.user, req.get("x-branch"), bulkNames, null);
      { const gErr = await actGuard(req, req.params.store, obj); if (gErr) return res.status(403).json({ error: gErr }); }
      { const aErr = await approvalGuard(req, req.params.store, obj); if (aErr) return res.status(403).json(aErr); }
      { const lErr = await leaveGuard(req, req.params.store, obj); if (lErr) return res.status(403).json({ error: lErr }); }
      if (req.params.store === "inventory") { const iErr = await invGuard(req, obj); if (iErr) return res.status(iErr.code || 400).json({ error: iErr.msg }); }
      if (req.params.store === "inventory") { const bErr = await invBranchPrep(req, obj); if (bErr) return res.status(bErr.code || 400).json({ error: bErr.msg }); }
      if (req.params.store === "users" && !req.owner && obj && String(obj.role) === "owner") return res.status(403).json({ error: "Owner role can only be assigned by the software owner." });
      if (req.params.store === "users") obj = await prepUser(req.clinic, obj);
      if (req.params.store === "audit") obj = Object.assign({}, obj, { user: req.user.username, ts: new Date().toISOString() });
      const data = JSON.stringify(obj);
      chunk.push({ id, data }); bytes += data.length;
      if (chunk.length >= 100 || bytes > 1500000) await flush();
    }
    await flush();
    if (req.params.store === "users") dropUserCache(req.clinic);
    res.json({ saved, skipped });
  } catch (e) { res.status(e.status || 500).json({ error: errMsg(e) }); }
});
/* Purane duplicate tests ek click mein saaf: har (type + naam) ka sirf ek record rakhta hai (jis mein report format / qeemat / active ho) */
function dedupePick(rows) {
  const score = o => (Array.isArray(o.params) && o.params.length ? 4 : 0) + (Number(o.price) > 0 ? 2 : 0) + (o.active !== false ? 1 : 0);
  const groups = new Map();
  for (const o of rows) { const k = String(o.type || "lab") + "|" + nameKey(o.name); if (!nameKey(o.name)) continue; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); }
  const remove = []; let kept = 0;
  for (const g of groups.values()) {
    kept++; if (g.length < 2) continue;
    g.sort((a, b) => score(b) - score(a) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id)));
    for (const o of g.slice(1)) remove.push(String(o.id));
  }
  return { remove, kept };
}
/* Server khud duplicate tests saaf karta hai (har clinic ke liye 5 minute mein ek dafa, jab test list maangi jaye) — button dabane ki zaroorat nahi.
   Rule wahi: ek (type + naam) ka sirf ek test, jis mein report format/qeemat ho wo rakha jata hai. */
var AUTO_DD = new Map();
async function autoDedupeTests(clinic) {
  try {
    const last = AUTO_DD.get(clinic) || 0; if (Date.now() - last < 300000) return 0;
    AUTO_DD.set(clinic, Date.now());
    const [rows] = await pool.query("SELECT id, data FROM records WHERE clinic=? AND store='tests'", [clinic]);
    const list = []; for (const r of rows) { try { const o = JSON.parse(r.data); o.id = String(r.id); list.push(o); } catch (_) {} }
    const { remove } = dedupePick(list); if (!remove.length) return 0;
    for (let i = 0; i < remove.length; i += 200) { const part = remove.slice(i, i + 200); await pool.query("DELETE FROM records WHERE clinic=? AND store='tests' AND id IN (" + part.map(() => "?").join(",") + ")", [clinic].concat(part)); }
    try { await auditSrv(clinic, "system", "DEDUPE_TESTS_AUTO", "tests", "Removed " + remove.length + " duplicate tests automatically"); } catch (_) {}
    try { if (typeof storeCache !== "undefined" && storeCache.delete) storeCache.delete(clinic + "|tests"); } catch (_) {}
    return remove.length;
  } catch (e) { return 0; }
}
app.post("/api/tests/dedupe", async (req, res) => {
  try {
    if (!okStore(req, res) || !storeWriteOk(req, res, "tests")) return;
    if (!req.owner && !SEC.canUser(req.user, "delete", req.clinicType)) return res.status(403).json({ error: "You do not have permission to delete." });
    if (!req.owner && SEC.actDenied(req.user, "tests", "delete", req.clinicType)) return res.status(403).json({ error: "You do not have permission to delete records here." });
    const type = req.body && ["lab", "ultrasound", "injection"].indexOf(req.body.type) >= 0 ? req.body.type : "";
    const [rows] = await pool.query("SELECT id, data FROM records WHERE clinic=? AND store='tests'", [req.clinic]);
    const list = []; for (const r of rows) { try { const o = JSON.parse(r.data); o.id = String(r.id); if (!type || String(o.type || "lab") === type) list.push(o); } catch (_) {} }
    const { remove, kept } = dedupePick(list);
    if (req.body && req.body.dryRun) return res.json({ duplicates: remove.length, kept });
    for (let i = 0; i < remove.length; i += 200) {
      const part = remove.slice(i, i + 200);
      await pool.query("DELETE FROM records WHERE clinic=? AND store='tests' AND id IN (" + part.map(() => "?").join(",") + ")", [req.clinic].concat(part));
    }
    if (remove.length) await auditSrv(req.clinic, (req.user && req.user.username) || "owner", "DEDUPE_TESTS", "tests", "Removed " + remove.length + " duplicate " + (type || "all") + " tests, kept " + kept);
    res.json({ removed: remove.length, kept });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* ---- MANZOORI (supervisor override): bara refund / discount ke liye Admin ya "Approver" ka password ---- */
const apprCache = new Map();
async function approvalCfg(code) {
  const hit = apprCache.get(code); if (hit && Date.now() - hit.at < 30000) return hit.cfg;
  let cfg = { refundAbove: null, discountPct: null, strictVerify: false };
  try {
    const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='settings' AND id='app'", [code]);
    const a = r.length ? (JSON.parse(r[0].data).approvals || {}) : {};
    const num = v => (v === null || v === undefined || v === "" || !isFinite(Number(v)) || Number(v) < 0) ? null : Number(v);
    cfg = { refundAbove: num(a.refundAbove), discountPct: num(a.discountPct), strictVerify: a.strictVerify === true };
  } catch (_) {}
  apprCache.set(code, { at: Date.now(), cfg }); return cfg;
}
const isApprover = u => !!u && u.active !== false && u.status !== "Suspended" && u.status !== "Archived" && ((u.role === "admin" && !u.custom) || u.approver === true);
function approvalNeed(cfg, store, rec, old) {
  const n = x => Number(x) || 0;
  if (store === "payments" && rec.kind === "refund") {
    if (cfg.refundAbove === null) return null;
    if (old && old.kind === "refund" && n(old.amount) === n(rec.amount)) return null;
    return n(rec.amount) > cfg.refundAbove ? { kind: "refund", amount: n(rec.amount) } : null;
  }
  if (store === "visits" && rec.discount !== undefined) {
    if (cfg.discountPct === null) return null;
    const d = n(rec.discount); if (d <= n(old && old.discount)) return null;
    const gross = n(rec.subTotal) || (n(rec.total) + d);
    return gross > 0 && d * 100 / gross > cfg.discountPct + 1e-9 ? { kind: "discount", amount: d } : null;
  }
  if (store === "leads" && rec._adm === 1 && rec.discount !== undefined) {       /* admission (IPD) discount: gross = room x days + other charges */
    if (cfg.discountPct === null) return null;
    const d = n(rec.discount); if (d <= n(old && old.discount)) return null;
    const s = String(rec.admitDate || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
    const e = rec.status === "Discharged" ? (String(rec.dischargeDate || "").slice(0, 10) || new Date().toISOString().slice(0, 10)) : new Date().toISOString().slice(0, 10);
    const days = Math.max(1, Math.floor((Date.parse(e + "T00:00:00Z") - Date.parse(s + "T00:00:00Z")) / 86400000) + 1 || 1);
    const gross = days * n(rec.roomRate) + n(rec.otherCharges);
    return gross > 0 && d * 100 / gross > cfg.discountPct + 1e-9 ? { kind: "discount", amount: d } : null;
  }
  return null;
}
/* returns null (ok) or { error, code, approval } ; rec ko badal deta hai (approvalToken hatata, approvedBy lagata) */
async function approvalGuard(req, store, rec) {
  if (!rec || typeof rec !== "object") return null;
  const token = rec.approvalToken; delete rec.approvalToken;
  if (!(store === "payments" && rec.kind === "refund") && !(store === "visits") && !(store === "leads" && rec._adm === 1)) return null;
  const id = recId(rec); let old = null;
  if (id) { const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, store, id]); if (r.length) { try { old = JSON.parse(r[0].data); } catch (_) {} } }
  if (old && old.approvedBy) rec.approvedBy = old.approvedBy; else delete rec.approvedBy;     /* approvedBy sirf server lagata hai */
  delete rec.approvedVia;
  const cfg = await approvalCfg(req.clinic), need = approvalNeed(cfg, store, rec, old);
  if (!need) return null;
  if (req.owner) { rec.approvedBy = "owner"; rec.approvedVia = "owner"; return null; }
  if (isApprover(req.user)) { rec.approvedBy = req.user.username; rec.approvedVia = "self"; return null; }
  const t = token ? SEC.verifyToken(String(token), SESSION_SECRET) : null;
  if (t && t.ap === 1 && t.c === req.clinic && t.k === need.kind && Number(t.m) + 0.001 >= need.amount && t.r === String(req.user && req.user.id)) { rec.approvedBy = String(t.n); rec.approvedVia = "override"; return null; }
  return { error: "Manager approval is required for this " + need.kind + " (" + need.amount + ").", code: "NEEDS_APPROVAL", approval: need };
}
/* ===== LEAVE GUARD: staff ki chhutti (store "attendance", kind "leave") — manzoori sirf Owner / Admin / Approver; balance + overlap server par check ===== */
/* LEAVE-BEGIN */
const LEAVE_TYPES = ["Annual", "Sick", "Casual", "Unpaid"], LEAVE_QUOTA = { Annual: 14, Sick: 10, Casual: 10 };
async function leaveRows(clinic) {
  const [rows] = await pool.query("SELECT id, data FROM records WHERE clinic=? AND store='attendance' AND id LIKE 'lv\\_%'", [clinic]);
  const out = []; for (const r of rows) { try { const o = JSON.parse(r.data); o.id = String(r.id); if (o.kind === "leave") out.push(o); } catch (_) {} } return out;
}
async function leaveGuard(req, store, rec) {
  if (store !== "attendance" || !rec || typeof rec !== "object") return null;
  const canDecide = !!req.owner || isApprover(req.user);
  if (recId(rec) === "cfg_leave") { if (!canDecide) return "Only the owner, an admin or an approver can change leave quotas."; LEAVE_TYPES.forEach(k => { if (k !== "Unpaid") { const q = Number(rec[k]); rec[k] = q >= 0 && q <= 366 ? Math.floor(q) : LEAVE_QUOTA[k]; } }); return null; }
  if (rec.leaveId) {   /* chhutti ke din ki attendance: sirf approver, aur chhutti Approved ho */
    if (!canDecide) return "Only an approver can mark approved leave days.";
    const [r] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, "attendance", String(rec.leaveId)]);
    let lv = null; if (r.length) { try { lv = JSON.parse(r[0].data); } catch (_) {} }
    if (!lv || lv.kind !== "leave" || lv.status !== "Approved") return "This leave is not approved.";
    return null;
  }
  if (rec.kind !== "leave") return null;
  const id = recId(rec); if (!id || !/^lv_/.test(String(id))) return "Invalid leave record.";
  const all = await leaveRows(req.clinic), old = all.find(x => x.id === String(id)) || null;
  if (old && old.status !== "Pending" && !req.owner) return "A decided leave can only be changed by the owner.";
  if (old) { ["staffId", "staffName", "type", "from", "to", "days", "createdAt", "createdBy"].forEach(k => { rec[k] = old[k]; }); }
  const dt = /^\d{4}-\d{2}-\d{2}$/, d1 = String(rec.from || ""), d2 = String(rec.to || "");
  if (!rec.staffId || LEAVE_TYPES.indexOf(rec.type) < 0 || !dt.test(d1) || !dt.test(d2) || d1 > d2) return "Leave needs a staff member, a valid type and dates (from <= to).";
  const span = Math.round((Date.parse(d2) - Date.parse(d1)) / 86400000) + 1;
  rec.days = Math.floor(Number(rec.days));
  if (!(rec.days >= 1) || rec.days > span || span > 60) return "Leave days must be between 1 and the date range (max 60).";
  const st = ["Pending", "Approved", "Rejected", "Cancelled"].indexOf(rec.status) >= 0 ? rec.status : "Pending";
  rec.status = st;
  for (const k of ["decidedBy", "decidedAt"]) { if (old && old[k]) rec[k] = old[k]; else delete rec[k]; }   /* sirf server lagata hai */
  if (!old) {
    if (!canDecide && st !== "Pending") return "A new leave request must be Pending.";
    if (all.some(x => x.staffId === rec.staffId && (x.status === "Pending" || x.status === "Approved") && !(d2 < x.from || d1 > x.to))) return "This staff member already has leave in these dates.";
  } else if (st !== old.status) {
    if (st === "Cancelled") { if (old.status !== "Pending") return "Only a pending request can be cancelled."; }
    else if (st === "Approved" || st === "Rejected") { if (!canDecide) return "Only the owner, an admin or an approver can approve or reject leave."; if (old.status !== "Pending" && !req.owner) return "Already decided."; }
    else if (!req.owner) return "Invalid leave status change.";
  }
  if (st === "Approved" && (!old || old.status !== "Approved")) {
    if (!canDecide) return "Only the owner, an admin or an approver can approve leave.";
    if (rec.type !== "Unpaid") {
      let quota = LEAVE_QUOTA[rec.type];
      const [c] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, "attendance", "cfg_leave"]);
      if (c.length) { try { const q = Number(JSON.parse(c[0].data)[rec.type]); if (q >= 0) quota = q; } catch (_) {} }
      const yr = d1.slice(0, 4), used = all.filter(x => x.id !== String(id) && x.staffId === rec.staffId && x.type === rec.type && x.status === "Approved" && String(x.from).slice(0, 4) === yr).reduce((t, x) => t + (Number(x.days) || 0), 0);
      if (used + rec.days > quota) return "Leave balance is not enough: " + rec.type + " quota " + quota + ", used " + used + ", requested " + rec.days + ".";
    }
  }
  if ((st === "Approved" || st === "Rejected") && (!old || old.status !== st)) { rec.decidedBy = req.owner ? "owner" : req.user.username; rec.decidedAt = new Date().toISOString(); }
  return null;
}
/* LEAVE-END */
app.post("/api/approvals/grant", async (req, res) => {
  try {
    if (req.owner || !req.user) return res.status(400).json({ error: "Approval is for clinic users." });
    const b = req.body || {}, kind = b.kind === "discount" ? "discount" : b.kind === "refund" ? "refund" : "", amount = Number(b.amount) || 0;
    if (!kind || !(amount > 0)) return res.status(400).json({ error: "Invalid approval request." });
    const lk = "apr|" + req.clinic + "|" + String(req.user.id), ik = "i|" + clientIp(req);
    const wait = Math.max(await loginLimiter.blocked(lk), await ipLimiter.blocked(ik));
    if (wait) return res.status(429).json({ error: "Too many wrong attempts. Try again after " + Math.max(1, Math.ceil(wait / 60000)) + " minute(s)." });
    const users = await loadStore(req.clinic, "users"), un = String(b.username || "").trim().toLowerCase();
    const a = users.find(x => String(x.username || "").toLowerCase() === un);
    const good = await SEC.verifyPassword(String(b.password == null ? "" : b.password), a && a.password ? a.password : DUMMY_HASH);
    const bad = async why => { await loginLimiter.fail(lk); await ipLimiter.fail(ik); await logLogin(req, req.clinic, un, false, why); return res.status(401).json({ error: "Approver username ya password galat hai." }); };
    if (!a || !a.password || !good) return bad("approval-bad");
    if (!isApprover(a)) return res.status(403).json({ error: "This user cannot approve refunds or discounts." });
    if (String(a.id) === String(req.user.id)) return res.status(403).json({ error: "You cannot approve your own request — ask another approver." });
    if (mfaOn(a)) {
      const fresh = await freshUser(req.clinic, a.id);
      if (!b.code || !mfaCheckCode(fresh, String(b.code).trim())) return res.status(401).json({ error: "Approver's authenticator code is needed and must be correct.", code: "NEEDCODE" });
      await saveUserRec(req.clinic, fresh);
    }
    await loginLimiter.ok(lk);
    const token = SEC.signToken({ c: req.clinic, ap: 1, k: kind, m: amount, r: String(req.user.id), n: a.username }, SESSION_SECRET, 300);
    await auditSrv(req.clinic, req.user.username, "APPROVAL_GRANT", a.id, kind + " " + amount + " approved by " + a.username + " for " + req.user.username + (b.ref ? " (" + String(b.ref).slice(0, 60) + ")" : ""));
    res.json({ token, approver: a.username, expiresIn: 300 });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
/* ---- Branch stock transfer: Main <-> branch <-> branch. Server hi donon taraf ka stock badalta hai (ek hi jagah, ek hi record) ---- */
app.post("/api/inventory/transfer", async (req, res) => {
  try {
    if (!okStore(req, res) || !storeWriteOk(req, res, "inventory")) return;
    if (!(req.maxBranches > 1)) return res.status(400).json({ error: "Branches are not enabled for this clinic." });
    const b = req.body || {}, qty = Number(b.qty);
    if (!b.productId || !(qty > 0)) return res.status(400).json({ error: "Medicine and a quantity above zero are required." });
    const names = (await loadBranches(req.clinic)).filter(x => x.active).map(x => x.name);
    const canon = n => { const s = String(n == null ? "" : n).trim(); if (!s || s === "__main") return ""; return names.find(x => SCOPE.sameBranch(x, s)) || null; };
    const from = canon(b.from), to = canon(b.to);
    if (from === null || to === null) return res.status(400).json({ error: "Unknown branch." });
    if (from === to) return res.status(400).json({ error: "Source and destination must be different." });
    const mine = !req.owner ? String(req.user.branch || "").trim() : "";
    if (mine) { if (!SCOPE.sameBranch(from, mine)) return res.status(403).json({ error: "You can only send stock out of your own branch." }); if (!to) return res.status(403).json({ error: "Only the Owner / admin can move stock back to Main." }); }
    const [rows] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='inventory' AND id=?", [req.clinic, String(b.productId)]);
    let p = null; try { p = rows.length ? JSON.parse(rows[0].data) : null; } catch (_) {}
    if (!p || p.kind !== "product") return res.status(404).json({ error: "Medicine not found." });
    const mainList = () => Array.isArray(p.batches) && p.batches.length ? cleanBatches(p.batches) : (Number(p.stock) > 0 ? cleanBatches([{ batch: p.batch, expiry: p.expiry, qty: p.stock }]) : []);
    const bs = p.bstock && typeof p.bstock === "object" ? p.bstock : (p.bstock = {});
    const get = n => n ? cleanBatches(bs[n]) : mainList();
    const setL = (n, list) => { list = list.filter(x => x.qty > 0).sort((a, c) => (a.expiry || "9999").localeCompare(c.expiry || "9999"));
      if (n) bs[n] = list; else { p.batches = list; p.stock = batchSum(list); p.batch = list[0] ? list[0].batch : ""; p.expiry = list[0] ? list[0].expiry : ""; } };
    const batch = String(b.batch || ""), expiry = String(b.expiry || "");
    const src = get(from), hit = src.find(x => x.batch === batch && x.expiry === expiry);
    if (!hit || hit.qty < qty) return res.status(400).json({ error: "Not enough stock in the source (available " + (hit ? hit.qty : 0) + ")." });
    hit.qty -= qty; setL(from, src);
    const dst = get(to), d = dst.find(x => x.batch === batch && x.expiry === expiry);
    if (d) d.qty += qty; else dst.push({ batch, expiry, qty });
    setL(to, dst); p.updatedAt = new Date().toISOString();
    const id = "xfer_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const rec = { id, kind: "stocktransfer", productId: String(p.id), productName: p.name || "", from, to, batch, expiry, qty, by: req.owner ? "owner" : req.user.username, date: new Date().toISOString().slice(0, 10), ts: new Date().toISOString() };
    await pool.query("UPDATE records SET data=? WHERE clinic=? AND store='inventory' AND id=?", [JSON.stringify(p), req.clinic, String(p.id)]);
    await pool.query("INSERT INTO records (clinic,store,id,data) VALUES (?,?,?,?)", [req.clinic, "inventory", id, JSON.stringify(rec)]);
    try { await auditSrv(req.clinic, rec.by, "STOCK_TRANSFER", p.id, p.name + " x" + qty + " : " + (from || "Main") + " → " + (to || "Main")); } catch (_) {}
    res.json({ ok: true, product: p, transfer: rec });
  } catch (e) { res.status(e.status || 500).json({ error: errMsg(e) }); }
});
app.delete("/api/:store/:id", async (req, res) => {
  if (!okStore(req, res) || !storeWriteOk(req, res, req.params.store)) return;
  if (req.params.store === "hms" && !req.owner) return res.status(403).json({ error: "Hospital records cannot be deleted. Cancel or correct them instead." });
  if (req.params.store === "labreports" && !req.owner) {
    const [lr] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='labreports' AND id=?", [req.clinic, req.params.id]);
    let o = null; try { o = lr.length ? JSON.parse(lr[0].data) : null; } catch (_) {}
    if (o && o.doctorApprovalStatus === "Approved") return res.status(409).json({ error: "An approved lab report cannot be deleted." });
  }
  if (["audit","counters","nursing"].includes(req.params.store)) return res.status(403).json({ error: "This store is append-only or server-managed." });
  if (!req.owner && SEC.actDenied(req.user, req.params.store, "delete", req.clinicType)) return res.status(403).json({ error: "You do not have permission to delete records here." });
  if (!req.owner && DELETE_NEEDS_PERM.has(req.params.store) && !SEC.canUser(req.user, "delete", req.clinicType))
    return res.status(403).json({ error: "You do not have permission to delete." });
  try {
    if (req.params.store === "users" && req.params.id === ADMIN_ID) return res.json({ ok: true });
    if ((SCOPE.BRANCH_STORES.indexOf(req.params.store) >= 0 || req.params.store === "inventory") && !req.owner && String(req.user.branch || "").trim()) {
      const [br2] = await pool.query("SELECT data FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, req.params.store, req.params.id]);
      if (br2.length) { const r2 = parseRow(br2[0]); if (SCOPE.branchScoped(req.params.store, r2) && !SCOPE.branchAllowed(req.user, r2)) return res.status(403).json({ error: "This record belongs to another branch." }); }
    }
    if (req.params.store === "leads" && !req.owner && SCOPE.isRestricted(req.user)) {
      const [dr] = await pool.query("SELECT data FROM records WHERE clinic=? AND store='leads' AND id=?", [req.clinic, req.params.id]);
      if (dr.length) { const one = await scopeRows(req, "leads", [parseRow(dr[0])]); if (!one.length) return res.status(403).json({ error: "This record is outside your assigned ward / branch." }); }
    }
    await pool.query("DELETE FROM records WHERE clinic=? AND store=? AND id=?", [req.clinic, req.params.store, req.params.id]);
    if (req.params.store === "users") dropUserCache(req.clinic);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});
app.delete("/api/:store", async (req, res) => {
  if (!okStore(req, res)) return;
  if (["audit","counters","nursing"].includes(req.params.store)) return res.status(403).json({ error: "This store is append-only or server-managed." });
  /* poora store khali karna: sirf owner, ya aisa admin jis ke paas Backup + Delete dono ijazat hon */
  if (!req.owner && !(SEC.canUser(req.user, "backup", req.clinicType) && SEC.canUser(req.user, "delete", req.clinicType)))
    return res.status(403).json({ error: "You do not have permission to erase all data." });
  try {
    if (req.params.store === "users")
      await pool.query("DELETE FROM records WHERE clinic=? AND store='users' AND id<>?", [req.clinic, ADMIN_ID]);
    else
      await pool.query("DELETE FROM records WHERE clinic=? AND store=?", [req.clinic, req.params.store]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: errMsg(e) }); }
});

/* ---------- error safety: bura/bada request server ko girata nahi ---------- */
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const tooBig = err && err.type === "entity.too.large";
  res.status(tooBig ? 413 : (err && err.status) || 500).json({ error: tooBig ? "Data is too large (more than 25MB)" : errMsg(err) });
});
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", errMsg(e)));
process.on("uncaughtException", (e) => console.error("uncaughtException:", errMsg(e)));

/* ---------- start ---------- */
if (IS_VERCEL || require.main !== module) {
  module.exports = app;            /* Vercel / serverless: app export, DB pehli request par connect hogi */
} else {
  (async () => {
    try {
      if (!SECRET_OK) {
        console.error("\n SECURITY SETUP ZAROORI: config.json mein 'masterKey' (8+ harf) ya 'sessionSecret' (32+ harf) nahi hai.");
        console.error(" Ye command chalayen:  npm run security:secrets   (khud strong keys bana kar config.json mein likh deta hai)\n");
        process.exit(1);
      }
      await initDB();
      if (String(pick("AUTO_BACKUP", "autoBackup", "on")) !== "off") {
        const tick = async () => { try { await runScheduledBackups(); } catch (e) { console.error("auto-backup failed:", errMsg(e)); } };
        setTimeout(tick, 120000); setInterval(tick, 3600000);
      }
      setInterval(() => { runTrialMail().catch(e => console.error("trial mail:", errMsg(e))); }, 3600000);
      app.listen(PORT, () => {
        console.log("==================================================");
        console.log(" ZainMed (Multi-Clinic) server RUNNING");
        console.log(" Frontend     : http://localhost:" + PORT + "/");
        console.log(" Master panel : http://localhost:" + PORT + "/master.html");
        console.log(" Database     : MySQL -> " + DB.database);
        console.log(" AI Agent     : " + (GEMINI_KEY ? "Gemini (" + GEMINI_MODEL + ")" : CLAUDE_KEY ? "Claude (" + CLAUDE_MODEL + ")" : "OFFLINE mode (no AI key set)"));
        if (WEAK_MASTER) console.log(" WARNING      : masterKey kamzor/khali hai => Owner panel BAND. 'npm run security:secrets' chalayen.");
        console.log(" Software developed by " + DEV_CONTACT);
        console.log("==================================================");
      });
    } catch (e) {
      console.error("DB CONNECTION FAILED:", e.message);
      console.error("Check karein: MySQL running hai? config.json / server.js mein DB user/password sahi hai?");
      process.exit(1);
    }
  })();
}
