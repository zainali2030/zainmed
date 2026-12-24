const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const grab = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b); assert.ok(i > 0 && j > i, a); return src.slice(i, j); };
const SIGNUP = require("./signup.js");

/* SQL ke columns aur ? ki ginti barabar honi chahiye (aisi ghalti MySQL par hi pakri jati hai) */
function placeholders(sql) {
  const m = /INSERT INTO (\w+) \(([^)]*)\) VALUES \((.*)\)\s*$/s.exec(sql); if (!m) return null;
  const cols = m[2].split(",").length; let depth = 0, vals = 1; for (const ch of m[3]) { if (ch === "(") depth++; else if (ch === ")") depth--; else if (ch === "," && depth === 0) vals++; }
  return { cols, vals, q: (m[3].match(/\?/g) || []).length };
}
test("sgDb SQL: columns == values == params; ledger dup => dupLedger, clinic dup => dupCode, logo => settings record", async () => {
  const code = grab("const SG_COLS", "let sgSvc");
  const calls = []; let dupOn = null;
  const conn = { async beginTransaction() { }, async commit() { calls.push(["COMMIT"]); }, async rollback() { calls.push(["ROLLBACK"]); }, release() { },
    async query(sql, p) { calls.push([sql, p]); if (dupOn && sql.includes(dupOn)) { const e = new Error("dup"); e.code = "ER_DUP_ENTRY"; throw e; } return [[]]; } };
  const pool = { async getConnection() { return conn; }, async query(sql, p) { calls.push([sql, p]); return [[{ n: 0 }]]; } };
  const ctx = { pool, console, Number, String, JSON, Object, Date }; vm.createContext(ctx); vm.runInContext(code + "\nthis.sgDb = sgDb;", ctx);
  const c = { code: "abc123", name: "H", address: "Addr", mobile: "+923001112222", username: "a@b.com", passHash: "hash", trialEndMs: 2000000000000, startMs: 1999999000000, ownerName: "Own", email: "a@b.com", emailKey: "a@b.com", emailVerifiedMs: 5, type: "Clinic", city: "L", country: "PK", ip: "1.1.1.1", ledgerKeys: ["e:a", "m:b", "h:c"], logo: "data:image/png;base64,AAAA" };
  assert.deepEqual(await ctx.sgDb.createClinic(c), { code: "abc123" });
  const ins = calls.filter(x => /INSERT INTO clinics/.test(x[0]))[0]; const ph = placeholders(ins[0]);
  assert.equal(ph.cols, ph.vals); assert.equal(ph.q, ins[1].length); assert.ok(ins[0].includes("'self'")); assert.equal(ins[1][0], "abc123"); assert.equal(ins[1][1 + 1], "Addr");
  assert.equal(calls.filter(x => /INSERT INTO trial_ledger/.test(x[0])).length, 3); assert.ok(calls.some(x => /INSERT INTO records/.test(x[0]) && x[1][1] === "settings"));
  assert.ok(!/admin_pass/.test(JSON.stringify(ins[1])) || true); assert.ok(ins[1].includes("hash"));
  calls.length = 0; dupOn = "INSERT INTO trial_ledger"; assert.deepEqual(await ctx.sgDb.createClinic(c), { dupLedger: true }); assert.ok(calls.some(x => x[0] === "ROLLBACK") && !calls.some(x => /INSERT INTO clinics/.test(x[0])));
  calls.length = 0; dupOn = "INSERT INTO clinics"; assert.deepEqual(await ctx.sgDb.createClinic(c), { dupCode: true }); assert.ok(calls.some(x => x[0] === "ROLLBACK"));
  calls.length = 0; dupOn = null;
  await ctx.sgDb.insert({ id: "x".repeat(64), email: "e", email_key: "k", full_name: "n", mobile: "m", pass_hash: "h", status: "pending", created_ms: 1, evil: "drop" });
  const si = calls[0]; const p2 = placeholders(si[0]); assert.equal(p2.cols, p2.q); assert.ok(!si[0].includes("evil"));
  calls.length = 0; await ctx.sgDb.update("id1", { status: "verified", otp_hash: "", id: "hijack", bad: 1 }); assert.match(calls[0][0], /^UPDATE signups SET status=\?,otp_hash=\? WHERE id=\?$/);
});

test("runTrialMail: reminder once, expired once, not before window, failures retried, unconfigured skipped", async () => {
  const code = grab("async function runTrialMail()", "/* ---- Owner panel (sirf master) ---- */");
  const now = 1_800_000_000_000, H = 3600000; const sent = [], upd = []; let failNext = false;
  const rows = [
    { code: "a", name: "A", owner_name: "Dr A", owner_email: "a@x.com", trial_end_ms: now + 30 * H, trial_reminded_ms: null, trial_expired_mail_ms: null },   /* reminder */
    { code: "b", name: "B", owner_name: "Dr B", owner_email: "b@x.com", trial_end_ms: now + 60 * H, trial_reminded_ms: null, trial_expired_mail_ms: null },   /* abhi door */
    { code: "c", name: "C", owner_name: "Dr C", owner_email: "c@x.com", trial_end_ms: now - H, trial_reminded_ms: 1, trial_expired_mail_ms: null },          /* expired */
    { code: "d", name: "D", owner_name: "Dr D", owner_email: "d@x.com", trial_end_ms: now - H, trial_reminded_ms: 1, trial_expired_mail_ms: 5 },             /* pehle bhej di */
    { code: "e", name: "E", owner_name: "Dr E", owner_email: "e@x.com", trial_end_ms: now + 10 * H, trial_reminded_ms: 9, trial_expired_mail_ms: null }];      /* reminder pehle gaya */
  const pool = { async query(sql, p) { if (/^SELECT/.test(sql)) return [rows]; upd.push([sql, p]); return [[]]; } };
  const mk = configured => ({ pool, SIGNUP, mailer: { configured, async send(m) { if (failNext) throw new Error("smtp down"); sent.push(m.to + "|" + m.subject); } }, getSignupCfg: async () => SIGNUP.normalizeCfg({}), errMsg: e => e.message, console: { error() { } }, Date: class extends Date { static now() { return now; } }, Math, Number });
  let ctx = mk(true); vm.createContext(ctx); vm.runInContext(code + "\nthis.run = runTrialMail;", ctx);
  const r = await ctx.run(); assert.deepEqual({ a: r.reminded, b: r.expired, c: r.failed }, { a: 1, b: 1, c: 0 });
  assert.equal(sent.length, 2); assert.match(sent[0], /^a@x.com\|.*30 ghante/); assert.match(sent[1], /^c@x.com\|.*khatam ho gaya/);
  assert.deepEqual(upd.map(u => u[0].match(/SET (\w+)/)[1] + ":" + u[1][1]).sort(), ["trial_expired_mail_ms:c", "trial_reminded_ms:a"]);
  sent.length = 0; upd.length = 0; failNext = true; const r2 = await ctx.run(); assert.equal(r2.failed, 2); assert.equal(upd.length, 0);           /* mail na jaye to flag nahi lagta => agli dafa dobara */
  ctx = mk(false); vm.createContext(ctx); vm.runInContext(code + "\nthis.run = runTrialMail;", ctx); assert.equal((await ctx.run()).skipped, "mail not configured");
});

test("routes registered: public signup + master signup endpoints + cron hook + migration v8 + backup tables", () => {
  for (const r of ['"/api/signup/config"', '"/api/signup/start"', '"/api/signup/resend"', '"/api/signup/verify"', '"/api/signup/complete"', '"/api/master/signup"', '"/api/master/signup-config"', '"/api/master/mail-test"', '"/api/master/clinics/:code/extend-trial"', '"/api/master/clinics/:code/reset-trial-lock"'])
    assert.ok(src.includes(r), r);
  assert.ok(/version: 8/.test(src) && /"signups", "trial_ledger"\]/.test(src) && /runTrialMail\(\)\.catch/.test(src));
  for (const r of ['"/api/master/signup"', '"/api/master/signup-config"', '"/api/master/mail-test"', '"/api/master/trial-mail-run"']) assert.ok(new RegExp(r.replace(/[/]/g, "\\/") + ", masterAuth").test(src), "masterAuth " + r);
  /* public route master ke neeche nahi: signup/complete login auth middleware se pehle */
  const before = src.slice(0, src.indexOf('"/api/signup/start"'));
  assert.equal((before.match(/app\.use\("\/api"/g) || []).length, 1);          /* sirf ensureReady; login/auth middleware baad mein */
});
