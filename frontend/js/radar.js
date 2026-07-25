/* radar.js — two views of the same live traffic, switchable:
   SCOPE = PPI radar (canvas) · MAP = dark Leaflet map with a canvas overlay
   that draws EVERY aircraft in view (scales to thousands).
   Shared: HUD, side panel, blue "ATC is talking to" highlight. */
window.App = window.App || {};

App.radar = (function () {
  let rangeNm = 100, active = false, mode = "scope";
  const NM_PER_DEG = 60;

  // scope
  let canvas, ctx, dpr = 1, raf = null;
  let cx = 0, cy = 0, R = 0, scale = 1, blips = [];
  const SWEEP_PERIOD = 4000;

  // map
  let map = null, homeMarker = null, rafMap = null, moveTimer = null;
  let overlay = null, octx = null, mapBlips = [];

  function init() {
    canvas = document.getElementById("radarCanvas");
    ctx = canvas.getContext("2d");
    if (App.settings) { mode = App.settings.get("defaultView") || "scope"; rangeNm = App.settings.get("defaultRange") || 100; }
    if (new URLSearchParams(location.search).get("mode") === "map") mode = "map";
    document.querySelectorAll(".radar-controls button[data-range]").forEach(b =>
      b.classList.toggle("active", +b.dataset.range === rangeNm));
    document.getElementById("hudRange").textContent = rangeNm;
    if (App.settings) App.settings.onChange(k => {
      if ((k === "showTfr" || k === "showSua") && map) applyAirspace();
    });
    canvas.addEventListener("click", onScopeClick);
    document.querySelectorAll(".radar-controls button[data-range]").forEach(b =>
      b.addEventListener("click", () => setRange(+b.dataset.range, b)));
    document.getElementById("modeScope").addEventListener("click", () => setMode("scope"));
    document.getElementById("modeMap").addEventListener("click", () => setMode("map"));
    window.addEventListener("resize", () => {
      if (!active) return;
      if (mode === "scope") resize(); else if (map) map.invalidateSize();
    });
    App.data.onUpdate(kind => { if (active && kind === "select") renderPanel(); });
  }

  function setMode(m) {
    if (m === mode && active) return;
    mode = m;
    if (active) applyMode();
  }

  function applyMode() {
    document.getElementById("modeScope").classList.toggle("active", mode === "scope");
    document.getElementById("modeMap").classList.toggle("active", mode === "map");
    const mapEl = document.getElementById("radarMap");
    const rangeCtl = document.getElementById("rangeControls");
    const hudRangeLine = document.getElementById("hudRange").parentElement;
    if (mode === "scope") {
      if (rafMap) { cancelAnimationFrame(rafMap); rafMap = null; }
      if (overlay) overlay.style.display = "none";
      mapEl.classList.add("hidden");
      canvas.classList.remove("hidden");
      if (rangeCtl) rangeCtl.classList.remove("hidden");
      if (hudRangeLine) hudRangeLine.classList.remove("hidden");
      App.data.setRegion(App.data.home.lat, App.data.home.lon, rangeNm);
      resize(); loop();
    } else {
      if (raf) { cancelAnimationFrame(raf); raf = null; }
      canvas.classList.add("hidden");
      mapEl.classList.remove("hidden");
      if (rangeCtl) rangeCtl.classList.add("hidden");    // no fixed range on a map
      if (hudRangeLine) hudRangeLine.classList.add("hidden");
      ensureMap();
      if (overlay) overlay.style.display = "block";
      setTimeout(() => { map.invalidateSize(); regionFromMap(); }, 60);
      if (homeMarker) homeMarker.setLatLng([App.data.home.lat, App.data.home.lon]);
      if (!rafMap) mapDraw();
    }
  }

  function setRange(nm, btn) {
    rangeNm = nm;
    document.querySelectorAll(".radar-controls button[data-range]").forEach(b => b.classList.remove("active"));
    if (btn) btn.classList.add("active");
    document.getElementById("hudRange").textContent = nm;
    App.data.setRegion(App.data.home.lat, App.data.home.lon, nm);
  }

  // The map fetches exactly what's visible — so every plane in view shows.
  function regionFromMap() {
    if (!map) return;
    const b = map.getBounds(), c = map.getCenter();
    document.getElementById("hudCenter").textContent = fmtLatLon(c.lat, c.lng);
    App.data.setBbox({ lamin: b.getSouth(), lamax: b.getNorth(), lomin: b.getWest(), lomax: b.getEast() });
  }
  function scheduleRegionFromMap() { clearTimeout(moveTimer); moveTimer = setTimeout(regionFromMap, 450); }

  function activate() {
    active = true;
    document.getElementById("hudCenter").textContent =
      App.data.haveHome ? fmtLatLon(App.data.home.lat, App.data.home.lon) : "US CENTER";
    applyMode();
    renderPanel();
  }
  function deactivate() {
    active = false;
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    if (rafMap) { cancelAnimationFrame(rafMap); rafMap = null; }
  }

  function altColor(alt) {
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
  function drawTri(c, x, y, hdg, col, big) {
    const s = (big ? 7 : 5) * dpr, a = hdg * Math.PI / 180;
    c.save(); c.translate(x, y); c.rotate(a);
    c.beginPath(); c.moveTo(0, -s); c.lineTo(s * 0.72, s * 0.82); c.lineTo(-s * 0.72, s * 0.82); c.closePath();
    c.fillStyle = col; c.fill();
    c.strokeStyle = "rgba(0,0,0,.6)"; c.lineWidth = 0.8 * dpr; c.stroke();
    c.restore();
  }

  /* ============================ MAP MODE ============================ */
  function ensureMap() {
    if (map) return map;
    map = L.map("radarMap", {
      zoomControl: false, attributionControl: true, worldCopyJump: true,
      minZoom: 2, maxZoom: 14, preferCanvas: false,
    }).setView([App.data.home.lat, App.data.home.lon], 6);
    L.control.zoom({ position: "bottomright" }).addTo(map);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      subdomains: "abcd", maxZoom: 18, updateWhenZooming: false, keepBuffer: 3,
      attribution: '&copy; OpenStreetMap &copy; CARTO',
    }).addTo(map);
    map.on("moveend", scheduleRegionFromMap);
    map.on("click", onMapClick);
    homeMarker = L.circleMarker([App.data.home.lat, App.data.home.lon], {
      radius: 4, color: "#4dffa0", weight: 2, fillColor: "#4dffa0", fillOpacity: 0.5, interactive: false,
    }).addTo(map);

    // full-size canvas overlay that draws all aircraft (pointer-events: none)
    overlay = document.createElement("canvas");
    overlay.className = "map-overlay";
    canvas.parentElement.appendChild(overlay);
    octx = overlay.getContext("2d");
    loadAirspace();
    return map;
  }

  /* ---- restricted airspace on the map ---- */
  let tfrLayer = null, suaLayer = null;
  const SUA_COLOR = { P: "#ff3b46", R: "#ff6b2c", W: "#ffb020", A: "#ffd84d", M: "#8a7dff", N: "#ff3b46" };
  function tfrStyle() { return { color: "#ff2b6d", weight: 1.5, opacity: 0.9, fillColor: "#ff2b6d", fillOpacity: 0.12 }; }
  function suaStyle(f) {
    const c = SUA_COLOR[(f.properties || {}).type_code] || "#ff6b2c";
    return { color: c, weight: 1.2, opacity: 0.8, fillColor: c, fillOpacity: 0.1 };
  }
  function bindAirspace(feature, layer) {
    // Aircraft take click priority; otherwise show airspace details in the
    // right-hand side panel (same panel as aircraft).
    layer.on("click", e => {
      L.DomEvent.stop(e);
      const hit = findBlip(e.containerPoint);
      if (hit) { App.data.select(hit.icao); return; }
      App.data.clearSelection();
      showAirspacePanel(feature.properties || {});
    });
  }

  function showAirspacePanel(p) {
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
    body.innerHTML = `
      <div class="sp-head ${tfr ? "em" : ""}">
        <div class="sp-cs" style="font-size:16px">${p.name || p.type_label || "Airspace"}</div>
        <div class="sp-tag">${tfr ? "⌖ " : "◈ "}${p.type_label || "SPECIAL-USE AIRSPACE"}</div>
      </div>
      ${rows.length ? `<table class="sp-table">${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join("")}</table>` : ""}
      <div class="sp-why"><b>WHY IT EXISTS</b><br>${p.why || "—"}
      ${p.url ? `<br><br><a href="${p.url}" target="_blank" rel="noopener">Official FAA details ↗</a>` : ""}</div>`;
  }
  async function loadAirspace() {
    if (!tfrLayer) {
      try {
        const tfr = await fetch("/api/airspace/tfr").then(r => r.json());
        tfrLayer = L.geoJSON(tfr, { style: tfrStyle, onEachFeature: bindAirspace, filter: f => f.geometry });
      } catch (e) { /* ignore */ }
    }
    if (!suaLayer) {
      try {
        const sua = await fetch("/api/airspace/sua").then(r => r.json());
        suaLayer = L.geoJSON(sua, { style: suaStyle, onEachFeature: bindAirspace });
      } catch (e) { /* ignore */ }
    }
    applyAirspace();
  }
  function applyAirspace() {
    if (!map) return;
    const S = App.settings;
    if (tfrLayer) { if (S.get("showTfr")) tfrLayer.addTo(map); else map.removeLayer(tfrLayer); }
    if (suaLayer) { if (S.get("showSua")) suaLayer.addTo(map); else map.removeLayer(suaLayer); }
  }

  function mapDraw() {
    if (!active || mode !== "map") { rafMap = null; return; }
    const size = map.getSize();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (overlay.width !== size.x * dpr || overlay.height !== size.y * dpr) {
      overlay.width = size.x * dpr; overlay.height = size.y * dpr;
      overlay.style.width = size.x + "px"; overlay.style.height = size.y + "px";
    }
    octx.clearRect(0, 0, overlay.width, overlay.height);
    octx.font = `${10.5 * dpr}px monospace`;
    const sel = App.data.selected;
    mapBlips = [];
    for (const a of App.data.aircraft) {
      const [lat, lon] = reckon(a);
      const p = map.latLngToContainerPoint([lat, lon]);
      if (p.x < -30 || p.y < -30 || p.x > size.x + 30 || p.y > size.y + 30) continue;
      const x = p.x * dpr, y = p.y * dpr;
      const talking = App.data.isActiveCallsign(a.callsign);
      const isSel = a.icao24 === sel;
      const alt = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
      const col = a.emergency ? "#ff4b57" : talking ? "#2f9bff" : altColor(alt);
      mapBlips.push({ icao: a.icao24, x: p.x, y: p.y });
      if (talking || isSel) {
        const pr = ((isSel ? 9 : 8) + 3 * Math.sin(Date.now() / 200)) * dpr;
        octx.beginPath(); octx.arc(x, y, pr, 0, 7);
        octx.strokeStyle = talking ? "rgba(47,155,255,.9)" : "rgba(255,216,77,.9)";
        octx.lineWidth = 1.4 * dpr; octx.stroke();
      }
      drawTri(octx, x, y, a.true_track || 0, col, isSel || talking);
      if (isSel || talking) {
        octx.fillStyle = talking ? "#7cc4ff" : "#ffe08a"; octx.textAlign = "left";
        octx.fillText((a.callsign || a.icao24).trim(), x + 8 * dpr, y - 5 * dpr);
      }
    }
    document.getElementById("hudContacts").textContent = App.data.aircraft.length;
    document.getElementById("hudSource").textContent = (App.data.meta && App.data.meta.source) || "—";
    rafMap = requestAnimationFrame(mapDraw);
  }

  function findBlip(cp) {
    let best = null, bestD = 14;
    for (const b of mapBlips) {
      const d = Math.hypot(b.x - cp.x, b.y - cp.y);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }
  function onMapClick(e) {
    const best = findBlip(e.containerPoint);
    if (best) App.data.select(best.icao); else App.data.clearSelection();
  }

  /* ============================ SCOPE MODE ============================ */
  function resize() {
    const stage = canvas.parentElement;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = stage.clientWidth * dpr;
    canvas.height = stage.clientHeight * dpr;
    canvas.style.width = stage.clientWidth + "px";
    canvas.style.height = stage.clientHeight + "px";
    cx = canvas.width / 2; cy = canvas.height / 2;
    R = Math.min(cx, cy) - 42 * dpr; scale = R / rangeNm;
  }
  function loop() {
    if (!active || mode !== "scope") return;
    scale = R / rangeNm; draw();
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
  function drawContacts() {
    const list = App.data.aircraft, sel = App.data.selected;
    blips = []; ctx.font = `${9.5 * dpr}px monospace`;
    for (const a of list) {
      const [lat, lon] = reckon(a);
      const [x, y] = project(lat, lon);
      if (Math.hypot(x - cx, y - cy) > R) continue;
      const isSel = a.icao24 === sel;
      const talking = App.data.isActiveCallsign(a.callsign);
      const col = a.emergency ? "#ff4b57" : talking ? "#2f9bff"
        : altColor(a.geo_altitude != null ? a.geo_altitude : a.baro_altitude);
      blips.push({ icao: a.icao24, x, y });
      if (talking) {
        const pr = (8 + 3 * Math.sin(Date.now() / 200)) * dpr;
        ctx.beginPath(); ctx.arc(x, y, pr, 0, 7);
        ctx.strokeStyle = "rgba(47,155,255,.9)"; ctx.lineWidth = 1.5 * dpr; ctx.stroke();
      }
      if (a.velocity && a.true_track != null && !a.on_ground) {
        const aheadNm = (a.velocity * 60) / 1852, tr = a.true_track * Math.PI / 180;
        const lx = x + Math.sin(tr) * aheadNm * scale, ly = y - Math.cos(tr) * aheadNm * scale;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(lx, ly);
        ctx.strokeStyle = col; ctx.globalAlpha = 0.5; ctx.lineWidth = 1 * dpr; ctx.stroke(); ctx.globalAlpha = 1;
      }
      drawTri(ctx, x, y, (a.true_track || 0), col, isSel);
      const alt = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
      const fl = alt != null ? "FL" + String(Math.round(alt * 3.28084 / 100)).padStart(3, "0") : "----";
      const spd = a.velocity != null ? Math.round(a.velocity * 1.94384) : "---";
      const cs = (a.callsign || a.icao24).trim();
      ctx.textAlign = "left";
      if (isSel) {
        ctx.fillStyle = "rgba(255,216,77,.12)";
        ctx.fillRect(x + 7 * dpr, y - 16 * dpr, (Math.max(cs.length, 9)) * 6.2 * dpr + 6 * dpr, 26 * dpr);
      }
      ctx.fillStyle = a.emergency ? "#ff6b73" : talking ? "#7cc4ff" : (isSel ? "#ffe08a" : "#cfe6d8");
      ctx.fillText(cs, x + 10 * dpr, y - 5 * dpr);
      ctx.fillStyle = a.emergency ? "#ff6b73" : talking ? "#7cc4ff" : (isSel ? "#ffe08a" : "rgba(180,214,196,.7)");
      ctx.fillText(`${fl} ${spd}`, x + 10 * dpr, y + 6 * dpr);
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
  async function renderPanel() {
    const empty = document.getElementById("radarPanelEmpty");
    const body = document.getElementById("radarPanelBody");
    const icao = App.data.selected;
    const a = icao ? App.data.byIcao.get(icao) : null;
    if (!a) { empty.classList.remove("hidden"); body.classList.add("hidden"); return; }
    empty.classList.add("hidden"); body.classList.remove("hidden");
    const alt = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
    const dist = App.data.distMi(a.lat, a.lon);
    const brg = bearing(App.data.home.lat, App.data.home.lon, a.lat, a.lon);
    body.innerHTML = `
      <div class="sp-head ${a.emergency ? "em" : ""}">
        <div class="sp-cs">${(a.callsign || a.icao24).trim()}</div>
        <div class="sp-tag">${a.emergency ? "⚠ " + a.emergency.toUpperCase() : "CONTACT"}</div>
      </div>
      <table class="sp-table">
        <tr><td>MODE-S</td><td>${a.icao24.toUpperCase()}</td></tr>
        <tr><td>ALT</td><td>${alt != null ? Math.round(alt * 3.28084).toLocaleString() + " ft" : "—"}</td></tr>
        <tr><td>GS</td><td>${a.velocity != null ? Math.round(a.velocity * 1.94384) + " kt" : "—"}</td></tr>
        <tr><td>HDG</td><td>${a.true_track != null ? Math.round(a.true_track) + "°" : "—"}</td></tr>
        <tr><td>V/S</td><td>${a.vertical_rate != null ? (a.vertical_rate >= 0 ? "+" : "") + Math.round(a.vertical_rate * 196.85) + " fpm" : "—"}</td></tr>
        <tr><td>SQUAWK</td><td>${a.squawk || "—"}</td></tr>
        <tr><td>BRG/RNG</td><td>${Math.round(brg)}° / ${Math.round(dist / App.data.MI_PER_NM)} nm</td></tr>
        <tr><td>FLAG</td><td>${a.origin_country || "—"}</td></tr>
      </table>
      <div id="spEnrich" class="sp-enrich">loading ident…</div>
      <div class="sp-hist-h">TRACK HISTORY</div>
      <div id="spHist" class="sp-hist"></div>
      <div class="sp-hist-h">ACARS</div>
      <div id="spAcars" class="sp-acars"><div class="dim">loading…</div></div>`;
    renderHistory(icao);
    try {
      const info = await fetch(`/api/aircraft/${a.icao24}?callsign=${encodeURIComponent(a.callsign || "")}`).then(r => r.json());
      const ac = info.aircraft || {}, rt = info.route || {};
      const bits = [];
      if (ac.registration) bits.push(`REG ${ac.registration}`);
      if (ac.type) bits.push(ac.type);
      if (ac.operator) bits.push(ac.operator);
      if (rt.route) bits.push(`${rt.origin || "?"} → ${rt.destination || "?"}`);
      const el = document.getElementById("spEnrich");
      if (el) el.innerHTML = bits.length ? bits.join(" · ") : "no ident data";
    } catch (e) { const el = document.getElementById("spEnrich"); if (el) el.textContent = "ident unavailable"; }
    renderAcars(icao);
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
        const lbl = m.label ? `<span class="acars-lbl" title="${escapeHtml(m.label_meaning || "")}">${m.label}</span>` : "";
        return `<div class="acars-msg">
          <div class="acars-meta">${when} ${lbl}${m.station ? `<span class="dim">· ${m.station}</span>` : ""}</div>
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
    return String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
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

  return { init, activate, deactivate };
})();
