// ══════════════════════════════════════════════════════════════════
// PARTIAL CONSUMPTION EATEN/DRANK PERSISTENCE REGRESSION TESTS
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { state, RESULT_KEY, CUSTOM_FOODS_KEY } from '../src/core/state.js';
import { Optimization } from '../src/core/solver.js';
import { distributeConsolidatedEaten } from '../src/core/consumption.js';
import { Persistence } from '../src/io/persistence.js';
import { UI } from '../src/ui/render.js';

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

function setupFixture() {
  global.localStorage.clear();
  state.meals = [
    { id: 'meal_b', name: 'Breakfast', pct: 50 },
    { id: 'meal_l', name: 'Lunch', pct: 50 }
  ];
  state.ingredients = [
    { id: 'ing_chk', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' },
    { id: 'ing_milk', name: '1% Milk', servingSize: 240, unit: 'mL', calories: 110, protein: 8, carbs: 13, fat: 2.5, minServings: 0, maxServings: 4, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
  ];
  state.actuals = {};
  state.eatenItems = {};
  state.ateSoFar = {};
  state.customFoods = [];
  state.intakeHistory = {};
  state.result = {
    mealResults: [
      {
        id: 'meal_b',
        name: 'Breakfast',
        pct: 50,
        targetCalories: 500,
        calories: 275,
        protein: 39,
        carbs: 13,
        fat: 6.1,
        items: [
          {
            id: 'ing_chk',
            foodDefinitionId: 'ing_chk',
            mealId: 'meal_b',
            mealIdx: 0,
            name: 'Chicken',
            quantity: 100,
            displayQuantity: 100,
            plannedQuantity: 100,
            actualQuantity: null,
            isActual: false,
            isEaten: false,
            unit: 'g',
            servings: 1,
            servingSize: 100,
            calories: 165,
            protein: 31,
            carbs: 0,
            fat: 3.6
          },
          {
            id: 'ing_milk',
            foodDefinitionId: 'ing_milk',
            mealId: 'meal_b',
            mealIdx: 0,
            name: '1% Milk',
            quantity: 240,
            displayQuantity: 240,
            plannedQuantity: 240,
            actualQuantity: null,
            isActual: false,
            isEaten: false,
            unit: 'mL',
            servings: 1,
            servingSize: 240,
            calories: 110,
            protein: 8,
            carbs: 13,
            fat: 2.5
          }
        ]
      },
      {
        id: 'meal_l',
        name: 'Lunch',
        pct: 50,
        targetCalories: 500,
        calories: 165,
        protein: 31,
        carbs: 0,
        fat: 3.6,
        items: [
          {
            id: 'ing_chk',
            foodDefinitionId: 'ing_chk',
            mealId: 'meal_l',
            mealIdx: 1,
            name: 'Chicken',
            quantity: 100,
            displayQuantity: 100,
            plannedQuantity: 100,
            actualQuantity: null,
            isActual: false,
            isEaten: false,
            unit: 'g',
            servings: 1,
            servingSize: 100,
            calories: 165,
            protein: 31,
            carbs: 0,
            fat: 3.6
          }
        ]
      }
    ],
    totals: { calories: 440, protein: 70, carbs: 13, fat: 9.7 },
    deviations: {
      calories: { absolute: 0, percentage: 0 },
      protein: { absolute: 0, percentage: 0 },
      carbs: { absolute: 0, percentage: 0 },
      fat: { absolute: 0, percentage: 0 }
    }
  };
}

function simulateReload() {
  state.result = null;
  state.eatenItems = {};
  state.actuals = {};
  state.customFoods = [];
  Persistence.load();
}

export function runPartialEatenPersistenceTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING PARTIAL CONSUMPTION EATEN/DRANK PERSISTENCE TEST SUITE    ');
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

  test('Fully consumed EATEN (g) and DRANK (mL) survive reload', () => {
    setupFixture();
    Optimization.toggleIngredientEaten('meal_b', 'ing_chk');
    Optimization.toggleIngredientEaten('meal_b', 'ing_milk');
    Persistence.save();
    simulateReload();

    const chk = state.result.mealResults[0].items[0];
    const milk = state.result.mealResults[0].items[1];
    assert.strictEqual(chk.isEaten, true);
    assert.strictEqual(chk.eatenQuantity, 100);
    assert.strictEqual(chk.remainingServings, 0);
    assert.strictEqual(state.eatenItems.meal_b_ing_chk.isEaten, true);

    assert.strictEqual(milk.isEaten, true);
    assert.strictEqual(milk.eatenQuantity, 240);
    assert.strictEqual(milk.remainingServings, 0);
    assert.strictEqual(state.eatenItems.meal_b_ing_milk.isEaten, true);
  });

  test('Partially consumed solid (50/100 g) marked EATEN retains status and quantities after reload', () => {
    setupFixture();
    // Simulate partial consumption via consolidated consumption entry (50g of 100g)
    distributeConsolidatedEaten('ing_chk', 50, state.result.mealResults, state.eatenItems);
    assert.strictEqual(state.result.mealResults[0].items[0].eatenQuantity, 50);
    assert.strictEqual(state.result.mealResults[0].items[0].isEaten, false);

    // User presses and holds to explicitly mark as EATEN
    Optimization.toggleIngredientEaten('meal_b', 'ing_chk');
    Persistence.save();

    const stored = JSON.parse(global.localStorage.getItem(RESULT_KEY));
    assert.strictEqual(stored.eatenItems.meal_b_ing_chk.isEaten, true);
    assert.strictEqual(stored.eatenItems.meal_b_ing_chk.eatenQuantity, 50);
    assert.strictEqual(stored.eatenItems.meal_b_ing_chk.plannedQuantity, 100);

    simulateReload();

    const chk = state.result.mealResults[0].items[0];
    assert.strictEqual(chk.isEaten, true, 'Partially consumed item must stay EATEN after reload');
    assert.strictEqual(chk.plannedQuantity, 100, 'Planned quantity must be preserved');
    assert.strictEqual(chk.eatenQuantity, 50, 'Consumed quantity must not be inflated to planned');
    assert.strictEqual(chk.remainingServings, 0.5, 'Remaining servings must be preserved');
  });

  test('Partially consumed liquid (120/240 mL) marked DRANK retains status and quantities after reload', () => {
    setupFixture();
    distributeConsolidatedEaten('ing_milk', 120, state.result.mealResults, state.eatenItems);
    Optimization.toggleIngredientEaten('meal_b', 'ing_milk');
    Persistence.save();
    simulateReload();

    const milk = state.result.mealResults[0].items[1];
    assert.strictEqual(milk.isEaten, true, 'Partially consumed mL item must stay DRANK after reload');
    assert.strictEqual(milk.plannedQuantity, 240);
    assert.strictEqual(milk.eatenQuantity, 120);
    assert.strictEqual(milk.remainingServings, 0.5);
  });

  test('Partially consumed actual portion (< planned) marked EATEN survives reload', () => {
    setupFixture();
    const chk = state.result.mealResults[0].items[0];
    chk.isActual = true;
    chk.actualQuantity = 50;
    chk.quantity = 50;
    chk.plannedQuantity = 100;
    state.actuals.meal_b_ing_chk = { actualQuantity: 50, plannedQuantityAtRecord: 100 };

    Optimization.markIngredientEaten('meal_b', 'ing_chk');
    Persistence.save();
    simulateReload();

    const loaded = state.result.mealResults[0].items[0];
    assert.strictEqual(loaded.isEaten, true);
    assert.strictEqual(loaded.isActual, true);
    assert.strictEqual(loaded.actualQuantity, 50);
    assert.strictEqual(loaded.plannedQuantity, 100);
    assert.strictEqual(loaded.eatenQuantity, 50);
    assert.strictEqual(loaded.remainingServings, 0.5);
  });

  test('Partial consumption WITHOUT explicit EATEN marker stays uneaten (isEaten=false) after reload', () => {
    setupFixture();
    distributeConsolidatedEaten('ing_chk', 50, state.result.mealResults, state.eatenItems);
    Persistence.save();
    simulateReload();

    const chk = state.result.mealResults[0].items[0];
    assert.strictEqual(chk.isEaten, false);
    assert.strictEqual(chk.eatenQuantity, 50);
    assert.strictEqual(chk.remainingServings, 0.5);
  });

  test('Legacy persisted partial EATEN record (without rec.isEaten) preserves isEaten=true', () => {
    setupFixture();
    state.result.mealResults[0].items[0].isEaten = true;
    state.eatenItems.meal_b_ing_chk = {
      eatenQuantity: 50,
      plannedQuantity: 100,
      quantity: 50,
      eatenServings: 0.5,
      plannedServings: 1,
      remainingServings: 0.5
    };
    Persistence.save();
    simulateReload();

    const chk = state.result.mealResults[0].items[0];
    assert.strictEqual(chk.isEaten, true);
    assert.strictEqual(chk.eatenQuantity, 50);
    assert.strictEqual(chk.remainingServings, 0.5);
  });

  test('Partially consumed custom food preserves explicit isEaten=true and keeps false when unmarked', () => {
    setupFixture();
    state.customFoods = [
      {
        id: 'cf_marked',
        name: 'Protein Shake',
        amount: 240,
        amountLogged: 240,
        amountEaten: 120,
        amountRemaining: 120,
        unit: 'mL',
        quantityMode: 'continuous',
        calories: 160,
        protein: 30,
        carbs: 4,
        fat: 2,
        isEaten: true
      },
      {
        id: 'cf_partial',
        name: 'Rice Bowl',
        amount: 200,
        amountLogged: 200,
        amountEaten: 100,
        amountRemaining: 100,
        unit: 'g',
        quantityMode: 'continuous',
        calories: 260,
        protein: 5,
        carbs: 56,
        fat: 0.6,
        isEaten: false
      }
    ];
    Persistence.save();
    const raw = JSON.parse(global.localStorage.getItem(CUSTOM_FOODS_KEY));
    assert.strictEqual(raw[0].isEaten, true);
    assert.strictEqual(raw[1].isEaten, false);

    simulateReload();
    const cfMarked = state.customFoods.find(cf => cf.id === 'cf_marked');
    const cfPartial = state.customFoods.find(cf => cf.id === 'cf_partial');
    assert.strictEqual(cfMarked.isEaten, true);
    assert.strictEqual(cfMarked.amountEaten, 120);
    assert.strictEqual(cfMarked.amountRemaining, 120);
    assert.strictEqual(cfPartial.isEaten, false);
    assert.strictEqual(cfPartial.amountEaten, 100);
    assert.strictEqual(cfPartial.amountRemaining, 100);
  });

  test('Multiple partially consumed items across meals remain independent', () => {
    setupFixture();
    distributeConsolidatedEaten('ing_chk', 150, state.result.mealResults, state.eatenItems);
    // Breakfast chicken: 100/100 (full), Lunch chicken: 50/100 (partial)
    distributeConsolidatedEaten('ing_milk', 120, state.result.mealResults, state.eatenItems);
    // Breakfast milk: 120/240 (partial)

    Optimization.markIngredientEaten('meal_l', 'ing_chk');
    Optimization.markIngredientEaten('meal_b', 'ing_milk');
    Persistence.save();
    simulateReload();

    const bChk = state.result.mealResults[0].items[0];
    const bMilk = state.result.mealResults[0].items[1];
    const lChk = state.result.mealResults[1].items[0];

    assert.strictEqual(bChk.isEaten, true);
    assert.strictEqual(bChk.eatenQuantity, 100);
    assert.strictEqual(bMilk.isEaten, true);
    assert.strictEqual(bMilk.eatenQuantity, 120);
    assert.strictEqual(lChk.isEaten, true);
    assert.strictEqual(lChk.eatenQuantity, 50);

    // Unmarking lunch chicken does not affect breakfast milk or breakfast chicken
    Optimization.toggleIngredientEaten('meal_l', 'ing_chk');
    Persistence.save();
    simulateReload();

    assert.strictEqual(state.result.mealResults[0].items[0].isEaten, true);
    assert.strictEqual(state.result.mealResults[0].items[1].isEaten, true);
    assert.strictEqual(state.result.mealResults[1].items[0].isEaten, false);
    assert.strictEqual(state.result.mealResults[1].items[0].eatenQuantity, 0);
  });

  test('Rapid successive toggles create no duplicate records and end in consistent persisted state', () => {
    setupFixture();
    distributeConsolidatedEaten('ing_chk', 50, state.result.mealResults, state.eatenItems);
    Optimization.toggleIngredientEaten('meal_b', 'ing_chk'); // mark EATEN (keep 50g)
    Optimization.toggleIngredientEaten('meal_b', 'ing_chk'); // unmark
    Optimization.toggleIngredientEaten('meal_b', 'ing_chk'); // mark EATEN (100g now)
    Persistence.save();
    assert.strictEqual(Object.keys(state.eatenItems).filter(k => k.includes('ing_chk')).length, 1);

    simulateReload();
    const chk = state.result.mealResults[0].items[0];
    assert.strictEqual(chk.isEaten, true);
    assert.strictEqual(chk.eatenQuantity, 100);
  });

  test('Invalid persisted eatenItems records do not crash or corrupt item status', () => {
    setupFixture();
    state.result.mealResults[0].items[0].isEaten = false;
    state.eatenItems = {
      meal_b_ing_chk: { eatenQuantity: 'invalid', plannedQuantity: 100 },
      meal_b_ing_milk: { eatenQuantity: -10, plannedQuantity: 240 }
    };
    Persistence.save();
    simulateReload();

    assert.strictEqual(state.result.mealResults[0].items[0].isEaten, false);
    assert.strictEqual(state.result.mealResults[0].items[1].isEaten, false);

    // Non-object eatenItems array should be ignored cleanly
    const parsed = JSON.parse(global.localStorage.getItem(RESULT_KEY));
    parsed.eatenItems = ['bad'];
    global.localStorage.setItem(RESULT_KEY, JSON.stringify(parsed));
    assert.doesNotThrow(() => simulateReload());
  });

  test('UI.renderResults displays EATEN/DRANK badges and partial progress after reload', () => {
    const prevDoc = global.document;
    const cardsEl = { innerHTML: '', querySelectorAll: () => [] };
    const summaryEl = { innerHTML: '' };
    const sectionEl = { classList: { remove() {}, add() {} }, querySelector: () => null };
    const mockEls = {
      'meal-result-cards': cardsEl,
      'result-summary': summaryEl,
      'results-section': sectionEl
    };

    global.document = {
      getElementById: (id) => mockEls[id] || null,
      querySelectorAll: () => [],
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

    try {
      setupFixture();
      distributeConsolidatedEaten('ing_chk', 50, state.result.mealResults, state.eatenItems);
      distributeConsolidatedEaten('ing_milk', 120, state.result.mealResults, state.eatenItems);
      Optimization.toggleIngredientEaten('meal_b', 'ing_chk');
      Optimization.toggleIngredientEaten('meal_b', 'ing_milk');
      Persistence.save();
      simulateReload();

      UI.renderResults({ scroll: false });
      assert.ok(cardsEl.innerHTML.includes('<span class="eaten-badge">EATEN</span>'), 'Solid partial item must show EATEN badge after reload');
      assert.ok(cardsEl.innerHTML.includes('<span class="eaten-badge">DRANK</span>'), 'Liquid partial item must show DRANK badge after reload');
      assert.ok(cardsEl.innerHTML.includes('50 / 100 g eaten'), 'Solid partial progress text must remain visible');
      assert.ok(cardsEl.innerHTML.includes('120 / 240 mL drank'), 'Liquid partial progress text must remain visible');
    } finally {
      global.document = prevDoc;
    }
  });

  console.log(`\nPartial Consumption Persistence Tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
  return failed === 0;
}

if (process.argv[1] && process.argv[1].endsWith('partial_eaten_persistence.test.js')) {
  const ok = runPartialEatenPersistenceTestSuite();
  if (!ok) process.exit(1);
}
