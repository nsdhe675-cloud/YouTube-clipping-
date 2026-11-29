// Bybit new-listing sniper. Paper trading by default. Node 18+, no dependencies.
const fs = require("fs"), crypto = require("crypto");
const E = process.env;
const LIVE = E.LIVE === "true";
const BASE = E.BYBIT_TESTNET === "true" ? "https://api-testnet.bybit.com" : "https://api.bybit.com";
const KEY = E.BYBIT_KEY, SEC = E.BYBIT_SECRET;
const USDT = +(E.TRADE_USDT || 10);         // size per trade
const SL = +(E.STOP_LOSS_PCT || 15);        // sell if down this %
const TP = +(E.TAKE_PROFIT_PCT || 30);      // sell if up this %
const MAXPOS = +(E.MAX_POSITIONS || 3);
const POLL = +(E.POLL_SEC || 30);
const STATE = E.STATE_FILE || "./state.json";

if (LIVE && !(KEY && SEC)) { console.error("LIVE needs BYBIT_KEY and BYBIT_SECRET"); process.exit(1); }

async function notify(text) {
  console.log(text);
  const jobs = [];
  if (E.TG_TOKEN && E.TG_CHAT)
    jobs.push(fetch(`https://api.telegram.org/bot${E.TG_TOKEN}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: E.TG_CHAT, text, disable_web_page_preview: true }) }));
  if (E.DISCORD_WEBHOOK)
    jobs.push(fetch(E.DISCORD_WEBHOOK, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text }) }));
  await Promise.allSettled(jobs);
}

async function api(method, path, p = {}, auth = false) {
  let url = BASE + path, body;
  const ts = Date.now().toString(), rw = "5000", h = { "Content-Type": "application/json" };
  let payload;
  if (method === "GET") { payload = new URLSearchParams(p).toString(); if (payload) url += "?" + payload; }
  else { body = payload = JSON.stringify(p); }
  if (auth) {
    h["X-BAPI-API-KEY"] = KEY; h["X-BAPI-TIMESTAMP"] = ts; h["X-BAPI-RECV-WINDOW"] = rw;
    h["X-BAPI-SIGN"] = crypto.createHmac("sha256", SEC).update(ts + KEY + rw + payload).digest("hex");
  }
  const r = await fetch(url, { method, headers: h, body });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { throw new Error(`${path}: HTTP ${r.status} (region blocked?)`); }
  if (j.retCode !== 0) throw new Error(`${path}: ${j.retMsg}`);
  return j.result;
}

let st = { known: null, positions: {}, closed: [] };
try { st = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch {}
const save = () => { try { fs.writeFileSync(STATE, JSON.stringify(st)); } catch {} };
const price = async (s) => +(await api("GET", "/v5/market/tickers", { category: "spot", symbol: s })).list[0].lastPrice;
const floorTo = (q, step) => { const d = (step.split(".")[1] || "").length; return (Math.floor(q / +step + 1e-9) * +step).toFixed(d); };

async function buy(inst) {
  const sym = inst.symbol;
  if (Object.keys(st.positions).length >= MAXPOS) return notify(`⏭️ Skipped ${sym}: max positions (${MAXPOS}) reached`);
  const px = await price(sym);
  let qty = USDT / px;
  if (LIVE) {
    await api("POST", "/v5/order/create", { category: "spot", symbol: sym, side: "Buy", orderType: "Market", qty: String(USDT), marketUnit: "quoteCoin" }, true);
    await new Promise((r) => setTimeout(r, 2000));
    const w = await api("GET", "/v5/account/wallet-balance", { accountType: "UNIFIED", coin: inst.baseCoin }, true);
    qty = +w.list[0].coin[0].walletBalance;
  }
  st.positions[sym] = { entry: px, qty, step: inst.lotSizeFilter.basePrecision, base: inst.baseCoin, t: Date.now() };
  await notify(`${LIVE ? "🟢 BOUGHT" : "📝 PAPER BUY"} ${sym}\n$${USDT} @ ${px}\nSL -${SL}% / TP +${TP}%`);
}

async function sell(sym, px, why) {
  const p = st.positions[sym];
  if (LIVE) await api("POST", "/v5/order/create", { category: "spot", symbol: sym, side: "Sell", orderType: "Market", qty: floorTo(p.qty, p.step) }, true);
  const pct = ((px / p.entry - 1) * 100).toFixed(1);
  st.closed.push({ sym, pct: +pct, why });
  delete st.positions[sym];
  await notify(`${LIVE ? "🔴 SOLD" : "📝 PAPER SELL"} ${sym} (${why})\n${p.entry} → ${px} = ${pct}%`);
}

async function tick() {
  try {
    const list = (await api("GET", "/v5/market/instruments-info", { category: "spot" })).list
      .filter((i) => i.quoteCoin === "USDT");
    const trading = list.filter((i) => i.status === "Trading");
    if (!st.known) { st.known = trading.map((i) => i.symbol); save(); console.log("Seeded", st.known.length); }
    const known = new Set(st.known);
    for (const i of trading) {
      if (known.has(i.symbol)) continue;
      known.add(i.symbol); st.known = [...known]; save();
      await notify(`🆕 New Bybit listing: ${i.symbol}`);
      try { await buy(i); } catch (e) { await notify(`⚠️ Buy failed ${i.symbol}: ${e.message}`); }
    }
    for (const sym of Object.keys(st.positions)) {
      const px = await price(sym), ch = (px / st.positions[sym].entry - 1) * 100;
      if (ch <= -SL) await sell(sym, px, "stop-loss");
      else if (ch >= TP) await sell(sym, px, "take-profit");
    }
    save();
  } catch (e) { console.error("tick:", e.message); }
}

notify(`🤖 Bybit bot started in ${LIVE ? "LIVE" : "PAPER"} mode`);
tick(); setInterval(tick, POLL * 1000);
