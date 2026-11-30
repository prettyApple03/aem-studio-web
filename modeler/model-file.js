export const SIDE_NAMES = {right: '오른쪽 면', top: '위 면', left: '왼쪽 면', bottom: '아래 면', 'right+top': '오른쪽 위 경사면', 'top+left': '왼쪽 위 경사면', 'left+bottom': '왼쪽 아래 경사면', 'right+bottom': '오른쪽 아래 경사면', all: '모든 바깥 면'};

export function normaliseModel(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.shapes)) throw new Error('AEM Studio 모델 파일이 아닙니다.');
  const num = (v, fallback) => Number.isFinite(+v) ? +v : fallback;
  const model = {
    version: 1, name: typeof raw.name === 'string' ? raw.name.slice(0, 80) : '',
    material: {E: num(raw.material?.E, 30), nu: Math.min(.33, Math.max(0, num(raw.material?.nu, .2))), t: num(raw.material?.t, .2)},
    mesh: {h: num(raw.mesh?.h, .1), springs: Math.max(2, Math.min(20, Math.round(num(raw.mesh?.springs, 5))))},
    shapes: [], supports: [], loads: [],
    gravity: {on: !!raw.gravity?.on, gamma: num(raw.gravity?.gamma, 24)}
  };
  if (!(model.material.E > 0) || !(model.material.t > 0) || !(model.mesh.h > 0)) throw new Error('재료나 요소 크기 값이 올바르지 않습니다.');
  for (const s of raw.shapes) {
    const op = s.op === 'sub' || s.op === 'add' ? s.op : 'auto';
    if (s.type === 'rect' && num(s.w, 0) > 0 && num(s.h, 0) > 0) model.shapes.push({type: 'rect', op, x: num(s.x, 0), y: num(s.y, 0), w: +s.w, h: +s.h});
    else if (s.type === 'circle' && num(s.r, 0) > 0) model.shapes.push({type: 'circle', op, cx: num(s.cx, 0), cy: num(s.cy, 0), r: +s.r});
    else if (s.type === 'poly' && Array.isArray(s.points) && s.points.length >= 2) {
      const points = s.points.map(p => [num(p[0], 0), num(p[1], 0)]);
      const bulges = Array.isArray(s.bulges) ? points.map((_, k) => Math.max(-50, Math.min(50, num(s.bulges[k], 0)))) : null;
      const curved = !!bulges && bulges.some(Boolean);
      if (points.length >= 3 || curved || s.open) model.shapes.push({type: 'poly', op, points, ...(curved ? {bulges} : {}), ...(s.open ? {open: true} : {})});
    }
  }
  const box = (b) => Array.isArray(b) && b.length === 4 && b.every(v => Number.isFinite(+v)) ? b.map(Number) : null;
  const side = (s) => SIDE_NAMES[s] ? s : 'all';
  const edge = (item) => box(item.line) ? {line: box(item.line)} : box(item.box) ? {box: box(item.box)} : null;
  for (const s of raw.supports || []) {
    const fix = Array.isArray(s.fix) ? [s.fix[0] ? 1 : 0, s.fix[1] ? 1 : 0, s.fix[2] ? 1 : 0] : [1, 1, 1];
    if (s.kind === 'point') model.supports.push({kind: 'point', x: num(s.x, 0), y: num(s.y, 0), fix});
    else if (edge(s)) model.supports.push({kind: 'edge', ...edge(s), side: side(s.side), fix});
  }
  for (const l of raw.loads || []) {
    if (l.kind === 'point') model.loads.push({kind: 'point', x: num(l.x, 0), y: num(l.y, 0), fx: num(l.fx, 0), fy: num(l.fy, 0)});
    else if (edge(l)) model.loads.push({kind: 'edge', ...edge(l), side: side(l.side), qx: num(l.qx, 0), qy: num(l.qy, 0)});
  }
  return model;
}
