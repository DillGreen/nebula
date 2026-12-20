// Pure calculations for the Nebula market page. No DOM, no libraries, so the
// same file runs in the browser and in the Node tests (tests/js/).

export const HOUR = 3600e3;
export const DAY = 24 * HOUR;
export const WEEKS_PER_YEAR = 52.1775;
export const USUAL_WINDOW_DAYS = 7;

// ---------- data ----------

export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.length > 1);
}

/** Turn summary.csv text into records: {t, gpu, min, med, n, rel}. */
export function parseSummary(text, fileName = "summary.csv") {
  const table = parseCSV(text);
  const header = table.shift() || [];
  const col = name => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`${fileName} has no "${name}" column`);
    return i;
  };
  const iT = col("timestamp_utc"), iG = col("gpu_name"), iMin = col("cheapest_price_per_gpu_hour"),
        iMed = col("median_price_per_gpu_hour"), iN = col("num_offers"), iR = col("avg_reliability");
  return table.map(r => ({
    t: Date.parse(r[iT]), gpu: r[iG], min: parseFloat(r[iMin]), med: parseFloat(r[iMed]),
    n: parseInt(r[iN], 10), rel: r[iR] === "" || r[iR] == null ? null : parseFloat(r[iR])
  })).filter(r => Number.isFinite(r.t) && r.gpu && Number.isFinite(r.min) && Number.isFinite(r.med));
}

/** Map of gpu -> its records sorted oldest first. Later duplicates of the same hour are dropped. */
export function groupByGpu(records) {
  const out = new Map(), seen = new Set();
  for (const r of records) {
    const key = r.t + "|" + r.gpu;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!out.has(r.gpu)) out.set(r.gpu, []);
    out.get(r.gpu).push(r);
  }
  for (const s of out.values()) s.sort((a, b) => a.t - b.t);
  return out;
}

export function median(values) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

/**
 * Who makes a GPU, from data/vendors.json: a full-name match, then its first word
 * ("RTX 4090" -> "RTX"). null when the file doesn't say, so nothing is guessed.
 */
export function vendorOf(gpu, map) {
  const lists = Object.entries((map && map.vendors) || {}), first = gpu.split(/[\s_]/)[0];
  const hit = lists.find(([, names]) => names.includes(gpu)) || lists.find(([, names]) => names.includes(first));
  return hit ? hit[0] : null;
}

// ---------- usual price and best deal ----------

/**
 * A GPU's usual price at time `at`: the median of its own cheapest price over
 * the `windowDays` days up to and including `at`. Until a full window of data
 * exists it uses whatever is available, and `days` says how much that was.
 */
export function usualPrice(series, at, windowDays = USUAL_WINDOW_DAYS) {
  const from = at - windowDays * DAY;
  const pts = series.filter(p => p.t >= from && p.t <= at);
  if (!pts.length) return null;
  return {
    value: median(pts.map(p => p.min)),
    samples: pts.length,
    days: (at - pts[0].t) / DAY,
    fullWindow: series[0].t <= from
  };
}

/** The usual price at every point of a series, for the dashed chart line. */
export function rollingUsual(series, windowDays = USUAL_WINDOW_DAYS) {
  return series.map(p => ({ t: p.t, usual: usualPrice(series, p.t, windowDays).value }));
}

// ---------- one point per day, for the price chart ----------

/** Midnight (in the visitor's time zone) of the day that contains t. */
export function localDay(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** One entry per day that has data, oldest first: {day, value: median of valueOf(p), count}. */
export function dailyMedians(points, valueOf, dayOf = localDay) {
  const days = new Map();
  for (const p of points) {
    const v = valueOf(p), day = dayOf(p.t);
    if (!Number.isFinite(v)) continue;
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(v);
  }
  return [...days].sort((a, b) => a[0] - b[0]).map(([day, vs]) => ({ day, value: median(vs), count: vs.length }));
}

/**
 * The price chart's points: one per day of data, then a final "now" point.
 *   price: the median of that day's cheapest prices; for now, the current cheapest price
 *   usual: the usual price, smoothed the same way (median over the day); for now, the current one
 *   slot:  calendar days after the first day, so a day with no data leaves a gap. Now is one past today.
 */
export function dailyChart(series, dayOf = localDay) {
  if (!series.length) return [];
  const usual = rollingUsual(series), last = series[series.length - 1];
  const usualDays = dailyMedians(usual, p => p.usual, dayOf), priceDays = dailyMedians(series, p => p.min, dayOf);
  const first = priceDays[0].day;
  const out = priceDays.map((d, i) => ({
    slot: Math.round((d.day - first) / DAY), day: d.day, price: d.value, usual: usualDays[i].value, count: d.count, now: false
  }));
  out.push({ slot: out[out.length - 1].slot + 1, day: dayOf(last.t), price: last.min, usual: usual[usual.length - 1].usual, count: 1, now: true });
  return out;
}

/**
 * One row per GPU seen in the latest snapshot: its cheapest price now, its
 * usual price, and how far now is from usual (negative = cheaper than usual).
 * Sorted with the biggest discount first.
 */
export function againstUsual(byGpu, windowDays = USUAL_WINDOW_DAYS) {
  let latestT = -Infinity;
  for (const s of byGpu.values()) if (s.length) latestT = Math.max(latestT, s[s.length - 1].t);
  const rows = [];
  for (const [gpu, s] of byGpu) {
    const last = s[s.length - 1];
    if (!last || last.t !== latestT) continue;  // not in the latest snapshot
    const u = usualPrice(s, last.t, windowDays);
    if (!u || !u.value) continue;
    rows.push({
      gpu, now: last.min, usual: u.value, pct: (last.min - u.value) / u.value * 100,
      offers: last.n, reliability: last.rel, samples: u.samples, days: u.days, fullWindow: u.fullWindow, t: last.t
    });
  }
  rows.sort((a, b) => a.pct - b.pct || a.now - b.now || a.gpu.localeCompare(b.gpu));
  return rows;
}

/**
 * The GPU furthest under its usual price. `under` is false when nothing is
 * below usual, counting a gap that rounds to 0.0% as "at usual", not under.
 */
export function bestDeal(rows) {
  if (!rows.length) return null;
  const best = rows.reduce((a, b) => (b.pct < a.pct || (b.pct === a.pct && b.now < a.now) ? b : a));
  return { ...best, under: vsUsual(best.pct).under };
}

/**
 * How a price compares with its usual price, in words the page shows.
 * Any difference that rounds to 0.0% is "at usual": the page never says
 * "0.0% under" or colours it as a discount.
 *   short: "−9.4%", "+2.1%" or "at usual"
 *   long:  "9.4% under its usual price" or "at its usual price"
 */
export function vsUsual(pct) {
  if (!Number.isFinite(pct)) return { side: "none", under: false, short: "–", long: "no usual price yet" };
  const abs = Math.abs(pct).toFixed(1);
  if (abs === "0.0") return { side: "at", under: false, short: "at usual", long: "at its usual price" };
  const side = pct < 0 ? "under" : "over";
  return { side, under: side === "under", short: (pct < 0 ? "−" : "+") + abs + "%", long: `${abs}% ${side} its usual price` };
}

/** What the bar list prints beside a bar: only the percent, and the badge for the best deal. No words. */
export function barListText(pct, isBest) {
  const v = vsUsual(pct);
  return { pct: v.side === "at" ? "0.0%" : v.short, badge: isBest ? "Best deal" : "" };
}

/** pct rounded to the one decimal the page shows, so thresholds agree with the printed number. */
const shown = pct => Math.sign(pct) * Number(Math.abs(pct).toFixed(1));

/**
 * Colour class for a GPU's difference from its usual price, the same everywhere:
 *   "under" pink: cheaper than usual   "over" blue: pricier than usual
 *   "at"    gray: rounds to 0.0%, no bar   "none": no usual price yet
 * The best deal is pink like any other cheaper GPU; it is marked by its badge.
 */
export function dealColor(pct) {
  return vsUsual(pct).side;
}

/**
 * The lowest cheapest-price in the `days` days up to `endT`, and when it was
 * last at that price. null if there is no data in the window.
 */
export function weekLow(series, endT, days = USUAL_WINDOW_DAYS) {
  let low = null;
  for (const p of series) {
    if (p.t < endT - days * DAY || p.t > endT) continue;
    if (!low || p.min <= low.min) low = { min: p.min, t: p.t };
  }
  return low;
}

/**
 * A point on the monotone line at fractional index f (0 = first point, n-1 = last).
 * The Bezier's x moves linearly with t, so the point sits exactly on the drawn curve.
 */
export function curveAt(points, f) {
  const n = points.length;
  if (!n) return null;
  const i = Math.max(0, Math.min(n - 1, f));
  if (n === 1 || i === n - 1) return { x: points[n - 1].x, y: points[n - 1].y };
  const k = Math.floor(i), t = i - k, s = monotoneSegments(points)[k], u = 1 - t;
  return {
    x: u * u * u * s.x0 + 3 * u * u * t * s.c1x + 3 * u * t * t * s.c2x + t * t * t * s.x1,
    y: u * u * u * s.y0 + 3 * u * u * t * s.c1y + 3 * u * t * t * s.c2y + t * t * t * s.y1
  };
}

/** Fractional index of the line at screen x (between the two snapshots around it). */
export function indexAtX(points, x) {
  const n = points.length;
  if (n < 2 || x <= points[0].x) return 0;
  if (x >= points[n - 1].x) return n - 1;
  let k = 0;
  while (k < n - 2 && points[k + 1].x < x) k++;
  const a = points[k].x, b = points[k + 1].x;
  return k + (b > a ? (x - a) / (b - a) : 0);
}

/** The Deal watch headline: 5%+ under usual, within 5%, or 5%+ over. */
export function dealStatus(pct) {
  if (!Number.isFinite(pct)) return { key: "none", label: "No usual price yet" };
  const r = shown(pct);
  if (r <= -5) return { key: "good", label: "Good time to rent" };
  if (r >= 5) return { key: "pricey", label: "Pricier than usual" };
  return { key: "normal", label: "Normal prices" };
}

/** One hourly bar against the usual price: 2%+ under is "under", 2%+ over is "over", else "at". */
export function hourBarClass(price, usual) {
  if (!(usual > 0) || !Number.isFinite(price)) return "at";
  const r = shown((price - usual) / usual * 100);
  return r <= -2 ? "under" : r >= 2 ? "over" : "at";
}

/**
 * Cheapest price per hour slot for the `hours` hours ending with the hour of `endT`
 * (oldest first). A slot with no snapshot has min: null, so gaps stay visible.
 */
export function hourlySlots(series, endT, hours = 72) {
  const end = Math.floor(endT / HOUR) * HOUR, start = end - (hours - 1) * HOUR;
  const slots = Array.from({ length: hours }, (_, k) => ({ t: start + k * HOUR, min: null }));
  for (const p of series) {
    const k = Math.floor((p.t - start) / HOUR);
    if (k < 0 || k >= hours) continue;
    if (slots[k].min == null || p.min < slots[k].min) slots[k].min = p.min;
  }
  return slots;
}

/**
 * Saving per `hours` GPU-hours at the current price instead of the usual one.
 * kind: "save" (now is under usual), "extra" (now is over: amount is the extra cost),
 * "even" (at usual), "none" (no usual price). amount is always positive or zero.
 */
export function saveVsUsual(now, usual, hours = 100) {
  if (!(usual > 0) || !Number.isFinite(now)) return { kind: "none", amount: null };
  const v = vsUsual((now - usual) / usual * 100);
  if (v.side === "at") return { kind: "even", amount: 0 };
  return { kind: v.under ? "save" : "extra", amount: Math.abs(usual - now) * hours };
}

/**
 * The earliest time from which the latest price is the lowest seen: walk back
 * while earlier snapshots were no cheaper. fromStart: nothing cheaper in all the data.
 * lowerT: when it was last cheaper (null if never).
 */
export function cheapestSince(series) {
  if (!series.length) return null;
  const now = series[series.length - 1].min;
  let i = series.length - 1;
  while (i > 0 && series[i - 1].min >= now) i--;
  return { t: series[i].t, fromStart: i === 0, lowerT: i > 0 ? series[i - 1].t : null };
}

/** Average reliability (0 to 1) as 1 to 5 bars: 99%+ 5, 97.5%+ 4, 95%+ 3, 90%+ 2, else 1. Uses the shown 0.1%. */
export function relBarCount(rel) {
  if (!Number.isFinite(rel)) return 0;
  const p = Math.round(rel * 1000) / 10;
  return p >= 99 ? 5 : p >= 97.5 ? 4 : p >= 95 ? 3 : p >= 90 ? 2 : 1;
}

// ---------- rent or buy ----------

/** What the page can say about buying this GPU, from data/buy_prices.json. */
export function buyOption(gpu, buyPrices) {
  const entry = buyPrices && buyPrices.gpus ? buyPrices.gpus[gpu] : null;
  if (entry && Number.isFinite(entry.price) && entry.price > 0) {
    return { kind: "buy", price: entry.price, estimate: entry.kind === "estimate", asOf: entry.as_of || null, note: entry.note || "" };
  }
  const first = gpu.split(/[\s_]/)[0];
  const rentOnly = (buyPrices && buyPrices.rent_only) || [];
  if (rentOnly.some(f => f === gpu || f === first)) return { kind: "rent-only" };
  return { kind: "unknown" };
}

export function rentCost(ratePerHour, hoursPerWeek, weeks) {
  return ratePerHour * hoursPerWeek * weeks;
}

/** Weeks of renting that cost the same as buying once. Infinity if renting costs nothing. */
export function breakEvenWeeks(buyPrice, ratePerHour, hoursPerWeek) {
  const weekly = ratePerHour * hoursPerWeek;
  if (!(weekly > 0) || !(buyPrice > 0)) return Infinity;
  return buyPrice / weekly;
}

export function formatDuration(weeks) {
  if (!Number.isFinite(weeks)) return "forever";
  if (weeks < 1) { const d = Math.max(1, Math.round(weeks * 7)); return d + (d === 1 ? " day" : " days"); }
  if (weeks < 10) { const w = Math.round(weeks); return w + (w === 1 ? " week" : " weeks"); }
  const years = weeks / WEEKS_PER_YEAR;
  if (years < 2) {
    const m = Math.round(years * 12);
    if (m === 12) return "1 year";
    return m + (m === 1 ? " month" : " months");
  }
  const y = Math.round(years * 10) / 10;
  return (Number.isInteger(y) ? y.toFixed(0) : y.toFixed(1)) + " years";
}

export const MAX_HORIZON_WEEKS = 10 * WEEKS_PER_YEAR;

/** "a" or "an" before a GPU name, by how its first letter is spoken (an RTX, an H100, a GTX). */
export function article(name) {
  const c = (name || "").trim().charAt(0).toUpperCase();
  if (/[0-9]/.test(c)) return c === "8" ? "an" : "a";
  return "AEFHILMNORSX".includes(c) ? "an" : "a";
}

const money = (x, d = 2) => "$" + x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

/**
 * The one-sentence answer for the "Rent or buy?" section, plus the numbers
 * behind it.
 */
export function rentOrBuy({ gpu, rate, hoursPerWeek, option }) {
  const weekly = rate * hoursPerWeek;
  const monthly = weekly * WEEKS_PER_YEAR / 12;
  const base = { weekly, monthly, breakEven: Infinity, kind: option.kind };
  const hrs = `${hoursPerWeek} h/week`;
  const a = article(gpu);
  if (!(rate > 0)) return { ...base, verdict: `There isn't enough price data for the ${gpu} yet.` };
  if (option.kind === "rent-only") {
    return { ...base, verdict: `The ${gpu} is a data-center GPU, so it's rent only. At ${hrs}, it costs about ${money(monthly, 0)} a month at its usual ${money(rate, 2)}/hr.` };
  }
  if (option.kind !== "buy") {
    return { ...base, verdict: `There's no buy price for the ${gpu} yet. At ${hrs}, renting costs about ${money(monthly, 0)} a month.` };
  }
  const weeks = breakEvenWeeks(option.price, rate, hoursPerWeek);
  const price = money(option.price, 0) + (option.estimate ? " (estimate)" : "");
  if (weeks > MAX_HORIZON_WEEKS) {
    return { ...base, breakEven: weeks, verdict: `At ${hrs}, renting ${a} ${gpu} at its usual ${money(rate, 2)}/hr stays cheaper than buying one for ${price} for over 10 years. Rent it.` };
  }
  const verdict = weeks < WEEKS_PER_YEAR
    ? `At ${hrs}, buying ${a} ${gpu} for ${price} pays for itself in ${formatDuration(weeks)} compared with renting at ${money(rate, 2)}/hr. Buy it if you'll keep using it.`
    : `At ${hrs}, renting ${a} ${gpu} at its usual ${money(rate, 2)}/hr costs less than buying one for ${price} for the first ${formatDuration(weeks)}. After that, buying wins.`;
  return { ...base, breakEven: weeks, verdict };
}

const HORIZONS = [4, 8, 13, 26, ...[1, 2, 3, 5, 10].map(y => y * WEEKS_PER_YEAR)];

/**
 * How many weeks the rent-or-buy chart shows: a round length with the break-even point
 * in view. It keeps `current` while the point stays inside it (36% to 80% across), so the
 * axis doesn't move with every slider step. No break-even (rent only): one year.
 */
export function rentHorizon(breakEven, current = null) {
  if (breakEven == null) return WEEKS_PER_YEAR;
  if (current && breakEven >= 0.36 * current && breakEven <= 0.8 * current) return current;
  return HORIZONS.find(h => breakEven <= 0.78 * h) || MAX_HORIZON_WEEKS;
}

/**
 * Top of the rent-or-buy dollar axis, always a round tick. Keeps `current` unless a line
 * would go off the chart; only then picks a new one, with room above the rent line for
 * its label and above the buy line for the slider panel.
 */
export function rentYMax(rentEnd, buyPrice, current = null) {
  const buy = buyPrice || 0;
  if (current && Math.max(rentEnd, buy) <= current) return current;
  return niceTicks(0, Math.max(rentEnd * 1.12, buy * 2.7), 4).pop();
}

/** Ease-out from 0 to 1: fast at first, settling at the end. Input outside 0..1 is clamped. */
export function easeOut(p) {
  const q = 1 - Math.max(0, Math.min(1, p));
  return 1 - q * q * q;
}

// ---------- smooth lines ----------

/**
 * Bezier segments for a smooth line through points [{x, y}] (x increasing),
 * using monotone cubic interpolation (Fritsch-Carlson, as in d3's curveMonotoneX).
 * Between two points the curve never goes above or below them, so it never shows
 * a price that didn't happen. Returns [{x0,y0,c1x,c1y,c2x,c2y,x1,y1}].
 */
export function monotoneSegments(points) {
  const n = points.length;
  if (n < 2) return [];
  const h = [], s = [];
  for (let i = 0; i < n - 1; i++) {
    h[i] = points[i + 1].x - points[i].x;
    s[i] = h[i] ? (points[i + 1].y - points[i].y) / h[i] : 0;
  }
  const m = new Array(n);
  for (let i = 1; i < n - 1; i++) {
    if (s[i - 1] * s[i] <= 0) { m[i] = 0; continue; }
    const p = (s[i - 1] * h[i] + s[i] * h[i - 1]) / (h[i - 1] + h[i]);
    m[i] = (Math.sign(s[i - 1]) + Math.sign(s[i])) * Math.min(Math.abs(s[i - 1]), Math.abs(s[i]), 0.5 * Math.abs(p));
  }
  if (n === 2) { m[0] = s[0]; m[1] = s[0]; }
  else {
    m[0] = (3 * s[0] - m[1]) / 2;
    m[n - 1] = (3 * s[n - 2] - m[n - 2]) / 2;
    // keep end tangents pointing the same way as their segment, so the ends can't overshoot either
    if (Math.sign(m[0]) !== Math.sign(s[0])) m[0] = 0;
    if (Math.sign(m[n - 1]) !== Math.sign(s[n - 2])) m[n - 1] = 0;
  }
  const segs = [];
  for (let i = 0; i < n - 1; i++) {
    const a = points[i], b = points[i + 1], d = h[i] / 3;
    segs.push({ x0: a.x, y0: a.y, c1x: a.x + d, c1y: a.y + m[i] * d, c2x: b.x - d, c2y: b.y - m[i + 1] * d, x1: b.x, y1: b.y });
  }
  return segs;
}

/** SVG path data for monotoneSegments. */
export function monotonePath(points) {
  if (!points.length) return "";
  const f = v => +v.toFixed(2);
  if (points.length === 1) return `M${f(points[0].x)},${f(points[0].y)}`;
  return `M${f(points[0].x)},${f(points[0].y)}` +
    monotoneSegments(points).map(g => `C${f(g.c1x)},${f(g.c1y)} ${f(g.c2x)},${f(g.c2y)} ${f(g.x1)},${f(g.y1)}`).join("");
}

// ---------- axes ----------

/** Time-axis ticks (in weeks) that land on whole weeks, months or years. */
export function durationTicks(horizon, maxTicks = 5) {
  const month = WEEKS_PER_YEAR / 12;
  let unit, steps;
  if (horizon <= 26) { unit = 1; steps = [1, 2, 4, 5, 10]; }
  else if (horizon <= 2.5 * WEEKS_PER_YEAR) { unit = month; steps = [1, 2, 3, 6]; }
  else { unit = WEEKS_PER_YEAR; steps = [1, 2, 5]; }
  const units = horizon / unit;
  const step = steps.find(s => units / s <= maxTicks) || steps[steps.length - 1];
  const ticks = [];
  for (let k = step; k * unit <= horizon + 1e-9; k += step) ticks.push(k * unit);
  return ticks;
}

/** Round, evenly spaced axis ticks covering [min, max]. */
export function niceTicks(min, max, count = 4) {
  if (!(max > min)) { const pad = Math.abs(min) * 0.1 || 1; min -= pad; max += pad; }
  const raw = (max - min) / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || 10 * mag;
  const start = Math.floor(min / step) * step, end = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return ticks.map(v => +v.toPrecision(12));
}

/**
 * Decimals for price-axis labels: at least `min` (whole cents), then as many
 * as it takes for every tick to print its exact value. Ticks are distinct, so
 * the labels never repeat, and a 0.0025 step reads $0.1775, not a rounded $0.178.
 */
export function tickDecimals(ticks, min = 2, max = 6) {
  for (let d = min; d < max; d++) {
    if (ticks.every(v => Math.abs(Number(v.toFixed(d)) - v) < 1e-12)) return d;
  }
  return max;
}

/**
 * Referral links from data/referrals.json ({ "Provider": "https://..." }).
 * Returns { provider: url } for usable links only: empty, non-string or
 * non-https values are dropped, so an empty file means no buttons and no disclosure.
 */
export function referralLinks(map) {
  const out = {};
  if (!map || typeof map !== "object" || Array.isArray(map)) return out;
  for (const [provider, url] of Object.entries(map)) {
    if (typeof url !== "string" || !url.trim()) continue;
    try {
      const u = new URL(url.trim());
      if (u.protocol === "https:") out[provider] = u.href;
    } catch { /* not a URL: skip */ }
  }
  return out;
}
