/* airportview.js — green ATC-chart ground diagram from OSM aeroway geometry,
   with live on-ground traffic overlaid. */
window.App = window.App || {};

App.airportview = (function () {
  let canvas, ctx, dpr = 1;
  let active = false, raf = null;
  let layout = null, airport = null;
  let proj = null;              // projection params
  let staticCanvas = null;      // cached diagram
  let currentIdent = null;
  let view = { zoom: 1, tx: 0, ty: 0 };
  let dragging = false, lastX = 0, lastY = 0, moved = false;
  let runwayIndex = [];    // [{idents:["13R","31L"], ptsBase:[[x,y],...]}] for runway-mention flash
  const flashing = new Map();   // idents-key -> expiry ms
  let acBlips = [];        // [{icao, x, y}] this frame's traffic, for click hit-testing

  const US = [
    { icao: "KATL", iata: "ATL", name: "Atlanta Hartsfield-Jackson", city: "Atlanta", flag: "🇺🇸" },
    { icao: "KLAX", iata: "LAX", name: "Los Angeles Intl", city: "Los Angeles", flag: "🇺🇸" },
    { icao: "KORD", iata: "ORD", name: "Chicago O'Hare", city: "Chicago", flag: "🇺🇸" },
    { icao: "KDFW", iata: "DFW", name: "Dallas/Fort Worth", city: "Dallas", flag: "🇺🇸" },
    { icao: "KDEN", iata: "DEN", name: "Denver Intl", city: "Denver", flag: "🇺🇸" },
    { icao: "KJFK", iata: "JFK", name: "New York JFK", city: "New York", flag: "🇺🇸" },
    { icao: "KSFO", iata: "SFO", name: "San Francisco Intl", city: "San Francisco", flag: "🇺🇸" },
    { icao: "KLAS", iata: "LAS", name: "Las Vegas Harry Reid", city: "Las Vegas", flag: "🇺🇸" },
    { icao: "KSEA", iata: "SEA", name: "Seattle-Tacoma", city: "Seattle", flag: "🇺🇸" },
    { icao: "KMIA", iata: "MIA", name: "Miami Intl", city: "Miami", flag: "🇺🇸" },
    { icao: "KMCO", iata: "MCO", name: "Orlando Intl", city: "Orlando", flag: "🇺🇸" },
    { icao: "KCLT", iata: "CLT", name: "Charlotte Douglas", city: "Charlotte", flag: "🇺🇸" },
    { icao: "KEWR", iata: "EWR", name: "Newark Liberty", city: "Newark", flag: "🇺🇸" },
    { icao: "KPHX", iata: "PHX", name: "Phoenix Sky Harbor", city: "Phoenix", flag: "🇺🇸" },
    { icao: "KIAH", iata: "IAH", name: "Houston Bush", city: "Houston", flag: "🇺🇸" },
    { icao: "KBOS", iata: "BOS", name: "Boston Logan", city: "Boston", flag: "🇺🇸" },
  ];
  const WORLD = [
    { icao: "EGLL", iata: "LHR", name: "London Heathrow", city: "London", flag: "🇬🇧" },
    { icao: "LFPG", iata: "CDG", name: "Paris Charles de Gaulle", city: "Paris", flag: "🇫🇷" },
    { icao: "EHAM", iata: "AMS", name: "Amsterdam Schiphol", city: "Amsterdam", flag: "🇳🇱" },
    { icao: "EDDF", iata: "FRA", name: "Frankfurt", city: "Frankfurt", flag: "🇩🇪" },
    { icao: "LEMD", iata: "MAD", name: "Madrid Barajas", city: "Madrid", flag: "🇪🇸" },
    { icao: "LTFM", iata: "IST", name: "Istanbul", city: "Istanbul", flag: "🇹🇷" },
    { icao: "OMDB", iata: "DXB", name: "Dubai Intl", city: "Dubai", flag: "🇦🇪" },
    { icao: "RJTT", iata: "HND", name: "Tokyo Haneda", city: "Tokyo", flag: "🇯🇵" },
    { icao: "VHHH", iata: "HKG", name: "Hong Kong Intl", city: "Hong Kong", flag: "🇭🇰" },
    { icao: "WSSS", iata: "SIN", name: "Singapore Changi", city: "Singapore", flag: "🇸🇬" },
    { icao: "YSSY", iata: "SYD", name: "Sydney Kingsford Smith", city: "Sydney", flag: "🇦🇺" },
    { icao: "CYYZ", iata: "YYZ", name: "Toronto Pearson", city: "Toronto", flag: "🇨🇦" },
  ];

  function init() {
    canvas = document.getElementById("airportCanvas");
    ctx = canvas.getContext("2d");
    window.addEventListener("resize", () => { if (active && layout) { buildStatic(); resetView(); } });
    renderLanding();

    // zoom (wheel, toward cursor) + pan (drag)
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("mousedown", e => { dragging = true; moved = false; lastX = e.clientX; lastY = e.clientY; canvas.style.cursor = "grabbing"; });
    window.addEventListener("mousemove", e => {
      if (!dragging) return;
      view.tx += (e.clientX - lastX) * dpr; view.ty += (e.clientY - lastY) * dpr;
      lastX = e.clientX; lastY = e.clientY; moved = true; clampView();
    });
    window.addEventListener("mouseup", () => { dragging = false; canvas.style.cursor = "grab"; });
    canvas.addEventListener("click", onCanvasClick);
    canvas.style.cursor = "grab";

    App.data.onUpdate(kind => { if (active && kind === "select") renderAcPanel(); });

    initRotateHint();
  }

  function onCanvasClick(e) {
    if (moved || !layout) return;   // ignore the click that ends a drag
    const rect = canvas.getBoundingClientRect();
    const px = (e.clientX - rect.left) * dpr, py = (e.clientY - rect.top) * dpr;
    let best = null, bestD = 20 * dpr;
    for (const b of acBlips) {
      const d = Math.hypot(b.x - px, b.y - py);
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best) App.data.select(best.icao); else App.data.clearSelection();
  }

  function renderAcPanel() {
    const panelEl = document.getElementById("aptAcPanel");
    const icao = App.data.selected;
    const a = icao ? App.data.byIcao.get(icao) : null;
    if (!a) { panelEl.classList.add("hidden"); panelEl.innerHTML = ""; return; }
    const alt = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
    const spd = a.velocity != null ? Math.round(a.velocity * 1.94384) : null;
    panelEl.classList.toggle("em", !!a.emergency);
    panelEl.classList.remove("hidden");
    panelEl.innerHTML = `
      <div class="apt-ac-head">
        <span class="apt-ac-cs">${(a.callsign || a.icao24).trim()}</span>
        <button class="apt-ac-close" id="aptAcClose">×</button>
      </div>
      <table class="apt-ac-table">
        <tr><td>STATUS</td><td>${a.on_ground ? "ON GROUND" : "AIRBORNE"}</td></tr>
        <tr><td>ALT</td><td>${alt != null ? Math.round(alt * 3.28084).toLocaleString() + " ft" : "—"}</td></tr>
        <tr><td>SPD</td><td>${spd != null ? spd + " kt" : "—"}</td></tr>
        <tr><td>HDG</td><td>${a.true_track != null ? Math.round(a.true_track) + "°" : "—"}</td></tr>
        <tr><td>SQUAWK</td><td>${a.squawk || "—"}</td></tr>
      </table>`;
    document.getElementById("aptAcClose").addEventListener("click", () => App.data.clearSelection());
  }

  /* ---- nudge phones in portrait to rotate for the ground chart ---- */
  function isPortraitPhone() {
    return window.matchMedia("(max-width: 640px) and (orientation: portrait)").matches;
  }
  function initRotateHint() {
    const hint = document.getElementById("rotateHint");
    if (!hint) return;
    const dismiss = document.getElementById("rotateHintDismiss");
    const hide = () => hint.classList.add("hidden");
    dismiss.addEventListener("click", () => {
      hide();
      try { sessionStorage.setItem("skyward_rotate_dismissed", "1"); } catch (e) {}
    });
    const recheck = () => { if (!isPortraitPhone()) hide(); };
    window.addEventListener("resize", recheck);
    window.addEventListener("orientationchange", recheck);
  }
  function maybeShowRotateHint() {
    const hint = document.getElementById("rotateHint");
    if (!hint || !isPortraitPhone()) return;
    let dismissed = false;
    try { dismissed = sessionStorage.getItem("skyward_rotate_dismissed") === "1"; } catch (e) {}
    if (!dismissed) hint.classList.remove("hidden");
  }

  function onWheel(e) {
    if (!layout) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * dpr, my = (e.clientY - rect.top) * dpr;
    const factor = Math.exp(-e.deltaY * 0.0018);
    const nz = Math.min(14, Math.max(1, view.zoom * factor));
    const k = nz / view.zoom;
    view.tx = mx - (mx - view.tx) * k;
    view.ty = my - (my - view.ty) * k;
    view.zoom = nz; clampView();
  }

  function resetView() { view = { zoom: 1, tx: 0, ty: 0 }; clampView(); }

  function renderLanding() {
    const card = a => `<button class="apt-card" data-icao="${a.icao}">
      <div class="ac-top"><span class="ac-icao">${a.icao}</span><span class="ac-iata">${a.iata}</span></div>
      <div class="ac-name">${a.name}</div>
      <div class="ac-city">${a.flag} ${a.city}</div></button>`;
    const el = document.getElementById("airportEmpty");
    el.innerHTML = `
      <div class="apt-landing">
        <div class="apt-lead">
          <div class="apt-empty-icon">⌖</div>
          <h2>EXPLORE ANY AIRPORT</h2>
          <p>Search 85,000+ airports above, or jump into a major hub below —
             live ground traffic, ATC audio &amp; AI transcript.</p>
        </div>
        <h3 class="apt-sec">◆ BUSIEST — UNITED STATES</h3>
        <div class="apt-cards">${US.map(card).join("")}</div>
        <h3 class="apt-sec">◆ BUSIEST — WORLD</h3>
        <div class="apt-cards">${WORLD.map(card).join("")}</div>
      </div>`;
    el.querySelectorAll(".apt-card").forEach(b =>
      b.addEventListener("click", () => App.router.go("/airport/" + b.dataset.icao)));
  }

  function clampView() {
    if (!staticCanvas) return;
    const sw = staticCanvas.width * view.zoom, sh = staticCanvas.height * view.zoom;
    const w = canvas.width, h = canvas.height;
    view.tx = sw <= w ? (w - sw) / 2 : Math.min(0, Math.max(w - sw, view.tx));
    view.ty = sh <= h ? (h - sh) / 2 : Math.min(0, Math.max(h - sh, view.ty));
  }

  function activate(ident) {
    active = true;
    App.data.clearSelection();
    if (ident) { load(ident); }
    else { showEmpty(); }
  }
  function deactivate() { active = false; if (raf) cancelAnimationFrame(raf); raf = null; }

  function showEmpty() {
    document.getElementById("airportEmpty").classList.remove("hidden");
    document.getElementById("aptHud").classList.add("hidden");
    document.getElementById("aptScale").classList.add("hidden");
    document.getElementById("airportPanel").classList.add("hidden");
    layout = null; airport = null; currentIdent = null;
    if (raf) cancelAnimationFrame(raf); raf = null;
    clear();
  }

  function clear() {
    if (!canvas.width) sizeCanvas();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  async function load(ident) {
    if (ident === currentIdent && layout) return;
    currentIdent = ident;
    document.getElementById("airportEmpty").classList.add("hidden");
    document.getElementById("aptHud").classList.add("hidden");
    maybeShowRotateHint();
    document.getElementById("aptLoadingIcao").textContent = ident;
    document.getElementById("aptLoadingSub").textContent = "fetching ground chart from OpenStreetMap…";
    document.getElementById("aptLoading").classList.remove("hidden");
    try {
      const [ap, lay] = await Promise.all([
        fetch("/api/airport/" + ident).then(r => r.json()),
        fetch("/api/airport/" + ident + "/layout").then(r => r.json()),
      ]);
      if (ident !== currentIdent) return;   // switched away
      airport = ap; layout = lay;
      document.getElementById("aptLoading").classList.add("hidden");
      document.getElementById("aptHud").classList.remove("hidden");
      sizeCanvas();
      buildStatic();
      resetView();
      panel();
      // Pull local traffic (incl. on-ground taxi/runway) around this field.
      App.data.setRegion(ap.lat, ap.lon, 25);
      document.getElementById("aptTitle").textContent =
        `${airport.ident}${airport.iata ? " / " + airport.iata : ""} — ${airport.name}`;
      document.getElementById("aptSubtitle").textContent =
        `${(layout.ways || []).length} features · ${layout.source === "osm" ? "OSM ground chart" : "runway centerlines"} · scroll to zoom · drag to pan`;
      loop();
    } catch (e) {
      document.getElementById("aptLoadingSub").textContent = "failed to load " + ident + " — " + e;
    }
  }

  function sizeCanvas() {
    const stage = canvas.parentElement;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = stage.clientWidth * dpr;
    canvas.height = stage.clientHeight * dpr;
    canvas.style.width = stage.clientWidth + "px";
    canvas.style.height = stage.clientHeight + "px";
  }

  /* ---- projection ---- */
  function buildProjection() {
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    const add = (lon, lat) => {
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
    };
    (layout.ways || []).forEach(w => w.coords.forEach(c => add(c[0], c[1])));
    if (minLat > maxLat) { const c = layout.center; add(c[0] - 0.01, c[1] - 0.01); add(c[0] + 0.01, c[1] + 0.01); }
    const latC = (minLat + maxLat) / 2;
    const lonScale = Math.cos(latC * Math.PI / 180) || 1;
    const wxMin = minLon * lonScale, wxMax = maxLon * lonScale;
    const pad = 46 * dpr;
    const s = Math.min((canvas.width - 2 * pad) / ((wxMax - wxMin) || 1e-6),
                       (canvas.height - 2 * pad) / ((maxLat - minLat) || 1e-6));
    proj = { lonScale, wxMin, minLat, s, pad, latC };
  }
  function P(lon, lat) {
    return [proj.pad + (lon * proj.lonScale - proj.wxMin) * proj.s,
            canvas.height - proj.pad - (lat - proj.minLat) * proj.s];
  }

  /* ---- static diagram (cached offscreen) ---- */
  function buildStatic() {
    if (!layout) return;
    buildProjection();
    staticCanvas = document.createElement("canvas");
    staticCanvas.width = canvas.width; staticCanvas.height = canvas.height;
    const g = staticCanvas.getContext("2d");
    // green chart background
    g.fillStyle = "#2f8f43"; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "rgba(0,0,0,.05)";
    for (let y = 0; y < canvas.height; y += 3 * dpr) g.fillRect(0, y, canvas.width, 1);

    const ways = layout.ways || [];
    const by = k => ways.filter(w => w.aeroway === k);

    // aprons + terminals (fills)
    g.fillStyle = "rgba(0,0,0,.16)";
    by("apron").forEach(w => fillWay(g, w));
    g.fillStyle = "rgba(0,0,0,.34)";
    by("terminal").forEach(w => { fillWay(g, w); });

    // taxilanes (thin), taxiways (thicker)
    strokeWays(g, by("taxilane"), "rgba(10,32,10,.55)", 1.4 * dpr);
    strokeWays(g, by("taxiway"), "#0b230b", 3 * dpr);

    // holding positions
    strokeWays(g, by("holding_position"), "rgba(255,220,90,.8)", 1.5 * dpr);

    // runways: thick black with dashed centerline + idents
    runwayIndex = [];
    by("runway").forEach(w => drawRunway(g, w));

    // parking position ticks
    g.fillStyle = "rgba(10,30,10,.7)";
    by("parking_position").forEach(w => {
      const p = P(w.coords[0][0], w.coords[0][1]);
      g.fillRect(p[0] - 1.5 * dpr, p[1] - 1.5 * dpr, 3 * dpr, 3 * dpr);
    });
  }

  function fillWay(g, w) {
    g.beginPath();
    w.coords.forEach((c, i) => { const p = P(c[0], c[1]); i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); });
    g.closePath(); g.fill();
  }
  function strokeWays(g, list, color, width) {
    g.strokeStyle = color; g.lineWidth = width; g.lineJoin = "round"; g.lineCap = "round";
    list.forEach(w => {
      g.beginPath();
      w.coords.forEach((c, i) => { const p = P(c[0], c[1]); i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); });
      g.stroke();
    });
  }
  function drawRunway(g, w) {
    const pts = w.coords.map(c => P(c[0], c[1]));
    g.strokeStyle = "#0a1a0a"; g.lineWidth = 8 * dpr; g.lineCap = "butt"; g.lineJoin = "miter";
    g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.stroke();
    // centerline
    g.strokeStyle = "rgba(255,255,255,.85)"; g.lineWidth = 1 * dpr; g.setLineDash([7 * dpr, 8 * dpr]);
    g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.stroke();
    g.setLineDash([]);
    // ident at ends
    let idents = [];
    if (w.ref) {
      const [a, b] = w.ref.split("/");
      idents = [a, b].filter(Boolean).map(normRunway);
      g.fillStyle = "#eafff0"; g.font = `bold ${11 * dpr}px monospace`; g.textAlign = "center";
      if (a) g.fillText(a, pts[0][0], pts[0][1] - 4 * dpr);
      if (b) g.fillText(b, pts[pts.length - 1][0], pts[pts.length - 1][1] - 4 * dpr);
      g.textAlign = "left";
    }
    runwayIndex.push({ idents, ptsBase: pts });
  }

  // Normalize a runway ident for matching: "4L" / "04l" / "4" -> "04L" / "04".
  function normRunway(s) {
    const m = String(s).trim().toUpperCase().match(/^(\d{1,2})\s*([LRC])?$/);
    if (!m) return String(s).trim().toUpperCase();
    return m[1].padStart(2, "0") + (m[2] || "");
  }

  // Called from the ATC transcript when a runway ident is mentioned — makes
  // the matching runway pulse with a blue glow for a few seconds.
  function flashRunway(ident) {
    const norm = normRunway(ident);
    const match = runwayIndex.find(r => r.idents.includes(norm));
    if (!match) return;
    flashing.set(match, Date.now() + 7000);
  }

  /* ---- dynamic layer (aircraft + scale) ---- */
  function loop() {
    if (!active) return;
    render();
    raf = requestAnimationFrame(loop);
  }
  function render() {
    if (!staticCanvas) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // green backdrop beyond the (possibly panned) chart edges
    ctx.fillStyle = "#256f34"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(staticCanvas, 0, 0, staticCanvas.width, staticCanvas.height,
                  view.tx, view.ty, staticCanvas.width * view.zoom, staticCanvas.height * view.zoom);
    drawRunwayFlashes();
    drawTraffic();
    drawScaleBar();
  }

  function drawRunwayFlashes() {
    if (!flashing.size) return;
    const now = Date.now();
    for (const [match, until] of flashing) {
      if (now > until) { flashing.delete(match); continue; }
      const pts = match.ptsBase.map(p => T(p[0], p[1]));
      const pulse = 0.45 + 0.4 * Math.sin(now / 180);
      ctx.save();
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.shadowColor = "rgba(60,150,255,.9)"; ctx.shadowBlur = 22 * dpr;
      ctx.strokeStyle = `rgba(70,160,255,${pulse})`;
      ctx.lineWidth = 13 * dpr * view.zoom;
      ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = `rgba(180,220,255,${Math.min(1, pulse + .3)})`;
      ctx.lineWidth = 3 * dpr * view.zoom;
      ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
      ctx.restore();
    }
  }

  // base (static-space) px -> screen px under the current view transform
  function T(bx, by) { return [bx * view.zoom + view.tx, by * view.zoom + view.ty]; }

  function reckon(a) {
    let dt = (Date.now() - (a._t || Date.now())) / 1000; dt = Math.min(dt, 90);
    let lat = a.lat, lon = a.lon;
    if (a.velocity && a.true_track != null) {
      const tr = a.true_track * Math.PI / 180;
      lat += (a.velocity * dt * Math.cos(tr)) / 111320;
      lon += (a.velocity * dt * Math.sin(tr)) / (111320 * Math.cos(a.lat * Math.PI / 180) || 1);
    }
    return [lon, lat];
  }

  function drawTraffic() {
    const list = App.data.aircraft, sel = App.data.selected;
    acBlips = [];
    ctx.font = `${9.5 * dpr}px monospace`;
    for (const a of list) {
      const [lon, lat] = reckon(a);
      const b = P(lon, lat);
      const [x, y] = T(b[0], b[1]);
      if (x < -40 || y < -40 || x > canvas.width + 40 || y > canvas.height + 40) continue;
      acBlips.push({ icao: a.icao24, x, y });
      const ground = a.on_ground;
      const talking = App.data.isActiveCallsign(a.callsign);
      const isSel = a.icao24 === sel;
      const col = a.emergency ? "#ff3b46" : talking ? "#2f9bff" : (ground ? "#ffd21e" : "#ffffff");
      // glow halo so contacts pop against the black taxiways/runways
      ctx.beginPath(); ctx.arc(x, y, (talking ? 11 : 8) * dpr, 0, 7);
      ctx.fillStyle = talking ? "rgba(47,155,255,.3)" : (ground ? "rgba(255,210,30,.18)" : "rgba(255,255,255,.14)"); ctx.fill();
      if (talking) {
        const pr = (11 + 3 * Math.sin(Date.now() / 200)) * dpr;
        ctx.beginPath(); ctx.arc(x, y, pr, 0, 7);
        ctx.strokeStyle = "rgba(47,155,255,.95)"; ctx.lineWidth = 1.5 * dpr; ctx.stroke();
      }
      if (isSel) {
        ctx.beginPath(); ctx.arc(x, y, 13 * dpr, 0, 7);
        ctx.strokeStyle = "rgba(255,216,77,.9)"; ctx.lineWidth = 1.5 * dpr; ctx.stroke();
      }
      // triangle
      ctx.save(); ctx.translate(x, y); ctx.rotate((a.true_track || 0) * Math.PI / 180);
      ctx.beginPath();
      const s = 5.5 * dpr;
      ctx.moveTo(0, -s); ctx.lineTo(s * 0.72, s * 0.82); ctx.lineTo(-s * 0.72, s * 0.82); ctx.closePath();
      ctx.fillStyle = col; ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,.75)"; ctx.lineWidth = 1 * dpr; ctx.stroke();
      ctx.restore();
      // tag with dark plate for legibility
      const cs = (a.callsign || a.icao24).trim();
      const spd = a.velocity != null ? Math.round(a.velocity * 1.94384) + "kt" : "";
      const line2 = ground ? "GND " + spd : spd;
      const tw = Math.max(cs.length, line2.length) * 6 * dpr + 6 * dpr;
      ctx.fillStyle = "rgba(4,14,6,.72)";
      ctx.fillRect(x + 7 * dpr, y - 14 * dpr, tw, 22 * dpr);
      ctx.fillStyle = col;
      ctx.fillText(cs, x + 10 * dpr, y - 3 * dpr);
      ctx.fillStyle = "rgba(230,255,235,.85)";
      ctx.fillText(line2, x + 10 * dpr, y + 8 * dpr);
    }
  }

  function drawScaleBar() {
    if (!proj) return;
    const el = document.getElementById("aptScale");
    el.classList.remove("hidden");
    // 1 deg lat = 364566 ft; px per foot (account for zoom):
    const pxPerFt = proj.s * view.zoom / 364566;
    const seg = Math.round(500 * pxPerFt);
    el.innerHTML = `<div class="scale-bar"><span>1000</span><i></i><span>500</span><i></i><span>0</span></div>`;
    el.querySelectorAll("i").forEach(i => (i.style.width = seg + "px"));
  }

  /* ---- side panel ---- */
  function panel() {
    const el = document.getElementById("airportPanel");
    el.classList.remove("hidden");
    const rws = (airport.runways || []).filter(r => r.le_ident).map(r =>
      `<div class="rw-row"><span>${r.le_ident}/${r.he_ident || ""}</span>
        <span class="dim">${r.length_ft ? Math.round(r.length_ft).toLocaleString() + " ft · " : ""}${(r.surface || "").toUpperCase()}</span></div>`
    ).join("") || "<div class='dim'>No runway data.</div>";

    const feeds = (airport.feeds || []).length
      ? `<div class="feeds">${airport.feeds.map(f =>
          `<button class="feed-btn" data-id="${f.id}" data-label="${f.label}">▶ ${f.label}</button>`).join("")}</div>`
      : "<div class='dim'>No LiveATC feed catalogued for this airport.</div>";

    el.innerHTML = `
      <div class="ap-panel-head">
        <div class="ap-icao">${airport.ident}</div>
        <div class="ap-name">${airport.name}</div>
        <div class="ap-meta dim">${[airport.municipality, airport.country].filter(Boolean).join(", ")}${airport.elevation_ft != null ? " · " + Math.round(airport.elevation_ft) + " ft" : ""}</div>
      </div>
      <div class="ap-section"><h3>🎧 ATC AUDIO</h3>${feeds}</div>
      <div class="ap-section"><h3>🤖 ASK THE AI</h3><div id="apChat" class="chat"></div></div>
      <div class="ap-section"><h3>RUNWAYS</h3>${rws}</div>`;

    el.querySelectorAll(".feed-btn").forEach(b =>
      b.addEventListener("click", () => App.audio.play(b.dataset.id, b.dataset.label, airport.ident)));
    if (App.chat) App.chat.mount(el.querySelector("#apChat"), airport);
  }

  return { init, activate, deactivate, flashRunway };
})();
