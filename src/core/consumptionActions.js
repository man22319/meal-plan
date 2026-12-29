// ══════════════════════════════════════════
// CONSUMPTION ACTIONS — Stateful Eaten / Consolidated Mutations
// ══════════════════════════════════════════
// Mutates state.eatenItems, state.customFoods, and active state.result
// item consumption fields without pulling in the MILP solver pipeline.

import { state } from './state.js';
import { resolveMealAndIngIds, getEatenItemRecord, findResultItem } from '../solver/solverResult.js';
import { recordPartialConsumption } from './customFoods.js';
import { distributeConsolidatedEaten, getConsolidatedEaten } from './consumption.js';
import { buildEatenItemRecord } from './consumptionLock.js';
import { resolveServingSize } from './units.js';

export function markIngredientEaten(mealRef, ingRef) {
  const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
  const item = findResultItem(mealId, ingId);
  if (!item) {
    return { errors: ['No solved quantity to lock. Press SOLVE first.'] };
  }
  if (!state.eatenItems) state.eatenItems = {};
  const meal = state.meals.find(m => m.id === mealId || m.name === mealId);
  const ing = state.ingredients.find(i => i.id === ingId || i.name === ingId);
  const mealIdx = state.meals.findIndex(m => m.id === mealId || m.name === mealId);
  const existingRec = getEatenItemRecord(meal || { id: mealId }, ing || { id: ingId, name: ingId }, mealIdx, 0)
    || state.eatenItems[`${mealId}_${ingId}`]
    || null;
  const plannedQty = Number(item.plannedQuantity ?? item.quantity ?? 0);
  const existingEaten = existingRec && typeof existingRec === 'object'
    ? (typeof existingRec.eatenQuantity === 'number'
      ? existingRec.eatenQuantity
      : (typeof existingRec.quantity === 'number' ? existingRec.quantity : null))
    : null;
  const hasExistingPartial = !item.isActual &&
    existingEaten !== null &&
    Number.isFinite(existingEaten) &&
    existingEaten > 0 &&
    existingEaten < plannedQty;
  const eatenQty = hasExistingPartial ? existingEaten : Number(item.quantity);
  const canonicalRec = buildEatenItemRecord({
    plannedQuantity: plannedQty,
    eatenQuantity: eatenQty,
    servingSize: resolveServingSize(item, state.ingredients),
    plannedServings: item.servings ?? null,
  });
  state.eatenItems[`${mealId}_${ingId}`] = canonicalRec;
  item.eatenQuantity = canonicalRec.eatenQuantity;
  item.eatenServings = canonicalRec.eatenServings;
  item.remainingServings = canonicalRec.remainingServings;
  item.lockQuantity = canonicalRec.lockQuantity;
  item.isLocked = canonicalRec.isLocked;
  item.isCompleted = canonicalRec.isCompleted;
  return { result: state.result };
}

export function unmarkIngredientEaten(mealRef, ingRef) {
  const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
  if (!state.eatenItems) return { result: state.result };
  delete state.eatenItems[`${mealId}_${ingId}`];
  const item = findResultItem(mealId, ingId);
  if (item) {
    item.isCompleted = false;
    item.isLocked = false;
    item.lockQuantity = null;
    item.eatenQuantity = 0;
    item.eatenServings = 0;
    item.remainingServings = item.servings ?? 0;
  }
  return { result: state.result };
}

export function toggleIngredientEaten(mealRef, ingRef) {
  const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
  const meal = state.meals.find(m => m.id === mealId || m.name === mealId);
  const ing = state.ingredients.find(i => i.id === ingId || i.name === ingId);
  const idx = state.meals.findIndex(m => m.id === mealId || m.name === mealId);
  const item = findResultItem(mealId, ingId);
  const rec = getEatenItemRecord(meal || { id: mealId }, ing || { id: ingId, name: ingId }, idx, 0)
    || (state.eatenItems && state.eatenItems[`${mealId}_${ingId}`]);
  const hasProgressOrLock = rec
    ? Boolean(rec.isLocked || (typeof rec.eatenQuantity === 'number' && rec.eatenQuantity > 0) || rec.isCompleted)
    : Boolean(item?.isLocked || (typeof item?.eatenQuantity === 'number' && item.eatenQuantity > 0) || item?.isCompleted);
  if (hasProgressOrLock) {
    return unmarkIngredientEaten(mealRef, ingRef);
  }
  return markIngredientEaten(mealRef, ingRef);
}

export function unmarkAllIngredientsEaten() {
  // Nuclear reset: clear all consumption state consistently across eatenItems, meal items, and customFoods
  state.eatenItems = {};
  if (Array.isArray(state.customFoods)) {
    state.customFoods.forEach(cf => {
      if ((cf?.amountEaten || 0) > 0 || cf?.isCompleted || cf?.isLocked) {
        recordPartialConsumption(cf.id, 0, state);
      }
    });
  }
  if (state.result?.mealResults) {
    state.result.mealResults.forEach(meal => {
      if (Array.isArray(meal.items)) {
        meal.items.forEach(item => {
          item.isCompleted = false;
          item.isLocked = false;
          item.lockQuantity = null;
          item.eatenQuantity = 0;
          item.eatenServings = 0;
          item.remainingServings = item.servings ?? 0;
        });
      }
    });
  }
  return { result: state.result };
}

/**
 * Distributes a consolidated eaten amount across individual meal item instances
 * for a given food definition, using deterministic meal-order allocation.
 *
 * @param {string} foodDefId - The food definition ID
 * @param {number} totalEaten - The total amount to distribute
 * @returns {Object} Result containing updated state
 */
export function applyConsolidatedToIngredients(foodDefId, totalEaten) {
  if (!state.result?.mealResults) {
    return { errors: ['No solver results available.'] };
  }
  if (!state.eatenItems) state.eatenItems = {};
  distributeConsolidatedEaten(foodDefId, totalEaten, state.result.mealResults, state.eatenItems);

  // Also synchronize any custom food entries matching this foodDefinitionId using ONLY
  // the remainder not already allocated across planned meal items (prevents double-counting).
  if (Array.isArray(state.customFoods)) {
    const allocatedToMeals = getConsolidatedEaten(foodDefId, state.eatenItems, state.result.mealResults);
    let rem = Math.max(0, (Number(totalEaten) || 0) - allocatedToMeals);
    state.customFoods.forEach(cf => {
      const cfDefId = cf.foodDefinitionId || cf.foodDefId || cf.id;
      if (cfDefId !== foodDefId) return;
      const logged = typeof cf.amountLogged === 'number' ? cf.amountLogged : (cf.amount || 0);
      const alloc = Math.min(rem, logged);
      recordPartialConsumption(cf.id, alloc, state);
      rem -= alloc;
    });
  }
  return { result: state.result };
}
