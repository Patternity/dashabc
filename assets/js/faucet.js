// DashABC Community Faucet page. Reads live data from the faucet API, renders
// the Turnstile check, the claim form, the contribution address with a QR code
// and the public statistics. Holds no secrets: the API URL and the Turnstile
// site key are public values from src/languages.json.

import { renderSVG } from "../vendor/uqr/index.mjs";

const strings = JSON.parse(document.getElementById("faucet-strings").textContent);
const api = document.querySelector('meta[name="faucet-api"]').content.replace(/\/$/, "");
const siteKey = document.querySelector('meta[name="faucet-sitekey"]').content;
const lang = document.documentElement.lang;
const $ = (selector) => document.querySelector(selector);

const DUFFS = 100_000_000;
const dash = (duffs) => {
  const whole = Math.trunc(duffs / DUFFS);
  const fraction = String(duffs % DUFFS).padStart(8, "0").replace(/0+$/, "");
  return `${whole.toLocaleString(lang)}${fraction ? (0.1).toLocaleString(lang).charAt(1) + fraction : ""} tDASH`;
};
const when = (ms) => new Date(ms).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (m, key) => values[key] ?? m);

let status = null;
let token = "";
let widgetId = null;
let idempotencyKey = crypto.randomUUID();

async function request(path, options = {}) {
  const response = await fetch(`${api}${path}`, { ...options, headers: { "content-type": "application/json", ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, body };
}

function showResult(text, kind, link) {
  const box = $("[data-faucet-result]");
  box.textContent = text;
  box.dataset.kind = kind;
  if (link) {
    const a = document.createElement("a");
    a.href = link;
    a.rel = "noopener";
    a.target = "_blank";
    a.textContent = strings.view_tx;
    box.append(" ", a);
  }
}

function errorText(error) {
  const template = strings.errors[error?.code] || strings.errors.unknown;
  return fill(template, { time: error?.retryAt ? when(error.retryAt) : "" });
}

function renderStatus() {
  const s = status;
  $("[data-faucet-availability]").textContent = strings.availability[s.availability] || s.availability;
  $("[data-faucet-availability]").dataset.state = s.availability;

  const button = $("[data-faucet-submit]");
  button.textContent = fill(button.dataset.label, { amount: s.payoutDash });
  button.disabled = s.availability !== "available";

  const address = s.contributionAddress || "";
  $("[data-faucet-contribution]").textContent = address;
  $("[data-faucet-qr]").innerHTML = address ? renderSVG(`dash:${address}`, { border: 1 }) : "";
  // Inserted as markup, so the value from the API must be a number
  $("[data-faucet-matching]").innerHTML = fill(strings.matching_text_html, {
    multiplier: String(Number(s.matching.multiplier)),
    remaining: dash(s.matching.remaining).replace(" tDASH", ""),
  });

  const rows = [
    [strings.stat_availability, strings.availability[s.availability] || s.availability],
    [strings.stat_initial, dash(s.initialFunding)],
    [strings.stat_distributed, dash(s.totalDistributed)],
    [strings.stat_claims, s.successfulClaims.toLocaleString(lang)],
    [strings.stat_community, dash(s.communityContributions)],
    [strings.stat_matching, dash(s.matchingContributions)],
    [strings.stat_free_left, dash(s.remaining.free)],
    [strings.stat_community_left, dash(s.remaining.community)],
    [strings.stat_matched_left, dash(s.remaining.matched)],
    [strings.stat_matching_reserve, dash(s.matching.remaining)],
    [strings.stat_balance, dash(s.operationalBalance)],
    [strings.stat_reset, when(s.nextReset)],
  ];
  const list = $("[data-faucet-stats]");
  list.replaceChildren(...rows.map(([label, value]) => {
    const row = document.createElement("div");
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));
}

async function loadStatus() {
  try {
    const { ok, body } = await request("/api/status");
    if (!ok) throw new Error("status");
    status = body;
    $("[data-faucet-live]").hidden = false;
    $("[data-faucet-offline]").hidden = true;
    renderStatus();
  } catch {
    if (!status) {
      $("[data-faucet-offline]").textContent = strings.errors.network;
      $("[data-faucet-offline]").hidden = false;
    }
  }
}

// The widget follows the page theme; switching the theme draws it again with a fresh check
function renderTurnstile() {
  if (widgetId != null) window.turnstile.remove(widgetId);
  token = "";
  widgetId = window.turnstile.render($("[data-faucet-turnstile]"), {
    sitekey: siteKey,
    action: "claim",
    language: lang,
    theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
    callback: (value) => { token = value; },
    "expired-callback": () => { token = ""; },
    "error-callback": () => { token = ""; },
  });
}

function loadTurnstile() {
  window.onFaucetTurnstile = () => {
    renderTurnstile();
    document.addEventListener("dashabc:theme", renderTurnstile);
  };
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onFaucetTurnstile";
  script.async = true;
  document.head.append(script);
}

// Shows a claim and tells whether its outcome is final
function showClaim(claim) {
  if (claim.status === "failed") showResult(errorText({ code: claim.error }), "error");
  else showResult(strings[`status_${claim.status}`], claim.status === "unknown" ? "info" : "good", claim.explorerUrl);
  return ["confirmed", "failed", "unknown"].includes(claim.status);
}

async function follow(id) {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 6000));
    const { ok, body } = await request(`/api/claim/${id}`);
    if (!ok || showClaim(body)) return;
  }
}

async function claim(event) {
  event.preventDefault();
  const address = $("#faucet-address").value.trim();
  if (!token) return showResult(strings.captcha_needed, "error");

  const button = $("[data-faucet-submit]");
  button.disabled = true;
  showResult(strings.status_checking, "info");

  try {
    const { ok, body } = await request("/api/claim", {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      body: JSON.stringify({ address, token }),
    });
    if (!ok) {
      showResult(errorText(body.error), "error");
    } else if (!showClaim(body)) {
      follow(body.id);
    }
    // A finished request gets a new key; a network failure keeps it, so a retry cannot pay twice
    idempotencyKey = crypto.randomUUID();
  } catch {
    showResult(strings.errors.network, "error");
  } finally {
    token = "";
    if (window.turnstile && widgetId !== null) window.turnstile.reset(widgetId);
    await loadStatus();
    button.disabled = status?.availability !== "available";
  }
}

async function copyAddress() {
  const button = $("[data-faucet-copy]");
  await navigator.clipboard.writeText(status?.contributionAddress || "");
  const label = button.textContent;
  button.textContent = button.dataset.copied;
  setTimeout(() => { button.textContent = label; }, 1500);
}

if (!api || !siteKey) {
  $("[data-faucet-offline]").hidden = false;
} else {
  $("[data-faucet-form]").addEventListener("submit", claim);
  $("[data-faucet-copy]").addEventListener("click", copyAddress);
  loadTurnstile();
  loadStatus();
  setInterval(() => { if (!document.hidden) loadStatus(); }, 60_000);
}
