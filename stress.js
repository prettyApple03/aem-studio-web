// Average stress of each rigid element, from the forces that act on it.
//
// The original solver reports displacements and support reactions, not element
// stresses, so this is post-processing done by the site. For a body in
// equilibrium the volume average of the stress follows from the forces f
// acting on its surface at the positions r (measured from the centre):
//
//     sigma_ij = (1 / V) * sum( f_i * r_j ),     V = dx * dy * thickness
//
// The forces on an element are
//   - the normal and shear springs on its faces, at their attachment points,
//   - the diagonal springs (diagonal model), at the shared corners,
//   - the applied load: the solver puts q*t*dy on the centre of each element
//     of the right column; it is the traction on the right face, so it is
//     taken at the middle of that face,
//   - the support reactions: whatever balances the element, taken at the
//     middle of the supported face (left face for the fixed ux of the panel and
//     of free tension, top and bottom face for the fixed uy of the panel,
//     bottom face for the fixed base of the wall).
// The shear stress is the x-force times the y-position, tau_xy = sum(f_x*r_y)/V,
// which the moment reaction of a fixed wall element does not enter.
//
// Consequences that test-parser.mjs checks against the solver's own numbers:
//   panel, free   the mean of sigma_x over any column is the applied traction
//   panel         the mean of sigma_y over any row is topY / (width * thickness),
//                 the sigma_y of the solver's result table
//   wall          the mean of tau_xy over row j is the shear force of the load
//                 applied above it, over the section
import {springStiffness} from './spring-model.js';

// What the springs do to each element at full load: the force sums (sumX, sumY)
// and the moments of force times position that make up the stress.
function springSums(field) {
  const {n, width, height, springsPerFace: count, dofs} = field;
  const dx = width / n, dy = height / n, hx = dx / 2, hy = dy / 2;
  const stiffness = springStiffness(field);
  const size = n * n;
  const xx = new Float64Array(size), yy = new Float64Array(size), xy = new Float64Array(size);
  const sumX = new Float64Array(size), sumY = new Float64Array(size);
  const motion = (cell, rx, ry) => [dofs[3*cell] - dofs[3*cell+2] * ry, dofs[3*cell+1] + dofs[3*cell+2] * rx];
  const add = (cell, fx, fy, rx, ry) => {
    xx[cell] += fx * rx; yy[cell] += fy * ry; xy[cell] += fx * ry;
    sumX[cell] += fx; sumY[cell] += fy;
  };
  // A spring between point ra of cell a and point rb of cell b: the force on a
  // is (fx, fy), the force on b its opposite.
  const pair = (a, ra, b, rb, fx, fy) => { add(a, fx, fy, ra[0], ra[1]); add(b, -fx, -fy, rb[0], rb[1]); };

  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i;
    for (let s = 0; s < count; s++) {
      const along = (s + .5) / count - .5;
      if (i < n - 1) {                                   // vertical face: normal x, shear y
        const b = a + 1, ra = [hx, along * dy], rb = [-hx, along * dy];
        const ua = motion(a, ...ra), ub = motion(b, ...rb);
        pair(a, ra, b, rb, stiffness.vertical.normal * (ub[0] - ua[0]), stiffness.vertical.shear * (ub[1] - ua[1]));
      }
      if (j < n - 1) {                                   // horizontal face: normal y, shear x
        const b = a + n, ra = [along * dx, hy], rb = [along * dx, -hy];
        const ua = motion(a, ...ra), ub = motion(b, ...rb);
        pair(a, ra, b, rb, stiffness.horizontal.shear * (ub[0] - ua[0]), stiffness.horizontal.normal * (ub[1] - ua[1]));
      }
    }
    if (stiffness.diagonal && i < n - 1 && j < n - 1) {  // two diagonal springs through the corner
      const length = Math.hypot(dx, dy);
      for (const [first, second, sign] of [[a, a + n + 1, 1], [a + 1, a + n, -1]]) {
        const ra = [sign * hx, hy], rb = [-sign * hx, -hy];
        const ua = motion(first, ...ra), ub = motion(second, ...rb);
        const force = stiffness.diagonal * ((ub[0] - ua[0]) * sign * dx + (ub[1] - ua[1]) * dy) / length;
        pair(first, ra, second, rb, force * sign * dx / length, force * dy / length);
      }
    }
  }

  return {xx, yy, xy, sumX, sumY};
}

// field: {n, width, height, thickness, elasticModulus, nu, model, caseType,
// springsPerFace, dofs, tractionPa}. Returns a Float64Array of
// [sigma_x, sigma_y, tau_xy] per element in Pa at full load.
export function elementStresses(field) {
  const {n, width, height, thickness, caseType} = field;
  const dx = width / n, dy = height / n, hx = dx / 2, hy = dy / 2, size = n * n;
  const {xx, yy, xy, sumX, sumY} = springSums(field);
  // Applied load and support reactions. The springs leave a force (sumX, sumY)
  // on an element; load and reaction together are its opposite.
  const load = field.tractionPa * thickness * dy;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const cell = j * n + i;
    let rx = -sumX[cell], ry = -sumY[cell];
    if (i === n - 1) { xx[cell] += load * hx; rx -= load; }
    if (caseType === 'wall') {
      if (j === 0) { yy[cell] += ry * -hy; xy[cell] += rx * -hy; }
    } else {
      if (i === 0) xx[cell] += rx * -hx;
      if (caseType === 'panel' && j === 0) yy[cell] += ry * -hy;
      if (caseType === 'panel' && j === n - 1) yy[cell] += ry * hy;
    }
  }

  const volume = dx * dy * thickness, values = new Float64Array(3 * size);
  for (let cell = 0; cell < size; cell++) {
    values[3*cell] = xx[cell] / volume; values[3*cell+1] = yy[cell] / volume; values[3*cell+2] = xy[cell] / volume;
  }
  return values;
}

// Support reaction on each element at full load, [rx, ry] per element in N:
// the force the support puts on the element (+x right, +y up), zero in a
// direction in which nothing holds the element. Held are: the base row of the
// wall (x and y); the left column in x for the panel and free tension; the
// bottom and top rows of the panel in y; the bottom-left element of free
// tension in y.
export function supportReactions(field) {
  const {n, height, thickness, caseType} = field;
  const {sumX, sumY} = springSums(field);
  const load = field.tractionPa * thickness * height / n, values = new Float64Array(2 * n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const cell = j * n + i;
    const heldX = caseType === 'wall' ? j === 0 : i === 0;
    const heldY = caseType === 'wall' ? j === 0 : caseType === 'panel' ? j === 0 || j === n - 1 : cell === 0;
    if (heldX) values[2*cell] = -sumX[cell] - (i === n - 1 ? load : 0);
    if (heldY) values[2*cell+1] = -sumY[cell];
  }
  return values;
}

export const STRESS_COMPONENTS = {sxx: 0, syy: 1, txy: 2};
