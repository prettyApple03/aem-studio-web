// The 3D model on the first screen: the 10 x 10 benchmark mesh drawn as rigid
// blocks, loaded and unloaded in a loop, which the visitor can turn by
// dragging. It is a preview, not a second solver: the displacements and
// rotations are those of dist/simulation-data.json (the same data the
// simulation below plays), multiplied by the load step and by a magnification
// that is shown beside the model.
//
// Drawing is plain 2D canvas: every block is a box whose visible faces are
// projected with a perspective camera and painted back to front. No library.

const SCENES = [
  {caseType: 'wall', model: 'diagonal', nu: '0.2', name: '횡력 벽체', support: '밑면 고정'},
  {caseType: 'panel', model: 'diagonal', nu: '0.3', name: '구속 일축재하 패널', support: '왼쪽·상하단 롤러'},
  {caseType: 'free', model: 'diagonal', nu: '0.3', name: '자유 인장', support: '왼쪽 롤러, 아래 핀 1개'}
];
const MODEL_NAMES = {standard: '표준 AEM', diagonal: '대각 스프링 AEM'};
const TARGET_MOTION = .13;      // largest magnified displacement, as a fraction of the width
const BLOCK_FILL = .9;          // blocks are drawn a little small so that the joints show
const INK = '21,21,21', ACCENT = [255, 90, 31], BLOCK = [248, 248, 245];
const CYCLE = [2.4, 1.0, 1.4, .7];   // seconds: load, hold, unload, rest

const canvas = document.getElementById('hero-canvas');
const out = name => document.querySelector('[data-hero="' + name + '"]');

let data = null, sceneIndex = 0, scene = null;
let yaw = -.52, pitch = .3, restYaw = -.52, lastTouch = -1e9;
let visible = true, frame = 0, started = performance.now(), shownLoad = '';
let swaying = false, swayStart = 0;
// The picture moves by itself (load cycle and a slow sway) until the pause
// button stops it. The owner of the site wants it to move also where the
// system asks for reduced motion, so that setting is not followed here; the
// button is the way to stop it.
let paused = false, pausedAt = 0;

// ----- Scene data -----
function buildScene() {
  const choice = SCENES[sceneIndex];
  const n = data?.n ?? 10, width = data?.width_m ?? 3, height = data?.height_m ?? 3, thickness = data?.thickness_m ?? .2;
  const dofs = data?.fields?.[choice.caseType]?.[choice.model]?.[choice.nu] ?? null;
  let largest = 0;
  if (dofs) for (let k = 0; k < n * n; k++) largest = Math.max(largest, Math.hypot(dofs[3 * k], dofs[3 * k + 1]));
  const magnification = largest ? TARGET_MOTION * width / largest : 0;
  // Everything that is drawn, for the camera: the model, its supports, and the load arrows on the right.
  const roller = SUPPORT_DEPTH + SUPPORT.tick + .03, fixed = SUPPORT.bar + SUPPORT.tick + .03, wall = choice.caseType === 'wall';
  const bounds = {x0: -width / 2 - (wall ? .24 : roller), x1: width / 2 + .8,
    y0: -(wall ? fixed : roller), y1: height + (choice.caseType === 'panel' ? roller : .08)};
  scene = {...choice, n, width, height, thickness, dofs, largest, magnification, bounds};
  out('case').textContent = choice.name;
  out('support').textContent = choice.support;
  out('model').textContent = MODEL_NAMES[choice.model];
  out('mesh').textContent = n + ' × ' + n + ' 요소';
  out('nu').textContent = Number(choice.nu).toFixed(2);
  // Two significant figures: the magnification is chosen for the picture, not a result.
  out('scale').textContent = magnification ? '약 ' + Number(magnification.toPrecision(2)).toLocaleString('ko-KR') + '배' : '–';
  shownLoad = '';
}

// Load step 0..1 at time t [s]: load, hold, unload, rest.
function loadStep(t) {
  if (!scene.dofs) return 0;
  const [up, hold, down, rest] = CYCLE;
  const s = t % (up + hold + down + rest);
  const ease = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  if (s < up) return ease(s / up);
  if (s < up + hold) return 1;
  if (s < up + hold + down) return 1 - ease((s - up - hold) / down);
  return 0;
}

// ----- Projection -----
// The camera looks at the middle of everything drawn (model, supports, load
// arrows) and is scaled so that the front view fits the canvas. Turning the
// model only makes it narrower, apart from the perspective of its near edge,
// for which FIT_SLACK leaves room; so the picture never changes size as it sways.
const FIT_SLACK = 1.09, FIT_PAD = 12;
function camera(w, h) {
  const {bounds} = scene;
  const halfX = (bounds.x1 - bounds.x0) / 2, halfY = (bounds.y1 - bounds.y0) / 2;
  const middleX = (bounds.x0 + bounds.x1) / 2, middleY = (bounds.y0 + bounds.y1) / 2;
  const distance = Math.hypot(halfX, halfY) * 3.4;
  const focal = Math.min((w / 2 - FIT_PAD) / halfX, (h / 2 - FIT_PAD) / halfY) / FIT_SLACK * distance;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // World (x right, y up, z towards the viewer) -> view space.
  const toView = ([x, y, z]) => {
    x -= middleX; y -= middleY;
    const x1 = cy * x + sy * z, z1 = -sy * x + cy * z;
    return [x1, cp * y - sp * z1, sp * y + cp * z1];
  };
  const toScreen = ([x, y, z]) => {
    const k = focal / (distance - z);
    return [w / 2 + x * k, h / 2 - y * k];
  };
  const project = point => toScreen(toView(point));
  return {toView, toScreen, project, distance, focal};
}

// A box given by its centre, half sizes and rotation about z: the faces that
// look at the camera, each as four screen corners with a shade.
const FACES = [
  [[1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]], .8],
  [[-1, 0, 0], [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]], .8],
  [[0, 1, 0], [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]], 1],
  [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], .66],
  [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], .93],
  [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]], .7]
];
function boxFaces(view, centre, half, angle = 0) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const place = ([x, y, z]) => view.toView([centre[0] + c * x * half[0] - s * y * half[1], centre[1] + s * x * half[0] + c * y * half[1], centre[2] + z * half[2]]);
  const origin = view.toView(centre);
  const faces = [];
  for (const [normal, corners, shade] of FACES) {
    const middle = place(normal), outward = [middle[0] - origin[0], middle[1] - origin[1], middle[2] - origin[2]];
    // Visible when the face looks towards the camera at (0, 0, distance).
    if (outward[0] * -middle[0] + outward[1] * -middle[1] + outward[2] * (view.distance - middle[2]) <= 0) continue;
    faces.push({points: corners.map(corner => view.toScreen(place(corner))), shade});
  }
  return {faces, depth: origin[2]};
}

// A prism: a counter-clockwise outline in the xy-plane pulled from z0 to z1
// (the wedges of the supports). Shade follows the direction of each face.
const LIGHT = [-.25, .8, .55];
function prismFaces(view, outline, z0, z1) {
  const count = outline.length, faces = [];
  const add = (normal, corners) => {
    const middle = corners.reduce((sum, corner) => sum.map((v, k) => v + corner[k] / corners.length), [0, 0, 0]);
    const at = view.toView(middle), tip = view.toView(middle.map((v, k) => v + normal[k]));
    const outward = [tip[0] - at[0], tip[1] - at[1], tip[2] - at[2]];
    if (outward[0] * -at[0] + outward[1] * -at[1] + outward[2] * (view.distance - at[2]) <= 0) return;
    const lit = Math.max(0, normal[0] * LIGHT[0] + normal[1] * LIGHT[1] + normal[2] * LIGHT[2]);
    faces.push({points: corners.map(view.project), shade: .62 + .46 * lit});
  };
  add([0, 0, 1], outline.map(([x, y]) => [x, y, z1]));
  add([0, 0, -1], [...outline].reverse().map(([x, y]) => [x, y, z0]));
  for (let k = 0; k < count; k++) {
    const [px, py] = outline[k], [qx, qy] = outline[(k + 1) % count], length = Math.hypot(qx - px, qy - py);
    add([(qy - py) / length, -(qx - px) / length, 0], [[px, py, z0], [qx, qy, z0], [qx, qy, z1], [px, py, z1]]);
  }
  const centre = outline.reduce((sum, [x, y]) => [sum[0] + x / count, sum[1] + y / count], [0, 0]);
  return {faces, depth: view.toView([centre[0], centre[1], (z0 + z1) / 2])[2]};
}

function paintBox(ctx, box, colour, edge) {
  for (const {points, shade} of box.faces) {
    ctx.beginPath();
    points.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.closePath();
    ctx.fillStyle = 'rgb(' + colour.map(v => Math.round(v * shade)).join(',') + ')';
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.stroke();
  }
}

// prismFaces wants its outline counter-clockwise (x right, y up).
function counterClockwise(outline) {
  let area = 0;
  outline.forEach(([x, y], k) => { const [nx, ny] = outline[(k + 1) % outline.length]; area += x * ny - nx * y; });
  return area < 0 ? [...outline].reverse() : outline;
}

// ----- Supports -----
// Drawn with the symbols of a structural drawing, so that they read as
// supports and follow what the solver fixes (routeb_aem.assemble):
//   wall    every degree of freedom of the bottom row: a fixed base, i.e. a
//           ground line with hatching under the elements
//   panel   ux of the left column, uy of the bottom and top rows: rollers, one
//           wedge on two rollers per element, running on a hatched ground line
//   free    ux of the left column (rollers) and uy of the bottom-left element
//           (a pin: a wedge straight on the ground line)
// The elements slide along their rollers, so a wedge follows its element in
// the free direction while the ground line stays where it is.
const SUPPORT = {wedge: .19, base: .1, roller: .04, bar: .055, tick: .11, spacing: .15, overhang: .12};
const SUPPORT_DEPTH = SUPPORT.wedge + 2 * SUPPORT.roller + SUPPORT.bar;
const STEEL = [142, 144, 140], ROLLER = 'rgb(244,244,240)', GROUND = [34, 34, 34];

// One side of supports. `side` is the outward direction of that side
// ([-1,0] left, [0,-1] bottom, [0,1] top); `tips` are the points where the
// wedges touch their elements; `rollers` is false for a pin or a fixed base.
function supportSide(ctx, view, side, tips, {rollers = true, wedges = true, from, to, depth}) {
  const [ox, oy] = side, along = [oy, -ox];              // outward direction, and the direction from `from` to `to`
  const reach = (wedges ? SUPPORT.wedge : 0) + (rollers ? 2 * SUPPORT.roller : 0);
  const point = (tip, out, slide) => [tip[0] + ox * out + along[0] * slide, tip[1] + oy * out + along[1] * slide];
  const ink = 'rgba(' + INK + ',.9)';

  const ground = () => {
    // The ground line: a dark bar from `from` to `to` along the side, and hatching beyond it.
    const inner = point(from, reach, 0), end = point(to, reach, 0);
    const a = point(from, reach, -SUPPORT.overhang), b = point(to, reach, SUPPORT.overhang);
    const c = point(to, reach + SUPPORT.bar, SUPPORT.overhang), d = point(from, reach + SUPPORT.bar, -SUPPORT.overhang);
    paintBox(ctx, prismFaces(view, counterClockwise([a, b, c, d]), -depth, depth), GROUND, ink);
    const length = Math.hypot(end[0] - inner[0], end[1] - inner[1]) + 2 * SUPPORT.overhang;
    ctx.strokeStyle = ink; ctx.lineWidth = 1.3; ctx.beginPath();
    for (let s = SUPPORT.spacing / 2; s < length; s += SUPPORT.spacing) {
      const start = point(from, reach + SUPPORT.bar, s - SUPPORT.overhang), stop = point(from, reach + SUPPORT.bar + SUPPORT.tick, s - SUPPORT.overhang - SUPPORT.tick);
      const p = view.project([start[0], start[1], depth]), q = view.project([stop[0], stop[1], depth]);
      ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]);
    }
    ctx.stroke(); ctx.lineWidth = 1;
  };
  const rollerPair = () => {
    if (!rollers) return;
    ctx.lineCap = 'round';
    for (const tip of tips) for (const slide of [-SUPPORT.base / 2, SUPPORT.base / 2]) {
      const centre = point(tip, SUPPORT.wedge + SUPPORT.roller, slide);
      const back = view.toView([centre[0], centre[1], -depth * .78]), front = view.toView([centre[0], centre[1], depth * .78]);
      const p = view.toScreen(back), q = view.toScreen(front);
      const width = 2 * SUPPORT.roller * view.focal / (view.distance - (back[2] + front[2]) / 2);
      for (const [style, extra] of [[ink, 2], [ROLLER, 0]]) {
        ctx.strokeStyle = style; ctx.lineWidth = width + extra;
        ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
      }
    }
    ctx.lineCap = 'butt'; ctx.lineWidth = 1;
  };
  const wedgeRow = () => {
    if (!wedges) return;
    const prisms = tips.map(tip => {
      const left = point(tip, SUPPORT.wedge, -SUPPORT.base), right = point(tip, SUPPORT.wedge, SUPPORT.base);
      return prismFaces(view, counterClockwise([tip, left, right]), -depth * .8, depth * .8);
    }).sort((a, b) => a.depth - b.depth);
    for (const prism of prisms) paintBox(ctx, prism, STEEL, ink);
  };
  // Far to near. Seen from the model outwards the order is wedge, rollers,
  // ground; the caller says whether this side lies behind the model.
  return behind => (behind ? [ground, rollerPair, wedgeRow] : [wedgeRow, rollerPair, ground]).forEach(paint => paint());
}

// ----- Frame -----
function draw(now) {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.lineJoin = 'round'; ctx.lineWidth = 1;

  if (paused) now = pausedAt;                        // a still picture of the moment it was stopped
  const t = (now - started) / 1000;
  // Left alone, the model sways slowly about the angle it was left at.
  if (now - lastTouch > 2600) {
    if (!swaying) { swaying = true; swayStart = now; }
    yaw = restYaw + .14 * Math.sin((now - swayStart) / 1000 * .42);
  } else swaying = false;
  const step = loadStep(t), view = camera(w, h);
  const {n, width, height, thickness, dofs, magnification, largest, caseType, bounds} = scene;
  const dx = width / n, dy = height / n, gain = magnification * step;

  const loadText = Math.round(step * 100) + '%';
  if (loadText !== shownLoad) out('load').textContent = shownLoad = loadText;

  // Soft shadow on the floor under the model.
  const floorY = bounds.y0 - .04;
  const floor = view.project([0, floorY, 0]), reach = view.project([width / 2 + .3, floorY, 0]);
  const spread = Math.max(40, Math.hypot(reach[0] - floor[0], reach[1] - floor[1]) * 1.2);
  const shadow = ctx.createRadialGradient(floor[0], floor[1], 0, floor[0], floor[1], spread);
  shadow.addColorStop(0, 'rgba(' + INK + ',.13)'); shadow.addColorStop(1, 'rgba(' + INK + ',0)');
  ctx.save(); ctx.translate(floor[0], floor[1]); ctx.scale(1, .24); ctx.translate(-floor[0], -floor[1]);
  ctx.fillStyle = shadow; ctx.fillRect(floor[0] - spread, floor[1] - spread, 2 * spread, 2 * spread); ctx.restore();

  // The blocks. Their tint grows with their own displacement.
  const blocks = [], face = BLOCK_FILL / 2;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = 3 * (j * n + i);
    const ux = dofs ? dofs[k] * gain : 0, uy = dofs ? dofs[k + 1] * gain : 0, angle = dofs ? dofs[k + 2] * gain : 0;
    const centre = [(i + .5) * dx - width / 2 + ux, (j + .5) * dy + uy, 0];
    const box = boxFaces(view, centre, [dx * face, dy * face, thickness / 2], angle);
    const moved = largest ? Math.hypot(dofs[k], dofs[k + 1]) / largest * step : 0;
    blocks.push({box, centre, moved, i, j});
  }
  const at = (i, j) => blocks[j * n + i].centre, column = i => Array.from({length: n}, (_, j) => at(i, j)), row = j => Array.from({length: n}, (_, i) => at(i, j));

  // Supports of this case, each side behind or in front of the blocks.
  const depth = thickness / 2 + .05, x0 = -width / 2, x1 = width / 2;
  const sides = [];
  if (caseType === 'wall') {
    sides.push({behind: true, paint: supportSide(ctx, view, [0, -1], [], {rollers: false, wedges: false, from: [x1 + .1, .012], to: [x0 - .1, .012], depth: depth + .05})});
  } else {
    const leftX = x0 + dx * (.5 - face);
    const left = supportSide(ctx, view, [-1, 0], column(0).map(centre => [leftX, centre[1]]), {from: [leftX, 0], to: [leftX, height], depth});
    // The left side is behind the blocks when the camera stands to the right.
    sides.push({behind: view.toView([x0 - SUPPORT_DEPTH, height / 2, 0])[2] < view.toView([x0 + dx, height / 2, 0])[2], paint: left});
    const bottomY = dy * (.5 - face), topY = height - bottomY;
    if (caseType === 'panel') {
      sides.push({behind: true, paint: supportSide(ctx, view, [0, -1], row(0).map(centre => [centre[0], bottomY]), {from: [x1, bottomY], to: [x0, bottomY], depth})});
      sides.push({behind: false, paint: supportSide(ctx, view, [0, 1], row(n - 1).map(centre => [centre[0], topY]), {from: [x0, topY], to: [x1, topY], depth})});
    } else {
      const pin = [at(0, 0)[0], bottomY];
      sides.push({behind: true, paint: supportSide(ctx, view, [0, -1], [pin], {rollers: false, from: [pin[0] + .1, bottomY], to: [pin[0] - .1, bottomY], depth})});
    }
  }
  for (const side of sides) if (side.behind) side.paint(true);

  const edge = 'rgba(' + INK + ',.62)';
  for (const {box, moved} of [...blocks].sort((a, b) => a.box.depth - b.box.depth)) {
    const tint = Math.pow(moved, 1.25) * .92;
    paintBox(ctx, box, BLOCK.map((v, c) => v + (ACCENT[c] - v) * tint), edge);
  }
  for (const side of sides) if (!side.behind) side.paint(false);

  // Applied load: it acts on every block of the right edge. A faint band along
  // the whole edge with an arrow per block, both growing with the load step.
  if (step > .02) {
    const loaded = blocks.filter(block => block.i === n - 1).sort((a, b) => a.j - b.j);
    const reach = .16 + .5 * step, near = [], far = [];
    const through = (block, offset) => {
      const x = block.centre[0] + dx / 2 + .06, y = block.centre[1] + offset;
      near.push(view.project([x, y, 0])); far.push(view.project([x + reach, y, 0]));
    };
    through(loaded[0], -dy / 2);
    for (const block of loaded) through(block, 0);
    through(loaded[loaded.length - 1], dy / 2);
    ctx.beginPath();
    [...near, ...far.reverse()].forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.closePath(); ctx.fillStyle = 'rgba(' + ACCENT.join(',') + ',.16)'; ctx.fill();
    ctx.beginPath();
    far.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.strokeStyle = 'rgba(' + ACCENT.join(',') + ',.7)'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.strokeStyle = ctx.fillStyle = 'rgb(' + ACCENT.join(',') + ')';
    ctx.lineWidth = 2;
    for (const block of loaded) {
      const x = block.centre[0] + dx / 2 + .06, y = block.centre[1];
      const from = view.project([x, y, 0]), to = view.project([x + .16 + .5 * step, y, 0]);
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (length < 6) continue;
      const ax = (to[0] - from[0]) / length, ay = (to[1] - from[1]) / length, head = Math.min(9, length * .45);
      ctx.beginPath(); ctx.moveTo(from[0], from[1]); ctx.lineTo(to[0] - ax * head * .6, to[1] - ay * head * .6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(to[0], to[1]);
      ctx.lineTo(to[0] - ax * head - ay * head * .5, to[1] - ay * head + ax * head * .5);
      ctx.lineTo(to[0] - ax * head + ay * head * .5, to[1] - ay * head - ax * head * .5);
      ctx.closePath(); ctx.fill();
    }
    ctx.lineWidth = 1;
  }
}

function loop(now) {
  frame = 0;
  draw(now);
  if (visible && !document.hidden && !paused) frame = requestAnimationFrame(loop);
}
const wake = () => { if (!frame) frame = requestAnimationFrame(loop); };

// ----- Interaction -----
let drag = null;
canvas.addEventListener('pointerdown', event => {
  drag = {x: event.clientX, y: event.clientY, yaw, pitch};
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  if (!drag) return;
  yaw = restYaw = drag.yaw + (event.clientX - drag.x) * .008;
  pitch = Math.max(.04, Math.min(1.05, drag.pitch + (event.clientY - drag.y) * .006));
  lastTouch = performance.now();
  wake();
});
for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { drag = null; restYaw = yaw; lastTouch = performance.now(); });
canvas.addEventListener('keydown', event => {
  const turn = {ArrowLeft: [-.14, 0], ArrowRight: [.14, 0], ArrowUp: [0, -.1], ArrowDown: [0, .1]}[event.key];
  if (!turn) return;
  event.preventDefault();
  yaw = restYaw = yaw + turn[0];
  pitch = Math.max(.04, Math.min(1.05, pitch + turn[1]));
  lastTouch = performance.now();
  wake();
});
function show(offset) {
  sceneIndex = (sceneIndex + offset + SCENES.length) % SCENES.length;
  buildScene();
  started = performance.now();
  wake();
}
document.getElementById('hero-prev').addEventListener('click', () => show(-1));
document.getElementById('hero-next').addEventListener('click', () => show(1));

new IntersectionObserver(entries => { visible = entries.at(-1).isIntersecting; if (visible) wake(); }).observe(canvas);
new ResizeObserver(wake).observe(canvas);
document.addEventListener('visibilitychange', wake);

const pauseButton = document.getElementById('hero-pause');
pauseButton?.addEventListener('click', () => {
  paused = !paused;
  if (paused) pausedAt = performance.now();
  else { const waited = performance.now() - pausedAt; started += waited; swayStart += waited; }   // go on where it stopped
  pauseButton.setAttribute('aria-pressed', String(paused));
  pauseButton.setAttribute('aria-label', paused ? '미리보기 다시 움직이기' : '미리보기 멈추기');
  pauseButton.title = paused ? '다시 움직이기' : '멈추기';
  pauseButton.classList.toggle('is-paused', paused);
  wake();
});

buildScene();
wake();
fetch('simulation-data.json').then(response => response.ok ? response.json() : null).then(json => {
  if (!json?.fields) return;
  data = json;
  buildScene();
  started = performance.now();
  wake();
}).catch(() => {});
