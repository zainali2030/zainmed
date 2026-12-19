const test=require("node:test"),assert=require("node:assert"),fs=require("fs"),vm=require("vm"),SEC=require("./security");
const src=fs.readFileSync(__dirname+"/server.js","utf8");
const a=src.indexOf("const HMS_APPEND_ONLY"),b=src.indexOf('app.put("/api/:store"');
function mk(rows){const pool={async query(sql,p){if(sql.indexOf("JSON_EXTRACT")>=0)return [(rows.__dup||[]).map(d=>({id:"o",data:JSON.stringify(d)}))];const id=p[p.length-1],st=/store='(\w+)'/.exec(sql);const k=(st?st[1]:"hms")+":"+id;return [rows[k]?[{data:JSON.stringify(rows[k])}]:[]]}};
 const ctx={SEC,pool,JSON,Number,String,Array,Date,scopeWriteGuard:async()=>null,DEPT:require("./departments"),todayStr:()=>"2026-12-13"};vm.createContext(ctx);vm.runInContext(src.slice(a,b)+";this.f=hmsPrepare",ctx);return ctx.f}
const U=(perms,name)=>({username:name||"u",role:"staff",custom:true,permissions:perms});
async function run(f,user,body,id="x1"){let out={};const res={status(c){out.code=c;return this},json(j){out.err=j.error}};const r=await f({user,owner:false,clinic:"c",clinicType:"clinic"},res,id,body);return {r,out}}
const P={patientId:"1",patientName:"A"};
test("radiology flow and locks",async()=>{
 let f=mk({});
 assert.ok((await run(f,U(["emr"]),{...P,kind:"radiology",status:"Requested",modality:"X-Ray",study:"Chest"})).r);
 assert.match((await run(f,U(["emr"]),{...P,kind:"radiology",status:"Reported",modality:"X-Ray",study:"Chest",findings:"a",impression:"b"})).out.err,/radiology staff/);
 assert.match((await run(f,U(["ultrasound"]),{...P,kind:"radiology",status:"Reported",modality:"X-Ray",study:"Chest"})).out.err,/Findings/);
 f=mk({"hms:x1":{kind:"radiology",status:"Reported",reportedBy:"rad1",modality:"X-Ray",study:"c"}});
 assert.match((await run(f,U(["ultrasound"],"rad1"),{...P,kind:"radiology",status:"Verified",modality:"X-Ray",study:"c",findings:"a",impression:"b"})).out.err,/different person/);
 const v=await run(f,U(["ultrasound"],"rad2"),{...P,kind:"radiology",status:"Verified",modality:"X-Ray",study:"c",findings:"a",impression:"b"});assert.equal(v.r.locked,true);
 f=mk({"hms:x1":{kind:"radiology",status:"Verified",locked:true}});
 assert.match((await run(f,U(["ultrasound"]),{...P,kind:"radiology",status:"Verified",modality:"X-Ray",study:"c",findings:"a",impression:"b"})).out.err,/locked/);
});
test("kind permissions and append-only",async()=>{
 let f=mk({});
 assert.equal((await run(f,U(["nursing"]),{...P,kind:"discharge",status:"Draft"})).out.code,403);
 assert.equal((await run(f,U(["nursing"]),{...P,kind:"mar_order",status:"Active",drug:"d",dose:"1",route:"IV",frequency:"BD",admissionId:"a"})).out.code,403);
 f=mk({"hms:x1":{kind:"dispense"}});
 assert.match((await run(f,U(["inventory"]),{...P,kind:"dispense",status:"Dispensed",items:[{name:"a",qty:1,price:1}]})).out.err,/final/);
 assert.match((await run(mk({}),U(["inventory"]),{...P,kind:"dispense",status:"Dispensed",items:[{name:"a",qty:0,price:1}]})).out.err,/quantity/);
 assert.ok(!SEC.hmsKindOk(U(["nursing"]),"dispense","read","clinic"));
});
test("mar dose requires admitted patient and active order",async()=>{
 const adm={_adm:1,status:"Admitted",patientId:"1"},ord={kind:"mar_order",status:"Active",admissionId:"a1",drug:"D",dose:"1",route:"IV"};
 const body={...P,kind:"mar_dose",status:"Given",orderId:"o1",admissionId:"a1",date:"2026-12-13",time:"10:30"};
 assert.ok((await run(mk({"leads:a1":adm,"hms:o1":ord}),U(["nursing"]),body)).r);
 assert.match((await run(mk({"leads:a1":{...adm,status:"Discharged"},"hms:o1":ord}),U(["nursing"]),body)).out.err,/admitted/);
 assert.match((await run(mk({"leads:a1":adm,"hms:o1":{...ord,status:"Stopped"}}),U(["nursing"]),body)).out.err,/not active/);
 assert.match((await run(mk({"leads:a1":adm,"hms:o1":ord}),U(["nursing"]),{...body,status:"Held"})).out.err,/reason/);
});
test("discharge finalize locks",async()=>{
 const f=mk({});assert.match((await run(f,U(["emr"]),{...P,kind:"discharge",status:"Finalized"})).out.err,/required/);
 assert.equal((await run(f,U(["emr"]),{...P,kind:"discharge",status:"Finalized",diagnosis:"x",condition:"Stable"})).r.locked,true);
});
function mkLab(rows,cfg){const pool={async query(sql,p){const k="labreports:"+p[p.length-1];return [rows[k]?[{data:JSON.stringify(rows[k])}]:[]]}};
 const ctx={pool,JSON,Date,String,approvalCfg:async()=>cfg||{}};vm.createContext(ctx);vm.runInContext(src.slice(src.indexOf("async function labPrepare"),src.indexOf('app.put("/api/:store"'))+";this.f=labPrepare",ctx);return ctx.f}
async function runLab(f,body,owner,user){let out={};const res={status(c){out.code=c;return this},json(j){out.err=j.error}};const r=await f({user:user||{username:"tech"},owner:!!owner,clinic:"c"},res,"x1",body);return{r,out}}
test("lab: approved is locked, approval needs verification, critical needs ack",async()=>{
 let f=mkLab({"labreports:x1":{doctorApprovalStatus:"Approved"}});
 assert.equal((await runLab(f,{a:1})).out.code,409);
 assert.ok((await runLab(f,{a:1},true)).r);
 f=mkLab({});
 assert.match((await runLab(f,{doctorApprovalStatus:"Approved",verificationStatus:"Pending",approvedBy:"Dr"})).out.err,/verified/);
 assert.match((await runLab(f,{doctorApprovalStatus:"Approved",verificationStatus:"Verified",approvedBy:""})).out.err,/name/);
 assert.match((await runLab(f,{verificationStatus:"Verified",criticalValues:[{name:"K"}]})).out.err,/critical/);
 const ok=await runLab(f,{verificationStatus:"Verified",criticalValues:[{name:"K"}],criticalNotifiedTo:"Dr A"});assert.equal(ok.r.verifiedBy,"tech");
});
test("lab: critical value detection",()=>{
 const h=fs.readFileSync(__dirname+"/index.html","utf8"),a=h.indexOf("const LB_CRIT_DEFAULT"),b=h.indexOf("const lbOwner");
 const ctx={app:{settings:{}},String,Array,parseFloat};vm.createContext(ctx);vm.runInContext(h.slice(a,b)+";this.f=lbCritical",ctx);
 const mk=rows=>({tests:[{rows:rows.map(([n,v,u])=>({n,v,u}))}]});
 assert.equal(ctx.f(mk([["Haemoglobin","6.1","g/dL"],["Potassium","4.1"],["Platelet Count","15000"]])).length,2);
 assert.equal(ctx.f(mk([["Hb","13"],["Platelets","250000"],["Glucose","95"],["Creatinine","1.0"],["Remarks","abc"]])).length,0);
 assert.equal(ctx.f(mk([["Random Blood Sugar","32"]])).length,1);
});
test("permission change diff records what changed",()=>{
 const a=src.indexOf("const PERM_FIELDS"),b=src.indexOf("async function logPermChange");
 const ctx={JSON,Array,Set};vm.createContext(ctx);vm.runInContext(src.slice(a,b)+";this.f=permDiff",ctx);
 const d=ctx.f({role:"nurse",permissions:["a","b"],active:true},{role:"nurse",permissions:["b","c"],active:false});
 assert.deepEqual(Array.from(d),["permissions +[c] -[a]","active: true -> false"]);
 assert.equal(ctx.f({role:"x",permissions:["a"]},{role:"x",permissions:["a"]}).length,0);
});
test("nursing care: intake/output, care plan, escalation rules",async()=>{
 const adm={_adm:1,status:"Admitted",patientId:"1"};
 const F=(rows)=>mk({"leads:a1":adm,...rows});
 const io={...P,kind:"io",status:"Recorded",admissionId:"a1",direction:"Intake",type:"Oral",ml:"250",date:"2026-12-13",time:"09:00"};
 assert.equal((await run(F({}),U(["nursing"]),io)).r.ml,250);
 assert.equal((await run(F({}),U(["emr"]),io)).out.code,403);
 assert.match((await run(F({}),U(["nursing"]),{...io,ml:0})).out.err,/Amount/);
 assert.match((await run(mk({"leads:a1":{...adm,status:"Discharged"}}),U(["nursing"]),io)).out.err,/not currently admitted/);
 assert.match((await run(F({"hms:x1":{kind:"io"}}),U(["nursing"]),io)).out.err,/final/);
 const cp={...P,kind:"careplan",status:"Active",admissionId:"a1",problem:"p",goal:"g",interventions:"i"};
 assert.ok((await run(F({}),U(["nursing"]),cp)).r);assert.match((await run(F({}),U(["nursing"]),{...cp,goal:""})).out.err,/required/);
 const es={...P,kind:"escalation",status:"Open",admissionId:"a1",reason:"BP 80/50",priority:"Critical"};
 assert.equal((await run(F({}),U(["nursing"],"nur1"),es)).r.raisedBy,"nur1");
 assert.match((await run(F({}),U(["emr"]),es)).out.err,/nursing/);
 const open={kind:"escalation",status:"Open",reason:"BP",priority:"Critical",raisedBy:"nur1"};
 const ack={...es,status:"Acknowledged",ackNote:"Fluids started"};
 assert.match((await run(F({"hms:x1":open}),U(["nursing"]),ack)).out.err,/doctor/);
 const ok=await run(F({"hms:x1":open}),U(["emr"],"dr1"),ack);assert.equal(ok.r.ackBy,"dr1");assert.equal(ok.r.locked,true);
 assert.match((await run(F({"hms:x1":open}),U(["emr"]),{...ack,ackNote:""})).out.err,/action/);
 assert.match((await run(F({}),U(["emr"]),ack)).out.err,/open escalation/);
});

test("departments: schema validation, locks, rules, unique",async()=>{
 const ER={...P,kind:"dept_er",status:"Waiting",arrivalDate:"2026-12-13",arrivalTime:"10:00",mode:"Walk-in",complaint:"Chest pain",triage:"2 - Emergent",disposition:"Pending"};
 const er=await run(mk({}),U(["nursing"]),ER);assert.ok(er.r);assert.equal(er.r.locked,false);
 assert.match((await run(mk({}),U(["nursing"]),{...ER,triage:"9"})).out.err,/invalid choice/);
 assert.match((await run(mk({}),U(["nursing"]),{...ER,complaint:""})).out.err,/required/);
 assert.match((await run(mk({}),U(["nursing"]),{...ER,status:"Disposed"})).out.err,/final disposition/);
 assert.equal((await run(mk({}),U(["nursing"]),{...ER,status:"Disposed",disposition:"Admit"})).r.locked,true);
 assert.match((await run(mk({"hms:x1":{kind:"dept_er",status:"In treatment"}}),U(["nursing"]),ER)).out.err,/backwards/);
 assert.equal((await run(mk({}),U(["inventory"]),ER)).out.code,403);
 assert.match((await run(mk({"hms:x1":{kind:"dept_er",status:"Disposed",locked:true}}),U(["nursing"]),ER)).out.err,/locked/);
 const clean=await run(mk({}),U(["nursing"]),{...ER,evil:"<script>",locked:false,by:"fake"});assert.equal(clean.r.evil,undefined);assert.equal(clean.r.by,"u");
 const OT={...P,kind:"dept_ot",status:"Scheduled",procedure:"Appendectomy",surgeon:"Dr A",theatre:"OT-1",date:"2026-12-14",time:"09:00",anaesthesia:"Spinal",consent:"Pending"};
 assert.ok((await run(mk({}),U(["emr"]),OT)).r);
 assert.match((await run(mk({}),U(["emr"]),{...OT,status:"In progress"})).out.err,/consent/i);
 const dup=mk({});dup.__t=1;const rows={__dup:[{status:"Scheduled"}]};
 assert.match((await run(mk(rows),U(["emr"]),OT)).out.err,/already booked/);
 assert.ok((await run(mk({__dup:[{status:"Cancelled"}]}),U(["emr"]),OT)).r);
 const BB={kind:"dept_bloodbank",status:"Available",unitNo:"U1",group:"O+",component:"PRBC",collected:"2026-12-01",expiry:"2026-12-20",screening:"Pending",crossmatch:"Not done"};
 assert.ok((await run(mk({}),U(["lab"]),BB)).r);
 assert.match((await run(mk({}),U(["lab"]),{...BB,status:"Issued",...P})).out.err,/screened/);
 assert.match((await run(mk({}),U(["lab"]),{...BB,status:"Issued",screening:"Negative - cleared",...P})).out.err,/cross-match/);
 assert.match((await run(mk({}),U(["lab"]),{...BB,status:"Issued",screening:"Negative - cleared",crossmatch:"Compatible"})).out.err,/patient/);
 assert.match((await run(mk({}),U(["lab"]),{...BB,expiry:"2026-12-01",status:"Reserved",screening:"Negative - cleared",...P})).out.err,/expired/);
 assert.equal((await run(mk({}),U(["lab"]),{...BB,status:"Issued",screening:"Negative - cleared",crossmatch:"Compatible",...P})).r.locked,true);
 const CS={kind:"dept_cssd",status:"Processing",setName:"Minor set",method:"Autoclave",cycleNo:"7",loadDate:"2026-12-13",indicator:"Pending"};
 assert.ok((await run(mk({}),U(["nursing"]),CS)).r);assert.match((await run(mk({}),U(["nursing"]),{...CS,status:"Sterile"})).out.err,/indicator/);
 assert.match((await run(mk({}),U(["nursing"]),{...CS,status:"Sterile",indicator:"Pass",cycleNo:"x".repeat(5),loadDate:"13/12"})).out.err,/invalid date/);
 const INS={...P,kind:"dept_insurance",status:"Approved",company:"X",policyNo:"1",claimAmount:"5000"};
 assert.match((await run(mk({}),U(["billing"]),INS)).out.err,/approved amount/);
});

test("Auditor role (dashboard+reports) koi clinical/financial store write nahi kar sakta", () => {
  const SEC = require("./security");
  const u = { role: "auditor", permissions: ["dashboard", "reports"] };
  const writable = Object.keys(SEC.STORE_WRITE).filter(s => SEC.canWriteStore(u, s, "clinic"));
  assert.deepEqual(writable.filter(s => s !== "audit"), []);
  assert.equal(SEC.hmsKindOk(u, "mar_dose", "write", "clinic"), false);
  assert.equal(SEC.hmsKindOk(u, "dept_er", "write", "clinic"), false);
});
test("Lab Supervisor sirf lab/report wale stores likh sakta hai, nursing/pharmacy nahi", () => {
  const SEC = require("./security");
  const u = { role: "labsupervisor", permissions: ["dashboard", "lab", "reports", "patients"] };
  assert.equal(SEC.canWriteStore(u, "labreports", "clinic"), true);
  assert.equal(SEC.canWriteStore(u, "inventory", "clinic"), false);
  assert.equal(SEC.hmsKindOk(u, "mar_dose", "write", "clinic"), false);
});

test("Per-action permissions server par lagti hain (add/edit/delete) — owner/admin exempt", () => {
  const SEC = require("./security");
  const u = { role: "reception", permissions: ["billing", "patients"], denied: ["delete:patients", "edit:billing", "add:patients"] };
  assert.equal(SEC.actDenied(u, "patients", "delete", "clinic"), true);
  assert.equal(SEC.actDenied(u, "patients", "edit", "clinic"), false);
  assert.equal(SEC.actDenied(u, "payments", "edit", "clinic"), true);
  assert.equal(SEC.actDenied(u, "payments", "add", "clinic"), false);
  assert.equal(SEC.actDenied(Object.assign({}, u, { role: "owner" }), "patients", "delete", "clinic"), false);
  assert.equal(SEC.actDenied({ role: "admin", permissions: [], denied: ["delete:patients"] }, "patients", "delete", "clinic"), false);
  // store jahan user ke paas doosra permission path bhi hai: sab deny na hon to allow
  const v = { role: "reception", permissions: ["emr", "patients"], denied: ["add:patients"] };
  assert.equal(SEC.actDenied(v, "patients", "add", "clinic"), false);
});
test("Refund / discount rokna: server error deta hai", () => {
  const SEC = require("./security");
  const u = { role: "cashier", permissions: ["billing"], denied: ["refund:billing", "discount:billing"] };
  assert.match(SEC.moneyViolation(u, "payments", { kind: "refund", amount: 500 }, null), /refund/i);
  assert.equal(SEC.moneyViolation(u, "payments", { kind: "payment", amount: 500 }, null), null);
  assert.match(SEC.moneyViolation(u, "visits", { discount: 100 }, { discount: 50 }), /discount/i);
  assert.equal(SEC.moneyViolation(u, "visits", { discount: 50 }, { discount: 50 }), null);
  assert.equal(SEC.moneyViolation(u, "visits", { discount: 0 }, { discount: 50 }), null);
  assert.equal(SEC.moneyViolation({ role: "cashier", permissions: ["billing"], denied: [] }, "payments", { kind: "refund", amount: 5 }, null), null);
  assert.equal(SEC.moneyViolation({ role: "owner" }, "payments", { kind: "refund", amount: 5 }, null), null);
});

test("clinical notes: SOAP, round, referral, follow-up, addendum rules",async()=>{
 const adm={_adm:1,status:"Admitted",patientId:"1",admissionNo:"A1",wardName:"W",bedNo:"3"};
 const F=rows=>mk({"leads:a1":adm,...rows});
 const n={...P,kind:"note",status:"Final",noteType:"SOAP Note",subjective:"s",objective:"o",assessment:"a",plan:"p",junk:"x"};
 const ok=(await run(F({}),U(["emr"]),n)).r;
 assert.ok(ok&&ok.locked&&!ok.junk);
 assert.equal((await run(F({}),U(["nursing"]),n)).out.code,403);
 assert.match((await run(F({}),U(["emr"]),{...n,assessment:"",plan:""})).out.err,/Assessment or plan/);
 assert.match((await run(F({}),U(["emr"]),{...n,noteType:"Doctor Round"})).out.err,/linked to an admission/);
 assert.equal((await run(F({}),U(["emr"]),{...n,noteType:"Doctor Round",admissionId:"a1"})).r.wardName,"W");
 assert.match((await run(F({}),U(["emr"]),{...n,noteType:"Doctor Round",admissionId:"zz"})).out.err,/Admission not found/);
 assert.match((await run(F({}),U(["emr"]),{...P,kind:"note",status:"Final",noteType:"Referral"})).out.err,/Referral needs/);
 assert.match((await run(F({}),U(["emr"]),{...P,kind:"note",status:"Final",noteType:"Follow-up Plan",followUpDate:"soon"})).out.err,/follow-up date/i);
 assert.match((await run(F({"hms:x1":{kind:"note"}}),U(["emr"]),n)).out.err,/final/);
 const ad={...P,kind:"note",status:"Final",noteType:"Addendum",addendumTo:"o1",plan:"corrected"};
 assert.match((await run(F({}),U(["emr"]),ad)).out.err,/Original note not found/);
 assert.ok((await run(F({"hms:o1":{kind:"note",patientId:"1"}}),U(["emr"]),ad)).r);
 assert.match((await run(F({}),U(["emr"]),{...n,noteType:"Bogus"})).out.err,/Invalid note type/);
});

test("nurse role doctor note nahi likh sakta (emr perm hone ke bawajood)",async()=>{
 const f=mk({"leads:a1":{_adm:1,status:"Admitted",patientId:"1"}});
 const u={username:"n",role:"nurse",permissions:["dashboard","emr","nursing"]};
 assert.equal((await run(f,u,{...P,kind:"note",status:"Final",noteType:"SOAP Note",plan:"x"})).out.code,403);
});

test("pharmacy: stock adjustment + sale return rules",async()=>{
 const sale={kind:"sale",billNo:"B1",customerName:"C",items:[{productId:"p1",name:"Panadol",qty:10,baseQty:10,price:5}]};
 const f=(extra)=>mk({"inventory:s1":sale,...extra});
 const U2=U(["inventory"]);
 const adj={kind:"stockadj",status:"Pending",adjType:"Damaged",qty:"3",productId:"p1",productName:"Panadol",batch:"B7",reason:"broken strip",junk:1};
 const a=(await run(f({}),U2,adj)).r; assert.ok(a&&a.qty===3&&a.direction==="Decrease"&&!a.junk&&!a.locked);
 assert.match((await run(f({}),U2,{...adj,reason:""})).out.err,/reason/i);
 assert.match((await run(f({}),U2,{...adj,adjType:"Bogus"})).out.err,/Invalid adjustment/);
 assert.match((await run(f({}),U2,{...adj,qty:0})).out.err,/Quantity/);
 assert.equal((await run(f({}),U2,{...adj,adjType:"Damaged",direction:"Increase"})).r.direction,"Decrease");
 assert.equal((await run(f({}),U2,{...adj,adjType:"Count correction",direction:"Increase"})).r.direction,"Increase");
 assert.equal((await run(f({}),U(["emr"]),adj)).out.code,403);
 assert.match((await run(f({}),U2,{...adj,status:"Applied"})).out.err,/start as Pending/);
 const applied=(await run(f({"hms:x1":a}),U2,{...adj,status:"Applied",qty:999})).r; assert.ok(applied.locked&&applied.qty===3);
 assert.match((await run(f({"hms:x1":{...a,status:"Applied"}}),U2,{...adj,status:"Cancelled"})).out.err,/already Applied/);
 const ret={kind:"sreturn",status:"Pending",saleId:"s1",reason:"wrong medicine",items:[{productId:"p1",qty:4}],refundAmount:20};
 assert.ok((await run(f({}),U2,ret)).r);
 assert.match((await run(f({}),U2,{...ret,items:[{productId:"p1",qty:11}]})).out.err,/more than was sold/);
 assert.match((await run(f({}),U2,{...ret,refundAmount:999})).out.err,/Refund cannot/);
 assert.match((await run(f({}),U2,{...ret,items:[{productId:"zz",qty:1}]})).out.err,/Invalid or repeated/);
 assert.match((await run(f({}),U2,{...ret,saleId:"nope"})).out.err,/Sale not found/);
 assert.match((await run(f({__dup:[{kind:"sreturn",status:"Applied",items:[{productId:"p1",qty:8}],refundAmount:40}]}),U2,ret)).out.err,/more than was sold/);
 const noRef={...U2,denied:["refund:billing"]};
 assert.equal((await run(f({}),noRef,ret)).out.code,403);
 assert.ok((await run(f({}),noRef,{...ret,refundAmount:0})).r);
});
test("controlled drug: sale ko doctor+Rx no zaroori; flag sirf owner/settings badal sakta hai",()=>{
 const src2=fs.readFileSync(__dirname+"/server.js","utf8");
 const a=src2.indexOf("async function invGuard"),b=src2.indexOf("const DELETE_NEEDS_PERM");
 const mkp=rows=>({async query(sql,p){const st=/store='(\w+)'/.exec(sql);if(/IN \(\?\)/.test(sql))return [p[1].map(i=>rows["inventory:"+i]).filter(Boolean).map(r=>({data:JSON.stringify(r)}))];const k=(st?st[1]:"hms")+":"+p[p.length-1];return [rows[k]?[{data:JSON.stringify(rows[k])}]:[]]}});
 const ctx={SEC,Array,Set,String,JSON};ctx.pool=mkp({"inventory:p1":{kind:"product",name:"Morphine",controlled:true},"inventory:p2":{kind:"product",name:"Panadol"}});
 vm.createContext(ctx);vm.runInContext(src2.slice(a,b)+";this.g=invGuard",ctx);
 const rq=(u,o)=>({user:u,owner:!!o,clinic:"c",clinicType:"clinic"});
 return (async()=>{
  assert.match((await ctx.g(rq(U(["inventory"])),{kind:"sale",items:[{productId:"p1"}],doctor:"",rxNo:""})).msg,/doctor name and prescription/);
  assert.equal(await ctx.g(rq(U(["inventory"])),{kind:"sale",items:[{productId:"p1"}],doctor:"Dr A",rxNo:"77"}),null);
  assert.equal(await ctx.g(rq(U(["inventory"])),{kind:"sale",items:[{productId:"p2"}],doctor:"",rxNo:""}),null);
  assert.equal((await ctx.g(rq(U(["inventory"])),{kind:"product",id:"p2",controlled:true})).code,403);
  assert.equal(await ctx.g(rq(U(["inventory","settings"])),{kind:"product",id:"p2",controlled:true}),null);
  assert.equal(await ctx.g(rq(U(["inventory"])),{kind:"product",id:"p1",controlled:true,name:"x"}),null);
 })();
});

test("security alerts: brute force, IP spread, backup age/failed",()=>{
 const src2=fs.readFileSync(__dirname+"/server.js","utf8");
 const a=src2.indexOf("function secAlerts"),b=src2.indexOf('app.get("/api/security/summary"');
 const ctx={};vm.createContext(ctx);vm.runInContext(src2.slice(a,b)+";this.f=secAlerts",ctx);
 const A=x=>Array.from(ctx.f(x)).map(o=>o.level+":"+o.text);
 assert.equal(A({userFails:[],ipSpread:[],lastOkBackupAgeH:2,lastBackupFailed:false,inactiveButRecent:0}).length,0);
 assert.match(A({userFails:[{username:"ali",n:6}],lastOkBackupAgeH:2})[0],/high:6 failed logins for "ali"/);
 assert.match(A({ipSpread:[{ip:"1.2.3.4",n:9,accts:4}],lastOkBackupAgeH:2})[0],/1\.2\.3\.4 tried 4/);
 assert.match(A({lastOkBackupAgeH:50})[0],/medium:Last successful backup was 50 hours/);
 assert.match(A({lastOkBackupAgeH:null})[0],/No successful backup/);
 assert.match(A({lastOkBackupAgeH:1,lastBackupFailed:true})[0],/most recent backup attempt failed/);
 assert.equal(A({userFails:[{username:"x",n:3}],lastOkBackupAgeH:0}).length,0);
});

test("My Account: device label parsing + self login history route sirf apni history deta hai",()=>{
 const h=fs.readFileSync(__dirname+"/index.html","utf8");
 const a=h.indexOf("function uaLabel"),b=h.indexOf("async function pageMyAccount");
 const ctx={};vm.createContext(ctx);vm.runInContext(h.slice(a,b)+";this.f=uaLabel",ctx);
 assert.equal(ctx.f("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Safari/604.1"),"iPhone • Safari");
 assert.equal(ctx.f("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537"),"Windows • Chrome");
 assert.equal(ctx.f(""),"Unknown device • Browser");
 const s=fs.readFileSync(__dirname+"/server.js","utf8");
 const r=s.slice(s.indexOf('app.get("/api/me/logins"'),Math.min(s.indexOf("/* Owner security summary"),s.indexOf("/* ---- MFA (apna)")));
 assert.match(r,/WHERE clinic=\? AND username=\?/);assert.match(r,/req\.user\.username/);assert.doesNotMatch(r,/req\.query|req\.params/);
});

test("radiology images: store permissions + payload rules",()=>{
 const rad={role:"radiologist",permissions:["ultrasound"]},lab={role:"lab",permissions:["lab"]};
 for(const st of ["radimg","radimgdata"]){
  assert.equal(SEC.canWriteStore(rad,st,"clinic"),true);assert.equal(SEC.canReadStore(rad,st,"clinic"),true);
  assert.equal(SEC.canReadStore(lab,st,"clinic"),false);assert.equal(SEC.canWriteStore(lab,st,"clinic"),false);
 }
 const s=fs.readFileSync(__dirname+"/server.js","utf8");
 assert.match(s,/"radimg","radimgdata","nursing","hms"\]/);
 assert.match(s,/s !== "radimg" && s !== "radimgdata"/);       // bootstrap mein bhari images nahi
 const m=/if \(req\.params\.store === "radimgdata"\) \{([\s\S]*?)\n    \}/.exec(s);assert.ok(m);
 const f=new Function("req","res",m[1].replace(/return res\.status\(400\)\.json\(\{ error: ([^}]*) \}\);/,"return {bad:1};")+";return null;");
 const ok={body:{mime:"image/jpeg",data:"data:image/jpeg;base64,AAAA"}};
 assert.equal(f(ok,{}),null);
 assert.ok(f({body:{mime:"image/jpeg",data:"data:text/html;base64,AAAA"}},{}));
 assert.ok(f({body:{mime:"application/x-msdownload",data:"data:image/jpeg;base64,AAAA"}},{}));
 assert.ok(f({body:{mime:"image/png",data:"data:image/png;base64,"+"A".repeat(3.7e6)}},{}));
});

test("lab strict verify: only supervisor/admin/verifier verify; doctor/admin/approver approve; verifiedBy cannot be forged; default off",async()=>{
 const base={id:"x1",verificationStatus:"Pending"};
 // default OFF: any lab user verifies (old behaviour)
 let f=mkLab({"labreports:x1":base},{});
 let r=await runLab(f,{id:"x1",verificationStatus:"Verified"},false,{username:"tech",role:"lab"});assert.equal(r.r.verifiedBy,"tech");
 // strict ON
 const cfg={strictVerify:true};
 f=mkLab({"labreports:x1":base},cfg);
 r=await runLab(f,{id:"x1",verificationStatus:"Verified"},false,{username:"tech",role:"lab"});assert.equal(r.r,null);assert.equal(r.out.code,403);
 for(const u of [{username:"sup",role:"labsupervisor"},{username:"adm",role:"admin"},{username:"v",role:"lab",verifier:true}]){
  r=await runLab(mkLab({"labreports:x1":base},cfg),{id:"x1",verificationStatus:"Verified"},false,u);assert.equal(r.r.verifiedBy,u.username,u.username)}
 r=await runLab(mkLab({"labreports:x1":base},cfg),{id:"x1",verificationStatus:"Verified"},true,{username:"own"});assert.ok(r.r);
 // custom admin is not a real admin
 r=await runLab(mkLab({"labreports:x1":base},cfg),{id:"x1",verificationStatus:"Verified"},false,{username:"c",role:"admin",custom:true});assert.equal(r.out.code,403);
 // un-verify blocked for technician; forged verifiedBy ignored when already verified
 const ver={id:"x1",verificationStatus:"Verified",verifiedBy:"sup",verifiedAt:"T"};
 r=await runLab(mkLab({"labreports:x1":ver},cfg),{id:"x1",verificationStatus:"Pending"},false,{username:"tech",role:"lab"});assert.equal(r.out.code,403);
 r=await runLab(mkLab({"labreports:x1":ver},cfg),{id:"x1",verificationStatus:"Verified",verifiedBy:"HACK"},false,{username:"tech",role:"lab"});assert.equal(r.r.verifiedBy,"sup");
 // doctor approval
 r=await runLab(mkLab({"labreports:x1":ver},cfg),{id:"x1",verificationStatus:"Verified",doctorApprovalStatus:"Approved",approvedBy:"Dr A"},false,{username:"tech",role:"lab"});assert.equal(r.out.code,403);
 r=await runLab(mkLab({"labreports:x1":ver},cfg),{id:"x1",verificationStatus:"Verified",doctorApprovalStatus:"Approved",approvedBy:"Dr A"},false,{username:"dr",role:"doctor"});assert.equal(r.r.approvedByUser,"dr");
});
