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
