/* data.js — shared state + polling. Views subscribe to updates. A single
   region-of-interest drives OpenSky polling (radar range / airport area). */
window.App = window.App || {};

App.data = (function () {
  let home = { lat: 39.5, lon: -98.35 }, haveHome = false;
  let radiusMi = 50;
  let region = null;           // {lat, lon, rangeNm, bbox}
  let aircraft = [];           // latest parsed list
  let byIcao = new Map();
  const trails = new Map();    // icao -> [[lat,lon,alt,t], ...]
  let status = null, globalCount = null, tfrFeatures = [];
  let selected = null;
  let pollInterval = 60, pollTimer = null, nextPollAt = 0, lastMeta = null;
  const listeners = [];

  const MI_PER_NM = 1.15078;

  function onUpdate(cb) { listeners.push(cb); }
  function emit(kind) { listeners.forEach(cb => { try { cb(kind); } catch (e) { console.error(e); } }); }

  /* ---- setup ---- */
  async function loadStatus() {
    try {
      status = await fetch("/api/status").then(r => r.json());
      pollInterval = Math.max(status.poll_interval || 60, 12);
      if (status.home && status.home.lat != null) { home = { lat: status.home.lat, lon: status.home.lon }; haveHome = true; }
      if (status.home && status.home.radius_mi) radiusMi = status.home.radius_mi;
    } catch (e) { status = { error: true }; }
    emit("status");
  }

  function locate() {
    return new Promise(resolve => {
      if (!navigator.geolocation) return resolve();
      navigator.geolocation.getCurrentPosition(
        pos => { home = { lat: pos.coords.latitude, lon: pos.coords.longitude }; haveHome = true; emit("home"); resolve(); },
        () => resolve(),
        { timeout: 8000 }
      );
    });
  }

  /* ---- region / polling ---- */
  function bboxFor(lat, lon, rangeNm) {
    const dLat = rangeNm / 60;
    const dLon = rangeNm / 60 / (Math.cos(lat * Math.PI / 180) || 1);
    return { lamin: lat - dLat, lamax: lat + dLat, lomin: lon - dLon, lomax: lon + dLon };
  }

  function setRegion(lat, lon, rangeNm) {
    region = { lat, lon, rangeNm, bbox: bboxFor(lat, lon, rangeNm) };
    poll();
    schedule();
  }

  // Fetch an exact rectangle (used by the map so every plane in view shows).
  function setBbox(bbox) {
    region = {
      lat: (bbox.lamin + bbox.lamax) / 2, lon: (bbox.lomin + bbox.lomax) / 2,
      rangeNm: null, bbox: bbox,
    };
    poll();
    schedule();
  }

  async function poll() {
    if (!region) return;
    const b = region.bbox;
    try {
      const url = `/api/states?lamin=${b.lamin}&lamax=${b.lamax}&lomin=${b.lomin}&lomax=${b.lomax}`;
      const d = await fetch(url).then(r => r.json());
      aircraft = d.aircraft || [];
      byIcao = new Map(aircraft.map(a => [a.icao24, a]));
      const now = Date.now();
      for (const a of aircraft) {
        a._t = now;   // client stamp for dead-reckoning
        let t = trails.get(a.icao24); if (!t) { t = []; trails.set(a.icao24, t); }
        t.push([a.lat, a.lon, a.geo_altitude != null ? a.geo_altitude : a.baro_altitude, now]);
        if (t.length > 60) t.shift();
      }
      if (d.status) status = d.status;
      lastMeta = { cached: d.cached, age: d.age, count: aircraft.length, source: d.source };
      emit("aircraft");
    } catch (e) { /* keep prior */ }
  }

  function schedule() {
    clearTimeout(pollTimer);
    nextPollAt = Date.now() + pollInterval * 1000;
    pollTimer = setTimeout(() => poll().then(schedule), pollInterval * 1000);
  }

  async function refreshGlobal() {
    try { const g = await fetch("/api/global").then(r => r.json()); globalCount = g.count; emit("global"); }
    catch (e) { /* keep */ }
  }
  async function loadTfr() {
    try { const t = await fetch("/api/airspace/tfr").then(r => r.json()); tfrFeatures = t.features || []; emit("tfr"); }
    catch (e) { /* keep */ }
  }

  /* ---- home / radius (settings-driven) ---- */
  function setHome(lat, lon) { home = { lat, lon }; haveHome = true; emit("home"); }
  function setRadius(mi) { radiusMi = mi; emit("radius"); }

  /* ---- selection ---- */
  function select(icao) { selected = icao; emit("select"); }
  function clearSelection() { selected = null; emit("select"); }

  /* ---- active callsign (the plane ATC is talking to -> highlighted blue) ---- */
  const activeCallsigns = new Map();   // normalized callsign -> last-mentioned ms
  const ACTIVE_MS = 30000;
  function normCs(cs) { return (cs || "").toUpperCase().replace(/\s+/g, ""); }
  function setActiveCallsign(cs) {
    const n = normCs(cs);
    if (!n) return;
    activeCallsigns.set(n, Date.now());
    emit("active");
  }
  function isActiveCallsign(cs) {
    const t = activeCallsigns.get(normCs(cs));
    return !!t && Date.now() - t < ACTIVE_MS;
  }

  /* ---- helpers ---- */
  function distMi(lat, lon) {
    const R = 3958.8, tr = d => d * Math.PI / 180;
    const dLat = tr(lat - home.lat), dLon = tr(lon - home.lon);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(tr(home.lat)) * Math.cos(tr(lat)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  }
  function nearCount() { return aircraft.filter(a => distMi(a.lat, a.lon) <= radiusMi).length; }
  function emergencies() { return aircraft.filter(a => a.emergency); }

  return {
    onUpdate, loadStatus, locate, setRegion, setBbox, poll, refreshGlobal, loadTfr,
    setHome, setRadius, select, clearSelection, setActiveCallsign, isActiveCallsign,
    distMi, nearCount, emergencies,
    get home() { return home; }, get haveHome() { return haveHome; },
    get radiusMi() { return radiusMi; },
    get aircraft() { return aircraft; }, get byIcao() { return byIcao; },
    get trails() { return trails; }, get status() { return status; },
    get globalCount() { return globalCount; }, get tfrFeatures() { return tfrFeatures; },
    get selected() { return selected; }, get region() { return region; },
    get meta() { return lastMeta; }, MI_PER_NM,
  };
})();
