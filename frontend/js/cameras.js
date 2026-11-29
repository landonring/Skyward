/* cameras.js — airport TV.
   A camera viewer that sits over the map, plus the camera list shown in the
   airport sheet. Live video is embedded from its operator (YouTube, ipcamlive
   or HLS); still weathercams are refreshed in place and labelled as stills so
   nobody mistakes a ten-minute-old frame for a live runway. */
window.App = window.App || {};

App.cameras = (function () {
  const CACHE_MS = 5 * 60 * 1000;
  const HLS_JS = "https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js";
  const POS_KEY = "skyward.cameraDock.v1";

  const cache = new Map();      // airport ident -> { at, cameras }
  let airport = null;
  let cameras = [];
  let active = null;
  let loadSeq = 0;
  let dock = null;
  let mediaTimer = null;
  let hls = null;
  let hlsLoading = null;
  let drag = null;

  function $(id) { return document.getElementById(id); }
  function esc(value) { return App.esc ? App.esc(value) : String(value == null ? "" : value); }

  function init() {
    dock = {
      root: $("cameraDock"),
      kicker: $("camKicker"),
      title: $("camTitle"),
      badge: $("camBadge"),
      meta: $("camMeta"),
      media: $("camMedia"),
      note: $("camNote"),
      source: $("camSource"),
      focus: $("camFocus"),
      close: $("camClose"),
    };
    if (!dock || !dock.root) return;
    dock.close.addEventListener("click", () => close());
    dock.focus.addEventListener("click", () => {
      if (active && App.mapGl && App.mapGl.focusCamera) App.mapGl.focusCamera(active);
    });
    wireDrag(dock.root.querySelector(".cam-head"));
    window.addEventListener("resize", () => {
      if (!dock.root.classList.contains("hidden")) placeDock();
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !dock.root.classList.contains("hidden")) close();
    });
  }

  /* ---- draggable viewer ------------------------------------------------ */
  function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

  function readDockPos() {
    try {
      const p = JSON.parse(sessionStorage.getItem(POS_KEY) || "null");
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
    } catch (e) { /* private mode / old value */ }
    return null;
  }

  function placeDock() {
    if (!dock || !dock.root || dock.root.classList.contains("hidden")) return;
    const stage = dock.root.offsetParent;
    if (!stage) return;
    const pos = readDockPos();
    if (!pos) return;
    const maxLeft = Math.max(0, stage.clientWidth - dock.root.offsetWidth);
    const maxTop = Math.max(0, stage.clientHeight - dock.root.offsetHeight);
    dock.root.style.left = `${clamp(pos.x * maxLeft, 0, maxLeft)}px`;
    dock.root.style.top = `${clamp(pos.y * maxTop, 0, maxTop)}px`;
    dock.root.style.bottom = "auto";
  }

  function saveDockPos() {
    if (!dock || !dock.root) return;
    const stage = dock.root.offsetParent;
    if (!stage) return;
    const left = parseFloat(dock.root.style.left);
    const top = parseFloat(dock.root.style.top);
    if (!Number.isFinite(left) || !Number.isFinite(top)) return;
    const maxLeft = Math.max(0, stage.clientWidth - dock.root.offsetWidth);
    const maxTop = Math.max(0, stage.clientHeight - dock.root.offsetHeight);
    try {
      sessionStorage.setItem(POS_KEY, JSON.stringify({
        x: maxLeft ? clamp(left / maxLeft, 0, 1) : 0,
        y: maxTop ? clamp(top / maxTop, 0, 1) : 0,
      }));
    } catch (e) { /* storage unavailable */ }
  }

  function resetDockPos() {
    if (!dock || !dock.root) return;
    try { sessionStorage.removeItem(POS_KEY); } catch (e) { /* storage unavailable */ }
    dock.root.style.left = "";
    dock.root.style.top = "";
    dock.root.style.bottom = "";
    dock.root.classList.remove("dragging");
  }

  function wireDrag(head) {
    if (!head) return;
    const finish = (e) => {
      if (!drag || (e && e.pointerId !== drag.pointerId)) return;
      drag = null;
      dock.root.classList.remove("dragging");
      if (e && head.hasPointerCapture && head.hasPointerCapture(e.pointerId)) {
        try { head.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
      }
      saveDockPos();
    };

    head.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const target = e.target;
      if (target && target.closest && target.closest("button, a, input, textarea, select")) return;
      if (!dock.root || dock.root.classList.contains("hidden")) return;
      const stage = dock.root.offsetParent;
      if (!stage) return;
      const rootRect = dock.root.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      drag = {
        pointerId: e.pointerId,
        dx: e.clientX - rootRect.left,
        dy: e.clientY - rootRect.top,
      };
      // Switch from the default left/bottom anchor to explicit coordinates
      // before moving so the first frame is not a jump.
      dock.root.style.left = `${rootRect.left - stageRect.left}px`;
      dock.root.style.top = `${rootRect.top - stageRect.top}px`;
      dock.root.style.bottom = "auto";
      dock.root.classList.add("dragging");
      try { head.setPointerCapture(e.pointerId); } catch (err) { /* pointer capture unsupported */ }
      e.preventDefault();
    });

    head.addEventListener("pointermove", e => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const stage = dock.root.offsetParent;
      if (!stage) return;
      const stageRect = stage.getBoundingClientRect();
      const maxLeft = Math.max(0, stage.clientWidth - dock.root.offsetWidth);
      const maxTop = Math.max(0, stage.clientHeight - dock.root.offsetHeight);
      dock.root.style.left = `${clamp(e.clientX - stageRect.left - drag.dx, 0, maxLeft)}px`;
      dock.root.style.top = `${clamp(e.clientY - stageRect.top - drag.dy, 0, maxTop)}px`;
    });

    head.addEventListener("pointerup", finish);
    head.addEventListener("pointercancel", finish);
    head.addEventListener("lostpointercapture", finish);
    head.addEventListener("dblclick", e => {
      if (e.target && e.target.closest && e.target.closest("button, a")) return;
      resetDockPos();
    });
  }

  function isLive(cam) { return !!(cam && cam.live); }

  function typeLabel(cam) {
    if (!cam) return "";
    if (!isLive(cam)) return "STILL IMAGE";
    if (cam.kind === "hls") return "LIVE HLS";
    if (cam.kind === "iframe") return "LIVE STREAM";
    return "LIVE VIDEO";
  }

  function countText(rows) {
    const live = rows.filter(isLive).length;
    const still = rows.length - live;
    const bits = [];
    if (live) bits.push(`${live} live`);
    if (still) bits.push(`${still} still`);
    return bits.join(" · ") || "none";
  }

  function headingText(cam) {
    if (cam.heading == null) return "";
    const h = Math.round(((Number(cam.heading) % 360) + 360) % 360);
    return `VIEW ${h}°${cam.view_estimated ? " APPROX" : ""}`;
  }

  function fmtCaptured(cam) {
    if (!cam || !cam.captured_at) return "";
    const d = new Date(cam.captured_at * 1000);
    if (isNaN(d.getTime())) return "";
    const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const ageMin = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
    return ageMin >= 2 ? `${time} (${ageMin} min ago)` : time;
  }

  function renderList() {
    const host = $("apCameras");
    if (!host) return;
    if (!cameras.length) {
      host.innerHTML = `<div class="ap-empty">No camera catalogued for this field yet.</div>`;
      return;
    }
    host.innerHTML = `
      <div class="ap-cam-count">${esc(countText(cameras))} · positions are approximate</div>
      <div class="ap-cam-list">
        ${cameras.map(cam => {
          const selected = active && active.id === cam.id;
          const live = isLive(cam);
          const meta = [
            live ? "LIVE" : `STILL · ~${cam.refresh_seconds || 60}s`,
            cam.provider,
            headingText(cam),
          ].filter(Boolean).join(" · ");
          return `<button type="button" class="ap-cam-btn${selected ? " active" : ""}${live ? " live" : ""}"
              data-camera-id="${esc(cam.id)}" aria-pressed="${selected ? "true" : "false"}">
            <span class="ap-cam-dot" aria-hidden="true"></span>
            <span class="ap-cam-copy"><b>${esc(cam.name)}</b><small>${esc(meta)}</small></span>
            <span class="ap-cam-open">${selected ? "ON MAP" : "VIEW"}</span>
          </button>`;
        }).join("")}
      </div>`;
    host.querySelectorAll("[data-camera-id]").forEach(btn => {
      btn.addEventListener("click", () => {
        const cam = cameras.find(c => c.id === btn.dataset.cameraId);
        if (cam) open(cam);
      });
    });
  }

  function setAirport(ident, rows, opts) {
    opts = opts || {};
    const changed = airport && airport !== ident;
    if (changed) {
      stopMedia();
      if (dock) dock.root.classList.add("hidden");
    }
    airport = ident;
    cameras = Array.isArray(rows) ? rows : [];
    const preferred = opts.preferred
      || (active && active.ident === ident ? active.id : null);
    active = cameras.find(c => c.id === preferred)
      || cameras.find(c => isLive(c))
      || cameras[0]
      || null;
    renderList();
    if (App.mapGl && App.mapGl.showCameras) {
      App.mapGl.showCameras(cameras, active && active.id, ident);
    }
    if (opts.open && active) open(active, { focus: false, quiet: true });
  }

  async function loadAirport(ident, opts) {
    opts = opts || {};
    ident = String(ident || "").trim().toUpperCase();
    if (!ident) return [];
    const seq = ++loadSeq;
    const hit = cache.get(ident);
    if (!opts.force && hit && Date.now() - hit.at < CACHE_MS) {
      setAirport(ident, hit.cameras, opts);
      return hit.cameras;
    }

    // Paint what we have immediately, then replace it when the catalogue lands.
    const host = $("apCameras");
    if (host && !hit) {
      host.innerHTML = `<div class="ap-cam-loading"><i></i>Scanning airport cameras…</div>`;
    }
    if (hit) setAirport(ident, hit.cameras, opts);

    try {
      const res = await fetch(`/api/airport/${encodeURIComponent(ident)}/cameras`);
      if (!res.ok) throw new Error(`cameras ${res.status}`);
      const data = await res.json();
      const rows = data.cameras || [];
      cache.set(ident, { at: Date.now(), cameras: rows });
      if (seq !== loadSeq) return rows;
      setAirport(ident, rows, opts);
      return rows;
    } catch (e) {
      if (seq !== loadSeq) return [];
      if (!hit) {
        setAirport(ident, [], opts);
        if (host) host.innerHTML = `<div class="ap-empty">Could not load the camera catalogue right now.</div>`;
      }
      return [];
    }
  }

  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsLoading) return hlsLoading;
    hlsLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = HLS_JS;
      s.async = true;
      s.onload = () => window.Hls ? resolve(window.Hls) : reject(new Error("HLS player unavailable"));
      s.onerror = () => reject(new Error("Could not load the HLS player"));
      document.head.appendChild(s);
    }).catch(err => { hlsLoading = null; throw err; });
    return hlsLoading;
  }

  function credit(cam) {
    return cam && cam.attribution ? ` Source: ${cam.attribution}.` : "";
  }

  function setNote(text, cls) {
    if (!dock || !dock.note) return;
    dock.note.textContent = text || "";
    dock.note.className = "cam-note" + (cls ? " " + cls : "");
  }

  function playHls(video, url) {
    const native = video.canPlayType("application/vnd.apple.mpegurl");
    if (native) {
      video.src = url;
      video.play().catch(() => { /* browser will show its play button */ });
      return;
    }
    loadHls().then(Hls => {
      if (!Hls || !Hls.isSupported()) throw new Error("HLS is not supported in this browser");
      hls = new Hls({ lowLatencyMode: false, liveSyncDurationCount: 3 });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data || !data.fatal) return;
        setNote("The live stream is not responding right now. Open the source to check it.", "err");
      });
    }).catch(err => {
      setNote((err && err.message) || "Live stream unavailable.", "err");
    });
  }

  function stopMedia() {
    if (mediaTimer) { clearInterval(mediaTimer); mediaTimer = null; }
    if (hls) { try { hls.destroy(); } catch (e) { /* already gone */ } hls = null; }
    if (dock && dock.media) dock.media.innerHTML = "";
  }

  function open(cam, opts) {
    opts = opts || {};
    if (!cam || !dock || !dock.root) return;
    active = cam;
    stopMedia();
    renderList();
    dock.root.classList.remove("hidden");
    dock.kicker.textContent = `${cam.ident || airport || "AIRPORT"} · CAMERA`;
    dock.title.textContent = cam.name || "Airport camera";
    dock.badge.textContent = typeLabel(cam);
    dock.badge.className = "cam-badge " + (isLive(cam) ? "live" : "still");
    const meta = [
      cam.provider,
      headingText(cam),
      !isLive(cam) && cam.refresh_seconds ? `reloads ~${cam.refresh_seconds}s` : "",
    ].filter(Boolean);
    dock.meta.textContent = meta.join(" · ");
    const sourceUrl = cam.page_url || cam.watch_url || cam.provider_url;
    if (sourceUrl) {
      dock.source.href = App.safeHref ? App.safeHref(sourceUrl) : sourceUrl;
      dock.source.classList.remove("hidden");
    } else {
      dock.source.classList.add("hidden");
    }
    dock.focus.classList.toggle("hidden", !App.mapGl || !App.mapGl.focusCamera || !cam.lat);

    if (App.mapGl && App.mapGl.showCameras) {
      App.mapGl.showCameras(cameras, cam.id, airport);
    }
    if (opts.focus !== false && App.mapGl && App.mapGl.focusCamera) App.mapGl.focusCamera(cam);

    if (cam.kind === "youtube" && cam.embed_url) {
      const frame = document.createElement("iframe");
      const join = cam.embed_url.includes("?") ? "&" : "?";
      frame.src = cam.embed_url + join + "autoplay=1&mute=1&playsinline=1&rel=0";
      frame.title = cam.name || "Live airport camera";
      frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      dock.media.appendChild(frame);
      setNote((cam.view_note || "Live video from the camera operator.") + credit(cam), "");
    } else if (cam.kind === "hls" && cam.stream_url) {
      const video = document.createElement("video");
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.controls = true;
      video.setAttribute("aria-label", cam.name || "Live airport camera");
      dock.media.appendChild(video);
      setNote(([cam.delay_note, cam.view_note].filter(Boolean).join(" · ")
        || "Live video from the camera operator.") + credit(cam), "");
      playHls(video, cam.stream_url);
    } else if (cam.kind === "iframe" && cam.embed_url) {
      const frame = document.createElement("iframe");
      frame.src = cam.embed_url;
      frame.title = cam.name || "Live airport camera";
      frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      dock.media.appendChild(frame);
      setNote((cam.view_note || "Live video from the camera operator.") + credit(cam), "");
    } else if (cam.image_url) {
      const img = document.createElement("img");
      img.alt = cam.name || "Airport weather camera";
      img.referrerPolicy = "no-referrer";
      dock.media.appendChild(img);
      const refreshMs = Math.max(15, Math.min(cam.refresh_seconds || 60, 15 * 60)) * 1000;
      const bump = () => {
        const join = cam.image_url.includes("?") ? "&" : "?";
        img.src = cam.image_url + join + "_skyward=" + Date.now();
      };
      bump();
      mediaTimer = setInterval(bump, refreshMs);
      const captured = fmtCaptured(cam);
      setNote(`${captured ? `Still captured ${captured}. ` : "Still image. "}${cam.view_note || ""}${credit(cam)}`, "still");
      img.onerror = () => setNote("This weather camera image is unavailable right now.", "err");
    } else {
      dock.media.innerHTML = `<div class="cam-empty">This camera has no playable feed right now.</div>`;
      setNote("Open the source for its current status.", "err");
    }
    // The media block sets the dock's height, so restore the saved position
    // only after it exists; otherwise a bottom-edge position can overflow.
    placeDock();
  }

  function close() {
    stopMedia();
    drag = null;
    if (dock) {
      dock.root.classList.remove("dragging");
      dock.root.classList.add("hidden");
    }
    // Keep the cone selected: closing the video should not erase which camera
    // you were comparing against on the map.
  }

  function clear() {
    loadSeq++;
    airport = null;
    cameras = [];
    active = null;
    cache.clear();
    stopMedia();
    drag = null;
    if (dock) {
      dock.root.classList.remove("dragging");
      dock.root.classList.add("hidden");
    }
    if (App.mapGl && App.mapGl.showCameras) App.mapGl.showCameras([], null, null);
  }

  return { init, loadAirport, open, close, clear, isLive, get active() { return active; },
           get airport() { return airport; }, get cameras() { return cameras; } };
})();
