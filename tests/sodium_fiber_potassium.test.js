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

import { state, DEFAULT_TARGETS, DEFAULT_MEALS, DEFAULT_INGREDIENTS, STORAGE_KEY, INTAKE_KEY, RESULT_KEY } from '../src/core/state.js';
import {
  parseOptionalNutrient,
  scaleNutrientByServings,
  scaleNutrientByQuantity,
  aggregateNutrientFields
} from '../src/core/nutrients.js';
import { Validation } from '../src/core/validation.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { ImportExport } from '../src/io/importExport.js';
import {
  addCustomFood,
  createCustomFoodFromIngredient
} from '../src/core/customFoods.js';
import { solveModel, Optimization } from '../src/solver/solver.js';
import { extractResults } from '../src/solver/solverResult.js';
import { aggregateIngredients, calculateConsumption } from '../src/core/consumption.js';
import {
  createIntakeSnapshot,
  recordIntakeSnapshot,
  recalculateSnapshotNutrients,
  recalculateIntakeHistory
} from '../src/core/history.js';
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
} from '../src/core/reportFormatters.js';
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
    StateStorage.save();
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
    StateStorage.save();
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
    // Exact macro sum of 60g Oats (225/7.5/40.5/4.5) + 120g Chicken (198/37.2/0/4.32) + Sauce (50/0/5/3)
    state.targets = { calories: 473, protein: 44.7, carbs: 45.5, fat: 11.82 };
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

    // Meal 2 totals (optimized: 120g Chicken; custom food: Sauce; combined: Chicken + Sauce)
    const m2 = res.mealResults[1];
    assert.ok(approxEqual(m2.optimizedTotals.fiber, 0));
    assert.ok(approxEqual(m2.optimizedTotals.sodium, 88.8));
    assert.ok(approxEqual(m2.optimizedTotals.potassium, 307.2));
    assert.ok(approxEqual(m2.fiber, 2.5));
    assert.ok(approxEqual(m2.sodium, 238.8));
    assert.ok(approxEqual(m2.potassium, 407.2));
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

    // Consolidated consumption matches combined planned totals (via canonical eatenItems)
    const testEaten = { [res.mealResults[0].id + '_INGA']: { plannedQuantity: 60, eatenQuantity: 60, lockQuantity: 60, isLocked: true, isCompleted: true } };
    const agg = aggregateIngredients(res, state.customFoods, testEaten, state.ingredients);
    const cons = calculateConsumption(agg); // 60g Oats eaten, Chicken & Sauce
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
    const mockRaw = { x_0: 1, z_0: 1, x_0_1: 0, z_0_1: 0 };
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
            { id: 'OATS', name: 'Oats', quantity: 60, unit: 'g', servings: 1.5, servingSize: 40, isCompleted: true },
            { id: 'YUCA', name: 'Yuca', quantity: 100, unit: 'g', servings: 1.0, servingSize: 100, isCompleted: true }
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
    StateStorage.save();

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

    // ImportExport validation accepts extended snapshot with canonical JSON ingredients
    const valErrors = ImportExport._validate({
      ingredients: state.ingredients.map(ing => ({
        ...ing,
        fiber: typeof ing.fiber === 'number' ? ing.fiber : null,
        sodium: typeof ing.sodium === 'number' ? ing.sodium : null,
        potassium: typeof ing.potassium === 'number' ? ing.potassium : null,
        minServings: typeof ing.minServings === 'number' ? ing.minServings : 0,
        maxServings: typeof ing.maxServings === 'number' ? ing.maxServings : 5
      })),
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
    assert.ok(tsvExport.includes('12/05/2026\t—\t2100\t155.0g\t210.0g\t65.0g\t—\t2000mg\t0mg'));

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
        classList: { add() { }, remove() { }, toggle() { } },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() { },
        setAttribute() { },
        removeAttribute() { },
        scrollIntoView() { }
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
      assert.ok(summaryHtml.includes('Dietary Fiber') && summaryHtml.includes('4 g') && !summaryHtml.includes('complete'));
      assert.ok(summaryHtml.includes('Sodium') && summaryHtml.includes('≥100 mg') && summaryHtml.includes('partial data'));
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

  // ── 12. Retroactive recalculation of pre-tracking historical food-log entries ──
  test('12. Retroactive calculation populates sodium, fiber, potassium across pre-tracking entries and meals', () => {
    const ingredients = [
      { id: 'OATS', legacyId: 'ing_0_legacy', name: 'Rolled Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 0, potassium: 164 },
      { id: 'CHCK', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fiber: 0, fat: 3.6, sodium: 74, potassium: 256 },
      { id: 'YUCA', name: 'Yuca', servingSize: 103, unit: 'g', calories: 180, protein: 3, carbs: 42, fiber: '', fat: 0, sodium: 14, potassium: '' }
    ];

    const historical = {
      '2026-11-10': {
        date: '2026-11-10',
        recordedAt: '2026-11-10T21:15:00.000Z',
        targets: { calories: 2335, protein: 151, carbs: 291, fat: 62 },
        eatenItemCount: 3,
        items: [
          {
            mealId: 'meal_breakfast',
            mealName: 'Breakfast',
            ingredientId: 'ing_0_legacy',
            ingredientName: 'Rolled Oats',
            quantity: 60,
            unit: 'g',
            servings: 1.5,
            isCompleted: true,
            isActual: false,
            isCustomFood: false,
            nutrients: { calories: 225, protein: 7.5, carbs: 40.5, fat: 4.5 }
          },
          {
            mealId: 'meal_lunch',
            mealName: 'Lunch',
            ingredientId: 'ing_Chicken', // fallback name-based legacy ID
            ingredientName: 'Chicken',
            quantity: 150,
            unit: 'g',
            servings: 1.5,
            isCompleted: true,
            isActual: true,
            isCustomFood: false,
            nutrients: { calories: 247.5, protein: 46.5, carbs: 0, fat: 5.4 }
          },
          {
            mealId: 'meal_lunch',
            mealName: 'Lunch',
            ingredientId: 'YUCA',
            ingredientName: 'Yuca',
            quantity: 103,
            unit: 'g',
            servings: 1.0,
            isCompleted: true,
            isActual: false,
            isCustomFood: false,
            nutrients: { calories: 180, protein: 3, carbs: 42, fat: 0 }
          }
        ],
        totals: { calories: 652.5, protein: 57, carbs: 82.5, fat: 9.9 }
      },
      '2026-11-11': {
        date: '2026-11-11',
        recordedAt: '2026-11-11T19:00:00.000Z',
        eatenItemCount: 1,
        items: [
          {
            mealId: null,
            mealName: 'Unassigned',
            ingredientId: 'cf_old_1',
            customFoodId: 'cf_old_1',
            ingredientName: 'Restaurant Meal',
            quantity: 1,
            unit: 'bowl',
            servings: 1,
            isCompleted: true,
            isActual: true,
            isCustomFood: true,
            nutrients: { calories: 700, protein: 40, carbs: 60, fat: 25 }
          }
        ],
        totals: { calories: 700, protein: 40, carbs: 60, fat: 25 }
      },
      '2026-11-12': {
        // Legacy totals-only snapshot (no items array)
        date: '2026-11-12',
        recordedAt: '2026-11-12T20:00:00.000Z',
        totals: { calories: 2100, protein: 150, carbs: 220, fat: 65 }
      },
      '2026-11-13': {
        // Empty snapshot (0 eaten items)
        date: '2026-11-13',
        recordedAt: '2026-11-13T18:00:00.000Z',
        eatenItemCount: 0,
        items: [],
        totals: { calories: 0, protein: 0, carbs: 0, fat: 0 }
      }
    };

    const res = recalculateIntakeHistory(historical, ingredients);
    assert.strictEqual(res.changed, true);
    assert.strictEqual(res.processedCount, 4);
    assert.strictEqual(res.updatedCount, 4);

    // Day 1: 2026-11-10
    const d1 = res.intakeHistory['2026-11-10'];
    assert.strictEqual(d1.recordedAt, '2026-11-10T21:15:00.000Z', 'Timestamp preserved');
    assert.strictEqual(d1.items[0].quantity, 60, 'Quantity preserved');
    assert.strictEqual(d1.items[0].servings, 1.5, 'Servings preserved');
    assert.strictEqual(d1.items[0].nutrients.calories, 225, 'Calories preserved');
    assert.strictEqual(d1.items[0].nutrients.protein, 7.5, 'Protein preserved');
    // Oats (1.5x): fiber 6, sodium 0 (measured zero), potassium 246
    assert.strictEqual(d1.items[0].nutrients.fiber, 6);
    assert.strictEqual(d1.items[0].nutrients.sodium, 0);
    assert.strictEqual(d1.items[0].nutrients.potassium, 246);
    // Chicken (1.5x): fiber 0, sodium 111, potassium 384
    assert.strictEqual(d1.items[1].nutrients.fiber, 0);
    assert.strictEqual(d1.items[1].nutrients.sodium, 111);
    assert.strictEqual(d1.items[1].nutrients.potassium, 384);
    // Yuca (1.0x): fiber null (missing), sodium 14, potassium null (missing)
    assert.strictEqual(d1.items[2].nutrients.fiber, null);
    assert.strictEqual(d1.items[2].nutrients.sodium, 14);
    assert.strictEqual(d1.items[2].nutrients.potassium, null);

    // Meal-level totals aggregated
    assert.strictEqual(d1.mealTotals.meal_breakfast.fiber, 6);
    assert.strictEqual(d1.mealTotals.meal_breakfast.fiberUnknown, false);
    assert.strictEqual(d1.mealTotals.meal_breakfast.sodium, 0);
    assert.strictEqual(d1.mealTotals.meal_breakfast.sodiumUnknown, false);
    assert.strictEqual(d1.mealTotals.meal_breakfast.potassium, 246);
    assert.strictEqual(d1.mealTotals.meal_breakfast.potassiumUnknown, false);

    assert.strictEqual(d1.mealTotals.meal_lunch.fiber, 0);
    assert.strictEqual(d1.mealTotals.meal_lunch.fiberUnknown, true, 'Yuca missing fiber flags partial');
    assert.strictEqual(d1.mealTotals.meal_lunch.sodium, 125);
    assert.strictEqual(d1.mealTotals.meal_lunch.sodiumUnknown, false);
    assert.strictEqual(d1.mealTotals.meal_lunch.potassium, 384);
    assert.strictEqual(d1.mealTotals.meal_lunch.potassiumUnknown, true, 'Yuca missing potassium flags partial');

    // Daily totals aggregated (existing macros preserved untouched)
    assert.strictEqual(d1.totals.calories, 652.5);
    assert.strictEqual(d1.totals.protein, 57);
    assert.strictEqual(d1.totals.carbs, 82.5);
    assert.strictEqual(d1.totals.fat, 9.9);
    assert.strictEqual(d1.totals.fiber, 6);
    assert.strictEqual(d1.totals.fiberUnknown, true);
    assert.strictEqual(d1.totals.sodium, 125);
    assert.strictEqual(d1.totals.sodiumUnknown, false);
    assert.strictEqual(d1.totals.potassium, 630);
    assert.strictEqual(d1.totals.potassiumUnknown, true);

    // Day 2: Standalone custom food without underlying ingredient data stays explicitly unknown (null, NOT 0)
    const d2 = res.intakeHistory['2026-11-11'];
    assert.strictEqual(d2.items[0].nutrients.fiber, null);
    assert.strictEqual(d2.items[0].nutrients.sodium, null);
    assert.strictEqual(d2.items[0].nutrients.potassium, null);
    assert.strictEqual(d2.totals.fiber, null);
    assert.strictEqual(d2.totals.fiberUnknown, true);
    assert.strictEqual(d2.totals.sodium, null);
    assert.strictEqual(d2.totals.sodiumUnknown, true);
    assert.strictEqual(d2.totals.potassium, null);
    assert.strictEqual(d2.totals.potassiumUnknown, true);

    // Day 3: Legacy totals-only snapshot stays explicitly unknown (never fabricated 0)
    const d3 = res.intakeHistory['2026-11-12'];
    assert.strictEqual(d3.totals.calories, 2100);
    assert.strictEqual(d3.totals.fiber, null);
    assert.strictEqual(d3.totals.fiberUnknown, true);
    assert.strictEqual(d3.totals.sodium, null);
    assert.strictEqual(d3.totals.sodiumUnknown, true);
    assert.strictEqual(d3.totals.potassium, null);
    assert.strictEqual(d3.totals.potassiumUnknown, true);

    // Day 4: Empty snapshot keeps 0 with unknown=false
    const d4 = res.intakeHistory['2026-11-13'];
    assert.strictEqual(d4.totals.fiber, 0);
    assert.strictEqual(d4.totals.fiberUnknown, false);
    assert.strictEqual(d4.totals.sodium, 0);
    assert.strictEqual(d4.totals.sodiumUnknown, false);
    assert.strictEqual(d4.totals.potassium, 0);
    assert.strictEqual(d4.totals.potassiumUnknown, false);
  });

  // ── 13. Idempotency & consistency with newly created snapshots ──
  test('13. Retroactive recalculation is idempotent and matches createIntakeSnapshot logic', () => {
    resetState();
    state.ingredients = [
      { id: 'OATS', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4.5, fat: 3, sodium: 2, potassium: 164 },
      { id: 'CHCK', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fiber: 0, fat: 3.6, sodium: 74, potassium: 256 }
    ];
    state.result = {
      mealResults: [
        {
          id: 'meal_breakfast',
          name: 'Breakfast',
          items: [
            { id: 'OATS', name: 'Oats', quantity: 55, unit: 'g', servings: 55 / 40, servingSize: 40, isCompleted: true }
          ]
        },
        {
          id: 'meal_dinner',
          name: 'Dinner',
          items: [
            { id: 'CHCK', name: 'Chicken', quantity: 140, unit: 'g', servings: 1.4, servingSize: 100, isCompleted: true }
          ]
        }
      ]
    };

    const freshSnap = createIntakeSnapshot(state, '2026-12-10', '2026-12-10T20:00:00Z');
    // Simulate historical pre-tracking snapshot with stripped micros & mealTotals
    const legacySnap = JSON.parse(JSON.stringify(freshSnap));
    delete legacySnap.mealTotals;
    legacySnap.items.forEach(it => {
      delete it.nutrients.fiber;
      delete it.nutrients.sodium;
      delete it.nutrients.potassium;
    });
    ['fiber', 'sodium', 'potassium', 'fiberUnknown', 'sodiumUnknown', 'potassiumUnknown'].forEach(k => {
      delete legacySnap.totals[k];
    });

    const run1 = recalculateSnapshotNutrients(legacySnap, state.ingredients);
    assert.strictEqual(run1.changed, true);
    assert.deepStrictEqual(run1.snapshot.totals, freshSnap.totals, 'Recalculated daily totals match fresh snapshot');
    assert.deepStrictEqual(run1.snapshot.mealTotals, freshSnap.mealTotals, 'Recalculated meal totals match fresh snapshot');
    assert.deepStrictEqual(run1.snapshot.items, freshSnap.items, 'Recalculated items match fresh snapshot');

    // Run 2 & Run 3 must be completely idempotent
    const run2 = recalculateSnapshotNutrients(run1.snapshot, state.ingredients);
    assert.strictEqual(run2.changed, false);
    assert.deepStrictEqual(run2.snapshot, run1.snapshot);

    const run3 = recalculateIntakeHistory({ '2026-12-10': run2.snapshot }, state.ingredients);
    assert.strictEqual(run3.changed, false);
    assert.strictEqual(run3.updatedCount, 0);
    assert.deepStrictEqual(run3.intakeHistory['2026-12-10'], run1.snapshot);
  });

  // ── 14. Persistence.load() & Optimization.recalculateHistoricalNutrients() persist backfilled history & result ──
  test('14. Persistence.load() retroactively calculates, persists, and displays historical entries without manual edits', () => {
    resetState();
    const seededIngredients = [
      { id: 'OATS', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 0, potassium: 164 },
      { id: 'CHCK', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0, sodium: 74, potassium: 256 }
    ];
    const seededHistory = {
      '2026-11-01': {
        date: '2026-11-01',
        recordedAt: '2026-11-01T21:00:00Z',
        eatenItemCount: 2,
        items: [
          {
            mealId: 'meal_breakfast',
            mealName: 'Breakfast',
            ingredientId: 'OATS',
            ingredientName: 'Oats',
            quantity: 80,
            unit: 'g',
            servings: 2,
            isCompleted: true,
            isCustomFood: false,
            nutrients: { calories: 300, protein: 10, carbs: 54, fat: 6 }
          },
          {
            mealId: 'meal_lunch',
            mealName: 'Lunch',
            ingredientId: 'CHCK',
            ingredientName: 'Chicken',
            quantity: 100,
            unit: 'g',
            servings: 1,
            isCompleted: true,
            isCustomFood: false,
            nutrients: { calories: 165, protein: 31, carbs: 0, fat: 3.6 }
          }
        ],
        totals: { calories: 465, protein: 41, carbs: 54, fat: 9.6 }
      }
    };
    const seededResult = {
      mealResults: [
        {
          id: 'meal_breakfast',
          name: 'Breakfast',
          pct: 100,
          calories: 300,
          targetCalories: 300,
          protein: 10,
          carbs: 54,
          fat: 6,
          items: [
            { id: 'OATS', name: 'Oats', quantity: 80, plannedQuantity: 80, unit: 'g', servings: 2, calories: 300, protein: 10, carbs: 54, fat: 6 }
          ]
        }
      ],
      totals: { calories: 300, protein: 10, carbs: 54, fat: 6 },
      deviations: { calories: { absolute: 0, percentage: 0 }, protein: { absolute: 0, percentage: 0 }, carbs: { absolute: 0, percentage: 0 }, fat: { absolute: 0, percentage: 0 } }
    };

    global.localStorage.setItem(STORAGE_KEY, JSON.stringify(seededIngredients));
    global.localStorage.setItem(INTAKE_KEY, JSON.stringify(seededHistory));
    global.localStorage.setItem(RESULT_KEY, JSON.stringify(seededResult));

    assert.strictEqual(Persistence.load(), true);

    const loadedSnap = state.intakeHistory['2026-11-01'];
    assert.strictEqual(loadedSnap.totals.fiber, 8);
    assert.strictEqual(loadedSnap.totals.sodium, 74);
    assert.strictEqual(loadedSnap.totals.potassium, 584);
    assert.strictEqual(loadedSnap.totals.fiberUnknown, false);
    assert.strictEqual(loadedSnap.totals.sodiumUnknown, false);
    assert.strictEqual(loadedSnap.totals.potassiumUnknown, false);
    assert.strictEqual(loadedSnap.mealTotals.meal_breakfast.fiber, 8);
    assert.strictEqual(loadedSnap.mealTotals.meal_lunch.sodium, 74);

    // Verify persisted back into localStorage
    const storedHistory = JSON.parse(global.localStorage.getItem(INTAKE_KEY));
    assert.strictEqual(storedHistory['2026-11-01'].totals.fiber, 8);
    assert.strictEqual(storedHistory['2026-11-01'].totals.sodium, 74);
    assert.strictEqual(storedHistory['2026-11-01'].totals.potassium, 584);

    // Verify legacy persisted solver result also backfilled
    assert.strictEqual(state.result.mealResults[0].fiber, 8);
    assert.strictEqual(state.result.mealResults[0].sodium, 0);
    assert.strictEqual(state.result.mealResults[0].potassium, 328);
    assert.strictEqual(state.result.combinedTotals.fiber, 8);
    assert.strictEqual(state.result.combinedTotals.potassium, 328);

    const storedResult = JSON.parse(global.localStorage.getItem(RESULT_KEY));
    assert.strictEqual(storedResult.combinedTotals.potassium, 328);

    // Subsequent Optimization.recalculateHistoricalNutrients() is idempotent
    const secondPass = Optimization.recalculateHistoricalNutrients();
    assert.strictEqual(secondPass.changed, false);
    assert.strictEqual(secondPass.updatedCount, 0);
  });

  // ── 15. Linked measured custom foods & later ingredient database updates ──
  test('15. Updating ingredient micronutrients retroactively fills previously unknown historical entries without clobbering frozen known values', () => {
    resetState();
    state.ingredients = [
      { id: 'OATS', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: '', potassium: '' },
      { id: 'CHCK', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0, sodium: 74, potassium: 256 }
    ];
    const measuredRes = createCustomFoodFromIngredient('OATS', 60, 'g');
    assert.ok(measuredRes.entry);

    state.result = {
      mealResults: [
        {
          id: 'meal_lunch',
          name: 'Lunch',
          items: [
            { id: 'CHCK', name: 'Chicken', quantity: 100, unit: 'g', servings: 1, servingSize: 100, isCompleted: true }
          ]
        }
      ]
    };

    const snap = createIntakeSnapshot(state, '2026-12-08', '2026-12-08T18:00:00Z');
    // Oats had missing sodium & potassium at snapshot time; Chicken had known 74mg Na, 256mg K
    assert.strictEqual(snap.totals.fiber, 6);
    assert.strictEqual(snap.totals.sodium, 74);
    assert.strictEqual(snap.totals.sodiumUnknown, true);
    assert.strictEqual(snap.totals.potassium, 256);
    assert.strictEqual(snap.totals.potassiumUnknown, true);

    state.intakeHistory = recordIntakeSnapshot({}, snap).intakeHistory;

    // Now user updates Oats with sodium=3, potassium=164, and ALSO edits Chicken sodium to 999
    state.ingredients[0].sodium = 3;
    state.ingredients[0].potassium = 164;
    state.ingredients[1].sodium = 999;

    const recalcDefault = Optimization.recalculateHistoricalNutrients();
    assert.strictEqual(recalcDefault.changed, true);
    const updatedSnap = state.intakeHistory['2026-12-08'];
    // Oats missing values were populated (1.5 * 3 = 4.5 Na, 1.5 * 164 = 246 K)
    // Chicken's already-frozen 74 Na remained intact!
    assert.strictEqual(updatedSnap.totals.sodium, 78.5);
    assert.strictEqual(updatedSnap.totals.sodiumUnknown, false);
    assert.strictEqual(updatedSnap.totals.potassium, 502);
    assert.strictEqual(updatedSnap.totals.potassiumUnknown, false);

    // Explicit force=true recalculates Chicken from updated DB as well
    const recalcForced = Optimization.recalculateHistoricalNutrients({ force: true });
    assert.strictEqual(recalcForced.changed, true);
    assert.strictEqual(state.intakeHistory['2026-12-08'].totals.sodium, 1003.5);
  });

  // ── 16. ImportExport.importJSON() backfills legacy JSON snapshots and persists them ──
  test('16. ImportExport.importJSON() retroactively calculates sodium, fiber, potassium on legacy imported logs', () => {
    resetState();
    const prevFileReader = global.FileReader;
    const legacyPayload = {
      ingredients: [
        { id: 'OATS', name: 'Rolled Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 2, potassium: 164 }
      ],
      intakeHistory: {
        '2026-10-15': {
          date: '2026-10-15',
          recordedAt: '2026-10-15T12:00:00Z',
          eatenItemCount: 1,
          items: [
            {
              mealId: 'meal_breakfast',
              mealName: 'Breakfast',
              ingredientId: 'OATS',
              ingredientName: 'Rolled Oats',
              quantity: 60,
              unit: 'g',
              servings: 1.5,
              isCompleted: true,
              isCustomFood: false,
              nutrients: { calories: 225, protein: 7.5, carbs: 40.5, fat: 4.5 }
            }
          ],
          totals: { calories: 225, protein: 7.5, carbs: 40.5, fat: 4.5 }
        }
      }
    };

    class MockFileReader {
      readAsText(file) {
        this.onload({ target: { result: file.content } });
      }
    }
    global.FileReader = MockFileReader;

    let succeeded = false;
    let importErrors = null;
    try {
      ImportExport.importJSON(
        { content: JSON.stringify(legacyPayload) },
        () => { succeeded = true; },
        (errs) => { importErrors = errs; }
      );
      assert.strictEqual(importErrors, null);
      assert.strictEqual(succeeded, true);

      const importedSnap = state.intakeHistory['2026-10-15'];
      assert.strictEqual(importedSnap.totals.fiber, 6);
      assert.strictEqual(importedSnap.totals.sodium, 3);
      assert.strictEqual(importedSnap.totals.potassium, 246);
      assert.strictEqual(importedSnap.mealTotals.meal_breakfast.potassium, 246);

      const saved = JSON.parse(global.localStorage.getItem(INTAKE_KEY));
      assert.strictEqual(saved['2026-10-15'].totals.fiber, 6);
      assert.strictEqual(saved['2026-10-15'].totals.sodium, 3);
      assert.strictEqual(saved['2026-10-15'].totals.potassium, 246);
    } finally {
      global.FileReader = prevFileReader;
    }
  });

  // ── 17. Unavailable record reporting during backfill & UI rendering ──
  test('17. Backfill reports unavailable historical records accurately without flagging explicit zeros', () => {
    resetState();
    state.ingredients = [
      { id: 'OATS', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 0, potassium: 164 },
      { id: 'YUCA', name: 'Yuca', servingSize: 103, unit: 'g', calories: 180, protein: 3, carbs: 42, fiber: '', fat: 0, sodium: 14, potassium: '' }
    ];
    state.intakeHistory = {
      '2026-11-01': {
        date: '2026-11-01',
        recordedAt: '2026-11-01T20:00:00Z',
        items: [
          { ingredientId: 'OATS', ingredientName: 'Oats', quantity: 40, unit: 'g', servings: 1, isCustomFood: false, nutrients: { calories: 150, protein: 5, carbs: 27, fat: 3 } }
        ],
        totals: { calories: 150, protein: 5, carbs: 27, fat: 3 }
      },
      '2026-11-02': {
        date: '2026-11-02',
        recordedAt: '2026-11-02T20:00:00Z',
        items: [
          { ingredientId: 'YUCA', ingredientName: 'Yuca', quantity: 103, unit: 'g', servings: 1, isCustomFood: false, nutrients: { calories: 180, protein: 3, carbs: 42, fat: 0 } },
          { ingredientId: 'GONE', ingredientName: 'Deleted Food', quantity: 100, unit: 'g', servings: 1, isCustomFood: false, nutrients: { calories: 100, protein: 10, carbs: 10, fat: 2 } }
        ],
        totals: { calories: 280, protein: 13, carbs: 52, fat: 2 }
      },
      '2026-11-03': {
        date: '2026-11-03',
        recordedAt: '2026-11-03T20:00:00Z',
        totals: { calories: 2000, protein: 140, carbs: 200, fat: 60 }
      }
    };

    const report = Optimization.recalculateHistoricalNutrients();
    assert.strictEqual(report.processedCount, 3);
    assert.strictEqual(report.unavailableCount, 2, 'Only 2026-11-02 and 2026-11-03 have unavailable nutrients; explicit 0 sodium on 2026-11-01 is complete');

    const rNov3 = report.unavailableRecords.find(r => r.date === '2026-11-03');
    assert.ok(rNov3);
    assert.strictEqual(rNov3.reason, 'no_item_breakdown');
    assert.deepStrictEqual(rNov3.missingNutrients, ['fiber', 'sodium', 'potassium']);

    const rNov2 = report.unavailableRecords.find(r => r.date === '2026-11-02');
    assert.ok(rNov2);
    assert.strictEqual(rNov2.status, 'partial');
    assert.strictEqual(rNov2.items.length, 2);
    assert.strictEqual(rNov2.items[0].reason, 'missing_ingredient_data');
    assert.deepStrictEqual(rNov2.items[0].missingNutrients, ['fiber', 'potassium']);
    assert.strictEqual(rNov2.items[1].reason, 'ingredient_not_found');

    // UI renders backfill report when unavailable records exist, and omits it when all are complete
    const prevDoc = global.document;
    const histContainer = { innerHTML: '' };
    const badgeEl = { textContent: '' };
    global.document = {
      getElementById: (id) => (id === 'history-table-container' ? histContainer : (id === 'history-count-badge' ? badgeEl : null)),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ _t: '', set textContent(v) { this._t = v; }, get innerHTML() { return String(this._t); } })
    };
    try {
      UI.renderWeightTab();
      assert.ok(histContainer.innerHTML.includes('history-backfill-report'));
      assert.ok(histContainer.innerHTML.includes('2 of 3 logged days have unavailable'));
      assert.ok(histContainer.innerHTML.includes('Deleted Food'));

      // Remove unavailable days, leaving only complete day with explicit 0 sodium
      delete state.intakeHistory['2026-11-02'];
      delete state.intakeHistory['2026-11-03'];
      Optimization.recalculateHistoricalNutrients();
      UI.renderWeightTab();
      assert.ok(!histContainer.innerHTML.includes('history-backfill-report'));
    } finally {
      global.document = prevDoc;
    }
  });

  // ── 18. Export/Import preserves canonical ingredient IDs ──
  test('18. ImportExport.exportJSON preserves canonical ingredient IDs and _validate checks optional id', () => {
    resetState();
    state.ingredients = [
      { id: 'OATS', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fiber: 4, fat: 3, sodium: 0, potassium: 164 }
    ];

    const badIdErrs = ImportExport._validate({
      ingredients: [
        { id: '', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fat: 3 }
      ]
    });
    assert.ok(badIdErrs.some(e => e.includes('"id" must be a non-empty string')));

    const prevDoc = global.document;
    const prevUrl = global.URL;
    const prevBlob = global.Blob;
    let exportedText = null;
    global.Blob = class MockBlob { constructor(parts) { this.text = parts.join(''); } };
    global.URL = { createObjectURL: (b) => { exportedText = b.text; return 'blob:mock'; }, revokeObjectURL: () => {} };
    global.document = {
      createElement: () => ({ href: '', download: '', click() {} }),
      body: { appendChild() {}, removeChild() {} }
    };
    try {
      ImportExport.exportJSON();
      const exported = JSON.parse(exportedText);
      assert.strictEqual(exported.ingredients[0].id, 'OATS');
    } finally {
      global.document = prevDoc;
      global.URL = prevUrl;
      global.Blob = prevBlob;
    }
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
