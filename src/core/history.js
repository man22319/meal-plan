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
    const mealName = item.mealName || 'Unassigned';
    const mealKey = mealId || mealName || 'unassigned';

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

function collectEatenIngredients(stateObj) {
  if (!stateObj?.result?.mealResults || !Array.isArray(stateObj.result.mealResults)) {
    return [];
  }
  const items = [];
  stateObj.result.mealResults.forEach((meal, mealIdx) => {
    if (!meal.items || !Array.isArray(meal.items)) return;

    meal.items.forEach(item => {
      // Only snapshot items that have been explicitly marked EATEN
      if (!item.isEaten) return;

      // Look up current ingredient metadata to freeze nutrient values
      const ing = findIngredientForLogItem(item, stateObj.ingredients || []);
      const ingMeta = ing || {};
      const servingSize = (item.servingSize && item.servingSize > 0) ? item.servingSize : (ingMeta.servingSize || 100);
      const servings = typeof item.servings === 'number' ? item.servings : (item.quantity / servingSize);

      const calPerServ = typeof ingMeta.calories === 'number' ? ingMeta.calories : (typeof item.caloriesPerServing === 'number' ? item.caloriesPerServing : 0);
      const proPerServ = typeof ingMeta.protein === 'number' ? ingMeta.protein : (typeof item.proteinPerServing === 'number' ? item.proteinPerServing : 0);
      const carbPerServ = typeof ingMeta.carbs === 'number' ? ingMeta.carbs : (typeof item.carbsPerServing === 'number' ? item.carbsPerServing : 0);
      const fatPerServ = typeof ingMeta.fat === 'number' ? ingMeta.fat : (typeof item.fatPerServing === 'number' ? item.fatPerServing : 0);

      const scaledItemRef = { ...item, servings, servingSize };
      const itemCalories = servings * calPerServ;
      const itemProtein = servings * proPerServ;
      const itemCarbs = servings * carbPerServ;
      const itemFat = servings * fatPerServ;
      const itemFiber = computeScaledAdditionalNutrient(scaledItemRef, 'fiber', ing);
      const itemSodium = computeScaledAdditionalNutrient(scaledItemRef, 'sodium', ing);
      const itemPotassium = computeScaledAdditionalNutrient(scaledItemRef, 'potassium', ing);

      items.push({
        mealId: item.mealId || meal.id || `meal_${mealIdx}`,
        mealName: meal.name,
        ingredientId: item.id || `ing_${item.name}`,
        ...(item.foodDefinitionId || ing?.id ? { foodDefinitionId: item.foodDefinitionId || ing.id } : {}),
        ingredientName: item.name,
        quantity: item.quantity,
        unit: item.unit || ingMeta.unit || 'g',
        servings: Number(servings.toFixed(4)),
        isEaten: true,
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

function collectCustomFoods(stateObj) {
  if (!stateObj?.customFoods || !Array.isArray(stateObj.customFoods)) {
    return [];
  }
  return stateObj.customFoods.map(cf => {
    const resolvedMeal = resolveMeal(cf.meal, stateObj.meals);
    const mealId = resolvedMeal ? resolvedMeal.id : null;
    const mealName = resolvedMeal ? resolvedMeal.name : 'Unassigned';
    const foodDefId = cf.foodDefinitionId || cf.foodDefId || null;

    return {
      mealId,
      mealName,
      ingredientId: cf.id,
      customFoodId: cf.id,
      ...(foodDefId ? { foodDefinitionId: foodDefId } : {}),
      ingredientName: cf.name,
      quantity: cf.amount,
      unit: cf.unit,
      servings: typeof cf.servings === 'number' && Number.isFinite(cf.servings) ? cf.servings : 1,
      isEaten: true,
      isActual: true,
      isCustomFood: true,
      confidence: cf.confidence ? { ...cf.confidence } : null,
      nutrients: {
        calories: typeof cf.calories === 'number' ? Math.round(cf.calories * 100) / 100 : null,
        protein: typeof cf.protein === 'number' ? Math.round(cf.protein * 100) / 100 : null,
        carbs: typeof cf.carbs === 'number' ? Math.round(cf.carbs * 100) / 100 : null,
        fiber: round2(parseOptionalNutrient(cf.fiber)),
        fat: typeof cf.fat === 'number' ? Math.round(cf.fat * 100) / 100 : null,
        sodium: round2(parseOptionalNutrient(cf.sodium)),
        potassium: round2(parseOptionalNutrient(cf.potassium))
      }
    };
  });
}

/**
 * Creates an immutable snapshot from the current solver result state and custom foods.
 * Only captures solver items marked EATEN along with all day-specific custom foods.
 *
 * Totals represent the sum of all known values. totals[k] is null only when zero values
 * for that nutrient are known. totals[k + 'Unknown'] indicates whether any contributing
 * item has an unknown value.
 *
 * Returns null if neither solver results nor custom foods exist.
 */
export function createIntakeSnapshot(stateObj, dateStr = null, recordedAtStr = null, options = {}) {
  const today = options.todayDate || getLocalDateString();
  const date = dateStr || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(parseDateToMs(date))) {
    return null;
  }
  const recordedAt = recordedAtStr || new Date().toISOString();
  const isLate = typeof options.isLate === 'boolean' ? options.isLate : (date < today);

  const eatenIngredients = collectEatenIngredients(stateObj);
  const customFoodItems = collectCustomFoods(stateObj);
  const items = [...eatenIngredients, ...customFoodItems];

  const hasSolverResult = Boolean(stateObj?.result?.mealResults && Array.isArray(stateObj.result.mealResults));
  const hasCustomFoods = Array.isArray(stateObj?.customFoods) && stateObj.customFoods.length > 0;

  // If no solver result and no custom foods exist, return null
  if (!hasSolverResult && !hasCustomFoods) {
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
