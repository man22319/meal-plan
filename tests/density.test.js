// ══════════════════════════════════════════════════════════════════
// INGREDIENT DENSITY CONVERSION & NORMALIZATION TEST SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  convertQuantityToGrams,
  convertQuantityToMilliliters,
  convertQuantity,
  normalizeNutritionPerBasis,
  getNormalizedNutrition
} from '../src/core/units.js';
import { appraiseIngredient } from '../src/core/appraiser.js';
import { validateMeasuredQuantityInput } from '../src/core/customFoods.js';
import { computeScaledAdditionalNutrient } from '../src/core/history.js';
import { validateMaxConsumptionInputs } from '../src/core/maxConsumption.js';
import { state } from '../src/core/state.js';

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

export function runDensityTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING INGREDIENT DENSITY INTEGRATION TEST SUITE                 ');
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

  // ── 1. Mass <-> Volume Conversions ──
  test('mL/L convert to g/kg using ingredient-specific density', () => {
    const mlToG = convertQuantity(240, 'mL', 'g', { density: 1.03 });
    assert.strictEqual(mlToG.ok, true);
    assert.strictEqual(mlToG.usedDensity, true);
    assert.strictEqual(mlToG.density, 1.03);
    assert.ok(Math.abs(mlToG.value - 247.2) < 1e-9);

    const lToKg = convertQuantity(0.24, 'L', 'kg', { density: 1.03 });
    assert.strictEqual(lToKg.ok, true);
    assert.ok(Math.abs(lToKg.value - 0.2472) < 1e-9);

    const helperG = convertQuantityToGrams(240, 'mL', { density: 1.03 });
    assert.ok(Math.abs(helperG.grams - 247.2) < 1e-9);
  });

  test('g/kg convert to mL/L using ingredient-specific density', () => {
    const gToMl = convertQuantity(247.2, 'g', 'mL', { density: 1.03 });
    assert.strictEqual(gToMl.ok, true);
    assert.strictEqual(gToMl.usedDensity, true);
    assert.strictEqual(gToMl.density, 1.03);
    assert.ok(Math.abs(gToMl.value - 240) < 1e-9);

    const kgToL = convertQuantity(0.92, 'kg', 'L', { density: 0.92 });
    assert.strictEqual(kgToL.ok, true);
    assert.ok(Math.abs(kgToL.value - 1) < 1e-9);

    const helperMl = convertQuantityToMilliliters(92, 'g', { density: 0.92 });
    assert.strictEqual(helperMl.ok, true);
    assert.strictEqual(helperMl.usedDensity, true);
    assert.ok(Math.abs(helperMl.milliliters - 100) < 1e-9);

    const directMl = convertQuantityToMilliliters(0.5, 'L');
    assert.strictEqual(directMl.ok, true);
    assert.strictEqual(directMl.usedDensity, false);
    assert.strictEqual(directMl.milliliters, 500);
  });

  test('Same-dimension conversions work without density and cross-dimension never assumes 1 mL = 1 g', () => {
    assert.strictEqual(convertQuantity(1.5, 'kg', 'g').value, 1500);
    assert.strictEqual(convertQuantity(1.5, 'kg', 'g').usedDensity, false);
    assert.strictEqual(convertQuantity(0.5, 'L', 'mL').value, 500);
    assert.strictEqual(convertQuantity(0.5, 'L', 'mL').usedDensity, false);

    assert.deepStrictEqual(
      convertQuantity(240, 'mL', 'g').reason,
      'missing_density'
    );
    assert.deepStrictEqual(
      convertQuantity(100, 'g', 'mL').reason,
      'missing_density'
    );
    assert.strictEqual(convertQuantityToMilliliters(100, 'g').ok, false);
    assert.strictEqual(convertQuantityToMilliliters(100, 'g').reason, 'missing_density');
    assert.strictEqual(convertQuantity(100, 'g', 'mL', { density: 0 }).reason, 'invalid_density');
    assert.strictEqual(convertQuantity(100, 'mL', 'g', { density: -1.03 }).reason, 'invalid_density');
    assert.strictEqual(convertQuantity(100, 'cup', 'g', { density: 1 }).reason, 'unsupported_unit');
    assert.strictEqual(convertQuantity(100, '', 'g', { density: 1 }).reason, 'missing_unit');
    assert.strictEqual(convertQuantity(-5, 'g', 'mL', { density: 1 }).reason, 'invalid_value');
  });

  test('Round-trip conversions preserve precision without double-conversion drift', () => {
    const start = 240;
    const toG = convertQuantity(start, 'mL', 'g', { density: 1.0325 });
    const backToMl = convertQuantity(toG.value, 'g', 'mL', { density: 1.0325 });
    assert.ok(Math.abs(backToMl.value - start) < 1e-12);
  });

  // ── 2. Nutritional Normalization ──
  test('1% Milk normalizes cleanly to both per 100 mL and per 100 g without mutating source', () => {
    const milk = {
      name: '1% Milk',
      servingSize: 240,
      unit: 'mL',
      density: 1.03,
      calories: 110,
      protein: 8,
      carbs: 13,
      fat: 2.5,
      fiber: 0,
      sodium: 125,
      potassium: 390
    };
    const snapshot = JSON.stringify(milk);

    const norm = getNormalizedNutrition(milk);
    assert.strictEqual(norm.per100mL.ok, true);
    assert.strictEqual(norm.per100mL.usedDensity, false);
    assert.ok(Math.abs(norm.per100mL.nutrients.calories - (110 * 100) / 240) < 1e-9);
    assert.ok(Math.abs(norm.per100mL.nutrients.protein - (8 * 100) / 240) < 1e-9);
    assert.strictEqual(norm.per100mL.nutrients.fiber, 0);

    assert.strictEqual(norm.per100g.ok, true);
    assert.strictEqual(norm.per100g.usedDensity, true);
    assert.strictEqual(norm.per100g.density, 1.03);
    const milkGrams = 240 * 1.03;
    assert.ok(Math.abs(norm.per100g.nutrients.calories - (110 * 100) / milkGrams) < 1e-9);
    assert.ok(Math.abs(norm.per100g.nutrients.potassium - (390 * 100) / milkGrams) < 1e-9);
    assert.ok(Math.abs(norm.per100g.nutrients.calories - norm.per100mL.nutrients.calories) > 0.5);

    // Original record untouched
    assert.strictEqual(JSON.stringify(milk), snapshot);
  });

  test('Mass-based ingredient with density normalizes to both per 100 g and per 100 mL', () => {
    const oil = {
      name: 'Olive Oil',
      servingSize: 100,
      unit: 'g',
      density: 0.92,
      calories: 884,
      protein: 0,
      carbs: 0,
      fat: 100
      // fiber, sodium, potassium omitted intentionally
    };

    const norm = getNormalizedNutrition(oil);
    assert.strictEqual(norm.per100g.ok, true);
    assert.strictEqual(norm.per100g.usedDensity, false);
    assert.strictEqual(norm.per100g.nutrients.calories, 884);
    assert.strictEqual(norm.per100g.nutrients.fat, 100);
    assert.strictEqual(norm.per100g.nutrients.fiber, null, 'Missing fiber must remain null');
    assert.strictEqual(norm.per100g.nutrients.sodium, null, 'Missing sodium must remain null');

    assert.strictEqual(norm.per100mL.ok, true);
    assert.strictEqual(norm.per100mL.usedDensity, true);
    assert.ok(Math.abs(norm.per100mL.nutrients.calories - 884 * 0.92) < 1e-9);
    assert.ok(Math.abs(norm.per100mL.nutrients.fat - 92) < 1e-9);
    assert.strictEqual(norm.per100mL.nutrients.potassium, null);
  });

  test('Normalization without density succeeds in native dimension and returns explicit unavailable in other', () => {
    const milkNoDens = { name: 'Milk', servingSize: 240, unit: 'mL', calories: 110, protein: 8, carbs: 13, fat: 2.5 };
    const normMilk = getNormalizedNutrition(milkNoDens);
    assert.strictEqual(normMilk.per100mL.ok, true);
    assert.strictEqual(normMilk.per100g.ok, false);
    assert.strictEqual(normMilk.per100g.reason, 'missing_density');

    const oatsNoDens = { name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fat: 3 };
    const normOats = getNormalizedNutrition(oatsNoDens);
    assert.strictEqual(normOats.per100g.ok, true);
    assert.strictEqual(normOats.per100mL.ok, false);
    assert.strictEqual(normOats.per100mL.reason, 'missing_density');

    assert.strictEqual(normalizeNutritionPerBasis({ unit: 'mL', servingSize: 0 }, 'mL').reason, 'missing_serving_size');
    assert.strictEqual(normalizeNutritionPerBasis(oatsNoDens, 'cup').reason, 'unsupported_unit');
    assert.strictEqual(normalizeNutritionPerBasis(oatsNoDens, 'g', { basisAmount: -1 }).reason, 'invalid_basis');
  });

  // ── 3. Caloric Efficiency Integration ──
  test('1% Milk CE (240 mL, 1.03 g/mL, 110 kcal) computes accurately while g-based remains unchanged', () => {
    const milkMlWithDens = { name: '1% Milk', servingSize: 240, unit: 'mL', density: 1.03, calories: 110, protein: 8, carbs: 13, fat: 2.5 };
    const milkMlNoDens = { name: '1% Milk', servingSize: 240, unit: 'mL', calories: 110, protein: 8, carbs: 13, fat: 2.5 };
    const milkG = { name: '1% Milk', servingSize: 240, unit: 'g', calories: 110, protein: 8, carbs: 13, fat: 2.5 };

    const ceMlDens = appraiseIngredient(milkMlWithDens).intrinsic.find(m => m.abbr === 'CE');
    const ceMlNoDens = appraiseIngredient(milkMlNoDens).intrinsic.find(m => m.abbr === 'CE');
    const ceG = appraiseIngredient(milkG).intrinsic.find(m => m.abbr === 'CE');

    assert.ok(Math.abs(ceMlDens.rawValue - ((240 * 1.03) / 110) * 100) < 1e-9);
    assert.strictEqual(ceMlDens.displayScore, '1.00');
    assert.strictEqual(ceMlNoDens.displayScore, 'N/A');
    assert.strictEqual(ceMlNoDens.naStatus, 'inapplicable');
    assert.ok(Math.abs(ceG.rawValue - (240 / 110) * 100) < 1e-9);
    assert.strictEqual(ceG.displayScore, '1.00');
  });

  // ── 4. Application Module Integration ──
  test('validateMeasuredQuantityInput supports density-backed g <-> mL conversion and rejects missing/invalid density', () => {
    const milk = { id: 'MLK1', name: '1% Milk', servingSize: 240, unit: 'mL', density: 1.03, calories: 110, protein: 8, carbs: 13, fat: 2.5, quantityMode: 'continuous' };
    const milkNoDens = { id: 'MLK0', name: 'Milk (no density)', servingSize: 240, unit: 'mL', calories: 110, protein: 8, carbs: 13, fat: 2.5, quantityMode: 'continuous' };
    const oil = { id: 'OIL1', name: 'Olive Oil', servingSize: 100, unit: 'g', density: 0.92, calories: 884, protein: 0, carbs: 0, fat: 100, quantityMode: 'continuous' };
    const badDensIng = { id: 'BAD1', name: 'Bad Density', servingSize: 100, unit: 'mL', density: 0, calories: 50, protein: 0, carbs: 10, fat: 0, quantityMode: 'continuous' };

    // Log 247.2 g of mL-based milk -> 240 mL -> 1 serving
    const gForMilk = validateMeasuredQuantityInput(milk, 247.2, 'g');
    assert.strictEqual(gForMilk.valid, true);
    assert.strictEqual(gForMilk.usedDensity, true);
    assert.strictEqual(gForMilk.physicalUnit, 'mL');
    assert.strictEqual(gForMilk.inputUnit, 'g');
    assert.ok(Math.abs(gForMilk.physicalAmount - 240) < 1e-9);
    assert.ok(Math.abs(gForMilk.servings - 1) < 1e-9);

    // Log 100 mL of g-based olive oil -> 92 g -> 0.92 servings
    const mlForOil = validateMeasuredQuantityInput(oil, 100, 'mL');
    assert.strictEqual(mlForOil.valid, true);
    assert.strictEqual(mlForOil.usedDensity, true);
    assert.strictEqual(mlForOil.physicalUnit, 'g');
    assert.ok(Math.abs(mlForOil.physicalAmount - 92) < 1e-9);

    // Without density: rejected explicitly
    const noDens = validateMeasuredQuantityInput(milkNoDens, 100, 'g');
    assert.strictEqual(noDens.valid, false);

    // Invalid density: rejected explicitly
    const badDens = validateMeasuredQuantityInput(badDensIng, 100, 'g');
    assert.strictEqual(badDens.valid, false);
    assert.ok(badDens.error.includes('density'));
  });

  test('computeScaledAdditionalNutrient scales historical entries across g <-> mL using density', () => {
    const milk = { servingSize: 240, unit: 'mL', density: 1.03, potassium: 390 };
    const histItemG = { quantity: 247.2, unit: 'g' };
    const scaled = computeScaledAdditionalNutrient(histItemG, 'potassium', milk);
    assert.strictEqual(scaled, 390);

    // Without density and no servings fallback, returns null (never assumes 1 mL = 1 g)
    const milkNoDens = { servingSize: 240, unit: 'mL', potassium: 390 };
    const scaledNoDens = computeScaledAdditionalNutrient({ quantity: 240, unit: 'g' }, 'potassium', milkNoDens);
    assert.strictEqual(scaledNoDens, null);
  });

  test('validateMaxConsumptionInputs converts cross-unit checkQuantity/maxQuantity when density exists', () => {
    const prevIngs = state.ingredients;
    const prevTargets = state.targets;
    const prevMeals = state.meals;
    try {
      state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 65 };
      state.meals = [{ id: 'm1', name: 'Breakfast', pct: 100 }];
      state.ingredients = [
        { id: 'MLK1', name: '1% Milk', servingSize: 240, unit: 'mL', density: 1.03, calories: 110, protein: 8, carbs: 13, fat: 2.5, quantityMode: 'continuous' },
        { id: 'MLK0', name: 'Milk (no density)', servingSize: 240, unit: 'mL', calories: 110, protein: 8, carbs: 13, fat: 2.5, quantityMode: 'continuous' }
      ];

      const validCross = validateMaxConsumptionInputs('MLK1', { unit: 'g', checkQuantity: 247.2, maxQuantity: 494.4 }, state);
      assert.strictEqual(validCross.valid, true);
      assert.ok(Math.abs(validCross.requestedQuantity - 240) < 1e-9);
      assert.ok(Math.abs(validCross.maxQuantityConstraint - 480) < 1e-9);

      const invalidCross = validateMaxConsumptionInputs('MLK0', { unit: 'g', checkQuantity: 240 }, state);
      assert.strictEqual(invalidCross.valid, false);
    } finally {
      state.ingredients = prevIngs;
      state.targets = prevTargets;
      state.meals = prevMeals;
    }
  });

  console.log(`\nIngredient Density Tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
  return failed === 0;
}

if (process.argv[1] && process.argv[1].endsWith('density.test.js')) {
  const ok = runDensityTestSuite();
  if (!ok) process.exit(1);
}
