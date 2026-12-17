const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const a = src.indexOf("const nameKey = s =>"), b = src.indexOf('app.put("/api/:store"');
function build(rows, recs) {
  const pool = { async query(sql, p) {
    if (/JSON_EXTRACT\(data,'\$\.type'\)/.test(sql)) return [rows.tests.map(r => ({ id: r.id, n: r.name, t: r.type }))];
    if (/JSON_EXTRACT\(data,'\$\.company'\)/.test(sql)) return [rows.products.map(r => ({ id: r.id, n: r.name, c: r.company }))];
    if (/^SELECT data FROM records/.test(sql)) { const r = recs[p[2]]; return [r ? [{ data: JSON.stringify(r) }] : []]; }
    throw new Error("sql " + sql);
  } };
  const ctx = { pool, String, JSON, Map, RegExp }; vm.createContext(ctx); vm.runInContext(src.slice(a, b), ctx); return ctx;
}
const req = { clinic: "c" };
test("tests: same name+type refused (case, spaces, dots), other type or edit of itself ok", async () => {
  const c = build({ tests: [{ id: "t1", name: "CBC", type: "lab" }, { id: "t2", name: "Inj. Dexamethasone", type: "injection" }], products: [] }, { t1: { id: "t1", name: "CBC", type: "lab" } });
  assert.match(await c.uniqGuard(req, "tests", { id: "n1", name: "  cbc ", type: "lab" }, "n1"), /already in the list/);
  assert.match(await c.uniqGuard(req, "tests", { id: "n1", name: "Inj Dexamethasone", type: "injection" }, "n1"), /already/);
  assert.equal(await c.uniqGuard(req, "tests", { id: "n1", name: "CBC", type: "ultrasound" }, "n1"), null);
  assert.equal(await c.uniqGuard(req, "tests", { id: "t1", name: "CBC", type: "lab", price: 500 }, "t1"), null, "price edit of itself");
  assert.match(await c.uniqGuard(req, "tests", { id: "n1", name: "  ", type: "lab" }, "n1"), /required/);
});
test("legacy duplicate can still be edited, but cannot be renamed into another", async () => {
  const c = build({ tests: [{ id: "a", name: "LFT", type: "lab" }, { id: "b", name: "LFT", type: "lab" }, { id: "c", name: "RFT", type: "lab" }], products: [] }, { b: { id: "b", name: "LFT", type: "lab" } });
  assert.equal(await c.uniqGuard(req, "tests", { id: "b", name: "LFT", type: "lab", price: 1 }, "b"), null);
  assert.match(await c.uniqGuard(req, "tests", { id: "b", name: "RFT", type: "lab" }, "b"), /already/);
});
test("medicine: same name+company refused; same name other company ok; non-product kinds untouched", async () => {
  const c = build({ tests: [], products: [{ id: "m1", name: "Panadol 500mg", company: "GSK" }] }, {});
  assert.match(await c.uniqGuard(req, "inventory", { kind: "product", name: "panadol 500 mg", company: "gsk" }, "x"), /already/);
  assert.equal(await c.uniqGuard(req, "inventory", { kind: "product", name: "Panadol 500mg", company: "Other" }, "x"), null);
  assert.equal(await c.uniqGuard(req, "inventory", { kind: "sale", name: "Panadol 500mg" }, "s1"), null);
  assert.equal(await c.uniqGuard(req, "patients", { name: "Ali" }, "p1"), null);
});
test("wiring: PUT returns 409 DUPLICATE and bulk skips duplicates", () => {
  assert.match(src, /uniqGuard\(req, req\.params\.store, req\.body, id\)[\s\S]{0,120}status\(409\)[\s\S]{0,60}DUPLICATE/);
  assert.match(src, /res\.json\(\{ saved, skipped \}\)/);
});
