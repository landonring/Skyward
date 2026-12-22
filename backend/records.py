"""Public aircraft records for the detail panel.

Four free, key-less public sources, fetched server-side and cached:

* FAA Aircraft Registry — owner, registration dates, serial, year, category
  and airworthiness date for US N-number registrations (registry.faa.gov).
* NTSB CAROL — accident and incident investigations by registration.
* FAA airworthiness directives — matched to the exact airframe, engine and
  equipment for a US registration through the public FAA AD library, or the
  newest Federal Register final rules that name the type when there is no
  exact match.
* EASA safety publications — the official EASA AD search for non-US
  registrations, filtered to directives that list this type or model.

Every lookup fails on its own: one unavailable source returns
`available: False` while the panel still shows the other answers. Results
are cached in memory so re-opening an aircraft is cheap.
"""
import asyncio
import html as _html
import re
import time
import urllib.parse

import httpx

from . import enrich

_UA = "Skyward/1.0 (+https://skyward.landonringeisen.workers.dev)"
_BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
)

_TTL = 12 * 3600          # good answers change slowly
_FAIL_TTL = 10 * 60       # retry an unavailable source sooner
_MAX_CACHE = 3000
_cache = {}               # key -> (value, ts, ttl)

_ntsb_state = {"id": None, "ts": 0.0}

_FAA_US_RE = re.compile(r"^N[0-9][0-9A-Z]{0,4}$")
_HEX_RE = re.compile(r"^[0-9a-f]{6}$")

_FAA_REGISTRY_URL = "https://registry.faa.gov/AircraftInquiry/Search/NNumberResult"
_NTSB_API = "https://data.ntsb.gov/carol-main-public/api"
_FR_URL = "https://www.federalregister.gov/api/v1/documents.json"
_AD_LIBRARY_URL = "https://api.aerscheduler.com/public/airworthiness-directives"
_EASA_SEARCH_URL = "https://ad.easa.europa.eu/search/"


# ---- small helpers --------------------------------------------------------
def _get_cache(key):
    hit = _cache.get(key)
    if not hit:
        return False, None
    value, ts, ttl = hit
    if time.time() - ts < ttl:
        return True, value
    return False, None


def _put_cache(key, value, ok=True):
    _cache[key] = (value, time.time(), _TTL if ok else _FAIL_TTL)
    if len(_cache) > _MAX_CACHE:
        oldest = sorted(_cache.items(), key=lambda kv: kv[1][1])[:_MAX_CACHE // 4]
        for k, _ in oldest:
            _cache.pop(k, None)


def _strip_tags(value):
    s = re.sub(r"(?is)<[^>]+>", " ", str(value or ""))
    return re.sub(r"\s+", " ", _html.unescape(s)).strip()


def _clean(value):
    """Text from an upstream page/API, or None for empty/'None' values."""
    s = _strip_tags(value)
    if not s or s.lower() in ("none", "n/a", "null", "unknown"):
        return None
    return s


def _titlecase(value):
    if not value:
        return None
    v = value.strip()
    if not v.isupper():
        return v
    small = {"of", "the", "and", "de", "del", "la", "le"}
    words = []
    for i, w in enumerate(v.split()):
        if i and w.lower() in small:
            words.append(w.lower())
        elif "-" in w:
            words.append("-".join(p.capitalize() for p in w.split("-")))
        else:
            words.append(w.capitalize())
    return " ".join(words)


def _int_or_none(value):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _shorten(text, limit=280):
    if not text:
        return None
    s = text.strip()
    if len(s) <= limit:
        return s
    cut = s[:limit].rsplit(" ", 1)[0].rstrip(",;:-")
    return cut + "…"


def _norm_token(value):
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def _designator(model):
    """Normalize a type string ('A319 112' → 'A319-112'), keeping spaces."""
    m = re.sub(r"\s+", " ", str(model or "").strip().upper())
    return re.sub(r"^([A-Z]{1,4}\d{2,4})\s+(\d{1,4}[A-Z]?)$", r"\1-\2", m)


def _make_short(make):
    """The maker as the registers print it, ready for a search term."""
    m = _clean(make)
    if not m:
        return ""
    m = re.sub(r"(?i)^the\s+", "", m).strip()
    upper = m.upper()
    known = {
        "DE HAVILLAND": "De Havilland",
        "DEHAVILLAND": "De Havilland",
        "HAWKER BEECHCRAFT": "Beechcraft",
        "HAWKER BEECHCRAFT CORPORATION": "Beechcraft",
        "TEXTRON AVIATION": "Textron",
        "TEXTRON AVIATION INC": "Textron",
        "MCDONNELL DOUGLAS": "McDonnell Douglas",
        "MD HELICOPTERS": "MD Helicopters",
        "BELL HELICOPTER": "Bell",
        "BELL TEXTRON": "Bell",
        "AIRBUS HELICOPTERS": "Airbus Helicopters",
        "DASSAULT AVIATION": "Dassault",
        "BOMBARDIER INC": "Bombardier",
        "BOMBARDIER INC.": "Bombardier",
        "EMBRAER S.A.": "Embraer",
        "AIRBUS SAS": "Airbus",
        "THE BOEING COMPANY": "Boeing",
        "BOEING COMPANY": "Boeing",
    }
    if upper in known:
        return known[upper]
    first = re.split(r"[\s,]+", m)[0]
    if first.upper() in ("THE", "A") and len(m.split()) > 1:
        first = m.split()[1]
    return first.capitalize() if first.isupper() else first


# ---- FAA Aircraft Registry ------------------------------------------------
def _parse_faa_registry(page):
    """Pull the labelled fields out of the FAA N-number result tables."""
    tables = re.findall(
        r'(?is)<table[^>]*class="devkit-table"[^>]*>(.*?)</table>', page)
    entries = {}
    for table in tables:
        caps = re.findall(
            r'(?is)<caption[^>]*class="devkit-table-title"[^>]*>(.*?)</caption>',
            table)
        # The N-number table carries two title captions: the number, then the
        # section name. The last one is the section.
        section = _strip_tags(caps[-1]).lower() if caps else ""
        for row in re.findall(r"(?is)<tr[^>]*>(.*?)</tr>", table):
            cells = [_strip_tags(td) for td in
                     re.findall(r"(?is)<td[^>]*>(.*?)</td>", row)]
            for i in range(0, len(cells) - 1, 2):
                label, value = cells[i], cells[i + 1]
                if label:
                    entries[(section, label.lower())] = value

    def get(section, label):
        return _clean(entries.get((section, label.lower())))

    desc, owner_tbl, aw = "aircraft description", "registered owner", "airworthiness"
    serial = get(desc, "serial number")
    owner = get(owner_tbl, "name")
    if not serial and not owner:
        return None

    year = get(desc, "mfr year")
    return {
        "owner": owner,
        "owner_city": _titlecase(get(owner_tbl, "city")),
        "owner_state": _titlecase(get(owner_tbl, "state")),
        "owner_country": _titlecase(get(owner_tbl, "country")),
        "owner_type": get(desc, "type registration"),
        "serial": serial,
        "year": _int_or_none(year) if year else None,
        "status": get(desc, "status"),
        "cert_issue": get(desc, "certificate issue date"),
        "cert_expire": get(desc, "expiration date"),
        "type_aircraft": get(desc, "type aircraft"),
        "engine_make": get(aw, "engine manufacturer"),
        "engine_model": get(aw, "engine model"),
        "classification": get(aw, "classification"),
        "category": get(aw, "category"),
        "airworthiness_date": get(aw, "a/w date"),
    }


async def _faa_registry(reg):
    reg = reg.upper()
    key = ("faa", reg)
    hit, value = _get_cache(key)
    if hit:
        return value
    result = {"available": False, "applicable": True, "error": None}
    try:
        async with httpx.AsyncClient(
            timeout=15.0, follow_redirects=True,
            headers={"User-Agent": _BROWSER_UA, "Accept": "text/html"},
        ) as client:
            r = await client.get(_FAA_REGISTRY_URL, params={"NNumbertxt": reg})
        if r.status_code != 200:
            raise RuntimeError("FAA registry HTTP %s" % r.status_code)
        if "NNumberInquiry" in str(r.url) and "error=" in str(r.url):
            # The registry rejected the format — no record to show.
            result["error"] = "No FAA registry record found for this registration."
            _put_cache(key, result, ok=False)
            return result
        if "N-Number Inquiry Results" not in r.text:
            raise RuntimeError("Unexpected FAA registry page")
        fields = _parse_faa_registry(r.text)
        if not fields:
            low = r.text.lower()
            if "aircraft description" in low or "devkit-table" not in low:
                raise RuntimeError("FAA registry layout was not understood")
            result["error"] = (
                "This N-number is reserved; no aircraft is registered to it."
                if "reserved" in low
                else "No FAA registry record found for this registration.")
            _put_cache(key, result, ok=False)
            return result
        result = {"available": True, "applicable": True, "error": None, **fields}
        _put_cache(key, result)
        return result
    except Exception:  # noqa: BLE001 - one missing source must not break the panel
        result["error"] = "FAA registry lookup is unavailable right now."
        _put_cache(key, result, ok=False)
        return result


# ---- NTSB CAROL -----------------------------------------------------------
def _ntsb_rule(name, display, columns, values, operator):
    return {
        "RuleType": "Simple",
        "Values": values,
        "Columns": columns,
        "Operator": operator,
        "overrideColumn": "",
        "selectedOption": {
            "FieldName": name,
            "DisplayText": display,
            "Columns": columns,
            "Selectable": True,
            "InputType": "Text",
            "RuleType": 0,
            "Options": None,
            "TargetCollection": "cases",
            "UnderDevelopment": False,
        },
    }


async def _ntsb_session(client, force=False):
    now = time.time()
    if (not force and _ntsb_state.get("id")
            and now - _ntsb_state.get("ts", 0) < 900):
        return _ntsb_state["id"]
    r = await client.post(_NTSB_API + "/Session/CreateSession")
    r.raise_for_status()
    sid = r.text.strip().strip('"')
    if not sid:
        raise RuntimeError("NTSB session was not created")
    _ntsb_state["id"] = sid
    _ntsb_state["ts"] = now
    return sid


async def _ntsb_cases(reg):
    reg = reg.upper()
    key = ("ntsb", reg)
    hit, value = _get_cache(key)
    if hit:
        return value
    result = {"available": False, "applicable": True, "cases": [], "total": 0,
              "error": "NTSB lookup is unavailable right now."}
    mode_rule = _ntsb_rule("Mode", "Investigation mode", ["Event.Mode"],
                           ["Aviation"], "is")
    reg_rule = _ntsb_rule("RegistrationNumber", "Registration number",
                          ["Aircraft.RegistrationNumber"], [reg], "search engine")
    payload = {
        "ResultSetSize": 10,
        "ResultSetOffset": 0,
        "QueryGroups": [{
            "QueryRules": [mode_rule, reg_rule],
            "AndOr": "and",
            "inLastSearch": False,
            "editedSinceLastSearch": False,
        }],
        "AndOr": "and",
        "SortColumn": "Event.EventDate",
        "SortDescending": True,
        "TargetCollection": "cases",
    }
    try:
        async with httpx.AsyncClient(
            timeout=20.0,
            headers={"User-Agent": _UA, "Accept": "application/json"},
        ) as client:
            sid = await _ntsb_session(client)
            body = dict(payload, SessionId=sid)
            r = await client.post(_NTSB_API + "/Query/Main", json=body)
            if r.status_code != 200:
                # The session may have timed out — open a fresh one and retry.
                sid = await _ntsb_session(client, force=True)
                body = dict(payload, SessionId=sid)
                r = await client.post(_NTSB_API + "/Query/Main", json=body)
            r.raise_for_status()
            data = r.json()

        norm_reg = _norm_token(reg)
        cases = []
        for row in data.get("Results") or []:
            fields = {}
            for f in row.get("Fields") or []:
                vals = f.get("Values") or []
                fields[f.get("FieldName")] = vals[0] if vals else None
            n_number = _clean(fields.get("N#"))
            # The CAROL search engine also matches similar registrations
            # (N545P with N545PH/N545PZ), so keep only the exact N-number.
            if norm_reg and (not n_number or _norm_token(n_number) != norm_reg):
                continue
            cases.append({
                "ntsb_no": _clean(fields.get("NtsbNo")),
                "event_type": _clean(fields.get("EventType")),
                "date": (fields.get("EventDate") or "")[:10] or None,
                "city": _titlecase(_clean(fields.get("City"))),
                "state": _titlecase(_clean(fields.get("State"))),
                "make": _clean(fields.get("VehicleMake")),
                "model": _clean(fields.get("VehicleModel")),
                "highest_injury": _clean(fields.get("HighestInjuryLevel")),
                "status": _clean(fields.get("CompletionStatus")),
                "report_type": (_clean(fields.get("MostRecentReportType"))
                                or _clean(fields.get("ReportType"))),
            })
        cases.sort(key=lambda c: c.get("date") or "", reverse=True)
        result = {"available": True, "applicable": True, "cases": cases[:4],
                  "total": len(cases), "error": None}
        _put_cache(key, result)
        return result
    except Exception:  # noqa: BLE001
        _put_cache(key, result, ok=False)
        return result


# ---- FAA airworthiness directives ----------------------------------------
async def _ad_library_reg(reg):
    """Active ADs matched to one US registration (airframe + engine + equipment)."""
    key = ("aer", reg)
    hit, value = _get_cache(key)
    if hit:
        return value
    result = {"available": False, "applicable": True, "items": [], "total": 0,
              "source": "FAA AD library",
              "error": "FAA directive lookup is unavailable right now."}
    try:
        async with httpx.AsyncClient(
            timeout=15.0, headers={"User-Agent": _UA, "Accept": "application/json"},
        ) as client:
            r = await client.get(
                _AD_LIBRARY_URL + "/registrations/"
                + urllib.parse.quote(reg, safe=""))
        if r.status_code == 404:
            result["error"] = "not_found"
            _put_cache(key, result, ok=False)
            return result
        if r.status_code != 200:
            raise RuntimeError("AD library HTTP %s" % r.status_code)
        data = (r.json() or {}).get("data") or {}
        ac = data.get("aircraft") or {}
        items = []
        groups = ((data.get("ads") or [], None),
                  (data.get("equipment") or [], "equipment"))
        for rows, default_match in groups:
            for row in rows:
                match = row.get("match") or {}
                items.append({
                    "ad_number": _clean(row.get("adNumber")),
                    "title": _clean(row.get("title")),
                    "subject": _clean(row.get("subject")),
                    "date": (row.get("publishedOn") or "")[:10] or None,
                    "effective": (row.get("effectiveOn") or "")[:10] or None,
                    "summary": _shorten(_clean(row.get("requires")), 300),
                    "match": _clean(match.get("on")) or default_match,
                    "url": row.get("url"),
                })
        items = [i for i in items if i.get("ad_number")]
        items.sort(key=lambda i: i.get("date") or "", reverse=True)
        result = {
            "available": True,
            "applicable": True,
            "items": items[:4],
            "total": len(items),
            # Some models (for example the Boeing 737-832) are not mapped to
            # an airframe page in the AD library, so only engine or equipment
            # directives come back. The caller adds family airframe ADs.
            "has_airframe": any(i.get("match") == "airframe" for i in items),
            # The library already knows the maker; it lets the family-level
            # Federal Register fallback work even if the caller sent no maker.
            "make": _clean(ac.get("make")),
            "model": _clean(ac.get("model")),
            "source": "FAA AD library",
            "error": None,
        }
        _put_cache(key, result)
        return result
    except Exception:  # noqa: BLE001
        _put_cache(key, result, ok=False)
        return result


def _fr_terms(make, model):
    """Search terms for the Federal Register, most specific first."""
    mdl = _designator(model)
    maker = _make_short(make)
    terms = []
    seen = set()

    def add(term, token):
        key = term.lower()
        if term and key not in seen:
            seen.add(key)
            terms.append((term, token))

    if not mdl:
        return terms
    if maker:
        add(f"{maker} {mdl}", mdl)
    else:
        add(mdl, mdl)
    if " " in mdl:
        # "177 Cardinal RG" → the designator the registers list is "177".
        first = mdl.split(" ", 1)[0].strip()
        if re.search(r"\d", first):
            add(f"{maker} {first}".strip(), first)
    if "-" in mdl:
        base = mdl.split("-", 1)[0].strip()
        if base:
            add(f"{maker} {base}".strip(), base)
    m = re.match(r"^([A-Z]{1,2})(\d{2,4})$", mdl)
    if m:
        add(f"{maker} {m.group(2)}".strip(), m.group(2))
    return terms


async def _fr_search(term):
    key = ("fr", term.lower())
    hit, value = _get_cache(key)
    if hit:
        return value
    params = [
        ("conditions[term]", term),
        ("conditions[agencies][]", "federal-aviation-administration"),
        ("conditions[type][]", "RULE"),
        ("per_page", "8"),
        ("order", "newest"),
        ("fields[]", "title"),
        ("fields[]", "publication_date"),
        ("fields[]", "abstract"),
        ("fields[]", "html_url"),
        ("fields[]", "docket_ids"),
        ("fields[]", "effective_on"),
    ]
    try:
        async with httpx.AsyncClient(
            timeout=20.0, headers={"User-Agent": _UA, "Accept": "application/json"},
        ) as client:
            r = await client.get(_FR_URL, params=params)
        if r.status_code != 200:
            raise RuntimeError("Federal Register HTTP %s" % r.status_code)
        payload = r.json() or {}
        items = []
        for row in payload.get("results") or []:
            title = _clean(row.get("title")) or ""
            if not title.lower().startswith("airworthiness directives"):
                continue
            ad_number = None
            for docket in row.get("docket_ids") or []:
                m = re.match(r"AD\s+(\d{4}-\d{2}-\d{2})", str(docket).strip(), re.I)
                if m:
                    ad_number = m.group(1)
            if not ad_number:
                continue
            items.append({
                "ad_number": ad_number,
                "title": title,
                "subject": None,
                "date": row.get("publication_date"),
                "effective": row.get("effective_on"),
                "summary": _shorten(_clean(row.get("abstract")), 300),
                "match": None,
                "url": row.get("html_url"),
            })
        result = {"items": items}
        _put_cache(key, result)
        return result
    except Exception:  # noqa: BLE001
        _put_cache(key, None, ok=False)
        return None


async def _federal_register_ads(make, model):
    terms = _fr_terms(make, model)
    if not terms:
        return {"available": False, "applicable": False, "items": [], "total": 0,
                "source": "Federal Register", "error": None}
    fetched_error = False
    for term, token in terms:
        data = await _fr_search(term)
        if data is None:
            fetched_error = True
            continue
        items = data.get("items") or []
        if not items:
            continue
        # Prefer directives whose summary/title actually names this model;
        # a broad family search still shows its newest matches if none do.
        tok = _norm_token(token)
        exact = [i for i in items
                 if tok and tok in _norm_token((i.get("title") or "")
                                               + " " + (i.get("summary") or ""))]
        chosen = exact or items
        shown = chosen[:4]
        return {
            "available": True,
            "applicable": True,
            "items": shown,
            "total": len(shown),
            "source": "Federal Register",
            "partial": True,
            "query": term,
            "error": None,
        }
    if fetched_error:
        return {"available": False, "applicable": True, "items": [], "total": 0,
                "source": "Federal Register",
                "error": "FAA directive lookup is unavailable right now."}
    return {"available": True, "applicable": True, "items": [], "total": 0,
            "source": "Federal Register", "partial": True, "error": None}


def _merge_faa(exact, supplement):
    """Exact engine/equipment ADs plus family airframe ADs when the library
    has no airframe match for this model."""
    sup = []
    if supplement and supplement.get("available"):
        sup = [dict(i, match="type") for i in supplement.get("items") or []]
    if not sup:
        total = exact.get("total") or 0
        if not total:
            return exact
        return dict(
            exact,
            note=(f"{total} active engine or equipment directive"
                  f"{'' if total == 1 else 's'} matched this aircraft; "
                  "no airframe directive list matches this model."))
    seen = set()
    merged = []
    for item in list(exact.get("items") or []) + sup:
        number = item.get("ad_number")
        if number and number in seen:
            continue
        if number:
            seen.add(number)
        merged.append(item)
    merged.sort(key=lambda i: i.get("date") or "", reverse=True)
    family = supplement.get("query") or "this type"
    return {
        "available": True,
        "applicable": True,
        "items": merged[:4],
        "total": len(merged[:4]),
        "source": "FAA AD library + Federal Register",
        "partial": True,
        "note": ("Engine or equipment directives matched to this aircraft, "
                 f"plus the newest FAA airworthiness directives for {family} "
                 "from the Federal Register."),
        "error": None,
    }


async def _faa_ads(reg, make, model):
    if _FAA_US_RE.match(reg or ""):
        exact = await _ad_library_reg(reg)
        if exact.get("available"):
            if exact.get("has_airframe"):
                return exact
            supplement = await _federal_register_ads(
                make or exact.get("make") or "",
                model or exact.get("model") or "")
            return _merge_faa(exact, supplement)
    return await _federal_register_ads(make, model)


# ---- EASA airworthiness directives ---------------------------------------
def _easa_parse(page):
    no_results = "Sorry, no results found" in page
    total_m = re.search(
        r"Displaying records \d+ to \d+ out of a total of (\d+) publications",
        page)
    if not total_m and not no_results:
        return None    # not a results page we understand
    total = int(total_m.group(1)) if total_m else 0
    rows = re.findall(
        r"(?is)<tr[^>]*onmouseover=\"[^\"]*showStatus\('([^']+)'\)[^\"]*\"[^>]*>"
        r"(.*?)</tr>", page)
    out = []
    for url, body in rows:
        cells = [_strip_tags(td) for td in
                 re.findall(r"(?is)<td[^>]*>(.*?)</td>", body)]
        if len(cells) < 6:
            continue
        ad_number, issue, subject, types, effective = (
            cells[0], cells[2], cells[3], cells[4], cells[5])
        if not re.match(r"^[0-9A-Za-z-]+$", ad_number or ""):
            continue
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", issue or ""):
            continue
        subject = re.sub(r"\s*send comment\s*$", "", subject or "",
                         flags=re.I).strip()
        out.append({
            "ad_number": ad_number,
            "date": issue,
            "effective": effective
            if re.match(r"^\d{4}-\d{2}-\d{2}$", effective or "") else None,
            "subject": subject or None,
            "types": types,
            "url": url,
        })
    if total > 0 and not out:
        return None    # rows were on the page but the row layout changed
    return out


async def _easa_search(keyword):
    key = ("easa", keyword.upper())
    hit, value = _get_cache(key)
    if hit:
        return value
    try:
        async with httpx.AsyncClient(
            timeout=25.0,
            headers={
                "User-Agent": _BROWSER_UA,
                "Referer": "https://ad.easa.europa.eu/",
                "Content-Type": "application/x-www-form-urlencoded",
            },
        ) as client:
            r = await client.post(_EASA_SEARCH_URL, data={
                "fi_action": "simple", "fi_keyword": keyword})
        if r.status_code != 200:
            raise RuntimeError("EASA HTTP %s" % r.status_code)
        result = _easa_parse(r.text)
        if result is None:
            _put_cache(key, None, ok=False)
            return None
        _put_cache(key, result)
        return result
    except Exception:  # noqa: BLE001
        _put_cache(key, None, ok=False)
        return None


async def _easa_ads(model):
    designator = _designator(model)
    if not designator:
        return {"available": False, "applicable": False, "items": [], "total": 0,
                "error": None}
    if " " in designator:
        # "177 Cardinal RG" → "177"; "A319 112" is already "A319-112".
        first = designator.split(" ", 1)[0]
        mdl = first if re.search(r"\d", first) else designator.replace(" ", "")
    else:
        mdl = designator
    keywords = [mdl]
    if "-" in mdl:
        base = mdl.split("-", 1)[0]
        if base and base != mdl:
            keywords.append(base)
    saw_error = False
    for keyword in keywords:
        data = await _easa_search(keyword)
        if data is None:
            saw_error = True
            continue
        tok = _norm_token(keyword)
        rows = [r for r in data
                if tok and tok in _norm_token(r.get("types"))]
        if rows:
            items = [{
                "ad_number": r.get("ad_number"),
                "date": r.get("date"),
                "effective": r.get("effective"),
                "subject": r.get("subject"),
                "url": r.get("url"),
            } for r in rows[:3]]
            return {"available": True, "applicable": True, "items": items,
                    "total": len(rows), "keyword": keyword, "error": None}
    if saw_error:
        return {"available": False, "applicable": True, "items": [], "total": 0,
                "error": "EASA directive lookup is unavailable right now."}
    return {"available": True, "applicable": True, "items": [], "total": 0,
            "error": None}


# ---- assembled answer -----------------------------------------------------
def _fallback(exc_value, fallback):
    return fallback if isinstance(exc_value, Exception) else exc_value


async def for_aircraft(icao24, registration=None, type_name=None, manufacturer=None):
    """All public records for one aircraft, best effort and cached."""
    icao24 = (icao24 or "").lower().strip()
    if not _HEX_RE.match(icao24):
        icao24 = ""
    reg = (_clean(registration) or "").upper()
    typ = _clean(type_name) or ""
    maker = _clean(manufacturer) or ""

    # The live feed often only has a hex code. Fill gaps from the same cached
    # enrichment lookup the aircraft endpoint uses.
    if icao24 and (not reg or not typ or not maker):
        try:
            info = await enrich.aircraft_info(icao24) or {}
        except Exception:  # noqa: BLE001
            info = {}
        reg = reg or (_clean(info.get("registration")) or "").upper()
        typ = typ or (_clean(info.get("type")) or "")
        maker = maker or (_clean(info.get("manufacturer")) or "")

    is_us = bool(_FAA_US_RE.match(reg))

    if is_us:
        registry_task = _faa_registry(reg)
    else:
        registry_task = asyncio.sleep(0, result={
            "available": False, "applicable": False, "error": None})
    if reg:
        ntsb_task = _ntsb_cases(reg)
    else:
        ntsb_task = asyncio.sleep(0, result={
            "available": False, "applicable": False, "cases": [], "total": 0,
            "error": None})

    if (reg and is_us) or typ:
        faa_task = _faa_ads(reg, maker, typ)
    else:
        faa_task = asyncio.sleep(0, result={
            "available": False, "applicable": False, "items": [], "total": 0,
            "source": "Federal Register", "error": None})

    if not is_us and typ:
        easa_task = _easa_ads(typ)
    else:
        easa_task = asyncio.sleep(0, result={
            "available": False, "applicable": False, "items": [], "total": 0,
            "error": None})

    registry, ntsb, faa, easa = await asyncio.gather(
        registry_task, ntsb_task, faa_task, easa_task, return_exceptions=True)

    return {
        "icao24": icao24,
        "registration": reg or None,
        "registry": _fallback(registry, {
            "available": False, "applicable": True, "error": None}),
        "ntsb": _fallback(ntsb, {
            "available": False, "applicable": True, "cases": [], "total": 0,
            "error": "NTSB lookup is unavailable right now."}),
        "faa_ads": _fallback(faa, {
            "available": False, "applicable": True, "items": [], "total": 0,
            "source": "Federal Register",
            "error": "FAA directive lookup is unavailable right now."}),
        "easa_ads": _fallback(easa, {
            "available": False, "applicable": True, "items": [], "total": 0,
            "error": "EASA directive lookup is unavailable right now."}),
    }
