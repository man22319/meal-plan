// Regression: the time limit must apply inside a single LP solve, not only between B&B nodes.
// Run: node tests/solver_deadline.test.js   (a regression hangs, so CI should wrap it in `timeout`)
import assert from 'node:assert';
import fs from 'node:fs';

const sandbox = {};
new Function('window', 'self', 'exports', 'module',
  fs.readFileSync(new URL('../src/vendor/solver.js', import.meta.url), 'utf8'))(sandbox, sandbox);

const { models } = JSON.parse(fs.readFileSync(new URL('./fixtures/simplex_hang_models.json', import.meta.url)));
models.forEach((model, i) => {
  const t0 = Date.now();
  const raw = sandbox.solver.Solve(structuredClone(model));
  const ms = Date.now() - t0;
  const reason = sandbox.solver.lastSolvedModel.tableau.terminationReason;
  assert.ok(ms < model.options.timeout + 1500, `model ${i} overran: ${ms} ms`);
  assert.notStrictEqual(reason, 'INFEASIBLE', `model ${i}: a timeout must not be reported as infeasibility`);
  console.log(`[PASS] model ${i}: ${reason}, feasible=${raw.feasible}, ${ms} ms`);
});
