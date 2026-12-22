/* sw.js — app-shell cache for the installed Skyward app.
   Live traffic, airports search and audio always go to the network; the shell
   (HTML, CSS, JS, icons) is kept so a cold launch opens instantly and an
   offline launch still shows the interface instead of a browser error. */
const VERSION = "skyward-shell-v46";
const SHELL = [
  "/",
  "/radar",
  "/dashboard",
  "/airport",
  "/settings",
  "/css/style.css",
  "/favicon.svg",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  "/js/data.js",
  "/js/settings.js",
  "/js/space.js",
  "/js/launches.js",
  "/js/weather.js",
  "/js/transcript.js",
  "/js/audio.js",
  "/js/radar.js",
  "/js/mapgl.js",
  "/js/aircraft3d.js",
  "/js/airport-layout.js",
  "/js/airport3d.js",
  "/models/a320.glb",
  "/models/a350.glb",
  "/models/a380.glb",
  "/models/b737.glb",
  "/models/b787.glb",
  "/vendor/three/three.module.js",
  "/vendor/three/addons/loaders/GLTFLoader.js",
  "/vendor/three/addons/utils/BufferGeometryUtils.js",
  "/js/cameras.js",
  "/js/playback.js",
  "/js/dashboard.js",
  "/js/chat.js",
  "/js/airportview.js",
  "/js/flight.js",
  "/js/search.js",
  "/js/router.js",
  "/js/update.js",
  "/js/app.js",
  "/config.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      // Cache entries independently: one unavailable file must not stop the
      // whole shell from installing.
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/audio/") || url.pathname.startsWith("/feeds/")) return;

  // App launches: fresh shell when online, cached shell when offline.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put("/", copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match("/")))
    );
    return;
  }

  // Static shell: fresh when online, cached when offline. Network-first keeps
  // an installed app in step with each deploy instead of serving an old build.
  event.respondWith(
    fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then((cache) => cache.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
