/* weather.js — precipitation radar and aviation hazard overlays.
   The server caches RainViewer's public tile manifest and AviationWeather's
   SIGMET/AIRMET feed. The browser only supplies the MapLibre raster URL and
   draws the advisory polygons. */
window.App = window.App || {};

App.weather = (function () {
  const REFRESH_MS = 5 * 60 * 1000;
  let radar = null;
  let advisories = null;
  let started = false, timer = null, inFlight = null, seq = 0;
  let error = null;

  function emit() {
    window.dispatchEvent(new CustomEvent("skyward:weather", {
      detail: { radar, advisories, error },
    }));
  }

  function load() {
    if (inFlight) return inFlight;
    const mine = ++seq;
    inFlight = fetch("/api/weather", { cache: "no-store" })
      .then(r => r.ok ? r.json() : Promise.reject(new Error("weather " + r.status)))
      .then(d => {
        if (mine !== seq) return;
        radar = d.radar || null;
        advisories = d.advisories || null;
        error = (radar && radar.error) || (advisories && advisories.error) || null;
        emit();
      })
      .catch(err => {
        if (mine !== seq) return;
        error = String(err && err.message || err);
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

  /* MapLibre wants an array of tile templates. Only the latest frame is
     rendered; the earlier frames remain in the payload for a future scrubber. */
  function radarTiles() {
    if (!radar || !radar.available || !radar.tile_template) return [];
    return [radar.tile_template];
  }

  function radarLabel() {
    if (!radar) return "Weather radar";
    if (!radar.available) return "Weather radar unavailable";
    const when = radar.latest_iso || "";
    return "NEXRAD-style composite · " + when.replace("T", " ").replace("Z", " UTC");
  }

  function hazardColor(hazard) {
    const h = String(hazard || "").toUpperCase();
    if (h.includes("CONVECT") || h.includes("TS")) return "#ff4b74";
    if (h.includes("TURB")) return "#ffad42";
    if (h.includes("ICE") || h.includes("ICING")) return "#67d7ff";
    if (h.includes("VA") || h.includes("VOLCAN")) return "#c89bff";
    if (h.includes("IFR") || h.includes("MTN")) return "#ffd166";
    return "#ffd166";
  }

  function advisoryFeatures() {
    const rows = (advisories && advisories.advisories) || [];
    const features = [];
    for (const a of rows) {
      const ring = Array.isArray(a.coords) ? a.coords.filter(p =>
        Array.isArray(p) && p.length >= 2 && isFinite(p[0]) && isFinite(p[1])) : [];
      if (ring.length < 3) continue;
      if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
        ring.push(ring[0]);
      }
      const lon = ring.slice(0, -1).reduce((sum, p) => sum + p[0], 0) / Math.max(1, ring.length - 1);
      const lat = ring.slice(0, -1).reduce((sum, p) => sum + p[1], 0) / Math.max(1, ring.length - 1);
      features.push({
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [ring] },
        properties: {
          id: a.id || "",
          kind: a.kind || "SIGMET",
          hazard: a.hazard || "",
          label: a.label || a.kind || "Weather advisory",
          color: hazardColor(a.hazard),
          lat, lon,
          valid_to: a.valid_to || null,
        },
      });
    }
    return { type: "FeatureCollection", features };
  }

  function advisoryList() {
    return (advisories && advisories.advisories) || [];
  }

  return {
    start, load, radarTiles, radarLabel, advisoryFeatures, advisoryList,
    get radar() { return radar; },
    get advisories() { return advisories; },
    get error() { return error; },
  };
})();
