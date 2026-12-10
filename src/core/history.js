// ══════════════════════════════════════════
// HISTORY — Pure Snapshot & Longitudinal Data Management
// ══════════════════════════════════════════

import { getLocalDateString } from './stats.js';
import { resolveMeal } from './customFoods.js';
import { ALL_NUTRIENTS, parseOptionalNutrient, scaleNutrientByServings } from './nutrients.js';

const TRACKED_NUTRIENTS = ALL_NUTRIENTS;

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
      const ing = (stateObj.ingredients || []).find(i => i.id === item.id || i.name === item.name);
      const ingMeta = ing || {};
      const servingSize = (item.servingSize && item.servingSize > 0) ? item.servingSize : (ingMeta.servingSize || 100);
      const servings = typeof item.servings === 'number' ? item.servings : (item.quantity / servingSize);

      const calPerServ = typeof ingMeta.calories === 'number' ? ingMeta.calories : (typeof item.caloriesPerServing === 'number' ? item.caloriesPerServing : 0);
      const proPerServ = typeof ingMeta.protein === 'number' ? ingMeta.protein : (typeof item.proteinPerServing === 'number' ? item.proteinPerServing : 0);
      const carbPerServ = typeof ingMeta.carbs === 'number' ? ingMeta.carbs : (typeof item.carbsPerServing === 'number' ? item.carbsPerServing : 0);
      const fatPerServ = typeof ingMeta.fat === 'number' ? ingMeta.fat : (typeof item.fatPerServing === 'number' ? item.fatPerServing : 0);

      const resolveOptPerServ = (k) => (ing
        ? parseOptionalNutrient(ing[k])
        : parseOptionalNutrient(item[`${k}PerServing`]));
      const fibPerServ = resolveOptPerServ('fiber');
      const sodPerServ = resolveOptPerServ('sodium');
      const potPerServ = resolveOptPerServ('potassium');

      const itemCalories = servings * calPerServ;
      const itemProtein = servings * proPerServ;
      const itemCarbs = servings * carbPerServ;
      const itemFat = servings * fatPerServ;
      const itemFiber = scaleNutrientByServings(fibPerServ, servings);
      const itemSodium = scaleNutrientByServings(sodPerServ, servings);
      const itemPotassium = scaleNutrientByServings(potPerServ, servings);

      const round2 = (v) => (v !== null ? Math.round(v * 100) / 100 : null);

      items.push({
        mealId: item.mealId || meal.id || `meal_${mealIdx}`,
        mealName: meal.name,
        ingredientId: item.id || `ing_${item.name}`,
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
          fiber: round2(itemFiber),
          fat: Math.round(itemFat * 100) / 100,
          sodium: round2(itemSodium),
          potassium: round2(itemPotassium)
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

    return {
      mealId,
      mealName,
      ingredientId: cf.id,
      customFoodId: cf.id,
      ingredientName: cf.name,
      quantity: cf.amount,
      unit: cf.unit,
      servings: 1,
      isEaten: true,
      isActual: true,
      isCustomFood: true,
      confidence: cf.confidence ? { ...cf.confidence } : null,
      nutrients: {
        calories: typeof cf.calories === 'number' ? Math.round(cf.calories * 100) / 100 : null,
        protein: typeof cf.protein === 'number' ? Math.round(cf.protein * 100) / 100 : null,
        carbs: typeof cf.carbs === 'number' ? Math.round(cf.carbs * 100) / 100 : null,
        fiber: parseOptionalNutrient(cf.fiber) !== null ? Math.round(parseOptionalNutrient(cf.fiber) * 100) / 100 : null,
        fat: typeof cf.fat === 'number' ? Math.round(cf.fat * 100) / 100 : null,
        sodium: parseOptionalNutrient(cf.sodium) !== null ? Math.round(parseOptionalNutrient(cf.sodium) * 100) / 100 : null,
        potassium: parseOptionalNutrient(cf.potassium) !== null ? Math.round(parseOptionalNutrient(cf.potassium) * 100) / 100 : null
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
export function createIntakeSnapshot(stateObj, dateStr = null, recordedAtStr = null) {
  const date = dateStr || getLocalDateString();
  const recordedAt = recordedAtStr || new Date().toISOString();

  const eatenIngredients = collectEatenIngredients(stateObj);
  const customFoodItems = collectCustomFoods(stateObj);
  const items = [...eatenIngredients, ...customFoodItems];

  const hasSolverResult = Boolean(stateObj?.result?.mealResults && Array.isArray(stateObj.result.mealResults));
  const hasCustomFoods = Array.isArray(stateObj?.customFoods) && stateObj.customFoods.length > 0;

  // If no solver result and no custom foods exist, return null
  if (!hasSolverResult && !hasCustomFoods) {
    return null;
  }

  // If solver result existed or custom foods array existed but 0 items were eaten/logged
  if (items.length === 0) {
    const emptyTotals = {};
    TRACKED_NUTRIENTS.forEach(m => {
      emptyTotals[m] = 0;
      emptyTotals[`${m}Unknown`] = false;
    });
    return {
      date,
      recordedAt,
      targets: stateObj?.targets ? { ...stateObj.targets } : null,
      eatenItemCount: 0,
      items: [],
      totals: emptyTotals
    };
  }

  const knownTotals = {};
  const hasKnown = {};
  const hasUnknown = {};
  TRACKED_NUTRIENTS.forEach(m => {
    knownTotals[m] = 0;
    hasKnown[m] = false;
    hasUnknown[m] = false;
  });

  items.forEach(it => {
    TRACKED_NUTRIENTS.forEach(m => {
      const v = it.nutrients ? it.nutrients[m] : null;
      if (typeof v === 'number' && Number.isFinite(v)) {
        knownTotals[m] += v;
        hasKnown[m] = true;
      } else {
        hasUnknown[m] = true;
      }
    });
  });

  const totals = {};
  TRACKED_NUTRIENTS.forEach(m => {
    totals[m] = hasKnown[m] ? Math.round(knownTotals[m] * 100) / 100 : null;
    totals[`${m}Unknown`] = Boolean(hasUnknown[m]);
  });

  return {
    date,
    recordedAt,
    targets: stateObj?.targets ? { ...stateObj.targets } : null,
    eatenItemCount: items.length,
    items,
    totals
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
 * Enforces exactly one snapshot per calendar date.
 */
export function recordIntakeSnapshot(intakeHistory = {}, snapshot) {
  if (!snapshot || !snapshot.date || !snapshot.totals) {
    return { error: 'Invalid intake snapshot.' };
  }

  const updated = {
    ...intakeHistory,
    [snapshot.date]: JSON.parse(JSON.stringify(snapshot))
  };

  return { intakeHistory: updated, date: snapshot.date };
}
