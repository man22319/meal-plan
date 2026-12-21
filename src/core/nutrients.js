// ══════════════════════════════════════════
// NUTRIENTS — Canonical Nutrient Definitions & Helpers
// ══════════════════════════════════════════
// Pure module. No DOM or solver dependency.
// Single source of truth for nutrient keys, units, missing-value
// semantics (null/missing vs measured 0), scaling, and aggregation.

export const PRIMARY_MACROS = Object.freeze(['calories', 'protein', 'carbs', 'fat']);
export const ADDITIONAL_NUTRIENTS = Object.freeze(['fiber', 'sodium', 'potassium']);
export const ALL_NUTRIENTS = Object.freeze([
  'calories',
  'protein',
  'carbs',
  'fat',
  'fiber',
  'sodium',
  'potassium'
]);

export const NUTRIENT_META = Object.freeze({
  calories: Object.freeze({ key: 'calories', label: 'Calories', shortLabel: 'kcal', unit: 'kcal', decimals: 0 }),
  protein: Object.freeze({ key: 'protein', label: 'Protein', shortLabel: 'P', unit: 'g', decimals: 1 }),
  carbs: Object.freeze({ key: 'carbs', label: 'Carbs', shortLabel: 'C', unit: 'g', decimals: 1 }),
  fat: Object.freeze({ key: 'fat', label: 'Fat', shortLabel: 'F', unit: 'g', decimals: 1 }),
  fiber: Object.freeze({ key: 'fiber', label: 'Dietary Fiber', shortLabel: 'Fib', unit: 'g', decimals: 1 }),
  sodium: Object.freeze({ key: 'sodium', label: 'Sodium', shortLabel: 'Na', unit: 'mg', decimals: 1 }),
  potassium: Object.freeze({ key: 'potassium', label: 'Potassium', shortLabel: 'K', unit: 'mg', decimals: 1 })
});

/**
 * Parses an optional nutritional value without coercing missing/blank values to 0.
 * Measured 0 returns 0; null, undefined, empty string, non-finite, or negative returns null.
 *
 * @param {*} value
 * @returns {number|null}
 */
export function parseOptionalNutrient(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return num;
}

/**
 * Scales a base per-serving nutrient value by a serving multiplier while
 * preserving missing-value semantics (null stays null, never coerced to 0).
 *
 * @param {*} baseValue
 * @param {number} servings
 * @returns {number|null}
 */
export function scaleNutrientByServings(baseValue, servings) {
  const parsed = parseOptionalNutrient(baseValue);
  if (parsed === null) return null;
  if (typeof servings !== 'number' || !Number.isFinite(servings) || servings < 0) {
    return null;
  }
  return parsed * servings;
}

/**
 * Scales a nutrient value from an ingredient's canonical reference serving quantity:
 *   N_consumed = N_ingredient * (servingQuantity / referenceQuantity)
 * Preserves missing-value semantics (null stays null).
 *
 * @param {*} baseValue
 * @param {number} servingQuantity
 * @param {number} referenceQuantity
 * @returns {number|null}
 */
export function scaleNutrientByQuantity(baseValue, servingQuantity, referenceQuantity) {
  const parsed = parseOptionalNutrient(baseValue);
  if (parsed === null) return null;
  if (
    typeof referenceQuantity !== 'number' || !Number.isFinite(referenceQuantity) || referenceQuantity <= 0 ||
    typeof servingQuantity !== 'number' || !Number.isFinite(servingQuantity) || servingQuantity < 0
  ) {
    return null;
  }
  return parsed * (servingQuantity / referenceQuantity);
}

/**
 * Aggregates nutrient totals across an array of entries while distinguishing:
 * - Empty entry list: total = 0, <nutrient>Unknown = false
 * - All known (including measured 0): total = sum, <nutrient>Unknown = false
 * - Mixed known & missing: total = sum of known, <nutrient>Unknown = true
 * - All missing: total = null, <nutrient>Unknown = true
 *
 * @param {Array} entries
 * @param {Array<string>} [keys=ADDITIONAL_NUTRIENTS]
 * @param {object} [options={}]
 * @returns {object}
 */
export function aggregateNutrientFields(entries, keys = ADDITIONAL_NUTRIENTS, options = {}) {
  const getValue = typeof options.getValue === 'function'
    ? options.getValue
    : (entry, key) => entry?.[key];
  const roundDecimals = typeof options.roundDecimals === 'number' ? options.roundDecimals : null;
  const factor = roundDecimals !== null ? Math.pow(10, roundDecimals) : null;

  const result = {};
  if (!Array.isArray(entries) || entries.length === 0) {
    keys.forEach(k => {
      result[k] = 0;
      result[`${k}Unknown`] = false;
    });
    return result;
  }

  keys.forEach(k => {
    let sum = 0;
    let hasKnown = false;
    let hasUnknown = false;

    for (const entry of entries) {
      const val = parseOptionalNutrient(getValue(entry, k));
      if (val !== null) {
        sum += val;
        hasKnown = true;
      } else {
        hasUnknown = true;
      }
    }

    result[k] = hasKnown
      ? (factor !== null ? Math.round(sum * factor) / factor : sum)
      : null;
    result[`${k}Unknown`] = hasUnknown;
  });

  return result;
}

/**
 * Formats a clean numeric nutrient value (integer if close to integer, otherwise fixed decimals).
 * Returns '—' when value is null/missing.
 *
 * @param {number|null|undefined} value
 * @param {object} [options={}]
 * @returns {string}
 */
export function formatCleanNutrient(value, { decimals = 1 } = {}) {
  if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  if (decimals <= 0) {
    return String(Math.round(value));
  }
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  if (Math.abs(rounded - Math.round(rounded)) < 0.001) {
    return String(Math.round(rounded));
  }
  return rounded.toFixed(decimals);
}

// ── Target Semantics & Centralized Evaluation ──

export const TARGET_MODES = Object.freeze({
  EXACT: 'exact',
  MIN: 'min',
  MAX: 'max',
  RANGE: 'range'
});

export const DEFAULT_TARGET_MODES = Object.freeze({
  calories: TARGET_MODES.EXACT,
  protein: TARGET_MODES.EXACT,
  carbs: TARGET_MODES.EXACT,
  fat: TARGET_MODES.EXACT,
  fiber: TARGET_MODES.MIN,
  sodium: TARGET_MODES.MAX,
  potassium: TARGET_MODES.MIN
});

export const SUPPORTED_TARGET_MODES = Object.freeze({
  calories: Object.freeze([TARGET_MODES.EXACT]),
  protein: Object.freeze([TARGET_MODES.EXACT, TARGET_MODES.MIN]),
  carbs: Object.freeze([TARGET_MODES.EXACT]),
  fat: Object.freeze([TARGET_MODES.EXACT]),
  fiber: Object.freeze([TARGET_MODES.MIN]),
  sodium: Object.freeze([TARGET_MODES.MAX]),
  potassium: Object.freeze([TARGET_MODES.MIN])
});

const DEFAULT_EXACT_TOLERANCE = Object.freeze({
  calories: 1,
  protein: 0.05,
  carbs: 0.05,
  fat: 0.05,
  fiber: 0.05,
  sodium: 0.05,
  potassium: 0.05
});

const CONSTRAINT_ZERO_EPS = 1e-9;

/**
 * Resolves the effective target constraint mode for a nutrient.
 * Falls back to the nutrient's canonical default mode if the supplied mode
 * is missing or unsupported for that nutrient.
 *
 * @param {string} nutrient
 * @param {object|string|null} [targetModesOrMode=null]
 * @returns {'exact'|'min'|'max'}
 */
export function resolveTargetMode(nutrient, targetModesOrMode = null) {
  const fallback = DEFAULT_TARGET_MODES[nutrient] || TARGET_MODES.EXACT;
  const supported = SUPPORTED_TARGET_MODES[nutrient] || [TARGET_MODES.EXACT];
  const candidate = typeof targetModesOrMode === 'string'
    ? targetModesOrMode
    : targetModesOrMode?.[nutrient];
  return supported.includes(candidate) ? candidate : fallback;
}

/**
 * Normalizes a raw target entry (number, range object { min, max }, or config object)
 * without coercing unconfigured/missing targets to 0.
 *
 * @param {string} nutrient
 * @param {*} rawTarget
 * @param {object|string|null} [targetModesOrMode=null]
 * @returns {{ configured: boolean, value: number|null, min: number|null, max: number|null, mode: string, valid: boolean }}
 */
export function normalizeTargetConfig(nutrient, rawTarget, targetModesOrMode = null) {
  const baseMode = resolveTargetMode(nutrient, targetModesOrMode);

  if (rawTarget === null || rawTarget === undefined || rawTarget === '' || typeof rawTarget === 'boolean') {
    return { configured: false, value: null, min: null, max: null, mode: baseMode, valid: true };
  }

  if (typeof rawTarget === 'number') {
    if (!Number.isFinite(rawTarget) || rawTarget < 0) {
      return { configured: true, value: null, min: null, max: null, mode: baseMode, valid: false };
    }
    return { configured: true, value: rawTarget, min: null, max: null, mode: baseMode, valid: true };
  }

  if (typeof rawTarget === 'object' && !Array.isArray(rawTarget)) {
    const rawMin = rawTarget.min !== undefined ? rawTarget.min : rawTarget.lower;
    const rawMax = rawTarget.max !== undefined ? rawTarget.max : rawTarget.upper;
    const hasMinKey = rawMin !== undefined && rawMin !== null && rawMin !== '';
    const hasMaxKey = rawMax !== undefined && rawMax !== null && rawMax !== '';

    const explicitMode = rawTarget.mode || rawTarget.type || null;
    const effectiveMode = explicitMode ? resolveTargetMode(nutrient, explicitMode) : baseMode;

    if (hasMinKey || hasMaxKey) {
      const min = hasMinKey ? parseOptionalNutrient(rawMin) : null;
      const max = hasMaxKey ? parseOptionalNutrient(rawMax) : null;
      if ((hasMinKey && min === null) || (hasMaxKey && max === null)) {
        return { configured: true, value: null, min, max, mode: TARGET_MODES.RANGE, valid: false };
      }
      if (min !== null && max !== null && min > max) {
        return { configured: true, value: null, min, max, mode: TARGET_MODES.RANGE, valid: false };
      }
      if (min !== null && max !== null) {
        return { configured: true, value: null, min, max, mode: TARGET_MODES.RANGE, valid: true };
      }
      if (min !== null) {
        return { configured: true, value: min, min, max: null, mode: TARGET_MODES.MIN, valid: true };
      }
      return { configured: true, value: max, min: null, max, mode: TARGET_MODES.MAX, valid: true };
    }

    if ('value' in rawTarget) {
      if (rawTarget.value === null || rawTarget.value === undefined || rawTarget.value === '') {
        return { configured: false, value: null, min: null, max: null, mode: effectiveMode, valid: true };
      }
      const parsedVal = parseOptionalNutrient(rawTarget.value);
      if (parsedVal === null) {
        return { configured: true, value: null, min: null, max: null, mode: effectiveMode, valid: false };
      }
      return { configured: true, value: parsedVal, min: null, max: null, mode: effectiveMode, valid: true };
    }
  }

  return { configured: true, value: null, min: null, max: null, mode: baseMode, valid: false };
}

/**
 * Returns true if a nutrient has an explicitly configured target (including 0 or a range).
 *
 * @param {string} nutrient
 * @param {object|null|undefined} targets
 * @returns {boolean}
 */
export function isTargetConfigured(nutrient, targets) {
  if (!targets || typeof targets !== 'object') return false;
  return normalizeTargetConfig(nutrient, targets[nutrient]).configured;
}

/**
 * Evaluates a single nutrient's actual intake against its optional target configuration.
 *
 * Distinct states:
 * - 'unconfigured': No target set. Does not fabricate deviation, percentage, or compliance.
 * - 'unevaluable': Target exists, but intake is missing (null) or incomplete (isUnknown = true).
 *                  Preserves the configured target; never substitutes 0 or reports false compliance.
 * - 'evaluable': Target exists and intake is complete and numeric. Computes exact signed deviation,
 *                minimum shortfall S = max(0, T - A), maximum excess E = max(0, A - T), or range check.
 *
 * @param {string} nutrient
 * @param {number|null|undefined} actual
 * @param {*} rawTarget
 * @param {object} [options={}]
 * @returns {object}
 */
export function evaluateNutrientTarget(nutrient, actual, rawTarget, options = {}) {
  const {
    isUnknown = false,
    mode = null,
    targetModes = null,
    tolerance = null
  } = options;

  const cfg = normalizeTargetConfig(nutrient, rawTarget, mode ?? targetModes);
  const hasNumericActual = typeof actual === 'number' && Number.isFinite(actual);
  const cleanActual = hasNumericActual ? actual : null;
  const isPartial = Boolean(isUnknown && hasNumericActual);
  const targetRange = cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null;

  // State A: Unconfigured
  if (!cfg.configured) {
    return {
      nutrient,
      state: 'unconfigured',
      mode: cfg.mode,
      configured: false,
      evaluable: false,
      actual: cleanActual,
      isPartial,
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
  }

  // Invalid target configuration
  if (!cfg.valid) {
    return {
      nutrient,
      state: 'unevaluable',
      mode: cfg.mode,
      configured: true,
      evaluable: false,
      actual: cleanActual,
      isPartial,
      target: cfg.value,
      targetRange,
      deviationType: null,
      absolute: null,
      signedDifference: null,
      percentage: null,
      met: null,
      status: 'unevaluable',
      statusLabel: 'Invalid target',
      reason: 'invalid_target'
    };
  }

  // State C: Configured but unevaluable (missing or incomplete intake)
  if (!hasNumericActual || isUnknown) {
    return {
      nutrient,
      state: 'unevaluable',
      mode: cfg.mode,
      configured: true,
      evaluable: false,
      actual: cleanActual,
      isPartial,
      target: cfg.value,
      targetRange,
      deviationType: null,
      absolute: null,
      signedDifference: null,
      percentage: null,
      met: null,
      status: 'unevaluable',
      statusLabel: hasNumericActual ? 'Insufficient data' : 'Data unavailable',
      reason: hasNumericActual ? 'incomplete_intake' : 'missing_intake'
    };
  }

  // State B: Configured and evaluable
  if (cfg.mode === TARGET_MODES.RANGE) {
    const { min, max } = targetRange;
    if (min !== null && cleanActual < min - CONSTRAINT_ZERO_EPS) {
      const shortfall = min - cleanActual;
      return {
        nutrient,
        state: 'evaluable',
        mode: cfg.mode,
        configured: true,
        evaluable: true,
        actual: cleanActual,
        isPartial: false,
        target: null,
        targetRange,
        deviationType: 'shortfall',
        absolute: shortfall,
        signedDifference: cleanActual - min,
        percentage: min > 0 ? (shortfall / min) * 100 : null,
        met: false,
        status: 'shortfall',
        statusLabel: 'Below range',
        reason: null
      };
    }
    if (max !== null && cleanActual > max + CONSTRAINT_ZERO_EPS) {
      const excess = cleanActual - max;
      return {
        nutrient,
        state: 'evaluable',
        mode: cfg.mode,
        configured: true,
        evaluable: true,
        actual: cleanActual,
        isPartial: false,
        target: null,
        targetRange,
        deviationType: 'excess',
        absolute: excess,
        signedDifference: cleanActual - max,
        percentage: max > 0 ? (excess / max) * 100 : null,
        met: false,
        status: 'excess',
        statusLabel: 'Above range',
        reason: null
      };
    }
    return {
      nutrient,
      state: 'evaluable',
      mode: cfg.mode,
      configured: true,
      evaluable: true,
      actual: cleanActual,
      isPartial: false,
      target: null,
      targetRange,
      deviationType: 'range',
      absolute: 0,
      signedDifference: 0,
      percentage: 0,
      met: true,
      status: 'met',
      statusLabel: 'Within range',
      reason: null
    };
  }

  const target = cfg.value;
  const signedDifference = cleanActual - target;

  if (cfg.mode === TARGET_MODES.MIN) {
    const rawShortfall = Math.max(0, target - cleanActual);
    const shortfall = rawShortfall <= CONSTRAINT_ZERO_EPS ? 0 : rawShortfall;
    const met = shortfall === 0;
    return {
      nutrient,
      state: 'evaluable',
      mode: cfg.mode,
      configured: true,
      evaluable: true,
      actual: cleanActual,
      isPartial: false,
      target,
      targetRange: null,
      deviationType: 'shortfall',
      absolute: shortfall,
      signedDifference,
      percentage: target > 0 ? (shortfall / target) * 100 : null,
      met,
      status: met ? 'met' : 'shortfall',
      statusLabel: met ? 'Met' : 'Shortfall',
      reason: null
    };
  }

  if (cfg.mode === TARGET_MODES.MAX) {
    const rawExcess = Math.max(0, cleanActual - target);
    const excess = rawExcess <= CONSTRAINT_ZERO_EPS ? 0 : rawExcess;
    const met = excess === 0;
    return {
      nutrient,
      state: 'evaluable',
      mode: cfg.mode,
      configured: true,
      evaluable: true,
      actual: cleanActual,
      isPartial: false,
      target,
      targetRange: null,
      deviationType: 'excess',
      absolute: excess,
      signedDifference,
      percentage: target > 0 ? (excess / target) * 100 : null,
      met,
      status: met ? 'met' : 'excess',
      statusLabel: met ? 'Met' : 'Excess',
      reason: null
    };
  }

  // Exact target: D = A - T, D% = ((A - T) / T) * 100 (null when T = 0)
  const tol = typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance >= 0
    ? tolerance
    : (DEFAULT_EXACT_TOLERANCE[nutrient] ?? 0.05);
  const absDiff = Math.abs(signedDifference);
  const met = absDiff < tol;
  const status = met ? 'met' : (signedDifference > 0 ? 'above' : 'below');
  const statusLabel = met ? 'Met' : (signedDifference > 0 ? 'Above target' : 'Below target');

  return {
    nutrient,
    state: 'evaluable',
    mode: TARGET_MODES.EXACT,
    configured: true,
    evaluable: true,
    actual: cleanActual,
    isPartial: false,
    target,
    targetRange: null,
    deviationType: 'signed',
    absolute: signedDifference,
    signedDifference,
    percentage: target > 0 ? (signedDifference / target) * 100 : null,
    met,
    status,
    statusLabel,
    reason: null
  };
}

/**
 * Evaluates all seven canonical nutrients against the supplied target map.
 * Never omits a nutrient from the returned evaluation object.
 *
 * @param {object|null|undefined} totals - Nutrient totals object (with optional <key>Unknown flags)
 * @param {object|null|undefined} targets - Target configuration map
 * @param {object} [options={}]
 * @returns {Record<string, object>}
 */
export function evaluateAllNutrientTargets(totals, targets, options = {}) {
  const { targetModes = null, tolerances = null } = options;
  const evaluations = {};

  ALL_NUTRIENTS.forEach(k => {
    const actual = totals?.[k];
    const isUnknown = Boolean(totals?.[`${k}Unknown`]);
    const rawTarget = targets?.[k];
    const tol = tolerances && typeof tolerances[k] === 'number' ? tolerances[k] : null;
    evaluations[k] = evaluateNutrientTarget(k, actual, rawTarget, {
      isUnknown,
      targetModes,
      tolerance: tol
    });
  });

  return evaluations;
}

/**
 * Classifies a nutrient target evaluation upstream of presentation color mapping
 * so `deviationColor.js` never performs nutritional classification.
 *
 * - In-band and favorable deviations return `adverseMagnitudePct: 0` (neutral color)
 *   while preserving the signed physical and percentage deviations for display.
 * - Adverse lower-bound deviations return `classification: 'adverse_low'` and
 *   positive `adverseMagnitudePct` (unless `isInProgress` gates a reversible shortfall).
 * - Adverse upper-bound deviations return `classification: 'adverse_high'` and
 *   positive `adverseMagnitudePct` (even when `isInProgress` is true).
 * - Missing, incomplete, or zero-bound-undefined deviations return `unavailable`.
 *
 * @param {object|null|undefined} evaluation - Output of `evaluateNutrientTarget()`.
 * @param {object} [options={}]
 * @param {boolean} [options.isInProgress=false] - Whether intake represents a reversible in-progress day.
 * @returns {{
 *   classification: 'in_band'|'favorable'|'adverse_low'|'adverse_high'|'in_progress'|'unavailable'|'unconfigured',
 *   adverseMagnitudePct: number|null,
 *   signedDeviationPct: number|null,
 *   signedDifference: number|null,
 *   colorOptions: { unavailable: boolean, inProgress: boolean }
 * }}
 */
export function classifyNutrientDeviationForColor(evaluation, options = {}) {
  const isInProgress = Boolean(options.isInProgress);

  if (!evaluation || typeof evaluation !== 'object' || !evaluation.configured || evaluation.state === 'unconfigured') {
    return {
      classification: 'unconfigured',
      adverseMagnitudePct: null,
      signedDeviationPct: null,
      signedDifference: null,
      colorOptions: { unavailable: true, inProgress: false }
    };
  }

  if (evaluation.state === 'unevaluable' || evaluation.actual === null || typeof evaluation.actual !== 'number' || !Number.isFinite(evaluation.actual)) {
    return {
      classification: 'unavailable',
      adverseMagnitudePct: null,
      signedDeviationPct: null,
      signedDifference: null,
      colorOptions: { unavailable: true, inProgress: false }
    };
  }

  const actual = evaluation.actual;
  const mode = evaluation.mode;
  const hasSignedDiff = typeof evaluation.signedDifference === 'number' && Number.isFinite(evaluation.signedDifference);

  if (mode === TARGET_MODES.RANGE && evaluation.targetRange) {
    const { min, max } = evaluation.targetRange;
    if (min !== null && actual < min - CONSTRAINT_ZERO_EPS) {
      if (min <= 0) {
        return {
          classification: 'unavailable',
          adverseMagnitudePct: null,
          signedDeviationPct: null,
          signedDifference: actual - min,
          colorOptions: { unavailable: true, inProgress: false }
        };
      }
      const signedPct = ((actual - min) / min) * 100;
      if (isInProgress) {
        return {
          classification: 'in_progress',
          adverseMagnitudePct: 0,
          signedDeviationPct: signedPct,
          signedDifference: actual - min,
          colorOptions: { unavailable: false, inProgress: true }
        };
      }
      return {
        classification: 'adverse_low',
        adverseMagnitudePct: Math.abs(signedPct),
        signedDeviationPct: signedPct,
        signedDifference: actual - min,
        colorOptions: { unavailable: false, inProgress: false }
      };
    }
    if (max !== null && actual > max + CONSTRAINT_ZERO_EPS) {
      if (max <= 0) {
        return {
          classification: 'unavailable',
          adverseMagnitudePct: null,
          signedDeviationPct: null,
          signedDifference: actual - max,
          colorOptions: { unavailable: true, inProgress: false }
        };
      }
      const signedPct = ((actual - max) / max) * 100;
      return {
        classification: 'adverse_high',
        adverseMagnitudePct: Math.abs(signedPct),
        signedDeviationPct: signedPct,
        signedDifference: actual - max,
        colorOptions: { unavailable: false, inProgress: false }
      };
    }
    return {
      classification: 'in_band',
      adverseMagnitudePct: 0,
      signedDeviationPct: 0,
      signedDifference: 0,
      colorOptions: { unavailable: false, inProgress: false }
    };
  }

  const target = evaluation.target;
  if (typeof target !== 'number' || !Number.isFinite(target)) {
    return {
      classification: 'unavailable',
      adverseMagnitudePct: null,
      signedDeviationPct: null,
      signedDifference: null,
      colorOptions: { unavailable: true, inProgress: false }
    };
  }

  const signedDiff = hasSignedDiff ? evaluation.signedDifference : (actual - target);
  const signedPct = target > 0 ? ((actual - target) / target) * 100 : null;

  if (mode === TARGET_MODES.MIN) {
    if (actual < target - CONSTRAINT_ZERO_EPS) {
      if (signedPct === null) {
        return {
          classification: 'unavailable',
          adverseMagnitudePct: null,
          signedDeviationPct: null,
          signedDifference: signedDiff,
          colorOptions: { unavailable: true, inProgress: false }
        };
      }
      if (isInProgress) {
        return {
          classification: 'in_progress',
          adverseMagnitudePct: 0,
          signedDeviationPct: signedPct,
          signedDifference: signedDiff,
          colorOptions: { unavailable: false, inProgress: true }
        };
      }
      return {
        classification: 'adverse_low',
        adverseMagnitudePct: Math.abs(signedPct),
        signedDeviationPct: signedPct,
        signedDifference: signedDiff,
        colorOptions: { unavailable: false, inProgress: false }
      };
    }
    // At or above lower bound with no upper bound: favorable (neutral color, signed value preserved)
    return {
      classification: Math.abs(signedDiff) <= CONSTRAINT_ZERO_EPS ? 'in_band' : 'favorable',
      adverseMagnitudePct: 0,
      signedDeviationPct: signedPct ?? 0,
      signedDifference: Math.abs(signedDiff) <= CONSTRAINT_ZERO_EPS ? 0 : signedDiff,
      colorOptions: { unavailable: false, inProgress: false }
    };
  }

  if (mode === TARGET_MODES.MAX) {
    if (actual > target + CONSTRAINT_ZERO_EPS) {
      if (signedPct === null) {
        return {
          classification: 'unavailable',
          adverseMagnitudePct: null,
          signedDeviationPct: null,
          signedDifference: signedDiff,
          colorOptions: { unavailable: true, inProgress: false }
        };
      }
      return {
        classification: 'adverse_high',
        adverseMagnitudePct: Math.abs(signedPct),
        signedDeviationPct: signedPct,
        signedDifference: signedDiff,
        colorOptions: { unavailable: false, inProgress: false }
      };
    }
    // At or below upper bound with no lower bound: favorable (neutral color, signed value preserved)
    return {
      classification: Math.abs(signedDiff) <= CONSTRAINT_ZERO_EPS ? 'in_band' : 'favorable',
      adverseMagnitudePct: 0,
      signedDeviationPct: signedPct ?? 0,
      signedDifference: Math.abs(signedDiff) <= CONSTRAINT_ZERO_EPS ? 0 : signedDiff,
      colorOptions: { unavailable: false, inProgress: false }
    };
  }

  // Exact target
  if (signedPct === null) {
    return {
      classification: 'unavailable',
      adverseMagnitudePct: null,
      signedDeviationPct: null,
      signedDifference: signedDiff,
      colorOptions: { unavailable: true, inProgress: false }
    };
  }
  if (evaluation.met) {
    return {
      classification: 'in_band',
      adverseMagnitudePct: 0,
      signedDeviationPct: signedPct,
      signedDifference: signedDiff,
      colorOptions: { unavailable: false, inProgress: false }
    };
  }
  if (signedDiff < 0) {
    if (isInProgress) {
      return {
        classification: 'in_progress',
        adverseMagnitudePct: 0,
        signedDeviationPct: signedPct,
        signedDifference: signedDiff,
        colorOptions: { unavailable: false, inProgress: true }
      };
    }
    return {
      classification: 'adverse_low',
      adverseMagnitudePct: Math.abs(signedPct),
      signedDeviationPct: signedPct,
      signedDifference: signedDiff,
      colorOptions: { unavailable: false, inProgress: false }
    };
  }
  return {
    classification: 'adverse_high',
    adverseMagnitudePct: Math.abs(signedPct),
    signedDeviationPct: signedPct,
    signedDifference: signedDiff,
    colorOptions: { unavailable: false, inProgress: false }
  };
}
