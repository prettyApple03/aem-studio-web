// AEM Studio modeler: geometry and solvers. No DOM here, so the same file runs
// in the page, in the worker and in Node (test-modeler.mjs).
//
// A model is a list of closed shapes (rectangles, circles, outlines of lines
// and arcs). Overlapping shapes join; a shape inside another is a hole (see
// shapeRoles). The result is cut into square elements of side h on a fixed lattice (element (i, j) covers
// [i*h, (i+1)*h] x [j*h, (j+1)*h]); an element exists when its centre is inside
// the shape. Springs join elements that both exist. Supports and loads are
// given on exposed faces (inside a box, facing one side) or at points, in
// metres, so they survive a change of h.
//
// Two AEM models are solved on the same elements, with the coefficients of
// routeb_aem.assemble in the original Python solver:
//   standard   k_n = E*A/L,           k_s = 2*G*A/L
//   diagonal   k_n = [E/(1+nu)]*A/L,  k_s = 2*G_s*A/L,  G_s = E(1-3nu)/[2(1-nu^2)],
//              k_d = [nu*E/(1-nu^2)]*t between diagonal neighbours, through the shared corner
// and a plane-stress Q4 finite-element solution on the same squares as reference.
//
// Units inside this file are SI (m, N, Pa). The model file uses m, GPa, MPa, kN, kN/m3.
import {solveMultigrid, solveNodes} from './iterative.js';

// Up to DIRECT_ELEMENTS the stiffness matrix is factorised (exact, fast for
// small models); above that the multigrid solver in iterative.js is used, whose
// memory and time grow in proportion to the model; the Q4 reference is solved
// the same two ways. MAX_ELEMENTS is what a browser tab can hold and draw.
export const MAX_ELEMENTS = 500000, DIRECT_ELEMENTS = 2500, FEM_ELEMENTS = MAX_ELEMENTS;
export const SHEAR_LIMIT_NU = 1 / 3;
export const SIDES = ['right', 'top', 'left', 'bottom'];
const SIDE_STEP = {right: [1, 0], top: [0, 1], left: [-1, 0], bottom: [0, -1]};

export class ModelError extends Error {
  constructor(code, message, detail = {}) { super(message); this.code = code; this.detail = detail; }
}

// ---------------------------------------------------------------- geometry

// An outline ('poly') is a closed chain of points. bulges[k] bends the segment
// from point k to the next one into an arc, as in a CAD polyline: the tangent of
// a quarter of the arc's angle, positive when the arc runs counter-clockwise.
// Returns the chain with the arcs replaced by short straight pieces.
const flatCache = new WeakMap();
export function outlinePoints(shape) {
  const points = shape.points, bulges = shape.bulges;
  if (!bulges || !bulges.some(Boolean)) return points;
  // The flattened chain is kept per outline, with a checksum of its numbers:
  // an outline that is being drawn changes its points and bulges in place, and
  // a kept chain that only compared the arrays themselves went on showing the
  // arc as it was when it first appeared.
  let mark = points.length;
  for (let k = 0; k < points.length; k++) mark += (points[k][0] * 1.31 + points[k][1] * 2.73 + (bulges[k] || 0) * 5.17 + .37) * (k + 1);
  const cached = flatCache.get(points);
  if (cached && cached.mark === mark && cached.open === !!shape.open) return cached.flat;
  const flat = [], last = shape.open ? points.length - 1 : points.length;
  for (let k = 0; k < points.length; k++) {
    const a = points[k]; flat.push(a);
    const bulge = k < last ? bulges[k] || 0 : 0; if (!bulge) continue;
    const b = points[(k + 1) % points.length], ux = b[0] - a[0], uy = b[1] - a[1];
    if (!ux && !uy) continue;
    const offset = (1 - bulge * bulge) / (4 * bulge), cx = a[0] + ux / 2 - uy * offset, cy = a[1] + uy / 2 + ux * offset;
    const sweep = 4 * Math.atan(bulge), start = Math.atan2(a[1] - cy, a[0] - cx), radius = Math.hypot(a[0] - cx, a[1] - cy);
    const steps = 2 * Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 20)));       // even, so the middle of the arc is a corner
    for (let q = 1; q < steps; q++) { const t = start + sweep * q / steps; flat.push([cx + radius * Math.cos(t), cy + radius * Math.sin(t)]); }
  }
  flatCache.set(points, {mark, open: !!shape.open, flat});
  return flat;
}
// The bulge of the arc from a to b that passes through p.
export function bulgeThrough(a, p, b) {
  const v1x = a[0] - p[0], v1y = a[1] - p[1], v2x = b[0] - p[0], v2y = b[1] - p[1];
  const side = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const angle = Math.atan2(Math.abs(v1x * v2y - v1y * v2x), v1x * v2x + v1y * v2y);      // angle a-p-b, 0..pi
  if (Math.abs(side) < 1e-12 || angle < 1e-9) return 0;
  const bulge = 1 / Math.tan(angle / 2);
  return side < 0 ? bulge : -bulge;
}

export function insideShape(shape, x, y) {
  if (shape.type === 'rect') return x >= shape.x && x <= shape.x + shape.w && y >= shape.y && y <= shape.y + shape.h;
  if (shape.type === 'circle') return Math.hypot(x - shape.cx, y - shape.cy) <= shape.r;
  if (shape.type === 'poly') {
    if (shape.open) return false;                 // an open line has no inside
    const p = outlinePoints(shape); let inside = false;
    for (let a = 0, b = p.length - 1; a < p.length; b = a++) {
      const [xa, ya] = p[a], [xb, yb] = p[b];
      if ((ya > y) !== (yb > y) && x < (xb - xa) * (y - ya) / (yb - ya) + xa) inside = !inside;
    }
    return inside;
  }
  return false;
}

export function shapeBounds(shape) {
  if (shape.type === 'rect') return [shape.x, shape.y, shape.x + shape.w, shape.y + shape.h];
  if (shape.type === 'circle') return [shape.cx - shape.r, shape.cy - shape.r, shape.cx + shape.r, shape.cy + shape.r];
  const points = outlinePoints(shape), xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// Is a shape material or a hole? op 'add' and 'sub' say so outright. With op
// 'auto' (the default) a shape that lies wholly inside another one is a hole,
// one inside a hole is material again, and so on; shapes that merely overlap
// join. An open line is neither: it is a wall that can close off an area
// together with other lines and shapes. Returns per shape {op: 'add' | 'sub' | 'line', depth}.
function boundaryPoints(shape) {
  if (shape.type === 'rect') return [[shape.x, shape.y], [shape.x + shape.w, shape.y], [shape.x + shape.w, shape.y + shape.h], [shape.x, shape.y + shape.h]];
  if (shape.type === 'circle') { const n = shape.fine ? 96 : 16; return Array.from({length: n}, (_, k) => [shape.cx + shape.r * Math.cos(2 * k * Math.PI / n), shape.cy + shape.r * Math.sin(2 * k * Math.PI / n)]); }
  return outlinePoints(shape);
}
export function shapeRoles(shapes) {
  const samples = shapes.map(shape => {
    const points = boundaryPoints(shape); let cx = 0, cy = 0;
    for (const p of points) { cx += p[0]; cy += p[1]; }
    cx /= points.length || 1; cy /= points.length || 1;
    return points.map(p => [p[0] + (cx - p[0]) * 1e-6, p[1] + (cy - p[1]) * 1e-6]);      // a hair inside, so touching edges count
  });
  const within = (a, b) => samples[a].length > 0 && samples[a].every(p => insideShape(shapes[b], p[0], p[1]));
  return shapes.map((shape, a) => {
    if (shape.type === 'poly' && shape.open) return {op: 'line', depth: 0};       // only a wall, see enclosedCells
    let depth = 0;
    for (let b = 0; b < shapes.length; b++) if (b !== a && within(a, b) && !within(b, a)) depth++;
    return {op: shape.op === 'add' || shape.op === 'sub' ? shape.op : depth % 2 ? 'sub' : 'add', depth};
  });
}

export function modelBounds(model, addOnly = true) {
  let box = null; const roles = addOnly ? shapeRoles(model.shapes) : null;
  model.shapes.forEach((shape, k) => {
    if (addOnly && roles[k].op === 'sub') return;
    const b = shapeBounds(shape);
    box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
  });
  return box;
}

// Areas that open lines close off, with each other or with the outlines of
// shapes, are material too (as a CAD hatch finds its boundary). All outlines and
// lines are walls; a cell that cannot be reached from outside the drawing
// without crossing a wall, and that is not inside a closed shape, is filled.
// Open ends are taken 0.3 h longer, so a line that stops a hair short still closes.
function fillEnclosed(shapes, alive, h, i0, j0, nx, ny) {
  const right = new Uint8Array(nx * ny), up = new Uint8Array(nx * ny);       // wall between a cell and the next one
  // A wall drawn on the element grid often runs exactly through cell centres.
  // The centres are taken a hair off (differently in x and y) so that each one
  // is on one definite side of every wall.
  const ex = 1.3e-7, ey = 2.9e-7;
  const wall = (x0, y0, x1, y1) => {
    if (y0 !== y1) for (let cj = Math.max(0, Math.ceil(Math.min(y0, y1) / h - j0 - .5 - ey)); cj < ny; cj++) {
      const y = (j0 + cj + .5 + ey) * h; if (y >= Math.max(y0, y1)) break;
      const ci = Math.floor((x0 + (y - y0) / (y1 - y0) * (x1 - x0)) / h - i0 - .5 - ex);
      if (ci >= 0 && ci < nx - 1) right[cj * nx + ci] = 1;
    }
    if (x0 !== x1) for (let ci = Math.max(0, Math.ceil(Math.min(x0, x1) / h - i0 - .5 - ex)); ci < nx; ci++) {
      const x = (i0 + ci + .5 + ex) * h; if (x >= Math.max(x0, x1)) break;
      const cj = Math.floor((y0 + (x - x0) / (x1 - x0) * (y1 - y0)) / h - j0 - .5 - ey);
      if (cj >= 0 && cj < ny - 1) up[cj * nx + ci] = 1;
    }
  };
  for (const shape of shapes) {
    const open = shape.type === 'poly' && shape.open;
    const points = (shape.type === 'poly' ? outlinePoints(shape) : boundaryPoints(shape.type === 'circle' ? {...shape, fine: true} : shape)).map(p => p.slice());
    if (open && points.length > 1) for (const [end, next] of [[0, 1], [points.length - 1, points.length - 2]]) {
      const dx = points[end][0] - points[next][0], dy = points[end][1] - points[next][1], d = Math.hypot(dx, dy) || 1;
      points[end] = [points[end][0] + dx / d * .3 * h, points[end][1] + dy / d * .3 * h];
    }
    for (let k = 0; k < (open ? points.length - 1 : points.length); k++) { const a = points[k], b = points[(k + 1) % points.length]; wall(a[0], a[1], b[0], b[1]); }
  }
  // Flood from the rim of the window, which lies outside everything.
  const seen = new Uint8Array(nx * ny), stack = [];
  const visit = (cell) => { if (!seen[cell]) { seen[cell] = 1; stack.push(cell); } };
  for (let ci = 0; ci < nx; ci++) { visit(ci); visit((ny - 1) * nx + ci); }
  for (let cj = 0; cj < ny; cj++) { visit(cj * nx); visit(cj * nx + nx - 1); }
  while (stack.length) {
    const cell = stack.pop(), ci = cell % nx, cj = (cell - ci) / nx;
    if (ci < nx - 1 && !right[cell]) visit(cell + 1);
    if (ci > 0 && !right[cell - 1]) visit(cell - 1);
    if (cj < ny - 1 && !up[cell]) visit(cell + nx);
    if (cj > 0 && !up[cell - nx]) visit(cell - nx);
  }
  const closed = shapes.filter(shape => !(shape.type === 'poly' && shape.open));
  let filled = 0;
  for (let cell = 0; cell < nx * ny; cell++) {
    if (seen[cell] || alive[cell]) continue;
    const ci = cell % nx, cj = (cell - ci) / nx, x = (i0 + ci + .5) * h, y = (j0 + cj + .5) * h;
    if (!closed.some(shape => insideShape(shape, x, y))) { alive[cell] = 1; filled++; }
  }
  return filled;
}

// Cuts the shape into square elements. Returns the mesh:
//   h, nx, ny, i0, j0      lattice window (cell (ci, cj) of the window is lattice cell (i0+ci, j0+cj))
//   idOf[cj*nx+ci]         element number or -1
//   ci[e], cj[e]           window cell of element e
//   count, dropped         number of elements, and of elements removed because they were not
//                          joined to the largest piece through a face
// Elements are numbered along the shorter side of the window to keep the band of
// the stiffness matrix narrow.
export function buildMesh(model) {
  const h = model.mesh.h;
  if (!(h > 0)) throw new ModelError('mesh', '요소 크기는 0보다 커야 합니다.');
  const box = modelBounds(model);
  if (!box) throw new ModelError('empty', '형상이 없습니다. 사각형이나 다각형을 그려 주세요.');
  // With open lines the window is one cell wider all round: the flood that looks
  // for closed-off areas starts on that rim.
  const tol = 1e-9, lines = model.shapes.some(shape => shape.type === 'poly' && shape.open), rim = lines ? 1 : 0;
  const i0 = Math.floor(box[0] / h + tol) - rim, j0 = Math.floor(box[1] / h + tol) - rim;
  const nx = Math.max(1, Math.ceil(box[2] / h - tol) - i0 + rim), ny = Math.max(1, Math.ceil(box[3] / h - tol) - j0 + rim);
  if (nx * ny > 8 * MAX_ELEMENTS) throw new ModelError('size', '요소가 너무 많습니다. 요소 크기를 키워 주세요.', {cells: nx * ny});
  // Outer shapes first, so a hole cuts what it lies in and an island fills its hole.
  const roles = shapeRoles(model.shapes), order = model.shapes.map((_, k) => k).sort((a, b) => roles[a].depth - roles[b].depth || a - b);
  const alive = new Uint8Array(nx * ny);
  for (let cj = 0; cj < ny; cj++) for (let ci = 0; ci < nx; ci++) {
    const x = (i0 + ci + .5) * h, y = (j0 + cj + .5) * h;
    let on = false;
    for (const k of order) if (insideShape(model.shapes[k], x, y)) on = roles[k].op === 'add';
    alive[cj * nx + ci] = on ? 1 : 0;
  }
  const enclosed = lines ? fillEnclosed(model.shapes, alive, h, i0, j0, nx, ny) : 0;
  // Keep the largest piece that is joined through faces.
  const label = new Int32Array(nx * ny), sizes = [0];
  const stack = [];
  for (let start = 0; start < alive.length; start++) {
    if (!alive[start] || label[start]) continue;
    const id = sizes.length; let size = 0;
    stack.push(start); label[start] = id;
    while (stack.length) {
      const cell = stack.pop(), ci = cell % nx, cj = (cell - ci) / nx; size++;
      if (ci > 0 && alive[cell - 1] && !label[cell - 1]) { label[cell - 1] = id; stack.push(cell - 1); }
      if (ci < nx - 1 && alive[cell + 1] && !label[cell + 1]) { label[cell + 1] = id; stack.push(cell + 1); }
      if (cj > 0 && alive[cell - nx] && !label[cell - nx]) { label[cell - nx] = id; stack.push(cell - nx); }
      if (cj < ny - 1 && alive[cell + nx] && !label[cell + nx]) { label[cell + nx] = id; stack.push(cell + nx); }
    }
    sizes.push(size);
  }
  let best = 0;
  for (let id = 1; id < sizes.length; id++) if (sizes[id] > (sizes[best] || 0)) best = id;
  const count = sizes[best] || 0;
  if (!count) throw new ModelError('empty', model.shapes.every(shape => shape.type === 'poly' && shape.open) ? '선이 아직 영역을 둘러막지 않았습니다. 선을 이어 막거나(C로 닫기) 사각형·원을 그려 주세요.' : '요소가 하나도 만들어지지 않았습니다. 형상보다 요소가 큽니다. 요소 크기를 줄여 주세요.', {open: true});
  let total = 0; for (let id = 1; id < sizes.length; id++) total += sizes[id];
  const idOf = new Int32Array(nx * ny).fill(-1), ci = new Int32Array(count), cj = new Int32Array(count);
  let e = 0;
  const take = (a, b) => { const cell = b * nx + a; if (label[cell] === best && best) { idOf[cell] = e; ci[e] = a; cj[e] = b; e++; } };
  if (nx <= ny) { for (let b = 0; b < ny; b++) for (let a = 0; a < nx; a++) take(a, b); }
  else { for (let a = 0; a < nx; a++) for (let b = 0; b < ny; b++) take(a, b); }
  return {h, nx, ny, i0, j0, idOf, ci, cj, count, dropped: total - count, pieces: sizes.length - 1, enclosed};
}

export function neighbour(mesh, e, di, dj) {
  const a = mesh.ci[e] + di, b = mesh.cj[e] + dj;
  return a < 0 || b < 0 || a >= mesh.nx || b >= mesh.ny ? -1 : mesh.idOf[b * mesh.nx + a];
}
export const centreX = (mesh, e) => (mesh.i0 + mesh.ci[e] + .5) * mesh.h;
export const centreY = (mesh, e) => (mesh.j0 + mesh.cj[e] + .5) * mesh.h;

export function elementAt(mesh, x, y) {
  const a = Math.floor(x / mesh.h) - mesh.i0, b = Math.floor(y / mesh.h) - mesh.j0;
  return a < 0 || b < 0 || a >= mesh.nx || b >= mesh.ny ? -1 : mesh.idOf[b * mesh.nx + a];
}

// Which way picked faces may look: 'all', one of SIDES, or two joined with '+'
// ('right+top' is a stepped edge that looks up and to the right).
export const sideKey = (sides) => SIDES.filter(s => sides.includes(s)).join('+');
const sideList = (side) => !side || side === 'all' ? null : side.split('+');

// Exposed faces (no element on the other side) whose midpoint is in the box.
export function facesInBox(mesh, box, side = 'all') {
  const h = mesh.h, tol = 1e-7 * h, allowed = sideList(side);
  const [x0, y0, x1, y1] = [Math.min(box[0], box[2]) - tol, Math.min(box[1], box[3]) - tol, Math.max(box[0], box[2]) + tol, Math.max(box[1], box[3]) + tol];
  const faces = [];
  for (let e = 0; e < mesh.count; e++) {
    const cx = centreX(mesh, e), cy = centreY(mesh, e);
    if (cx < x0 - h || cx > x1 + h || cy < y0 - h || cy > y1 + h) continue;
    for (const s of SIDES) {
      if (allowed && !allowed.includes(s)) continue;
      const [di, dj] = SIDE_STEP[s];
      if (neighbour(mesh, e, di, dj) >= 0) continue;
      const mx = cx + di * h / 2, my = cy + dj * h / 2;
      if (mx >= x0 && mx <= x1 && my >= y0 && my <= y1) faces.push({e, side: s});
    }
  }
  return faces;
}
// Exposed faces along a straight line from (x0, y0) to (x1, y1): a sloping edge
// is a staircase of faces, all within about one element of the line.
export function facesOnLine(mesh, line, side = 'all') {
  const h = mesh.h, reach = 1.25 * h, allowed = sideList(side), [x0, y0, x1, y1] = line;
  const dx = x1 - x0, dy = y1 - y0, length = Math.hypot(dx, dy) || 1, faces = [];
  for (let e = 0; e < mesh.count; e++) {
    const cx = centreX(mesh, e), cy = centreY(mesh, e);
    for (const s of SIDES) {
      if (allowed && !allowed.includes(s)) continue;
      const [di, dj] = SIDE_STEP[s];
      if (neighbour(mesh, e, di, dj) >= 0) continue;
      const mx = cx + di * h / 2 - x0, my = cy + dj * h / 2 - y0, along = (mx * dx + my * dy) / length;
      if (along >= -h / 4 && along <= length + h / 4 && Math.abs(mx * dy - my * dx) / length <= reach) faces.push({e, side: s});
    }
  }
  return faces;
}
// The faces a support or a distributed load holds: on its line, or in its box.
export const pickedFaces = (mesh, item) => item.line ? facesOnLine(mesh, item.line, item.side || 'all') : facesInBox(mesh, item.box, item.side || 'all');

// The way the exposed faces in the box look; used when a range is first
// dragged. A stepped (sloping or curved) edge has faces looking two ways: when
// a second side has at least 30 % of the faces of the first, both are taken
// ('right+top'), and with a third or with opposite sides the answer is 'all'.
export function dominantSide(mesh, box) {
  const tally = {right: 0, top: 0, left: 0, bottom: 0};
  for (const face of facesInBox(mesh, box)) tally[face.side]++;
  const ranked = SIDES.filter(s => tally[s]).sort((a, b) => tally[b] - tally[a]);
  if (!ranked.length) return null;
  const strong = ranked.filter(s => tally[s] >= .3 * tally[ranked[0]]);
  if (strong.length === 1) return strong[0];
  const opposite = Math.abs(SIDES.indexOf(strong[0]) - SIDES.indexOf(strong[1])) === 2;
  return strong.length === 2 && !opposite ? sideKey(strong) : 'all';
}

// Straight stretches of the outline: exposed faces in a row that look the same
// way. Each is {side, faces, a, b} with its two end points; a click on one
// picks all of it.
const runCache = new WeakMap();
export function boundaryRuns(mesh) {
  if (runCache.has(mesh)) return runCache.get(mesh);
  const runs = [], h = mesh.h;
  for (const side of SIDES) {
    const [di, dj] = SIDE_STEP[side], lines = new Map();
    for (let e = 0; e < mesh.count; e++) {
      if (neighbour(mesh, e, di, dj) >= 0) continue;
      const line = di ? mesh.ci[e] : mesh.cj[e], along = di ? mesh.cj[e] : mesh.ci[e];
      if (!lines.has(line)) lines.set(line, []);
      lines.get(line).push([along, e]);
    }
    for (const [line, list] of lines) {
      list.sort((p, q) => p[0] - q[0]);
      for (let k = 0, start = 0; k <= list.length; k++) {
        if (k < list.length && (k === start || list[k][0] === list[k - 1][0] + 1)) continue;
        const faces = list.slice(start, k).map(([, e]) => ({e, side}));
        const fixed = ((di ? mesh.i0 : mesh.j0) + line + (di + dj > 0 ? 1 : 0)) * h;
        const from = ((di ? mesh.j0 : mesh.i0) + list[start][0]) * h, to = ((di ? mesh.j0 : mesh.i0) + list[k - 1][0] + 1) * h;
        runs.push({side, faces, a: di ? [fixed, from] : [from, fixed], b: di ? [fixed, to] : [to, fixed]});
        start = k;
      }
    }
  }
  runCache.set(mesh, runs);
  return runs;
}
// The edge a stretch belongs to. A sloping edge is a staircase: stretches of
// one side joined by stretches of a second side, where the stretches of one of
// the two sides are a single face long. Returns {runs, side, line} with the
// whole staircase (line runs from its first to its last corner), or the
// stretch alone.
export function boundaryEdge(mesh, run) {
  const runs = boundaryRuns(mesh), key = (p) => Math.round(p[0] / mesh.h * 4) + ':' + Math.round(p[1] / mesh.h * 4);
  const ends = new Map();
  for (const r of runs) for (const p of [r.a, r.b]) { const k = key(p); if (!ends.has(k)) ends.set(k, []); ends.get(k).push(r); }
  const other = (r, p) => key(r.a) === key(p) ? r.b : r.a;
  const perpendicular = (s) => SIDES.filter(q => (SIDES.indexOf(q) - SIDES.indexOf(s)) % 2 !== 0);
  let best = {runs: [run], side: run.side, line: [...run.a, ...run.b]};
  for (const riser of perpendicular(run.side)) {
    const chain = [run]; let longMain = run.faces.length, longRiser = 0, start = run.a, finish = run.b;
    for (const forward of [true, false]) {
      let point = forward ? run.b : run.a, last = run;
      for (;;) {
        const step = (ends.get(key(point)) || []).find(r => r !== last && r.side === riser);
        if (!step) break;
        const corner = other(step, point), next = (ends.get(key(corner)) || []).find(r => r !== step && r.side === run.side);
        if (!next || chain.includes(next)) break;
        if (Math.min(Math.max(longMain, next.faces.length), Math.max(longRiser, step.faces.length)) !== 1) break;
        longMain = Math.max(longMain, next.faces.length); longRiser = Math.max(longRiser, step.faces.length);
        chain.push(step, next); last = next; point = other(next, corner);
      }
      if (forward) finish = point; else start = point;
    }
    if (chain.length > best.runs.length) best = {runs: chain, side: sideKey([run.side, riser]), line: [...start, ...finish]};
  }
  return best;
}

// Lattice nodes of the Q4 reference: corners of existing elements.
function buildNodes(mesh) {
  const {nx, ny} = mesh, wide = nx + 1;
  const nodeOf = new Int32Array(wide * (ny + 1)).fill(-1);
  const used = new Uint8Array(wide * (ny + 1));
  for (let e = 0; e < mesh.count; e++) {
    const a = mesh.ci[e], b = mesh.cj[e];
    used[b * wide + a] = used[b * wide + a + 1] = used[(b + 1) * wide + a] = used[(b + 1) * wide + a + 1] = 1;
  }
  let count = 0;
  if (nx <= ny) { for (let b = 0; b <= ny; b++) for (let a = 0; a <= nx; a++) if (used[b * wide + a]) nodeOf[b * wide + a] = count++; }
  else { for (let a = 0; a <= nx; a++) for (let b = 0; b <= ny; b++) if (used[b * wide + a]) nodeOf[b * wide + a] = count++; }
  // Corners of element e, counter-clockwise from the lower left.
  const corners = new Int32Array(4 * mesh.count);
  for (let e = 0; e < mesh.count; e++) {
    const a = mesh.ci[e], b = mesh.cj[e];
    corners[4 * e] = nodeOf[b * wide + a]; corners[4 * e + 1] = nodeOf[b * wide + a + 1];
    corners[4 * e + 2] = nodeOf[(b + 1) * wide + a + 1]; corners[4 * e + 3] = nodeOf[(b + 1) * wide + a];
  }
  return {count, corners};
}
// Corner numbers (0..3) of the two nodes on each side of an element.
const SIDE_CORNERS = {right: [1, 2], top: [3, 2], left: [0, 3], bottom: [0, 1]};

// Turns the supports and loads of the model into what the solvers need.
//   aem.fixed[3e+k]        1 when DOF k (ux, uy, rotation) of element e is held
//   aem.force[3e+k]        applied force [N] / moment [N m]
//   aem.applied            [e, fx, fy, rx, ry] per face load (position from the centre), for stresses
//   aem.supportPoint       where the x and the y reaction of an element act: [rx, ry] each
//   aem.momentFace[e]      1 when the held face is vertical, 2 when horizontal, 0 for a point support
//   fem.fixed, fem.force   the same per node (two DOFs)
//   items                  per support and load: its faces or its element, for drawing and messages
export function resolveConditions(model, mesh) {
  const h = mesh.h, t = model.material.t, n = mesh.count;
  const nodes = buildNodes(mesh);
  const aem = {
    fixed: new Uint8Array(3 * n), force: new Float64Array(3 * n), applied: [],
    supportPoint: new Float64Array(4 * n), momentFace: new Int8Array(n), hasPoint: new Uint8Array(2 * n)
  };
  const fem = {fixed: new Uint8Array(2 * nodes.count), force: new Float64Array(2 * nodes.count)};
  const items = {supports: [], loads: []};
  const totals = {fx: 0, fy: 0};

  for (const support of model.supports || []) {
    const fix = support.fix || [1, 1, 1];
    if (support.kind === 'point') {
      const e = elementAt(mesh, support.x, support.y);
      items.supports.push({e, faces: []});
      if (e < 0) continue;
      for (let k = 0; k < 3; k++) if (fix[k]) aem.fixed[3 * e + k] = 1;
      // Q4: the corner of that element nearest to the point.
      const right = support.x > centreX(mesh, e), up = support.y > centreY(mesh, e);
      const node = nodes.corners[4 * e + (up ? (right ? 2 : 3) : (right ? 1 : 0))];
      if (fix[0]) fem.fixed[2 * node] = 1;
      if (fix[1]) fem.fixed[2 * node + 1] = 1;
      continue;
    }
    const faces = pickedFaces(mesh, support);
    items.supports.push({e: -1, faces});
    for (const {e, side} of faces) {
      const [di, dj] = SIDE_STEP[side];
      for (let k = 0; k < 3; k++) if (fix[k]) aem.fixed[3 * e + k] = 1;
      for (let k = 0; k < 2; k++) if (fix[k] && !aem.hasPoint[2 * e + k]) {
        aem.hasPoint[2 * e + k] = 1; aem.supportPoint[4 * e + 2 * k] = di * h / 2; aem.supportPoint[4 * e + 2 * k + 1] = dj * h / 2;
      }
      if (fix[2] && !aem.momentFace[e]) aem.momentFace[e] = di ? 1 : 2;
      for (const c of SIDE_CORNERS[side]) {
        const node = nodes.corners[4 * e + c];
        if (fix[0]) fem.fixed[2 * node] = 1;
        if (fix[1]) fem.fixed[2 * node + 1] = 1;
      }
    }
  }

  for (const load of model.loads || []) {
    if (load.kind === 'point') {
      const e = elementAt(mesh, load.x, load.y);
      items.loads.push({e, faces: []});
      if (e < 0) continue;
      const fx = (load.fx || 0) * 1e3, fy = (load.fy || 0) * 1e3;
      aem.force[3 * e] += fx; aem.force[3 * e + 1] += fy;
      for (let c = 0; c < 4; c++) { const node = nodes.corners[4 * e + c]; fem.force[2 * node] += fx / 4; fem.force[2 * node + 1] += fy / 4; }
      totals.fx += fx; totals.fy += fy;
      continue;
    }
    const faces = pickedFaces(mesh, load);
    items.loads.push({e: -1, faces});
    const fx = (load.qx || 0) * 1e6 * t * h, fy = (load.qy || 0) * 1e6 * t * h;
    for (const {e, side} of faces) {
      const [di, dj] = SIDE_STEP[side], rx = di * h / 2, ry = dj * h / 2;
      aem.force[3 * e] += fx; aem.force[3 * e + 1] += fy; aem.force[3 * e + 2] += rx * fy - ry * fx;
      aem.applied.push([e, fx, fy, rx, ry]);
      for (const c of SIDE_CORNERS[side]) { const node = nodes.corners[4 * e + c]; fem.force[2 * node] += fx / 2; fem.force[2 * node + 1] += fy / 2; }
      totals.fx += fx; totals.fy += fy;
    }
  }

  if (model.gravity && model.gravity.on && model.gravity.gamma) {
    const weight = model.gravity.gamma * 1e3 * t * h * h;
    for (let e = 0; e < n; e++) {
      aem.force[3 * e + 1] -= weight;
      for (let c = 0; c < 4; c++) fem.force[2 * nodes.corners[4 * e + c] + 1] -= weight / 4;
    }
    totals.fy -= weight * n;
  }
  return {aem, fem, nodes, items, totals};
}

// Do the held DOFs stop the three rigid-body motions of the piece?
// Each held DOF is one row of a 3-column matrix (x, y, rotation about the origin).
export function rigidBodyCheck(mesh, fixed) {
  let hasX = false, hasY = false;
  const g = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const scale = mesh.h * Math.max(mesh.nx, mesh.ny) || 1;
  const x0 = (mesh.i0 + mesh.nx / 2) * mesh.h, y0 = (mesh.j0 + mesh.ny / 2) * mesh.h;
  const add = (r) => { for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) g[3 * a + b] += r[a] * r[b]; };
  for (let e = 0; e < mesh.count; e++) {
    const x = (centreX(mesh, e) - x0) / scale, y = (centreY(mesh, e) - y0) / scale;
    if (fixed[3 * e]) { hasX = true; add([1, 0, -y]); }
    if (fixed[3 * e + 1]) { hasY = true; add([0, 1, x]); }
    if (fixed[3 * e + 2]) add([0, 0, 1]);
  }
  const det = g[0] * (g[4] * g[8] - g[5] * g[7]) - g[1] * (g[3] * g[8] - g[5] * g[6]) + g[2] * (g[3] * g[7] - g[4] * g[6]);
  const size = Math.max(g[0], g[4], g[8]);
  if (!hasX && !hasY) return 'none';
  if (!hasX) return 'x';
  if (!hasY) return 'y';
  return det > 1e-9 * size * size * size ? null : 'rotation';
}

// ------------------------------------------------------- banded Cholesky

class Band {
  constructor(n, bw) { this.n = n; this.bw = bw; this.w = bw + 1; this.a = new Float64Array(n * (bw + 1)); }
  add(i, j, v) { if (j > i) { const s = i; i = j; j = s; } this.a[i * this.w + j - i + this.bw] += v; }
  // Holds DOF k at zero.
  fix(k) {
    const {a, w, bw, n} = this;
    for (let p = 0; p < bw; p++) a[k * w + p] = 0;
    for (let i = k + 1; i <= Math.min(n - 1, k + bw); i++) a[i * w + k - i + bw] = 0;
    a[k * w + bw] = 1;
  }
  // In-place factorisation A = L L^T. Returns the DOF where it broke down, or -1.
  factor(onProgress) {
    const {a, w, bw, n} = this;
    let scale = 0;
    for (let i = 0; i < n; i++) scale = Math.max(scale, a[i * w + bw]);
    const tiny = 1e-11 * scale, step = Math.max(1, n >> 4);
    for (let i = 0; i < n; i++) {
      const rowI = i * w, first = Math.max(0, i - bw);
      for (let j = first; j <= i; j++) {
        const rowJ = j * w, k0 = Math.max(first, j - bw);
        let sum = a[rowI + j - i + bw], pi = rowI + k0 - i + bw, pj = rowJ + k0 - j + bw;
        let k = k0;
        for (const stop = j - 3; k < stop; k += 4, pi += 4, pj += 4) sum -= a[pi] * a[pj] + a[pi + 1] * a[pj + 1] + a[pi + 2] * a[pj + 2] + a[pi + 3] * a[pj + 3];
        for (; k < j; k++) sum -= a[pi++] * a[pj++];
        if (j < i) a[rowI + j - i + bw] = sum / a[rowJ + bw];
        else { if (!(sum > tiny)) return i; a[rowI + bw] = Math.sqrt(sum); }
      }
      if (onProgress && i % step === 0) onProgress(i / n);
    }
    return -1;
  }
  solve(rhs) {
    const {a, w, bw, n} = this, x = Float64Array.from(rhs);
    for (let i = 0; i < n; i++) {
      const first = Math.max(0, i - bw); let sum = x[i], p = i * w + first - i + bw;
      for (let k = first; k < i; k++) sum -= a[p++] * x[k];
      x[i] = sum / a[i * w + bw];
    }
    for (let i = n - 1; i >= 0; i--) {
      const last = Math.min(n - 1, i + bw); let sum = x[i];
      for (let k = i + 1; k <= last; k++) sum -= a[k * w + i - k + bw] * x[k];
      x[i] = sum / a[i * w + bw];
    }
    return x;
  }
}

// ---------------------------------------------------------------- AEM

export function springModuli(kind, E, nu) {
  return kind === 'diagonal'
    ? {normal: E / (1 + nu), shear: E * (1 - 3 * nu) / (2 * (1 - nu * nu)), diagonal: E * nu / (1 - nu * nu)}
    : {normal: E, shear: E / (2 * (1 + nu)), diagonal: 0};
}

// The springs of the four kinds of connection, each as
// {ra, rb, dir, k}: attachment from the centre of element a and of element b,
// direction, stiffness [N/m]. Elongation = dir . (motion of b's point - motion of a's point).
function connectionSprings(kind, material, h, count) {
  const m = springModuli(kind, material.E, material.nu), t = material.t;
  const kn = m.normal * t / count, ks = 2 * m.shear * t / count, kd = m.diagonal * t, half = h / 2, r = Math.SQRT1_2;
  const east = [], north = [];
  for (let s = 0; s < count; s++) {
    const along = ((s + .5) / count - .5) * h;
    east.push({ra: [half, along], rb: [-half, along], dir: [1, 0], k: kn}, {ra: [half, along], rb: [-half, along], dir: [0, 1], k: ks});
    north.push({ra: [along, half], rb: [along, -half], dir: [0, 1], k: kn}, {ra: [along, half], rb: [along, -half], dir: [1, 0], k: ks});
  }
  return {
    east, north,                                                            // a -> (i+1, j), a -> (i, j+1)
    up: kd ? [{ra: [half, half], rb: [-half, -half], dir: [r, r], k: kd}] : [],     // (i, j) -> (i+1, j+1)
    down: kd ? [{ra: [-half, half], rb: [half, -half], dir: [-r, r], k: kd}] : []   // (i+1, j) -> (i, j+1)
  };
}
function springVector(s) {
  const [nx, ny] = s.dir;
  return [-nx, -ny, nx * s.ra[1] - ny * s.ra[0], nx, ny, -nx * s.rb[1] + ny * s.rb[0]];
}
function connectionMatrix(springs) {
  const m = new Float64Array(36);
  for (const s of springs) { const b = springVector(s); for (let p = 0; p < 6; p++) for (let q = 0; q < 6; q++) m[6 * p + q] += s.k * b[p] * b[q]; }
  return m;
}

// Pairs of joined elements, as {a, b, type, length}: type 0 east, 1 north,
// 2 north-east ('up'), 3 north-west ('down', from (i+1, j) to (i, j+1)).
// A diagonal pair is joined when both elements exist and at least one of the
// other two elements at that corner does (two elements that only touch at a
// corner are not joined).
const TYPES = ['east', 'north', 'up', 'down'];
export function connections(mesh, withDiagonals) {
  const {nx, ny, idOf, count} = mesh, room = (withDiagonals ? 4 : 2) * count;
  const a = new Int32Array(room), b = new Int32Array(room), type = new Uint8Array(room); let length = 0;
  const add = (from, to, t) => { a[length] = from; b[length] = to; type[length++] = t; };
  for (let e = 0; e < count; e++) {
    const east = neighbour(mesh, e, 1, 0), north = neighbour(mesh, e, 0, 1);
    if (east >= 0) add(e, east, 0);
    if (north >= 0) add(e, north, 1);
    if (!withDiagonals) continue;
    const ne = neighbour(mesh, e, 1, 1);
    if (ne >= 0 && (east >= 0 || north >= 0)) add(e, ne, 2);
  }
  if (withDiagonals) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const first = idOf[j * nx + i + 1], second = idOf[(j + 1) * nx + i];
    if (first >= 0 && second >= 0 && (idOf[j * nx + i] >= 0 || idOf[(j + 1) * nx + i + 1] >= 0)) add(first, second, 3);
  }
  return {a, b, type, length};
}

export function solveAem(mesh, material, conditions, kind, options = {}) {
  const n = mesh.count, ndof = 3 * n, count = options.springs || 5;
  const springs = connectionSprings(kind, material, mesh.h, count);
  const matrices = TYPES.map(type => connectionMatrix(springs[type]));
  const joined = connections(mesh, kind === 'diagonal' && springs.up.length > 0);
  const {fixed, force} = conditions.aem;
  let u, iterations = 0;
  if (n > (options.directLimit === undefined ? DIRECT_ELEMENTS : options.directLimit)) {
    const solved = solveMultigrid(mesh, joined, matrices, fixed, force, {onProgress: options.onProgress});
    if (!solved.converged) throw new ModelError('unstable', '반복 계산이 수렴하지 않았습니다. 지점이 모델을 충분히 잡고 있는지, 가늘게 이어진 부분이 없는지 확인해 주세요.', {iterations: solved.iterations});
    u = solved.u; iterations = solved.iterations;
  } else {
    let reach = 0;
    for (let k = 0; k < joined.length; k++) reach = Math.max(reach, Math.abs(joined.a[k] - joined.b[k]));
    const K = new Band(ndof, 3 * reach + 2);
    for (let k = 0; k < joined.length; k++) {
      const a = joined.a[k], b = joined.b[k], m = matrices[joined.type[k]];
      for (let p = 0; p < 6; p++) {
        const dp = p < 3 ? 3 * a + p : 3 * b + p - 3;
        for (let q = 0; q < 6; q++) { const dq = q < 3 ? 3 * a + q : 3 * b + q - 3; if (dq <= dp) K.a[dp * K.w + dq - dp + K.bw] += m[6 * p + q]; }
      }
    }
    const rhs = Float64Array.from(force);
    for (let k = 0; k < ndof; k++) if (fixed[k]) { K.fix(k); rhs[k] = 0; }
    const broke = K.factor(options.onProgress);
    if (broke >= 0) throw new ModelError('unstable', '모델이 고정되지 않아 풀 수 없습니다.', {element: (broke / 3) | 0, dof: broke % 3});
    u = K.solve(rhs);
  }
  return {u, iterations, ...postAem(mesh, material, conditions, springs, joined, u)};
}

// Spring forces -> reactions, element stresses, equilibrium residual, work of the loads.
function postAem(mesh, material, conditions, springs, joined, u) {
  const n = mesh.count, h = mesh.h, {fixed, force, applied, supportPoint, momentFace, hasPoint} = conditions.aem;
  const xx = new Float64Array(n), yy = new Float64Array(n), xy = new Float64Array(n), yx = new Float64Array(n);
  const net = new Float64Array(3 * n);
  const add = (e, fx, fy, rx, ry) => {
    xx[e] += fx * rx; yy[e] += fy * ry; xy[e] += fx * ry; yx[e] += fy * rx;
    net[3 * e] += fx; net[3 * e + 1] += fy; net[3 * e + 2] += rx * fy - ry * fx;
  };
  for (let k = 0; k < joined.length; k++) for (const s of springs[TYPES[joined.type[k]]]) {
    const a = joined.a[k], b = joined.b[k];
    const uax = u[3 * a] - u[3 * a + 2] * s.ra[1], uay = u[3 * a + 1] + u[3 * a + 2] * s.ra[0];
    const ubx = u[3 * b] - u[3 * b + 2] * s.rb[1], uby = u[3 * b + 1] + u[3 * b + 2] * s.rb[0];
    const f = s.k * (s.dir[0] * (ubx - uax) + s.dir[1] * (uby - uay));
    add(a, f * s.dir[0], f * s.dir[1], s.ra[0], s.ra[1]);
    add(b, -f * s.dir[0], -f * s.dir[1], s.rb[0], s.rb[1]);
  }
  for (const [e, fx, fy, rx, ry] of applied) { xx[e] += fx * rx; yy[e] += fy * ry; xy[e] += fx * ry; yx[e] += fy * rx; }
  const reaction = new Float64Array(3 * n);
  let residual = 0, scale = 0, work = 0;
  const sum = {rx: 0, ry: 0};
  for (let e = 0; e < n; e++) {
    for (let k = 0; k < 3; k++) {
      const out = net[3 * e + k] + force[3 * e + k];           // what a support must take
      scale = Math.max(scale, Math.abs(force[3 * e + k]) / (k === 2 ? h : 1));
      if (fixed[3 * e + k]) reaction[3 * e + k] = -out; else residual = Math.max(residual, Math.abs(out) / (k === 2 ? h : 1));
      work += .5 * force[3 * e + k] * u[3 * e + k];
    }
    const rx = reaction[3 * e], ry = reaction[3 * e + 1], rm = reaction[3 * e + 2];
    sum.rx += rx; sum.ry += ry;
    if (rx) { xx[e] += rx * supportPoint[4 * e]; xy[e] += rx * supportPoint[4 * e + 1]; }
    if (ry) { yx[e] += ry * supportPoint[4 * e + 2]; yy[e] += ry * supportPoint[4 * e + 3]; }
    // The reactions are forces at the element centre; placed on the held face
    // they already give a moment about the centre. What is left of the moment
    // reaction is carried by the normal tractions of the held face, which enter
    // the sum over f_x*r_y on a vertical face and the sum over f_y*r_x on a
    // horizontal one.
    const couple = rm - (ry * supportPoint[4 * e + 2] - rx * supportPoint[4 * e + 1]);
    if (fixed[3 * e + 2]) { if (momentFace[e] === 1) xy[e] -= couple; else if (momentFace[e] === 2) yx[e] += couple; else { xy[e] -= couple / 2; yx[e] += couple / 2; } }
  }
  const volume = h * h * material.t, stress = new Float64Array(3 * n);
  for (let e = 0; e < n; e++) { stress[3 * e] = xx[e] / volume; stress[3 * e + 1] = yy[e] / volume; stress[3 * e + 2] = (xy[e] + yx[e]) / (2 * volume); }
  // Mean strain of the whole body, from the motion of its outline:
  // (1/A) * sum over exposed faces of u (x) n * h.
  const strain = [0, 0, 0];
  for (let e = 0; e < n; e++) for (const side of SIDES) {
    const [di, dj] = SIDE_STEP[side]; if (neighbour(mesh, e, di, dj) >= 0) continue;
    const ux = u[3 * e] - u[3 * e + 2] * dj * h / 2, uy = u[3 * e + 1] + u[3 * e + 2] * di * h / 2;
    strain[0] += ux * di; strain[1] += uy * dj; strain[2] += ux * dj + uy * di;
  }
  return {stress, reaction, reactionSum: sum, residual: scale ? residual / scale : 0, work, meanStrain: strain.map(v => v / (n * h))};
}

// ---------------------------------------------------------------- Q4 reference

function q4Stiffness(material, h) {
  const {E, nu, t} = material, c = E / (1 - nu * nu);
  const D = [c, c * nu, 0, c * nu, c, 0, 0, 0, c * (1 - nu) / 2];
  const g = 1 / Math.sqrt(3), ke = new Float64Array(64);
  for (const xi of [-g, g]) for (const eta of [-g, g]) {
    // Shape function derivatives on a square of side h (corners counter-clockwise from the lower left).
    const dx = [-(1 - eta), 1 - eta, 1 + eta, -(1 + eta)].map(v => v / (2 * h));
    const dy = [-(1 - xi), -(1 + xi), 1 + xi, 1 - xi].map(v => v / (2 * h));
    const B = new Float64Array(24);
    for (let a = 0; a < 4; a++) { B[2 * a] = dx[a]; B[8 + 2 * a + 1] = dy[a]; B[16 + 2 * a] = dy[a]; B[16 + 2 * a + 1] = dx[a]; }
    const weight = t * h * h / 4;
    for (let p = 0; p < 8; p++) for (let q = 0; q < 8; q++) {
      let v = 0;
      for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) v += B[8 * r + p] * D[3 * r + s] * B[8 * s + q];
      ke[8 * p + q] += v * weight;
    }
  }
  return {ke, D};
}

export function solveFem(mesh, material, conditions, options = {}) {
  const {nodes, fem} = conditions, n = mesh.count, ndof = 2 * nodes.count, h = mesh.h;
  const {ke, D} = q4Stiffness(material, h);
  const dof = new Int32Array(8);
  const dofsOf = (e) => { for (let c = 0; c < 4; c++) { dof[2 * c] = 2 * nodes.corners[4 * e + c]; dof[2 * c + 1] = dof[2 * c] + 1; } };
  let u, iterations = 0;
  if (n <= (options.directLimit === undefined ? DIRECT_ELEMENTS : options.directLimit)) {
    let reach = 0;
    for (let e = 0; e < n; e++) {
      let lo = Infinity, hi = -Infinity;
      for (let c = 0; c < 4; c++) { const v = nodes.corners[4 * e + c]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
      reach = Math.max(reach, hi - lo);
    }
    const K = new Band(ndof, 2 * reach + 1);
    for (let e = 0; e < n; e++) {
      dofsOf(e);
      for (let p = 0; p < 8; p++) for (let q = 0; q < 8; q++) if (dof[q] <= dof[p]) K.a[dof[p] * K.w + dof[q] - dof[p] + K.bw] += ke[8 * p + q];
    }
    const rhs = Float64Array.from(fem.force);
    for (let k = 0; k < ndof; k++) if (fem.fixed[k]) { K.fix(k); rhs[k] = 0; }
    const broke = K.factor(options.onProgress);
    if (broke >= 0) throw new ModelError('unstable', '모델이 고정되지 않아 풀 수 없습니다.', {node: broke >> 1, dof: broke % 2});
    u = K.solve(rhs);
  } else {
    // The iteration needs a body that the held displacements keep in place;
    // the factorisation above finds that out by itself.
    if (nodesLoose(mesh, nodes, fem.fixed)) throw new ModelError('unstable', '모델이 고정되지 않아 풀 수 없습니다.');
    const solved = solveNodes(mesh, nodes.corners, nodes.count, ke, fem.fixed, fem.force, {onProgress: options.onProgress});
    if (!solved.converged) throw new ModelError('unstable', 'Q4 기준 해가 수렴하지 않았습니다.');
    u = solved.u; iterations = solved.iterations;
  }

  // Values at element centres, to set beside the AEM results: displacement,
  // rotation (half the curl) and stress.
  const centre = new Float64Array(3 * n), stress = new Float64Array(3 * n), internal = new Float64Array(ndof);
  for (let e = 0; e < n; e++) {
    dofsOf(e);
    const ux = [u[dof[0]], u[dof[2]], u[dof[4]], u[dof[6]]], uy = [u[dof[1]], u[dof[3]], u[dof[5]], u[dof[7]]];
    const dudx = (ux[1] - ux[0] + ux[2] - ux[3]) / (2 * h), dudy = (ux[3] - ux[0] + ux[2] - ux[1]) / (2 * h);
    const dvdx = (uy[1] - uy[0] + uy[2] - uy[3]) / (2 * h), dvdy = (uy[3] - uy[0] + uy[2] - uy[1]) / (2 * h);
    centre[3 * e] = (ux[0] + ux[1] + ux[2] + ux[3]) / 4; centre[3 * e + 1] = (uy[0] + uy[1] + uy[2] + uy[3]) / 4; centre[3 * e + 2] = (dvdx - dudy) / 2;
    stress[3 * e] = D[0] * dudx + D[1] * dvdy; stress[3 * e + 1] = D[3] * dudx + D[4] * dvdy; stress[3 * e + 2] = D[8] * (dudy + dvdx);
    for (let p = 0; p < 8; p++) { let v = 0; for (let q = 0; q < 8; q++) v += ke[8 * p + q] * u[dof[q]]; internal[dof[p]] += v; }
  }
  const strain = [0, 0, 0];
  for (let e = 0; e < n; e++) for (const side of SIDES) {
    const [di, dj] = SIDE_STEP[side]; if (neighbour(mesh, e, di, dj) >= 0) continue;
    const [a, b] = SIDE_CORNERS[side].map(c => nodes.corners[4 * e + c]), ux = (u[2 * a] + u[2 * b]) / 2, uy = (u[2 * a + 1] + u[2 * b + 1]) / 2;
    strain[0] += ux * di; strain[1] += uy * dj; strain[2] += ux * dj + uy * di;
  }
  const sum = {rx: 0, ry: 0}; let work = 0;
  for (let k = 0; k < ndof; k++) {
    work += .5 * fem.force[k] * u[k];
    if (fem.fixed[k]) { const r = internal[k] - fem.force[k]; if (k % 2) sum.ry += r; else sum.rx += r; }
  }
  return {u, iterations, centre, stress, reactionSum: sum, work, meanStrain: strain.map(v => v / (n * h))};
}

// True when the held node displacements leave the body a rigid motion.
function nodesLoose(mesh, nodes, fixed) {
  const g = [0, 0, 0, 0, 0, 0, 0, 0, 0], scale = Math.max(mesh.nx, mesh.ny) || 1;
  const add = (r) => { for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) g[3 * a + b] += r[a] * r[b]; };
  for (let e = 0; e < mesh.count; e++) for (let c = 0; c < 4; c++) {
    const node = nodes.corners[4 * e + c]; if (!fixed[2 * node] && !fixed[2 * node + 1]) continue;
    const x = (mesh.ci[e] + (c === 1 || c === 2 ? 1 : 0) - mesh.nx / 2) / scale, y = (mesh.cj[e] + (c >= 2 ? 1 : 0) - mesh.ny / 2) / scale;
    if (fixed[2 * node]) add([1, 0, -y]);
    if (fixed[2 * node + 1]) add([0, 1, x]);
  }
  const det = g[0] * (g[4] * g[8] - g[5] * g[7]) - g[1] * (g[3] * g[8] - g[5] * g[6]) + g[2] * (g[3] * g[7] - g[4] * g[6]);
  const size = Math.max(g[0], g[4], g[8]);
  return !(det > 1e-9 * size * size * size);
}

// ---------------------------------------------------------------- one run

// model: the model file (m, GPa, MPa, kN). Returns the mesh, the conditions and
// the three solutions. Throws ModelError with a Korean message.
export function analyse(model, options = {}) {
  const mesh = options.mesh || buildMesh(model);
  if (mesh.count > MAX_ELEMENTS) throw new ModelError('size', `요소가 ${mesh.count.toLocaleString('ko-KR')}개입니다. 이 브라우저에서 다룰 수 있는 ${MAX_ELEMENTS.toLocaleString('ko-KR')}개 이하가 되도록 요소 크기를 키워 주세요.`, {count: mesh.count});
  const nu = model.material.nu;
  if (!(model.material.E > 0) || !(model.material.t > 0)) throw new ModelError('material', '탄성계수와 두께는 0보다 커야 합니다.');
  if (!(nu >= 0) || nu >= SHEAR_LIMIT_NU) throw new ModelError('material', '포아송비는 0 이상 1/3 미만이어야 합니다. 1/3부터는 대각 스프링 모델의 전단 스프링이 0 이하가 됩니다.');
  const material = {E: model.material.E * 1e9, nu, t: model.material.t};
  const conditions = resolveConditions(model, mesh);
  const loose = rigidBodyCheck(mesh, conditions.aem.fixed);
  if (loose) {
    const text = {
      none: '지점이 없습니다. 지점 도구로 고정할 변을 끌어서 지정해 주세요.',
      x: '가로(x) 방향을 잡는 지점이 없어 모델이 옆으로 움직입니다.',
      y: '세로(y) 방향을 잡는 지점이 없어 모델이 위아래로 움직입니다.',
      rotation: '지점이 한 점에 모여 있어 모델이 돕니다. 떨어진 두 곳을 잡거나 회전을 고정해 주세요.'
    }[loose];
    throw new ModelError('unstable', text, {loose});
  }
  const loaded = conditions.aem.force.some(v => v !== 0);
  const springs = (model.mesh && model.mesh.springs) || 5;
  // options.only names the solutions wanted; the page asks three workers for one each.
  const only = options.only || ['standard', 'diagonal', 'fem'];
  let turn = 0;
  const progress = () => { const base = turn++ / only.length; return options.onProgress ? (f) => options.onProgress(base + f / only.length) : undefined; };
  const aem = (kind) => only.includes(kind) ? solveAem(mesh, material, conditions, kind, {springs, directLimit: options.directLimit, onProgress: progress()}) : null;
  const standard = aem('standard'), diagonal = aem('diagonal');
  // The Q4 nodes have no rotation to hold, so a model that only a held rotation
  // keeps in place has no Q4 reference.
  let fem = null;
  if (only.includes('fem') && mesh.count <= (options.femLimit === undefined ? FEM_ELEMENTS : options.femLimit)) {
    try { fem = solveFem(mesh, material, conditions, {directLimit: options.directLimit, onProgress: progress()}); }
    catch (error) { if (!(error instanceof ModelError)) throw error; }
  }
  return {mesh, conditions, material, loaded, standard, diagonal, fem, femSkipped: !fem && mesh.count > FEM_ELEMENTS};
}

// ---------------------------------------------------------------- summary

// A few numbers of one run, for the mesh convergence study: of each solution
// the largest displacement [m], the work of the loads [N·m], the mean strain
// of the body, and the displacement at a point (from the element that holds it).
// solutions: {standard, diagonal, fem} with u (AEM) or centre (Q4), work, meanStrain.
export function summarise(mesh, solutions, point) {
  const at = point ? elementAt(mesh, point[0], point[1]) : -1, out = {count: mesh.count, h: mesh.h};
  for (const key of ['standard', 'diagonal', 'fem']) {
    const s = solutions[key], u = s && (key === 'fem' ? s.centre : s.u);
    if (!u) { out[key] = null; continue; }
    let peak = 0;
    for (let e = 0; e < mesh.count; e++) { const size = Math.hypot(u[3 * e], u[3 * e + 1]); if (size > peak) peak = size; }
    // At the point itself: the element's displacement carried there by its rotation.
    const rx = at >= 0 ? point[0] - centreX(mesh, at) : 0, ry = at >= 0 ? point[1] - centreY(mesh, at) : 0;
    out[key] = {peak, work: s.work, meanStrain: Array.from(s.meanStrain), point: at >= 0 ? [u[3 * at] - u[3 * at + 2] * ry, u[3 * at + 1] + u[3 * at + 2] * rx] : null};
  }
  return out;
}
