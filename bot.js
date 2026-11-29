// New-coin alert bot: Telegram + Discord, optional filters. Node 18+, no dependencies.
const fs = require("fs");

const {
  TG_TOKEN, TG_CHAT,            // Telegram (optional)
  DISCORD_WEBHOOK,              // Discord webhook URL (optional)
  CG_API_KEY,                   // CoinGecko key (optional, recommended)
  MIN_MCAP = "0",               // skip coins below this market cap (USD)
  MIN_VOLUME = "0",             // skip coins below this 24h volume (USD)
  POLL_MIN = "5",
  STATE_FILE = "./known.json",
} = process.env;

if (!(TG_TOKEN && TG_CHAT) && !DISCORD_WEBHOOK) {
  console.error("Set TG_TOKEN+TG_CHAT and/or DISCORD_WEBHOOK");
  process.exit(1);
}

const base = "https://api.coingecko.com/api/v3";
const headers = CG_API_KEY ? { "x-cg-demo-api-key": CG_API_KEY } : {};
const get = async (path) => {
  const r = await fetch(base + path, { headers });
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
};

let known = null;
try { known = new Set(JSON.parse(fs.readFileSync(STATE_FILE, "utf8"))); } catch {}

const save = () => {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify([...known])); } catch {}
};

async function notify(text) {
  const jobs = [];
  if (TG_TOKEN && TG_CHAT)
    jobs.push(fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: TG_CHAT, text, disable_web_page_preview: true }),
    }));
  if (DISCORD_WEBHOOK)
    jobs.push(fetch(DISCORD_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text }),
    }));
  await Promise.allSettled(jobs);
}

const usd = (n) => (n == null ? "n/a" : "$" + Number(n).toLocaleString());

async function check() {
  try {
    const ids = (await get("/coins/list")).map((c) => c.id);
    if (!known) { known = new Set(ids); save(); console.log("Seeded", ids.length); return; }

    const fresh = ids.filter((i) => !known.has(i));
    if (!fresh.length) return;

    // market data for filters (max 250 ids per call)
    const stats = {};
    for (let i = 0; i < fresh.length; i += 250) {
      const chunk = fresh.slice(i, i + 250).join(",");
      try {
        for (const c of await get(`/coins/markets?vs_currency=usd&ids=${chunk}&per_page=250`))
          stats[c.id] = c;
      } catch (e) { console.error("markets:", e.message); }
    }

    for (const id of fresh) {
      const s = stats[id] || {};
      const mcap = s.market_cap ?? 0, vol = s.total_volume ?? 0;
      if (mcap < +MIN_MCAP || vol < +MIN_VOLUME) { known.add(id); continue; }
      await notify(
        `🆕 New coin: ${s.name || id}${s.symbol ? ` (${s.symbol.toUpperCase()})` : ""}\n` +
        `Price: ${usd(s.current_price)}\nMcap: ${usd(s.market_cap)}\nVol 24h: ${usd(s.total_volume)}\n` +
        `https://www.coingecko.com/en/coins/${id}`
      );
      known.add(id);
    }
    save();
  } catch (e) { console.error("check:", e.message); }
}

check();
setInterval(check, Math.max(1, +POLL_MIN) * 60 * 1000);
