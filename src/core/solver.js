// ══════════════════════════════════════════
// SOLVER — MILP model construction + invocation
// ══════════════════════════════════════════
// Uses javascript-lp-solver (loaded as global `solver` via vendor script).
// Mixed-Integer Linear Programming with binary selection variables (z_ij),
// serving bounds (minServings / maxServings), meal ingredient limits,
// deviation linearization with d+/d- auxiliary variables,
// and immutable actual portion observation locking.

import { state, ensureId, generateId, copyMeal, ensureIngredientId } from './state.js';
import { Validation } from './validation.js';
import { PRECISION } from './precision.js';
import {
  getRemainingTargets,
  getRemainingMealTarget,
  getPlanningValue,
  summarizeCustomFoodTotals,
  combineNutrientTotals,
  resolveMealTotals
} from './customFoods.js';
import { distributeConsolidatedEaten } from './consumption.js';
import {
  ADDITIONAL_NUTRIENTS,
  parseOptionalNutrient,
  scaleNutrientByServings,
  aggregateNutrientFields
} from './nutrients.js';

/**
 * Validates whether a solver-generated allocation is practically meaningful.
 * Separate rules apply for continuous and discrete ingredients:
 * - Continuous ingredients in g or mL require at least MIN_MEANINGFUL_CONTINUOUS_QTY (2 g or 2 mL).
 * - Discrete ingredients require at least 1 discrete unit.
 * Manual recorded observations (isActual or isEaten) intentionally bypass this constraint.
 *
 * @param {number} quantity - Physical quantity in ingredient units
 * @param {string} unit - 'g', 'mL', etc.
 * @param {string} quantityMode - 'continuous' or 'discrete'
 * @returns {boolean} True if meaningful solver quantity
 */
export function isMeaningfulSolverQuantity(quantity, unit = 'g', quantityMode = 'continuous') {
  if (typeof quantity !== 'number' || isNaN(quantity) || quantity <= 0) {
    return false;
  }
  if (quantityMode === 'discrete') {
    return quantity >= 1;
  }
  const u = (unit || 'g').trim().toLowerCase();
  if (u === 'g' || u === 'ml') {
    return quantity >= PRECISION.MIN_MEANINGFUL_CONTINUOUS_QTY;
  }
  return quantity >= PRECISION.MIN_MEANINGFUL_CONTINUOUS_QTY;
}

export function calculateMacroCalories(pOrObj, carbs, fat) {
  if (typeof pOrObj === 'object' && pOrObj !== null) {
    const p = Number(pOrObj.protein) || 0;
    const c = Number(pOrObj.carbs) || 0;
    const f = Number(pOrObj.fat) || 0;
    return 4 * p + 4 * c + 9 * f;
  }
  const p = Number(pOrObj) || 0;
  const c = Number(carbs) || 0;
  const f = Number(fat) || 0;
  return 4 * p + 4 * c + 9 * f;
}

export function calculateMacroCalorieDelta(dPOrObj, dCarbs, dFat) {
  if (typeof dPOrObj === 'object' && dPOrObj !== null) {
    const dp = Number(dPOrObj.protein ?? dPOrObj.dP) || 0;
    const dc = Number(dPOrObj.carbs ?? dPOrObj.dC) || 0;
    const df = Number(dPOrObj.fat ?? dPOrObj.dF) || 0;
    return 4 * dp + 4 * dc + 9 * df;
  }
  const dp = Number(dPOrObj) || 0;
  const dc = Number(dCarbs) || 0;
  const df = Number(dFat) || 0;
  return 4 * dp + 4 * dc + 9 * df;
}

export const calcMacroCalories = calculateMacroCalories;
export const calcMacroCalorieDelta = calculateMacroCalorieDelta;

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

function findMealResult(mealId, customResult = null) {
  const res = customResult !== null ? customResult : state.result;
  if (!res?.mealResults) return null;
  return res.mealResults.find(m => m.id === mealId || m.name === mealId) || null;
}

function findResultItem(mealId, ingId, customResult = null) {
  const meal = findMealResult(mealId, customResult);
  if (!meal) return null;
  return meal.items.find(it => it.id === ingId || it.name === ingId) || null;
}

export function extractResults(raw, customState = state) {
  const targets = customState?.targets || state.targets;
  const meals = customState?.meals || state.meals;
  const actuals = customState?.actuals || state.actuals || {};
  const eatenItems = customState?.eatenItems || state.eatenItems || {};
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
      maxServings: (ing.maxServings === '' || typeof ing.maxServings === 'undefined') ? 5 : Number(ing.maxServings)
    };
  });

  const cfFoods = customState?.customFoods || state.customFoods || [];
  const mealResults = meals.map((meal, j) => {
    const items = [];
    let mCal = 0, mPro = 0, mCarb = 0, mFat = 0;

    ingredients.forEach((ing, i) => {
      const actualRec = getActualRecord(meal, ing, j, i, actuals);
      const eatenRec = getEatenItemRecord(meal, ing, j, i, eatenItems);
      const isActual = Boolean(actualRec && typeof actualRec.actualQuantity === 'number');
      const isEaten = Boolean(eatenRec && typeof eatenRec.quantity === 'number');

      let s = (raw && raw[`x_${i}_${j}`]) || 0;
      const z = (raw && raw[`z_${i}_${j}`]) || 0;

      if (isActual || isEaten) {
        const lockedQuantity = isActual ? Number(actualRec.actualQuantity) : Number(eatenRec.quantity);
        const plannedQuantity = isActual && typeof actualRec.plannedQuantityAtRecord === 'number'
          ? actualRec.plannedQuantityAtRecord
          : (typeof eatenRec?.plannedQuantity === 'number'
            ? eatenRec.plannedQuantity
            : Math.round((s * ing.servingSize) * 100) / 100);
        const displayQuantity = lockedQuantity;
        const servings = displayQuantity / (ing.servingSize || 100);

        if (servings > PRECISION.SERVING_MIN_EPS || z > 0.5 || lockedQuantity > 0) {
          const itemCal = servings * ing.calories;
          const itemPro = servings * ing.protein;
          const itemCarb = servings * ing.carbs;
          const itemFat = servings * ing.fat;
          const itemFiber = scaleNutrientByServings(ing.fiber, servings);
          const itemSodium = scaleNutrientByServings(ing.sodium, servings);
          const itemPotassium = scaleNutrientByServings(ing.potassium, servings);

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
            isEaten,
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
        if (ing.quantityMode === 'discrete') {
          s = Math.round(s);
        }
        if (s > PRECISION.SERVING_MIN_EPS) {
          const plannedQuantity = s * ing.servingSize;
          const displayQuantity = plannedQuantity;

          // Exclude meaningless solver-generated micro-servings (e.g. 0g, 1g, or discrete < 1)
          if (!isMeaningfulSolverQuantity(plannedQuantity, ing.unit, ing.quantityMode)) {
            return;
          }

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
            isEaten: false,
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
            selected: z > 0.5,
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
    const resolved = resolveMealTotals(
      { id: mealId, name: meal.name, pct: meal.pct, items, optimizedTotals, targetCalories: tgt },
      cfFoods,
      meals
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

  const deviations = {};
  ['calories', 'protein', 'carbs', 'fat'].forEach(m => {
    const absDev = totals[m] - targets[m];
    const pctDev = targets[m] > 0 ? (absDev / targets[m]) * 100 : 0;
    deviations[m] = {
      absolute: absDev,
      percentage: pctDev
    };
  });

  // Custom food totals — aggregate from state for combined display
  const customFoodTotals = summarizeCustomFoodTotals(cfFoods, { meals });

  // Combined totals: optimizer ingredients + custom food contributions (canonical, no double-counting)
  const combinedTotals = combineNutrientTotals(totals, customFoodTotals, allMealItems.length, cfFoods.length);

  // Deviations against ORIGINAL targets (full picture)
  const combinedDeviations = {};
  ['calories', 'protein', 'carbs', 'fat'].forEach(m => {
    const val = combinedTotals[m];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      combinedDeviations[m] = { absolute: 0, percentage: 0 };
    } else {
      const absDev = val - targets[m];
      const pctDev = targets[m] > 0 ? (absDev / targets[m]) * 100 : 0;
      combinedDeviations[m] = {
        absolute: absDev,
        percentage: pctDev
      };
    }
  });

  // Check whether nutritional solution is approximate due to constraints
  const approximate =
    Math.abs(combinedDeviations.calories.absolute) > 50 ||
    Math.abs(combinedDeviations.protein.percentage) > 5 ||
    Math.abs(combinedDeviations.carbs.percentage) > 5 ||
    Math.abs(combinedDeviations.fat.percentage) > 5;

  return {
    mealResults,
    totals,
    deviations,
    customFoodTotals,
    combinedTotals,
    combinedDeviations,
    approximate,
    objective: (raw && typeof raw.result === 'number') ? raw.result : 0
  };
}

export function solveModel(customState = state, { validate = false, relaxIntegrality = false } = {}) {
  if (validate) {
    const errors = Validation.validateAll(customState);
    if (errors.length > 0) {
      return { feasible: false, objective: Infinity, raw: null, result: null, errors };
    }
  }

  const targets = customState.targets || state.targets;
  const meals = customState.meals || state.meals;
  const weights = customState.weights || state.weights;
  const penalties = customState.penalties || state.penalties;
  const mealConstraints = customState.mealConstraints || state.mealConstraints;
  const actuals = customState.actuals || {};
  const eatenItems = customState.eatenItems || {};

  const ingredients = (customState.ingredients || state.ingredients).map((ing) => {
    const resolveNutrient = (nutrient) => {
      const p = getPlanningValue(nutrient, ing);
      if (p !== null) return p;
      const v = ing[nutrient];
      return (v === '' || typeof v === 'undefined' || v === null) ? 0 : Number(v);
    };
    return {
      ...ing,
      id: ensureIngredientId(ing, customState.ingredients || state.ingredients),
      servingSize: (ing.servingSize === '' || typeof ing.servingSize === 'undefined') ? 100 : Number(ing.servingSize),
      calories: resolveNutrient('calories'),
      protein: resolveNutrient('protein'),
      carbs: resolveNutrient('carbs'),
      fiber: parseOptionalNutrient(ing.fiber),
      fat: resolveNutrient('fat'),
      sodium: parseOptionalNutrient(ing.sodium),
      potassium: parseOptionalNutrient(ing.potassium),
      minServings: (ing.minServings === '' || typeof ing.minServings === 'undefined') ? 0 : Number(ing.minServings),
      maxServings: (ing.maxServings === '' || typeof ing.maxServings === 'undefined') ? 5 : Number(ing.maxServings)
    };
  });

  const macros = ['calories', 'protein', 'carbs', 'fat'];
  const mw = [weights.calories, weights.protein, weights.carbs, weights.fat];

  const simplicityPenalty = (penalties && typeof penalties.simplicity === 'number') ? penalties.simplicity : 0.0005;
  const quantityPenalty = (penalties && typeof penalties.quantity === 'number') ? penalties.quantity : 0.00001;

  const minIngPerMeal = mealConstraints && typeof mealConstraints.minIngredients === 'number' ? mealConstraints.minIngredients : 0;
  const maxIngPerMeal = mealConstraints && typeof mealConstraints.maxIngredients === 'number' ? mealConstraints.maxIngredients : 0;

  // Determine if discrete integer/binary selection constraints are actively required
  const needsBinaries = (minIngPerMeal > 1) ||
                        (maxIngPerMeal > 0 && maxIngPerMeal < ingredients.length) ||
                        ingredients.some(ing => typeof ing.minServings === 'number' && ing.minServings > 0);

  const hasDiscrete = ingredients.some(ing => ing.quantityMode === 'discrete');

  const model = {
    optimize: 'cost',
    opType: 'min',
    constraints: {},
    variables: {},
    options: {
      timeout: 300,
      tolerance: PRECISION.SOLVER_MIP_GAP_TOLERANCE
    }
  };

  if (needsBinaries && !relaxIntegrality) {
    model.binaries = {};
  }

  if (hasDiscrete && !relaxIntegrality) {
    model.ints = {};
  }

  // ── Custom food target adjustment ──
  const customFoods = customState.customFoods || state.customFoods || [];
  const remainingTargets = getRemainingTargets(targets, customFoods);

  // 1. Daily macro constraints (with deviation variables dP and dM)
  //    Use remaining targets for constraint RHS.
  //    Deviation coefficient normalization uses ORIGINAL targets for consistent weighting.
  macros.forEach((m, mi) => {
    const c = `daily_${m}`;
    const constraintTarget = remainingTargets[m].value;
    model.constraints[c] = { equal: constraintTarget };
    // Normalize using original target so weights remain meaningful
    const coeff = targets[m] > 0 ? mw[mi] / targets[m] : 1.0;
    model.variables[`dP_${m}`] = { cost: coeff, [c]: -1 };
    model.variables[`dM_${m}`] = { cost: coeff, [c]: 1 };
  });

  // 1b. Macro-calorie soft reconciliation constraints:
  //     -e_macroKcal <= sum_i d_i x_i <= e_macroKcal
  //     where d_i = calories_i - (4 * protein_i + 4 * carbs_i + 9 * fat_i).
  //     Represented as two standard upper-bound constraints:
  //       sum_i d_i x_i - e_macroKcal <= 0  (macro_reconcile_pos)
  //      -sum_i d_i x_i - e_macroKcal <= 0  (macro_reconcile_neg)
  const macroReconcileWeight = (weights && typeof weights.macroReconciliation === 'number')
    ? weights.macroReconciliation
    : 0.5;
  const reconcileCoeff = targets.calories > 0
    ? (macroReconcileWeight / targets.calories)
    : 0.0005;

  model.constraints['macro_reconcile_pos'] = { max: 0 };
  model.constraints['macro_reconcile_neg'] = { max: 0 };
  model.variables['e_macroKcal'] = {
    cost: reconcileCoeff,
    macro_reconcile_pos: -1,
    macro_reconcile_neg: -1
  };

  // 2. Meal calorie allocation constraints (soft target per meal)
  //    Subtract custom foods assigned to each meal from that meal's allocation.
  meals.forEach((meal, j) => {
    const mealCalTarget = (meal.pct / 100) * targets.calories;
    if (mealCalTarget <= 0) return;
    const mealRemaining = getRemainingMealTarget(
      { id: meal.id || `meal_${j}`, name: meal.name }, mealCalTarget, customFoods, { meals }
    );
    const c = `meal_${j}`;
    model.constraints[c] = { equal: mealRemaining.value };
    const coeff = targets.calories > 0 ? (weights.mealAllocation / targets.calories) : 0.001;
    model.variables[`mdP_${j}`] = { cost: coeff, [c]: -1 };
    model.variables[`mdM_${j}`] = { cost: coeff, [c]: 1 };
  });

  // 3. Per-meal ingredient count constraints (if binaries needed)
  if (needsBinaries) {
    meals.forEach((_, j) => {
      if (minIngPerMeal > 0) {
        model.constraints[`meal_ing_min_${j}`] = { min: minIngPerMeal };
      }
      if (maxIngPerMeal > 0) {
        model.constraints[`meal_ing_max_${j}`] = { max: maxIngPerMeal };
      }
    });
  }

  const boundaryExcessPenalty = (penalties && typeof penalties.boundaryExcess === 'number') ? penalties.boundaryExcess : 0.002;

  const AVAILABILITY_CAPS = {
    low: 3.0,
    limited: 2.0
  };

  // 4. Daily aggregate availability capacity constraints on future inventory (LOW <= 3.0, LIMITED <= 2.0)
  ingredients.forEach((ing, i) => {
    if (ing.availability in AVAILABILITY_CAPS) {
      model.constraints[`daily_cap_${i}`] = { max: AVAILABILITY_CAPS[ing.availability] };
    }
  });

  // 5. Decision variables: x_i_j (servings), optional z_i_j (binary selection), and soft boundary excess
  ingredients.forEach((ing, i) => {
    const maxS = typeof ing.maxServings === 'number' && ing.maxServings > 0 ? ing.maxServings : 10;
    const minS = typeof ing.minServings === 'number' && ing.minServings > 0 ? ing.minServings : 0;
    const prefS = typeof ing.preferredServings === 'number' && ing.preferredServings > 0 ? ing.preferredServings : 1.0;
    const hasDailyCap = ing.availability in AVAILABILITY_CAPS;
    const dMacro = ing.calories - (4 * ing.protein + 4 * ing.carbs + 9 * ing.fat);

    const isMeasuredEaten = customFoods.some(cf =>
      cf.isEaten !== false && (
        (cf.foodDefId && String(cf.foodDefId).toUpperCase() === String(ing.id).toUpperCase()) ||
        (cf.foodDefinitionId && String(cf.foodDefinitionId).toUpperCase() === String(ing.id).toUpperCase())
      )
    );

    meals.forEach((meal, j) => {
      const v_x = `x_${i}_${j}`;
      const v_z = `z_${i}_${j}`;
      const v_excess = `excess_${i}_${j}`;

      const actualRec = getActualRecord(meal, ing, j, i, actuals);
      const eatenRec = getEatenItemRecord(meal, ing, j, i, eatenItems);
      const lockQty = (actualRec && typeof actualRec.actualQuantity === 'number')
        ? actualRec.actualQuantity
        : (eatenRec && typeof eatenRec.quantity === 'number' ? eatenRec.quantity : null);
      const isRecorded = lockQty !== null;

      if (isRecorded) {
        // Recorded actual quantity is an immutable physical observation
        const sActual = lockQty / (ing.servingSize || 100);
        const xEntry = {
          cost: 0
        };

        macros.forEach(m => {
          xEntry[`daily_${m}`] = ing[m];
        });
        xEntry[`meal_${j}`] = ing.calories;
        xEntry['macro_reconcile_pos'] = dMacro;
        xEntry['macro_reconcile_neg'] = -dMacro;

        // Note: Recorded consumption does NOT consume remaining inventory cap
        // (daily_cap_i is reserved for unrecorded allocation going forward)

        // Lock variable exactly to recorded physical portion
        const fixBnd = `fix_${i}_${j}`;
        model.constraints[fixBnd] = { equal: sActual };
        xEntry[fixBnd] = 1;

        if (needsBinaries) {
          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          }
          const isSelected = sActual > 0.001;
          const zEntry = { cost: 0 };
          const fixZ = `fix_z_${i}_${j}`;
          model.constraints[fixZ] = { equal: isSelected ? 1 : 0 };
          zEntry[fixZ] = 1;

          if (isSelected) {
            if (minIngPerMeal > 0) zEntry[`meal_ing_min_${j}`] = 1;
            if (maxIngPerMeal > 0) zEntry[`meal_ing_max_${j}`] = 1;
          }
          model.variables[v_z] = zEntry;
        }

        model.variables[v_x] = xEntry;
      } else if (ing.availability === 'out' || isMeasuredEaten) {
        // Unrecorded item for an OUT ingredient or already-consumed measured ingredient cannot receive additional planned allocations
        const fixBnd = `fix_${i}_${j}`;
        model.constraints[fixBnd] = { equal: 0 };
        model.variables[v_x] = { cost: 0, [fixBnd]: 1 };

        if (needsBinaries) {
          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          }
          const fixZ = `fix_z_${i}_${j}`;
          model.constraints[fixZ] = { equal: 0 };
          model.variables[v_z] = { cost: 0, [fixZ]: 1 };
        }
      } else {
        // Unfixed decision variable (pure quantity penalty without availability cost distortion)
        const xEntry = {
          cost: quantityPenalty
        };

        macros.forEach(m => {
          xEntry[`daily_${m}`] = ing[m];
        });
        xEntry[`meal_${j}`] = ing.calories;
        xEntry['macro_reconcile_pos'] = dMacro;
        xEntry['macro_reconcile_neg'] = -dMacro;

        if (hasDailyCap) {
          xEntry[`daily_cap_${i}`] = 1;
        }

        // Soft boundary preference: penalize servings above preferred baseline
        if (maxS > prefS) {
          const softBnd = `soft_pref_${i}_${j}`;
          model.constraints[softBnd] = { max: prefS };
          xEntry[softBnd] = 1;
          model.variables[v_excess] = {
            cost: boundaryExcessPenalty,
            [softBnd]: -1
          };
        }

        if (needsBinaries) {
          const zEntry = {
            cost: simplicityPenalty
          };

          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          } else {
            // In continuous LP relaxation, enforce upper bound 0 <= z_ij <= 1
            const zBound = `z_bnd_${i}_${j}`;
            model.constraints[zBound] = { max: 1 };
            zEntry[zBound] = 1;
          }

          // Link upper bound: x_ij - maxServings_i * z_ij <= 0
          const linkMax = `link_max_${i}_${j}`;
          model.constraints[linkMax] = { max: 0 };
          xEntry[linkMax] = 1;
          zEntry[linkMax] = -maxS;

          // Link lower bound: x_ij - minServings_i * z_ij >= 0 (if minServings > 0)
          if (minS > 0) {
            const linkMin = `link_min_${i}_${j}`;
            model.constraints[linkMin] = { min: 0 };
            xEntry[linkMin] = 1;
            zEntry[linkMin] = -minS;
          }

          if (minIngPerMeal > 0) zEntry[`meal_ing_min_${j}`] = 1;
          if (maxIngPerMeal > 0) zEntry[`meal_ing_max_${j}`] = 1;

          model.variables[v_z] = zEntry;
        } else {
          // Direct bounds for continuous LP
          const bndMax = `bound_max_${i}_${j}`;
          model.constraints[bndMax] = { max: maxS };
          xEntry[bndMax] = 1;

          if (minS > 0) {
            const bndMin = `bound_min_${i}_${j}`;
            model.constraints[bndMin] = { min: minS };
            xEntry[bndMin] = 1;
          }
        }

        if (ing.quantityMode === 'discrete' && !relaxIntegrality) {
          if (!model.ints) model.ints = {};
          model.ints[v_x] = 1;
        }

        model.variables[v_x] = xEntry;
      }
    });
  });

  // Invoke solver
  let raw;
  try {
    const solverInstance = typeof solver !== 'undefined' ? solver : (typeof window !== 'undefined' ? window.solver : null);
    if (!solverInstance || typeof solverInstance.Solve !== 'function') {
      throw new Error('LP Solver library is not loaded. Please ensure solver.js is included.');
    }
    raw = solverInstance.Solve(model);
  } catch (e) {
    return { feasible: false, objective: Infinity, raw: null, result: null, errors: ['Solver error: ' + (e.message || 'unknown failure.')] };
  }

  if (!raw || !raw.feasible) {
    return {
      feasible: false,
      objective: Infinity,
      raw: raw || null,
      result: null,
      errors: ['Structural infeasibility: No valid solution satisfies the current constraints (e.g. ingredient serving bounds or meal ingredient limits). EATEN ingredients were left unchanged. Try adjusting ingredient limits.']
    };
  }

  const result = extractResults(raw, { targets, meals, ingredients, actuals, eatenItems, customFoods });
  return {
    feasible: true,
    objective: raw.result,
    raw,
    result,
    errors: []
  };
}

export const Optimization = {
  /**
   * Runs validation, builds MILP model, solves, and writes state.result.
   * preserveActuals: whether to keep recorded actual portion constraints (default: false).
   */
  solve({ preserveActuals = false } = {}) {
    const errors = Validation.validateAll();
    if (errors.length > 0) {
      if (!hasAnyEatenItems()) {
        state.result = null;
      }
      return { errors };
    }

    if (!preserveActuals) {
      if (state.actuals) {
        const eatenKeys = new Set(Object.keys(state.eatenItems || {}));
        Object.keys(state.actuals).forEach(key => {
          if (!eatenKeys.has(key)) {
            delete state.actuals[key];
          }
        });
      }
    }

    state.meals.forEach((m, idx) => ensureId(m, `meal_${idx}`));
    state.ingredients.forEach((ing) => ensureIngredientId(ing, state.ingredients));

    const outcome = solveModel(state, { validate: false });
    if (!outcome.feasible || outcome.errors?.length > 0) {
      return { errors: outcome.errors?.length ? outcome.errors : ['Optimization failed to find a feasible solution.'] };
    }

    state.result = outcome.result;
    return { result: state.result };
  },

  recordActual(mealRef, ingRef, actualQuantity, plannedQuantityAtRecord) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    const actQty = Number(actualQuantity);

    const existingItem = findResultItem(mealId, ingId);
    const planQty = typeof plannedQuantityAtRecord === 'number'
      ? plannedQuantityAtRecord
      : (typeof existingItem?.plannedQuantity === 'number' ? existingItem.plannedQuantity : null);

    if (planQty !== null && Math.abs(actQty - planQty) < 0.001) {
      return Optimization.clearActual(mealRef, ingRef);
    }

    if (!state.actuals) state.actuals = {};
    const key = `${mealId}_${ingId}`;
    state.actuals[key] = {
      actualQuantity: actQty,
      plannedQuantityAtRecord: planQty !== null ? planQty : actQty
    };
    return Optimization.solve({ preserveActuals: true });
  },

  clearActual(mealRef, ingRef) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    if (!state.actuals) return Optimization.solve({ preserveActuals: true });
    delete state.actuals[`${mealId}_${ingId}`];
    return Optimization.solve({ preserveActuals: true });
  },

  clearAllActuals() {
    state.actuals = {};
    return Optimization.solve({ preserveActuals: false });
  },

  markIngredientEaten(mealRef, ingRef) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    const item = findResultItem(mealId, ingId);
    if (!item) {
      return { errors: ['No solved quantity to lock. Press SOLVE first.'] };
    }
    if (!state.eatenItems) state.eatenItems = {};
    const eatenQty = Number(item.quantity);
    state.eatenItems[`${mealId}_${ingId}`] = {
      eatenQuantity: eatenQty,
      plannedQuantity: item.plannedQuantity,
      // Legacy fields preserved for backward compatibility
      quantity: eatenQty,
      servings: item.servings,
      actualQuantity: item.actualQuantity ?? null
    };
    item.isEaten = true;
    item.eatenQuantity = eatenQty;
    return { result: state.result };
  },

  unmarkIngredientEaten(mealRef, ingRef) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    if (!state.eatenItems) return { result: state.result };
    delete state.eatenItems[`${mealId}_${ingId}`];
    const item = findResultItem(mealId, ingId);
    if (item) {
      item.isEaten = false;
      item.eatenQuantity = 0;
    }
    return { result: state.result };
  },

  toggleIngredientEaten(mealRef, ingRef) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    const meal = state.meals.find(m => m.id === mealId || m.name === mealId);
    const ing = state.ingredients.find(i => i.id === ingId || i.name === ingId);
    const idx = state.meals.findIndex(m => m.id === mealId || m.name === mealId);
    if (getEatenItemRecord(meal || { id: mealId }, ing || { id: ingId, name: ingId }, idx, 0)
      || (state.eatenItems && state.eatenItems[`${mealId}_${ingId}`])) {
      return Optimization.unmarkIngredientEaten(mealRef, ingRef);
    }
    return Optimization.markIngredientEaten(mealRef, ingRef);
  },

  unmarkAllIngredientsEaten() {
    // Nuclear reset: clear all consumption state
    state.eatenItems = {};
    state.ateSoFar = {};
    if (state.result?.mealResults) {
      state.result.mealResults.forEach(meal => {
        if (Array.isArray(meal.items)) {
          meal.items.forEach(item => {
            item.isEaten = false;
            item.eatenQuantity = 0;
          });
        }
      });
    }
    return { result: state.result };
  },

  /**
   * Distributes a consolidated eaten amount across individual meal item instances
   * for a given food definition, using deterministic meal-order allocation.
   *
   * @param {string} foodDefId - The food definition ID
   * @param {number} totalEaten - The total amount to distribute
   * @returns {Object} Result containing updated state
   */
  applyConsolidatedToIngredients(foodDefId, totalEaten) {
    if (!state.result?.mealResults) {
      return { errors: ['No solver results available.'] };
    }
    if (!state.eatenItems) state.eatenItems = {};
    distributeConsolidatedEaten(foodDefId, totalEaten, state.result.mealResults, state.eatenItems);
    return { result: state.result };
  },

  copyMeal(sourceMealId, customState = state) {
    return copyMeal(sourceMealId, customState);
  },

  _extract(raw) {
    return extractResults(raw, state);
  }
};

