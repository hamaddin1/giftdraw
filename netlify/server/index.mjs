import { getStore } from "@netlify/blobs";

// GiftDraw API — Secret Santa draws, served by Netlify Server.
// Same routes and responses as the old Netlify Function, so the
// frontend (index.html) needs NO changes:
//   POST /api/draw            { names: [...] }  -> { code, count }
//   GET  /api/draw?code=XXXX                    -> { names: [...] } (names only, never matches)
//   POST /api/reveal          { code, name }    -> { match } for that one person only
//   GET  /api/stats                             -> { draws } global counter
//
// Why a Server, not a Function: Netlify Unwrapped Track 1 requires a
// "featured primitive" — Netlify Server or Agent Runners (Official Rules
// §3, §7 pass/fail gate). Functions are a different primitive, so the
// Function version would fail that gate. The Server also genuinely
// powers a core feature here: this long-lived process keeps a warm
// in-memory cache of draws and of the stats counter between requests
// (write-through to Blobs, which stays the persistent store — the cache
// is per-instance and an instance scales to zero after ~5 idle minutes,
// so Blobs is always the source of truth on a cache miss).

const store = () => getStore("giftdraw");

// In-memory state — the Server-only part. Kept between requests on the
// same instance; Blobs is read on a miss and written on every change.
const drawCache = new Map();
let statsCache = null; // null = not loaded yet on this instance

async function loadDraw(code) {
  if (drawCache.has(code)) return drawCache.get(code);
  const draw = await store().get(`draw:${code}`, { type: "json" });
  if (draw) drawCache.set(code, draw);
  return draw;
}

async function loadStatsCount() {
  if (statsCache !== null) return statsCache;
  const meta = (await store().get("meta:draws", { type: "json" })) || { count: 0 };
  statsCache = meta.count;
  return statsCache;
}

function derangement(names) {
  // Shuffle until nobody draws themselves (max 100 tries, then rotate by 1).
  const n = names.length;
  for (let attempt = 0; attempt < 100; attempt++) {
    const shuffled = [...names];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    if (shuffled.every((v, i) => v !== names[i])) return shuffled;
  }
  return names.map((_, i) => names[(i + 1) % n]);
}

function makeCode() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

export default async (req) => {
  const url = new URL(req.url);
  const s = store();
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { "content-type": "application/json" },
    });

  try {
    if (url.pathname.endsWith("/stats")) {
      return json({ draws: await loadStatsCount() });
    }

    if (req.method === "POST" && url.pathname.endsWith("/draw")) {
      const body = await req.json().catch(() => ({}));
      const names = (body.names || [])
        .map((x) => String(x).trim())
        .filter(Boolean)
        .slice(0, 30);
      const unique = [...new Set(names)];
      if (unique.length < 3) return json({ error: "Add at least 3 different names." }, 400);
      const matches = derangement(unique);
      const pairs = {};
      unique.forEach((name, i) => (pairs[name] = matches[i]));
      const code = makeCode();
      const draw = { names: unique, pairs, created: Date.now() };
      await s.setJSON(`draw:${code}`, draw);
      drawCache.set(code, draw); // warm cache, write-through
      const count = (await loadStatsCount()) + 1;
      await s.setJSON("meta:draws", { count });
      statsCache = count;
      return json({ code, count: unique.length });
    }

    if (req.method === "GET" && url.pathname.endsWith("/draw")) {
      const code = (url.searchParams.get("code") || "").toUpperCase();
      const draw = await loadDraw(code);
      if (!draw) return json({ error: "Draw not found. Check the code." }, 404);
      return json({ names: draw.names });
    }

    if (req.method === "POST" && url.pathname.endsWith("/reveal")) {
      const body = await req.json().catch(() => ({}));
      const code = String(body.code || "").toUpperCase();
      const name = String(body.name || "").trim();
      const draw = await loadDraw(code);
      if (!draw) return json({ error: "Draw not found. Check the code." }, 404);
      if (!(name in draw.pairs)) return json({ error: "That name is not in this draw." }, 400);
      return json({ match: draw.pairs[name] });
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    return json({ error: "Server error: " + err.message }, 500);
  }
};

// Only /api/* reaches this server; static files (index.html) are served first.
export const config = { path: "/api/*" };
