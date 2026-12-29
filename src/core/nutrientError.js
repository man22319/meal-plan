import {
  ALL_NUTRIENTS,
  NUTRIENT_META,
  TARGET_MODES,
  resolveTargetMode
} from './nutrients.js';

export const ZERO_TARGET_EPS = 1e-6;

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
