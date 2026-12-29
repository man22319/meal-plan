import { ALL_NUTRIENTS, TARGET_MODES } from './nutrients.js';
import { formatPercent } from './formatters.js';
import { calculateTotalErrorDetails } from './nutrientError.js';

export const ERROR_TOLERANCE_EPS = 1e-7;
export const CONTRIBUTOR_MIN_PCT = 0.005;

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

export function buildSevenDimensionBreakdown(baselineTotals, baselineDevs, projectedTotals, projectedDevs) {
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
