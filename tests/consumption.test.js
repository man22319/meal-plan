// ══════════════════════════════════════════
// CONSUMPTION & INGREDIENT AGGREGATION TEST SUITE
// ══════════════════════════════════════════

import assert from 'node:assert';
import { state, copyMeal, DEFAULT_TARGETS } from '../src/core/state.js';
import {
  aggregateIngredients,
  calculateConsumption,
  duplicateMealItem,
  distributeConsolidatedEaten,
  getConsolidatedEaten
} from '../src/core/consumption.js';
import { unmarkAllIngredientsEaten, applyConsolidatedToIngredients } from '../src/core/consumptionActions.js';
import { formatDailySummary } from '../src/core/reportFormatters.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { UI } from '../src/ui/render.js';
import { isLiquidUnit, getConsumptionLabels } from '../src/ui/resultsSection.js';
import { createCustomFoodFromIngredient, recordPartialConsumption } from '../src/core/customFoods.js';

// Global mock solver and localStorage if in Node environment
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

export function runConsumptionTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING MEAL STATE & INGREDIENT CONSOLIDATION TEST SUITE          ');
  console.log('═══════════════════════════════════════════════════════════════════');

  function resetTestState() {
    state.targets = { calories: 2335, protein: 151, carbs: 291, fat: 62 };
    state.meals = [
      { id: 'meal_breakfast', name: 'Breakfast', pct: 40 },
      { id: 'meal_lunch', name: 'Lunch', pct: 20 },
      { id: 'meal_dinner', name: 'Dinner', pct: 40 }
    ];
    state.ingredients = [
      { id: 'ing_chicken', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' },
      { id: 'ing_yuca', name: 'Yuca', servingSize: 103, unit: 'g', calories: 180, protein: 3, carbs: 42, fat: 0, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' },
      { id: 'ing_milk', name: 'Whole Milk', servingSize: 240, unit: 'mL', calories: 150, protein: 8, carbs: 12, fat: 8, minServings: 0, maxServings: 2, quantityMode: 'continuous', availability: 'normal' }
    ];
    state.customFoods = [];
    state.actuals = {};
    state.eatenItems = {};
    state.ateSoFar = {};
    state.result = null;
  }

  // ── TEST 1: duplicateMealItem() retains complete nutritional definition ──
  {
    const original = {
      id: 'custom_turkey',
      foodDefinitionId: 'custom_turkey',
      name: 'Custom Turkey',
      servingSize: 100,
      servings: 1.5,
      unit: 'g',
      calories: 225,
      protein: 45,
      carbs: 0,
      fat: 4.5,
      caloriesPerServing: 150,
      proteinPerServing: 30,
      carbsPerServing: 0,
      fatPerServing: 3,
      custom: true
    };

    const duplicate = duplicateMealItem(original);
    assert.strictEqual(duplicate.foodDefinitionId, 'custom_turkey', 'Food definition ID must match original');
    assert.notStrictEqual(duplicate.mealItemId, undefined, 'Must have a new mealItemId');
    assert.strictEqual(duplicate.caloriesPerServing, 150, 'caloriesPerServing must be retained');
    assert.strictEqual(duplicate.proteinPerServing, 30, 'proteinPerServing must be retained');
    assert.strictEqual(duplicate.carbsPerServing, 0, 'carbsPerServing must be retained');
    assert.strictEqual(duplicate.fatPerServing, 3, 'fatPerServing must be retained');
    assert.strictEqual(duplicate.custom, true, 'custom flag must be retained');

    console.log('[CS-1] duplicateMealItem Preserves Nutritional Definition & Identity: PASSED');
  }

  // ── TEST 2: Copy Meal duplicates meal and preserves custom food identity ──
  {
    resetTestState();
    // Add custom food assigned to Breakfast
    state.customFoods.push({
      id: 'cf_turkey_1',
      foodDefinitionId: 'def_turkey_1',
      name: 'Smoked Turkey',
      amount: 150,
      unit: 'g',
      calories: 220,
      protein: 42,
      carbs: 0,
      fat: 4.5,
      meal: 'meal_breakfast',
      custom: true
    });

    const copyResult = copyMeal('meal_breakfast', state);
    assert.ok(copyResult.newMealId, 'New meal ID created');
    assert.strictEqual(state.meals.length, 4, 'Meal count increased by 1');
    assert.strictEqual(state.meals[3].name, 'Breakfast (Copy)');

    // Verify custom food occurrence duplicated with same foodDefinitionId
    const newCustomFood = state.customFoods.find(cf => cf.meal === copyResult.newMealId);
    assert.ok(newCustomFood, 'Copied meal has assigned custom food');
    assert.strictEqual(newCustomFood.foodDefinitionId, 'def_turkey_1', 'Canonical foodDefinitionId preserved');
    assert.notStrictEqual(newCustomFood.id, 'cf_turkey_1', 'New occurrence has unique instance ID');
    assert.strictEqual(newCustomFood.amount, 150);
    assert.strictEqual(newCustomFood.calories, 220);
    assert.strictEqual(newCustomFood.protein, 42);

    console.log('[CS-2] Copy Meal Duplication & Food Definition Identity: PASSED');
  }

  // ── TEST 3: Copy Meal respects maximum limit of 6 meals ──
  {
    resetTestState();
    state.meals = [
      { id: 'm1', name: 'M1', pct: 15 },
      { id: 'm2', name: 'M2', pct: 15 },
      { id: 'm3', name: 'M3', pct: 20 },
      { id: 'm4', name: 'M4', pct: 20 },
      { id: 'm5', name: 'M5', pct: 15 },
      { id: 'm6', name: 'M6', pct: 15 }
    ];

    const copyRes = copyMeal('m1', state);
    assert.ok(copyRes.error, 'Returns error when attempting to exceed 6 meals');
    assert.strictEqual(state.meals.length, 6, 'Meal count unchanged at limit');

    console.log('[CS-3] Copy Meal Max Capacity Invariant: PASSED');
  }

  // ── TEST 4: Aggregation groups identical foodDefinitionId across meal splits ──
  {
    const mockSolverResult = {
      mealResults: [
        {
          id: 'meal_breakfast',
          name: 'Breakfast',
          items: [
            {
              id: 'ing_chicken',
              foodDefinitionId: 'ing_chicken',
              name: 'Chicken',
              unit: 'g',
              servingSize: 100,
              quantity: 112,
              plannedQuantity: 112,
              servings: 1.12,
              calories: 184.8,
              protein: 34.72,
              carbs: 0,
              fat: 4.032,
              caloriesPerServing: 165,
              proteinPerServing: 31,
              carbsPerServing: 0,
              fatPerServing: 3.6
            }
          ]
        },
        {
          id: 'meal_lunch',
          name: 'Lunch',
          items: [
            {
              id: 'ing_rice',
              foodDefinitionId: 'ing_rice',
              name: 'Rice',
              unit: 'g',
              servingSize: 100,
              quantity: 180,
              plannedQuantity: 180,
              servings: 1.8,
              calories: 234,
              protein: 4.86,
              carbs: 50.76,
              fat: 0.54,
              caloriesPerServing: 130,
              proteinPerServing: 2.7,
              carbsPerServing: 28.2,
              fatPerServing: 0.3
            }
          ]
        },
        {
          id: 'meal_dinner',
          name: 'Dinner',
          items: [
            {
              id: 'ing_chicken',
              foodDefinitionId: 'ing_chicken',
              name: 'Chicken',
              unit: 'g',
              servingSize: 100,
              quantity: 23,
              plannedQuantity: 23,
              servings: 0.23,
              calories: 37.95,
              protein: 7.13,
              carbs: 0,
              fat: 0.828,
              caloriesPerServing: 165,
              proteinPerServing: 31,
              carbsPerServing: 0,
              fatPerServing: 3.6
            }
          ]
        }
      ]
    };

    const aggregated = aggregateIngredients(mockSolverResult, []);
    assert.strictEqual(aggregated.length, 2, 'Consolidates 3 items into 2 unique food definitions');

    const chicken = aggregated.find(a => a.foodDefinitionId === 'ing_chicken');
    assert.ok(chicken, 'Chicken aggregated');
    // 112 + 23 = 135 g
    assert.strictEqual(Math.round(chicken.plannedAmount * 100) / 100, 135);
    assert.strictEqual(Math.round(chicken.totalServings * 100) / 100, 1.35);
    assert.strictEqual(chicken.meals.length, 2, 'Tracks 2 contributing meals');

    const rice = aggregated.find(a => a.foodDefinitionId === 'ing_rice');
    assert.ok(rice, 'Rice aggregated');
    assert.strictEqual(rice.plannedAmount, 180);

    console.log('[CS-4] Ingredient Aggregation Across Meal Splits (112g + 23g = 135g): PASSED');
  }

  // ── TEST 5: Ingredient identity: distinct IDs with same display name NOT merged ──
  {
    const mockSolverResult = {
      mealResults: [
        {
          id: 'm1',
          name: 'Meal 1',
          items: [
            {
              id: 'ing_chicken_cooked',
              foodDefinitionId: 'ing_chicken_cooked',
              name: 'Chicken Breast',
              unit: 'g',
              servingSize: 100,
              quantity: 100,
              plannedQuantity: 100,
              servings: 1,
              calories: 165,
              protein: 31,
              carbs: 0,
              fat: 3.6
            },
            {
              id: 'ing_chicken_raw',
              foodDefinitionId: 'ing_chicken_raw',
              name: 'Chicken Breast',
              unit: 'g',
              servingSize: 100,
              quantity: 100,
              plannedQuantity: 100,
              servings: 1,
              calories: 120,
              protein: 22,
              carbs: 0,
              fat: 2.5
            }
          ]
        }
      ]
    };

    const aggregated = aggregateIngredients(mockSolverResult, []);
    assert.strictEqual(aggregated.length, 2, 'Must not merge foods sharing display name with distinct IDs');

    console.log('[CS-5] Food Identity Preserved Over Name Collisions: PASSED');
  }

  // ── TEST 6: "Ate So Far" calculation & non-negative boundary invariant ──
  {
    const mockFoods = [
      {
        foodDefinitionId: 'chicken',
        name: 'Chicken',
        unit: 'g',
        servingSize: 100,
        caloriesPerServing: 165,
        proteinPerServing: 31,
        carbsPerServing: 0,
        fatPerServing: 3.6,
        plannedAmount: 135,
        consolidatedEaten: 50,
        totalServings: 1.35,
        density: {
          caloriesPerUnit: 1.65,
          proteinPerUnit: 0.31,
          carbsPerUnit: 0,
          fatPerUnit: 0.036
        },
        meals: []
      },
      {
        foodDefinitionId: 'rice',
        name: 'Rice',
        unit: 'g',
        servingSize: 100,
        caloriesPerServing: 130,
        proteinPerServing: 2.7,
        carbsPerServing: 28.2,
        fatPerServing: 0.3,
        plannedAmount: 200,
        consolidatedEaten: 75,
        totalServings: 2,
        density: {
          caloriesPerUnit: 1.30,
          proteinPerUnit: 0.027,
          carbsPerUnit: 0.282,
          fatPerUnit: 0.003
        },
        meals: []
      },
      {
        foodDefinitionId: 'milk',
        name: 'Milk',
        unit: 'mL',
        servingSize: 240,
        caloriesPerServing: 150,
        proteinPerServing: 8,
        carbsPerServing: 12,
        fatPerServing: 8,
        plannedAmount: 300,
        consolidatedEaten: 300,
        totalServings: 1.25,
        density: {
          caloriesPerUnit: 150 / 240,
          proteinPerUnit: 8 / 240,
          carbsPerUnit: 12 / 240,
          fatPerUnit: 8 / 240
        },
        meals: []
      }
    ];

    const consumption = calculateConsumption(mockFoods);
    const cItem = consumption.items.find(i => i.foodDefinitionId === 'chicken');
    assert.strictEqual(cItem.plannedAmount, 135);
    assert.strictEqual(cItem.eatenAmount, 50);
    assert.strictEqual(cItem.remainingAmount, 85, '135 - 50 = 85g remaining');

    const rItem = consumption.items.find(i => i.foodDefinitionId === 'rice');
    assert.strictEqual(rItem.remainingAmount, 125, '200 - 75 = 125g remaining');

    const mItem = consumption.items.find(i => i.foodDefinitionId === 'milk');
    assert.strictEqual(mItem.remainingAmount, 0, '300 - 300 = 0mL remaining');

    // Overeating boundary test: Planned = 100, Ate = 125 -> Remaining = 0
    const overeatenFoods = [
      {
        foodDefinitionId: 'beef',
        name: 'Beef',
        unit: 'g',
        plannedAmount: 100,
        consolidatedEaten: 125,
        servingSize: 100,
        density: { caloriesPerUnit: 2.0, proteinPerUnit: 0.25, carbsPerUnit: 0, fatPerUnit: 0.1 },
        meals: []
      }
    ];
    const overeatenConsumption = calculateConsumption(overeatenFoods);
    const beefItem = overeatenConsumption.items[0];
    assert.strictEqual(beefItem.remainingAmount, 0, 'Remaining must be 0 when eaten > planned, never negative');

    console.log('[CS-6] Ate So Far & Non-Negative Boundary Invariants: PASSED');
  }

  // ── TEST 7: Canonical nutrient density & remaining macros derivation ──
  {
    const mockFoods = [
      {
        foodDefinitionId: 'chicken',
        name: 'Chicken',
        unit: 'g',
        servingSize: 100,
        caloriesPerServing: 165,
        proteinPerServing: 31,
        carbsPerServing: 0,
        fatPerServing: 3.6,
        plannedAmount: 135,
        consolidatedEaten: 50,
        density: {
          caloriesPerUnit: 1.65,
          proteinPerUnit: 0.31,
          carbsPerUnit: 0,
          fatPerUnit: 0.036
        },
        meals: []
      }
    ];

    const consumption = calculateConsumption(mockFoods);
    const item = consumption.items[0];
    // Remaining = 85g
    // Canonical density: 1.65 kcal/g, 0.31 P/g, 0.036 F/g
    const expectedKcal = 85 * 1.65;
    const expectedPro = 85 * 0.31;
    const expectedFat = 85 * 0.036;

    assert.strictEqual(Math.round(item.remainingMacros.calories * 10) / 10, Math.round(expectedKcal * 10) / 10);
    assert.strictEqual(Math.round(item.remainingMacros.protein * 10) / 10, Math.round(expectedPro * 10) / 10);
    assert.strictEqual(Math.round(item.remainingMacros.fat * 10) / 10, Math.round(expectedFat * 10) / 10);

    assert.strictEqual(consumption.remainingTotals.calories, item.remainingMacros.calories);
    assert.strictEqual(consumption.remainingTotals.protein, item.remainingMacros.protein);

    console.log('[CS-7] Canonical Nutrient Density Remaining Macros Derivation: PASSED');
  }

  // ── TEST 8: Solver rerun preserves historical eaten state and handles P = 0 ──
  {
    // Case 1: Solver plan adjusts chicken from 135g to 110g, Ate remains 50g -> Remaining = 60g
    const updatedPlanFoods = [
      {
        foodDefinitionId: 'chicken',
        name: 'Chicken',
        unit: 'g',
        servingSize: 100,
        plannedAmount: 110,
        consolidatedEaten: 50,
        density: { caloriesPerUnit: 1.65, proteinPerUnit: 0.31, carbsPerUnit: 0, fatPerUnit: 0.036 },
        meals: []
      }
    ];

    const res1 = calculateConsumption(updatedPlanFoods);
    assert.strictEqual(res1.items[0].remainingAmount, 60, '110 - 50 = 60g remaining after solver reallocation');

    // Case 2: Solver removes chicken entirely: Planned = 0, Ate = 50 -> Remaining = 0, unplanned record preserved
    const solverRemovedResult = { mealResults: [] };
    const knownIngredients = [
      { id: 'chicken', name: 'Chicken', unit: 'g', servingSize: 100, calories: 165, protein: 31, carbs: 0, fat: 3.6 }
    ];
    const eatenHistory = { m0_chicken: { plannedQuantity: 0, eatenQuantity: 50, lockQuantity: 50, isLocked: true, isCompleted: true } };

    const aggregatedUnplanned = aggregateIngredients(solverRemovedResult, [], eatenHistory, knownIngredients);
    assert.strictEqual(aggregatedUnplanned.length, 1, 'Preserves eaten food as unplanned record when planned is 0');
    assert.strictEqual(aggregatedUnplanned[0].plannedAmount, 0);
    assert.strictEqual(aggregatedUnplanned[0].unplanned, true);

    const res2 = calculateConsumption(aggregatedUnplanned);
    assert.strictEqual(res2.items[0].eatenAmount, 50, 'Historical eaten amount preserved');
    assert.strictEqual(res2.items[0].remainingAmount, 0, 'Remaining is 0 when planned is 0');
    assert.strictEqual(res2.items[0].unplanned, true);

    console.log('[CS-8] Solver Rerun State Decoupling & Unplanned Eaten Preservation: PASSED');
  }

  // ── TEST 9: Legacy ateSoFar one-time migration on load & stop writing CONSUMPTION_KEY ──
  {
    resetTestState();
    state.customFoods = [{
      id: 'cf_mig', foodDefinitionId: 'ing_chicken', name: 'Chicken',
      amount: 100, amountLogged: 100, amountEaten: 0, amountRemaining: 100,
      unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6,
      isCompleted: false, isLocked: false, lockQuantity: null
    }];
    state.result = {
      mealResults: [{
        id: 'm1', name: 'Breakfast',
        items: [{ id: 'ing_chicken', foodDefinitionId: 'ing_chicken', mealId: 'm1', name: 'Chicken', plannedQuantity: 100, quantity: 100, servings: 1, servingSize: 100 }]
      }],
      totals: { calories: 165, protein: 31, carbs: 0, fat: 3.6 },
      deviations: { calories: { absolute: 0, percentage: 0 }, protein: { absolute: 0, percentage: 0 }, carbs: { absolute: 0, percentage: 0 }, fat: { absolute: 0, percentage: 0 } }
    };
    StateStorage.save();
    assert.strictEqual(global.localStorage.getItem('macroSolver_ateSoFar'), null, 'save() must stop writing CONSUMPTION_KEY');

    // Seed legacy localStorage key and reload
    global.localStorage.setItem('macroSolver_ateSoFar', JSON.stringify({ ing_chicken: 75 }));
    state.eatenItems = {};
    state.result = null;
    Persistence.load();
    assert.strictEqual(state.eatenItems['m1_ing_chicken']?.eatenQuantity, 75, 'Legacy ateSoFar migrated into eatenItems');
    assert.strictEqual(state.eatenItems['m1_ing_chicken']?.lockQuantity, 75);
    assert.strictEqual(state.eatenItems['m1_ing_chicken']?.isCompleted, false);
    assert.strictEqual(global.localStorage.getItem('macroSolver_ateSoFar'), null, 'Legacy key removed after one-time migration');

    // Reset to defaults clears legacy key too
    global.localStorage.setItem('macroSolver_ateSoFar', JSON.stringify({ x: 1 }));
    Persistence.resetToDefaults();
    assert.strictEqual(global.localStorage.getItem('macroSolver_ateSoFar'), null);

    console.log('[CS-9] Consumption State Persistence & Legacy Migration Lifecycle: PASSED');
  }

  // ── TEST 10: Consolidated Consumption planned and remaining amounts rounded to whole numbers ──
  {
    resetTestState();
    let html = '';
    const containerEl = {
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; },
      classList: { add: () => {}, remove: () => {} },
      querySelector: () => null,
      querySelectorAll: () => []
    };

    if (typeof global.document === 'undefined') {
      global.document = {
        createElement: (tag) => ({ tag, textContent: '', set innerHTML(v) {}, get innerHTML() { return this.textContent; } }),
        getElementById: () => null
      };
    }

    const origGetById = global.document.getElementById;
    global.document.getElementById = (id) => (id === 'consumption-container' ? containerEl : null);

    state.result = {
      mealResults: [{
        id: 'm1',
        name: 'Breakfast',
        items: [{
          id: 'chicken',
          name: 'Chicken',
          plannedQuantity: 124.6,
          quantity: 124.6,
          unit: 'g',
          servingSize: 100,
          calories: 205,
          protein: 38.6,
          carbs: 0,
          fat: 4.5
        }]
      }]
    };
    state.customFoods = [];
    state.eatenItems = { m1_chicken: { plannedQuantity: 124.6, eatenQuantity: 40.2, lockQuantity: 40.2, eatenServings: 0.402, plannedServings: 1.246, remainingServings: 0.844, isCompleted: false, isLocked: true } };
    state.ingredients = [];

    UI.renderConsumptionCard();

    const plannedMatch = html.match(/class="col-planned"[\s\S]*?>([\s\S]*?)<\/td>/);
    const remainingMatch = html.match(/class="col-remaining"[\s\S]*?>([\s\S]*?)<\/td>/);

    const plannedText = plannedMatch ? plannedMatch[1].trim() : '';
    const remainingText = remainingMatch ? remainingMatch[1].trim() : '';

    assert.strictEqual(plannedText, '125 g', 'Planned 124.6g must round to whole number 125 g (no tenths)');
    assert.strictEqual(remainingText, '84 g', 'Remaining 84.4g must round to whole number 84 g (no tenths)');

    // Dynamic row update in updateConsumptionDisplay
    const remTdEl = { innerHTML: '' };
    const rowEl = {
      classList: { toggle: () => {} },
      querySelector: (sel) => (sel === '.col-remaining' ? remTdEl : null)
    };
    containerEl.querySelector = (sel) => (sel.includes('chicken') ? rowEl : null);

    state.eatenItems = { m1_chicken: { plannedQuantity: 124.6, eatenQuantity: 50, lockQuantity: 50, eatenServings: 0.5, plannedServings: 1.246, remainingServings: 0.746, isCompleted: false, isLocked: true } };
    UI.updateConsumptionDisplay(containerEl);
    assert.strictEqual(remTdEl.innerHTML, '75 g', 'Dynamic update rounds 74.6g to whole number 75 g');

    global.document.getElementById = origGetById;
    console.log('[CS-10] Consolidated Consumption Whole Number Rounding: PASSED');
  }

  // ── TEST 11: Deterministic Meal-Order Distribution Across Items ──
  {
    resetTestState();
    const mealResults = [
      {
        id: 'meal_breakfast',
        name: 'Breakfast',
        items: [
          { id: 'ing_chicken', foodDefinitionId: 'ing_chicken', mealId: 'meal_breakfast', name: 'Chicken', plannedQuantity: 100, quantity: 100 }
        ]
      },
      {
        id: 'meal_lunch',
        name: 'Lunch',
        items: [
          { id: 'ing_chicken', foodDefinitionId: 'ing_chicken', mealId: 'meal_lunch', name: 'Chicken', plannedQuantity: 150, quantity: 150 }
        ]
      },
      {
        id: 'meal_dinner',
        name: 'Dinner',
        items: [
          { id: 'ing_chicken', foodDefinitionId: 'ing_chicken', mealId: 'meal_dinner', name: 'Chicken', plannedQuantity: 100, quantity: 100 }
        ]
      }
    ];

    const eatenItems = {};
    // Distribute 180g of chicken across 100g Breakfast, 150g Lunch, 100g Dinner:
    // Breakfast gets 100g (full -> isEaten: true)
    // Lunch gets 80g (partial -> isEaten: false)
    // Dinner gets 0g (uneaten -> isEaten: false)
    distributeConsolidatedEaten('ing_chicken', 180, mealResults, eatenItems);

    assert.strictEqual(eatenItems['meal_breakfast_ing_chicken']?.eatenQuantity, 100);
    assert.strictEqual(eatenItems['meal_breakfast_ing_chicken']?.lockQuantity, 100);
    assert.strictEqual(eatenItems['meal_breakfast_ing_chicken']?.isLocked, true);
    assert.strictEqual(eatenItems['meal_breakfast_ing_chicken']?.isCompleted, true);
    assert.strictEqual(mealResults[0].items[0].isCompleted, true);
    assert.strictEqual(mealResults[0].items[0].eatenQuantity, 100);

    assert.strictEqual(eatenItems['meal_lunch_ing_chicken']?.eatenQuantity, 80);
    assert.strictEqual(eatenItems['meal_lunch_ing_chicken']?.lockQuantity, 80);
    assert.strictEqual(eatenItems['meal_lunch_ing_chicken']?.isLocked, true);
    assert.strictEqual(eatenItems['meal_lunch_ing_chicken']?.isCompleted, false);
    assert.strictEqual(mealResults[1].items[0].isCompleted, false);
    assert.strictEqual(mealResults[1].items[0].eatenQuantity, 80);

    assert.strictEqual(eatenItems['meal_dinner_ing_chicken'], undefined);
    assert.strictEqual(mealResults[2].items[0].isCompleted, false);
    assert.strictEqual(mealResults[2].items[0].eatenQuantity, 0);

    console.log('[CS-11] Deterministic Meal-Order Distribution Invariants: PASSED');
  }

  // ── TEST 12: Consolidated Eaten Derivation from Item Source of Truth ──
  {
    resetTestState();
    const mealResults = [
      {
        id: 'meal_1',
        items: [{ id: 'ing_chicken', foodDefinitionId: 'ing_chicken', mealId: 'meal_1', plannedQuantity: 100 }]
      },
      {
        id: 'meal_2',
        items: [{ id: 'ing_chicken', foodDefinitionId: 'ing_chicken', mealId: 'meal_2', plannedQuantity: 150 }]
      }
    ];
    const eatenItems = {
      'meal_1_ing_chicken': { eatenQuantity: 100, plannedQuantity: 100 },
      'meal_2_ing_chicken': { eatenQuantity: 50, plannedQuantity: 150 }
    };

    const totalEaten = getConsolidatedEaten('ing_chicken', eatenItems, mealResults);
    assert.strictEqual(totalEaten, 150, 'Consolidated total must be exactly 100 + 50 = 150');

    console.log('[CS-12] Consolidated Eaten Derivation: PASSED');
  }

  // ── TEST 13: Apply Consolidated to Ingredients via Solver Method ──
  {
    resetTestState();
    state.result = {
      mealResults: [
        {
          id: 'meal_b',
          name: 'Breakfast',
          items: [{ id: 'ing_rice', foodDefinitionId: 'ing_rice', mealId: 'meal_b', name: 'Rice', plannedQuantity: 120, quantity: 120, servings: 1.2 }]
        },
        {
          id: 'meal_d',
          name: 'Dinner',
          items: [{ id: 'ing_rice', foodDefinitionId: 'ing_rice', mealId: 'meal_d', name: 'Rice', plannedQuantity: 80, quantity: 80, servings: 0.8 }]
        }
      ]
    };
    state.eatenItems = {};

    applyConsolidatedToIngredients('ing_rice', 150);

    // Breakfast Rice: planned 120, allocated 120 -> isCompleted = true
    const bRice = state.result.mealResults[0].items[0];
    assert.strictEqual(bRice.isCompleted, true);
    assert.strictEqual(bRice.eatenQuantity, 120);

    // Dinner Rice: planned 80, allocated 30 -> isCompleted = false, isLocked = true, lockQuantity = 30
    const dRice = state.result.mealResults[1].items[0];
    assert.strictEqual(dRice.isCompleted, false);
    assert.strictEqual(dRice.isLocked, true);
    assert.strictEqual(dRice.lockQuantity, 30);
    assert.strictEqual(dRice.eatenQuantity, 30);

    // Consolidated aggregation reflects the 150g eaten
    const agg = aggregateIngredients(state.result, [], state.eatenItems, []);
    const riceAgg = agg.find(i => i.foodDefinitionId === 'ing_rice');
    assert.strictEqual(riceAgg.consolidatedEaten, 150);

    console.log('[CS-13] Optimization.applyConsolidatedToIngredients: PASSED');
  }

  // ── TEST 14: Nuclear Reset on unmarkAllIngredientsEaten ──
  {
    resetTestState();
    state.eatenItems = {
      'm1_ing_chicken': { plannedQuantity: 100, eatenQuantity: 100, lockQuantity: 100, isLocked: true, isCompleted: true }
    };
    state.result = {
      mealResults: [
        {
          id: 'm1',
          items: [{ id: 'ing_chicken', isCompleted: true, isLocked: true, lockQuantity: 100, eatenQuantity: 100 }]
        }
      ]
    };

    unmarkAllIngredientsEaten();

    assert.strictEqual(Object.keys(state.eatenItems).length, 0, 'eatenItems must be completely cleared');
    assert.strictEqual(state.result.mealResults[0].items[0].isCompleted, false);
    assert.strictEqual(state.result.mealResults[0].items[0].isLocked, false);
    assert.strictEqual(state.result.mealResults[0].items[0].lockQuantity, null);
    assert.strictEqual(state.result.mealResults[0].items[0].eatenQuantity, 0);

    console.log('[CS-14] Nuclear Reset on unmarkAllIngredientsEaten: PASSED');
  }

  // ── TEST 15: formatDailySummary includes Custom Foods in Copy Output ──
  {
    resetTestState();
    const result = {
      totals: { calories: 2000, protein: 140, carbs: 200, fat: 50 },
      deviations: { calories: 0, protein: 0, carbs: 0, fat: 0 },
      mealResults: [
        {
          id: 'meal_1',
          name: 'Breakfast',
          pct: 50,
          calories: 1000,
          targetCalories: 1000,
          protein: 70,
          carbs: 100,
          fat: 25,
          items: [
            { name: 'Oats', quantity: 80, unit: 'g', servings: 2 }
          ]
        }
      ]
    };

    const customFoods = [
      {
        id: 'cf_1',
        name: 'Protein Shake',
        meal: 'meal_1',
        amount: 1,
        unit: 'serving',
        calories: 180,
        protein: 30,
        carbs: 5,
        fat: 2
      },
      {
        id: 'cf_2',
        name: 'Apple',
        meal: null, // unassigned
        amount: 1,
        unit: 'whole',
        calories: 95,
        protein: 0,
        carbs: 25,
        fat: 0
      }
    ];

    const text = formatDailySummary(result, DEFAULT_TARGETS, customFoods);
    assert.ok(text.includes('Custom · Protein Shake — 1 serving'), 'Assigned custom food must appear in meal section');
    assert.ok(text.includes('CUSTOM FOODS (UNASSIGNED)'), 'Unassigned section header must appear');
    assert.ok(text.includes('Custom · Apple — 1 whole'), 'Unassigned custom food must appear in unassigned section');

    console.log('[CS-15] formatDailySummary Includes Custom Foods: PASSED');
  }

  // ── TEST 16: Custom Foods Default Consumption Accounting & Exact Macro Invariants ──
  {
    resetTestState();
    const customFoods = [
      {
        id: 'cf_shake',
        name: 'Protein Shake',
        amount: 1,
        unit: 'bottle',
        calories: 200,
        protein: 30,
        carbs: 10,
        fat: 4
      }
    ];

    const agg = aggregateIngredients(null, customFoods, {}, []);
    const res = calculateConsumption(agg, {});

    assert.strictEqual(res.items.length, 1);
    const item = res.items[0];
    assert.strictEqual(item.plannedAmount, 1);
    assert.strictEqual(item.eatenAmount, 1, 'Default custom food must be fully accounted as eaten');
    assert.strictEqual(item.remainingAmount, 0, 'Remaining amount must be 0 for default custom food');

    // Numerical macro assertions on eatenTotals
    assert.strictEqual(res.eatenTotals.calories, 200, 'eatenTotals.calories must include custom food');
    assert.strictEqual(res.eatenTotals.protein, 30, 'eatenTotals.protein must include custom food');
    assert.strictEqual(res.eatenTotals.carbs, 10, 'eatenTotals.carbs must include custom food');
    assert.strictEqual(res.eatenTotals.fat, 4, 'eatenTotals.fat must include custom food');

    // Numerical macro assertions on remainingTotals
    assert.strictEqual(res.remainingTotals.calories, 0, 'remainingTotals.calories must be 0 when custom food is eaten');
    assert.strictEqual(res.remainingTotals.protein, 0, 'remainingTotals.protein must be 0 when custom food is eaten');
    assert.strictEqual(res.remainingTotals.carbs, 0, 'remainingTotals.carbs must be 0 when custom food is eaten');
    assert.strictEqual(res.remainingTotals.fat, 0, 'remainingTotals.fat must be 0 when custom food is eaten');

    // Subcase: explicit isCompleted === false
    const uneatenCustom = [
      {
        id: 'cf_shake',
        name: 'Protein Shake',
        amount: 1,
        unit: 'bottle',
        calories: 200,
        protein: 30,
        carbs: 10,
        fat: 4,
        isCompleted: false
      }
    ];
    const aggUneaten = aggregateIngredients(null, uneatenCustom, {}, []);
    const resUneaten = calculateConsumption(aggUneaten);
    const itemUneaten = resUneaten.items[0];
    assert.strictEqual(itemUneaten.eatenAmount, 0, 'isCompleted: false custom food must have eatenAmount 0');
    assert.strictEqual(itemUneaten.remainingAmount, 1, 'isCompleted: false custom food must have remainingAmount 1');
    assert.strictEqual(resUneaten.eatenTotals.calories, 0);
    assert.strictEqual(resUneaten.remainingTotals.calories, 200);

    console.log('[CS-16] Custom Foods Default Consumption & Exact Macro Invariants: PASSED');
  }

  // ── TEST 17: Custom Foods Partial Consumption & Precedence Matrix ──
  {
    resetTestState();
    // Case 1: Partial consumption via explicit eatenQuantity
    const partialCustom = [
      {
        id: 'cf_bar',
        name: 'Protein Bar',
        amount: 2,
        unit: 'bars',
        calories: 400,
        protein: 40,
        carbs: 30,
        fat: 10,
        eatenQuantity: 1
      }
    ];
    const aggPartial = aggregateIngredients(null, partialCustom, {}, []);
    const resPartial = calculateConsumption(aggPartial, {});
    const itemPartial = resPartial.items[0];

    assert.strictEqual(itemPartial.plannedAmount, 2);
    assert.strictEqual(itemPartial.eatenAmount, 1, 'Partial custom food eaten amount must be 1');
    assert.strictEqual(itemPartial.remainingAmount, 1, 'Partial custom food remaining amount must be 1');
    assert.strictEqual(resPartial.eatenTotals.calories, 200, 'eatenTotals must reflect 1 bar (200 kcal)');
    assert.strictEqual(resPartial.remainingTotals.calories, 200, 'remainingTotals must reflect remaining 1 bar (200 kcal)');
    assert.strictEqual(resPartial.eatenTotals.protein, 20);
    assert.strictEqual(resPartial.remainingTotals.protein, 20);

    // Case 2: No ateSoFar override — consolidatedEaten is always the single source of truth
    const resNoOverride = calculateConsumption(aggPartial, { cf_bar: 1.5 });
    const itemNoOverride = resNoOverride.items[0];
    assert.strictEqual(itemNoOverride.eatenAmount, 1, 'Extra override arg must be ignored; consolidatedEaten wins');
    assert.strictEqual(itemNoOverride.remainingAmount, 1, 'remainingAmount must stay 2 - 1 = 1');
    assert.strictEqual(resNoOverride.eatenTotals.calories, 200);
    assert.strictEqual(resNoOverride.remainingTotals.calories, 200);

    console.log('[CS-17] Custom Foods Partial Consumption & Precedence Matrix: PASSED');
  }

  // ── TEST 18: Consolidated Consumption Table HTML Rendering for Custom Foods ──
  {
    resetTestState();
    let html = '';
    const containerEl = {
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; },
      classList: { add: () => {}, remove: () => {} },
      querySelector: () => null,
      querySelectorAll: () => []
    };

    if (typeof global.document === 'undefined') {
      global.document = {
        createElement: (tag) => ({ tag, textContent: '', set innerHTML(v) {}, get innerHTML() { return this.textContent; } }),
        getElementById: () => null
      };
    }

    const origGetById = global.document.getElementById;
    global.document.getElementById = (id) => (id === 'consumption-container' ? containerEl : null);

    state.result = {
      mealResults: [{
        id: 'meal_breakfast',
        name: 'Breakfast',
        items: []
      }]
    };
    state.customFoods = [
      {
        id: 'cf_apple',
        name: 'Apple',
        amount: 1,
        unit: 'whole',
        calories: 95,
        protein: 0.5,
        carbs: 25,
        fat: 0.3
      }
    ];
    state.ateSoFar = {};

    UI.renderConsumptionCard();

    assert.ok(html.includes('Apple'), 'Custom food name must be present in table');
    assert.ok(html.includes('CUSTOM'), 'Custom badge must be present');
    assert.ok(html.includes('remaining-zero-badge'), 'Remaining 0 badge must be rendered for eaten custom food');
    assert.ok(html.includes('0 whole'), 'Remaining 0 text must be rendered');
    assert.ok(html.includes('is-completed'), 'Row must have is-completed class');

    global.document.getElementById = origGetById;
    console.log('[CS-18] Consolidated Consumption Table HTML Rendering: PASSED');
  }

  // ── TEST 19: Meal Cards Render Invariant (Meal COPY Removed, Summary COPY Kept) ──
  {
    resetTestState();
    let cardsHtml = '';
    const cardsEl = {
      get innerHTML() { return cardsHtml; },
      set innerHTML(v) { cardsHtml = v; },
      querySelectorAll: () => []
    };

    if (typeof global.document === 'undefined') {
      global.document = {
        createElement: (tag) => ({ tag, textContent: '', set innerHTML(v) {}, get innerHTML() { return this.textContent; } }),
        getElementById: () => null
      };
    }

    const origGetById = global.document.getElementById;
    global.document.getElementById = (id) => {
      if (id === 'results-cards') return cardsEl;
      if (id === 'results-section') return { classList: { remove: () => {}, add: () => {} } };
      if (id === 'results-objective') return { textContent: '' };
      if (id === 'results-target-calories') return { textContent: '' };
      if (id === 'results-actual-calories') return { textContent: '' };
      if (id === 'results-cal-diff') return { textContent: '', classList: { add: () => {}, remove: () => {} } };
      if (id === 'consumption-container') return { classList: { add: () => {}, remove: () => {} } };
      if (id === 'copy-summary-btn') return { addEventListener: () => {} };
      return null;
    };

    state.result = {
      feasible: true,
      totals: { calories: 2000, protein: 150, carbs: 200, fat: 50 },
      deviations: { calories: { absolute: 0, percentage: 0 }, protein: { absolute: 0, percentage: 0 }, carbs: { absolute: 0, percentage: 0 }, fat: { absolute: 0, percentage: 0 } },
      mealResults: [{
        id: 'meal_breakfast',
        name: 'Breakfast',
        pct: 40,
        calories: 800,
        targetCalories: 800,
        protein: 60,
        carbs: 80,
        fat: 20,
        items: []
      }]
    };

    UI.renderResults({ scroll: false });

    assert.ok(!cardsHtml.includes('btn-copy-meal'), 'Rendered meal card must NOT contain .btn-copy-meal');
    assert.ok(!cardsHtml.includes('title="Copy this meal"'), 'Rendered meal card must NOT contain Copy this meal');

    global.document.getElementById = origGetById;
    console.log('[CS-19] Meal Cards Render Invariant: PASSED');
  }

  // ── TEST CS-20: Cumulative Consumption Accounting for Partially Eaten Measured Ingredients ──
  {
    resetTestState();
    const chickenDef = state.ingredients.find(i => i.id === 'ing_chicken');
    assert.ok(chickenDef, 'Chicken definition must exist');

    // 1. Create a measured custom food from Chicken: 100 g logged
    const created = createCustomFoodFromIngredient(chickenDef.id, 100, 'g', state);
    assert.strictEqual(created.errors.length, 0, 'No errors creating measured custom food');
    const foodEntry = created.entry;
    assert.strictEqual(foodEntry.amountLogged, 100, 'Initial amountLogged is 100 g');
    assert.strictEqual(foodEntry.amountEaten, 100, 'Initial amountEaten is 100 g');
    assert.strictEqual(foodEntry.amountRemaining, 0, 'Initial amountRemaining is 0 g');

    // 2. Record partial consumption: 40 g eaten out of 100 g
    const resPartial = recordPartialConsumption(foodEntry.id, 40, state);
    assert.strictEqual(resPartial.errors.length, 0, 'No errors recording partial consumption');
    assert.strictEqual(foodEntry.amountLogged, 100, 'Logged remains 100 g');
    assert.strictEqual(foodEntry.amountEaten, 40, 'amountEaten is 40 g');
    assert.strictEqual(foodEntry.amountRemaining, 60, 'amountRemaining is 60 g');
    assert.strictEqual(foodEntry.eatenQuantity, 40, 'eatenQuantity matches 40 g');
    assert.strictEqual(foodEntry.isCompleted, false, 'isCompleted is false for partial');

    // Check consolidated consumption aggregation
    const aggPartial = aggregateIngredients(state.result?.mealResults || [], state.customFoods);
    const chickenAgg = aggPartial.find(i => i.name === 'Chicken' || i.foodDefinitionId === chickenDef.id);
    assert.ok(chickenAgg, 'Chicken aggregated entry must exist');
    assert.strictEqual(chickenAgg.plannedAmount, 100, 'Planned amount is 100 g');
    assert.strictEqual(chickenAgg.consolidatedEaten, 40, 'Consolidated eaten is 40 g');

    const consPartial = calculateConsumption(aggPartial);
    const consItem = consPartial.items.find(i => i.name === 'Chicken' || i.foodDefinitionId === chickenDef.id);
    assert.ok(consItem, 'Chicken consumption item must exist');
    assert.strictEqual(consItem.plannedAmount, 100, 'Planned quantity is 100 g');
    assert.strictEqual(consItem.eatenAmount, 40, 'Eaten quantity is 40 g');
    assert.strictEqual(consItem.remainingAmount, 60, 'Remaining quantity is 60 g');

    // Nutrition check: 100g Chicken = 165 kcal. 40g eaten = 66 kcal, 60g remaining = 99 kcal
    assert.strictEqual(Math.round(consItem.eatenMacros.calories), 66, 'Eaten calories is 66 kcal');
    assert.strictEqual(Math.round(consItem.remainingMacros.calories), 99, 'Remaining calories is 99 kcal');
    assert.strictEqual(Math.round(consPartial.eatenTotals.calories), 66, 'Consolidated eaten calories is 66 kcal');

    // 3. Cumulative update: Update 40 g eaten to 70 g eaten (must replace cumulative, NOT add to 110 g)
    const resUpdate = recordPartialConsumption(foodEntry.id, 70, state);
    assert.strictEqual(resUpdate.errors.length, 0, 'No errors on update');
    assert.strictEqual(foodEntry.amountLogged, 100, 'Logged remains 100 g');
    assert.strictEqual(foodEntry.amountEaten, 70, 'amountEaten replaces cumulative to 70 g');
    assert.strictEqual(foodEntry.amountRemaining, 30, 'amountRemaining is 30 g');
    assert.strictEqual(foodEntry.eatenQuantity, 70, 'eatenQuantity is 70 g (not 110 g)');
    assert.strictEqual(foodEntry.isCompleted, false, 'isCompleted is false');

    const aggUpdated = aggregateIngredients(state.result?.mealResults || [], state.customFoods);
    const chickenAgg2 = aggUpdated.find(i => i.name === 'Chicken' || i.foodDefinitionId === chickenDef.id);
    assert.strictEqual(chickenAgg2.plannedAmount, 100, 'Planned amount remains 100 g');
    assert.strictEqual(chickenAgg2.consolidatedEaten, 70, 'Consolidated eaten is 70 g (not 110 g)');

    const consUpdated = calculateConsumption(aggUpdated);
    const consItem2 = consUpdated.items.find(i => i.name === 'Chicken' || i.foodDefinitionId === chickenDef.id);
    assert.strictEqual(consItem2.eatenAmount, 70, 'Eaten quantity is 70 g');
    assert.strictEqual(consItem2.remainingAmount, 30, 'Remaining quantity is 30 g');

    // 4. Repeated update: Setting 70 g again is idempotent
    recordPartialConsumption(foodEntry.id, 70, state);
    assert.strictEqual(foodEntry.amountEaten, 70, 'Repeated update leaves eaten at 70 g');
    assert.strictEqual(foodEntry.amountRemaining, 30, 'Repeated update leaves remaining at 30 g');

    // 5. Complete consumption: 100 g eaten
    recordPartialConsumption(foodEntry.id, 100, state);
    assert.strictEqual(foodEntry.amountEaten, 100, 'amountEaten is 100 g');
    assert.strictEqual(foodEntry.amountRemaining, 0, 'amountRemaining is 0 g');
    assert.strictEqual(foodEntry.isCompleted, true, 'isCompleted becomes true');

    const aggFull = aggregateIngredients(state.result?.mealResults || [], state.customFoods);
    const consFull = calculateConsumption(aggFull);
    const consItem3 = consFull.items.find(i => i.name === 'Chicken' || i.foodDefinitionId === chickenDef.id);
    assert.strictEqual(consItem3.eatenAmount, 100, 'Full eaten quantity is 100 g');
    assert.strictEqual(consItem3.remainingAmount, 0, 'Full remaining quantity is 0 g');
    assert.strictEqual(Math.round(consItem3.eatenMacros.calories), 165, 'Full eaten calories is 165 kcal');
    assert.strictEqual(Math.round(consItem3.remainingMacros.calories), 0, 'Full remaining calories is 0 kcal');

    console.log('[CS-20] Cumulative Consumption Accounting for Partially Eaten Measured Ingredients: PASSED');
  }

  // ── TEST CS-21: DRANK vs EATEN Labels Based on Ingredient Unit (mL vs g) ──
  {
    resetTestState();

    // Helper assertions
    assert.strictEqual(isLiquidUnit('mL'), true);
    assert.strictEqual(isLiquidUnit('ml'), true);
    assert.strictEqual(isLiquidUnit(' mL '), true);
    assert.strictEqual(isLiquidUnit('g'), false);
    assert.strictEqual(isLiquidUnit('serving'), false);
    assert.strictEqual(isLiquidUnit(''), false);
    assert.strictEqual(isLiquidUnit(null), false);

    assert.strictEqual(getConsumptionLabels('mL').badge, 'DRANK');
    assert.strictEqual(getConsumptionLabels('ml').badge, 'DRANK');
    assert.strictEqual(getConsumptionLabels('g').badge, 'EATEN');
    assert.strictEqual(getConsumptionLabels('serving').badge, 'EATEN');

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
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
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
    [
      'results-section',
      'uneaten-all-btn',
      'custom-food-infeasible-notice',
      'meal-result-cards',
      'unassigned-custom-cards',
      'consumption-container',
      'daily-summary',
      'approx-notice',
      'solver-debug-container'
    ].forEach(makeEl);

    global.document = {
      getElementById: (id) => domMap.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({
        _t: '',
        set textContent(v) { this._t = v; },
        get innerHTML() {
          return String(this._t)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        }
      })
    };

    try {
      state.customFoods = [];
      state.eatenItems = {};
      state.ateSoFar = {};
      state.meals = [{ id: 'meal_breakfast', name: 'Breakfast', pct: 100 }];
      state.result = {
        feasible: true,
        totals: { calories: 500, protein: 40, carbs: 50, fat: 15 },
        deviations: {
          calories: { absolute: 0, percentage: 0 },
          protein: { absolute: 0, percentage: 0 },
          carbs: { absolute: 0, percentage: 0 },
          fat: { absolute: 0, percentage: 0 }
        },
        mealResults: [
          {
            id: 'meal_breakfast',
            name: 'Breakfast',
            pct: 100,
            calories: 500,
            targetCalories: 500,
            protein: 40,
            carbs: 50,
            fat: 15,
            items: [
              {
                id: 'ing_milk',
                name: 'Whole Milk',
                unit: 'mL',
                quantity: 240,
                plannedQuantity: 240,
                eatenQuantity: 240,
                isCompleted: true,
                isActual: false,
                servings: 1
              },
              {
                id: 'ing_chicken',
                name: 'Chicken',
                unit: 'g',
                quantity: 100,
                plannedQuantity: 100,
                eatenQuantity: 100,
                isCompleted: true,
                isActual: false,
                servings: 1
              },
              {
                id: 'ing_coffee',
                name: 'Iced Coffee',
                unit: 'mL',
                quantity: 240,
                plannedQuantity: 240,
                eatenQuantity: 120,
                isCompleted: false,
                isActual: false,
                servings: 1
              },
              {
                id: 'ing_rice',
                name: 'Rice',
                unit: 'g',
                quantity: 100,
                plannedQuantity: 100,
                eatenQuantity: 50,
                isCompleted: false,
                isActual: false,
                servings: 1
              },
              {
                id: 'ing_oatmilk',
                name: 'Oat Milk',
                unit: 'mL',
                quantity: 200,
                plannedQuantity: 200,
                eatenQuantity: 0,
                isCompleted: false,
                isActual: false,
                servings: 1
              },
              {
                id: 'ing_yuca',
                name: 'Yuca',
                unit: 'g',
                quantity: 103,
                plannedQuantity: 103,
                eatenQuantity: 0,
                isCompleted: false,
                isActual: false,
                servings: 1
              }
            ]
          }
        ]
      };

      UI.renderResults({ scroll: false });
      const cardsHtml = domMap.get('meal-result-cards').innerHTML;

      // Full mL item -> DRANK badge, Drank aria-label
      const milkRowStart = cardsHtml.indexOf('data-ing-id="ing_milk"');
      const chickenRowStart = cardsHtml.indexOf('data-ing-id="ing_chicken"');
      const coffeeRowStart = cardsHtml.indexOf('data-ing-id="ing_coffee"');
      const riceRowStart = cardsHtml.indexOf('data-ing-id="ing_rice"');
      const oatMilkRowStart = cardsHtml.indexOf('data-ing-id="ing_oatmilk"');
      const yucaRowStart = cardsHtml.indexOf('data-ing-id="ing_yuca"');

      assert.ok(milkRowStart !== -1 && chickenRowStart !== -1 && coffeeRowStart !== -1 && riceRowStart !== -1 && oatMilkRowStart !== -1 && yucaRowStart !== -1);

      const milkRow = cardsHtml.slice(milkRowStart, chickenRowStart);
      const chickenRow = cardsHtml.slice(chickenRowStart, coffeeRowStart);
      const coffeeRow = cardsHtml.slice(coffeeRowStart, riceRowStart);
      const riceRow = cardsHtml.slice(riceRowStart, oatMilkRowStart);
      const oatMilkRow = cardsHtml.slice(oatMilkRowStart, yucaRowStart);
      const yucaRow = cardsHtml.slice(yucaRowStart);

      assert.ok(milkRow.includes('<span class="eaten-badge">DRANK</span>'), 'mL item must render DRANK badge');
      assert.ok(!milkRow.includes('>EATEN<'), 'mL item must not render EATEN badge');
      assert.ok(milkRow.includes('aria-label="Drank: Whole Milk in Breakfast"'), 'mL item must use Drank aria-label');

      assert.ok(chickenRow.includes('<span class="eaten-badge">EATEN</span>'), 'g item must render EATEN badge');
      assert.ok(!chickenRow.includes('>DRANK<'), 'g item must not render DRANK badge');
      assert.ok(chickenRow.includes('aria-label="Eaten: Chicken in Breakfast"'), 'g item must use Eaten aria-label');

      assert.ok(coffeeRow.includes('120 / 240 mL drank'), 'Partial mL item must say drank');
      assert.ok(coffeeRow.includes('aria-label="Partially drank: 120/240: Iced Coffee in Breakfast"'));

      assert.ok(riceRow.includes('50 / 100 g eaten'), 'Partial g item must say eaten');
      assert.ok(riceRow.includes('aria-label="Partially eaten: 50/100: Rice in Breakfast"'));

      assert.ok(oatMilkRow.includes('aria-label="Hold to mark drank: Oat Milk in Breakfast"'));
      assert.ok(yucaRow.includes('aria-label="Hold to mark eaten: Yuca in Breakfast"'));
    } finally {
      global.document = prevDoc;
    }

    console.log('[CS-21] DRANK vs EATEN Unit Badge & Label Rendering: PASSED');
  }

  resetTestState();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runConsumptionTestSuite();
}


