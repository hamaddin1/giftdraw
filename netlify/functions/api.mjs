import { getStore } from "@netlify/blobs";

// GiftDraw API — Secret Santa draws stored in Netlify Blobs.
// POST /api/draw            { names: [...] }        -> { code, count }
// GET  /api/draw?code=XXXX  { }                     -> { names: [...] } (names only, never matches)
// POST /api/reveal          { code, name }          -> { match } for that one person only
// GET  /api/stats           { }                     -> { draws } global counter

const store = () => getStore("giftdraw");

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
      const draws = (await s.get("meta:draws", { type: "json" })) || { count: 0 };
      return json({ draws: draws.count });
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
      await s.setJSON(`draw:${code}`, { names: unique, pairs, created: Date.now() });
      const meta = (await s.get("meta:draws", { type: "json" })) || { count: 0 };
      await s.setJSON("meta:draws", { count: meta.count + 1 });
      return json({ code, count: unique.length });
    }

    if (req.method === "GET" && url.pathname.endsWith("/draw")) {
      const code = (url.searchParams.get("code") || "").toUpperCase();
      const draw = await s.get(`draw:${code}`, { type: "json" });
      if (!draw) return json({ error: "Draw not found. Check the code." }, 404);
      return json({ names: draw.names });
    }

    if (req.method === "POST" && url.pathname.endsWith("/reveal")) {
      const body = await req.json().catch(() => ({}));
      const code = String(body.code || "").toUpperCase();
      const name = String(body.name || "").trim();
      const draw = await s.get(`draw:${code}`, { type: "json" });
      if (!draw) return json({ error: "Draw not found. Check the code." }, 404);
      if (!(name in draw.pairs)) return json({ error: "That name is not in this draw." }, 400);
      return json({ match: draw.pairs[name] });
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    return json({ error: "Server error: " + err.message }, 500);
  }
};

export const config = { path: "/api/*" };
