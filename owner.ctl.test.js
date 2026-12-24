const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm"), crypto = require("crypto");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
let OPS = {}; try { OPS = require("./ops.js"); } catch (e) { /* ops module name may differ */ }
test("owner-control routes exist, all behind masterAuth, and Edit keeps selfOwner", () => {
  for (const r of ['"/api/master/clinics/:code/staff"', '"/api/master/clinics/:code/reset-password"', '"/api/master/clinics/:code/force-logout"', '"/api/master/clinics/:code/staff/:id/active"'])
    assert.match(src, new RegExp("app\\.(get|post)\\(" + r.replace(/[/:.]/g, m => "\\" + m) + ", masterAuth"));
  assert.match(src, /syncAdmin\(\{ code, admin_user: adminUser, admin_pass: adminPass, source: c\.source, owner_name: c\.owner_name \}\)/);
});
test("makeTempPassword: strong, passes policy, never the same twice, never in staff output", () => {
  const i = src.indexOf("function makeTempPassword"), j = src.indexOf("app.get(\"/api/master/clinics/:code/staff\"");
  const ops = { passwordProblem: (pw, u) => (pw.length < 8 || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw) || pw.toLowerCase().includes(String(u).toLowerCase())) ? "weak" : "" };
  const ctx = { crypto, OPS: ops, Error }; vm.createContext(ctx); vm.runInContext(src.slice(i, j) + "\nthis.f=makeTempPassword;", ctx);
  const seen = new Set();
  for (let k = 0; k < 300; k++) { const p = ctx.f("zain"); assert.equal(p.length, 12); assert.ok(/[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[@#$%&*!?]/.test(p)); seen.add(p); }
  assert.ok(seen.size > 295);
  const staffRoute = src.slice(src.indexOf('app.get("/api/master/clinics/:code/staff"'), src.indexOf('app.post("/api/master/clinics/:code/reset-password"'));
  assert.ok(!/password|admin_pass/i.test(staffRoute.replace(/admin_user/g, "")), "staff list must not expose any password data");
});
