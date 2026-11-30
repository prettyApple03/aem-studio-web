// AEM Studio modeler: the page. Holds the model, the drawing tools and the
// lists, sends the model to the worker after every change and shows the two
// AEM solutions side by side.
import {outlinePoints, buildMesh, resolveConditions, dominantSide, elementAt, insideShape, centreX, centreY, ModelError, MAX_ELEMENTS, analyse, summarise, shapeRoles, bulgeThrough, boundaryRuns, boundaryEdge} from './core.js';
import {normaliseModel, SIDE_NAMES} from './model-file.js';
import {TEMPLATES, templateModel} from './templates.js';
import {drawEditor, drawResult, drawOverlay, editorBounds, resultBounds, snapPoints, SEQ_LUT, DIV_LUT, SEQ_STEPS, DIV_STEPS, SEQ_GRADIENT, DIV_GRADIENT, MODEL_COLORS} from './view.js';
import {drawProfile, drawResponse, drawConvergence} from './profile.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const STORE_KEY = 'aem-studio-model-v1';
const TOOL_HINTS = {
  select: '형상이나 지점·하중을 눌러 고르세요. 고른 형상은 파란 그립을 끌어 모양을 바꾸고, 안쪽을 끌어 옮깁니다. Delete로 지웁니다.',
  erase: '지울 것을 누르거나, 끌어서 범위로 지웁니다(왼쪽→오른쪽: 완전히 들어온 것, 오른쪽→왼쪽: 걸친 것까지). 잘못 지웠으면 Ctrl+Z.',
  support: '고정할 변을 누르면 그 변 전체가 잡힙니다(경사 변도 한 번에). 일부만 잡으려면 끌어서 범위를 정하고, 형상 안을 누르면 그 요소 하나를 잡습니다.',
  load: '분포하중 — 하중을 줄 변을 누르세요(일부에만 주려면 끌어서 범위 지정). 그다음 화살표를 늘려 방향과 크기를 정합니다.',
  pload: '집중하중 — 하중을 줄 곳을 누르거나 x,y를 입력하세요. 그다음 화살표를 늘려 방향과 크기를 정합니다.'
};
// What the command line asks for next, for the drawing tools.
function prompt() {
  const tool = state.tool, d = state.draft, anchored = !!state.anchor;
  if (tool === 'line') return !d ? '선 — 첫 점을 누르거나 x,y 입력' : '선 — 다음 점을 누르거나 x,y · @가로,세로 · 길이<각도 · 길이 입력. 영역이 막히면 바로 채워집니다. Enter 끝내기, C 닫기, U 한 점 취소';
  if (tool === 'arc') return !d ? '호 — 시작점을 누르거나 x,y 입력' : !d.arcEnd ? '호 — 끝점을 누르거나 x,y · @가로,세로 입력. 마우스를 따라 호가 그려집니다. Enter로 끝내기, C로 닫기' : '호 — 마우스를 움직여 휘는 정도(반지름)를 정하고 누르세요. 반지름 입력도 됩니다. Enter는 보이는 모양 그대로, U는 끝점 다시';
  if (tool === 'rect') return !anchored ? '사각형 — 첫 구석점을 누르거나 x,y 입력' : '사각형 — 반대 구석점을 누르거나 폭,높이 입력';
  if (tool === 'circle') return !anchored ? '원 — 중심을 누르거나 x,y 입력' : '원 — 반지름만큼 움직여 누르거나 반지름 입력 (지름은 d2처럼)';
  if (state.loadEdit) return state.loadEdit.type === 'point'
    ? `집중하중 — 힘을 줄 방향으로 화살표를 늘리고 누르세요 (격자 한 칸 = ${POINT_PER_CELL} kN). 숫자 입력: 크기 · Fx,Fy · 크기<각도`
    : `분포하중 — 힘을 줄 방향으로 화살표를 늘리고 누르세요 (격자 한 칸 = ${EDGE_PER_CELL} MPa). 숫자 입력: 크기 · qx,qy · 크기<각도`;
  if (XFORM_TOOLS.includes(tool)) {
    const x = state.xform, name = {copy: '복사', mirror: '대칭', move: '이동', rotate: '회전'}[tool];
    if (!x || !x.source) return `${name} — ${{copy: '복사', mirror: '대칭시킬', move: '옮길', rotate: '돌릴'}[tool]} 도형을 누르세요`;
    if (tool === 'move') return !x.base ? '이동 — 기준점을 누르거나 x,y 입력' : '이동 — 옮길 점을 누르거나 x,y · @가로,세로 · 거리<각도 입력';
    if (tool === 'rotate') return !x.base ? '회전 — 회전 중심을 누르거나 x,y 입력' : '회전 — 각도를 입력하거나(도, 반시계가 +) 방향을 눌러 정합니다';
    if (tool === 'copy') return !x.base ? '복사 — 기준점을 누르거나 x,y 입력' : '복사 — 놓을 점을 누르거나 x,y · @가로,세로 입력. 여러 번 놓을 수 있고 Enter로 끝냅니다';
    return !x.base ? '대칭 — 대칭선의 첫 점을 누르거나 x,y 입력' : '대칭 — 대칭선의 둘째 점을 누르거나 x,y · @가로,세로 입력 (원본은 남습니다)';
  }
  return TOOL_HINTS[tool];
}
const OUTLINE_TOOLS = ['line', 'arc'];
// Tools that take a shape, a base point and a second point (or an angle). Copy and
// mirror add a shape; move and rotate change the one that was picked.
const XFORM_TOOLS = ['copy', 'mirror', 'move', 'rotate'];
// Up to this many elements every change is solved at once; larger models wait for the 해석 실행 button.
const AUTO_SOLVE_ELEMENTS = 100000;
// Drawing a load: the arrow is stretched from the loaded point to the cursor,
// and the load acts the way the arrow points.
// One element length of arrow is this much load.
const POINT_PER_CELL = 10, EDGE_PER_CELL = 0.1;          // kN, MPa
const QUANTITIES = [
  {key: 'umag', label: '변위 크기 |u|', short: '|u|', unit: 'mm', scale: 1e3, kind: 'seq'},
  {key: 'ux', label: '가로 변위 ux', short: 'ux', unit: 'mm', scale: 1e3, kind: 'div'},
  {key: 'uy', label: '세로 변위 uy', short: 'uy', unit: 'mm', scale: 1e3, kind: 'div'},
  {key: 'sxx', label: '응력 σx', short: 'σx', unit: 'MPa', scale: 1e-6, kind: 'div', robust: true},
  {key: 'syy', label: '응력 σy', short: 'σy', unit: 'MPa', scale: 1e-6, kind: 'div', robust: true},
  {key: 'txy', label: '응력 τxy', short: 'τxy', unit: 'MPa', scale: 1e-6, kind: 'div', robust: true},
  {key: 'vm', label: 'von Mises 응력 σvm', short: 'σvm', unit: 'MPa', scale: 1e-6, kind: 'seq', robust: true},
  {key: 's1', label: '최대 주응력 σ1', short: 'σ1', unit: 'MPa', scale: 1e-6, kind: 'div', robust: true},
  {key: 's2', label: '최소 주응력 σ2', short: 'σ2', unit: 'MPa', scale: 1e-6, kind: 'div', robust: true},
  {key: 'exx', label: '변형률 εx (가로 늘어남)', short: 'εx', unit: '10⁻⁶', scale: 1e6, kind: 'div', robust: true},
  {key: 'eyy', label: '변형률 εy (세로 늘어남)', short: 'εy', unit: '10⁻⁶', scale: 1e6, kind: 'div', robust: true},
  {key: 'dq4', label: 'Q4 기준과의 변위 차이', short: '|u − u_Q4|', unit: 'mm', scale: 1e3, kind: 'seq', needsFem: true}
];

const state = {
  model: null, templateKey: null,
  tool: 'select',
  selection: null,                 // {type: 'shape' | 'support' | 'load', index}
  mesh: null, conditions: null, meshError: null,
  bounds: null, view: null,        // editor view
  draft: null, box: null, drag: null, anchor: null, eraseAt: null, xform: null, clipboard: null, loadEdit: null,
  snapGrid: true, snapObject: true, ortho: false, showGrid: true, userView: false, crossings: [],
  cursor: null, snapAt: null, hoverRun: null, note: '',
  undo: [], redo: [], saved: '',
  result: null, resultMesh: null, resultItems: null, resultModel: null, resultStale: false, solveError: null,
  quantity: 'umag', mode: 'side', cut: 'x', probe: -1, probeAt: null,
  study: null, studyMeasure: 'peak',   // mesh convergence: {levels: [{n, summary}], point, waiting}
  progress: 1, magnify: 1, exaggerate: 0, ghost: true, reactions: true,          // exaggerate 0 = chosen automatically
  cache: new Map()
};

// ---------------------------------------------------------------- formatting
const trim = (v, digits = 4) => String(+(+v).toFixed(digits));
function sig(value, digits = 4) {
  if (!Number.isFinite(value)) return '–';
  if (value === 0) return '0';
  const magnitude = Math.floor(Math.log10(Math.abs(value)));
  if (magnitude >= Math.max(digits, 6) || magnitude < -4) {
    const [mantissa, exponent] = value.toExponential(Math.max(0, digits - 2)).split('e');
    const up = {'-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹'};
    return mantissa.replace('-', '−') + '×10' + [...String(+exponent)].map(c => up[c]).join('');
  }
  return value.toFixed(Math.max(0, digits - 1 - magnitude)).replace('-', '−');
}
// Magnification: a plain number with at most three significant digits.
const times = (value) => '×' + (value >= 100 ? Math.round(+value.toPrecision(3)).toLocaleString('ko-KR') : +value.toPrecision(3));
const count = (n) => n.toLocaleString('ko-KR');
function toast(message) {
  const el = $('#toast'); el.textContent = message; el.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { el.hidden = true; }, 3600);
}

// A reload starts from an empty model again: nothing is kept between visits
// (use 모델 저장 to keep a model). An earlier version stored the model; that copy is removed.
function store() {}
try { localStorage.removeItem(STORE_KEY); } catch { /* storage may be unavailable */ }

// ---------------------------------------------------------------- change handling
// Every committed change goes through changed(): it records an undo step,
// rebuilds the elements and asks for a new solution.
function changed({snapshot = true, lists = true, refit = true} = {}) {
  if (snapshot) {
    const now = JSON.stringify(state.model);
    if (now !== state.saved) { state.undo.push(state.saved); if (state.undo.length > 100) state.undo.shift(); state.redo.length = 0; state.saved = now; }
  }
  fitEditor(refit);
  rebuild();
  if (lists) renderLists(); else refreshListText();
  syncConditionForm();
  paintEditor();
  requestSolve();
  store();
  $('#undo').disabled = !state.undo.length; $('#redo').disabled = !state.redo.length;
}
// The editor view stays where it is while the shapes still sit well inside it,
// so the drawing does not jump after every stroke.
function fitEditor(force) {
  const ideal = editorBounds(state.model), now = state.bounds;
  if (force === 'always' || !now || !state.model.shapes.length && force) { state.bounds = ideal; state.userView = false; return; }
  if (!state.model.shapes.length || state.userView) return;
  const m = Math.max((ideal[2] - ideal[0]), (ideal[3] - ideal[1])) * .1;      // the ideal view has a 16 % margin; ask for a little less
  const inside = ideal[0] + m >= now[0] && ideal[1] + m >= now[1] && ideal[2] - m <= now[2] && ideal[3] - m <= now[3];
  const small = (ideal[2] - ideal[0]) * (ideal[3] - ideal[1]) < .3 * (now[2] - now[0]) * (now[3] - now[1]);
  if (!inside || small) state.bounds = ideal;
}
// Points where the outlines of two different shapes cross: snap targets.
function findCrossings() {
  const edges = [];
  state.model.shapes.forEach((shape, k) => {
    const points = shape.type === 'poly' ? outlinePoints(shape) : shape.type === 'rect' ? [[shape.x, shape.y], [shape.x + shape.w, shape.y], [shape.x + shape.w, shape.y + shape.h], [shape.x, shape.y + shape.h]]
      : Array.from({length: 72}, (_, q) => [shape.cx + shape.r * Math.cos(q * Math.PI / 36), shape.cy + shape.r * Math.sin(q * Math.PI / 36)]);
    const open = shape.type === 'poly' && shape.open;
    for (let q = 0; q < (open ? points.length - 1 : points.length); q++) edges.push([k, points[q], points[(q + 1) % points.length]]);
  });
  const found = [];
  for (let a = 0; a < edges.length && found.length < 400; a++) for (let b = a + 1; b < edges.length; b++) {
    if (edges[a][0] === edges[b][0]) continue;
    const [, p, p2] = edges[a], [, q, q2] = edges[b], rx = p2[0] - p[0], ry = p2[1] - p[1], sx = q2[0] - q[0], sy = q2[1] - q[1], cross = rx * sy - ry * sx;
    if (Math.abs(cross) < 1e-12) continue;
    const t = ((q[0] - p[0]) * sy - (q[1] - p[1]) * sx) / cross, u = ((q[0] - p[0]) * ry - (q[1] - p[1]) * rx) / cross;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) found.push([p[0] + t * rx, p[1] + t * ry]);
  }
  state.crossings = found;
}
function rebuild() {
  state.mesh = null; state.conditions = null; state.meshError = null;
  findCrossings();
  try {
    const mesh = buildMesh(state.model);
    state.mesh = mesh; state.conditions = resolveConditions(state.model, mesh);
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    state.meshError = error;
  }
  const out = $('#mesh-readout');
  if (state.mesh) {
    const m = state.mesh;
    out.textContent = `요소 ${count(m.count)}개 · 자유도 ${count(3 * m.count)}` + (m.enclosed ? ` · 선으로 막힌 영역 ${count(m.enclosed)}개 포함` : '') + (m.dropped ? ` · 떨어진 조각 ${count(m.dropped)}개 제외` : '');
  } else out.textContent = state.meshError && (state.meshError.code !== 'empty' || (state.meshError.detail && state.meshError.detail.open && state.model.shapes.length)) ? state.meshError.message : '';
}
function loadModel(model, templateKey = null) {
  state.model = model; state.templateKey = templateKey; state.selection = null; state.draft = null; state.box = null; state.loadEdit = null; state.probe = -1; state.probeAt = null;
  $$('#templates button').forEach(b => b.classList.toggle('selected', b.dataset.key === templateKey));
  changed({refit: 'always'});
}
function applyHistory(from, to) {
  if (!from.length) return;
  to.push(state.saved); state.saved = from.pop(); state.model = JSON.parse(state.saved); state.selection = null; state.loadEdit = null;
  changed({snapshot: false, refit: 'always'});
}

// ---------------------------------------------------------------- solving
// Up to three workers. A small model goes to the first one alone; a larger one
// is split so that the standard, the diagonal and the Q4 solution are computed
// at the same time, which takes about as long as the slowest of the three.
const KINDS = ['standard', 'diagonal', 'fem'], SPLIT_ELEMENTS = 6000;
let crew = [], crewBusy = false, crewBroken = false, solveId = 0, solveTimer = 0, pending = null;
function member(k) {
  if (!crew[k]) {
    const worker = crew[k] = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
    worker.onmessage = ({data}) => onWorker(k, data);
    worker.onerror = () => {
      if (crew[k] !== worker) return;
      crewBroken = true; stopCrew(); if (pending) solveInPage(pending);
    };
  }
  return crew[k];
}
function stopCrew() { for (const worker of crew) if (worker) worker.terminate(); crew = []; crewBusy = false; }
function startCrew() { if (!crewBroken) try { member(0); } catch { crewBroken = true; crew = []; } }
// Hands a job to the workers; false when there are none.
function dispatch(job) {
  if (crewBroken) return false;
  try {
    const parts = job.mesh.count > SPLIT_ELEMENTS ? KINDS.map(kind => [kind]) : [KINDS];
    job.waiting = parts.length; job.progress = parts.map(() => 0); job.started = performance.now(); job.merged = {};
    parts.forEach((only, k) => member(k).postMessage({id: job.id, model: job.model, only}));
    crewBusy = true; return true;
  } catch { crewBroken = true; stopCrew(); return false; }
}
function onWorker(k, data) {
  const job = pending; if (!job || data.id !== job.id || data.id !== solveId) return;
  if (data.progress !== undefined) { job.progress[k] = data.progress; onSolved({id: job.id, progress: job.progress.reduce((a, b) => a + b, 0) / job.progress.length}); return; }
  if (!data.ok) { onSolved(data); return; }
  job.progress[k] = 1;
  for (const [key, value] of Object.entries(data)) if (value !== null && value !== undefined) job.merged[key] = value;
  if (--job.waiting > 0) return;
  crewBusy = false;
  onSolved({standard: null, diagonal: null, fem: null, ...job.merged, seconds: (performance.now() - job.started) / 1000});
}
function requestSolve(asked = false) {
  clearTimeout(solveTimer);
  // Invalidate the preceding run immediately, including during the debounce
  // interval or while waiting for a manual solve on a large mesh.
  const id = ++solveId;
  pending = null;
  if (crewBusy) stopCrew();
  cancelAnimationFrame(playing);
  state.solveError = null;
  const status = $('#solve-status'), button = $('#solve-now');
  $('#model-notice').hidden = true;
  button.hidden = true;
  if (!state.mesh) { showProblem(state.meshError); return; }
  if (state.mesh.count > MAX_ELEMENTS) {
    showProblem(new ModelError('size', `요소가 ${count(state.mesh.count)}개입니다. 이 브라우저에서 다룰 수 있는 ${count(MAX_ELEMENTS)}개 이하가 되도록 요소 크기를 키워 주세요.`));
    return;
  }
  if (state.mesh.count > AUTO_SOLVE_ELEMENTS && !asked) {           // a long run: only when asked for
    dropResult();                                                   // nothing is on its way, so the old result must not stay
    clearStudy();
    status.classList.remove('busy'); status.textContent = `요소 ${count(state.mesh.count)}개 · 약 ${estimateSeconds(state.mesh.count)}초 걸립니다`;
    button.hidden = false;
    renderResults(); return;
  }
  status.textContent = '계산 중…'; status.classList.add('busy');
  // A new result is on its way. The one on screen stays where it is, marked
  // as out of date (dimmed, no export), so that the page does not collapse
  // and jump at every change; without one the placeholder says what happens.
  markStale(!!state.result);
  clearStudy();
  if (!state.result) renderResults();
  solveTimer = setTimeout(() => {
    pending = {id, model: JSON.parse(JSON.stringify(state.model)), mesh: state.mesh, items: state.conditions.items, supportPoint: state.conditions.aem.supportPoint};
    if (!dispatch(pending)) solveInPage(pending);
  }, state.mesh.count > 2500 ? 260 : 110);
}
// Forgets the result on screen. probeAt stays, so that the next result selects the same place.
function dropResult() {
  state.result = null; state.resultMesh = null; state.resultModel = null; state.resultItems = null; state.resultSupportPoint = null;
  state.probe = -1; hits = {}; state.cache.clear(); markStale(false);
}
// Marks the result on screen as belonging to an earlier state of the model
// while the next one is computed. A short run ends before the dimming shows.
function markStale(on) {
  state.resultStale = on;
  for (const block of [$('.results'), $('.numbers')]) { block.classList.toggle('stale', on); block.setAttribute('aria-busy', String(on)); }
  if (on) updateResultActions();
}
function updateResultActions() {
  const available = state.result && !state.resultStale;
  const loaded = available && state.result.loaded;
  $('#export-table').disabled = !available;
  $('#export-picture').disabled = !loaded;
  $('#play').disabled = !loaded;
}
// A rough time for the three solutions side by side, from runs on an ordinary desktop.
const estimateSeconds = (elements) => Math.max(1, Math.round(elements / 11000 * (1 + elements / 400000) / Math.min(3, Math.max(1, navigator.hardwareConcurrency || 1))));
// Without a worker (very old browser or a blocked module worker) the page solves itself.
function solveInPage(job) {
  try {
    const started = performance.now(), r = analyse(job.model);
    onSolved({id: job.id, ok: true, seconds: (performance.now() - started) / 1000, count: r.mesh.count, totals: r.conditions.totals, loaded: r.loaded,
      standard: r.standard, diagonal: r.diagonal, fem: r.fem, femSkipped: r.femSkipped});
  } catch (error) {
    onSolved({id: job.id, ok: false, code: error.code || 'internal', message: error.message});
  }
}
function onSolved(data) {
  if (data.id !== solveId || !pending || pending.id !== data.id) return;
  if (data.progress !== undefined) { $('#solve-status').textContent = `계산 중… ${Math.round(100 * data.progress)}%`; return; }
  const status = $('#solve-status'); status.classList.remove('busy');
  if (!data.ok) { showProblem(data); return; }
  crewBusy = false; markStale(false);
  state.result = data; state.resultMesh = pending.mesh; state.resultItems = pending.items; state.resultModel = pending.model; state.resultSupportPoint = pending.supportPoint;
  state.solveError = null; state.cache.clear(); clearStudy();
  // The selected element is kept by position: element numbers change with the mesh.
  state.probe = state.probeAt ? elementAt(pending.mesh, state.probeAt[0], state.probeAt[1]) : -1;
  pending = null;
  status.textContent = `계산 완료 · ${data.seconds < .095 ? Math.max(1, Math.round(data.seconds * 1000)) + ' ms' : data.seconds.toFixed(1) + '초'}` + (data.standard.iterations ? ' · 반복 ' + [data.standard, data.diagonal, data.fem].filter(r => r && r.iterations).map(r => r.iterations + '회').join(', ') : '');
  $('#model-notice').hidden = true;
  renderResults();
}
function showProblem(problem) {
  const status = $('#solve-status'); status.classList.remove('busy');
  pending = null;
  if (crewBusy) stopCrew();
  dropResult();
  clearStudy();
  state.solveError = problem || null;
  const quiet = !problem || problem.code === 'empty' || (problem.detail && problem.detail.loose === 'none');
  status.textContent = !problem || problem.code === 'empty' ? '' : quiet ? '지점을 지정하면 계산합니다' : '계산하지 못했습니다';
  const notice = $('#model-notice');
  notice.hidden = quiet; if (!quiet) notice.textContent = problem.message;
  renderResults();
}

// ---------------------------------------------------------------- editor
let paintQueued = 0;
function paintEditor() {
  const canvas = $('#editor');
  if (!state.model || !state.bounds) return;
  canvas.className = 'tool-' + state.tool;
  const condition = state.tool === 'support' || state.tool === 'load';
  state.view = drawEditor(canvas, {model: state.model, mesh: state.mesh, items: state.conditions && state.conditions.items, bounds: state.bounds,
    selection: state.selection, draft: state.draft, box: state.box, cursor: state.cursor, snap: state.cursor ? state.snapAt : null,
    runs: condition && !state.box && !state.loadEdit && state.hoverRun ? state.hoverRun.runs : null, runKind: state.tool === 'load' ? 'load' : 'support', note: state.cursor ? state.note : '',
    erase: state.tool === 'erase' && state.cursor ? state.eraseAt : null, grid: state.showGrid,
    pull: state.loadEdit && state.snapAt && state.cursor ? [state.loadEdit.anchor, [state.snapAt.x, state.snapAt.y]] : null,
    guide: state.xform && state.xform.base && state.snapAt && state.cursor ? [state.xform.base, [state.snapAt.x, state.snapAt.y], state.tool] : null,
    boxKind: state.tool === 'erase' ? (state.box && state.box[2] < state.box[0] ? 'crossing' : 'window') : null});
  const text = prompt(), hint = $('#tool-hint');
  if (hint.textContent !== text) hint.textContent = text;
}
const queuePaint = () => { if (!paintQueued) paintQueued = requestAnimationFrame(() => { paintQueued = 0; paintEditor(); }); };
const snap = (v, step = state.model.mesh.h) => Math.round(v / step) * step;
const tidy = (v) => +v.toFixed(9);
function screenOf(event) { const rect = $('#editor').getBoundingClientRect(); return [event.clientX - rect.left, event.clientY - rect.top]; }
function worldOf(event) { const [sx, sy] = screenOf(event); return state.view ? state.view.toWorld(sx, sy) : [0, 0]; }

// Where a click lands: on a point of a drawn shape (corner, middle of a side,
// centre) when one is within 11 px, otherwise on the element grid. With the
// support and load tools the corners and middles of the body's own edges count
// too. `from` is the previous point, for the ortho lock (F8 or Shift).
function snapPoint(event, from = null) {
  const [sx, sy] = screenOf(event), [wx, wy] = worldOf(event), view = state.view;
  let best = null, reach = 11;
  const consider = (x, y, kind) => { const p = view.toScreen(x, y), d = Math.hypot(p[0] - sx, p[1] - sy); if (d < reach) { reach = d; best = {x, y, kind}; } };
  if (state.snapObject && view) {
    state.model.shapes.forEach((shape, k) => {
      if (state.drag && (state.drag.kind === 'move' || state.drag.kind === 'grip') && state.selection && state.selection.index === k) return;
      for (const p of snapPoints(shape)) consider(p[0], p[1], p[2]);
    });
    for (const p of state.crossings) consider(p[0], p[1], 'int');
    if (state.draft && state.draft.type === 'poly') state.draft.points.slice(0, state.draft.fixed).forEach(p => consider(p[0], p[1], 'end'));
    if (state.mesh && ['support', 'load', 'pload'].includes(state.tool)) for (const run of boundaryRuns(state.mesh)) {
      consider(run.a[0], run.a[1], 'end'); consider(run.b[0], run.b[1], 'end'); consider((run.a[0] + run.b[0]) / 2, (run.a[1] + run.b[1]) / 2, 'mid');
    }
  }
  // Nothing marked nearby: the nearest point on a drawn line or outline, within 6 px.
  if (!best && state.snapObject && view) {
    let near = 6;
    state.model.shapes.forEach((shape, k) => {
      if (state.drag && (state.drag.kind === 'move' || state.drag.kind === 'grip') && state.selection && state.selection.index === k) return;
      if (shape.type === 'circle') {
        const d = Math.hypot(wx - shape.cx, wy - shape.cy); if (!d) return;
        const x = shape.cx + (wx - shape.cx) / d * shape.r, y = shape.cy + (wy - shape.cy) / d * shape.r, p = view.toScreen(x, y), off = Math.hypot(p[0] - sx, p[1] - sy);
        if (off < near) { near = off; best = {x, y, kind: 'near'}; }
        return;
      }
      const points = shape.type === 'poly' ? outlinePoints(shape) : [[shape.x, shape.y], [shape.x + shape.w, shape.y], [shape.x + shape.w, shape.y + shape.h], [shape.x, shape.y + shape.h]];
      const open = shape.type === 'poly' && shape.open;
      for (let q = 0; q < (open ? points.length - 1 : points.length); q++) {
        const a = points[q], b = points[(q + 1) % points.length], dx = b[0] - a[0], dy = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((wx - a[0]) * dx + (wy - a[1]) * dy) / (dx * dx + dy * dy || 1))), x = a[0] + t * dx, y = a[1] + t * dy;
        const p = view.toScreen(x, y), off = Math.hypot(p[0] - sx, p[1] - sy);
        if (off < near) { near = off; best = {x, y, kind: 'near'}; }
      }
    });
  }
  const point = best || (state.snapGrid ? {x: snap(wx), y: snap(wy), kind: 'grid'} : {x: wx, y: wy, kind: 'free'});
  if (from && !best && (state.ortho !== event.shiftKey)) { if (Math.abs(point.x - from[0]) >= Math.abs(point.y - from[1])) point.y = from[1]; else point.x = from[0]; }
  point.x = tidy(point.x); point.y = tidy(point.y);
  return point;
}
// The straight stretch of the body's outline under the cursor, if any.
function runAt(event) {
  if (!state.mesh || !state.view) return null;
  const [sx, sy] = screenOf(event), view = state.view; let best = null, reach = 9;
  for (const run of boundaryRuns(state.mesh)) {
    const a = view.toScreen(run.a[0], run.a[1]), b = view.toScreen(run.b[0], run.b[1]);
    const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((sx - a[0]) * dx + (sy - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(a[0] + t * dx - sx, a[1] + t * dy - sy);
    if (d < reach) { reach = d; best = run; }
  }
  return best && boundaryEdge(state.mesh, best);
}
// A picking box around a stretch or a dragged range: widened to at least half
// an element so that it still holds the faces when the element size changes.
function pickingBox(x0, y0, x1, y1) {
  const pad = state.model.mesh.h / 4;
  let box = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  if (box[2] - box[0] < 2 * pad) { box[0] -= pad; box[2] += pad; }
  if (box[3] - box[1] < 2 * pad) { box[1] -= pad; box[3] += pad; }
  return box.map(v => +v.toFixed(4));
}
function pickAt(event) {
  const [x, y] = worldOf(event), view = state.view, mesh = state.mesh, items = state.conditions && state.conditions.items;
  const [sx, sy] = screenOf(event);
  const near = (wx, wy, px) => { const p = view.toScreen(wx, wy); return Math.hypot(p[0] - sx, p[1] - sy) <= px; };
  if (mesh && items) {
    for (const [type, list, resolved] of [['load', state.model.loads, items.loads], ['support', state.model.supports, items.supports]]) {
      for (let k = list.length - 1; k >= 0; k--) {
        const item = resolved[k]; if (!item) continue;
        if (list[k].kind === 'point') { if (item.e >= 0 && near(centreX(mesh, item.e), centreY(mesh, item.e), 13)) return {type, index: k}; continue; }
        const step = {right: [1, 0], top: [0, 1], left: [-1, 0], bottom: [0, -1]};
        for (const face of item.faces) {
          const [di, dj] = step[face.side];
          if (near(centreX(mesh, face.e) + di * mesh.h * .5, centreY(mesh, face.e) + dj * mesh.h * .5, Math.max(9, mesh.h * view.scale * .55))) return {type, index: k};
        }
      }
    }
  }
  // An open line is picked on the line itself.
  for (let k = state.model.shapes.length - 1; k >= 0; k--) {
    const shape = state.model.shapes[k]; if (!(shape.type === 'poly' && shape.open)) continue;
    const points = outlinePoints(shape).map(p => view.toScreen(p[0], p[1]));
    for (let q = 0; q < points.length - 1; q++) {
      const a = points[q], b = points[q + 1], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((sx - a[0]) * dx + (sy - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(a[0] + t * dx - sx, a[1] + t * dy - sy) <= 7) return {type: 'shape', index: k};
    }
  }
  // The innermost shape under the cursor: holes sit inside what they cut.
  const roles = shapeRoles(state.model.shapes); let found = null;
  state.model.shapes.forEach((shape, k) => { if (insideShape(shape, x, y) && (!found || roles[k].depth >= roles[found.index].depth)) found = {type: 'shape', index: k}; });
  return found;
}
function moveShape(shape, dx, dy) {
  if (shape.type === 'rect') { shape.x = tidy(shape.x + dx); shape.y = tidy(shape.y + dy); }
  else if (shape.type === 'circle') { shape.cx = tidy(shape.cx + dx); shape.cy = tidy(shape.cy + dy); }
  else shape.points = shape.points.map(p => [tidy(p[0] + dx), tidy(p[1] + dy)]);
}

// --- outlines of lines and arcs
// An arc takes three steps, and the arc on screen follows the cursor in the
// last two. After the start (the previous point of the outline) the arc runs
// to the cursor: on from the segment before it without a kink, or as half a
// circle when it starts the outline. A click sets its end. Then the cursor
// bends the arc between those two points, which changes its radius, and a
// second click (or a typed radius) settles it.
//   d.arcEnd      the end that was clicked, while the arc is being bent
//   d.arcBulge    its shape at that moment, kept while the cursor is on the end
//   d.arcClosing  the arc runs back to the first point and closes the outline
const canClose = (d) => d.fixed >= 3 || (d.fixed >= 2 && (state.tool === 'arc' || !!d.arcEnd || d.bulges.slice(0, d.fixed - 1).some(Boolean)));
const BULGE_LIMIT = 50, clampBulge = (v) => Math.max(-BULGE_LIMIT, Math.min(BULGE_LIMIT, v));
const radiusOf = (chord, bulge) => chord * (1 + bulge * bulge) / (4 * Math.abs(bulge));
// The arc from the last point to `to` that leaves in the direction the outline arrives in.
function tangentBulge(d, to) {
  const k = d.fixed - 1, last = d.points[k];
  if (k < 1) return 1;                                                        // nothing before it: half a circle
  const before = d.points[k - 1], heading = Math.atan2(last[1] - before[1], last[0] - before[0]) + 2 * Math.atan(d.bulges[k - 1] || 0);
  const raw = Math.atan2(to[1] - last[1], to[0] - last[0]) - heading, turn = Math.atan2(Math.sin(raw), Math.cos(raw));
  if (Math.abs(turn) > 2.8) return turn < 0 ? -1 : 1;                         // almost straight back: half a circle instead of a huge loop
  const bulge = Math.tan(turn / 2);
  return Math.abs(bulge) < 1e-9 ? 0 : bulge;
}
// The arc between the last point and the clicked end that passes through `through`.
function shapedBulge(d, through) {
  const bulge = bulgeThrough(d.points[d.fixed - 1], through, d.arcEnd);
  return bulge ? clampBulge(bulge) : d.arcBulge;                              // on the chord or on an end: as it was
}
function startArc(d, end) {
  const first = d.points[0];
  d.arcClosing = canClose(d) && end[0] === first[0] && end[1] === first[1];
  d.arcEnd = end; d.arcBulge = tangentBulge(d, end);
  d.points[d.fixed] = end; d.bulges[d.fixed - 1] = d.arcBulge;
}
function dropArc(d) {
  if (!d || !d.arcEnd) return;
  d.arcEnd = null; d.arcClosing = false; d.points[d.fixed] = d.points[d.fixed - 1]; d.bulges[d.fixed - 1] = 0;
}
// Settles the arc that is being bent.
function commitArc(d, bulge) {
  const end = d.arcEnd, closing = d.arcClosing;
  d.arcEnd = null; d.arcClosing = false;
  if (closing) { d.closeBulge = bulge; finishOutline(true); return; }
  d.points[d.fixed] = end; d.bulges[d.fixed - 1] = bulge;
  d.fixed++; d.points[d.fixed] = end; d.bulges[d.fixed - 1] = 0;
  if (closesArea(d)) finishOutline(false);          // the moment the outline closes off an area it is filled
}
function outlineClick(point, event) {
  const d = state.draft;
  if (d && !d.arcEnd) { const first = state.view.toScreen(...d.points[0]), [sx, sy] = screenOf(event); if (canClose(d) && Math.hypot(first[0] - sx, first[1] - sy) < 11) { closeOutline(); return; } }
  outlinePoint([point.x, point.y]);
}
// The next point of the outline, from a click or from typed coordinates.
function outlinePoint(here) {
  const d = state.draft;
  if (!d) { state.draft = {type: 'poly', op: 'auto', open: true, points: [here, here], bulges: [0], fixed: 1, arcEnd: null, arcBulge: 0, arcClosing: false}; return; }
  if (d.arcEnd) { commitArc(d, shapedBulge(d, here)); return; }                  // the point the arc passes through
  const last = d.points[d.fixed - 1], first = d.points[0];
  if (here[0] === last[0] && here[1] === last[1]) return;                        // the second click of a double click
  if (state.tool === 'arc') { startArc(d, here); return; }                       // the end of the arc; its shape comes next
  if (canClose(d) && here[0] === first[0] && here[1] === first[1]) { closeOutline(); return; }
  d.points[d.fixed] = here; d.bulges[d.fixed - 1] = 0;
  d.fixed++; d.points[d.fixed] = here; d.bulges[d.fixed - 1] = 0;
  if (closesArea(d)) finishOutline(false);          // the moment the line closes off an area it is filled
}
// Does the line drawn so far close off an area that was open before?
function closesArea(d) {
  const points = d.points.slice(0, d.fixed); if (points.length < 2) return false;
  const bulges = d.bulges.slice(0, d.fixed - 1).concat(0);
  const enclosed = (shapes) => { try { return buildMesh({mesh: state.model.mesh, shapes}).enclosed; } catch { return 0; } };
  return enclosed([...state.model.shapes, {type: 'poly', open: true, points, bulges}]) > (state.mesh ? state.mesh.enclosed : enclosed(state.model.shapes));
}
function outlineMove(point) {
  const d = state.draft, here = [point.x, point.y], last = d.points[d.fixed - 1];
  if (d.arcEnd) d.bulges[d.fixed - 1] = shapedBulge(d, here);                    // bending: the end stays, the radius follows the cursor
  else { d.points[d.fixed] = here; d.bulges[d.fixed - 1] = state.tool === 'arc' ? tangentBulge(d, here) : 0; }
  const end = d.points[d.fixed], chord = Math.hypot(end[0] - last[0], end[1] - last[1]), bulge = d.bulges[d.fixed - 1];
  state.note = Math.abs(bulge) > 1e-9 && chord ? `R ${trim(radiusOf(chord, bulge), 3)} m` : `${trim(chord, 3)} m  (${trim(here[0], 3)}, ${trim(here[1], 3)})`;
}
// Ends the outline. closed: joined back to its first point (C, or a click on
// the first point) and so a shape of its own. Otherwise it stays an open line,
// which fills whatever it closes off together with other lines and shapes.
function finishOutline(closed) {
  const d = state.draft; state.draft = null; state.note = '';
  if (!d || d.type !== 'poly') return;
  if (closed && !canClose(d)) { paintEditor(); toast('닫으려면 점이 세 개 이상(호가 있으면 두 개 이상) 있어야 합니다.'); return; }
  const points = d.points.slice(0, d.fixed), bulges = d.bulges.slice(0, d.fixed - 1);
  if (points.length < 2) { paintEditor(); return; }
  if (closed) bulges.push(d.closeBulge || 0);                                    // the closing side: straight, or the arc that was bent for it
  else bulges.push(0);
  const shape = {type: 'poly', op: 'auto', points, ...(bulges.some(Boolean) ? {bulges} : {}), ...(closed ? {} : {open: true})};
  state.model.shapes.push(shape);
  state.selection = {type: 'shape', index: state.model.shapes.length - 1}; changed();
}
// C, or a click on the first point. With the arc tool the closing side is an arc, which is bent first.
function closeOutline() {
  const d = state.draft;
  if (d && d.type === 'poly' && d.arcEnd) {                                      // an arc is being bent: taken as it is shown
    const closing = d.arcClosing; commitArc(d, d.bulges[d.fixed - 1]);
    if (closing || !state.draft) return;
  } else if (d && d.type === 'poly' && state.tool === 'arc' && canClose(d)) { startArc(d, d.points[0]); state.note = ''; paintEditor(); return; }
  finishOutline(true);
}
// Enter, Space, the right button: an arc that is being bent is taken as it is shown; otherwise the outline ends, left open.
function outlineEnter() {
  const d = state.draft;
  if (d && d.type === 'poly' && d.arcEnd) { commitArc(d, d.bulges[d.fixed - 1]); state.note = ''; paintEditor(); return; }
  finishOutline(false);
}
function undoOutlinePoint() {
  const d = state.draft; if (!d) return;
  if (d.arcEnd) dropArc(d);
  else if (d.fixed > 1) { d.fixed--; d.points.length = d.fixed + 1; d.bulges.length = d.fixed; d.points[d.fixed] = d.points[d.fixed - 1]; d.bulges[d.fixed - 1] = 0; }
  else state.draft = null;
  paintEditor();
}

// Rectangle and circle: the first click sets the corner or the centre, the
// shape follows the cursor, the second click (or typed size) finishes it.
function anchoredShape(point, raw) {
  const a = state.anchor.start;
  if (state.anchor.tool === 'rect') return {type: 'rect', op: 'auto', x: Math.min(point.x, a[0]), y: Math.min(point.y, a[1]), w: Math.abs(point.x - a[0]), h: Math.abs(point.y - a[1])};
  const onGrid = point.kind === 'grid' || point.kind === 'free';
  const r = onGrid ? snap(Math.hypot(raw[0] - a[0], raw[1] - a[1]), state.snapGrid ? state.model.mesh.h / 2 : 1e-6) : Math.hypot(point.x - a[0], point.y - a[1]);
  return {type: 'circle', op: 'auto', cx: a[0], cy: a[1], r};
}
function commitShape(shape) {
  state.anchor = null; state.draft = null; state.note = '';
  if (!shape || !(shape.type === 'rect' ? shape.w > 0 && shape.h > 0 : shape.r > 0)) { paintEditor(); return; }
  state.model.shapes.push(Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, typeof v === 'number' ? tidy(v) : v])));
  state.selection = {type: 'shape', index: state.model.shapes.length - 1}; changed();
}
function placePointLoad(x, y) {
  const e = state.mesh ? elementAt(state.mesh, x, y) : -1;
  if (e < 0) { toast('형상 안의 점이어야 합니다.'); return; }
  const at = [tidy(centreX(state.mesh, e)), tidy(centreY(state.mesh, e))];
  state.model.loads.push({kind: 'point', x: at[0], y: at[1], fx: 0, fy: 0});
  beginLoad('point', at);
}
// --- drawing a load: after the place is picked, the arrow is stretched to set
// direction and size, like the second point of a line. The load is already in
// the model (with the value under the cursor) so that it is drawn as it will be;
// it is recorded for undo only when it is finished.
function beginLoad(type, anchor) {
  const index = state.model.loads.length - 1;
  state.loadEdit = {type, index, anchor}; state.selection = {type: 'load', index}; state.hoverRun = null; state.box = null;
  rebuild(); renderLists(); paintEditor();
}
function setLoadValue(vx, vy) {
  const item = state.model.loads[state.loadEdit.index];
  if (item.kind === 'point') { item.fx = +vx.toFixed(3); item.fy = +vy.toFixed(3); } else { item.qx = +vx.toFixed(5); item.qy = +vy.toFixed(5); }
}
// The arrow runs from the loaded point to the cursor: that is the direction of the load.
function stretchLoad(point, raw = [point.x, point.y]) {
  const edit = state.loadEdit, h = state.model.mesh.h, per = edit.type === 'point' ? POINT_PER_CELL : EDGE_PER_CELL;
  // On the grid the arrow is a whole number of cells long, counted from the
  // loaded point (an element centre lies half a cell off the grid lines).
  if (point.kind === 'grid') { point.x = tidy(edit.anchor[0] + Math.round((raw[0] - edit.anchor[0]) / h) * h); point.y = tidy(edit.anchor[1] + Math.round((raw[1] - edit.anchor[1]) / h) * h); }
  const vx = (point.x - edit.anchor[0]) / h * per, vy = (point.y - edit.anchor[1]) / h * per, size = Math.hypot(vx, vy), unit = edit.type === 'point' ? 'kN' : 'MPa';
  setLoadValue(vx, vy);
  state.conditions = resolveConditions(state.model, state.mesh);          // only the loads changed: no need to cut the shape again
  state.note = `${trim(size, 3)} ${unit}  (${edit.type === 'point' ? 'Fx' : 'qx'} ${trim(vx, 3)}, ${edit.type === 'point' ? 'Fy' : 'qy'} ${trim(vy, 3)})`;
  refreshListText();
}
// Ends the drawing. A load of zero size (a second click on the same spot, or
// Enter straight away) gets the usual starting value instead.
function finishLoad() {
  const edit = state.loadEdit; if (!edit) return;
  const item = state.model.loads[edit.index];
  if (item.kind === 'point' ? !item.fx && !item.fy : !item.qx && !item.qy) {
    if (item.kind === 'point') item.fy = -100; else { const push = {right: [1, 0], left: [-1, 0]}[item.side] || [0, -1]; item.qx = push[0]; item.qy = push[1]; }
  }
  state.loadEdit = null; state.note = ''; state.selection = {type: 'load', index: edit.index};
  changed({refit: false});
}
function cancelLoad() {
  const edit = state.loadEdit; if (!edit) return;
  state.model.loads.splice(edit.index, 1); state.loadEdit = null; state.selection = null; state.note = '';
  rebuild(); renderLists(); paintEditor();
}
function removeItem(target) {
  ({shape: state.model.shapes, support: state.model.supports, load: state.model.loads})[target.type].splice(target.index, 1);
  state.selection = null; state.eraseAt = null; changed();
}

// --- typed input: coordinates and sizes, as on a CAD command line
//   x,y        a point            @dx,dy    a point measured from the previous one
//   one number a length along the cursor direction (line), or the radius (circle)
function typed(text) {
  text = text.trim();
  const tool = state.tool, d = state.draft;
  const diameter = /^d\s*([0-9.]+)$/i.exec(text);                      // circle: d2 = diameter 2
  if (diameter && tool === 'circle' && state.anchor) { const r = +diameter[1] / 2; if (!(r > 0)) return '지름은 0보다 커야 합니다.'; commitShape({type: 'circle', op: 'auto', cx: state.anchor.start[0], cy: state.anchor.start[1], r}); return ''; }
  const absolute = text.startsWith('#');
  let relative = text.startsWith('@');
  let body = text.replace(/^[@#]/, ''), numbers;
  const polar = /^(-?[0-9.]+)\s*<\s*(-?[0-9.]+)$/.exec(body);        // length<angle, measured from the previous point
  if (polar) { const angle = +polar[2] * Math.PI / 180; numbers = [+polar[1] * Math.cos(angle), +polar[1] * Math.sin(angle)].map(tidy); relative = !absolute; }
  else numbers = body.split(/[,\s]+/).filter(Boolean).map(Number);
  if (!numbers.length || numbers.some(v => !Number.isFinite(v)) || numbers.length > 2) return '숫자를 x,y 또는 한 개의 값으로 입력해 주세요. 예: 3,2 · @1,0 · 2<45';
  const two = numbers.length === 2;
  if (state.loadEdit) {
    const item = state.model.loads[state.loadEdit.index], point = item.kind === 'point';
    if (two) setLoadValue(numbers[0], numbers[1]);
    else {
      // One number: the size, along the arrow as it is now (straight down when it has no direction yet).
      let dx = point ? item.fx : item.qx, dy = point ? item.fy : item.qy; const size = Math.hypot(dx, dy);
      if (!size) { const start = point ? [0, -1] : ({right: [1, 0], left: [-1, 0]}[item.side] || [0, -1]); dx = start[0]; dy = start[1]; } else { dx /= size; dy /= size; }
      setLoadValue(dx * numbers[0], dy * numbers[0]);
    }
    finishLoad(); return '';
  }
  if (OUTLINE_TOOLS.includes(tool)) {
    const last = d && d.points[d.fixed - 1];
    if (d && d.arcEnd && !two) {
      // One number while an arc is bent: its radius. The arc stays on the side it is on, short or long way round as shown.
      const chord = Math.hypot(d.arcEnd[0] - last[0], d.arcEnd[1] - last[1]), radius = numbers[0], shown = d.bulges[d.fixed - 1] || d.arcBulge || 1;
      if (!(radius >= chord / 2 * (1 - 1e-9))) return `반지름은 두 점 사이 거리의 절반(${trim(chord / 2, 4)} m) 이상이어야 합니다.`;
      const depth = Math.sqrt(Math.max(0, radius * radius - chord * chord / 4)), rise = Math.abs(shown) > 1 ? radius + depth : radius - depth;
      commitArc(d, Math.sign(shown) * clampBulge(2 * rise / chord)); state.note = '';
      return '';
    }
    let here;
    if (two) here = relative && last ? [last[0] + numbers[0], last[1] + numbers[1]] : numbers;
    else {
      if (!last) return '첫 점은 x,y로 입력해 주세요. 예: 0,0';
      const to = state.snapAt ? [state.snapAt.x, state.snapAt.y] : [last[0] + 1, last[1]], length = Math.hypot(to[0] - last[0], to[1] - last[1]);
      if (!length) return '방향을 알 수 있게 십자선을 직전 점에서 떨어뜨린 뒤 길이를 입력해 주세요.';
      here = [last[0] + (to[0] - last[0]) / length * numbers[0], last[1] + (to[1] - last[1]) / length * numbers[0]];
    }
    outlinePoint(here.map(tidy));
    if (state.draft && !state.draft.arcEnd) { const dd = state.draft; dd.points[dd.fixed] = dd.points[dd.fixed - 1]; dd.bulges[dd.fixed - 1] = 0; }
    return '';
  }
  if (tool === 'rect' || tool === 'circle') {
    if (!state.anchor) { if (!two) return (tool === 'rect' ? '첫 구석점' : '중심') + '은 x,y로 입력해 주세요. 예: 0,0'; state.anchor = {tool, start: numbers.map(tidy), fresh: false}; return ''; }
    const a = state.anchor.start;
    if (tool === 'rect') {
      if (!two) return '폭과 높이를 함께 입력해 주세요. 예: 3,2';
      if (!numbers[0] || !numbers[1]) return '폭과 높이는 0이 아니어야 합니다.';
      commitShape({type: 'rect', op: 'auto', x: Math.min(a[0], a[0] + numbers[0]), y: Math.min(a[1], a[1] + numbers[1]), w: Math.abs(numbers[0]), h: Math.abs(numbers[1])}); return '';
    }
    const r = two ? Math.hypot(numbers[0] - a[0], numbers[1] - a[1]) : numbers[0];
    if (!(r > 0)) return '반지름은 0보다 커야 합니다.';
    commitShape({type: 'circle', op: 'auto', cx: a[0], cy: a[1], r}); return '';
  }
  if (tool === 'pload') { if (!two) return '하중 위치를 x,y로 입력해 주세요.'; placePointLoad(numbers[0], numbers[1]); return ''; }
  if (XFORM_TOOLS.includes(tool)) {
    const x = state.xform;
    if (!x || !x.source) return '먼저 도형을 눌러 고르세요.';
    if (tool === 'rotate' && x.base && !two) { rotateBy(numbers[0]); return ''; }
    if (!two) return '점을 x,y로 입력해 주세요. 직전 점 기준은 @가로,세로.';
    xformPoint((relative && x.base ? [x.base[0] + numbers[0], x.base[1] + numbers[1]] : numbers).map(tidy)); return '';
  }
  return '숫자 입력은 선, 호, 사각형, 원, 집중하중, 복사·이동·회전·대칭 도구에서 씁니다.';
}

function setTool(tool) {
  if (state.draft && !(OUTLINE_TOOLS.includes(tool) && state.draft.type === 'poly')) state.draft = null;      // line <-> arc keeps the outline
  dropArc(state.draft);                                                          // an arc that was not settled does not survive a change of tool
  if (state.anchor) { state.anchor = null; state.draft = null; }
  if (state.xform) { state.xform = null; state.draft = null; }
  if (state.loadEdit) cancelLoad();
  if (XFORM_TOOLS.includes(tool)) {                      // a shape that is already selected is the one to work on
    const sel = state.selection, picked = sel && sel.type === 'shape' ? state.model.shapes[sel.index] : null;
    state.xform = {source: picked ? JSON.parse(JSON.stringify(picked)) : null, index: picked ? sel.index : -1, base: null};
  }
  state.tool = tool; state.box = null; state.drag = null; state.hoverRun = null; state.eraseAt = null; state.note = '';
  $$('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  $('#editor').style.cursor = '';
  paintEditor();
}
function select(selection, {keepTool = false} = {}) {
  state.selection = selection;
  if (!keepTool && selection && state.tool !== 'select') setTool('select');
  renderLists(); paintEditor();
}
function removeSelection() {
  const s = state.selection; if (!s) return;
  ({shape: state.model.shapes, support: state.model.supports, load: state.model.loads})[s.type].splice(s.index, 1);
  state.selection = null; changed();
}
// --- copy, move, rotate and mirror of a shape
// Turned about `centre` by `degrees` (counter-clockwise). A rectangle stays one at quarter turns.
function rotated(source, centre, degrees) {
  const angle = degrees * Math.PI / 180, quarter = Math.abs(degrees / 90 - Math.round(degrees / 90)) < 1e-9;
  const cos = quarter ? [1, 0, -1, 0][((Math.round(degrees / 90) % 4) + 4) % 4] : Math.cos(angle), sin = quarter ? [0, 1, 0, -1][((Math.round(degrees / 90) % 4) + 4) % 4] : Math.sin(angle);
  const turn = (p) => { const x = p[0] - centre[0], y = p[1] - centre[1]; return [tidy(centre[0] + x * cos - y * sin), tidy(centre[1] + x * sin + y * cos)]; };
  if (source.type === 'circle') { const c = turn([source.cx, source.cy]); return {...source, cx: c[0], cy: c[1]}; }
  if (source.type === 'rect') {
    const corners = [[source.x, source.y], [source.x + source.w, source.y], [source.x + source.w, source.y + source.h], [source.x, source.y + source.h]].map(turn);
    if (!quarter) return {type: 'poly', op: source.op, points: corners};
    const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
    return {...source, x: Math.min(...xs), y: Math.min(...ys), w: tidy(Math.max(...xs) - Math.min(...xs)), h: tidy(Math.max(...ys) - Math.min(...ys))};
  }
  return {...source, points: source.points.map(turn)};
}
// Angle of the direction from the base point, in whole degrees unless the cursor sits on a snap point.
const angleTo = (base, point) => { const raw = Math.atan2(point[1] - base[1], point[0] - base[0]) * 180 / Math.PI; return Math.abs(raw - Math.round(raw)) < .5 ? Math.round(raw) + 0 : raw; };
// What the command makes of the picked shape for a second point.
function xformShape(point) {
  const x = state.xform, tool = state.tool;
  if (tool === 'mirror') return mirrored(x.source, x.base, point);
  if (tool === 'rotate') return point[0] === x.base[0] && point[1] === x.base[1] ? null : rotated(x.source, x.base, angleTo(x.base, point));
  return point[0] === x.base[0] && point[1] === x.base[1] ? null : shifted(x.source, tidy(point[0] - x.base[0]), tidy(point[1] - x.base[1]));
}
// Puts the result into the model: copy and mirror add it, move and rotate replace the shape that was picked.
function xformPlace(shape) {
  const x = state.xform, tool = state.tool; if (!shape) return;
  state.draft = null; state.note = '';
  if (tool === 'move' || tool === 'rotate') {
    if (!state.model.shapes[x.index]) return;
    state.model.shapes[x.index] = shape; state.selection = {type: 'shape', index: x.index}; state.xform = {source: null, index: -1, base: null};
  } else {
    state.model.shapes.push(shape);
    if (tool === 'mirror') { state.xform = {source: null, index: -1, base: null}; state.selection = {type: 'shape', index: state.model.shapes.length - 1}; }
  }
  changed();
}
function rotateBy(degrees) { const x = state.xform; if (x && x.source && x.base && degrees) xformPlace(rotated(x.source, x.base, degrees)); }
function shifted(source, dx, dy) { const shape = JSON.parse(JSON.stringify(source)); moveShape(shape, dx, dy); return shape; }
function mirrored(source, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy); if (!length) return null;
  const ux = dx / length, uy = dy / length;
  const flip = (p) => { const px = p[0] - a[0], py = p[1] - a[1], along = px * ux + py * uy; return [tidy(a[0] + 2 * along * ux - px), tidy(a[1] + 2 * along * uy - py)]; };
  if (source.type === 'circle') { const c = flip([source.cx, source.cy]); return {...source, cx: c[0], cy: c[1]}; }
  if (source.type === 'rect') {
    const corners = [[source.x, source.y], [source.x + source.w, source.y], [source.x + source.w, source.y + source.h], [source.x, source.y + source.h]].map(flip);
    if (Math.abs(ux) < 1e-9 || Math.abs(uy) < 1e-9) return {...source, x: Math.min(...corners.map(p => p[0])), y: Math.min(...corners.map(p => p[1]))};      // upright mirror line: still a rectangle
    return {type: 'poly', op: source.op, points: corners.reverse()};
  }
  // An outline keeps its points in order; its arcs turn the other way.
  return {...source, points: source.points.map(flip), ...(source.bulges ? {bulges: source.bulges.map(v => -v)} : {})};
}
// The next point of a copy or mirror command (clicked or typed).
function xformPoint(point) {
  const x = state.xform; if (!x || !x.source) return;
  if (!x.base) { x.base = point; return; }
  xformPlace(xformShape(point));
}
function xformPreview(point) {
  const x = state.xform; state.draft = null; state.note = '';
  if (!x || !x.source || !x.base) return;
  const shape = xformShape(point);
  if (shape) state.draft = shape;
  state.note = state.tool === 'rotate' ? `${trim(angleTo(x.base, point), 2)}°` : state.tool === 'mirror' ? '' : `Δ ${trim(point[0] - x.base[0], 3)}, ${trim(point[1] - x.base[1], 3)} m`;
}
function paste() {
  if (!state.clipboard) { toast('먼저 도형을 고르고 Ctrl+C로 복사하세요.'); return; }
  setTool('copy');
  const source = JSON.parse(state.clipboard), b = editorShapeBounds(source);
  state.xform = {source, index: -1, base: [b[0], b[1]]};          // the copy follows the cursor by its lower left corner
  paintEditor();
}

// Esc ends the command and keeps what was drawn, as in CAD: a line with at
// least two points stays, a rectangle or circle that was only started is dropped.
function endCommand() {
  if (state.loadEdit) cancelLoad();
  if (state.draft && state.draft.type === 'poly' && state.draft.fixed >= 2) finishOutline(false);
  state.draft = null; state.anchor = null; state.xform = null; state.note = '';
  setTool('select');
}
// Dragging a grip of the selected shape: a corner or side of a rectangle, the
// radius or centre of a circle, a vertex of an outline.
function stretched(original, k, point) {
  const shape = JSON.parse(original), px = point.x, py = point.y;
  if (shape.type === 'rect') {
    const {x, y, w, h} = shape, corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    let box;
    if (k < 4) { const f = corners[(k + 2) % 4]; box = [Math.min(f[0], px), Math.min(f[1], py), Math.max(f[0], px), Math.max(f[1], py)]; }
    else if (k === 4) box = [x, Math.min(py, y + h), x + w, Math.max(py, y + h)];
    else if (k === 5) box = [Math.min(x, px), y, Math.max(x, px), y + h];
    else if (k === 6) box = [x, Math.min(y, py), x + w, Math.max(y, py)];
    else if (k === 7) box = [Math.min(px, x + w), y, Math.max(px, x + w), y + h];
    else box = [px - w / 2, py - h / 2, px + w / 2, py + h / 2];
    if (!(box[2] - box[0] > 0) || !(box[3] - box[1] > 0)) return null;
    Object.assign(shape, {x: tidy(box[0]), y: tidy(box[1]), w: tidy(box[2] - box[0]), h: tidy(box[3] - box[1])});
  } else if (shape.type === 'circle') {
    if (k === 0) { shape.cx = px; shape.cy = py; } else { const r = Math.hypot(px - shape.cx, py - shape.cy); if (!(r > 0)) return null; shape.r = tidy(r); }
  } else shape.points[k] = [px, py];
  return shape;
}
function gripAt(event) {
  const sel = state.selection; if (!sel || sel.type !== 'shape' || !state.view) return -1;
  const shape = state.model.shapes[sel.index], [sx, sy] = screenOf(event), points = snapPoints(shape);
  for (let k = 0; k < points.length; k++) {
    if (points[k][2] === 'mid' && shape.type !== 'rect') continue;
    const p = state.view.toScreen(points[k][0], points[k][1]);
    if (Math.abs(p[0] - sx) <= 6 && Math.abs(p[1] - sy) <= 6) return k;
  }
  return -1;
}
// Items the erase window takes: wholly inside when dragged left to right,
// touched when dragged right to left (crossing), as in CAD.
function itemsInWindow(box, crossing) {
  const [x0, y0, x1, y1] = [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
  const takes = (b) => b && (crossing ? b[0] <= x1 && b[2] >= x0 && b[1] <= y1 && b[3] >= y0 : b[0] >= x0 && b[2] <= x1 && b[1] >= y0 && b[3] <= y1);
  const mesh = state.mesh, items = state.conditions && state.conditions.items, out = [];
  state.model.shapes.forEach((shape, index) => { if (takes(editorShapeBounds(shape))) out.push({type: 'shape', index}); });
  const boundsOf = (item, resolved) => {
    if (item.kind === 'point') return [item.x, item.y, item.x, item.y];
    if (!mesh || !resolved || !resolved.faces.length) return item.line ? [Math.min(item.line[0], item.line[2]), Math.min(item.line[1], item.line[3]), Math.max(item.line[0], item.line[2]), Math.max(item.line[1], item.line[3])] : item.box;
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const face of resolved.faces) { const x = centreX(mesh, face.e), y = centreY(mesh, face.e); b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)]; }
    return b;
  };
  state.model.supports.forEach((item, index) => { if (takes(boundsOf(item, items && items.supports[index]))) out.push({type: 'support', index}); });
  state.model.loads.forEach((item, index) => { if (takes(boundsOf(item, items && items.loads[index]))) out.push({type: 'load', index}); });
  return out;
}
function editorShapeBounds(shape) {
  if (shape.type === 'rect') return [shape.x, shape.y, shape.x + shape.w, shape.y + shape.h];
  if (shape.type === 'circle') return [shape.cx - shape.r, shape.cy - shape.r, shape.cx + shape.r, shape.cy + shape.r];
  const points = outlinePoints(shape), xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function setView(bounds) { state.bounds = bounds; state.userView = true; paintEditor(); }
function fitView() { state.userView = false; state.bounds = editorBounds(state.model); paintEditor(); }
function setToggle(name, value) {
  state[name] = value;
  $$(`[data-toggle="${name}"]`).forEach(b => { b.setAttribute('aria-pressed', value ? 'true' : 'false'); });
  paintEditor();
}

function bindEditor() {
  const canvas = $('#editor');
  let pan = null;

  canvas.addEventListener('pointerdown', (event) => {
    canvas.focus({preventScroll: true});
    if (event.button === 1) {                                   // pan with the wheel button
      event.preventDefault(); canvas.setPointerCapture(event.pointerId);
      pan = {screen: [event.clientX, event.clientY], bounds: state.bounds.slice(), scale: state.view.scale}; return;
    }
    if (event.button !== 0) return;
    if (state.loadEdit) { stretchLoad(snapPoint(event, state.loadEdit.anchor), worldOf(event)); finishLoad(); return; }
    const tool = state.tool, last = state.draft && state.draft.type === 'poly' ? state.draft.points[state.draft.fixed - 1] : null;
    const point = snapPoint(event, OUTLINE_TOOLS.includes(tool) ? last : state.xform && state.xform.source ? state.xform.base : null), [wx, wy] = worldOf(event);
    if (OUTLINE_TOOLS.includes(tool)) { outlineClick(point, event); paintEditor(); return; }
    if (tool === 'erase') {
      const target = pickAt(event);
      if (target) removeItem(target);
      else { canvas.setPointerCapture(event.pointerId); state.drag = {kind: 'erase', start: [wx, wy], screen: [event.clientX, event.clientY]}; }
      return;
    }
    if (XFORM_TOOLS.includes(tool)) {
      if (!state.xform.source) {
        const hit = pickAt(event);
        if (hit && hit.type === 'shape') { state.xform.source = JSON.parse(JSON.stringify(state.model.shapes[hit.index])); state.xform.index = hit.index; state.selection = hit; renderLists(); }
        else toast('도형을 눌러 주세요. 지점과 하중은 복사하지 않습니다.');
      } else xformPoint([point.x, point.y]);
      paintEditor(); return;
    }
    if (tool === 'rect' || tool === 'circle') {
      if (state.anchor) commitShape(anchoredShape(point, [wx, wy]));
      else { state.anchor = {tool, start: [point.x, point.y], screen: [event.clientX, event.clientY], fresh: true}; paintEditor(); }
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    if (tool === 'select') {
      const grip = gripAt(event);
      if (grip >= 0) { state.drag = {kind: 'grip', grip, original: JSON.stringify(state.model.shapes[state.selection.index]), moved: false}; return; }
      const hit = pickAt(event);
      state.selection = hit; renderLists();
      state.drag = hit && hit.type === 'shape' ? {kind: 'move', start: [snap(wx), snap(wy)], original: JSON.stringify(state.model.shapes[hit.index]), moved: false} : null;
      paintEditor(); return;
    }
    if (tool === 'pload') { state.drag = {kind: 'point', at: point}; return; }
    state.drag = {kind: tool, start: [point.x, point.y], screen: [event.clientX, event.clientY], edge: state.hoverRun};
  });

  canvas.addEventListener('pointermove', (event) => {
    state.cursor = screenOf(event);
    if (pan) {
      const dx = (event.clientX - pan.screen[0]) / pan.scale, dy = (event.clientY - pan.screen[1]) / pan.scale;
      setView([pan.bounds[0] - dx, pan.bounds[1] + dy, pan.bounds[2] - dx, pan.bounds[3] + dy]); return;
    }
    if (state.loadEdit) {
      const point = snapPoint(event, state.loadEdit.anchor); state.snapAt = point;
      $('#cursor-readout').textContent = `${point.x.toFixed(3)}, ${point.y.toFixed(3)}`;
      stretchLoad(point, worldOf(event)); queuePaint(); return;
    }
    const drag = state.drag, tool = state.tool;
    const from = state.draft && state.draft.type === 'poly' ? state.draft.points[state.draft.fixed - 1] : state.xform && state.xform.source ? state.xform.base : null;      // the ortho lock works from here
    const point = snapPoint(event, from), [wx, wy] = worldOf(event);
    state.snapAt = tool === 'select' || tool === 'erase' ? null : point; state.note = '';
    $('#cursor-readout').textContent = `${point.x.toFixed(3)}, ${point.y.toFixed(3)}`;
    if (OUTLINE_TOOLS.includes(tool) && state.draft) { outlineMove(point); queuePaint(); return; }
    if (XFORM_TOOLS.includes(tool)) {
      if (!state.xform.source) { state.snapAt = null; canvas.style.cursor = (() => { const over = pickAt(event); return over && over.type === 'shape' ? 'pointer' : ''; })(); }
      else { canvas.style.cursor = ''; xformPreview([point.x, point.y]); }
      queuePaint(); return;
    }
    if (state.anchor) {
      const shape = anchoredShape(point, [wx, wy]); state.draft = shape;
      state.note = shape.type === 'rect' ? `${trim(shape.w, 3)} × ${trim(shape.h, 3)} m` : `R ${trim(shape.r, 3)} m`;
      queuePaint(); return;
    }
    if (tool === 'erase') {
      if (drag && drag.kind === 'erase') { if (Math.hypot(event.clientX - drag.screen[0], event.clientY - drag.screen[1]) >= 5) { state.box = [drag.start[0], drag.start[1], wx, wy]; state.eraseAt = null; } }
      else state.eraseAt = pickAt(event);
      canvas.style.cursor = ''; queuePaint(); return;
    }
    if (drag && drag.kind === 'grip') {
      const shape = stretched(drag.original, drag.grip, snapPoint(event));
      if (shape) { state.model.shapes[state.selection.index] = shape; drag.moved = true; rebuild(); state.snapAt = snapPoint(event); queuePaint(); }
      return;
    }
    if (!drag) {
      state.hoverRun = tool === 'support' || tool === 'load' ? runAt(event) : null;
      if (tool === 'select') canvas.style.cursor = gripAt(event) >= 0 ? 'crosshair' : (() => { const over = pickAt(event); return over ? (over.type === 'shape' ? 'move' : 'pointer') : ''; })();
      queuePaint(); return;
    }
    if (drag.kind === 'move') {
      const shape = JSON.parse(drag.original), dx = snap(wx) - drag.start[0], dy = snap(wy) - drag.start[1];
      moveShape(shape, dx, dy);
      state.model.shapes[state.selection.index] = shape; drag.moved = !!(dx || dy);
      rebuild(); queuePaint();
    } else if (drag.kind === 'support' || drag.kind === 'load') {
      if (Math.hypot(event.clientX - drag.screen[0], event.clientY - drag.screen[1]) >= 5) state.box = pickingBox(drag.start[0], drag.start[1], point.x, point.y);
      queuePaint();
    }
  });

  const finish = (event) => {
    if (pan) { pan = null; return; }
    if (state.anchor && state.anchor.fresh) {            // a press-and-drag finishes on release, a plain click waits for the second click
      const a = state.anchor; a.fresh = false;
      if (Math.hypot(event.clientX - a.screen[0], event.clientY - a.screen[1]) >= 6) commitShape(anchoredShape(snapPoint(event), worldOf(event)));
      return;
    }
    const drag = state.drag; state.drag = null;
    if (!drag) return;
    const model = state.model;
    if (drag.kind === 'move' || drag.kind === 'grip') { state.snapAt = null; if (drag.moved) changed({lists: true}); return; }
    if (drag.kind === 'erase') {
      const box = state.box; state.box = null;
      if (!box) { paintEditor(); return; }
      const taken = itemsInWindow(box, box[2] < box[0]);
      if (!taken.length) { paintEditor(); toast('범위 안에 지울 것이 없습니다. 왼쪽에서 오른쪽으로 끌면 완전히 들어온 것만, 오른쪽에서 왼쪽으로 끌면 걸친 것까지 지웁니다.'); return; }
      const lists = {shape: model.shapes, support: model.supports, load: model.loads};
      taken.sort((a, b) => b.index - a.index).forEach(t => lists[t.type].splice(t.index, 1));
      state.selection = null; changed(); toast(`${taken.length}개를 지웠습니다. 되돌리려면 Ctrl+Z.`); return;
    }
    if (!state.mesh) { state.box = null; paintEditor(); toast('먼저 형상을 그려 주세요.'); return; }
    if (drag.kind === 'point') {
      const inside = elementAt(state.mesh, drag.at.x, drag.at.y) >= 0, [wx, wy] = worldOf(event);
      placePointLoad(inside ? drag.at.x : wx, inside ? drag.at.y : wy); return;
    }
    // Support or load. A click on an edge takes the whole straight stretch; a
    // drag takes what its range holds; a click inside the body (supports only) one element.
    const box = state.box; state.box = null;
    let picked = null;
    if (box) { const side = dominantSide(state.mesh, box); if (side) picked = {box, side}; else { paintEditor(); toast('끌어 만든 범위 안에 바깥 변이 없습니다. 변을 누르거나, 변이 들어오도록 끌어 주세요.'); return; } }
    else if (drag.edge) picked = drag.edge.runs.length > 1 ? {line: drag.edge.line.map(v => +v.toFixed(4)), side: drag.edge.side} : {box: pickingBox(...drag.edge.line), side: drag.edge.side};
    if (!picked) {
      const e = elementAt(state.mesh, ...worldOf(event));
      if (drag.kind === 'load' || e < 0) { paintEditor(); toast(drag.kind === 'load' ? '하중을 줄 변을 눌러 주세요. 한 점에 주는 하중은 ‘집중하중’ 도구를 쓰세요.' : '고정할 변이나 형상 안의 요소를 눌러 주세요.'); return; }
      model.supports.push({kind: 'point', x: tidy(centreX(state.mesh, e)), y: tidy(centreY(state.mesh, e)), fix: [1, 1, 0]});
      state.selection = {type: 'support', index: model.supports.length - 1}; changed({refit: false}); return;
    }
    const where = picked.line ? {line: picked.line} : {box: picked.box};
    if (drag.kind === 'support') { model.supports.push({kind: 'edge', ...where, side: picked.side, fix: [1, 1, 1]}); state.selection = {type: 'support', index: model.supports.length - 1}; }
    else {
      model.loads.push({kind: 'edge', ...where, side: picked.side, qx: 0, qy: 0});
      const p = snapPoint(event); beginLoad('edge', [p.x, p.y]); return;
    }
    state.hoverRun = null; changed({refit: false});
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', () => {
    pan = null;
    if (state.drag && (state.drag.kind === 'move' || state.drag.kind === 'grip')) { state.model.shapes[state.selection.index] = JSON.parse(state.drag.original); rebuild(); }
    state.drag = null; if (!state.draft || state.draft.type !== 'poly') state.draft = null; state.box = null; paintEditor();
  });
  canvas.addEventListener('dblclick', () => { if (OUTLINE_TOOLS.includes(state.tool) && state.draft) outlineEnter(); });
  canvas.addEventListener('contextmenu', (event) => {            // right button: finish, as Enter does in CAD
    event.preventDefault();
    if (state.loadEdit) finishLoad();
    else if (state.draft && state.draft.type === 'poly') outlineEnter();
    else if (state.anchor) { state.anchor = null; state.draft = null; state.note = ''; paintEditor(); }
    else if (state.xform) endCommand();
    else if (state.tool !== 'select') setTool('select');
  });
  canvas.addEventListener('auxclick', (event) => { event.preventDefault(); if (event.button === 1 && event.detail === 2) fitView(); });      // double click of the wheel: show everything
  canvas.addEventListener('pointerleave', () => { state.cursor = null; state.hoverRun = null; state.eraseAt = null; $('#cursor-readout').textContent = '–, –'; queuePaint(); });
  // The wheel zooms about the cursor.
  canvas.addEventListener('wheel', (event) => {
    if (!state.view) return;
    event.preventDefault();
    const factor = Math.exp(Math.max(-1, Math.min(1, event.deltaY / 240)) * .35), [cx, cy] = worldOf(event), b = state.bounds;
    const span = Math.max(b[2] - b[0], b[3] - b[1]) * factor;
    if (span < 20 * state.model.mesh.h * .2 || span > 2000) return;
    state.cursor = screenOf(event);
    setView([cx + (b[0] - cx) * factor, cy + (b[1] - cy) * factor, cx + (b[2] - cx) * factor, cy + (b[3] - cy) * factor]);
  }, {passive: false});
}

// ---------------------------------------------------------------- lists
const fixText = (fix) => fix[0] && fix[1] && fix[2] ? '완전 고정 (x, y, 회전)' : [fix[0] && 'x', fix[1] && 'y', fix[2] && '회전'].filter(Boolean).join(', ') + ' 고정';
function itemText(type, index) {
  const model = state.model, items = state.conditions && state.conditions.items;
  if (type === 'shape') {
    const s = model.shapes[index];
    if (s.type === 'rect') return [`사각형 ${trim(s.w)} × ${trim(s.h)} m`, `왼쪽 아래 (${trim(s.x)}, ${trim(s.y)})`];
    if (s.type === 'circle') return [`원 반지름 ${trim(s.r)} m`, `중심 (${trim(s.cx)}, ${trim(s.cy)})`];
    const arcs = (s.bulges || []).filter(Boolean).length;
    if (s.open) return [`열린 선 · 점 ${s.points.length}개` + (arcs ? ` · 호 ${arcs}개` : ''), state.mesh && state.mesh.enclosed ? '막힌 영역을 채웁니다' : '영역을 막으면 그 안이 채워집니다'];
    return [`외곽선 꼭짓점 ${s.points.length}개` + (arcs ? ` · 호 ${arcs}개` : ''), ''];
  }
  const resolved = items && items[type === 'support' ? 'supports' : 'loads'][index];
  if (type === 'support') {
    const s = model.supports[index], none = [0, 0, 0].every((_, k) => !s.fix[k]);
    if (s.kind === 'point') return [`요소 한 개 · ${none ? '고정 없음' : fixText(s.fix)}`, resolved && resolved.e < 0 ? '!그 자리에 요소가 없습니다' : `점 (${trim(s.x)}, ${trim(s.y)})`];
    return [`${SIDE_NAMES[s.side]} · ${none ? '고정 없음' : fixText(s.fix)}`, resolved && !resolved.faces.length ? '!걸린 면이 없습니다' : resolved ? `면 ${count(resolved.faces.length)}개` : ''];
  }
  const l = model.loads[index];
  if (l.kind === 'point') return [`집중하중 ${trim(Math.hypot(l.fx, l.fy))} kN`, resolved && resolved.e < 0 ? '!그 자리에 요소가 없습니다' : `점 (${trim(l.x)}, ${trim(l.y)}) · Fx ${trim(l.fx)}, Fy ${trim(l.fy)}`];
  const faces = resolved ? resolved.faces.length : 0, force = faces * model.mesh.h * model.material.t * 1e3;
  return [`${SIDE_NAMES[l.side]} · ${trim(Math.hypot(l.qx, l.qy))} MPa`, resolved && !faces ? '!걸린 면이 없습니다' : `면 ${count(faces)}개 · 합력 Fx ${trim(l.qx * force, 1)}, Fy ${trim(l.qy * force, 1)} kN`];
}
function numberField(label, get, set, {min = null, wide = false} = {}) {
  const wrap = document.createElement('label'); if (wide) wrap.className = 'wide';
  wrap.append(label);
  const input = document.createElement('input'); input.type = 'number'; input.step = 'any'; input.value = trim(get(), 6); if (min !== null) input.min = min;
  input.addEventListener('change', () => {
    const v = +input.value;
    if (input.value === '' || !Number.isFinite(v) || (min !== null && v < min)) { input.value = trim(get(), 6); return; }
    set(v); changed({lists: false});
  });
  wrap.append(input); return wrap;
}
function selectField(label, options, get, set, wide = false) {
  const wrap = document.createElement('label'); if (wide) wrap.className = 'wide';
  wrap.append(label);
  const selectEl = document.createElement('select');
  for (const [value, text] of options) { const o = document.createElement('option'); o.value = value; o.textContent = text; selectEl.append(o); }
  selectEl.value = get();
  selectEl.addEventListener('change', () => { set(selectEl.value); changed({lists: false}); });
  wrap.append(selectEl); return wrap;
}
function buildFields(type, index) {
  const model = state.model, box = document.createElement('div'); box.className = 'item-fields';
  const positive = 1e-9;
  if (type === 'shape') {
    const s = model.shapes[index];
    if (s.type === 'poly') box.append(selectField('모양', [['open', '열린 선 (막힌 영역을 채움)'], ['closed', '닫힌 도형 (끝과 처음을 이음)']], () => s.open ? 'open' : 'closed', v => {
      if (v === 'open') s.open = true; else if (s.points.length >= 3 || (s.bulges || []).some(Boolean)) delete s.open; else toast('닫으려면 점이 세 개 이상 있어야 합니다.');
      setTimeout(renderLists);
    }, true));
    if (!s.open) box.append(selectField('역할', [['auto', '자동 (다른 도형 안에 있으면 구멍)'], ['add', '항상 재료'], ['sub', '항상 구멍']], () => s.op === 'add' || s.op === 'sub' ? s.op : 'auto', v => { s.op = v; }, true));
    if (s.type === 'rect') box.append(numberField('왼쪽 x [m]', () => s.x, v => { s.x = v; }), numberField('아래 y [m]', () => s.y, v => { s.y = v; }),
      numberField('폭 [m]', () => s.w, v => { s.w = v; }, {min: positive}), numberField('높이 [m]', () => s.h, v => { s.h = v; }, {min: positive}));
    else if (s.type === 'circle') box.append(numberField('중심 x [m]', () => s.cx, v => { s.cx = v; }), numberField('중심 y [m]', () => s.cy, v => { s.cy = v; }),
      numberField('반지름 [m]', () => s.r, v => { s.r = v; }, {min: positive, wide: true}));
    else {
      const wrap = document.createElement('label'); wrap.className = 'wide'; wrap.append('꼭짓점 (한 줄에 x, y · 호는 x, y, 휨) [m]');
      const write = () => s.points.map((p, k) => trim(p[0], 6) + ', ' + trim(p[1], 6) + (s.bulges && s.bulges[k] ? ', ' + trim(s.bulges[k], 6) : '')).join('\n');
      const area = document.createElement('textarea'); area.spellcheck = false; area.value = write();
      area.title = '세 번째 값은 그 점에서 다음 점까지를 호로 만드는 휨(호 각도의 1/4의 탄젠트)입니다. 반원은 1, 반시계 방향이 +입니다.';
      area.addEventListener('change', () => {
        const rows = area.value.split('\n').map(row => row.split(/[,\s]+/).filter(Boolean).map(Number)).filter(p => p.length >= 2 && p.every(Number.isFinite));
        const bulges = rows.map(p => p[2] || 0), curved = bulges.some(Boolean);
        if (rows.length < (curved || s.open ? 2 : 3)) { toast('꼭짓점이 세 개 이상(열린 선이나 호는 두 개 이상) 있어야 합니다.'); area.value = write(); return; }
        s.points = rows.map(p => [p[0], p[1]]); if (curved) s.bulges = bulges; else delete s.bulges;
        changed({lists: false});
      });
      wrap.append(area); box.append(wrap);
    }
  } else {
    const item = (type === 'support' ? model.supports : model.loads)[index];
    if (item.kind === 'edge') {
      box.append(selectField('적용할 면', Object.entries(SIDE_NAMES), () => item.side, v => { item.side = v; }, true));
    }
    if (type === 'support') {
      const row = document.createElement('div'); row.className = 'fix-row wide';
      ['x', 'y', '회전'].forEach((name, k) => {
        const label = document.createElement('label'), input = document.createElement('input'); input.type = 'checkbox'; input.checked = !!item.fix[k];
        input.addEventListener('change', () => { item.fix[k] = input.checked ? 1 : 0; changed({lists: false}); });
        label.append(input, name + ' 고정'); row.append(label);
      });
      box.append(row);
    } else if (item.kind === 'edge') {
      box.append(numberField('qx [MPa] →', () => item.qx, v => { item.qx = v; }), numberField('qy [MPa] ↑', () => item.qy, v => { item.qy = v; }));
    } else box.append(numberField('Fx [kN] →', () => item.fx, v => { item.fx = v; }), numberField('Fy [kN] ↑', () => item.fy, v => { item.fy = v; }));
    if (item.kind === 'edge' && item.line) box.append(
      numberField('변 시작 x [m]', () => item.line[0], v => { item.line[0] = v; }), numberField('변 시작 y [m]', () => item.line[1], v => { item.line[1] = v; }),
      numberField('변 끝 x [m]', () => item.line[2], v => { item.line[2] = v; }), numberField('변 끝 y [m]', () => item.line[3], v => { item.line[3] = v; }));
    else if (item.kind === 'edge') box.append(
      numberField('범위 x 시작 [m]', () => item.box[0], v => { item.box[0] = v; }), numberField('범위 x 끝 [m]', () => item.box[2], v => { item.box[2] = v; }),
      numberField('범위 y 시작 [m]', () => item.box[1], v => { item.box[1] = v; }), numberField('범위 y 끝 [m]', () => item.box[3], v => { item.box[3] = v; }));
    else box.append(numberField('x [m]', () => item.x, v => { item.x = v; }), numberField('y [m]', () => item.y, v => { item.y = v; }));
  }
  const actions = document.createElement('div'); actions.className = 'item-actions';
  const order = document.createElement('div'); order.className = 'order';
  if (type === 'shape') {
    for (const [text, step, title] of [['↑', -1, '먼저 적용'], ['↓', 1, '나중에 적용']]) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'mini-button'; b.textContent = text; b.title = title; b.setAttribute('aria-label', title);
      const target = index + step; b.disabled = target < 0 || target >= model.shapes.length;
      b.addEventListener('click', () => { const list = model.shapes; [list[index], list[target]] = [list[target], list[index]]; state.selection = {type, index: target}; changed(); });
      order.append(b);
    }
  }
  const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'mini-button danger'; remove.textContent = '삭제';
  remove.addEventListener('click', removeSelection);
  actions.append(order, remove); box.append(actions);
  return box;
}
function renderLists() {
  const model = state.model;
  const roles = shapeRoles(model.shapes);
  for (const [type, list, id, empty] of [['shape', model.shapes, '#shape-list', '선·호·사각형·원으로 그리거나 ‘숫자로 추가’를 누르세요.'], ['support', model.supports, '#support-list', '‘지점’ 도구로 고정할 변을 누르세요.'], ['load', model.loads, '#load-list', '‘분포하중’ 도구로 변을 누르거나 ‘집중하중’을 쓰세요.']]) {
    const ul = $(id); ul.textContent = ''; ul.dataset.empty = empty;
    list.forEach((item, index) => {
      const chosen = state.selection && state.selection.type === type && state.selection.index === index;
      const li = document.createElement('li'); li.className = 'item' + (chosen ? ' selected' : ''); li.dataset.type = type; li.dataset.index = index;
      const button = document.createElement('button'); button.type = 'button'; button.className = 'item-summary'; button.setAttribute('aria-expanded', chosen ? 'true' : 'false');
      const badge = document.createElement('span');
      const hole = type === 'shape' && roles[index].op === 'sub', open = type === 'shape' && roles[index].op === 'line';
      badge.className = 'item-badge' + (hole || open ? ' sub' : type === 'load' ? ' load' : '');
      badge.textContent = type === 'shape' ? (open ? '╱' : hole ? '−' : '＋') : type === 'support' ? '△' : '↓';
      const text = document.createElement('span'); text.className = 'item-text';
      button.append(badge, text);
      button.addEventListener('click', () => select(chosen ? null : {type, index}, {keepTool: true}));
      li.append(button); if (chosen) li.append(buildFields(type, index));
      ul.append(li);
    });
  }
  refreshListText();
}
function refreshListText() {
  const roles = shapeRoles(state.model.shapes);
  $$('.item').forEach(li => {
    const type = li.dataset.type, index = +li.dataset.index, list = ({shape: state.model.shapes, support: state.model.supports, load: state.model.loads})[type];
    if (!list[index]) return;
    const [title, sub] = itemText(type, index), text = $('.item-text', li);
    text.textContent = title;
    if (sub) { const small = document.createElement('small'); if (sub[0] === '!') { small.className = 'warn'; small.textContent = sub.slice(1); } else small.textContent = sub; text.append(small); }
    if (type === 'shape') { const badge = $('.item-badge', li), hole = roles[index].op === 'sub', open = roles[index].op === 'line'; badge.className = 'item-badge' + (hole || open ? ' sub' : ''); badge.textContent = open ? '╱' : hole ? '−' : '＋'; badge.title = open ? '열린 선' : hole ? '구멍' : '재료'; }
  });
}

// ---------------------------------------------------------------- condition form
// The longer side of the box around all shapes: 'divisions' counts elements along it.
function longestSide() {
  let b = null;
  for (const shape of state.model.shapes) { const s = editorShapeBounds(shape); b = b ? [Math.min(b[0], s[0]), Math.min(b[1], s[1]), Math.max(b[2], s[2]), Math.max(b[3], s[3])] : s; }
  return b ? Math.max(b[2] - b[0], b[3] - b[1]) : 0;
}
function syncConditionForm() {
  const form = $('#condition-form'), m = state.model;
  const set = (name, value) => { const el = form.elements[name]; if (document.activeElement !== el) el.value = value; };
  set('E', trim(m.material.E, 6)); set('t', trim(m.material.t, 6)); set('h', trim(m.mesh.h, 6)); set('gamma', trim(m.gravity.gamma, 6));
  const span = longestSide();
  form.elements.n.disabled = !span; if (document.activeElement !== form.elements.n) form.elements.n.value = span ? trim(span / m.mesh.h, 2) : '';
  form.elements.nu.value = m.material.nu; $('#nu-output').textContent = m.material.nu.toFixed(2);
  form.elements.gravityOn.checked = m.gravity.on; form.elements.gamma.disabled = !m.gravity.on;
}
function bindConditionForm() {
  const form = $('#condition-form'), m = () => state.model;
  const positive = (name, apply) => form.elements[name].addEventListener('change', (event) => {
    const v = +event.target.value;
    if (!(v > 0)) { syncConditionForm(); event.target.value = trim(name === 'h' ? m().mesh.h : m().material[name], 6); return; }
    apply(v); changed({lists: false, refit: name === 'h'});
  });
  positive('E', v => { m().material.E = v; }); positive('t', v => { m().material.t = v; }); positive('h', v => { m().mesh.h = v; });
  form.elements.nu.addEventListener('input', (event) => { m().material.nu = +event.target.value; changed({snapshot: false, lists: false, refit: false}); });
  form.elements.nu.addEventListener('change', () => changed({lists: false, refit: false}));
  form.elements.gravityOn.addEventListener('change', (event) => { m().gravity.on = event.target.checked; changed({lists: false, refit: false}); });
  form.elements.gamma.addEventListener('change', (event) => { const v = +event.target.value; if (v >= 0) m().gravity.gamma = v; changed({lists: false, refit: false}); });
  form.addEventListener('submit', (event) => event.preventDefault());
  form.elements.n.addEventListener('change', (event) => {
    const n = +event.target.value, span = longestSide();
    if (!(n >= 1) || !span) { syncConditionForm(); return; }
    m().mesh.h = +(span / n).toPrecision(6); changed({lists: false});
  });
  const scaleH = (factor) => { m().mesh.h = +(m().mesh.h * factor).toPrecision(6); changed({lists: false}); };
  $('#h-finer').addEventListener('click', () => scaleH(.5)); $('#h-coarser').addEventListener('click', () => scaleH(2));
}

// ---------------------------------------------------------------- results
const quantityOf = (key) => QUANTITIES.find(q => q.key === key);
function colorKind(quantity, mode) {
  if (mode === 'diff') return quantity.key === 'umag' ? 'seq' : 'div';
  return quantity.kind;
}
// Values of a quantity per element, in display units.
function field(modelKey, key) {
  const id = modelKey + ':' + key; if (state.cache.has(id)) return state.cache.get(id);
  const r = state.result, n = r.count, q = quantityOf(key), out = new Float64Array(n);
  const u = modelKey === 'fem' ? r.fem && r.fem.centre : r[modelKey].u, stress = modelKey === 'fem' ? r.fem && r.fem.stress : r[modelKey].stress;
  if (!u) { out.fill(NaN); }
  else if (key === 'umag') for (let e = 0; e < n; e++) out[e] = Math.hypot(u[3 * e], u[3 * e + 1]) * q.scale;
  else if (key === 'ux') for (let e = 0; e < n; e++) out[e] = u[3 * e] * q.scale;
  else if (key === 'uy') for (let e = 0; e < n; e++) out[e] = u[3 * e + 1] * q.scale;
  else if (key === 'exx' || key === 'eyy') {
    // Strain from the centre displacements of the neighbours on either side (one side at an edge).
    const mesh = state.resultMesh, along = key === 'exx' ? 0 : 1, di = along ? 0 : 1, dj = along ? 1 : 0, {nx, ny, idOf} = mesh;
    for (let e = 0; e < n; e++) {
      const a = mesh.ci[e], b = mesh.cj[e];
      const next = a + di < nx && b + dj < ny ? idOf[(b + dj) * nx + a + di] : -1, prev = a - di >= 0 && b - dj >= 0 ? idOf[(b - dj) * nx + a - di] : -1;
      const hi = next >= 0 ? next : e, lo = prev >= 0 ? prev : e;
      out[e] = hi === lo ? 0 : (u[3 * hi + along] - u[3 * lo + along]) / (mesh.h * ((next >= 0) + (prev >= 0))) * q.scale;
    }
  }
  else if (key === 'dq4') { const c = r.fem && r.fem.centre; for (let e = 0; e < n; e++) out[e] = c && modelKey !== 'fem' ? Math.hypot(u[3 * e] - c[3 * e], u[3 * e + 1] - c[3 * e + 1]) * q.scale : (modelKey === 'fem' ? 0 : NaN); }
  else if (key === 'vm' || key === 's1' || key === 's2') {
    // Plane stress: von Mises and the two principal stresses in the plane.
    for (let e = 0; e < n; e++) {
      const sx = stress[3 * e], sy = stress[3 * e + 1], t = stress[3 * e + 2], mid = (sx + sy) / 2, radius = Math.hypot((sx - sy) / 2, t);
      out[e] = (key === 'vm' ? Math.sqrt(sx * sx - sx * sy + sy * sy + 3 * t * t) : key === 's1' ? mid + radius : mid - radius) * q.scale;
    }
  }
  else { const k = {sxx: 0, syy: 1, txy: 2}[key]; for (let e = 0; e < n; e++) out[e] = stress[3 * e + k] * q.scale; }
  state.cache.set(id, out); return out;
}
// Diagonal minus standard. For |u| it is the size of the difference vector.
function difference(key) {
  const id = 'diff:' + key; if (state.cache.has(id)) return state.cache.get(id);
  const r = state.result, n = r.count, out = new Float64Array(n);
  if (key === 'umag') { const a = r.standard.u, b = r.diagonal.u; for (let e = 0; e < n; e++) out[e] = Math.hypot(b[3 * e] - a[3 * e], b[3 * e + 1] - a[3 * e + 1]) * 1e3; }
  else { const a = field('standard', key), b = field('diagonal', key); for (let e = 0; e < n; e++) out[e] = b[e] - a[e]; }
  state.cache.set(id, out); return out;
}
// The largest size in the arrays, or (robust) its 98th percentile. The answer
// is kept with the first array: these scans cover every element and are asked
// for on every frame while the load plays.
const limitCache = new WeakMap();
function limitOf(arrays, robust) {
  if (!arrays.length) return 0;
  const id = (robust ? 'r' : 'm') + arrays.length, kept = limitCache.get(arrays[0]);
  if (kept && kept.id === id && kept.others.every((a, k) => a === arrays[k + 1])) return kept.value;
  let value = 0;
  if (!robust) { for (const a of arrays) for (let e = 0; e < a.length; e++) { const v = Math.abs(a[e]); if (v > value) value = v; } }
  else {
    let total = 0; for (const a of arrays) total += a.length;
    const sizes = new Float64Array(total); let n = 0;
    for (const a of arrays) for (let e = 0; e < a.length; e++) if (Number.isFinite(a[e])) sizes[n++] = Math.abs(a[e]);
    const sorted = sizes.subarray(0, n).sort();
    value = n ? sorted[Math.min(n - 1, Math.floor(.98 * n))] || sorted[n - 1] : 0;
  }
  limitCache.set(arrays[0], {id, others: arrays.slice(1), value});
  return value;
}
function cached(id, compute) { if (!state.cache.has(id)) state.cache.set(id, compute()); return state.cache.get(id); }
function shadeOf(values, limit, kind, progress) {
  const out = new Int16Array(values.length), scale = limit > 0 ? progress / limit : 0;
  if (kind === 'seq') for (let e = 0; e < out.length; e++) out[e] = Math.round(Math.min(1, Math.abs(values[e]) * scale || 0) * SEQ_STEPS);
  else for (let e = 0; e < out.length; e++) out[e] = DIV_STEPS + Math.round(Math.max(-1, Math.min(1, values[e] * scale || 0)) * DIV_STEPS);
  return out;
}
function autoMagnification() { return cached('magnification', computeMagnification); }
function computeMagnification() {
  const r = state.result, mesh = state.resultMesh; let peak = 0;
  for (const u of [r.standard.u, r.diagonal.u]) for (let e = 0; e < r.count; e++) peak = Math.max(peak, Math.hypot(u[3 * e], u[3 * e + 1]));
  if (!peak) return 1;
  const extent = mesh.h * Math.max(mesh.nx, mesh.ny), raw = .07 * extent / peak, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
function setProbe(e) { state.probe = e; state.probeAt = [centreX(state.resultMesh, e), centreY(state.resultMesh, e)]; if (state.study) renderStudy(); }
let hits = {};
function paintResults() {
  const r = state.result; if (!r || !r.loaded) return;
  const mesh = state.resultMesh, q = quantityOf(state.quantity), diff = state.mode === 'diff';
  const factor = autoMagnification() * state.magnify;
  const common = {mesh, model: state.resultModel, items: state.resultItems, supportPoint: state.resultSupportPoint, selected: state.probe, cut: state.cut, loadFactor: state.progress};
  if (state.mode === 'overlay') {
    // Both outlines in one picture. The gap between them is small, so it is
    // drawn larger: the diagonal-spring outline is put at standard + k * (diagonal - standard).
    const k = exaggeration(), id = 'over:' + k;
    let shown = state.cache.get(id);
    if (!shown) { shown = new Float64Array(3 * r.count); const a = r.standard.u, b = r.diagonal.u; for (let i = 0; i < shown.length; i++) shown[i] = a[i] + k * (b[i] - a[i]); state.cache.set(id, shown); }
    hits = {diff: drawOverlay($('#canvas-diff'), {...common, factor: factor * state.progress, bounds: cached('bounds:o' + k + ':' + factor, () => resultBounds(mesh, [r.standard.u, shown], factor)),
      sets: [{u: r.standard.u, color: MODEL_COLORS.standard, dash: [6, 4]}, {u: shown, color: MODEL_COLORS.diagonal}]})};
    return;
  }
  if (diff) {
    const values = difference(q.key), kind = colorKind(q, state.mode), limit = limitOf([values], q.robust);
    const zero = state.cache.get('zero') || new Float64Array(3 * r.count); state.cache.set('zero', zero);
    hits = {diff: drawResult($('#canvas-diff'), {...common, u: zero, factor: 0, bounds: cached('bounds:flat', () => resultBounds(mesh, [], 0)), lut: kind === 'seq' ? SEQ_LUT : DIV_LUT,
      shade: shadeOf(values, limit, kind, state.progress), ghost: false, reactions: null})};
    return;
  }
  const a = field('standard', q.key), b = field('diagonal', q.key), limit = limitOf([a, b], q.robust);
  const bounds = cached('bounds:' + factor, () => resultBounds(mesh, [r.standard.u, r.diagonal.u], factor));
  const reactionScale = cached('reactionScale', () => { let top = 0; for (const key of ['standard', 'diagonal']) { const v = r[key].reaction; for (let e = 0; e < r.count; e++) top = Math.max(top, Math.hypot(v[3 * e], v[3 * e + 1])); } return top; });
  hits = {};
  for (const [key, values] of [['standard', a], ['diagonal', b]]) {
    hits[key] = drawResult($('#canvas-' + key), {...common, u: r[key].u, factor: factor * state.progress, bounds, lut: q.kind === 'seq' ? SEQ_LUT : DIV_LUT,
      shade: shadeOf(values, limit, q.kind, state.progress), ghost: state.ghost, reactions: state.reactions ? r[key].reaction : null, reactionScale});
  }
}
// How much the gap between the two outlines is enlarged in the overlay: set by
// hand, or chosen so that the largest gap is about 3 % of the model's size.
function exaggeration() {
  if (state.exaggerate) return state.exaggerate;
  return cached('exaggeration:' + state.magnify, computeExaggeration);
}
function computeExaggeration() {
  const r = state.result, mesh = state.resultMesh, a = r.standard.u, b = r.diagonal.u; let gap = 0;
  for (let e = 0; e < r.count; e++) gap = Math.max(gap, Math.hypot(b[3 * e] - a[3 * e], b[3 * e + 1] - a[3 * e + 1]));
  const raw = gap ? .03 * mesh.h * Math.max(mesh.nx, mesh.ny) / (gap * autoMagnification() * state.magnify) : 1;
  return [1, 2, 5, 10, 20, 50].reduce((best, v) => v <= raw ? v : best, 1);
}
function rmsDifference(modelKey) { return cached('rms:' + modelKey, () => computeRms(modelKey)); }
function computeRms(modelKey) {
  const r = state.result; if (!r.fem) return NaN;
  const u = r[modelKey].u, c = r.fem.centre; let top = 0, bottom = 0;
  for (let e = 0; e < r.count; e++) { top += (u[3 * e] - c[3 * e]) ** 2 + (u[3 * e + 1] - c[3 * e + 1]) ** 2; bottom += c[3 * e] ** 2 + c[3 * e + 1] ** 2; }
  return bottom ? 100 * Math.sqrt(top / bottom) : NaN;
}
function renderResults() {
  const r = state.result, pair = $('#result-pair'), empty = $('#result-empty');
  const show = !!(r && r.loaded);
  updateResultActions();
  $$('.result-pane').forEach(p => { p.hidden = !show || (p.dataset.model === 'diff') !== (state.mode !== 'side'); });
  empty.hidden = show;
  $('.legend-row').hidden = !show; $('.playbar').style.visibility = show ? 'visible' : 'hidden';
  if (!show) {
    const problem = state.solveError;
    $('#result-empty-text').textContent = problem && problem.code !== 'empty' ? problem.message
      : r && !r.loaded ? '하중이 없습니다. ‘분포하중’이나 ‘집중하중’ 도구로 하중을 지정하면 변형을 보여 줍니다.'
      : !$('#solve-now').hidden ? '현재 모델의 결과를 보려면 ‘해석 실행’을 누르세요.'
      : $('#solve-status').classList.contains('busy') ? '현재 모델의 해석 결과를 계산하고 있습니다.'
      : '형상을 그리고 지점과 하중을 지정하면 바로 계산합니다.';
    $('#profile-tooltip').hidden = true;
    $('#numbers-wrap').textContent = ''; $('#numbers-note').textContent = '결과가 생기면 여기에 수치를 비교합니다.'; $('#probe-pill').textContent = '요소 선택 안 됨';
    renderStudy(); drawProfile($('#profile-chart'), null); drawResponse($('#response-chart'), null); $('#response-legend').textContent = ''; $('#profile-legend').textContent = ''; $('#profile-note').textContent = '결과 그림에서 요소를 누르면 그 요소를 지나는 단면을 그립니다.';
    return;
  }
  const mesh = state.resultMesh, q = quantityOf(state.quantity);
  // Wide bodies get one pane above the other.
  pair.classList.toggle('stacked', state.mode === 'side' && mesh.nx > 2.1 * mesh.ny);
  pair.classList.toggle('single', state.mode !== 'side');
  $('#mag').disabled = state.mode === 'diff'; for (const id of ['#ghost', '#reactions']) $(id).disabled = state.mode !== 'side';
  $('#exaggerate-field').hidden = state.mode !== 'overlay';
  if (state.probe < 0) {            // start at the element that moves most
    const values = field('diagonal', 'umag'); let best = 0;
    for (let e = 1; e < r.count; e++) if (values[e] > values[best]) best = e;
    state.probe = best;
  }
  const option = $('#quantity option[value="dq4"]'); if (option) option.disabled = !r.fem;
  if (!r.fem && state.quantity === 'dq4') { state.quantity = 'umag'; $('#quantity').value = 'umag'; return renderResults(); }

  const auto = autoMagnification();
  $('#mag-output').textContent = times(auto * state.magnify) + (state.magnify === 1 ? ' 자동' : '');
  $('#progress-output').textContent = Math.round(100 * state.progress) + '%';
  paintResults();

  // Legend and pane values.
  const diff = state.mode === 'diff', kind = colorKind(q, state.mode);
  const limit = diff ? limitOf([difference(q.key)], q.robust) : limitOf([field('standard', q.key), field('diagonal', q.key)], q.robust);
  const overlay = state.mode === 'overlay';
  $('#legend-title').textContent = overlay ? '겹쳐 보기' : (diff ? (q.key === 'umag' ? '변위 차이 |Δu|' : q.short + ' 차이') : q.short) + ` [${q.unit}]`;
  $('#legend-bar').style.background = kind === 'seq' ? SEQ_GRADIENT : DIV_GRADIENT;
  for (const id of ['#legend-bar', '#legend-min', '#legend-max']) $(id).hidden = overlay;
  $('#overlay-key').hidden = !overlay;
  $('#legend-min').textContent = kind === 'seq' ? '0' : sig(-limit, 3);
  $('#legend-max').textContent = (kind === 'seq' ? '' : '+') + sig(limit, 3);
  const k = overlay ? exaggeration() : 1;
  if (overlay) { $('#exaggerate-output').textContent = '×' + k + (state.exaggerate ? '' : ' 자동'); $('#exaggerate').value = [1, 2, 5, 10, 20, 50].indexOf(k); }
  $('#legend-note').textContent = overlay ? (k > 1 ? `두 윤곽의 차이를 ${k}배로 키워 그렸습니다. 실제 차이는 ‘차이 과장’을 ×1로 두면 보입니다.` : '두 윤곽을 실제 차이 그대로 그렸습니다.')
    : (diff ? '대각 스프링 AEM에서 표준 AEM을 뺀 값입니다. ' : '두 그림의 색 범위와 확대 배율은 같습니다. ') +
      (q.robust ? '색 범위는 하중 100%에서 절댓값의 98% 분위수를 기준으로 고정합니다.' : '색 범위는 하중 100%를 기준으로 고정합니다.');
  $('#diff-title').textContent = overlay ? '두 모델 겹쳐 보기' : '대각 스프링 AEM − 표준 AEM';
  $('#diff-note').textContent = overlay ? '점선 = 표준 AEM, 실선 = 대각 스프링 AEM' : '변형 전 형상 위에 차이만 표시';
  liveNumbers();
}
function renderNumbers() {
  const r = state.result, mesh = state.resultMesh, e = state.probe, p = state.progress, hasFem = !!r.fem;
  const cols = ['standard', 'diagonal', 'fem'];
  const cell = (value, digits = 4) => `<td>${Number.isFinite(value) ? sig(value, digits) : '–'}</td>`;
  const row = (label, unit, values, digits) => `<tr><td>${label}${unit ? ` <small>[${unit}]</small>` : ''}</td>${values.map(v => cell(v, digits)).join('')}</tr>`;
  const peak = (key) => limitOf([field(key, 'umag')], false) * p;
  const rms = {standard: rmsDifference('standard'), diagonal: rmsDifference('diagonal')};
  const better = Number.isFinite(rms.standard) && Number.isFinite(rms.diagonal) ? (rms.standard < rms.diagonal ? 0 : 1) : -1;
  // Sums that are zero up to rounding (1e-9 of the applied load) are shown as 0.
  const floor = 1e-9 * Math.max(Math.abs(r.totals.fx), Math.abs(r.totals.fy), 1);
  const sums = (name) => cols.map(key => { const s = key === 'fem' ? r.fem && r.fem.reactionSum : r[key].reactionSum; return s ? (Math.abs(s[name]) < floor ? 0 : s[name] * p / 1e3) : NaN; });
  let html = `<table><thead><tr><th scope="col">항목</th><th scope="col"><span class="model-swatch standard"></span>표준 AEM</th><th scope="col"><span class="model-swatch diagonal"></span>대각 스프링 AEM</th><th scope="col">Q4 기준</th></tr></thead><tbody>`;
  html += `<tr class="group"><td colspan="4">모델 전체</td></tr>`;
  html += row('최대 변위', 'mm', [peak('standard'), peak('diagonal'), hasFem ? peak('fem') : NaN]);
  html += `<tr><td>Q4 기준과의 변위 차이 <small>[%]</small></td>${['standard', 'diagonal'].map((key, k) => `<td${k === better ? ' class="better"' : ''}>${Number.isFinite(rms[key]) ? sig(rms[key], 3) : '–'}</td>`).join('')}<td>–</td></tr>`;
  html += row('지점 반력 합 ΣRx', 'kN', sums('rx'), 5) + row('지점 반력 합 ΣRy', 'kN', sums('ry'), 5);
  // Mean strain of the whole body and the ratio that shows the Poisson effect.
  const strain = cols.map(key => key === 'fem' ? r.fem && r.fem.meanStrain : r[key].meanStrain), top = Math.max(...strain.filter(Boolean).flatMap(v => [Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])]), 1e-300);
  const mean = (k) => strain.map(v => v ? (Math.abs(v[k]) < 1e-9 * top ? 0 : v[k] * 1e6 * p) : NaN);
  // Rounding noise is measured against the largest of the three, so that a body in pure shear shows no stretching.
  html += row('평균 변형률 εx', '10⁻⁶', mean(0)) + row('평균 변형률 εy', '10⁻⁶', mean(1)) + row('평균 전단 변형률 γxy', '10⁻⁶', mean(2));
  const ratio = strain.map(v => { if (!v) return NaN; const [major, minor] = Math.abs(v[0]) >= Math.abs(v[1]) ? [v[0], v[1]] : [v[1], v[0]]; return Math.abs(major) > 1e-9 * top ? (Math.abs(minor) < 1e-9 * top ? 0 : -minor / major) : NaN; });
  html += `<tr><td>횡·축 변형률 비 <small>[−작은 쪽/큰 쪽]</small></td>${ratio.map(v => `<td class="better">${Number.isFinite(v) ? sig(v, 3) : '–'}</td>`).join('')}</tr>`;
  if (e >= 0) {
    const x = centreX(mesh, e), y = centreY(mesh, e);
    html += `<tr class="group"><td colspan="4">선택한 요소 · 중심 (${trim(x, 4)}, ${trim(y, 4)}) m</td></tr>`;
    // Values that are zero up to rounding (1e-9 of the largest value in the model) are shown as 0.
    const at = (quantity) => {
      const scale = limitOf(cols.filter(model => model !== 'fem' || hasFem).map(model => field(model, quantity)), false);
      return cols.map(model => model === 'fem' && !hasFem ? NaN : Math.abs(field(model, quantity)[e]) < 1e-9 * scale ? 0 : field(model, quantity)[e] * p);
    };
    html += row('가로 변위 ux', 'mm', at('ux')) + row('세로 변위 uy', 'mm', at('uy'));
    const turnFloor = 1e-9 * limitOf([field('standard', 'umag'), field('diagonal', 'umag')], false) / 1e3 / mesh.h, turn = (v) => Math.abs(v) < turnFloor ? 0 : v * 1e3 * p;
    html += row('회전 θ', '10⁻³ rad', [turn(r.standard.u[3 * e + 2]), turn(r.diagonal.u[3 * e + 2]), hasFem ? turn(r.fem.centre[3 * e + 2]) : NaN]);
    html += row('응력 σx', 'MPa', at('sxx')) + row('응력 σy', 'MPa', at('syy')) + row('응력 τxy', 'MPa', at('txy'));
    html += row('von Mises 응력 σvm', 'MPa', at('vm')) + row('주응력 σ1', 'MPa', at('s1')) + row('주응력 σ2', 'MPa', at('s2'));
    $('#probe-pill').textContent = `요소 (${trim(x, 3)}, ${trim(y, 3)}) m`;
  }
  html += '</tbody></table>';
  $('#numbers-wrap').innerHTML = html;
  const t = r.totals;
  $('#numbers-note').textContent = `외력 합 ΣFx ${sig(Math.abs(t.fx) < floor ? 0 : t.fx * p / 1e3, 5)} kN, ΣFy ${sig(Math.abs(t.fy) < floor ? 0 : t.fy * p / 1e3, 5)} kN · 요소 ${count(r.count)}개 · 하중 ${Math.round(100 * p)}% 기준`
    + ` · ‘횡·축 변형률 비’는 몸체 전체가 한쪽으로 늘 때 직각 방향으로 줄어든 비율입니다. 한 방향으로만 당기는 모델에서는 포아송비(지금 ${state.resultModel.material.nu.toFixed(2)})와 같아야 하며, 표준 AEM은 0에 가깝게 나옵니다.`
    + (hasFem ? ' · ‘변위 차이’는 모든 요소 중심에서 Q4 변위와의 차이를 제곱평균한 값입니다. 작을수록 Q4에 가깝습니다.' : ' · 이 지점 조건은 Q4 절점으로 옮길 수 없어 Q4 기준이 없습니다.');
}
// ---------------------------------------------------------------- mesh convergence
// The same model on coarser and on finer meshes than the one on screen. One
// worker solves them one after the other and sends back a summary of each.
// Finer meshes halve the element (twice, while the model stays under
// STUDY_ELEMENTS), which always keeps the outline.
// Coarser elements are whole multiples of the present one wherever such a
// multiple still fits the body (its extent and its place on the lattice), so
// that the outline stays where it is. A body that no multiple fits gets element
// sizes that grow by the square root of two; its outline then shifts a little
// from mesh to mesh.
const STUDY_MEASURES = [
  {key: 'peak', label: '최대 변위', unit: 'mm', value: (s) => s.peak * 1e3},
  {key: 'point', label: '선택한 요소 자리의 변위', unit: 'mm', value: (s) => s.point ? Math.hypot(s.point[0], s.point[1]) * 1e3 : NaN},
  {key: 'work', label: '외력이 한 일 (변형 에너지)', unit: 'J', value: (s) => s.work},
  {key: 'ratio', label: '횡·축 변형률 비', unit: '', value: (s) => strainRatio(s.meanStrain)}
];
// Minus the smaller over the larger of the two mean strains; no number when the body is not stretched (shear, bending).
function strainRatio(v) {
  const top = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])), [major, minor] = Math.abs(v[0]) >= Math.abs(v[1]) ? [v[0], v[1]] : [v[1], v[0]];
  return Math.abs(major) > 1e-6 * top ? (Math.abs(minor) < 1e-9 * top ? 0 : -minor / major) : NaN;
}
let studyWorker = null, studyId = 0;
const STUDY_ELEMENTS = 80000;
// Centre of the selected element (the one that moves most until the user picks another).
const probePoint = () => state.probe >= 0 && state.resultMesh ? [centreX(state.resultMesh, state.probe), centreY(state.resultMesh, state.probe)] : null;
function clearStudy() {
  studyId++;
  if (studyWorker) { studyWorker.terminate(); studyWorker = null; }
  state.study = null; renderStudy();
}
function runStudy() {
  const r = state.result, mesh = state.resultMesh;
  if (state.resultStale) return;
  if (!r || !r.loaded) { toast('먼저 지점과 하중을 지정해 결과를 만든 뒤에 누르세요.'); return; }
  clearStudy();
  const full = Math.max(mesh.nx, mesh.ny), small = Math.min(mesh.nx, mesh.ny);
  const gcd = (a, b) => b ? gcd(b, a % b) : Math.abs(a), fit = [mesh.nx, mesh.ny, mesh.i0, mesh.j0].reduce(gcd);
  let sizes = [];
  for (let m = 2; m <= fit; m++) if (fit % m === 0 && full / m >= 6 && small / m >= 2) sizes.unshift(full / m);
  const exact = sizes.length > 0;
  if (sizes.length > 4) sizes = [0, 1, 2, 3].map(k => sizes[Math.round(k * (sizes.length - 1) / 3)]);            // spread over the range
  if (!exact) for (let k = 5; k >= 1; k--) { const n = Math.round(full * Math.pow(2, -k / 2)); if (n >= 4 && n < full && !sizes.includes(n)) sizes.push(n); }
  const finer = [2, 4].filter(m => mesh.count * m * m <= STUDY_ELEMENTS).map(m => full * m);
  sizes = sizes.concat(finer);
  if (!sizes.length) { toast('이 모델로는 다른 격자를 만들 수 없습니다. 분할 수를 바꿔 보세요.'); return; }
  const point = probePoint(), id = studyId;
  const study = state.study = {levels: sizes.map(n => ({n, summary: null, failed: false})), point, waiting: sizes.length, exact};
  study.levels.push({n: full, summary: summarise(mesh, r, point), failed: false, current: true}); study.levels.sort((a, b) => a.n - b.n);
  const order = study.levels.filter(level => !level.current);          // coarse to fine, so that the quick ones show first
  let worker;
  try { worker = studyWorker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'}); }
  catch { worker = null; }
  const model = state.resultModel, step = (k, data) => {
    if (id !== studyId) return;
    const level = order[k];
    if (data && data.ok && data.summary.loaded) level.summary = data.summary; else level.failed = true;
    study.waiting--; renderStudy();
    if (k + 1 < sizes.length) send(k + 1);
    else if (studyWorker) { studyWorker.terminate(); studyWorker = null; }
  };
  const send = (k) => {
    const coarse = {...model, mesh: {...model.mesh, h: mesh.h * full / order[k].n}};
    if (worker) { worker.onmessage = ({data}) => { if (data.progress === undefined) step(k, data); }; worker.onerror = () => step(k, null); worker.postMessage({id: k, model: coarse, study: {point}}); }
    else setTimeout(() => { try { const run = analyse(coarse); step(k, {ok: true, summary: {...summarise(run.mesh, run, point), loaded: run.loaded}}); } catch { step(k, null); } }, 0);
  };
  renderStudy(); send(0);
}
function renderStudy() {
  const study = state.study, button = $('#study-run'), chart = $('#study-chart'), table = $('#study-table'), note = $('#study-note');
  const ready = !!(state.result && state.result.loaded && !state.resultStale);
  button.disabled = !ready || !!(study && study.waiting); button.textContent = study && study.waiting ? `계산 중… ${study.levels.length - 1 - study.waiting}/${study.levels.length - 1}` : study ? '다시 계산' : '수렴 계산';
  const base = '지금 모델을 더 거친 격자와 더 촘촘한 격자로 다시 풀어, 요소를 줄일수록 값이 어디로 모이는지 보여 줍니다.';
  if (!study) { drawConvergence(chart, null); table.textContent = ''; note.textContent = ready ? base : '결과가 생기면 격자 수렴을 계산할 수 있습니다.'; return; }
  const measure = STUDY_MEASURES.find(m => m.key === state.studyMeasure), done = study.levels.filter(level => level.summary);
  const here = probePoint(), stale = measure.key === 'point' && (!study.point || !here || study.point[0] !== here[0] || study.point[1] !== here[1]);
  const names = {standard: '표준 AEM', diagonal: '대각 스프링 AEM', fem: 'Q4 기준'};
  const valueOf = (level, key) => level.summary && level.summary[key] && !stale ? measure.value(level.summary[key]) : NaN;
  const series = ['standard', 'diagonal', 'fem'].map(key => ({name: names[key], color: MODEL_COLORS[key], dashed: key === 'fem', marker: key === 'standard' ? 'square' : 'dot', points: done.map(level => [level.n, valueOf(level, key)])}));
  const nu = state.resultModel.material.nu, shown = series.some(s => s.points.some(p => Number.isFinite(p[1])));
  drawConvergence(chart, {series, unit: measure.unit, label: measure.label, mark: study.levels.find(level => level.current).n, target: measure.key === 'ratio' && shown ? {value: nu, name: `포아송비 ${nu}`} : null});
  const cell = (v) => `<td>${Number.isFinite(v) ? sig(v, 5) : '–'}</td>`;
  table.innerHTML = `<table><thead><tr><th scope="col">긴 변의 요소 수</th><th scope="col">요소 개수</th><th scope="col">표준 AEM</th><th scope="col">대각 스프링 AEM</th><th scope="col">Q4 기준</th></tr></thead><tbody>`
    + study.levels.map(level => `<tr${level.current ? ' class="current"' : ''}><td>${level.n}${level.current ? ' <small>지금</small>' : ''}</td><td>${level.summary ? count(level.summary.count) : level.failed ? '풀 수 없음' : '…'}</td>${['standard', 'diagonal', 'fem'].map(key => cell(valueOf(level, key))).join('')}</tr>`).join('') + '</tbody></table>';
  note.textContent = (stale ? '요소를 고른 뒤 ‘다시 계산’을 누르면 그 자리의 변위를 격자마다 구합니다. ' : '')
    + `${measure.label}${measure.unit ? ` [${measure.unit}]` : ''}, 하중 100% 기준. ` + base
    + (study.exact ? ' 거친 격자의 요소는 지금 요소의 정수배 크기라 몸체의 바깥 윤곽이 그대로입니다. 그 크기에 맞지 않는 구멍과 곡선은 가장 가까운 격자로 옮겨집니다.' : ' 이 형상에는 요소의 정수배 크기가 맞지 않아 격자마다 윤곽이 조금씩 달라지고, 그만큼 값이 흔들릴 수 있습니다. 분할 수를 짝수나 10의 배수로 두면 윤곽이 유지됩니다.')
    + (study.levels.some(level => level.failed) ? ' ‘풀 수 없음’은 그 격자에서 형상이 끊기거나 지점·하중이 걸릴 변이 사라진 경우입니다.' : '');
}

// ---------------------------------------------------------------- export
function download(parts, type, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(parts, {type})); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
// Every element at full load: position, then displacement, rotation and stress of each solution.
function exportTable() {
  if (state.resultStale) return;
  const r = state.result, mesh = state.resultMesh; if (!r) { toast('계산 결과가 있어야 저장할 수 있습니다.'); return; }
  const models = [['standard', 'std'], ['diagonal', 'diag']].concat(r.fem ? [['fem', 'q4']] : []);
  const m = state.resultModel.material, g = (v) => Number.isFinite(v) ? String(+v.toPrecision(7)) : '';
  const head = ['element', 'x_m', 'y_m'];
  for (const [, tag] of models) head.push(`${tag}_ux_mm`, `${tag}_uy_mm`, `${tag}_rot_mrad`, `${tag}_sx_MPa`, `${tag}_sy_MPa`, `${tag}_txy_MPa`, `${tag}_vm_MPa`);
  // A leading byte order mark lets Excel read the Korean comment lines.
  const parts = ['\uFEFF', `# AEM Studio 형상 모델러 · 요소별 결과 (하중 100%)\n`,
    `# E = ${m.E} GPa, nu = ${m.nu}, t = ${m.t} m, h = ${mesh.h} m, 요소 ${r.count}개 · std = 표준 AEM, diag = 대각 스프링 AEM${r.fem ? ', q4 = Q4 기준(요소 중심값)' : ''}\n`,
    `# 외력 합 Fx = ${g(r.totals.fx / 1e3)} kN, Fy = ${g(r.totals.fy / 1e3)} kN\n`, head.join(',') + '\n'];
  const sources = models.map(([key]) => ({u: key === 'fem' ? r.fem.centre : r[key].u, stress: key === 'fem' ? r.fem.stress : r[key].stress}));
  let lines = [];
  for (let e = 0; e < r.count; e++) {
    const row = [e + 1, g(centreX(mesh, e)), g(centreY(mesh, e))];
    for (const {u, stress} of sources) {
      const sx = stress[3 * e], sy = stress[3 * e + 1], t = stress[3 * e + 2];
      row.push(g(u[3 * e] * 1e3), g(u[3 * e + 1] * 1e3), g(u[3 * e + 2] * 1e3), g(sx / 1e6), g(sy / 1e6), g(t / 1e6), g(Math.sqrt(sx * sx - sx * sy + sy * sy + 3 * t * t) / 1e6));
    }
    lines.push(row.join(','));
    if (lines.length === 20000) { parts.push(lines.join('\n') + '\n'); lines = []; }
  }
  if (lines.length) parts.push(lines.join('\n') + '\n');
  download(parts, 'text/csv;charset=utf-8', 'aem-results.csv');
  toast(`요소 ${count(r.count)}개의 결과를 aem-results.csv로 저장했습니다.`);
}
// The result pictures as they are on screen, with their headings and the colour scale, in one image.
function exportPicture() {
  if (state.resultStale) return;
  const panes = [...document.querySelectorAll('.result-pane:not([hidden])')].filter(pane => pane.querySelector('canvas').width > 0);
  if (!state.result || !panes.length) { toast('계산 결과가 있어야 저장할 수 있습니다.'); return; }
  const k = panes[0].querySelector('canvas').width / panes[0].querySelector('canvas').clientWidth || 1;      // device pixels per CSS pixel
  const pad = 20 * k, gap = 14 * k, top = 54 * k, cap = 34 * k, foot = 52 * k, font = '"DM Sans", "Noto Sans KR", "Malgun Gothic", sans-serif';
  const shots = panes.map(pane => pane.querySelector('canvas'));
  const width = 2 * pad + shots.reduce((sum, c) => sum + c.width, 0) + gap * (shots.length - 1), tall = Math.max(...shots.map(c => c.height));
  const sheet = document.createElement('canvas'); sheet.width = width; sheet.height = top + cap + tall + foot;
  const ctx = sheet.getContext('2d'), write = (text, x, y, size, weight = 500, color = '#151515', align = 'left') => {
    ctx.font = `${weight} ${size * k}px ${font}`; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y);
  };
  ctx.fillStyle = '#fafaf7'; ctx.fillRect(0, 0, sheet.width, sheet.height);
  const m = state.resultModel.material;
  write('AEM Studio · 두 모델 비교', pad, 20 * k, 15, 700);
  write(`요소 ${count(state.result.count)}개 · h = ${trim(state.resultMesh.h, 5)} m · E = ${m.E} GPa · ν = ${m.nu} · t = ${m.t} m · 하중 ${Math.round(100 * state.progress)}% · 변형 확대 ${$('#mag-output').textContent.replace(' 자동', '')}`, pad, 41 * k, 11.5, 500, '#555');
  let x = pad;
  for (const pane of panes) {
    const shot = pane.querySelector('canvas'), name = pane.querySelector('strong').textContent, value = pane.querySelector('.pane-value').textContent;
    const swatch = pane.dataset.model === 'standard' ? '#698b98' : pane.dataset.model === 'diagonal' ? '#288177' : '#151515';
    ctx.fillStyle = swatch; ctx.fillRect(x, top + cap / 2 - 5 * k, 10 * k, 10 * k);
    write(name, x + 17 * k, top + cap / 2, 13, 700); write(value, x + shot.width, top + cap / 2, 12, 600, '#151515', 'right');
    ctx.drawImage(shot, x, top + cap);
    ctx.strokeStyle = '#d9d9d2'; ctx.lineWidth = k; ctx.strokeRect(x + k / 2, top + cap + k / 2, shot.width - k, shot.height - k);
    x += shot.width + gap;
  }
  // Colour scale, as under the pictures on the page.
  const y = top + cap + tall + 22 * k, title = $('#legend-title').textContent;
  write(title, pad, y, 12, 700);
  if (!$('#legend-bar').hidden) {
    ctx.font = `700 ${12 * k}px ${font}`; let at = pad + ctx.measureText(title).width + 14 * k;
    const low = $('#legend-min').textContent, high = $('#legend-max').textContent;
    const seq = colorKind(quantityOf(state.quantity), state.mode) === 'seq';
    write(low, at, y, 11.5, 500, '#555'); ctx.font = `500 ${11.5 * k}px ${font}`; at += ctx.measureText(low).width + 8 * k;
    const ramp = ctx.createLinearGradient(at, 0, at + 170 * k, 0);
    if (seq) { ramp.addColorStop(0, SEQ_LUT[0]); ramp.addColorStop(1, SEQ_LUT[SEQ_LUT.length - 1]); }
    else { ramp.addColorStop(0, DIV_LUT[0]); ramp.addColorStop(.5, DIV_LUT[(DIV_LUT.length - 1) / 2]); ramp.addColorStop(1, DIV_LUT[DIV_LUT.length - 1]); }
    ctx.fillStyle = ramp; ctx.fillRect(at, y - 5 * k, 170 * k, 10 * k);
    write(high, at + 178 * k, y, 11.5, 500, '#555');
  }
  write($('#legend-note').textContent.slice(0, 150), pad, y + 20 * k, 10.5, 500, '#666');
  sheet.toBlob((blob) => { if (blob) { download([blob], 'image/png', 'aem-results.png'); toast('결과 그림을 aem-results.png로 저장했습니다.'); } }, 'image/png');
}
function renderProfile() {
  const r = state.result, mesh = state.resultMesh, e = state.probe, q = quantityOf(state.quantity), p = state.progress;
  const legend = $('#profile-legend'); legend.textContent = '';
  if (e < 0) { drawProfile($('#profile-chart'), null); return; }
  const alongX = state.cut === 'x', a = mesh.ci[e], b = mesh.cj[e], length = alongX ? mesh.nx : mesh.ny;
  const cells = [];
  for (let k = 0; k < length; k++) cells.push(alongX ? mesh.idOf[b * mesh.nx + k] : mesh.idOf[k * mesh.nx + a]);
  const position = (k) => ((alongX ? mesh.i0 : mesh.j0) + k + .5) * mesh.h;
  const models = [['standard', '표준 AEM', false], ['diagonal', '대각 스프링 AEM', false]];
  if (r.fem && q.key !== 'dq4') models.push(['fem', 'Q4 기준', true]);
  const series = models.map(([key, name, dashed]) => ({key, name, dashed, color: MODEL_COLORS[key], marker: key === 'standard' ? 'square' : 'dot',
    points: cells.map((id, k) => id < 0 ? null : [position(k), field(key, q.key)[id]])}));
  for (const s of series) {
    const item = document.createElement('span'); item.className = 'legend-item';
    const keyEl = document.createElement('i'); keyEl.className = 'legend-key' + (s.dashed ? ' dashed' : ' ' + s.marker); keyEl.style.borderColor = s.color; keyEl.style.color = s.color;
    item.append(keyEl, s.name); legend.append(item);
  }
  const fixed = alongX ? `y = ${trim(centreY(mesh, e), 4)} m` : `x = ${trim(centreX(mesh, e), 4)} m`;
  $('#profile-title').textContent = `단면 분포 · ${q.short}`;
  $('#profile-note').textContent = `선택한 요소를 지나는 ${alongX ? '가로' : '세로'} 단면(${fixed})의 요소 중심 값입니다. 개구부에서는 선이 끊깁니다.`;
  drawProfile($('#profile-chart'), {series, unit: q.unit, label: q.short, axis: alongX ? 'x [m]' : 'y [m]', mark: alongX ? centreX(mesh, e) : centreY(mesh, e), tooltip: $('#profile-tooltip'), wrap: $('#profile-wrap'), progress: p});
}
// Load against the chosen result at the selected element, drawn up to the current load.
function renderResponse() {
  const r = state.result, e = state.probe, q = quantityOf(state.quantity), p = state.progress, legend = $('#response-legend');
  legend.textContent = '';
  if (e < 0) { drawResponse($('#response-chart'), null); return; }
  const models = [['standard', '표준 AEM', false], ['diagonal', '대각 스프링 AEM', false]];
  if (r.fem && q.key !== 'dq4') models.push(['fem', 'Q4 기준', true]);
  // Values that are zero up to rounding (1e-9 of the largest value in the model) are shown as 0.
  const floor = 1e-9 * limitOf(models.map(([key]) => field(key, q.key)), false);
  const series = models.map(([key, name, dashed]) => { const v = field(key, q.key)[e]; return {name, dashed, color: MODEL_COLORS[key], marker: key === 'standard' ? 'square' : 'dot', value: Math.abs(v) < floor ? 0 : v}; });
  for (const s of series) {
    const item = document.createElement('span'); item.className = 'legend-item';
    const keyEl = document.createElement('i'); keyEl.className = 'legend-key' + (s.dashed ? ' dashed' : ' ' + s.marker); keyEl.style.borderColor = s.color; keyEl.style.color = s.color;
    const value = document.createElement('strong'); value.textContent = ' ' + sig(s.value * p) + ' ' + q.unit;
    item.append(keyEl, s.name, value); legend.append(item);
  }
  $('#response-title').textContent = `하중–응답 · ${q.short}`;
  drawResponse($('#response-chart'), {series, unit: q.unit, label: q.short, progress: p});
}

// ---------------------------------------------------------------- play
let playing = 0;
function play() {
  cancelAnimationFrame(playing);
  if (!state.result || !state.result.loaded || state.resultStale) return;
  const started = performance.now(), duration = 2400;
  const frame = (now) => {
    const t = Math.min(1, (now - started) / duration), eased = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    setProgress(eased, t === 1);
    if (t < 1) playing = requestAnimationFrame(frame);
  };
  playing = requestAnimationFrame(frame);
}
function setProgress(value, full) {
  state.progress = value; $('#progress').value = Math.round(100 * value); $('#progress-output').textContent = Math.round(100 * value) + '%';
  if (full) renderResults(); else { paintResults(); liveNumbers(); }
}
// While the load plays: the pictures every frame, the table and the charts with them.
function liveNumbers() {
  const peak = (key) => limitOf([field(key, 'umag')], false);
  $('#value-standard').textContent = `최대 변위 ${sig(peak('standard') * state.progress)} mm`;
  $('#value-diagonal').textContent = `최대 변위 ${sig(peak('diagonal') * state.progress)} mm`;
  if (state.mode === 'diff') {
    const q = quantityOf(state.quantity);
    $('#value-diff').textContent = `가장 큰 차이 ${sig(limitOf([difference(q.key)], false) * state.progress)} ${q.unit}`;
  } else if (state.mode === 'overlay') {
    $('#value-diff').textContent = `두 윤곽의 가장 큰 차이 ${sig(limitOf([difference('umag')], false) * state.progress)} mm`;
  }
  renderNumbers(); renderProfile(); renderResponse();
}

// ---------------------------------------------------------------- wiring
function bindResults() {
  const selectEl = $('#quantity');
  for (const q of QUANTITIES) { const o = document.createElement('option'); o.value = q.key; o.textContent = q.label; selectEl.append(o); }
  selectEl.value = state.quantity;
  selectEl.addEventListener('change', () => { state.quantity = selectEl.value; renderResults(); });
  $$('#view-mode button').forEach(b => b.addEventListener('click', () => { state.mode = b.dataset.mode; $$('#view-mode button').forEach(o => o.classList.toggle('active', o === b)); renderResults(); }));
  $$('#cut-mode button').forEach(b => b.addEventListener('click', () => { state.cut = b.dataset.cut; $$('#cut-mode button').forEach(o => o.classList.toggle('active', o === b)); paintResults(); renderProfile(); }));
  $('#view-mode [data-mode="side"]').classList.add('active'); $('#cut-mode [data-cut="x"]').classList.add('active');
  $('#play').addEventListener('click', play);
  $('#solve-now').addEventListener('click', () => requestSolve(true));
  $('#progress').addEventListener('input', (event) => { cancelAnimationFrame(playing); setProgress(event.target.value / 100, false); });
  $('#exaggerate').addEventListener('input', (event) => { state.exaggerate = [1, 2, 5, 10, 20, 50][+event.target.value] || 1; renderResults(); });
  $('#exaggerate').addEventListener('dblclick', () => { state.exaggerate = 0; renderResults(); });
  $('#progress').addEventListener('change', () => renderResults());
  $('#mag').addEventListener('input', (event) => { state.magnify = event.target.value / 100; $('#mag-output').textContent = times(autoMagnification() * state.magnify) + (state.magnify === 1 ? ' 자동' : ''); paintResults(); });
  $('#mag').addEventListener('dblclick', () => { state.magnify = 1; $('#mag').value = 100; renderResults(); });
  $('#ghost').addEventListener('change', (event) => { state.ghost = event.target.checked; paintResults(); });
  $('#reactions').addEventListener('change', (event) => { state.reactions = event.target.checked; paintResults(); });
  for (const key of ['standard', 'diagonal', 'diff']) {
    $('#canvas-' + key).addEventListener('click', (event) => {
      const target = hits[key]; if (!target) return;
      const e = target.hit(event.clientX, event.clientY);
      if (e >= 0) { setProbe(e); renderResults(); }
    });
    $('#canvas-' + key).addEventListener('keydown', (event) => {        // arrow keys walk the selection
      const step = {ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1]}[event.key], mesh = state.resultMesh;
      if (!step || !mesh || state.probe < 0) return;
      const a = mesh.ci[state.probe] + step[0], b = mesh.cj[state.probe] + step[1];
      const next = a < 0 || b < 0 || a >= mesh.nx || b >= mesh.ny ? -1 : mesh.idOf[b * mesh.nx + a];
      if (next >= 0) { setProbe(next); renderResults(); }
      event.preventDefault();
    });
  }
}
// An empty model: the default material and element size, nothing drawn.
function blankModel() {
  const blank = templateModel('wall'); blank.shapes = []; blank.supports = []; blank.loads = []; blank.name = ''; blank.mesh.h = 0.1;
  return blank;
}
// A letter key picks a tool. CAD's two-letter names work too: C then O is
// copy, M then I is mirror, R then O is rotate (M alone is move).
let lastKey = '', lastKeyTime = 0;
function toolKey(key) {
  const now = performance.now(), pair = now - lastKeyTime < 900 ? lastKey + key : '';
  lastKey = key; lastKeyTime = now;
  if (pair === 'co' || pair === 'mi' || pair === 'ro') { setTool({co: 'copy', mi: 'mirror', ro: 'rotate'}[pair]); return true; }
  const tool = {v: 'select', e: 'erase', m: 'move', l: 'line', a: 'arc', r: 'rect', c: 'circle', s: 'support', d: 'load', f: 'pload'}[key];
  if (tool) setTool(tool);
  return !!tool;
}
function bindPage() {
  const strip = $('#templates');
  const fresh = document.createElement('button'); fresh.type = 'button'; fresh.className = 'new-model'; fresh.textContent = '＋ 새 모델';
  const freshNote = document.createElement('small'); freshNote.textContent = '빈 화면에서 그리기'; fresh.append(freshNote);
  fresh.addEventListener('click', () => {
    loadModel(blankModel(), null); setTool('line'); $('#editor').focus({preventScroll: true}); $('#editor').scrollIntoView({block: 'nearest'});
  });
  strip.append(fresh);
  for (const t of TEMPLATES) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.key = t.key; b.textContent = t.name;
    const small = document.createElement('small'); small.textContent = t.note; b.append(small);
    b.addEventListener('click', () => loadModel(templateModel(t.key), t.key));
    strip.append(b);
  }
  $$('[data-tool]').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $$('[data-toggle]').forEach(b => b.addEventListener('click', () => setToggle(b.dataset.toggle, !state[b.dataset.toggle])));
  $('#fit-view').addEventListener('click', fitView);
  $('#undo').addEventListener('click', () => applyHistory(state.undo, state.redo));
  $('#redo').addEventListener('click', () => applyHistory(state.redo, state.undo));
  $('#clear-model').addEventListener('click', () => { state.model.shapes = []; state.model.supports = []; state.model.loads = []; state.selection = null; state.templateKey = null; $$('#templates button').forEach(b => b.classList.remove('selected')); changed(); setTool('rect'); });
  $('#add-rect').addEventListener('click', () => {
    const h = state.model.mesh.h; state.model.shapes.push({type: 'rect', op: 'auto', x: 0, y: 0, w: tidy(Math.max(h, 2)), h: tidy(Math.max(h, 1))});
    state.selection = {type: 'shape', index: state.model.shapes.length - 1}; changed();
  });
  $('#model-save').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.model, null, 2)], {type: 'application/json'}), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'aem-model.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $('#model-open').addEventListener('click', () => $('#model-file').click());
  $('#export-table').addEventListener('click', exportTable);
  for (const m of STUDY_MEASURES) { const o = document.createElement('option'); o.value = m.key; o.textContent = m.label; $('#study-measure').append(o); }
  $('#study-measure').addEventListener('change', (event) => { state.studyMeasure = event.target.value; renderStudy(); });
  $('#study-run').addEventListener('click', runStudy);
  $('#export-picture').addEventListener('click', exportPicture);
  $('#model-file').addEventListener('change', async (event) => {
    const file = event.target.files[0]; event.target.value = '';
    if (!file) return;
    try { loadModel(normaliseModel(JSON.parse(await file.text()))); toast(`${file.name}을(를) 열었습니다.`); }
    catch (error) { toast(error instanceof SyntaxError ? 'JSON 형식이 아닙니다. ‘모델 저장’으로 만든 파일을 열어 주세요.' : error.message); }
  });

  addEventListener('keydown', (event) => {
    const el = event.target, typing = el instanceof HTMLElement && (el.matches('input:not([type=range]):not([type=checkbox]), textarea, select') || el.isContentEditable);
    if (typing) return;
    const mod = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
    if (mod && key === 'z') { event.preventDefault(); if (event.shiftKey) applyHistory(state.redo, state.undo); else applyHistory(state.undo, state.redo); return; }
    if (mod && key === 'y') { event.preventDefault(); applyHistory(state.redo, state.undo); return; }
    if (mod && key === 'c' && state.selection && state.selection.type === 'shape' && !String(getSelection())) { state.clipboard = JSON.stringify(state.model.shapes[state.selection.index]); toast('복사했습니다. Ctrl+V로 놓을 자리를 정하세요.'); return; }
    if (mod && key === 'v' && state.clipboard) { event.preventDefault(); paste(); return; }
    if (mod || event.altKey) return;
    if (key === 'f3' || key === 'f7' || key === 'f8' || key === 'f9') { event.preventDefault(); const name = {f3: 'snapObject', f7: 'showGrid', f8: 'ortho', f9: 'snapGrid'}[key]; setToggle(name, !state[name]); return; }
    if (key === 'home') { fitView(); return; }
    if (key === 'escape') { if (state.loadEdit) { cancelLoad(); return; } if (state.draft || state.anchor || state.xform) { endCommand(); } else if (state.selection) select(null, {keepTool: true}); else if (state.tool !== 'select') setTool('select'); return; }
    if (state.draft && state.draft.type === 'poly') {
      if (key === 'enter' || key === ' ') { event.preventDefault(); outlineEnter(); return; }
      if (key === 'c') { closeOutline(); return; }
      if (key === 'backspace' || key === 'u') { event.preventDefault(); undoOutlinePoint(); return; }
    }
    if ((key === 'delete' || key === 'backspace') && state.selection && !el.matches('canvas[id^="canvas-"]')) { event.preventDefault(); removeSelection(); return; }
    if ((key === 'enter' || key === ' ') && state.loadEdit) { event.preventDefault(); finishLoad(); return; }
    if ((key === 'enter' || key === ' ') && state.xform) { event.preventDefault(); endCommand(); return; }
    if (toolKey(key)) return;
    // A number starts typed input on the command line.
    if (/^[0-9.@#-]$/.test(event.key) && !el.matches('[type=range]')) $('#command-input').focus();
  });
  // The command line: coordinates and sizes for the tool in use.
  const command = $('#command-input');
  command.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    if (key === 'enter' || key === ' ') {                 // Space is Enter, as in CAD
      event.preventDefault();
      if (!command.value.trim()) { if (state.loadEdit) finishLoad(); else if (state.draft && state.draft.type === 'poly') outlineEnter(); else if (state.xform) endCommand(); return; }
      const problem = typed(command.value);
      if (problem) toast(problem); else command.value = '';
      paintEditor(); return;
    }
    if (key === 'escape') { event.preventDefault(); if (command.value) command.value = ''; else if (state.loadEdit) cancelLoad(); else { endCommand(); $('#editor').focus({preventScroll: true}); } return; }
    if (key === 'backspace' && !command.value && state.draft && state.draft.type === 'poly') { event.preventDefault(); undoOutlinePoint(); return; }
    if ((event.ctrlKey || event.metaKey) && !command.value && (key === 'z' || key === 'y')) { event.preventDefault(); if (key === 'y' || event.shiftKey) applyHistory(state.redo, state.undo); else applyHistory(state.undo, state.redo); return; }
    if (event.ctrlKey || event.metaKey || event.altKey || key.length > 1) return;
    if (/^[0-9.,@#<-]$/.test(event.key)) return;
    if (key === 'd' && state.tool === 'circle' && state.anchor && !command.value) return;        // d = diameter
    event.preventDefault();                               // letters are tool shortcuts, not input
    if (key === 'c' && state.draft && state.draft.type === 'poly') closeOutline(); else if (key === 'u' && state.draft) undoOutlinePoint(); else toolKey(key);
  });
  let resizeTimer = 0;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { paintEditor(); paintResults(); renderProfile(); if (state.result && state.result.loaded) renderResponse(); }, 80); });

  // Inside the desktop app the local service stops when no page keeps in touch.
  if ($('meta[name="aem-app"]')) {
    document.documentElement.classList.add('is-app');
    $('.local-tag').lastChild.textContent = ' 앱 안에서 계산';
    setInterval(() => fetch('api/ping', {method: 'POST'}).catch(() => {}), 5000);
    addEventListener('pagehide', () => navigator.sendBeacon('api/bye'));
  }
}

bindPage(); bindEditor(); bindConditionForm(); bindResults(); startCrew();
state.model = blankModel(); state.templateKey = null;          // every visit starts empty, as after ＋ 새 모델
state.saved = JSON.stringify(state.model);
$$('#templates button').forEach(b => b.classList.toggle('selected', b.dataset.key === state.templateKey));
setTool('line');
for (const name of ['snapGrid', 'snapObject', 'ortho', 'showGrid']) setToggle(name, state[name]);
changed({snapshot: false, refit: 'always'});
if (new URLSearchParams(location.search).has('debug')) window.aemModeler = state;
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { paintEditor(); paintResults(); });
