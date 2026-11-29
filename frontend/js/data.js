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
  const routes = new Map();    // icao -> {origin, destination, origin_lat, ...}
  // Contacts added from a search/type lookup or a flight tracker stay pinned
  // across the worldwide refresh until the feed starts reporting them again.
  const pinned = new Map();     // icao -> aircraft snapshot
  let quickPoll = false;       // a cached snapshot came back — re-poll shortly
  let quickLeft = 0;           // how many quick follow-ups a view change gets
  let status = null, globalCount = null, tfrFeatures = [];
  let selected = null;
  let playing = false;         // time-travel: the list below is a recording
  let worldMode = false;       // globe zoomed out: ask for the whole planet
  const MAX_POLL_MS = 10000;   // the visible traffic snapshot never waits longer than this
  const POLL_HEADROOM_MS = 2000; // rendering the big map can make a timer fire late
  let pollInterval = 10, pollTimer = null, nextPollAt = 0, lastMeta = null;
  let lastPollStarted = 0;
  let pollSeq = 0, pollCtrl = null;
  const listeners = [];

  const MI_PER_NM = 1.15078;

  function onUpdate(cb) { listeners.push(cb); }
  function emit(kind) { listeners.forEach(cb => { try { cb(kind); } catch (e) { console.error(e); } }); }

  /* ---- setup ---- */
  async function loadStatus() {
    try {
      status = await fetch("/api/status").then(r => r.json());
      // The map's own cadence is capped at ten seconds; a server asking for a
      // slower interval must not make the UI look frozen.
      pollInterval = Math.min(MAX_POLL_MS / 1000, Math.max(status.poll_interval || 10, 5));
      if (status.home && status.home.lat != null) { home = { lat: status.home.lat, lon: status.home.lon }; haveHome = true; }
      if (status.home && status.home.radius_mi) radiusMi = status.home.radius_mi;
    } catch (e) { status = { error: true }; }
    emit("status");
  }

  function useNativeFix(loc) {
    if (!loc || loc.lat == null || loc.lon == null) return false;
    home = { lat: loc.lat, lon: loc.lon };
    haveHome = true;
    emit("home");
    return true;
  }

  function locate() {
    // The native shell asks for location through Core Location, so WebKit never
    // shows its own "127.0.0.1 would like to use your location" prompt.
    if (window.SKYWARD_NATIVE) {
      return new Promise(resolve => {
        if (useNativeFix(window.SKYWARD_NATIVE_LOCATION)) return resolve();
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.removeEventListener("skyward-native-location", ok);
          window.removeEventListener("skyward-native-location-error", bad);
          clearTimeout(timer);
          resolve();
        };
        const ok = e => { useNativeFix(e.detail); finish(); };
        const bad = () => finish();
        const timer = setTimeout(finish, 9000);
        window.addEventListener("skyward-native-location", ok);
        window.addEventListener("skyward-native-location-error", bad);
      });
    }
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
    // Keep the box inside the valid lat/lon ranges the API accepts: a large
    // range at high latitude pushes past ±180° of longitude (and past a pole),
    // which the server rejects with a 400 — leaving the scope empty.
    const dLat = rangeNm / 60;
    const dLon = dLat / (Math.cos(Math.max(-85, Math.min(85, lat)) * Math.PI / 180) || 1);
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const b = {
      lamin: clamp(lat - dLat, -89.5, 89.5),
      lamax: clamp(lat + dLat, -89.5, 89.5),
      lomin: clamp(lon - dLon, -179.5, 179.5),
      lomax: clamp(lon + dLon, -179.5, 179.5),
    };
    if (b.lamin >= b.lamax) { b.lamin = clamp(lat - 0.05, -89.9, 89.9); b.lamax = clamp(lat + 0.05, -89.9, 89.9); }
    if (b.lomin >= b.lomax) { b.lomin = clamp(lon - 0.05, -179.9, 179.9); b.lomax = clamp(lon + 0.05, -179.9, 179.9); }
    return b;
  }

  function setRegion(lat, lon, rangeNm) {
    worldMode = false;   // a fixed scope around home, not the whole planet
    region = { lat, lon, rangeNm, bbox: bboxFor(lat, lon, rangeNm) };
    quickLeft = 2;       // the server may answer from cache first
    poll();
    schedule();
  }

  // Wide globe view: one worldwide snapshot instead of a viewport bbox. The
  // server caches that global call separately, so this stays cheap.
  function setWorldMode(on) {
    on = !!on;
    if (worldMode === on) return;
    worldMode = on;
    quickLeft = 2;
    poll();
    schedule();
  }

  // A map that hasn't been laid out yet (hidden, zero-size, mid-resize) reports
  // a collapsed or inverted rectangle; the API rejects that with a 400 and the
  // radar stays empty. Guarantee a usable box before asking for traffic.
  function validBbox(b) {
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    let lamin = clamp(Number(b.lamin) || 0, -89.5, 89.5);
    let lamax = clamp(Number(b.lamax) || 0, -89.5, 89.5);
    let lomin = clamp(Number(b.lomin) || 0, -179.5, 179.5);
    let lomax = clamp(Number(b.lomax) || 0, -179.5, 179.5);
    if (lamax - lamin < 0.02) {
      const c = (lamin + lamax) / 2;
      lamin = clamp(c - 0.01, -89.5, 89.5); lamax = clamp(c + 0.01, -89.5, 89.5);
    }
    if (lomax - lomin < 0.02) {
      const c = (lomin + lomax) / 2;
      lomin = clamp(c - 0.01, -179.5, 179.5); lomax = clamp(c + 0.01, -179.5, 179.5);
    }
    return { lamin, lamax, lomin, lomax };
  }

  // Fetch an exact rectangle (used by the map so every plane in view shows).
  function setBbox(bbox) {
    const b = validBbox(bbox);
    region = {
      lat: (b.lamin + b.lamax) / 2, lon: (b.lomin + b.lomax) / 2,
      rangeNm: null, bbox: b,
    };
    quickLeft = 2;
    poll();
    schedule();
  }

  async function poll() {
    if (playing) return;                  // playback owns the picture
    if (!region && !worldMode) return;
    lastPollStarted = Date.now();
    const seq = ++pollSeq;
    const b = region ? region.bbox : null;

    // A pan/zoom (or a new airport) changes the request while the previous one
    // is still in flight. Abort it so an older, larger/smaller bbox can never
    // overwrite the current view's traffic.
    if (pollCtrl) pollCtrl.abort();
    const ctrl = new AbortController();
    pollCtrl = ctrl;

    try {
      const url = worldMode
        ? "/api/states/world"
        : `/api/states?lamin=${b.lamin}&lamax=${b.lamax}&lomin=${b.lomin}&lomax=${b.lomax}`;
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`states ${res.status}`);
      const d = await res.json();
      if (seq !== pollSeq || ctrl.signal.aborted) return;

      const incoming = (d.aircraft || []).filter(a => {
        const age = Number(a.position_age);
        // Parked aircraft transmit positions much less often than airborne
        // ones; keep them on the map for 15 minutes instead of two. Military
        // contacts arrive from a register that is swept every few minutes, so
        // they get a longer leash too (the server uses the same window).
        const maxAge = a.on_ground ? 900 : (a.military ? 400 : 120);
        return !(Number.isFinite(age) && age > maxAge);
      });
      const now = Date.now();
      // A worldwide snapshot can come back empty (upstream rate limit). Keep the
      // contacts already on screen instead of blanking the globe.
      if (!(worldMode && !incoming.length && aircraft.length)) {
        const previousByIcao = byIcao;
        aircraft = incoming;
        byIcao = new Map(aircraft.map(a => [a.icao24, a]));
        // A type search can find a contact the worldwide snapshot omits. Keep
        // it on the map after the next poll instead of losing it immediately.
        for (const [icao, p] of pinned) {
          if (!byIcao.has(icao)) {
            aircraft.push(p);
            byIcao.set(icao, p);
          }
        }
        for (const a of aircraft) {
          // Keep type/registration learned from a community type lookup when
          // the worldwide OpenSky row for the same contact has neither field.
          const p = pinned.get(a.icao24);
          if (p) {
            if (!a.type && p.type) a.type = p.type;
            if (!a.registration && p.registration) a.registration = p.registration;
          }
          // The server knows when the position was observed. Dead-reckon from
          // that moment, not from when this browser happened to receive it.
          const age = Number(a.position_age);
          const ageMs = Number.isFinite(age) ? Math.max(0, Math.min(120, age)) * 1000 : 0;
          a._t = now - ageMs;

          // A poll is not a new observation. Appending the same fix every eight
          // seconds created dense duplicate trails and made stationary planes
          // look like they were jumping around.
          const prev = previousByIcao.get(a.icao24);
          const moved = !prev || Math.abs(prev.lat - a.lat) > 1e-7 || Math.abs(prev.lon - a.lon) > 1e-7;
          if (!moved) continue;
          let t = trails.get(a.icao24); if (!t) { t = []; trails.set(a.icao24, t); }
          t.push([a.lat, a.lon, a.geo_altitude != null ? a.geo_altitude : a.baro_altitude, a._t, a.velocity]);
          if (t.length > 60) t.shift();
        }
      }
      if (d.status) status = d.status;
      // Regional free-source refreshes are much fresher than the worldwide
      // sweep. Report the freshest age in view and say where it came from.
      // A regional refresh is only relevant to the map/scope view. In globe
      // mode the worldwide sweep is the source of truth.
      const regional = !worldMode && d.regional && d.regional.source ? d.regional : null;
      const regionalAge = regional && Number.isFinite(Number(regional.age)) ? Number(regional.age) : null;
      const age = regionalAge != null && d.age != null ? Math.min(d.age, regionalAge) : (d.age != null ? d.age : regionalAge);
      const sources = [d.source, regional && regional.source].filter(Boolean);
      lastMeta = {
        cached: d.cached, age, count: aircraft.length,
        source: sources.filter((s, i) => sources.indexOf(s) === i).join(" + "),
        regional, world: !!d.world,
      };
      // The server answers a new area from its last snapshot and refreshes
      // behind the scenes; look again shortly so the full set lands fast.
      if (d.cached && age != null && age > 8 && quickLeft > 0) {
        quickLeft--;
        quickPoll = true;
      }
      // A wide view is fetched as a grid of discs; keep re-polling while it is
      // still streaming so the whole area fills in within seconds.
      if (d.filling) quickPoll = true;
      emit("aircraft");
    } catch (e) {
      // AbortError is expected when the view moved; real failures keep the
      // last good picture rather than blanking the scope.
    } finally {
      if (pollCtrl === ctrl) pollCtrl = null;
    }
  }

  function schedule() {
    clearTimeout(pollTimer);
    if (playing) return;
    // The server holds every plane and refreshes it in the background, so a
    // poll is just re-reading that set. Measure from the start of the request,
    // not its end: the gap between updates then stays at ten seconds or less
    // even when a wide snapshot takes a moment to arrive.
    const elapsed = lastPollStarted ? Date.now() - lastPollStarted : 0;
    let delay = Math.max(1000, MAX_POLL_MS - elapsed - POLL_HEADROOM_MS);
    if (quickPoll) { delay = Math.min(3000, delay); quickPoll = false; }
    nextPollAt = Date.now() + delay;
    pollTimer = setTimeout(() => poll().then(schedule), delay);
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

  /* ---- playback ---------------------------------------------------------- */
  // The recorded frame *is* the aircraft list while rewinding: every view
  // (scope, map, panel, airport) then replays it without special-casing.
  function enterPlayback(list, ts, label) {
    playing = true;
    clearTimeout(pollTimer);
    if (pollCtrl) { pollCtrl.abort(); pollCtrl = null; }
    aircraft = (list || []).map(a => Object.assign({}, a, { _t: Date.now(), playback: true }));
    byIcao = new Map(aircraft.map(a => [a.icao24, a]));
    lastMeta = {
      source: label || "PLAYBACK", playback: true,
      count: aircraft.length, age: 0, cached: true, world: false, at: ts || null,
    };
    emit("aircraft");
  }

  // Playback hands over blended positions several times a second so the map
  // and the scope glide between recorded frames instead of jumping.
  function playbackPositions(list, ts) {
    if (!playing) return;
    aircraft = list;
    byIcao = new Map(aircraft.map(a => [a.icao24, a]));
    if (lastMeta) { lastMeta.count = aircraft.length; lastMeta.at = ts || lastMeta.at; }
    emit("aircraft");
  }

  function exitPlayback() {
    if (!playing) return;
    playing = false;
    aircraft = [];
    byIcao = new Map();
    lastMeta = null;
    quickLeft = 2;
    emit("aircraft");
    if (region || worldMode) poll().then(schedule);
  }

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

  /* ---- routes (origin/destination, with coordinates) ---- */
  function setRoute(icao, rt) {
    if (!icao || !rt) return;
    routes.set(icao, rt);
    emit("route");
  }
  function routeFor(icao) { return routes.get(icao) || null; }

  // The flight tracker gets a live position from its own lookup. Keep that
  // contact in the same store the map and panel read, so following a flight
  // works even before the next worldwide feed poll includes it.
  function trackAircraft(a) {
    if (!a || !a.icao24 || a.lat == null || a.lon == null) return null;
    const icao = String(a.icao24).toLowerCase();
    const fresh = Object.assign({}, a, { icao24: icao, _t: Date.now() });
    pinned.set(icao, fresh);
    const existing = byIcao.get(icao);
    if (existing) Object.assign(existing, fresh);
    else { aircraft.push(fresh); byIcao.set(icao, fresh); }
    let trail = trails.get(icao);
    if (!trail) { trail = []; trails.set(icao, trail); }
    trail.push([fresh.lat, fresh.lon, fresh.geo_altitude != null ? fresh.geo_altitude : fresh.baro_altitude, Date.now(), fresh.velocity]);
    if (trail.length > 60) trail.shift();
    emit("aircraft");
    return existing || fresh;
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
    onUpdate, loadStatus, locate, setRegion, setBbox, setWorldMode, poll, refreshGlobal, loadTfr,
    enterPlayback, exitPlayback, playbackPositions,
    setHome, setRadius, select, clearSelection, setActiveCallsign, isActiveCallsign,
    setRoute, routeFor, trackAircraft,
    distMi, nearCount, emergencies,
    get home() { return home; }, get haveHome() { return haveHome; },
    get radiusMi() { return radiusMi; },
    get aircraft() { return aircraft; }, get byIcao() { return byIcao; },
    get trails() { return trails; }, get status() { return status; },
    get globalCount() { return globalCount; }, get tfrFeatures() { return tfrFeatures; },
    get selected() { return selected; }, get region() { return region; },
    get playing() { return playing; },
    get worldMode() { return worldMode; },
    get meta() { return lastMeta; }, MI_PER_NM,
  };
})();
