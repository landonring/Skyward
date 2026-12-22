/* Skyward landing page — nav, reveal, ACARS demo, radio transcript, copy. */
(() => {
  "use strict";

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const onMediaChange = (mq, fn) => {
    if (mq.addEventListener) mq.addEventListener("change", fn);
    else if (mq.addListener) mq.addListener(fn);
  };
  const nav = document.getElementById("nav");
  const sheet = document.getElementById("navSheet");
  const toggle = nav ? nav.querySelector(".nav-toggle") : null;

  /* ---------------------------------------------------------------- nav */
  if (nav) {
    const onScroll = () => nav.classList.toggle("is-scrolled", window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  if (nav && sheet && toggle) {
    let lastFocus = null;
    const focusable = () => Array.from(sheet.querySelectorAll("a[href], button"));
    const isOpen = () => !sheet.hidden;

    const setMenu = (open, refocus = true) => {
      sheet.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      nav.classList.toggle("is-open", open);
      document.body.classList.toggle("nav-open", open);
      if (open) {
        lastFocus = document.activeElement;
        const first = focusable()[0];
        if (first) first.focus();
      } else if (refocus && lastFocus && typeof lastFocus.focus === "function") {
        lastFocus.focus();
      }
    };

    toggle.addEventListener("click", () => setMenu(!isOpen()));

    sheet.addEventListener("click", (event) => {
      if (event.target.closest("a")) setMenu(false, false);
    });

    document.addEventListener("keydown", (event) => {
      if (!isOpen()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setMenu(false);
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !sheet.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !sheet.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    });

    const mq = window.matchMedia("(min-width: 861px)");
    const onWide = () => { if (mq.matches && isOpen()) setMenu(false, false); };
    if (mq.addEventListener) mq.addEventListener("change", onWide); else mq.addListener(onWide);
  }

  /* -------------------------------------------------------------- reveal */
  const revealEls = Array.from(document.querySelectorAll("[data-reveal]"));
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-in");
        io.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -6% 0px", threshold: 0.06 });
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add("is-in"));
  }

  /* ----------------------------------------------------------- photo drift */
  const heroImg = document.querySelector(".hero-photo img");
  const driftImgs = Array.from(document.querySelectorAll(".chapter-bg img, .night-photo img, .cta-photo img"));
  if (heroImg || driftImgs.length) {
    let ticking = false;
    const clearParallax = () => {
      if (heroImg) heroImg.style.removeProperty("--py");
      driftImgs.forEach((img) => img.style.removeProperty("--py"));
    };
    const updateParallax = () => {
      ticking = false;
      if (reduceMotion.matches) return;
      const vh = window.innerHeight;
      if (heroImg && window.scrollY < vh * 1.2) {
        heroImg.style.setProperty("--py", `${(Math.min(window.scrollY, vh) * 0.05).toFixed(1)}px`);
      }
      for (const img of driftImgs) {
        const rect = img.parentElement.getBoundingClientRect();
        if (rect.bottom < -80 || rect.top > vh + 80) continue;
        const progress = (rect.top + rect.height / 2 - vh / 2) / (vh / 2 + rect.height / 2);
        img.style.setProperty("--py", `${(-progress * 22).toFixed(1)}px`);
      }
    };
    const requestParallax = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(updateParallax);
    };
    if (reduceMotion.matches) clearParallax(); else updateParallax();
    window.addEventListener("scroll", requestParallax, { passive: true });
    window.addEventListener("resize", requestParallax);
    onMediaChange(reduceMotion, () => {
      if (reduceMotion.matches) clearParallax(); else requestParallax();
    });
  }

  /* --------------------------------------------------- ACARS typing demo */
  const consoleEl = document.querySelector(".console");
  if (consoleEl) {
    const typed = consoleEl.querySelector(".typed");
    const fullText = typed ? typed.textContent : "";
    let started = false;

    const decode = () => consoleEl.classList.add("is-decoded");

    const type = () => {
      if (started || !typed) return;
      started = true;
      if (reduceMotion.matches) {
        typed.textContent = fullText;
        decode();
        return;
      }
      typed.textContent = "";
      let i = 0;
      const step = () => {
        i += 1;
        typed.textContent = fullText.slice(0, i);
        if (i < fullText.length) {
          window.setTimeout(step, 22);
        } else {
          window.setTimeout(decode, 420);
        }
      };
      window.setTimeout(step, 320);
    };

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          io.disconnect();
          type();
        }
      }, { threshold: 0.35 });
      io.observe(consoleEl);
    } else {
      type();
    }
  }

  /* ------------------------------------------------ radio transcript demo */
  const radio = document.querySelector(".radio");
  if (radio) {
    const lines = Array.from(radio.querySelectorAll(".tline"));
    if (lines.length > 1 && !reduceMotion.matches) {
      let index = Math.max(0, lines.findIndex((line) => line.classList.contains("is-active")));
      let timer = null;
      const paint = () => lines.forEach((line, i) => line.classList.toggle("is-active", i === index));
      const tick = () => {
        index = (index + 1) % lines.length;
        paint();
      };
      const start = () => {
        if (timer) return;
        timer = window.setInterval(tick, 2800);
      };
      const stop = () => {
        window.clearInterval(timer);
        timer = null;
      };
      if ("IntersectionObserver" in window) {
        const io = new IntersectionObserver((entries) => {
          if (entries.some((entry) => entry.isIntersecting)) start(); else stop();
        }, { threshold: 0.25 });
        io.observe(radio);
      } else {
        start();
      }
      onMediaChange(reduceMotion, () => {
        if (reduceMotion.matches) { stop(); index = 0; paint(); }
      });
    }
  }

  /* ----------------------------------------------------------- copy buttons */
  const copyText = async (text) => {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) throw new Error("copy failed");
  };

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    const label = btn.querySelector("[data-copy-label]");
    const original = label ? label.textContent : "";
    let timer = null;
    btn.addEventListener("click", async () => {
      try {
        await copyText(btn.getAttribute("data-copy") || "");
        btn.classList.add("done");
        if (label) label.textContent = "Copied";
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          btn.classList.remove("done");
          if (label) label.textContent = original;
        }, 1600);
      } catch {
        if (label) label.textContent = "Press Ctrl+C";
        window.clearTimeout(timer);
        timer = window.setTimeout(() => { if (label) label.textContent = original; }, 1600);
      }
    });
  });
})();
