const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const html = fs.readFileSync(__dirname + "/index.html", "utf8");
const code = html.slice(html.indexOf('const LG_CASH="Cash & Bank"'), html.indexOf("async function pageFinance(){"));
const ctx = { Math, Number, String, Map, Array, Object }; vm.createContext(ctx); vm.runInContext(code + ";this.finJournal=finJournal;", ctx);
const D = {
  visits: [{ id: "v1", date: "2026-03-02", status: "Paid", total: 1000, received: 700, due: 300, patientName: "Ali", token: 5 },
    { id: "v2", date: "2026-03-03", status: "Cancelled", total: 500, received: 500, due: 0 },
    { id: "v3", date: "2026-03-04", status: "Paid", total: 400, received: 400, due: 0 },
    { id: "v4", date: "2026-03-04", status: "Paid", total: 600, received: 100, due: 100 }],
  payments: [{ id: "p1", date: "2026-03-05", kind: "advance", amount: 200 }, { id: "p2", date: "2026-03-05", kind: "refund", amount: 50 }, { id: "p3", date: "2026-03-05", kind: "payment", amount: 999, visitId: "v2" }, { id: "p4", date: "2026-03-05", kind: "payment", amount: 80, status: "Cancelled" }],
  expenses: [{ id: "e1", date: "2026-03-06", amount: 300, category: "Electricity" }, { id: "e2", date: "2026-03-06", amount: 100, category: "Salary" }],
  purchases: [{ id: "u1", date: "2026-03-07", supplier: "Med Co", total: 5000, paid: 2000, invoice: "A1" }],
  spay: [{ id: "s1", date: "2026-03-08", supplier: "Med Co", amount: 1000 }, { id: "s2", date: "2026-03-08", supplier: "Med Co", amount: 77, status: "Cancelled" }]
};
test("every entry balances; trial balance equals; numbers match Finance P&L rules", () => {
  const J = ctx.finJournal(D, "2026-03-01", "2026-03-31");
  assert.equal(J.balanced, true); assert.equal(J.tdr, J.tcr);
  assert.ok(J.entries.every(e => Math.round(e.lines.reduce((t, l) => t + l.dr - l.cr, 0) * 100) === 0));
  const a = n => J.tb.find(x => x.name === n);
  assert.equal(a("Service Revenue (visit bills)").cr, 2000);                       // v1+v3+v4 (cancelled skipped)
  assert.equal(a("Patient Receivables").dr, 300 + 0 + 500);                         // total - received per bill
  assert.equal(a("Cash & Bank").dr, 700 + 400 + 100 + 200);                          // visit cash + advance
  assert.equal(a("Cash & Bank").cr, 50 + 300 + 100 + 2000 + 1000);                   // refund + expenses + purchase paid + supplier pay
  assert.equal(a("Supplier Payables").cr, 3000); assert.equal(a("Supplier Payables").dr, 1000);
  assert.equal(a("Purchases (stock)").dr, 5000); assert.equal(a("Expense — Electricity").dr, 300);
  assert.equal(a("Other patient receipts (IPD / advance)").cr, 200); assert.equal(a("Other patient receipts (IPD / advance)").dr, 50);
  assert.equal(J.warnings.length, 1); assert.match(J.warnings[0], /v4|600/);        // v4: total-received 500 != due 100
});
test("date range filter and empty period", () => {
  assert.equal(ctx.finJournal(D, "2026-03-05", "2026-03-05").entries.length, 2);
  const E = ctx.finJournal(D, "2030-01-01", "2030-01-31"); assert.equal(E.entries.length, 0); assert.equal(E.balanced, true);
  const R = ctx.finJournal({ visits: [{ id: "x", date: "2026-03-01", status: "Paid", total: 100.555, received: 50.1, due: 50.455 }] }, "2026-03-01", "2026-03-01"); assert.equal(R.balanced, true);
});
