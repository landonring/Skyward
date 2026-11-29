/* dashboard.js — "NOW / live around you" cards + today's highlights. */
window.App = window.App || {};

App.dashboard = (function () {
  let active = false;
  let emScope = "near";        // "near" | "global"
  let globalEm = [];
  let globalTimer = null;
  let atcCatalog = null;       // /api/feeds, fetched once
  let atcPending = null;

  // Rolling samples for the little sparklines (one per rendered tick).
  const MAX_HIST = 24;
  const hist = { near: [], airlines: [], types: [] };

  function init() {
    App.data.onUpdate(() => { if (active) render(); });
    document.getElementById("emScopeNear").addEventListener("click", () => setEmScope("near"));
    document.getElementById("emScopeGlobal").addEventListener("click", () => setEmScope("global"));
  }

  function setEmScope(scope) {
    emScope = scope;
    document.getElementById("emScopeNear").classList.toggle("active", scope === "near");
    document.getElementById("emScopeGlobal").classList.toggle("active", scope === "global");
    if (scope === "global") { fetchGlobalEmergencies(); startGlobalPoll(); }
    else stopGlobalPoll();
    render();
  }

  function startGlobalPoll() { if (!globalTimer) globalTimer = setInterval(fetchGlobalEmergencies, 45000); }
  function stopGlobalPoll() { clearInterval(globalTimer); globalTimer = null; }

  async function fetchGlobalEmergencies() {
    try {
      const d = await fetch("/api/emergencies/global").then(r => r.json());
      globalEm = d.aircraft || [];
    } catch (e) { /* keep last known list */ }
    if (active && emScope === "global") emergencies(globalEm);
  }

  function activate() {
    active = true;
    render();
    App.data.refreshGlobal();
    App.data.loadTfr();   // cached server-side; picks up newly issued TFRs
    startNews();
    if (emScope === "global") { fetchGlobalEmergencies(); startGlobalPoll(); }
  }
  function deactivate() { active = false; stopGlobalPoll(); stopNews(); }

  /* ---- FAA news + system status ------------------------------------------ */
  // Ground stops, delay programs and closures straight from the FAA, plus the
  // latest FAA headlines. That is how "everything is grounded" shows up here:
  // a national ground stop leads the banner in red.
  let faa = null, faaTimer = null, faaAt = 0;

  async function loadNews(force) {
    if (!force && faa && Date.now() - faaAt < 300000) return renderNews();
    try {
      const d = await fetch("/api/news").then(r => r.json());
      if (d && !d.detail) { faa = d; faaAt = Date.now(); }
    } catch (e) { /* keep the last copy */ }
    if (active) renderNews();
  }
  function startNews() {
    loadNews(false);
    if (!faaTimer) faaTimer = setInterval(() => loadNews(true), 300000);
  }
  function stopNews() { clearInterval(faaTimer); faaTimer = null; }

  const FAA_TAG = { ground_stop: "STOP", ground_delay: "DELAY", delay: "DELAY", closure: "CLOSED" };

  function renderNews() {
    const banner = document.getElementById("faaBanner");
    const alerts = document.getElementById("faaAlerts");
    const heads = document.getElementById("faaHeadlines");
    const sub = document.getElementById("faaSub");
    if (!banner || !alerts || !heads) return;
    if (!faa) { banner.textContent = "Loading FAA status…"; return; }

    const stops = (faa.counts || {}).ground_stop || 0;
    banner.className = "faa-banner" + (stops ? " severe" : "");
    banner.textContent = faa.headline || "No FAA advisories";
    if (sub) {
      sub.textContent = faa.updated
        ? "NAS " + String(faa.updated).replace(/ GMT$/, "Z")
        : "system status & headlines";
    }

    alerts.innerHTML = (faa.alerts || []).slice(0, 8).map(a => `
      <div class="row static">
        <div class="r-title"><span class="faa-tag ${App.escAttr(a.kind)}">${FAA_TAG[a.kind] || "INFO"}</span> ${App.esc(a.airport)}${a.reason ? " · " + App.esc(a.reason) : ""}</div>
        <div class="r-sub">${App.esc(a.detail || "")}</div>
      </div>`).join("") ||
      `<div class="empty">Nothing reported by the FAA right now.</div>`;

    heads.innerHTML = (faa.news || []).slice(0, 7).map(n => `
      <a class="faa-head" href="${App.escAttr(n.link)}" target="_blank" rel="noopener">
        <span class="fh-src">${App.esc(n.source)}</span>${App.esc(n.title)}
      </a>`).join("") || `<div class="empty">No headlines available.</div>`;
  }

  /* ---- helpers ---- */
  function altFt(a) {
    const v = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
    return v != null ? v * 3.28084 : null;
  }
  function cs(a) { return (a.callsign || a.icao24 || "").trim(); }
  function airlineCode(callsign) {
    const m = String(callsign || "").trim().toUpperCase().match(/^([A-Z]{3})\d/);
    return m ? m[1] : null;
  }
  function push(key, value) {
    const a = hist[key];
    a.push(value);
    if (a.length > MAX_HIST) a.shift();
  }
  function delta(key) {
    const a = hist[key];
    if (a.length < 2) return null;
    return a[a.length - 1] - a[a.length - 2];
  }

  // Tiny inline line/area chart.
  function spark(values) {
    if (!values || values.length < 2) return "";
    const w = 78, h = 26;
    const min = Math.min(...values), max = Math.max(...values);
    const span = (max - min) || 1;
    const x = i => (i / (values.length - 1)) * w;
    const y = v => h - 2 - ((v - min) / span) * (h - 4);
    const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    return `<svg class="nt-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <polygon points="0,${h} ${pts} ${w},${h}"></polygon>
      <polyline points="${pts}"></polyline>
    </svg>`;
  }

  function tile({ glyph, label, value, unit, badge, sparkline, side, note }) {
    const badgeHtml = badge == null || badge === 0 ? "" : `<span class="nt-badge ${badge > 0 ? "" : "muted"}">${badge > 0 ? "↑ +" + badge : "↓ " + badge}</span>`;
    return `<div class="now-tile">
      <div class="nt-head"><span class="nt-glyph">${icon(glyph)}</span><span class="nt-label">${App.esc(label)}</span>${badgeHtml}</div>
      <div class="nt-main">
        <div class="nt-value">${value}${unit ? `<small>${App.esc(unit)}</small>` : ""}</div>
        ${sparkline || side || ""}
      </div>
      ${note ? `<div class="nt-note">${App.esc(note)}</div>` : ""}
    </div>`;
  }

  function sideInfo(callsign, sub) {
    return `<div class="nt-side"><span class="cs">${App.esc(callsign || "—")}</span>${sub ? `<span class="sub">${App.esc(sub)}</span>` : ""}</div>`;
  }

  // One stroke-icon family for the metric tiles and highlights, so the
  // dashboard reads as a single designed surface rather than a glyph sampler.
  function icon(name) {
    const paths = {
      plane: '<path d="M17.8 19.2 16 11l3.5-3.5a2.1 2.1 0 0 0-3-3L13 8 4.8 6.2a1 1 0 0 0-.9 1.7L9 11l-2 3H4l-1 2 4 1 1 4 2-1v-3l3-2 3.1 5.1a1 1 0 0 0 1.7-.9z"/>',
      star: '<path d="m12 2 3.1 6.3 6.9 1L17 14.1l1.2 6.9L12 17.8 5.8 21 7 14.1 2 9.3l6.9-1Z"/>',
      target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
      peak: '<path d="m3 20 6-10 4 6 2-3 6 7Z"/>',
      gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 14 4-5"/>',
      layers: '<path d="m12 3 9 5-9 5-9-5Z"/><path d="m3 13 9 5 9-5"/>',
      trend: '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
      wave: '<path d="M3 12c3-5 6-5 9 0s6 5 9 0"/>',
      flag: '<path d="M5 21V4h9l-1 3 1 3H5"/>',
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ""}</svg>`;
  }

  /* ---- render ---- */
  function render() {
    const list = App.data.aircraft || [];
    const near = App.data.nearCount();

    const airlineSet = new Set();
    list.forEach(a => { const c = airlineCode(a.callsign); if (c) airlineSet.add(c); });
    const types = new Set(list.map(a => a.category).filter(v => v != null));

    let nearest = null, highest = null, fastest = null;
    for (const a of list) {
      const d = App.data.distMi(a.lat, a.lon);
      if (!nearest || d < nearest.d) nearest = { d, a };
      const ft = altFt(a);
      if (ft != null && (!highest || ft > highest.ft)) highest = { ft, a };
      if (a.velocity != null && (!fastest || a.velocity > fastest.v)) fastest = { v: a.velocity, a };
    }

    let altSum = 0, altN = 0, climbing = 0;
    for (const a of list) {
      const ft = altFt(a);
      if (ft != null) { altSum += ft; altN++; }
      if (a.vertical_rate != null && a.vertical_rate > 1) climbing++;
    }
    const avgAlt = altN ? Math.round(altSum / altN) : null;

    push("near", near);
    push("airlines", airlineSet.size);
    push("types", types.size);

    document.getElementById("dashNow").innerHTML = [
      tile({ glyph: "plane", label: "AIRCRAFT NEARBY", value: near, badge: delta("near"), sparkline: spark(hist.near), note: "within your radius" }),
      tile({ glyph: "star", label: "AIRLINES NEARBY", value: airlineSet.size, badge: delta("airlines"), sparkline: spark(hist.airlines), note: "distinct callsigns" }),
      tile({ glyph: "target", label: "NEAREST", value: nearest ? Math.round(nearest.d * 10) / 10 : "—", unit: closestUnit(), side: nearest ? sideInfo(cs(nearest.a), isoCountry(nearest.a)) : "" }),
      tile({ glyph: "peak", label: "HIGHEST", value: highest ? Math.round(highest.ft).toLocaleString() : "—", unit: "ft", side: highest ? sideInfo(cs(highest.a), highest.a.category != null ? "CAT " + highest.a.category : "") : "" }),
      tile({ glyph: "gauge", label: "FASTEST", value: fastest ? Math.round(fastest.v * 1.94384) : "—", unit: "kt", side: fastest ? sideInfo(cs(fastest.a), (fastest.a.true_track != null ? Math.round(fastest.a.true_track) + "°" : "")) : "" }),
      tile({ glyph: "layers", label: "TYPES NEARBY", value: types.size, badge: delta("types"), sparkline: spark(hist.types), note: "aircraft categories" }),
      tile({ glyph: "trend", label: "CLIMBING", value: climbing, side: `<div class="nt-side"><span class="sub">${list.length - climbing} level or below</span></div>` }),
      tile({ glyph: "wave", label: "AVG ALTITUDE", value: avgAlt == null ? "—" : avgAlt.toLocaleString(), unit: "ft", note: "mean level in view" }),
    ].join("");

    traffic(list);
    atcNear();
    highlights(list, airlineSet);
    banner();
    emergencies(emScope === "global" ? globalEm : App.data.emergencies());
    tfr(App.data.tfrFeatures);
    footer();
  }

  function closestUnit() { return "mi"; }

  function fmtDist(d) {
    if (d == null || !isFinite(d)) return "—";
    return (d < 10 ? d.toFixed(1) : Math.round(d).toLocaleString()) + " mi";
  }

  /* ---- nearest traffic: who is actually around you right now ---- */
  function traffic(list) {
    const box = document.getElementById("dashTraffic");
    const sub = document.getElementById("dashNearSub");
    if (!box) return;
    const rows = list
      .map(a => ({ a, d: App.data.distMi(a.lat, a.lon) }))
      .filter(r => r.d != null && isFinite(r.d))
      .sort((x, y) => x.d - y.d)
      .slice(0, 6);
    if (sub) sub.textContent = list.length ? list.length + " in range" : "closest contacts";
    if (!rows.length) { box.innerHTML = '<div class="empty">No traffic in range yet.</div>'; return; }
    box.innerHTML = rows.map(({ a, d }) => {
      const ft = altFt(a);
      const kt = a.velocity != null ? Math.round(a.velocity * 1.94384) : null;
      const vr = a.vertical_rate;
      const trend = vr == null ? "" : vr > 1 ? " · climbing" : vr < -1 ? " · descending" : " · level";
      const bits = [];
      if (ft != null) bits.push(Math.round(ft).toLocaleString() + " ft");
      if (kt != null) bits.push(kt + " kt");
      if (a.squawk) bits.push("sq " + a.squawk);
      return `<div class="row" data-icao="${App.escAttr(a.icao24)}">
        <div class="r-line"><span class="r-title">${App.esc(cs(a) || "—")}</span><span class="r-right">${fmtDist(d)}</span></div>
        <div class="r-sub">${App.esc(bits.join(" · ") || "no telemetry")}${App.esc(trend)}</div>
      </div>`;
    }).join("");
    box.querySelectorAll(".row").forEach(r => r.addEventListener("click", () => {
      App.data.select(r.dataset.icao); App.router.go("/radar");
    }));
  }

  /* ---- ATC near you: closest airports that actually have LiveATC audio ---- */
  async function atcNear() {
    const box = document.getElementById("dashAtc");
    const sub = document.getElementById("dashAtcSub");
    if (!box) return;
    const home = App.data.home || {};
    if (home.lat == null || home.lon == null) return;
    if (!atcCatalog) {
      if (!atcPending) {
        atcPending = fetch("/api/feeds")
          .then(r => r.json())
          .catch(() => [])
          .then(d => { atcCatalog = Array.isArray(d) ? d : []; return atcCatalog; });
      }
      await atcPending;
      atcPending = null;
    }
    if (!active) return;
    const rows = atcCatalog
      .map(a => ({ a, d: App.data.distMi(a.lat, a.lon) }))
      .filter(r => r.d != null && isFinite(r.d))
      .sort((x, y) => x.d - y.d)
      .slice(0, 5);
    if (sub) sub.textContent = window.SKYWARD_BUILTIN
      ? "catalog only · audio needs live mode"
      : atcCatalog.length + " airports with audio";
    if (!rows.length) { box.innerHTML = '<div class="empty">No catalogued airports near you.</div>'; return; }
    box.innerHTML = rows.map(({ a, d }) => `
      <div class="row" data-icao="${App.escAttr(a.icao)}">
        <div class="r-line"><span class="r-title">${App.esc(a.icao)} · ${App.esc(a.name || "")}</span><span class="r-right">${fmtDist(d)}</span></div>
        <div class="r-sub">${App.esc((a.feeds || []).map(f => f.label).join(" · ") || "no feed")}</div>
      </div>`).join("");
    box.querySelectorAll(".row").forEach(r => r.addEventListener("click", () => {
      App.router.go("/airport/" + r.dataset.icao);
    }));
  }

  function isoCountry(a) {
    const c = (a.origin_country || "").trim();
    if (!c) return "";
    return c.length > 14 ? c.slice(0, 12) + "…" : c;
  }

  function highlights(list, airlineSet) {
    const box = document.getElementById("dashHighlights");
    const counts = new Map();
    list.forEach(a => {
      const c = airlineCode(a.callsign);
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    });
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const countries = new Set(list.map(a => a.origin_country).filter(Boolean));
    const global = App.data.globalCount;
    const tfrCount = App.data.tfrFeatures.length;

    const bars = (n, total) => {
      const lit = Math.max(0, Math.min(8, Math.round((n / Math.max(1, total)) * 8)));
      return `<div class="hl-bar" aria-hidden="true">${Array.from({ length: 8 }, (_, i) =>
        `<i class="${i < lit ? "on" : ""}" style="height:${6 + i * 3}px"></i>`).join("")}</div>`;
    };

    box.innerHTML = [
      `<div class="hl-row strong">
        <div class="hl-icon">${icon("plane")}</div>
        <div class="hl-body">
          <div class="hl-label">${window.SKYWARD_BUILTIN ? "AIRCRAFT IN SNAPSHOT" : "AIRCRAFT TODAY"}</div>
          <div class="hl-value">${global == null ? "—" : global.toLocaleString()}</div>
          <div class="hl-sub">${window.SKYWARD_BUILTIN ? "in the bundled worldwide picture" : "airborne worldwide right now"}</div>
        </div>
        ${bars(global || 0, global || 1)}
      </div>`,
      `<div class="hl-row">
        <div class="hl-icon">${icon("star")}</div>
        <div class="hl-body">
          <div class="hl-label">TOP AIRLINE</div>
          <div class="hl-value">${top ? App.esc(top[0]) : "—"}</div>
          <div class="hl-sub">${top ? top[1] + " aircraft in range" : "no airline callsigns in range"}</div>
        </div>
        ${bars(top ? top[1] : 0, list.length || 1)}
      </div>`,
      `<div class="hl-row">
        <div class="hl-icon">${icon("flag")}</div>
        <div class="hl-body">
          <div class="hl-label">COUNTRIES IN RANGE</div>
          <div class="hl-value">${countries.size}</div>
          <div class="hl-sub">${airlineSet.size} airlines · ${list.length} contacts</div>
        </div>
      </div>`,
      `<div class="hl-row">
        <div class="hl-icon">${icon("target")}</div>
        <div class="hl-body">
          <div class="hl-label">ACTIVE TFRs</div>
          <div class="hl-value">${tfrCount || "—"}</div>
          <div class="hl-sub">FAA temporary flight restrictions</div>
        </div>
      </div>`,
    ].join("");
  }

  function banner() {
    const b = document.getElementById("dashBanner");
    const s = App.data.status || {};
    if (s.embedded || window.SKYWARD_BUILTIN) {
      b.className = "banner warn";
      const at = s.snapshot_at ? new Date(s.snapshot_at * 1000) : null;
      b.textContent = "BUILT-IN · snapshot" + (at ? " from " + at.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "") + " · live refresh needs the server";
    } else if (s.authenticated) {
      b.className = "banner ok";
      const used = Number(s.credits_used || 0).toLocaleString();
      const budget = Number(s.credit_budget || 0).toLocaleString();
      b.textContent = `LIVE · OpenSky · ${used} / ${budget} credits`;
    } else if (s.prefer_free_sources) {
      b.className = "banner ok";
      b.textContent = "LIVE · keyless ADS-B sources";
    } else {
      b.className = "banner warn";
      b.textContent = "LIMITED · anonymous OpenSky — add credentials or use free sources";
    }
    if (s.last_error) {
      b.className = "banner warn";
      b.textContent += " · " + s.last_error;
    }
  }

  function emergencies(list) {
    const box = document.getElementById("dashEmergencies");
    const empty = emScope === "global" ? "None detected worldwide right now." : "None in range.";
    if (!list.length) { box.innerHTML = `<div class="empty">${empty}</div>`; return; }
    const global = emScope === "global";
    box.innerHTML = list.map(a => `
      <div class="row em" data-icao="${App.escAttr(a.icao24)}">
        <div class="r-title">${App.esc(a.emergency)} — ${App.esc(cs(a))}</div>
        <div class="r-sub">Squawk ${App.esc(a.squawk)} · ${a.geo_altitude != null || a.baro_altitude != null ? Math.round(altFt(a)).toLocaleString() + " ft" : "—"} · ${App.esc(a.origin_country || "")}${global ? ` · ${a.lat.toFixed(1)}, ${a.lon.toFixed(1)}` : ""}</div>
      </div>`).join("");
    if (global) return;   // worldwide contacts aren't in the local radar's region — no click-through
    box.querySelectorAll(".row").forEach(r => r.addEventListener("click", () => {
      App.data.select(r.dataset.icao); App.router.go("/radar");
    }));
  }

  function tfr(features) {
    const box = document.getElementById("dashTfr");
    document.getElementById("mTfr").textContent = features.length ? features.length + " active" : "none";
    if (!features.length) { box.innerHTML = `<div class="empty">No active TFRs (or FAA feed unavailable).</div>`; return; }
    box.innerHTML = features.slice(0, 12).map(f => {
      const p = f.properties;
      return `<div class="row static">
        <div class="r-title">${App.esc(p.name || "TFR")} ${p.state ? "· " + App.esc(p.state) : ""}</div>
        <div class="r-sub">${App.esc((p.why || "").slice(0, 120))}</div>
      </div>`;
    }).join("");
  }

  function footer() {
    const meta = App.data.meta;
    const upd = document.getElementById("dashUpdated");
    const src = document.getElementById("dashSource");
    const live = document.querySelector(".foot-live");
    if (live) live.textContent = window.SKYWARD_BUILTIN ? "Built-in data" : "ADS-B Live";
    if (upd) upd.textContent = meta && meta.age != null ? `Updated ${Math.round(meta.age)}s ago` : "Updated —";
    if (src) src.textContent = (meta && meta.source) || "no live source yet";
  }

  return { init, activate, deactivate };
})();
