/* admin.js — owner-only control panel: live usage stats + ad slot editor. */
(function () {
  const SLOT_LABELS = {
    landing_footer: "Landing page — footer",
  };

  const q = id => document.getElementById(id);
  let statTimer = null;

  async function api(path, opts) {
    const r = await fetch(path, Object.assign({ headers: { "Content-Type": "application/json" } }, opts));
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.detail || r.statusText); }
    return r.json();
  }

  async function boot() {
    q("loginForm").addEventListener("submit", onLogin);
    q("logoutBtn").addEventListener("click", onLogout);
    document.querySelectorAll(".admin-tab").forEach(t => t.addEventListener("click", () => switchTab(t.dataset.tab)));
    q("marqueeAdd").addEventListener("click", () => addMarqueeRow({ sponsor: "", text: "", link: "" }));
    q("marqueeSave").addEventListener("click", saveMarquee);

    const cap = await api("/api/admin/enabled").catch(() => ({ enabled: false }));
    if (!cap.enabled) q("loginDisabled").classList.remove("hidden");

    // If already logged in (cookie still valid), stats will succeed.
    try { await api("/api/admin/stats"); showDash(); } catch (e) { /* show login */ }
  }

  async function onLogin(e) {
    e.preventDefault();
    q("loginError").classList.add("hidden");
    try {
      await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password: q("loginPassword").value }) });
      showDash();
    } catch (err) {
      q("loginError").textContent = err.message || "Login failed";
      q("loginError").classList.remove("hidden");
    }
  }

  async function onLogout() {
    await api("/api/admin/logout", { method: "POST" }).catch(() => {});
    clearInterval(statTimer);
    q("dashScreen").classList.add("hidden");
    q("loginScreen").classList.remove("hidden");
  }

  function showDash() {
    q("loginScreen").classList.add("hidden");
    q("dashScreen").classList.remove("hidden");
    refreshStats();
    statTimer = setInterval(refreshStats, 8000);
    loadAds();
  }

  function switchTab(name) {
    document.querySelectorAll(".admin-tab").forEach(t => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".admin-panel").forEach(p => p.classList.add("hidden"));
    q("tab-" + name).classList.remove("hidden");
  }

  async function refreshStats() {
    let s; try { s = await api("/api/admin/stats"); } catch (e) { return; }
    const cards = [
      ["Active now", s.active_now, "people hitting the app in the last 5 min"],
      ["Live ATC listeners", s.active_listeners, "open transcript streams right now"],
      ["Requests served", s.total_requests.toLocaleString(), "since this server started"],
      ["Uptime", fmtUptime(s.uptime_seconds), "server process"],
      ["Flight data", s.opensky.authenticated ? "OpenSky (authenticated)" : "backup networks", s.opensky.last_error || "no errors"],
    ];
    q("statGrid").innerHTML = cards.map(([label, val, sub]) => `
      <div class="stat-card"><div class="stat-val">${val}</div><div class="stat-lbl">${label}</div><div class="stat-sub">${sub}</div></div>
    `).join("");
  }
  function fmtUptime(sec) {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  async function loadAds() {
    const data = await api("/api/ads");
    q("slotList").innerHTML = Object.keys(SLOT_LABELS).map(id => {
      const s = data.slots[id] || {};
      return `
      <div class="slot-card" data-id="${id}">
        <div class="slot-head">
          <span>${SLOT_LABELS[id]}</span>
          <label class="slot-toggle"><input type="checkbox" class="s-enabled" ${s.enabled ? "checked" : ""} /> Enabled</label>
        </div>
        <input class="s-sponsor" placeholder="Sponsor name" value="${esc(s.sponsor)}" />
        <input class="s-text" placeholder="Ad text" value="${esc(s.text)}" />
        <input class="s-link" placeholder="https://link-when-clicked.com" value="${esc(s.link)}" />
        <div class="slot-actions"><button class="key-save sm slot-save">Save</button><span class="slot-status"></span></div>
      </div>`;
    }).join("");
    q("slotList").querySelectorAll(".slot-card").forEach(card => {
      card.querySelector(".slot-save").addEventListener("click", () => saveSlot(card));
    });

    q("marqueeList").innerHTML = "";
    (data.marquee || []).forEach(addMarqueeRow);
    if (!data.marquee || !data.marquee.length) addMarqueeRow({ sponsor: "", text: "", link: "" });
  }

  async function saveSlot(card) {
    const id = card.dataset.id;
    const statusEl = card.querySelector(".slot-status");
    statusEl.textContent = "Saving…";
    try {
      await api("/api/admin/ads/slot/" + id, {
        method: "POST",
        body: JSON.stringify({
          enabled: card.querySelector(".s-enabled").checked,
          sponsor: card.querySelector(".s-sponsor").value,
          text: card.querySelector(".s-text").value,
          link: card.querySelector(".s-link").value,
        }),
      });
      statusEl.textContent = "✓ Saved";
      statusEl.className = "slot-status ok";
    } catch (e) {
      statusEl.textContent = "Failed"; statusEl.className = "slot-status warn";
    }
    setTimeout(() => { statusEl.textContent = ""; }, 2500);
  }

  function addMarqueeRow(item) {
    const row = document.createElement("div");
    row.className = "marquee-row";
    row.innerHTML = `
      <input class="m-sponsor" placeholder="Sponsor" value="${esc(item.sponsor)}" />
      <input class="m-text" placeholder="Text" value="${esc(item.text)}" />
      <input class="m-link" placeholder="Link" value="${esc(item.link)}" />
      <button class="m-remove" title="Remove">✕</button>`;
    row.querySelector(".m-remove").addEventListener("click", () => row.remove());
    q("marqueeList").appendChild(row);
  }

  async function saveMarquee() {
    const items = Array.from(q("marqueeList").querySelectorAll(".marquee-row")).map(r => ({
      sponsor: r.querySelector(".m-sponsor").value,
      text: r.querySelector(".m-text").value,
      link: r.querySelector(".m-link").value,
    })).filter(it => it.text.trim());
    const statusEl = q("marqueeStatus");
    statusEl.textContent = "Saving…"; statusEl.className = "key-save-status";
    try {
      await api("/api/admin/ads/marquee", { method: "POST", body: JSON.stringify({ items }) });
      statusEl.textContent = "✓ Saved"; statusEl.className = "key-save-status ok";
    } catch (e) {
      statusEl.textContent = "Failed"; statusEl.className = "key-save-status warn";
    }
  }

  function esc(s) { return String(s || "").replace(/"/g, "&quot;"); }

  window.addEventListener("DOMContentLoaded", boot);
})();
