/* adsync.js — populates [data-ad-slot] placeholders with admin-configured ad
   content, and renders the homepage marquee ticker. Falls back to the static
   "want your ad here" placeholder already in the markup when a slot is off. */
(function () {
  async function run() {
    let data;
    try { data = await fetch("/api/ads").then(r => r.json()); }
    catch (e) { return; }

    document.querySelectorAll("[data-ad-slot]").forEach(el => {
      const slot = (data.slots || {})[el.dataset.adSlot];
      if (!slot || !slot.enabled || !slot.text) return;   // keep placeholder
      const inner = `
        <span class="ad-tag">AD</span>
        <div class="ad-copy">${esc(slot.text)}${slot.sponsor ? ` <span class="ad-sponsor">— ${esc(slot.sponsor)}</span>` : ""}</div>
        ${slot.link ? `<a href="${escAttr(slot.link)}" target="_blank" rel="noopener sponsored" class="ad-cta">Learn more →</a>` : ""}`;
      el.innerHTML = inner;
      el.classList.add("ad-live");
    });

    const marqueeEl = document.getElementById("adMarquee");
    if (marqueeEl) renderMarquee(marqueeEl, data.marquee || []);
  }

  function renderMarquee(el, items) {
    const live = items.length > 0;
    const chip = it => `<span class="mq-item">${it.link ? `<a href="${escAttr(it.link)}" target="_blank" rel="noopener sponsored">` : ""}
      <b>${esc(it.sponsor || "Sponsor")}</b> ${esc(it.text)}
      ${it.link ? "</a>" : ""}</span>`;
    const placeholder = () =>
      `<span class="mq-item mq-placeholder"><a href="mailto:ads@skyward.app?subject=Advertise%20on%20Skyward">
        <b>Your brand here</b> Want your ad in this marquee? Click to advertise →</a></span>`;
    const list = live ? items : [1, 2, 3, 4];
    const track = list.map(it => (live ? chip(it) : placeholder())).join("<span class='mq-dot'>◆</span>");
    el.classList.toggle("mq-empty", !live);
    el.innerHTML = `<div class="mq-track">${track}<span class='mq-dot'>◆</span>${track}</div>`;
  }

  function esc(s) { return String(s || "").replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])); }
  function escAttr(s) { return esc(s).replace(/"/g, "&quot;"); }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
