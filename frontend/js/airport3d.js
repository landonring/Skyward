/* Skyward 3D airports — data-driven procedural generator.

   Turns the layout of any airfield into real WebGL geometry:
   - terrain, textured asphalt/concrete pavements, painted markings
   - extruded terminals and hangars (parapets, roofs, facades, roof kit)
   - a reusable control tower, jet bridges and instanced ground clutter
   - runway / taxiway edge lights (GPU points) and apron floodlights.

   Local axes are metres: x east, y up, z north. The scene lays each airport
   into Mercator space so it lines up with the map tiles and live traffic.
   Layout inputs (compact layout, clean JSON schema, OSM aeroway GeoJSON) are
   documented in ./airport-layout.js and accepted by normalizeAirportLayout.

   Returns { group, pointMats, stats, dispose } for the 3D aircraft layer. */

import * as THREE from "three";
import { normalizeAirportLayout, AIRCRAFT_CLASSES } from "./airport-layout.js";
export { LAYOUT_SCHEMA, normalizeAirportLayout } from "./airport-layout.js";

const RAD = Math.PI / 180;
const EARTH_R = 6378137;

/* ============================ seeded random ============================ */
function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ============================ textures ============================ */
function clampB(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }

function makeCanvasTexture(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function noiseFill(g, w, h, rng, rgb, amp) {
  const img = g.createImageData(w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rng() - 0.5) * 2 * amp;
    const n2 = (rng() - 0.5) * amp;
    d[i] = clampB(rgb[0] + n + n2 * 0.5);
    d[i + 1] = clampB(rgb[1] + n);
    d[i + 2] = clampB(rgb[2] + n - n2 * 0.5);
    d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

let texCache = null;
function textures() {
  if (texCache) return texCache;
  const rng = mulberry32(0x5c1a7d);

  const grass = makeCanvasTexture(256, 256, (g, w, h) => {
    noiseFill(g, w, h, rng, [64, 80, 54], 13);
    for (let i = 0; i < 44; i++) {
      const x = rng() * w, y = rng() * h, r = 10 + rng() * 36;
      const rad = g.createRadialGradient(x, y, 0, x, y, r);
      const dark = rng() < 0.55;
      rad.addColorStop(0, dark ? "rgba(24,34,20,.30)" : "rgba(112,128,86,.18)");
      rad.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = rad;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    for (let i = 0; i < 1500; i++) {
      const x = rng() * w, y = rng() * h, l = 3 + rng() * 6;
      g.strokeStyle = rng() < 0.5 ? "rgba(22,30,16,.28)" : "rgba(104,120,76,.20)";
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rng() - 0.5) * 4, y - l); g.stroke();
    }
  });

  const asphalt = makeCanvasTexture(512, 512, (g, w, h) => {
    noiseFill(g, w, h, rng, [84, 88, 93], 10);
    for (let i = 0; i < 1600; i++) {
      const x = rng() * w, y = rng() * h, r = rng() < 0.7 ? 1 : 1.8;
      const v = Math.floor(68 + rng() * 86);
      g.fillStyle = `rgba(${v},${v + 2},${v + 6},${0.22 + rng() * 0.32})`;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    for (let i = 0; i < 28; i++) {
      const x = rng() * w, y = rng() * h;
      g.strokeStyle = `rgba(28,30,34,${0.08 + rng() * 0.14})`;
      g.lineWidth = 1 + rng() * 1.6;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rng() - 0.5) * 70, y + (rng() - 0.5) * 70); g.stroke();
    }
    for (let i = 0; i < 18; i++) {
      let x = rng() * w, y = rng() * h;
      g.strokeStyle = "rgba(30,32,36,.35)"; g.lineWidth = 0.7;
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 5; k++) { x += (rng() - 0.5) * 28; y += (rng() - 0.5) * 28; g.lineTo(x, y); }
      g.stroke();
    }
  });

  const concrete = makeCanvasTexture(512, 512, (g, w, h) => {
    noiseFill(g, w, h, rng, [133, 135, 137], 5);
    // Soft weathering patches: poured apron, not a checkerboard of tiles.
    for (let i = 0; i < 34; i++) {
      const x = rng() * w, y = rng() * h, r = 26 + rng() * 70;
      const rad = g.createRadialGradient(x, y, 0, x, y, r);
      const dark = rng() < 0.55;
      rad.addColorStop(0, dark ? `rgba(44,46,50,${0.05 + rng() * 0.07})` : `rgba(206,208,210,${0.04 + rng() * 0.05})`);
      rad.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = rad; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    for (let i = 0; i < 700; i++) {
      const x = rng() * w, y = rng() * h;
      g.fillStyle = rng() < 0.5 ? "rgba(64,66,70,.14)" : "rgba(214,216,218,.11)";
      g.fillRect(x, y, 1 + rng() * 1.6, 1 + rng() * 1.6);
    }
    for (let i = 0; i < 8; i++) {
      let x = rng() * w, y = rng() * h;
      g.strokeStyle = `rgba(58,60,64,${0.16 + rng() * 0.12})`; g.lineWidth = 0.8;
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 4; k++) { x += (rng() - 0.5) * 26; y += (rng() - 0.5) * 26; g.lineTo(x, y); }
      g.stroke();
    }
    // Faint poured-slab joints with a thin highlight beside them.
    for (const v of [0.25, 0.75]) {
      const p = Math.round(w * v) + 0.5;
      g.strokeStyle = "rgba(70,73,77,.24)"; g.lineWidth = 2;
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, h); g.moveTo(0, p); g.lineTo(w, p); g.stroke();
      g.strokeStyle = "rgba(222,224,226,.15)"; g.lineWidth = 1;
      g.beginPath(); g.moveTo(p + 2.5, 0); g.lineTo(p + 2.5, h); g.moveTo(0, p + 2.5); g.lineTo(w, p + 2.5); g.stroke();
    }
  });

  const roof = makeCanvasTexture(256, 256, (g, w, h) => {
    noiseFill(g, w, h, rng, [122, 127, 134], 5);
    for (let i = 0; i < 16; i++) {
      g.fillStyle = rng() < 0.5 ? "rgba(255,255,255,.035)" : "rgba(0,0,0,.04)";
      g.fillRect(rng() * w, 0, 8 + rng() * 26, h);
    }
    for (let x = 0; x < w; x += 32) {
      g.fillStyle = "rgba(30,34,40,.45)"; g.fillRect(x, 0, 2, h);
      g.fillStyle = "rgba(236,240,246,.26)"; g.fillRect(x + 2, 0, 2, h);
    }
    g.fillStyle = "rgba(30,34,40,.28)";
    for (let y = 0; y < h; y += 128) g.fillRect(0, y, w, 2);
  });

  const cladding = makeCanvasTexture(256, 256, (g, w, h) => {
    noiseFill(g, w, h, rng, [126, 130, 136], 5);
    for (let py = 0; py < 4; py++) {
      for (let px = 0; px < 2; px++) {
        g.fillStyle = rng() < 0.5 ? "rgba(255,255,255,.03)" : "rgba(0,0,0,.04)";
        g.fillRect(px * 128 + 3, py * 64 + 3, 125, 61);
      }
    }
    for (let x = 0; x < w; x += 128) {
      g.fillStyle = "rgba(30,34,40,.5)"; g.fillRect(x, 0, 3, h);
      g.fillStyle = "rgba(232,236,242,.22)"; g.fillRect(x + 3, 0, 2, h);
    }
    for (let y = 0; y < h; y += 64) {
      g.fillStyle = "rgba(30,34,40,.42)"; g.fillRect(0, y, w, 3);
    }
    for (let i = 0; i < 12; i++) {
      const x = rng() * w;
      g.fillStyle = "rgba(30,36,44,.07)";
      g.fillRect(x, 0, 2 + rng() * 4, h);
    }
  });

  const glass = makeCanvasTexture(256, 256, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#a3b9cf");
    grad.addColorStop(0.45, "#5a7591");
    grad.addColorStop(1, "#283a4c");
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    const cols = 4, rows = 2, pw = w / cols, ph = h / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = rng();
        if (v < 0.26) g.fillStyle = "rgba(255,214,150,.5)";
        else if (v < 0.44) g.fillStyle = "rgba(196,220,242,.32)";
        else if (v < 0.7) g.fillStyle = "rgba(18,30,44,.42)";
        else g.fillStyle = "rgba(255,255,255,.05)";
        g.fillRect(c * pw + 2, r * ph + 2, pw - 4, ph - 4);
      }
    }
    g.fillStyle = "#141b24";
    for (let c = 0; c <= cols; c++) g.fillRect(c * pw - 3, 0, 6, h);
    for (let r = 0; r <= rows; r++) g.fillRect(0, r * ph - 2, w, 4);
  });

  const corrugated = makeCanvasTexture(128, 128, (g, w, h) => {
    noiseFill(g, w, h, rng, [128, 133, 140], 7);
    for (let x = 0; x < w; x += 16) {
      g.fillStyle = "rgba(28,34,42,.42)"; g.fillRect(x, 0, 5, h);
      g.fillStyle = "rgba(236,242,248,.25)"; g.fillRect(x + 5, 0, 4, h);
    }
  });

  const glow = makeCanvasTexture(64, 64, (g) => {
    g.clearRect(0, 0, 64, 64);
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.22, "rgba(255,255,255,.92)");
    grad.addColorStop(0.5, "rgba(255,255,255,.34)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  });
  glow.wrapS = glow.wrapT = THREE.ClampToEdgeWrapping;

  const pool = makeCanvasTexture(128, 128, (g) => {
    g.clearRect(0, 0, 128, 128);
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, "rgba(255,255,255,.95)");
    grad.addColorStop(0.28, "rgba(255,255,255,.55)");
    grad.addColorStop(0.62, "rgba(255,255,255,.17)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  });
  pool.wrapS = pool.wrapT = THREE.ClampToEdgeWrapping;

  texCache = { grass, asphalt, concrete, roof, cladding, glass, corrugated, glow, pool };
  return texCache;
}

export function getGlowTexture() { return textures().glow; }

/* ============================ palette & materials ============================ */
const LIGHT_GROUPS = {
  runway:     { color: 0xfff0cf, size: 3.6, opacity: 0.9 },
  approach:   { color: 0xffedc4, size: 4.6, opacity: 0.92 },
  green:      { color: 0x55ff9c, size: 3.4, opacity: 0.9 },
  red:        { color: 0xff5648, size: 3.3, opacity: 0.9 },
  papiRed:    { color: 0xff3b30, size: 3.0, opacity: 0.9 },
  taxiBlue:   { color: 0x4a8cff, size: 2.4, opacity: 0.88 },
  taxiLane:   { color: 0x3f7dff, size: 2.1, opacity: 0.82 },
  taxiGreen:  { color: 0x3cf28a, size: 2.2, opacity: 0.85 },
  lamp:       { color: 0xffe3b0, size: 5.8, opacity: 0.92 },
};

/* Flat colours (sRGB → linear). Used on untextured paint/metal and as vertex
   tints on textured surfaces. Tints are linear multipliers. */
const C = {
  white:       new THREE.Color(1.04, 0.99, 0.88),
  yellow:      new THREE.Color(0.98, 0.62, 0.10),
  yellowWorn:  new THREE.Color(0.86, 0.58, 0.16),
  red:         new THREE.Color(1.0, 0.16, 0.09),
  metalDark:   new THREE.Color("#4a5058"),
  metalMid:    new THREE.Color("#7d838c"),
  metalLight:  new THREE.Color("#a9aeb6"),
  concrete:    new THREE.Color("#b9bcc1"),
  bridgeFloor: new THREE.Color("#3f454d"),
  doorDark:    new THREE.Color("#3c4148"),
  pole:        new THREE.Color("#484d55"),
  pool:        new THREE.Color("#ffaf45"),
};
const T = {
  white:      new THREE.Color(1, 1, 1),
  terrain:    new THREE.Color(0.90, 0.94, 0.82),
  grassStrip: new THREE.Color(0.78, 0.86, 0.72),
  runway:     new THREE.Color(0.60, 0.58, 0.55),
  shoulder:   new THREE.Color(0.34, 0.30, 0.25),
  taxiway:    new THREE.Color(0.78, 0.75, 0.71),
  taxilane:   new THREE.Color(0.66, 0.64, 0.60),
  apron:      new THREE.Color(0.94, 0.92, 0.87),
  roof:       new THREE.Color(0.86, 0.86, 0.84),
  cladding:   new THREE.Color(0.88, 0.88, 0.88),
  corrugated: new THREE.Color(0.86, 0.86, 0.86),
};
const tint = (base, k) => new THREE.Color(base.r * k, base.g * k, base.b * k);

let shared = null;
function mats() {
  if (shared) return shared;
  const t = textures();
  const std = o => new THREE.MeshStandardMaterial(Object.assign({ vertexColors: true }, o));
  const side = THREE.DoubleSide;
  shared = {
    // Ground layers skip the depth buffer and draw in fixed renderOrder
    // (terrain → skirt → concrete → asphalt → paint). MapLibre's depth range
    // is too coarse at 3D zoom for 10-50 cm height offsets; depth testing
    // made grass poke through aprons and turned paint and pools into shards.
    terrain: std({ map: t.grass, side, roughness: 1, metalness: 0, emissive: 0x1d2a22, emissiveIntensity: 0.42, depthTest: false, depthWrite: false }),
    concrete: std({ map: t.concrete, side, roughness: 0.88, metalness: 0.02, emissive: 0x242628, emissiveIntensity: 0.34, depthTest: false, depthWrite: false }),
    asphalt: std({ map: t.asphalt, side, roughness: 0.93, metalness: 0.03, emissive: 0x1c1e22, emissiveIntensity: 0.4, depthTest: false, depthWrite: false }),
    paint: std({ roughness: 0.82, metalness: 0, side, emissive: 0x1f2226, emissiveIntensity: 0.3, depthTest: false, depthWrite: false }),
    roofs: std({ map: t.roof, roughness: 0.62, metalness: 0.2, side, emissive: 0x2a323c, emissiveIntensity: 0.38 }),
    cladding: std({ map: t.cladding, roughness: 0.74, metalness: 0.12, side, emissive: 0x2a323c, emissiveIntensity: 0.4 }),
    glass: std({ map: t.glass, roughness: 0.28, metalness: 0.22, side, emissive: 0x1f3244, emissiveIntensity: 0.36 }),
    corrugated: std({ map: t.corrugated, roughness: 0.64, metalness: 0.18, side, emissive: 0x2a323c, emissiveIntensity: 0.36 }),
    metal: std({ roughness: 0.55, metalness: 0.25, side, emissive: 0x2a323c, emissiveIntensity: 0.36 }),
    pools: new THREE.MeshBasicMaterial({
      map: t.pool, vertexColors: true, transparent: true, opacity: 0.55,
      depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -10, polygonOffsetUnits: -20,
    }),
  };
  return shared;
}

let unitBox = null;
function getUnitBox() {
  if (!unitBox) {
    unitBox = new THREE.BoxGeometry(1, 1, 1);
    unitBox.userData.sharedGeometry = true;
  }
  return unitBox;
}

let instMats = null;
function instancedMats() {
  if (instMats) return instMats;
  instMats = {
    body: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.38 }),
    cab: new THREE.MeshStandardMaterial({ color: new THREE.Color("#1c242c"), roughness: 0.28, metalness: 0.45 }),
    hvac: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.5 }),
    skylight: new THREE.MeshStandardMaterial({ color: new THREE.Color("#9fb6c9"), roughness: 0.16, metalness: 0.3, emissive: 0xffc47a, emissiveIntensity: 0.32 }),
    cargo: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.15 }),
  };
  return instMats;
}

/* ============================ generic helpers ============================ */
function cleanRing(pts) {
  const out = [];
  for (const p of pts) {
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.01 && Math.abs(last[1] - p[1]) < 0.01) continue;
    out.push([p[0], p[1]]);
  }
  if (out.length > 2) {
    const a = out[0], z = out[out.length - 1];
    if (Math.abs(a[0] - z[0]) < 0.01 && Math.abs(a[1] - z[1]) < 0.01) out.pop();
  }
  return out;
}

function cleanLine(pts) {
  const out = [];
  for (const p of pts) {
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.05) continue;
    out.push([p[0], p[1]]);
  }
  return out;
}

function ringArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function polyCentroid(ring) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const cr = p[0] * q[1] - q[0] * p[1];
    a += cr; cx += (p[0] + q[0]) * cr; cz += (p[1] + q[1]) * cr;
  }
  if (Math.abs(a) < 1e-6) return null;
  return [cx / (3 * a), cz / (3 * a)];
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / ((zj - zi) || 1e-9) + xi)) inside = !inside;
  }
  return inside;
}

function distPointSeg(x, z, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  let tt = l2 > 1e-9 ? ((x - a[0]) * dx + (z - a[1]) * dz) / l2 : 0;
  tt = Math.max(0, Math.min(1, tt));
  const px = a[0] + dx * tt, pz = a[1] + dz * tt;
  return { d: Math.hypot(x - px, z - pz), x: px, z: pz, dx: dx / (Math.sqrt(l2) || 1), dz: dz / (Math.sqrt(l2) || 1), t: tt };
}

function distToRing(x, z, ring) {
  let m = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const d = distPointSeg(x, z, ring[i], ring[(i + 1) % ring.length]).d;
    if (d < m) m = d;
  }
  return m;
}

function nearestOnRings(x, z, items, maxD) {
  let best = null;
  for (const it of items) {
    const r = it.pts || it.ring || it;
    if (it.minX != null) {
      if (x < it.minX - maxD || x > it.maxX + maxD || z < it.minZ - maxD || z > it.maxZ + maxD) continue;
    }
    for (let i = 0; i < r.length; i++) {
      const p = r[i], q = r[(i + 1) % r.length];
      const t = distPointSeg(x, z, p, q);
      if (t.d <= maxD && (!best || t.d < best.d)) {
        // Perpendicular to the edge, flipped to point away from the interior.
        let nx = t.dz, nz = -t.dx;
        if (pointInRing(t.x + nx * 2.5, t.z + nz * 2.5, r)) { nx = -nx; nz = -nz; }
        best = { x: t.x, z: t.z, d: t.d, dx: t.dx, dz: t.dz, nx, nz };
      }
    }
  }
  return best;
}

function ringBBox(pts) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
  }
  return { minX, maxX, minZ, maxZ };
}

function nearestOnLines(x, z, lines, maxD) {
  let best = null;
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const t = distPointSeg(x, z, line[i], line[i + 1]);
      if (t.d <= maxD && (!best || t.d < best.d)) best = { x: t.x, z: t.z, d: t.d, dx: t.dx, dz: t.dz };
    }
  }
  return best;
}

function sampleInRing(ring, rng, margin, avoid, minAvoid) {
  const bb = ringBBox(ring);
  for (let k = 0; k < 70; k++) {
    const x = bb.minX + rng() * (bb.maxX - bb.minX);
    const z = bb.minZ + rng() * (bb.maxZ - bb.minZ);
    if (!pointInRing(x, z, ring)) continue;
    if (distToRing(x, z, ring) < margin) continue;
    if (avoid && avoid.length) {
      let ok = true;
      for (const p of avoid) if (Math.hypot(p[0] - x, p[1] - z) < (minAvoid || 5)) { ok = false; break; }
      if (!ok) continue;
    }
    return [x, z];
  }
  return null;
}

function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return [];
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

/* ============================ geometry builder ============================ */
function createBuilder() {
  const nb = withUV => ({ pos: [], col: [], uv: withUV ? [] : null });
  const B = {
    terrain: nb(true), skirt: nb(true), concrete: nb(true), asphalt: nb(true), paint: nb(false),
    roofs: nb(true), cladding: nb(true), glass: nb(true), corrugated: nb(true),
    metal: nb(false), pools: nb(true),
  };
  const lights = {};
  const lightSeen = new Set();
  let lightCount = 0;
  const LIGHT_CAP = 20000;

  function pushV(bucket, p, c, uv) {
    bucket.pos.push(p[0], p[1], p[2]);
    bucket.col.push(c.r, c.g, c.b);
    if (bucket.uv) bucket.uv.push(uv ? uv[0] : 0, uv ? uv[1] : 0);
  }
  function tri(bucket, a, b, c, color, uvs) {
    pushV(bucket, a, color, uvs && uvs[0]);
    pushV(bucket, b, color, uvs && uvs[1]);
    pushV(bucket, c, color, uvs && uvs[2]);
  }
  function faceNormal(a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  }
  function quadN(bucket, verts, color, uvs, nx, ny, nz) {
    let vs = verts, us = uvs;
    const n = faceNormal(verts[0], verts[1], verts[2]);
    if (n[0] * nx + n[1] * ny + n[2] * nz < 0) {
      vs = [verts[0], verts[3], verts[2], verts[1]];
      if (uvs) us = [uvs[0], uvs[3], uvs[2], uvs[1]];
    }
    tri(bucket, vs[0], vs[1], vs[2], color, us && [us[0], us[1], us[2]]);
    tri(bucket, vs[0], vs[2], vs[3], color, us && [us[0], us[2], us[3]]);
  }
  function flatTri(bucket, a, b, c, color, tile) {
    let n = faceNormal(a, b, c);
    if (n[1] < 0) { const t = b; b = c; c = t; }
    const uv = tile && bucket.uv
      ? [[a[0] / tile, a[2] / tile], [b[0] / tile, b[2] / tile], [c[0] / tile, c[2] / tile]]
      : null;
    tri(bucket, a, b, c, color, uv);
  }
  function flatQuad(bucket, a, b, c, d, color, tile) {
    flatTri(bucket, a, b, c, color, tile);
    flatTri(bucket, a, c, d, color, tile);
  }
  function fillPolygon(bucket, ring, y, color, tile) {
    const pts = cleanRing(ring);
    if (pts.length < 3) return;
    if (Math.abs(ringArea(pts)) < 0.5) return;
    let faces;
    try {
      faces = THREE.ShapeUtils.triangulateShape(pts.map(p => new THREE.Vector2(p[0], p[1])), []);
    } catch (e) { return; }
    for (const f of faces) {
      const a = pts[f[0]], b = pts[f[1]], c = pts[f[2]];
      if (!a || !b || !c) continue;
      flatTri(bucket, [a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], color, tile);
    }
  }
  function offsetEdges(pts, hw) {
    const n = pts.length, left = [], right = [];
    const dirAt = (a, b) => {
      let dx = b[0] - a[0], dz = b[1] - a[1];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      return { nx: -dz, nz: dx };
    };
    for (let i = 0; i < n; i++) {
      let nx = 0, nz = 0, dPrev = null, dNext = null;
      if (i > 0) { dPrev = dirAt(pts[i - 1], pts[i]); nx += dPrev.nx; nz += dPrev.nz; }
      if (i < n - 1) { dNext = dirAt(pts[i], pts[i + 1]); nx += dNext.nx; nz += dNext.nz; }
      const l = Math.hypot(nx, nz);
      if (l < 1e-4) { nx = 0; nz = 1; } else { nx /= l; nz /= l; }
      let miter = 1;
      if (dPrev && dNext) miter = Math.min(2.1, 1 / Math.max(0.35, nx * dPrev.nx + nz * dPrev.nz));
      left.push([pts[i][0] + nx * hw * miter, pts[i][1] + nz * hw * miter]);
      right.push([pts[i][0] - nx * hw * miter, pts[i][1] - nz * hw * miter]);
    }
    return { left, right };
  }
  function ribbon(bucket, pts, width, y, color, tile) {
    const clean = cleanLine(pts);
    if (clean.length < 2) return;
    const { left, right } = offsetEdges(clean, width / 2);
    for (let i = 0; i < clean.length - 1; i++) {
      flatQuad(bucket,
        [left[i][0], y, left[i][1]], [right[i][0], y, right[i][1]],
        [right[i + 1][0], y, right[i + 1][1]], [left[i + 1][0], y, left[i + 1][1]], color, tile);
    }
  }
  function strip(bucket, a, b, width, y, color, tile) { ribbon(bucket, [a, b], width, y, color, tile); }
  function dashed(bucket, pts, width, y, color, dash, gap, offset) {
    const period = dash + gap;
    let acc = offset || 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const ux = dx / len, uz = dz / len;
      const nx = -uz * (width / 2), nz = ux * (width / 2);
      let s = 0;
      while (s < len - 1e-6) {
        const phase = (((acc + s) % period) + period) % period;
        if (phase < dash) {
          const run = Math.min(dash - phase, len - s);
          if (run > 0.05) {
            const ax = p[0] + ux * s, az = p[1] + uz * s;
            const bx = ax + ux * run, bz = az + uz * run;
            flatQuad(bucket,
              [ax + nx, y, az + nz], [ax - nx, y, az - nz],
              [bx - nx, y, bz - nz], [bx + nx, y, bz + nz], color, 0);
          }
          s += Math.max(run, 0.02);
        } else s += period - phase;
      }
      acc += len;
    }
  }
  function walk(pts, spacing, start, cb) {
    let acc = 0, next = start;
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      while (next <= acc + len) {
        const t = (next - acc) / len;
        cb(p[0] + dx * t, p[1] + dz * t);
        next += spacing;
      }
      acc += len;
    }
  }
  function offsetRing(ring, delta) {
    const n = ring.length;
    if (n < 3) return null;
    const A = ringArea(ring);
    if (Math.abs(A) < 1) return null;
    const sign = A > 0 ? 1 : -1;
    const inN = [];
    for (let i = 0; i < n; i++) {
      const p = ring[i], q = ring[(i + 1) % n];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const l = Math.hypot(dx, dz) || 1;
      inN.push([(-dz / l) * sign, (dx / l) * sign]);
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      const nPrev = inN[(i - 1 + n) % n], nNext = inN[i];
      let nx = nPrev[0] + nNext[0], nz = nPrev[1] + nNext[1];
      const l = Math.hypot(nx, nz);
      if (l < 1e-4) { nx = nNext[0]; nz = nNext[1]; } else { nx /= l; nz /= l; }
      const dot = Math.max(0.45, nx * nNext[0] + nz * nNext[1]);
      const miter = Math.min(1.9, 1 / dot);
      out.push([ring[i][0] + nx * delta * miter, ring[i][1] + nz * delta * miter]);
    }
    return out;
  }
  // Wall from p0 to p1 (local x,z) between y0..y1, facing (nx,nz); UVs in metres.
  function wall(bucket, p0, p1, y0, y1, nx, nz, color, u0, u1, v0, v1) {
    quadN(bucket,
      [[p0[0], y0, p0[1]], [p1[0], y0, p1[1]], [p1[0], y1, p1[1]], [p0[0], y1, p0[1]]],
      color, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], nx, 0, nz);
  }
  function addBox(bucket, cx, yBase, cz, sx, sy, sz, yaw, color, opts) {
    const o = opts || {};
    const tile = o.tile || 4;
    const tileU = o.tileU || tile, tileV = o.tileV || tile;
    const topColor = o.top || color;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (lx, lz, y) => [cx + lx * c + lz * s, y, cz - lx * s + lz * c];
    const bx = sx / 2, bz = sz / 2, y0 = yBase, y1 = yBase + sy;
    const a = P(-bx, -bz, y0), b = P(bx, -bz, y0), cc = P(bx, bz, y0), d = P(-bx, bz, y0);
    const e = P(-bx, -bz, y1), f = P(bx, -bz, y1), g = P(bx, bz, y1), h = P(-bx, bz, y1);
    quadN(bucket, [a, b, f, e], color, [[0, 0], [sx / tileU, 0], [sx / tileU, sy / tileV], [0, sy / tileV]], -s, 0, -c);
    quadN(bucket, [cc, d, h, g], color, [[0, 0], [sx / tileU, 0], [sx / tileU, sy / tileV], [0, sy / tileV]], s, 0, c);
    quadN(bucket, [b, cc, g, f], color, [[0, 0], [sz / tileU, 0], [sz / tileU, sy / tileV], [0, sy / tileV]], c, 0, -s);
    quadN(bucket, [d, a, e, h], color, [[0, 0], [sz / tileU, 0], [sz / tileU, sy / tileV], [0, sy / tileV]], -c, 0, s);
    quadN(bucket, [e, f, g, h], topColor, [[0, 0], [sx / tileU, 0], [sx / tileU, sz / tileV], [0, sz / tileV]], 0, 1, 0);
    if (o.bottom) quadN(bucket, [a, d, cc, b], color, null, 0, -1, 0);
  }
  function addCylinder(bucket, cx, cz, r0, r1, y0, y1, sides, color, opts) {
    const o = opts || {};
    const tileU = o.tileU || 6, tileV = o.tileV || 4;
    const capColor = o.cap || color;
    const totalU = (2 * Math.PI * ((r0 + r1) / 2)) / tileU;
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const p0 = [cx + c0 * r0, y0, cz + s0 * r0], p1 = [cx + c1 * r0, y0, cz + s1 * r0];
      const p2 = [cx + c1 * r1, y1, cz + s1 * r1], p3 = [cx + c0 * r1, y1, cz + s0 * r1];
      const nx = (c0 + c1) / 2, nz = (s0 + s1) / 2;
      const u0 = (i / sides) * totalU, u1 = ((i + 1) / sides) * totalU;
      quadN(bucket, [p0, p1, p2, p3], color, [[u0, y0 / tileV], [u1, y0 / tileV], [u1, y1 / tileV], [u0, y1 / tileV]], nx, 0, nz);
    }
    if (o.top !== false && r1 > 0.01) {
      for (let i = 0; i < sides; i++) {
        const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
        flatTri(bucket,
          [cx, y1, cz], [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1],
          [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1], capColor, o.tile || 4);
      }
    }
  }
  function addLight(group, x, y, z, dedupe) {
    if (!LIGHT_GROUPS[group]) return;
    if (dedupe) {
      const key = group + ":" + Math.round(x / 2) + ":" + Math.round(z / 2);
      if (lightSeen.has(key)) return;
      lightSeen.add(key);
    }
    if (lightCount >= LIGHT_CAP) return;
    lightCount++;
    (lights[group] || (lights[group] = [])).push(x, y, z);
  }
  function addPool(cx, cz, radius, y) {
    const n = 18, pools = B.pools, cUV = [0.5, 0.5];
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * radius, z0 = cz + Math.sin(a0) * radius;
      const x1 = cx + Math.cos(a1) * radius, z1 = cz + Math.sin(a1) * radius;
      pushV(pools, [cx, y, cz], C.pool, cUV);
      pushV(pools, [x0, y, z0], C.pool, [0.5 + Math.cos(a0) * 0.48, 0.5 + Math.sin(a0) * 0.48]);
      pushV(pools, [x1, y, z1], C.pool, [0.5 + Math.cos(a1) * 0.48, 0.5 + Math.sin(a1) * 0.48]);
    }
  }
  return { B, lights, tri, quadN, flatTri, flatQuad, fillPolygon, ribbon, strip, dashed, offsetEdges, offsetRing, walk, wall, addBox, addCylinder, addLight, addPool };
}

/* ============================ reusable control tower ============================ */
const towerTemplates = new Map();
function getTowerTemplate(heightM) {
  const H = Math.round(clamp(heightM, 22, 95) / 2) * 2;
  let tpl = towerTemplates.get(H);
  if (tpl) return tpl;
  const b = createBuilder(), B = b.B;
  // Concrete pad and base annex.
  b.addCylinder(B.cladding, 0, 0, 6.2, 5.9, 0, 1.4, 8, C.concrete, { tileU: 10, tileV: 4, cap: C.concrete });
  b.addBox(B.cladding, 4.9, 0.3, 0, 4.6, 3.4, 3.6, 0, T.cladding, { tileU: 6, tileV: 6, top: T.roof });
  // Tapered shaft.
  b.addCylinder(B.cladding, 0, 0, 2.9, 2.35, 1.2, H, 12, T.cladding, { tileU: 7, tileV: 6, top: false });
  // Gallery floor slab and glazed cab drum.
  b.addCylinder(B.metal, 0, 0, 6.5, 6.5, H, H + 0.7, 16, C.metalMid, { cap: C.metalLight });
  b.addCylinder(B.glass, 0, 0, 5.8, 6.35, H + 0.7, H + 5.3, 16, T.white, { tileU: 9, tileV: 4, top: false });
  // Overhanging roof cap, finial and antenna mast.
  b.addCylinder(B.metal, 0, 0, 7.0, 6.9, H + 5.3, H + 6.0, 16, C.metalDark, { cap: C.metalMid });
  b.addCylinder(B.metal, 0, 0, 6.9, 1.9, H + 6.0, H + 7.3, 16, C.metalMid, { cap: C.metalMid });
  b.addCylinder(B.metal, 0, 0, 0.6, 0.32, H + 7.3, H + 8.4, 8, C.metalDark, { cap: C.metalDark });
  b.addCylinder(B.metal, 0, 0, 0.16, 0.12, H + 8.4, H + 11.6, 6, C.metalDark, { top: false });
  const parts = [];
  const mk = (bucket, bg) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(bucket.pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(bucket.col, 3));
    if (bucket.uv && bucket.uv.length) geo.setAttribute("uv", new THREE.Float32BufferAttribute(bucket.uv, 2));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.userData.sharedGeometry = true;
    parts.push({ geo, mat: bg });
  };
  mk(B.cladding, "cladding");
  mk(B.glass, "glass");
  mk(B.metal, "metal");
  tpl = { parts, beaconY: H + 11.8 };
  towerTemplates.set(H, tpl);
  return tpl;
}

/* ============================ instancing helpers ============================ */
function addInstancedBoxes(group, material, items) {
  if (!items || !items.length) return null;
  const mesh = new THREE.InstancedMesh(getUnitBox(), material, items.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), e = new THREE.Euler();
  const col = new THREE.Color();
  let hasColor = false;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    e.set(0, it.yaw || 0, 0);
    q.setFromEuler(e);
    p.set(it.x, it.y, it.z);
    s.set(it.sx, it.sy, it.sz);
    m.compose(p, q, s);
    mesh.setMatrixAt(i, m);
    if (it.color) { mesh.setColorAt(i, col.set(it.color)); hasColor = true; }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (hasColor && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  group.add(mesh);
  return mesh;
}

/* Make a small alpha label atlas from runway end designators (up to 16). */
function makeRunwayAtlas(labels) {
  if (!labels.length) return null;
  const cellW = 256, cellH = 128, cols = 4, rows = Math.max(1, Math.ceil(labels.length / cols));
  const c = document.createElement("canvas");
  c.width = cols * cellW; c.height = rows * cellH;
  const g = c.getContext("2d");
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = "#f2f4f7";
  g.textAlign = "center"; g.textBaseline = "middle";
  const map = new Map();
  labels.forEach((label, i) => {
    const cx = (i % cols) * cellW + cellW / 2, cy = Math.floor(i / cols) * cellH + cellH / 2;
    let size = 104;
    g.font = `700 ${size}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
    const w = g.measureText(label).width;
    if (w > cellW * 0.84) { size *= (cellW * 0.84) / w; g.font = `700 ${size}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`; }
    g.fillText(label, cx, cy + 2);
    const u0 = ((i % cols) * cellW + cellW * 0.04) / c.width;
    const u1 = ((i % cols) * cellW + cellW * 0.96) / c.width;
    const vTop = 1 - (Math.floor(i / cols) * cellH + cellH * 0.06) / c.height;
    const vBot = 1 - (Math.floor(i / cols) * cellH + cellH * 0.94) / c.height;
    map.set(label, { u0, u1, vTop, vBot });
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: false, alphaTest: 0.35, vertexColors: true, side: THREE.DoubleSide,
    depthWrite: true, depthTest: true, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -9,
    color: 0xffffff,
  });
  mat.userData.owned = true;
  return { tex, mat, map };
}

/* ============================ main generator ============================ */
export function buildAirport3d(input) {
  const n = normalizeAirportLayout(input);
  const b = createBuilder();
  const B = b.B;
  const [lon0, lat0] = n.center;
  const cosLat = Math.cos(lat0 * RAD) || 1;
  const toLocal = (lon, lat) => [
    (Number(lon) - lon0) * RAD * EARTH_R * cosLat,
    (Number(lat) - lat0) * RAD * EARTH_R,
  ];
  const toLocalRing = ring => cleanRing(ring.map(c => toLocal(c[0], c[1])));
  const toLocalLine = line => cleanLine(line.map(c => toLocal(c[0], c[1])));
  const rng = mulberry32(hashString(String(n.ident) + "|" + String(n.name)));
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;

  /* ---- vertical layering (metres above the local ground plane) ---- */
  // Ground buckets draw in fixed renderOrder without depth test; these
  // offsets keep them clear of the depth-tested props (light pools, runway
  // numbers, aircraft, lamps) instead of fighting over depth-buffer precision.
  const Y = {
    terrain: 0.15, grass: 0.55, shoulder: 0.78,
    apron: 1.0, pad: 0.9, taxilane: 1.22, runway: 1.28, taxiway: 1.26, pool: 1.74,
  };
  const markY = base => base + 0.16;

  /* ---- convert normalized layout to local metres ---- */
  const runways = [];
  for (const r of n.runways) {
    const pts = toLocalLine(r.coords);
    if (pts.length < 2) continue;
    let len = 0;
    for (let i = 0; i < pts.length - 1; i++) len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    if (len < 100) continue;
    runways.push({ pts, len, ref: String(r.ref || "").trim(), surface: String(r.surface || ""), widthM: r.widthM });
  }
  const pavementPoints = [];
  for (const r of runways) for (let i = 0; i < r.pts.length - 1; i++) pavementPoints.push(r.pts[i]);

  const taxis = [];
  const taxiLines = [];
  for (const t of n.taxiways) {
    const pts = toLocalLine(t.coords);
    if (pts.length < 2) continue;
    const isLane = t.kind === "taxilane";
    const width = clamp(t.widthM || (isLane ? 11 : 18), 5, 45);
    const surface = String(t.surface || "").toLowerCase();
    taxis.push({
      kind: t.kind, ref: t.ref, width, pts, surface,
      grass: /grass|turf|dirt|unpaved/.test(surface),
      concrete: /concrete|cement/.test(surface),
    });
    taxiLines.push(pts);
    for (const p of pts) pavementPoints.push(p);
  }

  const aprons = [];
  for (const a of n.aprons) {
    const pts = toLocalRing(a.polygon);
    if (pts.length < 3) continue;
    const area = Math.abs(ringArea(pts));
    if (area < 30) continue;
    aprons.push({ pts, area, ref: a.ref || "", centroid: polyCentroid(pts) });
    for (const p of pts) pavementPoints.push(p);
  }

  const termRings = [];
  const terms = [];
  for (const t of n.terminals) {
    const pts = toLocalRing(t.polygon);
    if (pts.length < 3) continue;
    const area = Math.abs(ringArea(pts));
    if (area < 140) continue;
    let h = t.heightM != null && isFinite(t.heightM) ? t.heightM : (10 + Math.min(1, area / 32000) * 6 + rng() * 1.6);
    h = Math.round(clamp(h, 8, 34) * 2) / 2;
    const c = polyCentroid(pts);
    terms.push({ pts, area, name: t.name || "", height: h, centroid: c, bb: ringBBox(pts) });
    termRings.push({ pts, ...ringBBox(pts) });
    for (const p of pts) pavementPoints.push(p);
  }
  const hangars = [];
  for (const h of n.hangars) {
    const pts = toLocalRing(h.polygon);
    if (pts.length < 3) continue;
    const area = Math.abs(ringArea(pts));
    if (area < 60) continue;
    let ht = h.heightM != null && isFinite(h.heightM) ? h.heightM : (9 + Math.min(7, area / 2200) + rng() * 1.5);
    ht = Math.round(clamp(ht, 6, 28) * 2) / 2;
    hangars.push({ pts, area, name: h.name || "", height: ht, centroid: polyCentroid(pts), bb: ringBBox(pts) });
    termRings.push({ pts, ...ringBBox(pts) });
  }

  const helipads = [];
  for (const h of n.helipads) {
    let c = null, area = 0, pts = null;
    if (h.polygon) {
      pts = toLocalRing(h.polygon);
      if (pts.length >= 3) { area = Math.abs(ringArea(pts)); c = polyCentroid(pts); }
    } else if (h.point) {
      const p = toLocal(p.point[0], h.point[1]);
      c = p; pts = [[p[0] - 10, p[1] - 10], [p[0] + 10, p[1] - 10], [p[0] + 10, p[1] + 10], [p[0] - 10, p[1] + 10]];
      area = 400;
    }
    if (c) helipads.push({ pts, area, centroid: c, ref: h.ref || "" });
  }

  const aerodromeRings = [];
  for (const a of n.aerodrome) {
    const pts = toLocalRing(a.polygon);
    if (pts.length >= 3) aerodromeRings.push({ pts, area: Math.abs(ringArea(pts)) });
  }

  /* ---- 1. terrain: airport grass, from aerodrome boundary or hull ---- */
  let terrainRings = [];
  if (aerodromeRings.length) {
    aerodromeRings.sort((a, c) => c.area - a.area);
    terrainRings = aerodromeRings.filter(a => a.area > 4000 && a.area < 160e6).slice(0, 2).map(a => a.pts);
  }
  if (!terrainRings.length && pavementPoints.length >= 3) {
    // Deduplicate points on a 4 m grid, then wrap the hull with a soft margin.
    const seen = new Set(), ded = [];
    for (const p of pavementPoints) {
      const k = Math.round(p[0] / 4) + ":" + Math.round(p[1] / 4);
      if (seen.has(k)) continue;
      seen.add(k); ded.push(p);
    }
    const hull = convexHull(ded);
    if (hull.length >= 3) {
      const c = polyCentroid(hull) || [0, 0];
      const grown = hull.map(p => {
        const dx = p[0] - c[0], dz = p[1] - c[1];
        const l = Math.hypot(dx, dz) || 1;
        const m = 80 + rng() * 45;
        return [p[0] + (dx / l) * m, p[1] + (dz / l) * m];
      });
      terrainRings = [grown];
    }
  }
  for (const ring of terrainRings) b.fillPolygon(B.terrain, ring, Y.terrain, T.terrain, 24);

  /* ---- 2. helipads ---- */
  for (const h of helipads) {
    if (!h.pts) continue;
    b.fillPolygon(B.concrete, h.pts, Y.apron, T.apron, 24);
    const r = clamp(Math.sqrt(h.area) * 0.32, 3.5, 9);
    const cx = h.centroid[0], cz = h.centroid[1], y = markY(Y.apron);
    b.strip(B.paint, [cx - r * 0.45, cz - r * 0.7], [cx - r * 0.45, cz + r * 0.7], 1.1, y, C.white);
    b.strip(B.paint, [cx + r * 0.45, cz - r * 0.7], [cx + r * 0.45, cz + r * 0.7], 1.1, y, C.white);
    b.strip(B.paint, [cx - r * 0.45, cz], [cx + r * 0.45, cz], 1.1, y + 0.005, C.white);
  }

  /* ---- 3. aprons: light concrete slabs ---- */
  for (const ap of aprons) {
    b.fillPolygon(B.concrete, ap.pts, Y.apron, tint(T.apron, 0.95 + rng() * 0.07), 24);
  }

  /* ---- 4. runways and grass strips ---- */
  for (const r of runways) {
    const pts = r.pts, A = pts[0], Bp = pts[pts.length - 1];
    const dx = Bp[0] - A[0], dz = Bp[1] - A[1], L = Math.hypot(dx, dz);
    if (L < 120) continue;
    const grass = /grass|turf|dirt|unpaved|gravel|sand|snow/.test(r.surface);
    const concrete = !grass && /concrete|cement|paved/.test(r.surface);
    r.grass = grass;
    r.L = L;
    r.ux = dx / L; r.uz = dz / L;
    if (grass) {
      r.width = clamp(r.widthM || 24, 16, 40);
      b.ribbon(B.terrain, pts, r.width + 6, Y.grass, T.grassStrip, 20);
      r.paved = false;
      continue;
    }
    r.paved = true;
    r.width = clamp(r.widthM || (L > 1500 ? 45 : (L > 900 ? 32 : 22)), 16, 62);
    b.ribbon(B.asphalt, pts, r.width + 10, Y.shoulder, T.shoulder, 16);
    if (concrete) b.ribbon(B.concrete, pts, r.width, Y.runway, tint(T.apron, 0.8), 28);
    else b.ribbon(B.asphalt, pts, r.width, Y.runway, T.runway, 14);
  }

  /* ---- 5. taxiways and taxilanes ---- */
  let taxiLightCount = 0;
  for (const t of taxis) {
    const y = t.kind === "taxilane" ? Y.taxilane : Y.taxiway;
    if (t.grass) {
      b.ribbon(B.terrain, t.pts, t.width + 3, Y.grass, T.grassStrip, 20);
      continue;
    }
    if (t.concrete) b.ribbon(B.concrete, t.pts, t.width, y, tint(T.apron, 0.78), 24);
    else b.ribbon(B.asphalt, t.pts, t.width, y, t.kind === "taxilane" ? T.taxilane : T.taxiway, 14);
    b.ribbon(B.paint, t.pts, 0.7, markY(y), C.yellow);
    const edges = b.offsetEdges(t.pts, t.width / 2 + 1.3);
    const edgeGroup = t.kind === "taxilane" ? "taxiLane" : "taxiBlue";
    const edgeStep = t.kind === "taxilane" ? 88 : 68;
    for (const edge of [edges.left, edges.right]) {
      b.walk(edge, edgeStep, 20, (x, z) => {
        if (taxiLightCount++ > 9000) return;
        b.addLight(edgeGroup, x, 2.0, z, true);
      });
    }
    if (t.kind === "taxilane") continue;
    b.walk(t.pts, 112, 30, (x, z) => {
      if (taxiLightCount++ > 9000) return;
      b.addLight("taxiGreen", x, 2.0, z, true);
    });
  }

  /* ---- 6. runway markings, lights and designators ---- */
  const numLabels = [];
  const numQuads = [];  // {label, corners:[bl,br,tr,tl]} -> filled after atlas is built
  for (const r of runways) {
    if (!r.paved) continue;
    const A = r.pts[0], Bp = r.pts[r.pts.length - 1];
    const L = r.L, wRW = r.width, hw = wRW / 2;
    const ux = r.ux, uz = r.uz, vx = -uz, vz = ux;   // v = left of A→B
    const at = (p, s, lat) => [p[0] + ux * s + vx * lat, p[1] + uz * s + vz * lat];
    const ym = markY(Y.runway);

    // Edge lines and dashed centreline.
    b.strip(B.paint, at(A, 0, hw - 1.4), at(Bp, 0, hw - 1.4), 0.8, ym, C.white);
    b.strip(B.paint, at(A, 0, -(hw - 1.4)), at(Bp, 0, -(hw - 1.4)), 0.8, ym, C.white);
    b.dashed(B.paint, [A, Bp], 1.1, ym, C.white, 36, 24, 6);

    const endRefs = r.ref ? r.ref.split("/").map(s => s.trim()).filter(Boolean) : [];
    const hdgAB = ((Math.atan2(ux, uz) / RAD) + 360) % 360;
    let firstLabel = null, secondLabel = null;
    if (endRefs.length >= 1) {
      let refFirst = endRefs[0];
      if (endRefs.length >= 2) {
        const m = (refFirst.match(/\d+/) || [])[0];
        const want = m ? (parseInt(m, 10) % 36) * 10 : null;
        let diff = want == null ? 0 : Math.abs(((hdgAB - want + 540) % 360) - 180);
        if (want != null && diff > 90) { refFirst = endRefs[1]; secondLabel = endRefs[0]; } else secondLabel = endRefs[1];
      }
      firstLabel = refFirst;
    }
    const ends = [
      { p: A, sux: ux, suz: uz, label: firstLabel, rwyHdg: hdgAB },
      { p: Bp, sux: -ux, suz: -uz, label: secondLabel, rwyHdg: (hdgAB + 180) % 360 },
    ];
    for (let ei = 0; ei < ends.length; ei++) {
      const e = ends[ei];
      const P = e.p, uu = [e.sux, e.suz], vv = [-e.suz, e.sux];
      const lv = [-uu[1], uu[0]];   // left of the landing direction
      const rect = (sMid, lat, lenA, widA, color, yOff) => {
        const cx = P[0] + uu[0] * sMid + vv[0] * lat, cz = P[1] + uu[1] * sMid + vv[1] * lat;
        const q = (ds, dl) => [cx + uu[0] * ds + vv[0] * dl, cz + uu[1] * ds + vv[1] * dl];
        const y = ym + (yOff || 0);
        const a = q(-lenA / 2, -widA / 2), bb = q(-lenA / 2, widA / 2), c = q(lenA / 2, widA / 2), d = q(lenA / 2, -widA / 2);
        b.flatQuad(B.paint, [a[0], y, a[1]], [bb[0], y, bb[1]], [c[0], y, c[1]], [d[0], y, d[1]], color, 0);
      };
      // Threshold piano-key bars.
      const nBars = wRW >= 40 ? 12 : (wRW >= 28 ? 8 : 6);
      const margin = 2.4, usable = wRW - margin * 2;
      const pitch = usable / nBars, barW = pitch * 0.56;
      const barLen = L > 1500 ? 30 : 22, barStart = 6;
      for (let i = 0; i < nBars; i++) {
        const lat = -usable / 2 + (i + 0.5) * pitch;
        rect(barStart + barLen / 2, lat, barLen, barW, C.white);
      }
      // Aiming point blocks.
      const aimS = Math.min(420, Math.max(170, L * 0.11));
      if (L > 850) {
        const aimLat = wRW >= 40 ? 8.2 : 6.0;
        for (const sgn of [-1, 1]) rect(aimS + 20, aimLat * sgn, 42, wRW >= 40 ? 5.4 : 4.2, C.white);
      }
      // Touchdown-zone marks.
      if (L > 1150) {
        const tdz = L > 1800 ? [150, 300, 450, 600, 750, 900] : [150, 300, 450];
        for (const dist of tdz) {
          if (Math.abs(dist - aimS) < 34) continue;
          for (const sgn of [-1, 1]) rect(dist + 9, (wRW >= 40 ? 5.2 : 4.0) * sgn, 20, wRW >= 40 ? 2.2 : 1.7, C.white);
        }
      }
      // Runway designator number (atlas quad).
      if (e.label && (numLabels.includes(e.label) || numLabels.length < 16)) {
        if (!numLabels.includes(e.label)) numLabels.push(e.label);
        const sC = Math.min(L * 0.5 - 30, barStart + barLen + 26);
        const hwN = 13.5, hlN = 7.5;
        const cn = [P[0] + uu[0] * sC, P[1] + uu[1] * sC];
        const pt = (ds, dleft) => [cn[0] + uu[0] * ds + lv[0] * dleft, cn[1] + uu[1] * ds + lv[1] * dleft];
        // Text reads left-to-right from the pilot's seat: +lv is the pilot's left.
        numQuads.push({ label: e.label, y: ym + 0.03, bl: pt(-hlN, hwN), br: pt(-hlN, -hwN), tr: pt(hlN, -hwN), tl: pt(hlN, hwN) });
      }
      // Threshold/end light rows.
      const rowN = 9;
      for (let k = 0; k < rowN; k++) {
        const lat = (k / (rowN - 1) - 0.5) * (wRW - 2);
        const g = [P[0] + uu[0] * 7 + vv[0] * lat, P[1] + uu[1] * 7 + vv[1] * lat];
        b.addLight("green", g[0], 2.3, g[1]);
        const rd = [P[0] - uu[0] * 2 + vv[0] * lat, P[1] - uu[1] * 2 + vv[1] * lat];
        b.addLight("red", rd[0], 2.3, rd[1]);
      }
      // PAPI — four lights to the left of the touchdown zone.
      for (let k = 0; k < 4; k++) {
        const lat = hw + 16 + k * 7;
        const pp = [P[0] + uu[0] * 330 + lv[0] * lat, P[1] + uu[1] * 330 + lv[1] * lat];
        b.addLight(k < 2 ? "approach" : "papiRed", pp[0], 3.0, pp[1]);
      }
      // Approach lighting system.
      if (L > 1100) {
        const outX = -uu[0], outZ = -uu[1];
        for (let d = 30; d <= 420; d += 30) {
          const pp = [P[0] + outX * d, P[1] + outZ * d];
          b.addLight("approach", pp[0], 3.2, pp[1]);
        }
        const bars = [[300, 18], [360, 9], [420, 6]];
        for (const [d, half] of bars) {
          const cnt = Math.max(1, Math.round(half / 3));
          for (let k = -cnt; k <= cnt; k++) {
            if (k === 0) continue;
            const lat = (k / cnt) * half;
            const pp = [P[0] + outX * d + lv[0] * lat, P[1] + outZ * d + lv[1] * lat];
            b.addLight("approach", pp[0], 3.2, pp[1]);
          }
        }
        for (const sgn of [-1, 1]) {
          const pp = [P[0] + outX * 300 + lv[0] * 21 * sgn, P[1] + outZ * 300 + lv[1] * 21 * sgn];
          b.addLight("red", pp[0], 3.2, pp[1]);
        }
      }
    }
    // Runway edge lights.
    const edgeN = Math.max(4, Math.round(L / 58));
    for (let i = 0; i <= edgeN; i++) {
      const tt = i / edgeN;
      for (const sgn of [-1, 1]) {
        const pp = at(A, L * tt, (hw + 1.8) * sgn);
        b.addLight("runway", pp[0], 2.3, pp[1]);
      }
    }
  }

  /* ---- 7. hold-short bars (red) ------------------------------------------ */
  const holdSeen = [];
  const addHoldBar = (c0, c1, ym) => {
    const mid = [(c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2];
    if (holdSeen.some(p => Math.hypot(p[0] - mid[0], p[1] - mid[1]) < 14)) return false;
    holdSeen.push(mid);
    b.strip(B.paint, c0, c1, 1.4, ym, C.red);
    b.addLight("red", c0[0], 2.2, c0[1]);
    b.addLight("red", c1[0], 2.2, c1[1]);
    return true;
  };
  let explicitHold = 0;
  for (const h of n.holdLines) {
    if (explicitHold >= 140) break;
    const line = toLocalLine(h.coords);
    if (!line.length) continue;
    const ym = markY(Y.runway) + 0.02;
    if (line.length >= 2) {
      const A = line[0], Bp = line[line.length - 1];
      if (Math.hypot(Bp[0] - A[0], Bp[1] - A[1]) < 2) continue;
      if (addHoldBar(A, Bp, ym)) explicitHold++;
    } else {
      // Single-node holding position: lay a 16 m bar across the nearest taxiway.
      const near = nearestOnLines(line[0][0], line[0][1], taxiLines, 18);
      if (near) {
        const px = -near.dz, pz = near.dx, hwH = 8.5;
        if (addHoldBar([near.x - px * hwH, near.z - pz * hwH], [near.x + px * hwH, near.z + pz * hwH], ym)) explicitHold++;
      }
    }
  }
  if (!explicitHold && runways.length && taxiLines.length) {
    // Auto hold-short bars: where a taxiway first nears a runway edge.
    let auto = 0;
    for (const r of runways) {
      if (!r.paved) continue;
      const hwR = r.width / 2;
      const ends = r.pts[r.pts.length - 1];
      const segA = r.pts[0], segB = ends;
      for (const line of taxiLines) {
        if (auto >= 36) break;
        // Sample the taxiway every 4 m and look for the edge transition.
        let prevD = null;
        for (let i = 0; i < line.length - 1 && auto < 36; i++) {
          const p = line[i], q = line[i + 1];
          const dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz);
          if (l < 1) continue;
          const n = Math.max(1, Math.ceil(l / 4));
          for (let k = 0; k < n; k++) {
            const t = k / n;
            const x = p[0] + dx * t, z = p[1] + dz * t;
            const d = distPointSeg(x, z, segA, segB).d;
            const limit = hwR + 13;
            if (prevD != null && prevD > limit && d <= limit) {
              // bar just before the runway, perpendicular to the taxiway
              const tx = dx / l, tz = dz / l, px = -tz, pz = tx;
              const bx = p[0] + dx * t - tx * 2, bz = p[1] + dz * t - tz * 2;
              const hwH = 9.5;
              if (addHoldBar([bx - px * hwH, bz - pz * hwH], [bx + px * hwH, bz + pz * hwH], markY(Y.runway) + 0.02)) auto++;
              break;
            }
            prevD = d;
          }
        }
      }
    }
  }

  /* ---- 8. gates: stands, outlines, lead-in lines, bridges, tugs ---- */
  const gatesLocal = [];
  const gatePosSeen = [];
  for (const g of n.gates) {
    if (!isFinite(g.lon) || !isFinite(g.lat)) continue;
    const [gx, gz] = toLocal(g.lon, g.lat);
    if (gatePosSeen.some(p => Math.hypot(p[0] - gx, p[1] - gz) < 7)) continue;
    gatePosSeen.push([gx, gz]);
    gatesLocal.push({
      kind: g.kind, ref: g.ref, terminal: g.terminal, x: gx, z: gz,
      heading: g.heading, sizeClass: g.sizeClass, aircraft: g.aircraft, bridge: g.bridge,
    });
  }

  // Lead-in guide lines captured directly from OSM parking-position ways.
  let leadCount = 0;
  for (const li of n.leadIns) {
    if (leadCount >= 280) break;
    const line = toLocalLine(li.coords);
    if (line.length < 2) continue;
    const mid = line[Math.floor(line.length / 2)];
    let nearApron = false;
    for (const ap of aprons) {
      if (ap.bb == null) ap.bb = ringBBox(ap.pts);
      if (mid[0] < ap.bb.minX - 25 || mid[0] > ap.bb.maxX + 25 || mid[1] < ap.bb.minZ - 25 || mid[1] > ap.bb.maxZ + 25) continue;
      if (pointInRing(mid[0], mid[1], ap.pts) || distToRing(mid[0], mid[1], ap.pts) < 20) { nearApron = true; break; }
    }
    if (!nearApron) {
      for (const tr of termRings) {
        if (mid[0] < tr.minX - 45 || mid[0] > tr.maxX + 45 || mid[1] < tr.minZ - 45 || mid[1] > tr.maxZ + 45) continue;
        if (pointInRing(mid[0], mid[1], tr.pts) || distToRing(mid[0], mid[1], tr.pts) < 40) { nearApron = true; break; }
      }
    }
    if (!nearApron) continue;
    b.ribbon(B.paint, line, 0.45, markY(Y.apron), C.yellowWorn);
    const e = line[line.length - 1];
    if (line.length >= 2) {
      const before = line[line.length - 2];
      let dx = e[0] - before[0], dz = e[1] - before[1];
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      b.strip(B.paint, [e[0] - dz * 1.8, e[1] + dx * 1.8], [e[0] + dz * 1.8, e[1] - dx * 1.8], 0.4, markY(Y.apron) + 0.004, C.yellowWorn);
    }
    leadCount++;
  }

  const apronInfo = (x, z) => {
    let best = { inside: false, dist: Infinity };
    for (const ap of aprons) {
      if (ap.bb == null) ap.bb = ringBBox(ap.pts);
      if (x < ap.bb.minX - 60 || x > ap.bb.maxX + 60 || z < ap.bb.minZ - 60 || z > ap.bb.maxZ + 60) continue;
      if (pointInRing(x, z, ap.pts)) return { inside: true, dist: 0 };
      const d = distToRing(x, z, ap.pts);
      if (d < best.dist) best.dist = d;
    }
    return best;
  };

  /* Piers vs stands: OSM maps `gate` nodes on the terminal facade and
     `parking_position` nodes out on the apron (the nose stop point). Rich
     schemas may give only gate points, already out on the stand. Handle both. */
  const AIRCRAFT = AIRCRAFT_CLASSES;
  const hasAprons = aprons.length > 0;
  const doors = gatesLocal.filter(g => g.kind === "gate");
  const parks = gatesLocal.filter(g => g.kind === "parking_position");
  for (const d of doors) d.nearTerm = nearestOnRings(d.x, d.z, termRings, 260) || null;
  const parkedClaimed = new Set();
  const wallDoors = [], apronGates = [];
  for (const d of doors) {
    const onWall = !!(d.nearTerm && d.nearTerm.d < 12);
    d.onWall = onWall;
    if (onWall) {
      const nx = d.nearTerm.nx, nz = d.nearTerm.nz;
      d.outN = [nx, nz];
      // Without an explicit heading, point the nose straight into the facade.
      // A door-to-stand vector can be skewed along a long concourse and turned
      // every stand outline into a random diamond.
      if (d.heading == null) d.heading = ((Math.atan2(-nx, -nz) / RAD) % 360 + 360) % 360;
      let best = null, bestScore = Infinity;
      for (let i = 0; i < parks.length; i++) {
        if (parkedClaimed.has(i)) continue;
        const p = parks[i];
        const vx = p.x - d.x, vz = p.z - d.z;
        const along = vx * nx + vz * nz;
        const lateral = Math.abs(vx * nz - vz * nx);
        if (along < 5 || along > 190 || lateral > 20) continue;
        if (lateral > 6 + along * 0.45) continue;
        let score = Math.hypot(vx, vz) + lateral * 1.6;
        if (p.ref && d.ref && p.ref.toUpperCase() === d.ref.toUpperCase()) score -= 14;
        if (score < bestScore) { bestScore = score; best = i; }
      }
      d.park = best != null ? parks[best] : null;
      if (best != null) parkedClaimed.add(best);
      wallDoors.push(d);
    } else {
      apronGates.push(d);
    }
  }

  // Stand list: every parking position, every apron gate, and (for data sets
  // with no parking positions at all) an implied stand outside each wall door.
  const standList = [];
  for (const p of parks) {
    const paired = wallDoors.find(d => d.park === p) || null;
    standList.push({
      x: p.x, z: p.z, ref: p.ref,
      heading: p.heading != null ? p.heading : (paired && paired.heading != null ? paired.heading : null),
      sizeClass: p.sizeClass, door: paired, noseStop: true,
    });
  }
  for (const g of apronGates) {
    standList.push({
      x: g.x, z: g.z, ref: g.ref, heading: g.heading, sizeClass: g.sizeClass,
      door: g, noseStop: false,
    });
  }
  if (parks.length < 6) {
    for (const d of wallDoors) {
      if (d.park) continue;
      d.impliedStand = { x: d.x + d.outN[0] * 38, z: d.z + d.outN[1] * 38 };
      standList.push({ x: d.impliedStand.x, z: d.impliedStand.z, ref: d.ref, heading: d.heading, sizeClass: d.sizeClass, door: d, noseStop: true });
    }
  }
  for (const d of wallDoors) {
    if (d.park) d.stand = { x: d.park.x, z: d.park.z };
    else if (d.impliedStand) d.stand = d.impliedStand;
    else d.stand = { x: d.x + d.outN[0] * 32, z: d.z + d.outN[1] * 32 };
  }
  for (const d of apronGates) d.stand = { x: d.x, z: d.z };

  /* ---- 7c. apron fill around terminals ----------------------------------
     OSM often maps the terminal footprint but not the paving around it, so
     gates and bridges end up on grass. Wrap each terminal, its nearby stands
     and each hangar in a concrete skirt that sits just below real aprons. */
  const addApronSkirt = (ring, padOut, nearStands) => {
    if (!ring || ring.length < 3) return;
    const c = polyCentroid(ring) || [0, 0];
    const bb = ringBBox(ring);
    const pts = [];
    for (const p of ring) {
      const dx = p[0] - c[0], dz = p[1] - c[1], l = Math.hypot(dx, dz) || 1;
      const m = Math.min(padOut, l * 0.6);
      pts.push([p[0] + (dx / l) * m, p[1] + (dz / l) * m]);
    }
    if (nearStands) {
      for (const s of standList) {
        if (s.x < bb.minX - 150 || s.x > bb.maxX + 150 || s.z < bb.minZ - 150 || s.z > bb.maxZ + 150) continue;
        const cls = AIRCRAFT[s.sizeClass || "narrow"] || AIRCRAFT.narrow;
        const r = Math.hypot(cls.span / 2 + 15, cls.len / 2 + 15) * 0.82;
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          pts.push([s.x + Math.cos(a) * r, s.z + Math.sin(a) * r]);
        }
      }
    }
    const hull = convexHull(pts);
    if (hull.length < 3) return;
    b.fillPolygon(B.skirt, hull, Y.apron - 0.14, tint(T.apron, 0.93 + rng() * 0.05), 24);
  };
  for (const t of terms) addApronSkirt(t.pts, 16 + Math.min(12, t.area / 9000), true);
  for (const hg of hangars) addApronSkirt(hg.pts, 10 + Math.min(8, hg.area / 4000), false);

  /* ---- 8a. stand outlines, lead-in lines, nose stop bars, pushback tugs -- */
  const standDone = [];
  const standCount = { n: 0 };
  const tugs = [];
  const drawStand = (s) => {
    if (standCount.n >= 280) return;
    const ax = s.x, az = s.z;
    let hdg = s.heading;
    if (hdg == null) {
      let tx = null, tz = null;
      if (s.noseStop && s.door) { tx = s.door.x; tz = s.door.z; }
      if (tx == null && s.noseStop && s.door && s.door.outN && !s.door.onWall) {
        tx = ax - s.door.outN[0] * 20; tz = az - s.door.outN[1] * 20;
      }
      if (tx == null && (terms.length || hangars.length)) {
        const nt = nearestOnRings(ax, az, termRings, 300);
        if (nt && nt.d > 2) { tx = nt.x; tz = nt.z; }
      }
      if (tx == null) {
        const nearT = nearestOnLines(ax, az, taxiLines, 340);
        if (nearT && nearT.d > 2) { tx = ax + (ax - nearT.x); tz = az + (az - nearT.z); }
      }
      hdg = tx != null ? Math.atan2(tx - ax, tz - az) / RAD : 0;
    }
    const hdgNorm = ((hdg % 360) + 360) % 360;
    s.headingDeg = hdgNorm;
    const rel = apronInfo(ax, az);
    const nearTerm = termRings.length > 0 && !!nearestOnRings(ax, az, termRings, 150);
    if (hasAprons && !(rel.inside || rel.dist < 55 || nearTerm)) return;
    if (standDone.some(p => Math.hypot(p[0] - ax, p[1] - az) < 16)) return;
    standDone.push([ax, az]);
    standCount.n++;
    const cls = AIRCRAFT[s.sizeClass || "narrow"] || AIRCRAFT.narrow;
    const hr = hdgNorm * RAD;
    const fx = Math.sin(hr), fz = Math.cos(hr);   // nose direction (toward terminal)
    const rx = Math.cos(hr), rz = -Math.sin(hr);  // right of the nose
    // Nose stop point = stand anchor; the airframe sits behind it (away from
    // the terminal) when the data gives a parking_position / nose stop.
    const noseX = s.noseStop ? ax : ax + fx * (cls.len / 2 - 6);
    const noseZ = s.noseStop ? az : az + fz * (cls.len / 2 - 6);
    const cx = noseX - fx * (cls.len / 2), cz = noseZ - fz * (cls.len / 2);
    const P = (f, r) => [cx + fx * f + rx * r, cz + fz * f + rz * r];
    const y = markY(Y.apron) + 0.004;
    const L2 = cls.len / 2 + 0.9, W2 = cls.span / 2 + 1.1;
    if (!rel.inside) {
      // No source apron under this stand: lay a concrete pad (the terminal
      // skirt is lower still) so the aircraft never parks on grass.
      const pad = [P(-L2 - 14, W2 + 9), P(L2 + 10, W2 + 9), P(L2 + 10, -W2 - 9), P(-L2 - 14, -W2 - 9)];
      b.fillPolygon(B.concrete, pad, Y.pad, tint(T.apron, 0.94 + rng() * 0.06), 24);
    }
    const c1 = P(L2, W2), c2 = P(L2, -W2), c3 = P(-L2, -W2), c4 = P(-L2, W2);
    // Thin lines keep a dense concourse readable; only the stop bar is bold.
    b.strip(B.paint, c1, c2, 0.4, y, C.yellowWorn);
    b.strip(B.paint, c2, c3, 0.4, y, C.yellowWorn);
    b.strip(B.paint, c3, c4, 0.4, y, C.yellowWorn);
    b.strip(B.paint, c4, c1, 0.4, y, C.yellowWorn);
    // Lead-in line from behind the tail up to the nose stop bar.
    b.strip(B.paint, P(-(cls.len / 2 + 24), 0), P(-(cls.len / 2 - 1), 0), 0.5, y, C.yellow);
    // Stop bar across the nose stop point, plus a short forward tick.
    b.strip(B.paint, [noseX - rx * 2.6, noseZ - rz * 2.6], [noseX + rx * 2.6, noseZ + rz * 2.6], 0.9, y + 0.004, C.yellow);
    b.strip(B.paint, [noseX, noseZ], [noseX + fx * 3.4, noseZ + fz * 3.4], 0.5, y + 0.004, C.yellow);
    // Pushback tug parked off the nose, right of the stop bar.
    if (tugs.length < 120) {
      const tp = [noseX + rx * (cls.span / 2 + 3.4) - fx * 2.0, noseZ + rz * (cls.span / 2 + 3.4) - fz * 2.0];
      if (rel.inside || nearTerm || apronInfo(tp[0], tp[1]).dist < 20) {
        tugs.push({ x: tp[0], z: tp[1], yaw: hr + Math.PI, baseY: Y.apron });
      }
    }
  };
  for (const s of standList) drawStand(s);

  /* ---- 8b. jet bridges: rotunda at the facade, glazed tube, cab ---------- */
  const bridgeList = [];
  for (const d of wallDoors) {
    if (d.bridge === false || !d.nearTerm) continue;
    const t = d.stand;
    // Start at the terminal wall, not at the gate node, so the rotunda never
    // floats away from the facade when OSM puts the node a few metres out.
    const nx = d.nearTerm.nx, nz = d.nearTerm.nz;
    const sx0 = d.nearTerm.x + nx * 1.2, sz0 = d.nearTerm.z + nz * 1.2;
    const vx = t.x - sx0, vz = t.z - sz0;
    const dist = Math.hypot(vx, vz);
    if (dist < 11 || dist > 96) continue;
    const ux = vx / dist, uz = vz / dist;
    // A bridge that runs along the facade instead of out across the apron
    // reads as a stray dark beam. Skip it.
    if (ux * nx + uz * nz < 0.45) continue;
    // Cab sits at the forward aircraft door, just past the nose stop point.
    const len = clamp(dist + 3.0, 12, 95);
    bridgeList.push({ sx0, sz0, ux, uz, len });
  }
  for (const g of apronGates) {
    if (g.bridge === false || !g.nearTerm) continue;
    if (g.bridge !== true && g.kind !== "gate") continue;
    const near = g.nearTerm;
    const dx = g.x - near.x, dz = g.z - near.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 16 || dist > 140) continue;
    bridgeList.push({ sx0: near.x, sz0: near.z, ux: dx / dist, uz: dz / dist, len: dist - 15 });
  }
  let bridgeCount = 0;
  for (const br of bridgeList) {
    if (bridgeCount >= 200) break;
    const ux = br.ux, uz = br.uz, yaw = Math.atan2(ux, uz);
    const rx = uz, rz = -ux;
    const len = br.len;
    if (len < 9) continue;
    // Rotunda sits just outside the terminal wall at the gate door.
    const rotX = br.sx0 + ux * 2.6, rotZ = br.sz0 + uz * 2.6;
    const ex = rotX + ux * len, ez = rotZ + uz * len;
    const tubeW = 3.3;
    const floorY = 5.0, glass0 = 5.8, glass1 = 7.5, topY = 8.2;
    // Rotunda: base, glazed drum, cap.
    b.addCylinder(B.cladding, rotX, rotZ, 3.1, 3.1, 0.2, 4.0, 10, T.cladding, { tileU: 6, tileV: 6, top: false });
    b.addCylinder(B.glass, rotX, rotZ, 3.16, 3.16, 4.0, 7.5, 10, T.white, { tileU: 6, tileV: 4, top: false });
    b.addCylinder(B.metal, rotX, rotZ, 3.35, 3.2, 7.5, 8.5, 10, C.metalMid, { cap: C.metalLight });
    // Walkway: side walls in three bands + roof + underside.
    const s0 = 3.3, s1 = Math.max(s0 + 0.5, len - 2.3), midS = (s0 + s1) / 2, tubeLen = Math.max(0.1, s1 - s0);
    const cx = rotX + ux * midS, cz = rotZ + uz * midS;
    const at = (side, y, s) => [cx + rx * (tubeW / 2) * side + ux * (s - midS), y, cz + rz * (tubeW / 2) * side + uz * (s - midS)];
    for (const side of [-1, 1]) {
      const nx = rx * side, nz = rz * side;
      b.quadN(B.cladding, [at(side, floorY, s0), at(side, floorY, s1), at(side, glass0, s1), at(side, glass0, s0)],
        T.cladding, [[0, 0], [tubeLen / 6, 0], [tubeLen / 6, 0.8 / 6], [0, 0.8 / 6]], nx, 0, nz);
      // Glass UVs start part-way up the map so the glazing shows the lit
      // panes with warm windows, not the dark base of the gradient.
      const gv = 0.45, gh = (glass1 - glass0) / 4;
      b.quadN(B.glass, [at(side, glass0, s0), at(side, glass0, s1), at(side, glass1, s1), at(side, glass1, s0)],
        T.white, [[0, gv], [tubeLen / 7.2, gv], [tubeLen / 7.2, gv + gh], [0, gv + gh]], nx, 0, nz);
      b.quadN(B.cladding, [at(side, glass1, s0), at(side, glass1, s1), at(side, topY, s1), at(side, topY, s0)],
        T.cladding, [[0, 0], [tubeLen / 6, 0], [tubeLen / 6, 0.7 / 6], [0, 0.7 / 6]], nx, 0, nz);
    }
    b.quadN(B.roofs,
      [at(-1, topY, s0), at(-1, topY, s1), at(1, topY, s1), at(1, topY, s0)],
      T.roof, [[0, 0], [tubeLen / 4, 0], [tubeLen / 4, tubeW / 4], [0, tubeW / 4]], 0, 1, 0);
    b.quadN(B.metal,
      [at(-1, floorY, s0), at(-1, floorY, s1), at(1, floorY, s1), at(1, floorY, s0)],
      C.bridgeFloor, null, 0, -1, 0);
    // Cab at the aircraft end: walls with a glazed middle band.
    const cabL = 4.6, cabW = 4.4, cabLow = 4.5, cabTop = 8.4;
    const ecx = ex, ecz = ez;
    const cP = (lx, lz, y) => [ecx + lx * Math.cos(yaw) + lz * Math.sin(yaw), y, ecz - lx * Math.sin(yaw) + lz * Math.cos(yaw)];
    const bx = cabW / 2, bz = cabL / 2;
    const cabSides = [
      [cP(-bx, -bz, 0), cP(bx, -bz, 0), -Math.sin(yaw), -Math.cos(yaw), cabW],
      [cP(bx, bz, 0), cP(-bx, bz, 0), Math.sin(yaw), Math.cos(yaw), cabW],
      [cP(bx, -bz, 0), cP(bx, bz, 0), Math.cos(yaw), -Math.sin(yaw), cabL],
      [cP(-bx, bz, 0), cP(-bx, -bz, 0), -Math.cos(yaw), Math.sin(yaw), cabL],
    ];
    for (const [a, c, nx, nz, w] of cabSides) {
      const wallQ = (y0, y1, bucket, colr, v0, v1) => b.quadN(bucket,
        [[a[0], y0, a[2]], [c[0], y0, c[2]], [c[0], y1, c[2]], [a[0], y1, a[2]]],
        colr, [[0, v0], [w / 6, v0], [w / 6, v1], [0, v1]], nx, 0, nz);
      wallQ(cabLow, 5.5, B.cladding, T.cladding, 0, 1 / 6);
      wallQ(5.5, 7.4, B.glass, T.white, 0.42, 0.42 + 1.9 / 4);
      wallQ(7.4, cabTop, B.cladding, T.cladding, 0, 1 / 6);
    }
    const roofPts = [cP(-bx, -bz, cabTop), cP(bx, -bz, cabTop), cP(bx, bz, cabTop), cP(-bx, bz, cabTop)];
    b.quadN(B.metal, roofPts, C.metalMid, null, 0, 1, 0);
    const floorPts = [cP(-bx, -bz, 4.5), cP(-bx, bz, 4.5), cP(bx, bz, 4.5), cP(bx, -bz, 4.5)];
    b.quadN(B.metal, floorPts, C.metalDark, null, 0, -1, 0);
    // Support column with wheels at its foot; long tubes get a second leg.
    const legAt = (frac) => {
      const colS = s0 + (s1 - s0) * frac;
      const colX = rotX + ux * colS, colZ = rotZ + uz * colS;
      b.addBox(B.metal, colX, 0.2, colZ, 0.85, floorY - 0.2, 0.85, 0, C.pole, { top: C.metalDark });
      b.addBox(B.metal, colX - rx * 0.75, 0.25, colZ - rz * 0.75, 0.55, 0.95, 1.5, yaw, C.metalDark, { top: C.metalDark });
      b.addBox(B.metal, colX + rx * 0.75, 0.25, colZ + rz * 0.75, 0.55, 0.95, 1.5, yaw, C.metalDark, { top: C.metalDark });
    };
    legAt(0.64);
    if (len > 36) legAt(0.34);
    bridgeCount++;
  }

  /* ---- 9. terminals & hangars -------------------------------------------- */
  const hvac = [], skylights = [];
  const roofSampled = [];
  const pickRoofSpot = (ring, avoid, minD) => {
    for (let k = 0; k < 30; k++) {
      const p = sampleInRing(ring, rng, 2.2, roofSampled, 3.5);
      if (!p) continue;
      if (avoid && avoid.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < (minD || 4.5))) continue;
      roofSampled.push(p);
      return p;
    }
    return null;
  };

  for (const t of terms) {
    const pts = t.pts, roofY = t.height, topY = roofY + 0.9;
    const ccw = ringArea(pts) > 0 ? 1 : -1;
    const inner = b.offsetRing(pts, 0.55);
    const lowY = 0.2, glass0 = 4.1, glass1 = Math.max(glass0 + 3.0, Math.min(7.6, roofY - 2.2));
    const cl = tint(T.cladding, 0.9 + rng() * 0.1);
    const rf = tint(T.roof, 0.86 + rng() * 0.12);
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const l = Math.hypot(dx, dz);
      if (l < 0.2) continue;
      const nx = (dz / l) * ccw, nz = (-dx / l) * ccw;
      // Outer facade in three bands: cladding, glazing (mullions per metre), cladding.
      b.wall(B.cladding, p, q, lowY, glass0, nx, nz, cl, acc / 6, (acc + l) / 6, lowY / 6, glass0 / 6);
      b.wall(B.glass, p, q, glass0, glass1, nx, nz, T.white, acc / 7.2, (acc + l) / 7.2, 0.12, 0.12 + (glass1 - glass0) / 4);
      b.wall(B.cladding, p, q, glass1, topY, nx, nz, cl, acc / 6, (acc + l) / 6, glass1 / 6, topY / 6);
      // Parapet: inner face and top cap.
      if (inner) {
        const ip = inner[i], iq = inner[(i + 1) % pts.length];
        b.wall(B.metal, ip, iq, roofY, topY, -nx, -nz, C.concrete, 0, 0, 0, 0);
        b.quadN(B.metal,
          [[p[0], topY, p[1]], [q[0], topY, q[1]], [iq[0], topY, iq[1]], [ip[0], topY, ip[1]]],
          C.metalLight, null, 0, 1, 0);
      }
      acc += l;
    }
    b.fillPolygon(B.roofs, pts, roofY, rf, 4);

    // Rooftop kit: HVAC units and skylights, instanced.
    const nH = Math.min(14, Math.max(1, Math.round(t.area / 8500)));
    const placedH = [];
    for (let k = 0; k < nH && hvac.length < 150; k++) {
      const p = pickRoofSpot(pts, placedH, 5.2);
      if (!p) continue;
      placedH.push(p);
      const w = 2.2 + rng() * 2.4, d = 1.8 + rng() * 1.8, h = 1.2 + rng() * 1.1;
      hvac.push({
        x: p[0], y: roofY + h / 2, z: p[1], sx: w, sy: h, sz: d,
        yaw: (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.18,
        color: ["#b4bac2", "#9aa1aa", "#c3c8ce", "#8b929b"][Math.floor(rng() * 4)],
      });
      // Small exhaust fan box on top of some units.
      if (rng() < 0.5) hvac.push({
        x: p[0], y: roofY + h + 0.22, z: p[1], sx: w * 0.34, sy: 0.44, sz: d * 0.34,
        yaw: rng() * 1.5, color: "#6e747c",
      });
    }
    if (t.area > 7000) {
      const nS = Math.min(7, Math.max(1, Math.round(t.area / 26000)));
      for (let k = 0; k < nS && skylights.length < 80; k++) {
        const p = pickRoofSpot(pts, placedH, 5.5);
        if (!p) continue;
        placedH.push(p);
        const sl = 3.4 + rng() * 3.8, sw = 1.3 + rng() * 1.1;
        skylights.push({
          x: p[0], y: roofY + 0.26, z: p[1], sx: sl, sy: 0.34, sz: sw,
          yaw: (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.2,
        });
      }
    }
  }

  for (const hg of hangars) {
    const pts = hg.pts, roofY = hg.height, topY = roofY + 0.55;
    const ccw = ringArea(pts) > 0 ? 1 : -1;
    const inner = b.offsetRing(pts, 0.45);
    const lowY = 0.2;
    const cr = tint(T.corrugated, 0.86 + rng() * 0.12);
    const rf = tint(T.roof, 0.8 + rng() * 0.1);
    let acc = 0, longest = { i: 0, l: 0 };
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const l = Math.hypot(dx, dz);
      if (l < 0.2) continue;
      if (l > longest.l) longest = { i, l };
      const nx = (dz / l) * ccw, nz = (-dx / l) * ccw;
      b.wall(B.corrugated, p, q, lowY, topY, nx, nz, cr, acc / 4, (acc + l) / 4, lowY / 4, topY / 4);
      if (inner) {
        const ip = inner[i], iq = inner[(i + 1) % pts.length];
        b.wall(B.metal, ip, iq, roofY, topY, -nx, -nz, C.concrete, 0, 0, 0, 0);
        b.quadN(B.metal,
          [[p[0], topY, p[1]], [q[0], topY, q[1]], [iq[0], topY, iq[1]], [ip[0], topY, ip[1]]],
          C.metalLight, null, 0, 1, 0);
      }
      acc += l;
    }
    b.fillPolygon(B.roofs, pts, roofY, rf, 4);
    // Hangar door on the longest edge (usually the apron side).
    {
      const p = pts[longest.i], q = pts[(longest.i + 1) % pts.length];
      const l = longest.l;
      if (l > 8) {
        let dx = (q[0] - p[0]) / l, dz = (q[1] - p[1]) / l;
        const nx = (dz) * ccw, nz = (-dx) * ccw;
        const mid = [(p[0] + q[0]) / 2 + nx * 0.12, (p[1] + q[1]) / 2 + nz * 0.12];
        const dw = Math.min(l * 0.62, 46), dh = Math.min(topY - lowY - 0.7, 11);
        const a = [mid[0] - dx * dw / 2, lowY + 0.05, mid[1] - dz * dw / 2];
        const c = [mid[0] + dx * dw / 2, lowY + 0.05, mid[1] + dz * dw / 2];
        b.quadN(B.corrugated,
          [a, c, [c[0], lowY + 0.05 + dh, c[2]], [a[0], lowY + 0.05 + dh, a[2]]],
          C.doorDark, [[0, 0], [dw / 4, 0], [dw / 4, dh / 4], [0, dh / 4]], nx, 0, nz);
      }
    }
    if (hg.area > 1500 && hvac.length < 150) {
      const p = sampleInRing(pts, rng, 3.5, null, 0);
      if (p) {
        const w = 2.6 + rng() * 2, d = 2 + rng() * 1.6, h = 1.1 + rng();
        hvac.push({ x: p[0], y: roofY + h / 2, z: p[1], sx: w, sy: h, sz: d, yaw: rng() * 1.5, color: "#9aa1aa" });
      }
    }
  }

  /* ---- 10. control tower: given position or auto near the main apron ---- */
  const towerSpots = [];
  for (const tw of n.towers) {
    const p = toLocal(tw.lon, tw.lat);
    if (isFinite(p[0]) && isFinite(p[1])) {
      towerSpots.push({ x: p[0], z: p[1], height: tw.heightM != null && isFinite(tw.heightM) ? clamp(tw.heightM, 22, 95) : null, explicit: true });
    }
    if (towerSpots.length >= 2) break;
  }
  if (!towerSpots.length && (terms.length || aprons.length)) {
    const main = terms.slice().sort((a, c) => c.area - a.area)[0] || null;
    const candidates = [];
    if (main && main.centroid) {
      const mc = main.centroid;
      for (const rad of [58, 78, 98, 122, 150]) {
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * Math.PI * 2 + 0.35;
          candidates.push([mc[0] + Math.sin(a) * rad, mc[1] + Math.cos(a) * rad]);
        }
      }
    }
    for (const ap of aprons.slice().sort((a, c) => c.area - a.area)) if (ap.centroid) candidates.push([ap.centroid[0], ap.centroid[1]]);
    if (main && main.centroid) candidates.push([main.centroid[0] - 70, main.centroid[1] + 65]);
    let chosen = null;
    for (const [x, z] of candidates) {
      if (nearTerminalBlocked(x, z, termRings, 14)) continue;
      let bad = false;
      for (const r of runways) {
        if (r.pts.length < 2) continue;
        if (distPointSeg(x, z, r.pts[0], r.pts[r.pts.length - 1]).d < (r.width || 30) / 2 + 55) { bad = true; break; }
      }
      if (bad) continue;
      const nt = nearestOnLines(x, z, taxiLines, 24);
      if (nt) continue;
      const rel = apronInfo(x, z);
      if (!(rel.inside || rel.dist < 40 || nearestOnRings(x, z, termRings, 80))) continue;
      if (main && main.centroid && Math.hypot(x - main.centroid[0], z - main.centroid[1]) > 190) continue;
      chosen = [x, z];
      break;
    }
    if (!chosen) {
      if (main && main.centroid) chosen = [main.centroid[0] - 60, main.centroid[1] + 60];
      else if (aprons[0] && aprons[0].centroid) chosen = [aprons[0].centroid[0], aprons[0].centroid[1]];
    }
    if (chosen) towerSpots.push({ x: chosen[0], z: chosen[1], height: null, explicit: false });
  }
  for (const ts of towerSpots) {
    const H = ts.height != null ? ts.height : 50 + Math.round(rng() * 10) * 2;
    const tpl = getTowerTemplate(H);
    const sm = mats();
    for (const part of tpl.parts) {
      const mesh = new THREE.Mesh(part.geo, sm[part.mat]);
      mesh.position.set(ts.x, 0.12, ts.z);
      mesh.frustumCulled = true;
      mesh.matrixAutoUpdate = true;
      group.add(mesh);
    }
    b.addLight("red", ts.x, 0.12 + tpl.beaconY, ts.z);
    // A soft floodlight near the tower base.
    b.addPool(ts.x, ts.z, 26, Y.pool);
  }
  function nearTerminalBlocked(x, z, rings, margin) {
    for (const r of rings) {
      if (x < r.minX - margin || x > r.maxX + margin || z < r.minZ - margin || z > r.maxZ + margin) continue;
      if (pointInRing(x, z, r.pts) || distToRing(x, z, r.pts) < margin) return true;
    }
    return false;
  }

  /* ---- 11. apron clutter: ground vehicles and cargo boxes (instanced) ----- */
  const vehicles = [], cabs = [], cargo = [];
  const VEH_COLORS = ["#e6e8ea", "#d7dadd", "#f0c33c", "#6f8fb3", "#b33f36", "#3f6b4f"];
  const CARGO_COLORS = ["#dfe3e6", "#b9c0c6", "#8da2b5", "#d8c9a8"];
  const clutterSpots = [];
  const freeSpot = (ring, margin) => {
    for (let k = 0; k < 40; k++) {
      const p = sampleInRing(ring, rng, margin, clutterSpots, 8);
      if (!p) continue;
      if (nearTerminalBlocked(p[0], p[1], termRings, 5)) continue;
      clutterSpots.push(p);
      return p;
    }
    return null;
  };
  const placeVehicle = (x, z, yaw, kind) => {
    const dims = kind === "bus" ? [2.55, 2.95, 11] : kind === "truck" ? [2.45, 3.0, 8.2] : [2.05, 2.2, 5.4];
    const [w, h, l] = dims;
    const color = VEH_COLORS[Math.floor(rng() * VEH_COLORS.length)];
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    vehicles.push({ x, y: Y.apron + h * 0.64 * 0.5, z, yaw, sx: w, sy: h * 0.64, sz: l, color });
    cabs.push({ x: x + fx * (l * 0.35), y: Y.apron + h * 0.64 + h * 0.42 * 0.5, z: z + fz * (l * 0.35), yaw, sx: w * 0.86, sy: h * 0.42, sz: l * 0.27 });
  };
  for (const ap of aprons) {
    if (ap.area < 5000) continue;
    const nV = Math.min(7, Math.max(1, Math.round(ap.area / 26000)));
    for (let k = 0; k < nV && vehicles.length < 90; k++) {
      const p = freeSpot(ap.pts, 9);
      if (!p) continue;
      const yaw = [0, Math.PI / 2, Math.PI, -Math.PI / 2][Math.floor(rng() * 4)] + (rng() - 0.5) * 0.5;
      placeVehicle(p[0], p[1], yaw, rng() < 0.28 ? "bus" : (rng() < 0.5 ? "truck" : "van"));
    }
    if (ap.area > 18000) {
      const nC = Math.min(7, Math.max(1, Math.round(ap.area / 55000)));
      for (let k = 0; k < nC && cargo.length < 90; k++) {
        const p = freeSpot(ap.pts, 10);
        if (!p) continue;
        const s = 0.9 + rng() * 0.3;
        cargo.push({
          x: p[0], y: Y.apron + 1.3 * s, z: p[1],
          sx: (2.2 + rng() * 1.2) * s, sy: (2.2 + rng() * 0.8) * s, sz: (2.6 + rng() * 2.2) * s,
          yaw: [0, Math.PI / 2][Math.floor(rng() * 2)] + (rng() - 0.5) * 0.25,
          color: CARGO_COLORS[Math.floor(rng() * CARGO_COLORS.length)],
        });
      }
    }
  }
  // Pushback tugs collected at stands.
  const tugBodies = [], tugCabs = [];
  for (const tg of tugs) {
    if (tugBodies.length >= 90) break;
    const w = 1.95, h = 1.3, l = 3.5;
    const fx = Math.sin(tg.yaw), fz = Math.cos(tg.yaw);
    const col = ["#f0bd3c", "#e9e9e6", "#dd8f2f"][Math.floor(rng() * 3)];
    tugBodies.push({ x: tg.x, y: tg.baseY + h * 0.62 * 0.5, z: tg.z, yaw: tg.yaw, sx: w, sy: h * 0.62, sz: l, color: col });
    tugCabs.push({ x: tg.x + fx * 0.4, y: tg.baseY + h * 0.62 + h * 0.38 * 0.5, z: tg.z + fz * 0.4, yaw: tg.yaw, sx: w * 0.82, sy: h * 0.38, sz: l * 0.36 });
  }

  /* ---- 12. apron floodlight masts ---------------------------------------- */
  const poleSpots = [];
  const addPoleSpot = (x, z) => {
    if (poleSpots.length >= 14) return;
    for (const p of poleSpots) if (Math.hypot(p[0] - x, p[1] - z) < 80) return;
    // Masts belong on open apron: not inside a building, on a taxiway or runway.
    if (nearTerminalBlocked(x, z, termRings, 10)) return;
    if (nearestOnLines(x, z, taxiLines, 12)) return;
    for (const r of runways) {
      if (r.paved && distPointSeg(x, z, r.pts[0], r.pts[r.pts.length - 1]).d < (r.width || 30) / 2 + 12) return;
    }
    poleSpots.push([x, z]);
  };
  for (const ap of aprons) {
    if (ap.area < 14000 || !ap.centroid) continue;
    const c = ap.centroid;
    if (pointInRing(c[0], c[1], ap.pts)) addPoleSpot(c[0], c[1]);
    if (ap.area > 45000) {
      for (const off of [[78, 0], [-78, 0], [0, 66], [0, -66], [60, 52], [-60, -52], [60, -52], [-60, 52]]) {
        if (pointInRing(c[0] + off[0], c[1] + off[1], ap.pts)) addPoleSpot(c[0] + off[0], c[1] + off[1]);
      }
    }
  }
  for (const [x, z] of poleSpots) {
    b.addBox(B.metal, x, Y.apron - 0.05, z, 0.78, 23.5, 0.78, 0, C.pole, { top: C.metalDark });
    b.addBox(B.metal, x, Y.apron + 23.45, z, 2.6, 0.5, 0.7, 0, C.metalDark, { top: C.metalLight });
    b.addLight("lamp", x, 25.1, z);
    b.addPool(x, z, 62, Y.pool);
  }

  /* ---- 13. assemble merged meshes ---------------------------------------- */
  const sm = mats();
  const addMesh = (bucket, material, extra) => {
    if (!bucket.pos.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(bucket.pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(bucket.col, 3));
    if (bucket.uv && bucket.uv.length) geo.setAttribute("uv", new THREE.Float32BufferAttribute(bucket.uv, 2));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, material);
    m.frustumCulled = true;
    if (extra) Object.assign(m, extra);
    group.add(m);
    return m;
  };
  addMesh(B.terrain, sm.terrain, { renderOrder: -50 });
  addMesh(B.skirt, sm.concrete, { renderOrder: -40 });
  addMesh(B.concrete, sm.concrete, { renderOrder: -30 });
  addMesh(B.asphalt, sm.asphalt, { renderOrder: -20 });
  addMesh(B.paint, sm.paint, { renderOrder: -10 });
  addMesh(B.cladding, sm.cladding);
  addMesh(B.corrugated, sm.corrugated);
  addMesh(B.glass, sm.glass);
  addMesh(B.roofs, sm.roofs);
  addMesh(B.metal, sm.metal);
  addMesh(B.pools, sm.pools, { renderOrder: 4 });

  // Runway designator atlas mesh (per-airport owned texture + material).
  let atlas = null;
  if (numLabels.length && numQuads.length) {
    atlas = makeRunwayAtlas(numLabels);
    if (atlas) {
      const pos = [], col = [], uv = [], idx = [];
      let v = 0;
      for (const q of numQuads) {
        const uvq = atlas.map.get(q.label);
        if (!uvq) continue;
        const corners = [q.bl, q.br, q.tr, q.tl];
        const uvs = [[uvq.u0, uvq.vBot], [uvq.u1, uvq.vBot], [uvq.u1, uvq.vTop], [uvq.u0, uvq.vTop]];
        for (let k = 0; k < 4; k++) {
          pos.push(corners[k][0], q.y, corners[k][1]);
          col.push(C.white.r, C.white.g, C.white.b);
          uv.push(uvs[k][0], uvs[k][1]);
        }
        idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
        v += 4;
      }
      if (pos.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
        geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, atlas.mat);
        mesh.frustumCulled = false;
        group.add(mesh);
      } else {
        atlas.tex.dispose(); atlas.mat.dispose(); atlas = null;
      }
    }
  }

  // Instanced rooftop kit and ground clutter.
  const im = instancedMats();
  addInstancedBoxes(group, im.hvac, hvac);
  addInstancedBoxes(group, im.skylight, skylights);
  addInstancedBoxes(group, im.body, vehicles);
  addInstancedBoxes(group, im.cab, cabs);
  addInstancedBoxes(group, im.cargo, cargo);
  addInstancedBoxes(group, im.body, tugBodies);
  addInstancedBoxes(group, im.cab, tugCabs);

  /* ---- 14. light points -------------------------------------------------- */
  const pointMats = [];
  for (const [name, arr] of Object.entries(b.lights)) {
    const cfg = LIGHT_GROUPS[name];
    if (!cfg || !arr.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    geo.computeBoundingSphere();
    const m = new THREE.PointsMaterial({
      color: cfg.color, size: cfg.size, sizeAttenuation: false,
      map: getGlowTexture(), transparent: true, opacity: cfg.opacity,
      depthWrite: false, blending: THREE.AdditiveBlending, alphaTest: 0.01,
    });
    const points = new THREE.Points(geo, m);
    points.frustumCulled = false;
    points.renderOrder = 5;
    group.add(points);
    pointMats.push({ mat: m, base: cfg.size });
  }

  return {
    group,
    pointMats,
    stats: {
      runways: runways.length, taxiways: taxis.length, aprons: aprons.length,
      terminals: terms.length, hangars: hangars.length, gates: gatesLocal.length,
      stands: standCount.n, bridges: bridgeCount, holds: holdSeen.length,
      towers: towerSpots.length, hvac: hvac.length, skylights: skylights.length,
      vehicles: vehicles.length, cargo: cargo.length, tugs: tugBodies.length,
      labels: numQuads.length,
      tower: towerSpots[0] ? [Math.round(towerSpots[0].x), Math.round(towerSpots[0].z)] : null,
    },
    dispose() {
      group.traverse(o => {
        if (o.geometry && !o.geometry.userData.sharedGeometry) o.geometry.dispose();
        if (!o.material) return;
        if (o.material.userData && o.material.userData.owned) {
          if (o.material.map) o.material.map.dispose();
          o.material.dispose();
        } else if (o.isPoints) {
          o.material.dispose();
        }
      });
    },
  };
}
