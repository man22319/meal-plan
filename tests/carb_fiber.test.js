// Carbohydrate, fiber and energy accounting. Run: node tests/carb_fiber.test.js
// Convention: `carbs` is TOTAL carbohydrate; `fiber` is a separate quantity and is never subtracted from it.
import assert from 'node:assert';
import fs from 'node:fs';

const sandbox = {};
new Function('window', 'self', 'exports', 'module',
  fs.readFileSync(new URL('../src/vendor/solver.js', import.meta.url), 'utf8'))(sandbox, sandbox);
globalThis.solver = sandbox.solver;
const { solveModel } = await import('../src/solver/solver.js');
const { buildDietMilpModel } = await import('../src/solver/solverModel.js');
const { Validation } = await import('../src/core/validation.js');

const food = (id, calories, protein, carbs, fat, fiber, extra = {}) => ({
  id, name: id, servingSize: 100, unit: 'g', calories, protein, carbs, fat, fiber, sodium: 10, potassium: 100,
  minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', ...extra
});
const state = (ingredients, targets, extra = {}) => ({
  ingredients, targets, targetModes: { calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact', fiber: 'min' },
  meals: [{ id: 'plan', name: 'Plan', pct: 100 }], mealConstraints: { minIngredients: 0, maxIngredients: 12 },
  weights: { calories: 1, protein: 1, carbs: 0.5, fat: 0.5, macroReconciliation: 0.5, preference: 0 },
  penalties: { simplicity: 0, quantity: 0, boundaryExcess: 0 }, customFoods: [], actuals: {}, eatenItems: {}, ...extra
});
const solve = s => { const r = solveModel(s, { validate: false }); assert.ok(r.feasible, String(r.errors)); return r; };
const items = r => r.result.mealResults[0].items;
const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-4, `${label}: ${a} != ${b}`);
const KEYS = ['calories', 'protein', 'carbs', 'fat', 'fiber'];

// Returned totals must equal (a) a recomputation from returned quantities and (b) the optimizer's coefficients.
function checkTotals(s, r) {
  const { model, ingredients } = buildDietMilpModel(s);
  for (const k of KEYS) {
    const recomputed = items(r).reduce((sum, it) => {
      const f = s.ingredients.find(x => x.id === it.id);
      return sum + (it.quantity / f.servingSize) * f[k];
    }, 0);
    close(r.result.totals[k], recomputed, `${k} recomputed`);
    if (k !== 'fiber') {
      const solverSum = ingredients.reduce((sum, _, i) => sum + (model.variables[`x_${i}`]?.[`daily_${k}`] || 0) * (r.raw[`x_${i}`] || 0), 0);
      close(r.result.totals[k], solverSum, `${k} solver`);
    }
  }
}

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`[PASS] ${name}`); } catch (e) { failed++; console.log(`[FAIL] ${name}: ${e.message}`); }
};

test('the 4/4/9 tie-breaker cannot override a plan that meets every target (high-fiber food)', () => {
  const s = state([food('wrap', 90, 5, 30, 3, 20), food('plain', 90, 5, 10.75, 3, 0)], { calories: 90, protein: 5, carbs: 30, fat: 3 });
  const r = solve(s);
  close(r.result.totals.carbs, 30, 'carbs');
  close(r.result.totals.fiber, 20, 'fiber stays separate');
  checkTotals(s, r);
});

test('tie-breaker weight is untouched on ordinary targets', () => {
  const s = state([food('rice', 130, 3, 28, 0, 1)], { calories: 1750, protein: 150, carbs: 170, fat: 50 });
  close(buildDietMilpModel(s).model.variables.e_macroKcal.cost, 0.5 / 1750, 'cost');
});

test('mixed plan: high, low, zero fiber; per-100 g and per-serving bases; fractional and discrete portions', () => {
  const s = state([
    food('beans', 127, 8.7, 22.8, 0.5, 7.4), food('chicken', 165, 31, 0, 3.6, 0),
    food('bar', 190, 12, 24, 7, 14, { servingSize: 55, quantityMode: 'discrete' }),
    food('juice', 90, 0, 27, 0, 0, { servingSize: 240, unit: 'mL' })
  ], { calories: 1400, protein: 110, carbs: 160, fat: 30, fiber: 30 });
  const r = solve(s);
  checkTotals(s, r);
  const bar = items(r).find(i => i.id === 'bar');
  if (bar) assert.ok(Math.abs(bar.servings - Math.round(bar.servings)) < 1e-6);
});

test('fiber coefficient is fiber per serving; it is never netted out of carbs', () => {
  const s = state([food('bran', 100, 4, 25, 1, 20)], { calories: 100, protein: 4, carbs: 25, fat: 1, fiber: 25 });
  const bands = { fiber: { enabled: true, lower: 25, weight: 1 } };
  const { model, nutrientBands } = buildDietMilpModel(s, { nutrientBands: bands });
  const p = nutrientBands.participants[0];
  close(model.variables.x_0[p.lowerConstraintName], 20 / p.dL, 'fiber coefficient');
  close(model.variables.x_0.daily_carbs, 25, 'total carbs coefficient');
});

test('unknown fiber is excluded from fiber optimization; measured zero is not', () => {
  const s = state([food('unknown', 100, 5, 20, 0, ''), food('zero', 100, 5, 20, 0, 0)], { calories: 100, protein: 5, carbs: 20, fat: 1, fiber: 10 });
  const { nutrientBands } = buildDietMilpModel(s, { nutrientBands: { fiber: { enabled: true, lower: 10, weight: 1 } } });
  assert.deepStrictEqual(nutrientBands.missingDataByNutrient.fiber, ['unknown']);
});

test('unknown fiber in a plan leaves total fiber unknown, not zero', () => {
  const r = solve(state([food('unknown', 100, 5, 20, 1, null)], { calories: 200, protein: 10, carbs: 40, fat: 2 }));
  assert.strictEqual(r.result.totals.fiber, null);
  assert.strictEqual(r.result.totals.fiberUnknown, true);
});

test('a blank macro is not planned as zero and validation names it', () => {
  const s = state([food('blank', 100, 5, '', 1, 0), food('rice', 130, 3, 28, 0, 1)], { calories: 400, protein: 20, carbs: 40, fat: 4 });
  assert.ok(!items(solve(s)).some(i => i.id === 'blank'));
  assert.ok(Validation.validateIngredients(s).some(e => /blank.*carbs is blank/.test(e)));
  s.ingredients[0].availability = 'out';
  assert.deepStrictEqual(Validation.validateIngredients(s), []);
  s.actuals = { plan_blank: { actualQuantity: 100 } };
  assert.ok(Validation.validateIngredients(s).some(e => /carbs is blank/.test(e)));
});

test('custom food with unknown carbs stays unknown in combined totals and is not marked met', () => {
  const r = solve(state([food('rice', 130, 3, 28, 0, 1)], { calories: 260, protein: 6, carbs: 56, fat: 1 }, {
    customFoods: [{ id: 'cf1', name: 'snack', calories: 100, protein: 1, carbs: null, fat: 2, amountEaten: 1, servings: 1, meal: 'plan' }]
  }));
  assert.strictEqual(r.result.combinedTotals.carbsUnknown, true);
  assert.strictEqual(r.result.combinedDeviations.carbs.state, 'unevaluable');
});

test('partial consumption is scaled for carbs and fiber', () => {
  const s = state([food('beans', 127, 8.7, 22.8, 0.5, 7.4)], { calories: 300, protein: 20, carbs: 50, fat: 2 }, {
    eatenItems: { plan_beans: { plannedQuantity: 200, eatenQuantity: 37.5, lockQuantity: 37.5, isLocked: true } }
  });
  const r = solve(s);
  close(r.result.totals.carbs, 0.375 * 22.8, 'carbs');
  close(r.result.totals.fiber, 0.375 * 7.4, 'fiber');
  checkTotals(s, r);
});

test('label rounding and 4/4/9 mismatches leave reported calories as the energy value', () => {
  const s = state([food('kind', 250, 12, 17, 18, 5), food('slate', 150, 32, 2, 0.5, 2)], { calories: 400, protein: 44, carbs: 19, fat: 18.5 });
  const r = solve(s);
  close(r.result.totals.calories, 400, 'reported kcal');
  close(r.result.totals.carbs, 19, 'carbs');
  checkTotals(s, r);
});

if (failed) process.exitCode = 1;
