"use strict";
/* Hospital departments (ER, ICU, OT, Blood Bank, Ambulance, Insurance, Diet, CSSD, Housekeeping, Infection Control).
   Ek hi schema server (validation) aur browser (forms) dono istemal karte hain: naya department = sirf yahan ek entry. */
const T = (k, label, extra) => Object.assign({ k, label, type: "text" }, extra || {});
const S = (k, label, options, extra) => Object.assign({ k, label, type: "select", options }, extra || {});
const DEPTS = [
  { key: "er", title: "Emergency / Triage", icon: "🚑", read: ["emr", "nursing"], write: ["emr", "nursing"], patient: "required", ordered: true,
    statuses: ["Waiting", "In treatment", "Disposed"], lockOn: ["Disposed"], cols: ["triage", "complaint", "disposition"],
    fields: [T("arrivalDate", "Arrival date", { type: "date", req: 1 }), T("arrivalTime", "Arrival time", { type: "time", req: 1 }),
      S("mode", "Arrival mode", ["Walk-in", "Ambulance", "Referred", "Police case"], { req: 1 }), T("complaint", "Chief complaint", { req: 1 }),
      S("triage", "Triage level", ["1 - Resuscitation", "2 - Emergent", "3 - Urgent", "4 - Less urgent", "5 - Non-urgent"], { req: 1 }),
      T("vitals", "Vitals (BP, pulse, SpO2…)"), T("treatment", "Treatment given", { type: "textarea" }),
      S("disposition", "Disposition", ["Pending", "Admit", "Discharge", "Refer", "LAMA", "Expired"], { req: 1 })],
    rules: [{ status: "Disposed", field: "disposition", notEquals: "Pending", msg: "Choose the final disposition before closing the case." }] },
  { key: "icu", title: "ICU", icon: "🫀", read: ["nursing", "emr"], write: ["nursing", "emr"], patient: "required",
    statuses: ["In ICU", "Stepped down", "Discharged", "Expired"], lockOn: ["Stepped down", "Discharged", "Expired"], cols: ["bed", "diagnosis", "ventilator"],
    fields: [T("bed", "ICU bed", { req: 1 }), T("admitDate", "ICU admission date", { type: "date", req: 1 }), T("diagnosis", "Diagnosis", { req: 1 }),
      S("ventilator", "Ventilator", ["None", "Non-invasive", "Invasive"], { req: 1 }), T("plan", "Plan / notes", { type: "textarea" })],
    unique: { fields: ["bed"], statuses: ["In ICU"], msg: "This ICU bed is already occupied." } },
  { key: "ot", title: "Operation Theatre", icon: "🔪", read: ["emr", "nursing"], write: ["emr"], patient: "required", ordered: false,
    statuses: ["Scheduled", "In progress", "Completed", "Cancelled", "Postponed"], lockOn: ["Completed", "Cancelled"], cols: ["procedure", "theatre", "date", "time"],
    fields: [T("procedure", "Procedure", { req: 1 }), T("surgeon", "Surgeon", { req: 1 }), T("anaesthetist", "Anaesthetist"),
      S("theatre", "Theatre", ["OT-1", "OT-2", "OT-3", "Minor OT"], { req: 1 }), T("date", "Date", { type: "date", req: 1 }), T("time", "Start time", { type: "time", req: 1 }),
      T("duration", "Expected duration (minutes)", { type: "number", max: 1440 }), S("anaesthesia", "Anaesthesia", ["General", "Spinal", "Local", "Sedation"], { req: 1 }),
      S("consent", "Consent", ["Pending", "Taken"], { req: 1 }), T("notes", "Notes / outcome", { type: "textarea" })],
    rules: [{ status: "In progress", field: "consent", equals: "Taken", msg: "Written consent must be taken before surgery starts." }, { status: "Completed", field: "consent", equals: "Taken", msg: "Consent must be recorded as Taken." }],
    unique: { fields: ["theatre", "date", "time"], statuses: ["Scheduled", "In progress"], msg: "This theatre is already booked at that date and time." } },
  { key: "bloodbank", title: "Blood Bank", icon: "🩸", read: ["lab", "emr", "nursing"], write: ["lab"], patient: "optional", patientOn: ["Issued"], ordered: false,
    statuses: ["Available", "Reserved", "Issued", "Discarded"], lockOn: ["Issued", "Discarded"], cols: ["unitNo", "group", "component", "expiry"],
    fields: [T("unitNo", "Unit / bag number", { req: 1 }), S("group", "Blood group", ["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"], { req: 1 }),
      S("component", "Component", ["Whole blood", "PRBC", "Platelets", "FFP"], { req: 1 }), T("donor", "Donor name / ID"), T("collected", "Collected on", { type: "date", req: 1 }),
      T("expiry", "Expiry", { type: "date", req: 1 }), S("screening", "Screening (HIV, HBV, HCV, syphilis, malaria)", ["Pending", "Negative - cleared", "Reactive - reject"], { req: 1 }),
      S("crossmatch", "Cross-match", ["Not done", "Compatible", "Incompatible"], { req: 1 })],
    rules: [{ status: "Reserved", field: "screening", equals: "Negative - cleared", msg: "Only screened (negative) units can be reserved or issued." },
      { status: "Issued", field: "screening", equals: "Negative - cleared", msg: "Only screened (negative) units can be reserved or issued." },
      { status: "Issued", field: "crossmatch", equals: "Compatible", msg: "A compatible cross-match is required before issuing." },
      { status: "Issued", field: "expiry", notPast: true, msg: "This unit has expired and cannot be issued." },
      { status: "Reserved", field: "expiry", notPast: true, msg: "This unit has expired and cannot be reserved." }],
    unique: { fields: ["unitNo"], statuses: null, msg: "A unit with this number already exists." } },
  { key: "ambulance", title: "Ambulance", icon: "🚐", read: ["patients", "emr", "billing"], write: ["patients", "emr"], patient: "required", ordered: true,
    statuses: ["Requested", "Dispatched", "Completed", "Cancelled"], lockOn: ["Completed", "Cancelled"], cols: ["vehicle", "pickup", "drop", "charge"],
    fields: [T("vehicle", "Vehicle", { req: 1 }), T("driver", "Driver", { req: 1 }), T("pickup", "Pick-up", { req: 1 }), T("drop", "Drop", { req: 1 }),
      T("tripDate", "Date", { type: "date", req: 1 }), T("tripTime", "Time", { type: "time" }), T("km", "Distance (km)", { type: "number", max: 5000 }), T("charge", "Charge", { type: "number", max: 1000000 })] },
  { key: "insurance", title: "Insurance Claims", icon: "🛡️", read: ["billing"], write: ["billing"], patient: "required", ordered: true,
    statuses: ["Submitted", "Under review", "Approved", "Rejected", "Paid"], lockOn: ["Paid", "Rejected"], cols: ["company", "policyNo", "claimAmount", "approvedAmount"],
    fields: [T("company", "Insurance company", { req: 1 }), T("policyNo", "Policy / card number", { req: 1 }), T("admissionNo", "Admission no. (if IPD)"),
      T("claimAmount", "Claim amount", { type: "number", req: 1, max: 100000000 }), T("approvedAmount", "Approved amount", { type: "number", max: 100000000 }), T("remarks", "Remarks", { type: "textarea" })],
    rules: [{ status: "Approved", field: "approvedAmount", positive: true, msg: "Enter the approved amount." }, { status: "Paid", field: "approvedAmount", positive: true, msg: "Enter the approved amount." }] },
  { key: "diet", title: "Diet & Nutrition", icon: "🥗", read: ["nursing", "emr"], write: ["nursing", "emr"], patient: "required",
    statuses: ["Active", "Stopped"], lockOn: [], cols: ["dietType", "allergies"],
    fields: [S("dietType", "Diet", ["Normal", "Soft", "Liquid", "Diabetic", "Low salt", "Renal", "NPO (nothing by mouth)", "Other"], { req: 1 }), T("allergies", "Food allergies / restrictions"), T("notes", "Instructions", { type: "textarea" })] },
  { key: "cssd", title: "CSSD / Sterilization", icon: "♨️", read: ["nursing", "emr"], write: ["nursing"], patient: "none", ordered: true,
    statuses: ["Processing", "Sterile", "Failed", "Issued"], lockOn: ["Failed", "Issued"], cols: ["setName", "method", "cycleNo", "indicator"],
    fields: [T("setName", "Instrument set", { req: 1 }), S("method", "Method", ["Autoclave", "ETO", "Plasma", "Chemical"], { req: 1 }), T("cycleNo", "Cycle / load number", { req: 1 }),
      T("loadDate", "Date", { type: "date", req: 1 }), S("indicator", "Indicator result", ["Pending", "Pass", "Fail"], { req: 1 }), T("operator", "Operator")],
    rules: [{ status: "Sterile", field: "indicator", equals: "Pass", msg: "A set can be marked Sterile only after the indicator has passed." }, { status: "Issued", field: "indicator", equals: "Pass", msg: "Only sets with a passed indicator can be issued." }] },
  { key: "housekeeping", title: "Housekeeping & Maintenance", icon: "🧹", read: ["staff", "nursing"], write: ["staff", "nursing"], patient: "none", ordered: true,
    statuses: ["Open", "In progress", "Done", "Cancelled"], lockOn: ["Done", "Cancelled"], cols: ["area", "type", "priority", "assignedTo"],
    fields: [T("area", "Area / room", { req: 1 }), S("type", "Type", ["Cleaning", "Maintenance", "Biomedical equipment", "Pest control", "Linen"], { req: 1 }),
      S("priority", "Priority", ["Low", "Normal", "High"], { req: 1 }), T("description", "Description", { type: "textarea", req: 1 }), T("assignedTo", "Assigned to")] },
  { key: "infection", title: "Infection Control", icon: "🦠", read: ["nursing", "emr", "lab"], write: ["nursing", "emr", "lab"], patient: "required", ordered: true,
    statuses: ["Suspected", "Confirmed", "Resolved"], lockOn: ["Resolved"], cols: ["infection", "isolation", "source"],
    fields: [T("infection", "Infection / organism", { req: 1 }), S("site", "Site", ["Urinary", "Respiratory", "Wound / surgical site", "Bloodstream", "Gastro-intestinal", "Skin", "Other"], { req: 1 }),
      S("isolation", "Isolation", ["None", "Contact", "Droplet", "Airborne"], { req: 1 }), S("source", "Source", ["Community", "Hospital-acquired"], { req: 1 }),
      T("reportedDate", "Reported on", { type: "date", req: 1 }), T("actions", "Actions taken", { type: "textarea" })] }
];
const byKey = k => DEPTS.find(d => d.key === k) || null;
const YMD = /^\d{4}-\d{2}-\d{2}$/, HM = /^([01]\d|2[0-3]):[0-5]\d$/;
/* b se sirf schema ke fields (saaf kar ke) nikalta hai */
function pick(def, b) {
  const o = {};
  def.fields.forEach(f => { let v = b[f.k]; v = v == null ? "" : String(v).trim(); o[f.k] = v.slice(0, f.type === "textarea" ? 2000 : 300); });
  return o;
}
/* error string ya null */
function validate(def, rec, old, today) {
  if (def.statuses.indexOf(rec.status) < 0) return "Invalid status.";
  for (const f of def.fields) {
    const v = rec[f.k];
    if (!v) { if (f.req) return f.label + " is required."; continue; }
    if (f.type === "select" && f.options.indexOf(v) < 0) return f.label + ": invalid choice.";
    if (f.type === "date" && !YMD.test(v)) return f.label + ": invalid date.";
    if (f.type === "time" && !HM.test(v)) return f.label + ": invalid time.";
    if (f.type === "number") { const n = Number(v); if (!isFinite(n) || n < (f.min || 0) || n > (f.max || 10000000)) return f.label + ": invalid number."; }
  }
  if (def.ordered && old && def.statuses.indexOf(rec.status) < def.statuses.indexOf(old.status)) return "Status cannot go backwards.";
  const needPatient = def.patient === "required" || (def.patient === "optional" && (def.patientOn || []).indexOf(rec.status) >= 0);
  if (needPatient && (!rec.patientId || !rec.patientName)) return "A patient is required.";
  for (const r of def.rules || []) {
    if (r.status !== rec.status) continue;
    const v = rec[r.field];
    if (r.equals !== undefined && v !== r.equals) return r.msg;
    if (r.notEquals !== undefined && v === r.notEquals) return r.msg;
    if (r.positive && !(Number(v) > 0)) return r.msg;
    if (r.notPast && v && v < today) return r.msg;
  }
  return null;
}
module.exports = { DEPTS, byKey, pick, validate };
