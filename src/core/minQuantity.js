import { PRECISION } from './precision.js';
import { normalizePhysicalUnit } from './units.js';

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
export function validateModelLinkMinInvariant(model, raw) {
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
