// Micro-Dashes: small Dash logos with arms and legs that occasionally visit
// decorative spaces of the page. Powered by MicroMascot (pinned npm release,
// copied into assets/vendor by scripts/build.mjs).
import {
  MascotEngine, runner, peekaboo, headingVisitor, buttonHideout, headingEdge,
  retreat, dissolve, dive, pop,
} from "../vendor/micromascot-0.2.0/index.js";

const CONFIG = {
  spawnInterval: [7000, 20000], // ms between visits; frequent, so the gaps between parts come alive
  maxActiveEvents: 1,
  pointerRadius: 28,
  heroSize: 28,
  contentSize: 24,
  heroRunMs: 4600,
  dividerRunMs: 3400,
  peekHoldMs: 700,
  visitHoldMs: 560,
  dividerWeight: 4, // visits between parts are preferred over the cover
  strollExitChance: 0.5, // share of strolls that end with an exit instead of walking off
};

// The cover mascot is always on dark navy; the content one follows the theme (--mdash-day)
const NIGHT = "#3aa9f0";
const mascotColor = (mascot) => mascot === "mdash-night"
  ? NIGHT
  : getComputedStyle(document.documentElement).getPropertyValue("--mdash-day").trim() || "#008de4";
// One of these plays whenever a micro-Dash leaves early (pointer, layout change)
// or ends a stroll on the spot.
const EXITS = {
  retreat: retreat(),
  dissolve: dissolve({ color: ({ mascot }) => mascotColor(mascot) }),
  dive: dive({ color: ({ mascot }) => mascotColor(mascot) }),
  pop: pop({ color: ({ mascot }) => mascotColor(mascot) }),
};

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
// No visitors in the print/PDF and preview-image renders.
const disabled = root.classList.contains("pdf-mode") || root.classList.contains("og-mode");

// Official Dash "D" mark paths (viewBox 0 0 550 550), adapted with arms and legs.
const D_MARK = [
  "M354.55,66.65H167.65l-15.5,86.6,168.7.2c83.1,0,107.6,30.2,106.9,80.2-.4,25.6-11.5,69-16.3,83.1-12.8,37.5-39.1,80.2-137.7,80.1l-164-.1-15.5,86.7h186.5c65.8,0,93.7-7.7,123.4-21.3,65.7-30.5,104.8-95.3,120.5-179.9,23.3-126-5.7-215.6-170.1-215.6",
  "M87,231.55c-49,0-56,31.9-60.6,51.2-6.1,25.2-8.1,35.5-8.1,35.5h191.4c49,0,56-31.9,60.6-51.2,6.1-25.2,8.1-35.5,8.1-35.5Z",
];
const SVG_NS = "http://www.w3.org/2000/svg";

function microDash(color, size) {
  // color is a CSS value: a fixed colour or var(--token)
  return {
    width: size,
    height: size,
    facing: "right",
    poses: {
      run: { selector: ".mdash-body", keyframes: [{ translate: "0 0" }, { translate: "0 -1px" }, { translate: "0 0" }], timing: { duration: 200, iterations: Infinity } },
      walk: { selector: ".mdash-body", keyframes: [{ rotate: "-3deg" }, { rotate: "3deg" }, { rotate: "-3deg" }], timing: { duration: 300, iterations: Infinity } },
      wave: { selector: ".mdash-arm", keyframes: [{ transform: "rotate(0)" }, { transform: "rotate(-110deg)" }, { transform: "rotate(0)" }], timing: { duration: 360, iterations: 2 } },
    },
    render(document) {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("class", "mdash");
      const el = (parent, tag, attrs) => {
        const node = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        parent.append(node);
        return node;
      };
      const body = el(svg, "g", { class: "mdash-body" });
      body.style.transformOrigin = "12px 20px";
      const limbs = el(body, "g", { fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" });
      el(limbs, "path", { class: "mdash-leg-a", d: "M9.6 18v3.6h1.3" }).style.transformOrigin = "9.6px 18px";
      el(limbs, "path", { class: "mdash-leg-b", d: "M14.4 18v3.6h1.3" }).style.transformOrigin = "14.4px 18px";
      el(limbs, "path", { class: "mdash-arm", d: "M20.4 11l2.4 2.2" }).style.transformOrigin = "20.4px 11px";
      el(limbs, "path", { d: "M6.4 16.6l-2.2 2.1" });
      const mark = el(body, "g", { transform: "translate(2.2 0.9) scale(0.0345)", fill: "currentColor" });
      svg.style.color = color;
      for (const d of D_MARK) el(mark, "path", { d });
      return svg;
    },
  };
}

// A behavior restricted to one mascot and an explicit set of habitats.
function only(behavior, mascot, habitats, weight = 1) {
  return {
    ...behavior,
    weight,
    eligible: ({ selection, habitat }) => selection.mascot === mascot && habitats.includes(habitat.id),
  };
}

// Walks in, stops somewhere in the middle, waves, then walks on or leaves with an exit.
function stroll({ duration, exitChance }) {
  return {
    habitats: ["horizontal-path"],
    async run({ area, size, move, pose, wait, exit }) {
      const y = area.height - size.height;
      const stop = Math.round(area.width * (0.3 + Math.random() * 0.4));
      pose("walk");
      await move([{ x: -size.width, y }, { x: stop, y }], { duration: duration * 0.55, facing: "right" });
      pose("wave");
      await wait(800);
      if (Math.random() < exitChance) {
        await exit();
        return;
      }
      pose("walk");
      await move([{ x: stop, y }, { x: area.width, y }], { duration: duration * 0.55, facing: "right" });
    },
  };
}

// Preview only: walks to the middle and leaves with the given exit.
function exitShowcase(name, { duration }) {
  return {
    habitats: ["horizontal-path"],
    async run({ area, size, move, pose, wait, exit }) {
      const y = area.height - size.height;
      pose("walk");
      await move([{ x: -size.width, y }, { x: Math.round(area.width / 2), y }], { duration: duration * 0.55, facing: "right" });
      await wait(250);
      await exit(name);
    },
  };
}

// Crosses from right to left while still facing right, so the "D" is never mirrored.
function moonwalk({ duration }) {
  return {
    habitats: ["horizontal-path"],
    async run({ area, size, move, pose }) {
      const y = area.height - size.height;
      pose("walk");
      await move([{ x: area.width, y }, { x: -size.width, y }], { duration: duration * 1.3, facing: "right" });
    },
  };
}

function createEngine() {
  const engine = new MascotEngine({
    spawnInterval: CONFIG.spawnInterval,
    maxActiveEvents: CONFIG.maxActiveEvents,
    pointerRadius: CONFIG.pointerRadius,
    scroll: "follow", // stay with the page while it scrolls instead of vanishing
    // Surface engine errors in the preview panel mode; stay silent for readers.
    onError: params.get("microbots") === "preview" ? (error) => console.error("MicroMascot:", error) : undefined,
  });
  for (const [id, exit] of Object.entries(EXITS)) engine.registerExit(id, exit);
  engine.registerMascot("mdash-night", microDash(NIGHT, CONFIG.heroSize));
  engine.registerMascot("mdash-day", microDash("var(--mdash-day)", CONFIG.contentSize));

  const cover = document.querySelector(".cover");
  const coverMain = cover?.querySelector(".cover-main");
  const rail = cover?.querySelector('[data-microbot-site="cover-rail"]');
  const pdfButton = cover?.querySelector('[data-microbot-site="cover-pdf-edge"]');
  const heading = cover?.querySelector('[data-microbot-site="cover-heading"]');
  const kicker = cover?.querySelector(".kicker");
  const coverHabitats = [];

  if (rail) {
    engine.registerHabitat({ id: "cover-rail", element: rail, type: "horizontal-path", behaviors: ["cover-run"] });
    coverHabitats.push("cover-rail");
  }
  if (pdfButton && coverMain) {
    engine.registerHabitat({
      id: "cover-pdf-edge", element: pdfButton, type: "button-hideout", behaviors: ["cover-peek"],
      geometry(anchor, size) {
        const area = buttonHideout(anchor, size);
        return area && area.left + area.width <= coverMain.getBoundingClientRect().right ? area : undefined;
      },
    });
    coverHabitats.push("cover-pdf-edge");
  }
  if (heading && kicker) {
    engine.registerHabitat({
      id: "cover-heading", element: heading, type: "heading", behaviors: ["cover-visit"],
      geometry(anchor, size) {
        const area = headingEdge(anchor, size);
        if (!area) return undefined;
        // Stay to the right of the kicker text that sits above the heading.
        const range = document.createRange();
        range.selectNodeContents(kicker);
        const left = Math.max(anchor.left, range.getBoundingClientRect().right + 12);
        const width = Math.min(140, anchor.right - left);
        return width > 0 ? { ...area, left, width } : undefined;
      },
    });
    coverHabitats.push("cover-heading");
  }

  // The empty gaps above the divider line between parts.
  const dividers = [...document.querySelectorAll(".part + .part")];
  const dividerIds = dividers.map((section) => `gap-${section.id}`);
  dividers.forEach((section, i) => {
    engine.registerHabitat({
      id: dividerIds[i], element: section, type: "horizontal-path",
      behaviors: ["gap-run", "gap-stroll", "gap-moonwalk", ...Object.keys(EXITS).map((id) => `gap-exit-${id}`)],
    });
  });

  engine.registerBehavior("cover-run", only(runner({ duration: CONFIG.heroRunMs }), "mdash-night", coverHabitats));
  engine.registerBehavior("cover-peek", only(peekaboo({ hold: CONFIG.peekHoldMs }), "mdash-night", coverHabitats));
  engine.registerBehavior("cover-visit", only(headingVisitor({ hold: CONFIG.visitHoldMs }), "mdash-night", coverHabitats));
  engine.registerBehavior("gap-run", only(runner({ duration: CONFIG.dividerRunMs }), "mdash-day", dividerIds, CONFIG.dividerWeight));
  engine.registerBehavior("gap-stroll", only(stroll({ duration: CONFIG.dividerRunMs * 1.6, exitChance: CONFIG.strollExitChance }), "mdash-day", dividerIds, CONFIG.dividerWeight));
  engine.registerBehavior("gap-moonwalk", only(moonwalk({ duration: CONFIG.dividerRunMs }), "mdash-day", dividerIds, CONFIG.dividerWeight));

  // Exit showcases run only from the preview panel, never from the schedule.
  const showcase = { exit: null };
  for (const id of Object.keys(EXITS)) {
    engine.registerBehavior(`gap-exit-${id}`, {
      ...exitShowcase(id, { duration: CONFIG.dividerRunMs * 1.6 }),
      eligible: ({ selection, habitat }) => showcase.exit === id && selection.mascot === "mdash-day" && dividerIds.includes(habitat.id),
    });
  }

  return { engine, dividerIds, showcase };
}

// ?microbots=preview shows a small panel that triggers each visit on demand.
function mountPreview(engine, dividerIds, showcase) {
  const panel = document.createElement("div");
  panel.className = "mdash-preview";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "Micro-Dash preview");
  const status = document.createElement("output");
  const nearestGap = () => {
    // The divider closest to the middle of the screen.
    let best;
    let bestDistance = Infinity;
    for (const id of dividerIds) {
      const section = document.getElementById(id.slice(4));
      const distance = Math.abs(section.getBoundingClientRect().top - window.innerHeight / 2);
      if (distance < bestDistance) { best = id; bestDistance = distance; }
    }
    return best;
  };
  const actions = [
    ["Cover: run", () => ({ habitat: "cover-rail", behavior: "cover-run" })],
    ["Cover: peek", () => ({ habitat: "cover-pdf-edge", behavior: "cover-peek" })],
    ["Cover: visit", () => ({ habitat: "cover-heading", behavior: "cover-visit" })],
    ["Gap: run", () => ({ habitat: nearestGap(), behavior: "gap-run" })],
    ["Gap: stroll", () => ({ habitat: nearestGap(), behavior: "gap-stroll" })],
    ["Gap: moonwalk", () => ({ habitat: nearestGap(), behavior: "gap-moonwalk" })],
    ...Object.keys(EXITS).map((id) => [`Exit: ${id}`, () => ({ habitat: nearestGap(), behavior: `gap-exit-${id}` }), id]),
  ];
  for (const [label, request, exit] of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", async () => {
      showcase.exit = exit ?? null;
      const event = engine.trigger(request());
      showcase.exit = null;
      status.textContent = event ? "playing…" : "not visible here";
      if (event) {
        const outcome = await event.finished;
        status.textContent = outcome.status + (outcome.reason ? ": " + outcome.reason : "");
      }
    });
    panel.append(button);
  }
  panel.append(status);
  document.body.append(panel);
}

if (!disabled) {
  const { engine, dividerIds, showcase } = createEngine();
  if (params.get("microbots") === "preview") mountPreview(engine, dividerIds, showcase);
  else engine.start();
  window.addEventListener("pagehide", (event) => { if (!event.persisted) engine.destroy(); });
}
