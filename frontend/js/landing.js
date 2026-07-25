/* landing.js — cinematic homepage.
   Each piece is isolated so one failing never takes down the others. */
import createGlobe from "https://cdn.jsdelivr.net/npm/cobe@0.6.3/+esm";

/* ============================ HERO GLOBE + STREAKS ============================ */
(function initGlobe() {
  const canvas = document.getElementById("globe");
  if (!canvas) return;

  const HUBS = [
    [40.64, -73.78], [33.94, -118.41], [41.97, -87.90], [33.64, -84.43],
    [51.47, -0.45], [49.01, 2.55], [50.03, 8.56], [25.25, 55.36],
    [35.55, 139.78], [22.31, 113.91], [1.36, 103.99], [-33.94, 151.18],
    [-23.43, -46.47], [19.44, -99.07], [55.97, 37.41], [47.45, -122.31],
    [37.62, -122.38], [28.43, 77.10], [-26.13, 28.24], [-34.82, -58.54],
  ];
  const THETA = 0.28;
  let phi = 0, width = 0, sharedPhi = 0, pointerInteracting = null, pointerMovement = 0;

  const measure = () => {
    const w = canvas.offsetWidth || (canvas.parentElement && canvas.parentElement.offsetWidth) || 0;
    if (w > 0) width = w;          // never fall back to 0 (blanks the globe)
    else if (!width) width = 520;
  };
  window.addEventListener("resize", measure);
  window.addEventListener("load", measure);
  measure();
  [120, 400, 900].forEach(t => setTimeout(measure, t));   // catch late layout

  createGlobe(canvas, {
    devicePixelRatio: 2,
    width: width * 2, height: width * 2,
    phi: 0, theta: THETA, dark: 1, diffuse: 1.4,
    mapSamples: 20000, mapBrightness: 9,
    baseColor: [0.32, 0.42, 0.58],
    markerColor: [1, 0.72, 0.18],
    glowColor: [0.18, 0.38, 0.62],
    markers: HUBS.map(h => ({ location: h, size: 0.045 })),
    onRender: (state) => {
      if (pointerInteracting === null) phi += 0.004;
      sharedPhi = phi + pointerMovement;
      state.phi = sharedPhi;
      state.width = width * 2;
      state.height = width * 2;
    },
  });

  canvas.addEventListener("pointerdown", e => { pointerInteracting = e.clientX; canvas.style.cursor = "grabbing"; });
  window.addEventListener("pointerup", () => { pointerInteracting = null; canvas.style.cursor = "grab"; });
  window.addEventListener("pointermove", e => {
    if (pointerInteracting !== null) { pointerMovement += (e.clientX - pointerInteracting) * 0.01; pointerInteracting = e.clientX; }
  });
  canvas.style.cursor = "grab";
  setTimeout(() => (canvas.style.opacity = "1"), 60);

  // --- flight-streak overlay ---
  const arc = document.createElement("canvas");
  // overlay exactly on top of the globe canvas, above it
  arc.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;opacity:0;transition:opacity 1.2s ease;z-index:3";
  canvas.parentElement.appendChild(arc);
  const g = arc.getContext("2d");
  setTimeout(() => (arc.style.opacity = "1"), 220);

  const D2R = Math.PI / 180;
  const COLORS = [[255, 176, 32], [77, 201, 255], [77, 255, 160]];
  const toVec = ([lat, lon]) => {
    const la = lat * D2R, lo = lon * D2R;
    return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  };
  const slerp = (a, b, t) => {
    let d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const om = Math.acos(d);
    if (om < 1e-4) return a;
    const so = Math.sin(om), s1 = Math.sin((1 - t) * om) / so, s2 = Math.sin(t * om) / so;
    return [a[0] * s1 + b[0] * s2, a[1] * s1 + b[1] * s2, a[2] * s1 + b[2] * s2];
  };
  const project = (v, R, cx, cy) => {
    const cp = Math.cos(sharedPhi), sp = Math.sin(sharedPhi);
    const x = v[0] * cp - v[1] * sp, y = v[0] * sp + v[1] * cp, z = v[2];
    const ct = Math.cos(THETA), st = Math.sin(THETA);
    const depth = y * ct + z * st, up = -y * st + z * ct;
    return { sx: cx + x * R, sy: cy - up * R, front: depth > 0, depth };
  };

  const flights = [];
  const spawn = () => {
    const a = HUBS[(Math.random() * HUBS.length) | 0];
    let b = HUBS[(Math.random() * HUBS.length) | 0], guard = 0;
    while (b === a && guard++ < 5) b = HUBS[(Math.random() * HUBS.length) | 0];
    flights.push({ va: toVec(a), vb: toVec(b), t: 0, speed: 0.06 + Math.random() * 0.06, col: COLORS[(Math.random() * COLORS.length) | 0] });
  };
  for (let i = 0; i < 6; i++) spawn();

  let last = 0;
  const frame = (now) => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016; last = now;
    const W = width * 2;
    if (W && arc.width !== W) { arc.width = W; arc.height = W; }
    g.clearRect(0, 0, arc.width, arc.height);
    const cx = arc.width / 2, cy = arc.height / 2, R = arc.width * 0.455;
    for (let i = flights.length - 1; i >= 0; i--) {
      const f = flights[i];
      f.t += f.speed * dt;
      if (f.t >= 1.08) { flights.splice(i, 1); continue; }
      const head = Math.min(1, f.t), tail = Math.max(0, f.t - 0.32), N = 22;
      let prev = null, prevA = 0;
      for (let k = 0; k <= N; k++) {
        const tt = tail + (head - tail) * (k / N);
        const p = project(slerp(f.va, f.vb, tt), R, cx, cy);
        const a = (k / N) * (p.front ? Math.min(1, p.depth * 2.2) : 0);
        if (prev && p.front && prevA > 0) {
          g.beginPath(); g.moveTo(prev.sx, prev.sy); g.lineTo(p.sx, p.sy);
          g.strokeStyle = `rgba(${f.col[0]},${f.col[1]},${f.col[2]},${a * 0.9})`;
          g.lineWidth = 1.6 * (0.4 + a); g.stroke();
        }
        prev = p; prevA = a;
      }
      const hp = project(slerp(f.va, f.vb, head), R, cx, cy);
      if (hp.front) {
        const gl = g.createRadialGradient(hp.sx, hp.sy, 0, hp.sx, hp.sy, 12);
        gl.addColorStop(0, `rgba(${f.col[0]},${f.col[1]},${f.col[2]},1)`);
        gl.addColorStop(1, `rgba(${f.col[0]},${f.col[1]},${f.col[2]},0)`);
        g.fillStyle = gl; g.beginPath(); g.arc(hp.sx, hp.sy, 12, 0, 7); g.fill();
      }
    }
    if (flights.length < 9 && Math.random() < 0.03) spawn();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})();

/* ============================ COUNT-UP STATS ============================ */
(function initCounters() {
  const els = document.querySelectorAll(".count");
  if (!els.length) return;

  const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
  const fmt = (n, format) => format === "comma" ? Math.round(n).toLocaleString("en-US") : Math.round(n).toString();

  const run = (el) => {
    const to = parseFloat(el.dataset.to);
    const from = parseFloat(el.dataset.from || "0");
    const prefix = el.dataset.prefix || "";
    const suffix = el.dataset.suffix || "";
    const format = el.dataset.format || "";
    const duration = 1400;
    let start = null;

    const frame = (ts) => {
      if (start === null) start = ts;
      const p = Math.min(1, (ts - start) / duration);
      const val = from + (to - from) * easeOutExpo(p);
      el.textContent = prefix + fmt(val, format) + suffix;
      if (p < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };

  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (e.isIntersecting) { run(e.target); io.unobserve(e.target); }
    });
  }, { threshold: 0.4 });
  els.forEach((el) => io.observe(el));
})();

/* ============================ REVEAL ON SCROLL ============================ */
(function initReveal() {
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
  }, { threshold: 0.12, rootMargin: "0px 0px -8% 0px" });
  document.querySelectorAll(".reveal").forEach(el => io.observe(el));
})();

/* ============================ VOTE: want an iOS app? ============================ */
(function initVote() {
  const btn = document.getElementById("voteBtn");
  const bar = document.getElementById("voteBar");
  const countEl = document.getElementById("voteCount");
  const goalEl = document.getElementById("voteGoal");
  const pctEl = document.getElementById("votePct");
  const noteEl = document.getElementById("voteNote");
  if (!btn) return;

  const render = (data) => {
    const pct = Math.min(100, Math.round((data.count / data.goal) * 100));
    countEl.textContent = data.count;
    goalEl.textContent = data.goal;
    pctEl.textContent = pct + "%";
    bar.style.width = pct + "%";
    if (data.voted) {
      btn.disabled = true;
      btn.textContent = "✓ Thanks for voting";
      noteEl.textContent = data.count >= data.goal
        ? "Goal reached — we're building it!"
        : "You're in. Share this page to help reach 500.";
      noteEl.classList.add("ok");
    } else {
      btn.disabled = false;
      btn.textContent = "👍 Yes, I want the app";
      noteEl.textContent = "One vote per person — free, no signup.";
      noteEl.classList.remove("ok");
    }
  };

  fetch("/api/votes").then(r => r.json()).then(render).catch(() => {
    noteEl.textContent = "Couldn't load votes — try again shortly.";
  });

  btn.addEventListener("click", () => {
    if (btn.disabled) return;
    btn.disabled = true;
    fetch("/api/votes", { method: "POST" }).then(r => r.json()).then(render).catch(() => {
      btn.disabled = false;
      noteEl.textContent = "Vote didn't go through — try again.";
    });
  });
})();

/* ============================ FOOTER WATERMARK SPOTLIGHT ============================ */
(function initFooterSpotlight() {
  const foot = document.querySelector(".big-foot");
  const word = document.getElementById("footWatermark");
  if (!foot || !word) return;

  const move = (clientX, clientY) => {
    const r = word.getBoundingClientRect();
    word.style.setProperty("--sx", (clientX - r.left) + "px");
    word.style.setProperty("--sy", (clientY - r.top) + "px");
  };
  foot.addEventListener("mousemove", (e) => move(e.clientX, e.clientY));
  foot.addEventListener("mouseleave", () => {
    word.style.setProperty("--sx", "50%");
    word.style.setProperty("--sy", "50%");
  });
})();

/* ============================ SMOOTH SCROLL (Lenis) ============================ */
(async function initLenis() {
  try {
    const { default: Lenis } = await import("https://cdn.jsdelivr.net/npm/lenis@1.1.14/+esm");
    const lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 1.05 });
    const raf = (t) => { lenis.raf(t); requestAnimationFrame(raf); };
    requestAnimationFrame(raf);
    document.querySelectorAll('a[href^="#"]').forEach(a =>
      a.addEventListener("click", e => { e.preventDefault(); lenis.scrollTo(a.getAttribute("href"), { offset: -20 }); }));
  } catch (e) { /* smooth scroll is a nice-to-have */ }
})();
