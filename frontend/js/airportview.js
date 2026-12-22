/* airportview.js — airport directory + full airport operations dashboard.
   The old circular scope is gone. Live movements are classified in the browser
   from the all-aircraft feed; OSM gates provide an inferred stand assignment;
   weather and FAA status come from the small backend dashboard endpoint. */
window.App = window.App || {};

App.airportview = (function () {
  const HUB_US = [
    { icao: "KATL", iata: "ATL", name: "Atlanta Hartsfield-Jackson", city: "Atlanta" },
    { icao: "KLAX", iata: "LAX", name: "Los Angeles Intl", city: "Los Angeles" },
    { icao: "KORD", iata: "ORD", name: "Chicago O'Hare", city: "Chicago" },
    { icao: "KDFW", iata: "DFW", name: "Dallas/Fort Worth", city: "Dallas" },
    { icao: "KDEN", iata: "DEN", name: "Denver Intl", city: "Denver" },
    { icao: "KJFK", iata: "JFK", name: "New York JFK", city: "New York" },
    { icao: "KSFO", iata: "SFO", name: "San Francisco Intl", city: "San Francisco" },
    { icao: "KSEA", iata: "SEA", name: "Seattle-Tacoma", city: "Seattle" },
    { icao: "KMIA", iata: "MIA", name: "Miami Intl", city: "Miami" },
    { icao: "KBOS", iata: "BOS", name: "Boston Logan", city: "Boston" },
    { icao: "KEWR", iata: "EWR", name: "Newark Liberty", city: "Newark" },
    { icao: "KPHX", iata: "PHX", name: "Phoenix Sky Harbor", city: "Phoenix" },
  ];
  const HUB_WORLD = [
    { icao: "EGLL", iata: "LHR", name: "London Heathrow", city: "London" },
    { icao: "LFPG", iata: "CDG", name: "Paris Charles de Gaulle", city: "Paris" },
    { icao: "EHAM", iata: "AMS", name: "Amsterdam Schiphol", city: "Amsterdam" },
    { icao: "EDDF", iata: "FRA", name: "Frankfurt", city: "Frankfurt" },
    { icao: "LTFM", iata: "IST", name: "Istanbul", city: "Istanbul" },
    { icao: "OMDB", iata: "DXB", name: "Dubai Intl", city: "Dubai" },
    { icao: "RJTT", iata: "HND", name: "Tokyo Haneda", city: "Tokyo" },
    { icao: "VHHH", iata: "HKG", name: "Hong Kong Intl", city: "Hong Kong" },
    { icao: "WSSS", iata: "SIN", name: "Singapore Changi", city: "Singapore" },
    { icao: "YSSY", iata: "SYD", name: "Sydney Kingsford Smith", city: "Sydney" },
    { icao: "CYYZ", iata: "YYZ", name: "Toronto Pearson", city: "Toronto" },
    { icao: "SBGR", iata: "GRU", name: "São Paulo Guarulhos", city: "São Paulo" },
  ];

  const APPROACH_NM = 30;
  const DEPARTURE_NM = 12;
  const GROUND_NM = 4.5;
  const GATE_NM = 0.12;              // ~220 m from an OSM stand
  const TAXI_KT = 1.5;
  const RUNWAY_KT = 30;
  const META_REFRESH_MS = 60 * 1000;
  const CLOCK_REFRESH_MS = 5 * 1000;

  let active = false;
  let currentIdent = null;
  let airport = null;
  let layout = null;
  let gates = [];
  let layoutLoading = false;
  let layoutError = null;
  let ops = null;
  let dash = null;
  let opsByIcao = new Map();
  let opsByCallsign = new Map();
  let stats = {};
  let board = emptyBoard();
  let gateFilter = "ALL";
  let gateQuery = "";
  let loadSeq = 0;
  let loadCtrl = null;
  let metaCtrl = null;
  let clockTimer = null;
  let moreAirports = null;
  let chatIdent = null;
  let lastBoardAt = 0;

  let el = {};

  function emptyBoard() {
    return {
      inbound: [], taxiing: [], departing: [], atGate: [], parked: [],
      ground: [], occupants: new Map(),
    };
  }

  function $(id) { return document.getElementById(id); }

  function init() {
    el = {
      directory: $("airportDirectory"),
      dash: $("airportDash"),
      quick: $("aptQuick"),
      loading: $("aptDashLoading"),
      error: $("aptDashError"),
      errorText: $("aptDashErrorText"),
      content: $("aptDashContent"),
      retry: $("aptRetry"),
      refresh: $("aptRefresh"),
      ident: $("aptIdent"),
      iata: $("aptIata"),
      name: $("aptName"),
      meta: $("aptMeta"),
      liveText: $("aptLiveText"),
      updated: $("aptUpdated"),
      metrics: $("aptMetrics"),
      traffic: $("aptTraffic"),
      trafficSub: $("aptTrafficSub"),
      gateFilters: $("aptGateFilters"),
      gateSearch: $("aptGateSearch"),
      gates: $("aptGates"),
      gateSub: $("aptGateSub"),
      weather: $("aptWeather"),
      wxSub: $("aptWxSub"),
      delays: $("aptDelays"),
      delaySub: $("aptDelaySub"),
      info: $("aptInfo"),
      feeds: $("aptFeeds"),
      chat: $("aptChat"),
      footerUpdated: $("aptFooterUpdated"),
      source: $("aptSource"),
    };
    if (!el.dash) return;

    renderLanding();

    if (el.refresh) el.refresh.addEventListener("click", () => {
      if (!currentIdent) return;
      if (App.data && App.data.poll) App.data.poll();
      loadMeta(loadSeq, currentIdent);
      renderStatus();
    });
    if (el.retry) el.retry.addEventListener("click", () => {
      if (currentIdent) load(currentIdent);
    });
    if (el.gateSearch) el.gateSearch.addEventListener("input", () => {
      gateQuery = el.gateSearch.value.trim().toLowerCase();
      renderGates();
    });
    if (el.gateFilters) el.gateFilters.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-gate-group]");
      if (!btn) return;
      gateFilter = btn.dataset.gateGroup;
      renderGateFilters();
      renderGates();
    });
    if (el.feeds) el.feeds.addEventListener("click", (e) => {
      const btn = e.target.closest(".feed-btn");
      if (!btn || !airport) return;
      App.audio.play(btn.dataset.id, btn.dataset.label, airport.ident);
    });

    App.data.onUpdate(kind => {
      if (!active || !currentIdent) return;
      if (kind === "aircraft") {
        lastBoardAt = Date.now();
        updateLive();
      } else if (kind === "status") {
        renderStatus();
      }
    });

    clockTimer = setInterval(() => {
      if (active && currentIdent) renderStatus();
    }, CLOCK_REFRESH_MS);
  }

  /* ===================== directory ===================== */
  function aptCard(a) {
    return `<button class="apt-card" data-icao="${App.escAttr(a.icao)}">
      <div class="ac-top"><span class="ac-icao">${App.esc(a.icao)}</span><span class="ac-iata">${App.esc(a.iata)}</span></div>
      <div class="ac-name">${App.esc(a.name)}</div>
      <div class="ac-city">${App.esc(a.city)}</div></button>`;
  }

  function wireCards(host) {
    host.querySelectorAll(".apt-card:not(.live-cam-card)").forEach(b =>
      b.addEventListener("click", () => App.router.go("/airport/" + encodeURIComponent(b.dataset.icao))));
  }

  function renderLanding() {
    if (!el.quick) return;
    el.quick.innerHTML = `
      <section id="aptLiveCamSection" class="apt-live-cams">
        <h3 class="apt-sec">Live airport webcams <span class="apt-count" id="aptLiveCamCount">—</span></h3>
        <div id="aptLiveCams" class="apt-cards live-cam-cards">
          <div class="apt-live-loading">Scanning airports with a live camera…</div>
        </div>
      </section>
      <h3 class="apt-sec">Busiest — United States</h3>
      <div class="apt-cards">${HUB_US.map(aptCard).join("")}</div>
      <h3 class="apt-sec">Busiest — World</h3>
      <div class="apt-cards">${HUB_WORLD.map(aptCard).join("")}</div>
      <div id="aptMore"></div>`;
    wireCards(el.quick);
    loadLiveCameras();
    loadMoreAirports();
  }

  /* Only curated live video belongs in this section. Still weathercams stay
     out of it: “live webcam” means you can watch aircraft move. */
  function liveCamCard(cams) {
    const cam = cams[0];
    const liveLabel = cams.length > 1 ? `${cams.length} LIVE` : "LIVE";
    const airportName = cam.airport_name || cam.ident;
    const lat = cam.lat == null ? "" : cam.lat;
    const lon = cam.lon == null ? "" : cam.lon;
    return `<button type="button" class="apt-card live-cam-card"
      data-ident="${App.escAttr(cam.ident)}" data-camera="${App.escAttr(cam.id)}"
      data-lat="${App.escAttr(lat)}" data-lon="${App.escAttr(lon)}"
      aria-label="Watch live camera at ${App.escAttr(airportName)}">
      <div class="ac-top"><span class="ac-icao">${App.esc(cam.ident)}</span>
        <span class="live-cam-pill"><i aria-hidden="true"></i>${App.esc(liveLabel)}</span></div>
      <div class="ac-name">${App.esc(airportName)}</div>
      <div class="live-cam-desc">${App.esc(cam.name || "Live airport camera")}</div>
      <div class="live-cam-foot"><span>${App.esc(cam.provider || "Airport camera")}</span><b>WATCH LIVE →</b></div>
    </button>`;
  }

  function wireLiveCamCards(host) {
    host.querySelectorAll(".live-cam-card").forEach(btn =>
      btn.addEventListener("click", () => openLiveCamera(btn)));
  }

  function openLiveCamera(btn) {
    const ident = btn.dataset.ident;
    if (!ident) return;
    const lat = Number(btn.dataset.lat), lon = Number(btn.dataset.lon);
    App.router.go("/radar");
    if (App.radar && App.radar.focusAirport) {
      App.radar.focusAirport({
        ident,
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
      }, btn.dataset.camera || null);
    }
  }

  async function loadLiveCameras() {
    const section = $("aptLiveCamSection");
    const host = $("aptLiveCams");
    const count = $("aptLiveCamCount");
    if (!host) return;
    try {
      const res = await fetch("/api/cameras?live=true");
      if (!res.ok) throw new Error(`cameras ${res.status}`);
      const data = await res.json();
      const groups = new Map();
      for (const cam of data.cameras || []) {
        if (!cam || cam.live !== true || !cam.ident) continue;
        const key = String(cam.ident).toUpperCase();
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(cam);
      }
      const rows = [...groups.values()].sort((a, b) =>
        String(a[0].airport_name || a[0].ident).localeCompare(
          String(b[0].airport_name || b[0].ident), undefined, { sensitivity: "base" }));
      if (!rows.length) {
        if (section) section.classList.add("hidden");
        return;
      }
      host.innerHTML = rows.map(liveCamCard).join("");
      if (count) count.textContent = String(rows.length);
      wireLiveCamCards(host);
    } catch (e) {
      if (section) section.classList.add("hidden");
    }
  }

  async function loadMoreAirports() {
    if (!moreAirports) {
      try { moreAirports = await fetch("/data/more-airports.json").then(r => r.json()); }
      catch (e) { moreAirports = { us: [], world: [] }; }
    }
    const host = $("aptMore");
    if (!host) return;
    const us = moreAirports.us || [], world = moreAirports.world || [];
    host.innerHTML = `
      <h3 class="apt-sec">More airports — United States <span class="apt-count">${us.length}</span></h3>
      <div class="apt-cards">${us.map(aptCard).join("")}</div>
      <h3 class="apt-sec">More airports — World <span class="apt-count">${world.length}</span></h3>
      <div class="apt-cards">${world.map(aptCard).join("")}</div>`;
    wireCards(host);
  }

  /* ===================== activation ===================== */
  function activate(ident) {
    active = true;
    if (!ident) {
      showDirectory();
      return;
    }
    showDashboard();
    if (ident !== currentIdent || !airport) {
      load(ident);
    } else {
      if (el.loading) el.loading.classList.add("hidden");
      if (el.content) el.content.classList.remove("hidden");
      updateLive();
      renderStatus();
      if (!layout && !layoutLoading) loadLayout(currentIdent, loadSeq);
      loadMeta(loadSeq, currentIdent);
    }
  }

  function deactivate() {
    active = false;
    loadSeq++;
    if (loadCtrl) { loadCtrl.abort(); loadCtrl = null; }
    if (metaCtrl) { metaCtrl.abort(); metaCtrl = null; }
  }

  function showDirectory() {
    currentIdent = null;
    loadSeq++;
    if (loadCtrl) { loadCtrl.abort(); loadCtrl = null; }
    if (metaCtrl) { metaCtrl.abort(); metaCtrl = null; }
    if (el.directory) el.directory.classList.remove("hidden");
    if (el.dash) el.dash.classList.add("hidden");
    document.title = "Skyward — live ATC radar";
  }

  function showDashboard() {
    if (el.directory) el.directory.classList.add("hidden");
    if (el.dash) el.dash.classList.remove("hidden");
    if (el.content) el.content.classList.add("hidden");
    if (el.error) el.error.classList.add("hidden");
    if (el.loading) el.loading.classList.remove("hidden");
  }

  function setError(message) {
    if (el.loading) el.loading.classList.add("hidden");
    if (el.content) el.content.classList.add("hidden");
    if (el.error) el.error.classList.remove("hidden");
    if (el.errorText) el.errorText.textContent = message;
  }

  function isCurrent(seq, ident) {
    return active && seq === loadSeq && ident === currentIdent;
  }

  /* ===================== load ===================== */
  async function load(ident) {
    const seq = ++loadSeq;
    currentIdent = ident;
    airport = null;
    layout = null;
    gates = [];
    layoutLoading = false;
    layoutError = null;
    ops = null;
    dash = null;
    stats = {};
    board = emptyBoard();
    opsByIcao = new Map();
    opsByCallsign = new Map();
    chatIdent = null;
    lastBoardAt = 0;
    gateFilter = "ALL";
    gateQuery = "";
    if (el.gateSearch) el.gateSearch.value = "";

    if (loadCtrl) loadCtrl.abort();
    loadCtrl = new AbortController();
    if (metaCtrl) { metaCtrl.abort(); metaCtrl = null; }

    showDashboard();
    setIdentTiles(ident);
    if (el.iata) el.iata.textContent = "";
    if (el.name) el.name.textContent = "Loading airport…";
    if (el.meta) el.meta.textContent = "Fetching live operations and airport data…";
    renderLoading(ident);

    try {
      const res = await fetch(`/api/airport/${encodeURIComponent(ident)}`, {
        signal: loadCtrl.signal,
      });
      if (!isCurrent(seq, ident)) return;
      if (!res.ok) {
        let msg = res.status === 404 ? `Airport ${ident} was not found.` : `Server error ${res.status}.`;
        try {
          const body = await res.json();
          if (body && body.detail) msg = body.detail;
        } catch (e) { /* non-JSON error */ }
        throw new Error(msg);
      }
      const ap = await res.json();
      if (!isCurrent(seq, ident)) return;

      airport = ap;
      document.title = `${ap.ident} — Skyward airport dashboard`;
      renderHeader();
      if (el.loading) el.loading.classList.add("hidden");
      if (el.content) el.content.classList.remove("hidden");
      renderStatus();

      if (App.data && App.data.setRegion) App.data.setRegion(ap.lat, ap.lon, 35);
      renderAll();

      loadLayout(ident, seq);
      loadMeta(seq, ident);
      startMetaRefresh();
    } catch (e) {
      if (!isCurrent(seq, ident)) return;
      setError(`Could not load ${ident}: ${(e && e.message) || e}`);
    }
  }

  function renderLoading(ident) {
    if (el.loading) {
      el.loading.innerHTML = `
        <div class="apt-loading-copy">
          <span class="apt-loading-code">${App.esc(ident)}</span>
          <span class="apt-loading-label">Loading airport operations…</span>
        </div>
        <div class="apt-skeleton">
          <i></i><i></i><i></i><i></i><i></i><i></i>
        </div>`;
    }
  }

  let metaTimer = null;
  function startMetaRefresh() {
    if (metaTimer) clearInterval(metaTimer);
    metaTimer = setInterval(() => {
      if (active && currentIdent) loadMeta(loadSeq, currentIdent);
    }, META_REFRESH_MS);
  }

  async function loadLayout(ident, seq) {
    layoutLoading = true;
    layoutError = null;
    renderGates();
    try {
      const res = await fetch(`/api/airport/${encodeURIComponent(ident)}/layout`, {
        signal: loadCtrl ? loadCtrl.signal : undefined,
      });
      if (!isCurrent(seq, ident)) return;
      if (!res.ok) throw new Error(`layout ${res.status}`);
      const lay = await res.json();
      if (!isCurrent(seq, ident)) return;
      layout = lay || {};
      gates = dedupeGates(layout.gates || []);
      layoutLoading = false;
      layoutError = layout.error || null;
      renderGates();
      updateLive();
    } catch (e) {
      if (!isCurrent(seq, ident)) return;
      layoutLoading = false;
      layoutError = (e && e.message) || "layout unavailable";
      renderGates();
    }
  }

  async function loadMeta(seq, ident) {
    if (!isCurrent(seq, ident)) return;
    if (metaCtrl) metaCtrl.abort();
    metaCtrl = new AbortController();
    const signal = metaCtrl.signal;
    const encoded = encodeURIComponent(ident);

    // Weather/status is a small cached request; the departures board enriches
    // airframes and routes and can be slower. Apply each as it lands so the
    // weather card never waits behind enrichment.
    const refreshVisible = () => {
      if (!isCurrent(seq, ident)) return;
      lastBoardAt = Date.now();
      updateLive();
      renderWeather();
      renderDelays();
      renderStatsOnly();
    };

    const opsPromise = fetch(`/api/airport/${encoded}/ops`, { signal })
      .then(r => r.ok ? r.json() : null)
      .then(result => {
        if (!isCurrent(seq, ident) || !result) return;
        ops = result;
        indexOps(ops);
        if (ops.stats) stats = ops.stats;
        refreshVisible();
      })
      .catch(() => null);
    const dashPromise = fetch(`/api/airport/${encoded}/dashboard`, { signal })
      .then(r => r.ok ? r.json() : null)
      .then(result => {
        if (!isCurrent(seq, ident) || !result) return;
        dash = result;
        if (dash.stats) stats = dash.stats;
        refreshVisible();
      })
      .catch(() => null);

    await Promise.all([opsPromise, dashPromise]);
  }

  function indexOps(payload) {
    opsByIcao = new Map();
    opsByCallsign = new Map();
    for (const row of (payload && payload.departures) || []) {
      if (!row) continue;
      if (row.icao24) opsByIcao.set(String(row.icao24).toLowerCase(), row);
      const cs = normCallsign(row.callsign);
      if (cs) opsByCallsign.set(cs, row);
    }
  }

  /* ===================== header / status ===================== */
  // Each letter of the ICAO code sits in its own big rounded tile.
  function setIdentTiles(ident) {
    if (!el.ident) return;
    const code = String(ident || "—").toUpperCase();
    el.ident.innerHTML = code.split("").map(ch => `<span class="apt-tile">${App.esc(ch)}</span>`).join("");
    el.ident.setAttribute("aria-label", code);
  }

  function renderHeader() {
    if (!airport) return;
    setIdentTiles(airport.ident || "—");
    if (el.iata) el.iata.textContent = airport.iata || "";
    if (el.name) el.name.textContent = airport.name || airport.ident || "Airport";
    if (el.meta) {
      const bits = [
        airport.municipality,
        airport.country,
        airport.elevation_ft != null ? `${Math.round(airport.elevation_ft).toLocaleString()} ft` : null,
        `${(airport.runways || []).length} runway${(airport.runways || []).length === 1 ? "" : "s"}`,
      ].filter(Boolean);
      el.meta.textContent = bits.join(" · ");
    }
    renderStatus();
  }

  function renderStatus() {
    if (!currentIdent) return;
    const meta = (App.data && App.data.meta) || {};
    const age = meta.age;
    if (el.liveText) {
      el.liveText.textContent = age != null ? `LIVE · data ${formatAge(age)}` : "LIVE";
      const stale = age != null && age > 45;
      el.liveText.classList.toggle("stale", stale);
      el.liveText.parentElement.classList.toggle("stale", stale);
    }
    if (el.updated) {
      const localAge = lastBoardAt ? Math.max(0, Math.round((Date.now() - lastBoardAt) / 1000)) : null;
      el.updated.textContent = localAge != null ? `Board updated ${formatAge(localAge)}` : "Waiting for traffic…";
    }
    if (el.footerUpdated) {
      el.footerUpdated.textContent = lastBoardAt
        ? `Updated ${formatAge(Math.max(0, Math.round((Date.now() - lastBoardAt) / 1000)))}`
        : "Waiting for live traffic";
    }
    if (el.source) {
      el.source.textContent = meta.source || (meta.world ? "Worldwide ADS-B" : "ADS-B live");
    }
  }

  function formatAge(secs) {
    if (secs == null) return "—";
    const s = Math.max(0, Math.round(Number(secs)));
    if (s < 2) return "just now";
    if (s < 60) return `${s}s ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    return `${Math.round(m / 60)}h ago`;
  }

  function fmtTime(value) {
    if (!value) return "—";
    const d = new Date(value);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function fmtNumber(value, digits = 0) {
    const n = Number(value);
    if (!isFinite(n)) return "—";
    return n.toLocaleString([], { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  }

  function fmtAlt(ft) {
    return ft == null ? "—" : `${fmtNumber(ft)} ft`;
  }

  function fmtSpeed(kt) {
    return kt == null ? "—" : `${fmtNumber(kt)} kt`;
  }

  /* ===================== board classification ===================== */
  function nmBetween(lat1, lon1, lat2, lon2) {
    const cos = Math.cos(((lat1 + lat2) / 2) * Math.PI / 180) || 1;
    return Math.hypot((lon2 - lon1) * 60 * cos, (lat2 - lat1) * 60);
  }

  function altitudeFt(a) {
    const m = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
    return m == null ? null : m * 3.28084;
  }

  function speedKt(a) {
    return a.velocity == null ? null : a.velocity * 1.94384;
  }

  function verticalFpm(a) {
    return a.vertical_rate == null ? null : a.vertical_rate * 196.8504;
  }

  function normCallsign(value) {
    return String(value || "").trim().toUpperCase();
  }

  function dedupeGates(raw) {
    const byKey = new Map();
    for (const g of raw || []) {
      if (!g || g.lat == null || g.lon == null) continue;
      const ref = String(g.ref || "").trim();
      const key = ref ? ref.toUpperCase() : `${Number(g.lat).toFixed(5)},${Number(g.lon).toFixed(5)}`;
      const prev = byKey.get(key);
      // A real gate beats a parking_position duplicate at the same ref.
      if (!prev || (g.kind === "gate" && prev.kind !== "gate")) {
        const group = gateGroup(g, ref);
        byKey.set(key, { ...g, ref, key, group });
      }
    }
    return [...byKey.values()].sort((a, b) =>
      naturalCompare(a.group, b.group) || naturalCompare(a.ref || "", b.ref || ""));
  }

  function gateGroup(gate, ref) {
    if (gate.terminal != null && String(gate.terminal).trim()) {
      return String(gate.terminal).trim().toUpperCase();
    }
    const letters = (ref.match(/^[A-Za-z]+/) || [""])[0].toUpperCase();
    if (letters) return letters[0];
    return ref ? "Gates" : "Other";
  }

  function naturalCompare(a, b) {
    return String(a).localeCompare(String(b), undefined, {
      numeric: true, sensitivity: "base",
    });
  }

  function nearestGate(lat, lon) {
    let best = null;
    let bestD = GATE_NM;
    for (const gate of gates) {
      const d = nmBetween(lat, lon, gate.lat, gate.lon);
      if (d < bestD) { bestD = d; best = gate; }
    }
    return best ? { gate: best, distance: bestD } : null;
  }

  function buildBoard() {
    const result = emptyBoard();
    if (!airport) return result;
    const contacts = (App.data && App.data.aircraft) || [];
    const groundCandidates = [];

    for (const a of contacts) {
      if (a.lat == null || a.lon == null) continue;
      const d = nmBetween(airport.lat, airport.lon, a.lat, a.lon);
      const alt = altitudeFt(a);
      const speed = speedKt(a);
      const vr = verticalFpm(a);

      if (a.on_ground && d <= GROUND_NM) {
        const row = { a, d, alt, speed, vr, kind: "ground" };
        result.ground.push(row);
        const near = speed != null && speed > TAXI_KT ? null : nearestGate(a.lat, a.lon);
        if (near) {
          row.gate = near.gate;
          row.gateDist = near.distance;
          groundCandidates.push(row);
        } else if (speed != null && speed > RUNWAY_KT) {
          row.surface = "RUNWAY";
          result.taxiing.push(row);
        } else if (speed != null && speed > TAXI_KT) {
          result.taxiing.push(row);
        } else {
          result.parked.push(row);
        }
        continue;
      }

      if (a.on_ground) continue;   // ground traffic away from this field
      if (d > APPROACH_NM) continue;

      const descending = vr == null || vr < -60;
      const climbing = vr != null && vr > 30;
      if (d > 0.5 && alt != null && alt < 3600 && (descending || (d < 8 && alt < 1500))) {
        result.inbound.push({ a, d, alt, speed, vr, kind: "inbound" });
      } else if (d <= DEPARTURE_NM && alt != null && alt < 3800 && climbing) {
        result.departing.push({ a, d, alt, speed, vr, kind: "departing" });
      }
    }

    // One aircraft per gate: the closest parked contact wins. Any other
    // aircraft near that stand remains visible in the unassigned list.
    const byGate = new Map();
    for (const row of groundCandidates) {
      const key = row.gate.key;
      const prev = byGate.get(key);
      if (!prev || row.gateDist < prev.gateDist) byGate.set(key, row);
    }
    const assigned = new Set(byGate.values());
    for (const row of groundCandidates) {
      if (assigned.has(row)) {
        row.kind = "atGate";
        result.atGate.push(row);
        result.occupants.set(row.gate.key, row);
      } else {
        result.parked.push(row);
      }
    }

    result.inbound.sort((a, b) => a.d - b.d || naturalCompare(a.a.callsign || "", b.a.callsign || ""));
    result.departing.sort((a, b) => a.d - b.d || naturalCompare(a.a.callsign || "", b.a.callsign || ""));
    result.taxiing.sort((a, b) => (b.speed || 0) - (a.speed || 0));
    result.atGate.sort((a, b) => naturalCompare(a.gate.ref || "", b.gate.ref || ""));
    result.parked.sort((a, b) => naturalCompare(a.a.callsign || "", b.a.callsign || ""));
    return result;
  }

  function updateLive() {
    if (!airport) return;
    board = buildBoard();
    lastBoardAt = Date.now();
    renderKPIs();
    renderTraffic();
    renderGates();
    renderStatus();
  }

  function renderAll() {
    if (!airport) return;
    renderHeader();
    updateLive();
    renderWeather();
    renderDelays();
    renderInfo();
    renderStatsOnly();
  }

  /* ===================== KPI ===================== */
  function renderKPIs() {
    if (!el.metrics) return;
    const tracked = stats || {};
    const items = [
      { label: "INBOUND", value: board.inbound.length, note: "approach" },
      { label: "TAXIING", value: board.taxiing.length, note: "surface" },
      { label: "AT GATES", value: board.atGate.length, note: "inferred" },
      { label: "DEPARTING", value: board.departing.length, note: "climbing" },
      { label: "ON GROUND", value: board.ground.length, note: "observed" },
      {
        label: "TRACKED TODAY",
        value: `${tracked.takeoffs || 0} / ${tracked.landings || 0}`,
        note: "takeoffs / landings",
        wide: true,
      },
    ];
    el.metrics.innerHTML = items.map(item => `
      <div class="apt-kpi${item.wide ? " wide" : ""}">
        <span>${item.label}</span>
        <b>${item.value}</b>
        <small>${item.note}</small>
      </div>`).join("");
    if (el.trafficSub) {
      el.trafficSub.textContent = `${board.inbound.length + board.taxiing.length + board.departing.length + board.atGate.length + board.parked.length} observed contacts`;
    }
    renderStatsOnly();
  }

  function renderStatsOnly() {
    if (!el.metrics || !airport) return;
    const value = metricsTrackedElement();
    if (!value) return;
    const tracked = stats || {};
    value.textContent = `${tracked.takeoffs || 0} / ${tracked.landings || 0}`;
  }

  function metricsTrackedElement() {
    return el.metrics.querySelector(".apt-kpi.wide b");
  }

  /* ===================== traffic ===================== */
  function metaFor(a) {
    const icao = String(a.icao24 || "").toLowerCase();
    const row = opsByIcao.get(icao) || opsByCallsign.get(normCallsign(a.callsign)) || null;
    return row || {};
  }

  function destText(row) {
    const dest = row && row.dest;
    if (!dest) return "";
    return [dest.iata || dest.ident, dest.city || dest.name].filter(Boolean).join(" · ");
  }

  function flightRow(row, section) {
    const a = row.a;
    const cs = normCallsign(a.callsign) || String(a.icao24 || "UNKNOWN").toUpperCase();
    const info = metaFor(a);
    const bits = [info.type, info.registration, info.operator].filter(Boolean);
    const dest = destText(info);
    let primary = "";
    let secondary = "";
    if (section === "inbound") {
      primary = fmtAlt(row.alt);
      secondary = `${fmtNumber(row.d)} nm${row.speed != null ? ` · ${fmtSpeed(row.speed)}` : ""}`;
    } else if (section === "departing") {
      primary = fmtAlt(row.alt);
      secondary = `${fmtNumber(row.d)} nm${row.speed != null ? ` · ${fmtSpeed(row.speed)}` : ""}`;
    } else if (section === "atGate") {
      primary = `GATE ${row.gate.ref || "—"}`;
      secondary = `${fmtSpeed(row.speed)} · observed`;
    } else if (section === "taxiing") {
      primary = fmtSpeed(row.speed);
      secondary = row.surface === "RUNWAY" ? "RUNWAY MOVEMENT" : `${fmtNumber(row.d)} nm · TAXI`;
    } else {
      primary = "ON GROUND";
      secondary = `${fmtNumber(row.d)} nm · no gate match`;
    }
    const metaLine = bits.length ? bits.join(" · ") : (section === "atGate" ? "Aircraft details pending" : "Live ADS-B contact");
    const destLine = dest ? ` <span class="apt-flight-dest">→ ${App.esc(dest)}</span>` : "";
    return `<div class="apt-flight" data-icao="${App.escAttr(a.icao24 || "")}">
      <div class="apt-flight-main">
        <div class="apt-flight-top"><span class="apt-flight-cs">${App.esc(cs)}</span>${info.type ? `<span class="apt-flight-type">${App.esc(info.type)}</span>` : ""}</div>
        <div class="apt-flight-sub">${App.esc(metaLine)}${destLine}</div>
      </div>
      <div class="apt-flight-side"><b>${App.esc(primary)}</b><span>${App.esc(secondary)}</span></div>
    </div>`;
  }

  function trafficSection(title, note, rows, section, emptyText) {
    const body = rows.length
      ? rows.map(row => flightRow(row, section)).join("")
      : `<div class="apt-empty-line">${App.esc(emptyText)}</div>`;
    return `<section class="apt-traffic-group">
      <header class="apt-traffic-head">
        <h3>${App.esc(title)} <span class="apt-count">${rows.length}</span></h3>
        <span>${App.esc(note)}</span>
      </header>
      <div class="apt-flights">${body}</div>
    </section>`;
  }

  function renderTraffic() {
    if (!el.traffic) return;
    const sections = [
      trafficSection("INBOUND / LANDING", "within 30 nm · low & descending", board.inbound,
        "inbound", "No approaching traffic visible right now."),
      trafficSection("TAXIING / SURFACE", "ground movement near the field", board.taxiing,
        "taxiing", "No taxiing traffic visible right now."),
      trafficSection("DEPARTING", "within 12 nm · climbing", board.departing,
        "departing", "No departing traffic visible right now."),
    ];
    if (gates.length) {
      sections.splice(1, 0, trafficSection("AT GATES", "nearest mapped stand · inferred", board.atGate,
        "atGate", "No parked aircraft matched a mapped gate."));
    }
    sections.push(trafficSection("PARKED / UNASSIGNED", "ground contacts without a gate match", board.parked,
      "parked", "No unassigned ground contacts."));
    el.traffic.innerHTML = sections.join("");
    if (el.trafficSub) {
      const total = board.inbound.length + board.taxiing.length + board.departing.length
        + board.atGate.length + board.parked.length;
      el.trafficSub.textContent = `${total} observed contacts`;
    }
  }

  /* ===================== gates ===================== */
  function renderGateFilters() {
    if (!el.gateFilters) return;
    const groups = [...new Set(gates.map(g => g.group))].sort(naturalCompare);
    const buttons = [{ key: "ALL", label: "ALL" }, ...groups.map(g => ({ key: g, label: g }))];
    el.gateFilters.innerHTML = buttons.map(b => `
      <button type="button" class="${gateFilter === b.key ? "active" : ""}" data-gate-group="${App.escAttr(b.key)}">${App.esc(b.label)}</button>`).join("");
    if (el.gateSub) {
      el.gateSub.textContent = gates.length
        ? `${gates.length} mapped gates · ${board.atGate.length} occupied`
        : "gate layout";
    }
  }

  function renderGates() {
    if (!el.gates) return;
    renderGateFilters();
    if (layoutLoading && !gates.length) {
      el.gates.innerHTML = `<div class="apt-empty-line">Loading gate positions from OpenStreetMap…</div>`;
      return;
    }
    if (!gates.length) {
      const msg = layoutError
        ? `Gate positions unavailable for this field (${layoutError}).`
        : "No gate positions are mapped for this field in OpenStreetMap.";
      el.gates.innerHTML = `<div class="apt-empty-line">${App.esc(msg)}</div>`;
      return;
    }

    const filtered = gates.filter(g => {
      if (gateFilter !== "ALL" && g.group !== gateFilter) return false;
      if (!gateQuery) return true;
      const occupant = board.occupants.get(g.key);
      const hay = `${g.ref || ""} ${g.group || ""} ${occupant ? occupant.a.callsign || "" : ""}`.toLowerCase();
      return hay.includes(gateQuery);
    });

    if (!filtered.length) {
      el.gates.innerHTML = `<div class="apt-empty-line">No gates match “${App.esc(gateQuery || gateFilter)}”.</div>`;
      return;
    }

    const groups = new Map();
    for (const g of filtered) {
      if (!groups.has(g.group)) groups.set(g.group, []);
      groups.get(g.group).push(g);
    }
    el.gates.innerHTML = [...groups.entries()].map(([group, list]) => `
      <section class="apt-gate-group">
        <div class="apt-gate-group-head"><h4>${App.esc(group)}</h4><span>${list.length} gate${list.length === 1 ? "" : "s"} · ${list.filter(g => board.occupants.has(g.key)).length} occupied</span></div>
        <div class="apt-gate-grid">
          ${list.map(g => gateTile(g)).join("")}
        </div>
      </section>`).join("");
  }

  function gateTile(gate) {
    const occupied = board.occupants.get(gate.key);
    const cs = occupied ? (normCallsign(occupied.a.callsign) || String(occupied.a.icao24 || "").toUpperCase()) : "";
    const meta = occupied ? `${fmtSpeed(occupied.speed)} · observed` : "open";
    return `<div class="apt-gate${occupied ? " occupied" : ""}" data-gate="${App.escAttr(gate.ref || "")}">
      <div class="apt-gate-top"><span class="apt-gate-ref">${App.esc(gate.ref || "—")}</span><i aria-hidden="true"></i></div>
      <div class="apt-gate-plane">${occupied ? App.esc(cs) : "—"}</div>
      <div class="apt-gate-meta">${App.esc(meta)}</div>
    </div>`;
  }

  /* ===================== weather ===================== */
  function weatherCategoryClass(category) {
    const c = String(category || "").toUpperCase();
    return c === "VFR" ? "vfr" : c === "MVFR" ? "mvfr" : c === "IFR" ? "ifr" : c === "LIFR" ? "lifr" : "";
  }

  function renderWeather() {
    if (!el.weather) return;
    if (!dash) {
      el.weather.innerHTML = `<div class="apt-empty-line">Loading weather…</div>`;
      return;
    }
    const w = dash.weather;
    if (!w || !w.available) {
      const reason = (w && w.reason) || "No weather report is available for this airport.";
      if (el.wxSub) el.wxSub.textContent = (w && w.station) || "NO METAR";
      el.weather.innerHTML = `<div class="apt-weather-empty">
        <div class="apt-weather-empty-icon">☁</div>
        <b>Weather unavailable</b>
        <span>${App.esc(reason)}</span>
        <small>${App.esc((w && w.station) || "")}</small>
      </div>`;
      return;
    }
    if (el.wxSub) el.wxSub.textContent = w.station || "METAR";
    const cat = String(w.flight_category || "").toUpperCase();
    const catCls = weatherCategoryClass(cat);
    const clouds = (w.clouds || []).length
      ? w.clouds.map(c => `${c.cover} ${fmtNumber(c.base_ft)} ft`).join(" · ")
      : "No significant cloud";
    const tempC = w.temperature_c != null && isFinite(Number(w.temperature_c)) ? Number(w.temperature_c) : null;
    const tempF = tempC != null ? Math.round(tempC * 9 / 5 + 32) : null;
    const condition = wxCondition(w);
    const gusts = w.wind_gust_kt ? fmtNumber(w.wind_gust_kt) : null;
    const dirText = w.wind_dir == null
      ? (w.wind_speed_kt ? "Variable direction" : "Calm")
      : `From the ${compass16(Number(w.wind_dir))}`;
    const windSub = `${dirText}${gusts ? ` · gusts ${gusts} kt` : ""}`;
    // METAR visibility can arrive as "10+" (more than 10 SM) — parse the number
    // for the description but show the real report.
    const visRaw = w.visibility_sm != null ? String(w.visibility_sm).trim() : "";
    const visParsed = visRaw ? parseFloat(visRaw) : NaN;
    const vis = isFinite(visParsed) ? visParsed : null;
    const visLabel = vis == null ? "" : (visRaw.endsWith("+") ? visRaw : fmtNumber(vis));
    const visText = vis == null ? "No visibility report"
      : vis >= 10 ? "Clear view" : vis >= 6 ? "Good visibility"
      : vis >= 3 ? "Moderate visibility" : vis >= 1 ? "Low visibility" : "Very low visibility";
    const catText = ({ VFR: "Clear for visual flying", MVFR: "Marginal visual conditions", IFR: "Instrument conditions", LIFR: "Low instrument conditions" })[cat] || "Flight category";
    const taf = w.taf;
    const periods = taf && taf.periods && taf.periods.length
      ? `<div class="apt-taf-periods">${taf.periods.slice(0, 4).map(p => `
          <div class="apt-taf-period">
            <span>${App.esc(fmtTime(p.from))}–${App.esc(fmtTime(p.to))}</span>
            <b>${App.esc(p.wind_speed_kt != null ? `${fmtNumber(p.wind_speed_kt)} kt` : "—")}</b>
            <small>${App.esc(p.visibility_sm != null ? `${p.visibility_sm} SM` : "")}${p.weather ? ` · ${App.esc(p.weather)}` : ""}</small>
          </div>`).join("")}</div>`
      : "";
    const tafBlock = taf && taf.raw
      ? `<details class="apt-raw"><summary>TAF forecast${taf.valid_from ? ` · ${App.esc(fmtTime(taf.valid_from))}` : ""}</summary>
          <code>${App.esc(taf.raw)}</code>${periods}</details>`
      : "";
    el.weather.innerHTML = `
      <div class="wx-hero">
        <div class="wx-temp">${tempF != null ? `${tempF}°` : "—"}</div>
        <div class="wx-hero-copy">
          <b>${App.esc(condition)}</b>
          <span>${tempC != null ? `${fmtNumber(tempC, 1)}°C` : ""}${w.dewpoint_c != null ? ` · dew ${fmtNumber(w.dewpoint_c, 1)}°C` : ""}</span>
        </div>
        <span class="apt-wx-cat ${catCls}">${App.esc(cat || "WX")}</span>
      </div>
      <div class="wx-cards">
        <div class="wx-card wx-wind-card">
          <span class="wx-label">Wind</span>
          ${windCompass(w.wind_dir, w.wind_speed_kt)}
          <small class="wx-sub">${App.esc(windSub)}</small>
        </div>
        <div class="wx-card">
          <span class="wx-label">Visibility</span>
          <b class="wx-big">${visLabel ? `${App.esc(visLabel)} <small>mi</small>` : "—"}</b>
          <small class="wx-sub">${App.esc(visText)}</small>
        </div>
        <div class="wx-card">
          <span class="wx-label">Pressure</span>
          <b class="wx-big">${w.altimeter_inhg != null ? w.altimeter_inhg.toFixed(2) : "—"}${w.altimeter_inhg != null ? " <small>inHg</small>" : ""}</b>
          <small class="wx-sub">Altimeter setting</small>
        </div>
        <div class="wx-card">
          <span class="wx-label">Flight rules</span>
          <b class="wx-big ${catCls ? `wx-cat-${catCls}` : ""}">${App.esc(cat || "—")}</b>
          <small class="wx-sub">${App.esc(catText)}</small>
        </div>
      </div>
      <div class="wx-meta-row">
        <div><span>CEILING</span><b>${w.ceiling_ft != null ? `${fmtNumber(w.ceiling_ft)} ft` : "Unlimited"}</b></div>
        <div><span>CLOUDS</span><b>${App.esc(clouds)}</b></div>
        <div><span>OBSERVED</span><b>${App.esc(fmtTime(w.observed_at))}${w.stale ? " · cached" : ""}</b></div>
      </div>
      <details class="apt-raw"><summary>Raw METAR</summary><code>${App.esc(w.raw || "—")}</code></details>
      ${tafBlock}
      <div class="apt-wx-source">${App.esc(w.source || "AviationWeather.gov")} · station ${App.esc(w.station || "—")}</div>`;
    if (el.wxSub) el.wxSub.textContent = w.station || "METAR";
  }

  function compass16(deg) {
    const names = ["north", "NNE", "NE", "ENE", "east", "ESE", "SE", "SSE", "south", "SSW", "SW", "WSW", "west", "WNW", "NW", "NNW"];
    const d = ((deg % 360) + 360) % 360;
    return names[Math.round(d / 22.5) % 16];
  }

  function wxCondition(w) {
    const raw = String(w.weather || "").trim();
    if (raw) {
      const map = {
        "-RA": "Light rain", "RA": "Rain", "+RA": "Heavy rain",
        "-SHRA": "Light rain showers", "SHRA": "Rain showers", "+SHRA": "Heavy rain showers",
        "-SN": "Light snow", "SN": "Snow", "+SN": "Heavy snow",
        "-TSRA": "Thunderstorms, light rain", "TSRA": "Thunderstorms, rain", "+TSRA": "Thunderstorms, heavy rain",
        "BR": "Mist", "FG": "Fog", "HZ": "Haze", "DZ": "Drizzle", "-DZ": "Light drizzle",
        "-FZRA": "Freezing rain", "FZRA": "Freezing rain", "FZDZ": "Freezing drizzle",
      };
      return map[raw.toUpperCase()] || raw.toUpperCase();
    }
    const cover = String(((w.clouds || [])[0] || {}).cover || "").toUpperCase();
    return ({ CLR: "Clear skies", SKC: "Clear skies", NSC: "Clear skies", NCD: "Clear skies",
      FEW: "Mostly clear", SCT: "Partly cloudy", BKN: "Mostly cloudy", OVC: "Overcast" })[cover] || "—";
  }

  // Wind compass dial: N/E/S/W marks, an arrow on the side the wind comes
  // from, and the speed in the centre — the FlightDeck-style card.
  function windCompass(dir, speed) {
    const hasDir = dir != null && isFinite(Number(dir));
    const rot = hasDir ? Number(dir) : 0;
    const value = speed != null && isFinite(Number(speed)) ? fmtNumber(Number(speed)) : "—";
    return `<div class="wx-dial" aria-hidden="true"><svg viewBox="0 0 120 120">
      <circle cx="60" cy="60" r="54" class="wx-dial-ring"/>
      <circle cx="60" cy="60" r="40" class="wx-dial-inner"/>
      ${[0, 45, 90, 135, 180, 225, 270, 315].map(a => `<line x1="60" y1="7" x2="60" y2="12" class="wx-dial-tick" transform="rotate(${a} 60 60)"/>`).join("")}
      <text x="60" y="25" text-anchor="middle" class="wx-dial-card">N</text>
      <text x="103" y="64" text-anchor="middle" class="wx-dial-card">E</text>
      <text x="60" y="107" text-anchor="middle" class="wx-dial-card">S</text>
      <text x="17" y="64" text-anchor="middle" class="wx-dial-card">W</text>
      <g transform="rotate(${rot} 60 60)"><path d="M60 31 L64.5 43 L60 40.5 L55.5 43 Z" class="wx-dial-arrow"/></g>
      <text x="60" y="63" text-anchor="middle" class="wx-dial-val">${App.esc(value)}</text>
      <text x="60" y="76" text-anchor="middle" class="wx-dial-unit">kt</text>
    </svg></div>`;
  }

  /* ===================== FAA delays ===================== */
  function delayKind(kind) {
    return ({
      ground_delay: "GROUND DELAY",
      ground_stop: "GROUND STOP",
      closure: "CLOSURE",
      delay: "DELAY",
    })[kind] || String(kind || "ADVISORY").replace(/_/g, " ").toUpperCase();
  }

  function renderDelays() {
    if (!el.delays) return;
    if (!dash) {
      el.delays.innerHTML = `<div class="apt-empty-line">Loading FAA status…</div>`;
      return;
    }
    const faa = dash.faa || {};
    if (el.delaySub) el.delaySub.textContent = faa.updated ? `NAS · ${faa.updated}` : "NAS · US only";
    if (faa.us_only) {
      el.delays.innerHTML = `<div class="apt-delay-note">
        <b>FAA delay data covers US airports only.</b>
        <span>Weather above is local to this field. No worldwide delay feed is available.</span>
      </div>`;
      return;
    }
    const alerts = faa.alerts || [];
    const error = !faa.available
      ? `<div class="apt-delay-warning">${App.esc((faa.errors || [])[0] || "FAA status is temporarily unavailable.")}</div>`
      : "";
    if (!alerts.length) {
      el.delays.innerHTML = `${error}<div class="apt-delay-note">
        <b>No active FAA advisories for this airport.</b>
        <span>${faa.updated ? `NAS status last checked ${App.esc(faa.updated)}.` : "NAS status has not reported an update."}</span>
      </div>`;
      return;
    }
    el.delays.innerHTML = `${error}<div class="apt-delay-list">${alerts.map(a => `
      <div class="apt-delay-row">
        <span class="apt-delay-kind">${App.esc(delayKind(a.kind))}</span>
        <b>${App.esc(a.reason || "FAA advisory")}</b>
        <small>${App.esc(a.detail || "")}</small>
      </div>`).join("")}</div>
      <div class="apt-delay-source">${faa.stale ? "Cached FAA NAS status" : "FAA NAS status"}${faa.updated ? ` · ${App.esc(faa.updated)}` : ""}</div>`;
  }

  /* ===================== info / audio / chat ===================== */
  function renderInfo() {
    if (!airport || !el.info) return;
    const runways = (airport.runways || []);
    const rows = runways.length
      ? runways.slice(0, 8).map(r => `<div class="rw-row">
          <span>${App.esc(r.le_ident || "—")}/${App.esc(r.he_ident || "—")}</span>
          <span class="dim">${r.length_ft ? `${Math.round(r.length_ft).toLocaleString()} ft · ` : ""}${App.esc(String(r.surface || "").toUpperCase() || "surface unknown")}</span>
        </div>`).join("")
      : `<div class="apt-empty-line">No runway data for this field.</div>`;
    el.info.innerHTML = `
      <div class="apt-info-grid">
        <div><span>FIELD</span><b>${App.esc(airport.ident || "—")}</b></div>
        <div><span>ELEVATION</span><b>${airport.elevation_ft != null ? `${Math.round(airport.elevation_ft).toLocaleString()} ft` : "—"}</b></div>
        <div><span>LOCATION</span><b>${App.esc([airport.municipality, airport.country].filter(Boolean).join(", ") || "—")}</b></div>
      </div>
      <div class="apt-info-runways"><span class="apt-info-label">RUNWAYS</span>${rows}</div>`;

    const feeds = airport.feeds || [];
    if (el.feeds) {
      el.feeds.innerHTML = feeds.length
        ? `<div class="feeds">${feeds.map(f =>
          `<button class="feed-btn" type="button" data-id="${App.escAttr(f.id)}" data-label="${App.escAttr(f.label)}">▶ ${App.esc(f.label)}</button>`).join("")}</div>`
        : `<div class="apt-empty-line">No LiveATC feed catalogued for this field.</div>`;
    }
    if (el.chat && chatIdent !== airport.ident) {
      chatIdent = airport.ident;
      if (window.SKYWARD_BUILTIN) {
        el.chat.innerHTML = `<div class="apt-empty-line">Ask-the-AI is available in live mode.</div>`;
      } else if (App.chat) {
        App.chat.mount(el.chat, airport);
      }
    }
  }

  return { init, activate, deactivate };
})();
