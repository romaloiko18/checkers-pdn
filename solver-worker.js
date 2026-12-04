// Runs the solver off the page thread so the page stays responsive.
/* global importScripts, Rules, Solver */
importScripts('rules.js?v=17', 'solver.js?v=17');

self.onmessage = (e) => {
  const { variant, fen, goal, timeMs } = e.data;
  const R = Rules.forVariant(variant);
  try {
    const result = Solver.solve(R, R.fromFEN(fen), goal, {
      timeMs,
      onProgress: (p) => self.postMessage({ type: 'progress', nodes: p.nodes }),
    });
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'done', result: { status: 'error', reason: err.message } });
  }
};
