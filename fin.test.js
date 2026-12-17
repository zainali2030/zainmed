const test = require("node:test"), assert = require("node:assert"), SEC = require("./security");
test("PO approve/receive/cancel only Admin/Owner (backend)", () => {
  const nurse = { role: "pharmacist", denied: [] }, cadm = { role: "admin", custom: true };
  const draft = { kind: "po", status: "Draft" };
  assert.equal(SEC.moneyViolation(nurse, "inventory", draft, null), null, "draft create ok");
  assert.match(SEC.moneyViolation(nurse, "inventory", { kind: "po", status: "Approved" }, draft), /Only the Admin or Owner/);
  assert.match(SEC.moneyViolation(nurse, "inventory", { kind: "po", status: "Received" }, { kind: "po", status: "Approved" }), /Only/);
  assert.match(SEC.moneyViolation(cadm, "inventory", { kind: "po", status: "Cancelled" }, draft), /Only/);
  assert.equal(SEC.moneyViolation(nurse, "inventory", { kind: "po", status: "Approved", note: "x" }, { kind: "po", status: "Approved" }), null, "unchanged status ok");
  assert.equal(SEC.moneyViolation({ role: "admin" }, "inventory", { kind: "po", status: "Approved" }, draft), null);
  assert.equal(SEC.moneyViolation({ role: "owner" }, "inventory", { kind: "po", status: "Approved" }, draft), null);
  assert.equal(SEC.moneyViolation(nurse, "inventory", { kind: "purchase", status: "Approved" }, null), null, "other kinds untouched");
});
