/* playback.js — rewind the sky: 1 hour, 12 hours, 24 hours or 7 days.

   The server keeps a rolling recording (a frame a minute, thinned to one every
   ten minutes beyond a day). A frame is handed to App.data as the current
   contact list while the live poll is suspended, so the scope, the map, the
   contact panel and the airport view all replay it with no special casing —
   and taken back to live with one click. */
window.App = window.App || {};

App.playback = (function () {
  let bar = null, btn = null;
  let seekEl = null, clockEl = null, dateEl = null, fromEl = null, msgEl = null, playEl = null;
  let frames = [], idx = 0, rangeS = 86400;
  let timer = null, active = false;

  // Frames are one a minute; playing them back step by step made every contact
  // teleport. Instead the clock runs continuously and positions are blended
  // between the two frames around it, so aircraft fly rather than jump.
  const PLAY_WINDOW_S = 45;    // wall-clock seconds for the whole window
  const EMIT_MS = 33;          // ~30 fps: motion reads as video, not slides
  const PREFETCH = 4;          // frames kept loaded ahead of the clock
  const cache = new Map();     // frame ts -> aircraft[]
  const pending = new Map();   // frame ts -> in-flight fetch
  let playClock = 0, wallPrev = 0, emitAt = 0, entered = false, pruneAt = 0;
  let speed = 30;            // recorded seconds per wall-clock second
  let lastList = null;       // last blended picture, so a slow frame never freezes

  // Frame times are epoch *seconds* (as the recorder stores them).
  const ms = ts => (Number(ts) || 0) * 1000;
  function fmtTime(ts) {
    return new Date(ms(ts)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  function fmtWhen(ts) {
    return new Date(ms(ts)).toLocaleString([], {
      weekday: "short", month: "short", day: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  }

  function viewBbox() {
    const r = App.data.region;
    return r && r.bbox ? r.bbox : null;
  }

  /* ---- frames ---- */
  async function loadRange(secs) {
    rangeS = secs;
    bar.querySelectorAll("[data-pb]").forEach(b =>
      b.classList.toggle("active", +b.dataset.pb === secs));
    msgEl.textContent = "loading…";
    let d = null;
    try {
      d = await fetch(`/api/playback/timeline?seconds=${secs}`, { cache: "no-store" })
        .then(r => r.json());
    } catch (e) { d = null; }
    if (!active) return;

    frames = (d && d.frames) || [];
    cache.clear();
    sticky.clear();
    noted.clear();
    fromEl.textContent = frames.length ? fmtWhen(frames[0].ts) : "—";
    seekEl.value = "1000";
    if (!frames.length) {
      clockEl.textContent = "--:--";
      dateEl.textContent = "no history";
      msgEl.textContent = "nothing recorded yet — it fills as the tracker runs";
      App.data.exitPlayback();
      pause();
      return;
    }
    idx = frames.length - 1;
    playClock = frames[idx].ts;
    entered = false;
    showFrame(frames[idx].ts);
  }

  async function showFrame(ts) {
    if (!active) return;
    const b = viewBbox();
    const q = new URLSearchParams({ ts: String(Math.round(ts)) });
    if (b) {
      q.set("lamin", b.lamin); q.set("lamax", b.lamax);
      q.set("lomin", b.lomin); q.set("lomax", b.lomax);
    }
    let d = null;
    try {
      d = await fetch("/api/playback/frame?" + q.toString()).then(r => r.json());
    } catch (e) { d = null; }
    if (!active || !d) return;

    const when = d.ts != null ? d.ts : ts;
    App.data.enterPlayback(d.aircraft || [], when, "PLAYBACK " + fmtTime(when));
    clockEl.textContent = fmtTime(when);
    dateEl.textContent = new Date(ms(when)).toLocaleDateString([], {
      weekday: "short", month: "short", day: "numeric",
    });
    if (d.empty) msgEl.textContent = "nothing recorded at that moment";
    else if (d.gap != null && Math.abs(d.gap) > 600) {
      msgEl.textContent = `nearest frame ${Math.round(Math.abs(d.gap) / 60)} min away`;
    } else msgEl.textContent = `${(d.aircraft || []).length} contacts`;
  }

  function onSeek() {
    if (!frames.length) return;
    pause();
    const frac = Math.max(0, Math.min(1, (+seekEl.value || 0) / 1000));
    idx = Math.round(frac * (frames.length - 1));
    playClock = frames[idx].ts;
    entered = false;
    showFrame(frames[idx].ts);
  }

  /* ---- smooth interpolation --------------------------------------------- */
  // Frames are one a minute. Playing them step by step made every contact
  // teleport; instead the clock runs continuously and positions are blended
  // between the two frames around it, so aircraft fly rather than jump.
  async function ensure(ts) {
    if (cache.has(ts) || pending.has(ts)) return;
    const b = viewBbox();
    const q = new URLSearchParams({ ts: String(Math.round(ts)) });
    if (b) {
      q.set("lamin", b.lamin); q.set("lamax", b.lamax);
      q.set("lomin", b.lomin); q.set("lomax", b.lomax);
    }
    pending.set(ts, fetch("/api/playback/frame?" + q.toString(), { cache: "no-store" })
      .then(r => r.json())
      .then(d => { cache.set(ts, (d && d.aircraft) || []); })
      .catch(() => { cache.set(ts, []); })
      .finally(() => { pending.delete(ts); }));
    return pending.get(ts);
  }

  // Drop frames the clock has left behind (and any prefetched ones that are no
  // longer ahead of it) so a long replay doesn't grow without bound.
  function prune() {
    if (cache.size <= PREFETCH + 4) return;
    const keep = new Set();
    for (let k = Math.max(0, idx - 1); k <= Math.min(frames.length - 1, idx + PREFETCH); k++)
      keep.add(frames[k].ts);
    for (const ts of cache.keys()) if (!keep.has(ts)) cache.delete(ts);
  }

  const lerp = (a, b, t) => a + (b - a) * t;
  function lerpAngle(a, b, t) {
    if (a == null || b == null) return b == null ? a : b;
    const d = ((b - a + 540) % 360) - 180;
    return (a + d * t + 360) % 360;
  }

  // One contact between two frames: present in both → glide between them.
  function blendOne(a, b, t) {
    return Object.assign({}, b, {
      lat: lerp(a.lat, b.lat, t),
      lon: lerp(a.lon, b.lon, t),
      baro_altitude: a.baro_altitude != null && b.baro_altitude != null
        ? lerp(a.baro_altitude, b.baro_altitude, t) : b.baro_altitude,
      geo_altitude: a.geo_altitude != null && b.geo_altitude != null
        ? lerp(a.geo_altitude, b.geo_altitude, t) : b.geo_altitude,
      true_track: lerpAngle(a.true_track, b.true_track, t),
      playback: true,
    });
  }

  // Move a contact forward along its own reported track. Used for contacts a
  // frame forgot about: they keep flying instead of blinking out.
  function advance(p, dtS) {
    const v = +p.velocity, trk = +p.true_track;
    if (!isFinite(v) || !isFinite(trk) || v <= 0 || !dtS) return null;
    const R = 6371000, dR = (v * dtS) / R, brg = trk * Math.PI / 180;
    const lat1 = p.lat * Math.PI / 180, lon1 = p.lon * Math.PI / 180;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(dR) +
                           Math.cos(lat1) * Math.sin(dR) * Math.cos(brg));
    const lon2 = lon1 + Math.atan2(Math.sin(brg) * Math.sin(dR) * Math.cos(lat1),
                                   Math.cos(dR) - Math.sin(lat1) * Math.sin(lat2));
    if (!isFinite(lat2) || !isFinite(lon2)) return null;
    return { lat: lat2 * 180 / Math.PI, lon: ((lon2 * 180 / Math.PI + 540) % 360) - 180 };
  }

  // The last real position of every contact, with the frame time it came from.
  const sticky = new Map();     // icao24 -> aircraft + _ts
  const noted = new Set();      // frame timestamps already absorbed

  function noteFrame(ts, list) {
    if (noted.has(ts)) return;
    noted.add(ts);
    for (const a of list) {
      const cur = sticky.get(a.icao24);
      if (cur && cur._ts > ts) continue;      // never overwrite newer data
      sticky.set(a.icao24, Object.assign({}, a, { _ts: ts }));
    }
  }

  // Blend two frames without letting contacts blink. Recorded frames are
  // snapshots, so an aircraft can be missing from a single frame (receiver
  // handoff, a dropped message) and be back in the next one. Drawing only the
  // newer frame made those planes vanish and pop back mid-timelapse; now a
  // contact that goes missing keeps flying on its track for a couple of frames
  // before it is dropped for good.
  function blendSmooth(A, B, t, clock, aTs, bTs) {
    const prev = new Map(A.map(a => [a.icao24, a]));
    const inB = new Set(B.map(b => b.icao24));
    const span = Math.max(1, bTs - aTs);
    const hold = Math.min(600, span * 2);
    const out = [];

    for (const b of B) {
      const a = prev.get(b.icao24);
      if (a) { out.push(blendOne(a, b, t)); continue; }
      const s = sticky.get(b.icao24);
      const p = s ? advance(s, clock - s._ts) : null;
      out.push(p ? Object.assign({}, b, p, { playback: true }) : b);
    }

    // Contacts the newer frame dropped: keep them moving, don't delete them.
    for (const [id, a] of prev) {
      if (inB.has(id)) continue;
      const s = sticky.get(id) || a;
      const from = s._ts != null ? s._ts : aTs;
      const p = advance(a, clock - from);
      out.push(p ? Object.assign({}, a, p, { playback: true })
                 : Object.assign({}, a, { playback: true }));
    }

    // Contacts missing from both frames (dropped earlier) while the hold lasts.
    for (const [id, s] of sticky) {
      if (inB.has(id) || prev.has(id)) continue;
      const age = clock - s._ts;
      if (age > hold) { sticky.delete(id); continue; }
      const p = advance(s, age);
      if (!p) continue;
      const held = Object.assign({}, s, p, { playback: true });
      delete held._ts;
      out.push(held);
    }
    return out;
  }

  function tick(now) {
    if (!active || !timer) return;
    const dt = Math.min(0.25, (now - wallPrev) / 1000);
    wallPrev = now;
    playClock += dt * speed;

    while (idx < frames.length - 1 && frames[idx + 1].ts <= playClock) idx++;
    const A = frames[idx];
    const B = frames[Math.min(idx + 1, frames.length - 1)];
    // Keep a run of frames loaded ahead of the clock: a frame that isn't cached
    // yet is the one thing that still makes a sped-up replay stutter, and at a
    // frame every second or two there is no time to fetch it on demand.
    const lastNeeded = Math.min(frames.length - 1, idx + PREFETCH);
    for (let k = idx; k <= lastNeeded; k++) ensure(frames[k].ts);
    if (now - pruneAt > 2000) { pruneAt = now; prune(); }

    const fa = cache.get(A.ts), fb = cache.get(B.ts);
    // Big regions cost more to re-blend; back off a little there so the clock
    // stays real-time instead of drifting behind the recording.
    const emitMs = lastList && lastList.length > 1800 ? 50 : EMIT_MS;
    if (fa && now - emitAt > emitMs) {
      emitAt = now;
      noteFrame(A.ts, fa);
      if (fb && B.ts <= playClock) noteFrame(B.ts, fb);
      const span = Math.max(1, B.ts - A.ts);
      const t = B.ts > A.ts ? Math.min(1, Math.max(0, (playClock - A.ts) / span)) : 1;
      // If the next frame hasn't arrived yet, hold the last picture instead of
      // snapping back to the older frame — that snap was a visible blink too.
      lastList = fb && fb.length
        ? blendSmooth(fa, fb, t, playClock, A.ts, B.ts)
        : (lastList || fa);
      const list = lastList;
      if (!entered) {
        entered = true;
        App.data.enterPlayback(list, Math.round(playClock), "PLAYBACK " + fmtTime(playClock));
      } else {
        App.data.playbackPositions(list, Math.round(playClock));
      }
      clockEl.textContent = fmtTime(playClock);
      dateEl.textContent = new Date(ms(playClock)).toLocaleDateString([], {
        weekday: "short", month: "short", day: "numeric",
      });
      if (frames.length > 1)
        seekEl.value = String(Math.round(idx / (frames.length - 1) * 1000));
      msgEl.textContent = `${list.length} contacts · ${Math.round(speed)}×`;
    }

    if (playClock >= frames[frames.length - 1].ts) { pause(); return; }
    timer = requestAnimationFrame(tick);
  }

  /* ---- transport ---- */
  function play() {
    if (!frames.length || timer) return;
    if (idx >= frames.length - 1) idx = 0;     // at the end: replay from the start
    playClock = frames[idx].ts;
    entered = false;
    lastList = null;
    // Never advance faster than the recording can be drawn: at most ~1.5
    // frames per second, so the blend between frames is actually visible.
    const spanAll = Math.max(1, frames[frames.length - 1].ts - frames[0].ts);
    const avgGap = spanAll / Math.max(1, frames.length - 1);
    // Timelapse pace: the whole window in PLAY_WINDOW_S seconds, but never so
    // fast that consecutive recorded frames blur into each other.
    speed = Math.min(rangeS / PLAY_WINDOW_S, avgGap * 2.5);
    playEl.textContent = "❚❚";
    playEl.classList.add("playing");
    wallPrev = performance.now();
    emitAt = 0;
    timer = requestAnimationFrame(tick);
  }

  function pause() {
    if (timer) cancelAnimationFrame(timer);
    timer = null;
    if (playEl) { playEl.textContent = "▶"; playEl.classList.remove("playing"); }
  }

  /* ---- open / close ---- */
  function open() {
    if (active) return;
    active = true;
    bar.classList.remove("hidden");
    btn.classList.add("active");
    seekEl.value = "1000";
    message("rewinding…");
    loadRange(rangeS);
  }

  function message(t) { if (msgEl) msgEl.textContent = t; }

  function close() {
    if (!active) return;
    active = false;
    pause();
    frames = [];
    cache.clear();
    sticky.clear();
    noted.clear();
    lastList = null;
    entered = false;
    bar.classList.add("hidden");
    btn.classList.remove("active");
    App.data.exitPlayback();
  }

  function init() {
    bar = document.getElementById("pbBar");
    btn = document.getElementById("playbackBtn");
    if (!bar || !btn) return;
    seekEl = document.getElementById("pbSeek");
    clockEl = document.getElementById("pbClock");
    dateEl = document.getElementById("pbDate");
    fromEl = document.getElementById("pbFrom");
    msgEl = document.getElementById("pbMsg");
    playEl = document.getElementById("pbPlay");

    btn.addEventListener("click", () => (active ? close() : open()));
    document.getElementById("pbClose").addEventListener("click", close);
    document.getElementById("pbLive").addEventListener("click", close);
    playEl.addEventListener("click", () => (timer ? pause() : play()));
    seekEl.addEventListener("input", onSeek);
    bar.querySelectorAll("[data-pb]").forEach(el =>
      el.addEventListener("click", () => { pause(); loadRange(+el.dataset.pb); }));

    // Leaving the radar screen (airport, dashboard, settings) ends the rewind:
    // those views should never be fed a recording they did not ask for.
    document.addEventListener("keydown", e => {
      if (!active || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target && e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.code === "Space") { e.preventDefault(); timer ? pause() : play(); }
      if (e.key === "Escape") { e.preventDefault(); close(); }
    });
  }

  return {
    init, open, close, play, pause, isActive: () => active,
    _debug: () => ({ frames: frames.length, idx, playClock, running: !!timer, cached: cache.size }),
  };
})();
