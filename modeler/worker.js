// Runs the solutions off the page thread: all three, or the ones named in `only`.
import {analyse, summarise, ModelError} from './core.js';

self.onmessage = ({data}) => {
  const {id, model, only, study} = data;
  const started = performance.now();
  try {
    let last = 0;
    const result = analyse(model, {only, onProgress: (fraction) => {
      const now = performance.now();
      if (now - last > 120) { last = now; self.postMessage({id, progress: fraction}); }
    }});
    if (study) {                       // one mesh of the convergence study: only its summary goes back
      self.postMessage({id, ok: true, seconds: (performance.now() - started) / 1000, summary: {...summarise(result.mesh, result, study.point), loaded: result.loaded}});
      return;
    }
    const pick = (r) => r && ({u: r.u, stress: r.stress, reaction: r.reaction, reactionSum: r.reactionSum, residual: r.residual, meanStrain: r.meanStrain, iterations: r.iterations, work: r.work});
    const out = {
      id, ok: true, seconds: (performance.now() - started) / 1000, count: result.mesh.count,
      totals: result.conditions.totals, loaded: result.loaded, femSkipped: result.femSkipped,
      standard: pick(result.standard), diagonal: pick(result.diagonal),
      fem: result.fem ? {centre: result.fem.centre, stress: result.fem.stress, reactionSum: result.fem.reactionSum, meanStrain: result.fem.meanStrain, iterations: result.fem.iterations, work: result.fem.work} : null
    };
    const buffers = [out.standard, out.diagonal].filter(Boolean).flatMap(r => [r.u.buffer, r.stress.buffer, r.reaction.buffer]);
    if (out.fem) buffers.push(out.fem.centre.buffer, out.fem.stress.buffer);
    self.postMessage(out, buffers);
  } catch (error) {
    if (error instanceof ModelError) self.postMessage({id, ok: false, code: error.code, message: error.message, detail: error.detail});
    else self.postMessage({id, ok: false, code: 'internal', message: '계산 중 오류가 났습니다: ' + (error && error.message || error)});
  }
};
