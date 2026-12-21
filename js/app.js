// Nebula market page: loads data/summary.csv and draws everything by hand (no libraries).
// Layout and look follow design/nebula-market-v10.html; every number shown is real data.
import {
  DAY, HOUR, WEEKS_PER_YEAR, USUAL_WINDOW_DAYS, parseSummary, groupByGpu, rollingUsual,
  againstUsual, bestDeal, buyOption, rentCost, rentOrBuy, rentHorizon, rentYMax, easeOut, niceTicks, formatDuration,
  durationTicks, monotonePath, referralLinks, tickDecimals, vsUsual, dealColor, dealStatus, hourBarClass, hourlySlots,
  saveVsUsual, cheapestSince, relBarCount, weekLow, curveAt, indexAtX, dailyChart, barListText, vendorOf
} from "./market-math.js?v=a223f13f";
import { startScene, startPanelAuroras } from "./aurora.js?v=a223f13f";

// Where the data files are, from <html data-prices>: ../data/ when the project folder is
// served on a laptop, data/ on the public site (build_site.py changes it).
const DATA = document.documentElement.dataset.prices;
const ON_LAPTOP = ["localhost", "127.0.0.1"].includes(location.hostname);
const CSV_URL = DATA + "summary.csv";
const LOCAL_CSV_URL = DATA + "local_summary.csv";  // laptop-only rows from refresh.ps1 (git-ignored, never published)
const BUY_URL = DATA + "buy_prices.json";
const REFERRALS_URL = DATA + "referrals.json";  // provider -> referral URL; empty means no button
const VENDORS_URL = DATA + "vendors.json";  // GPU name -> NVIDIA, AMD, ...
const PROVIDER = "Vast.ai";  // every price on the page comes from here
const PINK = "#F48FB1";  // cheaper than usual, the "Best deal" badge, the rent-or-buy crossing point
const LINE = "#9AA8FF";  // periwinkle: the rent-or-buy line
// Price chart (design/nebula-market-v10.html): cream line, teal fill, gold "now" dot.
const CREAM_LINE = "#E9F5EC", GOLD = "#FFD873";
const SVGNS = "http://www.w3.org/2000/svg";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (x, d = 2) => x == null || !Number.isFinite(x) ? "–" : "$" + x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
// Wrap "." and "," in a number so they keep normal width (digits stay tabular). Returns HTML.
const num = s => esc(s).replace(/[.,:]/g, c => `<span class="pt">${c}</span>`);
/** A sentence with its prices and percents in the bold number style. Returns HTML. */
const boldNums = s => esc(s).replace(/\$?\d+(?:[.,]\d+)*%?/g, m => `<span class="n">${num(m)}</span>`);
const relText = r => r == null ? "–" : (r * 100).toFixed(1) + "%";
const narrow = () => window.innerWidth < 640;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

const state = {
  byGpu: new Map(), rows: [], best: null, selected: null, latestT: 0, firstT: 0,
  buyPrices: { gpus: {}, rent_only: [] }, buyOverride: {}, hours: 20, localSnapshots: 0, referrals: {}, vendors: {}
};
// Hover glide on the price chart: fractional index now shown (cur) and wanted (target).
const glide = { cur: 0, target: 0, raf: 0, hovering: false, shown: -1 };

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return m + " min ago";
  const h = Math.round(m / 60);
  if (h < 48) return h + (h === 1 ? " hour ago" : " hours ago");
  return Math.round(h / 24) + " days ago";
}
const daysText = d => d < 1 ? Math.max(1, Math.round(d * 24)) + " hours" : d.toFixed(1).replace(/\.0$/, "") + (d === 1 ? " day" : " days");
const fmtTime = t => new Date(t).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const fmtDate = t => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const fmtDay = t => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}
function text(parent, x, y, str, attrs = {}) {
  const t = el("text", { x, y, ...attrs }, parent);
  // Same fix as num(): keep "." and "," at normal width inside tabular numbers.
  for (const part of String(str).split(/([.,:])/)) {
    if (!part) continue;
    if (part === "." || part === "," || part === ":") el("tspan", { class: "pt" }, t).textContent = part;
    else t.appendChild(document.createTextNode(part));
  }
  return t;
}
/**
 * A price line: smooth monotone curve in periwinkle that brightens toward "now",
 * a soft static glow under it, and an area fill fading to transparent at `bottom`.
 */
function drawPriceLine(svg, defs, pts, id, bottom, W, H) {
  if (!pts.length) return;
  const x0 = pts[0].x, x1 = pts[pts.length - 1].x, top = Math.min(...pts.map(p => p.y));
  const fade = el("linearGradient", { id: id + "-fade", gradientUnits: "userSpaceOnUse", x1: x0, y1: 0, x2: Math.max(x1, x0 + 1), y2: 0 }, defs);
  el("stop", { offset: "0", "stop-color": LINE, "stop-opacity": "0.3" }, fade);
  el("stop", { offset: "0.6", "stop-color": LINE, "stop-opacity": "0.7" }, fade);
  el("stop", { offset: "1", "stop-color": LINE, "stop-opacity": "1" }, fade);
  const area = el("linearGradient", { id: id + "-area", gradientUnits: "userSpaceOnUse", x1: 0, y1: top, x2: 0, y2: bottom }, defs);
  el("stop", { offset: "0", "stop-color": LINE, "stop-opacity": "0.2" }, area);
  el("stop", { offset: "1", "stop-color": LINE, "stop-opacity": "0" }, area);
  // userSpaceOnUse so a perfectly flat line (zero-height box) still gets its glow
  const soft = el("filter", { id: id + "-soft", filterUnits: "userSpaceOnUse", x: 0, y: 0, width: W, height: H }, defs);
  el("feGaussianBlur", { stdDeviation: "5" }, soft);

  const d = monotonePath(pts);
  if (pts.length > 1) el("path", { d: `${d}L${x1},${bottom}L${x0},${bottom}Z`, fill: `url(#${id}-area)` }, svg);
  el("path", { d, fill: "none", stroke: LINE, "stroke-width": 6, opacity: 0.35, filter: `url(#${id}-soft)`, "stroke-linecap": "round" }, svg);
  el("path", { d, fill: "none", stroke: pts.length > 1 ? `url(#${id}-fade)` : LINE, "stroke-width": 2.25, "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);
}

// ---------- loading ----------

async function load() {
  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${CSV_URL}`);
  const shared = parseSummary(await res.text(), "summary.csv");
  let local = [];
  if (ON_LAPTOP) try {
    const r = await fetch(LOCAL_CSV_URL, { cache: "no-store" });
    if (r.ok) local = parseSummary(await r.text(), "local_summary.csv");
  } catch { local = []; }
  try {
    const r = await fetch(BUY_URL, { cache: "no-store" });
    if (r.ok) state.buyPrices = await r.json();
  } catch { /* no buy prices: every GPU shows as rent only or unknown */ }
  try {
    const r = await fetch(REFERRALS_URL, { cache: "no-store" });
    if (r.ok) state.referrals = referralLinks(await r.json());
  } catch { /* no referral links: no button, no disclosure */ }
  try {
    const r = await fetch(VENDORS_URL, { cache: "no-store" });
    if (r.ok) state.vendors = await r.json();
  } catch { /* no vendor list: no brand labels */ }

  const sharedKeys = new Set(shared.map(r => r.t + "|" + r.gpu));
  const extra = local.filter(r => !sharedKeys.has(r.t + "|" + r.gpu));
  state.localSnapshots = new Set(extra.map(r => r.t)).size;
  const all = shared.concat(extra);
  if (!all.length) throw new Error("summary.csv has no rows yet");

  state.byGpu = groupByGpu(all);
  state.latestT = Math.max(...all.map(r => r.t));
  state.firstT = Math.min(...all.map(r => r.t));
  state.rows = againstUsual(state.byGpu);
  state.best = bestDeal(state.rows);
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("gpu");
  state.selected = state.rows.some(r => r.gpu === fromHash) ? fromHash : state.best && state.best.gpu;
}

const rowOf = gpu => state.rows.find(r => r.gpu === gpu);
/** The best deal (gets the "Best deal" badge), only when it really is under its usual price. */
const isBestDeal = gpu => !!state.best && state.best.under && state.best.gpu === gpu;
/** under / over / at / none: the one colour rule (pink cheaper, blue pricier, gray at usual). */
const colorOf = row => dealColor(row.pct);
const lastWeek = gpu => (state.byGpu.get(gpu) || []).filter(p => p.t >= state.latestT - USUAL_WINDOW_DAYS * DAY);

// ---------- top bar + hero ----------

function renderTop() {
  const local = state.localSnapshots ? ` · <b>${state.localSnapshots}</b> local snapshot${state.localSnapshots > 1 ? "s" : ""}` : "";
  $("top-meta").innerHTML = `GPU market · updated <b>${esc(ago(state.latestT))}</b>${local}`;
  $("top-meta").title = new Date(state.latestT).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function windowNote(row) {
  return row.fullWindow ? "" : ` Usual price is based on ${daysText(row.days)} of data so far.`;
}

/** Average reliability as 1 to 5 bars (relBarCount: 99%+ 5, 97.5%+ 4, 95%+ 3, 90%+ 2, else 1). */
function relBars(r) {
  if (r == null) return "";
  const n = relBarCount(r);
  return '<span class="rbars" aria-hidden="true">' +
    [6, 8, 10, 12, 14].map((h, i) => `<i class="${i < n ? "on" : ""}" style="height:${h}px"></i>`).join("") + "</span>";
}

/** The selected GPU (the best deal unless the visitor picked another): name, kicker and stats. */
function renderHero() {
  const gpu = state.selected, row = rowOf(gpu), b = state.best;
  if (!row) { $("panel-gpu").textContent = "No prices yet"; return; }
  const v = vsUsual(row.pct), c = colorOf(row);
  $("panel-gpu").textContent = gpu;
  $("panel-vendor").textContent = vendorOf(gpu, state.vendors) || "";
  const kicker = $("panel-kicker");
  kicker.textContent = isBestDeal(gpu) ? "Best rental deal right now"
    : b && b.gpu === gpu ? "Closest to its usual price right now"
    : v.side === "under" ? "Cheaper than usual right now"
    : v.side === "over" ? "Pricier than usual right now"
    : "At its usual price right now";
  kicker.className = "h-kicker c-" + c;
  $("st-price").innerHTML = `${num(money(row.now, 3))}<span class="unit"> / hr</span>`;
  // The big price follows the colour rule, but stays cream (not gray) at usual.
  $("st-price").className = "big" + (c === "under" || c === "over" ? " c-" + c : "");
  $("st-prov").textContent = `on ${PROVIDER}`;
  // .mid is a flex row: keep each number in one span so its "." doesn't become a flex item.
  $("st-rel").innerHTML = row.reliability == null ? "–" : `<span>${num(relText(row.reliability))}</span> ${relBars(row.reliability)}`;
  $("st-vs").innerHTML = `<span>${num(v.short)}</span>`;
  $("st-vs").className = "mid c-" + c;

  const url = state.referrals[PROVIDER];
  if (url) {
    $("rent-btn").href = url;
    $("rent-btn").textContent = `Rent on ${PROVIDER}`;
    $("rent-cta").hidden = false;
  }
}

// ---------- Deal watch ----------

function renderWatch() {
  const gpu = state.selected, row = rowOf(gpu), b = state.best;
  $("dw-gpu").textContent = gpu || "–";
  $("dw-sel").setAttribute("aria-label", `${gpu || "No GPU"}, change GPU`);
  if (!row) return;
  const series = state.byGpu.get(gpu) || [];
  const v = vsUsual(row.pct), c = colorOf(row), st = dealStatus(row.pct);

  $("dw-status").textContent = st.label;
  $("dw-status").className = "status " + st.key;
  let why = boldNums(`${cap(v.long)} of ${money(row.usual, 3)}.`);
  if (b && b.under && b.gpu !== gpu) why += ` Best deal now: <b>${esc(b.gpu)}</b>.`;
  $("dw-why").innerHTML = why;

  $("dw-now").innerHTML = num(money(row.now, 3));
  $("dw-now").className = "v c-" + c;
  $("dw-usual").innerHTML = num(money(row.usual, 3));
  $("dw-offers").textContent = row.offers;
  $("dw-rel").innerHTML = row.reliability == null ? "–" : `${num((row.reliability * 100).toFixed(1))}<small>%</small>`;

  const week = lastWeek(gpu).map(p => p.min);
  $("dw-low").innerHTML = week.length ? num(money(Math.min(...week), 3)) : "–";
  $("dw-high").innerHTML = week.length ? num(money(Math.max(...week), 3)) : "–";
  $("dw-days").innerHTML = series.length ? num(daysText((series[series.length - 1].t - series[0].t) / DAY)) : "–";

  // Hourly bars, last 3 days, against today's usual price. Hours with no snapshot stay as gaps.
  const HOURS = 72, slots = hourlySlots(series, row.t, HOURS);
  const have = slots.filter(s => s.min != null).map(s => s.min);
  const lo = Math.min(...have), hi = Math.max(...have);
  $("dw-bars").innerHTML = slots.map((s, k) => {
    if (s.min == null) return `<i class="gap" style="height:3px"></i>`;
    const h = hi > lo ? 16 + (s.min - lo) / (hi - lo) * 38 : 35;
    // The current hour keeps its colour and gets a white outline (.now).
    const cls = ({ under: "u", over: "o", at: "" }[hourBarClass(s.min, row.usual)] + (k === HOURS - 1 ? " now" : "")).trim();
    return `<i class="${cls}" style="height:${h.toFixed(1)}px" title="${esc(fmtTime(s.t))}: ${money(s.min, 3)}"></i>`;
  }).join("");
  $("dw-bars").setAttribute("aria-label", `${gpu}, cheapest price by hour over the last 3 days: ${have.length} of ${HOURS} hours have a snapshot, from ${money(lo, 3)} to ${money(hi, 3)}. Now ${money(row.now, 3)}.`);
  const start = slots[0].t, span = HOURS * HOUR, labels = [];
  const d = new Date(start); d.setHours(24, 0, 0, 0);
  for (; d.getTime() < start + span; d.setDate(d.getDate() + 1)) {
    const f = (d.getTime() - start) / span;
    if (f > 0.06 && f < 0.86) labels.push(`<span style="left:${(f * 100).toFixed(2)}%">${esc(fmtDay(d.getTime()))}</span>`);
  }
  $("dw-bars-x").innerHTML = labels.join("") + '<span class="end">now</span>';
  const barRule = "Pink is 2%+ under the usual price, blue 2%+ over, outlined is now.";
  $("dw-bars-note").textContent = have.length < HOURS ? `${barRule} Gaps are hours with no snapshot (${have.length} of ${HOURS} have one).` : barRule;

  const s = saveVsUsual(row.now, row.usual);
  const amt = a => money(a, a >= 100 ? 0 : 2);
  $("dw-save-k").textContent = s.kind === "extra" ? "Extra vs usual" : "Save vs usual";
  $("dw-save").innerHTML = s.kind === "save" ? num(amt(s.amount)) : s.kind === "extra" ? "+" + num(amt(s.amount)) : s.kind === "even" ? "$0" : "–";
  $("dw-save").className = "v " + (s.kind === "save" ? "c-under" : s.kind === "extra" ? "c-over" : "c-at");

  // "Cheapest since" only when it's a good time to rent (5%+ under usual); otherwise the week low, with its date.
  const whenFull = t => fmtDate(t) + " " + new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const since = st.key === "good" ? cheapestSince(series) : null;
  if (since) {
    $("dw-since-k").textContent = "Cheapest since";
    $("dw-since").textContent = fmtDay(since.t);
    $("dw-since-sub").textContent = since.fromStart ? "lowest in our data" : since.t === row.t ? "the last snapshot was lower" : "lowest since then";
    $("dw-since").title = whenFull(since.t);
  } else {
    const low = weekLow(series, row.t);
    $("dw-since-k").textContent = "Week low";
    $("dw-since").innerHTML = low ? num(money(low.min, 3)) : "–";
    $("dw-since-sub").textContent = low ? (low.t === row.t ? "now" : "on " + fmtDay(low.t)) : "";
    $("dw-since").title = low ? whenFull(low.t) : "";
  }
}

// ---------- GPU list ("Change GPU" next to the name and the Deal watch selector) ----------

let menuFrom = null;
function openMenu(trigger) {
  const menu = $("gpu-menu");
  menu.innerHTML = state.rows.map(r => {
    const v = vsUsual(r.pct), c = colorOf(r);
    return `<button type="button" role="option" data-gpu="${esc(r.gpu)}" aria-selected="${r.gpu === state.selected}">
      <span>${esc(r.gpu)}${isBestDeal(r.gpu) ? ' <span class="best-dot" aria-hidden="true"></span><span class="sr-only">, best deal</span>' : ""}</span><span class="gm-p">${num(money(r.now, 3))}</span><span class="gm-v c-${c}">${num(v.short)}</span></button>`;
  }).join("");
  menu.hidden = false;
  const r = trigger.getBoundingClientRect(), w = menu.offsetWidth;
  // The menu is a child of <body>, so page coordinates. Open rightward, or leftward from the trigger's right edge if that doesn't fit.
  const cw = document.documentElement.clientWidth;
  const left = Math.max(12, r.left + w <= cw - 12 ? r.left : r.right - w);
  menu.style.left = left + window.scrollX + "px";
  menu.style.top = r.bottom + window.scrollY + 8 + "px";
  menuFrom = trigger;
  document.querySelectorAll(".gpu-open").forEach(b => b.setAttribute("aria-expanded", String(b === trigger)));
  (menu.querySelector('[aria-selected="true"]') || menu.querySelector("button")).focus();
}
function closeMenu(refocus = true) {
  const menu = $("gpu-menu");
  if (menu.hidden) return;
  menu.hidden = true;
  document.querySelectorAll(".gpu-open").forEach(b => b.setAttribute("aria-expanded", "false"));
  if (refocus && menuFrom) menuFrom.focus();
  menuFrom = null;
}

// ---------- price chart ----------

function renderPrice() {
  const gpu = state.selected, box = $("price-box"), svg = $("price-svg"), tip = $("price-tip"), nowSvg = $("now-layer");
  const series = state.byGpu.get(gpu) || [];
  // One point per day (the median of that day's cheapest prices), then "now" at the current price.
  const pts = dailyChart(series), row = rowOf(gpu), dayCount = pts.length - 1;

  $("price-sub").textContent = pts.length
    ? `${gpu}: one point per day, the median of that day's cheapest prices, then the price now. ${dayCount} day${dayCount > 1 ? "s" : ""} so far, from ${series.length} snapshot${series.length > 1 ? "s" : ""} since ${fmtDate(pts[0].day)}. Every price collected is in “View as table” below.` + (row ? windowNote(row) : "")
    : "";

  const W = Math.max(260, box.clientWidth), H = W < 560 ? 270 : 360, small = W < 560;
  for (const s of [svg, nowSvg]) { s.setAttribute("viewBox", `0 0 ${W} ${H}`); s.setAttribute("height", H); }
  while (svg.lastChild && svg.lastChild.tagName !== "desc") svg.removeChild(svg.lastChild);
  nowSvg.replaceChildren();
  tip.innerHTML = "";
  $("plot-bg").hidden = !pts.length;
  if (!pts.length) return;

  const lo = Math.min(...pts.map(p => Math.min(p.price, p.usual))), hi = Math.max(...pts.map(p => Math.max(p.price, p.usual)));
  const ticks = niceTicks(lo, hi, 4), y0 = ticks[0], y1 = ticks[ticks.length - 1];
  // Enough decimals that every label shows its tick's exact value, so no two repeat.
  const dec = tickDecimals(ticks), labels = ticks.map(v => money(v, dec));
  const m = { l: 16 + Math.max(...labels.map(l => l.length)) * 7.6, r: 16, t: 18, b: 40 };
  const bottom = H - m.b, pw = W - m.l - m.r, ph = bottom - m.t;
  const lastSlot = pts[pts.length - 1].slot;  // "now"; always at least 1, since a day comes before it
  const X = slot => m.l + slot / lastSlot * pw;
  const Y = v => m.t + (1 - (v - y0) / (y1 - y0)) * ph;
  const xy = pts.map(p => ({ x: X(p.slot), y: Y(p.price) }));
  const line = monotonePath(xy), xA = xy[0].x, xZ = xy[xy.length - 1].x;

  // The dark backing covers the plot area behind the svg; the aurora canvases
  // (docs/js/aurora.js) fill it and are clipped to it.
  Object.assign($("plot-bg").style, { left: m.l + "px", top: m.t + "px", width: pw + "px", height: ph + "px" });

  // ----- defs: clips, the fill's vertical fade, glow (the mockup's)
  const defs = el("defs", {}, svg);
  const under = el("clipPath", { id: "pc-under" }, defs);
  el("path", { d: xy.length > 1 ? `${line}L${xZ},${bottom}L${xA},${bottom}Z` : `M${xA - 1},${xy[0].y}H${xA + 1}V${bottom}H${xA - 1}Z` }, under);
  const plot = el("clipPath", { id: "pc-plot" }, defs);
  el("rect", { x: m.l, y: m.t, width: pw, height: ph }, plot);
  const fade = el("linearGradient", { id: "pc-fade", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  for (const [o, a] of [[0, 0.25], [0.45, 1], [0.8, 0.75], [1, 0]]) el("stop", { offset: o, "stop-color": "#fff", "stop-opacity": a }, fade);
  const mask = el("mask", { id: "pc-mask", maskUnits: "userSpaceOnUse", x: 0, y: 0, width: W, height: H }, defs);
  el("rect", { x: 0, y: m.t, width: W, height: ph, fill: "url(#pc-fade)" }, mask);
  const base = el("linearGradient", { id: "pc-base", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  el("stop", { offset: 0, "stop-color": "#1F7A68", "stop-opacity": 0.20 }, base);
  el("stop", { offset: 1, "stop-color": "#17594F", "stop-opacity": 0.10 }, base);
  // userSpaceOnUse so a perfectly flat line (zero-height box) still gets its glow
  const glow = el("filter", { id: "pc-glow", filterUnits: "userSpaceOnUse", x: 0, y: 0, width: W, height: H }, defs);
  el("feGaussianBlur", { stdDeviation: 4 }, glow);

  // ----- plot tint over the ribbons, then grid and axes
  el("rect", { x: m.l, y: m.t, width: pw, height: ph, fill: "rgba(22,40,44,.28)" }, svg);
  ticks.forEach((v, i) => {
    el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), stroke: "rgba(238,233,226,.07)" }, svg);
    text(svg, m.l - 12, Y(v) + 4, labels[i], { "text-anchor": "end" });
  });
  // Day labels, counted back from "Now" in even steps that leave room for each label.
  const firstDay = new Date(pts[0].day), step = Math.max(1, Math.ceil((small ? 58 : 64) / (pw / lastSlot)));
  for (let s = lastSlot; s >= 0; s -= step) {
    const d = new Date(firstDay); d.setDate(d.getDate() + s);
    if (s < lastSlot) el("line", { x1: X(s), x2: X(s), y1: m.t, y2: bottom, stroke: "rgba(238,233,226,.045)" }, svg);
    text(svg, X(s), bottom + 28, s === lastSlot ? "Now" : fmtDay(d.getTime()), { "text-anchor": "middle" });
  }

  // ----- faint teal fill under the line, the light dim layer above it
  const inside = el("g", { "clip-path": "url(#pc-under)", mask: "url(#pc-mask)" }, svg);
  el("rect", { x: 0, y: 0, width: W, height: H, fill: "url(#pc-base)" }, inside);
  if (xy.length > 1) el("path", { d: `${line}L${xZ},${m.t - 10}L${xA},${m.t - 10}Z`, "clip-path": "url(#pc-plot)", fill: "rgba(11,14,13,.08)" }, svg);

  // ----- usual (dashed), then the price line with its glow
  el("path", { d: monotonePath(pts.map(p => ({ x: X(p.slot), y: Y(p.usual) }))), class: "usual-line", fill: "none", stroke: "rgba(238,233,226,.6)", "stroke-width": 1.8, "stroke-dasharray": "7 5" }, svg);
  el("path", { d: line, fill: "none", stroke: CREAM_LINE, "stroke-width": 7, opacity: 0.3, filter: "url(#pc-glow)", "stroke-linecap": "round" }, svg);
  el("path", { d: line, class: "price-line", fill: "none", stroke: CREAM_LINE, "stroke-width": 2.4, "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);

  // ----- hover marks; the gold "now" dot goes in its own top layer (#now-layer)
  const last = pts.length - 1, sx = xZ, sy = xy[last].y;
  const cross = el("line", { class: "cross", y1: m.t, y2: bottom, stroke: "rgba(238,233,226,.28)", "stroke-width": 1, opacity: 0 }, svg);
  const dot = el("circle", { class: "hover-dot", r: 5.5, fill: "#0C1114", stroke: GOLD, "stroke-width": 2.2, opacity: 0 }, svg);
  const hit = el("rect", { x: m.l, y: m.t, width: pw, height: ph, fill: "transparent" }, svg);
  const sdefs = el("defs", {}, nowSvg);
  const spark = el("radialGradient", { id: "pc-spark" }, sdefs);
  for (const [o, a] of [[0, 1], [0.45, 0.35], [1, 0]]) el("stop", { offset: o, "stop-color": GOLD, "stop-opacity": a }, spark);
  el("circle", { cx: sx, cy: sy, r: 18, fill: "url(#pc-spark)", opacity: 0.6 }, nowSvg);
  el("circle", { cx: sx, cy: sy, r: 5, fill: GOLD }, nowSvg);

  // The mockup's glide: the dot and crosshair follow the line at the pointer, between
  // days, eased 0.28 of the way each animation frame. The tip shows the nearest
  // day and moves only by transform (translate3d), with no CSS transition. On
  // pointer leave it glides back to "now". With reduced motion it jumps instead.
  const g = glide;
  cancelAnimationFrame(g.raf);
  Object.assign(g, { cur: last, target: last, raf: 0, hovering: false, shown: -1 });
  let tw = 0, th = 0;
  const paint = () => {
    const at = curveAt(xy, g.cur), i = Math.round(g.cur);
    if (i !== g.shown) {
      const p = pts[i], today = !p.now && p.day === pts[last].day;
      const when = p.now ? `${PROVIDER} · Now`
        : `${fmtDay(p.day)}${today ? " so far" : ""} · median of ${p.count} snapshot${p.count > 1 ? "s" : ""}`;
      tip.innerHTML = `<b>${num(money(p.price, 3))} / hr</b><small>${num(when)}</small>`;
      tw = tip.offsetWidth; th = tip.offsetHeight; g.shown = i;
    }
    // Up and to the left of the point, as in the mockup; flipped if that would leave the chart.
    const tx = at.x - 22 - tw < 0 ? at.x + 22 : at.x - 22 - tw;
    const ty = at.y - 26 - th < -8 ? at.y + 26 : at.y - 26 - th;
    tip.style.transform = `translate3d(${tx.toFixed(1)}px,${ty.toFixed(1)}px,0)`;
    const on = g.hovering && i < last ? 1 : 0;
    dot.setAttribute("cx", at.x); dot.setAttribute("cy", at.y); dot.setAttribute("opacity", on);
    cross.setAttribute("x1", at.x); cross.setAttribute("x2", at.x); cross.setAttribute("opacity", on);
  };
  const tick = () => {
    g.cur += (g.target - g.cur) * 0.28;
    if (Math.abs(g.target - g.cur) < 0.01) g.cur = g.target;
    paint();
    g.raf = g.cur === g.target ? 0 : requestAnimationFrame(tick);
  };
  const go = t => {
    g.target = t;
    if (reduceMotion.matches) { g.cur = t; paint(); return; }
    if (!g.raf) g.raf = requestAnimationFrame(tick);
  };
  hit.addEventListener("pointermove", e => {
    const r = svg.getBoundingClientRect();
    g.hovering = true;
    go(indexAtX(xy, (e.clientX - r.left) * (W / r.width)));
  });
  hit.addEventListener("pointerleave", () => { g.hovering = false; go(last); });
  svg.setAttribute("tabindex", "0");
  svg.onkeydown = e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    g.hovering = true;
    go(Math.max(0, Math.min(last, Math.round(g.target) + (e.key === "ArrowLeft" ? -1 : 1))));
  };
  svg.onblur = () => { g.hovering = false; go(last); };
  paint();

  const lastU = pts[last];
  $("price-desc").textContent = `${gpu}, cheapest price per GPU-hour, one median per day from ${fmtDate(pts[0].day)} to ${fmtDate(lastU.day)}. Now ${money(lastU.price, 3)}, usual ${money(lastU.usual, 3)}. Use the left and right arrow keys to move between days.`;
  // the svg's own text nodes were cleared above, so re-add the desc first
  svg.insertBefore($("price-desc"), svg.firstChild);
}

// ---------- against their usual price ----------

function renderDev() {
  const rows = state.rows;
  const scale = Math.max(5, Math.ceil(Math.max(...rows.map(r => Math.abs(r.pct))) / 5) * 5);
  const anyPartial = rows.some(r => !r.fullWindow);
  $("dev-sub").textContent = `Each GPU's cheapest offer right now against its own usual price, the median of its cheapest price over the last 7 days.` +
    (anyPartial ? ` There's less than a week of data so far, so the usual price uses the days available.` : "") +
    ` Pink is cheaper than usual, blue is pricier, and gray with no bar is at its usual price. The best deal gets the badge. Click a row to chart that GPU.`;
  $("dev-list").innerHTML = rows.map(r => {
    const v = vsUsual(r.pct), c = colorOf(r), best = isBestDeal(r.gpu);
    const w = Math.min(50, Math.abs(r.pct) / scale * 50), left = r.pct < 0 ? 50 - w : 50;
    // "At usual" (0.0%) gets no bar; any real difference gets at least a sliver.
    const bar = c === "at" || c === "none" ? "" : `<span class="bar ${c}" style="left:${left.toFixed(2)}%;width:${Math.max(0.6, w).toFixed(2)}%"></span>`;
    const cell = barListText(r.pct, best), vendor = vendorOf(r.gpu, state.vendors);  // the percent and the badge, no words
    return `<li><button type="button" class="dev-row" data-gpu="${esc(r.gpu)}" aria-pressed="${r.gpu === state.selected}"
        aria-label="${esc(r.gpu)}: ${money(r.now, 3)} now, ${v.long}${best ? ", best deal" : ""}. Chart it.">
      <span class="name"><b>${esc(r.gpu)}</b>${vendor ? ` <span class="vendor">${esc(vendor)}</span>` : ""}<small>${num(money(r.now, 3))} · usual ${num(money(r.usual, 3))}</small></span>
      <span class="track">${bar}</span>
      <span class="val c-${c}">${num(cell.pct)}${cell.badge ? `<small>${cell.badge}</small>` : ""}</span>
      <span class="label">${cell.badge ? `<span class="badge">${cell.badge}</span>` : ""}</span>
    </button></li>`;
  }).join("");
}

// ---------- rent or buy ----------

function currentOption(gpu) {
  const base = buyOption(gpu, state.buyPrices);
  const typed = state.buyOverride[gpu];
  if (base.kind === "rent-only") return base;
  if (Number.isFinite(typed) && typed > 0) return { kind: "buy", price: typed, estimate: false, asOf: null, custom: true };
  return base;
}

// What the chart shows now (shown), where it's heading (to), and the axis ticks being faded out.
const ROB_MS = 200;
const rob = { key: "", from: null, to: null, shown: null, start: 0, raf: 0, ticks: null, oldTicks: null, info: null };

function renderRob() {
  const gpu = state.selected, row = rowOf(gpu);
  const rate = row ? row.usual : 0, hours = state.hours;
  const option = currentOption(gpu);
  const res = rentOrBuy({ gpu, rate, hoursPerWeek: hours, option });
  $("verdict").textContent = res.verdict;
  $("rob-side").innerHTML = row ? `${esc(gpu)} · usual rent ${num(money(rate))}/hr` : "";
  $("hours-out").textContent = hours + " h";

  // panel: buy price field
  const field = $("buy-field");
  if (option.kind === "rent-only") {
    field.innerHTML = `<label>Buy price</label><div class="rent-only">Rent only</div><div class="note">${esc(gpu)} is a data-center GPU, so there's no buy-once price to compare.</div>`;
  } else {
    if (!$("buy-price")) {
      field.innerHTML = `<label for="buy-price">Buy price</label><div class="money-input"><span aria-hidden="true">$</span><input id="buy-price" type="number" min="1" step="10" inputmode="numeric"></div><div class="note" id="buy-note"></div>`;
    }
    const input = $("buy-price");
    if (document.activeElement !== input) input.value = option.kind === "buy" ? option.price : "";
    input.placeholder = option.kind === "buy" ? "" : "Type a price";
    $("buy-note").textContent = option.kind !== "buy" ? "No buy price on file for this GPU. Type one to compare."
      : option.custom ? "Your price."
      : option.estimate ? `Rough estimate as of ${option.asOf ? fmtDate(Date.parse(option.asOf + "T12:00:00Z")) : "an unknown date"}. Type your own to compare.`
      : "From data/buy_prices.json.";
  }

  // chart
  if (!(rate > 0)) { cancelAnimationFrame(rob.raf); rob.raf = 0; rob.key = ""; $("rob-svg").replaceChildren(); return; }
  const buy = option.kind === "buy" ? option.price : null, weekly = rentCost(rate, hours, 1);
  // Another GPU starts fresh. A new buy price re-fits the axes; the slider alone keeps them while the lines fit.
  const key = [gpu, option.kind, narrow()].join("|"), same = key === rob.key;
  const axes = same && rob.to.buy === buy ? rob.to : {};
  const horizon = rentHorizon(buy ? res.breakEven : null, axes.horizon);
  const yMax = rentYMax(weekly * horizon, buy, axes.yMax);
  const to = { weekly, buy, horizon, yMax, fade: 1 };
  rob.info = { option, breakEven: res.breakEven, W: Math.max(280, $("rob-box").clientWidth), small: narrow() };

  if (!same || reduceMotion.matches) {
    cancelAnimationFrame(rob.raf);
    Object.assign(rob, { key, raf: 0, from: to, to, shown: to, ticks: robTicks(to), oldTicks: null });
    drawRob();
  } else {
    // Ease from whatever is on screen right now, so a fast drag stays smooth.
    if (horizon !== rob.to.horizon || yMax !== rob.to.yMax) {
      rob.oldTicks = rob.ticks; rob.ticks = robTicks(to); rob.shown = { ...rob.shown, fade: 0 };
    }
    Object.assign(rob, { from: rob.shown, to, start: performance.now() });
    if (!rob.raf) rob.raf = requestAnimationFrame(stepRob);
  }
  $("rob-legend").innerHTML = `
    <span><svg width="26" height="8"><line x1="0" y1="4" x2="26" y2="4" stroke="${LINE}" stroke-width="2"/></svg>Renting at its usual price</span>
    ${buy ? `<span><svg width="26" height="8"><line x1="0" y1="4" x2="26" y2="4" stroke="#fff" stroke-width="1.5" stroke-dasharray="6 5"/></svg>Buying once</span>
    <span><svg width="12" height="12"><circle cx="6" cy="6" r="5" fill="${PINK}"/></svg>Break-even point</span>` : ""}`;
}

const robTicks = v => ({ y: niceTicks(0, v.yMax, 4).filter(t => t <= v.yMax), x: durationTicks(v.horizon, narrow() ? 3 : 5) });

function stepRob(now) {
  const p = (now - rob.start) / ROB_MS, e = easeOut(p), mix = k => rob.from[k] + (rob.to[k] - rob.from[k]) * e;
  rob.shown = p >= 1 ? rob.to
    : { weekly: mix("weekly"), buy: rob.to.buy && mix("buy"), horizon: mix("horizon"), yMax: mix("yMax"), fade: mix("fade") };
  drawRob();
  rob.raf = p >= 1 ? 0 : requestAnimationFrame(stepRob);
}

/** Draws one frame of the rent-or-buy chart from rob.shown. Label texts use the final values. */
function drawRob() {
  const { weekly, buy, horizon, yMax, fade } = rob.shown, { option, breakEven, W, small } = rob.info;
  const svg = $("rob-svg"), H = small ? 340 : 420;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("height", H);
  svg.replaceChildren();
  const m = { l: 12, r: small ? 58 : 72, t: 16, b: 34 };
  const X = w => m.l + w / horizon * (W - m.l - m.r);
  const Y = v => m.t + (1 - v / yMax) * (H - m.t - m.b);
  const defs = el("defs", {}, svg);
  const blur = el("filter", { id: "glow2", x: "-100%", y: "-100%", width: "300%", height: "300%" }, defs);
  el("feGaussianBlur", { stdDeviation: "6" }, blur);
  const clip = el("clipPath", { id: "rb-clip" }, defs);
  el("rect", { x: 0, y: m.t - 8, width: W - m.r + 8, height: H - m.t - m.b + 8 }, clip);

  // Ticks that stay just slide. While an axis rescales, new ones fade in and old ones fade out.
  const eachTick = (axis, max, draw) => {
    const now = rob.ticks[axis], old = fade < 1 && rob.oldTicks ? rob.oldTicks[axis] : now;
    for (const v of new Set([...old, ...now])) {
      if (v <= max * 1.0001) draw(v, !old.includes(v) ? fade : !now.includes(v) ? 1 - fade : 1);
    }
  };
  eachTick("y", yMax, (v, opacity) => {
    el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), stroke: "rgba(255,255,255,0.07)", opacity }, svg);
    text(svg, W - m.r + 10, Y(v) + 4, v >= 1000 ? "$" + (v / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 }) + "k" : money(v, 0), { class: "axis-text", opacity });
  });
  eachTick("x", horizon, (w, opacity) => text(svg, X(w), H - 10, formatDuration(w), { class: "axis-text", "text-anchor": "middle", opacity }));

  const rentEnd = weekly * horizon, be = buy ? buy / weekly : Infinity, crosses = be <= horizon;
  drawPriceLine(el("g", { "clip-path": "url(#rb-clip)" }, svg), defs, [{ x: X(0), y: Y(0) }, { x: X(horizon), y: Y(rentEnd) }], "rb", H - m.b, W, H);
  if (buy) {
    el("line", { class: "buy-line", x1: m.l, x2: W - m.r, y1: Y(buy), y2: Y(buy), stroke: "#fff", "stroke-width": 1.5, "stroke-dasharray": "6 5" }, svg);
    // Under the line where the rent line is above it: at the right past the crossing, at the left on phones.
    if (small) text(svg, m.l + 4, Y(buy) + 18, `Buy ${money(buy, 0)}${option.estimate ? " (est.)" : ""}`, { class: "chart-label" });
    else text(svg, W - m.r - 4, Y(buy) + (crosses ? 18 : -9), `Buy once ${money(buy, 0)}${option.estimate ? " (estimate)" : ""}`, { class: "chart-label", "text-anchor": "end" });
  }
  // Skipped when the rent line ends close to the buy line, where the labels would collide.
  if (!(crosses && be > 0.82 * horizon) && !(buy && Math.abs(Y(rentEnd) - Y(buy)) < 28)) {
    text(svg, X(horizon) - 4, Math.max(m.t + 12, Y(rentEnd) - 10), `Rent ${money(rob.to.weekly * rob.to.horizon, 0)} after ${formatDuration(rob.to.horizon)}`, { class: "chart-label", "text-anchor": "end" });
  }
  if (crosses) {
    const cx = X(be), cy = Y(buy);
    el("circle", { cx, cy, r: 12, fill: PINK, opacity: 0.6, filter: "url(#glow2)" }, svg);
    el("circle", { class: "be-dot", cx, cy, r: 5.5, fill: PINK, stroke: "#000", "stroke-width": 2 }, svg);
    // Above-left, where the rent line is still below the buy line; never past the chart's left edge.
    const t = text(svg, cx - 14, cy - 14, `Break-even after ${formatDuration(breakEven)}`, { class: "chart-label strong", "text-anchor": "end" });
    t.setAttribute("x", Math.max(m.l + t.getComputedTextLength(), cx - 14));
  }
}

function onBuyInput(e) {
  const v = parseFloat(e.target.value);
  state.buyOverride[state.selected] = Number.isFinite(v) && v > 0 ? v : NaN;
  renderRob();
}

// ---------- table view ----------

function renderTables() {
  const rows = state.rows.slice().sort((a, b) => a.gpu.localeCompare(b.gpu));
  const buyCell = gpu => {
    const o = currentOption(gpu);
    return o.kind === "rent-only" ? "Rent only" : o.kind === "buy" ? money(o.price, 0) + (o.estimate ? " (estimate)" : "") : "–";
  };
  const gpu = state.selected, series = state.byGpu.get(gpu) || [];
  const usual = rollingUsual(series);
  const from = state.latestT - USUAL_WINDOW_DAYS * DAY;
  const hist = series.map((p, i) => ({ ...p, usual: usual[i].usual })).filter(p => p.t >= from).reverse();
  $("tables").innerHTML = `
    <table>
      <caption>Every GPU right now</caption>
      <thead><tr><th scope="col">GPU</th><th scope="col">Cheapest now</th><th scope="col">Usual price</th><th scope="col">vs usual</th><th scope="col">Offers</th><th scope="col">Reliability</th><th scope="col">Buy price</th></tr></thead>
      <tbody>${rows.map(r => `<tr><th scope="row">${esc(r.gpu)}${isBestDeal(r.gpu) ? " (best deal)" : ""}</th><td>${num(money(r.now, 3))}</td><td>${num(money(r.usual, 3))}</td><td>${num(vsUsual(r.pct).short)}</td><td>${r.offers}</td><td>${num(relText(r.reliability))}</td><td>${num(buyCell(r.gpu))}</td></tr>`).join("")}</tbody>
    </table>
    <table>
      <caption>${esc(gpu)}: price history, last 7 days</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Cheapest $/hr</th><th scope="col">Usual $/hr</th><th scope="col">Offers</th></tr></thead>
      <tbody>${hist.map(p => `<tr><th scope="row">${esc(new Date(p.t).toLocaleString())}</th><td>${num(money(p.min, 3))}</td><td>${num(money(p.usual, 3))}</td><td>${p.n}</td></tr>`).join("")}</tbody>
    </table>`;
}

function renderFooter() {
  const days = (state.latestT - state.firstT) / DAY;
  $("foot-data").textContent = `Data: ${state.byGpu.size} GPU models, ${daysText(days)} of history (since ${fmtDate(state.firstT)}). Latest snapshot ${new Date(state.latestT).toISOString().replace("T", " ").slice(0, 16)} UTC.`;
  $("foot-referral").hidden = Object.keys(state.referrals).length === 0;
}


// ---------- wiring ----------

function select(gpu) {
  if (!gpu || gpu === state.selected) return;
  state.selected = gpu;
  history.replaceState(null, "", "#gpu=" + encodeURIComponent(gpu));
  renderHero(); renderWatch(); renderPrice(); renderDev(); renderRob(); renderTables();
}

const scrollTo = node => node.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });

function wire() {
  document.querySelectorAll(".gpu-open").forEach(b => b.addEventListener("click", e => {
    e.stopPropagation();
    if (!$("gpu-menu").hidden && menuFrom === b) closeMenu(); else openMenu(b);
  }));
  const menu = $("gpu-menu");
  menu.addEventListener("click", e => {
    const b = e.target.closest("button[data-gpu]"); if (!b) return;
    closeMenu(); select(b.dataset.gpu);
  });
  menu.addEventListener("keydown", e => {
    const items = [...menu.querySelectorAll("button")], i = items.indexOf(document.activeElement);
    const go = k => { e.preventDefault(); items[(k + items.length) % items.length].focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape") { e.preventDefault(); closeMenu(); }
    else if (e.key === "Tab") closeMenu(false);
  });
  document.addEventListener("click", e => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(false); });
  window.addEventListener("resize", () => closeMenu(false));

  $("pill-rob").addEventListener("click", e => { e.preventDefault(); scrollTo($("rob")); });
  $("dev-list").addEventListener("click", e => {
    const b = e.target.closest(".dev-row"); if (!b) return;
    select(b.dataset.gpu);
    $("price-box").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "center" });
  });
  $("hours").addEventListener("input", e => { state.hours = +e.target.value; renderRob(); });
  $("rob-panel").addEventListener("input", e => { if (e.target.id === "buy-price") onBuyInput(e); });
  $("obs").addEventListener("click", e => e.preventDefault());
  let frame = 0, lastNarrow = narrow(), lastW = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const w = $("price-box").clientWidth;
      if (w === lastW && narrow() === lastNarrow) return;
      lastW = w; lastNarrow = narrow();
      renderPrice(); renderRob();
    });
  }).observe(document.body);
}

function showError(err) {
  const local = location.protocol === "file:";
  $("app").innerHTML = `<section class="notice">
    <h2>${local ? "Open this page through a local web server" : "Couldn’t load the price data"}</h2>
    ${local
      ? `<p>Browsers block pages opened straight from disk from reading other files. In PowerShell, from the project folder, run <code>.\\refresh.ps1</code>, or <code>python -m http.server 8000</code> and open <code>http://localhost:8000/docs/</code>.</p>`
      : `<p>${esc(err.message)}</p><p>Start the server from the project folder, the one that contains <code>data</code> and <code>docs</code>.</p>`}
  </section>`;
}

async function main() {
  try { startScene($); } catch (err) { console.error(err); }
  try {
    await load();
    renderTop(); renderHero(); renderWatch(); renderPrice(); renderDev(); renderRob(); renderTables(); renderFooter();
    wire();
    startPanelAuroras($);
  } catch (err) {
    console.error(err);
    showError(err);
  }
  // Liquid glass: move the shine with the cursor.
  document.querySelectorAll(".lg").forEach(el=>el.addEventListener("pointermove",e=>{const r=el.getBoundingClientRect();el.style.setProperty("--mx",e.clientX-r.left+"px");el.style.setProperty("--my",e.clientY-r.top+"px")}));
}
main();
