// ══════════════════════════════════════════
// CONSUMPTION LOCK & CANONICAL SCHEMA HELPERS
// ══════════════════════════════════════════
// Single source of truth for:
//  - canonical state.eatenItems[mealId_ingId] records
//  - unified solver lock resolution across buildDietMilpModel, extractResults,
//    and computeIngredientServingBounds
//  - unified consumption-state presence check for UI & action guards

import { syncPartialServings } from './units.js';

const COMPLETION_EPS = 1e-6;

/**
 * Builds the canonical state.eatenItems[mealId_ingId] record.
 *
 * Invariants:
 *  - lockQuantity === eatenQuantity whenever eatenQuantity > 0, else null.
 *  - isLocked === (lockQuantity !== null).
 *  - isCompleted is strictly derived from (plannedQuantity - eatenQuantity) < 1e-6
 *    (or eatenQuantity > 0 when plannedQuantity <= 0). Never caller intent.
 */
export function buildEatenItemRecord({
  plannedQuantity = 0,
  eatenQuantity = 0,
  servingSize = null,
  plannedServings = null,
} = {}) {
  const synced = syncPartialServings({
    plannedPhysical: plannedQuantity,
    eatenPhysical: eatenQuantity,
    servingSize,
    plannedServings,
    clampEaten: true,
  });

  const planned = synced.plannedPhysical;
  const eaten = synced.eatenPhysical;
  const lockQuantity = eaten > 0 ? eaten : null;
  const isCompleted = planned > 0
    ? (planned - eaten) < COMPLETION_EPS
    : (eaten > 0);

  return {
    plannedQuantity: planned,
    eatenQuantity: eaten,
    lockQuantity,
    eatenServings: synced.eatenServings,
    plannedServings: synced.plannedServings,
    remainingServings: synced.remainingServings,
    isCompleted,
    isLocked: lockQuantity !== null,
  };
}

/**
 * Normalizes a persisted or legacy eatenItems record into the canonical schema.
 * Returns null if the record carries no valid numeric consumption value.
 */
export function normalizeEatenItemRecord(rec, {
  plannedQuantity = 0,
  servingSize = null,
  plannedServings = null,
} = {}) {
  if (rec === null || rec === undefined) return null;

  let rawEaten;
  let planned = plannedQuantity;
  if (typeof rec === 'object') {
    if (typeof rec.plannedQuantity === 'number' && Number.isFinite(rec.plannedQuantity) && rec.plannedQuantity >= 0 && planned <= 0) {
      planned = rec.plannedQuantity;
    }
    if (typeof rec.eatenQuantity === 'number' && Number.isFinite(rec.eatenQuantity)) {
      rawEaten = rec.eatenQuantity;
    } else if (typeof rec.lockQuantity === 'number' && Number.isFinite(rec.lockQuantity)) {
      rawEaten = rec.lockQuantity;
    } else if (typeof rec.quantity === 'number' && Number.isFinite(rec.quantity)) {
      // Legacy format stored { quantity }
      rawEaten = rec.quantity;
    } else {
      return null;
    }
  } else {
    rawEaten = Number(rec);
  }

  if (!Number.isFinite(rawEaten) || rawEaten < 0) return null;

  const canonical = buildEatenItemRecord({
    plannedQuantity: planned,
    eatenQuantity: rawEaten,
    servingSize,
    plannedServings,
  });

  // Preserve explicit unlocked informational records only when lockQuantity was explicitly null
  if (typeof rec === 'object' && rec.isLocked === false && rec.lockQuantity === null) {
    canonical.lockQuantity = null;
    canonical.isLocked = false;
  }

  return canonical;
}

/**
 * Unified meal-item solver lock resolver.
 * Precedence: an explicit actual portion (including 0) always wins over eatenItems.
 *
 * @param {object|null} actualRec - Record from state.actuals
 * @param {object|null} eatenRec - Record from state.eatenItems
 * @returns {{ locked: boolean, lockQuantity: number|null, source: 'actual'|'eaten'|'none' }}
 */
export function resolveMealItemLock(actualRec, eatenRec) {
  if (actualRec && typeof actualRec.actualQuantity === 'number' && Number.isFinite(actualRec.actualQuantity)) {
    return { locked: true, lockQuantity: actualRec.actualQuantity, source: 'actual' };
  }
  if (eatenRec && eatenRec.isLocked && typeof eatenRec.lockQuantity === 'number' && Number.isFinite(eatenRec.lockQuantity)) {
    return { locked: true, lockQuantity: eatenRec.lockQuantity, source: 'eaten' };
  }
  return { locked: false, lockQuantity: null, source: 'none' };
}

/**
 * Single shared predicate for whether any committed consumption state exists.
 * Used identically by main.js (click guard) and render.js (uneatenAllBtn.disabled).
 */
export function hasAnyConsumptionState(stateObj) {
  if (!stateObj || typeof stateObj !== 'object') return false;
  return Object.keys(stateObj.eatenItems || {}).length > 0
    || (stateObj.customFoods || []).some(cf => (cf?.amountEaten || 0) > 0);
}
