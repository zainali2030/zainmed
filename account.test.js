const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const SEC = require("./security"), OPS = require("./ops");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
test("my password change: wrong current, weak, same, success clears mustChange + revokes old sessions", async () => {
  const a = src.indexOf('app.post("/api/me/password"'), b = src.indexOf("/* Users page: har user ka aakhri");
  let rec = { id: "u1", username: "sana", role: "nurse", password: SEC.hashPasswordSync("Temp1234x"), mustChange: true, tokenVersion: 2, rev: ["x"] };
  const audits = []; let cleared = 0; const fails = []; let blockedFor = 0;
  const pool = { async query(sql, p) {
    if (/^SELECT data FROM records/.test(sql)) return [[{ data: JSON.stringify(rec) }]];
    if (/^UPDATE records SET data=\?/.test(sql)) { rec = JSON.parse(p[0]); return [{}]; }
    if (/^INSERT INTO records/.test(sql)) { audits.push(JSON.parse(p[3])); return [{}]; }
    throw new Error("unexpected sql " + sql);
  } };
  const routes = {}; const app = { post: (path, fn) => { routes[path] = fn; } };
  const ctx = { SEC, OPS, pool, app, JSON, Date, Math, String, Number, errMsg: e => e.message, DUMMY_HASH: "x", WEAK_MASTER: false, MASTER_KEY: "OwnerKey!99", SESSION_SECRET: "s".repeat(40), TOKEN_TTL_SEC: 3600,
    dropUserCache: () => { cleared++; }, loginLimiter: { blocked: async () => blockedFor, fail: async k => { fails.push(k); }, ok: async () => {} } };
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b), ctx);
  const call = async (req) => { const out = { code: 200 }; const res = { status(c) { out.code = c; return this; }, json(j) { out.body = j; return this; } }; await routes["/api/me/password"](Object.assign({ clinic: "c", user: { id: "u1", username: "sana" }, body: {} }, req), res); return out; };
  assert.equal((await call({ owner: true, user: { id: "owner" } })).code, 403);
  assert.equal((await call({ body: { current: "wrong", next: "Brand-new-77" } })).code, 400);
  assert.equal(fails.length, 1);
  assert.equal((await call({ body: { current: "Temp1234x", next: "short" } })).code, 400);
  assert.equal((await call({ body: { current: "Temp1234x", next: "Temp1234x" } })).code, 400);
  assert.equal((await call({ body: { current: "Temp1234x", next: "OwnerKey!99" } })).code, 400);
  assert.equal(rec.mustChange, true);
  const ok = await call({ body: { current: "Temp1234x", next: "Brand-new-77" } });
  assert.equal(ok.code, 200); assert.ok(ok.body.token); assert.equal(ok.body.user.password, undefined);
  assert.equal(rec.mustChange, false); assert.equal(rec.tokenVersion, 3); assert.deepEqual(rec.rev, []);
  assert.ok(await SEC.verifyPassword("Brand-new-77", rec.password)); assert.ok(SEC.isHashed(rec.password));
  assert.equal(cleared, 1); assert.equal(audits[0].action, "PASSWORD_CHANGE");
  const t = SEC.verifyToken(ok.body.token, ctx.SESSION_SECRET); assert.equal(t.v, 3);
  blockedFor = 120000;
  assert.equal((await call({ body: { current: "Brand-new-77", next: "Another-pass-88" } })).code, 429);
});
test("mustChange gate lets only password change and logout through", () => {
  const m = /if \(u\.mustChange === true && !(\/.*?\/)\.test\(req\.path\)\)/.exec(src);
  assert.ok(m, "gate present in auth middleware");
  const re = eval(m[1]);
  assert.ok(re.test("/me/password") && re.test("/logout"));
  ["/patients", "/me/logins", "/bootstrap", "/stores", "/users", "/hms"].forEach(p => assert.ok(!re.test(p), p));
  assert.match(src, /u\.status === "Suspended" \|\| u\.status === "Archived"/);
});
