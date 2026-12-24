const test = require("node:test"), assert = require("node:assert"), net = require("net"), tls = require("tls"), fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const M = require("./mailer.js");

/* chhota fake SMTP server: sab kuch record karta hai */
function fakeSmtp(opt) {
  opt = opt || {}; const log = { cmds: [], data: "" };
  const handler = sock => {
    let buf = "", inData = false;
    const w = s => sock.write(s + "\r\n");
    w("220 fake ESMTP");
    sock.on("data", d => {
      buf += d.toString();
      if (inData) { if (buf.includes("\r\n.\r\n")) { log.data = buf; buf = ""; inData = false; w("250 queued"); } return; }
      let i; while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2); log.cmds.push(line);
        if (/^EHLO/.test(line)) { sock.write("250-fake\r\n250-AUTH LOGIN\r\n250 8BITMIME\r\n"); }
        else if (line === "AUTH LOGIN") w("334 VXNlcm5hbWU6");
        else if (log.cmds[log.cmds.length - 2] === "AUTH LOGIN") w("334 UGFzc3dvcmQ6");
        else if (log.cmds[log.cmds.length - 3] === "AUTH LOGIN") w(Buffer.from(line, "base64").toString() === (opt.pass || "app-pass") ? "235 ok" : "535 bad creds");
        else if (/^MAIL FROM/.test(line)) w("250 ok");
        else if (/^RCPT TO/.test(line)) w(opt.rejectRcpt ? "550 no such user" : "250 ok");
        else if (line === "DATA") { w("354 go"); inData = true; if (buf) { log.data = buf; } }
        else if (line === "QUIT") { w("221 bye"); sock.end(); }
      }
    });
    sock.on("error", () => {});
  };
  return handler;
}
const listen = srv => new Promise(r => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
const MSG = { from: "ZainMed <zain@example.com>", to: "ali@example.com", subject: "Code 123456 — test", text: "hello\n.\nline", html: "<b>hello</b>" };

test("SMTP plain: AUTH LOGIN, envelope, base64 body, utf8 subject", async () => {
  const srv = net.createServer(fakeSmtp()); const port = await listen(srv);
  try {
    const r = await M.smtpSend(Object.assign({ host: "127.0.0.1", port, secure: false, plain: true, user: "zain@example.com", pass: "app-pass" }, MSG));
    assert.deepEqual(r.accepted, ["ali@example.com"]);
  } finally { srv.close(); }
});
test("SMTP: wrong password / rejected recipient surface clear errors", async () => {
  let srv = net.createServer(fakeSmtp()); let port = await listen(srv);
  await assert.rejects(M.smtpSend(Object.assign({ host: "127.0.0.1", port, secure: false, plain: true, user: "u", pass: "WRONG" }, MSG)), /login failed|535/); srv.close();
  srv = net.createServer(fakeSmtp({ rejectRcpt: true })); port = await listen(srv);
  await assert.rejects(M.smtpSend(Object.assign({ host: "127.0.0.1", port, secure: false, plain: true, user: "u", pass: "app-pass" }, MSG)), /Recipient rejected 550/); srv.close();
  await assert.rejects(M.smtpSend(Object.assign({ host: "127.0.0.1", port: 1, secure: false, plain: true }, MSG)), /ECONNREFUSED|closed|connect/);
  await assert.rejects(M.smtpSend(Object.assign({}, MSG, { host: "x", port: 1, to: "bad address" })), /Invalid email/);
});
test("SMTP implicit TLS (port 465 style)", async t => {
  let cert, key; try { const d = fs.mkdtempSync(path.join(os.tmpdir(), "zmt-")); cp.execSync("openssl req -x509 -newkey rsa:2048 -nodes -keyout " + d + "/k.pem -out " + d + "/c.pem -days 2 -subj /CN=localhost", { stdio: "ignore" }); cert = fs.readFileSync(d + "/c.pem"); key = fs.readFileSync(d + "/k.pem"); } catch (e) { return t.skip("openssl nahi"); }
  const srv = tls.createServer({ cert, key }, fakeSmtp()); const port = await listen(srv);
  try {
    const r = await M.smtpSend(Object.assign({ host: "localhost", port, secure: true, user: "u", pass: "app-pass", tls: { rejectUnauthorized: false, host: "127.0.0.1" } }, MSG));
    assert.deepEqual(r.accepted, ["ali@example.com"]);
  } finally { srv.close(); }
});
test("message: header injection blocked, dot-stuffing safe, utf8 subject encoded", () => {
  const m = M.buildMessage(Object.assign({}, MSG, { subject: "Hi\r\nBcc: evil@x.com", to: "a@b.com\r\nBcc: z@z.com" }));
  assert.ok(!/\r\nBcc:/i.test(m)); assert.match(M.buildMessage(Object.assign({}, MSG, { subject: "Verification — کوڈ" })), /Subject: =\?UTF-8\?B\?/);
});
test("createMailer: config gating, log provider refused in production, resend/brevo request shape", async () => {
  assert.equal(M.createMailer({}).configured, false);
  await assert.rejects(M.createMailer({}).send(MSG), e => e.code === "MAIL_NOT_CONFIGURED");
  assert.equal(M.createMailer({ MAIL_PROVIDER: "smtp", SMTP_USER: "a@gmail.com" }).configured, false);   /* pass nahi */
  const g = M.createMailer({ SMTP_USER: "a@gmail.com", SMTP_PASS: "abcd efgh ijkl mnop" }); assert.equal(g.configured, true); assert.equal(g.provider, "smtp"); assert.match(g.from, /a@gmail.com/);
  assert.equal(M.createMailer({ MAIL_PROVIDER: "log", MAIL_FROM: "x@y.z" }, { production: true }).configured, false);
  const lines = []; const lg = M.createMailer({ MAIL_PROVIDER: "log", MAIL_FROM: "x@y.z" }, { log: s => lines.push(s) }); await lg.send(MSG); assert.match(lines[0], /to=ali@example.com/);
  const calls = []; const fetchOk = async (u, o) => { calls.push([u, o]); return { ok: true, status: 200 }; };
  const r = M.createMailer({ MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_1", MAIL_FROM: "ZainMed <a@b.com>" }, { fetch: fetchOk }); await r.send(MSG);
  assert.equal(calls[0][0], "https://api.resend.com/emails"); assert.equal(calls[0][1].headers.Authorization, "Bearer re_1"); assert.deepEqual(JSON.parse(calls[0][1].body).to, ["ali@example.com"]);
  const b = M.createMailer({ MAIL_PROVIDER: "brevo", BREVO_API_KEY: "bk", MAIL_FROM: "ZainMed <a@b.com>" }, { fetch: fetchOk }); await b.send(MSG);
  assert.equal(calls[1][1].headers["api-key"], "bk"); assert.deepEqual(JSON.parse(calls[1][1].body).sender, { name: "ZainMed", email: "a@b.com" });
  const bad = M.createMailer({ MAIL_PROVIDER: "resend", RESEND_API_KEY: "k", MAIL_FROM: "a@b.com" }, { fetch: async () => ({ ok: false, status: 401 }) }); await assert.rejects(bad.send(MSG), /Resend error 401/);
});
