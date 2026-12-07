// ILCA Coach: works with no signal on the water.
// - The app page: try the internet first so updates arrive, but if there's no answer within a few seconds
//   use the copy saved on the phone.
// - The AI files (about 19 MB): their web address includes the version number, so they never change.
//   Once saved on the phone they're always used from there.
// - Everything else (the wind forecast) goes straight to the internet.
const PAGE_CACHE = "ilca-page-v1";
const AI_CACHE = "ilca-ai-v1";            // the page fills this too (see getReadyOffline in index.html)
const AI_HOSTS = ["cdn.jsdelivr.net", "storage.googleapis.com"];
const PAGE_WAIT_MS = 4000;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(PAGE_CACHE)
    .then((c) => c.addAll(["./", "./manifest.webmanifest", "./icon-180.png", "./icon-512.png"]))
    .catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keep = new Set([PAGE_CACHE, AI_CACHE]);
    for (const k of await caches.keys()) if (k.startsWith("ilca-") && !keep.has(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (AI_HOSTS.includes(url.hostname)) e.respondWith(aiFile(req, e));
  else if (url.origin === self.location.origin) e.respondWith(pageFile(req, e));
});

async function aiFile(req, e) {
  const cache = await caches.open(AI_CACHE);
  const hit = await cache.match(req.url, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) e.waitUntil(cache.put(req.url, res.clone()).catch(() => {}));
  return res;
}

async function pageFile(req, e) {
  const cache = await caches.open(PAGE_CACHE);
  const key = req.mode === "navigate" ? "./" : req.url.split("?")[0];
  const net = fetch(req).then((res) => {
    if (res.ok && res.type === "basic") return cache.put(key, res.clone()).catch(() => {}).then(() => res);
    return res;
  });
  e.waitUntil(net.catch(() => {}));         // keep saving the fresh copy even if we answer from the phone first
  const saved = () => cache.match(key, { ignoreSearch: true });
  try {
    return await Promise.race([net, new Promise((_, no) => setTimeout(() => no(new Error("slow")), PAGE_WAIT_MS))]);
  } catch {
    const hit = await saved();
    if (hit) return hit;
    return net;                             // nothing saved yet: keep waiting for the internet
  }
}
