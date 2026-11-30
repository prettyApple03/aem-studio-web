// Line chart of one result along a cut through the selected element:
// standard AEM, diagonal-spring AEM and the Q4 reference at element centres.
const NS = 'http://www.w3.org/2000/svg';
const W = 640, H = 300, LEFT = 62, RIGHT = 16, TOP = 30, BOTTOM = 40;
const make = (name, attrs = {}, text) => { const el = document.createElementNS(NS, name); for (const k in attrs) el.setAttribute(k, attrs[k]); if (text !== undefined) el.textContent = text; return el; };
const niceStep = (raw) => { const p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
function label(value, step) {
  if (value === 0) return '0';
  const digits = Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)));
  return Math.abs(value) >= 1e5 || Math.abs(value) < 1e-4 ? value.toExponential(1) : value.toFixed(digits);
}
function readable(value) {
  if (!Number.isFinite(value)) return '–';
  if (value === 0) return '0';
  const m = Math.floor(Math.log10(Math.abs(value)));
  return m >= 5 || m < -4 ? value.toExponential(3) : value.toFixed(Math.max(0, 3 - m));
}

// spec: {series: [{name, color, dashed, points: [[position, value at full load] | null]}], unit, label, axis, mark, tooltip, wrap, progress}
// While the load plays (progress < 1) the axis is that of the full load and starts at zero, so the curves grow;
// at full load the axis closes in on the values, so the lines can be told apart.
export function drawProfile(svg, spec) {
  svg.textContent = '';
  svg.onpointermove = svg.onpointerleave = null;
  if (spec && spec.tooltip) spec.tooltip.hidden = true;
  if (!spec) { svg.append(make('text', {x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#666864', 'font-size': 13}, '요소를 선택하면 단면 분포를 그립니다')); return; }
  const progress = spec.progress === undefined ? 1 : spec.progress, growing = progress < 1;
  const all = spec.series.flatMap(s => s.points.filter(Boolean));
  if (!all.length) return;
  const shown = spec.series.map(s => ({...s, points: s.points.map(p => p && [p[0], p[1] * progress])}));
  const count = spec.series[0].points.length;
  const xs = spec.series[0].points.map((p, k) => p ? p[0] : null);
  // The positions of missing elements are still part of the axis.
  const known = xs.map((x, k) => x === null ? null : k).filter(k => k !== null);
  const gap = known.length > 1 ? (xs[known[known.length - 1]] - xs[known[0]]) / (known[known.length - 1] - known[0]) : 1;
  const xAt = (k) => xs[known[0]] + (k - known[0]) * gap;
  let x0 = xAt(0) - gap / 2, x1 = xAt(count - 1) + gap / 2;
  let lo = Math.min(...all.map(p => p[1])), hi = Math.max(...all.map(p => p[1]));
  if (growing) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (hi - lo < 1e-12 * Math.max(1, Math.abs(hi))) { const pad = Math.abs(hi) * .05 || 1; lo -= pad; hi += pad; }
  const step = niceStep((hi - lo) / 4); lo = Math.floor(lo / step + 1e-9) * step; hi = Math.ceil(hi / step - 1e-9) * step;
  const sx = (x) => LEFT + (x - x0) / (x1 - x0) * (W - LEFT - RIGHT), sy = (v) => H - BOTTOM - (v - lo) / (hi - lo) * (H - TOP - BOTTOM);

  for (let v = lo; v <= hi + step * 1e-6; v += step) {
    const value = Math.abs(v) < step * 1e-6 ? 0 : v, y = sy(value);
    svg.append(make('line', {x1: LEFT, x2: W - RIGHT, y1: y, y2: y, stroke: value === 0 ? '#9b9d97' : '#d9d9d3', 'stroke-width': 1}));
    svg.append(make('text', {x: LEFT - 8, y: y + 4, 'text-anchor': 'end', fill: '#666864', 'font-size': 11.5}, label(value, step)));
  }
  const xStep = niceStep((x1 - x0) / 6);
  for (let v = Math.ceil(x0 / xStep - 1e-9) * xStep; v <= x1 + xStep * 1e-6; v += xStep) {
    const x = sx(v);
    svg.append(make('line', {x1: x, x2: x, y1: H - BOTTOM, y2: H - BOTTOM + 4, stroke: '#9b9d97'}));
    svg.append(make('text', {x, y: H - BOTTOM + 17, 'text-anchor': 'middle', fill: '#666864', 'font-size': 11.5}, label(Math.abs(v) < xStep * 1e-6 ? 0 : v, xStep)));
  }
  svg.append(make('line', {x1: LEFT, x2: W - RIGHT, y1: H - BOTTOM, y2: H - BOTTOM, stroke: '#151515', 'stroke-width': 1}));
  svg.append(make('text', {x: W - RIGHT, y: H - 6, 'text-anchor': 'end', fill: '#3b3c3a', 'font-size': 11.5}, spec.axis));
  svg.append(make('text', {x: 8, y: 13, fill: '#3b3c3a', 'font-size': 11.5}, `${spec.label} [${spec.unit}]`));
  if (Number.isFinite(spec.mark)) svg.append(make('line', {x1: sx(spec.mark), x2: sx(spec.mark), y1: TOP, y2: H - BOTTOM, stroke: '#151515', 'stroke-width': 1, 'stroke-dasharray': '2 3'}));

  // The two AEM colours are close, so each line also has its own marker:
  // hollow squares for the standard model, filled dots for the diagonal-spring
  // model, dashes without markers for Q4. Markers thin out on long cuts.
  const every = Math.max(1, Math.ceil(known.length / 24));
  for (const s of shown) {
    let path = '', pen = false;
    s.points.forEach((p) => { if (!p) { pen = false; return; } path += (pen ? 'L' : 'M') + sx(p[0]).toFixed(1) + ' ' + sy(p[1]).toFixed(1); pen = true; });
    svg.append(make('path', {d: path, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', ...(s.dashed ? {'stroke-dasharray': '5 4'} : {})}));
    if (s.dashed) continue;
    s.points.forEach((p, k) => {
      if (!p || k % every) return;
      if (s.marker === 'square') svg.append(make('rect', {x: sx(p[0]) - 3, y: sy(p[1]) - 3, width: 6, height: 6, fill: '#f2f2ee', stroke: s.color, 'stroke-width': 1.6}));
      else svg.append(make('circle', {cx: sx(p[0]), cy: sy(p[1]), r: 3, fill: s.color, stroke: '#f2f2ee', 'stroke-width': 1}));
    });
  }

  // Hover: a crosshair on the nearest element and the three values.
  const cross = make('line', {y1: TOP, y2: H - BOTTOM, stroke: '#151515', 'stroke-width': 1, visibility: 'hidden'});
  svg.append(cross);
  const tip = spec.tooltip;
  svg.onpointermove = (event) => {
    const rect = svg.getBoundingClientRect(), px = (event.clientX - rect.left) / rect.width * W;
    let best = -1, distance = Infinity;
    for (const k of known) { const d = Math.abs(sx(xs[k]) - px); if (d < distance) { distance = d; best = k; } }
    if (best < 0) return;
    const x = sx(xs[best]);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    if (!tip) return;
    tip.textContent = '';
    const head = document.createElement('strong'); head.textContent = `${spec.axis.replace(' [m]', '')} = ${+xs[best].toFixed(4)} m`; tip.append(head);
    for (const s of shown) { const p = s.points[best], row = document.createElement('div'); row.textContent = `${s.name}  ${p ? readable(p[1]) : '–'} ${spec.unit}`; tip.append(row); }
    tip.hidden = false;
    const wrap = spec.wrap.getBoundingClientRect(), left = rect.left - wrap.left + x / W * rect.width;
    tip.style.left = Math.min(Math.max(left + 12, 0), wrap.width - tip.offsetWidth - 4) + 'px';
    tip.style.top = Math.max(4, event.clientY - wrap.top - tip.offsetHeight - 10) + 'px';
  };
  svg.onpointerleave = () => { cross.setAttribute('visibility', 'hidden'); if (tip) tip.hidden = true; };
}

// Load against response at the selected element: one straight line per
// solution (the analysis is linear), drawn up to the current load. The lines
// lie close together, so a second panel shows their ends magnified by a fixed
// factor: while the load grows the gap between them opens.
// spec: {series: [{name, color, dashed, marker, value}], unit, label, progress}
export function drawResponse(svg, spec) {
  svg.textContent = '';
  if (!spec) { svg.append(make('text', {x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#666864', 'font-size': 13}, '요소를 선택하면 하중–응답을 그립니다')); return; }
  const p = spec.progress, values = spec.series.map(s => s.value).filter(Number.isFinite);
  if (!values.length) return;
  const top = TOP, bottom = H - BOTTOM;
  let lo = Math.min(0, ...values), hi = Math.max(0, ...values);
  if (hi - lo < 1e-300) { lo -= 1; hi += 1; }
  const step = niceStep((hi - lo) / 4); lo = Math.floor(lo / step + 1e-9) * step; hi = Math.ceil(hi / step - 1e-9) * step;
  // The magnified panel is worth its room only when the line ends are close:
  // when it would magnify at least 1.5 times.
  const mean = values.reduce((a, b) => a + b, 0) / values.length, spread = Math.max(...values.map(v => Math.abs(v - mean)));
  const half = 1.45 * spread, zoom = spread > 0 ? (hi - lo) / (2 * half) : Infinity, magnified = values.length > 1 && zoom >= 1.5 && Number.isFinite(zoom);
  const x0 = LEFT, x1 = magnified ? 392 : W - RIGHT, zx0 = 452, zx1 = W - RIGHT;
  const sx = (f) => x0 + f * (x1 - x0), sy = (v) => bottom - (v - lo) / (hi - lo) * (bottom - top);
  for (let v = lo; v <= hi + step * 1e-6; v += step) {
    const value = Math.abs(v) < step * 1e-6 ? 0 : v, y = sy(value);
    svg.append(make('line', {x1: x0, x2: x1, y1: y, y2: y, stroke: value === 0 ? '#9b9d97' : '#d9d9d3'}));
    svg.append(make('text', {x: x0 - 8, y: y + 4, 'text-anchor': 'end', fill: '#666864', 'font-size': 11.5}, label(value, step)));
  }
  for (const f of [0, .25, .5, .75, 1]) {
    svg.append(make('line', {x1: sx(f), x2: sx(f), y1: bottom, y2: bottom + 4, stroke: '#9b9d97'}));
    svg.append(make('text', {x: sx(f), y: bottom + 17, 'text-anchor': 'middle', fill: '#666864', 'font-size': 11.5}, Math.round(100 * f)));
  }
  svg.append(make('line', {x1: x0, x2: x1, y1: bottom, y2: bottom, stroke: '#151515'}));
  svg.append(make('text', {x: x1, y: H - 6, 'text-anchor': 'end', fill: '#3b3c3a', 'font-size': 11.5}, '하중 [%]'));
  svg.append(make('text', {x: 8, y: 13, fill: '#3b3c3a', 'font-size': 11.5}, `${spec.label} [${spec.unit}]`));
  const mark = (s, x, y) => s.dashed ? make('circle', {cx: x, cy: y, r: 2.5, fill: s.color})
    : s.marker === 'square' ? make('rect', {x: x - 3.5, y: y - 3.5, width: 7, height: 7, fill: '#f2f2ee', stroke: s.color, 'stroke-width': 1.8})
    : make('circle', {cx: x, cy: y, r: 3.5, fill: s.color, stroke: '#f2f2ee', 'stroke-width': 1});
  const stroke = (s) => ({stroke: s.color, 'stroke-width': 2, 'stroke-linecap': 'round', ...(s.dashed ? {'stroke-dasharray': '5 4'} : {})});
  for (const s of spec.series) {
    if (!Number.isFinite(s.value)) continue;
    svg.append(make('line', {x1: sx(0), y1: sy(0), x2: sx(1), y2: sy(s.value), stroke: s.color, 'stroke-width': 1, opacity: .22}));       // where the line is going
    svg.append(make('line', {x1: sx(0), y1: sy(0), x2: sx(p), y2: sy(s.value * p), ...stroke(s)}));
  }
  for (const s of spec.series) if (Number.isFinite(s.value)) svg.append(mark(s, sx(p), sy(s.value * p)));

  // Line ends, magnified. The window follows the ends and keeps its size.
  if (!magnified) return;
  const centre = mean * p, wide = .08;
  const zx = (f) => zx0 + (f - (p - wide)) / (wide * 1.22) * (zx1 - zx0), zy = (v) => (top + bottom) / 2 - (v - centre) / half * (bottom - top) / 2;
  svg.append(make('rect', {x: zx0, y: top, width: zx1 - zx0, height: bottom - top, fill: '#fafaf7', stroke: '#c6c6c0'}));
  svg.append(make('text', {x: zx0, y: 13, fill: '#3b3c3a', 'font-size': 11.5}, `선 끝 확대 ×${zoom >= 10 ? Math.round(zoom) : zoom.toFixed(1)}`));
  const clip = make('clipPath', {id: 'response-zoom'}); clip.append(make('rect', {x: zx0, y: top, width: zx1 - zx0, height: bottom - top})); svg.append(clip);
  const group = make('g', {'clip-path': 'url(#response-zoom)'}); svg.append(group);
  for (const s of spec.series) {
    if (!Number.isFinite(s.value)) continue;
    const from = Math.max(0, p - wide * 1.3);
    group.append(make('line', {x1: zx(from), y1: zy(s.value * from), x2: zx(p), y2: zy(s.value * p), ...stroke(s)}));
  }
  for (const s of spec.series) if (Number.isFinite(s.value)) group.append(mark(s, zx(p), zy(s.value * p)));
  svg.append(make('path', {d: `M${x1 + 6} ${sy(centre)}H${zx0 - 8}`, stroke: '#9b9d97', 'stroke-dasharray': '2 3', fill: 'none'}));
}

// Mesh convergence: one value per mesh for each solution, against the number
// of elements along the long side (logarithmic, so that halving the element
// size is always the same step). The axis closes in on the values.
// spec: {series: [{name, color, dashed, marker, points: [[divisions, value]]}], unit, label, mark: divisions of the mesh on screen, target: {value, name} | null}
export function drawConvergence(svg, spec) {
  svg.textContent = '';
  const note = (text) => svg.append(make('text', {x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#666864', 'font-size': 13}, text));
  if (!spec) { note('‘수렴 계산’을 누르면 요소 크기를 바꿔 가며 다시 풉니다'); return; }
  const all = spec.series.flatMap(s => s.points).filter(p => Number.isFinite(p[1]));
  if (!all.length) { note('이 값은 이 모델에서 정해지지 않습니다'); return; }
  const END = 118;                                    // room for the names at the line ends
  const xs = [...new Set(all.map(p => p[0]))].sort((a, b) => a - b), l0 = Math.log(xs[0]), l1 = Math.log(xs[xs.length - 1]);
  const values = all.map(p => p[1]).concat(spec.target ? [spec.target.value] : []);
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < 1e-9 * Math.max(1e-300, Math.abs(hi), Math.abs(lo))) { const pad = Math.abs(hi) * .02 || 1; lo -= pad; hi += pad; }
  const step = niceStep((hi - lo) / 4); lo = Math.floor(lo / step + 1e-9) * step; hi = Math.ceil(hi / step - 1e-9) * step;
  const sx = (n) => LEFT + 14 + (l1 > l0 ? (Math.log(n) - l0) / (l1 - l0) : .5) * (W - LEFT - END - 28), sy = (v) => H - BOTTOM - (v - lo) / (hi - lo) * (H - TOP - BOTTOM);
  for (let v = lo; v <= hi + step * 1e-6; v += step) {
    const value = Math.abs(v) < step * 1e-6 ? 0 : v, y = sy(value);
    svg.append(make('line', {x1: LEFT, x2: W - END, y1: y, y2: y, stroke: value === 0 ? '#9b9d97' : '#d9d9d3', 'stroke-width': 1}));
    svg.append(make('text', {x: LEFT - 8, y: y + 4, 'text-anchor': 'end', fill: '#666864', 'font-size': 11.5}, label(value, step)));
  }
  let last = -Infinity;
  for (const n of xs) {
    const x = sx(n);
    svg.append(make('line', {x1: x, x2: x, y1: H - BOTTOM, y2: H - BOTTOM + 4, stroke: '#9b9d97'}));
    if (x - last < 26) continue;                      // labels that would run into each other are left out
    svg.append(make('text', {x, y: H - BOTTOM + 17, 'text-anchor': 'middle', fill: '#666864', 'font-size': 11.5}, String(n))); last = x;
  }
  svg.append(make('line', {x1: LEFT, x2: W - END, y1: H - BOTTOM, y2: H - BOTTOM, stroke: '#151515', 'stroke-width': 1}));
  svg.append(make('text', {x: W - END, y: H - 6, 'text-anchor': 'end', fill: '#3b3c3a', 'font-size': 11.5}, '긴 변의 요소 수 (오른쪽일수록 촘촘함)'));
  if (xs.includes(spec.mark)) {                     // the mesh on screen
    svg.append(make('line', {x1: sx(spec.mark), x2: sx(spec.mark), y1: TOP, y2: H - BOTTOM, stroke: '#151515', 'stroke-width': 1, 'stroke-dasharray': '2 3'}));
    svg.append(make('text', {x: sx(spec.mark), y: TOP - 6, 'text-anchor': 'middle', fill: '#3b3c3a', 'font-size': 11}, '지금 격자'));
  }
  svg.append(make('text', {x: 8, y: 13, fill: '#3b3c3a', 'font-size': 11.5}, `${spec.label}${spec.unit ? ` [${spec.unit}]` : ''}`));
  const ends = [];
  if (spec.target && Number.isFinite(spec.target.value)) {
    const y = sy(spec.target.value);
    svg.append(make('line', {x1: LEFT, x2: W - END, y1: y, y2: y, stroke: '#b23a08', 'stroke-width': 1.2, 'stroke-dasharray': '2 3'}));
    ends.push({y, name: spec.target.name, color: '#b23a08'});
  }
  for (const s of spec.series) {
    const points = s.points.filter(p => Number.isFinite(p[1])); if (!points.length) continue;
    svg.append(make('path', {d: points.map((p, k) => (k ? 'L' : 'M') + sx(p[0]).toFixed(1) + ' ' + sy(p[1]).toFixed(1)).join(''), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', ...(s.dashed ? {'stroke-dasharray': '5 4'} : {})}));
    for (const p of points) {
      const title = make('title', {}, `${s.name} · 요소 수 ${p[0]} · ${readable(p[1])}${spec.unit ? ' ' + spec.unit : ''}`);
      const mark = s.marker === 'square' ? make('rect', {x: sx(p[0]) - 3.5, y: sy(p[1]) - 3.5, width: 7, height: 7, fill: '#f2f2ee', stroke: s.color, 'stroke-width': 1.6})
        : make('circle', {cx: sx(p[0]), cy: sy(p[1]), r: s.dashed ? 2.6 : 3.4, fill: s.color, stroke: '#f2f2ee', 'stroke-width': 1});
      mark.append(title); svg.append(mark);
    }
    const end = points[points.length - 1];
    ends.push({y: sy(end[1]), name: s.name, color: s.color === '#698b98' ? '#4d6c78' : s.color});
  }
  // Names at the line ends, pushed apart where the lines meet.
  ends.sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 13) ends[k].y = ends[k - 1].y + 13;
  for (const end of ends) svg.append(make('text', {x: W - END + 8, y: Math.min(end.y, H - BOTTOM) + 4, fill: end.color, 'font-size': 11.5, 'font-weight': 600}, end.name));
}
