const test = require("node:test"), assert = require("node:assert");
const S = require("./signup.js");
function world(over) {
  const w = { t: 1_000_000_000_000, rows: new Map(), clinics: [], ledger: new Set(), mails: [], mailFail: false, cfg: S.normalizeCfg(over) };
  w.store = {
    async getByHash(h) { return w.rows.get(h) || null; },
    async insert(r) { w.rows.set(r.id, Object.assign({}, r)); },
    async update(id, p) { Object.assign(w.rows.get(id), p); },
    async countStartsByIp(ip, since) { return [...w.rows.values()].filter(r => r.ip === ip && r.created_ms >= since).length; },
    async countTrialsByIp(ip, since) { return w.clinics.filter(c => c.ip === ip && c.startMs >= since).length; },
    async clinicByEmailKey(k) { return w.clinics.some(c => c.emailKey === k); },
    async ledgerHas(keys) { return keys.find(k => w.ledger.has(k)) || null; },
    async codeTaken(c) { return w.clinics.some(x => x.code === c); },
    async createClinic(c) { if (c.ledgerKeys.some(k => w.ledger.has(k))) return { dupLedger: true }; c.ledgerKeys.forEach(k => w.ledger.add(k)); w.clinics.push(c); return { code: c.code }; }
  };
  w.mailer = { async send(m) { if (w.mailFail) throw Object.assign(new Error("x"), { code: w.mailFail }); w.mails.push(m); } };
  let n = 0;
  w.svc = S.createService({ store: w.store, mailer: w.mailer, getCfg: async () => w.cfg, now: () => w.t, secret: "s3", hashPassword: async p => "H(" + p + ")", passwordProblem: () => "",
    randToken: () => (++n).toString(16).padStart(64, "0"), randInt: () => 987654 });
  return w;
}
const GOOD = { fullName: "Ali Khan", email: "Ali.Khan@gmail.com", mobile: "0300 3456789", password: "Str0ng-pass-1", confirm: "Str0ng-pass-1", terms: true };
const HOSP = { hospitalName: "City Care Hospital", hospitalType: "Hospital", city: "Lahore", country: "Pakistan", address: "Main Boulevard, Gulberg" };
const rej = async (p, status, re) => { try { await p; assert.fail("should reject"); } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return e; } };

test("normalizers: email key (gmail dots/plus), mobile +92, disposable, otp hash", () => {
  assert.equal(S.normEmail("A.B+x@Gmail.com").key, "ab@gmail.com");
  assert.equal(S.normEmail("bad@@x"), null); assert.equal(S.normEmail("a..b@x.com"), null);
  assert.equal(S.normMobile("0300-3456789"), "+923003456789"); assert.equal(S.normMobile("923003456789"), "+923003456789");
  assert.equal(S.normMobile("+971503456789"), "+971503456789"); assert.equal(S.normMobile("12345"), null); assert.equal(S.normMobile("+92 2111"), null); assert.equal(S.normMobile("5553456789"), null);
  assert.equal(S.maskEmail("alikhan@gmail.com"), "a*****n@gmail.com");
  assert.notEqual(S.hashOtp("111111", "a", "s"), S.hashOtp("111111", "b", "s"));
  assert.equal(S.makeOtp(() => 42), "000042");
  assert.equal(S.normalizeCfg({ trialHours: 0 }).trialHours, 72); assert.equal(S.normalizeCfg({ trialHours: 96 }).trialHours, 96);
});

test("full journey: start -> otp mail -> verify -> complete -> trial = 72h server time", async () => {
  const w = world();
  const s = await w.svc.start(GOOD, { ip: "1.1.1.1" });
  assert.match(s.signupToken, /^[a-f0-9]{64}$/); assert.equal(s.emailMasked.includes("@gmail.com"), true);
  assert.equal(w.mails.length, 1); assert.match(w.mails[0].text, /987654/); assert.equal(w.mails[0].to, "ali.khan@gmail.com");
  const row = [...w.rows.values()][0]; assert.equal(row.pass_hash, "H(Str0ng-pass-1)"); assert.ok(!JSON.stringify(row).includes("987654")); assert.equal(row.mobile, "+923003456789");
  await rej(w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP), {}), 409, /email verify/i);
  await w.svc.verify({ signupToken: s.signupToken, otp: "987654" });
  w.t += 5000;
  const c = await w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP), { ip: "1.1.1.1" });
  assert.match(c.code, /^citycarehospital\d{3}$/); assert.equal(c.username, "ali.khan@gmail.com");
  assert.equal(c.trialEndMs, w.t + 72 * 3600000); assert.equal(c.serverNow, w.t);
  assert.equal(w.clinics.length, 1); assert.equal(w.clinics[0].trialEndMs, c.trialEndMs); assert.equal(w.mails.length, 2); assert.match(w.mails[1].subject, /72 ghante/);
  assert.equal([...w.rows.values()][0].pass_hash, "");                       /* password hash completion ke baad mita diya */
  await rej(w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP), {}), 409, /mukammal/);
});

test("trial hours come from owner config", async () => {
  const w = world({ trialHours: 24 });
  const s = await w.svc.start(GOOD, { ip: "i" }); await w.svc.verify({ signupToken: s.signupToken, otp: "987654" });
  const c = await w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP), { ip: "i" });
  assert.equal(c.trialEndMs - c.serverNow, 24 * 3600000);
});

test("OTP security: wrong attempts lock, expiry, resend cooldown + cap, new code resets attempts", async () => {
  const w = world(); const s = await w.svc.start(GOOD, { ip: "i" }), t = s.signupToken;
  for (let i = 0; i < 4; i++) await rej(w.svc.verify({ signupToken: t, otp: "000000" }), 400, /koshish baqi/);
  await rej(w.svc.verify({ signupToken: t, otp: "000000" }), 400, /hadd poori/);
  await rej(w.svc.verify({ signupToken: t, otp: "987654" }), 429, /hadd poori/);         /* sahi code bhi ab nahi chalta */
  await rej(w.svc.resend({ signupToken: t }), 429, /second baad/);                       /* cooldown */
  w.t += 61000; await w.svc.resend({ signupToken: t }); assert.equal(w.mails.length, 2);
  await w.svc.verify({ signupToken: t, otp: "987654" });                                 /* naya code, attempts reset */
  const w2 = world(); const s2 = await w2.svc.start(GOOD, { ip: "i" });
  w2.t += 11 * 60000; await rej(w2.svc.verify({ signupToken: s2.signupToken, otp: "987654" }), 410, /waqt khatam/);
  const w3 = world(); const s3 = await w3.svc.start(GOOD, { ip: "i" });
  for (let i = 0; i < 4; i++) { w3.t += 61000; await w3.svc.resend({ signupToken: s3.signupToken }); }
  w3.t += 61000; await rej(w3.svc.resend({ signupToken: s3.signupToken }), 429, /hadd/);
  await rej(w3.svc.verify({ signupToken: "zz", otp: "987654" }), 400); await rej(w3.svc.verify({ signupToken: "a".repeat(64), otp: "987654" }), 404);
  await rej(w3.svc.verify({ signupToken: s3.signupToken, otp: "12ab56" }), 400);
});

test("validation: names, disposable, weak/mismatch password, terms, mobile, hospital type", async () => {
  const w = world();
  await rej(w.svc.start(Object.assign({}, GOOD, { email: "x@mailinator.com" }), { ip: "i" }), 400, /Temporary/);
  await rej(w.svc.start(Object.assign({}, GOOD, { confirm: "other" }), { ip: "i" }), 400, /aik jaise/);
  await rej(w.svc.start(Object.assign({}, GOOD, { terms: false }), { ip: "i" }), 400, /Terms/);
  await rej(w.svc.start(Object.assign({}, GOOD, { mobile: "123" }), { ip: "i" }), 400, /country code/);
  await rej(w.svc.start(Object.assign({}, GOOD, { fullName: "A" }), { ip: "i" }), 400);
  const w2 = world(); w2.svc = S.createService({ store: w2.store, mailer: w2.mailer, getCfg: async () => w2.cfg, now: () => w2.t, secret: "s", hashPassword: async p => p, passwordProblem: p => p === "weakweak" ? "Password too common" : "" });
  await rej(w2.svc.start(Object.assign({}, GOOD, { password: "weakweak", confirm: "weakweak" }), { ip: "i" }), 400, /common/);
  const s = await w.svc.start(GOOD, { ip: "i" }); await w.svc.verify({ signupToken: s.signupToken, otp: "987654" });
  await rej(w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP, { hospitalType: "Bakery" }), {}), 400, /type/);
  await rej(w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP, { logo: "data:text/html;base64,AA" }), {}), 400, /Logo/);
  const off = world({ enabled: false }); await rej(off.svc.start(GOOD, { ip: "i" }), 403);
});

test("duplicate trial prevention: same email (any gmail form), mobile, hospital+city; IP caps", async () => {
  const w = world(); const go = async (g, h, ip) => { const s = await w.svc.start(g, { ip }); await w.svc.verify({ signupToken: s.signupToken, otp: "987654" }); return w.svc.complete(Object.assign({ signupToken: s.signupToken }, h), { ip }); };
  await go(GOOD, HOSP, "1.1.1.1");
  await rej(w.svc.start(Object.assign({}, GOOD, { email: "alikhan+2@gmail.com" }), { ip: "2.2.2.2" }), 409, /pehle se registered/);       /* dots/plus alias */
  const other = Object.assign({}, GOOD, { email: "second@yahoo.com", mobile: "03003456789" });
  const s = await w.svc.start(other, { ip: "2.2.2.2" }); await w.svc.verify({ signupToken: s.signupToken, otp: "987654" });
  await rej(w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP, { hospitalName: "Other Hosp" }), {}), 409, /mobile/);
  const o2 = Object.assign({}, GOOD, { email: "third@yahoo.com", mobile: "03113456789" });
  const s2 = await w.svc.start(o2, { ip: "3.3.3.3" }); await w.svc.verify({ signupToken: s2.signupToken, otp: "987654" });
  await rej(w.svc.complete(Object.assign({ signupToken: s2.signupToken }, HOSP, { hospitalName: "CITY care  hospital!" }), {}), 409, /hospital/);
  const ok = await w.svc.complete(Object.assign({ signupToken: s2.signupToken }, HOSP, { hospitalName: "Different Clinic" }), { ip: "3.3.3.3" }); assert.ok(ok.code);
  const w2 = world({ maxStartsPerIpDay: 2 }); await w2.svc.start(GOOD, { ip: "9" }); await w2.svc.start(Object.assign({}, GOOD, { email: "b@yahoo.com" }), { ip: "9" });
  await rej(w2.svc.start(Object.assign({}, GOOD, { email: "c@yahoo.com" }), { ip: "9" }), 429);
  const w3 = world({ maxTrialsPerIpDay: 1 }); const g3 = async (e, m, h) => { const s = await w3.svc.start(Object.assign({}, GOOD, { email: e, mobile: m }), { ip: "7" }); await w3.svc.verify({ signupToken: s.signupToken, otp: "987654" }); return w3.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP, { hospitalName: h }), { ip: "7" }); };
  await g3("a1@yahoo.com", "03001111111", "Alpha Clinic"); await rej(g3("a2@yahoo.com", "03002222222", "Beta Clinic"), 429, /trials/);
});

test("mail failures: not configured / send error => clear error, no verified path", async () => {
  const w = world(); w.mailFail = "MAIL_NOT_CONFIGURED"; await rej(w.svc.start(GOOD, { ip: "i" }), 503, /set nahi/);
  const w2 = world(); w2.mailFail = "ECONN"; await rej(w2.svc.start(GOOD, { ip: "i" }), 502);
  assert.equal([...w2.rows.values()][0].status, "mailfail");
});

test("signup session expires after configured hours", async () => {
  const w = world(); const s = await w.svc.start(GOOD, { ip: "i" }); await w.svc.verify({ signupToken: s.signupToken, otp: "987654" });
  w.t += 25 * 3600000; await rej(w.svc.complete(Object.assign({ signupToken: s.signupToken }, HOSP), {}), 410);
});
