// Starting models. Units: m, GPa, MPa, kN, kN/m3.
// Boxes of supports and loads reach a little past the edge they pick, so they
// keep picking it when the element size changes.
const concrete = (nu = 0.2) => ({E: 30, nu, t: 0.2});
const pad = 0.05;

export const TEMPLATES = [
  {
    key: 'opening', name: '개구부 벽체', note: '창이 뚫린 벽 · 윗변에 횡력',
    model: {
      material: concrete(), mesh: {h: 0.1, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 4, h: 3}, {type: 'rect', x: 1.4, y: 0.9, w: 1.2, h: 1.2}],
      supports: [{kind: 'edge', box: [-pad, -pad, 4 + pad, pad], side: 'bottom', fix: [1, 1, 1]}],
      loads: [{kind: 'edge', box: [-pad, 3 - pad, 4 + pad, 3 + pad], side: 'top', qx: 1, qy: 0}]
    }
  },
  {
    key: 'wall', name: '횡력 벽체', note: '논문 예제 · 밑면 고정',
    model: {
      material: concrete(), mesh: {h: 0.15, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 3, h: 3}],
      supports: [{kind: 'edge', box: [-pad, -pad, 3 + pad, pad], side: 'bottom', fix: [1, 1, 1]}],
      loads: [{kind: 'edge', box: [3 - pad, -pad, 3 + pad, 3 + pad], side: 'right', qx: 5, qy: 0}]
    }
  },
  {
    key: 'panel', name: '구속 패널', note: '논문 예제 · 구속 인장',
    model: {
      material: concrete(0.3), mesh: {h: 0.15, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 3, h: 3}],
      supports: [
        {kind: 'edge', box: [-pad, -pad, pad, 3 + pad], side: 'left', fix: [1, 0, 0]},
        {kind: 'edge', box: [-pad, -pad, 3 + pad, pad], side: 'bottom', fix: [0, 1, 0]},
        {kind: 'edge', box: [-pad, 3 - pad, 3 + pad, 3 + pad], side: 'top', fix: [0, 1, 0]}
      ],
      loads: [{kind: 'edge', box: [3 - pad, -pad, 3 + pad, 3 + pad], side: 'right', qx: 5, qy: 0}]
    }
  },
  {
    key: 'tension', name: '자유 인장', note: '포아송 효과 확인 · 일축 인장',
    model: {
      material: concrete(0.3), mesh: {h: 0.1, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 3, h: 2}],
      supports: [
        {kind: 'edge', box: [-pad, -pad, pad, 2 + pad], side: 'left', fix: [1, 0, 0]},
        {kind: 'point', x: 0.01, y: 1.01, fix: [0, 1, 0]}
      ],
      loads: [{kind: 'edge', box: [3 - pad, -pad, 3 + pad, 2 + pad], side: 'right', qx: 5, qy: 0}]
    }
  },
  {
    key: 'hole', name: '구멍 뚫린 판', note: '원형 구멍 · 일축 인장',
    model: {
      material: concrete(0.3), mesh: {h: 0.05, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 4, h: 2}, {type: 'circle', cx: 2, cy: 1, r: 0.4}],
      supports: [
        {kind: 'edge', box: [-pad, -pad, pad, 2 + pad], side: 'left', fix: [1, 0, 0]},
        {kind: 'point', x: 0.01, y: 0.01, fix: [0, 1, 0]}
      ],
      loads: [{kind: 'edge', box: [4 - pad, -pad, 4 + pad, 2 + pad], side: 'right', qx: 10, qy: 0}]
    }
  },
  {
    key: 'bracket', name: 'L형 브래킷', note: '윗변 고정 · 끝단 전단',
    model: {
      material: concrete(), mesh: {h: 0.1, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 3, h: 3}, {type: 'rect', x: 1.2, y: 1.2, w: 1.8, h: 1.8}],
      supports: [{kind: 'edge', box: [-pad, 3 - pad, 1.2 + pad, 3 + pad], side: 'top', fix: [1, 1, 1]}],
      loads: [{kind: 'edge', box: [3 - pad, -pad, 3 + pad, 1.2 + pad], side: 'right', qx: 0, qy: -1}]
    }
  },
  {
    key: 'cantilever', name: '외팔보', note: '왼쪽 고정 · 끝단 전단',
    model: {
      material: concrete(), mesh: {h: 0.1, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 4, h: 1}],
      supports: [{kind: 'edge', box: [-pad, -pad, pad, 1 + pad], side: 'left', fix: [1, 1, 1]}],
      loads: [{kind: 'edge', box: [4 - pad, -pad, 4 + pad, 1 + pad], side: 'right', qx: 0, qy: -0.5}]
    }
  },
  {
    key: 'beam', name: '단순보', note: '양끝 지지 · 윗변 등분포하중',
    model: {
      material: concrete(), mesh: {h: 0.1, springs: 5},
      shapes: [{type: 'rect', x: 0, y: 0, w: 5, h: 1.2}],
      supports: [
        {kind: 'edge', box: [-pad, -pad, 0.2 + pad, pad], side: 'bottom', fix: [1, 1, 0]},
        {kind: 'edge', box: [4.8 - pad, -pad, 5 + pad, pad], side: 'bottom', fix: [0, 1, 0]}
      ],
      loads: [{kind: 'edge', box: [-pad, 1.2 - pad, 5 + pad, 1.2 + pad], side: 'top', qx: 0, qy: -0.5}]
    }
  }
];

export function templateModel(key) {
  const found = TEMPLATES.find(t => t.key === key) || TEMPLATES[0];
  const model = JSON.parse(JSON.stringify(found.model));
  for (const shape of model.shapes) shape.op = 'auto';      // a shape inside another one is a hole
  model.version = 1; model.name = found.name; model.gravity = {on: false, gamma: 24};
  return model;
}
