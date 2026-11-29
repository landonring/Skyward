"""What is happening in the sky right now: FAA system status + FAA headlines.

Two keyless sources:
  * NAS Status (nasstatus.faa.gov) — live ground delay programs, arrival and
    departure delays, and airport closures, with the FAA's own reason text.
    This is the "everything is grounded" signal: a national ground stop shows
    up here as an advisory.
  * Google News RSS for FAA/ground-stop stories — plain RSS, no key, and it
    picks up the FAA's own releases and the aviation press.

Cached for five minutes; both upstreams are cheap but not free of rate limits.
"""
import re
import time
import xml.etree.ElementTree as ET

import httpx

from . import config

NAS_URL = "https://nasstatus.faa.gov/api/airport-status-information"
NEWS_URL = ("https://news.google.com/rss/search"
            "?q=FAA+OR+%22ground+stop%22+OR+%22ground+stops%22+OR+NAS+airspace"
            "&hl=en-US&gl=US&ceid=US:en")

_TTL = 300.0
_cache = {"at": 0.0, "data": None}
_UA = {"User-Agent": config.USER_AGENT}


def _clean(text, limit=160):
    text = re.sub(r"\s+", " ", (text or "")).strip()
    return text[:limit]


def _advisory_reason(raw):
    """FAA closure text is a NOTAM: pull the human part out of it."""
    raw = _clean(raw, 220)
    # "!FLL 11/137 FLL AD AP CLSD TO DIVERSION ACFT DUE TO CAPACITY CTC ..."
    m = re.search(r"(?:DUE TO|EXC)\s+(.+)", raw, re.I)
    if m:
        return m.group(0)[:160]
    return raw


def parse_nas(xml_text):
    """Turn the NAS XML into a flat list of things a passenger would notice."""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return {"updated": None, "alerts": [], "counts": {}}

    updated = (root.findtext("Update_Time") or "").strip() or None
    alerts = []
    for group in root.findall("Delay_type"):
        name = (group.findtext("Name") or "").strip()
        low = name.lower()

        for gd in group.findall("./Ground_Delay_List/Ground_Delay"):
            alerts.append({
                "kind": "ground_delay",
                "airport": (gd.findtext("ARPT") or "").strip(),
                "reason": _clean(gd.findtext("Reason"), 80),
                "detail": "avg %s · max %s" % (
                    _clean(gd.findtext("Avg"), 24) or "—",
                    _clean(gd.findtext("Max"), 24) or "—"),
            })

        for d in group.findall("./Arrival_Departure_Delay_List/Delay"):
            ad = d.find("Arrival_Departure")
            trend = (ad.findtext("Trend") if ad is not None else "") or ""
            alerts.append({
                "kind": "ground_stop" if "stop" in (d.findtext("Reason") or "").lower() else "delay",
                "airport": (d.findtext("ARPT") or "").strip(),
                "reason": _clean(d.findtext("Reason"), 80),
                "detail": "%s %s–%s%s" % (
                    (ad.get("Type") if ad is not None else "delay"),
                    _clean(ad.findtext("Min") if ad is not None else "", 20) or "—",
                    _clean(ad.findtext("Max") if ad is not None else "", 20) or "—",
                    (", " + trend) if trend else ""),
            })

        for ap in group.findall("./Airport_Closure_List/Airport"):
            alerts.append({
                "kind": "closure",
                "airport": (ap.findtext("ARPT") or "").strip(),
                "reason": _advisory_reason(ap.findtext("Reason")),
                "detail": "%s → %s" % (
                    _clean(ap.findtext("Start"), 32) or "—",
                    _clean(ap.findtext("Reopen"), 32) or "—"),
            })

        # Some feeds publish explicit ground stops under their own group.
        if "ground stop" in low and not group.findall(".//Ground_Delay"):
            for gs in group.iter():
                if gs.tag.lower().endswith("ground_stop") and gs.findtext("ARPT"):
                    alerts.append({
                        "kind": "ground_stop",
                        "airport": (gs.findtext("ARPT") or "").strip(),
                        "reason": _clean(gs.findtext("Reason"), 80),
                        "detail": _clean(gs.findtext("End_Time"), 40),
                    })

    seen = set()
    unique = []
    for a in alerts:
        key = (a["kind"], a["airport"], a["reason"])
        if a["airport"] and key not in seen:
            seen.add(key)
            unique.append(a)

    counts = {}
    for a in unique:
        counts[a["kind"]] = counts.get(a["kind"], 0) + 1
    return {"updated": updated, "alerts": unique, "counts": counts}


def parse_news(xml_text, limit=12):
    items = []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return items
    for item in root.iter("item"):
        title = _clean(item.findtext("title"), 180)
        if not title:
            continue
        src = item.find("source")
        items.append({
            "title": title,
            "link": (item.findtext("link") or "").strip(),
            "published": (item.findtext("pubDate") or "").strip(),
            "source": _clean((src.text if src is not None else ""), 40) or "News",
        })
        if len(items) >= limit:
            break
    return items


def _headline(counts, alerts):
    if counts.get("ground_stop"):
        n = counts["ground_stop"]
        return "%d ground stop%s in effect" % (n, "" if n == 1 else "s")
    parts = []
    if counts.get("ground_delay"):
        parts.append("%d ground delay program%s" % (
            counts["ground_delay"], "" if counts["ground_delay"] == 1 else "s"))
    if counts.get("delay"):
        parts.append("%d airport delay%s" % (counts["delay"], "" if counts["delay"] == 1 else "s"))
    if counts.get("closure"):
        parts.append("%d closure%s" % (counts["closure"], "" if counts["closure"] == 1 else "s"))
    if not parts:
        return "No FAA ground stops, delay programs or closures reported"
    return " · ".join(parts)


async def get(force=False):
    now = time.time()
    if not force and _cache["data"] and now - _cache["at"] < _TTL:
        return _cache["data"]

    nas = {"updated": None, "alerts": [], "counts": {}}
    news = []
    errors = []
    async with httpx.AsyncClient(timeout=20.0, headers=_UA, follow_redirects=True) as c:
        try:
            r = await c.get(NAS_URL)
            r.raise_for_status()
            nas = parse_nas(r.text)
        except Exception as e:  # noqa: BLE001 - one dead feed shouldn't blank the card
            errors.append("NAS status: %s" % (str(e) or type(e).__name__))
        try:
            r = await c.get(NEWS_URL)
            r.raise_for_status()
            news = parse_news(r.text)
        except Exception as e:  # noqa: BLE001
            errors.append("FAA news: %s" % (str(e) or type(e).__name__))

    data = {
        "updated": nas.get("updated"),
        "counts": nas.get("counts") or {},
        "headline": _headline(nas.get("counts") or {}, nas.get("alerts") or []),
        "alerts": nas.get("alerts") or [],
        "news": news,
        "errors": errors,
        "fetched_at": int(now),
    }
    if not errors:
        _cache.update(at=now, data=data)
    elif not _cache["data"]:
        _cache.update(at=now, data=data)
    return _cache["data"] if _cache["data"] else data
