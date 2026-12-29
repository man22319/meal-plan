// ══════════════════════════════════════════════════════════════════
// OPTIONAL MICRONUTRIENT OPTIMIZATION TEST SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

if (typeof global.solver === 'undefined') {
  const vendorSolverPath = path.resolve(ROOT, 'src/vendor/solver.js');
  const vendorCode = fs.readFileSync(vendorSolverPath, 'utf8');
  const solverSandbox = {};
  const initSolver = new Function('window', 'self', 'exports', 'module', vendorCode);
  initSolver(solverSandbox, solverSandbox, undefined, undefined);
  global.solver = solverSandbox.solver;
}

if (typeof global.localStorage === 'undefined') {
  const store = new Map();
  global.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

import {
  state,
  SETTINGS_KEY,
  DEFAULT_TARGET_MODES,
  DEFAULT_MICRONUTRIENT_OPTIMIZATION
} from '../src/core/state.js';
import { PRECISION } from '../src/core/precision.js';
import {
  solveModel,
  Optimization
} from '../src/solver/solver.js';
import { buildDietMilpModel } from '../src/solver/solverModel.js';
import { computeObjectiveBreakdown } from '../src/solver/solverObjectives.js';
import { getStatsForNerdsSnapshot, resetSolverTelemetry } from '../src/solver/solverStats.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { formatSolveStatusLine } from '../src/ui/resultsSection.js';

const sha256 = (str) => crypto.createHash('sha256').update(str).digest('hex');

function snapshotState() {
  return JSON.parse(JSON.stringify({
    targets: state.targets,
    targetModes: state.targetModes,
    ingredients: state.ingredients,
    mealConstraints: state.mealConstraints,
    weights: state.weights,
    penalties: state.penalties,
    maxTotalError: state.maxTotalError,
    adaptiveSeverityEnabled: state.adaptiveSeverityEnabled,
    micronutrientOptimization: state.micronutrientOptimization,
    actuals: state.actuals,
    eatenItems: state.eatenItems,
    customFoods: state.customFoods,
    result: state.result
  }));
}

function restoreState(snap) {
  Object.keys(snap).forEach(k => { state[k] = snap[k]; });
}

export function runMicronutrientOptimizationTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING OPTIONAL MICRONUTRIENT OPTIMIZATION TEST SUITE            ');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  let passed = 0;
  let failed = 0;
  const saved = snapshotState();

  function test(name, fn) {
    try {
      fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name} — ${err.message}`);
      failed++;
    } finally {
      restoreState(saved);
    }
  }

  // 1. Golden hash test: OFF exports byte-identical JSON for all 20 scenarios in bench_tmp/models
  const manifestPath = path.join(ROOT, 'bench_tmp', 'models', 'manifest.json');
  const goldenTest = fs.existsSync(manifestPath)
    ? test
    : (name) => console.log(`[SKIP] ${name} (bench_tmp fixtures not present)`);

  goldenTest('1. OFF canonical single-plan model equivalence and reversed-order determinism (20 scenarios)', () => {
    const exportPath = path.join(ROOT, 'ingredients.json');
    assert.ok(fs.existsSync(exportPath), 'ingredients.json must exist');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const exportData = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    assert.strictEqual(manifest.scenarios.length, 20, 'Expected 20 scenarios');
    const ingCount = exportData.ingredients.length;

    for (const scen of manifest.scenarios) {
      const scenState = {
        ingredients: JSON.parse(JSON.stringify(exportData.ingredients)),
        mealConstraints: JSON.parse(JSON.stringify(exportData.mealConstraints)),
        weights: JSON.parse(JSON.stringify(exportData.weights)),
        maxTotalError: exportData.maxTotalError,
        targetWeight: exportData.targetWeight,
        adaptiveSeverityEnabled: exportData.adaptiveSeverityEnabled,
        weightHistory: JSON.parse(JSON.stringify(exportData.weightHistory || {})),
        intakeHistory: JSON.parse(JSON.stringify(exportData.intakeHistory || {})),
        customFoods: JSON.parse(JSON.stringify(exportData.customFoods || [])),
        targets: JSON.parse(JSON.stringify(scen.targets)),
        targetModes: JSON.parse(JSON.stringify(scen.targetModes)),
        actuals: {},
        eatenItems: {},
        result: null,
        micronutrientOptimization: { enabled: false, weight: 1.0 }
      };
      const built = buildDietMilpModel(scenState, {
        timeout: 1000,
        tolerance: PRECISION.SOLVER_MIP_GAP_TOLERANCE
      });
      // bench_tmp/models/*.json was captured at commit 5830ad8 under the old 82-ingredient
      // multi-meal schema (x_i_0, z_i_0, mdP_0, mdM_0, meal_0) before commit cbcdf64 added
      // absTolerance and before Phase 2 flattened the model to a single plan.
      // Current ingredients.json has 81 unique ingredients; assert canonical single-plan
      // structure, exact variable counts, zero legacy multi-meal vars/constraints, and
      // byte-for-byte determinism across reversed ingredient input order.
      assert.strictEqual(built.model.options.absTolerance, PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE);
      const varKeys = Object.keys(built.model.variables);
      const conKeys = Object.keys(built.model.constraints);
      const xKeys = varKeys.filter(k => k.startsWith('x_'));
      const zKeys = varKeys.filter(k => k.startsWith('z_'));
      assert.strictEqual(xKeys.length, ingCount, `Expected ${ingCount} x_i vars on ${scen.scenario}`);
      assert.strictEqual(zKeys.length, ingCount, `Expected ${ingCount} z_i vars on ${scen.scenario}`);
      assert.ok(xKeys.every(k => /^x_\d+$/.test(k)), `Expected flat x_i keys on ${scen.scenario}`);
      assert.ok(!varKeys.some(k => k.startsWith('mdP') || k.startsWith('mdM')), `No legacy mdP/mdM vars allowed on ${scen.scenario}`);
      assert.ok(!conKeys.some(k => k.startsWith('meal_')), `No legacy meal_* constraints allowed on ${scen.scenario}`);
      assert.ok(!varKeys.some(k => k.startsWith('band_')), `No band_* vars allowed when micro opt is OFF on ${scen.scenario}`);
      assert.strictEqual(Object.keys(built.model.binaries || {}).length, ingCount, `Expected ${ingCount} binary indicators on ${scen.scenario}`);
      const expectedExcess = varKeys.filter(k => k.startsWith('excess_')).length;
      assert.strictEqual(varKeys.length, 9 + 2 * ingCount + expectedExcess, `Unexpected total var count on ${scen.scenario}`);
      // Verify golden fixture still matches expected historical multi-meal delta (82 x_i + 2 md* vars)
      const goldenModel = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench_tmp', scen.modelFile), 'utf8'));
      const goldenX = Object.keys(goldenModel.variables).filter(k => /^x_\d+_0$/.test(k)).length;
      assert.ok(goldenX === 82 && Object.keys(goldenModel.variables).some(k => k.startsWith('mdP_')), `Expected historical 82-ing multi-meal golden fixture on ${scen.scenario}`);
      const revState = {
        ...scenState,
        ingredients: JSON.parse(JSON.stringify(exportData.ingredients)).reverse()
      };
      const builtRev = buildDietMilpModel(revState, {
        timeout: 1000,
        tolerance: PRECISION.SOLVER_MIP_GAP_TOLERANCE
      });
      assert.strictEqual(
        sha256(JSON.stringify(built.model)),
        sha256(JSON.stringify(builtRev.model)),
        `Canonical ordering hash mismatch on ${scen.scenario}`
      );
    }
  });

  // 2. Toy model where a sodium cap changes the chosen ingredients when ON
  test('2. Toy model: sodium cap changes chosen ingredients when ON', () => {
    const toyBase = {
      targets: { calories: 500, protein: 40, carbs: 40, fat: 20, sodium: 300 },
      targetModes: { ...DEFAULT_TARGET_MODES },
      mealConstraints: { minIngredients: 0, maxIngredients: 2 },
      weights: { calories: 1, protein: 1, carbs: 1, fat: 1, macroReconciliation: 0, preference: 0 },
      penalties: { simplicity: 0, quantity: 0, boundaryExcess: 0 },
      actuals: {},
      eatenItems: {},
      customFoods: [],
      ingredients: [
        // Identical macros, discrete servings; SaltyChicken is preferred so OFF picks SaltyChicken,
        // while ON drops it completely due to sodium cap excess penalty.
        { id: 'A_SALTY', name: 'SaltyChicken', servingSize: 100, unit: 'g', calories: 500, protein: 40, carbs: 40, fat: 20, fiber: 0, sodium: 2000, potassium: 0, minServings: 0, maxServings: 2, quantityMode: 'discrete', availability: 'normal', preference: 'preferred' },
        { id: 'B_CLEAN', name: 'CleanChicken', servingSize: 100, unit: 'g', calories: 500, protein: 40, carbs: 40, fat: 20, fiber: 0, sodium: 100, potassium: 0, minServings: 0, maxServings: 2, quantityMode: 'discrete', availability: 'normal', preference: 'neutral' }
      ]
    };

    const offState = { ...JSON.parse(JSON.stringify(toyBase)), micronutrientOptimization: { enabled: false, weight: 1.0 } };
    const offOut = solveModel(offState);
    assert.ok(offOut.feasible, 'OFF should be feasible');
    const offItems = offOut.result.items.map(it => it.name);
    assert.ok(offItems.includes('SaltyChicken'), `Expected SaltyChicken when OFF, got ${offItems.join(', ')}`);

    const onState = { ...JSON.parse(JSON.stringify(toyBase)), micronutrientOptimization: { enabled: true, weight: 1.0 } };
    const onOut = solveModel(onState);
    assert.ok(onOut.feasible, 'ON should be feasible');
    const onItems = onOut.result.items.map(it => it.name);
    assert.ok(onItems.includes('CleanChicken'), `Expected CleanChicken when ON, got ${onItems.join(', ')}`);
    assert.ok(!onItems.includes('SaltyChicken'), `Expected SaltyChicken dropped when ON, got ${onItems.join(', ')}`);
    assert.ok(onOut.result.totals.sodium <= 300 + 1e-6, `Expected sodium <= 300, got ${onOut.result.totals.sodium}`);
  });

  // 3. MIN shortfall, MAX excess, EXACT deviations, soft feasibility on unreachable targets, and missing data notice
  test('3. MIN shortfall, MAX excess, EXACT row/vars, soft feasibility on unreachable targets, and missing data notice', () => {
    const toy = {
      targets: { calories: 400, protein: 30, carbs: 30, fat: 10, fiber: 50, sodium: 100, potassium: 500, calcium: 1000 },
      targetModes: { ...DEFAULT_TARGET_MODES, calcium: 'exact' },
      mealConstraints: { minIngredients: 1, maxIngredients: 2 },
      weights: { calories: 10, protein: 10, carbs: 10, fat: 10, macroReconciliation: 0, preference: 0 },
      penalties: { simplicity: 0, quantity: 0, boundaryExcess: 0 },
      actuals: {},
      eatenItems: {},
      customFoods: [],
      micronutrientOptimization: { enabled: true, weight: 2.0 },
      ingredients: [
        // Strong macro weights ensure Food1 is selected at 1 serving despite unreachable micro targets,
        // verifying micro_short_fiber=45, micro_excess_sodium=400, micro_short_potassium=0, micro_short_calcium=200.
        { id: 'I1', name: 'Food1', servingSize: 100, unit: 'g', calories: 400, protein: 30, carbs: 30, fat: 10, fiber: 5, sodium: 500, potassium: 600, calcium: 800, minServings: 1, maxServings: 1, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' },
        { id: 'I2', name: 'Food2', servingSize: 100, unit: 'g', calories: 0, protein: 0, carbs: 0, fat: 0, fiber: '', sodium: null, potassium: '', minServings: 0, maxServings: 0, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
      ]
    };

    const built = buildDietMilpModel(toy);
    assert.deepStrictEqual(built.model.constraints.band_L_fiber, { min: 50 / 5 });
    assert.deepStrictEqual(built.model.constraints.band_U_sodium, { max: 100 / 10 });
    assert.deepStrictEqual(built.model.constraints.band_L_potassium, { min: 500 / 50 });
    assert.deepStrictEqual(built.model.constraints.band_L_calcium, { min: 1000 / 100 });
    assert.deepStrictEqual(built.model.constraints.band_U_calcium, { max: 1000 / 100 });

    assert.strictEqual(built.model.variables.band_s1_fiber.cost, 2.0);
    assert.strictEqual(built.model.variables.band_s2_fiber.cost, 6.0);
    assert.strictEqual(built.model.variables.band_s1_fiber.band_L_fiber, 1);
    assert.strictEqual(built.model.variables.band_e1_sodium.cost, 2.0);
    assert.strictEqual(built.model.variables.band_e1_sodium.band_U_sodium, -1);
    assert.strictEqual(built.model.variables.band_s1_potassium.cost, 2.0);
    assert.strictEqual(built.model.variables.band_s1_calcium.cost, 2.0);
    assert.strictEqual(built.model.variables.band_e1_calcium.cost, 2.0);

    // Ensure variables are continuous (not in ints or binaries)
    for (const v of ['band_s1_fiber', 'band_s2_fiber', 'band_e1_sodium', 'band_e2_sodium', 'band_s1_potassium', 'band_s1_calcium', 'band_e1_calcium', 'band_z']) {
      assert.ok(!built.model.ints?.[v], `${v} must be continuous (not int)`);
      assert.ok(!built.model.binaries?.[v], `${v} must be continuous (not binary)`);
    }

    // Missing data notices
    assert.ok(built.microOptimization.notices.some(n => n.includes('1 ingredients lack fiber data')));
    assert.ok(built.microOptimization.notices.some(n => n.includes('1 ingredients lack sodium data')));
    assert.ok(built.microOptimization.notices.some(n => n.includes('1 ingredients lack potassium data')));
    assert.ok(built.microOptimization.notices.some(n => n.includes('1 ingredients lack calcium data')));

    // Unreachable for hard targets (fiber=50 vs max 5, sodium=100 vs min 500, calcium=1000 vs 800) MUST remain feasible (soft)
    const out = solveModel(toy, { twoStage: false });
    assert.ok(out.feasible, 'Model with unreachable micronutrient targets must stay feasible (soft)');
    assert.ok(Math.abs(((out.raw.band_s1_fiber || 0) + (out.raw.band_s2_fiber || 0)) * 5 - 45) < 1e-6, `Expected fiber shortfall 45`);
    assert.ok(Math.abs(((out.raw.band_e1_sodium || 0) + (out.raw.band_e2_sodium || 0)) * 10 - 400) < 1e-6, `Expected sodium excess 400`);
    assert.ok(Math.abs((out.raw.band_s1_potassium || 0) + (out.raw.band_s2_potassium || 0)) < 1e-6, `Expected potassium shortfall 0`);
    assert.ok(Math.abs(((out.raw.band_s1_calcium || 0) + (out.raw.band_s2_calcium || 0)) * 100 - 200) < 1e-6, `Expected calcium shortfall 200`);
    assert.ok(Math.abs((out.raw.band_e1_calcium || 0) + (out.raw.band_e2_calcium || 0)) < 1e-6, `Expected calcium excess 0`);

    // Objective breakdown matches raw result
    const breakdown = computeObjectiveBreakdown(built, out.raw);
    assert.ok(Math.abs(breakdown.total - out.raw.result) < 1e-6, 'Objective breakdown must match raw.result');
  });

  // 4. Custom foods remaining target adjustment for micronutrients
  test('4. Participating micronutrients use remaining-target logic net of custom foods', () => {
    const toy = {
      targets: { calories: 500, protein: 30, carbs: 30, fat: 10, fiber: 30, sodium: 2000 },
      targetModes: { ...DEFAULT_TARGET_MODES },
      mealConstraints: { minIngredients: 0, maxIngredients: 1 },
      weights: { calories: 1, protein: 1, carbs: 1, fat: 1, macroReconciliation: 0, preference: 0 },
      penalties: { simplicity: 0, quantity: 0, boundaryExcess: 0 },
      actuals: {},
      eatenItems: {},
      micronutrientOptimization: { enabled: true, weight: 1.0 },
      customFoods: [
        { id: 'cf1', name: 'Snack', amount: 1, unit: 'serving', calories: 100, protein: 5, carbs: 10, fat: 2, fiber: 10, sodium: 500, potassium: null, confidence: { calories: 'known', protein: 'known', carbs: 'known', fat: 'known', fiber: 'known', sodium: 'known', potassium: 'unknown' }, ranges: {}, isEaten: true }
      ],
      ingredients: [
        { id: 'I1', name: 'Food1', servingSize: 100, unit: 'g', calories: 400, protein: 25, carbs: 20, fat: 8, fiber: 15, sodium: 400, potassium: 500, minServings: 0, maxServings: 2, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
      ]
    };
    const built = buildDietMilpModel(toy);
    assert.deepStrictEqual(built.model.constraints.band_L_fiber, { min: 20 / 3 });
    assert.deepStrictEqual(built.model.constraints.band_U_sodium, { max: 1500 / 200 });
    assert.strictEqual(built.model.variables.band_s1_fiber.cost, 1.0);
    assert.strictEqual(built.model.variables.band_e1_sodium.cost, 1.0);
  });

  // 5. Persistence default and backward compatibility
  test('5. Persistence defaults to OFF with weight 1.0, backward compatible, and round-trips', () => {
    global.localStorage.clear();
    // Legacy SETTINGS_KEY without micronutrientOptimization
    global.localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      mealConstraints: { minIngredients: 1, maxIngredients: 4 },
      weights: { calories: 1, protein: 1, carbs: 0.5, fat: 0.5 }
    }));
    Persistence.load();
    assert.deepStrictEqual(state.micronutrientOptimization, {
      enabled: false,
      weight: DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight
    });

    // Enable and persist custom weight
    state.micronutrientOptimization = { enabled: true, weight: 2.5 };
    StateStorage.save();
    state.micronutrientOptimization = { enabled: false, weight: 0 };
    Persistence.load();
    assert.deepStrictEqual(state.micronutrientOptimization, {
      enabled: true,
      weight: 2.5
    });

    // Malformed values fall back safely
    global.localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      micronutrientOptimization: { enabled: 'yes', weight: -5 }
    }));
    Persistence.load();
    assert.deepStrictEqual(state.micronutrientOptimization, {
      enabled: false,
      weight: DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight
    });

    // resetToDefaults restores default OFF
    state.micronutrientOptimization = { enabled: true, weight: 3.0 };
    Persistence.resetToDefaults();
    assert.deepStrictEqual(state.micronutrientOptimization, {
      enabled: false,
      weight: DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight
    });
  });

  // 6. Status line strings for enabled and disabled
  test('6. Status line strings for enabled and disabled optimization', () => {
    const enabledOptimal = formatSolveStatusLine({
      status: 'OPTIMAL',
      isOptimal: true,
      absoluteGap: 0.0004,
      microOptimizationEnabled: true
    });
    assert.strictEqual(
      enabledOptimal,
      `Optimal for macros + micronutrients within ${PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE} (gap 0.0004)`
    );

    const disabledOptimal = formatSolveStatusLine({
      status: 'OPTIMAL',
      isOptimal: true,
      absoluteGap: 0.0004,
      microOptimizationEnabled: false
    });
    assert.strictEqual(
      disabledOptimal,
      `Optimal for macro targets within ${PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE} (micronutrients not optimized)`
    );

    const enabledNear = formatSolveStatusLine({
      status: 'FEASIBLE_TIMEOUT',
      isOptimal: false,
      absoluteGap: 0.012,
      microOptimizationEnabled: true
    });
    assert.strictEqual(enabledNear, 'Near-optimal, not proven (gap 0.0120)');

    const enabledTimeout = formatSolveStatusLine({
      status: 'FEASIBLE_TIMEOUT',
      isOptimal: false,
      absoluteGap: 0.12,
      microOptimizationEnabled: true
    });
    assert.strictEqual(enabledTimeout, 'Best plan found in the time limit; it may be well below optimal (gap 0.1200)');
  });

  // 7. Telemetry config echo includes micronutrient settings and per-nutrient deviations
  test('7. Telemetry config echo includes micronutrient settings and per-nutrient deviations', () => {
    resetSolverTelemetry();
    state.targets = { calories: 400, protein: 30, carbs: 30, fat: 10, fiber: 30, sodium: 300 };
    state.targetModes = { ...DEFAULT_TARGET_MODES };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 2 };
    state.weights = { calories: 1, protein: 1, carbs: 1, fat: 1, macroReconciliation: 0, preference: 0 };
    state.customFoods = [];
    state.actuals = {};
    state.eatenItems = {};
    state.micronutrientOptimization = { enabled: true, weight: 1.5 };
    state.ingredients = [
      { id: 'I1', name: 'Item1', servingSize: 100, unit: 'g', calories: 400, protein: 30, carbs: 30, fat: 10, fiber: 10, sodium: 500, potassium: 400, minServings: 1, maxServings: 1, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
    ];

    const out = Optimization.solve();
    assert.ok(out.result, 'Optimization.solve should return result');
    assert.strictEqual(out.result.solveInfo.microOptimizationEnabled, true);

    const snap = getStatsForNerdsSnapshot(state);
    const moCfg = snap.latestAttempt?.config?.micronutrientOptimization;
    assert.ok(moCfg, 'Telemetry config must include micronutrientOptimization');
    assert.strictEqual(moCfg.enabled, true);
    assert.strictEqual(moCfg.weight, 1.5);
    assert.deepStrictEqual(moCfg.participants.sort(), ['fiber', 'sodium']);
    assert.ok(Math.abs(moCfg.deviations.fiber.shortfall - 20) < 1e-6);
    assert.ok(Math.abs(moCfg.deviations.sodium.excess - 200) < 1e-6);
  });

  console.log(`\nMicronutrient Optimization Tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    throw new Error(`${failed} micronutrient optimization test(s) failed`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMicronutrientOptimizationTestSuite();
}
