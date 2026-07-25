/* app.js — boot: init modules, load data, wire router + nav status. */
window.App = window.App || {};

(function () {
  function updateNav() {
    const el = document.getElementById("navStatus");
    if (!el) return;
    const s = App.data.status || {};
    if (s.error) { el.textContent = "◌ OFFLINE"; el.className = "nav-status err"; }
    else if (s.authenticated) { el.textContent = "● LIVE"; el.className = "nav-status ok"; }
    else { el.textContent = "◍ ANON"; el.className = "nav-status warn"; }
  }

  async function boot() {
    App.audio.init();
    App.transcript.init();
    App.radar.init();
    App.dashboard.init();
    App.airportview.init();
    App.search.init();

    await App.data.loadStatus();
    updateNav();
    App.data.onUpdate(updateNav);

    // Apply saved settings (radius + manual home). Only geolocate if not manual.
    const manualHome = App.settings.applyLocation();
    if (!manualHome) await App.data.locate();
    // Prime a data region so every view has traffic even before radar opens.
    App.data.setRegion(App.data.home.lat, App.data.home.lon, 100);
    App.data.loadTfr();
    App.data.refreshGlobal();
    setInterval(() => App.data.refreshGlobal(), 5 * 60 * 1000);

    App.router.init();
    App.audio.resume();   // pick back up a feed that was playing before a reload
  }

  window.addEventListener("DOMContentLoaded", boot);
})();
