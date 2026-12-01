const fs = require("fs");
const E = process.env;
if (!E.TG_TOKEN) { console.error("Set TG_TOKEN"); process.exit(1); }
const START = +(E.START_BAL || 1000), USD = +(E.TRADE_USD || 10), SL = +(E.STOP_LOSS_PCT || 15), TP = +(E.TAKE_PROFIT_PCT || 30), MAXPOS = +(E.MAX_POSITIONS || 5), MIN_VOL = +(E.MIN_VOLUME || 5000), MAX_PUMP = +(E.MAX_PUMP_PCT || 50);
const API = "https://api.mexc.com/api/v3", TG = `https://api.telegram.org/bot${E.TG_TOKEN}`;
let db = { known: null, users: {}, offset: 0 };
try { db = JSON.parse(fs.readFileSync((E.DB_FILE || "demo.json"), "utf8")); } catch {}
const save = () => fs.writeFileSync((E.DB_FILE || "demo.json"), JSON.stringify(db));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p) => { const r = await fetch(API + p); if (!r.ok) throw new Error(p + " " + r.status); return r.json(); };
const send = async (id, t) => { await fetch(TG + "/sendMessage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: id, text: t }) }).catch(() => {}); await wait(40); };
const live = async () => Object.fromEntries((await get("/ticker/price")).map((t) => [t.symbol, +t.price]));
const fresh = () => ({ bal: START, active: true, pos: {}, done: [] });
const HELP = `Demo trading bot (FAKE money, not financial advice).\nI pretend-buy $${USD} of each new MEXC coin and pretend-sell at -${SL}% or +${TP}%.\n\n/balance - your fake account\n/trades - last 10 trades\n/stop - pause new trades\n/resume - resume\n/reset - restart with $${START}`;

async function handle(id, cmd) {
  let u = db.users[id];
  if (cmd === "/start") { if (!u) u = db.users[id] = fresh(); return send(id, `Welcome! You have $${START} of fake money.\n\n${HELP}`); }
  if (!u) return send(id, "Send /start first.");
  if (cmd === "/help") return send(id, HELP);
  if (cmd === "/stop") { u.active = false; return send(id, "Paused. Open trades still close on their own. /resume to restart."); }
  if (cmd === "/resume") { u.active = true; return send(id, "Resumed."); }
  if (cmd === "/reset") { db.users[id] = fresh(); return send(id, `Reset. You have $${START} again.`); }
  if (cmd === "/balance") {
    const px = await live().catch(() => ({}));
    let v = u.bal, lines = [];
    for (const [s, p] of Object.entries(u.pos)) { const c = ((px[s] || p.entry) / p.entry - 1) * 100; v += p.usd * (1 + c / 100); lines.push(`${s} ${c.toFixed(1)}%`); }
    return send(id, `Equity: $${v.toFixed(2)} (start $${START})\nCash: $${u.bal.toFixed(2)}\nOpen: ${lines.length ? "\n" + lines.join("\n") : "none"}\nClosed trades: ${u.done.length}`);
  }
  if (cmd === "/trades") return send(id, u.done.length ? u.done.slice(-10).map((d) => `${d.s} ${d.ch.toFixed(1)}%`).join("\n") : "No closed trades yet.");
}
async function poll() {
  try {
    const r = await (await fetch(`${TG}/getUpdates?timeout=25&offset=${db.offset}`)).json();
    for (const up of r.result || []) {
      db.offset = up.update_id + 1;
      const m = up.message;
      if (!m || !m.text || m.chat.type !== "private") continue;
      await handle(String(m.chat.id), m.text.trim().split(/[ @]/)[0].toLowerCase());
    }
    save();
  } catch (e) { console.error("poll:", e.message); await wait(5000); }
  setImmediate(poll);
}
async function findNew() {
  try {
    const names = (await get("/exchangeInfo")).symbols.filter((s) => s.quoteAsset === "USDT" && s.isSpotTradingAllowed !== false && (s.status === "1" || s.status === "ENABLED")).map((s) => s.symbol);
    if (!db.known) { db.known = names; save(); console.log("Seeded", names.length); return; }
    const k = new Set(db.known), fr = names.filter((s) => !k.has(s));
    db.known = [...new Set([...db.known, ...names])]; save();
    if (!fr.length) return;
    const px = await live();
    for (const s of fr) {
      let why = "";
      try {
        const k24 = await get(`/ticker/24hr?symbol=${s}`);
        const vol = +k24.quoteVolume || 0, pump = +k24.openPrice > 0 ? (+k24.lastPrice / +k24.openPrice - 1) * 100 : 0;
        if (vol < MIN_VOL) why = `low volume ($${Math.round(vol)})`;
        else if (pump > MAX_PUMP) why = `already up ${pump.toFixed(0)}%`;
      } catch {}
      for (const [id, u] of Object.entries(db.users)) {
        if (!u.active) continue;
        let t = `🆕 New MEXC listing: ${s}`;
        if (why) t += `\n⏭️ Skipped: ${why}`;
        else if (px[s] && u.bal >= USD && Object.keys(u.pos).length < MAXPOS) { u.bal -= USD; u.pos[s] = { entry: px[s], usd: USD }; t += `\n📝 DEMO BUY $${USD} @ ${px[s]}`; }
        await send(id, t);
      }
    }
    save();
  } catch (e) { console.error("new:", e.message); }
}
async function watch() {
  try {
    if (!Object.values(db.users).some((u) => Object.keys(u.pos).length)) return;
    const px = await live();
    for (const [id, u] of Object.entries(db.users))
      for (const [s, p] of Object.entries(u.pos)) {
        if (!px[s]) continue;
        const c = (px[s] / p.entry - 1) * 100;
        if (c <= -SL || c >= TP) {
          u.bal += p.usd * (1 + c / 100); delete u.pos[s]; u.done.push({ s, ch: c });
          await send(id, `📝 DEMO SELL ${s}\n${c.toFixed(1)}% ($${(p.usd * c / 100).toFixed(2)})\nCash: $${u.bal.toFixed(2)}`);
        }
      }
    save();
  } catch (e) { console.error("watch:", e.message); }
}
console.log("Demo bot started");
poll(); findNew(); setInterval(findNew, 30000); setInterval(watch, 20000);
