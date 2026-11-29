/* flight.js — follow one passenger flight.
   Enter a ticket number (AS123, UA 456, BAW178, …). The backend resolves it to
   a live ADS-B callsign, returns the current aircraft/route/nearest airport,
   and this controller keeps the map, the airport ATC feed and the pilot/
   controller transcript status in sync while the flight moves. */
window.App = window.App || {};

App.flight = (function () {
  const REFRESH_MS = 12000;
  const TALK_MS = 26000;
  let active = false, loading = false, number = "", data = null;
  let timer = null, seq = 0, followed = "", autoAudio = true;
  let audioKey = "", audioOwned = "";
  let autoChoice = null;   // what auto-ATC selected (or why it could not)
  let atcSeq = 0;          // discards probe results for an old flight/feed
  let talkTimer = null;
  let el = {};

  function init() {
    el = {
      panel: document.getElementById("flightPanel"),
      button: document.getElementById("flightBtn"),
      close: document.getElementById("flightClose"),
      form: document.getElementById("flightForm"),
      input: document.getElementById("flightInput"),
      error: document.getElementById("flightError"),
      info: document.getElementById("flightInfo"),
      flightId: document.getElementById("fpFlight"),
      airline: document.getElementById("fpAirline"),
      route: document.getElementById("fpRoute"),
      phase: document.getElementById("fpPhase"),
      updated: document.getElementById("fpUpdated"),
      progress: document.getElementById("fpProgressFill"),
      alt: document.getElementById("fpAlt"),
      speed: document.getElementById("fpSpeed"),
      heading: document.getElementById("fpHeading"),
      aircraft: document.getElementById("fpAircraft"),
      remaining: document.getElementById("fpRemaining"),
      eta: document.getElementById("fpEta"),
      atcIdent: document.getElementById("fpAtcIdent"),
      atcName: document.getElementById("fpAtcName"),
      atcStatus: document.getElementById("fpAtcStatus"),
      nearby: document.getElementById("fpNearby"),
      audioToggle: document.getElementById("fpAudioToggle"),
      talk: document.getElementById("fpTalk"),
      talkLabel: document.getElementById("fpTalkLabel"),
      talkTime: document.getElementById("fpTalkTime"),
      last: document.getElementById("fpLast"),
      airportLink: document.getElementById("fpAirportLink"),
      stop: document.getElementById("flightStop"),
    };
    if (!el.panel || !el.form) return;
    el.button && el.button.addEventListener("click", () => {
      if (el.panel.classList.contains("hidden")) open();
      else close();
    });
    el.close && el.close.addEventListener("click", close);
    el.form.addEventListener("submit", e => {
      e.preventDefault();
      track(el.input.value);
    });
    el.audioToggle && el.audioToggle.addEventListener("click", toggleAudio);
    el.stop && el.stop.addEventListener("click", () => stop(true));
    window.addEventListener("skyward:transcript", onTranscript);
  }

  function setSidePanel(open) {
    const panel = document.getElementById("radarPanel");
    if (!panel) return;
    panel.classList.toggle("flight-open", open);
    if (open) {
      panel.classList.remove("collapsed");
      const toggle = document.getElementById("radarPanelToggle");
      if (toggle) toggle.textContent = "›";
    }
  }

  function open(prefill) {
    if (el.panel) el.panel.classList.remove("hidden");
    setSidePanel(true);
    if (prefill && el.input) el.input.value = prefill;
    if (!active && el.input) setTimeout(() => el.input.focus(), 20);
  }

  function close() {
    stop(true);
  }

  function normalize(value) {
    return String(value || "").replace(/[\s-]+/g, "").toUpperCase();
  }

  function fail(message) {
    if (!el.error) return;
    el.error.textContent = message;
    el.error.classList.remove("hidden");
  }

  function clearFail() {
    if (el.error) { el.error.textContent = ""; el.error.classList.add("hidden"); }
  }

  async function track(value) {
    const wanted = normalize(value);
    if (!/^[A-Z0-9]{2,8}$/.test(wanted)) {
      fail("Enter a flight number like AS123 or BAW178.");
      return;
    }
    number = wanted;
    if (el.input) el.input.value = wanted;
    // A new lookup supersedes the old one even if its request is still open.
    seq++;
    loading = false;
    clearInterval(timer); timer = null;
    atcSeq++;
    autoChoice = null;
    if (audioOwned && App.audio) App.audio.stop();
    audioOwned = ""; audioKey = "";
    if (App.mapGl && App.mapGl.isTracking) {
      App.mapGl.setTracking(false);
      document.dispatchEvent(new CustomEvent("globe:tracking", { detail: false }));
    }
    if (App.data) App.data.clearSelection();
    followed = "";
    active = true;
    data = null;
    setTalk("idle", "WAITING FOR ATC", "");
    if (el.last) el.last.textContent = "Pilot and controller calls will appear here when the live transcript hears your flight.";
    clearFail();
    if (el.info) el.info.classList.add("hidden");
    if (el.atcStatus) el.atcStatus.removeAttribute("title");
    if (el.panel) el.panel.classList.remove("hidden");
    setSidePanel(true);
    await load(true);
    if (active) {
      clearInterval(timer);
      timer = setInterval(() => load(false), REFRESH_MS);
    }
  }

  async function load(first) {
    if (!active || loading) return;
    const my = ++seq;
    loading = true;
    try {
      const res = await fetch("/api/flight/" + encodeURIComponent(number));
      if (my !== seq || !active) return;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `Server error ${res.status}.`);
      }
      const result = await res.json();
      if (my !== seq || !active) return;
      data = result;
      if (!result.found) {
        showRouteOnly(result);
        return;
      }
      clearFail();
      render(result);
      follow(result);
      syncAtc(result.atc);
    } catch (e) {
      if (my !== seq || !active) return;
      fail((e && e.message) || "Could not look up that flight.");
    } finally {
      loading = false;
    }
  }

  function showRouteOnly(result) {
    const route = result.route;
    if (route) {
      if (el.info) el.info.classList.remove("hidden");
      if (el.flightId) el.flightId.textContent = result.flight;
      if (el.airline) el.airline.textContent = route.airline || "route found";
      if (el.route) el.route.textContent = routeLabel(route) || "Route found — no live aircraft yet.";
      if (el.phase) el.phase.textContent = "NOT AIRBORNE";
      if (el.updated) el.updated.textContent = "searching for ADS-B…";
      if (el.progress) el.progress.style.width = "0%";
      if (el.alt) el.alt.textContent = "—";
      if (el.speed) el.speed.textContent = "—";
      if (el.heading) el.heading.textContent = "—";
      if (el.aircraft) el.aircraft.textContent = "—";
      if (el.remaining) el.remaining.textContent = "—";
      if (el.eta) el.eta.textContent = "—";
      if (el.atcIdent) el.atcIdent.textContent = "—";
      if (el.atcName) el.atcName.textContent = "No live position yet.";
      if (el.atcStatus) el.atcStatus.textContent = "Listening starts when the aircraft is visible.";
      if (el.nearby) el.nearby.textContent = "—";
      if (el.last) el.last.textContent = "No live aircraft yet; calls will appear when the transcript hears this flight.";
      if (el.airportLink) el.airportLink.href = "/airport";
      setTalk("idle", "WAITING FOR AIRCRAFT", "");
    } else {
      if (el.info) el.info.classList.add("hidden");
    }
    fail(result.message || "No live ADS-B contact for this flight right now.");
  }

  function routeLabel(route) {
    if (!route) return "";
    const o = route.origin || {}, d = route.destination || {};
    const from = o.iata || o.ident || "?";
    const to = d.iata || d.ident || "?";
    return `${from} → ${to}`;
  }

  function aircraftLabel(d) {
    const a = d.aircraft || {};
    const bits = [a.type, a.registration, a.operator].filter(Boolean);
    return bits.length ? bits.join(" · ") : (a.callsign || "—");
  }

  function fmtNum(value, digits = 0) {
    const n = Number(value);
    if (!isFinite(n)) return "—";
    return n.toLocaleString([], { maximumFractionDigits: digits });
  }

  function fmtEta(min) {
    if (min == null || !isFinite(Number(min))) return "—";
    const m = Math.max(0, Math.round(Number(min)));
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
  }

  function render(d) {
    if (el.info) el.info.classList.remove("hidden");
    const route = d.route || {};
    if (el.flightId) el.flightId.textContent = (route.flight_number || d.flight || number);
    if (el.airline) el.airline.textContent = route.airline || "live aircraft";
    if (el.route) {
      const routeText = routeLabel(route);
      const progress = d.progress_pct == null ? "" : ` · ${Math.round(d.progress_pct)}%`;
      const stale = route.stale ? " · route may be outdated" : "";
      el.route.textContent = routeText ? `${routeText}${progress}${stale}` : (d.aircraft.callsign || "");
    }
    if (el.phase) el.phase.textContent = d.phase || "LIVE";
    if (el.updated) el.updated.textContent = `updated ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
    if (el.progress) el.progress.style.width = `${Math.max(0, Math.min(100, Number(d.progress_pct) || 0))}%`;
    const p = d.position || {};
    if (el.alt) el.alt.textContent = p.altitude_ft == null ? "—" : `${fmtNum(p.altitude_ft)} ft`;
    if (el.speed) el.speed.textContent = p.speed_kt == null ? "—" : `${fmtNum(p.speed_kt)} kt`;
    if (el.heading) el.heading.textContent = p.heading == null ? "—" : `${fmtNum(p.heading)}°`;
    if (el.aircraft) el.aircraft.textContent = aircraftLabel(d);
    if (el.remaining) el.remaining.textContent = d.remaining_nm == null ? "—" : `${fmtNum(d.remaining_nm)} nm`;
    if (el.eta) el.eta.textContent = fmtEta(d.eta_min);
    const atc = d.atc;
    if (el.atcIdent) el.atcIdent.textContent = atc ? atc.ident : "—";
    if (el.atcName) el.atcName.textContent = atc
      ? [atc.name, atc.role === "arrival" ? "arrival field" : atc.role === "departure" ? "departure field" : `${fmtNum(atc.distance_nm, 1)} nm away`].filter(Boolean).join(" · ")
      : "No nearby airport with a curated feed.";
    paintAtc(atc);
    if (el.nearby) {
      el.nearby.textContent = "";
      const nearby = d.nearby_airports || [];
      if (!nearby.length) el.nearby.textContent = "—";
      nearby.forEach(ap => {
        const link = document.createElement("a");
        link.href = `/airport/${encodeURIComponent(ap.ident)}`;
        link.dataset.route = "";
        link.textContent = ap.iata || ap.ident;
        const small = document.createElement("small");
        small.textContent = ap.distance_nm == null ? ""
          : ap.distance_nm < 1 ? "<1 nm" : `${Math.round(ap.distance_nm)} nm`;
        link.appendChild(small);
        link.title = ap.name || ap.ident || "";
        el.nearby.appendChild(link);
      });
    }
    if (el.airportLink) {
      const ident = atc && atc.ident;
      el.airportLink.href = ident ? `/airport/${encodeURIComponent(ident)}` : "/airport";
    }
  }

  function follow(d) {
    const a = d.aircraft || {}, p = d.position || {};
    if (!a.icao24 || p.lat == null || p.lon == null) return;
    const tracked = {
      icao24: a.icao24,
      callsign: a.callsign || d.flight,
      lat: p.lat,
      lon: p.lon,
      on_ground: !!p.on_ground,
      geo_altitude: p.altitude_ft == null ? null : p.altitude_ft / 3.28084,
      baro_altitude: p.altitude_ft == null ? null : p.altitude_ft / 3.28084,
      velocity: p.speed_kt == null ? null : p.speed_kt / 1.94384,
      true_track: p.heading,
      vertical_rate: p.vertical_fpm == null ? null : p.vertical_fpm / 196.8504,
      squawk: p.squawk,
      origin_country: null,
      category: null,
    };
    if (followed !== a.icao24) {
      followed = a.icao24;
      if (App.radar && App.radar.followFlight) App.radar.followFlight(tracked);
    } else if (App.data && App.data.trackAircraft) {
      App.data.trackAircraft(tracked);
    }
  }

  function paintAtc(atc) {
    if (!el.atcStatus) return;
    const feed = atc && atc.selected_feed;
    el.atcStatus.removeAttribute("title");
    if (!feed) {
      el.atcStatus.textContent = "No local feed — audio will start near an airport.";
      return;
    }
    if (!autoAudio) {
      el.atcStatus.textContent = `AUTO ATC OFF · ${feed.label} available`;
      return;
    }
    const key = `${atc.ident}:${feed.id}`;
    const choice = autoChoice && autoChoice.key === key ? autoChoice : null;
    if (!choice) {
      el.atcStatus.textContent = `AUTO ATC · ${feed.label}`;
      return;
    }
    if (choice.pending) {
      el.atcStatus.textContent = `AUTO ATC · checking ${choice.feed.label}…`;
      return;
    }
    if (choice.offline) {
      el.atcStatus.textContent = `ATC OFFLINE · ${feed.label}`;
      el.atcStatus.title = (choice.reason || "Feed unavailable") +
        ". LiveATC feeds change often; try again later.";
      return;
    }
    el.atcStatus.textContent = `AUTO ATC · ${choice.feed.label}`;
    if (choice.feed.id !== feed.id) {
      el.atcStatus.title = `${feed.label} is offline — using ${choice.feed.label}.`;
    }
  }

  async function syncAtc(atc) {
    const feed = atc && atc.selected_feed;
    if (!feed) {
      atcSeq++;
      autoChoice = null;
      if (audioOwned && App.audio) App.audio.stop();
      audioOwned = "";
      audioKey = "";
      paintAtc(atc);
      return;
    }
    const key = `${atc.ident}:${feed.id}`;
    if (!autoAudio) {
      atcSeq++;
      autoChoice = null;
      if (audioOwned && App.audio) App.audio.stop();
      audioOwned = ""; audioKey = "";
      paintAtc(atc);
      return;
    }
    if (audioKey === key) {
      paintAtc(atc);
      return;
    }

    atcSeq++;
    audioKey = key;
    autoChoice = { key, feed, pending: true };
    if (audioOwned && App.audio) App.audio.stop();
    audioOwned = "";
    paintAtc(atc);
    const token = atcSeq;

    // Probe first, then point <audio> at the chosen mount. Starting the media
    // element immediately made a dead LiveATC feed show up as a console 404;
    // trying the other feeds at the same airport also keeps auto-ATC useful
    // when the preferred ground/approach channel is temporarily down.
    const choices = [];
    [feed, ...((atc && atc.feeds) || [])].forEach(candidate => {
      if (candidate && candidate.id && !choices.some(c => c.id === candidate.id)) {
        choices.push(candidate);
      }
    });
    let chosen = null, reason = "";
    for (const candidate of choices) {
      let verdict = null;
      try {
        const res = await fetch("/api/audio/" + encodeURIComponent(candidate.id) + "/probe",
          { cache: "no-store" });
        verdict = await res.json().catch(() => null);
      } catch (e) { /* treat an unreachable probe as unavailable */ }
      if (!active || token !== atcSeq || audioKey !== key) return;
      if (verdict && verdict.ok) { chosen = candidate; break; }
      if (verdict && verdict.reason) reason = verdict.reason;
    }
    if (!active || token !== atcSeq || audioKey !== key) return;

    if (chosen) {
      autoChoice = { key, feed: chosen, selected: feed, fallback: chosen.id !== feed.id };
      audioOwned = `${atc.ident}:${chosen.id}`;
      if (App.audio) App.audio.play(chosen.id, chosen.label, atc.ident, { immediate: true });
    } else {
      autoChoice = { key, feed, selected: feed, offline: true,
        reason: reason || "this feed is offline on LiveATC right now" };
      audioOwned = key;
      if (App.audio && App.audio.unavailable) {
        App.audio.unavailable(feed.id, feed.label, atc.ident, autoChoice.reason);
      }
    }
    paintAtc(atc);
  }

  function toggleAudio() {
    autoAudio = !autoAudio;
    if (el.audioToggle) {
      el.audioToggle.textContent = autoAudio ? "AUTO ON" : "AUTO OFF";
      el.audioToggle.classList.toggle("active", autoAudio);
    }
    if (!autoAudio) {
      atcSeq++;
      autoChoice = null;
      if (audioOwned && App.audio) App.audio.stop();
      audioOwned = ""; audioKey = "";
      if (el.atcStatus) {
        el.atcStatus.textContent = "AUTO ATC OFF";
        el.atcStatus.removeAttribute("title");
      }
    } else if (data && data.atc) {
      audioKey = "";
      autoChoice = null;
      syncAtc(data.atc);
    }
  }

  function matches(callsign) {
    if (!data || !data.found || !callsign) return false;
    const wanted = normalize(callsign);
    if (!wanted) return false;
    const a = data.aircraft || {};
    const r = data.route || {};
    const known = [a.callsign, a.registration, data.flight, r.callsign, r.callsign_iata, r.flight_number]
      .map(normalize).filter(Boolean);
    if (known.includes(wanted)) return true;

    // The keyless transcript often writes the spoken airline ("ALASKA608")
    // while ADS-B broadcasts the ICAO callsign ("ASA608"). Compare the flight
    // number and the airline aliases, not just the raw string.
    const spoken = wanted.match(/^(.*?)(\d{1,4}[A-Z]?)$/);
    if (!spoken) return false;
    const prefix = spoken[1], num = spoken[2];
    const aliases = new Set();
    const add = s => { const n = normalize(s); if (n) aliases.add(n); };
    add(r.airline_icao); add(r.callsign_iata); add(data.flight);
    if (r.callsign) add(String(r.callsign).replace(/\d+[A-Z]?$/, ""));
    if (data.flight) add(String(data.flight).replace(/\d+[A-Z]?$/, ""));
    if (r.airline) {
      const words = String(r.airline).toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter(Boolean);
      add(words[0]);
      add(words.join(""));
      add(words[0] + "AIRLINES");
    }
    const telephony = {
      ASA: ["ALASKA"], DAL: ["DELTA"], UAL: ["UNITED"], AAL: ["AMERICAN"],
      SWA: ["SOUTHWEST"], JBU: ["JETBLUE"], BAW: ["SPEEDBIRD", "BRITISH"],
      DLH: ["LUFTHANSA"], AFR: ["AIRFRANS", "AIRFRANCE"], KLM: ["KLM"],
      UAE: ["EMIRATES"], QFA: ["QANTAS"], ACA: ["AIRCANADA"],
      ANA: ["ALLNIPPON"], JAL: ["JAPANAIR"], KAL: ["KOREANAIR", "KOREAN"],
      CPA: ["CATHAY"], SIA: ["SINGAPORE"], THY: ["TURKISH"],
      RYR: ["RYANAIR"], EZY: ["EASY"], WJA: ["WESTJET"], AMX: ["AEROMEXICO"],
    };
    const code = normalize(r.airline_icao)
      || normalize(String(data.flight || "").replace(/\d+[A-Z]?$/, ""))
      || normalize(String(a.callsign || "").replace(/\d+[A-Z]?$/, ""));
    (telephony[code] || []).forEach(add);
    return known.some(c => {
      const m = c.match(/^(.*?)(\d{1,4}[A-Z]?)$/);
      return m && m[2] === num && (m[1] === prefix || aliases.has(prefix));
    });
  }

  function setTalk(kind, label, time) {
    if (!el.talk) return;
    el.talk.className = `fp-talk ${kind || "idle"}`;
    if (el.talkLabel) el.talkLabel.textContent = label || "WAITING FOR ATC";
    if (el.talkTime) el.talkTime.textContent = time || "";
  }

  function onTranscript(event) {
    const d = event.detail;
    if (!active || !matches(d.callsign)) return;
    const speaker = String(d.speaker || "").toUpperCase();
    const when = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    if (speaker === "PILOT") setTalk("pilot", "YOUR PILOT IS TALKING", when);
    else if (speaker === "CONTROLLER") setTalk("controller", "ATC IS TALKING", when);
    else setTalk("idle", "ATC TRAFFIC HEARD", when);
    if (el.last) el.last.textContent = `${d.speaker_label || d.speaker || "ATC"} ${d.callsign ? `· ${d.callsign}` : ""}: ${d.raw || ""}`;
    clearTimeout(talkTimer);
    talkTimer = setTimeout(() => setTalk("idle", "WAITING FOR ATC", ""), TALK_MS);
  }

  function stop(hide) {
    active = false;
    loading = false;
    clearInterval(timer); timer = null;
    clearTimeout(talkTimer); talkTimer = null;
    atcSeq++;
    autoChoice = null;
    seq++;
    if (audioOwned && App.audio) App.audio.stop();
    audioOwned = ""; audioKey = "";
    if (App.mapGl && App.mapGl.isTracking) {
      App.mapGl.setTracking(false);
      document.dispatchEvent(new CustomEvent("globe:tracking", { detail: false }));
    }
    if (followed && App.data) App.data.clearSelection();
    followed = "";
    data = null;
    if (hide && el.panel) el.panel.classList.add("hidden");
    if (hide) setSidePanel(false);
    if (el.atcStatus) el.atcStatus.removeAttribute("title");
    if (el.info) el.info.classList.add("hidden");
    clearFail();
    setTalk("idle", "WAITING FOR ATC", "");
    if (el.last) el.last.textContent = "Pilot and controller calls will appear here when the live transcript hears your flight.";
    if (el.input) el.input.value = "";
  }

  return { init, open, track, stop: () => stop(true) };
})();
