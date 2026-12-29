// ══════════════════════════════════════════
// INGREDIENT APPRAISER UNIT & INTEGRATION TESTS
// ══════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPRAISAL_CONFIG,
  APPRAISAL_METRICS,
  createAppraisalConfig,
  sigmoid,
  sigmoidHigher,
  sigmoidLower,
  referenceRangeScore,
  parseNutrientValue,
  resolveServingMultiplier,
  evaluateMetric,
  appraiseIngredient
} from '../src/core/appraiser.js';
import {
  normalizePhysicalUnit,
  parseDensityGPerMl,
  convertQuantityToGrams
} from '../src/core/units.js';
import { state } from '../src/core/state.js';
import { Validation } from '../src/core/validation.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { ImportExport } from '../src/io/importExport.js';
import { UI } from '../src/ui/render.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (typeof global.localStorage === 'undefined') {
  const store = new Map();
  global.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

export function runAppraiserTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING INGREDIENT APPRAISER TEST SUITE                           ');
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

  // ── 1. Core Mathematical Functions ──
  test('Sigmoid functions satisfy exact S(x0) === 0.5 and directional monotonicity', () => {
    assert.strictEqual(sigmoidHigher(8, 0.3, 8), 0.5);
    assert.strictEqual(sigmoidLower(115, 0.015, 115), 0.5);
    assert.strictEqual(sigmoid(8, 0.3, 8, 'higher'), 0.5);
    assert.strictEqual(sigmoid(115, 0.015, 115, 'lower'), 0.5);

    assert.ok(sigmoidHigher(15, 0.3, 8) > 0.5);
    assert.ok(sigmoidHigher(2, 0.3, 8) < 0.5);
    assert.ok(sigmoidLower(50, 0.015, 115) > 0.5);
    assert.ok(sigmoidLower(250, 0.015, 115) < 0.5);
  });

  test('Sigmoid handles extreme values and rejects invalid parameters safely', () => {
    assert.strictEqual(sigmoidHigher(1e6, 1, 0), 1);
    assert.strictEqual(sigmoidHigher(-1e6, 1, 0), 0);
    assert.strictEqual(sigmoidLower(1e6, 1, 0), 0);
    assert.strictEqual(sigmoidLower(-1e6, 1, 0), 1);
    assert.strictEqual(sigmoidHigher(NaN, 1, 0), null);
    assert.strictEqual(sigmoidHigher(5, 0, 0), null);
    assert.strictEqual(sigmoidLower(5, -1, 0), null);
    assert.strictEqual(sigmoidHigher(Infinity, 1, 0), null);
  });

  test('Reference-range function peaks at target midpoint and declines symmetrically', () => {
    const params = { rangeMin: 8, rangeMax: 17, k: 0.35 };
    const atTarget = referenceRangeScore(12.5, params);
    const leftEdge = referenceRangeScore(8, params);
    const rightEdge = referenceRangeScore(17, params);
    const below = referenceRangeScore(2, params);
    const above = referenceRangeScore(23, params);

    assert.ok(Math.abs(atTarget - 1.0) < 1e-12, `Expected peak 1.0 at target, got ${atTarget}`);
    assert.ok(Math.abs(leftEdge - rightEdge) < 1e-12, 'Expected symmetric edge scores');
    assert.ok(leftEdge < atTarget && rightEdge < atTarget);
    assert.ok(below < leftEdge && above < rightEdge);
    assert.ok(Math.abs(below - above) < 1e-12);
    assert.strictEqual(referenceRangeScore(10, { rangeMin: 20, rangeMax: 10, k: 0.5 }), null);
  });

  // ── 2. Missing Data vs Zero & Inapplicability ──
  test('parseNutrientValue distinguishes missing/invalid values from measured 0', () => {
    assert.strictEqual(parseNutrientValue(undefined), null);
    assert.strictEqual(parseNutrientValue(null), null);
    assert.strictEqual(parseNutrientValue(''), null);
    assert.strictEqual(parseNutrientValue(NaN), null);
    assert.strictEqual(parseNutrientValue(-0.1), null);
    assert.strictEqual(parseNutrientValue(false), null);
    assert.strictEqual(parseNutrientValue(0), 0);
    assert.strictEqual(parseNutrientValue('0'), 0);
    assert.strictEqual(parseNutrientValue(0, { requirePositive: true }), null);
  });

  test('Missing data displays N/A and never substitutes zero', () => {
    const blank = {
      name: 'Blank',
      servingSize: '',
      unit: 'g',
      calories: '',
      protein: '',
      carbs: '',
      fiber: '',
      fat: '',
      sodium: '',
      potassium: ''
    };
    const res = appraiseIngredient(blank);
    assert.strictEqual(res.all.length, 11);
    assert.ok(res.all.every(m => m.score === null && m.displayScore === 'N/A' && m.naStatus === 'missing'));
  });

  test('Zero-calorie ingredients do not divide by zero; per-100-kcal metrics are inapplicable N/A', () => {
    const zeroCal = {
      name: 'Sparkling Water',
      servingSize: 240,
      unit: 'g',
      calories: 0,
      protein: 0,
      carbs: 0,
      fiber: 0,
      fat: 0,
      sodium: 15,
      potassium: 0
    };
    const res = appraiseIngredient(zeroCal);
    for (const m of res.intrinsic) {
      assert.strictEqual(m.score, null, `${m.abbr} should be null for 0 kcal`);
      assert.strictEqual(m.displayScore, 'N/A');
      assert.strictEqual(m.naStatus, 'inapplicable', `${m.abbr} should be marked inapplicable`);
    }
    const scf = res.serving.find(m => m.abbr === 'SCF');
    const ps = res.serving.find(m => m.abbr === 'PS');
    assert.strictEqual(scf.rawValue, 0);
    assert.strictEqual(ps.rawValue, 0);
    assert.strictEqual(typeof scf.score, 'number');
    assert.strictEqual(typeof ps.score, 'number');
  });

  test('Distinguishes missing fiber from zero-carb inapplicable FD and measured zero fiber', () => {
    const zeroCarbFood = {
      name: 'Chicken Breast',
      servingSize: 100,
      unit: 'g',
      calories: 165,
      protein: 31,
      carbs: 0,
      fiber: 0,
      fat: 3.6
    };
    const fdZeroCarb = appraiseIngredient(zeroCarbFood).intrinsic.find(m => m.abbr === 'FD');
    assert.strictEqual(fdZeroCarb.displayScore, 'N/A');
    assert.strictEqual(fdZeroCarb.naStatus, 'inapplicable');

    const missingFiber = {
      name: 'Oats (incomplete)',
      servingSize: 40,
      unit: 'g',
      calories: 150,
      protein: 5,
      carbs: 27,
      fat: 3
    };
    const fdMissing = appraiseIngredient(missingFiber).intrinsic.find(m => m.abbr === 'FD');
    assert.strictEqual(fdMissing.displayScore, 'N/A');
    assert.strictEqual(fdMissing.naStatus, 'missing');

    const zeroFiberWithCarbs = {
      name: 'Refined Sugar',
      servingSize: 30,
      unit: 'g',
      calories: 120,
      protein: 0,
      carbs: 30,
      fiber: 0,
      fat: 0
    };
    const fdZero = appraiseIngredient(zeroFiberWithCarbs).intrinsic.find(m => m.abbr === 'FD');
    assert.strictEqual(fdZero.rawValue, 0);
    assert.strictEqual(typeof fdZero.score, 'number');
    assert.ok(fdZero.score < 0.25);
  });

  test('CE calculates g / 100 kcal for mass units and returns inapplicable N/A for volume units without density', () => {
    const solid = { name: 'Yuca', servingSize: 103, unit: 'g', calories: 180, protein: 3, carbs: 42, fat: 0 };
    const liquid = { name: 'Whole Milk', servingSize: 240, unit: 'mL', calories: 150, protein: 8, carbs: 12, fat: 8 };
    const ceSolid = appraiseIngredient(solid).intrinsic.find(m => m.abbr === 'CE');
    const ceLiquid = appraiseIngredient(liquid).intrinsic.find(m => m.abbr === 'CE');

    assert.ok(Math.abs(ceSolid.rawValue - (103 / 180) * 100) < 1e-9);
    assert.strictEqual(ceLiquid.displayScore, 'N/A');
    assert.strictEqual(ceLiquid.naStatus, 'inapplicable');
    assert.ok(ceLiquid.naReason.includes('density'));
  });

  test('Centralized unit conversion supports g, kg, mg, mL, L without assuming 1 mL = 1 g', () => {
    assert.strictEqual(normalizePhysicalUnit('g').canonical, 'g');
    assert.strictEqual(normalizePhysicalUnit('KG').canonical, 'kg');
    assert.strictEqual(normalizePhysicalUnit('mg').canonical, 'mg');
    assert.strictEqual(normalizePhysicalUnit('ml').canonical, 'mL');
    assert.strictEqual(normalizePhysicalUnit('mL').canonical, 'mL');
    assert.strictEqual(normalizePhysicalUnit('l').canonical, 'L');
    assert.strictEqual(normalizePhysicalUnit('L').canonical, 'L');
    assert.strictEqual(normalizePhysicalUnit('cup'), null);
    assert.strictEqual(normalizePhysicalUnit(''), null);

    assert.deepStrictEqual(parseDensityGPerMl(undefined), { status: 'missing', value: null });
    assert.deepStrictEqual(parseDensityGPerMl(''), { status: 'missing', value: null });
    assert.deepStrictEqual(parseDensityGPerMl(0), { status: 'invalid', value: null });
    assert.deepStrictEqual(parseDensityGPerMl(-1.02), { status: 'invalid', value: null });
    assert.deepStrictEqual(parseDensityGPerMl('abc'), { status: 'invalid', value: null });
    assert.deepStrictEqual(parseDensityGPerMl(1.03), { status: 'ok', value: 1.03 });

    assert.strictEqual(convertQuantityToGrams(0.5, 'kg').grams, 500);
    assert.strictEqual(convertQuantityToGrams(2500, 'mg').grams, 2.5);
    assert.strictEqual(convertQuantityToGrams(240, 'mL').ok, false);
    assert.strictEqual(convertQuantityToGrams(240, 'mL').reason, 'missing_density');
    assert.strictEqual(convertQuantityToGrams(1, 'L').reason, 'missing_density');
    assert.ok(Math.abs(convertQuantityToGrams(1, 'L', { density: 0.92 }).grams - 920) < 1e-9);
    assert.ok(Math.abs(convertQuantityToGrams(240, 'mL', { density: 1.03 }).grams - 247.2) < 1e-9);
    assert.strictEqual(convertQuantityToGrams(240, 'mL', { density: -1 }).reason, 'invalid_density');
    assert.strictEqual(convertQuantityToGrams(2, 'cup', { density: 1.0 }).reason, 'unsupported_unit');
  });

  test('CE handles mass units (g, kg, mg) and volume units (mL, L) with density, preserving original metadata', () => {
    const oatsG = { name: 'Oats (g)', servingSize: 100, unit: 'g', calories: 380, protein: 13, carbs: 67, fat: 6.5 };
    const oatsKg = { name: 'Oats (kg)', servingSize: 0.1, unit: 'kg', calories: 380, protein: 13, carbs: 67, fat: 6.5 };
    const oatsMg = { name: 'Oats (mg)', servingSize: 100000, unit: 'mg', calories: 380, protein: 13, carbs: 67, fat: 6.5 };
    const ceG = appraiseIngredient(oatsG).intrinsic.find(m => m.abbr === 'CE');
    const ceKg = appraiseIngredient(oatsKg).intrinsic.find(m => m.abbr === 'CE');
    const ceMg = appraiseIngredient(oatsMg).intrinsic.find(m => m.abbr === 'CE');

    assert.ok(Math.abs(ceG.rawValue - (100 / 380) * 100) < 1e-9);
    assert.ok(Math.abs(ceKg.rawValue - ceG.rawValue) < 1e-9);
    assert.ok(Math.abs(ceMg.rawValue - ceG.rawValue) < 1e-9);
    assert.strictEqual(ceKg.score, ceG.score);

    // Volume-based ingredients with distinct densities
    const milkMl = { name: 'Whole Milk', servingSize: 240, unit: 'mL', density: 1.03, calories: 150, protein: 8, carbs: 12, fat: 8 };
    const milkL = { name: 'Whole Milk (L)', servingSize: 0.24, unit: 'L', density: 1.03, calories: 150, protein: 8, carbs: 12, fat: 8 };
    const oliveOil = { name: 'Olive Oil', servingSize: 15, unit: 'mL', density: 0.92, calories: 120, protein: 0, carbs: 0, fat: 14 };
    const honey = { name: 'Honey', servingSize: 15, unit: 'mL', density: 1.42, calories: 64, protein: 0, carbs: 17, fat: 0 };

    const ceMilkMl = appraiseIngredient(milkMl).intrinsic.find(m => m.abbr === 'CE');
    const ceMilkL = appraiseIngredient(milkL).intrinsic.find(m => m.abbr === 'CE');
    const ceOil = appraiseIngredient(oliveOil).intrinsic.find(m => m.abbr === 'CE');
    const ceHoney = appraiseIngredient(honey).intrinsic.find(m => m.abbr === 'CE');

    assert.ok(Math.abs(ceMilkMl.rawValue - ((240 * 1.03) / 150) * 100) < 1e-9);
    assert.ok(Math.abs(ceMilkL.rawValue - ceMilkMl.rawValue) < 1e-9);
    assert.ok(Math.abs(ceOil.rawValue - ((15 * 0.92) / 120) * 100) < 1e-9);
    assert.ok(Math.abs(ceHoney.rawValue - ((15 * 1.42) / 64) * 100) < 1e-9);
    assert.ok(ceMilkMl.rawDisplay.includes('247.2 g from 240.0 mL × 1.03 g/mL ÷ 150 kcal'));
    assert.strictEqual(ceMilkMl.unit, 'g / 100 kcal');

    // Different densities with identical volume and calories yield distinct CE values
    const sameVolA = { name: 'Fluid A', servingSize: 100, unit: 'mL', density: 0.85, calories: 100 };
    const sameVolB = { name: 'Fluid B', servingSize: 100, unit: 'mL', density: 1.25, calories: 100 };
    const ceA = appraiseIngredient(sameVolA).intrinsic.find(m => m.abbr === 'CE');
    const ceB = appraiseIngredient(sameVolB).intrinsic.find(m => m.abbr === 'CE');
    assert.ok(Math.abs(ceA.rawValue - 85) < 1e-9);
    assert.ok(Math.abs(ceB.rawValue - 125) < 1e-9);
    assert.ok(ceB.score > ceA.score);

    // Original metadata is preserved unchanged
    assert.strictEqual(milkMl.unit, 'mL');
    assert.strictEqual(milkMl.servingSize, 240);
    assert.strictEqual(milkL.unit, 'L');
    assert.strictEqual(milkL.servingSize, 0.24);
  });

  test('Regression: 1% Milk Record A (mL) vs Record B (g) with and without explicit density', () => {
    const recordA = {
      name: '1% Milk',
      servingSize: 240,
      unit: 'mL',
      calories: 110,
      protein: 8,
      carbs: 13,
      fat: 2.5,
      fiber: 0,
      sodium: 125,
      potassium: 390
    };
    const recordB = { ...recordA, unit: 'g' };
    const recordAWithDensity = { ...recordA, density: 1.03 };
    const recordAInLitersWithDensity = { ...recordA, servingSize: 0.24, unit: 'L', density: 1.03 };
    const recordAWhitespaceDensity = { ...recordA, density: '   ' };

    const ceB = appraiseIngredient(recordB).intrinsic.find(m => m.abbr === 'CE');
    const ceANoDensity = appraiseIngredient(recordA).intrinsic.find(m => m.abbr === 'CE');
    const ceAWithDensity = appraiseIngredient(recordAWithDensity).intrinsic.find(m => m.abbr === 'CE');
    const ceALiters = appraiseIngredient(recordAInLitersWithDensity).intrinsic.find(m => m.abbr === 'CE');
    const ceAWhitespace = appraiseIngredient(recordAWhitespaceDensity).intrinsic.find(m => m.abbr === 'CE');

    // Record B (g): unchanged mass-based calculation
    assert.ok(Math.abs(ceB.rawValue - (240 / 110) * 100) < 1e-9);
    assert.strictEqual(ceB.displayScore, '1.00');

    // Record A (mL, no density): explicit unavailable state; never assumes 1 mL = 1 g
    assert.strictEqual(ceANoDensity.score, null);
    assert.strictEqual(ceANoDensity.displayScore, 'N/A');
    assert.strictEqual(ceANoDensity.naStatus, 'inapplicable');
    assert.ok(ceANoDensity.naReason.includes('density'));

    // Record A (mL, whitespace-only density): treated as missing, not invalid
    assert.strictEqual(ceAWhitespace.naStatus, 'inapplicable');
    assert.ok(ceAWhitespace.naReason.includes('requires ingredient density'));
    assert.deepStrictEqual(parseDensityGPerMl('   '), { status: 'missing', value: null });

    // Record A (mL, explicit density 1.03 g/mL): converts volume to grams accurately
    const expectedRawMl = ((240 * 1.03) / 110) * 100;
    assert.ok(Math.abs(ceAWithDensity.rawValue - expectedRawMl) < 1e-9);
    assert.ok(Math.abs(ceAWithDensity.rawValue - ceB.rawValue) > 1, 'Density conversion must not assume 1 mL = 1 g');
    assert.strictEqual(ceAWithDensity.displayScore, '1.00');
    assert.ok(ceAWithDensity.rawDisplay.includes('247.2 g from 240.0 mL × 1.03 g/mL ÷ 110 kcal'));

    // Equivalent L representation produces identical CE
    assert.ok(Math.abs(ceALiters.rawValue - ceAWithDensity.rawValue) < 1e-9);
    assert.strictEqual(ceALiters.score, ceAWithDensity.score);

    // Other intrinsic metrics are unaffected by unit when nutrition is identical
    const resA = appraiseIngredient(recordA);
    const resB = appraiseIngredient(recordB);
    for (const metric of resB.intrinsic) {
      if (metric.abbr === 'CE') continue;
      const counterpart = resA.intrinsic.find(m => m.abbr === metric.abbr);
      assert.strictEqual(counterpart.rawValue, metric.rawValue, `${metric.abbr} rawValue must match`);
      assert.strictEqual(counterpart.score, metric.score, `${metric.abbr} score must match`);
    }
  });

  test('CE handles custom food volume metadata and edge cases consistently', () => {
    const customWithDensity = { name: 'Smoothie', amount: 300, unit: 'mL', density: 1.05, calories: 210, protein: 12, carbs: 35, fat: 3 };
    const customBlankServing = { name: 'Smoothie (blank serv)', servingSize: '', amount: 300, unit: 'mL', density: 1.05, calories: 210, protein: 12, carbs: 35, fat: 3 };
    const customWithoutDensity = { name: 'Broth', amount: 240, unit: 'mL', calories: 15, protein: 1, carbs: 2, fat: 0 };
    const ceCustomOk = appraiseIngredient(customWithDensity).intrinsic.find(m => m.abbr === 'CE');
    const ceCustomBlankServ = appraiseIngredient(customBlankServing).intrinsic.find(m => m.abbr === 'CE');
    const ceCustomNoDens = appraiseIngredient(customWithoutDensity).intrinsic.find(m => m.abbr === 'CE');
    assert.ok(Math.abs(ceCustomOk.rawValue - ((300 * 1.05) / 210) * 100) < 1e-9);
    assert.ok(Math.abs(ceCustomBlankServ.rawValue - ceCustomOk.rawValue) < 1e-9);
    assert.strictEqual(ceCustomNoDens.displayScore, 'N/A');
    assert.strictEqual(ceCustomNoDens.naStatus, 'inapplicable');

    // Missing calories with valid volume + density
    const noCal = appraiseIngredient({ name: 'No Cal', servingSize: 240, unit: 'mL', density: 1.03 }).intrinsic.find(m => m.abbr === 'CE');
    assert.strictEqual(noCal.displayScore, 'N/A');
    assert.strictEqual(noCal.naStatus, 'missing');

    // Zero calories with valid volume + density
    const zeroCal = appraiseIngredient({ name: 'Water', servingSize: 240, unit: 'mL', density: 1.0, calories: 0 }).intrinsic.find(m => m.abbr === 'CE');
    assert.strictEqual(zeroCal.displayScore, 'N/A');
    assert.strictEqual(zeroCal.naStatus, 'inapplicable');

    // Zero quantity
    const zeroQty = appraiseIngredient({ name: 'Empty', servingSize: 0, unit: 'mL', density: 1.03, calories: 100 }).intrinsic.find(m => m.abbr === 'CE');
    assert.strictEqual(zeroQty.displayScore, 'N/A');
    assert.strictEqual(zeroQty.naStatus, 'missing');

    // Missing serving quantity
    const missingQty = appraiseIngredient({ name: 'Missing Qty', unit: 'mL', density: 1.03, calories: 100 }).intrinsic.find(m => m.abbr === 'CE');
    assert.strictEqual(missingQty.displayScore, 'N/A');
    assert.strictEqual(missingQty.naStatus, 'missing');

    // Missing / invalid unit metadata
    const missingUnit = appraiseIngredient({ name: 'No Unit', servingSize: 100, unit: '', calories: 100 }).intrinsic.find(m => m.abbr === 'CE');
    assert.strictEqual(missingUnit.displayScore, 'N/A');
    assert.strictEqual(missingUnit.naStatus, 'inapplicable');

    // Invalid density
    const badDensity = appraiseIngredient({ name: 'Bad Density', servingSize: 240, unit: 'mL', density: 0, calories: 150 }).intrinsic.find(m => m.abbr === 'CE');
    assert.strictEqual(badDensity.displayScore, 'N/A');
    assert.strictEqual(badDensity.naStatus, 'missing');

    // Unsupported unit
    const cupUnit = appraiseIngredient({ name: 'Cup Food', servingSize: 1, unit: 'cup', density: 1.0, calories: 150 }).intrinsic.find(m => m.abbr === 'CE');
    assert.strictEqual(cupUnit.displayScore, 'N/A');
    assert.strictEqual(cupUnit.naStatus, 'inapplicable');

    // Mixed mass-based and volume-based ingredients evaluated together
    const meal = [
      { name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fat: 3 },
      { name: 'Whole Milk', servingSize: 240, unit: 'mL', density: 1.03, calories: 150, protein: 8, carbs: 12, fat: 8 },
      { name: 'Vanilla Syrup', servingSize: 15, unit: 'mL', calories: 50, protein: 0, carbs: 13, fat: 0 }
    ];
    const ces = meal.map(item => appraiseIngredient(item).intrinsic.find(m => m.abbr === 'CE'));
    assert.ok(Math.abs(ces[0].rawValue - (40 / 150) * 100) < 1e-9);
    assert.ok(Math.abs(ces[1].rawValue - ((240 * 1.03) / 150) * 100) < 1e-9);
    assert.strictEqual(ces[2].displayScore, 'N/A');
    assert.strictEqual(ces[2].naStatus, 'inapplicable');
  });

  test('Persistence and validation handle optional ingredient density safely', () => {
    const valid = {
      ingredients: [
        { name: 'Milk', servingSize: 240, unit: 'mL', density: 1.03, calories: 150, protein: 8, carbs: 12, fat: 8 }
      ]
    };
    assert.strictEqual(ImportExport._validate(valid).length, 0);

    const invalid = {
      ingredients: [
        { name: 'Milk', servingSize: 240, unit: 'mL', density: -0.5, calories: 150, protein: 8, carbs: 12, fat: 8 }
      ]
    };
    assert.ok(ImportExport._validate(invalid).length > 0);

    state.ingredients = [
      { id: 'DENS1', name: 'Milk', servingSize: 240, unit: 'mL', density: 1.03, calories: 150, protein: 8, carbs: 12, fat: 8 },
      { id: 'DENS2', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fat: 3 }
    ];
    assert.strictEqual(Validation.validateIngredients().length, 0);
    StateStorage.save();
    state.ingredients = [];
    Persistence.load();
    assert.strictEqual(state.ingredients[0].density, 1.03);
    assert.strictEqual(state.ingredients[1].density, undefined);
  });

  // ── 3. Canonical Metrics, Directions & No Aggregate Score ──
  test('appraiseIngredient returns 7 intrinsic and 4 serving dimensions with no aggregate score', () => {
    const oats = {
      name: 'Oats',
      servingSize: 40,
      unit: 'g',
      calories: 150,
      protein: 5,
      carbs: 27,
      fiber: 4,
      fat: 3,
      sodium: 2,
      potassium: 164
    };
    const res = appraiseIngredient(oats);
    assert.deepStrictEqual(res.intrinsic.map(m => m.abbr), ['PD', 'CD', 'FD', 'FTD', 'CE', 'NaD', 'KD']);
    assert.deepStrictEqual(res.serving.map(m => m.abbr), ['PS', 'CS', 'FS', 'SCF']);
    assert.strictEqual(res.overallScore, undefined);
    assert.strictEqual(res.aggregateScore, undefined);
    assert.strictEqual(res.healthScore, undefined);
    assert.ok(res.all.every(m => m.score >= 0 && m.score <= 1));
  });

  test('Total carbohydrates never add fiber when calculating CD or CS', () => {
    const beans = {
      name: 'Black Beans',
      servingSize: 100,
      unit: 'g',
      calories: 132,
      protein: 8.9,
      carbs: 23.7,
      fiber: 8.7,
      fat: 0.5
    };
    const res = appraiseIngredient(beans);
    const cd = res.intrinsic.find(m => m.abbr === 'CD');
    const cs = res.serving.find(m => m.abbr === 'CS');

    assert.ok(Math.abs(cd.rawValue - (23.7 / 132) * 100) < 1e-9, 'CD must use total carbs without adding fiber');
    assert.strictEqual(cs.rawValue, 23.7, 'CS must use total carbs without adding fiber');
  });

  test('Directional monotonic behaviors: PD+, FD+, NaD-, KD+, CE+', () => {
    const base = { servingSize: 100, unit: 'g', calories: 200, protein: 10, carbs: 20, fiber: 2, fat: 4, sodium: 200, potassium: 200 };
    const higherPro = appraiseIngredient({ ...base, protein: 30 }).intrinsic.find(m => m.abbr === 'PD').score;
    const basePro = appraiseIngredient(base).intrinsic.find(m => m.abbr === 'PD').score;
    assert.ok(higherPro > basePro, 'Increasing protein density improves PD');

    const higherFib = appraiseIngredient({ ...base, fiber: 8 }).intrinsic.find(m => m.abbr === 'FD').score;
    const baseFib = appraiseIngredient(base).intrinsic.find(m => m.abbr === 'FD').score;
    assert.ok(higherFib > baseFib, 'Increasing fiber density improves FD');

    const higherNa = appraiseIngredient({ ...base, sodium: 600 }).intrinsic.find(m => m.abbr === 'NaD').score;
    const baseNa = appraiseIngredient(base).intrinsic.find(m => m.abbr === 'NaD').score;
    assert.ok(higherNa < baseNa, 'Increasing sodium density lowers NaD');

    const higherK = appraiseIngredient({ ...base, potassium: 600 }).intrinsic.find(m => m.abbr === 'KD').score;
    const baseK = appraiseIngredient(base).intrinsic.find(m => m.abbr === 'KD').score;
    assert.ok(higherK > baseK, 'Increasing potassium density improves KD');

    const higherMass = appraiseIngredient({ ...base, servingSize: 250 }).intrinsic.find(m => m.abbr === 'CE').score;
    const baseMass = appraiseIngredient(base).intrinsic.find(m => m.abbr === 'CE').score;
    assert.ok(higherMass > baseMass, 'Increasing g per 100 kcal improves CE');
  });

  test('CD and FTD respond accurately to default and overridden reference ranges', () => {
    const lowCarb = { servingSize: 100, unit: 'g', calories: 100, protein: 20, carbs: 1, fat: 2 };
    const targetCarb = { servingSize: 100, unit: 'g', calories: 100, protein: 8, carbs: 12.5, fat: 2 };
    const highCarb = { servingSize: 100, unit: 'g', calories: 100, protein: 0, carbs: 25, fat: 0 };

    const sLow = appraiseIngredient(lowCarb).intrinsic.find(m => m.abbr === 'CD').score;
    const sTarget = appraiseIngredient(targetCarb).intrinsic.find(m => m.abbr === 'CD').score;
    const sHigh = appraiseIngredient(highCarb).intrinsic.find(m => m.abbr === 'CD').score;

    assert.ok(sTarget > sLow && sTarget > sHigh, 'CD peaks near configured target');
    assert.ok(Math.abs(sTarget - 1.0) < 1e-12);

    // Custom configuration shifting CD target to 22 g/100 kcal and FTD target to 8 g/100 kcal
    const customConfig = createAppraisalConfig({
      carbohydrateDensity: { rangeMin: 19, rangeMax: 25, k: 0.4 },
      fatDensity: { target: 8, tolerance: 1.5, k: 0.8 }
    });
    const highCarbCustom = appraiseIngredient(highCarb, { config: customConfig }).intrinsic.find(m => m.abbr === 'CD').score;
    const targetCarbCustom = appraiseIngredient(targetCarb, { config: customConfig }).intrinsic.find(m => m.abbr === 'CD').score;
    assert.ok(highCarbCustom > targetCarbCustom, 'Overridden CD range scores 25 g/100kcal higher than 12.5 g/100kcal');

    const highFat = { servingSize: 100, unit: 'g', calories: 100, protein: 5, carbs: 2, fat: 8 };
    const modFat = { servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 8, fat: 3.75 };
    const highFatDefault = appraiseIngredient(highFat).intrinsic.find(m => m.abbr === 'FTD').score;
    const modFatDefault = appraiseIngredient(modFat).intrinsic.find(m => m.abbr === 'FTD').score;
    assert.ok(modFatDefault > highFatDefault, 'Default FTD scores 3.75 higher than 8');

    const highFatCustom = appraiseIngredient(highFat, { config: customConfig }).intrinsic.find(m => m.abbr === 'FTD').score;
    assert.ok(Math.abs(highFatCustom - 1.0) < 1e-12, 'Custom FTD target 8 scores 1.00 at 8 g/100kcal');
  });

  // ── 4. Serving Size Independence & Fractional Serving Calculations ──
  test('Intrinsic scores remain unchanged when serving size changes; serving scores update including fractions', () => {
    const chicken = {
      name: 'Chicken Breast',
      servingSize: 100,
      unit: 'g',
      calories: 165,
      protein: 31,
      carbs: 0,
      fiber: 0,
      fat: 3.6,
      sodium: 74,
      potassium: 256
    };

    const atOne = appraiseIngredient(chicken, { servings: 1 });
    const atHalf = appraiseIngredient(chicken, { servings: 0.5 });
    const atOnePointFive = appraiseIngredient(chicken, { servingQuantity: 150 });
    const atFraction = appraiseIngredient(chicken, { servings: 0.35 });

    // Intrinsic scores strictly invariant across all serving quantities
    for (let i = 0; i < atOne.intrinsic.length; i++) {
      assert.strictEqual(atHalf.intrinsic[i].score, atOne.intrinsic[i].score);
      assert.strictEqual(atOnePointFive.intrinsic[i].score, atOne.intrinsic[i].score);
      assert.strictEqual(atFraction.intrinsic[i].score, atOne.intrinsic[i].score);
      assert.strictEqual(atHalf.intrinsic[i].rawValue, atOne.intrinsic[i].rawValue);
    }

    // Serving metrics update accurately for fractional serving sizes
    const psHalf = atHalf.serving.find(m => m.abbr === 'PS');
    const scfHalf = atHalf.serving.find(m => m.abbr === 'SCF');
    const fsFrac = atFraction.serving.find(m => m.abbr === 'FS');
    const psOneHalf = atOnePointFive.serving.find(m => m.abbr === 'PS');
    const psOne = atOne.serving.find(m => m.abbr === 'PS');
    const scfOne = atOne.serving.find(m => m.abbr === 'SCF');

    assert.ok(Math.abs(psHalf.rawValue - 15.5) < 1e-9);
    assert.ok(Math.abs(scfHalf.rawValue - 82.5) < 1e-9);
    assert.ok(Math.abs(fsFrac.rawValue - (3.6 * 0.35)) < 1e-9);
    assert.ok(Math.abs(psOneHalf.rawValue - 46.5) < 1e-9);
    assert.ok(psHalf.score < psOne.score && psOneHalf.score > psOne.score);
    assert.ok(scfHalf.score < scfOne.score);

    // Verify displayed score matches underlying calculation to 2 decimal places
    assert.strictEqual(psHalf.displayScore, psHalf.score.toFixed(2));
    assert.strictEqual(resolveServingMultiplier(chicken, { servingQuantity: 75 }).multiplier, 0.75);
  });

  // ── 5. Old System Removal & Design Verification ──
  test('Old appraisal metrics (LR, SL) and green styling have been completely removed', () => {
    const abbrs = APPRAISAL_METRICS.map(m => m.abbr);
    const ids = APPRAISAL_METRICS.map(m => m.id);
    assert.ok(!abbrs.includes('LR'), 'Old LR abbreviation must be removed');
    assert.ok(!abbrs.includes('SL'), 'Old SL abbreviation must be removed');
    assert.ok(!ids.includes('lipidRestraint'), 'Old lipidRestraint id must be removed');
    assert.ok(!ids.includes('servingCalorieLoad'), 'Old servingCalorieLoad id must be removed');
    assert.strictEqual(APPRAISAL_CONFIG.lipidRestraint, undefined);
    assert.strictEqual(APPRAISAL_CONFIG.servingCalorieLoad, undefined);

    const css = fs.readFileSync(path.resolve(__dirname, '../styles/components/appraiser.css'), 'utf8');
    assert.ok(!css.includes('green-text'), 'Appraiser CSS must not use --green-text');
    assert.ok(!css.includes('180, 220, 180'), 'Appraiser CSS must not use green rgba color');
  });

  // ── 6. Persistence & Validation for Fiber, Sodium, Potassium ──
  test('Canonical model persists and validates fiber, sodium, and potassium without coercing missing to 0', () => {
    const validPayload = {
      ingredients: [
        { name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 0, potassium: 164 },
        { name: 'Rice', servingSize: 100, unit: 'g', calories: 130, protein: 2.7, carbs: 28, fat: 0.3 }
      ]
    };
    assert.strictEqual(ImportExport._validate(validPayload).length, 0);

    const badPayload = {
      ingredients: [
        { name: 'Bad', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, sodium: -5 }
      ]
    };
    assert.ok(ImportExport._validate(badPayload).length > 0);

    state.ingredients = [
      { id: 'ABCD', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 0, potassium: '' }
    ];
    assert.strictEqual(Validation.validateIngredients().length, 0);
    StateStorage.save();
    state.ingredients = [];
    Persistence.load();
    assert.strictEqual(state.ingredients[0].fiber, 4);
    assert.strictEqual(state.ingredients[0].sodium, 0, 'Measured zero sodium must be preserved as 0');
    assert.strictEqual(state.ingredients[0].potassium, '', 'Missing potassium must remain empty string, not 0');
  });

  // ── 7. UI Integration: Key, Pills, Serving Update, Detail Drawer, Live Inputs ──
  test('UI renders global key, all 11 metrics, 8-field score details, and live updates on serving/nutrient edits', () => {
    const prevDoc = global.document;
    const prevIngs = state.ingredients;

    const keyEl = { innerHTML: '' };
    const wrapMock = {
      dataset: { i: '0' },
      innerHTML: '',
      querySelectorAll: () => [],
      querySelector: () => null
    };
    const listEl = {
      innerHTML: '',
      querySelectorAll: () => [],
      querySelector: (sel) => {
        if (sel === '.ing-appraisal-wrap[data-i="0"]') return wrapMock;
        return null;
      }
    };

    global.document = {
      getElementById: (id) => {
        if (id === 'appraisal-key') return keyEl;
        if (id === 'ingredient-list') return listEl;
        return null;
      },
      createElement: () => ({
        _text: '',
        set textContent(v) { this._text = v; },
        get innerHTML() {
          return String(this._text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        }
      })
    };

    state.ingredients = [
      { id: 'TEST1', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 2, potassium: 164 }
    ];

    UI.renderIngredients();

    // Global key contains all 11 abbreviations, full names, and heuristic disclaimer
    for (const m of APPRAISAL_METRICS) {
      assert.ok(keyEl.innerHTML.includes(m.abbr), `Global key missing abbr ${m.abbr}`);
      assert.ok(keyEl.innerHTML.includes(m.name), `Global key missing name ${m.name}`);
    }
    assert.ok(keyEl.innerHTML.includes('0.00–1.00'));
    assert.ok(keyEl.innerHTML.includes('clinically validated'));

    // Card renders fiber, sodium, potassium inputs and all 11 metric pills
    assert.ok(listEl.innerHTML.includes('data-f="fiber"'));
    assert.ok(listEl.innerHTML.includes('data-f="sodium"'));
    assert.ok(listEl.innerHTML.includes('data-f="potassium"'));
    for (const m of APPRAISAL_METRICS) {
      assert.ok(listEl.innerHTML.includes(`data-metric="${m.id}"`), `Card missing metric ${m.abbr}`);
    }

    // Selecting CD reveals reference-range details (all 8 items)
    let cdClickHandler = null;
    wrapMock.querySelectorAll = (sel) => {
      if (sel === '.appraisal-pill') {
        return [{
          dataset: { i: '0', metric: 'carbohydrateDensity' },
          addEventListener: (_evt, fn) => { cdClickHandler = fn; }
        }];
      }
      return [];
    };
    UI.bindAppraisalCardEvents(wrapMock, 0);
    assert.ok(typeof cdClickHandler === 'function');
    cdClickHandler();

    assert.ok(wrapMock.innerHTML.includes('Carbohydrate Density'));
    assert.ok(wrapMock.innerHTML.includes('g / 100 kcal'));
    assert.ok(wrapMock.innerHTML.includes('<span class="math-frac">'));
    assert.ok(wrapMock.innerHTML.includes('carbs<sub>total</sub>'));
    assert.ok(!wrapMock.innerHTML.includes('total_carbs'));
    assert.ok(wrapMock.innerHTML.includes('<var>S</var><sub>higher</sub>'));
    assert.ok(wrapMock.innerHTML.includes('<var>P</var><sub>max</sub>'));
    assert.ok(wrapMock.innerHTML.includes('target = 12.5'));
    assert.ok(wrapMock.innerHTML.includes('Values near the configured target range receive higher scores'));

    // Editing protein updates appraisal in place
    state.ingredients[0].protein = 15;
    UI.updateIngredientAppraisal(0);
    const updatedPD = evaluateMetric(state.ingredients[0], APPRAISAL_METRICS[0]).displayScore;
    assert.ok(wrapMock.innerHTML.includes(updatedPD));

    // Changing appraisal serving multiplier updates serving pills without altering intrinsic pills
    let servingsInputHandler = null;
    const servingPillsMock = { innerHTML: '' };
    const qtyMock = { textContent: '' };
    const detailMock = { innerHTML: '', classList: { remove() {}, add() {} }, setAttribute() {} };
    wrapMock.querySelector = (sel) => {
      if (sel === '.appraisal-servings-input') {
        return {
          dataset: { i: '0' },
          value: '1.5',
          addEventListener: (_evt, fn) => { servingsInputHandler = fn; }
        };
      }
      if (sel === '.ing-appraisal-pills[data-group="serving"]') return servingPillsMock;
      if (sel === '.appraisal-servings-qty') return qtyMock;
      if (sel === '.appraisal-detail') return detailMock;
      return null;
    };
    wrapMock.querySelectorAll = () => [];
    UI.bindAppraisalCardEvents(wrapMock, 0);
    assert.ok(typeof servingsInputHandler === 'function');
    servingsInputHandler.call({ dataset: { i: '0' }, value: '1.5' });

    const expectedPS15 = appraiseIngredient(state.ingredients[0], { servings: 1.5 }).serving.find(m => m.abbr === 'PS').displayScore;
    assert.ok(servingPillsMock.innerHTML.includes(expectedPS15), 'Serving pills updated for 1.5x serving');
    assert.strictEqual(qtyMock.textContent, '60 g');

    // Restore globals
    global.document = prevDoc;
    state.ingredients = prevIngs;
  });

  test('UI renders density field for volume units and updates CE live on density/unit edits', () => {
    const prevDoc = global.document;
    const prevIngs = state.ingredients;

    const milkWrap = { dataset: { i: '0' }, innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
    const oatsWrap = { dataset: { i: '1' }, innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
    const densityHidden = { value: true };
    const milkDensityWrap = {
      classList: {
        toggle(cls, force) {
          if (cls === 'hidden') densityHidden.value = Boolean(force);
        }
      }
    };
    const cardMock = {
      querySelector(sel) {
        if (sel === '.ing-density-field') return milkDensityWrap;
        return null;
      }
    };
    const unitSelectMock = {
      tagName: 'SELECT',
      dataset: { i: '0', f: 'unit' },
      value: 'mL',
      handlers: {},
      addEventListener(evt, fn) { this.handlers[evt] = fn; },
      closest(sel) { return sel === '.ingredient-card' ? cardMock : null; }
    };
    const densityErrors = { invalid: false };
    const densityInputMock = {
      tagName: 'INPUT',
      dataset: { i: '0', f: 'density' },
      value: '',
      handlers: {},
      classList: {
        remove(cls) { if (cls === 'input-error') densityErrors.invalid = false; },
        toggle(cls, force) { if (cls === 'input-error') densityErrors.invalid = Boolean(force); }
      },
      addEventListener(evt, fn) { this.handlers[evt] = fn; }
    };

    const listEl = {
      innerHTML: '',
      querySelectorAll(sel) {
        if (sel === 'input, select') return [unitSelectMock, densityInputMock];
        return [];
      },
      querySelector(sel) {
        if (sel === '.ing-appraisal-wrap[data-i="0"]') return milkWrap;
        if (sel === '.ing-appraisal-wrap[data-i="1"]') return oatsWrap;
        return null;
      }
    };

    global.document = {
      getElementById(id) {
        if (id === 'ingredient-list') return listEl;
        return null;
      },
      createElement() {
        return {
          _text: '',
          set textContent(v) { this._text = v; },
          get innerHTML() {
            return String(this._text)
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
          }
        };
      }
    };

    state.ingredients = [
      { id: 'MILK1', name: '1% Milk', servingSize: 240, unit: 'mL', calories: 110, protein: 8, carbs: 13, fiber: 0, fat: 2.5, sodium: 125, potassium: 390 },
      { id: 'OATS1', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 2, potassium: 164 }
    ];

    UI.renderIngredients();

    // Volume ingredient renders visible density field; mass ingredient hides it
    assert.ok(listEl.innerHTML.includes('ing-density-field"'), 'mL ingredient density field must be visible');
    assert.ok(listEl.innerHTML.includes('ing-density-field hidden"'), 'g ingredient density field must be hidden');
    assert.ok(listEl.innerHTML.includes('data-f="density"'), 'density input must be rendered');

    // Entering valid density updates CE live from N/A to 1.00
    densityInputMock.value = '1.03';
    densityInputMock.handlers.input.call(densityInputMock);
    assert.strictEqual(state.ingredients[0].density, 1.03);
    assert.strictEqual(densityErrors.invalid, false);
    assert.ok(milkWrap.innerHTML.includes('data-metric="caloricEfficiency"') && milkWrap.innerHTML.includes('>1.00<'));

    // Entering non-positive density marks error and reverts CE to N/A
    densityInputMock.value = '0';
    densityInputMock.handlers.input.call(densityInputMock);
    assert.strictEqual(densityErrors.invalid, true);
    assert.ok(milkWrap.innerHTML.includes('aria-label="Caloric Efficiency: N/A"'));

    // Clearing density clears error and keeps CE at N/A
    densityInputMock.value = '';
    densityInputMock.handlers.input.call(densityInputMock);
    assert.strictEqual(densityErrors.invalid, false);
    assert.strictEqual(state.ingredients[0].density, '');
    assert.ok(milkWrap.innerHTML.includes('aria-label="Caloric Efficiency: N/A"'));

    // Switching unit to g hides density field and evaluates mass-based CE (1.00)
    unitSelectMock.value = 'g';
    unitSelectMock.handlers.change.call(unitSelectMock);
    assert.strictEqual(densityHidden.value, true);
    assert.ok(milkWrap.innerHTML.includes('aria-label="Caloric Efficiency: 1.00"'));

    // Switching unit back to mL shows density field again and returns N/A when density is blank
    unitSelectMock.value = 'mL';
    unitSelectMock.handlers.change.call(unitSelectMock);
    assert.strictEqual(densityHidden.value, false);
    assert.ok(milkWrap.innerHTML.includes('aria-label="Caloric Efficiency: N/A"'));

    global.document = prevDoc;
    state.ingredients = prevIngs;
  });

  console.log(`\nIngredient Appraiser Tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
  return failed === 0;
}

if (process.argv[1] && process.argv[1].endsWith('appraiser.test.js')) {
  const ok = runAppraiserTestSuite();
  if (!ok) process.exit(1);
}
