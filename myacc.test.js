const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const SEC = require("./security.js");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const i = src.indexOf('/* Apni profile photo'), j = src.indexOf("/* ---- MFA (apna)");
const code = src.slice(i, j);
test("myAccOk / photoOk rules", () => {
  assert.equal(SEC.myAccOk({ role: "doctor" }), true);           /* purane users: pehle ki tarah */
  assert.equal(SEC.myAccOk({ role: "doctor", myAcc: false }), false);
  assert.equal(SEC.myAccOk({ role: "admin", myAcc: false }), true);
  assert.equal(SEC.myAccOk({ role: "admin", custom: true, myAcc: false }), false);
  assert.equal(SEC.photoOk({ role: "doctor" }), false);
  assert.equal(SEC.photoOk({ role: "doctor", picOk: true }), true);
  assert.equal(SEC.photoOk({ role: "admin" }), true);
  assert.equal(SEC.photoOk(null), false);
});
function run(stored, body, owner) {
  const routes = {}; const calls = [];
  const pool = { async query(sql, p) { calls.push([sql, p]); return [[]]; } };
  const ctx = { pool, SEC, app: { post: (p, f) => { routes[p] = f; } }, errMsg: e => e.message, String, JSON, Date, freshUser: async () => stored && JSON.parse(JSON.stringify(stored)), dropUserCache() {} };
  vm.createContext(ctx); vm.runInContext(code, ctx);
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return routes["/api/me/photo"]({ owner, user: owner ? null : { id: "u1" }, clinic: "c1", body }, res).then(() => ({ res, calls }));
}
const IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
test("photo route: only allowed users, valid small images, owner blocked", async () => {
  let r = await run({ id: "u1", role: "doctor" }, { img: IMG }); assert.equal(r.res.code, 403); assert.equal(r.calls.length, 0);
  r = await run({ id: "u1", role: "doctor", picOk: true }, { img: IMG }); assert.equal(r.res.code, 200); assert.equal(JSON.parse(r.calls[0][1][0]).photo, IMG);
  assert.equal(r.res.body.user.photo, IMG);
  r = await run({ id: "u1", role: "doctor", picOk: true }, { img: "data:text/html;base64,AAAA" }); assert.equal(r.res.code, 400);
  r = await run({ id: "u1", role: "doctor", picOk: true }, { img: "data:image/png;base64," + "A".repeat(130000) }); assert.equal(r.res.code, 400);
  r = await run({ id: "u1", role: "doctor", picOk: true }, { img: "" }); assert.equal(r.res.code, 200); assert.equal(JSON.parse(r.calls[0][1][0]).photo, "");
  r = await run({ id: "u1", role: "admin" }, { img: IMG }); assert.equal(r.res.code, 200);
  r = await run(null, { img: IMG }, true); assert.equal(r.res.code, 403);
  r = await run(null, { img: IMG }); assert.equal(r.res.code, 404);
});

/* self-signup hospital ka admin: Users page ki ijazat (selfOwner), baqi admin ko nahi */
test("selfOwner admin gets users perm; plain admin and staff do not", () => {
  const SECX = require("./security.js");
  const selfAdm = { role: "admin", selfOwner: true, permissions: [] };
  const oldAdm = { role: "admin", permissions: [] };
  const staff = { role: "receptionist", selfOwner: true, permissions: ["users"] };
  assert.equal(SECX.canUser(selfAdm, "users", "clinic"), true);
  assert.equal(SECX.canUser(oldAdm, "users", "clinic"), false);
  assert.equal(SECX.canUser(staff, "users", "clinic"), false);
  assert.equal(SECX.canUser({ role: "owner" }, "users", "clinic"), true);
});
