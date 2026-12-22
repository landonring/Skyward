"""In-app updater: find the newest GitHub release, verify it, swap the app.

Mirrors what install.sh does, but from inside the running app: check the
release API, download the asset, verify its SHA256 against the release's
SHA256SUMS, verify the bundle's signature, then hand the file swap to a small
detached script because a process cannot replace its own bundle while running.

Only the macOS app can install in place (it knows its bundle path). A folder
checkout, a Linux server or the Windows build just get a link to the release.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx

from .version import __version__

REPO = "landonring/Skyward"
LATEST_API = "https://api.github.com/repos/%s/releases/latest" % REPO
RELEASES_PAGE = "https://github.com/%s/releases" % REPO
USER_AGENT = "Skyward/%s" % __version__
CHECK_TTL = 600.0
ERROR_TTL = 120.0

_cache = {"at": 0.0, "ttl": CHECK_TTL, "data": None}


def _parts(value):
    """'v1.2.3-beta' -> [1, 2, 3, 0] — numeric comparison, not string order."""
    out = []
    for bit in str(value or "").lstrip("vV").replace("-", ".").replace("+", ".").split("."):
        try:
            out.append(int(bit))
        except ValueError:
            out.append(0)
    return out


def is_newer(remote, local):
    r, l = _parts(remote), _parts(local)
    size = max(len(r), len(l), 3)
    r += [0] * (size - len(r))
    l += [0] * (size - len(l))
    return r > l


def bundle_path():
    """The .app that launched us, or None when running from a folder."""
    value = (os.environ.get("SKYWARD_BUNDLE") or "").strip()
    if value.endswith(".app"):
        path = Path(value)
        if path.is_dir():
            return path
    return None


def install_blocker():
    """Why in-place install isn't possible right now ('' when it is)."""
    if sys.platform != "darwin":
        return "Updates install automatically in the macOS app. Download the new version from GitHub."
    bundle = bundle_path()
    if bundle is None:
        return "This copy runs from a folder, so there's no app bundle to update. Download the new version from GitHub."
    if "AppTranslocation" in str(bundle):
        return "Skyward is running from a temporary download location. Move it to Applications, reopen it, then update."
    if not os.access(bundle.parent, os.W_OK):
        return "Skyward's folder isn't writable. Move the app to Applications, then update."
    return ""


async def _release(client):
    """Newest published release as a small dict, or an error string."""
    try:
        res = await client.get(
            LATEST_API,
            headers={"Accept": "application/vnd.github+json", "User-Agent": USER_AGENT},
        )
    except Exception as exc:  # noqa: BLE001 - offline is normal
        return None, "Couldn't reach GitHub: %s" % exc
    if res.status_code == 404:
        return None, "No releases have been published yet."
    if res.status_code != 200:
        return None, "GitHub answered HTTP %s." % res.status_code

    data = res.json()
    if data.get("draft") or data.get("prerelease"):
        return None, "The newest release is a draft or prerelease."

    assets = {}
    for asset in data.get("assets") or []:
        name = asset.get("name")
        if name:
            assets[name] = asset.get("browser_download_url")
    latest = (data.get("tag_name") or "").lstrip("vV")
    # The Mac app is Skyward-<version>.zip; never pick Skyward-windows.zip
    # when both zips are attached to the release.
    zip_name = ("Skyward-%s.zip" % latest) if latest else None
    if zip_name not in assets:
        zip_name = next(
            (n for n in assets if n.startswith("Skyward-") and n.endswith(".zip")
             and not n.lower().endswith("-windows.zip")),
            None,
        )
    return {
        "tag": data.get("tag_name") or "",
        "latest": latest,
        "notes": (data.get("body") or "").strip()[:4000],
        "url": data.get("html_url") or RELEASES_PAGE,
        "published_at": data.get("published_at"),
        "asset": zip_name,
        "asset_url": assets.get(zip_name) if zip_name else None,
        "checksum_url": assets.get("SHA256SUMS"),
    }, ""


async def check(force=False):
    now = time.time()
    cached = _cache["data"]
    if not force and cached and now - _cache["at"] < _cache["ttl"]:
        return cached

    async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
        release, error = await _release(client)

    blocker = install_blocker()
    latest = (release or {}).get("latest") or ""
    available = bool(latest) and is_newer(latest, __version__)
    result = {
        "current": __version__,
        "latest": latest or __version__,
        "available": available,
        "notes": (release or {}).get("notes", ""),
        "url": (release or {}).get("url") or RELEASES_PAGE,
        "published_at": (release or {}).get("published_at"),
        "asset": (release or {}).get("asset"),
        "asset_url": (release or {}).get("asset_url"),
        "checksum_url": (release or {}).get("checksum_url"),
        "error": error,
        "installable": not blocker,
        "install_blocker": blocker,
        "repo": REPO,
        "checked": int(now),
    }
    _cache.update(at=now, ttl=ERROR_TTL if error else CHECK_TTL, data=result)
    return result


async def _sha_for(client, url, filename):
    """The published SHA256 for this exact file, or '' when not listed."""
    if not url:
        return ""
    res = await client.get(url, headers={"User-Agent": USER_AGENT})
    res.raise_for_status()
    for line in res.text.splitlines():
        bits = line.split()
        if len(bits) == 2 and bits[1].lstrip("*") == filename:
            return bits[0].strip().lower()
    return ""


SWAP_SCRIPT = r"""#!/bin/bash
# Written by Skyward's updater. Replaces the bundle once the app has exited,
# then reopens it. Arguments: <bundle> <new.app> <work dir> <pid>
set -uo pipefail
bundle="$1"; new="$2"; work="$3"; pid="$4"
backup="${bundle}.old"

# Wait for the running app (and its server) to really exit.
for _ in $(seq 1 120); do
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.5
done

rm -rf "$backup"
mv "$bundle" "$backup" || exit 1

if ditto "$new" "$bundle"; then
  xattr -dr com.apple.quarantine "$bundle" 2>/dev/null || true
  rm -rf "$backup"
  rm -rf "$work"
  open "$bundle"
  exit 0
fi

# Put the old app back rather than leaving the user with nothing.
rm -rf "$bundle"
mv "$backup" "$bundle"
exit 1
"""


def _quit_soon():
    """Stop the server (and with it the app) once the reply has gone out."""
    try:
        os.kill(os.getpid(), signal.SIGTERM)
    except Exception:  # noqa: BLE001 - last resort
        os._exit(0)


async def install():
    info = await check(force=True)
    blocker = info.get("install_blocker") or ""
    if blocker:
        return {"ok": False, "message": blocker}
    if not info.get("available"):
        return {"ok": False, "message": "Skyward %s is already the newest version." % __version__}
    if not info.get("asset_url"):
        return {"ok": False, "message": "The release has no app download. See %s" % RELEASES_PAGE}

    bundle = bundle_path()
    work = Path(tempfile.mkdtemp(prefix="skyward-update-"))
    asset_name = info["asset"]

    try:
        async with httpx.AsyncClient(timeout=180.0, follow_redirects=True) as client:
            res = await client.get(info["asset_url"], headers={"User-Agent": USER_AGENT})
            res.raise_for_status()
            archive = work / asset_name
            archive.write_bytes(res.content)

            expected = await _sha_for(client, info.get("checksum_url"), asset_name)

        if not expected:
            shutil.rmtree(work, ignore_errors=True)
            return {"ok": False, "message": "The release has no checksum for %s, so the update was refused." % asset_name}

        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        if digest != expected:
            shutil.rmtree(work, ignore_errors=True)
            return {"ok": False, "message": "The download didn't match its checksum. Try again, or reinstall from the release page."}

        unpacked = work / "unpack"
        unpacked.mkdir()
        if subprocess.run(["/usr/bin/ditto", "-x", "-k", str(archive), str(unpacked)]).returncode != 0:
            shutil.rmtree(work, ignore_errors=True)
            return {"ok": False, "message": "The download could not be unpacked."}

        new_app = unpacked / "Skyward.app"
        if not new_app.is_dir():
            candidates = list(unpacked.glob("*.app"))
            if not candidates:
                shutil.rmtree(work, ignore_errors=True)
                return {"ok": False, "message": "The download contained no app bundle."}
            new_app = candidates[0]

        if subprocess.run(
            ["/usr/bin/codesign", "--verify", "--deep", "--strict", str(new_app)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ).returncode != 0:
            shutil.rmtree(work, ignore_errors=True)
            return {"ok": False, "message": "The downloaded app failed signature verification, so nothing was installed."}

        script = work / "swap.sh"
        script.write_text(SWAP_SCRIPT, encoding="utf-8")
        script.chmod(0o755)

        # Detached, so it survives this process (and the browser's page) dying.
        subprocess.Popen(
            ["/bin/bash", str(script), str(bundle), str(new_app), str(work), str(os.getpid())],
            start_new_session=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
        )
        # The swap waits for this process to exit. Answer the request first,
        # then ask uvicorn to shut down; the app closes with its server and the
        # script can replace the bundle and reopen it.
        asyncio.get_event_loop().call_later(1.5, _quit_soon)
        return {
            "ok": True,
            "version": info["latest"],
            "message": "Skyward %s is installing. The app will quit and reopen in a few seconds." % info["latest"],
        }
    except Exception as exc:  # noqa: BLE001 - report, never crash the server
        shutil.rmtree(work, ignore_errors=True)
        return {"ok": False, "message": "Update failed: %s" % exc}
