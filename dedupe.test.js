const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const ctx = { String, Array, Number, Map }; vm.createContext(ctx);
vm.runInContext(src.slice(src.indexOf("const nameKey = s =>"), src.indexOf("function uniqKind")) + src.slice(src.indexOf("function dedupePick"), src.indexOf('app.post("/api/tests/dedupe"')), ctx);
test("dedupePick keeps one per type+name, prefers report format, then price, then oldest; other type untouched", () => {
  const rows = [
    { id: "1", name: "CBC", type: "lab", price: 0, createdAt: "2026-01-01" }, { id: "2", name: "C.B.C", type: "lab", price: 300, createdAt: "2026-01-02" }, { id: "3", name: "cbc", type: "lab", price: 300, params: [{ n: "Hb" }], createdAt: "2026-01-03" },
    { id: "4", name: "CBC", type: "ultrasound", price: 100 },
    { id: "5", name: "LFT", type: "lab", price: 500, createdAt: "2026-01-05" }, { id: "6", name: "LFT", type: "lab", price: 500, createdAt: "2026-01-04" },
    { id: "7", name: "", type: "lab" } ];
  const r = ctx.dedupePick(rows);
  assert.deepEqual(r.remove.sort(), ["1", "2", "5"]); assert.equal(r.kept, 3);
});
test("route wiring: permission checks + dry run + chunked delete + audit", () => {
  const seg = src.slice(src.indexOf('app.post("/api/tests/dedupe"'), src.indexOf("/* ---- MANZOORI"));
  assert.match(seg, /storeWriteOk\(req, res, "tests"\)/); assert.match(seg, /canUser\(req\.user, "delete"/); assert.match(seg, /dryRun/); assert.match(seg, /IN \(/); assert.match(seg, /DEDUPE_TESTS/);
});
test("server auto-dedupes tests on list (throttled), keeps the best per name", async () => {
  const fs = require("fs"), vm = require("vm"), src = fs.readFileSync(__dirname + "/server.js", "utf8");
  const code = src.slice(src.indexOf("function dedupePick"), src.indexOf('app.post("/api/tests/dedupe"'));
  const rows = [{ id: "1", data: JSON.stringify({ name: "CBC", type: "lab", price: 0 }) }, { id: "2", data: JSON.stringify({ name: "cbc", type: "lab", price: 300, params: [{}] }) }, { id: "3", data: JSON.stringify({ name: "CBC", type: "lab", price: 300 }) }, { id: "4", data: JSON.stringify({ name: "Urine", type: "lab", price: 100 }) }];
  const q = []; const pool = { async query(sql, p) { q.push(sql.slice(0, 20)); if (/^SELECT/.test(sql)) return [rows]; return [{}]; } };
  const ctx = { pool, Date, Map, JSON, String, Number, Array, nameKey: s => String(s || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]/g, ""), auditSrv: async () => {} };
  vm.createContext(ctx); vm.runInContext(code, ctx);
  assert.equal(await ctx.autoDedupeTests("c1"), 2);
  assert.equal(q.filter(x => /^DELETE/.test(x)).length, 1);
  assert.equal(await ctx.autoDedupeTests("c1"), 0);      // throttled
  assert.match(src, /autoDedupeTests\(req\.clinic\)/);
});
