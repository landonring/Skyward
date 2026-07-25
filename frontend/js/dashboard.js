/* dashboard.js — command-center metrics, emergencies, sky stats, TFRs. */
window.App = window.App || {};

App.dashboard = (function () {
  let active = false;
  let emScope = "near";        // "near" | "global"
  let globalEm = [];
  let globalTimer = null;

  function init() {
    App.data.onUpdate(kind => { if (active) render(kind); });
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

  function startGlobalPoll() {
    if (globalTimer) return;
    globalTimer = setInterval(fetchGlobalEmergencies, 45000);
  }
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
    document.getElementById("mRadius").textContent = Math.round(App.data.radiusMi);
    render();
    App.data.refreshGlobal();
    if (emScope === "global") { fetchGlobalEmergencies(); startGlobalPoll(); }
  }
  function deactivate() { active = false; stopGlobalPoll(); }

  function set(id, v) { const el = document.getElementById(id); if (el) el.textContent = v; }

  function render() {
    const list = App.data.aircraft;
    set("mNear", App.data.nearCount());
    set("mView", list.length);
    set("mGlobal", App.data.globalCount == null ? "—" : App.data.globalCount.toLocaleString());
    set("mTfr", App.data.tfrFeatures.length || "—");
    banner();
    emergencies(emScope === "global" ? globalEm : App.data.emergencies());
    stats(list);
    tfr(App.data.tfrFeatures);
  }

  function banner() {
    const b = document.getElementById("dashBanner");
    const s = App.data.status || {};
    if (s.authenticated) {
      b.className = "banner ok";
      b.textContent = `● LIVE · authenticated · ${s.credits_used}/${s.credit_budget} credits used`;
    } else {
      b.className = "banner warn";
      b.textContent = "⚠ ANONYMOUS mode — limited OpenSky credits. Add a free account in .env for smoother live tracking.";
    }
  }

  function emergencies(list) {
    const box = document.getElementById("dashEmergencies");
    const empty = emScope === "global" ? "None detected worldwide right now." : "None in range.";
    if (!list.length) { box.innerHTML = `<div class='empty'>${empty}</div>`; return; }
    const global = emScope === "global";
    box.innerHTML = list.map(a => `
      <div class="row em" data-icao="${a.icao24}">
        <div class="r-title">${a.emergency} — ${(a.callsign || a.icao24).trim()}</div>
        <div class="r-sub">Squawk ${a.squawk} · ${alt(a)} · ${a.origin_country || ""}${global ? ` · ${a.lat.toFixed(1)}, ${a.lon.toFixed(1)}` : ""}</div>
      </div>`).join("");
    if (global) return;   // worldwide contacts aren't in the local radar's region — no click-through
    box.querySelectorAll(".row").forEach(r => r.addEventListener("click", () => {
      App.data.select(r.dataset.icao); App.router.go("/radar");
    }));
  }

  function alt(a) {
    const v = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
    return v != null ? Math.round(v * 3.28084).toLocaleString() + " ft" : "—";
  }

  function stats(list) {
    const box = document.getElementById("dashStats");
    if (!list.length) { box.innerHTML = "<div class='empty'>No contacts.</div>"; return; }
    const av = a => (a.geo_altitude != null ? a.geo_altitude : a.baro_altitude) || 0;
    const highest = list.filter(a => av(a)).sort((a, b) => av(b) - av(a))[0];
    const fastest = list.filter(a => a.velocity != null).sort((a, b) => b.velocity - a.velocity)[0];
    const countries = new Set(list.map(a => a.origin_country).filter(Boolean));
    const rows = [];
    if (highest) rows.push(row("Highest", `${(highest.callsign || highest.icao24).trim()} · ${alt(highest)}`, highest.icao24));
    if (fastest) rows.push(row("Fastest", `${(fastest.callsign || fastest.icao24).trim()} · ${Math.round(fastest.velocity * 1.94384)} kt`, fastest.icao24));
    rows.push(row("Flags", countries.size + " countries in range"));
    box.innerHTML = rows.join("");
    box.querySelectorAll(".row[data-icao]").forEach(r => r.addEventListener("click", () => {
      App.data.select(r.dataset.icao); App.router.go("/radar");
    }));
  }

  function row(t, s, icao) {
    return `<div class="row" ${icao ? `data-icao="${icao}"` : ""}><div class="r-title">${t}</div><div class="r-sub">${s}</div></div>`;
  }

  function tfr(features) {
    const box = document.getElementById("dashTfr");
    if (!features.length) { box.innerHTML = "<div class='empty'>No active TFRs (or FAA feed unavailable).</div>"; return; }
    box.innerHTML = features.slice(0, 40).map(f => {
      const p = f.properties;
      return `<div class="row"><div class="r-title">${p.name || "TFR"} ${p.state ? "· " + p.state : ""}</div>
        <div class="r-sub">${(p.why || "").slice(0, 130)}</div></div>`;
    }).join("");
  }

  return { init, activate, deactivate };
})();
