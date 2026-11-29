/* audio.js — mini ATC audio player (LiveATC via the local proxy).
   The "now playing" feed is persisted to sessionStorage and auto-resumed on
   boot, so a hard page reload (not just in-app navigation) picks the audio
   and transcript back up instead of silently dropping them. */
window.App = window.App || {};

App.audio = (function () {
  let el, box, now, meta;
  let current = null;            // { feedId, label, ident } for retries + errors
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
    el.addEventListener("error", onAudioError);
    // The status line doubles as a retry button.
    meta.style.cursor = "pointer";
    meta.title = "Click to retry";
    meta.addEventListener("click", () => {
      if (current) play(current.feedId, current.label, current.ident);
    });
  }

  // A silent <audio> element gives no reason, so ask the proxy why it couldn't
  // reach the stream — it knows the difference between "offline" and "the
  // LiveATC host is unreachable from this network".
  async function onAudioError() {
    meta.textContent = "⚠ unavailable";
    if (!current) return;
    try {
      const r = await fetch("/api/audio/" + encodeURIComponent(current.feedId) + "/probe");
      const j = await r.json();
      meta.textContent = j && j.reason ? "⚠ " + j.reason : "⚠ unavailable — click to retry";
      // LiveATC's edge node is blocked from some networks (corporate, some
      // ISPs). Nothing in the app can route around that, so say what does.
      meta.title = meta.textContent +
        " — click to retry; a VPN or a different network fixes this";
    } catch (e) {
      meta.textContent = "⚠ unavailable — click to retry";
    }
  }

  function play(feedId, label, ident, opts) {
    if (window.SKYWARD_BUILTIN) {
      current = null;
      el.pause(); el.removeAttribute("src"); el.load();
      box.classList.remove("hidden");
      now.textContent = "ATC audio is available in live mode.";
      meta.textContent = "The built-in app has no audio proxy.";
      if (App.transcript) App.transcript.stop();
      return;
    }
    if (App.settings && !App.settings.get("audioEnabled")) {
      // Setting was turned off mid-session: don't leave the previous feed
      // playing behind a "disabled" message.
      el.pause(); el.removeAttribute("src"); el.load();
      if (App.transcript) App.transcript.stop();
      try { sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ }
      box.classList.remove("hidden");
      now.innerHTML = "ATC audio is disabled in Settings.";
      meta.textContent = "";
      return;
    }
    current = { feedId, label, ident };
    el.pause();
    el.removeAttribute("src");
    el.load();
    box.classList.remove("hidden");
    now.innerHTML = `<b>● LIVE</b> ${App.esc(ident)} ${App.esc(label)}`;
    meta.textContent = "connecting…";
    // Flight mode is triggered by a user gesture and then resolves the airport
    // asynchronously. Starting the stream immediately preserves the best chance
    // of the browser allowing playback instead of losing the gesture behind a
    // preflight probe. A dead feed still reports through the normal error path.
    if (opts && opts.immediate) { startStream(feedId, ident, label); return; }
    // Ask the proxy whether the feed can be opened before pointing the audio
    // element at it. A dead mount answered the media request with a 404/503,
    // which showed up in the console as a failed resource and left a silent
    // player behind a "buffering…" label that never changed.
    fetch("/api/audio/" + encodeURIComponent(feedId) + "/probe")
      .then(r => r.json())
      .then(j => {
        if (!current || current.feedId !== feedId) return;
        if (j && j.ok === false) {
          meta.textContent = "⚠ " + (j.reason || "unavailable");
          meta.title = meta.textContent + " — click to retry";
          if (App.transcript) App.transcript.stop();
          return;
        }
        startStream(feedId, ident, label);
      })
      .catch(() => startStream(feedId, ident, label));
  }

  function startStream(feedId, ident, label) {
    el.src = "/api/audio/" + encodeURIComponent(feedId);
    el.play().catch(() => {
      // Autoplay policy can still refuse a stream started after an async flight
      // lookup. The transcript keeps running; make the mini player the retry.
      meta.textContent = "tap to start audio";
      meta.title = "Tap here to start the live feed";
    });
    meta.textContent = "buffering…";
    el.addEventListener("playing", () => { meta.textContent = "streaming"; }, { once: true });
    // start the live transcript + AI explanation for this feed
    if (App.transcript) App.transcript.start(feedId, `${ident} ${label}`);
    try { sessionStorage.setItem(KEY, JSON.stringify({ feedId, label, ident })); } catch (e) { /* ignore */ }
  }

  function stop() {
    current = null;
    el.pause(); el.removeAttribute("src"); el.load();
    box.classList.add("hidden");
    if (App.transcript) App.transcript.stop();
    try { sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ }
  }

  // The auto-ATC path probes feeds before choosing one. When none at the
  // airport are live, show the same actionable player state without pointing
  // <audio> at a dead mount (which only produces a console 404 and silence).
  function unavailable(feedId, label, ident, reason) {
    if (window.SKYWARD_BUILTIN) return;
    current = { feedId, label, ident };
    el.pause(); el.removeAttribute("src"); el.load();
    box.classList.remove("hidden");
    now.innerHTML = `<b>● ATC</b> ${App.esc(ident)} ${App.esc(label)}`;
    meta.textContent = "⚠ " + (reason || "unavailable");
    meta.title = meta.textContent + " — click to retry";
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

  return { init, play, stop, resume, unavailable };
})();
