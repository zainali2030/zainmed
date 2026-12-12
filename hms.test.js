const test=require("node:test"),assert=require("node:assert"),fs=require("fs"),vm=require("vm"),SEC=require("./security");
const src=fs.readFileSync(__dirname+"/server.js","utf8");
const a=src.indexOf("const HMS_APPEND_ONLY"),b=src.indexOf('app.put("/api/:store"');
function mk(rows){const pool={async query(sql,p){const id=p[p.length-1],st=/store='(\w+)'/.exec(sql);const k=(st?st[1]:"hms")+":"+id;return [rows[k]?[{data:JSON.stringify(rows[k])}]:[]]}};
 const ctx={SEC,pool,JSON,Number,String,Array,Date};vm.createContext(ctx);vm.runInContext(src.slice(a,b)+";this.f=hmsPrepare",ctx);return ctx.f}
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
