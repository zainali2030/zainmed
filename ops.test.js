const test = require("node:test"), assert = require("node:assert");
const O = require("./ops.js"), S = require("./security.js");

test("password policy", () => {
  assert.ok(O.passwordProblem("abc12", "u"));            /* chhota */
  assert.ok(O.passwordProblem("password123", "u"));      /* aam */
  assert.ok(O.passwordProblem("Zain12345", "zain12345")); /* username jaisa */
  assert.ok(O.passwordProblem("aaaaaaaaaa", "u"));       /* ek harf */
  assert.ok(O.passwordProblem("onlyletters", "u"));      /* sirf harf, chhota */
  assert.equal(O.passwordProblem("Clinic#2026x", "u"), "");
  assert.equal(O.passwordProblem("abcd1234xyz", "u"), "");
});

test("session revoke: logout, logout-all, purane token", () => {
  const u0 = { id: "1", username: "a" };
  assert.equal(O.sessionRevoked(u0, { v: 0, j: "x" }), false);
  assert.equal(O.sessionRevoked(u0, {}), false);                       /* purana token (bina v/j) chalta rahe */
  const u1 = O.withLogout(u0, { j: "tok1", exp: Math.floor(Date.now() / 1000) + 600 }, false);
  assert.equal(O.sessionRevoked(u1, { v: 0, j: "tok1" }), true);       /* is token ka logout */
  assert.equal(O.sessionRevoked(u1, { v: 0, j: "tok2" }), false);      /* doosra device chalta hai */
  const u2 = O.withLogout(u1, { j: "tok2" }, true);
  assert.equal(u2.tokenVersion, 1);
  assert.equal(O.sessionRevoked(u2, { v: 0, j: "tok2" }), true);       /* sab devices band */
  assert.equal(O.sessionRevoked(null, { v: 0 }), true);
});

test("session revoke: expired entries saaf, list chhoti", () => {
  let u = { rev: [{ j: "old", e: 1 }] };
  u = O.withLogout(u, { j: "n", exp: Math.floor(Date.now() / 1000) + 100 }, false);
  assert.deepEqual(u.rev.map(r => r.j), ["n"]);
  for (let i = 0; i < 80; i++) u = O.withLogout(u, { j: "t" + i, exp: Math.floor(Date.now() / 1000) + 100 }, false);
  assert.ok(u.rev.length <= 50);
});

const sample = () => O.makeClinicBackup("abc", { records: [
  { clinic: "abc", store: "patients", id: "p1", data: "{\"id\":\"p1\"}" }, { clinic: "abc", store: "visits", id: "v1", data: { id: "v1" } }],
  counters: [{ ckey: "abc:patientSeq_2026", cval: 7 }, { ckey: "other:x", cval: 1 }] });

test("backup: pack/unpack plain aur encrypted, ghalat key", () => {
  const o = sample();
  const p = O.packBackup(o, ""); assert.equal(p.enc, false);
  assert.deepEqual(O.unpackBackup(p.buf, "").tables.records.length, 2);
  const k = "a-long-secret-key-123";
  const e = O.packBackup(o, k); assert.equal(e.enc, true); assert.equal(e.buf.slice(0, 4).toString(), "ZMB1");
  assert.ok(!e.buf.toString("latin1").includes("patients"));          /* andar ka text nazar nahi aata */
  assert.equal(O.unpackBackup(e.buf, k).clinic, "abc");
  assert.throws(() => O.unpackBackup(e.buf, "wrong-key-wrong-key"), /Wrong backup key/);
  assert.throws(() => O.unpackBackup(e.buf, ""), /no backup key/);
  const t = Buffer.from(e.buf); t[t.length - 5] ^= 0xff;               /* file kharab */
  assert.throws(() => O.unpackBackup(t, k));
});

test("backup verify: theek, checksum toota, ghalat clinic, malformed", () => {
  assert.equal(O.verifyBackupObject(sample(), { clinic: "abc" }).ok, true);
  const bad = sample(); bad.tables.records[0].data = "{\"id\":\"HACKED\"}";
  const v = O.verifyBackupObject(bad, {}); assert.equal(v.ok, false); assert.match(v.errors.join(" "), /Checksum/);
  const wrong = O.verifyBackupObject(sample(), { clinic: "xyz" }); assert.equal(wrong.ok, false);
  const mix = O.makeClinicBackup("abc", { records: [{ clinic: "abc", store: "patients", id: "1", data: "{}" }, { clinic: "zzz", store: "patients", id: "2", data: "{}" }] });
  assert.match(O.verifyBackupObject(mix, { clinic: "abc" }).errors.join(" "), /other clinics/);
  const mal = O.makeClinicBackup("abc", { records: [{ clinic: "abc", store: "patients" }] });
  assert.match(O.verifyBackupObject(mal, {}).errors.join(" "), /malformed/);
  assert.equal(O.verifyBackupObject(null).ok, false);
  assert.equal(O.verifyBackupObject({ format: "zainmed-clinic-backup", schemaVersion: 99, tables: {} }).ok, false);
  const old = { format: "zainmed-full-backup", schemaVersion: 1, tables: { records: [] } };  /* purana format: checksum nahi */
  const vo = O.verifyBackupObject(old, {}); assert.equal(vo.ok, true); assert.ok(vo.warnings.length);
});

function fakePool(failOn) {
  const log = []; let released = false;
  const conn = { async query(sql, p) { log.push(sql.split(" ").slice(0, 3).join(" ")); if (failOn && sql.indexOf(failOn) === 0) throw new Error("boom"); return [[]]; }, release() { released = true; } };
  return { log, conn, get released() { return released; }, async getConnection() { return conn; } };
}
test("restore: transaction chalti hai, sirf us clinic ka data", async () => {
  const p = fakePool();
  const r = await O.restoreClinic(p, sample(), "abc", {});
  assert.equal(r.restoredRecords, 2); assert.equal(r.restoredCounters, 1);   /* other:x shamil nahi */
  assert.equal(p.log[0], "START TRANSACTION"); assert.equal(p.log[p.log.length - 1], "COMMIT");
  assert.ok(p.released);
});
test("restore: beech mein error aaye to ROLLBACK, COMMIT nahi", async () => {
  const p = fakePool("INSERT INTO records");
  await assert.rejects(() => O.restoreClinic(p, sample(), "abc", {}), /boom/);
  assert.ok(p.log.includes("ROLLBACK")); assert.ok(!p.log.includes("COMMIT")); assert.ok(p.released);
});
test("restore: kharab / ghalat clinic ka backup connection tak pahunchta hi nahi", async () => {
  const p = fakePool(); let used = false; p.getConnection = async () => { used = true; return p.conn; };
  const bad = sample(); bad.tables.records[0].data = "x";
  await assert.rejects(() => O.restoreClinic(p, bad, "abc", {}), /rejected/);
  await assert.rejects(() => O.restoreClinic(p, sample(), "other", {}), /rejected/);
  assert.equal(used, false);
});

test("retention: har kind ke naye N rakhta hai, failed ko nahi chhoota", () => {
  const L = []; for (let i = 0; i < 10; i++) L.push({ id: "d" + i, kind: "daily", status: "ok", created: "2026-01-" + String(10 + i) });
  L.push({ id: "f1", kind: "daily", status: "failed", created: "2026-01-01" });
  const del = O.retentionDeletes(L);
  assert.deepEqual(del.sort(), ["d0", "d1", "d2"]);                   /* 10 mein se sab se purane 3 */
  assert.ok(!del.includes("f1"));
});

test("shared limiter: DB chale to lock; DB toote to in-memory fallback", async () => {
  /* fallback test: pool hamesha error */
  const fb = S.makeLimiter({ max: 3, windowMs: 60000, lockMs: 60000 });
  const lim = O.makeSharedLimiter({ getPool: () => ({ query: async () => { throw new Error("db down"); } }), name: "t", max: 3, windowMs: 60000, lockMs: 60000, fallback: fb });
  assert.equal(await lim.blocked("k"), 0);
  for (let i = 0; i < 3; i++) await lim.fail("k");
  assert.ok((await lim.blocked("k")) > 0);
  await lim.ok("k"); assert.equal(await lim.blocked("k"), 0);
  assert.equal(await lim.hit("h"), true); assert.equal(await lim.hit("h"), true); assert.equal(await lim.hit("h"), true); assert.equal(await lim.hit("h"), false);
  /* pool na ho */
  const none = O.makeSharedLimiter({ getPool: () => null, name: "t", max: 1, windowMs: 1000, lockMs: 1000, fallback: S.makeLimiter({ max: 1, windowMs: 1000, lockMs: 1000 }) });
  await none.fail("z"); assert.ok((await none.blocked("z")) > 0);
});
test("shared limiter: DB ke sahi jawab par lock dikhata hai", async () => {
  const calls = [];
  const pool = { query: async (sql, p) => { calls.push(sql); if (sql.startsWith("SELECT lock_until")) return [[{ lock_until: Date.now() + 5000 }]]; return [[]]; } };
  const lim = O.makeSharedLimiter({ getPool: () => pool, name: "login", max: 8, windowMs: 1000, lockMs: 1000 });
  assert.ok((await lim.blocked("a|c|u")) > 4000);
  await lim.fail("a|c|u"); assert.ok(calls.some(c => c.startsWith("INSERT INTO rate_limits")));
});

test("migrations: sirf pending chalti hain, tarteeb se, before hook", async () => {
  const applied = [], ran = [], hook = [];
  const pool = { async query(sql, p) { if (sql.startsWith("SELECT version")) return [[{ version: 1 }]]; if (sql.startsWith("INSERT INTO schema_migrations")) applied.push(p[0]); return [[]]; } };
  const list = [{ version: 3, name: "c", up: async () => ran.push(3) }, { version: 1, name: "a", up: async () => ran.push(1) }, { version: 2, name: "b", up: async () => ran.push(2) }];
  const r = await O.runMigrations(pool, list, null, async pending => { hook.push(pending.map(m => m.version).join(",")); throw new Error("backup fail"); });
  assert.deepEqual(r, [2, 3]); assert.deepEqual(ran, [2, 3]); assert.deepEqual(applied, [2, 3]); assert.deepEqual(hook, ["3,2"]);
});

test("restore: webhooks bhi wapas aate hain (sirf apni clinic ke), purane backup mein table na ho to chhede nahi jate", async () => {
  const withHooks = O.makeClinicBackup("abc", { records: [{ clinic: "abc", store: "patients", id: "1", data: "{}" }], counters: [],
    webhooks: [{ id: "wh_1", clinic: "abc", url: "https://x.com/h", secret: "s", events: "[\"visit.created\"]", active: 1 }, { id: "wh_2", clinic: "zzz", url: "https://y.com/h", secret: "s", events: "[]", active: 1 }] });
  const p = fakePool(); const r = await O.restoreClinic(p, withHooks, "abc", {});
  assert.equal(r.restoredWebhooks, 1); assert.ok(p.log.includes("DELETE FROM webhooks"));
  const p2 = fakePool(); const r2 = await O.restoreClinic(p2, sample(), "abc", {});
  assert.equal(r2.restoredWebhooks, 0); assert.ok(!p2.log.includes("DELETE FROM webhooks"));
});
