/* Skyward 3D tracking — a MapLibre custom WebGL layer that draws the selected
   aircraft as a real glTF model with three.js.
   Models: amvlab (CC BY 4.0) — see THIRD_PARTY_NOTICES.md. */

import * as THREE from "three";
import { GLTFLoader } from "/vendor/three/addons/loaders/GLTFLoader.js";

/* Real length in metres for each model. The GLBs use very different units and
   axes, so every model is measured at load and scaled to its real length. */
const MODELS = {
  a320: { url: "/models/a320.glb", length: 37.57, name: "A320 family", flip: false },
  a350: { url: "/models/a350.glb", length: 66.8, name: "A350", flip: false },
  a380: { url: "/models/a380.glb", length: 72.72, name: "A380", flip: false },
  b737: { url: "/models/b737.glb", length: 39.47, name: "737 family", flip: false },
  b787: { url: "/models/b787.glb", length: 62.81, name: "787", flip: false },
};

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
  if (/^B73|^B37|^B38|^B39|^B75/.test(t)) return "b737";
  if (/^A33|^A34|^B74|^B77/.test(t)) return "b787";
  return "a320";
}

export function modelInfo(key) {
  return MODELS[key] || MODELS.a320;
}

function prepareModel(raw, spec) {
  raw.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(raw);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

      const holder = new THREE.Group();   // metres, wheels on y = 0
    const pivot = new THREE.Group();
    raw.position.sub(center);           // put the model centre on the origin
        // Slightly larger than life so the aircraft reads clearly at chase zoom.
    const MODEL_BOOST = 2.6;
    // All five models are Y-up with the nose along -X and length along X.
    // Turn the nose to -Z so the projection matrix can aim it along the heading.
    const scale = (spec.length * MODEL_BOOST) / Math.max(size.x, 0.001);
    pivot.scale.setScalar(scale);
    pivot.rotation.y = -Math.PI / 2 + (spec.flip ? Math.PI : 0);
  // Lift it so the lowest point sits at y = 0 (on the ground at altitude 0).
  pivot.position.y = Math.max(size.y * scale, 0.001) / 2;
  pivot.add(raw);
  holder.add(pivot);

  raw.traverse(o => {
    if (!o.isMesh && !o.isSkinnedMesh) return;
    o.frustumCulled = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      m.side = THREE.DoubleSide;
      if ("roughness" in m) m.roughness = 0.7;
      if ("metalness" in m) m.metalness = 0.15;
      m.needsUpdate = true;
    }
  });
  return { root: holder, spec };
}

export function createAircraft3dLayer(opts) {
  const getAircraft = (opts && opts.getAircraft) || (() => null);
  const loader = new GLTFLoader();
  const models = new Map();
  const pending = new Map();
  let scene = null, camera = null, renderer = null, mapRef = null;
  let current = null;

  function ensureModel(key) {
    if (models.has(key) || pending.has(key)) return;
    const spec = MODELS[key] || MODELS.a320;
    pending.set(key, loader.loadAsync(spec.url)
      .then(gltf => {
        models.set(key, prepareModel(gltf.scene, spec));
        if (mapRef) mapRef.triggerRepaint();
      })
      .catch(err => console.warn("Skyward 3D: model failed to load", spec.url, err))
      .finally(() => pending.delete(key)));
  }

  return {
    id: "skyward-aircraft-3d",
    type: "custom",
    renderingMode: "3d",

    onAdd(map, gl) {
      mapRef = map;
      camera = new THREE.Camera();
      scene = new THREE.Scene();
      // Soft sky light from above, a warm key light and a cool rim.
      scene.add(new THREE.HemisphereLight(0xdfefff, 0x20262e, 2.4));
      const key = new THREE.DirectionalLight(0xffffff, 2.8);
      key.position.set(-0.5, 1.0, 0.9);
      scene.add(key);
      const rim = new THREE.DirectionalLight(0x9ed8ff, 1.3);
      rim.position.set(0.8, 0.4, -0.8);
      scene.add(rim);
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      current = null;
      // Have the default narrow-body ready before the first selection.
      ensureModel("a320");
    },

    onRemove() {
      if (current && scene) scene.remove(current);
      current = null;
      mapRef = null;
      renderer = null;
      scene = null;
      camera = null;
    },

    render(gl, params) {
      if (!scene || !camera || !renderer || !mapRef) return;
      // MapLibre GL JS v5 passes a render-parameters object (with
      // defaultProjectionData.mainMatrix); older versions pass the 4x4
      // projection matrix array directly. Accept both.
      const matrixArr = Array.isArray(params)
        ? params
        : (params && params.defaultProjectionData && params.defaultProjectionData.mainMatrix);
      if (!matrixArr || matrixArr.length < 16) return;
      const st = getAircraft();
      if (!st || !isFinite(st.lat) || !isFinite(st.lon)) return;
      const key = MODELS[st.model] ? st.model : "a320";
      ensureModel(key);
      const model = models.get(key) || models.get("a320");
      if (!model) return;

      if (current !== model.root) {
        if (current) scene.remove(current);
        scene.add(model.root);
        current = model.root;
      }

      const origin = maplibregl.MercatorCoordinate.fromLngLat(
        [Number(st.lon), Number(st.lat)],
        Math.max(0, Number(st.altitudeM) || 0),
      );
      const scale = origin.meterInMercatorCoordinateUnits();
      const heading = (Number.isFinite(st.heading) ? Number(st.heading) : 0) * Math.PI / 180;
      const rotZ = new THREE.Matrix4().makeRotationZ(-heading);
      // Model space is Y-up, Z-longitudinal. Rotate X +90°: model up (+Y) maps
      // to Mercator up (+Z), and a nose pointing -Z maps to north (+Y).
      const rotX = new THREE.Matrix4().makeRotationX(Math.PI / 2);
      const m = new THREE.Matrix4().fromArray(matrixArr);
      const l = new THREE.Matrix4()
        .makeTranslation(origin.x, origin.y, origin.z)
        .scale(new THREE.Vector3(scale, scale, scale))
        .multiply(rotZ)
        .multiply(rotX);
      camera.projectionMatrix = m.multiply(l);
      renderer.resetState();
      renderer.render(scene, camera);
      mapRef.triggerRepaint();
    },
  };
}
