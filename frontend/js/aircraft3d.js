/* Skyward 3D world — one MapLibre custom WebGL layer (three.js) that draws
   the whole 3D mode: the selected aircraft, nearby traffic as real glTF
   models, airport geometry from OSM layouts (runways, taxiways, aprons,
   terminals, jet bridges, lights) and navigation lights.
   Models: amvlab (CC BY 4.0) — see THIRD_PARTY_NOTICES.md.
   Airport data: © OpenStreetMap contributors. */

import * as THREE from "three";
import { GLTFLoader } from "/vendor/three/addons/loaders/GLTFLoader.js";
import { buildAirport3d, getGlowTexture } from "/js/airport3d.js";

/* Real length in metres for each model. The GLBs use very different units;
   every template is measured at load, turned nose +Z and scaled to length. */
const MODELS = {
  a320: { url: "/models/a320.glb", length: 37.57, name: "A320 family" },
  a350: { url: "/models/a350.glb", length: 66.8, name: "A350" },
  a380: { url: "/models/a380.glb", length: 72.72, name: "A380" },
  b737: { url: "/models/b737.glb", length: 39.47, name: "737 family" },
  b787: { url: "/models/b787.glb", length: 62.81, name: "787" },
};

const HERO_BOOST = 1.9;      // selected aircraft at ground level; grows as the camera pulls back
const TRAFFIC_BOOST = 1.15;  // nearby traffic: close to real scale beside terminals and gates
const RAD = Math.PI / 180;
const ROT_X = new THREE.Matrix4().makeRotationX(Math.PI / 2);

/* ADS-B type codes do not map one-to-one to the five models. Pick the closest
   family: the heavy wide-bodies get wide-body shapes, everything else the
   narrow-body A320 shape. Callers can override with the model key itself. */
export function modelForType(type) {
  const raw = String(type || "").trim().toLowerCase();
  if (MODELS[raw]) return raw;
  const t = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (/^A38/.test(t)) return "a380";
  if (/^A35/.test(t)) return "a350";
  if (/^B78/.test(t)) return "b787";
  if (/^B73|^B37|^B38|^B39/.test(t)) return "b737";
  if (/^A33|^A34|^B74|^B75|^B76|^B77/.test(t)) return "b787";
  return "a320";
}

export function modelInfo(key) {
  return MODELS[key] || MODELS.a320;
}

/* Bake a loaded glTF into one true-scale geometry in metres:
   nose +Z, up +Y, centred in X/Z with the wheels on y = 0. */
function prepareTemplate(raw, spec) {
  raw.updateMatrixWorld(true);
  let src = null;
  raw.traverse(o => { if (!src && (o.isMesh || o.isSkinnedMesh)) src = o; });
  if (!src || !src.geometry) throw new Error("model has no mesh");
  const geometry = src.geometry.clone();
  geometry.applyMatrix4(src.matrixWorld);
  // After the glTF node transforms the nose points along +X, Y is up.
  // Turn the nose to +Z so headings yaw around the vertical axis cleanly.
  geometry.rotateY(-Math.PI / 2);
  geometry.computeBoundingBox();
  let bb = geometry.boundingBox;
  const size = bb.getSize(new THREE.Vector3());
  const center = bb.getCenter(new THREE.Vector3());
  const s = spec.length / Math.max(size.z, 0.001);
  geometry.translate(-center.x, -bb.min.y, -center.z);
  geometry.scale(s, s, s);
  geometry.computeBoundingBox();
  bb = geometry.boundingBox;
  geometry.computeBoundingSphere();

  let material = Array.isArray(src.material) ? src.material[0] : src.material;
  if (material) {
    material = material.clone();
    material.side = THREE.DoubleSide;
    if ("roughness" in material) material.roughness = 0.62;
    if ("metalness" in material) material.metalness = 0.14;
    material.needsUpdate = true;
  }
  return {
    geometry,
    material,
    length: spec.length,
    width: Math.max(1, bb.max.x - bb.min.x),
    height: Math.max(1, bb.max.y - bb.min.y),
  };
}

function aircraftMatrix(lat, lon, altM, headingDeg, scaleMeters) {
  const MC = window.maplibregl.MercatorCoordinate;
  const origin = MC.fromLngLat([Number(lon), Number(lat)], Math.max(0, Number(altM) || 0));
  const unit = origin.meterInMercatorCoordinateUnits();
  // Yaw happens in model space (around the model's up axis) before rotX
  // maps the model's Y-up / +Z-nose axes into Mercator's Z-up frame.
  return new THREE.Matrix4()
    .makeTranslation(origin.x, origin.y, origin.z)
    .multiply(new THREE.Matrix4().makeScale(unit * scaleMeters, unit * scaleMeters, unit * scaleMeters))
    .multiply(ROT_X)
    .multiply(new THREE.Matrix4().makeRotationY((Number(headingDeg) || 0) * RAD));
}

function airportMatrix(lon0, lat0) {
  const MC = window.maplibregl.MercatorCoordinate;
  const origin = MC.fromLngLat([Number(lon0), Number(lat0)], 0);
  const unit = origin.meterInMercatorCoordinateUnits();
  return new THREE.Matrix4()
    .makeTranslation(origin.x, origin.y, origin.z)
    .multiply(new THREE.Matrix4().makeScale(unit, unit, unit))
    .multiply(ROT_X);
}

export function createAircraft3dLayer(opts) {
  const getAircraft = (opts && opts.getAircraft) || (() => null);
  const getTraffic = (opts && opts.getTraffic) || (() => []);
  const getAirports = (opts && opts.getAirports) || (() => []);
  const loader = new GLTFLoader();
  const templates = new Map();
  const pending = new Map();
  const failed = new Set();
  let scene = null, camera = null, renderer = null, mapRef = null;
  let heroRig = null, heroMesh = null, heroNav = null, heroKey = null;
  let airportRows = new Map();
  const trafficPool = new Map();
  const pointMats = [];      // point materials sized in framebuffer pixels
  let pointScale = 1;
  let pickList = [];
  let lastMapMatrix = null;

  // sizeAttenuation:false point sizes are framebuffer pixels. MapLibre's
  // canvas is devicePixelRatio-sized, so scale lights to keep their CSS size
  // the same on Retina displays.
  function applyPointScale(list) {
    if (!list) return;
    for (const rec of list) rec.mat.size = rec.base * pointScale;
  }
  function updatePointScale(force) {
    if (!mapRef) return;
    const canvas = mapRef.getCanvas();
    const s = canvas && canvas.clientWidth ? canvas.width / canvas.clientWidth : (window.devicePixelRatio || 1);
    const next = Math.max(1, Math.min(3, s || 1));
    if (!force && Math.abs(next - pointScale) < 0.01) return;
    pointScale = next;
    applyPointScale(pointMats);
    for (const row of airportRows.values()) {
      if (row.built && row.built.pointMats) applyPointScale(row.built.pointMats);
    }
  }

  function ensureModel(key) {
    const k = MODELS[key] ? key : "a320";
    if (templates.has(k) || pending.has(k) || failed.has(k)) return;
    const spec = MODELS[k];
    pending.set(k, loader.loadAsync(spec.url)
      .then(gltf => {
        try {
          templates.set(k, prepareTemplate(gltf.scene, spec));
        } catch (e) {
          console.warn("Skyward 3D: model prep failed", spec.url, e);
        }
        if (mapRef) mapRef.triggerRepaint();
      })
      .catch(err => { failed.add(k); console.warn("Skyward 3D: model failed to load", spec.url, err); })
      .finally(() => pending.delete(k)));
  }

  function buildHero() {
    heroRig = new THREE.Group();
    heroRig.matrixAutoUpdate = false;
    heroMesh = new THREE.Mesh();
    heroMesh.frustumCulled = false;
    heroMesh.matrixAutoUpdate = false;
    heroMesh.matrix.identity();
    heroRig.add(heroMesh);
    // Three coloured navigation lights: red left wingtip, green right wingtip
    // and a white tail light, drawn as constant-size WebGL points.
    const navGeo = new THREE.BufferGeometry();
    navGeo.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
    navGeo.setAttribute("color", new THREE.Float32BufferAttribute([
      1.0, 0.12, 0.08, 0.10, 1.0, 0.42, 1.0, 0.96, 0.88,
    ], 3));
    heroNav = new THREE.Points(navGeo, new THREE.PointsMaterial({
      size: 5.2, sizeAttenuation: false, vertexColors: true,
      map: getGlowTexture(), transparent: true, opacity: 0.95,
      depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      alphaTest: 0.01,
    }));
    heroNav.frustumCulled = false;
    heroNav.renderOrder = 6;
    heroRig.add(heroNav);
    heroRig.visible = false;
    scene.add(heroRig);
    pointMats.push({ mat: heroNav.material, base: 5.2 });
    applyPointScale(pointMats);
  }

  function setHeroModel(tpl) {
    if (!tpl || heroKey === tpl) return;
    heroKey = tpl;
    heroMesh.geometry = tpl.geometry;
    heroMesh.material = tpl.material;
    const pos = heroNav.geometry.getAttribute("position");
    const l = tpl.length, w = tpl.width, h = tpl.height;
    pos.setXYZ(0, -w / 2, h * 0.46, -l * 0.02);
    pos.setXYZ(1, w / 2, h * 0.46, -l * 0.02);
    pos.setXYZ(2, 0, h * 0.98, -l * 0.44);
    pos.needsUpdate = true;
    heroNav.geometry.computeBoundingSphere();
  }

  function syncHero(st) {
    if (!heroRig) return;
    if (!st || !isFinite(st.lat) || !isFinite(st.lon)) {
      heroRig.visible = false;
      return;
    }
    const key = MODELS[st.model] ? st.model : "a320";
    const tpl = templates.get(key) || templates.get("a320");
    if (!tpl) { ensureModel(key); heroRig.visible = false; return; }
    if (key !== "a320") ensureModel(key);
    setHeroModel(tpl);
    heroRig.matrix.copy(aircraftMatrix(st.lat, st.lon, st.altitudeM, st.heading, st.boost || HERO_BOOST));
    heroRig.matrixWorldNeedsUpdate = true;
    heroRig.visible = true;
  }

  function syncTraffic(list) {
    const seen = new Set();
    for (const t of list || []) {
      if (!t || !t.icao || !isFinite(t.lat) || !isFinite(t.lon)) continue;
      const key = MODELS[t.model] ? t.model : "a320";
      const tpl = templates.get(key) || templates.get("a320");
      if (!tpl) { ensureModel(key); continue; }
      if (key !== "a320") ensureModel(key);
      let row = trafficPool.get(t.icao);
      if (!row) {
        const mesh = new THREE.Mesh(tpl.geometry, tpl.material);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = true;
        scene.add(mesh);
        row = { mesh, tpl: null };
        trafficPool.set(t.icao, row);
      }
      if (row.tpl !== tpl) {
        row.tpl = tpl;
        row.mesh.geometry = tpl.geometry;
        row.mesh.material = tpl.material;
      }
      row.mesh.matrix.copy(aircraftMatrix(t.lat, t.lon, t.altitudeM, t.heading, TRAFFIC_BOOST));
      row.mesh.matrixWorldNeedsUpdate = true;
      seen.add(t.icao);
    }
    for (const [icao, row] of trafficPool) {
      if (!seen.has(icao)) {
        scene.remove(row.mesh);
        trafficPool.delete(icao);
      }
    }
  }

  function disposeAirportRow(row) {
    if (!row) return;
    if (row.built && row.built.dispose) row.built.dispose();
    if (row.built && row.built.group && scene) scene.remove(row.built.group);
  }

  function syncAirports(list) {
    const seen = new Set();
    for (const raw of list || []) {
      if (!raw || !raw.ident) continue;
      const ident = String(raw.ident).toUpperCase();
      if (seen.has(ident)) continue;
      seen.add(ident);
      let row = airportRows.get(ident);
      if (row && row.raw !== raw) {
        disposeAirportRow(row);
        airportRows.delete(ident);
        row = null;
      }
      if (!row) {
        try {
          const center = raw.center || [0, 0];
          const built = buildAirport3d(raw);
          built.group.matrix.copy(airportMatrix(center[0], center[1]));
          built.group.matrixWorldNeedsUpdate = true;
          if (built.pointMats) applyPointScale(built.pointMats);
          scene.add(built.group);
          row = { raw, built };
          airportRows.set(ident, row);
        } catch (e) {
          console.warn("Skyward 3D: airport build failed", ident, e);
        }
      }
    }
    for (const [ident, row] of airportRows) {
      if (!seen.has(ident)) {
        disposeAirportRow(row);
        airportRows.delete(ident);
      }
    }
  }

  /* Project a lng/lat/altitude into CSS pixels inside the map container. */
  function projectToScreen(lat, lon, altM, out) {
    if (!mapRef || !lastMapMatrix) return false;
    const MC = window.maplibregl.MercatorCoordinate;
    const mc = MC.fromLngLat([Number(lon), Number(lat)], Math.max(0, Number(altM) || 0));
    const e = lastMapMatrix.elements;
    const x = mc.x, y = mc.y, z = mc.z;
    const cx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const cy = e[1] * x + e[5] * y + e[9] * z + e[13];
    const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
    if (cw <= 0) return false;
    const nx = cx / cw, ny = cy / cw;
    const canvas = mapRef.getCanvas();
    const W = canvas.clientWidth || canvas.width || 1;
    const H = canvas.clientHeight || canvas.height || 1;
    out.x = (nx * 0.5 + 0.5) * W;
    out.y = (1 - (ny * 0.5 + 0.5)) * H;
    out.ok = nx > -1.6 && nx < 1.6 && ny > -1.6 && ny < 1.6;
    return out.ok;
  }

  function buildPickList(hero, traffic) {
    const list = [];
    if (!mapRef) return list;
    const zoom = mapRef.getZoom();
    const tmp = { x: 0, y: 0 };
    const add = (icao, lat, lon, altM, tpl, boost, th) => {
      if (!icao || !tpl) return;
      if (!projectToScreen(lat, lon, altM, tmp)) return;
      const mpp = 40075016.686 * Math.cos(lat * RAD) / (512 * Math.pow(2, zoom));
      const lenPx = (tpl.length * boost) / Math.max(mpp, 1e-6) * (th || 0.55);
      list.push({ icao, x: tmp.x, y: tmp.y, r: Math.max(24, Math.min(120, lenPx * 0.55)) });
    };
    if (hero) {
      const key = MODELS[hero.model] ? hero.model : "a320";
      add(hero.icao, hero.lat, hero.lon, hero.altitudeM, templates.get(key) || templates.get("a320"), hero.boost || HERO_BOOST, 1);
    }
    for (const t of traffic || []) {
      const key = MODELS[t.model] ? t.model : "a320";
      add(t.icao, t.lat, t.lon, t.altitudeM, templates.get(key) || templates.get("a320"), TRAFFIC_BOOST, 0.8);
    }
    return list;
  }

  function pickAircraft(x, y) {
    let best = null, bestScore = 1.25;
    for (const p of pickList) {
      const d = Math.hypot(p.x - x, p.y - y);
      const score = d / p.r;
      if (score < bestScore) { bestScore = score; best = p; }
    }
    return best ? best.icao : null;
  }

  return {
    id: "skyward-aircraft-3d",
    type: "custom",
    renderingMode: "3d",

    onAdd(map, gl) {
      mapRef = map;
      camera = new THREE.Camera();
      scene = new THREE.Scene();
      // Dusk lighting: cool sky fill, a warm low key light and a blue rim.
      scene.add(new THREE.HemisphereLight(0xdde9ff, 0x232a33, 2.1));
      const key = new THREE.DirectionalLight(0xfff0dc, 2.5);
      key.position.set(-0.55, 1.05, 0.75);
      scene.add(key);
      const rim = new THREE.DirectionalLight(0x9bc8ff, 1.55);
      rim.position.set(0.8, 0.45, -0.85);
      scene.add(rim);
      // The rig above is tuned for a Y-up world, so roofs and north-facing
      // walls see almost no sky fill. A soft light from straight above lifts
      // terminal roofs, jet bridges and aprons out of near-black shade.
      const fill = new THREE.DirectionalLight(0xd6e3f5, 0.95);
      fill.position.set(0.15, -0.35, 1);
      scene.add(fill);
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      heroKey = null;
      airportRows = new Map();
      trafficPool.clear();
      pointMats.length = 0;
      failed.clear();
      pickList = [];
      lastMapMatrix = null;
      buildHero();
      updatePointScale(true);
      for (const k of Object.keys(MODELS)) ensureModel(k);
    },

    onRemove() {
      if (heroRig && scene) scene.remove(heroRig);
      if (scene) {
        for (const row of trafficPool.values()) scene.remove(row.mesh);
        for (const row of airportRows.values()) {
          if (row.built && row.built.dispose) row.built.dispose();
          if (row.built && row.built.group) scene.remove(row.built.group);
        }
      }
      trafficPool.clear();
      pointMats.length = 0;
      pointScale = 1;
      airportRows = new Map();
      pickList = [];
      lastMapMatrix = null;
      heroRig = heroMesh = heroNav = null;
      if (renderer) { try { renderer.dispose(); } catch (e) { /* context already gone */ } }
      mapRef = null;
      renderer = null;
      scene = null;
      camera = null;
    },

    pickAircraft,

    render(gl, params) {
      if (!scene || !camera || !renderer || !mapRef) return;
      updatePointScale(false);
      // MapLibre GL JS v5 passes a render-parameters object (with
      // defaultProjectionData.mainMatrix); older versions pass the 4x4
      // projection matrix array directly. Accept both.
      const matrixArr = Array.isArray(params)
        ? params
        : (params && params.defaultProjectionData && params.defaultProjectionData.mainMatrix);
      if (!matrixArr || matrixArr.length < 16) return;

      const mapMatrix = new THREE.Matrix4().fromArray(matrixArr);
      lastMapMatrix = mapMatrix;

      const hero = getAircraft();
      const traffic = getTraffic() || [];
      let airports = [];
      try { airports = getAirports() || []; } catch (e) { airports = []; }
      syncAirports(airports);
      syncHero(hero);
      syncTraffic(traffic);

      pickList = buildPickList(
        hero && heroRig && heroRig.visible ? hero : null,
        traffic,
      );

      camera.projectionMatrix.copy(mapMatrix);
      camera.projectionMatrixInverse.copy(mapMatrix).invert();
      renderer.resetState();
      renderer.clearDepth();
      renderer.render(scene, camera);
      mapRef.triggerRepaint();
    },
  };
}
