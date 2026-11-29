/**
 * Input presets of the "해석 입력 만들기" dialog.
 *
 * The values repeat the example inputs shipped with the original program
 * (inputs/panel_paper.txt, panel_quick.txt, wall_paper.txt, wall_quick.txt;
 * copies are in dist/data/). test-parser.mjs compares them with those files,
 * so a change on either side is caught by `node test-parser.mjs`.
 */
const COMMON = {size: 3, thickness: 0.2, e: 30, traction: 5, springs: 5};

export const PRESETS = Object.freeze({
  paper: Object.freeze({
    panel: {...COMMON, nus: [0.1, 0.2, 0.3], meshes: [10, 20, 40, 80]},
    wall: {...COMMON, nus: [0.1, 0.2, 0.3], meshes: [20, 40, 80, 160],
      fem: [50, 100, 200], extrap: [40, 80, 160], same: 'yes'}
  }),
  quick: Object.freeze({
    panel: {...COMMON, nus: [0.2], meshes: [10, 20]},
    wall: {...COMMON, nus: [0.2], meshes: [10, 20, 40],
      fem: [10, 20, 40], extrap: [10, 20, 40], same: 'yes'}
  })
});

const numbers = text => String(text ?? '').split(',').map(item => Number(item.trim()));
const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Name the preset whose values equal the given form values, or 'custom'.
 * `values` holds the raw strings of the form fields.
 */
export function matchPreset(caseType, values) {
  for (const [name, cases] of Object.entries(PRESETS)) {
    const preset = cases[caseType];
    if (!preset) continue;
    const scalars = ['size', 'thickness', 'e', 'traction', 'springs']
      .every(key => Number(values[key]) === preset[key]);
    if (!scalars || !sameList(numbers(values.nus), preset.nus) ||
        !sameList(numbers(values.meshes), preset.meshes)) continue;
    if (caseType === 'wall') {
      const extrap = String(values.extrap ?? '').trim().toLowerCase();
      const extrapMatches = extrap && extrap !== 'none' && sameList(numbers(extrap), preset.extrap);
      if (!sameList(numbers(values.fem), preset.fem) || !extrapMatches || values.same !== preset.same) continue;
    }
    return name;
  }
  return 'custom';
}
