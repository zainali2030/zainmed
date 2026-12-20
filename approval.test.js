const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const SEC = require("./security");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const code = src.slice(src.indexOf("const apprCache = new Map()"), src.indexOf('app.delete("/api/:store/:id"'));
const SECRET = "x".repeat(40);
function build(cfg, oldRec, users) {
  const calls = { audit: [], logs: [] };
  const pool = { async query(sql, p) {
    if (/store='settings' AND id='app'/.test(sql)) return [[{ data: JSON.stringify({ approvals: cfg }) }]];
    if (/^SELECT data FROM records WHERE clinic=\? AND store=\? AND id=\?/.test(sql)) return [oldRec ? [{ data: JSON.stringify(oldRec) }] : []];
    throw new Error("sql " + sql);
  } };
  const routes = {}; const app = { post: (p, f) => { routes[p] = f; } };
  const lim = { blocked: async () => 0, fail: async () => {}, ok: async () => {} };
  const ctx = { pool, SEC, SESSION_SECRET: SECRET, app, Map, Date, Math, Number, String, JSON, isFinite, console, errMsg: e => e.message, recId: r => r && r.id,
    loginLimiter: lim, ipLimiter: lim, clientIp: () => "1.1.1.1", loadStore: async () => users || [], DUMMY_HASH: SEC.hashPasswordSync("dummy"),
    logLogin: async (r, c, u, ok, w) => calls.logs.push([ok, w]), mfaOn: u => !!(u && u.mfa && u.mfa.enabled), mfaCheckCode: () => false, freshUser: async () => null, saveUserRec: async () => {},
    auditSrv: async (...a) => calls.audit.push(a) };
  vm.createContext(ctx); vm.runInContext(code, ctx); ctx.__calls = calls; ctx.__routes = routes; return ctx;
}
const reqUser = { id: "u1", username: "cash", role: "reception" };
test("refund: no limit set -> unchanged; above limit needs approval; at/below limit fine", async () => {
  const off = build({}, null); assert.equal(await off.approvalGuard({ clinic: "c", user: reqUser }, "payments", { id: "p", kind: "refund", amount: 99999 }), null);
  const c = build({ refundAbove: 500 }, null);
  assert.equal(await c.approvalGuard({ clinic: "c", user: reqUser }, "payments", { id: "p", kind: "refund", amount: 500 }), null);
  const r = await c.approvalGuard({ clinic: "c", user: reqUser }, "payments", { id: "p", kind: "refund", amount: 501 });
  assert.equal(r.code, "NEEDS_APPROVAL"); assert.equal(r.approval.kind, "refund");
});
test("client cannot forge approvedBy / approvedVia", async () => {
  const c = build({ refundAbove: 500 }, null), rec = { id: "p", kind: "refund", amount: 10, approvedBy: "boss", approvedVia: "x" };
  await c.approvalGuard({ clinic: "c", user: reqUser }, "payments", rec); assert.equal(rec.approvedBy, undefined); assert.equal(rec.approvedVia, undefined);
  const big = { id: "p", kind: "refund", amount: 900, approvedBy: "boss" };
  assert.equal((await c.approvalGuard({ clinic: "c", user: reqUser }, "payments", big)).code, "NEEDS_APPROVAL");
});
test("valid override token (right kind, amount, requester, clinic) accepted; wrong ones refused; token removed", async () => {
  const c = build({ refundAbove: 500, discountPct: 10 }, null);
  const tk = (o) => SEC.signToken(Object.assign({ c: "c", ap: 1, k: "refund", m: 1000, r: "u1", n: "boss" }, o), SECRET, 300);
  const rec = { id: "p", kind: "refund", amount: 900, approvalToken: tk({}) };
  assert.equal(await c.approvalGuard({ clinic: "c", user: reqUser }, "payments", rec), null); assert.equal(rec.approvedBy, "boss"); assert.equal(rec.approvalToken, undefined);
  for (const bad of [{ m: 100 }, { k: "discount" }, { r: "other" }, { c: "other" }]) {
    const r2 = { id: "p", kind: "refund", amount: 900, approvalToken: tk(bad) }; assert.equal((await c.approvalGuard({ clinic: "c", user: reqUser }, "payments", r2)).code, "NEEDS_APPROVAL", JSON.stringify(bad));
  }
  assert.equal((await c.approvalGuard({ clinic: "c", user: reqUser }, "payments", { id: "p", kind: "refund", amount: 900, approvalToken: "junk" })).code, "NEEDS_APPROVAL");
});
test("owner / admin / approver need no token and get stamped", async () => {
  const c = build({ refundAbove: 0 }, null);
  let r = { id: "p", kind: "refund", amount: 50 }; assert.equal(await c.approvalGuard({ clinic: "c", owner: true }, "payments", r), null); assert.equal(r.approvedBy, "owner");
  r = { id: "p", kind: "refund", amount: 50 }; await c.approvalGuard({ clinic: "c", user: { role: "admin", username: "adm" } }, "payments", r); assert.equal(r.approvedBy, "adm");
  r = { id: "p", kind: "refund", amount: 50 }; await c.approvalGuard({ clinic: "c", user: { role: "pharmacist", approver: true, username: "mgr" } }, "payments", r); assert.equal(r.approvedBy, "mgr");
  r = { id: "p", kind: "refund", amount: 50 }; assert.equal((await c.approvalGuard({ clinic: "c", user: { role: "admin", custom: true, username: "x" } }, "payments", r)).code, "NEEDS_APPROVAL");
});
test("discount percent rule on visits; unchanged discount ok; old approval preserved", async () => {
  const c = build({ discountPct: 10 }, null), req = { clinic: "c", user: reqUser };
  assert.equal(await c.approvalGuard(req, "visits", { id: "v", subTotal: 1000, discount: 100, total: 900 }), null);
  assert.equal((await c.approvalGuard(req, "visits", { id: "v", subTotal: 1000, discount: 101, total: 899 })).code, "NEEDS_APPROVAL");
  const same = build({ discountPct: 10 }, { id: "v", discount: 300, approvedBy: "boss" });
  const rec = { id: "v", subTotal: 1000, discount: 300, total: 700 }; assert.equal(await same.approvalGuard(req, "visits", rec), null); assert.equal(rec.approvedBy, "boss");
});
test("grant route: wrong password refused, self-approval refused, non-approver refused, good approver gets token", async () => {
  const boss = { id: "b1", username: "boss", role: "admin", password: SEC.hashPasswordSync("Boss-pass-1"), active: true }, cash2 = { id: "u2", username: "cash2", role: "reception", password: SEC.hashPasswordSync("Pw-123456"), active: true };
  const me = Object.assign({ password: SEC.hashPasswordSync("Me-pass-123") }, reqUser);
  const c = build({ refundAbove: 0 }, null, [boss, cash2, me]);
  const call = async b => { const out = { code: 200 }; await c.__routes["/api/approvals/grant"]({ clinic: "c", user: reqUser, body: b }, { status(x) { out.code = x; return this }, json(j) { out.body = j; return this } }); return out };
  assert.equal((await call({ kind: "refund", amount: 100, username: "boss", password: "wrong" })).code, 401);
  assert.equal((await call({ kind: "refund", amount: 100, username: "cash2", password: "Pw-123456" })).code, 403);
  assert.equal((await call({ kind: "refund", amount: 100, username: "cash", password: "Me-pass-123" })).code, 403);
  assert.equal((await call({ kind: "refund", amount: 0, username: "boss", password: "Boss-pass-1" })).code, 400);
  const ok = await call({ kind: "refund", amount: 100, username: "boss", password: "Boss-pass-1", ref: "bill 7" }); assert.equal(ok.code, 200);
  const t = SEC.verifyToken(ok.body.token, SECRET); assert.equal(t.ap, 1); assert.equal(t.k, "refund"); assert.equal(t.r, "u1"); assert.equal(t.n, "boss");
  assert.equal(c.__calls.audit.pop()[2], "APPROVAL_GRANT");
});
test("wiring: approval token never a session; guard in PUT and bulk", () => {
  assert.match(src, /t\.c !== code \|\| t\.m \|\| t\.ap\)/);
  assert.equal((src.match(/approvalGuard\(req, req\.params\.store/g) || []).length, 2);
});
test("admission (IPD) discount over the % limit needs approval; self/owner stamped; non-admission leads untouched", async () => {
  const c = build({ discountPct: 10 }, null), req = { clinic: "c", user: reqUser };
  const today = new Date().toISOString().slice(0, 10);
  const adm = d => ({ id: "a1", _adm: 1, status: "Admitted", admitDate: today, roomRate: 1000, otherCharges: 1000, discount: d });   // gross 2000 (1 day)
  assert.equal(await c.approvalGuard(req, "leads", adm(200)), null);                        // 10% exactly: allowed
  const r = await c.approvalGuard(req, "leads", adm(300)); assert.equal(r.code, "NEEDS_APPROVAL"); assert.equal(r.approval.kind, "discount");
  const rec = adm(300); assert.equal(await c.approvalGuard({ clinic: "c", owner: true }, "leads", rec), null); assert.equal(rec.approvedBy, "owner");
  const rec2 = adm(900); assert.equal(await c.approvalGuard({ clinic: "c", user: { id: "m", username: "mgr", role: "admin" } }, "leads", rec2), null); assert.equal(rec2.approvedBy, "mgr");
  assert.equal(await c.approvalGuard(req, "leads", { id: "l1", name: "lead", discount: 9999 }), null);   // normal CRM lead: no rule
  const off = build({}, null); assert.equal(await off.approvalGuard(req, "leads", adm(1999)), null);       // limit off => unchanged
  const prev = build({ discountPct: 10 }, adm(300));                                                           // already-approved/unchanged discount is not re-asked
  assert.equal(await prev.approvalGuard(req, "leads", adm(300)), null);
  const forged = adm(300); forged.approvedBy = "HACK"; const f = build({ discountPct: 10 }, null); const fr = await f.approvalGuard(req, "leads", forged); assert.equal(fr.code, "NEEDS_APPROVAL");
});
