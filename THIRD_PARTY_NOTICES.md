# Third-party notices

Skyward is licensed under the GNU Affero General Public License, version 3
(AGPL-3.0-only). The work below is included in Skyward or served by the web
app and keeps its own license.

## 3D aircraft models — amvlab (CC BY 4.0)

Files: `frontend/models/a320.glb`, `a350.glb`, `a380.glb`, `b737.glb`,
`b787.glb` (nologo variants).

> Lightweight A320, A350, A380, B737 and B787 models
> Copyright (c) 2026 amvlab.
> Source: https://github.com/amvlab/aircraft-models
> License: Creative Commons Attribution 4.0 International
> (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/

Skyward scales and orients each model at load time to its real length and
shows it in the 3D tracking view. No other changes are made to the models.

The detailed GPLv2-only A320-family models and the GPLv2/GPLv3 FlightGear
models listed in FlightDeck's credits are **not** included: GPLv2-only terms
cannot be combined with the AGPL-3.0 license of this project.

## three.js (MIT)

Files: `frontend/vendor/three/three.module.js`,
`frontend/vendor/three/addons/loaders/GLTFLoader.js`,
`frontend/vendor/three/addons/utils/BufferGeometryUtils.js` (three.js r160).

> Copyright © 2010-2023 three.js authors.
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions: The above copyright
> notice and this permission notice shall be included in all copies or
> substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS",
> WITHOUT WARRANTY OF ANY KIND.
> Source: https://github.com/mrdoob/three.js

## MapLibre GL JS (BSD-3-Clause)

Loaded at runtime for the map. Copyright (c) MapLibre contributors.
Source: https://github.com/maplibre/maplibre-gl-js

## Data sources

See the Data sources section of [README.md](README.md) for OpenSky, adsb.lol,
AviationWeather.gov, FAA, OpenStreetMap, LiveATC, RainViewer, CelesTrak and
other providers.
