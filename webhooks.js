"use strict";
/* Outbound webhooks: signed (HMAC-SHA256), SSRF-safe, retried. Pure helpers — server.js wires them to MySQL. */
const crypto = require("crypto"), dns = require("dns").promises, net = require("net");

const EVENTS = ["visit.created", "payment.recorded", "admission.created", "admission.discharged", "lab.approved", "radiology.verified", "rx.dispensed"];
const MAX_ATTEMPTS = 5;

function isPrivateIp(ip) {
  ip = String(ip || "").toLowerCase();
  const m = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (m) ip = m[1];
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) return ip === "::1" || ip === "::" || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip);
  return true; /* unknown format: refuse */
}
async function checkUrl(raw, lookup) {
  lookup = lookup || dns.lookup;
  let u; try { u = new URL(String(raw || "")); } catch (_) { return { ok: false, reason: "Invalid URL" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "Only https:// URLs are allowed" };
  if (u.username || u.password) return { ok: false, reason: "URL must not contain credentials" };
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return { ok: false, reason: "This host is not allowed" };
  if (u.port && ["443", "8443"].indexOf(u.port) < 0) return { ok: false, reason: "Only port 443 or 8443 is allowed" };
  if (net.isIP(host)) return isPrivateIp(host) ? { ok: false, reason: "Private / internal addresses are not allowed" } : { ok: true, url: u.toString() };
  let addrs; try { addrs = await lookup(host, { all: true }); } catch (_) { return { ok: false, reason: "Host name could not be resolved" }; }
  if (!addrs || !addrs.length) return { ok: false, reason: "Host name could not be resolved" };
  if (addrs.some(a => isPrivateIp(a.address))) return { ok: false, reason: "This host points to a private / internal address" };
  return { ok: true, url: u.toString() };
}
function sign(secret, ts, body) { return "sha256=" + crypto.createHmac("sha256", String(secret)).update(String(ts) + "." + body).digest("hex"); }
function newSecret() { return "whsec_" + crypto.randomBytes(24).toString("hex"); }

/* record -> events. Only ids / amounts / statuses are sent (no patient names) to keep personal health data out of third-party systems. */
function eventsFor(store, rec, old) {
  const out = []; if (!rec) return out;
  if (store === "visits" && !old) out.push({ type: "visit.created", data: { id: rec.id, token: rec.token, date: rec.date, patientId: rec.patientId, total: rec.total } });
  if (store === "payments" && !old && rec.kind !== "closing") out.push({ type: "payment.recorded", data: { id: rec.id, kind: rec.kind || "payment", amount: rec.amount, method: rec.method, date: rec.date } });
  if (store === "leads" && rec._adm === 1) {
    if (!old) out.push({ type: "admission.created", data: { id: rec.id, admissionNo: rec.admissionNo, patientId: rec.patientId, ward: rec.wardName, bed: rec.bedNo } });
    if (old && old.status === "Admitted" && rec.status === "Discharged") out.push({ type: "admission.discharged", data: { id: rec.id, admissionNo: rec.admissionNo, patientId: rec.patientId, dischargeDate: rec.dischargeDate } });
  }
  if (store === "labreports" && rec.doctorApprovalStatus === "Approved" && !(old && old.doctorApprovalStatus === "Approved")) out.push({ type: "lab.approved", data: { id: rec.id, sampleId: rec.sampleId, patientId: rec.patientId } });
  if (store === "hms") {
    if (rec.kind === "radiology" && rec.status === "Verified" && !(old && old.status === "Verified")) out.push({ type: "radiology.verified", data: { id: rec.id, modality: rec.modality, patientId: rec.patientId } });
    if (rec.kind === "dispense" && !old) out.push({ type: "rx.dispensed", data: { id: rec.id, total: rec.total, patientId: rec.patientId } });
  }
  return out;
}
/* One HTTP delivery attempt. deps: {fetch, lookup, timeoutMs} — injectable for tests. */
async function deliver(hook, evt, deps) {
  deps = deps || {};
  const body = JSON.stringify(evt), ts = Math.floor(Date.now() / 1000), t0 = Date.now();
  const chk = await checkUrl(hook.url, deps.lookup);
  if (!chk.ok) return { ok: false, status: 0, ms: 0, error: chk.reason };
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), deps.timeoutMs || 3000);
  try {
    const r = await (deps.fetch || fetch)(chk.url, { method: "POST", redirect: "manual", signal: ctl.signal,
      headers: { "content-type": "application/json", "user-agent": "ZainMed-Webhook/1", "x-zainmed-event": evt.type, "x-zainmed-delivery": evt.id, "x-zainmed-timestamp": String(ts), "x-zainmed-signature": sign(hook.secret, ts, body) }, body });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, ms: Date.now() - t0, error: r.status >= 200 && r.status < 300 ? "" : "HTTP " + r.status };
  } catch (e) { return { ok: false, status: 0, ms: Date.now() - t0, error: e && e.name === "AbortError" ? "Timed out" : String((e && e.message) || e).slice(0, 160) }; }
  finally { clearTimeout(timer); }
}
function mkEvent(clinic, type, data) { return { id: "evt_" + crypto.randomBytes(10).toString("hex"), type, clinic, created: new Date().toISOString(), data }; }
module.exports = { EVENTS, MAX_ATTEMPTS, isPrivateIp, checkUrl, sign, newSecret, eventsFor, deliver, mkEvent };
