import { resolveAvailability, resolvePreference, DEFAULT_PREFERENCE_WEIGHT, DEFAULT_MICRONUTRIENT_OPTIMIZATION, state, generateIngredientId, generateStateFingerprint, ensureIngredientId, findIngredientById, COLLAPSE_KEY, COLLAPSE_KEY_PREFIX, DEFAULT_MAX_TOTAL_ERROR } from '../core/state.js';
import { hasAnyConsumptionState } from '../core/consumptionLock.js';

// Transient UI-only draft map for unapplied consolidated consumption inputs (never persisted).
const consolidatedDraftByFoodId = new Map();
import { Persistence } from '../io/persistence.js';
import { Optimization, recalculateSolverResultMicros, validateSolutionMinQuantity } from '../core/solver.js';
import { getStatsForNerdsSnapshot } from '../core/solverStats.js';
import { findMaxIngredientConsumption } from '../core/maxConsumption.js';
import { bindPressAndHold } from './pressHold.js';
import { getRecommendationsAsync, applyRecommendation } from '../recommendation/recommendation.js';
import { computeGapChanges, foodAmount, formatPayoff } from '../recommendation/payoff.js';
import {
  getLocalDateString,
  calculateCurrentWeight,
  calculateMovingAverage,
  calculateWeightTrend,
  calculateWeightDescriptiveStats,
  calculateRollingWeightTrends,
  calculateWeightGoalForecast,
  summarizeWeightConclusion,
  addLocalCalendarDays,
  getWeightObservations,
  calculateIntakeStats,
  getCombinedHistoryRows
} from '../core/stats.js';
import {
  createIntakeSnapshot,
  recordIntakeSnapshot,
  recalculateIntakeHistory,
  compareSnapshotToLiveConsumption
} from '../core/history.js';
import {
  addCustomFood,
  updateCustomFood,
  removeCustomFood,
  createCustomFoodFromIngredient,
  aggregateCustomFoods,
  countConsumedCustomFoods,
  recordPartialConsumption,
  detectInfeasibleDimensions,
  resolveMeal,
  getUnassignedCustomFoods,
  summarizeCustomFoodTotals,
  combineNutrientTotals,
  resolveMealTotals,
  UNIT_OPTIONS,
  buildCustomFoodPayloadFromForm,
  resolveIngredientMeasurement,
  validateIngredientMacros,
  validateMeasuredQuantityInput
} from '../core/customFoods.js';
import {
  aggregateIngredients,
  calculateConsumption
} from '../core/consumption.js';
import { resolveCustomFoodConsumedQuantity } from '../core/consumptionLock.js';
import {
  QUANTITY_MODES,
  normalizeQuantityMode,
  resolveFoodQuantityMode,
  resolveServingSize,
  syncPartialServings,
  describeFoodQuantity,
  formatConsumptionProgress,
  formatServingLabel,
  formatServingNumber,
  normalizePhysicalUnit
} from '../core/units.js';
import { formatMathHtml } from '../core/mathRender.js';
import {
  formatPercent,
  formatDeltaJ,
  formatDateMMDDYYYY,
  formatDateLongWithWeekday,
  formatTime12h,
  formatDateTime12h,
  formatDateTimeLong12h,
  formatQuantity,
  formatNutrientTarget,
  formatNutrientEvaluation
} from '../core/formatters.js';
import { APPRAISAL_METRICS, appraiseIngredient } from '../core/appraiser.js';
import {
  DEFAULT_SORT_STATE,
  SORT_CATEGORIES,
  getSortCriterion,
  normalizeSortState,
  createRecencyTracker,
  getSortDirectionLabel,
  formatActiveSortLabel,
  doesFieldAffectSort,
  sortIngredientIndices
} from '../core/ingredientSort.js';
import {
  ALL_NUTRIENTS,
  NUTRIENT_META,
  TARGET_MODES,
  parseOptionalNutrient,
  scaleNutrientByServings,
  formatCleanNutrient,
  resolveTargetMode,
  normalizeTargetConfig,
  evaluateAllNutrientTargets
} from '../core/nutrients.js';
import {
  evaluateWeeklyAllNutrients,
  resolveWeeklyComponentColorFlags,
  WEEKLY_LABELS
} from '../core/severity.js';
import { DEFAULT_SEVERITY_CONFIG } from '../core/severityConfig.js';
import {
  getWeekContext,
  shiftWeekDateKey
} from '../core/weekContext.js';
import {
  getDeviationColor,
  formatSignedDeviationPercent
} from '../core/deviationColor.js';
import { PRECISION } from '../core/precision.js';
import {
  TAG_ICON_KEYS,
  TAG_COLOR_PRESETS,
  mergeTagDictionary,
  resolveIngredientTags,
  searchTags,
  assignTagToIngredient,
  removeTagFromIngredient,
  createCustomTag,
  deleteCustomTag,
  countIngredientsWithTag,
  groupTagsByFamily,
  normalizeIngredientFilters,
  matchesIngredientFilters,
  toggleFilterTagId,
  clearFilterFamily
} from '../core/tags.js';
import {
  renderTagIconSvg,
  renderTagIconStripHtml,
  TAG_ICON_LABELS
} from './tagIcons.js';



const PA_NUTRIENT_LABELS = Object.freeze({
  calories: 'Calories',
  protein: 'Protein',
  carbs: 'Carbs',
  fat: 'Fat',
  fiber: 'Fiber',
  sodium: 'Sodium',
  potassium: 'Potassium'
});

function formatCompactObjInterval(interval) {
  if (!interval || typeof interval.upper !== 'number' || !Number.isFinite(interval.upper)) {
    return 'unavailable';
  }
  if (!interval.valid || typeof interval.lower !== 'number' || !Number.isFinite(interval.lower)) {
    return `[unavailable, ${interval.upper.toFixed(6)}]`;
  }
  if (interval.exact) {
    return interval.upper.toFixed(6);
  }
  return `[${interval.lower.toFixed(6)}, ${interval.upper.toFixed(6)}]`;
}

/**
 * Resolves full-day nutrient totals for a plan result without modifying the solver
 * or duplicating nutrition calculation logic. If fiber, sodium, or potassium are
 * missing on the result totals, delegates to recalculateSolverResultMicros().
 */
export function resolveCompletePlanTotals(resultObj, fallbackTotals = null, ingredients = [], customFoods = [], meals = []) {
  const pickBase = (r) => (r && typeof r === 'object' ? (r.combinedTotals || r.totals || null) : null);
  let effectiveResult = resultObj && typeof resultObj === 'object' ? resultObj : null;
  let totals = pickBase(effectiveResult) || (fallbackTotals && typeof fallbackTotals === 'object' ? fallbackTotals : null);

  if (effectiveResult && Array.isArray(effectiveResult.mealResults)) {
    const microsMissing = ['fiber', 'sodium', 'potassium'].some(k => (
      !totals || !Object.prototype.hasOwnProperty.call(totals, k) || totals[k] === undefined
    ));
    if (microsMissing) {
      const recalc = recalculateSolverResultMicros(effectiveResult, ingredients, customFoods, meals);
      if (recalc?.result) {
        effectiveResult = recalc.result;
        totals = pickBase(effectiveResult) || totals;
      }
    }
  }

  return totals || null;
}

/**
 * Formats actual solver status honestly as a compact single-line message.
 * Never fabricates feasibility or optimality.
 */
export function formatPlanAdjustmentSolverStatus(rec) {
  if (!rec || typeof rec !== 'object') {
    return { text: 'Solver status unavailable', code: 'UNKNOWN', isUnconfirmed: true };
  }
  const cert = rec.certification || rec.solverStatus || null;
  const isUnresolved = Boolean(rec.isUnresolved || rec.comparisonStatus === 'unresolved' || rec.rankingCertainty === 'unresolved');

  if (rec.isProvenOptimal === true || cert === 'PROVEN_OPTIMAL') {
    return isUnresolved
      ? { text: 'Proven optimal · comparison unresolved', code: cert || 'PROVEN_OPTIMAL', isUnconfirmed: true }
      : { text: 'Proven optimal', code: cert || 'PROVEN_OPTIMAL', isUnconfirmed: false };
  }
  if (cert === 'OPTIMAL_WITHIN_TOLERANCE') {
    return isUnresolved
      ? { text: 'Optimal within tolerance · unresolved', code: cert, isUnconfirmed: true }
      : { text: 'Optimal within tolerance', code: cert, isUnconfirmed: false };
  }
  if (cert === 'FEASIBLE_TIMEOUT') {
    return isUnresolved
      ? { text: 'Feasible (time limit) · unresolved', code: cert, isUnconfirmed: true }
      : { text: 'Feasible (time limit reached)', code: cert, isUnconfirmed: false };
  }
  if (cert === 'FEASIBLE_UNPROVEN' || cert === 'FEASIBLE_SUBOPTIMAL') {
    return isUnresolved
      ? { text: 'Feasible (unproven) · unresolved', code: cert, isUnconfirmed: true }
      : { text: 'Feasible (optimality unproven)', code: cert, isUnconfirmed: false };
  }
  if (cert === 'INFEASIBLE' || cert === 'NO_FEASIBLE_SOLUTION') {
    return { text: 'No feasible solution', code: cert, isUnconfirmed: true };
  }
  if (cert === 'TIMEOUT_NO_INCUMBENT') {
    return { text: 'Timed out (no incumbent)', code: cert, isUnconfirmed: true };
  }
  if (isUnresolved) {
    return { text: 'Comparison unresolved', code: cert || 'UNRESOLVED', isUnconfirmed: true };
  }
  if (cert) {
    return { text: String(cert).replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase()), code: cert, isUnconfirmed: true };
  }
  return { text: 'Solver status unavailable', code: 'UNKNOWN', isUnconfirmed: true };
}

/**
 * Builds the 7-row full-day nutritional comparison dataset (Now / After / Change / Target)
 * for a Plan Adjustment card.
 * Missing values stay strictly '—' (never '0'). Incomplete totals are flagged with '≥'.
 */
export function buildPlanAdjustmentNutritionRows(nowTotals, afterTotals, targets = {}, targetModes = {}) {
  const safeNum = (totals, key) => {
    if (!totals || typeof totals !== 'object') return null;
    const val = totals[key];
    return (typeof val === 'number' && Number.isFinite(val)) ? val : null;
  };
  const isIncomplete = (totals, key) => Boolean(totals && typeof totals === 'object' && totals[`${key}Unknown`] === true);

  return ALL_NUTRIENTS.map(key => {
    const meta = NUTRIENT_META[key] || { key, label: key, unit: '', decimals: 1 };
    const label = PA_NUTRIENT_LABELS[key] || meta.label;
    const decimals = meta.decimals ?? 1;
    const unit = meta.unit || '';

    const nowVal = safeNum(nowTotals, key);
    const afterVal = safeNum(afterTotals, key);
    const nowInc = nowVal !== null && isIncomplete(nowTotals, key);
    const afterInc = afterVal !== null && isIncomplete(afterTotals, key);

    const fmtValNum = (val, inc) => {
      if (val === null) return '—';
      const numStr = decimals === 0 ? String(Math.round(val)) : formatCleanNutrient(val, { decimals });
      return inc ? `≥${numStr}` : numStr;
    };
    const fmtValWithUnit = (val, inc) => {
      if (val === null) return '—';
      return `${fmtValNum(val, inc)} ${unit}`;
    };

    const changeVal = (nowVal !== null && afterVal !== null) ? (afterVal - nowVal) : null;
    const changeInc = changeVal !== null && (nowInc || afterInc);
    const fmtDelta = (val, inc, withUnit) => {
      if (val === null) return '—';
      const factor = decimals === 0 ? 1 : Math.pow(10, decimals);
      const rounded = Math.round(val * factor) / factor;
      const zeroTol = decimals === 0 ? 0.5 : 0.05;
      if (Math.abs(rounded) < zeroTol) {
        return `${inc ? '~' : ''}0${withUnit ? ` ${unit}` : ''}`;
      }
      const sign = rounded > 0 ? '+' : '-';
      const magStr = decimals === 0
        ? String(Math.round(Math.abs(rounded)))
        : formatCleanNutrient(Math.abs(rounded), { decimals });
      return `${inc ? '~' : ''}${sign}${magStr}${withUnit ? ` ${unit}` : ''}`;
    };

    const cfg = normalizeTargetConfig(key, targets?.[key], targetModes);
    let targetText = '—';
    let targetNumText = '—';
    let deviationTag = null;

    if (cfg.configured && cfg.valid) {
      const evalObj = {
        nutrient: key,
        configured: true,
        mode: cfg.mode,
        target: cfg.value,
        targetRange: cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null
      };
      targetText = formatNutrientTarget(evalObj, { includeUnit: true });
      targetNumText = formatNutrientTarget(evalObj, { includeUnit: false });

      const tol = decimals === 0 ? 0.5 : 0.05;
      if (afterVal !== null) {
        if (cfg.mode === TARGET_MODES.MAX && cfg.value !== null && afterVal > cfg.value + tol) {
          // Even a partial lower bound that already exceeds the max is definitively over.
          deviationTag = 'over';
        } else if (cfg.mode === TARGET_MODES.MIN && !afterInc && cfg.value !== null && afterVal < cfg.value - tol) {
          deviationTag = 'short';
        } else if (cfg.mode === TARGET_MODES.RANGE) {
          if (cfg.max !== null && afterVal > cfg.max + tol) {
            deviationTag = 'over';
          } else if (!afterInc && cfg.min !== null && afterVal < cfg.min - tol) {
            deviationTag = 'short';
          }
        }
      }
    }

    return {
      key,
      label,
      unit,
      nowVal,
      afterVal,
      changeVal,
      nowIncomplete: nowInc,
      afterIncomplete: afterInc,
      changeIncomplete: changeInc,
      nowNum: fmtValNum(nowVal, nowInc),
      afterNum: fmtValNum(afterVal, afterInc),
      changeNum: fmtDelta(changeVal, changeInc, false),
      nowText: fmtValWithUnit(nowVal, nowInc),
      afterText: fmtValWithUnit(afterVal, afterInc),
      changeText: fmtDelta(changeVal, changeInc, true),
      targetText,
      targetNumText,
      deviationTag
    };
  });
}

/**
 * Computes all other foods whose quantities/servings change between the baseline
 * plan and the complete recommended plan (for progressive disclosure in Details).
 */
export function computePlanFoodChanges(baselineResult, afterResult, { excludeIngredientId = null } = {}) {
  if (!baselineResult?.mealResults || !afterResult?.mealResults) {
    return null;
  }

  const collect = (res) => {
    const map = new Map();
    for (const meal of res.mealResults) {
      for (const item of (meal.items || [])) {
        const id = item.foodDefinitionId || item.id;
        if (!id) continue;
        const prev = map.get(id) || {
          id,
          name: item.name || id,
          quantity: 0,
          servings: 0,
          unit: item.unit || 'g',
          quantityMode: item.quantityMode || 'continuous',
          servingSize: item.servingSize || 100
        };
        prev.quantity += Number(item.quantity) || 0;
        prev.servings += Number(item.servings) || 0;
        map.set(id, prev);
      }
    }
    return map;
  };

  const beforeMap = collect(baselineResult);
  const afterMap = collect(afterResult);
  const allIds = new Set([...beforeMap.keys(), ...afterMap.keys()]);
  const changes = [];

  for (const id of allIds) {
    if (excludeIngredientId && id === excludeIngredientId) continue;
    const b = beforeMap.get(id);
    const a = afterMap.get(id);
    const fromServ = b ? b.servings : 0;
    const toServ = a ? a.servings : 0;
    const fromQty = b ? b.quantity : 0;
    const toQty = a ? a.quantity : 0;
    const mode = a?.quantityMode || b?.quantityMode || 'continuous';
    const unit = a?.unit || b?.unit || 'g';
    const name = a?.name || b?.name || id;
    const servDiff = Math.abs(toServ - fromServ);
    const qtyDiff = Math.abs(toQty - fromQty);

    if (servDiff < 1e-3 && qtyDiff < 0.1) continue;

    let changeType = 'changed';
    if (!b && a) changeType = 'added';
    else if (b && !a) changeType = 'removed';

    changes.push({
      id,
      name,
      fromQty,
      toQty,
      fromServings: fromServ,
      toServings: toServ,
      unit,
      quantityMode: mode,
      changeType
    });
  }

  changes.sort((x, y) => x.name.localeCompare(y.name));
  return changes;
}

const EPSILON = 0.001;
let activeNutritionWindowDays = 7;
let activeCalendarWeekOffset = 0; // 0 = current week (Mon-Sun), -1 = previous completed week
let activeWeightWindowDays = null; // null = All recorded history
let activeGoalForecastWindowDays = 14;
const selectedAppraisalByIngId = {};
const appraisalServingsByIngId = {};
let activeIngredientSort = { ...DEFAULT_SORT_STATE };
const ingredientRecencyTracker = createRecencyTracker();
const MAX_VISIBLE_TITLE_TAGS = 3;
let openTagPickerIngId = null;
let tagPickerCreateOpen = false;
let tagPickerCreateDraft = { name: '', category: 'Custom', icon: 'custom', color: '#f5f5f5' };
let tagPickerCreateError = '';
const tagPickerSearchByIngId = {};
let activeTagPopoverAnchor = null;
let tagPopoverGlobalBound = false;

export function formatSolveStatusLine(solveInfo) {
  if (!solveInfo || typeof solveInfo !== 'object') return '';
  const absGap = (typeof solveInfo.absoluteGap === 'number' && Number.isFinite(solveInfo.absoluteGap))
    ? solveInfo.absoluteGap
    : null;
  const gapText = absGap !== null
    ? (Math.abs(absGap) < 1e-4 && absGap !== 0 ? absGap.toExponential(2) : absGap.toFixed(4))
    : 'unknown';
  const effAbsTol = (typeof solveInfo.absTolerance === 'number' && Number.isFinite(solveInfo.absTolerance))
    ? solveInfo.absTolerance
    : PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE;
  const isProven = Boolean(
    solveInfo.isProvenOptimal === true ||
    solveInfo.certification === 'PROVEN_OPTIMAL' ||
    solveInfo.terminationReason === 'ROOT_INTEGRAL' ||
    solveInfo.terminationReason === 'TREE_EXHAUSTED' ||
    solveInfo.terminationReason === 'LP_OPTIMAL'
  );
  if (solveInfo.isOptimal === true) {
    if (isProven) {
      if (solveInfo.microOptimizationEnabled === true) {
        return `Proven optimal for macros + micronutrients (gap ${gapText})`;
      }
      if (solveInfo.microOptimizationEnabled === false) {
        return `Proven optimal for macro targets (micronutrients not optimized, gap ${gapText})`;
      }
      return `Proven optimal (gap ${gapText})`;
    }
    const triggerNote = solveInfo.gapTrigger === 'relative' && typeof solveInfo.relTolerance === 'number'
      ? `${(solveInfo.relTolerance * 100).toFixed(4)}% rel`
      : `${effAbsTol}`;
    if (solveInfo.microOptimizationEnabled === true) {
      return `Optimal for macros + micronutrients within ${triggerNote} (gap ${gapText})`;
    }
    if (solveInfo.microOptimizationEnabled === false) {
      return `Optimal for macro targets within ${triggerNote} (micronutrients not optimized)`;
    }
    return `Optimal within ${triggerNote} (gap ${gapText})`;
  }
  if (absGap !== null && absGap <= PRECISION.SOLVER_NEAR_OPTIMAL_ABS_GAP) {
    return `Near-optimal, not proven (gap ${gapText})`;
  }
  return `Best plan found in the time limit; it may be well below optimal (gap ${gapText})`;
}

export function formatGroceryCardSolverMeta(item) {
  if (!item || typeof item !== 'object') {
    return { badgeLabel: null, marginalPillText: 'Marginal: 0.00', uncertaintyNote: null, isUnconfirmed: false };
  }
  const status = item.marginalStatus || null;
  const cmpStatus = item.comparisonStatus || null;
  const cert = item.certification || null;
  const note = typeof item.uncertaintyNote === 'string' && item.uncertaintyNote.trim() !== ''
    ? item.uncertaintyNote
    : null;
  const mv = item.metrics?.marginalValue;
  const defaultPill = `Marginal: ${(typeof mv === 'number' && Number.isFinite(mv) ? mv : 0).toFixed(2)}`;

  if (status === 'unusable') {
    return { badgeLabel: 'UNUSABLE', marginalPillText: 'Marginal: unavailable', uncertaintyNote: note, isUnconfirmed: true };
  }
  if (status === 'infeasible') {
    return { badgeLabel: 'INFEASIBLE', marginalPillText: 'Marginal: infeasible', uncertaintyNote: note, isUnconfirmed: true };
  }
  if (status === 'unresolved') {
    return { badgeLabel: 'UNRESOLVED', marginalPillText: 'Marginal: unconfirmed', uncertaintyNote: note, isUnconfirmed: true };
  }
  if (status === 'improves' && cmpStatus === 'separated' && cert && cert !== 'PROVEN_OPTIMAL') {
    return {
      badgeLabel: `SEPARATED (${cert.replace(/_/g, ' ')})`,
      marginalPillText: `${defaultPill} (interval)`,
      uncertaintyNote: note,
      isUnconfirmed: false
    };
  }
  if (status === 'improves' && cmpStatus === 'proven') {
    return { badgeLabel: 'PROVEN', marginalPillText: defaultPill, uncertaintyNote: note, isUnconfirmed: false };
  }
  return { badgeLabel: null, marginalPillText: defaultPill, uncertaintyNote: note, isUnconfirmed: false };
}

/**
 * Computes relative fit scores for a complete grocery candidate set:
 *   R_i = 100 * (S_i / S_max)
 *
 * Call on the full eligible list BEFORE any display limit or truncation.
 * Does not mutate input objects or alter recommendation ordering.
 *
 * Edge cases:
 * - Missing, non-number, NaN, or non-finite scores yield relativeFit: null.
 * - Non-positive S_max (0, negative, or no finite positive scores) yields relativeFit: null for all items.
 * - Individual negative scores when S_max > 0 yield relativeFit: null (outside the non-negative ratio scale).
 * - Individual score of 0 when S_max > 0 yields relativeFit: 0.
 *
 * @param {Array<object>} items
 * @returns {Array<{ item: object, rawScore: number|null, maxScore: number|null, relativeFit: number|null }>}
 */
export function normalizeGroceryRelativeScores(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }
  let maxScore = -Infinity;
  for (const item of items) {
    const raw = item?.score;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0 && raw > maxScore) {
      maxScore = raw;
    }
  }
  const hasValidMax = Number.isFinite(maxScore) && maxScore > 0;
  return items.map(item => {
    const raw = item?.score;
    const isValid = typeof raw === 'number' && Number.isFinite(raw);
    if (!hasValidMax || !isValid || raw < 0) {
      return {
        item,
        rawScore: isValid ? raw : null,
        maxScore: hasValidMax ? maxScore : null,
        relativeFit: null
      };
    }
    const relativeFit = raw === maxScore ? 100 : (100 * (raw / maxScore));
    return {
      item,
      rawScore: raw,
      maxScore,
      relativeFit
    };
  });
}

/**
 * Formats a relative fit score for display without a "/100" suffix.
 * Shows "100" only for the maximum candidate; keeps one decimal if a smaller
 * score would otherwise round up to 100.
 *
 * @param {number|null|undefined} relativeFit
 * @returns {string}
 */
export function formatRelativeFit(relativeFit) {
  if (typeof relativeFit !== 'number' || !Number.isFinite(relativeFit)) {
    return '—';
  }
  if (Math.abs(relativeFit - 100) < 1e-9) {
    return '100';
  }
  const rounded = Math.round(relativeFit);
  if (rounded === 100 && relativeFit < 100) {
    return relativeFit >= 99.95 ? '99.9' : relativeFit.toFixed(1);
  }
  return String(rounded);
}

/**
 * Returns one concise, honest explanation for a grocery card.
 * Gates affirmative improvement claims strictly on proven/separated solver outcomes;
 * missing certification metadata never produces fabricated certainty.
 *
 * @param {object} item
 * @returns {string}
 */
export function formatGroceryPrimaryReason(item) {
  if (!item || typeof item !== 'object') return '';
  const source = item.metrics?.marginalSource || null;
  const status = item.marginalStatus || null;
  const cmpStatus = item.comparisonStatus || null;
  const cert = item.certification || null;
  const reasons = Array.isArray(item.reasons) ? item.reasons.filter(r => typeof r === 'string' && r.trim() !== '') : [];

  if (status === 'unusable') return 'No usable solver result; impact unconfirmed';
  if (status === 'infeasible') return 'Infeasible in solver check';
  if (status === 'unresolved') return 'Solver comparison unresolved; impact unconfirmed';
  if (status === 'worsens') return 'Did not improve meal-plan objective';
  if (status === 'neutral') return 'No meaningful objective gain in solver check';

  if (source === 'solver') {
    if (status === 'improves') {
      if (cmpStatus === 'proven' || cert === 'PROVEN_OPTIMAL') {
        return 'Expands meal-plan options';
      }
      if (cmpStatus === 'separated' && cert && cert !== 'PROVEN_OPTIMAL') {
        return 'Likely improves plan (non-optimal bound)';
      }
      return 'Possible improvement (certification unavailable)';
    }
    return reasons[0] || '';
  }

  // Heuristic / legacy items: prefer a concise, ordinary-language nutritional reason
  if (reasons.some(r => /strongly complements/i.test(r))) {
    return 'Fills gaps in your current macros';
  }
  if (reasons.some(r => /distinct, non-redundant/i.test(r))) {
    return 'Adds variety to your macro mix';
  }
  if (reasons.some(r => /overlaps heavily/i.test(r))) {
    return 'Similar macros to foods you already have';
  }
  if (reasons.some(r => /useful planning capacity/i.test(r))) {
    return 'Supports current macro targets';
  }
  return reasons[0] || '';
}

/**
 * Returns a concise stock label for pantry items that need restocking.
 * Returns null for normal/candidate/unknown availability to avoid redundant clutter.
 *
 * @param {object} item
 * @returns {string|null}
 */
export function formatGroceryAvailabilityLabel(item) {
  if (!item || typeof item !== 'object') return null;
  switch (item.availability) {
    case 'out':
      return 'Out of stock';
    case 'limited':
      return 'Limited stock';
    case 'low':
      return 'Low stock';
    default:
      return null;
  }
}

export function esc(str) {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const d = document.createElement('div');
    d.textContent = String(str);
    return d.innerHTML;
  }
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Returns true when an ingredient unit represents liquid volume in mL.
 * @param {string} unit
 * @returns {boolean}
 */
export function isLiquidUnit(unit) {
  return typeof unit === 'string' && unit.trim().toLowerCase() === 'ml';
}

/**
 * Returns display badge and status wording for an ingredient based on its unit.
 * Liquid (mL) items display DRANK/drank; solid (g and other) items display EATEN/eaten.
 * @param {string} unit
 */
export function getConsumptionLabels(unit) {
  if (isLiquidUnit(unit)) {
    return {
      badge: 'DRANK',
      pastLower: 'drank',
      pastTitle: 'Drank',
      partialPrefix: 'Partially drank',
      holdPrompt: 'Hold to mark drank'
    };
  }
  return {
    badge: 'EATEN',
    pastLower: 'eaten',
    pastTitle: 'Eaten',
    partialPrefix: 'Partially eaten',
    holdPrompt: 'Hold to mark eaten'
  };
}

export const UI = {
  getActiveNutritionWindowDays() {
    return activeNutritionWindowDays;
  },

  // ── TARGETS ──
  renderTargets() {
    const container = document.getElementById('target-fields');
    if (!container) return;
    if (!state.targetModes || typeof state.targetModes !== 'object') {
      state.targetModes = {
        calories: TARGET_MODES.EXACT,
        protein: TARGET_MODES.EXACT,
        carbs: TARGET_MODES.EXACT,
        fat: TARGET_MODES.EXACT,
        fiber: TARGET_MODES.MIN,
        sodium: TARGET_MODES.MAX,
        potassium: TARGET_MODES.MIN
      };
    }

    const primaryFields = [
      { key: 'calories', label: 'Calories', unit: 'kcal', step: '1' },
      { key: 'protein', label: 'Protein', unit: 'g', step: '1', allowModeToggle: true },
      { key: 'carbs', label: 'Carbs', unit: 'g', step: '1' },
      { key: 'fat', label: 'Fat', unit: 'g', step: '1' }
    ];
    const optionalFields = [
      { key: 'fiber', label: 'Dietary Fiber', unit: 'g', modeLabel: 'min', step: 'any' },
      { key: 'sodium', label: 'Sodium', unit: 'mg', modeLabel: 'max', step: 'any' },
      { key: 'potassium', label: 'Potassium', unit: 'mg', modeLabel: 'min', step: 'any' }
    ];

    const getInputVal = (key) => {
      const raw = state.targets[key];
      if (raw === null || raw === undefined || raw === '') return '';
      if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
      return '';
    };

    const getRangeHint = (key) => {
      const raw = state.targets[key];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
      const cfg = normalizeTargetConfig(key, raw, state.targetModes);
      if (!cfg.configured || cfg.mode !== TARGET_MODES.RANGE) return '';
      const minStr = cfg.min !== null ? String(cfg.min) : '0';
      const maxStr = cfg.max !== null ? String(cfg.max) : '∞';
      return `<span class="target-range-hint">Range: ${esc(minStr)}–${esc(maxStr)}</span>`;
    };

    const primaryHtml = primaryFields.map(f => {
      const mode = resolveTargetMode(f.key, state.targetModes);
      const modeControlHtml = f.allowModeToggle
        ? `<select id="target-mode-${f.key}" class="target-mode-select" data-key="${f.key}" aria-label="${f.label} target type">
             <option value="exact" ${mode === 'exact' ? 'selected' : ''}>Exact</option>
             <option value="min" ${mode === 'min' ? 'selected' : ''}>Min</option>
           </select>`
        : '';
      const valStr = getInputVal(f.key);
      const rangeHint = getRangeHint(f.key);
      return `
      <div class="target-field">
        <div class="target-label-row">
          <label for="target-${f.key}">${f.label} <span class="target-unit">(${f.unit})</span></label>
          ${modeControlHtml}
        </div>
        ${rangeHint || `<input type="number" id="target-${f.key}"
               value="${escAttr(valStr)}"
               placeholder="—"
               min="0" step="${f.step}" inputmode="decimal" />`}
      </div>
    `;
    }).join('');

    const optionalHtml = optionalFields.map(f => {
      const valStr = getInputVal(f.key);
      const isSet = valStr !== '' || Boolean(state.targets[f.key] && typeof state.targets[f.key] === 'object');
      const rangeHint = getRangeHint(f.key);
      return `
      <div class="target-field target-field-optional">
        <div class="target-label-row">
          <label for="target-${f.key}">${f.label} <span class="target-mode-tag">${f.modeLabel}</span> <span class="target-unit">(${f.unit})</span></label>
        </div>
        ${rangeHint ? `<div class="target-optional-input-wrap">${rangeHint}<button type="button" class="target-clear-btn" data-clear-target="${f.key}" aria-label="Clear ${f.label} target" title="Clear">×</button></div>` : `<div class="target-optional-input-wrap">
          <input type="number" id="target-${f.key}"
                 value="${escAttr(valStr)}"
                 placeholder="—"
                 min="0" step="${f.step}" inputmode="decimal" />
          <button type="button" class="target-clear-btn${isSet ? '' : ' hidden'}" data-clear-target="${f.key}" aria-label="Clear ${f.label} target" title="Clear">×</button>
        </div>`}
      </div>
    `;
    }).join('');

    container.innerHTML = `${primaryHtml}
      <div class="target-optional-section">
        <div class="target-optional-heading">Optional Nutrient Targets</div>
        <div class="target-optional-grid">${optionalHtml}</div>
      </div>`;

    const syncTargetChange = (key) => {
      Persistence.save();
      if (state.result) {
        UI.renderResults({ scroll: false });
      }
    };

    [...primaryFields, ...optionalFields].forEach(f => {
      const input = document.getElementById(`target-${f.key}`);
      const clearBtn = container.querySelector?.(`[data-clear-target="${f.key}"]`) || null;
      if (input) {
        input.addEventListener('input', function () {
          const rawStr = String(this.value ?? '').trim();
          if (rawStr === '') {
            state.targets[f.key] = null;
            this.classList?.remove?.('input-error');
            clearBtn?.classList?.add?.('hidden');
          } else {
            const val = parseFloat(rawStr);
            if (!Number.isFinite(val) || val < 0) {
              this.classList?.add?.('input-error');
              return;
            }
            this.classList?.remove?.('input-error');
            state.targets[f.key] = val;
            clearBtn?.classList?.remove?.('hidden');
          }
          syncTargetChange(f.key);
        });
      }
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          state.targets[f.key] = null;
          if (input) {
            input.value = '';
            input.classList?.remove?.('input-error');
          }
          clearBtn.classList?.add?.('hidden');
          syncTargetChange(f.key);
        });
      }
      if (f.allowModeToggle) {
        const modeSelect = document.getElementById(`target-mode-${f.key}`);
        if (modeSelect) {
          modeSelect.addEventListener('change', function () {
            state.targetModes[f.key] = resolveTargetMode(f.key, this.value);
            syncTargetChange(f.key);
          });
        }
      }
    });
  },

  // ── MEALS ──
  // ── INGREDIENTS ──
  getIngredientSortState() {
    return { ...activeIngredientSort };
  },

  resetIngredientRecencyTracker(ingredients = state.ingredients) {
    ingredientRecencyTracker.reset(ingredients);
  },

  getSortedIngredientIndices() {
    return sortIngredientIndices(state.ingredients, activeIngredientSort, {
      recencyTracker: ingredientRecencyTracker,
      getServings: (ing, idx) => UI._getIngredientAppraisalServings(ing, idx)
    });
  },

  setIngredientSort(key, direction = undefined, { render = true } = {}) {
    const criterion = getSortCriterion(key);
    if (!criterion) {
      activeIngredientSort = { ...DEFAULT_SORT_STATE };
    } else if (criterion.key === 'default') {
      activeIngredientSort = { ...DEFAULT_SORT_STATE };
    } else if (direction === 'asc' || direction === 'desc') {
      activeIngredientSort = normalizeSortState({ key: criterion.key, direction });
    } else if (activeIngredientSort.key === criterion.key) {
      activeIngredientSort = {
        key: criterion.key,
        direction: activeIngredientSort.direction === 'asc' ? 'desc' : 'asc'
      };
    } else {
      activeIngredientSort = normalizeSortState({
        key: criterion.key,
        direction: criterion.defaultDirection
      });
    }

    if (render) {
      UI.renderIngredientSortControls();
      UI.applyIngredientSortOrder();
    }
    return { ...activeIngredientSort };
  },

  resetIngredientSort({ render = true } = {}) {
    activeIngredientSort = { ...DEFAULT_SORT_STATE };
    if (render) {
      UI.renderIngredientSortControls();
      UI.applyIngredientSortOrder();
    }
    return { ...activeIngredientSort };
  },

  applyIngredientSortOrder() {
    const container = document.getElementById('ingredient-list');
    if (!container || typeof container.querySelectorAll !== 'function' || typeof container.appendChild !== 'function') {
      UI.filterIngredients();
      return;
    }

    const cards = Array.from(container.querySelectorAll('.ingredient-card'));
    if (cards.length <= 1) {
      UI.filterIngredients();
      return;
    }

    const cardByIndex = new Map();
    cards.forEach(card => {
      const idx = parseInt(card.dataset?.i, 10);
      if (Number.isInteger(idx)) {
        cardByIndex.set(idx, card);
      }
    });

    const orderedIndices = UI.getSortedIngredientIndices();
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;

    orderedIndices.forEach(idx => {
      const card = cardByIndex.get(idx);
      if (card) {
        container.appendChild(card);
      }
    });

    if (activeEl && typeof activeEl.focus === 'function' && container.contains?.(activeEl)) {
      activeEl.focus({ preventScroll: true });
    }

    UI.filterIngredients();
  },

  _toggleSortPanel(forceHidden) {
    const panel = document.getElementById('ingredient-sort-panel');
    const toggleBtn = document.getElementById('ingredient-sort-toggle-btn');
    if (!panel) return;
    const isNowHidden = typeof forceHidden === 'boolean'
      ? panel.classList.toggle('hidden', forceHidden)
      : panel.classList.toggle('hidden');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', isNowHidden ? 'false' : 'true');
      toggleBtn.classList.toggle('active', !isNowHidden);
    }
  },

  renderIngredientSortControls() {
    const toggleBtn = document.getElementById('ingredient-sort-toggle-btn');
    const activeDot = document.getElementById('ingredient-sort-active-dot');
    const activeBar = document.getElementById('ingredient-sort-active-bar');
    const panelEl = document.getElementById('ingredient-sort-panel');

    if (toggleBtn && typeof toggleBtn.addEventListener === 'function' && !toggleBtn.dataset?.bound) {
      if (toggleBtn.dataset) toggleBtn.dataset.bound = 'true';
      toggleBtn.addEventListener('click', () => {
        UI._toggleSortPanel();
      });
    }

    const isDefault = activeIngredientSort.key === 'default';
    const hasTagFilters = (UI.getIngredientFilterState().selectedTagIds || []).length > 0;
    const summaryLabel = formatActiveSortLabel(activeIngredientSort);
    const arrow = activeIngredientSort.direction === 'asc' ? '↑' : '↓';
    const dirLabel = getSortDirectionLabel(activeIngredientSort.key, activeIngredientSort.direction);

    if (toggleBtn?.classList) {
      toggleBtn.classList.toggle('has-sort', !isDefault || hasTagFilters);
    }
    if (activeDot?.classList) {
      activeDot.classList.toggle('hidden', isDefault && !hasTagFilters);
    }

    if (activeBar) {
      if (isDefault) {
        activeBar.classList?.add('hidden');
        activeBar.innerHTML = '';
      } else {
        activeBar.classList?.remove('hidden');
        activeBar.innerHTML = `
          <div class="sort-active-info">
            <span class="sort-active-lbl">Sorted</span>
            <span class="sort-active-val">${esc(summaryLabel)}</span>
          </div>
          <div class="sort-active-actions">
            <button type="button" class="sort-mini-btn" data-sort-action="flip-dir" title="Reverse sort direction">${esc(arrow)} ${esc(dirLabel)}</button>
            <button type="button" class="sort-mini-btn" data-sort-action="reset" title="Restore default database order">Reset</button>
          </div>
        `;
        activeBar.querySelector?.('[data-sort-action="flip-dir"]')?.addEventListener('click', () => {
          UI.setIngredientSort(activeIngredientSort.key);
        });
        activeBar.querySelector?.('[data-sort-action="reset"]')?.addEventListener('click', () => {
          UI.resetIngredientSort();
        });
      }
    }

    if (!panelEl) return;

    const activeCriterion = getSortCriterion(activeIngredientSort.key);
    const ascLabel = activeCriterion?.ascLabel
      ? `↑ ${activeCriterion.ascLabel}`
      : activeIngredientSort.key === 'name'
        ? '↑ A–Z'
        : activeIngredientSort.key === 'recency'
          ? '↑ Oldest'
          : '↑ Low–High';
    const descLabel = activeCriterion?.descLabel
      ? `↓ ${activeCriterion.descLabel}`
      : activeIngredientSort.key === 'name'
        ? '↓ Z–A'
        : activeIngredientSort.key === 'recency'
          ? '↓ Newest'
          : '↓ High–Low';

    const renderBasicGroup = () => {
      const items = [
        { key: 'default', dir: 'asc', label: 'Default' },
        { key: 'name', dir: 'asc', label: 'A–Z' },
        { key: 'name', dir: 'desc', label: 'Z–A' },
        { key: 'recency', dir: 'desc', label: 'Newest' },
        { key: 'recency', dir: 'asc', label: 'Oldest' }
      ];
      return items.map(item => {
        const isActive = activeIngredientSort.key === item.key && activeIngredientSort.direction === item.dir;
        return `<button type="button" class="sort-option-btn${isActive ? ' active' : ''}" data-sort-key="${escAttr(item.key)}" data-sort-dir="${escAttr(item.dir)}" aria-pressed="${isActive ? 'true' : 'false'}">${esc(item.label)}</button>`;
      }).join('');
    };

    const renderCategoryOptions = (category) => {
      if (category.id === 'basic') return renderBasicGroup();
      return category.criteria.map(c => {
        const isActive = activeIngredientSort.key === c.key;
        const dirGlyph = isActive ? `<span class="sort-opt-dir" aria-hidden="true">${arrow}</span>` : '';
        if (category.id === 'intrinsic' || category.id === 'serving') {
          return `<button type="button" class="sort-option-btn${isActive ? ' active' : ''}" data-sort-key="${escAttr(c.key)}" title="${escAttr(c.name)}" aria-pressed="${isActive ? 'true' : 'false'}"><span class="sort-opt-abbr">${esc(c.abbr)}</span><span class="sort-opt-name">${esc(c.name)}</span>${dirGlyph}</button>`;
        }
        return `<button type="button" class="sort-option-btn${isActive ? ' active' : ''}" data-sort-key="${escAttr(c.key)}" title="${escAttr(c.label)}" aria-pressed="${isActive ? 'true' : 'false'}">${esc(c.shortLabel)}${dirGlyph}</button>`;
      }).join('');
    };

    panelEl.innerHTML = `
      <div class="sort-panel-header">
        <div class="sort-panel-title-wrap">
          <span class="sort-panel-title">Sort</span>
          <span class="sort-panel-current">${esc(summaryLabel)}</span>
        </div>
        <div class="sort-panel-controls">
          <div class="sort-dir-group" role="group" aria-label="Sort direction">
            <button type="button" class="sort-dir-btn${!isDefault && activeIngredientSort.direction === 'asc' ? ' active' : ''}" data-sort-set-dir="asc"${isDefault ? ' disabled' : ''} aria-pressed="${!isDefault && activeIngredientSort.direction === 'asc' ? 'true' : 'false'}">${esc(ascLabel)}</button>
            <button type="button" class="sort-dir-btn${!isDefault && activeIngredientSort.direction === 'desc' ? ' active' : ''}" data-sort-set-dir="desc"${isDefault ? ' disabled' : ''} aria-pressed="${!isDefault && activeIngredientSort.direction === 'desc' ? 'true' : 'false'}">${esc(descLabel)}</button>
          </div>
          <button type="button" class="sort-mini-btn" data-sort-action="reset"${isDefault ? ' disabled' : ''}>Reset</button>
          <button type="button" class="sort-panel-close" data-sort-action="close" aria-label="Close sort panel" title="Close">×</button>
        </div>
      </div>
      <div class="sort-groups">
        ${SORT_CATEGORIES.map(cat => `
          <div class="sort-group">
            <span class="sort-group-label">${esc(cat.label)}</span>
            <div class="sort-options-grid">${renderCategoryOptions(cat)}</div>
          </div>
        `).join('')}
      </div>
      <div class="sort-panel-note">mL entries normalized to per 100 g using density (g/mL) when set. Unavailable values always appear last.</div>
      <div id="ingredient-filter-panel" class="ingredient-filter-section" role="region" aria-label="Filter ingredients by tag"></div>
    `;

    panelEl.querySelectorAll?.('.sort-option-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.sortKey;
        const explicitDir = btn.dataset.sortDir;
        if (explicitDir === 'asc' || explicitDir === 'desc') {
          UI.setIngredientSort(key, explicitDir);
        } else {
          UI.setIngredientSort(key);
        }
      });
    });

    panelEl.querySelectorAll?.('[data-sort-set-dir]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (activeIngredientSort.key === 'default') return;
        UI.setIngredientSort(activeIngredientSort.key, btn.dataset.sortSetDir);
      });
    });

    panelEl.querySelector?.('[data-sort-action="reset"]')?.addEventListener('click', () => {
      UI.resetIngredientSort();
    });

    panelEl.querySelector?.('[data-sort-action="close"]')?.addEventListener('click', () => {
      UI._toggleSortPanel(true);
    });

    UI.renderIngredientFilterControls();
  },

  getIngredientFilterState() {
    if (!state.ingredientFilters || typeof state.ingredientFilters !== 'object') {
      state.ingredientFilters = { query: '', selectedTagIds: [] };
    }
    return normalizeIngredientFilters(state.ingredientFilters, UI._getTagDictionary());
  },

  _toggleFilterPanel(forceHidden) {
    UI._toggleSortPanel(forceHidden);
  },

  setIngredientFilterTag(tagId, { persist = true, render = true } = {}) {
    const dict = UI._getTagDictionary();
    const cur = UI.getIngredientFilterState();
    const nextSelected = toggleFilterTagId(cur.selectedTagIds, tagId).filter(id => dict.some(t => t.id === id));
    state.ingredientFilters = { query: cur.query, selectedTagIds: nextSelected };
    if (persist) Persistence.save();
    if (render) {
      UI.renderIngredientFilterControls();
      UI.filterIngredients();
    }
    return { ...state.ingredientFilters };
  },

  clearIngredientFilterFamily(familyKey, { persist = true, render = true } = {}) {
    const dict = UI._getTagDictionary();
    const cur = UI.getIngredientFilterState();
    state.ingredientFilters = {
      query: cur.query,
      selectedTagIds: clearFilterFamily(cur.selectedTagIds, familyKey, dict)
    };
    if (persist) Persistence.save();
    if (render) {
      UI.renderIngredientFilterControls();
      UI.filterIngredients();
    }
    return { ...state.ingredientFilters };
  },

  clearAllIngredientFilters({ persist = true, render = true, clearQuery = true } = {}) {
    const cur = UI.getIngredientFilterState();
    const nextQuery = clearQuery ? '' : cur.query;
    state.ingredientFilters = { query: nextQuery, selectedTagIds: [] };
    if (clearQuery) {
      const searchInput = document.getElementById('ingredient-search-input');
      if (searchInput) searchInput.value = '';
    }
    if (persist) Persistence.save();
    if (render) {
      UI.renderIngredientFilterControls();
      UI.filterIngredients();
    }
    return { ...state.ingredientFilters };
  },

  syncSearchInputFromState() {
    const searchInput = document.getElementById('ingredient-search-input');
    if (searchInput) {
      const cur = UI.getIngredientFilterState();
      searchInput.value = cur.query || '';
    }
  },

  renderIngredientFilterControls(matchCount = null, totalCount = null) {
    const sortToggleBtn = document.getElementById('ingredient-sort-toggle-btn');
    const sortActiveDot = document.getElementById('ingredient-sort-active-dot');
    const activeBar = document.getElementById('ingredient-filter-active-bar');
    const panelEl = document.getElementById('ingredient-filter-panel');

    const dict = UI._getTagDictionary();
    const filters = UI.getIngredientFilterState();
    state.ingredientFilters = filters;
    const selectedSet = new Set(filters.selectedTagIds);
    const hasTagFilters = selectedSet.size > 0;
    const isDefaultSort = activeIngredientSort.key === 'default';
    const total = totalCount !== null ? totalCount : state.ingredients.length;
    const matched = matchCount !== null
      ? matchCount
      : state.ingredients.filter(ing => matchesIngredientFilters(ing, filters, dict)).length;
    const countLabel = `${matched} of ${total} ingredient${total === 1 ? '' : 's'}`;

    if (sortToggleBtn?.classList) {
      sortToggleBtn.classList.toggle('has-sort', !isDefaultSort || hasTagFilters);
    }
    if (sortActiveDot?.classList) {
      sortActiveDot.classList.toggle('hidden', isDefaultSort && !hasTagFilters);
    }

    if (activeBar) {
      const hasQuery = Boolean(filters.query && filters.query.trim() !== '');
      if (!hasTagFilters && !hasQuery) {
        activeBar.classList?.add('hidden');
        activeBar.innerHTML = '';
      } else {
        const selectedTags = filters.selectedTagIds
          .map(id => dict.find(t => t.id === id))
          .filter(Boolean);
        const chipsHtml = selectedTags.map(tag => `
          <span class="filter-active-chip" data-filter-chip="${escAttr(tag.id)}">
            ${renderTagIconSvg(tag, { size: 14, decorative: true })}
            <span>${esc(tag.name)}</span>
            <button type="button" class="filter-active-chip-remove" data-filter-remove="${escAttr(tag.id)}" aria-label="${escAttr(`Remove ${tag.name} filter`)}" title="${escAttr(`Remove ${tag.name}`)}">×</button>
          </span>
        `).join('');

        activeBar.classList?.remove('hidden');
        activeBar.innerHTML = `
          <div class="filter-active-top">
            <span class="filter-match-count">${esc(countLabel)}</span>
            <button type="button" class="filter-mini-btn" data-filter-action="clear-all">Clear all</button>
          </div>
          ${chipsHtml ? `<div class="filter-active-chips">${chipsHtml}</div>` : ''}
        `;
        activeBar.querySelectorAll?.('[data-filter-remove]').forEach(btn => {
          btn.addEventListener('click', () => {
            UI.setIngredientFilterTag(btn.dataset.filterRemove);
          });
        });
        activeBar.querySelector?.('[data-filter-action="clear-all"]')?.addEventListener('click', () => {
          UI.clearAllIngredientFilters();
        });
      }
    }

    if (!panelEl) return;

    const families = groupTagsByFamily(dict);
    panelEl.innerHTML = `
      <div class="filter-panel-header">
        <div class="filter-panel-title-wrap">
          <span class="filter-panel-title">Filter by Tag</span>
          <span class="filter-panel-count">${esc(countLabel)}</span>
        </div>
        <div class="filter-panel-controls">
          <button type="button" class="filter-mini-btn" data-filter-action="clear-all"${!hasTagFilters && !(filters.query || '').trim() ? ' disabled' : ''}>Clear all</button>
        </div>
      </div>
      <div class="filter-groups">
        ${families.map(fam => {
          const famHasActive = fam.tags.some(t => selectedSet.has(t.id));
          return `
            <div class="filter-group" data-filter-family="${escAttr(fam.key)}">
              <div class="filter-group-head">
                <div class="filter-group-label-wrap">
                  <span class="filter-group-label">${esc(fam.label)}</span>
                  <span class="filter-group-hint">any match</span>
                </div>
                ${famHasActive ? `<button type="button" class="filter-mini-btn" data-filter-clear-family="${escAttr(fam.key)}">Clear</button>` : ''}
              </div>
              <div class="filter-options-grid">
                ${fam.tags.map(tag => {
                  const isActive = selectedSet.has(tag.id);
                  return `<button type="button" class="filter-option-btn${isActive ? ' active' : ''}" data-filter-tag="${escAttr(tag.id)}" aria-pressed="${isActive ? 'true' : 'false'}">${renderTagIconSvg(tag, { size: 15, decorative: true })}<span>${esc(tag.name)}</span></button>`;
                }).join('')}
              </div>
            </div>
          `;
        }).join('')}
      </div>
      <div class="filter-panel-note">Matches any selected tag within a group, and every active group together with text search.</div>
    `;

    panelEl.querySelectorAll?.('[data-filter-tag]').forEach(btn => {
      btn.addEventListener('click', () => {
        UI.setIngredientFilterTag(btn.dataset.filterTag);
      });
    });
    panelEl.querySelectorAll?.('[data-filter-clear-family]').forEach(btn => {
      btn.addEventListener('click', () => {
        UI.clearIngredientFilterFamily(btn.dataset.filterClearFamily);
      });
    });
    panelEl.querySelector?.('[data-filter-action="clear-all"]')?.addEventListener('click', () => {
      UI.clearAllIngredientFilters();
    });
  },

  _renderIngredientSearchResults(matchingIndices, totalCount, isFiltered) {
    const resultsEl = document.getElementById('ingredient-search-results');
    if (!resultsEl) return;
    if (!isFiltered || matchingIndices.length === 0) {
      resultsEl.classList?.add('hidden');
      resultsEl.innerHTML = '';
      return;
    }

    const dict = UI._getTagDictionary();
    const rowsHtml = matchingIndices.map(idx => {
      const ing = state.ingredients[idx];
      if (!ing) return '';
      const assignedTags = resolveIngredientTags(ing, dict);
      const iconsHtml = assignedTags.length > 0
        ? renderTagIconStripHtml(assignedTags, {
            maxVisible: MAX_VISIBLE_TITLE_TAGS,
            size: 14,
            context: 'search',
            ingIndex: idx,
            ingId: ing.id
          })
        : '';
      return `
        <div class="search-result-row" role="button" tabindex="0" data-scroll-ing-idx="${idx}" data-scroll-ing-id="${escAttr(ing.id || '')}">
          <div class="search-result-title-cluster">
            <span class="search-result-name">${esc(ing.name || 'Unnamed ingredient')}</span>
            ${iconsHtml}
          </div>
          <span class="search-result-id">${esc(ing.id || '')}</span>
        </div>
      `;
    }).join('');

    resultsEl.classList?.remove('hidden');
    resultsEl.innerHTML = `
      <div class="search-results-header">
        <span>Matching ingredients</span>
        <span>${matchingIndices.length} of ${totalCount}</span>
      </div>
      <div class="search-results-list">${rowsHtml}</div>
    `;

    UI._bindTagInspectEvents(resultsEl);

    resultsEl.querySelectorAll?.('.search-result-row').forEach(row => {
      const scrollToCard = () => {
        const listEl = document.getElementById('ingredient-list');
        const idx = row.dataset?.scrollIngIdx;
        const card = listEl?.querySelector?.(`.ingredient-card[data-i="${idx}"]`);
        card?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      };
      row.addEventListener('click', (e) => {
        if (e.target?.closest?.('.ing-title-tag-btn, .ing-tags-overflow-btn')) return;
        scrollToCard();
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target?.closest?.('.ing-title-tag-btn, .ing-tags-overflow-btn')) return;
          e.preventDefault();
          scrollToCard();
        }
      });
    });
  },

  filterIngredients({ persist = false } = {}) {
    const searchInput = document.getElementById('ingredient-search-input');
    const clearBtn = document.getElementById('ingredient-search-clear');
    const emptyNotice = document.getElementById('ingredient-search-empty');
    const container = document.getElementById('ingredient-list');
    if (!container) return;

    const dict = UI._getTagDictionary();
    const rawQuery = searchInput ? String(searchInput.value ?? '') : (state.ingredientFilters?.query || '');
    const query = rawQuery.toLowerCase().trim();
    const selectedTagIds = normalizeIngredientFilters(state.ingredientFilters, dict).selectedTagIds;
    state.ingredientFilters = { query: rawQuery, selectedTagIds };
    if (persist) {
      Persistence.save();
    }

    if (clearBtn) {
      clearBtn.classList.toggle('hidden', query === '');
    }

    const hasTagFilters = selectedTagIds.length > 0;
    const isFiltered = query !== '' || hasTagFilters;

    if (state.ingredients.length === 0) {
      if (emptyNotice) emptyNotice.classList.add('hidden');
      UI._renderIngredientSearchResults([], 0, false);
      UI.renderIngredientFilterControls(0, 0);
      return;
    }

    const cards = container.querySelectorAll('.ingredient-card');
    const matchingIndices = [];
    let visibleCount = 0;

    cards.forEach(card => {
      const idx = parseInt(card.dataset.i, 10);
      const stateIng = state.ingredients[idx];
      const ingName = stateIng?.name ?? card.querySelector('.ing-name-input')?.value ?? '';
      const candidate = stateIng
        ? { ...stateIng, name: ingName }
        : { name: ingName, tagIds: [] };
      const matches = matchesIngredientFilters(candidate, { query: rawQuery, selectedTagIds }, dict);
      card.style.display = matches ? '' : 'none';
      if (matches) {
        visibleCount++;
        matchingIndices.push(idx);
      }
    });

    UI.renderIngredientFilterControls(visibleCount, state.ingredients.length);
    UI._renderIngredientSearchResults(matchingIndices, state.ingredients.length, isFiltered);

    if (emptyNotice) {
      if (isFiltered && visibleCount === 0) {
        emptyNotice.classList.remove('hidden');
        const querySpan = emptyNotice.querySelector('.search-query-text');
        if (querySpan) {
          querySpan.textContent = rawQuery.trim() || 'selected tag filters';
        }
      } else {
        emptyNotice.classList.add('hidden');
      }
    }
  },

  renderAppraisalKey() {
    const keyEl = document.getElementById('appraisal-key');
    const toggleBtn = document.getElementById('appraisal-key-toggle-btn');

    if (toggleBtn && typeof toggleBtn.addEventListener === 'function' && !toggleBtn.dataset?.bound) {
      if (toggleBtn.dataset) toggleBtn.dataset.bound = 'true';
      toggleBtn.addEventListener('click', () => {
        const panel = document.getElementById('appraisal-key');
        if (!panel) return;
        const isNowHidden = panel.classList.toggle('hidden');
        toggleBtn.setAttribute('aria-expanded', isNowHidden ? 'false' : 'true');
        toggleBtn.classList.toggle('active', !isNowHidden);
      });
    }

    if (!keyEl) return;

    const intrinsicMetrics = APPRAISAL_METRICS.filter(m => m.category === 'intrinsic');
    const servingMetrics = APPRAISAL_METRICS.filter(m => m.category === 'serving');

    const renderGroup = (label, metrics) => `
      <div class="appraisal-key-group">
        <span class="appraisal-key-group-label">${esc(label)}</span>
        <div class="appraisal-key-items">
          ${metrics.map(m => `
            <div class="appraisal-key-item">
              <span class="appraisal-key-abbr">${esc(m.abbr)}</span>
              <span class="appraisal-key-text"><strong>${esc(m.name)}</strong> — ${esc(m.legendDescription)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    keyEl.innerHTML = `
      <div class="appraisal-key-header">
        <div class="appraisal-key-title-row">
          <span class="appraisal-key-title">Appraisal Key</span>
          <div class="appraisal-key-meta">
            <span>0.00–1.00 scale</span>
            <span>N/A = missing or inapplicable</span>
            <span>Select score pill for math</span>
          </div>
        </div>
        <div class="appraisal-key-note">Descriptive comparison heuristics only, not clinically validated measures of ingredient healthfulness.</div>
      </div>
      <div class="appraisal-key-groups">
        ${renderGroup('Intrinsic Quality', intrinsicMetrics)}
        ${renderGroup('Serving Contribution', servingMetrics)}
      </div>
    `;
  },

  _renderAppraisalPillsHtml(metrics, idx, selectedMetricId) {
    return metrics.map(m => {
      const isSelected = selectedMetricId === m.id;
      return `
        <button type="button"
                class="appraisal-pill tier-${m.tier} ${isSelected ? 'selected' : ''}"
                data-i="${idx}"
                data-metric="${escAttr(m.id)}"
                aria-expanded="${isSelected ? 'true' : 'false'}"
                aria-label="${escAttr(m.name)}: ${escAttr(m.displayScore)}">
          <span class="appraisal-abbr">${esc(m.abbr)}</span>
          <span class="appraisal-val">${esc(m.displayScore)}</span>
        </button>
      `;
    }).join('');
  },

  _renderAppraisalDetailInnerHtml(selectedMetric, idx) {
    if (!selectedMetric) return '';
    const statusText = selectedMetric.score !== null
      ? selectedMetric.displayScore
      : (selectedMetric.naStatus === 'inapplicable' ? 'N/A (inapplicable)' : 'N/A (missing data)');
    return `
      <div class="appraisal-detail-header">
        <div class="appraisal-detail-title-wrap">
          <span class="appraisal-detail-abbr">${esc(selectedMetric.abbr)}</span>
          <span class="appraisal-detail-name">${esc(selectedMetric.name)}</span>
          <span class="appraisal-detail-cat">${esc(selectedMetric.categoryLabel)}</span>
        </div>
        <button type="button" class="appraisal-detail-close" data-i="${idx}" aria-label="Close score details" title="Close">×</button>
      </div>
      <div class="appraisal-detail-grid">
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Score</span>
          <span class="appraisal-detail-val">${esc(statusText)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Measurement</span>
          <span class="appraisal-detail-val">${esc(selectedMetric.rawDisplay)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Units</span>
          <span class="appraisal-detail-val appraisal-mono">${esc(selectedMetric.unit)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Raw Formula</span>
          <span class="appraisal-detail-val appraisal-math">${selectedMetric.rawFormulaHtml || formatMathHtml(selectedMetric.rawFormula)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Scoring Fn</span>
          <span class="appraisal-detail-val appraisal-math">${selectedMetric.scoringFormulaHtml || formatMathHtml(selectedMetric.scoringFormula)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Calculation</span>
          <span class="appraisal-detail-val appraisal-math">${selectedMetric.scoringEvaluatedHtml || formatMathHtml(selectedMetric.scoringEvaluated)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Parameters</span>
          <span class="appraisal-detail-val appraisal-math">${selectedMetric.paramsDisplayHtml || formatMathHtml(selectedMetric.paramsDisplay)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Direction</span>
          <span class="appraisal-detail-val">${esc(selectedMetric.directionLabel)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Meaning</span>
          <span class="appraisal-detail-val">${esc(selectedMetric.explanation)}</span>
        </div>
      </div>
    `;
  },

  _getIngredientAppraisalServings(ing, idx) {
    const ingKey = ing?.id || String(idx);
    const val = appraisalServingsByIngId[ingKey];
    if (val === undefined || val === null) return 1;
    return val;
  },

  _formatServingContextLabel(ing, servingsVal) {
    const mult = typeof servingsVal === 'number' && Number.isFinite(servingsVal) && servingsVal >= 0 ? servingsVal : null;
    const baseSize = typeof ing?.servingSize === 'number' && Number.isFinite(ing.servingSize) && ing.servingSize > 0
      ? ing.servingSize
      : null;
    const unit = typeof ing?.unit === 'string' && ing.unit.trim() ? ing.unit.trim() : 'unit';
    if (mult === null) return 'invalid';
    if (baseSize !== null) {
      const qty = baseSize * mult;
      const qtyStr = Number.isInteger(qty) ? String(qty) : qty.toFixed(1);
      return `${qtyStr} ${unit}`;
    }
    return `${mult} serv`;
  },

  buildIngredientAppraisalInnerHtml(ing, idx) {
    const ingKey = ing.id || String(idx);
    const servingsVal = UI._getIngredientAppraisalServings(ing, idx);
    const appraisal = appraiseIngredient(ing, { servings: servingsVal });
    const selectedMetricId = selectedAppraisalByIngId[ingKey] || null;
    const selectedMetric = selectedMetricId
      ? appraisal.all.find(m => m.id === selectedMetricId) || null
      : null;

    const detailHtml = selectedMetric
      ? `<div class="appraisal-detail" role="region" aria-label="${escAttr(selectedMetric.name)} details">${UI._renderAppraisalDetailInnerHtml(selectedMetric, idx)}</div>`
      : '<div class="appraisal-detail hidden"></div>';

    const servingInputVal = servingsVal === '' ? '' : String(servingsVal);
    const servingQtyLabel = UI._formatServingContextLabel(ing, servingsVal);

    return `
      <div class="ing-appraisal-rows">
        <div class="ing-appraisal-group">
          <div class="ing-appraisal-group-meta">
            <span class="ing-appraisal-group-lbl">Intrinsic</span>
          </div>
          <div class="ing-appraisal-pills" data-group="intrinsic">${UI._renderAppraisalPillsHtml(appraisal.intrinsic, idx, selectedMetricId)}</div>
        </div>
        <div class="ing-appraisal-group">
          <div class="ing-appraisal-group-meta">
            <span class="ing-appraisal-group-lbl">Serving</span>
            <div class="appraisal-servings-ctrl">
              <input type="number"
                     class="appraisal-servings-input"
                     aria-label="Appraisal serving multiplier"
                     value="${escAttr(servingInputVal)}"
                     min="0"
                     step="0.25"
                     data-i="${idx}"
                     inputmode="decimal" />
              <span class="appraisal-servings-suffix">×</span>
            </div>
            <span class="appraisal-servings-qty">${esc(servingQtyLabel)}</span>
          </div>
          <div class="ing-appraisal-pills" data-group="serving">${UI._renderAppraisalPillsHtml(appraisal.serving, idx, selectedMetricId)}</div>
        </div>
      </div>
      ${detailHtml}
    `;
  },

  _bindAppraisalPillAndCloseEvents(wrapEl) {
    if (!wrapEl) return;
    wrapEl.querySelectorAll('.appraisal-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        const cardIdx = parseInt(btn.dataset.i, 10);
        const metricId = btn.dataset.metric;
        const ing = state.ingredients[cardIdx];
        if (!ing) return;
        const ingKey = ing.id || String(cardIdx);
        if (selectedAppraisalByIngId[ingKey] === metricId) {
          delete selectedAppraisalByIngId[ingKey];
        } else {
          selectedAppraisalByIngId[ingKey] = metricId;
        }
        UI.updateIngredientAppraisal(cardIdx);
      });
    });

    const closeBtn = wrapEl.querySelector('.appraisal-detail-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        const cardIdx = parseInt(closeBtn.dataset.i, 10);
        const ing = state.ingredients[cardIdx];
        const ingKey = ing?.id || String(cardIdx);
        delete selectedAppraisalByIngId[ingKey];
        UI.updateIngredientAppraisal(cardIdx);
      });
    }
  },

  bindAppraisalCardEvents(wrapEl, _idx) {
    if (!wrapEl) return;
    UI._bindAppraisalPillAndCloseEvents(wrapEl);

    const servingsInput = wrapEl.querySelector('.appraisal-servings-input');
    if (servingsInput) {
      servingsInput.addEventListener('input', function () {
        const cardIdx = parseInt(this.dataset.i, 10);
        const ing = state.ingredients[cardIdx];
        if (!ing) return;
        const ingKey = ing.id || String(cardIdx);
        const raw = this.value.trim();
        const parsed = raw === '' ? '' : (isNaN(parseFloat(raw)) ? '' : parseFloat(raw));
        appraisalServingsByIngId[ingKey] = parsed;

        const servingPillsEl = wrapEl.querySelector('.ing-appraisal-pills[data-group="serving"]');
        const qtyEl = wrapEl.querySelector('.appraisal-servings-qty');
        const detailEl = wrapEl.querySelector('.appraisal-detail');

        if (servingPillsEl) {
          const appraisal = appraiseIngredient(ing, { servings: parsed });
          const selectedMetricId = selectedAppraisalByIngId[ingKey] || null;
          servingPillsEl.innerHTML = UI._renderAppraisalPillsHtml(appraisal.serving, cardIdx, selectedMetricId);
          if (qtyEl) {
            qtyEl.textContent = UI._formatServingContextLabel(ing, parsed);
          }
          if (detailEl) {
            const selectedMetric = selectedMetricId
              ? appraisal.all.find(m => m.id === selectedMetricId) || null
              : null;
            if (selectedMetric) {
              detailEl.classList.remove('hidden');
              detailEl.setAttribute('role', 'region');
              detailEl.setAttribute('aria-label', `${selectedMetric.name} details`);
              detailEl.innerHTML = UI._renderAppraisalDetailInnerHtml(selectedMetric, cardIdx);
            } else {
              detailEl.classList.add('hidden');
              detailEl.innerHTML = '';
            }
          }
          UI._bindAppraisalPillAndCloseEvents(wrapEl);
        } else {
          UI.updateIngredientAppraisal(cardIdx);
        }
      });
    }
  },

  updateIngredientAppraisal(idx) {
    const container = document.getElementById('ingredient-list');
    if (!container) return;
    const ing = state.ingredients[idx];
    if (!ing) return;
    const wrap = container.querySelector(`.ing-appraisal-wrap[data-i="${idx}"]`);
    if (!wrap) return;
    wrap.innerHTML = UI.buildIngredientAppraisalInnerHtml(ing, idx);
    UI.bindAppraisalCardEvents(wrap, idx);
  },

  initIngredientAddTriggers() {
    ['add-ingredient-top-btn', 'add-ingredient-btn'].forEach(btnId => {
      const btn = document.getElementById(btnId);
      if (btn && typeof btn.addEventListener === 'function' && !btn.dataset?.bound) {
        if (btn.dataset) btn.dataset.bound = 'true';
        btn.addEventListener('click', () => {
          UI.addIngredient();
        });
      }
    });
  },

  _getTagDictionary() {
    if (!Array.isArray(state.tags) || state.tags.length === 0) {
      state.tags = mergeTagDictionary(state.tags);
    }
    return state.tags;
  },

  resetTagPickerState() {
    openTagPickerIngId = null;
    tagPickerCreateOpen = false;
    tagPickerCreateDraft = { name: '', category: 'Custom', icon: 'custom', color: '#f5f5f5' };
    tagPickerCreateError = '';
    Object.keys(tagPickerSearchByIngId).forEach(k => delete tagPickerSearchByIngId[k]);
    UI._closeTagInspector();
  },

  _ensureTagPopoverEl() {
    if (typeof document === 'undefined' || !document.body) return null;
    let pop = document.getElementById('tag-inspector-popover');
    if (!pop && typeof document.createElement === 'function') {
      pop = document.createElement('div');
      pop.id = 'tag-inspector-popover';
      pop.className = 'tag-inspector-popover hidden';
      pop.setAttribute('role', 'tooltip');
      document.body.appendChild(pop);
    }
    if (!tagPopoverGlobalBound && typeof document.addEventListener === 'function') {
      tagPopoverGlobalBound = true;
      document.addEventListener('click', (e) => {
        if (!activeTagPopoverAnchor) return;
        const popEl = document.getElementById('tag-inspector-popover');
        if (popEl && popEl.contains?.(e.target)) return;
        if (e.target?.closest?.('.ing-title-tag-btn, .ing-tags-overflow-btn')) return;
        UI._closeTagInspector();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && activeTagPopoverAnchor) {
          UI._closeTagInspector();
        }
      });
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('scroll', () => {
          if (activeTagPopoverAnchor) UI._closeTagInspector();
        }, true);
        window.addEventListener('resize', () => {
          if (activeTagPopoverAnchor) UI._closeTagInspector();
        });
      }
    }
    return pop;
  },

  _closeTagInspector() {
    activeTagPopoverAnchor = null;
    if (typeof document === 'undefined') return;
    const pop = document.getElementById('tag-inspector-popover');
    if (pop) {
      pop.classList?.add('hidden');
      pop.innerHTML = '';
    }
  },

  _openTagInspector(anchorEl, tags) {
    if (!anchorEl || !Array.isArray(tags) || tags.length === 0) return;
    if (activeTagPopoverAnchor === anchorEl) {
      UI._closeTagInspector();
      return;
    }
    const pop = UI._ensureTagPopoverEl();
    if (!pop) return;

    pop.innerHTML = `<div class="tag-inspector-list">${tags.map(tag => {
      const showCat = tag.category && tag.category.toLowerCase() !== (tag.name || '').toLowerCase();
      return `<div class="tag-inspector-item">${renderTagIconSvg(tag, { size: 15, decorative: true })}<span class="tag-inspector-name">${esc(tag.name)}</span>${showCat ? `<span class="tag-inspector-cat">${esc(tag.category)}</span>` : ''}</div>`;
    }).join('')}</div>`;
    pop.classList?.remove('hidden');
    activeTagPopoverAnchor = anchorEl;

    if (typeof anchorEl.getBoundingClientRect === 'function' && typeof pop.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
      const aRect = anchorEl.getBoundingClientRect();
      const pRect = pop.getBoundingClientRect();
      const vw = window.innerWidth || 440;
      const vh = window.innerHeight || 800;
      const margin = 10;
      let left = aRect.left + (aRect.width / 2) - (pRect.width / 2);
      left = Math.max(margin, Math.min(vw - pRect.width - margin, left));
      let top = aRect.bottom + 6;
      if (top + pRect.height > vh - margin) {
        top = Math.max(margin, aRect.top - pRect.height - 6);
      }
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    }
  },

  _bindTagInspectEvents(rootEl) {
    if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
    rootEl.querySelectorAll('.ing-title-tag-btn, .ing-tags-overflow-btn').forEach(btn => {
      if (btn.dataset?.inspectBound) return;
      if (btn.dataset) btn.dataset.inspectBound = 'true';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dict = UI._getTagDictionary();
        const ingId = btn.dataset?.ingId;
        const ingIdx = btn.dataset?.ingIndex;
        const ing = ingId
          ? findIngredientById(ingId, state.ingredients)
          : (ingIdx !== undefined && ingIdx !== null ? state.ingredients[parseInt(ingIdx, 10)] : null);

        if (btn.dataset?.tagOverflow === 'true') {
          const allTags = ing ? resolveIngredientTags(ing, dict) : [];
          UI._openTagInspector(btn, allTags);
        } else {
          const tagId = btn.dataset?.tagInspect;
          const tag = dict.find(t => t && t.id === tagId);
          if (tag) UI._openTagInspector(btn, [tag]);
        }
      });
    });
  },

  _buildTagPickerDictRowsHtml(ing, idx, query) {
    const dict = UI._getTagDictionary();
    const matches = searchTags(dict, query);
    const assignedSet = new Set(resolveIngredientTags(ing, dict).map(t => t.id));
    const trimmedQuery = (query || '').trim();
    const exactMatch = trimmedQuery !== '' && dict.some(t => t.name.trim().toLowerCase() === trimmedQuery.toLowerCase());

    if (matches.length === 0) {
      return `
        <div class="ing-tag-dict-empty">
          <span>No tags match "${esc(trimmedQuery)}".</span>
          ${trimmedQuery ? `<button type="button" class="ing-tag-quick-create" data-i="${idx}" data-tag-quick-create="${escAttr(trimmedQuery)}">+ Create "${esc(trimmedQuery)}"</button>` : ''}
        </div>
      `;
    }

    const rowsHtml = matches.map(tag => {
      const isAssigned = assignedSet.has(tag.id);
      const showCat = tag.category && tag.category.toLowerCase() !== tag.name.toLowerCase();
      const deleteBtnHtml = tag.isBuiltIn
        ? ''
        : `<button type="button" class="ing-tag-dict-delete" data-i="${idx}" data-tag-delete="${escAttr(tag.id)}" aria-label="${escAttr(`Delete custom tag ${tag.name}`)}" title="${escAttr(`Delete custom tag ${tag.name}`)}">×</button>`;
      return `
        <div class="ing-tag-dict-row">
          <button type="button"
                  class="ing-tag-option-btn${isAssigned ? ' assigned' : ''}"
                  data-i="${idx}"
                  data-tag-toggle="${escAttr(tag.id)}"
                  aria-pressed="${isAssigned ? 'true' : 'false'}">
            ${renderTagIconSvg(tag, { size: 16, decorative: true })}
            <span class="ing-tag-option-name">${esc(tag.name)}</span>
            ${showCat ? `<span class="ing-tag-option-cat">${esc(tag.category)}</span>` : ''}
            <span class="ing-tag-option-check" aria-hidden="true">${isAssigned ? '✓' : ''}</span>
          </button>
          ${deleteBtnHtml}
        </div>
      `;
    }).join('');

    const createHintHtml = trimmedQuery && !exactMatch
      ? `<button type="button" class="ing-tag-quick-create" data-i="${idx}" data-tag-quick-create="${escAttr(trimmedQuery)}">+ Create "${esc(trimmedQuery)}"</button>`
      : '';

    return `${rowsHtml}${createHintHtml}`;
  },

  _buildTagCreateFormHtml(idx) {
    const draft = tagPickerCreateDraft;
    const iconChoicesHtml = TAG_ICON_KEYS.map(key => {
      const isSelected = draft.icon === key;
      const previewTag = {
        name: TAG_ICON_LABELS[key] || key,
        icon: key,
        color: draft.color || '#f5f5f5',
        secondaryColor: '#ffffff'
      };
      return `<button type="button" class="ing-tag-icon-choice${isSelected ? ' selected' : ''}" data-i="${idx}" data-tag-icon-choice="${escAttr(key)}" aria-label="${escAttr(TAG_ICON_LABELS[key] || key)}" title="${escAttr(TAG_ICON_LABELS[key] || key)}" aria-pressed="${isSelected ? 'true' : 'false'}">${renderTagIconSvg(previewTag, { size: 16, decorative: true })}</button>`;
    }).join('');

    const colorChoicesHtml = TAG_COLOR_PRESETS.map(preset => {
      const isSelected = (draft.color || '').toLowerCase() === preset.value.toLowerCase();
      return `<button type="button" class="ing-tag-color-choice${isSelected ? ' selected' : ''}" data-i="${idx}" data-tag-color-choice="${escAttr(preset.value)}" style="background-color:${escAttr(preset.value)}" aria-label="${escAttr(preset.label)}" title="${escAttr(preset.label)}" aria-pressed="${isSelected ? 'true' : 'false'}"></button>`;
    }).join('');

    const errHtml = tagPickerCreateError
      ? `<div class="ing-tag-create-error" role="alert">${esc(tagPickerCreateError)}</div>`
      : '';

    return `
      <div class="ing-tag-create-form" data-i="${idx}">
        <div class="ing-tag-create-fields">
          <input type="text" class="ing-tag-create-name" data-i="${idx}" value="${escAttr(draft.name)}" placeholder="Tag name" aria-label="Custom tag name" maxlength="36" autocomplete="off" />
          <input type="text" class="ing-tag-create-category" data-i="${idx}" value="${escAttr(draft.category)}" placeholder="Category" aria-label="Custom tag category" maxlength="32" autocomplete="off" />
        </div>
        <div>
          <div class="ing-tag-create-sub-label">Symbol</div>
          <div class="ing-tag-icon-palette">${iconChoicesHtml}</div>
        </div>
        <div>
          <div class="ing-tag-create-sub-label">Color</div>
          <div class="ing-tag-color-palette">${colorChoicesHtml}</div>
        </div>
        ${errHtml}
        <div class="ing-tag-create-actions">
          <button type="button" class="ing-tag-create-cancel" data-i="${idx}">Cancel</button>
          <button type="button" class="ing-tag-create-submit" data-i="${idx}">Create &amp; Assign</button>
        </div>
      </div>
    `;
  },

  buildIngredientTagsRowHtml(ing, idx) {
    const dict = UI._getTagDictionary();
    const ingKey = ing.id || String(idx);
    const assigned = resolveIngredientTags(ing, dict);
    const isOpen = openTagPickerIngId === ingKey;
    const query = tagPickerSearchByIngId[ingKey] || '';

    const assignedHtml = assigned.length > 0
      ? assigned.map(tag => `
          <span class="ing-assigned-tag" data-tag-id="${escAttr(tag.id)}">
            ${renderTagIconSvg(tag, { size: 15, decorative: true })}
            <span class="ing-assigned-tag-name">${esc(tag.name)}</span>
            <button type="button" class="ing-assigned-tag-remove" data-i="${idx}" data-tag-remove="${escAttr(tag.id)}" aria-label="${escAttr(`Remove tag ${tag.name}`)}" title="${escAttr(`Remove ${tag.name}`)}">×</button>
          </span>
        `).join('')
      : '<span class="ing-tags-empty-hint">None</span>';

    const pickerHtml = isOpen
      ? `
        <div class="ing-tag-picker" data-i="${idx}" data-id="${escAttr(ingKey)}">
          <div class="ing-tag-picker-top">
            <input type="text" class="ing-tag-search-input" data-i="${idx}" value="${escAttr(query)}" placeholder="Search tags..." aria-label="Search tag dictionary" autocomplete="off" />
            <button type="button" class="ing-tag-new-toggle${tagPickerCreateOpen ? ' active' : ''}" data-i="${idx}" aria-expanded="${tagPickerCreateOpen ? 'true' : 'false'}">+ New</button>
          </div>
          <div class="ing-tag-dict-list" data-i="${idx}">
            ${UI._buildTagPickerDictRowsHtml(ing, idx, query)}
          </div>
          ${tagPickerCreateOpen ? UI._buildTagCreateFormHtml(idx) : ''}
        </div>
      `
      : '';

    return `
      <div class="ing-tags-summary-line">
        <label class="ing-tags-label">Tags</label>
        <div class="ing-tags-assigned-list">${assignedHtml}</div>
        <button type="button" class="ing-tags-edit-btn${isOpen ? ' active' : ''}" data-i="${idx}" data-tag-picker-toggle="${escAttr(ingKey)}" aria-expanded="${isOpen ? 'true' : 'false'}">${isOpen ? 'Done' : '+ Tag'}</button>
      </div>
      ${pickerHtml}
    `;
  },

  _bindTagDictEvents(rowEl, idx) {
    if (!rowEl || typeof rowEl.querySelectorAll !== 'function') return;
    const ing = state.ingredients[idx];
    if (!ing) return;
    const ingKey = ing.id || String(idx);

    rowEl.querySelectorAll('[data-tag-toggle]').forEach(btn => {
      btn.addEventListener('click', function () {
        const tagId = this.dataset.tagToggle;
        const dict = UI._getTagDictionary();
        const isAssigned = resolveIngredientTags(ing, dict).some(t => t.id === tagId);
        if (isAssigned) {
          removeTagFromIngredient(ing, tagId);
        } else {
          assignTagToIngredient(ing, tagId, dict);
        }
        Persistence.save();
        UI.updateIngredientTagsUI(idx, { preserveSearchFocus: true });
      });
    });

    rowEl.querySelectorAll('[data-tag-delete]').forEach(btn => {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        const tagId = this.dataset.tagDelete;
        const dict = UI._getTagDictionary();
        const tag = dict.find(t => t && t.id === tagId);
        if (!tag || tag.isBuiltIn) return;
        const useCount = countIngredientsWithTag(state.ingredients, tagId);
        const msg = useCount > 0
          ? `Delete custom tag "${tag.name}"? It will be removed from ${useCount} ingredient${useCount === 1 ? '' : 's'}.`
          : `Delete custom tag "${tag.name}"?`;
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(msg)) {
          return;
        }
        const res = deleteCustomTag(dict, state.ingredients, tagId);
      if (res.deleted) {
        state.ingredientFilters = normalizeIngredientFilters(state.ingredientFilters, dict);
        UI._closeTagInspector();
        Persistence.save();
        state.ingredients.forEach((_, i) => UI.updateIngredientTagsUI(i, { syncResults: false }));
        UI.renderIngredientFilterControls();
        UI.filterIngredients();
        if (state.result) UI.renderResults({ scroll: false });
      }
      });
    });

    rowEl.querySelectorAll('[data-tag-quick-create]').forEach(btn => {
      btn.addEventListener('click', function () {
        const prefill = this.dataset.tagQuickCreate || tagPickerSearchByIngId[ingKey] || '';
        tagPickerCreateOpen = true;
        tagPickerCreateError = '';
        tagPickerCreateDraft = { name: prefill.trim(), category: 'Custom', icon: 'custom', color: '#f5f5f5' };
        UI.updateIngredientTagsUI(idx);
        const card = document.querySelector?.(`.ingredient-card[data-i="${idx}"]`);
        card?.querySelector?.('.ing-tag-create-name')?.focus?.();
      });
    });
  },

  bindIngredientTagsRowEvents(rowEl, idx) {
    if (!rowEl || typeof rowEl.querySelectorAll !== 'function') return;
    const ing = state.ingredients[idx];
    if (!ing) return;
    const ingKey = ing.id || String(idx);

    const toggleBtn = rowEl.querySelector?.('[data-tag-picker-toggle]');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        if (openTagPickerIngId === ingKey) {
          openTagPickerIngId = null;
          tagPickerCreateOpen = false;
          tagPickerCreateError = '';
        } else {
          const prevKey = openTagPickerIngId;
          openTagPickerIngId = ingKey;
          tagPickerCreateOpen = false;
          tagPickerCreateError = '';
          if (prevKey && prevKey !== ingKey) {
            const prevIdx = state.ingredients.findIndex((it, i2) => (it.id || String(i2)) === prevKey);
            if (prevIdx !== -1) UI.updateIngredientTagsUI(prevIdx, { syncResults: false });
          }
        }
        UI.updateIngredientTagsUI(idx, { syncResults: false });
        if (openTagPickerIngId === ingKey) {
          rowEl.querySelector?.('.ing-tag-search-input')?.focus?.();
        }
      });
    }

    rowEl.querySelectorAll('[data-tag-remove]').forEach(btn => {
      btn.addEventListener('click', function () {
        const tagId = this.dataset.tagRemove;
        removeTagFromIngredient(ing, tagId);
        UI._closeTagInspector();
        Persistence.save();
        UI.updateIngredientTagsUI(idx);
      });
    });

    const searchInput = rowEl.querySelector?.('.ing-tag-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        tagPickerSearchByIngId[ingKey] = this.value;
        const listEl = rowEl.querySelector?.('.ing-tag-dict-list');
        if (listEl) {
          listEl.innerHTML = UI._buildTagPickerDictRowsHtml(ing, idx, this.value);
          UI._bindTagDictEvents(listEl, idx);
        }
      });
    }

    const newToggleBtn = rowEl.querySelector?.('.ing-tag-new-toggle');
    if (newToggleBtn) {
      newToggleBtn.addEventListener('click', () => {
        tagPickerCreateOpen = !tagPickerCreateOpen;
        tagPickerCreateError = '';
        if (tagPickerCreateOpen) {
          const currentQuery = (tagPickerSearchByIngId[ingKey] || '').trim();
          tagPickerCreateDraft = { name: currentQuery, category: 'Custom', icon: 'custom', color: '#f5f5f5' };
        }
        UI.updateIngredientTagsUI(idx, { syncResults: false });
        if (tagPickerCreateOpen) {
          rowEl.querySelector?.('.ing-tag-create-name')?.focus?.();
        }
      });
    }

    UI._bindTagDictEvents(rowEl, idx);

    const createNameInput = rowEl.querySelector?.('.ing-tag-create-name');
    if (createNameInput) {
      createNameInput.addEventListener('input', function () {
        tagPickerCreateDraft.name = this.value;
        if (tagPickerCreateError) {
          tagPickerCreateError = '';
          const errEl = rowEl.querySelector?.('.ing-tag-create-error');
          if (errEl) errEl.textContent = '';
        }
      });
    }
    const createCatInput = rowEl.querySelector?.('.ing-tag-create-category');
    if (createCatInput) {
      createCatInput.addEventListener('input', function () {
        tagPickerCreateDraft.category = this.value;
      });
    }

    rowEl.querySelectorAll('[data-tag-icon-choice]').forEach(btn => {
      btn.addEventListener('click', function () {
        tagPickerCreateDraft.icon = this.dataset.tagIconChoice || 'custom';
        rowEl.querySelectorAll('[data-tag-icon-choice]').forEach(other => {
          const active = other.dataset.tagIconChoice === tagPickerCreateDraft.icon;
          other.classList?.toggle('selected', active);
          other.setAttribute?.('aria-pressed', active ? 'true' : 'false');
        });
      });
    });

    rowEl.querySelectorAll('[data-tag-color-choice]').forEach(btn => {
      btn.addEventListener('click', function () {
        tagPickerCreateDraft.color = this.dataset.tagColorChoice || '#f5f5f5';
        rowEl.querySelectorAll('[data-tag-color-choice]').forEach(other => {
          const active = other.dataset.tagColorChoice === tagPickerCreateDraft.color;
          other.classList?.toggle('selected', active);
          other.setAttribute?.('aria-pressed', active ? 'true' : 'false');
        });
        rowEl.querySelectorAll('[data-tag-icon-choice] .food-tag-icon').forEach(svg => {
          svg.querySelectorAll?.('path, ellipse, circle').forEach(shape => {
            if (shape.getAttribute?.('data-secondary') === 'true') return;
            shape.setAttribute?.('fill', tagPickerCreateDraft.color);
          });
        });
      });
    });

    rowEl.querySelector?.('.ing-tag-create-cancel')?.addEventListener('click', () => {
      tagPickerCreateOpen = false;
      tagPickerCreateError = '';
      UI.updateIngredientTagsUI(idx, { syncResults: false });
    });

    const submitCreate = () => {
      const dict = UI._getTagDictionary();
      const res = createCustomTag(dict, {
        name: tagPickerCreateDraft.name,
        category: tagPickerCreateDraft.category,
        icon: tagPickerCreateDraft.icon,
        color: tagPickerCreateDraft.color
      });
      if (res.error) {
        tagPickerCreateError = res.error;
        UI.updateIngredientTagsUI(idx, { syncResults: false });
        return;
      }
      assignTagToIngredient(ing, res.tag.id, dict);
      tagPickerCreateOpen = false;
      tagPickerCreateError = '';
      tagPickerCreateDraft = { name: '', category: 'Custom', icon: 'custom', color: '#f5f5f5' };
      tagPickerSearchByIngId[ingKey] = '';
      Persistence.save();
      UI.updateIngredientTagsUI(idx);
    };

    rowEl.querySelector?.('.ing-tag-create-submit')?.addEventListener('click', submitCreate);
    [createNameInput, createCatInput].forEach(inp => {
      inp?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitCreate();
        }
      });
    });
  },

  updateIngredientTagsUI(idx, { preserveSearchFocus = false, syncResults = true } = {}) {
    const container = document.getElementById('ingredient-list');
    const ing = state.ingredients[idx];
    if (!container || !ing) return;
    const dict = UI._getTagDictionary();
    const card = container.querySelector?.(`.ingredient-card[data-i="${idx}"]`);
    if (card) {
      const cluster = card.querySelector?.('.ing-name-title-cluster');
      if (cluster) {
        const oldStrip = cluster.querySelector?.('.ing-title-tags');
        const assignedTags = resolveIngredientTags(ing, dict);
        const stripHtml = renderTagIconStripHtml(assignedTags, {
          maxVisible: MAX_VISIBLE_TITLE_TAGS,
          size: 16,
          context: 'title',
          ingIndex: idx,
          ingId: ing.id
        });
        if (oldStrip) oldStrip.remove?.();
        if (stripHtml && typeof cluster.insertAdjacentHTML === 'function') {
          cluster.insertAdjacentHTML('beforeend', stripHtml);
          UI._bindTagInspectEvents(cluster);
        }
      }
      const tagsRow = card.querySelector?.(`.ing-tags-row[data-i="${idx}"]`);
      if (tagsRow) {
        tagsRow.innerHTML = UI.buildIngredientTagsRowHtml(ing, idx);
        UI.bindIngredientTagsRowEvents(tagsRow, idx);
        if (preserveSearchFocus) {
          const searchEl = tagsRow.querySelector?.('.ing-tag-search-input');
          if (searchEl) {
            searchEl.focus?.();
            const len = searchEl.value?.length || 0;
            searchEl.setSelectionRange?.(len, len);
          }
        }
      }
    }
      if (syncResults && state.result) {
        UI.renderResults({ scroll: false });
      }
      UI.renderIngredientFilterControls();
      if (state.ingredientFilters?.selectedTagIds?.length > 0 || (state.ingredientFilters?.query || '').trim() !== '') {
        UI.filterIngredients();
      }
    },

  renderIngredients() {
    UI.renderAppraisalKey();
    UI.renderIngredientSortControls();
    UI.renderIngredientFilterControls();
    UI.initIngredientAddTriggers();
    const container = document.getElementById('ingredient-list');
    if (!container) return;

    if (state.ingredients.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-title">No ingredients</div>
          <div class="empty-desc">Add an ingredient or import a JSON database.</div>
        </div>
      `;
      UI.filterIngredients();
      return;
    }

    state.ingredients.forEach(ing => {
      ensureIngredientId(ing, state.ingredients);
    });
    ingredientRecencyTracker.capture(state.ingredients);

    const orderedIndices = UI.getSortedIngredientIndices();

    container.innerHTML = orderedIndices.map((i) => {
      const ing = state.ingredients[i];
      const mode = ing.quantityMode === 'discrete' ? 'discrete' : 'continuous';
      const avail = resolveAvailability(ing.availability);
      const availHint = avail === 'low'
        ? 'Limited supply'
        : avail === 'limited'
          ? 'Very little remaining'
          : avail === 'out'
            ? 'None available — will not be used'
            : 'Fully available';
      const pref = resolvePreference(ing.preference);
      const isVolumeUnit = normalizePhysicalUnit(ing.unit)?.dimension === 'volume';
      const hasInvalidDensity = typeof ing.density === 'number' && (!Number.isFinite(ing.density) || ing.density <= 0);
      const prefHint = pref === 'preferred'
        ? 'Favored when comparable'
        : pref === 'not_preferred'
          ? 'Avoided unless needed'
          : 'No preference bias';
      const dict = UI._getTagDictionary();
      const assignedTags = resolveIngredientTags(ing, dict);
      const titleTagsHtml = renderTagIconStripHtml(assignedTags, {
        maxVisible: MAX_VISIBLE_TITLE_TAGS,
        size: 16,
        context: 'title',
        ingIndex: i,
        ingId: ing.id
      });

      return `
      <div class="ingredient-card" data-i="${i}" data-id="${escAttr(ing.id)}" data-preference="${pref}">
        <div class="ing-row ing-name-row">
          <div class="ing-name-wrap">
            <div class="ing-name-title-cluster">
              <span class="ing-name-sizer" data-value="${escAttr(ing.name || 'Ingredient name')}">
                <input type="text" size="1" class="ing-name-input" aria-label="Ingredient name" value="${escAttr(ing.name)}" data-i="${i}" data-f="name" placeholder="Ingredient name" />
              </span>
              ${titleTagsHtml}
            </div>
            <div class="ing-id-meta ing-id-badge"><span class="ing-id-label">ID:</span> <span class="ing-id-value">${esc(ing.id)}</span></div>
          </div>
          <button type="button" class="del-btn" data-del="${i}" aria-label="Delete ingredient" title="Delete">×</button>
        </div>

        <div class="ing-grid ing-serving-grid">
          <div class="ing-field">
            <label for="ing-${i}-serv">Serving size</label>
            <input type="number" id="ing-${i}-serv" value="${ing.servingSize !== undefined && ing.servingSize !== null ? ing.servingSize : ''}" min="0" step="1"
                   data-i="${i}" data-f="servingSize" placeholder="100" inputmode="decimal" />
          </div>
          <div class="ing-field">
            <label for="ing-${i}-unit">Unit</label>
            <select id="ing-${i}-unit" class="unit-select" data-i="${i}" data-f="unit">
              <option value="g" ${ing.unit === 'g' ? 'selected' : ''}>g</option>
              <option value="mL" ${ing.unit === 'mL' ? 'selected' : ''}>mL</option>
              ${ing.unit && ing.unit !== 'g' && ing.unit !== 'mL' ? `<option value="${escAttr(ing.unit)}" selected>${esc(ing.unit)}</option>` : ''}
            </select>
          </div>
          <div class="ing-field ing-density-field${isVolumeUnit ? '' : ' hidden'}">
            <label for="ing-${i}-density">Density (g/mL)</label>
            <input type="number" id="ing-${i}-density" class="${hasInvalidDensity ? 'input-error' : ''}"
                   value="${ing.density !== undefined && ing.density !== null ? ing.density : ''}"
                   min="0" step="any" data-i="${i}" data-f="density"
                   placeholder="Required for CE (e.g. 1.03)" inputmode="decimal" />
          </div>
        </div>

        <div class="ing-macros-wrap">
          <div class="ing-macro-header">
            <span>Calories</span>
            <span>Protein</span>
            <span>Carbs</span>
            <span>Fat</span>
          </div>
          <div class="ing-macro-inputs">
            <input type="number" aria-label="Calories" value="${ing.calories !== undefined && ing.calories !== null ? ing.calories : ''}" min="0" step="1"
                   data-i="${i}" data-f="calories" placeholder="0" inputmode="decimal" />
            <input type="number" aria-label="Protein" value="${ing.protein !== undefined && ing.protein !== null ? ing.protein : ''}" min="0" step="0.1"
                   data-i="${i}" data-f="protein" placeholder="0" inputmode="decimal" />
            <input type="number" aria-label="Carbs" value="${ing.carbs !== undefined && ing.carbs !== null ? ing.carbs : ''}" min="0" step="0.1"
                   data-i="${i}" data-f="carbs" placeholder="0" inputmode="decimal" />
            <input type="number" aria-label="Fat" value="${ing.fat !== undefined && ing.fat !== null ? ing.fat : ''}" min="0" step="0.1"
                   data-i="${i}" data-f="fat" placeholder="0" inputmode="decimal" />
          </div>
          <div class="ing-micro-header">
            <span>Fiber (g)</span>
            <span>Sodium (mg)</span>
            <span>Potassium (mg)</span>
          </div>
          <div class="ing-micro-inputs">
            <input type="number" aria-label="Dietary Fiber (g)" class="${typeof ing.fiber === 'number' && ing.fiber < 0 ? 'input-error' : ''}" value="${ing.fiber !== undefined && ing.fiber !== null ? ing.fiber : ''}" min="0" step="any"
                   data-i="${i}" data-f="fiber" placeholder="—" inputmode="decimal" />
            <input type="number" aria-label="Sodium (mg)" class="${typeof ing.sodium === 'number' && ing.sodium < 0 ? 'input-error' : ''}" value="${ing.sodium !== undefined && ing.sodium !== null ? ing.sodium : ''}" min="0" step="any"
                   data-i="${i}" data-f="sodium" placeholder="—" inputmode="decimal" />
            <input type="number" aria-label="Potassium (mg)" class="${typeof ing.potassium === 'number' && ing.potassium < 0 ? 'input-error' : ''}" value="${ing.potassium !== undefined && ing.potassium !== null ? ing.potassium : ''}" min="0" step="any"
                   data-i="${i}" data-f="potassium" placeholder="—" inputmode="decimal" />
          </div>
        </div>

        <div class="ing-appraisal-wrap" data-i="${i}">
          ${UI.buildIngredientAppraisalInnerHtml(ing, i)}
        </div>

        <div class="ing-grid ing-bounds-grid">
          <div class="ing-field">
            <label for="ing-${i}-min">Min servings</label>
            <input type="number" id="ing-${i}-min" value="${ing.minServings !== undefined && ing.minServings !== null ? ing.minServings : ''}" min="0" step="0.5"
                   data-i="${i}" data-f="minServings" placeholder="0" inputmode="decimal" />
          </div>
          <div class="ing-field">
            <label for="ing-${i}-max">Max servings</label>
            <input type="number" id="ing-${i}-max" value="${ing.maxServings !== undefined && ing.maxServings !== null ? ing.maxServings : ''}" min="0.1" step="0.5"
                   data-i="${i}" data-f="maxServings" placeholder="5" inputmode="decimal" />
          </div>
        </div>

        <div class="ing-mode-row">
          <div class="ing-mode-header">
            <label>Quantity Mode</label>
            <span class="ing-mode-hint">${mode === 'discrete' ? 'Whole servings only' : 'Fractional servings allowed'}</span>
          </div>
          <div class="segmented-control" role="radiogroup" aria-label="Quantity Mode">
            <button type="button" class="segmented-btn ${mode === 'discrete' ? 'active' : ''}"
                    data-i="${i}" data-mode="discrete" role="radio" aria-checked="${mode === 'discrete'}">
              Discrete
            </button>
            <button type="button" class="segmented-btn ${mode !== 'discrete' ? 'active' : ''}"
                    data-i="${i}" data-mode="continuous" role="radio" aria-checked="${mode !== 'discrete'}">
              Continuous
            </button>
          </div>
        </div>

        <div class="ing-mode-row">
          <div class="ing-mode-header">
            <label>Availability</label>
            <span class="ing-mode-hint">${availHint}</span>
          </div>
          <div class="segmented-control segmented-control-avail" role="radiogroup" aria-label="Availability">
            <button type="button" class="segmented-btn ${avail === 'normal' ? 'active' : ''}"
                    data-i="${i}" data-availability="normal" role="radio" aria-checked="${avail === 'normal'}">
              Normal
            </button>
            <button type="button" class="segmented-btn ${avail === 'low' ? 'active' : ''}"
                    data-i="${i}" data-availability="low" role="radio" aria-checked="${avail === 'low'}">
              Low
            </button>
            <button type="button" class="segmented-btn ${avail === 'limited' ? 'active' : ''}"
                    data-i="${i}" data-availability="limited" role="radio" aria-checked="${avail === 'limited'}">
              Limited
            </button>
            <button type="button" class="segmented-btn ${avail === 'out' ? 'active' : ''}"
                    data-i="${i}" data-availability="out" role="radio" aria-checked="${avail === 'out'}">
              Out
            </button>
          </div>
        </div>

        <div class="ing-mode-row">
          <div class="ing-mode-header">
            <label>Preference</label>
            <span class="ing-mode-hint">${prefHint}</span>
          </div>
          <div class="segmented-control segmented-control-pref" role="radiogroup" aria-label="Preference">
            <button type="button" class="segmented-btn ${pref === 'preferred' ? 'active' : ''}"
                    data-i="${i}" data-preference="preferred" role="radio" aria-checked="${pref === 'preferred'}">
              Preferred
            </button>
            <button type="button" class="segmented-btn ${pref === 'neutral' ? 'active' : ''}"
                    data-i="${i}" data-preference="neutral" role="radio" aria-checked="${pref === 'neutral'}">
              Neutral
            </button>
            <button type="button" class="segmented-btn ${pref === 'not_preferred' ? 'active' : ''}"
                    data-i="${i}" data-preference="not_preferred" role="radio" aria-checked="${pref === 'not_preferred'}">
              Not Preferred
            </button>
          </div>
        </div>

        <div class="ing-tags-row" data-i="${i}">
          ${UI.buildIngredientTagsRowHtml(ing, i)}
        </div>
      </div>
    `;
    }).join('');

    container.querySelectorAll('input, select').forEach(input => {
      const eventName = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(eventName, function () {
        const field = this.dataset.f;
        if (!field) return;
        const idx = parseInt(this.dataset.i, 10);
        if (field === 'name' || field === 'unit') {
          state.ingredients[idx][field] = this.value;
          if (field === 'name') {
            if (this.parentElement?.classList?.contains?.('ing-name-sizer')) {
              this.parentElement.dataset.value = this.value || this.placeholder || '';
            }
            UI.filterIngredients();
          } else {
            if (field === 'unit') {
              const card = this.closest?.('.ingredient-card');
              const densityWrap = card?.querySelector?.('.ing-density-field');
              if (densityWrap?.classList) {
                const isVol = normalizePhysicalUnit(this.value)?.dimension === 'volume';
                densityWrap.classList.toggle('hidden', !isVol);
              }
            }
            UI.updateIngredientAppraisal(idx);
            if (field === 'unit') {
              UI.updateMeasuredFoodPreview();
              UI.updateMaxConsumptionPreview();
              if (doesFieldAffectSort(activeIngredientSort.key, 'unit')) {
                UI.applyIngredientSortOrder();
              }
            }
          }
        } else {
          const val = this.value.trim();
          if (val === '') {
            state.ingredients[idx][field] = '';
            this.classList?.remove('input-error');
          } else {
            const parsed = Number(val);
            const isPositiveField = field === 'servingSize' || field === 'maxServings' || field === 'density';
            const isInvalid = !Number.isFinite(parsed) || (isPositiveField ? parsed <= 0 : parsed < 0);
            this.classList?.toggle('input-error', isInvalid);
            state.ingredients[idx][field] = Number.isFinite(parsed) ? parsed : val;
          }
          if (['servingSize', 'density', 'calories', 'protein', 'carbs', 'fiber', 'fat', 'sodium', 'potassium'].includes(field)) {
            UI.updateIngredientAppraisal(idx);
          }
          if (['servingSize', 'fiber', 'sodium', 'potassium'].includes(field) && val !== '' && Number.isFinite(Number(val)) && Number(val) >= 0) {
            Optimization.recalculateHistoricalNutrients();
          }
          UI.updateMeasuredFoodPreview();
          UI.updateMaxConsumptionPreview();
        }
        Persistence.save();
      });
    });

    if (typeof container.addEventListener === 'function' && !container.dataset?.sortChangeBound) {
      if (container.dataset) container.dataset.sortChangeBound = 'true';
      container.addEventListener('change', (e) => {
        const target = e?.target;
        if (!target) return;
        const field = target.dataset?.f;
        if (field && doesFieldAffectSort(activeIngredientSort.key, field)) {
          UI.applyIngredientSortOrder();
          return;
        }
        if (target.classList?.contains('appraisal-servings-input') && doesFieldAffectSort(activeIngredientSort.key, 'servings')) {
          UI.applyIngredientSortOrder();
        }
      });
    }

    container.querySelectorAll('.ing-appraisal-wrap').forEach(wrap => {
      const idx = parseInt(wrap.dataset.i, 10);
      UI.bindAppraisalCardEvents(wrap, idx);
    });

    container.querySelectorAll('.ing-tags-row').forEach(rowEl => {
      const idx = parseInt(rowEl.dataset.i, 10);
      UI.bindIngredientTagsRowEvents(rowEl, idx);
    });

    UI._bindTagInspectEvents(container);

    container.querySelectorAll('.segmented-btn[data-mode]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const mode = this.dataset.mode;
        state.ingredients[idx].quantityMode = mode;
        Persistence.save();
        UI.renderIngredients();
        UI.updateMeasuredFoodPreview();
        UI.updateMaxConsumptionPreview();
      });
    });

    container.querySelectorAll('.segmented-btn[data-availability]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const avail = this.dataset.availability;
        state.ingredients[idx].availability = avail;
        Persistence.save();
        UI.renderIngredients();
        UI.updateMaxConsumptionPreview();
      });
    });

    container.querySelectorAll('.segmented-btn[data-preference]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const prefVal = resolvePreference(this.dataset.preference);
        state.ingredients[idx].preference = prefVal;
        Persistence.save();
        UI.renderIngredients();
      });
    });

    UI.filterIngredients();

    container.querySelectorAll('.del-btn').forEach(btn => {
      btn.addEventListener('click', function () {
        const delIdx = parseInt(this.dataset.del, 10);
        const removed = state.ingredients.splice(delIdx, 1)[0];
        if (removed) {
          if (removed.id && selectedAppraisalByIngId[removed.id]) {
            delete selectedAppraisalByIngId[removed.id];
          }
          if (removed.id && appraisalServingsByIngId[removed.id] !== undefined) {
            delete appraisalServingsByIngId[removed.id];
          }
          const matchKey = (key) => Boolean(removed.id && key.endsWith(`_${removed.id}`));

          if (state.eatenItems) {
            Object.keys(state.eatenItems).forEach(key => {
              if (matchKey(key)) delete state.eatenItems[key];
            });
          }
          if (state.actuals) {
            Object.keys(state.actuals).forEach(key => {
              if (matchKey(key)) delete state.actuals[key];
            });
          }
          if (removed.id) {
            consolidatedDraftByFoodId.delete(removed.id);
          }
        }
        if (state.result) {
          state.result = null;
          UI.hideResults();
        }
        Persistence.save();
        UI.renderIngredients();
      });
    });

    UI.filterIngredients();
  },

  addIngredient() {
    const searchInput = document.getElementById('ingredient-search-input');
    if (searchInput && searchInput.value) {
      searchInput.value = '';
    }
    if (state.ingredientFilters) {
      state.ingredientFilters = { query: '', selectedTagIds: [] };
    }
    const newIng = {
      id: generateIngredientId(state.ingredients),
      name: '',
      servingSize: '',
      unit: 'g',
      calories: '',
      protein: '',
      carbs: '',
      fiber: '',
      fat: '',
      sodium: '',
      potassium: '',
      minServings: '',
      maxServings: '',
      quantityMode: 'continuous',
      availability: 'normal',
      preference: 'neutral',
      tagIds: []
    };
    state.ingredients.push(newIng);
    ingredientRecencyTracker.capture(state.ingredients);
    const newIdx = state.ingredients.length - 1;
    Persistence.save();
    UI.renderIngredients();
    const listEl = document.getElementById('ingredient-list');
    const cards = listEl?.querySelectorAll('.ingredient-card');
    if (cards && cards.length > 0) {
      const targetCard = Array.from(cards).find(
        c => (c.dataset?.id && c.dataset.id === newIng.id) || c.dataset?.i === String(newIdx)
      ) || cards[cards.length - 1];
      const nameInput = targetCard.querySelector('.ing-name-input');
      if (nameInput) {
        nameInput.focus();
        nameInput.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  },

  // ── WEIGHTS & LIMITS ──
  renderWeights() {
    const fields = [
      { key: 'calories', label: 'Calories Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.calories },
      { key: 'protein', label: 'Protein Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.protein },
      { key: 'carbs', label: 'Carbs Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.carbs },
      { key: 'fat', label: 'Fat Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.fat },
      { key: 'preference', label: 'Preference Weight', group: 'weights', step: '0.05', min: 0, val: (typeof state.weights?.preference === 'number' && Number.isFinite(state.weights.preference) && state.weights.preference >= 0) ? state.weights.preference : DEFAULT_PREFERENCE_WEIGHT },
      { key: 'minIngredients', label: 'Min Items', group: 'mealConstraints', step: '1', min: 0, val: state.mealConstraints?.minIngredients ?? 1 },
      { key: 'maxIngredients', label: 'Max Items', group: 'mealConstraints', step: '1', min: 1, val: state.mealConstraints?.maxIngredients ?? 4 }
    ];
    const container = document.getElementById('weight-fields');
    if (!container) return;

    container.innerHTML = fields.map(f => `
      <div class="weight-field">
        <label for="setting-${f.key}">${f.label}</label>
        <input type="number" id="setting-${f.key}"
               value="${f.val}"
               data-group="${f.group}"
               data-key="${f.key}"
               min="${f.min}" step="${f.step}" inputmode="decimal" />
      </div>
    `).join('');

    fields.forEach(f => {
      const input = document.getElementById(`setting-${f.key}`);
      if (input) {
        input.addEventListener('input', function () {
          const val = parseFloat(this.value);
          const num = isNaN(val) ? 0 : Math.max(0, val);
          if (this.dataset.group === 'weights') {
            state.weights[this.dataset.key] = num;
          } else if (this.dataset.group === 'mealConstraints') {
            if (!state.mealConstraints) state.mealConstraints = {};
            state.mealConstraints[this.dataset.key] = num;
          }
          Persistence.save();
        });
      }
    });

    const microContainer = document.getElementById('micro-opt-controls');
    if (microContainer) {
      const mo = state.micronutrientOptimization || DEFAULT_MICRONUTRIENT_OPTIMIZATION;
      const moEnabled = mo.enabled === true;
      const moWeight = (typeof mo.weight === 'number' && Number.isFinite(mo.weight) && mo.weight >= 0)
        ? mo.weight
        : DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight;
      microContainer.innerHTML = `
        <div class="micro-opt-controls">
          <label class="max-consumption-bounds-toggle" for="setting-micro-opt-enabled">
            <input type="checkbox" id="setting-micro-opt-enabled" ${moEnabled ? 'checked' : ''} />
            <span>Optimize Micronutrients (soft)</span>
          </label>
          <div class="weight-field">
            <label for="setting-micro-opt-weight">Micronutrient Weight</label>
            <input type="number" id="setting-micro-opt-weight"
                   value="${moWeight}"
                   min="0" step="0.1" inputmode="decimal" />
          </div>
        </div>
      `;
      const toggleEl = document.getElementById('setting-micro-opt-enabled');
      const weightEl = document.getElementById('setting-micro-opt-weight');
      if (toggleEl) {
        toggleEl.addEventListener('change', function () {
          if (!state.micronutrientOptimization || typeof state.micronutrientOptimization !== 'object') {
            state.micronutrientOptimization = { ...DEFAULT_MICRONUTRIENT_OPTIMIZATION };
          }
          state.micronutrientOptimization.enabled = Boolean(this.checked);
          Persistence.save();
        });
      }
      if (weightEl) {
        weightEl.addEventListener('input', function () {
          const val = parseFloat(this.value);
          const num = isNaN(val) ? 0 : Math.max(0, val);
          if (!state.micronutrientOptimization || typeof state.micronutrientOptimization !== 'object') {
            state.micronutrientOptimization = { ...DEFAULT_MICRONUTRIENT_OPTIMIZATION };
          }
          state.micronutrientOptimization.weight = num;
          Persistence.save();
        });
      }
    }
  },

  // ── CUSTOM FOODS & MEALS ──
  renderCustomFoods() {
    const listEl = document.getElementById('custom-foods-list');
    const countBadge = document.getElementById('custom-foods-count');
    const totalsContainer = document.getElementById('custom-foods-totals-container');
    const addBtn = document.getElementById('add-custom-food-btn');
    const removeAllBtn = document.getElementById('remove-all-custom-foods-btn');

    UI.renderMeasuredFoodSection();

    const hasItems = Boolean(state.customFoods && state.customFoods.length > 0);

    if (countBadge) {
      countBadge.textContent = String(state.customFoods ? state.customFoods.length : 0);
    }

    if (addBtn && !addBtn.dataset.bound) {
      addBtn.dataset.bound = 'true';
      addBtn.addEventListener('click', () => {
        UI.openCustomFoodForm();
      });
    }

    if (removeAllBtn) {
      // Toggle visibility
      removeAllBtn.classList.toggle('hidden', !hasItems);

      // Bind once
      if (!removeAllBtn.dataset.bound) {
        removeAllBtn.dataset.bound = 'true';
        removeAllBtn.addEventListener('click', () => {
          if (!state.customFoods || state.customFoods.length === 0) return;
          const count = state.customFoods.length;
          const label = count === 1 ? '1 custom food' : `${count} custom foods`;
          if (!window.confirm(`Remove all ${label}? This cannot be undone.`)) return;
          state.customFoods.length = 0;
          Persistence.save();
          UI.renderCustomFoods();
          UI.markSolutionStale();
        });
      }
    }

    if (!listEl) return;

    if (!state.customFoods || state.customFoods.length === 0) {
      listEl.innerHTML = '<div class="custom-food-empty">No custom foods added.</div>';
      if (totalsContainer) {
        totalsContainer.classList.add('hidden');
        totalsContainer.innerHTML = '';
      }
      return;
    }

    listEl.innerHTML = state.customFoods.map(cf => {
      // Find assigned meal name
      const resolved = resolveMeal(cf.meal, state.meals);
      const mealName = resolved ? resolved.name : 'Unassigned';

      // Format macros
      const isEstCal = cf.confidence?.calories === 'estimated';
      const isEstPro = cf.confidence?.protein === 'estimated';
      const isEstCarb = cf.confidence?.carbs === 'estimated';
      const isEstFat = cf.confidence?.fat === 'estimated';
      const isEstFib = cf.confidence?.fiber === 'estimated';
      const isEstSod = cf.confidence?.sodium === 'estimated';
      const isEstPot = cf.confidence?.potassium === 'estimated';

      const fmtRangeTag = (r) => (r && typeof r.min === 'number' && typeof r.max === 'number'
        ? ` <span class="cf-range-tag">[${formatCleanNutrient(r.min)}–${formatCleanNutrient(r.max)}]</span>`
        : '');

      const calStr = cf.calories !== null ? `${isEstCal ? '~' : ''}${Math.round(cf.calories)} kcal${fmtRangeTag(cf.ranges?.calories)}` : '—';
      const proStr = cf.protein !== null ? `${isEstPro ? '~' : ''}${formatCleanNutrient(cf.protein)}P${fmtRangeTag(cf.ranges?.protein)}` : '—P';
      const carbStr = cf.carbs !== null ? `${isEstCarb ? '~' : ''}${formatCleanNutrient(cf.carbs)}C${fmtRangeTag(cf.ranges?.carbs)}` : '—C';
      const fatStr = cf.fat !== null ? `${isEstFat ? '~' : ''}${formatCleanNutrient(cf.fat)}F${fmtRangeTag(cf.ranges?.fat)}` : '—F';

      const fibVal = parseOptionalNutrient(cf.fiber);
      const sodVal = parseOptionalNutrient(cf.sodium);
      const potVal = parseOptionalNutrient(cf.potassium);
      const hasMicros = fibVal !== null || sodVal !== null || potVal !== null;
      const microRowHtml = hasMicros
        ? `<div class="custom-food-micros">
            <span class="cf-stat-item">Fib: ${fibVal !== null ? `${isEstFib ? '~' : ''}${formatCleanNutrient(fibVal)}g${fmtRangeTag(cf.ranges?.fiber)}` : '—'}</span>
            <span class="cf-stat-item">Na: ${sodVal !== null ? `${isEstSod ? '~' : ''}${formatCleanNutrient(sodVal)}mg${fmtRangeTag(cf.ranges?.sodium)}` : '—'}</span>
            <span class="cf-stat-item">K: ${potVal !== null ? `${isEstPot ? '~' : ''}${formatCleanNutrient(potVal)}mg${fmtRangeTag(cf.ranges?.potassium)}` : '—'}</span>
          </div>`
        : '';

      // Confidence badge text
      const hasEstimated = isEstCal || isEstPro || isEstCarb || isEstFat || isEstFib || isEstSod || isEstPot;
      let confLabel = 'Known';
      if (hasEstimated) {
        confLabel = 'Estimated';
      } else if (cf.calories !== null && cf.protein === null && cf.carbs === null && cf.fat === null) {
        confLabel = 'Calories known';
      }

      const qtyDesc = describeFoodQuantity(cf, {
        knownIngredients: state.ingredients,
        physicalFormatter: formatQuantity
      });
      const resolvedCf = resolveCustomFoodConsumedQuantity(cf, state.eatenItems);
      const loggedAmt = resolvedCf.loggedQty;
      const eatenAmt = resolvedCf.eatenQuantity;
      const isFullyEaten = loggedAmt > 0 ? (loggedAmt - eatenAmt) < 1e-6 : eatenAmt > 0;
      const isUneaten = !(eatenAmt > 0);
      const isPartial = !isUneaten && !isFullyEaten;
      const consumptionStatus = isUneaten ? 'uneaten' : (isPartial ? 'partial' : 'eaten');
      const consumptionStatusLabel = isUneaten ? 'Not eaten' : (isPartial ? 'Partial' : 'Eaten');
      const hasIncompleteConsumption = isUneaten || isPartial;
      const progressNote = hasIncompleteConsumption
        ? ` · ${formatConsumptionProgress(cf, eatenAmt, loggedAmt, {
            knownIngredients: state.ingredients,
            eatenServings: cf.eatenServings,
            plannedServings: cf.servings,
            physicalFormatter: formatQuantity
          })}`
        : '';
      const qtyLabel = `${qtyDesc.text}${progressNote}`;

      const cfMode = resolveFoodQuantityMode(cf, state.ingredients);
      const cfIsDiscrete = cfMode === QUANTITY_MODES.DISCRETE;
      const cfServingSize = resolveServingSize(cf, state.ingredients) || 1;
      const cfMaxInput = cfIsDiscrete ? (loggedAmt / cfServingSize) : loggedAmt;
      const cfCurInput = cfIsDiscrete ? (eatenAmt / cfServingSize) : eatenAmt;
      const cfInputUnit = cfIsDiscrete ? 'servings' : (cf.unit || '');

      return `
        <div class="custom-food-entry is-cf-${consumptionStatus}" data-id="${escAttr(cf.id)}">
          <div class="custom-food-entry-top">
            <div class="custom-food-title-wrap">
              <span class="custom-food-name">${esc(cf.name)}</span>
              <span class="custom-food-sub">${esc(qtyLabel)} · ${esc(mealName)}</span>
            </div>
            <span class="custom-food-meal-tag">${esc(mealName)}</span>
          </div>
          <div class="custom-food-macros">
            <span class="cf-stat-item">${calStr}</span>
            <span class="cf-stat-item">${proStr}</span>
            <span class="cf-stat-item">${carbStr}</span>
            <span class="cf-stat-item">${fatStr}</span>
          </div>
          ${microRowHtml}
          <div class="custom-food-entry-bottom">
            <div class="custom-food-badges">
              <span class="custom-food-confidence-badge ${hasEstimated ? 'has-estimated' : ''}">${confLabel}</span>
              <span class="custom-food-status-badge is-${consumptionStatus}">${consumptionStatusLabel}</span>
            </div>
            <div class="custom-food-entry-actions">
              <button type="button" class="btn-cf-action btn-cf-toggle-eaten" data-id="${escAttr(cf.id)}" data-action="${isFullyEaten ? 'unmark' : 'mark'}">${isFullyEaten ? 'Uneaten' : 'Mark Eaten'}</button>
              <button type="button" class="btn-cf-action btn-cf-partial" data-id="${escAttr(cf.id)}">Log Eaten</button>
              <button type="button" class="btn-cf-action btn-cf-edit" data-id="${escAttr(cf.id)}">Edit</button>
              <button type="button" class="btn-cf-action btn-cf-remove" data-id="${escAttr(cf.id)}">Remove</button>
            </div>
          </div>
          <div class="custom-food-partial-form hidden" data-partial-for="${escAttr(cf.id)}" data-mode="${escAttr(cfMode)}" data-serving-size="${cfServingSize}" data-logged="${loggedAmt}">
            <div class="custom-food-partial-row">
              <label class="custom-food-partial-label" for="cf-partial-input-${escAttr(cf.id)}">Eaten (${esc(cfInputUnit)}, max ${formatCleanNutrient(cfMaxInput, { decimals: 2 })})</label>
              <input type="number" id="cf-partial-input-${escAttr(cf.id)}" class="cf-input-num custom-food-partial-input" min="0" max="${cfMaxInput}" step="any" value="${cfCurInput}" inputmode="decimal" />
              <button type="button" class="btn-cf-action btn-cf-partial-save" data-id="${escAttr(cf.id)}">Save</button>
              <button type="button" class="btn-cf-action btn-cf-partial-cancel" data-id="${escAttr(cf.id)}">Cancel</button>
            </div>
            <div class="cf-form-error-msg custom-food-partial-error hidden"></div>
          </div>
        </div>
      `;
    }).join('');

    // Wire up consumption, edit, and remove actions (single source of truth: recordPartialConsumption)
    const refreshAfterCustomFoodChange = () => {
      Persistence.save();
      UI.renderCustomFoods();
      if (state.result) {
        UI.renderResults({ scroll: false });
      }
      UI.renderConsumptionCard();
    };

    listEl.querySelectorAll('.btn-cf-toggle-eaten').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cf = state.customFoods.find(item => item.id === btn.dataset.id);
        if (!cf) return;
        const resolvedCf = resolveCustomFoodConsumedQuantity(cf, state.eatenItems);
        const nextEaten = btn.dataset.action === 'unmark' ? 0 : resolvedCf.loggedQty;
        const res = recordPartialConsumption(cf.id, nextEaten, state);
        if (!res.errors?.length) {
          refreshAfterCustomFoodChange();
        }
      });
    });

    listEl.querySelectorAll('.btn-cf-partial').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const form = listEl.querySelector(`.custom-food-partial-form[data-partial-for="${btn.dataset.id}"]`);
        if (!form) return;
        const isHidden = form.classList.toggle('hidden');
        if (!isHidden) {
          const inp = form.querySelector('.custom-food-partial-input');
          inp?.focus();
          inp?.select?.();
        }
      });
    });

    listEl.querySelectorAll('.btn-cf-partial-cancel').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const form = listEl.querySelector(`.custom-food-partial-form[data-partial-for="${btn.dataset.id}"]`);
        if (form) {
          form.classList.add('hidden');
          const errEl = form.querySelector('.custom-food-partial-error');
          if (errEl) {
            errEl.textContent = '';
            errEl.classList.add('hidden');
          }
        }
      });
    });

    listEl.querySelectorAll('.btn-cf-partial-save').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const form = listEl.querySelector(`.custom-food-partial-form[data-partial-for="${btn.dataset.id}"]`);
        const inp = form?.querySelector('.custom-food-partial-input');
        const errEl = form?.querySelector('.custom-food-partial-error');
        if (!form || !inp) return;
        const raw = inp.value.trim();
        const num = raw === '' ? NaN : Number(raw);
        if (inp.validity?.badInput || !Number.isFinite(num) || num < 0) {
          if (errEl) {
            errEl.textContent = 'Enter a valid eaten amount >= 0.';
            errEl.classList.remove('hidden');
          }
          return;
        }
        const mode = form.dataset.mode;
        const servSize = Number(form.dataset.servingSize) || 1;
        const physicalEaten = mode === QUANTITY_MODES.DISCRETE ? num * servSize : num;
        const res = recordPartialConsumption(btn.dataset.id, physicalEaten, state);
        if (res.errors?.length) {
          if (errEl) {
            errEl.textContent = res.errors.join(' ');
            errEl.classList.remove('hidden');
          }
          return;
        }
        refreshAfterCustomFoodChange();
      });
    });

    listEl.querySelectorAll('.btn-cf-edit').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        UI.openCustomFoodForm(btn.dataset.id);
      });
    });

    listEl.querySelectorAll('.btn-cf-remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeCustomFood(btn.dataset.id);
        Persistence.save();
        UI.renderCustomFoods();
        UI.markSolutionStale();
      });
    });

    // Render actual consumed totals (matches Daily Summary and snapshots)
    if (totalsContainer) {
      const agg = aggregateCustomFoods(null, state.customFoods, { eatenItems: state.eatenItems });
      const fmtCfMacroTotal = (bucket, round, suffix) => {
        if (bucket.hasUnknown && !bucket.hasKnown) return `—${suffix === ' kcal' ? '' : suffix}`;
        const prefix = bucket.hasUnknown ? '≥' : '';
        const valStr = round ? `${Math.round(bucket.known)}` : formatCleanNutrient(bucket.known, { decimals: 1 });
        return `${prefix}${valStr}${suffix}`;
      };
      const calStr = fmtCfMacroTotal(agg.calories, true, ' kcal');
      const proStr = fmtCfMacroTotal(agg.protein, false, 'P');
      const carbStr = fmtCfMacroTotal(agg.carbs, false, 'C');
      const fatStr = fmtCfMacroTotal(agg.fat, false, 'F');
      const fmtMicroTotal = (bucket, unit, lbl) => {
        if (!bucket.hasKnown) return `${lbl}: —`;
        return `${lbl}: ${bucket.hasUnknown ? '≥' : ''}${formatCleanNutrient(bucket.known)}${unit}`;
      };
      const hasAnyMicroInfo = agg.fiber.hasKnown || agg.sodium.hasKnown || agg.potassium.hasKnown;
      const totalItems = [
        calStr,
        proStr,
        carbStr,
        fatStr,
        ...(hasAnyMicroInfo
          ? [
              fmtMicroTotal(agg.fiber, 'g', 'Fib'),
              fmtMicroTotal(agg.sodium, 'mg', 'Na'),
              fmtMicroTotal(agg.potassium, 'mg', 'K')
            ]
          : [])
      ];

      totalsContainer.innerHTML = `
        <span class="cf-totals-label">Custom Food Eaten Total</span>
        <div class="cf-totals-values">${totalItems.map(v => `<span class="cf-total-pill">${esc(v)}</span>`).join('')}</div>
      `;
      totalsContainer.classList.remove('hidden');
    }
  },

  openCustomFoodForm(editId = null) {
    const wrap = document.getElementById('custom-food-form-wrap');
    const mainActions = document.getElementById('custom-food-main-actions');
    if (!wrap) return;

    if (mainActions) mainActions.classList.add('hidden');

    const food = editId ? state.customFoods.find(cf => cf.id === editId) : null;
    const isEdit = Boolean(food);

    const initialMode = isEdit
      ? resolveFoodQuantityMode(food, state.ingredients)
      : QUANTITY_MODES.CONTINUOUS;
    const isDiscreteInit = initialMode === QUANTITY_MODES.DISCRETE;
    const initialServingSize = isEdit ? resolveServingSize(food, state.ingredients) : null;

    const nameVal = isEdit ? food.name : '';
    const amountVal = isEdit
      ? (isDiscreteInit && typeof food.servings === 'number' ? food.servings : food.amount)
      : '';
    const unitVal = isEdit
      ? (isDiscreteInit ? 'serving' : (food.unit || ''))
      : '';
    const mealVal = isEdit ? (food.meal || '') : '';

    const cfFieldDefs = [
      { key: 'calories', short: 'cal', label: 'Calories', step: '1', inputMode: 'numeric', group: 'macro' },
      { key: 'protein', short: 'pro', label: 'Protein', step: '0.1', inputMode: 'decimal', group: 'macro' },
      { key: 'carbs', short: 'carb', label: 'Carbs', step: '0.1', inputMode: 'decimal', group: 'macro' },
      { key: 'fat', short: 'fat', label: 'Fat', step: '0.1', inputMode: 'decimal', group: 'macro' },
      { key: 'fiber', short: 'fiber', label: 'Fiber (g)', step: 'any', inputMode: 'decimal', group: 'micro' },
      { key: 'sodium', short: 'sodium', label: 'Sodium (mg)', step: 'any', inputMode: 'decimal', group: 'micro' },
      { key: 'potassium', short: 'potassium', label: 'Potassium (mg)', step: 'any', inputMode: 'decimal', group: 'micro' }
    ];

    const renderCfNutrientCol = (def) => {
      const rawVal = isEdit && food[def.key] !== null && food[def.key] !== undefined ? food[def.key] : '';
      const rangeObj = isEdit && food.ranges?.[def.key] ? food.ranges[def.key] : null;
      const conf = isEdit && food.confidence?.[def.key] === 'estimated' ? 'estimated' : 'known';
      const isEst = conf === 'estimated' || Boolean(rangeObj);
      return `
        <div class="cf-macro-col">
          <label for="cf-macro-${def.short}">${def.label}</label>
          <input type="number" id="cf-macro-${def.short}" class="cf-input-num" min="0" step="${def.step}" placeholder="${isEst ? 'Auto midpoint' : '—'}" value="${rawVal}" inputmode="${def.inputMode}" />
          <div class="cf-conf-toggle" data-macro="${def.key}">
            <button type="button" class="cf-conf-btn ${!isEst ? 'active' : ''}" data-val="known">Known</button>
            <button type="button" class="cf-conf-btn est ${isEst ? 'active' : ''}" data-val="estimated">Est</button>
          </div>
          <div class="cf-range-row ${isEst ? '' : 'hidden'}" data-range-macro="${def.key}">
            <div class="cf-range-label">Min – Max (opt Est)</div>
            <div class="cf-range-inputs">
              <input type="number" id="cf-range-min-${def.short}" class="cf-input-range" min="0" step="${def.step}" placeholder="Min" value="${rangeObj?.min ?? ''}" inputmode="${def.inputMode}" />
              <span class="cf-range-sep">–</span>
              <input type="number" id="cf-range-max-${def.short}" class="cf-input-range" min="0" step="${def.step}" placeholder="Max" value="${rangeObj?.max ?? ''}" inputmode="${def.inputMode}" />
            </div>
          </div>
        </div>
      `;
    };

    const macroColsHtml = cfFieldDefs.filter(d => d.group === 'macro').map(renderCfNutrientCol).join('');
    const microColsHtml = cfFieldDefs.filter(d => d.group === 'micro').map(renderCfNutrientCol).join('');

    wrap.innerHTML = `
      <div class="cf-form-title">${isEdit ? 'EDIT CUSTOM FOOD' : 'CUSTOM FOOD'}</div>
      <div class="cf-form-field">
        <label for="cf-input-name">Name</label>
        <input type="text" id="cf-input-name" class="cf-input-text" placeholder="Buffalo Chicken Wrap" value="${escAttr(nameVal)}" />
      </div>

      <div class="cf-form-field">
        <label id="cf-mode-label">Quantity Classification</label>
        <div class="cf-mode-toggle" role="radiogroup" aria-labelledby="cf-mode-label">
          <button type="button" class="cf-mode-btn ${isDiscreteInit ? 'active' : ''}" data-mode="discrete" role="radio" aria-checked="${isDiscreteInit}">Discrete (Servings)</button>
          <button type="button" class="cf-mode-btn ${!isDiscreteInit ? 'active' : ''}" data-mode="continuous" role="radio" aria-checked="${!isDiscreteInit}">Continuous (Mass / Volume)</button>
        </div>
      </div>

      <div class="cf-amount-unit-row">
        <div class="cf-form-field">
          <label for="cf-input-amount" id="cf-amount-label">${isDiscreteInit ? 'Servings' : 'Amount'}</label>
          <input type="number" id="cf-input-amount" class="cf-input-num" min="0.01" step="any" placeholder="${isDiscreteInit ? '1' : '100'}" value="${escAttr(String(amountVal))}" inputmode="decimal" />
        </div>
        <div class="cf-form-field ${isDiscreteInit ? 'hidden' : ''}" id="cf-unit-field">
          <label for="cf-input-unit">Unit</label>
          <input type="text" id="cf-input-unit" list="cf-unit-datalist" class="cf-input-text" placeholder="g, mL, oz" value="${escAttr(unitVal)}" />
          <datalist id="cf-unit-datalist">
            ${UNIT_OPTIONS.map(u => `<option value="${u}"></option>`).join('')}
          </datalist>
        </div>
      </div>

      <div class="cf-form-helper">Nutrition values represent the entire amount entered above. In Est mode, enter Min &amp; Max and leave the estimate blank to auto-calculate the midpoint.</div>

      <div class="cf-macros-grid">
        ${macroColsHtml}
      </div>

      <div class="cf-micros-grid">
        ${microColsHtml}
      </div>

      <div id="cf-form-error" class="cf-form-error-msg hidden"></div>

      <div class="cf-form-actions">
        <button type="button" class="btn btn-sm" id="cf-cancel-btn">Cancel</button>
        <button type="button" class="btn btn-sm btn-primary" id="cf-save-btn">${isEdit ? 'Save Changes' : 'Add Food'}</button>
      </div>
    `;

    wrap.classList.remove('hidden');

    // Wire Quantity Mode toggle
    let selectedMode = initialMode;
    let modeExplicitlyClicked = isEdit;
    const applyModeUI = (mode, fromClick = false) => {
      selectedMode = mode;
      if (fromClick) modeExplicitlyClicked = true;
      wrap.querySelectorAll('.cf-mode-btn').forEach(b => {
        const active = b.dataset.mode === mode;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', String(active));
      });
      const amountLabel = document.getElementById('cf-amount-label');
      const amountEl = document.getElementById('cf-input-amount');
      const unitField = document.getElementById('cf-unit-field');
      const unitEl = document.getElementById('cf-input-unit');
      if (mode === QUANTITY_MODES.DISCRETE) {
        if (amountLabel) amountLabel.textContent = 'Servings';
        if (amountEl) amountEl.placeholder = '1';
        if (unitField) unitField.classList.add('hidden');
        if (unitEl && (fromClick || !unitEl.value.trim())) unitEl.value = 'serving';
      } else {
        if (amountLabel) amountLabel.textContent = 'Amount';
        if (amountEl) amountEl.placeholder = '100';
        if (unitField) unitField.classList.remove('hidden');
        if (unitEl && fromClick && unitEl.value.trim().toLowerCase() === 'serving') {
          unitEl.value = '';
        }
      }
    };

    wrap.querySelectorAll('.cf-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextMode = normalizeQuantityMode(btn.dataset.mode) || QUANTITY_MODES.CONTINUOUS;
        applyModeUI(nextMode, true);
      });
    });

    document.getElementById('cf-input-unit')?.addEventListener('input', (e) => {
      const typed = (e.target?.value || '').trim().toLowerCase();
      if (typed === 'serving' || typed === 'servings') {
        selectedMode = QUANTITY_MODES.DISCRETE;
      } else if (typed !== '') {
        selectedMode = QUANTITY_MODES.CONTINUOUS;
        modeExplicitlyClicked = true;
        wrap.querySelectorAll('.cf-mode-btn').forEach(b => {
          const active = b.dataset.mode === QUANTITY_MODES.CONTINUOUS;
          b.classList.toggle('active', active);
          b.setAttribute('aria-checked', String(active));
        });
        const amountLabel = document.getElementById('cf-amount-label');
        if (amountLabel) amountLabel.textContent = 'Amount';
      }
    });

    // Wire confidence buttons
    wrap.querySelectorAll('.cf-conf-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const toggle = btn.parentElement;
        const macro = toggle.dataset.macro;
        toggle.querySelectorAll('.cf-conf-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const rangeRow = wrap.querySelector(`.cf-range-row[data-range-macro="${macro}"]`);
        const def = cfFieldDefs.find(d => d.key === macro);
        const estInp = def ? document.getElementById(`cf-macro-${def.short}`) : null;
        if (rangeRow) {
          if (btn.dataset.val === 'estimated') {
            rangeRow.classList.remove('hidden');
            if (estInp) estInp.placeholder = 'Auto midpoint';
          } else {
            rangeRow.classList.add('hidden');
            if (estInp) estInp.placeholder = '—';
            const minInp = rangeRow.querySelector('input[id^="cf-range-min"]');
            const maxInp = rangeRow.querySelector('input[id^="cf-range-max"]');
            if (minInp) minInp.value = '';
            if (maxInp) maxInp.value = '';
          }
        }
      });
    });

    // Wire Cancel
    document.getElementById('cf-cancel-btn')?.addEventListener('click', () => {
      UI.closeCustomFoodForm();
    });

    // Wire Save
    document.getElementById('cf-save-btn')?.addEventListener('click', () => {
      const name = (document.getElementById('cf-input-name')?.value || '').trim();
      const amountEl = document.getElementById('cf-input-amount');
      const amountRaw = amountEl?.value ?? '';
      const amountBadInput = Boolean(amountEl?.validity?.badInput);
      const rawUnitVal = (document.getElementById('cf-input-unit')?.value || '').trim();
      const inferredUnitMode = (rawUnitVal.toLowerCase() === 'serving' || rawUnitVal.toLowerCase() === 'servings')
        ? QUANTITY_MODES.DISCRETE
        : (rawUnitVal !== '' ? QUANTITY_MODES.CONTINUOUS : null);
      const formMode = modeExplicitlyClicked
        ? selectedMode
        : (inferredUnitMode || selectedMode);
      const unit = formMode === QUANTITY_MODES.DISCRETE
        ? (isEdit && initialServingSize && initialServingSize !== 1 ? food.unit : 'serving')
        : rawUnitVal;

      const effectiveAmountRaw = (formMode === QUANTITY_MODES.DISCRETE && isEdit && initialServingSize && initialServingSize !== 1 && amountRaw !== '')
        ? String(Number(amountRaw) * initialServingSize)
        : amountRaw;

      const getConf = (macro) => {
        const toggle = wrap.querySelector(`.cf-conf-toggle[data-macro="${macro}"]`);
        const active = toggle?.querySelector('.cf-conf-btn.active');
        return active?.dataset?.val === 'estimated' ? 'estimated' : 'known';
      };

      const nutrientsSpec = {};
      cfFieldDefs.forEach(def => {
        const estEl = document.getElementById(`cf-macro-${def.short}`);
        const minEl = document.getElementById(`cf-range-min-${def.short}`);
        const maxEl = document.getElementById(`cf-range-max-${def.short}`);
        nutrientsSpec[def.key] = {
          estimateRaw: estEl?.value ?? '',
          estimateBadInput: Boolean(estEl?.validity?.badInput),
          minRaw: minEl?.value ?? '',
          minBadInput: Boolean(minEl?.validity?.badInput),
          maxRaw: maxEl?.value ?? '',
          maxBadInput: Boolean(maxEl?.validity?.badInput),
          mode: getConf(def.key)
        };
      });

      const mealSelect = document.getElementById('cf-select-meal');
      const meal = mealSelect?.value || null;

      const built = buildCustomFoodPayloadFromForm({
        name,
        amountRaw: effectiveAmountRaw,
        amountBadInput,
        unit,
        quantityMode: formMode,
        servingSize: formMode === QUANTITY_MODES.DISCRETE
          ? (isEdit && initialServingSize && initialServingSize !== 1 ? initialServingSize : 1)
          : null,
        meal,
        nutrients: nutrientsSpec
      });

      const errBox = document.getElementById('cf-form-error');
      if (built.errors.length > 0 || !built.payload) {
        if (errBox) {
          errBox.textContent = built.errors.join(' ');
          errBox.classList.remove('hidden');
        }
        return;
      }

      const payload = built.payload;
      if (isEdit) {
        const res = updateCustomFood(editId, payload);
        if (res.errors?.length) {
          if (errBox) {
            errBox.textContent = res.errors.join(' ');
            errBox.classList.remove('hidden');
          }
          return;
        }
      } else {
        const res = addCustomFood(payload);
        if (res.errors?.length) {
          if (errBox) {
            errBox.textContent = res.errors.join(' ');
            errBox.classList.remove('hidden');
          }
          return;
        }
      }

      Persistence.save();
      UI.closeCustomFoodForm();
      UI.renderCustomFoods();
      UI.markSolutionStale();
    });

    // Focus name
    const scheduleFocus = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout.bind(window)
      : setTimeout;
    scheduleFocus(() => {
      if (typeof document !== 'undefined') {
        document.getElementById('cf-input-name')?.focus();
      }
    }, 40);
  },

  closeCustomFoodForm() {
    const wrap = document.getElementById('custom-food-form-wrap');
    const mainActions = document.getElementById('custom-food-main-actions');
    if (wrap) {
      wrap.innerHTML = '';
      wrap.classList.add('hidden');
    }
    if (mainActions) {
      mainActions.classList.remove('hidden');
    }
  },

  updateMeasuredFoodPreview() {
    const idInput = document.getElementById('measured-food-id-input');
    const amountInput = document.getElementById('measured-food-amount-input');
    const amountLabel = document.getElementById('measured-food-amount-label');
    const unitDisplay = document.getElementById('measured-food-unit-display');
    const previewEl = document.getElementById('measured-food-preview');
    const errorEl = document.getElementById('measured-food-error');

    if (!idInput || !amountInput || !previewEl || !errorEl) return;

    const resetInputMetadata = () => {
      if (amountLabel) amountLabel.textContent = 'Quantity';
      if (unitDisplay) unitDisplay.textContent = '—';
      amountInput.placeholder = 'Enter ID first';
    };

    const idVal = idInput.value.trim();
    if (!idVal) {
      resetInputMetadata();
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
      return;
    }

    const ing = findIngredientById(idVal, state.ingredients);
    if (!ing) {
      resetInputMetadata();
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.';
      return;
    }

    const meta = resolveIngredientMeasurement(ing);
    if (!meta.valid) {
      resetInputMetadata();
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = meta.error;
      return;
    }

    // Automatically select input label & unit from ingredient metadata
    if (amountLabel) amountLabel.textContent = meta.inputLabel;
    if (unitDisplay) unitDisplay.textContent = meta.unit;
    amountInput.placeholder = meta.mode === 'discrete' ? '1' : String(meta.servingSize);

    const macroCheck = validateIngredientMacros(ing);
    if (!macroCheck.valid) {
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = macroCheck.error;
      return;
    }

    const servingInfoText = meta.mode === 'discrete'
      ? `ID: ${esc(ing.id)} · Discrete · 1 serving = ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`
      : `ID: ${esc(ing.id)} · Continuous · Serving size: ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`;

    const rawAmount = amountInput.value.trim();
    const hasBadInput = Boolean(amountInput.validity?.badInput);

    if (hasBadInput) {
      previewEl.classList.remove('hidden');
      previewEl.innerHTML = `
        <div class="preview-header">
          <span class="preview-found-title">Found: ${esc(ing.name)}</span>
          <span class="preview-serving-info">${servingInfoText}</span>
        </div>
      `;
      errorEl.classList.remove('hidden');
      errorEl.textContent = meta.mode === 'discrete'
        ? 'Enter a valid number of servings greater than 0.'
        : 'Enter a valid amount greater than 0 g or mL.';
      return;
    }

    if (rawAmount === '') {
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
      previewEl.classList.remove('hidden');
      previewEl.innerHTML = `
        <div class="preview-header">
          <span class="preview-found-title">Found: ${esc(ing.name)}</span>
          <span class="preview-serving-info">${servingInfoText}</span>
        </div>
      `;
      return;
    }

    const validated = validateMeasuredQuantityInput(ing, rawAmount, meta.unit);
    if (!validated.valid) {
      previewEl.classList.remove('hidden');
      previewEl.innerHTML = `
        <div class="preview-header">
          <span class="preview-found-title">Found: ${esc(ing.name)}</span>
          <span class="preview-serving-info">${servingInfoText}</span>
        </div>
      `;
      errorEl.classList.remove('hidden');
      errorEl.textContent = validated.error;
      return;
    }

    errorEl.classList.add('hidden');
    errorEl.textContent = '';

    const servings = validated.servings;
    const cal = macroCheck.macros.calories * servings;
    const pro = macroCheck.macros.protein * servings;
    const carb = macroCheck.macros.carbs * servings;
    const fat = macroCheck.macros.fat * servings;
    const fib = scaleNutrientByServings(ing.fiber, servings);
    const sod = scaleNutrientByServings(ing.sodium, servings);
    const pot = scaleNutrientByServings(ing.potassium, servings);

    const qtySummaryHtml = meta.mode === 'discrete'
      ? `<span class="preview-stat-item">Servings: <span class="p-val">${formatServingNumber(servings, 2)}</span></span>`
      : `<span class="preview-stat-item">Actual: <span class="p-val">${formatQuantity(validated.physicalAmount)} ${esc(meta.unit)}</span> <span class="preview-sub-unit">(${servings.toFixed(2)} serv)</span></span>`;

    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `
      <div class="preview-header">
        <span class="preview-found-title">Found: ${esc(ing.name)}</span>
        <span class="preview-serving-info">${servingInfoText}</span>
      </div>
      <div class="preview-nutrition-grid">
        ${qtySummaryHtml}
        <span class="preview-stat-item">Calories: <span class="p-val">${Math.round(cal)}</span></span>
        <span class="preview-stat-item">Protein: <span class="p-val">${pro.toFixed(1)}g</span></span>
        <span class="preview-stat-item">Carbs: <span class="p-val">${carb.toFixed(1)}g</span></span>
        <span class="preview-stat-item">Fat: <span class="p-val">${fat.toFixed(1)}g</span></span>
        <span class="preview-stat-item">Fiber: <span class="p-val">${fib !== null ? `${formatCleanNutrient(fib)}g` : '—'}</span></span>
        <span class="preview-stat-item">Sodium: <span class="p-val">${sod !== null ? `${formatCleanNutrient(sod)}mg` : '—'}</span></span>
        <span class="preview-stat-item">Potassium: <span class="p-val">${pot !== null ? `${formatCleanNutrient(pot)}mg` : '—'}</span></span>
      </div>
    `;
  },

  renderMeasuredFoodSection() {
    const idInput = document.getElementById('measured-food-id-input');
    const amountInput = document.getElementById('measured-food-amount-input');
    const addBtn = document.getElementById('add-measured-food-btn');
    const previewEl = document.getElementById('measured-food-preview');
    const errorEl = document.getElementById('measured-food-error');

    if (!idInput || !amountInput || !addBtn) return;

    if (!idInput.dataset.bound) {
      idInput.dataset.bound = 'true';
      idInput.addEventListener('input', () => UI.updateMeasuredFoodPreview());
    }

    if (!amountInput.dataset.bound) {
      amountInput.dataset.bound = 'true';
      amountInput.addEventListener('input', () => UI.updateMeasuredFoodPreview());
    }

    if (!addBtn.dataset.bound) {
      addBtn.dataset.bound = 'true';
      addBtn.addEventListener('click', () => {
        const idVal = idInput.value.trim();
        const rawAmount = amountInput.value.trim();
        const hasBadInput = Boolean(amountInput.validity?.badInput);

        if (hasBadInput) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = 'Enter a valid positive quantity.';
          }
          return;
        }

        const ing = idVal ? findIngredientById(idVal, state.ingredients) : null;
        const meta = ing ? resolveIngredientMeasurement(ing) : null;
        const derivedUnit = meta && meta.valid ? meta.unit : '';

        if (ing && meta && !meta.valid) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = meta.error;
          }
          if (previewEl) previewEl.classList.add('hidden');
          return;
        }

        const outcome = createCustomFoodFromIngredient(idVal, rawAmount, derivedUnit);
        if (outcome.errors && outcome.errors.length > 0) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = outcome.errors[0];
          }
          if (previewEl) {
            previewEl.classList.add('hidden');
          }
          return;
        }

        // Successfully created!
        idInput.value = '';
        amountInput.value = '';
        UI.updateMeasuredFoodPreview();

        Persistence.save();
        UI.renderCustomFoods();
        if (state.result) {
          UI.renderResults({ scroll: false });
        }
        UI.renderConsumptionCard();
        UI.markSolutionStale();
      });
    }
  },

  markSolutionStale() {
    if (state.result) {
      UI.renderResults({ scroll: false });
    }
  },

  // ── ACTUAL PORTION MODAL ──
  currentModalContext: null,

  initActualModal() {
    const backdrop = document.getElementById('actual-modal-backdrop');
    if (!backdrop || backdrop.dataset.initialized === 'true') return;
    backdrop.dataset.initialized = 'true';

    const closeBtn = document.getElementById('modal-close-btn');
    const cancelBtn = document.getElementById('modal-cancel-btn');
    const applyBtn = document.getElementById('modal-apply-btn');
    const clearBtn = document.getElementById('modal-clear-btn');
    const input = document.getElementById('actual-qty-input');

    const closeModal = () => {
      backdrop.classList.add('hidden');
      UI.currentModalContext = null;
    };

    closeBtn?.addEventListener('click', closeModal);
    cancelBtn?.addEventListener('click', closeModal);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !backdrop.classList.contains('hidden')) {
        closeModal();
      }
    });

    const submitApply = () => {
      if (!UI.currentModalContext) return;
      const valStr = input.value.trim();
      const val = parseFloat(valStr);
      if (isNaN(val) || val < 0) {
        input.focus();
        return;
      }

      const { mealId, ingId, plannedQuantity, quantityMode, servingSize } = UI.currentModalContext;
      const submitPhysical = (quantityMode === QUANTITY_MODES.DISCRETE && servingSize > 0)
        ? val * servingSize
        : val;
      const outcome = Optimization.recordActual(mealId, ingId, submitPhysical, plannedQuantity);
      if (outcome.errors && outcome.errors.length > 0) {
        UI.showErrors(outcome.errors);
      } else {
        UI.clearErrors();
      }
      Persistence.save();
      UI.renderResults({ scroll: false });
      UI.renderStatsForNerds();
      closeModal();
    };

    applyBtn?.addEventListener('click', submitApply);

    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitApply();
      }
    });

    clearBtn?.addEventListener('click', () => {
      if (!UI.currentModalContext) return;
      const { mealId, ingId } = UI.currentModalContext;
      const outcome = Optimization.clearActual(mealId, ingId);
      if (outcome.errors && outcome.errors.length > 0) {
        UI.showErrors(outcome.errors);
      } else {
        UI.clearErrors();
      }
      Persistence.save();
      UI.renderResults({ scroll: false });
      UI.renderStatsForNerds();
      closeModal();
    });
  },

  openActualModal(context) {
    UI.initActualModal();
    UI.currentModalContext = context;
    const backdrop = document.getElementById('actual-modal-backdrop');
    if (!backdrop) return;

    const mealTag = document.getElementById('modal-meal-name');
    if (mealTag) mealTag.textContent = context.mealName || 'MEAL';

    const ingTitle = document.getElementById('modal-ingredient-title');
    if (ingTitle) ingTitle.textContent = context.ingName || 'INGREDIENT';

    const mode = context.quantityMode || resolveFoodQuantityMode(context, state.ingredients);
    const servingSize = Number(context.servingSize) || resolveServingSize(context, state.ingredients);
    const isDiscreteModal = mode === QUANTITY_MODES.DISCRETE && servingSize > 0;

    const plannedDisp = document.getElementById('modal-planned-display');
    if (plannedDisp) {
      plannedDisp.textContent = isDiscreteModal
        ? formatServingLabel(context.plannedQuantity / servingSize, 2)
        : `${Math.round(context.plannedQuantity)} ${context.unit}`;
    }

    const unitDisp = document.getElementById('modal-unit-display');
    if (unitDisp) {
      if (isDiscreteModal) {
        const refServ = (context.isActual ? context.actualQuantity : context.plannedQuantity) / servingSize;
        unitDisp.textContent = Math.abs(refServ - 1) < 1e-6 ? 'serving' : 'servings';
      } else {
        unitDisp.textContent = context.unit;
      }
    }

    const input = document.getElementById('actual-qty-input');
    if (input) {
      const defaultVal = context.isActual ? context.actualQuantity : context.plannedQuantity;
      if (isDiscreteModal) {
        input.value = typeof defaultVal === 'number' && !isNaN(defaultVal)
          ? formatServingNumber(defaultVal / servingSize, 2)
          : '';
      } else {
        input.value = typeof defaultVal === 'number' && !isNaN(defaultVal) ? Math.round(defaultVal * 10) / 10 : '';
      }
    }

    const clearBtn = document.getElementById('modal-clear-btn');
    if (clearBtn) {
      if (context.isActual) {
        clearBtn.classList.remove('hidden');
      } else {
        clearBtn.classList.add('hidden');
      }
    }

    backdrop.classList.remove('hidden');
    window.setTimeout(() => {
      input?.focus();
      input?.select();
    }, 50);
  },

  // ── RESULTS ──
  renderResults({ scroll = true } = {}) {
    const r = state.result;
    if (!r) { UI.hideResults(); return; }

    const section = document.getElementById('results-section');
    if (!section) return;

    // Final invariant gate: never display a meal plan containing sub-2 g or active 0 g solver items.
    const minCheck = validateSolutionMinQuantity(r, { ingredients: state.ingredients });
    if (!minCheck.ok) {
      const cardsEl = document.getElementById('meal-result-cards');
      if (cardsEl) {
        cardsEl.innerHTML = `<div class="plan-adjustment-warning" role="alert"><div class="plan-adjustment-title">SOLUTION VALIDATION FAILED</div><div class="plan-adjustment-body">${esc(minCheck.error)}</div></div>`;
      }
      const consEl = document.getElementById('consumption-container');
      if (consEl) consEl.innerHTML = '';
      section.classList.remove('hidden');
      return;
    }

    UI.initActualModal();

    const uneatenAllBtn = document.getElementById('uneaten-all-btn');
    if (uneatenAllBtn) {
      uneatenAllBtn.disabled = !hasAnyConsumptionState(state);
    }

    // ── Plan Adjustment Warning Banner ──
    const infeasibleNotice = document.getElementById('custom-food-infeasible-notice');
    if (infeasibleNotice) {
      const issues = detectInfeasibleDimensions(state.targets, state.customFoods);
      if (issues && issues.length > 0) {
        const issueDetails = issues.map(i => {
          const unit = i.macro === 'calories' ? 'kcal' : 'g';
          const amt = i.macro === 'calories' ? Math.round(i.deficit) : (Math.round(i.deficit * 10) / 10);
          return `${i.macro} target by ${amt} ${unit}`;
        }).join(', ');

        infeasibleNotice.innerHTML = `
          <div class="plan-adjustment-title">PLAN ADJUSTMENT</div>
          <div class="plan-adjustment-body">
            Your custom foods exceed today's ${issueDetails}. An exact match is impossible with the remaining food plan.
          </div>
          <div class="plan-adjustment-note">
            The optimizer will minimize nutritional deviation while respecting the existing food and serving constraints.
          </div>
        `;
        infeasibleNotice.classList.remove('hidden');
      } else {
        infeasibleNotice.classList.add('hidden');
      }
    }

    // Shared canonical row renderer for assigned and unassigned custom foods
    const renderCustomFoodResultRow = (cf, { includeMicros = false } = {}) => {
      const isEstCal = cf.confidence?.calories === 'estimated';
      const isEstPro = cf.confidence?.protein === 'estimated';
      const isEstCarb = cf.confidence?.carbs === 'estimated';
      const isEstFat = cf.confidence?.fat === 'estimated';

      const resolvedCf = resolveCustomFoodConsumedQuantity(cf, state.eatenItems);
      const cfPlanned = resolvedCf.loggedQty;
      const cfEaten = resolvedCf.eatenQuantity;
      const cfRatio = resolvedCf.ratio;
      const cfIsUneaten = !(cfEaten > 0);
      const cfHasIncomplete = cfPlanned > 0 && (cfPlanned - cfEaten) > 1e-6;

      const calStr = cf.calories !== null ? `${isEstCal ? '~' : ''}${Math.round(cf.calories * cfRatio)} kcal` : '—';
      const proStr = cf.protein !== null ? `${isEstPro ? '~' : ''}${formatCleanNutrient(cf.protein * cfRatio, { decimals: 1 })}P` : '—P';
      const carbStr = cf.carbs !== null ? `${isEstCarb ? '~' : ''}${formatCleanNutrient(cf.carbs * cfRatio, { decimals: 1 })}C` : '—C';
      const fatStr = cf.fat !== null ? `${isEstFat ? '~' : ''}${formatCleanNutrient(cf.fat * cfRatio, { decimals: 1 })}F` : '—F';

      const cfDesc = describeFoodQuantity(cf, {
        quantity: cfHasIncomplete ? cfEaten : cfPlanned,
        knownIngredients: state.ingredients,
        physicalFormatter: (v) => formatCleanNutrient(v, { decimals: 1 })
      });
      const cfSubText = cfHasIncomplete
        ? formatConsumptionProgress(cf, cfEaten, cfPlanned, {
            knownIngredients: state.ingredients,
            eatenServings: cf.eatenServings,
            plannedServings: cf.servings,
            physicalFormatter: (v) => formatCleanNutrient(v, { decimals: 1 })
          })
        : cfDesc.text;

      const cfFibRaw = includeMicros ? parseOptionalNutrient(cf.fiber) : null;
      const cfSodRaw = includeMicros ? parseOptionalNutrient(cf.sodium) : null;
      const cfPotRaw = includeMicros ? parseOptionalNutrient(cf.potassium) : null;
      const cfMicroStr = includeMicros && (cfFibRaw !== null || cfSodRaw !== null || cfPotRaw !== null)
        ? ` · Fib ${cfFibRaw !== null ? `${formatCleanNutrient(cfFibRaw * cfRatio)}g` : '—'} / Na ${cfSodRaw !== null ? `${formatCleanNutrient(cfSodRaw * cfRatio)}mg` : '—'} / K ${cfPotRaw !== null ? `${formatCleanNutrient(cfPotRaw * cfRatio)}mg` : '—'}`
        : '';
      const badgeText = cfIsUneaten ? 'NOT EATEN' : (cfHasIncomplete ? 'PARTIAL' : 'CUSTOM');

      return `
        <div class="result-ingredient-row is-custom-consumed${cfIsUneaten ? ' is-custom-uneaten' : ''}">
          <div class="result-ingredient-left">
            <span class="result-ingredient-name">Custom · ${esc(cf.name)}</span>
            <span class="result-planned-sub">${esc(cfSubText)}</span>
          </div>
          <div class="result-ingredient-right">
            <div class="result-qty-line">
              <span class="result-ingredient-qty">${calStr}</span>
              <span class="custom-badge">${badgeText}</span>
            </div>
            <span class="result-servings">${proStr} / ${carbStr} / ${fatStr}${cfMicroStr}</span>
          </div>
        </div>
      `;
    };

    // Meal cards
    const cardsEl = document.getElementById('meal-result-cards');
    if (cardsEl) {
      cardsEl.innerHTML = r.mealResults.map((meal, mealIdx) => {
        const mealResolved = resolveMealTotals(meal, state.customFoods, state.meals, { eatenItems: state.eatenItems });
        const assignedCustom = mealResolved.assignedCustom;
        const mealTotals = mealResolved.combinedTotals;
        const mealOpt = mealResolved.optimizedTotals;
        const mealCf = mealResolved.customFoodTotals;
        const mealTarget = mealResolved.targetCalories ?? meal.targetCalories ?? 0;
        const mealRemTarget = mealResolved.remainingTargetCalories;
        const hasCustom = assignedCustom.length > 0;

        const optGroupHeader = hasCustom ? '<div class="result-group-header">OPTIMIZED</div>' : '';

        const itemsHTML = meal.items.length > 0
          ? meal.items.map(item => {
            const plannedQty = item.plannedQuantity ?? item.quantity ?? 0;
            const currentQty = item.quantity ?? plannedQty;
            const eatenQty = typeof item.eatenQuantity === 'number'
              ? item.eatenQuantity
              : (item.isCompleted ? plannedQty : 0);
            const isReoptimizedEaten = Boolean(
              item.isLocked && eatenQty > 0 && currentQty > 0 && (currentQty - eatenQty) < 1e-6
            );
            const isCompleted = Boolean(
              item.isCompleted || (plannedQty > 0 && (plannedQty - eatenQty) < 1e-6) || isReoptimizedEaten
            );
            const isPartiallyEaten = eatenQty > 0 && !isCompleted;
            const isActual = Boolean(item.isActual);
            const qty = isActual ? item.actualQuantity : item.quantity;

            const mode = resolveFoodQuantityMode(item, state.ingredients);
            const servingSize = resolveServingSize(item, state.ingredients);
            const synced = syncPartialServings({
              plannedPhysical: plannedQty,
              eatenPhysical: eatenQty,
              servingSize,
              plannedServings: typeof item.servings === 'number' ? item.servings : null
            });
            const remainingQty = synced.remainingPhysical;
            const activeQty = isPartiallyEaten ? remainingQty : qty;
            const activeServ = isPartiallyEaten
              ? synced.remainingServings
              : (servingSize > 0 ? activeQty / servingSize : synced.plannedServings);

            const consumptionLabels = getConsumptionLabels(item.unit);
            const badges = [
              isCompleted ? `<span class="eaten-badge">${consumptionLabels.badge}</span>` : '',
              isPartiallyEaten ? '<span class="partial-badge">PARTIAL</span>' : '',
              isActual && !isCompleted ? '<span class="actual-badge">ACTUAL</span>' : ''
            ].join('');

            const isDiscreteItem = mode === QUANTITY_MODES.DISCRETE;
            let qtyDisplay = isDiscreteItem
              ? formatServingLabel(activeServ, 2)
              : `${Math.round(activeQty)} ${esc(item.unit)}`;
            let subDisplay = '';
            if (isPartiallyEaten || (isCompleted && !isActual && eatenQty > 0 && remainingQty > 0)) {
              const progressText = formatConsumptionProgress(item, synced.eatenPhysical, synced.plannedPhysical, {
                verb: consumptionLabels.pastLower,
                eatenServings: synced.eatenServings,
                plannedServings: synced.plannedServings,
                knownIngredients: state.ingredients
              });
              subDisplay = `<span class="result-planned-sub">${esc(progressText)}</span>`;
            } else if (isActual) {
              const plannedText = isDiscreteItem
                ? formatServingLabel(synced.plannedServings, 2)
                : `${Math.round(item.plannedQuantity)} ${esc(item.unit)}`;
              subDisplay = `<span class="result-planned-sub">planned ${esc(plannedText)}</span>`;
            }
            const servingsCaptionHtml = isDiscreteItem
              ? ''
              : `<span class="result-servings">(${activeServ.toFixed(2)} serv)</span>`;

            const statusAriaLabel = isCompleted
              ? consumptionLabels.pastTitle
              : (isPartiallyEaten
                ? (isDiscreteItem
                  ? `${consumptionLabels.partialPrefix}: ${formatServingNumber(synced.eatenServings, 2)}/${formatServingNumber(synced.plannedServings, 2)} servings`
                  : `${consumptionLabels.partialPrefix}: ${Math.round(synced.eatenPhysical)}/${Math.round(synced.plannedPhysical)}`)
                : consumptionLabels.holdPrompt);

            const dbIng = findIngredientById(item.id || item.foodDefinitionId, state.ingredients);
            const rowTags = dbIng ? resolveIngredientTags(dbIng, UI._getTagDictionary()) : [];
            const rowTagsHtml = rowTags.length > 0
              ? renderTagIconStripHtml(rowTags, {
                  maxVisible: MAX_VISIBLE_TITLE_TAGS,
                  size: 14,
                  context: 'result',
                  ingId: dbIng.id
                })
              : '';

            return `
                <div class="result-ingredient-row ${isActual ? 'is-actual' : ''} ${isCompleted ? 'is-eaten' : ''} ${isPartiallyEaten ? 'is-partial' : ''}"
                     role="button"
                     tabindex="0"
                     data-meal-id="${escAttr(item.mealId || meal.id || mealIdx)}"
                     data-ing-id="${escAttr(item.id || item.name)}"
                     data-meal-name="${escAttr(meal.name)}"
                     data-ing-name="${escAttr(item.name)}"
                     data-unit="${escAttr(item.unit)}"
                     data-quantity-mode="${escAttr(mode)}"
                     data-serving-size="${servingSize || ''}"
                     data-planned="${plannedQty}"
                     data-eaten="${eatenQty}"
                     data-remaining="${remainingQty}"
                     data-actual="${isActual ? item.actualQuantity : ''}"
                     data-is-actual="${isActual ? 'true' : 'false'}"
                     data-is-eaten="${isCompleted ? 'true' : 'false'}"
                     data-is-partial="${isPartiallyEaten ? 'true' : 'false'}"
                     aria-label="${statusAriaLabel}: ${escAttr(item.name)} in ${escAttr(meal.name)}">
                  <div class="hold-progress" aria-hidden="true">
                    <svg class="hold-progress-svg" preserveAspectRatio="none">
                      <path class="hold-progress-track" fill="none" vector-effect="non-scaling-stroke" />
                      <path class="hold-progress-value" fill="none" vector-effect="non-scaling-stroke" />
                    </svg>
                  </div>
                  <div class="result-ingredient-left">
                    <span class="result-ingredient-name"><span class="result-ingredient-name-text">${esc(item.name)}</span>${rowTagsHtml}</span>
                    ${subDisplay}
                  </div>
                  <div class="result-ingredient-right">
                    <div class="result-qty-line">
                      <span class="result-ingredient-qty">${qtyDisplay}</span>
                      ${badges}
                    </div>
                    ${servingsCaptionHtml}
                  </div>
                </div>
              `;
          }).join('')
          : '<div class="result-no-items">No ingredients assigned</div>';

        let customGroupHTML = '';
        if (hasCustom) {
          const customRows = assignedCustom.map(cf => renderCustomFoodResultRow(cf, { includeMicros: true })).join('');
          customGroupHTML = `<div class="result-group-header">CONSUMED</div>${customRows}`;
        }

        const fmtMealCal = (val, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${Math.round(val)}`;
        };

        const fmtMealMacro = (val, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${val.toFixed(1)}<span class="unit">g</span>`;
        };

        const fmtMealMicro = (val, unit, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${formatCleanNutrient(val, { decimals: 1 })}<span class="unit">${unit}</span>`;
        };

        const mealHasPartialData = Boolean(
          mealTotals.caloriesUnknown ||
          mealTotals.proteinUnknown ||
          mealTotals.carbsUnknown ||
          mealTotals.fatUnknown ||
          mealTotals.fiberUnknown ||
          mealTotals.sodiumUnknown ||
          mealTotals.potassiumUnknown
        );

        let mealScopeBreakdownHtml = '';
        if (hasCustom) {
          const cfCalSub = mealCf.caloriesUnknown
            ? (mealCf.caloriesHasKnown && mealCf.calories > 0 ? `≥${Math.round(mealCf.calories)}` : '—')
            : `${Math.round(mealCf.calories)}`;
          const optCalSub = typeof mealOpt.calories === 'number' ? Math.round(mealOpt.calories) : 0;
          const remTargetSub = typeof mealRemTarget === 'number' ? Math.round(mealRemTarget) : 0;
          mealScopeBreakdownHtml = `<div class="result-planned-sub result-meal-scope-breakdown">Optimized: ${optCalSub} / ${remTargetSub} kcal · Custom: ${cfCalSub} kcal</div>`;
        }

        return `
          <div class="result-card" data-meal-id="${escAttr(meal.id || mealIdx)}" data-meal-idx="${mealIdx}">
            <div class="result-card-header">
              <span class="result-meal-name">${esc(meal.name)}</span>
            </div>
            <div class="result-meal-calories">
              <span class="result-cal-actual">${fmtMealCal(mealTotals.calories, mealTotals.caloriesUnknown)}</span>
              <span class="result-cal-target">/ ${Math.round(mealTarget)} kcal</span>
            </div>
            ${mealScopeBreakdownHtml}
            <div class="result-ingredients-list">
              ${optGroupHeader}
              ${itemsHTML}
              ${customGroupHTML}
            </div>
            <div class="result-meal-macros">
              <span class="result-macro-item">
                <span class="lbl">P</span>
                <span class="val">${fmtMealMacro(mealTotals.protein, mealTotals.proteinUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">C</span>
                <span class="val">${fmtMealMacro(mealTotals.carbs, mealTotals.carbsUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">F</span>
                <span class="val">${fmtMealMacro(mealTotals.fat, mealTotals.fatUnknown)}</span>
              </span>
            </div>
            <div class="result-meal-micros"${mealHasPartialData ? ' title="Contains ingredients with missing data"' : ''}>
              <span class="result-micro-item">
                <span class="lbl">Fib</span>
                <span class="val">${fmtMealMicro(mealTotals.fiber, 'g', mealTotals.fiberUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">Na</span>
                <span class="val">${fmtMealMicro(mealTotals.sodium, 'mg', mealTotals.sodiumUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">K</span>
                <span class="val">${fmtMealMicro(mealTotals.potassium, 'mg', mealTotals.potassiumUnknown)}</span>
              </span>
            </div>
          </div>
        `;
      }).join('');


      cardsEl.querySelectorAll('.result-ingredient-row:not(.is-custom-consumed)').forEach(row => {
        bindPressAndHold(row, {
          onComplete: () => {
            const outcome = Optimization.toggleIngredientEaten(row.dataset.mealId, row.dataset.ingId);
            if (outcome.errors && outcome.errors.length > 0) {
              UI.showErrors(outcome.errors);
              return;
            }
            Persistence.save();
            UI.renderResults({ scroll: false });
          }
        });

        const handleOpen = () => {
          const mealId = row.dataset.mealId;
          const ingId = row.dataset.ingId;
          const mealName = row.dataset.mealName;
          const ingName = row.dataset.ingName;
          const unit = row.dataset.unit;
          const quantityMode = row.dataset.quantityMode || 'continuous';
          const servingSize = row.dataset.servingSize ? parseFloat(row.dataset.servingSize) : null;
          const plannedQuantity = parseFloat(row.dataset.planned) || 0;
          const actualQuantity = row.dataset.actual !== '' ? parseFloat(row.dataset.actual) : null;
          const isActual = row.dataset.isActual === 'true';

          UI.openActualModal({
            mealId,
            ingId,
            mealName,
            ingName,
            unit,
            quantityMode,
            servingSize,
            plannedQuantity,
            actualQuantity,
            isActual
          });
        };

        row.addEventListener('click', (e) => {
          if (row.dataset.holdConsumed === 'true') {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          handleOpen();
        });
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleOpen();
          }
        });
      });

      UI._bindTagInspectEvents(cardsEl);
    }

    // ── Unassigned Custom Foods Result Card ──
    const unassignedEl = document.getElementById('unassigned-custom-cards');
    if (unassignedEl) {
      const unassigned = getUnassignedCustomFoods(state.customFoods, state.meals);
      if (unassigned.length > 0) {
        const unassignedTotals = summarizeCustomFoodTotals(unassigned, { meals: state.meals, eatenItems: state.eatenItems });
        const unassignedRows = unassigned.map(cf => renderCustomFoodResultRow(cf, { includeMicros: false })).join('');

        const fmtUnassignedCal = (val, isUnknown, hasKnown) => {
          if (!hasKnown || val === null || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          return `${isUnknown ? '≥' : ''}${Math.round(val)}`;
        };
        const fmtUnassignedMacro = (val, isUnknown, hasKnown) => {
          if (!hasKnown || val === null || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          return `${isUnknown ? '≥' : ''}${val.toFixed(1)}<span class="unit">g</span>`;
        };
        const fmtUnassignedMicro = (val, unit, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${formatCleanNutrient(val, { decimals: 1 })}<span class="unit">${unit}</span>`;
        };

        unassignedEl.innerHTML = `
          <div class="result-card">
            <div class="result-card-header">
              <span class="result-meal-name">CUSTOM FOODS (UNASSIGNED)</span>
              <span class="result-meal-pct">${unassigned.length} item${unassigned.length > 1 ? 's' : ''}</span>
            </div>
            <div class="result-meal-calories">
              <span class="result-cal-actual">${fmtUnassignedCal(unassignedTotals.calories, unassignedTotals.caloriesUnknown, unassignedTotals.caloriesHasKnown)}</span>
              <span class="result-cal-target">kcal</span>
            </div>
            <div class="result-ingredients-list">
              <div class="result-group-header">CONSUMED</div>
              ${unassignedRows}
            </div>
            <div class="result-meal-macros">
              <span class="result-macro-item">
                <span class="lbl">P</span>
                <span class="val">${fmtUnassignedMacro(unassignedTotals.protein, unassignedTotals.proteinUnknown, unassignedTotals.proteinHasKnown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">C</span>
                <span class="val">${fmtUnassignedMacro(unassignedTotals.carbs, unassignedTotals.carbsUnknown, unassignedTotals.carbsHasKnown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">F</span>
                <span class="val">${fmtUnassignedMacro(unassignedTotals.fat, unassignedTotals.fatUnknown, unassignedTotals.fatHasKnown)}</span>
              </span>
            </div>
            <div class="result-meal-micros">
              <span class="result-micro-item">
                <span class="lbl">Fib</span>
                <span class="val">${fmtUnassignedMicro(unassignedTotals.fiber, 'g', unassignedTotals.fiberUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">Na</span>
                <span class="val">${fmtUnassignedMicro(unassignedTotals.sodium, 'mg', unassignedTotals.sodiumUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">K</span>
                <span class="val">${fmtUnassignedMicro(unassignedTotals.potassium, 'mg', unassignedTotals.potassiumUnknown)}</span>
              </span>
            </div>
          </div>
        `;
      } else {
        unassignedEl.innerHTML = '';
      }
    }

    // Consolidated Consumption Card ("Ate So Far")
    UI.renderConsumptionCard();

    // Consolidated Daily Summary + Complete 7-Nutrient Target Evaluation
    // Always derive custom-food totals from canonical actual consumption (amountEaten).
    let effectiveTotals = r.combinedTotals || r.totals;
    let effectiveCfTotals = r.customFoodTotals;

    if (Array.isArray(state.customFoods) && r.totals) {
      const optItemsCount = Array.isArray(r.mealResults)
        ? r.mealResults.reduce((sum, m) => sum + (m.items?.length || 0), 0)
        : 0;
      effectiveCfTotals = summarizeCustomFoodTotals(state.customFoods, {
        meals: state.meals,
        eatenItems: state.eatenItems
      });
      const activeCfCount = countConsumedCustomFoods(state.customFoods, state.eatenItems);
      effectiveTotals = combineNutrientTotals(r.totals, effectiveCfTotals, optItemsCount, activeCfCount);
    }

    const effectiveDeviations = evaluateAllNutrientTargets(effectiveTotals, state.targets, {
      targetModes: state.targetModes
    });

    const macroLabels = [
      { key: 'calories', label: 'Calories', unit: 'kcal', round: true },
      { key: 'protein', label: 'Protein', unit: 'g', round: false },
      { key: 'carbs', label: 'Carbs', unit: 'g', round: false },
      { key: 'fat', label: 'Fat', unit: 'g', round: false }
    ];

    const fmtSummaryVal = (val, isUnknown, round, hasKnown = true) => {
      if (isUnknown && (!hasKnown || val === null || val === undefined)) return '—';
      if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
      const prefix = isUnknown ? '≥' : '';
      return `${prefix}${round ? Math.round(val) : val.toFixed(1)}`;
    };

    const hasCustomFoods = Boolean(state.customFoods && state.customFoods.length > 0 && effectiveCfTotals);

    const summaryTableRows = macroLabels.map(m => {
      const ev = effectiveDeviations[m.key];
      const targetStr = ev.configured
        ? esc(formatNutrientTarget(ev, { includeUnit: false }))
        : '—';

      const cfRaw = hasCustomFoods ? effectiveCfTotals[m.key] : 0;
      const cfUnknown = hasCustomFoods && Boolean(effectiveCfTotals[`${m.key}Unknown`]);
      const cfHasKnown = hasCustomFoods
        ? (effectiveCfTotals[`${m.key}HasKnown`] !== undefined
          ? Boolean(effectiveCfTotals[`${m.key}HasKnown`])
          : (typeof cfRaw === 'number' && cfRaw > 0))
        : true;
      const customStr = hasCustomFoods
        ? fmtSummaryVal(cfRaw, cfUnknown, m.round, cfHasKnown)
        : (m.round ? '0' : '0.0');

      const optRaw = r.totals?.[m.key];
      const optStr = fmtSummaryVal(optRaw, Boolean(r.totals?.[`${m.key}Unknown`]), m.round);

      const totRaw = effectiveTotals[m.key];
      const totUnknown = Boolean(effectiveTotals[`${m.key}Unknown`]);
      const totStr = fmtSummaryVal(totRaw, totUnknown, m.round);

      return `
        <tr>
          <th scope="row" class="summary-col-metric">
            <span class="summary-metric-name">${m.label}</span>
            <span class="summary-metric-unit">${m.unit}</span>
          </th>
          <td class="summary-col-num summary-col-muted">${customStr}</td>
          <td class="summary-col-num summary-col-muted">${optStr}</td>
          <td class="summary-col-num summary-col-total">${totStr}</td>
          <td class="summary-col-num summary-col-target">${targetStr}</td>
        </tr>
      `;
    }).join('');

    const configuredDeviationRowsHtml = macroLabels
      .map(m => effectiveDeviations[m.key])
      .filter(ev => ev && ev.configured)
      .map(ev => {
        const meta = NUTRIENT_META[ev.nutrient];
        const fmt = formatNutrientEvaluation(ev);
        const isUnavailable = ev.state === 'unevaluable' || fmt.adverseMagnitudePct === null;
        const color = getDeviationColor(fmt.adverseMagnitudePct, fmt.colorOptions || { unavailable: isUnavailable });
        const pctText = isUnavailable ? '—' : formatSignedDeviationPercent(fmt.signedViolationPct, 1);
        const titleAttr = isUnavailable ? ` title="${escAttr(fmt.statusText || 'Unavailable')}"` : '';
        return `
          <div class="summary-dev-row" data-nutrient="${escAttr(ev.nutrient)}">
            <span class="summary-dev-lbl">${esc(meta.label)}</span>
            <span class="summary-dev-val" style="color: ${color.oklch}"${titleAttr}>${esc(pctText)}</span>
          </div>
        `;
      }).join('');

    const configuredPrimary = macroLabels.filter(m => effectiveDeviations[m.key]?.configured);
    const allMacrosMatch = configuredPrimary.length > 0 && configuredPrimary.every(m => effectiveDeviations[m.key]?.met === true);

    const calAbs = effectiveDeviations.calories?.absolute;
    const proPct = effectiveDeviations.protein?.percentage;
    const carbPct = effectiveDeviations.carbs?.percentage;
    const fatPct = effectiveDeviations.fat?.percentage;

    const effectiveApproximate = !allMacrosMatch && (
      (typeof calAbs === 'number' && Math.abs(calAbs) > 50) ||
      (typeof proPct === 'number' && Math.abs(proPct) > 5) ||
      (typeof carbPct === 'number' && Math.abs(carbPct) > 5) ||
      (typeof fatPct === 'number' && Math.abs(fatPct) > 5)
    );

    const microSummaryDefs = [
      { key: 'fiber', label: 'Dietary Fiber', unit: 'g' },
      { key: 'sodium', label: 'Sodium', unit: 'mg' },
      { key: 'potassium', label: 'Potassium', unit: 'mg' }
    ];

    const microSummaryRows = microSummaryDefs.map(m => {
      const ev = effectiveDeviations[m.key];
      const rawVal = effectiveTotals[m.key];
      const isUnknown = Boolean(effectiveTotals[`${m.key}Unknown`]);
      const hasNumeric = typeof rawVal === 'number' && Number.isFinite(rawVal);
      const valHtml = hasNumeric
        ? `${isUnknown ? '≥' : ''}${formatCleanNutrient(rawVal, { decimals: 1 })} ${m.unit}`
        : '—';
      const incompleteTagHtml = !hasNumeric
        ? '<span class="summary-micro-tag is-missing" title="No ingredients have recorded data for this nutrient">no data</span>'
        : (isUnknown
          ? '<span class="summary-micro-tag is-partial" title="Some ingredients are missing data for this nutrient">partial data</span>'
          : '');

      if (!ev.configured) {
        return `
          <div class="summary-micro-row">
            <span class="summary-micro-name">${m.label}</span>
            <div class="summary-micro-right">
              <span class="summary-micro-val">${valHtml}</span>
              ${incompleteTagHtml}
            </div>
          </div>
        `;
      }

      const fmt = formatNutrientEvaluation(ev);
      const targetTagHtml = `<span class="summary-micro-target">/ ${esc(fmt.targetText)}</span>`;
      const isUnavailable = ev.state === 'unevaluable' || fmt.signedViolationPct === null;
      const evalDetailHtml = ev.state === 'unevaluable'
        ? `<div class="summary-micro-eval deviation-unavailable">${esc(fmt.statusText)}</div>`
        : (isUnavailable
          ? `<div class="summary-micro-eval deviation-unavailable" title="Unavailable">—</div>`
          : `<div class="summary-micro-eval ${fmt.cssClass}">${esc(formatSignedDeviationPercent(fmt.signedViolationPct, 1))}</div>`);

      return `
        <div class="summary-micro-row summary-micro-row-targeted">
          <div class="summary-micro-top">
            <span class="summary-micro-name">${m.label}</span>
            <div class="summary-micro-right">
              <span class="summary-micro-val">${valHtml}</span>
              ${targetTagHtml}
              ${incompleteTagHtml}
            </div>
          </div>
          ${evalDetailHtml}
        </div>
      `;
    }).join('');

    const dailySummaryEl = document.getElementById('daily-summary');
    if (dailySummaryEl) {
      const today = getLocalDateString();
      const existingSnapshot = state.intakeHistory && state.intakeHistory[today];
      const isSnapshotted = Boolean(existingSnapshot);
      const snapStatus = compareSnapshotToLiveConsumption(existingSnapshot, state, { todayDate: today });
      const isSnapshotStale = Boolean(isSnapshotted && snapStatus.isStale);
      const snapshotBtnText = isSnapshotted ? 'UPDATE TODAY SNAPSHOT' : 'SNAPSHOT TODAY';
      const yesterday = addLocalCalendarDays(today, -1);
      const snapshotItemCount = existingSnapshot?.eatenItemCount ?? null;

      let snapshotKcalDisplay = '—';
      if (existingSnapshot && existingSnapshot.totals) {
        if (typeof existingSnapshot.totals.calories === 'number') {
          const isCalUnknown = Boolean(existingSnapshot.totals.caloriesUnknown);
          const rounded = Math.round(existingSnapshot.totals.calories);
          snapshotKcalDisplay = isCalUnknown ? `≥${rounded} kcal` : `${rounded} kcal`;
        }
      }

      const liveKcalDisplay = (() => {
        const val = snapStatus.liveTotals?.calories;
        if (typeof val !== 'number' || !Number.isFinite(val)) return '0 kcal';
        const isUnknown = Boolean(snapStatus.liveTotals?.caloriesUnknown);
        return `${isUnknown ? '≥' : ''}${Math.round(val)} kcal`;
      })();

      const snapshotRecordedText = existingSnapshot?.recordedAt
        ? formatDateTime12h(existingSnapshot.recordedAt)
        : '';
      const snapshotBadgeLabel = isSnapshotStale ? 'Snapshot (outdated)' : 'Snapshot';
      const snapshotBadgeTitle = isSnapshotStale
        ? `Saved snapshot does not match current consumption (${snapshotKcalDisplay} saved vs ${liveKcalDisplay} current)`
        : (existingSnapshot?.totals?.caloriesUnknown
          ? `Saved snapshot (not live) — known subtotal; contains items with unknown calories${snapshotRecordedText ? ` (recorded ${snapshotRecordedText})` : ''}`
          : `Saved snapshot (not live)${snapshotRecordedText ? ` — recorded ${snapshotRecordedText}` : ''}; click UPDATE TODAY SNAPSHOT to refresh`);
      const snapshotBadge = isSnapshotted
        ? `<span class="snapshot-status-badge${isSnapshotStale ? ' is-stale' : ''}" title="${escAttr(snapshotBadgeTitle)}"><span>${snapshotBadgeLabel}</span>${snapshotItemCount !== null ? `<span>${snapshotItemCount} item${snapshotItemCount !== 1 ? 's' : ''}</span>` : ''}<span>${snapshotKcalDisplay}</span>${snapshotRecordedText ? `<span class="snapshot-recorded-time">saved ${esc(snapshotRecordedText)}</span>` : ''}</span>`
        : '';

      const staleCountDiff = isSnapshotStale && snapStatus.savedCount !== snapStatus.liveCount
        ? ` (${snapStatus.savedCount} saved item${snapStatus.savedCount !== 1 ? 's' : ''} vs ${snapStatus.liveCount} current)`
        : '';
      const snapshotStaleBanner = isSnapshotStale
        ? `<div class="snapshot-stale-banner" role="status" data-snapshot-stale="true">Saved snapshot represents an earlier state: <strong>${esc(snapshotKcalDisplay)}</strong> saved vs <strong>${esc(liveKcalDisplay)}</strong> consumed${esc(staleCountDiff)}. Click <strong>UPDATE TODAY SNAPSHOT</strong> to sync.</div>`
        : '';

      dailySummaryEl.innerHTML = `
        <div class="summary-card">
          <div class="summary-header-row">
            <div class="summary-title">Daily Summary</div>
            ${snapshotBadge}
          </div>
          ${snapshotStaleBanner}

          <div class="summary-table-wrap">
            <table class="daily-summary-table">
              <thead>
                <tr>
                  <th scope="col" class="summary-col-metric">Nutrient</th>
                  <th scope="col" class="summary-col-num">Custom</th>
                  <th scope="col" class="summary-col-num">Optimized</th>
                  <th scope="col" class="summary-col-num">Total</th>
                  <th scope="col" class="summary-col-num">Target</th>
                </tr>
              </thead>
              <tbody>
                ${summaryTableRows}
              </tbody>
            </table>
          </div>

          ${configuredDeviationRowsHtml ? `<div class="summary-deviations-section">
            <div class="summary-deviations-title">Deviations</div>
            <div class="summary-deviations-list">
              ${configuredDeviationRowsHtml}
            </div>
          </div>` : ''}

          <div class="summary-micros-section">
            <div class="summary-micros-title">Micronutrients</div>
            <div class="summary-micros-list">
              ${microSummaryRows}
            </div>
          </div>
          <div class="summary-actions">
            <button type="button" class="btn btn-sm ${isSnapshotted ? 'btn-update-snapshot' : 'btn-snapshot'}${isSnapshotStale ? ' is-stale' : ''}" id="snapshot-intake-btn">
              ${snapshotBtnText}
            </button>
            <button type="button" class="btn btn-sm" id="late-snapshot-toggle-btn">LOG LATE SNAPSHOT</button>
          </div>
          <div id="late-snapshot-panel" class="late-snapshot-panel hidden">
            <div class="late-snapshot-row">
              <label for="late-snapshot-date" class="late-snapshot-label">Snapshot Date</label>
              <input type="date" id="late-snapshot-date" class="late-snapshot-date-input" value="${escAttr(yesterday)}" max="${escAttr(yesterday)}" />
            </div>
            <div id="late-snapshot-duplicate-warning" class="late-snapshot-warning hidden"></div>
            <label id="late-snapshot-overwrite-wrap" class="late-snapshot-overwrite-wrap hidden">
              <input type="checkbox" id="late-snapshot-overwrite-confirm" />
              <span>Overwrite existing snapshot for this date</span>
            </label>
            <div id="late-snapshot-error" class="late-snapshot-error hidden"></div>
            <div class="late-snapshot-actions">
              <button type="button" class="btn btn-sm btn-primary" id="late-snapshot-save-btn">SAVE LATE SNAPSHOT</button>
              <button type="button" class="btn btn-sm" id="late-snapshot-cancel-btn">CANCEL</button>
            </div>
          </div>
        </div>
      `;

      const commitSnapshotForDate = (targetDate, anchorBtn, { isLate = false, allowOverwrite = false } = {}) => {
        const snapshot = createIntakeSnapshot(state, targetDate, new Date().toISOString(), {
          todayDate: today,
          isLate
        });

        if (!snapshot || snapshot.eatenItemCount === 0) {
          UI._showSnapshotHint(anchorBtn, 'Mark items as EATEN first (hold an ingredient row) or add custom foods.', 'warn');
          return false;
        }

        const res = recordIntakeSnapshot(state.intakeHistory, snapshot, { allowOverwrite });
        if (!res.error) {
          state.intakeHistory = res.intakeHistory;
          state.backfillReport = null;
          Persistence.save();
          UI.renderResults({ scroll: false });
          UI.renderWeightTab();
          return true;
        } else {
          UI._showSnapshotHint(anchorBtn, `Snapshot failed: ${res.error}`, 'error');
          return false;
        }
      };

      const snapshotBtn = document.getElementById('snapshot-intake-btn');

      if (snapshotBtn) {
        snapshotBtn.addEventListener('click', () => {
          const checkSnap = createIntakeSnapshot(state, today, null, { todayDate: today, isLate: false });
          if (!checkSnap || checkSnap.eatenItemCount === 0) {
            UI._showSnapshotHint(snapshotBtn, 'Mark items as EATEN first (hold an ingredient row) or add custom foods.', 'warn');
            return;
          }
          // Routine updates to today's snapshot save directly without redundant overwrite confirmation.
          commitSnapshotForDate(today, snapshotBtn, { isLate: false, allowOverwrite: isSnapshotted });
        });
      }

      const lateToggleBtn = document.getElementById('late-snapshot-toggle-btn');
      const latePanel = document.getElementById('late-snapshot-panel');
      const lateDateInput = document.getElementById('late-snapshot-date');
      const lateDupWarn = document.getElementById('late-snapshot-duplicate-warning');
      const lateOverwriteWrap = document.getElementById('late-snapshot-overwrite-wrap');
      const lateOverwriteCheck = document.getElementById('late-snapshot-overwrite-confirm');
      const lateErrEl = document.getElementById('late-snapshot-error');
      const lateSaveBtn = document.getElementById('late-snapshot-save-btn');
      const lateCancelBtn = document.getElementById('late-snapshot-cancel-btn');

      const updateLateDuplicateState = () => {
        const selDate = lateDateInput?.value || '';
        const existing = selDate && state.intakeHistory ? state.intakeHistory[selDate] : null;
        if (lateErrEl) {
          lateErrEl.textContent = '';
          lateErrEl.classList.add('hidden');
        }
        if (existing) {
          const exCal = existing.totals && typeof existing.totals.calories === 'number'
            ? `${Math.round(existing.totals.calories)} kcal`
            : 'recorded intake';
          if (lateDupWarn) {
            lateDupWarn.textContent = `Warning: Snapshot already exists for ${formatDateMMDDYYYY(selDate)} (${exCal}). Confirm below to overwrite.`;
            lateDupWarn.classList.remove('hidden');
          }
          lateOverwriteWrap?.classList.remove('hidden');
        } else {
          lateDupWarn?.classList.add('hidden');
          lateOverwriteWrap?.classList.add('hidden');
          if (lateOverwriteCheck) lateOverwriteCheck.checked = false;
        }
      };

      lateToggleBtn?.addEventListener('click', () => {
        if (!latePanel) return;
        const nowHidden = latePanel.classList.toggle('hidden');
        if (!nowHidden) {
          if (lateDateInput && !lateDateInput.value) {
            lateDateInput.value = yesterday;
          }
          updateLateDuplicateState();
        }
      });

      lateDateInput?.addEventListener('change', updateLateDuplicateState);
      lateCancelBtn?.addEventListener('click', () => {
        latePanel?.classList.add('hidden');
      });

      lateSaveBtn?.addEventListener('click', () => {
        const selDate = lateDateInput?.value?.trim() || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(selDate)) {
          if (lateErrEl) {
            lateErrEl.textContent = 'Select a valid date (MM/DD/YYYY).';
            lateErrEl.classList.remove('hidden');
          }
          return;
        }
        if (selDate >= today) {
          if (lateErrEl) {
            lateErrEl.textContent = 'Late snapshot date must be prior to today. Use Snapshot Today for today.';
            lateErrEl.classList.remove('hidden');
          }
          return;
        }
        const exists = Boolean(state.intakeHistory && state.intakeHistory[selDate]);
        if (exists && !lateOverwriteCheck?.checked) {
          if (lateErrEl) {
            lateErrEl.textContent = 'Check the overwrite confirmation box to replace the existing snapshot for this date.';
            lateErrEl.classList.remove('hidden');
          }
          return;
        }
        commitSnapshotForDate(selDate, lateSaveBtn, { isLate: true, allowOverwrite: exists });
      });
    }

    // Solve optimality status line (backward compatible: hidden if solveInfo is missing)
    const solveStatusLine = document.getElementById('solve-status-line');
    if (solveStatusLine) {
      const text = formatSolveStatusLine(r.solveInfo);
      if (!text) {
        solveStatusLine.classList.add('hidden');
        solveStatusLine.textContent = '';
      } else {
        solveStatusLine.textContent = text;
        solveStatusLine.classList.remove('hidden');
      }
    }

    // Micronutrient missing-data notice (only when optimization is enabled and ingredients lack data)
    const microDataNotice = document.getElementById('micro-data-notice');
    if (microDataNotice) {
      const microNotices = Array.isArray(r.solveInfo?.microNotices) ? r.solveInfo.microNotices : [];
      if (r.solveInfo?.microOptimizationEnabled === true && microNotices.length > 0) {
        microDataNotice.textContent = microNotices.join('; ');
        microDataNotice.classList.remove('hidden');
      } else {
        microDataNotice.classList.add('hidden');
        microDataNotice.textContent = '';
      }
    }

    // Approximate notice
    const notice = document.getElementById('approx-notice');
    if (notice) {
      if (effectiveApproximate) {
        notice.textContent = 'Approximate nutritional solution: Result deviates from target macros due to ingredient bounds or limits.';
        notice.classList.remove('hidden');
      } else {
        notice.classList.add('hidden');
      }
    }

    // Solver Calculation Debug Log
    const debugContainer = document.getElementById('solver-debug-container');
    if (debugContainer) {
      const debugText = UI.generateSolverDebugLog(state);
      debugContainer.innerHTML = `
        <div class="solver-debug-toggle-wrap">
          <button type="button" class="solver-debug-toggle-btn" id="toggle-solver-debug-btn">SHOW CALCULATION DEBUG LOG</button>
          <pre class="solver-debug-log hidden" id="solver-debug-log">${esc(debugText)}</pre>
        </div>
      `;

      const toggleBtn = document.getElementById('toggle-solver-debug-btn');
      const debugLogEl = document.getElementById('solver-debug-log');
      if (toggleBtn && debugLogEl) {
        toggleBtn.addEventListener('click', () => {
          const isHidden = debugLogEl.classList.toggle('hidden');
          toggleBtn.textContent = isHidden ? 'SHOW CALCULATION DEBUG LOG' : 'HIDE CALCULATION DEBUG LOG';
        });
      }
    }

    section.classList.add('visible');
    UI.renderStatsForNerds();
    if (scroll) {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  },

  renderConsumptionCard() {
    const container = document.getElementById('consumption-container');
    if (!container) return;

    const r = state.result;
    if (!r || !r.mealResults || r.mealResults.length === 0) {
      container.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    const aggregated = aggregateIngredients(r, state.customFoods, state.eatenItems, state.ingredients);
    if (aggregated.length === 0) {
      container.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    const consumption = calculateConsumption(aggregated);
    const remTotals = consumption.remainingTotals;
    const eatTotals = consumption.eatenTotals;

    const rowsHTML = consumption.items.map(item => {
      const mode = item.quantityMode || resolveFoodQuantityMode(item, state.ingredients);
      const isDiscrete = mode === QUANTITY_MODES.DISCRETE;
      const servingSize = resolveServingSize(item, state.ingredients) || 1;
      const plannedServ = typeof item.plannedServings === 'number'
        ? item.plannedServings
        : ((item.plannedAmount || 0) / servingSize);
      const eatenServ = typeof item.eatenServings === 'number'
        ? item.eatenServings
        : ((item.eatenAmount || 0) / servingSize);
      const remServ = typeof item.remainingServings === 'number'
        ? item.remainingServings
        : Math.max(0, plannedServ - eatenServ);

      const roundedRemaining = Math.round(item.remainingAmount || 0);
      const isCompleted = isDiscrete ? remServ <= 1e-6 : roundedRemaining <= 0;
      const remValFormatted = isDiscrete
        ? (isCompleted ? `<span class="remaining-zero-badge">0 servings</span>` : esc(formatServingLabel(remServ, 2)))
        : (isCompleted ? `<span class="remaining-zero-badge">0 ${esc(item.unit)}</span>` : `${roundedRemaining} ${esc(item.unit)}`);
      const plannedValFormatted = isDiscrete
        ? esc(formatServingLabel(plannedServ, 2))
        : `${Math.round(item.plannedAmount || 0)} ${esc(item.unit)}`;
      const inputVal = isDiscrete
        ? (eatenServ > 1e-6 ? formatServingNumber(eatenServ, 2) : '')
        : (item.eatenAmount > 0 ? (Math.round(item.eatenAmount * 10) / 10) : '');
      const inputUnitLabel = isDiscrete ? 'serv' : esc(item.unit);

      const customBadge = item.custom ? '<span class="custom-badge">CUSTOM</span>' : '';
      const unplannedBadge = item.unplanned ? '<span class="unplanned-tag">UNPLANNED</span>' : '';

      return `
        <tr class="consumption-row ${isCompleted ? 'is-completed' : ''}" data-food-id="${escAttr(item.foodDefinitionId)}" data-quantity-mode="${escAttr(mode)}" data-serving-size="${servingSize}">
          <td class="col-food">
            <span class="consumption-food-name">
              ${esc(item.name)}
              ${customBadge}
              ${unplannedBadge}
            </span>
            <span class="consumption-food-id">ID: ${esc(item.foodDefinitionId)}</span>
          </td>
          <td class="col-planned">
            ${plannedValFormatted}
          </td>
          <td class="col-ate">
            <div class="ate-input-cell">
              <input type="number" class="ate-so-far-input"
                     data-food-id="${escAttr(item.foodDefinitionId)}"
                     data-quantity-mode="${escAttr(mode)}"
                     data-serving-size="${servingSize}"
                     value="${inputVal}"
                     min="0" step="any" placeholder="0" inputmode="decimal"
                     aria-label="Ate so far for ${escAttr(item.name)}" />
              <span class="ate-input-unit">${inputUnitLabel}</span>
              <button type="button" class="btn-apply-eaten" data-food-id="${escAttr(item.foodDefinitionId)}" title="Apply to meal ingredients">Apply</button>
            </div>
          </td>
          <td class="col-remaining">
            ${remValFormatted}
          </td>
        </tr>
      `;
    }).join('');

    const formatBannerNutrientVal = UI._formatConsumptionVal.bind(UI);

    const eatenItemsHtml = [
      { key: 'calories', label: 'Calories', unit: 'kcal', decimals: 0 },
      { key: 'protein', label: 'Protein', unit: 'g', decimals: 1 },
      { key: 'carbs', label: 'Carbs', unit: 'g', decimals: 1 },
      { key: 'fat', label: 'Fat', unit: 'g', decimals: 1 },
      { key: 'fiber', label: 'Fiber', unit: 'g', decimals: 1 },
      { key: 'sodium', label: 'Sodium', unit: 'mg', decimals: 1 },
      { key: 'potassium', label: 'Potassium', unit: 'mg', decimals: 1 }
    ].map(n => `
      <div class="remaining-eaten-item">
        <span class="remaining-eaten-lbl">${n.label}</span>
        <span class="remaining-eaten-val" data-eaten-nutrient="${n.key}">${formatBannerNutrientVal(eatTotals[n.key], n.unit, n.decimals, Boolean(eatTotals[`${n.key}Unknown`]))}</span>
      </div>
    `).join('');

    const consumptionCollapsed = UI.getCollapseState('consumption-container');
    container.innerHTML = `
      <div class="consumption-card${consumptionCollapsed ? ' collapsed' : ''}">
        <div class="consumption-header-row collapsible">
          <div class="consumption-title-wrap">
            <div class="consumption-title">Consolidated Consumption</div>
            <div class="consumption-sub">Track actual food eaten across all meal allocations</div>
          </div>
        </div>

        <div class="consumption-content">
          <div class="consumption-content-inner">
            <div class="remaining-hero-banner">
              <div class="remaining-hero-header">
                <div class="remaining-hero-title-group">
                  <span class="remaining-hero-title">Left in plan</span>
                  <span class="remaining-hero-note">Planned total minus eaten</span>
                </div>
              </div>

              <div class="remaining-cal-hero">
                <span class="remaining-macro-label remaining-cal-label">Calories</span>
                <span class="remaining-macro-val remaining-cal-val" data-nutrient="calories">${formatBannerNutrientVal(remTotals.calories, 'kcal', 0, Boolean(remTotals.caloriesUnknown))}</span>
              </div>

              <div class="remaining-macro-grid">
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Protein</span>
                  <span class="remaining-macro-val" data-nutrient="protein">${formatBannerNutrientVal(remTotals.protein, 'g', 1, Boolean(remTotals.proteinUnknown))}</span>
                </div>
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Carbs</span>
                  <span class="remaining-macro-val" data-nutrient="carbs">${formatBannerNutrientVal(remTotals.carbs, 'g', 1, Boolean(remTotals.carbsUnknown))}</span>
                </div>
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Fat</span>
                  <span class="remaining-macro-val" data-nutrient="fat">${formatBannerNutrientVal(remTotals.fat, 'g', 1, Boolean(remTotals.fatUnknown))}</span>
                </div>
              </div>

              <div class="remaining-micro-section">
                <div class="remaining-micro-heading">Micronutrients left in plan</div>
                <div class="remaining-micro-grid">
                  <div class="remaining-macro-pill remaining-micro-pill">
                    <span class="remaining-macro-label">Fiber</span>
                    <span class="remaining-macro-val" data-nutrient="fiber">${formatBannerNutrientVal(remTotals.fiber, 'g', 1, remTotals.fiberUnknown)}</span>
                  </div>
                  <div class="remaining-macro-pill remaining-micro-pill">
                    <span class="remaining-macro-label">Sodium</span>
                    <span class="remaining-macro-val" data-nutrient="sodium">${formatBannerNutrientVal(remTotals.sodium, 'mg', 1, remTotals.sodiumUnknown)}</span>
                  </div>
                  <div class="remaining-macro-pill remaining-micro-pill">
                    <span class="remaining-macro-label">Potassium</span>
                    <span class="remaining-macro-val" data-nutrient="potassium">${formatBannerNutrientVal(remTotals.potassium, 'mg', 1, remTotals.potassiumUnknown)}</span>
                  </div>
                </div>
              </div>

              <div class="remaining-eaten-panel">
                <div class="remaining-eaten-title">Eaten so far</div>
                <div class="remaining-eaten-grid">
                  ${eatenItemsHtml}
                </div>
              </div>
            </div>

            <div class="consumption-table-wrap">
              <table class="consumption-table">
                <thead>
                  <tr>
                    <th>Ingredient</th>
                    <th>Planned</th>
                    <th>Ate So Far</th>
                    <th>Remaining</th>
                  </tr>
                </thead>
                <tbody>
                  ${rowsHTML}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    container.classList.remove('hidden');

    // Consumption card collapse toggle
    const consumptionHeader = container.querySelector('.consumption-header-row.collapsible');
    if (consumptionHeader) {
      consumptionHeader.setAttribute('role', 'button');
      consumptionHeader.setAttribute('tabindex', '0');
      consumptionHeader.setAttribute('aria-expanded', consumptionCollapsed ? 'false' : 'true');

      consumptionHeader.addEventListener('click', (e) => {
        // Don't collapse if clicking on an interactive element inside the header
        if (e.target.closest('button, input, select, a')) return;
        UI.toggleSectionCollapse('consumption-container');
      });

      consumptionHeader.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target.closest('button, input, select, a')) return;
          e.preventDefault();
          UI.toggleSectionCollapse('consumption-container');
        }
      });
    }

    const toPhysicalFromInput = (input, val) => {
      const num = (!isNaN(val) && val > 0) ? val : 0;
      const mode = input?.dataset?.quantityMode || 'continuous';
      const servSize = parseFloat(input?.dataset?.servingSize);
      if (mode === QUANTITY_MODES.DISCRETE && Number.isFinite(servSize) && servSize > 0) {
        return num * servSize;
      }
      return num;
    };

    container.querySelectorAll('.btn-apply-eaten').forEach(btn => {
      btn.addEventListener('click', function () {
        const foodId = this.dataset.foodId;
        const row = container.querySelector(`.consumption-row[data-food-id="${foodId}"]`);
        const input = row?.querySelector('.ate-so-far-input');
        if (!input) return;
        const val = parseFloat(input.value);
        const totalEaten = toPhysicalFromInput(input, val);
        Optimization.applyConsolidatedToIngredients(foodId, totalEaten);
        consolidatedDraftByFoodId.delete(foodId);
        Persistence.save();
        UI.renderResults({ scroll: false });
      });
    });

    container.querySelectorAll('.ate-so-far-input').forEach(input => {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          const foodId = this.dataset.foodId;
          const row = container.querySelector(`.consumption-row[data-food-id="${foodId}"]`);
          const applyBtn = row?.querySelector('.btn-apply-eaten');
          applyBtn?.click();
        }
      });
      input.addEventListener('input', function () {
        const foodId = this.dataset.foodId;
        const val = parseFloat(this.value);
        const totalEaten = toPhysicalFromInput(this, val);
        if (isNaN(val) || totalEaten <= 0) {
          consolidatedDraftByFoodId.delete(foodId);
        } else {
          consolidatedDraftByFoodId.set(foodId, totalEaten);
        }
      });
    });
  },

  _formatConsumptionVal(val, unit, decimals, isUnknown) {
    if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
      return '<span class="dim-dash">—</span>';
    }
    const prefix = isUnknown ? '≥' : '';
    const numStr = decimals === 0 ? `${Math.round(val)}` : formatCleanNutrient(val, { decimals });
    return `${prefix}${numStr} <span class="unit">${unit}</span>`;
  },

  updateConsumptionDisplay(container) {
    if (!container) container = document.getElementById('consumption-container');
    if (!container || !state.result) return;

    const aggregated = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
    const consumption = calculateConsumption(aggregated);
    const remTotals = consumption.remainingTotals;
    const eatTotals = consumption.eatenTotals;

    const bannerSpecs = [
      { key: 'calories', unit: 'kcal', decimals: 0 },
      { key: 'protein', unit: 'g', decimals: 1 },
      { key: 'carbs', unit: 'g', decimals: 1 },
      { key: 'fat', unit: 'g', decimals: 1 },
      { key: 'fiber', unit: 'g', decimals: 1 },
      { key: 'sodium', unit: 'mg', decimals: 1 },
      { key: 'potassium', unit: 'mg', decimals: 1 }
    ];

    bannerSpecs.forEach(({ key, unit, decimals }) => {
      const eatenEl = container.querySelector(`.remaining-eaten-val[data-eaten-nutrient="${key}"]`);
      if (eatenEl) {
        eatenEl.innerHTML = UI._formatConsumptionVal(eatTotals[key], unit, decimals, Boolean(eatTotals[`${key}Unknown`]));
      }
      const remEl = container.querySelector(`.remaining-macro-val[data-nutrient="${key}"]`);
      if (remEl) {
        remEl.innerHTML = UI._formatConsumptionVal(remTotals[key], unit, decimals, Boolean(remTotals[`${key}Unknown`]));
      }
    });

    consumption.items.forEach(item => {
      const row = container.querySelector(`.consumption-row[data-food-id="${item.foodDefinitionId}"]`);
      if (row) {
        const mode = item.quantityMode || resolveFoodQuantityMode(item, state.ingredients);
        const isDiscrete = mode === QUANTITY_MODES.DISCRETE;
        const remServ = typeof item.remainingServings === 'number'
          ? item.remainingServings
          : ((item.remainingAmount || 0) / (resolveServingSize(item, state.ingredients) || 1));
        const roundedRemaining = Math.round(item.remainingAmount || 0);
        const isCompleted = isDiscrete ? remServ <= 1e-6 : roundedRemaining <= 0;
        row.classList.toggle('is-completed', isCompleted);

        const remTd = row.querySelector('.col-remaining');
        if (remTd) {
          if (isDiscrete) {
            remTd.innerHTML = isCompleted
              ? `<span class="remaining-zero-badge">0 servings</span>`
              : esc(formatServingLabel(remServ, 2));
          } else {
            remTd.innerHTML = isCompleted
              ? `<span class="remaining-zero-badge">0 ${esc(item.unit)}</span>`
              : `${roundedRemaining} ${esc(item.unit)}`;
          }
        }
      }
    });
  },

  generateSolverDebugLog(state) {
    const r = state.result;
    if (!r) return 'No solver result available.';

    const fp = generateStateFingerprint(state);
    const lines = [];

    lines.push(`State Fingerprint: ${fp}`);
    lines.push(`Solve Feasible: ${r.feasible !== false}, Approximate: ${Boolean(r.approximate)}`);
    if (typeof r.objective === 'number') {
      lines.push(`Objective Value (J): ${r.objective.toFixed(6)}`);
    }

    // Model Dimensions
    const activeIngs = (state.ingredients || []).filter(i => resolveAvailability(i.availability) !== 'out');
    const lockedCount = Object.keys(state.actuals || {}).length;
    const eatenCount = Object.keys(state.eatenItems || {}).length;
    lines.push(`Model Dimensions: ${state.meals?.length || 0} meals, ${activeIngs.length} active ingredients (${(state.ingredients || []).length} total)`);
    lines.push(`Active Locks: ${lockedCount} actual portions locked, ${eatenCount} items marked eaten`);
    lines.push(`Meal Constraints: [${state.mealConstraints?.minIngredients ?? 1}, ${state.mealConstraints?.maxIngredients ?? 4}] ingredients per meal`);

    // Target Deviations (all 7 nutrients)
    const dispTotals = r.combinedTotals || r.totals;
    if (dispTotals) {
      lines.push(`---`);
      lines.push(`Target Deviations:`);
      const allEvals = evaluateAllNutrientTargets(dispTotals, state.targets, { targetModes: state.targetModes });
      ALL_NUTRIENTS.forEach(m => {
        const ev = allEvals[m];
        const fmt = formatNutrientEvaluation(ev);
        if (!ev.configured) {
          lines.push(`  ${m.toUpperCase()}: ${fmt.actualText} (unconfigured)`);
          return;
        }
        if (ev.state === 'unevaluable') {
          lines.push(`  ${m.toUpperCase()}: ${fmt.actualText} / ${fmt.targetText} (${fmt.statusText})`);
          return;
        }
        lines.push(`  ${m.toUpperCase()}: ${fmt.actualText} / ${fmt.targetText} [${fmt.statusText}] (Δ: ${fmt.deviationText})`);
      });
    }

    // Meal Allocation Breakdown
    if (r.mealResults && r.mealResults.length > 0) {
      lines.push(`---`);
      lines.push(`Meal Allocations:`);
      r.mealResults.forEach((m, idx) => {
        const resolved = resolveMealTotals(m, state.customFoods, state.meals);
        const optNames = (m.items || []).map(it => {
          const desc = describeFoodQuantity(it, { knownIngredients: state.ingredients });
          return `${it.name} (${desc.text})`;
        });
        const cfNames = resolved.assignedCustom.map(cf => {
          const desc = describeFoodQuantity(cf, { knownIngredients: state.ingredients, physicalFormatter: formatQuantity });
          return `Custom: ${cf.name} (${desc.text})`;
        });
        const allNames = [...optNames, ...cfNames].join(', ');
        const mealCal = typeof resolved.combinedTotals.calories === 'number'
          ? `${resolved.combinedTotals.caloriesUnknown ? '≥' : ''}${Math.round(resolved.combinedTotals.calories)}`
          : '—';
        const mealTgt = Math.round(resolved.targetCalories ?? m.targetCalories ?? 0);
        lines.push(`  #${idx + 1} ${m.name} (${m.pct}%): ${mealCal}/${mealTgt} kcal [${allNames || 'None'}]`);
      });
    }

    // Weights & Penalties
    lines.push(`---`);
    lines.push(`Optimization Weights & Penalties:`);
    lines.push(`  Weights: Calories=${state.weights?.calories ?? 1}, Protein=${state.weights?.protein ?? 1}, Carbs=${state.weights?.carbs ?? 0.5}, Fat=${state.weights?.fat ?? 0.5}, Preference=${state.weights?.preference ?? DEFAULT_PREFERENCE_WEIGHT}`);
    lines.push(`  Penalties: Simplicity=${state.penalties?.simplicity ?? 0.0005}, Quantity=${state.penalties?.quantity ?? 0.00001}, BoundaryExcess=${state.penalties?.boundaryExcess ?? 0.002}`);

    return lines.join('\n');
  },


  // ── WEIGHT TAB ──
  renderWeightTab() {
    const today = getLocalDateString();
    const todayDateEl = document.getElementById('weight-today-date');
    if (todayDateEl) {
      todayDateEl.textContent = formatDateLongWithWeekday(today);
    }

    const todayWeightRec = state.weightHistory && state.weightHistory[today];
    const weightInput = document.getElementById('daily-weight-input');
    const recordBtn = document.getElementById('record-weight-btn');
    const statusHint = document.getElementById('weight-status-hint');

    if (weightInput && recordBtn) {
      if (todayWeightRec && typeof todayWeightRec.weight === 'number') {
        weightInput.value = todayWeightRec.weight;
        recordBtn.textContent = 'UPDATE';
        if (statusHint) {
          const recTimeStr = todayWeightRec.recordedAt ? ` at ${formatTime12h(todayWeightRec.recordedAt)}` : '';
          statusHint.innerHTML = `<span class="recorded-tag">Recorded today${esc(recTimeStr)}: <strong>${todayWeightRec.weight} lb</strong></span>`;
        }
      } else {
        if (!weightInput.value) {
          weightInput.placeholder = '184.3';
        }
        recordBtn.textContent = 'RECORD';
        if (statusHint) {
          statusHint.textContent = 'Enter your morning weigh-in';
        }
      }
    }

    // ── TIME TO GOAL FORECAST ──
    const goalSelector = document.getElementById('goal-window-selector');
    if (goalSelector && !goalSelector.dataset.bound) {
      goalSelector.dataset.bound = 'true';
      goalSelector.addEventListener('click', (e) => {
        const btn = e.target.closest('.goal-window-pill');
        if (!btn) return;
        const d = parseInt(btn.getAttribute('data-days'), 10);
        if (!isNaN(d) && d !== activeGoalForecastWindowDays) {
          activeGoalForecastWindowDays = d;
          UI.renderWeightTab();
        }
      });
    }
    document.querySelectorAll('.goal-window-pill').forEach(pill => {
      const d = parseInt(pill.getAttribute('data-days'), 10);
      pill.classList.toggle('active', d === activeGoalForecastWindowDays);
    });

    const targetWeightInput = document.getElementById('target-weight-input');
    const clearTargetBtn = document.getElementById('clear-target-weight-btn');
    if (targetWeightInput) {
      if (typeof state.targetWeight === 'number' && Number.isFinite(state.targetWeight) && state.targetWeight > 0) {
        targetWeightInput.value = state.targetWeight;
      } else {
        targetWeightInput.value = '';
      }
    }
    if (clearTargetBtn) {
      clearTargetBtn.classList.toggle('hidden', !(typeof state.targetWeight === 'number' && state.targetWeight > 0));
    }

    const goalForecastEl = document.getElementById('weight-goal-forecast');
    if (goalForecastEl) {
      const forecast = calculateWeightGoalForecast(state.weightHistory, state.targetWeight, {
        windowDays: activeGoalForecastWindowDays,
        minObservations: 3,
        referenceDate: today,
        unit: 'lb'
      });

      const fmtDisplayDate = (iso) => formatDateLongWithWeekday(iso);

      const curStr = forecast.currentWeight !== null ? `${forecast.currentWeight.toFixed(1)} lb` : '—';
      const tgtStr = forecast.targetWeight !== null ? `${forecast.targetWeight.toFixed(1)} lb` : '—';
      const remStr = forecast.deltaWeight !== null
        ? `${forecast.deltaWeight > 0 ? '−' : forecast.deltaWeight < 0 ? '+' : ''}${Math.abs(forecast.deltaWeight).toFixed(1)} lb needed (${forecast.absRemaining.toFixed(1)} lb)`
        : '—';
      const rateStr = forecast.ratePerWeek !== null
        ? `${forecast.ratePerWeek > 0.001 ? '+' : forecast.ratePerWeek < -0.001 ? '−' : ''}${Math.abs(forecast.ratePerWeek).toFixed(2)} lb/wk`
        : '—';

      let projectionHtml = '';
      if (forecast.status === 'forecast') {
        const remDaysRounded = Math.round(forecast.remainingDays);
        const remWeeksStr = `${forecast.remainingWeeks.toFixed(1)} wk${Math.abs(forecast.remainingWeeks - 1) < 0.05 ? '' : 's'}`;
        const remDaysStr = `${remDaysRounded} day${remDaysRounded === 1 ? '' : 's'}`;
        const projDateStr = fmtDisplayDate(forecast.projectedDate);

        let uncertaintyHtml = '';
        if (forecast.uncertainty) {
          const u = forecast.uncertainty;
          const ciBoundsStr = `${u.ciRateLower > 0 ? '+' : u.ciRateLower < 0 ? '−' : ''}${Math.abs(u.ciRateLower).toFixed(2)} to ${u.ciRateUpper > 0 ? '+' : u.ciRateUpper < 0 ? '−' : ''}${Math.abs(u.ciRateUpper).toFixed(2)} lb/wk`;
          if (u.bounded && u.earliestDate && u.latestDate) {
            uncertaintyHtml = `
              <div class="weight-goal-uncertainty">
                <div class="weight-goal-unc-title">95% Trend Uncertainty Range</div>
                <div class="weight-goal-unc-val">${fmtDisplayDate(u.earliestDate)} – ${fmtDisplayDate(u.latestDate)} (${u.minWeeks.toFixed(1)}–${u.maxWeeks.toFixed(1)} wks)</div>
                <div class="weight-goal-unc-note">Rate 95% CI: [${ciBoundsStr}]. ${esc(u.note)}</div>
              </div>
            `;
          } else {
            const earliestPart = u.earliestDate ? `Earliest bound: ${fmtDisplayDate(u.earliestDate)} (${u.minWeeks.toFixed(1)} wks). ` : '';
            uncertaintyHtml = `
              <div class="weight-goal-uncertainty is-unbounded">
                <div class="weight-goal-unc-title">95% Trend Uncertainty (Unbounded)</div>
                <div class="weight-goal-unc-val">${earliestPart}Upper bound unbounded</div>
                <div class="weight-goal-unc-note">Rate 95% CI: [${ciBoundsStr}]. ${esc(u.note)}</div>
              </div>
            `;
          }
        }

        projectionHtml = `
          <div class="weight-goal-central">
            <div class="weight-goal-primary-metric">
              <span class="weight-goal-lbl">ESTIMATED TIME REMAINING (CENTRAL)</span>
              <span class="weight-goal-big-val">${remWeeksStr} <span class="weight-goal-sub-days">(${remDaysStr})</span></span>
            </div>
            <div class="weight-goal-primary-metric">
              <span class="weight-goal-lbl">PROJECTED COMPLETION DATE</span>
              <span class="weight-goal-date-val">${esc(projDateStr)}</span>
            </div>
          </div>
          ${uncertaintyHtml}
          <div class="weight-goal-disclaimer">
            Linear projection based on ${forecast.windowDays}-day observed scale weight (${forecast.observationCount} obs${forecast.isSmallSample ? ', small sample' : ''}). Not an outcome guarantee; weight loss/gain is rarely strictly linear.
          </div>
        `;
      } else if (forecast.status === 'at_goal') {
        projectionHtml = `
          <div class="weight-goal-status is-at-goal">
            <div class="weight-goal-status-title">Target Reached</div>
            <div class="weight-goal-status-desc">${esc(forecast.reason)} (0.0 weeks / 0 days remaining).</div>
          </div>
        `;
      } else {
        projectionHtml = `
          <div class="weight-goal-status">
            <div class="weight-goal-status-title">Projection Unavailable</div>
            <div class="weight-goal-status-desc">${esc(forecast.reason)}</div>
          </div>
        `;
      }

      goalForecastEl.innerHTML = `
        <div class="weight-goal-summary-grid">
          <div class="weight-goal-stat">
            <span class="weight-goal-lbl">CURRENT</span>
            <span class="weight-goal-val">${curStr}</span>
          </div>
          <div class="weight-goal-stat">
            <span class="weight-goal-lbl">TARGET</span>
            <span class="weight-goal-val">${tgtStr}</span>
          </div>
          <div class="weight-goal-stat">
            <span class="weight-goal-lbl">REMAINING CHANGE</span>
            <span class="weight-goal-val">${remStr}</span>
          </div>
          <div class="weight-goal-stat">
            <span class="weight-goal-lbl">${forecast.windowDays}D WEEKLY RATE</span>
            <span class="weight-goal-val">${rateStr}</span>
          </div>
        </div>
        ${projectionHtml}
      `;
    }

    // Weight statistics window selector
    const weightSelector = document.getElementById('weight-window-selector');
    if (weightSelector && !weightSelector.dataset.bound) {
      weightSelector.dataset.bound = 'true';
      weightSelector.addEventListener('click', (e) => {
        const btn = e.target.closest('.weight-window-pill');
        if (!btn) return;
        const rawDays = btn.getAttribute('data-days');
        const nextDays = rawDays === 'all' ? null : parseInt(rawDays, 10);
        if (nextDays !== activeWeightWindowDays && (nextDays === null || !isNaN(nextDays))) {
          activeWeightWindowDays = nextDays;
          UI.renderWeightTab();
        }
      });
    }
    document.querySelectorAll('.weight-window-pill').forEach(pill => {
      const rawDays = pill.getAttribute('data-days');
      const d = rawDays === 'all' ? null : parseInt(rawDays, 10);
      pill.classList.toggle('active', d === activeWeightWindowDays);
    });

    // Stats Grid (1. Overview)
    const curW = calculateCurrentWeight(state.weightHistory, today);
    const avg7 = calculateMovingAverage(state.weightHistory, 7, today);
    const avg14 = calculateMovingAverage(state.weightHistory, 14, today);
    const trend14 = calculateWeightTrend(state.weightHistory, { windowDays: 14, minObservations: 3, referenceDate: today });
    const trend30 = calculateWeightTrend(state.weightHistory, { windowDays: 30, minObservations: 3, referenceDate: today });
    const weightDesc = calculateWeightDescriptiveStats(state.weightHistory, {
      windowDays: activeWeightWindowDays,
      referenceDate: today,
      unit: 'lb'
    });
    const rollingTrends = calculateRollingWeightTrends(state.weightHistory, {
      windows: [7, 14, 30, null],
      minObservations: 3,
      referenceDate: today
    });
    const trendRate = trend14 ? trend14.ratePerWeek : null;

    const fmtDateShort = (iso) => formatDateLongWithWeekday(iso);

    const statsGrid = document.getElementById('weight-stats-grid');
    if (statsGrid) {
      const curDisplay = curW !== null ? `${curW.toFixed(1)} <span class="stat-unit">lb</span>` : '<span class="dim-dash">—</span>';
      const avg7Display = avg7 !== null ? `${avg7.toFixed(1)} <span class="stat-unit">lb</span>` : '<span class="dim-dash">—</span>';
      const avg14Display = avg14 !== null ? `${avg14.toFixed(1)} <span class="stat-unit">lb</span>` : '<span class="dim-dash">—</span>';

      let rateDisplay = '<span class="dim-dash">—</span>';
      let rateClass = '';
      if (trendRate !== null) {
        const sign = trendRate > 0.001 ? '+' : '';
        rateDisplay = `${sign}${trendRate.toFixed(2)} <span class="stat-unit">lb/wk</span>`;
        rateClass = trendRate < -0.001 ? 'rate-negative' : trendRate > 0.001 ? 'rate-positive' : '';
      }

      const dateRangeDisplay = weightDesc.dateRange.start && weightDesc.dateRange.end
        ? `${fmtDateShort(weightDesc.dateRange.start)} – ${fmtDateShort(weightDesc.dateRange.end)}`
        : '—';

      statsGrid.innerHTML = `
        <div class="stat-card">
          <div class="stat-label">CURRENT</div>
          <div class="stat-value">${curDisplay}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">7-DAY AVG</div>
          <div class="stat-value">${avg7Display}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">14-DAY AVG</div>
          <div class="stat-value">${avg14Display}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">14D OBSERVED SLOPE</div>
          <div class="stat-value ${rateClass}">${rateDisplay}</div>
        </div>
        <div class="weight-meta-strip">
          <span class="weight-meta-pill">Window: <strong>${esc(weightDesc.windowLabel)}</strong></span>
          <span class="weight-meta-pill">Obs: <strong>${weightDesc.observationCount}</strong></span>
          <span class="weight-meta-pill">Missing: <strong>${weightDesc.missingObservations}</strong></span>
          <span class="weight-meta-pill">Range: <strong>${esc(dateRangeDisplay)}</strong></span>
          <span class="weight-meta-pill">Unit: <strong>${esc(weightDesc.unit)}</strong></span>
        </div>
      `;
    }

    // Descriptive Statistics Sections (2. Central Tendency, 3. Dispersion, 4. Extremes, 5. Weekly Summaries)
    const descContainer = document.getElementById('weight-descriptive-sections');
    if (descContainer) {
      if (weightDesc.observationCount === 0) {
        descContainer.innerHTML = `
          <div class="weight-desc-card">
            <div class="weight-desc-empty">No weight observations in ${esc(weightDesc.windowLabel.toLowerCase())}.</div>
          </div>
        `;
      } else {
        const fmtW = (v, dec = 1) => (typeof v === 'number' && Number.isFinite(v)
          ? `${v.toFixed(dec)} <span class="stat-unit">${esc(weightDesc.unit)}</span>`
          : '<span class="dim-dash">—</span>');
        const fmtSignedW = (v, dec = 1, unitStr = weightDesc.unit) => {
          if (typeof v !== 'number' || !Number.isFinite(v)) return '<span class="dim-dash">—</span>';
          const s = Math.abs(v) < 0.0005 ? 0 : v;
          const sign = s > 0 ? '+' : s < 0 ? '−' : '';
          return `${sign}${Math.abs(s).toFixed(dec)} <span class="stat-unit">${esc(unitStr)}</span>`;
        };

        const smallSampleNote = weightDesc.isSmallSample
          ? `<span class="hac-diagnostic-tag">Small sample (n = ${weightDesc.observationCount})</span>`
          : '';

        const ct = weightDesc.centralTendency;
        const disp = weightDesc.dispersion;
        const ext = weightDesc.extremes;

        const recentWeeks = weightDesc.weeklySummaries.slice(0, 6);
        const olderWeeks = weightDesc.weeklySummaries.slice(6);
        const renderWeekRows = (wks) => wks.map(wk => {
          const chgStr = wk.weeklyChange !== null
            ? fmtSignedW(wk.weeklyChange, 2, 'lb')
            : '<span class="dim-dash">—</span>';
          return `
            <tr>
              <td class="col-date">${esc(fmtDateShort(wk.weekStart))} – ${esc(fmtDateShort(wk.weekEnd))}</td>
              <td>${wk.observationCount}</td>
              <td>${wk.mean.toFixed(1)}</td>
              <td>${wk.median.toFixed(1)}</td>
              <td>${chgStr}</td>
            </tr>
          `;
        }).join('');

        descContainer.innerHTML = `
          <div class="weight-desc-grid">
            <!-- 2. Central Tendency -->
            <div class="weight-desc-card">
              <div class="weight-desc-header">
                <span class="hac-title">CENTRAL TENDENCY</span>
                ${smallSampleNote}
              </div>
              <div class="weight-kv-list">
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Arithmetic Mean</span>
                  <span class="weight-kv-val">${fmtW(ct.mean, 2)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Median (P50)</span>
                  <span class="weight-kv-val">${fmtW(ct.median, 2)}</span>
                </div>
              </div>
            </div>

            <!-- 3. Dispersion -->
            <div class="weight-desc-card">
              <div class="weight-desc-header">
                <span class="hac-title">DISPERSION</span>
                <span class="weight-desc-note">n ≥ 2 for sample metrics</span>
              </div>
              <div class="weight-kv-list">
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Population SD (σ)</span>
                  <span class="weight-kv-val">${fmtW(disp.populationSD, 2)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Sample SD (s)</span>
                  <span class="weight-kv-val">${fmtW(disp.sampleSD, 2)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">IQR (Q3 − Q1)</span>
                  <span class="weight-kv-val">${fmtW(disp.iqr, 2)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">MAD</span>
                  <span class="weight-kv-val">${fmtW(disp.mad, 2)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Coeff. of Variation (CV)</span>
                  <span class="weight-kv-val">${disp.cvPercent !== null ? `${disp.cvPercent.toFixed(2)}%` : '<span class="dim-dash">—</span>'}</span>
                </div>
              </div>
            </div>

            <!-- 4. Extremes & Longitudinal Delta -->
            <div class="weight-desc-card">
              <div class="weight-desc-header">
                <span class="hac-title">EXTREMES &amp; CHANGE</span>
                <span class="weight-desc-note">Scale weight only</span>
              </div>
              <div class="weight-kv-list">
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Minimum (${esc(fmtDateShort(ext.min?.date))})</span>
                  <span class="weight-kv-val">${fmtW(ext.min?.value, 1)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Maximum (${esc(fmtDateShort(ext.max?.date))})</span>
                  <span class="weight-kv-val">${fmtW(ext.max?.value, 1)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">Observed Range</span>
                  <span class="weight-kv-val">${fmtW(ext.range, 1)}</span>
                </div>
                <div class="weight-kv-row">
                  <span class="weight-kv-lbl">First → Latest Change</span>
                  <span class="weight-kv-val">${ext.absoluteChange !== null ? `${fmtSignedW(ext.absoluteChange, 1)} (${ext.percentChange >= 0 ? '+' : '−'}${Math.abs(ext.percentChange).toFixed(2)}%)` : '<span class="dim-dash">—</span>'}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 5. Weekly Summaries -->
          <div class="weight-desc-card weight-weekly-card">
            <div class="weight-desc-header">
              <span class="hac-title">WEEKLY SUMMARIES</span>
              <span class="weight-desc-note"><span>${weightDesc.weeklySummaries.length} week${weightDesc.weeklySummaries.length === 1 ? '' : 's'}</span> <span>Mon–Sun</span></span>
            </div>
            <div class="table-responsive">
              <table class="history-table weight-weekly-table">
                <thead>
                  <tr>
                    <th class="col-date">WEEK</th>
                    <th>OBS</th>
                    <th>MEAN (lb)</th>
                    <th>MEDIAN (lb)</th>
                    <th>Δ VS PRIOR WK</th>
                  </tr>
                </thead>
                <tbody>
                  ${renderWeekRows(recentWeeks)}
                </tbody>
              </table>
            </div>
            ${olderWeeks.length > 0 ? `
              <details class="weight-weekly-more">
                <summary>Show ${olderWeeks.length} earlier week${olderWeeks.length === 1 ? '' : 's'}</summary>
                <div class="table-responsive">
                  <table class="history-table weight-weekly-table">
                    <tbody>
                      ${renderWeekRows(olderWeeks)}
                    </tbody>
                  </table>
                </div>
              </details>
            ` : ''}
          </div>
        `;
      }
    }

    // Weight Trend Conclusion, 14D/30D Rates & Collapsed Regression Details
    const hacCard = document.getElementById('weight-hac-card');
    if (hacCard) {
      if (trend14 !== null || trend30 !== null) {
        const formatSigned = (v) => {
          if (typeof v !== 'number' || isNaN(v)) return '—';
          const s = Math.abs(v) < 0.0001 ? 0 : v;
          const sign = s > 0.001 ? '+' : s < -0.001 ? '−' : '';
          return `${sign}${Math.abs(s).toFixed(2)}`;
        };

        const formatCi = (ci) => {
          if (!ci) return '—';
          return `${formatSigned(ci.lower)} to ${formatSigned(ci.upper)}`;
        };

        const conclusion = summarizeWeightConclusion(trend14, trend30, 'lb');
        const badgeLabelFor = (cls) => {
          if (cls === 'losing') return 'Excludes 0: downward';
          if (cls === 'gaining') return 'Excludes 0: upward';
          if (cls === 'unclear') return 'Includes 0: no clear trend';
          return 'Insufficient data';
        };

        const renderRateCard = (title, windowTag, trendObj, classification) => {
          if (!trendObj) {
            return `
              <div class="hac-horizon-card secondary-horizon">
                <div class="hac-horizon-header">
                  <div class="hac-horizon-title-group">
                    <span class="hac-horizon-badge secondary">${windowTag}</span>
                    <span class="hac-horizon-title">${title}</span>
                  </div>
                  <div class="hac-horizon-slope"><span class="dim-dash">—</span></div>
                </div>
                <div class="hac-rate-meta">Need at least 3 observations in this window.</div>
              </div>
            `;
          }
          const isPrimary = windowTag === '14D';
          const dirClass = classification === 'losing' ? 'is-losing' : (classification === 'gaining' ? 'is-gaining' : 'is-unclear');
          return `
            <div class="hac-horizon-card ${isPrimary ? 'primary-horizon' : 'secondary-horizon'}">
              <div class="hac-horizon-header">
                <div class="hac-horizon-title-group">
                  <span class="hac-horizon-badge ${isPrimary ? '' : 'secondary'}">${windowTag}</span>
                  <span class="hac-horizon-title">${title}</span>
                </div>
                <div class="hac-horizon-slope">${formatSigned(trendObj.ratePerWeek)} <span class="stat-unit">lb/wk</span></div>
              </div>
              <div class="hac-rate-ci-row">
                <span class="hac-ci-label">95% CI</span>
                <span class="hac-ci-val">${formatCi(trendObj.confidenceInterval95)} lb/wk</span>
              </div>
              <div class="hac-rate-status ${dirClass}">${badgeLabelFor(classification)}</div>
            </div>
          `;
        };

        const renderHorizonTechRows = (label, t) => {
          if (!t) return '';
          return `
            <div class="hac-detail-tech-card">
              <div class="hac-detail-tech-title">${esc(label)}</div>
              <div class="hac-horizon-substats">
                <div class="hac-horizon-subitem">
                  <span class="subitem-label">SE</span>
                  <span class="subitem-val">${t.standardErrorPerWeek.toFixed(2)} lb/wk</span>
                </div>
                <div class="hac-horizon-subitem">
                  <span class="subitem-label">n</span>
                  <span class="subitem-val">${t.observationCount}</span>
                </div>
                <div class="hac-horizon-subitem">
                  <span class="subitem-label">L</span>
                  <span class="subitem-val">${t.bandwidth}</span>
                </div>
                <div class="hac-horizon-subitem">
                  <span class="subitem-label">df</span>
                  <span class="subitem-val">${t.degreesOfFreedom}</span>
                </div>
                <div class="hac-horizon-subitem">
                  <span class="subitem-label">t-critical</span>
                  <span class="subitem-val">${t.hac.tCritical.toFixed(3)}</span>
                </div>
                <div class="hac-horizon-subitem">
                  <span class="subitem-label">Residual SD</span>
                  <span class="subitem-val">${typeof t.residualSD === 'number' ? `${t.residualSD.toFixed(2)} lb` : '—'}</span>
                </div>
                <div class="hac-horizon-subitem">
                  <span class="subitem-label">Residual AC(1)</span>
                  <span class="subitem-val">${typeof t.residualAutocorrelation === 'number' ? formatSigned(t.residualAutocorrelation) : '—'}</span>
                </div>
              </div>
            </div>
          `;
        };

        const looSource = trend14 || trend30;
        let sensitivityHtml = '';
        if (looSource?.sensitivity) {
          sensitivityHtml = `
            <div class="hac-sensitivity-panel">
              <div class="hac-sensitivity-header">
                <span class="hac-sensitivity-title">Leave-One-Out Sensitivity</span>
              </div>
              <div class="hac-sens-table-wrap">
                <table class="hac-sens-table">
                  <thead>
                    <tr>
                      <th class="sens-th-horizon">Window</th>
                      <th class="sens-th-num">Full (lb/wk)</th>
                      <th class="sens-th-num">w/o Latest</th>
                      <th class="sens-th-num">LOO Range</th>
                      <th class="sens-th-num">Median</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${trend14?.sensitivity ? `
                    <tr>
                      <td class="sens-td-horizon">14-Day (n=${trend14.observationCount})</td>
                      <td class="sens-td-num">${formatSigned(trend14.sensitivity.fullSlope)}</td>
                      <td class="sens-td-num">${trend14.sensitivity.withoutLatestSlope !== null ? formatSigned(trend14.sensitivity.withoutLatestSlope) : '—'}</td>
                      <td class="sens-td-num">${formatSigned(trend14.sensitivity.minSlope)} to ${formatSigned(trend14.sensitivity.maxSlope)}</td>
                      <td class="sens-td-num">${formatSigned(trend14.sensitivity.medianSlope)}</td>
                    </tr>
                    ` : ''}
                    ${trend30?.sensitivity ? `
                    <tr>
                      <td class="sens-td-horizon">30-Day (n=${trend30.observationCount})</td>
                      <td class="sens-td-num">${formatSigned(trend30.sensitivity.fullSlope)}</td>
                      <td class="sens-td-num">${trend30.sensitivity.withoutLatestSlope !== null ? formatSigned(trend30.sensitivity.withoutLatestSlope) : '—'}</td>
                      <td class="sens-td-num">${formatSigned(trend30.sensitivity.minSlope)} to ${formatSigned(trend30.sensitivity.maxSlope)}</td>
                      <td class="sens-td-num">${formatSigned(trend30.sensitivity.medianSlope)}</td>
                    </tr>
                    ` : ''}
                  </tbody>
                </table>
              </div>
              ${looSource.sensitivity.mostInfluential ? `
                <div class="hac-influential-note">
                  <span class="influential-prefix">Most influential observation (${trend14 ? '14D' : '30D'}):</span>
                  <span>${looSource.sensitivity.mostInfluential.date ? esc(formatDateLongWithWeekday(looSource.sensitivity.mostInfluential.date)) : `obs #${looSource.sensitivity.mostInfluential.index + 1}`} (${looSource.sensitivity.mostInfluential.weight.toFixed(1)} lb) shifts slope to ${formatSigned(looSource.sensitivity.mostInfluential.slope)} lb/wk (Δ ${formatSigned(looSource.sensitivity.mostInfluential.deltaSlope)} lb/wk).</span>
                </div>
              ` : ''}
            </div>
          `;
        }

        const rollingRows = rollingTrends.map(rt => {
          const t = rt.trend;
          const slopeStr = t ? `${formatSigned(t.ratePerWeek)} lb/wk` : '<span class="dim-dash">Unavailable</span>';
          const ciStr = t ? `${formatCi(t.confidenceInterval95)} lb/wk` : '<span class="dim-dash">—</span>';
          const rsdStr = t && typeof t.residualSD === 'number' ? `${t.residualSD.toFixed(2)} lb` : '<span class="dim-dash">—</span>';
          const acStr = t && typeof t.residualAutocorrelation === 'number' ? formatSigned(t.residualAutocorrelation) : '<span class="dim-dash">—</span>';
          return `
            <tr>
              <td class="sens-td-horizon">${esc(rt.label)} (n=${rt.observationCount})</td>
              <td class="sens-td-num">${slopeStr}</td>
              <td class="sens-td-num">${ciStr}</td>
              <td class="sens-td-num">${rsdStr}</td>
              <td class="sens-td-num">${acStr}</td>
            </tr>
          `;
        }).join('');

        hacCard.innerHTML = `
          <div class="weight-conclusion-box">
            <div class="weight-conclusion-label">Trend Conclusion</div>
            <div class="weight-conclusion-headline">${esc(conclusion.headline)}</div>
            <p class="weight-conclusion-summary">${esc(conclusion.summary)}</p>
            <div class="hac-footnote">${esc(conclusion.fluidNote)}</div>
          </div>

          <div class="hac-rates-grid">
            ${renderRateCard('14-Day Weekly Rate', '14D', trend14, conclusion.classification14)}
            ${renderRateCard('30-Day Weekly Rate', '30D', trend30, conclusion.classification30)}
          </div>

          <details class="hac-details-section">
            <summary class="hac-details-toggle">Details</summary>
            <div class="hac-details-body">
              <div class="hac-detail-tech-grid">
                ${renderHorizonTechRows('14-Day Regression Parameters', trend14)}
                ${renderHorizonTechRows('30-Day Regression Parameters', trend30)}
              </div>

              ${sensitivityHtml}

              <div class="hac-sensitivity-panel">
                <div class="hac-sensitivity-header">
                  <span class="hac-sensitivity-title">Rolling Regression Slopes &amp; Residual Diagnostics</span>
                </div>
                <div class="hac-sens-table-wrap">
                  <table class="hac-sens-table">
                    <thead>
                      <tr>
                        <th class="sens-th-horizon">Window</th>
                        <th class="sens-th-num">Slope</th>
                        <th class="sens-th-num">95% CI</th>
                        <th class="sens-th-num">Resid SD</th>
                        <th class="sens-th-num">Resid AC(1)</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${rollingRows}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </details>
        `;
      } else {
        const obsInWindow = getWeightObservations(state.weightHistory, 30, today);
        const fluidFallback = 'Short-term scale changes may include water and glycogen shifts rather than tissue change alone.';
        hacCard.innerHTML = `
          <div class="weight-conclusion-box">
            <div class="weight-conclusion-label">Trend Conclusion</div>
            <div class="weight-conclusion-headline">Not enough recent weight data for a trend conclusion.</div>
            <p class="weight-conclusion-summary">${obsInWindow.length} observation${obsInWindow.length === 1 ? '' : 's'} recorded in the last 30 days. At least 3 observations are required to estimate 14-day and 30-day weekly rates and 95% confidence intervals.</p>
            <div class="hac-footnote">${fluidFallback}</div>
          </div>
        `;
      }
    }

    // ── CALENDAR WEEK ("This week (Mon-Sun)") GRADUATED SEVERITY ──
    const calendarWeekContainer = document.getElementById('calendar-week-container');
    if (calendarWeekContainer) {
      const cwSelector = document.getElementById('calendar-week-selector');
      if (cwSelector && !cwSelector.dataset.bound) {
        cwSelector.dataset.bound = 'true';
        cwSelector.addEventListener('click', (e) => {
          const btn = e.target.closest('.cw-week-pill');
          if (!btn) return;
          const offset = parseInt(btn.getAttribute('data-week-offset'), 10);
          if (!isNaN(offset) && offset !== activeCalendarWeekOffset) {
            activeCalendarWeekOffset = offset;
            UI.renderWeightTab();
          }
        });
      }
      const cwPills = document.querySelectorAll('.cw-week-pill');
      cwPills.forEach(pill => {
        const offset = parseInt(pill.getAttribute('data-week-offset'), 10);
        pill.classList.toggle('active', offset === activeCalendarWeekOffset);
      });

      const currentWeekCtx = getWeekContext(today);
      const viewedWeekDateKey = activeCalendarWeekOffset === 0
        ? today
        : shiftWeekDateKey(currentWeekCtx, activeCalendarWeekOffset);
      const cwResult = evaluateWeeklyAllNutrients({
        intakeHistory: state.intakeHistory,
        todayKey: today,
        viewedWeekDateKey,
        fallbackTargets: state.targets,
        targetModes: state.targetModes,
        config: {
          ...DEFAULT_SEVERITY_CONFIG,
          adaptive: {
            ...DEFAULT_SEVERITY_CONFIG.adaptive,
            enabled: Boolean(state.adaptiveSeverityEnabled)
          }
        }
      });
      const wk = cwResult.weekContext;

      const cwHeading = wk.isPastWeek
        ? `Past week (Mon-Sun): ${formatDateLongWithWeekday(wk.weekStart)} to ${formatDateLongWithWeekday(wk.weekEnd)}`
        : `${WEEKLY_LABELS.THIS_WEEK}: ${formatDateLongWithWeekday(wk.weekStart)} to ${formatDateLongWithWeekday(wk.weekEnd)}`;
      const cwStatusNote = wk.isPastWeek
        ? 'Completed week'
        : `In progress · ${wk.previousDayKeys.length} completed day${wk.previousDayKeys.length === 1 ? '' : 's'} before today`;

      const nutrientCardsHtml = ALL_NUTRIENTS.map(key => {
        const meta = NUTRIENT_META[key];
        const res = cwResult.nutrients[key];

        const renderCompRow = (comp) => {
          if (!comp) return '';
          const colorFlags = resolveWeeklyComponentColorFlags(comp);
          const color = getDeviationColor(comp.violationPct, colorFlags);
          const pctText = formatSignedDeviationPercent(comp.violationPct, 1);
          const rawTitle = comp.statusLabel || '';
          const titleText = rawTitle ? rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1) : '';
          const titleAttr = titleText ? ` title="${escAttr(titleText)}"` : '';
          return `
            <div class="cw-component-row">
              <span class="cw-component-label">${esc(comp.label || '')}</span>
              <span class="cw-component-val" style="color: ${color.oklch}"${titleAttr}>${esc(pctText)}</span>
            </div>
          `;
        };

        let bodyHtml = '';
        if (wk.isPastWeek) {
          bodyHtml = renderCompRow(res.actualWeekly);
        } else {
          bodyHtml = [
            renderCompRow(res.daily),
            renderCompRow(res.wtd),
            res.scenario && res.scenario.actual !== null ? renderCompRow(res.scenario) : ''
          ].join('');
        }

        return `
          <div class="cw-nutrient-group" data-nutrient="${escAttr(key)}">
            <div class="cw-nutrient-header">
              <span class="cw-nutrient-title">${esc(meta.label)}</span>
            </div>
            ${bodyHtml}
          </div>
        `;
      }).join('');

      calendarWeekContainer.innerHTML = `
        <div class="calendar-week-meta">
          <span>${esc(cwHeading)}</span>
          <span>${esc(cwStatusNote)}</span>
        </div>
        <div class="calendar-week-list">
          ${nutrientCardsHtml}
        </div>
      `;
    }

    // ── NUTRITIONAL TREND SUMMARY (HERO LAYOUT — ROLLING WINDOW) ──
    const nutritionHeroContainer = document.getElementById('nutrition-hero-container');
    if (nutritionHeroContainer) {
      const selector = document.getElementById('nutrition-window-selector');
      if (selector && !selector.dataset.bound) {
        selector.dataset.bound = 'true';
        selector.addEventListener('click', (e) => {
          const btn = e.target.closest('.nutrition-window-pill');
          if (!btn) return;
          const days = parseInt(btn.getAttribute('data-days'), 10);
          if (!isNaN(days) && days !== activeNutritionWindowDays) {
            activeNutritionWindowDays = days;
            UI.renderWeightTab();
          }
        });
      }

      const pills = document.querySelectorAll('#nutrition-window-selector .nutrition-window-pill');
      pills.forEach(pill => {
        const days = parseInt(pill.getAttribute('data-days'), 10);
        pill.classList.toggle('active', days === activeNutritionWindowDays);
      });

      const intakeStats = calculateIntakeStats(
        state.intakeHistory,
        activeNutritionWindowDays,
        today,
        state.targets
      );

      const formatNutrient = (key, stat, unit) => {
        const isKcal = key === 'calories';
        const fmt = (v) => (v !== null && typeof v === 'number'
          ? (isKcal ? Math.round(v).toLocaleString() : v.toFixed(1))
          : '<span class="dim-dash">—</span>');

        const meanDisplay = stat.mean !== null
          ? `${fmt(stat.mean)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const sdDisplay = stat.sd !== null
          ? `±${isKcal ? Math.round(stat.sd).toLocaleString() : stat.sd.toFixed(1)}`
          : '<span class="dim-dash">—</span>';

        const medianDisplay = stat.median !== null
          ? `${fmt(stat.median)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const minDisplay = stat.min !== null ? fmt(stat.min) : '—';
        const maxDisplay = stat.max !== null ? fmt(stat.max) : '—';
        const rangeDisplay = (stat.min !== null && stat.max !== null)
          ? `${minDisplay}–${maxDisplay} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const targetDisplay = stat.target !== null
          ? `${fmt(stat.target)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const diffDisplay = stat.difference !== null
          ? `${stat.difference > 0 ? '+' : ''}${fmt(stat.difference)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const pctDiffDisplay = stat.percentDifference !== null
          ? formatPercent(stat.percentDifference, 1, true)
          : '<span class="dim-dash">—</span>';

        return {
          meanDisplay,
          sdDisplay,
          medianDisplay,
          rangeDisplay,
          targetDisplay,
          diffDisplay,
          pctDiffDisplay,
          n: stat.n
        };
      };

      if (!intakeStats || intakeStats.distinctDays === 0) {
        nutritionHeroContainer.innerHTML = `
          <div class="nutrition-hero-card nutrition-empty-card">
            <div class="nutrition-hero-header">
              <span class="nutrition-hero-label">AVERAGE DAILY CALORIES</span>
              <span class="nutrition-days-badge">Last ${activeNutritionWindowDays} days (rolling) · 0 logged days</span>
            </div>
            <div class="nutrition-hero-val"><span class="dim-dash">—</span></div>
            <div class="nutrition-hero-empty-msg">No intake snapshots in this period</div>
            <div class="nutrition-hero-empty-hint">Record a snapshot from the Solver tab.</div>
          </div>
          <div class="nutrition-macro-grid">
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">CARBS</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
              <div class="macro-sub-meta"><span class="dim-dash">—</span></div>
              <div class="macro-sub-pct"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">FAT</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
              <div class="macro-sub-meta"><span class="dim-dash">—</span></div>
              <div class="macro-sub-pct"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">PROTEIN</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
              <div class="macro-sub-meta"><span class="dim-dash">—</span></div>
              <div class="macro-sub-pct"><span class="dim-dash">—</span></div>
            </div>
          </div>
          <div class="nutrition-macro-grid nutrition-micro-grid">
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">DIETARY FIBER</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">SODIUM</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">POTASSIUM</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
            </div>
          </div>
        `;
      } else {
        const cal = formatNutrient('calories', intakeStats.calories, 'kcal');
        const carbs = formatNutrient('carbs', intakeStats.carbs, 'g');
        const fat = formatNutrient('fat', intakeStats.fat, 'g');
        const pro = formatNutrient('protein', intakeStats.protein, 'g');
        const fib = formatNutrient('fiber', intakeStats.fiber, 'g');
        const sod = formatNutrient('sodium', intakeStats.sodium, 'mg');
        const pot = formatNutrient('potassium', intakeStats.potassium, 'mg');

        let targetBadgeHtml = '';
        if (intakeStats.calories.mean !== null && intakeStats.calories.target !== null) {
          const diff = Math.round(intakeStats.calories.difference);
          const targetVal = Math.round(intakeStats.calories.target).toLocaleString();
          const sign = diff > 0 ? '+' : '';
          const diffClass = Math.abs(diff) <= 15 ? 'target-match' : (diff > 0 ? 'target-over' : 'target-under');
          const pctStr = intakeStats.calories.percentDifference !== null
            ? ` (${formatPercent(intakeStats.calories.percentDifference, 1, true)})`
            : '';
          const label = diff === 0
            ? `On Target (${targetVal})`
            : `${sign}${diff} kcal${pctStr} vs target (${targetVal})`;
          targetBadgeHtml = `<span class="target-diff-pill ${diffClass}">${label}</span>`;
        }

        const avgCarbs = intakeStats.carbs.mean;
        const avgFat = intakeStats.fat.mean;
        const avgProtein = intakeStats.protein.mean;

        const carbKcal = avgCarbs !== null ? avgCarbs * 4 : null;
        const fatKcal = avgFat !== null ? avgFat * 9 : null;
        const proteinKcal = avgProtein !== null ? avgProtein * 4 : null;

        const carbsKcalDisplay = carbKcal !== null ? `${Math.round(carbKcal).toLocaleString()} <span class="stat-unit">kcal</span>` : '<span class="dim-dash">—</span>';
        const fatKcalDisplay = fatKcal !== null ? `${Math.round(fatKcal).toLocaleString()} <span class="stat-unit">kcal</span>` : '<span class="dim-dash">—</span>';
        const proteinKcalDisplay = proteinKcal !== null ? `${Math.round(proteinKcal).toLocaleString()} <span class="stat-unit">kcal</span>` : '<span class="dim-dash">—</span>';

        let carbsPctDisplay = '<span class="dim-dash">—</span>';
        let fatPctDisplay = '<span class="dim-dash">—</span>';
        let proteinPctDisplay = '<span class="dim-dash">—</span>';
        let macroBarHtml = '';

        const allMacrosKnown = carbKcal !== null && fatKcal !== null && proteinKcal !== null;
        const anyMacroKnown = carbKcal !== null || fatKcal !== null || proteinKcal !== null;

        if (allMacrosKnown) {
          const totalMacroKcal = carbKcal + fatKcal + proteinKcal;
          if (totalMacroKcal > 0) {
            const carbPct = (carbKcal / totalMacroKcal) * 100;
            const fatPct = (fatKcal / totalMacroKcal) * 100;
            const proPct = (proteinKcal / totalMacroKcal) * 100;

            carbsPctDisplay = formatPercent(carbPct, 1, false);
            fatPctDisplay = formatPercent(fatPct, 1, false);
            proteinPctDisplay = formatPercent(proPct, 1, false);

            macroBarHtml = `
              <div class="macro-split-bar" role="progressbar" aria-label="Macro distribution" title="Carbs ${formatPercent(carbPct, 1, false)}, Fat ${formatPercent(fatPct, 1, false)}, Protein ${formatPercent(proPct, 1, false)}">
                <div class="macro-bar-seg seg-carbs" style="width: ${carbPct}%;"></div>
                <div class="macro-bar-seg seg-fat" style="width: ${fatPct}%;"></div>
                <div class="macro-bar-seg seg-protein" style="width: ${proPct}%;"></div>
              </div>
            `;
          }
        } else if (anyMacroKnown) {
          macroBarHtml = `
            <div class="macro-split-incomplete">Macro distribution incomplete (missing nutrient observations)</div>
          `;
        }

        const calSdBadgeHtml = intakeStats.calories.sd !== null
          ? `<span class="stat-sd-tag">SD ${cal.sdDisplay}</span>`
          : '';

        let energyHeuristicHtml = '';
        if (intakeStats.calories.mean !== null && intakeStats.calories.target !== null) {
          const deltaE = intakeStats.calories.difference;
          const deltaWEnergy = (7 * deltaE) / 3500;
          const signW = deltaWEnergy > 0.001 ? '+' : deltaWEnergy < -0.001 ? '−' : '';
          energyHeuristicHtml = `
            <div class="nutrition-energy-heuristic">
              <span class="heuristic-tag">Rough energy-balance heuristic:</span>
              <span class="heuristic-val">${signW}${Math.abs(deltaWEnergy).toFixed(2)} lb/week</span>
              <span class="heuristic-note">(theoretical 3,500 kcal/lb equivalence; not an estimate of actual tissue gain)</span>
            </div>
          `;
        }

        nutritionHeroContainer.innerHTML = `
          <!-- HERO CALORIES CARD -->
          <div class="nutrition-hero-card">
            <div class="nutrition-hero-header">
              <span class="nutrition-hero-label">AVERAGE DAILY CALORIES</span>
              <span class="nutrition-days-badge">Last ${activeNutritionWindowDays} days (rolling) · ${intakeStats.distinctDays} logged day${intakeStats.distinctDays === 1 ? '' : 's'}</span>
            </div>
            <div class="nutrition-hero-primary-row">
              <div class="nutrition-hero-val-wrap">
                <div class="nutrition-hero-val">${cal.meanDisplay} <span class="hero-unit">/day</span></div>
                ${calSdBadgeHtml}
              </div>
              ${targetBadgeHtml}
            </div>

            <div class="nutrition-hero-substats">
              <div class="hero-substat">
                <span class="substat-label">MEDIAN</span>
                <span class="substat-val">${cal.medianDisplay}</span>
              </div>
              <div class="hero-substat">
                <span class="substat-label">MIN – MAX</span>
                <span class="substat-val">${cal.rangeDisplay}</span>
              </div>
              <div class="hero-substat">
                <span class="substat-label">AVG % DIFF</span>
                <span class="substat-val">${cal.pctDiffDisplay}</span>
              </div>
              <div class="hero-substat">
                <span class="substat-label">OBS</span>
                <span class="substat-val">n = ${cal.n}</span>
              </div>
            </div>

            ${macroBarHtml}
            ${energyHeuristicHtml}
          </div>

          <!-- 3 MACRO CARDS UNDER HERO (CARBS, FAT, PROTEIN) -->
          <div class="nutrition-macro-grid">
            <!-- 1. CARBS -->
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">CARBS</span>
                <span class="macro-sd-tag">${carbs.sdDisplay}</span>
              </div>
              <div class="stat-value">${carbs.meanDisplay}</div>
              <div class="macro-sub-meta">${carbsKcalDisplay}</div>
              <div class="macro-sub-pct">${carbsPctDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${carbs.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${carbs.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">% DIFF</span>
                  <span class="substat-val">${carbs.pctDiffDisplay}</span>
                </div>
              </div>
            </div>

            <!-- 2. FAT -->
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">FAT</span>
                <span class="macro-sd-tag">${fat.sdDisplay}</span>
              </div>
              <div class="stat-value">${fat.meanDisplay}</div>
              <div class="macro-sub-meta">${fatKcalDisplay}</div>
              <div class="macro-sub-pct">${fatPctDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${fat.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${fat.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">% DIFF</span>
                  <span class="substat-val">${fat.pctDiffDisplay}</span>
                </div>
              </div>
            </div>

            <!-- 3. PROTEIN -->
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">PROTEIN</span>
                <span class="macro-sd-tag">${pro.sdDisplay}</span>
              </div>
              <div class="stat-value">${pro.meanDisplay}</div>
              <div class="macro-sub-meta">${proteinKcalDisplay}</div>
              <div class="macro-sub-pct">${proteinPctDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${pro.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${pro.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">% DIFF</span>
                  <span class="substat-val">${pro.pctDiffDisplay}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 3 MICRONUTRIENT CARDS (FIBER, SODIUM, POTASSIUM) -->
          <div class="nutrition-macro-grid nutrition-micro-grid">
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">DIETARY FIBER</span>
                <span class="macro-sd-tag">${fib.sdDisplay}</span>
              </div>
              <div class="stat-value">${fib.meanDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${fib.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${fib.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">OBS</span>
                  <span class="substat-val">n = ${fib.n}</span>
                </div>
              </div>
            </div>

            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">SODIUM</span>
                <span class="macro-sd-tag">${sod.sdDisplay}</span>
              </div>
              <div class="stat-value">${sod.meanDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${sod.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${sod.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">OBS</span>
                  <span class="substat-val">n = ${sod.n}</span>
                </div>
              </div>
            </div>

            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">POTASSIUM</span>
                <span class="macro-sd-tag">${pot.sdDisplay}</span>
              </div>
              <div class="stat-value">${pot.meanDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${pot.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${pot.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">OBS</span>
                  <span class="substat-val">n = ${pot.n}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- COMPACT LONGITUDINAL STATISTICAL BREAKDOWN TABLE -->
          <div class="card nutrition-breakdown-card">
            <div class="nutrition-breakdown-header">
              <span class="nutrition-breakdown-title">STATISTICAL BREAKDOWN</span>
              <span class="history-count-badge">Last ${activeNutritionWindowDays} days (rolling) · ${intakeStats.distinctDays} logged day${intakeStats.distinctDays === 1 ? '' : 's'}</span>
            </div>
            <div class="table-responsive">
              <table class="history-table nutrition-table">
                <thead>
                  <tr>
                    <th class="col-metric">METRIC</th>
                    <th class="col-mean">MEAN</th>
                    <th class="col-sd">SD (±)</th>
                    <th class="col-median">MEDIAN</th>
                    <th class="col-range">MIN – MAX</th>
                    <th class="col-target">TARGET</th>
                    <th class="col-diff">% DIFF</th>
                    <th class="col-n">N</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td class="col-metric">CALORIES</td>
                    <td class="col-mean">${cal.meanDisplay}</td>
                    <td class="col-sd">${cal.sdDisplay}</td>
                    <td class="col-median">${cal.medianDisplay}</td>
                    <td class="col-range">${cal.rangeDisplay}</td>
                    <td class="col-target">${cal.targetDisplay}</td>
                    <td class="col-diff">${cal.pctDiffDisplay}</td>
                    <td class="col-n">${cal.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">CARBS</td>
                    <td class="col-mean">${carbs.meanDisplay}</td>
                    <td class="col-sd">${carbs.sdDisplay}</td>
                    <td class="col-median">${carbs.medianDisplay}</td>
                    <td class="col-range">${carbs.rangeDisplay}</td>
                    <td class="col-target">${carbs.targetDisplay}</td>
                    <td class="col-diff">${carbs.pctDiffDisplay}</td>
                    <td class="col-n">${carbs.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">FAT</td>
                    <td class="col-mean">${fat.meanDisplay}</td>
                    <td class="col-sd">${fat.sdDisplay}</td>
                    <td class="col-median">${fat.medianDisplay}</td>
                    <td class="col-range">${fat.rangeDisplay}</td>
                    <td class="col-target">${fat.targetDisplay}</td>
                    <td class="col-diff">${fat.pctDiffDisplay}</td>
                    <td class="col-n">${fat.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">PROTEIN</td>
                    <td class="col-mean">${pro.meanDisplay}</td>
                    <td class="col-sd">${pro.sdDisplay}</td>
                    <td class="col-median">${pro.medianDisplay}</td>
                    <td class="col-range">${pro.rangeDisplay}</td>
                    <td class="col-target">${pro.targetDisplay}</td>
                    <td class="col-diff">${pro.pctDiffDisplay}</td>
                    <td class="col-n">${pro.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">FIBER</td>
                    <td class="col-mean">${fib.meanDisplay}</td>
                    <td class="col-sd">${fib.sdDisplay}</td>
                    <td class="col-median">${fib.medianDisplay}</td>
                    <td class="col-range">${fib.rangeDisplay}</td>
                    <td class="col-target">${fib.targetDisplay}</td>
                    <td class="col-diff">${fib.pctDiffDisplay}</td>
                    <td class="col-n">${fib.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">SODIUM</td>
                    <td class="col-mean">${sod.meanDisplay}</td>
                    <td class="col-sd">${sod.sdDisplay}</td>
                    <td class="col-median">${sod.medianDisplay}</td>
                    <td class="col-range">${sod.rangeDisplay}</td>
                    <td class="col-target">${sod.targetDisplay}</td>
                    <td class="col-diff">${sod.pctDiffDisplay}</td>
                    <td class="col-n">${sod.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">POTASSIUM</td>
                    <td class="col-mean">${pot.meanDisplay}</td>
                    <td class="col-sd">${pot.sdDisplay}</td>
                    <td class="col-median">${pot.medianDisplay}</td>
                    <td class="col-range">${pot.rangeDisplay}</td>
                    <td class="col-target">${pot.targetDisplay}</td>
                    <td class="col-diff">${pot.pctDiffDisplay}</td>
                    <td class="col-n">${pot.n}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        `;
      }
    }

    // Longitudinal History Table (Outer Join)
    const rows = getCombinedHistoryRows(state.weightHistory, state.intakeHistory);
    const countBadge = document.getElementById('history-count-badge');
    if (countBadge) {
      countBadge.textContent = `${rows.length} ${rows.length === 1 ? 'day' : 'days'}`;
    }

    const tableContainer = document.getElementById('history-table-container');
    if (tableContainer) {
      if (rows.length === 0) {
        tableContainer.innerHTML = '<div class="history-empty">No historical weight or intake records logged yet.</div>';
      } else {
        const tableRows = rows.map(r => {
          const wStr = r.hasWeight ? `${r.weight.toFixed(1)}` : '<span class="dim-dash">—</span>';
          const calStr = r.hasIntake ? (typeof r.calories === 'number' ? `${Math.round(r.calories)}` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const proStr = r.hasIntake ? (typeof r.protein === 'number' ? `${r.protein.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const carbStr = r.hasIntake ? (typeof r.carbs === 'number' ? `${r.carbs.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const fatStr = r.hasIntake ? (typeof r.fat === 'number' ? `${r.fat.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const fibStr = r.hasIntake ? (typeof r.fiber === 'number' ? `${r.fiberUnknown ? '≥' : ''}${r.fiber.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const naStr = r.hasIntake ? (typeof r.sodium === 'number' ? `${r.sodiumUnknown ? '≥' : ''}${formatCleanNutrient(r.sodium, { decimals: 1 })}mg` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const kStr = r.hasIntake ? (typeof r.potassium === 'number' ? `${r.potassiumUnknown ? '≥' : ''}${formatCleanNutrient(r.potassium, { decimals: 1 })}mg` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';

          const displayDate = formatDateLongWithWeekday(r.date);
          const lateTag = r.isLate
            ? ` <span class="late-snapshot-badge" title="Recorded late${r.recordedAt ? ` (${escAttr(formatDateTimeLong12h(r.recordedAt))})` : ''}">LATE</span>`
            : '';

          return `
            <tr>
              <td class="col-date">${esc(displayDate)}${lateTag}</td>
              <td class="col-weight">${wStr}</td>
              <td class="col-kcal">${calStr}</td>
              <td class="col-protein">${proStr}</td>
              <td class="col-carbs">${carbStr}</td>
              <td class="col-fat">${fatStr}</td>
              <td class="col-fiber">${fibStr}</td>
              <td class="col-sodium">${naStr}</td>
              <td class="col-potassium">${kStr}</td>
            </tr>
          `;
        }).join('');

        let reportHtml = '';
        const hasIntakeData = state.intakeHistory && Object.keys(state.intakeHistory).length > 0;
        if (hasIntakeData) {
          const report = state.backfillReport || recalculateIntakeHistory(
            state.intakeHistory,
            state.ingredients,
            { customFoods: state.customFoods }
          );
          if (report && report.unavailableCount > 0) {
            const reasonLabel = (reason) => {
              switch (reason) {
                case 'ingredient_not_found': return 'ingredient not in database';
                case 'custom_food_without_source_data': return 'custom food without source data';
                case 'missing_custom_food_data': return 'custom food missing nutrient values';
                case 'missing_ingredient_data': return 'ingredient missing nutrient values';
                case 'no_item_breakdown': return 'legacy totals-only snapshot';
                default: return 'nutritional data unavailable';
              }
            };
            const listItems = report.unavailableRecords.map(rec => {
              const dDisp = formatDateLongWithWeekday(rec.date);
              const missingStr = (rec.missingNutrients || []).join(', ');
              const itemDesc = Array.isArray(rec.items) && rec.items.length > 0
                ? rec.items.map(it => `${esc(it.ingredientName)} (${reasonLabel(it.reason)}: ${(it.missingNutrients || []).join(', ')})`).join('; ')
                : reasonLabel(rec.reason);
              return `<li><strong>${esc(dDisp)}</strong> [${esc(missingStr)}]: ${itemDesc}</li>`;
            }).join('');
            reportHtml = `
              <details class="history-backfill-report">
                <summary class="history-backfill-summary">${report.unavailableCount} of ${report.processedCount} logged ${report.processedCount === 1 ? 'day has' : 'days have'} unavailable fiber, sodium, or potassium data</summary>
                <ul class="history-backfill-list">${listItems}</ul>
              </details>
            `;
          }
        }

        tableContainer.innerHTML = `
          <div class="table-responsive">
            <table class="history-table">
              <thead>
                <tr>
                  <th class="col-date">DATE</th>
                  <th class="col-weight">WEIGHT (lb)</th>
                  <th class="col-kcal">KCAL</th>
                  <th class="col-protein">PROTEIN</th>
                  <th class="col-carbs">CARBS</th>
                  <th class="col-fat">FAT</th>
                  <th class="col-fiber">FIBER</th>
                  <th class="col-sodium">SODIUM</th>
                  <th class="col-potassium">POTASSIUM</th>
                </tr>
              </thead>
              <tbody>
                ${tableRows}
              </tbody>
            </table>
          </div>
          ${reportHtml}
        `;
      }
    }
  },
  // ── Snapshot feedback helpers ──


  /**
   * Shows a transient inline hint beneath a button.
   * type: 'error' | 'warn'
   */
  _showSnapshotHint(anchorBtn, message, type = 'warn') {
    // Remove existing hint
    const existing = anchorBtn.parentElement?.querySelector('.snapshot-inline-hint');
    if (existing) existing.remove();

    const hint = document.createElement('div');
    hint.className = `snapshot-inline-hint snapshot-inline-hint--${type}`;
    hint.textContent = message;
    anchorBtn.insertAdjacentElement('afterend', hint);

    setTimeout(() => hint.remove(), 3000);
  },

  hideResults() {
    const section = document.getElementById('results-section');
    if (section) section.classList.remove('visible');
    const uneatenAllBtn = document.getElementById('uneaten-all-btn');
    if (uneatenAllBtn) uneatenAllBtn.disabled = true;
    const cardsEl = document.getElementById('meal-result-cards');
    if (cardsEl) cardsEl.innerHTML = '';
    const unassignedEl = document.getElementById('unassigned-custom-cards');
    if (unassignedEl) unassignedEl.innerHTML = '';
    const dailySummaryEl = document.getElementById('daily-summary');
    if (dailySummaryEl) dailySummaryEl.innerHTML = '';
    const approxNotice = document.getElementById('approx-notice');
    if (approxNotice) approxNotice.classList.add('hidden');
    const solveStatusLine = document.getElementById('solve-status-line');
    if (solveStatusLine) {
      solveStatusLine.classList.add('hidden');
      solveStatusLine.textContent = '';
    }
    const microDataNotice = document.getElementById('micro-data-notice');
    if (microDataNotice) {
      microDataNotice.classList.add('hidden');
      microDataNotice.textContent = '';
    }
    const infeasibleNotice = document.getElementById('custom-food-infeasible-notice');
    if (infeasibleNotice) {
      infeasibleNotice.classList.add('hidden');
      infeasibleNotice.innerHTML = '';
    }
    const debugContainer = document.getElementById('solver-debug-container');
    if (debugContainer) debugContainer.innerHTML = '';
    const consumptionContainer = document.getElementById('consumption-container');
    if (consumptionContainer) {
      consumptionContainer.classList.add('hidden');
      consumptionContainer.innerHTML = '';
    }
    UI.renderStatsForNerds();
  },

  showErrors(errors) {
    const container = document.getElementById('error-list');
    if (!container) return;
    container.innerHTML = errors.map(e => `<li>${esc(e)}</li>`).join('');
    const errorSection = document.getElementById('error-section');
    if (errorSection) {
      errorSection.classList.remove('hidden');
      errorSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  },

  clearErrors() {
    const container = document.getElementById('error-list');
    if (container) container.innerHTML = '';
    const errorSection = document.getElementById('error-section');
    if (errorSection) errorSection.classList.add('hidden');
  },

  recommendationCache: null,
  recommendationDebugLog: null,
  _analysisRunning: false,

  async runRecommendationAnalysis() {
    if (UI._analysisRunning) return;
    UI._analysisRunning = true;

    const statusBadge = document.getElementById('recommend-status-badge');
    const analyzeBtn = document.getElementById('analyze-recommend-btn');
    if (statusBadge) statusBadge.textContent = 'ANALYZING...';
    if (analyzeBtn) analyzeBtn.disabled = true;

    const logLines = [];
    const t0 = performance.now();

    try {
      const outcome = await getRecommendationsAsync(state, {
        limit: 10,
        groceryLimit: 5,
        onProgress(done, total) {
          if (statusBadge) statusBadge.textContent = `${done}/${total}`;
        }
      });

      const elapsed = (performance.now() - t0).toFixed(1);

      logLines.push(`══════════════════════════════════════════════════════════════`);
      logLines.push(` RECOMMENDATION OPTIMIZATION CASCADE AUDIT TRAIL              `);
      logLines.push(`══════════════════════════════════════════════════════════════\n`);
      logLines.push(`[1] BASELINE STATE & OPTIMIZATION CONTEXT:`);
      logLines.push(`    State Fingerprint: ${outcome.stateFingerprint}`);
      logLines.push(`    Baseline Feasibility: ${outcome.baselineSummary.feasible ? 'FEASIBLE' : 'INFEASIBLE'}`);
      logLines.push(`    Baseline Certification: ${outcome.baselineSummary.certification || 'UNKNOWN'}${outcome.baselineSummary.isProvenOptimal === false ? ' (not proven optimal)' : ''}`);
      logLines.push(`    Baseline Objective (J_B): ${outcome.baselineSummary.objective?.toFixed(6) ?? 'N/A'}`);
      if (outcome.baselineSummary.objectiveInterval && outcome.baselineSummary.objectiveInterval.valid && !outcome.baselineSummary.objectiveInterval.exact) {
        logLines.push(`    Baseline Objective Interval: [${outcome.baselineSummary.objectiveInterval.lower.toFixed(6)}, ${outcome.baselineSummary.objectiveInterval.upper.toFixed(6)}]`);
      }
      if (outcome.baselineSummary.totals) {
        const t = outcome.baselineSummary.totals;
        const tgts = state.targets || { calories: 2000, protein: 150, carbs: 200, fat: 60 };
        logLines.push(`    Current Totals:  kcal=${Math.round(t.calories || 0)} | P=${(t.protein || 0).toFixed(1)}g | C=${(t.carbs || 0).toFixed(1)}g | F=${(t.fat || 0).toFixed(1)}g`);
        logLines.push(`    Target Totals:   kcal=${tgts.calories} | P=${tgts.protein}g | C=${tgts.carbs}g | F=${tgts.fat}g`);
      }
      if (outcome.baselineSummary.deviations) {
        const d = outcome.baselineSummary.deviations;
        logLines.push(`    Macro Deviations: kcal=${d.calories?.absolute?.toFixed(1)} | P=${d.protein?.absolute?.toFixed(1)}g | C=${d.carbs?.absolute?.toFixed(1)}g | F=${d.fat?.absolute?.toFixed(1)}g`);
      }

      logLines.push(`\n[2] PIPELINE EXECUTION SUMMARY:`);
      logLines.push(`    Stage 1 Candidates Generated: ${outcome.auditTrail?.stage1Candidates ?? outcome.candidatesEvaluated ?? '0'}`);
      logLines.push(`    Stage 2 Continuous LP Evaluated: ${outcome.auditTrail?.stage2LPEvaluated ?? '0'}`);
      logLines.push(`    Stage 2 Provably Pruned (ΔJ_max < ε): ${outcome.auditTrail?.stage2BoundPruned ?? '0'}`);
      logLines.push(`    Stage 3 Exact MILP Solves: ${outcome.auditTrail?.stage3ExactSolved ?? '0'}`);
      logLines.push(`    Plan Adjustments Found: ${outcome.planAdjustments?.length ?? 0}`);
      logLines.push(`    Ranking Certainty: ${outcome.auditTrail?.rankingCertainty || 'unknown'}${outcome.auditTrail?.unresolvedComparisonsCount ? ` (${outcome.auditTrail.unresolvedComparisonsCount} unresolved)` : ''}`);
      if (outcome.auditTrail?.timedOutCandidatesCount || outcome.auditTrail?.unusableCandidatesCount) {
        logLines.push(`    Non-Optimal/Unusable Solves: ${outcome.auditTrail.timedOutCandidatesCount || 0} timed out, ${outcome.auditTrail.unusableCandidatesCount || 0} unusable`);
      }
      logLines.push(`    Grocery Stocking Items: ${outcome.groceryRecommendations?.length ?? 0}`);
      logLines.push(`    Cascade Execution Time: ${elapsed} ms`);

      logLines.push(`\n[3] GROCERY STOCKING RECOMMENDATIONS (Future Flexibility & Store Shopping):`);
      if (outcome.groceryRecommendations && outcome.groceryRecommendations.length > 0) {
        const logNormalized = normalizeGroceryRelativeScores(outcome.groceryRecommendations);
        logNormalized.forEach(({ item: g, relativeFit }, i) => {
          const fitText = formatRelativeFit(relativeFit);
          logLines.push(`    #${i + 1} [${g.roleLabel || g.role}] ${g.ingredientName} (Relative fit: ${fitText}, Raw: ${g.score ?? '-'}, ${g.urgencyLabel})`);
          logLines.push(`        Metrics: Marginal=${g.metrics?.marginalValue ?? '-'} (${g.metrics?.marginalSource || 'heur'}${g.marginalStatus ? `, status=${g.marginalStatus}` : ''}) | Complement=${g.metrics?.complementarity ?? '-'} | Redundancy=${g.metrics?.macroRedundancy ?? g.metrics?.redundancy ?? '-'}`);
          if (g.uncertaintyNote) {
            logLines.push(`        Uncertainty: ${g.uncertaintyNote}`);
          }
          if (g.reasons?.length > 0) {
            logLines.push(`        Reasons: ${g.reasons.join('; ')}`);
          }
        });
      } else {
        logLines.push(`    (No grocery recommendations generated)`);
      }

      logLines.push(`\n[4] PLAN ADJUSTMENTS (Today's Active Plan Counterfactuals):`);
      if (outcome.planAdjustments && outcome.planAdjustments.length > 0) {
        outcome.planAdjustments.forEach((r, i) => {
          const rankTag = r.isUnresolved ? `~#${i + 1} (UNRESOLVED)` : `#${i + 1}`;
          logLines.push(`    ${rankTag} [${r.type}] ${r.label}`);
          if (r.isUnresolved) {
            const obsStr = typeof r.observedDeltaJ === 'number' ? `${r.observedDeltaJ >= 0 ? '+' : ''}${r.observedDeltaJ.toFixed(6)}` : 'unavailable';
            logLines.push(`        Observed ΔJ = ${obsStr} (UNRESOLVED — optimality not proven; cert=${r.certification || 'UNKNOWN'})`);
          } else {
            const djText = typeof r.objectiveImprovement === 'number' ? `+${r.objectiveImprovement.toFixed(6)}` : 'unavailable';
            logLines.push(`        Raw ΔJ = ${djText} | Visual Score: ${Math.round(r.normalizedScore * 100)}% (tanh mapped)${r.isProvenOptimal === false ? ` | cert=${r.certification || 'UNKNOWN'}` : ''}`);
          }
          if (r.objectiveInterval && typeof r.objectiveInterval.upper === 'number') {
            const intText = r.objectiveInterval.valid && typeof r.objectiveInterval.lower === 'number'
              ? `[${r.objectiveInterval.lower.toFixed(6)}, ${r.objectiveInterval.upper.toFixed(6)}]`
              : `[bound unavailable, ${r.objectiveInterval.upper.toFixed(6)}]`;
            logLines.push(`        Objective Interval: ${intText} | Comparison: ${r.comparisonStatus || 'unknown'} | Ranking: ${r.rankingCertainty || 'unknown'}`);
          }
          if (typeof r.lowerBound === 'number') {
            if (typeof r.integralityGapAbs === 'number') {
              const gapPct = formatPercent((r.integralityGapRel || 0) * 100, 2, false);
              const gapLbl = r.integralityGapIsUpperBound ? 'Gap vs LP (upper bound incl. MIP gap)' : 'Integrality Gap';
              logLines.push(`        LP Bound (J_LP*): ${r.lowerBound.toFixed(6)} | ${gapLbl}: ${r.integralityGapAbs.toFixed(6)} (${gapPct})`);
            } else {
              logLines.push(`        LP Bound (J_LP*): ${r.lowerBound.toFixed(6)} | Integrality Gap: unavailable`);
            }
          }
          if (r.uncertaintyNote) {
            logLines.push(`        Uncertainty: ${r.uncertaintyNote}`);
          }
          logLines.push(`        Macro Deltas: ΔCal=${(r.calorieImprovement || 0).toFixed(1)} kcal, ΔP=${(r.proteinImprovement || 0).toFixed(1)}g, ΔC=${(r.carbImprovement || 0).toFixed(1)}g, ΔF=${(r.fatImprovement || 0).toFixed(1)}g`);
          logLines.push(`        Ingredient Used: ${r.ingredientUsed} | Meals Improved: ${r.mealsImproved}`);
        });
      } else {
        logLines.push(`    (No eligible plan adjustments found for today's solve)`);
      }

      logLines.push(`\n[5] DECISION EXPLANATIONS:`);
      logLines.push(`    WHY DID THE TOP PLAN ADJUSTMENT WIN?`);
      logLines.push(`      ${outcome.auditTrail?.winnerExplanation || 'No winning recommendation.'}`);

      logLines.push(`\n    WHY WERE THE ALTERNATIVES REJECTED / RANKED LOWER?`);
      if (outcome.auditTrail?.rejections && outcome.auditTrail.rejections.length > 0) {
        outcome.auditTrail.rejections.forEach(rej => {
          logLines.push(`      • [${rej.type}] ${rej.label}`);
          logLines.push(`        Stage: ${rej.stage} | Code: ${rej.reasonCode}`);
          logLines.push(`        Details: ${rej.reasonDetails}`);
        });
      } else {
        logLines.push(`      (No alternatives to reject)`);
      }

      UI.recommendationCache = outcome;
      UI.recommendationDebugLog = logLines.join('\n');

      if (statusBadge) statusBadge.textContent = 'Ready';
      UI.renderRecommendationsTab();
    } catch (err) {
      if (statusBadge) statusBadge.textContent = 'ERROR';
      console.error('Recommendation analysis failed:', err);
    } finally {
      UI._analysisRunning = false;
      if (analyzeBtn) analyzeBtn.disabled = false;
    }
  },

  renderRecommendationsTab() {
    const container = document.getElementById('recommendation-cards-container');
    const countBadge = document.getElementById('recommend-count-badge');
    const statusBadge = document.getElementById('recommend-status-badge');
    if (!container) return;

    const cache = UI.recommendationCache;
    const currentFp = generateStateFingerprint(state);

    if (!cache) {
      if (countBadge) countBadge.textContent = '0 actions';
      container.innerHTML = `
        <div class="recommend-empty-state">
          <div class="recommend-empty-title">No Analysis Run</div>
          <div class="recommend-empty-desc">Click "ANALYZE OPPORTUNITIES" above to evaluate grocery stocking staples and plan adjustments.</div>
        </div>
      `;
      return;
    }

    const isStale = cache.stateFingerprint !== currentFp;
    if (statusBadge) {
      if (isStale) {
        statusBadge.textContent = 'STALE';
        statusBadge.style.color = '';
      } else {
        statusBadge.textContent = 'Ready';
        statusBadge.style.color = '';
      }
    }

    const planRecs = cache.planAdjustments || cache.recommendations || [];
    const groceryRecs = cache.groceryRecommendations || [];

    if (countBadge) {
      countBadge.textContent = `${groceryRecs.length} grocery • ${planRecs.length} plan`;
    }

    let staleHtml = '';
    if (isStale) {
      staleHtml = `
        <div class="recommend-stale-banner">
          <span>Inputs changed since this analysis. Results may be outdated.</span>
          <button type="button" class="btn btn-sm" id="reanalyze-btn">Re-analyze</button>
        </div>
      `;
    }

    // ── 1. Grocery Recommendations HTML (Compact, Monochrome, Relative Fit) ──
    let groceryHtml = '';
    if (groceryRecs.length > 0) {
      // Normalize against the complete eligible list before any display limit/truncation
      const normalizedGrocery = normalizeGroceryRelativeScores(groceryRecs);

      const groceryCardsHtml = normalizedGrocery.map(({ item: g, rawScore, relativeFit }, idx) => {
        const avail = g.availability || null;
        const isPool = g.isPoolItem === true || avail === 'candidate';
        const needsRestock = avail === 'out' || avail === 'limited' || avail === 'low';
        const isInStock = avail === 'normal';

        // Solver-verified picks say what they do; the older utility score shows relative fit.
        const verified = typeof g.servingsUsed === 'number';
        const dropPct = verified && g.errorBefore > 0 ? Math.round((g.drop / g.errorBefore) * 100) : null;
        const fitLabel = verified ? (dropPct === null ? '✓' : `−${dropPct}%`) : formatRelativeFit(relativeFit);
        const fitCaption = verified ? (dropPct === null ? 'Fixes plan' : 'Less error') : 'Relative fit';
        const fitTitle = verified
          ? 'How much today’s error score drops with this food'
          : (relativeFit !== null && rawScore !== null
            ? `Relative fit to top option (${rawScore} raw utility)`
            : 'Relative fit unavailable');

        let primaryReason = verified ? g.payoff : formatGroceryPrimaryReason(g);
        if (verified) {
          const amount = formatServingNumber(g.servingsUsed, 1);
          const grams = g.quantityMode === QUANTITY_MODES.DISCRETE ? '' : ` (${formatQuantity(g.quantityUsed)} ${g.unit})`;
          primaryReason += ` You’d eat ${amount} serving${amount === '1' ? '' : 's'}${grams}.`;
          if (g.mostEaten !== null && g.servingsUsed > g.mostEaten * 1.5) {
            primaryReason += ` Your most in one day so far is ${formatServingNumber(g.mostEaten, 1)}.`;
          }
        }
        const stockLabel = formatGroceryAvailabilityLabel(g);
        const roleText = g.roleLabel || g.role || '';

        const solverMeta = formatGroceryCardSolverMeta(g);
        const isSeparated = Boolean(
          g.marginalStatus === 'improves' &&
          g.comparisonStatus === 'separated' &&
          g.certification &&
          g.certification !== 'PROVEN_OPTIMAL'
        );
        const certClass = solverMeta.isUnconfirmed
          ? 'cert-unconfirmed'
          : (isSeparated ? 'cert-separated' : 'cert-proven');
        const solverIndicatorHtml = solverMeta.badgeLabel
          ? `<span class="grocery-cert-indicator ${certClass}"${solverMeta.uncertaintyNote ? ` title="${escAttr(solverMeta.uncertaintyNote)}"` : ''}>${esc(solverMeta.badgeLabel)}</span>`
          : '';

        const servingLabel = resolveFoodQuantityMode(g, state.ingredients) === QUANTITY_MODES.DISCRETE
          ? '1 serving'
          : `${g.servingSize || 100} ${esc(g.unit || 'g')}`;

        const metaParts = [];
        if (roleText) metaParts.push(`<span class="grocery-meta-text">${esc(roleText)}</span>`);
        if (stockLabel) metaParts.push(`<span class="grocery-meta-text">${esc(stockLabel)}</span>`);
        const metaLineHtml = metaParts.join('<span class="grocery-meta-sep" aria-hidden="true">·</span>');

        const rawReasons = Array.isArray(g.reasons) ? g.reasons.filter(r => typeof r === 'string' && r.trim() !== '') : [];
        const detailsReasonsHtml = rawReasons.length > 0
          ? `<ul class="grocery-details-reasons">${rawReasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`
          : '';

        const detailMetrics = [esc(solverMeta.marginalPillText)];
        if (typeof g.metrics?.complementarity === 'number' && Number.isFinite(g.metrics.complementarity)) {
          detailMetrics.push(`Complement: ${g.metrics.complementarity.toFixed(2)}`);
        }
        const redundancyVal = g.metrics?.macroRedundancy ?? g.metrics?.redundancy;
        if (typeof redundancyVal === 'number' && Number.isFinite(redundancyVal)) {
          detailMetrics.push(`Redundancy: ${redundancyVal.toFixed(2)}`);
        }
        if (verified) {
          detailMetrics.length = 0;
          if (g.errorBefore !== null) detailMetrics.push(`Error ${g.errorBefore.toFixed(3)} → ${g.errorAfter.toFixed(3)}`);
          detailMetrics.push(esc(g.certification || 'UNKNOWN'));
        } else if (rawScore !== null) {
          detailMetrics.push(`Raw: ${rawScore}`);
        }

        const uncertaintyDetailHtml = solverMeta.uncertaintyNote
          ? `<div class="grocery-details-note">${esc(solverMeta.uncertaintyNote)}</div>`
          : '';

        let actionHtml = '';
        if (needsRestock) {
          actionHtml = `<button type="button" class="btn btn-sm btn-apply-grocery" data-ing-id="${escAttr(g.ingredientId || '')}" data-ing-name="${escAttr(g.ingredientName)}">Restock</button>`;
        } else if (isPool) {
          actionHtml = `<button type="button" class="btn btn-sm btn-apply-grocery" data-ing-id="${escAttr(g.ingredientId || '')}" data-ing-name="${escAttr(g.ingredientName)}">Add</button>`;
        } else if (isInStock) {
          actionHtml = `<span class="grocery-stock-state">In stock</span>`;
        }

        return `
          <article class="recommend-card grocery-card" data-ing-id="${escAttr(g.ingredientId || g.ingredientName)}">
            <div class="grocery-card-top">
              <div class="grocery-card-identity">
                <div class="grocery-title-row">
                  <span class="grocery-rank">#${idx + 1}</span>
                  <h3 class="grocery-card-title">${esc(g.ingredientName)}</h3>
                </div>
                <div class="grocery-nutrition-line">
                  ${Math.round(g.calories || 0)} kcal · P ${(g.protein || 0).toFixed(1)}g · C ${(g.carbs || 0).toFixed(1)}g · F ${(g.fat || 0).toFixed(1)}g · ${servingLabel}
                </div>
              </div>
              <div class="grocery-fit-block" title="${escAttr(fitTitle)}">
                <span class="grocery-fit-value">${esc(fitLabel)}</span>
                <span class="grocery-fit-label">${esc(fitCaption)}</span>
              </div>
            </div>

            <div class="grocery-action-row">
              <p class="grocery-primary-reason">${esc(primaryReason)}</p>
              ${actionHtml}
            </div>

            <details class="grocery-details">
              <summary class="grocery-details-summary">
                <span class="grocery-details-meta">
                  ${solverIndicatorHtml}
                  ${metaLineHtml}
                </span>
                <span class="grocery-details-toggle">Details</span>
              </summary>
              <div class="grocery-details-body">
                ${uncertaintyDetailHtml}
                ${detailsReasonsHtml}
                <div class="grocery-details-metrics">${detailMetrics.join(' <span class="grocery-meta-sep" aria-hidden="true">·</span> ')}</div>
              </div>
            </details>
          </article>
        `;
      }).join('');

      groceryHtml = `
        <div class="recommend-section-block">
          <div class="recommend-section-heading-wrap">
            <div class="recommend-section-heading">Grocery Recommendations</div>
            <div class="recommend-section-desc">${typeof groceryRecs[0].servingsUsed === 'number'
              ? 'Each food is tested on its own against today’s plan. Best first.'
              : 'Scores show relative fit to the top option in this list (100).'}</div>
          </div>
          <div class="recommendation-cards-container grocery-cards-list">
            ${groceryCardsHtml}
          </div>
        </div>
      `;
    }

    if (groceryRecs.length === 0 && cache.groceryChecked > 0) {
      groceryHtml = `
        <div class="recommend-section-block">
          <div class="recommend-section-heading">Grocery Recommendations</div>
          <div class="pa-empty-status">Nothing you could restock would lower today’s error.</div>
        </div>
      `;
    }

    // ── 2. Plan Adjustments HTML (Compact, Responsive ≤440px, Monochrome) ──
    let planHtml = '';
    if (planRecs.length > 0) {
      const baselineResultRef = (!isStale && state.result?.mealResults)
        ? state.result
        : (cache.baselineResult?.mealResults ? cache.baselineResult : null);
      const rawNowTotals = cache.baselineSummary?.totals || baselineResultRef?.combinedTotals || baselineResultRef?.totals || null;
      const nowTotals = resolveCompletePlanTotals(
        baselineResultRef,
        rawNowTotals,
        state.ingredients,
        state.customFoods,
        state.meals
      );
      const simByCandId = new Map();
      if (Array.isArray(cache.rawSimulations)) {
        for (const sim of cache.rawSimulations) {
          if (sim?.candidate?.id) {
            simByCandId.set(sim.candidate.id, sim);
          }
        }
      }

      const planCardsHtml = planRecs.map((rec, idx) => {
        const typeLabel = String(rec.type || 'ADJUSTMENT').replace(/_/g, ' ').toUpperCase();
        const fromNum = typeof rec.from === 'number' ? rec.from : null;
        const toNum = typeof rec.to === 'number' ? rec.to : null;
        const deltaServings = typeof rec.deltaServings === 'number'
          ? rec.deltaServings
          : (toNum !== null && fromNum !== null ? toNum - fromNum : null);

        let actionTitle = rec.label || typeLabel;
        let transitionText = '';
        if (rec.type === 'INCREASE_CAPACITY' && fromNum !== null && toNum !== null) {
          const deltaAbs = deltaServings !== null ? Math.abs(deltaServings) : Math.abs(toNum - fromNum);
          actionTitle = `Add ${deltaAbs} serving${deltaAbs === 1 ? '' : 's'} of ${rec.ingredientName}`;
          transitionText = `${fromNum} → ${toNum} servings`;
        } else if (rec.type === 'REDUCE_CAPACITY' && fromNum !== null && toNum !== null) {
          const deltaAbs = deltaServings !== null ? Math.abs(deltaServings) : Math.abs(fromNum - toNum);
          actionTitle = `Remove ${deltaAbs} serving${deltaAbs === 1 ? '' : 's'} of ${rec.ingredientName}`;
          transitionText = `${fromNum} → ${toNum} servings`;
        } else if (rec.from !== undefined && rec.to !== undefined && rec.from !== null && rec.to !== null) {
          transitionText = `${rec.from} → ${rec.to}`;
        }

        const sim = simByCandId.get(rec.id) || null;
        const afterResult = rec.result || sim?.result || null;
        const afterTotals = resolveCompletePlanTotals(
          afterResult,
          rec.afterTotals || null,
          state.ingredients,
          state.customFoods,
          state.meals
        );

        const nutRows = buildPlanAdjustmentNutritionRows(nowTotals, afterTotals, state.targets, state.targetModes);
        const hasAnyIncomplete = nutRows.some(r => r.nowIncomplete || r.afterIncomplete || r.changeIncomplete);

        const rowsHtml = nutRows.map(row => {
          const devTagHtml = row.deviationTag
            ? `<span class="pa-dev-tag">${esc(row.deviationTag)}</span>`
            : '';
          const incTitle = (row.nowIncomplete || row.afterIncomplete)
            ? ` title="${escAttr(`Incomplete: some foods lack ${row.label.toLowerCase()} data`)}"`
            : '';
          const fmtCellHtml = (numStr, unit) => numStr === '—'
            ? '—'
            : `${esc(numStr)}<span class="pa-u"> ${esc(unit)}</span>`;
          return `
            <tr class="pa-row"${incTitle}>
              <th scope="row" class="pa-col-nut">
                <span class="pa-nut-name">${esc(row.label)}</span>
                <span class="pa-nut-unit">${esc(row.unit)}</span>
                ${devTagHtml}
              </th>
              <td class="pa-col-num">${fmtCellHtml(row.nowNum, row.unit)}</td>
              <td class="pa-col-num">${fmtCellHtml(row.afterNum, row.unit)}</td>
              <td class="pa-col-num">${fmtCellHtml(row.changeNum, row.unit)}</td>
              <td class="pa-col-target">${esc(row.targetText)}</td>
            </tr>
          `;
        }).join('');

        const incompleteNoteHtml = hasAnyIncomplete
          ? `<div class="pa-incomplete-note">≥ Incomplete total: some foods lack data for this nutrient.</div>`
          : '';

        if (rec.type === 'INCREASE_CAPACITY') {
          const planNow = cache.baselineSummary?.result || baselineResultRef;
          if (planNow && afterResult) {
            const now = foodAmount(planNow, rec.ingredientId);
            const after = foodAmount(afterResult, rec.ingredientId);
            const extra = after.servings - now.servings;
            if (extra > PRECISION.SERVING_MIN_EPS) {
              const extraText = formatServingNumber(extra, 2);
              const grams = after.quantityMode === QUANTITY_MODES.DISCRETE
                ? '' : ` (+${formatQuantity(after.quantity - now.quantity)} ${after.unit})`;
              actionTitle = `Eat ${extraText} more serving${extraText === '1' ? '' : 's'} of ${rec.ingredientName}${grams}`;
              transitionText = `${formatServingNumber(now.servings, 2)} → ${formatServingNumber(after.servings, 2)} servings today. Apply raises the limit from ${fromNum} to ${toNum}.`;
            }
          }
        }

        const statusInfo = formatPlanAdjustmentSolverStatus(rec);
        const payoff = formatPayoff(computeGapChanges(nowTotals, afterTotals, state)) || statusInfo.text;
        const statusText = isStale ? `Outdated · ${payoff}` : payoff;

        // Progressive disclosure Details: solver codes, chips, ΔJ, objective interval, other changed foods
        const isUnresolved = Boolean(rec.isUnresolved || rec.rankingCertainty === 'unresolved');
        const visualScorePct = Math.round((rec.normalizedScore ?? 0) * 100);
        const deltaJText = (isUnresolved || typeof rec.objectiveImprovement !== 'number')
          ? 'unconfirmed'
          : `${formatDeltaJ(rec.objectiveImprovement, visualScorePct)} (${rec.objectiveImprovement >= 0 ? '+' : ''}${rec.objectiveImprovement.toFixed(6)})`;
        const intervalText = formatCompactObjInterval(rec.objectiveInterval);

        const diagChips = [
          `<span class="pa-chip">${esc(isUnresolved ? `~#${idx + 1}` : `#${idx + 1}`)}</span>`,
          `<span class="pa-chip">${esc(typeLabel)}</span>`,
          `<span class="pa-chip">${esc(statusInfo.code)}</span>`
        ];
        if (rec.comparisonStatus) {
          diagChips.push(`<span class="pa-chip">${esc(String(rec.comparisonStatus).replace(/_/g, ' '))}</span>`);
        }
        if (typeof rec.remainingOpenNodes === 'number' && Number.isFinite(rec.remainingOpenNodes)) {
          diagChips.push(`<span class="pa-chip">nodes: ${rec.remainingOpenNodes}</span>`);
        }

        const otherChanges = computePlanFoodChanges(baselineResultRef, afterResult, {
          excludeIngredientId: rec.ingredientId || null
        });
        let changedFoodsHtml;
        if (otherChanges === null) {
          changedFoodsHtml = `<div class="pa-details-muted">Other food changes unavailable.</div>`;
        } else if (otherChanges.length === 0) {
          changedFoodsHtml = `<div class="pa-details-muted">No other foods change quantity.</div>`;
        } else {
          changedFoodsHtml = `<ul class="pa-changed-list">${otherChanges.map(ch => {
            const fmtItem = (qty, serv) => ch.quantityMode === QUANTITY_MODES.DISCRETE
              ? `${formatServingNumber(serv, 2)} serv`
              : `${formatQuantity(qty)} ${ch.unit}`;
            const fromStr = ch.changeType === 'added' ? '0' : fmtItem(ch.fromQty, ch.fromServings);
            const toStr = ch.changeType === 'removed' ? '0' : fmtItem(ch.toQty, ch.toServings);
            return `<li class="pa-changed-item"><span class="pa-changed-name">${esc(ch.name)}</span><span class="pa-changed-delta">${esc(fromStr)} → ${esc(toStr)}</span></li>`;
          }).join('')}</ul>`;
        }

        const uncertaintyDetailHtml = rec.uncertaintyNote
          ? `<div class="pa-details-note">${esc(rec.uncertaintyNote)}</div>`
          : '';

        return `
          <article class="pa-card" data-rec-id="${escAttr(rec.id)}">
            <div class="pa-card-head">
              <div class="pa-card-title">${esc(actionTitle)}</div>
              ${transitionText ? `<div class="pa-card-transition">${esc(transitionText)}</div>` : ''}
            </div>

            <div class="pa-table-wrap">
              <table class="pa-table">
                <thead>
                  <tr>
                    <th scope="col" class="pa-col-nut">Nutrient</th>
                    <th scope="col" class="pa-col-num">Now</th>
                    <th scope="col" class="pa-col-num">After</th>
                    <th scope="col" class="pa-col-num">Change</th>
                    <th scope="col" class="pa-col-target">Target</th>
                  </tr>
                </thead>
                <tbody>
                  ${rowsHtml}
                </tbody>
              </table>
            </div>
            ${incompleteNoteHtml}

            <div class="pa-status-row">
              <span class="pa-status-text" title="${escAttr(statusText)}">${esc(statusText)}</span>
              <button type="button" class="btn-apply-rec pa-apply-btn" data-rec-id="${escAttr(rec.id)}">Apply</button>
            </div>

            <details class="pa-details">
              <summary class="pa-details-summary">
                <span>Details</span>
                <span class="pa-details-chevron" aria-hidden="true"></span>
              </summary>
              <div class="pa-details-body">
                <div class="pa-chip-row">${diagChips.join('')}</div>
                <div class="pa-diag-grid">
                  <span class="pa-diag-label">ΔJ</span>
                  <span class="pa-diag-val">${esc(deltaJText)}</span>
                  <span class="pa-diag-label">Interval</span>
                  <span class="pa-diag-val">${esc(intervalText)}</span>
                  <span class="pa-diag-label">Status</span>
                  <span class="pa-diag-val">${esc(statusInfo.text)}</span>
                  ${rec.solverStatus ? `<span class="pa-diag-label">Solver</span><span class="pa-diag-val">${esc(rec.solverStatus)}</span>` : ''}
                </div>
                ${uncertaintyDetailHtml}
                <div class="pa-changed-section">
                  <div class="pa-changed-heading">Other foods changed</div>
                  ${changedFoodsHtml}
                </div>
              </div>
            </details>
          </article>
        `;
      }).join('');


      planHtml = `
        <section class="recommend-section-block pa-section" aria-label="Plan Adjustments">
          <div class="pa-section-header">
            <h2 class="pa-section-heading">Plan Adjustments</h2>
          </div>
          <div class="pa-cards-list">
            ${planCardsHtml}
          </div>
        </section>
      `;
    } else {
      const baseSummary = cache.baselineSummary || {};
      const baseFeasible = baseSummary.feasible !== false;
      const baseProvenOptimal = baseSummary.isProvenOptimal !== false && baseSummary.certification !== 'FEASIBLE_TIMEOUT' && baseSummary.certification !== 'FEASIBLE_UNPROVEN' && baseSummary.certification !== 'UNKNOWN';
      const baseDevs = baseSummary.deviations || {};
      const primaryKeys = ['calories', 'protein', 'carbs', 'fat'];
      const configuredPrimary = primaryKeys.filter(k => baseDevs[k]?.configured !== false && baseDevs[k]);
      const anyUnevaluable = configuredPrimary.some(k => baseDevs[k]?.evaluable === false);
      const allEvaluableWithinTol = configuredPrimary.length > 0 && configuredPrimary.every(k => {
        const d = baseDevs[k];
        if (!d || d.evaluable === false) return false;
        const pct = typeof d.percentage === 'number' && Number.isFinite(d.percentage) ? Math.abs(d.percentage) : null;
        return d.met === true || (pct !== null && pct <= PRECISION.MACRO_MATERIALITY_EPS * 100);
      });
      const stage1Val = baseSummary.objectives?.stage1;
      const stage1WithinEps = typeof stage1Val === 'number' && Number.isFinite(stage1Val) && stage1Val <= PRECISION.OBJECTIVE_EPS;
      const isTrulyOptimal = baseFeasible && baseProvenOptimal && !anyUnevaluable && allEvaluableWithinTol && stage1WithinEps;

      let bannerText;
      if (!baseFeasible) {
        bannerText = 'Current plan is infeasible. No single-step adjustments resolved the constraint conflicts.';
      } else if (!baseProvenOptimal && baseSummary.certification !== 'OPTIMAL_WITHIN_TOLERANCE') {
        bannerText = `No verified adjustments returned (baseline: ${baseSummary.certification || 'NON_OPTIMAL'}).`;
      } else if (isTrulyOptimal) {
        bannerText = "Today's plan is optimal (0.0 macro error). No adjustments needed.";
      } else if (anyUnevaluable) {
        bannerText = 'No single-step adjustments found. Incomplete intake data prevents confirming optimality.';
      } else {
        bannerText = 'Nothing worth changing today.';
      }

      planHtml = `
        <section class="recommend-section-block pa-section" aria-label="Plan Adjustments">
          <div class="pa-section-header">
            <h2 class="pa-section-heading">Plan Adjustments</h2>
          </div>
          <div class="pa-empty-status">${esc(bannerText)}</div>
        </section>
      `;
    }

    // Debug log toggle
    let debugHtml = '';
    if (UI.recommendationDebugLog) {
      debugHtml = `
        <div class="recommend-debug-toggle-wrap">
          <button type="button" class="recommend-debug-toggle-btn" id="toggle-debug-log-btn">SHOW CALCULATION DEBUG LOG</button>
          <pre class="recommend-debug-log hidden" id="recommend-debug-log">${esc(UI.recommendationDebugLog)}</pre>
        </div>
      `;
    }

    container.innerHTML = `${staleHtml}${groceryHtml}${planHtml}${debugHtml}`;
    UI._bindRecommendListeners(cache);
  },

  _bindRecommendListeners(cache) {
    const reanalyzeBtn = document.getElementById('reanalyze-btn');
    reanalyzeBtn?.addEventListener('click', () => UI.runRecommendationAnalysis());

    const debugToggle = document.getElementById('toggle-debug-log-btn');
    const debugLog = document.getElementById('recommend-debug-log');
    if (debugToggle && debugLog) {
      debugToggle.addEventListener('click', () => {
        const isHidden = debugLog.classList.toggle('hidden');
        debugToggle.textContent = isHidden ? 'SHOW CALCULATION DEBUG LOG' : 'HIDE CALCULATION DEBUG LOG';
      });
    }

    // Bind Plan Adjustment Apply Buttons
    document.querySelectorAll('.btn-apply-rec').forEach(btn => {
      btn.addEventListener('click', function () {
        const recId = this.dataset.recId;
        const planRecs = cache.planAdjustments || cache.recommendations || [];
        const rec = planRecs.find(r => r.id === recId);
        if (!rec) return;

        const applyOutcome = applyRecommendation(state, rec);
        if (!applyOutcome.success) {
          if (applyOutcome.error === 'STALE_FINGERPRINT') {
            UI.showErrors(['Recommendation is stale. Re-analyzing...']);
            UI.runRecommendationAnalysis();
          } else {
            UI.showErrors([applyOutcome.message || 'Failed to apply recommendation.']);
          }
          return;
        }

        // Applied successfully
        UI.renderIngredients();
        UI.renderTargets();
        UI.renderResults({ scroll: false });
        UI.clearErrors();

        // Re-analyze on new state
        UI.runRecommendationAnalysis();
      });
    });

    // Bind Grocery Restock Buttons
    document.querySelectorAll('.btn-apply-grocery').forEach(btn => {
      btn.addEventListener('click', function () {
        const ingId = this.dataset.ingId;
        const ingName = this.dataset.ingName;
        const groceryRecs = cache.groceryRecommendations || [];
        const item = groceryRecs.find(g => (ingId && g.ingredientId === ingId) || g.ingredientName === ingName);

        const recPayload = {
          type: 'GROCERY_RESTOCK',
          ingredientId: ingId || item?.ingredientId,
          ingredientName: ingName || item?.ingredientName,
          to: 'normal',
          stateFingerprint: cache.stateFingerprint,
          candidateData: item ? { ...item, availability: 'normal' } : null,
          isPoolItem: item?.isPoolItem
        };

        const applyOutcome = applyRecommendation(state, recPayload);
        if (!applyOutcome.success) {
          if (applyOutcome.error === 'STALE_FINGERPRINT') {
            UI.showErrors(['Recommendation is stale. Re-analyzing...']);
            UI.runRecommendationAnalysis();
          } else {
            UI.showErrors([applyOutcome.message || 'Failed to restock ingredient.']);
          }
          return;
        }

        // Applied successfully
        UI.renderIngredients();
        UI.renderTargets();
        UI.renderResults({ scroll: false });
        UI.clearErrors();

        // Re-analyze on new state
        UI.runRecommendationAnalysis();
      });
    });
  },

  // ── MAXIMUM SINGLE-INGREDIENT CONSUMPTION & SAFETY ──

  syncMaxConsumptionDefaultThreshold(force = false) {
    const thresholdInput = document.getElementById('max-consumption-threshold-input');
    if (!thresholdInput) return;
    if (force) {
      delete thresholdInput.dataset.userModified;
    }
    if (!thresholdInput.dataset.userModified) {
      thresholdInput.value = state.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR;
    }
  },

  updateMaxConsumptionPreview() {
    const idInput = document.getElementById('max-consumption-id-input');
    const checkLabel = document.getElementById('max-consumption-check-label');
    const checkUnitDisplay = document.getElementById('max-consumption-check-unit-display');
    const limitLabel = document.getElementById('max-consumption-limit-label');
    const unitDisplay = document.getElementById('max-consumption-unit-display');
    const previewEl = document.getElementById('max-consumption-preview');
    const errorEl = document.getElementById('max-consumption-error');

    if (!idInput || !previewEl || !errorEl) return;

    const resetMeta = () => {
      if (unitDisplay) unitDisplay.textContent = '—';
      if (checkUnitDisplay) checkUnitDisplay.textContent = '—';
      if (limitLabel) limitLabel.textContent = 'Max Limit (Optional)';
      if (checkLabel) checkLabel.textContent = 'Check Amount (Optional)';
    };

    const idVal = idInput.value.trim();
    if (!idVal) {
      resetMeta();
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
      return;
    }

    const ing = findIngredientById(idVal, state.ingredients);
    if (!ing) {
      resetMeta();
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.';
      return;
    }

    const meta = resolveIngredientMeasurement(ing);
    if (!meta.valid) {
      resetMeta();
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = meta.error;
      return;
    }

    if (unitDisplay) unitDisplay.textContent = meta.unit;
    if (checkUnitDisplay) checkUnitDisplay.textContent = meta.unit;
    if (limitLabel) limitLabel.textContent = `Max Limit (${meta.unit}, opt.)`;
    if (checkLabel) checkLabel.textContent = meta.mode === 'discrete' ? 'Check Servings (opt.)' : `Check Amount (${meta.unit}, opt.)`;

    const macroCheck = validateIngredientMacros(ing);
    if (!macroCheck.valid) {
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = macroCheck.error;
      return;
    }

    errorEl.classList.add('hidden');
    errorEl.textContent = '';

    const avail = resolveAvailability(ing.availability);
    const modeLabel = meta.mode === 'discrete'
      ? `Discrete · 1 serving = ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`
      : `Continuous · Serving size: ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`;
    const availTag = avail !== 'normal' ? ` · Availability: ${avail}` : '';
    const estTag = macroCheck.hasEstimates ? ' · Contains estimated nutrition' : '';

    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `
      <div class="preview-header">
        <span class="preview-found-title">Found: ${esc(ing.name)}</span>
        <span class="preview-serving-info">ID: ${esc(ing.id)} · ${modeLabel}${esc(availTag)}${esc(estTag)}</span>
      </div>
    `;
  },

  renderMaxConsumptionSection({ resetThreshold = false } = {}) {
    const idInput = document.getElementById('max-consumption-id-input');
    const thresholdInput = document.getElementById('max-consumption-threshold-input');
    const checkInput = document.getElementById('max-consumption-check-input');
    const limitInput = document.getElementById('max-consumption-limit-input');
    const respectBoundsEl = document.getElementById('max-consumption-respect-bounds');
    const calcBtn = document.getElementById('calc-max-consumption-btn');
    const resultEl = document.getElementById('max-consumption-result');
    const errorEl = document.getElementById('max-consumption-error');

    if (!idInput || !thresholdInput || !calcBtn) return;

    UI.syncMaxConsumptionDefaultThreshold(resetThreshold);
    UI.updateMaxConsumptionPreview();

    if (!idInput.dataset.maxConsumptionBound) {
      idInput.dataset.maxConsumptionBound = 'true';
      idInput.addEventListener('input', () => UI.updateMaxConsumptionPreview());
    }

    if (!thresholdInput.dataset.maxConsumptionBound) {
      thresholdInput.dataset.maxConsumptionBound = 'true';
      const markModified = () => {
        thresholdInput.dataset.userModified = 'true';
      };
      thresholdInput.addEventListener('input', markModified);
      thresholdInput.addEventListener('change', markModified);
    }

    if (!calcBtn.dataset.maxConsumptionBound) {
      calcBtn.dataset.maxConsumptionBound = 'true';
      let mscRequestSeq = 0;
      calcBtn.addEventListener('click', () => {
        const currentRequestId = ++mscRequestSeq;
        if (resultEl) {
          resultEl.classList.add('hidden');
          resultEl.innerHTML = '';
          resultEl.className = 'max-consumption-result hidden';
        }
        if (errorEl) {
          errorEl.classList.add('hidden');
          errorEl.textContent = '';
        }

        if (thresholdInput.validity?.badInput) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = 'Maximum allowed error must be a non-negative number.';
          }
          return;
        }
        if (checkInput?.validity?.badInput) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = 'Enter a valid test amount greater than 0.';
          }
          return;
        }
        if (limitInput?.validity?.badInput) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = 'Optional quantity limit must be a positive number.';
          }
          return;
        }

        const foodId = idInput.value.trim();
        const thresholdRaw = thresholdInput.value.trim();
        const checkRaw = checkInput ? checkInput.value.trim() : '';
        const limitRaw = limitInput ? limitInput.value.trim() : '';
        const respectBounds = respectBoundsEl ? Boolean(respectBoundsEl.checked) : true;

        const outcome = findMaxIngredientConsumption(
          foodId,
          {
            threshold: thresholdRaw,
            checkQuantity: checkRaw === '' ? null : checkRaw,
            maxQuantity: limitRaw === '' ? null : limitRaw,
            respectBounds
          },
          state
        );

        // Guard against stale / out-of-order responses
        if (currentRequestId !== mscRequestSeq) return;

        if (!outcome.success) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = outcome.error;
          }
          return;
        }

        if (!resultEl) return;

        const estDetail = Array.isArray(outcome.estimatedNutrients) && outcome.estimatedNutrients.length > 0
          ? ` (${outcome.estimatedNutrients.map(e => e.range ? `${e.nutrient} [${formatCleanNutrient(e.range.min)}–${formatCleanNutrient(e.range.max)}]` : `${e.nutrient} estimated`).join(', ')})`
          : '';
        const noteHtml = outcome.hasEstimates
          ? `<div class="max-consumption-note">Modeled feasibility is deterministic using estimated/midpoint nutritional values${esc(estDetail)} and does not guarantee real-world nutritional certainty.</div>`
          : '<div class="max-consumption-note">Modeled feasibility is deterministic under the current ingredient definitions and solver constraints.</div>';

        const limitsListHtml = Array.isArray(outcome.limitingConstraints) && outcome.limitingConstraints.length > 0
          ? `<ul class="max-consumption-limits">${outcome.limitingConstraints.map(c => `<li>${esc(c)}</li>`).join('')}</ul>`
          : '<span>—</span>';

        const formatErrVal = (v) => {
          if (v === null || v === undefined) return 'Unavailable';
          if (!Number.isFinite(v)) return '∞ (zero-target violation)';
          return `${v.toFixed(2)}%`;
        };

        const formatTargetCell = (row) => {
          if (row.state === 'unconfigured') return '—';
          if (row.mode === 'range' && row.targetRange) {
            return `${formatCleanNutrient(row.targetRange.min, { decimals: row.decimals })}–${formatCleanNutrient(row.targetRange.max, { decimals: row.decimals })} ${row.unit}`;
          }
          if (typeof row.target !== 'number' || !Number.isFinite(row.target)) return '—';
          const op = row.mode === 'min' ? '≥ ' : (row.mode === 'max' ? '≤ ' : '');
          return `${op}${formatCleanNutrient(row.target, { decimals: row.decimals })} ${row.unit}`;
        };

        const formatChangeTag = (change) => {
          if (change === 'improved') return '<span class="mc-change-tag mc-change-improved">Improved</span>';
          if (change === 'worsened') return '<span class="mc-change-tag mc-change-worsened">Worsened</span>';
          if (change === 'unknown') return '<span class="mc-change-tag mc-change-unknown">Unknown</span>';
          if (change === 'unconfigured') return '<span class="mc-change-tag mc-change-unconfigured">No target</span>';
          return '<span class="mc-change-tag mc-change-unchanged">Unchanged</span>';
        };

        const renderBreakdownTable = (rows) => {
          if (!Array.isArray(rows) || rows.length === 0) return '';
          const bodyRows = rows.map(row => {
            const modeTag = row.configured
              ? `<span class="mc-mode-tag">(${row.mode === 'min' ? 'min' : (row.mode === 'max' ? 'max' : (row.mode === 'range' ? 'range' : 'target'))})</span>`
              : '';
            const curStr = row.currentUnknown
              ? (row.current !== null ? `${formatCleanNutrient(row.current, { decimals: row.decimals })}*` : 'Unknown')
              : (row.current !== null ? formatCleanNutrient(row.current, { decimals: row.decimals }) : '—');
            const projStr = row.projectedUnknown
              ? (row.projected !== null ? `${formatCleanNutrient(row.projected, { decimals: row.decimals })}*` : 'Unknown')
              : (row.projected !== null ? formatCleanNutrient(row.projected, { decimals: row.decimals }) : '—');
            const devStr = row.state === 'unknown'
              ? 'Unknown'
              : (row.state === 'unconfigured'
                ? '—'
                : (row.deviation !== null ? `${formatCleanNutrient(row.deviation, { decimals: row.decimals })} ${row.unit}` : '—'));
            const pctStr = row.state === 'unknown'
              ? 'Unknown'
              : (row.state === 'unconfigured'
                ? '—'
                : (row.zeroTargetViolation
                  ? 'Zero-bound'
                  : (Number.isFinite(row.errorContribution) ? `${row.errorContribution.toFixed(2)}%` : '—')));
            return `
              <tr>
                <td>${esc(row.label)} ${modeTag}</td>
                <td class="mc-num">${esc(curStr)}</td>
                <td class="mc-num">${esc(formatTargetCell(row))}</td>
                <td class="mc-num">${esc(projStr)}</td>
                <td class="mc-num">${esc(devStr)}</td>
                <td class="mc-num">${esc(pctStr)}</td>
                <td>${formatChangeTag(row.change)}</td>
              </tr>
            `;
          }).join('');
          return `
            <div class="mc-block">
              <div class="mc-section-title">Seven-Dimension Nutritional Breakdown</div>
              <div class="table-responsive">
                <table class="max-consumption-table">
                  <thead>
                    <tr>
                      <th>Nutrient</th>
                      <th class="mc-num">Current</th>
                      <th class="mc-num">Target</th>
                      <th class="mc-num">Projected</th>
                      <th class="mc-num">Deviation</th>
                      <th class="mc-num">% Error</th>
                      <th>Change</th>
                    </tr>
                  </thead>
                  <tbody>${bodyRows}</tbody>
                </table>
              </div>
            </div>
          `;
        };

        const renderContributors = (contributors, totalError) => {
          if (!Array.isArray(contributors) || contributors.length === 0) {
            return `
              <div class="mc-block">
                <div class="mc-section-title">Error Contribution by Nutrient</div>
                <div class="max-consumption-note">No unfavorable deviations across configured, evaluable nutrients (0.00% total error).</div>
              </div>
            `;
          }
          const rowsHtml = contributors.map(c => {
            const widthPct = (Number.isFinite(totalError) && totalError > 0 && Number.isFinite(c.errorContribution))
              ? Math.max(2, Math.min(100, (c.errorContribution / totalError) * 100))
              : 100;
            const shareText = (c.shareOfTotalError !== null && Number.isFinite(c.shareOfTotalError))
              ? ` (${c.shareOfTotalError.toFixed(0)}% of E)`
              : '';
            const valText = c.zeroTargetViolation
              ? 'Zero-bound violated'
              : `${c.errorContribution.toFixed(2)}%${shareText}`;
            const dirSuffix = c.mode === 'min' || c.direction === 'below_range'
              ? ' below min'
              : (c.mode === 'max' || c.direction === 'above_range' ? ' above max' : '');
            return `
              <div class="mc-contrib-row">
                <span class="mc-contrib-label">${esc(c.label)}${esc(dirSuffix)}</span>
                <div class="mc-contrib-bar-track"><div class="mc-contrib-bar-fill" style="width:${widthPct.toFixed(1)}%"></div></div>
                <span class="mc-contrib-val">${esc(valText)}</span>
              </div>
            `;
          }).join('');
          return `
            <div class="mc-block">
              <div class="mc-section-title">Error Contribution by Nutrient (Sorted by Impact)</div>
              <div class="mc-contrib-list">${rowsHtml}</div>
            </div>
          `;
        };

        const renderTradeoffTable = (points, maxQty, recommendedQty) => {
          if (!Array.isArray(points) || points.length <= 1) return '';
          const rows = points.map(pt => {
            const isMax = Math.abs(pt.quantity - maxQty) <= 1e-6;
            const isRec = recommendedQty !== null && Math.abs(pt.quantity - recommendedQty) <= 1e-6;
            const flags = [
              isMax ? 'Max' : null,
              isRec ? 'Min Err' : null
            ].filter(Boolean).join(' / ');
            const qtyLabel = outcome.measurementMode === 'discrete'
              ? formatServingLabel(pt.quantity, 2)
              : `${formatQuantity(pt.quantity)} ${pt.unit}`;
            const errStr = pt.feasible ? formatErrVal(pt.totalError) : 'Infeasible';
            return `
              <tr class="${isMax || isRec ? 'mc-tradeoff-active' : ''}">
                <td>${esc(qtyLabel)}</td>
                <td class="mc-num">${esc(errStr)}</td>
                <td>${esc(pt.feasible ? (flags || 'Feasible') : 'Infeasible')}</td>
              </tr>
            `;
          }).join('');
          return `
            <div class="mc-block">
              <div class="mc-section-title">Quantity vs. Error Tradeoff</div>
              <div class="table-responsive">
                <table class="max-consumption-table">
                  <thead><tr><th>Quantity</th><th class="mc-num">Min 7D Error</th><th>Note</th></tr></thead>
                  <tbody>${rows}</tbody>
                </table>
              </div>
            </div>
          `;
        };

        const stageCert = outcome.stageCertification;
        const certLineHtml = stageCert
          ? `<span class="mc-cert-status">Stage A (Max): ${esc(stageCert.stageA?.certification || stageCert.stageA?.solverStatus || '—')} · Stage B (Min Err): ${esc(stageCert.stageB?.certification || stageCert.stageB?.solverStatus || '—')}</span>`
          : '';

        const formatDeltaLabel = (delta) => {
          if (typeof delta !== 'number' || !Number.isFinite(delta)) return 'Unavailable';
          if (delta < -0.005) return `−${Math.abs(delta).toFixed(2)}% (Improves plan)`;
          if (delta > 0.005) return `+${delta.toFixed(2)}% (Worsens plan)`;
          return '0.00% (Unchanged)';
        };

        const renderPostOptSummaryRows = (req) => {
          if (!req) return '';
          const optStatus = req.optimizationStatusLabel || req.optimizationStatus || 'Unavailable';
          const baseStatus = req.baseline?.optimizationStatusLabel || req.baseline?.optimizationStatus || 'Unavailable';
          const baseErrStr = formatErrVal(req.baselineError);
          const projErrStr = req.feasible ? formatErrVal(req.projectedError) : (req.optimizationStatusLabel || 'Unavailable');
          const deltaStr = req.feasible ? formatDeltaLabel(req.errorDelta) : 'Unavailable';
          return `
            <tr><td class="mc-metric">Optimization status (proposed)</td><td class="mc-val">${esc(optStatus)}</td></tr>
            <tr><td class="mc-metric">Current optimized deviation (baseline)</td><td class="mc-val">${esc(baseErrStr)} (${esc(baseStatus)})</td></tr>
            <tr><td class="mc-metric">Projected optimized deviation</td><td class="mc-val">${esc(projErrStr)}</td></tr>
            <tr><td class="mc-metric">Change in deviation</td><td class="mc-val">${esc(deltaStr)}</td></tr>
          `;
        };

        const renderRequestedNotice = (req) => {
          if (!req) return '';
          if (req.optimizationStatus === 'FEASIBLE') {
            return `<div class="mc-notice-box">Feasible solution (optimality not proven): ${esc(req.statusReason || 'Solver returned a valid feasible plan without proving optimality.')}</div>`;
          }
          if (req.optimizationStatus === 'TIMEOUT' || req.optimizationStatus === 'NUMERICAL_FAILURE' || req.optimizationStatus === 'INFEASIBLE') {
            return `<div class="mc-notice-box">${esc(req.optimizationStatusLabel || req.optimizationStatus)}: ${esc(req.statusReason || req.message || 'No reliable optimized prediction available.')}</div>`;
          }
          return '';
        };

        const rc = outcome.requestedCheck;
        const activeBreakdown = (rc && Array.isArray(rc.perNutrientBreakdown) && rc.perNutrientBreakdown.length > 0)
          ? rc.perNutrientBreakdown
          : outcome.perNutrientBreakdown;
        const activeContributors = (rc && Array.isArray(rc.contributorDetails))
          ? rc.contributorDetails
          : outcome.contributors;
        const activeContribTotal = (rc && Number.isFinite(rc.projectedError))
          ? rc.projectedError
          : outcome.totalError;
        const activeBreakdownTitle = (rc && rc.feasible)
          ? 'Post-Optimization Seven-Dimension Breakdown (Checked Amount)'
          : 'Seven-Dimension Nutritional Breakdown';

        const renderBreakdownWithTitle = (rows, titleText) => {
          const tableHtml = renderBreakdownTable(rows);
          if (!tableHtml || !titleText) return tableHtml;
          return tableHtml.replace('Seven-Dimension Nutritional Breakdown', esc(titleText));
        };

        if (outcome.status === 'SOLVER_FAILURE') {
          const failureLabel = outcome.optimizationStatusLabel || outcome.solverStatus || 'Solver failure';
          const failureRows = rc
            ? `
              <div class="table-responsive">
                <table class="max-consumption-table">
                  <thead><tr><th>Metric</th><th>Result</th></tr></thead>
                  <tbody>
                    <tr><td class="mc-metric">Ingredient</td><td class="mc-val">${esc(outcome.ingredientName)} (${esc(outcome.ingredientId)})</td></tr>
                    ${renderPostOptSummaryRows(rc)}
                  </tbody>
                </table>
              </div>
              ${renderRequestedNotice(rc)}
              ${rc.feasible ? renderContributors(activeContributors, activeContribTotal) : ''}
              ${rc.feasible ? renderBreakdownWithTitle(activeBreakdown, activeBreakdownTitle) : ''}
            `
            : '';
          resultEl.innerHTML = `
            <div class="mc-header-row">
              <div class="mc-result-badge mc-badge-neutral">${esc(failureLabel.toUpperCase())} — RELIABILITY CHECK FAILED</div>
            </div>
            <div class="mc-result-details">${esc(outcome.statusReason || outcome.error || outcome.message || 'Optimization did not converge reliably.')}</div>
            ${failureRows}
          `;
          resultEl.className = 'max-consumption-result mc-outcome-failure';
          return;
        }

        const threshPct = outcome.threshold.toFixed(2);
        const evalCount = outcome.errorDetails?.evaluatedNutrients?.length ?? 0;
        const unkList = (rc && Array.isArray(rc.unknownNutrients) && rc.unknownNutrients.length > 0)
          ? rc.unknownNutrients
          : (Array.isArray(outcome.unknownNutrients) ? outcome.unknownNutrients : []);
        const unkHtml = unkList.length > 0
          ? `<div class="mc-notice-box">Unknown / unevaluable configured nutrient(s): ${esc(unkList.map(u => `${u.label || u.nutrient} (${u.reason || 'missing_intake'})`).join(', '))}. Missing data is never treated as 0.</div>`
          : '';

        let requestedRows = '';
        if (rc) {
          const reqQtyStr = outcome.measurementMode === 'discrete'
            ? formatServingLabel(rc.quantity, 2)
            : `${formatQuantity(rc.quantity)} ${esc(rc.unit)}`;
          const reqBoundNote = !rc.withinBounds && rc.boundViolations.length > 0
            ? ` · ${esc(rc.boundViolations[0])}`
            : '';
          requestedRows = `
            <tr><td class="mc-metric">Checked amount</td><td class="mc-val">${reqQtyStr} — ${rc.compatible ? 'WITHIN LIMITS' : 'EXCEEDS LIMITS'}${reqBoundNote}</td></tr>
            ${renderPostOptSummaryRows(rc)}
          `;
        }

        const fmtQtyUnit = (q) => (q === null || q === undefined || !Number.isFinite(q))
          ? '—'
          : (outcome.measurementMode === 'discrete'
            ? formatServingLabel(q, 2)
            : `${formatQuantity(q)} ${outcome.unit}`);

        const renderSearchMetaRows = () => {
          const rows = [];
          if (typeof outcome.theoreticalMaxQuantity === 'number' && Number.isFinite(outcome.theoreticalMaxQuantity)) {
            const theoErr = (typeof outcome.theoreticalMinError === 'number' && Number.isFinite(outcome.theoreticalMinError))
              ? ` (${outcome.theoreticalMinError.toFixed(2)}% min err; upper bound, not guaranteed under production objective)`
              : ' (upper bound, not guaranteed under production objective)';
            rows.push(`<tr><td class="mc-metric">Theoretical max (upper bound)</td><td class="mc-val mc-val-muted">${esc(fmtQtyUnit(outcome.theoreticalMaxQuantity))}${esc(theoErr)}</td></tr>`);
          }
          if (outcome.boundaryCertification) {
            const exactLabel = outcome.isExactBoundary ? 'Exact' : 'Approximate';
            const certText = outcome.boundaryCertificationLabel || outcome.boundaryCertification;
            rows.push(`<tr><td class="mc-metric">Search certification</td><td class="mc-val">${esc(certText)} · ${esc(exactLabel)}</td></tr>`);
          }
          if (outcome.searchCoverage) {
            const sc = outcome.searchCoverage;
            const resText = sc.mode === 'discrete'
              ? `1 serving step · ${outcome.evaluatedPointCount ?? sc.gridPoints} point(s) evaluated`
              : (sc.gridStep > 0
                ? `${formatQuantity(sc.gridStep)} ${outcome.unit} coarse step (${sc.gridPoints}-pt grid) · ${outcome.evaluatedPointCount ?? sc.gridPoints} point(s) evaluated`
                : `${outcome.evaluatedPointCount ?? 1} point(s) evaluated (upper bound verified)`);
            rows.push(`<tr><td class="mc-metric">Search resolution</td><td class="mc-val mc-val-muted">${esc(resText)}</td></tr>`);
            if (sc.mode === 'continuous' && outcome.highestVerifiedPassingQuantity !== null && outcome.highestVerifiedPassingQuantity !== undefined) {
              const failStr = (outcome.nearestVerifiedFailingQuantity !== null && outcome.nearestVerifiedFailingQuantity !== undefined)
                ? fmtQtyUnit(outcome.nearestVerifiedFailingQuantity)
                : 'None in range';
              rows.push(`<tr><td class="mc-metric">Passing / nearest failing</td><td class="mc-val mc-val-muted">${esc(fmtQtyUnit(outcome.highestVerifiedPassingQuantity))} / ${esc(failStr)}</td></tr>`);
            }
          }
          return rows.join('');
        };

        const renderBoundaryVerificationBlock = () => {
          const bv = outcome.boundaryVerification;
          if (!bv || !bv.atMax) return '';
          const fmtPt = (label, pt) => {
            if (!pt) return `<tr><td>${esc(label)}</td><td class="mc-num">—</td><td class="mc-num">—</td><td>Outside valid bounds</td></tr>`;
            const errStr = pt.feasible ? formatErrVal(pt.totalError) : (pt.optimizationStatusLabel || 'Unavailable');
            const st = pt.indeterminate
              ? `${pt.optimizationStatusLabel || 'Indeterminate'} (not failing)`
              : (pt.compatible ? 'Within limits' : (pt.feasible ? 'Exceeds threshold' : 'Infeasible'));
            return `<tr><td>${esc(label)}</td><td class="mc-num">${esc(fmtQtyUnit(pt.quantity))}</td><td class="mc-num">${esc(errStr)}</td><td>${esc(st)}</td></tr>`;
          };
          return `
            <div class="mc-block">
              <div class="mc-section-title">Boundary Verification (Production Solver)</div>
              <div class="table-responsive">
                <table class="max-consumption-table">
                  <thead><tr><th>Point</th><th class="mc-num">Quantity</th><th class="mc-num">7D Error</th><th>Status</th></tr></thead>
                  <tbody>
                    ${fmtPt('Below max', bv.belowMax)}
                    ${fmtPt('At max', bv.atMax)}
                    ${fmtPt('Above max', bv.aboveMax)}
                  </tbody>
                </table>
              </div>
            </div>
          `;
        };

        if (!outcome.feasible || outcome.status === 'INFEASIBLE' || outcome.status === 'SEARCH_INCOMPLETE') {
          const isIncomplete = outcome.status === 'SEARCH_INCOMPLETE' || outcome.boundaryCertification === 'SEARCH_INCOMPLETE';
          const minErrStr = Number.isFinite(outcome.minErrorAtMax)
            ? `${outcome.minErrorAtMax.toFixed(2)}%`
            : (Number.isFinite(outcome.totalError) ? `${outcome.totalError.toFixed(2)}%` : 'Infeasible');
          const badgeTitle = isIncomplete
            ? 'SEARCH INCOMPLETE — BOUNDARY NOT ESTABLISHED'
            : (rc ? 'INFEASIBLE — EXCEEDS CONSTRAINTS' : 'INFEASIBLE UNDER CONSTRAINTS');
          resultEl.innerHTML = `
            <div class="mc-header-row">
              <div class="mc-result-badge ${isIncomplete ? 'mc-badge-neutral' : 'mc-badge-infeasible'}">${badgeTitle}</div>
              ${certLineHtml}
            </div>
            ${renderRequestedNotice(rc)}
            ${unkHtml}
            <div class="table-responsive">
              <table class="max-consumption-table">
                <thead><tr><th>Metric</th><th>Result</th></tr></thead>
                <tbody>
                  <tr><td class="mc-metric">Ingredient</td><td class="mc-val">${esc(outcome.ingredientName)} (${esc(outcome.ingredientId)})</td></tr>
                  ${requestedRows}
                  <tr><td class="mc-metric">Production-consistent max</td><td class="mc-val mc-val-muted">—</td></tr>
                  ${renderSearchMetaRows()}
                  <tr><td class="mc-metric">Minimum achievable error</td><td class="mc-val">${esc(minErrStr)}</td></tr>
                  <tr><td class="mc-metric">Maximum allowed error</td><td class="mc-val">${threshPct}% (${evalCount}/7 active)</td></tr>
                  <tr><td class="mc-metric">Status</td><td class="mc-val">${esc(outcome.boundaryCertificationLabel || outcome.optimizationStatusLabel || 'Infeasible')} (${esc(outcome.limitingReason || 'CONSTRAINTS')})</td></tr>
                  <tr><td class="mc-metric">Limiting constraints</td><td class="mc-val">${limitsListHtml}</td></tr>
                </tbody>
              </table>
            </div>
            ${renderContributors(activeContributors, activeContribTotal)}
            ${renderBreakdownWithTitle(activeBreakdown, activeBreakdownTitle)}
            <div class="max-consumption-note">${esc(rc?.message || outcome.message || '')}</div>
          `;
          resultEl.className = `max-consumption-result ${isIncomplete ? 'mc-outcome-failure' : 'mc-outcome-infeasible'}`;
          return;
        }

        const isDiscreteOutcome = outcome.measurementMode === 'discrete';
        const maxQtyStr = isDiscreteOutcome
          ? formatServingLabel(outcome.maxQuantity, 2)
          : `${formatQuantity(outcome.maxQuantity)} ${esc(outcome.unit)}`;
        const recQtyStr = outcome.recommendedQuantity !== null && outcome.recommendedQuantity !== undefined
          ? (isDiscreteOutcome
            ? formatServingLabel(outcome.recommendedQuantity, 2)
            : `${formatQuantity(outcome.recommendedQuantity)} ${esc(outcome.unit)}`)
          : '—';
        const recNote = outcome.maxProducesMinError
          ? ' (matches maximum)'
          : (Number.isFinite(outcome.recommendedError) ? ` (${outcome.recommendedError.toFixed(2)}% error)` : '');
        const eqServRow = isDiscreteOutcome
          ? ''
          : `<tr><td class="mc-metric">Equivalent servings</td><td class="mc-val mc-val-muted">${outcome.equivalentServings.toFixed(2)}</td></tr>`;

        const errBeforeStr = formatErrVal(outcome.errorBeforeConsumption);
        const errAfterStr = formatErrVal(outcome.totalError);
        const errDeltaStr = (typeof outcome.errorDelta === 'number' && Number.isFinite(outcome.errorDelta))
          ? (outcome.errorDelta < -0.005
            ? `Improved by ${Math.abs(outcome.errorDelta).toFixed(2)}%`
            : (outcome.errorDelta > 0.005 ? `Worsened by ${outcome.errorDelta.toFixed(2)}%` : 'Unchanged'))
          : '—';
        const stageARow = (typeof outcome.errorAtMaxBeforeMin === 'number' && Number.isFinite(outcome.errorAtMaxBeforeMin) && Math.abs(outcome.errorAtMaxBeforeMin - outcome.totalError) > 0.01)
          ? `<tr><td class="mc-metric">Error at max (Stage A → Stage B)</td><td class="mc-val">${outcome.errorAtMaxBeforeMin.toFixed(2)}% → ${errAfterStr}</td></tr>`
          : '';

        const isOverallPass = rc ? rc.compatible : true;
        const badgeText = rc
          ? (rc.compatible ? 'FEASIBLE — CHECKED AMOUNT WITHIN LIMITS' : 'EXCEEDS LIMIT — CHECKED AMOUNT UNSAFE')
          : (outcome.boundaryCertification === 'SEARCH_INCOMPLETE'
            ? 'FEASIBLE — SEARCH INCOMPLETE'
            : (outcome.isExactBoundary === false ? 'FEASIBLE — APPROXIMATE MAXIMUM' : 'FEASIBLE — MAXIMUM QUANTITY'));
        const nonOptimalWarningHtml = outcome.isOptimal === false
          ? `<div class="mc-notice-box">Boundary note: ${esc(outcome.boundaryCertificationLabel || outcome.solverStatus || outcome.certification || 'NON_OPTIMAL')}.${outcome.isExactBoundary === false ? ' Continuous grid search cannot rule out a narrow feasible island smaller than the grid step.' : ''}</div>`
          : '';

        resultEl.innerHTML = `
          <div class="mc-header-row">
            <div class="mc-result-badge ${isOverallPass ? 'mc-badge-feasible' : 'mc-badge-infeasible'}">${badgeText}</div>
            ${certLineHtml}
          </div>
          ${renderRequestedNotice(rc)}
          ${nonOptimalWarningHtml}
          ${unkHtml}
          <div class="table-responsive">
            <table class="max-consumption-table">
              <thead><tr><th>Metric</th><th>Result</th></tr></thead>
              <tbody>
                <tr><td class="mc-metric">Ingredient</td><td class="mc-val">${esc(outcome.ingredientName)} (${esc(outcome.ingredientId)})</td></tr>
                ${requestedRows}
                <tr><td class="mc-metric">Maximum feasible quantity</td><td class="mc-val mc-val-primary">${maxQtyStr}</td></tr>
                ${eqServRow}
                ${renderSearchMetaRows()}
                <tr><td class="mc-metric">Recommended quantity</td><td class="mc-val">${recQtyStr}${esc(recNote)}</td></tr>
                <tr><td class="mc-metric">Aggregate error (before → after)</td><td class="mc-val">${esc(errBeforeStr)} → ${esc(errAfterStr)} · ${esc(errDeltaStr)}</td></tr>
                ${stageARow}
                <tr><td class="mc-metric">Maximum allowed error</td><td class="mc-val">${threshPct}% (${evalCount}/7 active)</td></tr>
                <tr><td class="mc-metric">${rc ? 'Requested within limits' : 'Feasible'}</td><td class="mc-val">${isOverallPass ? 'Yes' : 'No'}</td></tr>
                <tr><td class="mc-metric">Primary limit</td><td class="mc-val">${esc(outcome.limitingReason || '—')}</td></tr>
                <tr><td class="mc-metric">Limiting constraints</td><td class="mc-val">${limitsListHtml}</td></tr>
              </tbody>
            </table>
          </div>
          ${renderBoundaryVerificationBlock()}
          ${renderContributors(activeContributors, activeContribTotal)}
          ${renderBreakdownWithTitle(activeBreakdown, activeBreakdownTitle)}
          ${renderTradeoffTable(outcome.tradeoffPoints, outcome.maxQuantity, outcome.recommendedQuantity)}
          ${rc && !rc.compatible ? `<div class="max-consumption-note">${esc(rc.message)}</div>` : ''}
          ${noteHtml}
        `;
        resultEl.className = `max-consumption-result ${isOverallPass ? 'mc-outcome-feasible' : 'mc-outcome-infeasible'}`;
      });
    }
  },

  // ── COLLAPSIBLE SECTIONS ──

  /**
   * Major section identifiers that support independent expand/collapse.
   * Maps to the major sections/badges in the Solver tab.
   */
  COLLAPSIBLE_SECTION_IDS: [
    'targets-section',
    'weights-section',
    'custom-foods-section',
    'measured-food-section',
    'max-consumption-section',
    'results-section',
    'consumption-container',
    'stats-for-nerds-section'
  ],

  /**
   * Read the persisted collapse state for a section (true = collapsed, false = expanded).
   * Sensible default for first-time use: false (meal-planning sections expanded),
   * except 'stats-for-nerds-section' which is collapsed by default (true).
   * Checks the independent per-section localStorage key first, then falls back to aggregate key.
   */
  getCollapseState(sectionId) {
    try {
      const val = localStorage.getItem(`${COLLAPSE_KEY_PREFIX}${sectionId}`);
      if (val !== null) {
        return val === 'true' || val === '1' || val === 'collapsed';
      }
      const raw = localStorage.getItem(COLLAPSE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && sectionId in parsed) {
          return Boolean(parsed[sectionId]);
        }
      }
    } catch { /* storage unavailable */ }
    return sectionId === 'stats-for-nerds-section';
  },

  /**
   * Set collapse state for a section and persist across reloads and sessions.
   * Persists to both the section's independent key and the aggregate key.
   */
  setCollapseState(sectionId, isCollapsed) {
    try {
      localStorage.setItem(`${COLLAPSE_KEY_PREFIX}${sectionId}`, isCollapsed ? 'true' : 'false');
      let agg = {};
      try {
        const raw = localStorage.getItem(COLLAPSE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') agg = parsed;
        }
      } catch { }
      if (isCollapsed) {
        agg[sectionId] = true;
      } else {
        delete agg[sectionId];
      }
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(agg));
    } catch { /* quota exceeded or private mode */ }
  },

  /**
   * Toggle a section's collapse state, update DOM attributes and persist.
   * Returns the new collapsed boolean.
   */
  toggleSectionCollapse(sectionId) {
    if (sectionId === 'consumption-container') {
      const card = document.querySelector('#consumption-container .consumption-card');
      const header = document.querySelector('#consumption-container .consumption-header-row');
      if (!card) return false;
      const isCollapsed = card.classList.toggle('collapsed');
      if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      UI.setCollapseState(sectionId, isCollapsed);
      return isCollapsed;
    }

    const section = document.getElementById(sectionId);
    if (!section) return false;
    const isCollapsed = section.classList.toggle('collapsed');
    const header = section.querySelector('.section-header');
    if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    UI.setCollapseState(sectionId, isCollapsed);
    return isCollapsed;
  },

  /**
   * Initialize collapsible behavior on all major sections.
   * Adds 'collapsible' class, keyboard navigation, and restores persisted collapse states.
   * Safe to call multiple times (idempotent).
   */
  initCollapsibleSections() {
    UI.COLLAPSIBLE_SECTION_IDS.forEach(sectionId => {
      if (sectionId === 'consumption-container') return;

      const section = document.getElementById(sectionId);
      if (!section) return;

      const header = section.querySelector('.section-header');
      if (!header) return;

      // Ensure content is wrapped in smooth accordion container if not already
      let content = section.querySelector(':scope > .section-content');
      if (!content) {
        content = document.createElement('div');
        content.className = 'section-content';
        const inner = document.createElement('div');
        inner.className = 'section-content-inner';
        const toMove = Array.from(section.children).filter(el => el !== header && el !== content);
        toMove.forEach(el => inner.appendChild(el));
        content.appendChild(inner);
        section.appendChild(content);
      }

      if (header.dataset.collapseInit === '1') return;
      header.dataset.collapseInit = '1';

      header.classList.add('collapsible');
      header.setAttribute('role', 'button');
      header.setAttribute('tabindex', '0');

      header.addEventListener('click', (e) => {
        // Don't toggle when clicking interactive controls (buttons, links, inputs)
        if (e.target.closest('button, input, select, a')) return;
        UI.toggleSectionCollapse(sectionId);
      });

      header.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target.closest('button, input, select, a')) return;
          e.preventDefault();
          UI.toggleSectionCollapse(sectionId);
        }
      });
    });

    // Restore persisted states
    UI.restoreCollapseStates();
  },

  /**
   * Restore collapse states from localStorage for all collapsible sections.
   * Called on boot and after dynamic updates.
   */
  restoreCollapseStates() {
    UI.COLLAPSIBLE_SECTION_IDS.forEach(sectionId => {
      const isCollapsed = UI.getCollapseState(sectionId);
      if (sectionId === 'consumption-container') {
        const card = document.querySelector('#consumption-container .consumption-card');
        const header = document.querySelector('#consumption-container .consumption-header-row');
        if (card) card.classList.toggle('collapsed', isCollapsed);
        if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      } else {
        const section = document.getElementById(sectionId);
        if (!section) return;
        const header = section.querySelector('.section-header');
        section.classList.toggle('collapsed', isCollapsed);
        if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      }
    });
  },

  renderStatsForNerds({ solving = false } = {}) {
    const bodyEl = document.getElementById('stats-for-nerds-body');
    const statusEl = document.getElementById('sfn-header-status');
    const snapshot = getStatsForNerdsSnapshot(state);
    const activeSolving = solving || snapshot.isSolving;

    const fmtNum = (v, digits = 2) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : null);
    const fmtInt = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v)) : null);
    const fmtMs = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)} ms` : null);
    const fmtPct = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)}%` : null);
    const fmtTol = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toExponential(1) : null);

    const kv = (label, valueText, { cls = '', isHtml = false } = {}) => {
      const unavail = valueText === null || valueText === undefined || valueText === '';
      const disp = unavail ? 'Unavailable' : (isHtml ? String(valueText) : esc(String(valueText)));
      const valClass = `sfn-v${unavail ? ' is-unavailable' : ''}${cls ? ` ${cls}` : ''}`;
      return `<div class="sfn-kv"><span class="sfn-k">${esc(label)}</span><span class="${valClass}">${disp}</span></div>`;
    };

    const listBlock = (label, items, emptyText = 'None') => {
      const safeItems = Array.isArray(items) && items.length > 0 ? items : null;
      const body = safeItems
        ? `<ul class="sfn-list">${safeItems.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`
        : `<div class="sfn-banner-sub">${esc(emptyText)}</div>`;
      return `<div class="sfn-sublist-block"><div class="sfn-sublist-label">${esc(label)}</div>${body}</div>`;
    };

    if (statusEl) {
      statusEl.className = 'sfn-header-status';
      if (activeSolving) {
        statusEl.textContent = 'SOLVING...';
      } else if (!snapshot.hasSolveData) {
        statusEl.textContent = 'IDLE';
      } else if (snapshot.latestFailed) {
        statusEl.textContent = snapshot.latestAttempt?.performance?.finalStatus || 'FAILED';
        statusEl.classList.add('status-err');
      } else {
        const st = snapshot.displaySolve?.performance?.finalStatus || 'READY';
        statusEl.textContent = st;
      }
    }

    if (!bodyEl) return;

    if (!snapshot.hasSolveData && !activeSolving) {
      bodyEl.innerHTML = '<div class="sfn-empty">No optimization run recorded yet. Run OPTIMIZE MEAL PLAN to inspect solver specs, model dimensions, performance counters, and solution diagnostics.</div>';
      return;
    }

    const parts = [];

    if (activeSolving) {
      const started = snapshot.inProgressStartedAt ? ` (started ${snapshot.inProgressStartedAt})` : '';
      parts.push(`
        <div class="sfn-banner">
          <div class="sfn-banner-title">SOLVE IN PROGRESS</div>
          <div class="sfn-banner-sub">Live solver telemetry updating upon completion${esc(started)}.</div>
        </div>
      `);
    }

    if (snapshot.latestFailed && snapshot.latestAttempt) {
      const fail = snapshot.latestAttempt;
      const failStatus = fail.performance?.finalStatus || 'FAILED';
      const failReasons = [
        fail.debug?.terminationReason,
        ...(fail.debug?.errorMessages || []),
        ...(fail.debug?.infeasibilityDiagnostics || [])
      ].filter(Boolean);
      const uniqueReasons = Array.from(new Set(failReasons));
      parts.push(`
        <div class="sfn-banner sfn-banner-error">
          <div class="sfn-banner-title">LATEST ATTEMPT FAILED — ${esc(failStatus)}${fail.timestamp ? ` (${esc(fail.timestamp)})` : ''}</div>
          <div class="sfn-banner-sub">${esc(uniqueReasons.join('; ') || 'Solve failed without additional details.')}</div>
        </div>
      `);
    }

    const shown = snapshot.displaySolve || snapshot.latestAttempt;
    if (!shown) {
      bodyEl.innerHTML = parts.join('');
      return;
    }

    if (snapshot.preservedPreviousSolve) {
      const seqLabel = shown.solveSeq ? `#${shown.solveSeq}` : 'previous session';
      parts.push(`
        <div class="sfn-banner">
          <div class="sfn-banner-title">PRESERVED LAST SUCCESSFUL SOLVE (${esc(seqLabel)})</div>
          <div class="sfn-banner-sub">Showing diagnostics from the last successful solve${shown.timestamp ? ` at ${esc(shown.timestamp)}` : ''}.</div>
        </div>
      `);
    } else if (shown.source === 'persisted_session') {
      parts.push(`
        <div class="sfn-banner">
          <div class="sfn-banner-title">RESTORED SESSION RESULT</div>
          <div class="sfn-banner-sub">Loaded from saved browser session. Live solver tableau and timing metrics will populate on next SOLVE.</div>
        </div>
      `);
    }

    // 1. Solver Specifications
    const sp = shown.specs || {};
    const milp = sp.milpDetails;
    const milpSummary = milp
      ? `B&C: ${milp.branchAndCutActive ? 'ON' : 'OFF'} · MIR Cuts: ${milp.mirCutsEnabled ? 'ON' : 'OFF'} · Cycle Guard: ${milp.cycleDetectionEnabled ? 'ON' : 'OFF'}${milp.relaxIntegrality ? ' · Relaxed' : ''}`
      : null;
    const precText = fmtTol(sp.numericalPrecision)
      ? `${fmtTol(sp.numericalPrecision)} (${sp.precisionSource === 'runtime_tableau' ? 'tableau' : 'default'})`
      : null;
    const gapTolText = typeof sp.optimalityMipGapTolerance === 'number'
      ? `${sp.optimalityMipGapTolerance} (${(sp.optimalityMipGapTolerance * 100).toFixed(4)}%)`
      : null;
    const absGapTolText = typeof sp.optimalityMipAbsGapTolerance === 'number'
      ? `${sp.optimalityMipAbsGapTolerance}`
      : null;
    parts.push(`
      <div class="sfn-group" data-sfn-group="specs">
        <div class="sfn-group-title">Solver Specifications</div>
        <div class="sfn-grid">
          ${kv('Library', sp.libraryName)}
          ${kv('Library Version', sp.libraryVersion)}
          ${kv('Algorithm', sp.algorithm)}
          ${kv('Execution Threads', sp.threadConfig)}
          ${kv('Numerical Precision', precText)}
          ${kv('Feasibility Tolerance', fmtTol(sp.feasibilityTolerance))}
          ${kv('Integrality Tolerance', fmtTol(sp.integralityTolerance))}
          ${kv('MIP Rel Gap Tolerance', gapTolText)}
          ${kv('MIP Abs Gap Tolerance', absGapTolText)}
          ${kv('Timeout Limit', typeof sp.configuredTimeoutMs === 'number' && sp.configuredTimeoutMs > 0 ? `${sp.configuredTimeoutMs} ms` : (sp.configuredTimeoutMs === null ? null : 'None'))}
          ${kv('MILP Cut / B&C Config', milpSummary)}
        </div>
      </div>
    `);

    // 2. Model Dimensions
    const d = shown.dimensions;
    const varMix = d ? `${d.continuousVariables} cont / ${d.integerVariables} int / ${d.binaryVariables} bin` : null;
    const conMix = d ? `${d.equalityConstraints} eq / ${d.inequalityConstraints} ineq` : null;
    const ineqBounds = d ? `${d.minOnlyConstraints} min / ${d.maxOnlyConstraints} max / ${d.rangeConstraints} range` : null;
    const logicalMat = d?.logicalMatrixDimensions
      ? `${d.logicalMatrixDimensions} (${d.logicalDensity !== null ? `${(d.logicalDensity * 100).toFixed(2)}%` : 'Unavailable'})`
      : null;
    const tabMat = d?.tableauMatrixDimensions
      ? `${d.tableauMatrixDimensions}${d.tableauVars !== null ? ` (${d.tableauVars} vars)` : ''}`
      : null;
    const stage1DimSummary = d?.stage1
      ? `${d.stage1.totalConstraints} log / ${d.stage1.expandedConstraints ?? '—'} exp / ${d.stage1.tableauMatrixDimensions ?? '—'} tab / ${d.stage1.logicalNNZ} L-NNZ`
      : null;
    const stage2DimSummary = d?.stage2
      ? `${d.stage2.totalConstraints} log / ${d.stage2.expandedConstraints ?? '—'} exp / ${d.stage2.tableauMatrixDimensions ?? '—'} tab / ${d.stage2.logicalNNZ} L-NNZ`
      : null;
    parts.push(`
      <div class="sfn-group" data-sfn-group="dimensions">
        <div class="sfn-group-title">Model Dimensions</div>
        <div class="sfn-grid">
          ${kv('Total Variables', fmtInt(d?.totalVariables))}
          ${kv('Variables by Type', varMix)}
          ${kv('Logical Constraints', fmtInt(d?.totalConstraints))}
          ${kv('Equality / Inequality', conMix)}
          ${kv('Inequality Bounds', ineqBounds)}
          ${kv('Equality Splits', fmtInt(d?.equalityTransformations))}
          ${kv('Binary Bounds (z <= 1)', fmtInt(d?.binaryUpperBoundConstraints))}
          ${kv('Stage 1 Cap Constraints', fmtInt(d?.stage1CapConstraints))}
          ${kv('Objective Terms', fmtInt(d?.objectiveTerms))}
          ${kv('Logical NNZ', fmtInt(d?.logicalNNZ))}
          ${kv('Logical Matrix (Density)', logicalMat)}
          ${kv('Expanded Constraints', fmtInt(d?.expandedConstraints))}
          ${kv('Tableau Dimensions', tabMat)}
          ${kv('Cut Variables', fmtInt(d?.cutVariables))}
          ${kv('Tableau NNZ', fmtInt(d?.tableauNNZ))}
          ${kv('Tableau Density', d?.tableauDensity !== null && d?.tableauDensity !== undefined ? fmtPct(d.tableauDensity * 100) : null)}
          ${stage1DimSummary ? kv('Stage 1 Dimensions', stage1DimSummary) : ''}
          ${stage2DimSummary ? kv('Stage 2 Dimensions', stage2DimSummary) : ''}
        </div>
      </div>
    `);

    // 3. Optimization Configuration
    const cfg = shown.config || {};
    const nw = cfg.nutritionalWeights || {};
    const pen = cfg.penalties || {};
    const pc = cfg.preferenceCounts || {};
    const ac = cfg.availabilityCounts || {};
    const im = cfg.ingredientModes || {};
    const mc = cfg.mealConstraints || {};
    const weightsStr = `cal=${nw.calories}, pro=${nw.protein}, carb=${nw.carbs}, fat=${nw.fat}, rec=${nw.macroReconciliation}`;
    const penStr = `simp=${pen.simplicity}, qty=${pen.quantity}, bnd=${pen.boundaryExcess}`;
    const prefCountsStr = `pref=${pc.preferred ?? 0}, neu=${pc.neutral ?? 0}, non-pref=${pc.not_preferred ?? 0}`;
    const availStr = `norm=${ac.normal ?? 0}, low=${ac.low ?? 0}, lim=${ac.limited ?? 0}, out=${ac.out ?? 0}`;
    parts.push(`
      <div class="sfn-group" data-sfn-group="config">
        <div class="sfn-group-title">Optimization Configuration</div>
        <div class="sfn-grid">
          ${kv('Objective Sense / Var', `${cfg.objectiveSense || 'Minimize'} (${cfg.objectiveName || 'cost'})`)}
          ${kv('Objective Structure', cfg.objectiveFormulaHtml || formatMathHtml(cfg.objectiveFormula || ''), { isHtml: true })}
          ${kv('Nutritional Weights', weightsStr)}
          ${kv('Preference Weight', fmtNum(cfg.preferenceWeight, 2))}
          ${kv('Tie-Breaker Penalties', penStr)}
          ${kv('Preference Counts', prefCountsStr)}
          ${kv('Ingredient Modes', `${im.discrete ?? 0} discrete / ${im.continuous ?? 0} continuous`)}
          ${kv('Availability States', availStr)}
          ${kv('Meal Ingredient Cap', `[${mc.minIngredients ?? 1}, ${mc.maxIngredients ?? 4}] / meal`)}
          ${kv('Active Priority Tiers', fmtInt(cfg.activePriorityTiers))}
          ${kv('Error Threshold', cfg.currentErrorThreshold !== undefined ? `${cfg.currentErrorThreshold}%` : null)}
          ${kv('Micronutrient Opt', cfg.micronutrientOptimization ? `${cfg.micronutrientOptimization.enabled ? 'ON' : 'OFF'} (w=${cfg.micronutrientOptimization.weight})` : null)}
          ${kv('Locks & Custom Foods', `actuals=${cfg.lockedActualsCount ?? 0}, eaten=${cfg.lockedEatenCount ?? 0}, custom=${cfg.customFoodsCount ?? 0}`)}
        </div>
      </div>
    `);

    // 4. Solver Performance
    const p = shown.performance || {};
    const statusCls = p.finalStatus && (p.finalStatus.includes('FAIL') || p.finalStatus.includes('INFEASIBLE') || p.finalStatus.includes('ERROR') || p.finalStatus.includes('UNBOUNDED') || p.finalStatus.includes('INCOMPLETE') || p.finalStatus.includes('CYCLE')) ? 'is-err' : '';
    const bestBoundText = fmtNum(p.bestBound, 6)
      ? `${fmtNum(p.bestBound, 6)}${p.bestBoundNote ? ` (${p.bestBoundNote})` : ''}`
      : null;
    const rootRelGapText = typeof p.rootRelativeGap === 'number' && Number.isFinite(p.rootRelativeGap)
      ? `${p.rootRelativeGap.toFixed(4)}%`
      : null;
    const finalRelGapText = typeof p.relativeGap === 'number' && Number.isFinite(p.relativeGap)
      ? `${p.relativeGap.toFixed(4)}%`
      : null;
    const finalRelGapSymText = typeof p.relativeGapSym === 'number' && Number.isFinite(p.relativeGapSym)
      ? `${p.relativeGapSym.toFixed(4)}%`
      : null;
    const fmtStageSummary = (snap) => {
      if (!snap || typeof snap !== 'object') return null;
      const status = snap.certification || snap.solverStatus || 'UNKNOWN';
      const obj = fmtNum(snap.objective, 6) ?? '—';
      const bound = fmtNum(snap.bestBound, 6) ?? '—';
      const gap = typeof snap.relativeGap === 'number' && Number.isFinite(snap.relativeGap)
        ? `${snap.relativeGap.toFixed(4)}%`
        : '—';
      const open = snap.remainingOpenNodes ?? '—';
      return `${status} · obj=${obj} · bound=${bound} · gap=${gap} · open=${open}`;
    };
    const s1Summary = p.twoStage?.stage1 ? fmtStageSummary(p.twoStage.stage1) : null;
    const s2Summary = p.twoStage?.stage2 && !p.twoStage.stage2.skipped
      ? fmtStageSummary(p.twoStage.stage2)
      : null;
    const limitingStageText = p.twoStage?.enabled
      ? (p.limitingStage ?? p.twoStage.limitingStage ?? null)
      : null;
    const largerGapStageText = p.twoStage?.enabled
      ? (p.largerGapStage ?? p.twoStage.largerGapStage ?? 'Unavailable')
      : null;
    parts.push(`
      <div class="sfn-group" data-sfn-group="performance">
        <div class="sfn-group-title">Solver Performance</div>
        <div class="sfn-grid">
          ${kv('Final Status', p.finalStatus, { cls: statusCls })}
          ${kv('Certification', p.certification)}
          ${limitingStageText ? kv('Certification Limiting Stage', limitingStageText) : ''}
          ${largerGapStageText ? kv('Larger Relative Gap Stage', largerGapStageText) : ''}
          ${kv('Solver Exit Reason', p.solverTerminationReason)}
          ${kv('Gap Trigger', p.gapTrigger)}
          ${kv('Search Strategy', p.searchStrategy)}
          ${kv('Integrality Satisfied', p.isIntegral === null || p.isIntegral === undefined ? null : (p.isIntegral ? 'Yes' : 'No'))}
          ${kv('Model Build Time', fmtMs(p.modelBuildMs))}
          ${kv('Presolve Time', fmtMs(p.presolveMs))}
          ${kv('Optimization Time', fmtMs(p.optimizationMs))}
          ${kv('Time to First Incumbent', fmtMs(p.firstIncumbentMs))}
          ${kv('Extraction Time', fmtMs(p.extractionMs))}
          ${kv('Total Solve Time', fmtMs(p.totalSolveMs))}
          ${kv('Simplex LP Solves', fmtInt(p.simplexLPSolves))}
          ${kv('Simplex Pivots', fmtInt(p.simplexPivots))}
          ${kv('B&B Nodes Explored', fmtInt(p.branchAndBoundNodes))}
          ${kv('First Incumbent Node', fmtInt(p.firstIncumbentNode))}
          ${kv('Remaining Open Nodes', fmtInt(p.remainingOpenNodes))}
          ${kv('Cuts Generated', fmtInt(p.cutsGenerated))}
          ${kv('Cuts Accepted', fmtInt(p.cutsAccepted))}
          ${kv('Cut Constraints Applied', fmtInt(p.cutConstraintsApplied))}
          ${kv('Feasible Integer Solutions', fmtInt(p.feasibleIntegerSolutionsFound))}
          ${kv('Incumbent Improvements', fmtInt(p.incumbentImprovements))}
          ${kv('Incumbent Solutions', fmtInt(p.incumbentSolutions))}
          ${kv(p.twoStage?.enabled ? 'Best Objective Value (Stage 1 Nutrition)' : 'Best Objective Value', fmtNum(p.bestObjective, 6))}
          ${kv('Root LP Relaxation Bound', fmtNum(p.rootLpBound, 6))}
          ${kv('Root LP Relaxation Gap', rootRelGapText)}
          ${kv('Final Dual Bound', bestBoundText)}
          ${kv('Final Absolute Gap', typeof p.absoluteGap === 'number' && Number.isFinite(p.absoluteGap) ? p.absoluteGap.toExponential(3) : null)}
          ${kv('Symmetric Relative Gap', finalRelGapSymText)}
          ${kv(p.twoStage?.enabled ? 'Final MIP Optimality Gap (Stage 1 Nutrition)' : 'Final MIP Optimality Gap', finalRelGapText)}
          ${kv('Rel Gap Denominator', fmtNum(p.relGapDenom, 6))}
          ${s1Summary ? kv('Stage 1 (Nutrition)', s1Summary) : ''}
          ${s2Summary ? kv('Stage 2 (Preference / Tie-Breaker)', s2Summary) : ''}
        </div>
      </div>
    `);

    // 5. Nutritional Solution Diagnostics
    const sol = shown.solution;
    if (sol) {
      const t = sol.totals || {};
      const devs = sol.deviations || {};
      const fmtMacroDev = (k, unit) => {
        const dv = devs[k];
        if (!dv || dv.value === null || dv.value === undefined) return null;
        const sign = dv.percentage >= 0 ? '+' : '';
        return `${dv.value.toFixed(1)} / ${dv.target ?? '?'} ${unit} (${sign}${dv.percentage.toFixed(2)}%)`;
      };
      const fmtAddNut = (k, unit, digits = 1) => {
        const entry = t[k];
        if (!entry || entry.value === null || entry.value === undefined) return entry?.unknown ? 'Unknown' : null;
        return `${formatCleanNutrient(entry.value, digits)} ${unit}${entry.unknown ? ' (partial)' : ''}`;
      };
      const maxDevText = sol.maxIndividualDeviation?.macro
        ? `${sol.maxIndividualDeviation.macro}: ${sol.maxIndividualDeviation.pct >= 0 ? '+' : ''}${sol.maxIndividualDeviation.pct.toFixed(2)}%`
        : null;
      const prefContribText = sol.preferenceEnabled
        ? (sol.preferenceContribution !== null ? fmtNum(sol.preferenceContribution, 6) : null)
        : 'Disabled (weight = 0)';
      const ingQtyLines = (sol.selectedIngredients || []).map(item => {
        const desc = describeFoodQuantity(item, { knownIngredients: state.ingredients });
        return desc.mode === QUANTITY_MODES.DISCRETE
          ? `${item.name}: ${desc.text} (discrete)`
          : `${item.name}: ${desc.text} (${item.servings.toFixed(2)} serv, continuous)`;
      });

      parts.push(`
        <div class="sfn-group" data-sfn-group="solution">
          <div class="sfn-group-title">Nutritional Solution Diagnostics</div>
          <div class="sfn-grid">
            ${kv('Calories', fmtMacroDev('calories', 'kcal'))}
            ${kv('Protein', fmtMacroDev('protein', 'g'))}
            ${kv('Carbs', fmtMacroDev('carbs', 'g'))}
            ${kv('Fat', fmtMacroDev('fat', 'g'))}
            ${kv('Fiber', fmtAddNut('fiber', 'g', 1))}
            ${kv('Sodium', fmtAddNut('sodium', 'mg', 0))}
            ${kv('Potassium', fmtAddNut('potassium', 'mg', 0))}
            ${kv('Total Weighted Error', sol.totalError !== null ? `${sol.totalError.toFixed(2)}%` : null)}
            ${kv('Max Macro Deviation', maxDevText)}
            ${kv('Selected / Excluded', `${sol.selectedCount} selected / ${sol.excludedCount} excluded (${sol.outCount} out, ${sol.unusedAvailableCount} unused)`)}
            ${kv('Preference Contribution', prefContribText)}
          </div>
          ${listBlock('Solved Ingredient Quantities (Daily Aggregated)', ingQtyLines, 'No ingredients selected.')}
          ${listBlock('Binding / Nearly-Binding Constraints', sol.bindingConstraints, 'None within 1e-3 boundary tolerance.')}
          ${listBlock('Active Caps & Limits', sol.activeConstraints, 'No special availability or meal count caps active.')}
        </div>
      `);
    } else {
      parts.push(`
        <div class="sfn-group" data-sfn-group="solution">
          <div class="sfn-group-title">Nutritional Solution Diagnostics</div>
          <div class="sfn-banner-sub">Unavailable — no feasible nutritional solution for this solve.</div>
        </div>
      `);
    }

    // 6. Expandable Debug Outputs
    const dbg = shown.debug || {};
    const debugTextLines = [
      `Termination Reason: ${dbg.terminationReason || 'Unavailable'}`,
      `Model Construction: ${dbg.modelConstructionLog || 'Unavailable'}`,
      `Presolve: ${dbg.presolveOutput || 'Unavailable'}`,
      ...(dbg.initializationMessages?.length ? ['--- Init / Solver Messages ---', ...dbg.initializationMessages] : []),
      ...(dbg.optimizationLog?.length ? ['--- Optimization Log ---', ...dbg.optimizationLog] : []),
      ...(dbg.numericalWarnings?.length ? ['--- Numerical Warnings ---', ...dbg.numericalWarnings] : []),
      ...(dbg.constraintViolations?.length ? ['--- Constraint Residuals (>1e-5) ---', ...dbg.constraintViolations] : ['Constraint Residuals (>1e-5): None']),
      ...(dbg.infeasibilityDiagnostics?.length ? ['--- Infeasibility Diagnostics ---', ...dbg.infeasibilityDiagnostics] : []),
      ...(dbg.errorMessages?.length ? ['--- Errors ---', ...dbg.errorMessages] : [])
    ];
    if (snapshot.latestFailed && snapshot.preservedPreviousSolve && snapshot.latestAttempt?.debug) {
      const ld = snapshot.latestAttempt.debug;
      debugTextLines.push(
        '',
        '=== Latest Failed Attempt Debug ===',
        `Termination Reason: ${ld.terminationReason || 'Unavailable'}`,
        `Model Construction: ${ld.modelConstructionLog || 'Unavailable'}`,
        ...(ld.optimizationLog || []),
        ...(ld.infeasibilityDiagnostics || []),
        ...(ld.errorMessages || [])
      );
    }

    parts.push(`
      <details class="sfn-debug-details" id="sfn-debug-details">
        <summary class="sfn-debug-summary">Debug Outputs &amp; Diagnostics</summary>
        <div class="sfn-debug-content">
          <pre class="sfn-debug-pre">${esc(debugTextLines.join('\n'))}</pre>
        </div>
      </details>
    `);

    bodyEl.innerHTML = parts.join('');
  }
};
