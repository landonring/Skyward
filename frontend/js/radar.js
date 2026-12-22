/* radar.js — two views of the same live traffic, switchable:
   SCOPE = PPI radar (canvas) · MAP = MapLibre GL 2D map that draws EVERY
   aircraft in view (scales to thousands).
   Shared: HUD, side panel, blue "ATC is talking to" highlight. */
window.App = window.App || {};

App.radar = (function () {
  let rangeNm = 100, active = false, mode = "scope";
  const NM_PER_DEG = 60;
  let lastEnrichedIcao = null;   // avoid re-fetching enrich/ACARS on every poll tick
  let pendingDeepLinkIcao = null;
  let airportIdent = null;       // airport shown in the panel (map click)
  let airportTimer = null;       // live refresh for the airport board
  let airportSeq = 0;            // guards late fetches after the panel moved on
  let airportGates = [];         // OSM gate positions for the selected field
  let airportCameraTarget = null; // one-shot lens to open after the panel loads
  let satelliteId = null;        // NORAD id of the orbital object in the panel
  let launchId = null;           // id of the space launch in the panel
  let launchTimer = null;        // ticks the open launch sheet's countdown
  const aptPhotoCache = new Map();
  const passCache = new Map();   // satellite NORAD -> {at, home, rows}
  let passSeq = 0;
  let recordsSeq = 0;            // guards late record fetches after the panel moved on

  /* ---- contact classification (airliner / private / military / heli) ----
     Heuristic, not authoritative: OpenSky/ADS-B doesn't label aircraft type,
     so this combines a few signals also used by other ADS-B tracker tools. */
  const MIL_HEX_RANGES = [
    [0xADF7C8, 0xAFFFFF],   // US DoD block
    [0x43C000, 0x43CFFF],   // UK military
  ];
  const MIL_CALLSIGN_PREFIXES = [
    "RCH", "REACH", "NAVY", "ARMY", "CNV", "AF1", "MARINE", "COAST",
  ];
  function isMilitary(a) {
    const hex = parseInt((a.icao24 || ""), 16);
    if (!isNaN(hex) && MIL_HEX_RANGES.some(([lo, hi]) => hex >= lo && hex <= hi)) return true;
    const cs = (a.callsign || "").trim().toUpperCase();
    return MIL_CALLSIGN_PREFIXES.some(p => cs.startsWith(p));
  }
  // ADS-B emitter categories arrive in two shapes: OpenSky uses numbers
  // (7 = rotorcraft), while the community feeds report readsb strings such as
  // "A7". Normalize both so the helicopter filter and icon agree.
  function categoryCode(a) {
    const raw = a && a.category;
    if (typeof raw === "number" && isFinite(raw)) return raw;
    const s = String(raw == null ? "" : raw).trim().toUpperCase();
    const m = /^([ABC])([0-7])$/.exec(s);
    if (m) return m[1] === "A" ? +m[2] : m[1] === "B" ? 10 + +m[2] : 20 + +m[2];
    const n = Number(s);
    return s !== "" && isFinite(n) ? n : null;
  }

  // Category A7 is authoritative. Some sources omit it, so recognize the
  // common ICAO helicopter types as a conservative fallback. Fixed-wing type
  // codes are deliberately not covered by these prefixes.
  const HELI_TYPES = new Set([
    "H1", "H21", "H46", "H47", "H53", "H60", "H64", "H65",
    "UH1", "UH60", "UH72", "AH1", "AH6", "AH64", "CH47", "CH53",
    "OH58", "TH57", "V22", "V280", "KMAX", "NH90", "EC30", "EC35",
    "EC45", "AS50", "AS55", "AS65", "R22", "R44", "R66", "S76",
    "S92", "B407", "B412", "B429", "B430", "A109", "A139",
  ]);
  const HELI_TYPE_RE = /^(?:H(?:1|21|46|47|53|60|64|65|120|125|130|135|140|145|155|160|175|215|225)|(?:UH|AH|CH|OH|TH|SH)\d{1,2}|EC\d{2,3}|AS\d{2,3}|AW\d{2,3}|R(?:22|44|66|88)|S(?:61|62|70|76|92)|B(?:206|212|222|230|407|412|427|429|430|505|525)|A(?:109|119|129|139|169|189)|V(?:22|280)|KMAX|NH90)$/;
  function isHeli(a) {
    if (!a) return false;
    if (categoryCode(a) === 7) return true;
    const type = String(a.type || a.icao_type || "").trim().toUpperCase();
    return HELI_TYPES.has(type) || HELI_TYPE_RE.test(type);
  }

  function classify(a) {
    if (isMilitary(a)) return "military";
    if (isHeli(a)) return "heli";
    const cs = (a.callsign || "").trim().toUpperCase();
    const airlinePattern = /^[A-Z]{3}\d{1,4}[A-Z]?$/.test(cs);
    const cat = categoryCode(a);
    if (airlinePattern || (cat != null && cat >= 3 && cat <= 6)) return "airliner";
    return "private";
  }
  const FILTER_KEY = { airliner: "filterAirliner", private: "filterPrivate", military: "filterMilitary", heli: "filterHeli" };
  function passesFilter(a) {
    if (!App.settings) return true;
    return App.settings.get(FILTER_KEY[classify(a)]) !== false;
  }

  // OpenSky's origin_country is the full English name — map the common ones
  // to a 2-letter code, then build the flag from Unicode regional indicators.
  const COUNTRY_ISO = {
    "United States": "US", "Canada": "CA", "Mexico": "MX", "United Kingdom": "GB",
    "Ireland": "IE", "France": "FR", "Germany": "DE", "Netherlands": "NL",
    "Belgium": "BE", "Switzerland": "CH", "Austria": "AT", "Spain": "ES",
    "Portugal": "PT", "Italy": "IT", "Denmark": "DK", "Norway": "NO",
    "Sweden": "SE", "Finland": "FI", "Iceland": "IS", "Poland": "PL",
    "Czechia": "CZ", "Greece": "GR", "Turkey": "TR", "Russia": "RU",
    "Ukraine": "UA", "United Arab Emirates": "AE", "Qatar": "QA",
    "Saudi Arabia": "SA", "Kuwait": "KW", "Bahrain": "BH", "Oman": "OM",
    "Israel": "IL", "Jordan": "JO", "Egypt": "EG", "South Africa": "ZA",
    "Morocco": "MA", "India": "IN", "Pakistan": "PK", "China": "CN",
    "Hong Kong": "HK", "Japan": "JP", "South Korea": "KR", "Taiwan": "TW",
    "Singapore": "SG", "Malaysia": "MY", "Thailand": "TH", "Indonesia": "ID",
    "Philippines": "PH", "Vietnam": "VN", "Australia": "AU", "New Zealand": "NZ",
    "Brazil": "BR", "Argentina": "AR", "Chile": "CL", "Colombia": "CO",
    "Peru": "PE", "Panama": "PA",
  };
  function flagFor(countryName) {
    const iso = COUNTRY_ISO[countryName];
    if (!iso) return "";
    return String.fromCodePoint(...[...iso].map(c => 0x1F1E6 + c.charCodeAt(0) - 65));
  }

  // scope
  let canvas, ctx, dpr = 1, raf = null;
  let cx = 0, cy = 0, R = 0, scale = 1, blips = [];
  const SWEEP_PERIOD = 4000;

  /* Sweep-gated painting: like a real PPI, a contact's painted position (and
     heading) only changes when the sweep beam passes over its bearing. Between
     passes the blip stays exactly where it was last seen. */
  const paint = new Map();          // icao -> { lat, lon, track }
  let sweepAng = -Math.PI / 2;      // beam angle in canvas space (north = -π/2)
  let sweptFrom = sweepAng;         // beam angle at the previous frame
  const TAU = Math.PI * 2;
  const photoCache = new Map();     // icao -> photo object (misses aren't cached)

  // map (MapLibre GL globe — see mapgl.js)
  let map = null, moveTimer = null;

  function init() {
    canvas = document.getElementById("radarCanvas");
    ctx = canvas.getContext("2d");
    if (App.settings) { mode = App.settings.get("defaultView") || "scope"; rangeNm = App.settings.get("defaultRange") || 100; }
    if (new URLSearchParams(location.search).get("mode") === "map") mode = "map";
    document.querySelectorAll(".radar-controls button[data-range]").forEach(b =>
      b.classList.toggle("active", +b.dataset.range === rangeNm));
    document.getElementById("hudRange").textContent = rangeNm;
    canvas.addEventListener("click", onScopeClick);
    document.querySelectorAll(".radar-controls button[data-range]").forEach(b =>
      b.addEventListener("click", () => setRange(+b.dataset.range, b)));
    document.getElementById("modeScope").addEventListener("click", () => setMode("scope"));
    document.getElementById("modeMap").addEventListener("click", () => setMode("map"));
    // Dragging the map ends tracking from the map side — keep the panel in step.
    document.addEventListener("globe:tracking", () => { if (active) syncTrackBtn(); });
    // Orbital positions refresh every 10s; keep the open satellite sheet live.
    window.addEventListener("skyward:satellites", () => {
      if (active && satelliteId) renderPanel();
    });
    window.addEventListener("resize", () => {
      if (!active) return;
      // A resize reallocates the backing store, wiping it — repaint at once so
      // the scope never shows up blank while a frame is pending.
      if (mode === "scope") { resize(); draw(); }
      else App.mapGl.resize();
    });
    App.data.onUpdate(kind => {
      if (!active) return;
      if (kind === "select") {
        // Choosing a contact takes the panel off the airport board and the
        // orbital sheet. Clearing the aircraft selection alone keeps the
        // satellite sheet up (selectSatellite clears the old contact first).
        if (App.data.selected) {
          satelliteId = null;
          launchId = null;
          stopLaunchTimer();
          airportIdent = null;
          stopAirportRefresh();
          if (App.mapGl) App.mapGl.clearAirportLayout();
        }
        renderPanel();
        return;
      }
      if (kind === "aircraft" && mode === "map") { updateMapHud(); return; }
      if (kind === "home") {
        const h = App.data.home;
        document.getElementById("hudCenter").textContent = fmtLatLon(h.lat, h.lon);
        if (mode === "scope") {
          App.data.setRegion(h.lat, h.lon, rangeNm);
          resize();
        } else if (map) {
          map.flyTo({ center: [h.lon, h.lat], duration: 600 });
        }
      }
    });
    initFilters();
    const panelToggle = document.getElementById("radarPanelToggle");
    panelToggle.addEventListener("click", () => {
      const panel = document.getElementById("radarPanel");
      const collapsed = panel.classList.toggle("collapsed");
      panelToggle.textContent = collapsed ? "‹" : "›";
      if (mode === "scope") { resize(); draw(); }
      else setTimeout(() => App.mapGl.resize(), 220);
    });
  }

  function initFilters() {
    const btn = document.getElementById("filtersBtn"), popup = document.getElementById("filtersPopup");
    const MAP = { fltAirliner: "filterAirliner", fltPrivate: "filterPrivate", fltMilitary: "filterMilitary", fltHeli: "filterHeli" };
    Object.keys(MAP).forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.checked = App.settings.get(MAP[id]) !== false;
      el.addEventListener("change", () => App.settings.set(MAP[id], el.checked));
    });
    btn.addEventListener("click", e => { e.stopPropagation(); popup.classList.toggle("hidden"); });
    document.addEventListener("click", e => {
      if (!popup.classList.contains("hidden") && !e.target.closest("#filtersPopup") && e.target !== btn) {
        popup.classList.add("hidden");
      }
    });
  }

  function setMode(m) {
    if (m === mode && active) return;
    // Leaving the map hides the camera it was following.
    if (m !== "map" && App.mapGl && App.mapGl.isTracking) App.mapGl.setTracking(false);
    mode = m;
    if (active) applyMode();
  }

  function applyMode() {
    document.getElementById("modeScope").classList.toggle("active", mode === "scope");
    document.getElementById("modeMap").classList.toggle("active", mode === "map");
    const mapEl = document.getElementById("globeMap");
    const mapCtl = document.getElementById("mapChrome");
    const rangeCtl = document.getElementById("rangeControls");
    const hudRangeLine = document.getElementById("hudRangeLine");
    if (mode === "scope") {
      mapEl.classList.add("hidden");
      if (mapCtl) mapCtl.classList.add("hidden");
      canvas.classList.remove("hidden");
      if (rangeCtl) rangeCtl.classList.remove("hidden");
      if (hudRangeLine) hudRangeLine.classList.remove("hidden");
      App.data.setRegion(App.data.home.lat, App.data.home.lon, rangeNm);
      resize(); loop();
    } else {
      if (raf) { cancelAnimationFrame(raf); raf = null; }
      canvas.classList.add("hidden");
      mapEl.classList.remove("hidden");
      if (mapCtl) mapCtl.classList.remove("hidden");
      if (rangeCtl) rangeCtl.classList.add("hidden");    // no fixed range on a map
      if (hudRangeLine) hudRangeLine.classList.add("hidden");
      updateMapHud();
      ensureMap().then(() => setTimeout(() => {
        App.mapGl.resize();
        regionFromMap();
      }, 100));
    }
  }

  function setRange(nm, btn) {
    rangeNm = nm;
    document.querySelectorAll(".radar-controls button[data-range]").forEach(b => b.classList.remove("active"));
    if (btn) btn.classList.add("active");
    document.getElementById("hudRange").textContent = nm;
    App.data.setRegion(App.data.home.lat, App.data.home.lon, nm);
  }

  function activate() {
    active = true;
    document.getElementById("hudCenter").textContent =
      App.data.haveHome ? fmtLatLon(App.data.home.lat, App.data.home.lon) : "US CENTER";
    applyMode();
    renderPanel();
    if (airportIdent) scheduleAirportRefresh(airportIdent);
  }
  function deactivate() {
    active = false;
    stopAirportRefresh();
    stopLaunchTimer();
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    // The rewind belongs to this screen; other views must get live traffic.
    if (App.playback && App.playback.isActive()) App.playback.close();
    // Stop video when leaving the screen; keep the selection for when it returns.
    if (App.cameras) App.cameras.close();
  }

  function customPlaneColor() {
    const value = App.settings && App.settings.get("planeColor");
    return /^#[0-9a-f]{6}$/i.test(value || "") ? value : "";
  }
  function altColor(alt) {
    const custom = customPlaneColor();
    if (custom) return custom;
    if (alt == null) return "#8fb3c9";
    if (alt < 3000) return "#6bffb0";
    if (alt < 9000) return "#ffd166";
    return "#7fd8ff";
  }
  function reckon(a) {
    let dt = (Date.now() - (a._t || Date.now())) / 1000; dt = Math.min(dt, 120);
    let lat = a.lat, lon = a.lon;
    if (!a.on_ground && a.velocity && a.true_track != null) {
      const tr = a.true_track * Math.PI / 180;
      lat += (a.velocity * dt * Math.cos(tr)) / 1852 / NM_PER_DEG;
      lon += (a.velocity * dt * Math.sin(tr)) / 1852 / NM_PER_DEG / (Math.cos(lat * Math.PI / 180) || 1);
    }
    return [lat, lon];
  }


  function drawPlaneIcon(c, x, y, hdg, col, big) {
    const s = (big ? 7 : 5) * dpr, a = hdg * Math.PI / 180;
    c.save(); c.translate(x, y); c.rotate(a);
    c.beginPath();
    c.moveTo(0, -s);
    c.lineTo(s * 0.22, -s * 0.32); c.lineTo(s * 1.1, s * 0.18); c.lineTo(s * 1.1, s * 0.42);
    c.lineTo(s * 0.24, s * 0.16); c.lineTo(s * 0.34, s * 0.86); c.lineTo(s * 0.62, s * 1.02); c.lineTo(s * 0.62, s * 1.2);
    c.lineTo(0, s * 0.98);
    c.lineTo(-s * 0.62, s * 1.2); c.lineTo(-s * 0.62, s * 1.02); c.lineTo(-s * 0.34, s * 0.86); c.lineTo(-s * 0.24, s * 0.16);
    c.lineTo(-s * 1.1, s * 0.42); c.lineTo(-s * 1.1, s * 0.18); c.lineTo(-s * 0.22, -s * 0.32);
    c.closePath();
    c.fillStyle = col; c.fill();
    c.strokeStyle = "rgba(0,0,0,.6)"; c.lineWidth = 0.7 * dpr; c.stroke();
    c.restore();
  }
  function drawHeliIcon(c, x, y, hdg, col, big) {
    const s = (big ? 7 : 5) * dpr, a = hdg * Math.PI / 180;
    c.save(); c.translate(x, y); c.rotate(a);
    c.strokeStyle = col; c.lineWidth = 1 * dpr; c.lineCap = "round";
    // tail boom + tail rotor
    c.beginPath(); c.moveTo(0, s * 0.15); c.lineTo(0, s * 1.05); c.stroke();
    c.beginPath(); c.moveTo(-s * 0.22, s * 1.05); c.lineTo(s * 0.22, s * 1.05); c.stroke();
    // main rotor mast + blades
    c.beginPath(); c.moveTo(0, -s * 0.2); c.lineTo(0, -s * 0.62); c.stroke();
    c.beginPath(); c.moveTo(-s * 1.05, -s * 0.62); c.lineTo(s * 1.05, -s * 0.62); c.stroke();
    // fuselage
    c.beginPath(); c.ellipse(0, s * 0.05, s * 0.5, s * 0.34, 0, 0, 7);
    c.fillStyle = col; c.fill();
    c.strokeStyle = "rgba(0,0,0,.6)"; c.lineWidth = 0.7 * dpr; c.stroke();
    c.restore();
  }
  function drawTri(c, x, y, hdg, col, big, a) {
    if (isHeli(a)) drawHeliIcon(c, x, y, hdg, col, big);
    else drawPlaneIcon(c, x, y, hdg, col, big);
  }

  /* ============================ MAP MODE (MapLibre 2D map) ============================ */
  // The map is the flat MapLibre map from mapgl.js: key-less vector styles,
  // contacts drawn as GL layers, and the selected contact's recorded path
  // drawn across it. Basemap chips, zoom and home drive the map directly.
  let mapPromise = null, mapChromeWired = false;

  function ensureMap() {
    if (mapPromise) return mapPromise;
    mapPromise = App.mapGl.mount("globeMap", { onMove: regionFromMap })
      .then(m => {
        map = m;
        if (!mapChromeWired) { mapChromeWired = true; wireMapChrome(); }
        App.mapGl.loadAirspace();
        setTimeout(() => { App.mapGl.resize(); regionFromMap(); }, 140);
        return m;
      })
      .catch(err => {
        console.warn("[map] map unavailable:", err && err.message);
        return null;
      });
    return mapPromise;
  }

  function updateMapHud() {
    const c = document.getElementById("hudContacts");
    if (c) c.textContent = App.data.aircraft.length;
    const s = document.getElementById("hudSource");
    if (!s) return;
    let src = (App.data.meta && App.data.meta.source) || "—";
    // Zoomed out but the worldwide feed is unavailable: say so instead of
    // pretending the few visible contacts are all there is.
    if (App.data.worldMode && App.data.meta && App.data.meta.world === false) src += " · regional";
    s.textContent = src;
  }

  function wireMapChrome() {
    document.querySelectorAll("#mapBasemaps .bm-chip[data-bm]").forEach(b => {
      b.classList.toggle("active", b.dataset.bm === App.mapGl.basemap);
      b.addEventListener("click", () => {
        document.querySelectorAll("#mapBasemaps .bm-chip[data-bm]")
          .forEach(x => x.classList.toggle("active", x === b));
        if (App.settings) App.settings.set("basemap", b.dataset.bm);
        App.mapGl.setBasemap(b.dataset.bm);
      });
    });

    const zin = document.getElementById("mapZoomIn");
    if (zin) zin.addEventListener("click", () => App.mapGl.zoomBy(1));
    const zout = document.getElementById("mapZoomOut");
    if (zout) zout.addEventListener("click", () => App.mapGl.zoomBy(-1));
    const hbtn = document.getElementById("mapHome");
    if (hbtn) hbtn.addEventListener("click", () => {
      const h = App.data.home;
      App.mapGl.flyTo(h.lat, h.lon, 7);
    });

    const wx = document.getElementById("mapWeatherToggle");
    if (wx) {
      const sync = () => {
        const on = !!(App.settings && App.settings.get("showWeather") === true);
        wx.classList.toggle("active", on);
        wx.setAttribute("aria-pressed", on ? "true" : "false");
        const label = (App.weather && App.weather.radarLabel) ? App.weather.radarLabel() : "Weather radar";
        wx.title = label;
      };
      sync();
      wx.addEventListener("click", () => {
        const on = !!(App.settings && App.settings.get("showWeather") === true);
        App.settings.set("showWeather", !on);
        sync();
      });
      if (App.settings && App.settings.onChange) App.settings.onChange(k => {
        if (k === "showWeather") sync();
      });
      window.addEventListener("skyward:weather", sync);
    }

    const space = document.getElementById("mapSpaceToggle");
    if (space) {
      const sync = () => {
        const on = !App.settings || App.settings.get("showSpace") !== false;
        space.classList.toggle("active", on);
        space.setAttribute("aria-pressed", on ? "true" : "false");
      };
      sync();
      space.addEventListener("click", () => {
        const on = App.settings.get("showSpace") !== false;
        App.settings.set("showSpace", !on);
        sync();
      });
      if (App.settings && App.settings.onChange) App.settings.onChange(k => {
        if (k === "showSpace") sync();
      });
    }
  }

  // The map fetches exactly what it shows, so panning keeps every visible
  // plane populated — same contract the canvas overlay had.
  function regionFromMap() {
    if (!map) return;
    const c = map.getCenter();
    const hud = document.getElementById("hudCenter");
    if (hud) hud.textContent = fmtLatLon(c.lat, c.lng);
    const b = App.mapGl.getBounds();
    if (!b) return;
    // A hidden or unlaid-out map reports a collapsed rectangle — skip it.
    if (Math.abs(b.lamax - b.lamin) < 0.05 && Math.abs(b.lomax - b.lomin) < 0.05) return;
    // Zoomed out to a continent or wider: ask for the whole planet instead of
    // a rectangle — that is what makes traffic visible everywhere, not just
    // around the home field.
    if (map.getZoom() < 4) {
      App.data.setWorldMode(true);
      return;
    }
    App.data.setWorldMode(false);
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => App.data.setBbox(b), 150);
  }

  function showAirspacePanel(p) {
    airportIdent = null;
    stopAirportRefresh();
    if (App.mapGl) App.mapGl.clearAirportLayout();
    const empty = document.getElementById("radarPanelEmpty");
    const body = document.getElementById("radarPanelBody");
    empty.classList.add("hidden"); body.classList.remove("hidden");
    const rows = [];
    if (p.location) rows.push(["LOCATION", p.location]);
    if (p.lower || p.upper) rows.push(["ALTITUDE", `${p.lower || "SFC"} – ${p.upper || "UNL"}`]);
    if (p.controlling_agency) rows.push(["CONTROLLING", p.controlling_agency]);
    if (p.times_of_use) rows.push(["TIMES", p.times_of_use]);
    if (p.state) rows.push(["STATE", p.state]);
    const tfr = p.category === "tfr";
    const cell = (label, value) =>
      `<div class="sp-cell"><div class="c-label">${label}</div><div class="c-value">${escapeHtml(value)}</div></div>`;
    body.innerHTML = `
      <div class="sp-head ${tfr ? "em" : ""}">
        <div class="sp-kicker">${tfr ? "⚠ RESTRICTION" : "◈ SPECIAL-USE AIRSPACE"}</div>
        <div class="sp-title-row">
          <div class="sp-cs" style="font-size:19px">${escapeHtml(p.name || p.type_label || "Airspace")}</div>
        </div>
        <div class="sp-airline">${escapeHtml(p.type_label || (tfr ? "TEMPORARY FLIGHT RESTRICTION" : "AIRSPACE"))}</div>
      </div>
      ${rows.length ? `<div class="sp-info">${rows.map(r => cell(escapeHtml(r[0]), r[1])).join("")}</div>` : ""}
      <div class="sp-why"><b>WHY IT EXISTS</b><br>${escapeHtml(p.why || "—")}
      ${p.url ? `<br><br><a href="${App.safeHref(p.url)}" target="_blank" rel="noopener">Official FAA details ↗</a>` : ""}</div>`;
  }

  /* ============================ SCOPE MODE ============================ */
  function resize() {
    const stage = canvas.parentElement;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(stage.clientWidth * dpr));
    const h = Math.max(1, Math.round(stage.clientHeight * dpr));
    // Only reallocate when the size really changed: assigning width/height
    // clears the canvas, which would blank the scope for a frame.
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    canvas.style.width = stage.clientWidth + "px";
    canvas.style.height = stage.clientHeight + "px";
    cx = canvas.width / 2; cy = canvas.height / 2;
    // A hidden stage reports a tiny size; keep the radius positive so the
    // gradient below always has something sane to draw into.
    R = Math.max(1, Math.min(cx, cy) - 42 * dpr); scale = R / rangeNm;
  }
  function loop() {
    if (!active || mode !== "scope") { raf = null; return; }
    scale = R / rangeNm;
    try { draw(); } catch (e) { console.error(e); }   // one bad frame must not stop the scope
    raf = requestAnimationFrame(loop);
  }
  function project(lat, lon) {
    const c = App.data.home;
    const dxNm = (lon - c.lon) * NM_PER_DEG * Math.cos(c.lat * Math.PI / 180);
    const dyNm = (lat - c.lat) * NM_PER_DEG;
    return [cx + dxNm * scale, cy - dyNm * scale];
  }
  function draw() {
    const w = canvas.width, h = canvas.height;
    // Hidden or collapsed stage: nothing to paint, and a zero/negative radius
    // would throw from createRadialGradient on every single frame.
    if (w < 4 || h < 4 || R <= 1) return;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    g.addColorStop(0, "#08192b"); g.addColorStop(1, "#03080f");
    ctx.fillStyle = "#03070d"; ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.closePath();
    ctx.fillStyle = g; ctx.fill(); ctx.clip();
    drawRings(); drawSweep(); drawContacts();
    ctx.restore(); drawScopeEdge();
  }
  function drawRings() {
    ctx.lineWidth = 1 * dpr; ctx.font = `${10 * dpr}px monospace`;
    for (let i = 1; i <= 4; i++) {
      const rr = (R * i) / 4;
      ctx.beginPath(); ctx.arc(cx, cy, rr, 0, 7);
      ctx.strokeStyle = i === 4 ? "rgba(150,190,220,.35)" : "rgba(150,190,220,.16)";
      ctx.setLineDash(i % 2 ? [] : [5 * dpr, 6 * dpr]); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "rgba(150,190,220,.4)";
      ctx.fillText(Math.round((rangeNm * i) / 4) + "", cx + 4 * dpr, cy - rr + 12 * dpr);
    }
    ctx.strokeStyle = "rgba(150,190,220,.12)";
    ctx.beginPath();
    ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
    ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    for (let d = 0; d < 360; d += 30) {
      const a = (d - 90) * Math.PI / 180, r1 = R - 8 * dpr, r2 = R;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      ctx.strokeStyle = "rgba(150,190,220,.3)"; ctx.stroke();
    }
    ctx.fillStyle = "rgba(150,190,220,.5)";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = `${11 * dpr}px monospace`;
    for (const [lbl, d] of [["N", 0], ["E", 90], ["S", 180], ["W", 270]]) {
      const a = (d - 90) * Math.PI / 180;
      ctx.fillText(lbl, cx + Math.cos(a) * (R - 20 * dpr), cy + Math.sin(a) * (R - 20 * dpr));
    }
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "rgba(180,255,200,.8)";
    ctx.beginPath(); ctx.arc(cx, cy, 3 * dpr, 0, 7); ctx.fill();
  }
  function drawSweep() {
    const phase = (Date.now() % SWEEP_PERIOD) / SWEEP_PERIOD;
    const ang = phase * Math.PI * 2 - Math.PI / 2, trail = 0.5;
    sweptFrom = sweepAng;
    sweepAng = ang;
    for (let i = 0; i < 24; i++) {
      const a0 = ang - (i / 24) * trail, a1 = ang - ((i + 1) / 24) * trail;
      ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, a0, a1, true); ctx.closePath();
      ctx.fillStyle = `rgba(150,255,170,${0.14 * (1 - i / 24)})`; ctx.fill();
    }
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
    ctx.strokeStyle = "rgba(190,255,180,.7)"; ctx.lineWidth = 1.5 * dpr; ctx.stroke();
  }
  const rad = a => ((a % TAU) + TAU) % TAU;
  // Did the beam sweep past this bearing since the previous frame? (Exact
  // crossing test, so it doesn't depend on frame rate.)
  function sweepCrossed(bearing) {
    const a = rad(sweptFrom), b = rad(sweepAng), p = rad(bearing);
    return a <= b ? (p >= a && p <= b) : (p >= a || p <= b);
  }
  // Where this contact should be painted right now: its last swept position,
  // refreshed only while the beam is on its bearing.
  function paintedPosition(a) {
    const [lat, lon] = reckon(a);
    const [px, py] = project(lat, lon);
    const bearing = Math.atan2(px - cx, -(py - cy));
    let cur = paint.get(a.icao24);
    if (!cur) {
      cur = { lat, lon, track: a.true_track };
      paint.set(a.icao24, cur);       // first sighting: paint immediately
      return cur;
    }
    if (sweepCrossed(bearing)) {
      cur.lat = lat; cur.lon = lon; cur.track = a.true_track;
    }
    return cur;
  }

  function drawContacts() {
    const list = App.data.aircraft, sel = App.data.selected;
    blips = []; ctx.font = `${9.5 * dpr}px monospace`;
    const tags = [];
    for (const a of list) {
      if (!passesFilter(a)) continue;
      const p = paintedPosition(a);
      const [x, y] = project(p.lat, p.lon);
      if (Math.hypot(x - cx, y - cy) > R) continue;
      const isSel = a.icao24 === sel;
      const hdg = p.track || 0;
      const talking = App.data.isActiveCallsign(a.callsign);
      const col = a.emergency ? "#ff4b57" : talking ? "#2f9bff"
        : altColor(a.geo_altitude != null ? a.geo_altitude : a.baro_altitude);
      blips.push({ icao: a.icao24, x, y });
      if (talking) {
        const pr = (8 + 3 * Math.sin(Date.now() / 200)) * dpr;
        ctx.beginPath(); ctx.arc(x, y, pr, 0, 7);
        ctx.strokeStyle = "rgba(47,155,255,.9)"; ctx.lineWidth = 1.5 * dpr; ctx.stroke();
      }
      if (a.velocity && p.track != null && !a.on_ground) {
        const aheadNm = (a.velocity * 60) / 1852, tr = p.track * Math.PI / 180;
        const lx = x + Math.sin(tr) * aheadNm * scale, ly = y - Math.cos(tr) * aheadNm * scale;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(lx, ly);
        ctx.strokeStyle = col; ctx.globalAlpha = 0.5; ctx.lineWidth = 1 * dpr; ctx.stroke(); ctx.globalAlpha = 1;
      }
      if (talking && !App.blinkOn()) ctx.globalAlpha = 0.3;
      drawTri(ctx, x, y, hdg, col, isSel, a);
      ctx.globalAlpha = 1;
      const alt = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
      const fl = alt != null ? "FL" + String(Math.round(alt * 3.28084 / 100)).padStart(3, "0") : "----";
      const spd = a.velocity != null ? Math.round(a.velocity * 1.94384) : "---";
      const cs = (a.callsign || a.icao24).trim();
      tags.push({
        x, y, cs, fl, spd, spdNum: a.velocity != null ? a.velocity : -1,
        isSel, talking, emergency: !!a.emergency,
        priority: isSel ? 0 : a.emergency ? 1 : talking ? 2 : a.on_ground ? 4 : 3,
      });
    }
    // Declutter: place data tags in priority order and skip any tag that would
    // overlap one already placed. Blips and velocity leaders always stay.
    tags.sort((a, b) => a.priority - b.priority || b.spdNum - a.spdNum);
    const placed = [];
    for (const t of tags) {
      const tagW = Math.max(t.cs.length, 9) * 6.2 * dpr + 8 * dpr;
      const rect = {
        x1: t.x + 8 * dpr, x2: t.x + 10 * dpr + tagW,
        y1: t.y - 17 * dpr, y2: t.y + 11 * dpr,
      };
      if (!t.isSel && placed.some(o => !(rect.x2 < o.x1 || rect.x1 > o.x2 || rect.y2 < o.y1 || rect.y1 > o.y2))) continue;
      placed.push(rect);
      ctx.textAlign = "left";
      if (t.isSel) {
        ctx.fillStyle = "rgba(255,216,77,.12)";
        ctx.fillRect(t.x + 7 * dpr, t.y - 16 * dpr, Math.max(t.cs.length, 9) * 6.2 * dpr + 6 * dpr, 26 * dpr);
      }
      ctx.globalAlpha = t.talking && !App.blinkOn() ? 0.4 : 1;
      ctx.fillStyle = t.emergency ? "#ff6b73" : t.talking ? "#7cc4ff" : (t.isSel ? "#ffe08a" : "#cfe6d8");
      ctx.fillText(t.cs, t.x + 10 * dpr, t.y - 5 * dpr);
      ctx.fillStyle = t.emergency ? "#ff6b73" : t.talking ? "#7cc4ff" : (t.isSel ? "#ffe08a" : "rgba(180,214,196,.7)");
      ctx.fillText(`${t.fl} ${t.spd}`, t.x + 10 * dpr, t.y + 6 * dpr);
      ctx.globalAlpha = 1;
    }
    // Drop paint state for contacts that have left the region.
    if (paint.size > blips.length + 100) {
      const keep = new Set(list.map(a => a.icao24));
      for (const k of paint.keys()) if (!keep.has(k)) paint.delete(k);
    }

    document.getElementById("hudContacts").textContent = blips.length;
    document.getElementById("hudSource").textContent = (App.data.meta && App.data.meta.source) || "—";
  }
  function drawScopeEdge() {
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7);
    ctx.strokeStyle = "rgba(150,190,220,.5)"; ctx.lineWidth = 1.5 * dpr; ctx.stroke();
  }
  function onScopeClick(e) {
    const rect = canvas.getBoundingClientRect();
    const px = (e.clientX - rect.left) * dpr, py = (e.clientY - rect.top) * dpr;
    let best = null, bestD = 18 * dpr;
    for (const b of blips) {
      const d = Math.hypot(b.x - px, b.y - py);
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best) App.data.select(best.icao); else App.data.clearSelection();
  }

  /* ============================ SHARED PANEL ============================ */
  function trendFor(icao) {
    const t = App.data.trails.get(icao) || [];
    if (t.length < 2) return null;
    return App.data.distMi(t[t.length - 1][0], t[t.length - 1][1]) - App.data.distMi(t[0][0], t[0][1]);
  }
  function trackedFor(icao) {
    const t = App.data.trails.get(icao) || [];
    if (t.length < 2) return "—";
    const s = Math.max(0, Math.round((t[t.length - 1][3] - t[0][3]) / 1000));
    return s >= 60 ? Math.floor(s / 60) + "m " + (s % 60) + "s" : s + "s";
  }
  function compass(brg) {
    return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(brg / 45) % 8];
  }

  // The tracking control lives with the aircraft, in its information panel.
  function syncTrackBtn() {
    const b = document.getElementById("spTrack");
    if (!b) return;
    const on = !!(App.mapGl && App.mapGl.isTracking);
    b.classList.toggle("active", on);
    b.textContent = on ? "◼ STOP TRACKING" : "◎ TRACK THIS FLIGHT";
  }

  async function renderPanel() {
    if (airportIdent) { renderAirportPanel(); return; }
    const orbital = satelliteId
      ? (App.space ? App.space.satellites.find(s => String(s.id) === String(satelliteId)) : null)
      : null;
    if (orbital) { renderSatellitePanel(orbital); return; }
    const launch = launchId
      ? ((App.launches && App.launches.launches) || []).find(l => String(l.id) === launchId)
      : null;
    if (launch) { renderLaunchPanel(launch); return; }
    if (launchId) { launchId = null; stopLaunchTimer(); }
    const empty = document.getElementById("radarPanelEmpty");
    const body = document.getElementById("radarPanelBody");
    const icao = App.data.selected;
    const a = icao ? App.data.byIcao.get(icao) : null;
    if (!a) { empty.classList.remove("hidden"); body.classList.add("hidden"); return; }
    empty.classList.add("hidden"); body.classList.remove("hidden");
    const alt = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
    const dist = App.data.distMi(a.lat, a.lon);
    const brg = bearing(App.data.home.lat, App.data.home.lon, a.lat, a.lon);
    const vsFpm = a.vertical_rate != null ? a.vertical_rate * 196.85 : null;
    const climbLabel = vsFpm == null ? "VERTICAL SPEED" : vsFpm > 60 ? "CLIMBING" : vsFpm < -60 ? "DESCENDING" : "LEVEL";
    const trend = trendFor(icao);
    body.innerHTML = `
      <div class="sp-head ${a.emergency ? "em" : ""}">
        <div class="sp-kicker">${a.emergency ? "⚠ EMERGENCY · " : ""}MODE-S ${escapeHtml((a.icao24 || "").toUpperCase())}</div>
        <div class="sp-title-row">
          <div class="sp-cs">${escapeHtml((a.callsign || a.icao24 || "").trim())}</div>
          <span class="sp-tag">${a.emergency ? escapeHtml(a.emergency.toUpperCase()) : escapeHtml(classify(a).toUpperCase())}</span>
        </div>
        <div class="sp-airline" id="spAirline">${escapeHtml(a.origin_country || "—")}</div>
      </div>
      <div class="sp-hero" id="spHero">
        <svg class="sp-silhouette" viewBox="0 0 24 24" style="transform:rotate(${Math.round(a.true_track || 0)}deg)"><path fill="currentColor" d="M22 16.21v-1.9L13.5 9.5V4c0-.83-.67-1.5-1.5-1.5S10.5 3.17 10.5 4v5.5L2 14.31v1.9l8.5-2.66V19.5l-2 1.5v1.5l3.5-1 3.5 1V21l-2-1.5v-5.95z"/></svg>
        <img class="sp-photo hidden" id="spPhoto" alt="" referrerpolicy="no-referrer" />
        <a class="sp-photo-credit hidden" id="spPhotoCredit" target="_blank" rel="noopener"></a>
        <span class="sp-hero-label" id="spHeroLabel">HDG ${a.true_track != null ? Math.round(a.true_track) + "°" : "—"}${a.on_ground ? " · GND" : ""}</span>
      </div>
      <div class="sp-info">
        <div class="sp-cell"><div class="c-label">REGISTRATION</div><div class="c-value muted" id="spReg">—</div></div>
        <div class="sp-cell"><div class="c-label">AIRCRAFT TYPE</div><div class="c-value muted" id="spType">—</div></div>
        <div class="sp-cell"><div class="c-label">ROUTE</div><div class="c-value muted" id="spRoute">—</div></div>
        <div class="sp-cell"><div class="c-label">FLIGHT DIRECTION</div><div class="c-value">${compass(brg)} ${Math.round(brg)}°</div></div>
      </div>
      <button id="spTrack" class="sp-track${App.mapGl && App.mapGl.isTracking ? " active" : ""}" type="button">
        ${App.mapGl && App.mapGl.isTracking ? "◼ STOP TRACKING" : "◎ TRACK THIS FLIGHT"}
      </button>
      <div class="sp-tiles">
        <div class="tile"><div class="t-head"><span class="t-glyph">▲</span>ALTITUDE</div><div class="t-value">${alt != null ? Math.round(alt * 3.28084).toLocaleString() : "—"}<small>ft</small></div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">◔</span>GROUND SPEED</div><div class="t-value">${a.velocity != null ? Math.round(a.velocity * 1.94384) : "—"}<small>kt</small></div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">◎</span>DISTANCE</div><div class="t-value">${dist.toFixed(1)}<small>mi</small></div></div>
        <div class="tile${a.emergency ? " warn" : ""}"><div class="t-head"><span class="t-glyph">${vsFpm != null && vsFpm > 60 ? "▲" : vsFpm != null && vsFpm < -60 ? "▼" : "▬"}</span>${climbLabel}</div><div class="t-value">${vsFpm != null ? (vsFpm > 0 ? "+" : "") + Math.round(vsFpm).toLocaleString() : "—"}<small>fpm</small></div></div>
      </div>
      <div class="sp-meta">
        <div class="meta-cell"><div class="m-label">SQUAWK</div><div class="m-value">${escapeHtml(a.squawk || "—")}</div></div>
        <div class="meta-cell"><div class="m-label">ICAO24</div><div class="m-value">${escapeHtml((a.icao24 || "").toUpperCase())}</div></div>
        <div class="meta-cell"><div class="m-label">LAST UPDATE</div><div class="m-value">${App.data.meta && App.data.meta.age != null ? Math.round(App.data.meta.age) + "s ago" : "—"}</div></div>
        <div class="meta-cell"><div class="m-label">TRACKED FOR</div><div class="m-value">${trackedFor(icao)}</div></div>
        <div class="meta-cell"><div class="m-label">DISTANCE TREND</div><div class="m-value">${trend == null ? "—" : (trend <= 0 ? "▼ closing " : "▲ opening ") + Math.abs(trend).toFixed(1) + " mi"}</div></div>
      </div>
      <div class="sp-section-title">TRACK HISTORY<span class="sp-divider"></span></div>
      <div id="spHist" class="sp-hist"></div>
      <div class="sp-section-title">ACARS<span class="sp-divider"></span></div>
      <div id="spAcars" class="sp-acars"><div class="dim">loading…</div></div>
      <div class="sp-section-title">AIRFRAME &amp; HISTORY<span class="sp-divider"></span></div>
      <div id="spRecords" class="sp-records"><div class="dim">loading public records…</div></div>`;
    renderHistory(icao);

    const trackBtn = document.getElementById("spTrack");
    if (trackBtn) trackBtn.addEventListener("click", () => {
      const want = !(App.mapGl && App.mapGl.isTracking);
      // Tracking is a map behaviour, so switch there first if needed.
      const onMap = mode === "map";
      if (want && !onMap) setMode("map");
      setTimeout(() => {
        App.mapGl.setTracking(want);
        syncTrackBtn();
      }, want && !onMap ? 420 : 0);
    });

    try {
      const info = await fetch(`/api/aircraft/${a.icao24}?callsign=${encodeURIComponent(a.callsign || "")}`).then(r => r.json());
      if (App.data.selected !== icao) return;   // selection changed while fetching
      const ac = info.aircraft || {}, rt = info.route || {};
      // Keep the route (with the departure airport's coordinates) so the map
      // can start this flight's trail at the airport it took off from.
      if (rt.origin || rt.destination) App.data.setRoute(icao, rt);
      const set = (id, text, muted) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = text || "—";
        el.classList.toggle("muted", muted == null ? !text : muted);
      };
      // A round trip is filed as "KATL-KHSV-KATL" — showing "KATL → KATL"
      // would read as a broken route, so print the whole rotation instead.
      const route = (rt.origin && rt.origin === rt.destination)
        ? (rt.route || `${rt.origin} (round trip)`)
        : (rt.origin || rt.destination
          ? `${rt.origin || "?"} → ${rt.destination || "?"}`
          : (rt.route || ""));
      set("spReg", ac.registration);
      set("spType", ac.type);
      set("spRoute", route);
      if (ac.operator) set("spAirline", ac.operator);
      const hero = document.getElementById("spHeroLabel");
      if (hero) hero.textContent = [ac.registration, ac.type].filter(Boolean).join(" · ") || hero.textContent;
      loadPhoto(icao, ac.type, ac.registration, ac.manufacturer);
      renderRecords(icao, a, ac);
    } catch (e) {
      if (App.data.selected !== icao) return;   // selection changed while fetching
      loadPhoto(icao); renderRecords(icao, a, null); /* still try the airframe photo */
    }
    renderAcars(icao);
  }

  // Public airframe records are fetched server-side and shown inline: FAA
  // registration, NTSB accident history, FAA and EASA airworthiness
  // directives. Damage reports, repair work and maintenance logs are private
  // records and stay out of the panel.
  const REC_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function recDate(value) {
    const s = String(value == null ? "" : value).trim();
    if (!s) return "";
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (m) return `${+m[3]} ${REC_MONTHS[+m[2] - 1]} ${m[1]}`;
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);   // FAA dates are MM/DD/YYYY
    if (m) return `${+m[2]} ${REC_MONTHS[+m[1] - 1]} ${m[3]}`;
    return s;
  }
  function recSafeUrl(url) {
    try {
      const u = new URL(String(url || ""), location.href);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
    } catch (e) { return ""; }
  }
  function recBlock(title, source, href, body) {
    const safe = recSafeUrl(href);
    const src = safe
      ? `<a class="rec-src" href="${escapeHtml(safe)}" target="_blank" rel="noopener">${escapeHtml(source)} ↗</a>`
      : `<span class="rec-src">${escapeHtml(source)}</span>`;
    return `<div class="rec-block"><div class="rec-block-head"><b>${escapeHtml(title)}</b>${src}</div>${body}</div>`;
  }
  function recRegistryBlock(r) {
    if (!r || r.applicable === false) return "";
    const href = "https://registry.faa.gov/aircraftinquiry/";
    if (!r.available) {
      return recBlock("FAA REGISTRY", "FAA", href,
        `<div class="rec-empty">${escapeHtml(r.error || "No FAA registry record found for this registration.")}</div>`);
    }
    const loc = [r.owner_city, r.owner_state, r.owner_country].filter(Boolean).join(", ");
    const pairs = [
      ["SERIAL NUMBER", r.serial],
      ["YEAR BUILT", r.year],
      ["STATUS", r.status],
      ["REGISTERED AS", r.owner_type],
      ["CERTIFICATE ISSUED", recDate(r.cert_issue)],
      ["EXPIRES", recDate(r.cert_expire)],
      ["CATEGORY", [r.category, r.classification].filter(Boolean).join(" · ")],
      ["AIRCRAFT TYPE", r.type_aircraft],
      ["ENGINE", [r.engine_make, r.engine_model].filter(Boolean).join(" ")],
      ["AIRWORTHINESS DATE", recDate(r.airworthiness_date)],
    ].filter(([, v]) => v != null && v !== "");
    const owner = r.owner
      ? `<div class="rec-owner"><b>${escapeHtml(r.owner)}</b>${loc ? `<span>${escapeHtml(loc)}</span>` : ""}</div>`
      : "";
    return recBlock("FAA REGISTRY", "FAA", href,
      owner + `<div class="rec-kv">${pairs.map(([k, v]) => `<div><span>${escapeHtml(k)}</span><b>${escapeHtml(String(v))}</b></div>`).join("")}</div>`);
  }
  function recAdsBlock(title, source, href, block, emptyText, countText) {
    if (!block || block.applicable === false) return "";
    let body;
    if (!block.available) {
      body = `<div class="rec-empty">${escapeHtml(block.error || "Lookup is unavailable right now.")}</div>`;
    } else if (!block.items || !block.items.length) {
      body = `<div class="rec-empty">${escapeHtml(emptyText)}</div>`;
    } else {
      const total = block.total || block.items.length;
      const sub = block.note || (countText ? countText(total, block) : "");
      body = sub ? `<div class="rec-sub">${escapeHtml(sub)}</div>` : "";
      body += block.items.map(item => {
        const url = recSafeUrl(item.url);
        const label = item.ad_number ? `AD ${item.ad_number}` : "";
        const id = !label ? "" : (url
          ? `<a class="rec-num" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`
          : `<span class="rec-num">${escapeHtml(label)}</span>`);
        const meta = [
          recDate(item.date),
          item.effective ? "effective " + recDate(item.effective) : "",
          item.match ? item.match + " matched" : "",
        ].filter(Boolean).join(" · ");
        const sub = item.subject && item.summary ? item.subject : "";
        const text = item.summary || item.title || item.subject || "";
        return `<div class="rec-item">
          <div class="rec-item-top">${id}<span class="rec-meta">${escapeHtml(meta)}</span></div>
          ${sub ? `<div class="rec-title">${escapeHtml(sub)}</div>` : ""}
          ${text ? `<div class="rec-text">${escapeHtml(text)}</div>` : ""}
        </div>`;
      }).join("");
      if (countText && !block.partial && total > block.items.length) body += `<div class="rec-more">Showing the newest ${block.items.length} of ${total}.</div>`;
    }
    return recBlock(title, source, href, body);
  }
  function recNtsbBlock(n) {
    if (!n || n.applicable === false) return "";
    let body;
    if (!n.available) {
      body = `<div class="rec-empty">${escapeHtml(n.error || "NTSB lookup is unavailable right now.")}</div>`;
    } else if (!n.cases || !n.cases.length) {
      body = `<div class="rec-empty">No NTSB accident or incident reports found for this registration.</div>`;
    } else {
      body = n.cases.map(c => {
        const label = c.ntsb_no || "NTSB case";
        const url = c.ntsb_no ? recSafeUrl("https://data.ntsb.gov/Docket/?NTSBNumber=" + encodeURIComponent(c.ntsb_no)) : "";
        const id = url
          ? `<a class="rec-num" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`
          : `<span class="rec-num">${escapeHtml(label)}</span>`;
        const meta = [
          recDate(c.date),
          c.event_type,
          c.highest_injury ? "highest injury: " + c.highest_injury : "",
          c.report_type,
        ].filter(Boolean).join(" · ");
        const place = [c.city, c.state].filter(Boolean).join(", ");
        const where = [place, [c.make, c.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
        const status = c.status && c.status.toLowerCase() !== "completed" ? c.status : "";
        const line = [where, status].filter(Boolean).join(" · ");
        return `<div class="rec-item">
          <div class="rec-item-top">${id}<span class="rec-meta">${escapeHtml(meta)}</span></div>
          ${line ? `<div class="rec-text">${escapeHtml(line)}</div>` : ""}
        </div>`;
      }).join("");
    }
    return recBlock("NTSB ACCIDENTS & INCIDENTS", "NTSB", "https://carol.ntsb.gov/",
      body + `<div class="rec-more">NTSB records cover US investigations.</div>`);
  }
  function renderRecords(icao, a, ac) {
    const host = document.getElementById("spRecords");
    if (!host || !a) return;
    ac = ac || {};
    const reg = String(ac.registration || a.registration || "").trim().toUpperCase();
    const type = String(ac.type || a.type || "").trim();
    const maker = String(ac.manufacturer || a.manufacturer || "").trim();
    const operator = String(ac.operator || "").trim();
    const hex = String(a.icao24 || icao || "").toUpperCase();
    const facts = [
      ["REGISTRATION", reg || "Not in public lookup"],
      ["AIRFRAME", [maker, type].filter(Boolean).join(" ") || "Not in public lookup"],
      ["OPERATOR", operator || "Not in public lookup"],
      ["ICAO24 ADDRESS", hex || "—"],
    ];
    const factsHtml = `<div class="rec-facts">${facts.map(([k, v]) => `<div><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`).join("")}</div>`;
    host.innerHTML = factsHtml + `<div class="rec-block"><div class="rec-empty">Loading public records…</div></div>`;
    const q = new URLSearchParams();
    if (reg) q.set("registration", reg);
    if (type) q.set("type", type);
    if (maker) q.set("manufacturer", maker);
    const mine = ++recordsSeq;
    fetch(`/api/aircraft/${encodeURIComponent(icao)}/records?${q}`)
      .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(data => {
        if (mine !== recordsSeq || App.data.selected !== icao) return;
        const el = document.getElementById("spRecords");
        if (!el) return;
        const faa = data.faa_ads || {};
        const faaSource = faa.source || "FAA AD library";
        const faaLabel = faaSource === "Federal Register" ? "Federal Register"
          : faaSource === "FAA AD library + Federal Register" ? "FAA + Federal Register"
          : "FAA AD library";
        const faaHref = faaSource === "FAA AD library"
          ? "https://www.faa.gov/regulations_policies/airworthiness_directives"
          : "https://www.federalregister.gov/agencies/federal-aviation-administration";
        const blocks = [
          recRegistryBlock(data.registry),
          recAdsBlock(
            "FAA AIRWORTHINESS DIRECTIVES",
            faaLabel,
            faaHref,
            faa,
            "No FAA airworthiness directives found for this aircraft.",
            (total, block) => block.source === "Federal Register"
              ? `Newest FAA final rules that name ${block.query || "this type"}.`
              : `${total} active directive${total === 1 ? "" : "s"} matched to this airframe, engine or equipment.`),
          recAdsBlock("EASA AIRWORTHINESS DIRECTIVES", "EASA", "https://ad.easa.europa.eu/",
            data.easa_ads, "No EASA airworthiness directives found for this model.", null),
          recNtsbBlock(data.ntsb),
        ].filter(Boolean).join("");
        const none = blocks ? "" : `<div class="rec-block"><div class="rec-empty">No registration or aircraft type is known for this contact, so no public records can be looked up.</div></div>`;
        const foot = `<div class="rec-foot">Damage reports, repair work and maintenance logs are private records and are not shown. Public records come from the FAA, NTSB and EASA.</div>`;
        el.innerHTML = factsHtml + none + blocks + foot;
      })
      .catch(() => {
        if (mine !== recordsSeq || App.data.selected !== icao) return;
        const el = document.getElementById("spRecords");
        if (!el) return;
        el.innerHTML = factsHtml + `<div class="rec-block"><div class="rec-empty">Public records are unavailable right now.</div></div>`;
      });
  }

  /* Orbital objects use the same sheet as contacts, but their "position" is
     the sub-satellite point: an altitude and ground track, not a plane's
     heading and vertical rate. */
  function renderSatellitePanel(s) {
    const empty = document.getElementById("radarPanelEmpty");
    const body = document.getElementById("radarPanelBody");
    if (!body) return;
    empty.classList.add("hidden"); body.classList.remove("hidden");
    const altKm = s.altitude_m == null ? null : s.altitude_m / 1000;
    const speedKmh = s.velocity_mps == null ? null : s.velocity_mps * 3.6;
    const dist = (s.lat != null && s.lon != null) ? App.data.distMi(s.lat, s.lon) : null;
    const lat = Number(s.lat), lon = Number(s.lon);
    const pos = isFinite(lat) && isFinite(lon)
      ? Math.abs(lat).toFixed(2) + "°" + (lat >= 0 ? "N " : "S ") +
        Math.abs(lon).toFixed(2) + "°" + (lon >= 0 ? "E" : "W")
      : "—";
    const updated = App.space && App.space.meta && App.space.meta.updated
      ? new Date(App.space.meta.updated * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "—";
    const kind = (s.kind || "Satellite").toUpperCase();
    const icon = (App.space && App.space.iconSvg) || "";
    body.innerHTML = `
      <div class="sp-head sat">
        <div class="sp-kicker">ORBITAL OBJECT${s.norad_id ? " · NORAD " + escapeHtml(String(s.norad_id)) : ""}</div>
        <div class="sp-title-row">
          <div class="sp-cs">${escapeHtml(s.name || "Spacecraft")}</div>
          <span class="sp-tag">${escapeHtml(kind)}</span>
        </div>
        <div class="sp-airline">${escapeHtml(s.orbit || "ORBIT")}${altKm != null ? " · " + Math.round(altKm).toLocaleString() + " km" : ""}</div>
      </div>
      <div class="sp-hero sat-hero">
        <div class="sp-satellite-icon" aria-hidden="true">${icon}</div>
        <span class="sp-hero-label">GROUND TRACK · ${escapeHtml(pos)}</span>
      </div>
      <div class="sp-info">
        <div class="sp-cell"><div class="c-label">ORBIT</div><div class="c-value">${escapeHtml(s.orbit || "—")}</div></div>
        <div class="sp-cell"><div class="c-label">PERIOD</div><div class="c-value">${s.period_min != null ? Math.round(s.period_min) + " min" : "—"}</div></div>
        <div class="sp-cell"><div class="c-label">INCLINATION</div><div class="c-value">${s.inclination_deg != null ? s.inclination_deg + "°" : "—"}</div></div>
        <div class="sp-cell"><div class="c-label">GROUND POSITION</div><div class="c-value">${escapeHtml(pos)}</div></div>
      </div>
      <div class="sp-tiles">
        <div class="tile"><div class="t-head"><span class="t-glyph">▲</span>ALTITUDE</div><div class="t-value">${altKm != null ? Math.round(altKm).toLocaleString() : "—"}<small>km</small></div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">◔</span>ORBITAL SPEED</div><div class="t-value">${speedKmh != null ? Math.round(speedKmh).toLocaleString() : "—"}<small>km/h</small></div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">◎</span>GROUND DISTANCE</div><div class="t-value">${dist != null ? Math.round(dist).toLocaleString() : "—"}<small>mi</small></div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">⌁</span>NORAD</div><div class="t-value" style="font-size:20px">${escapeHtml(String(s.norad_id || "—"))}</div></div>
      </div>
      <div class="sp-meta">
        <div class="meta-cell"><div class="m-label">CATALOG</div><div class="m-value">${escapeHtml(s.kind || "Satellite")}</div></div>
        <div class="meta-cell"><div class="m-label">SOURCE</div><div class="m-value">CelesTrak TLE</div></div>
        <div class="meta-cell"><div class="m-label">PROPAGATION</div><div class="m-value">SGP4</div></div>
        <div class="meta-cell"><div class="m-label">UPDATED</div><div class="m-value">${escapeHtml(updated)}</div></div>
      </div>
      <div class="sp-passes" id="spPasses">
        <div class="sp-pass-head"><span>NEXT PASSES · 24 H</span><small>from your home position</small></div>
        <div class="sp-pass-empty">Computing rise times…</div>
      </div>
      <div class="sp-why"><b>WHAT YOU'RE SEEING</b><br>The marker is the satellite's ground-track point, propagated from its
        CelesTrak two-line element set. The spacecraft is directly above this spot at the altitude shown.</div>`;
    loadPasses(s);
  }

  function passWhen(ts) {
    if (!ts) return "—";
    const d = new Date(ts * 1000);
    return d.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  }

  async function loadPasses(s) {
    const host = document.getElementById("spPasses");
    if (!host || !s) return;
    const norad = s.norad_id || s.id;
    if (!norad) { host.innerHTML = `<div class="sp-pass-empty">No NORAD id for this object.</div>`; return; }
    if (!App.data.haveHome) {
      host.innerHTML = `<div class="sp-pass-empty">Set a home location to calculate your visible passes.</div>`;
      return;
    }
    const home = App.data.home;
    const key = String(norad) + "@" + home.lat.toFixed(1) + "," + home.lon.toFixed(1);
    const cached = passCache.get(key);
    if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
      renderPasses(host, cached.rows);
      return;
    }
    const mine = ++passSeq;
    host.innerHTML = `<div class="sp-pass-head"><span>NEXT PASSES · 24 H</span><small>calculating…</small></div>`;
    try {
      const q = new URLSearchParams({
        norad: String(norad), lat: String(home.lat), lon: String(home.lon),
        hours: "24", min_elevation: "10",
      });
      const d = await fetch("/api/satellites/passes?" + q).then(r => r.json());
      if (mine !== passSeq) return;
      const rows = d && d.available ? (d.passes || []) : [];
      passCache.set(key, { at: Date.now(), rows, error: d && d.error });
      renderPasses(host, rows, d && d.error);
    } catch (e) {
      if (mine !== passSeq) return;
      host.innerHTML = `<div class="sp-pass-head"><span>NEXT PASSES · 24 H</span></div><div class="sp-pass-empty">Pass prediction unavailable.</div>`;
    }
  }

  function renderPasses(host, rows, error) {
    if (!rows || !rows.length) {
      host.innerHTML = `<div class="sp-pass-head"><span>NEXT PASSES · 24 H</span><small>≥10° elevation</small></div>
        <div class="sp-pass-empty">${escapeHtml(error || "No visible passes in the next 24 hours.")}</div>`;
      return;
    }
    host.innerHTML = `<div class="sp-pass-head"><span>NEXT PASSES · 24 H</span><small>≥10° elevation</small></div>` +
      rows.slice(0, 5).map(p => `<div class="sp-pass-row">
        <b>${escapeHtml(passWhen(p.start))}</b>
        <span>${p.max_elevation != null ? Math.round(p.max_elevation) + "° peak" : ""}</span>
        <em>${p.duration_sec ? Math.round(p.duration_sec / 60) + " min" : ""}</em>
      </div>`).join("");
  }

  /* A real photo of this aircraft (exact airframe, else its type), shown in
     the sheet's hero. Falls back to the silhouette while loading / if none. */
  async function loadPhoto(icao, typeName, registration, manufacturer) {
    const hero = document.getElementById("spHero");
    if (!hero) return;
    let ph = photoCache.get(icao);
    if (ph === undefined) {
      try {
        const q = new URLSearchParams();
        if (typeName) q.set("type", typeName);
        if (registration) q.set("registration", registration);
        if (manufacturer) q.set("manufacturer", manufacturer);
        const qs = q.toString();
        const d = await fetch(`/api/aircraft/${encodeURIComponent(icao)}/photo${qs ? "?" + qs : ""}`)
          .then(r => r.json());
        ph = (d && d.photo) || null;
      } catch (e) { ph = null; }
      if (ph) photoCache.set(icao, ph);   // misses retry later with a richer type
    }
    if (App.data.selected !== icao) return;   // selection moved on
    const img = document.getElementById("spPhoto");
    if (!img) return;
    if (!ph || !ph.url) return;               // keep the silhouette
    const label = [typeName, registration].filter(Boolean).join(" · ");
    img.alt = (ph.kind === "type" ? "Representative photo of " : "Photo of ") + (label || icao);
    img.onload = () => {
      if (App.data.selected !== icao) return;
      img.classList.remove("hidden");
      hero.classList.add("has-photo");
    };
    img.onerror = () => { img.classList.add("hidden"); hero.classList.remove("has-photo"); };
    img.src = ph.url;
    const credit = document.getElementById("spPhotoCredit");
    if (credit) {
      credit.textContent = [ph.photographer, ph.source].filter(Boolean).join(" · ") || "photo via " + (ph.source || "Wikimedia");
      credit.href = App.safeHref(ph.link || "#");
      credit.classList.remove("hidden");
    }
  }

  async function renderAcars(icao) {
    const el = document.getElementById("spAcars");
    if (!el) return;
    try {
      const data = await fetch(`/api/acars/${icao}`).then(r => r.json());
      if (App.data.selected !== icao) return;   // selection changed while fetching
      const msgs = data.messages || [];
      if (!msgs.length) {
        el.innerHTML = "<div class='dim'>No ACARS traffic seen recently for this aircraft.</div>";
        return;
      }
      const shown = msgs.slice(0, 8);
      el.innerHTML = shown.map((m, i) => {
        const t = m.timestamp ? new Date(m.timestamp) : null;
        const when = t ? t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        const lbl = m.label ? `<span class="acars-lbl" title="${escapeHtml(m.label_meaning || "")}">${escapeHtml(m.label)}</span>` : "";
        return `<div class="acars-msg">
          <div class="acars-meta">${when} ${lbl}${m.station ? `<span class="dim">· ${escapeHtml(m.station)}</span>` : ""}</div>
          <div class="acars-kind">${escapeHtml(m.label_meaning || "ACARS report")}</div>
          <div class="acars-text">${escapeHtml(m.text).slice(0, 400)}</div>
          ${m.translatable
            ? `<div class="acars-explain" id="acarsEx${i}">💬 <span class="dim">explaining…</span></div>`
            : `<div class="acars-note">Encoded telemetry — not plain text.</div>`}
        </div>`;
      }).join("");
      // Auto-explain every readable message immediately — no click needed.
      shown.forEach((m, i) => { if (m.translatable) explainAcars(m, i, icao); });
    } catch (e) {
      el.innerHTML = "<div class='dim'>ACARS unavailable.</div>";
    }
  }

  async function explainAcars(m, i, icao) {
    const out = document.getElementById("acarsEx" + i);
    try {
      const r = await fetch("/api/acars/translate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: m.id, label: m.label, text: m.text, ollama_api_key: App.settings.getBotKey() || undefined }),
      }).then(r => r.json());
      if (App.data.selected !== icao || !out) return;   // selection changed while fetching
      out.innerHTML = "💬 " + escapeHtml(r.explanation || "No explanation available.");
    } catch (e) {
      if (out) out.innerHTML = "💬 <span class='dim'>explanation unavailable</span>";
    }
  }
  function escapeHtml(s) {
    return App.esc(s);
  }
  function renderHistory(icao) {
    const el = document.getElementById("spHist"); if (!el) return;
    const t = (App.data.trails.get(icao) || []).slice(-10).reverse();
    if (!t.length) { el.innerHTML = "<div class='dim'>—</div>"; return; }
    el.innerHTML = t.map(p => {
      const ago = Math.round((Date.now() - p[3]) / 1000);
      const ft = p[2] != null ? Math.round(p[2] * 3.28084).toLocaleString() + " ft" : "—";
      return `<div class="hist-row"><span>${ago}s</span><span>${ft}</span></div>`;
    }).join("");
  }
  function bearing(la1, lo1, la2, lo2) {
    const tr = d => d * Math.PI / 180, dg = r => (r * 180 / Math.PI + 360) % 360;
    const y = Math.sin(tr(lo2 - lo1)) * Math.cos(tr(la2));
    const x = Math.cos(tr(la1)) * Math.sin(tr(la2)) - Math.sin(tr(la1)) * Math.cos(tr(la2)) * Math.cos(tr(lo2 - lo1));
    return dg(Math.atan2(y, x));
  }
  function fmtLatLon(la, lo) {
    return `${Math.abs(la).toFixed(2)}°${la >= 0 ? "N" : "S"} ${Math.abs(lo).toFixed(2)}°${lo >= 0 ? "E" : "W"}`;
  }

  // Jump to a specific aircraft from the global search. Works from either
  // view: on the scope (fixed on the home point) it just selects/highlights
  // the blip if the plane is already within the current range; if it's
  // outside that range — or we're already on the map — it switches to (or
  // stays on) map mode and pans/zooms to wherever the plane currently is.
  function centerOn(icao) {
    const a = App.data.byIcao.get(icao);
    if (!a) return false;
    App.data.select(icao);
    const distNm = App.data.distMi(a.lat, a.lon) / App.data.MI_PER_NM;
    const visibleOnScope = mode === "scope" && distNm <= rangeNm;
    if (visibleOnScope) return true;   // already selectable right where you are
    if (mode !== "map") setMode("map");
    ensureMap().then(() => App.mapGl.flyTo(a.lat, a.lon, 9));
    return true;
  }

  // Flight-number mode: install the live contact returned by /api/flight,
  // select it, switch to the map, and let the camera ride it. Keeping the
  // contact in App.data is also what makes the normal panel work.
  function followFlight(a) {
    if (!a || !a.icao24) return false;
    const tracked = App.data.trackAircraft(a);
    if (!tracked) return false;
    App.data.select(tracked.icao24);
    if (mode !== "map") setMode("map");
    ensureMap().then(() => {
      if (!App.mapGl) return;
      App.mapGl.flyTo(tracked.lat, tracked.lon, 9);
      App.mapGl.setTracking(true);
      document.dispatchEvent(new CustomEvent("globe:tracking", { detail: true }));
    }).catch(() => { /* the panel still has the live data */ });
    return true;
  }

  /* ============================ AIRPORT PANEL ============================
     Clicking an airport badge on the map opens the field in the same sheet a
     contact uses: today's movements, live ground traffic, the departing
     flights board (photo + destination), gates, and a way into the full
     airport dashboard. */
  function selectAirport(ident, cameraId) {
    ident = String(ident || "").trim().toUpperCase();
    if (!ident) return;
    airportIdent = ident;
    airportCameraTarget = cameraId || null;
    airportGates = [];
    satelliteId = null;
    launchId = null;
    stopLaunchTimer();
    if (App.mapGl) App.mapGl.clearAirportLayout();   // new field, new ground plan
    if (App.mapGl && App.mapGl.isTracking) App.mapGl.setTracking(false);
    // Clearing the contact emits "select", which repaints the sheet as the
    // airport; only paint by hand if the radar is not the visible view.
    App.data.clearSelection();
    if (!active) renderPanel();
  }

  function clearAirport() {
    if (!airportIdent) return;
    airportIdent = null;
    airportCameraTarget = null;
    stopAirportRefresh();
    if (App.cameras) App.cameras.clear();
    if (App.mapGl) App.mapGl.clearAirportLayout();
    renderPanel();
  }

  function syncBasemapChips() {
    if (!App.mapGl) return;
    document.querySelectorAll("#mapBasemaps .bm-chip").forEach(b =>
      b.classList.toggle("active", b.dataset.bm === App.mapGl.basemap));
  }

  /* ---- space launches --------------------------------------------------- */
  function launchWhen(unix) {
    if (!unix) return "Date TBD";
    return new Date(unix * 1000).toLocaleString([], {
      weekday: "short", month: "short", day: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  }

  function launchClock(unix) {
    if (!unix) return "TBD";
    // The sidebar owns the countdown maths; reuse it so both places agree.
    if (App.launches && App.launches.countdown) {
      return App.launches.countdown(unix, Date.now() / 1000);
    }
    return "—";
  }

  function launchTime(unix) {
    if (!unix) return "TBD";
    return new Date(unix * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  /* The mission sheet: countdown, schedule, webcast and where to watch. */
  function renderLaunchPanel(l) {
    const empty = document.getElementById("radarPanelEmpty");
    const body = document.getElementById("radarPanelBody");
    if (!body) return;
    empty.classList.add("hidden"); body.classList.remove("hidden");
    stopLaunchTimer();

    const status = String(l.status || "TBD").toUpperCase();
    const webcasts = (Array.isArray(l.webcasts) && l.webcasts.length)
      ? l.webcasts
      : (l.webcast ? [{ url: l.webcast, title: "Live stream" }] : []);
    const airborne = !!l.webcast_live || (l.net_unix ? l.net_unix - Date.now() / 1000 <= 0 : false);
    const streams = webcasts.map((w, i) => {
      const label = i === 0
        ? (airborne ? "WATCH LIFTOFF LIVE" : "WATCH THE WEBCAST")
        : String(w.title || "Stream " + (i + 1));
      return `<a class="launch-watch${i === 0 ? " primary" : ""}" href="${App.safeHref(w.url)}" target="_blank" rel="noopener">
        <span class="lw-play">▶</span>
        <span class="lw-copy"><b>${escapeHtml(label)}</b><small>${escapeHtml(w.source || "opens in a new tab")}</small></span>
      </a>`;
    }).join("");
    const search = "https://www.youtube.com/results?search_query=" +
      encodeURIComponent((l.mission_name || l.name || "rocket launch") + " launch live");
    const streamBlock = streams || `
      <div class="launch-note">No webcast is published for this mission yet — broadcaster feeds usually appear a few hours before T-0.</div>
      <a class="launch-watch" href="${App.escAttr(search)}" target="_blank" rel="noopener">
        <span class="lw-play">◎</span>
        <span class="lw-copy"><b>FIND A LIVESTREAM</b><small>youtube search · opens in a new tab</small></span>
      </a>`;

    const schedule = ((App.launches && App.launches.launches) || [])
      .filter(r => String(r.id) !== String(l.id))
      .slice(0, 8)
      .map(r => `<button type="button" class="launch-sched-row" data-launch="${App.escAttr(r.id)}">
        <span class="ls-when">
          <b data-net="${r.net_unix || ""}">${escapeHtml(launchClock(r.net_unix))}</b>
          <em>${escapeHtml(launchWhen(r.net_unix))}</em>
        </span>
        <span class="ls-name">${escapeHtml(r.name || "Launch")}</span>
        <span class="ls-tag">${escapeHtml(String(r.status || "TBD").toUpperCase().slice(0, 6))}</span>
      </button>`).join("") ||
      `<div class="launch-note">The rest of the schedule is still loading.</div>`;

    const image = l.image || l.image_thumb || l.stream_image || "";
    const dist = (l.lat != null && l.lon != null) ? App.data.distMi(l.lat, l.lon) : null;
    const window = l.window_start
      ? (l.window_end && l.window_end !== l.window_start
        ? launchWhen(l.window_start) + " – " + launchTime(l.window_end)
        : launchWhen(l.window_start))
      : "—";
    const glyph = '<svg class="launch-glyph" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path fill="currentColor" d="M12 2.7c2.6 2 4 4.7 4 7.7 0 1.9-.6 3.6-1.7 5H9.7C8.6 13.8 8 12.1 8 10.2c0-3 1.4-5.5 4-7.5z"/>' +
      '<circle cx="12" cy="9.3" r="1.4" fill="#0b1511"/>' +
      '<path d="M9.4 14.7 7.3 18l3-.8M14.6 14.7l2.1 3.3-3-.8" stroke="currentColor" stroke-width="1.2" fill="none" stroke-linecap="round"/>' +
      '<path d="M12 17.3v2.5" stroke="#ff7a45" stroke-width="2" stroke-linecap="round"/></svg>';

    body.innerHTML = `
      <div class="sp-head launch">
        <div class="sp-kicker">SPACE LAUNCH${l.rocket ? " · " + escapeHtml(l.rocket) : ""}</div>
        <div class="sp-title-row">
          <div class="sp-cs">${escapeHtml(l.mission_name || l.name || "Launch")}</div>
          <span class="sp-tag">${escapeHtml(status)}</span>
        </div>
        <div class="sp-airline">${escapeHtml([l.provider, l.location].filter(Boolean).join(" · ") || "—")}</div>
      </div>
      <div class="sp-hero launch-hero">
        ${image
          ? `<img class="sp-photo" src="${App.escAttr(image)}" alt="" referrerpolicy="no-referrer" />`
          : glyph}
        <span class="sp-hero-label">${escapeHtml(l.pad || l.location || "LAUNCH PAD")}</span>
      </div>
      ${streamBlock}
      <div class="sp-tiles">
        <div class="tile"><div class="t-head"><span class="t-glyph">⏱</span>COUNTDOWN</div>
          <div class="t-value" style="font-size:19px"><span id="spLaunchT" data-net="${l.net_unix || ""}">${escapeHtml(launchClock(l.net_unix))}</span></div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">◷</span>LIFTOFF</div>
          <div class="t-value" style="font-size:14px">${escapeHtml(launchWhen(l.net_unix))}</div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">◎</span>PAD DISTANCE</div>
          <div class="t-value">${dist != null ? dist.toFixed(0) : "—"}<small>mi</small></div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">◔</span>PROBABILITY</div>
          <div class="t-value">${l.probability != null ? Math.round(l.probability) + "<small>%</small>" : "—"}</div></div>
      </div>
      <div class="sp-info">
        <div class="sp-cell"><div class="c-label">ROCKET</div><div class="c-value">${escapeHtml(l.rocket || "—")}</div></div>
        <div class="sp-cell"><div class="c-label">PAD</div><div class="c-value">${escapeHtml(l.pad_abbrev || l.pad || "—")}</div></div>
        <div class="sp-cell"><div class="c-label">LOCATION</div><div class="c-value">${escapeHtml(l.location || "—")}</div></div>
        <div class="sp-cell"><div class="c-label">ORBIT</div><div class="c-value">${escapeHtml(l.orbit_name || l.orbit || "—")}</div></div>
      </div>
      <div class="sp-meta">
        <div class="meta-cell"><div class="m-label">STATUS</div><div class="m-value">${escapeHtml(l.status_name || status)}</div></div>
        <div class="meta-cell"><div class="m-label">MISSION TYPE</div><div class="m-value">${escapeHtml(l.mission_type || "—")}</div></div>
        <div class="meta-cell"><div class="m-label">WINDOW</div><div class="m-value" style="font-size:11px">${escapeHtml(window)}</div></div>
        <div class="meta-cell"><div class="m-label">COUNTRY</div><div class="m-value">${escapeHtml(l.country || "—")}</div></div>
      </div>
      ${l.description ? `<div class="sp-why"><b>THE MISSION</b><br>${escapeHtml(l.description)}</div>` : ""}
      <div class="sp-section-title">SCHEDULE<span class="sp-divider"></span></div>
      <div class="launch-sched">${schedule}</div>
      <div class="launch-open">
        <button type="button" id="spLaunchCenter">⌖ CENTRE ON PAD</button>
        ${l.url ? `<a href="${App.safeHref(l.url)}" target="_blank" rel="noopener">MISSION PAGE ↗</a>` : ""}
        ${l.info_url ? `<a href="${App.safeHref(l.info_url)}" target="_blank" rel="noopener">MORE INFO ↗</a>` : ""}
      </div>
      <div class="launch-note" style="margin-top:12px">Times are the scheduled opening of the window (NET); a launch can slip inside it. Schedule from Launch Library 2.</div>`;

    const center = document.getElementById("spLaunchCenter");
    if (center) center.addEventListener("click", () => {
      if (l.lat != null && l.lon != null && App.mapGl) App.mapGl.focusPoint(l.lat, l.lon, 9);
    });
    body.querySelectorAll(".launch-sched-row").forEach(el => el.addEventListener("click", () => {
      const next = ((App.launches && App.launches.launches) || [])
        .find(r => String(r.id) === el.dataset.launch);
      if (next) focusLaunch(next);
    }));

    // Only the countdowns change while the sheet is open; leave the rest alone.
    launchTimer = setInterval(() => {
      if (launchId !== String(l.id)) { stopLaunchTimer(); return; }
      const now = Date.now() / 1000;
      body.querySelectorAll("b[data-net], #spLaunchT").forEach(el => {
        const net = Number(el.dataset.net);
        if (!net) return;
        el.textContent = launchClock(net);
        el.classList.toggle("imminent", net - now <= 3600);
      });
    }, 1000);
  }

  /* Global search lands here: show the field on the satellite map with its
     sheet already open. The sheet paints immediately; the map flies once the
     imagery style is up (switching styles restores the old camera first). */
  function focusAirport(apt, cameraId) {
    const ident = typeof apt === "string" ? apt : String((apt && apt.ident) || "");
    if (!ident) return;
    const lat = apt && typeof apt === "object" ? apt.lat : null;
    const lon = apt && typeof apt === "object" ? apt.lon : null;
    if (mode !== "map") setMode("map");
    selectAirport(ident, cameraId);
    ensureMap().then(() => {
      // Close enough that taxiways, stands and runway names read at a glance.
      if (lat != null && lon != null) App.mapGl.flyToAirport(lat, lon, 13.1, "sat");
      syncBasemapChips();
    }).catch(() => { /* sheet is still usable without the map */ });
  }

  /* Global search can also land on a spacecraft. The map is the only view
     that can show an orbital position honestly, so switch there first. */
  function focusSatellite(s) {
    if (!s) return;
    if (mode !== "map") setMode("map");
    selectSatellite(s);
    ensureMap().then(() => App.mapGl.focusSatellite(s))
      .catch(() => { /* the catalog is still available from search */ });
  }

  /* A launch pad is a place, not a contact: the sheet carries the mission,
     the schedule, the webcast and the countdown, and the camera goes to the pad. */
  function focusLaunch(l) {
    if (!l) return;
    if (mode !== "map") setMode("map");
    selectLaunch(l);
    if (l.lat == null || l.lon == null) return;
    ensureMap().then(() => App.mapGl.focusPoint(l.lat, l.lon, 8))
      .catch(() => { /* the launch itself is still listed in the sidebar */ });
  }

  function selectLaunch(l) {
    if (!l || !l.id) return;
    launchId = String(l.id);
    satelliteId = null;
    airportIdent = null;
    airportCameraTarget = null;
    stopAirportRefresh();
    if (App.mapGl) {
      App.mapGl.clearAirportLayout();
      if (App.mapGl.isTracking) App.mapGl.setTracking(false);
    }
    if (App.cameras) App.cameras.clear();
    App.data.clearSelection();
    renderPanel();
  }

  function clearLaunch() {
    if (!launchId) return;
    launchId = null;
    stopLaunchTimer();
    renderPanel();
  }

  function stopLaunchTimer() { if (launchTimer) clearInterval(launchTimer); launchTimer = null; }

  function selectSatellite(s) {
    if (!s) return;
    satelliteId = String(s.id || s.norad_id || s.name || "");
    launchId = null;
    stopLaunchTimer();
    airportIdent = null;
    airportCameraTarget = null;
    stopAirportRefresh();
    if (App.mapGl) {
      App.mapGl.clearAirportLayout();
      if (App.mapGl.isTracking) App.mapGl.setTracking(false);
    }
    if (App.cameras) App.cameras.clear();
    // Clearing the aircraft selection emits "select"; the listener keeps this
    // orbital object because no aircraft is selected.
    App.data.clearSelection();
    if (!active) renderPanel();
  }

  function clearSatellite() {
    if (!satelliteId) return;
    satelliteId = null;
    renderPanel();
  }

  function stopAirportRefresh() { clearInterval(airportTimer); airportTimer = null; }

  function scheduleAirportRefresh(ident) {
    stopAirportRefresh();
    airportTimer = setInterval(() => {
      if (!active || airportIdent !== ident) { stopAirportRefresh(); return; }
      loadAirportBoard(ident, true);
    }, 30000);
  }

  async function renderAirportPanel() {
    const ident = airportIdent;
    if (!ident) return;
    const body = document.getElementById("radarPanelBody");
    const empty = document.getElementById("radarPanelEmpty");
    empty.classList.add("hidden");
    body.classList.remove("hidden");
    const seq = ++airportSeq;
    body.innerHTML = `
      <div class="sp-head">
        <div class="sp-kicker">AIRPORT</div>
        <div class="sp-title-row"><div class="sp-cs">${App.esc(ident)}</div></div>
        <div class="sp-airline dim">loading field data…</div>
      </div>
      <div class="ap-load"><i></i></div>`;
    await loadAirportBoard(ident, false, seq);
    scheduleAirportRefresh(ident);
  }

  async function loadAirportBoard(ident, quiet, seqIn) {
    const seq = seqIn || ++airportSeq;
    let ops = null;
    try {
      const r = await fetch(`/api/airport/${encodeURIComponent(ident)}/ops`);
      if (r.ok) ops = await r.json();
    } catch (e) { /* panel says so below */ }
    if (airportIdent !== ident || seq !== airportSeq) return;
    // A badge click (or a search) moves the map to the field, but only when
    // it is not already close: the 30 s board refresh must not hijack the
    // camera while you are panning around the airport.
    if (!quiet && active && mode === "map" && App.mapGl && ops && ops.airport) {
      const ap = ops.airport, m = App.mapGl.map;
      let far = true;
      if (m && ap.lat != null && ap.lon != null) {
        const c = m.getCenter();
        const dx = (c.lng - ap.lon) * 60 * Math.cos(ap.lat * Math.PI / 180);
        far = Math.hypot(dx, c.lat - ap.lat) > 6 || m.getZoom() < 10.8;
      }
      if (far && ap.lat != null && ap.lon != null) {
        App.mapGl.flyToAirport(ap.lat, ap.lon, 13.1, "sat");
      }
    }
    if (!ops) {
      document.getElementById("radarPanelBody").innerHTML = `
        <div class="sp-head"><div class="sp-kicker">AIRPORT</div>
          <div class="sp-title-row"><div class="sp-cs">${App.esc(ident)}</div></div></div>
        <div class="dim">Could not load this field right now.</div>`;
      return;
    }
    paintAirportBoard(ops, ident);
    // Gates need the OSM layout, which can take a few seconds on first open.
    if (!airportGates.length) loadAirportGates(ident);
  }

  function nearestGate(lat, lon) {
    if (lat == null || lon == null || !airportGates.length) return null;
    const cos = Math.cos(lat * Math.PI / 180) || 1;
    let best = null, bestD = 0.12;   // nm (~220 m) — parked-at-a-stand close
    for (const g of airportGates) {
      if (!g.ref) continue;
      const dx = (lon - g.lon) * 60 * cos, dy = (lat - g.lat) * 60;
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = g; }
    }
    return best;
  }

  function paintAirportBoard(ops, ident) {
    const ap = ops.airport || {};
    const st = ops.stats || {};
    const deps = ops.departures || [];
    const runways = (ap.runways || []).length;
    const body = document.getElementById("radarPanelBody");
    if (!body) return;

    const rows = deps.length ? deps.map(d => {
      const statusCls = d.status === "DEPARTED" ? "air" : d.status === "TAXIING" ? "taxi" : "gate";
      const destName = d.dest ? [d.dest.iata || d.dest.ident, d.dest.city || d.dest.name || ""]
        .filter(Boolean).join(" · ") : (d.destination || "destination unknown");
      const meta = [d.type, d.registration].filter(Boolean).join(" · ") || "—";
      const since = d.since_s != null ? ` · ${d.since_s < 90 ? Math.round(d.since_s) + "s" : Math.round(d.since_s / 60) + "m"} ago` : "";
      return `<div class="ap-dep" data-icao="${App.escAttr(d.icao24)}"
          data-type="${App.escAttr(d.type || "")}" data-reg="${App.escAttr(d.registration || "")}"
          data-lat="${d.lat}" data-lon="${d.lon}" data-ground="${d.on_ground ? 1 : 0}">
        <div class="ap-dep-photo"><span>✈</span><img alt="" loading="lazy" referrerpolicy="no-referrer" /></div>
        <div class="ap-dep-main">
          <div class="ap-dep-top">
            <b>${App.esc(d.callsign || d.icao24)}</b>
            <span class="ap-dep-status ${statusCls}">${App.esc(d.status)}${App.esc(since)}</span>
          </div>
          <div class="ap-dep-dest">→ ${App.esc(destName)}</div>
          <div class="ap-dep-meta">${App.esc(meta)}<span class="ap-dep-gate"></span></div>
        </div>
      </div>`;
    }).join("") : `<div class="ap-empty">No departing flights visible around ${App.esc(ident)} right now.</div>`;

    const feeds = (ap.feeds || []).length
      ? `<div class="feeds">${ap.feeds.map(f =>
          `<button class="feed-btn" data-id="${App.escAttr(f.id)}" data-label="${App.escAttr(f.label)}">▶ ${App.esc(f.label)}</button>`).join("")}</div>`
      : `<div class="dim ap-empty">No LiveATC feed catalogued for this field.</div>`;

    const baseSub = `${runways} runway${runways === 1 ? "" : "s"}${ap.elevation_ft != null ? " · " + Math.round(ap.elevation_ft).toLocaleString() + " ft" : ""} · ${ident}`
      + (airportGates.length ? ` · ${airportGates.length} gates` : "");
    body.innerHTML = `
      <div class="sp-head ap-head">
        <div class="sp-kicker">AIRPORT${ap.iata ? " · " + App.esc(ap.iata) : ""}</div>
        <div class="sp-title-row">
          <div class="sp-cs">${App.esc(ap.name || ident)}</div>
          <button class="apt-ac-close" id="apClose" title="Close" aria-label="Close">×</button>
        </div>
        <div class="sp-airline">${App.esc([ap.municipality, ap.country].filter(Boolean).join(", ") || ident)}</div>
        <div class="ap-sub" id="apGateSub" data-base="${App.escAttr(baseSub)}">${App.esc(baseSub)}</div>
      </div>
      <div class="sp-tiles">
        <div class="tile"><div class="t-head"><span class="t-glyph">▲</span>TAKEOFFS TRACKED</div><div class="t-value" id="apTakeoffs">${st.takeoffs || 0}</div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">▼</span>LANDINGS TRACKED</div><div class="t-value" id="apLandings">${st.landings || 0}</div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">⌖</span>ON GROUND</div><div class="t-value" id="apOnGround">${ops.on_ground || 0}</div></div>
        <div class="tile"><div class="t-head"><span class="t-glyph">▼</span>INBOUND</div><div class="t-value" id="apInbound">${ops.inbound || 0}</div></div>
      </div>
      <div class="ap-note">Live movements counted by Skyward today, from the traffic feed · photos from Planespotters</div>
      <div class="sp-section-title">DEPARTING NOW<span class="sp-divider"></span></div>
      <div class="ap-deps" id="apDeps">${rows}</div>
      <div class="sp-section-title">ATC AUDIO<span class="sp-divider"></span></div>
      ${feeds}
      <div class="sp-section-title">AIRPORT CAMERAS<span class="sp-divider"></span>
        <span class="ap-cam-section-note">APPROX VIEW</span></div>
      <div id="apCameras" class="ap-cameras"><div class="ap-cam-loading"><i></i>Scanning airport cameras…</div></div>
      <button class="ap-open" id="apOpenLayout" type="button">⌖ OPEN AIRPORT DASHBOARD</button>`;

    document.getElementById("apClose").addEventListener("click", clearAirport);
    document.getElementById("apOpenLayout").addEventListener("click", () =>
      App.router.go("/airport/" + encodeURIComponent(ident)));
    body.querySelectorAll(".feed-btn").forEach(b =>
      b.addEventListener("click", () => App.audio.play(b.dataset.id, b.dataset.label, ident)));
    body.querySelectorAll(".ap-dep").forEach(row =>
      row.addEventListener("click", () => App.data.select(row.dataset.icao)));

    hydrateDepPhotos();
    decorateDepGates();

    // The camera list is independent of the 30 s board refresh: the video lives
    // in the map dock, so repainting this sheet never reloads the stream.
    const preferred = airportCameraTarget;
    airportCameraTarget = null;
    if (App.cameras) {
      App.cameras.loadAirport(ident, { preferred, open: !!preferred });
    }
  }

  async function loadAirportGates(ident) {
    try {
      const lay = await fetch(`/api/airport/${encodeURIComponent(ident)}/layout`).then(r => r.ok ? r.json() : null);
      // Gate geometry can take half a minute on a big hub; only the selection
      // matters, not the refresh counter that ticked meanwhile.
      if (airportIdent !== ident || !lay) return;
      airportGates = lay.gates || [];
      // Draw the ground layout under the live traffic on the map itself.
      if (App.mapGl) App.mapGl.showAirportLayout(lay, ident);
      const sub = document.getElementById("apGateSub");
      if (sub && airportGates.length) sub.textContent = sub.dataset.base + ` · ${airportGates.length} gates`;
      decorateDepGates();
    } catch (e) { /* gates are a bonus */ }
  }

  function decorateDepGates() {
    if (!airportGates.length) return;
    document.querySelectorAll(".ap-dep").forEach(row => {
      if (row.dataset.ground !== "1") return;
      const slot = row.querySelector(".ap-dep-gate");
      if (!slot || slot.textContent) return;
      const g = nearestGate(+row.dataset.lat, +row.dataset.lon);
      if (g) slot.textContent = " · GATE " + g.ref;
    });
  }

  async function hydrateDepPhotos() {
    const rows = [...document.querySelectorAll(".ap-dep")];
    await Promise.all(rows.map(async row => {
      const icao = row.dataset.icao;
      if (!icao) return;
      let ph = aptPhotoCache.get(icao);
      if (ph === undefined) {
        try {
          const q = new URLSearchParams();
          if (row.dataset.type) q.set("type", row.dataset.type);
          if (row.dataset.reg) q.set("registration", row.dataset.reg);
          const qs = q.toString();
          const d = await fetch(`/api/aircraft/${encodeURIComponent(icao)}/photo${qs ? "?" + qs : ""}`)
            .then(r => r.json());
          ph = (d && d.photo) || null;
        } catch (e) { ph = null; }
        if (ph) aptPhotoCache.set(icao, ph);
      }
      const img = row.querySelector("img");
      if (!img || !ph || !ph.url) return;
      img.onload = () => row.classList.add("has-photo");
      img.onerror = () => img.classList.add("hidden");
      img.src = ph.url;
      img.alt = "Photo of " + (row.dataset.reg || icao);
      if (ph.photographer || ph.source) img.title = [ph.photographer, ph.source].filter(Boolean).join(" · ");
    }));
  }

  return { init, activate, deactivate, centerOn, followFlight, showAirspacePanel, passesFilter,
           selectAirport, clearAirport, focusAirport, focusSatellite, focusLaunch, selectSatellite, clearSatellite,
           selectLaunch, clearLaunch };
})();
