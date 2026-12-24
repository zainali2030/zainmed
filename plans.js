/* ============================================================
   plans.js — Trial / Basic / Pro / Lifetime plans ka hisaab (limits, expiry, read-only).
   Koi database ya express yahan nahi; sirf saaf functions, taake test ho sakein.
   Qeematein aur limits Owner Panel > "Plans & Prices" se badalti hain (platform_config table mein save hoti hain).
   null limit = unlimited.
   ============================================================ */
"use strict";

const DEFAULT_PLANS = {
  trial:    { name: "Free Trial", price: 0,      days: 30, users: 3,    patients: 100,  ai: 10,   store: false, distributor: false },
  basic:    { name: "Basic",      price: 3000,   days: 30, users: 5,    patients: 500,  ai: 100,  store: false, distributor: false },
  pro:      { name: "Pro",        price: 7000,   days: 30, users: null, patients: null, ai: 1000, store: true,  distributor: true  },
  lifetime: { name: "Lifetime",   price: 100000, days: 0,  users: null, patients: null, ai: null, store: true,  distributor: true  }
};
const PLAN_ORDER = ["trial", "basic", "pro", "lifetime"];
const DEFAULT_YEAR_MONTHS = 10;           /* saalana lene par itne mahine ke paise (2 mahine muft) */

const numOrNull = v => (v === null || v === "" || v === undefined || v === "unlimited") ? null : (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : null);

/* limit: khali / null / "unlimited" => unlimited; number => number; kuch aur (typo) => default barkarar */
const limitVal = (v, def) => (v === undefined) ? def : (v === null || v === "" || v === "unlimited") ? null : (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : def);

/* saved config ko default plans ke upar merge karta hai (ghalat/ adhoori value default par chali jati hai) */
function normalizePlans(saved) {
  const out = { plans: {}, yearMonths: DEFAULT_YEAR_MONTHS, payInfo: "" };
  const src = saved && typeof saved === "object" ? saved : {};
  const sp = src.plans && typeof src.plans === "object" ? src.plans : {};
  PLAN_ORDER.forEach(k => {
    const d = DEFAULT_PLANS[k], s = sp[k] && typeof sp[k] === "object" ? sp[k] : {};
    out.plans[k] = {
      name: typeof s.name === "string" && s.name.trim() ? s.name.trim().slice(0, 30) : d.name,
      price: s.price === undefined ? d.price : (numOrNull(s.price) || 0),
      days: s.days === undefined ? d.days : (numOrNull(s.days) || 0),
      users: limitVal(s.users, d.users),
      patients: limitVal(s.patients, d.patients),
      ai: limitVal(s.ai, d.ai),
      store: s.store === undefined ? d.store : !!s.store,
      distributor: s.distributor === undefined ? d.distributor : !!s.distributor
    };
  });
  out.payInfo = typeof src.payInfo === "string" ? src.payInfo.slice(0, 600) : "";   /* Easypaisa / JazzCash / bank ki details (clinic ko Plan page par dikhti hain) */
  const ym = numOrNull(src.yearMonths);
  if (ym && ym >= 1 && ym <= 12) out.yearMonths = ym;
  return out;
}

const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
const parseYmd = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null; };
function addDays(dateStr, n) { const d = parseYmd(dateStr); if (!d) return null; d.setUTCDate(d.getUTCDate() + n); return ymd(d); }
function addMonths(dateStr, n) {
  const d = parseYmd(dateStr); if (!d) return null;
  const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last)); return ymd(d);
}
const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);

/* clinic row + plans + aaj ki tareekh => is waqt ka status */
function planStatus(clinic, cfg, today) {
  const plans = (cfg && cfg.plans) || normalizePlans().plans;
  const key = plans[clinic && clinic.plan] ? clinic.plan : "pro";      /* purane clinics ("plan" column se pehle ke) Pro ki tarah chalte hain */
  const p = plans[key];
  const type = (clinic && clinic.clinic_type) || "clinic";
  const lifetime = key === "lifetime";
  let exp = lifetime ? null : (clinic && clinic.expiry) || null;
  let expired = !!(exp && exp < today);
  let daysLeft = exp ? daysBetween(today, exp) : null;
  /* Self-signup free trial: ghanton mein, server ke waqt se (trial_end_ms). Sirf "trial" plan par; paid plan lagte hi ye ignore hota hai. */
  const tms = clinic && clinic.trial_end_ms != null && clinic.trial_end_ms !== "" ? Number(clinic.trial_end_ms) : null;
  let trialEndMs = null, msLeft = null;
  if (key === "trial" && Number.isFinite(tms) && tms > 0) {
    const nowMs = cfg && Number.isFinite(cfg._nowMs) ? cfg._nowMs : Date.now();
    trialEndMs = tms; msLeft = tms - nowMs; expired = msLeft <= 0; exp = ymd(new Date(tms));
    daysLeft = expired ? -Math.max(1, Math.ceil(-msLeft / 86400000)) : Math.ceil(msLeft / 86400000);
  }
  return {
    plan: key, name: p.name, price: p.price, lifetime, expiry: exp, expired, daysLeft, trialEndMs, msLeft,
    readOnly: expired,
    limits: { users: p.users, patients: p.patients, ai: p.ai },
    modules: { store: p.store || type === "medicalstore", distributor: p.distributor || type === "distributor" }
  };
}

/* renew: mojooda expiry (ya aaj, jo bhi aage ho) se mahina / saal aage */
function renewExpiry(currentExpiry, today, period, cfg) {
  const base = currentExpiry && currentExpiry > today ? currentExpiry : today;
  if (period === "year") return addMonths(base, 12);
  if (period === "month") return addMonths(base, 1);
  return null;
}

/* naye account ki shuruati expiry */
function startExpiry(planKey, today, cfg) {
  const plans = (cfg && cfg.plans) || normalizePlans().plans;
  if (planKey === "lifetime") return null;
  const p = plans[planKey] || plans.trial;
  return addDays(today, p.days || 30);
}

/* kisi store ka module (Medical Store / Distributor) */
const STORE_MODULE = { inventory: "store", diststores: "distributor", distorders: "distributor", distledger: "distributor", distmaster: "distributor" };

module.exports = { DEFAULT_PLANS, PLAN_ORDER, DEFAULT_YEAR_MONTHS, normalizePlans, planStatus, renewExpiry, startExpiry, addDays, addMonths, daysBetween, ymd, STORE_MODULE };
