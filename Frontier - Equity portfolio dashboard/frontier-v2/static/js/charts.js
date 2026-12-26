// Canvas charts for the stage. Each takes a wrapper element, owns its canvas, redraws on
// resize, and works with pointer and arrow keys. Values shown on hover also exist as text
// in the page, so nothing depends on hovering.
import { $, day, h, month, num, pct, signed, usd, usdShort } from "./format.js";

const css = getComputedStyle(document.documentElement);
const C = Object.fromEntries(["stage", "stage-2", "stage-line", "on-stage", "on-stage-2", "mine", "pick", "bench", "up-stage", "down-stage"]
  .map((k) => [k.replace(/-(\w)/g, (_, c) => c.toUpperCase()), css.getPropertyValue("--" + k).trim()]));
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const easeOut = (t) => 1 - (1 - t) ** 4;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rgba = (hex, a) => `rgb(${parseInt(hex.slice(1, 3), 16)} ${parseInt(hex.slice(3, 5), 16)} ${parseInt(hex.slice(5, 7), 16)} / ${a})`;

function ticks(lo, hi, count) {
  const raw = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toPrecision(10));
  return out;
}

// ── Shared tooltip ────────────────────────────────────────────────────────────
const tip = $("#tip");
export function showTip(x, y, head, rows) {
  tip.replaceChildren(h("div", { class: "h" }, head), ...rows.map(([label, value, color]) =>
    h("div", { class: "r" }, color && h("i", { style: { "--c": color } }), label, h("b", {}, value))));
  tip.hidden = false;
  const w = tip.offsetWidth, t = tip.offsetHeight;
  const left = x + 18 + w > innerWidth - 8 ? x - w - 18 : x + 18;
  tip.style.transform = `translate(${Math.round(Math.max(8, left))}px, ${Math.round(clamp(y - t / 2, 8, innerHeight - t - 8))}px)`;
}
export const hideTip = () => { tip.hidden = true; };

// ── Base ──────────────────────────────────────────────────────────────────────
class Chart {
  constructor(wrap, label, height) {
    this.wrap = wrap;
    this.height = height;
    this.canvas = h("canvas", { tabindex: "0", role: "img", "aria-label": label });
    this.ctx = this.canvas.getContext("2d");
    wrap.replaceChildren(this.canvas);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(wrap);
    const cv = this.canvas;
    cv.addEventListener("pointermove", (e) => this.move?.(this.at(e), e));
    cv.addEventListener("pointerdown", (e) => { cv.setPointerCapture(e.pointerId); this.down?.(this.at(e), e); });
    cv.addEventListener("pointerup", (e) => this.up?.(this.at(e), e));
    cv.addEventListener("pointercancel", () => this.leave?.());
    cv.addEventListener("pointerleave", () => this.leave?.());
    cv.addEventListener("blur", () => this.leave?.());
    cv.addEventListener("keydown", (e) => {
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (dir && this.step) { e.preventDefault(); this.step(dir * (e.shiftKey ? 10 : 1)); }
      if (e.key === "Escape") this.escape?.();
    });
  }
  at(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  resize() {
    const w = Math.round(this.wrap.clientWidth), H = typeof this.height === "function" ? this.height(w) : this.height;
    if (!w || (w === this.w && H === this.H)) return;
    this.w = w; this.H = H;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.canvas.width = w * dpr; this.canvas.height = H * dpr;
    this.canvas.style.height = H + "px";
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.layers = null;
    this.draw();
  }
  destroy() { this.observer.disconnect(); cancelAnimationFrame(this.raf); this.dead = true; hideTip(); }
  describe(text) { this.canvas.setAttribute("aria-label", text); }
  animate(ms, fn, done) {
    cancelAnimationFrame(this.raf);
    if (calm.matches || document.hidden) { fn(1); done?.(); return; }
    const t0 = performance.now();
    const tick = (now) => {
      const t = clamp((now - t0) / ms, 0, 1);
      fn(t);
      if (t < 1) this.raf = requestAnimationFrame(tick); else done?.();
    };
    this.raf = requestAnimationFrame(tick);
  }
  text(s, x, y, { color = C.onStage2, align = "left", weight = 500, size = 12.5, base = "middle", halo = false } = {}) {
    const c = this.ctx;
    c.font = `${weight} ${size}px Archivo, sans-serif`;
    c.textAlign = align; c.textBaseline = base;
    if (halo) { c.strokeStyle = C.stage; c.lineWidth = 5; c.lineJoin = "round"; c.strokeText(s, x, y); }
    c.fillStyle = color; c.fillText(s, x, y);
  }
  line(x1, y1, x2, y2, color = C.stageLine, width = 1, dash = []) {
    const c = this.ctx;
    c.beginPath(); c.setLineDash(dash); c.moveTo(x1, y1); c.lineTo(x2, y2);
    c.strokeStyle = color; c.lineWidth = width; c.stroke(); c.setLineDash([]);
  }
  trace(n, px, py, color, width, dash = []) {
    const c = this.ctx;
    c.beginPath();
    for (let i = 0; i < n; i++) i ? c.lineTo(px(i), py(i)) : c.moveTo(px(i), py(i));
    c.strokeStyle = color; c.lineWidth = width; c.lineJoin = "round"; c.setLineDash(dash); c.stroke(); c.setLineDash([]);
  }
  dot(x, y, r, color, ring = C.stage) {
    const c = this.ctx;
    c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = color; c.fill(); c.strokeStyle = ring; c.lineWidth = 2; c.stroke();
  }
}

// ── Index lines: portfolio against benchmark, with optional drawdown strip ─────
export class LineChart extends Chart {
  constructor(wrap, { height = 400, drawdown = false, color = C.mine, name = "Portfolio", bench = "Benchmark" } = {}) {
    super(wrap, "Cumulative index chart", height);
    Object.assign(this, { drawdown, color, name, bench, cursor: null, range: null, shown: 1 });
  }
  set(data) {
    const prev = this.data && this.data.portfolio.length === data.portfolio.length && this.data.dates[0] === data.dates[0] ? this.now() : null;
    this.data = data; this.range = null; this.from = prev; this.mixT = prev ? 0 : 1; this.shown = 1;
    this.dd = drawdowns(data.portfolio);
    const last = data.portfolio.length - 1;
    this.describe(`${this.name} against ${this.bench}, ${day(data.dates[0])} to ${day(data.dates[last])}. Both start at 100; the portfolio ends at ${num(data.portfolio[last], 1)}` +
      (data.benchmark ? ` and the benchmark at ${num(data.benchmark[last], 1)}.` : "."));
    if (prev) this.animate(300, (t) => { this.mixT = easeOut(t); this.draw(); }); else this.draw();
  }
  now() {
    if (this.mixT >= 1 || !this.from) return { portfolio: this.data.portfolio, dom: this.domain(this.data) };
    const dom = this.domain(this.data);
    return { portfolio: this.data.portfolio.map((v, i) => lerp(this.from.portfolio[i], v, this.mixT)), dom: dom.map((v, i) => lerp(this.from.dom[i], v, this.mixT)) };
  }
  domain(d) {
    let lo = 100, hi = 100;
    for (const s of [d.portfolio, d.benchmark || []]) for (const v of s) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const pad = (hi - lo) * 0.06 || 1;
    return [lo - pad, hi + pad];
  }
  replay() {
    this.cursor = null; this.range = null; hideTip();
    this.animate(Math.min(4200, 1600 + this.data.dates.length * 12), (t) => { this.shown = t; this.draw(); });
  }
  geometry() {
    const right = this.w < 560 ? 52 : 116;
    const strip = this.drawdown ? 74 : 0;
    return { l: 44, r: this.w - right, t: 12, b: this.H - 28 - (strip ? strip + 18 : 0), s0: this.H - 28 - strip, s1: this.H - 28 };
  }
  draw() {
    if (!this.data || !this.w) return;
    const { ctx: c, data: d } = this, g = this.geometry(), n = d.dates.length;
    const { portfolio, dom: [lo, hi] } = this.now();
    const X = (i) => g.l + (i / (n - 1)) * (g.r - g.l), Y = (v) => g.b - ((v - lo) / (hi - lo)) * (g.b - g.t);
    this.X = X;
    c.clearRect(0, 0, this.w, this.H);
    for (const t of ticks(lo, hi, 5)) {
      this.line(g.l, Y(t), g.r, Y(t), t === 100 ? C.onStage2 : C.stageLine);
      this.text(num(t, 0), g.l - 10, Y(t), { align: "right" });
    }
    this.dateAxis(X, n, g.b + (this.drawdown ? 0 : 18), g);
    if (this.range) {
      const [a, b] = this.range.map(X).sort((p, q) => p - q);
      c.fillStyle = rgba(C.onStage, 0.11); c.fillRect(a, g.t, b - a, (this.drawdown ? g.s1 : g.b) - g.t);
    }
    const upto = Math.max(2, Math.round(1 + this.shown * (n - 1)));
    if (d.benchmark) this.trace(upto, X, (i) => Y(d.benchmark[i]), C.bench, 1.75, [5, 4]);
    this.trace(upto, X, (i) => Y(portfolio[i]), this.color, 2.5);
    // End labels, nudged apart when the lines finish close together.
    const e = upto - 1;
    let yp = Y(portfolio[e]), yb = d.benchmark ? Y(d.benchmark[e]) : null;
    this.dot(X(e), yp, 4.5, this.color);
    if (yb != null && Math.abs(yp - yb) < 34) { const mid = (yp + yb) / 2, s = yp <= yb ? -1 : 1; yp = mid + s * 17; yb = mid - s * 17; }
    const label = (y, name, v, color) => {
      const x = X(e) + 10;
      if (this.w >= 560) { this.text(name, x, y - 7, { color: C.onStage2, halo: true }); this.text(num(v, 1), x, y + 8, { color, weight: 640, size: 14, halo: true }); }
      else this.text(num(v, 0), x, y, { color, weight: 640, halo: true });
    };
    label(yp, this.name, portfolio[e], C.onStage);
    if (yb != null) label(yb, this.bench, d.benchmark[e], C.onStage);
    if (this.drawdown) {
      const worst = Math.min(...this.dd, -0.01), S = (v) => g.s0 + (v / worst) * (g.s1 - g.s0);
      this.line(g.l, g.s0, g.r, g.s0, C.onStage2);
      c.beginPath(); c.moveTo(X(0), g.s0);
      for (let i = 0; i < n; i++) c.lineTo(X(i), S(this.dd[i]));
      c.lineTo(X(n - 1), g.s0); c.closePath(); c.fillStyle = rgba(this.color, 0.4); c.fill();
      this.text("0%", g.l - 10, g.s0 + 1, { align: "right" }); this.text(pct(worst, 0), g.l - 10, g.s1 - 3, { align: "right" });
      this.text(this.w >= 560 ? "Below peak" : "Dip", g.r + 10, g.s0 + 8);
    }
    if (this.cursor != null && this.shown === 1) {
      const i = this.cursor;
      this.line(X(i), g.t, X(i), this.drawdown ? g.s1 : g.b, C.onStage);
      if (d.benchmark) this.dot(X(i), Y(d.benchmark[i]), 4, C.bench);
      this.dot(X(i), Y(portfolio[i]), 5, this.color);
    }
  }
  dateAxis(X, n, _y, g) {
    const d = this.data.dates, y = this.H - 11, want = Math.max(2, Math.floor((g.r - g.l) / 110));
    const spanDays = (new Date(d[n - 1]) - new Date(d[0])) / 864e5;
    if (spanDays < 75) {
      const every = Math.ceil(n / want);
      for (let i = 0; i < n; i += every) this.text(day(d[i]).replace(/ \d{4}$/, ""), X(i), y, { align: i ? "center" : "left" });
      return;
    }
    const gap = Math.max(1, Math.ceil(spanDays / 30.4 / want)), nice = [1, 2, 3, 6, 12].find((m) => m >= gap) || 12;
    let seen = d[0].slice(0, 7);
    for (let i = 1; i < n; i++) {
      const ym = d[i].slice(0, 7);
      if (ym === seen) continue;
      seen = ym;
      if ((+ym.slice(5) - 1) % nice === 0 && X(i) < g.r - 20) this.text(month(d[i]), X(i), y, { align: "center" });
    }
  }
  index(x) { const g = this.geometry(), n = this.data.dates.length; return clamp(Math.round(((x - g.l) / (g.r - g.l)) * (n - 1)), 0, n - 1); }
  move([x], e) {
    if (!this.data || this.shown < 1) return;
    this.cursor = this.index(x);
    if (this.anchor != null) this.range = [this.anchor, this.cursor];
    this.draw(); this.readout(e.clientX, e.clientY);
  }
  down([x], e) { if (!this.data) return; this.range = null; this.anchor = this.index(x); this.move([x], e); }
  up() { if (this.range && Math.abs(this.range[0] - this.range[1]) < 2) this.range = null; this.anchor = null; this.draw(); }
  leave() { this.cursor = null; this.anchor = null; hideTip(); this.draw(); }
  escape() { this.range = null; this.leave(); }
  step(by) {
    const n = this.data.dates.length;
    this.cursor = clamp((this.cursor ?? n - 1) + by, 0, n - 1); this.draw();
    const r = this.canvas.getBoundingClientRect(); this.readout(r.left + this.X(this.cursor), r.top + 90);
  }
  readout(x, y) {
    const d = this.data, i = this.cursor;
    if (this.range && this.range[0] !== this.range[1]) {
      const [a, b] = [...this.range].sort((p, q) => p - q), g = (s) => s[b] / s[a] - 1;
      const rows = [[this.name, signed(g(d.portfolio)), this.color]];
      if (d.benchmark) rows.push([this.bench, signed(g(d.benchmark)), C.bench], ["Difference", signed(g(d.portfolio) - g(d.benchmark)).replace("%", " points")]);
      return showTip(x, y, `${day(d.dates[a])} to ${day(d.dates[b])}`, rows);
    }
    const rows = [[this.name, num(d.portfolio[i], 1), this.color]];
    if (d.benchmark) rows.push([this.bench, num(d.benchmark[i], 1), C.bench]);
    if (this.drawdown) rows.push(["Below peak", pct(this.dd[i])]);
    showTip(x, y, day(d.dates[i]), rows);
  }
}
export function drawdowns(s) { let peak = -Infinity; return s.map((v) => { peak = Math.max(peak, v); return v / peak - 1; }); }

// ── Efficient frontier with a draggable portfolio ─────────────────────────────
export class FrontierChart extends Chart {
  constructor(wrap, { height, onpick }) {
    super(wrap, "Efficient frontier", height);
    this.onpick = onpick; this.hover = null;
    wrap.classList.add("drag");
  }
  set(data, picked) {
    this.data = data; this.picked = picked; this.layers = null;
    const all = [...data.frontier, data.current, data.optimal], ext = (k) => {
      let lo = Infinity, hi = -Infinity;
      for (const p of all) { lo = Math.min(lo, p[k]); hi = Math.max(hi, p[k]); }
      for (const v of data.cloud[k]) { if (v < lo) lo = v; if (v > hi) hi = v; }
      const pad = (hi - lo) * 0.05 || 0.01; return [lo - pad, hi + pad];
    };
    this.dx = ext("vol"); this.dy = ext("ret");
    this.draw();
  }
  scales() {
    const g = { l: 48, r: this.w - 14, t: 14, b: this.H - 46 };
    return { g, X: (v) => g.l + ((v - this.dx[0]) / (this.dx[1] - this.dx[0])) * (g.r - g.l), Y: (v) => g.b - ((v - this.dy[0]) / (this.dy[1] - this.dy[0])) * (g.b - g.t) };
  }
  cloud(X, Y) {
    // 10,000 dots never change between drags, so they are drawn once and reused.
    const dpr = Math.min(devicePixelRatio || 1, 2), cv = h("canvas"); cv.width = this.w * dpr; cv.height = this.H * dpr;
    const c = cv.getContext("2d"); c.scale(dpr, dpr);
    const { vol, ret } = this.data.cloud, rf = this.data.risk_free, s = vol.map((v, i) => (ret[i] - rf) / v);
    const sorted = [...s].sort((a, b) => a - b), lo = sorted[100], hi = sorted[sorted.length - 100];
    for (let i = 0; i < vol.length; i++) {
      const t = clamp((s[i] - lo) / (hi - lo || 1), 0, 1);
      c.fillStyle = `rgb(${lerp(38, 190, t) | 0} ${lerp(104, 232, t) | 0} ${lerp(112, 224, t) | 0} / ${lerp(0.4, 0.75, t).toFixed(2)})`;
      c.fillRect(X(vol[i]) - 0.9, Y(ret[i]) - 0.9, 1.8, 1.8);
    }
    this.range = [lo, hi];
    return cv;
  }
  draw() {
    if (!this.data || !this.w) return;
    const { ctx: c, data: d } = this, { g, X, Y } = this.scales();
    c.clearRect(0, 0, this.w, this.H);
    for (const t of ticks(...this.dy, 5)) { this.line(g.l, Y(t), g.r, Y(t)); this.text(pct(t, 0), g.l - 9, Y(t), { align: "right" }); }
    for (const t of ticks(...this.dx, this.w < 560 ? 4 : 7)) { this.line(X(t), g.b, X(t), g.b + 5); this.text(pct(t, 0), X(t), g.b + 16, { align: "center" }); }
    this.text("Volatility per year", g.r, g.b + 36, { align: "right" });
    this.text("Expected return per year (arithmetic, shrunk means)", g.l, g.t, { halo: true });
    this.layers ??= this.cloud(X, Y);
    c.drawImage(this.layers, 0, 0, this.w, this.H);
    const f = d.frontier;
    if (f.length) this.trace(f.length, (i) => X(f[i].vol), (i) => Y(f[i].ret), C.onStage, 2.25);
    const p = this.picked, mark = (q, color, name, below) => {
      this.dot(X(q.vol), Y(q.ret), 7, color);
      this.text(name, X(q.vol) + 13, Y(q.ret) + (below ? 15 : 1), { color: C.onStage, weight: 600, size: 13.5, halo: true });
    };
    if (p !== d.optimal) { this.dot(X(d.optimal.vol), Y(d.optimal.ret), 5, C.stage, C.pick); }
    mark(d.current, C.mine, "Yours", true);
    const px = X(p.vol), py = Y(p.ret);
    this.line(px, py, px, g.b, C.pick, 1, [3, 3]); this.line(g.l, py, px, py, C.pick, 1, [3, 3]);
    c.beginPath(); c.arc(px, py, 15, 0, 7); c.fillStyle = rgba(C.pick, 0.28); c.fill();
    this.dot(px, py, 8, C.pick, C.onStage);
    const flip = px > g.l + 110;
    this.text(p === d.optimal ? "Optimum" : "Selected", px + (flip ? -20 : 20), py - 13, { color: C.onStage, weight: 600, size: 13.5, halo: true, align: flip ? "right" : "left" });
    if (this.hover != null) this.dot(X(d.cloud.vol[this.hover]), Y(d.cloud.ret[this.hover]), 3.5, C.onStage);
    this.describe(`Efficient frontier. Your portfolio: ${pct(d.current.vol)} volatility, ${pct(d.current.ret)} expected return. Selected: ${pct(p.vol)} volatility, ${pct(p.ret)} expected return. Use the left and right arrow keys to move the selection.`);
  }
  nearest([x, y]) {
    const { X, Y } = this.scales(); let best = 0, dist = Infinity;
    this.data.frontier.forEach((p, i) => { const q = (X(p.vol) - x) ** 2 + (Y(p.ret) - y) ** 2; if (q < dist) { dist = q; best = i; } });
    return best;
  }
  pick(i) { const p = this.data.frontier[i]; if (p && p !== this.picked) { this.picked = p; this.draw(); this.onpick(p); } }
  down(pt) { if (!this.data?.frontier.length) return; this.dragging = true; this.hover = null; hideTip(); this.pick(this.nearest(pt)); }
  up() { this.dragging = false; }
  move(pt, e) {
    if (!this.data) return;
    if (this.dragging) return this.pick(this.nearest(pt));
    const { X, Y } = this.scales(), { vol, ret } = this.data.cloud; let best = null, dist = 120;
    for (let i = 0; i < vol.length; i++) { const q = (X(vol[i]) - pt[0]) ** 2 + (Y(ret[i]) - pt[1]) ** 2; if (q < dist) { dist = q; best = i; } }
    if (best !== this.hover) { this.hover = best; this.draw(); }
    if (best == null) return hideTip();
    showTip(e.clientX, e.clientY, "Random portfolio", [["Volatility", pct(vol[best])], ["Expected return", pct(ret[best])], ["Sharpe", num((ret[best] - this.data.risk_free) / vol[best])]]);
  }
  leave() { this.dragging = false; this.hover = null; hideTip(); this.draw(); }
  step(by) {
    const f = this.data?.frontier; if (!f?.length) return;
    let i = f.indexOf(this.picked);
    if (i < 0) { const { X, Y } = this.scales(); i = this.nearest([X(this.picked.vol), Y(this.picked.ret)]); }
    this.pick(clamp(i + by, 0, f.length - 1));
  }
}

// ── Monte Carlo fan ───────────────────────────────────────────────────────────
export class FanChart extends Chart {
  constructor(wrap, { height, ontarget }) {
    super(wrap, "Forecast fan chart", height);
    this.ontarget = ontarget; this.reveal = 1; this.cursor = null; this.color = C.mine;
  }
  set(data, { color, target }) {
    this.data = data; this.color = color; this.target = target; this.cursor = null;
    const q = (p) => data.quantiles[data.grid.indexOf(p)], [lo, hi] = data.band;
    this.q = { lo: q(lo), hi: q(hi), q25: q(25), q75: q(75), med: q(50) };
    const last = data.steps.length - 1, v = data.total_value / 100;
    const lows = Math.min(...q(2)), highs = Math.max(...q(97));
    this.dom = [Math.max(0, lows - (highs - lows) * 0.05), highs + (highs - lows) * 0.04];
    this.describe(`Simulated portfolio value over ${data.horizon} trading days. Median ends at ${usd(this.q.med[last] * v)}; the ${lo} to ${hi} percent band ends between ${usd(this.q.lo[last] * v)} and ${usd(this.q.hi[last] * v)}.`);
    this.animate(750, (t) => { this.reveal = easeOut(t); this.draw(); });
  }
  scales() {
    const g = { l: this.w < 560 ? 50 : 66, r: this.w - (this.w < 560 ? 58 : 96), t: 12, b: this.H - 30 }, [lo, hi] = this.dom, H = this.data.horizon;
    return { g, X: (s) => g.l + (s / H) * (g.r - g.l), Y: (v) => g.b - ((v - lo) / (hi - lo)) * (g.b - g.t), inv: (y) => lo + ((g.b - y) / (g.b - g.t)) * (hi - lo) };
  }
  when(step) { return new Date(Date.now() + step * (365 / 252) * 864e5); }
  draw() {
    if (!this.data || !this.w) return;
    const { ctx: c, data: d, q } = this, { g, X, Y } = this.scales(), v = d.total_value / 100, n = d.steps.length;
    c.clearRect(0, 0, this.w, this.H);
    for (const t of ticks(this.dom[0] * v, this.dom[1] * v, 6)) { this.line(g.l, Y(t / v), g.r, Y(t / v)); this.text(usdShort(t), g.l - 9, Y(t / v), { align: "right" }); }
    const every = Math.max(1, Math.ceil(d.horizon / 21 / Math.max(2, Math.floor((g.r - g.l) / 110))));
    for (let m = 0; m * 21 <= d.horizon; m += every) this.text(m ? month(this.when(m * 21)) : "Today", X(m * 21), this.H - 11, { align: m ? "center" : "left" });
    c.save(); c.beginPath(); c.rect(g.l, g.t - 4, (g.r - g.l) * this.reveal + 1, g.b - g.t + 8); c.clip();
    const band = (a, b, alpha) => {
      c.beginPath();
      for (let i = 0; i < n; i++) c.lineTo(X(d.steps[i]), Y(b[i]));
      for (let i = n - 1; i >= 0; i--) c.lineTo(X(d.steps[i]), Y(a[i]));
      c.closePath(); c.fillStyle = rgba(this.color, alpha); c.fill();
    };
    band(q.lo, q.hi, 0.17);
    if (d.band[0] !== 25) band(q.q25, q.q75, 0.24);
    for (const s of d.sample) this.trace(n, (i) => X(d.steps[i]), (i) => Y(s[i]), rgba(C.onStage, 0.13), 0.8);
    this.line(g.l, Y(100), g.r, Y(100), C.onStage2, 1, [2, 4]);
    this.trace(n, (i) => X(d.steps[i]), (i) => Y(q.med[i]), this.color, 2.75);
    c.restore();
    const i = this.cursor ?? n - 1, at = this.cursor == null ? g.r : X(d.steps[i]);
    if (this.reveal === 1) {
      this.ridge(i, at, Y, g);
      if (this.cursor != null) { this.line(at, g.t, at, g.b, C.onStage); this.dot(at, Y(q.med[i]), 5, this.color); }
      const y = clamp(Y(this.target), g.t, g.b);
      this.line(g.l, y, g.r, y, C.onStage, 1.5);
      const label = `Target ${usd(this.target * v)}`;
      c.font = "600 13px Archivo, sans-serif"; const w = c.measureText(label).width + 20;
      c.beginPath(); c.roundRect(g.l + 8, y - 12, w, 24, 6); c.fillStyle = C.onStage; c.fill();
      this.text(label, g.l + 18, y + 1, { color: C.stage, weight: 600, size: 13 });
    }
  }
  // Sideways density of outcomes at one date, built from that date's quantiles.
  ridge(i, x, Y, g) {
    const { ctx: c, data: d } = this, grid = d.grid, col = d.quantiles.map((r) => r[i]), bins = 48, [lo, hi] = this.dom;
    const cdf = (v) => {
      if (v <= col[0]) return 0; if (v >= col.at(-1)) return 1;
      const k = col.findIndex((z) => z > v); return lerp(grid[k - 1], grid[k], (v - col[k - 1]) / (col[k] - col[k - 1] || 1)) / 100;
    };
    let m = Array.from({ length: bins }, (_, b) => cdf(lerp(lo, hi, (b + 1) / bins)) - cdf(lerp(lo, hi, b / bins)));
    for (let k = 0; k < 3; k++) m = m.map((z, b) => (z * 2 + (m[b - 1] ?? 0) + (m[b + 1] ?? 0)) / 4);
    const top = Math.max(...m) || 1, room = Math.min(this.w < 560 ? 46 : 84, 84);
    const shape = (from, to) => {
      c.save(); c.beginPath(); c.rect(x, from, room + 2, to - from); c.clip();
      c.beginPath(); c.moveTo(x, g.b);
      for (let b = 0; b < bins; b++) c.lineTo(x + 2 + (m[b] / top) * room, Y(lerp(lo, hi, (b + 0.5) / bins)));
      c.lineTo(x, g.t); c.closePath(); c.fill(); c.restore();
    };
    const split = clamp(Y(this.target), g.t, g.b);
    c.fillStyle = this.color; shape(g.t, split);
    c.fillStyle = C.onStage2; c.globalAlpha = 0.6; shape(split, g.b); c.globalAlpha = 1;
  }
  chance(i) {   // share of paths above the target at step i
    const d = this.data, col = d.quantiles.map((r) => r[i]);
    if (i === d.steps.length - 1) { const f = d.final_quantiles; let k = f.findIndex((z) => z > this.target); return k < 0 ? 0 : 1 - Math.max(0, k - 0.5) / (f.length - 1); }
    if (this.target <= col[0]) return 0.99; if (this.target >= col.at(-1)) return 0.01;
    const k = col.findIndex((z) => z > this.target);
    return 1 - lerp(d.grid[k - 1], d.grid[k], (this.target - col[k - 1]) / (col[k] - col[k - 1] || 1)) / 100;
  }
  setTarget(t) { this.target = t; this.draw(); }
  step(by) { const n = this.data.steps.length; this.look(clamp((this.cursor ?? n - 1) + by, 1, n - 1)); const r = this.canvas.getBoundingClientRect(); this.readout(r.left + this.scales().X(this.data.steps[this.cursor]), r.top + 120); }
  look(i) { this.cursor = i; this.draw(); }
  near([, y]) { return Math.abs(y - this.scales().Y(this.target)) < 13; }
  down(pt, e) { if (!this.data) return; if (this.near(pt)) { this.dragging = true; hideTip(); this.cursor = null; } this.move(pt, e); }
  up() { this.dragging = false; }
  move(pt, e) {
    if (!this.data || this.reveal < 1) return;
    const { g, inv } = this.scales();
    if (this.dragging) { this.ontarget(clamp(inv(pt[1]), this.dom[0], this.dom[1])); return; }
    this.canvas.style.cursor = this.near(pt) ? "ns-resize" : "";
    const s = ((pt[0] - g.l) / (g.r - g.l)) * this.data.horizon, st = this.data.steps;
    let i = st.findIndex((z) => z >= s); if (i < 0) i = st.length - 1;
    this.look(Math.max(1, i)); this.readout(e.clientX, e.clientY);
  }
  leave() { this.dragging = false; this.cursor = null; hideTip(); this.draw(); }
  readout(x, y) {
    const d = this.data, i = this.cursor, v = d.total_value / 100, [lo, hi] = d.band, p = this.chance(i);
    showTip(x - 4, y, day(this.when(d.steps[i])), [[`${hi}th percentile`, usd(this.q.hi[i] * v)], ["Median", usd(this.q.med[i] * v), this.color], [`${lo}th percentile`, usd(this.q.lo[i] * v)],
      ["Above target", p >= 0.99 ? "over 99%" : p <= 0.01 ? "under 1%" : pct(p, 0)]]);
  }
}

// ── Treemap: sectors, then holdings. Plain DOM so every tile is focusable ─────
function squarify(items, x, y, w, hgt) {
  const out = [], list = [...items].sort((a, b) => b.value - a.value);
  let total = list.reduce((s, i) => s + i.value, 0);
  const worst = (row, side, scale) => { const s = row.reduce((a, i) => a + i.value, 0) * scale; return Math.max(...row.map((i) => { const a = i.value * scale; return Math.max((side * side * a) / (s * s), (s * s) / (side * side * a)); })); };
  while (list.length) {
    const side = Math.min(w, hgt), scale = (w * hgt) / total, row = [list.shift()];
    while (list.length && worst([...row, list[0]], side, scale) <= worst(row, side, scale)) row.push(list.shift());
    const sum = row.reduce((a, i) => a + i.value, 0), thick = (sum * scale) / side; let at = 0;
    for (const i of row) { const len = (i.value * scale) / thick; out.push(w >= hgt ? { ...i, x, y: y + at, w: thick, h: len } : { ...i, x: x + at, y, w: len, h: thick }); at += len; }
    if (w >= hgt) { x += thick; w -= thick; } else { y += thick; hgt -= thick; }
    total -= sum;
  }
  return out;
}
const SCALE = [[166, 58, 32], [231, 185, 169], [221, 228, 227], [148, 196, 186], [10, 111, 92]];
function heat(v, max) {
  const t = clamp((v / max + 1) / 2, 0, 1) * 4, k = Math.min(3, Math.floor(t)), rgb = SCALE[k].map((a, i) => Math.round(lerp(a, SCALE[k + 1][i], t - k)));
  const lum = rgb.map((z) => z / 255).map((z) => (z <= 0.04045 ? z / 12.92 : ((z + 0.055) / 1.055) ** 2.4)).reduce((s, z, i) => s + z * [0.2126, 0.7152, 0.0722][i], 0) + 0.05;
  // Ink where it reads at 4.5:1, else white, else pure black: one of the three always passes.
  return { background: `rgb(${rgb})`, color: lum / 0.0662 >= 4.5 ? "#0B2529" : 1.05 / lum >= 4.5 ? "#FFFFFF" : "#000000" };
}
export function treemap(el, positions, key, label, cap) {
  const lead = (p) => (p[key] == null ? 0 : p[key] - (p["bench_" + key] ?? 0));
  const build = () => {
    const W = el.clientWidth, H = el.clientHeight; if (!W) return;
    const groups = Object.values(positions.reduce((m, p) => { (m[p.sector] ??= { name: p.sector, value: 0, kids: [] }).value += p.weight; m[p.sector].kids.push({ ...p, worth: p.value, value: p.weight }); return m; }, {}));
    const px = (o) => ({ left: o.x + "px", top: o.y + "px", width: Math.max(0, o.w) + "px", height: Math.max(0, o.h) + "px" });
    el.replaceChildren(...squarify(groups, 0, 0, W + 8, H + 8).flatMap((s) => {
      const head = s.h > 60 ? 22 : 0, kids = squarify(s.kids, s.x, s.y + head, s.w - 8, s.h - 8 - head);
      return [head ? h("div", { class: "sector", style: { left: s.x + "px", top: s.y + "px", width: s.w - 8 + "px" } }, `${s.name} ${pct(s.value, 0)}`) : null,
        ...kids.map((k) => {
          const rows = [["Weight", pct(k.weight, 2)], ["Value", usd(k.worth)], [label, signed(k[key])], ["Against index", `${signed(lead(k)).replace("%", "")} points`]];
          const show = (e) => { const r = e.currentTarget.getBoundingClientRect(); showTip(e.clientX || r.right, e.clientY || r.top + 20, `${k.ticker}, ${k.name}`, rows); };
          return h("button", { type: "button", style: { ...px({ ...k, w: k.w - 2, h: k.h - 2 }), ...heat(lead(k), cap) }, "aria-label": `${k.ticker}, ${s.name}, weight ${pct(k.weight)}, ${label} ${signed(k[key])}`, onpointermove: show, onfocus: show, onpointerleave: hideTip, onblur: hideTip },
            k.h > 24 && k.w > 46 ? h("b", {}, k.ticker) : null, k.h > 46 && k.w > 58 ? h("span", {}, signed(k[key], 0)) : null);
        })];
    }).filter(Boolean));
  };
  el._ro?.disconnect(); el._ro = new ResizeObserver(build); el._ro.observe(el); build();
}
export { C };
