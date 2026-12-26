// App shell: portfolio state, the holdings panel, routing and server calls.
import { $, day, h, num, setFill, usd } from "./format.js";
import { initGuide } from "./guide.js";
import { views } from "./views.js";

const KEY = "frontier.portfolio";
export const app = {
  setup: null,
  holdings: [],                 // [{ t: ticker, w: weight in per cent }]
  total: 100000,
  mix: null,                    // weights picked in the optimiser, or null
  optimiser: { objective: "sharpe", min: 1, max: 40, exclude: new Set(), mode: "Moderate" },
  forecast: { horizon: 252, paths: 50000, band: "5_95", source: "mine" },
  window: "3Y",
  names: new Map(),
};
export const weights = () => Object.fromEntries(app.holdings.filter((x) => x.w > 0).map((x) => [x.t, x.w]));
export const body = (extra = {}) => ({ weights: weights(), total_value: app.total, ...extra });

// ── Server calls: identical requests are answered from memory ─────────────────
const memo = new Map();
const showDate = (d) => { if (d) $("#asof").textContent = "Prices to " + day(d); };
export async function post(path, payload, { fresh = false } = {}) {
  const key = path + JSON.stringify(payload);
  if (!fresh && memo.has(key)) return memo.get(key);
  let res;
  try {
    res = await fetch("/api/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  } catch { throw new Error("The server did not answer. It may be waking up: try again in a few seconds."); }
  showDate(res.headers.get("X-Prices-To"));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "The server could not work with these settings.");
  if (memo.size > 40) memo.delete(memo.keys().next().value);
  memo.set(key, data);
  return data;
}

// ── Toast ─────────────────────────────────────────────────────────────────────
let toastTimer;
export function toast(text, undo, ms = undo ? 7000 : 3200) {
  const el = $("#toast");
  el.replaceChildren(h("span", {}, text), undo ? h("button", { onclick: () => { undo(); el.classList.remove("on"); } }, "Undo") : "");
  el.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("on"), ms);
}

// ── Portfolio state ───────────────────────────────────────────────────────────
const encode = () => app.holdings.map((x) => `${x.t}:${+x.w.toFixed(2)}`).join(",");
function save() {
  try { localStorage.setItem(KEY, JSON.stringify({ holdings: app.holdings, total: app.total })); } catch { /* private window */ }
}
function load() {
  const known = new Set(app.setup.universe.map((u) => u.ticker));
  const clean = (list) => list.map(({ t, w }) => ({ t, w: +w })).filter((x) => known.has(x.t) && x.w >= 0 && x.w <= 100);
  const q = new URLSearchParams(location.search);
  if (q.get("p")) {
    const list = clean(q.get("p").split(",").map((s) => { const [t, w] = s.split(":"); return { t, w }; }));
    if (list.length) { app.holdings = [...new Map(list.map((x) => [x.t, x])).values()]; app.total = Math.max(1, +q.get("v") || 100000); history.replaceState(null, "", location.pathname + location.hash); save(); return; }
  }
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(s?.holdings)) { app.holdings = clean(s.holdings); app.total = s.total > 0 ? +s.total : 100000; return; }
  } catch { /* unreadable or blocked storage: use the sample */ }
  sample();
}
const sample = () => { app.holdings = Object.entries(app.setup.sample).map(([t, w]) => ({ t, w })); };

let timer;
export function changed({ now = false } = {}) {
  app.mix = null; app.forecast.source = "mine";
  const held = new Set(app.holdings.map((x) => x.t));
  for (const t of app.optimiser.exclude) if (!held.has(t)) app.optimiser.exclude.delete(t);
  save(); drawSum();
  clearTimeout(timer); timer = setTimeout(refresh, now ? 0 : 160);
}
/** Replace the whole portfolio and offer to undo it. */
export function replace(holdings, message) {
  const before = app.holdings.map((x) => ({ ...x }));
  app.holdings = holdings; drawHoldings(); changed({ now: true });
  toast(message, () => { app.holdings = before; drawHoldings(); changed({ now: true }); });
}

// ── Holdings panel ────────────────────────────────────────────────────────────
// Slider travel is the square root of the weight, so 1% to 10% gets most of the precision.
const toSlide = (w) => Math.sqrt(Math.min(100, w) / 100) * 1000, fromSlide = (s) => Math.round((s / 1000) ** 2 * 1000) / 10;

function row(x) {
  const name = app.names.get(x.t);
  const range = h("input", { type: "range", min: "0", max: "1000", step: "1", "aria-label": `${name} weight` });
  const box = h("input", { type: "text", inputmode: "decimal", "aria-label": `${name} weight, per cent` });
  const show = () => { range.value = toSlide(x.w); range.setAttribute("aria-valuetext", num(x.w, 1) + " per cent"); setFill(range); box.value = num(x.w, 2).replace(/\.?0+$/, "") + "%"; };
  range.addEventListener("input", () => { x.w = fromSlide(+range.value); show(); changed(); });
  range.addEventListener("keydown", (e) => {
    const d = { ArrowLeft: -0.5, ArrowDown: -0.5, ArrowRight: 0.5, ArrowUp: 0.5, PageUp: 5, PageDown: -5 }[e.key];
    if (d) { e.preventDefault(); x.w = Math.max(0, Math.min(100, +(x.w + d).toFixed(2))); show(); changed(); }
  });
  box.addEventListener("focus", () => box.select());
  box.addEventListener("keydown", (e) => { if (e.key === "Enter") box.blur(); });
  box.addEventListener("change", () => { const v = parseFloat(box.value.replace(",", ".")); if (isFinite(v)) { x.w = Math.max(0, Math.min(100, v)); changed(); } show(); });
  show();
  return h("li", { "data-t": x.t }, h("b", { title: name }, x.t), range, box,
    h("button", { class: "x", "aria-label": `Remove ${name}`, onclick: () => replace(app.holdings.filter((y) => y !== x), `Removed ${x.t}.`) }, cross()));
}
export function cross() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 16 16"); s.setAttribute("width", "14"); s.setAttribute("height", "14"); s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(s.namespaceURI, "path"); p.setAttribute("d", "M3.5 3.5l9 9M12.5 3.5l-9 9"); p.setAttribute("stroke", "currentColor"); p.setAttribute("stroke-width", "2"); p.setAttribute("stroke-linecap", "round");
  s.append(p); return s;
}
function drawHoldings() {
  $("#holdings").replaceChildren(...(app.holdings.length ? app.holdings.map(row) : [h("li", { class: "none" }, "No holdings yet. Search above to add the first one, or load the sample portfolio.")]));
  drawSum();
}
function drawSum() {
  const total = app.holdings.reduce((s, x) => s + x.w, 0), ok = Math.abs(total - 100) < 0.5, n = app.holdings.length;
  $("#sum").replaceChildren(...(n ? [h("span", {}, `${n} holding${n > 1 ? "s" : ""}, `, h("b", {}, num(total, 1) + "%"), ok ? " allocated" : " of 100%"),
    ok || total <= 0 ? "" : h("button", { class: "btn small", onclick: () => replace(app.holdings.map((x) => ({ ...x, w: +((x.w / total) * 100).toFixed(2) })), "Weights rescaled to 100%.") }, "Rescale to 100%")] : []));
  $("#panel-toggle-text").textContent = n ? `Portfolio: ${n} holdings, ${num(total, 0)}%` : "Portfolio: add holdings";
}

function initCombo() {
  const input = $("#add"), list = $("#add-list"); let hits = [], on = 0;
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); };
  const mark = () => { [...list.children].forEach((li, i) => li.setAttribute("aria-selected", i === on)); const li = list.children[on]; if (li?.id) { input.setAttribute("aria-activedescendant", li.id); li.scrollIntoView({ block: "nearest" }); } };
  const add = (u) => {
    if (!u) return;
    // A new holding takes whatever is unallocated, or an equal share if the book is full.
    const used = app.holdings.reduce((s, x) => s + x.w, 0), free = 100 - used;
    const w = free >= 0.5 ? Math.min(free, 10) : +(100 / (app.holdings.length + 1)).toFixed(1);
    app.holdings.push({ t: u.ticker, w: +w.toFixed(2) }); input.value = ""; close(); drawHoldings(); changed({ now: true });
    $("#holdings").lastElementChild.scrollIntoView({ block: "nearest" });
  };
  const open = () => {
    const q = input.value.trim().toLowerCase(), held = new Set(app.holdings.map((x) => x.t));
    const pool = app.setup.universe.filter((u) => !held.has(u.ticker));
    // Exact ticker first, then ticker prefix, then names with a word starting this way, then anything.
    const rank = ({ ticker, name }) => { const t = ticker.toLowerCase(), n = name.toLowerCase(); return t === q ? 0 : n.startsWith(q) ? 1 : t.startsWith(q) ? 2 : n.includes(" " + q) ? 3 : n.includes(q) ? 4 : 9; };
    hits = (q ? pool.map((u) => [rank(u), u]).filter(([k]) => k < 9).sort((a, b) => a[0] - b[0]).map(([, u]) => u) : pool).slice(0, 60);
    on = 0;
    list.replaceChildren(...(hits.length ? hits.map((u, i) => h("li", { role: "option", id: "opt-" + i, onpointerdown: (e) => { e.preventDefault(); add(u); } }, h("b", {}, u.ticker), h("span", {}, u.name))) : [h("li", { class: "none" }, "No match among the supported large caps.")]));
    list.hidden = false; input.setAttribute("aria-expanded", "true"); mark();
  };
  input.addEventListener("input", open); input.addEventListener("focus", open); input.addEventListener("blur", close);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (list.hidden) return open(); on = (on + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length; mark(); }
    else if (e.key === "Enter" && !list.hidden) { e.preventDefault(); add(hits[on]); } else if (e.key === "Escape") close();
  });
}

// ── Routing ───────────────────────────────────────────────────────────────────
let current, name;
function route() {
  const next = views[location.hash.slice(1)] ? location.hash.slice(1) : "performance";
  for (const a of document.querySelectorAll(".views a")) a.hash === "#" + next ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  if (next !== name) { current?.unmount?.(); current = null; name = next; scrollTo(0, 0); }
  refresh();
}
export function refresh() {
  const root = $("#view");
  if (!Object.keys(weights()).length) {
    current?.unmount?.(); current = null;
    root.replaceChildren(h("div", { class: "stage empty" }, h("h1", {}, "Build a portfolio to see how it would have behaved."), h("p", { class: "sub" }, "Add companies and weights in the portfolio panel, or start from a 16-stock sample."),
      h("button", { class: "btn pick", onclick: () => { sample(); drawHoldings(); changed({ now: true }); } }, "Load sample portfolio")));
    return;
  }
  if (!current) { current = views[name]; root.replaceChildren(); current.mount(root); }
  current.update();
}

async function start() {
  try {
    const res = await fetch("/api/setup"); if (!res.ok) throw 0;
    app.setup = await res.json();
  } catch {
    $("#view").replaceChildren(h("div", { class: "stage empty" }, h("h1", {}, "The server did not answer."), h("p", { class: "sub" }, "Free hosting sleeps when idle and takes up to a minute to wake."), h("button", { class: "btn", onclick: () => location.reload() }, "Try again")));
    return;
  }
  app.names = new Map(app.setup.universe.map((u) => [u.ticker, u.name]));
  showDate(app.setup.as_of);
  load(); drawHoldings(); initCombo(); initGuide();

  const total = $("#total"), showTotal = () => { total.value = Math.round(app.total).toLocaleString("en-US"); };
  showTotal();
  total.addEventListener("change", () => { const v = parseFloat(total.value.replace(/[^\d.]/g, "")); if (v > 0) { app.total = Math.min(v, 1e12); save(); refresh(); } showTotal(); });
  total.addEventListener("keydown", (e) => { if (e.key === "Enter") total.blur(); });
  $("#clear").addEventListener("click", () => app.holdings.length && replace([], "Cleared the portfolio."));
  $("#sample").addEventListener("click", () => replace(Object.entries(app.setup.sample).map(([t, w]) => ({ t, w })), "Loaded the sample portfolio."));
  $("#copy-link").addEventListener("click", async () => {
    const url = `${location.origin}/?p=${encode()}&v=${Math.round(app.total)}${location.hash}`;
    try { await navigator.clipboard.writeText(url); toast("Link copied. It opens this exact portfolio."); } catch {
      // Clipboard access is blocked inside some embeds, such as the huggingface.co page.
      const box = h("input", { type: "text", readonly: "", "aria-label": "Link to this portfolio" }); box.value = url;
      toast(["Copy this link: ", box], null, 20000); box.focus(); box.select();
    }
  });
  $(".skip").addEventListener("click", (e) => { e.preventDefault(); $("#view").focus(); });
  $("#panel-toggle").addEventListener("click", (e) => { const open = $("#panel").classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", open); });
  if (app.setup.live) {
    const b = $("#reload"); b.hidden = false;
    b.addEventListener("click", async () => {
      b.disabled = true; await fetch("/api/reload", { method: "POST" }).catch(() => {}); memo.clear();
      await Promise.resolve(current?.update?.()); b.disabled = false; toast("Prices reloaded.");
    });
  }
  await document.fonts.load("500 13px Archivo").catch(() => {});
  addEventListener("hashchange", route); route();
}
export { drawHoldings };
start();
