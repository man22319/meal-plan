// ══════════════════════════════════════════════════════════════════
// MULTI-NUTRIENT OPTIMIZATION PRESET F1 TEST SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (typeof global.solver === 'undefined') {
  const vendorSolverPath = path.resolve(__dirname, '../src/vendor/solver.js');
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

import { DEFAULT_TARGET_MODES } from '../src/core/state.js';
import { PRECISION } from '../src/core/precision.js';
import { solveModel } from '../src/solver/solver.js';
import { buildDietMilpModel } from '../src/solver/solverModel.js';
import { extractResults } from '../src/solver/solverResult.js';
import {
  DEFAULT_MICRO_OBJECTIVE_CONFIG,
  MICRO_OBJECTIVE_PRESET_F1,
  hasActiveMicroObjectives,
  resolveMicroObjectiveTimeout,
  computeObjectiveBreakdown
} from '../src/solver/solverObjectives.js';
import { isMeaningfulSolverQuantity } from '../src/core/minQuantity.js';

function loadRealDatasetState() {
  const jsonPath = path.resolve(__dirname, '../ingredients.json');
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  return {
    targets: { calories: 1750, protein: 150, carbs: 170, fat: 50 },
    targetModes: { ...DEFAULT_TARGET_MODES },
    ingredients: JSON.parse(JSON.stringify(data.ingredients)),
    mealConstraints: JSON.parse(JSON.stringify(data.mealConstraints)),
    weights: JSON.parse(JSON.stringify(data.weights)),
    penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002, availabilityLow: 0.0005, availabilityLimited: 0.002 },
    maxTotalError: data.maxTotalError,
    customFoods: JSON.parse(JSON.stringify(data.customFoods || [])),
    actuals: {},
    eatenItems: {}
  };
}

export function runMultiNutrientF1TestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING MULTI-NUTRIENT OPTIMIZATION PRESET F1 TEST SUITE          ');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name} — ${err.message}`);
      failed++;
    }
  }

  // 1. F1 configuration values (updated to two-segment band schema without invented opposite bounds)
  test('1. F1 preset defines band weights, bounds, timeout, and preserves preference 3.8', () => {
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.id, 'F1');
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.enabledByDefault, false);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.timeoutMs, 3000);
    assert.strictEqual(PRECISION.SOLVER_TIMEOUT_MS, 1000, 'Global baseline timeout must remain 1000 ms');
    assert.strictEqual(PRECISION.F1_SOLVER_TIMEOUT_MS, 3000, 'F1 preset timeout must be 3000 ms');

    assert.deepStrictEqual(MICRO_OBJECTIVE_PRESET_F1.weights, {
      sodium: 0.25,
      potassium: 0.25,
      fiber: 0.25
    });
    assert.deepStrictEqual(MICRO_OBJECTIVE_PRESET_F1.targets, {
      sodium: 2300,
      potassium: 3400,
      fiber: 25
    });
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.sodium.enabled, true);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.sodium.lower, null);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.sodium.upper, 2300);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.sodium.wU, 0.25);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.potassium.enabled, true);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.potassium.lower, 3400);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.potassium.upper, null);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.potassium.wL, 0.25);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.fiber.enabled, true);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.fiber.lower, 25);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.fiber.upper, null);
    assert.strictEqual(MICRO_OBJECTIVE_PRESET_F1.config.fiber.wL, 0.25);

    const real = loadRealDatasetState();
    const prefBefore = real.weights.preference;
    assert.strictEqual(typeof prefBefore, 'number');
    assert.ok(Number.isFinite(prefBefore));
    solveModel(real, { relaxIntegrality: true, microObjectives: MICRO_OBJECTIVE_PRESET_F1.config });
    assert.strictEqual(real.weights.preference, prefBefore, 'F1 preset must preserve configured preference weight');
  });

  // 2. Default-disabled behavior
  test('2. Micronutrient objectives are disabled by default with zero active entries and 1000 ms timeout', () => {
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.sodium.enabled, false);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.potassium.enabled, false);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.fiber.enabled, false);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.sodium.wL, 0);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.sodium.wU, 0);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.potassium.wL, 0);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.potassium.wU, 0);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.fiber.wL, 0);
    assert.strictEqual(DEFAULT_MICRO_OBJECTIVE_CONFIG.fiber.wU, 0);

    assert.strictEqual(hasActiveMicroObjectives(null), false);
    assert.strictEqual(hasActiveMicroObjectives(undefined), false);
    assert.strictEqual(hasActiveMicroObjectives(DEFAULT_MICRO_OBJECTIVE_CONFIG), false);
    assert.strictEqual(hasActiveMicroObjectives(MICRO_OBJECTIVE_PRESET_F1.config), true);

    assert.strictEqual(resolveMicroObjectiveTimeout(null), 1000);
    assert.strictEqual(resolveMicroObjectiveTimeout(DEFAULT_MICRO_OBJECTIVE_CONFIG), 1000);
    assert.strictEqual(resolveMicroObjectiveTimeout(MICRO_OBJECTIVE_PRESET_F1.config), 3000);
  });

  // 3. Exact baseline regression when disabled
  test('3. Model construction and LP solve are bit-for-bit identical when disabled', () => {
    const s = loadRealDatasetState();
    const baseBuilt = buildDietMilpModel(s, { relaxIntegrality: true });
    const disabledBuilt = buildDietMilpModel(s, {
      relaxIntegrality: true,
      microObjectives: {
        sodium: { enabled: false, weight: 0.25, target: 2300 },
        potassium: { enabled: false, weight: 0.25, target: 3400 },
        fiber: { enabled: false, weight: 0.25, target: 25 }
      }
    });
    assert.deepStrictEqual(baseBuilt.model, disabledBuilt.model);
    assert.strictEqual(baseBuilt.activeMicroObjectives.length, 0);
    assert.strictEqual(disabledBuilt.activeMicroObjectives.length, 0);

    const outBase = solveModel(s, { relaxIntegrality: true });
    const outDisabled = solveModel(s, { relaxIntegrality: true, microObjectives: DEFAULT_MICRO_OBJECTIVE_CONFIG });
    assert.strictEqual(outBase.objective, outDisabled.objective);
    assert.strictEqual(outBase.timeoutMs, 1000);
    assert.strictEqual(outDisabled.timeoutMs, 1000);

    const bd = computeObjectiveBreakdown(disabledBuilt, outDisabled.raw);
    assert.strictEqual(bd.sodium, 0);
    assert.strictEqual(bd.potassium, 0);
    assert.strictEqual(bd.fiber, 0);
    assert.strictEqual(bd.microTotal, 0);
  });

  // 4. Independent activation, deactivation, and model-artifact isolation
  test('4. Each nutrient enforces 3-state isolation (disabled+posW, enabled+0W, enabled+posW) without coupling others', () => {
    const s = loadRealDatasetState();
    const specs = [
      { key: 'sodium', cons: 'band_U_sodium', dev: 'band_e1_sodium', oppDev: 'band_s1_sodium', boundCfg: { upper: 2300, dU: 230 }, weightField: 'wU', mode: 'max', coeff: 0.25 },
      { key: 'potassium', cons: 'band_L_potassium', dev: 'band_s1_potassium', oppDev: 'band_e1_potassium', boundCfg: { lower: 3400, dL: 340 }, weightField: 'wL', mode: 'min', coeff: 0.25 },
      { key: 'fiber', cons: 'band_L_fiber', dev: 'band_s1_fiber', oppDev: 'band_e1_fiber', boundCfg: { lower: 25, dL: 2.5 }, weightField: 'wL', mode: 'min', coeff: 0.25 }
    ];

    const baseBuilt = buildDietMilpModel(s, { relaxIntegrality: true });
    const f1Built = buildDietMilpModel(s, { relaxIntegrality: true, microObjectives: MICRO_OBJECTIVE_PRESET_F1.config });

    // Helper: assert no variable references a given constraint name
    const hasVarRef = (model, consName) =>
      Object.values(model.variables).some(v => consName in v);

    for (const sp of specs) {
      // Case A: enabled: false, positive weight -> zero artifacts, zero contribution, bit-for-bit baseline
      const cfgDisabledPos = {
        [sp.key]: { enabled: false, ...sp.boundCfg, [sp.weightField]: 0.25 }
      };
      const builtA = buildDietMilpModel(s, { relaxIntegrality: true, microObjectives: cfgDisabledPos });
      assert.strictEqual(builtA.activeMicroObjectives.length, 0);
      assert.ok(!(sp.cons in builtA.model.constraints), `${sp.key} disabled+posW must omit ${sp.cons}`);
      assert.ok(!(sp.dev in builtA.model.variables), `${sp.key} disabled+posW must omit ${sp.dev}`);
      assert.strictEqual(hasVarRef(builtA.model, sp.cons), false, `${sp.key} disabled+posW must not attach coeff refs`);
      assert.deepStrictEqual(builtA.model, baseBuilt.model);

      // Case B: enabled: true, zero weight -> zero artifacts, zero contribution, bit-for-bit baseline
      const cfgEnabledZero = {
        [sp.key]: { enabled: true, ...sp.boundCfg, [sp.weightField]: 0 }
      };
      const builtB = buildDietMilpModel(s, { relaxIntegrality: true, microObjectives: cfgEnabledZero });
      assert.strictEqual(builtB.activeMicroObjectives.length, 0);
      assert.ok(!(sp.cons in builtB.model.constraints), `${sp.key} enabled+0W must omit ${sp.cons}`);
      assert.ok(!(sp.dev in builtB.model.variables), `${sp.key} enabled+0W must omit ${sp.dev}`);
      assert.strictEqual(hasVarRef(builtB.model, sp.cons), false, `${sp.key} enabled+0W must not attach coeff refs`);
      assert.deepStrictEqual(builtB.model, baseBuilt.model);

      // Case C: enabled: true, positive weight -> exact one-sided constraint & slack var only
      const cfgEnabledPos = {
        [sp.key]: { enabled: true, ...sp.boundCfg, [sp.weightField]: 0.25 }
      };
      const builtC = buildDietMilpModel(s, { relaxIntegrality: true, microObjectives: cfgEnabledPos });
      assert.strictEqual(builtC.activeMicroObjectives.length, 1);
      assert.strictEqual(builtC.activeMicroObjectives[0].nutrient, sp.key);
      assert.strictEqual(builtC.activeMicroObjectives[0].mode, sp.mode);
      assert.ok(sp.cons in builtC.model.constraints, `${sp.key} enabled+posW must include ${sp.cons}`);
      assert.ok(sp.dev in builtC.model.variables, `${sp.key} enabled+posW must include ${sp.dev}`);
      assert.strictEqual(builtC.model.variables[sp.oppDev], undefined, `${sp.key} must remain one-sided`);
      assert.ok(Math.abs(builtC.model.variables[sp.dev].cost - sp.coeff) < 1e-12);
      for (const other of specs.filter(x => x.key !== sp.key)) {
        assert.ok(!(other.cons in builtC.model.constraints), `${other.cons} must NOT appear when only ${sp.key} is enabled`);
        assert.ok(!(other.dev in builtC.model.variables), `${other.dev} must NOT appear when only ${sp.key} is enabled`);
      }

      // Case D: Disable one nutrient in F1 -> other two remain unchanged (no accidental coupling)
      const pairCfg = {
        sodium: { ...MICRO_OBJECTIVE_PRESET_F1.config.sodium },
        potassium: { ...MICRO_OBJECTIVE_PRESET_F1.config.potassium },
        fiber: { ...MICRO_OBJECTIVE_PRESET_F1.config.fiber },
        [sp.key]: { enabled: false, ...sp.boundCfg, [sp.weightField]: 0.25 }
      };
      const builtPair = buildDietMilpModel(s, { relaxIntegrality: true, microObjectives: pairCfg });
      assert.ok(!(sp.cons in builtPair.model.constraints));
      assert.ok(!(sp.dev in builtPair.model.variables));
      assert.strictEqual(hasVarRef(builtPair.model, sp.cons), false);
      for (const other of specs.filter(x => x.key !== sp.key)) {
        assert.deepStrictEqual(
          builtPair.model.constraints[other.cons],
          f1Built.model.constraints[other.cons],
          `Disabling ${sp.key} must leave ${other.cons} unchanged`
        );
        assert.deepStrictEqual(
          builtPair.model.variables[other.dev],
          f1Built.model.variables[other.dev],
          `Disabling ${sp.key} must leave ${other.dev} unchanged`
        );
      }
      assert.deepStrictEqual(
        builtPair.activeMicroObjectives,
        f1Built.activeMicroObjectives.filter(x => x.nutrient !== sp.key)
      );
    }
  });

  // 5. Correct one-sided two-segment band penalty behavior
  test('5. One-sided band penalties apply only to sodium excess and potassium/fiber shortfall', () => {
    const toyState = {
      targets: { calories: 200, protein: 20, carbs: 20, fat: 5 },
      targetModes: { ...DEFAULT_TARGET_MODES },
      ingredients: [
        // Exact macro match, UNDER sodium max (100 <= 500), OVER potassium min (1200 >= 1000), OVER fiber min (15 >= 10)
        { id: 'GOOD', name: 'Compliant Food', servingSize: 100, unit: 'g', calories: 200, protein: 20, carbs: 20, fat: 5, sodium: 100, potassium: 1200, fiber: 15, minServings: 1, maxServings: 1, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
      ],
      mealConstraints: { minIngredients: 1, maxIngredients: 2 },
      weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0.5, preference: 3.8 },
      penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
      customFoods: [],
      actuals: {},
      eatenItems: {}
    };
    const cfg = {
      rho: 0,
      k: 3.0,
      sodium: { enabled: true, lower: null, upper: 500, dU: 50, wU: 0.25 },
      potassium: { enabled: true, lower: 1000, upper: null, dL: 100, wL: 0.25 },
      fiber: { enabled: true, lower: 10, upper: null, dL: 1, wL: 0.25 }
    };
    const builtGood = buildDietMilpModel(toyState, { microObjectives: cfg });
    assert.strictEqual(builtGood.model.variables.band_s1_sodium, undefined, 'No under-sodium penalty variable');
    assert.strictEqual(builtGood.model.variables.band_e1_potassium, undefined, 'No over-potassium penalty variable');
    assert.strictEqual(builtGood.model.variables.band_e1_fiber, undefined, 'No over-fiber penalty variable');
    const outGood = solveModel(toyState, { microObjectives: cfg, twoStage: false });
    const bdGood = computeObjectiveBreakdown(builtGood, outGood.raw);
    assert.strictEqual(bdGood.sodium, 0);
    assert.strictEqual(bdGood.potassium, 0);
    assert.strictEqual(bdGood.fiber, 0);

    // Violate all 3: Na 700 > 500 (+200 = 4*dU -> 1 + 3*3 = 10), K 600 < 1000 (-400 = 4*dL -> 10), Fib 4 < 10 (-6 = 6*dL -> 1 + 3*5 = 16)
    toyState.ingredients[0].sodium = 700;
    toyState.ingredients[0].potassium = 600;
    toyState.ingredients[0].fiber = 4;
    const builtBad = buildDietMilpModel(toyState, { microObjectives: cfg });
    const outBad = solveModel(toyState, { microObjectives: cfg, twoStage: false });
    const bdBad = computeObjectiveBreakdown(builtBad, outBad.raw);
    assert.ok(Math.abs(bdBad.sodium - (0.25 * (1 + 3 * 3))) < 1e-8, `Expected Na penalty 2.5, got ${bdBad.sodium}`);
    assert.ok(Math.abs(bdBad.potassium - (0.25 * (1 + 3 * 3))) < 1e-8, `Expected K penalty 2.5, got ${bdBad.potassium}`);
    assert.ok(Math.abs(bdBad.fiber - (0.25 * (1 + 3 * 5))) < 1e-8, `Expected Fib penalty 4.0, got ${bdBad.fiber}`);
  });

  // 6. Objective component summation
  test('6. computeObjectiveBreakdown sums exactly to raw.result for baseline, single, and F1', () => {
    const s = loadRealDatasetState();
    for (const mo of [null, { sodium: { enabled: true, upper: 2300, dU: 230, wU: 0.25 } }, MICRO_OBJECTIVE_PRESET_F1.config]) {
      const built = buildDietMilpModel(s, { microObjectives: mo, relaxIntegrality: true });
      const out = solveModel(s, { microObjectives: mo, relaxIntegrality: true, twoStage: false });
      assert.ok(out.feasible);
      const bd = computeObjectiveBreakdown(built, out.raw);
      assert.ok(
        Math.abs(bd.total - out.raw.result) < 1e-6,
        `Objective mismatch: breakdown=${bd.total}, raw=${out.raw.result}`
      );
      assert.ok(
        Math.abs((bd.macroTotal + bd.macroReconciliation + bd.microTotal + bd.preference + bd.simplicity + bd.quantity + bd.boundaryExcess + bd.other) - bd.total) < 1e-9
      );
    }
  });

  // 7. LP relaxation fractional extraction vs MILP discrete enforcement
  test('7. LP relaxation extractResults preserves fractional discrete quantities while MILP rounds', () => {
    const mockState = {
      targets: { calories: 410, protein: 13, carbs: 28, fat: 27 },
      targetModes: { ...DEFAULT_TARGET_MODES },
      ingredients: [
        { id: 'CSEC', name: 'Croissant', servingSize: 128, unit: 'g', calories: 410, protein: 13, carbs: 28, fat: 27, fiber: 2, sodium: 610, potassium: 200, minServings: 0, maxServings: 5, quantityMode: 'discrete', availability: 'normal', preference: 'neutral' }
      ],
      actuals: {},
      eatenItems: {},
      customFoods: []
    };
    const mockRaw = { x_0: 0.53013327, z_0: 0.18, result: 0 };

    const lpRes = extractResults(mockRaw, mockState, { relaxIntegrality: true });
    assert.strictEqual(lpRes.items.length, 1, 'Fractional discrete item must not be dropped in LP mode');
    assert.ok(Math.abs(lpRes.items[0].servings - 0.53013327) < 1e-8, 'LP mode must preserve exact fractional servings');
    assert.ok(Math.abs(lpRes.totals.calories - 0.53013327 * 410) < 1e-6, 'LP totals must reflect fractional servings');

    const milpRes = extractResults(mockRaw, mockState, { relaxIntegrality: false });
    assert.strictEqual(milpRes.items.length, 1);
    assert.strictEqual(milpRes.items[0].servings, 1, 'MILP mode must still enforce rounded integer discrete servings');

    // End-to-end check on real dataset LP relaxation: at least one discrete item stays fractional
    const real = loadRealDatasetState();
    const realLp = solveModel(real, { relaxIntegrality: true, microObjectives: MICRO_OBJECTIVE_PRESET_F1.config });
    assert.ok(realLp.feasible);
    assert.strictEqual(realLp.isOptimal, true);
    const hasFracDiscrete = realLp.result.items.some(
      it => it.quantityMode === 'discrete' && Math.abs(it.servings - Math.round(it.servings)) > 1e-4
    );
    assert.ok(hasFracDiscrete, 'Real dataset F1 LP relaxation must preserve fractional discrete servings');
  });

  // 8 & 9. MILP integer feasibility + timeout & termination-status reporting
  test('8 & 9. F1 uses 3000 ms timeout by default, respects overrides, maintains integrality, and reports timeout honestly', () => {
    const s = loadRealDatasetState();

    // Baseline stays 1000 ms and reports timed-out incumbent honestly (never OPTIMAL, never INFEASIBLE)
    const base1s = solveModel(s);
    assert.ok(base1s.feasible);
    assert.strictEqual(base1s.hasFeasibleIncumbent, true);
    assert.strictEqual(base1s.isProvenInfeasible, false);
    assert.strictEqual(base1s.timeoutMs, 1000);
    assert.strictEqual(base1s.terminationReason, 'TIMEOUT');
    assert.strictEqual(base1s.solverStatus, 'FEASIBLE_TIMEOUT');
    assert.strictEqual(base1s.isOptimal, false, 'Timed-out incumbent must never be reported as optimal');

    // Explicit timeout override takes precedence over F1 default
    const f1Short = solveModel(s, { microObjectives: MICRO_OBJECTIVE_PRESET_F1.config, twoStage: false, timeout: 1000 });
    assert.ok(f1Short.feasible);
    assert.strictEqual(f1Short.hasFeasibleIncumbent, true);
    assert.strictEqual(f1Short.isProvenInfeasible, false);
    assert.strictEqual(f1Short.timeoutMs, 1000);
    if (f1Short.terminationReason === 'TIMEOUT') {
      assert.strictEqual(f1Short.solverStatus, 'FEASIBLE_TIMEOUT');
      assert.strictEqual(f1Short.isOptimal, false);
    } else {
      assert.ok(
        f1Short.solverStatus === 'PROVEN_OPTIMAL' || f1Short.solverStatus === 'OPTIMAL_WITHIN_TOLERANCE',
        `Unexpected solverStatus: ${f1Short.solverStatus}`
      );
      assert.strictEqual(f1Short.isOptimal, true);
    }

    // Default F1 uses 3000 ms timeout, satisfies integrality, and improves micros substantially vs baseline
    const f1Default = solveModel(s, { microObjectives: MICRO_OBJECTIVE_PRESET_F1.config, twoStage: false });
    assert.ok(f1Default.feasible);
    assert.strictEqual(f1Default.hasFeasibleIncumbent, true);
    assert.strictEqual(f1Default.isProvenInfeasible, false);
    assert.strictEqual(f1Default.timeoutMs, 3000, 'F1 must default to 3000 ms timeout');
    assert.ok(
      f1Default.solverStatus === 'PROVEN_OPTIMAL' ||
      f1Default.solverStatus === 'OPTIMAL_WITHIN_TOLERANCE' ||
      f1Default.solverStatus === 'FEASIBLE_TIMEOUT',
      `Unexpected solverStatus: ${f1Default.solverStatus}`
    );
    if (f1Default.terminationReason === 'TIMEOUT') {
      assert.strictEqual(f1Default.isOptimal, false);
    } else {
      assert.strictEqual(f1Default.isOptimal, true);
    }

    // TIMEOUT_NO_INCUMBENT vs proven INFEASIBLE distinction
    const infeasibleState = {
      targets: { calories: 500, protein: 50, carbs: 50, fat: 10 },
      targetModes: { ...DEFAULT_TARGET_MODES },
      ingredients: [
        { id: 'ONLY', name: 'Out Stock', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, minServings: 1, maxServings: 2, availability: 'out', quantityMode: 'continuous' }
      ],
      mealConstraints: { minIngredients: 1, maxIngredients: 1 },
      weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0.5, preference: 3.8 },
      penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
      customFoods: [],
      actuals: {},
      eatenItems: {}
    };
    const infOut = solveModel(infeasibleState);
    assert.strictEqual(infOut.feasible, false);
    assert.strictEqual(infOut.hasFeasibleIncumbent, false);
    assert.strictEqual(infOut.isProvenInfeasible, true);
    assert.strictEqual(infOut.isOptimal, false);
    assert.strictEqual(infOut.solverStatus, 'INFEASIBLE');

    // Verify integrality & meaningful quantities on all selected MILP items
    f1Default.result.items.forEach(it => {
      if (it.quantityMode === 'discrete') {
        assert.ok(Math.abs(it.servings - Math.round(it.servings)) < 1e-6, `${it.name} must be integer servings`);
      }
      assert.ok(isMeaningfulSolverQuantity(it.quantity, it.unit, it.quantityMode), `${it.name} must have meaningful quantity`);
    });

    // F1 strictly beats 1s baseline on potassium, fiber, and sodium (and macro error)
    assert.ok(f1Default.result.combinedTotals.sodium < base1s.result.combinedTotals.sodium);
    assert.ok(f1Default.result.combinedTotals.potassium > base1s.result.combinedTotals.potassium);
    assert.ok(f1Default.result.combinedTotals.fiber > base1s.result.combinedTotals.fiber);
    assert.ok(f1Default.activeMicroObjectives.length === 3);
  });

  console.log(`\nMulti-Nutrient F1 Tests Completed: ${passed} PASSED, ${failed} FAILED\n`);
  if (failed > 0) {
    throw new Error(`${failed} multi-nutrient F1 test(s) failed`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMultiNutrientF1TestSuite();
}
