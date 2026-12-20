// Aurora ribbons on <canvas>, copied from design/nebula-market-v10.html (Aurora()).
// Each aurora is drawn ONCE into two frames: the given canvases (class "a", time 0) and
// clones of them (class "b", time `alt`). CSS keyframes auA/auB in nebula.css slide and
// crossfade the two frames on the GPU (transform + opacity only), so there is no
// per-frame JavaScript. Soft layers get their blur from being drawn at low resolution
// (softDiv) and scaled up, not from a CSS filter.
// One plumbing change from the mockup: a debounced ResizeObserver on the canvas replaces
// the window "resize" listener, so the chart's canvases also re-render when switching
// GPUs moves or resizes the plot area. Still only re-renders when the size really changes.
export function Aurora(cansIn, opt) {
  const cansA = cansIn, cansB = cansIn.map(c => { const b = c.cloneNode(); b.removeAttribute('id'); c.classList.add('a'); b.classList.add('b'); c.after(b); return b });
  const cans = cansA.concat(cansB);
  let seed = opt.seed || 3; const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 };
  const waves = []; for (let i = 0; i < 8; i++) waves.push([2 + r() * 6, r() * 6.28, 0.6 + r()]); for (let i = 0; i < 14; i++) waves.push([14 + r() * 40, r() * 6.28, 0.25 + r() * 0.5]);
  const rayN = (t, T) => { let v = 0, a = 0; for (const [f, p, w] of waves) { v += Math.sin(t * f + p + T * f * 0.04) * w; a += w } return v / a };
  const C1 = opt.c1 || '70,200,115', C2 = opt.c2 || '45,160,95', C3 = opt.c3 || '30,120,95'; const stars = []; for (let i = 0; i < (opt.stars || 0); i++) stars.push([r(), r() * 0.75, 0.15 + r() * 0.45, r() < 0.1 ? 1.4 : 0.8]);
  const lean = opt.lean || 0.4, dl = Math.hypot(lean, 1), dx = lean / dl, dy = -1 / dl;
  function size() { for (const c of cans) { const div = c.classList.contains('soft') ? (opt.softDiv || 6) : 2.5; c.width = Math.max(2, Math.round(c.clientWidth / div)); c.height = Math.max(2, Math.round(c.clientHeight / div)); } }
  function draw(T, list) {
    for (const c of (list || cans)) {
      const g = c.getContext('2d'); const W = c.width, H = c.height; g.clearRect(0, 0, W, H); if (stars.length && c.classList.contains('sharp')) { g.globalCompositeOperation = 'source-over'; for (const [u, v, a, z] of stars) { g.fillStyle = `rgba(225,240,235,${a})`; g.fillRect(u * W, v * H, z, z) } } g.globalCompositeOperation = 'lighter'; g.lineCap = 'butt';
      for (const rb of opt.ribbons) {
        const [p0, p1, p2] = rb.pts.map(([u, v]) => [u * W, v * H]); const C = [2 * p1[0] - (p0[0] + p2[0]) / 2, 2 * p1[1] - (p0[1] + p2[1]) / 2];
        const steps = Math.round(W * 1.4); g.lineWidth = Math.max(1.5, W / steps * 2.2);
        for (let i = 0; i <= steps; i++) {
          const t = i / steps, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, e = t * t;
          let x = a * p0[0] + b * C[0] + e * p2[0], y = a * p0[1] + b * C[1] + e * p2[1];
          y += H * 0.02 * Math.sin(t * 9 + T * 0.6 + rb.ph);
          const env = Math.pow(Math.sin(Math.PI * t), 0.8);
          const ray = Math.pow(Math.max(0, 0.5 + 0.9 * rayN(t * rb.rf + rb.ph, T)), 1.5);
          const I = rb.k * env * ray; if (I < 0.012) continue;
          const L = H * rb.h * (0.65 + 0.7 * ray);
          const x0 = x - dx * H * 0.05, y0 = y - dy * H * 0.05, x1 = x + dx * L, y1 = y + dy * L;
          const gr = g.createLinearGradient(x0, y0, x1, y1);
          gr.addColorStop(0, 'rgba(40,150,90,0)');
          gr.addColorStop(0.09, `rgba(${C1},${Math.min(1, I).toFixed(3)})`);
          gr.addColorStop(0.18, `rgba(${C2},${(I * 0.8).toFixed(3)})`);
          gr.addColorStop(0.55, `rgba(${C3},${(I * 0.3).toFixed(3)})`);
          gr.addColorStop(1, 'rgba(30,95,95,0)');
          g.strokeStyle = gr; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        }
      }
    }
  }
  const alt = opt.alt || 9; function renderAll() { size(); draw(0, cansA); draw(alt, cansB) }
  renderAll();
  let rt, lastBox = cansA[0].clientWidth + "x" + cansA[0].clientHeight;
  new ResizeObserver(() => {
    const box = cansA[0].clientWidth + "x" + cansA[0].clientHeight;
    if (box === lastBox) return;
    lastBox = box; clearTimeout(rt); rt = setTimeout(renderAll, 150);
  }).observe(cansA[0]);
}

// The three uses, with the mockup's settings.
// a) the full-width scene at the top of the page (starts before the data loads)
export function startScene($) {
  Aurora([$("sA1"), $("sA2")], { softDiv: 14, seed: 13, lean: -.45, stars: 140, c1: '60,190,120', c2: '40,150,100', c3: '30,110,100', ribbons: [
    { pts: [[.30, .10], [.62, .20], [1.05, .05]], h: .35, k: .22, rf: .8, ph: .7 },
    { pts: [[-.05, .62], [.30, .52], [.62, .70]], h: .45, k: .16, rf: .7, ph: 2.4 }] });
}
// b) the two ribbons behind the price chart, c) the Deal watch header (once they exist)
export function startPanelAuroras($) {
  Aurora([$("cA1"), $("cA2")], { softDiv: 6, seed: 5, lean: -.45, ribbons: [
    { pts: [[-.05, 1.02], [.45, .93], [1.0, .80]], h: .34, k: .42, rf: 1.0, ph: .3 },
    { pts: [[.26, .42], [.50, .60], [.74, .80]], h: .62, k: .62, rf: 1.3, ph: 2.1 }] });
  Aurora([$("hA1"), $("hA2")], { softDiv: 6, seed: 9, lean: -.45, ribbons: [
    { pts: [[.15, .55], [.55, .80], [1.05, 1.0]], h: .9, k: .55, rf: 1.2, ph: 1.0 }] });
}
