// SOLVER RESULT: turn raw solver output into plan results
import {
  state,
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
  resolvePlanTotals
} from '../core/customFoods.js';
import { resolveItemLock } from '../core/consumptionLock.js';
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


export function resolveIngId(ingRef) {
  let ingId = (ingRef && typeof ingRef === 'object') ? ingRef.id : ingRef;

  if (typeof ingRef === 'number' && state.ingredients[ingRef]) {
    ingId = ensureIngredientId(state.ingredients[ingRef], state.ingredients);
  } else if (typeof ingRef === 'string') {
    const foundIng = state.ingredients.find(i => i.id === ingRef || i.name === ingRef || i.foodDefinitionId === ingRef);
    if (foundIng) ingId = ensureIngredientId(foundIng, state.ingredients);
  }

  return ingId || String(ingRef);
}

export function getActualRecord(ing, customActuals = null) {
  const actuals = customActuals !== null ? customActuals : state.actuals;
  if (!actuals || typeof actuals !== 'object' || !ing) return null;
  if (ing.id && actuals[ing.id]) return actuals[ing.id];
  return null;
}

export function getEatenItemRecord(ing, customEatenItems = null) {
  const eatenItems = customEatenItems !== null ? customEatenItems : state.eatenItems;
  if (!eatenItems || typeof eatenItems !== 'object' || !ing) return null;
  if (ing.id && eatenItems[ing.id]) return eatenItems[ing.id];
  return null;
}

export function hasAnyEatenItems(customEatenItems = null) {
  const eatenItems = customEatenItems !== null ? customEatenItems : state.eatenItems;
  return Boolean(eatenItems && Object.keys(eatenItems).length > 0);
}

export function extractResults(raw, customState = state, { relaxIntegrality = false } = {}) {
  const targets = customState?.targets || state.targets;
  const targetModes = customState?.targetModes || state.targetModes || {};
  const actuals = customState?.actuals || state.actuals || {};
  const eatenItems = customState?.eatenItems || state.eatenItems || {};
  const cfFoods = customState?.customFoods || state.customFoods || [];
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

  const omittedItems = [];
  const invariantViolations = [];
  const items = [];
  let pCal = 0, pPro = 0, pCarb = 0, pFat = 0;

  ingredients.forEach((ing, i) => {
    const actualRec = getActualRecord(ing, actuals);
    const eatenRec = getEatenItemRecord(ing, eatenItems);
    const lockInfo = resolveItemLock(actualRec, eatenRec);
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
              clampEaten: !isActual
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
          itemId: generateId('item'),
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

        pCal += itemCal;
        pPro += itemPro;
        pCarb += itemCarb;
        pFat += itemFat;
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
          itemId: generateId('item'),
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

        pCal += itemCal;
        pPro += itemPro;
        pCarb += itemCarb;
        pFat += itemFat;
      }
    }
  });

  if (!relaxIntegrality && invariantViolations.length > 0) {
    const errMsg = `Minimum ingredient quantity invariant failed (${invariantViolations.length} violation${invariantViolations.length === 1 ? '' : 's'}): ${invariantViolations.map(v => v.message).join('; ')}`;
    const err = new Error(errMsg);
    err.code = 'MIN_QUANTITY_INVARIANT_VIOLATION';
    err.violations = invariantViolations;
    throw err;
  }

  const targetCalories = targets.calories;
  const totalsMicros = aggregateNutrientFields(items, ADDITIONAL_NUTRIENTS);
  const totals = {
    calories: pCal,
    protein: pPro,
    carbs: pCarb,
    fat: pFat,
    ...totalsMicros,
    caloriesUnknown: false,
    proteinUnknown: false,
    carbsUnknown: false,
    fatUnknown: false
  };

  const resolved = resolvePlanTotals(
    { items, optimizedTotals: totals, targetCalories },
    cfFoods,
    { eatenItems }
  );

  const deviations = evaluateAllNutrientTargets(totals, targets, { targetModes });
  const customFoodTotals = resolved.customFoodTotals;
  const combinedTotals = resolved.combinedTotals;
  const { combinedDeviations, approximate } = computeCombinedDeviationsAndApprox(combinedTotals, targets, targetModes);

  return {
    items,
    totals,
    optimizedTotals: resolved.optimizedTotals,
    deviations,
    customFoodTotals,
    combinedTotals,
    combinedDeviations,
    customFoodCount: resolved.assignedCustom.length,
    targetCalories,
    remainingTargetCalories: resolved.remainingTargetCalories,
    calDeviation: resolved.calDeviation,
    optimizedCalDeviation: resolved.optimizedCalDeviation,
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
 * (items and plan totals) using the exact same aggregation rules as extractResults()
 * while preserving existing primary macros and quantities.
 */
export function recalculateSolverResultMicros(
  resultObj,
  ingredients = [],
  customFoods = [],
  { force = false } = {}
) {
  if (!resultObj || typeof resultObj !== 'object' || !Array.isArray(resultObj.items)) {
    return { result: resultObj, changed: false };
  }

  let changed = false;
  const origItems = resultObj.items;
  let itemsChanged = false;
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
      itemsChanged = true;
      changed = true;
      return nextItem;
    }
    return item;
  });
  const updatedItems = itemsChanged ? mappedItems : origItems;

  const totalsMicros = aggregateNutrientFields(updatedItems, ADDITIONAL_NUTRIENTS);
  const origTotals = (resultObj.totals && typeof resultObj.totals === 'object') ? resultObj.totals : {};
  const nextTotals = { ...origTotals, ...totalsMicros };

  const cfFoods = Array.isArray(customFoods) ? customFoods : [];
  const eatenItemsForRecalc = state?.eatenItems || {};
  const nextCustomFoodTotals = summarizeCustomFoodTotals(cfFoods, { eatenItems: eatenItemsForRecalc });
  const nextActiveCfCount = countConsumedCustomFoods(cfFoods, eatenItemsForRecalc);
  const nextCombinedTotals = combineNutrientTotals(nextTotals, nextCustomFoodTotals, updatedItems.length, nextActiveCfCount);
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
      items: updatedItems,
      totals: nextTotals,
      optimizedTotals: nextTotals,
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

export function findResultItem(ingId, customResult = null) {
  const res = customResult !== null ? customResult : state.result;
  if (!Array.isArray(res?.items)) return null;
  return res.items.find(it => it.id === ingId || it.name === ingId) || null;
}
