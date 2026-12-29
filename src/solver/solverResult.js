// SOLVER RESULT: turn raw solver output into plan results
import {
  state,
  ensureId,
  generateId,
  ensureIngredientId,
  resolvePreference
} from '../core/state.js';
import { PRECISION, RAW_INTEGRALITY_TOL } from '../core/precision.js';
import { evaluateIngredientMinQuantity } from '../core/minQuantity.js';
import {
  getPlanningValue,
  summarizeCustomFoodTotals,
  countConsumedCustomFoods,
  combineNutrientTotals,
  resolveMealTotals
} from '../core/customFoods.js';
import { resolveMealItemLock } from '../core/consumptionLock.js';
import { toSinglePlan } from '../core/singlePlan.js';
import { syncPartialServings, normalizePhysicalUnit } from '../core/units.js';
import {
  ALL_NUTRIENTS,
  ADDITIONAL_NUTRIENTS,
  PRIMARY_MACROS,
  parseOptionalNutrient,
  scaleNutrientByServings,
  aggregateNutrientFields,
  evaluateAllNutrientTargets
} from '../core/nutrients.js';
import { findIngredientForLogItem, computeScaledAdditionalNutrient } from '../core/history.js';


export function resolveMealAndIngIds(mealRef, ingRef) {
  let mealId = (mealRef && typeof mealRef === 'object') ? mealRef.id : mealRef;
  let ingId = (ingRef && typeof ingRef === 'object') ? ingRef.id : ingRef;

  if (typeof mealRef === 'number' && state.meals[mealRef]) {
    mealId = ensureId(state.meals[mealRef], 'meal');
  } else if (typeof mealRef === 'string') {
    const foundMeal = state.meals.find(m => m.id === mealRef || m.name === mealRef);
    if (foundMeal) mealId = ensureId(foundMeal, 'meal');
  }

  if (typeof ingRef === 'number' && state.ingredients[ingRef]) {
    ingId = ensureIngredientId(state.ingredients[ingRef], state.ingredients);
  } else if (typeof ingRef === 'string') {
    const foundIng = state.ingredients.find(i => i.id === ingRef || i.name === ingRef || i.foodDefinitionId === ingRef || i.legacyId === ingRef);
    if (foundIng) ingId = ensureIngredientId(foundIng, state.ingredients);
  }

  return { mealId: mealId || String(mealRef), ingId: ingId || String(ingRef) };
}

export function getActualRecord(meal, ing, mealIdx, _ingIdx, customActuals = null) {
  const actuals = customActuals !== null ? customActuals : state.actuals;
  if (!actuals || typeof actuals !== 'object') return null;
  const mealId = meal?.id;
  const ingId = ing?.id;
  const mealName = meal?.name;
  const ingName = ing?.name;

  if (mealId && ingId && actuals[`${mealId}_${ingId}`]) {
    return actuals[`${mealId}_${ingId}`];
  }
  if (ingId && actuals[`${mealIdx}_${ingId}`]) {
    return actuals[`${mealIdx}_${ingId}`];
  }
  if (mealId && ingName && actuals[`${mealId}_${ingName}`]) {
    return actuals[`${mealId}_${ingName}`];
  }
  if (mealName && ingName && actuals[`${mealName}_${ingName}`]) {
    return actuals[`${mealName}_${ingName}`];
  }
  if (ingName && actuals[`${mealIdx}_${ingName}`]) {
    return actuals[`${mealIdx}_${ingName}`];
  }
  return null;
}

export function getEatenItemRecord(meal, ing, mealIdx, _ingIdx, customEatenItems = null) {
  const eatenItems = customEatenItems !== null ? customEatenItems : state.eatenItems;
  if (!eatenItems || typeof eatenItems !== 'object') return null;
  const mealId = meal?.id;
  const ingId = ing?.id;
  const mealName = meal?.name;
  const ingName = ing?.name;

  if (mealId && ingId && eatenItems[`${mealId}_${ingId}`]) {
    return eatenItems[`${mealId}_${ingId}`];
  }
  if (ingId && eatenItems[`${mealIdx}_${ingId}`]) {
    return eatenItems[`${mealIdx}_${ingId}`];
  }
  if (mealId && ingName && eatenItems[`${mealId}_${ingName}`]) {
    return eatenItems[`${mealId}_${ingName}`];
  }
  if (mealName && ingName && eatenItems[`${mealName}_${ingName}`]) {
    return eatenItems[`${mealName}_${ingName}`];
  }
  if (ingName && eatenItems[`${mealIdx}_${ingName}`]) {
    return eatenItems[`${mealIdx}_${ingName}`];
  }
  return null;
}

export function hasAnyEatenItems(customEatenItems = null) {
  const eatenItems = customEatenItems !== null ? customEatenItems : state.eatenItems;
  return Boolean(eatenItems && Object.keys(eatenItems).length > 0);
}

export function extractResults(raw, customState = state, { relaxIntegrality = false } = {}) {
  const targets = customState?.targets || state.targets;
  const targetModes = customState?.targetModes || state.targetModes || {};
  const plan = toSinglePlan({
    meals: customState?.meals || state.meals,
    ingredients: customState?.ingredients || state.ingredients,
    actuals: customState?.actuals || state.actuals || {},
    eatenItems: customState?.eatenItems || state.eatenItems || {},
    customFoods: customState?.customFoods || state.customFoods || []
  });
  const { meals, actuals, eatenItems } = plan;
  const ingredients = (customState?.ingredients || state.ingredients).map((ing) => {
    const resolveNutrient = (nutrient) => {
      const p = getPlanningValue(nutrient, ing);
      if (p !== null) return p;
      const v = ing[nutrient];
      return (v === '' || typeof v === 'undefined' || v === null) ? 0 : Number(v);
    };
    return {
      ...ing,
      id: ensureIngredientId(ing, customState?.ingredients || state.ingredients),
      servingSize: (ing.servingSize === '' || typeof ing.servingSize === 'undefined') ? 100 : Number(ing.servingSize),
      calories: resolveNutrient('calories'),
      protein: resolveNutrient('protein'),
      carbs: resolveNutrient('carbs'),
      fiber: parseOptionalNutrient(ing.fiber),
      fat: resolveNutrient('fat'),
      sodium: parseOptionalNutrient(ing.sodium),
      potassium: parseOptionalNutrient(ing.potassium),
      minServings: (ing.minServings === '' || typeof ing.minServings === 'undefined') ? 0 : Number(ing.minServings),
      maxServings: (ing.maxServings === '' || typeof ing.maxServings === 'undefined') ? 5 : Number(ing.maxServings),
      preference: resolvePreference(ing.preference)
    };
  });

  const cfFoods = plan.customFoods;
  const omittedItems = [];
  const invariantViolations = [];
  const mealResults = meals.map((meal, j) => {
    const items = [];
    let mCal = 0, mPro = 0, mCarb = 0, mFat = 0;

    ingredients.forEach((ing, i) => {
      const actualRec = getActualRecord(meal, ing, j, i, actuals);
      const eatenRec = getEatenItemRecord(meal, ing, j, i, eatenItems);
      const lockInfo = resolveMealItemLock(actualRec, eatenRec);
      const isActual = lockInfo.source === 'actual';
      const isLocked = lockInfo.locked;

      let s = (raw && raw[`x_${i}`]) || 0;
      const z = (raw && raw[`z_${i}`]) || 0;

      if (lockInfo.locked) {
        const lockedQuantity = Number(lockInfo.lockQuantity);
        const plannedQuantity = isActual && typeof actualRec.plannedQuantityAtRecord === 'number'
          ? actualRec.plannedQuantityAtRecord
          : (typeof eatenRec?.plannedQuantity === 'number'
            ? eatenRec.plannedQuantity
            : Math.round((s * ing.servingSize) * 100) / 100);
        const displayQuantity = lockedQuantity;
        const servings = displayQuantity / (ing.servingSize || 100);

        if (isActual || lockedQuantity > PRECISION.MIN_QTY_ZERO_TOL) {
          const itemCal = servings * ing.calories;
          const itemPro = servings * ing.protein;
          const itemCarb = servings * ing.carbs;
          const itemFat = servings * ing.fat;
          const itemFiber = scaleNutrientByServings(ing.fiber, servings);
          const itemSodium = scaleNutrientByServings(ing.sodium, servings);
          const itemPotassium = scaleNutrientByServings(ing.potassium, servings);
          const rawRecEaten = eatenRec
            ? (typeof eatenRec.eatenQuantity === 'number'
              ? eatenRec.eatenQuantity
              : (lockInfo.source === 'eaten' ? lockedQuantity : 0))
            : null;
          const syncedEaten = (rawRecEaten !== null && Number.isFinite(rawRecEaten) && rawRecEaten >= 0)
            ? syncPartialServings({
                plannedPhysical: plannedQuantity,
                eatenPhysical: rawRecEaten,
                servingSize: ing.servingSize || 100,
                plannedServings: plannedQuantity / (ing.servingSize || 100),
                clampEaten: true
              })
            : null;
          const isCompleted = syncedEaten
            ? (syncedEaten.plannedPhysical > 0
              ? (syncedEaten.plannedPhysical - syncedEaten.eatenPhysical) < 1e-6
              : syncedEaten.eatenPhysical > 0)
            : false;

          items.push({
            id: ing.id,
            foodDefinitionId: ing.foodDefinitionId || ing.id,
            mealItemId: generateId('item'),
            mealId: meal.id || `meal_${j}`,
            mealIdx: j,
            name: ing.name,
            quantity: displayQuantity,
            displayQuantity,
            plannedQuantity,
            actualQuantity: isActual ? Number(actualRec.actualQuantity) : null,
            isActual,
            isLocked,
            lockQuantity: lockInfo.lockQuantity,
            isCompleted,
            ...(syncedEaten ? {
              eatenQuantity: syncedEaten.eatenPhysical,
              eatenServings: syncedEaten.eatenServings,
              remainingServings: syncedEaten.remainingServings
            } : {}),
            unit: ing.unit,
            servings,
            servingSize: ing.servingSize,
            calories: itemCal,
            protein: itemPro,
            carbs: itemCarb,
            fiber: itemFiber,
            fat: itemFat,
            sodium: itemSodium,
            potassium: itemPotassium,
            caloriesPerServing: ing.calories,
            proteinPerServing: ing.protein,
            carbsPerServing: ing.carbs,
            fiberPerServing: ing.fiber,
            fatPerServing: ing.fat,
            sodiumPerServing: ing.sodium,
            potassiumPerServing: ing.potassium,
            custom: Boolean(ing.custom),
            selected: servings > PRECISION.SERVING_MIN_EPS || z > 0.5,
            quantityMode: ing.quantityMode || 'continuous',
            availability: ing.availability || 'normal'
          });

          mCal += itemCal;
          mPro += itemPro;
          mCarb += itemCarb;
          mFat += itemFat;
        }
      } else {
        const rawS = s;
        const unitInfo = normalizePhysicalUnit(typeof ing.unit === 'string' ? ing.unit.trim() : '');
        const hasValidServingSize = Number.isFinite(ing.servingSize) && ing.servingSize > 0;
        const rawPlannedQuantity = hasValidServingSize ? rawS * ing.servingSize : 0;

        if (!relaxIntegrality && !hasValidServingSize && Math.abs(rawS) > PRECISION.NUMERICAL_ZERO_EPS) {
          invariantViolations.push({
            id: ing.id,
            name: ing.name,
            mealId: meal.id || `meal_${j}`,
            variable: `x_${i}`,
            rawServings: rawS,
            rawQuantity: null,
            unit: ing.unit || 'g',
            quantityMode: ing.quantityMode || 'continuous',
            minRequired: PRECISION.MIN_INGREDIENT_QTY_G,
            reason: 'invalid_serving_size',
            message: `${ing.name || ing.id} (x_${i}): positive allocation ${rawS} with invalid servingSize ${ing.servingSize}`
          });
          return;
        }

        if (ing.quantityMode === 'discrete' && !relaxIntegrality) {
          if (Math.abs(rawS - Math.round(rawS)) > RAW_INTEGRALITY_TOL) {
            s = Math.round(s);
            if (s < 1) {
              if (rawS > PRECISION.NUMERICAL_ZERO_EPS) {
                omittedItems.push({
                  id: ing.id,
                  mealId: meal.id || `meal_${j}`,
                  name: ing.name,
                  servings: rawS,
                  quantity: rawPlannedQuantity,
                  unit: ing.unit,
                  quantityMode: ing.quantityMode || 'discrete',
                  reason: 'below_discrete_unit'
                });
              }
              return;
            }
          } else {
            s = Math.round(rawS);
          }
        }

        const plannedQuantity = hasValidServingSize ? s * ing.servingSize : 0;

        if (!relaxIntegrality) {
          // For physical units (mass/volume), check exact physical quantity against zero/floor tolerance
          // FIRST so huge servingSize values cannot hide sub-2 g quantities behind SERVING_MIN_EPS.
          if (unitInfo) {
            const minCheck = evaluateIngredientMinQuantity(
              plannedQuantity,
              ing.unit,
              ing.quantityMode || 'continuous'
            );
            if (!minCheck.valid) {
              invariantViolations.push({
                id: ing.id,
                name: ing.name,
                mealId: meal.id || `meal_${j}`,
                variable: `x_${i}`,
                rawServings: rawS,
                rawQuantity: plannedQuantity,
                baseQuantity: minCheck.baseQuantity,
                unit: ing.unit || 'g',
                baseUnit: minCheck.baseUnit,
                quantityMode: ing.quantityMode || 'continuous',
                minRequired: minCheck.minRequiredBase,
                reason: minCheck.reason,
                message: `${ing.name || ing.id} (x_${i}): raw quantity ${plannedQuantity} ${ing.unit || 'g'} violates hard minimum (0 or >= ${minCheck.minRequiredBase} ${minCheck.baseUnit || ing.unit || 'g'})`
              });
              return;
            }
            if (minCheck.excluded) {
              // Zero (or true floating-point noise <= MIN_QTY_ZERO_TOL) is an exclusion state.
              return;
            }
          } else if (s <= PRECISION.NUMERICAL_ZERO_EPS || !(plannedQuantity > 0)) {
            return;
          }
        }

        if (s > PRECISION.NUMERICAL_ZERO_EPS) {
          if (!relaxIntegrality && !(plannedQuantity > 0)) {
            return;
          }
          const displayQuantity = plannedQuantity;
          const isMicroServing = false;

          const itemCal = s * ing.calories;
          const itemPro = s * ing.protein;
          const itemCarb = s * ing.carbs;
          const itemFat = s * ing.fat;
          const itemFiber = scaleNutrientByServings(ing.fiber, s);
          const itemSodium = scaleNutrientByServings(ing.sodium, s);
          const itemPotassium = scaleNutrientByServings(ing.potassium, s);

          items.push({
            id: ing.id,
            foodDefinitionId: ing.foodDefinitionId || ing.id,
            mealItemId: generateId('item'),
            mealId: meal.id || `meal_${j}`,
            mealIdx: j,
            name: ing.name,
            quantity: displayQuantity,
            displayQuantity,
            plannedQuantity,
            actualQuantity: null,
            isActual: false,
            isLocked: false,
            lockQuantity: null,
            isCompleted: false,
            isMicroServing,
            unit: ing.unit,
            servings: s,
            servingSize: ing.servingSize,
            calories: itemCal,
            protein: itemPro,
            carbs: itemCarb,
            fiber: itemFiber,
            fat: itemFat,
            sodium: itemSodium,
            potassium: itemPotassium,
            caloriesPerServing: ing.calories,
            proteinPerServing: ing.protein,
            carbsPerServing: ing.carbs,
            fiberPerServing: ing.fiber,
            fatPerServing: ing.fat,
            sodiumPerServing: ing.sodium,
            potassiumPerServing: ing.potassium,
            custom: Boolean(ing.custom),
            selected: z > 0.5 || s > PRECISION.NUMERICAL_ZERO_EPS,
            quantityMode: ing.quantityMode || 'continuous',
            availability: ing.availability || 'normal'
          });

          mCal += itemCal;
          mPro += itemPro;
          mCarb += itemCarb;
          mFat += itemFat;
        }
      }
    });

    const mealId = meal.id || `meal_${j}`;
    const tgt = (meal.pct / 100) * targets.calories;
    const mealMicros = aggregateNutrientFields(items, ADDITIONAL_NUTRIENTS);
    const optimizedTotals = {
      calories: mCal,
      protein: mPro,
      carbs: mCarb,
      fat: mFat,
      ...mealMicros,
      caloriesUnknown: false,
      proteinUnknown: false,
      carbsUnknown: false,
      fatUnknown: false
    };
    const eatenItemsForExtract = customState?.eatenItems || state.eatenItems || {};
    const resolved = resolveMealTotals(
      { id: mealId, name: meal.name, pct: meal.pct, items, optimizedTotals, targetCalories: tgt },
      cfFoods,
      meals,
      { eatenItems: eatenItemsForExtract }
    );
    return {
      id: mealId,
      name: meal.name,
      pct: meal.pct,
      items,
      calories: resolved.combinedTotals.calories,
      protein: resolved.combinedTotals.protein,
      carbs: resolved.combinedTotals.carbs,
      fat: resolved.combinedTotals.fat,
      fiber: resolved.combinedTotals.fiber,
      sodium: resolved.combinedTotals.sodium,
      potassium: resolved.combinedTotals.potassium,
      caloriesUnknown: resolved.combinedTotals.caloriesUnknown,
      proteinUnknown: resolved.combinedTotals.proteinUnknown,
      carbsUnknown: resolved.combinedTotals.carbsUnknown,
      fatUnknown: resolved.combinedTotals.fatUnknown,
      fiberUnknown: resolved.combinedTotals.fiberUnknown,
      sodiumUnknown: resolved.combinedTotals.sodiumUnknown,
      potassiumUnknown: resolved.combinedTotals.potassiumUnknown,
      optimizedTotals: resolved.optimizedTotals,
      customFoodTotals: resolved.customFoodTotals,
      combinedTotals: resolved.combinedTotals,
      customFoodCount: resolved.assignedCustom.length,
      targetCalories: tgt,
      remainingTargetCalories: resolved.remainingTargetCalories,
      calDeviation: resolved.calDeviation,
      optimizedCalDeviation: resolved.optimizedCalDeviation
    };
  });

  if (!relaxIntegrality && invariantViolations.length > 0) {
    const errMsg = `Minimum ingredient quantity invariant failed (${invariantViolations.length} violation${invariantViolations.length === 1 ? '' : 's'}): ${invariantViolations.map(v => v.message).join('; ')}`;
    const err = new Error(errMsg);
    err.code = 'MIN_QUANTITY_INVARIANT_VIOLATION';
    err.violations = invariantViolations;
    throw err;
  }

  const allMealItems = mealResults.flatMap(m => m.items || []);
  const totalsMicros = aggregateNutrientFields(allMealItems, ADDITIONAL_NUTRIENTS);

  const totals = {
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    ...totalsMicros
  };
  mealResults.forEach(m => {
    totals.calories += m.optimizedTotals.calories;
    totals.protein += m.optimizedTotals.protein;
    totals.carbs += m.optimizedTotals.carbs;
    totals.fat += m.optimizedTotals.fat;
  });

  const deviations = evaluateAllNutrientTargets(totals, targets, { targetModes });

  // Custom food totals — aggregate actual consumed quantities for combined display
  const eatenItemsForExtract = customState?.eatenItems || state.eatenItems || {};
  const customFoodTotals = summarizeCustomFoodTotals(cfFoods, { meals, eatenItems: eatenItemsForExtract });
  const activeCfCount = countConsumedCustomFoods(cfFoods, eatenItemsForExtract);

  // Combined totals: optimizer ingredients + consumed custom food contributions (canonical, no double-counting)
  const combinedTotals = combineNutrientTotals(totals, customFoodTotals, allMealItems.length, activeCfCount);

  // Deviations against ORIGINAL targets (full picture, all 7 nutrients)
  const { combinedDeviations, approximate } = computeCombinedDeviationsAndApprox(combinedTotals, targets, targetModes);

  return {
    mealResults,
    totals,
    deviations,
    customFoodTotals,
    combinedTotals,
    combinedDeviations,
    approximate,
    omittedItems,
    objective: (raw && typeof raw.result === 'number') ? raw.result : 0
  };
}

function computeCombinedDeviationsAndApprox(combinedTotals, targets, targetModes = null) {
  const combinedDeviations = evaluateAllNutrientTargets(combinedTotals, targets, { targetModes });

  const configuredPrimary = PRIMARY_MACROS.filter(m => combinedDeviations[m]?.configured);
  const allMacrosMatch = configuredPrimary.length > 0 && configuredPrimary.every(m => combinedDeviations[m]?.met === true);

  const calAbs = combinedDeviations.calories?.absolute;
  const proPct = combinedDeviations.protein?.percentage;
  const carbPct = combinedDeviations.carbs?.percentage;
  const fatPct = combinedDeviations.fat?.percentage;

  const approximate = !allMacrosMatch && (
    (typeof calAbs === 'number' && Math.abs(calAbs) > 50) ||
    (typeof proPct === 'number' && Math.abs(proPct) > 5) ||
    (typeof carbPct === 'number' && Math.abs(carbPct) > 5) ||
    (typeof fatPct === 'number' && Math.abs(fatPct) > 5)
  );

  return { combinedDeviations, approximate };
}

function shallowEqualFields(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(k => a[k] === b[k]);
}

function deviationsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return ALL_NUTRIENTS.every(k => {
    const ea = a[k];
    const eb = b[k];
    if (!ea || !eb || typeof ea !== 'object' || typeof eb !== 'object') return ea === eb;
    return (
      ea.state === eb.state &&
      ea.mode === eb.mode &&
      ea.status === eb.status &&
      ea.met === eb.met &&
      ea.target === eb.target &&
      ea.absolute === eb.absolute &&
      ea.percentage === eb.percentage
    );
  });
}

/**
 * Retroactively calculates sodium, fiber, and potassium on a persisted solver result
 * (items, meal-level totals, and daily totals) using the exact same aggregation rules
 * as extractResults() while preserving existing primary macros and quantities.
 */
export function recalculateSolverResultMicros(
  resultObj,
  ingredients = [],
  customFoods = [],
  meals = [],
  { force = false } = {}
) {
  if (!resultObj || typeof resultObj !== 'object' || !Array.isArray(resultObj.mealResults)) {
    return { result: resultObj, changed: false };
  }

  let changed = false;
  const updatedMealResults = resultObj.mealResults.map(meal => {
    if (!meal || typeof meal !== 'object') return meal;

    const origItems = Array.isArray(meal.items) ? meal.items : [];
    let mealItemsChanged = false;
    const mappedItems = origItems.map(item => {
      if (!item || typeof item !== 'object') return item;
      const ing = findIngredientForLogItem(item, ingredients);
      const nextItem = { ...item };
      let itemChanged = false;

      ADDITIONAL_NUTRIENTS.forEach(k => {
        const existingPerServ = parseOptionalNutrient(item[`${k}PerServing`]);
        const ingPerServ = ing ? parseOptionalNutrient(ing[k]) : null;
        const nextPerServ = force
          ? (ing ? ingPerServ : existingPerServ)
          : (existingPerServ !== null ? existingPerServ : ingPerServ);

        if (item[`${k}PerServing`] !== nextPerServ) {
          nextItem[`${k}PerServing`] = nextPerServ;
          itemChanged = true;
        }

        const existingVal = parseOptionalNutrient(item[k]);
        const computedVal = computeScaledAdditionalNutrient(
          { ...item, [`${k}PerServing`]: nextPerServ },
          k,
          ing,
          { round: false }
        );
        const nextVal = force
          ? (ing || nextPerServ !== null ? computedVal : existingVal)
          : (existingVal !== null ? existingVal : computedVal);

        if (item[k] !== nextVal) {
          nextItem[k] = nextVal;
          itemChanged = true;
        }
      });

      if (itemChanged) {
        mealItemsChanged = true;
        changed = true;
        return nextItem;
      }
      return item;
    });
    const updatedItems = mealItemsChanged ? mappedItems : origItems;

    const mealMicros = aggregateNutrientFields(updatedItems, ADDITIONAL_NUTRIENTS);
    const baseOptTotals = (meal.optimizedTotals && typeof meal.optimizedTotals === 'object')
      ? meal.optimizedTotals
      : {
        calories: updatedItems.reduce((s, it) => s + (typeof it.calories === 'number' ? it.calories : 0), 0),
        protein: updatedItems.reduce((s, it) => s + (typeof it.protein === 'number' ? it.protein : 0), 0),
        carbs: updatedItems.reduce((s, it) => s + (typeof it.carbs === 'number' ? it.carbs : 0), 0),
        fat: updatedItems.reduce((s, it) => s + (typeof it.fat === 'number' ? it.fat : 0), 0),
        caloriesUnknown: false,
        proteinUnknown: false,
        carbsUnknown: false,
        fatUnknown: false
      };
    const nextOptimizedTotals = { ...baseOptTotals, ...mealMicros };

    const mealInput = {
      ...meal,
      items: updatedItems,
      optimizedTotals: nextOptimizedTotals
    };
    const resolved = resolveMealTotals(mealInput, customFoods, meals);

    const nextMeal = {
      ...meal,
      items: updatedItems,
      fiber: resolved.combinedTotals.fiber,
      sodium: resolved.combinedTotals.sodium,
      potassium: resolved.combinedTotals.potassium,
      fiberUnknown: resolved.combinedTotals.fiberUnknown,
      sodiumUnknown: resolved.combinedTotals.sodiumUnknown,
      potassiumUnknown: resolved.combinedTotals.potassiumUnknown,
      optimizedTotals: resolved.optimizedTotals,
      customFoodTotals: resolved.customFoodTotals,
      combinedTotals: resolved.combinedTotals
    };

    if (
      updatedItems !== origItems ||
      meal.fiber !== nextMeal.fiber ||
      meal.sodium !== nextMeal.sodium ||
      meal.potassium !== nextMeal.potassium ||
      meal.fiberUnknown !== nextMeal.fiberUnknown ||
      meal.sodiumUnknown !== nextMeal.sodiumUnknown ||
      meal.potassiumUnknown !== nextMeal.potassiumUnknown ||
      !shallowEqualFields(meal.optimizedTotals, nextMeal.optimizedTotals) ||
      !shallowEqualFields(meal.customFoodTotals, nextMeal.customFoodTotals) ||
      !shallowEqualFields(meal.combinedTotals, nextMeal.combinedTotals)
    ) {
      changed = true;
      return nextMeal;
    }

    return meal;
  });

  const allMealItems = updatedMealResults.flatMap(m => m.items || []);
  const totalsMicros = aggregateNutrientFields(allMealItems, ADDITIONAL_NUTRIENTS);
  const origTotals = (resultObj.totals && typeof resultObj.totals === 'object') ? resultObj.totals : {};
  const nextTotals = { ...origTotals, ...totalsMicros };

  const cfFoods = Array.isArray(customFoods) ? customFoods : [];
  const eatenItemsForRecalc = state?.eatenItems || {};
  const nextCustomFoodTotals = summarizeCustomFoodTotals(cfFoods, { meals, eatenItems: eatenItemsForRecalc });
  const nextActiveCfCount = countConsumedCustomFoods(cfFoods, eatenItemsForRecalc);
  const nextCombinedTotals = combineNutrientTotals(nextTotals, nextCustomFoodTotals, allMealItems.length, nextActiveCfCount);
  const nextDevStats = (state && state.targets)
    ? computeCombinedDeviationsAndApprox(nextCombinedTotals, state.targets, state.targetModes)
    : null;
  const nextOptDeviations = (state && state.targets)
    ? evaluateAllNutrientTargets(nextTotals, state.targets, { targetModes: state.targetModes })
    : null;

  if (
    !shallowEqualFields(origTotals, nextTotals) ||
    !shallowEqualFields(resultObj.customFoodTotals, nextCustomFoodTotals) ||
    !shallowEqualFields(resultObj.combinedTotals, nextCombinedTotals) ||
    (nextOptDeviations && !deviationsEqual(resultObj.deviations, nextOptDeviations)) ||
    (nextDevStats && !deviationsEqual(resultObj.combinedDeviations, nextDevStats.combinedDeviations)) ||
    (nextDevStats && Boolean(resultObj.approximate) !== nextDevStats.approximate)
  ) {
    changed = true;
  }

  if (!changed) {
    return { result: resultObj, changed: false };
  }

  return {
    result: {
      ...resultObj,
      mealResults: updatedMealResults,
      totals: nextTotals,
      customFoodTotals: nextCustomFoodTotals,
      combinedTotals: nextCombinedTotals,
      ...(nextOptDeviations ? { deviations: nextOptDeviations } : {}),
      ...(nextDevStats ? {
        combinedDeviations: nextDevStats.combinedDeviations,
        approximate: nextDevStats.approximate
      } : {})
    },
    changed: true
  };
}

export function findMealResult(mealId, customResult = null) {
  const res = customResult !== null ? customResult : state.result;
  if (!res?.mealResults) return null;
  return res.mealResults.find(m => m.id === mealId || m.name === mealId) || null;
}

export function findResultItem(mealId, ingId, customResult = null) {
  const meal = findMealResult(mealId, customResult);
  if (!meal) return null;
  return meal.items.find(it => it.id === ingId || it.name === ingId) || null;
}
