// ══════════════════════════════════════════════════════════════════
// SNAPSHOT ↔ CONSOLIDATED CONSUMPTION RECONCILIATION TESTS
// ══════════════════════════════════════════════════════════════════
// Verifies the central invariant across all 7 tracked nutrients:
//   Snapshot totals === Consolidated Consumption eatenTotals
// and tests partial consumption, re-optimization, unplanned items,
// custom food scaling/exclusion, double-counting guards, density
// precedence, legacy fallbacks, snapshot immutability, and badge UI.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load vendor LP/MILP solver into global scope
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

import { state } from '../src/core/state.js';
import { Optimization } from '../src/solver/solver.js';
import { unmarkAllIngredientsEaten, applyConsolidatedToIngredients } from '../src/core/consumptionActions.js';
import {
  aggregateIngredients,
  calculateConsumption,
  distributeConsolidatedEaten
} from '../src/core/consumption.js';
import {
  resolveMealItemConsumedQuantity,
  resolveCustomFoodConsumedQuantity
} from '../src/core/consumptionLock.js';
import {
  addCustomFood,
  updateCustomFood,
  recordPartialConsumption,
  summarizeCustomFoodTotals,
  aggregateCustomFoods,
  countConsumedCustomFoods
} from '../src/core/customFoods.js';
import {
  createIntakeSnapshot,
  recordIntakeSnapshot,
  compareSnapshotToLiveConsumption
} from '../src/core/history.js';
import { getLocalDateString } from '../src/core/stats.js';
import { UI } from '../src/ui/render.js';

const ALL_7 = ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sodium', 'potassium'];

function assertApprox(actual, expected, tol, label) {
  if (expected === null) {
    assert.strictEqual(actual, null, `${label}: expected null, got ${actual}`);
    return;
  }
  assert.equal(typeof actual, 'number', `${label}: expected number, got ${actual}`);
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`
  );
}

function assertSnapshotMatchesConsumption(snap, consumption, tol = 0.05) {
  ALL_7.forEach(k => {
    assertApprox(snap.totals[k], consumption.eatenTotals[k], tol, `nutrient ${k}`);
    assert.strictEqual(
      Boolean(snap.totals[`${k}Unknown`]),
      Boolean(consumption.eatenTotals[`${k}Unknown`]),
      `unknown flag for ${k}`
    );
  });
}

function makeChicken() {
  return {
    id: 'ing_chicken',
    name: 'Chicken Breast',
    servingSize: 100,
    unit: 'g',
    calories: 165,
    protein: 31,
    carbs: 0,
    fat: 3.6,
    fiber: 0,
    sodium: 74,
    potassium: 256,
    minServings: 0,
    maxServings: 6,
    quantityMode: 'continuous',
    availability: 'normal',
    preference: 'neutral'
  };
}

function makeOats() {
  return {
    id: 'ing_oats',
    name: 'Rolled Oats',
    servingSize: 40,
    unit: 'g',
    calories: 150,
    protein: 5,
    carbs: 27,
    fat: 3,
    fiber: 4,
    sodium: 2,
    potassium: 164,
    minServings: 0,
    maxServings: 6,
    quantityMode: 'continuous',
    availability: 'normal',
    preference: 'neutral'
  };
}

function makeRice() {
  return {
    id: 'ing_rice',
    name: 'Jasmine Rice',
    servingSize: 100,
    unit: 'g',
    calories: 130,
    protein: 2.7,
    carbs: 28,
    fat: 0.3,
    fiber: 0.4,
    sodium: 1,
    potassium: 35,
    minServings: 0,
    maxServings: 6,
    quantityMode: 'continuous',
    availability: 'normal',
    preference: 'neutral'
  };
}

function makeItem(mealId, mealName, mealIdx, ing, qty) {
  const s = qty / ing.servingSize;
  return {
    id: ing.id,
    foodDefinitionId: ing.id,
    mealId,
    mealName,
    mealIdx,
    name: ing.name,
    quantity: qty,
    displayQuantity: qty,
    plannedQuantity: qty,
    actualQuantity: null,
    isActual: false,
    isLocked: false,
    lockQuantity: null,
    isCompleted: false,
    unit: ing.unit,
    servings: s,
    servingSize: ing.servingSize,
    calories: s * ing.calories,
    protein: s * ing.protein,
    carbs: s * ing.carbs,
    fat: s * ing.fat,
    fiber: s * ing.fiber,
    sodium: s * ing.sodium,
    potassium: s * ing.potassium,
    caloriesPerServing: ing.calories,
    proteinPerServing: ing.protein,
    carbsPerServing: ing.carbs,
    fatPerServing: ing.fat,
    fiberPerServing: ing.fiber,
    sodiumPerServing: ing.sodium,
    potassiumPerServing: ing.potassium
  };
}

function resetFixture() {
  global.localStorage.clear();
  const chk = makeChicken();
  const oats = makeOats();
  const rice = makeRice();
  state.ingredients = [chk, oats, rice];
  state.meals = [
    { id: 'meal_b', name: 'Breakfast', pct: 50 },
    { id: 'meal_l', name: 'Lunch', pct: 50 }
  ];
  state.customFoods = [];
  state.eatenItems = {};
  state.actuals = {};
  state.intakeHistory = {};
  state.targets = {
    calories: 1746,
    protein: 140,
    carbs: 180,
    fat: 40,
    fiber: null,
    sodium: null,
    potassium: null
  };
  state.targetModes = {};
  state.result = {
    mealResults: [
      {
        id: 'meal_b',
        name: 'Breakfast',
        items: [makeItem('meal_b', 'Breakfast', 0, oats, 80), makeItem('meal_b', 'Breakfast', 0, chk, 100)]
      },
      {
        id: 'meal_l',
        name: 'Lunch',
        items: [makeItem('meal_l', 'Lunch', 1, chk, 200), makeItem('meal_l', 'Lunch', 1, rice, 200)]
      }
    ],
    totals: { calories: 0, protein: 0, carbs: 0, fat: 0 }
  };
  return { chk, oats, rice };
}

test('1. Fully consumed items across meals: per-instance count and exact 7-nutrient match', () => {
  resetFixture();
  // Mark both Chicken instances (Breakfast 100g + Lunch 200g) and Breakfast Oats (80g) fully eaten
  distributeConsolidatedEaten('ing_oats', 80, state.result.mealResults, state.eatenItems);
  distributeConsolidatedEaten('ing_chicken', 300, state.result.mealResults, state.eatenItems);

  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T18:00:00Z');

  // Consolidated groups Chicken into 1 row, snapshot preserves 2 separate meal instances + Oats = 3
  assert.strictEqual(snap.eatenItemCount, 3);
  assert.strictEqual(snap.items.length, 3);
  assert.ok(snap.items.every(it => it.isCompleted === true));
  assertSnapshotMatchesConsumption(snap, cons);
});

test('2. Partially consumed item (not re-optimized) scales all 7 nutrients by eatenQuantity, not plannedQuantity', () => {
  resetFixture();
  // Eat only 80g of 200g Lunch Chicken (Breakfast Chicken 100g untouched -> distribute to Breakfast first: 100g full + 80g partial in Lunch)
  distributeConsolidatedEaten('ing_chicken', 180, state.result.mealResults, state.eatenItems);

  const lunchChk = state.result.mealResults[1].items[0];
  assert.strictEqual(lunchChk.isCompleted, false);
  assert.strictEqual(lunchChk.eatenQuantity, 80);
  assert.strictEqual(lunchChk.plannedQuantity, 200);

  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T18:00:00Z');

  assert.strictEqual(snap.eatenItemCount, 2, 'Both full Breakfast Chicken and partial Lunch Chicken must be included');
  const snapLunchChk = snap.items.find(i => i.mealId === 'meal_l' && i.ingredientId === 'ing_chicken');
  assert.ok(snapLunchChk, 'Partial Lunch Chicken must appear in snapshot');
  assert.strictEqual(snapLunchChk.quantity, 80);
  assert.strictEqual(snapLunchChk.plannedQuantity, 200);
  assert.strictEqual(snapLunchChk.isCompleted, false);
  assertApprox(snapLunchChk.nutrients.calories, 0.8 * 165, 0.01, 'partial kcal');
  assertApprox(snapLunchChk.nutrients.protein, 0.8 * 31, 0.01, 'partial protein');
  assertApprox(snapLunchChk.nutrients.sodium, 0.8 * 74, 0.01, 'partial sodium');
  assertApprox(snapLunchChk.nutrients.potassium, 0.8 * 256, 0.01, 'partial potassium');
  assertSnapshotMatchesConsumption(snap, cons);
});

test('3. Partially consumed item followed by re-optimization remains represented and matches ~1740 vs 1746 kcal', () => {
  global.localStorage.clear();
  const chk = makeChicken();
  const oats = makeOats();
  const rice = makeRice();
  state.ingredients = [chk, oats, rice];
  state.meals = [{ id: 'plan', name: 'Daily Plan', pct: 100 }];
  state.customFoods = [];
  state.eatenItems = {};
  state.actuals = {};
  state.targets = {
    calories: 1746,
    protein: 140,
    carbs: 180,
    fat: 40,
    fiber: null,
    sodium: null,
    potassium: null
  };
  state.targetModes = {};

  // Initial solve
  const initial = Optimization.solve({ preserveActuals: false });
  assert.ok(initial.result, 'Initial solve must succeed');

  const firstItem = initial.result.mealResults[0].items.find(i => i.quantity > 10);
  assert.ok(firstItem, 'Need a planned item > 10g');
  const plannedBefore = firstItem.quantity;
  const partialQty = Math.round((plannedBefore * 0.4) * 100) / 100;

  // Record partial consumption on the planned item (leaves isCompleted === false)
  distributeConsolidatedEaten(firstItem.foodDefinitionId, partialQty, state.result.mealResults, state.eatenItems);
  assert.strictEqual(state.eatenItems[`plan_${firstItem.id}`].isCompleted, false);

  // Re-optimize with partial consumption locked
  const reopt = Optimization.solve({ preserveActuals: false });
  assert.ok(reopt.result, 'Re-optimization must succeed');

  const reoptItem = reopt.result.mealResults[0].items.find(i => i.id === firstItem.id);
  assert.ok(reoptItem, 'Locked partial item must remain in re-optimized result');
  assert.strictEqual(reoptItem.isLocked, true);
  assert.strictEqual(reoptItem.isCompleted, false, 'isCompleted stays false because eaten < original plannedQuantity');
  assertApprox(reoptItem.quantity, partialQty, 0.01, 'reoptimized quantity equals locked eaten quantity');

  // Snapshot MUST include the re-optimized partial item and match Consolidated Consumption across all 7 nutrients
  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');

  assert.strictEqual(snap.eatenItemCount, 1);
  assert.strictEqual(snap.items[0].ingredientId, firstItem.id);
  assert.strictEqual(snap.items[0].isCompleted, false);
  assertApprox(snap.items[0].quantity, partialQty, 0.01, 'snapshot quantity matches locked partial quantity');
  assertSnapshotMatchesConsumption(snap, cons);
});

test('4. Unplanned eaten items: standalone and when same food is planned in another meal', () => {
  const { chk } = resetFixture();
  // Remove Breakfast Chicken from plan, keep Lunch Chicken planned (200g, eat 60g)
  state.result.mealResults[0].items = state.result.mealResults[0].items.filter(i => i.id !== 'ing_chicken');
  state.eatenItems = {
    meal_l_ing_chicken: { plannedQuantity: 200, eatenQuantity: 60, lockQuantity: 60, isLocked: true, isCompleted: false },
    meal_b_ing_chicken: { plannedQuantity: 0, eatenQuantity: 50, lockQuantity: 50, isLocked: true, isCompleted: true },
    meal_snack_ing_oats: { plannedQuantity: 0, eatenQuantity: 40, lockQuantity: 40, isLocked: true, isCompleted: true }
  };

  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');

  // Lunch Chicken (60g) + unplanned Breakfast Chicken (50g) + unplanned Oats (40g) = 3 instances
  assert.strictEqual(snap.eatenItemCount, 3);
  const chkGroup = agg.find(g => g.foodDefinitionId === chk.id);
  assertApprox(chkGroup.consolidatedEaten, 110, 0.01, 'Chicken consolidated eaten includes unplanned Breakfast 50g + Lunch 60g');
  assertSnapshotMatchesConsumption(snap, cons);
});

test('5. Custom foods: scaled partial consumption, zero-eaten exclusion, and unknown nutrient preservation', () => {
  resetFixture();

  const cfFull = addCustomFood({
    name: 'Protein Bar',
    amount: 100,
    unit: 'g',
    calories: 250,
    protein: 20,
    carbs: 25,
    fat: 8,
    fiber: 6,
    sodium: 200,
    potassium: 150,
    meal: 'meal_b'
  }).entry;
  recordPartialConsumption(cfFull.id, 40, state); // 40% eaten

  const cfZero = addCustomFood({
    name: 'Uneaten Cookie',
    amount: 50,
    unit: 'g',
    calories: 220,
    protein: 3,
    carbs: 30,
    fat: 10,
    fiber: 1,
    sodium: 120,
    potassium: 40,
    meal: 'meal_l'
  }).entry;
  recordPartialConsumption(cfZero.id, 0, state); // 0% eaten -> excluded from snapshot

  addCustomFood({
    name: 'Mystery Broth',
    amount: 1,
    unit: 'bowl',
    calories: 80,
    protein: 5,
    carbs: 6,
    fat: 2,
    fiber: null,
    sodium: 500,
    potassium: null,
    meal: null
  });

  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');

  // Only Protein Bar (40%) and Mystery Broth (100%); Uneaten Cookie excluded
  assert.strictEqual(snap.eatenItemCount, 2);
  assert.ok(!snap.items.some(i => i.ingredientName === 'Uneaten Cookie'));

  const barSnap = snap.items.find(i => i.ingredientName === 'Protein Bar');
  assert.strictEqual(barSnap.isCompleted, false);
  assertApprox(barSnap.nutrients.calories, 100, 0.01, '40% of 250 kcal');
  assertApprox(barSnap.nutrients.fiber, 2.4, 0.01, '40% of 6g fiber');
  assertApprox(barSnap.nutrients.sodium, 80, 0.01, '40% of 200mg sodium');
  assertApprox(barSnap.nutrients.potassium, 60, 0.01, '40% of 150mg potassium');

  assertSnapshotMatchesConsumption(snap, cons);
  assert.strictEqual(snap.totals.fiberUnknown, true);
  assert.strictEqual(snap.totals.potassiumUnknown, true);
  assert.strictEqual(snap.totals.sodiumUnknown, false);
});

test('6. Double-counting guards: same-meal custom food & applyConsolidatedToIngredients', () => {
  resetFixture();
  // Remove second Chicken instance to keep math crystal clear: Lunch Chicken = 200g planned
  state.result.mealResults[0].items = state.result.mealResults[0].items.filter(i => i.id !== 'ing_chicken');

  const cfChk = addCustomFood({
    name: 'Chicken Breast',
    foodDefId: 'ing_chicken',
    foodDefinitionId: 'ing_chicken',
    amount: 50,
    unit: 'g',
    servingSize: 100,
    calories: 82.5,
    protein: 15.5,
    carbs: 0,
    fat: 1.8,
    fiber: 0,
    sodium: 37,
    potassium: 128,
    meal: 'meal_l'
  }).entry;
  recordPartialConsumption(cfChk.id, 20, state);

  // Explicit eatenItems record for planned Lunch Chicken (100g)
  state.eatenItems = {
    meal_l_ing_chicken: { plannedQuantity: 200, eatenQuantity: 100, lockQuantity: 100, isLocked: true, isCompleted: false }
  };

  // Must NOT reuse meal_l_ing_chicken (100g) for the custom food -> total = 100 + 20 = 120g (NOT 200g)
  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');
  const chkGroup = agg.find(g => g.foodDefinitionId === 'ing_chicken');
  assertApprox(chkGroup.consolidatedEaten, 120, 0.01, 'meal 100g + custom 20g = 120g (no double-count)');
  assertSnapshotMatchesConsumption(snap, cons);

  // applyConsolidatedToIngredients(80): 80g to meal, 0g to custom food (NOT 80 + 50 = 130g)
  applyConsolidatedToIngredients('ing_chicken', 80);
  assertApprox(state.eatenItems.meal_l_ing_chicken.eatenQuantity, 80, 0.01);
  assertApprox(cfChk.amountEaten, 0, 0.01);

  // applyConsolidatedToIngredients(220): 200g to meal, 20g to custom food (NOT 200 + 50 = 250g)
  applyConsolidatedToIngredients('ing_chicken', 220);
  assertApprox(state.eatenItems.meal_l_ing_chicken.eatenQuantity, 200, 0.01);
  assertApprox(cfChk.amountEaten, 20, 0.01);

  const agg2 = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons2 = calculateConsumption(agg2);
  const snap2 = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');
  assertApprox(agg2.find(g => g.foodDefinitionId === 'ing_chicken').consolidatedEaten, 220, 0.01);
  assertSnapshotMatchesConsumption(snap2, cons2);
});

test('7. Mixed fully consumed, partially consumed, uneaten, custom, and unplanned meal', () => {
  resetFixture();
  // Oats: full (80g), Chicken: partial (150g of 300g -> 100g Breakfast full + 50g Lunch partial), Rice: uneaten (0g)
  distributeConsolidatedEaten('ing_oats', 80, state.result.mealResults, state.eatenItems);
  distributeConsolidatedEaten('ing_chicken', 150, state.result.mealResults, state.eatenItems);
  // Unplanned extra oats in lunch
  state.eatenItems.meal_l_ing_oats = { plannedQuantity: 0, eatenQuantity: 20, lockQuantity: 20, isLocked: true, isCompleted: true };
  // Partial custom food
  const cf = addCustomFood({
    name: 'Yogurt',
    amount: 200,
    unit: 'g',
    calories: 140,
    protein: 20,
    carbs: 8,
    fat: 0,
    fiber: 0,
    sodium: 70,
    potassium: 260,
    meal: 'meal_b'
  }).entry;
  recordPartialConsumption(cf.id, 100, state);

  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');

  // Oats(full) + Chicken_B(full) + Chicken_L(partial) + Yogurt(partial) + Oats_L(unplanned) = 5
  assert.strictEqual(snap.eatenItemCount, 5);
  assertSnapshotMatchesConsumption(snap, cons);
});

test('8. Nutrient density prefers solved item per-serving values over edited ingredient metadata', () => {
  resetFixture();
  distributeConsolidatedEaten('ing_oats', 40, state.result.mealResults, state.eatenItems);
  // Edit ingredient definition AFTER solving
  const oatsIng = state.ingredients.find(i => i.id === 'ing_oats');
  oatsIng.calories = 999;
  oatsIng.fiber = 99;
  oatsIng.sodium = 999;
  oatsIng.potassium = 999;

  // Delete fiberPerServing on the solved item to verify per-nutrient fallback
  delete state.result.mealResults[0].items[0].fiberPerServing;

  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');
  const oatsSnap = snap.items[0];
  assertApprox(oatsSnap.nutrients.calories, 150, 0.01, 'prefers item.caloriesPerServing');
  assertApprox(oatsSnap.nutrients.sodium, 2, 0.01, 'prefers item.sodiumPerServing');
  assertApprox(oatsSnap.nutrients.potassium, 164, 0.01, 'prefers item.potassiumPerServing');
  assertApprox(oatsSnap.nutrients.fiber, 99, 0.01, 'falls back to ingredient metadata only when item lacks value');
});

test('9. Legacy compatibility & no silent coercion of invalid/unknown consumption', () => {
  resetFixture();
  const [oatsItem, chkItem] = state.result.mealResults[0].items;
  // Legacy completed item with no eatenQuantity or eatenItems record -> planned qty
  oatsItem.isCompleted = true;
  delete oatsItem.eatenQuantity;

  // Explicit eatenQuantity === 0 with stale isCompleted === true -> must stay 0
  chkItem.isCompleted = true;
  chkItem.eatenQuantity = 0;

  // Invalid eatenItems records -> must resolve to 0 (never planned qty)
  state.eatenItems = {
    meal_l_ing_chicken: { eatenQuantity: 'invalid', plannedQuantity: 200 },
    meal_l_ing_rice: { eatenQuantity: -10, plannedQuantity: 200 }
  };

  assert.strictEqual(resolveMealItemConsumedQuantity({ meal: state.result.mealResults[0], item: oatsItem, eatenItems: state.eatenItems }).eatenQuantity, 80);
  assert.strictEqual(resolveMealItemConsumedQuantity({ meal: state.result.mealResults[0], item: chkItem, eatenItems: state.eatenItems }).eatenQuantity, 0);
  assert.strictEqual(resolveMealItemConsumedQuantity({ meal: state.result.mealResults[1], item: state.result.mealResults[1].items[0], eatenItems: state.eatenItems }).eatenQuantity, 0);
  assert.strictEqual(resolveMealItemConsumedQuantity({ meal: state.result.mealResults[1], item: state.result.mealResults[1].items[1], eatenItems: state.eatenItems }).eatenQuantity, 0);

  // Explicit custom food isCompleted: false with no numeric eaten fields -> 0
  assert.strictEqual(resolveCustomFoodConsumedQuantity({ id: 'cf_x', amount: 100, isCompleted: false }, {}).eatenQuantity, 0);

  const snap = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');
  assert.strictEqual(snap.eatenItemCount, 1);
  assert.strictEqual(snap.items[0].ingredientId, 'ing_oats');
  assert.strictEqual(snap.items[0].quantity, 80);
});

test('10. Repeated snapshot updates are idempotent and preserve historical immutability', () => {
  resetFixture();
  distributeConsolidatedEaten('ing_oats', 80, state.result.mealResults, state.eatenItems);

  const pastSnap = createIntakeSnapshot(state, '2026-12-26', '2026-12-26T20:00:00Z', { todayDate: '2026-12-27' });
  state.intakeHistory = recordIntakeSnapshot({}, pastSnap).intakeHistory;

  const snap1 = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T12:00:00Z');
  state.intakeHistory = recordIntakeSnapshot(state.intakeHistory, snap1).intakeHistory;
  const snap2 = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T12:00:00Z');
  state.intakeHistory = recordIntakeSnapshot(state.intakeHistory, snap2).intakeHistory;

  assert.deepStrictEqual(snap2.totals, snap1.totals);
  assert.deepStrictEqual(snap2.items, snap1.items);
  assert.strictEqual(Object.keys(state.intakeHistory).length, 2);

  // Consume more later in the day & update today's snapshot
  distributeConsolidatedEaten('ing_chicken', 100, state.result.mealResults, state.eatenItems);
  const snap3 = createIntakeSnapshot(state, '2026-12-27', '2026-12-27T19:00:00Z');
  state.intakeHistory = recordIntakeSnapshot(state.intakeHistory, snap3).intakeHistory;
  assert.strictEqual(Object.keys(state.intakeHistory).length, 2);
  assert.strictEqual(state.intakeHistory['2026-12-27'].eatenItemCount, 2);

  // Mutate ingredient & unmark all -> past snapshot completely unchanged
  state.ingredients[0].calories = 999;
  unmarkAllIngredientsEaten();
  assert.deepStrictEqual(state.intakeHistory['2026-12-26'].totals, pastSnap.totals);
  assert.deepStrictEqual(state.intakeHistory['2026-12-27'].totals, snap3.totals);
});

test('11. Daily Summary snapshot badge explicitly displays Snapshot status and recording time', () => {
  resetFixture();
  distributeConsolidatedEaten('ing_oats', 80, state.result.mealResults, state.eatenItems);
  const today = getLocalDateString();
  const recordedAt = '2026-12-27T18:30:00.000Z';
  const snap = createIntakeSnapshot(state, today, recordedAt);
  state.intakeHistory = { [today]: snap };

  const prevDoc = global.document;
  const dailySummaryEl = { innerHTML: '' };
  const sectionEl = { classList: { remove() {}, add() {} }, querySelector: () => null };
  const noopEl = {
    innerHTML: '',
    textContent: '',
    classList: { remove() {}, add() {}, toggle: () => true },
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => []
  };
  global.document = {
    getElementById(id) {
      if (id === 'daily-summary') return dailySummaryEl;
      if (id === 'results-section') return sectionEl;
      if (id === 'result-summary' || id === 'meal-result-cards') return noopEl;
      return null;
    },
    querySelectorAll: () => [],
    querySelector: () => null
  };

  try {
    UI.renderResults({ scroll: false });
    const html = dailySummaryEl.innerHTML;
    assert.ok(html.includes('<span>Snapshot</span>'), 'Badge must be labeled Snapshot, not bare Eaten');
    assert.ok(html.includes('snapshot-recorded-time'), 'Badge must render recording timestamp');
    assert.ok(html.includes('Saved snapshot (not live)'), 'Tooltip must warn that snapshot is not live');
    assert.ok(html.includes('300 kcal'), 'Badge must render snapshot calories');
  } finally {
    global.document = prevDoc;
  }
});

function assertSnapshotInternalConsistency(snap, label = 'snapshot') {
  assert.strictEqual(snap.eatenItemCount, snap.items.length, `${label}: eatenItemCount must equal items.length`);
  ALL_7.forEach(k => {
    let sum = 0;
    let hasKnown = false;
    let hasUnknown = false;
    for (const it of snap.items) {
      const v = it?.nutrients?.[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        sum += v;
        hasKnown = true;
      } else {
        hasUnknown = true;
      }
    }
    const expected = hasKnown ? Math.round(sum * 100) / 100 : (hasUnknown ? null : 0);
    assertApprox(snap.totals[k], expected, 0.01, `${label}: totals.${k} must equal sum of items`);
    assert.strictEqual(Boolean(snap.totals[`${k}Unknown`]), hasUnknown, `${label}: unknown flag for ${k}`);
  });
}

function setupThreeCustomFoodFixture() {
  resetFixture();
  state.result = {
    mealResults: [
      {
        id: 'plan',
        name: 'Daily Plan',
        items: [
          {
            id: 'ing_opt',
            foodDefinitionId: 'ing_opt',
            mealId: 'plan',
            mealName: 'Daily Plan',
            mealIdx: 0,
            name: 'Optimized Meal Base',
            quantity: 100,
            plannedQuantity: 100,
            actualQuantity: null,
            isActual: false,
            isLocked: true,
            lockQuantity: 100,
            isCompleted: true,
            unit: 'g',
            servings: 1,
            servingSize: 100,
            calories: 1212,
            protein: 144.2,
            carbs: 109.1,
            fat: 20.5,
            fiber: 17.4,
            sodium: 1697.9,
            potassium: 2741.8,
            caloriesPerServing: 1212,
            proteinPerServing: 144.2,
            carbsPerServing: 109.1,
            fatPerServing: 20.5,
            fiberPerServing: 17.4,
            sodiumPerServing: 1697.9,
            potassiumPerServing: 2741.8
          }
        ]
      }
    ],
    totals: {
      calories: 1212,
      protein: 144.2,
      carbs: 109.1,
      fat: 20.5,
      fiber: 17.4,
      sodium: 1697.9,
      potassium: 2741.8
    }
  };
  state.eatenItems = {
    plan_ing_opt: { plannedQuantity: 100, eatenQuantity: 100, lockQuantity: 100, isLocked: true, isCompleted: true }
  };

  const caramels = addCustomFood({
    name: 'Chocolate Sea Salt Caramels',
    amount: 1,
    unit: 'serving',
    quantityMode: 'discrete',
    servingSize: 1,
    calories: 300,
    protein: 2,
    carbs: 30,
    fat: 18,
    fiber: 1,
    sodium: 180,
    potassium: 90,
    meal: null
  }).entry;
  const pretzels = addCustomFood({
    name: "Dot's Original Pretzels",
    amount: 1,
    unit: 'serving',
    quantityMode: 'discrete',
    servingSize: 1,
    calories: 130,
    protein: 2,
    carbs: 20,
    fat: 5,
    fiber: 1.5,
    sodium: 360,
    potassium: 95,
    meal: null
  }).entry;
  const toffee = addCustomFood({
    name: 'Maple Ridge Farms English Butter Toffee',
    amount: 2,
    unit: 'serving',
    quantityMode: 'discrete',
    servingSize: 1,
    calories: 137,
    protein: 1.8,
    carbs: 20.3,
    fat: 6.5,
    fiber: 0,
    sodium: 62.1,
    potassium: 54.3,
    meal: null
  }).entry;

  return { caramels, pretzels, toffee };
}

test('12. Snapshot with three unassigned custom foods (567 kcal) + 1212 kcal optimized totals 1779 kcal', () => {
  setupThreeCustomFoodFixture();

  const cfTotals = summarizeCustomFoodTotals(state.customFoods, { meals: state.meals, eatenItems: state.eatenItems });
  assertApprox(cfTotals.calories, 567, 0.01, 'live custom food calories');
  assert.strictEqual(countConsumedCustomFoods(state.customFoods, state.eatenItems), 3);

  const snap = createIntakeSnapshot(state, '2026-12-28', '2026-12-28T19:47:00.000Z');
  const rec = recordIntakeSnapshot({}, snap, { allowOverwrite: true });
  assert.ok(!rec.error, `Snapshot save failed: ${rec.error}`);
  const saved = rec.intakeHistory['2026-12-28'];

  const customItems = saved.items.filter(i => i.isCustomFood);
  assert.strictEqual(customItems.length, 3, 'All three unassigned custom foods must be persisted');
  assert.ok(customItems.some(i => i.ingredientName === 'Chocolate Sea Salt Caramels'));
  assert.ok(customItems.some(i => i.ingredientName === "Dot's Original Pretzels"));
  assert.ok(customItems.some(i => i.ingredientName === 'Maple Ridge Farms English Butter Toffee' && i.quantity === 2));

  const customCalSum = customItems.reduce((sum, i) => sum + (i.nutrients.calories || 0), 0);
  assertApprox(customCalSum, 567, 0.01, 'custom food calories sum');
  assertApprox(saved.totals.calories, 1779, 0.01, 'overall snapshot calories');
  assertSnapshotInternalConsistency(saved, 'test 12');

  const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const cons = calculateConsumption(agg);
  assertSnapshotMatchesConsumption(saved, cons);
});

test('13. Canonical semantics: zero-consumption and partial custom foods match across summary, consumption, and snapshot', () => {
  const { toffee, pretzels } = setupThreeCustomFoodFixture();

  // Set Butter Toffee (137 kcal) to 0 eaten -> excluded from ALL actual-consumption totals
  recordPartialConsumption(toffee.id, 0, state);
  const cfTotalsZero = summarizeCustomFoodTotals(state.customFoods, { meals: state.meals, eatenItems: state.eatenItems });
  const cfAggZero = aggregateCustomFoods(null, state.customFoods, { eatenItems: state.eatenItems });
  assertApprox(cfTotalsZero.calories, 430, 0.01, 'Daily Summary custom calories exclude 0-eaten food');
  assertApprox(cfAggZero.calories.known, 430, 0.01, 'aggregateCustomFoods excludes 0-eaten food');
  assertApprox(cfTotalsZero.sodium, 540, 0.01, 'sodium excludes 0-eaten food');
  assert.strictEqual(countConsumedCustomFoods(state.customFoods, state.eatenItems), 2);

  const snapZero = createIntakeSnapshot(state, '2026-12-28', '2026-12-28T19:48:00.000Z');
  assert.strictEqual(snapZero.items.filter(i => i.isCustomFood).length, 2);
  assertApprox(snapZero.totals.calories, 1642, 0.01, 'snapshot excludes 0-eaten food');
  assertSnapshotInternalConsistency(snapZero, 'zero-consumption');
  assertSnapshotMatchesConsumption(snapZero, calculateConsumption(aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients)));

  // Set Butter Toffee to partial (1 / 2 servings = 50% = 68.5 kcal) and Pretzels to 0.5 / 1 (65 kcal)
  recordPartialConsumption(toffee.id, 1, state);
  recordPartialConsumption(pretzels.id, 0.5, state);
  const cfTotalsPartial = summarizeCustomFoodTotals(state.customFoods, { meals: state.meals, eatenItems: state.eatenItems });
  assertApprox(cfTotalsPartial.calories, 300 + 65 + 68.5, 0.01, 'partial custom calories');
  assertApprox(cfTotalsPartial.protein, 2 + 1 + 0.9, 0.01, 'partial custom protein');
  assertApprox(cfTotalsPartial.carbs, 30 + 10 + 10.15, 0.01, 'partial custom carbs');
  assertApprox(cfTotalsPartial.fat, 18 + 2.5 + 3.25, 0.01, 'partial custom fat');
  assertApprox(cfTotalsPartial.fiber, 1 + 0.75 + 0, 0.01, 'partial custom fiber');
  assertApprox(cfTotalsPartial.sodium, 180 + 180 + 31.05, 0.01, 'partial custom sodium');
  assertApprox(cfTotalsPartial.potassium, 90 + 47.5 + 27.15, 0.01, 'partial custom potassium');

  const snapPartial = createIntakeSnapshot(state, '2026-12-28', '2026-12-28T19:49:00.000Z');
  assert.strictEqual(snapPartial.items.filter(i => i.isCustomFood).length, 3);
  assertSnapshotInternalConsistency(snapPartial, 'partial-consumption');
  assertSnapshotMatchesConsumption(snapPartial, calculateConsumption(aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients)));

  // If ALL custom foods are uneaten, optional micros return 0 (not null)
  recordPartialConsumption(toffee.id, 0, state);
  recordPartialConsumption(pretzels.id, 0, state);
  const caramels = state.customFoods[0];
  recordPartialConsumption(caramels.id, 0, state);
  const allZero = summarizeCustomFoodTotals(state.customFoods, { meals: state.meals, eatenItems: state.eatenItems });
  assert.strictEqual(allZero.calories, 0);
  assert.strictEqual(allZero.fiber, 0);
  assert.strictEqual(allZero.sodium, 0);
  assert.strictEqual(allZero.potassium, 0);
  assert.strictEqual(allZero.fiberUnknown, false);
});

test('14. Stale snapshot detection: add, edit, reset, re-mark, update, and no false positives', () => {
  const { caramels, pretzels, toffee } = setupThreeCustomFoodFixture();
  const today = '2026-12-28';

  // Save initial snapshot with only Caramels + Pretzels + optimized (1,642 kcal, 3 items)
  recordPartialConsumption(toffee.id, 0, state);
  const initialSnap = createIntakeSnapshot(state, today, '2026-12-28T19:47:00.000Z', { todayDate: today });
  state.intakeHistory = recordIntakeSnapshot({}, initialSnap, { allowOverwrite: false }).intakeHistory;
  assertSnapshotInternalConsistency(state.intakeHistory[today], 'initial');

  // Unchanged consumption -> NOT stale (no false positive)
  const freshCheck = compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today });
  assert.strictEqual(freshCheck.isStale, false, 'Unchanged consumption must not be flagged stale');
  assert.deepStrictEqual(freshCheck.reasons, []);

  // Display-only rename that does NOT change consumption -> still NOT stale
  updateCustomFood(caramels.id, { name: 'Sea Salt Caramels (renamed)' });
  const renameCheck = compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today });
  assert.strictEqual(renameCheck.isStale, false, 'Display-only edit must not trigger false stale warning');

  // Re-mark previously zero-consumption Butter Toffee as eaten -> MUST be stale (+137 kcal)
  recordPartialConsumption(toffee.id, 2, state);
  const remarkCheck = compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today });
  assert.strictEqual(remarkCheck.isStale, true, 'Re-marking 0-eaten food as eaten must mark snapshot stale');
  assertApprox(remarkCheck.deltaCalories, 137, 0.01);

  // Update today's snapshot -> synced (1,779 kcal, 4 items, NOT stale)
  const updatedSnap = createIntakeSnapshot(state, today, '2026-12-28T19:48:00.000Z', { todayDate: today });
  state.intakeHistory = recordIntakeSnapshot(state.intakeHistory, updatedSnap, { allowOverwrite: true }).intakeHistory;
  assertSnapshotInternalConsistency(state.intakeHistory[today], 'updated after remark');
  assert.strictEqual(compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today }).isStale, false);

  // Add a 4th custom food after snapshot -> MUST be stale
  addCustomFood({
    name: 'Extra Mint',
    amount: 1,
    unit: 'serving',
    quantityMode: 'discrete',
    servingSize: 1,
    calories: 25,
    protein: 0,
    carbs: 6,
    fat: 0,
    meal: null
  });
  const addCheck = compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today });
  assert.strictEqual(addCheck.isStale, true, 'Adding custom food after snapshot must mark snapshot stale');
  assertApprox(addCheck.deltaCalories, 25, 0.01);

  // Update again -> synced (1,804 kcal)
  const afterAddSnap = createIntakeSnapshot(state, today, '2026-12-28T19:49:00.000Z', { todayDate: today });
  state.intakeHistory = recordIntakeSnapshot(state.intakeHistory, afterAddSnap, { allowOverwrite: true }).intakeHistory;
  assertApprox(state.intakeHistory[today].totals.calories, 1804, 0.01);
  assert.strictEqual(compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today }).isStale, false);

  // Edit nutrient value after snapshot -> MUST be stale even when item count is unchanged!
  updateCustomFood(pretzels.id, { calories: 150 });
  const editCheck = compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today });
  assert.strictEqual(editCheck.isStale, true, 'Editing nutrient total must mark snapshot stale even with same item count');
  assert.strictEqual(editCheck.savedCount, editCheck.liveCount);
  assertApprox(editCheck.deltaCalories, 20, 0.01);

  // Update again -> fresh
  const afterEditSnap = createIntakeSnapshot(state, today, '2026-12-28T19:50:00.000Z', { todayDate: today });
  state.intakeHistory = recordIntakeSnapshot(state.intakeHistory, afterEditSnap, { allowOverwrite: true }).intakeHistory;
  assert.strictEqual(compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today }).isStale, false);

  // Reset all consumption after snapshot -> MUST be stale (saved 1,824 vs live 0)
  const pastDate = '2026-12-27';
  const pastSnap = createIntakeSnapshot(state, pastDate, '2026-12-27T20:00:00.000Z', { todayDate: today });
  state.intakeHistory = recordIntakeSnapshot(state.intakeHistory, pastSnap, { allowOverwrite: false }).intakeHistory;
  unmarkAllIngredientsEaten();
  const resetCheck = compareSnapshotToLiveConsumption(state.intakeHistory[today], state, { todayDate: today });
  assert.strictEqual(resetCheck.isStale, true, 'Resetting consumption must mark snapshot stale');
  assert.strictEqual(resetCheck.liveCount, 0);
  // Historical snapshot remains completely untouched
  assert.deepStrictEqual(state.intakeHistory[pastDate].totals, pastSnap.totals);
  // Non-overwrite guard still rejects silent overwrite of historical snapshot
  const blocked = recordIntakeSnapshot(state.intakeHistory, createIntakeSnapshot(state, pastDate, null, { todayDate: today }), { allowOverwrite: false });
  assert.strictEqual(blocked.duplicate, true);
});

test('15. UI renders visible stale banner, 0 / 2 servings eaten on unassigned card, and custom food consumption controls', () => {
  const { toffee } = setupThreeCustomFoodFixture();
  const today = getLocalDateString();
  const savedSnap = createIntakeSnapshot(state, today, '2026-12-28T19:47:00.000Z', { todayDate: today });
  state.intakeHistory = { [today]: savedSnap };

  // Mark Butter Toffee uneaten (0 / 2 servings eaten) so snapshot (1,779) is stale vs live (1,642)
  recordPartialConsumption(toffee.id, 0, state);

  const prevDoc = global.document;
  const dom = new Map();
  const makeEl = (id) => {
    const el = {
      id,
      innerHTML: '',
      textContent: '',
      dataset: {},
      classList: { remove() {}, add() {}, toggle: () => true },
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => []
    };
    dom.set(id, el);
    return el;
  };
  ['results-section', 'result-summary', 'meal-result-cards', 'unassigned-custom-cards', 'daily-summary', 'custom-foods-list', 'custom-foods-count', 'custom-foods-totals-container'].forEach(makeEl);
  global.document = {
    getElementById: (id) => dom.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => []
  };

  try {
    UI.renderCustomFoods();
    UI.renderResults({ scroll: false });

    const cfHtml = dom.get('custom-foods-list').innerHTML;
    assert.ok(cfHtml.includes('Not eaten'), 'Custom food list must identify zero-consumption entries');
    assert.ok(cfHtml.includes('0 / 2 servings eaten'), 'Custom food list must show 0 / 2 servings eaten');
    assert.ok(cfHtml.includes('Mark Eaten'), 'Zero-consumption custom food must expose Mark Eaten control');
    assert.ok(cfHtml.includes('Log Eaten'), 'Custom food must expose partial consumption control');
    assert.ok(dom.get('custom-foods-totals-container').innerHTML.includes('430 kcal'), 'Custom food eaten total excludes 0-eaten food');

    const unassignedHtml = dom.get('unassigned-custom-cards').innerHTML;
    assert.ok(unassignedHtml.includes('0 / 2 servings eaten'), 'Unassigned card must show 0 / 2 servings eaten');
    assert.ok(unassignedHtml.includes('NOT EATEN'), 'Unassigned card must badge zero-consumption entry');
    assert.ok(unassignedHtml.includes('<span class="result-cal-actual">430</span>'), 'Unassigned card total must equal actual consumed calories (430)');

    const summaryHtml = dom.get('daily-summary').innerHTML;
    assert.ok(summaryHtml.includes('snapshot-stale-banner'), 'Daily Summary must render visible stale-state banner');
    assert.ok(summaryHtml.includes('Snapshot (outdated)'), 'Badge must visibly indicate outdated snapshot');
    assert.ok(summaryHtml.includes('1779 kcal') && summaryHtml.includes('1642 kcal'), 'Stale banner must show saved vs current calories');
    assert.ok(summaryHtml.includes('430'), 'Daily Summary Custom column must show actual consumed custom calories (430)');
  } finally {
    global.document = prevDoc;
  }
});
