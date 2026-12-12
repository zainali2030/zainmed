const test=require("node:test"),assert=require("node:assert"),W=require("./webhooks");
test("private IPs and URLs are refused",async()=>{
 for(const ip of ["127.0.0.1","10.1.2.3","172.16.0.1","192.168.1.1","169.254.169.254","100.64.0.1","::1","fd00::1","fe80::1","::ffff:127.0.0.1"])assert.ok(W.isPrivateIp(ip),ip);
 for(const ip of ["8.8.8.8","1.1.1.1","2606:4700::1111"])assert.ok(!W.isPrivateIp(ip),ip);
 const pub=async()=>[{address:"93.184.216.34"}],priv=async()=>[{address:"10.0.0.5"}];
 assert.ok((await W.checkUrl("https://example.com/hook",pub)).ok);
 for(const u of ["http://example.com","https://localhost/x","https://127.0.0.1/x","https://u:p@example.com/","ftp://x.com","nonsense","https://x.com:8080/a","https://a.internal/x","https://[::1]/x"])assert.ok(!(await W.checkUrl(u,pub)).ok,u);
 assert.ok(!(await W.checkUrl("https://evil.example.com/",priv)).ok);   /* DNS points to a private address */
 assert.ok(!(await W.checkUrl("https://nx.example.com/",async()=>{throw new Error("x")})).ok);
});
test("signature is verifiable and secret-dependent",()=>{
 const s=W.sign("sec",100,'{"a":1}');assert.match(s,/^sha256=[0-9a-f]{64}$/);assert.equal(s,W.sign("sec",100,'{"a":1}'));
 assert.notEqual(s,W.sign("other",100,'{"a":1}'));assert.notEqual(s,W.sign("sec",101,'{"a":1}'));
});
test("events: only meaningful transitions, no patient names",()=>{
 assert.equal(W.eventsFor("visits",{id:"v",patientName:"Ali"},null)[0].type,"visit.created");
 assert.equal(W.eventsFor("visits",{id:"v"},{id:"v"}).length,0);
 assert.ok(!JSON.stringify(W.eventsFor("visits",{id:"v",patientName:"Ali Khan",patientId:"1"},null)).includes("Ali"));
 assert.equal(W.eventsFor("leads",{_adm:1,status:"Discharged"},{status:"Admitted"})[0].type,"admission.discharged");
 assert.equal(W.eventsFor("leads",{_admBed:1},null).length,0);
 assert.equal(W.eventsFor("labreports",{doctorApprovalStatus:"Approved"},{doctorApprovalStatus:"Approved"}).length,0);
 assert.equal(W.eventsFor("labreports",{doctorApprovalStatus:"Approved"},{doctorApprovalStatus:"Pending"})[0].type,"lab.approved");
 assert.equal(W.eventsFor("hms",{kind:"radiology",status:"Verified"},{status:"Reported"})[0].type,"radiology.verified");
 assert.equal(W.eventsFor("payments",{kind:"closing"},null).length,0);
});
test("deliver: success, http error, timeout, blocked url, no redirects",async()=>{
 const lookup=async()=>[{address:"93.184.216.34"}],hook={url:"https://example.com/h",secret:"s"},evt=W.mkEvent("c","visit.created",{id:1});
 let seen;const ok=await W.deliver(hook,evt,{lookup,fetch:async(u,o)=>{seen=o;return{status:204}}});
 assert.ok(ok.ok);assert.equal(seen.redirect,"manual");assert.equal(seen.headers["x-zainmed-event"],"visit.created");
 const body=seen.body,ts=seen.headers["x-zainmed-timestamp"];assert.equal(seen.headers["x-zainmed-signature"],W.sign("s",ts,body));
 assert.equal((await W.deliver(hook,evt,{lookup,fetch:async()=>({status:500})})).error,"HTTP 500");
 assert.equal((await W.deliver(hook,evt,{lookup,fetch:async()=>({status:302})})).ok,false);
 const to=await W.deliver(hook,evt,{lookup,timeoutMs:20,fetch:(u,o)=>new Promise((_,rej)=>o.signal.addEventListener("abort",()=>{const e=new Error("a");e.name="AbortError";rej(e)}))});assert.equal(to.error,"Timed out");
 assert.equal((await W.deliver({url:"https://127.0.0.1/x",secret:"s"},evt,{fetch:async()=>{throw new Error("must not call")}})).ok,false);
});
