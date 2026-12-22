/* Skyward — landing page interactions.
   Nav state + mobile sheet, scroll reveals, scroll-driven story scenes, copy buttons. */
(function () {
  "use strict";

  var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  /* ------------------------------------------------------------------ nav */
  var nav = document.getElementById("nav");
  var toggle = nav ? nav.querySelector(".nav-toggle") : null;
  var sheet = document.getElementById("navSheet");

  function onScrollNav() {
    if (nav) nav.classList.toggle("is-scrolled", window.scrollY > 24);
  }

  function setMenu(open, refocus) {
    if (!nav || !toggle || !sheet) return;
    nav.classList.toggle("is-open", open);
    document.body.classList.toggle("nav-open", open);
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    sheet.hidden = !open;
    if (open) {
      var first = sheet.querySelector("a");
      if (first) first.focus();
    } else if (refocus) {
      toggle.focus();
    }
  }

  if (toggle && sheet) {
    toggle.addEventListener("click", function () {
      setMenu(!nav.classList.contains("is-open"));
    });
    sheet.addEventListener("click", function (e) {
      if (e.target.closest("a")) setMenu(false, false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && nav.classList.contains("is-open")) setMenu(false, true);
    });
    sheet.addEventListener("keydown", function (e) {
      if (e.key !== "Tab") return;
      var links = sheet.querySelectorAll("a[href]");
      if (!links.length) return;
      var first = links[0];
      var last = links[links.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 860 && nav.classList.contains("is-open")) setMenu(false, false);
    });
  }

  /* --------------------------------------------------------------- reveal */
  var reveals = Array.prototype.slice.call(document.querySelectorAll("[data-reveal]"));
  if (reduce || !("IntersectionObserver" in window)) {
    reveals.forEach(function (el) { el.classList.add("is-in"); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08, rootMargin: "0px 0px -5% 0px" });
    reveals.forEach(function (el) { io.observe(el); });
  }

  /* --------------------------------------------------------------- scenes */
  var scenes = Array.prototype.slice.call(document.querySelectorAll(".scene"));

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function smooth(a, b, x) {
    if (b === a) return x >= b ? 1 : 0;
    var t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }

  scenes.forEach(function (sec) {
    var stage = sec.querySelector(".scene-stage");
    if (!stage) return;
    sec._layers = Array.prototype.slice.call(stage.querySelectorAll(".scene-layer"));
    sec._photo = stage.querySelector(".scene-photo");
    sec._wave = stage.querySelector("[data-wave]");
    sec._typed = sec.querySelector(".scene-raw .typed");
    sec._code = sec.querySelector("[data-code]");
    sec._late = sec.querySelector("[data-late]");
    sec._spoken = sec.querySelector("[data-spoken]");

    if (sec._wave) {
      // 28 bars are in the HTML; thicken the waveform to 64 bars when JS runs.
      var baseBars = Array.prototype.slice.call(sec._wave.children);
      for (var b = baseBars.length; b < 64; b++) {
        var clone = baseBars[b % baseBars.length].cloneNode(false);
        clone.style.setProperty("--i", String(b));
        sec._wave.appendChild(clone);
      }
    }

    if (sec._typed) {
      sec._fullRaw = sec._typed.textContent.replace(/\s+/g, " ").replace(/^ | $/g, "");
      if (!reduce) sec._typed.textContent = "";
    }
    if (sec._spoken) {
      var words = sec._spoken.textContent.trim().split(/\s+/);
      sec._spoken.textContent = "";
      sec._words = words.map(function (word, i) {
        var span = document.createElement("span");
        span.className = "w";
        span.textContent = word;
        sec._spoken.appendChild(span);
        if (i < words.length - 1) sec._spoken.appendChild(document.createTextNode(" "));
        return span;
      });
      if (reduce) sec._words.forEach(function (w) { w.style.opacity = "1"; });
    }
  });

  function layerAlpha(i, n, p) {
    var t = (i + 0.5) / n;
    var hw = 0.5 / n + 0.045;
    var aIn = i === 0 ? 1 : smooth(t - hw, t - hw + 0.09, p);
    var aOut = i === n - 1 ? 1 : 1 - smooth(t + hw - 0.09, t + hw, p);
    return { a: Math.min(aIn, aOut), lp: clamp01((p - (t - hw)) / (2 * hw)) };
  }

  function updateScenes() {
    var vh = window.innerHeight || 1;
    for (var s = 0; s < scenes.length; s++) {
      var sec = scenes[s];
      var rect = sec.getBoundingClientRect();
      if (rect.bottom < -vh * 0.3 || rect.top > vh * 1.3) continue;
      var layers = sec._layers || [];
      var n = layers.length;
      if (!n) continue;

      var total = sec.offsetHeight - vh;
      var p = clamp01(total > 0 ? -rect.top / total : 0);

      if (sec._photo) {
        sec._photo.style.opacity = (0.76 + 0.07 * p).toFixed(3);
        sec._photo.style.transform =
          "scale(" + (1.08 - 0.045 * p).toFixed(4) + ") translate3d(0," + ((0.5 - p) * 18).toFixed(2) + "px,0)";
      }

      for (var i = 0; i < n; i++) {
        var layer = layers[i];
        var la = layerAlpha(i, n, p);
        var o = la.a;
        var lp = la.lp;
        layer.style.opacity = o.toFixed(3);
        layer.style.visibility = o < 0.01 ? "hidden" : "visible";
        layer.style.filter = o < 0.995 ? "blur(" + ((1 - o) * 10).toFixed(2) + "px)" : "none";
        layer.style.transform = "translateY(" + ((1 - o) * 16).toFixed(2) + "px)";

        if (sec._typed && sec._fullRaw && layer.contains(sec._typed)) {
          var frac = clamp01((lp - 0.1) / 0.48);
          sec._typed.textContent = sec._fullRaw.slice(0, Math.round(frac * sec._fullRaw.length));
        }

        if (sec._code && layer.contains(sec._code)) {
          var target = sec._code.getAttribute("data-code") || "7700";
          sec._code.textContent = lp > 0.34 ? target : "0000";
          if (sec._late) {
            var co = smooth(0.36, 0.62, lp);
            sec._late.style.opacity = co.toFixed(3);
            sec._late.style.transform = "translateY(" + ((1 - co) * 12).toFixed(2) + "px)";
          }
        }

        if (sec._words && layer.contains(sec._spoken)) {
          var nw = sec._words.length;
          var lit = clamp01((lp - 0.16) / 0.6) * nw;
          for (var w = 0; w < nw; w++) {
            sec._words[w].style.opacity = (w + 1 <= lit) ? "1" : "0.22";
          }
        }
      }

      if (sec._wave && sec._spoken) {
        var wi = layers.indexOf(sec._spoken.closest(".scene-layer"));
        var wop = wi >= 0 ? layerAlpha(wi, n, p).a : 0;
        sec._wave.style.opacity = (wop * 0.95).toFixed(3);
      }
    }
  }

  var ticking = false;
  function onScroll() {
    onScrollNav();
    if (reduce || ticking) return;
    ticking = true;
    window.requestAnimationFrame(function () {
      ticking = false;
      updateScenes();
    });
  }

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
  onScroll();
  if (!reduce) {
    window.addEventListener("load", function () { requestAnimationFrame(updateScenes); });
    setTimeout(updateScenes, 400);
  }

  /* ---------------------------------------------------------------- copy */
  Array.prototype.forEach.call(document.querySelectorAll("[data-copy]"), function (btn) {
    btn.addEventListener("click", function () {
      var text = btn.getAttribute("data-copy");
      var label = btn.querySelector("[data-copy-label]") || btn;
      var original = label.getAttribute("data-original") || label.textContent;
      label.setAttribute("data-original", original);

      function done() {
        btn.classList.add("done");
        label.textContent = "Copied";
        clearTimeout(btn._reset);
        btn._reset = setTimeout(function () {
          btn.classList.remove("done");
          label.textContent = original;
        }, 1800);
      }

      function fallback() {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); done(); } catch (e) {}
        document.body.removeChild(ta);
      }

      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }
    });
  });
})();
