// ══════════════════════════════════════════
// MAXIMUM SINGLE-INGREDIENT CONSUMPTION (MSC)
// ══════════════════════════════════════════
// Seven-dimension nutritional optimization, minimum-error refinement at fixed
// maximum consumption, tradeoff diagnostics, and full constraint transparency.
//
// Stage A: Maximize feasible ingredient consumption subject to availability,
//          serving bounds, hard constraints, and 7D total error <= threshold.
// Stage B: Minimize aggregate 7D unfavorable percentage error while strictly
//          fixing consumption at the Stage A verified maximum quantity q*.
// Stage C: Compute tradeoff diagnostics (baseline q=0, interior samples, q*,
//          limiting reason, per-nutrient breakdown, and certification status).

import {
  state,
  findIngredientById,
  DEFAULT_MAX_TOTAL_ERROR
} from './state.js';
import {
  buildDietMilpModel,
  executeMilpSolve,
  extractResults,
  computeMinHardServings,
  getActualRecord,
  getEatenItemRecord,
  CERTIFICATION_STATUS
} from './solver.js';
import { resolveMealItemLock } from './consumptionLock.js';
import {
  resolveIngredientMeasurement,
  validateIngredientMacros,
  parseRange
} from './customFoods.js';
import {
  PRIMARY_MACROS,
  ADDITIONAL_NUTRIENTS,
  ALL_NUTRIENTS,
  NUTRIENT_META,
  TARGET_MODES,
  parseOptionalNutrient,
  resolveTargetMode,
  normalizeTargetConfig
} from './nutrients.js';
import { convertQuantity } from './units.js';
import { Validation } from './validation.js';
import { PRECISION } from './precision.js';
import { formatQuantity, formatPercent } from './formatters.js';

const AVAILABILITY_CAPS = {
  low: 3.0,
  limited: 2.0
};
const ERROR_TOLERANCE_EPS = 1e-7;
const CONTRIBUTOR_MIN_PCT = 0.005;
const ZERO_TARGET_EPS = 1e-6;
const TRADEOFF_TIE_EPS = 1e-4;

export const MSC_THRESHOLD_SCALE_NOTE =
  'Aggregate error sums unfavorable percentage deviations (w_i = 1, s_i = configured target/boundary) across all configured, evaluable dimensions among calories, protein, carbs, fat, fiber, sodium, and potassium. Directional bounds (min/max/range) contribute 0% when satisfied. For diets with only primary macros configured, the scale is identical to the prior 4-macro metric; when fiber, sodium, or potassium targets are configured and violated, existing maxTotalError thresholds become stricter.';

/**
 * Computes the canonical error term for a single nutrient deviation entry.
 * Preserves directional semantics (exact, min, max, range), zero-target safety,
 * and explicit unknown/unconfigured states without coercing missing values to 0.
 *
 * @param {string} nutrient - Canonical nutrient key from ALL_NUTRIENTS.
 * @param {object|null|undefined} dev - Entry from combinedDeviations / deviations.
 * @returns {object} Normalized error term descriptor.
 */
export function computeNutrientErrorTerm(nutrient, dev) {
  const meta = NUTRIENT_META[nutrient] || { key: nutrient, label: nutrient, unit: '', decimals: 1 };

  if (!dev || typeof dev !== 'object') {
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'unconfigured',
      mode: resolveTargetMode(nutrient),
      configured: false,
      evaluable: false,
      actual: null,
      target: null,
      targetRange: null,
      signedDifference: null,
      unfavorableDeviation: 0,
      percentage: null,
      errorContribution: 0,
      direction: 'none',
      met: null,
      zeroTargetViolation: false,
      reason: null
    };
  }

  // Unconfigured dimension (no target set)
  if (dev.configured === false || dev.state === 'unconfigured') {
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'unconfigured',
      mode: dev.mode || resolveTargetMode(nutrient),
      configured: false,
      evaluable: false,
      actual: typeof dev.actual === 'number' && Number.isFinite(dev.actual) ? dev.actual : null,
      target: null,
      targetRange: null,
      signedDifference: null,
      unfavorableDeviation: 0,
      percentage: null,
      errorContribution: 0,
      direction: 'none',
      met: null,
      zeroTargetViolation: false,
      reason: null
    };
  }

  // Explicitly unevaluable / missing nutritional data
  if (dev.state === 'unevaluable') {
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'unknown',
      mode: dev.mode || resolveTargetMode(nutrient),
      configured: true,
      evaluable: false,
      actual: typeof dev.actual === 'number' && Number.isFinite(dev.actual) ? dev.actual : null,
      target: typeof dev.target === 'number' && Number.isFinite(dev.target) ? dev.target : null,
      targetRange: dev.targetRange || null,
      signedDifference: null,
      unfavorableDeviation: null,
      percentage: null,
      errorContribution: null,
      direction: 'unknown',
      met: null,
      zeroTargetViolation: false,
      reason: dev.reason || 'missing_intake'
    };
  }

  const mode = dev.mode || resolveTargetMode(nutrient);
  const actual = typeof dev.actual === 'number' && Number.isFinite(dev.actual) ? dev.actual : null;
  const target = typeof dev.target === 'number' && Number.isFinite(dev.target) ? dev.target : null;
  const targetRange = dev.targetRange || null;

  // Handle range target explicitly
  if (mode === TARGET_MODES.RANGE && targetRange && typeof actual === 'number') {
    const { min, max } = targetRange;
    if (min !== null && actual < min - ZERO_TARGET_EPS) {
      const shortfall = min - actual;
      const pct = min > 0 ? (shortfall / min) * 100 : null;
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target: null,
        targetRange,
        signedDifference: actual - min,
        unfavorableDeviation: shortfall,
        percentage: pct !== null ? -pct : null,
        errorContribution: pct !== null ? pct : Infinity,
        direction: 'below_range',
        met: false,
        zeroTargetViolation: min === 0,
        reason: min === 0 ? 'zero_target_violation' : null
      };
    }
    if (max !== null && actual > max + ZERO_TARGET_EPS) {
      const excess = actual - max;
      const pct = max > 0 ? (excess / max) * 100 : null;
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target: null,
        targetRange,
        signedDifference: actual - max,
        unfavorableDeviation: excess,
        percentage: pct !== null ? pct : null,
        errorContribution: pct !== null ? pct : Infinity,
        direction: 'above_range',
        met: false,
        zeroTargetViolation: max === 0,
        reason: max === 0 ? 'zero_target_violation' : null
      };
    }
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode,
      configured: true,
      evaluable: true,
      actual,
      target: null,
      targetRange,
      signedDifference: 0,
      unfavorableDeviation: 0,
      percentage: 0,
      errorContribution: 0,
      direction: 'within_range',
      met: true,
      zeroTargetViolation: false,
      reason: null
    };
  }

  // Handle minimum target (e.g., fiber, potassium, optional protein min)
  if (mode === TARGET_MODES.MIN) {
    if (actual !== null && target !== null) {
      const diff = actual - target;
      const shortfall = target - actual > ZERO_TARGET_EPS ? target - actual : 0;
      const pct = shortfall > 0
        ? (target > 0 ? (shortfall / target) * 100 : null)
        : 0;
      const direction = shortfall > 0 ? 'below_min' : (diff > ZERO_TARGET_EPS ? 'above_min' : 'at_min');
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target,
        targetRange: null,
        signedDifference: diff,
        unfavorableDeviation: shortfall,
        percentage: shortfall > 0 ? (pct !== null ? -pct : null) : 0,
        errorContribution: shortfall > 0 ? (pct !== null ? pct : 0) : 0,
        direction,
        met: shortfall === 0,
        zeroTargetViolation: false,
        reason: null
      };
    }
  }

  // Handle maximum target (e.g., sodium)
  if (mode === TARGET_MODES.MAX) {
    if (actual !== null && target !== null) {
      const diff = actual - target;
      const excess = actual - target > ZERO_TARGET_EPS ? actual - target : 0;
      if (excess > 0 && target === 0) {
        return {
          nutrient,
          label: meta.label,
          unit: meta.unit,
          decimals: meta.decimals,
          state: 'evaluable',
          mode,
          configured: true,
          evaluable: true,
          actual,
          target: 0,
          targetRange: null,
          signedDifference: diff,
          unfavorableDeviation: excess,
          percentage: null,
          errorContribution: Infinity,
          direction: 'above_max',
          met: false,
          zeroTargetViolation: true,
          reason: 'zero_target_violation'
        };
      }
      const pct = excess > 0
        ? (target > 0 ? (excess / target) * 100 : 0)
        : 0;
      const direction = excess > 0 ? 'above_max' : (diff < -ZERO_TARGET_EPS ? 'below_max' : 'at_max');
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target,
        targetRange: null,
        signedDifference: diff,
        unfavorableDeviation: excess,
        percentage: excess > 0 ? pct : 0,
        errorContribution: excess > 0 ? pct : 0,
        direction,
        met: excess === 0,
        zeroTargetViolation: false,
        reason: null
      };
    }
  }

  // Exact target (or minimal { absolute, percentage } deviation record from solver diagnostics)
  const signedDiff = (typeof dev.signedDifference === 'number' && Number.isFinite(dev.signedDifference))
    ? dev.signedDifference
    : (typeof dev.absolute === 'number' && Number.isFinite(dev.absolute) ? dev.absolute : null);

  if (actual !== null && target === 0) {
    const absDiff = Math.abs(actual);
    const violated = absDiff > ZERO_TARGET_EPS;
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode: TARGET_MODES.EXACT,
      configured: true,
      evaluable: true,
      actual,
      target: 0,
      targetRange: null,
      signedDifference: actual,
      unfavorableDeviation: violated ? absDiff : 0,
      percentage: violated ? null : 0,
      errorContribution: violated ? Infinity : 0,
      direction: violated ? 'above' : 'on_target',
      met: !violated,
      zeroTargetViolation: violated,
      reason: violated ? 'zero_target_violation' : null
    };
  }

  let pct = null;
  if (typeof dev.percentage === 'number' && Number.isFinite(dev.percentage)) {
    pct = dev.percentage;
  } else if (signedDiff !== null && target !== null && target > 0) {
    pct = (signedDiff / target) * 100;
  }

  // If a minimal directional record arrived without actual/target
  if (mode === TARGET_MODES.MIN && typeof pct === 'number') {
    const unfavorablePct = pct < 0 ? Math.abs(pct) : 0;
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode,
      configured: true,
      evaluable: true,
      actual,
      target,
      targetRange: null,
      signedDifference: signedDiff,
      unfavorableDeviation: (signedDiff !== null && signedDiff < 0) ? Math.abs(signedDiff) : 0,
      percentage: pct < 0 ? pct : 0,
      errorContribution: unfavorablePct,
      direction: pct < -ZERO_TARGET_EPS ? 'below_min' : 'above_min',
      met: unfavorablePct <= ZERO_TARGET_EPS,
      zeroTargetViolation: false,
      reason: null
    };
  }
  if (mode === TARGET_MODES.MAX && typeof pct === 'number') {
    const unfavorablePct = pct > 0 ? pct : 0;
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode,
      configured: true,
      evaluable: true,
      actual,
      target,
      targetRange: null,
      signedDifference: signedDiff,
      unfavorableDeviation: (signedDiff !== null && signedDiff > 0) ? signedDiff : 0,
      percentage: pct > 0 ? pct : 0,
      errorContribution: unfavorablePct,
      direction: pct > ZERO_TARGET_EPS ? 'above_max' : 'below_max',
      met: unfavorablePct <= ZERO_TARGET_EPS,
      zeroTargetViolation: false,
      reason: null
    };
  }

  const absDiff = signedDiff !== null ? Math.abs(signedDiff) : null;
  const errContrib = pct !== null ? Math.abs(pct) : 0;
  const direction = signedDiff === null
    ? 'none'
    : (signedDiff > ZERO_TARGET_EPS ? 'above' : (signedDiff < -ZERO_TARGET_EPS ? 'below' : 'on_target'));

  return {
    nutrient,
    label: meta.label,
    unit: meta.unit,
    decimals: meta.decimals,
    state: 'evaluable',
    mode: TARGET_MODES.EXACT,
    configured: true,
    evaluable: true,
    actual,
    target,
    targetRange: null,
    signedDifference: signedDiff,
    unfavorableDeviation: absDiff !== null ? absDiff : 0,
    percentage: pct,
    errorContribution: errContrib,
    direction,
    met: typeof dev.met === 'boolean' ? dev.met : (errContrib <= ZERO_TARGET_EPS),
    zeroTargetViolation: false,
    reason: null
  };
}

/**
 * Computes the complete seven-dimension nutritional error breakdown from a
 * solver result or deviations map.
 *
 * Aggregate error formula:
 *   E = sum_{i in configured & evaluable} (unfavorable_deviation_i / scale_i) * 100
 *
 * @param {object} resultOrDeviations - Solver result or combinedDeviations map.
 * @returns {object} Detailed error breakdown across all 7 canonical nutrients.
 */
export function calculateTotalErrorDetails(resultOrDeviations) {
  if (!resultOrDeviations || typeof resultOrDeviations !== 'object') {
    return {
      totalError: Infinity,
      perNutrient: {},
      configuredNutrients: [],
      evaluatedNutrients: [],
      unknownNutrients: [],
      unconfiguredNutrients: [],
      zeroTargetViolations: [],
      hasUnknown: false,
      formula: 'E = Σ (unfavorable deviation_i / scale_i) × 100%'
    };
  }

  const devs = resultOrDeviations.combinedDeviations
    || resultOrDeviations.deviations
    || resultOrDeviations;
  if (!devs || typeof devs !== 'object') {
    return {
      totalError: Infinity,
      perNutrient: {},
      configuredNutrients: [],
      evaluatedNutrients: [],
      unknownNutrients: [],
      unconfiguredNutrients: [],
      zeroTargetViolations: [],
      hasUnknown: false,
      formula: 'E = Σ (unfavorable deviation_i / scale_i) × 100%'
    };
  }

  const perNutrient = {};
  const configuredNutrients = [];
  const evaluatedNutrients = [];
  const unknownNutrients = [];
  const unconfiguredNutrients = [];
  const zeroTargetViolations = [];
  let sum = 0;
  let hasInf = false;

  for (const k of ALL_NUTRIENTS) {
    const term = computeNutrientErrorTerm(k, devs[k]);
    perNutrient[k] = term;
    if (term.state === 'unconfigured') {
      unconfiguredNutrients.push(k);
    } else if (term.state === 'unknown') {
      configuredNutrients.push(k);
      unknownNutrients.push(term);
    } else if (term.state === 'evaluable') {
      configuredNutrients.push(k);
      evaluatedNutrients.push(k);
      if (term.zeroTargetViolation || !Number.isFinite(term.errorContribution)) {
        zeroTargetViolations.push(term);
        hasInf = true;
      } else {
        sum += term.errorContribution;
      }
    }
  }

  return {
    totalError: hasInf ? Infinity : sum,
    perNutrient,
    configuredNutrients,
    evaluatedNutrients,
    unknownNutrients,
    unconfiguredNutrients,
    zeroTargetViolations,
    hasUnknown: unknownNutrients.length > 0,
    formula: 'E = Σ (unfavorable deviation_i / scale_i) × 100%'
  };
}

/**
 * Calculates the total seven-dimension nutritional error percentage from a
 * solver result. Sums unfavorable percentage deviations across all configured,
 * evaluable dimensions among calories, protein, carbs, fat, fiber, sodium,
 * and potassium.
 *
 * @param {object} result - Solver result containing combinedDeviations or deviations.
 * @returns {number} Full precision total error percentage (or Infinity on invalid / zero-target violation).
 */
export function calculateTotalError(result) {
  if (!result || typeof result !== 'object') return Infinity;
  const devs = result.combinedDeviations || result.deviations;
  if (!devs || typeof devs !== 'object') return Infinity;
  return calculateTotalErrorDetails(devs).totalError;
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

  // Parse optional additional nutrients WITHOUT coercing missing values to 0
  const nutrientsPerServing = { ...macroCheck.macros };
  const missingTargetNutrients = [];
  const targets = s?.targets || {};
  const targetModes = s?.targetModes || {};
  for (const k of ADDITIONAL_NUTRIENTS) {
    const parsed = parseOptionalNutrient(ingredient[k]);
    nutrientsPerServing[k] = parsed;
    const tCfg = normalizeTargetConfig(k, targets[k], targetModes);
    if (tCfg.configured && tCfg.valid && parsed === null) {
      missingTargetNutrients.push(k);
    }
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
  for (const m of PRIMARY_MACROS) {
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
    macroCheck: {
      ...macroCheck,
      nutrients: nutrientsPerServing
    },
    missingTargetNutrients,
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

/**
 * Derives a tight, mathematically valid upper bound on s_target from upper-bounded
 * nutrient constraints and the total_error threshold when no explicit serving cap exists.
 * Returns Infinity if no upper-bounded nutrient has a positive coefficient (truly unbounded).
 */
function deriveTightTargetUpperBound(built, macroCheck, lpThreshold) {
  const errorTerms = built.errorTermsByNutrient || {};
  const nutrients = macroCheck.nutrients || macroCheck.macros || {};
  const tolFraction = (typeof lpThreshold === 'number' && Number.isFinite(lpThreshold) && lpThreshold >= 0)
    ? lpThreshold / 100
    : Infinity;
  if (!Number.isFinite(tolFraction)) return Infinity;

  let tightest = Infinity;
  for (const k of ALL_NUTRIENTS) {
    const term = errorTerms[k];
    const coeff = nutrients[k];
    if (!term || !term.evaluable || typeof coeff !== 'number' || !Number.isFinite(coeff) || coeff <= 0) continue;

    if (term.mode === TARGET_MODES.EXACT && typeof term.target === 'number') {
      const rem = Math.max(0, term.remainingTarget ?? term.target);
      const bound = (rem + term.target * tolFraction) / coeff;
      if (Number.isFinite(bound) && bound < tightest) tightest = bound;
    } else if (term.mode === TARGET_MODES.MAX && typeof term.target === 'number') {
      const rem = Math.max(0, term.remainingUpper ?? term.target);
      const bound = (rem + term.target * tolFraction) / coeff;
      if (Number.isFinite(bound) && bound < tightest) tightest = bound;
    } else if (term.mode === TARGET_MODES.RANGE && term.targetRange && typeof term.targetRange.max === 'number') {
      const maxT = term.targetRange.max;
      const upperC = built.model.constraints?.[term.upperConstraint];
      const rem = Math.max(0, upperC?.max ?? maxT);
      const bound = (rem + maxT * tolFraction) / coeff;
      if (Number.isFinite(bound) && bound < tightest) tightest = bound;
    }
  }
  return tightest;
}

/**
 * Attaches the queried ingredient variable s_target to a built MILP model across
 * all seven canonical nutrients. Missing additional nutrients on s_target are NEVER
 * coerced to 0; instead those dimensions are explicitly omitted from total_error
 * and flagged as unknown in `built.targetMissingNutrients`.
 */
function attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
  maximize = true,
  fixedServings = null,
  lpThreshold = null
} = {}) {
  const { model } = built;
  const errorTerms = built.errorTermsByNutrient || {};
  const nutrients = macroCheck.nutrients || macroCheck.macros || {};

  if (maximize) {
    model.optimize = 'maxQObj';
    model.opType = 'max';
    model.options = { ...model.options, timeout: 3000, tolerance: 0 };
  }

  const sVar = maximize ? { maxQObj: 1 } : { cost: 0 };
  const targetMissingNutrients = [];

  for (const m of PRIMARY_MACROS) {
    sVar[`daily_${m}`] = macroCheck.macros[m];
  }

  // Attach ALL 7 canonical nutrient error constraints
  const enforceZeroTarget = fixedServings === null || fixedServings > PRECISION.NUMERICAL_ZERO_EPS;
  for (const k of ALL_NUTRIENTS) {
    const term = errorTerms[k];
    if (!term || !term.evaluable || !Array.isArray(term.constraintNames) || term.constraintNames.length === 0) {
      continue;
    }
    const val = nutrients[k];
    if (val === null || val === undefined || !Number.isFinite(val)) {
      // Missing nutrient on s_target: NEVER treat as 0 when s_target can be positive!
      if (enforceZeroTarget) {
        targetMissingNutrients.push(k);
        term.targetMissing = true;
        // Remove total_error linkage so an unmeasured target ingredient cannot silently satisfy a boundary
        for (const vName of [term.errPlusVar, term.errMinusVar]) {
          if (vName && model.variables[vName] && 'total_error' in model.variables[vName]) {
            delete model.variables[vName]['total_error'];
          }
        }
        // Relax error constraints for this unknown dimension so other foods aren't falsely bound against 0
        for (const cName of term.constraintNames) {
          if (cName !== `daily_${k}` && model.constraints[cName]) {
            delete model.constraints[cName];
          }
        }
      }
      continue;
    }
    for (const cName of term.constraintNames) {
      if (cName !== `daily_${k}`) {
        sVar[cName] = val;
      }
    }
  }

  built.targetMissingNutrients = targetMissingNutrients;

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

    const minHardInfo = computeMinHardServings(ingredient);
    const effectiveMinS = minHardInfo.enforced
      ? Math.max(bounds.minServings, minHardInfo.minServings)
      : bounds.minServings;
    if (effectiveMinS > 0) {
      const derivedUpper = Number.isFinite(bounds.upperServings)
        ? bounds.upperServings
        : deriveTightTargetUpperBound(built, macroCheck, lpThreshold);
      if (Number.isFinite(derivedUpper)) {
        const tightM = Math.max(derivedUpper, effectiveMinS) * (Number.isFinite(bounds.upperServings) ? 1 : 1.0001);
        model.constraints['target_link_max'] = { max: 0 };
        model.constraints['target_link_min'] = { min: 0 };
        sVar['target_link_max'] = 1;
        sVar['target_link_min'] = 1;
        model.binaries = model.binaries || {};
        model.binaries['z_target'] = 1;
        model.variables['z_target'] = {
          ...(maximize ? { maxQObj: 0 } : { cost: 0 }),
          target_link_max: -tightM,
          target_link_min: -effectiveMinS
        };
      }
      // If derivedUpper is not finite (e.g. zero-macro water with no bounds),
      // omit arbitrary Big-M so maximize detects true unboundedness honestly.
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
  fixedServings = null,
  includeSevenDimErrorModel = true
} = {}) {
  const built = buildDietMilpModel(s, {
    excludeUnrecordedIngredientId: null,
    includeTotalErrorConstraint: lpThreshold,
    includeSevenDimErrorModel,
    timeout: 3000,
    tolerance: 0
  });
  const { model, ingredients } = built;
  const targetIdx = ingredients.findIndex(ing => String(ing.id).toUpperCase() === String(ingredient.id).toUpperCase());
  if (targetIdx === -1) return { built, targetVarNames: [] };

  const targetVarNames = [];
  const targetVar = `x_${targetIdx}`;
  if (model.variables[targetVar] && !model.constraints[`fix_${targetIdx}`]) targetVarNames.push(targetVar);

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

/**
 * Combines the remaining-diet solver result with the fixed s_target intake
 * across all seven canonical nutrients without double-counting or coercing
 * missing nutritional values to 0.
 */
function buildCombinedResultWithTarget(rawResult, built, ingredient, macroCheck, meta, sVal, s) {
  if (!rawResult || typeof sVal !== 'number' || !Number.isFinite(sVal) || sVal <= PRECISION.NUMERICAL_ZERO_EPS) {
    return rawResult;
  }

  const nutrients = macroCheck.nutrients || macroCheck.macros || {};
  const targets = built.targets || s?.targets || {};
  const targetModes = built.targetModes || s?.targetModes || {};

  const combinedTotals = { ...rawResult.combinedTotals };
  const combinedDeviations = { ...rawResult.combinedDeviations };

  for (const k of ALL_NUTRIENTS) {
    const baseVal = rawResult.combinedTotals?.[k];
    const baseUnknown = Boolean(rawResult.combinedTotals?.[`${k}Unknown`]);
    const targetVal = nutrients[k];
    const targetIsMissing = targetVal === null || targetVal === undefined || !Number.isFinite(targetVal);

    let nextTotal;
    let nextUnknown;
    if (targetIsMissing) {
      nextTotal = (typeof baseVal === 'number' && Number.isFinite(baseVal)) ? baseVal : null;
      nextUnknown = true;
    } else {
      const add = targetVal * sVal;
      nextTotal = ((typeof baseVal === 'number' && Number.isFinite(baseVal)) ? baseVal : 0) + add;
      nextUnknown = baseUnknown;
    }

    combinedTotals[k] = nextTotal;
    combinedTotals[`${k}Unknown`] = nextUnknown;

    // Re-evaluate deviation canonically against configured targets and targetModes
    const cfg = normalizeTargetConfig(k, targets[k], targetModes);
    if (!cfg.configured) {
      combinedDeviations[k] = {
        nutrient: k,
        state: 'unconfigured',
        mode: cfg.mode,
        configured: false,
        evaluable: false,
        actual: nextTotal,
        isPartial: Boolean(nextUnknown && typeof nextTotal === 'number'),
        target: null,
        targetRange: null,
        deviationType: null,
        absolute: null,
        signedDifference: null,
        percentage: null,
        met: null,
        status: 'unconfigured',
        statusLabel: '',
        reason: null
      };
    } else if (!cfg.valid) {
      combinedDeviations[k] = {
        nutrient: k,
        state: 'unevaluable',
        mode: cfg.mode,
        configured: true,
        evaluable: false,
        actual: nextTotal,
        isPartial: Boolean(nextUnknown && typeof nextTotal === 'number'),
        target: cfg.value,
        targetRange: cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null,
        deviationType: null,
        absolute: null,
        signedDifference: null,
        percentage: null,
        met: null,
        status: 'unevaluable',
        statusLabel: 'Invalid target',
        reason: 'invalid_target'
      };
    } else if (nextUnknown || typeof nextTotal !== 'number' || !Number.isFinite(nextTotal)) {
      combinedDeviations[k] = {
        nutrient: k,
        state: 'unevaluable',
        mode: cfg.mode,
        configured: true,
        evaluable: false,
        actual: nextTotal,
        isPartial: Boolean(nextUnknown && typeof nextTotal === 'number'),
        target: cfg.value,
        targetRange: cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null,
        deviationType: null,
        absolute: null,
        signedDifference: null,
        percentage: null,
        met: null,
        status: 'unevaluable',
        statusLabel: typeof nextTotal === 'number' ? 'Insufficient data' : 'Data unavailable',
        reason: typeof nextTotal === 'number' ? 'incomplete_intake' : 'missing_intake'
      };
    } else {
      const targetRange = cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null;
      if (cfg.mode === TARGET_MODES.RANGE) {
        if (cfg.min !== null && nextTotal < cfg.min - ZERO_TARGET_EPS) {
          const shortfall = cfg.min - nextTotal;
          combinedDeviations[k] = {
            nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
            actual: nextTotal, isPartial: false, target: null, targetRange,
            deviationType: 'shortfall', absolute: shortfall, signedDifference: nextTotal - cfg.min,
            percentage: cfg.min > 0 ? (shortfall / cfg.min) * 100 : null,
            met: false, status: 'shortfall', statusLabel: 'Below range', reason: null
          };
        } else if (cfg.max !== null && nextTotal > cfg.max + ZERO_TARGET_EPS) {
          const excess = nextTotal - cfg.max;
          combinedDeviations[k] = {
            nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
            actual: nextTotal, isPartial: false, target: null, targetRange,
            deviationType: 'excess', absolute: excess, signedDifference: nextTotal - cfg.max,
            percentage: cfg.max > 0 ? (excess / cfg.max) * 100 : null,
            met: false, status: 'excess', statusLabel: 'Above range', reason: null
          };
        } else {
          combinedDeviations[k] = {
            nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
            actual: nextTotal, isPartial: false, target: null, targetRange,
            deviationType: 'range', absolute: 0, signedDifference: 0, percentage: 0,
            met: true, status: 'met', statusLabel: 'Within range', reason: null
          };
        }
      } else if (cfg.mode === TARGET_MODES.MIN) {
        const shortfall = Math.max(0, cfg.value - nextTotal);
        const cleanShortfall = shortfall <= ZERO_TARGET_EPS ? 0 : shortfall;
        combinedDeviations[k] = {
          nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
          actual: nextTotal, isPartial: false, target: cfg.value, targetRange: null,
          deviationType: 'shortfall', absolute: cleanShortfall, signedDifference: nextTotal - cfg.value,
          percentage: cfg.value > 0 ? (cleanShortfall / cfg.value) * 100 : null,
          met: cleanShortfall === 0, status: cleanShortfall === 0 ? 'met' : 'shortfall',
          statusLabel: cleanShortfall === 0 ? 'Met' : 'Shortfall', reason: null
        };
      } else if (cfg.mode === TARGET_MODES.MAX) {
        const excess = Math.max(0, nextTotal - cfg.value);
        const cleanExcess = excess <= ZERO_TARGET_EPS ? 0 : excess;
        combinedDeviations[k] = {
          nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
          actual: nextTotal, isPartial: false, target: cfg.value, targetRange: null,
          deviationType: 'excess', absolute: cleanExcess, signedDifference: nextTotal - cfg.value,
          percentage: cfg.value > 0 ? (cleanExcess / cfg.value) * 100 : null,
          met: cleanExcess === 0, status: cleanExcess === 0 ? 'met' : 'excess',
          statusLabel: cleanExcess === 0 ? 'Met' : 'Excess', reason: null
        };
      } else {
        const diff = nextTotal - cfg.value;
        const tol = k === 'calories' ? 1 : 0.05;
        const met = Math.abs(diff) < tol;
        combinedDeviations[k] = {
          nutrient: k, state: 'evaluable', mode: TARGET_MODES.EXACT, configured: true, evaluable: true,
          actual: nextTotal, isPartial: false, target: cfg.value, targetRange: null,
          deviationType: 'signed', absolute: diff, signedDifference: diff,
          percentage: cfg.value > 0 ? (diff / cfg.value) * 100 : null,
          met, status: met ? 'met' : (diff > 0 ? 'above' : 'below'),
          statusLabel: met ? 'Met' : (diff > 0 ? 'Above target' : 'Below target'), reason: null
        };
      }
    }
  }

  return {
    ...rawResult,
    targetIngredientAllocation: {
      id: ingredient.id,
      name: ingredient.name,
      servings: sVal,
      quantity: meta.mode === 'discrete' ? sVal : sVal * meta.servingSize,
      unit: meta.unit
    },
    combinedTotals,
    combinedDeviations
  };
}

/**
 * Minimizes aggregate seven-dimension unfavorable percentage error across all
 * configured, evaluable nutrients (optionally at a strictly fixed serving count).
 * Never alters fixedServings to lower nutritional error.
 */
function runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
  fixedServings = null,
  fallbackMealMode = false
} = {}) {
  const built = fallbackMealMode
    ? buildFallbackMealModeModel(baseState, ingredient, meta, bounds, null, {
      maximize: false,
      fixedServings,
      includeSevenDimErrorModel: true
    }).built
    : buildDietMilpModel(baseState, {
      excludeUnrecordedIngredientId: ingredient.id,
      includeTotalErrorConstraint: null,
      includeSevenDimErrorModel: true,
      timeout: 3000,
      tolerance: 0
    });

  if (!fallbackMealMode) {
    attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
      maximize: false,
      fixedServings
    });
  }

  const { model } = built;
  const errorTerms = built.errorTermsByNutrient || {};
  model.optimize = 'minErrObj';
  model.opType = 'min';

  // Ensure every variable has an explicit numeric minErrObj default
  Object.values(model.variables).forEach(vObj => {
    if (vObj && typeof vObj === 'object') {
      vObj.minErrObj = 0;
    }
  });

  // Attach exact 7-dimension unfavorable percentage-deviation objective coefficients
  for (const k of ALL_NUTRIENTS) {
    const term = errorTerms[k];
    if (!term || !term.evaluable || term.targetMissing || term.zeroTargetSatisfied) continue;
    if (term.errPlusVar && model.variables[term.errPlusVar] && typeof term.coeffPlus === 'number' && term.coeffPlus > 0) {
      model.variables[term.errPlusVar].minErrObj = term.coeffPlus;
    }
    if (term.errMinusVar && model.variables[term.errMinusVar] && typeof term.coeffMinus === 'number' && term.coeffMinus > 0) {
      model.variables[term.errMinusVar].minErrObj = term.coeffMinus;
    }
  }

  const exec = executeMilpSolve(model);
  if (!exec.ok) {
    return {
      feasible: false,
      status: exec.status,
      solverStatus: exec.solverStatus ?? null,
      certification: exec.certification ?? CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      terminationReason: exec.terminationReason ?? null,
      isOptimal: false,
      totalError: Infinity,
      result: null,
      deviations: null,
      dataNotices: built.errorModelMeta?.notices || []
    };
  }

  const rawResult = extractResults(exec.raw, built);
  const sVal = !fallbackMealMode && typeof exec.raw.s_target === 'number' ? exec.raw.s_target : 0;
  const fullResult = (!fallbackMealMode && sVal > 0)
    ? buildCombinedResultWithTarget(rawResult, built, ingredient, macroCheck, meta, sVal, baseState)
    : rawResult;

  const details = calculateTotalErrorDetails(fullResult.combinedDeviations);
  const dataNotices = [
    ...(built.errorModelMeta?.notices || [])
  ];
  if (Array.isArray(built.targetMissingNutrients) && built.targetMissingNutrients.length > 0) {
    dataNotices.push(`${ingredient.name} lacks ${built.targetMissingNutrients.join(', ')} data; excluded from error sum rather than treated as 0.`);
  }

  return {
    feasible: true,
    status: exec.status,
    solverStatus: exec.solverStatus ?? null,
    certification: exec.certification ?? null,
    terminationReason: exec.terminationReason ?? null,
    isOptimal: exec.isOptimal !== false,
    isProvenOptimal: exec.isProvenOptimal !== false,
    totalError: details.totalError,
    errorDetails: details,
    deviations: fullResult.combinedDeviations,
    totals: fullResult.combinedTotals,
    result: fullResult,
    raw: exec.raw,
    dataNotices
  };
}

/**
 * Evaluates a candidate quantity by minimizing 7D error at that fixed quantity
 * and verifying the exact combined 7D error against verifiedLimit.
 */
function evaluateCandidateQuantity(qtyInUnit, {
  baseState,
  ingredient,
  macroCheck,
  meta,
  bounds,
  verifiedLimit,
  fallbackMealMode
}) {
  const servings = meta.mode === 'discrete' ? qtyInUnit : (qtyInUnit / meta.servingSize);
  const diag = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
    fixedServings: servings,
    fallbackMealMode
  });

  if (!diag.feasible || !diag.result) {
    return {
      verified: false,
      feasible: false,
      totalError: Infinity,
      diag,
      solverStatus: diag.solverStatus ?? null,
      certification: diag.certification ?? null,
      terminationReason: diag.terminationReason ?? null,
      isOptimal: false
    };
  }

  const totalError = diag.totalError;
  if (Number.isFinite(totalError) && totalError <= verifiedLimit) {
    return {
      verified: true,
      feasible: true,
      totalError,
      result: diag.result,
      raw: diag.raw,
      diag,
      isOptimal: diag.isOptimal !== false,
      isProvenOptimal: diag.isProvenOptimal !== false,
      solverStatus: diag.solverStatus ?? null,
      certification: diag.certification ?? null,
      terminationReason: diag.terminationReason ?? null
    };
  }

  return {
    verified: false,
    feasible: true,
    totalError,
    result: diag.result,
    diag,
    isOptimal: diag.isOptimal !== false,
    solverStatus: diag.solverStatus ?? null,
    certification: diag.certification ?? null,
    terminationReason: diag.terminationReason ?? null
  };
}

/**
 * Returns structured error contributors across all 7 canonical nutrients,
 * sorted strictly descending by their actual contribution to aggregate error E.
 * Never includes a nutrient that is satisfying its directional constraint.
 *
 * @param {object} deviations - combinedDeviations or deviations map.
 * @returns {Array<object>} Sorted contributor descriptors.
 */
export function getNutrientContributors(deviations) {
  if (!deviations || typeof deviations !== 'object') return [];
  const details = calculateTotalErrorDetails(deviations);
  const totalErr = details.totalError;
  const list = [];

  for (const k of ALL_NUTRIENTS) {
    const term = details.perNutrient[k];
    if (!term || term.state !== 'evaluable') continue;
    if (term.zeroTargetViolation) {
      list.push({
        ...term,
        shareOfTotalError: null
      });
      continue;
    }
    if (term.errorContribution > CONTRIBUTOR_MIN_PCT) {
      list.push({
        ...term,
        shareOfTotalError: (Number.isFinite(totalErr) && totalErr > 0)
          ? (term.errorContribution / totalErr) * 100
          : null
      });
    }
  }

  list.sort((a, b) => {
    if (a.zeroTargetViolation !== b.zeroTargetViolation) return a.zeroTargetViolation ? -1 : 1;
    if (b.errorContribution !== a.errorContribution) return b.errorContribution - a.errorContribution;
    return ALL_NUTRIENTS.indexOf(a.nutrient) - ALL_NUTRIENTS.indexOf(b.nutrient);
  });

  return list;
}

/**
 * Formats all unfavorable nutritional error contributors across all 7 dimensions,
 * sorted by actual contribution to aggregate error.
 * Satisfied directional bounds (e.g. fiber >= min, sodium <= max) are omitted.
 *
 * @param {object} deviations - combinedDeviations or deviations map.
 * @returns {string[]} Formatted contributor labels.
 */
export function formatNutrientContributors(deviations) {
  return getNutrientContributors(deviations).map(item => {
    if (item.zeroTargetViolation) {
      const boundLabel = item.mode === TARGET_MODES.MAX ? 'max 0' : 'target 0';
      return `${item.label} (exceeds ${boundLabel}${item.unit ? ` ${item.unit}` : ''})`;
    }
    const pctVal = item.percentage !== null ? item.percentage : item.errorContribution;
    if (item.mode === TARGET_MODES.MIN || item.direction === 'below_range') {
      return `${item.label} (${formatPercent(pctVal, 2, true)} below min)`;
    }
    if (item.mode === TARGET_MODES.MAX || item.direction === 'above_range') {
      return `${item.label} (${formatPercent(pctVal, 2, true)} above max)`;
    }
    return `${item.label} (${formatPercent(pctVal, 2, true)})`;
  });
}

function buildSevenDimensionBreakdown(baselineTotals, baselineDevs, projectedTotals, projectedDevs) {
  const projDetails = calculateTotalErrorDetails(projectedDevs);
  const baseDetails = baselineDevs ? calculateTotalErrorDetails(baselineDevs) : null;
  const totalErr = projDetails.totalError;

  return ALL_NUTRIENTS.map(k => {
    const pTerm = projDetails.perNutrient[k];
    const bTerm = baseDetails ? baseDetails.perNutrient[k] : null;
    const current = (baselineTotals && typeof baselineTotals[k] === 'number' && Number.isFinite(baselineTotals[k]))
      ? baselineTotals[k]
      : null;
    const projected = (projectedTotals && typeof projectedTotals[k] === 'number' && Number.isFinite(projectedTotals[k]))
      ? projectedTotals[k]
      : pTerm.actual;

    let change = 'unchanged';
    let changeDelta = 0;

    if (pTerm.state === 'unconfigured') {
      change = 'unconfigured';
      changeDelta = null;
    } else if (pTerm.state === 'unknown' || !bTerm || bTerm.state === 'unknown') {
      change = 'unknown';
      changeDelta = null;
    } else if (Number.isFinite(pTerm.errorContribution) && Number.isFinite(bTerm.errorContribution)) {
      changeDelta = pTerm.errorContribution - bTerm.errorContribution;
      if (changeDelta < -CONTRIBUTOR_MIN_PCT) {
        change = 'improved';
      } else if (changeDelta > CONTRIBUTOR_MIN_PCT) {
        change = 'worsened';
      } else {
        change = 'unchanged';
      }
    } else if (pTerm.zeroTargetViolation && !bTerm.zeroTargetViolation) {
      change = 'worsened';
      changeDelta = Infinity;
    } else if (!pTerm.zeroTargetViolation && bTerm.zeroTargetViolation) {
      change = 'improved';
      changeDelta = -Infinity;
    } else {
      change = 'unchanged';
      changeDelta = 0;
    }

    const shareOfTotalError = (
      pTerm.state === 'evaluable' &&
      Number.isFinite(pTerm.errorContribution) &&
      Number.isFinite(totalErr) &&
      totalErr > 0
    )
      ? (pTerm.errorContribution / totalErr) * 100
      : null;

    return {
      nutrient: k,
      label: pTerm.label,
      unit: pTerm.unit,
      decimals: pTerm.decimals,
      mode: pTerm.mode,
      state: pTerm.state,
      configured: pTerm.configured,
      evaluable: pTerm.evaluable,
      current,
      currentUnknown: Boolean(baselineTotals?.[`${k}Unknown`]),
      target: pTerm.target,
      targetRange: pTerm.targetRange,
      projected,
      projectedUnknown: Boolean(projectedTotals?.[`${k}Unknown`]),
      deviation: pTerm.unfavorableDeviation,
      signedDifference: pTerm.signedDifference,
      percentage: pTerm.percentage,
      errorContribution: pTerm.errorContribution,
      shareOfTotalError,
      baselineDeviation: bTerm ? bTerm.unfavorableDeviation : null,
      baselineErrorContribution: bTerm ? bTerm.errorContribution : null,
      direction: pTerm.direction,
      met: pTerm.met,
      zeroTargetViolation: pTerm.zeroTargetViolation,
      change,
      changeDelta,
      reason: pTerm.reason
    };
  });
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
  fallbackMealMode,
  isOptimal,
  dataNotices
}) {
  const limits = [];
  let limitingReason = 'NUTRITIONAL_ERROR';
  const eps = 1e-3;

  if (Number.isFinite(bounds.availCap)) {
    const hitAvail = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.availCap && verifiedServings <= bounds.availCap)
      : Math.abs(verifiedServings - bounds.availCap) <= eps;
    if (hitAvail && bounds.availCapLabel) {
      limits.push(bounds.availCapLabel);
      limitingReason = bounds.availCap <= 0 ? 'ZERO_UPPER_BOUND' : 'AVAILABILITY_CAP';
    }
  }

  if (Number.isFinite(bounds.servingBoundCap)) {
    const hitBound = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.servingBoundCap && verifiedServings <= bounds.servingBoundCap)
      : Math.abs(verifiedServings - bounds.servingBoundCap) <= eps;
    if (hitBound && bounds.servingBoundLabel) {
      limits.push(bounds.servingBoundLabel);
      if (limitingReason === 'NUTRITIONAL_ERROR') limitingReason = 'SERVING_BOUND';
    }
  }

  if (Number.isFinite(bounds.userMaxServings)) {
    const hitUserCap = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.userMaxServings && verifiedServings <= bounds.userMaxServings)
      : Math.abs(verifiedServings - bounds.userMaxServings) <= eps;
    if (hitUserCap && bounds.userCapLabel) {
      limits.push(bounds.userCapLabel);
      if (limitingReason === 'NUTRITIONAL_ERROR') limitingReason = 'USER_MAX_LIMIT';
    }
  }

  const atExplicitCap = limits.length > 0;
  const actualDetails = calculateTotalErrorDetails(verifiedResult.combinedDeviations);
  const actualErr = actualDetails.totalError;
  const contributors = formatNutrientContributors(verifiedResult.combinedDeviations);

  if (!atExplicitCap) {
    if (meta.mode === 'discrete') {
      const nextServings = verifiedServings + 1;
      const probe = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
        fixedServings: nextServings,
        fallbackMealMode
      });
      if (!probe.feasible) {
        limits.push(`Next whole serving (${nextServings}) is structurally infeasible under remaining diet bounds.`);
        limitingReason = 'STRUCTURAL_INFEASIBILITY';
      } else if (probe.totalError > threshold + ERROR_TOLERANCE_EPS) {
        const probeContrib = formatNutrientContributors(probe.deviations);
        const detail = probeContrib.length > 0 ? `: ${probeContrib.join(', ')}` : '';
        const errText = Number.isFinite(probe.totalError) ? `${probe.totalError.toFixed(2)}%` : '∞ (zero-target violation)';
        limits.push(`Next whole serving (${nextServings}) reaches ${errText} error > ${threshold.toFixed(2)}% threshold${detail}`);
        limitingReason = 'NUTRITIONAL_ERROR';
      } else if (isOptimal === false) {
        limitingReason = 'UNPROVEN_OPTIMALITY';
      }
    } else if (threshold - actualErr <= 0.1) {
      const detail = contributors.length > 0 ? `: ${contributors.join(', ')}` : '';
      limits.push(`Maximum total error threshold (${threshold.toFixed(2)}%)${detail}`);
      limitingReason = 'NUTRITIONAL_ERROR';
    } else {
      const probeStep = Math.max(0.5, meta.servingSize * 0.1);
      const probeServings = verifiedServings + (probeStep / meta.servingSize);
      const probe = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
        fixedServings: probeServings,
        fallbackMealMode
      });
      if (!probe.feasible) {
        limits.push('Remaining diet ingredient bounds or meal constraints prevent further compensation.');
        limitingReason = 'STRUCTURAL_INFEASIBILITY';
      } else if (probe.totalError > threshold + ERROR_TOLERANCE_EPS) {
        const probeContrib = formatNutrientContributors(probe.deviations);
        const detail = probeContrib.length > 0 ? `: ${probeContrib.join(', ')}` : '';
        limits.push(`Maximum total error threshold (${threshold.toFixed(2)}%)${detail}`);
        limitingReason = 'NUTRITIONAL_ERROR';
      } else if (isOptimal === false) {
        limitingReason = 'UNPROVEN_OPTIMALITY';
      }
    }
  } else if (contributors.length > 0 && threshold - actualErr <= 0.1) {
    limits.push(`Total error near threshold (${actualErr.toFixed(2)}% / ${threshold.toFixed(2)}%): ${contributors.join(', ')}`);
  }

  // Explicitly surface any unknown configured nutrients
  for (const unk of actualDetails.unknownNutrients) {
    const label = NUTRIENT_META[unk.nutrient]?.label || unk.nutrient;
    limits.push(`${label} target configured, but intake data is unknown/incomplete (${unk.reason || 'missing_intake'}).`);
  }

  if (Array.isArray(dataNotices)) {
    for (const notice of dataNotices) {
      if (!limits.includes(notice)) limits.push(notice);
    }
  }

  if (isOptimal === false) {
    limits.push('Solver terminated before proving optimality; reported maximum may be below the true feasible limit.');
  }

  if (limits.length === 0 && contributors.length > 0) {
    limits.push(`Active unfavorable deviations: ${contributors.join(', ')}`);
  }

  return { limits, limitingReason };
}

/**
 * Evaluates representative consumption quantities (0, interior samples, and q*)
 * to expose the tradeoff between consumption quantity and 7D aggregate error.
 */
function buildTradeoffDiagnostics({
  baseState,
  ingredient,
  macroCheck,
  meta,
  bounds,
  verifiedQty,
  verifiedServings,
  verifiedMinError,
  verifiedIsOptimal,
  baselineDiag,
  fallbackMealMode
}) {
  const points = [];
  const addPoint = (qty, diag, label) => {
    const serv = meta.mode === 'discrete' ? qty : qty / meta.servingSize;
    points.push({
      quantity: qty,
      servings: serv,
      unit: meta.unit,
      feasible: Boolean(diag?.feasible),
      totalError: diag?.feasible ? diag.totalError : Infinity,
      isOptimal: Boolean(diag?.isOptimal),
      certification: diag?.certification ?? null,
      label
    });
  };

  addPoint(0, baselineDiag, 'Baseline (0)');

  // Sample up to 3 unique interior points between 0 and verifiedQty
  const interiorQtys = [];
  if (verifiedQty > 0) {
    if (meta.mode === 'discrete') {
      if (verifiedServings > 1) {
        const candidates = [
          Math.floor(verifiedServings * 0.25),
          Math.floor(verifiedServings * 0.5),
          Math.floor(verifiedServings * 0.75)
        ];
        for (const c of candidates) {
          if (c > 0 && c < verifiedServings && !interiorQtys.includes(c)) {
            if (bounds.minServings > 0 && c < bounds.minServings) continue;
            interiorQtys.push(c);
          }
        }
      }
    } else {
      for (const frac of [0.25, 0.5, 0.75]) {
        const q = Math.round(verifiedQty * frac * 10) / 10;
        const serv = q / meta.servingSize;
        if (q > 0 && q < verifiedQty - 0.05 && !interiorQtys.includes(q)) {
          if (bounds.minServings > 0 && serv < bounds.minServings - 1e-7) continue;
          interiorQtys.push(q);
        }
      }
    }
  }

  for (const q of interiorQtys) {
    const serv = meta.mode === 'discrete' ? q : q / meta.servingSize;
    const d = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
      fixedServings: serv,
      fallbackMealMode
    });
    addPoint(q, d, `${formatQuantity(q)} ${meta.unit}`);
  }

  if (verifiedQty > 0) {
    points.push({
      quantity: verifiedQty,
      servings: verifiedServings,
      unit: meta.unit,
      feasible: true,
      totalError: verifiedMinError,
      isOptimal: verifiedIsOptimal,
      certification: null,
      label: `Maximum (${formatQuantity(verifiedQty)} ${meta.unit})`
    });
  }

  // Determine recommended quantity: lowest feasible 7D error, ties broken in favor of larger consumption
  let bestPoint = points.find(p => p.feasible && Number.isFinite(p.totalError)) || null;
  for (const p of points) {
    if (!p.feasible || !Number.isFinite(p.totalError)) continue;
    if (!bestPoint) {
      bestPoint = p;
      continue;
    }
    if (p.totalError < bestPoint.totalError - TRADEOFF_TIE_EPS) {
      bestPoint = p;
    } else if (Math.abs(p.totalError - bestPoint.totalError) <= TRADEOFF_TIE_EPS && p.quantity > bestPoint.quantity) {
      bestPoint = p;
    }
  }

  return {
    tradeoffPoints: points,
    recommendedQuantity: bestPoint ? bestPoint.quantity : verifiedQty,
    recommendedError: bestPoint ? bestPoint.totalError : verifiedMinError,
    maxProducesMinError: Boolean(bestPoint && Math.abs(bestPoint.quantity - verifiedQty) <= 1e-6)
  };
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

  const dietFeasible = Boolean(diag.feasible);
  const totalError = dietFeasible ? diag.totalError : Infinity;
  const deviations = dietFeasible ? diag.deviations : null;
  const effLimit = Math.max(verifiedLimit, threshold + ERROR_TOLERANCE_EPS);
  const withinThreshold = dietFeasible && Number.isFinite(totalError) && totalError <= effLimit;
  const compatible = dietFeasible && withinThreshold && withinBounds;

  const qtyText = meta.mode === 'discrete'
    ? `${formatQuantity(requestedQuantity)} ${Math.abs(requestedQuantity - 1) < 1e-6 ? 'serving' : 'servings'}`
    : `${formatQuantity(requestedQuantity)} ${meta.unit}`;

  let message;
  if (compatible) {
    message = `The requested amount of ${qtyText} is within the ${threshold.toFixed(2)}% error limit (total error: ${totalError.toFixed(2)}%).`;
  } else if (!withinBounds && withinThreshold) {
    message = `The requested amount of ${qtyText} violates consumption limits: ${boundViolations[0]}`;
  } else if (!dietFeasible) {
    message = `The requested amount of ${qtyText} is structurally infeasible under current constraints.`;
  } else if (!Number.isFinite(totalError)) {
    message = `The requested amount of ${qtyText} violates a zero-target nutritional boundary.`;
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
    contributors: deviations ? formatNutrientContributors(deviations) : [],
    status: compatible ? 'SAFE' : (dietFeasible && withinBounds ? 'EXCEEDS_THRESHOLD' : (dietFeasible ? 'EXCEEDS_BOUNDS' : 'INFEASIBLE')),
    message
  };
}

/**
 * Unified ingredient consumption optimizer and safety validator across all
 * seven canonical nutritional dimensions (calories, protein, carbs, fat,
 * fiber, sodium, potassium).
 *
 * @param {string} foodId - Ingredient ID
 * @param {object} [options] - { threshold?, maxQuantity?, checkQuantity?, unit?, respectBounds? }
 * @param {object} [customState] - Application state (defaults to global state)
 * @returns {object} Comprehensive 3-stage optimization, breakdown, and diagnostic result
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
    missingTargetNutrients,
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
  const verifiedLimit = threshold === 0 ? 1e-6 : threshold + ERROR_TOLERANCE_EPS;

  const withRequestedCheck = (baseOutcome, fallbackFlag = false) => {
    if (requestedQuantity === null) return baseOutcome;
    const reqCheck = evaluateRequestedQuantityCheck(requestedQuantity, {
      baseState: s,
      ingredient,
      macroCheck,
      meta,
      bounds,
      threshold,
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
    const diagZero = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fixedServings: 0 });
    if (!diagZero.feasible || !Number.isFinite(diagZero.totalError) || diagZero.totalError > verifiedLimit) {
      const msg = diagZero.feasible
        ? (Number.isFinite(diagZero.totalError)
          ? `No feasible solution exists within ${threshold.toFixed(2)}% error (minimum achievable error at 0 ${meta.unit} is ${diagZero.totalError.toFixed(2)}%).`
          : `No feasible solution exists: a zero-target nutritional boundary is violated at 0 ${meta.unit}.`)
        : 'Structural infeasibility: No valid diet satisfies all hard constraints.';
      const errDetails = diagZero.feasible ? diagZero.errorDetails : null;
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
        recommendedQuantity: null,
        equivalentServings: 0,
        rawMaxServings: 0,
        physicalQuantity: 0,
        physicalUnit: meta.servingUnit,
        servingSize: meta.servingSize,
        totalError: diagZero.feasible ? diagZero.totalError : Infinity,
        errorBeforeConsumption: diagZero.feasible ? diagZero.totalError : null,
        errorAfterConsumption: diagZero.feasible ? diagZero.totalError : null,
        errorAtMaxBeforeMin: null,
        minErrorAtMax: diagZero.feasible ? diagZero.totalError : Infinity,
        errorDelta: null,
        threshold,
        thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
        deviations: diagZero.feasible ? diagZero.deviations : null,
        errorDetails: errDetails,
        perNutrientBreakdown: diagZero.feasible ? buildSevenDimensionBreakdown(diagZero.totals, diagZero.deviations, diagZero.totals, diagZero.deviations) : [],
        contributors: diagZero.feasible ? getNutrientContributors(diagZero.deviations) : [],
        unknownNutrients: errDetails?.unknownNutrients || [],
        limitingReason: diagZero.feasible ? 'NUTRITIONAL_ERROR' : 'STRUCTURAL_INFEASIBILITY',
        limitingConstraints: diagZero.feasible ? formatNutrientContributors(diagZero.deviations) : [msg],
        tradeoffPoints: [],
        maxProducesMinError: false,
        dataNotices: diagZero.dataNotices || [],
        hasEstimates: macroCheck.hasEstimates,
        estimatedNutrients,
        missingTargetNutrients,
        isOptimal: diagZero.isOptimal,
        maxCertified: true,
        errorCertified: diagZero.isOptimal,
        solverStatus: diagZero.solverStatus,
        certification: diagZero.certification,
        terminationReason: diagZero.terminationReason,
        stageCertification: { stageA: null, stageB: { solverStatus: diagZero.solverStatus, certification: diagZero.certification, isOptimal: diagZero.isOptimal } },
        message: msg
      });
    }

    const limiting = [bounds.availCapLabel || bounds.servingBoundLabel || 'Upper quantity bound is 0.'];
    const contributors = getNutrientContributors(diagZero.deviations);
    const breakdown = buildSevenDimensionBreakdown(diagZero.totals, diagZero.deviations, diagZero.totals, diagZero.deviations);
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
      recommendedQuantity: 0,
      equivalentServings: 0,
      rawMaxServings: 0,
      physicalQuantity: 0,
      physicalUnit: meta.servingUnit,
      servingSize: meta.servingSize,
      totalError: diagZero.totalError,
      errorBeforeConsumption: diagZero.totalError,
      errorAfterConsumption: diagZero.totalError,
      errorAtMaxBeforeMin: diagZero.totalError,
      minErrorAtMax: diagZero.totalError,
      errorDelta: 0,
      threshold,
      thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
      deviations: diagZero.deviations,
      errorDetails: diagZero.errorDetails,
      perNutrientBreakdown: breakdown,
      contributors,
      unknownNutrients: diagZero.errorDetails?.unknownNutrients || [],
      limitingReason: 'ZERO_UPPER_BOUND',
      limitingConstraints: limiting,
      tradeoffPoints: [{ quantity: 0, servings: 0, unit: meta.unit, feasible: true, totalError: diagZero.totalError, isOptimal: diagZero.isOptimal, label: 'Baseline / Max (0)' }],
      maxProducesMinError: true,
      dataNotices: diagZero.dataNotices || [],
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      missingTargetNutrients,
      isOptimal: diagZero.isOptimal !== false,
      maxCertified: true,
      errorCertified: diagZero.isOptimal !== false,
      solverStatus: diagZero.solverStatus ?? null,
      certification: diagZero.certification ?? null,
      terminationReason: diagZero.terminationReason ?? null,
      stageCertification: {
        stageA: { solverStatus: 'BOUND_ZERO', certification: CERTIFICATION_STATUS.PROVEN_OPTIMAL, isOptimal: true },
        stageB: { solverStatus: diagZero.solverStatus, certification: diagZero.certification, isOptimal: diagZero.isOptimal }
      },
      optimizedResult: diagZero.result
    });
  }

  // ── STAGE A: Global MILP maximization of s_target subject to 7D total_error <= threshold ──
  let fallbackMealMode = false;
  let built = buildDietMilpModel(s, {
    excludeUnrecordedIngredientId: ingredient.id,
    includeTotalErrorConstraint: lpThreshold,
    includeSevenDimErrorModel: true,
    timeout: 3000,
    tolerance: 0
  });
  attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
    maximize: true,
    lpThreshold
  });

  let exec = executeMilpSolve(built.model);
  let targetVarNames = [];

  if (!exec.ok && exec.status === 'infeasible' && respectBounds && ingredient.availability !== 'out' && !bounds.isMeasuredEaten && (s.mealConstraints?.minIngredients || 0) > 0) {
    const fallback = buildFallbackMealModeModel(s, ingredient, meta, bounds, lpThreshold, {
      maximize: true,
      includeSevenDimErrorModel: true
    });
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
    if (exec.status === 'unbounded' || exec.status === 'solver_error' || exec.status === 'solver_failure' || exec.status === 'invariant_violation') {
      return {
        success: true,
        status: 'SOLVER_FAILURE',
        feasible: false,
        compatible: false,
        solverStatus: exec.status,
        certification: exec.certification ?? null,
        terminationReason: exec.terminationReason ?? null,
        isOptimal: false,
        maxCertified: false,
        errorCertified: false,
        ingredientId: ingredient.id,
        ingredientName: ingredient.name,
        measurementMode: meta.mode,
        unit: meta.unit,
        threshold,
        thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
        hasEstimates: macroCheck.hasEstimates,
        estimatedNutrients,
        missingTargetNutrients,
        error: exec.error,
        message: exec.error
      };
    }

    // Distinguish error-threshold infeasibility vs structural hard-constraint infeasibility
    let diagResult = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fallbackMealMode: false });
    if (!diagResult.feasible && respectBounds && ingredient.availability !== 'out' && !bounds.isMeasuredEaten && (s.mealConstraints?.minIngredients || 0) > 0) {
      const diagFb = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fallbackMealMode: true });
      if (diagFb.feasible) diagResult = diagFb;
    }

    const msg = diagResult.feasible
      ? (Number.isFinite(diagResult.totalError)
        ? `No feasible quantity of ${ingredient.name} keeps total nutritional error at or below ${threshold.toFixed(2)}%. Minimum achievable 7-dimension error under current constraints is ${diagResult.totalError.toFixed(2)}%.`
        : `No feasible quantity of ${ingredient.name} satisfies all configured nutritional boundaries (a zero-target boundary would be violated).`)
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
      recommendedQuantity: null,
      equivalentServings: null,
      rawMaxServings: null,
      physicalQuantity: null,
      physicalUnit: meta.servingUnit,
      servingSize: meta.servingSize,
      totalError: diagResult.feasible ? diagResult.totalError : Infinity,
      errorBeforeConsumption: null,
      errorAfterConsumption: diagResult.feasible ? diagResult.totalError : null,
      errorAtMaxBeforeMin: null,
      minErrorAtMax: diagResult.feasible ? diagResult.totalError : Infinity,
      errorDelta: null,
      threshold,
      thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
      deviations: diagResult.deviations || null,
      errorDetails: diagResult.errorDetails || null,
      perNutrientBreakdown: diagResult.feasible ? buildSevenDimensionBreakdown(null, null, diagResult.totals, diagResult.deviations) : [],
      contributors: diagResult.feasible ? getNutrientContributors(diagResult.deviations) : [],
      unknownNutrients: diagResult.errorDetails?.unknownNutrients || [],
      limitingReason: diagResult.feasible ? 'NUTRITIONAL_ERROR' : 'STRUCTURAL_INFEASIBILITY',
      limitingConstraints: diagResult.feasible
        ? [...formatNutrientContributors(diagResult.deviations), ...(diagResult.dataNotices || [])]
        : [msg, ...(diagResult.dataNotices || [])],
      tradeoffPoints: [],
      maxProducesMinError: false,
      dataNotices: diagResult.dataNotices || [],
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      missingTargetNutrients,
      isOptimal: diagResult.isOptimal,
      maxCertified: false,
      errorCertified: diagResult.isOptimal,
      solverStatus: exec.solverStatus ?? null,
      certification: exec.certification ?? CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      terminationReason: exec.terminationReason ?? null,
      message: msg
    });
  }

  const rawServings = fallbackMealMode
    ? targetVarNames.reduce((sum, vn) => sum + (Number(exec.raw[vn]) || 0), 0)
    : (Number(exec.raw.s_target) || 0);

  const stageARawResult = extractResults(exec.raw, built);
  const stageAFullResult = (!fallbackMealMode && rawServings > 0)
    ? buildCombinedResultWithTarget(stageARawResult, built, ingredient, macroCheck, meta, rawServings, s)
    : stageARawResult;
  const stageAError = calculateTotalError(stageAFullResult);

  const rawQuantity = meta.mode === 'discrete'
    ? Math.round(rawServings)
    : rawServings * meta.servingSize;

  const upperQuantity = Number.isFinite(bounds.upperServings)
    ? (meta.mode === 'discrete' ? Math.floor(bounds.upperServings + 1e-9) : bounds.upperServings * meta.servingSize)
    : Infinity;

  // ── STAGE B: Verify & minimize 7D error at strictly FIXED maximum quantity q* ──
  const evalCtx = {
    baseState: s,
    ingredient,
    macroCheck,
    meta,
    bounds,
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

    // Fallback binary refinement if rounding / micro-serving boundary shifted limit below floor1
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

  // Last-resort safeguard: if Stage B's verification failed due to solver tolerance jitter
  // on a continuous raw optimum whose Stage A solution itself strictly satisfies verifiedLimit,
  // retain the verified raw Stage A solution at exact rawQuantity rather than discarding it.
  if (!verifiedOutcome && Number.isFinite(stageAError) && stageAError <= verifiedLimit && rawQuantity <= upperQuantity + 1e-7) {
    verifiedQty = meta.mode === 'discrete' ? Math.round(rawServings) : Math.floor(rawQuantity * 1000) / 1000;
    verifiedOutcome = {
      verified: true,
      feasible: true,
      totalError: stageAError,
      result: stageAFullResult,
      raw: exec.raw,
      diag: {
        feasible: true,
        totalError: stageAError,
        errorDetails: calculateTotalErrorDetails(stageAFullResult.combinedDeviations),
        deviations: stageAFullResult.combinedDeviations,
        totals: stageAFullResult.combinedTotals,
        isOptimal: false,
        solverStatus: 'STAGE_A_FALLBACK',
        certification: CERTIFICATION_STATUS.FEASIBLE_UNPROVEN,
        terminationReason: 'stage_b_verification_fallback',
        dataNotices: built.errorModelMeta?.notices || []
      },
      isOptimal: false,
      solverStatus: 'STAGE_A_FALLBACK',
      certification: CERTIFICATION_STATUS.FEASIBLE_UNPROVEN,
      terminationReason: 'stage_b_verification_fallback'
    };
  }

  if (!verifiedOutcome || verifiedQty === null) {
    return {
      success: true,
      status: 'SOLVER_FAILURE',
      feasible: false,
      compatible: false,
      solverStatus: 'verification_failed',
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      isOptimal: false,
      maxCertified: false,
      errorCertified: false,
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      threshold,
      thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      missingTargetNutrients,
      error: 'Could not verify a reliable feasible solution within solver tolerances.',
      message: 'Could not verify a reliable feasible solution within solver tolerances.'
    };
  }

  const verifiedServings = meta.mode === 'discrete' ? verifiedQty : (verifiedQty / meta.servingSize);
  const effectiveRawQuantity = Math.max(rawQuantity, verifiedQty);
  const effectiveRawServings = meta.mode === 'discrete' ? effectiveRawQuantity : (effectiveRawQuantity / meta.servingSize);
  const physicalQuantity = meta.mode === 'discrete' ? verifiedQty * meta.servingSize : verifiedQty;

  // Stage A error before Stage B minimization (only meaningful when q_raw ≈ q*)
  const errorAtMaxBeforeMin = Math.abs(rawQuantity - verifiedQty) <= Math.max(0.15, meta.servingSize * 0.01)
    ? stageAError
    : null;

  // ── STAGE C: Baseline (q = 0) & Tradeoff Diagnostics ──
  const baselineDiag = verifiedQty === 0
    ? verifiedOutcome.diag
    : runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, {
      fixedServings: 0,
      fallbackMealMode
    });

  const errorBeforeConsumption = baselineDiag.feasible && Number.isFinite(baselineDiag.totalError)
    ? baselineDiag.totalError
    : null;
  const errorAfterConsumption = verifiedOutcome.totalError;
  const errorDelta = (errorBeforeConsumption !== null && Number.isFinite(errorAfterConsumption))
    ? errorAfterConsumption - errorBeforeConsumption
    : null;

  const tradeoff = buildTradeoffDiagnostics({
    baseState: s,
    ingredient,
    macroCheck,
    meta,
    bounds,
    verifiedQty,
    verifiedServings,
    verifiedMinError: verifiedOutcome.totalError,
    verifiedIsOptimal: verifiedOutcome.isOptimal !== false,
    baselineDiag,
    fallbackMealMode
  });

  const dataNotices = Array.from(new Set([
    ...(built.errorModelMeta?.notices || []),
    ...(verifiedOutcome.diag?.dataNotices || [])
  ]));

  const maxCertified = exec.isOptimal !== false;
  const errorCertified = verifiedOutcome.isOptimal !== false;
  const isOptimalResult = maxCertified && errorCertified;

  const { limits: limitingConstraints, limitingReason } = identifyLimitingConstraints({
    baseState: s,
    ingredient,
    macroCheck,
    meta,
    bounds,
    verifiedQty,
    verifiedServings,
    verifiedResult: verifiedOutcome.result,
    threshold,
    fallbackMealMode,
    isOptimal: maxCertified,
    dataNotices
  });

  const optMetaSource = !maxCertified
    ? exec
    : (!errorCertified ? verifiedOutcome : exec);

  const errorDetails = calculateTotalErrorDetails(verifiedOutcome.result.combinedDeviations);
  const perNutrientBreakdown = buildSevenDimensionBreakdown(
    baselineDiag.feasible ? baselineDiag.totals : null,
    baselineDiag.feasible ? baselineDiag.deviations : null,
    verifiedOutcome.result.combinedTotals,
    verifiedOutcome.result.combinedDeviations
  );
  const contributors = getNutrientContributors(verifiedOutcome.result.combinedDeviations);

  return withRequestedCheck({
    success: true,
    status: 'FEASIBLE',
    feasible: true,
    compatible: true,
    isOptimal: isOptimalResult,
    maxCertified,
    errorCertified,
    solverStatus: optMetaSource.solverStatus ?? null,
    certification: optMetaSource.certification ?? null,
    terminationReason: optMetaSource.terminationReason ?? null,
    stageCertification: {
      stageA: {
        solverStatus: exec.solverStatus ?? null,
        certification: exec.certification ?? null,
        terminationReason: exec.terminationReason ?? null,
        isOptimal: maxCertified
      },
      stageB: {
        solverStatus: verifiedOutcome.solverStatus ?? null,
        certification: verifiedOutcome.certification ?? null,
        terminationReason: verifiedOutcome.terminationReason ?? null,
        isOptimal: errorCertified
      }
    },
    ingredientId: ingredient.id,
    ingredientName: ingredient.name,
    measurementMode: meta.mode,
    unit: meta.unit,
    maxQuantity: verifiedQty,
    rawMaxQuantity: effectiveRawQuantity,
    recommendedQuantity: tradeoff.recommendedQuantity,
    recommendedError: tradeoff.recommendedError,
    maxProducesMinError: tradeoff.maxProducesMinError,
    equivalentServings: verifiedServings,
    rawMaxServings: effectiveRawServings,
    physicalQuantity,
    physicalUnit: meta.servingUnit,
    servingSize: meta.servingSize,
    totalError: errorAfterConsumption,
    errorBeforeConsumption,
    errorAfterConsumption,
    errorAtMaxBeforeMin,
    minErrorAtMax: errorAfterConsumption,
    errorDelta,
    threshold,
    thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
    deviations: verifiedOutcome.result.combinedDeviations,
    errorDetails,
    perNutrientBreakdown,
    contributors,
    unknownNutrients: errorDetails.unknownNutrients,
    limitingReason,
    limitingConstraints,
    tradeoffPoints: tradeoff.tradeoffPoints,
    dataNotices,
    hasEstimates: macroCheck.hasEstimates,
    estimatedNutrients,
    missingTargetNutrients,
    optimizedResult: verifiedOutcome.result
  }, fallbackMealMode);
}
