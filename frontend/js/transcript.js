/* transcript.js — live ATC transcript drawer. Streams SSE from the local
   Whisper+Ollama pipeline, separates PILOT vs CONTROLLER, shows plain-English,
   and flags the addressed aircraft (turned blue on the scope/chart).
   The transcript log is persisted to sessionStorage so it survives a hard page
   reload (not just in-app navigation, which already keeps it since this panel
   lives outside the router's view containers). */
window.App = window.App || {};

App.transcript = (function () {
  let el, linesEl, statusEl, subEl, streamCtrl = null, capChecked = false, capable = false;
  let currentFeed = null;
  const recent = [];   // last transcript lines (objects), for AI chat context
  const LOG_KEY = "skyward.tx.log";
  const RUNWAY_RE = /\b(3[0-6]|[0-2]?[0-9])\s*([LRC])?\b/gi;

  function init() {
    el = document.getElementById("transcript");
    linesEl = document.getElementById("txLines");
    statusEl = document.getElementById("txStatus");
    subEl = document.getElementById("txSub");
    // ✕ minimizes the drawer (audio + transcript keep running) — reopen it
    // from the ▤ button on the mini player. Use the mini player's ■ to fully stop.
    document.getElementById("txClose").addEventListener("click", () => setVisible(false));
  }

  function botKey() {
    return App.settings ? App.settings.getBotKey() : "";
  }

  async function checkCap() {
    // Re-check (don't cache) once a visitor has set their own key — the
    // cached "not available" answer from before they added it would stick otherwise.
    if (capChecked && !botKey()) return capable;
    try {
      const c = await fetch("/api/transcribe/capability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: botKey() || undefined }),
      }).then(r => r.json());
      // AI is optional: Whisper runs locally, so the transcript works with
      // zero keys. The AI (any provider) only adds speaker labels + plain English.
      capable = c.whisper && c.ffmpeg !== false;
      window.__txcap = c;
    } catch (e) { capable = false; }
    capChecked = true;
    return capable;
  }

  function saveLog() {
    try {
      sessionStorage.setItem(LOG_KEY, JSON.stringify({ feed: currentFeed, lines: recent.slice(-80) }));
    } catch (e) { /* storage full/unavailable — non-fatal */ }
  }

  function loadLog(feedId) {
    try {
      const raw = sessionStorage.getItem(LOG_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return parsed.feed === feedId ? (parsed.lines || []) : [];
    } catch (e) { return []; }
  }

  // Keeps the map/chart's own floating controls (satellite toggle, scale
  // bar, zoom) clear of this drawer instead of letting it silently cover
  // them — see setOpen() below.
  function setOpen(v) {
    if (!el) return;
    el.classList.toggle("hidden", !v);
    document.body.classList.toggle("transcript-open", v);
    setTimeout(() => window.dispatchEvent(new Event("resize")), 210);
  }

  async function start(feedId, label) {
    if (window.SKYWARD_BUILTIN) {
      currentFeed = feedId;
      setOpen(true);
      subEl.textContent = label || feedId;
      linesEl.innerHTML = "";
      status("built-in mode — live transcript needs the live Skyward server", true);
      return;
    }
    const resuming = feedId === currentFeed;
    stopStream();
    currentFeed = feedId;
    setOpen(true);
    subEl.textContent = label || feedId;

    // Restore prior lines for this same feed (same airport/channel) instead of
    // wiping the log — this is what makes the transcript survive a reload.
    linesEl.innerHTML = "";
    recent.length = 0;
    const restored = loadLog(feedId);
    if (restored.length) {
      restored.forEach(d => addLine(d, /*persist*/ false));
      status(resuming ? "resumed — reconnecting…" : "restored previous session — reconnecting…");
    }

    const ok = await checkCap();
    if (currentFeed !== feedId) return;   // user started another feed while we checked
    if (!ok) {
      const c = window.__txcap || {};
      const why = !c.whisper ? "speech-to-text not installed"
        : "ffmpeg not installed";
      status(`unavailable — ${why}`, true);
      return;
    }
    status("starting…");
    startStream(feedId);
  }

  function handleEvent(d) {
    if (!d) return;
    if (d.type === "status") status(d.message);
    else if (d.type === "error") status("error: " + d.message, true);
    else if (d.type === "line") addLine(d);
  }

  // Stream the SSE response over fetch() instead of EventSource so the
  // visitor's key can go in the POST body/headers rather than the URL.
  async function startStream(feedId) {
    const ctrl = new AbortController();
    streamCtrl = ctrl;
    try {
      const res = await fetch("/api/transcribe/" + encodeURIComponent(feedId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: botKey() || undefined }),
        signal: ctrl.signal,
      });
      if (streamCtrl !== ctrl || ctrl.signal.aborted) return;
      if (!res.ok || !res.body) throw new Error("stream failed");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        // Don't let a superseded feed append lines to the new feed's drawer.
        if (currentFeed !== feedId || ctrl.signal.aborted) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = frame.split("\n").find(l => l.startsWith("data: "));
          if (!dataLine) continue;
          let d; try { d = JSON.parse(dataLine.slice(6)); } catch (e) { continue; }
          handleEvent(d);
        }
      }
      if (!ctrl.signal.aborted) status("stream ended (is the feed live?)", true);
    } catch (e) {
      if (!ctrl.signal.aborted) status("stream interrupted (is the feed live?)", true);
    } finally {
      if (streamCtrl === ctrl) streamCtrl = null;
    }
  }

  function stopStream() {
    if (streamCtrl) { streamCtrl.abort(); streamCtrl = null; }
  }

  function stop() {
    stopStream();
    currentFeed = null;
    recent.length = 0;
    try { sessionStorage.removeItem(LOG_KEY); } catch (e) { /* ignore */ }
    setOpen(false);
  }

  // Show/hide the drawer without touching the underlying SSE stream — audio
  // keeps playing and the transcript keeps building either way.
  function setVisible(v) { setOpen(v); }
  function toggleVisible() { if (el) setOpen(el.classList.contains("hidden")); }
  function isActive() { return !!currentFeed; }

  function status(msg, err) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.className = "tx-status" + (err ? " err" : "");
  }

  function addLine(d, persist) {
    const pilot = d.speaker === "PILOT";
    const ctrl = d.speaker === "CONTROLLER";
    const who = d.speaker_label || (pilot ? "PILOT" : ctrl ? "CONTROLLER" : "···");
    const row = document.createElement("div");
    row.className = "tx-line " + (pilot ? "pilot" : ctrl ? "ctrl" : "unk");
    const cs = d.callsign ? `<span class="tx-cs">${escapeHtml(d.callsign)}</span>` : "";
    row.innerHTML = `
      <div class="tx-who">${escapeHtml(who)} ${cs}</div>
      <div class="tx-raw">${escapeHtml(d.raw || "")}</div>
      ${d.explain ? `<div class="tx-explain">💬 ${escapeHtml(d.explain)}</div>` : ""}`;
    linesEl.appendChild(row);
    linesEl.scrollTop = linesEl.scrollHeight;
    // keep it bounded
    while (linesEl.children.length > 120) linesEl.removeChild(linesEl.firstChild);
    // record for AI chat context + persistence
    recent.push(d);
    if (recent.length > 80) recent.shift();
    if (persist !== false) saveLog();
    // highlight the plane ATC is addressing
    if (d.callsign) App.data.setActiveCallsign(d.callsign);
    // The flight tracker listens for its own callsign and shows whether the
    // pilot or the controller is talking right now.
    window.dispatchEvent(new CustomEvent("skyward:transcript", { detail: d }));
  }

  function recentText() {
    return recent.slice(-12).map(d => {
      const who = d.speaker_label || d.speaker || "···";
      const cs = d.callsign ? " [" + d.callsign + "]" : "";
      return `${who}${cs}: ${d.raw}`;
    }).join("\n");
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Called once at boot to pick back up a feed that was playing before a hard reload.
  function resumeIfAny(feedId, label) {
    if (!feedId) return;
    start(feedId, label);
  }

  return { init, start, stop, recentText, resumeIfAny, setVisible, toggleVisible, isActive };
})();
