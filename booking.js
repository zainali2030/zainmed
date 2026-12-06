"use strict";
/* ============================================================
   TASK 3 (v1.3.0) — ONLINE APPOINTMENT BOOKING (public, bina login)
   Yeh file database se alag hai (db adapter bahar se aata hai), isliye is ka poora logic test ho sakta hai.
   server.js sirf routes + MySQL adapter deta hai.
============================================================ */

/*SLOTS-START*/
const APPT_ACTIVE = ["Pending", "Confirmed", "Completed"];          /* yeh statuses slot gher kar rakhte hain */
const DEFAULT_APPT = { enabled: false, advanceDays: 14, minHoursAhead: 2, allowCancel: true, allowReschedule: true, cancelHours: 4,
  maxActivePerMobile: 3, autoConfirm: false, closedDates: [], doctors: {} };
/* config "appointments" store ke ek khaas record (id: appt_config) mein rehti hai — settings mein nahi, kyunke settings sirf Owner badal sakta hai */
const APPT_CFG_ID = "appt_config";
function apptCfg(rec) {
  const a = Object.assign({}, DEFAULT_APPT, (rec && rec.cfg) || {});
  a.doctors = a.doctors || {}; a.closedDates = Array.isArray(a.closedDates) ? a.closedDates : [];
  return a;
}
function pad2(n) { return String(n).padStart(2, "0"); }
function hm2min(s) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "")); if (!m) return -1; const h = +m[1], mi = +m[2]; return h > 23 || mi > 59 ? -1 : h * 60 + mi; }
function min2hm(n) { return pad2(Math.floor(n / 60)) + ":" + pad2(n % 60); }
function validDate(s) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ""))) return false; const d = new Date(s + "T00:00:00Z"); return !isNaN(d) && d.toISOString().slice(0, 10) === s; }
function weekday(dateStr) { return new Date(dateStr + "T00:00:00Z").getUTCDay(); }
function addDays(dateStr, n) { const d = new Date(dateStr + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function normPhone(s) { let d = String(s || "").replace(/\D/g, ""); if (d.indexOf("0092") === 0) d = d.slice(4); else if (d.indexOf("92") === 0 && d.length >= 12) d = d.slice(2); if (d && d[0] !== "0" && d.length === 10) d = "0" + d; return d; }
function nowParts(tz, at) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz || "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const o = {}; f.formatToParts(at || new Date()).forEach(p => { o[p.type] = p.value; });
  return { date: o.year + "-" + o.month + "-" + o.day, min: (+o.hour % 24) * 60 + (+o.minute) };
}
/* ek doctor ke us din ke tamam slots (schedule + closed dates se) — opts.ignoreOnline: admin manual booking ke liye */
function genSlots(dcfg, dateStr, closedDates, opts) {
  opts = opts || {};
  if (!dcfg || !validDate(dateStr)) return [];
  if (!dcfg.online && !opts.ignoreOnline) return [];
  if ((closedDates || []).indexOf(dateStr) >= 0) return [];
  const day = (dcfg.days || {})[String(weekday(dateStr))];
  if (!day || !day.on) return [];
  const step = Math.min(120, Math.max(5, Number(dcfg.slotMins) || 15)), out = [];
  (day.r || []).slice(0, 3).forEach(r => {
    const a = hm2min(r && r[0]), b = hm2min(r && r[1]);
    if (a < 0 || b < 0) return;
    for (let t = a; t + step <= b; t += step) { const hm = min2hm(t); if (out.indexOf(hm) < 0) out.push(hm); }
  });
  return out.sort();
}
/* slots + kitne free: opts {now:{date,min}, minHoursAhead, ignoreOnline, skipId} */
function slotInfo(cfg, doctorId, dateStr, appts, opts) {
  opts = opts || {};
  const dcfg = cfg.doctors[doctorId], cap = Math.max(1, Number(dcfg && dcfg.perSlot) || 1);
  const all = genSlots(dcfg, dateStr, cfg.closedDates, opts), now = opts.now;
  const cut = now ? now.min + Math.round((opts.minHoursAhead || 0) * 60) : -1;
  return all.filter(t => {
    if (!now) return true;
    if (dateStr < now.date) return false;
    if (dateStr === now.date && hm2min(t) < cut) return false;
    return true;
  }).map(t => {
    const booked = (appts || []).filter(a => a.doctorId === doctorId && a.date === dateStr && a.time === t && APPT_ACTIVE.indexOf(a.status) >= 0 && a.id !== opts.skipId).length;
    return { t: t, booked: booked, free: Math.max(0, cap - booked) };
  });
}
/*SLOTS-END*/

const crypto = require("crypto");
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newBookingId(taken) {
  for (let k = 0; k < 20; k++) {
    const b = crypto.randomBytes(6); let s = "ZM-"; for (let i = 0; i < 6; i++) s += ALPHA[b[i] % ALPHA.length];
    if (!taken || !taken.has(s)) return s;
  }
  return "ZM-" + Date.now().toString(36).toUpperCase().slice(-6);
}
const nameKey = s => String(s || "").toLowerCase().replace(/[^a-z0-9؀-ۿ ]/g, " ").replace(/\s+/g, " ").trim();
const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const bad = (status, msg, code) => ({ status, body: { ok: false, error: msg, code: code || "BAD" } });
const good = body => ({ status: 200, body: Object.assign({ ok: true }, body) });
const maskName = n => { const p = String(n || "").trim().split(/\s+/); return p.length > 1 ? p[0] + " " + p[p.length - 1][0] + "." : (p[0] || ""); };
const maskPhone = m => { const d = normPhone(m); return d.length >= 7 ? d.slice(0, 4) + "•••" + d.slice(-2) : ""; };

/* ---- har request ke liye clinic + settings ---- */
async function open(ctx, code, forWrite) {
  const c = await ctx.db.getClinic(code);
  if (!c) return { err: bad(404, "Clinic not found.", "NOCLINIC") };
  if (!c.active) return { err: bad(403, "This clinic is not accepting online bookings.", "INACTIVE") };
  const settings = (await ctx.db.getSettings(code)) || {}, cfg = apptCfg(await ctx.db.getRecord(code, "appointments", APPT_CFG_ID));
  if (!cfg.enabled) return { err: bad(403, "Online appointment booking is not available right now.", "DISABLED") };
  if (forWrite && c.readOnly) return { err: bad(403, "Online booking is temporarily unavailable. Please call the clinic.", "READONLY") };
  return { c, settings, cfg, now: nowParts(ctx.tz, ctx.now && ctx.now()) };
}
const apptView = (a, cfg, now) => {
  const minsTo = (hm2min(a.time) - now.min) + (Math.round((new Date(a.date + "T00:00:00Z") - new Date(now.date + "T00:00:00Z")) / 86400000)) * 1440;
  const open = a.status === "Pending" || a.status === "Confirmed";
  return { bookingId: a.bookingId, status: a.status, doctorId: a.doctorId, doctorName: a.doctorName, specialization: a.specialization || "", date: a.date, time: a.time, name: maskName(a.name),
    queueNo: a.queueNo || null, token: a.token || null,
    canCancel: open && cfg.allowCancel && minsTo >= cfg.cancelHours * 60, canReschedule: open && cfg.allowReschedule && (a.reschedCount || 0) < 2 && minsTo >= cfg.cancelHours * 60,
    note: a.status === "Cancelled" ? (a.cancelBy === "patient" ? "Cancelled by you" : "Cancelled by the clinic") : "" };
};

const handlers = {
  /* clinic ki maloomat + online doctors */
  async info(ctx, code) {
    const o = await open(ctx, code, false); if (o.err) return o.err;
    const { c, settings, cfg, now } = o;
    const docs = (await ctx.db.list(code, "doctors")).filter(d => d && d.active !== false && cfg.doctors[d.id] && cfg.doctors[d.id].online)
      .map(d => ({ id: d.id, name: d.name, specialization: d.specialization || "", qualification: d.qualification || "", fee: Number(d.fee) || 0 }));
    const logo = settings.logoDataUrl && String(settings.logoDataUrl).length < 400000 ? settings.logoDataUrl : "";
    return good({ clinic: { name: settings.clinicName || c.name, tagline: settings.tagline || "", address: settings.address || c.address || "", phone: settings.phone || c.phone || "", phone2: settings.phone2 || "", timing: settings.timing || "", logo },
      doctors: docs, today: now.date, advanceDays: cfg.advanceDays, policy: { allowCancel: cfg.allowCancel, allowReschedule: cfg.allowReschedule, cancelHours: cfg.cancelHours }, autoConfirm: cfg.autoConfirm });
  },
  /* un dinon ki list jin mein kam az kam ek free slot hai */
  async availability(ctx, code, q) {
    const o = await open(ctx, code, false); if (o.err) return o.err;
    const { cfg, now } = o, did = clean(q.doctor, 80);
    if (!cfg.doctors[did] || !cfg.doctors[did].online) return bad(404, "Doctor not found.", "NODOC");
    const appts = await ctx.db.list(code, "appointments"), days = [];
    for (let i = 0; i <= cfg.advanceDays; i++) {
      const d = addDays(now.date, i), s = slotInfo(cfg, did, d, appts, { now, minHoursAhead: cfg.minHoursAhead }), free = s.filter(x => x.free > 0).length;
      if (free) days.push({ date: d, free });
    }
    return good({ doctor: did, days });
  },
  async slots(ctx, code, q) {
    const o = await open(ctx, code, false); if (o.err) return o.err;
    const { cfg, now } = o, did = clean(q.doctor, 80), date = String(q.date || "");
    if (!cfg.doctors[did] || !cfg.doctors[did].online) return bad(404, "Doctor not found.", "NODOC");
    if (!validDate(date) || date > addDays(now.date, cfg.advanceDays)) return bad(400, "Please choose a valid date.", "BADDATE");
    const appts = await ctx.db.list(code, "appointments");
    return good({ date, slots: slotInfo(cfg, did, date, appts, { now, minHoursAhead: cfg.minHoursAhead }).map(x => ({ t: x.t, free: x.free > 0 })) });
  },
  async book(ctx, code, b) {
    const o = await open(ctx, code, true); if (o.err) return o.err;
    const { cfg, now } = o;
    if (b.website) return bad(400, "Invalid request.", "SPAM");                                /* honeypot */
    const did = clean(b.doctorId, 80), date = String(b.date || ""), time = String(b.time || "");
    const name = clean(b.name, 80), mobile = normPhone(b.mobile), ageN = String(b.age == null ? "" : b.age).trim();
    if (name.length < 2) return bad(400, "Please enter the patient's name.", "NAME");
    if (mobile.length < 10 || mobile.length > 13) return bad(400, "Please enter a valid mobile number (e.g. 0300-1234567).", "MOBILE");
    if (ageN !== "" && (!/^\d{1,3}(\.\d)?$/.test(ageN) || Number(ageN) > 150)) return bad(400, "Please enter a valid age.", "AGE");
    const gender = ["Male", "Female", "Other"].indexOf(b.gender) >= 0 ? b.gender : "";
    const ageUnit = ["Years", "Months", "Days"].indexOf(b.ageUnit) >= 0 ? b.ageUnit : "Years";
    if (!cfg.doctors[did] || !cfg.doctors[did].online) return bad(404, "This doctor is not available for online booking.", "NODOC");
    if (!validDate(date) || date < now.date || date > addDays(now.date, cfg.advanceDays)) return bad(400, "Please choose a valid date.", "BADDATE");
    const doc = (await ctx.db.list(code, "doctors")).find(d => d && d.id === did && d.active !== false);
    if (!doc) return bad(404, "This doctor is not available for online booking.", "NODOC");
    const patients = await ctx.db.list(code, "patients");
    let linked = null;
    const pid = clean(b.patientId, 30);
    if (pid) {
      const dig = pid.replace(/\D/g, "");
      linked = patients.find(p => p && normPhone(p.mobile) === mobile && (String(p.patientId).toLowerCase() === pid.toLowerCase() || (dig.length >= 3 && String(p.patientId).replace(/\D/g, "").endsWith(dig)))) || null;
      if (!linked) return bad(404, "Patient ID and mobile number do not match our records. Please check, or leave Patient ID empty to book as a new patient.", "NOPATIENT");
    } else {
      const m = patients.filter(p => p && normPhone(p.mobile) === mobile && nameKey(p.name) === nameKey(name));
      if (m.length === 1) linked = m[0];
    }
    return ctx.db.locked(code, "lock|" + did + "|" + date, async tx => {
      const appts = await tx.list("appointments");
      const s = slotInfo(cfg, did, date, appts, { now, minHoursAhead: cfg.minHoursAhead }).find(x => x.t === time);
      if (!s) return bad(400, "This time is not available. Please pick another slot.", "NOSLOT");
      if (s.free < 1) return bad(409, "Sorry, this slot was just booked by someone else. Please choose another time.", "TAKEN");
      const mine = appts.filter(a => normPhone(a.mobile) === mobile && (a.status === "Pending" || a.status === "Confirmed") && a.date >= now.date);
      if (mine.some(a => a.doctorId === did && a.date === date)) return bad(409, "You already have an appointment with this doctor on this date (" + mine.find(a => a.doctorId === did && a.date === date).bookingId + ").", "DUP");
      if (mine.length >= cfg.maxActivePerMobile) return bad(429, "You already have " + mine.length + " upcoming appointments. Please attend or cancel one first.", "LIMIT");
      const taken = new Set(appts.map(a => a.bookingId));
      const nowIso = new Date(ctx.now ? ctx.now() : Date.now()).toISOString();
      const rec = { id: "ap_" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex"), bookingId: newBookingId(taken), source: "online",
        status: cfg.autoConfirm ? "Confirmed" : "Pending", queue: "", doctorId: did, doctorName: doc.name, specialization: doc.specialization || "", date, time,
        durationMins: Number(cfg.doctors[did].slotMins) || 15, patientId: linked ? linked.patientId : "", name: linked ? linked.name : name, mobile: b.mobile ? clean(b.mobile, 20) : mobile,
        age: ageN, ageUnit, gender: gender || (linked && linked.gender) || "", reason: clean(b.reason, 200), createdAt: nowIso, updatedAt: nowIso, createdBy: "online",
        history: [{ at: nowIso, by: "patient", action: "BOOKED" }] };
      await tx.put("appointments", rec);
      return good({ booking: Object.assign(apptView(rec, cfg, now), { fullName: rec.name, mobile: maskPhone(rec.mobile), existingPatient: !!linked, autoConfirm: cfg.autoConfirm }) });
    });
  },
  /* status: bookingId se (ya mobile se) */
  async status(ctx, code, b) {
    const o = await open(ctx, code, false); if (o.err) return o.err;
    const { cfg, now } = o, id = clean(b.bookingId, 20).toUpperCase(), mob = normPhone(b.mobile);
    if (!id && mob.length < 10) return bad(400, "Please enter your Booking ID or mobile number.", "NEED");
    const appts = await ctx.db.list(code, "appointments");
    let list = id ? appts.filter(a => a.bookingId === id && (!mob || normPhone(a.mobile) === mob)) : appts.filter(a => normPhone(a.mobile) === mob);
    list = list.sort((a, b2) => (b2.date + b2.time) < (a.date + a.time) ? -1 : 1).slice(0, 8);
    if (!list.length) return bad(404, "No appointment found. Please check your details.", "NOTFOUND");
    return good({ appointments: list.map(a => apptView(a, cfg, now)) });
  },
  async cancel(ctx, code, b) {
    const o = await open(ctx, code, true); if (o.err) return o.err;
    const { cfg, now } = o, id = clean(b.bookingId, 20).toUpperCase(), mob = normPhone(b.mobile);
    if (!id || mob.length < 10) return bad(400, "Booking ID and mobile number are required.", "NEED");
    if (!cfg.allowCancel) return bad(403, "Online cancellation is not allowed. Please call the clinic.", "POLICY");
    return ctx.db.locked(code, "lock|bk|" + id, async tx => {
      const a = (await tx.list("appointments")).find(x => x.bookingId === id && normPhone(x.mobile) === mob);
      if (!a) return bad(404, "No appointment found. Please check your details.", "NOTFOUND");
      if (a.status !== "Pending" && a.status !== "Confirmed") return bad(409, "This appointment is already " + a.status.toLowerCase() + ".", "STATE");
      if (!apptView(a, cfg, now).canCancel) return bad(403, "Appointments can only be cancelled at least " + cfg.cancelHours + " hours before the time. Please call the clinic.", "POLICY");
      const nowIso = new Date(ctx.now ? ctx.now() : Date.now()).toISOString();
      const upd = Object.assign({}, a, { status: "Cancelled", cancelBy: "patient", cancelReason: clean(b.reason, 200) || "Cancelled by patient", queue: "", updatedAt: nowIso, history: (a.history || []).concat([{ at: nowIso, by: "patient", action: "CANCELLED" }]) });
      await tx.put("appointments", upd);
      return good({ booking: apptView(upd, cfg, now) });
    });
  },
  async reschedule(ctx, code, b) {
    const o = await open(ctx, code, true); if (o.err) return o.err;
    const { cfg, now } = o, id = clean(b.bookingId, 20).toUpperCase(), mob = normPhone(b.mobile), date = String(b.date || ""), time = String(b.time || "");
    if (!id || mob.length < 10) return bad(400, "Booking ID and mobile number are required.", "NEED");
    if (!cfg.allowReschedule) return bad(403, "Online rescheduling is not allowed. Please call the clinic.", "POLICY");
    if (!validDate(date) || date < now.date || date > addDays(now.date, cfg.advanceDays)) return bad(400, "Please choose a valid date.", "BADDATE");
    const first = (await ctx.db.list(code, "appointments")).find(x => x.bookingId === id && normPhone(x.mobile) === mob);
    if (!first) return bad(404, "No appointment found. Please check your details.", "NOTFOUND");
    return ctx.db.locked(code, "lock|" + first.doctorId + "|" + date, async tx => {
      const appts = await tx.list("appointments"), a = appts.find(x => x.id === first.id);
      if (!a) return bad(404, "No appointment found. Please check your details.", "NOTFOUND");
      if (a.status !== "Pending" && a.status !== "Confirmed") return bad(409, "This appointment is already " + a.status.toLowerCase() + ".", "STATE");
      if (!apptView(a, cfg, now).canReschedule) return bad(403, "This appointment can no longer be rescheduled online (at least " + cfg.cancelHours + " hours before, max 2 times). Please call the clinic.", "POLICY");
      const s = slotInfo(cfg, a.doctorId, date, appts, { now, minHoursAhead: cfg.minHoursAhead, skipId: a.id }).find(x => x.t === time);
      if (!s) return bad(400, "This time is not available. Please pick another slot.", "NOSLOT");
      if (s.free < 1) return bad(409, "Sorry, this slot was just booked by someone else. Please choose another time.", "TAKEN");
      if (appts.some(x => x.id !== a.id && normPhone(x.mobile) === mob && x.doctorId === a.doctorId && x.date === date && (x.status === "Pending" || x.status === "Confirmed")))
        return bad(409, "You already have another appointment with this doctor on that date.", "DUP");
      const nowIso = new Date(ctx.now ? ctx.now() : Date.now()).toISOString();
      const upd = Object.assign({}, a, { date, time, status: cfg.autoConfirm ? "Confirmed" : "Pending", queue: "", queueNo: null, reschedCount: (a.reschedCount || 0) + 1, updatedAt: nowIso,
        history: (a.history || []).concat([{ at: nowIso, by: "patient", action: "RESCHEDULED", from: a.date + " " + a.time, to: date + " " + time }]) });
      await tx.put("appointments", upd);
      return good({ booking: apptView(upd, cfg, now) });
    });
  }
};

module.exports = { handlers, apptCfg, APPT_CFG_ID, genSlots, slotInfo, hm2min, min2hm, validDate, weekday, addDays, normPhone, nowParts, maskName, maskPhone, newBookingId, APPT_ACTIVE, DEFAULT_APPT };
