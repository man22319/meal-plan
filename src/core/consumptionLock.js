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
 * Extracts a validated non-negative consumed quantity from an eatenItems entry.
 * Supports canonical { eatenQuantity } and explicit legacy { quantity } / numeric formats.
 * Invalid values (NaN, negative, strings, booleans) return null and are never coerced.
 *
 * @param {*} rec
 * @returns {{ value: number, source: 'eatenItems'|'eatenItemsLegacy' } | null}
 */
export function readValidEatenValue(rec) {
  if (rec === null || rec === undefined || typeof rec === 'boolean') return null;
  if (typeof rec === 'object') {
    if (typeof rec.eatenQuantity === 'number' && Number.isFinite(rec.eatenQuantity) && rec.eatenQuantity >= 0) {
      return { value: rec.eatenQuantity, source: 'eatenItems' };
    }
    if (typeof rec.quantity === 'number' && Number.isFinite(rec.quantity) && rec.quantity >= 0) {
      return { value: rec.quantity, source: 'eatenItemsLegacy' };
    }
    return null;
  }
  if (typeof rec === 'number' && Number.isFinite(rec) && rec >= 0) {
    return { value: rec, source: 'eatenItemsLegacy' };
  }
  return null;
}

/**
 * Finds the matching eatenItems entry and key for a meal item instance.
 * Checks canonical `${mealId}_${ingId}` first, then legacy aliases.
 *
 * @returns {{ record: *, matchedKey: string|null }}
 */
export function findEatenItemEntry({
  meal = null,
  mealId = null,
  mealIdx = null,
  item = null,
  ingId = null,
  eatenItems = {}
} = {}) {
  if (!eatenItems || typeof eatenItems !== 'object') {
    return { record: null, matchedKey: null };
  }
  const hasOwn = (k) => Object.prototype.hasOwnProperty.call(eatenItems, k) && eatenItems[k] !== null && eatenItems[k] !== undefined;

  const mId = mealId || item?.mealId || meal?.id || null;
  const mName = meal?.name || item?.mealName || null;
  const mIdx = (typeof mealIdx === 'number' && Number.isFinite(mealIdx))
    ? mealIdx
    : (typeof item?.mealIdx === 'number' && Number.isFinite(item.mealIdx) ? item.mealIdx : null);
  const iId = ingId || item?.id || item?.foodDefinitionId || null;
  const foodDefId = item?.foodDefinitionId || null;
  const iName = item?.name || null;

  const candidates = [];
  if (mId && iId) candidates.push(`${mId}_${iId}`);
  if (mId && foodDefId && foodDefId !== iId) candidates.push(`${mId}_${foodDefId}`);
  if (mIdx !== null && iId) candidates.push(`${mIdx}_${iId}`);
  if (mIdx !== null && foodDefId && foodDefId !== iId) candidates.push(`${mIdx}_${foodDefId}`);
  if (mId && iName) candidates.push(`${mId}_${iName}`);
  if (mName && iName) candidates.push(`${mName}_${iName}`);
  if (mIdx !== null && iName) candidates.push(`${mIdx}_${iName}`);

  for (const key of candidates) {
    if (hasOwn(key)) {
      return { record: eatenItems[key], matchedKey: key };
    }
  }
  return { record: null, matchedKey: null };
}

/**
 * Authoritative consumed-quantity resolver for a planned/solved meal item instance.
 * Shared by Consolidated Consumption and Intake Snapshot creation.
 *
 * Precedence:
 *  1. Matching entry in eatenItems (canonical eatenQuantity or explicit legacy quantity/number).
 *     Invalid matching entries yield 0 (never fall back to planned).
 *  2. Explicit non-negative numeric item.eatenQuantity (0 stays 0).
 *  3. Explicit legacy compatibility: item.eatenQuantity === undefined && item.isCompleted === true
 *     -> item.plannedQuantity ?? item.quantity ?? 0.
 *  4. Otherwise 0.
 *
 * If `claimedKeys` (Set) is passed, any matched eatenItems key is recorded to prevent
 * double-counting during custom-food resolution or unplanned-entry collection.
 */
export function resolveMealItemConsumedQuantity({
  meal = null,
  mealId = null,
  mealIdx = null,
  item = null,
  ingId = null,
  eatenItems = {},
  claimedKeys = null
} = {}) {
  const { record, matchedKey } = findEatenItemEntry({
    meal,
    mealId,
    mealIdx,
    item,
    ingId,
    eatenItems
  });

  if (matchedKey !== null) {
    if (claimedKeys instanceof Set) claimedKeys.add(matchedKey);
    const parsed = readValidEatenValue(record);
    if (parsed !== null) {
      return { eatenQuantity: parsed.value, source: parsed.source, matchedKey };
    }
    return { eatenQuantity: 0, source: 'invalidEatenRecord', matchedKey };
  }

  if (item && typeof item.eatenQuantity === 'number' && Number.isFinite(item.eatenQuantity) && item.eatenQuantity >= 0) {
    return { eatenQuantity: item.eatenQuantity, source: 'item', matchedKey: null };
  }

  if (item && item.eatenQuantity === undefined && item.isCompleted === true) {
    const planned = (typeof item.plannedQuantity === 'number' && Number.isFinite(item.plannedQuantity) && item.plannedQuantity >= 0)
      ? item.plannedQuantity
      : ((typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity >= 0) ? item.quantity : 0);
    return { eatenQuantity: planned, source: 'legacyCompleted', matchedKey: null };
  }

  return { eatenQuantity: 0, source: 'none', matchedKey: null };
}

/**
 * Authoritative consumed-quantity resolver for a custom food entry.
 * Shared by Consolidated Consumption and Intake Snapshot creation.
 *
 * Precedence:
 *  1. Unclaimed matching entry in eatenItems (`${cf.meal || 'custom'}_${foodDefId}` or `_${cf.id}`).
 *     Keys already claimed by a planned meal item are skipped to prevent double-counting.
 *  2. Explicit non-negative numeric cf.amountEaten (0 stays 0).
 *  3. Explicit non-negative numeric cf.eatenQuantity (0 stays 0).
 *  4. Explicit cf.isCompleted === false -> 0.
 *  5. Legacy unnormalized custom food with no consumption fields -> loggedQty.
 */
export function resolveCustomFoodConsumedQuantity(cf, eatenItems = {}, claimedKeys = null) {
  if (!cf || typeof cf !== 'object') {
    return { loggedQty: 0, eatenQuantity: 0, ratio: 0, source: 'none', matchedKey: null };
  }

  const foodDefId = cf.foodDefinitionId || cf.foodDefId || cf.id;
  const loggedQty = (typeof cf.amountLogged === 'number' && Number.isFinite(cf.amountLogged) && cf.amountLogged >= 0)
    ? cf.amountLogged
    : ((typeof cf.amount === 'number' && Number.isFinite(cf.amount) && cf.amount > 0) ? cf.amount : 1);

  if (eatenItems && typeof eatenItems === 'object' && foodDefId) {
    const mealPrefix = cf.meal || 'custom';
    const candidates = [`${mealPrefix}_${foodDefId}`];
    if (cf.id && cf.id !== foodDefId) candidates.push(`${mealPrefix}_${cf.id}`);

    for (const key of candidates) {
      if (claimedKeys instanceof Set && claimedKeys.has(key)) continue;
      if (Object.prototype.hasOwnProperty.call(eatenItems, key) && eatenItems[key] !== null && eatenItems[key] !== undefined) {
        const parsed = readValidEatenValue(eatenItems[key]);
        if (parsed !== null) {
          if (claimedKeys instanceof Set) claimedKeys.add(key);
          return {
            loggedQty,
            eatenQuantity: parsed.value,
            ratio: loggedQty > 0 ? parsed.value / loggedQty : 0,
            source: parsed.source,
            matchedKey: key
          };
        }
      }
    }
  }

  if (typeof cf.amountEaten === 'number' && Number.isFinite(cf.amountEaten) && cf.amountEaten >= 0) {
    return {
      loggedQty,
      eatenQuantity: cf.amountEaten,
      ratio: loggedQty > 0 ? cf.amountEaten / loggedQty : 0,
      source: 'amountEaten',
      matchedKey: null
    };
  }

  if (typeof cf.eatenQuantity === 'number' && Number.isFinite(cf.eatenQuantity) && cf.eatenQuantity >= 0) {
    return {
      loggedQty,
      eatenQuantity: cf.eatenQuantity,
      ratio: loggedQty > 0 ? cf.eatenQuantity / loggedQty : 0,
      source: 'eatenQuantity',
      matchedKey: null
    };
  }

  if (cf.isCompleted === false) {
    return { loggedQty, eatenQuantity: 0, ratio: 0, source: 'incompleteFlag', matchedKey: null };
  }

  return {
    loggedQty,
    eatenQuantity: loggedQty,
    ratio: loggedQty > 0 ? 1 : 0,
    source: 'legacyDefault',
    matchedKey: null
  };
}

/**
 * Parses and returns all positive unplanned eatenItems entries that were not
 * already claimed by a planned meal item or custom food.
 */
export function collectUnplannedEatenEntries({
  eatenItems = {},
  claimedKeys = null,
  mealResults = [],
  customFoods = [],
  knownIngredients = []
} = {}) {
  if (!eatenItems || typeof eatenItems !== 'object') return [];

  const knownMealIds = [];
  const seenMealIds = new Set();
  const mealNameById = new Map();
  if (Array.isArray(mealResults)) {
    mealResults.forEach(meal => {
      if (meal?.id && !seenMealIds.has(meal.id)) {
        seenMealIds.add(meal.id);
        knownMealIds.push(meal.id);
        if (meal.name) mealNameById.set(meal.id, meal.name);
      }
    });
  }
  if (Array.isArray(customFoods)) {
    customFoods.forEach(cf => {
      if (cf?.meal && !seenMealIds.has(cf.meal)) {
        seenMealIds.add(cf.meal);
        knownMealIds.push(cf.meal);
      }
    });
  }
  knownMealIds.sort((a, b) => b.length - a.length);

  const knownIngIds = Array.isArray(knownIngredients)
    ? Array.from(new Set(
        knownIngredients.flatMap(i => [i?.id, i?.foodDefinitionId, i?.legacyId].filter(v => typeof v === 'string' && v))
      )).sort((a, b) => b.length - a.length)
    : [];

  const entries = [];
  Object.keys(eatenItems).forEach(key => {
    if (claimedKeys instanceof Set && claimedKeys.has(key)) return;
    const parsed = readValidEatenValue(eatenItems[key]);
    if (!parsed || parsed.value <= 0) return;

    let mealId = null;
    let foodDefId = null;
    const matchedMealId = knownMealIds.find(id => key.startsWith(`${id}_`));
    if (matchedMealId) {
      mealId = matchedMealId;
      foodDefId = key.slice(matchedMealId.length + 1);
    } else {
      const matchedIngId = knownIngIds.find(id => key.endsWith(`_${id}`));
      if (matchedIngId) {
        foodDefId = matchedIngId;
        mealId = key.slice(0, key.length - matchedIngId.length - 1) || null;
      } else {
        const parts = key.split('_');
        mealId = parts.length > 1 ? parts[0] : null;
        foodDefId = parts.length > 1 ? parts.slice(1).join('_') : key;
      }
    }

    const known = Array.isArray(knownIngredients)
      ? knownIngredients.find(i => i.id === foodDefId || i.foodDefinitionId === foodDefId || i.legacyId === foodDefId || i.name === foodDefId) || null
      : null;

    entries.push({
      key,
      mealId,
      mealName: (mealId && mealNameById.get(mealId)) || mealId || 'Unplanned',
      foodDefId,
      eatenQuantity: parsed.value,
      source: parsed.source,
      known
    });
  });

  return entries;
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
