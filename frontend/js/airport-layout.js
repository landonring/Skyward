/* Skyward airport layout normalizer — pure data code, no Three.js.

   Accepts three layout inputs and returns one normalized shape:
   { ident, name, center:[lon,lat], runways, taxiways, aprons, terminals,
     hangars, gates, holdLines, leadIns, towers, helipads, aerodrome }

   1. Skyward's compact layout  { center:[lon,lat], ways:[{aeroway, ref, surface,
      width, height, coords:[[lon,lat],...]}], gates:[{kind, ref, terminal,
      lat, lon, heading, aircraft}] }
   2. Clean JSON schema  { ident, name, center:[lon,lat],
      runways:[{ref, from:[lon,lat], to:[lon,lat], width, surface, heading}],
      taxiways:[{kind:"taxiway"|"taxilane", ref, width, path:[[lon,lat],...]}],
      aprons:[{ref, polygon:[[lon,lat],...]}],
      gates:[{ref, lon, lat, heading, aircraft:"narrow|wide|heavy|small|B738", bridge}],
      terminals:[{name, height, polygon}], hangars:[{name, height, polygon}],
      tower:{lon, lat, height} (or towers:[...]), holding_positions:[...] }
      Coordinates are always [lon, lat] (GeoJSON order).
   3. OSM aeroway GeoJSON FeatureCollection / Feature
      (aeroway=runway|taxiway|taxilane|apron|terminal|hangar|gate|
       parking_position|holding_position|tower, plus building=terminal|hangar
       and man_made=tower + tower:type=control). */

export const LAYOUT_SCHEMA = 3;

/* Degree-space cleaner for lon/lat lines before projection (cleanLine works
   in metres and would drop points closer than 0.05 of a unit). */
function cleanDegLine(pts) {
  const out = [];
  for (const p of pts) {
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 1e-9 && Math.abs(last[1] - p[1]) < 1e-9) continue;
    out.push([p[0], p[1]]);
  }
  return out;
}

/* ============================ layout normalizer ============================ */
function parseLen(v) {
  if (v == null) return null;
  if (typeof v === "number") return isFinite(v) && v > 0 ? v : null;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  const num = parseFloat(s.replace(",", "."));
  if (!isFinite(num) || num <= 0) return null;
  if (/ft|feet|foot|'/.test(s)) return num * 0.3048;
  return num;
}

function parseHeading(v) {
  if (v == null) return null;
  if (typeof v === "number") return isFinite(v) ? ((v % 360) + 360) % 360 : null;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  const card = { n: 0, north: 0, e: 90, east: 90, s: 180, south: 180, w: 270, west: 270 }.hasOwnProperty(s) ? s : null;
  if (card) return { n: 0, north: 0, e: 90, east: 90, s: 180, south: 180, w: 270, west: 270 }[card];
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  let n = parseFloat(m[0]);
  if (!isFinite(n)) return null;
  if (/rad/.test(s)) n = n * 180 / Math.PI;
  return ((n % 360) + 360) % 360;
}

function asPoint(v) {
  if (v == null) return null;
  if (Array.isArray(v)) {
    if (v.length >= 2 && typeof v[0] === "number" && typeof v[1] === "number") {
      return isFinite(v[0]) && isFinite(v[1]) ? [v[0], v[1]] : null;
    }
    return null;
  }
  if (typeof v === "object") {
    const lon = v.lon != null ? v.lon : (v.lng != null ? v.lng : (v.longitude != null ? v.longitude : null));
    const lat = v.lat != null ? v.lat : (v.latitude != null ? v.latitude : null);
    if (lon != null && lat != null) {
      const a = Number(lon), b = Number(lat);
      return isFinite(a) && isFinite(b) ? [a, b] : null;
    }
    if (v.type && v.coordinates) return asPoint(v.coordinates);
  }
  return null;
}

function finishRing(arr) {
  if (!Array.isArray(arr) || arr.length < 3) return null;
  const ring = [];
  for (const q of arr) {
    const p = asPoint(q);
    if (p) ring.push(p);
  }
  if (ring.length < 3) return null;
  const a = ring[0], z = ring[ring.length - 1];
  if (a[0] !== z[0] || a[1] !== z[1]) ring.push([a[0], a[1]]);
  return ring;
}

function asRing(v) {
  if (!Array.isArray(v) || v.length < 3) return null;
  if (Array.isArray(v[0])) {
    if (typeof v[0][0] === "number") return finishRing(v);
    if (Array.isArray(v[0][0])) return asRing(v[0]);           // Polygon / MultiPolygon rings
    if (v[0][0] && typeof v[0][0] === "object") return asRing(v[0]);
    return null;
  }
  if (typeof v[0] === "object") return finishRing(v);          // array of {lon,lat}
  return null;
}

function asPolygon(v) {
  if (v == null) return null;
  if (typeof v === "object" && !Array.isArray(v)) {
    if (v.type === "Polygon" || v.type === "MultiPolygon") {
      const c = v.coordinates;
      if (Array.isArray(c) && c.length) {
        if (v.type === "MultiPolygon") return asRing(c[0]);
        return asRing(c);
      }
    }
    for (const k of ["polygon", "footprint", "ring", "coordinates", "geometry", "shape"]) {
      if (v[k] != null) {
        const r = asPolygon(v[k]);
        if (r) return r;
      }
    }
    return null;
  }
  return asRing(v);
}

function asLines(v) {
  if (v == null) return [];
  if (Array.isArray(v)) {
    if (!v.length) return [];
    if (typeof v[0] === "number") { const p = asPoint(v); return p ? [[p]] : []; }
    if (Array.isArray(v[0]) && typeof v[0][0] === "number") {
      const line = [];
      for (const q of v) { const p = asPoint(q); if (p) line.push(p); }
      return line.length >= 1 ? [line] : [];
    }
    if (v[0] && typeof v[0] === "object" && !Array.isArray(v[0]) && (v[0].lon != null || v[0].lng != null)) {
      const line = [];
      for (const q of v) { const p = asPoint(q); if (p) line.push(p); }
      return line.length >= 1 ? [line] : [];
    }
    const out = [];
    for (const part of v) out.push(...asLines(part));
    return out;
  }
  if (typeof v === "object") {
    if (v.type === "LineString" || v.type === "MultiLineString") return asLines(v.coordinates);
    for (const k of ["path", "polyline", "points", "coords", "coordinates", "geometry"]) {
      if (v[k] != null) {
        const l = asLines(v[k]);
        if (l.length) return l;
      }
    }
  }
  return [];
}

export const AIRCRAFT_CLASSES = {
  small:  { len: 14, span: 15, wingspan: 15 },
  narrow: { len: 39, span: 35 },
  wide:   { len: 63, span: 61 },
  heavy:  { len: 72, span: 76 },
};

function classifyAircraft(raw) {
  const s = String(raw == null ? "" : raw).toUpperCase();
  if (!s) return null;
  if (/A380|A388|B74|747|HEAVY|SUPER/.test(s)) return "heavy";
  if (/WIDE|A33|A34|A35|A38|B76|B77|B78|B75|767|777|787|A300|A310|MD11|DC10|IL9|C17|C5|AN124|A350/.test(s)) return "wide";
  if (/SMALL|LIGHT|GA|CESSNA|PIPER|CIRRUS|PA-?[0-9]|BE-?[0-9]|C1[0-9]{2}|C2[0-9]{2}|C3[0-9]{2}|DA[0-9]{2}|PC-?12|TBM|KING AIR/.test(s)) return "small";
  return "narrow";
}

function featureKind(props) {
  const k = String(props.aeroway || "").toLowerCase();
  const bld = String(props.building || "").toLowerCase();
  const mm = String(props.man_made || "").toLowerCase();
  const tt = String(props["tower:type"] || props.tower_type || "").toLowerCase();
  if (mm === "tower" && tt === "control") return "tower";
  if (k) return k;
  if (bld === "terminal") return "terminal";
  if (bld === "hangar") return "hangar";
  return "";
}

function addGateItem(g, out, sourceKind) {
  if (!g || typeof g !== "object") return;
  const kind = String(g.kind || g.aeroway || sourceKind || "gate").toLowerCase();
  if (kind !== "gate" && kind !== "parking_position" && kind !== "stand") return;
  const pt = asPoint(g.position || g.point || g.coordinates || g.geometry)
    || (g.lon != null && g.lat != null ? [Number(g.lon), Number(g.lat)] : null);
  if (!pt || !isFinite(pt[0]) || !isFinite(pt[1])) return;
  const raw = g.aircraft != null ? g.aircraft
    : (g.size != null ? g.size : (g.aircraft_size != null ? g.aircraft_size : g.max_aircraft));
  const ref = g.ref != null ? g.ref : (g.name != null ? g.name : (g.id != null ? g.id : ""));
  out.gates.push({
    kind: kind === "stand" ? "parking_position" : kind,
    ref: String(ref).trim(),
    terminal: g.terminal || g.concourse || null,
    lon: pt[0], lat: pt[1],
    heading: parseHeading(g.heading != null ? g.heading : g.direction),
    aircraft: raw != null ? String(raw) : "",
    sizeClass: classifyAircraft(raw),
    bridge: g.bridge === false || g.jet_bridge === false ? false
      : (g.bridge === true || g.jet_bridge === true ? true : null),
  });
}

function pushWay(w, out) {
  if (!w || typeof w !== "object") return;
  const kind = featureKind(w);
  if (!kind) return;
  const widthM = parseLen(w.width != null ? w.width : (w.width_m != null ? w.width_m : w.widthM));
  let heightM = parseLen(w.height != null ? w.height : (w.height_m != null ? w.height_m : w.heightM));
  if (heightM == null && w.levels != null && isFinite(Number(w.levels))) heightM = Number(w.levels) * 4;
  const heading = parseHeading(w.heading != null ? w.heading : w.direction);
  const src = w.coords || w.geometry || w.polygon || w.coordinates || w.path || w.points;

  if (kind === "runway") {
    for (const line of asLines(src)) {
      const l = cleanDegLine(line);
      if (l.length < 2) continue;
      out.runways.push({ ref: w.ref || w.name || "", surface: w.surface || "", widthM, heading, coords: l });
    }
  } else if (kind === "taxiway" || kind === "taxilane") {
    for (const line of asLines(src)) {
      const l = cleanDegLine(line);
      if (l.length < 2) continue;
      out.taxiways.push({ kind, ref: w.ref || w.name || "", surface: w.surface || "", widthM, coords: l });
    }
  } else if (kind === "apron" || kind === "ramp") {
    const ring = asPolygon(src != null ? src : w);
    if (ring) out.aprons.push({ ref: w.ref || w.name || "", polygon: ring });
  } else if (kind === "terminal") {
    const ring = asPolygon(src != null ? src : w);
    if (ring) out.terminals.push({ name: w.name || w.ref || "", heightM, polygon: ring });
  } else if (kind === "hangar") {
    const ring = asPolygon(src != null ? src : w);
    if (ring) out.hangars.push({ name: w.name || w.ref || "", heightM, polygon: ring });
  } else if (kind === "holding_position") {
    const lines = asLines(src);
    if (lines.length) {
      for (const line of lines) if (line.length) out.holdLines.push({ coords: cleanDegLine(line), ref: w.ref || null });
    }
  } else if (kind === "parking_position") {
    for (const line of asLines(src)) {
      const l = cleanDegLine(line);
      if (l.length >= 2) out.leadIns.push({ ref: w.ref || "", coords: l });
    }
  } else if (kind === "tower") {
    let pt = asPoint(w.position || w.point) || (Array.isArray(src) && typeof src[0]?.[0] === "number" ? asPoint(src[0]) : null);
    if (!pt) {
      const ring = asPolygon(src);
      if (ring) {
        let sx = 0, sz = 0;
        const n = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.length - 1 : ring.length;
        for (let i = 0; i < n; i++) { sx += ring[i][0]; sz += ring[i][1]; }
        pt = [sx / n, sz / n];
      }
    }
    if (pt) out.towers.push({ lon: pt[0], lat: pt[1], heightM });
  } else if (kind === "helipad") {
    const ring = asPolygon(src);
    if (ring) out.helipads.push({ ref: w.ref || w.name || "", polygon: ring });
    else { const p = asPoint(src); if (p) out.helipads.push({ ref: w.ref || "", point: p }); }
  } else if (kind === "aerodrome") {
    const ring = asPolygon(src);
    if (ring) out.aerodrome.push({ polygon: ring, name: w.name || "" });
  }
}

function ingestGeoJsonFeature(f, waysIn, out) {
  if (!f) return;
  const props = Object.assign({}, f.properties || {});
  if (f.id != null && props.id == null) props.id = f.id;
  const geom = f.geometry;
  if (!geom) return;
  const kind = featureKind(props);
  const type = geom.type;
  if (type === "Point" && Array.isArray(geom.coordinates)) {
    const [lon, lat] = geom.coordinates;
    if (kind === "gate" || kind === "parking_position") {
      addGateItem(Object.assign({}, props, { kind, lon, lat }), out, kind);
    } else if (kind === "holding_position") {
      out.holdLines.push({ coords: [[Number(lon), Number(lat)]], ref: props.ref || null });
    } else if (kind === "tower") {
      out.towers.push({ lon: Number(lon), lat: Number(lat), heightM: parseLen(props.height) });
    }
    return;
  }
  if (type === "LineString" || type === "MultiLineString") {
    waysIn.push(Object.assign({}, props, { aeroway: kind || props.aeroway, coords: geom.coordinates }));
    return;
  }
  if (type === "Polygon" || type === "MultiPolygon") {
    const polys = type === "Polygon" ? [geom.coordinates] : (geom.coordinates || []);
    for (const poly of polys) {
      if (!poly || !poly.length) continue;
      waysIn.push(Object.assign({}, props, { aeroway: kind || props.aeroway, coords: poly[0] }));
    }
  }
}

function ingestRich(src, out) {
  const list = (arr, fn) => { if (Array.isArray(arr)) for (const it of arr) if (it) fn(it); };

  list(src.runways, r => {
    const widthM = parseLen(r.width != null ? r.width : (r.width_m != null ? r.width_m : r.widthM));
    const ref = r.ref != null ? r.ref : (r.name != null ? r.name : (r.id != null ? r.id : ""));
    let lines = asLines(r.path || r.points || r.coords || r.coordinates || r.geometry);
    if (!lines.length) {
      const a = asPoint(r.from || r.start), b = asPoint(r.to || r.end);
      if (a && b) lines = [[a, b]];
    }
    for (const line of lines) {
      const l = cleanDegLine(line);
      if (l.length >= 2) out.runways.push({ ref: String(ref), surface: r.surface || "", widthM, heading: parseHeading(r.heading != null ? r.heading : r.direction), coords: l });
    }
  });

  const ingestTaxi = (arr, kindDefault) => list(arr, t => {
    const kind = String(t.kind || kindDefault || "taxiway").toLowerCase() === "taxilane" ? "taxilane" : "taxiway";
    const widthM = parseLen(t.width != null ? t.width : (t.width_m != null ? t.width_m : t.widthM));
    for (const line of asLines(t.path || t.polyline || t.points || t.coords || t.coordinates || t.geometry)) {
      const l = cleanDegLine(line);
      if (l.length >= 2) out.taxiways.push({ kind, ref: t.ref || t.name || "", surface: t.surface || "", widthM, coords: l });
    }
  });
  ingestTaxi(src.taxiways, "taxiway");
  ingestTaxi(src.taxilanes, "taxilane");

  const ingestApron = (arr) => list(arr, a => {
    const ring = asPolygon(a.polygon || a.coordinates || a.ring || a.geometry || a.footprint || a);
    if (ring) out.aprons.push({ ref: a.ref || a.name || "", polygon: ring });
  });
  ingestApron(src.aprons);
  ingestApron(src.ramps);

  list(src.terminals, t => {
    const ring = asPolygon(t.polygon || t.coordinates || t.footprint || t.ring || t.geometry);
    if (!ring) return;
    let heightM = parseLen(t.height != null ? t.height : (t.height_m != null ? t.height_m : t.heightM));
    if (heightM == null && t.levels != null && isFinite(Number(t.levels))) heightM = Number(t.levels) * 4;
    out.terminals.push({ name: t.name || t.ref || "", heightM, polygon: ring });
  });

  list(src.hangars, h => {
    const ring = asPolygon(h.polygon || h.coordinates || h.footprint || h.ring || h.geometry);
    if (!ring) return;
    let heightM = parseLen(h.height != null ? h.height : (h.height_m != null ? h.height_m : h.heightM));
    if (heightM == null && h.levels != null && isFinite(Number(h.levels))) heightM = Number(h.levels) * 4;
    out.hangars.push({ name: h.name || h.ref || "", heightM, polygon: ring });
  });

  list(src.stands, g => addGateItem(Object.assign({ kind: g.kind || "parking_position" }, g), out));
  const ingestHold = h => {
    for (const line of asLines(h.path || h.points || h.coords || h.coordinates || h.geometry || h)) {
      const l = cleanDegLine(line);
      if (l.length) out.holdLines.push({ coords: l, ref: h.ref || null });
    }
  };
  list(src.holding_positions, ingestHold);
  list(src.hold_lines, ingestHold);

  const towers = Array.isArray(src.towers) ? src.towers : (src.tower ? [src.tower] : []);
  for (const tw of towers) {
    if (!tw) continue;
    let pt = asPoint(tw.position || tw.point) || (tw.lon != null && tw.lat != null ? [Number(tw.lon), Number(tw.lat)] : null);
    if (!pt) {
      const ring = asPolygon(tw.polygon || tw.footprint || tw.coordinates || tw);
      if (ring) {
        const c = polyCentroid(ring);
        if (c) pt = c;
      }
    }
    if (!pt) continue;
    const heightM = parseLen(tw.height != null ? tw.height : (tw.height_m != null ? tw.height_m : tw.heightM));
    out.towers.push({ lon: pt[0], lat: pt[1], heightM });
  }

  list(src.helipads, h => {
    const ring = asPolygon(h.polygon || h.coordinates || h.geometry || h);
    if (ring) out.helipads.push({ ref: h.ref || h.name || "", polygon: ring });
    else { const p = asPoint(h); if (p) out.helipads.push({ ref: "", point: p }); }
  });
}

export function normalizeAirportLayout(input) {
  const src = input && typeof input === "object" ? input : {};
  const out = {
    ident: "", name: "",
    center: asPoint(src.center) || asPoint(src.airport && src.airport.center) || null,
    runways: [], taxiways: [], aprons: [], terminals: [], hangars: [],
    gates: [], holdLines: [], leadIns: [], towers: [], helipads: [], aerodrome: [],
  };
  if (src.type === "FeatureCollection" && src.name && !src.ident && !src.icao) out.name = String(src.name);

  const waysIn = [];
  if (Array.isArray(src.ways)) waysIn.push(...src.ways);
  if (src.type === "FeatureCollection" && Array.isArray(src.features)) {
    for (const f of src.features) ingestGeoJsonFeature(f, waysIn, out);
  } else if (src.type === "Feature") {
    ingestGeoJsonFeature(src, waysIn, out);
  }
  for (const w of waysIn) pushWay(w, out);
  if (Array.isArray(src.gates)) for (const g of src.gates) addGateItem(g, out, "gate");
  ingestRich(src, out);

  // Deduplicate runways that share a designator (OSM sometimes maps a runway
  // twice). Keep the longest polyline per ref.
  const byRef = new Map();
  const runways = [];
  const lineLen = pts => { let l = 0; for (let i = 0; i < pts.length - 1; i++) l += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); return l; };
  for (const r of out.runways) {
    const ref = String(r.ref || "").trim();
    const L = lineLen(r.coords);
    if (ref) {
      const prev = byRef.get(ref);
      if (prev && prev.L >= L) continue;
      byRef.set(ref, { r, L });
    }
  }
  for (const r of out.runways) {
    const ref = String(r.ref || "").trim();
    if (!ref) { runways.push(r); continue; }
    if (byRef.get(ref).r === r) runways.push(r);
  }
  out.runways = runways;

  if (!out.ident) out.ident = String(src.ident || src.icao || src.iata || src.id || "").trim().toUpperCase();
  if (!out.name) out.name = String(src.name || (src.airport && typeof src.airport === "object" && src.airport.name) || "");
  if (!out.ident) out.ident = out.name ? out.name.slice(0, 12).toUpperCase().replace(/\s+/g, "") : "AIRPORT";
  if (!out.name) out.name = out.ident;

  if (!out.center) {
    let sx = 0, sy = 0, n = 0;
    const add = p => { if (p && isFinite(p[0]) && isFinite(p[1])) { sx += p[0]; sy += p[1]; n++; } };
    for (const r of out.runways) { add(r.coords[0]); add(r.coords[r.coords.length - 1]); }
    for (const t of out.taxiways) { add(t.coords[0]); add(t.coords[t.coords.length - 1]); }
    for (const a of out.aprons) if (a.polygon.length) add(a.polygon[0]);
    for (const t of out.terminals) if (t.polygon.length) add(t.polygon[0]);
    for (const g of out.gates) add([g.lon, g.lat]);
    out.center = n ? [sx / n, sy / n] : [0, 0];
  }
  return out;
}
