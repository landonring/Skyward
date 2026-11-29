/* settings.js — persistent user settings (localStorage) + the /settings page. */
window.App = window.App || {};

App.settings = (function () {
  const KEY = "atcscope.settings";
  const PLANE_COLORS = [
    { hex: "#e8f4ff", name: "Ice white" },
    { hex: "#7fd8ff", name: "Sky cyan" },
    { hex: "#6bffb0", name: "Mint green" },
    { hex: "#ffd166", name: "Amber" },
    { hex: "#ff9705", name: "Orange" },
    { hex: "#ff6ec7", name: "Pink" },
    { hex: "#b69cff", name: "Violet" },
  ];
  const defaults = {
    homeMode: "geo",        // "geo" | "manual"
    homeLat: null, homeLon: null,
    radiusMi: 50,
    showTfr: true,
    showSua: false,
    showSpace: true,       // satellites and space stations on the globe
    showWeather: false,    // precipitation radar + SIGMET/AIRMET polygons
    alertsEnabled: true,   // desktop alerts for live events
    defaultView: "scope",   // "scope" | "map"
    defaultRange: 100,
    audioEnabled: true,     // ATC audio + AI transcript
    botKey: "",             // Skyward Bot API key — stays in THIS browser and is
                             // sent per-request; never stored by the server.
    filterAirliner: true, filterPrivate: true, filterMilitary: true, filterHeli: true,
    basemap: "dark",          // dark | sat | street
    planeColor: "",           // "" = altitude colours; otherwise #rrggbb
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

  // POST the key in the body — never as a query string, which would be
  // written to the server's access log.
  async function capability(key) {
    try {
      const res = await fetch("/api/transcribe/capability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: key || undefined }),
      });
      return await res.json();
    } catch (e) {
      return {};
    }
  }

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
    const cap = await capability(botKey);
    const st = App.data.status || {};
    const builtin = !!(st.embedded || window.SKYWARD_BUILTIN);
    wrap.innerHTML = `
      <header class="set-head">
        <div class="page-eyebrow">Preferences</div>
        <h1 class="set-title">Settings</h1>
        <p class="set-sub">Tune the radar, audio and AI to your setup.</p>
      </header>

      <div class="set-card key-card">
        <h2>AI ASSISTANT</h2>
        <p class="set-note top">No key required — the live transcript runs locally. Add a provider key to unlock
          plain-English explanations and airport chat. It stays in this browser.</p>

        <div class="key-row">
          <div class="key-head">
            <span>API key <em class="key-optional">Optional</em></span>
            <span class="key-status ${cap.ollama ? "ok" : "off"}">${cap.ollama ? "Connected · " + App.esc(cap.ai_provider || "") : botKey ? "Saved · not reachable" : "Not connected"}</span>
          </div>
          <div class="set-inline stack">
            <input id="setOllamaKey" type="password" autocomplete="off"
                   placeholder="${botKey ? "•••••••• saved — paste a new key to replace" : "Paste an API key"}" />
          </div>
          <span class="key-help">OpenAI · Anthropic · Gemini · Groq · OpenRouter · Mistral · DeepSeek · xAI · Together · Ollama</span>
        </div>

        <div class="key-actions">
          <button id="keySave" class="key-save">Save &amp; connect</button>
          ${botKey ? `<button id="keyClear" class="lbtn ghost sm" type="button">Remove key</button>` : ""}
          <span id="keyStatus" class="key-save-status"></span>
        </div>
      </div>

      <div class="set-card">
        <h2>LOCATION</h2>
        <label class="set-row"><span>Home position</span>
          <select id="setHomeMode">
            <option value="geo" ${s.homeMode === "geo" ? "selected" : ""}>Use my location (GPS)</option>
            <option value="manual" ${s.homeMode === "manual" ? "selected" : ""}>Set manually</option>
          </select>
        </label>
        <div id="setManual" class="set-row ${s.homeMode === "manual" ? "" : "hidden"}">
          <span>Lat / Lon</span>
          <div class="set-inline">
            <input id="setLat" type="number" min="-90" max="90" step="0.001" placeholder="lat" value="${s.homeLat ?? ""}" />
            <input id="setLon" type="number" min="-180" max="180" step="0.001" placeholder="lon" value="${s.homeLon ?? ""}" />
          </div>
        </div>
        <label class="set-row"><span>Near radius (mi)</span>
          <input id="setRadius" type="number" min="10" max="500" step="10" value="${s.radiusMi}" />
        </label>
      </div>

      <div class="set-card">
        <h2>MAP LAYERS</h2>
        <label class="set-row toggle"><span>Temporary Flight Restrictions (TFRs)</span>
          <input id="setTfr" type="checkbox" ${s.showTfr ? "checked" : ""} /></label>
        <label class="set-row toggle"><span>Special-use airspace (restricted / MOA / warning)</span>
          <input id="setSua" type="checkbox" ${s.showSua ? "checked" : ""} /></label>
        <label class="set-row toggle"><span>Satellites and space stations</span>
          <input id="setSpace" type="checkbox" ${s.showSpace !== false ? "checked" : ""} /></label>
        <label class="set-row toggle"><span>Weather radar + SIGMET/AIRMET</span>
          <input id="setWeather" type="checkbox" ${s.showWeather ? "checked" : ""} /></label>
        <div class="set-note">Shows the latest precipitation mosaic and active aviation hazard areas on the map.</div>
      </div>

      <div class="set-card">
        <h2>LIVE DESK</h2>
        <label class="set-row toggle"><span>Desktop alerts for emergencies, go-arounds and watchlist matches</span>
          <input id="setAlerts" type="checkbox" ${s.alertsEnabled !== false ? "checked" : ""} /></label>
        <div class="set-note">The event log always runs. Browser notification permission is requested separately from the EVENTS desk.</div>
      </div>

      <div class="set-card">
        <h2>RADAR</h2>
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
        <h2>AIRCRAFT</h2>
        <label class="set-row"><span>Contact color</span>
          <div class="set-color">
            <input id="setPlaneColor" type="color" value="${s.planeColor || "#e8f4ff"}" aria-label="Aircraft contact color" />
            <button id="setPlaneColorReset" type="button">ALTITUDE COLORS</button>
          </div>
        </label>
        <div id="setPlaneColorPresets" class="set-presets" role="group" aria-label="Aircraft color presets">
          ${PLANE_COLORS.map(c => `<button type="button" class="set-swatch" data-color="${c.hex}"
            style="--swatch:${c.hex}" title="${c.name}" aria-label="${c.name}"
            aria-pressed="${(s.planeColor || "").toLowerCase() === c.hex ? "true" : "false"}"></button>`).join("")}
        </div>
        <div class="set-note">Tints normal aircraft on the scope and map. Emergencies stay red and
          aircraft transmitting on the active ATC feed stay blue. ALTITUDE COLORS restores the default.</div>
      </div>

      <div class="set-card">
        <h2>AUDIO &amp; AI</h2>
        <label class="set-row toggle"><span>Enable ATC audio + live AI transcript</span>
          <input id="setAudio" type="checkbox" ${s.audioEnabled ? "checked" : ""} /></label>
        <div class="set-note">Turn this off for public/shared hosting. Transcription needs
          speech-to-text only — AI explanations are optional.</div>
      </div>

      <div class="set-card">
        <h2>SYSTEM</h2>
        <div class="set-kv"><span>Flight data</span><b>${builtin ? "Built-in snapshot" : st.authenticated ? "OpenSky (authenticated)" : "free ADS-B networks"}</b></div>
        <div class="set-kv"><span>Poll interval</span><b>${builtin ? "snapshot" : (st.poll_interval || "—") + "s"}</b></div>
        <div class="set-kv"><span>Speech-to-text</span><b class="${cap.whisper && cap.ffmpeg !== false ? "ok" : "bad"}">${builtin ? "live mode only" : cap.whisper && cap.ffmpeg !== false ? "ready · " + App.esc(cap.whisper_model) : !cap.whisper ? "not installed" : "ffmpeg missing"}</b></div>
        <div class="set-kv"><span>AI explainer &amp; chat</span><b class="${cap.ollama ? "ok" : "off"}">${builtin ? "live mode only" : cap.ollama ? "ready · " + App.esc(cap.ai_provider || "") + " · " + App.esc(cap.ollama_model) : "optional · not connected"}</b></div>
        <div class="set-note">${builtin
          ? "This build is running from bundled data, so it opens without a Mac or server. Live traffic refreshes, ATC audio, transcripts and AI need the live server."
          : "Flight data auto-selects the best available source — no key needed. The ATC transcript runs locally with no key. Add any provider's key above to unlock AI explanations."}</div>
      </div>

      <div class="set-card install-card">
        <h2>INSTALL ON IPHONE</h2>
        ${App.pwa && App.pwa.standalone()
          ? `<div class="install-ok">✓ Installed — Skyward is running full-screen from your Home Screen.</div>`
          : `<p class="set-note top">Skyward installs like a native app: full-screen radar, dark status bar,
              and an app-shell cache so it opens instantly.</p>
            <ol class="install-steps">
              <li>Open Skyward in <b>Safari</b> on your iPhone.</li>
              <li>Tap the <b>Share</b> button in the toolbar.</li>
              <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
            </ol>
            <div class="install-note">A local Wi-Fi address works too. For the offline app-shell cache and
              automatic updates, use your HTTPS Skyward link — not a local file.</div>`}
      </div>

      <div class="set-card">
        <h2>UPDATES</h2>
        <div class="set-kv"><span>This version</span><b id="updCurrent">${App.esc(st.version || "—")}</b></div>
        <div class="set-kv"><span>Latest release</span><b id="updLatest">—</b></div>
        <div class="key-actions">
          <button id="updCheck" class="key-save" type="button">Check for updates</button>
          <span id="updStatus" class="key-save-status"></span>
        </div>
        <div class="set-note">Updates install in place when Skyward is running as the Mac app. Otherwise this opens the release page.</div>
      </div>

      <div class="set-card">
        <h2>REPORT A BUG</h2>
        <p class="set-note top">Found something broken? Describe it below and it goes straight to the
          developer — no account or email required.</p>
        <div class="set-inline stack">
          <input id="bugTitle" type="text" maxlength="120" placeholder="Short summary (e.g. &quot;Search doesn't find KJFK&quot;)" />
          <textarea id="bugDesc" rows="4" maxlength="2000"
            placeholder="What happened? What did you expect instead? Steps to reproduce help a lot."></textarea>
        </div>
        <div class="key-actions">
          <button id="bugSubmit" class="key-save">Send report</button>
          <span id="bugStatus" class="key-save-status"></span>
        </div>
      </div>`;

    wire();
    if (builtin) {
      const keyCard = wrap.querySelector(".key-card");
      if (keyCard) keyCard.innerHTML = `
        <h2>AI ASSISTANT</h2>
        <p class="set-note top">AI explanations and airport chat are available in live mode. The built-in app has no AI backend.</p>`;
      const audio = document.getElementById("setAudio");
      if (audio) {
        audio.disabled = true;
        const card = audio.closest(".set-card");
        const note = card && card.querySelector(".set-note");
        if (note) note.textContent = "ATC audio and the live transcript are available in live mode.";
      }
    }
  }

  function setStatusUpd(text, kind) {
    const el = document.getElementById("updStatus");
    if (!el) return;
    el.textContent = text || "";
    el.className = "key-save-status" + (kind ? " " + kind : "");
  }

  function syncPlaneSwatches(value) {
    const active = String(value || "").toLowerCase();
    document.querySelectorAll("#setPlaneColorPresets .set-swatch").forEach(btn => {
      const on = btn.dataset.color.toLowerCase() === active;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function wire() {
    const q = id => document.getElementById(id);

    document.querySelectorAll("#setPlaneColorPresets .set-swatch").forEach(btn => {
      btn.addEventListener("click", () => {
        const value = btn.dataset.color;
        q("setPlaneColor").value = value;
        set("planeColor", value);
        syncPlaneSwatches(value);
      });
    });
    syncPlaneSwatches(s.planeColor);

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
      let msg = "", cls = "key-save-status warn";
      try {
        const cap = await capability(val);
        if (cap.ollama) { msg = "✓ Saved — connected."; cls = "key-save-status ok"; }
        else {
          msg = "Saved, but Skyward Bot isn't answering" +
            (cap.ollama_error ? " — " + cap.ollama_error : " with that key") + ".";
        }
      } catch (e) {
        msg = "Saved (couldn't verify right now).";
      }
      // Re-render so the "Remove key" button and capability status update,
      // then put the save result back (render clears the status span).
      await render();
      const after = q("keyStatus");
      if (after) { after.textContent = msg; after.className = cls; }
    });

    if (q("keyClear")) q("keyClear").addEventListener("click", () => { set("botKey", ""); render(); });

    q("setHomeMode").addEventListener("change", e => {
      set("homeMode", e.target.value);
      q("setManual").classList.toggle("hidden", e.target.value !== "manual");
      if (e.target.value === "geo") App.data.locate();
    });
    const applyManual = () => {
      const latEl = q("setLat"), lonEl = q("setLon");
      const la = parseFloat(latEl.value), lo = parseFloat(lonEl.value);
      const valid = !isNaN(la) && !isNaN(lo) && la >= -90 && la <= 90 && lo >= -180 && lo <= 180;
      latEl.setCustomValidity(valid || isNaN(la) ? "" : "Latitude must be between -90 and 90.");
      lonEl.setCustomValidity(valid || isNaN(lo) ? "" : "Longitude must be between -180 and 180.");
      if (valid) { set("homeLat", la); set("homeLon", lo); App.data.setHome(la, lo); }
    };
    q("setLat").addEventListener("change", applyManual);
    q("setLon").addEventListener("change", applyManual);
    q("setRadius").addEventListener("change", e => {
      const v = Math.min(500, Math.max(10, +e.target.value || 50));
      e.target.value = v;
      set("radiusMi", v); App.data.setRadius(v);
    });
    q("setTfr").addEventListener("change", e => set("showTfr", e.target.checked));
    q("setSua").addEventListener("change", e => set("showSua", e.target.checked));
    q("setSpace").addEventListener("change", e => set("showSpace", e.target.checked));
    q("setWeather").addEventListener("change", e => set("showWeather", e.target.checked));
    q("setAlerts").addEventListener("change", e => set("alertsEnabled", e.target.checked));
    q("setView").addEventListener("change", e => set("defaultView", e.target.value));
    q("setRange").addEventListener("change", e => set("defaultRange", +e.target.value));
    q("setPlaneColor").addEventListener("change", e => {
      const value = /^#[0-9a-f]{6}$/i.test(e.target.value) ? e.target.value : "";
      set("planeColor", value);
      syncPlaneSwatches(value);
    });
    q("setPlaneColorReset").addEventListener("click", () => {
      set("planeColor", "");
      q("setPlaneColor").value = "#e8f4ff";
      syncPlaneSwatches("");
    });
    q("setAudio").addEventListener("change", e => set("audioEnabled", e.target.checked));

    if (q("updCheck") && App.update) {
      q("updCheck").addEventListener("click", async () => {
        const btn = q("updCheck");
        btn.disabled = true; btn.textContent = "Checking…";
        setStatusUpd("");
        await App.update.check(true);
        btn.disabled = false; btn.textContent = "Check for updates";
      });
      App.update.syncSettings();
    }

    q("bugSubmit").addEventListener("click", async () => {
      const btn = q("bugSubmit"), statusEl = q("bugStatus");
      const title = q("bugTitle").value.trim(), description = q("bugDesc").value.trim();
      if (!title || !description) {
        statusEl.textContent = "Please fill in both fields."; statusEl.className = "key-save-status warn";
        return;
      }
      btn.disabled = true; btn.textContent = "Sending…";
      statusEl.textContent = ""; statusEl.className = "key-save-status";
      try {
        // Bug reports go straight to the deployed site (cross-origin) — the
        // admin panel that reviews them only lives there now, not locally.
        await fetch("https://skyward.landonringeisen.workers.dev/api/issues", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, description, page: location.pathname }),
        }).then(r => { if (!r.ok) throw new Error(); return r.json(); });
        q("bugTitle").value = ""; q("bugDesc").value = "";
        statusEl.textContent = "✓ Thanks — sent to the developer."; statusEl.className = "key-save-status ok";
      } catch (e) {
        statusEl.textContent = "Couldn't send — try again in a bit."; statusEl.className = "key-save-status warn";
      } finally {
        btn.disabled = false; btn.textContent = "Send report";
      }
    });
  }

  return { activate, deactivate, get, set, onChange, applyLocation, getBotKey };
})();
