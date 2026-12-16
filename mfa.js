/* ZainMed MFA — TOTP (RFC 6238, Google Authenticator / Microsoft Authenticator / Authy) + recovery codes.
   Sirf Node ka crypto module; koi bahar ki library nahi. */
"use strict";
const crypto = require("crypto");
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function b32enc(buf) {
  let bits = 0, val = 0, out = "";
  for (const byte of buf) { val = (val << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32dec(str) {
  const s = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, val = 0; const out = [];
  for (const ch of s) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
const genSecret = () => b32enc(crypto.randomBytes(20));

function hotp(secret, counter, digits) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", b32dec(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % Math.pow(10, digits || 6)).padStart(digits || 6, "0");
}
const stepOf = (nowMs) => Math.floor((nowMs == null ? Date.now() : nowMs) / 30000);
const totp = (secret, nowMs) => hotp(secret, stepOf(nowMs), 6);

/* Sahi code mile to uska time-step wapis (replay rokne ke liye); warna -1. +-1 step (30 sec) ki chhoot. */
function verifyTotp(secret, code, nowMs, lastStep) {
  const c = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(c) || !secret) return -1;
  const now = stepOf(nowMs);
  for (const d of [0, -1, 1]) {
    const st = now + d;
    if (st <= (Number(lastStep) || 0)) continue;                   /* ye ya isse purana code pehle use ho chuka */
    const want = Buffer.from(hotp(secret, st, 6)), got = Buffer.from(c);
    if (want.length === got.length && crypto.timingSafeEqual(want, got)) return st;
  }
  return -1;
}
const otpauthUrl = (issuer, account, secret) =>
  "otpauth://totp/" + encodeURIComponent(issuer + ":" + account) + "?secret=" + secret + "&issuer=" + encodeURIComponent(issuer) + "&algorithm=SHA1&digits=6&period=30";

/* Secret database mein plain nahi rakhte: AES-256-GCM, key = SESSION_SECRET se */
const keyOf = (secretKey) => crypto.createHash("sha256").update("zainmed-mfa|" + String(secretKey)).digest();
function sealSecret(secret, secretKey) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", keyOf(secretKey), iv);
  const enc = Buffer.concat([c.update(String(secret), "utf8"), c.final()]);
  return "v1." + iv.toString("base64") + "." + c.getAuthTag().toString("base64") + "." + enc.toString("base64");
}
function openSecret(sealed, secretKey) {
  try {
    const p = String(sealed || "").split(".");
    if (p.length !== 4 || p[0] !== "v1") return null;
    const d = crypto.createDecipheriv("aes-256-gcm", keyOf(secretKey), Buffer.from(p[1], "base64"));
    d.setAuthTag(Buffer.from(p[2], "base64"));
    return Buffer.concat([d.update(Buffer.from(p[3], "base64")), d.final()]).toString("utf8");
  } catch (e) { return null; }
}

/* Recovery codes: ek dafa istemal, sirf hash mehfooz */
function newRecoveryCodes(n) {
  const out = []; for (let i = 0; i < (n || 8); i++) { const h = crypto.randomBytes(5).toString("hex"); out.push(h.slice(0, 5) + "-" + h.slice(5)); } return out;
}
const normRecovery = (c) => String(c || "").toLowerCase().replace(/[^a-f0-9]/g, "");
const hashRecovery = (c, secretKey) => crypto.createHmac("sha256", keyOf(secretKey)).update(normRecovery(c)).digest("hex");
/* Sahi recovery code ho to bacha hua list wapis (use hua code hat jata hai), warna null */
function useRecovery(hashes, code, secretKey) {
  const n = normRecovery(code); if (n.length !== 10) return null;
  const h = hashRecovery(code, secretKey), list = Array.isArray(hashes) ? hashes : [];
  const i = list.indexOf(h); if (i < 0) return null;
  return list.slice(0, i).concat(list.slice(i + 1));
}

module.exports = { b32enc, b32dec, genSecret, hotp, totp, verifyTotp, otpauthUrl, sealSecret, openSecret, newRecoveryCodes, hashRecovery, useRecovery, stepOf };
