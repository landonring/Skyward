/* update.js — checks the live site's version.json against the locally
   running app and shows a dismissible banner if a newer build exists.
   Fails silently offline; never blocks boot. */
window.App = window.App || {};

App.update = (function () {
  const VERSION_URL = "https://skyward.landonringeisen.workers.dev/version.json";
  const SITE_URL = "https://skyward.landonringeisen.workers.dev/#get-started";
  const DISMISS_KEY = "skyward_dismissed_update";

  function parse(v) { return (v || "0.0.0").split(".").map(n => parseInt(n, 10) || 0); }
  function isNewer(remote, local) {
    const r = parse(remote), l = parse(local);
    for (let i = 0; i < 3; i++) {
      if ((r[i] || 0) > (l[i] || 0)) return true;
      if ((r[i] || 0) < (l[i] || 0)) return false;
    }
    return false;
  }

  async function check() {
    if (window.SKYWARD_BUILTIN) return;   // bundled snapshot has no separate download
    const local = App.data.status && App.data.status.version;
    if (!local) return;   // /api/status hasn't loaded (or is too old to have it)
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(VERSION_URL, { signal: ctrl.signal });
      clearTimeout(t);
      const data = await res.json();
      if (data && data.version && isNewer(data.version, local)) {
        if (localStorage.getItem(DISMISS_KEY) === data.version) return;
        showBanner(data.version);
      }
    } catch (e) { /* offline / blocked / malformed — fail silently */ }
  }

  function showBanner(remoteVersion) {
    const el = document.getElementById("updateBanner");
    if (!el) return;
    el.innerHTML = `⬆ A newer version of Skyward (${App.esc(remoteVersion)}) is available — click to download.
      <button type="button" id="updateBannerDismiss" title="Dismiss">✕</button>`;
    el.classList.remove("hidden");
    el.addEventListener("click", () => window.open(SITE_URL, "_blank"));
    document.getElementById("updateBannerDismiss").addEventListener("click", (ev) => {
      ev.stopPropagation();
      localStorage.setItem(DISMISS_KEY, remoteVersion);
      el.classList.add("hidden");
    });
  }

  return { check };
})();
