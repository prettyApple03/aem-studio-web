// AEM Studio modeler: canvas drawing. The model editor (shape, elements,
// supports, loads) and the result view (rigid elements moved and turned by the
// solution, coloured by a result).
import {centreX, centreY, shapeBounds, shapeRoles, outlinePoints, boundaryRuns} from './core.js';

export const INK = '#151515', MUTED = '#666864', LOAD = '#ee5a22', REACTION = '#27506f';
export const MODEL_COLORS = {standard: '#698b98', diagonal: '#288177', fem: '#151515'};
const PAPER = '#fafaf7';
// Two looks: the result panes are drawn on paper, the model editor like a CAD
// model space (dark, white geometry, cyan supports, orange loads, green snap marker).
const LIGHT = {paper: PAPER, ink: INK, load: LOAD, label: '#b23a08'};
export const CAD = {
  paper: '#1f252d', grid: '#283039', gridStrong: '#343e4a', ruler: '#8793a1',
  body: 'rgba(104, 190, 176, .24)', bodyLine: 'rgba(255, 255, 255, .075)', outline: '#eef2f5',
  shape: 'rgba(255, 255, 255, .42)', hole: '#8ea2b8', ink: '#5fe0cf', load: '#ff7d42', label: '#ffb08a',
  select: '#ffd166', erase: '#ff5d5d', grip: '#4c8dff', snap: '#5dff7c', cross: 'rgba(255, 255, 255, .5)', text: '#dfe6ec', xAxis: '#e2574c', yAxis: '#58c26b'
};
const FONT = '"DM Sans", "Noto Sans KR", "Malgun Gothic", sans-serif';
const SIDE_STEP = {right: [1, 0], top: [0, 1], left: [-1, 0], bottom: [0, -1]};

// Which of n faces in a row get a symbol when they are closer than the symbol
// spacing: every `every`-th one, and the last when it is not next to one of those.
const shown = (k, n, every) => k % every === 0 || (k === n - 1 && (n - 1) % every > every / 2);

// ------------------------------------------------------------ colour scales
const mix = (a, b, t) => 'rgb(' + a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(',') + ')';
const SEQ_LOW = [226, 238, 234], SEQ_HIGH = [29, 104, 94];
const DIV_MID = [233, 238, 236], DIV_POS = [190, 84, 36], DIV_NEG = [62, 88, 200];
export const SEQ_STEPS = 64, DIV_STEPS = 64;
// Sequential: index 0..SEQ_STEPS. Diverging: index 0..2*DIV_STEPS, the middle is zero.
export const SEQ_LUT = Array.from({length: SEQ_STEPS + 1}, (_, k) => mix(SEQ_LOW, SEQ_HIGH, k / SEQ_STEPS));
export const DIV_LUT = Array.from({length: 2 * DIV_STEPS + 1}, (_, k) => {
  const f = (k - DIV_STEPS) / DIV_STEPS;
  return mix(DIV_MID, f < 0 ? DIV_NEG : DIV_POS, Math.abs(f));
});
export const SEQ_GRADIENT = `linear-gradient(90deg, ${SEQ_LUT[0]}, ${SEQ_LUT[SEQ_STEPS]})`;
export const DIV_GRADIENT = `linear-gradient(90deg, ${DIV_LUT[0]}, ${DIV_LUT[DIV_STEPS]} 50%, ${DIV_LUT[2 * DIV_STEPS]})`;

// ------------------------------------------------------------ canvas helpers
export function setupCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const w = Math.round(rect.width), h = Math.round(rect.height);
  if (!w || !h) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvas.width !== pw) canvas.width = pw;
  if (canvas.height !== ph) canvas.height = ph;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(pw / w, 0, 0, ph / h, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
  return {ctx, w, h};
}

// World (m, y up) to screen (px, y down), fitted with equal scales.
export function projection(bounds, w, h, pad) {
  const [x0, y0, x1, y1] = bounds;
  const scale = Math.min((w - 2 * pad) / Math.max(x1 - x0, 1e-9), (h - 2 * pad) / Math.max(y1 - y0, 1e-9));
  const ox = (w - scale * (x1 - x0)) / 2 - scale * x0, oy = (h + scale * (y1 - y0)) / 2 + scale * y0;
  return {
    scale,
    toScreen: (x, y) => [ox + scale * x, oy - scale * y],
    toWorld: (sx, sy) => [(sx - ox) / scale, (oy - sy) / scale]
  };
}

function line(ctx, ax, ay, bx, by, color, width = 1) {
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
}
function arrow(ctx, ax, ay, bx, by, color, width = 1.6) {
  const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
  if (d < 2) return;
  const ux = dx / d, uy = dy / d, size = Math.min(7, d * .45);
  line(ctx, ax, ay, bx - ux * size * .7, by - uy * size * .7, color, width);
  ctx.fillStyle = color; ctx.beginPath();
  ctx.moveTo(bx, by); ctx.lineTo(bx - size * ux + size * .5 * uy, by - size * uy - size * .5 * ux);
  ctx.lineTo(bx - size * ux - size * .5 * uy, by - size * uy + size * .5 * ux); ctx.closePath(); ctx.fill();
}
function text(ctx, value, x, y, {color = INK, size = 12, align = 'left', weight = 500, base = 'middle', halo = false} = {}) {
  ctx.font = `${weight} ${size}px ${FONT}`; ctx.textAlign = align; ctx.textBaseline = base;
  if (halo) { ctx.strokeStyle = halo === true ? PAPER : halo; ctx.lineWidth = 3.5; ctx.lineJoin = 'round'; ctx.strokeText(value, x, y); ctx.lineJoin = 'miter'; }
  ctx.fillStyle = color; ctx.fillText(value, x, y);
}
const niceStep = (raw) => { const p = Math.pow(10, Math.floor(Math.log10(raw))); const f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
const trim = (v) => String(+v.toFixed(6));

function drawLattice(ctx, view, w, h, step, lines = true) {
  const [wx0, wy1] = view.toWorld(0, 0), [wx1, wy0] = view.toWorld(w, h);
  let fine = step;                      // element lines, thinned to 1-2-5 multiples when they get closer than 7 px
  for (let k = 0; fine * view.scale < 7; k++) fine = step * [2, 5, 10][k % 3] * Math.pow(10, Math.floor(k / 3));
  const strong = niceStep(70 / view.scale);
  ctx.fillStyle = CAD.paper; ctx.fillRect(0, 0, w, h);
  ctx.lineWidth = 1;
  for (const [gap, color] of lines ? [[fine, CAD.grid], [strong, CAD.gridStrong]] : []) {
    ctx.strokeStyle = color; ctx.beginPath();
    for (let k = Math.ceil(wx0 / gap); k * gap <= wx1; k++) { const x = Math.round(view.toScreen(k * gap, 0)[0]) + .5; ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let k = Math.ceil(wy0 / gap); k * gap <= wy1; k++) { const y = Math.round(view.toScreen(0, k * gap)[1]) + .5; ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  }
  // Ruler numbers along the bottom and the left, in metres.
  for (let k = Math.ceil(wx0 / strong); k * strong <= wx1; k++) { const x = view.toScreen(k * strong, 0)[0]; if (x > 22 && x < w - 34) text(ctx, trim(k * strong), x + 3, h - 9, {color: CAD.ruler, size: 10.5}); }
  for (let k = Math.ceil(wy0 / strong); k * strong <= wy1; k++) { const y = view.toScreen(0, k * strong)[1]; if (y < h - 22 && y > 14) text(ctx, trim(k * strong), 5, y - 7, {color: CAD.ruler, size: 10.5}); }
  text(ctx, 'm', w - 6, h - 9, {color: CAD.ruler, size: 10.5, align: 'right'});
  // The origin, as a CAD coordinate icon: X to the right, Y up.
  const [ox, oy] = view.toScreen(0, 0);
  if (ox > -40 && ox < w + 40 && oy > -40 && oy < h + 40) {
    arrow(ctx, ox, oy, ox + 34, oy, CAD.xAxis, 1.4); arrow(ctx, ox, oy, ox, oy - 34, CAD.yAxis, 1.4);
    text(ctx, 'X', ox + 40, oy + 1, {color: CAD.xAxis, size: 10.5, weight: 700}); text(ctx, 'Y', ox, oy - 42, {color: CAD.yAxis, size: 10.5, weight: 700, align: 'center'});
  }
}

function faceSegment(mesh, e, side, pose) {
  const h = mesh.h, [di, dj] = SIDE_STEP[side];
  const mx = di * h / 2, my = dj * h / 2, tx = -dj * h / 2, ty = di * h / 2;
  return pose ? [pose(e, mx - tx, my - ty), pose(e, mx + tx, my + ty), pose(e, mx, my)]
    : [[centreX(mesh, e) + mx - tx, centreY(mesh, e) + my - ty], [centreX(mesh, e) + mx + tx, centreY(mesh, e) + my + ty], [centreX(mesh, e) + mx, centreY(mesh, e) + my]];
}

// Support symbols on faces. Held in x, y and rotation: a ground line with
// hatching. Otherwise a triangle, with a roller line when only one direction is held.
function drawSupports(ctx, view, mesh, model, items, pose, emphasis, theme = LIGHT) {
  const cell = mesh.h * view.scale;
  (model.supports || []).forEach((support, index) => {
    const item = items.supports[index]; if (!item) return;
    const fix = support.fix || [1, 1, 1], strong = emphasis && emphasis.type === 'support' && emphasis.index === index;
    const color = strong && theme.select ? theme.select : theme.ink, width = strong ? 2.6 : 1.8;
    const symbol = (sx, sy, nx, ny, withBase) => {         // triangle outside the body, apex on the face
      const s = 7.5, tx = -ny, ty = nx;
      ctx.fillStyle = theme.paper; ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath();
      ctx.moveTo(sx, sy); ctx.lineTo(sx + nx * s * 1.25 + tx * s * .8, sy + ny * s * 1.25 + ty * s * .8);
      ctx.lineTo(sx + nx * s * 1.25 - tx * s * .8, sy + ny * s * 1.25 - ty * s * .8); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (withBase) { const o = s * 1.25 + 3.5; line(ctx, sx + nx * o + tx * s, sy + ny * o + ty * s, sx + nx * o - tx * s, sy + ny * o - ty * s, color, 1.5); }
    };
    if (support.kind === 'point') {
      if (item.e < 0) return;
      const p = pose ? pose(item.e, 0, 0) : [centreX(mesh, item.e), centreY(mesh, item.e)], [sx, sy] = view.toScreen(p[0], p[1]);
      if (fix[2]) { ctx.fillStyle = color; ctx.fillRect(sx - 5, sy - 5, 10, 10); }
      else symbol(sx, sy, fix[0] && !fix[1] ? -1 : 0, fix[0] && !fix[1] ? 0 : 1, !(fix[0] && fix[1]));
      return;
    }
    const every = Math.max(1, Math.ceil(15 / cell));
    item.faces.forEach(({e, side}, k) => {
      const [a, b, m] = faceSegment(mesh, e, side, pose), [di, dj] = SIDE_STEP[side], nx = di, ny = -dj;
      const [ax, ay] = view.toScreen(a[0], a[1]), [bx, by] = view.toScreen(b[0], b[1]), [mx, my] = view.toScreen(m[0], m[1]);
      if (fix[0] && fix[1] && fix[2]) {
        const o = 3;
        line(ctx, ax + nx * o, ay + ny * o, bx + nx * o, by + ny * o, color, width);
        const ticks = Math.max(1, Math.round(cell / 7));
        for (let q = 0; q < ticks; q++) {
          const f = (q + .5) / ticks, px = ax + (bx - ax) * f + nx * o, py = ay + (by - ay) * f + ny * o;
          const tx = (bx - ax) / (cell || 1), ty = (by - ay) / (cell || 1);
          line(ctx, px, py, px + nx * 6 - tx * 4, py + ny * 6 - ty * 4, color, 1);
        }
      } else if (shown(k, item.faces.length, every)) {
        if (fix[0] || fix[1]) symbol(mx, my, nx, ny, !(fix[0] && fix[1]));
        else if (fix[2]) { ctx.fillStyle = color; ctx.fillRect(mx + nx * 6 - 3.5, my + ny * 6 - 3.5, 7, 7); }
      }
    });
  });
}

// Load arrows. `factor` (0..1) shortens them while the load ramps up.
function drawLoads(ctx, view, mesh, model, items, pose, factor, emphasis, labels, theme = LIGHT) {
  const cell = mesh.h * view.scale, loads = model.loads || [];
  let peakQ = 0, peakF = 0;
  for (const load of loads) { if (load.kind === 'point') peakF = Math.max(peakF, Math.hypot(load.fx || 0, load.fy || 0)); else peakQ = Math.max(peakQ, Math.hypot(load.qx || 0, load.qy || 0)); }
  loads.forEach((load, index) => {
    const item = items.loads[index]; if (!item) return;
    const strong = emphasis && emphasis.type === 'load' && emphasis.index === index, width = strong ? 2.4 : 1.6, color = strong && theme.select ? theme.select : theme.load;
    if (load.kind === 'point') {
      const size = Math.hypot(load.fx || 0, load.fy || 0); if (!size || item.e < 0) return;
      const p = pose ? pose(item.e, 0, 0) : [centreX(mesh, item.e), centreY(mesh, item.e)], [sx, sy] = view.toScreen(p[0], p[1]);
      const len = (22 + 16 * size / peakF) * Math.max(factor, .12), ux = load.fx / size, uy = -load.fy / size;
      arrow(ctx, sx - ux * len, sy - uy * len, sx, sy, color, width + .6);
      if (labels) text(ctx, trim(size) + ' kN', sx - ux * (len + 6), sy - uy * (len + 6), {color: theme.label, size: 11.5, weight: 600, align: ux > .3 ? 'right' : ux < -.3 ? 'left' : 'center', base: uy > .3 ? 'bottom' : uy < -.3 ? 'top' : 'middle', halo: theme.paper});
      return;
    }
    const size = Math.hypot(load.qx || 0, load.qy || 0); if (!size || !item.faces.length) return;
    const ux = load.qx / size, uy = -load.qy / size, len = (13 + 13 * size / peakQ) * Math.max(factor, .12);
    const every = Math.max(1, Math.ceil(13 / cell));
    // A faint band over every loaded face, closed by a line on its outer side:
    // the load is spread over the whole stretch, also where the arrows are
    // thinned out. One path, so that bands of neighbouring faces do not add up.
    const band = new Path2D(), rim = new Path2D();
    for (const {e, side} of item.faces) {
      const [a, b] = faceSegment(mesh, e, side, pose), [di, dj] = SIDE_STEP[side], nx = di, ny = -dj, along = ux * nx + uy * ny;
      const [ax, ay] = view.toScreen(a[0], a[1]), [bx, by] = view.toScreen(b[0], b[1]);
      // Offsets of the inner and the outer side of the band from the face, as for the arrows below.
      const [ix, iy, ox, oy] = along > .2 ? [nx * 2, ny * 2, nx * 2 + ux * len, ny * 2 + uy * len]
        : along < -.2 ? [-ux * 2, -uy * 2, -ux * (len + 2), -uy * (len + 2)] : [nx * 2, ny * 2, nx * 10, ny * 10];
      band.moveTo(ax + ix, ay + iy); band.lineTo(bx + ix, by + iy); band.lineTo(bx + ox, by + oy); band.lineTo(ax + ox, ay + oy); band.closePath();
      rim.moveTo(ax + ox, ay + oy); rim.lineTo(bx + ox, by + oy);
    }
    ctx.save(); ctx.fillStyle = ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.lineCap = 'round';
    ctx.globalAlpha = .15; ctx.fill(band); ctx.globalAlpha = .7; ctx.stroke(rim); ctx.restore();
    item.faces.forEach(({e, side}, k) => {
      if (!shown(k, item.faces.length, every)) return;
      const [, , m] = faceSegment(mesh, e, side, pose), [di, dj] = SIDE_STEP[side], nx = di, ny = -dj;
      const [mx, my] = view.toScreen(m[0], m[1]), along = ux * nx + uy * ny;
      if (along > .2) arrow(ctx, mx + nx * 2, my + ny * 2, mx + nx * 2 + ux * len, my + ny * 2 + uy * len, color, width);       // pulls away from the face
      else if (along < -.2) arrow(ctx, mx - ux * (len + 2), my - uy * (len + 2), mx - ux * 2, my - uy * 2, color, width);           // pushes onto the face
      else arrow(ctx, mx + nx * 6 - ux * len / 2, my + ny * 6 - uy * len / 2, mx + nx * 6 + ux * len / 2, my + ny * 6 + uy * len / 2, color, width);  // along the face
    });
    if (labels) {
      const mid = item.faces[item.faces.length >> 1], [, , m] = faceSegment(mesh, mid.e, mid.side, pose), [di, dj] = SIDE_STEP[mid.side];
      const [mx, my] = view.toScreen(m[0], m[1]), off = len + 16;
      text(ctx, trim(size) + ' MPa', mx + di * off, my - dj * off, {color: theme.label, size: 11.5, weight: 600, align: di > 0 ? 'left' : di < 0 ? 'right' : 'center', halo: theme.paper});
    }
  });
}

// ------------------------------------------------------------ model editor

export function editorBounds(model) {
  let box = null;
  const grow = (b) => { box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b.slice(); };
  for (const shape of model.shapes) grow(shapeBounds(shape));
  if (!box) box = [0, 0, 4, 3];
  const margin = Math.max((box[2] - box[0]) * .16, (box[3] - box[1]) * .16, 4 * model.mesh.h, .3);
  return [box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin];
}

function traceShape(ctx, view, shape) {
  ctx.beginPath();
  if (shape.type === 'rect') {
    const [x0, y0] = view.toScreen(shape.x, shape.y + shape.h), [x1, y1] = view.toScreen(shape.x + shape.w, shape.y);
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
  } else if (shape.type === 'circle') {
    const [cx, cy] = view.toScreen(shape.cx, shape.cy); ctx.arc(cx, cy, Math.max(shape.r * view.scale, .5), 0, 2 * Math.PI);
  } else if (shape.points.length) {
    outlinePoints(shape).forEach((p, k) => { const [x, y] = view.toScreen(p[0], p[1]); if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    if (!shape.open) ctx.closePath();
  }
}
// Points of a shape that the cursor can snap to: [x, y, kind] with kind
// 'end' (corner, vertex), 'mid' (middle of a side), 'cen' (centre) or 'quad' (quadrant of a circle).
export function snapPoints(shape) {
  if (shape.type === 'rect') {
    const {x, y, w, h} = shape;
    return [[x, y, 'end'], [x + w, y, 'end'], [x + w, y + h, 'end'], [x, y + h, 'end'], [x + w / 2, y, 'mid'], [x + w, y + h / 2, 'mid'], [x + w / 2, y + h, 'mid'], [x, y + h / 2, 'mid'], [x + w / 2, y + h / 2, 'cen']];
  }
  if (shape.type === 'circle') { const {cx, cy, r} = shape; return [[cx, cy, 'cen'], [cx + r, cy, 'quad'], [cx, cy + r, 'quad'], [cx - r, cy, 'quad'], [cx, cy - r, 'quad']]; }
  const out = shape.points.map(p => [p[0], p[1], 'end']), n = shape.points.length;
  for (let k = 0; k < (shape.open ? n - 1 : n); k++) {
    const a = shape.points[k], b = shape.points[(k + 1) % n], bulge = shape.bulges && shape.bulges[k] || 0;
    // The middle of an arc lies off the chord by bulge * half the chord, to the right of a -> b for a positive bulge.
    out.push([(a[0] + b[0]) / 2 + bulge * (b[1] - a[1]) / 2, (a[1] + b[1]) / 2 - bulge * (b[0] - a[0]) / 2, 'mid']);
  }
  return out;
}

// scene: {model, mesh, items, bounds, selection, draft, box, cursor, snap, run, runKind, note}
//   selection  {type: 'shape' | 'support' | 'load', index}
//   draft      a shape being drawn (outlines carry open: true until they are closed)
//   box        [x0, y0, x1, y1] being dragged for a support or a load
//   cursor     [sx, sy] of the mouse, for the crosshair
//   snap       {x, y, kind} where the next click lands
//   runs       the stretches of outline under the cursor that a click would pick (support and load tools)
//   erase      what the erase tool would remove: {type, index}
//   note       text beside the cursor: sizes while drawing
export function drawEditor(canvas, scene) {
  const setup = setupCanvas(canvas); if (!setup) return null;
  const {ctx, w, h} = setup, {model, mesh, items} = scene;
  // The erase tool marks what a click would remove, in red, in place of the selection.
  const selection = scene.erase || scene.selection, mark = scene.erase ? CAD.erase : CAD.select, theme = {...CAD, select: mark};
  const view = projection(scene.bounds, w, h, 26);
  drawLattice(ctx, view, w, h, model.mesh.h, scene.grid !== false);

  if (mesh) {
    // Drawn so that the cost follows what is on screen, not the number of
    // elements: the body as one bar per run of elements in a row, element lines
    // only inside the view, the outline from its straight stretches.
    const cell = mesh.h * view.scale, {nx, ny, idOf, i0, j0, h: size} = mesh;
    const [wx0, wy1] = view.toWorld(0, 0), [wx1, wy0] = view.toWorld(w, h);
    const a0 = Math.max(0, Math.floor(wx0 / size) - i0), a1 = Math.min(nx - 1, Math.floor(wx1 / size) - i0);
    const b0 = Math.max(0, Math.floor(wy0 / size) - j0), b1 = Math.min(ny - 1, Math.floor(wy1 / size) - j0);
    ctx.fillStyle = CAD.body; ctx.beginPath();
    for (let b = b0; b <= b1; b++) {
      const sy = view.toScreen(0, (j0 + b + 1) * size)[1];
      for (let a = a0, start = -1; a <= a1 + 1; a++) {
        const on = a <= a1 && idOf[b * nx + a] >= 0;
        if (on && start < 0) start = a;
        else if (!on && start >= 0) { const sx = view.toScreen((i0 + start) * size, 0)[0]; ctx.rect(sx, sy, (a - start) * cell, cell); start = -1; }
      }
    }
    ctx.fill();
    if (cell >= 4) {          // element lines, inside the body only
      ctx.strokeStyle = CAD.bodyLine; ctx.lineWidth = 1; ctx.beginPath();
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
        if (idOf[b * nx + a] < 0) continue;
        const [sx, sy] = view.toScreen((i0 + a) * size, (j0 + b + 1) * size);
        ctx.moveTo(sx + cell, sy); ctx.lineTo(sx + cell, sy + cell); ctx.lineTo(sx, sy + cell);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = CAD.outline; ctx.lineWidth = 1.4; ctx.beginPath();
    for (const run of boundaryRuns(mesh)) { const p = view.toScreen(run.a[0], run.a[1]), q = view.toScreen(run.b[0], run.b[1]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); }
    ctx.stroke();
  }

  // The drawn shapes, thin: the exact outline. Holes are dashed; the selected
  // shape is highlighted and shows its grips.
  const roles = shapeRoles(model.shapes);
  model.shapes.forEach((shape, index) => {
    const chosen = selection && selection.type === 'shape' && selection.index === index, hole = roles[index].op === 'sub';
    traceShape(ctx, view, shape);
    ctx.setLineDash(chosen ? [6, 4] : hole ? [5, 4] : []);
    const open = roles[index].op === 'line';      // an open line: drawn geometry, bright
    ctx.strokeStyle = chosen ? mark : hole ? CAD.hole : open ? CAD.outline : CAD.shape; ctx.lineWidth = chosen ? (scene.erase ? 2.6 : 1.8) : open ? 1.3 : 1; ctx.stroke();
    ctx.setLineDash([]);
    if (chosen && !scene.erase) for (const p of snapPoints(shape)) {
      if (p[2] === 'mid' && shape.type !== 'rect') continue;
      const [x, y] = view.toScreen(p[0], p[1]); ctx.fillStyle = CAD.grip; ctx.fillRect(x - 3.5, y - 3.5, 7, 7); ctx.strokeStyle = CAD.paper; ctx.lineWidth = 1; ctx.strokeRect(x - 3.5, y - 3.5, 7, 7);
    }
  });

  if (mesh && scene.runs) {        // the edge a click would pick
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = scene.runKind === 'load' ? 'rgba(255, 125, 66, .85)' : 'rgba(95, 224, 207, .85)'; ctx.lineWidth = 5; ctx.beginPath();
    for (const run of scene.runs) { const a = view.toScreen(run.a[0], run.a[1]), b = view.toScreen(run.b[0], run.b[1]); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke(); ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  }
  if (mesh && items) {
    drawSupports(ctx, view, mesh, model, items, null, selection, theme);
    drawLoads(ctx, view, mesh, model, items, null, 1, selection, true, theme);
    // What the selected support or load picks: its box, or its line along a sloping edge.
    const chosen = selection && selection.type !== 'shape' ? (selection.type === 'support' ? model.supports : model.loads)[selection.index] : null;
    if (chosen && chosen.kind === 'edge') {
      ctx.setLineDash([4, 3]); ctx.strokeStyle = mark; ctx.lineWidth = 1.2;
      if (chosen.line) { const a = view.toScreen(chosen.line[0], chosen.line[1]), b = view.toScreen(chosen.line[2], chosen.line[3]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
      else { const [x0, y0] = view.toScreen(chosen.box[0], chosen.box[3]), [x1, y1] = view.toScreen(chosen.box[2], chosen.box[1]); ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); }
      ctx.setLineDash([]);
    }
  }

  if (scene.draft) {
    traceShape(ctx, view, scene.draft);
    ctx.fillStyle = 'rgba(255, 209, 102, .13)';
    if (!scene.draft.open) ctx.fill();
    ctx.strokeStyle = CAD.select; ctx.lineWidth = 1.6; ctx.stroke();
    if (scene.draft.type === 'circle' && scene.snap) { const a = view.toScreen(scene.draft.cx, scene.draft.cy), b = view.toScreen(scene.snap.x, scene.snap.y); ctx.setLineDash([3, 3]); line(ctx, a[0], a[1], b[0], b[1], CAD.select, 1); ctx.setLineDash([]); ctx.fillStyle = CAD.grip; ctx.fillRect(a[0] - 3, a[1] - 3, 6, 6); }
    if (scene.draft.type === 'poly' && scene.draft.fixed) scene.draft.points.slice(0, scene.draft.fixed).forEach(p => { const [x, y] = view.toScreen(p[0], p[1]); ctx.fillStyle = CAD.grip; ctx.fillRect(x - 3, y - 3, 6, 6); });
  }
  if (scene.box) {
    const [x0, y0] = view.toScreen(Math.min(scene.box[0], scene.box[2]), Math.max(scene.box[1], scene.box[3]));
    const [x1, y1] = view.toScreen(Math.max(scene.box[0], scene.box[2]), Math.min(scene.box[1], scene.box[3]));
    // Erase window: solid when dragged left to right (inside only), dashed when dragged right to left (crossing).
    const color = scene.boxKind ? '255, 93, 93' : scene.runKind === 'load' ? '255, 125, 66' : '95, 224, 207';
    ctx.fillStyle = `rgba(${color}, .14)`; ctx.fillRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4);
    ctx.setLineDash(scene.boxKind === 'window' ? [] : [4, 3]); ctx.strokeStyle = `rgb(${color})`; ctx.lineWidth = 1.2; ctx.strokeRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4); ctx.setLineDash([]);
  }

  if (scene.pull) {                // a load being drawn: the arrow from the cursor to the loaded point
    const a = view.toScreen(scene.pull[0][0], scene.pull[0][1]), b = view.toScreen(scene.pull[1][0], scene.pull[1][1]);
    arrow(ctx, a[0], a[1], b[0], b[1], CAD.select, 2.6);
    ctx.fillStyle = CAD.grip; ctx.fillRect(b[0] - 3, b[1] - 3, 6, 6);
  }
  if (scene.guide) {               // copy, move, rotate: from the base point; mirror: the mirror line
    const a = view.toScreen(scene.guide[0][0], scene.guide[0][1]), b = view.toScreen(scene.guide[1][0], scene.guide[1][1]);
    ctx.setLineDash(scene.guide[2] === 'mirror' ? [9, 4, 2, 4] : [3, 3]); line(ctx, a[0], a[1], b[0], b[1], CAD.select, 1.2); ctx.setLineDash([]);
    ctx.fillStyle = CAD.grip; ctx.fillRect(a[0] - 3, a[1] - 3, 6, 6);
  }
  // Crosshair, snap marker and the size note, as in a CAD window.
  if (scene.cursor) {
    const [cx, cy] = scene.cursor;
    ctx.strokeStyle = CAD.cross; ctx.lineWidth = 1; ctx.beginPath();
    ctx.moveTo(Math.round(cx) + .5, 0); ctx.lineTo(Math.round(cx) + .5, h); ctx.moveTo(0, Math.round(cy) + .5); ctx.lineTo(w, Math.round(cy) + .5); ctx.stroke();
    ctx.strokeRect(Math.round(cx) - 4.5, Math.round(cy) - 4.5, 10, 10);
  }
  if (scene.snap && scene.snap.kind !== 'free') {
    const [sx, sy] = view.toScreen(scene.snap.x, scene.snap.y), kind = scene.snap.kind, r = 6.5;
    ctx.strokeStyle = CAD.snap; ctx.lineWidth = 1.8; ctx.beginPath();
    if (kind === 'end') ctx.rect(sx - r, sy - r, 2 * r, 2 * r);
    else if (kind === 'mid') { ctx.moveTo(sx, sy - r); ctx.lineTo(sx + r, sy + r * .8); ctx.lineTo(sx - r, sy + r * .8); ctx.closePath(); }
    else if (kind === 'cen') ctx.arc(sx, sy, r, 0, 2 * Math.PI);
    else if (kind === 'quad') { ctx.moveTo(sx, sy - r); ctx.lineTo(sx + r, sy); ctx.lineTo(sx, sy + r); ctx.lineTo(sx - r, sy); ctx.closePath(); }
    else if (kind === 'int') { ctx.moveTo(sx - r, sy - r); ctx.lineTo(sx + r, sy + r); ctx.moveTo(sx + r, sy - r); ctx.lineTo(sx - r, sy + r); }
    else if (kind === 'near') { ctx.moveTo(sx - r, sy - r); ctx.lineTo(sx + r, sy - r); ctx.lineTo(sx - r, sy + r); ctx.lineTo(sx + r, sy + r); ctx.closePath(); }
    else { ctx.moveTo(sx - 4, sy); ctx.lineTo(sx + 4, sy); ctx.moveTo(sx, sy - 4); ctx.lineTo(sx, sy + 4); }       // grid point
    ctx.stroke();
    const name = {end: '끝점', mid: '중간점', cen: '중심', quad: '사분점', int: '교차점', near: '근처점'}[kind];
    if (name) text(ctx, name, sx + 11, sy + 15, {color: CAD.snap, size: 11, weight: 600, halo: CAD.paper});
  }
  if (scene.note && scene.cursor) text(ctx, scene.note, scene.cursor[0] + 14, scene.cursor[1] - 14, {color: CAD.text, size: 12, weight: 600, halo: CAD.paper});
  return view;
}

// ------------------------------------------------------------ result view
// Colours of a scale as pixel values (little-endian RGBA), and one picture buffer per canvas.
const pixelTables = new Map(), pixelStore = new WeakMap(), PAPER_PIXEL = 0xfff7fafa;
function lutPixels(lut) {
  if (!pixelTables.has(lut)) pixelTables.set(lut, Uint32Array.from(lut, (text) => { const [r, g, b] = text.match(/\d+/g).map(Number); return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0; }));
  return pixelTables.get(lut);
}


// Bounds that hold the body before and after it moves, for every given solution.
export function resultBounds(mesh, solutions, factor) {
  const r = mesh.h * .75;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let e = 0; e < mesh.count; e++) {
    const x = centreX(mesh, e), y = centreY(mesh, e);
    x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r);
    for (const u of solutions) {
      const px = x + factor * u[3 * e], py = y + factor * u[3 * e + 1];
      x0 = Math.min(x0, px - r); x1 = Math.max(x1, px + r); y0 = Math.min(y0, py - r); y1 = Math.max(y1, py + r);
    }
  }
  return [x0, y0, x1, y1];
}

// scene: {mesh, model, items, u, factor, bounds, lut, shade (Int16Array of LUT
// indices at this load step), selected, cut, ghost, reactions, reactionScale, loadFactor}
// Returns the view and a hit-test for element centres.
export function drawResult(canvas, scene) {
  const setup = setupCanvas(canvas); if (!setup) return null;
  const {ctx, w, h} = setup, {mesh, u, factor, lut, shade} = scene;
  const view = projection(scene.bounds, w, h, 38), half = mesh.h / 2, cell = mesh.h * view.scale;
  ctx.fillStyle = PAPER; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(21,21,21,.07)';
  for (let y = 11; y < h; y += 18) for (let x = 11; x < w; x += 18) ctx.fillRect(x, y, 1.3, 1.3);

  // Where a point of element e (offset from its centre) is after the motion.
  const pose = (e, rx, ry) => {
    const t = factor * u[3 * e + 2], c = Math.cos(t), s = Math.sin(t);
    return [centreX(mesh, e) + factor * u[3 * e] + c * rx - s * ry, centreY(mesh, e) + factor * u[3 * e + 1] + s * rx + c * ry];
  };

  if (scene.ghost && cell >= 3) {          // outline before loading
    ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(21,21,21,.42)'; ctx.lineWidth = 1; ctx.beginPath();
    for (const run of boundaryRuns(mesh)) { const p = view.toScreen(run.a[0], run.a[1]), q = view.toScreen(run.b[0], run.b[1]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); }
    ctx.stroke(); ctx.setLineDash([]);
  }

  // Elements smaller than 3 px (large models): each one is written straight
  // into the picture as a small square at its moved centre. A path per element
  // would take too long for hundreds of thousands of elements per frame.
  if (cell < 3) {
    const dpr = canvas.width / w, W = canvas.width, H = canvas.height, colours = lutPixels(lut);
    let store = pixelStore.get(canvas);
    if (!store || store.W !== W || store.H !== H) { const image = new ImageData(W, H); store = {W, H, image, px: new Uint32Array(image.data.buffer)}; pixelStore.set(canvas, store); }
    const px = store.px; px.fill(PAPER_PIXEL);
    const [ox, oy] = view.toScreen(0, 0), k = view.scale * dpr, bx = ox * dpr, by = oy * dpr, side = Math.max(1, Math.ceil(cell * dpr)), back = side / 2;
    for (let e = 0; e < mesh.count; e++) {
      const x0 = Math.round(bx + k * (centreX(mesh, e) + factor * u[3 * e]) - back), y0 = Math.round(by - k * (centreY(mesh, e) + factor * u[3 * e + 1]) - back);
      if (x0 < 0 || y0 < 0 || x0 + side > W || y0 + side > H) continue;
      const colour = colours[shade[e]];
      for (let dy = 0, row = y0 * W + x0; dy < side; dy++, row += W) for (let dx = 0; dx < side; dx++) px[row + dx] = colour;
    }
    ctx.putImageData(store.image, 0, 0);
    if (scene.ghost) {
      ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(21,21,21,.42)'; ctx.lineWidth = 1; ctx.beginPath();
      for (const run of boundaryRuns(mesh)) { const p = view.toScreen(run.a[0], run.a[1]), q = view.toScreen(run.b[0], run.b[1]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); }
      ctx.stroke(); ctx.setLineDash([]);
    }
  }
  const buckets = new Array(lut.length);
  if (cell >= 3) for (let e = 0; e < mesh.count; e++) (buckets[shade[e]] || (buckets[shade[e]] = [])).push(e);
  const tiny = cell < 6, corners = tiny ? null : new Float64Array(8 * mesh.count);
  let trace;
  if (tiny) {
    const [ox, oy] = view.toScreen(0, 0), k = view.scale, size = cell + .7, back = size / 2;
    trace = (e) => ctx.rect(ox + k * (centreX(mesh, e) + factor * u[3 * e]) - back, oy - k * (centreY(mesh, e) + factor * u[3 * e + 1]) - back, size, size);
  } else {
    for (let e = 0; e < mesh.count; e++) {
      const t = factor * u[3 * e + 2], c = Math.cos(t) * half, s = Math.sin(t) * half;
      const cx = centreX(mesh, e) + factor * u[3 * e], cy = centreY(mesh, e) + factor * u[3 * e + 1];
      const put = (k, x, y) => { const p = view.toScreen(x, y); corners[8 * e + 2 * k] = p[0]; corners[8 * e + 2 * k + 1] = p[1]; };
      put(0, cx - c + s, cy - s - c); put(1, cx + c + s, cy + s - c); put(2, cx + c - s, cy + s + c); put(3, cx - c - s, cy - s + c);
    }
    trace = (e) => { const o = 8 * e; ctx.moveTo(corners[o], corners[o + 1]); ctx.lineTo(corners[o + 2], corners[o + 3]); ctx.lineTo(corners[o + 4], corners[o + 5]); ctx.lineTo(corners[o + 6], corners[o + 7]); ctx.closePath(); };
  }
  for (let k = 0; k < buckets.length; k++) {
    if (!buckets[k]) continue;
    ctx.fillStyle = lut[k]; ctx.beginPath(); for (const e of buckets[k]) trace(e); ctx.fill();
  }
  if (!tiny && cell >= 3) {
    ctx.strokeStyle = cell >= 12 ? 'rgba(21,21,21,.5)' : 'rgba(21,21,21,.26)'; ctx.lineWidth = cell >= 12 ? .9 : .6;
    ctx.beginPath(); for (let e = 0; e < mesh.count; e++) trace(e); ctx.stroke();
  }

  // The cut of the profile chart, through the selected element.
  if (scene.selected >= 0 && scene.selected < mesh.count) {
    const e = scene.selected, a = mesh.ci[e], b = mesh.cj[e];
    ctx.strokeStyle = 'rgba(21,21,21,.55)'; ctx.lineWidth = 1; ctx.setLineDash([2, 3]); ctx.beginPath();
    let started = false;
    const along = scene.cut === 'y' ? mesh.ny : mesh.nx;
    for (let k = 0; k < along; k++) {
      const other = scene.cut === 'y' ? mesh.idOf[k * mesh.nx + a] : mesh.idOf[b * mesh.nx + k];
      if (other < 0) { started = false; continue; }
      const p = pose(other, 0, 0), [sx, sy] = view.toScreen(p[0], p[1]);
      if (started) ctx.lineTo(sx, sy); else { ctx.moveTo(sx, sy); started = true; }
    }
    ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = INK; ctx.lineWidth = 2.2; ctx.beginPath(); trace(e); ctx.stroke();
    ctx.strokeStyle = PAPER; ctx.lineWidth = .8; ctx.beginPath(); trace(e); ctx.stroke();
  }

  drawSupports(ctx, view, mesh, scene.model, scene.items, pose, null);
  drawLoads(ctx, view, mesh, scene.model, scene.items, pose, scene.loadFactor, null, false);

  if (scene.reactions && scene.reactionScale > 0) {       // what the supports give back, per held element
    const every = Math.max(1, Math.ceil(10 / cell)), at = scene.supportPoint;
    for (let e = 0; e < mesh.count; e++) {
      const rx = scene.reactions[3 * e] * scene.loadFactor, ry = scene.reactions[3 * e + 1] * scene.loadFactor, size = Math.hypot(rx, ry);
      if (!size || (mesh.ci[e] + mesh.cj[e]) % every) continue;
      const len = 30 * size / scene.reactionScale; if (len < 3) continue;
      // The arrow sits outside the held face: its head on the face when the
      // support pushes the body, its tail there when the support pulls.
      const k = Math.abs(rx) >= Math.abs(ry) ? 0 : 2, ox = at ? at[4 * e + k] : 0, oy = at ? at[4 * e + k + 1] : 0;
      const p = pose(e, ox, oy), [sx, sy] = view.toScreen(p[0], p[1]), ux = rx / size, uy = -ry / size;
      if (rx * ox + ry * oy > 0) arrow(ctx, sx + ux * 2, sy + uy * 2, sx + ux * (len + 2), sy + uy * (len + 2), REACTION, 1.5);
      else arrow(ctx, sx - ux * (len + 2), sy - uy * (len + 2), sx - ux * 2, sy - uy * 2, REACTION, 1.5);
    }
  }

  const hit = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect(), [wx, wy] = view.toWorld(clientX - rect.left, clientY - rect.top);
    let best = -1, bestD = Infinity;
    for (let e = 0; e < mesh.count; e++) {
      const d = Math.hypot(centreX(mesh, e) + factor * u[3 * e] - wx, centreY(mesh, e) + factor * u[3 * e + 1] - wy);
      if (d < bestD) { bestD = d; best = e; }
    }
    return bestD <= mesh.h ? best : -1;
  };
  return {view, hit};
}

// Both solutions drawn over each other: a faint fill and the moved outline of
// each. sets: [{u, color}] with u per element (ux, uy, rotation); the caller may
// have exaggerated the difference between them and says so beside the picture.
export function drawOverlay(canvas, scene) {
  const setup = setupCanvas(canvas); if (!setup) return null;
  const {ctx, w, h} = setup, {mesh, factor} = scene, half = mesh.h / 2;
  const view = projection(scene.bounds, w, h, 38), {nx, ny, idOf} = mesh;
  ctx.fillStyle = PAPER; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(21,21,21,.07)';
  for (let y = 11; y < h; y += 18) for (let x = 11; x < w; x += 18) ctx.fillRect(x, y, 1.3, 1.3);
  const poseOf = (u) => (e, rx, ry) => {
    const t = factor * u[3 * e + 2], c = Math.cos(t), s = Math.sin(t);
    return view.toScreen(centreX(mesh, e) + factor * u[3 * e] + c * rx - s * ry, centreY(mesh, e) + factor * u[3 * e + 1] + s * rx + c * ry);
  };
  const outline = (corner) => {
    ctx.beginPath();
    for (let e = 0; e < mesh.count; e++) {
      const a = mesh.ci[e], b = mesh.cj[e];
      const edge = (x0, y0, x1, y1) => { const p = corner(e, x0, y0), q = corner(e, x1, y1); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); };
      if (a === nx - 1 || idOf[b * nx + a + 1] < 0) edge(half, -half, half, half);
      if (a === 0 || idOf[b * nx + a - 1] < 0) edge(-half, -half, -half, half);
      if (b === ny - 1 || idOf[(b + 1) * nx + a] < 0) edge(-half, half, half, half);
      if (b === 0 || idOf[(b - 1) * nx + a] < 0) edge(-half, -half, half, -half);
    }
  };
  // The shape before loading.
  ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(21,21,21,.42)'; ctx.lineWidth = 1;
  outline((e, rx, ry) => view.toScreen(centreX(mesh, e) + rx, centreY(mesh, e) + ry)); ctx.stroke(); ctx.setLineDash([]);
  if (mesh.h * view.scale >= 3) for (const set of scene.sets) {
    const pose = poseOf(set.u);
    ctx.globalAlpha = .16; ctx.fillStyle = set.color; ctx.beginPath();
    for (let e = 0; e < mesh.count; e++) { const p0 = pose(e, -half, -half), p1 = pose(e, half, -half), p2 = pose(e, half, half), p3 = pose(e, -half, half); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.lineTo(p3[0], p3[1]); ctx.closePath(); }
    ctx.fill(); ctx.globalAlpha = 1;
  }
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const set of scene.sets) { ctx.strokeStyle = set.color; ctx.lineWidth = set.width || 2; ctx.setLineDash(set.dash || []); outline(poseOf(set.u)); ctx.stroke(); }
  ctx.setLineDash([]); ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
  const first = scene.sets[0].u;
  if (scene.selected >= 0 && scene.selected < mesh.count) {
    const pose = poseOf(first), e = scene.selected, q = [pose(e, -half, -half), pose(e, half, -half), pose(e, half, half), pose(e, -half, half)];
    ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.beginPath(); q.forEach((p, k) => k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.stroke();
  }
  const pose = (e, rx, ry) => { const t = factor * first[3 * e + 2], c = Math.cos(t), s = Math.sin(t); return [centreX(mesh, e) + factor * first[3 * e] + c * rx - s * ry, centreY(mesh, e) + factor * first[3 * e + 1] + s * rx + c * ry]; };
  drawSupports(ctx, view, mesh, scene.model, scene.items, pose, null);
  drawLoads(ctx, view, mesh, scene.model, scene.items, pose, scene.loadFactor, null, false);
  const hit = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect(), [wx, wy] = view.toWorld(clientX - rect.left, clientY - rect.top);
    let best = -1, bestD = Infinity;
    for (let e = 0; e < mesh.count; e++) { const d = Math.hypot(centreX(mesh, e) + factor * first[3 * e] - wx, centreY(mesh, e) + factor * first[3 * e + 1] - wy); if (d < bestD) { bestD = d; best = e; } }
    return bestD <= mesh.h ? best : -1;
  };
  return {view, hit};
}
