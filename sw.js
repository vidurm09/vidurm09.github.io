/* VIDUR.US — Offline-First Service Worker */

const CACHE_NAME = "vidur-us-v6";
const NETWORK_TIMEOUT_MS = 5000;

const APP_SHELL_URLS = [
  "./",
  "./commute/",
  "./sf/",
  "./games/",
  "./crate/",
  "./notes/",
  "./breathe/",
  "./styles.css?v=4",
  "./app.js?v=4",
  "./favicon.svg",
  "./manifest.webmanifest",
  "./games/games.css?v=4",
  "./games/games.js?v=4",
  "./crate/crate.css?v=4",
  "./crate/crate.js?v=4",
  "./breathe/simulator.html?v=4",
  "./feeds.json",
  "./events.json",
  "./crate.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        APP_SHELL_URLS.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

function isNetworkFirstRequest(request, url) {
  if (request.mode === "navigate") return true;
  const accept = request.headers.get("accept") || "";
  if (accept.includes("text/html")) return true;
  const path = url.pathname;
  return path.endsWith("/") || path.endsWith(".html") || path.endsWith(".json");
}

async function matchFromCache(cache, request) {
  const direct = await cache.match(request, { ignoreSearch: true });
  if (direct) return direct;

  const url = new URL(request.url);
  if (url.pathname.endsWith("/index.html")) {
    const normalizedPath = url.pathname.slice(0, -"index.html".length) || "/";
    const normalizedUrl = new URL(normalizedPath, url.origin).href;
    const normalizedMatch = await cache.match(normalizedUrl, { ignoreSearch: true });
    if (normalizedMatch) return normalizedMatch;
  }
  return null;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal });
    if (response && response.ok) {
      if (response.type === "basic") {
        cache.put(request, response.clone()).catch(() => null);
      }
      return response;
    }
    const cached = await matchFromCache(cache, request);
    if (cached) return cached;
    return response;
  } catch (_) {
    const cached = await matchFromCache(cache, request);
    if (cached) return cached;
    const url = new URL(request.url);
    const isRootDocNav =
      request.mode === "navigate" &&
      request.destination === "document" &&
      (url.pathname === "/" || url.pathname === "/index.html");
    if (isRootDocNav) {
      const rootFallback = await cache.match("./", { ignoreSearch: true });
      if (rootFallback) return rootFallback;
    }
    return new Response("Offline", {
      status: 503,
      statusText: "Service Unavailable",
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === "basic") {
      cache.put(request, response.clone()).catch(() => null);
    }
    return response;
  } catch (_) {
    const fallback = await cache.match(request, { ignoreSearch: true });
    if (fallback) return fallback;
    return new Response("", { status: 504, statusText: "Gateway Timeout" });
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Ignore cross-origin requests (Open-Meteo, transit.vidur.us, KEXP, embeds)
  if (url.origin !== self.location.origin) return;

  if (isNetworkFirstRequest(request, url)) {
    event.respondWith(networkFirst(request));
  } else {
    event.respondWith(cacheFirst(request));
  }
});
