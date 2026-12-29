// Regression tests for the single-plan formulation. Run: node tests/single_plan.test.js
import assert from 'node:assert';
import fs from 'node:fs';

const sandbox = {};
new Function('window', 'self', 'exports', 'module',
  fs.readFileSync(new URL('../src/vendor/solver.js', import.meta.url), 'utf8'))(sandbox, sandbox);
globalThis.solver = sandbox.solver;
const { solveModel } = await import('../src/solver/solver.js');
const { buildDietMilpModel } = await import('../src/solver/solverModel.js');
const { toSinglePlan } = await import('../src/core/singlePlan.js');

const food = (id, calories, protein, carbs, fat, extra = {}) => ({
  id, name: id, servingSize: 100, unit: 'g', calories, protein, carbs, fat, fiber: 2, sodium: 100, potassium: 200,
  minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', ...extra
});
const pantry = [food('chicken', 165, 31, 0, 4), food('rice', 130, 3, 28, 0), food('oil', 884, 0, 0, 100)];
const base = (over = {}) => structuredClone({
  ingredients: pantry, targets: { calories: 1500, protein: 120, carbs: 150, fat: 45 },
  targetModes: { calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact' },
  meals: [{ id: 'plan', name: 'Plan', pct: 100 }], mealConstraints: { minIngredients: 0, maxIngredients: 12 },
  weights: { calories: 5, protein: 5, carbs: 4, fat: 5, macroReconciliation: 0.5, preference: 3.8 },
  penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
  customFoods: [], actuals: {}, eatenItems: {}, ...over
});
const items = r => r.result.mealResults[0].items;
let failed = 0;
function test(name, fn) {
  try { fn(); console.log(`[PASS] ${name}`); } catch (e) { failed++; console.log(`[FAIL] ${name}: ${e.message}`); }
}

test('model has one variable per ingredient and no meal terms', () => {
  const meals = ['a', 'b', 'c'].map(id => ({ id, name: id, pct: 33 }));
  const { model } = buildDietMilpModel(base({ meals }));
  assert.strictEqual(Object.keys(model.variables).filter(k => k.startsWith('x_')).length, 3);
  assert.ok(![...Object.keys(model.variables), ...Object.keys(model.constraints)].some(k => /meal|^md[PM]/.test(k)));
});

test('totals equal an independent recomputation, including tiny portions', () => {
  for (const enabled of [false, true]) {
    const r = solveModel(base({
      targets: { calories: 1500, protein: 120, carbs: 150, fat: 45, fiber: 10, sodium: 2000, potassium: 1500 },
      micronutrientOptimization: { enabled, weight: 1 }
    }));
    assert.ok(r.feasible);
    for (const k of ['calories', 'protein', 'carbs', 'fat']) {
      const sum = items(r).reduce((s, it) => s + (it.quantity / 100) * pantry.find(f => f.id === it.id)[k], 0);
      assert.ok(Math.abs(sum - r.result.totals[k]) < 1e-9, `${k} enabled=${enabled}`);
    }
    for (const i of pantry.keys()) {
      const x = Object.entries(r.raw).find(([k]) => k === `x_${i}`)?.[1] || 0;
      assert.ok(x <= 1e-6 || items(r).length >= 1);
    }
    assert.strictEqual(r.result.omittedItems.length, 0);
  }
});

test('serving maximum and ingredient limit hold for the whole plan', () => {
  const r = solveModel(base({ mealConstraints: { minIngredients: 0, maxIngredients: 2 }, targets: { calories: 4000, protein: 400, carbs: 300, fat: 100 } }));
  assert.ok(r.feasible);
  assert.ok(items(r).length <= 2);
  items(r).forEach(it => assert.ok(it.quantity <= 500 + 1e-6));
});

test('eaten portions from several old meals are summed and locked', () => {
  const s = base({
    meals: [{ id: 'm1', name: 'B', pct: 50 }, { id: 'm2', name: 'L', pct: 50 }],
    actuals: { m1_rice: { actualQuantity: 60, plannedQuantityAtRecord: 60 }, m2_rice: { actualQuantity: 40, plannedQuantityAtRecord: 80 }, gone_oil: { actualQuantity: 5, plannedQuantityAtRecord: 5 } }
  });
  const r = solveModel(s);
  assert.ok(Math.abs(items(r).find(i => i.id === 'rice').quantity - 100) < 1e-6);
  assert.ok(Math.abs(items(r).find(i => i.id === 'oil').quantity - 5) < 1e-6);
  const once = toSinglePlan(s);
  assert.deepStrictEqual(toSinglePlan({ ...s, ...once }).actuals, once.actuals, 'idempotent');
});

test('partial consumption stays locked', () => {
  const s = base({ eatenItems: { plan_chicken: { plannedQuantity: 200, eatenQuantity: 50, lockQuantity: 50, isLocked: true } } });
  assert.ok(Math.abs(items(solveModel(s)).find(i => i.id === 'chicken').quantity - 50) < 1e-6);
});

test('conflicting targets still give a plan; empty pantry gives none of the food', () => {
  assert.ok(solveModel(base({ targets: { calories: 500, protein: 200, carbs: 200, fat: 100 } })).feasible);
  const empty = solveModel(base({ ingredients: [] }), { validate: false });
  assert.ok(!empty.feasible || items(empty).length === 0);
});

test('an impossible hard limit is infeasible, not a timeout', () => {
  const s = base({ ingredients: [food('a', 100, 10, 10, 2, { minServings: 1 })], mealConstraints: { minIngredients: 2, maxIngredients: 3 } });
  const r = solveModel(s, { validate: false });
  assert.strictEqual(r.feasible, false);
  assert.ok(!/TIMEOUT/.test(String(r.solverStatus)), String(r.solverStatus));
});

if (failed) process.exitCode = 1;

{
  const { getCustomFoodsForMeal } = await import('../src/core/customFoods.js');
  const assert = (await import('node:assert')).default;
  const plan = [{ id: 'plan', name: 'Plan', pct: 100 }];
  const foods = [null, '', 'unassigned', 'Lunch', 'plan'].map((meal, i) => ({ id: `cf${i}`, meal }));
  assert.strictEqual(getCustomFoodsForMeal(plan[0], foods, plan).length, foods.length,
    'every custom food belongs to the single plan');
  console.log('[PASS] single plan claims every custom food');
}
