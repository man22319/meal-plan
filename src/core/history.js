// ══════════════════════════════════════════
// HISTORY — Pure Snapshot & Longitudinal Data Management
// ══════════════════════════════════════════

import { getLocalDateString, parseDateToMs } from './stats.js';
import { resolveMeal } from './customFoods.js';
import { findIngredientById } from './state.js';
import {
  ALL_NUTRIENTS,
  ADDITIONAL_NUTRIENTS,
  parseOptionalNutrient,
  scaleNutrientByServings,
  scaleNutrientByQuantity,
  aggregateNutrientFields
} from './nutrients.js';
import { convertQuantity } from './units.js';
import {
  resolveMealItemConsumedQuantity,
  resolveCustomFoodConsumedQuantity,
  collectUnplannedEatenEntries
} from './consumptionLock.js';

const TRACKED_NUTRIENTS = ALL_NUTRIENTS;

const round2 = (v) => (v !== null && typeof v === 'number' && Number.isFinite(v)
  ? Math.round(v * 100) / 100
  : null);

/**
 * Resolves the underlying ingredient definition for a snapshot or solver log item.
 * Standalone custom foods are only matched if they carry an explicit foodDefinitionId / foodDefId.
 */
export function findIngredientForLogItem(item, ingredients = []) {
  if (!item || typeof item !== 'object' || !Array.isArray(ingredients) || ingredients.length === 0) {
    return null;
  }

  const explicitDefId = item.foodDefinitionId || item.foodDefId || null;
  if (explicitDefId) {
    const byDefId = findIngredientById(explicitDefId, ingredients);
    if (byDefId) return byDefId;
  }

  if (item.isCustomFood) {
    return null;
  }

  const itemId = item.ingredientId || item.id || null;
  if (itemId) {
    const byId = findIngredientById(itemId, ingredients);
    if (byId) return byId;

    if (typeof itemId === 'string' && itemId.startsWith('ing_')) {
      const suffixName = itemId.slice(4).trim().toLowerCase();
      if (suffixName) {
        const bySuffix = ingredients.find(
          i => typeof i?.name === 'string' && i.name.trim().toLowerCase() === suffixName
        );
        if (bySuffix) return bySuffix;
      }
    }
  }

  const rawName = (item.ingredientName || item.name || '').trim().toLowerCase();
  if (rawName) {
    return ingredients.find(
      i => typeof i?.name === 'string' && i.name.trim().toLowerCase() === rawName
    ) || null;
  }

  return null;
}

/**
 * Shared scaling helper for item-level additional nutrients (fiber, sodium, potassium).
 * Uses the same quantity/serving scaling rules for both new and historical entries,
 * preserving null/missing values without coercing them to 0.
 */
export function computeScaledAdditionalNutrient(item, nutrientKey, ing = null, { round = true } = {}) {
  const base = ing
    ? parseOptionalNutrient(ing[nutrientKey])
    : parseOptionalNutrient(item?.[`${nutrientKey}PerServing`]);

  if (base === null) return null;

  let scaled = null;
  const itemUnit = typeof item?.unit === 'string' ? item.unit.trim().toLowerCase() : '';
  const ingUnit = typeof ing?.unit === 'string' ? ing.unit.trim().toLowerCase() : '';
  const unitsDirectlyCompatible = !itemUnit || !ingUnit || itemUnit === ingUnit;
  const convertedQty = (
    ing &&
    !unitsDirectlyCompatible &&
    typeof item?.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity >= 0
  )
    ? convertQuantity(item.quantity, item.unit, ing.unit, { density: ing.density })
    : null;

  if (
    ing &&
    unitsDirectlyCompatible &&
    typeof item?.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity >= 0 &&
    typeof ing.servingSize === 'number' && Number.isFinite(ing.servingSize) && ing.servingSize > 0
  ) {
    scaled = scaleNutrientByQuantity(base, item.quantity, ing.servingSize);
  } else if (
    ing &&
    convertedQty?.ok &&
    typeof ing.servingSize === 'number' && Number.isFinite(ing.servingSize) && ing.servingSize > 0
  ) {
    scaled = scaleNutrientByQuantity(base, convertedQty.value, ing.servingSize);
  } else if (typeof item?.servings === 'number' && Number.isFinite(item.servings) && item.servings >= 0) {
    scaled = scaleNutrientByServings(base, item.servings);
  } else if (unitsDirectlyCompatible && typeof item?.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity >= 0) {
    const refSize = (typeof item?.servingSize === 'number' && Number.isFinite(item.servingSize) && item.servingSize > 0)
      ? item.servingSize
      : (typeof ing?.servingSize === 'number' && Number.isFinite(ing.servingSize) && ing.servingSize > 0 ? ing.servingSize : null);
    if (refSize !== null) {
      scaled = scaleNutrientByQuantity(base, item.quantity, refSize);
    }
  }

  if (scaled === null) return null;
  return round ? round2(scaled) : scaled;
}

/**
 * Aggregates snapshot items into meal-level nutrient totals using the canonical
 * missing-value-safe aggregation rules.
 */
export function aggregateSnapshotMealTotals(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return {};
  }

  const groups = new Map();
  items.forEach(item => {
    if (!item || typeof item !== 'object') return;
    const mealId = item.mealId ?? null;
    // 'Unassigned' survives only in snapshots saved before the single plan.
    const mealName = item.mealName && item.mealName !== 'Unassigned' ? item.mealName : 'Plan';
    const mealKey = mealId || mealName;

    let group = groups.get(mealKey);
    if (!group) {
      group = { mealId, mealName, items: [] };
      groups.set(mealKey, group);
    }
    group.items.push(item);
  });

  const mealTotals = {};
  groups.forEach((group, mealKey) => {
    const agg = aggregateNutrientFields(group.items, TRACKED_NUTRIENTS, {
      getValue: (it, k) => it?.nutrients?.[k],
      roundDecimals: 2
    });
    mealTotals[mealKey] = {
      mealId: group.mealId,
      mealName: group.mealName,
      itemCount: group.items.length,
      ...agg
    };
  });

  return mealTotals;
}

function collectEatenIngredients(stateObj, claimedKeys = new Set()) {
  if (!stateObj?.result?.mealResults || !Array.isArray(stateObj.result.mealResults)) {
    return [];
  }
  const eatenItems = stateObj.eatenItems || {};
  const items = [];
  stateObj.result.mealResults.forEach((meal, mealIdx) => {
    if (!meal.items || !Array.isArray(meal.items)) return;

    meal.items.forEach(item => {
      const mealId = item.mealId || meal.id || null;
      const ingId = item.id || item.foodDefinitionId;
      const resolved = resolveMealItemConsumedQuantity({
        meal,
        mealId,
        mealIdx,
        item,
        ingId,
        eatenItems,
        claimedKeys
      });
      const eatenQty = resolved.eatenQuantity;
      // Include every item with positive recorded consumption, regardless of isCompleted
      if (!(eatenQty > 0)) return;

      // Look up current ingredient metadata only as fallback when solved item lacks values
      const ing = findIngredientForLogItem(item, stateObj.ingredients || []);
      const ingMeta = ing || {};
      const servingSize = (typeof item.servingSize === 'number' && Number.isFinite(item.servingSize) && item.servingSize > 0)
        ? item.servingSize
        : ((typeof ingMeta.servingSize === 'number' && Number.isFinite(ingMeta.servingSize) && ingMeta.servingSize > 0)
          ? ingMeta.servingSize
          : 100);
      const servings = eatenQty / servingSize;

      const resolvePrimaryPerServing = (key) => {
        const itemVal = item?.[`${key}PerServing`];
        if (typeof itemVal === 'number' && Number.isFinite(itemVal)) return itemVal;
        const ingVal = ingMeta?.[key];
        if (typeof ingVal === 'number' && Number.isFinite(ingVal)) return ingVal;
        return 0;
      };

      const calPerServ = resolvePrimaryPerServing('calories');
      const proPerServ = resolvePrimaryPerServing('protein');
      const carbPerServ = resolvePrimaryPerServing('carbs');
      const fatPerServ = resolvePrimaryPerServing('fat');

      const scaledItemRef = { ...item, quantity: eatenQty, servings, servingSize };
      const resolveAdditional = (key) => {
        const itemPerServ = parseOptionalNutrient(item?.[`${key}PerServing`]);
        if (itemPerServ !== null) {
          return round2(scaleNutrientByServings(itemPerServ, servings));
        }
        return computeScaledAdditionalNutrient(scaledItemRef, key, ing);
      };

      const itemCalories = servings * calPerServ;
      const itemProtein = servings * proPerServ;
      const itemCarbs = servings * carbPerServ;
      const itemFat = servings * fatPerServ;
      const itemFiber = resolveAdditional('fiber');
      const itemSodium = resolveAdditional('sodium');
      const itemPotassium = resolveAdditional('potassium');

      const plannedQty = (typeof item.plannedQuantity === 'number' && Number.isFinite(item.plannedQuantity) && item.plannedQuantity >= 0)
        ? item.plannedQuantity
        : ((typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity >= 0) ? item.quantity : eatenQty);
      const isCompleted = plannedQty > 0
        ? (plannedQty - eatenQty) < 1e-6
        : (eatenQty > 0);

      items.push({
        mealId: mealId || `meal_${mealIdx}`,
        mealName: meal.name,
        ingredientId: item.id || `ing_${item.name}`,
        ...(item.foodDefinitionId || ing?.id ? { foodDefinitionId: item.foodDefinitionId || ing.id } : {}),
        ingredientName: item.name,
        quantity: eatenQty,
        plannedQuantity: plannedQty,
        eatenQuantity: eatenQty,
        unit: item.unit || ingMeta.unit || 'g',
        servings: Number(servings.toFixed(4)),
        isCompleted,
        isActual: Boolean(item.isActual),
        isCustomFood: false,
        nutrients: {
          calories: Math.round(itemCalories * 100) / 100,
          protein: Math.round(itemProtein * 100) / 100,
          carbs: Math.round(itemCarbs * 100) / 100,
          fiber: itemFiber,
          fat: Math.round(itemFat * 100) / 100,
          sodium: itemSodium,
          potassium: itemPotassium
        }
      });
    });
  });
  return items;
}

function collectCustomFoods(stateObj, claimedKeys = new Set()) {
  if (!stateObj?.customFoods || !Array.isArray(stateObj.customFoods)) {
    return [];
  }
  const eatenItems = stateObj.eatenItems || {};
  const items = [];
  stateObj.customFoods.forEach(cf => {
    const resolved = resolveCustomFoodConsumedQuantity(cf, eatenItems, claimedKeys);
    const { loggedQty, eatenQuantity, ratio } = resolved;
    // Exclude zero-consumption custom foods from snapshots and eaten-item counts
    if (!(eatenQuantity > 0)) return;

    const planRef = stateObj.meals?.length === 1 ? stateObj.meals[0].id : cf.meal;
    const resolvedMeal = resolveMeal(planRef, stateObj.meals);
    const mealId = resolvedMeal ? resolvedMeal.id : null;
    const mealName = resolvedMeal ? resolvedMeal.name : 'Plan';
    const foodDefId = cf.foodDefinitionId || cf.foodDefId || null;

    const baseServings = (typeof cf.servings === 'number' && Number.isFinite(cf.servings) && cf.servings > 0)
      ? cf.servings
      : 1;
    const scaledServings = Number((baseServings * ratio).toFixed(4));
    const isCompleted = loggedQty > 0
      ? (loggedQty - eatenQuantity) < 1e-6
      : (eatenQuantity > 0);

    const scalePrimary = (val) => (typeof val === 'number' && Number.isFinite(val)
      ? Math.round(val * ratio * 100) / 100
      : null);
    const scaleOptional = (val) => {
      const parsed = parseOptionalNutrient(val);
      return parsed !== null ? round2(parsed * ratio) : null;
    };

    items.push({
      mealId,
      mealName,
      ingredientId: cf.id,
      customFoodId: cf.id,
      ...(foodDefId ? { foodDefinitionId: foodDefId } : {}),
      ingredientName: cf.name,
      quantity: eatenQuantity,
      plannedQuantity: loggedQty,
      eatenQuantity,
      unit: cf.unit,
      servings: scaledServings,
      isCompleted,
      isActual: true,
      isCustomFood: true,
      confidence: cf.confidence ? { ...cf.confidence } : null,
      nutrients: {
        calories: scalePrimary(cf.calories),
        protein: scalePrimary(cf.protein),
        carbs: scalePrimary(cf.carbs),
        fiber: scaleOptional(cf.fiber),
        fat: scalePrimary(cf.fat),
        sodium: scaleOptional(cf.sodium),
        potassium: scaleOptional(cf.potassium)
      }
    });
  });
  return items;
}

function collectUnplannedIngredients(stateObj, claimedKeys = new Set()) {
  const entries = collectUnplannedEatenEntries({
    eatenItems: stateObj?.eatenItems || {},
    claimedKeys,
    mealResults: stateObj?.result?.mealResults || [],
    customFoods: stateObj?.customFoods || [],
    knownIngredients: stateObj?.ingredients || []
  });

  return entries.map(entry => {
    const ing = entry.known;
    const ingMeta = ing || {};
    const servingSize = (typeof ingMeta.servingSize === 'number' && Number.isFinite(ingMeta.servingSize) && ingMeta.servingSize > 0)
      ? ingMeta.servingSize
      : 100;
    const eatenQty = entry.eatenQuantity;
    const servings = eatenQty / servingSize;
    const unit = ingMeta.unit || 'g';

    const calPerServ = (typeof ingMeta.calories === 'number' && Number.isFinite(ingMeta.calories)) ? ingMeta.calories : 0;
    const proPerServ = (typeof ingMeta.protein === 'number' && Number.isFinite(ingMeta.protein)) ? ingMeta.protein : 0;
    const carbPerServ = (typeof ingMeta.carbs === 'number' && Number.isFinite(ingMeta.carbs)) ? ingMeta.carbs : 0;
    const fatPerServ = (typeof ingMeta.fat === 'number' && Number.isFinite(ingMeta.fat)) ? ingMeta.fat : 0;

    const scaledItemRef = { quantity: eatenQty, servings, servingSize, unit };
    return {
      mealId: entry.mealId,
      mealName: entry.mealName,
      ingredientId: entry.foodDefId,
      foodDefinitionId: ing?.id || entry.foodDefId,
      ingredientName: ingMeta.name || entry.foodDefId,
      quantity: eatenQty,
      plannedQuantity: 0,
      eatenQuantity: eatenQty,
      unit,
      servings: Number(servings.toFixed(4)),
      isCompleted: true,
      isActual: false,
      isCustomFood: false,
      unplanned: true,
      nutrients: {
        calories: Math.round((servings * calPerServ) * 100) / 100,
        protein: Math.round((servings * proPerServ) * 100) / 100,
        carbs: Math.round((servings * carbPerServ) * 100) / 100,
        fiber: computeScaledAdditionalNutrient(scaledItemRef, 'fiber', ing),
        fat: Math.round((servings * fatPerServ) * 100) / 100,
        sodium: computeScaledAdditionalNutrient(scaledItemRef, 'sodium', ing),
        potassium: computeScaledAdditionalNutrient(scaledItemRef, 'potassium', ing)
      }
    };
  });
}

/**
 * Creates an immutable snapshot from the current consumed nutrition state.
 * Includes every planned meal item with positive consumed quantity (regardless of isCompleted),
 * custom foods scaled by actual consumed ratio (excluding zero-consumption entries),
 * and any unclaimed unplanned eaten entries from state.eatenItems.
 *
 * Totals represent the sum of all known values. totals[k] is null only when zero values
 * for that nutrient are known. totals[k + 'Unknown'] indicates whether any contributing
 * item has an unknown value.
 *
 * Returns null if no solver result, no custom foods, and no eatenItems exist.
 */
export function createIntakeSnapshot(stateObj, dateStr = null, recordedAtStr = null, options = {}) {
  const today = options.todayDate || getLocalDateString();
  const date = dateStr || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(parseDateToMs(date))) {
    return null;
  }
  const recordedAt = recordedAtStr || new Date().toISOString();
  const isLate = typeof options.isLate === 'boolean' ? options.isLate : (date < today);

  const claimedKeys = new Set();
  const eatenIngredients = collectEatenIngredients(stateObj, claimedKeys);
  const customFoodItems = collectCustomFoods(stateObj, claimedKeys);
  const unplannedItems = collectUnplannedIngredients(stateObj, claimedKeys);
  const items = [...eatenIngredients, ...customFoodItems, ...unplannedItems];

  const hasSolverResult = Boolean(stateObj?.result?.mealResults && Array.isArray(stateObj.result.mealResults));
  const hasCustomFoods = Array.isArray(stateObj?.customFoods) && stateObj.customFoods.length > 0;
  const hasEatenItems = Boolean(stateObj?.eatenItems && typeof stateObj.eatenItems === 'object' && Object.keys(stateObj.eatenItems).length > 0);

  // If no solver result, no custom foods, and no eaten items exist, return null
  if (!hasSolverResult && !hasCustomFoods && !hasEatenItems) {
    return null;
  }

  const totals = aggregateNutrientFields(items, TRACKED_NUTRIENTS, {
    getValue: (it, k) => it?.nutrients?.[k],
    roundDecimals: 2
  });
  const mealTotals = aggregateSnapshotMealTotals(items);

  return {
    date,
    recordedAt,
    isLate,
    targets: stateObj?.targets ? { ...stateObj.targets } : null,
    eatenItemCount: items.length,
    items,
    mealTotals,
    totals
  };
}

const SNAPSHOT_COMPARE_TOL = 0.05;

function snapshotNutrientValuesEqual(a, b, tol = SNAPSHOT_COMPARE_TOL) {
  const aValid = typeof a === 'number' && Number.isFinite(a);
  const bValid = typeof b === 'number' && Number.isFinite(b);
  if (!aValid && !bValid) return true;
  if (aValid !== bValid) return false;
  return Math.abs(a - b) <= tol;
}

function buildSnapshotItemSignatureMap(items = []) {
  const map = new Map();
  if (!Array.isArray(items)) return map;
  items.forEach(item => {
    if (!item || typeof item !== 'object') return;
    const kind = item.isCustomFood ? 'cf' : (item.unplanned ? 'unp' : 'ing');
    const id = item.customFoodId || item.ingredientId || item.foodDefinitionId || '';
    const mealKey = item.mealId || item.mealName || '';
    const key = `${kind}:${id}:${mealKey}`;
    const list = map.get(key) || [];
    list.push({
      quantity: typeof item.eatenQuantity === 'number'
        ? item.eatenQuantity
        : (typeof item.quantity === 'number' ? item.quantity : 0),
      unit: typeof item.unit === 'string' ? item.unit.trim().toLowerCase() : '',
      nutrients: item.nutrients || {}
    });
    map.set(key, list);
  });
  // Sort duplicate keys deterministically so comparison is order-independent
  map.forEach(list => {
    list.sort((a, b) => (a.quantity - b.quantity) || a.unit.localeCompare(b.unit));
  });
  return map;
}

/**
 * Compares a persisted daily snapshot against the live canonical consumption state.
 *
 * Compares:
 *  - item counts (`items.length` / `eatenItemCount`)
 *  - all 7 tracked nutrient totals and unknown flags
 *  - per-item consumed quantities and nutrients (keyed by identity + meal, ignoring
 *    timestamps, targets, and display-only metadata edits that don't alter consumption)
 */
export function compareSnapshotToLiveConsumption(savedSnapshot, stateObj, options = {}) {
  const today = options.todayDate || getLocalDateString();
  const dateStr = savedSnapshot?.date || options.dateStr || today;
  const liveSnapshot = createIntakeSnapshot(stateObj, dateStr, savedSnapshot?.recordedAt || null, {
    todayDate: today,
    isLate: Boolean(savedSnapshot?.isLate)
  });

  if (!savedSnapshot || typeof savedSnapshot !== 'object') {
    return {
      isSnapshotted: false,
      isStale: false,
      reasons: [],
      savedCount: 0,
      liveCount: liveSnapshot ? liveSnapshot.items.length : 0,
      savedTotals: null,
      liveTotals: liveSnapshot ? liveSnapshot.totals : null,
      savedCalories: null,
      liveCalories: liveSnapshot?.totals?.calories ?? null,
      deltaCalories: null,
      liveSnapshot
    };
  }

  const savedItems = Array.isArray(savedSnapshot.items) ? savedSnapshot.items : [];
  const liveItems = liveSnapshot && Array.isArray(liveSnapshot.items) ? liveSnapshot.items : [];
  const savedTotals = savedSnapshot.totals || {};
  const liveTotals = liveSnapshot?.totals || {
    calories: 0, protein: 0, carbs: 0, fat: 0,
    fiber: 0, sodium: 0, potassium: 0,
    caloriesUnknown: false, proteinUnknown: false, carbsUnknown: false, fatUnknown: false,
    fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
  };

  const reasons = [];
  const savedCount = typeof savedSnapshot.eatenItemCount === 'number'
    ? savedSnapshot.eatenItemCount
    : savedItems.length;
  const liveCount = liveSnapshot ? liveSnapshot.eatenItemCount : 0;

  if (savedCount !== liveCount || savedItems.length !== liveItems.length) {
    reasons.push('item_count');
  }

  let totalsMismatch = false;
  for (const k of TRACKED_NUTRIENTS) {
    if (
      !snapshotNutrientValuesEqual(savedTotals[k], liveTotals[k]) ||
      Boolean(savedTotals[`${k}Unknown`]) !== Boolean(liveTotals[`${k}Unknown`])
    ) {
      totalsMismatch = true;
      break;
    }
  }
  if (totalsMismatch) {
    reasons.push('totals');
  }

  // Per-item quantity and nutrient comparison (order-independent)
  if (savedItems.length === liveItems.length) {
    const savedMap = buildSnapshotItemSignatureMap(savedItems);
    const liveMap = buildSnapshotItemSignatureMap(liveItems);
    let itemsMismatch = savedMap.size !== liveMap.size;
    if (!itemsMismatch) {
      for (const [key, sList] of savedMap.entries()) {
        const lList = liveMap.get(key);
        if (!lList || lList.length !== sList.length) {
          itemsMismatch = true;
          break;
        }
        for (let i = 0; i < sList.length; i++) {
          const sIt = sList[i];
          const lIt = lList[i];
          if (!snapshotNutrientValuesEqual(sIt.quantity, lIt.quantity, 1e-4) || sIt.unit !== lIt.unit) {
            itemsMismatch = true;
            break;
          }
          for (const k of TRACKED_NUTRIENTS) {
            if (!snapshotNutrientValuesEqual(sIt.nutrients[k], lIt.nutrients[k])) {
              itemsMismatch = true;
              break;
            }
          }
          if (itemsMismatch) break;
        }
        if (itemsMismatch) break;
      }
    }
    if (itemsMismatch) {
      reasons.push('items');
    }
  }

  const savedCalories = typeof savedTotals.calories === 'number' && Number.isFinite(savedTotals.calories)
    ? savedTotals.calories
    : null;
  const liveCalories = typeof liveTotals.calories === 'number' && Number.isFinite(liveTotals.calories)
    ? liveTotals.calories
    : null;
  const deltaCalories = (savedCalories !== null && liveCalories !== null)
    ? Math.round((liveCalories - savedCalories) * 100) / 100
    : null;

  return {
    isSnapshotted: true,
    isStale: reasons.length > 0,
    reasons,
    savedCount,
    liveCount,
    savedTotals,
    liveTotals,
    savedCalories,
    liveCalories,
    deltaCalories,
    liveSnapshot
  };
}

function resolveItemAdditionalNutrients(item, ingredients = [], customFoods = [], { force = false } = {}) {
  const origNutrients = (item?.nutrients && typeof item.nutrients === 'object') ? item.nutrients : {};
  const nextNutrients = { ...origNutrients };

  let ing = findIngredientForLogItem(item, ingredients);
  let matchedCf = null;
  if (item?.isCustomFood && Array.isArray(customFoods)) {
    const cfId = item.customFoodId || item.ingredientId;
    if (cfId) {
      matchedCf = customFoods.find(c => c && c.id === cfId) || null;
    }
    if (!ing && matchedCf && (matchedCf.foodDefinitionId || matchedCf.foodDefId)) {
      ing = findIngredientById(matchedCf.foodDefinitionId || matchedCf.foodDefId, ingredients);
    }
  }

  const nextConfidence = item?.confidence && typeof item.confidence === 'object'
    ? { ...item.confidence }
    : null;

  let itemChanged = !item?.nutrients || typeof item.nutrients !== 'object';
  const missingNutrients = [];

  ADDITIONAL_NUTRIENTS.forEach(k => {
    const rawExisting = origNutrients[k];
    const existingVal = parseOptionalNutrient(rawExisting);

    let computedVal = null;
    if (ing) {
      computedVal = computeScaledAdditionalNutrient(item, k, ing);
    } else if (matchedCf) {
      computedVal = round2(parseOptionalNutrient(matchedCf[k]));
    } else if (!item?.isCustomFood) {
      computedVal = computeScaledAdditionalNutrient(item, k, null);
    }

    let finalVal;
    if (force) {
      if (ing || matchedCf) {
        finalVal = computedVal;
      } else {
        finalVal = existingVal;
      }
    } else {
      finalVal = existingVal !== null ? existingVal : computedVal;
    }

    if (finalVal === null) {
      missingNutrients.push(k);
    }

    if (rawExisting !== finalVal) {
      itemChanged = true;
    }
    nextNutrients[k] = finalVal;

    if (nextConfidence) {
      if (finalVal === null) {
        if (nextConfidence[k] !== 'unknown') {
          nextConfidence[k] = 'unknown';
          itemChanged = true;
        }
      } else if (nextConfidence[k] === 'unknown' || nextConfidence[k] === undefined) {
        nextConfidence[k] = 'known';
        itemChanged = true;
      }
    }
  });

  let unavailableItem = null;
  if (missingNutrients.length > 0) {
    let reason = 'missing_ingredient_data';
    if (item?.isCustomFood) {
      if (ing) reason = 'missing_ingredient_data';
      else if (matchedCf) reason = 'missing_custom_food_data';
      else reason = 'custom_food_without_source_data';
    } else if (!ing) {
      reason = 'ingredient_not_found';
    }
    unavailableItem = {
      ingredientName: item?.ingredientName || item?.name || 'Unknown Item',
      ingredientId: item?.ingredientId || item?.id || null,
      isCustomFood: Boolean(item?.isCustomFood),
      missingNutrients,
      reason
    };
  }

  const updatedItem = {
    ...item,
    nutrients: nextNutrients,
    ...(nextConfidence ? { confidence: nextConfidence } : {})
  };

  return { item: updatedItem, changed: itemChanged, unavailableItem };
}

function shallowEqualRecord(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(k => a[k] === b[k]);
}

function mealTotalsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(k => shallowEqualRecord(a[k], b[k]));
}

/**
 * Retroactively calculates sodium, fiber, and potassium for a single historical
 * food-log snapshot using the existing food database and ingredient-level data.
 *
 * - Preserves date, recordedAt, targets, quantities, servings, and primary macros.
 * - Uses the same scaling & aggregation rules as createIntakeSnapshot().
 * - Preserves null/unknown values where underlying data is unavailable.
 * - Idempotent across repeated runs.
 */
export function recalculateSnapshotNutrients(snapshot, ingredients = [], { customFoods = [], force = false } = {}) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { snapshot, changed: false, unavailable: null };
  }

  let changed = false;
  let updatedItems = snapshot.items;
  const unavailableItems = [];

  if (Array.isArray(snapshot.items)) {
    updatedItems = snapshot.items.map(it => {
      if (!it || typeof it !== 'object') return it;
      const res = resolveItemAdditionalNutrients(it, ingredients, customFoods, { force });
      if (res.changed) changed = true;
      if (res.unavailableItem) unavailableItems.push(res.unavailableItem);
      return res.item;
    });
  }

  let updatedMeals = snapshot.meals;
  if (Array.isArray(snapshot.meals)) {
    updatedMeals = snapshot.meals.map(meal => {
      if (!meal || typeof meal !== 'object') return meal;
      const mealItems = Array.isArray(meal.items)
        ? meal.items.map(it => {
            if (!it || typeof it !== 'object') return it;
            const res = resolveItemAdditionalNutrients(it, ingredients, customFoods, { force });
            if (res.changed) changed = true;
            if (!Array.isArray(snapshot.items) && res.unavailableItem) {
              unavailableItems.push(res.unavailableItem);
            }
            return res.item;
          })
        : meal.items;

      if (Array.isArray(mealItems)) {
        const mealMicros = aggregateNutrientFields(mealItems, ADDITIONAL_NUTRIENTS, {
          getValue: (it, k) => it?.nutrients?.[k] ?? it?.[k],
          roundDecimals: 2
        });
        const nextMeal = { ...meal, items: mealItems, ...mealMicros };
        if (!shallowEqualRecord(meal, nextMeal)) changed = true;
        return nextMeal;
      }
      return meal;
    });
  }

  const origTotals = (snapshot.totals && typeof snapshot.totals === 'object') ? snapshot.totals : {};
  const nextTotals = { ...origTotals };

  if (Array.isArray(updatedItems)) {
    const microTotals = aggregateNutrientFields(updatedItems, ADDITIONAL_NUTRIENTS, {
      getValue: (it, k) => it?.nutrients?.[k],
      roundDecimals: 2
    });
    Object.assign(nextTotals, microTotals);
  } else {
    // Legacy totals-only snapshot without items list: preserve known numbers, keep missing explicitly unknown
    ADDITIONAL_NUTRIENTS.forEach(k => {
      const existing = parseOptionalNutrient(origTotals[k]);
      if (existing !== null) {
        nextTotals[k] = existing;
        nextTotals[`${k}Unknown`] = Boolean(origTotals[`${k}Unknown`]);
      } else {
        nextTotals[k] = null;
        nextTotals[`${k}Unknown`] = true;
      }
    });
  }

  if (!shallowEqualRecord(origTotals, nextTotals)) {
    changed = true;
  }

  let nextMealTotals = snapshot.mealTotals;
  if (Array.isArray(updatedItems)) {
    const computedMealTotals = aggregateSnapshotMealTotals(updatedItems);
    if (!mealTotalsEqual(snapshot.mealTotals, computedMealTotals)) {
      changed = true;
    }
    nextMealTotals = computedMealTotals;
  }

  const missingDailyNutrients = ADDITIONAL_NUTRIENTS.filter(
    k => nextTotals[k] === null || Boolean(nextTotals[`${k}Unknown`])
  );
  let unavailable = null;
  if (missingDailyNutrients.length > 0 || unavailableItems.length > 0) {
    const allNull = ADDITIONAL_NUTRIENTS.every(k => nextTotals[k] === null);
    const reason = !Array.isArray(updatedItems)
      ? 'no_item_breakdown'
      : (allNull ? 'all_items_unavailable' : 'partial_items_unavailable');
    unavailable = {
      date: snapshot.date || null,
      status: allNull ? 'unavailable' : 'partial',
      missingNutrients: missingDailyNutrients,
      reason,
      items: unavailableItems
    };
  }

  if (!changed) {
    return { snapshot, changed: false, unavailable };
  }

  const updatedSnapshot = {
    ...snapshot,
    ...(Array.isArray(updatedItems) ? { items: updatedItems } : {}),
    ...(Array.isArray(updatedMeals) ? { meals: updatedMeals } : {}),
    ...(nextMealTotals !== undefined ? { mealTotals: nextMealTotals } : {}),
    totals: nextTotals
  };

  return { snapshot: updatedSnapshot, changed: true, unavailable };
}

/**
 * Iterates through all historical food-log entries in intakeHistory and retroactively
 * calculates sodium, fiber, and potassium totals from the ingredient database.
 * Reports records that cannot be fully calculated due to unavailable nutritional data.
 * Idempotent and non-mutating on the input map.
 */
export function recalculateIntakeHistory(intakeHistory = {}, ingredients = [], options = {}) {
  if (!intakeHistory || typeof intakeHistory !== 'object' || Array.isArray(intakeHistory)) {
    return {
      intakeHistory: {},
      changed: false,
      processedCount: 0,
      updatedCount: 0,
      unavailableCount: 0,
      unavailableRecords: []
    };
  }

  const updatedHistory = {};
  let processedCount = 0;
  let updatedCount = 0;
  const unavailableRecords = [];

  Object.entries(intakeHistory).forEach(([date, snapshot]) => {
    processedCount++;
    const res = recalculateSnapshotNutrients(snapshot, ingredients, options);
    updatedHistory[date] = res.snapshot;
    if (res.changed) {
      updatedCount++;
    }
    if (res.unavailable) {
      unavailableRecords.push({
        ...res.unavailable,
        date: res.unavailable.date || date
      });
    }
  });

  unavailableRecords.sort((a, b) => String(b.date).localeCompare(String(a.date)));

  return {
    intakeHistory: updatedHistory,
    changed: updatedCount > 0,
    processedCount,
    updatedCount,
    unavailableCount: unavailableRecords.length,
    unavailableRecords
  };
}

/**
 * Records or updates a canonical daily weight measurement in the history map.
 * Enforces exactly one record per calendar date.
 */
export function recordWeightEntry(weightHistory = {}, weightValue, dateStr = null, recordedAtStr = null) {
  const date = dateStr || getLocalDateString();
  const recordedAt = recordedAtStr || new Date().toISOString();
  const weight = Number(weightValue);

  if (isNaN(weight) || weight <= 0) {
    return { error: 'Weight must be a positive number.' };
  }

  const updated = {
    ...weightHistory,
    [date]: {
      weight: Math.round(weight * 100) / 100,
      recordedAt
    }
  };

  return { weightHistory: updated, date, weight };
}

/**
 * Records or updates a daily intake snapshot in the history map.
 * Enforces exactly one snapshot per calendar date and optionally blocks silent overwrites.
 */
export function recordIntakeSnapshot(intakeHistory = {}, snapshot, options = {}) {
  if (!snapshot || !snapshot.date || !snapshot.totals) {
    return { error: 'Invalid intake snapshot.' };
  }

  const allowOverwrite = options.allowOverwrite !== undefined ? Boolean(options.allowOverwrite) : true;
  if (!allowOverwrite && intakeHistory && Object.prototype.hasOwnProperty.call(intakeHistory, snapshot.date)) {
    return {
      error: `A snapshot already exists for ${snapshot.date}.`,
      duplicate: true,
      existingSnapshot: intakeHistory[snapshot.date],
      date: snapshot.date
    };
  }

  const updated = {
    ...intakeHistory,
    [snapshot.date]: JSON.parse(JSON.stringify(snapshot))
  };

  return { intakeHistory: updated, date: snapshot.date };
}
