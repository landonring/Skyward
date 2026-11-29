/* app.js — boot: init modules, load data, wire router + nav status + immersive. */
window.App = window.App || {};

/* Shared HTML-escaping helpers. ADS-B callsigns, airspace names, and other
   upstream text are untrusted input — always escape before putting them in
   innerHTML or an attribute. */
App.esc = function (s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
};
App.escAttr = App.esc;
App.safeHref = function (url) {
  const u = String(url || "").trim();
  return /^(https?:|mailto:|\/|#)/i.test(u) ? App.esc(u) : "#";
};

/* Shared blink phase for contacts ATC is currently talking to/about. */
App.blinkOn = function () {
  return Math.floor(Date.now() / 450) % 2 === 0;
};

/* ===================== INSTALLED APP =====================
   Skyward is served as a standalone PWA. The shell is cached by the service
   worker and the status bar is translucent. */
App.pwa = (function () {
  function standalone() {
    return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  }
  function init() {
    if (standalone()) document.documentElement.classList.add("standalone");
    if (window.SKYWARD_BUILTIN) return;   // bundled app: no shell cache needed
    if (!("serviceWorker" in navigator)) return;
    const secure = location.protocol === "https:" ||
      location.hostname === "localhost" || location.hostname === "127.0.0.1";
    if (!secure) return;
    navigator.serviceWorker.register("/sw.js").catch(() => { /* offline cache unavailable */ });
  }
  return { init, standalone };
})();

/* ===================== IMMERSIVE FULLSCREEN =====================
   Hides every piece of chrome (nav, banner) and takes the browser fullscreen
   so the scope fills the display. One button + the F key toggle it; leaving
   browser fullscreen (Esc) restores the chrome. */
App.immersive = (function () {
  const KEY = "skyward.immersive";

  function active() { return document.body.classList.contains("immersive"); }

  function sync() {
    const on = active();
    const btn = document.getElementById("immersiveBtn");
    if (btn) {
      btn.classList.toggle("active", on);
      btn.textContent = on ? "⤡" : "⛶";
      btn.title = on ? "Exit immersive fullscreen (F)" : "Immersive fullscreen (F)";
      btn.setAttribute("aria-label", btn.title);
    }
    const ex = document.getElementById("immersiveExit");
    if (ex) ex.classList.toggle("hidden", !on);
    // Let the canvases re-measure now that the nav is gone.
    setTimeout(() => window.dispatchEvent(new Event("resize")), 80);
  }

  async function enter() {
    document.body.classList.add("immersive");
    try { sessionStorage.setItem(KEY, "1"); } catch (e) { /* private mode */ }
    sync();
    try {
      if (document.fullscreenEnabled && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch (e) { /* not allowed — immersive chrome still applies */ }
  }

  async function exit() {
    document.body.classList.remove("immersive");
    try { sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    sync();
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
    } catch (e) { /* ignore */ }
  }

  function toggle() { return active() ? exit() : enter(); }

  function init() {
    const btn = document.getElementById("immersiveBtn");
    if (btn) btn.addEventListener("click", toggle);
    const ex = document.getElementById("immersiveExit");
    if (ex) ex.addEventListener("click", exit);

    document.addEventListener("fullscreenchange", () => {
      // Esc (or the browser's own control) left fullscreen: drop our state too.
      if (!document.fullscreenElement && active()) { exit(); }
    });

    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target && e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" ||
          (e.target && e.target.isContentEditable)) return;
      if (e.key === "f" || e.key === "F") { e.preventDefault(); toggle(); }
    });

    // Restore the previous session's immersive state (no fullscreen re-request:
    // browsers require a gesture for that).
    let restore = false;
    try { restore = sessionStorage.getItem(KEY) === "1"; } catch (e) { /* ignore */ }
    if (restore) { document.body.classList.add("immersive"); sync(); }
    else { sync(); }
  }

  return { init, toggle, enter, exit, active };
})();

(function () {
  function updateNav() {
    const el = document.getElementById("navStatus");
    if (!el) return;
    const s = App.data.status || {};
    if (s.embedded || window.SKYWARD_BUILTIN) { el.textContent = "BUILT-IN"; el.className = "nav-status warn"; }
    else if (s.error) { el.textContent = "OFFLINE"; el.className = "nav-status err"; }
    else if (s.authenticated || s.prefer_free_sources) { el.textContent = "LIVE"; el.className = "nav-status ok"; }
    else { el.textContent = "LIMITED"; el.className = "nav-status warn"; }
  }

  async function boot() {
    if (window.SKYWARD_BUILTIN) {
      document.title = "Skyward — ATC radar";
      const tag = document.querySelector(".brand-word i");
      if (tag) tag.textContent = "ATC RADAR";
    }
    App.pwa.init();
    App.immersive.init();
    App.audio.init();
    App.transcript.init();
    App.space.start();   // orbital catalog; the globe draws it when opened
    App.launches.start(); // next rocket launches, counted down in the sidebar
    App.weather.start(); // radar mosaic + SIGMET/AIRMET cache
    App.cameras.init();
    App.radar.init();
    App.playback.init();
    App.dashboard.init();
    App.airportview.init();
    App.flight.init();
    App.search.init();

    await App.data.loadStatus();
    updateNav();
    App.data.onUpdate(updateNav);
    App.update.check();   // not awaited — cross-origin check must never block boot

    // Apply saved settings (radius + manual home), then prime a data region so
    // every view has traffic immediately.
    const manualHome = App.settings.applyLocation();
    App.data.setRegion(App.data.home.lat, App.data.home.lon,
      Math.round((App.data.radiusMi || 50) / App.data.MI_PER_NM) || 100);

    // Views come up now — geolocation must never hold boot hostage, since a
    // permission prompt can stay open indefinitely.
    App.router.init();

    // Warm the globe engine in the background so MAP opens with planes, not a
    // loading spinner.
    setTimeout(() => { if (App.mapGl) App.mapGl.preload(); }, 600);

    if (!manualHome) App.data.locate();   // async; emits "home" when it resolves
    App.data.loadTfr();
    App.data.refreshGlobal();
    setInterval(() => App.data.refreshGlobal(), 5 * 60 * 1000);

    App.audio.resume();   // pick back up a feed that was playing before a reload
  }

  window.addEventListener("DOMContentLoaded", boot);
})();
