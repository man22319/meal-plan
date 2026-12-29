// UI: formatting for plan adjustments
import { recalculateSolverResultMicros } from '../solver/solverResult.js';
import { formatNutrientTarget } from '../core/formatters.js';
import {
  ALL_NUTRIENTS,
  NUTRIENT_META,
  TARGET_MODES,
  formatCleanNutrient,
  normalizeTargetConfig
} from '../core/nutrients.js';

const PA_NUTRIENT_LABELS = Object.freeze({
  calories: 'Calories',
  protein: 'Protein',
  carbs: 'Carbs',
  fat: 'Fat',
  fiber: 'Fiber',
  sodium: 'Sodium',
  potassium: 'Potassium'
});

export function formatCompactObjInterval(interval) {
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
