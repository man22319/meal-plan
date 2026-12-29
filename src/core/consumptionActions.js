// ══════════════════════════════════════════
// CONSUMPTION ACTIONS — Stateful Eaten / Consolidated Mutations
// ══════════════════════════════════════════
// Mutates state.eatenItems, state.customFoods, and active state.result
// item consumption fields without pulling in the MILP solver pipeline.

import { state } from './state.js';
import { resolveIngId, getEatenItemRecord, findResultItem } from '../solver/solverResult.js';
import { recordPartialConsumption } from './customFoods.js';
import { distributeConsolidatedEaten, getConsolidatedEaten } from './consumption.js';
import { buildEatenItemRecord } from './consumptionLock.js';
import { resolveServingSize } from './units.js';

export function markIngredientEaten(ingRef) {
  const ingId = resolveIngId(ingRef);
  const item = findResultItem(ingId);
  if (!item) {
    return { errors: ['No solved quantity to lock. Press SOLVE first.'] };
  }
  if (!state.eatenItems) state.eatenItems = {};
  const ing = state.ingredients.find(i => i.id === ingId || i.name === ingId);
  const existingRec = getEatenItemRecord(ing || { id: ingId, name: ingId })
    || state.eatenItems[ingId]
    || null;
  const plannedQty = Number(item.plannedQuantity ?? item.quantity ?? 0);
  const existingEaten = existingRec && typeof existingRec === 'object' && typeof existingRec.eatenQuantity === 'number'
    ? existingRec.eatenQuantity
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
    clampEaten: !item.isActual,
  });
  state.eatenItems[ingId] = canonicalRec;
  item.eatenQuantity = canonicalRec.eatenQuantity;
  item.eatenServings = canonicalRec.eatenServings;
  item.remainingServings = canonicalRec.remainingServings;
  item.lockQuantity = canonicalRec.lockQuantity;
  item.isLocked = canonicalRec.isLocked;
  item.isCompleted = canonicalRec.isCompleted;
  return { result: state.result };
}

export function unmarkIngredientEaten(ingRef) {
  const ingId = resolveIngId(ingRef);
  if (!state.eatenItems) return { result: state.result };
  delete state.eatenItems[ingId];
  const item = findResultItem(ingId);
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

export function toggleIngredientEaten(ingRef) {
  const ingId = resolveIngId(ingRef);
  const ing = state.ingredients.find(i => i.id === ingId || i.name === ingId);
  const item = findResultItem(ingId);
  const rec = getEatenItemRecord(ing || { id: ingId, name: ingId })
    || (state.eatenItems && state.eatenItems[ingId]);
  const hasProgressOrLock = rec
    ? Boolean(rec.isLocked || (typeof rec.eatenQuantity === 'number' && rec.eatenQuantity > 0) || rec.isCompleted)
    : Boolean(item?.isLocked || (typeof item?.eatenQuantity === 'number' && item.eatenQuantity > 0) || item?.isCompleted);
  if (hasProgressOrLock) {
    return unmarkIngredientEaten(ingRef);
  }
  return markIngredientEaten(ingRef);
}

export function unmarkAllIngredientsEaten() {
  // Nuclear reset: clear all consumption state consistently across eatenItems, plan items, and customFoods
  state.eatenItems = {};
  if (Array.isArray(state.customFoods)) {
    state.customFoods.forEach(cf => {
      if ((cf?.amountEaten || 0) > 0 || cf?.isCompleted || cf?.isLocked) {
        recordPartialConsumption(cf.id, 0, state);
      }
    });
  }
  if (Array.isArray(state.result?.items)) {
    state.result.items.forEach(item => {
      item.isCompleted = false;
      item.isLocked = false;
      item.lockQuantity = null;
      item.eatenQuantity = 0;
      item.eatenServings = 0;
      item.remainingServings = item.servings ?? 0;
    });
  }
  return { result: state.result };
}

/**
 * Applies a consolidated eaten amount to matching plan items for a food definition.
 *
 * @param {string} foodDefId - The food definition ID
 * @param {number} totalEaten - The total amount to apply
 * @returns {Object} Result containing updated state
 */
export function applyConsolidatedToIngredients(foodDefId, totalEaten) {
  if (!Array.isArray(state.result?.items)) {
    return { errors: ['No solver results available.'] };
  }
  if (!state.eatenItems) state.eatenItems = {};
  distributeConsolidatedEaten(foodDefId, totalEaten, state.result.items, state.eatenItems);

  // Also synchronize any custom food entries matching this foodDefinitionId using ONLY
  // the remainder not already allocated across planned items (prevents double-counting).
  if (Array.isArray(state.customFoods)) {
    const allocatedToPlan = getConsolidatedEaten(foodDefId, state.eatenItems, state.result.items);
    let rem = Math.max(0, (Number(totalEaten) || 0) - allocatedToPlan);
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
