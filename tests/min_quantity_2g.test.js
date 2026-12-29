// ══════════════════════════════════════════════════════════════════
// ABSOLUTE 2 g MINIMUM INGREDIENT QUANTITY — REGRESSION TEST SUITE
// ══════════════════════════════════════════════════════════════════
// Verifies the universal hard constraint:
//   ∀i, x_i = 0 (excluded)  ∨  x_i ≥ 2.000 g (included)
// across model construction, single/two-stage solving, timeout paths,
// extraction, custom foods, partial consumption, persistence, UI,
// recommendations, and floating-point feasibility tolerances.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createFreshSolver() {
  const vendorCode = fs.readFileSync(path.join(ROOT, 'src/vendor/solver.js'), 'utf8');
  const sandbox = {};
  new Function('window', 'self', 'exports', 'module', vendorCode)(sandbox, sandbox, undefined, undefined);
  return sandbox.solver;
}

if (typeof global.solver === 'undefined') {
  global.solver = createFreshSolver();
}

const {
  solveModel,
  Optimization
} = await import('../src/solver/solver.js');
const { buildDietMilpModel } = await import('../src/solver/solverModel.js');
const { executeMilpSolve } = await import('../src/solver/solverExecution.js');
const { extractResults } = await import('../src/solver/solverResult.js');
const { MICRO_OBJECTIVE_PRESET_F1 } = await import('../src/solver/solverObjectives.js');
const {
  computeMinHardServings,
  evaluateIngredientMinQuantity,
  isMeaningfulSolverQuantity,
  validateRawMinQuantityInvariant,
  validateSolutionMinQuantity
} = await import('../src/core/minQuantity.js');
const { PRECISION } = await import('../src/core/precision.js');
const { aggregateIngredients } = await import('../src/core/consumption.js');
const { formatDailySummary } = await import('../src/core/reportFormatters.js');
const { Persistence } = await import('../src/io/persistence.js');
const { StateStorage } = await import('../src/io/saveState.js');
const { state, RESULT_KEY } = await import('../src/core/state.js');
const { simulateCandidate } = await import('../src/recommendation/simulation.js');
const { UI } = await import('../src/ui/render.js');

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); }
  };
}

function makeMicroBaitState({ twoStage = false } = {}) {
  // Specifically constructed so an unconstrained LP would allocate ~0.5 g - 1.5 g
  // of "TINY_FIX" to close a tiny residual carb/fat gap.
  return {
    targets: { calories: 505, protein: 31, carbs: 50.5, fat: 15.2 },
    targetModes: { calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact' },
    meals: [{ id: 'plan', name: 'Plan', pct: 100 }],
    mealConstraints: { minIngredients: 0, maxIngredients: 10 },
    weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0.5, preference: 0 },
    penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
    ingredients: [
      { id: 'BASE', name: 'Chicken Rice Mix', servingSize: 100, unit: 'g', calories: 500, protein: 31, carbs: 50, fat: 15, minServings: 0, maxServings: 1, quantityMode: 'continuous', availability: 'normal' },
      { id: 'TINY_FIX', name: 'Sugar Fat Dust', servingSize: 100, unit: 'g', calories: 500, protein: 0, carbs: 50, fat: 20, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' }
    ],
    actuals: {},
    eatenItems: {},
    customFoods: [],
    ...(twoStage ? { micronutrientOptimization: { enabled: false, weight: 0 } } : {})
  };
}

function assertAllActiveItemsValid(result, ingredients, label) {
  const check = validateSolutionMinQuantity(result, { ingredients });
  assert.equal(check.ok, true, `${label}: ${check.error}`);
  for (const meal of result.mealResults) {
    for (const item of meal.items) {
      if (!item.isActual && !item.isLocked) {
        assert.ok(
          isMeaningfulSolverQuantity(item.quantity, item.unit, item.quantityMode),
          `${label}: active solver item ${item.id} has invalid quantity ${item.quantity} ${item.unit}`
        );
        assert.ok(item.quantity > 0, `${label}: active item ${item.id} must not be 0`);
      }
    }
  }
}

function assertTotalsMatchItems(result, label) {
  const items = result.mealResults.flatMap(m => m.items);
  for (const macro of ['calories', 'protein', 'carbs', 'fat']) {
    const sum = items.reduce((s, it) => s + (Number(it[macro]) || 0), 0);
    assert.ok(
      Math.abs(sum - result.totals[macro]) < 1e-8,
      `${label}: ${macro} total ${result.totals[macro]} != sum of items ${sum}`
    );
  }
}

// ── 1. Required exact value table ──
test('required value table: 0 excluded, (0, 2) rejected, >= 2 accepted', () => {
  const cases = [
    [0, 'excluded', true, true],
    [0.001, 'rejected', false, false],
    [0.5, 'rejected', false, false],
    [1, 'rejected', false, false],
    [1.5, 'rejected', false, false],
    [1.999, 'rejected', false, false],
    [2, 'accepted', true, false],
    [2.001, 'accepted', true, false],
    [5, 'accepted', true, false]
  ];

  for (const [qty, expectedStatus, expectedValid, expectedExcluded] of cases) {
    const res = evaluateIngredientMinQuantity(qty, 'g', 'continuous');
    assert.equal(res.status, expectedStatus, `qty=${qty} g expected status ${expectedStatus}, got ${res.status}`);
    assert.equal(res.valid, expectedValid, `qty=${qty} g expected valid=${expectedValid}`);
    assert.equal(res.excluded, expectedExcluded, `qty=${qty} g expected excluded=${expectedExcluded}`);
    assert.equal(
      isMeaningfulSolverQuantity(qty, 'g', 'continuous'),
      expectedStatus === 'accepted',
      `isMeaningfulSolverQuantity(${qty} g)`
    );
  }

  // Mass unit conversions: kg and mg
  assert.equal(evaluateIngredientMinQuantity(0.001, 'kg', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(0.001999, 'kg', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(0.002, 'kg', 'continuous').status, 'accepted');
  assert.equal(evaluateIngredientMinQuantity(1999, 'mg', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(2000, 'mg', 'continuous').status, 'accepted');

  // Volume units: mL and L
  assert.equal(evaluateIngredientMinQuantity(0, 'mL', 'continuous').status, 'excluded');
  assert.equal(evaluateIngredientMinQuantity(1, 'mL', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(1.999, 'mL', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(2, 'mL', 'continuous').status, 'accepted');
  assert.equal(evaluateIngredientMinQuantity(0.001, 'L', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(0.002, 'L', 'continuous').status, 'accepted');

  // Negative and non-finite always rejected
  assert.equal(evaluateIngredientMinQuantity(-2, 'g', 'continuous').valid, false);
  assert.equal(evaluateIngredientMinQuantity(-0.01, 'g', 'continuous').valid, false);
  assert.equal(evaluateIngredientMinQuantity(NaN, 'g', 'continuous').valid, false);
  assert.equal(evaluateIngredientMinQuantity(Infinity, 'g', 'continuous').valid, false);
});

// ── 2. Floating-point feasibility tolerance boundaries ──
test('floating-point feasibility tolerances reject real sub-2g noise while handling solver precision', () => {
  assert.equal(PRECISION.MIN_QTY_ZERO_TOL, 1e-6);
  assert.equal(PRECISION.MIN_QTY_FEASIBILITY_TOL, 1e-6);

  // Simplex floating-point noise at zero (<= 1e-6 g) is excluded as 0
  assert.equal(evaluateIngredientMinQuantity(0, 'g', 'continuous').status, 'excluded');
  assert.equal(evaluateIngredientMinQuantity(1e-9, 'g', 'continuous').status, 'excluded');
  assert.equal(evaluateIngredientMinQuantity(-1e-9, 'g', 'continuous').status, 'excluded');
  assert.equal(evaluateIngredientMinQuantity(1e-6, 'g', 'continuous').status, 'excluded');

  // Above zero tolerance but below 2 g -> ALWAYS rejected
  assert.equal(evaluateIngredientMinQuantity(2e-6, 'g', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(0.001, 'g', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(1.999, 'g', 'continuous').status, 'rejected');
  assert.equal(evaluateIngredientMinQuantity(2 - 1e-5, 'g', 'continuous').status, 'rejected');

  // Within solver feasibility tolerance at 2.000 g
  assert.equal(evaluateIngredientMinQuantity(2 - 5e-7, 'g', 'continuous').status, 'accepted');
  assert.equal(evaluateIngredientMinQuantity(2, 'g', 'continuous').status, 'accepted');
  assert.equal(evaluateIngredientMinQuantity(2 + 1e-6, 'g', 'continuous').status, 'accepted');

  // Awkward serving sizes round UP onto solver's 1e-8 output grid so qty >= 2.000000 g
  for (const sSize of [3, 7, 28.35, 30, 37, 170, 3000]) {
    const info = computeMinHardServings({ servingSize: sSize, unit: 'g', quantityMode: 'continuous' });
    assert.equal(info.enforced, true);
    assert.ok(info.minServings * sSize >= 2, `servingSize=${sSize}: ${info.minServings * sSize} < 2`);
  }
  // Exact divisors remain exact
  assert.equal(computeMinHardServings({ servingSize: 100, unit: 'g', quantityMode: 'continuous' }).minServings, 0.02);
  assert.equal(computeMinHardServings({ servingSize: 50, unit: 'g', quantityMode: 'continuous' }).minServings, 0.04);
  assert.equal(computeMinHardServings({ servingSize: 2, unit: 'g', quantityMode: 'continuous' }).minServings, 1);
  // Discrete gram item with 1 g serving requires at least 2 discrete servings (2 g)
  assert.equal(computeMinHardServings({ servingSize: 1, unit: 'g', quantityMode: 'discrete' }).minServings, 2);
});

// ── 3. MILP model construction enforces universal 2*y_i <= x_i <= M_i*y_i ──
test('buildDietMilpModel enforces semi-continuous 2*y_i <= x_i <= M_i*y_i universally', () => {
  const st = makeMicroBaitState();
  const built = buildDietMilpModel(st);

  // Binaries MUST exist even with minServings=0, minIngredients=0, maxIngredients=10
  assert.ok(built.model.binaries && Object.keys(built.model.binaries).length === 2);

  for (let i = 0; i < built.ingredients.length; i++) {
    const linkMin = built.model.constraints[`link_min_${i}`];
    const linkMax = built.model.constraints[`link_max_${i}`];
    assert.ok(linkMin && linkMin.min === 0, `Missing link_min_${i}`);
    assert.ok(linkMax && linkMax.max === 0, `Missing link_max_${i}`);
    const coeffZ = built.model.variables[`z_${i}`][`link_min_${i}`];
    const minServ = -coeffZ;
    const minQty = minServ * built.ingredients[i].servingSize;
    assert.ok(minQty >= 2, `Ingredient ${built.ingredients[i].id} minQty ${minQty} < 2`);
  }

  // Ingredient with maxServings * servingSize < 2 g must be fixed to 0
  const stSub2Cap = makeMicroBaitState();
  stSub2Cap.ingredients.push({
    id: 'SUB2_CAP',
    name: 'Tiny Cap Spice',
    servingSize: 1,
    unit: 'g',
    calories: 100,
    protein: 0,
    carbs: 10,
    fat: 5,
    minServings: 0,
    maxServings: 1.5, // max 1.5 g < 2 g -> must be forced to 0
    quantityMode: 'continuous',
    availability: 'normal'
  });
  const builtSub2 = buildDietMilpModel(stSub2Cap);
  const sub2Idx = builtSub2.ingredients.findIndex(i => i.id === 'SUB2_CAP');
  assert.equal(builtSub2.model.constraints[`fix_${sub2Idx}`]?.equal, 0, 'Sub-2g maxServings ingredient must be fixed to 0');

  // User minServings below 2 g (e.g. 0.01 of 100 g = 1 g) must be raised to >= 2 g (0.02)
  const stLowUserMin = makeMicroBaitState();
  stLowUserMin.ingredients[1].minServings = 0.01;
  const builtLowMin = buildDietMilpModel(stLowUserMin);
  const tinyIdx = builtLowMin.ingredients.findIndex(i => i.id === 'TINY_FIX');
  const effectiveMinServ = -builtLowMin.model.variables[`z_${tinyIdx}`][`link_min_${tinyIdx}`];
  assert.ok(effectiveMinServ * 100 >= 2, `User minServings=0.01 (1 g) must be raised to >= 2 g, got ${effectiveMinServ * 100}`);
});

// ── 4. Micro-bait optimization prevents sub-2g quantities in single-stage & two-stage ──
test('solver never emits 1 g micro-quantities in single-stage or two-stage solves', () => {
  for (const twoStage of [false, true]) {
    const st = makeMicroBaitState({ twoStage });
    const out = solveModel(st, { twoStage, timeout: 5000 });
    assert.equal(out.feasible, true, `twoStage=${twoStage} should be feasible`);
    assertAllActiveItemsValid(out.result, st.ingredients, `micro-bait twoStage=${twoStage}`);
    assertTotalsMatchItems(out.result, `micro-bait twoStage=${twoStage}`);
    const tiny = out.result.mealResults[0].items.find(it => it.id === 'TINY_FIX');
    if (tiny) {
      assert.ok(tiny.quantity >= 2 - PRECISION.MIN_QTY_FEASIBILITY_TOL, `TINY_FIX must be >= 2 g, got ${tiny.quantity}`);
    }
  }
});

// ── 5. Complete generated meal plan (real dec19 dataset) across modes ──
test('complete dec19 meal plan satisfies 2 g hard constraint across single-stage, two-stage, and F1', () => {
  const ingPath = path.join(ROOT, 'ingredients.json');
  if (!fs.existsSync(ingPath)) return;
  const exportData = JSON.parse(fs.readFileSync(ingPath, 'utf8'));
  const dec19 = exportData.intakeHistory['2026-12-19'];
  const base = {
    targets: { ...dec19.targets },
    targetModes: { calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact', fiber: 'min', sodium: 'max', potassium: 'min' },
    meals: [{ id: 'plan', name: 'All Food', pct: 100 }],
    ingredients: JSON.parse(JSON.stringify(exportData.ingredients)),
    mealConstraints: JSON.parse(JSON.stringify(exportData.mealConstraints)),
    weights: JSON.parse(JSON.stringify(exportData.weights)),
    penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
    maxTotalError: exportData.maxTotalError,
    actuals: {},
    eatenItems: {},
    customFoods: [],
    micronutrientOptimization: { enabled: true, weight: 1.0 }
  };

  for (const [label, opts] of [
    ['single-stage', { twoStage: false, timeout: 5000 }],
    ['two-stage', { twoStage: true, timeout: 5000 }],
    ['F1-preset', { microObjectives: MICRO_OBJECTIVE_PRESET_F1.config, twoStage: true, timeout: 5000 }]
  ]) {
    const out = solveModel(JSON.parse(JSON.stringify(base)), opts);
    assert.equal(out.feasible, true, `${label} must be feasible`);
    assertAllActiveItemsValid(out.result, base.ingredients, `dec19 ${label}`);
    assertTotalsMatchItems(out.result, `dec19 ${label}`);

    const summary = formatDailySummary(out.result, base.targets, [], base.targetModes);
    assert.ok(!summary.includes('(0 g)'), `${label} summary must not display (0 g)`);
    assert.ok(!summary.includes('(1 g)'), `${label} summary must not display (1 g)`);
  }
});

// ── 6. extractResults rejects sub-2 g quantities instead of rounding or dropping ──
test('extractResults rejects sub-2 g raw quantities and excludes 0 g with consistent totals', () => {
  const st = makeMicroBaitState();
  // 0 g excluded cleanly
  const okZero = extractResults({ feasible: true, result: 0, x_0: 1.0, x_1: 0 }, st);
  assert.equal(okZero.mealResults[0].items.length, 1);
  assert.equal(okZero.mealResults[0].items[0].id, 'BASE');
  assertTotalsMatchItems(okZero, 'extractResults zero excluded');

  // 2 g, 2.001 g, 5 g accepted cleanly
  for (const validG of [2, 2.001, 5]) {
    const ok = extractResults({ feasible: true, result: 0, x_0: 1.0, x_1: validG / 100 }, st);
    const tiny = ok.mealResults[0].items.find(it => it.id === 'TINY_FIX');
    assert.ok(tiny && Math.abs(tiny.quantity - validG) < 1e-9);
    assertTotalsMatchItems(ok, `extractResults ${validG}g`);
  }

  // 0.001 g, 0.5 g, 1 g, 1.5 g, 1.999 g MUST throw MIN_QUANTITY_INVARIANT_VIOLATION
  for (const badG of [0.001, 0.5, 1, 1.5, 1.999]) {
    assert.throws(
      () => extractResults({ feasible: true, result: 0, x_0: 1.0, x_1: badG / 100 }, st),
      (err) => {
        assert.equal(err.code, 'MIN_QUANTITY_INVARIANT_VIOLATION');
        assert.ok(Array.isArray(err.violations) && err.violations.length === 1);
        assert.equal(err.violations[0].id, 'TINY_FIX');
        assert.ok(Math.abs(err.violations[0].rawQuantity - badG) < 1e-9);
        return true;
      },
      `extractResults must reject ${badG} g`
    );
  }
});

// ── 7. All optimization stages independently reject corrupted incumbents ──
test('Stage 1, Stage 2, single-stage, and executeMilpSolve reject sub-2g incumbents', () => {
  const prevSolver = global.solver;
  const st = makeMicroBaitState();
  st.micronutrientOptimization = { enabled: false, weight: 0 };

  try {
    // Stage 1 returns 0.5 g -> entire solveModel rejected with INVARIANT_VIOLATION, Stage 2 skipped
    let calls = 0;
    global.solver = {
      computeMipGap: prevSolver.computeMipGap,
      lastSolvedModel: { isMinimization: true, tableau: { isIntegral: () => true, terminationReason: 'TREE_EXHAUSTED', bestBound: 0, remainingOpenNodes: 0 } },
      Solve: () => {
        calls++;
        return { feasible: true, bounded: true, result: 0, x_0: 1, z_0: 1, x_1: 0.005, z_1: 1 };
      }
    };
    const s1Bad = solveModel(st, { twoStage: true });
    assert.equal(s1Bad.feasible, false);
    assert.equal(s1Bad.solverStatus, 'INVARIANT_VIOLATION');
    assert.equal(s1Bad.result, null);
    assert.equal(calls, 1, 'Stage 2 must not run when Stage 1 violates 2 g invariant');

    // Stage 1 valid, Stage 2 returns 1.0 g -> Stage 2 rejected, falls back to valid Stage 1
    calls = 0;
    global.solver = {
      computeMipGap: prevSolver.computeMipGap,
      lastSolvedModel: { isMinimization: true, tableau: { isIntegral: () => true, terminationReason: 'TREE_EXHAUSTED', bestBound: 0, remainingOpenNodes: 0 } },
      Solve: () => {
        calls++;
        if (calls === 1) return { feasible: true, bounded: true, result: 0, x_0: 1, z_0: 1, x_1: 0, z_1: 0 };
        return { feasible: true, bounded: true, result: 0, x_0: 1, z_0: 1, x_1: 0.01, z_1: 1 };
      }
    };
    const s2Bad = solveModel(st, { twoStage: true });
    assert.equal(s2Bad.feasible, true);
    assert.equal(s2Bad.twoStage.stage2.fellBackToStage1, true);
    assert.equal(s2Bad.twoStage.stage2.reason, 'stage2_invariant_violation');
    assertAllActiveItemsValid(s2Bad.result, st.ingredients, 'Stage 2 fallback');

    // Single-stage returns 1.999 g -> rejected
    global.solver = {
      computeMipGap: prevSolver.computeMipGap,
      lastSolvedModel: { isMinimization: true, tableau: { isIntegral: () => true, terminationReason: 'TREE_EXHAUSTED', bestBound: 0, remainingOpenNodes: 0 } },
      Solve: () => ({ feasible: true, bounded: true, result: 0, x_0: 1, z_0: 1, x_1: 0.01999, z_1: 1 })
    };
    const singleBad = solveModel(st, { twoStage: false });
    assert.equal(singleBad.feasible, false);
    assert.equal(singleBad.solverStatus, 'INVARIANT_VIOLATION');
    assert.equal(singleBad.result, null);

    // executeMilpSolve rejects mocked timeout incumbent violating link_min_*
    const built = buildDietMilpModel(st);
    global.solver = {
      computeMipGap: prevSolver.computeMipGap,
      lastSolvedModel: { isMinimization: true, tableau: { isIntegral: () => true, terminationReason: 'TIMEOUT', bestBound: 0, remainingOpenNodes: 5 } },
      Solve: () => ({ feasible: true, bounded: true, result: 0, x_0: 1, z_0: 1, x_1: 0.01, z_1: 1 })
    };
    const execBad = executeMilpSolve(built.model);
    assert.equal(execBad.ok, false);
    assert.equal(execBad.solverStatus, 'INVARIANT_VIOLATION');
    assert.equal(execBad.raw, null);
  } finally {
    global.solver = prevSolver;
  }
});

// ── 8. Partial consumption, previously eaten, custom foods & nutritional exclusion ──
test('partial consumption, eaten locks, and custom foods preserve invariant and consistent totals', () => {
  const st = makeMicroBaitState();
  st.customFoods = [{
    id: 'cf_olive_oil',
    foodDefinitionId: 'cf_olive_oil',
    name: 'Olive Oil',
    amount: 5,
    amountLogged: 5,
    amountEaten: 5,
    unit: 'g',
    servingSize: 5,
    quantityMode: 'continuous',
    calories: 44,
    protein: 0,
    carbs: 0,
    fat: 5,
    confidence: { calories: 'known', protein: 'known', carbs: 'known', fat: 'known' },
    meal: 'plan'
  }];

  // Valid 100 g planned item partially eaten (99 g eaten, 1 g remaining) -> plannedQuantity=100 g is valid!
  st.eatenItems = {
    plan_BASE: { plannedQuantity: 100, eatenQuantity: 99, lockQuantity: 99, isLocked: true, isCompleted: false },
    plan_TINY_FIX: { plannedQuantity: 100, eatenQuantity: 0, lockQuantity: 0, isLocked: true, isCompleted: false }
  };
  const built = buildDietMilpModel(st);
  const res = extractResults({ feasible: true, result: 0, x_0: 0.99, x_1: 0, z_1: 1 }, built);
  assert.equal(res.mealResults[0].items.length, 1, 'Corrupted zero lock on TINY_FIX must be excluded');
  assert.equal(res.mealResults[0].items[0].id, 'BASE');
  assert.equal(res.customFoodTotals.calories, 44);
  assert.equal(res.combinedTotals.calories, res.totals.calories + 44);
  assertAllActiveItemsValid(res, st.ingredients, 'partial consumption + custom food');

  // Downstream aggregateIngredients must not leak excluded TINY_FIX
  const agg = aggregateIngredients(res, st.customFoods, st.eatenItems, st.ingredients);
  assert.ok(!agg.some(g => g.foodDefinitionId === 'TINY_FIX'));

  // Raw invariant checker flags unfixed TINY_FIX = 1 g
  const rawCheck = validateRawMinQuantityInvariant(
    { feasible: true, result: 0, x_0: 1, x_1: 0.01 },
    buildDietMilpModel(makeMicroBaitState())
  );
  assert.equal(rawCheck.ok, false);
  assert.equal(rawCheck.violations[0].id, 'TINY_FIX');
});

// ── 9. Persistence save/load and UI render gate reject invalid solutions ──
test('Persistence.save, Persistence.load, and UI.renderResults enforce the 2 g invariant', () => {
  const prevStorage = global.localStorage;
  const prevDocument = global.document;
  const prevError = StateStorage.onSaveError;
  const prevState = {
    targets: state.targets,
    meals: state.meals,
    ingredients: state.ingredients,
    customFoods: state.customFoods,
    actuals: state.actuals,
    eatenItems: state.eatenItems,
    result: state.result,
    resultValidationError: state.resultValidationError
  };

  try {
    global.localStorage = makeMemoryStorage();
    const st = makeMicroBaitState();
    state.targets = st.targets;
    state.meals = st.meals;
    state.ingredients = st.ingredients;
    state.customFoods = [];
    state.actuals = {};
    state.eatenItems = {};

    const validOut = solveModel(st, { twoStage: false });
    assert.equal(validOut.feasible, true);
    state.result = validOut.result;
    assert.equal(StateStorage.save(), true, 'Valid solution must save');
    const savedValidRaw = global.localStorage.getItem(RESULT_KEY);

    // Attempt to save invalid 1 g solution -> blocked, previous valid storage preserved!
    let reportedErr = null;
    StateStorage.onSaveError = (err) => { reportedErr = err; };
    state.result = {
      ...validOut.result,
      mealResults: [{
        ...validOut.result.mealResults[0],
        items: [{
          id: 'TINY_FIX',
          name: 'Sugar Fat Dust',
          quantity: 1,
          displayQuantity: 1,
          plannedQuantity: 1,
          unit: 'g',
          servings: 0.01,
          servingSize: 100,
          quantityMode: 'continuous',
          isActual: false,
          isLocked: false
        }]
      }]
    };
    assert.equal(StateStorage.save(), false, 'Invalid 1 g solution must not persist');
    assert.equal(reportedErr?.code, 'MIN_QUANTITY_INVARIANT_VIOLATION');
    assert.equal(global.localStorage.getItem(RESULT_KEY), savedValidRaw, 'Previous valid stored solution must stay intact');

    // UI.renderResults must refuse to display invalid 1 g solution
    const el = () => ({
      innerHTML: '',
      textContent: '',
      disabled: false,
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      scrollIntoView() {},
      setAttribute() {},
      getAttribute: () => null
    });
    const elements = {
      'results-section': el(),
      'meal-result-cards': el(),
      'consumption-container': el()
    };
    global.document = {
      getElementById: (id) => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({
        _t: '',
        set textContent(v) { this._t = String(v); },
        get innerHTML() { return this._t; }
      })
    };
    UI.renderResults({ scroll: false });
    assert.ok(elements['meal-result-cards'].innerHTML.includes('SOLUTION VALIDATION FAILED'));
    assert.ok(elements['meal-result-cards'].innerHTML.includes('Sugar Fat Dust'));

    // Persistence.load rejects corrupted 0.5 g stored solution
    global.localStorage.setItem(RESULT_KEY, JSON.stringify({
      ...validOut.result,
      mealResults: [{
        ...validOut.result.mealResults[0],
        items: [{
          id: 'TINY_FIX',
          name: 'Sugar Fat Dust',
          quantity: 0.5,
          displayQuantity: 0.5,
          plannedQuantity: 0.5,
          unit: 'g',
          servings: 0.005,
          servingSize: 100,
          quantityMode: 'continuous',
          isActual: false,
          isLocked: false
        }]
      }]
    }));
    state.result = validOut.result;
    Persistence.load();
    assert.equal(state.result, null, 'Corrupted 0.5 g stored solution must be rejected on load');
    assert.ok(state.resultValidationError && state.resultValidationError.includes('Sugar Fat Dust'));

    // Persistence.load accepts valid stored solution
    global.localStorage.setItem(RESULT_KEY, savedValidRaw);
    Persistence.load();
    assert.ok(state.result, 'Valid stored solution must restore');
    assertAllActiveItemsValid(state.result, state.ingredients, 'restored valid plan');
  } finally {
    global.localStorage = prevStorage;
    global.document = prevDocument;
    StateStorage.onSaveError = prevError;
    Object.assign(state, prevState);
  }
});

// ── 10. Recommendation simulation Stage 3 enforces 2 g hard constraint ──
test('recommendation simulateCandidate rejects INVARIANT_VIOLATION and keeps Stage 3 solutions >= 2 g', () => {
  const st = makeMicroBaitState();
  const baseSolve = solveModel(st, { twoStage: false });
  assert.equal(baseSolve.feasible, true);

  const cand = {
    id: 'cap_TINY_FIX_6',
    type: 'INCREASE_CAPACITY',
    ingredientId: 'TINY_FIX',
    ingredientName: 'Sugar Fat Dust',
    from: 5,
    to: 6,
    label: 'Increase Sugar Fat Dust cap'
  };

  // Real solve: Stage 2 LP relaxation runs fine, Stage 3 satisfies >= 2 g
  const sim = simulateCandidate(st, cand, baseSolve);
  if (sim.feasible && sim.result) {
    assertAllActiveItemsValid(sim.result, st.ingredients, 'recommendation Stage 3');
  }

  // Mocked Stage 3 returning INVARIANT_VIOLATION must be rejected as unusable (never ranked)
  const simBad = simulateCandidate(st, cand, baseSolve, {
    solve: (_s, opts) => opts.relaxIntegrality
      ? {
          ...baseSolve,
          feasible: true,
          isOptimal: true,
          isProvenOptimal: true,
          bestBound: 0,
          objectives: { ...baseSolve.objectives, stage1: 0, stage2: 0, total: 0 }
        }
      : { feasible: false, hasFeasibleIncumbent: false, solverStatus: 'INVARIANT_VIOLATION', objective: Infinity, result: null, errors: ['invariant failed'] }
  });
  assert.equal(simBad.feasible, false);
  assert.equal(simBad.solverStatus, 'INVARIANT_VIOLATION');
  assert.equal(simBad.isMeaningful, false);
});

// ── 11. Optimization.solve preserves valid state.result and refuses invalid incumbent ──
test('Optimization.solve validates final solution before updating state.result', () => {
  const prevState = {
    targets: state.targets,
    targetModes: state.targetModes,
    meals: state.meals,
    mealConstraints: state.mealConstraints,
    weights: state.weights,
    ingredients: state.ingredients,
    customFoods: state.customFoods,
    actuals: state.actuals,
    eatenItems: state.eatenItems,
    result: state.result
  };
  try {
    const st = makeMicroBaitState();
    state.targets = st.targets;
    state.targetModes = st.targetModes;
    state.meals = st.meals;
    state.mealConstraints = st.mealConstraints;
    state.weights = st.weights;
    state.ingredients = st.ingredients;
    state.customFoods = [];
    state.actuals = {};
    state.eatenItems = {};
    state.result = null;

    const out = Optimization.solve({ preserveActuals: false });
    assert.ok(out.result, 'Optimization.solve should return a valid result');
    assertAllActiveItemsValid(out.result, state.ingredients, 'Optimization.solve');
    assertTotalsMatchItems(out.result, 'Optimization.solve');
  } finally {
    Object.assign(state, prevState);
  }
});
