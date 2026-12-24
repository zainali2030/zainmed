/* ============================================================
   mailer.js — email bhejne ka ek hi darwaza (provider badalna aasan).
   Provider ENV se: MAIL_PROVIDER = smtp | resend | brevo | log   (log sirf local development; production mein refuse)
   SMTP (Gmail): SMTP_HOST=smtp.gmail.com SMTP_PORT=465 SMTP_USER=you@gmail.com SMTP_PASS=<16-char App Password> MAIL_FROM="ZainMed <you@gmail.com>"
   Resend: RESEND_API_KEY, MAIL_FROM        Brevo: BREVO_API_KEY, MAIL_FROM
   Naya provider = registry mein ek function: async send({to,subject,text,html,from}) — baqi code ko kuch nahi badalna.
   Koi bahar ki library nahi (sirf Node ka net/tls/fetch).
   ============================================================ */
"use strict";
const net = require("net"), tls = require("tls"), crypto = require("crypto");

const clean = s => String(s == null ? "" : s).replace(/[\r\n]+/g, " ").trim();      /* header injection band */
const addrOf = s => { const m = /<([^>]+)>/.exec(String(s)); return clean(m ? m[1] : s); };
const b64 = s => Buffer.from(String(s), "utf8").toString("base64");
const encWord = s => /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + b64(s) + "?=";

function buildMessage({ from, to, subject, text, html }) {
  const boundary = "zm_" + crypto.randomBytes(12).toString("hex");
  const lines = [
    "From: " + clean(from), "To: " + clean(to), "Subject: " + encWord(clean(subject)),
    "Date: " + new Date().toUTCString(), "Message-ID: <" + crypto.randomBytes(12).toString("hex") + "@zainmed>", "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="' + boundary + '"', "",
    "--" + boundary, 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", (b64(text || "").match(/.{1,76}/g) || [""]).join("\r\n"),
    "--" + boundary, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", (b64(html || "").match(/.{1,76}/g) || [""]).join("\r\n"),
    "--" + boundary + "--", ""];
  return lines.join("\r\n");
}

/* ---- minimal SMTP client: implicit TLS (465) ya STARTTLS (587) ya plain (sirf test) ---- */
function smtpSend(o) {
  return new Promise((resolve, reject) => {
    const to = addrOf(o.to), from = addrOf(o.from);
    if (!/^[^@\s]+@[^@\s]+$/.test(to) || !/^[^@\s]+@[^@\s]+$/.test(from)) return reject(new Error("Invalid email address"));
    const secure = o.secure === undefined ? Number(o.port) === 465 : !!o.secure;
    const tlsOpts = Object.assign({ host: o.host, port: o.port, servername: o.host }, o.tls || {});
    let sock, buf = "", done = false, step = 0, starttls = false;
    const timer = setTimeout(() => fail(new Error("SMTP timeout")), o.timeoutMs || 20000);
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); try { sock && sock.destroy(); } catch (e) { /* ignore */ } err ? reject(err) : resolve(val); };
    const fail = e => finish(e);
    const msg = buildMessage(o).replace(/\r?\n\./g, "\r\n..");                  /* dot-stuffing */
    const send = l => sock.write(l + "\r\n");
    const flow = [];                                                              /* (code, text) handlers in order */
    const ehlo = () => send("EHLO zainmed.local");
    const authLogin = () => { send("AUTH LOGIN"); };
    const afterAuth = () => { send("MAIL FROM:<" + from + ">"); };
    let state = "greet", caps = "";
    const onLine = (code, text, last) => {
      if (state === "ehlo") caps += text + "\n";
      if (!last) return;
      if (state === "greet") { if (code !== 220) return fail(new Error("SMTP greeting " + code)); state = "ehlo"; return ehlo(); }
      if (state === "ehlo") {
        if (code !== 250) return fail(new Error("EHLO rejected " + code));
        if (!secure && !o.plain && !starttls && /STARTTLS/i.test(caps)) { state = "starttls"; return send("STARTTLS"); }
        if (o.user) { state = "auth1"; return authLogin(); }
        state = "mailfrom"; return afterAuth();
      }
      if (state === "starttls") {
        if (code !== 220) return fail(new Error("STARTTLS rejected " + code));
        sock.removeAllListeners("data"); starttls = true;
        sock = tls.connect(Object.assign({ socket: sock, servername: o.host }, o.tls || {}), () => { caps = ""; state = "ehlo"; ehlo(); });
        sock.on("data", onData); sock.on("error", fail); return;
      }
      if (state === "auth1") { if (code !== 334) return fail(new Error("AUTH rejected " + code)); state = "auth2"; return send(b64(o.user)); }
      if (state === "auth2") { if (code !== 334) return fail(new Error("AUTH rejected " + code)); state = "auth3"; return send(b64(o.pass)); }
      if (state === "auth3") { if (code !== 235) return fail(new Error("SMTP login failed (" + code + "). Gmail App Password check karein.")); state = "mailfrom"; return afterAuth(); }
      if (state === "mailfrom") { if (code !== 250) return fail(new Error("MAIL FROM rejected " + code)); state = "rcpt"; return send("RCPT TO:<" + to + ">"); }
      if (state === "rcpt") { if (code !== 250 && code !== 251) return fail(new Error("Recipient rejected " + code)); state = "data"; return send("DATA"); }
      if (state === "data") { if (code !== 354) return fail(new Error("DATA rejected " + code)); state = "body"; sock.write(msg + "\r\n.\r\n"); return; }
      if (state === "body") { if (code !== 250) return fail(new Error("Message rejected " + code)); state = "quit"; send("QUIT"); return finish(null, { accepted: [to] }); }
    };
    const onData = d => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const m = /^(\d{3})([ -])(.*)$/.exec(line); if (!m) continue;
        onLine(Number(m[1]), m[3], m[2] === " ");
      }
    };
    const onConnect = () => { };
    sock = secure ? tls.connect(tlsOpts, onConnect) : net.connect({ host: o.host, port: o.port }, onConnect);
    sock.on("data", onData); sock.on("error", fail); sock.on("close", () => { if (!done) fail(new Error("SMTP connection closed")); });
  });
}

/* ---- HTTP API providers (fetch inject kiya ja sakta hai: test) ---- */
async function resendSend(o) {
  const r = await o.fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + o.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ from: o.from, to: [addrOf(o.to)], subject: o.subject, html: o.html, text: o.text }) });
  if (!r.ok) throw new Error("Resend error " + r.status);
  return { accepted: [addrOf(o.to)] };
}
async function brevoSend(o) {
  const m = /^(.*)<([^>]+)>\s*$/.exec(o.from), sender = m ? { name: clean(m[1]).replace(/^"|"$/g, ""), email: clean(m[2]) } : { email: clean(o.from) };
  const r = await o.fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": o.apiKey, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sender, to: [{ email: addrOf(o.to) }], subject: o.subject, htmlContent: o.html, textContent: o.text }) });
  if (!r.ok) throw new Error("Brevo error " + r.status);
  return { accepted: [addrOf(o.to)] };
}

/* ---- registry: naya provider yahan jodein ---- */
const PROVIDERS = {
  smtp: { needs: ["SMTP_USER", "SMTP_PASS"], make: e => ({ send: m => smtpSend({ host: e.SMTP_HOST || "smtp.gmail.com", port: Number(e.SMTP_PORT) || 465, user: e.SMTP_USER, pass: String(e.SMTP_PASS).replace(/\s+/g, ""), from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html, tls: e.__tls, plain: !!e.__plain, secure: e.__secure }) }) },
  resend: { needs: ["RESEND_API_KEY"], make: (e, f) => ({ send: m => resendSend(Object.assign({ apiKey: e.RESEND_API_KEY, fetch: f }, m)) }) },
  brevo: { needs: ["BREVO_API_KEY"], make: (e, f) => ({ send: m => brevoSend(Object.assign({ apiKey: e.BREVO_API_KEY, fetch: f }, m)) }) },
  log: { needs: [], devOnly: true, make: (e, f, log) => ({ send: async m => { (log || console.log)("[MAIL:log] to=" + m.to + " subject=" + m.subject + "\n" + m.text); return { accepted: [m.to], logged: true }; } }) }
};

/* env => { configured, provider, from, send(), reason } — kabhi throw nahi karta */
function createMailer(env, opt) {
  env = env || {}; opt = opt || {};
  const name = String(env.MAIL_PROVIDER || (env.SMTP_USER ? "smtp" : "")).toLowerCase();
  const prod = !!opt.production;
  const from = clean(env.MAIL_FROM || (env.SMTP_USER ? "ZainMed <" + env.SMTP_USER + ">" : ""));
  const p = PROVIDERS[name];
  const off = reason => ({ configured: false, provider: name || "none", from, reason, send: async () => { const e = new Error("Email service is not configured: " + reason); e.code = "MAIL_NOT_CONFIGURED"; throw e; } });
  if (!p) return off("MAIL_PROVIDER / SMTP_USER set nahi");
  if (p.devOnly && prod) return off("'log' provider production mein allowed nahi");
  const miss = p.needs.filter(k => !env[k]); if (miss.length) return off(miss.join(", ") + " set nahi");
  if (!from) return off("MAIL_FROM set nahi");
  const impl = p.make(env, opt.fetch || (typeof fetch === "function" ? fetch : null), opt.log);
  return { configured: true, provider: name, from, async send(m) { return impl.send({ from, to: m.to, subject: m.subject, text: m.text || "", html: m.html || "" }); } };
}
module.exports = { createMailer, smtpSend, buildMessage, PROVIDERS };
