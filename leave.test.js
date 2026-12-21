const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const SEC = require("./security");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const code = src.slice(src.indexOf("/* LEAVE-BEGIN */"), src.indexOf("/* LEAVE-END */"));
function build(rows, cfg) {
  const pool = { async query(sql, p) {
    if (/LIKE 'lv/.test(sql)) return [rows.map(r => ({ id: r.id, data: JSON.stringify(r) }))];
    if (/id=\?/.test(sql)) { const id = p[2]; if (id === "cfg_leave") return [cfg ? [{ data: JSON.stringify(cfg) }] : []]; const r = rows.find(x => x.id === id); return [r ? [{ data: JSON.stringify(r) }] : []]; }
    throw new Error("sql " + sql);
  } };
  const ctx = { pool, recId: r => r && r.id, isApprover: u => !!u && ((u.role === "admin" && !u.custom) || u.approver === true), Number, String, Math, Date, JSON, Array };
  vm.createContext(ctx); vm.runInContext(code + ";this.leaveGuard=leaveGuard;", ctx); return ctx;
}
const clerk = { clinic: "c", user: { username: "clerk", role: "staffmgr", custom: true } }, boss = { clinic: "c", user: { username: "adm", role: "admin" } }, own = { clinic: "c", owner: true };
const mk = (o) => Object.assign({ id: "lv_1", kind: "leave", staffId: "s1", staffName: "Ali", type: "Annual", from: "2026-03-02", to: "2026-03-04", days: 3, status: "Pending" }, o);
test("clerk can request only Pending; cannot approve", async () => {
  const g = build([]); assert.equal(await g.leaveGuard(clerk, "attendance", mk()), null);
  assert.match(await g.leaveGuard(clerk, "attendance", mk({ status: "Approved" })), /must be Pending/);
  const g2 = build([mk()]); assert.match(await g2.leaveGuard(clerk, "attendance", mk({ status: "Approved" })), /Only the owner, an admin/);
  assert.match(await g2.leaveGuard(clerk, "attendance", mk({ id: "x1" })), /Invalid leave/);
});
test("admin approves, decidedBy set by server; fake decidedBy ignored", async () => {
  const g = build([mk()]); const r = mk({ status: "Approved", decidedBy: "hacker" });
  assert.equal(await g.leaveGuard(boss, "attendance", r), null); assert.equal(r.decidedBy, "adm"); assert.ok(r.decidedAt);
  const g2 = build([mk()]); const r2 = mk({ status: "Pending", decidedBy: "x" }); assert.equal(await g2.leaveGuard(clerk, "attendance", r2), null); assert.equal(r2.decidedBy, undefined);
});
test("core fields locked on edit, decided leave locked except owner, balance + overlap", async () => {
  const g = build([mk()]); const r = mk({ days: 1, to: "2026-03-02", staffId: "s9", status: "Pending" }); await g.leaveGuard(clerk, "attendance", r); assert.equal(r.days, 3); assert.equal(r.staffId, "s1");
  const g2 = build([mk({ status: "Approved" })]); assert.match(await g2.leaveGuard(boss, "attendance", mk({ status: "Rejected" })), /owner/);
  assert.equal(await g2.leaveGuard(own, "attendance", mk({ status: "Rejected" })), null);
  const g3 = build([mk({ status: "Approved", days: 12, from: "2026-01-05", to: "2026-01-20" })]);
  assert.match(await g3.leaveGuard(boss, "attendance", mk({ id: "lv_2", from: "2026-05-04", to: "2026-05-06", days: 3, status: "Approved" })), /balance is not enough/);
  assert.equal(await g3.leaveGuard(boss, "attendance", mk({ id: "lv_2", type: "Unpaid", from: "2026-05-04", to: "2026-05-06", days: 3, status: "Approved" })), null);
  assert.match(await g3.leaveGuard(clerk, "attendance", mk({ id: "lv_3", from: "2026-01-10", to: "2026-01-11", days: 2 })), /already has leave/);
  const g4 = build([mk({ status: "Approved", days: 12, from: "2026-01-05", to: "2026-01-20" })], { Annual: 20 });
  assert.equal(await g4.leaveGuard(boss, "attendance", mk({ id: "lv_2", from: "2026-05-04", to: "2026-05-06", days: 3, status: "Approved" })), null);
  assert.match(await build([]).leaveGuard(clerk, "attendance", mk({ from: "2026-03-05", to: "2026-03-04" })), /valid type and dates/);
  assert.match(await build([]).leaveGuard(clerk, "attendance", mk({ days: 9 })), /between 1/);
});
test("leave day records need an Approved leave + approver; quotas only by approver", async () => {
  const g = build([mk({ status: "Approved" })]); const day = { id: "att_s1_2026-03-02", staffId: "s1", status: "L", leaveId: "lv_1" };
  assert.match(await g.leaveGuard(clerk, "attendance", day), /approver/); assert.equal(await g.leaveGuard(boss, "attendance", Object.assign({}, day)), null);
  assert.match(await build([mk()]).leaveGuard(boss, "attendance", Object.assign({}, day)), /not approved/);
  assert.equal(await g.leaveGuard(clerk, "attendance", { id: "att_s1_2026-03-09", staffId: "s1", status: "P" }), null);
  assert.equal(await g.leaveGuard(clerk, "inventory", { id: "x", kind: "leave" }), null);
  assert.match(await g.leaveGuard(clerk, "attendance", { id: "cfg_leave", Annual: 99 }), /quotas/);
  const q = { id: "cfg_leave", Annual: 20, Sick: -3 }; assert.equal(await g.leaveGuard(boss, "attendance", q), null); assert.equal(q.Annual, 20); assert.equal(q.Sick, 10);
});
