/* settings.js — persistent user settings (localStorage) + the /settings page. */
window.App = window.App || {};

App.settings = (function () {
  const KEY = "atcscope.settings";
  const defaults = {
    homeMode: "geo",        // "geo" | "manual"
    homeLat: null, homeLon: null,
    radiusMi: 50,
    showTfr: true,
    showSua: false,
    defaultView: "scope",   // "scope" | "map"
    defaultRange: 100,
    audioEnabled: true,     // ATC audio + AI transcript
    botKey: "",             // Skyward Bot API key — stays in THIS browser only,
                             // never sent to or stored by the shared server.
  };
  let s = load();
  const listeners = [];

  function load() {
    try { return Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || "{}")); }
    catch (e) { return Object.assign({}, defaults); }
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(s)); }
  function get(k) { return s[k]; }
  function set(k, v) { s[k] = v; save(); listeners.forEach(cb => cb(k, v)); }
  function onChange(cb) { listeners.push(cb); }
  function getBotKey() { return (s.botKey || "").trim(); }

  // Apply location/radius on startup (called from app boot before locating).
  function applyLocation() {
    App.data.setRadius(s.radiusMi);
    if (s.homeMode === "manual" && s.homeLat != null && s.homeLon != null) {
      App.data.setHome(s.homeLat, s.homeLon);
      return true;      // manual home set; skip geolocation
    }
    return false;
  }

  /* ---- settings page ---- */
  function activate() { render(); }
  function deactivate() { }

  async function render() {
    const wrap = document.getElementById("settingsWrap");
    const botKey = getBotKey();
    const cap = await fetch("/api/transcribe/capability" + (botKey ? "?key=" + encodeURIComponent(botKey) : ""))
      .then(r => r.json()).catch(() => ({}));
    const st = App.data.status || {};
    wrap.innerHTML = `
      <h1 class="set-title">SETTINGS</h1>

      <div class="set-card key-card">
        <h2>🔑 SKYWARD BOT KEY</h2>
        <p class="set-note top">No terminal needed. Flight data already comes from several free sources —
          the only thing to add here is your own Skyward Bot key, which powers the live ATC transcript,
          ACARS explanations, and the airport chat. It's saved <b>only in this browser</b>, never on the server.</p>

        <div class="key-row">
          <div class="key-head">
            <span>Skyward Bot (AI transcript &amp; chat)</span>
            <span class="key-status ${cap.ollama ? "ok" : "off"}">${cap.ollama ? "● connected" : botKey ? "○ key saved, not reachable" : "○ not connected"}</span>
          </div>
          <div class="set-inline stack">
            <input id="setOllamaKey" type="password" autocomplete="off"
                   placeholder="${botKey ? "•••• key saved — paste a new one to replace it" : "Skyward Bot API key"}" />
          </div>
          <a class="key-help" href="https://ollama.com/settings/keys" target="_blank" rel="noopener">Get a free key at ollama.com →</a>
        </div>

        <div class="key-actions">
          <button id="keySave" class="key-save">Save &amp; connect</button>
          ${botKey ? `<button id="keyClear" class="lbtn ghost sm" type="button">Remove key</button>` : ""}
          <span id="keyStatus" class="key-save-status"></span>
        </div>
      </div>

      <div class="set-card">
        <h2>◉ LOCATION</h2>
        <label class="set-row"><span>Home position</span>
          <select id="setHomeMode">
            <option value="geo" ${s.homeMode === "geo" ? "selected" : ""}>Use my location (GPS)</option>
            <option value="manual" ${s.homeMode === "manual" ? "selected" : ""}>Set manually</option>
          </select>
        </label>
        <div id="setManual" class="set-row ${s.homeMode === "manual" ? "" : "hidden"}">
          <span>Lat / Lon</span>
          <div class="set-inline">
            <input id="setLat" type="number" step="0.001" placeholder="lat" value="${s.homeLat ?? ""}" />
            <input id="setLon" type="number" step="0.001" placeholder="lon" value="${s.homeLon ?? ""}" />
          </div>
        </div>
        <label class="set-row"><span>Near radius (mi)</span>
          <input id="setRadius" type="number" min="10" max="500" step="10" value="${s.radiusMi}" />
        </label>
      </div>

      <div class="set-card">
        <h2>🗺 MAP LAYERS</h2>
        <label class="set-row toggle"><span>Temporary Flight Restrictions (TFRs)</span>
          <input id="setTfr" type="checkbox" ${s.showTfr ? "checked" : ""} /></label>
        <label class="set-row toggle"><span>Special-use airspace (restricted / MOA / warning)</span>
          <input id="setSua" type="checkbox" ${s.showSua ? "checked" : ""} /></label>
      </div>

      <div class="set-card">
        <h2>📡 RADAR</h2>
        <label class="set-row"><span>Default view</span>
          <select id="setView">
            <option value="scope" ${s.defaultView === "scope" ? "selected" : ""}>Scope (radar)</option>
            <option value="map" ${s.defaultView === "map" ? "selected" : ""}>Map</option>
          </select></label>
        <label class="set-row"><span>Default range (scope)</span>
          <select id="setRange">
            ${[50, 100, 200, 400].map(r => `<option value="${r}" ${s.defaultRange === r ? "selected" : ""}>${r} nm</option>`).join("")}
          </select></label>
      </div>

      <div class="set-card">
        <h2>🎧 AUDIO &amp; AI</h2>
        <label class="set-row toggle"><span>Enable ATC audio + live AI transcript</span>
          <input id="setAudio" type="checkbox" ${s.audioEnabled ? "checked" : ""} /></label>
        <div class="set-note">Turn this off for public/shared hosting. Transcription needs
          speech-to-text + Skyward Bot.</div>
      </div>

      <div class="set-card">
        <h2>⚙ SYSTEM</h2>
        <div class="set-kv"><span>Flight data</span><b>${st.authenticated ? "OpenSky (authenticated)" : "free ADS-B networks"}</b></div>
        <div class="set-kv"><span>Poll interval</span><b>${st.poll_interval || "—"}s</b></div>
        <div class="set-kv"><span>Speech-to-text</span><b class="${cap.whisper ? "ok" : "bad"}">${cap.whisper ? "ready · " + cap.whisper_model : "not installed"}</b></div>
        <div class="set-kv"><span>Skyward Bot (AI explain/chat)</span><b class="${cap.ollama ? "ok" : "bad"}">${cap.ollama ? "ready · " + cap.ollama_model : "not running"}</b></div>
        <div class="set-note">Flight data auto-selects the best available source — no key needed. Add your
          Skyward Bot key above to unlock the AI features.</div>
      </div>`;

    wire();
  }

  function wire() {
    const q = id => document.getElementById(id);

    q("keySave").addEventListener("click", async () => {
      const btn = q("keySave"), statusEl = q("keyStatus");
      const val = q("setOllamaKey").value.trim();
      if (!val) {
        statusEl.textContent = "Enter a key first."; statusEl.className = "key-save-status warn";
        return;
      }
      btn.disabled = true; btn.textContent = "Connecting…";
      statusEl.textContent = ""; statusEl.className = "key-save-status";
      set("botKey", val);
      try {
        const cap = await fetch("/api/transcribe/capability?key=" + encodeURIComponent(val)).then(r => r.json());
        if (cap.ollama) { statusEl.textContent = "✓ Saved — connected."; statusEl.className = "key-save-status ok"; }
        else { statusEl.textContent = "Saved, but couldn't reach Skyward Bot with that key."; statusEl.className = "key-save-status warn"; }
      } catch (e) {
        statusEl.textContent = "Saved (couldn't verify right now)."; statusEl.className = "key-save-status warn";
      } finally {
        btn.disabled = false; btn.textContent = "Save & connect";
        render();
      }
    });

    if (q("keyClear")) q("keyClear").addEventListener("click", () => { set("botKey", ""); render(); });

    q("setHomeMode").addEventListener("change", e => {
      set("homeMode", e.target.value);
      q("setManual").classList.toggle("hidden", e.target.value !== "manual");
      if (e.target.value === "geo") App.data.locate();
    });
    const applyManual = () => {
      const la = parseFloat(q("setLat").value), lo = parseFloat(q("setLon").value);
      if (!isNaN(la) && !isNaN(lo)) { set("homeLat", la); set("homeLon", lo); App.data.setHome(la, lo); }
    };
    q("setLat").addEventListener("change", applyManual);
    q("setLon").addEventListener("change", applyManual);
    q("setRadius").addEventListener("change", e => {
      const v = Math.max(5, +e.target.value || 50); set("radiusMi", v); App.data.setRadius(v);
    });
    q("setTfr").addEventListener("change", e => set("showTfr", e.target.checked));
    q("setSua").addEventListener("change", e => set("showSua", e.target.checked));
    q("setView").addEventListener("change", e => set("defaultView", e.target.value));
    q("setRange").addEventListener("change", e => set("defaultRange", +e.target.value));
    q("setAudio").addEventListener("change", e => set("audioEnabled", e.target.checked));
  }

  return { activate, deactivate, get, set, onChange, applyLocation, getBotKey };
})();
