/* update.js — in-app updates.
   Asks the local server which GitHub release is newest, offers to install it
   when Skyward is running as the Mac app, and otherwise links to the release.
   Automatic checks fail silently; a manual check always reports something. */
window.App = window.App || {};

App.update = (function () {
  const FIRST_CHECK = 10000;            // ~10 s after launch
  const EVERY = 6 * 60 * 60 * 1000;     // then every 6 hours
  const DISMISS_KEY = "skyward_dismissed_update";

  let info = null;
  let busy = false;

  const $ = id => document.getElementById(id);

  async function fetchInfo(force) {
    const res = await fetch("/api/update" + (force ? "?force=1" : ""), { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  }

  async function check(manual) {
    if (window.SKYWARD_BUILTIN) return null;
    try {
      info = await fetchInfo(!!manual);
    } catch (e) {
      if (manual) setStatus("Couldn't reach the update service.", "warn");
      return null;
    }
    syncSettings();
    if (!info.available) {
      if (manual) {
        if (info.error) setStatus(info.error, "warn");
        else setStatus("Skyward " + info.current + " is up to date.", "ok");
      } else hideBanner();
      return info;
    }
    // A dismissed version stays dismissed for automatic checks, but asking
    // from Settings always shows the offer again.
    if (!manual && localStorage.getItem(DISMISS_KEY) === info.latest) return info;
    showBanner();
    return info;
  }

  function syncSettings() {
    const current = $("updCurrent"), latest = $("updLatest");
    if (current) current.textContent = info ? info.current : (App.data.status && App.data.status.version) || "—";
    if (latest && info) {
      latest.textContent = info.available ? info.latest + " available" : info.error ? "—" : info.latest || "—";
      latest.className = info.available ? "ok" : "";
    }
  }

  function setStatus(text, kind) {
    const el = $("updStatus");
    if (!el) return;
    el.textContent = text || "";
    el.className = "key-save-status" + (kind ? " " + kind : "");
  }

  function showBanner() {
    const el = $("updateBanner");
    if (!el || busy) return;
    const action = info.installable ? "INSTALL" : "GET IT";
    el.innerHTML = `<span class="ub-text">⬆ Skyward ${App.esc(info.latest)} is available.</span>
      <span class="ub-actions">
        <button type="button" class="ub-btn" id="ubInstall">${action}</button>
        <button type="button" class="ub-btn ghost" id="ubNotes">NOTES</button>
        <button type="button" id="updateBannerDismiss" title="Dismiss">✕</button>
      </span>`;
    el.classList.remove("hidden");
    el.classList.remove("busy");
    $("ubInstall").addEventListener("click", install);
    $("ubNotes").addEventListener("click", () => window.open(info.url, "_blank", "noopener"));
    $("updateBannerDismiss").addEventListener("click", () => {
      localStorage.setItem(DISMISS_KEY, info.latest);
      hideBanner();
    });
  }

  function bannerText(text) {
    const el = $("updateBanner");
    if (!el) return;
    el.innerHTML = `<span class="ub-text">${App.esc(text)}</span>`;
    el.classList.remove("hidden");
    el.classList.add("busy");
  }

  function hideBanner() {
    const el = $("updateBanner");
    if (el && !busy) { el.classList.add("hidden"); el.innerHTML = ""; }
  }

  async function install() {
    if (!info || busy) return;
    if (!info.installable) { window.open(info.url, "_blank", "noopener"); return; }

    busy = true;
    bannerText("Downloading Skyward " + info.latest + "…");
    setStatus("Downloading…");
    try {
      const res = await fetch("/api/update/install", { method: "POST" });
      const data = await res.json();
      if (!data || !data.ok) {
        busy = false;
        const msg = (data && data.message) || "The update failed.";
        bannerText(msg);
        setStatus(msg, "warn");
        setTimeout(() => { busy = false; if (info && info.available) showBanner(); }, 8000);
        return;
      }
      bannerText("Installing — Skyward is restarting…");
      setStatus("Installing " + info.latest + "…", "ok");
      waitForRestart(info.latest);
    } catch (e) {
      busy = false;
      bannerText("The update failed. Try again, or install from GitHub.");
      setStatus("Update failed.", "warn");
    }
  }

  /* The server exits with the app and comes back on the new version; reload
     once it answers as that version. */
  function waitForRestart(target) {
    const started = Date.now();
    let wentDown = false;
    const tick = async () => {
      if (Date.now() - started > 180000) {
        bannerText("Skyward didn't come back on its own. Reopen it from Applications.");
        return;
      }
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        const st = await res.json();
        if (wentDown && st && st.version === target) { location.reload(); return; }
      } catch (e) {
        wentDown = true;
      }
      setTimeout(tick, 1500);
    };
    setTimeout(tick, 2000);
  }

  function start() {
    if (window.SKYWARD_BUILTIN) return;
    setTimeout(() => check(false), FIRST_CHECK);
    setInterval(() => check(false), EVERY);
  }

  return { check, install, start, syncSettings };
})();
