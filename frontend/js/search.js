/* search.js — global airport search (85k airports) in the top nav. */
window.App = window.App || {};

App.search = (function () {
  let input, results, timer, items = [], active = -1;

  function init() {
    input = document.getElementById("globalSearch");
    results = document.getElementById("globalSearchResults");
    if (!input) return;
    input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => run(input.value), 180); });
    input.addEventListener("keydown", onKey);
    document.addEventListener("click", e => { if (!e.target.closest(".nav-search")) close(); });
  }

  async function run(q) {
    q = q.trim();
    if (q.length < 2) { close(); return; }
    try { items = await fetch("/api/airports/search?q=" + encodeURIComponent(q)).then(r => r.json()); }
    catch (e) { items = []; }
    renderList();
  }

  function renderList() {
    active = -1;
    if (!items.length) { results.innerHTML = "<div class='search-item dim'>no matches</div>"; results.classList.remove("hidden"); return; }
    results.innerHTML = items.map((a, i) => `
      <div class="search-item" data-i="${i}">
        <span class="si-icao">${a.ident}</span>
        <span class="si-name">${a.name}</span>
        <span class="si-feeds">${[a.municipality, a.country].filter(Boolean).join(", ")}${a.iata ? " · " + a.iata : ""}${a.has_feeds ? " · 🎧" : ""}</span>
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
    App.router.go("/airport/" + a.ident);
  }
  function close() { if (results) { results.classList.add("hidden"); results.innerHTML = ""; } active = -1; }

  return { init };
})();
