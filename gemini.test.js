const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), vm = require("vm");
const src = fs.readFileSync(__dirname + "/server.js", "utf8");
const code = src.slice(src.indexOf("let geminiGood"), src.indexOf("async function askLLM("));
function build(behave) {
  const calls = [];
  const fetch = async (url, o) => { const m = decodeURIComponent(/models\/([^:]+):/.exec(url)[1]); calls.push(m + "@" + Date.now()); return behave(m, o); };
  const ctx = { fetch, AbortSignal, console: { error() {} }, errMsg: e => e.message, setTimeout, clearTimeout, Promise, Date, JSON, Map, Math, encodeURIComponent, GEMINI_KEY: "k", GEMINI_MODEL: "m-slow", GEMINI_FALLBACKS: ["m-fast", "m-bad"],
    geminiBad: new Map(), geminiList: { at: Date.now(), models: ["m-found"] }, discoverGeminiModels: async () => ["m-found"] };
  vm.createContext(ctx); vm.runInContext(code, ctx); return { ctx, calls };
}
const ok = t => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: t }] } }] }) });
const wait = ms => new Promise(r => setTimeout(r, ms));
test("hedged: slow first model does not block — second model answers after hedge delay", async () => {
  const { ctx, calls } = build(async m => { if (m === "m-slow") { await wait(1500); return ok("slow"); } return ok("fast:" + m); });
  const t0 = Date.now(); const r = await ctx.geminiGenerate({}, { fast: true, hedgeMs: 100, timeoutMs: 5000 });
  assert.match(r, /^fast:/); assert.ok(Date.now() - t0 < 800, "answered quickly, took " + (Date.now() - t0)); assert.ok(calls.length >= 2);
});
test("hedged: error moves to next model immediately; sticky good model is tried first next time", async () => {
  const { ctx, calls } = build(async m => m === "m-slow" ? { ok: false, status: 503, json: async () => ({ error: { message: "busy" } }) } : ok("ok:" + m));
  const t0 = Date.now(); const r = await ctx.geminiGenerate({}, { fast: true, hedgeMs: 3000, timeoutMs: 5000 });
  assert.match(r, /^ok:/); assert.ok(Date.now() - t0 < 500);
  const good = r.slice(3); calls.length = 0;
  await ctx.geminiGenerate({}, { fast: true, hedgeMs: 3000, timeoutMs: 5000 });
  assert.equal(calls[0].split("@")[0], good, "sticky model first");
});
test("hedged: all fail -> rejects with last error; non-hedged path unchanged (sequential)", async () => {
  const bad = async () => ({ ok: false, status: 500, json: async () => ({ error: { message: "boom" } }) });
  const a = build(bad); await assert.rejects(a.ctx.geminiGenerate({}, { hedgeMs: 50, timeoutMs: 1000 }), /boom/);
  const b = build(async m => m === "m-slow" ? bad() : ok("seq:" + m)); assert.match(await b.ctx.geminiGenerate({}, {}), /^seq:/);
});
