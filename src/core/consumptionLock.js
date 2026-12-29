// ══════════════════════════════════════════
// CONSUMPTION LOCK & CANONICAL SCHEMA HELPERS
// ══════════════════════════════════════════
// Single source of truth for:
//  - canonical state.eatenItems[ingId] records
//  - unified solver lock resolution across buildDietMilpModel, extractResults,
//    and computeIngredientServingBounds
//  - unified consumption-state presence check for UI & action guards

import { syncPartialServings } from './units.js';

const COMPLETION_EPS = 1e-6;

/**
 * Builds the canonical state.eatenItems[ingId] record.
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
  clampEaten = true,
} = {}) {
  const synced = syncPartialServings({
    plannedPhysical: plannedQuantity,
    eatenPhysical: eatenQuantity,
    servingSize,
    plannedServings,
    clampEaten,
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
 * Normalizes a persisted eatenItems record into the canonical schema.
 * Returns null if the record carries no valid numeric consumption value.
 */
export function normalizeEatenItemRecord(rec, {
  plannedQuantity = 0,
  servingSize = null,
  plannedServings = null,
} = {}) {
  if (!rec || typeof rec !== 'object') return null;

  let planned = plannedQuantity;
  if (typeof rec.plannedQuantity === 'number' && Number.isFinite(rec.plannedQuantity) && rec.plannedQuantity >= 0 && planned <= 0) {
    planned = rec.plannedQuantity;
  }

  let rawEaten;
  if (typeof rec.eatenQuantity === 'number' && Number.isFinite(rec.eatenQuantity)) {
    rawEaten = rec.eatenQuantity;
  } else if (typeof rec.lockQuantity === 'number' && Number.isFinite(rec.lockQuantity)) {
    rawEaten = rec.lockQuantity;
  } else {
    return null;
  }

  if (!Number.isFinite(rawEaten) || rawEaten < 0) return null;

  const canonical = buildEatenItemRecord({
    plannedQuantity: planned,
    eatenQuantity: rawEaten,
    servingSize,
    plannedServings,
  });

  // Preserve explicit unlocked informational records only when lockQuantity was explicitly null
  if (rec.isLocked === false && rec.lockQuantity === null) {
    canonical.lockQuantity = null;
    canonical.isLocked = false;
  }

  return canonical;
}

/**
 * Unified item solver lock resolver.
 * Precedence: an explicit actual portion (including 0) always wins over eatenItems.
 *
 * @param {object|null} actualRec - Record from state.actuals
 * @param {object|null} eatenRec - Record from state.eatenItems
 * @returns {{ locked: boolean, lockQuantity: number|null, source: 'actual'|'eaten'|'none' }}
 */
export function resolveItemLock(actualRec, eatenRec) {
  if (actualRec && typeof actualRec.actualQuantity === 'number' && Number.isFinite(actualRec.actualQuantity)) {
    return { locked: true, lockQuantity: actualRec.actualQuantity, source: 'actual' };
  }
  if (eatenRec && eatenRec.isLocked && typeof eatenRec.lockQuantity === 'number' && Number.isFinite(eatenRec.lockQuantity)) {
    return { locked: true, lockQuantity: eatenRec.lockQuantity, source: 'eaten' };
  }
  return { locked: false, lockQuantity: null, source: 'none' };
}

/**
 * Extracts a validated non-negative consumed quantity from a canonical eatenItems entry.
 * Invalid values (NaN, negative, strings, booleans, non-objects) return null and are never coerced.
 *
 * @param {*} rec
 * @returns {{ value: number, source: 'eatenItems' } | null}
 */
export function readValidEatenValue(rec) {
  if (!rec || typeof rec !== 'object') return null;
  if (typeof rec.eatenQuantity === 'number' && Number.isFinite(rec.eatenQuantity) && rec.eatenQuantity >= 0) {
    return { value: rec.eatenQuantity, source: 'eatenItems' };
  }
  return null;
}

/**
 * Finds the matching eatenItems entry and key for a plan item.
 * Checks canonical `${ingId}` (and `foodDefinitionId` when distinct).
 *
 * @returns {{ record: *, matchedKey: string|null }}
 */
export function findEatenItemEntry({
  item = null,
  ingId = null,
  eatenItems = {}
} = {}) {
  if (!eatenItems || typeof eatenItems !== 'object') {
    return { record: null, matchedKey: null };
  }
  const hasOwn = (k) => Object.prototype.hasOwnProperty.call(eatenItems, k) && eatenItems[k] !== null && eatenItems[k] !== undefined;

  const iId = ingId || item?.id || item?.foodDefinitionId || null;
  const foodDefId = item?.foodDefinitionId || null;

  const candidates = [];
  if (iId) candidates.push(iId);
  if (foodDefId && foodDefId !== iId) candidates.push(foodDefId);

  for (const key of candidates) {
    if (hasOwn(key)) {
      return { record: eatenItems[key], matchedKey: key };
    }
  }
  return { record: null, matchedKey: null };
}

/**
 * Authoritative consumed-quantity resolver for a planned/solved plan item.
 * Shared by Consolidated Consumption and Intake Snapshot creation.
 *
 * Precedence:
 *  1. Matching entry in eatenItems (canonical { eatenQuantity }).
 *     Invalid matching entries yield 0 (never fall back to planned).
 *  2. Explicit non-negative numeric item.eatenQuantity (0 stays 0).
 *  3. Otherwise 0.
 *
 * If `claimedKeys` (Set) is passed, any matched eatenItems key is recorded to prevent
 * double-counting during custom-food resolution or unplanned-entry collection.
 */
export function resolveItemConsumedQuantity({
  item = null,
  ingId = null,
  eatenItems = {},
  claimedKeys = null
} = {}) {
  const { record, matchedKey } = findEatenItemEntry({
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

  return { eatenQuantity: 0, source: 'none', matchedKey: null };
}

/**
 * Authoritative consumed-quantity resolver for a custom food entry.
 * Shared by Consolidated Consumption and Intake Snapshot creation.
 *
 * Precedence:
 *  1. Unclaimed matching entry in eatenItems (`foodDefId` or `cf.id`).
 *     Keys already claimed by a planned item are skipped to prevent double-counting.
 *  2. Explicit non-negative numeric cf.amountEaten (0 stays 0).
 *  3. Explicit non-negative numeric cf.eatenQuantity (0 stays 0).
 *  4. Explicit cf.isCompleted === false -> 0.
 *  5. Otherwise 0.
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
    const candidates = [foodDefId];
    if (cf.id && cf.id !== foodDefId) candidates.push(cf.id);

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
    eatenQuantity: 0,
    ratio: 0,
    source: 'none',
    matchedKey: null
  };
}

/**
 * Parses and returns all positive unplanned eatenItems entries that were not
 * already claimed by a planned item or custom food.
 */
export function collectUnplannedEatenEntries({
  eatenItems = {},
  claimedKeys = null,
  knownIngredients = []
} = {}) {
  if (!eatenItems || typeof eatenItems !== 'object') return [];

  const entries = [];
  Object.keys(eatenItems).forEach(key => {
    if (claimedKeys instanceof Set && claimedKeys.has(key)) return;
    const parsed = readValidEatenValue(eatenItems[key]);
    if (!parsed || parsed.value <= 0) return;

    const foodDefId = key;
    const known = Array.isArray(knownIngredients)
      ? knownIngredients.find(i => i.id === foodDefId || i.foodDefinitionId === foodDefId || i.name === foodDefId) || null
      : null;

    entries.push({
      key,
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
