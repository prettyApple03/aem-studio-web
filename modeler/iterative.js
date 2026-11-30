// Solver for large models: conjugate gradients with a multigrid
// preconditioner, for the AEM lattice and for the Q4 reference on the same lattice. Memory and time grow in proportion to the number of
// elements, where the banded factorisation in core.js grows much faster.
//
// The coarse levels come from the method itself: 2 x 2 elements are taken as
// one rigid block. A coarse block has the same three motions as an element
// (ux, uy, rotation), and the elements inside it follow that rigid motion
// (ux - Theta*ry, uy + Theta*rx, Theta). The coarse stiffness is the fine one
// seen through that motion (Galerkin), which again couples a block with its
// eight neighbours, so the same construction repeats until a few hundred
// blocks are left; those are solved directly.

// The Q4 reference uses the same levels. Its blocks are the lattice nodes: two
// displacements and an empty third motion that is always held. 2 x 2 nodes
// make a coarse block whose rigid motion (two displacements and a rotation)
// they follow, so from the second level on nothing differs from the AEM case.

// Directions to the four forward neighbours: east, north, north-east, north-west.
const DIR = [[1, 0], [0, 1], [1, 1], [-1, 1]];

// A level: n blocks of size s on a lattice of nx x ny cells.
//   ci, cj      cell of each block             cellOf[cj*nx+ci]  block or -1
//   fwd[4e+d]   forward neighbour or -1        rev[4e+d]         the block whose forward neighbour d is e
//   diag[9e..]  3x3 block K[e,e]               inv[9e..]         its inverse
//   off         K[e, fwd(e,d)]: 36 numbers per block; or (uniform level) 9 per direction;
//               or (level with `at`) a few shared blocks, at[4e+d] saying which
//   fixed       1 at a held motion (finest level only)
function makeLevel(n, nx, ny, s) {
  return {n, nx, ny, s, ci: new Int32Array(n), cj: new Int32Array(n), cellOf: new Int32Array(nx * ny).fill(-1),
    fwd: new Int32Array(4 * n).fill(-1), rev: new Int32Array(4 * n).fill(-1), diag: new Float64Array(9 * n), inv: new Float64Array(9 * n), off: null, uniform: false, at: null, fixed: null};
}
// Inverse of each 3x3 block K[e,e]. A motion with no stiffness at all (held, or
// empty) keeps a unit entry and stays at zero. A block can also be singular
// without a zero on its diagonal: a coarse block of the Q4 lattice that holds
// a single free node has three motions for two displacements. The motion that
// depends on the others (found by pivoting on the largest remaining entry) is
// then left out; it moves nothing below, so the result is unchanged.
function invertDiagonals(level) {
  const {n, diag, inv} = level, m = new Float64Array(9), keep = [0, 0, 0];
  for (let e = 0; e < n; e++) {
    const o = 9 * e;
    let top = Math.max(diag[o], diag[o + 4], diag[o + 8]); if (!(top > 0)) top = 1;
    for (let k = 0; k < 3; k++) if (!(diag[o + 4 * k] > 1e-14 * top)) {        // a held or empty motion: leave it at zero
      for (let q = 0; q < 3; q++) { diag[o + 3 * k + q] = 0; diag[o + 3 * q + k] = 0; }
      diag[o + 4 * k] = top;
    }
    for (let k = 0; k < 9; k++) m[k] = diag[o + k];
    keep[0] = keep[1] = keep[2] = 0;
    for (let step = 0; step < 3; step++) {
      let k = -1, best = 0;
      for (let q = 0; q < 3; q++) if (!keep[q]) { const share = m[4 * q] / diag[o + 4 * q]; if (share > best) { best = share; k = q; } }
      if (k < 0 || best < 1e-9) break;
      keep[k] = 1;
      for (let r = 0; r < 3; r++) if (!keep[r]) for (let q = 0; q < 3; q++) if (!keep[q]) m[3 * r + q] -= m[3 * r + k] * m[3 * k + q] / m[4 * k];
    }
    const a = diag[o], b = diag[o + 1], c = diag[o + 2], d = diag[o + 3], f = diag[o + 4], g = diag[o + 5], h = diag[o + 6], i = diag[o + 7], j = diag[o + 8];
    if (keep[0] && keep[1] && keep[2]) {
      const A = f * j - g * i, B = g * h - d * j, C = d * i - f * h, det = a * A + b * B + c * C, r = 1 / det;
      inv[o] = A * r; inv[o + 1] = (c * i - b * j) * r; inv[o + 2] = (b * g - c * f) * r;
      inv[o + 3] = B * r; inv[o + 4] = (a * j - c * h) * r; inv[o + 5] = (c * d - a * g) * r;
      inv[o + 6] = C * r; inv[o + 7] = (b * h - a * i) * r; inv[o + 8] = (a * f - b * d) * r;
      continue;
    }
    for (let k = 0; k < 9; k++) inv[o + k] = 0;
    const kept = [0, 1, 2].filter(k => keep[k]);
    if (kept.length === 1) inv[o + 4 * kept[0]] = 1 / diag[o + 4 * kept[0]];
    else if (kept.length === 2) {
      const [p, q] = kept, pp = diag[o + 4 * p], qq = diag[o + 4 * q], pq = diag[o + 3 * p + q], det = pp * qq - pq * pq;
      inv[o + 4 * p] = qq / det; inv[o + 4 * q] = pp / det; inv[o + 3 * p + q] = inv[o + 3 * q + p] = -pq / det;
    }
  }
}
// The block K[e, fwd(e, d)] as [array, offset].
const offAt = (level, e, d) => level.uniform ? 9 * d : level.at ? level.at[4 * e + d] : 36 * e + 9 * d;

// y = K x. On the uniform level x is zero at held motions and y is zeroed there.
function multiply(level, x, y) {
  const {n, fwd, diag, off, fixed} = level;
  for (let e = 0; e < n; e++) {
    const o = 9 * e, p = 3 * e, x0 = x[p], x1 = x[p + 1], x2 = x[p + 2];
    y[p] = diag[o] * x0 + diag[o + 1] * x1 + diag[o + 2] * x2;
    y[p + 1] = diag[o + 3] * x0 + diag[o + 4] * x1 + diag[o + 5] * x2;
    y[p + 2] = diag[o + 6] * x0 + diag[o + 7] * x1 + diag[o + 8] * x2;
  }
  for (let e = 0; e < n; e++) {
    const p = 3 * e, x0 = x[p], x1 = x[p + 1], x2 = x[p + 2];
    for (let d = 0; d < 4; d++) {
      const b = fwd[4 * e + d]; if (b < 0) continue;
      const a = offAt(level, e, d), q = 3 * b, z0 = x[q], z1 = x[q + 1], z2 = x[q + 2];
      y[p] += off[a] * z0 + off[a + 1] * z1 + off[a + 2] * z2;
      y[p + 1] += off[a + 3] * z0 + off[a + 4] * z1 + off[a + 5] * z2;
      y[p + 2] += off[a + 6] * z0 + off[a + 7] * z1 + off[a + 8] * z2;
      y[q] += off[a] * x0 + off[a + 3] * x1 + off[a + 6] * x2;                // the transposed block
      y[q + 1] += off[a + 1] * x0 + off[a + 4] * x1 + off[a + 7] * x2;
      y[q + 2] += off[a + 2] * x0 + off[a + 5] * x1 + off[a + 8] * x2;
    }
  }
  if (fixed) for (let k = 0; k < 3 * n; k++) if (fixed[k]) y[k] = 0;
}
// One block Gauss-Seidel sweep on K x = b, forwards or backwards.
function sweep(level, x, b, backwards) {
  const {n, fwd, rev, inv, off, fixed} = level;
  for (let step = 0; step < n; step++) {
    const e = backwards ? n - 1 - step : step, p = 3 * e;
    let r0 = b[p], r1 = b[p + 1], r2 = b[p + 2];
    for (let d = 0; d < 4; d++) {
      const f = fwd[4 * e + d];
      if (f >= 0) { const a = offAt(level, e, d), q = 3 * f, z0 = x[q], z1 = x[q + 1], z2 = x[q + 2];
        r0 -= off[a] * z0 + off[a + 1] * z1 + off[a + 2] * z2; r1 -= off[a + 3] * z0 + off[a + 4] * z1 + off[a + 5] * z2; r2 -= off[a + 6] * z0 + off[a + 7] * z1 + off[a + 8] * z2; }
      const g = rev[4 * e + d];
      if (g >= 0) { const a = offAt(level, g, d), q = 3 * g, z0 = x[q], z1 = x[q + 1], z2 = x[q + 2];
        r0 -= off[a] * z0 + off[a + 3] * z1 + off[a + 6] * z2; r1 -= off[a + 1] * z0 + off[a + 4] * z1 + off[a + 7] * z2; r2 -= off[a + 2] * z0 + off[a + 5] * z1 + off[a + 8] * z2; }
    }
    if (fixed) { if (fixed[p]) r0 = 0; if (fixed[p + 1]) r1 = 0; if (fixed[p + 2]) r2 = 0; }
    const o = 9 * e;
    x[p] = inv[o] * r0 + inv[o + 1] * r1 + inv[o + 2] * r2;
    x[p + 1] = inv[o + 3] * r0 + inv[o + 4] * r1 + inv[o + 5] * r2;
    x[p + 2] = inv[o + 6] * r0 + inv[o + 7] * r1 + inv[o + 8] * r2;
    if (fixed) { if (fixed[p]) x[p] = 0; if (fixed[p + 1]) x[p + 1] = 0; if (fixed[p + 2]) x[p + 2] = 0; }
  }
}

// The next coarser level: 2 x 2 blocks become one.
function coarsen(fine) {
  const nx = (fine.nx + 1) >> 1, ny = (fine.ny + 1) >> 1, cellOf = new Int32Array(nx * ny).fill(-1);
  const parent = new Int32Array(fine.n); let n = 0;
  for (let e = 0; e < fine.n; e++) { const cell = (fine.cj[e] >> 1) * nx + (fine.ci[e] >> 1); if (cellOf[cell] < 0) cellOf[cell] = n++; parent[e] = cellOf[cell]; }
  const coarse = makeLevel(n, nx, ny, 2 * fine.s); coarse.cellOf = cellOf; coarse.off = new Float64Array(36 * n);
  for (let e = 0; e < fine.n; e++) { const c = parent[e]; coarse.ci[c] = fine.ci[e] >> 1; coarse.cj[c] = fine.cj[e] >> 1; }
  for (let c = 0; c < n; c++) for (let d = 0; d < 4; d++) {
    const a = coarse.ci[c] + DIR[d][0], b = coarse.cj[c] + DIR[d][1];
    const other = a < 0 || b < 0 || a >= nx || b >= ny ? -1 : cellOf[b * nx + a];
    if (other >= 0) { coarse.fwd[4 * c + d] = other; coarse.rev[4 * other + d] = c; }
  }
  // Offset of each fine block from the centre of its coarse block.
  const rx = new Float64Array(fine.n), ry = new Float64Array(fine.n);
  for (let e = 0; e < fine.n; e++) { rx[e] = (fine.ci[e] - 2 * (fine.ci[e] >> 1) - .5) * fine.s; ry[e] = (fine.cj[e] - 2 * (fine.cj[e] >> 1) - .5) * fine.s; }
  fine.parent = parent; fine.rx = rx; fine.ry = ry;

  // Galerkin product: T = Pe^T A Pb with P = [[1, 0, -ry], [0, 1, rx], [0, 0, 1]].
  const A = new Float64Array(9), T = new Float64Array(9), fixed = fine.fixed;
  const product = (ex, ey, bx, by) => {
    // A P_b: third column += -by * first + bx * second
    for (let r = 0; r < 3; r++) T[3 * r] = A[3 * r], T[3 * r + 1] = A[3 * r + 1], T[3 * r + 2] = A[3 * r + 2] - by * A[3 * r] + bx * A[3 * r + 1];
    // P_e^T (...): third row += -ey * first + ex * second
    for (let q = 0; q < 3; q++) T[6 + q] += -ey * T[q] + ex * T[3 + q];
  };
  for (let e = 0; e < fine.n; e++) {
    const c = parent[e], o = 9 * e;
    for (let k = 0; k < 9; k++) A[k] = fine.diag[o + k];
    if (fixed) for (let k = 0; k < 3; k++) if (fixed[3 * e + k]) { for (let q = 0; q < 3; q++) { A[3 * k + q] = 0; A[3 * q + k] = 0; } }
    product(rx[e], ry[e], rx[e], ry[e]);
    for (let k = 0; k < 9; k++) coarse.diag[9 * c + k] += T[k];
    for (let d = 0; d < 4; d++) {
      const b = fine.fwd[4 * e + d]; if (b < 0) continue;
      const a = offAt(fine, e, d); for (let k = 0; k < 9; k++) A[k] = fine.off[a + k];
      if (fixed) for (let k = 0; k < 3; k++) { if (fixed[3 * e + k]) for (let q = 0; q < 3; q++) A[3 * k + q] = 0; if (fixed[3 * b + k]) for (let q = 0; q < 3; q++) A[3 * q + k] = 0; }
      product(rx[e], ry[e], rx[b], ry[b]);
      const cb = parent[b];
      if (cb === c) { for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) coarse.diag[9 * c + 3 * r + q] += T[3 * r + q] + T[3 * q + r]; continue; }
      const di = coarse.ci[cb] - coarse.ci[c], dj = coarse.cj[cb] - coarse.cj[c];
      let placed = false;
      for (let f = 0; f < 4 && !placed; f++) {
        if (DIR[f][0] === di && DIR[f][1] === dj) { for (let k = 0; k < 9; k++) coarse.off[36 * c + 9 * f + k] += T[k]; placed = true; }
        else if (DIR[f][0] === -di && DIR[f][1] === -dj) { for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) coarse.off[36 * cb + 9 * f + 3 * r + q] += T[3 * q + r]; placed = true; }
      }
    }
  }
  invertDiagonals(coarse);
  return coarse;
}

// Dense Cholesky for the coarsest level.
function denseFactor(level) {
  const m = 3 * level.n, K = new Float64Array(m * m), unit = new Float64Array(m), col = new Float64Array(m);
  for (let k = 0; k < m; k++) { unit.fill(0); unit[k] = 1; multiply(level, unit, col); for (let r = 0; r < m; r++) K[r * m + k] = col[r]; }
  let top = 0; for (let k = 0; k < m; k++) top = Math.max(top, K[k * m + k]);
  for (let i = 0; i < m; i++) for (let j = 0; j <= i; j++) {
    let sum = K[i * m + j]; for (let k = 0; k < j; k++) sum -= K[i * m + k] * K[j * m + k];
    if (i === j) K[i * m + i] = Math.sqrt(sum > 1e-13 * top ? sum : top); else K[i * m + j] = sum / K[j * m + j];
  }
  return (b, x) => {
    for (let i = 0; i < m; i++) { let sum = b[i]; for (let k = 0; k < i; k++) sum -= K[i * m + k] * x[k]; x[i] = sum / K[i * m + i]; }
    for (let i = m - 1; i >= 0; i--) { let sum = x[i]; for (let k = i + 1; k < m; k++) sum -= K[k * m + i] * x[k]; x[i] = sum / K[i * m + i]; }
  };
}

// Held motions: the block keeps only its own stiffness there, the rest is cut.
function holdDiagonals(level) {
  const {n, diag, fixed} = level;
  for (let e = 0; e < n; e++) for (let k = 0; k < 3; k++) if (fixed[3 * e + k]) {
    const o = 9 * e, keep = diag[o + 4 * k];
    for (let q = 0; q < 3; q++) { diag[o + 3 * k + q] = 0; diag[o + 3 * q + k] = 0; }
    diag[o + 4 * k] = keep > 0 ? keep : 1;
  }
  invertDiagonals(level);
}

// Preconditioned conjugate gradients on a finest level that is ready (blocks,
// neighbours, held motions). force has three numbers per block.
function solveLevels(fine, force, options) {
  const n = fine.n, fixed = fine.fixed, levels = [fine];
  while (levels[levels.length - 1].n > 220 && levels.length < 16) levels.push(coarsen(levels[levels.length - 1]));
  const last = levels[levels.length - 1], direct = denseFactor(last);
  for (const level of levels) { level.x = new Float64Array(3 * level.n); level.b = new Float64Array(3 * level.n); level.r = new Float64Array(3 * level.n); }

  // One V-cycle: an approximation x of K^-1 b on level l.
  const cycle = (l) => {
    const level = levels[l], {x, b, r} = level;
    if (l === levels.length - 1) { direct(b, x); return; }
    x.fill(0); sweep(level, x, b, false);
    multiply(level, x, r); for (let k = 0; k < r.length; k++) r[k] = b[k] - r[k];
    const coarse = levels[l + 1], cb = coarse.b, {parent, rx, ry} = level; cb.fill(0);
    for (let e = 0; e < level.n; e++) { const c = 3 * parent[e], p = 3 * e; cb[c] += r[p]; cb[c + 1] += r[p + 1]; cb[c + 2] += r[p + 2] - ry[e] * r[p] + rx[e] * r[p + 1]; }
    cycle(l + 1);
    const cx = coarse.x, held = level.fixed;
    for (let e = 0; e < level.n; e++) {
      const c = 3 * parent[e], p = 3 * e;
      x[p] += cx[c] - ry[e] * cx[c + 2]; x[p + 1] += cx[c + 1] + rx[e] * cx[c + 2]; x[p + 2] += cx[c + 2];
      if (held) { if (held[p]) x[p] = 0; if (held[p + 1]) x[p + 1] = 0; if (held[p + 2]) x[p + 2] = 0; }
    }
    sweep(level, x, b, true);
  };

  const m = 3 * n, u = new Float64Array(m), r = new Float64Array(m), z = new Float64Array(m), p = new Float64Array(m), q = new Float64Array(m);
  let norm = 0; for (let k = 0; k < m; k++) { r[k] = fixed[k] ? 0 : force[k]; norm += r[k] * r[k]; }
  norm = Math.sqrt(norm);
  const tolerance = (options.tolerance || 1e-9) * (norm || 1), limit = options.maxIterations || 400;
  const precondition = () => { fine.b.set(r); cycle(0); z.set(fine.x); };
  let iterations = 0, rz = 0, size = norm;
  if (norm > 0) {
    precondition(); p.set(z); for (let k = 0; k < m; k++) rz += r[k] * z[k];
    while (iterations < limit && size > tolerance) {
      multiply(fine, p, q);
      let pq = 0; for (let k = 0; k < m; k++) pq += p[k] * q[k];
      const alpha = rz / pq; size = 0;
      for (let k = 0; k < m; k++) { u[k] += alpha * p[k]; r[k] -= alpha * q[k]; size += r[k] * r[k]; }
      size = Math.sqrt(size); iterations++;
      if (options.onProgress) options.onProgress(Math.min(.98, Math.log(norm / Math.max(size, tolerance)) / Math.log(norm / tolerance)));
      if (size <= tolerance) break;
      precondition();
      let next = 0; for (let k = 0; k < m; k++) next += r[k] * z[k];
      const beta = next / rz; rz = next;
      for (let k = 0; k < m; k++) p[k] = z[k] + beta * p[k];
    }
  }
  return {u, iterations, residual: norm ? size / norm : 0, levels: levels.length, converged: size <= tolerance};
}

// Solves K u = f for the AEM lattice.
//   mesh        from core.js (nx, ny, ci, cj, count, h)
//   joined      {a, b, type, length}: connections, type 0 east, 1 north, 2 north-east, 3 north-west (from a)
//   matrices    the four 6x6 connection matrices
//   fixed       1 where a motion is held          force   right-hand side
// Returns {u, iterations, residual}.
export function solveMultigrid(mesh, joined, matrices, fixed, force, options = {}) {
  const n = mesh.count, fine = makeLevel(n, mesh.nx, mesh.ny, mesh.h);
  fine.ci.set(mesh.ci); fine.cj.set(mesh.cj); fine.cellOf = mesh.idOf; fine.uniform = true; fine.fixed = fixed;
  fine.off = new Float64Array(36);
  for (let t = 0; t < 4; t++) for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) fine.off[9 * t + 3 * r + q] = matrices[t][6 * r + 3 + q];
  for (let k = 0; k < joined.length; k++) {
    const a = joined.a[k], b = joined.b[k], t = joined.type[k], m = matrices[t];
    fine.fwd[4 * a + t] = b; fine.rev[4 * b + t] = a;
    for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) { fine.diag[9 * a + 3 * r + q] += m[6 * r + q]; fine.diag[9 * b + 3 * r + q] += m[6 * (r + 3) + q + 3]; }
  }
  holdDiagonals(fine);
  return solveLevels(fine, force, options);
}

// Solves the Q4 reference K u = f on the nodes of the same lattice.
//   mesh        from core.js
//   corners     the four nodes of each element, counter-clockwise from the lower left
//   count       number of nodes                 ke      the 8x8 element matrix (all elements alike)
//   fixed, force   two numbers per node
// Returns {u (two per node), iterations, residual, converged}.
export function solveNodes(mesh, corners, count, ke, fixed, force, options = {}) {
  const fine = makeLevel(count, mesh.nx + 1, mesh.ny + 1, mesh.h), {ci, cj, cellOf, fwd, rev, diag} = fine, wide = mesh.nx + 1;
  // Where the corners of an element sit from its lower left node.
  const STEP = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let e = 0; e < mesh.count; e++) for (let c = 0; c < 4; c++) {
    const node = corners[4 * e + c]; ci[node] = mesh.ci[e] + STEP[c][0]; cj[node] = mesh.cj[e] + STEP[c][1];
    cellOf[cj[node] * wide + ci[node]] = node;
  }
  // The coupling of two neighbouring nodes is the sum over the elements that
  // hold both. East and north neighbours share one or two elements, the
  // diagonal ones a single element: eight different blocks in all.
  //   east:  1 the element above the edge, 2 the one below, 3 both
  //   north: 1 the element right of the edge, 2 the one left, 3 both
  const table = new Float64Array(9 * 9), block = (slot, p, q) => { for (let r = 0; r < 2; r++) for (let k = 0; k < 2; k++) table[9 * slot + 3 * r + k] += ke[8 * (2 * p + r) + 2 * q + k]; };
  block(1, 0, 1); block(2, 3, 2); block(3, 0, 1); block(3, 3, 2);             // east: corners 0-1 of the upper element, 3-2 of the lower
  block(4, 0, 3); block(5, 1, 2); block(6, 0, 3); block(6, 1, 2);             // north: corners 0-3 of the right element, 1-2 of the left
  block(7, 0, 2);                                                            // north-east: corners 0-2
  block(8, 1, 3);                                                            // north-west: corners 1-3
  const at = fine.at = new Int32Array(4 * count); fine.off = table;
  const code = new Uint8Array(4 * count);
  for (let e = 0; e < mesh.count; e++) {
    const n0 = corners[4 * e], n1 = corners[4 * e + 1], n2 = corners[4 * e + 2], n3 = corners[4 * e + 3];
    code[4 * n0] |= 1; code[4 * n3] |= 2;                 // east pairs 0-1 (this element lies above) and 3-2 (below)
    code[4 * n0 + 1] |= 1; code[4 * n1 + 1] |= 2;         // north pairs 0-3 (to the right) and 1-2 (to the left)
    code[4 * n0 + 2] = 1; code[4 * n1 + 3] = 1;           // the two diagonals
    fwd[4 * n0] = n1; fwd[4 * n3] = n2; fwd[4 * n0 + 1] = n3; fwd[4 * n1 + 1] = n2; fwd[4 * n0 + 2] = n2; fwd[4 * n1 + 3] = n3;
    for (let c = 0; c < 4; c++) { const o = 9 * corners[4 * e + c]; for (let r = 0; r < 2; r++) for (let k = 0; k < 2; k++) diag[o + 3 * r + k] += ke[8 * (2 * c + r) + 2 * c + k]; }
  }
  for (let node = 0; node < count; node++) for (let d = 0; d < 4; d++) {
    const other = fwd[4 * node + d]; if (other < 0) continue;
    rev[4 * other + d] = node;
    at[4 * node + d] = 9 * (d === 0 ? code[4 * node] : d === 1 ? 3 + code[4 * node + 1] : 5 + d);
  }
  const held = fine.fixed = new Uint8Array(3 * count), load = new Float64Array(3 * count);
  for (let node = 0; node < count; node++) {
    held[3 * node] = fixed[2 * node]; held[3 * node + 1] = fixed[2 * node + 1]; held[3 * node + 2] = 1;
    load[3 * node] = force[2 * node]; load[3 * node + 1] = force[2 * node + 1];
  }
  holdDiagonals(fine);
  const solved = solveLevels(fine, load, options), u = new Float64Array(2 * count);
  for (let node = 0; node < count; node++) { u[2 * node] = solved.u[3 * node]; u[2 * node + 1] = solved.u[3 * node + 1]; }
  return {...solved, u};
}
