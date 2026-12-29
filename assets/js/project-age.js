// How old something is, in words, for <span data-age-since="YYYY-MM-DD"> in the guide.
// The build fills the text in (scripts/build.mjs, so the PDF has it too), and the page
// updates it again when it is opened later, so the sentence never goes stale.

// In the last three months before an anniversary the age reads "almost N".
const ALMOST_DAYS = 92;
const DAY = 86400000;

// strings: { almost: "almost {n} {unit} old", exact: "{n} {unit} old", unit: { one, other, ... } },
// with the plural forms of the language (Intl.PluralRules categories).
export function projectAge(since, now, lang, strings) {
  const [y, m, d] = since.split("-").map(Number);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let years = now.getUTCFullYear() - y;
  if (today < Date.UTC(now.getUTCFullYear(), m - 1, d)) years -= 1;
  const almost = Date.UTC(y + years + 1, m - 1, d) - today <= ALMOST_DAYS * DAY;
  const n = almost ? years + 1 : years;
  const unit = strings.unit[new Intl.PluralRules(lang).select(n)] ?? strings.unit.other;
  return (almost ? strings.almost : strings.exact).replace("{n}", String(n)).replace("{unit}", unit);
}

if (typeof document !== "undefined") {
  for (const el of document.querySelectorAll("[data-age-since][data-age-strings]")) {
    const text = projectAge(el.dataset.ageSince, new Date(), document.documentElement.lang, JSON.parse(el.dataset.ageStrings));
    if (el.textContent !== text) el.textContent = text;
  }
}
