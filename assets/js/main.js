// Sidebar table of contents, scroll tracking and the mobile menu.
(function () {
  "use strict";

  var params = new URLSearchParams(window.location.search);
  var root = document.documentElement;

  // ?pdf renders the print version with every expandable block open.
  // ?og renders only the cover for the link preview image.
  if (params.has("pdf")) root.classList.add("pdf-mode");
  if (params.has("og")) root.classList.add("og-mode");

  // Cookie-free analytics, enabled by analytics.goatcounter in src/languages.json.
  // Never loaded while the build renders the PDF or the preview image.
  var counter = document.querySelector('meta[name="goatcounter"]');
  var endpoint = counter && counter.content;
  if (endpoint && !params.has("pdf") && !params.has("og")) {
    var script = document.createElement("script");
    script.async = true;
    script.src = "https://gc.zgo.at/count.js";
    script.dataset.goatcounter = endpoint;
    document.head.appendChild(script);
  }

  function openAllDetails() {
    document.querySelectorAll("details").forEach(function (d) { d.open = true; });
  }
  if (params.has("pdf")) openAllDetails();
  window.addEventListener("beforeprint", openAllDetails);

  var toc = document.getElementById("toc");
  var parts = Array.prototype.slice.call(document.querySelectorAll("section.part[data-toc]"));
  var sectionLinks = [];

  // Build the sidebar from the parts and their h3 headings.
  parts.forEach(function (part) {
    var li = document.createElement("li");
    li.dataset.part = part.id;
    var a = document.createElement("a");
    a.href = "#" + part.id;
    var num = document.createElement("span");
    num.className = "toc-num";
    num.textContent = part.dataset.num || "";
    var label = document.createElement("span");
    label.textContent = part.dataset.toc;
    a.appendChild(num);
    a.appendChild(label);
    li.appendChild(a);

    var headings = part.querySelectorAll("h3");
    if (headings.length) {
      var ul = document.createElement("ul");
      headings.forEach(function (h, i) {
        if (!h.id) h.id = part.id + "-" + (i + 1);
        var sa = document.createElement("a");
        sa.href = "#" + h.id;
        sa.textContent = h.dataset.toc || h.childNodes[0].textContent.trim();
        var sli = document.createElement("li");
        sli.appendChild(sa);
        ul.appendChild(sli);
        sectionLinks.push({ heading: h, link: sa, part: li });
      });
      li.appendChild(ul);
    }
    if (toc) toc.appendChild(li);
  });

  var partItems = toc ? Array.prototype.slice.call(toc.children) : [];
  var currentAnchor = "";
  var progress = document.querySelector(".topbar-progress");

  // Highlight the part and heading that are currently being read.
  function update() {
    var y = window.scrollY + 120;
    var activePart = null;
    parts.forEach(function (p, i) { if (p.offsetTop <= y) activePart = partItems[i]; });
    partItems.forEach(function (li) { li.classList.toggle("active", li === activePart); });

    var current = null;
    sectionLinks.forEach(function (s) {
      if (s.part === activePart && s.heading.getBoundingClientRect().top + window.scrollY <= y) current = s;
    });
    sectionLinks.forEach(function (s) { s.link.classList.toggle("active", s === current); });
    var partIndex = partItems.indexOf(activePart);
    currentAnchor = current ? current.heading.id : partIndex >= 0 ? parts[partIndex].id : "";

    if (progress) {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      progress.style.width = (max > 0 ? Math.min(100, (window.scrollY / max) * 100) : 0) + "%";
    }
  }

  var ticking = false;
  window.addEventListener("scroll", function () {
    if (!ticking) {
      window.requestAnimationFrame(function () { update(); ticking = false; });
      ticking = true;
    }
  }, { passive: true });
  window.addEventListener("resize", update);
  update();

  // Mobile menu.
  var toggle = document.querySelector(".menu-toggle");
  var scrim = document.querySelector(".scrim");
  function setNav(open) {
    document.body.classList.toggle("nav-open", open);
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }
  if (toggle) toggle.addEventListener("click", function () {
    setNav(!document.body.classList.contains("nav-open"));
  });
  if (scrim) scrim.addEventListener("click", function () { setNav(false); });
  if (toc) toc.addEventListener("click", function (e) {
    if (e.target.closest("a")) setNav(false);
  });
  // Engineering grid on the cover: follows the mouse and keeps drifting after it leaves.
  // Ported from the EngiScrolls useEngineeringGrid hook (same easing and drift constants).
  var cover = document.querySelector(".cover");
  if (cover && window.matchMedia) {
    var motion = window.matchMedia("(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)");
    var g = { frame: 0, prev: 0, x: 0, y: 0, tx: 0, ty: 0, gx: 0, gy: 0, dx: 0, dy: 0, driftX: 0, driftY: 0, followX: 0, followY: 0, drifting: false, inside: 0, pointer: null };
    var FOLLOW_MS = 60;
    // Slower at first, so the grid does not jump to a mouse that has just come in.
    var ENTER_MS = 200;
    var ENTER_FADE_MS = 160;
    // The fastest glide after the mouse has left, in pixels a millisecond.
    var MAX_GLIDE = 0.04;
    // The grid repeats every 128px.
    var CELL = 128;
    var wrap = function (value) { return ((value % CELL) + CELL) % CELL; };
    var limit = function (value) { return Math.min(Math.max(value, -MAX_GLIDE), MAX_GLIDE); };
    var layer = null;
    var lines = null;

    // The moving grid is a layer of its own: a transform repaints nothing, a background position
    // repaints the whole cover on every frame. The style sheet draws the still grid without it.
    var raise = function () {
      if (layer) return;
      layer = document.createElement("span");
      layer.className = "grid-layer";
      layer.setAttribute("aria-hidden", "true");
      lines = document.createElement("i");
      layer.appendChild(lines);
      cover.insertBefore(layer, cover.firstChild);
      cover.setAttribute("data-grid-layer", "");
    };

    var animate = function (time) {
      g.frame = 0;
      var elapsed = g.prev ? Math.min(time - g.prev, 50) : 16;
      g.inside += elapsed;
      var followTime = FOLLOW_MS + ENTER_MS * Math.exp(-g.inside / ENTER_FADE_MS);
      var driftTime = 480;
      var easing = 1 - Math.exp(-elapsed / followTime);
      var driftEasing = 1 - Math.exp(-elapsed / driftTime);
      var cruiseX = g.drifting ? g.dx * 0.006 : 0;
      var cruiseY = g.drifting ? g.dy * 0.006 : 0;
      // Integrate the easing curve so the first drift frame starts at the exit velocity.
      var distX = cruiseX * elapsed + (g.driftX - cruiseX) * driftTime * driftEasing;
      var distY = cruiseY * elapsed + (g.driftY - cruiseY) * driftTime * driftEasing;
      // The grid repeats every 128px, so wrapping is visually continuous.
      g.gx = (g.gx + distX) % 128;
      g.gy = (g.gy + distY) % 128;
      g.driftX += (cruiseX - g.driftX) * driftEasing;
      g.driftY += (cruiseY - g.driftY) * driftEasing;
      g.x += (g.tx - g.x) * easing;
      g.y += (g.ty - g.y) * easing;
      var moving = Math.abs(g.tx - g.x) > 0.05 || Math.abs(g.ty - g.y) > 0.05;
      if (!moving) { g.x = g.tx; g.y = g.ty; }
      g.followX = (g.tx - g.x) / followTime;
      g.followY = (g.ty - g.y) / followTime;
      cover.style.setProperty("--hero-x", g.x + "px");
      cover.style.setProperty("--hero-y", g.y + "px");
      if (lines) lines.style.transform = "translate3d(" + wrap(g.gx + g.x) + "px, " + wrap(g.gy + g.y) + "px, 0)";
      var active = moving || g.drifting || Math.hypot(g.driftX, g.driftY) > 0.0001;
      g.prev = active ? time : 0;
      if (active) g.frame = requestAnimationFrame(animate);
    };

    cover.addEventListener("pointermove", function (e) {
      if (!motion.matches || e.pointerType !== "mouse") return;
      raise();
      if (g.pointer) {
        var mx = e.clientX - g.pointer.x;
        var my = e.clientY - g.pointer.y;
        var dist = Math.hypot(mx, my);
        if (dist >= 2) { g.dx = mx / dist; g.dy = my / dist; }
      } else {
        g.inside = 0;
      }
      g.pointer = { x: e.clientX, y: e.clientY };
      g.drifting = false;
      var b = cover.getBoundingClientRect();
      g.tx = ((e.clientX - b.left) / b.width - 0.5) * 36;
      g.ty = ((e.clientY - b.top) / b.height - 0.5) * 24;
      if (!g.frame) g.frame = requestAnimationFrame(animate);
    }, { passive: true });

    cover.addEventListener("pointerleave", function () {
      if (!motion.matches) return;
      g.pointer = null;
      g.driftX = limit(g.driftX + g.followX);
      g.driftY = limit(g.driftY + g.followY);
      g.followX = g.followY = 0;
      g.drifting = g.dx !== 0 || g.dy !== 0;
      g.tx = g.x;
      g.ty = g.y;
      if (!g.frame && (g.drifting || g.driftX || g.driftY)) g.frame = requestAnimationFrame(animate);
    });

    var resetGrid = function () {
      cancelAnimationFrame(g.frame);
      g.frame = g.prev = g.x = g.y = g.tx = g.ty = g.gx = g.gy = g.dx = g.dy = g.driftX = g.driftY = g.followX = g.followY = 0;
      g.drifting = false;
      g.pointer = null;
      if (layer) cover.removeChild(layer);
      layer = lines = null;
      cover.removeAttribute("data-grid-layer");
      ["--hero-x", "--hero-y"].forEach(function (p) { cover.style.removeProperty(p); });
    };
    if (motion.addEventListener) motion.addEventListener("change", resetGrid);
  }

  // Language switcher: keep the reader's position, since anchors are the same in every language.
  var langSwitch = document.querySelector(".lang-switch");
  if (langSwitch) {
    langSwitch.addEventListener("click", function (e) {
      var link = e.target.closest("a[hreflang]");
      if (link && currentAnchor) link.href = link.href.split("#")[0] + "#" + currentAnchor;
    });
    document.addEventListener("click", function (e) {
      if (langSwitch.open && !langSwitch.contains(e.target)) langSwitch.open = false;
    });
  }

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      setNav(false);
      if (langSwitch) langSwitch.open = false;
    }
  });
})();
