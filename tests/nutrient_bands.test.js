// ══════════════════════════════════════════════════════════════════
// NUTRIENT-BAND TWO-SEGMENT PIECEWISE-LINEAR & TWO-STAGE TEST SUITE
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
import { solveModel } from '../src/solver/solver.js';
import { buildDietMilpModel } from '../src/solver/solverModel.js';
import { computeObjectiveBreakdown } from '../src/solver/solverObjectives.js';
import {
  evaluateNutrientTarget,
  classifyNutrientDeviationForColor
} from '../src/core/nutrients.js';
import {
  getDeviationColor,
  formatSignedDeviationPercent
} from '../src/core/deviationColor.js';
import { formatNutrientEvaluation } from '../src/core/reportFormatters.js';

function makeToyBase(overrides = {}) {
  return {
    targets: { calories: 500, protein: 30, carbs: 50, fat: 15 },
    targetModes: { ...DEFAULT_TARGET_MODES },
    mealConstraints: { minIngredients: 0, maxIngredients: 10 },
    weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0, preference: 0 },
    penalties: { simplicity: 0, quantity: 0, boundaryExcess: 0 },
    customFoods: [],
    actuals: {},
    eatenItems: {},
    ingredients: [],
    ...overrides
  };
}

export function runNutrientBandsTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING NUTRIENT-BAND OPTIMIZATION TEST SUITE                     ');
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

  // 1. Directional rewards/variables removed completely
  test('NB-1: No directional sodium/potassium reward or legacy one-sided slack variables remain', () => {
    const s = makeToyBase({
      ingredients: [
        { id: 'A', name: 'Food A', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 1800, potassium: 3500, fiber: 25, minServings: 1, maxServings: 1, quantityMode: 'continuous', availability: 'normal' }
      ]
    });
    const bands = {
      rho: 0.5,
      k: 3.0,
      sodium: { enabled: true, lower: 1500, upper: 2300, dL: 200, dU: 200, wL: 1, wU: 1 },
      potassium: { enabled: true, lower: 3000, upper: 4200, dL: 300, dU: 300, wL: 1, wU: 1 },
      fiber: { enabled: true, lower: 20, upper: null, dL: 5, wL: 1 }
    };
    const built = buildDietMilpModel(s, { nutrientBands: bands });
    const varNames = Object.keys(built.model.variables);
    const conNames = Object.keys(built.model.constraints);

    for (const forbidden of ['dP_sodium', 'dM_sodium', 'dP_potassium', 'dM_potassium', 'dM_fiber', 'dP_fiber', 'micro_short_sodium', 'micro_excess_sodium', 'micro_short_potassium', 'micro_excess_potassium', 'micro_short_fiber', 'micro_excess_fiber']) {
      assert.ok(!varNames.includes(forbidden), `Forbidden legacy variable present: ${forbidden}`);
    }
    for (const forbidden of ['daily_sodium', 'daily_potassium', 'daily_fiber', 'micro_sodium', 'micro_potassium', 'micro_fiber']) {
      assert.ok(!conNames.includes(forbidden), `Forbidden legacy constraint present: ${forbidden}`);
    }
    // No binary or integer variables introduced for piecewise segments
    const binKeys = Object.keys(built.model.binaries || {});
    const intKeys = Object.keys(built.model.ints || {});
    assert.ok(binKeys.every(k => !k.startsWith('band_')), `Band variables must not be binary: ${binKeys.join(', ')}`);
    assert.ok(intKeys.every(k => !k.startsWith('band_')), `Band variables must not be integer: ${intKeys.join(', ')}`);
    // With minServings: 0 and maxIngredients >= ingredients.length, only the semi-continuous 2g indicator z_0 may be binary (never band_*)
    const sNoBin = makeToyBase({
      ingredients: [
        { id: 'A', name: 'Food A', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 1800, potassium: 3500, fiber: 25, minServings: 0, maxServings: 1, quantityMode: 'continuous', availability: 'normal' }
      ]
    });
    const builtNoBin = buildDietMilpModel(sNoBin, { nutrientBands: bands });
    const noBinKeys = Object.keys(builtNoBin.model.binaries || {});
    assert.ok(noBinKeys.every(k => !k.startsWith('band_')), `Piecewise segments must not introduce binary variables: ${noBinKeys.join(', ')}`);
  });

  // 2. Sodium is NOT incentivized toward zero under a two-sided band
  test('NB-2: Sodium band penalizes below-lower intake (0 mg sodium no longer preferred over in-band)', () => {
    const s = makeToyBase({
      ingredients: [
        { id: 'ZERO_NA', name: 'ZeroNa', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 0, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'preferred' },
        { id: 'BAND_NA', name: 'InBandNa', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 1900, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'neutral' }
      ],
      weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0, preference: 3.8 }
    });
    const bands = {
      rho: 0.5,
      k: 3.0,
      sodium: { enabled: true, lower: 1500, upper: 2300, dL: 200, dU: 200, wL: 1, wU: 1 }
    };
    const out = solveModel(s, { nutrientBands: bands });
    assert.ok(out.feasible);
    assert.strictEqual(out.result.totals.sodium, 1900, 'Should pick in-band 1900 mg sodium over 0 mg');
    assert.strictEqual(out.raw.band_s1_sodium || 0, 0);
    assert.strictEqual(out.raw.band_s2_sodium || 0, 0);
    assert.strictEqual(out.raw.band_e1_sodium || 0, 0);
    assert.strictEqual(out.raw.band_e2_sodium || 0, 0);
  });

  // 3. Potassium is NOT incentivized toward arbitrarily high intake under a two-sided band
  test('NB-3: Potassium band penalizes above-upper intake (6000 mg no longer preferred over in-band)', () => {
    const s = makeToyBase({
      ingredients: [
        { id: 'MEGA_K', name: 'MegaK', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, potassium: 6000, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'preferred' },
        { id: 'BAND_K', name: 'InBandK', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, potassium: 3500, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'neutral' }
      ],
      weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0, preference: 3.8 }
    });
    const bands = {
      rho: 0.5,
      k: 3.0,
      potassium: { enabled: true, lower: 3000, upper: 4200, dL: 300, dU: 300, wL: 1, wU: 1 }
    };
    const out = solveModel(s, { nutrientBands: bands });
    assert.ok(out.feasible);
    assert.strictEqual(out.result.totals.potassium, 3500, 'Should pick in-band 3500 mg potassium over 6000 mg');
    assert.strictEqual(out.raw.band_e1_potassium || 0, 0);
    assert.strictEqual(out.raw.band_e2_potassium || 0, 0);
  });

  // 4. In-band zero deviation penalty (including exact boundary values L and U)
  test('NB-4: In-band intake (including exact L and U boundaries) incurs zero band penalty', () => {
    const bands = {
      rho: 1.0,
      k: 4.0,
      sodium: { enabled: true, lower: 1500, upper: 2300, dL: 200, dU: 200, wL: 2, wU: 2 }
    };
    for (const na of [1500, 1750, 2000, 2300]) {
      const s = makeToyBase({
        ingredients: [
          { id: 'F', name: 'Exact', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: na, minServings: 1, maxServings: 1, quantityMode: 'continuous', availability: 'normal' }
        ],
        mealConstraints: { minIngredients: 1, maxIngredients: 1 }
      });
      const built = buildDietMilpModel(s, { nutrientBands: bands });
      const out = solveModel(s, { nutrientBands: bands, twoStage: false });
      assert.ok(out.feasible);
      const bd = computeObjectiveBreakdown(built, out.raw);
      assert.ok(Math.abs(bd.sodium) < 1e-9, `Expected 0 sodium penalty at ${na} mg, got ${bd.sodium}`);
      assert.ok(Math.abs(bd.worstViolation) < 1e-9, `Expected 0 z penalty at ${na} mg, got ${bd.worstViolation}`);
    }
  });

  // 5. Piecewise-linear monotonicity, segment-1 saturation before segment-2, steeper second segment
  test('NB-5: Two-segment penalty fills s1/e1 before s2/e2 with strictly steeper slope k > 1', () => {
    const k = 3.5;
    const wL = 2.0;
    const wU = 1.5;
    const dL = 200;
    const dU = 100;
    const L = 1500;
    const U = 2300;
    const bands = {
      rho: 0,
      k,
      sodium: { enabled: true, lower: L, upper: U, dL, dU, wL, wU }
    };

    const solveAt = (na) => {
      const s = makeToyBase({
        ingredients: [
          { id: 'F', name: 'Exact', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: na, minServings: 1, maxServings: 1, quantityMode: 'continuous', availability: 'normal' }
        ],
        mealConstraints: { minIngredients: 1, maxIngredients: 1 }
      });
      const built = buildDietMilpModel(s, { nutrientBands: bands });
      const out = solveModel(s, { nutrientBands: bands, twoStage: false });
      assert.ok(out.feasible);
      const bd = computeObjectiveBreakdown(built, out.raw);
      return { raw: out.raw, penalty: bd.sodium };
    };

    // Lower side: 1400 (0.5*dL below L), 1300 (1.0*dL), 1100 (2.0*dL)
    const l0 = solveAt(1500);
    const l1 = solveAt(1400);
    const l2 = solveAt(1300);
    const l3 = solveAt(1100);

    assert.ok(Math.abs(l1.raw.band_s1_sodium - 0.5) < 1e-6);
    assert.ok(Math.abs(l1.raw.band_s2_sodium || 0) < 1e-6, 's2 must stay 0 before s1 saturates');
    assert.ok(Math.abs(l2.raw.band_s1_sodium - 1.0) < 1e-6);
    assert.ok(Math.abs(l2.raw.band_s2_sodium || 0) < 1e-6);
    assert.ok(Math.abs(l3.raw.band_s1_sodium - 1.0) < 1e-6, 's1 must saturate at 1 before s2 fills');
    assert.ok(Math.abs(l3.raw.band_s2_sodium - 1.0) < 1e-6);
    assert.ok(Math.abs(l1.penalty - (wL * 0.5)) < 1e-6);
    assert.ok(Math.abs(l3.penalty - (wL * (1 + k * 1))) < 1e-6);
    assert.ok(l0.penalty < l1.penalty && l1.penalty < l2.penalty && l2.penalty < l3.penalty);
    // Marginal slope in segment 2 strictly exceeds segment 1 by factor k
    const slope1L = (l2.penalty - l1.penalty) / 100;
    const slope2L = (l3.penalty - l2.penalty) / 200;
    assert.ok(Math.abs(slope2L / slope1L - k) < 1e-6);

    // Upper side: 2350 (0.5*dU), 2400 (1.0*dU), 2600 (3.0*dU)
    const u0 = solveAt(2300);
    const u1 = solveAt(2350);
    const u2 = solveAt(2400);
    const u3 = solveAt(2600);

    assert.ok(Math.abs(u1.raw.band_e1_sodium - 0.5) < 1e-6);
    assert.ok(Math.abs(u1.raw.band_e2_sodium || 0) < 1e-6, 'e2 must stay 0 before e1 saturates');
    assert.ok(Math.abs(u3.raw.band_e1_sodium - 1.0) < 1e-6, 'e1 must saturate at 1 before e2 fills');
    assert.ok(Math.abs(u3.raw.band_e2_sodium - 2.0) < 1e-6);
    assert.ok(u0.penalty < u1.penalty && u1.penalty < u2.penalty && u2.penalty < u3.penalty);
    const slope1U = (u2.penalty - u1.penalty) / 50;
    const slope2U = (u3.penalty - u2.penalty) / 200;
    assert.ok(Math.abs(slope2U / slope1U - k) < 1e-6);
  });

  // 6. One-sided bands create no artificial constraint on omitted side
  test('NB-6: Lower and upper bounds work independently; omitted sides add no constraints or vars', () => {
    const s = makeToyBase({
      ingredients: [
        { id: 'F', name: 'Food', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 0, potassium: 9000, fiber: 80, minServings: 1, maxServings: 1, quantityMode: 'continuous', availability: 'normal' }
      ],
      mealConstraints: { minIngredients: 1, maxIngredients: 1 }
    });
    const bands = {
      rho: 0.5,
      k: 3.0,
      sodium: { enabled: true, lower: null, upper: 2300, dU: 230, wU: 1 },
      potassium: { enabled: true, lower: 3400, upper: null, dL: 340, wL: 1 }
    };
    const built = buildDietMilpModel(s, { nutrientBands: bands });
    assert.ok(!('band_L_sodium' in built.model.constraints));
    assert.ok(!('band_s1_sodium' in built.model.variables));
    assert.ok(!('band_s2_sodium' in built.model.variables));
    assert.ok('band_U_sodium' in built.model.constraints);

    assert.ok(!('band_U_potassium' in built.model.constraints));
    assert.ok(!('band_e1_potassium' in built.model.variables));
    assert.ok(!('band_e2_potassium' in built.model.variables));
    assert.ok('band_L_potassium' in built.model.constraints);

    const out = solveModel(s, { nutrientBands: bands, twoStage: false });
    assert.ok(out.feasible);
    const bd = computeObjectiveBreakdown(built, out.raw);
    assert.strictEqual(bd.sodium, 0, 'Sodium=0 incurs 0 penalty when lower bound is omitted');
    assert.strictEqual(bd.potassium, 0, 'Potassium=9000 incurs 0 penalty when upper bound is omitted');
    assert.strictEqual(bd.worstViolation, 0);

    // Invalid bounds rejected
    assert.throws(() => buildDietMilpModel(s, {
      nutrientBands: { sodium: { enabled: true, lower: 2500, upper: 2000, wL: 1, wU: 1 } }
    }), /cannot exceed upper/i);
    assert.throws(() => buildDietMilpModel(s, {
      nutrientBands: { sodium: { enabled: true, upper: 2000, dU: 0, wU: 1 } }
    }), /positive finite/i);
    assert.throws(() => buildDietMilpModel(s, {
      nutrientBands: { sodium: { enabled: true, upper: 2000, k: 1, wU: 1 } }
    }), /k > 1/i);
  });

  // 7. Worst-violation term z behaves as intended (and rho=0 omits z)
  test('NB-7: Worst-violation term z tracks max normalized violation and favors balanced deviations', () => {
    // Option A: Na excess 2.0*dU, K shortfall 0.0*dL (sum=2.0, max=2.0)
    // Option B: Na excess 1.0*dU, K shortfall 1.0*dL (sum=2.0, max=1.0)
    // Even with k close to 1.01, rho > 0 strictly favors Option B via z!
    const s = makeToyBase({
      ingredients: [
        { id: 'SPIKED', name: 'Spiked', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 2400, potassium: 3400, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal' },
        { id: 'BALANCED', name: 'Balanced', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 2200, potassium: 3200, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal' }
      ]
    });
    const bands = {
      rho: 2.0,
      k: 1.01,
      sodium: { enabled: true, upper: 2000, dU: 200, wU: 1 },
      potassium: { enabled: true, lower: 3400, dL: 200, wL: 1 }
    };
    const out = solveModel(s, { nutrientBands: bands });
    assert.ok(out.feasible);
    assert.strictEqual(out.result.totals.sodium, 2200, 'Should prefer balanced violations (max=1) over single spike (max=2)');
    assert.ok(Math.abs(out.raw.band_z - 1.0) < 1e-6, `Expected z=1.0, got ${out.raw.band_z}`);

    // rho = 0 omits band_z completely
    const builtNoZ = buildDietMilpModel(s, { nutrientBands: { ...bands, rho: 0 } });
    assert.ok(!('band_z' in builtNoZ.model.variables));
    assert.ok(!('band_zU_sodium' in builtNoZ.model.constraints));
    assert.ok(!('band_zL_potassium' in builtNoZ.model.constraints));
  });

  // 8. Missing nutrient data is NOT treated as measured zero
  test('NB-8: Missing nutrient data excluded from free selection while measured 0 stays allowed', () => {
    const s = makeToyBase({
      ingredients: [
        // Missing sodium: if coerced to 0, it would falsely tie/beat MeasuredZero & LowNa!
        { id: 'MISS', name: 'MissingNa', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: '', minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'preferred' },
        { id: 'ZERO', name: 'MeasuredZeroNa', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 0, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'neutral' }
      ],
      weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0, preference: 3.8 }
    });
    const bands = {
      rho: 0.5,
      k: 3.0,
      sodium: { enabled: true, upper: 500, dU: 100, wU: 1 }
    };
    const built = buildDietMilpModel(s, { nutrientBands: bands });
    assert.deepStrictEqual(built.nutrientBands.missingDataByNutrient.sodium, ['MISS']);
    assert.ok(built.nutrientBands.excludedIngredientIndices.includes(0));
    assert.ok(!built.nutrientBands.excludedIngredientIndices.includes(1), 'Measured 0 must NOT be treated as missing');
    assert.ok(built.nutrientBands.notices.some(n => n.includes('lack sodium data')));

    const out = solveModel(s, { nutrientBands: bands });
    assert.ok(out.feasible);
    assert.strictEqual(out.result.items.length, 1);
    assert.strictEqual(out.result.items[0].name, 'MeasuredZeroNa');
    assert.strictEqual(out.result.totals.sodium, 0);
    assert.strictEqual(out.result.totals.sodiumUnknown, false);

    // Recorded item with missing data must mark incompleteLockedData and unevaluable deviation
    const sLocked = makeToyBase({
      ingredients: [
        { id: 'MISS', name: 'MissingNa', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: null, minServings: 0, maxServings: 1, quantityMode: 'continuous', availability: 'normal' }
      ],
      actuals: { MISS: { actualQuantity: 100, plannedQuantityAtRecord: 100 } },
      targets: { calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 2000 }
    });
    const builtLocked = buildDietMilpModel(sLocked, { nutrientBands: bands });
    assert.strictEqual(builtLocked.nutrientBands.participants[0].incompleteLockedData, true);
    const outLocked = solveModel(sLocked, { nutrientBands: bands });
    assert.ok(outLocked.feasible);
    assert.strictEqual(outLocked.result.totals.sodium, null);
    assert.strictEqual(outLocked.result.totals.sodiumUnknown, true);
    assert.strictEqual(outLocked.result.combinedDeviations.sodium.state, 'unevaluable');
    assert.strictEqual(outLocked.result.combinedDeviations.sodium.met, null);
  });

  // 9. Portion and variety constraints remain functional
  test('NB-9: Serving bounds, availability caps, and meal ingredient limits stay enforced', () => {
    const s = makeToyBase({
      targets: { calories: 600, protein: 60, carbs: 60, fat: 20 },
      mealConstraints: { minIngredients: 2, maxIngredients: 2 },
      ingredients: [
        { id: 'A', name: 'SuperFood', servingSize: 100, unit: 'g', calories: 300, protein: 30, carbs: 30, fat: 10, sodium: 1800, potassium: 3400, minServings: 0, maxServings: 1, quantityMode: 'continuous', availability: 'limited' },
        { id: 'B', name: 'BackupFood', servingSize: 100, unit: 'g', calories: 300, protein: 30, carbs: 30, fat: 10, sodium: 0, potassium: 0, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' },
        { id: 'C', name: 'OutFood', servingSize: 100, unit: 'g', calories: 300, protein: 30, carbs: 30, fat: 10, sodium: 1800, potassium: 3400, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'out' }
      ]
    });
    const bands = {
      rho: 0.5,
      k: 3.0,
      sodium: { enabled: true, lower: 1500, upper: 2300, dL: 200, dU: 200, wL: 1, wU: 1 },
      potassium: { enabled: true, lower: 3000, upper: 4200, dL: 300, dU: 300, wL: 1, wU: 1 }
    };
    const out = solveModel(s, { nutrientBands: bands });
    assert.ok(out.feasible);
    const items = out.result.items;
    assert.strictEqual(items.length, 2, 'minIngredients=maxIngredients=2 must be respected');
    assert.ok(!items.some(it => it.name === 'OutFood'), 'out availability food must never be picked');
    const superItem = items.find(it => it.name === 'SuperFood');
    assert.ok(superItem && superItem.servings <= 1 + 1e-6, 'maxServings=1 must cap SuperFood');
  });

  // 10. Two-stage priority prevents food preferences from overriding nutrition
  test('NB-10: Two-stage solve preserves Stage 1 nutritional adequacy before optimizing preferences', () => {
    const s = makeToyBase({
      weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0, preference: 5.0 },
      ingredients: [
        // Preferred food violates sodium upper bound badly; disliked food is perfectly in-band.
        { id: 'PREF_BAD', name: 'PreferredHighNa', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 4000, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'preferred' },
        { id: 'DIS_GOOD', name: 'DislikedInBand', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 1900, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'not_preferred' }
      ]
    });
    const bands = {
      rho: 0.25,
      k: 3.0,
      sodium: { enabled: true, lower: 1500, upper: 2300, dL: 200, dU: 200, wL: 0.2, wU: 0.2 }
    };
    const twoStageOut = solveModel(s, { nutrientBands: bands, twoStage: true });
    assert.ok(twoStageOut.feasible);
    assert.strictEqual(twoStageOut.twoStage.enabled, true);
    assert.strictEqual(twoStageOut.twoStage.stage2.fellBackToStage1, false);
    assert.strictEqual(twoStageOut.result.totals.sodium, 1900, 'Two-stage must choose compliant food despite preference');
    assert.ok(twoStageOut.twoStage.stage2.stage1Drift <= twoStageOut.twoStage.stage1Tolerance + 1e-6);

    // Tie-breaking check: when two compliant foods have identical Stage 1 objective, Stage 2 picks preferred!
    const sTie = makeToyBase({
      weights: { calories: 5, protein: 5, carbs: 5, fat: 5, macroReconciliation: 0, preference: 1.0 },
      ingredients: [
        { id: 'A', name: 'DislikedGood', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 1900, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'not_preferred' },
        { id: 'B', name: 'PreferredGood', servingSize: 100, unit: 'g', calories: 500, protein: 30, carbs: 50, fat: 15, sodium: 2000, minServings: 0, maxServings: 1, quantityMode: 'discrete', availability: 'normal', preference: 'preferred' }
      ]
    });
    const tieOut = solveModel(sTie, { nutrientBands: bands, twoStage: true });
    assert.ok(tieOut.feasible);
    assert.strictEqual(tieOut.result.items[0].name, 'PreferredGood', 'Stage 2 should pick preferred among nutritionally equal options');
  });

  // 11. Deviation classification feeds deviationColor.js accurately
  test('NB-11: Upstream classification feeds deviationColor.js with neutral in-band/favorable and adverse out-of-band', () => {
    // In-band range -> neutral gray
    const inBandEv = evaluateNutrientTarget('sodium', 1900, { min: 1500, max: 2300 });
    const inBandCls = classifyNutrientDeviationForColor(inBandEv);
    const inBandColor = getDeviationColor(inBandCls.adverseMagnitudePct, inBandCls.colorOptions);
    assert.strictEqual(inBandCls.classification, 'in_band');
    assert.strictEqual(inBandCls.adverseMagnitudePct, 0);
    assert.strictEqual(inBandColor.state, 'neutral');
    assert.strictEqual(inBandColor.C, 0);

    // Adverse lower-bound shortfall on range -> gradient adverse color + negative signed text
    const lowEv = evaluateNutrientTarget('sodium', 1200, { min: 1500, max: 2300 });
    const lowCls = classifyNutrientDeviationForColor(lowEv);
    const lowColor = getDeviationColor(lowCls.adverseMagnitudePct, lowCls.colorOptions);
    assert.strictEqual(lowCls.classification, 'adverse_low');
    assert.ok(Math.abs(lowCls.signedDeviationPct - (-20)) < 1e-9);
    assert.ok(Math.abs(lowCls.adverseMagnitudePct - 20) < 1e-9);
    assert.strictEqual(lowColor.state, 'gradient');
    assert.ok(formatSignedDeviationPercent(lowCls.signedDeviationPct, 1).startsWith('−'));

    // Adverse upper-bound excess on range -> gradient adverse color + positive signed text
    const highEv = evaluateNutrientTarget('sodium', 2760, { min: 1500, max: 2300 });
    const highCls = classifyNutrientDeviationForColor(highEv);
    const highColor = getDeviationColor(highCls.adverseMagnitudePct, highCls.colorOptions);
    assert.strictEqual(highCls.classification, 'adverse_high');
    assert.ok(Math.abs(highCls.signedDeviationPct - 20) < 1e-9);
    assert.strictEqual(highColor.state, 'gradient');
    assert.ok(formatSignedDeviationPercent(highCls.signedDeviationPct, 1).startsWith('+'));

    // Favorable high potassium (min only, no upper bound) -> strictly neutral gray while signed diff/pct preserved!
    const favKEv = evaluateNutrientTarget('potassium', 4250, 3400, { mode: 'min' });
    const favKCls = classifyNutrientDeviationForColor(favKEv);
    const favKColor = getDeviationColor(favKCls.adverseMagnitudePct, favKCls.colorOptions);
    assert.strictEqual(favKCls.classification, 'favorable');
    assert.strictEqual(favKCls.adverseMagnitudePct, 0);
    assert.strictEqual(favKColor.state, 'neutral');
    assert.strictEqual(favKColor.C, 0);
    assert.ok(Math.abs(favKCls.signedDeviationPct - 25) < 1e-9, 'Signed deviation % must be preserved (+25%)');
    assert.strictEqual(favKCls.signedDifference, 850);
    assert.strictEqual(formatSignedDeviationPercent(favKCls.signedDeviationPct, 1), '+25.0%');

    // Favorable low sodium (max only, no lower bound) -> strictly neutral gray while signed diff/pct preserved!
    const favNaEv = evaluateNutrientTarget('sodium', 1725, 2300, { mode: 'max' });
    const favNaCls = classifyNutrientDeviationForColor(favNaEv);
    const favNaColor = getDeviationColor(favNaCls.adverseMagnitudePct, favNaCls.colorOptions);
    assert.strictEqual(favNaCls.classification, 'favorable');
    assert.strictEqual(favNaCls.adverseMagnitudePct, 0);
    assert.strictEqual(favNaColor.state, 'neutral');
    assert.ok(Math.abs(favNaCls.signedDeviationPct - (-25)) < 1e-9);

    // Unavailable state preserved
    const unavailEv = evaluateNutrientTarget('potassium', null, { min: 3000, max: 4200 });
    const unavailCls = classifyNutrientDeviationForColor(unavailEv);
    const unavailColor = getDeviationColor(unavailCls.adverseMagnitudePct, unavailCls.colorOptions);
    assert.strictEqual(unavailCls.classification, 'unavailable');
    assert.strictEqual(unavailColor.state, 'unavailable');

    // In-progress reversible lower-bound shortfall vs irreversible upper-bound excess
    const inProgLow = classifyNutrientDeviationForColor(lowEv, { isInProgress: true });
    assert.strictEqual(inProgLow.classification, 'in_progress');
    assert.strictEqual(getDeviationColor(inProgLow.adverseMagnitudePct, inProgLow.colorOptions).state, 'in_progress');

    const inProgHigh = classifyNutrientDeviationForColor(highEv, { isInProgress: true });
    assert.strictEqual(inProgHigh.classification, 'adverse_high');
    assert.strictEqual(getDeviationColor(inProgHigh.adverseMagnitudePct, inProgHigh.colorOptions).state, 'gradient');

    // formatNutrientEvaluation exposes upstream color metadata cleanly
    const fmt = formatNutrientEvaluation(favKEv);
    assert.strictEqual(fmt.deviationClassification, 'favorable');
    assert.strictEqual(fmt.adverseMagnitudePct, 0);
    assert.deepStrictEqual(fmt.colorOptions, { unavailable: false, inProgress: false });
  });

  // 12. Real 81-ingredient dataset LP relaxation with two-stage nutrient bands
  test('NB-12: Real 81-ingredient dataset solves optimally in two-stage LP relaxation without worsening Stage 1', () => {
    const data = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../ingredients.json'), 'utf8'));
    const realState = {
      targets: { calories: 1750, protein: 150, carbs: 170, fat: 50 },
      targetModes: { ...DEFAULT_TARGET_MODES },
      ingredients: JSON.parse(JSON.stringify(data.ingredients)),
      mealConstraints: JSON.parse(JSON.stringify(data.mealConstraints)),
      weights: JSON.parse(JSON.stringify(data.weights)),
      penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002, availabilityLow: 0.0005, availabilityLimited: 0.002 },
      maxTotalError: data.maxTotalError,
      customFoods: [],
      actuals: {},
      eatenItems: {}
    };
    const testBands = {
      rho: 0.25,
      k: 3.0,
      sodium: { enabled: true, lower: 1500, upper: 2300, dL: 200, dU: 200, wL: 0.25, wU: 0.25 },
      potassium: { enabled: true, lower: 3400, upper: 4700, dL: 340, dU: 470, wL: 0.25, wU: 0.25 },
      fiber: { enabled: true, lower: 25, upper: null, dL: 2.5, wL: 0.25 }
    };
    const out = solveModel(realState, { relaxIntegrality: true, nutrientBands: testBands, twoStage: true });
    assert.ok(out.feasible);
    assert.strictEqual(out.isOptimal, true);
    assert.strictEqual(out.twoStage.stage2.fellBackToStage1, false);
    assert.ok(out.twoStage.stage2.stage1Drift <= out.twoStage.stage1Tolerance + 1e-6);
    assert.ok(out.result.totals.sodium >= 1500 - 1e-3 && out.result.totals.sodium <= 2300 + 1e-3, `Expected sodium in [1500, 2300], got ${out.result.totals.sodium}`);
    assert.ok(out.result.totals.potassium >= 3000 && out.result.totals.potassium <= 4700 + 1e-3, `Expected potassium within soft band neighborhood, got ${out.result.totals.potassium}`);
    assert.ok(out.result.totals.fiber >= 20, `Expected fiber within soft band neighborhood, got ${out.result.totals.fiber}`);
  });

  console.log(`\nNutrient-Band Tests Completed: ${passed} PASSED, ${failed} FAILED\n`);
  if (failed > 0) {
    throw new Error(`${failed} nutrient-band test(s) failed`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runNutrientBandsTestSuite();
}
