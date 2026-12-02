/* ZainMed: strong secrets khud bana kar config.json mein likhta hai.   Chalayen:  npm run security:secrets
   - masterKey    : Owner panel ka password (sirf tab bana'ta hai jab khali / kamzor ho)
   - sessionSecret: login tokens ki mohar (32+ harf)
   Purani strong value kabhi overwrite nahi hoti. dbPass aap ko khud likhna hai. */
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const file = path.join(__dirname, "..", "config.json");
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { console.log("config.json nahi mili, nayi ban rahi hai."); }
const weak = v => !v || v === "ChangeMe@123" || String(v).length < 8;
const rnd = n => crypto.randomBytes(n).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n);
let madeMaster = null;
if (weak(cfg.masterKey)) { madeMaster = rnd(10) + "-" + rnd(10) + "-" + rnd(6); cfg.masterKey = madeMaster; }
if (!cfg.sessionSecret || String(cfg.sessionSecret).length < 32) cfg.sessionSecret = crypto.randomBytes(32).toString("hex");
if (!cfg.masterUser || cfg.masterUser === "owner") cfg.masterUser = cfg.masterUser || "owner";
fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
console.log("\n config.json update ho gayi.");
if (madeMaster) {
  console.log("\n  OWNER PANEL KA NAYA PASSWORD (masterKey):\n\n      " + madeMaster + "\n\n  Isay abhi kisi mehfooz jagah likh lein. Dobara nahi dikhaya jayega (config.json mein hi rahega).");
} else console.log(" masterKey pehle se strong hai, wahi rakha gaya.");
console.log("\n  Yaad rakhein: dbPass (database password) config.json mein khud likhein, aur config.json kabhi GitHub / kisi ko share na karein.\n");
