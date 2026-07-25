/* transcript.js — live ATC transcript drawer. Streams SSE from the local
   Whisper+Ollama pipeline, separates PILOT vs CONTROLLER, shows plain-English,
   and flags the addressed aircraft (turned blue on the scope/chart).
   The transcript log is persisted to sessionStorage so it survives a hard page
   reload (not just in-app navigation, which already keeps it since this panel
   lives outside the router's view containers). */
window.App = window.App || {};

App.transcript = (function () {
  let el, linesEl, statusEl, subEl, es = null, capChecked = false, capable = false;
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

  function botKeyParam() {
    const k = App.settings ? App.settings.getBotKey() : "";
    return k ? "?key=" + encodeURIComponent(k) : "";
  }

  async function checkCap() {
    // Re-check (don't cache) once a visitor has set their own key — the
    // cached "not available" answer from before they added it would stick otherwise.
    if (capChecked && !App.settings.getBotKey()) return capable;
    try {
      const c = await fetch("/api/transcribe/capability" + botKeyParam()).then(r => r.json());
      capable = c.whisper && c.ollama;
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

  async function start(feedId, label) {
    const resuming = feedId === currentFeed;
    stopStream();
    currentFeed = feedId;
    el.classList.remove("hidden");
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
    if (!ok) {
      const c = window.__txcap || {};
      status(`unavailable — ${!c.whisper ? "speech-to-text not installed" : "add your Skyward Bot key in Settings"}`, true);
      return;
    }
    status("starting…");
    es = new EventSource("/api/transcribe/" + encodeURIComponent(feedId) + botKeyParam());
    es.onmessage = ev => {
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d.type === "status") status(d.message);
      else if (d.type === "error") status("error: " + d.message, true);
      else if (d.type === "line") addLine(d);
    };
    es.onerror = () => { status("stream interrupted (is the feed live?)", true); };
  }

  function stopStream() {
    if (es) { es.close(); es = null; }
  }

  function stop() {
    stopStream();
    currentFeed = null;
    recent.length = 0;
    try { sessionStorage.removeItem(LOG_KEY); } catch (e) { /* ignore */ }
    if (el) el.classList.add("hidden");
  }

  // Show/hide the drawer without touching the underlying SSE stream — audio
  // keeps playing and the transcript keeps building either way.
  function setVisible(v) { if (el) el.classList.toggle("hidden", !v); }
  function toggleVisible() { if (el) setVisible(el.classList.contains("hidden")); }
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
    const cs = d.callsign ? `<span class="tx-cs">${d.callsign}</span>` : "";
    row.innerHTML = `
      <div class="tx-who">${who} ${cs}</div>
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
    // highlight any runway mentioned (airport ground chart listens for this)
    const rw = extractRunway(d.raw);
    if (rw && App.airportview && App.airportview.flashRunway) App.airportview.flashRunway(rw);
  }

  // Best-effort runway ident extraction from a raw ATC line, e.g.
  // "cleared to land runway two two left" / "hold short of 4R" -> "22L" / "04R"
  function extractRunway(text) {
    if (!text) return null;
    const t = text.toLowerCase();
    if (!/runway|rwy|hold short|cleared.*land|cleared.*takeoff|line up/.test(t)) return null;
    const WORDS = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5",
      six: "6", seven: "7", eight: "8", nine: "9", niner: "9" };
    let norm = t.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|niner)\b/g, w => WORDS[w]);
    norm = norm.replace(/\bleft\b/g, "L").replace(/\bright\b/g, "R").replace(/\bcenter\b/g, "C");
    const m = norm.match(/\b(runway|rwy)\s*(\d{1,2})\s*([lrc])?\b/i) || norm.match(/\b(\d{1,2})\s*([lrc])\b/i);
    if (!m) return null;
    const num = (m[2] && /^\d+$/.test(m[2])) ? m[2] : m[1];
    const suf = (m[3] || m[2] || "").toUpperCase().replace(/[^LRC]/g, "");
    if (!/^\d{1,2}$/.test(num)) return null;
    return num.padStart(2, "0") + suf;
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
