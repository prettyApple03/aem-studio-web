import {createRenderer} from './simulation-renderer.js';
import {springModuli, SHEAR_LIMIT_NU} from './spring-model.js';

// The two benchmark cases of the manual and the paper, then free tension: a
// supplementary example (not in the manual) that makes the lateral contraction visible.
const CASES = {panel:'구속 패널', wall:'횡력 벽체', free:'자유 인장'};
const MODELS = {standard:'표준 AEM', diagonal:'대각 스프링 AEM'};
const VIEWS = {models:'표준·대각 비교', boundary:'자유·구속 비교', single:'단일 모델'};
// Playback meshes of the bundled data, up to the paper's 80 x 80. The paper's
// 160 x 160 wall is not played (its elements are 3 pixels wide and it plays
// slowly); its displacement is in the load-displacement chart and the tables.
const BENCHMARK_MESHES = [10, 20, 30, 40, 80];
const state = {
  view:'models', caseType:'wall', model:'diagonal', nu:0.2, progress:0.55,
  inspected:1, selected:0, interfaceDirection:'right', springIndex:0, playing:false
};
const dom = {};
let host;
let renderers;
let benchmarkData;
let benchmarkMesh = BENCHMARK_MESHES[0];
let meshRequest = 0;
const benchmarkFields = new Map();
let customSource;
let fieldData;
let reportContext;
let loading;
let animation;
let lastTime;
let scenes = [];
let scale = 1;
let chartMesh;
const scaleCache = new Map();

function tabs(entries, name, label) {
  const buttons = Object.entries(entries).map(([key, value]) =>
    '<button type="button" data-' + name + '-key="' + key + '" aria-pressed="false">' + value + '</button>').join('');
  return '<div role="group" aria-label="' + label + '" class="sim-segments">' + buttons + '</div>';
}

function overview(index) {
  return '<article class="sim-overview" data-sim="card-' + index + '">' +
    '<div class="sim-view-heading"><h3 data-sim="heading-' + index + '"></h3><span data-sim="label-' + index + '"></span></div>' +
    '<canvas data-sim="overview-' + index + '" tabindex="0"></canvas>' +
    '<div class="sim-view-metrics"><p data-sim="response-' + index + '"></p><button type="button" data-sim="inspect-' + index + '" class="sim-inspect">연결면 보기</button></div></article>';
}

function measures(entries) {
  return entries.map(([key, label]) => '<div><dt>' + label + '</dt><dd data-sim="' + key + '"></dd></div>').join('');
}

function init() {
  host = document.getElementById('simulation');
  if (!host) return false;
  host.setAttribute('aria-labelledby', 'simulation-heading');
  host.innerHTML = [
    '<header class="sim-heading"><div><h2 id="simulation-heading">격자 변형 시뮬레이션</h2><p data-sim="intro"></p></div><span class="sim-mesh" data-sim="mesh"></span></header>',
    '<p class="sim-loading" data-sim="status" role="status">요소별 변위와 회전 데이터를 읽고 있습니다.</p>',
    '<button type="button" class="button secondary" data-sim="retry" hidden>다시 불러오기</button>',
    '<div class="sim-content" data-sim="content" hidden>',
    '<p class="sim-note sim-note-warning" data-sim="mismatch" role="status" hidden></p>',
    '<div class="sim-controls">',
    tabs(VIEWS, 'view', '시뮬레이션 보기'),
    '<div class="sim-field-controls">',
    tabs(CASES, 'case', '시뮬레이션 하중 조건'),
    '<label data-sim="model-label">스프링 모델<select data-sim="model"></select></label>',
    '<label>재생 격자<select data-sim="playback-mesh"></select></label>',
    '<label>포아송비 ν<select data-sim="nu"></select></label></div></div>',
    '<p class="sim-note" data-sim="case-note" hidden>자유 인장은 매뉴얼과 논문의 두 예제(구속 패널, 횡력 벽체)에 없는 <strong>보조 예제</strong>입니다. 구속 패널에서 상·하단 구속을 풀어, 대각 스프링 모델의 세로 수축을 눈으로 볼 수 있게 한 것입니다.</p>',
    '<div class="sim-views" data-sim="views" role="group" aria-label="격자 변형">', overview(0), overview(1), '</div>',
    '<div class="sim-display-controls"><span data-sim="current-load"></span>',
    '<label>요소 색<select data-sim="shade"><option value="u">변위 크기 |u|</option><option value="sxx">수평 응력 σx</option><option value="syy">수직 응력 σy</option><option value="txy">전단 응력 τxy</option></select></label>',
    '<label>변형 배율<select data-sim="scale"><option value="auto">자동</option><option value="1">실제 크기 ×1</option><option value="100">×100</option><option value="300">×300</option><option value="600">×600</option><option value="1000">×1000</option></select></label>',
    '<label><input data-sim="original" type="checkbox" checked> 초기 격자</label>',
    '<label><input data-sim="springs" type="checkbox" checked> 연결 스프링</label>',
    '<label><input data-sim="forces" type="checkbox"> 스프링 힘</label></div>',
    '<p class="sim-note" data-sim="shade-note" hidden></p>',
    '<div class="sim-player"><div class="sim-track-heading"><label for="sim-timeline">하중 타임라인</label><output data-sim="progress" for="sim-timeline" aria-live="off"></output></div>',
    '<input id="sim-timeline" data-sim="timeline" type="range" min="0" max="100" step="0.1" value="55" aria-describedby="sim-time-help">',
    '<div class="sim-ticks" aria-hidden="true"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>',
    '<div class="sim-transport"><button type="button" class="sim-play" data-sim="play">▶ 재생</button><button type="button" class="sim-reset" data-sim="reset">처음으로</button>',
    '<label class="sim-speed">재생 속도<select data-sim="speed"><option value="0.5">0.5배</option><option value="1" selected>1배</option><option value="2">2배</option></select></label>',
    '<p id="sim-time-help">선형 정적 해석의 하중 단계입니다. 100%에서 지정 표면력에 도달합니다.</p></div></div>',
    // Load–response chart (panel: reaction, wall: displacement). It shares the chart styles of the Poisson section.
    '<section class="sim-poisson sim-load-chart" data-sim="response" hidden><div class="sim-view-heading"><div><h3 data-sim="response-title"></h3><p data-sim="response-intro"></p></div></div>',
    '<div class="sim-poisson-layout" data-sim="response-layout"><div data-sim="response-chart" class="sim-poisson-chart"></div><div data-sim="response-zoom" class="sim-poisson-chart" hidden></div><div data-sim="response-values" class="sim-poisson-values"></div></div></section>',
    '<section class="sim-detail"><div class="sim-view-heading"><h3>선택 요소의 연결면</h3><span data-sim="pair"></span></div>',
    '<div class="sim-selectors"><label>열<select data-sim="col"></select></label><label>행<select data-sim="row"></select></label>',
    '<label>인접 요소<select data-sim="neighbor"></select></label><label>스프링 접점<select data-sim="spring"></select></label></div>',
    '<div class="sim-detail-grid"><canvas data-sim="detail" role="img" aria-label="선택한 요소와 인접 요소의 스프링 연결 확대도"></canvas><div class="sim-detail-readout"><dl class="sim-measures">',
    measures([['ux','수평 이동'],['uy','수직 이동'],['rotation','회전'],['opening','면 중앙 벌어짐'],['slip','면 중앙 미끄럼'],['diagonal-extension','대각 스프링 신장']]),
    '</dl><dl class="sim-measures sim-spring-measures">',
    measures([['normal-extension','접점 법선 변위'],['shear-extension','접점 전단 변위'],['normal-force','법선 스프링 힘'],['shear-force','전단 스프링 힘'],['diagonal-force','대각 스프링 힘']]),
    '</dl><dl class="sim-measures sim-spring-measures">',
    measures([['stress-x','요소 응력 σx'],['stress-y','요소 응력 σy'],['stress-xy','요소 응력 τxy']]),
    '</dl><p class="sim-measure-note">법선·대각 힘과 응력 σ의 양수는 인장, 음수는 압축입니다. 전단 힘은 접합면의 접선 방향 부호를 따릅니다. 요소 응력은 요소에 작용하는 스프링 힘, 하중, 지점 반력으로 계산한 요소 평균값입니다.</p></div></div></section>',
    '<section class="sim-poisson" data-sim="poisson"><div class="sim-view-heading"><div><h3>유효 포아송비 <span class="sim-tag">보조 예제</span></h3><p>자유 인장의 평균 변형률로 계산한 −εᵧ/εₓ를 입력값과 비교합니다.</p></div>',
    '<label>그래프 격자<select data-sim="chart-mesh"></select></label></div>',
    '<div class="sim-poisson-layout"><div data-sim="poisson-chart" class="sim-poisson-chart"></div><div data-sim="poisson-values" class="sim-poisson-values"></div></div></section>',
    '<section class="sim-poisson sim-stiffness"><div class="sim-view-heading"><div><h3>스프링 강성과 포아송비</h3><p>두 모델이 스프링에 주는 강성을 포아송비에 따라 그립니다. 그래프 위에 포인터를 올리면 그 포아송비의 값을 표에서 볼 수 있습니다.</p></div></div>',
    '<div class="sim-poisson-layout has-zoom sim-stiffness-layout"><div data-sim="stiffness-standard" class="sim-poisson-chart"></div><div data-sim="stiffness-diagonal" class="sim-poisson-chart"></div><div data-sim="stiffness-values" class="sim-poisson-values"></div></div></section>',
    '<p class="sim-provenance" data-sim="provenance"></p></div>'
  ].join('');
  for (const node of host.querySelectorAll('[data-sim]')) dom[node.dataset.sim] = node;
  buildStiffnessChart();
  mountEvents();
  // Canvas labels can be drawn before their font files arrive; draw again then.
  document.fonts?.addEventListener?.('loadingdone', () => draw());
  return true;
}

function mountEvents() {
  dom.play.addEventListener('click', togglePlay);
  dom.reset.addEventListener('click', () => { stopPlay(); setProgress(0); });
  dom.timeline.addEventListener('input', () => { stopPlay(); setProgress(Number(dom.timeline.value)/100); });
  dom.speed.addEventListener('change', () => { lastTime = undefined; });
  dom.scale.addEventListener('change', () => { updateScale(); draw(); });
  dom.shade.addEventListener('change', () => { updateShadeNote(); draw(); });
  dom.original.addEventListener('change', draw);
  dom.springs.addEventListener('change', () => { if (!dom.springs.checked) dom.forces.checked = false; draw(); });
  dom.forces.addEventListener('change', () => { if (dom.forces.checked) dom.springs.checked = true; draw(); });
  dom.model.addEventListener('change', () => { state.model = dom.model.value; updateField(); });
  dom.nu.addEventListener('change', () => {
    state.nu = Number(dom.nu.value);
    updateField();
    host.dispatchEvent(new CustomEvent('aem:nu-change', {bubbles:true, detail:{nu:state.nu}}));
  });
  dom['playback-mesh'].addEventListener('change', () => selectBenchmarkMesh(Number(dom['playback-mesh'].value)));
  dom['chart-mesh'].addEventListener('change', () => { chartMesh = Number(dom['chart-mesh'].value); drawPoisson(); });
  host.addEventListener('click', event => {
    const view = event.target.closest('[data-view-key]');
    const caseButton = event.target.closest('[data-case-key]');
    if (view) {
      state.view = view.dataset.viewKey;
      state.inspected = state.view === 'models' ? 1 : 0;
      updateField();
    }
    if (caseButton) { state.caseType = caseButton.dataset.caseKey; updateField(); }
  });
  for (const select of [dom.col, dom.row]) select.addEventListener('change', () => {
    selectCell(Number(dom.row.value) * fieldData.n + Number(dom.col.value));
  });
  dom.neighbor.addEventListener('change', () => { state.interfaceDirection = dom.neighbor.value; draw(); });
  dom.spring.addEventListener('change', () => selectSpring(Number(dom.spring.value)));
  dom.retry.addEventListener('click', loadBenchmark);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopPlay(); });

  renderers = [0, 1].map(index => {
    const canvas = dom['overview-' + index];
    canvas.addEventListener('keydown', event => moveCell(event, index));
    dom['inspect-' + index].addEventListener('click', () => { state.inspected = index; draw(); });
    return createRenderer({
      overviewCanvas: canvas, detailCanvas: dom.detail,
      onSelect: cell => { state.inspected = index; selectCell(cell); },
      onSpringSelect: index === 0 ? selectSpring : undefined
    });
  });
  const observer = new ResizeObserver(draw);
  for (const canvas of [dom['overview-0'], dom['overview-1'], dom.detail]) observer.observe(canvas);
}

async function fetchBenchmarkMesh(n) {
  const suffix = n === BENCHMARK_MESHES[0] ? '' : '-' + n;
  const response = await fetch(new URL('./simulation-data' + suffix + '.json', import.meta.url));
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const data = await response.json();
  if (data.n !== n) throw new Error('격자 데이터의 요소 수가 일치하지 않습니다.');
  benchmarkFields.set(n, data);
  return data;
}

function loadBenchmark() {
  if (loading || benchmarkData) return loading;
  dom.retry.hidden = true;
  if (!fieldData) {
    dom.status.hidden = false;
    dom.status.textContent = '요소별 변위와 회전 데이터를 읽고 있습니다.';
  }
  loading = (async () => {
    try {
      benchmarkData = await fetchBenchmarkMesh(BENCHMARK_MESHES[0]);
      if (!customSource) activateData(benchmarkData);
    } catch (error) {
      if (!fieldData) {
        dom.status.hidden = false;
        dom.status.textContent = '시뮬레이션 데이터를 열 수 없습니다. 연결을 확인한 뒤 다시 불러오세요.';
        dom.retry.hidden = false;
      }
      console.error('AEM simulation:', error);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

async function selectBenchmarkMesh(n) {
  if (customSource || !BENCHMARK_MESHES.includes(n)) return;
  const request = ++meshRequest;
  stopPlay();
  try {
    let data = benchmarkFields.get(n);
    if (!data) {
      dom.status.hidden = false;
      dom.status.textContent = meshLabel(n) + ' 격자 결과를 불러오는 중입니다.';
      data = await fetchBenchmarkMesh(n);
    }
    if (request !== meshRequest) return;
    benchmarkMesh = n;
    activateData(data, {preserveSelection:true});
  } catch (error) {
    if (request !== meshRequest) return;
    dom['playback-mesh'].value = String(benchmarkMesh);
    dom.status.hidden = false;
    dom.status.textContent = meshLabel(n) + ' 격자 결과를 열 수 없습니다. 격자를 다시 선택하세요.';
    console.error('AEM simulation:', error);
  }
}

export function setSimulationData(data, {fileName} = {}) {
  meshRequest++;
  customSource = data ? {data, fileName: fileName || '사용자 해석'} : null;
  if (!host && !init()) return;
  if (customSource || benchmarkData) {
    activateData(customSource?.data ?? benchmarkFields.get(benchmarkMesh));
    return;
  }
  fieldData = null;
  scenes = [];
  dom.content.hidden = true;
  stopPlay();
  loadBenchmark();
}

export function updateSimulation(nextContext) {
  if (!host && !init()) return;
  const previous = reportContext;
  reportContext = nextContext;
  if (customSource) {
    if (fieldData) updateSource();
    return;
  }
  // The first report also sets the case, so the playback opens on the same
  // benchmark as the sidebar and the result charts.
  if (!previous || previous.input !== nextContext.input || previous.source !== nextContext.source) {
    stopPlay();
    state.caseType = nextContext.caseType;
    if (state.view === 'boundary') state.view = 'models';
  }
  if (!fieldData) {
    loadBenchmark();
  } else if (previous?.nu !== nextContext.nu || previous?.input !== nextContext.input) {
    state.nu = nextContext.nu;
    updateField();
  }
}

function activateData(data, {preserveSelection = false} = {}) {
  const changed = fieldData !== data;
  const previousN = fieldData?.n;
  stopPlay();
  fieldData = data;
  if (changed) {
    scaleCache.clear();
    chartMesh = preserveSelection ? data.n : undefined;
    if (preserveSelection && previousN) {
      const col = Math.floor((state.selected % previousN + 0.5) * data.n / previousN);
      const row = Math.floor((Math.floor(state.selected / previousN) + 0.5) * data.n / previousN);
      state.selected = row * data.n + col;
    } else {
      const middle = Math.floor((data.n - 1)/2);
      state.selected = middle * data.n + middle;
      state.interfaceDirection = 'right';
      state.springIndex = 0;
      state.inspected = state.view === 'models' ? 1 : 0;
      if (!customSource && Number.isFinite(reportContext?.nu)) state.nu = reportContext.nu;
    }
    for (const [key, count] of [['col',data.n],['row',data.n],['spring',data.springs_per_face]]) {
      setOptions(dom[key], Array.from({length:count}, (_, index) => [index,index+1]), 0);
    }
  }
  dom['playback-mesh'].disabled = Boolean(customSource);
  dom.status.hidden = true;
  dom.retry.hidden = true;
  dom.content.hidden = false;
  updateField();
}

function ratios(caseType, model) {
  return Object.keys(fieldData.fields[caseType]?.[model] ?? {}).map(Number).sort((a,b) => a-b);
}

function sharedValues(a, b) {
  return a.filter(value => b.includes(value));
}

function normalizeSelection() {
  const cases = Object.keys(CASES).filter(caseType => Object.keys(MODELS).some(model => ratios(caseType,model).length));
  const modelComparison = Object.fromEntries(cases.map(caseType => [caseType, sharedValues(ratios(caseType,'standard'),ratios(caseType,'diagonal'))]).filter(([,values]) => values.length));
  const boundaryComparison = Object.fromEntries(Object.keys(MODELS).map(model => [model, sharedValues(ratios('free',model),ratios('panel',model))]).filter(([,values]) => values.length));
  const views = {models:Object.keys(modelComparison).length, boundary:Object.keys(boundaryComparison).length, single:cases.length};
  if (!views[state.view]) state.view = Object.keys(views).find(view => views[view]);
  const caseChoices = state.view === 'models' ? Object.keys(modelComparison) : cases;
  if (!caseChoices.includes(state.caseType)) state.caseType = caseChoices[0];
  const modelChoices = state.view === 'boundary' ? Object.keys(boundaryComparison) :
    Object.keys(MODELS).filter(model => ratios(state.caseType,model).length);
  if (!modelChoices.includes(state.model)) state.model = modelChoices[0];
  const nuChoices = state.view === 'models' ? modelComparison[state.caseType] :
    state.view === 'boundary' ? boundaryComparison[state.model] : ratios(state.caseType,state.model);
  if (!nuChoices.includes(state.nu)) state.nu = nuChoices.includes(0.2) ? 0.2 : nuChoices[0];

  setTabs('view', state.view, key => views[key]);
  setTabs('case', state.caseType, key => caseChoices.includes(key));
  dom['model-label'].hidden = state.view === 'models';
  host.querySelector('[aria-label="시뮬레이션 하중 조건"]').hidden = state.view === 'boundary';
  setOptions(dom.model, modelChoices.map(model => [model,MODELS[model]]), state.model);
  setOptions(dom.nu, nuChoices.map(nu => [nu,nuLabel(nu)]), state.nu);
}

function setTabs(kind, selected, enabled) {
  for (const button of host.querySelectorAll('[data-' + kind + '-key]')) {
    const key = button.getAttribute('data-' + kind + '-key');
    button.disabled = !enabled(key);
    button.setAttribute('aria-pressed', String(key === selected));
  }
}

function setOptions(select, items, selected) {
  select.replaceChildren(...items.map(([value,label]) => new Option(label,value)));
  select.value = String(selected);
}

function meshLabel(n) {
  return n + ' × ' + n;
}

function moveCell(event,index) {
  const move = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[event.key];
  if (!move || !fieldData) return;
  event.preventDefault();
  state.inspected = index;
  const {n} = fieldData;
  const i = Math.max(0,Math.min(n-1,state.selected % n + move[0]));
  const j = Math.max(0,Math.min(n-1,Math.floor(state.selected/n) + move[1]));
  selectCell(j*n+i);
}

function selectCell(index) {
  if (!fieldData || !Number.isInteger(index) || index < 0 || index >= fieldData.n**2) return;
  state.selected = index;
  updateNeighbor();
  draw();
}

function selectSpring(index) {
  if (!fieldData || !Number.isInteger(index) || index < 0 || index >= fieldData.springs_per_face) return;
  state.springIndex = index;
  dom.spring.value = index;
  draw();
}

function updateNeighbor() {
  const {n} = fieldData;
  const col = state.selected%n;
  const row = Math.floor(state.selected/n);
  dom.col.value = col;
  dom.row.value = row;
  const choices = [['right','오른쪽',col<n-1],['left','왼쪽',col>0],['top','위쪽',row<n-1],['bottom','아래쪽',row>0]].filter(([, , available]) => available);
  if (!choices.some(([key]) => key === state.interfaceDirection)) state.interfaceDirection = choices[0][0];
  setOptions(dom.neighbor, choices, state.interfaceDirection);
  dom.spring.value = state.springIndex;
}

function calculateStats(field) {
  const {n,width_m:width,height_m:height} = fieldData;
  let horizontal = 0;
  let vertical = 0;
  for (let i=0; i<n; i++) {
    horizontal += field[3*(i*n+n-1)] - field[3*i*n];
    vertical += field[3*((n-1)*n+i)+1] - field[3*i+1];
  }
  return {
    strainX:horizontal/(width*(n-1)), strainY:vertical/(height*(n-1)),
    verticalChangeMm:1000*vertical/n, tipMm:field[3*(n*n-1)]*1000
  };
}

function makeScenes() {
  const pairs = state.view === 'models' ? [[state.caseType,'standard'],[state.caseType,'diagonal']] :
    state.view === 'boundary' ? [['free',state.model],['panel',state.model]] : [[state.caseType,state.model]];
  return pairs.map(([caseType,model]) => {
    const field = fieldData.fields[caseType][model][String(state.nu)];
    return {
      field,model,caseType,stats:calculateStats(field),
      reactions:fieldData.reactions?.[caseType]?.[model]?.[String(state.nu)],
      title:state.view === 'boundary' ? CASES[caseType] : MODELS[model],
      subtitle:state.view === 'boundary' ? MODELS[model] : CASES[caseType]
    };
  });
}

function activeCases() {
  return [...new Set(scenes.map(scene => scene.caseType))];
}

function updateScale() {
  const scaleSource = customSource ? fieldData : benchmarkData;
  const cases = activeCases();
  const key = cases.join(',');
  if (!scaleCache.has(key)) {
    let length = 0;
    for (const caseType of cases) {
      for (const model of Object.values(scaleSource.fields[caseType])) {
        for (const field of Object.values(model)) {
          for (let k=0; k<field.length; k+=3) length = Math.max(length,Math.hypot(field[k],field[k+1]));
        }
      }
    }
    const step = Math.round(scaleSource.width_m * 0.014 / Math.max(length,1e-12)) * 10;
    scaleCache.set(key, Math.max(1,Math.min(2000,step)));
  }
  const factor = scaleCache.get(key);
  dom.scale.options[0].textContent = '자동 ×' + factor;
  scale = dom.scale.value === 'auto' ? factor : Number(dom.scale.value);
}

function updateMeshOptions() {
  const meshes = customSource ? [fieldData.n] : BENCHMARK_MESHES;
  setOptions(dom['playback-mesh'], meshes.map(n => [n,meshLabel(n)]), fieldData.n);
}

function updateField() {
  if (!fieldData) return;
  normalizeSelection();
  scenes = makeScenes();
  updateMeshOptions();
  state.inspected = Math.min(state.inspected,scenes.length-1);
  dom.views.classList.toggle('is-single',scenes.length===1);
  for (const index of [0,1]) {
    const scene = scenes[index];
    dom['card-'+index].hidden = !scene;
    if (!scene) continue;
    dom['heading-'+index].textContent = scene.title;
    dom['label-'+index].textContent = scene.subtitle;
    dom['overview-'+index].setAttribute('aria-label',scene.title+' 격자. 클릭 또는 방향키로 요소를 선택합니다.');
  }
  dom.intro.textContent = {
    models:'같은 하중, 포아송비, 변형 배율에서 두 모델을 동시에 재생합니다.',
    boundary:'같은 모델을 당겨 자유 인장의 세로 수축과 구속 패널의 수직 반력을 비교합니다.',
    single:CASES[state.caseType]+'에서 선택한 요소와 연결 스프링의 움직임을 살펴보세요.'
  }[state.view];
  dom.mesh.textContent = meshLabel(fieldData.n)+' 요소';
  dom['case-note'].hidden = !scenes.some(scene => scene.caseType === 'free');
  updateNeighbor();
  updateScale();
  updateSource();
  updateShadeNote();
  updateStiffnessChart();
  updatePoissonOptions();
  buildResponseChart();
  draw();
}

// What the stress colours show for the case on screen.
const SHADE_NOTES = {
  sxx:{panel:'당기는 방향의 응력이라 두 모델 모두 패널 전체가 표면력과 같은 크기로 물듭니다.',
    free:'당기는 방향의 응력이라 두 모델 모두 패널 전체가 표면력과 같은 크기로 물듭니다.',
    wall:'하중을 받는 오른쪽 변에서 표면력과 같고 왼쪽으로 갈수록 줄어듭니다.'},
  syy:{panel:'세로로 줄어들지 못하게 막혀서 생기는 응력입니다. 대각 스프링 모델은 패널 안쪽이 ν·σx로 물들고 표준 모델은 0으로 남습니다. 대각 스프링이 한쪽에만 있는 좌우 끝 열은 그 절반 정도입니다(논문이 설명한 경계의 대각 연결 누락). 그래서 전체 평균(결과 표의 σy)이 ν·σx보다 조금 작고, 격자가 조밀할수록 끝 열이 얇아져 횡반력비가 1에 가까워집니다.',
    free:'상·하단이 자유라 각 행의 평균은 0입니다. 대각 스프링 모델은 좌우 끝 열에 약한 압축이, 안쪽에 약한 인장이 남습니다.',
    wall:'벽이 휘면서 밑면 왼쪽은 인장, 오른쪽은 압축이 됩니다. 고정된 밑면 모서리에 응력이 몰립니다.'},
  txy:{panel:'균일한 인장이라 전단 응력은 거의 없습니다.',
    free:'균일한 인장이라 전단 응력은 거의 없습니다.',
    wall:'횡력을 밑면으로 전달하는 응력입니다. 각 행의 평균이 그 위에 작용한 하중을 단면적으로 나눈 값과 같습니다.'}
};

function updateShadeNote() {
  const notes = SHADE_NOTES[dom.shade.value];
  dom['shade-note'].hidden = !notes;
  if (!notes) return;
  const name = dom.shade.selectedOptions[0].textContent;
  dom['shade-note'].replaceChildren(
    Object.assign(document.createElement('strong'), {textContent:name+' '}),
    activeCases().map(caseType => (activeCases().length > 1 ? CASES[caseType]+': ' : '')+notes[caseType]).join(' ')+
    ' 주황은 인장(+), 파랑은 압축(−)이고, 색 범위를 넘는 값은 끝 색으로 칠합니다. 해석기가 내는 값이 아니라 요소에 작용하는 힘으로 사이트에서 계산한 요소 평균 응력입니다.');
}

function conditionText({width,height,thickness,e,load,springs}) {
  return width+' × '+height+' m, 두께 '+thickness+' m, E = '+e+' GPa, 표면력 '+load+' MPa, 면당 스프링 '+springs+'쌍';
}

// Conditions of the played field and of the report charted below, as numbers.
function conditionsDiffer(field, report) {
  return Object.keys(field).filter(key => {
    const a = field[key], b = report[key];
    return !(Math.abs(a-b) <= 1e-12*Math.max(Math.abs(a),Math.abs(b)));
  });
}

function updateSource() {
  const {width_m:width,height_m:height,thickness_m:thickness,e_gpa:e,traction_mpa:load,springs_per_face:springs} = fieldData;
  const source = customSource ? '사용자 해석 · '+customSource.fileName+'.' : '원본 AEM 해석기로 계산한 기본 예제입니다.';
  dom.provenance.textContent = source+' '+conditionText({width,height,thickness,e,load,springs})+'. 표면력은 100% 하중에서의 값입니다.';

  // The playback and the charts are loaded separately (JSON field vs. TXT
  // summary). Say so at the top whenever they describe different analyses.
  const input = reportContext?.input;
  if (!input) { dom.mismatch.hidden = true; return; }
  const field = {width,height,thickness,e,load,springs};
  const report = {
    width:Number(input.width_m), height:Number(input.height_m), thickness:Number(input.thickness_m),
    e:Number(input.e_gpa), load:Number(input.traction_mpa), springs:Number(input.springs_per_face ?? 5)
  };
  const differsInConditions = conditionsDiffer(field, report).length > 0;
  const differsInNu = Number.isFinite(reportContext.nu) && Math.abs(reportContext.nu-state.nu) > 1e-12;
  dom.mismatch.hidden = !differsInConditions && !differsInNu;
  if (dom.mismatch.hidden) return;
  const played = customSource ? '불러온 변위장' : '기본 예제';
  const parts = [];
  if (differsInConditions) parts.push('재생 화면은 '+played+'('+conditionText(field)+')이고, 아래 차트·표의 결과 TXT는 '+conditionText(report)+'입니다.');
  if (differsInNu) parts.push('포아송비도 다릅니다(재생 ν = '+nuLabel(state.nu)+', 차트·표 ν = '+nuLabel(reportContext.nu)+').');
  parts.push('같은 해석을 재생하려면 아래 ‘내 계산 결과를 재생하는 방법’대로 변위장 JSON을 만들어 여세요.');
  dom.mismatch.replaceChildren(Object.assign(document.createElement('strong'),{textContent:'재생 조건과 결과 TXT가 다릅니다. '}), parts.join(' '));
}

function nuLabel(nu) {
  return Number(nu.toFixed(2)) === nu ? nu.toFixed(2) : String(nu);
}

function format(value,digits=4) {
  if (!Number.isFinite(value)) return '—';
  return (Math.abs(value)<0.5*10**-digits ? 0 : value).toFixed(digits);
}

function unit(value,suffix,digits) {
  return Number.isFinite(value) ? format(value,digits)+' '+suffix : '—';
}

// Reactions are sums over a support edge at the current load step; the sign
// follows the axes (+x right, +y up).
function responseMarkup(scene) {
  const p = state.progress;
  const kN = value => unit(value*p/1000,'kN',3);
  if (scene.caseType === 'wall') {
    const base = scene.reactions?.baseX_N;
    return '우측 상단 요소 중심 수평 이동 <strong>'+unit(scene.stats.tipMm*p,'mm')+'</strong>'+
      (Number.isFinite(base) ? '<br>밑면 수평 반력 합 <strong>'+kN(base)+'</strong>' : '');
  }
  if (scene.caseType === 'panel') {
    return '상단 수직 반력 <strong>'+kN(scene.reactions?.topY_N)+
      '</strong><br>하단 수직 반력 <strong>'+kN(scene.reactions?.bottomY_N)+'</strong>';
  }
  const {strainX,strainY,verticalChangeMm} = scene.stats;
  const ratio = p>0 && Math.abs(strainX)>1e-18 ? -strainY/strainX : NaN;
  return '상·하단 요소 중심 간 세로 변화 <strong>'+unit(verticalChangeMm*p,'mm')+'</strong><br>유효 포아송비 <strong>'+format(ratio,5)+'</strong>';
}

const SERIES = {standard:'#698b98',diagonal:'#288177'};

function poissonSamples() {
  const supplied = (customSource ? fieldData : benchmarkData).poissonConvergence?.series;
  if (Array.isArray(supplied) && supplied.length) return supplied;
  return Object.entries(fieldData.fields.free ?? {}).flatMap(([model, entries]) =>
    Object.entries(entries).flatMap(([nu, field]) => {
      const {strainX,strainY} = calculateStats(field);
      return Math.abs(strainX)>1e-18 ? [{n:fieldData.n,nu:Number(nu),model,effectiveNu:-strainY/strainX}] : [];
    }));
}

function updatePoissonOptions() {
  const samples = poissonSamples();
  dom.poisson.hidden = samples.length===0;
  if (!samples.length) return;
  const meshes = [...new Set(samples.map(sample=>sample.n))].sort((a,b)=>a-b);
  if (!meshes.includes(chartMesh)) chartMesh = meshes.includes(fieldData.n) ? fieldData.n : meshes.at(-1);
  setOptions(dom['chart-mesh'],meshes.map(n=>[n,n+' × '+n]),chartMesh);
  drawPoisson(samples);
}

function drawPoisson(samples=poissonSamples()) {
  const points = samples.filter(sample=>sample.n===chartMesh);
  const actualValues = points.map(sample=>sample.effectiveNu);
  const yMin = Math.min(0,...actualValues.filter(value=>value < -1e-8));
  const yMax = Math.max(0.34,...actualValues.map(value=>value*1.05));
  const xMax = Math.max(0.34,...points.map(sample=>sample.nu*1.04));
  const loc = (x,y) => [(50+416*x/xMax).toFixed(2),(171-153*(y-yMin)/(yMax-yMin)).toFixed(2)];
  const grids = [0,0.05,0.1,0.15,0.2,0.25,0.3].map(tick => {
    const [x,y] = loc(tick,tick);
    return '<line x1="50" x2="466" y1="'+y+'" y2="'+y+'" class="sim-chart-grid"/>'+
      '<text x="42" y="'+y+'" text-anchor="end" dominant-baseline="middle">'+tick.toFixed(2)+'</text>'+
      '<text x="'+x+'" y="188" text-anchor="middle">'+tick.toFixed(2)+'</text>';
  }).join('');
  const traces = Object.entries(SERIES).map(([model,color]) => {
    const series = points.filter(sample=>sample.model===model).sort((a,b)=>a.nu-b.nu);
    const path = series.map(sample=>loc(sample.nu,sample.effectiveNu).join(',')).join(' ');
    const dots = series.map(sample=>{
      const [x,y]=loc(sample.nu,sample.effectiveNu);
      const r = Math.abs(sample.nu-state.nu)<1e-12 ? 5.5 : 3.4;
      const tip = MODELS[model]+' · 입력 '+nuLabel(sample.nu)+' · 계산 '+format(sample.effectiveNu,5);
      return '<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+color+'" stroke="white" stroke-width="1.4"><title>'+tip+'</title></circle>';
    }).join('');
    return '<polyline points="'+path+'" stroke="'+color+'" fill="none" stroke-width="2"/>'+dots;
  }).join('');
  const targetEnd = Math.min(xMax,yMax);
  const target = [loc(0,0),loc(targetEnd,targetEnd)].map(pair=>pair.join(',')).join(' ');
  dom['poisson-chart'].innerHTML = '<svg viewBox="0 0 482 218" role="img" aria-label="입력 포아송비 대 자유 인장 유효 포아송비">'+
    grids+'<path d="M50 18 V171 H466" class="sim-chart-axis" fill="none"/>'+
    '<polyline points="'+target+'" stroke="#9b7654" stroke-dasharray="5 4" fill="none"/>'+traces+
    '<text x="258" y="212" text-anchor="middle">입력 포아송비 ν</text><text x="13" y="95" text-anchor="middle" transform="rotate(-90 13 95)">유효 −εᵧ/εₓ</text></svg>'+
    '<p class="sim-chart-key"><span>목표값</span><span>표준 AEM</span><span>대각 스프링 AEM</span></p>';
  const values = [...new Set(points.map(sample=>sample.nu))];
  const nu = values.includes(state.nu) ? state.nu : values[0];
  const meshes = [...new Set(samples.map(sample=>sample.n))].sort((a,b)=>a-b);
  const rows = meshes.map(n=>{
    const values = Object.keys(SERIES).map(model=>samples.find(sample=>sample.model===model && sample.n===n && sample.nu===nu)?.effectiveNu);
    return '<tr'+(n===chartMesh?' class="is-current"':'')+'><th scope="row">'+n+' × '+n+'</th>'+values.map(value=>'<td>'+format(value,5)+'</td>').join('')+'</tr>';
  }).join('');
  dom['poisson-values'].innerHTML = '<table><caption>입력 ν = '+nuLabel(nu)+' · 격자별 계산값</caption><thead><tr><th scope="col">격자</th><th scope="col">표준</th><th scope="col">대각</th></tr></thead><tbody>'+
    rows+'</tbody></table><p>그래프와 표는 최대 하중에서의 값입니다. 하중이 0%일 때 재생 화면에서는 유효 포아송비가 정의되지 않습니다.</p>';
}

// ----- Load–response chart -----
// x: applied load P in kN (the orange arrows). y: the response the paper
// evaluates for the case on screen, see RESPONSES. The analysis is linear, so
// every series traces a straight line from the origin; the chart draws it up
// to the current load step. A dashed line marks the reference value.
//
// Two modes:
//   models  one line per model on screen, at the playback mesh
//   meshes  single-model view with the bundled data: one line per playback
//           mesh of that model, from a summary in the 10 x 10 file.
// Where the lines end close together on the full axes, a second plot follows
// the line ends at a fixed magnification (ZOOM).
const REFERENCE_COLOR = '#9b7654';
// One-hue ramps, light to dark with the mesh size. A mesh keeps its colour in
// every chart. Checked with the ordinal palette checks: monotone lightness,
// light end at least 2:1 on the chart surface.
const MESH_COLORS = {
  standard:{10:'#9cb4be',20:'#819ba6',30:'#68828e',40:'#506a76',80:'#3a525d',160:'#263a44'},
  diagonal:{10:'#7fbdb1',20:'#5fa89a',30:'#449184',40:'#2c796c',80:'#186053',160:'#0a443b'}
};
const SHORT_MODELS = {standard:'표준', diagonal:'대각'};
const signed = (value,digits) => Number.isFinite(value) ? (value > 0 ? '+' : '')+format(value,digits) : '—';

// What is charted per case. `full` is the value of a scene at 100 % load,
// `summary` names the per-mesh summary of the bundled data and reads a value
// from one of its entries, `reference` returns the dashed reference value at
// 100 % load or null, and `columns` are the constant columns of the table.
const RESPONSES = {
  panel:{
    title:'하중–반력 그래프', axis:'상단 수직 반력 R [kN]', axisArrow:'#27506f', column:'상단 반력 [kN]', digits:3,
    referenceName:'정확해 ν·P', referenceShort:'정확해', aria:'구속 패널의 외력 대 상단 수직 반력',
    full:scene => scene.reactions?.topY_N/1000,
    summary:['panelReactions', item => item.topY_N/1000],
    // Exact plane-stress value for a panel that cannot contract: sigma_y = nu * sigma_x.
    reference:() => state.nu*fieldData.traction_mpa*1e3*fieldData.thickness_m*fieldData.width_m,
    columns:[['기울기 R/P',(full,load) => format(full/load,4)],['횡반력비',(full,load,reference) => format(full/reference,4)]],
    intro:'구속 패널에서 외력(주황 화살표)이 커질 때 상단 수직 반력(푸른 화살표)이 커지는 모습을',
    note:'선형 정적 해석이라 반력은 외력에 비례해 직선으로 커집니다. 횡반력비는 반력을 정확해로 나눈 값으로, 1에 가까울수록 포아송 효과를 잘 재현한 것입니다. ',
    tail:'하단 반력은 크기가 같고 방향이 반대입니다.'
  },
  wall:{
    title:'하중–변위 그래프', axis:'우측 상단 수평 변위 u [mm]', column:'수평 변위 [mm]', digits:4,
    referenceName:'Q4 기준(외삽)', referenceShort:'Q4 기준', aria:'횡력 벽체의 외력 대 우측 상단 수평 변위',
    full:scene => scene.stats.tipMm,
    summary:['wallDisplacements', item => item.tipX_m*1000],
    // Richardson-extrapolated Q4 solution of the paper; only known for the bundled data.
    reference:() => {
      const entry = customSource ? null : benchmarkData?.wallDisplacements?.reference?.find(item => Math.abs(item.nu-state.nu) < 1e-12);
      return entry ? entry.tipX_m*1000 : null;
    },
    columns:[['Q4 대비 오차 [%]',(full,load,reference) => reference ? signed(100*(full-reference)/reference,3) : '—']],
    intro:'횡력 벽체에서 외력(주황 화살표)이 커질 때 우측 상단 요소 중심의 수평 변위가 커지는 모습을',
    note:'선형 정적 해석이라 변위는 외력에 비례해 직선으로 커집니다. 점선은 Q4 유한요소 해를 Richardson 외삽한 기준값으로 우측 상단 꼭짓점의 변위이고, AEM은 우측 상단 요소 중심에서 잽니다. ',
    tail:'오차가 0에 가까울수록 기준값에 가깝습니다.'
  }
};
// The magnified plot is a window of fixed size (in the axis units) that
// travels with the line ends. Because its scale does not change, the gaps
// between the meshes start at zero and open up as the load grows; at full load
// they fill the window. Fractions are of the window: where the ends sit, and
// how much of its height the largest gap takes.
const ZOOM = {left:54, right:356, top:16, bottom:178, endAt:.74, headroom:.1, fill:.82, slope:.62, closeEnds:.5,
  labelGap:{meshes:7.6, models:11.5}};   // mesh names are digits, model names are Korean text
let responseChart;

function niceStep(span) {
  const raw = span/4, power = 10**Math.floor(Math.log10(raw));
  return [1,2,2.5,5,10].map(multiple => multiple*power).find(step => step >= raw*(1-1e-9));
}

function tickLabel(value) {
  return String(Number(value.toPrecision(4)));
}

// Series of the chart: [{label, color, full (value at 100 % load), current}].
function responseSeries() {
  const shown = scenes.find(scene => RESPONSES[scene.caseType] && Number.isFinite(RESPONSES[scene.caseType].full(scene)));
  if (!shown) return {series:[]};
  const caseType = shown.caseType, response = RESPONSES[caseType], {model} = shown;
  const [summaryKey, summaryValue] = response.summary;
  const summary = !customSource && state.view === 'single' ? benchmarkData?.[summaryKey] : null;
  const meshes = (summary?.meshes ?? []).map(n => ({
    n, color:MESH_COLORS[model][n],
    item:summary.series.find(item => item.n === n && item.model === model && Math.abs(item.nu-state.nu) < 1e-12)
  })).filter(mesh => mesh.item && mesh.color);
  if (meshes.length > 1 && meshes.some(mesh => mesh.n === fieldData.n)) {
    return {mode:'meshes', response, model, series:meshes.map(mesh => ({
      label:meshLabel(mesh.n), short:String(mesh.n), color:mesh.color, full:summaryValue(mesh.item), current:mesh.n === fieldData.n
    }))};
  }
  return {mode:'models', response, model, series:scenes.filter(scene => scene.caseType === caseType).map(scene => ({
    label:MODELS[scene.model], short:SHORT_MODELS[scene.model], color:SERIES[scene.model], full:response.full(scene), current:true
  }))};
}

const loadAxisTitle = (x,y) => '<text x="'+x+'" y="'+y+'" text-anchor="middle"><tspan style="fill:#c6653a;font-weight:700">→ </tspan>외력 합 P [kN]</text>';

// Static parts: axes, grid, reference line, one line and end marker per
// series, and in meshes mode the frame of the magnified plot. Called when the
// case, view, model, Poisson ratio or mesh changes.
function buildResponseChart() {
  const {mode, response, model, series} = responseSeries();
  dom.response.hidden = series.length === 0;
  responseChart = null;
  if (!series.length) return;
  const load = fieldData.traction_mpa*1e3*fieldData.thickness_m*fieldData.height_m;   // kN at 100 % load
  const reference = response.reference(), hasReference = Number.isFinite(reference);
  // The standard model leaves a panel reaction of rounding size (about 1e-13 kN);
  // as exactly zero it does not stretch the axis below zero.
  const scale = Math.max(Math.abs(reference ?? 0), ...series.map(item => Math.abs(item.full)));
  for (const item of series) if (Math.abs(item.full) < 1e-9*scale) item.full = 0;
  const fulls = series.map(item => item.full), ends = hasReference ? [reference, ...fulls] : fulls;
  const endLow = Math.min(...ends), endHigh = Math.max(...ends);
  // Magnify when the line ends (and the reference) lie close together compared
  // with their size: the wall in every view, the panel's meshes and the panel
  // beside its exact value. Not when they already span the plot, as the two
  // panel models do (the standard model has no reaction), nor when they coincide.
  const spread = endHigh-endLow;
  const zoomed = ends.length > 1 && spread > 1e-6*scale && spread < ZOOM.closeEnds*scale;

  const low = Math.min(0, endLow), high = Math.max(0, endHigh);
  const step = niceStep(high-low || 1);
  const yMin = Math.floor(low/step)*step, yMax = Math.ceil(high*1.02/step)*step;
  const left = 64, right = 456, top = 16, bottom = 178;
  const X = kN => left+(right-left)*kN/load;
  const Y = value => bottom-(bottom-top)*(value-yMin)/(yMax-yMin);
  const at = (x,y) => X(x).toFixed(2)+','+Y(y).toFixed(2);

  let grid = '';
  for (let value = yMin; value <= yMax+step/2; value += step) {
    const y = Y(value).toFixed(2);
    grid += '<line x1="'+left+'" x2="'+right+'" y1="'+y+'" y2="'+y+'" class="sim-chart-grid"/>'+
      '<text x="'+(left-8)+'" y="'+y+'" text-anchor="end" dominant-baseline="middle">'+tickLabel(value)+'</text>';
  }
  for (const fraction of [0,0.25,0.5,0.75,1]) {
    const x = X(load*fraction).toFixed(2);
    grid += '<line x1="'+x+'" x2="'+x+'" y1="'+bottom+'" y2="'+(bottom+4)+'" class="sim-chart-axis"/>'+
      '<text x="'+x+'" y="'+(bottom+17)+'" text-anchor="middle">'+tickLabel(load*fraction)+'</text>';
  }
  // The current mesh (or every model line) is drawn a little heavier and last, on top.
  const order = series.map((_, index) => index).sort((a,b) => Number(series[a].current)-Number(series[b].current));
  const weight = item => mode === 'models' ? 2.6 : item.current ? 3 : 2;
  const radius = item => mode === 'models' || item.current ? 5 : 4;
  const marks = prefix => order.map(index => {
    const item = series[index];
    return '<polyline data-part="'+prefix+'line-'+index+'" stroke="'+item.color+'" fill="none" stroke-width="'+weight(item)+'" stroke-linecap="round"/>';
  }).join('');
  const endDots = prefix => (hasReference ? '<circle data-part="'+prefix+'dot-reference" r="3.6" fill="white" stroke="'+REFERENCE_COLOR+'" stroke-width="1.6"><title>'+response.referenceName+'</title></circle>' : '')+
    order.map(index => {
      const item = series[index];
      return '<circle data-part="'+prefix+'dot-'+index+'" r="'+radius(item)+'" fill="'+item.color+'" stroke="white" stroke-width="2"><title>'+item.label+'</title></circle>';
    }).join('');
  const middleY = (top+bottom)/2;

  dom['response-title'].textContent = response.title;
  dom['response-chart'].innerHTML = '<svg viewBox="0 0 482 226" role="img" aria-label="'+response.aria+'">'+
    grid+'<path d="M'+left+' '+top+' V'+bottom+' H'+right+'" class="sim-chart-axis" fill="none"/>'+
    (hasReference ? '<polyline points="'+at(0,0)+' '+at(load,reference)+'" stroke="'+REFERENCE_COLOR+'" stroke-dasharray="5 4" fill="none"/>' : '')+
    '<line data-part="guide" y1="'+top+'" y2="'+bottom+'" stroke="#c6653a" stroke-dasharray="3 3" opacity=".75"/>'+
    marks('')+endDots('')+
    (zoomed ? '<rect data-part="window" class="sim-chart-window" fill="none"/>' : '')+
    loadAxisTitle((left+right)/2,bottom+39)+
    '<text x="14" y="'+middleY+'" text-anchor="middle" transform="rotate(-90 14 '+middleY+')">'+
    (response.axisArrow ? '<tspan style="fill:'+response.axisArrow+';font-weight:700">→ </tspan>' : '')+response.axis+'</text></svg>'+
    '<p class="sim-chart-key sim-load-chart-key">'+(hasReference ? '<span style="--key:'+REFERENCE_COLOR+'">'+response.referenceName+'</span>' : '')+
    series.map(item => '<span style="--key:'+item.color+'">'+item.label+'</span>').join('')+'</p>';

  // Magnified plot: its window size is fixed here, its position follows the load.
  let zoom = null;
  dom['response-zoom'].hidden = !zoomed;
  dom['response-layout'].classList.toggle('has-zoom',zoomed);
  if (zoomed) {
    const z = ZOOM, plotWidth = z.right-z.left, plotHeight = z.bottom-z.top;
    const spanY = (endHigh-endLow)/z.fill;
    // Width chosen so that the lines cross the window at a readable angle.
    const spanX = z.slope*spanY*(plotWidth/plotHeight)/Math.max(Math.abs(endHigh)/load,1e-12);
    zoom = {spanX, spanY, stepX:niceStep(spanX), stepY:niceStep(spanY)};
    const unitName = response.axis.match(/\[(.+)\]/)[1];
    dom['response-zoom'].innerHTML = '<svg viewBox="0 0 370 226" role="img" aria-label="선 끝을 확대한 '+response.aria+'">'+
      '<defs><clipPath id="sim-response-clip"><rect x="'+z.left+'" y="'+z.top+'" width="'+plotWidth+'" height="'+plotHeight+'"/></clipPath></defs>'+
      '<rect x="'+z.left+'" y="'+z.top+'" width="'+plotWidth+'" height="'+plotHeight+'" fill="#fff" class="sim-chart-window"/>'+
      '<g data-part="zoom-grid"></g>'+
      '<g clip-path="url(#sim-response-clip)">'+(hasReference ? '<polyline data-part="zoom-reference" stroke="'+REFERENCE_COLOR+'" stroke-dasharray="5 4" fill="none"/>' : '')+marks('zoom-')+'</g>'+
      endDots('zoom-')+
      (hasReference ? '<text data-part="zoom-label-reference" style="font-size:10px">'+response.referenceShort+'</text>' : '')+
      series.map((item,index) => '<text data-part="zoom-label-'+index+'" dominant-baseline="middle" style="font-size:10px'+(item.current && mode === 'meshes' ? ';font-weight:700' : '')+'">'+item.short+'</text>').join('')+
      '<text x="'+(z.left+7)+'" y="'+(z.top+14)+'" style="font-weight:700">선 끝 확대</text>'+
      loadAxisTitle((z.left+z.right)/2,z.bottom+39)+'</svg>'+
      '<p class="sim-chart-key">눈금 간격 고정: 세로 '+tickLabel(zoom.stepY)+' '+unitName+' · 가로 '+tickLabel(zoom.stepX)+' kN</p>';
  }

  dom['response-intro'].textContent = response.intro+(mode === 'meshes'
    ? ', '+MODELS[model]+'의 재생 격자마다 한 선씩 타임라인에 맞춰 그립니다. 굵은 선이 지금 재생 중인 격자입니다.'
    : ' 타임라인에 맞춰 그립니다. 단일 모델 보기에서는 모든 재생 격자를 한 그래프에서 비교합니다.');

  const row = (name,part,full,current) => '<tr'+(current && mode === 'meshes' ? ' class="is-current"' : '')+'><th scope="row">'+name+'</th><td data-part="'+part+'"></td>'+
    response.columns.map(([, cell]) => '<td>'+cell(full,load,reference)+'</td>').join('')+'</tr>';
  dom['response-values'].innerHTML = '<table><caption data-part="caption"></caption>'+
    '<thead><tr><th scope="col">'+(mode === 'meshes' ? '격자' : '계열')+'</th><th scope="col">'+response.column+'</th>'+
    response.columns.map(([name]) => '<th scope="col">'+name+'</th>').join('')+'</tr></thead><tbody>'+
    (hasReference ? row(response.referenceName,'value-reference',reference,false) : '')+
    series.map((item,index) => row(item.label,'value-'+index,item.full,item.current)).join('')+
    '</tbody></table><p>'+response.note+
    (zoomed ? '전체 그래프에서는 선 끝이 서로 가까워, 오른쪽 그래프가 선 끝을 따라가며 확대해 보여 줍니다. 확대 배율이 고정이므로 하중이 커질수록 선 사이 간격이 벌어지는 것이 보이고, 왼쪽 그래프의 작은 사각형이 확대한 범위입니다. ' : '')+
    response.tail+'</p>';

  const part = name => dom.response.querySelector('[data-part="'+name+'"]');
  const each = prefix => series.map((_, index) => part(prefix+index));
  responseChart = {
    load, reference, hasReference, digits:response.digits, X, Y, series, endHigh, plot:{left,right,top,bottom}, labelGap:ZOOM.labelGap[mode],
    guide:part('guide'), referenceDot:part('dot-reference'), referenceValue:part('value-reference'), caption:part('caption'),
    lines:each('line-'), dots:each('dot-'), values:each('value-'),
    zoom:zoom && {
      ...zoom, window:part('window'), grid:part('zoom-grid'), referenceLine:part('zoom-reference'), referenceDot:part('zoom-dot-reference'),
      referenceLabel:part('zoom-label-reference'), lines:each('zoom-line-'), dots:each('zoom-dot-'), labels:each('zoom-label-')
    }
  };
}

function setPoint(node, x, y) {
  node.setAttribute('cx',x.toFixed(2)); node.setAttribute('cy',y.toFixed(2));
}

// Moving parts for the current load step. Called on every frame.
function updateResponseChart() {
  if (!responseChart) return;
  const {load,reference,hasReference,digits,X,Y,series,guide,referenceDot,referenceValue,caption,lines,dots,values,zoom} = responseChart;
  const p = state.progress;
  const origin = X(0).toFixed(2)+','+Y(0).toFixed(2), x = X(load*p);
  guide.setAttribute('x1',x.toFixed(2)); guide.setAttribute('x2',x.toFixed(2));
  if (hasReference) {
    setPoint(referenceDot,x,Y(reference*p));
    referenceValue.textContent = format(reference*p,digits);
  }
  series.forEach((item,index) => {
    const y = Y(item.full*p);
    lines[index].setAttribute('points',origin+' '+x.toFixed(2)+','+y.toFixed(2));
    setPoint(dots[index],x,y);
    values[index].textContent = format(item.full*p,digits);
  });
  caption.textContent = '외력 합 P = '+unit(load*p,'kN',3)+' · 하중 '+(p*100).toFixed(1).replace(/\.0$/,'')+'%';
  if (zoom) updateResponseZoom(p);
}

// The magnified window travels with the line ends: its right part holds the
// current load and its top the highest end. Its size never changes.
function updateResponseZoom(p) {
  const {load,reference,hasReference,X,Y,series,endHigh,plot,labelGap,zoom} = responseChart;
  const z = ZOOM, {spanX,spanY,stepX,stepY} = zoom;
  const xLeft = load*p-z.endAt*spanX, yTop = endHigh*p+z.headroom*spanY;
  const ZX = kN => z.left+(z.right-z.left)*(kN-xLeft)/spanX;
  const ZY = value => z.top+(z.bottom-z.top)*(yTop-value)/spanY;

  // Where this window lies in the full plot.
  const clampX = value => Math.max(plot.left,Math.min(plot.right,value)), clampY = value => Math.max(plot.top,Math.min(plot.bottom,value));
  const wx = clampX(X(xLeft)), wy = clampY(Y(yTop));
  zoom.window.setAttribute('x',wx.toFixed(2)); zoom.window.setAttribute('y',wy.toFixed(2));
  zoom.window.setAttribute('width',Math.max(0,clampX(X(xLeft+spanX))-wx).toFixed(2));
  zoom.window.setAttribute('height',Math.max(0,clampY(Y(yTop-spanY))-wy).toFixed(2));

  // Grid and tick labels slide with the window; zero and negative values are
  // only reached at the very start and get the axis line instead of a label.
  let grid = '';
  for (let k = Math.ceil((yTop-spanY)/stepY); k*stepY <= yTop; k++) {
    if (k < 0) continue;
    const y = ZY(k*stepY).toFixed(2);
    grid += '<line x1="'+z.left+'" x2="'+z.right+'" y1="'+y+'" y2="'+y+'" class="'+(k ? 'sim-chart-grid' : 'sim-chart-axis')+'"/>'+
      '<text x="'+(z.left-7)+'" y="'+y+'" text-anchor="end" dominant-baseline="middle">'+tickLabel(k*stepY)+'</text>';
  }
  for (let k = Math.ceil(xLeft/stepX); k*stepX <= xLeft+spanX; k++) {
    if (k < 0) continue;
    const xTick = ZX(k*stepX).toFixed(2);
    grid += '<line x1="'+xTick+'" x2="'+xTick+'" y1="'+z.top+'" y2="'+z.bottom+'" class="'+(k ? 'sim-chart-grid' : 'sim-chart-axis')+'"/>'+
      '<text x="'+xTick+'" y="'+(z.bottom+17)+'" text-anchor="middle">'+tickLabel(k*stepX)+'</text>';
  }
  zoom.grid.innerHTML = grid;

  const origin = ZX(0).toFixed(2)+','+ZY(0).toFixed(2), x = ZX(load*p);
  if (hasReference) {
    zoom.referenceLine.setAttribute('points',origin+' '+ZX(load).toFixed(2)+','+ZY(reference).toFixed(2));
    setPoint(zoom.referenceDot,x,ZY(reference*p));
    // The reference is named above its end, which leaves the room below it to the meshes.
    zoom.referenceLabel.setAttribute('x',(x+9).toFixed(2)); zoom.referenceLabel.setAttribute('y',(ZY(reference*p)-6).toFixed(2));
  }
  series.forEach((item,index) => {
    const y = ZY(item.full*p);
    zoom.lines[index].setAttribute('points',origin+' '+x.toFixed(2)+','+y.toFixed(2));
    setPoint(zoom.dots[index],x,y);
  });
  // Name the mesh ends, the current mesh first and then from the finest mesh
  // down. A name appears once it is clear of the names already placed, so the
  // names come in as the gaps open.
  const placed = [];
  const byPriority = series.map((item,index) => ({item,index})).sort((a,b) => Number(b.item.current)-Number(a.item.current) || b.index-a.index);
  for (const {item,index} of byPriority) {
    const y = ZY(item.full*p), label = zoom.labels[index];
    const show = placed.every(other => Math.abs(other-y) >= labelGap);
    label.setAttribute('visibility',show ? 'visible' : 'hidden');
    if (!show) continue;
    label.setAttribute('x',(x+10).toFixed(2)); label.setAttribute('y',y.toFixed(2));
    placed.push(y);
  }
}

// ----- Spring stiffness against the Poisson ratio -----
// Why the diagonal model shows the Poisson effect, and where it stops: one
// small chart per model with the stiffness each spring group receives, from
// spring-model.js (the solver's coefficients). Stiffnesses are those of a whole
// face (all its springs) and of one diagonal spring on square elements, over
// E*t, so that they add up to the plane-stress moduli over E:
//   C11 = normal + diagonal,  C12 = diagonal,  C66 = shear/2 + diagonal.
// Colours checked with the categorical palette checks (all pairs).
const SPRINGS = {
  normal:{name:'면 법선 스프링', short:'법선', color:'#bc8030'},
  shear:{name:'면 전단 스프링', short:'전단', color:'#12866c'},
  diagonal:{name:'대각 스프링', short:'대각', color:'#7a52b3'}
};
const STIFFNESS = {left:52, right:356, top:16, bottom:178, nuMax:.5, yMin:-.8, yMax:1.2, step:.4,
  // Where each line is named: [nu, vertical offset in pixels].
  labels:{standard:{normal:[.25,-10], shear:[.25,14]}, diagonal:{normal:[.25,-10], shear:[.15,16], diagonal:[.43,15]}}};
let stiffnessHover = null;

function relativeStiffness(model, nu) {
  const moduli = springModuli(model, 1, nu);
  return model === 'diagonal' ? {normal:moduli.normal, shear:2*moduli.shear, diagonal:moduli.diagonal}
    : {normal:moduli.normal, shear:2*moduli.shear};
}

function buildStiffnessChart() {
  const {left,right,top,bottom,nuMax,yMin,yMax,step} = STIFFNESS;
  const X = nu => left+(right-left)*nu/nuMax, Y = value => bottom-(bottom-top)*(value-yMin)/(yMax-yMin);
  let grid = '';
  for (let value = yMin; value <= yMax+step/2; value += step) {
    const y = Y(value).toFixed(2), zero = Math.abs(value) < 1e-9;
    grid += '<line x1="'+left+'" x2="'+right+'" y1="'+y+'" y2="'+y+'" class="'+(zero ? 'sim-chart-axis' : 'sim-chart-grid')+'"/>'+
      '<text x="'+(left-8)+'" y="'+y+'" text-anchor="end" dominant-baseline="middle">'+tickLabel(value)+'</text>';
  }
  for (let k = 0; k <= 5; k++) {
    const x = X(k/10).toFixed(2);
    grid += '<line x1="'+x+'" x2="'+x+'" y1="'+bottom+'" y2="'+(bottom+4)+'" class="sim-chart-axis"/>'+
      '<text x="'+x+'" y="'+(bottom+17)+'" text-anchor="middle">'+(k/10).toFixed(1)+'</text>';
  }
  const limitX = X(SHEAR_LIMIT_NU).toFixed(2), middleY = (top+bottom)/2;
  for (const model of Object.keys(MODELS)) {
    const kinds = Object.keys(relativeStiffness(model, 0));
    const lines = kinds.map(kind => {
      const points = Array.from({length:51}, (_, k) => X(k/100).toFixed(2)+','+Y(relativeStiffness(model, k/100)[kind]).toFixed(2)).join(' ');
      const [labelNu, offset] = STIFFNESS.labels[model][kind];
      return '<polyline points="'+points+'" stroke="'+SPRINGS[kind].color+'" fill="none" stroke-width="2" stroke-linejoin="round"/>'+
        '<text x="'+X(labelNu).toFixed(2)+'" y="'+(Y(relativeStiffness(model, labelNu)[kind])+offset).toFixed(2)+'" text-anchor="middle" dominant-baseline="middle">'+SPRINGS[kind].short+'</text>';
    }).join('');
    const dots = kinds.map(kind => '<circle data-part="dot-'+kind+'" r="4.5" fill="'+SPRINGS[kind].color+'" stroke="white" stroke-width="2"/>').join('');
    // Above nu = 1/3 the diagonal model needs a negative face shear stiffness.
    const limit = model === 'diagonal'
      ? '<rect x="'+limitX+'" y="'+top+'" width="'+(right-limitX).toFixed(2)+'" height="'+(bottom-top)+'" fill="#b5651d" opacity=".09"/>'+
        '<line x1="'+limitX+'" x2="'+limitX+'" y1="'+top+'" y2="'+bottom+'" stroke="#9b7654" stroke-dasharray="5 4"/>'+
        '<text x="'+(Number(limitX)+5)+'" y="'+(bottom-9)+'" style="font-size:10.5px">ν &gt; 1/3 전단 음수</text>'
      : '<text x="'+((left+right)/2)+'" y="'+(Y(0)+15).toFixed(2)+'" text-anchor="middle" style="font-size:10.5px">대각 스프링 없음</text>';
    dom['stiffness-'+model].innerHTML = '<p class="sim-chart-title">'+MODELS[model]+'</p><svg viewBox="0 0 370 226" role="img" aria-label="'+MODELS[model]+'의 포아송비 대 스프링 강성">'+
      limit+grid+'<path d="M'+left+' '+top+' V'+bottom+'" class="sim-chart-axis" fill="none"/>'+lines+
      '<line data-part="guide" y1="'+top+'" y2="'+bottom+'" stroke="#1c4248" stroke-dasharray="3 3" opacity=".6"/>'+dots+
      '<text x="'+((left+right)/2)+'" y="'+(bottom+39)+'" text-anchor="middle">포아송비 ν</text>'+
      '<text x="14" y="'+middleY+'" text-anchor="middle" transform="rotate(-90 14 '+middleY+')">강성 ÷ E·t</text></svg>'+
      '<p class="sim-chart-key sim-load-chart-key">'+kinds.map(kind => '<span style="--key:'+SPRINGS[kind].color+'">'+SPRINGS[kind].name+'</span>').join('')+'</p>';
    // Pointing at either chart reads both at that Poisson ratio.
    const chart = dom['stiffness-'+model];
    chart.addEventListener('pointermove', event => {
      const box = chart.querySelector('svg').getBoundingClientRect();
      const nu = ((event.clientX-box.left)*370/box.width-left)/(right-left)*nuMax;
      stiffnessHover = Math.round(Math.max(0, Math.min(nuMax, nu))*200)/200;
      updateStiffnessChart();
    });
    chart.addEventListener('pointerleave', () => { stiffnessHover = null; updateStiffnessChart(); });
  }
}

// Markers and table at the pointed Poisson ratio, or else at the one played.
function updateStiffnessChart() {
  const {left,right,top,bottom,nuMax,yMin,yMax} = STIFFNESS;
  const nu = stiffnessHover ?? state.nu;
  const x = (left+(right-left)*Math.min(nu,nuMax)/nuMax).toFixed(2);
  const values = {};
  for (const model of Object.keys(MODELS)) {
    values[model] = relativeStiffness(model, nu);
    const chart = dom['stiffness-'+model], guide = chart.querySelector('[data-part="guide"]');
    guide.setAttribute('x1',x); guide.setAttribute('x2',x);
    for (const [kind, value] of Object.entries(values[model])) {
      const dot = chart.querySelector('[data-part="dot-'+kind+'"]');
      dot.setAttribute('cx',x);
      dot.setAttribute('cy',(bottom-(bottom-top)*(Math.max(yMin,Math.min(yMax,value))-yMin)/(yMax-yMin)).toFixed(2));
    }
  }
  const exact = {c11:1/(1-nu*nu), c12:nu/(1-nu*nu), c66:1/(2*(1+nu))};
  const combined = model => {
    const {normal, shear, diagonal = 0} = values[model];
    return {c11:normal+diagonal, c12:diagonal, c66:shear/2+diagonal};
  };
  const cell = (value, target) => '<td'+(target !== undefined && Math.abs(value-target) > 5e-5 ? ' class="is-off"' : '')+'>'+format(value,4)+'</td>';
  const springRow = kind => '<tr><th scope="row"><span class="sim-key-dot" style="--key:'+SPRINGS[kind].color+'"></span>'+SPRINGS[kind].name+'</th><td>—</td>'+
    Object.keys(MODELS).map(model => kind in values[model] ? cell(values[model][kind]) : '<td>없음</td>').join('')+'</tr>';
  const modulusRow = (key, name) => '<tr><th scope="row">'+name+'</th>'+cell(exact[key])+
    Object.keys(MODELS).map(model => cell(combined(model)[key], exact[key])).join('')+'</tr>';
  dom['stiffness-values'].innerHTML = '<table><caption>ν = '+nu.toFixed(3).replace(/0$/,'')+(stiffnessHover === null ? ' (재생 중인 값)' : ' (가리킨 값)')+' · E·t로 나눈 값 · 정확값은 평면응력</caption>'+
    '<thead><tr><th scope="col">항목</th><th scope="col">정확값</th><th scope="col">표준</th><th scope="col">대각</th></tr></thead><tbody>'+
    springRow('normal')+springRow('shear')+springRow('diagonal')+
    modulusRow('c11','C11 = 법선 + 대각')+modulusRow('c12','C12 = 대각')+modulusRow('c66','C66 = 전단/2 + 대각')+
    '</tbody></table><p>스프링 강성은 한 면의 스프링 합과 대각 스프링 한 개의 값입니다(정사각 요소). 아래 세 줄은 스프링이 합쳐져 만드는 재료 강성으로, 평면응력 정확값과 다른 칸은 색으로 표시했습니다. '+
    '포아송 효과는 C12에서 나옵니다. 표준 AEM은 C12가 0이라 옆으로 당겨도 세로 방향에 힘이 생기지 않습니다. 대각 스프링 AEM은 대각 스프링이 C12를 만들고, 그만큼 법선과 전단 스프링을 줄여 세 값을 모두 정확값에 맞춥니다. '+
    'ν = 1/3에서 전단 스프링이 0이 되고 그보다 크면 음수가 필요하므로, 논문은 세 스프링이 모두 양수인 0 &lt; ν &lt; 1/3을 적용 범위로 하고 ν = 0.10, 0.20, 0.30에서 검증했습니다.</p>';
}

function draw() {
  if (!fieldData || !scenes.length) return;
  const common = {
    nu:state.nu,selected:state.selected,progress:state.progress,interfaceDirection:state.interfaceDirection,
    data:fieldData,n:fieldData.n,scale,comparisonCases:activeCases(),
    showOriginal:dom.original.checked,showSprings:dom.springs.checked,showForces:dom.forces.checked,springIndex:state.springIndex,
    shade:dom.shade.value
  };
  for (const [index,scene] of scenes.entries()) {
    const inspected = index===state.inspected;
    if (!inspected) renderers[index].draw({...common,...scene,showDetail:false});
    dom['card-'+index].classList.toggle('is-inspected',inspected);
    dom['inspect-'+index].setAttribute('aria-pressed',String(inspected));
    dom['inspect-'+index].textContent = inspected ? '선택됨' : '연결면 보기';
    dom['response-'+index].innerHTML = responseMarkup(scene);
  }
  const scene = scenes[state.inspected];
  const result = renderers[state.inspected].draw({...common,...scene,showDetail:true});
  if (result) {
    const {n} = fieldData;
    dom.pair.textContent = scene.title+' · '+(state.selected%n+1)+'열 '+(Math.floor(state.selected/n)+1)+'행';
    const readings = [
      ['ux',result.uxMm,'mm'],['uy',result.uyMm,'mm'],['rotation',result.thetaMrad,'mrad'],
      ['opening',result.openingMm,'mm'],['slip',result.slipMm,'mm'],['diagonal-extension',result.diagonalExtensionMm,'mm'],
      ['normal-extension',result.normalExtensionMm,'mm'],['shear-extension',result.shearExtensionMm,'mm'],
      ['normal-force',result.normalForceN,'N',1],['shear-force',result.shearForceN,'N',1],['diagonal-force',result.diagonalForceN,'N',1],
      ['stress-x',result.stressXMPa,'MPa'],['stress-y',result.stressYMPa,'MPa'],['stress-xy',result.stressXYMPa,'MPa']
    ];
    for (const [key,value,label,digits] of readings) dom[key].textContent = unit(value,label,digits);
    const diagonalTo = Number.isInteger(result.diagonalNeighborIndex)
      ? ' → '+(result.diagonalNeighborIndex%n+1)+', '+(Math.floor(result.diagonalNeighborIndex/n)+1) : '';
    dom['diagonal-extension'].previousElementSibling.textContent = '대각 스프링 신장'+diagonalTo;
    dom['diagonal-force'].previousElementSibling.textContent = '대각 스프링 힘'+diagonalTo;
  }
  const percent = (state.progress*100).toFixed(1).replace(/\.0$/,'');
  dom.timeline.value = percent;
  dom.timeline.style.setProperty('--sim-pct',percent+'%');
  dom.progress.textContent = percent+'%';
  dom['current-load'].textContent = '표면력 '+unit(fieldData.traction_mpa*state.progress,'MPa',2);
  updateResponseChart();
}

function setProgress(value) {
  state.progress = Math.max(0,Math.min(1,value));
  draw();
}

function stopPlay() {
  state.playing = false;
  cancelAnimationFrame(animation);
  lastTime = undefined;
  if (dom.play) dom.play.textContent = '▶ 재생';
}

function step(time) {
  if (!state.playing) return;
  if (lastTime!==undefined) setProgress(state.progress + (time-lastTime)*Number(dom.speed.value)/8000);
  lastTime = time;
  if (state.progress>=1) stopPlay();
  else animation = requestAnimationFrame(step);
}

function togglePlay() {
  if (state.playing) {stopPlay();return;}
  if (state.progress>=1) setProgress(0);
  state.playing = true;
  dom.play.textContent = 'Ⅱ 일시정지';
  animation = requestAnimationFrame(step);
}
