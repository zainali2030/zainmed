const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const SEC = require("./security"), SCOPE = require("./scope");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const s1 = src.indexOf("/* ===== Branch / Ward / Shift scope"), s2 = src.indexOf("const sum = (arr, f)");
const h1 = src.indexOf("const HMS_APPEND_ONLY"), h2 = src.indexOf('app.put("/api/:store"');
let NOW = Date.UTC(2026, 11, 14, 5, 0);   // 10:00 local (UTC+5)
function build(rows) {
  const pool = { async query(sql, p) {
    const st = /store='(\w+)'/.exec(sql); const store = st ? st[1] : (sql.indexOf("store=?") >= 0 ? p[1] : "hms");
    if (sql.indexOf("JSON_EXTRACT") >= 0) return [[]];
    if (/WHERE clinic=\? AND store=\?$/.test(sql.trim()) || (/store=\?/.test(sql) && p.length === 2)) return [Object.keys(rows).filter(k => k.indexOf(store + ":") === 0).map(k => ({ data: JSON.stringify(rows[k]) }))];
    const id = p[p.length - 1], k = store + ":" + id; return [rows[k] ? [{ data: JSON.stringify(rows[k]) }] : []];
  } };
  class D extends Date { static now() { return NOW; } }
  const ctx = { SEC, SCOPE, pool, JSON, Number, String, Array, Set, Object, Date: D, TZ_MIN: 300, DEPT: require("./departments"), parseRow: r => JSON.parse(r.data), recId: o => o && o.id };
  vm.createContext(ctx);
  vm.runInContext(src.slice(s1, s2) + ";" + src.slice(h1, h2) + ";this.prep=hmsPrepare;this.rows=scopeRows;this.guard=scopeWriteGuard;", ctx);
  return ctx;
}
const world = () => ({
  "leads:w1": { id: "w1", _admWard: 1, name: "Ward A", branch: "Main" }, "leads:w2": { id: "w2", _admWard: 1, name: "Ward B", branch: "Main" }, "leads:w3": { id: "w3", _admWard: 1, name: "Ward C", branch: "Gulberg" },
  "leads:a1": { id: "a1", _adm: 1, status: "Admitted", patientId: "1", wardId: "w1" }, "leads:a2": { id: "a2", _adm: 1, status: "Admitted", patientId: "2", wardId: "w2" }, "leads:a3": { id: "a3", _adm: 1, status: "Admitted", patientId: "3", wardId: "w3" },
  "hms:o1": { id: "o1", kind: "mar_order", status: "Active", admissionId: "a1", drug: "D", dose: "1", route: "IV" },
  "hms:o2": { id: "o2", kind: "mar_order", status: "Active", admissionId: "a2", drug: "D", dose: "1", route: "IV" },
  "nursing:n1": { id: "n1", admissionId: "a1" }, "nursing:n2": { id: "n2", admissionId: "a2" }, "nursing:n3": { id: "n3", admissionId: "a3" },
});
const nurse = (extra) => Object.assign({ username: "nur", role: "nurse", custom: true, permissions: ["dashboard", "nursing", "emr"] }, extra || {});
const rq = (user, owner) => ({ user, owner: !!owner, clinic: "c", clinicType: "clinic" });
async function put(ctx, user, body) { const out = {}; const res = { status(c) { out.code = c; return this; }, json(j) { out.err = j.error; } }; const r = await ctx.prep(rq(user), res, "new1", body); return { r, out }; }
const dose = (adm, ord) => ({ kind: "mar_dose", status: "Given", patientId: String(adm === "a1" ? 1 : adm === "a2" ? 2 : 3), patientName: "P", orderId: ord, admissionId: adm, date: "2026-12-14", time: "10:00" });

test("reads are filtered to the nurse's ward / branch", async () => {
  const c = build(world());
  const leads = (await c.rows(rq(nurse({ wards: ["w1"] })), "leads", Object.keys(world()).filter(k => k.indexOf("leads:") === 0).map(k => world()[k]))).map(r => r.id);
  assert.deepEqual(leads.sort(), ["a1", "w1"]);
  const br = (await c.rows(rq(nurse({ branch: "Main" })), "leads", Object.keys(world()).filter(k => k.indexOf("leads:") === 0).map(k => world()[k]))).map(r => r.id);
  assert.deepEqual(br.sort(), ["a1", "a2", "w1", "w2"]);
  const nur = (await c.rows(rq(nurse({ wards: ["w1"] })), "nursing", [world()["nursing:n1"], world()["nursing:n2"], world()["nursing:n3"]])).map(r => r.id);
  assert.deepEqual(nur, ["n1"]);
  const all = await c.rows(rq(nurse()), "nursing", [world()["nursing:n1"], world()["nursing:n2"]]);
  assert.equal(all.length, 2);                                   // pabandi nahi
  assert.equal((await c.rows(rq(nurse({ wards: ["w1"] }), true), "nursing", [world()["nursing:n2"]])).length, 1);   // owner
});
test("writes outside ward are refused, inside ward allowed", async () => {
  const c = build(world()), u = nurse({ wards: ["w1"] });
  assert.ok((await put(c, u, dose("a1", "o1"))).r);
  const bad = await put(c, u, dose("a2", "o2"));
  assert.equal(bad.out.code, 403); assert.match(bad.out.err, /not in your assigned ward/);
  const other = await put(c, nurse({ branch: "Gulberg" }), dose("a1", "o1"));
  assert.equal(other.out.code, 403);
  assert.ok((await put(c, nurse(), dose("a2", "o2"))).r);          // pabandi nahi
});
test("shift window is enforced on clinical writes (with 30 min grace)", async () => {
  const c = build(world()), u = nurse({ wards: ["w1"], shiftStart: "07:00", shiftEnd: "15:00", shiftName: "Morning" });
  NOW = Date.UTC(2026, 11, 14, 5, 0); assert.ok((await put(c, u, dose("a1", "o1"))).r);                  // 10:00
  NOW = Date.UTC(2026, 11, 14, 10, 20); assert.ok((await put(c, u, dose("a1", "o1"))).r);                 // 15:20 grace
  NOW = Date.UTC(2026, 11, 14, 11, 0); const late = await put(c, u, dose("a1", "o1"));                    // 16:00
  assert.equal(late.out.code, 403); assert.match(late.out.err, /Outside your shift \(07:00–15:00\)/);
  NOW = Date.UTC(2026, 11, 14, 5, 0);
  const night = nurse({ shiftStart: "23:00", shiftEnd: "07:00" });
  assert.equal((await put(c, night, dose("a1", "o1"))).out.code, 403);                                    // 10:00 night nurse
  NOW = Date.UTC(2026, 11, 14, 19, 0); assert.ok((await put(c, night, dose("a1", "o1"))).r);              // 00:00 local
  NOW = Date.UTC(2026, 11, 14, 5, 0);
});
test("shift does not block non-ward things like departments for ward-less records; owner exempt", async () => {
  const c = build(world());
  NOW = Date.UTC(2026, 11, 14, 11, 0);
  const out = {}; const res = { status(cc) { out.code = cc; return this; }, json(j) { out.err = j.error; } };
  const g = await c.guard(rq(nurse({ shiftStart: "07:00", shiftEnd: "15:00" })), "a1"); assert.equal(g.code, 403);
  assert.equal(await c.guard(rq(nurse({ shiftStart: "07:00", shiftEnd: "15:00" }), true), "a1"), null);
  NOW = Date.UTC(2026, 11, 14, 5, 0);
});

test("permission history logs scope changes but not blank noise; bootstrap is permission-filtered", () => {
  const a = src.indexOf("const PERM_FIELDS"), b = (src.indexOf("async function logPermChange") > 0 ? src.indexOf("async function logPermChange") : src.indexOf("function logPermChange"));
  const ctx = {}; vm.createContext(ctx); vm.runInContext(src.slice(a, b) + ";this.d=permDiff", ctx);
  const old = { role: "nurse", permissions: ["nursing"] };
  assert.deepEqual(Array.from(ctx.d(old, { role: "nurse", permissions: ["nursing"], branch: "", wards: [], shiftStart: "", shiftEnd: "", shiftName: "" })), []);
  const diff = Array.from(ctx.d(old, { role: "nurse", permissions: ["nursing"], branch: "Main", wards: ["w1"], shiftStart: "07:00", shiftEnd: "15:00", shiftName: "Morning" })).join(" | ");
  assert.match(diff, /branch: - -> Main/); assert.match(diff, /wards \+\[w1\]/); assert.match(diff, /shiftStart: - -> 07:00/);
  const boot = src.slice(src.indexOf('app.get("/api/stores"'), src.indexOf("/* ---------- MR / token sequence"));
  assert.match(boot, /storeReadOk\(req, s\)/); assert.match(boot, /scopeRows\(req, s, rows\)/); assert.match(boot, /hmsKindOk/);
});

test("branches API: limit from clinic plan, duplicates, no rename, permissions, assign-untagged owner only", async () => {
  const a = src.indexOf("async function loadBranches"), b = src.indexOf("/* ===== Branch / Ward / Shift scope");
  const a2 = src.indexOf('app.get("/api/branches"'), b2 = src.indexOf("/* Apna account");
  const store = {}; let assigned = 0;
  const pool = { async query(sql, p) {
    if (/SELECT id, data FROM records WHERE clinic=\? AND store='branches'/.test(sql)) return [Object.keys(store).map(k => ({ id: k, data: store[k] }))];
    if (/^INSERT INTO records/.test(sql) && p[1] === "branches") { store[p[2]] = p[3]; return [{}]; }
    if (/^UPDATE records SET data=\? WHERE clinic=\? AND store='branches'/.test(sql)) { store[p[2]] = p[0]; return [{}]; }
    if (/JSON_SET/.test(sql)) { assigned++; return [{ affectedRows: 2 }]; }
    if (/^INSERT INTO records/.test(sql)) return [{}];
    throw new Error("unexpected sql " + sql);
  } };
  const routes = {}; const app = {}; ["get", "post", "put"].forEach(m => app[m] = (path, fn) => { routes[m + " " + path] = fn; });
  const ctx = { SEC, SCOPE, pool, app, JSON, Date, Math, String, Number, errMsg: e => e.message };
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b) + ";" + src.slice(a2, b2), ctx);
  const call = async (key, req) => { const out = { code: 200 }; const res = { status(c) { out.code = c; return this; }, json(j) { out.body = j; return this; } }; await routes[key](Object.assign({ clinic: "c", clinicType: "clinic", params: {}, body: {} }, req), res); return out; };
  const owner = { owner: true, user: { username: "own", role: "owner" }, maxBranches: 2 };
  assert.equal((await call("get /api/branches", Object.assign({}, owner))).body.max, 2);
  assert.equal((await call("post /api/branches", Object.assign({ body: { name: "Main" } }, owner))).code, 200);
  assert.equal((await call("post /api/branches", Object.assign({ body: { name: " main " } }, owner))).code, 409);
  assert.equal((await call("post /api/branches", Object.assign({ body: { name: "Gulberg" } }, owner))).code, 200);
  const full = await call("post /api/branches", Object.assign({ body: { name: "Third" } }, owner));
  assert.equal(full.code, 403); assert.match(full.body.error, /allows 2 branch/);
  const nurse = { user: { username: "n", role: "nurse", custom: true, permissions: ["nursing"] }, maxBranches: 5 };
  assert.equal((await call("post /api/branches", Object.assign({ body: { name: "X" } }, nurse))).code, 403);
  const list = (await call("get /api/branches", owner)).body.list, g = list.find(x => x.name === "Gulberg");
  assert.equal((await call("put /api/branches/:id", Object.assign({ params: { id: g.id }, body: { name: "Renamed" } }, owner))).code, 400);
  assert.equal((await call("put /api/branches/:id", Object.assign({ params: { id: g.id }, body: { active: false } }, owner))).code, 200);
  assert.equal((await call("post /api/branches", Object.assign({ body: { name: "Third" } }, owner))).code, 200);     // ek jagah khali hui
  assert.equal((await call("put /api/branches/:id", Object.assign({ params: { id: g.id }, body: { active: true } }, owner))).code, 403); // wapas on: limit
  assert.equal((await call("post /api/branches/assign-untagged", Object.assign({ body: { branch: "Main" } }, { user: owner.user, maxBranches: 2 }))).code, 403);
  assert.equal((await call("post /api/branches/assign-untagged", Object.assign({ body: { branch: "Nope" } }, owner))).code, 400);
  const ok = await call("post /api/branches/assign-untagged", Object.assign({ body: { branch: "main" } }, owner));
  assert.equal(ok.body.updated, 4); assert.equal(assigned, 2);
});
test("PUT stamps/guards branch only on multi-branch clinics; single-branch clinics untouched", () => {
  const put = src.slice(src.indexOf('app.put("/api/:store"'), src.indexOf('app.post("/api/:store/bulk"'));
  assert.match(put, /req\.maxBranches > 1 && \(SCOPE\.BRANCH_STORES/);
  assert.match(put, /SCOPE\.stampBranch\(req\.owner \? \{ role: "owner" \} : req\.user, req\.get\("x-branch"\)/);
  assert.match(put, /This record belongs to another branch/);
  assert.match(src, /req\.maxBranches > 1 \|\| !u\.branch\) \? u : Object\.assign\(\{\}, u, \{ branch: "" \}\)/);
  assert.match(src, /Branch users must save records one at a time/);
  assert.match(src, /UPDATE clinics SET max_branches=\? WHERE code=\?/);
  assert.match(src, /version: 7, name: "clinics\.max_branches/);
});
