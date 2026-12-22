// ══════════════════════════════════════════
// MAXIMUM SINGLE-INGREDIENT CONSUMPTION
// ══════════════════════════════════════════
// Calculates the maximum feasible quantity of a selected ingredient that can be
// consumed while keeping total nutritional error <= user-defined threshold and
// allowing the remaining diet to re-optimize around that quantity.

import {
  state,
  findIngredientById,
  DEFAULT_MAX_TOTAL_ERROR
} from './state.js';
import {
  buildDietMilpModel,
  executeMilpSolve,
  solveModel,
  extractResults,
  isMeaningfulSolverQuantity,
  sortIngredientsCanonically,
  getActualRecord,
  getEatenItemRecord
} from './solver.js';
import { resolveMealItemLock } from './consumptionLock.js';
import {
  resolveIngredientMeasurement,
  validateIngredientMacros,
  createCustomFoodFromIngredient,
  parseRange
} from './customFoods.js';
import { convertQuantity } from './units.js';
import { Validation } from './validation.js';
import { PRECISION } from './precision.js';
import { formatQuantity, formatPercent } from './formatters.js';

const MACROS = ['calories', 'protein', 'carbs', 'fat'];
const AVAILABILITY_CAPS = {
  low: 3.0,
  limited: 2.0
};
const ERROR_TOLERANCE_EPS = 1e-7;

/**
 * Calculates the total nutritional error percentage from a solver result.
 * Sums the absolute percentage deviations across primary macronutrient and
 * energy targets (calories, protein, carbs, fat).
 *
 * @param {object} result - Solver result containing combinedDeviations or deviations.
 * @returns {number} Full precision total error percentage.
 */
export function calculateTotalError(result) {
  if (!result || typeof result !== 'object') return Infinity;
  const devs = result.combinedDeviations || result.deviations;
  if (!devs || typeof devs !== 'object') return Infinity;

  let sum = 0;
  for (const m of MACROS) {
    const dev = devs[m];
    const pct = (dev && typeof dev.percentage === 'number' && !isNaN(dev.percentage))
      ? Math.abs(dev.percentage)
      : 0;
    sum += pct;
  }
  return sum;
}

/**
 * Validates a user-defined error threshold.
 * Must be numeric, finite, and non-negative.
 *
 * @param {*} threshold - The threshold to validate.
 * @returns {{ valid: boolean, value?: number, error?: string }}
 */
export function validateThreshold(threshold) {
  if (threshold === null || threshold === undefined || threshold === '' || typeof threshold === 'boolean') {
    return { valid: false, error: 'Maximum allowed error must be a non-negative number.' };
  }
  const num = Number(threshold);
  if (isNaN(num) || !isFinite(num) || num < 0) {
    return { valid: false, error: 'Maximum allowed error must be a non-negative number.' };
  }
  return { valid: true, value: num };
}

/**
 * Validates all inputs and state prerequisites for maximum single-ingredient
 * consumption and optional requested-quantity nutritional safety evaluation.
 * Does NOT mutate state.maxTotalError or call persistence.
 */
export function validateMaxConsumptionInputs(foodId, options = {}, customState = state) {
  const s = customState || state;
  const rawThreshold = options?.threshold;
  const effectiveThreshold = (rawThreshold !== null && rawThreshold !== undefined)
    ? rawThreshold
    : (s?.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR);

  const threshVal = validateThreshold(effectiveThreshold);
  if (!threshVal.valid) {
    return { valid: false, error: threshVal.error };
  }

  if (!foodId || typeof foodId !== 'string' || foodId.trim() === '') {
    return { valid: false, error: 'You need to enter an ingredient ID.' };
  }

  const trimmedId = foodId.trim().toUpperCase();
  const ingredients = s?.ingredients || [];
  const ingredient = findIngredientById(trimmedId, ingredients);
  if (!ingredient) {
    return { valid: false, error: 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.' };
  }

  const meta = resolveIngredientMeasurement(ingredient);
  if (!meta.valid) {
    return { valid: false, error: meta.error };
  }

  // Optional unit compatibility check when a caller specifies an explicit unit
  const rawUnit = options?.unit;
  let conversionSourceUnit = null;
  if (rawUnit !== undefined && rawUnit !== null && String(rawUnit).trim() !== '') {
    if (typeof rawUnit !== 'string') {
      return { valid: false, error: `Invalid unit for ${ingredient.name}. Expected ${meta.unit}.` };
    }
    const lu = rawUnit.trim().toLowerCase();
    if (meta.mode === 'discrete') {
      if (lu !== 'serving' && lu !== 'servings') {
        return { valid: false, error: `Discrete ingredient "${ingredient.name}" must be evaluated in servings.` };
      }
    } else if (meta.unit === 'g' && lu !== 'g') {
      const convCheck = convertQuantity(1, rawUnit, meta.unit, { density: ingredient.density });
      if (!convCheck.ok) {
        if (convCheck.reason === 'invalid_density') {
          return { valid: false, error: `Invalid ingredient density for converting ${rawUnit.trim()} to ${meta.unit}; density must be a positive number (g/mL).` };
        }
        return { valid: false, error: 'This food is measured in mass (g) and cannot be evaluated using another unit.' };
      }
      conversionSourceUnit = rawUnit.trim();
    } else if (meta.unit === 'mL' && lu !== 'ml') {
      const convCheck = convertQuantity(1, rawUnit, meta.unit, { density: ingredient.density });
      if (!convCheck.ok) {
        if (convCheck.reason === 'invalid_density') {
          return { valid: false, error: `Invalid ingredient density for converting ${rawUnit.trim()} to ${meta.unit}; density must be a positive number (g/mL).` };
        }
        return { valid: false, error: 'This food is measured in volume (mL) and cannot be evaluated using another unit.' };
      }
      conversionSourceUnit = rawUnit.trim();
    }
  }

  const macroCheck = validateIngredientMacros(ingredient);
  if (!macroCheck.valid) {
    return { valid: false, error: macroCheck.error };
  }

  let requestedQuantity = null;
  const rawCheckQty = options?.checkQuantity;
  if (rawCheckQty !== undefined && rawCheckQty !== null && rawCheckQty !== '') {
    if (typeof rawCheckQty === 'boolean') {
      return { valid: false, error: `Enter a valid test amount greater than 0 (${meta.unit}).` };
    }
    const strCheck = typeof rawCheckQty === 'string' ? rawCheckQty.trim() : rawCheckQty;
    if (strCheck !== '') {
      const parsedCheck = Number(strCheck);
      if (!Number.isFinite(parsedCheck) || parsedCheck <= 0) {
        return { valid: false, error: `Enter a valid test amount greater than 0 (${meta.unit}).` };
      }
      if (meta.mode === 'discrete' && !meta.allowFractionalServings && !Number.isInteger(parsedCheck)) {
        return { valid: false, error: 'This discrete ingredient requires whole-number servings.' };
      }
      requestedQuantity = conversionSourceUnit
        ? convertQuantity(parsedCheck, conversionSourceUnit, meta.unit, { density: ingredient.density }).value
        : parsedCheck;
    }
  }

  let maxQuantityConstraint = null;
  const rawMaxQty = options?.maxQuantity;
  if (rawMaxQty !== undefined && rawMaxQty !== null && rawMaxQty !== '') {
    if (typeof rawMaxQty === 'boolean') {
      return { valid: false, error: `Optional quantity limit must be a positive number (${meta.unit}).` };
    }
    const strMax = typeof rawMaxQty === 'string' ? rawMaxQty.trim() : rawMaxQty;
    if (strMax !== '') {
      const parsedMax = Number(strMax);
      if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
        return { valid: false, error: `Optional quantity limit must be a positive number (${meta.unit}).` };
      }
      maxQuantityConstraint = conversionSourceUnit
        ? convertQuantity(parsedMax, conversionSourceUnit, meta.unit, { density: ingredient.density }).value
        : parsedMax;
    }
  }

  const stateErrors = [
    ...Validation.validateTargets(s),
    ...Validation.validateMeals(s)
  ];
  if (stateErrors.length > 0) {
    return { valid: false, error: stateErrors[0] };
  }

  const estimatedNutrients = [];
  for (const m of MACROS) {
    if (macroCheck.confidence[m] === 'estimated') {
      const rawRange = ingredient.ranges?.[m] ?? ingredient[`${m}Range`] ?? ingredient[m]?.range;
      const parsed = parseRange(rawRange);
      const validRange = parsed && !parsed.invalid && Number.isFinite(parsed.min) && Number.isFinite(parsed.max)
        ? { min: parsed.min, max: parsed.max }
        : null;
      estimatedNutrients.push({ nutrient: m, value: macroCheck.macros[m], range: validRange });
    }
  }

  return {
    valid: true,
    ingredient,
    meta,
    macroCheck,
    threshold: threshVal.value,
    requestedQuantity,
    maxQuantityConstraint,
    respectBounds: options?.respectBounds !== false,
    estimatedNutrients
  };
}

function computeIngredientServingBounds(ingredient, s, meta, { maxQuantityConstraint, respectBounds }) {
  const meals = Array.isArray(s.meals) ? s.meals : [];
  const actuals = s.actuals || {};
  const eatenItems = s.eatenItems || {};
  const customFoods = Array.isArray(s.customFoods) ? s.customFoods : [];

  const unrecordedMealsCount = meals.filter((meal, j) => {
    const a = getActualRecord(meal, ingredient, j, -1, actuals);
    const e = getEatenItemRecord(meal, ingredient, j, -1, eatenItems);
    return !resolveMealItemLock(a, e).locked;
  }).length;

  const isMeasuredEaten = customFoods.some(cf =>
    ((cf.amountEaten || 0) > 0 || cf.isCompleted === true) && (
      (cf.foodDefId && String(cf.foodDefId).toUpperCase() === String(ingredient.id).toUpperCase()) ||
      (cf.foodDefinitionId && String(cf.foodDefinitionId).toUpperCase() === String(ingredient.id).toUpperCase())
    )
  );

  let availCap = Infinity;
  let availCapLabel = null;
  let servingBoundCap = Infinity;
  let servingBoundLabel = null;
  let minServings = 0;

  if (respectBounds) {
    if (ingredient.availability === 'out') {
      availCap = 0;
      availCapLabel = 'Inventory availability is set to "Out" (0 available)';
    } else if (ingredient.availability in AVAILABILITY_CAPS) {
      availCap = AVAILABILITY_CAPS[ingredient.availability];
      availCapLabel = `Inventory availability "${ingredient.availability}" limit (max ${availCap} servings)`;
    }

    const perMealMax = (typeof ingredient.maxServings === 'number' && Number.isFinite(ingredient.maxServings) && ingredient.maxServings > 0)
      ? ingredient.maxServings
      : Infinity;
    if (Number.isFinite(perMealMax)) {
      servingBoundCap = perMealMax * unrecordedMealsCount;
      servingBoundLabel = `Ingredient max serving bound (${perMealMax} serv/meal × ${unrecordedMealsCount} unrecorded meal${unrecordedMealsCount === 1 ? '' : 's'})`;
    }

    if (typeof ingredient.minServings === 'number' && Number.isFinite(ingredient.minServings) && ingredient.minServings > 0) {
      minServings = ingredient.minServings;
    }
  }

  let userMaxServings = Infinity;
  let userCapLabel = null;
  if (typeof maxQuantityConstraint === 'number' && Number.isFinite(maxQuantityConstraint) && maxQuantityConstraint > 0) {
    userMaxServings = meta.mode === 'discrete'
      ? maxQuantityConstraint
      : (maxQuantityConstraint / meta.servingSize);
    userCapLabel = `User quantity constraint (${maxQuantityConstraint} ${meta.unit})`;
  }

  const upperServings = Math.min(availCap, servingBoundCap, userMaxServings);

  return {
    availCap,
    availCapLabel,
    servingBoundCap,
    servingBoundLabel,
    userMaxServings,
    userCapLabel,
    minServings,
    upperServings,
    unrecordedMealsCount,
    isMeasuredEaten
  };
}

function attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
  maximize = true,
  fixedServings = null
} = {}) {
  const { model, errorConstraintByMacro } = built;

  if (maximize) {
    model.optimize = 'maxQObj';
    model.opType = 'max';
    model.options = { ...model.options, timeout: 3000, tolerance: 0 };
  }

  const sVar = maximize ? { maxQObj: 1 } : { cost: 0 };
  for (const m of MACROS) {
    sVar[`daily_${m}`] = macroCheck.macros[m];
    if (errorConstraintByMacro[m] && errorConstraintByMacro[m] !== `daily_${m}`) {
      sVar[errorConstraintByMacro[m]] = macroCheck.macros[m];
    }
  }
  const dMacro = macroCheck.macros.calories -
    (4 * macroCheck.macros.protein + 4 * macroCheck.macros.carbs + 9 * macroCheck.macros.fat);
  sVar['macro_reconcile_pos'] = dMacro;
  sVar['macro_reconcile_neg'] = -dMacro;

  if (fixedServings !== null) {
    model.constraints['target_fixed'] = { equal: fixedServings };
    sVar['target_fixed'] = 1;
  } else {
    if (Number.isFinite(bounds.upperServings)) {
      model.constraints['target_upper_cap'] = { max: bounds.upperServings };
      sVar['target_upper_cap'] = 1;
    }

    if (bounds.minServings > 0) {
      const bigM = Number.isFinite(bounds.upperServings)
        ? Math.max(bounds.upperServings, bounds.minServings)
        : Math.max(bounds.minServings * 10, 10000);
      model.constraints['target_link_max'] = { max: 0 };
      model.constraints['target_link_min'] = { min: 0 };
      sVar['target_link_max'] = 1;
      sVar['target_link_min'] = 1;
      model.binaries = model.binaries || {};
      model.binaries['z_target'] = 1;
      model.variables['z_target'] = {
        ...(maximize ? { maxQObj: 0 } : { cost: 0 }),
        target_link_max: -bigM,
        target_link_min: -bounds.minServings
      };
    }
  }

  if (meta.mode === 'discrete') {
    model.ints = model.ints || {};
    model.ints['s_target'] = 1;
  }

  model.variables['s_target'] = sVar;
}

function buildFallbackMealModeModel(s, ingredient, meta, bounds, lpThreshold, {
  maximize = true,
  fixedServings = null
} = {}) {
  const built = buildDietMilpModel(s, {
    excludeUnrecordedIngredientId: null,
    includeTotalErrorConstraint: lpThreshold,
    timeout: 3000,
    tolerance: 0
  });
  const { model, ingredients, meals } = built;
  const targetIdx = ingredients.findIndex(ing => String(ing.id).toUpperCase() === String(ingredient.id).toUpperCase());
  if (targetIdx === -1) return { built, targetVarNames: [] };

  const targetVarNames = [];
  meals.forEach((_, j) => {
    const vName = `x_${targetIdx}_${j}`;
    const vObj = model.variables[vName];
    if (vObj && !model.constraints[`fix_${targetIdx}_${j}`]) {
      targetVarNames.push(vName);
    }
  });

  if (maximize) {
    model.optimize = 'maxQObj';
    model.opType = 'max';
    targetVarNames.forEach(vn => {
      model.variables[vn].maxQObj = 1;
    });
  }

  if (fixedServings !== null) {
    model.constraints['target_meal_sum_fixed'] = { equal: fixedServings };
    targetVarNames.forEach(vn => {
      model.variables[vn].target_meal_sum_fixed = 1;
    });
  } else if (Number.isFinite(bounds.userMaxServings)) {
    model.constraints['target_meal_sum_cap'] = { max: bounds.userMaxServings };
    targetVarNames.forEach(vn => {
      model.variables[vn].target_meal_sum_cap = 1;
    });
  }

  return { built, targetVarNames };
}

function findDroppedMicroServingVars(raw, ingredients, meals) {
  if (!raw || typeof raw !== 'object') return [];
  const dropped = [];
  ingredients.forEach((ing, i) => {
    meals.forEach((_, j) => {
      const vName = `x_${i}_${j}`;
      const sVal = raw[vName];
      if (typeof sVal === 'number' && sVal > PRECISION.NUMERICAL_ZERO_EPS) {
        const sSize = Number(ing.servingSize) > 0 ? Number(ing.servingSize) : 100;
        const qty = sVal * sSize;
        if (ing.quantityMode !== 'discrete' && !isMeaningfulSolverQuantity(qty, ing.unit, ing.quantityMode)) {
          dropped.push(vName);
        }
      }
    });
  });
  return dropped;
}

function evaluateCandidateQuantity(qtyInUnit, {
  baseState,
  ingredient,
  meta,
  bounds,
  lpThreshold,
  verifiedLimit,
  fallbackMealMode
}) {
  const servings = meta.mode === 'discrete' ? qtyInUnit : (qtyInUnit / meta.servingSize);
  let excludeVars = [];

  for (let attempt = 0; attempt < 4; attempt++) {
    let outcome;
    if (fallbackMealMode) {
      const { built } = buildFallbackMealModeModel(baseState, ingredient, meta, bounds, lpThreshold, {
        maximize: false,
        fixedServings: servings
      });
      if (excludeVars.length > 0) {
        excludeVars.forEach(vn => {
          const fixC = `drop_fix_${vn}`;
          built.model.constraints[fixC] = { equal: 0 };
          if (built.model.variables[vn]) {
            built.model.variables[vn][fixC] = 1;
          }
        });
      }
      const exec = executeMilpSolve(built.model);
      if (!exec.ok) {
        return { verified: false, feasible: false, totalError: Infinity, exec };
      }
      const result = extractResults(exec.raw, built);
      outcome = {
        feasible: true,
        raw: exec.raw,
        result,
        isOptimal: exec.isOptimal,
        solverStatus: exec.solverStatus,
        certification: exec.certification,
        terminationReason: exec.terminationReason
      };
    } else {
      const cloneState = JSON.parse(JSON.stringify(baseState));
      if (!Array.isArray(cloneState.customFoods)) cloneState.customFoods = [];
      if (qtyInUnit > 0) {
        const cfRes = createCustomFoodFromIngredient(
          ingredient.id,
          qtyInUnit,
          meta.mode === 'discrete' ? 'servings' : meta.unit,
          cloneState
        );
        if (cfRes.errors && cfRes.errors.length > 0) {
          return { verified: false, feasible: false, totalError: Infinity, errors: cfRes.errors };
        }
      }

      outcome = solveModel(cloneState, {
        validate: false,
        excludeUnrecordedIngredientId: ingredient.id,
        excludeVars,
        includeTotalErrorConstraint: lpThreshold,
        timeout: 3000
      });
    }

    if (!outcome.feasible || !outcome.result) {
      return { verified: false, feasible: false, totalError: Infinity, errors: outcome.errors || [] };
    }

    const totalError = calculateTotalError(outcome.result);
    if (Number.isFinite(totalError) && totalError <= verifiedLimit) {
      return {
        verified: true,
        feasible: true,
        totalError,
        result: outcome.result,
        raw: outcome.raw,
        isOptimal: outcome.isOptimal !== false,
        solverStatus: outcome.solverStatus ?? null,
        certification: outcome.certification ?? null,
        terminationReason: outcome.terminationReason ?? null
      };
    }

    // Check if extractResults dropped a non-meaningful continuous micro-serving (e.g. <= 2 g) that pushed error above limit
    const builtRef = outcome.result;
    const dropped = findDroppedMicroServingVars(
      outcome.raw,
      sortIngredientsCanonically(baseState.ingredients || []),
      baseState.meals || []
    ).filter(v => !excludeVars.includes(v));

    if (dropped.length > 0 && builtRef) {
      excludeVars = [...excludeVars, ...dropped];
      continue;
    }

    return {
      verified: false,
      feasible: true,
      totalError,
      result: outcome.result
    };
  }

  return { verified: false, feasible: false, totalError: Infinity };
}

function runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
  fixedServings = null,
  fallbackMealMode = false
} = {}) {
  const built = fallbackMealMode
    ? buildFallbackMealModeModel(baseState, ingredient, meta, bounds, null, {
      maximize: false,
      fixedServings
    }).built
    : buildDietMilpModel(baseState, {
      excludeUnrecordedIngredientId: ingredient.id,
      includeTotalErrorConstraint: null,
      timeout: 3000,
      tolerance: 0
    });

  if (!fallbackMealMode) {
    attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
      maximize: false,
      fixedServings
    });
  }

  const { model, targets, customFoodTotals, remainingTargets } = built;
  model.optimize = 'minErrObj';
  model.opType = 'min';

  MACROS.forEach(m => {
    const errCoeff = targets[m] > 0 ? 100 / targets[m] : 0;
    const customKnownM = (customFoodTotals && customFoodTotals[`${m}HasKnown`] && typeof customFoodTotals[m] === 'number')
      ? customFoodTotals[m]
      : 0;
    const exactRemainingM = targets[m] - customKnownM;
    const constraintTarget = remainingTargets[m].value;

    if (Math.abs(exactRemainingM - constraintTarget) <= 1e-9) {
      model.variables[`dP_${m}`].minErrObj = errCoeff;
      model.variables[`dM_${m}`].minErrObj = errCoeff;
    } else {
      const errC = `diag_err_${m}`;
      model.constraints[errC] = { equal: exactRemainingM };
      Object.entries(model.variables).forEach(([vName, vObj]) => {
        if (vName === `dP_${m}` || vName === `dM_${m}` || vName === `errP_${m}` || vName === `errM_${m}`) {
          return;
        }
        if (vObj && typeof vObj[`daily_${m}`] === 'number') {
          vObj[errC] = vObj[`daily_${m}`];
        }
      });
      model.variables[`diagP_${m}`] = { minErrObj: errCoeff, [errC]: -1 };
      model.variables[`diagM_${m}`] = { minErrObj: errCoeff, [errC]: 1 };
    }
  });

  const exec = executeMilpSolve(model);
  if (!exec.ok) {
    return { feasible: false, status: exec.status, totalError: Infinity };
  }

  const result = extractResults(exec.raw, built);
  // Add s_target contribution if non-fallback mode so deviations match full intake
  let diagError = exec.raw.result;
  if (!fallbackMealMode && typeof exec.raw.s_target === 'number' && exec.raw.s_target > 0) {
    const sVal = exec.raw.s_target;
    let sumErr = 0;
    const macroDevs = {};
    MACROS.forEach(m => {
      const combinedBase = result.combinedTotals[m] ?? 0;
      const totalM = combinedBase + sVal * macroCheck.macros[m];
      const absDev = totalM - targets[m];
      const pctDev = targets[m] > 0 ? (absDev / targets[m]) * 100 : 0;
      macroDevs[m] = { absolute: absDev, percentage: pctDev };
      sumErr += Math.abs(pctDev);
    });
    diagError = sumErr;
    return { feasible: true, totalError: diagError, deviations: macroDevs };
  }

  return {
    feasible: true,
    totalError: calculateTotalError(result),
    deviations: result.combinedDeviations
  };
}

function formatMacroContributors(deviations) {
  if (!deviations || typeof deviations !== 'object') return [];
  const labelMap = {
    calories: 'Calories',
    protein: 'Protein',
    carbs: 'Carbs',
    fat: 'Fat'
  };
  return MACROS
    .map(m => ({
      macro: m,
      label: labelMap[m],
      pct: deviations[m]?.percentage ?? 0
    }))
    .filter(item => Math.abs(item.pct) > 0.01)
    .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
    .map(item => `${item.label} (${formatPercent(item.pct, 2, true)})`);
}

function identifyLimitingConstraints({
  baseState,
  ingredient,
  macroCheck,
  meta,
  bounds,
  verifiedServings,
  verifiedResult,
  threshold,
  fallbackMealMode
}) {
  const limits = [];
  const eps = 1e-3;

  if (Number.isFinite(bounds.availCap)) {
    const hitAvail = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.availCap && verifiedServings <= bounds.availCap)
      : Math.abs(verifiedServings - bounds.availCap) <= eps;
    if (hitAvail && bounds.availCapLabel) {
      limits.push(bounds.availCapLabel);
    }
  }

  if (Number.isFinite(bounds.servingBoundCap)) {
    const hitBound = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.servingBoundCap && verifiedServings <= bounds.servingBoundCap)
      : Math.abs(verifiedServings - bounds.servingBoundCap) <= eps;
    if (hitBound && bounds.servingBoundLabel) {
      limits.push(bounds.servingBoundLabel);
    }
  }

  if (Number.isFinite(bounds.userMaxServings)) {
    const hitUserCap = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.userMaxServings && verifiedServings <= bounds.userMaxServings)
      : Math.abs(verifiedServings - bounds.userMaxServings) <= eps;
    if (hitUserCap && bounds.userCapLabel) {
      limits.push(bounds.userCapLabel);
    }
  }

  const atExplicitCap = limits.length > 0;
  const actualErr = calculateTotalError(verifiedResult);
  const contributors = formatMacroContributors(verifiedResult.combinedDeviations);

  if (!atExplicitCap) {
    if (meta.mode === 'discrete') {
      const nextServings = verifiedServings + 1;
      const probe = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
        fixedServings: nextServings,
        fallbackMealMode
      });
      if (!probe.feasible) {
        limits.push(`Next whole serving (${nextServings}) is structurally infeasible under remaining diet bounds.`);
      } else if (probe.totalError > threshold) {
        const probeContrib = formatMacroContributors(probe.deviations);
        const detail = probeContrib.length > 0 ? `: ${probeContrib.join(', ')}` : '';
        limits.push(`Next whole serving (${nextServings}) reaches ${probe.totalError.toFixed(2)}% error > ${threshold.toFixed(2)}% threshold${detail}`);
      }
    } else if (threshold - actualErr <= 0.1) {
      const detail = contributors.length > 0 ? `: ${contributors.join(', ')}` : '';
      limits.push(`Maximum total error threshold (${threshold.toFixed(2)}%)${detail}`);
    } else {
      const probeStep = Math.max(0.5, meta.servingSize * 0.1);
      const probeServings = verifiedServings + (probeStep / meta.servingSize);
      const probe = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
        fixedServings: probeServings,
        fallbackMealMode
      });
      if (!probe.feasible) {
        limits.push('Remaining diet ingredient bounds or meal constraints prevent further compensation.');
      } else if (probe.totalError > threshold) {
        const probeContrib = formatMacroContributors(probe.deviations);
        const detail = probeContrib.length > 0 ? `: ${probeContrib.join(', ')}` : '';
        limits.push(`Maximum total error threshold (${threshold.toFixed(2)}%)${detail}`);
      }
    }
  } else if (contributors.length > 0 && threshold - actualErr <= 0.1) {
    limits.push(`Total error near threshold (${actualErr.toFixed(2)}% / ${threshold.toFixed(2)}%): ${contributors.join(', ')}`);
  }

  if (limits.length === 0 && contributors.length > 0) {
    limits.push(`Active macro deviations: ${contributors.join(', ')}`);
  }

  return limits;
}

/**
 * Evaluates a specific requested quantity for safety within the configured error
 * threshold, dietary feasibility, and active inventory/serving bounds.
 */
function evaluateRequestedQuantityCheck(requestedQuantity, {
  baseState,
  ingredient,
  macroCheck,
  meta,
  bounds,
  threshold,
  lpThreshold,
  verifiedLimit,
  fallbackMealMode
}) {
  const requestedServings = meta.mode === 'discrete'
    ? requestedQuantity
    : (requestedQuantity / meta.servingSize);
  const physicalQuantity = meta.mode === 'discrete'
    ? requestedQuantity * meta.servingSize
    : requestedQuantity;

  const boundViolations = [];
  if (bounds.availCap <= 0 && requestedServings > 0) {
    boundViolations.push(bounds.availCapLabel || 'Ingredient availability is set to "Out" (0 available).');
  } else if (Number.isFinite(bounds.availCap) && requestedServings > bounds.availCap + 1e-7) {
    boundViolations.push(bounds.availCapLabel);
  }
  if (Number.isFinite(bounds.servingBoundCap) && requestedServings > bounds.servingBoundCap + 1e-7) {
    boundViolations.push(bounds.servingBoundLabel);
  }
  if (Number.isFinite(bounds.userMaxServings) && requestedServings > bounds.userMaxServings + 1e-7) {
    boundViolations.push(bounds.userCapLabel);
  }
  if (bounds.minServings > 0 && requestedServings > 0 && requestedServings < bounds.minServings - 1e-7) {
    boundViolations.push(`Below ingredient minServings (${bounds.minServings} servings)`);
  }
  const withinBounds = boundViolations.length === 0;

  const evalCtx = {
    baseState,
    ingredient,
    meta,
    bounds,
    lpThreshold,
    verifiedLimit: Math.max(verifiedLimit, threshold + ERROR_TOLERANCE_EPS),
    fallbackMealMode
  };

  let dietFeasible = false;
  let totalError = Infinity;
  let deviations = null;

  const ev = evaluateCandidateQuantity(requestedQuantity, evalCtx);
  if (ev.verified) {
    dietFeasible = true;
    totalError = ev.totalError;
    deviations = ev.result?.combinedDeviations || null;
  } else {
    // Obtain exact achievable error even when > threshold (or verify structural infeasibility)
    let diag = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
      fixedServings: requestedServings,
      fallbackMealMode
    });
    if (!diag.feasible && !fallbackMealMode && (baseState.mealConstraints?.minIngredients || 0) > 0 && ingredient.availability !== 'out' && !bounds.isMeasuredEaten) {
      const diagFb = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
        fixedServings: requestedServings,
        fallbackMealMode: true
      });
      if (diagFb.feasible) diag = diagFb;
    }
    if (diag.feasible) {
      dietFeasible = true;
      totalError = diag.totalError;
      deviations = diag.deviations || null;
    }
  }

  const withinThreshold = dietFeasible && Number.isFinite(totalError) && totalError <= threshold + ERROR_TOLERANCE_EPS;
  const compatible = dietFeasible && withinThreshold && withinBounds;

  const qtyText = meta.mode === 'discrete'
    ? `${formatQuantity(requestedQuantity)} ${Math.abs(requestedQuantity - 1) < 1e-6 ? 'serving' : 'servings'}`
    : `${formatQuantity(requestedQuantity)} ${meta.unit}`;

  let message;
  if (compatible) {
    message = `The requested amount of ${qtyText} is safe within the ${threshold.toFixed(2)}% error limit (total error: ${totalError.toFixed(2)}%).`;
  } else if (!withinBounds && withinThreshold) {
    message = `The requested amount of ${qtyText} violates consumption limits: ${boundViolations[0]}`;
  } else if (!dietFeasible) {
    message = `The requested amount of ${qtyText} is structurally infeasible under current constraints.`;
  } else {
    message = `The requested amount of ${qtyText} produces ${totalError.toFixed(2)}% error, exceeding the ${threshold.toFixed(2)}% limit.`;
  }

  return {
    quantity: requestedQuantity,
    unit: meta.unit,
    physicalQuantity,
    physicalUnit: meta.servingUnit,
    servings: requestedServings,
    compatible,
    feasible: dietFeasible,
    withinThreshold,
    withinBounds,
    boundViolations,
    totalError,
    deviations,
    status: compatible ? 'SAFE' : (dietFeasible && withinBounds ? 'EXCEEDS_THRESHOLD' : (dietFeasible ? 'EXCEEDS_BOUNDS' : 'INFEASIBLE')),
    message
  };
}

/**
 * Unified ingredient consumption optimizer and safety validator.
 *
 * Calculates the maximum feasible quantity of a single ingredient that can be
 * consumed while keeping total nutritional error <= threshold and allowing the
 * remaining diet to re-optimize around that quantity. When `options.checkQuantity`
 * is provided, also evaluates whether that specific quantity is safe within the
 * error threshold and active bounds alongside the computed maximum safe amount.
 *
 * @param {string} foodId - Ingredient ID
 * @param {object} [options] - { threshold?, maxQuantity?, checkQuantity?, unit?, respectBounds? }
 * @param {object} [customState] - Application state (defaults to global state)
 * @returns {object} Comprehensive optimization and safety result
 */
export function findMaxIngredientConsumption(foodId, options = {}, customState = state) {
  const s = customState || state;
  const validation = validateMaxConsumptionInputs(foodId, options, s);
  if (!validation.valid) {
    return {
      success: false,
      status: 'INVALID_INPUT',
      error: validation.error
    };
  }

  const {
    ingredient,
    meta,
    macroCheck,
    threshold,
    requestedQuantity,
    maxQuantityConstraint,
    respectBounds,
    estimatedNutrients
  } = validation;

  const bounds = computeIngredientServingBounds(ingredient, s, meta, {
    maxQuantityConstraint,
    respectBounds
  });

  const lpThreshold = threshold > 1e-5 ? threshold - 1e-6 : threshold;
  const verifiedLimit = threshold === 0 ? 1e-6 : threshold;

  const withRequestedCheck = (baseOutcome, fallbackFlag = false) => {
    if (requestedQuantity === null) return baseOutcome;
    const reqCheck = evaluateRequestedQuantityCheck(requestedQuantity, {
      baseState: s,
      ingredient,
      macroCheck,
      meta,
      bounds,
      threshold,
      lpThreshold,
      verifiedLimit,
      fallbackMealMode: fallbackFlag
    });
    return {
      ...baseOutcome,
      compatible: reqCheck.compatible,
      requestedQuantity: reqCheck.quantity,
      requestedCheck: reqCheck
    };
  };

  // Fast path if upperServings is strictly 0 (e.g. availability === 'out')
  if (bounds.upperServings <= 0) {
    const evalZero = evaluateCandidateQuantity(0, {
      baseState: s,
      ingredient,
      meta,
      bounds,
      lpThreshold,
      verifiedLimit,
      fallbackMealMode: false
    });
    if (!evalZero.verified) {
      const diag = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fixedServings: 0 });
      const msg = diag.feasible
        ? `No feasible solution exists within ${threshold.toFixed(2)}% error (minimum achievable error at 0 ${meta.unit} is ${diag.totalError.toFixed(2)}%).`
        : 'Structural infeasibility: No valid diet satisfies all hard constraints.';
      return withRequestedCheck({
        success: true,
        status: 'INFEASIBLE',
        feasible: false,
        compatible: false,
        ingredientId: ingredient.id,
        ingredientName: ingredient.name,
        measurementMode: meta.mode,
        unit: meta.unit,
        maxQuantity: 0,
        rawMaxQuantity: 0,
        equivalentServings: 0,
        rawMaxServings: 0,
        physicalQuantity: 0,
        physicalUnit: meta.servingUnit,
        servingSize: meta.servingSize,
        totalError: diag.feasible ? diag.totalError : Infinity,
        threshold,
        limitingConstraints: diag.feasible ? formatMacroContributors(diag.deviations) : [msg],
        hasEstimates: macroCheck.hasEstimates,
        estimatedNutrients,
        message: msg
      });
    }

    const limiting = [bounds.availCapLabel || bounds.servingBoundLabel || 'Upper quantity bound is 0.'];
    return withRequestedCheck({
      success: true,
      status: 'FEASIBLE',
      feasible: true,
      compatible: true,
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      maxQuantity: 0,
      rawMaxQuantity: 0,
      equivalentServings: 0,
      rawMaxServings: 0,
      physicalQuantity: 0,
      physicalUnit: meta.servingUnit,
      servingSize: meta.servingSize,
      totalError: evalZero.totalError,
      threshold,
      deviations: evalZero.result.combinedDeviations,
      limitingConstraints: limiting,
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      isOptimal: evalZero.isOptimal !== false,
      solverStatus: evalZero.solverStatus ?? null,
      certification: evalZero.certification ?? null,
      terminationReason: evalZero.terminationReason ?? null,
      optimizedResult: evalZero.result
    });
  }

  // Step 1: Global MILP maximization of s_target subject to E_total(x) <= threshold
  let fallbackMealMode = false;
  let built = buildDietMilpModel(s, {
    excludeUnrecordedIngredientId: ingredient.id,
    includeTotalErrorConstraint: lpThreshold,
    timeout: 3000,
    tolerance: 0
  });
  attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, { maximize: true });

  let exec = executeMilpSolve(built.model);
  let targetVarNames = [];

  if (!exec.ok && exec.status === 'infeasible' && respectBounds && ingredient.availability !== 'out' && !bounds.isMeasuredEaten && (s.mealConstraints?.minIngredients || 0) > 0) {
    const fallback = buildFallbackMealModeModel(s, ingredient, meta, bounds, lpThreshold, { maximize: true });
    if (fallback.targetVarNames.length > 0) {
      const fbExec = executeMilpSolve(fallback.built.model);
      if (fbExec.ok) {
        fallbackMealMode = true;
        built = fallback.built;
        exec = fbExec;
        targetVarNames = fallback.targetVarNames;
      }
    }
  }

  if (!exec.ok) {
    if (exec.status === 'unbounded' || exec.status === 'solver_error' || exec.status === 'solver_failure') {
      return {
        success: true,
        status: 'SOLVER_FAILURE',
        feasible: false,
        compatible: false,
        solverStatus: exec.status,
        ingredientId: ingredient.id,
        ingredientName: ingredient.name,
        measurementMode: meta.mode,
        unit: meta.unit,
        threshold,
        hasEstimates: macroCheck.hasEstimates,
        estimatedNutrients,
        error: exec.error,
        message: exec.error
      };
    }

    // Distinguish error-threshold infeasibility vs structural hard-constraint infeasibility
    const diag = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fallbackMealMode: false });
    let diagResult = diag;
    if (!diag.feasible && respectBounds && ingredient.availability !== 'out' && !bounds.isMeasuredEaten && (s.mealConstraints?.minIngredients || 0) > 0) {
      const diagFb = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fallbackMealMode: true });
      if (diagFb.feasible) diagResult = diagFb;
    }

    const msg = diagResult.feasible
      ? `No feasible quantity of ${ingredient.name} keeps total nutritional error at or below ${threshold.toFixed(2)}%. Minimum achievable total error under current constraints is ${diagResult.totalError.toFixed(2)}%.`
      : 'Structural infeasibility: No valid diet satisfies the current hard constraints (ingredient bounds, meal limits, or recorded items).';

    return withRequestedCheck({
      success: true,
      status: 'INFEASIBLE',
      feasible: false,
      compatible: false,
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      maxQuantity: null,
      rawMaxQuantity: null,
      equivalentServings: null,
      rawMaxServings: null,
      physicalQuantity: null,
      physicalUnit: meta.servingUnit,
      servingSize: meta.servingSize,
      totalError: diagResult.feasible ? diagResult.totalError : Infinity,
      threshold,
      deviations: diagResult.deviations || null,
      limitingConstraints: diagResult.feasible ? formatMacroContributors(diagResult.deviations) : [msg],
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      message: msg
    });
  }

  const rawServings = fallbackMealMode
    ? targetVarNames.reduce((sum, vn) => sum + (Number(exec.raw[vn]) || 0), 0)
    : (Number(exec.raw.s_target) || 0);

  const rawQuantity = meta.mode === 'discrete'
    ? Math.round(rawServings)
    : rawServings * meta.servingSize;

  const upperQuantity = Number.isFinite(bounds.upperServings)
    ? (meta.mode === 'discrete' ? Math.floor(bounds.upperServings + 1e-9) : bounds.upperServings * meta.servingSize)
    : Infinity;

  // Step 2: Re-optimize remaining diet & validate displayed quantity against exact extractResults + calculateTotalError
  const evalCtx = {
    baseState: s,
    ingredient,
    meta,
    bounds,
    lpThreshold,
    verifiedLimit,
    fallbackMealMode
  };

  let verifiedQty = null;
  let verifiedOutcome = null;

  if (meta.mode === 'discrete') {
    for (let cand = Math.max(0, Math.round(rawServings)); cand >= 0; cand--) {
      if (cand > upperQuantity) continue;
      if (bounds.minServings > 0 && cand > 0 && cand < bounds.minServings) continue;
      const ev = evaluateCandidateQuantity(cand, evalCtx);
      if (ev.verified) {
        verifiedQty = cand;
        verifiedOutcome = ev;
        break;
      }
    }
  } else {
    const candidates = [];
    const round1 = Math.round(rawQuantity * 10) / 10;
    const floor1 = Math.floor(rawQuantity * 10) / 10;

    if (round1 <= upperQuantity + 1e-9) {
      candidates.push(Math.min(round1, upperQuantity));
    }
    if (floor1 !== round1 && floor1 <= upperQuantity + 1e-9) {
      candidates.push(Math.min(floor1, upperQuantity));
    }
    if (floor1 <= 0 && rawQuantity > 0.001) {
      const floor2 = Math.floor(rawQuantity * 100) / 100;
      if (floor2 > 0 && floor2 <= upperQuantity + 1e-9) candidates.push(floor2);
      candidates.push(Math.min(rawQuantity, upperQuantity));
    }
    const floorInt = Math.floor(rawQuantity);
    if (!candidates.includes(floorInt) && floorInt >= 0 && floorInt <= upperQuantity + 1e-9) {
      candidates.push(floorInt);
    }

    for (const cand of candidates) {
      if (cand < 0) continue;
      const candServings = cand / meta.servingSize;
      if (bounds.minServings > 0 && candServings > 0 && candServings < bounds.minServings - 1e-7) continue;
      const ev = evaluateCandidateQuantity(cand, evalCtx);
      if (ev.verified) {
        verifiedQty = cand;
        verifiedOutcome = ev;
        break;
      }
    }

    // Fallback binary refinement if micro-serving exclusion shifted boundary below floor1
    if (!verifiedOutcome && rawQuantity > 0) {
      let lo = 0;
      let hi = Math.min(rawQuantity, upperQuantity);
      const ev0 = evaluateCandidateQuantity(0, evalCtx);
      if (ev0.verified) {
        let bestEv = ev0;
        let bestQty = 0;
        for (let iter = 0; iter < 14; iter++) {
          const mid = (lo + hi) / 2;
          const evMid = evaluateCandidateQuantity(mid, evalCtx);
          if (evMid.verified) {
            lo = mid;
            bestEv = evMid;
            bestQty = mid;
          } else {
            hi = mid;
          }
        }
        const floored = Math.floor(bestQty * 10) / 10;
        if (floored > 0) {
          const evFloored = evaluateCandidateQuantity(floored, evalCtx);
          if (evFloored.verified) {
            verifiedQty = floored;
            verifiedOutcome = evFloored;
          }
        }
        if (!verifiedOutcome) {
          verifiedQty = bestQty;
          verifiedOutcome = bestEv;
        }
      }
    }
  }

  if (!verifiedOutcome || verifiedQty === null) {
    return {
      success: true,
      status: 'SOLVER_FAILURE',
      feasible: false,
      compatible: false,
      solverStatus: 'verification_failed',
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      threshold,
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      error: 'Could not verify a reliable feasible solution within solver tolerances.',
      message: 'Could not verify a reliable feasible solution within solver tolerances.'
    };
  }

  const verifiedServings = meta.mode === 'discrete' ? verifiedQty : (verifiedQty / meta.servingSize);
  const effectiveRawQuantity = Math.max(rawQuantity, verifiedQty);
  const effectiveRawServings = meta.mode === 'discrete' ? effectiveRawQuantity : (effectiveRawQuantity / meta.servingSize);
  const physicalQuantity = meta.mode === 'discrete' ? verifiedQty * meta.servingSize : verifiedQty;

  const limitingConstraints = identifyLimitingConstraints({
    baseState: s,
    ingredient,
    macroCheck,
    meta,
    bounds,
    verifiedQty,
    verifiedServings,
    verifiedResult: verifiedOutcome.result,
    threshold,
    fallbackMealMode
  });

  const isOptimalResult = exec.isOptimal !== false && verifiedOutcome.isOptimal !== false;
  const optMetaSource = exec.isOptimal === false
    ? exec
    : (verifiedOutcome.isOptimal === false ? verifiedOutcome : exec);

  return withRequestedCheck({
    success: true,
    status: 'FEASIBLE',
    feasible: true,
    compatible: true,
    isOptimal: isOptimalResult,
    solverStatus: optMetaSource.solverStatus ?? null,
    certification: optMetaSource.certification ?? null,
    terminationReason: optMetaSource.terminationReason ?? null,
    ingredientId: ingredient.id,
    ingredientName: ingredient.name,
    measurementMode: meta.mode,
    unit: meta.unit,
    maxQuantity: verifiedQty,
    rawMaxQuantity: effectiveRawQuantity,
    equivalentServings: verifiedServings,
    rawMaxServings: effectiveRawServings,
    physicalQuantity,
    physicalUnit: meta.servingUnit,
    servingSize: meta.servingSize,
    totalError: verifiedOutcome.totalError,
    threshold,
    deviations: verifiedOutcome.result.combinedDeviations,
    limitingConstraints,
    hasEstimates: macroCheck.hasEstimates,
    estimatedNutrients,
    optimizedResult: verifiedOutcome.result
  }, fallbackMealMode);
}
