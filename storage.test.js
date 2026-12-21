const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const i = src.indexOf("/* STORAGE-BEGIN */"), j = src.indexOf('app.get("/api/me/sessions"');
const code = src.slice(i, j);
function run(user, owner) {
  const routes = {}; const calls = [];
  const pool = { async query(sql, p) { calls.push([sql, p]); return [[{ store: "audit", n: 5, b: 1000 }, { store: "patdocdata", n: 2, b: "5242880" }, { store: "patients", n: 3, b: 300 }]]; } };
  const ctx = { pool, app: { get: (p, f) => { routes[p] = f; } }, errMsg: e => e.message, Number, String, Math };
  vm.createContext(ctx); vm.runInContext(code, ctx);
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return routes["/api/usage/storage"]({ owner, user, clinic: "c1" }, res).then(() => ({ res, calls }));
}
test("storage usage: sorted, totals, scoped to clinic, owner/admin only", async () => {
  const a = await run(null, true); assert.equal(a.res.code, 200); assert.equal(a.res.body.stores[0].store, "patdocdata"); assert.equal(a.res.body.total, 5242880 + 1300); assert.equal(a.res.body.rows, 10);
  assert.deepEqual(a.calls[0][1], ["c1"]); assert.match(a.calls[0][0], /WHERE clinic=\?/);
  assert.equal((await run({ role: "admin" }, false)).res.code, 200);
  assert.equal((await run({ role: "admin", custom: true }, false)).res.code, 403);
  assert.equal((await run({ role: "doctor" }, false)).res.code, 403);
});
