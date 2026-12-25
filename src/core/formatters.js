// ══════════════════════════════════════════
// FORMATTERS — Plain-text Result Presentation
// ══════════════════════════════════════════

import {
  calculateCurrentWeight,
  calculateMovingAverage,
  calculateWeightTrend,
  calculateIntakeStats,
  calculateNutritionalTrendComparison,
  getLocalDateString,
  getWeightObservations,
  getCombinedHistoryRows
} from './stats.js';
import { PRECISION } from './precision.js';
import {
  ADDITIONAL_NUTRIENTS,
  NUTRIENT_META,
  TARGET_MODES,
  formatCleanNutrient,
  evaluateAllNutrientTargets,
  classifyNutrientDeviationForColor
} from './nutrients.js';
import {
  getUnassignedCustomFoods,
  resolveMealTotals,
  summarizeCustomFoodTotals,
  combineNutrientTotals
} from './customFoods.js';
import {
  evaluateDailySeverity,
  SEVERITY_LEVELS,
  SEVERITY_LABELS,
  SEVERITY_ICONS,
  SEVERITY_CSS_CLASSES
} from './severity.js';
import {
  QUANTITY_MODES,
  resolveFoodQuantityMode,
  resolveServingSize,
  formatServingLabel
} from './units.js';

/**
 * Formats a calendar date or timestamp using MM/DD/YYYY (local calendar for datetimes).
 */
export function formatDateMMDDYYYY(input) {
  if (input === null || input === undefined || input === '') return '—';
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  }
  const dt = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(dt.getTime())) return String(input);
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const yyyy = String(dt.getFullYear()).padStart(4, '0');
  return `${mm}/${dd}/${yyyy}`;
}

const FULL_MONTH_NAMES = Object.freeze([
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
]);

const FULL_WEEKDAY_NAMES = Object.freeze([
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
]);

/**
 * Formats a calendar date (YYYY-MM-DD) or timestamp (Date / ISO string / ms)
 * as "Month Day, Year (Weekday)", e.g. "January 23, 2027 (Saturday)".
 * Calendar YYYY-MM-DD strings are parsed via UTC calendar fields to prevent
 * timezone-driven off-by-one-day shifts; datetimes use local calendar fields
 * to match formatDateMMDDYYYY and getLocalDateString.
 */
export function formatDateLongWithWeekday(input) {
  if (input === null || input === undefined || input === '') return '—';
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      const dt = new Date(Date.UTC(year, month - 1, day));
      dt.setUTCFullYear(year);
      if (
        !Number.isFinite(dt.getTime()) ||
        dt.getUTCFullYear() !== year ||
        dt.getUTCMonth() !== month - 1 ||
        dt.getUTCDate() !== day
      ) {
        return String(input);
      }
      const yyyy = String(dt.getUTCFullYear()).padStart(4, '0');
      return `${FULL_MONTH_NAMES[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${yyyy} (${FULL_WEEKDAY_NAMES[dt.getUTCDay()]})`;
    }
  }
  const dt = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(dt.getTime())) return String(input);
  const yyyy = String(dt.getFullYear()).padStart(4, '0');
  return `${FULL_MONTH_NAMES[dt.getMonth()]} ${dt.getDate()}, ${yyyy} (${FULL_WEEKDAY_NAMES[dt.getDay()]})`;
}

/**
 * Formats a time in 12-hour hh:mm AM/PM notation (never 24-hour/military time).
 */
export function formatTime12h(input) {
  if (input === null || input === undefined || input === '') return '—';
  let hours;
  let minutes;
  if (typeof input === 'string' && /^\d{1,2}:\d{2}(:\d{2})?$/.test(input.trim())) {
    const parts = input.trim().split(':').map(Number);
    hours = parts[0];
    minutes = parts[1];
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
      return String(input);
    }
  } else {
    const dt = input instanceof Date ? input : new Date(input);
    if (!Number.isFinite(dt.getTime())) return String(input);
    hours = dt.getHours();
    minutes = dt.getMinutes();
  }
  const period = hours >= 12 ? 'PM' : 'AM';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${String(hour12).padStart(2, '0')}:${String(minutes).padStart(2, '0')} ${period}`;
}

/**
 * Formats a timestamp as "MM/DD/YYYY hh:mm AM/PM".
 */
export function formatDateTime12h(input) {
  if (input === null || input === undefined || input === '') return '—';
  const dt = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(dt.getTime())) return String(input);
  return `${formatDateMMDDYYYY(dt)} ${formatTime12h(dt)}`;
}

/**
 * Formats a timestamp as "Month Day, Year (Weekday) hh:mm AM/PM".
 */
export function formatDateTimeLong12h(input) {
  if (input === null || input === undefined || input === '') return '—';
  const dt = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(dt.getTime())) return String(input);
  return `${formatDateLongWithWeekday(dt)} ${formatTime12h(dt)}`;
}

/**
 * Formats macro values on ingredient line items (e.g. 31, 4.5, 0, 3.6, 63).
 * If close to integer, outputs integer; otherwise 1 decimal place.
 */
function formatItemMacro(val) {
  if (typeof val !== 'number' || isNaN(val)) return '0';
  const rounded = Math.round(val * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 0.001) {
    return Math.round(rounded).toString();
  }
  return rounded.toFixed(1);
}

/**
 * Formats physical quantity (e.g. 100, 154.5, 240).
 */
export function formatQuantity(qty) {
  if (typeof qty !== 'number' || isNaN(qty)) return '0';
  // A real amount must never read as zero.
  if (qty > 0 && qty < 0.05) return '<0.1';
  const rounded = Math.round(qty * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 0.001) {
    return Math.round(rounded).toString();
  }
  return rounded.toFixed(1);
}

/**
 * Formats a percentage value to a specified number of decimal places.
 * Guarantees that any percentage rounding to 0.0% is formatted strictly as "0.0%" (or "0%" / "0.00%"),
 * never "-0.0%" or "+0.0%".
 *
 * @param {number} val - Numerical percentage value (e.g. -0.02, 15.4, 0)
 * @param {number} [decimals=1] - Number of decimal places (default: 1)
 * @param {boolean} [signed=false] - Whether to prefix non-zero positive values with '+'
 * @returns {string} Formatted percentage string (e.g. "0.0%", "-1.5%", "+3.2%")
 */
export function formatPercent(val, decimals = 1, signed = false) {
  if (val === null || val === undefined || isNaN(val)) {
    return decimals > 0 ? `0.${'0'.repeat(decimals)}%` : '0%';
  }
  const fixed = Math.abs(val).toFixed(decimals);
  if (parseFloat(fixed) === 0) {
    return `${fixed}%`;
  }
  const sign = val > 0 ? (signed ? '+' : '') : '-';
  return `${sign}${fixed}%`;
}

/**
 * Formats signed deviation and percentage for calories.
 * e.g. "(-31 kcal, -1.3%)" or "(+15 kcal, +0.6%)" or "(0 kcal, 0.0%)"
 */
export function formatCalorieDeviation(absDev, pctDev) {
  const roundedAbs = Math.round(absDev);
  let absStr;

  if (roundedAbs > 0) {
    absStr = `+${roundedAbs} kcal`;
  } else if (roundedAbs < 0) {
    absStr = `-${Math.abs(roundedAbs)} kcal`;
  } else {
    absStr = '0 kcal';
  }

  const pctStr = formatPercent(pctDev, 1, true);
  return `(${absStr}, ${pctStr})`;
}

/**
 * Formats signed deviation and percentage for macronutrients (P, C, F).
 * e.g. "(-3.9 g, -6.2%)" or "(+2.0 g, +1.3%)" or "(0.0 g, 0.0%)"
 */
export function formatMacroDeviation(absDev, pctDev) {
  const roundedAbs = Math.round(absDev * 10) / 10;
  let absStr;

  if (roundedAbs > 0.001) {
    absStr = `+${roundedAbs.toFixed(1)} g`;
  } else if (roundedAbs < -0.001) {
    absStr = `-${Math.abs(roundedAbs).toFixed(1)} g`;
  } else {
    absStr = '0.0 g';
  }

  const pctStr = formatPercent(pctDev, 1, true);
  return `(${absStr}, ${pctStr})`;
}

/**
 * Formats Delta J (ΔJ) objective improvement and optional percentage for presentation.
 * Uses PRECISION.DELTA_J_MIN_DISPLAY (0.005) and PRECISION.NUMERICAL_ZERO_EPS (1e-6)
 * to suppress negligible floating-point noise and misleading "+0.001 ΔJ (0%)" displays
 * in favor of neutral "≈ 0" indicators.
 *
 * @param {number|null|undefined} deltaJ - Objective improvement value
 * @param {number|string|null} [scorePct=null] - Optional score percentage
 * @returns {string} Formatted Delta J string (e.g. "≈ 0", "+0.050 ΔJ (12%)", "-0.050 ΔJ")
 */
export function formatDeltaJ(deltaJ, scorePct = null) {
  if (deltaJ === null || deltaJ === undefined || isNaN(deltaJ)) {
    return '≈ 0';
  }
  const absDelta = Math.abs(deltaJ);
  if (absDelta < PRECISION.NUMERICAL_ZERO_EPS || absDelta < PRECISION.DELTA_J_MIN_DISPLAY) {
    return '≈ 0';
  }
  if (scorePct !== null && scorePct !== undefined) {
    const numPct = typeof scorePct === 'number' ? scorePct : parseFloat(scorePct);
    if (!isNaN(numPct) && Math.abs(Math.round(numPct)) === 0) {
      return '≈ 0';
    }
  }
  const sign = deltaJ > 0 ? '+' : '-';
  const valStr = `${sign}${absDelta.toFixed(3)} ΔJ`;
  if (scorePct !== null && scorePct !== undefined) {
    const numPct = typeof scorePct === 'number' ? scorePct : parseFloat(scorePct);
    if (!isNaN(numPct)) {
      return `${valStr} (${Math.round(numPct)}%)`;
    }
  }
  return valStr;
}

/**
 * Formats a single nutrient target value with constraint qualifier (e.g., "min 30 g", "max 2300 mg", "151 g", "140–160 g").
 * Returns '—' when unconfigured.
 *
 * @param {Object} evaluation - Result from evaluateNutrientTarget()
 * @param {Object} [options={}]
 * @returns {string}
 */
export function formatNutrientTarget(evaluation, { includeUnit = true } = {}) {
  if (!evaluation || !evaluation.configured) return '—';
  const meta = NUTRIENT_META[evaluation.nutrient] || { unit: '', decimals: 1 };
  const unitSuffix = includeUnit && meta.unit ? ` ${meta.unit}` : '';
  const fmtVal = (v) => (meta.decimals === 0 ? String(Math.round(v)) : formatCleanNutrient(v, { decimals: meta.decimals }));

  if (evaluation.mode === TARGET_MODES.RANGE && evaluation.targetRange) {
    const { min, max } = evaluation.targetRange;
    const minStr = min !== null ? fmtVal(min) : '0';
    const maxStr = max !== null ? fmtVal(max) : '∞';
    return `${minStr}–${maxStr}${unitSuffix}`;
  }

  if (typeof evaluation.target !== 'number' || !Number.isFinite(evaluation.target)) {
    return '—';
  }
  const valStr = fmtVal(evaluation.target);
  if (evaluation.mode === TARGET_MODES.MIN) return `min ${valStr}${unitSuffix}`;
  if (evaluation.mode === TARGET_MODES.MAX) return `max ${valStr}${unitSuffix}`;
  return `${valStr}${unitSuffix}`;
}

/**
 * Centralized formatter for a nutrient target evaluation object.
 * Produces consistent display text, graduated severity metadata, and semantic CSS class
 * across UI and text exports without inventing adherence indicators for unconfigured
 * or unevaluable nutrients.
 *
 * @param {Object} evaluation - Result from evaluateNutrientTarget()
 * @param {Object} [options={}]
 * @param {boolean} [options.isInProgress=false] - Whether this represents partial/in-progress today intake
 * @param {Object} [options.config] - Optional severity config override
 * @returns {{ actualText: string, targetText: string, deviationText: string, statusText: string, cssClass: string, severity: string|null, severityLabel: string, severityIcon: string, signedViolationPct: number|null, signedPercentText: string }}
 */
export function formatNutrientEvaluation(evaluation, options = {}) {
  if (!evaluation || typeof evaluation !== 'object') {
    return {
      actualText: '—',
      targetText: '—',
      deviationText: '',
      statusText: '',
      cssClass: '',
      severity: null,
      severityLabel: '',
      severityIcon: '',
      signedViolationPct: null,
      signedPercentText: '',
      deviationClassification: 'unconfigured',
      adverseMagnitudePct: null,
      signedDifference: null,
      colorOptions: { unavailable: true, inProgress: false }
    };
  }

  const meta = NUTRIENT_META[evaluation.nutrient] || { unit: '', decimals: 1 };
  const isKcal = evaluation.nutrient === 'calories';
  const fmtNum = (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    return isKcal ? String(Math.round(v)) : formatCleanNutrient(v, { decimals: meta.decimals });
  };
  const fmtExactNum = (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    if (isKcal) return String(Math.round(Math.abs(v)));
    return (Math.round(Math.abs(v) * 10) / 10).toFixed(1);
  };

  const actualText = evaluation.actual !== null && typeof evaluation.actual === 'number'
    ? `${evaluation.isPartial ? '≥' : ''}${fmtNum(evaluation.actual)} ${meta.unit}`
    : '—';
  const targetText = formatNutrientTarget(evaluation, { includeUnit: true });

  if (evaluation.state === 'unconfigured') {
    return {
      actualText,
      targetText: '—',
      deviationText: '',
      statusText: '',
      cssClass: '',
      severity: null,
      severityLabel: '',
      severityIcon: '',
      signedViolationPct: null,
      signedPercentText: '',
      deviationClassification: 'unconfigured',
      adverseMagnitudePct: null,
      signedDifference: null,
      colorOptions: { unavailable: true, inProgress: false }
    };
  }

  if (evaluation.state === 'unevaluable') {
    return {
      actualText,
      targetText,
      deviationText: evaluation.statusLabel || 'Data unavailable',
      statusText: evaluation.statusLabel || 'Data unavailable',
      cssClass: SEVERITY_CSS_CLASSES.unavailable,
      severity: null,
      severityLabel: SEVERITY_LABELS.unavailable,
      severityIcon: SEVERITY_ICONS.unavailable,
      signedViolationPct: null,
      signedPercentText: '',
      deviationClassification: 'unavailable',
      adverseMagnitudePct: null,
      signedDifference: null,
      colorOptions: { unavailable: true, inProgress: false }
    };
  }

  // Upstream lower-/upper-bound classification for deviationColor.js
  const colorClassification = classifyNutrientDeviationForColor(evaluation, {
    isInProgress: Boolean(options.isInProgress)
  });

  // Compute graduated severity via single shared violation() implementation
  const rawTargetForSeverity = evaluation.mode === TARGET_MODES.RANGE
    ? evaluation.targetRange
    : (typeof evaluation.target === 'number' ? { value: evaluation.target, mode: evaluation.mode } : null);
  const sevEval = evaluateDailySeverity(evaluation.actual, rawTargetForSeverity, {
    isInProgress: Boolean(options.isInProgress),
    nutrient: evaluation.nutrient,
    mode: evaluation.mode,
    config: options.config
  });
  const signedViolationPct = sevEval.violationPct;
  const signedPercentText = typeof signedViolationPct === 'number' && Number.isFinite(signedViolationPct)
    ? formatPercent(signedViolationPct, 1, true)
    : '';
  const severityMeta = {
    severity: sevEval.severity,
    severityLabel: sevEval.statusLabel,
    severityIcon: sevEval.icon,
    signedViolationPct,
    signedPercentText,
    deviationClassification: colorClassification.classification,
    adverseMagnitudePct: colorClassification.adverseMagnitudePct,
    signedDifference: colorClassification.signedDifference,
    colorOptions: colorClassification.colorOptions
  };

  // Evaluable
  const pctPart = evaluation.percentage !== null && Number.isFinite(evaluation.percentage)
    ? ` (${formatPercent(evaluation.percentage, 1, evaluation.deviationType === 'signed')})`
    : '';

  if (evaluation.deviationType === 'signed') {
    if (isKcal) {
      const calDiffIsZero = Math.abs(evaluation.absolute) < 1;
      if (calDiffIsZero) {
        return {
          actualText,
          targetText,
          deviationText: evaluation.percentage !== null ? '0 kcal (0.0%)' : '0 kcal',
          statusText: 'Met',
          cssClass: 'deviation-zero',
          severity: SEVERITY_LEVELS.NONE,
          severityLabel: SEVERITY_LABELS.none,
          severityIcon: SEVERITY_ICONS.none,
          signedViolationPct: signedViolationPct ?? 0,
          signedPercentText: signedPercentText || '0.0%',
          deviationClassification: 'in_band',
          adverseMagnitudePct: 0,
          signedDifference: colorClassification.signedDifference,
          colorOptions: { unavailable: false, inProgress: false }
        };
      }
      const sign = evaluation.absolute > 0 ? '+' : '-';
      const absStr = `${sign}${Math.abs(Math.round(evaluation.absolute))} kcal`;
      return {
        actualText,
        targetText,
        deviationText: `${absStr}${pctPart}`,
        statusText: evaluation.statusLabel,
        cssClass: sevEval.cssClass,
        ...severityMeta
      };
    }

    const roundedAbs = Math.round(evaluation.absolute * 10) / 10;
    const isZero = evaluation.met || Math.abs(roundedAbs) <= 0.001;
    if (isZero && evaluation.met) {
      const zeroStr = Math.abs(roundedAbs) <= 0.001 ? `0.0 ${meta.unit}` : `${evaluation.absolute > 0 ? '+' : '-'}${fmtExactNum(evaluation.absolute)} ${meta.unit}`;
      return {
        actualText,
        targetText,
        deviationText: evaluation.percentage !== null ? `${zeroStr} (${Math.abs(roundedAbs) <= 0.001 ? '0.0%' : formatPercent(evaluation.percentage, 1, true)})` : zeroStr,
        statusText: 'Met',
        cssClass: 'deviation-zero',
        severity: SEVERITY_LEVELS.NONE,
        severityLabel: SEVERITY_LABELS.none,
        severityIcon: SEVERITY_ICONS.none,
        signedViolationPct: signedViolationPct ?? 0,
        signedPercentText: signedPercentText || '0.0%',
        deviationClassification: 'in_band',
        adverseMagnitudePct: 0,
        signedDifference: colorClassification.signedDifference,
        colorOptions: { unavailable: false, inProgress: false }
      };
    }
    const sign = evaluation.absolute > 0 ? '+' : '-';
    return {
      actualText,
      targetText,
      deviationText: `${sign}${fmtExactNum(evaluation.absolute)} ${meta.unit}${pctPart}`,
      statusText: evaluation.statusLabel,
      cssClass: sevEval.cssClass,
      ...severityMeta
    };
  }

  if (evaluation.deviationType === 'shortfall') {
    if (evaluation.met) {
      return {
        actualText,
        targetText,
        deviationText: `0 ${meta.unit} shortfall`,
        statusText: evaluation.statusLabel || 'Met',
        cssClass: 'deviation-zero',
        severity: SEVERITY_LEVELS.NONE,
        severityLabel: SEVERITY_LABELS.none,
        severityIcon: SEVERITY_ICONS.none,
        signedViolationPct: 0,
        signedPercentText: '0.0%',
        deviationClassification: colorClassification.classification,
        adverseMagnitudePct: 0,
        signedDifference: colorClassification.signedDifference,
        colorOptions: { unavailable: false, inProgress: false }
      };
    }
    const pctShort = evaluation.percentage !== null && Number.isFinite(evaluation.percentage)
      ? ` (${formatPercent(evaluation.percentage, 1, false)})`
      : '';
    return {
      actualText,
      targetText,
      deviationText: `${fmtNum(evaluation.absolute)} ${meta.unit} shortfall${pctShort}`,
      statusText: evaluation.statusLabel || 'Shortfall',
      cssClass: sevEval.cssClass,
      ...severityMeta
    };
  }

  if (evaluation.deviationType === 'excess') {
    if (evaluation.met) {
      return {
        actualText,
        targetText,
        deviationText: `0 ${meta.unit} excess`,
        statusText: evaluation.statusLabel || 'Met',
        cssClass: 'deviation-zero',
        severity: SEVERITY_LEVELS.NONE,
        severityLabel: SEVERITY_LABELS.none,
        severityIcon: SEVERITY_ICONS.none,
        signedViolationPct: 0,
        signedPercentText: '0.0%',
        deviationClassification: colorClassification.classification,
        adverseMagnitudePct: 0,
        signedDifference: colorClassification.signedDifference,
        colorOptions: { unavailable: false, inProgress: false }
      };
    }
    const pctExc = evaluation.percentage !== null && Number.isFinite(evaluation.percentage)
      ? ` (${formatPercent(evaluation.percentage, 1, false)})`
      : '';
    return {
      actualText,
      targetText,
      deviationText: `${fmtNum(evaluation.absolute)} ${meta.unit} excess${pctExc}`,
      statusText: evaluation.statusLabel || 'Excess',
      cssClass: sevEval.cssClass,
      ...severityMeta
    };
  }

  // Range met
  return {
    actualText,
    targetText,
    deviationText: 'Within range',
    statusText: evaluation.statusLabel || 'Within range',
    cssClass: 'deviation-zero',
    severity: SEVERITY_LEVELS.NONE,
    severityLabel: SEVERITY_LABELS.none,
    severityIcon: SEVERITY_ICONS.none,
    signedViolationPct: 0,
    signedPercentText: '0.0%',
    deviationClassification: 'in_band',
    adverseMagnitudePct: 0,
    signedDifference: 0,
    colorOptions: { unavailable: false, inProgress: false }
  };
}

/**
 * Pure plain-text formatter for daily solver results.
 * 
 * @param {Object} result - Solver result containing totals, mealResults, and optional deviations
 * @param {Object} [targets] - Target configuration map (all 7 nutrients supported)
 * @param {Array} [customFoods] - Optional custom food entries to include in meal listings
 * @param {Object} [targetModes] - Optional target mode map (e.g. { protein: 'min' })
 * @returns {string} Plain-text formatted daily summary
 */
export function formatDailySummary(result, targets = null, customFoods = [], targetModes = null) {
  if (!result || typeof result !== 'object') {
    return '';
  }

  const resolvedTargets = targets || result.targets || {};

  const totals = result.totals || {
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0
  };

  const mealResults = Array.isArray(result.mealResults) ? result.mealResults : [];
  const cfFoods = Array.isArray(customFoods) ? customFoods : [];
  const hasCanonicalMeals = mealResults.some(m => Boolean(m?.optimizedTotals));

  let cfSummary = result.customFoodTotals || null;
  let effectiveTotals = result.combinedTotals || totals;
  let effectiveDeviations = result.combinedDeviations || result.deviations;

  if (cfFoods.length > 0 && (!result.combinedTotals || hasCanonicalMeals)) {
    cfSummary = summarizeCustomFoodTotals(cfFoods, { meals: mealResults });
    const optItemCount = mealResults.reduce((sum, m) => sum + (Array.isArray(m?.items) ? m.items.length : 0), 0);
    const hasOptBase = optItemCount > 0 || (
      !result.combinedTotals && (totals.calories > 0 || totals.protein > 0 || totals.carbs > 0 || totals.fat > 0)
    );
    effectiveTotals = combineNutrientTotals(totals, cfSummary, hasOptBase ? Math.max(optItemCount, 1) : 0, cfFoods.length);
    effectiveDeviations = null;
  }

  const evaluatedAll = evaluateAllNutrientTargets(effectiveTotals, resolvedTargets, { targetModes });
  const getEval = (key) => {
    const existing = effectiveDeviations?.[key];
    const computed = evaluatedAll[key];
    if (existing && typeof existing === 'object') {
      if ('state' in existing && targets === null && targetModes === null) {
        return existing;
      }
      if (
        !('state' in existing) &&
        computed.state === 'evaluable' &&
        computed.deviationType === 'signed' &&
        typeof existing.absolute === 'number' &&
        Number.isFinite(existing.absolute)
      ) {
        return {
          ...computed,
          absolute: existing.absolute,
          signedDifference: existing.absolute,
          percentage: typeof existing.percentage === 'number' && Number.isFinite(existing.percentage)
            ? existing.percentage
            : computed.percentage
        };
      }
    }
    return computed;
  };

  const calEval = getEval('calories');
  const proEval = getEval('protein');
  const carbEval = getEval('carbs');
  const fatEval = getEval('fat');

  const fmtTargetNum = (ev, fallback = '—') => {
    if (!ev || !ev.configured) return fallback;
    if (ev.mode === TARGET_MODES.RANGE && ev.targetRange) {
      const minStr = ev.targetRange.min !== null ? String(ev.targetRange.min) : '0';
      const maxStr = ev.targetRange.max !== null ? String(ev.targetRange.max) : '∞';
      return `${minStr}–${maxStr}`;
    }
    if (typeof ev.target !== 'number' || !Number.isFinite(ev.target)) return fallback;
    if (ev.nutrient === 'calories') return String(Math.round(ev.target));
    return Number.isInteger(ev.target) ? String(ev.target) : Number(ev.target).toString();
  };

  const calTarget = fmtTargetNum(calEval, '0');
  const proTarget = fmtTargetNum(proEval, '0');
  const carbTarget = fmtTargetNum(carbEval, '0');
  const fatTarget = fmtTargetNum(fatEval, '0');

  const lines = [
    'DAILY SUMMARY',
    ''
  ];

  const hasCustomSummary = Boolean(
    cfSummary && (
      cfSummary.calories > 0 || cfSummary.protein > 0 || cfSummary.carbs > 0 || cfSummary.fat > 0 ||
      cfSummary.caloriesUnknown || cfSummary.proteinUnknown || cfSummary.carbsUnknown || cfSummary.fatUnknown
    )
  );

  if (hasCustomSummary) {
    const cf = cfSummary;
    const cfCalStr = cf.caloriesUnknown
      ? (cf.caloriesHasKnown && cf.calories > 0 ? `≥${Math.round(cf.calories)} kcal` : '—')
      : `${Math.round(cf.calories)} kcal`;
    const pStr = cf.proteinUnknown ? '—' : `${cf.protein.toFixed(1)}g`;
    const cStr = cf.carbsUnknown ? '—' : `${cf.carbs.toFixed(1)}g`;
    const fStr = cf.fatUnknown ? '—' : `${cf.fat.toFixed(1)}g`;
    const totCalStr = typeof effectiveTotals.calories === 'number'
      ? `${effectiveTotals.caloriesUnknown ? '≥' : ''}${Math.round(effectiveTotals.calories)} kcal`
      : '—';
    const totPStr = typeof effectiveTotals.protein === 'number'
      ? `${effectiveTotals.proteinUnknown ? '≥' : ''}${effectiveTotals.protein.toFixed(1)}P`
      : '—P';
    const totCStr = typeof effectiveTotals.carbs === 'number'
      ? `${effectiveTotals.carbsUnknown ? '≥' : ''}${effectiveTotals.carbs.toFixed(1)}C`
      : '—C';
    const totFStr = typeof effectiveTotals.fat === 'number'
      ? `${effectiveTotals.fatUnknown ? '≥' : ''}${effectiveTotals.fat.toFixed(1)}F`
      : '—F';
    lines.push(`TARGET: ${calTarget} kcal | ${proTarget}P | ${carbTarget}C | ${fatTarget}F`);
    lines.push(`CUSTOM FOODS: ${cfCalStr} | ${pStr}P | ${cStr}C | ${fStr}F`);
    lines.push(`OPTIMIZED FOODS: ${Math.round(totals.calories || 0)} kcal | ${(totals.protein || 0).toFixed(1)}P | ${(totals.carbs || 0).toFixed(1)}C | ${(totals.fat || 0).toFixed(1)}F`);
    lines.push(`TOTAL: ${totCalStr} | ${totPStr} | ${totCStr} | ${totFStr}`);
    lines.push('');
  }

  const fmtSummaryMacroVal = (key, isKcal) => {
    const val = effectiveTotals[key];
    if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
      return '—';
    }
    const prefix = effectiveTotals[`${key}Unknown`] ? '≥' : '';
    return `${prefix}${isKcal ? Math.round(val) : val.toFixed(1)}`;
  };

  const formatPrimarySummaryLine = (label, ev, key, isKcal, unit) => {
    const valStr = fmtSummaryMacroVal(key, isKcal);
    if (!ev.configured) {
      return `${label}: ${valStr} ${unit}`;
    }
    const targetDisplay = formatNutrientTarget(ev, { includeUnit: false });
    if (ev.state === 'unevaluable') {
      return `${label}: ${valStr} / ${targetDisplay} ${unit} (${ev.statusLabel.toLowerCase()})`;
    }
    if (ev.deviationType === 'signed' && ev.percentage !== null) {
      const devFormatted = isKcal
        ? formatCalorieDeviation(ev.absolute, ev.percentage)
        : formatMacroDeviation(ev.absolute, ev.percentage);
      return `${label}: ${valStr} / ${targetDisplay} ${unit} ${devFormatted}`;
    }
    const fmtEv = formatNutrientEvaluation(ev);
    return `${label}: ${valStr} / ${targetDisplay} ${unit} — ${fmtEv.statusText} (${fmtEv.deviationText})`;
  };

  lines.push(formatPrimarySummaryLine('Calories', calEval, 'calories', true, 'kcal'));
  lines.push(formatPrimarySummaryLine('Protein', proEval, 'protein', false, 'g'));
  lines.push(formatPrimarySummaryLine('Carbs', carbEval, 'carbs', false, 'g'));
  lines.push(formatPrimarySummaryLine('Fat', fatEval, 'fat', false, 'g'));

  const hasSecondaryInfo = ADDITIONAL_NUTRIENTS.some(
    k => effectiveTotals[k] !== undefined || effectiveTotals[`${k}Unknown`] !== undefined || getEval(k).configured
  );
  if (hasSecondaryInfo) {
    ADDITIONAL_NUTRIENTS.forEach(k => {
      const meta = NUTRIENT_META[k];
      const ev = getEval(k);
      const val = effectiveTotals[k];
      const isUnknown = Boolean(effectiveTotals[`${k}Unknown`]);
      const hasVal = val !== null && val !== undefined && typeof val === 'number' && Number.isFinite(val);
      const valStr = hasVal ? `${isUnknown ? '≥' : ''}${formatCleanNutrient(val, { decimals: 1 })}` : '—';

      if (!ev.configured) {
        if (!hasVal) {
          lines.push(`${meta.label}: —`);
        } else {
          const note = isUnknown ? ' (partial)' : '';
          lines.push(`${meta.label}: ${valStr} ${meta.unit}${note}`);
        }
        return;
      }

      const tgtStr = formatNutrientTarget(ev, { includeUnit: true });
      if (ev.state === 'unevaluable') {
        lines.push(`${meta.label}: ${hasVal ? `${valStr} ${meta.unit}` : '—'} / ${tgtStr} (${ev.statusLabel.toLowerCase()})`);
        return;
      }
      const fmtEv = formatNutrientEvaluation(ev);
      lines.push(`${meta.label}: ${valStr} ${meta.unit} / ${tgtStr} — ${fmtEv.statusText} (${fmtEv.deviationText})`);
    });
  }

  const formatSecondarySuffix = (entry) => {
    const parts = [];
    ADDITIONAL_NUTRIENTS.forEach(k => {
      const val = entry?.[k];
      if (typeof val === 'number' && Number.isFinite(val)) {
        const meta = NUTRIENT_META[k];
        parts.push(`${formatCleanNutrient(val, { decimals: 1 })}${meta.unit} ${meta.shortLabel}`);
      }
    });
    return parts.length > 0 ? ` — ${parts.join(' / ')}` : '';
  };

  mealResults.forEach(meal => {
    lines.push('');
    lines.push((meal.name || 'MEAL').toUpperCase());

    const useExistingMealCombined = cfFoods.length === 0 && Boolean(meal.combinedTotals);
    const mealResolved = useExistingMealCombined
      ? {
          assignedCustom: [],
          optimizedTotals: meal.optimizedTotals || meal.combinedTotals,
          customFoodTotals: meal.customFoodTotals || summarizeCustomFoodTotals([], { meals: mealResults }),
          combinedTotals: meal.combinedTotals,
          targetCalories: typeof meal.targetCalories === 'number' ? meal.targetCalories : null,
          remainingTargetCalories: typeof meal.remainingTargetCalories === 'number' ? meal.remainingTargetCalories : null
        }
      : resolveMealTotals(meal, cfFoods, mealResults);

    const items = Array.isArray(meal.items) ? meal.items : [];
    items.forEach(item => {
      const mode = resolveFoodQuantityMode(item);
      const servings = typeof item.servings === 'number' ? item.servings : 0;
      const cal = typeof item.calories === 'number' ? Math.round(item.calories) : 0;
      const p = formatItemMacro(item.protein);
      const c = formatItemMacro(item.carbs);
      const f = formatItemMacro(item.fat);

      if (mode === QUANTITY_MODES.DISCRETE) {
        const servingText = formatServingLabel(servings, 2);
        lines.push(`${item.name} — ${servingText} — ${cal} kcal — ${p}P / ${c}C / ${f}F${formatSecondarySuffix(item)}`);
      } else {
        const servingsFormatted = servings.toFixed(2);
        const servingWord = Math.abs(servings - 1.0) < 0.001 ? 'serving' : 'servings';
        const qty = typeof item.quantity === 'number'
          ? item.quantity
          : (typeof item.displayQuantity === 'number' ? item.displayQuantity : servings * (item.servingSize || 100));
        const qtyStr = formatQuantity(qty);
        const unit = item.unit || 'g';
        lines.push(`${item.name} — ${servingsFormatted} ${servingWord} (${qtyStr} ${unit}) — ${cal} kcal — ${p}P / ${c}C / ${f}F${formatSecondarySuffix(item)}`);
      }
    });

    // Include custom foods assigned to this meal
    const mealCustom = mealResolved.assignedCustom;
    mealCustom.forEach(cf => {
      const cal = typeof cf.calories === 'number' ? Math.round(cf.calories) : '—';
      const p = typeof cf.protein === 'number' ? formatItemMacro(cf.protein) : '—';
      const c = typeof cf.carbs === 'number' ? formatItemMacro(cf.carbs) : '—';
      const f = typeof cf.fat === 'number' ? formatItemMacro(cf.fat) : '—';
      const mode = resolveFoodQuantityMode(cf);
      let qtyText;
      if (mode === QUANTITY_MODES.DISCRETE) {
        const servSize = resolveServingSize(cf);
        const effServings = typeof cf.servings === 'number'
          ? cf.servings
          : (servSize && typeof cf.amount === 'number' ? cf.amount / servSize : (typeof cf.amount === 'number' ? cf.amount : 1));
        qtyText = formatServingLabel(effServings, 2);
      } else {
        const amt = typeof cf.amount === 'number' ? formatQuantity(cf.amount) : '1';
        const unit = cf.unit || 'g';
        qtyText = `${amt} ${unit}`;
      }
      lines.push(`Custom · ${cf.name} — ${qtyText} — ${cal} kcal — ${p}P / ${c}C / ${f}F${formatSecondarySuffix(cf)}`);
    });

    const hasMealContent = items.length > 0 || mealCustom.length > 0 || (useExistingMealCombined && (meal.customFoodCount || 0) > 0);
    if (hasMealContent) {
      const mt = mealResolved.combinedTotals;
      const calVal = typeof mt.calories === 'number'
        ? `${mt.caloriesUnknown ? '≥' : ''}${Math.round(mt.calories)}`
        : '—';
      const calScope = typeof mealResolved.targetCalories === 'number'
        ? `${calVal} / ${Math.round(mealResolved.targetCalories)} kcal`
        : `${calVal} kcal`;
      const fmtMacro = (k) => (typeof mt[k] === 'number' ? `${mt[`${k}Unknown`] ? '≥' : ''}${formatItemMacro(mt[k])}` : '—');
      lines.push(`Meal Total: ${calScope} — ${fmtMacro('protein')}P / ${fmtMacro('carbs')}C / ${fmtMacro('fat')}F`);

      const hasMealCustom = mealCustom.length > 0 || (useExistingMealCombined && (meal.customFoodCount || 0) > 0);
      if (hasMealCustom && typeof mealResolved.remainingTargetCalories === 'number') {
        const optCal = typeof mealResolved.optimizedTotals?.calories === 'number'
          ? Math.round(mealResolved.optimizedTotals.calories)
          : 0;
        const cfTot = mealResolved.customFoodTotals;
        const cfCalStr = cfTot?.caloriesUnknown
          ? (cfTot.caloriesHasKnown && cfTot.calories > 0 ? `≥${Math.round(cfTot.calories)} kcal` : '—')
          : `${Math.round(cfTot?.calories || 0)} kcal`;
        lines.push(`Optimized: ${optCal} / ${Math.round(mealResolved.remainingTargetCalories)} kcal · Custom: ${cfCalStr}`);
      }
    }
  });

  // Include unassigned custom foods (not linked to any meal)
  const unassigned = getUnassignedCustomFoods(cfFoods, mealResults);
  if (unassigned.length > 0) {
    lines.push('');
    lines.push('CUSTOM FOODS (UNASSIGNED)');
    unassigned.forEach(cf => {
      const cal = typeof cf.calories === 'number' ? Math.round(cf.calories) : '—';
      const p = typeof cf.protein === 'number' ? formatItemMacro(cf.protein) : '—';
      const c = typeof cf.carbs === 'number' ? formatItemMacro(cf.carbs) : '—';
      const f = typeof cf.fat === 'number' ? formatItemMacro(cf.fat) : '—';
      const mode = resolveFoodQuantityMode(cf);
      let qtyText;
      if (mode === QUANTITY_MODES.DISCRETE) {
        const servSize = resolveServingSize(cf);
        const effServings = typeof cf.servings === 'number'
          ? cf.servings
          : (servSize && typeof cf.amount === 'number' ? cf.amount / servSize : (typeof cf.amount === 'number' ? cf.amount : 1));
        qtyText = formatServingLabel(effServings, 2);
      } else {
        const amt = typeof cf.amount === 'number' ? formatQuantity(cf.amount) : '1';
        const unit = cf.unit || 'g';
        qtyText = `${amt} ${unit}`;
      }
      lines.push(`Custom · ${cf.name} — ${qtyText} — ${cal} kcal — ${p}P / ${c}C / ${f}F${formatSecondarySuffix(cf)}`);
    });
  }

  return lines.join('\n');
}

// ── Shared Nutritional & Statistical Formatting Helpers ──────────────────────────

const COL_W = 14;   // label column width
const pad  = (s, w = COL_W) => String(s).padEnd(w);
const sep  = (char = '─', len = 72) => char.repeat(len);

/** Format a numeric value; kcal rounded to integer, macros to 1 dp */
const fv = (v, isKcal) => {
  if (v === null || v === undefined || (typeof v === 'number' && isNaN(v))) return '—';
  return isKcal ? Math.round(v).toLocaleString() : Number(v).toFixed(1);
};

/**
 * Build a compact stat block for one nutrient.
 * Returns an array of lines.
 */
const buildStatBlock = (label, stat, unit, isKcal = false) => {
  if (!stat || stat.n === 0 || stat.mean === null) {
    return [`${pad(label)}n=0  (no data)`];
  }

  const u   = unit ? ` ${unit}` : '';
  const obs = stat.n;
  const mn  = fv(stat.mean,   isKcal);
  const med = fv(stat.median, isKcal);
  const sd  = stat.sd !== null ? fv(stat.sd, isKcal) : '—';
  const mi  = fv(stat.min,  isKcal);
  const mx  = fv(stat.max,  isKcal);
  const rng = (stat.min !== null && stat.max !== null)
    ? `${mi}–${mx}${u}`
    : '—';

  let diffStr = '—';
  let pctStr  = '—';
  let tgtStr  = '—';
  if (stat.target !== null && stat.difference !== null) {
    tgtStr  = `${fv(stat.target, isKcal)}${u}`;
    const sign = stat.difference >= 0 ? '+' : '';
    diffStr = `${sign}${fv(stat.difference, isKcal)}${u}`;
    pctStr  = stat.percentDifference !== null
      ? formatPercent(stat.percentDifference, 2, true)
      : '—';
  }

  return [
    `${pad(label)}n=${obs}  mean=${mn}${u}  median=${med}${u}  SD=${sd}${u}`,
    `${pad('')}min=${mi}${u}  max=${mx}${u}  range=${rng}`,
    `${pad('')}target=${tgtStr}  diff=${diffStr}  %diff=${pctStr}`
  ];
};

/**
 * Derive per-observation calorie-from-macro values and compute stats inline.
 */
const derivedCalStats = (statsObj, key, kcalPerG) => {
  const src = statsObj?.[key];
  if (!src || src.n === 0 || src.mean === null) return null;

  const scale = (v) => (v !== null ? v * kcalPerG : null);
  const tgt  = src.target !== null ? src.target * kcalPerG : null;
  const diff = src.difference !== null ? src.difference * kcalPerG : null;
  const pct  = src.percentDifference;

  return {
    n:                src.n,
    mean:             scale(src.mean),
    median:           scale(src.median),
    sd:               scale(src.sd),
    min:              scale(src.min),
    max:              scale(src.max),
    target:           tgt,
    difference:       diff,
    percentDifference: pct
  };
};

/**
 * Derives macro calorie split lines based on mean intakes.
 */
const getMacroSplitLines = (intakeStats) => {
  if (!intakeStats) return [];
  const avgC = intakeStats.carbs?.mean  ?? null;
  const avgF = intakeStats.fat?.mean    ?? null;
  const avgP = intakeStats.protein?.mean ?? null;

  if (avgC !== null && avgF !== null && avgP !== null) {
    const kcalC    = avgC * 4;
    const kcalF    = avgF * 9;
    const kcalP    = avgP * 4;
    const kcalTot  = kcalC + kcalF + kcalP;
    if (kcalTot > 0) {
      return [
        sep(),
        'MACRO CALORIE SPLIT (based on mean intakes)',
        sep(),
        `${'Carbs (4 kcal/g)'.padEnd(22)}avg ${fv(kcalC, true)} kcal/day  (${formatPercent((kcalC / kcalTot) * 100, 1)})`,
        `${'Fat (9 kcal/g)'.padEnd(22)}avg ${fv(kcalF, true)} kcal/day  (${formatPercent((kcalF / kcalTot) * 100, 1)})`,
        `${'Protein (4 kcal/g)'.padEnd(22)}avg ${fv(kcalP, true)} kcal/day  (${formatPercent((kcalP / kcalTot) * 100, 1)})`,
        `${'Total from macros'.padEnd(22)}avg ${fv(kcalTot, true)} kcal/day`
      ];
    }
  }
  return [];
};

/**
 * Formats a comprehensive plain-text statistical summary of weight trend and nutritional history
 * for clipboard export. Covers ALL logged intake (no window limit) and outputs every
 * descriptive stat: n, mean, median, SD, min, max, range, diff, % diff, plus
 * calorie-contribution rows for each macro.
 *
 * @param {Object} [options={}]
 * @param {Object} [options.weightHistory] - Weight entries keyed by YYYY-MM-DD
 * @param {Object} [options.intakeHistory] - Intake entries keyed by YYYY-MM-DD
 * @param {Object} [options.targets] - Daily nutrient targets (calories, protein, carbs, fat)
 * @param {number} [options.windowDays] - Ignored — all history is used; kept for API compat
 * @param {string} [options.referenceDate] - YYYY-MM-DD reference date (defaults to today)
 * @returns {string} Formatted plain-text summary
 */
export function formatWeightAndNutritionSummary({
  weightHistory = {},
  intakeHistory = {},
  targets = null,
  _windowDays,        // kept for API compatibility — ignored; we always use full history
  referenceDate = null
} = {}) {
  const refDate = referenceDate || getLocalDateString();

  // ── Weight metrics ──────────────────────────────────────────────────────────
  const curW    = calculateCurrentWeight(weightHistory, refDate);
  const avg7    = calculateMovingAverage(weightHistory, 7,  refDate);
  const avg14   = calculateMovingAverage(weightHistory, 14, refDate);
  const trend = calculateWeightTrend(weightHistory, {
    windowDays: 14, minObservations: 3, referenceDate: refDate
  });
  const trendRate = trend ? trend.ratePerWeek : null;

  const wFmt = (v) => (v !== null ? `${v.toFixed(1)} lb` : '—');
  let rateDisplay = '—';
  if (trendRate !== null) {
    const sign = trendRate > 0.001 ? '+' : '';
    rateDisplay = `${sign}${trendRate.toFixed(2)} lb/wk`;
  }

  // ── Intake stats over ALL history (windowDays = null) ────────────────────────
  const intakeStats = calculateIntakeStats(intakeHistory, null, refDate, targets);

  // ── Macro calorie split (based on mean intakes) ──────────────────────────────
  const macroSplitLines = getMacroSplitLines(intakeStats);

  // ── Assemble lines ──────────────────────────────────────────────────────────
  const lines = [
    'WEIGHT & NUTRITIONAL SUMMARY',
    '',
    sep(),
    'WEIGHT TREND',
    sep(),
    `Current:    ${wFmt(curW)}`,
    `7-Day Avg:  ${wFmt(avg7)}`,
    `14-Day Avg: ${wFmt(avg14)}`,
    `Rate:       ${rateDisplay}`,
  ];

  if (trend !== null) {
    const fmtSign = (v) => {
      if (typeof v !== 'number' || isNaN(v)) return '—';
      const s = Math.abs(v) < 0.0001 ? 0 : v;
      return `${s > 0.001 ? '+' : s < -0.001 ? '−' : ''}${Math.abs(s).toFixed(2)}`;
    };

    lines.push(`Observations: n = ${trend.observationCount} (df = ${trend.degreesOfFreedom})`);
    lines.push(`HAC Bandwidth: L = ${trend.bandwidth}${trend.isSmallSample ? ' (Small-sample HAC estimate)' : ''}`);
    lines.push('');
    lines.push('Newey-West Uncertainty (95% CI):');
    lines.push(`  HAC SE: ${trend.standardErrorPerWeek.toFixed(2)} lb/wk | 95% CI: [${fmtSign(trend.confidenceInterval95.lower)} to ${fmtSign(trend.confidenceInterval95.upper)}] lb/wk (bandwidth L = ${trend.bandwidth})`);

    if (trend.sensitivity) {
      lines.push('');
      lines.push('Slope Sensitivity (Leave-One-Out):');
      lines.push(`  Full sample:    ${fmtSign(trend.sensitivity.fullSlope)} lb/wk`);
      lines.push(`  LOO range:      ${fmtSign(trend.sensitivity.minSlope)} to ${fmtSign(trend.sensitivity.maxSlope)} lb/wk`);
      lines.push(`  Median LOO:     ${fmtSign(trend.sensitivity.medianSlope)} lb/wk`);
      lines.push(`  Without latest: ${trend.sensitivity.withoutLatestSlope !== null ? `${fmtSign(trend.sensitivity.withoutLatestSlope)} lb/wk` : '—'}`);
      if (trend.sensitivity.mostInfluential) {
        const mi = trend.sensitivity.mostInfluential;
        const miDateStr = mi.date ? formatDateMMDDYYYY(mi.date) : `obs #${mi.index + 1}`;
        lines.push(`  Most influential: ${miDateStr} (${mi.weight.toFixed(1)} lb, slope ${fmtSign(mi.slope)} lb/wk, Δ ${fmtSign(mi.deltaSlope)} lb/wk)`);
      }
    }

    lines.push('');
    lines.push(`Observed weight slope: ${fmtSign(trend.ratePerWeek)} lb/week.`);
    lines.push('Short-term slope is sensitive to individual observations.');
    lines.push('Interpretation of tissue change requires additional observations.');
  }

  if (!intakeStats || intakeStats.distinctDays === 0) {
    lines.push('');
    lines.push(sep());
    lines.push('NUTRITIONAL STATISTICS');
    lines.push(sep());
    lines.push('No intake snapshots recorded.');
    return lines.join('\n');
  }

  const totalObs = intakeStats.calories?.n ?? intakeStats.distinctDays;
  lines.push('');
  lines.push(sep());
  lines.push(`NUTRITIONAL STATISTICS  (n=${totalObs} logged days, all history)`);
  lines.push(sep());
  lines.push('');

  // Calories
  lines.push('── CALORIES ──');
  buildStatBlock('Calories', intakeStats.calories, 'kcal', true).forEach(l => lines.push(l));

  // Cals from carbs
  lines.push('');
  lines.push('── CALORIES FROM CARBS ──');
  buildStatBlock('Cals·Carbs', derivedCalStats(intakeStats, 'carbs', 4), 'kcal', true).forEach(l => lines.push(l));

  // Cals from fat
  lines.push('');
  lines.push('── CALORIES FROM FAT ──');
  buildStatBlock('Cals·Fat', derivedCalStats(intakeStats, 'fat', 9), 'kcal', true).forEach(l => lines.push(l));

  // Cals from protein
  lines.push('');
  lines.push('── CALORIES FROM PROTEIN ──');
  buildStatBlock('Cals·Protein', derivedCalStats(intakeStats, 'protein', 4), 'kcal', true).forEach(l => lines.push(l));

  // Carbs
  lines.push('');
  lines.push('── CARBOHYDRATES ──');
  buildStatBlock('Carbs', intakeStats.carbs, 'g').forEach(l => lines.push(l));

  // Fat
  lines.push('');
  lines.push('── FAT ──');
  buildStatBlock('Fat', intakeStats.fat, 'g').forEach(l => lines.push(l));

  // Protein
  lines.push('');
  lines.push('── PROTEIN ──');
  buildStatBlock('Protein', intakeStats.protein, 'g').forEach(l => lines.push(l));

  // Dietary Fiber
  lines.push('');
  lines.push('── DIETARY FIBER ──');
  buildStatBlock('Fiber', intakeStats.fiber, 'g').forEach(l => lines.push(l));

  // Sodium
  lines.push('');
  lines.push('── SODIUM ──');
  buildStatBlock('Sodium', intakeStats.sodium, 'mg').forEach(l => lines.push(l));

  // Potassium
  lines.push('');
  lines.push('── POTASSIUM ──');
  buildStatBlock('Potassium', intakeStats.potassium, 'mg').forEach(l => lines.push(l));

  // Macro split
  if (macroSplitLines.length > 0) {
    lines.push('');
    macroSplitLines.forEach(l => lines.push(l));
  }

  return lines.join('\n');
}

/**
 * Formats a plain-text summary of current weight trend statistics and
 * tab-separated longitudinal history for clipboard export.
 */
export function formatWeightTrendAndHistorySummary({
  weightHistory = {},
  intakeHistory = {},
  referenceDate = null,
  windowDays = 14
} = {}) {
  const refDate = referenceDate || getLocalDateString();
  const trend = calculateWeightTrend(weightHistory, {
    windowDays,
    minObservations: 3,
    referenceDate: refDate
  });

  const lines = [
    'WEIGHT TREND',
    ''
  ];

  const formatSigned = (v) => {
    if (typeof v !== 'number' || isNaN(v)) return '—';
    const s = Math.abs(v) < 0.0001 ? 0 : v;
    const sign = s < 0 ? '−' : s > 0 ? '+' : '';
    return `${sign}${Math.abs(s).toFixed(2)}`;
  };

  if (trend !== null) {
    lines.push(`Weight slope: ${formatSigned(trend.ratePerWeek)} lb/week`);
    lines.push('');
    lines.push(`n = ${trend.observationCount}`);
    lines.push(`HAC bandwidth = ${trend.bandwidth}`);
    if (trend.isSmallSample) {
      lines.push('Small-sample HAC estimate');
    }
    lines.push(`HAC SE = ${trend.standardErrorPerWeek.toFixed(2)} lb/week`);
    lines.push(`95% CI = ${formatSigned(trend.confidenceInterval95.lower)} to ${formatSigned(trend.confidenceInterval95.upper)} lb/week`);

    if (trend.sensitivity) {
      lines.push('');
      lines.push('Slope sensitivity:');
      lines.push(`Full sample:       ${formatSigned(trend.sensitivity.fullSlope)} lb/week`);
      lines.push(`LOO range:         ${formatSigned(trend.sensitivity.minSlope)} to ${formatSigned(trend.sensitivity.maxSlope)} lb/week`);
      lines.push(`Median LOO:        ${formatSigned(trend.sensitivity.medianSlope)} lb/week`);
      lines.push(`Without latest:    ${trend.sensitivity.withoutLatestSlope !== null ? `${formatSigned(trend.sensitivity.withoutLatestSlope)} lb/week` : '—'}`);
      if (trend.sensitivity.mostInfluential) {
        const mi = trend.sensitivity.mostInfluential;
        const miDateStr = mi.date ? formatDateMMDDYYYY(mi.date) : `obs #${mi.index + 1}`;
        lines.push(`Most influential:  ${miDateStr} (${mi.weight.toFixed(1)} lb, without: ${formatSigned(mi.slope)} lb/wk)`);
      }
    }

    lines.push('');
    lines.push(`Observed weight slope: ${formatSigned(trend.ratePerWeek)} lb/week.`);
    lines.push('Short-term slope is sensitive to individual observations.');
    lines.push('Interpretation of tissue change requires additional observations.');
    lines.push('');
    lines.push(`Observations: n = ${trend.observationCount}`);
    lines.push(`Degrees of freedom: ${trend.degreesOfFreedom}`);

    if (windowDays === 14) {
      const trend30 = calculateWeightTrend(weightHistory, {
        windowDays: 30,
        minObservations: 3,
        referenceDate: refDate
      });

      if (trend30 !== null) {
        lines.push('');
        lines.push('30-DAY OBSERVED WEIGHT SLOPE (EXTENDED)');
        lines.push(`Slope: ${formatSigned(trend30.ratePerWeek)} lb/week`);
        lines.push(`n = ${trend30.observationCount}, HAC bandwidth = ${trend30.bandwidth} (df = ${trend30.degreesOfFreedom})`);
        lines.push(`HAC SE = ${trend30.standardErrorPerWeek.toFixed(2)} lb/week`);
        lines.push(`95% CI = ${formatSigned(trend30.confidenceInterval95.lower)} to ${formatSigned(trend30.confidenceInterval95.upper)} lb/week`);
        if (trend30.sensitivity) {
          lines.push(`Without latest:    ${trend30.sensitivity.withoutLatestSlope !== null ? `${formatSigned(trend30.sensitivity.withoutLatestSlope)} lb/week` : '—'}`);
          lines.push(`LOO range:         ${formatSigned(trend30.sensitivity.minSlope)} to ${formatSigned(trend30.sensitivity.maxSlope)} lb/week (median: ${formatSigned(trend30.sensitivity.medianSlope)} lb/wk)`);
        }
      }
    }
  } else {
    const validObs = getWeightObservations(weightHistory, windowDays, refDate);
    lines.push('Estimated rate: unavailable');
    lines.push('Reason: insufficient weight observations');
    lines.push(`Observations: n = ${validObs.length}`);
    lines.push('Minimum required: 3');
  }

  lines.push('');
  lines.push('LONGITUDINAL HISTORY');

  const rows = getCombinedHistoryRows(weightHistory, intakeHistory);
  lines.push(`${rows.length} ${rows.length === 1 ? 'DAY' : 'DAYS'}`);
  lines.push(['DATE', 'WEIGHT (LB)', 'KCAL', 'PROTEIN', 'CARBS', 'FAT', 'FIBER', 'SODIUM', 'POTASSIUM'].join('\t'));

  for (const r of rows) {
    const displayDate = formatDateMMDDYYYY(r.date);
    const wStr = r.hasWeight ? `${r.weight.toFixed(1)}` : '—';
    const calStr = r.hasIntake && typeof r.calories === 'number' ? `${Math.round(r.calories)}` : '—';
    const proStr = r.hasIntake && typeof r.protein === 'number' ? `${r.protein.toFixed(1)}g` : '—';
    const carbStr = r.hasIntake && typeof r.carbs === 'number' ? `${r.carbs.toFixed(1)}g` : '—';
    const fatStr = r.hasIntake && typeof r.fat === 'number' ? `${r.fat.toFixed(1)}g` : '—';
    const fibStr = r.hasIntake && typeof r.fiber === 'number'
      ? `${r.fiberUnknown ? '≥' : ''}${r.fiber.toFixed(1)}g`
      : '—';
    const naStr = r.hasIntake && typeof r.sodium === 'number'
      ? `${r.sodiumUnknown ? '≥' : ''}${formatCleanNutrient(r.sodium, { decimals: 1 })}mg`
      : '—';
    const kStr = r.hasIntake && typeof r.potassium === 'number'
      ? `${r.potassiumUnknown ? '≥' : ''}${formatCleanNutrient(r.potassium, { decimals: 1 })}mg`
      : '—';

    lines.push([displayDate, wStr, calStr, proStr, carbStr, fatStr, fibStr, naStr, kStr].join('\t'));
  }

  return lines.join('\n');
}

/**
 * Formats a plain-text comparison between two aligned calendar windows.
 * Distinguishes calendar days from logged observations.
 *
 * @param {Object} trendOrIntakeHistory - calculateNutritionalTrendComparison result or intake history
 * @param {Object} [options={}] - Options passed to calculateNutritionalTrendComparison if history given
 * @returns {string} Plain-text trend comparison summary
 */
export function formatNutritionalTrendComparison(trendOrIntakeHistory, options = {}) {
  let trend = trendOrIntakeHistory;
  if (trend && !trend.windows && typeof trend === 'object') {
    trend = calculateNutritionalTrendComparison(trendOrIntakeHistory, options);
  }
  if (!trend || !trend.windows) return '';

  const W = trend.calendarDays;
  const lines = [
    `${W}-DAY COMPARISON`,
    '',
    `Current:  ${formatDateMMDDYYYY(trend.current.startDate)} to ${formatDateMMDDYYYY(trend.current.endDate)} (${trend.current.loggedDays} logged day${trend.current.loggedDays === 1 ? '' : 's'})`,
    `Previous: ${formatDateMMDDYYYY(trend.previous.startDate)} to ${formatDateMMDDYYYY(trend.previous.endDate)} (${trend.previous.loggedDays} logged day${trend.previous.loggedDays === 1 ? '' : 's'})`,
    ''
  ];

  const nutrients = [
    { key: 'calories', label: 'Calories', unit: 'kcal' },
    { key: 'protein', label: 'Protein', unit: 'g' },
    { key: 'carbs', label: 'Carbs', unit: 'g' },
    { key: 'fat', label: 'Fat', unit: 'g' },
    { key: 'fiber', label: 'Fiber', unit: 'g' },
    { key: 'sodium', label: 'Sodium', unit: 'mg' },
    { key: 'potassium', label: 'Potassium', unit: 'mg' }
  ];

  nutrients.forEach(n => {
    const d = trend.deltas?.[n.key];
    const curMean = trend.current.stats[n.key]?.mean;
    const prevMean = trend.previous.stats[n.key]?.mean;
    const curStr = curMean !== null && !isNaN(curMean) ? `${Math.round(curMean)} ${n.unit}` : '—';
    const prevStr = prevMean !== null && !isNaN(prevMean) ? `${Math.round(prevMean)} ${n.unit}` : '—';
    let deltaStr = '—';
    if (d && d.deltaMean !== null && !isNaN(d.deltaMean)) {
      const sign = d.deltaMean > 0 ? '+' : '';
      const pctStr = d.percentChange !== null && !isNaN(d.percentChange)
        ? ` (${formatPercent(d.percentChange, 1, true)})`
        : '';
      deltaStr = `${sign}${d.deltaMean.toFixed(1)} ${n.unit}${pctStr}`;
    }
    lines.push(`${n.label.padEnd(10)} Current: ${curStr} | Previous: ${prevStr} | Change: ${deltaStr}`);
  });

  return lines.join('\n');
}

/**
 * Formats a plain-text summary of nutritional trend statistics and
 * comparison across aligned windows for clipboard export.
 *
 * @param {Object} [options={}]
 * @param {Object} [options.intakeHistory={}] - Intake entries keyed by YYYY-MM-DD
 * @param {Object|null} [options.targets=null] - Daily nutrient targets (calories, protein, carbs, fat)
 * @param {number} [options.windowDays=7] - Calendar window span in days (e.g. 7, 14, 30)
 * @param {string|null} [options.referenceDate=null] - Reference end date (YYYY-MM-DD)
 * @returns {string} Plain-text nutritional trend summary
 */
export function formatNutritionalTrendSummary({
  intakeHistory = {},
  targets = null,
  windowDays = 7,
  referenceDate = null
} = {}) {
  const refDate = referenceDate || getLocalDateString();
  const W = (typeof windowDays === 'number' && windowDays > 0) ? windowDays : 7;
  const intakeStats = calculateIntakeStats(intakeHistory, W, refDate, targets);

  const lines = [
    'NUTRITIONAL TREND SUMMARY',
    ''
  ];

  if (!intakeStats || intakeStats.distinctDays === 0) {
    lines.push(sep());
    lines.push(`${W}-DAY WINDOW · 0 logged days`);
    lines.push(sep());
    lines.push('No intake snapshots recorded in this period.');
    return lines.join('\n');
  }

  const distinctDays = intakeStats.distinctDays;

  lines.push(sep());
  lines.push(`DAILY INTAKE STATISTICS (${W}-day calendar window · ${distinctDays} logged day${distinctDays === 1 ? '' : 's'})`);
  lines.push(sep());
  lines.push('');

  // Calories
  lines.push('── CALORIES ──');
  buildStatBlock('Calories', intakeStats.calories, 'kcal', true).forEach(l => lines.push(l));

  // Energy balance heuristic (matching UI calculation)
  if (intakeStats.calories?.mean !== null && intakeStats.calories?.target !== null) {
    const deltaE = intakeStats.calories.difference;
    if (deltaE !== null && !isNaN(deltaE)) {
      const deltaWEnergy = (7 * deltaE) / 3500;
      const signW = deltaWEnergy > 0.001 ? '+' : deltaWEnergy < -0.001 ? '−' : '';
      lines.push('');
      lines.push('Energy balance heuristic:');
      lines.push(`  Theoretical weight change: ${signW}${Math.abs(deltaWEnergy).toFixed(2)} lb/week`);
      lines.push('  (theoretical 3,500 kcal/lb equivalence; not an estimate of actual tissue gain)');
    }
  }

  // Cals from carbs
  lines.push('');
  lines.push('── CALORIES FROM CARBS ──');
  buildStatBlock('Cals·Carbs', derivedCalStats(intakeStats, 'carbs', 4), 'kcal', true).forEach(l => lines.push(l));

  // Cals from fat
  lines.push('');
  lines.push('── CALORIES FROM FAT ──');
  buildStatBlock('Cals·Fat', derivedCalStats(intakeStats, 'fat', 9), 'kcal', true).forEach(l => lines.push(l));

  // Cals from protein
  lines.push('');
  lines.push('── CALORIES FROM PROTEIN ──');
  buildStatBlock('Cals·Protein', derivedCalStats(intakeStats, 'protein', 4), 'kcal', true).forEach(l => lines.push(l));

  // Carbs
  lines.push('');
  lines.push('── CARBOHYDRATES ──');
  buildStatBlock('Carbs', intakeStats.carbs, 'g').forEach(l => lines.push(l));

  // Fat
  lines.push('');
  lines.push('── FAT ──');
  buildStatBlock('Fat', intakeStats.fat, 'g').forEach(l => lines.push(l));

  // Protein
  lines.push('');
  lines.push('── PROTEIN ──');
  buildStatBlock('Protein', intakeStats.protein, 'g').forEach(l => lines.push(l));

  // Dietary Fiber
  lines.push('');
  lines.push('── DIETARY FIBER ──');
  buildStatBlock('Fiber', intakeStats.fiber, 'g').forEach(l => lines.push(l));

  // Sodium
  lines.push('');
  lines.push('── SODIUM ──');
  buildStatBlock('Sodium', intakeStats.sodium, 'mg').forEach(l => lines.push(l));

  // Potassium
  lines.push('');
  lines.push('── POTASSIUM ──');
  buildStatBlock('Potassium', intakeStats.potassium, 'mg').forEach(l => lines.push(l));

  // Macro split
  const macroSplitLines = getMacroSplitLines(intakeStats);
  if (macroSplitLines.length > 0) {
    lines.push('');
    macroSplitLines.forEach(l => lines.push(l));
  }

  // ── Aligned Comparison Window Trend Statistics ──
  const comparisonText = formatNutritionalTrendComparison(intakeHistory, {
    windowDays: W,
    referenceDate: refDate,
    fallbackTargets: targets
  });

  if (comparisonText) {
    lines.push('');
    lines.push(sep());
    lines.push(`TREND COMPARISON (${W}-DAY ALIGNED WINDOWS)`);
    lines.push(sep());
    lines.push(comparisonText);
  }

  // ── Tab-Separated Statistical Breakdown ──
  lines.push('');
  lines.push(sep());
  lines.push(`STATISTICAL BREAKDOWN (${W}-day window · ${distinctDays} logged day${distinctDays === 1 ? '' : 's'})`);
  lines.push(sep());
  lines.push(['METRIC', 'MEAN', 'SD (±)', 'MEDIAN', 'MIN–MAX', 'TARGET', '% DIFF', 'N'].join('\t'));

  const metrics = [
    { key: 'calories', label: 'CALORIES', unit: 'kcal', isKcal: true },
    { key: 'carbs', label: 'CARBS', unit: 'g', isKcal: false },
    { key: 'fat', label: 'FAT', unit: 'g', isKcal: false },
    { key: 'protein', label: 'PROTEIN', unit: 'g', isKcal: false },
    { key: 'fiber', label: 'FIBER', unit: 'g', isKcal: false },
    { key: 'sodium', label: 'SODIUM', unit: 'mg', isKcal: false },
    { key: 'potassium', label: 'POTASSIUM', unit: 'mg', isKcal: false }
  ];

  metrics.forEach(m => {
    const s = intakeStats[m.key];
    if (!s || s.n === 0 || s.mean === null) {
      lines.push([m.label, '—', '—', '—', '—', '—', '—', '0'].join('\t'));
      return;
    }
    const mn = `${fv(s.mean, m.isKcal)} ${m.unit}`;
    const sd = s.sd !== null ? `±${fv(s.sd, m.isKcal)}` : '—';
    const med = s.median !== null ? `${fv(s.median, m.isKcal)} ${m.unit}` : '—';
    const rng = (s.min !== null && s.max !== null) ? `${fv(s.min, m.isKcal)}–${fv(s.max, m.isKcal)} ${m.unit}` : '—';
    const tgt = s.target !== null ? `${fv(s.target, m.isKcal)} ${m.unit}` : '—';
    const pct = s.percentDifference !== null ? formatPercent(s.percentDifference, 1, true) : '—';
    lines.push([m.label, mn, sd, med, rng, tgt, pct, String(s.n)].join('\t'));
  });

  return lines.join('\n');
}

export const formatNutritionalSummary = formatNutritionalTrendSummary;

