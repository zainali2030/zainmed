const test=require("node:test"),assert=require("node:assert"),fs=require("fs"),vm=require("vm"),SEC=require("./security");
const src=fs.readFileSync(__dirname+"/server.js","utf8");
const a=src.indexOf("const HMS_APPEND_ONLY"),b=src.indexOf('app.put("/api/:store"');
function mk(rows){const pool={async query(sql,p){if(sql.indexOf("JSON_EXTRACT")>=0)return [(rows.__dup||[]).map(d=>({id:"o",data:JSON.stringify(d)}))];const id=p[p.length-1],st=/store='(\w+)'/.exec(sql);const k=(st?st[1]:"hms")+":"+id;return [rows[k]?[{data:JSON.stringify(rows[k])}]:[]]}};
 const ctx={SEC,pool,JSON,Number,String,Array,Date,DEPT:require("./departments"),todayStr:()=>"2026-12-13"};vm.createContext(ctx);vm.runInContext(src.slice(a,b)+";this.f=hmsPrepare",ctx);return ctx.f}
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
function mkLab(rows){const pool={async query(sql,p){const k="labreports:"+p[p.length-1];return [rows[k]?[{data:JSON.stringify(rows[k])}]:[]]}};
 const ctx={pool,JSON,Date,String};vm.createContext(ctx);vm.runInContext(src.slice(src.indexOf("async function labPrepare"),src.indexOf('app.put("/api/:store"'))+";this.f=labPrepare",ctx);return ctx.f}
async function runLab(f,body,owner){let out={};const res={status(c){out.code=c;return this},json(j){out.err=j.error}};const r=await f({user:{username:"tech"},owner:!!owner,clinic:"c"},res,"x1",body);return{r,out}}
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
