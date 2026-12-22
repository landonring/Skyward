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
  // Dusk sky used only while 3D mode is on. MapLibre draws the gradient and
  // the horizon haze in WebGL; it is cleared again when 3D is left.
  const SKY_3D = {
    "sky-color": "#2f3338",
    "horizon-color": "#71767c",
    "fog-color": "#0b0d10",
    "sky-horizon-blend": 0.5,
    "horizon-fog-blend": 0.66,
    "fog-ground-blend": 0.1,
    "atmosphere-blend": 0.5,
  };
  // MapLibre rejects null in setSky(), so 2D clears the sky with an invisible
  // spec instead of throwing a validation error on every 3D exit.
  const SKY_NONE = {
    "sky-color": "#000000",
    "horizon-color": "#000000",
    "fog-color": "#000000",
    "sky-horizon-blend": 0,
    "horizon-fog-blend": 0,
    "fog-ground-blend": 0,
    "atmosphere-blend": 0,
  };
  // Where 3D opens when no flight is selected yet: a busy hub with cached
  // geometry so the first 3D view has terminals, lights and labels.
  const HUB_3D = { center: [-84.4277, 33.6420], zoom: 15.15, pitch: 66, bearing: 28 };
  // Flat 2D layers replaced by the WebGL 3D scene.
  const HIDE_2D_IN_3D = [
    "globe-plane", "globe-halo", "globe-label", "globe-selected",
    "globe-base-taxi", "globe-base-runway-casing", "globe-base-runway",
    "globe-apt-apron", "globe-apt-taxi", "globe-apt-runway-casing", "globe-apt-runway",
    "globe-apt-runway-label", "globe-apt-gates", "globe-apt-gate-label",
    "globe-airport-icon", "globe-airport-label",
    "globe-camera-live", "globe-camera-icon", "globe-track-dots",
  ];
  // Layers that belong to 3D mode only.
  const SHOW_3D_ONLY = [
    "skyward-buildings-3d", "globe-3d-gate-label",
    "globe-3d-airport-icon", "globe-3d-airport-label",
  ];
  const SYMBOL_HIDE_3D = [
    "poi_stadium", "poi_park", "roadname_minor", "roadname_sec",
    "roadname_pri", "roadname_major", "housenumber",
  ];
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
  // White runway badge for the 3D airport labels, closer to a real chart tag.
  const AIRPORT_3D_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24">' +
    '<rect x="2" y="2" width="20" height="20" rx="6" fill="#f4f5f6"/>' +
    '<g stroke="#15181c" stroke-width="2" stroke-linecap="round">' +
    '<path d="M6.6 17.4 17.4 6.6"/><path d="M6.6 6.6 17.4 17.4"/></g>' +
    '<g stroke="#f5b301" stroke-width="1.1" stroke-linecap="round">' +
    '<path d="M6.6 17.4 17.4 6.6"/></g></svg>';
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
  const layoutRaw = new Map();     // ident -> raw layout (ways + gates) for 3D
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
      // Taking the map in hand means you no longer want the 2D camera to chase.
      // In 3D follow, MapLibre's pan/rotate handlers are paused and a drag
      // orbits the camera around the aircraft instead, so follow stays on.
      map.on("dragstart", () => {
        stopTracking();
      });

      // 3D follow look-around: drag orbits the camera around the tracked
      // aircraft; the wheel or a pinch zooms. Only active while following.
      const cvs = map.getCanvas();
      const followOn = () => mode3d && follow3d && !!(App.data && App.data.selected);
      cvs.addEventListener("pointerdown", (e) => {
        if (!followOn() || e.button !== 0) return;
        orbitPointers3d.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try { cvs.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        if (orbitPointers3d.size === 1) {
          orbit3d = { x: e.clientX, y: e.clientY, bearing: bearing3d, pitch: camPitch3d, zoomOff: zoomOffset3d, pinch: 0 };
          cvs.style.cursor = "grabbing";
        } else if (orbitPointers3d.size === 2) {
          const pts = [...orbitPointers3d.values()];
          orbit3d = { pinch: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, zoomOff: zoomOffset3d };
        }
      });
      cvs.addEventListener("pointermove", (e) => {
        if (!orbitPointers3d.has(e.pointerId)) return;
        orbitPointers3d.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (!orbit3d || !followOn()) return;
        if (orbitPointers3d.size === 1 && !orbit3d.pinch) {
          const dx = e.clientX - orbit3d.x, dy = e.clientY - orbit3d.y;
          if (Math.abs(dx) + Math.abs(dy) < 1) return;
          bearing3d = (orbit3d.bearing - dx * 0.32 + 360) % 360;
          camPitch3d = Math.max(12, Math.min(80, orbit3d.pitch + dy * 0.28));
          autoHeading3d = false;
          looking3d = true;
          lastOrbitDrag3d = Date.now();
          applyFollowCamera3d();
        } else if (orbitPointers3d.size === 2) {
          const pts = [...orbitPointers3d.values()];
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
          zoomOffset3d = Math.max(-6, Math.min(4, orbit3d.zoomOff + Math.log2(dist / orbit3d.pinch)));
          looking3d = true;
          lastOrbitDrag3d = Date.now();
          applyFollowCamera3d();
        }
      });
      const endOrbit3d = (e) => {
        if (!orbitPointers3d.has(e.pointerId)) return;
        orbitPointers3d.delete(e.pointerId);
        if (!orbitPointers3d.size) {
          orbit3d = null;
          if (cvs.style.cursor === "grabbing") cvs.style.cursor = "grab";
        } else if (orbitPointers3d.size === 1) {
          const p = [...orbitPointers3d.values()][0];
          orbit3d = { x: p.x, y: p.y, bearing: bearing3d, pitch: camPitch3d, zoomOff: zoomOffset3d, pinch: 0 };
        }
      };
      cvs.addEventListener("pointerup", endOrbit3d);
      cvs.addEventListener("pointercancel", endOrbit3d);
      cvs.addEventListener("wheel", (e) => {
        if (!followOn()) return;
        e.preventDefault();
        zoomOffset3d = Math.max(-6, Math.min(4, zoomOffset3d - e.deltaY * 0.0022));
        looking3d = true;
        applyFollowCamera3d();
      }, { passive: false });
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
    clearBase3dSaved();
    // The 3D layer uses Mercator coordinates, so 3D mode runs on the flat
    // projection at every zoom. 2D keeps the globe.
    map.setProjection({ type: mode3d ? "mercator" : "globe" });
    await addLayers();
    if (!map) return;
    // 3D may have been entered or left while the layers were loading.
    try { map.setProjection({ type: mode3d ? "mercator" : "globe" }); } catch (e) { /* ignore */ }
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

  function airport3dImage() {
    if (!map || map.hasImage("globe-airport-3d")) return Promise.resolve(!!map);
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (!map) return resolve(false);
        try {
          if (!map.hasImage("globe-airport-3d")) map.addImage("globe-airport-3d", img, { pixelRatio: 2 });
          resolve(true);
        } catch (e) { resolve(false); }
      };
      img.onerror = () => resolve(false);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(AIRPORT_3D_SVG);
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
    await airport3dImage();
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
        filter: ["==", ["get", "kind"], "gate-label"],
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
    /* ---- 3D mode layers ------------------------------------------------
       The dark basemap carries building heights in its vector tiles. A
       fill-extrusion layer turns every footprint into a real 3D block, and
       the 3D-only labels draw above the WebGL scene (runway tags, gate
       badges). All of these stay hidden until 3D mode turns on. */
    if (!map.getLayer("skyward-buildings-3d")) {
      if (map.getSource("protomaps")) {
        const height = ["case",
          ["has", "height"], ["get", "height"],
          ["has", "levels"], ["*", ["get", "levels"], 3.1],
          ["match", ["get", "kind_detail"],
            ["house", "detached", "garage", "garages", "shed", "hut", "roof", "greenhouse", "kiosk"], 6,
            ["apartments", "residential", "dormitory"], 13,
            ["commercial", "retail", "office", "hotel", "supermarket", "mall"], 12,
            ["industrial", "warehouse", "hangar"], 11,
            ["school", "university", "college", "hospital", "church", "cathedral"], 12,
            8],
        ];
        map.addLayer({
          id: "skyward-buildings-3d", type: "fill-extrusion", source: "protomaps",
          "source-layer": "buildings", minzoom: 10.5,
          layout: { visibility: "none" },
          paint: {
            "fill-extrusion-color": ["interpolate", ["linear"], height,
              0, "#4b5056", 12, "#5a6067", 30, "#676d75", 70, "#7a818a", 180, "#939aa3"],
            "fill-extrusion-height": height,
            "fill-extrusion-base": ["coalesce", ["get", "min_height"], 0],
            "fill-extrusion-opacity": 0.96,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      } else if (map.getSource("openmaptiles")) {
        const height = ["coalesce", ["get", "render_height"], 8];
        map.addLayer({
          id: "skyward-buildings-3d", type: "fill-extrusion", source: "openmaptiles",
          "source-layer": "building", minzoom: 10.5,
          layout: { visibility: "none" },
          paint: {
            "fill-extrusion-color": ["interpolate", ["linear"], height,
              0, "#4b5056", 12, "#5a6067", 30, "#676d75", 70, "#7a818a", 180, "#939aa3"],
            "fill-extrusion-height": height,
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-opacity": 0.96,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }
    }
    if (!map.getLayer("globe-3d-gate-label")) {
      map.addLayer({
        id: "globe-3d-gate-label", type: "symbol", source: "globe-apt", minzoom: 14.4,
        filter: ["==", ["get", "kind"], "gate-label"],
        layout: {
          visibility: "none",
          "text-field": ["get", "label"],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 14.4, 8.8, 16, 11, 17.5, 12.5],
          "text-padding": 5,
          "text-optional": true,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#161204",
          "text-halo-color": "#f5b301",
          "text-halo-width": 2.5,
          "text-halo-blur": 0,
        },
      });
    }
    if (!map.getLayer("globe-3d-airport-icon")) {
      map.addLayer({
        id: "globe-3d-airport-icon", type: "symbol", source: "globe-airports", minzoom: 10.5,
        filter: ["==", ["get", "type"], "large_airport"],
        layout: {
          visibility: "none",
          "icon-image": "globe-airport-3d",
          "icon-size": ["interpolate", ["linear"], ["zoom"], 10.5, 0.78, 15, 0.94, 17, 1.05],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
    }
    if (!map.getLayer("globe-3d-airport-label")) {
      map.addLayer({
        id: "globe-3d-airport-label", type: "symbol", source: "globe-airports", minzoom: 10.5,
        filter: ["==", ["get", "type"], "large_airport"],
        layout: {
          visibility: "none",
          "text-field": ["format",
            ["get", "name"], { "font-scale": 1.0 },
            "\n", {},
            ["case", ["!=", ["get", "iata"], ""], ["get", "iata"], ["get", "ident"]], { "font-scale": 0.92 },
          ],
          "text-font": labelFont(),
          "text-size": ["interpolate", ["linear"], ["zoom"], 10.5, 10, 15, 12, 17, 13.5],
          "text-max-width": 15,
          "text-line-height": 1.05,
          "text-offset": [0, 1.15],
          "text-anchor": "top",
          "text-optional": true,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
          "text-padding": 2,
        },
        paint: {
          "text-color": "#f2f4f7",
          "text-halo-color": "rgba(5,7,10,.94)",
          "text-halo-width": 1.7,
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
    // Dots include parking positions, but labels must not double up: give
    // each stand ref one badge, preferring the terminal gate node and falling
    // back to the parking position for remote stands that have no gate node.
    const gatePts = [];
    for (const g of (layout && layout.gates) || []) {
      if (!g || !isFinite(g.lon) || !isFinite(g.lat)) continue;
      features.push({
        type: "Feature", properties: { kind: "gate", label: "", apt: ident },
        geometry: { type: "Point", coordinates: [g.lon, g.lat] },
      });
      const ref = String(g.ref || "").trim();
      if (ref) gatePts.push({ g, ref, atGate: String(g.kind || "gate") === "gate" });
    }
    const seenRefs = new Set();
    for (const pass of [true, false]) {
      for (const p of gatePts) {
        if (p.atGate !== pass) continue;
        const key = p.ref.toUpperCase();
        if (seenRefs.has(key)) continue;
        seenRefs.add(key);
        features.push({
          type: "Feature", properties: { kind: "gate-label", label: p.ref, apt: ident },
          geometry: { type: "Point", coordinates: [p.g.lon, p.g.lat] },
        });
      }
    }
    return { type: "FeatureCollection", features };
  }

  function cacheAirportLayout(ident, layout) {
    if (!ident) return;
    layoutCache.delete(ident);            // refresh LRU position
    layoutCache.set(ident, buildAirportLayout(layout, ident));
    layoutRaw.set(String(ident).toUpperCase(), layout);
    while (layoutCache.size > LAYOUT_CACHE_MAX) {
      let victim = null;
      for (const key of layoutCache.keys()) {
        if (!layoutIds.includes(key) && key !== layoutSelected) { victim = key; break; }
      }
      const drop = victim || layoutCache.keys().next().value;
      layoutCache.delete(drop);
      layoutRaw.delete(String(drop).toUpperCase());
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
      const cap = mode3d ? 8 : (z >= 11.5 ? 10 : (z >= 10.4 ? 7 : 5));
      const allowSmall = z >= 10.4;
      // In 3D only major fields get the full geometric layout unless no major
      // field is in view: a live Overpass query for a small field would hold
      // up the hub the camera is actually over, so small strips are only a
      // fallback (two nearest) when the view has nothing larger.
      const hasMajor = viewAirports.some(r => r && (r.type === "large_airport" || r.type === "medium_airport"));
      const wantSmall = allowSmall && (!mode3d || !hasMajor);
      const smallCap = mode3d ? 2 : Infinity;
      const candidates = viewAirports
        .filter(r => r && r.ident && rank[r.type] != null
          && (r.type !== "small_airport" || wantSmall))
        .map(r => {
          const dx = ((r.lon - c.lng + 540) % 360) - 180;
          const dy = r.lat - c.lat;
          return { ident: String(r.ident).toUpperCase(), type: r.type,
            d: dx * dx * Math.cos(c.lat * Math.PI / 180) ** 2 + dy * dy };
        })
        .sort((a, b) => rank[a.type] - rank[b.type] || a.d - b.d);
      // One id per field even if the nearby feed repeats a row.
      const seen = new Set();
      let smallN = 0;
      for (const row of candidates) {
        if (ids.length >= cap) break;
        if (seen.has(row.ident)) continue;
        if (mode3d && row.type === "small_airport") {
          if (smallN >= smallCap) continue;
          smallN++;
        }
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
    // Coalesce a burst of camera moves, but never starve the refresh: a
    // follow camera that jumps every few frames must still load the fields
    // it is flying over.
    if (apTimer) return;
    apTimer = setTimeout(() => { apTimer = null; syncAirports(false); }, 280);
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

  /* Hit-test the 3D scene: first the aircraft rendered by the WebGL layer,
     then the airport label/runway tag drawn above each field. */
  function pick3d(point) {
    if (!mode3d || !map) return null;
    const x = point.x, y = point.y;
    if (layer3d && layer3d.pickAircraft) {
      const icao = layer3d.pickAircraft(x, y);
      if (icao) return { kind: "aircraft", icao };
    }
    let best = null, bestD = 1e9;
    const seen = new Set();
    const rank = { large_airport: 0, medium_airport: 1 };
    for (const r of viewAirports) {
      if (!r || r.lat == null || r.lon == null || rank[r.type] == null) continue;
      const ident = String(r.ident || "").toUpperCase();
      if (!ident || seen.has(ident)) continue;
      seen.add(ident);
      let p;
      try { p = map.project([Number(r.lon), Number(r.lat)]); } catch (e) { continue; }
      const dx = p.x - x, dy = p.y - y;
      const big = r.type === "large_airport";
      const hit = big
        ? (dx > -70 && dx < 70 && dy > -22 && dy < 46)
        : Math.hypot(dx, dy) < 28;
      if (!hit) continue;
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = ident; }
    }
    return best ? { kind: "airport", ident: best } : null;
  }

  function onMapClick(e) {
    if (!map) return;
    if (mode3d && Date.now() - lastOrbitDrag3d < 300) return;   // end of a look-around drag
    if (mode3d) {
      const hit = pick3d(e.point);
      if (hit && hit.kind === "aircraft") {
        // The select event resets the chase camera for the new aircraft.
        if (App.data.select) App.data.select(hit.icao);
        return;
      }
      if (hit && hit.kind === "airport") {
        if (App.radar && App.radar.selectAirport) App.radar.selectAirport(hit.ident);
        return;
      }
    }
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
    if (mode3d) {
      const hit = pick3d(e.point);
      const follow = follow3d && !!App.data.selected;
      map.getCanvas().style.cursor = hit ? "pointer" : (orbitPointers3d.size ? "grabbing" : (follow ? "grab" : ""));
      return;
    }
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
  // Close chase camera, like the 3D view in flight-tracking apps. In 3D
  // tracking the aircraft is drawn at its real altitude above the ground
  // (wheels on the pavement when it is on the ground) and the camera pulls
  // back to keep it in frame. Higher pitch shows the horizon and sky.
  const TRACK3D_ZOOM = 16.65, TRACK3D_PITCH = 76, TRACK3D_VISUAL_ALT = 52;
  const GROUND_Y_3D = 1.38;  // wheels sit just above the highest 3D pavement slab
  const HERO_BOOST_3D = 1.9; // tracked model scale at ground level; grows as the camera pulls back
  const TRAFFIC_CAP_3D = 125; // compressed ceiling for untracked traffic
  const TRACK3D_CAM_K = 2.2;  // camera distance per metre of tracked altitude
  const TRACK3D_MIN_ZOOM = 8.5, TRACK3D_MAX_ZOOM = 18.5;
  const TRACK3D_MAX_TRAFFIC = 32, TRACK3D_TRAFFIC_KM = 22;
  let mode3d = false, follow3d = false, raf3d = null, bearing3d = 0, sel3dLast = null;
  let camPitch3d = TRACK3D_PITCH, zoomOffset3d = 0, autoHeading3d = true, looking3d = false;
  let heroAlt3d = GROUND_Y_3D, heroAltInit3d = false, heroBoost3d = HERO_BOOST_3D;
  let followCtl3d = false, orbit3d = null, lastOrbitDrag3d = 0;
  const orbitPointers3d = new Map();
  let lastJump3d = 0, lastSync3d = 0, lastRegion3d = 0, lastHud3d = 0, lastSeen3d = 0;
  let layer3d = null, module3d = null, layer3dLoading = null;
  let pre3dBasemap = null, restoreTimer3d = null;
  let traffic3dCache = null, traffic3dAt = 0;

  /* ---- 3D basemap tuning ------------------------------------------------
     While 3D mode is on, the dark Carto basemap is pushed to a neutral dusk
     palette (near-black ground and water, charcoal roads) so the extruded
     buildings and airport lights carry the scene. Every changed paint or
     layout value is saved once and restored when 3D mode ends. */
  const base3dSaved = new Map();
  let base3dApplied = false;
  function clearBase3dSaved() { base3dSaved.clear(); base3dApplied = false; }
  function saveBase3d(kind, id, prop) {
    const key = kind + "|" + id + "|" + prop;
    if (base3dSaved.has(key) || !map || !map.getLayer(id)) return;
    try {
      const value = kind === "paint" ? map.getPaintProperty(id, prop) : map.getLayoutProperty(id, prop);
      base3dSaved.set(key, { kind, id, prop, value: value == null ? null : value });
    } catch (e) { /* style swap in progress */ }
  }
  function setBase3dPaint(id, prop, value) {
    if (!map || !map.getLayer(id)) return;
    saveBase3d("paint", id, prop);
    try { map.setPaintProperty(id, prop, value); } catch (e) { /* ignore */ }
  }
  function setBase3dLayout(id, prop, value) {
    if (!map || !map.getLayer(id)) return;
    saveBase3d("layout", id, prop);
    try { map.setLayoutProperty(id, prop, value); } catch (e) { /* ignore */ }
  }
  function restoreBase3d() {
    if (!map) return;
    for (const rec of base3dSaved.values()) {
      try {
        if (rec.kind === "paint") map.setPaintProperty(rec.id, rec.prop, rec.value);
        else map.setLayoutProperty(rec.id, rec.prop, rec.value);
      } catch (e) { /* layer gone with a style swap */ }
    }
    base3dSaved.clear();
    base3dApplied = false;
  }

  function apply3dBasemap(on) {
    if (!map) return;
    try { if (map.setSky) map.setSky(on ? SKY_3D : SKY_NONE); } catch (e) { /* sky unsupported */ }
    if (!on) { restoreBase3d(); return; }
    if (base3dApplied) return;
    if (basemap !== "dark") { restoreBase3d(); return; }
    setBase3dPaint("background", "background-color", "#06080a");
    if (map.getLayer("waterway")) setBase3dPaint("waterway", "line-color", "#141b22");
    if (map.getLayer("boundary_county")) setBase3dPaint("boundary_county", "line-color", "#131518");
    if (map.getLayer("boundary_state")) setBase3dPaint("boundary_state", "line-color", "#191b1f");
    let layers = [];
    try { layers = map.getStyle().layers || []; } catch (e) { layers = []; }
    // Flatten every fill layer (landcover, parks, farmland, residential, water)
    // to the same near-black dusk palette so no pale land-use patch survives.
    for (const l of layers) {
      if (l.type !== "fill") continue;
      const id = l.id;
      if (id === "building" || id === "building-top") continue;
      const col = id === "water" || id === "water_shadow" ? "#04060a"
        : (/residential/.test(id) ? "#090b0d" : "#080a0c");
      setBase3dPaint(id, "fill-color", col);
      setBase3dPaint(id, "fill-outline-color", col);
    }
    for (const l of layers) {
      const id = l.id;
      if (l.type !== "line" || !/^(road|bridge|tunnel)_/.test(id)) continue;
      let col = "#15171a";
      if (/case/.test(id)) col = "#0a0b0d";
      else if (/path/.test(id)) col = "#0d0e10";
      else if (/service/.test(id)) col = "#0f1113";
      else if (/mot|trunk/.test(id)) col = "#2b2e33";
      else if (/pri/.test(id)) col = "#23262a";
      else if (/sec/.test(id)) col = "#1b1e21";
      else if (/minor/.test(id)) col = "#16181b";
      else col = "#101214";
      setBase3dPaint(id, "line-color", col);
    }
    for (const id of SYMBOL_HIDE_3D) if (map.getLayer(id)) setBase3dLayout(id, "visibility", "none");
    for (const id of ["building", "building-top", "aeroway-runway", "aeroway-taxiway"]) {
      if (map.getLayer(id)) setBase3dLayout(id, "visibility", "none");
    }
    base3dApplied = true;
  }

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
     or scrolling orbits and zooms the camera around the aircraft; RE-CENTER
     puts the chase camera back behind it. */
  function current3dKey(a) {
    if (!a) return "a320";
    const type = a.type || a.icao_type || a.typecode || "";
    return module3d && module3d.modelForType ? module3d.modelForType(type) : "a320";
  }

  /* Nearest known field elevation in metres. The 3D airport slabs are drawn
     at sea level, so an aircraft's height over the modelled ground is its
     altitude minus the elevation of the field it is over. */
  function fieldElevationM(lat, lon) {
    let best = 0, bestD = 0.75 * 0.75;   // within ~80 km
    const cosLat = Math.cos(lat * Math.PI / 180) || 1;
    for (const r of viewAirports) {
      if (!r || r.lat == null || r.lon == null || r.elevation_ft == null) continue;
      const dLat = r.lat - lat;
      const dLon = ((r.lon - lon + 540) % 360) - 180;
      const d2 = dLat * dLat + dLon * cosLat * dLon * cosLat;
      if (d2 < bestD) { bestD = d2; best = Number(r.elevation_ft) * 0.3048; }
    }
    return isFinite(best) ? best : 0;
  }

  /* The tracked aircraft is drawn at its real height above the ground; on the
     ground its wheels rest on the pavement. */
  function heroTargetAlt3d(a) {
    if (!a) return GROUND_Y_3D;
    if (a.on_ground) return GROUND_Y_3D;
    const alt = altitudeMeters(a);
    if (alt == null) return GROUND_Y_3D + TRACK3D_VISUAL_ALT;
    return Math.max(GROUND_Y_3D, alt - fieldElevationM(a.lat, a.lon));
  }

  function resetFollow3d(a) {
    follow3d = true;
    autoHeading3d = true;
    looking3d = false;
    camPitch3d = TRACK3D_PITCH;
    zoomOffset3d = 0;
    heroAltInit3d = false;
    lastJump3d = 0;
    bearing3d = a && Number.isFinite(Number(a.true_track))
      ? Number(a.true_track)
      : (map ? (map.getBearing() || 0) : 0);
  }

  function setFollowControls3d(on) {
    on = !!on;
    if (!map || followCtl3d === on) return;
    followCtl3d = on;
    const fn = on ? "disable" : "enable";
    for (const h of [map.dragPan, map.dragRotate, map.scrollZoom, map.touchZoomRotate,
      map.doubleClickZoom, map.boxZoom, map.keyboard]) {
      try { if (h && h[fn]) h[fn](); } catch (e) { /* handler missing */ }
    }
    const c = map.getCanvas();
    if (on) {
      // Keep the browser from scrolling or page-zooming on touch: the canvas
      // pointer handlers own drag and pinch while following.
      if (c) c.style.touchAction = "none";
    } else {
      orbitPointers3d.clear();
      orbit3d = null;
      if (c) {
        c.style.touchAction = "";
        if (c.style.cursor === "grabbing") c.style.cursor = "";
      }
    }
  }

  /* Keep the tracked aircraft at the centre of the screen at its real height
     above the ground. MapLibre orbits a ground point, so the centre moves
     behind the aircraft by h·tan(pitch) and the zoom pulls back as it climbs. */
  function applyFollowCamera3d() {
    if (!map || !mode3d) return;
    const a = App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
    if (!a) return;
    const [lat, lon] = reckon(a);
    const h = Math.max(0, heroAlt3d - GROUND_Y_3D);
    const pRad = camPitch3d * Math.PI / 180;
    const cosP = Math.max(0.12, Math.cos(pRad));
    const H = map.getContainer().clientHeight || 800;
    const cosLat = Math.cos(lat * Math.PI / 180) || 1;
    const mpp0 = 40075016.686 * cosLat / (512 * Math.pow(2, TRACK3D_ZOOM));
    const D0 = 1.5 * H * mpp0;
    const need = TRACK3D_CAM_K * (h + 12) / cosP;
    const D = Math.max(D0, need);
    const autoZoom = TRACK3D_ZOOM - Math.log2(D / D0);
    // Do not zoom in past the aircraft while looking around: the camera must
    // stay behind the point on the view ray where the aircraft sits, or the
    // plane would slip behind the camera at altitude.
    const minD = h / cosP + 0.28 * D0;
    const maxOff = Math.min(4, Math.log2(D / minD));
    zoomOffset3d = Math.max(-6, Math.min(zoomOffset3d, maxOff));
    const zoom = Math.max(TRACK3D_MIN_ZOOM, Math.min(TRACK3D_MAX_ZOOM, autoZoom + zoomOffset3d));
    const Dnow = D0 * Math.pow(2, TRACK3D_ZOOM - zoom);
    const L = Math.max(1, Dnow - h / cosP);
    heroBoost3d = HERO_BOOST_3D * Math.max(1, Math.min(48, L / D0));
    const shift = h * Math.tan(pRad);
    const brg = bearing3d * Math.PI / 180;
    // The ray from the camera to the aircraft reaches the ground beyond it,
    // so the look-at point sits ahead of the ground point along the bearing.
    const cLat = lat + (shift * Math.cos(brg)) / 111320;
    const cLon = lon + (shift * Math.sin(brg)) / (111320 * cosLat);
    map.jumpTo({ center: [cLon, cLat], zoom, pitch: camPitch3d, bearing: bearing3d });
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
      altitudeM: heroAltInit3d ? heroAlt3d : heroTargetAlt3d(a),
      boost: heroBoost3d,
      model: current3dKey(a),
    };
  }

  /* Nearby traffic for the 3D scene. Rebuilt about twice a second and cached
     so a busy sky never costs a full scan on every animation frame. */
  function current3dTraffic() {
    if (!mode3d || !map) return [];
    const now = Date.now();
    if (traffic3dCache && now - traffic3dAt < 450) return traffic3dCache;
    traffic3dAt = now;
    const sel = String(App.data.selected || "");
    const filterFn = App.radar && App.radar.passesFilter;
    // Centre the traffic search on the tracked aircraft, not the map centre:
    // at altitude the map centre sits far behind the aircraft.
    let cLat = map.getCenter().lat, cLon = map.getCenter().lng;
    const selRow = sel ? App.data.byIcao.get(sel) : null;
    if (follow3d && selRow) { const p = reckon(selRow); cLat = p[0]; cLon = p[1]; }
    const cosLat = Math.cos(cLat * Math.PI / 180) || 1;
    const maxD2 = Math.pow(TRACK3D_TRAFFIC_KM / 111, 2);
    const rows = [];
    for (const a of App.data.aircraft || []) {
      if (!a || !a.icao24 || a.icao24 === sel) continue;
      if (filterFn && !filterFn(a)) continue;
      if (a.lat == null || a.lon == null) continue;
      const [lat, lon] = reckon(a);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      const dLat = lat - cLat;
      const dLon = ((lon - cLon + 540) % 360) - 180;
      const d2 = dLat * dLat + (dLon * cosLat) * (dLon * cosLat);
      if (d2 > maxD2) continue;
      rows.push({ a, lat, lon, d2 });
    }
    rows.sort((x, y) => x.d2 - y.d2);
    const out = [];
    for (const r of rows) {
      if (out.length >= TRACK3D_MAX_TRAFFIC) break;
      const a = r.a;
      if (!a.icao24) continue;
      let altM;
      if (a.on_ground) altM = GROUND_Y_3D;
      else {
        const trueAlt = altitudeMeters(a);
        if (trueAlt == null) {
          altM = GROUND_Y_3D + TRACK3D_VISUAL_ALT;
        } else {
          const agl = Math.max(0, trueAlt - fieldElevationM(r.lat, r.lon));
          // Low aircraft keep their true height so landings meet the runway;
          // high cruise traffic is compressed so it stays in the hub view.
          altM = GROUND_Y_3D + TRAFFIC_CAP_3D * (1 - Math.exp(-agl / TRAFFIC_CAP_3D));
        }
      }
      out.push({
        icao: a.icao24,
        lat: r.lat, lon: r.lon,
        heading: Number.isFinite(a.true_track) ? Number(a.true_track) : 0,
        altitudeM: altM,
        model: current3dKey(a),
        cs: (a.callsign || "").trim(),
        onGround: !!a.on_ground,
      });
    }
    traffic3dCache = out;
    return out;
  }

  // Raw layouts of every field currently drawn (plus a pinned one) go to the
  // WebGL airport builder. The builder caches geometry per ident.
  function current3dAirports() {
    if (!mode3d) return [];
    const ids = layoutIds.slice();
    if (layoutSelected && !ids.includes(layoutSelected)) ids.push(layoutSelected);
    const out = [];
    for (const id of ids) {
      const raw = layoutRaw.get(String(id).toUpperCase());
      if (raw) out.push(raw);
    }
    return out;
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
      if (!layer3d) {
        layer3d = module3d.createAircraft3dLayer({
          getAircraft: current3dAircraft,
          getTraffic: current3dTraffic,
          getAirports: current3dAirports,
        });
      }
      if (!map.getLayer("skyward-aircraft-3d")) {
        try {
          // Draw below the 3D labels so airport tags and gate badges sit on top.
          const before = map.getLayer("globe-3d-gate-label") ? "globe-3d-gate-label" : undefined;
          map.addLayer(layer3d, before);
        } catch (e) { return false; }
      }
      return true;
    });
  }

  // In 3D every flat map layer for traffic and airports is swapped for the
  // WebGL scene: extruded city blocks, airport geometry, 3D models and the
  // 3D-only labels, sky and edited basemap palette.
  function apply3dSceneState() {
    if (!map || !ready) return;
    for (const id of HIDE_2D_IN_3D) {
      if (map.getLayer(id)) {
        try { map.setLayoutProperty(id, "visibility", mode3d ? "none" : "visible"); } catch (e) { /* ignore */ }
      }
    }
    for (const id of SHOW_3D_ONLY) {
      if (map.getLayer(id)) {
        try { map.setLayoutProperty(id, "visibility", mode3d ? "visible" : "none"); } catch (e) { /* ignore */ }
      }
    }
    apply3dBasemap(mode3d);
    try { map.triggerRepaint(); } catch (e) { /* ignore */ }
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
    set("t3dModel", `${info ? info.name : "Aircraft"} model · amvlab (CC BY 4.0) · © OpenStreetMap`);
    const f = q("t3dFollow");
    if (f) {
      const chase = follow3d && !looking3d;
      f.textContent = chase ? "FOLLOWING" : "RE-CENTER";
      f.classList.toggle("paused", !chase);
      f.setAttribute("aria-pressed", chase ? "true" : "false");
    }
  }

  function loop3d() {
    raf3d = null;
    if (!mode3d || !map) return;
    const now = Date.now();
    const icao = App.data.selected;
    const a = icao ? App.data.byIcao.get(icao) : null;
    if (a) lastSeen3d = now;
    setFollowControls3d(!!(a && follow3d));
    if (a && follow3d) {
      const target = heroTargetAlt3d(a);
      if (!heroAltInit3d) { heroAlt3d = target; heroAltInit3d = true; }
      else heroAlt3d += (target - heroAlt3d) * 0.08;
      if (autoHeading3d) {
        const targetHdg = Number.isFinite(a.true_track) ? Number(a.true_track) : bearing3d;
        const diff = ((targetHdg - bearing3d + 540) % 360) - 180;
        bearing3d = (bearing3d + diff * 0.14 + 360) % 360;
      }
      if (now - lastJump3d > 40) {
        lastJump3d = now;
        applyFollowCamera3d();
        scheduleAirports();
        if (now - lastSync3d > 1000) { lastSync3d = now; refreshTraffic(); }
        if (now - lastRegion3d > 3000) { lastRegion3d = now; if (moveCb) moveCb(); }
      }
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
      // Custom layers get Mercator coordinates only on the flat projection;
      // the globe matrix would displace the 3D scene at low zoom (high planes).
      if (map && ready) { try { map.setProjection({ type: "mercator" }); } catch (e) { /* ignore */ } }
      traffic3dCache = null;
      if (restoreTimer3d) { clearTimeout(restoreTimer3d); restoreTimer3d = null; }
      // The 3D scene is authored for the dark dusk basemap. Remember the
      // user's basemap so leaving 3D can put it back.
      if (basemap !== "dark") { pre3dBasemap = basemap; setBasemap("dark"); }
      document.body.classList.add("map-3d");
      const a = App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
      sel3dLast = App.data.selected || null;
      if (a && map && ready) {
        resetFollow3d(a);
        heroAlt3d = heroTargetAlt3d(a);
        heroAltInit3d = true;
        applyFollowCamera3d();
      } else if (!a && map && ready) {
        if (map.getZoom() < 12.3) {
          // Not zoomed in on a field yet: open on a real hub so 3D starts
          // with terminals, gate badges, lights and city blocks in view.
          const narrow = (map.getContainer().clientWidth || 1000) < 700;
          map.easeTo({ center: HUB_3D.center, zoom: narrow ? 14.55 : HUB_3D.zoom, pitch: HUB_3D.pitch, bearing: HUB_3D.bearing, duration: 1200 });
        } else {
          map.easeTo({ pitch: 64, duration: 700 });
        }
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
    looking3d = false;
    sel3dLast = null;
    setFollowControls3d(false);
    if (raf3d) cancelAnimationFrame(raf3d);
    raf3d = null;
    if (layer3d && map && map.getLayer("skyward-aircraft-3d")) {
      try { map.removeLayer("skyward-aircraft-3d"); } catch (e) { /* ignore */ }
    }
    if (map && ready) { try { map.setProjection({ type: "globe" }); } catch (e) { /* ignore */ } }
    apply3dSceneState();
    if (map) { try { map.easeTo({ pitch: 0, bearing: 0, duration: 450 }); } catch (e) { /* ignore */ } }
    document.body.classList.remove("map-3d");
    traffic3dCache = null;
    if (map && ready) syncFlights();
    update3dUi();
    document.dispatchEvent(new CustomEvent("globe:3d", { detail: false }));
    const restore = pre3dBasemap;
    if (restore && restore !== basemap) {
      // Wait for the 2D easing to finish so the saved camera has pitch 0.
      // Keep pre3dBasemap until the swap happens: re-entering 3D inside this
      // window cancels the timer and still remembers the user's basemap.
      if (restoreTimer3d) clearTimeout(restoreTimer3d);
      restoreTimer3d = setTimeout(() => {
        restoreTimer3d = null;
        if (!mode3d && basemap === "dark") { pre3dBasemap = null; setBasemap(restore); }
      }, 520);
    } else {
      pre3dBasemap = null;
    }
    return false;
  }

  // Put the camera back behind the aircraft after looking around.
  function recenter3d() {
    if (!mode3d) return false;
    const a = App.data.selected ? App.data.byIcao.get(App.data.selected) : null;
    follow3d = true;
    autoHeading3d = true;
    looking3d = false;
    camPitch3d = TRACK3D_PITCH;
    zoomOffset3d = 0;
    lastJump3d = 0;
    if (a && Number.isFinite(Number(a.true_track))) bearing3d = Number(a.true_track);
    if (a) applyFollowCamera3d();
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
    // In 3D follow the camera is re-applied every frame, so the zoom buttons
    // change the follow zoom offset instead of a MapLibre ease.
    if (mode3d && follow3d && App.data.selected) {
      zoomOffset3d = Math.max(-6, Math.min(4, zoomOffset3d + delta));
      looking3d = true;
      applyFollowCamera3d();
      update3dUi();
      return;
    }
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
    traffic3dCache = null;
    traffic3dAt = 0;
    // In 3D the WebGL scene reads live data directly; the 2D symbol source
    // is hidden and does not need rebuilding until 3D is left.
    if (mode3d) return;
    syncFlights();
  }

  App.data && App.data.onUpdate && App.data.onUpdate(kind => {
    if (!map || !ready) return;
    if (kind === "aircraft" || kind === "active" || kind === "select") {
      traffic3dCache = null;
      traffic3dAt = 0;
    }
    if (kind === "aircraft" || kind === "active") { refreshTraffic(); if (mode3d) update3dUi(); }
    if (kind === "select" || kind === "route") {
      syncTrack();
      if (mode3d) {
        const selId = App.data.selected || null;
        const sel = selId ? App.data.byIcao.get(selId) : null;
        // Route metadata can arrive after the selection while the user is
        // already looking around; only a new selection resets the camera.
        if (selId !== sel3dLast) {
          sel3dLast = selId;
          if (sel) { resetFollow3d(sel); lastSeen3d = Date.now(); }
          else { follow3d = false; looking3d = false; }
        }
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
