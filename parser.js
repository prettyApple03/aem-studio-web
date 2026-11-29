/** Strict, dependency-free reader for run_aem2d.py UTF-8 reports. */
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const PANEL = ['n', 'model', 'epsilon_x', 'e_x[%]', 'R_y', '1-R_y', 'sigma_y[MPa]', 'R_top[N]', 'R_bottom[N]', 'residual'];
const WALL = ['model', 'n', 'DOF', 'u_x_mm', 'error_pct'];
const Q4 = ['n', 'DOF', 'u_corner_mm'];
const EXTRA = ['model', 'p', 'u_limit_mm', 'limit_error_pct'];
const SAME = ['model', 'n', 'x_m', 'y_m', 'Q4_center_mm', 'total_pct', 'matched_pct', 'position_pp'];
const CONVERGENCE = ['n_coarse', 'n_fine', 'p(|e_x|)', 'p(|1-R_y|)'];

function fail(message, line) { throw new Error(`${line ? `${line}행: ` : ''}${message}`); }
function numeric(token, label, line, nullable = false) {
  if (nullable && token === 'N/A') return null;
  if (!NUMBER.test(token) || !Number.isFinite(Number(token))) fail(`${label}에 유한한 숫자가 필요합니다.`, line);
  return Number(token);
}
function numberList(value, label, integers = false) {
  const out = value.split(',').map(v => numeric(v.trim(), label));
  if (!out.length || new Set(out).size !== out.length) fail(`${label}에 중복 없는 목록이 필요합니다.`);
  if (integers && out.some((v, i) => !Number.isInteger(v) || v < 2 || (i > 0 && v <= out[i - 1]))) {
    fail(`${label}에는 2 이상의 서로 다른 정수를 오름차순으로 입력해야 합니다.`);
  }
  return out;
}
function validateInput(input) {
  const required = ['case', 'width_m', 'height_m', 'thickness_m', 'e_gpa', 'traction_mpa', 'poisson_ratios', 'aem_meshes', 'springs_per_face'];
  for (const key of required) if (!input[key]) fail(`결과 파일의 [INPUT]에 ${key} 항목이 없습니다.`);
  if (!['panel', 'wall'].includes(input.case)) fail('case는 panel 또는 wall이어야 합니다.');
  for (const key of ['width_m', 'height_m', 'thickness_m', 'e_gpa', 'traction_mpa']) {
    if (numeric(input[key], key) <= 0) fail(`${key}는 양수여야 합니다.`);
  }
  const w = Number(input.width_m), h = Number(input.height_m);
  if (Math.abs(w - h) > 1e-12 * Math.max(w, h)) fail('정사각 격자 결과는 width_m과 height_m이 같아야 합니다.');
  const nus = numberList(input.poisson_ratios, 'poisson_ratios');
  if (nus.some(nu => !(nu > 0 && nu < 1 / 3))) fail('포아송비는 0 < ν < 1/3 범위여야 합니다.');
  const meshes = numberList(input.aem_meshes, 'aem_meshes', true);
  const springs = numeric(input.springs_per_face, 'springs_per_face');
  if (!Number.isInteger(springs) || springs < 2) fail('springs_per_face는 2 이상의 정수여야 합니다.');
  let femMeshes = [];
  if (input.case === 'wall') {
    if (!input.fem_meshes || !input.aem_extrapolation || !input.same_point) fail('벽체 결과에 fem_meshes, aem_extrapolation, same_point가 필요합니다.');
    femMeshes = numberList(input.fem_meshes, 'fem_meshes', true);
    if (femMeshes.length !== 3 || femMeshes[1] !== 2 * femMeshes[0] || femMeshes[2] !== 2 * femMeshes[1]) fail('fem_meshes는 n, 2n, 4n 형식이어야 합니다.');
    if (!['yes', 'no'].includes(input.same_point)) fail('same_point는 yes 또는 no여야 합니다.');
    if (input.aem_extrapolation !== 'none') {
      const ext = numberList(input.aem_extrapolation, 'aem_extrapolation', true);
      if (ext.length !== 3 || ext[1] !== 2 * ext[0] || ext[2] !== 2 * ext[1] || ext.some(n => !meshes.includes(n))) fail('aem_extrapolation은 aem_meshes에 포함된 n, 2n, 4n 형식이어야 합니다.');
    }
  }
  return { nus, meshes, femMeshes };
}

function newGroup(nu) {
  return { nu, rows: [], convergence: [], q4: [], q4Reference: null, q4Order: null, extrapolation: [], samePoint: [], epsilonRef: null, sigmaRef: null, warnings: [] };
}
function matchesPrintedNu(inputNu, printedNu) {
  // run_aem2d.py records INPUT at .12g; panel_case.py/wall_case.py print .8g.
  // Include the smaller .12g rounding interval, which matters at .8g ties.
  if (inputNu === printedNu) return true;
  const exponent = Math.floor(Math.log10(inputNu));
  const tolerance = 0.5 * 10 ** (exponent - 7) + 0.5 * 10 ** (exponent - 11);
  return Math.abs(inputNu - printedNu) <= tolerance + Number.EPSILON * Math.abs(inputNu) * 4;
}
function parseRow(tokens, headers, line, nullable = false) {
  if (tokens.length !== headers.length) fail(`표의 열 수가 맞지 않습니다. ${headers.length}개 열이 필요합니다.`, line);
  const row = {};
  for (let i = 0; i < headers.length; i++) {
    const key = headers[i], token = tokens[i];
    if (key === 'model') {
      if (!['standard', 'diagonal'].includes(token)) fail('모델은 standard 또는 diagonal이어야 합니다.', line);
      row[key] = token;
    } else {
      row[key] = numeric(token, key, line, nullable && key.startsWith('p('));
      if (['n', 'n_coarse', 'n_fine', 'DOF'].includes(key) && (!Number.isInteger(row[key]) || row[key] < 1)) fail(`${key}는 양의 정수여야 합니다.`, line);
    }
  }
  return row;
}

/** Parse an original report. Raw column names and units are retained verbatim. */
export function parseReport(text, name = '') {
  if (typeof text !== 'string' || !text.trim()) fail('비어 있는 파일입니다. *_results.txt 결과 파일을 선택하세요.');
  if (text.length > 5_000_000) fail('결과 파일은 5 MB 이하로 선택하세요.');
  const raw = text.replace(/^\uFEFF/, '');
  if (!raw.includes('[INPUT]')) fail('AEM 결과 파일의 [INPUT] 구간이 없습니다. 입력 파일 대신 *_results.txt를 선택하세요.');
  const lines = raw.split(/\r?\n/), input = {}, groups = [];
  let inInput = false, group = null, mode = null, headers = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim(), lineNo = i + 1;
    if (!line) { if (inInput && Object.keys(input).length) inInput = false; continue; }
    if (line === '[INPUT]') { if (inInput || Object.keys(input).length) fail('[INPUT] 구간이 중복되었습니다.', lineNo); inInput = true; continue; }
    if (inInput) {
      const match = line.match(/^([a-z][a-z0-9_]*)\s*=\s*(.+)$/);
      if (!match) { inInput = false; } else {
        if (Object.hasOwn(input, match[1])) fail(`${match[1]} 항목이 중복되었습니다.`, lineNo);
        input[match[1]] = match[2].trim(); continue;
      }
    }
    const panelStart = line.match(/^nu\s*=\s*(\S+)\s*\|\s*epsilon_x_ref\s*=\s*(\S+)\s*\|\s*sigma_y_ref\s*\[MPa\]\s*=\s*(\S+)$/);
    const wallStart = line.match(/^=+\s*포아송비\s+nu\s*=\s*(\S+)\s*=+$/);
    if (panelStart || wallStart) {
      if (panelStart && input.case !== 'panel' || wallStart && input.case !== 'wall') fail('case와 결과 표 형식이 일치하지 않습니다.', lineNo);
      group = newGroup(numeric((panelStart || wallStart)[1], 'nu', lineNo));
      if (panelStart) {
        group.epsilonRef = numeric(panelStart[2], 'epsilon_x_ref', lineNo);
        group.sigmaRef = numeric(panelStart[3], 'sigma_y_ref', lineNo);
      }
      groups.push(group); mode = panelStart ? 'rows' : null; headers = null; continue;
    }
    if (!group) continue;
    const section = { '[Q4_REFERENCE]': 'q4', '[AEM_WALL]': 'rows', '[AEM_EXTRAPOLATION]': 'extrapolation', '[SAME_POINT_Q4]': 'samePoint' }[line];
    if (section) { mode = section; headers = null; continue; }
    if (line.startsWith('대각 스프링 AEM의 관측 수렴차수')) { mode = 'convergence'; headers = null; continue; }
    const qOrder = line.match(/^Q4 Richardson 외삽 수렴차수 p\s*=\s*(\S+)$/);
    if (qOrder) { group.q4Order = numeric(qOrder[1], 'Q4 수렴차수', lineNo); headers = null; continue; }
    const qRef = line.match(/^Q4 기준 변위 \[mm\]\s*=\s*(\S+)$/);
    if (qRef) { group.q4Reference = numeric(qRef[1], 'Q4 기준 변위', lineNo); headers = null; continue; }
    if (line.startsWith('주의:') || /^(?:standard|diagonal):/.test(line)) { group.warnings.push(line); continue; }
    if (!mode) continue;
    const expected = mode === 'rows' ? (input.case === 'panel' ? PANEL : WALL) : ({ q4: Q4, extrapolation: EXTRA, samePoint: SAME, convergence: CONVERGENCE })[mode];
    const tokens = line.split(/\s+/);
    if (tokens[0] === expected[0] && tokens[1] === expected[1]) {
      if (tokens.join('|') !== expected.join('|')) fail('인식할 수 없는 표 머리글입니다.', lineNo);
      headers = expected; continue;
    }
    if (headers && (/^(?:standard|diagonal)(?:\s|$)/.test(line) || NUMBER.test(tokens[0]) || /^(?:NaN|[+-]?Infinity)\b/i.test(line))) {
      group[mode].push(parseRow(tokens, headers, lineNo, mode === 'convergence'));
    }
  }
  const { nus, meshes, femMeshes } = validateInput(input);
  // Sections follow the INPUT order. Distinct inputs can have identical .8g
  // labels, so match by position and retain INPUT precision as the group key.
  if (groups.length !== nus.length || groups.some((g, i) => !matchesPrintedNu(nus[i], g.nu))) fail('[INPUT]의 포아송비 목록과 결과 구간이 일치하지 않습니다. 파일이 잘렸는지 확인하세요.');
  groups.forEach((g, i) => { g.reportedNu = g.nu; g.nu = nus[i]; });
  for (const g of groups) {
    if (g.rows.length !== meshes.length * 2) fail(`ν=${g.nu}: AEM 결과 행이 누락되거나 중복되었습니다.`);
    for (const model of ['standard', 'diagonal']) for (const n of meshes) {
      if (g.rows.filter(r => r.n === n && r.model === model).length !== 1) fail(`ν=${g.nu}: ${model}, n=${n} 결과가 누락되거나 중복되었습니다.`);
    }
    if (input.case === 'panel') {
      if (!(g.epsilonRef > 0) || !(g.sigmaRef > 0)) fail(`ν=${g.nu}: 패널 기준해가 유효하지 않습니다.`);
      if (g.convergence.length !== Math.max(0, meshes.length - 1) || g.convergence.some((r, i) => r.n_coarse !== meshes[i] || r.n_fine !== meshes[i + 1])) fail(`ν=${g.nu}: 패널 수렴차수 표가 누락되거나 격자 순서가 맞지 않습니다.`);
    } else {
      if (g.q4.length !== femMeshes.length || femMeshes.some(n => g.q4.filter(r => r.n === n).length !== 1)) fail(`ν=${g.nu}: Q4 기준 격자 결과가 누락되거나 중복되었습니다.`);
      if (g.q4Reference === null || g.q4Reference === 0) fail(`ν=${g.nu}: Q4 기준 변위가 없거나 0입니다.`);
      if (input.same_point === 'yes' && g.samePoint.length !== g.rows.length) fail(`ν=${g.nu}: 동일점 비교 결과가 누락되었습니다.`);
      if (input.same_point === 'yes') for (const row of g.rows) {
        if (g.samePoint.filter(r => r.n === row.n && r.model === row.model).length !== 1) fail(`ν=${g.nu}: 동일점 비교의 ${row.model}, n=${row.n} 행이 누락되거나 중복되었습니다.`);
      }
      if (input.aem_extrapolation !== 'none') for (const model of ['standard', 'diagonal']) {
        const count = g.extrapolation.filter(r => r.model === model).length;
        if (count > 1 || count === 0 && !g.warnings.some(w => w.startsWith(`${model}:`))) fail(`ν=${g.nu}: ${model} 외삽 결과 또는 외삽 생략 사유가 없습니다.`);
      }
    }
  }
  return { caseType: input.case, input, groups, raw, fileName: name || input.input_file?.replace(/\.txt$/i, '_results.txt') || 'aem_results.txt' };
}

/** Flatten every table into records; disjoint fields are intentionally retained. */
export function normalizeRows(report) {
  return report.groups.flatMap(g => ['rows', 'convergence', 'q4', 'extrapolation', 'samePoint'].flatMap(table => g[table].map(row => ({
    ...report.input,
    case: report.caseType, nu: g.nu, reportedNu: g.reportedNu ?? g.nu, table,
    q4Reference: g.q4Reference, q4Order: g.q4Order,
    epsilonRef: g.epsilonRef, sigmaRef: g.sigmaRef,
    ...row,
  }))));
}

export function reportToCSV(report) {
  const rows = normalizeRows(report), keys = [...new Set(rows.flatMap(Object.keys))];
  const escape = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return '\uFEFF' + [keys, ...rows.map(row => keys.map(key => row[key]))].map(row => row.map(escape).join(',')).join('\r\n');
}
