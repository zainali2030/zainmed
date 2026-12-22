const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const seg = src.slice(src.indexOf("const SESS_MAX"), src.indexOf("/* Login ka doosra marhala"));
function setup() {
  const routes = {}, db = { u: { id: "u1", username: "sana", tokenVersion: 0, rev: [], sessions: [] } }, audits = [];
  let n = 0; const exp = Math.floor(Date.now() / 1000) + 3600;
  const ctx = { Array, Number, String, Set, Date, Math, JSON,
    app: { get: (p, f) => routes["GET " + p] = f, post: (p, f) => routes["POST " + p] = f },
    clientIp: r => r.ip, errMsg: e => String(e && e.message || e),
    freshUser: async () => JSON.parse(JSON.stringify(db.u)), saveUserRec: async (c, u) => { db.u = JSON.parse(JSON.stringify(u)); },
    auditSrv: async (...a) => audits.push(a), SESSION_SECRET: "x",
    SEC: { verifyToken: t => ({ j: t, exp }), myAccOk: () => true }, loginReply: () => ({ token: "J" + (++n) }) };
  vm.createContext(ctx); vm.runInContext(seg, ctx);
  const call = async (key, req, body) => { const out = {}; const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(o) { out.body = o; out.code = this.statusCode; return this; } };
    await routes[key](Object.assign({ clinic: "c1", user: { id: "u1" }, headers: { "user-agent": "UA" }, ip: "1.1.1.1", body }, req), res); return out; };
  return { ctx, db, audits, call, exp };
}
test("login records sessions (max 10), list marks current, revoke one works", async () => {
  const s = setup();
  for (let i = 0; i < 12; i++) await s.ctx.sessionReply({ ip: "9.9.9." + i, headers: {} }, { code: "c1" }, { id: "u1" });
  assert.equal(s.db.u.sessions.length, 10);
  const cur = s.db.u.sessions[9].j;
  let r = await s.call("GET /api/me/sessions", { tokenPayload: { j: cur, exp: s.exp } });
  assert.equal(r.body.rows.length, 10); assert.equal(r.body.rows.filter(x => x.current).length, 1); assert.equal(r.body.rows[0].id, cur);
  const other = s.db.u.sessions[0].j;
  r = await s.call("POST /api/me/sessions/revoke", { tokenPayload: { j: cur, exp: s.exp } }, { id: other });
  assert.equal(r.body.revoked, 1); assert.ok(s.db.u.rev.some(x => x.j === other)); assert.equal(s.db.u.sessions.length, 9); assert.equal(s.audits.length, 1);
  r = await s.call("POST /api/me/sessions/revoke", { tokenPayload: { j: cur, exp: s.exp } }, { id: cur });
  assert.equal(r.code, 400);
  r = await s.call("POST /api/me/sessions/revoke", { tokenPayload: { j: cur, exp: s.exp } }, { id: other });
  assert.equal(r.code, 404);
});
test("logout others keeps current; owner refused; missing id refused", async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.ctx.sessionReply({ ip: "a", headers: {} }, { code: "c1" }, { id: "u1" });
  const cur = s.db.u.sessions[2].j;
  let r = await s.call("POST /api/me/sessions/revoke", { tokenPayload: { j: cur, exp: s.exp } }, { others: true });
  assert.equal(r.body.revoked, 2); assert.deepEqual(s.db.u.sessions.map(x => x.j), [cur]); assert.equal(s.db.u.rev.length, 2); assert.ok(!s.db.u.rev.some(x => x.j === cur));
  r = await s.call("POST /api/me/sessions/revoke", { tokenPayload: { j: cur } }, {}); assert.equal(r.code, 400);
  r = await s.call("GET /api/me/sessions", { owner: true, user: null }); assert.equal(r.code, 403);
});
test("wiring: both logins go through sessionReply; revoked jti is rejected by ops", () => {
  assert.match(src, /res\.json\(await sessionReply\(req, c, u\)\)/); assert.match(src, /Object\.assign\(await sessionReply\(req, c, u\)/);
  const OPS = require("./ops");
  assert.equal(OPS.sessionRevoked({ tokenVersion: 0, rev: [{ j: "A", e: 9e9 }] }, { v: 0, j: "A" }), true);
  assert.equal(OPS.sessionRevoked({ tokenVersion: 0, rev: [{ j: "A", e: 9e9 }] }, { v: 0, j: "B" }), false);
});
