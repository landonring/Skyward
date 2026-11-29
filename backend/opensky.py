"""OpenSky Network client: token auth, rate-limited state fetching, caching.

A single shared cache is used for the whole server so that many browser refreshes
map to few upstream calls. This is what keeps us inside OpenSky's credit budget
(anonymous ~400/day, authenticated ~4000/day).
"""
import time
import math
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


def _area(bbox):
    """Approximate size of a box in square degrees (0 for a missing box)."""
    if not bbox:
        return 0.0
    return max(0.0, bbox[1] - bbox[0]) * max(0.0, bbox[3] - bbox[2])


class OpenSkyClient:
    def __init__(self):
        self._token = None
        self._token_expiry = 0.0
        self._lock = asyncio.Lock()
        self._refreshing = None      # background region refresh task
        self._refresh_bbox = None    # area that task is loading
        self._pending_bbox = None    # newest area waiting for a refresh

        # The always-on worldwide picture every client is served from.
        self._live = {"aircraft": {}, "fetched_at": 0.0, "source": None,
                      "opensky_at": 0.0, "auth": True}
        self._live_lock = asyncio.Lock()
        self._world_backup_at = 0.0  # last multi-region worldwide sample

        # Short-lived regional overlay from the free community networks. The
        # worldwide OpenSky sweep keeps the map complete; this refreshes just
        # what is on screen much more often without spending OpenSky credits.
        self._overlay = {
            "bbox": None, "at": 0.0, "attempted": 0.0,
            "source": None, "error": None, "task": None, "pending": None,
        }

        # Region (viewport) cache.
        self._region = {"time": 0.0, "aircraft": [], "fetched_at": 0.0, "bbox": None, "source": None}
        # Global total + worldwide-emergency cache (shares one upstream call).
        self._global = {"count": None, "fetched_at": 0.0, "emergencies": [], "error": None}
        self._global_lock = asyncio.Lock()
        self._global_retry_at = 0.0

        # Worldwide traffic snapshot for the globe's zoomed-out view.
        self._world = {
            "aircraft": None, "fetched_at": 0.0, "time": 0,
            "source": None, "error": None,
        }
        self._world_lock = asyncio.Lock()

        # Bookkeeping surfaced to the UI. OpenSky credits reset daily (UTC).
        self.credits_used = 0
        self._credits_day = time.strftime("%Y-%m-%d", time.gmtime())
        self.last_error = None
        self.rate_limited_until = 0.0

    def _reset_credits_if_needed(self):
        day = time.strftime("%Y-%m-%d", time.gmtime())
        if day != self._credits_day:
            self._credits_day = day
            self.credits_used = 0

    def _add_credits(self, n):
        self._reset_credits_if_needed()
        self.credits_used += n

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
                "time_position": s[_IDX["time_position"]],
                "last_contact": s[_IDX["last_contact"]],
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

    def _region_ttl(self):
        """How long a viewport snapshot stays fresh.

        Community ADS-B sources are free, so their data can refresh quickly;
        OpenSky credits are the scarce resource, so those keep the slower poll
        interval.
        """
        src = self._region.get("source") or ""
        if src.startswith("OpenSky"):
            base = config.POLL_INTERVAL
        else:
            base = min(config.POLL_INTERVAL, config.FREE_SOURCE_INTERVAL)
        # A wide view costs dozens of disc queries and tens of seconds; holding
        # it to the small-view TTL would keep it permanently stale and stop it
        # ever finishing before the next refresh replaced it.
        b = self._region.get("bbox")
        if b:
            area = max(0.0, b[1] - b[0]) * max(0.0, b[3] - b[2])
            if area > 60:
                base = max(base, min(300.0, 20.0 + area / 12.0))
        return base

    async def get_region(self, bbox, force=False):
        """Every aircraft the feeds can see — the whole sky, not a viewport.

        The map is no longer fed per view: a background loop sweeps the planet
        continuously, so panning or zooming never loads anything and no plane
        has to pop in after the fact. `bbox` is accepted so a small visible
        area can get an extra low-latency refresh from the free networks.
        """
        self._schedule_overlay(bbox)
        return self.live_payload()

    # ---- always-on worldwide feed ----------------------------------------
    LIVE_MAX_AGE = 120.0        # forget an airborne position we have not seen for 2 min
    GROUND_MAX_AGE = 900.0      # parked aircraft report positions far less often
    MILITARY_MAX_AGE = 400.0    # the military register refreshes every few minutes
    OVERLAY_TTL = 6.0           # free regional poll floor (protects their rate limits)
    OVERLAY_WIDE_TTL = 30.0     # a tiled wide view costs several requests
    OVERLAY_MAX_RADIUS_NM = 400.0

    @staticmethod
    def _observation_time(a, now):
        """The upstream observation time, not the time we happened to receive it.

        OpenSky reports `time_position`; community feeds report `seen_pos` which
        providers converts to the same field. Falling back to `last_contact`
        keeps contacts whose position timestamp is missing but whose radio
        contact is current. Never trust a future timestamp.
        """
        for key in ("time_position", "last_contact"):
            try:
                value = float(a.get(key))
            except (TypeError, ValueError):
                continue
            if value > 0:
                return min(now, value)
        return now

    def _live_merge(self, rows):
        """Add or replace contacts in the worldwide picture.

        `_seen` is the actual observation time. A plane that only appears in a
        delayed snapshot therefore ages out on schedule instead of looking live
        forever. A newer observation always wins over an older one, so a slow
        OpenSky sweep cannot roll a freshly refreshed regional contact back.

        A sweep is authoritative for the planes it contains, but not for the
        ones it omits: the free regional pass often sees ground traffic OpenSky
        does not. Sweeps therefore merge, and stale rows are removed by age in
        `_live_prune` instead of being erased every minute.
        """
        if not rows:
            return
        now = time.time()
        store = self._live["aircraft"]
        for a in rows:
            icao = a.get("icao24")
            if not icao:
                continue
            observed = self._observation_time(a, now)
            prev = store.get(icao)
            if prev and float(prev.get("_seen") or 0) > observed + 1.0:
                continue
            if prev:
                # A community row has no country/category; keep the useful
                # metadata from the OpenSky row when refreshing it.
                for key, value in prev.items():
                    if key != "_seen" and a.get(key) is None:
                        a[key] = value
                # `emergency` is derived from the current squawk. Do not carry
                # an old 7700 forward onto a row whose new squawk is normal.
                if a.get("squawk") and a.get("squawk") not in ("7500", "7600", "7700"):
                    a["emergency"] = None
            a["_seen"] = observed
            store[icao] = a

    def _live_prune(self, now=None):
        now = now or time.time()
        store = self._live["aircraft"]
        for icao in list(store):
            row = store[icao]
            max_age = (self.GROUND_MAX_AGE if row.get("on_ground") else
                       self.MILITARY_MAX_AGE if row.get("military") else self.LIVE_MAX_AGE)
            if (row.get("_seen") or 0) < now - max_age:
                store.pop(icao, None)

    def live_rows(self, max_age=None):
        """Live contacts with their last-seen stamps, for callers that need to
        tell fresh positions from stale ones (the airport ops counters do)."""
        now = time.time()
        rows = list(self._live["aircraft"].values())
        if max_age is not None:
            rows = [a for a in rows if now - (a.get("_seen") or 0) <= max_age]
        return rows

    def live_payload(self):
        now = time.time()
        aircraft = []
        # Snapshot the values first: the worldwide refresh can replace the
        # dictionary while a request is being serialized.
        for a in list(self._live["aircraft"].values()):
            position_age = max(0.0, now - (a.get("_seen") or 0))
            max_age = (self.GROUND_MAX_AGE if a.get("on_ground") else
                       self.MILITARY_MAX_AGE if a.get("military") else self.LIVE_MAX_AGE)
            if position_age > max_age:
                continue
            row = {k: v for k, v in a.items() if k != "_seen"}
            # Let the client dead-reckon from the actual fix time. Without this
            # every browser treated a delayed position as if it had just been
            # measured, which is what made traffic jump and look stale.
            row["position_age"] = round(position_age, 1)
            aircraft.append(row)
        age = round(now - self._live["fetched_at"], 1) if self._live["fetched_at"] else None
        overlay = None
        if self._overlay.get("source") and self._overlay.get("at"):
            overlay = {
                "source": self._overlay["source"],
                "age": round(max(0.0, now - self._overlay["at"]), 1),
            }
        return {
            "time": int(self._live["fetched_at"] or now),
            "aircraft": aircraft,
            "cached": True,
            "age": age,
            "count": len(aircraft),
            "source": self._live["source"],
            "regional": overlay,
            "world": True,
            # Only "filling" until the very first sweep lands.
            "filling": not aircraft,
        }

    def _overlay_bbox_ok(self, bbox):
        """Only spend one free request on a box that fits one provider disc."""
        if not bbox:
            return False
        mid_lat = (bbox[0] + bbox[1]) / 2.0
        half_lat_nm = (bbox[1] - bbox[0]) / 2.0 * 60.0
        half_lon_nm = (bbox[3] - bbox[2]) / 2.0 * 60.0 * math.cos(math.radians(mid_lat))
        return math.hypot(half_lat_nm, half_lon_nm) <= self.OVERLAY_MAX_RADIUS_NM

    def _schedule_overlay(self, bbox):
        """Queue a fresh regional pass without delaying the current response.

        The worldwide OpenSky picture is necessarily slow; this makes the area
        the user is actually watching refresh every ten seconds from the free
        networks. It is deliberately skipped for wide views (which would need
        dozens of requests) and when the free daily budget is exhausted.
        """
        if not bbox or not config.PREFER_FREE_SOURCES or not self._overlay_bbox_ok(bbox):
            return
        overlay = self._overlay
        now = time.time()
        mid_lat = (bbox[0] + bbox[1]) / 2.0
        half_lat_nm = (bbox[1] - bbox[0]) / 2.0 * 60.0
        half_lon_nm = (bbox[3] - bbox[2]) / 2.0 * 60.0 * math.cos(math.radians(mid_lat))
        radius_nm = math.hypot(half_lat_nm, half_lon_nm)
        min_gap = self.OVERLAY_TTL if radius_nm <= 240.0 else self.OVERLAY_WIDE_TTL
        task = overlay.get("task")
        if task is not None and not task.done():
            # A slow provider call must not swallow the next poll. Remember the
            # latest view and refresh it as soon as this task finishes.
            if now - (overlay.get("attempted") or 0) >= min_gap:
                overlay["pending"] = bbox
            return
        if now - (overlay.get("attempted") or 0) < min_gap:
            return
        from . import providers
        if providers.budget_left() <= 0:
            return
        self._launch_overlay(bbox)

    def _launch_overlay(self, bbox):
        overlay = self._overlay
        overlay["attempted"] = time.time()
        try:
            overlay["task"] = asyncio.create_task(self._refresh_overlay(bbox))
        except RuntimeError:      # tests / shutdown without a running loop
            overlay["task"] = None

    @staticmethod
    def _overlay_fetch_bbox(bbox):
        """Use a 150 nm search area for a regional overlay.

        A tight map view used to ask the community network for only that tiny
        rectangle. The map itself is global, so zooming in made nearby traffic
        (especially helicopters around a city) vanish until the camera moved.
        Keep the provider query at a useful neighbourhood size; the scope still
        applies its own range and the map still clips to its viewport.
        """
        if not bbox:
            return bbox
        mid_lat = (bbox[0] + bbox[1]) / 2.0
        mid_lon = (bbox[2] + bbox[3]) / 2.0
        half_lat = max(0.0, (bbox[1] - bbox[0]) / 2.0) * 60.0
        half_lon = max(0.0, (bbox[3] - bbox[2]) / 2.0) * 60.0 * math.cos(math.radians(mid_lat))
        if math.hypot(half_lat, half_lon) >= 150.0:
            return bbox
        dlat = 150.0 / 60.0
        dlon = 150.0 / (60.0 * max(0.2, math.cos(math.radians(mid_lat))))
        return (
            max(-89.5, mid_lat - dlat), min(89.5, mid_lat + dlat),
            max(-179.5, mid_lon - dlon), min(179.5, mid_lon + dlon),
        )

    @staticmethod
    def _typical_observation(rows, now):
        """Median fix time for the regional snapshot.

        A single freshly updated contact must not make the whole overlay look
        fresh; most ADS-B positions are a few seconds old between transmissions.
        """
        times = []
        for a in rows:
            for key in ("time_position", "last_contact"):
                try:
                    value = float(a.get(key))
                except (TypeError, ValueError):
                    continue
                if 0 < value <= now:
                    times.append(value)
                    break
        if not times:
            return now
        times.sort()
        return times[len(times) // 2]

    async def _refresh_overlay(self, bbox):
        from . import providers
        try:
            # Reuse a very recent disc, but do not use the general 75-second
            # cache: the point of this pass is low latency. If the community
            # hosts are briefly unavailable the provider layer falls back to
            # its last good disc, whose rows keep their real timestamps.
            res = await providers.fetch(
                self._overlay_fetch_bbox(bbox), max_age=5.0, timeout=8.0,
                prefer="adsb.fi",
            )
            if not res:
                self._overlay["error"] = "no regional contacts"
                return
            rows, source = res
            now = time.time()
            # This merge is synchronous and runs on the event loop, so it can
            # publish immediately instead of waiting behind a slow worldwide
            # sweep holding `_live_lock`.
            self._live_merge(rows)
            # The regional overlay is much fresher than the worldwide sweep;
            # feed it to the event detector so a go-around is not missed
            # between two 90-second OpenSky snapshots.
            try:
                from . import events
                events.observe(rows)
            except Exception:  # noqa: BLE001 - alerts must never block the overlay
                pass
            self._live_prune(now)
            self._overlay.update({
                "bbox": bbox, "at": self._typical_observation(rows, now),
                "source": source, "error": None,
            })
        except Exception as e:  # noqa: BLE001 - overlay is an enhancement only
            self._overlay["error"] = str(e)
        finally:
            self._overlay["task"] = None
            pending = self._overlay.pop("pending", None)
            if pending:
                self._launch_overlay(pending)

    async def refresh_live(self):
        """Refresh the worldwide picture once. Never called from a request.

        OpenSky's single worldwide call is preferred (one call, everything);
        when it is rate-limited the free networks are swept region by region
        instead. Returns the source used, or None.
        """
        if self._live_lock.locked():
            return None
        async with self._live_lock:
            now = time.time()
            source = None
            # One OpenSky call covers the whole planet (~12k aircraft), which
            # is the only free way to see everything at once — so it comes
            # first and the disc sweep is only a last resort.
            if now >= self.rate_limited_until and now - self._live["opensky_at"] > 60:
                try:
                    data = await self._call_states(None)
                    aircraft = self._parse(data.get("states"))
                    if aircraft:
                        self._add_credits(4)
                        self._live_merge(aircraft)
                        self._live["opensky_at"] = now
                        self.last_error = None
                        source = "OpenSky · worldwide"
                except Exception as e:  # noqa: BLE001 - fall back to the free nets
                    msg = str(e)
                    if "429" in msg:
                        # Out of the daily/credit window: stop asking for a
                        # while rather than burning the sweep budget too.
                        self.rate_limited_until = now + 300
                    self._global["error"] = msg
            if source is None:
                from . import providers

                if providers.budget_left() <= 0:
                    self._live_prune(now)
                    self._live["fetched_at"] = now
                    return None

                def partial(rows):
                    if rows:
                        self._live["source"] = "adsb.lol · worldwide"
                        self._live["fetched_at"] = time.time()
                    self._live_merge(rows)

                try:
                    res = await providers.fetch_world(on_partial=partial)
                except Exception:  # noqa: BLE001 - keep the last good picture
                    res = None
                if res:
                    self._live_merge(res[0])
                    source = res[1]
            if source:
                self._live["source"] = source
            # The military register is a separate worldwide list; merge it so a
            # sortie nowhere near a civilian route still reaches the map. Its
            # own cache keeps this to one request every few minutes.
            try:
                from . import providers
                mil = await providers.fetch_military()
                if mil:
                    self._live_merge(mil[0])
            except Exception:  # noqa: BLE001 - the register is an enhancement
                pass
            self._live_prune(now)
            self._live["fetched_at"] = now
            # Count ground/air transitions while we have the picture in hand:
            # this is what makes "takeoffs / landings today" real numbers.
            try:
                from . import airportops
                airportops.observe(list(self._live["aircraft"].values()))
            except Exception:  # noqa: BLE001 - counting must never break the feed
                pass
            # Scan the same snapshot for emergencies and possible go-arounds.
            # This is what makes the event log useful even with no browser open.
            try:
                from . import events
                events.observe(list(self._live["aircraft"].values()))
            except Exception:  # noqa: BLE001 - alerts must never break the feed
                pass
            return source

    def _schedule_refresh(self, bbox):
        """One background refresh at a time; the reply already went out.

        Panning quickly queues several areas — keep only the newest so the
        final view is the one that gets loaded."""
        if self._refreshing is not None and not self._refreshing.done():
            running = self._refresh_bbox
            if running and bbox and _area(bbox) * 3.0 < _area(running):
                # Zoomed in while a wide fill was still going: the tight view
                # is what matters now, and it costs a single disc.
                self._pending_bbox = None
                self._refreshing.cancel()
            else:
                self._pending_bbox = bbox
                return
        self._pending_bbox = None
        self._refresh_bbox = bbox
        try:
            self._refreshing = asyncio.create_task(self._refresh_loop(bbox))
        except RuntimeError:      # no running loop (tests / shutdown)
            self._refreshing = None
            self._refresh_bbox = None

    async def _refresh_loop(self, bbox):
        try:
            while bbox:
                self._refresh_bbox = bbox
                try:
                    await self._fetch_region(bbox, False)
                except Exception:  # noqa: BLE001 - a failed refresh must not kill the loop
                    pass
                nxt = self._pending_bbox
                self._pending_bbox = None
                bbox = nxt if (nxt and not self._bbox_same(nxt, bbox)) else None
        finally:
            if self._refresh_bbox is not None and not self._pending_bbox:
                self._refresh_bbox = None
            # A cancelled fill must not leave the UI polling forever.
            if self._region.get("filling"):
                self._region = dict(self._region, filling=False)

    async def _fetch_region(self, bbox, force=False):
        now = time.time()
        async with self._lock:
            # Re-check after acquiring the lock (another request may have fetched).
            now = time.time()
            same = self._bbox_same(self._region["bbox"], bbox)
            if (not force and self._region["fetched_at"] and same
                    and now - self._region["fetched_at"] < self._region_ttl()):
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
                    self._add_credits(self._credit_cost(bbox))
                    st["aircraft"] = self._parse(data.get("states"))
                    st["ts"] = data.get("time", int(now))
                    st["source"] = "OpenSky" if config.IS_AUTHENTICATED else "OpenSky (anon)"
                    self.last_error = None
                except httpx.HTTPStatusError as e:
                    if e.response.status_code == 429:
                        # Back off properly instead of retrying every minute and
                        # keeping the bucket empty. Free sources cover the gap.
                        self.rate_limited_until = now + 300
                    self.last_error = "OpenSky %s — using backup source" % getattr(
                        e.response, "status_code", "error")
                except Exception:  # noqa: BLE001
                    self.last_error = "OpenSky unreachable — using backup source"

            async def try_free():
                st = self._fetch_state
                if st["aircraft"] is not None:
                    return
                from . import providers

                def partial(rows):
                    # Serve the growing grid: each disc that lands replaces the
                    # snapshot, so a zoomed-out view fills rather than popping
                    # in (or staying patchy until the last tile answers).
                    if not rows:
                        return
                    self._region = {
                        "time": int(now), "aircraft": rows,
                        "fetched_at": self._region.get("fetched_at") or now,
                        "bbox": bbox, "source": "adsb.lol (filling…)",
                        "filling": True,
                    }

                res = await providers.fetch(bbox, on_partial=partial)
                if res:
                    st["aircraft"], st["source"] = res
                    st["ts"] = int(now)
                    self.last_error = None

            # A wide view needs dozens of 250 nm disc queries from the free
            # networks — far more than their rate limits allow — so for those
            # OpenSky's single bounding-box call comes first when it still has
            # quota. Tight zoomed-in views stay on the free networks.
            wide = bool(bbox) and ((bbox[1] - bbox[0]) > 12 or (bbox[3] - bbox[2]) > 18)
            if config.PREFER_FREE_SOURCES and not wide:
                await try_free()
                # Only pay for OpenSky when the free networks came back empty.
                if self._fetch_state["aircraft"] is None:
                    await try_opensky()
            else:
                await try_opensky()
                if self._fetch_state["aircraft"] is None:
                    await try_free()

            aircraft = self._fetch_state["aircraft"]
            source = self._fetch_state["source"]
            ts = self._fetch_state["ts"]

            if aircraft is not None:
                self._region = {
                    "time": ts, "aircraft": aircraft,
                    "fetched_at": now, "bbox": bbox, "source": source,
                    "filling": False,
                }
            # A failed refresh keeps the previous snapshot: the map only draws
            # what is inside the current view, and blanking the scope because
            # one upstream call failed is worse than showing slightly old
            # contacts for another second (the client re-polls right away).
            if aircraft is None and not self.last_error:
                self.last_error = "all flight sources unavailable"
        return self._region_payload(cached=False)

    async def _call_states(self, params):
        token = await self._get_token()
        headers = {"Authorization": "Bearer %s" % token} if token else {}
        async with self._client() as c:
            r = await c.get(config.OPENSKY_STATES_URL, params=params, headers=headers)
            if r.status_code == 429 and token:
                # The account's credits are spent; the anonymous pool is a
                # separate bucket and is usually still open. One retry, no
                # token, so the worldwide feed keeps working either way.
                self._token = None
                self._token_expiry = 0.0
                r = await c.get(config.OPENSKY_STATES_URL, params=params)
            r.raise_for_status()
            # Remember which pool paid for that call: the anonymous bucket is 10x
            # smaller, so the live loop has to slow down when we fall back to it.
            self._live["auth"] = bool(token)
            return r.json()

    def _region_payload(self, cached, want_bbox=None):
        r = self._region
        return {
            "time": r["time"],
            "aircraft": r["aircraft"],
            "cached": cached,
            "age": round(time.time() - r["fetched_at"], 1) if r["fetched_at"] else None,
            "count": len(r["aircraft"]),
            "source": r.get("source"),
            # A wide view is dozens of 250 nm discs; while they stream in the
            # client keeps polling so the picture visibly completes. A snapshot
            # taken for a *different* area counts too: it is a placeholder, not
            # the answer, so the client must look again shortly.
            "filling": bool(r.get("filling")) or (
                want_bbox is not None and not self._bbox_same(r.get("bbox"), want_bbox)
            ),
        }

    # ---- global total + worldwide emergencies (one shared upstream call) --
    async def _refresh_global(self):
        now = time.time()
        if (self._global["count"] is not None
                and now - self._global["fetched_at"] < config.GLOBAL_INTERVAL):
            return
        if now < self.rate_limited_until or now < self._global_retry_at:
            return
        async with self._global_lock:
            # Another request may have completed the refresh while we waited.
            now = time.time()
            if (self._global["count"] is not None
                    and now - self._global["fetched_at"] < config.GLOBAL_INTERVAL):
                return
            if now < self.rate_limited_until or now < self._global_retry_at:
                return
            try:
                data = await self._call_states(None)
                self._add_credits(4)
                aircraft = self._parse(data.get("states"))
                self._global = {
                    "count": len(aircraft),
                    "fetched_at": now,
                    "emergencies": [a for a in aircraft if a.get("emergency")],
                    "error": None,
                }
                self._global_retry_at = 0.0
            except Exception as e:  # noqa: BLE001 - keep stale value on failure
                self._global["error"] = str(e)
                # Back off briefly so a broken upstream isn't hammered by
                # every dashboard request.
                self._global_retry_at = now + 60

    # ---- worldwide traffic (globe view) ----------------------------------
    async def get_world(self):
        """The same worldwide picture the map is served (kept for the globe)."""
        return self.live_payload()

    async def _get_world_legacy(self):
        now = time.time()
        if (self._world["aircraft"] is not None
                and now - self._world["fetched_at"] < config.WORLD_INTERVAL):
            return self._world_payload(True)
        if now < self.rate_limited_until:
            await self._world_backup(now)
            return self._world_payload(True)

        async with self._world_lock:
            now = time.time()
            if (self._world["aircraft"] is not None
                    and now - self._world["fetched_at"] < config.WORLD_INTERVAL):
                return self._world_payload(True)
            if now < self.rate_limited_until:
                return self._world_payload(True)
            try:
                data = await self._call_states(None)
                self._add_credits(4)
                aircraft = self._parse(data.get("states"))
                self._world = {
                    "aircraft": aircraft,
                    "fetched_at": now,
                    "time": data.get("time", int(now)),
                    "source": "OpenSky" if config.IS_AUTHENTICATED else "OpenSky (anon)",
                    "error": None,
                }
                self.last_error = None
            except Exception as e:  # noqa: BLE001 - keep the last good snapshot
                self._world["error"] = str(e)
                self.last_error = "worldwide traffic unavailable"
                await self._world_backup(now)
        return self._world_payload(False)

    async def _world_backup(self, now):
        """OpenSky is the only source that answers "everything at once"; when it
        is rate-limited, sample the busiest regions of the planet instead of
        leaving the globe with one region's traffic."""
        if (self._world.get("aircraft")
                and now - self._world["fetched_at"] < config.WORLD_INTERVAL):
            return
        if now - self._world_backup_at < config.WORLD_INTERVAL:
            return
        self._world_backup_at = now
        try:
            from . import providers
            res = await providers.fetch_world()
        except Exception:  # noqa: BLE001
            res = None
        if res and res[0]:
            aircraft, source = res
            self._world = {
                "aircraft": aircraft,
                "fetched_at": time.time(),
                "time": int(time.time()),
                "source": source,
                "error": None,
            }
            self.last_error = None
        else:
            # Nothing came back: retry in a minute rather than waiting a full
            # WORLD_INTERVAL on an empty planet.
            self._world_backup_at = now - config.WORLD_INTERVAL + 60

    def _world_payload(self, cached):
        w = self._world
        aircraft = w["aircraft"] or []
        payload = {
            "time": w["time"] or int(w["fetched_at"]),
            "aircraft": aircraft,
            "cached": cached,
            "age": round(time.time() - w["fetched_at"], 1) if w["fetched_at"] else None,
            "count": len(aircraft),
            "source": w.get("source"),
            "world": True,
            "error": w.get("error"),
        }
        # The worldwide call is the one that gets rate-limited first. Rather than
        # showing an empty planet, fall back to the viewport snapshot we already
        # have (and say so, so the UI can label it as regional).
        if not payload["aircraft"] and self._region.get("aircraft"):
            payload["aircraft"] = self._region["aircraft"]
            payload["count"] = len(self._region["aircraft"])
            payload["source"] = self._region.get("source")
            payload["world"] = False
        return payload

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
        self._reset_credits_if_needed()
        return {
            "authenticated": config.IS_AUTHENTICATED,
            "prefer_free_sources": config.PREFER_FREE_SOURCES,
            "poll_interval": config.POLL_INTERVAL,
            "credits_used": self.credits_used,
            "credit_budget": 4000 if config.IS_AUTHENTICATED else 400,
            "rate_limited": time.time() < self.rate_limited_until,
            "last_error": self.last_error,
        }


client = OpenSkyClient()
