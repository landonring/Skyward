/* chat.js — "ask the AI what's happening at this airport". Sends the live
   airport snapshot (traffic + recent transcript) to the local Ollama model. */
window.App = window.App || {};

App.chat = (function () {
  let airport = null, msgsEl = null, inputEl = null;

  function mount(container, ap) {
    airport = ap;
    container.innerHTML = `
      <div class="chat-msgs" id="chatMsgs">
        <div class="chat-hint">Ask e.g. “what's happening right now?”, “any delays?”, “what's on the runways?”</div>
      </div>
      <div class="chat-input">
        <input id="chatInput" autocomplete="off" placeholder="Ask about ${App.escAttr(ap.ident)}…" />
        <button id="chatSend" title="Send">➤</button>
      </div>`;
    msgsEl = container.querySelector("#chatMsgs");
    inputEl = container.querySelector("#chatInput");
    container.querySelector("#chatSend").addEventListener("click", send);
    inputEl.addEventListener("keydown", e => { if (e.key === "Enter") send(); });
  }

  function buildContext() {
    const list = App.data.aircraft || [];
    const ground = list.filter(a => a.on_ground);
    const air = list.filter(a => !a.on_ground);
    const em = list.filter(a => a.emergency);
    const gnames = ground.slice(0, 25).map(a => {
      const cs = (a.callsign || a.icao24).trim();
      const sp = a.velocity != null ? Math.round(a.velocity * 1.94384) + "kt" : "";
      return `${cs}${sp ? " " + sp : ""}`;
    }).join(", ");
    const tx = App.transcript ? App.transcript.recentText() : "";
    return [
      `Airport: ${airport.ident} — ${airport.name}${airport.municipality ? " (" + airport.municipality + ")" : ""}`,
      `Traffic in the area: ${list.length} aircraft (${ground.length} on the ground, ${air.length} airborne).`,
      em.length ? `EMERGENCIES: ${em.map(a => (a.callsign || a.icao24).trim() + " squawk " + a.squawk).join(", ")}` : "",
      ground.length ? `On the ground (callsign speed): ${gnames}` : "No aircraft currently detected on the ground.",
      tx ? `Recent ATC radio transcript:\n${tx}` : "No ATC transcript yet (start an audio feed to enable it).",
    ].filter(Boolean).join("\n");
  }

  async function send() {
    const q = inputEl.value.trim();
    if (!q) return;
    inputEl.value = "";
    addMsg("you", q);
    const bubble = addMsg("ai", "…thinking");
    try {
      const r = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, context: buildContext(), ollama_api_key: App.settings.getBotKey() || undefined }),
      }).then(r => r.json());
      bubble.querySelector(".chat-text").textContent = r.answer || "(no answer)";
      // Surface the real reason (bad key, quota, timeout, model offline) instead
      // of leaving a bare "unavailable" with nothing to act on.
      if (r.error) {
        const note = document.createElement("span");
        note.className = "chat-err";
        note.textContent = r.error;
        bubble.appendChild(note);
      }
    } catch (e) {
      bubble.querySelector(".chat-text").textContent = "Couldn't reach the Skyward server.";
      const note = document.createElement("span");
      note.className = "chat-err";
      note.textContent = String(e && e.message || e);
      bubble.appendChild(note);
    }
    msgsEl.scrollTop = msgsEl.scrollHeight;
  }

  function addMsg(who, text) {
    const hint = msgsEl.querySelector(".chat-hint");
    if (hint) hint.remove();
    const el = document.createElement("div");
    el.className = "chat-msg " + who;
    el.innerHTML = `<span class="chat-who">${who === "you" ? "YOU" : "AI"}</span><span class="chat-text">${escapeHtml(text)}</span>`;
    msgsEl.appendChild(el); msgsEl.scrollTop = msgsEl.scrollHeight;
    return el;
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  }

  return { mount };
})();
