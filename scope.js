"use strict";
/* Branch / Ward / Shift scope — sirf server par lagu hota hai (browser chhupane par bharosa nahi).
   User fields: branch (text), wards (ward ids), shiftName, shiftStart "HH:MM", shiftEnd "HH:MM".
   Khali = koi pabandi nahi. Owner par kabhi pabandi nahi. */
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function toMin(s) { const m = HM.exec(String(s || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }

/* user ke fields saaf karo (users store par save hone se pehle) */
function cleanScope(u) {
  const o = {};
  o.branch = String(u.branch || "").trim().slice(0, 60);
  o.wards = Array.isArray(u.wards) ? Array.from(new Set(u.wards.map(x => String(x).slice(0, 80)).filter(Boolean))).slice(0, 200) : [];
  const a = HM.test(String(u.shiftStart || "")) ? u.shiftStart : "", b = HM.test(String(u.shiftEnd || "")) ? u.shiftEnd : "";
  o.shiftStart = a && b ? a : ""; o.shiftEnd = a && b ? b : "";
  o.shiftName = o.shiftStart ? String(u.shiftName || "").trim().slice(0, 30) : "";
  return o;
}

function isRestricted(user) {
  if (!user || user.role === "owner") return false;
  return !!(String(user.branch || "").trim() || (Array.isArray(user.wards) && user.wards.length));
}

/* wardRecs: [{id, branch, _admWard}] -> null (khuli) ya Set(ward ids) */
function allowedWards(user, wardRecs) {
  if (!isRestricted(user)) return null;
  const all = (wardRecs || []).filter(w => w && w._admWard === 1);
  const br = String(user.branch || "").trim().toLowerCase();
  const inBranch = w => !br || String(w.branch || "").trim().toLowerCase() === br;
  const picked = Array.isArray(user.wards) && user.wards.length ? new Set(user.wards.map(String)) : null;
  const out = new Set();
  all.forEach(w => { if (inBranch(w) && (!picked || picked.has(String(w.id)))) out.add(String(w.id)); });
  return out;
}

/* Shift: nowMs (UTC ms), tzMin = clinic ka UTC offset (Pakistan = 300). grace = shift khatam hone ke baad handover ke minute. */
function inShift(user, nowMs, tzMin, graceMin) {
  if (!user || user.role === "owner") return { ok: true };
  const s = toMin(user.shiftStart), e = toMin(user.shiftEnd);
  if (s == null || e == null) return { ok: true };
  const d = new Date(nowMs + (Number(tzMin) || 0) * 60000), cur = d.getUTCHours() * 60 + d.getUTCMinutes();
  const g = Math.max(0, Number(graceMin) || 0), len = ((e - s) + 1440) % 1440 || 1440;
  const off = ((cur - s) + 1440) % 1440;
  const ok = off < len + g && off >= 0 && (off < len || off - len < g);
  return { ok, start: user.shiftStart, end: user.shiftEnd, name: user.shiftName || "" };
}

function wardOf(adm) { return adm ? String(adm.wardId || "") : ""; }
function admissionAllowed(allowed, adm) { return !allowed || (!!adm && allowed.has(wardOf(adm))); }

/* rows ko user ke scope mein chhaanto. admMap: admissionId -> admission record */
function filterRows(store, rows, allowed, admMap) {
  if (!allowed || !Array.isArray(rows)) return rows;
  if (store === "leads") return rows.filter(r => {
    if (!r) return false;
    if (r._admWard === 1) return allowed.has(String(r.id));
    if (r._admBed === 1) return allowed.has(String(r.wardId || ""));
    if (r._adm === 1) return allowed.has(wardOf(r));
    return true;
  });
  if (store === "nursing" || store === "hms") return rows.filter(r => {
    if (!r) return false;
    if (!r.admissionId) return true;
    return admissionAllowed(allowed, admMap && admMap[String(r.admissionId)]);
  });
  return rows;
}
function filterOne(store, rec, allowed, admMap) {
  if (!rec || !allowed) return rec;
  return filterRows(store, [rec], allowed, admMap).length ? rec : null;
}

module.exports = { toMin, cleanScope, isRestricted, allowedWards, inShift, admissionAllowed, filterRows, filterOne, wardOf };
