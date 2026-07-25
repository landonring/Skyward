/* audio.js — mini ATC audio player (LiveATC via the local proxy).
   The "now playing" feed is persisted to sessionStorage and auto-resumed on
   boot, so a hard page reload (not just in-app navigation) picks the audio
   and transcript back up instead of silently dropping them. */
window.App = window.App || {};

App.audio = (function () {
  let el, box, now, meta;
  const KEY = "skyward.audio.now";

  function init() {
    el = document.getElementById("audioEl");
    box = document.getElementById("miniAudio");
    now = document.getElementById("audioNow");
    meta = document.getElementById("audioMeta");
    document.getElementById("audioStop").addEventListener("click", stop);
    document.getElementById("audioTxToggle").addEventListener("click", () => {
      if (App.transcript) App.transcript.toggleVisible();
    });
    el.addEventListener("error", () => { meta.textContent = "⚠ unavailable"; });
  }

  function play(feedId, label, ident) {
    if (App.settings && !App.settings.get("audioEnabled")) {
      box.classList.remove("hidden");
      now.innerHTML = "ATC audio is disabled in Settings.";
      meta.textContent = "";
      return;
    }
    el.src = "/api/audio/" + encodeURIComponent(feedId);
    el.play().catch(() => {});
    box.classList.remove("hidden");
    now.innerHTML = `<b>● LIVE</b> ${ident} ${label}`;
    meta.textContent = "buffering…";
    el.addEventListener("playing", () => { meta.textContent = "streaming"; }, { once: true });
    // start the live transcript + AI explanation for this feed
    if (App.transcript) App.transcript.start(feedId, `${ident} ${label}`);
    try { sessionStorage.setItem(KEY, JSON.stringify({ feedId, label, ident })); } catch (e) { /* ignore */ }
  }

  function stop() {
    el.pause(); el.removeAttribute("src"); el.load();
    box.classList.add("hidden");
    if (App.transcript) App.transcript.stop();
    try { sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ }
  }

  // Re-attach to whatever feed was playing before a hard page reload. Browser
  // autoplay policy may block the actual <audio> element from starting
  // without a fresh user gesture, but the transcript stream (server-side,
  // independent of the <audio> tag) resumes regardless.
  function resume() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch (e) { /* ignore */ }
    if (!saved || !saved.feedId) return;
    play(saved.feedId, saved.label, saved.ident);
    meta.textContent = "reconnecting…";
  }

  return { init, play, stop, resume };
})();
