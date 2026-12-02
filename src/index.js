const ALLOWED_ORIGINS = new Set([
  "https://shopelevateworld-hash.github.io",
  "https://bank-of-spanky.shopelevateworld.workers.dev"
]);
const DEFAULT_ORIGIN = "https://shopelevateworld-hash.github.io";
const COMMUNITY_STATE_KEY = "community:feed:v1";

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : DEFAULT_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
async function printfulGet(path, env) {
  return fetch(`https://api.printful.com${path}`, {
    headers: {
      "Authorization": `Bearer ${env.PRINTFUL_API_KEY}`,
      "Accept": "application/json",
      "X-PF-Store-Id": "19111295"
    }
  });
}
function publicPost(p) {
  return {
    id: String(p.id || ""),
    category: String(p.category || "BANK OF SPANKY"),
    copy: String(p.copy || ""),
    status: String(p.status || ""),
    date: String(p.date || ""),
    time: String(p.time || ""),
    actualAt: String(p.actualAt || ""),
    format: String(p.format || ""),
    brief: String(p.brief || ""),
    slotLabel: String(p.slotLabel || "")
  };
}
function samePost(a, b) {
  return a.category === b.category && a.copy === b.copy &&
    a.status === b.status && a.date === b.date &&
    a.time === b.time && a.actualAt === b.actualAt;
}
async function getCommunityState(env) {
  if (!env.COMMUNITY_FEED) return null;
  return await env.COMMUNITY_FEED.get(COMMUNITY_STATE_KEY, "json");
}
async function publishCommunity(request, env, origin) {
  if (!env.COMMUNITY_FEED) return json({ error: "Community KV binding COMMUNITY_FEED is not configured" }, 503, origin);
  if (!env.COMMUNITY_ADMIN_TOKEN) return json({ error: "Community publishing secret is not configured" }, 503, origin);
  const auth = request.headers.get("Authorization") || "";
  if (auth !== `Bearer ${env.COMMUNITY_ADMIN_TOKEN}`) return json({ error: "Unauthorized" }, 401, origin);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON body" }, 400, origin); }
  if (!body || !Array.isArray(body.posts)) return json({ error: "Expected a posts array" }, 400, origin);
  if (body.posts.length > 2000) return json({ error: "Too many posts" }, 413, origin);

  const nextPosts = body.posts
    .filter(p => p && p.id && p.copy && ["ready", "published"].includes(String(p.status || "").toLowerCase()))
    .map(publicPost);
  const previous = await getCommunityState(env);
  const oldPosts = Array.isArray(previous?.posts) ? previous.posts : [];
  const oldMap = new Map(oldPosts.map(p => [p.id, p]));
  const newMap = new Map(nextPosts.map(p => [p.id, p]));
  let added = 0, removed = 0, updated = 0;
  for (const [id, post] of newMap) {
    if (!oldMap.has(id)) added++;
    else if (!samePost(oldMap.get(id), post)) updated++;
  }
  for (const id of oldMap.keys()) if (!newMap.has(id)) removed++;

  const notifications = Array.isArray(previous?.notifications) ? previous.notifications.slice(0, 19) : [];
  const now = new Date().toISOString();
  if (added || removed || updated) {
    let title, message, type;
    const changes = [];
    if (added) changes.push(added + " new approved tweet" + (added === 1 ? "" : "s") + " added");
    if (updated) changes.push(updated + " tweet" + (updated === 1 ? "" : "s") + " updated");
    if (removed) changes.push(removed + " tweet" + (removed === 1 ? "" : "s") + " removed");
    type = added && !removed && !updated ? "added" : removed && !added && !updated ? "removed" : "updated";
    title = type === "added" ? "NEW TWEETS ADDED" : type === "removed" ? "TWEETS REMOVED" : "CONTENT UPDATED";
    message = changes.join(" · ");
    notifications.unshift({ id: crypto.randomUUID(), title, message, type, time: now });
  }
  const state = { updatedAt: now, posts: nextPosts, notifications };
  await env.COMMUNITY_FEED.put(COMMUNITY_STATE_KEY, JSON.stringify(state));
  return json({ ok: true, added, removed, updated, published: nextPosts.length, updatedAt: now }, 200, origin);
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed" }, 403, origin);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });

    if (url.pathname === "/api/health" && (request.method === "GET" || request.method === "HEAD")) {
      return json({ ok: true, service: "bank-of-spanky-api", assets: Boolean(env.ASSETS), communityFeed: Boolean(env.COMMUNITY_FEED), communityAuth: Boolean(env.COMMUNITY_ADMIN_TOKEN) }, 200, origin);
    }
    if (url.pathname === "/api/community/feed" && request.method === "GET") {
      if (!env.COMMUNITY_FEED) return json({ updatedAt: null, posts: [], notifications: [], error: "Community feed storage is not configured" }, 503, origin);
      const state = await getCommunityState(env);
      return json(state || { updatedAt: null, posts: [], notifications: [] }, 200, origin);
    }
    if (url.pathname === "/api/community/publish" && request.method === "POST") {
      return publishCommunity(request, env, origin);
    }

    if (url.pathname.startsWith("/api/printful/")) {
      if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed" }, 405, origin);
      if (!env.PRINTFUL_API_KEY) return json({ error: "Printful API secret is not configured" }, 503, origin);
      let apiPath;
      if (url.pathname === "/api/printful/stores") apiPath = "/stores";
      else if (url.pathname === "/api/printful/products") apiPath = "/store/products";
      else if (url.pathname === "/api/printful/templates") apiPath = "/product-templates?limit=100";
      else if (url.pathname === "/api/printful/template") apiPath = "/product-templates/497623456";
      else if (/^\/api\/printful\/products\/\d+$/.test(url.pathname)) apiPath = `/store/products/${url.pathname.split("/").pop()}`;
      else return json({ error: "Not found" }, 404, origin);
      try {
        const upstream = await printfulGet(apiPath, env);
        const body = await upstream.json();
        return json(body, upstream.status, origin);
      } catch {
        return json({ error: "Could not reach Printful" }, 502, origin);
      }
    }

    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Method not allowed" }, 405, origin);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Static assets binding is not configured.", { status: 503 });
  }
};