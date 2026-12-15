const test = require("node:test"), assert = require("node:assert/strict");
const S = require("./scope");
const wards = [{ id: "w1", _admWard: 1, branch: "Main" }, { id: "w2", _admWard: 1, branch: "Main" }, { id: "w3", _admWard: 1, branch: "Gulberg" }, { id: "w4", _admWard: 1 }];
const at = (h, m) => Date.UTC(2026, 11, 14, h, m) - 300 * 60000;   // local (UTC+5) h:m
test("restriction rules", () => {
  assert.equal(S.isRestricted({ role: "nurse" }), false);
  assert.equal(S.isRestricted({ role: "owner", branch: "Main" }), false);
  assert.equal(S.allowedWards({ role: "nurse" }, wards), null);
  assert.deepEqual([...S.allowedWards({ role: "nurse", branch: "main" }, wards)].sort(), ["w1", "w2"]);
  assert.deepEqual([...S.allowedWards({ role: "nurse", branch: "Main", wards: ["w2", "w3"] }, wards)], ["w2"]);   // w3 doosri branch
  assert.deepEqual([...S.allowedWards({ role: "nurse", wards: ["w4"] }, wards)], ["w4"]);
  assert.equal(S.allowedWards({ role: "nurse", branch: "Nowhere" }, wards).size, 0);
});
test("shift windows incl. overnight + grace", () => {
  const day = { role: "nurse", shiftStart: "07:00", shiftEnd: "15:00" };
  assert.equal(S.inShift(day, at(7, 0), 300, 30).ok, true);
  assert.equal(S.inShift(day, at(14, 59), 300, 30).ok, true);
  assert.equal(S.inShift(day, at(15, 20), 300, 30).ok, true);    // grace
  assert.equal(S.inShift(day, at(15, 31), 300, 30).ok, false);
  assert.equal(S.inShift(day, at(6, 59), 300, 30).ok, false);
  assert.equal(S.inShift(day, at(22, 0), 300, 30).ok, false);
  const night = { role: "nurse", shiftStart: "23:00", shiftEnd: "07:00" };
  assert.equal(S.inShift(night, at(23, 30), 300, 0).ok, true);
  assert.equal(S.inShift(night, at(2, 0), 300, 0).ok, true);
  assert.equal(S.inShift(night, at(7, 10), 300, 0).ok, false);
  assert.equal(S.inShift(night, at(12, 0), 300, 0).ok, false);
  assert.equal(S.inShift({ role: "nurse" }, at(3, 0), 300, 0).ok, true);       // shift set nahi
  assert.equal(S.inShift({ role: "owner", shiftStart: "07:00", shiftEnd: "08:00" }, at(3, 0), 300, 0).ok, true);
  assert.equal(S.inShift(day, Date.UTC(2026, 11, 14, 2, 0), 300, 0).ok, true); // 02:00 UTC = 07:00 local
});
test("row filtering", () => {
  const A = new Set(["w1"]), adm = { a1: { wardId: "w1" }, a2: { wardId: "w2" } };
  const leads = [{ id: "w1", _admWard: 1 }, { id: "w2", _admWard: 1 }, { id: "b1", _admBed: 1, wardId: "w1" }, { id: "b2", _admBed: 1, wardId: "w2" }, { id: "x1", _adm: 1, wardId: "w1" }, { id: "x2", _adm: 1, wardId: "w2" }, { id: "x3", _adm: 1, wardId: "" }, { id: "crm" }];
  assert.deepEqual(S.filterRows("leads", leads, A, adm).map(r => r.id), ["w1", "b1", "x1", "crm"]);
  assert.equal(S.filterRows("leads", leads, null, adm).length, 8);
  const hms = [{ id: 1, admissionId: "a1" }, { id: 2, admissionId: "a2" }, { id: 3, admissionId: "gone" }, { id: 4 }];
  assert.deepEqual(S.filterRows("hms", hms, A, adm).map(r => r.id), [1, 4]);
  assert.deepEqual(S.filterRows("nursing", hms, A, adm).map(r => r.id), [1, 4]);
  assert.equal(S.filterRows("patients", [{ id: 1 }], A, adm).length, 1);
  assert.equal(S.filterOne("hms", { admissionId: "a2" }, A, adm), null);
  assert.ok(S.filterOne("hms", { admissionId: "a1" }, A, adm));
});
test("cleanScope sanitises", () => {
  assert.deepEqual(S.cleanScope({ branch: " Main ", wards: ["w1", "w1", "", 5], shiftStart: "07:00", shiftEnd: "15:00", shiftName: "Morning" }), { branch: "Main", wards: ["w1", "5"], shiftStart: "07:00", shiftEnd: "15:00", shiftName: "Morning" });
  assert.deepEqual(S.cleanScope({ shiftStart: "7am", shiftEnd: "15:00", shiftName: "x" }), { branch: "", wards: [], shiftStart: "", shiftEnd: "", shiftName: "" });
});

test("branch stamping, branch guard and OPD filtering", () => {
  const names = ["Main", "Gulberg"];
  assert.equal(S.stampBranch({ role: "reception", branch: "gulberg" }, "Main", names, null), "Gulberg");   // pabandi wala: apni branch, header nahi
  assert.equal(S.stampBranch({ role: "admin" }, "main", names, null), "Main");                              // header se
  assert.equal(S.stampBranch({ role: "admin" }, "Nowhere", names, null), "");                               // ghalat naam nahi lagta
  assert.equal(S.stampBranch({ role: "owner" }, "Gulberg", names, null), "Gulberg");
  assert.equal(S.stampBranch({ role: "reception", branch: "Main" }, "", [], null), "");                     // branch list nahi => kuch nahi
  assert.equal(S.stampBranch({ role: "reception", branch: "Main" }, "Gulberg", names, { branch: "Gulberg" }), "Gulberg"); // purana record badalta nahi
  assert.equal(S.stampBranch({ role: "reception", branch: "Main" }, "", names, { id: 1 }), "");
  assert.equal(S.branchAllowed({ role: "reception", branch: "Main" }, { branch: "main" }), true);
  assert.equal(S.branchAllowed({ role: "reception", branch: "Main" }, { branch: "Gulberg" }), false);
  assert.equal(S.branchAllowed({ role: "reception", branch: "Main" }, {}), false);                          // bina branch wala record chhupa
  assert.equal(S.branchAllowed({ role: "reception" }, { branch: "Gulberg" }), true);
  assert.equal(S.branchAllowed({ role: "owner", branch: "Main" }, { branch: "Gulberg" }), true);
  const rows = [{ id: 1, branch: "Main" }, { id: 2, branch: "Gulberg" }, { id: 3 }];
  assert.deepEqual(S.filterRows("visits", rows, null, {}, "Main").map(r => r.id), [1]);
  assert.deepEqual(S.filterRows("visits", rows, null, {}, "").map(r => r.id), [1, 2, 3]);
  assert.equal(S.filterRows("patients", rows, null, {}, "Main").length, 3);                                  // patients shared
  const hms = [{ id: 1, kind: "radiology", branch: "Main" }, { id: 2, kind: "radiology", branch: "Gulberg" }, { id: 3, kind: "mar_dose", admissionId: "a1" }];
  assert.deepEqual(S.filterRows("hms", hms, new Set(["w1"]), { a1: { wardId: "w1" } }, "Main").map(r => r.id), [1, 3]);
  assert.equal(S.filterOne("payments", { branch: "Gulberg" }, null, {}, "Main"), null);
});
