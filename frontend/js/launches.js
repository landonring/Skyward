/* launches.js — the next rocket launches, listed on the radar sidebar.
   The backend caches Launch Library 2 (thespacedevs); the countdown is
   computed here so it ticks every second without another request. Clicking a
   launch centres the globe on its pad. */
window.App = window.App || {};

App.launches = (function () {
  const REFRESH_MS = 5 * 60 * 1000;
  const MAX_ROWS = 6;
  let rows = [];
  let meta = { source: "", updated: null, error: null };
  let started = false, timer = null, ticker = null, inFlight = null;

  function board() { return document.getElementById("launchBoard"); }

  function countdown(unix, now) {
    if (!unix) return "TBD";
    const s = unix - now;
    if (s < -3600) return "LIFTED";
    if (s <= 0) return "LIFTOFF";
    const d = Math.floor(s / 86400);
    if (d >= 1) return "T-" + d + "d " + Math.floor((s % 86400) / 3600) + "h";
    const h = Math.floor(s / 3600);
    if (h >= 1) return "T-" + h + "h " + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + "m";
    return "T-" + Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
  }

  function when(unix) {
    if (!unix) return "date TBD";
    return new Date(unix * 1000).toLocaleString([], {
      weekday: "short", hour: "2-digit", minute: "2-digit",
    });
  }

  function tag(r) {
    const s = String(r.status || "TBD").toUpperCase();
    return s === "GO" ? "GO" : s === "TBC" ? "TBC" : s === "TBD" ? "TBD" : s.slice(0, 8);
  }

  function render() {
    const host = board();
    if (!host) return;
    if (!rows.length) {
      host.innerHTML = '<div class="lb-head"><span>NEXT LAUNCHES</span></div>' +
        '<div class="lb-empty">' +
        (meta.error ? "Launch schedule unavailable." : "Loading the launch schedule…") +
        "</div>";
      return;
    }
    const now = Date.now() / 1000;
    host.innerHTML =
      '<div class="lb-head"><span>NEXT LAUNCHES</span><small>' + rows.length + " scheduled</small></div>" +
      rows.slice(0, MAX_ROWS).map((r, i) => `
        <button type="button" class="lb-row" data-i="${i}" title="${App.esc(r.description || r.name || "")}">
          <span class="lb-when">
            <b data-net="${r.net_unix || ""}">${App.esc(countdown(r.net_unix, now))}</b>
            <em>${App.esc(when(r.net_unix))}</em>
          </span>
          <span class="lb-copy">
            <b>${App.esc(r.name || "Launch")}</b>
            <small>${App.esc([r.provider, r.pad || r.location].filter(Boolean).join(" · "))}</small>
          </span>
          <span class="lb-tag">${App.esc(tag(r))}</span>
        </button>`).join("");
    host.querySelectorAll(".lb-row").forEach(el =>
      el.addEventListener("click", () => pick(+el.dataset.i)));
  }

  /* Only the countdown changes once a second; rewriting the whole list would
     throw away hover and focus on every tick. */
  function tick() {
    const host = board();
    if (!host) return;
    const now = Date.now() / 1000;
    host.querySelectorAll(".lb-when b[data-net]").forEach(el => {
      const net = Number(el.dataset.net);
      if (!net) return;
      el.textContent = countdown(net, now);
      el.classList.toggle("imminent", net - now <= 0);
    });
  }

  /* A row opens the full mission sheet and puts its pad on the globe. */
  function pick(i) {
    const r = rows[i];
    if (!r) return;
    if (App.radar && App.radar.focusLaunch) App.radar.focusLaunch(r);
  }

  function load() {
    if (inFlight) return inFlight;
    inFlight = fetch("/api/launches?limit=8", { cache: "no-store" })
      .then(r => r.ok ? r.json() : Promise.reject(new Error("launches " + r.status)))
      .then(d => {
        rows = Array.isArray(d.launches) ? d.launches : [];
        meta = { source: d.source || "", updated: d.updated || null, error: d.error || null };
        render();
        // The globe draws the pads, so it needs every schedule refresh.
        window.dispatchEvent(new CustomEvent("skyward:launches"));
      })
      .catch(err => {
        // Keep whatever is already listed; note the failed refresh instead of
        // turning a working board into an error state.
        meta = Object.assign({}, meta, { error: String((err && err.message) || err) });
        render();
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  function start() {
    if (started) return;
    started = true;
    load();
    timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, REFRESH_MS);
    ticker = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") { tick(); load(); }
    });
  }

  function stop() {
    started = false;
    if (timer) clearInterval(timer);
    if (ticker) clearInterval(ticker);
    timer = ticker = null;
  }

  return {
    start, stop, load, countdown, when,
    get launches() { return rows; },
    get meta() { return meta; },
  };
})();
