// Colour theme: the visitor's choice, else the system setting. Loaded in <head> before the page
// is drawn, so a dark page never flashes white. Without this script the stylesheet follows the
// system setting on its own, and the theme switch stays hidden.
(() => {
  const KEY = "dashabc-theme";
  const root = document.documentElement;
  const params = new URLSearchParams(window.location.search);
  // The PDF and the link-preview image are always light
  const fixed = params.has("pdf") || params.has("og");
  const system = window.matchMedia("(prefers-color-scheme: dark)");

  const systemTheme = () => (system.matches ? "dark" : "light");
  const stored = () => {
    try {
      const value = window.localStorage.getItem(KEY);
      return value === "dark" || value === "light" ? value : null;
    } catch {
      return null;
    }
  };
  const buttons = () => document.querySelectorAll("[data-theme-toggle]");

  function sync() {
    const dark = root.dataset.theme === "dark";
    for (const button of buttons()) button.setAttribute("aria-pressed", String(dark));
  }

  function set(theme) {
    root.dataset.theme = theme;
    sync();
    document.dispatchEvent(new CustomEvent("dashabc:theme", { detail: theme }));
  }

  function toggle() {
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    try {
      // Choosing what the system shows anyway means following the system again
      if (next === systemTheme()) window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, next);
    } catch {
      // Storage may be off (private mode): the choice then lasts for this page only
    }
    set(next);
  }

  root.dataset.theme = fixed ? "light" : stored() || systemTheme();
  if (fixed) return;

  system.addEventListener("change", () => {
    if (!stored()) set(systemTheme());
  });

  document.addEventListener("DOMContentLoaded", () => {
    for (const button of buttons()) {
      button.hidden = false;
      button.addEventListener("click", toggle);
    }
    sync();
  });
})();
