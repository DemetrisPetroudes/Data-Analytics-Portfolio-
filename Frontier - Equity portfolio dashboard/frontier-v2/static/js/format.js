// Number and date formatting, and a tiny DOM helper. Text always goes in as text, never HTML.
const minus = (s) => s.replace("-", "−");
export const pct = (v, d = 1) => (v == null || !isFinite(v) ? "n/a" : minus((v * 100).toFixed(d)) + "%");
export const signed = (v, d = 1) => (v == null || !isFinite(v) ? "n/a" : (v * 100 >= 0.5 * 10 ** -d ? "+" : "") + pct(v, d));
export const num = (v, d = 2) => (v == null || !isFinite(v) ? "n/a" : minus(v.toFixed(d)));
export const usd = (v) => "$" + Math.round(v).toLocaleString("en-US");
export const usdShort = (v) => v >= 1e9 ? `$${+(v / 1e9).toFixed(2)}bn` : v >= 1e6 ? `$${+(v / 1e6).toFixed(2)}m` : v >= 1e4 ? `$${+(v / 1e3).toFixed(0)}k` : usd(v);
export const tone = (v) => (v == null ? "" : v >= 0 ? "up" : "down");
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const MON = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
export const day = (d) => DAY.format(d instanceof Date ? d : new Date(d));
export const month = (d) => MON.format(d instanceof Date ? d : new Date(d));

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export function setFill(range) {
  range.style.setProperty("--p", ((range.value - range.min) / (range.max - range.min)) * 100 + "%");
}
