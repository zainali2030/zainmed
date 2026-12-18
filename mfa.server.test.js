const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const SEC = require("./security"), OPS = require("./ops"), MFA = require("./mfa");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const SECRET = "s".repeat(40);
function build() {
  let rec = { id: "u1", username: "sana", role: "nurse", password: SEC.hashPasswordSync("Pass1234x"), tokenVersion: 1, rev: [] };
  const audits = [], logs = []; let blocked = 0;
  const pool = { async query(sql, p) {
    if (/^SELECT data FROM records/.test(sql)) return [[{ data: JSON.stringify(rec) }]];
    if (/^UPDATE records SET data=\?/.test(sql)) { rec = JSON.parse(p[0]); return [{}]; }
    if (/^INSERT INTO records/.test(sql)) { audits.push(JSON.parse(p[3])); return [{}]; }
    throw new Error("unexpected sql " + sql);
  } };
  const routes = {}; const noop = () => {}; const app = { post: (path, fn) => { routes[path] = fn; }, use: noop, get: noop, put: noop, delete: noop };
  const ctx = { SEC, OPS, MFA, pool, app, JSON, Date, Math, String, Number, Object, errMsg: e => e.message, SESSION_SECRET: SECRET, SECRET_OK: true, TOKEN_TTL_SEC: 3600,
    dropUserCache() {}, clientIp: () => "1.1.1.1", getClinic: async c => ({ code: c, name: "C" }), clinicProblem: () => null,
    logLogin: async (r, c, u, ok, why) => { logs.push([ok, why]); },
    loginLimiter: { blocked: async () => blocked, fail: async () => {}, ok: async () => {} }, ipLimiter: { blocked: async () => 0, fail: async () => {} } };
  vm.createContext(ctx);
  const a = src.indexOf("const mfaOn = u =>"), b = src.indexOf("/* Users page: har user ka aakhri");
  vm.runInContext(src.slice(a, b), ctx);
  const call = async (path, req) => { const out = { code: 200 }; const res = { status(c) { out.code = c; return this; }, json(j) { out.body = j; return this; } };
    await routes[path](Object.assign({ clinic: "c", user: { id: "u1", username: "sana" }, body: {} }, req), res); return out; };
  return { call, get rec() { return rec; }, set rec(v) { rec = v; }, audits, logs, setBlocked: v => { blocked = v; } };
}
const codeAt = (secret, ms) => MFA.totp(secret, ms);
test("enroll: setup needs password, enable needs correct code, recovery codes shown once, secret sealed", async () => {
  const T = build();
  assert.equal((await T.call("/api/me/mfa/setup", { body: { password: "bad" } })).code, 400);
  assert.equal((await T.call("/api/me/mfa/setup", { owner: true, user: { id: "owner" }, body: {} })).code, 403);
  const s = await T.call("/api/me/mfa/setup", { body: { password: "Pass1234x" } });
  assert.equal(s.code, 200); assert.match(s.body.url, /^otpauth:\/\/totp\//); assert.ok(s.body.secret);
  assert.ok(!JSON.stringify(T.rec).includes(s.body.secret), "secret not stored in plain text");
  assert.equal((await T.call("/api/me/mfa/enable", { body: { code: "000000" } })).code, 400);
  const en = await T.call("/api/me/mfa/enable", { body: { code: codeAt(s.body.secret, Date.now()) } });
  assert.equal(en.code, 200); assert.equal(en.body.recovery.length, 8);
  assert.equal(T.rec.mfa.enabled, true); assert.ok(!JSON.stringify(T.rec).includes(en.body.recovery[0]));
  assert.equal(T.audits[0].action, "MFA_ENABLE");
  assert.equal((await T.call("/api/me/mfa/setup", { body: { password: "Pass1234x" } })).code, 400);
  T.secret = s.body.secret; T.recovery = en.body.recovery;
  // disable needs password + code
  assert.equal((await T.call("/api/me/mfa/disable", { body: { password: "Pass1234x", code: "111111" } })).code, 400);
  const rg = await T.call("/api/me/mfa/recovery", { body: { password: "Pass1234x", code: en.body.recovery[0] } });
  assert.equal(rg.code, 200); assert.notDeepEqual(rg.body.recovery, en.body.recovery);
  assert.equal((await T.call("/api/me/mfa/disable", { body: { password: "Pass1234x", code: rg.body.recovery[0] } })).code, 200);
  assert.equal(T.rec.mfa, undefined);
});
test("login step 2: token must be mfa type, wrong code fails, totp ok, replay rejected, recovery code single use", async () => {
  const T = build();
  const s = await T.call("/api/me/mfa/setup", { body: { password: "Pass1234x" } });
  const en = await T.call("/api/me/mfa/enable", { body: { code: codeAt(s.body.secret, Date.now()) } });
  const mt = SEC.signToken({ c: "c", u: "u1", m: 1 }, SECRET, 300);
  assert.equal((await T.call("/api/login/mfa", { body: { mfaToken: "junk", code: "1" } })).code, 401);
  const plain = SEC.signToken({ c: "c", u: "u1", v: 1 }, SECRET, 300);
  assert.equal((await T.call("/api/login/mfa", { body: { mfaToken: plain, code: "1" } })).code, 401);
  assert.equal((await T.call("/api/login/mfa", { body: { mfaToken: mt, code: "000000" } })).code, 401);
  assert.deepEqual(T.logs.pop(), [false, "mfa-bad"]);
  // later time step so the enrol code is not the replay
  const later = Date.now() + 60000, realNow = Date.now; Date.now = () => later;
  try {
    const good = codeAt(s.body.secret, later);
    const ok = await T.call("/api/login/mfa", { body: { mfaToken: mt, code: good } });
    assert.equal(ok.code, 200); assert.ok(ok.body.token); assert.equal(ok.body.user.mfa, undefined); assert.equal(ok.body.user.mfaEnabled, true);
    assert.equal(SEC.verifyToken(ok.body.token, SECRET).m, undefined);
    assert.equal((await T.call("/api/login/mfa", { body: { mfaToken: mt, code: good } })).code, 401, "replay of same code");
  } finally { Date.now = realNow; }
  const r0 = en.body.recovery[0];
  const rr = await T.call("/api/login/mfa", { body: { mfaToken: mt, code: r0 } });
  assert.equal(rr.code, 200); assert.equal(rr.body.recoveryLeft, 7);
  assert.equal((await T.call("/api/login/mfa", { body: { mfaToken: mt, code: r0 } })).code, 401, "recovery code is single use");
  T.setBlocked(120000);
  assert.equal((await T.call("/api/login/mfa", { body: { mfaToken: mt, code: "123456" } })).code, 429);
});
test("owner reset clears MFA and revokes sessions; non-owner refused", async () => {
  const T = build();
  const s = await T.call("/api/me/mfa/setup", { body: { password: "Pass1234x" } });
  await T.call("/api/me/mfa/enable", { body: { code: codeAt(s.body.secret, Date.now()) } });
  assert.equal((await T.call("/api/users/:id/mfa-reset", { params: { id: "u1" } })).code, 403);
  const r = await T.call("/api/users/:id/mfa-reset", { owner: true, user: { id: "owner", username: "owner" }, params: { id: "u1" } });
  assert.equal(r.code, 200); assert.equal(T.rec.mfa, undefined); assert.equal(T.rec.tokenVersion, 2);
  assert.equal(T.audits.pop().action, "MFA_RESET");
});
test("wiring: session token with m flag rejected, MFASETUP gate, prepUser keeps mfa, publicUser hides it", () => {
  assert.match(src, /t\.c !== code \|\| t\.m( \|\| t\.ap)?\)/);
  const m = /!(\/\^\\\/\(me\\\/\(password\|mfa\\\/\[a-z\]\+\)\|logout\)\$\/)\.test\(req\.path\)\) return res\.status\(403\)\.json\(\{ error: "Your administrator requires[^}]*code: "MFASETUP"/.exec(src);
  assert.ok(m, "gate present"); const re = eval(m[1]);
  ["/me/password", "/me/mfa/setup", "/me/mfa/enable", "/logout"].forEach(p => assert.ok(re.test(p), p));
  ["/patients", "/bootstrap", "/users", "/me/logins"].forEach(p => assert.ok(!re.test(p), p));
  assert.match(src, /u\.mfa = old\.mfa/);
  const o = SEC.publicUser({ id: 1, password: "x", mfa: { enabled: true, secret: "zz" } });
  assert.equal(o.mfa, undefined); assert.equal(o.mfaEnabled, true);
});
