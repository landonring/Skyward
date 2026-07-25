"""OpenSky Network client: token auth, rate-limited state fetching, caching.

A single shared cache is used for the whole server so that many browser refreshes
map to few upstream calls. This is what keeps us inside OpenSky's credit budget
(anonymous ~400/day, authenticated ~4000/day).
"""
import time
import asyncio
import httpx

from . import config

# State-vector array indices per OpenSky docs.
_IDX = {
    "icao24": 0, "callsign": 1, "origin_country": 2, "time_position": 3,
    "last_contact": 4, "longitude": 5, "latitude": 6, "baro_altitude": 7,
    "on_ground": 8, "velocity": 9, "true_track": 10, "vertical_rate": 11,
    "geo_altitude": 13, "squawk": 14, "spi": 15, "category": 17,
}

EMERGENCY_SQUAWKS = {"7500": "Hijack", "7600": "Radio failure", "7700": "General emergency"}


class OpenSkyClient:
    def __init__(self):
        self._token = None
        self._token_expiry = 0.0
        self._lock = asyncio.Lock()

        # Region (viewport) cache.
        self._region = {"time": 0.0, "aircraft": [], "fetched_at": 0.0, "bbox": None, "source": None}
        # Global total + worldwide-emergency cache (shares one upstream call).
        self._global = {"count": None, "fetched_at": 0.0, "emergencies": [], "error": None}

        # Bookkeeping surfaced to the UI.
        self.credits_used = 0
        self.last_error = None
        self.rate_limited_until = 0.0

    # ---- HTTP client ------------------------------------------------------
    def _client(self):
        return httpx.AsyncClient(
            timeout=20.0, headers={"User-Agent": config.USER_AGENT}
        )

    async def _get_token(self):
        if not config.IS_AUTHENTICATED:
            return None
        if self._token and time.time() < self._token_expiry - 60:
            return self._token
        async with self._client() as c:
            r = await c.post(
                config.OPENSKY_TOKEN_URL,
                data={
                    "grant_type": "client_credentials",
                    "client_id": config.OPENSKY_CLIENT_ID,
                    "client_secret": config.OPENSKY_CLIENT_SECRET,
                },
            )
            r.raise_for_status()
            payload = r.json()
            self._token = payload["access_token"]
            self._token_expiry = time.time() + payload.get("expires_in", 1800)
            return self._token

    # ---- credit estimate --------------------------------------------------
    @staticmethod
    def _credit_cost(bbox):
        if not bbox:
            return 4
        lamin, lamax, lomin, lomax = bbox
        area = abs(lamax - lamin) * abs(lomax - lomin)
        if area <= 25:
            return 1
        if area <= 100:
            return 2
        if area <= 400:
            return 3
        return 4

    # ---- parsing ----------------------------------------------------------
    @staticmethod
    def _parse(states):
        out = []
        for s in states or []:
            lon, lat = s[_IDX["longitude"]], s[_IDX["latitude"]]
            if lat is None or lon is None:
                continue
            callsign = (s[_IDX["callsign"]] or "").strip()
            squawk = s[_IDX["squawk"]]
            out.append({
                "icao24": s[_IDX["icao24"]],
                "callsign": callsign,
                "origin_country": s[_IDX["origin_country"]],
                "lon": lon,
                "lat": lat,
                "baro_altitude": s[_IDX["baro_altitude"]],
                "geo_altitude": s[_IDX["geo_altitude"]],
                "on_ground": s[_IDX["on_ground"]],
                "velocity": s[_IDX["velocity"]],          # m/s
                "true_track": s[_IDX["true_track"]],       # deg
                "vertical_rate": s[_IDX["vertical_rate"]],  # m/s
                "squawk": squawk,
                "spi": s[_IDX["spi"]],
                "category": s[_IDX["category"]] if len(s) > 17 else None,
                "emergency": EMERGENCY_SQUAWKS.get(squawk),
            })
        return out

    # ---- region (viewport) fetch -----------------------------------------
    @staticmethod
    def _bbox_same(a, b, tol=0.02):
        if a is None or b is None:
            return a is b
        return all(abs(a[i] - b[i]) <= tol for i in range(4))

    async def get_region(self, bbox, force=False):
        """bbox = (lamin, lamax, lomin, lomax). Serves cached data when the SAME
        area was polled within POLL_INTERVAL; a different area refetches so
        switching regions (radar -> airport) shows the right traffic. Rate-limit
        backoff still returns cached data to protect the credit budget."""
        now = time.time()
        age = now - self._region["fetched_at"]
        same = self._bbox_same(self._region["bbox"], bbox)
        cooling = now < self.rate_limited_until
        if not force and (cooling or (same and age < config.POLL_INTERVAL)):
            return self._region_payload(cached=True)

        async with self._lock:
            # Re-check after acquiring the lock (another request may have fetched).
            now = time.time()
            same = self._bbox_same(self._region["bbox"], bbox)
            if not force and (now < self.rate_limited_until
                              or (same and now - self._region["fetched_at"] < config.POLL_INTERVAL)):
                return self._region_payload(cached=True)

            params = None
            if bbox:
                params = {
                    "lamin": bbox[0], "lamax": bbox[1],
                    "lomin": bbox[2], "lomax": bbox[3],
                }
            self._fetch_state = {"aircraft": None, "source": None, "ts": int(now)}

            async def try_opensky():
                st = self._fetch_state
                if st["aircraft"] is not None or now < self.rate_limited_until:
                    return
                try:
                    data = await self._call_states(params)
                    self.credits_used += self._credit_cost(bbox)
                    st["aircraft"] = self._parse(data.get("states"))
                    st["ts"] = data.get("time", int(now))
                    st["source"] = "OpenSky" if config.IS_AUTHENTICATED else "OpenSky (anon)"
                    self.last_error = None
                except httpx.HTTPStatusError as e:
                    if e.response.status_code == 429:
                        self.rate_limited_until = now + 60
                    self.last_error = "OpenSky %s — using backup source" % getattr(
                        e.response, "status_code", "error")
                except Exception:  # noqa: BLE001
                    self.last_error = "OpenSky unreachable — using backup source"

            async def try_free():
                st = self._fetch_state
                if st["aircraft"] is not None:
                    return
                from . import providers
                res = await providers.fetch(bbox)
                if res:
                    st["aircraft"], st["source"] = res
                    st["ts"] = int(now)
                    self.last_error = None

            # Free networks first for public deploys, else OpenSky first.
            if config.PREFER_FREE_SOURCES:
                await try_free(); await try_opensky()
            else:
                await try_opensky(); await try_free()

            aircraft = self._fetch_state["aircraft"]
            source = self._fetch_state["source"]
            ts = self._fetch_state["ts"]

            if aircraft is not None:
                self._region = {
                    "time": ts, "aircraft": aircraft,
                    "fetched_at": now, "bbox": bbox, "source": source,
                }
            elif not self.last_error:
                self.last_error = "all flight sources unavailable"
        return self._region_payload(cached=False)

    async def _call_states(self, params):
        token = await self._get_token()
        headers = {"Authorization": "Bearer %s" % token} if token else {}
        async with self._client() as c:
            r = await c.get(config.OPENSKY_STATES_URL, params=params, headers=headers)
            r.raise_for_status()
            return r.json()

    def _region_payload(self, cached):
        r = self._region
        return {
            "time": r["time"],
            "aircraft": r["aircraft"],
            "cached": cached,
            "age": round(time.time() - r["fetched_at"], 1) if r["fetched_at"] else None,
            "count": len(r["aircraft"]),
            "source": r.get("source"),
        }

    # ---- global total + worldwide emergencies (one shared upstream call) --
    async def _refresh_global(self):
        now = time.time()
        if (self._global["count"] is not None
                and now - self._global["fetched_at"] < config.GLOBAL_INTERVAL):
            return
        if now < self.rate_limited_until:
            return
        try:
            data = await self._call_states(None)
            self.credits_used += 4
            aircraft = self._parse(data.get("states"))
            self._global = {
                "count": len(aircraft),
                "fetched_at": now,
                "emergencies": [a for a in aircraft if a.get("emergency")],
                "error": None,
            }
        except Exception as e:  # noqa: BLE001 - keep stale value on failure
            self._global["error"] = str(e)

    async def get_global_count(self):
        await self._refresh_global()
        return self._global

    async def get_global_emergencies(self):
        await self._refresh_global()
        return {
            "aircraft": self._global["emergencies"],
            "fetched_at": self._global["fetched_at"],
            "error": self._global["error"],
        }

    # ---- status -----------------------------------------------------------
    def status(self):
        return {
            "authenticated": config.IS_AUTHENTICATED,
            "poll_interval": config.POLL_INTERVAL,
            "credits_used": self.credits_used,
            "credit_budget": 4000 if config.IS_AUTHENTICATED else 400,
            "rate_limited": time.time() < self.rate_limited_until,
            "last_error": self.last_error,
        }


client = OpenSkyClient()
