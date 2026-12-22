/* mapgl.js — the MAP view engine: a MapLibre GL (v5) globe used by the radar
   screen. Key-less vector styles on the sphere, live contacts drawn as GL
   layers, a flight path for the selected contact, and the TFR/SUA overlays.
   MapLibre is fetched on demand; the projection is (re)applied in style.load
   so it survives every basemap switch without resetting the camera. */
window.App = window.App || {};

App.mapGl = (function () {
  const STYLE_DARK = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
  const STYLE_STREET = "https://tiles.openfreemap.org/styles/bright";
  const ESRI = "https://services.arcgisonline.com/ArcGIS/rest/services/";
  const ESRI_CREDIT = 'Tiles &copy; <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics';
  // Satellite has no key-less vector style, so the imagery is a raster source
  // rendered on the same globe. Exact political borders and place names are
  // layered on top from the key-less OpenMapTiles vector planet — imagery on
  // its own gives no borders, no country names and no city labels.
  const OFM_TILES = "https://tiles.openfreemap.org/planet";
  const OFM_GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
  const SAT_BORDER = ["all", ["==", ["get", "admin_level"], 2],
                      ["!=", ["get", "maritime"], 1]];
  const SAT_STYLE = {
    version: 8,
    glyphs: OFM_GLYPHS,
    sources: {
      satellite: {
        type: "raster",
        tiles: [ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}"],
        tileSize: 256,
        maxzoom: 19,
        attribution: ESRI_CREDIT,
      },
      topo: {
        type: "vector",
        url: OFM_TILES,
        attribution: 'Borders &amp; labels &copy; <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; OpenStreetMap',
      },
    },
    layers: [
      { id: "satellite", type: "raster", source: "satellite" },

      /* ---- borders: dark casing + bright core reads on any terrain ---- */
      {
        id: "sat-border-glow", type: "line", source: "topo", "source-layer": "boundary",
        filter: SAT_BORDER,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(0,0,0,0.6)",
          "line-blur": 3,
          "line-opacity": 0.85,
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 2.2, 4, 3.6, 8, 6.5, 14, 13],
        },
      },
      {
        id: "sat-border-country", type: "line", source: "topo", "source-layer": "boundary",
        filter: SAT_BORDER,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(255,255,255,0.95)",
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.8, 4, 1.3, 8, 2.2, 14, 4.2],
        },
      },
      {
        id: "sat-border-state", type: "line", source: "topo", "source-layer": "boundary",
        minzoom: 3,
        filter: ["all", ["==", ["typeof", ["get", "admin_level"]], "number"],
                 [">=", ["get", "admin_level"], 3], ["<=", ["get", "admin_level"], 6],
                 ["!=", ["get", "maritime"], 1]],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(255,255,255,0.5)",
          "line-dasharray": [3, 2],
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.4, 6, 0.8, 12, 1.6],
        },
      },
      {
        id: "sat-border-disputed", type: "line", source: "topo", "source-layer": "boundary",
        filter: ["all", ["!=", ["get", "maritime"], 1], ["==", ["get", "disputed"], 1]],
        layout: { "line-join": "round" },
        paint: {
          "line-color": "rgba(255,208,112,0.9)",
          "line-dasharray": [2, 2],
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1, 6, 1.6, 12, 2.6],
        },
      },

      /* ---- labels: dark halo keeps names legible over bright terrain ---- */
      {
        id: "sat-label-country", type: "symbol", source: "topo", "source-layer": "place",
        // Only the big countries at world zoom; the long tail would collide.
        filter: ["all", ["==", ["get", "class"], "country"],
                 ["<=", ["coalesce", ["get", "rank"], 6], 4]],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 1, 10, 3, 12, 6, 16, 10, 21],
          "text-transform": "uppercase",
          "text-letter-spacing": 0.08,
          "text-max-width": 8,
          "text-padding": 3,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#ffffff",
          "text-halo-color": "rgba(0,0,0,0.82)",
          "text-halo-width": 1.6,
          "text-halo-blur": 0.4,
        },
      },
      {
        id: "sat-label-country-small", type: "symbol", source: "topo", "source-layer": "place",
        minzoom: 3.2,
        filter: ["all", ["==", ["get", "class"], "country"],
                 [">", ["coalesce", ["get", "rank"], 6], 4]],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 3.2, 8, 6, 12, 10, 16],
          "text-transform": "uppercase",
          "text-letter-spacing": 0.06,
          "text-max-width": 7,
          "text-padding": 2,
        },
        paint: {
          "text-color": "rgba(255,255,255,0.95)",
          "text-halo-color": "rgba(0,0,0,0.8)",
          "text-halo-width": 1.4,
        },
      },
      {
        id: "sat-label-state", type: "symbol", source: "topo", "source-layer": "place",
        filter: ["==", ["get", "class"], "state"],
        minzoom: 3.5,
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": ["Noto Sans Italic"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 4, 9, 7, 12, 10, 15],
          "text-transform": "uppercase",
          "text-letter-spacing": 0.1,
          "text-max-width": 7,
          "text-padding": 2,
        },
        paint: {
          "text-color": "rgba(255,255,255,0.92)",
          "text-halo-color": "rgba(0,0,0,0.75)",
          "text-halo-width": 1.4,
        },
      },
      {
        id: "sat-label-city", type: "symbol", source: "topo", "source-layer": "place",
        filter: ["match", ["get", "class"], ["city", "town"], true, false],
        minzoom: 4.5,
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["exponential", 1.2], ["zoom"], 5, 10, 8, 12.5, 12, 17],
          "text-max-width": 8,
          "text-padding": 2,
        },
        paint: {
          "text-color": "#ffffff",
          "text-halo-color": "rgba(0,0,0,0.78)",
          "text-halo-width": 1.3,
        },
      },
      {
        id: "sat-label-capital", type: "symbol", source: "topo", "source-layer": "place",
        filter: ["all", ["==", ["get", "class"], "city"], ["==", ["get", "capital"], 2]],
        minzoom: 3,
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["exponential", 1.2], ["zoom"], 3, 10, 7, 13, 11, 18],
          "text-max-width": 9,
          "text-padding": 2,
        },
        paint: {
          "text-color": "#fff6d8",
          "text-halo-color": "rgba(0,0,0,0.82)",
          "text-halo-width": 1.5,
        },
      },
    ],
  };
  const LIB = {
    css: "https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.css",
    js: "https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.js",
  };
  const PLANE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24">' +
    '<path d="M22 16.21v-1.9L13.5 9.5V4c0-.83-.67-1.5-1.5-1.5S10.5 3.17 10.5 4v5.5L2 14.31v1.9l8.5-2.66V19.5l-2 1.5v1.5l3.5-1 3.5 1V21l-2-1.5v-5.95z"' +
    ' fill="#ffffff" stroke="rgba(0,0,0,.55)" stroke-width=".6"/></svg>';
  const SAT_SVG = (App.space && App.space.iconSvg) ||
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24">' +
    '<g fill="currentColor"><rect x="9.8" y="8.2" width="4.4" height="7.6" rx="1.1"/>' +
    '<rect x="2.2" y="9.7" width="6.3" height="5.2" rx=".8"/>' +
    '<rect x="15.5" y="9.7" width="6.3" height="5.2" rx=".8"/>' +
    '<rect x="8.5" y="11.4" width="1.3" height="1.8"/>' +
    '<rect x="14.2" y="11.4" width="1.3" height="1.8"/>' +
    '<circle cx="12" cy="4.3" r="1.35"/></g>' +
    '<path d="M12 5.6v2.6" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/></svg>';
  // Airports get their own badge: two crossed runways on a dark chip, readable
  // over imagery, dark vectors and street tiles alike.
  const AIRPORT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24">' +
    '<rect x="2.3" y="2.3" width="19.4" height="19.4" rx="4.6" fill="rgba(8,14,22,.84)" stroke="#8fd3ff" stroke-width="1.2"/>' +
    '<g stroke="#e6f6ff" stroke-width="1.9" stroke-linecap="round">' +
    '<path d="M6.4 17.6 17.6 6.4"/><path d="M6.4 6.4 17.6 17.6"/></g>' +
    '<g stroke="#0a1018" stroke-width=".8" stroke-linecap="round" stroke-dasharray="1 1.7">' +
    '<path d="M6.4 17.6 17.6 6.4"/></g></svg>';
  const CAMERA_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24">' +
    '<rect x="2.2" y="2.2" width="19.6" height="19.6" rx="5" fill="rgba(7,14,22,.9)" stroke="#67d7ff" stroke-width="1.15"/>' +
    '<rect x="6.4" y="8.2" width="8.2" height="7.2" rx="1.6" fill="none" stroke="#dff6ff" stroke-width="1.6"/>' +
    '<path d="M14.6 10.6 18.2 8.9v6.1l-3.6-1.7z" fill="#dff6ff"/>' +
    '<circle cx="10.5" cy="11.8" r="1.35" fill="#67d7ff"/></svg>';
  // A launch pad is a fixed place with a mission attached, not a moving
  // contact: an amber rocket badge marks it on the globe at every zoom.
  const LAUNCH_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24">' +
    '<rect x="2.3" y="2.3" width="19.4" height="19.4" rx="5" fill="rgba(16,12,6,.9)" stroke="#ffb347" stroke-width="1.2"/>' +
    '<path d="M12 4.9c2.3 1.8 3.4 4.1 3.4 6.7 0 1.7-.5 3.2-1.5 4.5H10c-1-1.3-1.5-2.8-1.5-4.5 0-2.6 1.1-4.9 3.5-6.7z" fill="#ffdca6"/>' +
    '<circle cx="12" cy="10.1" r="1.2" fill="#16110a"/>' +
    '<path d="M9.9 15.3 8.1 18.2l2.5-.7M14.1 15.3l1.8 2.9-2.5-.7" stroke="#ffb347" stroke-width="1.1" stroke-linecap="round" fill="none"/>' +
    '<path d="M12 17.1v2.1" stroke="#ff7a45" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const MARKER_LAYERS = ["globe-halo", "globe-plane"];
  const AIRPORT_LAYERS = ["globe-airport-icon", "globe-airport-label"];
  const CAMERA_LAYERS = ["globe-camera-icon"];
  const SAT_LAYERS = [
    "globe-satellite-halo", "globe-satellite-icon",
    "globe-satellite-station-label", "globe-satellite-label",
  ];
  const WEATHER_LAYERS = ["globe-radar", "globe-wx-fill", "globe-wx-line", "globe-wx-label"];
  const EVENT_LAYERS = ["globe-event-halo", "globe-event-ring", "globe-event-label"];
  const LAUNCH_LAYERS = ["globe-launch-halo", "globe-launch-icon", "globe-launch-label"];
  const SAT_COLORS = {
    "Space station": "#ffd166",
    Starlink: "#7fd8ff",
    OneWeb: "#9bb8ff",
    Navigation: "#75f0be",
    Weather: "#8fe3ff",
    Science: "#d3a7ff",
    Satellite: "#b9d9ec",
  };

  const emptyFC = () => ({ type: "FeatureCollection", features: [] });

  let map = null, ready = false, basemap = "dark", libPromise = null, pendingCam = null;
  let airspace = { tfr: null, sua: null, loaded: false };
  let moveCb = null;
  let apKey = "", apTimer = null, apSeq = 0;   // airport icon state (see syncAirports)
  // Every airport in view gets a ground layout, not just the selected one.
  // Layouts are cached per ident and fetched through a small queue so a pan
  // across a busy metro never sends a burst of Overpass queries.
  const layoutCache = new Map();   // ident -> GeoJSON FeatureCollection
  const layoutLoading = new Set();
  const layoutFailed = new Map();  // ident -> last failure (5 min cooldown)
  const layoutQueue = [];
  let layoutActive = 0, layoutSelected = "", layoutIds = [], viewAirports = [];
  const LAYOUT_CACHE_MAX = 30, LAYOUT_FETCH_MAX = 3, LAYOUT_ZOOM = 9.2;
  let cameraCatalog = [];          // all known cameras, for map badges
  let cameraViewRows = [];        // cameras of the field currently open
  let cameraLoadPromise = null;    // one /api/cameras request, shared by styles

  // Warm the MapLibre download in the background so opening MAP is instant
  // instead of waiting on ~1 MB of engine + style.
  function preload() { return loadLib().catch(() => null); }

  function styleFor(key) {
    if (key === "street") return STYLE_STREET;
    if (key === "sat") return SAT_STYLE;
    return STYLE_DARK;
  }

  // Every basemap serves glyphs from its own font list, and MapLibre asks for
  // the whole stack in one URL — so our labels have to name a font the current
  // style actually ships. Carto (dark) has Open Sans; OpenFreeMap (street and
  // the satellite overlays) has Noto Sans. Asking for the other one 404s and
  // silently falls back to locally drawn glyphs.
  function labelFont() {
    return basemap === "dark" ? ["Open Sans Regular"] : ["Noto Sans Regular"];
  }

  /* ---- helpers ---------------------------------------------------------- */
  function reckon(a) {
    let dt = (Date.now() - (a._t || Date.now())) / 1000;
    dt = Math.min(dt, 120);
    let lat = a.lat, lon = a.lon;
    if (!a.on_ground && a.velocity && a.true_track != null) {
      const tr = a.true_track * Math.PI / 180;
      lat += (a.velocity * dt * Math.cos(tr)) / 1852 / 60;
      lon += (a.velocity * dt * Math.sin(tr)) / 1852 / 60 / (Math.cos(lat * Math.PI / 180) || 1);
    }
    return [lat, lon];
  }

  function altitudeColor(alt) {
    if (alt == null) return "#8fb3c9";
    if (alt < 3000) return "#6bffb0";
    if (alt < 9000) return "#ffd166";
    return "#7fd8ff";
  }

  /* Reported altitude in metres. Ground traffic is at zero; a missing altitude
     is not guessed, because the 2D fallback is more honest than a made-up
     height. */
  function altitudeMeters(a) {
    if (!a) return null;
    if (a.on_ground) return 0;
    const v = a.geo_altitude != null ? a.geo_altitude : a.baro_altitude;
    return (v != null && isFinite(v)) ? Math.max(0, Number(v)) : null;
  }

  const AIRCRAFT_COLOR = "#e8f4ff";

  function configuredPlaneColor() {
    const value = App.settings && App.settings.get("planeColor");
    return /^#[0-9a-f]{6}$/i.test(value || "") ? value : "";
  }

  function liveryFor(a) {
    const color = configuredPlaneColor() || AIRCRAFT_COLOR;
    return {
      key: "common", icon: "globe-plane-common",
      base: color, accent: color,
    };
  }

  function aircraftColor(a, alt) {
    return liveryFor(a).base;
  }

  function altLabel(alt) {
    const ft = Math.round((alt || 0) * 3.28084);
    if (ft >= 18000) return "FL" + String(Math.round(ft / 100)).padStart(3, "0");
    return Math.round(ft / 100) * 100 + " FT";
  }

  function flightFeatures() {
    const features = [];
    // A worldwide snapshot can hold thousands of contacts; draw the nearest
    // ones to the camera first so the cap keeps the planes you are looking at.
    const filterFn = App.radar && App.radar.passesFilter;
    let list = filterFn ? App.data.aircraft.filter(a => filterFn(a)) : App.data.aircraft.slice();
    // Every plane is held in memory now, so draw all of them: MapLibre handles
    // tens of thousands of points and nothing should be missing at any zoom.
    const LIMIT = 20000;
    if (list.length > LIMIT && map) {
      const c = map.getCenter();
      list = list
        .map(a => ({ a, d: Math.abs(a.lon - c.lng) + Math.abs(a.lat - c.lat) }))
        .sort((x, y) => x.d - y.d)
        .slice(0, LIMIT)
        .map(x => x.a);
    }
    for (const a of list) {
      const [lat, lon] = reckon(a);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      const alt = altitudeMeters(a);
      const livery = liveryFor(a);
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: {
          icao: a.icao24,
          cs: (a.callsign || "").trim() || (a.icao24 || "").toUpperCase(),
          track: a.true_track || 0,
          ground: !!a.on_ground,
          alt: alt == null ? null : Math.round(alt),
          color: livery.base,
          icon: livery.icon,
        },
      });
    }
    return { type: "FeatureCollection", features };
  }

  /* ---- orbital objects -------------------------------------------------- */
  function satelliteColor(s) {
    return SAT_COLORS[s.kind] || SAT_COLORS.Satellite;
  }

  function satelliteFeature(s) {
    const lat = Number(s.lat), lon = Number(s.lon);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: {
        id: String(s.id || s.norad_id || s.name || ""),
        name: s.name || "Spacecraft",
        kind: s.kind || "Satellite",
        color: satelliteColor(s),
        station: s.kind === "Space station" ? 1 : 0,
        norad: s.norad_id || "",
        altitude_m: s.altitude_m == null ? null : Math.round(s.altitude_m),
        velocity_mps: s.velocity_mps == null ? null : Math.round(s.velocity_mps),
        orbit: s.orbit || "",
        period_min: s.period_min == null ? null : s.period_min,
        inclination_deg: s.inclination_deg == null ? null : s.inclination_deg,
      },
    };
  }

  function satelliteFeatures() {
    const list = App.space ? App.space.satellites : [];
    return {
      type: "FeatureCollection",
      features: (Array.isArray(list) ? list : []).map(satelliteFeature).filter(Boolean),
    };
  }

  function applySatellites() {
    if (!map) return;
    const on = !App.settings || App.settings.get("showSpace") !== false;
    for (const id of SAT_LAYERS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    }
    const btn = document.getElementById("mapSpaceToggle");
    if (btn) {
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function syncSatellites() {
    if (!map) return;
    const src = map.getSource("globe-satellites");
    if (src) src.setData(satelliteFeatures());
    applySatellites();
  }

  /* ---- launch pads ------------------------------------------------------ */
  function launchFeatures() {
    const rows = (App.launches && App.launches.launches) || [];
    const now = Date.now() / 1000;
    const features = [];
    for (const r of rows) {
      const lat = Number(r.lat), lon = Number(r.lon);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: {
          id: String(r.id || r.name || ""),
          name: r.mission_name || r.name || "Launch",
          provider: r.provider || "",
          pad: r.pad || "",
          net: r.net_unix || 0,
          live: r.net_unix && r.net_unix - now <= 0 ? 1 : 0,
        },
      });
    }
    return { type: "FeatureCollection", features };
  }

  function syncLaunches() {
    if (!map) return;
    const src = map.getSource("globe-launches");
    if (src) src.setData(launchFeatures());
  }

  function focusSatellite(s) {
    if (!map || !s) return;
    const lat = Number(s.lat), lon = Number(s.lon);
    if (!isFinite(lat) || !isFinite(lon)) return;
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      const cam = { center: [lon, lat], zoom: Math.max(map.getZoom(), 4.8) };
      if (document.visibilityState === "hidden") map.jumpTo(cam);
      else map.flyTo(Object.assign({ duration: 900 }, cam));
    };
    if (!ready) {
      map.once("skyward:ready", () => setTimeout(go, 40));
      setTimeout(go, 8000);
    } else {
      go();
    }
  }

  /* Centre the globe on any point without changing the basemap — used by the
     launch board to show a pad, and available for anything else that is not an
     aircraft, airport or orbital object. */
  function focusPoint(lat, lon, zoom) {
    if (!map) return;
    const la = Number(lat), lo = Number(lon);
    if (!isFinite(la) || !isFinite(lo)) return;
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      const cam = { center: [lo, la], zoom: zoom || Math.max(map.getZoom(), 6) };
      if (document.visibilityState === "hidden") map.jumpTo(cam);
      else map.flyTo(Object.assign({ duration: 900 }, cam));
    };
    if (!ready) {
      map.once("skyward:ready", () => setTimeout(go, 40));
      setTimeout(go, 8000);
    } else {
      go();
    }
  }

  function trackPoints(icao) {
    return (App.data.trails.get(icao) || []).filter(p => p && isFinite(p[0]) && isFinite(p[1]));
  }

  /* A trail should start where the flight started, not where we started
     watching it. The observed points only go back to the first poll, so when
     the route's departure airport is known we join it to the first observed
     point with a great-circle arc — the path the flight actually flew. */
  function nmBetween(a, b) {
    const R = 3440.065, tr = d => d * Math.PI / 180;   // earth radius in nm
    const dLat = tr(b[0] - a[0]), dLon = tr(b[1] - a[1]);
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(tr(a[0])) * Math.cos(tr(b[0])) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  }

  function greatCircle(from, to, steps) {
    const tr = Math.PI / 180, deg = 180 / Math.PI;
    const f1 = from[0] * tr, l1 = from[1] * tr;
    const f2 = to[0] * tr, l2 = to[1] * tr;
    const d = 2 * Math.asin(Math.min(1, Math.sqrt(
      Math.sin((f2 - f1) / 2) ** 2 +
      Math.cos(f1) * Math.cos(f2) * Math.sin((l2 - l1) / 2) ** 2)));
    if (!isFinite(d) || d < 1e-6) return [from, to];
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const A = Math.sin((1 - f) * d) / Math.sin(d);
      const B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(f1) * Math.cos(l1) + B * Math.cos(f2) * Math.cos(l2);
      const y = A * Math.cos(f1) * Math.sin(l1) + B * Math.cos(f2) * Math.sin(l2);
      const z = A * Math.sin(f1) + B * Math.sin(f2);
      out.push([Math.atan2(z, Math.hypot(x, y)) * deg, Math.atan2(y, x) * deg]);
    }
    return out;
  }

  function bearingBetween(a, b) {
    const tr = Math.PI / 180, deg = 180 / Math.PI;
    const f1 = a[0] * tr, f2 = b[0] * tr, dl = (b[1] - a[1]) * tr;
    const y = Math.sin(dl) * Math.cos(f2);
    const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
    return (Math.atan2(y, x) * deg + 360) % 360;
  }

  /* How far the aircraft is from the great circle between two airports. */
  function crossTrackNm(a, b, p) {
    const R = 3440.065;
    const d13 = nmBetween(a, p) / R;
    if (d13 < 1e-9) return 0;
    const th13 = bearingBetween(a, p) * Math.PI / 180;
    const th12 = bearingBetween(a, b) * Math.PI / 180;
    const xt = Math.asin(Math.max(-1, Math.min(1, Math.sin(d13) * Math.sin(th13 - th12))));
    return Math.abs(xt) * R;
  }

  /* Which airport did this flight leave from?
     hexdb files the whole rotation ("KATL-KHSV-KATL") and callsigns are reused
     daily, so the first ident is often not where this aircraft came from. Take
     the stop that (a) lies behind the aircraft, and (b) actually forms a leg
     with another stop that the aircraft is flying along. If nothing passes,
     draw only the samples we observed instead of a confident wrong line. */
  function departureAirport(rt, ac) {
    if (!rt || !ac) return null;
    const stops = [];
    if (Array.isArray(rt.stops)) {
      for (const s of rt.stops) if (s && s.lat != null && s.lon != null) stops.push([s.lat, s.lon]);
    }
    if (!stops.length && rt.origin_lat != null && rt.destination_lat != null) {
      stops.push([rt.origin_lat, rt.origin_lon], [rt.destination_lat, rt.destination_lon]);
    }
    if (stops.length < 2) return null;
    const p = reckon(ac);
    const hdg = ac.true_track;
    let best = null, bestScore = Infinity;
    for (let i = 0; i < stops.length; i++) {
      const from = stops[i];
      if (nmBetween(p, from) < 6) continue;                 // practically overhead
      const toward = stops.find((s, j) => j !== i && nmBetween(from, s) > 20);
      if (!toward) continue;
      const leg = nmBetween(from, toward);
      if (nmBetween(p, from) > leg * 1.2 + 80) continue;     // beyond the end of the leg
      const xt = crossTrackNm(from, toward, p);
      if (xt > Math.max(80, 0.15 * leg)) continue;           // not flying this leg
      // Behind the airport (not yet departed from it) is just as wrong as ahead:
      // the aircraft must be past `from` on the way to `toward`.
      const past = Math.abs(((bearingBetween(from, toward) - bearingBetween(from, p) + 540) % 360) - 180);
      if (past > 90) continue;
      let diff = 90;
      if (hdg != null) {
        const rev = (hdg + 180) % 360;
        diff = Math.abs(((bearingBetween(p, from) - rev + 540) % 360) - 180);
        if (diff > 105) continue;                            // the field is ahead, not behind
      }
      const score = xt + diff;
      if (score < bestScore) { bestScore = score; best = from; }
    }
    return best;
  }

  /* Line geometry: departure airport -> first observed point -> observed points. */
  function trackLinePoints(icao) {
    const obs = trackPoints(icao);
    const rt = App.data.routeFor ? App.data.routeFor(icao) : null;
    const ac = App.data.byIcao.get(icao);
    if (!ac) return obs;
    const origin = departureAirport(rt, ac);
    if (!origin) return obs;
    const first = obs[0] || [ac.lat, ac.lon];
    if (!first) return obs;
    if (nmBetween(origin, first) < 8) return obs;   // still at (or near) the field
    return greatCircle(origin, first, 48).concat(obs.map(p => [p[0], p[1]]));
  }

  function trackFeature(pts) {
    if (pts.length < 2) return emptyFC();
    return {
      type: "FeatureCollection",
      features: [{
        type: "Feature", properties: {},
        geometry: { type: "LineString", coordinates: pts.map(p => [p[1], p[0]]) },
      }],
    };
  }

  function trackDots(pts) {
    return {
      type: "FeatureCollection",
      features: pts.map(p => ({
        type: "Feature", properties: {},
        geometry: { type: "Point", coordinates: [p[1], p[0]] },
      })),
    };
  }

  /* ---- load MapLibre + build -------------------------------------------- */
  function loadLib() {
    if (libPromise) return libPromise;
    libPromise = new Promise((resolve, reject) => {
      if (window.maplibregl) return resolve(window.maplibregl);
      if (!document.querySelector('link[data-globe-lib="css"]')) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = LIB.css;
        link.dataset.globeLib = "css";
        document.head.appendChild(link);
      }
      const script = document.createElement("script");
      script.src = LIB.js;
      script.onload = () => window.maplibregl
        ? resolve(window.maplibregl)
        : reject(new Error("MapLibre GL did not initialise"));
      script.onerror = () => reject(new Error("could not load MapLibre GL"));
      document.head.appendChild(script);
    });
    return libPromise;
  }

  function mount(containerId, callbacks) {
    if (map) return Promise.resolve(map);
    if (callbacks) { if (callbacks.onMove) moveCb = callbacks.onMove; }
    basemap = (App.settings && App.settings.get("basemap")) || "dark";
    return loadLib().then(() => {
      if (map) return map;
      const container = document.getElementById(containerId);
      if (!container) throw new Error("map container missing");
      const h = App.data.home;
      map = new maplibregl.Map({
        container,
        style: styleFor(basemap),
        center: [h.lon, h.lat],
        zoom: 2.6,          // open on the globe, then zoom in for detail
        minZoom: 1.4,
        maxZoom: 18.5,   // satellite imagery is native to z19; vectors overzoom
        maxPitch: 80,
        attributionControl: { compact: true },
      });
      map.on("style.load", onStyleLoad);
      map.on("click", onMapClick);
      map.on("mousemove", onHover);
      map.on("moveend", () => {
        if (moveCb) moveCb();
        scheduleAirports();
      });
      // Taking the map in hand means you no longer want the camera to chase.
      map.on("dragstart", () => {
        stopTracking();
        if (mode3d && follow3d) { follow3d = false; update3dUi(); }
      });
      // Keep the TFR/SUA overlay in step with the settings toggles.
      if (App.settings && App.settings.onChange) {
        App.settings.onChange(k => {
          if (k === "showTfr" || k === "showSua") applyAirspace();
          if (k === "showSpace") applySatellites();
          if (k === "showWeather") applyWeather();
          if (k.indexOf("filter") === 0) refreshTraffic();
        });
      }
      map.on("error", () => { /* upstream tile/style 404s are not fatal */ });
      return map;
    });
  }

  async function onStyleLoad() {
    if (!map) return;
    map.setProjection({ type: "globe" });
    await addLayers();
    if (!map) return;
    if (pendingCam) {
      try { map.jumpTo(pendingCam); } catch (e) { /* ignore */ }
      pendingCam = null;
    }
    ready = true;
    syncFlights();
    syncTrack();
    syncAirspace();
    syncSatellites();
    syncLaunches();
    syncWeather();
    syncAirports(true);
    if (mode3d) {
      apply3dSceneState();
      ensure3dLayer().then(apply3dSceneState).catch(() => {});
    }
    // Style switches restore the saved camera *inside* this async handler, so
    // "style.load" alone is too early for a caller that wants to move the
    // camera; this event means the restore is done.
    map.fire("skyward:ready");
  }

  function planeImage() {
    if (!map) return Promise.resolve(false);
    const images = [
      { name: "globe-plane", fill: "#ffffff" },
      { name: "globe-plane-common", fill: configuredPlaneColor() || AIRCRAFT_COLOR },
    ];
    const pending = images.filter(item => !map.hasImage(item.name));
    if (!pending.length) return Promise.resolve(true);
    return Promise.all(pending.map(item => new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (!map) return resolve(false);
        try {
          if (!map.hasImage(item.name)) {
            map.addImage(item.name, img, { pixelRatio: 2 });
          }
          resolve(true);
        } catch (e) { resolve(false); }
      };
      img.onerror = () => resolve(false);
      const svg = PLANE_SVG.replace('fill="#ffffff"', 'fill="' + item.fill + '"');
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    }))).then(results => results.some(Boolean));
  }

  function satelliteImage() {
    if (!map) return Promise.resolve(false);
    if (map.hasImage("globe-satellite")) return Promise.resolve(true);
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (!map) return resolve(false);
        try {
          if (!map.hasImage("globe-satellite")) {
            map.addImage("globe-satellite", img, { sdf: true, pixelRatio: 2 });
          }
          resolve(true);
        } catch (e) { resolve(false); }
      };
      img.onerror = () => resolve(false);
      img.src = "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent(SAT_SVG.replace(/currentColor/g, "#ffffff"));
    });
  }

  function refreshPlaneColor() {
    if (!map) return;
    try {
      if (map.hasImage("globe-plane-common")) map.removeImage("globe-plane-common");
    } catch (e) { /* style swap in progress */ }
    planeImage().then(ok => {
      if (ok && map && ready) refreshTraffic();
    });
  }

  function airportImage() {
    if (!map || map.hasImage("globe-airport")) return Promise.resolve(!!map);
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (!map) return resolve(false);
        try {
          if (!map.hasImage("globe-airport")) map.addImage("globe-airport", img, { pixelRatio: 2 });
          resolve(true);
        } catch (e) { resolve(false); }
      };
      img.onerror = () => resolve(false);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(AIRPORT_SVG);
    });
  }

  function launchImage() {
    if (!map || map.hasImage("globe-launch")) return Promise.resolve(!!map);
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (!map) return resolve(false);
        try {
          if (!map.hasImage("globe-launch")) map.addImage("globe-launch", img, { pixelRatio: 2 });
          resolve(true);
        } catch (e) { resolve(false); }
      };
      img.onerror = () => resolve(false);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(LAUNCH_SVG);
    });
  }

  function cameraImage() {
    if (!map || map.hasImage("globe-camera")) return Promise.resolve(!!map);
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (!map) return resolve(false);
        try {
          if (!map.hasImage("globe-camera")) map.addImage("globe-camera", img, { pixelRatio: 2 });
          resolve(true);
        } catch (e) { resolve(false); }
      };
      img.onerror = () => resolve(false);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(CAMERA_SVG);
    });
  }

  /* ---- airport cameras -------------------------------------------------- */
  function cameraPointFeature(cam) {
    if (cam.lat == null || cam.lon == null) return null;
    const lat = Number(cam.lat), lon = Number(cam.lon);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: {
        camera: cam.id || "",
        ident: cam.ident || "",
        name: cam.name || "Airport camera",
        live: cam.live ? 1 : 0,
      },
    };
  }

  function applyCameraSources() {
    if (!map) return;
    const pointSrc = map.getSource("globe-cameras");
    if (pointSrc) {
      pointSrc.setData({
        type: "FeatureCollection",
        features: cameraCatalog.map(cameraPointFeature).filter(Boolean),
      });
    }
  }

  function syncCameraCatalog() {
    if (cameraLoadPromise) return cameraLoadPromise;
    cameraLoadPromise = fetch("/api/cameras")
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`cameras ${r.status}`)))
      .then(data => {
        cameraCatalog = data.cameras || [];
        // A field opened before the catalogue finished still needs its badges.
        for (const cam of cameraViewRows) {
          if (!cameraCatalog.some(c => c.id === cam.id)) cameraCatalog.push(cam);
        }
        applyCameraSources();
        return cameraCatalog;
      })
      .catch(() => [])
      .finally(() => { cameraLoadPromise = null; });
    return cameraLoadPromise;
  }

  function showCameras(rows, _activeId, ident) {
    cameraViewRows = Array.isArray(rows) ? rows.slice() : [];
    if (cameraViewRows.length) {
      const known = new Set(cameraCatalog.map(c => c.id));
      for (const cam of cameraViewRows) {
        if (!known.has(cam.id)) { cameraCatalog.push(cam); known.add(cam.id); }
      }
    }
    applyCameraSources();
    if (!cameraCatalog.length) syncCameraCatalog();
    return ident || null;
  }

  function clearCameras() {
    cameraViewRows = [];
    applyCameraSources();
  }

  function focusCamera(cam) {
    if (!map || !cam || cam.lat == null || cam.lon == null) return;
    const lat = Number(cam.lat), lon = Number(cam.lon);
    if (!isFinite(lat) || !isFinite(lon)) return;
    map.flyTo({
      center: [lon, lat],
      zoom: Math.max(map.getZoom(), 12.6),
      duration: 900,
    });
  }

  async function addLayers() {
    if (!map) return;
    const hasPlane = await planeImage();
    const hasAirport = await airportImage();
    const hasCamera = await cameraImage();
    const hasSatellite = await satelliteImage();
    const hasLaunch = await launchImage();
    if (!map) return;

    const sources = {
      "globe-flights": { type: "geojson", data: flightFeatures() },
      "globe-track": { type: "geojson", data: emptyFC() },
      "globe-track-dots": { type: "geojson", data: emptyFC() },
      "globe-tfr": { type: "geojson", data: airspace.tfr || emptyFC() },
      "globe-sua": { type: "geojson", data: airspace.sua || emptyFC() },
      "globe-airports": { type: "geojson", data: emptyFC() },
      "globe-apt": { type: "geojson", data: emptyFC() },
      "globe-cameras": { type: "geojson", data: emptyFC() },
      "globe-satellites": { type: "geojson", data: satelliteFeatures() },
      "globe-launches": { type: "geojson", data: launchFeatures() },
      "globe-wx": { type: "geojson", data: emptyFC() },
    };
    for (const [id, spec] of Object.entries(sources)) {
      if (!map.getSource(id)) map.addSource(id, spec);
    }

    const lineColor = "#ffd84d";

    // Weather sits below the aviation layers: precipitation first, then the
    // hazard polygons and labels. It is hidden until the WX chip is enabled.
    // The radar manifest may still be loading when the style arrives; do not
    // create a raster source with an empty tile list (MapLibre rejects it).
    const radarTiles = (App.weather && App.weather.radarTiles) ? App.weather.radarTiles() : [];
    if (radarTiles.length) {
      if (!map.getSource("globe-radar")) {
        map.addSource("globe-radar", {
          type: "raster", tiles: radarTiles, tileSize: 256, maxzoom: 7,
          attribution: "Weather radar © RainViewer · rainviewer.com",
        });
      }
      if (!map.getLayer("globe-radar")) {
        map.addLayer({
          id: "globe-radar", type: "raster", source: "globe-radar",
          layout: { visibility: "none" },
          paint: { "raster-opacity": 0.58, "raster-fade-duration": 120 },
        }, weatherBefore());
      }
    }
    if (!map.getLayer("globe-wx-fill")) {
      map.addLayer({
        id: "globe-wx-fill", type: "fill", source: "globe-wx",
        layout: { visibility: "none" },
        paint: {
          "fill-color": ["get", "color"], "fill-opacity": 0.09,
        },
      });
      map.addLayer({
        id: "globe-wx-line", type: "line", source: "globe-wx",
        layout: { visibility: "none", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"], "line-width": 1.4,
          "line-dasharray": [3, 2], "line-opacity": 0.88,
        },
      });
      map.addLayer({
        id: "globe-wx-label", type: "symbol", source: "globe-wx", minzoom: 2.8,
        layout: {
          visibility: "none",
          "text-field": ["get", "label"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 2.8, 8, 7, 10],
          "text-optional": true,
        },
        paint: {
          "text-color": ["get", "color"],
          "text-halo-color": "rgba(8,12,18,.92)", "text-halo-width": 1.3,
        },
      });
    }
    // Airport badges: clickable, and they open that field's radar sheet.
    if (hasAirport && !map.getLayer("globe-airport-icon")) {
      map.addLayer({
        id: "globe-airport-icon", type: "symbol", source: "globe-airports",
        minzoom: 5.6,
        filter: ["in", ["get", "type"], ["literal", ["large_airport", "medium_airport"]]],
        layout: {
          "icon-image": "globe-airport",
          "icon-size": ["interpolate", ["linear"], ["zoom"], 5.6, 0.4, 9, 0.52, 14, 0.66],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
    }
    if (hasAirport && !map.getLayer("globe-airport-label")) {
      map.addLayer({
        id: "globe-airport-label", type: "symbol", source: "globe-airports", minzoom: 8,
        filter: ["in", ["get", "type"], ["literal", ["large_airport", "medium_airport"]]],
        layout: {
          "text-field": ["get", "ident"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 8, 10, 13, 12.5],
          "text-offset": [0, 1.35], "text-anchor": "top", "text-optional": true,
        },
        paint: {
          "text-color": "#bfe6ff",
          "text-halo-color": "rgba(7,11,18,.92)",
          "text-halo-width": 1.3,
        },
      });
    }

    // Airspace sits underneath the traffic.
    if (!map.getLayer("globe-tfr-line")) {
      map.addLayer({
        id: "globe-tfr-line", type: "fill", source: "globe-tfr",
        paint: { "fill-color": "#ff2b6d", "fill-opacity": 0.14 },
      });
      map.addLayer({
        id: "globe-tfr-outline", type: "line", source: "globe-tfr",
        paint: { "line-color": "#ff2b6d", "line-width": 1.5, "line-opacity": 0.9 },
      });
    }
    if (!map.getLayer("globe-sua-fill")) {
      map.addLayer({
        id: "globe-sua-fill", type: "fill", source: "globe-sua",
        paint: { "fill-color": "#ff6b2c", "fill-opacity": 0.1 },
      });
      map.addLayer({
        id: "globe-sua-outline", type: "line", source: "globe-sua",
        paint: { "line-color": "#ff6b2c", "line-width": 1.2, "line-opacity": 0.8 },
      });
    }

    /* Baseline pavement for every airport, straight from the basemap's OSM
       vector tiles. The layout feed below adds aprons, gates and richer detail,
       but a field no longer has to wait for that request (or have any cached
       geometry) to show its runways and taxiways. */
    const baseAero = map.getSource("protomaps")
      ? {
          source: "protomaps", sourceLayer: "roads",
          runway: ["all", ["==", ["get", "kind"], "aeroway"],
            ["==", ["get", "kind_detail"], "runway"]],
          taxi: ["all", ["==", ["get", "kind"], "aeroway"],
            ["==", ["get", "kind_detail"], "taxiway"]],
        }
      : (map.getSource("openmaptiles")
        ? {
            source: "openmaptiles", sourceLayer: "aeroway",
            runway: ["==", ["get", "class"], "runway"],
            taxi: ["==", ["get", "class"], "taxiway"],
          }
        : null);
    if (baseAero && !map.getLayer("globe-base-runway")) {
      map.addLayer({
        id: "globe-base-taxi", type: "line", source: baseAero.source,
        "source-layer": baseAero.sourceLayer, minzoom: 9.5, filter: baseAero.taxi,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(120,235,160,0.45)",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9.5, 0.6, 13, 1.3, 16, 2.6],
        },
      });
      map.addLayer({
        id: "globe-base-runway-casing", type: "line", source: baseAero.source,
        "source-layer": baseAero.sourceLayer, minzoom: 9.5, filter: baseAero.runway,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(4,12,8,0.8)",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9.5, 2.6, 13, 8, 16, 15],
        },
      });
      map.addLayer({
        id: "globe-base-runway", type: "line", source: baseAero.source,
        "source-layer": baseAero.sourceLayer, minzoom: 9.5, filter: baseAero.runway,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(234,255,242,0.88)",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9.5, 1.1, 13, 3.6, 16, 6.5],
        },
      });
    }

    /* Fetched ground layouts: aprons under the pavement, then taxiways, runway
       casings, runway names and gate stands. Traffic draws above all of it, so
       the aircraft sit on the field they are using. */
    if (!map.getLayer("globe-apt-apron")) {
      map.addLayer({
        id: "globe-apt-apron", type: "fill", source: "globe-apt", minzoom: 9.5,
        filter: ["in", ["get", "kind"], ["literal", ["apron", "terminal"]]],
        paint: {
          "fill-color": ["match", ["get", "kind"],
            "terminal", "rgba(120,150,130,0.30)", "rgba(40,92,60,0.22)"],
          "fill-outline-color": "rgba(170,215,190,0.28)",
        },
      });
    }
    if (!map.getLayer("globe-apt-taxi")) {
      map.addLayer({
        id: "globe-apt-taxi", type: "line", source: "globe-apt", minzoom: 9.5,
        filter: ["in", ["get", "kind"], ["literal", ["taxiway", "taxilane"]]],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(120,235,160,0.62)",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9.5, 0.7, 13, 1.5, 16, 3],
        },
      });
    }
    if (!map.getLayer("globe-apt-runway-casing")) {
      map.addLayer({
        id: "globe-apt-runway-casing", type: "line", source: "globe-apt", minzoom: 9.5,
        filter: ["==", ["get", "kind"], "runway"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "rgba(4,12,8,0.85)",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9.5, 3, 13, 10, 16, 18],
        },
      });
    }
    if (!map.getLayer("globe-apt-runway")) {
      map.addLayer({
        id: "globe-apt-runway", type: "line", source: "globe-apt", minzoom: 9.5,
        filter: ["==", ["get", "kind"], "runway"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#eafff2",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9.5, 1.4, 13, 4.5, 16, 8],
        },
      });
    }
    if (!map.getLayer("globe-apt-runway-label")) {
      map.addLayer({
        id: "globe-apt-runway-label", type: "symbol", source: "globe-apt", minzoom: 10.5,
        filter: ["==", ["get", "kind"], "runway-label"],
        layout: {
          "text-field": ["get", "label"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 10.5, 9.5, 14, 12],
          "text-rotate": ["get", "rot"],
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": "#eafff2",
          "text-halo-color": "rgba(4,12,8,0.95)",
          "text-halo-width": 1.6,
        },
      });
    }
    if (!map.getLayer("globe-apt-gates")) {
      map.addLayer({
        id: "globe-apt-gates", type: "circle", source: "globe-apt", minzoom: 11.4,
        filter: ["==", ["get", "kind"], "gate"],
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11.4, 1.3, 15, 2.6, 17, 3.4],
          "circle-color": "rgba(191,232,255,0.9)",
          "circle-stroke-color": "rgba(4,18,11,0.8)",
          "circle-stroke-width": 0.6,
        },
      });
    }
    if (!map.getLayer("globe-apt-gate-label")) {
      map.addLayer({
        id: "globe-apt-gate-label", type: "symbol", source: "globe-apt", minzoom: 15.2,
        filter: ["all", ["==", ["get", "kind"], "gate"], ["!=", ["get", "label"], ""]],
        layout: {
          "text-field": ["get", "label"],
          "text-font": labelFont(),
          "text-size": 9,
          "text-offset": [0, -1.1],
          "text-anchor": "bottom",
          "text-optional": true,
        },
        paint: {
          "text-color": "#dff3ff",
          "text-halo-color": "rgba(4,12,8,0.92)",
          "text-halo-width": 1.2,
        },
      });
    }
    if (!map.getLayer("globe-camera-live")) {
      map.addLayer({
        id: "globe-camera-live", type: "circle", source: "globe-cameras",
        minzoom: 6.4, filter: ["==", ["get", "live"], 1],
        paint: {
          "circle-color": "#67d7ff", "circle-opacity": 0.16,
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 6.4, 7, 12, 11],
          "circle-stroke-width": 0.8, "circle-stroke-color": "rgba(103,215,255,.55)",
        },
      });
    }
    if (hasCamera && !map.getLayer("globe-camera-icon")) {
      map.addLayer({
        id: "globe-camera-icon", type: "symbol", source: "globe-cameras", minzoom: 6.4,
        layout: {
          "icon-image": "globe-camera",
          "icon-size": ["interpolate", ["linear"], ["zoom"], 6.4, 0.5, 10, 0.7, 15, 0.82],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: {
          "icon-opacity": ["case", ["==", ["get", "live"], 1], 1, 0.55],
        },
      });
    }
    if (!map.getLayer("globe-track-line")) {
      map.addLayer({
        id: "globe-track-line", type: "line", source: "globe-track",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": lineColor, "line-width": 2, "line-opacity": 0.95, "line-dasharray": [2, 1.2] },
      });
    }
    if (!map.getLayer("globe-track-dots")) {
      map.addLayer({
        id: "globe-track-dots", type: "circle", source: "globe-track-dots",
        paint: {
          "circle-color": lineColor,
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2, 9, 3.5],
          "circle-opacity": 0.7,
        },
      });
    }
    if (!map.getLayer("globe-halo")) {
      map.addLayer({
        id: "globe-halo", type: "circle", source: "globe-flights",
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, 3, 6, 5, 11, 8],
          "circle-opacity": 0.9,
          "circle-stroke-width": 1,
          "circle-stroke-color": "rgba(6,10,18,.85)",
        },
      });
    }
    if (hasPlane && !map.getLayer("globe-plane")) {
      map.addLayer({
        id: "globe-plane", type: "symbol", source: "globe-flights",
        // Worldview shows dots only — thousands of rotated icons at planet
        // scale costs frames without adding information.
        minzoom: 3.2,
        layout: {
          "icon-image": ["coalesce", ["get", "icon"], "globe-plane"],
          "icon-rotate": ["get", "track"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.4, 6, 0.6, 11, 0.85],
        },
      });
    }
    if (hasPlane && !map.getLayer("globe-label")) {
      map.addLayer({
        id: "globe-label", type: "symbol", source: "globe-flights", minzoom: 5,
        layout: {
          "text-field": ["get", "cs"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 5, 10, 9, 13],
          "text-offset": [0, 1.4],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: {
          "text-color": "#e9f4ec",
          "text-halo-color": "rgba(9,12,20,.9)",
          "text-halo-width": 1.4,
        },
      });
    }
    if (!map.getLayer("globe-selected")) {
      map.addLayer({
        id: "globe-selected", type: "circle", source: "globe-flights",
        filter: ["==", ["get", "icao"], String(App.data.selected || "")],
        paint: {
          "circle-color": "rgba(0,0,0,0)",
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, 11, 8, 16],
          "circle-stroke-width": 2,
          "circle-stroke-color": lineColor,
        },
      });
    }
    if (!map.getLayer("globe-satellite-halo")) {
      map.addLayer({
        id: "globe-satellite-halo", type: "circle", source: "globe-satellites",
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, 7, 6, 11, 11, 15],
          "circle-opacity": 0.16,
        },
      });
    }
    if (hasSatellite && !map.getLayer("globe-satellite-icon")) {
      map.addLayer({
        id: "globe-satellite-icon", type: "symbol", source: "globe-satellites",
        layout: {
          "icon-image": "globe-satellite",
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.42, 6, 0.58, 11, 0.78],
          "icon-allow-overlap": true, "icon-ignore-placement": true,
          "icon-rotation-alignment": "map",
        },
        paint: {
          "icon-color": ["get", "color"],
          "icon-halo-color": "rgba(4,9,16,.9)", "icon-halo-width": 0.7,
        },
      });
    }
    if (!map.getLayer("globe-satellite-station-label")) {
      map.addLayer({
        id: "globe-satellite-station-label", type: "symbol", source: "globe-satellites",
        minzoom: 2.4,
        filter: ["==", ["get", "station"], 1],
        layout: {
          "text-field": ["get", "name"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 2.4, 10, 7, 12, 12, 14],
          "text-offset": [0, 1.5], "text-anchor": "top", "text-optional": true,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#ffe2a0",
          "text-halo-color": "rgba(8,13,21,.95)", "text-halo-width": 1.5,
        },
      });
    }
    if (!map.getLayer("globe-satellite-label")) {
      map.addLayer({
        id: "globe-satellite-label", type: "symbol", source: "globe-satellites",
        minzoom: 5.2,
        filter: ["!=", ["get", "station"], 1],
        layout: {
          "text-field": ["get", "name"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 5.2, 10, 10, 12],
          "text-offset": [0, 1.4], "text-anchor": "top", "text-optional": true,
        },
        paint: {
          "text-color": "#dcefff",
          "text-halo-color": "rgba(8,13,21,.95)", "text-halo-width": 1.4,
        },
      });
    }
    /* Launch pads: an amber ring marks the field, the rocket badge the pad
       itself, and the mission name appears once the zoom is close enough to
       read it. They draw above airports because a launch is the rarer thing. */
    if (!map.getLayer("globe-launch-halo")) {
      map.addLayer({
        id: "globe-launch-halo", type: "circle", source: "globe-launches",
        paint: {
          "circle-color": ["case", ["==", ["get", "live"], 1], "#ff7a45", "#ffb347"],
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 1.6, 11, 6, 16, 12, 23],
          "circle-opacity": 0.15,
          "circle-stroke-width": 0.8,
          "circle-stroke-color": "rgba(255,179,71,.5)",
        },
      });
    }
    if (hasLaunch && !map.getLayer("globe-launch-icon")) {
      map.addLayer({
        id: "globe-launch-icon", type: "symbol", source: "globe-launches",
        layout: {
          "icon-image": "globe-launch",
          "icon-size": ["interpolate", ["linear"], ["zoom"], 1.6, 0.42, 6, 0.58, 11, 0.76],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
    }
    if (!map.getLayer("globe-launch-label")) {
      map.addLayer({
        id: "globe-launch-label", type: "symbol", source: "globe-launches", minzoom: 3.4,
        layout: {
          "text-field": ["get", "name"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 3.4, 9, 8, 11.5],
          "text-offset": [0, 1.5], "text-anchor": "top", "text-optional": true,
        },
        paint: {
          "text-color": "#ffdca6",
          "text-halo-color": "rgba(10,9,6,.92)", "text-halo-width": 1.4,
        },
      });
    }
    applyAirportLayouts();
    applyCameraSources();
    syncCameraCatalog();
  }

  /* ---- airport ground layouts (every field in view) ----------------------
     The map carries the pavement for every airport you can see: taxiways and
     runways as lines, aprons as fills, stands as dots, runway names rotated
     along the pavement, and gate refs once you are close enough to read them.
     Each layout is fetched once, cached, and merged into the single globe-apt
     source, so no airport has to be selected to reveal its ground plan. The
     live traffic layer draws above it, so parked aircraft sit on their stands. */
  function buildAirportLayout(layout, ident) {
    const features = [];
    const runwayLabels = new Map();   // ref -> averaged centre + rotation
    for (const w of (layout && layout.ways) || []) {
      const coords = w.coords || [];
      if (coords.length < 2) continue;
      const kind = w.aeroway;
      if (kind === "apron" || kind === "terminal") {
        const ring = coords.slice();
        const a = ring[0], z = ring[ring.length - 1];
        if (a[0] !== z[0] || a[1] !== z[1]) ring.push(a);
        if (ring.length < 4) continue;
        features.push({
          type: "Feature", properties: { kind, apt: ident },
          geometry: { type: "Polygon", coordinates: [ring] },
        });
      } else if (kind === "runway" || kind === "taxiway" || kind === "taxilane") {
        features.push({
          type: "Feature", properties: { kind, ref: w.ref || "", apt: ident },
          geometry: { type: "LineString", coordinates: coords },
        });
        if (kind === "runway" && w.ref) {
          const [lon1, lat1] = coords[0];
          const [lon2, lat2] = coords[coords.length - 1];
          // MapLibre rotates text clockwise from horizontal; a runway that
          // runs east-west must therefore sit at 0°, not at its 90° bearing.
          let rot = Math.atan2(
            (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180),
            lat2 - lat1,
          ) * 180 / Math.PI - 90;
          while (rot > 90) rot -= 180;
          while (rot < -90) rot += 180;
          // OSM splits some runways into two ways: one label per ref, at the
          // averaged centre, keeps the name readable instead of doubled.
          const cur = runwayLabels.get(w.ref) || { lon: 0, lat: 0, n: 0, rot };
          cur.lon += (lon1 + lon2) / 2;
          cur.lat += (lat1 + lat2) / 2;
          cur.n += 1;
          runwayLabels.set(w.ref, cur);
        }
      }
    }
    for (const [ref, p] of runwayLabels) {
      features.push({
        type: "Feature",
        properties: { kind: "runway-label", label: ref, rot: p.rot, apt: ident },
        geometry: { type: "Point", coordinates: [p.lon / p.n, p.lat / p.n] },
      });
    }
    for (const g of (layout && layout.gates) || []) {
      features.push({
        type: "Feature", properties: { kind: "gate", label: g.ref || "", apt: ident },
        geometry: { type: "Point", coordinates: [g.lon, g.lat] },
      });
    }
    return { type: "FeatureCollection", features };
  }

  function cacheAirportLayout(ident, layout) {
    if (!ident) return;
    layoutCache.delete(ident);            // refresh LRU position
    layoutCache.set(ident, buildAirportLayout(layout, ident));
    while (layoutCache.size > LAYOUT_CACHE_MAX) {
      let victim = null;
      for (const key of layoutCache.keys()) {
        if (!layoutIds.includes(key) && key !== layoutSelected) { victim = key; break; }
      }
      layoutCache.delete(victim || layoutCache.keys().next().value);
    }
  }

  function applyAirportLayouts() {
    if (!map) return;
    const src = map.getSource("globe-apt");
    if (!src) return;
    const ids = layoutIds.slice();
    if (layoutSelected && !ids.includes(layoutSelected) && layoutCache.has(layoutSelected)) {
      ids.push(layoutSelected);   // an explicitly opened field stays drawn if it is still on screen
    }
    const features = [];
    for (const ident of ids) {
      const fc = layoutCache.get(ident);
      if (fc) features.push(...fc.features);
    }
    src.setData(features.length ? { type: "FeatureCollection", features } : emptyFC());
  }

  function showAirportLayout(layout, ident) {
    if (!layout) return;
    layoutSelected = String(ident || "").trim().toUpperCase() || "__selected";
    cacheAirportLayout(layoutSelected, layout);
    applyAirportLayouts();
  }

  // Closing the airport sheet must not erase the automatic layouts: only the
  // explicitly pinned field is dropped, while every field in view stays on.
  function clearAirportLayout() {
    layoutSelected = "";
    applyAirportLayouts();
  }

  function pumpAirportLayouts() {
    while (layoutActive < LAYOUT_FETCH_MAX && layoutQueue.length) {
      const ident = layoutQueue.shift();
      layoutActive++;
      layoutLoading.add(ident);
      const ctl = new AbortController();
      // Overpass can take well over half a minute for a large field, and the
      // backend caches the result. Give it room instead of throwing away the
      // geometry and leaving that airport with runways only.
      const timeout = setTimeout(() => ctl.abort(), 180000);
      fetch(`/api/airport/${encodeURIComponent(ident)}/layout`, { signal: ctl.signal })
        .then(r => r.ok ? r.json() : null)
        .then(layout => {
          if (!layout || !Array.isArray(layout.ways)) throw new Error("no layout");
          layoutFailed.delete(ident);
          cacheAirportLayout(ident, layout);
          if (layoutIds.includes(ident) || ident === layoutSelected) applyAirportLayouts();
        })
        .catch(() => layoutFailed.set(ident, Date.now()))
        .finally(() => {
          clearTimeout(timeout);
          layoutLoading.delete(ident);
          layoutActive--;
          pumpAirportLayouts();
        });
    }
  }

  function requestAirportLayout(ident) {
    ident = String(ident || "").trim().toUpperCase();
    if (!ident || layoutCache.has(ident) || layoutLoading.has(ident) || layoutQueue.includes(ident)) return;
    const failedAt = layoutFailed.get(ident);
    if (failedAt && Date.now() - failedAt < 5 * 60 * 1000) return;
    if (layoutQueue.length > 12) return;     // a fast pan must not build an endless backlog
    layoutQueue.push(ident);
    pumpAirportLayouts();
  }

  function syncAirportLayouts() {
    if (!map) return;
    const z = map.getZoom();
    const ids = [];
    if (z >= LAYOUT_ZOOM) {
      const rank = { large_airport: 0, medium_airport: 1, small_airport: 2 };
      const c = map.getCenter();
      const cap = z >= 11.5 ? 10 : (z >= 10.4 ? 7 : 5);
      const allowSmall = z >= 10.4;
      const candidates = viewAirports
        .filter(r => r && r.ident && rank[r.type] != null
          && (r.type !== "small_airport" || allowSmall))
        .map(r => {
          const dx = ((r.lon - c.lng + 540) % 360) - 180;
          const dy = r.lat - c.lat;
          return { ident: String(r.ident).toUpperCase(), type: r.type,
            d: dx * dx * Math.cos(c.lat * Math.PI / 180) ** 2 + dy * dy };
        })
        .sort((a, b) => rank[a.type] - rank[b.type] || a.d - b.d);
      // One id per field even if the nearby feed repeats a row.
      const seen = new Set();
      for (const row of candidates) {
        if (ids.length >= cap) break;
        if (seen.has(row.ident)) continue;
        seen.add(row.ident);
        ids.push(row.ident);
      }
    }
    layoutIds = ids;
    ids.forEach(requestAirportLayout);
    applyAirportLayouts();           // clear when zoomed out; draw whatever is cached now
  }

  /* ---- airports ---------------------------------------------------------- */
  // Only what is on screen (padded a little) is fetched, largest fields first.
  // Every field also gets a ground layout automatically (see syncAirportLayouts);
  // the badge is just a shortcut into that field's full page.
  function scheduleAirports() {
    clearTimeout(apTimer);
    apTimer = setTimeout(() => syncAirports(false), 280);
  }

  async function syncAirports(force) {
    if (!map) return;
    const src = map.getSource("globe-airports");
    if (!src) return;
    const z = map.getZoom();
    if (z < 5.2) {                       // planet scale: badges would be noise
      if (apKey) { apKey = ""; src.setData(emptyFC()); }
      viewAirports = [];
      syncAirportLayouts();
      return;
    }
    const b = map.getBounds();
    const padLat = (b.getNorth() - b.getSouth()) * 0.2 + 0.1;
    const padLon = (b.getEast() - b.getWest()) * 0.2 + 0.1;
    // The API rejects boxes outside ±180 / across the antimeridian, so trim
    // there — at these zooms that only clips the far edge of the view.
    const box = {
      lamin: Math.max(-89, b.getSouth() - padLat), lamax: Math.min(89, b.getNorth() + padLat),
      lomin: Math.max(-180, b.getWest() - padLon), lomax: Math.min(180, b.getEast() + padLon),
    };
    const key = [box.lamin, box.lamax, box.lomin, box.lomax].map(v => v.toFixed(2)).join(",");
    if (!force && key === apKey) {
      // The box may be the same while the zoom changed (more fields are now
      // eligible for the close-in layout pass). Keep the existing rows.
      syncAirportLayouts();
      return;
    }
    apKey = key;
    const seq = ++apSeq;
    const limit = z < 7 ? 150 : (z < 10 ? 320 : 500);
    const q = new URLSearchParams({
      lamin: box.lamin, lamax: box.lamax, lomin: box.lomin, lomax: box.lomax, limit,
    }).toString();
    let rows = [];
    try {
      rows = await fetch("/api/airports/nearby?" + q).then(r => r.json());
    } catch (e) {
      apKey = "";
      return;
    }
    if (!map || seq !== apSeq) return;   // a newer view already asked
    viewAirports = Array.isArray(rows) ? rows : [];
    syncAirportLayouts();
    const features = viewAirports
      .filter(r => r && r.lat != null && r.lon != null && r.type !== "closed")
      .map(r => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r.lon, r.lat] },
        properties: {
          ident: r.ident, name: r.name || "", type: r.type || "",
          iata: r.iata || "", icao: r.icao || "",
        },
      }));
    const live = map.getSource("globe-airports");
    if (live) live.setData({ type: "FeatureCollection", features });
  }

  /* ---- live data -------------------------------------------------------- */
  function syncFlights() {
    if (!map || !ready) return;
    const src = map.getSource("globe-flights");
    if (src) src.setData(flightFeatures());
  }

  function syncTrack() {
    if (!map || !ready) return;
    const icao = App.data.selected;
    const pts = icao ? trackPoints(icao) : [];
    const line = map.getSource("globe-track");
    const dots = map.getSource("globe-track-dots");
    // The line runs from the departure airport; the dots stay on real samples.
    if (line) line.setData(trackFeature(icao ? trackLinePoints(icao) : []));
    if (dots) dots.setData(trackDots(pts));
    if (map.getLayer("globe-selected")) {
      map.setFilter("globe-selected", ["==", ["get", "icao"], String(icao || "")]);
    }
  }

  /* ---- weather radar + hazard polygons ---------------------------------- */
  function weatherBefore() {
    return ["globe-tfr-line", "globe-sua-fill", "globe-airport-icon", "globe-halo"]
      .find(id => map && map.getLayer(id));
  }

  function applyWeather() {
    if (!map || !ready) return;
    const on = !App.settings || App.settings.get("showWeather") === true;
    for (const id of WEATHER_LAYERS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    }
    const btn = document.getElementById("mapWeatherToggle");
    if (btn) {
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
    const legend = document.getElementById("weatherLegend");
    if (legend) legend.classList.toggle("hidden", !on);
  }

  function syncWeather() {
    if (!map || !ready) {
      applyWeather();
      return;
    }
    const tiles = (App.weather && App.weather.radarTiles) ? App.weather.radarTiles() : [];
    if (tiles.length) {
      if (!map.getSource("globe-radar")) {
        try {
          map.addSource("globe-radar", {
            type: "raster", tiles, tileSize: 256, maxzoom: 7,
            attribution: "Weather radar © RainViewer · rainviewer.com",
          });
          map.addLayer({
            id: "globe-radar", type: "raster", source: "globe-radar",
            layout: { visibility: "none" },
            paint: { "raster-opacity": 0.58, "raster-fade-duration": 120 },
          }, weatherBefore());
        } catch (e) { /* style swap in progress */ }
      } else {
        const src = map.getSource("globe-radar");
        if (typeof src.setTiles === "function") {
          try { src.setTiles(tiles); } catch (e) { /* style swap in progress */ }
        }
      }
    }
    const wx = map.getSource("globe-wx");
    if (wx && App.weather && App.weather.advisoryFeatures) {
      wx.setData(App.weather.advisoryFeatures());
    }
    applyWeather();
  }

  async function loadAirspace() {
    if (airspace.loaded) return;
    airspace.loaded = true;
    try { airspace.tfr = await fetch("/api/airspace/tfr").then(r => r.json()); } catch (e) { /* ignore */ }
    try { airspace.sua = await fetch("/api/airspace/sua").then(r => r.json()); } catch (e) { /* ignore */ }
    syncAirspace();
  }

  function syncAirspace() {
    if (!map || !ready) return;
    const tfr = map.getSource("globe-tfr"), sua = map.getSource("globe-sua");
    if (tfr && airspace.tfr) tfr.setData(airspace.tfr);
    if (sua && airspace.sua) sua.setData(airspace.sua);
    applyAirspace();
  }

  function applyAirspace() {
    if (!map || !App.settings) return;
    const S = App.settings;
    const setVis = (prefix, on) => {
      ["-line", "-outline", "-fill"].forEach(suffix => {
        const id = prefix + suffix;
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
      });
    };
    setVis("globe-tfr", S.get("showTfr") !== false);
    setVis("globe-sua", S.get("showSua") === true);
  }

  /* ---- interaction ------------------------------------------------------ */
  function markerLayers() {
    return MARKER_LAYERS.filter(id => map && map.getLayer(id));
  }

  function onMapClick(e) {
    if (!map) return;
    // Launch pads are the largest badge on the globe, so they answer first:
    // clicking one opens that mission's sheet, not the field underneath it.
    const padLayers = LAUNCH_LAYERS.filter(id => map.getLayer(id));
    const padHit = padLayers.length ? map.queryRenderedFeatures(e.point, { layers: padLayers })[0] : null;
    if (padHit && padHit.properties && padHit.properties.id && App.radar && App.radar.selectLaunch) {
      const row = ((App.launches && App.launches.launches) || [])
        .find(x => String(x.id) === String(padHit.properties.id));
      if (row) { App.radar.selectLaunch(row); return; }
    }
    // Orbital objects sit above the aviation layers; clicking one opens its
    // orbit card instead of selecting the ground below it.
    const sat = map.queryRenderedFeatures(e.point, {
      layers: SAT_LAYERS.filter(id => map.getLayer(id)),
    })[0];
    if (sat && sat.properties && sat.properties.name) {
      const s = (App.space ? App.space.satellites : []).find(x => String(x.id) === String(sat.properties.id));
      if (s && App.radar && App.radar.selectSatellite) { App.radar.selectSatellite(s); return; }
    }
    // Camera badges first: at an airport they can sit under a parked aircraft,
    // and a tap on the camera icon should open the lens, not the aeroplane.
    const camLayers = CAMERA_LAYERS.filter(id => map.getLayer(id));
    const camHit = camLayers.length
      ? map.queryRenderedFeatures(e.point, { layers: camLayers })[0]
      : null;
    if (camHit && camHit.properties && camHit.properties.ident && App.radar && App.radar.selectAirport) {
      App.radar.selectAirport(camHit.properties.ident, camHit.properties.camera);
      return;
    }
    const layers = markerLayers();
    const hit = layers.length ? map.queryRenderedFeatures(e.point, { layers })[0] : null;
    if (hit && hit.properties && hit.properties.icao) {
      App.data.select(hit.properties.icao);
      if (mode3d) { follow3d = true; lastSeen3d = Date.now(); lastJump3d = 0; update3dUi(); return; }
      const [lon, lat] = hit.geometry.coordinates;
      map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 6), duration: 600 });
      return;
    }
    // Airspace below the traffic: clicking a restriction opens its details.
    const area = map.queryRenderedFeatures(e.point, {
      layers: ["globe-tfr-line", "globe-sua-fill"].filter(id => map.getLayer(id)),
    })[0];
    // Airport badges open the radar's airport sheet; the sheet links on to the
    // full dashboard (/airport/KATL). The hit box is padded a few pixels — the
    // badge is deliberately tiny.
    const pt = e.point, pad = 9;
    const apt = map.queryRenderedFeatures(
      [[pt.x - pad, pt.y - pad], [pt.x + pad, pt.y + pad]],
      { layers: AIRPORT_LAYERS.filter(id => map.getLayer(id)) },
    )[0];
    // An airport badge opens the field in the radar's own sheet, exactly like
    // a contact: details, today's movements, departures and gates. The sheet
    // links on to the full airport dashboard.
    if (apt && apt.properties && apt.properties.ident && App.radar && App.radar.selectAirport) {
      App.radar.selectAirport(apt.properties.ident);
      return;
    }
    if (area && area.properties && App.radar && App.radar.showAirspacePanel) {
      App.data.clearSelection();
      App.radar.showAirspacePanel(area.properties);
      return;
    }
    // Clicking empty map closes whatever the sheet was showing.
    if (App.radar && App.radar.clearSatellite) App.radar.clearSatellite();
    if (App.radar && App.radar.clearLaunch) App.radar.clearLaunch();
    if (App.radar && App.radar.clearAirport) App.radar.clearAirport();
    App.data.clearSelection();
  }

  function onHover(e) {
    if (!map) return;
    const layers = markerLayers().concat(
      AIRPORT_LAYERS.filter(id => map.getLayer(id)),
      CAMERA_LAYERS.filter(id => map.getLayer(id)),
      SAT_LAYERS.filter(id => map.getLayer(id)),
      LAUNCH_LAYERS.filter(id => map.getLayer(id)),
      ["globe-tfr-line", "globe-sua-fill"].filter(id => map.getLayer(id)));
    const hit = layers.length ? map.queryRenderedFeatures(e.point, { layers })[0] : null;
    map.getCanvas().style.cursor = hit ? "pointer" : "";
  }

  /* ---- basemap / camera ------------------------------------------------- */
  function setBasemap(key) {
    if (!map || !key) return;
    if (key === basemap && ready) return;   // already showing it
    basemap = key;
    pendingCam = {
      center: map.getCenter(), zoom: map.getZoom(),
      pitch: map.getPitch(), bearing: map.getBearing(),
    };
    ready = false;
    map.setStyle(styleFor(key), { diff: false });
  }

  /* ---- tracking mode -----------------------------------------------------
     The camera rides the selected contact: every frame it recentres on the
     plane's dead-reckoned position at a close zoom, so the map travels with
     it instead of jumping once per poll. Dragging the map hands control back. */
  const TRACK_ZOOM = 11;
  let tracking = false, trackRaf = null, trackEaseUntil = 0;
  let lastTrackJump = 0, lastRegionKick = 0, lastMarkerSync = 0, lastSeen = 0;
  // 3D tracking state (three.js custom layer + chase camera)
  // Close chase camera, like the 3D view in flight-tracking apps. The model
  // sits at a fixed visual height above the map so it stays in frame at any
  // real flight level; the HUD shows the true altitude.
  const TRACK3D_ZOOM = 16.0, TRACK3D_PITCH = 60, TRACK3D_VISUAL_ALT = 70;
  let mode3d = false, follow3d = false, raf3d = null, bearing3d = 0;
  let lastJump3d = 0, lastSync3d = 0, lastRegion3d = 0, lastHud3d = 0, lastSeen3d = 0;
  let layer3d = null, module3d = null, layer3dLoading = null;

  function planeLngLat(a) {
    const [lat, lon] = reckon(a);
    return [lon, lat];
  }

  function trackLoop() {
    if (!tracking || !map) { trackRaf = null; return; }
    const icao = App.data.selected;
    const a = icao ? App.data.byIcao.get(icao) : null;
    const now = Date.now();
    if (a) lastSeen = now;
    // The contact left the feed (out of range, or landed): stop chasing it.
    else if (now - lastSeen > 20000) { stopTracking(); return; }
    if (a && now > trackEaseUntil && now - lastTrackJump > 50) {
      lastTrackJump = now;
      map.jumpTo({
        center: planeLngLat(a),
        zoom: Math.max(map.getZoom(), TRACK_ZOOM),
      });
      // The camera glides on dead reckoning, so the marker has to keep up with
      // it between polls or the plane drifts off-centre on screen.
      const syncEvery = App.data.aircraft.length > 1500 ? 2000 : 500;
      if (now - lastMarkerSync > syncEvery) { lastMarkerSync = now; refreshTraffic(); }
      // Keep the fetched rectangle centred on the aircraft as it travels.
      if (now - lastRegionKick > 3000) { lastRegionKick = now; if (moveCb) moveCb(); }
    }
    trackRaf = requestAnimationFrame(trackLoop);
  }

  /* ---- 3D tracking ------------------------------------------------------
     The selected contact is drawn as a real glTF model by a MapLibre custom
     layer (aircraft3d.js). A chase camera follows from behind and above at a
     fixed pitch, like the 3D view in modern flight-tracking apps. Dragging
     pauses the chase; picking a contact (or RE-CENTER) resumes it. */
  function current3dKey(a) {
    if (!a) return "a320";
    const type = a.type || a.icao_type || a.typecode || "";
    return module3d && module3d.modelForType ? module3d.modelForType(type) : "a320";
  }

  function current3dAircraft() {
    if (!mode3d || !map || !App.data.selected) return null;
    const a = App.data.byIcao.get(App.data.selected);
    if (!a) return null;
    const [lat, lon] = reckon(a);
    return {
      icao: a.icao24,
      lat, lon,
      heading: Number.isFinite(a.true_track) ? Number(a.true_track) : bearing3d,
      altitudeM: a.on_ground ? 0 : TRACK3D_VISUAL_ALT,
      model: current3dKey(a),
    };
  }

  function ensure3dLayer() {
    if (!map || !ready) return Promise.resolve(false);
    if (map.getLayer("skyward-aircraft-3d")) return Promise.resolve(true);
    if (!layer3dLoading) {
      layer3dLoading = import("/js/aircraft3d.js")
        .then(m => { module3d = m; return m; })
        .catch(err => { layer3dLoading = null; throw err; });
    }
    return layer3dLoading.then(() => {
      if (!map || !ready) return false;
      if (!layer3d) layer3d = module3d.createAircraft3dLayer({ getAircraft: current3dAircraft });
      if (!map.getLayer("skyward-aircraft-3d")) {
        try { map.addLayer(layer3d); } catch (e) { return false; }
      }
      return true;
    });
  }

  // In 3D the model replaces the flat icon and ring of the selected contact,
  // and callsign labels are hidden so the close-up view stays readable.
  function apply3dSceneState() {
    if (!map || !ready) return;
    const sel = mode3d ? String(App.data.selected || "") : "";
    const filter = mode3d && sel
      ? ["all", ["has", "icao"], ["!=", ["get", "icao"], sel]]
      : ["has", "icao"];
    try {
      if (map.getLayer("globe-selected")) map.setLayoutProperty("globe-selected", "visibility", mode3d ? "none" : "visible");
      if (map.getLayer("globe-label")) map.setLayoutProperty("globe-label", "visibility", mode3d ? "none" : "visible");
      if (map.getLayer("globe-plane")) map.setFilter("globe-plane", filter);
      if (map.getLayer("globe-halo")) map.setFilter("globe-halo", filter);
    } catch (e) { /* style swap in progress */ }
  }

  function update3dUi() {
    const on = mode3d;
    const a = on && App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
    const hud = document.getElementById("track3dHud");
    const hint = document.getElementById("track3dHint");
    if (hint) hint.classList.toggle("hidden", !(on && !a));
    if (!hud) return;
    hud.classList.toggle("hidden", !a);
    if (!a) return;
    const q = id => document.getElementById(id);
    const alt = altitudeMeters(a);
    const ft = alt != null ? Math.round(alt * 3.28084) : null;
    const kt = a.velocity != null ? Math.round(a.velocity * 1.94384) : null;
    const vs = a.vertical_rate != null ? Math.round(a.vertical_rate * 196.85) : null;
    const key = current3dKey(a);
    const info = module3d && module3d.modelInfo ? module3d.modelInfo(key) : null;
    const set = (id, text) => { const el = q(id); if (el) el.textContent = text; };
    set("t3dCall", (a.callsign || a.icao24 || "").trim().toUpperCase() || "—");
    set("t3dType", [a.origin_country || "AIRCRAFT", a.on_ground ? "ON GROUND" : "IN FLIGHT"].join(" · "));
    set("t3dAlt", ft != null ? `${ft.toLocaleString()} ft` : "—");
    set("t3dSpd", kt != null ? `${kt} kt` : "—");
    set("t3dHdg", a.true_track != null && isFinite(Number(a.true_track)) ? `${Math.round(Number(a.true_track))}°` : "—");
    set("t3dVs", vs != null ? `${vs > 0 ? "+" : ""}${vs.toLocaleString()} fpm` : "—");
    set("t3dModel", `${info ? info.name : "Aircraft"} 3D model · amvlab (CC BY 4.0)`);
    const f = q("t3dFollow");
    if (f) {
      f.textContent = follow3d ? "FOLLOWING" : "RE-CENTER";
      f.classList.toggle("paused", !follow3d);
      f.setAttribute("aria-pressed", follow3d ? "true" : "false");
    }
  }

  function loop3d() {
    raf3d = null;
    if (!mode3d || !map) return;
    const now = Date.now();
    const icao = App.data.selected;
    const a = icao ? App.data.byIcao.get(icao) : null;
    if (a) lastSeen3d = now;
    if (a && follow3d && now - lastJump3d > 50) {
      lastJump3d = now;
      const [lat, lon] = reckon(a);
      const target = Number.isFinite(a.true_track) ? Number(a.true_track) : bearing3d;
      const diff = ((target - bearing3d + 540) % 360) - 180;
      bearing3d = (bearing3d + diff * 0.14 + 360) % 360;
      map.jumpTo({
        center: [lon, lat],
        zoom: Math.max(map.getZoom(), TRACK3D_ZOOM),
        pitch: TRACK3D_PITCH,
        bearing: bearing3d,
      });
      if (now - lastSync3d > 1000) { lastSync3d = now; refreshTraffic(); }
      if (now - lastRegion3d > 3000) { lastRegion3d = now; if (moveCb) moveCb(); }
    }
    if (now - lastHud3d > 200) { lastHud3d = now; update3dUi(); }
    map.triggerRepaint();
    raf3d = requestAnimationFrame(loop3d);
  }

  async function setMode3d(on) {
    on = !!on;
    if (on === mode3d) {
      if (on && !raf3d && map) raf3d = requestAnimationFrame(loop3d);
      update3dUi();
      return mode3d;
    }
    if (on) {
      if (tracking) {
        setTracking(false);
        document.dispatchEvent(new CustomEvent("globe:tracking", { detail: false }));
      }
      mode3d = true;
      follow3d = true;
      document.body.classList.add("map-3d");
      const a = App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
      if (a && map && ready) {
        const [lat, lon] = reckon(a);
        bearing3d = Number.isFinite(a.true_track) ? Number(a.true_track) : (map.getBearing() || 0);
        map.jumpTo({
          center: [lon, lat],
          zoom: Math.max(map.getZoom(), TRACK3D_ZOOM),
          pitch: TRACK3D_PITCH,
          bearing: bearing3d,
        });
      } else if (map && ready) {
        map.easeTo({ pitch: 55, zoom: Math.max(map.getZoom(), 9.5), duration: 700 });
      }
      apply3dSceneState();
      try { await ensure3dLayer(); apply3dSceneState(); } catch (e) { console.warn("Skyward 3D: layer unavailable", e); }
      if (mode3d && !raf3d && map) raf3d = requestAnimationFrame(loop3d);
      update3dUi();
      document.dispatchEvent(new CustomEvent("globe:3d", { detail: true }));
      return true;
    }
    mode3d = false;
    follow3d = false;
    if (raf3d) cancelAnimationFrame(raf3d);
    raf3d = null;
    if (layer3d && map && map.getLayer("skyward-aircraft-3d")) {
      try { map.removeLayer("skyward-aircraft-3d"); } catch (e) { /* ignore */ }
    }
    apply3dSceneState();
    if (map) { try { map.easeTo({ pitch: 0, bearing: 0, duration: 450 }); } catch (e) { /* ignore */ } }
    document.body.classList.remove("map-3d");
    update3dUi();
    document.dispatchEvent(new CustomEvent("globe:3d", { detail: false }));
    return false;
  }

  // Resume the chase camera after a drag or a tap on RE-CENTER.
  function recenter3d() {
    if (!mode3d) return false;
    follow3d = true;
    lastJump3d = 0;
    const a = App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
    if (a && Number.isFinite(a.true_track)) bearing3d = Number(a.true_track);
    update3dUi();
    return true;
  }

  function centreOnSelected(duration) {
    const a = App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
    if (!a) return false;
    trackEaseUntil = Date.now() + (duration || 900);
    map.easeTo({
      center: planeLngLat(a),
      zoom: Math.max(map.getZoom(), TRACK_ZOOM),
      duration: duration || 900,
    });
    return true;
  }

  function setTracking(on) {
    tracking = !!on;
    if (!map) return tracking;
    if (tracking) {
      lastSeen = Date.now();
      centreOnSelected(900);
      if (!trackRaf) trackRaf = requestAnimationFrame(trackLoop);
    } else {
      if (trackRaf) cancelAnimationFrame(trackRaf);
      trackRaf = null;
      trackEaseUntil = 0;
    }
    return tracking;
  }

  function stopTracking() {
    if (!tracking) return;
    setTracking(false);
    document.dispatchEvent(new CustomEvent("globe:tracking", { detail: false }));
  }

  function resize() {
    if (map) map.resize();
  }
  function flyTo(lat, lon, zoom) {
    if (!map) return;
    const cam = { center: [lon, lat], zoom: zoom || Math.max(map.getZoom(), 7) };
    // A background tab has no animation frames, so a flight would never
    // arrive; jump instead (same rule as airport search).
    if (document.visibilityState === "hidden") map.jumpTo(cam);
    else map.flyTo(Object.assign({ duration: 800 }, cam));
  }

  /* Fly to a field on a specific basemap (the search jumps here on SAT). The
     style switch restores the pre-switch camera when it loads, so the flight
     has to wait for that restore or it gets undone a moment later. */
  function flyToAirport(lat, lon, zoom, key) {
    if (!map) return;
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      const cam = { center: [lon, lat], zoom: zoom || 11.5 };
      // A background tab has no animation frames, so a flight would never
      // arrive; jump instead. Visible tabs get the glide.
      if (document.visibilityState === "hidden") map.jumpTo(cam);
      else map.flyTo(Object.assign({ duration: 900 }, cam));
    };
    const switching = !!(key && key !== basemap);
    if (switching) setBasemap(key);
    if (switching || !ready) {
      // Wait for the layer rebuild and camera restore to finish, then fly.
      map.once("skyward:ready", () => setTimeout(go, 40));
      setTimeout(go, 8000);   // style fetch failed or never settled
    } else {
      go();
    }
  }
  function zoomBy(delta) {
    if (!map) return;
    map.easeTo({ zoom: map.getZoom() + delta, duration: 220 });
  }
  function getBounds() {
    if (!map) return null;
    const b = map.getBounds();
    return { lamin: b.getSouth(), lamax: b.getNorth(), lomin: b.getWest(), lomax: b.getEast() };
  }
  function isReady() { return ready; }

  function refreshTraffic() {
    if (!map || !ready) return;
    syncFlights();
  }

  App.data && App.data.onUpdate && App.data.onUpdate(kind => {
    if (!map || !ready) return;
    if (kind === "aircraft" || kind === "active") { refreshTraffic(); if (mode3d) update3dUi(); }
    if (kind === "select" || kind === "route") {
      syncTrack();
      if (mode3d) {
        const sel = App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
        if (sel) { follow3d = true; lastSeen3d = Date.now(); lastJump3d = 0; }
        apply3dSceneState();
        update3dUi();
      }
      // Picking a different contact while tracking moves the camera with it.
      if (tracking) centreOnSelected(700);
    }
  });

  App.settings && App.settings.onChange && App.settings.onChange(kind => {
    if (kind === "planeColor") refreshPlaneColor();
    if (kind === "showSpace") applySatellites();
  });

  window.addEventListener("skyward:satellites", syncSatellites);
  window.addEventListener("skyward:launches", syncLaunches);
  window.addEventListener("skyward:weather", syncWeather);

  return {
    mount, preload, setBasemap, resize, flyTo, zoomBy, getBounds, loadAirspace, applyAirspace,
    syncWeather, applyWeather, isReady,
    setTracking, centreOnSelected, departureAirport, flyToAirport, focusSatellite, focusPoint, syncSatellites,
    setMode3d, recenter3d,
    syncLaunches,
    showAirportLayout, clearAirportLayout,
    showCameras, clearCameras, focusCamera, syncCameraCatalog,
    get map() { return map; },
    get basemap() { return basemap; },
    get isTracking() { return tracking; },
    get is3d() { return mode3d; },
  };
})();
