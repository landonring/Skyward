/* space.js — live space stations and satellites on the globe.
   The server caches CelesTrak TLEs and propagates them with SGP4, so the
   browser only has to draw the returned ground positions. */
window.App = window.App || {};

App.space = (function () {
  const REFRESH_MS = 10000;
  // One shared glyph for the map and the side panel. currentColor lets the
  // panel tint it while the map image is recoloured per object kind.
  const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24">' +
    '<g fill="currentColor">' +
    '<rect x="9.8" y="8.2" width="4.4" height="7.6" rx="1.1"/>' +
    '<rect x="2.2" y="9.7" width="6.3" height="5.2" rx=".8"/>' +
    '<rect x="15.5" y="9.7" width="6.3" height="5.2" rx=".8"/>' +
    '<rect x="8.5" y="11.4" width="1.3" height="1.8"/>' +
    '<rect x="14.2" y="11.4" width="1.3" height="1.8"/>' +
    '<circle cx="12" cy="4.3" r="1.35"/>' +
    '</g>' +
    '<path d="M12 5.6v2.6" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>' +
    '</svg>';
  let satellites = [];
  let meta = { updated: null, source: "", error: null, stale: false };
  let started = false, timer = null, inFlight = null, seq = 0;

  function emit() {
    window.dispatchEvent(new CustomEvent("skyward:satellites", {
      detail: { satellites, meta },
    }));
  }

  function load() {
    if (inFlight) return inFlight;
    const mine = ++seq;
    inFlight = fetch("/api/satellites", { cache: "no-store" })
      .then(r => r.ok ? r.json() : Promise.reject(new Error("space " + r.status)))
      .then(d => {
        if (mine !== seq) return;
        if (Array.isArray(d.satellites)) satellites = d.satellites;
        meta = {
          updated: d.updated || null,
          source: d.source || "CelesTrak TLE",
          error: d.error || null,
          stale: !!d.stale,
        };
        emit();
      })
      .catch(err => {
        if (mine !== seq) return;
        // Keep the last good positions on screen; note that the refresh failed
        // rather than turning the space layer into a flickering empty sky.
        meta = Object.assign({}, meta, { error: String(err && err.message || err) });
        emit();
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  function start() {
    if (started) return;
    started = true;
    load();
    timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, REFRESH_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") load();
    });
  }

  function stop() {
    started = false;
    if (timer) clearInterval(timer);
    timer = null;
  }

  function find(query) {
    const q = String(query || "").trim().toUpperCase();
    if (!q) return [];
    return satellites
      .filter(s => s.name.toUpperCase().includes(q)
        || (s.aliases || []).some(a => String(a).toUpperCase().includes(q))
        || String(s.norad_id) === q)
      .sort((a, b) => {
        const ap = a.name.toUpperCase().startsWith(q) ? 0 : 1;
        const bp = b.name.toUpperCase().startsWith(q) ? 0 : 1;
        return ap - bp || a.name.localeCompare(b.name);
      })
      .slice(0, 4);
  }

  return {
    start, stop, load, find, iconSvg: ICON_SVG,
    get satellites() { return satellites; },
    get meta() { return meta; },
  };
})();
