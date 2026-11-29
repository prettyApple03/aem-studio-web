const LIMITS = Object.freeze({bytes:48 * 1024 * 1024, mesh:160, springs:30, ratios:24});
// panel and wall are the benchmark cases; free tension is the supplementary one.
const CASES = ['panel', 'wall', 'free'];
const MODELS = ['standard', 'diagonal'];
const PARAMETERS = ['width_m', 'height_m', 'thickness_m', 'e_gpa', 'traction_mpa'];
// Edge sums that are meaningful for each case. The panel has always exported
// its three; baseX_N of the wall is newer, so older wall files lack it. Other
// sums that older files carry for the wall and for free tension are not kept.
const REACTIONS = {
  panel: {required: ['topY_N', 'bottomY_N', 'leftX_N'], optional: []},
  wall: {required: [], optional: ['baseX_N']},
  free: {required: [], optional: ['leftX_N']}
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function requireField(condition, reason) {
  if (!condition) throw new Error(reason);
}

export function parseFieldData(json) {
  const data = JSON.parse(json.replace(/^\uFEFF/, ''));
  requireField(object(data) && data.schemaVersion === 1,
    '지원하는 변위장 JSON 형식이 아닙니다. export_aem_field.py로 다시 저장해 주세요.');
  requireField(Number.isInteger(data.n) && data.n >= 2 && data.n <= LIMITS.mesh,
    '한 변에 2~160개 요소가 있는 정사각 격자를 선택해 주세요.');
  requireField(Number.isInteger(data.springs_per_face) && data.springs_per_face >= 2 &&
    data.springs_per_face <= LIMITS.springs, '요소 면당 스프링 수는 2~30이어야 합니다.');
  for (const key of PARAMETERS) {
    requireField(Number.isFinite(data[key]) && data[key] > 0, `${key} 값이 유효한 양수가 아닙니다.`);
  }
  requireField(Math.abs(data.width_m - data.height_m) <= 1e-12 * Math.max(data.width_m, data.height_m),
    '폭과 높이가 같은 모델만 재생할 수 있습니다.');
  requireField(Number.isFinite(data.e_gpa * 1e9 * data.thickness_m) &&
    Number.isFinite(data.traction_mpa * 1e6), '재료 또는 하중 범위가 너무 큽니다.');
  requireField(object(data.fields), '요소별 변위와 회전 데이터가 빠져 있습니다.');
  const cases = Object.keys(data.fields);
  requireField(cases.length > 0 && cases.every(key => CASES.includes(key)),
    '지원하는 하중 조건은 구속 패널, 횡력 벽체, 자유 인장입니다.');

  const fields = {};
  const reactions = {};
  const valueCount = 3 * data.n ** 2;
  for (const caseType of cases) {
    const solutions = data.fields[caseType];
    requireField(object(solutions) && MODELS.every(model => object(solutions[model])),
      `${caseType}의 표준·대각 스프링 해가 모두 있어야 합니다.`);
    fields[caseType] = {};
    reactions[caseType] = {};
    for (const model of MODELS) {
      const entries = Object.entries(solutions[model]);
      requireField(entries.length > 0 && entries.length <= LIMITS.ratios,
        '포아송비는 한 파일에 1~24개까지 가져올 수 있습니다.');
      const normalized = {};
      const reactionModel = {};
      for (const [ratio, values] of entries) {
        const nu = Number(ratio);
        requireField(nu > 0 && nu < 1 / 3 && !Object.hasOwn(normalized, String(nu)),
          `포아송비 ${ratio}가 범위를 벗어나거나 중복됩니다.`);
        requireField(Array.isArray(values) && values.length === valueCount &&
          values.every(value => Number.isFinite(value) && Number.isFinite(value * 2000)),
          `${caseType} / ${model} / ν=${ratio}의 요소별 변위·회전 수치가 올바르지 않습니다.`);
        normalized[String(nu)] = values;
        const summary = data.reactions?.[caseType]?.[model]?.[ratio];
        if (summary !== undefined) {
          const {required, optional} = REACTIONS[caseType];
          const present = optional.filter(key => summary?.[key] !== undefined);
          requireField(object(summary) && [...required, ...present].every(key => Number.isFinite(summary[key])),
            `${caseType} / ${model} / ν=${ratio}의 반력 값이 올바르지 않습니다.`);
          reactionModel[String(nu)] = Object.fromEntries([...required, ...present].map(key => [key, summary[key]]));
        }
      }
      fields[caseType][model] = normalized;
      reactions[caseType][model] = reactionModel;
    }
    const standardRatios = Object.keys(fields[caseType].standard);
    const diagonalRatios = fields[caseType].diagonal;
    requireField(standardRatios.length === Object.keys(diagonalRatios).length &&
      standardRatios.every(key => Object.hasOwn(diagonalRatios,key)),
      `${caseType}의 두 모델에 같은 포아송비 해가 있어야 합니다.`);
  }
  return {
    schemaVersion: 1, n: data.n, springs_per_face: data.springs_per_face,
    ...Object.fromEntries(PARAMETERS.map(key => [key, data[key]])),
    fields, reactions
  };
}

export async function readFieldFile(file) {
  requireField(file.size <= LIMITS.bytes, '최대 48 MB까지 읽을 수 있습니다.');
  try {
    return parseFieldData(await file.text());
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('JSON 형식을 읽을 수 없습니다.');
    throw error;
  }
}
