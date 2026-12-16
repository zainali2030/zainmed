const test = require("node:test"), assert = require("node:assert"), M = require("./mfa");
test("RFC 6238 test vectors (SHA1, secret '12345678901234567890')", () => {
  const sec = M.b32enc(Buffer.from("12345678901234567890"));
  const at = (s) => M.hotp(sec, Math.floor(s / 30), 8);
  assert.equal(at(59), "94287082"); assert.equal(at(1111111109), "07081804"); assert.equal(at(1234567890), "89005924"); assert.equal(at(20000000000), "65353130");
});
test("base32 round trip and verify window / replay", () => {
  const s = M.genSecret(); assert.equal(s.length, 32); assert.deepEqual(M.b32dec(M.b32enc(M.b32dec(s))), M.b32dec(s));
  const now = 1700000000000, code = M.totp(s, now), st = M.stepOf(now);
  assert.equal(M.verifyTotp(s, code, now, 0), st);
  assert.equal(M.verifyTotp(s, code, now + 30000, 0), st);              /* 30 sec baad bhi chalta */
  assert.equal(M.verifyTotp(s, code, now + 95000, 0), -1);               /* 90+ sec baad nahi */
  assert.equal(M.verifyTotp(s, code, now, st), -1);                      /* replay */
  assert.equal(M.verifyTotp(s, "12345", now, 0), -1); assert.equal(M.verifyTotp(s, "abcdef", now, 0), -1); assert.equal(M.verifyTotp("", code, now, 0), -1);
  assert.equal(M.verifyTotp(s, M.totp(s, now + 30000) , now, 0), st + 1); /* agla step (clock thoda aage) */
});
test("secret sealing: round trip, wrong key and tampering fail", () => {
  const sealed = M.sealSecret("JBSWY3DPEHPK3PXP", "key1"); assert.ok(!sealed.includes("JBSWY"));
  assert.equal(M.openSecret(sealed, "key1"), "JBSWY3DPEHPK3PXP"); assert.equal(M.openSecret(sealed, "key2"), null);
  assert.equal(M.openSecret(sealed.slice(0, -4) + "AAAA", "key1"), null); assert.equal(M.openSecret("garbage", "key1"), null);
});
test("recovery codes: one use only, hashed", () => {
  const codes = M.newRecoveryCodes(8); assert.equal(codes.length, 8); assert.match(codes[0], /^[0-9a-f]{5}-[0-9a-f]{5}$/);
  const hashes = codes.map(c => M.hashRecovery(c, "k")); assert.ok(!hashes.includes(codes[0]));
  const left = M.useRecovery(hashes, codes[3].toUpperCase().replace("-", " "), "k"); assert.equal(left.length, 7); assert.ok(!left.includes(hashes[3]));
  assert.equal(M.useRecovery(left, codes[3], "k"), null); assert.equal(M.useRecovery(hashes, "nope", "k"), null); assert.equal(M.useRecovery(hashes, codes[0], "other"), null);
  assert.match(M.otpauthUrl("ZainMed", "sana@clinic", "ABC"), /^otpauth:\/\/totp\/ZainMed%3Asana%40clinic\?secret=ABC&issuer=ZainMed/);
});
