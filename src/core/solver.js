// ══════════════════════════════════════════
// SOLVER — MILP model construction + invocation
// ══════════════════════════════════════════
// Uses javascript-lp-solver (loaded as global `solver` via vendor script).
// Mixed-Integer Linear Programming with binary selection variables (z_ij),
// serving bounds (minServings / maxServings), meal ingredient limits,
// deviation linearization with d+/d- auxiliary variables,
// and immutable actual portion observation locking.

import { state, ensureId, generateId, ensureIngredientId, resolvePreference, DEFAULT_PREFERENCE_WEIGHT, DEFAULT_MICRONUTRIENT_OPTIMIZATION } from './state.js';
import { Validation } from './validation.js';
import { PRECISION } from './precision.js';
import {
  getRemainingTargets,
  getRemainingMealTarget,
  getPlanningValue,
  summarizeCustomFoodTotals,
  countConsumedCustomFoods,
  combineNutrientTotals,
  resolveMealTotals,
  recordPartialConsumption
} from './customFoods.js';
import { distributeConsolidatedEaten, getConsolidatedEaten } from './consumption.js';
import { buildEatenItemRecord, resolveMealItemLock } from './consumptionLock.js';
import { toSinglePlan } from './singlePlan.js';
import { resolveServingSize, syncPartialServings, normalizePhysicalUnit } from './units.js';
import {
  ALL_NUTRIENTS,
  ADDITIONAL_NUTRIENTS,
  PRIMARY_MACROS,
  parseOptionalNutrient,
  scaleNutrientByServings,
  aggregateNutrientFields,
  evaluateAllNutrientTargets,
  normalizeTargetConfig,
  TARGET_MODES
} from './nutrients.js';
import {
  findIngredientForLogItem,
  computeScaledAdditionalNutrient,
  recalculateIntakeHistory
} from './history.js';
import {
  collectSolveTelemetry,
  computeMipGap,
  recordSolveStarted,
  recordSolveCompleted
} from './solverStats.js';

/**
 * Computes the hard minimum serving count required when an ingredient is included (x_i > 0).
 *
 * Enforces the universal hard constraint x_i = 0 OR x_i >= 2 g for all mass-based
 * ingredients (g, kg, mg — both continuous and discrete), and x_i = 0 OR x_i >= 2 mL
 * for volume-based ingredients (mL, L). Non-mass/non-volume discrete ingredients
 * require at least 1 discrete unit.
 *
 * Continuous thresholds are rounded UP at 1e-8 servings only when non-exact so
 * javascript-lp-solver's 8-decimal output rounding cannot drop a valid allocation
 * below 2.000000 g.
 *
 * @param {object} ing - Ingredient definition
 * @returns {{ enforced: boolean, minServings: number, minQtyInUnit: number, minQtyBase: number, baseUnit: string|null, unit: string, dimension: string|null }}
 */
export function computeMinHardServings(ing) {
  const unitRaw = typeof ing?.unit === 'string' ? ing.unit.trim() : '';
  const unitInfo = normalizePhysicalUnit(unitRaw);
  const servingSize = Number(ing?.servingSize);
  const isDiscrete = ing?.quantityMode === 'discrete';
  const minBase = PRECISION.MIN_INGREDIENT_QTY_G; // 2 (g for mass, mL for volume)

  if (!unitInfo) {
    if (isDiscrete) {
      return {
        enforced: true,
        minServings: 1,
        minQtyInUnit: Number.isFinite(servingSize) && servingSize > 0 ? servingSize : 1,
        minQtyBase: 1,
        baseUnit: null,
        unit: unitRaw,
        dimension: null
      };
    }
    return {
      enforced: false,
      minServings: 0,
      minQtyInUnit: 0,
      minQtyBase: 0,
      baseUnit: null,
      unit: unitRaw,
      dimension: null
    };
  }

  const minQtyInUnit = minBase / unitInfo.factorToBase;
  if (!Number.isFinite(servingSize) || servingSize <= 0) {
    return {
      enforced: true,
      minServings: Infinity,
      minQtyInUnit,
      minQtyBase: minBase,
      baseUnit: unitInfo.baseUnit,
      unit: unitInfo.canonical,
      dimension: unitInfo.dimension
    };
  }

  if (isDiscrete) {
    const minServings = Math.max(1, Math.ceil((minQtyInUnit / servingSize) - 1e-12));
    return {
      enforced: true,
      minServings,
      minQtyInUnit: minServings * servingSize,
      minQtyBase: minServings * servingSize * unitInfo.factorToBase,
      baseUnit: unitInfo.baseUnit,
      unit: unitInfo.canonical,
      dimension: unitInfo.dimension
    };
  }

  const rawMinS = minQtyInUnit / servingSize;
  // Round up to solver's 1e-8 output grid only when rawMinS isn't already exact on it
  const minServings = Math.ceil(rawMinS * 1e8 - 1e-6) / 1e8;
  return {
    enforced: true,
    minServings,
    minQtyInUnit,
    minQtyBase: minBase,
    baseUnit: unitInfo.baseUnit,
    unit: unitInfo.canonical,
    dimension: unitInfo.dimension
  };
}

/**
 * Evaluates a single ingredient quantity against the absolute minimum quantity invariant:
 *   x_i = 0 (excluded) OR x_i >= 2.000 g (or 2.000 mL for volume units).
 *
 * Uses explicit numerical tolerances consistent with the solver's feasibility settings
 * (MIN_QTY_ZERO_TOL = 1e-6, MIN_QTY_FEASIBILITY_TOL = 1e-6) so 0.001 g and 1.999 g are
 * ALWAYS rejected while true solver floating-point zero noise (<= 1e-6) is treated as 0.
 *
 * @param {number} quantity - Physical quantity in `unit` (or servings if unit is non-physical discrete)
 * @param {string} [unit='g'] - Ingredient unit ('g', 'kg', 'mg', 'mL', 'L', etc.)
 * @param {string} [quantityMode='continuous'] - 'continuous' or 'discrete'
 * @param {object} [opts]
 * @param {number} [opts.zeroTol]
 * @param {number} [opts.floorTol]
 * @returns {{ valid: boolean, excluded: boolean, status: 'excluded'|'accepted'|'rejected', quantity: number, baseQuantity: number|null, minRequiredBase: number, baseUnit: string|null, reason: string|null }}
 */
export function evaluateIngredientMinQuantity(
  quantity,
  unit = 'g',
  quantityMode = 'continuous',
  {
    zeroTol = PRECISION.MIN_QTY_ZERO_TOL,
    floorTol = PRECISION.MIN_QTY_FEASIBILITY_TOL
  } = {}
) {
  const unitInfo = normalizePhysicalUnit(typeof unit === 'string' ? unit.trim() : '');
  const minBase = PRECISION.MIN_INGREDIENT_QTY_G;

  if (typeof quantity !== 'number' || !Number.isFinite(quantity)) {
    return {
      valid: false,
      excluded: false,
      status: 'rejected',
      quantity,
      baseQuantity: null,
      minRequiredBase: unitInfo ? minBase : (quantityMode === 'discrete' ? 1 : 0),
      baseUnit: unitInfo ? unitInfo.baseUnit : null,
      reason: 'non_finite_quantity'
    };
  }

  const baseQty = unitInfo ? quantity * unitInfo.factorToBase : quantity;
  const zeroCheckVal = unitInfo ? baseQty : quantity;

  if (zeroCheckVal < -zeroTol) {
    return {
      valid: false,
      excluded: false,
      status: 'rejected',
      quantity,
      baseQuantity: unitInfo ? baseQty : null,
      minRequiredBase: unitInfo ? minBase : (quantityMode === 'discrete' ? 1 : 0),
      baseUnit: unitInfo ? unitInfo.baseUnit : null,
      reason: 'negative_quantity'
    };
  }

  if (Math.abs(zeroCheckVal) <= zeroTol) {
    return {
      valid: true,
      excluded: true,
      status: 'excluded',
      quantity: 0,
      baseQuantity: unitInfo ? 0 : null,
      minRequiredBase: unitInfo ? minBase : (quantityMode === 'discrete' ? 1 : 0),
      baseUnit: unitInfo ? unitInfo.baseUnit : null,
      reason: null
    };
  }

  if (unitInfo) {
    if (baseQty < minBase - floorTol) {
      return {
        valid: false,
        excluded: false,
        status: 'rejected',
        quantity,
        baseQuantity: baseQty,
        minRequiredBase: minBase,
        baseUnit: unitInfo.baseUnit,
        reason: unitInfo.dimension === 'mass' ? 'below_min_quantity_2g' : 'below_min_quantity_2ml'
      };
    }
    return {
      valid: true,
      excluded: false,
      status: 'accepted',
      quantity,
      baseQuantity: baseQty,
      minRequiredBase: minBase,
      baseUnit: unitInfo.baseUnit,
      reason: null
    };
  }

  if (quantityMode === 'discrete') {
    if (quantity < 1 - floorTol) {
      return {
        valid: false,
        excluded: false,
        status: 'rejected',
        quantity,
        baseQuantity: null,
        minRequiredBase: 1,
        baseUnit: null,
        reason: 'below_discrete_unit'
      };
    }
  }

  return {
    valid: true,
    excluded: false,
    status: 'accepted',
    quantity,
    baseQuantity: null,
    minRequiredBase: quantityMode === 'discrete' ? 1 : 0,
    baseUnit: null,
    reason: null
  };
}

/**
 * Validates whether a solver-generated allocation is a valid included quantity:
 * - Zero (excluded) returns false (not an active included ingredient).
 * - Mass units (g, kg, mg): at least 2.000 g (within MIN_QTY_FEASIBILITY_TOL).
 * - Volume units (mL, L): at least 2.000 mL (within MIN_QTY_FEASIBILITY_TOL).
 * - Discrete non-mass/non-volume units: at least 1 unit.
 *
 * @param {number} quantity - Physical quantity in ingredient units
 * @param {string} unit - 'g', 'mL', etc.
 * @param {string} quantityMode - 'continuous' or 'discrete'
 * @returns {boolean} True iff quantity is a valid included (>= 2 g / 2 mL / 1 discrete) allocation
 */
export function isMeaningfulSolverQuantity(quantity, unit = 'g', quantityMode = 'continuous') {
  const check = evaluateIngredientMinQuantity(quantity, unit, quantityMode);
  return check.valid && !check.excluded;
}

/**
 * Final invariant check on raw solver output before extraction/acceptance.
 * Verifies every unfixed ingredient satisfies x_i = 0 OR x_i >= 2 g (within tolerance).
 * Never repairs, rounds, or mutates the raw solution.
 */
export function validateRawMinQuantityInvariant(raw, built, {
  zeroTol = PRECISION.MIN_QTY_ZERO_TOL,
  floorTol = PRECISION.MIN_QTY_FEASIBILITY_TOL
} = {}) {
  const violations = [];
  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      violations: [{ id: null, name: null, variable: null, rawServings: null, rawQuantity: null, unit: null, reason: 'missing_solution', message: 'Solver returned no valid solution object.' }],
      error: 'Minimum quantity invariant failed: solver returned no valid solution object.'
    };
  }

  const ingredients = built?.ingredients || [];
  const constraints = built?.model?.constraints || {};
  const mealId = built?.meals?.[0]?.id || 'plan';

  ingredients.forEach((ing, i) => {
    const vName = `x_${i}`;
    // Skip explicitly fixed observations (recorded actuals / eaten locks) or fixed-zero exclusions
    if (constraints[`fix_${i}`]) {
      return;
    }

    const rawS = raw[vName];
    if (rawS === undefined || rawS === null) return;
    if (typeof rawS !== 'number' || !Number.isFinite(rawS)) {
      violations.push({
        id: ing.id,
        name: ing.name,
        mealId,
        variable: vName,
        rawServings: rawS,
        rawQuantity: null,
        unit: ing.unit || 'g',
        quantityMode: ing.quantityMode || 'continuous',
        minRequired: PRECISION.MIN_INGREDIENT_QTY_G,
        reason: 'non_finite_quantity',
        message: `${ing.name || ing.id} (${vName}): non-finite solver value ${rawS}`
      });
      return;
    }

    const sSize = Number(ing.servingSize);
    const unitInfo = normalizePhysicalUnit(typeof ing.unit === 'string' ? ing.unit.trim() : '');
    const isDiscrete = ing.quantityMode === 'discrete';

    if (!Number.isFinite(sSize) || sSize <= 0) {
      if (Math.abs(rawS) > PRECISION.NUMERICAL_ZERO_EPS) {
        violations.push({
          id: ing.id,
          name: ing.name,
          mealId,
          variable: vName,
          rawServings: rawS,
          rawQuantity: null,
          unit: ing.unit || 'g',
          quantityMode: ing.quantityMode || 'continuous',
          minRequired: PRECISION.MIN_INGREDIENT_QTY_G,
          reason: 'invalid_serving_size',
          message: `${ing.name || ing.id} (${vName}): positive allocation ${rawS} with invalid servingSize ${ing.servingSize}`
        });
      }
      return;
    }

    const rawQty = rawS * sSize;
    if (isDiscrete && !unitInfo) {
      if (rawS < -PRECISION.NUMERICAL_ZERO_EPS || (Math.abs(rawS) > PRECISION.NUMERICAL_ZERO_EPS && rawS < 1 - floorTol)) {
        violations.push({
          id: ing.id,
          name: ing.name,
          mealId,
          variable: vName,
          rawServings: rawS,
          rawQuantity: rawQty,
          unit: ing.unit || '',
          quantityMode: 'discrete',
          minRequired: 1,
          reason: 'below_discrete_unit',
          message: `${ing.name || ing.id} (${vName}): raw servings ${rawS} violates discrete minimum (0 or >= 1)`
        });
      }
      return;
    }

    const check = evaluateIngredientMinQuantity(rawQty, ing.unit || 'g', ing.quantityMode || 'continuous', { zeroTol, floorTol });
    if (!check.valid) {
      violations.push({
        id: ing.id,
        name: ing.name,
        mealId,
        variable: vName,
        rawServings: rawS,
        rawQuantity: rawQty,
        baseQuantity: check.baseQuantity,
        unit: ing.unit || 'g',
        baseUnit: check.baseUnit,
        quantityMode: ing.quantityMode || 'continuous',
        minRequired: check.minRequiredBase,
        reason: check.reason,
        message: `${ing.name || ing.id} (${vName}): raw quantity ${rawQty} ${ing.unit || 'g'} violates hard minimum (0 or >= ${check.minRequiredBase} ${check.baseUnit || ing.unit || 'g'})`
      });
    }
  });

  if (violations.length > 0) {
    return {
      ok: false,
      violations,
      error: `Minimum ingredient quantity invariant failed (${violations.length} violation${violations.length === 1 ? '' : 's'}): ${violations.map(v => v.message).join('; ')}`
    };
  }

  return { ok: true, violations: [], error: null };
}

/**
 * Validates semi-continuous link_min_* and link_max_* constraints directly on a
 * solved model object (used by executeMilpSolve where full ingredient metadata
 * may not be passed separately).
 */
function validateModelLinkMinInvariant(model, raw) {
  if (!model?.constraints || !model?.variables || !raw || typeof raw !== 'object') {
    return { ok: true, violations: [], error: null };
  }
  const violations = [];
  const tol = PRECISION.MIN_QTY_FEASIBILITY_TOL;
  for (const cName of Object.keys(model.constraints)) {
    if (!cName.startsWith('link_min_')) continue;
    const suffix = cName.slice('link_min_'.length);
    const vX = `x_${suffix}`;
    const vZ = `z_${suffix}`;
    const zObj = model.variables[vZ];
    const xObj = model.variables[vX];
    if (!zObj || !xObj || typeof zObj[cName] !== 'number' || typeof xObj[cName] !== 'number') continue;
    const minServings = -zObj[cName] / xObj[cName];
    if (!Number.isFinite(minServings) || minServings <= 0) continue;
    const xVal = typeof raw[vX] === 'number' ? raw[vX] : 0;
    const zVal = typeof raw[vZ] === 'number' ? raw[vZ] : 0;
    const linkMaxName = `link_max_${suffix}`;
    const maxServings = (typeof zObj[linkMaxName] === 'number' && typeof xObj[linkMaxName] === 'number')
      ? (-zObj[linkMaxName] / xObj[linkMaxName])
      : 10;
    // Scale tolerance conservatively relative to minServings
    const sTol = Math.min(tol, minServings * 1e-3);
    if (xVal < -sTol) {
      violations.push({
        variable: vX,
        rawServings: xVal,
        zValue: zVal,
        minServings,
        reason: 'negative_quantity',
        message: `${vX}: negative value ${xVal}`
      });
    } else if (xVal > sTol && xVal < minServings - sTol) {
      violations.push({
        variable: vX,
        rawServings: xVal,
        zValue: zVal,
        minServings,
        maxServings,
        reason: 'below_semi_continuous_min',
        message: `${vX}: raw servings ${xVal} is between 0 and required minimum ${minServings} (z=${zVal})`
      });
    }
  }
  if (violations.length > 0) {
    return {
      ok: false,
      violations,
      error: `Minimum ingredient quantity invariant failed (${violations.length} violation${violations.length === 1 ? '' : 's'}): ${violations.map(v => v.message).join('; ')}`
    };
  }
  return { ok: true, violations: [], error: null };
}

/**
 * Final invariant check for ANY reconstructed, displayed, or persisted meal-plan result.
 * Enforces:
 *  - No active solver-allocated ingredient has quantity 0 (zero is an exclusion state).
 *  - No active solver-allocated ingredient has a positive quantity below 2.000 g (or 2.000 mL).
 *  - No non-actual locked item with lockQuantity = 0 leaks as an active entry.
 *  - Checks quantity, displayQuantity, and plannedQuantity so downstream transforms cannot
 *    introduce sub-2 g quantities.
 *
 * Does NOT repair, round, filter, or mutate the result object.
 */
export function validateSolutionMinQuantity(result, {
  ingredients = null,
  zeroTol = PRECISION.MIN_QTY_ZERO_TOL,
  floorTol = PRECISION.MIN_QTY_FEASIBILITY_TOL
} = {}) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.mealResults)) {
    return {
      ok: false,
      violations: [{ id: null, name: null, mealId: null, rawQuantity: null, unit: null, reason: 'invalid_result_structure', message: 'Solution has no valid mealResults array.' }],
      error: 'Minimum quantity invariant failed: solution has no valid mealResults array.'
    };
  }

  const ingById = new Map();
  if (Array.isArray(ingredients)) {
    ingredients.forEach(ing => {
      if (ing && ing.id) ingById.set(ing.id, ing);
      if (ing && ing.foodDefinitionId) ingById.set(ing.foodDefinitionId, ing);
    });
  }

  const violations = [];

  for (const meal of result.mealResults) {
    const mealId = meal?.id || meal?.name || 'plan';
    const items = Array.isArray(meal?.items) ? meal.items : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const isActual = Boolean(item.isActual);
      const isLocked = Boolean(item.isLocked);
      const refIng = ingById.get(item.id) || ingById.get(item.foodDefinitionId) || null;
      const unit = item.unit || refIng?.unit || 'g';
      const quantityMode = item.quantityMode || refIng?.quantityMode || 'continuous';

      if (isLocked && !isActual) {
        const lockQty = Number(item.lockQuantity);
        if (!Number.isFinite(lockQty) || lockQty <= zeroTol) {
          violations.push({
            id: item.id || item.foodDefinitionId || null,
            name: item.name || item.id || 'unknown',
            mealId,
            rawQuantity: item.lockQuantity,
            unit,
            quantityMode,
            minRequired: PRECISION.MIN_INGREDIENT_QTY_G,
            reason: 'excluded_zero_lock_displayed',
            message: `${item.name || item.id}: non-actual zero-quantity locked item (${item.lockQuantity} ${unit}) must be excluded`
          });
        }
        continue;
      }

      if (isActual) {
        // Explicit user-recorded actual observations are immutable historical logs
        continue;
      }

      // Solver-generated active meal-plan item: must be strictly >= 2 g (NEVER 0 g or sub-2 g)
      const candidates = [
        { field: 'quantity', value: item.quantity },
        ...(typeof item.displayQuantity === 'number' ? [{ field: 'displayQuantity', value: item.displayQuantity }] : []),
        ...(typeof item.plannedQuantity === 'number' ? [{ field: 'plannedQuantity', value: item.plannedQuantity }] : [])
      ];

      let itemFailed = false;
      for (const c of candidates) {
        const check = evaluateIngredientMinQuantity(c.value, unit, quantityMode, { zeroTol, floorTol });
        if (!check.valid || check.excluded) {
          violations.push({
            id: item.id || item.foodDefinitionId || null,
            name: item.name || item.id || 'unknown',
            mealId,
            field: c.field,
            rawQuantity: c.value,
            baseQuantity: check.baseQuantity,
            unit,
            baseUnit: check.baseUnit,
            quantityMode,
            minRequired: check.minRequiredBase,
            reason: check.excluded ? 'zero_quantity_active_item' : check.reason,
            message: check.excluded
              ? `${item.name || item.id}: excluded 0 ${unit} item (${c.field}=${c.value}) must not appear in active meal plan`
              : `${item.name || item.id}: invalid ${c.field}=${c.value} ${unit} violates hard minimum (0 or >= ${check.minRequiredBase} ${check.baseUnit || unit})`
          });
          itemFailed = true;
          break;
        }
      }

      if (!itemFailed && quantityMode === 'discrete') {
        const unitInfo = normalizePhysicalUnit(typeof unit === 'string' ? unit.trim() : '');
        if (!unitInfo) {
          const serv = Number(item.servings);
          if (!Number.isFinite(serv) || serv < 1 - floorTol) {
            violations.push({
              id: item.id || item.foodDefinitionId || null,
              name: item.name || item.id || 'unknown',
              mealId,
              field: 'servings',
              rawQuantity: item.servings,
              unit,
              quantityMode,
              minRequired: 1,
              reason: 'below_discrete_unit',
              message: `${item.name || item.id}: invalid discrete servings ${item.servings} (must be >= 1)`
            });
          }
        }
      }
    }
  }

  if (violations.length > 0) {
    return {
      ok: false,
      violations,
      error: `Minimum ingredient quantity invariant failed (${violations.length} violation${violations.length === 1 ? '' : 's'}): ${violations.map(v => v.message).join('; ')}`
    };
  }

  return { ok: true, violations: [], error: null };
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

export function sortIngredientsCanonically(ingredients = []) {
  if (!Array.isArray(ingredients)) return [];
  const keyed = ingredients.map((ing, origIdx) => ({ ing, origIdx }));
  keyed.sort((a, b) => {
    const ai = a.ing || {};
    const bi = b.ing || {};
    const idA = String(ai.id || ai.foodDefinitionId || ai.legacyId || '').trim().toUpperCase();
    const idB = String(bi.id || bi.foodDefinitionId || bi.legacyId || '').trim().toUpperCase();
    if (idA !== idB) return idA < idB ? -1 : 1;
    const nameA = String(ai.name || '').trim().toUpperCase();
    const nameB = String(bi.name || '').trim().toUpperCase();
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    const numFields = ['servingSize', 'calories', 'protein', 'carbs', 'fat', 'minServings', 'maxServings'];
    for (const f of numFields) {
      const va = Number(ai[f]) || 0;
      const vb = Number(bi[f]) || 0;
      if (va !== vb) return va - vb;
    }
    const modeA = String(ai.quantityMode || 'continuous');
    const modeB = String(bi.quantityMode || 'continuous');
    if (modeA !== modeB) return modeA < modeB ? -1 : 1;
    const unitA = String(ai.unit || '');
    const unitB = String(bi.unit || '');
    if (unitA !== unitB) return unitA < unitB ? -1 : 1;
    return a.origIdx - b.origIdx;
  });
  return keyed.map(x => x.ing);
}

export const CERTIFICATION_STATUS = Object.freeze({
  PROVEN_OPTIMAL: 'PROVEN_OPTIMAL',
  OPTIMAL_WITHIN_TOLERANCE: 'OPTIMAL_WITHIN_TOLERANCE',
  FEASIBLE_UNPROVEN: 'FEASIBLE_UNPROVEN',
  FEASIBLE_TIMEOUT: 'FEASIBLE_TIMEOUT',
  NO_FEASIBLE_SOLUTION: 'NO_FEASIBLE_SOLUTION'
});

const CERTIFICATION_RANK = Object.freeze({
  [CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION]: 0,
  [CERTIFICATION_STATUS.FEASIBLE_TIMEOUT]: 1,
  [CERTIFICATION_STATUS.FEASIBLE_UNPROVEN]: 2,
  [CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE]: 3,
  [CERTIFICATION_STATUS.PROVEN_OPTIMAL]: 4
});

export function extractModelDimensionsOnly(model, solverInstance = null) {
  if (!model || typeof model !== 'object') return null;
  const lm = solverInstance?.lastSolvedModel || null;
  const tab = lm?.tableau || null;
  const varNames = Object.keys(model.variables || {});
  const totalVariables = varNames.length;
  const binSet = new Set(Object.keys(model.binaries || {}));
  const intOnlySet = new Set(Object.keys(model.ints || {}).filter(k => !binSet.has(k)));
  const binaryVariables = binSet.size;
  const integerVariables = intOnlySet.size;
  const continuousVariables = Math.max(0, totalVariables - binaryVariables - integerVariables);

  const constraints = model.constraints || {};
  const constraintNames = Object.keys(constraints);
  const totalConstraints = constraintNames.length;
  let equalityConstraints = 0;
  let minOnlyConstraints = 0;
  let maxOnlyConstraints = 0;
  let rangeConstraints = 0;
  let stage1CapConstraints = 0;

  for (const cName of constraintNames) {
    if (cName === 'stage1_cap') stage1CapConstraints++;
    const c = constraints[cName];
    if (!c || typeof c !== 'object') continue;
    if (c.equal !== undefined) {
      equalityConstraints++;
    } else {
      const hasMin = c.min !== undefined;
      const hasMax = c.max !== undefined;
      if (hasMin && hasMax) rangeConstraints++;
      else if (hasMin) minOnlyConstraints++;
      else if (hasMax) maxOnlyConstraints++;
    }
  }
  const inequalityConstraints = totalConstraints - equalityConstraints;
  const optKey = typeof model.optimize === 'string' ? model.optimize : 'cost';
  let objectiveTerms = 0;
  let logicalNNZ = 0;

  for (const vName of varNames) {
    const vObj = model.variables[vName];
    if (!vObj || typeof vObj !== 'object') continue;
    if (typeof vObj[optKey] === 'number' && vObj[optKey] !== 0) {
      objectiveTerms++;
    }
    for (const k of Object.keys(vObj)) {
      if (k !== optKey && k in constraints && typeof vObj[k] === 'number' && vObj[k] !== 0) {
        logicalNNZ++;
      }
    }
  }

  const logicalCells = totalConstraints * totalVariables;
  const logicalDensity = logicalCells > 0 ? (logicalNNZ / logicalCells) : null;
  const tableauRows = typeof tab?.height === 'number' ? tab.height : null;
  const tableauCols = typeof tab?.width === 'number' ? tab.width : null;
  const tableauVars = typeof tab?.nVars === 'number' ? tab.nVars : null;
  const expandedConstraints = typeof lm?.nConstraints === 'number' ? lm.nConstraints : null;
  const tableauDensity = (tab && typeof tab.density === 'function') ? tab.density() : null;
  const tableauNNZ = (tableauDensity !== null && tableauRows !== null && tableauCols !== null)
    ? Math.round(tableauDensity * tableauRows * tableauCols)
    : null;
  const cutRows = (tableauRows !== null && expandedConstraints !== null)
    ? Math.max(0, tableauRows - expandedConstraints - 1)
    : null;

  return {
    totalVariables,
    continuousVariables,
    integerVariables,
    binaryVariables,
    totalConstraints,
    equalityConstraints,
    inequalityConstraints,
    minOnlyConstraints,
    maxOnlyConstraints,
    rangeConstraints,
    binaryUpperBoundConstraints: binaryVariables,
    stage1CapConstraints,
    equalityTransformations: equalityConstraints,
    objectiveTerms,
    logicalNNZ,
    logicalMatrixDimensions: `${totalConstraints} × ${totalVariables}`,
    logicalDensity,
    expandedConstraints,
    tableauRows,
    tableauCols,
    tableauVars,
    cutVariables: cutRows,
    tableauMatrixDimensions: (tableauRows !== null && tableauCols !== null) ? `${tableauRows} × ${tableauCols}` : null,
    tableauNNZ,
    tableauDensity
  };
}

/**
 * Identifies which stage has the larger finite relative optimality gap (%) in a two-stage solve.
 * Separate from certification-based `limitingStage` (which compares certification ranks).
 * Returns 'stage1' | 'stage2' | 'tie' | null (null when either stage's gap is unavailable/skipped).
 */
export function computeLargerGapStage(s1, s2, tol = 1e-9) {
  if (!s1 || !s2 || typeof s1 !== 'object' || typeof s2 !== 'object') return null;
  if (s2.skipped === true) return null;
  const g1 = s1.relativeGap;
  const g2 = s2.relativeGap;
  if (typeof g1 !== 'number' || !Number.isFinite(g1) || typeof g2 !== 'number' || !Number.isFinite(g2)) {
    return null;
  }
  if (Math.abs(g1 - g2) <= tol) return 'tie';
  return g1 > g2 ? 'stage1' : 'stage2';
}

export function combineTwoStageOutcome(cls1, cls2, { fellBackToStage1 = false } = {}) {
  const c1Cert = cls1?.certification || CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION;
  if (!cls1?.ok || !cls1?.hasFeasibleIncumbent || c1Cert === CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION) {
    return {
      ...cls1,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      limitingStage: 'stage1',
      largerGapStage: null
    };
  }

  if (!cls2) {
    return {
      ...cls1,
      isOptimal: Boolean(cls1.isOptimal),
      isProvenOptimal: Boolean(cls1.isProvenOptimal),
      certification: c1Cert,
      limitingStage: 'stage1',
      largerGapStage: null
    };
  }

  const c2Cert = cls2?.certification || CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION;
  const r1 = CERTIFICATION_RANK[c1Cert] ?? 0;
  const r2 = CERTIFICATION_RANK[c2Cert] ?? 0;
  const largerGapStage = computeLargerGapStage(cls1, cls2);
  const stage2TimedOut = cls2.certification === CERTIFICATION_STATUS.FEASIBLE_TIMEOUT ||
    cls2.terminationReason === 'TIMEOUT' ||
    cls2.terminationReason === 'TIMEOUT_NO_INCUMBENT';

  // If Stage 2 fell back to Stage 1's verified incumbent:
  // - Still preserve Stage 1's feasible solution (ok: true),
  // - But NEVER claim full optimality if Stage 2 timed out or failed unexpectedly.
  if (fellBackToStage1) {
    const fallbackCert = stage2TimedOut
      ? CERTIFICATION_STATUS.FEASIBLE_TIMEOUT
      : (r1 <= r2 ? c1Cert : CERTIFICATION_STATUS.FEASIBLE_UNPROVEN);
    const fallbackStatus = stage2TimedOut
      ? 'FEASIBLE_TIMEOUT'
      : (fallbackCert === CERTIFICATION_STATUS.FEASIBLE_UNPROVEN ? 'FEASIBLE_UNPROVEN' : cls1.solverStatus);
    const fallbackReason = stage2TimedOut
      ? `STAGE2_${cls2.terminationReason || 'TIMEOUT'}`
      : (r1 <= r2 ? cls1.terminationReason : `STAGE2_${cls2.terminationReason || 'FAILED'}`);
    return {
      ...cls1,
      ok: true,
      feasible: true,
      hasFeasibleIncumbent: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: fallbackCert,
      solverStatus: fallbackStatus,
      terminationReason: fallbackReason,
      limitingStage: r1 < r2 ? 'stage1' : 'stage2',
      largerGapStage
    };
  }

  // Stage 2 succeeded and preserved Stage 1 cap:
  // Overall certification is the WORSE (minimum rank) of Stage 1 and Stage 2.
  const overallCert = r1 <= r2 ? c1Cert : c2Cert;
  const limitingStage = r1 < r2 ? 'stage1' : (r2 < r1 ? 'stage2' : 'both');
  const isOptimal = Boolean(cls1.isOptimal && cls2.isOptimal);
  const isProvenOptimal = Boolean(cls1.isProvenOptimal && cls2.isProvenOptimal);

  let overallStatus;
  let overallReason;
  if (r1 < r2) {
    overallStatus = cls1.solverStatus;
    overallReason = cls1.terminationReason ? `STAGE1_${cls1.terminationReason}` : cls1.terminationReason;
  } else if (r2 < r1) {
    overallStatus = cls2.solverStatus;
    overallReason = cls2.terminationReason ? `STAGE2_${cls2.terminationReason}` : cls2.terminationReason;
  } else {
    overallStatus = overallCert === CERTIFICATION_STATUS.PROVEN_OPTIMAL
      ? 'PROVEN_OPTIMAL'
      : (overallCert === CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE
        ? 'OPTIMAL_WITHIN_TOLERANCE'
        : cls2.solverStatus);
    overallReason = cls1.terminationReason === cls2.terminationReason
      ? cls1.terminationReason
      : `STAGE1_${cls1.terminationReason || 'UNKNOWN'}+STAGE2_${cls2.terminationReason || 'UNKNOWN'}`;
  }

  // Always surface Stage 1 (primary nutrition objective) bound/gap/open-node metadata
  // as the headline nutrition telemetry — never promote Stage 2 when ranks tie (r1 === r2)
  // or silently replace Stage 1's objective/gap with Stage 2's preference/tiebreaker values.
  // Overall certification, solverStatus, terminationReason, and limitingStage still reflect
  // the worse (minimum rank) stage so incomplete Stage 2 never claims full optimality.
  const primary = cls1;

  return {
    ...primary,
    ok: true,
    feasible: true,
    hasFeasibleIncumbent: true,
    isOptimal,
    isProvenOptimal,
    certification: overallCert,
    solverStatus: overallStatus,
    terminationReason: overallReason,
    limitingStage,
    largerGapStage
  };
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

export const DEFAULT_MICRO_OBJECTIVE_CONFIG = Object.freeze({
  sodium: Object.freeze({ enabled: false, lower: null, upper: null, wL: 0, wU: 0 }),
  potassium: Object.freeze({ enabled: false, lower: null, upper: null, wL: 0, wU: 0 }),
  fiber: Object.freeze({ enabled: false, lower: null, upper: null, wL: 0, wU: 0 })
});

/**
 * Default parameters for two-segment piecewise-linear nutrient bands.
 * These are configurable product preferences — NOT clinical safety limits
 * and NOT population standard deviations.
 */
export const DEFAULT_BAND_PARAMS = Object.freeze({
  k: 3.0,                 // Second-segment slope multiplier (must satisfy k > 1)
  rho: 0.5,               // Weight on worst normalized violation z (>= 0)
  defaultScaleRatio: 0.1  // Fallback deviation scale as fraction of bound when dL/dU omitted
});

/**
 * Validated opt-in F1 multi-nutrient band preset.
 * Disabled by default; pass `MICRO_OBJECTIVE_PRESET_F1.config` explicitly as
 * `nutrientBands` or `microObjectives` to `solveModel()` / `buildDietMilpModel()` / `Optimization.solve()`.
 *
 * Uses two-segment piecewise-linear band penalties with zero directional reward
 * inside configured bounds. Missing opposite bounds are intentionally omitted
 * (not invented) — all values are configurable product preferences, not clinical limits:
 *   - sodium:    upper 2,300 mg (lower intentionally omitted)
 *   - potassium: lower 3,400 mg (upper intentionally omitted)
 *   - fiber:     lower 25 g     (upper intentionally omitted)
 */
export const MICRO_OBJECTIVE_PRESET_F1 = Object.freeze({
  id: 'F1',
  name: 'Multi-Nutrient Band (F1)',
  enabledByDefault: false,
  timeoutMs: PRECISION.F1_SOLVER_TIMEOUT_MS,
  targets: Object.freeze({
    sodium: 2300,
    potassium: 3400,
    fiber: 25
  }),
  weights: Object.freeze({
    sodium: 0.25,
    potassium: 0.25,
    fiber: 0.25
  }),
  rho: 0.25,
  k: 3.0,
  config: Object.freeze({
    rho: 0.25,
    k: 3.0,
    sodium: Object.freeze({ enabled: true, lower: null, upper: 2300, dU: 230, wL: 0, wU: 0.25, k: 3.0 }),
    potassium: Object.freeze({ enabled: true, lower: 3400, upper: null, dL: 340, wL: 0.25, wU: 0, k: 3.0 }),
    fiber: Object.freeze({ enabled: true, lower: 25, upper: null, dL: 2.5, wL: 0.25, wU: 0, k: 3.0 })
  })
});

const BAND_META_KEYS = new Set(['rho', 'k', 'twoStage', 'stage1Tolerance', 'stage1AbsTolerance']);

function isFiniteNonNeg(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isFinitePos(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function parseOptionalBound(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const num = Number(v);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return num;
}

function resolveDefaultScale(bound) {
  if (typeof bound === 'number' && Number.isFinite(bound) && bound > 0) {
    return bound * DEFAULT_BAND_PARAMS.defaultScaleRatio;
  }
  return 1.0;
}

export function hasActiveMicroObjectives(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object') return false;
  return Object.entries(rawConfig).some(([k, entry]) => {
    if (BAND_META_KEYS.has(k) || !entry || typeof entry !== 'object') return false;
    if (entry.enabled === false) return false;
    const hasExplicitBound = (
      (entry.lower !== undefined && entry.lower !== null && entry.lower !== '') ||
      (entry.min !== undefined && entry.min !== null && entry.min !== '') ||
      (entry.upper !== undefined && entry.upper !== null && entry.upper !== '') ||
      (entry.max !== undefined && entry.max !== null && entry.max !== '') ||
      (entry.target !== undefined && entry.target !== null && entry.target !== '')
    );
    if (!hasExplicitBound) return false;
    const wL = entry.wL ?? entry.weight ?? 0;
    const wU = entry.wU ?? entry.weight ?? 0;
    const hasWeight = (isFinitePos(wL) || isFinitePos(wU));
    return entry.enabled === true && hasWeight;
  });
}

export function resolveMicroObjectiveTimeout(rawConfig, fallbackTimeout = PRECISION.SOLVER_TIMEOUT_MS) {
  return hasActiveMicroObjectives(rawConfig)
    ? PRECISION.F1_SOLVER_TIMEOUT_MS
    : fallbackTimeout;
}

/**
 * Decomposes a solved MILP/LP objective value into individual additive components.
 * In single-stage mode, `total` matches `raw.result` up to floating-point precision.
 * In two-stage mode, `stage1Total` matches Stage 1 objective and `stage2Total` matches Stage 2.
 */
export function computeObjectiveBreakdown(built, raw) {
  const comps = {
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    macroReconciliation: 0,
    sodium: 0,
    potassium: 0,
    fiber: 0,
    otherMicro: 0,
    worstViolation: 0,
    preference: 0,
    simplicity: 0,
    quantity: 0,
    boundaryExcess: 0,
    other: 0,
    macroTotal: 0,
    microTotal: 0,
    stage1Total: 0,
    stage2Total: 0,
    total: 0
  };
  if (!built?.model?.variables || !raw || typeof raw !== 'object') return comps;

  const useStageCosts = Boolean(built.stage1Costs || built.stage2Costs);
  let total = 0;
  for (const [vName, vObj] of Object.entries(built.model.variables)) {
    const val = typeof raw[vName] === 'number' ? raw[vName] : 0;
    if (val === 0) continue;

    const cost = useStageCosts
      ? ((built.stage1Costs?.[vName] || 0) + (built.stage2Costs?.[vName] || 0))
      : (typeof vObj?.cost === 'number' ? vObj.cost : 0);
    if (cost === 0) continue;
    const contrib = val * cost;
    total += contrib;

    if (useStageCosts) {
      if (built.stage1Costs?.[vName]) comps.stage1Total += val * built.stage1Costs[vName];
      if (built.stage2Costs?.[vName]) comps.stage2Total += val * built.stage2Costs[vName];
    }

    if (vName === 'dP_calories' || vName === 'dM_calories') comps.calories += contrib;
    else if (vName === 'dP_protein' || vName === 'dM_protein') comps.protein += contrib;
    else if (vName === 'dP_carbs' || vName === 'dM_carbs') comps.carbs += contrib;
    else if (vName === 'dP_fat' || vName === 'dM_fat') comps.fat += contrib;
    else if (vName === 'e_macroKcal') comps.macroReconciliation += contrib;
    else if (vName === 'band_z') comps.worstViolation += contrib;
    else if (/^band_(s1|s2|e1|e2)_sodium$/.test(vName)) comps.sodium += contrib;
    else if (/^band_(s1|s2|e1|e2)_potassium$/.test(vName)) comps.potassium += contrib;
    else if (/^band_(s1|s2|e1|e2)_fiber$/.test(vName)) comps.fiber += contrib;
    else if (/^band_(s1|s2|e1|e2)_/.test(vName)) comps.otherMicro += contrib;
    else if (vName.startsWith('z_')) comps.simplicity += contrib;
    else if (vName.startsWith('excess_')) comps.boundaryExcess += contrib;
    else if (vName.startsWith('x_')) {
      const prefCost = built.prefCostByVar?.[vName] || 0;
      comps.preference += val * prefCost;
      comps.quantity += val * (cost - prefCost);
    } else {
      comps.other += contrib;
    }
  }

  comps.macroTotal = comps.calories + comps.protein + comps.carbs + comps.fat;
  comps.microTotal = comps.sodium + comps.potassium + comps.fiber + comps.otherMicro + comps.worstViolation;
  comps.total = total;
  if (!useStageCosts) {
    comps.stage1Total = comps.macroTotal + comps.macroReconciliation + comps.microTotal;
    comps.stage2Total = comps.preference + comps.simplicity + comps.quantity + comps.boundaryExcess + comps.other;
  }
  return comps;
}

/**
 * Resolves unified two-segment piecewise-linear nutrient bands from explicit
 * `nutrientBands` / `microObjectives` config and/or opt-in
 * `state.micronutrientOptimization` targets.
 *
 * Guarantees:
 * - Zero stacking: each nutrient appears at most once (explicit band config overrides targets-derived band).
 * - Zero invented bounds: omitting `lower` or `upper` omits that side's constraints and variables entirely.
 * - Zero silent zero-imputation: missing ingredient nutrient values stay `null` and are tracked
 *   in `excludedIngredientIndices` / `missingDataByNutrient` / `notices`.
 * - Measured `0` remains strictly distinguished from missing data.
 */
function resolveNutrientBands({
  explicitConfig = null,
  legacyOptConfig = null,
  targets = {},
  targetModes = {},
  customFoodPlanningTotals = {},
  rawIngredients = []
} = {}) {
  const hasExplicit = Boolean(explicitConfig && typeof explicitConfig === 'object');
  const hasLegacyOpt = Boolean(legacyOptConfig && legacyOptConfig.enabled === true);

  const defaultWeight = DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight;
  const legacyWeight = (legacyOptConfig && isFiniteNonNeg(legacyOptConfig.weight))
    ? legacyOptConfig.weight
    : defaultWeight;

  if (!hasExplicit && !hasLegacyOpt) {
    return {
      enabled: false,
      weight: legacyWeight,
      rho: 0,
      k: DEFAULT_BAND_PARAMS.k,
      participants: [],
      notices: [],
      valuesByNutrient: {},
      missingDataByNutrient: {},
      excludedIngredientIndices: new Set(),
      hasWorstViolation: false
    };
  }

  const globalRho = (hasExplicit && isFiniteNonNeg(explicitConfig.rho))
    ? explicitConfig.rho
    : (hasLegacyOpt && isFiniteNonNeg(legacyOptConfig.rho) ? legacyOptConfig.rho : DEFAULT_BAND_PARAMS.rho);
  const globalK = (hasExplicit && typeof explicitConfig.k === 'number' && Number.isFinite(explicitConfig.k) && explicitConfig.k > 1)
    ? explicitConfig.k
    : (hasLegacyOpt && typeof legacyOptConfig.k === 'number' && Number.isFinite(legacyOptConfig.k) && legacyOptConfig.k > 1
      ? legacyOptConfig.k
      : DEFAULT_BAND_PARAMS.k);

  // Merge nutrient specs per key WITHOUT stacking (explicit overrides targets-derived)
  const specMap = new Map();

  if (hasLegacyOpt) {
    const candidateKeys = [...ADDITIONAL_NUTRIENTS];
    if (targets && typeof targets === 'object') {
      Object.keys(targets).forEach(key => {
        if (!PRIMARY_MACROS.includes(key) && !candidateKeys.includes(key)) {
          const hasMode = targetModes && typeof targetModes === 'object' &&
            (targetModes[key] === TARGET_MODES.MIN || targetModes[key] === TARGET_MODES.MAX || targetModes[key] === TARGET_MODES.EXACT || targetModes[key] === TARGET_MODES.RANGE);
          const objMode = targets[key] && typeof targets[key] === 'object' && !Array.isArray(targets[key]) &&
            (targets[key].mode || targets[key].type || targets[key].min !== undefined || targets[key].max !== undefined || targets[key].lower !== undefined || targets[key].upper !== undefined);
          if (hasMode || objMode) {
            candidateKeys.push(key);
          }
        }
      });
    }

    candidateKeys.forEach(key => {
      const rawTarget = targets?.[key];
      const cfg = normalizeTargetConfig(key, rawTarget, targetModes);
      if (!cfg.configured || !cfg.valid) return;
      const rawExplicitMode = (rawTarget && typeof rawTarget === 'object' && !Array.isArray(rawTarget) && (rawTarget.mode || rawTarget.type))
        ? (rawTarget.mode || rawTarget.type)
        : targetModes?.[key];
      const mode = (!(key in DEFAULT_MODE_KNOWN) && (rawExplicitMode === TARGET_MODES.MIN || rawExplicitMode === TARGET_MODES.MAX || rawExplicitMode === TARGET_MODES.EXACT || rawExplicitMode === TARGET_MODES.RANGE))
        ? rawExplicitMode
        : cfg.mode;

      let lower = null;
      let upper = null;
      if (mode === TARGET_MODES.RANGE) {
        lower = cfg.min;
        upper = cfg.max;
      } else if (mode === TARGET_MODES.MIN) {
        if (!isFiniteNonNeg(cfg.value)) return;
        lower = cfg.value;
      } else if (mode === TARGET_MODES.MAX) {
        if (!isFiniteNonNeg(cfg.value)) return;
        upper = cfg.value;
      } else if (mode === TARGET_MODES.EXACT) {
        if (!isFiniteNonNeg(cfg.value)) return;
        lower = cfg.value;
        upper = cfg.value;
      } else {
        return;
      }

      if (lower === null && upper === null) return;
      specMap.set(key, {
        source: 'targets',
        lower,
        upper,
        wL: lower !== null ? legacyWeight : 0,
        wU: upper !== null ? legacyWeight : 0,
        dL: null,
        dU: null,
        k: globalK
      });
    });
  }

  if (hasExplicit) {
    Object.entries(explicitConfig).forEach(([key, entry]) => {
      if (BAND_META_KEYS.has(key)) return;
      if (!entry || typeof entry !== 'object') return;
      if (entry.enabled === false) {
        specMap.delete(key);
        return;
      }

      // Accept explicit band fields (`lower`/`min`, `upper`/`max`) OR legacy `target`
      let lower = null;
      let upper = null;
      const hasBandLower = entry.lower !== undefined || entry.min !== undefined;
      const hasBandUpper = entry.upper !== undefined || entry.max !== undefined;

      if (hasBandLower || hasBandUpper) {
        const parsedL = parseOptionalBound(entry.lower !== undefined ? entry.lower : entry.min);
        const parsedU = parseOptionalBound(entry.upper !== undefined ? entry.upper : entry.max);
        if (Number.isNaN(parsedL) || Number.isNaN(parsedU)) {
          throw new Error(`Invalid band bounds for nutrient "${key}": bounds must be non-negative numbers or omitted.`);
        }
        lower = parsedL;
        upper = parsedU;
      } else if (entry.target !== undefined) {
        const cfg = normalizeTargetConfig(key, entry.target, targetModes);
        if (!cfg.configured || !cfg.valid) return;
        if (cfg.mode === TARGET_MODES.RANGE) {
          lower = cfg.min;
          upper = cfg.max;
        } else if (cfg.mode === TARGET_MODES.MIN) {
          lower = cfg.value;
        } else if (cfg.mode === TARGET_MODES.MAX) {
          upper = cfg.value;
        } else if (cfg.mode === TARGET_MODES.EXACT) {
          lower = cfg.value;
          upper = cfg.value;
        }
      } else if (targets?.[key] !== undefined && entry.enabled === true) {
        const cfg = normalizeTargetConfig(key, targets[key], targetModes);
        if (!cfg.configured || !cfg.valid) return;
        if (cfg.mode === TARGET_MODES.RANGE) {
          lower = cfg.min;
          upper = cfg.max;
        } else if (cfg.mode === TARGET_MODES.MIN) {
          lower = cfg.value;
        } else if (cfg.mode === TARGET_MODES.MAX) {
          upper = cfg.value;
        } else if (cfg.mode === TARGET_MODES.EXACT) {
          lower = cfg.value;
          upper = cfg.value;
        }
      }

      if (lower !== null && upper !== null && lower > upper) {
        throw new Error(`Invalid band for nutrient "${key}": lower (${lower}) cannot exceed upper (${upper}).`);
      }
      if (lower === null && upper === null) {
        specMap.delete(key);
        return;
      }

      const baseWeight = isFiniteNonNeg(entry.weight) ? entry.weight : null;
      const wL = lower !== null
        ? (isFiniteNonNeg(entry.wL) ? entry.wL : (baseWeight !== null ? baseWeight : 0))
        : 0;
      const wU = upper !== null
        ? (isFiniteNonNeg(entry.wU) ? entry.wU : (baseWeight !== null ? baseWeight : 0))
        : 0;

      if (wL <= 0 && wU <= 0) {
        specMap.delete(key);
        return;
      }

      if (entry.dL !== undefined && entry.dL !== null && !isFinitePos(entry.dL)) {
        throw new Error(`Invalid dL for nutrient "${key}": must be a positive finite number.`);
      }
      if (entry.dU !== undefined && entry.dU !== null && !isFinitePos(entry.dU)) {
        throw new Error(`Invalid dU for nutrient "${key}": must be a positive finite number.`);
      }
      if (entry.k !== undefined && entry.k !== null && !(typeof entry.k === 'number' && Number.isFinite(entry.k) && entry.k > 1)) {
        throw new Error(`Invalid slope multiplier k for nutrient "${key}": must satisfy k > 1.`);
      }

      const kVal = (typeof entry.k === 'number' && Number.isFinite(entry.k) && entry.k > 1)
        ? entry.k
        : globalK;

      specMap.set(key, {
        source: 'explicit',
        lower,
        upper,
        wL,
        wU,
        dL: isFinitePos(entry.dL) ? entry.dL : null,
        dU: isFinitePos(entry.dU) ? entry.dU : null,
        k: kVal
      });
    });
  }

  const participants = [];
  const notices = [];
  const valuesByNutrient = {};
  const missingDataByNutrient = {};
  const excludedIngredientIndices = new Set();

  specMap.forEach((spec, key) => {
    const hasLower = spec.lower !== null && (spec.wL > 0 || globalRho > 0);
    const hasUpper = spec.upper !== null && (spec.wU > 0 || globalRho > 0);
    if (!hasLower && !hasUpper) return;

    const dL = hasLower ? (spec.dL ?? resolveDefaultScale(spec.lower)) : null;
    const dU = hasUpper ? (spec.dU ?? resolveDefaultScale(spec.upper)) : null;

    const cfUnknown = Boolean(customFoodPlanningTotals?.[`${key}Unknown`]);
    const cfConsumed = (!cfUnknown && typeof customFoodPlanningTotals?.[key] === 'number' && Number.isFinite(customFoodPlanningTotals[key]))
      ? customFoodPlanningTotals[key]
      : 0;
    const remainingLower = hasLower ? (cfUnknown ? spec.lower : (spec.lower - cfConsumed)) : null;
    const remainingUpper = hasUpper ? (cfUnknown ? spec.upper : (spec.upper - cfConsumed)) : null;

    const missingIds = [];
    const values = rawIngredients.map((rawIng, idx) => {
      const pv = getPlanningValue(key, rawIng);
      if (pv !== null && Number.isFinite(pv) && pv >= 0) return pv;
      const parsed = parseOptionalNutrient(rawIng?.[key]);
      if (parsed !== null) return parsed;
      // Do NOT coerce missing to 0 — keep null and exclude unrecorded ingredient from selection
      missingIds.push(rawIng?.id || rawIng?.name || `ing_${idx}`);
      excludedIngredientIndices.add(idx);
      return null;
    });

    if (missingIds.length > 0) {
      notices.push(`${missingIds.length} ingredients lack ${key} data (excluded from free selection; not imputed as 0)`);
    }
    if (cfUnknown) {
      notices.push(`Custom foods have incomplete ${key} data`);
    }

    valuesByNutrient[key] = values;
    missingDataByNutrient[key] = missingIds;

    const mode = (hasLower && hasUpper)
      ? (spec.lower === spec.upper ? TARGET_MODES.EXACT : TARGET_MODES.RANGE)
      : (hasLower ? TARGET_MODES.MIN : TARGET_MODES.MAX);

    participants.push({
      nutrient: key,
      source: spec.source,
      mode,
      hasLower,
      hasUpper,
      lower: hasLower ? spec.lower : null,
      upper: hasUpper ? spec.upper : null,
      remainingLower,
      remainingUpper,
      dL,
      dU,
      wL: hasLower ? spec.wL : 0,
      wU: hasUpper ? spec.wU : 0,
      k: spec.k,
      consumedByCustomFoods: cfUnknown ? null : cfConsumed,
      customFoodUnknown: cfUnknown,
      lowerConstraintName: hasLower ? `band_L_${key}` : null,
      upperConstraintName: hasUpper ? `band_U_${key}` : null,
      s1VarName: hasLower ? `band_s1_${key}` : null,
      s2VarName: hasLower ? `band_s2_${key}` : null,
      s1CapName: hasLower ? `band_s1cap_${key}` : null,
      zLowerConstraintName: (hasLower && globalRho > 0) ? `band_zL_${key}` : null,
      e1VarName: hasUpper ? `band_e1_${key}` : null,
      e2VarName: hasUpper ? `band_e2_${key}` : null,
      e1CapName: hasUpper ? `band_e1cap_${key}` : null,
      zUpperConstraintName: (hasUpper && globalRho > 0) ? `band_zU_${key}` : null,
      missingIngredientCount: missingIds.length,
      missingIngredientIds: missingIds,
      incompleteLockedData: cfUnknown
    });
  });

  const hasWorstViolation = globalRho > 0 && participants.length > 0;

  return {
    enabled: participants.length > 0,
    weight: legacyWeight,
    rho: hasWorstViolation ? globalRho : 0,
    k: globalK,
    participants,
    notices,
    valuesByNutrient,
    missingDataByNutrient,
    excludedIngredientIndices,
    hasWorstViolation
  };
}

const DEFAULT_MODE_KNOWN = Object.freeze({
  calories: true,
  protein: true,
  carbs: true,
  fat: true,
  fiber: true,
  sodium: true,
  potassium: true
});


function findUnknownMacros(ing) {
  return ['calories', 'protein', 'carbs', 'fat'].filter(k => (
    getPlanningValue(k, ing) === null && parseOptionalNutrient(ing[k]) === null
  ));
}
export function buildDietMilpModel(customState = state, {
  relaxIntegrality = false,
  excludeUnrecordedIngredientId = null,
  excludeVars = null,
  includeTotalErrorConstraint = null,
  includeSevenDimErrorModel = false,
  microObjectives = null,
  nutrientBands = null,
  timeout = PRECISION.SOLVER_TIMEOUT_MS,
  tolerance = PRECISION.SOLVER_MIP_GAP_TOLERANCE,
  absTolerance = undefined
} = {}) {
  const targets = customState.targets || state.targets;
  const targetModes = customState.targetModes || state.targetModes || {};
  // One plan. Records keyed to older meals are folded in by toSinglePlan.
  const plan = toSinglePlan({
    meals: customState.meals || state.meals,
    ingredients: customState.ingredients || state.ingredients,
    actuals: customState.actuals || {},
    eatenItems: customState.eatenItems || {},
    customFoods: customState.customFoods || state.customFoods || []
  });
  const meals = plan.meals;
  const weights = customState.weights || state.weights;
  const penalties = customState.penalties || state.penalties;
  const mealConstraints = customState.mealConstraints || state.mealConstraints;
  const { actuals, eatenItems } = plan;

  const unsortedIngredients = customState.ingredients || state.ingredients;
  // Canonical deterministic ordering prior to model/variable construction.
  // Assigns IDs on shallow copies only if missing so input array order is never mutated.
  const rawIngredients = sortIngredientsCanonically(
    unsortedIngredients.map(ing => {
      if (ing && typeof ing.id === 'string' && ing.id.trim() !== '') return ing;
      const copy = { ...ing };
      ensureIngredientId(copy, unsortedIngredients);
      return copy;
    })
  );
  // A blank macro is unknown, not zero: such a food cannot be planned.
  const unknownMacroIndices = new Set();
  rawIngredients.forEach((ing, i) => {
    if (findUnknownMacros(ing).length > 0) unknownMacroIndices.add(i);
  });
  const ingredients = rawIngredients.map((ing) => {
    const resolveNutrient = (nutrient) => {
      const p = getPlanningValue(nutrient, ing);
      if (p !== null) return p;
      const v = ing[nutrient];
      return (v === '' || typeof v === 'undefined' || v === null) ? 0 : Number(v);
    };
    return {
      ...ing,
      id: ensureIngredientId(ing, rawIngredients),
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

  const prefWeight = (weights && typeof weights.preference === 'number' && Number.isFinite(weights.preference) && weights.preference >= 0)
    ? weights.preference
    : DEFAULT_PREFERENCE_WEIGHT;

  const PREF_OBJECTIVE_SCALE = 0.15;
  const calWeightForBound = (weights && typeof weights.calories === 'number' && Number.isFinite(weights.calories) && weights.calories > 0)
    ? weights.calories
    : 0.2;

  const computePreferenceCostPerServing = (ing) => {
    if (prefWeight <= 0 || ing.preference === 'neutral') return 0;
    const kcalEquiv = Math.max(ing.calories || 0, 4 * (ing.protein || 0) + 4 * (ing.carbs || 0) + 9 * (ing.fat || 0));
    const energyShare = targets.calories > 0 ? (kcalEquiv / targets.calories) : 0;
    const rawStrength = prefWeight * PREF_OBJECTIVE_SCALE;

    if (ing.preference === 'preferred') {
      if (energyShare <= 0) return 0;
      const safeStrength = Math.min(rawStrength, 0.35 * calWeightForBound);
      return -safeStrength * energyShare;
    }
    if (ing.preference === 'not_preferred') {
      const share = energyShare > 0 ? energyShare : 0.02;
      return rawStrength * share;
    }
    return 0;
  };

  const macros = ['calories', 'protein', 'carbs', 'fat'];
  const mw = [weights.calories, weights.protein, weights.carbs, weights.fat];

  const simplicityPenalty = (penalties && typeof penalties.simplicity === 'number') ? penalties.simplicity : 0.0005;
  const quantityPenalty = (penalties && typeof penalties.quantity === 'number') ? penalties.quantity : 0.00001;

  const minIng = mealConstraints && typeof mealConstraints.minIngredients === 'number' ? mealConstraints.minIngredients : 0;
  const maxIng = mealConstraints && typeof mealConstraints.maxIngredients === 'number' ? mealConstraints.maxIngredients : 0;

  // Hard minimum quantity metadata (universal x_i = 0 OR x_i >= 2 g semi-continuous constraint)
  const minHardInfos = ingredients.map(ing => computeMinHardServings(ing));
  const needsSemiContinuous = ingredients.some((ing, i) => {
    if (unknownMacroIndices.has(i)) return false;
    const info = minHardInfos[i];
    return Boolean(info && info.enforced && Number.isFinite(info.minServings) && info.minServings > 0);
  });

  // Determine if discrete integer/binary selection constraints are actively required
  const needsBinaries = (minIng > 1) ||
    (maxIng > 0 && maxIng < ingredients.length) ||
    ingredients.some(ing => typeof ing.minServings === 'number' && ing.minServings > 0) ||
    needsSemiContinuous;

  const hasDiscrete = ingredients.some(ing => ing.quantityMode === 'discrete');

  const effectiveAbsTolerance = (typeof absTolerance === 'number' && Number.isFinite(absTolerance) && absTolerance >= 0)
    ? absTolerance
    : (tolerance > 0 ? PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE : 0);

  const model = {
    optimize: 'cost',
    opType: 'min',
    constraints: {},
    variables: {},
    options: {
      timeout,
      tolerance,
      absTolerance: effectiveAbsTolerance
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
  // Keep full logged totals solely to preserve existing solver total_error constraint semantics
  const customFoodTotals = summarizeCustomFoodTotals(customFoods, { meals, useLogged: true });
  const customFoodPlanningTotals = summarizeCustomFoodTotals(customFoods, { meals, usePlanning: true });
  const nutrientBandModel = resolveNutrientBands({
    explicitConfig: nutrientBands ?? customState?.nutrientBands ?? microObjectives ?? customState?.microObjectives ?? null,
    legacyOptConfig: customState?.micronutrientOptimization ?? null,
    targets,
    targetModes,
    customFoodPlanningTotals,
    rawIngredients
  });
  const activeMicroObjectives = nutrientBandModel.participants.filter(p => p.source === 'explicit');

  const hasTotalErrBound = typeof includeTotalErrorConstraint === 'number' &&
    Number.isFinite(includeTotalErrorConstraint) &&
    includeTotalErrorConstraint >= 0;
  const buildErrorModel = hasTotalErrBound || Boolean(includeSevenDimErrorModel);

  if (hasTotalErrBound) {
    model.constraints['total_error'] = { max: includeTotalErrorConstraint };
  }

  // Track which constraint name tracks each macro's deviation for total_error
  // plus canonical seven-dimension error term metadata across ALL_NUTRIENTS.
  const errorConstraintByMacro = {};
  const errorTermsByNutrient = {};
  const errorModelMeta = {
    enabled: buildErrorModel,
    configuredNutrients: [],
    evaluatedNutrients: [],
    unknownNutrients: [],
    unconfiguredNutrients: [],
    zeroTargetNutrients: [],
    excludedMissingByNutrient: {},
    excludedIngredientIndices: new Set(),
    reasons: {},
    notices: []
  };

  // Pre-compute target-excluded ID and recorded-lock checks for additional nutrients
  // so missing values are never silently coerced to 0 in seven-dimension error constraints.
  const excludedIdUpper = excludeUnrecordedIngredientId ? String(excludeUnrecordedIngredientId).trim().toUpperCase() : null;
  const excludedVarSet = excludeVars instanceof Set
    ? excludeVars
    : (Array.isArray(excludeVars) ? new Set(excludeVars) : null);

  // Pre-scan missing data for additional nutrients when the 7D error model is active
  const precheckErrorLockInfo = ingredients.map((ing, i) => {
    const actualRec = getActualRecord(meals[0], ing, 0, i, actuals);
    const eatenRec = getEatenItemRecord(meals[0], ing, 0, i, eatenItems);
    const lockInfo = resolveMealItemLock(actualRec, eatenRec);
    const isMeasuredEaten = customFoods.some(cf =>
      ((cf.amountEaten || 0) > 0 || cf.isCompleted === true) && (
        (cf.foodDefId && String(cf.foodDefId).toUpperCase() === String(ing.id).toUpperCase()) ||
        (cf.foodDefinitionId && String(cf.foodDefinitionId).toUpperCase() === String(ing.id).toUpperCase())
      )
    );
    const isTargetExcluded = Boolean(excludedIdUpper && (
      String(ing.id).toUpperCase() === excludedIdUpper ||
      (ing.foodDefinitionId && String(ing.foodDefinitionId).toUpperCase() === excludedIdUpper) ||
      (ing.legacyId && String(ing.legacyId).toUpperCase() === excludedIdUpper)
    ));
    return {
      isRecorded: lockInfo.locked,
      lockQty: lockInfo.lockQuantity,
      isMeasuredEaten,
      isTargetExcluded
    };
  });

  // 1. Daily macro constraints (with deviation variables dP and dM)
  //    Use remaining targets for constraint RHS.
  //    Deviation coefficient normalization uses ORIGINAL targets for consistent weighting.
  macros.forEach((m, mi) => {
    const c = `daily_${m}`;
    const constraintTarget = remainingTargets[m].value;
    model.constraints[c] = { equal: constraintTarget };
    // Normalize using original target so weights remain meaningful
    const coeff = targets[m] > 0 ? mw[mi] / targets[m] : 1.0;

    const dP = { cost: coeff, [c]: -1 };
    const dM = { cost: coeff, [c]: 1 };

    if (buildErrorModel) {
      const cfg = normalizeTargetConfig(m, targets[m], targetModes);
      const customKnownM = (customFoodTotals && customFoodTotals[`${m}HasKnown`] && typeof customFoodTotals[m] === 'number')
        ? customFoodTotals[m]
        : 0;
      const cfUnknownM = Boolean(customFoodTotals?.[`${m}Unknown`]);

      if (!cfg.configured || !cfg.valid) {
        if (cfg.configured && !cfg.valid) {
          errorModelMeta.configuredNutrients.push(m);
          errorModelMeta.unknownNutrients.push(m);
          errorModelMeta.reasons[m] = 'invalid_target';
        } else {
          errorModelMeta.unconfiguredNutrients.push(m);
        }
      } else if (cfUnknownM) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.unknownNutrients.push(m);
        errorModelMeta.reasons[m] = 'incomplete_custom_food_intake';
        errorModelMeta.notices.push(`Custom foods have incomplete ${m} data; ${m} error cannot be evaluated.`);
      } else if (cfg.mode === TARGET_MODES.EXACT) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        const exactRemainingM = cfg.value - customKnownM;
        const errCoeff = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) errorModelMeta.zeroTargetNutrients.push(m);

        if (Math.abs(exactRemainingM - constraintTarget) <= 1e-9) {
          if (hasTotalErrBound && errCoeff > 0) {
            dP['total_error'] = errCoeff;
            dM['total_error'] = errCoeff;
          }
          errorConstraintByMacro[m] = c;
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.EXACT,
            evaluable: true,
            target: cfg.value,
            targetRange: null,
            remainingTarget: exactRemainingM,
            constraintNames: [c],
            exactConstraint: c,
            usesPrimaryDeviations: true,
            errPlusVar: `dP_${m}`,
            errMinusVar: `dM_${m}`,
            coeffPlus: errCoeff,
            coeffMinus: errCoeff
          };
        } else {
          const errC = `err_daily_${m}`;
          model.constraints[errC] = { equal: exactRemainingM };
          const errP = { cost: 0, [errC]: -1 };
          const errM = { cost: 0, [errC]: 1 };
          if (hasTotalErrBound && errCoeff > 0) {
            errP['total_error'] = errCoeff;
            errM['total_error'] = errCoeff;
          }
          if (cfg.value > 0) {
            model.variables[`errP_${m}`] = errP;
            model.variables[`errM_${m}`] = errM;
          }
          errorConstraintByMacro[m] = errC;
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.EXACT,
            evaluable: true,
            target: cfg.value,
            targetRange: null,
            remainingTarget: exactRemainingM,
            constraintNames: [errC],
            exactConstraint: errC,
            usesPrimaryDeviations: false,
            errPlusVar: cfg.value > 0 ? `errP_${m}` : null,
            errMinusVar: cfg.value > 0 ? `errM_${m}` : null,
            coeffPlus: errCoeff,
            coeffMinus: errCoeff
          };
        }
      } else if (cfg.mode === TARGET_MODES.MIN) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(m);
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.MIN,
            evaluable: true,
            target: 0,
            targetRange: null,
            constraintNames: [],
            zeroTargetSatisfied: true
          };
        } else {
          const remL = cfg.value - customKnownM;
          const errC = `err_L_${m}`;
          const errCoeff = 100 / cfg.value;
          model.constraints[errC] = { min: remL };
          const errM = { cost: 0, [errC]: 1 };
          if (hasTotalErrBound) errM['total_error'] = errCoeff;
          model.variables[`errM_${m}`] = errM;
          errorConstraintByMacro[m] = errC;
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.MIN,
            evaluable: true,
            target: cfg.value,
            targetRange: null,
            remainingLower: remL,
            constraintNames: [errC],
            lowerConstraint: errC,
            errMinusVar: `errM_${m}`,
            coeffMinus: errCoeff
          };
        }
      } else if (cfg.mode === TARGET_MODES.MAX) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        const remU = cfg.value - customKnownM;
        const errC = `err_U_${m}`;
        model.constraints[errC] = { max: remU };
        const errCoeff = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(m);
        } else {
          const errP = { cost: 0, [errC]: -1 };
          if (hasTotalErrBound) errP['total_error'] = errCoeff;
          model.variables[`errP_${m}`] = errP;
        }
        errorConstraintByMacro[m] = errC;
        errorTermsByNutrient[m] = {
          nutrient: m,
          mode: TARGET_MODES.MAX,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingUpper: remU,
          constraintNames: [errC],
          upperConstraint: errC,
          errPlusVar: cfg.value > 0 ? `errP_${m}` : null,
          coeffPlus: errCoeff
        };
      } else if (cfg.mode === TARGET_MODES.RANGE) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        const constraintNames = [];
        const term = {
          nutrient: m,
          mode: TARGET_MODES.RANGE,
          evaluable: true,
          target: null,
          targetRange: { min: cfg.min, max: cfg.max },
          constraintNames
        };
        if (cfg.min !== null && cfg.min > 0) {
          const errCL = `err_L_${m}`;
          const coeffL = 100 / cfg.min;
          model.constraints[errCL] = { min: cfg.min - customKnownM };
          const errM = { cost: 0, [errCL]: 1 };
          if (hasTotalErrBound) errM['total_error'] = coeffL;
          model.variables[`errM_${m}`] = errM;
          constraintNames.push(errCL);
          term.lowerConstraint = errCL;
          term.errMinusVar = `errM_${m}`;
          term.coeffMinus = coeffL;
        }
        if (cfg.max !== null) {
          const errCU = `err_U_${m}`;
          model.constraints[errCU] = { max: cfg.max - customKnownM };
          constraintNames.push(errCU);
          term.upperConstraint = errCU;
          if (cfg.max > 0) {
            const coeffU = 100 / cfg.max;
            const errP = { cost: 0, [errCU]: -1 };
            if (hasTotalErrBound) errP['total_error'] = coeffU;
            model.variables[`errP_${m}`] = errP;
            term.errPlusVar = `errP_${m}`;
            term.coeffPlus = coeffU;
          } else {
            errorModelMeta.zeroTargetNutrients.push(m);
          }
        }
        errorConstraintByMacro[m] = constraintNames[0] || c;
        errorTermsByNutrient[m] = term;
      }
    }

    model.variables[`dP_${m}`] = dP;
    model.variables[`dM_${m}`] = dM;
  });

  // 1b-err. Additional nutrient (fiber, sodium, potassium) exact/directional constraints
  //         for the unified seven-dimension total error model.
  if (buildErrorModel) {
    ADDITIONAL_NUTRIENTS.forEach(k => {
      const cfg = normalizeTargetConfig(k, targets[k], targetModes);
      if (!cfg.configured) {
        errorModelMeta.unconfiguredNutrients.push(k);
        return;
      }
      errorModelMeta.configuredNutrients.push(k);
      if (!cfg.valid) {
        errorModelMeta.unknownNutrients.push(k);
        errorModelMeta.reasons[k] = 'invalid_target';
        return;
      }
      if (customFoodTotals?.[`${k}Unknown`]) {
        errorModelMeta.unknownNutrients.push(k);
        errorModelMeta.reasons[k] = 'incomplete_custom_food_intake';
        errorModelMeta.notices.push(`Custom foods have incomplete ${k} data; ${k} cannot be evaluated without imputing zero.`);
        return;
      }

      // Check locked/recorded items for missing data (never impute 0)
      let lockedMissing = false;
      const missingIds = [];
      ingredients.forEach((ing, i) => {
        const info = precheckErrorLockInfo[i];
        const val = ing[k];
        if (info.isRecorded) {
          if (info.lockQty > PRECISION.NUMERICAL_ZERO_EPS && (val === null || val === undefined || !Number.isFinite(val))) {
            lockedMissing = true;
          }
          return;
        }
        if (ing.availability === 'out' || info.isMeasuredEaten || info.isTargetExcluded || unknownMacroIndices.has(i) || (excludedVarSet && excludedVarSet.has(`x_${i}`))) {
          return;
        }
        if (val === null || val === undefined || !Number.isFinite(val)) {
          missingIds.push(ing.id || ing.name || `ing_${i}`);
          errorModelMeta.excludedIngredientIndices.add(i);
        }
      });

      if (lockedMissing) {
        errorModelMeta.unknownNutrients.push(k);
        errorModelMeta.reasons[k] = 'incomplete_locked_intake';
        errorModelMeta.notices.push(`A recorded item lacks ${k} data; ${k} cannot be evaluated without imputing zero.`);
        return;
      }

      if (missingIds.length > 0) {
        errorModelMeta.excludedMissingByNutrient[k] = missingIds;
        errorModelMeta.notices.push(`${missingIds.length} ingredient(s) lack ${k} data and were excluded from ${k}-constrained selection (not treated as 0).`);
      }

      const cfKnown = (customFoodTotals && customFoodTotals[`${k}HasKnown`] && typeof customFoodTotals[k] === 'number' && Number.isFinite(customFoodTotals[k]))
        ? customFoodTotals[k]
        : 0;

      errorModelMeta.evaluatedNutrients.push(k);

      if (cfg.mode === TARGET_MODES.MIN) {
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(k);
          errorTermsByNutrient[k] = {
            nutrient: k,
            mode: TARGET_MODES.MIN,
            evaluable: true,
            target: 0,
            targetRange: null,
            constraintNames: [],
            zeroTargetSatisfied: true
          };
          return;
        }
        const remL = cfg.value - cfKnown;
        const errC = `err_L_${k}`;
        const coeffL = 100 / cfg.value;
        model.constraints[errC] = { min: remL };
        const errM = { cost: 0, [errC]: 1 };
        if (hasTotalErrBound) errM['total_error'] = coeffL;
        model.variables[`errM_${k}`] = errM;
        errorTermsByNutrient[k] = {
          nutrient: k,
          mode: TARGET_MODES.MIN,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingLower: remL,
          constraintNames: [errC],
          lowerConstraint: errC,
          errMinusVar: `errM_${k}`,
          coeffMinus: coeffL
        };
      } else if (cfg.mode === TARGET_MODES.MAX) {
        const remU = cfg.value - cfKnown;
        const errC = `err_U_${k}`;
        model.constraints[errC] = { max: remU };
        const coeffU = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(k);
        } else {
          const errP = { cost: 0, [errC]: -1 };
          if (hasTotalErrBound) errP['total_error'] = coeffU;
          model.variables[`errP_${k}`] = errP;
        }
        errorTermsByNutrient[k] = {
          nutrient: k,
          mode: TARGET_MODES.MAX,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingUpper: remU,
          constraintNames: [errC],
          upperConstraint: errC,
          errPlusVar: cfg.value > 0 ? `errP_${k}` : null,
          coeffPlus: coeffU
        };
      } else if (cfg.mode === TARGET_MODES.EXACT) {
        const remT = cfg.value - cfKnown;
        const errC = `err_daily_${k}`;
        model.constraints[errC] = { equal: remT };
        const coeff = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(k);
        } else {
          const errP = { cost: 0, [errC]: -1 };
          const errM = { cost: 0, [errC]: 1 };
          if (hasTotalErrBound) {
            errP['total_error'] = coeff;
            errM['total_error'] = coeff;
          }
          model.variables[`errP_${k}`] = errP;
          model.variables[`errM_${k}`] = errM;
        }
        errorTermsByNutrient[k] = {
          nutrient: k,
          mode: TARGET_MODES.EXACT,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingTarget: remT,
          constraintNames: [errC],
          exactConstraint: errC,
          usesPrimaryDeviations: false,
          errPlusVar: cfg.value > 0 ? `errP_${k}` : null,
          errMinusVar: cfg.value > 0 ? `errM_${k}` : null,
          coeffPlus: coeff,
          coeffMinus: coeff
        };
      } else if (cfg.mode === TARGET_MODES.RANGE) {
        const constraintNames = [];
        const term = {
          nutrient: k,
          mode: TARGET_MODES.RANGE,
          evaluable: true,
          target: null,
          targetRange: { min: cfg.min, max: cfg.max },
          constraintNames
        };
        if (cfg.min !== null && cfg.min > 0) {
          const errCL = `err_L_${k}`;
          const coeffL = 100 / cfg.min;
          model.constraints[errCL] = { min: cfg.min - cfKnown };
          const errM = { cost: 0, [errCL]: 1 };
          if (hasTotalErrBound) errM['total_error'] = coeffL;
          model.variables[`errM_${k}`] = errM;
          constraintNames.push(errCL);
          term.lowerConstraint = errCL;
          term.errMinusVar = `errM_${k}`;
          term.coeffMinus = coeffL;
        }
        if (cfg.max !== null) {
          const errCU = `err_U_${k}`;
          model.constraints[errCU] = { max: cfg.max - cfKnown };
          constraintNames.push(errCU);
          term.upperConstraint = errCU;
          if (cfg.max > 0) {
            const coeffU = 100 / cfg.max;
            const errP = { cost: 0, [errCU]: -1 };
            if (hasTotalErrBound) errP['total_error'] = coeffU;
            model.variables[`errP_${k}`] = errP;
            term.errPlusVar = `errP_${k}`;
            term.coeffPlus = coeffU;
          } else {
            errorModelMeta.zeroTargetNutrients.push(k);
          }
        }
        errorTermsByNutrient[k] = term;
      }
    });
  }

  // 1a. Unified two-segment piecewise-linear nutrient bands (no directional rewards, no stacking).
  //     Lower side (when configured):
  //       x/dL + s1 + s2 >= L_rem/dL,   0 <= s1 <= 1,  s2 >= 0,  cost = wL*(s1 + k*s2)
  //     Upper side (when configured):
  //       x/dU - e1 - e2 <= U_rem/dU,   0 <= e1 <= 1,  e2 >= 0,  cost = wU*(e1 + k*e2)
  //     Worst normalized violation (when rho > 0):
  //       z >= s1 + s2  and  z >= e1 + e2,  cost = rho * z
  if (nutrientBandModel.enabled && nutrientBandModel.participants.length > 0) {
    let worstVar = null;
    if (nutrientBandModel.hasWorstViolation) {
      worstVar = { cost: nutrientBandModel.rho };
    }

    nutrientBandModel.participants.forEach(p => {
      if (p.hasLower) {
        model.constraints[p.lowerConstraintName] = { min: p.remainingLower / p.dL };
        model.constraints[p.s1CapName] = { max: 1 };
        const s1Entry = {
          cost: p.wL,
          [p.lowerConstraintName]: 1,
          [p.s1CapName]: 1
        };
        const s2Entry = {
          cost: p.wL * p.k,
          [p.lowerConstraintName]: 1
        };
        if (p.zLowerConstraintName && worstVar) {
          model.constraints[p.zLowerConstraintName] = { min: 0 };
          s1Entry[p.zLowerConstraintName] = -1;
          s2Entry[p.zLowerConstraintName] = -1;
          worstVar[p.zLowerConstraintName] = 1;
        }
        model.variables[p.s1VarName] = s1Entry;
        model.variables[p.s2VarName] = s2Entry;
      }

      if (p.hasUpper) {
        model.constraints[p.upperConstraintName] = { max: p.remainingUpper / p.dU };
        model.constraints[p.e1CapName] = { max: 1 };
        const e1Entry = {
          cost: p.wU,
          [p.upperConstraintName]: -1,
          [p.e1CapName]: 1
        };
        const e2Entry = {
          cost: p.wU * p.k,
          [p.upperConstraintName]: -1
        };
        if (p.zUpperConstraintName && worstVar) {
          model.constraints[p.zUpperConstraintName] = { min: 0 };
          e1Entry[p.zUpperConstraintName] = -1;
          e2Entry[p.zUpperConstraintName] = -1;
          worstVar[p.zUpperConstraintName] = 1;
        }
        model.variables[p.e1VarName] = e1Entry;
        model.variables[p.e2VarName] = e2Entry;
      }
    });

    if (worstVar) {
      model.variables['band_z'] = worstVar;
    }
  }

  // 1b. Macro-calorie soft reconciliation constraints:
  //     -e_macroKcal <= sum_i d_i x_i <= e_macroKcal
  //     where d_i = calories_i - (4 * protein_i + 4 * carbs_i + 9 * fat_i).
  //     Represented as two standard upper-bound constraints:
  //       sum_i d_i x_i - e_macroKcal <= 0  (macro_reconcile_pos)
  //      -sum_i d_i x_i - e_macroKcal <= 0  (macro_reconcile_neg)
  // Reported energy need not equal 4P+4C+9F (fiber, label rounding), so this term is only a tie-breaker.
  // Moving a total by 1 unit changes e_macroKcal by at most k kcal (k = 1, 4, 4, 9). Keeping r*k/kcalTarget
  // below weight/target for every term means a plan that meets all four targets always beats one that does not.
  const tieBreakLimits = macros
    .map((m, idx) => (targets[m] > 0 ? (mw[idx] * targets.calories) / ([1, 4, 4, 9][idx] * targets[m]) : null))
    .filter(limit => limit !== null);
  const macroReconcileWeight = Math.min(
    (weights && typeof weights.macroReconciliation === 'number') ? weights.macroReconciliation : 0.5,
    ...tieBreakLimits.map(limit => 0.9 * limit)
  );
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

  // 2. Ingredient-count limits for the plan (if binaries needed)
  if (needsBinaries) {
    if (minIng > 0) model.constraints.ing_min = { min: minIng };
    if (maxIng > 0) model.constraints.ing_max = { max: maxIng };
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

  const prefCostByVar = {};

  // 5. Decision variables: x_i_j (servings), optional z_i_j (binary selection), and soft boundary excess
  ingredients.forEach((ing, i) => {
    const maxS = typeof ing.maxServings === 'number' && ing.maxServings > 0 ? ing.maxServings : 10;
    const userMinS = typeof ing.minServings === 'number' && ing.minServings > 0 ? ing.minServings : 0;
    const minHardInfo = minHardInfos[i] || { enforced: false, minServings: 0 };
    const effectiveMinS = minHardInfo.enforced ? Math.max(userMinS, minHardInfo.minServings) : userMinS;
    const prefS = typeof ing.preferredServings === 'number' && ing.preferredServings > 0 ? ing.preferredServings : 1.0;
    const prefCost = computePreferenceCostPerServing(ing);
    const hasDailyCap = ing.availability in AVAILABILITY_CAPS;
    const effectiveMaxS = hasDailyCap ? Math.min(maxS, AVAILABILITY_CAPS[ing.availability]) : maxS;
    // If an ingredient's upper bound cannot even reach the hard 2 g minimum, its only valid state is 0 (excluded).
    const cannotReachMinQty = Boolean(
      minHardInfo.enforced &&
      userMinS <= effectiveMaxS + 1e-12 &&
      effectiveMaxS < effectiveMinS - 1e-12
    );
    const dMacro = ing.calories - (4 * ing.protein + 4 * ing.carbs + 9 * ing.fat);

    const isMeasuredEaten = customFoods.some(cf =>
      ((cf.amountEaten || 0) > 0 || cf.isCompleted === true) && (
        (cf.foodDefId && String(cf.foodDefId).toUpperCase() === String(ing.id).toUpperCase()) ||
        (cf.foodDefinitionId && String(cf.foodDefinitionId).toUpperCase() === String(ing.id).toUpperCase())
      )
    );

    const isTargetExcluded = Boolean(excludedIdUpper && (
      String(ing.id).toUpperCase() === excludedIdUpper ||
      (ing.foodDefinitionId && String(ing.foodDefinitionId).toUpperCase() === excludedIdUpper) ||
      (ing.legacyId && String(ing.legacyId).toUpperCase() === excludedIdUpper)
    ));

    {
      const meal = meals[0];
      const j = 0;
      const v_x = `x_${i}`;
      const v_z = `z_${i}`;
      const v_excess = `excess_${i}`;

      const actualRec = getActualRecord(meal, ing, j, i, actuals);
      const eatenRec = getEatenItemRecord(meal, ing, j, i, eatenItems);
      const lockInfo = resolveMealItemLock(actualRec, eatenRec);
      const lockQty = lockInfo.lockQuantity;
      const isRecorded = lockInfo.locked;

      if (isRecorded) {
        // Recorded actual quantity is an immutable physical observation
        const sActual = lockQty / (ing.servingSize || 100);
        const xEntry = {
          cost: 0
        };

        macros.forEach(m => {
          xEntry[`daily_${m}`] = ing[m];
        });
        if (buildErrorModel) {
          ALL_NUTRIENTS.forEach(k => {
            const term = errorTermsByNutrient[k];
            if (!term || !term.evaluable || !Array.isArray(term.constraintNames)) return;
            const val = ing[k];
            if (typeof val !== 'number' || !Number.isFinite(val)) return;
            term.constraintNames.forEach(cName => {
              if (cName !== `daily_${k}`) {
                xEntry[cName] = val;
              }
            });
          });
        }
        if (nutrientBandModel.enabled && nutrientBandModel.participants.length > 0) {
          nutrientBandModel.participants.forEach(p => {
            const val = nutrientBandModel.valuesByNutrient[p.nutrient]?.[i];
            if (val === null || val === undefined || !Number.isFinite(val)) {
              // Recorded observation lacks data for an active band nutrient: do not coerce to 0.
              p.incompleteLockedData = true;
              return;
            }
            if (val !== 0) {
              if (p.hasLower && p.lowerConstraintName) {
                xEntry[p.lowerConstraintName] = val / p.dL;
              }
              if (p.hasUpper && p.upperConstraintName) {
                xEntry[p.upperConstraintName] = val / p.dU;
              }
            }
          });
        }
        xEntry['macro_reconcile_pos'] = dMacro;
        xEntry['macro_reconcile_neg'] = -dMacro;

        // Note: Recorded consumption does NOT consume remaining inventory cap
        // (daily_cap_i is reserved for unrecorded allocation going forward)

        // Lock variable exactly to recorded physical portion
        const fixBnd = `fix_${i}`;
        model.constraints[fixBnd] = { equal: sActual };
        xEntry[fixBnd] = 1;

        if (needsBinaries) {
          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          }
          const isSelected = sActual > PRECISION.NUMERICAL_ZERO_EPS;
          const zEntry = { cost: 0 };
          const fixZ = `fix_z_${i}`;
          model.constraints[fixZ] = { equal: isSelected ? 1 : 0 };
          zEntry[fixZ] = 1;

          if (isSelected) {
            if (minIng > 0) zEntry.ing_min = 1;
            if (maxIng > 0) zEntry.ing_max = 1;
          }
          model.variables[v_z] = zEntry;
        }

        model.variables[v_x] = xEntry;
      } else if (ing.availability === 'out' || isMeasuredEaten || isTargetExcluded || cannotReachMinQty || nutrientBandModel.excludedIngredientIndices.has(i) || errorModelMeta.excludedIngredientIndices.has(i) || unknownMacroIndices.has(i) || (excludedVarSet && excludedVarSet.has(v_x))) {
        // Unrecorded item for an OUT ingredient, already-consumed measured ingredient, or target override cannot receive additional planned allocations
        const fixBnd = `fix_${i}`;
        model.constraints[fixBnd] = { equal: 0 };
        model.variables[v_x] = { cost: 0, [fixBnd]: 1 };

        if (needsBinaries) {
          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          }
          const fixZ = `fix_z_${i}`;
          model.constraints[fixZ] = { equal: 0 };
          model.variables[v_z] = { cost: 0, [fixZ]: 1 };
        }
      } else {
        // Unfixed decision variable (pure quantity penalty plus explicit user preference adjustment)
        const xEntry = {
          cost: quantityPenalty + prefCost
        };

        macros.forEach(m => {
          xEntry[`daily_${m}`] = ing[m];
        });
        if (buildErrorModel) {
          ALL_NUTRIENTS.forEach(k => {
            const term = errorTermsByNutrient[k];
            if (!term || !term.evaluable || !Array.isArray(term.constraintNames)) return;
            const val = ing[k];
            if (typeof val !== 'number' || !Number.isFinite(val)) return;
            term.constraintNames.forEach(cName => {
              if (cName !== `daily_${k}`) {
                xEntry[cName] = val;
              }
            });
          });
        }
        if (nutrientBandModel.enabled && nutrientBandModel.participants.length > 0) {
          nutrientBandModel.participants.forEach(p => {
            const val = nutrientBandModel.valuesByNutrient[p.nutrient]?.[i];
            if (typeof val === 'number' && Number.isFinite(val) && val !== 0) {
              if (p.hasLower && p.lowerConstraintName) {
                xEntry[p.lowerConstraintName] = val / p.dL;
              }
              if (p.hasUpper && p.upperConstraintName) {
                xEntry[p.upperConstraintName] = val / p.dU;
              }
            }
          });
        }
        xEntry['macro_reconcile_pos'] = dMacro;
        xEntry['macro_reconcile_neg'] = -dMacro;

        if (hasDailyCap) {
          xEntry[`daily_cap_${i}`] = 1;
        }

        // Soft boundary preference: penalize servings above preferred baseline
        if (maxS > prefS) {
          const softBnd = `soft_pref_${i}`;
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
            const zBound = `z_bnd_${i}`;
            model.constraints[zBound] = { max: 1 };
            zEntry[zBound] = 1;
          }

          // Link upper bound: x_i - effectiveMaxS * z_i <= 0
          const linkMax = `link_max_${i}`;
          model.constraints[linkMax] = { max: 0 };
          xEntry[linkMax] = 1;
          zEntry[linkMax] = -effectiveMaxS;

          // Link hard lower bound: x_i - effectiveMinS * z_i >= 0
          // Enforces x_i = 0 (when z_i = 0) OR x_i >= effectiveMinS >= 2 g (when z_i = 1).
          if (effectiveMinS > 0) {
            const linkMin = `link_min_${i}`;
            model.constraints[linkMin] = { min: 0 };
            xEntry[linkMin] = 1;
            zEntry[linkMin] = -effectiveMinS;
          }

          if (minIng > 0) zEntry.ing_min = 1;
          if (maxIng > 0) zEntry.ing_max = 1;

          model.variables[v_z] = zEntry;
        } else {
          // Direct bounds for continuous LP (only reached when no ingredient requires semi-continuous binary)
          const bndMax = `bound_max_${i}`;
          model.constraints[bndMax] = { max: effectiveMaxS };
          xEntry[bndMax] = 1;

          if (effectiveMinS > 0) {
            const bndMin = `bound_min_${i}`;
            model.constraints[bndMin] = { min: effectiveMinS };
            xEntry[bndMin] = 1;
          }
        }

        if (ing.quantityMode === 'discrete' && !relaxIntegrality) {
          if (!model.ints) model.ints = {};
          model.ints[v_x] = 1;
        }

        if (prefCost !== 0) {
          prefCostByVar[v_x] = prefCost;
        }

        model.variables[v_x] = xEntry;
      }
    }
  });

  return {
    model,
    targets,
    targetModes,
    meals,
    ingredients,
    actuals,
    eatenItems,
    customFoods,
    customFoodTotals,
    remainingTargets,
    errorConstraintByMacro,
    errorTermsByNutrient,
    errorModelMeta: {
      ...errorModelMeta,
      excludedIngredientIndices: Array.from(errorModelMeta.excludedIngredientIndices)
    },
    activeMicroObjectives,
    nutrientBands: {
      enabled: nutrientBandModel.enabled,
      weight: nutrientBandModel.weight,
      rho: nutrientBandModel.rho,
      k: nutrientBandModel.k,
      participants: nutrientBandModel.participants,
      notices: nutrientBandModel.notices,
      missingDataByNutrient: nutrientBandModel.missingDataByNutrient,
      excludedIngredientIndices: Array.from(nutrientBandModel.excludedIngredientIndices),
      hasWorstViolation: nutrientBandModel.hasWorstViolation
    },
    microOptimization: {
      enabled: nutrientBandModel.enabled,
      weight: nutrientBandModel.weight,
      participants: nutrientBandModel.participants,
      notices: nutrientBandModel.notices
    },
    prefCostByVar,
    relaxIntegrality,
    needsBinaries,
    hasDiscrete
  };
}

const RAW_INTEGRALITY_TOL = 1e-6;

/**
 * Independent value-level integrality check on raw solver output.
 * Never relies on tableau state alone.
 */
export function verifyRawIntegrality(model, raw, tol = RAW_INTEGRALITY_TOL) {
  if (!model || !raw || typeof raw !== 'object') {
    return { ok: false, error: 'Solver returned no valid solution object.' };
  }
  const intKeys = model.ints ? Object.keys(model.ints) : [];
  const binKeys = model.binaries ? Object.keys(model.binaries) : [];

  for (const k of intKeys) {
    const v = typeof raw[k] === 'number' ? raw[k] : 0;
    if (!Number.isFinite(v) || Math.abs(v - Math.round(v)) > tol) {
      return { ok: false, variable: k, value: v, error: `Integrality check failed: non-integer value ${v} for integer variable ${k}.` };
    }
  }

  for (const k of binKeys) {
    const v = typeof raw[k] === 'number' ? raw[k] : 0;
    if (!Number.isFinite(v) || Math.abs(v - Math.round(v)) > tol || v < -tol || v > 1 + tol) {
      return { ok: false, variable: k, value: v, error: `Integrality check failed: invalid binary value ${v} for binary variable ${k}.` };
    }
  }

  return { ok: true };
}

/**
 * Single shared classifier for MILP/LP solve outcomes used by both
 * solveModel() and executeMilpSolve().
 */
export function classifyMilpOutcome({
  model,
  raw,
  solverInstance = null,
  tolerance = PRECISION.SOLVER_MIP_GAP_TOLERANCE,
  absTolerance = 0,
  timeoutMs = null,
  elapsedMs = null
} = {}) {
  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_error',
      solverStatus: 'SOLVER_ERROR',
      terminationReason: null,
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: 0,
      relToleranceUsed: 0,
      remainingOpenNodes: null,
      noise: false,
      gapInverted: false,
      error: 'Solver returned an empty response.'
    };
  }

  const lm = solverInstance?.lastSolvedModel || null;
  const tab = lm?.tableau || null;
  const rawTermReason = typeof tab?.terminationReason === 'string' ? tab.terminationReason : null;
  const remainingOpenNodes = typeof tab?.remainingOpenNodes === 'number' ? tab.remainingOpenNodes : null;
  const isMin = lm ? Boolean(lm.isMinimization) : (model?.opType !== 'max');
  const effTol = (typeof tolerance === 'number' && Number.isFinite(tolerance)) ? tolerance : 0;
  const effAbsTol = (typeof absTolerance === 'number' && Number.isFinite(absTolerance))
    ? absTolerance
    : (typeof lm?.absTolerance === 'number' ? lm.absTolerance : (typeof model?.options?.absTolerance === 'number' ? model.options.absTolerance : 0));

  if (raw.bounded === false || rawTermReason === 'UNBOUNDED') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: false,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'unbounded',
      solverStatus: 'UNBOUNDED',
      terminationReason: rawTermReason || 'UNBOUNDED',
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Optimization problem is unbounded; finite maximum cannot be determined.'
    };
  }

  if (rawTermReason === 'CYCLE_DETECTED') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'CYCLE_DETECTED',
      terminationReason: rawTermReason,
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Simplex cycle guard terminated the solve before a solution was proven.'
    };
  }

  if (rawTermReason === 'TIMEOUT_NO_INCUMBENT') {
    const tLabel = typeof timeoutMs === 'number' && timeoutMs > 0 ? ` after ${timeoutMs} ms` : '';
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'TIMEOUT_NO_INCUMBENT',
      terminationReason: rawTermReason,
      bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: `Optimization timed out${tLabel} before locating any integer-feasible solution. No meal plan was generated; the previous valid solution (if any) was preserved.`
    };
  }

  if (!raw.feasible || rawTermReason === 'INFEASIBLE') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: rawTermReason !== 'NUMERICAL_INCOMPLETE' && rawTermReason !== 'NUMERICAL_INCONSISTENCY',
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'infeasible',
      solverStatus: rawTermReason === 'NUMERICAL_INCOMPLETE' || rawTermReason === 'NUMERICAL_INCONSISTENCY'
        ? rawTermReason
        : 'INFEASIBLE',
      terminationReason: rawTermReason || 'INFEASIBLE',
      bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Structural infeasibility: No valid solution satisfies the current constraints (e.g. ingredient serving bounds or meal ingredient limits). EATEN ingredients were left unchanged. Try adjusting ingredient limits.'
    };
  }

  const hasDiscreteVars = Boolean(
    (model?.ints && Object.keys(model.ints).length > 0) ||
    (model?.binaries && Object.keys(model.binaries).length > 0)
  );
  // Fail closed when tableau is missing for MILPs.
  const solvedIsIntegral = tab && typeof tab.isIntegral === 'function'
    ? Boolean(tab.isIntegral())
    : (raw.isIntegral !== undefined ? Boolean(raw.isIntegral) : !hasDiscreteVars);

  if (rawTermReason === 'TIMEOUT_NO_INCUMBENT' || (hasDiscreteVars && !solvedIsIntegral)) {
    const tLabel = typeof timeoutMs === 'number' && timeoutMs > 0 ? ` after ${timeoutMs} ms` : '';
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'TIMEOUT_NO_INCUMBENT',
      terminationReason: rawTermReason || 'TIMEOUT_NO_INCUMBENT',
      bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: `Optimization timed out${tLabel} before locating any integer-feasible solution. No meal plan was generated; the previous valid solution (if any) was preserved.`
    };
  }

  if (typeof raw.result !== 'number' || !Number.isFinite(raw.result)) {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_error',
      solverStatus: 'SOLVER_ERROR',
      terminationReason: rawTermReason,
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Solver produced a non-finite objective result.'
    };
  }

  if (hasDiscreteVars) {
    const intCheck = verifyRawIntegrality(model, raw);
    if (!intCheck.ok) {
      return {
        ok: false,
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        bounded: true,
        isOptimal: false,
        isProvenOptimal: false,
        certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        status: 'solver_failure',
        solverStatus: 'NUMERICAL_FAILURE',
        terminationReason: rawTermReason,
        bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
        absoluteGap: null,
        relativeGap: null,
        relativeGapSym: null,
        relGapDenom: null,
        denomSym: null,
        gapTrigger: null,
        absToleranceUsed: effAbsTol,
        relToleranceUsed: effTol,
        remainingOpenNodes,
        noise: false,
        gapInverted: false,
        error: intCheck.error
      };
    }

    // BUG-020 guard: only applies to termination paths that replay applyCuts(n.cuts) restoration.
    const reachedRestoration = tab?.hasIncumbent === true
      && rawTermReason !== 'ROOT_INTEGRAL'
      && rawTermReason !== 'UNBOUNDED'
      && rawTermReason !== 'CYCLE_DETECTED';
    const incVal = tab?.incumbentValue;
    if (reachedRestoration && typeof incVal === 'number' && Number.isFinite(incVal)) {
      const restoreTol = 1e-6 * Math.max(1, Math.abs(incVal));
      const restoreDiff = Math.abs(raw.result - incVal);
      if (restoreDiff > restoreTol) {
        return {
          ok: false,
          feasible: false,
          hasFeasibleIncumbent: true,
          isProvenInfeasible: false,
          bounded: true,
          isOptimal: false,
          isProvenOptimal: false,
          certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
          status: 'solver_failure',
          solverStatus: 'NUMERICAL_FAILURE',
          terminationReason: rawTermReason,
          restorationMismatch: true,
          incumbentValue: incVal,
          restoredObjective: raw.result,
          restorationDiff: restoreDiff,
          restorationTolerance: restoreTol,
          bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
          absoluteGap: (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap)) ? tab.absoluteGap : null,
          relativeGap: (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap)) ? tab.relativeGap : null,
          relativeGapSym: (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym)) ? tab.relativeGapSym : null,
          relGapDenom: (typeof tab?.relGapDenom === 'number' && Number.isFinite(tab.relGapDenom)) ? tab.relGapDenom : null,
          denomSym: null,
          gapTrigger: null,
          absToleranceUsed: effAbsTol,
          relToleranceUsed: effTol,
          remainingOpenNodes,
          noise: false,
          gapInverted: false,
          error: `Numerical failure: restored objective (${raw.result}) diverged from accepted incumbent (${incVal}) by ${restoreDiff.toExponential(3)} > ${restoreTol.toExponential(3)}.`
        };
      }
    }
  }

  const bestBound = (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound))
    ? tab.bestBound
    : (!hasDiscreteVars ? raw.result : null);

  let absoluteGap = null;
  let relativeGap = null;
  let relativeGapSym = null;
  let relGapDenom = null;
  let denomSym = null;
  let gapTrigger = null;
  let noise = false;
  let gapInverted = false;
  let gapCertified = false;
  let absSatisfied = false;
  let relSatisfied = false;

  if (bestBound !== null) {
    const gapInfo = computeMipGap(raw.result, bestBound, {
      isMin,
      absTol: effAbsTol,
      relTol: effTol,
      solverInstance
    });
    if (gapInfo) {
      noise = gapInfo.noise;
      gapInverted = gapInfo.inverted;
      gapCertified = gapInfo.certified;
      relGapDenom = gapInfo.relGapDenom ?? null;
      denomSym = gapInfo.denomSym ?? null;
      gapTrigger = gapInfo.gapTrigger ?? null;
      absSatisfied = Boolean(gapInfo.absSatisfied);
      relSatisfied = Boolean(gapInfo.relSatisfied);
      if (gapInverted) {
        absoluteGap = (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap) && tab.absoluteGap < 0)
          ? tab.absoluteGap
          : gapInfo.signedAbs;
        const rf = (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap) && tab.relativeGap < 0)
          ? tab.relativeGap
          : gapInfo.relativeGap;
        relativeGap = rf !== null ? rf * 100 : null;
        const rsf = (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym))
          ? tab.relativeGapSym
          : gapInfo.relativeGapSym;
        relativeGapSym = rsf !== null ? rsf * 100 : null;
      } else if (noise) {
        absoluteGap = 0;
        relativeGap = 0;
        relativeGapSym = 0;
      } else {
        absoluteGap = (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap))
          ? tab.absoluteGap
          : gapInfo.absGap;
        const rf = (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap))
          ? tab.relativeGap
          : gapInfo.relativeGap;
        relativeGap = rf !== null ? rf * 100 : null;
        const rsf = (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym))
          ? tab.relativeGapSym
          : gapInfo.relativeGapSym;
        relativeGapSym = rsf !== null ? rsf * 100 : null;
      }
    }
  }

  if (gapInverted) {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: true,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'NUMERICAL_FAILURE',
      terminationReason: rawTermReason,
      bestBound,
      absoluteGap,
      relativeGap,
      relativeGapSym,
      relGapDenom,
      denomSym,
      gapTrigger: 'inverted',
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: true,
      error: `Numerical failure: dual bound (${bestBound}) inverted past incumbent (${raw.result}).`
    };
  }

  const bcIters = tab?.branchAndCutIterations || 0;
  const timedOutHeuristic = hasDiscreteVars && rawTermReason === null &&
    typeof timeoutMs === 'number' && timeoutMs > 0 && bcIters > 1 &&
    typeof elapsedMs === 'number' && elapsedMs >= timeoutMs;

  let solverStatus = 'FEASIBLE_UNPROVEN';
  let status = 'feasible';
  let isOptimal = false;
  let isProvenOptimal = false;
  let certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;

  if (rawTermReason === 'NUMERICAL_INCONSISTENCY') {
    solverStatus = 'NUMERICAL_INCONSISTENCY';
    status = 'feasible_unproven';
    isOptimal = false;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;
  } else if (rawTermReason === 'NUMERICAL_INCOMPLETE') {
    solverStatus = 'NUMERICAL_INCOMPLETE';
    status = 'feasible_unproven';
    isOptimal = false;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;
  } else if (rawTermReason === 'TIMEOUT' || timedOutHeuristic) {
    solverStatus = 'FEASIBLE_TIMEOUT';
    status = 'feasible_timeout';
    isOptimal = false;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.FEASIBLE_TIMEOUT;
  } else if (rawTermReason === 'LP_OPTIMAL' || rawTermReason === 'ROOT_INTEGRAL' || rawTermReason === 'TREE_EXHAUSTED') {
    solverStatus = 'PROVEN_OPTIMAL';
    status = 'feasible';
    isOptimal = true;
    isProvenOptimal = true;
    certification = CERTIFICATION_STATUS.PROVEN_OPTIMAL;
    if (!gapTrigger || gapTrigger === 'none') gapTrigger = 'exact';
  } else if (rawTermReason === 'GAP_TOLERANCE_SATISFIED') {
    if (gapCertified) {
      solverStatus = 'OPTIMAL_WITHIN_TOLERANCE';
      status = 'feasible';
      isOptimal = true;
      isProvenOptimal = false;
      certification = CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE;
    } else {
      solverStatus = 'FEASIBLE_SUBOPTIMAL';
      status = 'feasible_unproven';
      isOptimal = false;
      isProvenOptimal = false;
      certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;
    }
  } else if (!hasDiscreteVars) {
    solverStatus = 'PROVEN_OPTIMAL';
    status = 'feasible';
    isOptimal = true;
    isProvenOptimal = true;
    certification = CERTIFICATION_STATUS.PROVEN_OPTIMAL;
    gapTrigger = 'exact';
  } else if (gapCertified) {
    solverStatus = 'OPTIMAL_WITHIN_TOLERANCE';
    status = 'feasible';
    isOptimal = true;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE;
  }

  return {
    ok: true,
    feasible: true,
    hasFeasibleIncumbent: true,
    isProvenInfeasible: false,
    bounded: true,
    isOptimal,
    isProvenOptimal,
    certification,
    status,
    solverStatus,
    terminationReason: rawTermReason,
    bestBound,
    absoluteGap,
    relativeGap,
    relativeGapSym,
    relGapDenom,
    denomSym,
    gapTrigger,
    absSatisfied,
    relSatisfied,
    absToleranceUsed: effAbsTol,
    relToleranceUsed: effTol,
    remainingOpenNodes,
    noise,
    gapInverted: false,
    error: null
  };
}

/**
 * Executes a MILP/LP model and checks feasibility, boundedness, integrality,
 * and timeout convergence so callers can distinguish infeasibility from solver failure.
 * TIMEOUT with a verified incumbent is returned as usable (ok: true) but non-optimal.
 */
export function executeMilpSolve(model) {
  let solverInstance;
  try {
    solverInstance = typeof solver !== 'undefined' ? solver : (typeof window !== 'undefined' ? window.solver : null);
    if (!solverInstance || typeof solverInstance.Solve !== 'function') {
      throw new Error('LP Solver library is not loaded. Please ensure solver.js is included.');
    }
  } catch (e) {
    return {
      ok: false,
      status: 'solver_error',
      feasible: false,
      bounded: true,
      raw: null,
      error: e.message || 'LP Solver library is not loaded.'
    };
  }

  const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
  let raw;
  try {
    raw = solverInstance.Solve(model);
  } catch (e) {
    return {
      ok: false,
      status: 'solver_error',
      feasible: false,
      bounded: true,
      raw: null,
      error: 'Solver error: ' + (e.message || 'unknown failure.')
    };
  }
  const elapsedMs = (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()) - t0;

  const cls = classifyMilpOutcome({
    model,
    raw,
    solverInstance,
    tolerance: model?.options?.tolerance ?? model?.tolerance ?? 0,
    absTolerance: model?.options?.absTolerance ?? model?.absTolerance ?? 0,
    timeoutMs: model?.options?.timeout ?? model?.timeout ?? null,
    elapsedMs
  });

  if (!cls.ok) {
    return {
      ok: false,
      status: cls.status,
      solverStatus: cls.solverStatus,
      terminationReason: cls.terminationReason,
      feasible: false,
      bounded: cls.bounded,
      isOptimal: false,
      raw: cls.status === 'solver_error' ? null : raw,
      elapsedMs,
      error: cls.error
    };
  }

  const minQtyCheck = validateModelLinkMinInvariant(model, raw);
  if (!minQtyCheck.ok) {
    return {
      ok: false,
      status: 'invariant_violation',
      solverStatus: 'INVARIANT_VIOLATION',
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      terminationReason: cls.terminationReason,
      feasible: false,
      bounded: true,
      isOptimal: false,
      raw: null,
      violations: minQtyCheck.violations,
      elapsedMs,
      error: minQtyCheck.error
    };
  }

  return {
    ok: true,
    status: cls.status,
    solverStatus: cls.solverStatus,
    certification: cls.certification,
    isProvenOptimal: cls.isProvenOptimal,
    terminationReason: cls.terminationReason,
    feasible: true,
    bounded: true,
    isOptimal: cls.isOptimal,
    bestBound: cls.bestBound,
    absoluteGap: cls.absoluteGap,
    relativeGap: cls.relativeGap,
    relativeGapSym: cls.relativeGapSym,
    relGapDenom: cls.relGapDenom,
    gapTrigger: cls.gapTrigger,
    absToleranceUsed: cls.absToleranceUsed,
    relToleranceUsed: cls.relToleranceUsed,
    remainingOpenNodes: cls.remainingOpenNodes,
    raw,
    elapsedMs
  };
}

function isStage1NutritionVar(vName) {
  return (
    vName === 'dP_calories' || vName === 'dM_calories' ||
    vName === 'dP_protein' || vName === 'dM_protein' ||
    vName === 'dP_carbs' || vName === 'dM_carbs' ||
    vName === 'dP_fat' || vName === 'dM_fat' ||
    vName === 'e_macroKcal' ||
    vName === 'band_z' ||
    /^band_(s1|s2|e1|e2)_/.test(vName)
  );
}

function buildStageModel(baseModel, objectiveKey, costMap, extraCap = null) {
  const constraints = {};
  Object.entries(baseModel.constraints || {}).forEach(([k, v]) => {
    constraints[k] = { ...v };
  });
  const variables = {};
  Object.entries(baseModel.variables || {}).forEach(([vName, vObj]) => {
    const next = { ...vObj };
    delete next.cost;
    const c = costMap[vName] || 0;
    next[objectiveKey] = c !== 0 ? c : 0;
    if (extraCap && extraCap.coeffs[vName]) {
      next[extraCap.name] = extraCap.coeffs[vName];
    }
    variables[vName] = next;
  });
  if (extraCap) {
    constraints[extraCap.name] = { max: extraCap.max };
  }
  const staged = {
    optimize: objectiveKey,
    opType: 'min',
    constraints,
    variables,
    options: { ...(baseModel.options || {}) }
  };
  if (baseModel.binaries) staged.binaries = { ...baseModel.binaries };
  if (baseModel.ints) staged.ints = { ...baseModel.ints };
  return staged;
}

function evaluateLinearCost(costMap, raw) {
  let sum = 0;
  for (const [vName, coeff] of Object.entries(costMap)) {
    if (!coeff) continue;
    const val = typeof raw?.[vName] === 'number' ? raw[vName] : 0;
    sum += val * coeff;
  }
  return sum;
}

export function solveModel(customState = state, {
  validate = false,
  relaxIntegrality = false,
  excludeUnrecordedIngredientId = null,
  excludeVars = null,
  includeTotalErrorConstraint = null,
  includeSevenDimErrorModel = false,
  microObjectives = null,
  nutrientBands = null,
  twoStage = undefined,
  stage1Tolerance = 1e-4,
  stage1AbsTolerance = 1e-5,
  timeout = undefined,
  tolerance = PRECISION.SOLVER_MIP_GAP_TOLERANCE,
  captureTelemetry = false
} = {}) {
  const effectiveBandConfig = nutrientBands ?? customState?.nutrientBands ?? microObjectives ?? customState?.microObjectives ?? null;
  const effectiveTimeout = (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0)
    ? timeout
    : ((typeof customState?.solverTimeoutMs === 'number' && customState.solverTimeoutMs > 0)
      ? customState.solverTimeoutMs
      : resolveMicroObjectiveTimeout(effectiveBandConfig, PRECISION.SOLVER_TIMEOUT_MS));

  const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now());
  const totalT0 = captureTelemetry ? nowMs() : 0;

  if (validate) {
    const errors = Validation.validateAll(customState);
    if (errors.length > 0) {
      if (captureTelemetry) {
        recordSolveCompleted(collectSolveTelemetry({
          phase: 'validation_error',
          errors,
          timings: { totalMs: nowMs() - totalT0 },
          customState
        }));
      }
      return { feasible: false, objective: Infinity, raw: null, result: null, errors };
    }
  }

  const buildT0 = captureTelemetry ? nowMs() : 0;
  let built;
  try {
    built = buildDietMilpModel(customState, {
      relaxIntegrality,
      excludeUnrecordedIngredientId,
      excludeVars,
      includeTotalErrorConstraint,
      includeSevenDimErrorModel,
      microObjectives: effectiveBandConfig,
      nutrientBands: effectiveBandConfig,
      timeout: effectiveTimeout,
      tolerance
    });
  } catch (e) {
    const errMsg = e.message || 'Invalid optimization model configuration.';
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'validation_error',
        errors: [errMsg],
        timings: { totalMs: nowMs() - totalT0 },
        customState
      }));
    }
    return { feasible: false, objective: Infinity, raw: null, result: null, errors: [errMsg] };
  }
  const modelBuildMs = captureTelemetry ? (nowMs() - buildT0) : 0;
  const { model, targets, meals, ingredients, actuals, eatenItems, customFoods } = built;
  const useTwoStage = twoStage !== undefined ? Boolean(twoStage) : Boolean(built.nutrientBands?.enabled);

  // Invoke solver
  let raw;
  let cls;
  let solverInstance = null;
  let twoStageInfo = null;
  const stage1Costs = {};
  const stage2Costs = {};
  Object.entries(model.variables || {}).forEach(([vName, vObj]) => {
    const c = typeof vObj?.cost === 'number' ? vObj.cost : 0;
    if (c === 0) return;
    if (isStage1NutritionVar(vName)) {
      stage1Costs[vName] = c;
    } else {
      stage2Costs[vName] = c;
    }
  });
  built.stage1Costs = stage1Costs;
  built.stage2Costs = stage2Costs;

  const solveT0 = captureTelemetry ? nowMs() : 0;
  try {
    solverInstance = typeof solver !== 'undefined' ? solver : (typeof window !== 'undefined' ? window.solver : null);
    if (!solverInstance || typeof solverInstance.Solve !== 'function') {
      throw new Error('LP Solver library is not loaded. Please ensure solver.js is included.');
    }

    if (useTwoStage) {
      // Stage 1: nutritional adequacy + bands + worst violation.
      // Stage 2: meal allocation, food preferences/dislikes, simplicity, quantity, boundary excess.
      const stage1Model = buildStageModel(model, 'stage1Cost', stage1Costs);
      const t1 = nowMs();
      const raw1 = solverInstance.Solve(stage1Model);
      const s1Ms = nowMs() - t1;
      const cls1 = classifyMilpOutcome({
        model: stage1Model,
        raw: raw1,
        solverInstance,
        tolerance,
        absTolerance: stage1Model?.options?.absTolerance ?? 0,
        timeoutMs: effectiveTimeout,
        elapsedMs: s1Ms
      });
      const stage1Tab = solverInstance?.lastSolvedModel?.tableau || null;
      const stage1Dimensions = extractModelDimensionsOnly(stage1Model, solverInstance);
      const snapshotTabTelemetry = (tabRef) => {
        const tel = tabRef?.telemetry;
        if (!tel || typeof tel !== 'object') return null;
        const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        return {
          simplexPivots: numOrNull(tel.simplexPivots),
          feasibleIntegerSolutionsFound: numOrNull(tel.feasibleIntegerSolutionsFound),
          incumbentImprovements: numOrNull(tel.incumbentImprovements),
          cutsGenerated: numOrNull(tel.cutsGenerated),
          cutsAccepted: numOrNull(tel.cutsAccepted),
          cutConstraintsApplied: numOrNull(tel.cutConstraintsApplied)
        };
      };
      const makeStageSnapshot = (clsStage, objVal, ms, tabRef, dimsRef) => ({
        ok: Boolean(clsStage?.ok),
        hasIncumbent: Boolean(clsStage?.hasFeasibleIncumbent),
        solverStatus: clsStage?.solverStatus ?? null,
        certification: clsStage?.certification ?? CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        terminationReason: clsStage?.terminationReason ?? null,
        isOptimal: Boolean(clsStage?.isOptimal),
        isProvenOptimal: Boolean(clsStage?.isProvenOptimal),
        objective: (typeof objVal === 'number' && Number.isFinite(objVal)) ? objVal : null,
        bestBound: clsStage?.bestBound ?? null,
        absoluteGap: clsStage?.absoluteGap ?? null,
        relativeGap: clsStage?.relativeGap ?? null,
        relativeGapSym: clsStage?.relativeGapSym ?? null,
        relGapDenom: clsStage?.relGapDenom ?? null,
        denomSym: clsStage?.denomSym ?? null,
        gapTrigger: clsStage?.gapTrigger ?? null,
        absTolerance: clsStage?.absToleranceUsed ?? null,
        relTolerance: clsStage?.relToleranceUsed ?? null,
        remainingOpenNodes: typeof tabRef?.remainingOpenNodes === 'number'
          ? tabRef.remainingOpenNodes
          : (clsStage?.remainingOpenNodes ?? null),
        branchAndCutIterations: typeof tabRef?.branchAndCutIterations === 'number'
          ? tabRef.branchAndCutIterations
          : null,
        simplexLPSolves: typeof tabRef?.simplexIters === 'number'
          ? tabRef.simplexIters
          : null,
        telemetry: snapshotTabTelemetry(tabRef),
        elapsedMs: ms,
        dimensions: dimsRef
      });

      if (!cls1.ok || !cls1.hasFeasibleIncumbent) {
        raw = raw1;
        cls = combineTwoStageOutcome(cls1, null);
        twoStageInfo = {
          enabled: true,
          limitingStage: 'stage1',
          largerGapStage: null,
          stage1: makeStageSnapshot(cls1, null, s1Ms, stage1Tab, stage1Dimensions),
          stage2: { skipped: true, fellBackToStage1: false, reason: 'stage1_no_incumbent' }
        };
      } else {
        const s1MinCheck = !relaxIntegrality
          ? validateRawMinQuantityInvariant(raw1, built)
          : { ok: true, violations: [], error: null };
        if (!s1MinCheck.ok) {
          return {
            feasible: false,
            hasFeasibleIncumbent: false,
            isProvenInfeasible: false,
            isOptimal: false,
            isProvenOptimal: false,
            certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
            solverStatus: 'INVARIANT_VIOLATION',
            terminationReason: cls1.terminationReason,
            violations: s1MinCheck.violations,
            objective: Infinity,
            raw: null,
            result: null,
            timeoutMs: effectiveTimeout,
            errors: [s1MinCheck.error]
          };
        }
        const j1 = evaluateLinearCost(stage1Costs, raw1);
        const stage1Snap = makeStageSnapshot(cls1, j1, s1Ms, stage1Tab, stage1Dimensions);
        const relTol = (typeof stage1Tolerance === 'number' && Number.isFinite(stage1Tolerance) && stage1Tolerance >= 0)
          ? stage1Tolerance
          : 1e-4;
        const absTol = (typeof stage1AbsTolerance === 'number' && Number.isFinite(stage1AbsTolerance) && stage1AbsTolerance >= 0)
          ? stage1AbsTolerance
          : 1e-5;
        const capTol = Math.max(absTol, relTol * Math.max(1, Math.abs(j1)));

        const hasStage2Terms = Object.keys(stage2Costs).length > 0;
        if (!hasStage2Terms) {
          raw = raw1;
          cls = combineTwoStageOutcome(cls1, null);
          twoStageInfo = {
            enabled: true,
            limitingStage: 'stage1',
            largerGapStage: null,
            stage1Tolerance: capTol,
            stage1: stage1Snap,
            stage2: { skipped: true, fellBackToStage1: false, reason: 'no_stage2_terms' }
          };
        } else {
          const stage2Model = buildStageModel(model, 'stage2Cost', stage2Costs, {
            name: 'stage1_cap',
            coeffs: stage1Costs,
            max: j1 + capTol
          });
          const t2 = nowMs();
          const raw2 = solverInstance.Solve(stage2Model);
          const s2Ms = nowMs() - t2;
          const cls2 = classifyMilpOutcome({
            model: stage2Model,
            raw: raw2,
            solverInstance,
            tolerance,
            absTolerance: stage2Model?.options?.absTolerance ?? 0,
            timeoutMs: effectiveTimeout,
            elapsedMs: s2Ms
          });
          const stage2Tab = solverInstance?.lastSolvedModel?.tableau || null;
          const stage2Dimensions = extractModelDimensionsOnly(stage2Model, solverInstance);

          const s2MinCheck = (!relaxIntegrality && cls2.ok && cls2.hasFeasibleIncumbent)
            ? validateRawMinQuantityInvariant(raw2, built)
            : { ok: true, violations: [], error: null };
          const j1After = (cls2.ok && cls2.hasFeasibleIncumbent && s2MinCheck.ok) ? evaluateLinearCost(stage1Costs, raw2) : Infinity;
          const j2After = (cls2.ok && cls2.hasFeasibleIncumbent && s2MinCheck.ok) ? evaluateLinearCost(stage2Costs, raw2) : null;
          const preservedStage1 = cls2.ok && cls2.hasFeasibleIncumbent && s2MinCheck.ok && (j1After <= j1 + capTol + 1e-4);

          if (preservedStage1) {
            raw = raw2;
            cls = combineTwoStageOutcome(cls1, cls2, { fellBackToStage1: false });
            twoStageInfo = {
              enabled: true,
              limitingStage: cls.limitingStage,
              largerGapStage: cls.largerGapStage,
              stage1Tolerance: capTol,
              stage1: stage1Snap,
              stage2: {
                ...makeStageSnapshot(cls2, j2After, s2Ms, stage2Tab, stage2Dimensions),
                fellBackToStage1: false,
                stage1ObjectiveAfter: j1After,
                stage1Drift: j1After - j1
              }
            };
          } else {
            // Preserve the verified Stage 1 nutritional solution when Stage 2 fails/times out/drifts/violates invariant,
            // while refusing to claim full optimality if Stage 2 timed out or failed unexpectedly.
            raw = raw1;
            cls = combineTwoStageOutcome(cls1, cls2, { fellBackToStage1: true });
            twoStageInfo = {
              enabled: true,
              limitingStage: cls.limitingStage,
              largerGapStage: cls.largerGapStage,
              stage1Tolerance: capTol,
              stage1: stage1Snap,
              stage2: {
                ...makeStageSnapshot(cls2, null, s2Ms, stage2Tab, stage2Dimensions),
                ok: false,
                fellBackToStage1: true,
                stage1ObjectiveAfter: Number.isFinite(j1After) ? j1After : null,
                stage1Drift: Number.isFinite(j1After) ? (j1After - j1) : null,
                reason: !s2MinCheck.ok
                  ? 'stage2_invariant_violation'
                  : (cls2.ok ? 'stage1_cap_drift' : cls2.solverStatus)
              }
            };
          }
        }
      }
    } else {
      raw = solverInstance.Solve(model);
      cls = classifyMilpOutcome({
        model,
        raw,
        solverInstance,
        tolerance,
        absTolerance: model?.options?.absTolerance ?? 0,
        timeoutMs: effectiveTimeout,
        elapsedMs: nowMs() - solveT0
      });
    }
  } catch (e) {
    const errMsg = 'Solver error: ' + (e.message || 'unknown failure.');
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'solver_error',
        built,
        solverInstance,
        errors: [errMsg],
        timings: {
          modelBuildMs,
          solveMs: nowMs() - solveT0,
          totalMs: nowMs() - totalT0
        },
        customState
      }));
    }
    return { feasible: false, objective: Infinity, raw: null, result: null, errors: [errMsg] };
  }
  const solveMs = captureTelemetry ? (nowMs() - solveT0) : 0;

  if (!cls.ok) {
    const errors = [cls.error];
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: cls.status === 'infeasible' ? 'infeasible' : 'solve',
        built,
        solverInstance,
        raw: raw || null,
        result: null,
        errors,
        timings: {
          modelBuildMs,
          solveMs,
          totalMs: nowMs() - totalT0
        },
        twoStageInfo,
        overallClassification: cls,
        customState
      }));
    }
    return {
      feasible: false,
      hasFeasibleIncumbent: cls.hasFeasibleIncumbent,
      isProvenInfeasible: cls.isProvenInfeasible,
      isOptimal: false,
      isProvenOptimal: false,
      certification: cls.certification || CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      solverStatus: cls.solverStatus,
      ...(cls.terminationReason ? { terminationReason: cls.terminationReason } : {}),
      bestBound: cls.bestBound,
      absoluteGap: cls.absoluteGap,
      relativeGap: cls.relativeGap,
      relativeGapSym: cls.relativeGapSym,
      relGapDenom: cls.relGapDenom,
      gapTrigger: cls.gapTrigger,
      absTolerance: cls.absToleranceUsed,
      relTolerance: cls.relToleranceUsed,
      remainingOpenNodes: cls.remainingOpenNodes,
      objective: Infinity,
      objectives: {
        mode: useTwoStage ? 'two_stage' : 'single_stage',
        stage1: null,
        stage2: null,
        total: null,
        activeSolveObjective: null,
        comparableToStage1Cap: false,
        fellBackToStage1: Boolean(twoStageInfo?.stage2?.fellBackToStage1)
      },
      raw: (!cls.restorationMismatch && (cls.solverStatus === 'TIMEOUT_NO_INCUMBENT' || cls.solverStatus === 'NUMERICAL_FAILURE')) ? null : (raw || null),
      ...(cls.restorationMismatch ? { restorationMismatch: true, incumbentValue: cls.incumbentValue, restorationDiff: cls.restorationDiff } : {}),
      result: null,
      timeoutMs: effectiveTimeout,
      ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
      errors
    };
  }

  const extractT0 = captureTelemetry ? nowMs() : 0;
  const targetModes = customState?.targetModes || state.targetModes || {};

  if (!relaxIntegrality) {
    const rawMinCheck = validateRawMinQuantityInvariant(raw, built);
    if (!rawMinCheck.ok) {
      if (captureTelemetry) {
        recordSolveCompleted(collectSolveTelemetry({
          phase: 'solver_error',
          built,
          solverInstance,
          raw: null,
          result: null,
          errors: [rawMinCheck.error],
          timings: { modelBuildMs, solveMs, totalMs: nowMs() - totalT0 },
          twoStageInfo,
          overallClassification: cls,
          customState
        }));
      }
      return {
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        isOptimal: false,
        isProvenOptimal: false,
        certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        solverStatus: 'INVARIANT_VIOLATION',
        terminationReason: cls.terminationReason,
        violations: rawMinCheck.violations,
        objective: Infinity,
        raw: null,
        result: null,
        timeoutMs: effectiveTimeout,
        ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
        errors: [rawMinCheck.error]
      };
    }
  }

  let result;
  try {
    result = extractResults(
      raw,
      { targets, targetModes, meals, ingredients, actuals, eatenItems, customFoods },
      { relaxIntegrality }
    );
  } catch (e) {
    const errMsg = e?.message || 'Solution extraction failed minimum quantity invariant check.';
    const violations = Array.isArray(e?.violations) ? e.violations : [];
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'solver_error',
        built,
        solverInstance,
        raw: null,
        result: null,
        errors: [errMsg],
        timings: { modelBuildMs, solveMs, totalMs: nowMs() - totalT0 },
        twoStageInfo,
        overallClassification: cls,
        customState
      }));
    }
    return {
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      solverStatus: e?.code === 'MIN_QUANTITY_INVARIANT_VIOLATION' ? 'INVARIANT_VIOLATION' : 'SOLVER_ERROR',
      terminationReason: cls.terminationReason,
      violations,
      objective: Infinity,
      raw: null,
      result: null,
      timeoutMs: effectiveTimeout,
      ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
      errors: [errMsg]
    };
  }

  if (!relaxIntegrality) {
    const solMinCheck = validateSolutionMinQuantity(result, { ingredients });
    if (!solMinCheck.ok) {
      return {
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        isOptimal: false,
        isProvenOptimal: false,
        certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        solverStatus: 'INVARIANT_VIOLATION',
        terminationReason: cls.terminationReason,
        violations: solMinCheck.violations,
        objective: Infinity,
        raw: null,
        result: null,
        timeoutMs: effectiveTimeout,
        ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
        errors: [solMinCheck.error]
      };
    }
  }

  const extractMs = captureTelemetry ? (nowMs() - extractT0) : 0;

  if (captureTelemetry) {
    recordSolveCompleted(collectSolveTelemetry({
      phase: 'solve',
      built,
      solverInstance,
      raw,
      result,
      errors: [],
      timings: {
        modelBuildMs,
        solveMs,
        extractMs,
        totalMs: nowMs() - totalT0
      },
      twoStageInfo,
      overallClassification: cls,
      customState
    }));
  }

  const evalStage1 = evaluateLinearCost(stage1Costs, raw);
  const fellBackToStage1 = Boolean(twoStageInfo?.stage2?.fellBackToStage1);
  const stage2Skipped = Boolean(twoStageInfo?.stage2?.skipped);
  const evalStage2 = (useTwoStage && (fellBackToStage1 || stage2Skipped))
    ? null
    : evaluateLinearCost(stage2Costs, raw);
  const objectives = {
    mode: useTwoStage ? 'two_stage' : 'single_stage',
    stage1: evalStage1,
    stage2: evalStage2,
    total: (evalStage2 !== null) ? (evalStage1 + evalStage2) : evalStage1,
    activeSolveObjective: raw.result,
    comparableToStage1Cap: Boolean(useTwoStage && !fellBackToStage1 && !stage2Skipped),
    fellBackToStage1
  };

  return {
    feasible: true,
    hasFeasibleIncumbent: true,
    isProvenInfeasible: false,
    objective: useTwoStage ? evalStage1 : raw.result, // Deprecated scalar alias — Stage 1 nutrition objective in two-stage mode; internal callers should use `objectives`
    objectives,
    raw,
    result,
    ...(cls.terminationReason ? { terminationReason: cls.terminationReason } : {}),
    solverStatus: cls.solverStatus,
    certification: cls.certification,
    isOptimal: cls.isOptimal,
    isProvenOptimal: cls.isProvenOptimal,
    bestBound: cls.bestBound,
    absoluteGap: cls.absoluteGap,
    relativeGap: cls.relativeGap,
    relativeGapSym: cls.relativeGapSym,
    relGapDenom: cls.relGapDenom,
    gapTrigger: cls.gapTrigger,
    absTolerance: cls.absToleranceUsed,
    relTolerance: cls.relToleranceUsed,
    remainingOpenNodes: cls.remainingOpenNodes,
    noise: cls.noise,
    timeoutMs: effectiveTimeout,
    activeMicroObjectives: built.activeMicroObjectives,
    nutrientBands: built.nutrientBands,
    microOptimization: built.microOptimization,
    ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
    errors: []
  };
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

export const Optimization = {
  /**
   * Runs validation, builds MILP model, solves, and writes state.result.
   * preserveActuals: whether to keep recorded actual portion constraints (default: false).
   */
  solve({ preserveActuals = false, timeout = undefined, tolerance = undefined, microObjectives = undefined, nutrientBands = undefined, twoStage = undefined } = {}) {
    recordSolveStarted();
    const errors = Validation.validateAll();
    if (errors.length > 0) {
      if (!hasAnyEatenItems()) {
        state.result = null;
      }
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'validation_error',
        errors,
        customState: state
      }));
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

    // Keep any historical food-log entries consistent with newly populated ingredient micronutrients
    const historySync = recalculateIntakeHistory(state.intakeHistory, state.ingredients, {
      customFoods: state.customFoods
    });
    if (historySync.changed) {
      state.intakeHistory = historySync.intakeHistory;
    }
    state.backfillReport = {
      processedCount: historySync.processedCount,
      updatedCount: historySync.updatedCount,
      unavailableCount: historySync.unavailableCount,
      unavailableRecords: historySync.unavailableRecords
    };

    const solveOpts = { validate: false, captureTelemetry: true };
    if (nutrientBands !== undefined) {
      solveOpts.nutrientBands = nutrientBands;
    } else if (microObjectives !== undefined) {
      solveOpts.microObjectives = microObjectives;
    }
    if (twoStage !== undefined) {
      solveOpts.twoStage = twoStage;
    }
    if (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) {
      solveOpts.timeout = timeout;
    }
    if (typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance >= 0) {
      solveOpts.tolerance = tolerance;
    }
    const outcome = solveModel(state, solveOpts);
    if (!outcome.feasible || outcome.errors?.length > 0) {
      return { errors: outcome.errors?.length ? outcome.errors : ['Optimization failed to find a feasible solution.'] };
    }

    const finalCheck = validateSolutionMinQuantity(outcome.result, { ingredients: state.ingredients });
    if (!finalCheck.ok) {
      return { errors: [finalCheck.error], violations: finalCheck.violations };
    }

    state.result = {
      ...outcome.result,
      solveInfo: {
        status: outcome.solverStatus ?? null,
        certification: outcome.certification ?? null,
        isOptimal: Boolean(outcome.isOptimal),
        isProvenOptimal: Boolean(outcome.isProvenOptimal),
        terminationReason: outcome.terminationReason ?? null,
        bestBound: outcome.bestBound ?? null,
        absoluteGap: outcome.absoluteGap ?? null,
        relativeGap: outcome.relativeGap ?? null,
        relativeGapSym: outcome.relativeGapSym ?? null,
        relGapDenom: outcome.relGapDenom ?? null,
        gapTrigger: outcome.gapTrigger ?? null,
        absTolerance: outcome.absTolerance ?? null,
        relTolerance: outcome.relTolerance ?? null,
        remainingOpenNodes: outcome.remainingOpenNodes ?? null,
        timeoutMs: outcome.timeoutMs ?? null,
        microOptimizationEnabled: Boolean(outcome.microOptimization?.enabled),
        microOptimizationWeight: outcome.microOptimization?.weight ?? null,
        microNotices: outcome.microOptimization?.notices || [],
        twoStage: outcome.twoStage || null
      }
    };
    return { result: state.result };
  },

  /**
   * Retroactively calculates sodium, fiber, and potassium across all historical
   * food-log snapshots and any active solver result.
   */
  recalculateHistoricalNutrients(options = {}) {
    const historyRes = recalculateIntakeHistory(state.intakeHistory, state.ingredients, {
      customFoods: state.customFoods,
      ...options
    });
    if (historyRes.changed) {
      state.intakeHistory = historyRes.intakeHistory;
    }
    state.backfillReport = {
      processedCount: historyRes.processedCount,
      updatedCount: historyRes.updatedCount,
      unavailableCount: historyRes.unavailableCount,
      unavailableRecords: historyRes.unavailableRecords
    };

    let resultChanged = false;
    if (state.result) {
      const resultRes = recalculateSolverResultMicros(
        state.result,
        state.ingredients,
        state.customFoods,
        state.meals,
        options
      );
      if (resultRes.changed) {
        state.result = resultRes.result;
        resultChanged = true;
      }
    }

    return {
      intakeHistory: state.intakeHistory,
      result: state.result,
      changed: historyRes.changed || resultChanged,
      processedCount: historyRes.processedCount,
      updatedCount: historyRes.updatedCount,
      unavailableCount: historyRes.unavailableCount,
      unavailableRecords: historyRes.unavailableRecords
    };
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
    const meal = state.meals.find(m => m.id === mealId || m.name === mealId);
    const ing = state.ingredients.find(i => i.id === ingId || i.name === ingId);
    const mealIdx = state.meals.findIndex(m => m.id === mealId || m.name === mealId);
    const existingRec = getEatenItemRecord(meal || { id: mealId }, ing || { id: ingId, name: ingId }, mealIdx, 0)
      || state.eatenItems[`${mealId}_${ingId}`]
      || null;
    const plannedQty = Number(item.plannedQuantity ?? item.quantity ?? 0);
    const existingEaten = existingRec && typeof existingRec === 'object'
      ? (typeof existingRec.eatenQuantity === 'number'
        ? existingRec.eatenQuantity
        : (typeof existingRec.quantity === 'number' ? existingRec.quantity : null))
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
    });
    state.eatenItems[`${mealId}_${ingId}`] = canonicalRec;
    item.eatenQuantity = canonicalRec.eatenQuantity;
    item.eatenServings = canonicalRec.eatenServings;
    item.remainingServings = canonicalRec.remainingServings;
    item.lockQuantity = canonicalRec.lockQuantity;
    item.isLocked = canonicalRec.isLocked;
    item.isCompleted = canonicalRec.isCompleted;
    return { result: state.result };
  },

  unmarkIngredientEaten(mealRef, ingRef) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    if (!state.eatenItems) return { result: state.result };
    delete state.eatenItems[`${mealId}_${ingId}`];
    const item = findResultItem(mealId, ingId);
    if (item) {
      item.isCompleted = false;
      item.isLocked = false;
      item.lockQuantity = null;
      item.eatenQuantity = 0;
      item.eatenServings = 0;
      item.remainingServings = item.servings ?? 0;
    }
    return { result: state.result };
  },

  toggleIngredientEaten(mealRef, ingRef) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    const meal = state.meals.find(m => m.id === mealId || m.name === mealId);
    const ing = state.ingredients.find(i => i.id === ingId || i.name === ingId);
    const idx = state.meals.findIndex(m => m.id === mealId || m.name === mealId);
    const item = findResultItem(mealId, ingId);
    const rec = getEatenItemRecord(meal || { id: mealId }, ing || { id: ingId, name: ingId }, idx, 0)
      || (state.eatenItems && state.eatenItems[`${mealId}_${ingId}`]);
    const hasProgressOrLock = rec
      ? Boolean(rec.isLocked || (typeof rec.eatenQuantity === 'number' && rec.eatenQuantity > 0) || rec.isCompleted)
      : Boolean(item?.isLocked || (typeof item?.eatenQuantity === 'number' && item.eatenQuantity > 0) || item?.isCompleted);
    if (hasProgressOrLock) {
      return Optimization.unmarkIngredientEaten(mealRef, ingRef);
    }
    return Optimization.markIngredientEaten(mealRef, ingRef);
  },

  unmarkAllIngredientsEaten() {
    // Nuclear reset: clear all consumption state consistently across eatenItems, meal items, and customFoods
    state.eatenItems = {};
    if (Array.isArray(state.customFoods)) {
      state.customFoods.forEach(cf => {
        if ((cf?.amountEaten || 0) > 0 || cf?.isCompleted || cf?.isLocked) {
          recordPartialConsumption(cf.id, 0, state);
        }
      });
    }
    if (state.result?.mealResults) {
      state.result.mealResults.forEach(meal => {
        if (Array.isArray(meal.items)) {
          meal.items.forEach(item => {
            item.isCompleted = false;
            item.isLocked = false;
            item.lockQuantity = null;
            item.eatenQuantity = 0;
            item.eatenServings = 0;
            item.remainingServings = item.servings ?? 0;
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

    // Also synchronize any custom food entries matching this foodDefinitionId using ONLY
    // the remainder not already allocated across planned meal items (prevents double-counting).
    if (Array.isArray(state.customFoods)) {
      const allocatedToMeals = getConsolidatedEaten(foodDefId, state.eatenItems, state.result.mealResults);
      let rem = Math.max(0, (Number(totalEaten) || 0) - allocatedToMeals);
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
  },

  _extract(raw) {
    return extractResults(raw, state);
  }
};

