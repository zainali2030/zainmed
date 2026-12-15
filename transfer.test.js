const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const SEC = require("./security"), SCOPE = require("./scope");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
test("visit branch transfer: permissions, validation, visit + payments move, history kept", async () => {
  const a = src.indexOf("async function loadBranches"), b = src.indexOf("/* ===== Branch / Ward / Shift scope");
  const a2 = src.indexOf('app.post("/api/visits/:id/transfer-branch"'), b2 = src.indexOf("/* Apna account");
  const rows = { "visits:v1": { id: "v1", patientName: "P", branch: "Main", total: 500 }, "visits:v2": { id: "v2", branch: "Gulberg" } };
  const branches = { b1: { name: "Main", active: true }, b2: { name: "Gulberg", active: true }, b3: { name: "Old", active: false } };
  const audits = []; let payUpd = null;
  const pool = { async query(sql, p) {
    if (/store='branches'/.test(sql)) return [Object.keys(branches).map(k => ({ id: k, data: JSON.stringify(branches[k]) }))];
    if (/SELECT data FROM records WHERE clinic=\? AND store='visits'/.test(sql)) { const r = rows["visits:" + p[1]]; return [r ? [{ data: JSON.stringify(r) }] : []]; }
    if (/^UPDATE records SET data=\? WHERE clinic=\? AND store='visits'/.test(sql)) { rows["visits:" + p[2]] = JSON.parse(p[0]); return [{}]; }
    if (/store='payments'/.test(sql)) { payUpd = p; return [{ affectedRows: 3 }]; }
    if (/^INSERT INTO records/.test(sql) && p[1] === "audit") { audits.push(JSON.parse(p[3])); return [{}]; }
    throw new Error("unexpected sql " + sql);
  } };
  const routes = {}; const app = { post: (path, fn) => { routes[path] = fn; } };
  const ctx = { SEC, SCOPE, pool, app, JSON, Date, Math, String, Number, Array, errMsg: e => e.message };
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b) + ";" + src.slice(a2, b2), ctx);
  const call = async (req) => { const out = { code: 200 }; const res = { status(c) { out.code = c; return this; }, json(j) { out.body = j; return this; } }; await routes["/api/visits/:id/transfer-branch"](Object.assign({ clinic: "c", clinicType: "clinic", params: { id: "v1" }, body: {}, maxBranches: 2 }, req), res); return out; };
  const cashier = (extra) => ({ user: Object.assign({ username: "cash", role: "cashier", custom: true, permissions: ["billing"] }, extra || {}) });
  assert.equal((await call({ user: { username: "n", role: "nurse", custom: true, permissions: ["nursing"] }, body: { branch: "Gulberg" } })).code, 403);
  assert.equal((await call(Object.assign(cashier(), { maxBranches: 1, body: { branch: "Gulberg" } }))).code, 400);
  assert.equal((await call(Object.assign(cashier(), { body: { branch: "Nowhere" } }))).code, 400);
  assert.equal((await call(Object.assign(cashier(), { body: { branch: "Old" } }))).code, 400);          // band branch
  assert.equal((await call(Object.assign(cashier(), { body: { branch: "main" } }))).code, 400);         // pehle se wahin
  assert.equal((await call(Object.assign(cashier({ branch: "Gulberg" }), { body: { branch: "Main" } }))).code, 403); // doosri branch ka bill
  assert.equal((await call(Object.assign(cashier(), { params: { id: "zz" }, body: { branch: "Gulberg" } }))).code, 404);
  const ok = await call(Object.assign(cashier({ branch: "Main" }), { body: { branch: "gulberg", note: "patient shifted" } }));
  assert.equal(ok.code, 200); assert.equal(ok.body.payments, 3);
  assert.equal(rows["visits:v1"].branch, "Gulberg");
  assert.equal(rows["visits:v1"].transfers.length, 1);
  assert.deepEqual([rows["visits:v1"].transfers[0].from, rows["visits:v1"].transfers[0].to, rows["visits:v1"].transfers[0].by], ["Main", "Gulberg", "cash"]);
  assert.equal(payUpd[0], "Gulberg"); assert.equal(payUpd[2], "v1");
  assert.equal(audits.length, 1); assert.equal(audits[0].action, "TRANSFER");
  const own = await call({ owner: true, user: { username: "own", role: "owner" }, body: { branch: "Main" } });
  assert.equal(own.code, 200); assert.equal(rows["visits:v1"].transfers.length, 2);
});
