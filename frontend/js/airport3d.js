/* Skyward 3D airports — turns the OSM ground layout of a field (runways,
   taxiways, aprons, terminals, gates) into real WebGL geometry:
   pavement slabs, painted markings, extruded terminals, jet bridges,
   apron floodlights and thousands of individual runway/taxi lights.
   Local axes are metres: x east, y up, z north. The scene lays each airport
   into Mercator space so it lines up with the map tiles and live traffic. */

import * as THREE from "three";

const RAD = Math.PI / 180;
const EARTH_R = 6378137;

/* ---- shared textures and materials ------------------------------------- */
let glowTex = null;
export function getGlowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.22, "rgba(255,255,255,.92)");
  grad.addColorStop(0.5, "rgba(255,255,255,.34)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

let poolTex = null;
function getPoolTexture() {
  if (poolTex) return poolTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,.95)");
  grad.addColorStop(0.28, "rgba(255,255,255,.55)");
  grad.addColorStop(0.62, "rgba(255,255,255,.17)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  poolTex = new THREE.CanvasTexture(c);
  poolTex.colorSpace = THREE.SRGBColorSpace;
  return poolTex;
}

const LIGHT_GROUPS = {
  runway:     { color: 0xfff0cf, size: 5.4, opacity: 0.95 },
  approach:   { color: 0xffedc4, size: 6.2, opacity: 0.95 },
  green:      { color: 0x55ff9c, size: 5.0, opacity: 0.95 },
  red:        { color: 0xff5648, size: 5.0, opacity: 0.95 },
  papiRed:    { color: 0xff3b30, size: 4.4, opacity: 0.95 },
  taxiBlue:   { color: 0x4a8cff, size: 3.3, opacity: 0.95 },
  taxiGreen:  { color: 0x3cf28a, size: 2.9, opacity: 0.9 },
  lamp:       { color: 0xffe3b0, size: 7.2, opacity: 0.95 },
};

/* sRGB palette, converted once to linear vertex colours. */
const C = {
  apron:      new THREE.Color("#3d424a"),
  runway:     new THREE.Color("#30353b"),
  shoulder:   new THREE.Color("#13161a"),
  taxiway:    new THREE.Color("#262b31"),
  taxilane:   new THREE.Color("#20242a"),
  grassStrip: new THREE.Color("#152119"),
  yellow:     new THREE.Color("#f0bc3e"),
  white:      new THREE.Color("#e4e8ee"),
  wallLow:    new THREE.Color("#30353c"),
  wallGlass:  new THREE.Color("#8ea0b2"),
  wallHigh:   new THREE.Color("#555b65"),
  roof:       new THREE.Color("#878d96"),
  roofDark:   new THREE.Color("#666c75"),
  bridge:     new THREE.Color("#676d77"),
  bridgeTop:  new THREE.Color("#8c929c"),
  bridgeCab:  new THREE.Color("#565c66"),
  pole:       new THREE.Color("#484d55"),
  pool:       new THREE.Color("#ffaf45"),
};

let shared = null;
function mats() {
  if (shared) return shared;
  shared = {
    pave: new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    }),
    mark: new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -6,
    }),
    bld: new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -3,
    }),
    pools: new THREE.MeshBasicMaterial({
      map: getPoolTexture(), vertexColors: true, transparent: true, opacity: 0.72,
      depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -8,
    }),
  };
  return shared;
}

/* ---- small geometry helpers -------------------------------------------- */
const shadeCache = new Map();
function shade(color, k) {
  const key = color.getHexString() + "|" + k.toFixed(2);
  let c = shadeCache.get(key);
  if (!c) {
    c = new THREE.Color(color.r * k, color.g * k, color.b * k);
    shadeCache.set(key, c);
  }
  return c;
}

function cleanRing(pts) {
  const out = [];
  for (const p of pts) {
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.01 && Math.abs(last[1] - p[1]) < 0.01) continue;
    out.push(p);
  }
  if (out.length > 2) {
    const a = out[0], z = out[out.length - 1];
    if (Math.abs(a[0] - z[0]) < 0.01 && Math.abs(a[1] - z[1]) < 0.01) out.pop();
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

function lightDirFromNormal(nx, nz) {
  // Dusk key light from the south-west, a little cool fill from the east.
  const lx = -0.62, lz = -0.78;
  return 0.72 + 0.26 * Math.max(0, nx * lx + nz * lz);
}

/* ---- builder ------------------------------------------------------------ */
function createBuilder() {
  const pave = { pos: [], col: [] };
  const mark = { pos: [], col: [] };
  const bld = { pos: [], col: [] };
  const pools = { pos: [], col: [], uv: [] };
  const lights = {};
  const lightSeen = new Set();

  function tri(bucket, a, b, c, color) {
    bucket.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    bucket.col.push(
      color.r, color.g, color.b,
      color.r, color.g, color.b,
      color.r, color.g, color.b,
    );
  }

  function quad(bucket, a, b, c, d, color) {
    tri(bucket, a, b, c, color);
    tri(bucket, a, c, d, color);
  }

  function quadDot(bucket, a, b, c, d, ca, cb, cc, cd) {
    bucket.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    bucket.col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
    bucket.pos.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    bucket.col.push(ca.r, ca.g, ca.b, cc.r, cc.g, cc.b, cd.r, cd.g, cd.b);
  }

  function fillPolygon(bucket, ring, y, color) {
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
      tri(bucket, [a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], color);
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
      let nx = 0, nz = 0;
      let dPrev = null, dNext = null;
      if (i > 0) { dPrev = dirAt(pts[i - 1], pts[i]); nx += dPrev.nx; nz += dPrev.nz; }
      if (i < n - 1) { dNext = dirAt(pts[i], pts[i + 1]); nx += dNext.nx; nz += dNext.nz; }
      const l = Math.hypot(nx, nz);
      if (l < 1e-4) { nx = 0; nz = 1; } else { nx /= l; nz /= l; }
      let miter = 1;
      if (dPrev && dNext) {
        const dot = Math.max(0.35, nx * dPrev.nx + nz * dPrev.nz);
        miter = Math.min(2.1, 1 / dot);
      }
      left.push([pts[i][0] + nx * hw * miter, pts[i][1] + nz * hw * miter]);
      right.push([pts[i][0] - nx * hw * miter, pts[i][1] - nz * hw * miter]);
    }
    return { left, right };
  }

  function ribbon(bucket, pts, width, y, color) {
    const clean = [];
    for (const p of pts) {
      const last = clean[clean.length - 1];
      if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.05) continue;
      clean.push(p);
    }
    if (clean.length < 2) return;
    const { left, right } = offsetEdges(clean, width / 2);
    for (let i = 0; i < clean.length - 1; i++) {
      quad(bucket,
        [left[i][0], y, left[i][1]], [right[i][0], y, right[i][1]],
        [right[i + 1][0], y, right[i + 1][1]], [left[i + 1][0], y, left[i + 1][1]],
        color);
    }
  }

  function strip(bucket, a, b, width, y, color) {
    ribbon(bucket, [a, b], width, y, color);
  }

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
            quad(bucket,
              [ax + nx, y, az + nz], [ax - nx, y, az - nz],
              [bx - nx, y, bz - nz], [bx + nx, y, bz + nz], color);
          }
          s += Math.max(run, 0.02);
        } else {
          s += period - phase;
        }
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

  function addBox(cx, yBase, cz, sx, sy, sz, yaw, topColor, sideColor, bottom) {
    // Oriented box: local +Z is forward when yaw = 0 (yaw is rotation about Y).
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const bx = sx / 2, bz = sz / 2, y0 = yBase, y1 = yBase + sy;
    const pt = (lx, y, lz) => [cx + lx * c + lz * s, y, cz - lx * s + lz * c];
    const p000 = pt(-bx, y0, -bz), p100 = pt(bx, y0, -bz), p110 = pt(bx, y0, bz), p010 = pt(-bx, y0, bz);
    const p001 = pt(-bx, y1, -bz), p101 = pt(bx, y1, -bz), p111 = pt(bx, y1, bz), p011 = pt(-bx, y1, bz);
    quad(bld, p001, p101, p111, p011, topColor);
    const sideA = shade(sideColor, 0.86), sideB = shade(sideColor, 0.72);
    quad(bld, p000, p100, p101, p001, sideA);   // south face
    quad(bld, p110, p010, p011, p111, sideB);   // north face
    quad(bld, p100, p110, p111, p101, sideB);   // east face
    quad(bld, p010, p000, p001, p011, sideA);   // west face
    if (bottom) quad(bld, p000, p010, p110, p100, shade(sideColor, 0.5));
  }

  function addPrism(cx, cz, radius, y0, y1, color, sides) {
    const n = sides || 8;
    const top = shade(color, 1.08), low = shade(color, 0.84);
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * radius, z0 = cz + Math.sin(a0) * radius;
      const x1 = cx + Math.cos(a1) * radius, z1 = cz + Math.sin(a1) * radius;
      quad(bld, [x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0], i % 2 ? low : color);
      tri(bld, [cx, y1, cz], [x0, y1, z0], [x1, y1, z1], top);
    }
  }

  function addLight(group, x, y, z, dedupe) {
    if (!LIGHT_GROUPS[group]) return;
    if (dedupe) {
      const key = group + ":" + Math.round(x / 2) + ":" + Math.round(z / 2);
      if (lightSeen.has(key)) return;
      lightSeen.add(key);
    }
    (lights[group] || (lights[group] = [])).push(x, y, z);
  }

  function addPool(cx, cz, radius, y) {
    const n = 18;
    const cUV = [0.5, 0.5];
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * radius, z0 = cz + Math.sin(a0) * radius;
      const x1 = cx + Math.cos(a1) * radius, z1 = cz + Math.sin(a1) * radius;
      pools.pos.push(cx, y, cz, x0, y, z0, x1, y, z1);
      pools.uv.push(cUV[0], cUV[1], (0.5 + Math.cos(a0) * 0.48), (0.5 + Math.sin(a0) * 0.48),
        (0.5 + Math.cos(a1) * 0.48), (0.5 + Math.sin(a1) * 0.48));
      for (let k = 0; k < 3; k++) pools.col.push(C.pool.r, C.pool.g, C.pool.b);
    }
  }

  return { pave, mark, bld, pools, lights, quad, quadDot, fillPolygon, ribbon, strip, dashed, offsetEdges, walk, addBox, addPrism, addLight, addPool };
}

/* ---- airport geometry --------------------------------------------------- */
export function buildAirport3d(layout) {
  const b = createBuilder();
  const center = (layout && layout.center) || [0, 0];
  const lon0 = Number(center[0]), lat0 = Number(center[1]);
  const cosLat = Math.cos(lat0 * RAD) || 1;
  const toLocal = (lon, lat) => [
    (lon - lon0) * RAD * EARTH_R * cosLat,
    (lat - lat0) * RAD * EARTH_R,
  ];
  const ways = (layout && layout.ways) || [];
  const gates = (layout && layout.gates) || [];

  const poly = w => cleanRing((w.coords || []).map(c => toLocal(c[0], c[1])));

  /* Deduplicate runways that share a designator (OSM sometimes maps a runway
     twice, once as a short section). Keep the longest one per ref. */
  const runwayByRef = new Map();
  const runways = [];
  for (const w of ways) {
    if (w.aeroway !== "runway") continue;
    const pts = poly(w);
    if (pts.length < 2) continue;
    let len = 0;
    for (let i = 0; i < pts.length - 1; i++) len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    const ref = (w.ref || "").trim();
    const prev = ref ? runwayByRef.get(ref) : null;
    if (prev && prev.len >= len) continue;
    const entry = { pts, w, len, ref };
    if (ref) {
      runwayByRef.set(ref, entry);
      const idx = runways.findIndex(r => r.ref === ref);
      if (idx >= 0) runways[idx] = entry; else runways.push(entry);
    } else {
      runways.push(entry);
    }
  }

  /* ---- aprons first, so pavements sit above and terminals above that ---- */
  for (const w of ways) {
    if (w.aeroway !== "apron") continue;
    const pts = poly(w);
    if (pts.length < 3) continue;
    b.fillPolygon(b.pave, pts, 0.5, C.apron);
  }

  /* ---- terminals: extruded buildings with a glazed band ------------------ */
  const terminals = [];
  let terminalIndex = 0;
  for (const w of ways) {
    if (w.aeroway !== "terminal") continue;
    const pts = poly(w);
    if (pts.length < 3) continue;
    const area = Math.abs(ringArea(pts));
    if (area < 140) continue;
    const name = w.name || "";
    const hash = (name.length + terminalIndex * 7) % 3;
    const h = Math.round((15 + Math.min(1, area / 42000) * 8 + hash) * 2) / 2;
    terminals.push({ ring: pts, name, area, centroid: polyCentroid(pts) });

    // Roof.
    b.fillPolygon(b.bld, pts, h, C.roof);
    // Walls in three bands: base, glazed middle, upper wall.
    const ccw = ringArea(pts) > 0 ? 1 : -1;
    const lowY = 0.5, glass0 = 4.2, glass1 = 7.6;
    const topY = Math.max(h, glass1 + 2);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const l = Math.hypot(dx, dz);
      if (l < 0.2) continue;
      const nx = (dz / l) * ccw, nz = (-dx / l) * ccw;
      const k = lightDirFromNormal(nx, nz);
      const wall = [p[0], p[1]];
      const wallQ = [q[0], q[1]];
      const at = (arr, y) => [arr[0], y, arr[1]];
      // base band
      b.quadDot(b.bld, at(wall, lowY), at(wallQ, lowY), at(wallQ, glass0), at(wall, glass0),
        shade(C.wallLow, k), shade(C.wallLow, k), shade(C.wallLow, k), shade(C.wallLow, k));
      // glazed band
      b.quadDot(b.bld, at(wall, glass0), at(wallQ, glass0), at(wallQ, glass1), at(wall, glass1),
        shade(C.wallGlass, k * 0.92), shade(C.wallGlass, k * 0.92), shade(C.wallGlass, k), shade(C.wallGlass, k));
      // upper wall
      b.quadDot(b.bld, at(wall, glass1), at(wallQ, glass1), at(wallQ, topY), at(wall, topY),
        shade(C.wallHigh, k), shade(C.wallHigh, k), shade(C.wallHigh, sh(k, 1.02)), shade(C.wallHigh, sh(k, 1.02)));
    }
    // Roof equipment blocks for the bigger buildings.
    if (area > 14000 && terminals[terminals.length - 1].centroid) {
      const [cx, cz] = terminals[terminals.length - 1].centroid;
      const blocks = Math.min(4, 2 + (hash % 2));
      for (let j = 0; j < blocks; j++) {
        const ang = (j / blocks) * Math.PI * 2 + terminalIndex * 0.7;
        const ox = cx + Math.cos(ang) * Math.min(26, Math.sqrt(area) * 0.12);
        const oz = cz + Math.sin(ang) * Math.min(22, Math.sqrt(area) * 0.1);
        if (!pointInRing(ox, oz, pts)) continue;
        const bw = 5 + ((j * 3 + terminalIndex) % 5), bd = 4 + ((j * 2 + terminalIndex) % 4), bh = 2.2 + ((j + terminalIndex) % 3);
        b.addBox(ox, h, oz, bw, bh, bd, (terminalIndex + j) * 0.6, C.roofDark, shade(C.wallHigh, 0.9), false);
      }
    }
    terminalIndex++;
  }

  // Helper: clamp shade factor to something sensible.
  function sh(k, f) { return Math.max(0.45, Math.min(1.25, k * f)); }

  /* ---- taxiways and taxilanes ------------------------------------------- */
  const taxiCount = { lights: 0 };
  for (const w of ways) {
    const kind = w.aeroway;
    if (kind !== "taxiway" && kind !== "taxilane") continue;
    const pts = poly(w);
    if (pts.length < 2) continue;
    const isLane = kind === "taxilane";
    const width = isLane ? 11 : 18;
    const y = isLane ? 0.86 : 1.02;
    b.ribbon(b.pave, pts, width, y, isLane ? C.taxilane : C.taxiway);
    b.ribbon(b.mark, pts, 0.55, y + 0.1, C.yellow);
    if (isLane) continue;
    // Blue edge lights and green centreline lights.
    const edges = b.offsetEdges(pts, width / 2 + 1.3);
    for (const edge of [edges.left, edges.right]) {
      b.walk(edge, 72, 24, (x, z) => {
        if (taxiCount.lights++ > 9000) return;
        b.addLight("taxiBlue", x, 2.0, z, true);
      });
    }
    b.walk(pts, 104, 36, (x, z) => {
      if (taxiCount.lights++ > 9000) return;
      b.addLight("taxiGreen", x, 2.0, z, true);
    });
  }

  /* ---- runways: slabs, painted markings, edge/threshold/approach lights -- */
  for (const r of runways) {
    const pts = r.pts, w = r.w;
    const surface = String(w.surface || "").toLowerCase();
    const grass = /grass|turf|dirt|unpaved|gravel|sand|water|snow/.test(surface);
    const A = pts[0], B = pts[pts.length - 1];
    const dx = B[0] - A[0], dz = B[1] - A[1];
    const L = Math.hypot(dx, dz);
    if (L < 120) continue;
    const ux = dx / L, uz = dz / L;
    const vx = -uz, vz = ux;   // left of the A→B direction
    const at = (p, lon, lat) => [p[0] + ux * lon + vx * lat, p[1] + uz * lon + vz * lat];

    if (grass) {
      b.ribbon(b.pave, pts, 24, 0.62, C.grassStrip);
      continue;
    }
    const wRW = L > 1500 ? 45 : (L > 900 ? 32 : 22);
    const hw = wRW / 2;
    b.ribbon(b.pave, pts, wRW + 7, 0.68, C.shoulder);
    b.ribbon(b.pave, pts, wRW, 1.02, C.runway);

    // Edge lines.
    b.strip(b.mark, at(A, 0, hw - 1.4), at(B, 0, hw - 1.4), 0.8, 1.16, C.white);
    b.strip(b.mark, at(A, 0, -(hw - 1.4)), at(B, 0, -(hw - 1.4)), 0.8, 1.16, C.white);
    // Centreline dashes.
    b.dashed(b.mark, [A, B], 0.9, 1.16, C.white, 36, 24, 6);

    // Threshold bars, aiming points and touchdown-zone marks at both ends.
    const ends = [
      { p: A, sx: ux, sz: uz },   // landing toward +u
      { p: B, sx: -ux, sz: -uz }, // landing toward -u
    ];
    for (const e of ends) {
      const P = e.p;
      const uu = [e.sx, e.sz];
      const vv = [-e.sz, e.sx];
      const rect = (sMid, lat, lenA, widA, y, color) => {
        const cx = P[0] + uu[0] * sMid + vv[0] * lat;
        const cz = P[1] + uu[1] * sMid + vv[1] * lat;
        const a = [cx - uu[0] * lenA / 2 - vv[0] * widA / 2, cz - uu[1] * lenA / 2 - vv[1] * widA / 2];
        const bb = [cx - uu[0] * lenA / 2 + vv[0] * widA / 2, cz - uu[1] * lenA / 2 + vv[1] * widA / 2];
        const c = [cx + uu[0] * lenA / 2 + vv[0] * widA / 2, cz + uu[1] * lenA / 2 + vv[1] * widA / 2];
        const d = [cx + uu[0] * lenA / 2 - vv[0] * widA / 2, cz + uu[1] * lenA / 2 - vv[1] * widA / 2];
        b.quad(b.mark, [a[0], y, a[1]], [bb[0], y, bb[1]], [c[0], y, c[1]], [d[0], y, d[1]], color);
      };
      // Threshold piano keys.
      const barRooms = hw - 3.2;
      for (let lat = 3.4; lat <= barRooms; lat += 2.9) {
        for (const s of [-1, 1]) rect(7 + 13, lat * s, 26, 1.7, 1.18, C.white);
      }
      if (L > 900) {
        // Aiming point blocks.
        for (const s of [-1, 1]) rect(300 + 21, 6.4 * s, 42, 5.2, 1.18, C.white);
      }
      if (L > 1300) {
        for (const dist of [150, 430, 570]) {
          for (const s of [-1, 1]) rect(dist + 9, 6.4 * s, 18, 2.2, 1.18, C.white);
        }
      }
      // Threshold / runway-end light rows.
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
        const lat = -(hw + 16 + k * 7);
        const p = [P[0] + uu[0] * 330 + vv[0] * lat, P[1] + uu[1] * 330 + vv[1] * lat];
        b.addLight(k < 2 ? "approach" : "papiRed", p[0], 3.0, p[1]);
      }
      // Approach lighting system (only on real runways).
      if (L > 1100) {
        const outX = -uu[0], outZ = -uu[1];
        for (let d = 30; d <= 420; d += 30) {
          const p = [P[0] + outX * d, P[1] + outZ * d];
          b.addLight("approach", p[0], 3.2, p[1]);
        }
        const bars = [[300, 18], [360, 9], [420, 6]];
        for (const [d, half] of bars) {
          const n = Math.max(1, Math.round(half / 3));
          for (let k = -n; k <= n; k++) {
            if (k === 0) continue;
            const lat = (k / n) * half;
            const p = [P[0] + outX * d + vv[0] * lat, P[1] + outZ * d + vv[1] * lat];
            b.addLight("approach", p[0], 3.2, p[1]);
          }
        }
        for (const s of [-1, 1]) {
          const p = [P[0] + outX * 300 + vv[0] * 21 * s, P[1] + outZ * 300 + vv[1] * 21 * s];
          b.addLight("red", p[0], 3.2, p[1]);
        }
      }
    }

    // Runway edge lights.
    const edgeN = Math.max(4, Math.round(L / 58));
    for (let i = 0; i <= edgeN; i++) {
      const t = i / edgeN;
      for (const s of [-1, 1]) {
        const p = at(A, L * t, (hw + 1.8) * s);
        b.addLight("runway", p[0], 2.3, p[1]);
      }
    }
  }

  /* ---- jet bridges: terminal wall to gate stand -------------------------- */
  const termSearch = terminals.map(t => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of t.ring) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
    }
    return { ring: t.ring, minX, maxX, minZ, maxZ };
  });
  const nearestOnTerminals = (gx, gz, maxD) => {
    let best = null;
    for (const t of termSearch) {
      if (gx < t.minX - maxD || gx > t.maxX + maxD || gz < t.minZ - maxD || gz > t.maxZ + maxD) continue;
      const r = t.ring;
      for (let i = 0; i < r.length; i++) {
        const p = r[i], q = r[(i + 1) % r.length];
        const dx = q[0] - p[0], dz = q[1] - p[1];
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-6) continue;
        let tt = ((gx - p[0]) * dx + (gz - p[1]) * dz) / l2;
        tt = Math.max(0, Math.min(1, tt));
        const x = p[0] + dx * tt, z = p[1] + dz * tt;
        const d = Math.hypot(gx - x, gz - z);
        if (d <= maxD && (!best || d < best.d)) best = { x, z, d };
      }
    }
    return best;
  };

  const gateSeen = new Set();
  let bridgeCount = 0;
  for (const g of gates) {
    if (g.kind !== "gate" || g.lat == null || g.lon == null) continue;
    const [gx, gz] = toLocal(Number(g.lon), Number(g.lat));
    const ref = (g.ref || "").trim();
    if (bridgeCount >= 200 || !termSearch.length) continue;
    const key = ref + "|" + Math.round(gx / 14) + "|" + Math.round(gz / 14);
    if (gateSeen.has(key)) continue;
    gateSeen.add(key);
    const near = nearestOnTerminals(gx, gz, 230);
    if (!near) continue;
    const dx = gx - near.x, dz = gz - near.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 16) continue;
    const ux = dx / dist, uz = dz / dist;
    const len = Math.max(8, dist - 16);
    const yaw = Math.atan2(ux, uz);
    const sx = near.x + ux * 3, sz = near.z + uz * 3;
    const ex = near.x + ux * (3 + len), ez = near.z + uz * (3 + len);
    const mx = (sx + ex) / 2, mz = (sz + ez) / 2;
    // Rotunda at the terminal wall.
    b.addPrism(sx, sz, 3.1, 0.5, 8.2, C.bridgeCab, 8);
    // Walkway tube.
    b.addBox(mx, 5.2, mz, 3.3, 3.1, len, yaw, C.bridgeTop, C.bridge, false);
    // Cab at the aircraft end.
    b.addBox(ex, 4.7, ez, 4.4, 3.9, 4.6, yaw, C.bridgeTop, C.bridgeCab, true);
    // Support column.
    const colX = near.x + ux * (3 + len * 0.68), colZ = near.z + uz * (3 + len * 0.68);
    b.addBox(colX, 0.5, colZ, 0.9, 4.8, 0.9, 0, shade(C.pole, 1.1), C.pole, false);
    bridgeCount++;
  }

  /* ---- apron floodlights: pole, lamp and a warm pool on the ground ------ */
  const poleSpots = [];
  const addPoleSpot = (x, z) => {
    if (poleSpots.length >= 14) return;
    for (const p of poleSpots) if (Math.hypot(p[0] - x, p[1] - z) < 80) return;
    poleSpots.push([x, z]);
  };
  for (const w of ways) {
    if (w.aeroway !== "apron") continue;
    const pts = poly(w);
    if (pts.length < 3) continue;
    const area = Math.abs(ringArea(pts));
    if (area < 14000) continue;
    const c = polyCentroid(pts);
    if (c && pointInRing(c[0], c[1], pts)) addPoleSpot(c[0], c[1]);
    if (area > 45000) {
      for (const off of [[78, 0], [-78, 0], [0, 66], [0, -66], [60, 52], [-60, -52], [60, -52], [-60, 52]]) {
        if (c && pointInRing(c[0] + off[0], c[1] + off[1], pts)) addPoleSpot(c[0] + off[0], c[1] + off[1]);
      }
    }
  }
  for (const [x, z] of poleSpots) {
    b.addBox(x, 0.5, z, 0.8, 23.5, 0.8, 0, C.pole, C.pole, false);
    b.addLight("lamp", x, 24.6, z);
    b.addPool(x, z, 78, 1.56);
  }

  /* ---- assemble the merged meshes ---------------------------------------- */
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  const addMesh = (bucket, material, extra) => {
    if (!bucket.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(bucket.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(bucket.col, 3));
    if (bucket.uv && bucket.uv.length) g.setAttribute("uv", new THREE.Float32BufferAttribute(bucket.uv, 2));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.frustumCulled = true;
    if (extra) Object.assign(m, extra);
    group.add(m);
    return m;
  };
  addMesh(b.pave, mats().pave);
  addMesh(b.mark, mats().mark);
  addMesh(b.bld, mats().bld);
  // Additive floodlight pools sit just above the apron and render after the
  // opaque geometry, giving the warm light pools seen around terminals.
  addMesh(b.pools, mats().pools, { renderOrder: 2 });

  const pointMats = [];
  for (const [name, arr] of Object.entries(b.lights)) {
    const cfg = LIGHT_GROUPS[name];
    if (!cfg || !arr.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    g.computeBoundingSphere();
    const m = new THREE.PointsMaterial({
      color: cfg.color, size: cfg.size, sizeAttenuation: false,
      map: getGlowTexture(), transparent: true, opacity: cfg.opacity,
      depthWrite: false, blending: THREE.AdditiveBlending,
      alphaTest: 0.01,
    });
    const points = new THREE.Points(g, m);
    points.frustumCulled = false;
    points.renderOrder = 3;
    group.add(points);
    pointMats.push({ mat: m, base: cfg.size });
  }

  return {
    group,
    pointMats,
    dispose() {
      group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && o.material.map === glowTex) o.material.dispose(); });
    },
  };
}
