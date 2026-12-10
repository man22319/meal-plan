// ══════════════════════════════════════════════════════════════════
// SODIUM, DIETARY FIBER, AND POTASSIUM LOGGING TEST SUITE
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

import { state, DEFAULT_TARGETS, DEFAULT_MEALS, DEFAULT_INGREDIENTS } from '../src/core/state.js';
import {
  parseOptionalNutrient,
  scaleNutrientByServings,
  scaleNutrientByQuantity,
  aggregateNutrientFields
} from '../src/core/nutrients.js';
import { Validation } from '../src/core/validation.js';
import { Persistence, ImportExport } from '../src/io/persistence.js';
import {
  addCustomFood,
  updateCustomFood,
  createCustomFoodFromIngredient,
  aggregateCustomFoods
} from '../src/core/customFoods.js';
import { solveModel, extractResults, Optimization } from '../src/core/solver.js';
import { aggregateIngredients, calculateConsumption } from '../src/core/consumption.js';
import { createIntakeSnapshot, recordIntakeSnapshot } from '../src/core/history.js';
import {
  calculateIntakeStats,
  calculateAverageIntake,
  getCombinedHistoryRows,
  calculateNutritionalTrendComparison
} from '../src/core/stats.js';
import {
  formatDailySummary,
  formatWeightAndNutritionSummary,
  formatWeightTrendAndHistorySummary,
  formatNutritionalTrendSummary,
  formatNutritionalTrendComparison
} from '../src/core/formatters.js';
import { UI } from '../src/ui/render.js';

export function runSodiumFiberPotassiumTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING SODIUM, FIBER, AND POTASSIUM LOGGING TEST SUITE           ');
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

  function resetState() {
    global.localStorage.clear();
    Persistence.resetToDefaults();
    state.targets = JSON.parse(JSON.stringify(DEFAULT_TARGETS));
    state.meals = JSON.parse(JSON.stringify(DEFAULT_MEALS));
    state.ingredients = JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
    state.customFoods = [];
    state.actuals = {};
    state.eatenItems = {};
    state.ateSoFar = {};
    state.intakeHistory = {};
    state.weightHistory = {};
    state.result = null;
  }

  function approxEqual(a, b, eps = 1e-6) {
    return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= eps;
  }

  // ── 1. Creating an ingredient with all three nutrients ──
  test('1. Create ingredient with sodium, fiber, and potassium and persist roundtrip', () => {
    resetState();
    state.ingredients = [
      {
        id: 'OATS',
        name: 'Rolled Oats',
        servingSize: 40,
        unit: 'g',
        calories: 150,
        protein: 5,
        carbs: 27,
        fiber: 4.5,
        fat: 3,
        sodium: 2.5,
        potassium: 164.2,
        minServings: 0,
        maxServings: 4,
        quantityMode: 'continuous',
        availability: 'normal'
      }
    ];
    assert.strictEqual(Validation.validateIngredients().length, 0);
    Persistence.save();
    state.ingredients = [];
    Persistence.load();
    assert.strictEqual(state.ingredients.length, 1);
    assert.strictEqual(state.ingredients[0].fiber, 4.5);
    assert.strictEqual(state.ingredients[0].sodium, 2.5);
    assert.strictEqual(state.ingredients[0].potassium, 164.2);
  });

  // ── 2. Editing existing nutrient values (including UI input binding) ──
  test('2. Editing nutrient values via UI input handlers preserves decimal and zero edits', () => {
    resetState();
    const prevDoc = global.document;
    const inputListeners = {};
    const makeMockInput = (field, idx, value) => ({
      tagName: 'INPUT',
      dataset: { i: String(idx), f: field },
      value: String(value),
      classList: {
        classes: new Set(),
        toggle(c, force) { if (force) this.classes.add(c); else this.classes.delete(c); },
        remove(c) { this.classes.delete(c); },
        contains(c) { return this.classes.has(c); }
      },
      addEventListener(evt, fn) { inputListeners[`${field}_${evt}`] = { el: this, fn }; }
    });

    const listEl = {
      innerHTML: '',
      querySelectorAll(sel) {
        if (sel === 'input, select') {
          return [
            makeMockInput('fiber', 0, '4'),
            makeMockInput('sodium', 0, '74'),
            makeMockInput('potassium', 0, '256')
          ];
        }
        return [];
      },
      querySelector: () => null
    };
    const keyEl = { innerHTML: '' };
    global.document = {
      getElementById: (id) => (id === 'ingredient-list' ? listEl : (id === 'appraisal-key' ? keyEl : null)),
      createElement: () => ({
        _t: '',
        set textContent(v) { this._t = v; },
        get innerHTML() { return String(this._t); }
      })
    };

    try {
      state.ingredients = [
        { id: 'CHCK', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fiber: 0, fat: 3.6, sodium: 74, potassium: 256 }
      ];
      UI.renderIngredients();

      // Edit fiber to decimal 1.25, sodium to 0, potassium to '' (empty/missing)
      inputListeners.fiber_input.el.value = '1.25';
      inputListeners.fiber_input.fn.call(inputListeners.fiber_input.el);
      assert.strictEqual(state.ingredients[0].fiber, 1.25);

      inputListeners.sodium_input.el.value = '0';
      inputListeners.sodium_input.fn.call(inputListeners.sodium_input.el);
      assert.strictEqual(state.ingredients[0].sodium, 0);

      inputListeners.potassium_input.el.value = '';
      inputListeners.potassium_input.fn.call(inputListeners.potassium_input.el);
      assert.strictEqual(state.ingredients[0].potassium, '');

      // Negative value flags input-error and is stored for validation rejection
      inputListeners.sodium_input.el.value = '-12';
      inputListeners.sodium_input.fn.call(inputListeners.sodium_input.el);
      assert.strictEqual(state.ingredients[0].sodium, -12);
      assert.ok(inputListeners.sodium_input.el.classList.contains('input-error'));
      assert.ok(Validation.validateIngredients().some(e => e.includes('sodium cannot be negative')));
    } finally {
      global.document = prevDoc;
    }
  });

  // ── 3. Missing values versus explicit zero values ──
  test('3. Missing values remain distinct from explicit zero values across parsing and persistence', () => {
    assert.strictEqual(parseOptionalNutrient(0), 0);
    assert.strictEqual(parseOptionalNutrient('0'), 0);
    assert.strictEqual(parseOptionalNutrient(''), null);
    assert.strictEqual(parseOptionalNutrient(null), null);
    assert.strictEqual(parseOptionalNutrient(undefined), null);
    assert.strictEqual(parseOptionalNutrient(NaN), null);
    assert.strictEqual(parseOptionalNutrient(-1), null);

    resetState();
    state.ingredients = [
      { id: 'ZERO', name: 'Zero Na Food', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fiber: 0, fat: 2, sodium: 0, potassium: '' },
      { id: 'MISS', name: 'Missing All', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fiber: null, fat: 2, sodium: undefined }
    ];
    Persistence.save();
    state.ingredients = [];
    Persistence.load();

    assert.strictEqual(state.ingredients[0].fiber, 0);
    assert.strictEqual(state.ingredients[0].sodium, 0);
    assert.strictEqual(state.ingredients[0].potassium, '');
    assert.strictEqual(state.ingredients[1].fiber, '');
    assert.strictEqual(state.ingredients[1].sodium, '');
    assert.strictEqual(state.ingredients[1].potassium, '');

    // Verify existing DEFAULT_INGREDIENTS do not fabricate values
    assert.strictEqual(DEFAULT_INGREDIENTS[0].fiber, '');
    assert.strictEqual(DEFAULT_INGREDIENTS[0].sodium, '');
    assert.strictEqual(DEFAULT_INGREDIENTS[0].potassium, '');
  });

  // ── 4. Rejection of negative values ──
  test('4. Validation, import, and custom foods reject negative and non-numeric values', () => {
    resetState();
    state.ingredients = [
      { id: 'BAD1', name: 'Neg Fiber', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, fiber: -1, sodium: 10, potassium: 10 },
      { id: 'BAD2', name: 'Neg Sodium', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, fiber: 1, sodium: -0.5, potassium: 10 },
      { id: 'BAD3', name: 'Neg Potassium', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, fiber: 1, sodium: 10, potassium: -100 },
      { id: 'BAD4', name: 'Bad Type', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, fiber: 'abc' }
    ];
    const errs = Validation.validateIngredients();
    assert.ok(errs.some(e => e.includes('"Neg Fiber": fiber cannot be negative')));
    assert.ok(errs.some(e => e.includes('"Neg Sodium": sodium cannot be negative')));
    assert.ok(errs.some(e => e.includes('"Neg Potassium": potassium cannot be negative')));
    assert.ok(errs.some(e => e.includes('"Bad Type": fiber must be a number')));

    const importErrs = ImportExport._validate({
      ingredients: [
        { name: 'X', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, fiber: -2, sodium: -5, potassium: Infinity }
      ]
    });
    assert.strictEqual(importErrs.length, 3);

    const cfRes = addCustomFood({
      name: 'Bad CF',
      amount: 1,
      unit: 'serving',
      calories: 100,
      protein: 10,
      carbs: 10,
      fat: 2,
      sodium: -15,
      fiber: -1,
      potassium: -50
    });
    assert.ok(cfRes.errors && cfRes.errors.length === 3);
  });

  // ── 5. Fractional serving calculations ──
  test('5. Fractional serving calculations scale accurately and preserve missing null', () => {
    // Direct formula check: N_consumed = N_ingredient * (servingQty / refQty)
    assert.ok(approxEqual(scaleNutrientByQuantity(164, 60, 40), 246));
    assert.ok(approxEqual(scaleNutrientByQuantity(4.5, 34, 40), 4.5 * (34 / 40)));
    assert.strictEqual(scaleNutrientByQuantity(0, 34, 40), 0);
    assert.strictEqual(scaleNutrientByQuantity(null, 34, 40), null);
    assert.strictEqual(scaleNutrientByQuantity('', 34, 40), null);
    assert.strictEqual(scaleNutrientByServings(null, 1.5), null);
    assert.ok(approxEqual(scaleNutrientByServings(120, 0.35), 42));

    // Measured food logging via createCustomFoodFromIngredient
    resetState();
    state.ingredients = [
      {
        id: 'OATS',
        name: 'Oats',
        servingSize: 40,
        unit: 'g',
        calories: 150,
        protein: 5,
        carbs: 27,
        fiber: 4,
        fat: 3,
        sodium: 0,
        potassium: '' // missing!
      }
    ];
    const measured = createCustomFoodFromIngredient('OATS', 60, 'g');
    assert.ok(measured.entry);
    assert.ok(approxEqual(measured.entry.servings, 1.5));
    assert.ok(approxEqual(measured.entry.fiber, 6));
    assert.strictEqual(measured.entry.sodium, 0, 'Measured 0 sodium scales to 0');
    assert.strictEqual(measured.entry.potassium, null, 'Missing potassium stays null after scaling');
    assert.strictEqual(measured.entry.confidence.fiber, 'known');
    assert.strictEqual(measured.entry.confidence.sodium, 'known');
    assert.strictEqual(measured.entry.confidence.potassium, 'unknown');
  });

  // ── 6 & 7. Multi-ingredient aggregation, meal totals, and daily totals (no double-counting) ──
  test('6 & 7. Meal-level and daily totals aggregate accurately without double-counting', () => {
    resetState();
    state.targets = { calories: 600, protein: 40, carbs: 60, fat: 15 };
    state.meals = [
      { id: 'meal_1', name: 'Breakfast', pct: 50 },
      { id: 'meal_2', name: 'Dinner', pct: 50 }
    ];
    state.ingredients = [
      { id: 'INGA', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 2, potassium: 160, minServings: 0, maxServings: 4 },
      { id: 'INGB', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fiber: 0, fat: 3.6, sodium: 74, potassium: 256, minServings: 0, maxServings: 4 }
    ];
    // Lock exact portions via actuals:
    // Meal 1: 60g Oats (1.5 serv -> fib 6, na 3, k 240)
    // Meal 2: 120g Chicken (1.2 serv -> fib 0, na 88.8, k 307.2)
    state.actuals = {
      'meal_1_INGA': { actualQuantity: 60, plannedQuantityAtRecord: 60 },
      'meal_2_INGB': { actualQuantity: 120, plannedQuantityAtRecord: 120 }
    };
    // Also add 1 custom food (not duplicating solver items): fib 2.5, na 150, k 100
    addCustomFood({
      name: 'Sauce',
      amount: 1,
      unit: 'tbsp',
      calories: 50,
      protein: 0,
      carbs: 5,
      fiber: 2.5,
      fat: 3,
      sodium: 150,
      potassium: 100,
      meal: 'meal_2'
    });

    const outcome = solveModel(state, { validate: true });
    assert.ok(outcome.feasible);
    const res = outcome.result;

    // Meal 1 totals (only meal_1 items: 60g Oats)
    const m1 = res.mealResults[0];
    assert.ok(approxEqual(m1.fiber, 6));
    assert.ok(approxEqual(m1.sodium, 3));
    assert.ok(approxEqual(m1.potassium, 240));
    assert.strictEqual(m1.fiberUnknown, false);
    assert.strictEqual(m1.sodiumUnknown, false);
    assert.strictEqual(m1.potassiumUnknown, false);

    // Meal 2 totals (meal_2 items: 120g Chicken; custom food in customFoodTotals)
    const m2 = res.mealResults[1];
    assert.ok(approxEqual(m2.fiber, 0));
    assert.ok(approxEqual(m2.sodium, 88.8));
    assert.ok(approxEqual(m2.potassium, 307.2));
    assert.strictEqual(m2.fiberUnknown, false);

    // Optimized totals
    assert.ok(approxEqual(res.totals.fiber, 6));
    assert.ok(approxEqual(res.totals.sodium, 91.8));
    assert.ok(approxEqual(res.totals.potassium, 547.2));
    assert.strictEqual(res.totals.fiberUnknown, false);

    // Custom food totals
    assert.ok(approxEqual(res.customFoodTotals.fiber, 2.5));
    assert.ok(approxEqual(res.customFoodTotals.sodium, 150));
    assert.ok(approxEqual(res.customFoodTotals.potassium, 100));

    // Combined daily totals (no double-counting)
    assert.ok(approxEqual(res.combinedTotals.fiber, 8.5));
    assert.ok(approxEqual(res.combinedTotals.sodium, 241.8));
    assert.ok(approxEqual(res.combinedTotals.potassium, 647.2));
    assert.strictEqual(res.combinedTotals.fiberUnknown, false);
    assert.strictEqual(res.combinedTotals.sodiumUnknown, false);
    assert.strictEqual(res.combinedTotals.potassiumUnknown, false);

    // Consolidated consumption matches combined planned totals
    const agg = aggregateIngredients(res, state.customFoods, state.eatenItems, state.ingredients);
    const cons = calculateConsumption(agg, { INGA: 60 }); // 60g Oats eaten, Chicken & Sauce
    assert.ok(approxEqual(cons.plannedTotals.fiber, 8.5));
    assert.ok(approxEqual(cons.plannedTotals.sodium, 241.8));
    assert.ok(approxEqual(cons.plannedTotals.potassium, 647.2));
    assert.ok(approxEqual(cons.eatenTotals.fiber, 8.5)); // Oats 6 + Sauce 2.5
    assert.ok(approxEqual(cons.remainingTotals.sodium, 88.8)); // Chicken remaining
  });

  // ── 8. Missing data propagation through aggregate calculations ──
  test('8. Missing data propagates accurately without being masked as zero', () => {
    // Mixed known + unknown
    const mixed = aggregateNutrientFields([
      { fiber: 4, sodium: 0, potassium: null },
      { fiber: null, sodium: 0, potassium: null }
    ]);
    assert.strictEqual(mixed.fiber, 4);
    assert.strictEqual(mixed.fiberUnknown, true);
    assert.strictEqual(mixed.sodium, 0);
    assert.strictEqual(mixed.sodiumUnknown, false);
    assert.strictEqual(mixed.potassium, null);
    assert.strictEqual(mixed.potassiumUnknown, true);

    // Empty meal does NOT turn an all-missing meal into 0 in daily totals
    const mockRaw = { x_0_0: 1, z_0_0: 1, x_0_1: 0, z_0_1: 0 };
    const extracted = extractResults(mockRaw, {
      targets: { calories: 300, protein: 20, carbs: 30, fat: 5 },
      meals: [{ id: 'm1', name: 'M1', pct: 50 }, { id: 'm2', name: 'M2', pct: 50 }],
      ingredients: [
        { id: 'UNK1', name: 'Mystery', servingSize: 100, unit: 'g', calories: 150, protein: 10, carbs: 15, fat: 3, fiber: '', sodium: 0, potassium: null }
      ],
      actuals: {},
      eatenItems: {},
      customFoods: []
    });
    assert.strictEqual(extracted.mealResults[0].fiber, null);
    assert.strictEqual(extracted.mealResults[0].fiberUnknown, true);
    assert.strictEqual(extracted.mealResults[0].sodium, 0);
    assert.strictEqual(extracted.mealResults[0].sodiumUnknown, false);
    assert.strictEqual(extracted.mealResults[1].items.length, 0);
    assert.strictEqual(extracted.totals.fiber, null, 'Empty M2 must not convert missing M1 fiber to 0');
    assert.strictEqual(extracted.totals.fiberUnknown, true);
    assert.strictEqual(extracted.combinedTotals.fiber, null);
    assert.strictEqual(extracted.combinedTotals.fiberUnknown, true);
    assert.strictEqual(extracted.combinedTotals.sodium, 0);
    assert.strictEqual(extracted.combinedTotals.sodiumUnknown, false);
  });

  // ── 9. Snapshot creation, persistence, and historical immutability ──
  test('9. Snapshots preserve sodium, fiber, potassium and remain immutable across edits', () => {
    resetState();
    state.ingredients = [
      { id: 'OATS', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 0, potassium: 164 },
      { id: 'YUCA', name: 'Yuca', servingSize: 100, unit: 'g', calories: 160, protein: 2, carbs: 38, fiber: '', fat: 0, sodium: 14, potassium: '' }
    ];
    state.result = {
      mealResults: [
        {
          id: 'meal_breakfast',
          name: 'Breakfast',
          items: [
            { id: 'OATS', name: 'Oats', quantity: 60, unit: 'g', servings: 1.5, servingSize: 40, isEaten: true },
            { id: 'YUCA', name: 'Yuca', quantity: 100, unit: 'g', servings: 1.0, servingSize: 100, isEaten: true }
          ]
        }
      ]
    };
    addCustomFood({
      name: 'Electrolyte Mix',
      amount: 1,
      unit: 'packet',
      calories: 10,
      protein: 0,
      carbs: 2,
      fiber: 0,
      fat: 0,
      sodium: 500,
      potassium: 200
    });

    const snap = createIntakeSnapshot(state, '2026-12-06', '2026-12-06T12:00:00Z');
    assert.ok(snap);
    assert.strictEqual(snap.totals.fiber, 6, '1.5 * 4 + 0 = 6 (Yuca missing)');
    assert.strictEqual(snap.totals.fiberUnknown, true);
    assert.strictEqual(snap.totals.sodium, 514, '0 + 14 + 500 = 514');
    assert.strictEqual(snap.totals.sodiumUnknown, false);
    assert.strictEqual(snap.totals.potassium, 446, '1.5 * 164 + 200 = 446 (Yuca missing)');
    assert.strictEqual(snap.totals.potassiumUnknown, true);

    const recRes = recordIntakeSnapshot(state.intakeHistory, snap);
    state.intakeHistory = recRes.intakeHistory;
    Persistence.save();

    // Mutate ingredients & clear custom foods afterwards
    state.ingredients[0].fiber = 99;
    state.ingredients[0].sodium = 9999;
    state.ingredients[0].potassium = 9999;
    state.customFoods = [];
    Persistence.load();

    const persistedSnap = state.intakeHistory['2026-12-06'];
    assert.strictEqual(persistedSnap.totals.fiber, 6);
    assert.strictEqual(persistedSnap.totals.fiberUnknown, true);
    assert.strictEqual(persistedSnap.totals.sodium, 514);
    assert.strictEqual(persistedSnap.totals.sodiumUnknown, false);
    assert.strictEqual(persistedSnap.totals.potassium, 446);
    assert.strictEqual(persistedSnap.totals.potassiumUnknown, true);

    // ImportExport validation accepts extended snapshot
    const valErrors = ImportExport._validate({
      ingredients: state.ingredients,
      intakeHistory: state.intakeHistory
    });
    assert.strictEqual(valErrors.length, 0);
  });

  // ── 10. Nutritional summaries, stats, and UI display of units and values ──
  test('10. Summaries, stats, and UI display sodium (mg), fiber (g), potassium (mg) and partial flags', () => {
    // Plain-text Daily Summary
    const dailyText = formatDailySummary({
      totals: { calories: 500, protein: 30, carbs: 50, fat: 10, fiber: 6, sodium: 0, potassium: null, fiberUnknown: true, sodiumUnknown: false, potassiumUnknown: true },
      mealResults: [
        {
          name: 'Breakfast',
          items: [
            { name: 'Oats', servings: 1.5, quantity: 60, unit: 'g', calories: 225, protein: 7.5, carbs: 40.5, fat: 4.5, fiber: 6, sodium: 0, potassium: null }
          ]
        }
      ]
    }, { calories: 500, protein: 30, carbs: 50, fat: 10 });
    assert.ok(dailyText.includes('Dietary Fiber: ≥6 g (partial)'));
    assert.ok(dailyText.includes('Sodium: 0 mg'));
    assert.ok(dailyText.includes('Potassium: —'));
    assert.ok(dailyText.includes('6g Fib / 0mg Na'));

    // Longitudinal stats & trend summaries
    const intakeHistory = {
      '2026-12-04': {
        totals: { calories: 2000, protein: 150, carbs: 200, fat: 60, fiber: 28, sodium: 1800, potassium: 3200 }
      },
      '2026-12-05': {
        totals: { calories: 2100, protein: 155, carbs: 210, fat: 65, fiber: null, sodium: 2000, potassium: 0 }
      },
      '2026-11-28': {
        totals: { calories: 1900, protein: 140, carbs: 190, fat: 55, fiber: 20, sodium: 1600, potassium: 2800 }
      }
    };
    const stats7 = calculateIntakeStats(intakeHistory, 7, '2026-12-05');
    assert.strictEqual(stats7.fiber.n, 1, 'Null fiber day must not be counted as 0');
    assert.strictEqual(stats7.fiber.mean, 28);
    assert.strictEqual(stats7.sodium.n, 2);
    assert.strictEqual(stats7.sodium.mean, 1900);
    assert.strictEqual(stats7.potassium.n, 2, 'Measured 0 potassium day IS counted');
    assert.strictEqual(stats7.potassium.mean, 1600);

    const avg = calculateAverageIntake(intakeHistory, 7, '2026-12-05');
    assert.strictEqual(avg.fiber, 28);
    assert.strictEqual(avg.sodium, 1900);
    assert.strictEqual(avg.potassium, 1600);

    const rows = getCombinedHistoryRows({}, intakeHistory);
    assert.strictEqual(rows[0].sodium, 2000);
    assert.strictEqual(rows[0].fiber, null);
    assert.strictEqual(rows[0].potassium, 0);

    const trendSummary = formatNutritionalTrendSummary({ intakeHistory, windowDays: 7, referenceDate: '2026-12-05' });
    assert.ok(trendSummary.includes('── DIETARY FIBER ──'));
    assert.ok(trendSummary.includes('── SODIUM ──'));
    assert.ok(trendSummary.includes('── POTASSIUM ──'));
    assert.ok(trendSummary.includes('SODIUM\t1,900.0 mg') || trendSummary.includes('SODIUM\t1900.0 mg'));

    const weightAndNutr = formatWeightAndNutritionSummary({ intakeHistory, referenceDate: '2026-12-05' });
    assert.ok(weightAndNutr.includes('── DIETARY FIBER ──'));
    assert.ok(weightAndNutr.includes('── SODIUM ──'));
    assert.ok(weightAndNutr.includes('── POTASSIUM ──'));

    const tsvExport = formatWeightTrendAndHistorySummary({ intakeHistory, referenceDate: '2026-12-05' });
    assert.ok(tsvExport.includes('DATE\tWEIGHT (LB)\tKCAL\tPROTEIN\tCARBS\tFAT\tFIBER\tSODIUM\tPOTASSIUM'));
    assert.ok(tsvExport.includes('12/05/26\t—\t2100\t155.0g\t210.0g\t65.0g\t—\t2000mg\t0mg'));

    const comp = calculateNutritionalTrendComparison(intakeHistory, { windowDays: 7, referenceDate: '2026-12-05' });
    const compText = formatNutritionalTrendComparison(comp);
    assert.ok(compText.includes('Fiber'));
    assert.ok(compText.includes('Sodium'));
    assert.ok(compText.includes('Potassium'));

    // UI renderResults & renderWeightTab output
    const prevDoc = global.document;
    const domMap = new Map();
    const makeEl = (id) => {
      const el = {
        id,
        innerHTML: '',
        textContent: '',
        className: '',
        disabled: false,
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {} },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        setAttribute() {},
        removeAttribute() {},
        scrollIntoView() {}
      };
      domMap.set(id, el);
      return el;
    };
    ['results-section', 'meal-result-cards', 'unassigned-custom-cards', 'consumption-container', 'daily-summary', 'nutrition-hero-container', 'history-table-container', 'history-count-badge'].forEach(makeEl);

    global.document = {
      getElementById: (id) => domMap.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({
        _t: '',
        set textContent(v) { this._t = v; },
        get innerHTML() { return String(this._t); }
      })
    };

    try {
      resetState();
      state.intakeHistory = intakeHistory;
      state.result = {
        totals: { calories: 300, protein: 20, carbs: 30, fat: 5, fiber: 4, sodium: 100, potassium: null, fiberUnknown: false, sodiumUnknown: true, potassiumUnknown: true },
        combinedTotals: { calories: 300, protein: 20, carbs: 30, fat: 5, fiber: 4, sodium: 100, potassium: null, fiberUnknown: false, sodiumUnknown: true, potassiumUnknown: true },
        deviations: { calories: { absolute: 0, percentage: 0 }, protein: { absolute: 0, percentage: 0 }, carbs: { absolute: 0, percentage: 0 }, fat: { absolute: 0, percentage: 0 } },
        mealResults: [
          {
            id: 'm1',
            name: 'Breakfast',
            pct: 100,
            calories: 300,
            targetCalories: 300,
            protein: 20,
            carbs: 30,
            fat: 5,
            fiber: 4,
            sodium: 100,
            potassium: null,
            fiberUnknown: false,
            sodiumUnknown: true,
            potassiumUnknown: true,
            items: [{ id: 'X', name: 'Food', quantity: 100, plannedQuantity: 100, unit: 'g', servings: 1 }]
          }
        ]
      };

      UI.renderResults({ scroll: false });
      const mealHtml = domMap.get('meal-result-cards').innerHTML;
      const summaryHtml = domMap.get('daily-summary').innerHTML;
      assert.ok(mealHtml.includes('Fib') && mealHtml.includes('4<span class="unit">g</span>'));
      assert.ok(mealHtml.includes('Na') && mealHtml.includes('≥100<span class="unit">mg</span>'));
      assert.ok(summaryHtml.includes('Dietary Fiber') && summaryHtml.includes('4 g') && summaryHtml.includes('complete'));
      assert.ok(summaryHtml.includes('Sodium') && summaryHtml.includes('≥100 mg') && summaryHtml.includes('partial'));
      assert.ok(summaryHtml.includes('Potassium') && summaryHtml.includes('no data'));

      UI.renderWeightTab();
      const heroHtml = domMap.get('nutrition-hero-container').innerHTML;
      const histHtml = domMap.get('history-table-container').innerHTML;
      assert.ok(heroHtml.includes('DIETARY FIBER') && heroHtml.includes('SODIUM') && heroHtml.includes('POTASSIUM'));
      assert.ok(histHtml.includes('FIBER') && histHtml.includes('SODIUM') && histHtml.includes('POTASSIUM'));
    } finally {
      global.document = prevDoc;
    }
  });

  // ── 11. Boundary cases (zero quantities, empty inputs, optimizer invariance) ──
  test('11. Boundary cases and optimizer objective invariance', () => {
    // Zero serving quantity
    assert.strictEqual(scaleNutrientByQuantity(250, 0, 100), 0);
    assert.strictEqual(scaleNutrientByQuantity(null, 0, 100), null);
    assert.strictEqual(scaleNutrientByQuantity(100, 50, 0), null);
    assert.strictEqual(scaleNutrientByQuantity(100, -10, 100), null);

    // Empty snapshot (0 eaten items)
    resetState();
    state.result = { mealResults: [{ id: 'm1', name: 'Breakfast', items: [] }] };
    const emptySnap = createIntakeSnapshot(state, '2026-12-06');
    assert.strictEqual(emptySnap.totals.fiber, 0);
    assert.strictEqual(emptySnap.totals.sodium, 0);
    assert.strictEqual(emptySnap.totals.potassium, 0);
    assert.strictEqual(emptySnap.totals.fiberUnknown, false);
    assert.strictEqual(emptySnap.totals.sodiumUnknown, false);
    assert.strictEqual(emptySnap.totals.potassiumUnknown, false);

    // Optimizer objective invariance: adding high/low sodium/fiber/potassium does not alter LP objective or quantities
    resetState();
    const baseOut = solveModel(state, { validate: true });
    state.ingredients[0].sodium = 900;
    state.ingredients[0].fiber = 12;
    state.ingredients[0].potassium = 800;
    const microOut = solveModel(state, { validate: true });
    assert.strictEqual(baseOut.objective, microOut.objective, 'Optimizer objective must be invariant to sodium/fiber/potassium');
    assert.deepStrictEqual(
      baseOut.result.mealResults.map(m => m.items.map(i => ({ id: i.id, servings: i.servings }))),
      microOut.result.mealResults.map(m => m.items.map(i => ({ id: i.id, servings: i.servings })))
    );
  });

  console.log(`\nSodium, Fiber & Potassium Tests Completed: ${passed} PASSED, ${failed} FAILED\n`);
  if (failed > 0 && process.argv[1] && process.argv[1].endsWith('sodium_fiber_potassium.test.js')) {
    process.exit(1);
  }
  return failed === 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ok = runSodiumFiberPotassiumTestSuite();
  if (!ok) process.exit(1);
}
