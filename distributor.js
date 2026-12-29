/* Distributor Web Portal: 5 step order, review, delivery par payment, ledger.
   Data server ke usi database mein: diststores, distorders, distledger */
const DP={master:[],tab:"stores",open:"",stores:[],orders:[],ledger:[],draft:null,done:null,filter:""};
const dpNum=v=>{const n=Number(v);return Number.isFinite(n)?Math.round(n*100)/100:0};
const dpCur=()=>(app.settings&&app.settings.currency)||"Rs.";
const dpRs=n=>dpCur()+" "+(dpNum(n)===0?"00":dpNum(n).toLocaleString("en-US",{maximumFractionDigits:2}));
const dpPos=n=>Math.max(0,dpNum(n));
const dpWhen=iso=>iso?new Date(iso).toLocaleString("en-GB",{dateStyle:"medium",timeStyle:"short"}):"";
const dpBooker=()=>(app.user&&(app.user.fullName||app.user.username))||"";
const dpTotal=items=>dpNum(items.reduce((a,i)=>a+dpNum(dpNum(i.qty)*dpNum(i.rate)),0));
const dpBlank=()=>({name:"",qty:"",rate:""});
const dpNewDraft=sid=>({id:id("dord"),step:sid?2:1,storeId:sid||"",orderBy:"",orderByPhone:"",booker:dpBooker(),items:[dpBlank()],payNow:false,received:"",note:""});
/* Ledger = opening/manual dues + delivered orders - payments. Pending order baqaya mein nahi ginta. */
function dpEntries(storeId){
const a=DP.ledger.filter(l=>l.storeId===storeId).map(l=>({lid:l.id,isPay:l.kind==="payment",date:l.createdAt,label:l.note||(l.kind==="payment"?"Payment":"Balance Due"),debit:l.kind==="payment"?0:dpNum(l.amount),credit:l.kind==="payment"?dpNum(l.amount):0}));
DP.orders.filter(o=>o.storeId===storeId&&o.status==="Delivered").forEach(o=>a.push({orderId:o.id,date:o.deliveredAt,label:"Order "+o.orderNo+" delivered",debit:dpNum(o.total),credit:0}));
return a.sort((x,y)=>(x.date||"")<(y.date||"")?-1:1)}
const dpPending=storeId=>dpNum(DP.orders.filter(o=>o.storeId===storeId&&o.status==="Pending").reduce((a,o)=>a+dpNum(o.total),0));
/* Balance Due = delivered ka baqaya + pending orders ki raqam (jo abhi wasool nahi hui) */
const dpDueAll=storeId=>dpPos(dpDue(storeId))+dpPending(storeId);
const dpPayInfo=()=>String((app.settings||{}).distPayInfo||"").trim();
const dpPayLines=()=>dpPayInfo().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
const dpThumb=(s,px)=>s&&s.photo?'<img src="'+esc(s.photo)+'" alt="" style="width:'+px+'px;height:'+px+'px;border-radius:10px;object-fit:cover;flex:none;border:1px solid #cbd5e1">':'';
const dpDue=storeId=>dpNum(dpEntries(storeId).reduce((a,e)=>a+e.debit-e.credit,0));


const dpPaidOn=oid=>dpNum(DP.ledger.filter(l=>l.kind==="payment"&&l.orderId===oid||l.id==="pay_"+oid).reduce((a,l)=>a+dpNum(l.amount),0));
/* Wasooli pehle sab se purane baqaya mein lagti hai. Is se har delivered order ka baqi nikalta hai. */
function dpLeft(o){let credit=dpEntries(o.storeId).reduce((a,e)=>a+e.credit,0);
for(const e of dpEntries(o.storeId).filter(e=>e.debit>0)){const used=Math.min(credit,e.debit);credit=dpNum(credit-used);if(e.orderId===o.id)return dpNum(e.debit-used)}return dpNum(o.total)}
function dpBadge(o){if(o.status==="Pending")return ["⏳ Pending","#fef3c7","#92400e"];if(o.status==="Cancelled")return ["✖ Cancelled","#e2e8f0","#334155"];
const left=dpLeft(o);return left<=0?["✔ Delivered · PAID","#dcfce7","#166534"]:left<o.total?["Delivered · Due "+dpRs(left),"#ffedd5","#9a3412"]:["Delivered · UNPAID","#fee2e2","#991b1b"]}
async function dpLoad(){
const [s,o,l,m]=await Promise.all([qGetAll("diststores"),qGetAll("distorders"),qGetAll("distledger"),qGetAll("distmaster")]);DP.master=m;
DP.stores=s.sort((a,b)=>String(a.storeName).localeCompare(String(b.storeName)));
DP.orders=o.sort((a,b)=>(b.createdAt||"").localeCompare(a.createdAt||""));DP.ledger=l}

async function pageDistributor(tab){
DP.tab=tab||"stores";DP.open="";if(tab==="book"){DP.done=null}
$("#page").innerHTML='<div class="card" style="padding:14px">Loading distributor data…</div>';
try{await dpLoad()}catch(e){if(!/^dist/.test(app.route))return;$("#page").innerHTML='<div class="card" style="padding:14px">Could not load data: '+esc(e.message)+'<br>Upload the new server.js and restart the server.</div>';return}
if(app.route==="distributor"||app.route==="dist_order")dpRender()}


function dpCSS(){if(document.getElementById("dp-css"))return;const st=document.createElement("style");st.id="dp-css";st.textContent=`
.dp-pad{padding:16px;margin-bottom:12px}.dp h3{margin:0 0 4px;font-size:19px}.dp-sub{font-size:13px;opacity:.8;margin-bottom:14px}
.dp label{display:block;font-size:13px;font-weight:700;margin:10px 0 4px}
.dp .btn.on{outline:3px solid #2563eb;outline-offset:1px}
.dp-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.dp-row>.grow{flex:1;min-width:120px}
.dp-steps{display:flex;gap:4px;margin-bottom:12px}
.dp-steps div{flex:1;text-align:center;font-size:12px;font-weight:700;background:#fff;color:#64748b;border-radius:10px;padding:7px 2px;border-bottom:4px solid #cbd5e1}
.dp-steps b{display:block;font-size:15px}.dp-steps .now{border-color:#2563eb;color:#1d4ed8}.dp-steps .ok{border-color:#16a34a;color:#166534}
.dp-pick{display:block;width:100%;text-align:left;border:1.5px solid #94a3b8;background:transparent;color:inherit;border-radius:12px;padding:12px;margin-top:8px;cursor:pointer}
.dp-line{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px dashed #94a3b8;font-size:14px}.dp-line b{text-align:right}
.dp-big{background:#1e3a8a;color:#fff;border-radius:12px;padding:12px 14px;display:flex;justify-content:space-between;gap:10px;font-weight:800;font-size:17px;margin-top:10px}
.dp-item{border:1.5px solid #94a3b8;border-radius:12px;padding:10px;margin-bottom:8px}
.dp-nav{display:flex;justify-content:space-between;gap:8px;margin-top:16px}
.dp-badge{display:inline-block;border-radius:99px;padding:3px 10px;font-size:12px;font-weight:800}`;document.head.appendChild(st)}
const dpLine=(a,b)=>'<div class="dp-line"><span>'+a+'</span><b>'+b+'</b></div>';

const dpCanDel=()=>can("delete");
function dpRender(){dpCSS();
const tabs=[["stores","🏪 Medical Stores"],["book","🛒 New Order"]];
if(DP.tab!=="book")DP.tab="stores";
const sum=DP.stores.reduce((a,x)=>a+dpDueAll(x.id),0);
const stat=(ico,c,l,v)=>'<div class="stat"><div class="ico '+c+'">'+ico+'</div><div><div class="lbl">'+l+'</div><div class="val">'+v+'</div></div></div>';
$("#page").innerHTML='<div class="medical-store-ui dp"><div class="ms-hero"><div><div class="ms-hero-t">🚚 Distributor Portal</div><div class="ms-hero-s">Orders · Delivery · Ledger · '+fmtDate(today())+'</div></div></div>'+
(DP.tab==="stores"&&!DP.open?'<div class="grid g4 mb">'+stat("🏪","blue-g","Medical Stores",DP.stores.length)+stat("⏳","amber-g","Pending Orders",DP.orders.filter(o=>o.status==="Pending").length)+stat("🚚","green-g","Delivered Orders",DP.orders.filter(o=>o.status==="Delivered").length)+stat("💰","violet-g","Total Balance Due",dpRs(sum))+'</div>':"")+
'<div class="dp-row" style="margin-bottom:12px">'+tabs.map(t=>'<button type="button" class="btn '+(DP.tab===t[0]?"btn-primary":"btn-neutral")+'" data-dptab="'+t[0]+'">'+t[1]+'</button>').join("")+'</div>'+(netOK()?"":'<div class="card dp-pad">📴 Offline: data is on this device for now. It will sync when the internet / server is back.</div>')+'<div id="dp-body"></div></div>';
$$("[data-dptab]").forEach(b=>b.onclick=()=>{DP.tab=b.dataset.dptab;DP.open="";dpRender()});
if(DP.tab==="book")dpBook();else if(DP.open&&DP.stores.some(x=>x.id===DP.open))dpPanel(DP.open);else dpStores()}

/* Naya order hamesha khali shuru hota hai */
function dpPick(sid){DP.draft=dpNewDraft(sid);DP.done=null;DP.tab="book";dpRender()}

function dpCheck(step){const d=DP.draft;
if(step>=1&&!DP.stores.some(s=>s.id===d.storeId))return "Select a shop first";
if(step>=2){if(!d.orderBy.trim())return "Enter the name of the person who gave the order";if(!d.booker.trim())return "Enter the Order Booker name"}
if(step>=3){const u=dpUsed();if(!u.length)return "Enter at least one item";if(u.some(i=>!String(i.name).trim()||!Number.isInteger(Number(i.qty))||Number(i.qty)<=0||i.rate===""||!(Number(i.rate)>=0)))return "Har item ka naam, sahi Qty aur Rate likhein"}
if(step>=4&&d.payNow){const m=dpPos(dpDue(d.storeId)+dpTotal(dpUsed()));if(!(dpNum(d.received)>0)||dpNum(d.received)>m)return "Enter the amount received (maximum "+dpRs(m)+")"}
return ""}
const dpUsed=()=>DP.draft.items.filter(i=>String(i.name).trim()||i.qty!==""||i.rate!=="");

function dpBook(){
if(DP.done)return dpSuccess();
if(!DP.draft)DP.draft=dpNewDraft();
const d=DP.draft,s=DP.stores.find(x=>x.id===d.storeId),body=$("#dp-body");
if(!s)d.step=1;
const names=["Shop","Order given by","Items","Payment","Review"];
let h="";
if(d.step===1)h='<h3>Select shop</h3><div class="dp-sub">Choose a shop from the dropdown, or search below and click.</div><select class="inp" id="dp-sel" style="margin-bottom:10px"><option value="">▼ Choose shop / Medical Store</option>'+DP.stores.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.storeName+" — "+x.area)+'</option>').join("")+'</select><div class="dp-row"><input class="inp grow" id="dp-find" placeholder="🔍 Shop or area name"><button type="button" class="btn btn-primary" id="dp-newstore">＋ New Shop</button></div><div id="dp-picks"></div>';
else{const due=dpDue(s.id),total=dpTotal(dpUsed()),pend=DP.orders.filter(o=>o.storeId===s.id&&o.status==="Pending").reduce((a,o)=>a+o.total,0);
const store='<div class="dp-sub" style="display:flex;gap:8px;align-items:center">'+dpThumb(s,40)+'<span><b>'+esc(s.storeName)+'</b> · '+esc(s.clinicName)+' · '+esc(s.area)+'</span></div>';
if(d.step===2)h='<h3>Who gave the order?</h3>'+store+'<label for="dp-by">Name of person who gave the order *</label><input class="inp" id="dp-by" data-f="orderBy" value="'+esc(d.orderBy)+'" placeholder="Person at the shop who gave the order"><label>Their mobile (optional)</label><input class="inp" data-f="orderByPhone" inputmode="tel" value="'+esc(d.orderByPhone)+'"><label>Order taken by (Order Booker) *</label><input class="inp" data-f="booker" value="'+esc(d.booker)+'">'+dpLine("Previous balance due",dpRs(dpPos(due)));
if(d.step===3){const products=Array.from(new Set(dmsOf("product").map(p=>p.name).concat(DP.orders.flatMap(o=>(o.items||[]).map(i=>i.name)))));
h='<h3>What is needed?</h3>'+store+'<datalist id="dp-products">'+products.map(p=>'<option value="'+esc(p)+'">').join("")+'</datalist><div id="dp-items"></div><button type="button" class="btn btn-neutral" id="dp-additem">＋ More Item</button><div class="dp-big"><span>Order Total</span><span id="dp-total"></span></div>'}
if(d.step===4)h='<h3>Payment details</h3>'+store+dpLine("Previous balance due",dpRs(dpPos(due)))+(due<0?dpLine("Advance deposited",dpRs(-due)):"")+dpLine("Ye order",dpRs(total))+'<div class="dp-big"><span>To collect on delivery</span><span>'+dpRs(dpPos(due+total))+'</span></div>'+(pend?'<div class="dp-sub" style="margin-top:6px">Earlier pending orders of this shop ('+dpRs(pend)+') are not included.</div>':"")+
(d.editing?'<div class="dp-sub">The earlier recovery stays the same. Only items / names are being changed.</div>':'<label>Was money received now?</label><div class="dp-row"><button type="button" class="btn btn-neutral grow '+(d.payNow?"":"on")+'" id="dp-later">🕒 No, on delivery / later</button><button type="button" class="btn btn-neutral grow '+(d.payNow?"on":"")+'" id="dp-now">💵 Yes, received now</button></div>'+(d.payNow?'<label>How much money was received?</label><input class="inp" data-f="received" type="number" min="0" step="any" value="'+esc(d.received)+'">':""))+'<label>Note (optional)</label><input class="inp" data-f="note" value="'+esc(d.note)+'">';
if(d.step===5){const got=d.payNow?dpNum(d.received):0,edit=n=>' <button type="button" class="btn btn-neutral" data-go="'+n+'" style="padding:5px 10px;font-size:12px">✏️ Badlein</button>';
h='<h3>Review: check before sending</h3><div class="dp-sub">If there is a mistake, press “Change”.</div><div><b>Shop</b>'+edit(1)+'</div>'+dpLine("Store Name",esc(s.storeName))+dpLine("Medical Store / Clinic",esc(s.clinicName))+dpLine("Area",esc(s.area))+
'<div style="margin-top:14px"><b>Who gave and who took the order</b>'+edit(2)+'</div>'+dpLine("Order given by",esc(d.orderBy+(d.orderByPhone?" · "+d.orderByPhone:"")))+dpLine("Order Booker",esc(d.booker))+
'<div style="margin-top:14px"><b>Items</b>'+edit(3)+'</div>'+dpUsed().map(i=>dpLine(esc(i.name)+' <small>('+esc(i.qty)+' × '+esc(i.rate)+')</small>',dpRs(i.qty*i.rate))).join("")+
'<div style="margin-top:14px"><b>Payment</b>'+edit(4)+'</div>'+dpLine("Previous balance due",dpRs(dpPos(due)))+(due<0?dpLine("Advance deposited",dpRs(-due)):"")+dpLine("Ye order",dpRs(total))+dpLine("Abhi mile",dpRs(got))+(d.note?dpLine("Note",esc(d.note)):"")+'<div class="dp-big"><span>Balance to collect</span><span>'+dpRs(dpPos(due+total-got))+'</span></div>'}}
body.innerHTML='<div class="dp-steps">'+names.map((n,i)=>'<div class="'+(i+1===d.step?"now":i+1<d.step?"ok":"")+'"><b>'+(i+1<d.step?"✓":i+1)+'</b>'+n+'</div>').join("")+'</div><div class="card dp-pad">'+h+(d.step>1?'<div class="dp-nav"><button type="button" class="btn btn-neutral" id="dp-back">← Back</button><button type="button" class="btn btn-primary" id="dp-next">'+(d.step===5?"✅ Confirm Order":"Next →")+'</button></div>':"")+'</div>';
const go=n=>{d.step=n;dpRender()};
if(d.step===1){const picks=()=>{const q=$("#dp-find").value.trim().toLowerCase();const L=DP.stores.filter(x=>[x.storeName,x.clinicName,x.area].join(" ").toLowerCase().includes(q));
$("#dp-picks").innerHTML=L.map(x=>'<button type="button" class="dp-pick" data-sid="'+esc(x.id)+'">'+dpThumb(x,48).replace("<img ",'<img align="left" hspace="8" ')+'<b>'+esc(x.storeName)+'</b><br><small>'+esc(x.clinicName+" · "+x.area)+'</small><br><small><b>Balance Due: '+dpRs(dpPos(dpDue(x.id)))+'</b></small></button>').join("")||'<div class="dp-sub" style="margin-top:12px">No shop found. Add one with “New Shop”.</div>';
$$("[data-sid]").forEach(b=>b.onclick=()=>{if(d.storeId&&d.storeId!==b.dataset.sid)return dpPick(b.dataset.sid);d.storeId=b.dataset.sid;go(2)})};
$("#dp-sel").onchange=e=>{const v=e.target.value;if(!v)return;if(d.storeId&&d.storeId!==v)return dpPick(v);d.storeId=v;go(2)};$("#dp-find").oninput=picks;picks();$("#dp-newstore").onclick=()=>dpStoreForm(null,dpPick);return}
$$("#dp-body [data-f]").forEach(x=>x.oninput=()=>d[x.dataset.f]=x.value);
$$("[data-go]").forEach(b=>b.onclick=()=>go(+b.dataset.go));
if(d.step===3){const total=()=>$("#dp-total").textContent=dpRs(dpTotal(d.items));
const items=()=>{$("#dp-items").innerHTML=d.items.map((it,i)=>'<div class="dp-item"><select class="inp" data-pick="'+i+'" style="margin-bottom:6px"><option value="">▼ Choose a product from the list</option>'+dmsOf("product").map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name+(p.company?" ("+p.company+")":"")+" — "+dpRs(p.rate))+'</option>').join("")+'</select><div class="dp-row"><input class="inp grow" list="dp-products" placeholder="Item '+(i+1)+' ka naam" data-i="'+i+'" data-k="name" value="'+esc(it.name)+'"><button type="button" class="btn btn-neutral" data-dprm="'+i+'" aria-label="Item hatayein">✕</button></div><div class="dp-row" style="margin-top:6px"><input class="inp grow" style="width:30%" type="number" min="1" step="1" placeholder="Qty" data-i="'+i+'" data-k="qty" value="'+esc(it.qty)+'"><input class="inp grow" style="width:30%" type="number" min="0" step="any" placeholder="Rate" data-i="'+i+'" data-k="rate" value="'+esc(it.rate)+'"><b data-amt="'+i+'">'+dpRs(it.qty*it.rate)+'</b></div><div class="hint" data-stk="'+i+'" style="color:#dc2626;font-weight:600"></div></div>').join("");
const stk=()=>$$("#dp-items [data-stk]").forEach(e=>{const it=d.items[+e.dataset.stk],nm=String(it.name).trim().toLowerCase(),p=dmsOf("product").find(q=>q.name.trim().toLowerCase()===nm);e.textContent=p&&Number(it.qty)>dmsStock(p)?"⚠ Only "+dmsStock(p)+" in stock":""});
$$("#dp-items [data-pick]").forEach(x=>x.onchange=()=>{const p=dmsOf("product").find(q=>q.id===x.value);if(!p)return;const it=d.items[+x.dataset.pick];it.name=p.name;it.rate=p.rate;items()});
$$("#dp-items [data-k]").forEach(x=>x.oninput=()=>{const it=d.items[+x.dataset.i];it[x.dataset.k]=x.value;
if(x.dataset.k==="name"){const p=dmsOf("product").find(p=>p.name===x.value);if(p){it.rate=p.rate;x.closest(".dp-item").querySelector('[data-k="rate"]').value=p.rate}}
$('[data-amt="'+x.dataset.i+'"]').textContent=dpRs(it.qty*it.rate);total();stk()});
$$("[data-dprm]").forEach(b=>b.onclick=()=>{d.items.splice(+b.dataset.dprm,1);if(!d.items.length)d.items.push(dpBlank());items()});total();stk()};
items();$("#dp-additem").onclick=()=>{d.items.push(dpBlank());items()}}
if(d.step===4&&!d.editing){const l=$("#dp-later"),n=$("#dp-now");if(l)l.onclick=()=>{d.payNow=false;d.received="";dpRender()};if(n)n.onclick=()=>{d.payNow=true;dpRender()}}
$("#dp-back").onclick=()=>go(d.step-1);
$("#dp-next").onclick=e=>{const err=dpCheck(d.step);if(err)return toast(err,"error");if(d.step<5)go(d.step+1);else dpSubmit(s,e.currentTarget)}}

async function dpSubmit(st,btn){
const d=DP.draft;btn.disabled=true;
try{
await dpLoad(); /* confirm se pehle ledger dobara check */
const err=dpCheck(5);if(err){btn.disabled=false;return toast(err,"error")}
const due=dpDue(st.id),recv=d.payNow?dpNum(d.received):0;
const old=DP.orders.find(o=>o.id===d.id);
const n=old?null:await nextSeq("distOrderSeq",1),now=old?old.createdAt:new Date().toISOString();
const items=dpUsed().map(i=>({name:String(i.name).trim(),qty:Number(i.qty),rate:dpNum(i.rate)}));
if(old&&d.editing){if(old.status!=="Pending"){btn.disabled=false;DP.draft=null;toast("This order is no longer Pending and cannot be edited","error");return dpRender()}
const upd=Object.assign({},old,{orderBy:d.orderBy.trim(),orderByPhone:d.orderByPhone.trim(),booker:d.booker.trim(),items:items,total:dpTotal(items),note:d.note.trim(),editedAt:new Date().toISOString()});
await qPut("distorders",upd);audit(app.user.username,"UPDATE","distributor",upd.id,upd.orderNo+" edited");
await dpLoad();DP.draft=null;DP.done=upd.id;dpRender();return}
const order=old||{id:d.id,orderNo:"DO-"+String(n).padStart(5,"0"),storeId:st.id,storeName:st.storeName,clinicName:st.clinicName,area:st.area,phone:st.phone||"",orderBy:d.orderBy.trim(),orderByPhone:d.orderByPhone.trim(),booker:d.booker.trim(),items:items,total:dpTotal(items),previousDue:dpPos(due),received:recv,note:d.note.trim(),status:"Pending",createdAt:now};
if(!old)await qPut("distorders",order);
if(order.received>0)await qPut("distledger",{id:"pay_"+order.id,orderId:order.id,storeId:st.id,kind:"payment",amount:order.received,note:"Recovery, order "+order.orderNo,createdAt:now,by:order.booker});
audit(app.user.username,"CREATE","distributor",order.id,order.orderNo+" "+st.storeName);
await dpLoad();DP.draft=null;DP.done=order.id;dpRender();
}catch(e){btn.disabled=false;toast("Order was not saved completely: "+e.message+" — please Confirm again","error")}}

const dpSlipBtns=oid=>[["view","👁 Slip Dekhein"],["a4","🖨 A4"],["th","🧾 Thermal"],["wa","💬 WhatsApp"]].map(x=>'<button type="button" class="btn btn-neutral" data-dpa="'+x[0]+'" data-oid="'+esc(oid)+'">'+x[1]+'</button>').join("");
function dpBind(){$$("[data-dpa]").forEach(x=>x.onclick=()=>{const o=DP.orders.find(y=>y.id===x.dataset.oid),a=x.dataset.dpa;if(!o)return;
if(a==="view")openModal("Slip "+o.orderNo,'<div style="background:#fff;padding:12px;overflow:auto">'+dpSlip(o,"A4")+'</div>',"",true);
else if(a==="a4")printHTML(dpSlip(o,"A4"),"A4");
else if(a==="th"){const z=usThermalSize();printHTML(dpSlip(o,z),z)}
else if(a==="wa"){const p=o.orderByPhone||o.phone;if(waNum(p).length<10)return toast("The mobile number of the order giver or shop is not valid","error");openWA(p,"Order "+o.orderNo+" ("+o.status+")\n"+o.storeName+"\n"+o.items.map(i=>i.name+" x "+i.qty+" @ "+i.rate).join("\n")+"\nOrder Total: "+dpRs(o.total)+"\nRecovered on this order: "+dpRs(dpPaidOn(o.id))+"\n"+(o.status==="Pending"?"To collect on delivery: "+dpRs(dpPos(dpDue(o.storeId)+o.total)):"Total balance due of the shop: "+dpRs(dpPos(dpDue(o.storeId))))+(dpPayLines().length?"\n\nOnline payment:\n"+dpPayLines().join("\n"):""))}
else if(a==="new")dpPick(o.storeId);
else if(a==="deliver"||a==="pay")dpMoney(o.id,a);
else if(a==="unpay")dpUnpay(o.id);
else if(a==="cancel")dpCancel(o.id);
else if(a==="edit"){if(o.status!=="Pending")return;DP.draft={id:o.id,step:3,storeId:o.storeId,orderBy:o.orderBy||"",orderByPhone:o.orderByPhone||"",booker:o.booker||dpBooker(),items:(o.items||[]).map(i=>({name:i.name,qty:i.qty,rate:i.rate})),payNow:false,received:"",note:o.note||"",editing:true};DP.done=null;DP.tab="book";dpRender()}
else if(a==="del")dpDelOrder(o.id)})}

function dpSuccess(){const o=DP.orders.find(x=>x.id===DP.done);if(!o){DP.done=null;return dpBook()}
$("#dp-body").innerHTML='<div class="card dp-pad" style="text-align:center"><div style="font-size:44px">✅</div><h3>Order saved: '+esc(o.orderNo)+'</h3><div class="dp-sub">'+esc(o.storeName)+' · Pending · available in the store panel</div><div class="dp-row" style="justify-content:center">'+dpSlipBtns(o.id)+'</div><div class="dp-row" style="justify-content:center;margin-top:14px"><button type="button" class="btn btn-primary" id="dp-again">🛒 New Order</button><button type="button" class="btn btn-neutral" id="dp-hist">📂 This Stores Panel</button></div></div>';
dpBind();$("#dp-again").onclick=()=>dpPick("");$("#dp-hist").onclick=()=>{DP.done=null;DP.open=o.storeId;DP.tab="stores";dpRender()}}

/* Delivery par ya us ke baad pasay */
function dpMoney(oid,mode){
const o=DP.orders.find(x=>x.id===oid);if(!o)return;
const del=mode==="deliver",due=dpDue(o.storeId),total=dpPos(due+(del?o.total:0));
const ov=openModal((del?"Delivery — ":"Payment received — ")+o.orderNo,'<div class="dp"><div class="card dp-pad" style="box-shadow:none;margin:0">'+(del?dpLine("Previous balance due",dpRs(dpPos(due)))+(due<0?dpLine("Advance deposited",dpRs(-due)):"")+dpLine("Ye order",dpRs(o.total)):"")+'<div class="dp-big"><span>Total to collect</span><span>'+dpRs(total)+'</span></div><label>How much did the shopkeeper pay?</label><input class="inp" id="dpm-amt" type="number" min="0" step="any" placeholder="00"><div class="dp-row" style="margin-top:8px"><button type="button" class="btn btn-neutral grow" id="dpm-full">✔ Paid in full</button><button type="button" class="btn btn-neutral grow" id="dpm-zero">🕒 Will pay later</button></div>'+dpLine("Will remain due",'<span id="dpm-left">'+dpRs(total)+'</span>')+'<div class="dp-sub" style="margin:8px 0 0">Payments are applied to the oldest balance due first.</div></div></div>','<button class="btn btn-outline" data-close>Close</button><button class="btn btn-primary" id="dpm-save">'+(del?"🚚 Save Delivered":"💵 Save Payment")+'</button>');
const q=x=>ov.querySelector(x),amt=q("#dpm-amt"),upd=()=>q("#dpm-left").textContent=dpRs(dpPos(total-dpNum(amt.value)));
amt.oninput=upd;q("#dpm-full").onclick=()=>{amt.value=total;upd()};q("#dpm-zero").onclick=()=>{amt.value=0;upd()};
q("[data-close]").onclick=()=>ov.remove();
const payId=del?"dpay_"+oid:id("dled");
q("#dpm-save").onclick=async e=>{const btn=e.currentTarget,v=dpNum(amt.value);
if(del&&amt.value==="")return toast("Enter the amount, or press “Will pay later”","error");
if(v<0||(!del&&!(v>0)))return toast("Enter a valid amount","error");
btn.disabled=true;
try{await dpLoad();const cur=DP.orders.find(x=>x.id===oid),max=dpPos(dpDue(o.storeId)+(del&&cur&&cur.status==="Pending"?cur.total:0));
if(!cur||cur.status!==(del?"Pending":"Delivered")){ov.remove();toast("The status of this order has already changed","info");return dpRender()}
if(v>max){btn.disabled=false;return toast("The amount cannot exceed "+dpRs(max)+". Please check again.","error")}
const now=new Date().toISOString();
if(del)await qPut("distorders",Object.assign({},cur,{status:"Delivered",deliveredAt:now}));
if(v>0)await qPut("distledger",{id:payId,orderId:oid,storeId:o.storeId,kind:"payment",amount:v,note:"Recovery, order "+o.orderNo,createdAt:now,by:dpBooker()});
audit(app.user.username,del?"UPDATE":"CREATE","distributor",oid,o.orderNo+(del?" Delivered, ":" payment, ")+v);
await dpLoad();ov.remove();dpRender();toast("Saved. Balance due of the shop: "+dpRs(dpPos(dpDue(o.storeId))),"success")}
catch(err){try{await dpLoad();dpRender()}catch(x){}ov.remove();toast("Not saved completely: "+err.message+" — please check the Store panel and Ledger","error")}}}

async function dpCancel(oid){const o=DP.orders.find(x=>x.id===oid);
if(!await confirmBox({title:o.orderNo,message:"Cancel this order?"+(dpPaidOn(oid)>0?" The amount received will stay in the shop ledger.":""),confirmText:"Cancel Order",danger:true}))return;
try{await dpLoad();const cur=DP.orders.find(x=>x.id===oid);if(!cur||cur.status!=="Pending")return dpRender();
await qPut("distorders",Object.assign({},cur,{status:"Cancelled",cancelledAt:new Date().toISOString()}));audit(app.user.username,"UPDATE","distributor",oid,o.orderNo+" Cancelled");await dpLoad();dpRender()}
catch(e){toast("Status not saved: "+e.message,"error")}}

/* ---- Delete ---- */
async function dpUnpay(oid){const o=DP.orders.find(x=>x.id===oid);if(!o||!dpCanDel())return;
const rows=dpPayRows(oid),amt=dpNum(rows.reduce((a,l)=>a+dpNum(l.amount),0));if(!rows.length)return toast("No payment found on this order","error");
if(!await confirmBox({title:"Unpaid "+o.orderNo,message:"Payment of "+dpRs(amt)+" will be reversed and the balance becomes due again. Continue?",confirmText:"Mark Unpaid",danger:true}))return;
try{await dpLoad();for(const l of dpPayRows(oid))await qDel("distledger",l.id);
audit(app.user.username,"UPDATE","distributor",oid,"Unpaid (payment reversed) "+o.orderNo+" "+amt);await dpLoad();toast("Payment reversed: "+dpRs(amt)+" is due again","success");if(app.route==="dist_recovery")dmsRecovery();else dpRender()}
catch(err){toast("Not reversed: "+err.message,"error")}}
const dpPayRows=oid=>DP.ledger.filter(l=>l.kind==="payment"&&(l.orderId===oid||l.id==="pay_"+oid));
async function dpDelOrder(oid){if(!dpCanDel())return toast("You do not have permission to delete","error");
const o=DP.orders.find(x=>x.id===oid);if(!o)return;
const after=dpNum(dpDue(o.storeId)+dpPaidOn(oid)-(o.status==="Delivered"?o.total:0));
if(!await confirmBox({title:"Delete "+o.orderNo,message:"This order"+(dpPaidOn(oid)>0?" and the recovery of "+dpRs(dpPaidOn(oid))+" recorded on it":"")+" will be deleted forever. After deletion, the balance due of the shop will be "+dpRs(dpPos(after))+(after<0?" (advance "+dpRs(-after)+")":"")+".",confirmText:"Delete",danger:true}))return;
try{await dpLoad();for(const l of dpPayRows(oid))await qDel("distledger",l.id);await qDel("distorders",oid);
audit(app.user.username,"DELETE","distributor",oid,o.orderNo+" "+o.storeName+" total "+o.total);toast("Order delete ho gaya","success")}
catch(e){toast("Delete was not completed: "+e.message+" — please try again","error")}
await dpLoad();dpRender()}
async function dpDelStore(sid){if(!dpCanDel())return toast("You do not have permission to delete","error");
const st=DP.stores.find(x=>x.id===sid);if(!st)return;
const n=DP.orders.filter(o=>o.storeId===sid).length;
if(!await confirmBox({title:"Delete "+st.storeName,message:"This store's "+n+" orders and the whole ledger will also be deleted. Current balance due: "+dpRs(dpPos(dpDue(sid)))+". This cannot be undone.",confirmText:"Delete All",danger:true}))return;
try{await dpLoad();for(const l of DP.ledger.filter(l=>l.storeId===sid))await qDel("distledger",l.id);
for(const o of DP.orders.filter(o=>o.storeId===sid))await qDel("distorders",o.id);
await qDel("diststores",sid);audit(app.user.username,"DELETE","distributor",sid,st.storeName+", orders "+n);DP.open="";DP.draft=null;toast("Store delete ho gaya","success")}
catch(e){toast("Delete was not completed: "+e.message+" — please try again","error")}
await dpLoad();dpRender()}

/* ---- Ek medical store ka ek hi panel: sab orders aur hisaab ---- */
function dpPanel(sid){
const s=DP.stores.find(x=>x.id===sid),mine=DP.orders.filter(o=>o.storeId===sid),due=dpDue(sid);
const stat=(ico,c,l,v)=>'<div class="stat"><div class="ico '+c+'">'+ico+'</div><div><div class="lbl">'+l+'</div><div class="val">'+v+'</div></div></div>';
const got=dpEntries(sid).reduce((a,e)=>a+e.credit,0);
const rows=mine.map(o=>{const bg=dpBadge(o),b=(a,t,c)=>'<button type="button" class="btn sm '+(c||"btn-neutral")+'" data-dpa="'+a+'" data-oid="'+esc(o.id)+'">'+t+'</button>';
return '<tr><td><b>'+esc(o.orderNo)+'</b><div class="hint">'+dpWhen(o.createdAt)+'</div></td><td>'+esc(o.orderBy||"-")+'<div class="hint">Booker: '+esc(o.booker)+'</div></td><td><b>'+dpRs(o.total)+'</b><div class="hint">'+o.items.length+' item</div></td><td>'+dpRs(dpPaidOn(o.id))+'</td><td><span class="dp-badge" style="background:'+bg[1]+';color:'+bg[2]+'">'+bg[0]+'</span></td><td><div class="dp-row" style="min-width:230px;gap:5px">'+(o.status==="Pending"?b("deliver","🚚 Delivered + Payment","btn-success")+b("edit","✏️ Edit","btn-outline")+b("cancel","Cancel"):"")+(o.status==="Delivered"&&due>0?b("pay","💵 Pasay Wasool","btn-success"):"")+(dpCanDel()&&dpPayRows(o.id).length?b("unpay","↩️ Unpaid","btn-danger"):"")+b("view","👁 Slip","btn-outline")+b("a4","🖨 A4","btn-outline")+b("th","🧾 Thermal","btn-outline")+b("wa","💬 WhatsApp","btn-outline")+(dpCanDel()?b("del","Delete","btn-danger"):"")+'</div></td></tr>'}).join("");
$("#dp-body").innerHTML='<button type="button" class="btn btn-neutral sm" id="dp-allstores" style="margin-bottom:10px">← All Medical Stores</button><div class="card"><div class="card-h"><div style="display:flex;gap:12px;align-items:center">'+dpThumb(s,64)+'<div><h2>🏪 '+esc(s.storeName)+'</h2><div class="sub">'+esc(s.clinicName+" · "+s.area+(s.phone?" · "+s.phone:""))+'</div></div></div><div class="dp-row"><button type="button" class="btn btn-success sm" id="dp-pnew">＋ New Order</button><button type="button" class="btn btn-outline sm" id="dp-pled">📒 Ledger</button><button type="button" class="btn btn-neutral sm" id="dp-pedit">✏️ Edit</button>'+(dpCanDel()?'<button type="button" class="btn btn-danger sm" id="dp-pdel">Delete Store</button>':"")+'</div></div><div class="card-b"><div class="grid g4 mb">'+stat("🧾","blue-g","Total Orders",mine.length)+stat("💵","green-g","Total Recovered",dpRs(got))+stat("💰","amber-g","Balance Due",dpRs(dpDueAll(sid))+(dpPending(sid)?'<div class="hint" style="font-weight:500">Delivered '+dpRs(dpPos(due))+' + Pending '+dpRs(dpPending(sid))+'</div>':""))+stat("🏦","violet-g","Advance",dpRs(dpPos(-due)))+'</div><div style="overflow:auto"><table class="tbl"><thead><tr><th>Order</th><th>Order given by</th><th>Total</th><th>Recovered</th><th>Status</th><th>Action</th></tr></thead><tbody>'+(rows||'<tr><td colspan="6">This store has no orders yet.</td></tr>')+'</tbody></table></div></div></div>';
$("#dp-allstores").onclick=()=>{DP.open="";dpRender()};
$("#dp-pnew").onclick=()=>dpPick(sid);$("#dp-pled").onclick=()=>dpLedger(sid);
$("#dp-pedit").onclick=()=>dpStoreForm(s,()=>dpRender());
if($("#dp-pdel"))$("#dp-pdel").onclick=()=>dpDelStore(sid);
dpBind()}

/* Slip: logo aur text Settings > "Har Slip ka Alag Logo & Text" > Distributor Order Slip */
function dpSlip(o,size){
const A4=size==="A4",small=size==="58",s=slipS(app.settings,"dist"),E=esc,ex="-webkit-print-color-adjust:exact;print-color-adjust:exact;";
const title=((app.settings.slipLogos||{}).dist||{}).title||"ORDER SLIP";
const ink=A4?"#0f3d4c":"#000",fs=A4?12.5:small?10:11.5,paid=dpPaidOn(o.id),due=dpDue(o.storeId);
const stamp=o.status==="Delivered"&&dpLeft(o)<=0?"PAID":o.status.toUpperCase();
const logo=s.logoDataUrl?'<img src="'+s.logoDataUrl+'" style="height:'+Math.max(20,Number(s.logoSize)||56)+'px;max-width:100%;object-fit:contain">':"";
const company='<div style="font-size:'+(A4?22:small?14:17)+'px;font-weight:900;color:'+ink+'">'+E(s.clinicName||"")+'</div>'+(s.tagline?'<div>'+E(s.tagline)+'</div>':"")+'<div>'+E(s.address||"")+'</div><div><b>'+E([s.phone,s.phone2].filter(Boolean).join(" / "))+'</b></div>';
const row=(a,b)=>'<div style="display:flex;justify-content:space-between;gap:8px;padding:2px 0"><span>'+a+'</span><b style="text-align:right;word-break:break-word">'+b+'</b></div>';
const store=row("Store",E(o.storeName))+row("Medical Store / Clinic",E(o.clinicName))+row("Area",E(o.area))+row("Order given by",E(o.orderBy||"-"))+(o.orderByPhone?row("Mobile",E(o.orderByPhone)):"");
const meta=row("Order No",E(o.orderNo))+row("Date",E(dpWhen(o.createdAt)))+(o.deliveredAt?row("Delivered",E(dpWhen(o.deliveredAt))):"")+row("Order Booker",E(o.booker));
const bd=A4?"1px solid #b6c6cc":"0",cell="padding:"+(A4?"7px 8px":"3px 1px")+";border-bottom:"+(A4?bd:"1px dashed #000")+";";
const th=(t,al)=>'<th style="'+ex+cell+'text-align:'+al+';'+(A4?'background:'+ink+';color:#fff':'border-top:1px solid #000;border-bottom:1px solid #000')+'">'+t+'</th>';
const table='<table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:'+fs+'px"><thead><tr>'+(A4?th("#","left"):"")+th("Item","left")+th("Qty","right")+(small?"":th("Rate","right"))+th("Amount","right")+'</tr></thead><tbody>'+o.items.map((i,k)=>'<tr style="break-inside:avoid;'+ex+(A4&&k%2?'background:#eef5f6':'')+'">'+(A4?'<td style="'+cell+'">'+(k+1)+'</td>':"")+'<td style="'+cell+'word-break:break-word">'+E(i.name)+(small?'<br><small>@ '+i.rate+'</small>':"")+'</td><td style="'+cell+'text-align:right">'+i.qty+'</td>'+(small?"":'<td style="'+cell+'text-align:right">'+i.rate+'</td>')+'<td style="'+cell+'text-align:right;font-weight:700">'+dpNum(i.qty*i.rate)+'</td></tr>').join("")+'</tbody></table>';
const money=row("Order Total",dpRs(o.total))+row("Previous balance due (booking par)",dpRs(o.previousDue||0))+row("Recovered on this order",dpRs(paid));
const finalLabel=o.status==="Pending"?"To collect on delivery":"Total balance due of the shop",finalAmt=dpRs(dpPos(due+(o.status==="Pending"?o.total:0)));
const final='<div style="'+ex+'display:flex;justify-content:space-between;gap:6px;margin-top:5px;padding:'+(A4?"10px 12px":"4px")+';font-weight:900;font-size:'+(fs+2)+'px;'+(A4?'background:'+ink+';color:#fff;border-radius:6px':'border:2px solid #000')+'"><span>'+finalLabel+'</span><span style="white-space:nowrap">'+finalAmt+'</span></div><div style="font-size:'+(fs-2)+'px;text-align:right">Hisaab: '+E(dpWhen(new Date().toISOString()))+'</div>';
const sign=t=>'<div style="flex:1;border-top:1px solid #000;text-align:center;padding-top:3px">'+t+'</div>';
const payBox=dpPayLines().length?'<div style="'+ex+'margin-top:8px;padding:5px 8px;border:1px dashed '+ink+';border-radius:6px;font-size:'+(fs-1)+'px"><b>Online payment:</b><br>'+dpPayLines().map(E).join("<br>")+'</div>':"";
const foot=payBox+(o.note?'<div style="margin-top:6px"><b>Note:</b> '+E(o.note)+'</div>':"")+'<div style="display:flex;gap:'+(A4?80:12)+'px;margin-top:'+(A4?48:28)+'px">'+sign("Dukandar")+sign("Order Booker")+'</div>'+(s.footerText?'<div style="text-align:center;margin-top:8px">'+E(s.footerText)+'</div>':"")+(typeof devFooterHTML==="function"?'<div style="'+ex+'border-top:1px solid #000;margin-top:6px;padding-top:3px;text-align:center;font-size:'+(A4?11:9.5)+'px;font-weight:900;line-height:1.2">'+devFooterHTML(app.settings)+'</div>':"");
const badge='<span style="display:inline-block;border:2px solid '+ink+';border-radius:6px;padding:2px 12px;font-weight:900;letter-spacing:1px">'+stamp+'</span>';
const wrap='<!--zmref:'+E(o.orderNo)+' | '+stamp+'--><div style="width:'+(A4?"100%":small?"54mm":"74mm")+';margin:0 auto;font-family:Arial,Helvetica,sans-serif;color:#000;font-size:'+fs+'px;line-height:1.35">';
if(!A4)return wrap+'<div style="text-align:center">'+logo+company+'<div style="border-top:2px solid #000;border-bottom:2px solid #000;margin:5px 0;padding:3px;font-weight:900">'+E(title)+'</div>'+badge+'</div><div style="margin-top:5px">'+meta+'</div><div style="border-top:1px dashed #000;margin-top:4px;padding-top:4px">'+store+'</div>'+table+'<div style="margin-top:5px">'+money+final+'</div>'+foot+'</div>';
const box=(t,h)=>'<div style="flex:1;min-width:0;border:'+bd+';border-radius:8px;padding:8px 10px"><div style="font-weight:900;color:'+ink+';border-bottom:'+bd+';margin-bottom:4px">'+t+'</div>'+h+'</div>';
return wrap+'<div style="display:flex;justify-content:space-between;align-items:center;gap:14px;border-bottom:4px solid '+ink+';padding-bottom:10px"><div style="display:flex;gap:12px;align-items:center">'+logo+'<div>'+company+'</div></div><div style="text-align:right"><div style="font-size:20px;font-weight:900;color:'+ink+';margin-bottom:6px">'+E(title)+'</div>'+badge+'</div></div><div style="display:flex;gap:10px;margin-top:12px">'+box("Dukan",store)+box("Order",meta)+'</div>'+table+'<div style="break-inside:avoid;margin:10px 0 0 auto;width:60%">'+money+final+'</div>'+foot+'</div>'}
function dpStoreForm(s,done){
const f=[["storeName","Store Name *"],["clinicName","Medical Store / Clinic Name *"],["area","Area / Location *"],["phone","Mobile (optional)"]];
const ov=openModal(s?"Store Profile Edit":"New Store",f.map(x=>'<div class="field"><label>'+x[1]+'</label><input class="inp" id="dps-'+x[0]+'" value="'+esc(s?s[x[0]]||"":"")+'"></div>').join("")+'<div class="field"><label>Shop photo (optional) — so you remember which shop it is</label><div style="display:flex;gap:10px;align-items:center"><div id="dps-pv" style="width:72px;height:72px;border-radius:12px;background:#f1f5f9;border:1px dashed #94a3b8;display:flex;align-items:center;justify-content:center;font-size:26px;overflow:hidden;flex:none">📷</div><div><input type="file" id="dps-photo" accept="image/*" capture="environment" style="max-width:220px"><div><button type="button" class="btn btn-neutral sm" id="dps-nophoto" style="margin-top:6px">Remove photo</button></div></div></div></div>'+(s?"":'<div class="field"><label>Previous balance due (if any)</label><input class="inp" id="dps-open" type="number" min="0" step="any"></div>'),'<button class="btn btn-outline" data-close>Cancel</button><button class="btn btn-primary" id="dps-save">Save Store</button>');
ov.querySelector("[data-close]").onclick=()=>ov.remove();
const sid=s?s.id:id("dst");
let photo=s&&s.photo||"";const pv=ov.querySelector("#dps-pv"),showPv=()=>{pv.innerHTML=photo?'<img src="'+photo+'" style="width:100%;height:100%;object-fit:cover">':"📷"};showPv();
ov.querySelector("#dps-photo").onchange=async e=>{const fl=e.target.files&&e.target.files[0];if(!fl)return;
try{const d=await shrinkImg(fl,480,"image/jpeg",.7);if(!d||d.length>200000)return toast("Photo is too big, take another one","error");photo=d;showPv()}catch(err){toast("Photo could not be read","error")}};
ov.querySelector("#dps-nophoto").onclick=()=>{photo="";ov.querySelector("#dps-photo").value="";showPv()};
ov.querySelector("#dps-save").onclick=async e=>{
const btn=e.currentTarget,rec=Object.assign({},s||{id:sid,createdAt:new Date().toISOString()});
f.forEach(x=>rec[x[0]]=ov.querySelector("#dps-"+x[0]).value.trim());if(photo)rec.photo=photo;else delete rec.photo;
if(!rec.storeName||!rec.clinicName||!rec.area)return toast("Store Name, Clinic Name and Area are required","error");
const key=r=>[r.storeName,r.clinicName,r.area].join("|").toLowerCase().replace(/\s+/g," ");
if(DP.stores.some(x=>x.id!==sid&&key(x)===key(rec)))return toast("This store already exists","error");
const open=s?0:dpNum(ov.querySelector("#dps-open").value);
if(open<0)return toast("Balance due cannot be negative","error");
btn.disabled=true;
try{await qPut("diststores",rec);
if(open>0)await qPut("distledger",{id:"open_"+sid,storeId:sid,kind:"due",amount:open,note:"Previous balance due",createdAt:new Date().toISOString(),by:dpBooker()});
await dpLoad();audit(app.user.username,s?"UPDATE":"CREATE","distributor",sid,rec.storeName);ov.remove();done(sid)}
catch(err){btn.disabled=false;toast("Not saved: "+err.message,"error")}}}

function dpLedger(sid){
const s=DP.stores.find(x=>x.id===sid);let bal=0;
const rows=dpEntries(sid).map(e=>{bal=dpNum(bal+e.debit-e.credit);return '<tr><td>'+esc(dpWhen(e.date))+'</td><td>'+esc(e.label)+'</td><td>'+(e.debit||"")+'</td><td>'+(e.credit||"")+'</td><td>'+bal+'</td><td>'+(e.isPay&&dpCanDel()?'<button type="button" class="btn sm btn-danger" data-lunpay="'+esc(e.lid)+'">↩️ Unpaid</button>':"")+'</td></tr>'}).join("");
const ov=openModal("Ledger — "+s.storeName,'<div style="overflow:auto"><table class="tbl"><thead><tr><th>Date</th><th>Detail</th><th>Balance +</th><th>Recovered</th><th>Balance</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div><div class="grid g2" style="margin-top:10px"><div class="field"><label>Amount</label><input class="inp" id="dpl-amt" type="number" min="0" step="any"></div><div class="field"><label>Type</label><select class="inp" id="dpl-kind"><option value="payment">Payment received</option><option value="due">Add balance due</option></select></div></div><div class="field"><label>Note</label><input class="inp" id="dpl-note"></div>','<button class="btn btn-outline" data-close>Close</button><button class="btn btn-primary" id="dpl-save">Save Entry</button>',true);
ov.querySelector("[data-close]").onclick=()=>ov.remove();
ov.querySelectorAll("[data-lunpay]").forEach(x=>x.onclick=async()=>{const l=DP.ledger.find(y=>y.id===x.dataset.lunpay);if(!l||!dpCanDel())return;
if(!await confirmBox({title:"Unpaid",message:"Payment of "+dpRs(l.amount)+" will be reversed and the balance becomes due again. Continue?",confirmText:"Mark Unpaid",danger:true}))return;
try{await qDel("distledger",l.id);audit(app.user.username,"UPDATE","distributor",l.id,"Unpaid (payment reversed) "+s.storeName+" "+l.amount);await dpLoad();ov.remove();if(app.route==="dist_recovery")dmsRecovery();else dpRender();toast("Payment reversed: "+dpRs(l.amount)+" is due again","success");dpLedger(sid)}
catch(err){toast("Not reversed: "+err.message,"error")}});
const eid=id("dled");
ov.querySelector("#dpl-save").onclick=async e=>{const btn=e.currentTarget,amt=dpNum(ov.querySelector("#dpl-amt").value),kind=ov.querySelector("#dpl-kind").value;
if(!(amt>0))return toast("Enter a valid amount","error");
btn.disabled=true;
try{await dpLoad();if(kind==="payment"&&amt>dpDue(sid)){btn.disabled=false;return toast("Payment cannot exceed the balance due","error")}
await qPut("distledger",{id:eid,storeId:sid,kind:kind,amount:amt,note:ov.querySelector("#dpl-note").value.trim(),createdAt:new Date().toISOString(),by:dpBooker()});
audit(app.user.username,"CREATE","distributor",eid,s.storeName+" "+kind+" "+amt);await dpLoad();ov.remove();if(app.route==="dist_recovery")dmsRecovery();else dpRender();dpLedger(sid)}
catch(err){btn.disabled=false;toast("Not saved: "+err.message,"error")}}}

function dpPhotoQuick(sid){const s=DP.stores.find(x=>x.id===sid);if(!s)return;
const inp=document.createElement("input");inp.type="file";inp.accept="image/*";inp.setAttribute("capture","environment");
inp.onchange=async()=>{const fl=inp.files&&inp.files[0];if(!fl)return;
try{const d=await shrinkImg(fl,480,"image/jpeg",.7);if(!d||d.length>200000)return toast("Photo is too big, take another one","error");
await qPut("diststores",Object.assign({},s,{photo:d}));audit(app.user.username,"UPDATE","distributor",sid,"Store photo "+s.storeName);await dpLoad();toast("Photo saved","success");dpRender()}
catch(err){toast("Photo not saved: "+err.message,"error")}};inp.click()}
function dpStores(){
$("#dp-body").innerHTML='<div class="card"><div class="card-h"><div><h2>🏪 Medical Stores</h2><div class="sub">One panel per store: orders, delivery and ledger</div></div><button type="button" class="btn btn-success sm" id="dp-newstore">＋ New Store</button></div><div class="card-b"><input class="inp" id="dp-q" placeholder="🔍 Store, area, order dene wala ya order no" style="margin-bottom:10px"><div style="overflow:auto"><table class="tbl"><thead><tr><th>Medical Store</th><th>Area</th><th>Orders</th><th>Balance Due</th><th>Action</th></tr></thead><tbody id="dp-rows"></tbody></table></div></div></div>';
const draw=()=>{const q=$("#dp-q").value.trim().toLowerCase();
const L=DP.stores.filter(s=>[s.storeName,s.clinicName,s.area].concat(DP.orders.filter(o=>o.storeId===s.id).flatMap(o=>[o.orderNo,o.orderBy])).join(" ").toLowerCase().includes(q));
$("#dp-rows").innerHTML=L.map(s=>{const mine=DP.orders.filter(o=>o.storeId===s.id),p=mine.filter(o=>o.status==="Pending").length,due=dpDueAll(s.id),pv=dpPending(s.id),b=(a,t,c)=>'<button type="button" class="btn sm '+c+'" data-dps="'+a+'" data-sid="'+esc(s.id)+'">'+t+'</button>';
return '<tr><td><div style="display:flex;gap:10px;align-items:center">'+dpThumb(s,44)+'<div><b>'+esc(s.storeName)+'</b><div class="hint">'+esc(s.clinicName)+'</div></div></div></td><td>'+esc(s.area)+'</td><td>'+mine.length+(p?'<div class="hint">'+p+' pending</div>':"")+'</td><td><span class="badge '+(due>0?"amber":"green")+'">'+dpRs(due)+'</span>'+(pv?'<div class="hint">incl. pending '+dpRs(pv)+'</div>':"")+'</td><td><div class="dp-row" style="gap:5px;min-width:190px">'+b("open","📂 Kholein","btn-primary")+b("order","＋ Order","btn-success")+b("photo","📷 Photo","btn-outline")+(dpCanDel()?b("del","Delete","btn-danger"):"")+'</div></td></tr>'}).join("")||'<tr><td colspan="5">No store found.</td></tr>';
$$("[data-dps]").forEach(x=>x.onclick=()=>{const sid=x.dataset.sid,a=x.dataset.dps;if(a==="order")dpPick(sid);else if(a==="photo")dpPhotoQuick(sid);else if(a==="del")dpDelStore(sid);else{DP.open=sid;dpRender()}})};
$("#dp-q").oninput=draw;draw();$("#dp-newstore").onclick=()=>dpStoreForm(null,sid=>{DP.open=sid;dpRender()})}

/* ===== Distribution Management: har kaam ki alag screen. Data: distmaster ===== */
const dmsOf=k=>DP.master.filter(x=>x.kind===k);
/* Stock = opening + purchase - delivered orders (item ka naam match hona zaroori) */
function dmsStock(p){const n=p.name.trim().toLowerCase();
const inQ=dmsOf("purchase").filter(x=>x.productId===p.id).reduce((a,x)=>a+Number(x.qty),0);
const out=DP.orders.filter(o=>o.status==="Delivered").flatMap(o=>o.items).filter(i=>i.name.trim().toLowerCase()===n).reduce((a,i)=>a+Number(i.qty),0);
return dpNum(Number(p.opening||0)+inQ-out)}
const dmsStat=(c,i,l,v)=>'<div style="background:'+c+';color:#fff;border-radius:16px;padding:16px"><div style="font-size:24px">'+i+'</div><div style="font-size:22px;font-weight:900">'+v+'</div><div style="font-weight:700">'+l+'</div></div>';
const dmsGrid=h=>'<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:12px">'+h+'</div>';
const dmsTable=(heads,rows)=>'<div style="overflow:auto"><table class="tbl"><thead><tr>'+heads.map(h=>'<th>'+h+'</th>').join("")+'</tr></thead><tbody>'+(rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join("")+'</tr>').join("")||'<tr><td colspan="'+heads.length+'">No records yet.</td></tr>')+'</tbody></table></div>';
const dmsCard=(title,btn,body)=>'<div class="card"><div class="card-h"><h2>'+title+'</h2>'+(btn||"")+'</div><div class="card-b">'+body+'</div></div>';

async function dmsPage(page){const route=app.route;dpCSS();
$("#page").innerHTML='<div class="card dp-pad">Loading…</div>';
try{await dpLoad()}catch(e){if(app.route===route)$("#page").innerHTML='<div class="card dp-pad">Could not load data: '+esc(e.message)+'<br>Upload the new server.js and restart the server.</div>';return}
if(app.route!==route)return;
$("#page").innerHTML='<div class="medical-store-ui dp" style="max-width:1100px" id="dms"></div>';
({dash:dmsDash,companies:()=>dmsList("company"),products:()=>dmsList("product"),purchase:()=>dmsList("purchase"),recovery:dmsRecovery,reports:dmsReports})[page]()}

function dmsDash(){
const day=iso=>iso?new Date(iso).toLocaleDateString("en-CA"):"",t=day(new Date().toISOString());
const sale=d=>DP.orders.filter(o=>o.status==="Delivered"&&day(o.deliveredAt)===d).reduce((a,o)=>a+o.total,0);
const week=[6,5,4,3,2,1,0].map(n=>{const d=new Date();d.setDate(d.getDate()-n);return [d.toLocaleDateString("en-GB",{weekday:"short"}),sale(day(d.toISOString()))]}),max=Math.max(1,...week.map(w=>w[1]));
const low=dmsOf("product").filter(p=>dmsStock(p)<=Number(p.min||0));
$("#dms").innerHTML=dmsGrid(dmsStat("linear-gradient(135deg,#2563eb,#06b6d4)","📦","Products",dmsOf("product").length)+dmsStat("linear-gradient(135deg,#059669,#10b981)","🏪","Medical Stores",DP.stores.length)+dmsStat("linear-gradient(135deg,#7c3aed,#a855f7)","🧾","Todays Sale",dpRs(sale(t)))+dmsStat("linear-gradient(135deg,#e11d48,#f97316)","💰","Pending Recovery",dpRs(DP.stores.reduce((a,s)=>a+dpDueAll(s.id),0))))+
dmsCard("⚡ Quick Actions","",'<div class="dp-row">'+[["dist_order","🛒 New Order"],["dist_products","📦 Products"],["dist_purchase","📥 Purchase"],["dist_recovery","💰 Recovery"]].map(x=>'<button type="button" class="btn btn-primary" data-go-route="'+x[0]+'">'+x[1]+'</button>').join("")+'<button type="button" class="btn btn-success" id="dms-mine">🏦 Mera Panel</button>'+(dpCanDel()?'<button type="button" class="btn btn-outline" id="dms-payinfo">💳 Slip Payment Info</button>':"")+'</div>')+dmsMove()+
dmsCard("📊 Delivered Sale (7 days)","",'<div style="display:flex;gap:8px;align-items:flex-end;height:160px">'+week.map(w=>'<div style="flex:1;text-align:center;font-size:11px"><div>'+(w[1]||"")+'</div><div style="height:'+Math.round(w[1]/max*110+2)+'px;background:#4f46e5;border-radius:6px 6px 0 0"></div>'+w[0]+'</div>').join("")+'</div>')+
dmsCard("⚠️ Attention","",'<p>Pending orders: <b>'+DP.orders.filter(o=>o.status==="Pending").length+'</b></p>'+dmsTable(["Low Stock Product","Stock"],low.map(p=>[esc(p.name),dmsStock(p)])));
$$("[data-go-route]").forEach(b=>b.onclick=()=>go(b.dataset.goRoute));if($("#dms-payinfo"))$("#dms-payinfo").onclick=dpPayInfoForm;if($("#dms-mine"))$("#dms-mine").onclick=dpMine}

/* Mera Panel: din ki sale/wasooli aur company ko jama ki hui raqam. Entry sirf 12 ghante edit/delete ho sakti hai. */
const DP_LOCK_MS=12*3600*1000;
const dpDeps=()=>dmsOf("deposit").slice().sort((a,b)=>(b.createdAt||"")<(a.createdAt||"")?-1:1);
const dpEditable=x=>Date.now()-new Date(x.createdAt||0).getTime()<DP_LOCK_MS;
function dpMine(){
const day=iso=>iso?new Date(iso).toLocaleDateString("en-CA"):"",dd=n=>{const d=new Date();d.setDate(d.getDate()-n);return d.toLocaleDateString("en-CA")};
const days=[0,1,2,3,4,5,6].map(dd),deps=dpDeps();
const sale=d=>DP.orders.filter(o=>o.status==="Delivered"&&day(o.deliveredAt)===d).reduce((a,o)=>a+dpNum(o.total),0);
const got=d=>DP.ledger.filter(l=>l.kind==="payment"&&day(l.createdAt)===d).reduce((a,l)=>a+dpNum(l.amount),0);
const jama=d=>deps.filter(x=>x.date===d).reduce((a,x)=>a+dpNum(x.amount),0);
const sum=days.map(d=>'<tr><td>'+d+'</td><td>'+dpRs(sale(d))+'</td><td>'+dpRs(got(d))+'</td><td><b>'+dpRs(jama(d))+'</b></td><td>'+dpRs(got(d)-jama(d))+'</td></tr>').join("");
const hist=deps.map(x=>'<tr><td>'+esc(x.date)+'</td><td><b>'+dpRs(x.amount)+'</b></td><td>'+esc(x.note||"")+'<div class="hint">'+esc(x.by||"")+' · '+esc(dpWhen(x.createdAt))+'</div></td><td>'+(dpEditable(x)?'<button type="button" class="btn sm btn-outline" data-dpe="'+esc(x.id)+'">✏️</button> <button type="button" class="btn sm btn-danger" data-dpx="'+esc(x.id)+'">🗑</button>':'<span class="hint">🔒 Locked</span>')+'</td></tr>').join("")||'<tr><td colspan="4">No entry yet.</td></tr>';
const ov=openModal("🏦 Mera Panel — Company ko Jama",'<div style="overflow:auto"><table class="tbl"><thead><tr><th>Date</th><th>Delivered Sale</th><th>Wasooli</th><th>Company ko Jama</th><th>Wasooli − Jama</th></tr></thead><tbody>'+sum+'</tbody></table></div><div class="grid g2" style="margin-top:10px"><div class="field"><label>Date</label><input class="inp" id="dpm-date" type="date" value="'+dd(0)+'"></div><div class="field"><label>Amount jama kiya</label><input class="inp" id="dpm-amt" type="number" min="0" step="any"></div></div><div class="field"><label>Note</label><input class="inp" id="dpm-note"></div><div class="hint">Entry sirf 12 ghante tak edit/delete ho sakti hai, phir lock.</div><h3 style="margin:12px 0 6px">History</h3><div style="overflow:auto"><table class="tbl"><thead><tr><th>Date</th><th>Amount</th><th>Note</th><th></th></tr></thead><tbody>'+hist+'</tbody></table></div>','<button class="btn btn-outline" data-close>Close</button><button class="btn btn-primary" id="dpm-save">Save Entry</button>',true);
ov.querySelector("[data-close]").onclick=()=>ov.remove();
ov.querySelector("#dpm-save").onclick=async e=>{const btn=e.currentTarget,amt=dpNum(ov.querySelector("#dpm-amt").value),date=ov.querySelector("#dpm-date").value;
if(!(amt>0))return toast("Enter a valid amount","error");if(!date)return toast("Select a date","error");
btn.disabled=true;const rid=id("dep");
try{await qPut("distmaster",{id:rid,kind:"deposit",date:date,amount:amt,note:ov.querySelector("#dpm-note").value.trim(),createdAt:new Date().toISOString(),by:dpBooker()});
audit(app.user.username,"CREATE","distributor",rid,"Jama "+date+" "+amt);await dpLoad();ov.remove();dpMine()}
catch(err){btn.disabled=false;toast("Not saved: "+err.message,"error")}};
ov.querySelectorAll("[data-dpx]").forEach(x=>x.onclick=async()=>{const r=dpDeps().find(y=>y.id===x.dataset.dpx);if(!r||!dpEditable(r))return toast("Entry locked (12 ghante guzar gaye)","error");
if(!await confirmBox({title:"Delete",message:"Delete this entry of "+dpRs(r.amount)+"?",confirmText:"Delete",danger:true}))return;
try{await qDel("distmaster",r.id);audit(app.user.username,"DELETE","distributor",r.id,"Jama "+r.date+" "+r.amount);await dpLoad();ov.remove();dpMine()}catch(err){toast("Not deleted: "+err.message,"error")}});
ov.querySelectorAll("[data-dpe]").forEach(x=>x.onclick=async()=>{const r=dpDeps().find(y=>y.id===x.dataset.dpe);if(!r||!dpEditable(r))return toast("Entry locked (12 ghante guzar gaye)","error");
const v=prompt("New amount",r.amount);if(v===null)return;const n=dpNum(v);if(!(n>0))return toast("Enter a valid amount","error");
try{await qPut("distmaster",Object.assign({},r,{amount:n,editedAt:new Date().toISOString()}));audit(app.user.username,"UPDATE","distributor",r.id,"Jama "+r.date+" "+r.amount+"→"+n);await dpLoad();ov.remove();dpMine()}catch(err){toast("Not saved: "+err.message,"error")}})}

/* Aaj ki product-wise harkat: kitna order mila, kitna deliver hua, kitna pending */
function dmsMove(){
const day=iso=>iso?new Date(iso).toLocaleDateString("en-CA"):"",t=day(new Date().toISOString()),m={};
const add=(n,k,q)=>{const key=String(n||"").trim().toLowerCase();if(!key)return;(m[key]=m[key]||{name:String(n).trim(),ord:0,del:0,pen:0})[k]+=dpNum(q)};
DP.orders.forEach(o=>{if(day(o.createdAt)===t&&o.status!=="Cancelled")o.items.forEach(i=>add(i.name,"ord",i.qty));
if(o.status==="Delivered"&&day(o.deliveredAt)===t)o.items.forEach(i=>add(i.name,"del",i.qty));
if(o.status==="Pending")o.items.forEach(i=>add(i.name,"pen",i.qty))});
const L=Object.values(m).sort((a,b)=>b.ord+b.del-(a.ord+a.del));
return dmsCard("📈 Aaj ki Product-wise Harkat","",dmsTable(["Product","Ordered today","Delivered today","Pending (total)"],L.map(x=>[esc(x.name),x.ord,x.del,x.pen]))+(L.length?"":'<p class="hint">No movement today.</p>'))}
function dpPayInfoForm(){
const ov=openModal("Slip Payment Info",'<div class="field"><label>Online payment details (printed at the bottom of every slip)</label><textarea class="inp" id="dpi-t" rows="4" placeholder="EasyPaisa: 03482030865&#10;Name: Abdullah">'+esc(dpPayInfo())+'</textarea><div class="hint">One line each. Leave empty to hide it from slips.</div></div>','<button class="btn btn-outline" data-close>Cancel</button><button class="btn btn-primary" id="dpi-save">Save</button>');
ov.querySelector("[data-close]").onclick=()=>ov.remove();
ov.querySelector("#dpi-save").onclick=async e=>{const b=e.currentTarget;b.disabled=true;
try{await saveSettingsObj(Object.assign({},app.settings,{distPayInfo:ov.querySelector("#dpi-t").value.trim().slice(0,400)}));audit(app.user.username,"UPDATE","distributor","payinfo","Slip payment info");ov.remove();toast("Payment info saved","success")}
catch(err){b.disabled=false;toast("Not saved: "+err.message,"error")}}}


/* Companies, Products, Purchases: [key,label,type] */
const DMS_DEF={company:{title:"🏭 Companies",fields:[["name","Company Name *"],["phone","Phone"],["address","Address"]]},
product:{title:"📦 Products / Stock",fields:[["name","Product Name *"],["company","Company","company"],["category","Category"],["cost","Purchase Rate","number"],["rate","Sale Rate *","number"],["opening","Opening Stock","number"],["min","Low Stock Alert","number"]]},
purchase:{title:"📥 Purchases",fields:[["productId","Product *","product"],["qty","Qty *","number"],["cost","Purchase Rate *","number"],["invoice","Company Invoice No"],["date","Date","date"]]}};
function dmsList(kind){const def=DMS_DEF[kind],pname=i=>(DP.master.find(p=>p.id===i)||{}).name||"-";
const heads={company:["Company","Phone","Address"],product:["Product","Company","Category","Sale Rate","Stock"],purchase:["Date","Product","Qty","Rate","Amount","Invoice"]}[kind];
const cells=x=>kind==="company"?[esc(x.name),esc(x.phone||"-"),esc(x.address||"-")]:kind==="product"?[esc(x.name),esc(x.company||"-"),esc(x.category||"-"),dpRs(x.rate),dmsStock(x)]:[esc(x.date),esc(pname(x.productId)),esc(x.qty),dpRs(x.cost),dpRs(x.qty*x.cost),esc(x.invoice||"-")];
$("#dms").innerHTML=dmsCard(def.title,'<button type="button" class="btn btn-success sm" id="dms-add">＋ Add New</button>','<input class="inp" id="dms-q" placeholder="🔍 Search" style="margin-bottom:10px"><div id="dms-t"></div>');
const draw=()=>{const q=$("#dms-q").value.toLowerCase();
$("#dms-t").innerHTML=dmsTable(heads.concat("Action"),dmsOf(kind).sort((a,b)=>String(b.date||b.createdAt).localeCompare(String(a.date||a.createdAt))).map(x=>[x,cells(x)]).filter(r=>r[1].join(" ").toLowerCase().includes(q)).map(r=>r[1].concat('<div class="dp-row" style="gap:5px;flex-wrap:nowrap"><button type="button" class="btn btn-neutral sm" data-e="'+esc(r[0].id)+'">Edit</button>'+(dpCanDel()?'<button type="button" class="btn btn-danger sm" data-x="'+esc(r[0].id)+'">Delete</button>':"")+'</div>')));
$$("[data-e]").forEach(b=>b.onclick=()=>dmsForm(kind,DP.master.find(x=>x.id===b.dataset.e)));
$$("[data-x]").forEach(b=>b.onclick=async()=>{const x=DP.master.find(y=>y.id===b.dataset.x);
if(kind==="product"&&dmsOf("purchase").some(p=>p.productId===x.id))return toast("A purchase exists for this product. Delete it first.","error");
if(!await confirmBox({title:"Delete",message:"Delete this record?"+(kind==="purchase"?" The stock will also decrease.":""),confirmText:"Delete",danger:true}))return;
try{await qDel("distmaster",x.id);audit(app.user.username,"DELETE","distributor",x.id,kind+" "+(x.name||""));await dpLoad();dmsList(kind)}catch(e){toast("Delete nahi hua: "+e.message,"error")}})};
$("#dms-q").oninput=draw;draw();$("#dms-add").onclick=()=>dmsForm(kind)}

function dmsForm(kind,old){const def=DMS_DEF[kind],rid=old?old.id:id("dms"),val=k=>old&&old[k]!==undefined?old[k]:k==="date"?today():"";
const input=f=>f[2]==="company"||f[2]==="product"?'<select class="inp" id="dmf-'+f[0]+'"><option value="">Select</option>'+dmsOf(f[2]).map(x=>{const v=f[2]==="product"?x.id:x.name;return '<option value="'+esc(v)+'"'+(val(f[0])===v?" selected":"")+'>'+esc(x.name)+'</option>'}).join("")+'</select>':'<input class="inp" id="dmf-'+f[0]+'" type="'+(f[2]||"text")+'"'+(f[2]==="number"?' min="0" step="any"':"")+' value="'+esc(val(f[0]))+'">';
const ov=openModal(def.title,def.fields.map(f=>'<div class="field"><label>'+f[1]+'</label>'+input(f)+'</div>').join(""),'<button class="btn btn-outline" data-close>Cancel</button><button class="btn btn-primary" id="dmf-save">Save</button>');
ov.querySelector("[data-close]").onclick=()=>ov.remove();
ov.querySelector("#dmf-save").onclick=async e=>{const btn=e.currentTarget,rec=Object.assign({id:rid,kind:kind,createdAt:new Date().toISOString()},old||{});
for(const f of def.fields){const v=ov.querySelector("#dmf-"+f[0]).value.trim();if(f[1].endsWith("*")&&!v)return toast(f[1].replace(" *","")+" is required","error");if(f[2]==="number"&&Number(v)<0)return toast("Minus raqam nahi ho sakti","error");rec[f[0]]=f[2]==="number"?dpNum(v):v}
if(kind==="purchase"&&!(rec.qty>0))return toast("Enter a quantity greater than 0","error");
if(kind!=="purchase"&&dmsOf(kind).some(x=>x.id!==rid&&x.name.toLowerCase()===rec.name.toLowerCase()))return toast("This name already exists","error");
btn.disabled=true;try{await qPut("distmaster",rec);audit(app.user.username,old?"UPDATE":"CREATE","distributor",rid,kind);await dpLoad();ov.remove();dmsList(kind)}catch(err){btn.disabled=false;toast("Not saved: "+err.message,"error")}}}

function dmsRecovery(){const L=DP.stores.map(s=>[s,dpDueAll(s.id)]).filter(x=>x[1]>0).sort((a,b)=>b[1]-a[1]);
$("#dms").innerHTML=dmsGrid(dmsStat("linear-gradient(135deg,#e11d48,#f97316)","💰","Total Pending Recovery",dpRs(L.reduce((a,x)=>a+x[1],0)))+dmsStat("linear-gradient(135deg,#2563eb,#06b6d4)","🏪","Shops with Balance Due",L.length))+dmsCard("💰 Recovery","",dmsTable(["Medical Store","Area","Balance Due","Action"],L.map(x=>[esc(x[0].storeName),esc(x[0].area),'<b>'+dpRs(x[1])+'</b>','<button type="button" class="btn btn-success sm" data-r="'+esc(x[0].id)+'">Payment Received / Ledger</button>'])));
$$("[data-r]").forEach(b=>b.onclick=()=>{dpLedger(b.dataset.r)})}

function dmsReports(){const first=today().slice(0,8)+"01";
$("#dms").innerHTML=dmsCard("📈 Distribution Reports",'<button type="button" class="btn btn-outline sm" id="dmr-print">🖨 Print A4</button> <button type="button" class="btn btn-outline sm" id="dmr-csv">⬇ CSV</button>','<div class="dp-row"><div class="grow"><label>Se</label><input class="inp" type="date" id="dmr-a" value="'+first+'"></div><div class="grow"><label>To</label><input class="inp" type="date" id="dmr-b" value="'+today()+'"></div></div><div id="dmr-out"></div>');
const draw=()=>{const a=$("#dmr-a").value,b=$("#dmr-b").value,inR=iso=>{if(!iso)return false;const d=new Date(iso).toLocaleDateString("en-CA");return d>=a&&d<=b};
const booked=DP.orders.filter(o=>o.status!=="Cancelled"&&inR(o.createdAt)),sold=DP.orders.filter(o=>o.status==="Delivered"&&inR(o.deliveredAt)),pay=DP.ledger.filter(l=>l.kind==="payment"&&inR(l.createdAt)),sum=(L,k)=>dpNum(L.reduce((n,x)=>n+Number(x[k]),0));
const names=Array.from(new Set(booked.map(o=>o.booker)));
$("#dmr-out").innerHTML='<h3>Summary ('+esc(a)+' to '+esc(b)+')</h3>'+dmsTable(["Detail","Amount"],[["Booked Orders ("+booked.length+")",dpRs(sum(booked,"total"))],["Delivered Sale ("+sold.length+")",dpRs(sum(sold,"total"))],["Recovery",dpRs(sum(pay,"amount"))],["Purchases",dpRs(dmsOf("purchase").filter(p=>p.date>=a&&p.date<=b).reduce((n,p)=>n+p.qty*p.cost,0))]])+'<h3>Order Booker Report</h3>'+dmsTable(["Booker","Orders","Booked Amount"],names.map(n=>{const m=booked.filter(o=>o.booker===n);return [esc(n),m.length,dpRs(sum(m,"total"))]}))};
$("#dmr-a").onchange=$("#dmr-b").onchange=draw;draw();
$("#dmr-csv").onclick=()=>{const a=$("#dmr-a").value,b=$("#dmr-b").value,L=DP.orders.filter(o=>o.status!=="Cancelled"&&(o.createdAt||"")&&new Date(o.createdAt).toLocaleDateString("en-CA")>=a&&new Date(o.createdAt).toLocaleDateString("en-CA")<=b);
downloadCSV("distribution_"+a+"_to_"+b+".csv",["Order No","Date","Store","Area","Booker","Status","Total","Received"],L.map(o=>[o.orderNo,new Date(o.createdAt).toLocaleDateString("en-CA"),o.storeName,o.area,o.booker,o.status,o.total,dpPaidOn(o.id)]))};
$("#dmr-print").onclick=()=>printHTML('<div style="font-family:Arial;color:#000"><style>.tbl{width:100%;border-collapse:collapse}.tbl th,.tbl td{border:1px solid #000;padding:5px;text-align:left}</style><h2>'+esc(app.settings.clinicName||"")+' — Distribution Report</h2>'+$("#dmr-out").innerHTML+'</div>',"A4")}
