/* search.js — global search in the top nav: 85k airports, live aircraft
   currently on the radar, and orbiting spacecraft (ISS, Tiangong, etc.). */
window.App = window.App || {};

App.search = (function () {
  let input, results, timer, items = [], active = -1, runSeq = 0;
  const MAX_AIRCRAFT = 6;
  const MAX_SPACE = 3;

  function init() {
    input = document.getElementById("globalSearch");
    results = document.getElementById("globalSearchResults");
    if (!input) return;
    input.placeholder = "Search airports, flights, callsigns, types, or satellites";
    input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => run(input.value), 180); });
    input.addEventListener("keydown", onKey);
    document.addEventListener("click", e => { if (!e.target.closest(".nav-search")) close(); });
  }

  function matchAircraft(q) {
    if (!App.data || !App.data.aircraft) return [];
    const needle = q.toUpperCase();
    const out = [];
    for (const a of App.data.aircraft) {
      const cs = (a.callsign || "").trim().toUpperCase();
      const hex = (a.icao24 || "").toUpperCase();
      const reg = (a.registration || "").trim().toUpperCase();
      const typ = (a.type || a.icao_type || "").trim().toUpperCase();
      if (!cs && !hex) continue;
      if (cs.includes(needle) || hex.includes(needle) || reg.includes(needle) || typ === needle) {
        out.push(aircraftItem(a, cs, hex, reg, typ));
      }
    }
    // exact/prefix callsign matches first, then cap to MAX_AIRCRAFT so the
    // best matches survive truncation instead of just the first N found.
    out.sort((a, b) => {
      const ap = a.callsign.startsWith(needle) ? 0 : 1, bp = b.callsign.startsWith(needle) ? 0 : 1;
      return ap - bp || a.callsign.localeCompare(b.callsign);
    });
    return out.slice(0, MAX_AIRCRAFT);
  }

  function matchSpace(q) {
    if (!App.space) return [];
    return App.space.find(q).slice(0, MAX_SPACE).map(s => ({ type: "satellite", ...s }));
  }

  function aircraftItem(a, cs, hex, reg, typ) {
    return {
      type: "aircraft", icao24: a.icao24,
      callsign: cs || reg || hex, registration: reg || "", acType: typ || "",
      alt: a.geo_altitude != null ? a.geo_altitude : a.baro_altitude,
      spd: a.velocity, ground: !!a.on_ground, lat: a.lat, lon: a.lon,
      remote: !!a.remote,
    };
  }

  async function run(q) {
    q = q.trim();
    if (q.length < 2) { close(); return; }
    const seq = ++runSeq;
    const spacecraft = matchSpace(q);
    const aircraft = matchAircraft(q);
    let airports = [];
    try { airports = await fetch("/api/airports/search?q=" + encodeURIComponent(q)).then(r => r.json()); }
    catch (e) { airports = []; }
    // The map is fed by a worldwide snapshot, so a contact can be missing from
    // it while it is plainly flying — most military sorties, and anything that
    // joined since the last sweep. Ask the live network by callsign, tail or
    // hex before reporting that there is no such aircraft.
    if (!aircraft.length && /^[A-Za-z0-9-]{3,8}$/.test(q)) {
      try {
        const d = await fetch("/api/aircraft/search?q=" + encodeURIComponent(q)).then(r => r.ok ? r.json() : null);
        for (const a of (d && d.aircraft) || []) {
          const cs = (a.callsign || "").trim().toUpperCase();
          const reg = (a.registration || "").trim().toUpperCase();
          const typ = (a.type || a.icao_type || "").trim().toUpperCase();
          aircraft.push(aircraftItem({ ...a, remote: true }, cs, (a.icao24 || "").toUpperCase(), reg, typ));
        }
      } catch (e) { /* the network lookup is an enhancement */ }
      if (aircraft.length > MAX_AIRCRAFT) aircraft.length = MAX_AIRCRAFT;
    }
    // OpenSky rows do not carry an ICAO type. Resolve a type-code query such
    // as B742 against the community network so a rare aircraft still appears.
    if (!aircraft.length && /^[A-Za-z0-9]{2,4}$/.test(q)) {
      try {
        const d = await fetch("/api/aircraft/type/" + encodeURIComponent(q.toUpperCase())).then(r => r.ok ? r.json() : null);
        for (const a of (d && d.aircraft) || []) {
          const cs = (a.callsign || "").trim().toUpperCase();
          const reg = (a.registration || "").trim().toUpperCase();
          const typ = (a.type || a.icao_type || "").trim().toUpperCase();
          if (typ !== q.toUpperCase()) continue;
          aircraft.push(aircraftItem({ ...a, remote: true }, cs, (a.icao24 || "").toUpperCase(), reg, typ));
        }
      } catch (e) { /* type lookup is an enhancement */ }
      if (aircraft.length > MAX_AIRCRAFT) aircraft.length = MAX_AIRCRAFT;
    }
    let flight = null;
    // A ticket number (AS123) is not a live callsign. Resolve it server-side
    // when the ordinary aircraft/airport search has nothing to show.
    if (!spacecraft.length && !aircraft.length && !airports.length && /^[A-Za-z]{2,3}\s*\d{1,4}[A-Z]?$/.test(q)) {
      try {
        const f = await fetch("/api/flight/" + encodeURIComponent(q.replace(/\s+/g, ""))).then(r => r.ok ? r.json() : null);
        if (f && (f.found || f.route)) flight = { type: "flight", ...f };
      } catch (e) { flight = null; }
    }
    if (seq !== runSeq) return;   // a newer keystroke won
    items = [...spacecraft, ...aircraft, ...airports.map(a => ({ type: "airport", ...a })), ...(flight ? [flight] : [])];
    renderList();
  }

  function renderList() {
    active = -1;
    if (!items.length) {
      results.innerHTML = "<div class='search-item dim'>no matches — try a flight, tail number, "
        + "callsign (incl. military), aircraft type, airport, or spacecraft name</div>";
      results.classList.remove("hidden"); return;
    }
    const esc = App.esc;
    results.innerHTML = items.map((a, i) => a.type === "aircraft" ? `
      <div class="search-item ac" data-i="${i}">
        <span class="si-icao">${esc(a.callsign)}</span>
        <span class="si-name">${esc([a.acType, a.registration].filter(Boolean).join(" · ")) || (a.ground ? "On the ground" : "In the sky right now")}</span>
        <span class="si-feeds">${a.alt != null ? Math.round(a.alt * 3.28084).toLocaleString() + " ft" : (a.ground ? "GND" : "—")}${a.spd != null ? " · " + Math.round(a.spd * 1.94384) + " kt" : ""}</span>
      </div>` : a.type === "satellite" ? `
      <div class="search-item sat" data-i="${i}">
        <span class="si-icao">${esc(a.name)}</span>
        <span class="si-name">${esc(a.kind || "Satellite")}${a.orbit ? " · " + esc(a.orbit) : ""}</span>
        <span class="si-feeds">${a.altitude_m != null ? Math.round(a.altitude_m / 1000).toLocaleString() + " km · " : ""}${a.norad_id ? "NORAD " + esc(a.norad_id) : ""}</span>
      </div>` : a.type === "flight" ? `
      <div class="search-item flight" data-i="${i}">
        <span class="si-icao">${esc(a.flight)}</span>
        <span class="si-name">${a.found ? "Track this live flight" : "Find this flight"}</span>
        <span class="si-feeds">${a.found ? "live aircraft · local ATC" : "route found · waiting for ADS-B"}</span>
      </div>` : `
      <div class="search-item" data-i="${i}">
        <span class="si-icao">${esc(a.ident)}</span>
        <span class="si-name">${esc(a.name)}</span>
        <span class="si-feeds">${esc([a.municipality, a.country].filter(Boolean).join(", "))}${a.iata ? " · " + esc(a.iata) : ""}${a.has_feeds ? (window.SKYWARD_BUILTIN ? " · ATC AUDIO" : " · LIVE AUDIO") : ""}</span>
      </div>`).join("");
    results.classList.remove("hidden");
    results.querySelectorAll(".search-item[data-i]").forEach(el =>
      el.addEventListener("click", () => choose(+el.dataset.i)));
  }

  function onKey(e) {
    if (results.classList.contains("hidden")) return;
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); choose(active >= 0 ? active : 0); }
    else if (e.key === "Escape") { close(); input.blur(); }
  }
  function move(d) {
    const els = results.querySelectorAll(".search-item[data-i]");
    if (!els.length) return;
    active = (active + d + els.length) % els.length;
    els.forEach((el, i) => el.classList.toggle("active", i === active));
    els[active].scrollIntoView({ block: "nearest" });
  }
  function choose(i) {
    const a = items[i]; if (!a) return;
    input.value = ""; close(); input.blur();
    if (a.type === "satellite") {
      if (App.router.parse().name !== "radar") App.router.go("/radar");
      if (App.radar && App.radar.focusSatellite) App.radar.focusSatellite(a);
    } else if (a.type === "aircraft") {
      if (App.router.parse().name !== "radar") App.router.go("/radar");
      // A type lookup can return a contact outside the current live snapshot;
      // add it to the shared store before centring the map on it. Result items
      // use `type` for the result kind, so restore the aircraft type code here.
      if (a.remote && !App.data.byIcao.has(a.icao24)) {
        App.data.trackAircraft(Object.assign({}, a, {
          type: a.acType || a.type,
          baro_altitude: a.alt,
          geo_altitude: a.alt,
          on_ground: a.ground,
        }));
      }
      App.radar.centerOn(a.icao24);
    } else if (a.type === "flight") {
      if (App.router.parse().name !== "radar") App.router.go("/radar");
      if (App.flight) { App.flight.open(a.flight); App.flight.track(a.flight); }
    } else {
      // An airport opens on the satellite map with its sheet in the sidebar,
      // instead of jumping into the full layout screen.
      if (App.router.parse().name !== "radar") App.router.go("/radar");
      App.radar.focusAirport(a);
    }
  }
  function close() {
    runSeq++;   // discard an in-flight search
    if (results) { results.classList.add("hidden"); results.innerHTML = ""; }
    active = -1;
  }

  return { init };
})();
