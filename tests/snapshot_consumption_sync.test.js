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
import { Optimization } from '../src/core/solver.js';
import {
  aggregateIngredients,
  calculateConsumption,
  distributeConsolidatedEaten
} from '../src/core/consumption.js';
import {
  resolveMealItemConsumedQuantity,
  resolveCustomFoodConsumedQuantity
} from '../src/core/consumptionLock.js';
import { addCustomFood, recordPartialConsumption } from '../src/core/customFoods.js';
import { createIntakeSnapshot, recordIntakeSnapshot } from '../src/core/history.js';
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
  Optimization.applyConsolidatedToIngredients('ing_chicken', 80);
  assertApprox(state.eatenItems.meal_l_ing_chicken.eatenQuantity, 80, 0.01);
  assertApprox(cfChk.amountEaten, 0, 0.01);

  // applyConsolidatedToIngredients(220): 200g to meal, 20g to custom food (NOT 200 + 50 = 250g)
  Optimization.applyConsolidatedToIngredients('ing_chicken', 220);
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
  Optimization.unmarkAllIngredientsEaten();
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
