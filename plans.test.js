"use strict";
const test = require("node:test");
const assert = require("node:assert");
const P = require("../plans");

const cfg = P.normalizePlans(null);

test("default plans: trial 30 din, lifetime unlimited", () => {
  assert.strictEqual(cfg.plans.trial.days, 30);
  assert.strictEqual(cfg.plans.pro.users, null);
  assert.strictEqual(cfg.plans.lifetime.price, 100000);
});
test("saved prices merge over defaults, bad values ignored", () => {
  const c = P.normalizePlans({ plans: { basic: { price: "4500", users: "abc", patients: "" }, pro: { price: -5 } }, yearMonths: 11 });
  assert.strictEqual(c.plans.basic.price, 4500);
  assert.strictEqual(c.plans.basic.users, 5);             /* typo => default barkarar */
  assert.strictEqual(c.plans.basic.patients, null);       /* khali => unlimited */
  assert.strictEqual(c.yearMonths, 11);
  assert.strictEqual(c.plans.trial.price, 0);
});
test("trial clinic: days left and expiry", () => {
  const c = { plan: "trial", expiry: "2026-12-30", clinic_type: "clinic" };
  const s = P.planStatus(c, cfg, "2026-12-18");
  assert.strictEqual(s.daysLeft, 12); assert.strictEqual(s.readOnly, false);
  assert.strictEqual(s.modules.store, false);
});
test("expired => readOnly; lifetime never expires", () => {
  assert.strictEqual(P.planStatus({ plan: "basic", expiry: "2026-01-01" }, cfg, "2026-12-03").readOnly, true);
  const l = P.planStatus({ plan: "lifetime", expiry: "2020-01-01" }, cfg, "2026-12-03");
  assert.strictEqual(l.readOnly, false); assert.strictEqual(l.expiry, null); assert.strictEqual(l.limits.users, null);
});
test("old clinics without plan act as Pro, no expiry = unlimited time", () => {
  const s = P.planStatus({ expiry: null, clinic_type: "clinic" }, cfg, "2026-12-03");
  assert.strictEqual(s.plan, "pro"); assert.strictEqual(s.readOnly, false); assert.strictEqual(s.modules.store, true);
});
test("medical store account works on basic plan", () => {
  const s = P.planStatus({ plan: "basic", clinic_type: "medicalstore", expiry: null }, cfg, "2026-12-03");
  assert.strictEqual(s.modules.store, true); assert.strictEqual(s.modules.distributor, false);
});
test("renew month/year extends from later of expiry or today", () => {
  assert.strictEqual(P.renewExpiry("2026-12-20", "2026-12-03", "month", cfg), "2027-01-20");
  assert.strictEqual(P.renewExpiry("2026-01-01", "2026-12-03", "month", cfg), "2027-01-03");
  assert.strictEqual(P.renewExpiry(null, "2026-12-03", "year", cfg), "2027-12-03");
  assert.strictEqual(P.renewExpiry("2026-12-03", "2026-12-03", "lifetime", cfg), null);
});
test("month end handling", () => { assert.strictEqual(P.addMonths("2026-01-31", 1), "2026-02-28"); });
test("startExpiry", () => {
  assert.strictEqual(P.startExpiry("trial", "2026-12-03", cfg), "2027-01-02");
  assert.strictEqual(P.startExpiry("lifetime", "2026-12-03", cfg), null);
});
