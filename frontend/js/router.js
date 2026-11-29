/* router.js — path-based SPA routing: /radar, /dashboard, /airport, /airport/:icao */
window.App = window.App || {};

App.router = (function () {
  let current = null;
  const views = {
    radar: { el: "view-radar", mod: () => App.radar },
    dashboard: { el: "view-dashboard", mod: () => App.dashboard },
    airport: { el: "view-airport", mod: () => App.airportview },
    settings: { el: "view-settings", mod: () => App.settings },
  };

  function parse(path) {
    path = path || location.pathname;
    const seg = path.replace(/^\/+/, "").split("/");
    if (!seg[0]) return { name: "radar" };
    if (seg[0] === "dashboard") return { name: "dashboard" };
    if (seg[0] === "settings") return { name: "settings" };
    if (seg[0] === "airport") return { name: "airport", param: seg[1] ? decodeURIComponent(seg[1]).toUpperCase() : null };
    if (seg[0] === "radar") return { name: "radar" };
    return { name: "radar" };
  }

  function show(route) {
    if (current && views[current.name]) {
      const m = views[current.name].mod();
      if (m && m.deactivate) m.deactivate();
    }
    Object.values(views).forEach(v => document.getElementById(v.el).classList.add("hidden"));
    const v = views[route.name];
    document.getElementById(v.el).classList.remove("hidden");
    document.querySelectorAll(".tab").forEach(t => {
      const on = t.getAttribute("href") === "/" + route.name;
      t.classList.toggle("active", on);
      if (on) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
    });
    current = route;
    v.mod().activate(route.param);
  }

  function go(path) {
    history.pushState({}, "", path);
    show(parse(path));
  }

  function init() {
    document.addEventListener("click", e => {
      const a = e.target.closest("[data-route]");
      if (!a) return;
      e.preventDefault();
      go(a.getAttribute("href"));
    });
    window.addEventListener("popstate", () => show(parse()));
    show(parse());
  }

  return { init, go, parse };
})();
