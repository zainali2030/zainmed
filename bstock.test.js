const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(__dirname + "/server.js", "utf8"), SCOPE = require("./scope");
const prep = src.slice(src.indexOf("const cleanBatches"), src.indexOf("async function invGuard"));
const route = src.slice(src.indexOf('app.post("/api/inventory/transfer"'), src.indexOf('app.delete("/api/:store/:id"'));
function mk(initial) {
  const db = new Map(Object.entries(initial || {})), routes = {}, audits = [];
  const pool = { async query(sql, p) {
    if (/^SELECT data FROM records WHERE clinic=\? AND store='inventory' AND id=\?/.test(sql)) { const r = db.get(String(p[1])); return [r ? [{ data: JSON.stringify(r) }] : []]; }
    if (/^UPDATE records SET data/.test(sql)) { const o = JSON.parse(p[0]); db.set(String(p[2]), o); return [{}]; }
    if (/^INSERT INTO records/.test(sql)) { const o = JSON.parse(p[3]); db.set(String(p[2]), o); return [{}]; }
    throw new Error("sql " + sql); } };
  const ctx = { Array, Number, String, Math, Date, JSON, Object, pool, SCOPE, db,
    loadBranches: async () => [{ name: "North", active: true }, { name: "South", active: true }],
    okStore: () => true, storeWriteOk: () => true, errMsg: e => e.message, auditSrv: async (...a) => audits.push(a),
    app: { post: (p, f) => routes[p] = f } };
  vm.createContext(ctx); vm.runInContext(prep + "\n" + route, ctx);
  const call = async (req, body) => { const out = {}; const res = { code: 200, status(c) { this.code = c; return this; }, json(o) { out.body = o; out.code = this.code; } };
    await routes["/api/inventory/transfer"](Object.assign({ clinic: "c", maxBranches: 3, body, get: () => "" }, req), res); return out; };
  return { ctx, db, call, audits };
}
const P = () => ({ id: "p1", kind: "product", name: "Panadol", stock: 100, batches: [{ batch: "B1", expiry: "2027-01-01", qty: 100 }], batch: "B1", expiry: "2027-01-01" });
const reqOf = (user, hdr) => ({ maxBranches: 3, owner: false, user, get: k => (k === "x-branch" ? hdr || "" : "") });

test("branch user can only change own branch stock; legacy + other branches come from server", async () => {
  const s = mk({ p1: Object.assign(P(), { bstock: { South: [{ batch: "S", expiry: "", qty: 7 }] } }) });
  const body = Object.assign(P(), { stock: 5, batches: [], bstock: { North: [{ batch: "N", expiry: "", qty: 9 }], South: [{ batch: "S", expiry: "", qty: 999 }] } });
  const r = reqOf({ role: "pharmacist", branch: "North" }); const e = await s.ctx.invBranchPrep(r, body);
  assert.equal(e, null); assert.equal(body.stock, 100); assert.equal(body.batches.length, 1);
  assert.equal(body.bstock.North[0].qty, 9); assert.equal(body.bstock.South[0].qty, 7);
});
test("new product by branch user: legacy zero, stock only in own branch; owner All view keeps branch stock", async () => {
  const s = mk({});
  const b1 = { id: "n", kind: "product", name: "X", stock: 50, bstock: { North: [{ batch: "", expiry: "", qty: 50 }], South: [{ qty: 5 }] } };
  await s.ctx.invBranchPrep(reqOf({ role: "pharmacist", branch: "North" }), b1);
  assert.equal(b1.stock, 0); assert.deepEqual(Array.from(b1.batches), []); assert.deepEqual(Object.keys(b1.bstock), ["North"]);
  const s2 = mk({ p1: Object.assign(P(), { bstock: { North: [{ batch: "N", expiry: "", qty: 3 }] } }) });
  const b2 = Object.assign(P(), { stock: 80, batches: [{ batch: "B1", expiry: "2027-01-01", qty: 80 }], bstock: {} });
  await s2.ctx.invBranchPrep({ maxBranches: 3, owner: true, get: () => "" }, b2);
  assert.equal(b2.stock, 80); assert.equal(b2.bstock.North[0].qty, 3);
  const b3 = Object.assign(P(), { stock: 1, batches: [{ batch: "B1", expiry: "2027-01-01", qty: 1 }], bstock: { North: [{ qty: 77 }] } });
  await s2.ctx.invBranchPrep({ maxBranches: 3, owner: true, get: k => k === "x-branch" ? "north" : "" }, b3);
  assert.equal(b3.stock, 100); assert.equal(b3.bstock.North[0].qty, 77);
});
test("sale/purchase of branch user is stamped; single-branch clinic untouched", async () => {
  const s = mk({}), sale = { id: "s", kind: "sale" };
  await s.ctx.invBranchPrep(reqOf({ role: "pharmacist", branch: "South" }), sale); assert.equal(sale.branch, "South");
  const p = Object.assign(P(), { stock: 3 }); await s.ctx.invBranchPrep(Object.assign(reqOf({ branch: "North" }), { maxBranches: 1 }), p); assert.equal(p.stock, 3);
});
test("transfer: Main -> North -> South, qty checks, permissions, audit", async () => {
  const s = mk({ p1: P() }), owner = { owner: true };
  let r = await s.call(owner, { productId: "p1", from: "", to: "North", batch: "B1", expiry: "2027-01-01", qty: 30 });
  assert.equal(r.code, 200); let p = s.db.get("p1"); assert.equal(p.stock, 70); assert.equal(p.bstock.North[0].qty, 30);
  r = await s.call(owner, { productId: "p1", from: "", to: "North", batch: "B1", expiry: "2027-01-01", qty: 500 }); assert.equal(r.code, 400);
  const north = { user: { role: "pharmacist", branch: "North" } };
  r = await s.call(north, { productId: "p1", from: "North", to: "South", batch: "B1", expiry: "2027-01-01", qty: 10 }); assert.equal(r.code, 200);
  p = s.db.get("p1"); assert.equal(p.bstock.North[0].qty, 20); assert.equal(p.bstock.South[0].qty, 10);
  r = await s.call(north, { productId: "p1", from: "South", to: "North", batch: "B1", expiry: "2027-01-01", qty: 1 }); assert.equal(r.code, 403);
  r = await s.call(north, { productId: "p1", from: "North", to: "", batch: "B1", expiry: "2027-01-01", qty: 1 }); assert.equal(r.code, 403);
  r = await s.call(owner, { productId: "p1", from: "North", to: "North", batch: "B1", expiry: "2027-01-01", qty: 1 }); assert.equal(r.code, 400);
  r = await s.call(owner, { productId: "p1", from: "East", to: "North", batch: "B1", expiry: "2027-01-01", qty: 1 }); assert.equal(r.code, 400);
  const total = p.stock + p.bstock.North[0].qty + p.bstock.South[0].qty; assert.equal(total, 100);
  assert.equal([...s.db.values()].filter(x => x.kind === "stocktransfer").length, 2); assert.equal(s.audits.length, 2);
});
test("scope: branch user sees only own-branch sales/purchases but all products; wiring", () => {
  const rows = [{ kind: "product", id: "a" }, { kind: "sale", branch: "North" }, { kind: "sale", branch: "South" }, { kind: "purchase", branch: "North" }, { kind: "customer" }];
  const f = SCOPE.filterRows("inventory", rows, null, {}, "North");
  assert.deepEqual(f.map(x => x.kind + (x.branch || "")), ["product", "saleNorth", "purchaseNorth", "customer"]);
  assert.match(src, /invBranchPrep\(req, req\.body\)/); assert.match(src, /invBranchPrep\(req, obj\)/); assert.match(src, /INV_BRANCH_KINDS\.indexOf\(body\.kind\)/);
});
