const test = require("node:test"), assert = require("node:assert");
const S = require("./security.js");
test("hash: sahi/ghalat password", async () => {
  const h = await S.hashPassword("Abc@12345");
  assert.ok(S.isHashed(h)); assert.ok(!h.includes("Abc@12345"));
  assert.equal(await S.verifyPassword("Abc@12345", h), true);
  assert.equal(await S.verifyPassword("abc@12345", h), false);
  assert.equal(await S.verifyPassword("", h), false);
});
test("hash: har baar alag salt", async () => {
  assert.notEqual(await S.hashPassword("same"), await S.hashPassword("same"));
});
test("legacy plain-text bhi verify hota hai (migration ke liye)", async () => {
  assert.equal(await S.verifyPassword("old123", "old123"), true);
  assert.equal(await S.verifyPassword("x", "old123"), false);
  assert.equal(await S.verifyPassword("x", ""), false);
});
test("bigra hua hash reject", async () => {
  assert.equal(await S.verifyPassword("a", "scrypt$bad"), false);
  assert.equal(await S.verifyPassword("a", "scrypt$16384$$"), false);
  assert.equal(await S.verifyPassword("a", "scrypt$999999999$YWJj$YWJj"), false);
});
test("token: sahi, tampered, expired, ghalat secret", () => {
  const t = S.signToken({ c: "abc", u: "u1" }, "sec", 60);
  assert.equal(S.verifyToken(t, "sec").u, "u1");
  assert.equal(S.verifyToken(t, "other"), null);
  const [b, s] = t.split(".");
  const evil = Buffer.from(JSON.stringify({ c: "abc", u: "admin", exp: 9999999999 })).toString("base64").replace(/=+$/, "");
  assert.equal(S.verifyToken(evil + "." + s, "sec"), null);
  assert.equal(S.verifyToken(S.signToken({ c: "a" }, "sec", -5), "sec"), null);
  assert.equal(S.verifyToken("garbage", "sec"), null);
  assert.equal(S.verifyToken(t + ".extra", "sec"), null);
  assert.equal(S.verifyToken("", "sec"), null);
});
test("login limiter: 5 galat ke baad lock, sahi login par khul", () => {
  const L = S.makeLimiter({ max: 5, windowMs: 60000, lockMs: 60000 });
  for (let i = 0; i < 4; i++) L.fail("k");
  assert.equal(L.blocked("k"), 0);
  L.fail("k");
  assert.ok(L.blocked("k") > 0);
  L.ok("k"); assert.equal(L.blocked("k"), 0);
});
test("rate limiter hit()", () => {
  const L = S.makeLimiter({ max: 3, windowMs: 60000, lockMs: 1 });
  assert.ok(L.hit("a") && L.hit("a") && L.hit("a")); assert.equal(L.hit("a"), false); assert.ok(L.hit("b"));
});
test("permissions client ke can() jaisi", () => {
  const admin = { role: "admin" }, rec = { role: "reception", permissions: ["newvisit", "patients"] };
  const ms = { role: "medicalstore" }, lab = { role: "lab" }, owner = { role: "owner" };
  assert.equal(S.canUser(admin, "delete"), true);
  assert.equal(S.canUser(admin, "users"), false);       /* users sirf owner */
  assert.equal(S.canUser(owner, "users"), true);
  assert.equal(S.canUser(rec, "delete"), false);
  assert.equal(S.canUser(rec, "newvisit"), true);
  assert.equal(S.canUser(ms, "inventory"), true); assert.equal(S.canUser(ms, "patients"), false);
  assert.equal(S.canUser(lab, "lab"), true); assert.equal(S.canUser(lab, "billing"), false);
  assert.equal(S.canUser({ role: "admin", custom: true, permissions: ["lab"] }, "billing"), false);
});
test("store write: reception visit likh sakta hai, doctors/users/inventory nahi", () => {
  const rec = { role: "reception", permissions: ["newvisit", "patients", "lab"] };
  const owner = { role: "owner" };
  assert.equal(S.canWriteStore(rec, "visits"), true);
  assert.equal(S.canWriteStore(rec, "patients"), true);
  assert.equal(S.canWriteStore(rec, "audit"), true);
  assert.equal(S.canWriteStore(rec, "counters"), false);
  assert.equal(S.canReadStore(rec, "patients"), true);
  assert.equal(S.canReadStore(rec, "payments"), false);
  assert.equal(S.canReadStore(rec, "users"), false);
  assert.equal(S.canReadStore(owner, "users"), true);
  assert.equal(S.canWriteStore(rec, "inventory"), false);
  assert.equal(S.canWriteStore(rec, "doctors"), false);
  assert.equal(S.canWriteStore(rec, "users"), false);
  assert.equal(S.canWriteStore({ role: "medicalstore" }, "inventory"), true);
  assert.equal(S.canWriteStore({ role: "medicalstore" }, "visits"), false);
  assert.equal(S.canWriteStore({ role: "distributor" }, "distorders"), true);
  assert.equal(S.canWriteStore(null, "audit"), false);
  assert.equal(S.canWriteStore({ role: "admin" }, "unknownstore"), false);
});
test("publicUser password hata deta hai", () => {
  const u = S.publicUser({ id: 1, username: "a", password: "x", passwordHash: "y", role: "admin" });
  assert.equal(u.password, undefined); assert.equal(u.passwordHash, undefined); assert.equal(u.username, "a");
});

test("nursing observations are restricted to nursing or EMR permission", () => {
  const nurse = { role: "custom", permissions: ["nursing"] };
  const doctor = { role: "custom", permissions: ["emr"] };
  const reception = { role: "reception", permissions: ["newvisit"] };
  assert.equal(S.canReadStore(nurse, "nursing"), true);
  assert.equal(S.canWriteStore(nurse, "nursing"), true);
  assert.equal(S.canReadStore(doctor, "nursing"), true);
  assert.equal(S.canWriteStore(doctor, "nursing"), true);
  assert.equal(S.canReadStore(reception, "nursing"), false);
  assert.equal(S.canWriteStore(reception, "nursing"), false);
});
