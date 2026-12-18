// ══════════════════════════════════════════
// SEVERITY — Pure Graduated Nutritional Deviation Evaluation
// ══════════════════════════════════════════
// Pure, deterministic, zero I/O, never reads the system clock.
// Today's date is always injected via todayKey.
// Projections/scenarios are strictly arithmetic "what-if" baselines —
// never predictions of behavior or physiological effects.

import { ALL_NUTRIENTS, TARGET_MODES, resolveTargetMode } from './nutrients.js';
import {
  DEFAULT_SEVERITY_CONFIG,
  normalizeNutrientKey,
  resolveNutrientSeverityConfig
} from './severityConfig.js';
import { getWeekContext } from './weekContext.js';
import { parseDateToMs, formatDateStr } from './stats.js';

const DAY_MS = 86400000;

export const BOUNDARY_EPS = 1e-9;

export const SEVERITY_LEVELS = Object.freeze({
  NONE: 'none',
  MINOR: 'minor',
  MODERATE: 'moderate',
  SEVERE: 'severe'
});

export const SEVERITY_STATES = Object.freeze({
  UNAVAILABLE: 'unavailable',
  IN_PROGRESS: 'in_progress'
});

export const SEVERITY_RANK = Object.freeze({
  none: 0,
  minor: 1,
  moderate: 2,
  severe: 3
});

export const SEVERITY_LABELS = Object.freeze({
  none: 'Within tolerance',
  minor: 'Minor',
  moderate: 'Moderate',
  severe: 'Severe',
  in_progress: 'In progress',
  unavailable: 'Unavailable'
});

export const SEVERITY_ICONS = Object.freeze({
  none: '○',
  minor: '△',
  moderate: '▲',
  severe: '■',
  in_progress: '◔',
  unavailable: '—'
});

export const SEVERITY_CSS_CLASSES = Object.freeze({
  none: 'deviation-none',
  minor: 'deviation-minor',
  moderate: 'deviation-moderate',
  severe: 'deviation-severe',
  in_progress: 'deviation-in-progress',
  unavailable: 'deviation-unavailable'
});

export const WEEKLY_LABELS = Object.freeze({
  THIS_WEEK: 'This week (Mon-Sun)',
  WTD: 'Week to date (completed days)',
  SCENARIO: "Persistence scenario: today's intake so far repeated for the rest of the week.",
  PAST_WEEK_ACTUAL: 'Weekly average (actual)'
});

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function getEffectiveTargetModes(targetModes) {
  return targetModes && typeof targetModes === 'object' ? targetModes : null;
}

function maxSeverityLevel(...levels) {
  let best = SEVERITY_LEVELS.NONE;
  let bestRank = 0;
  for (const lvl of levels) {
    if (lvl && Object.prototype.hasOwnProperty.call(SEVERITY_RANK, lvl)) {
      const r = SEVERITY_RANK[lvl];
      if (r > bestRank) {
        bestRank = r;
        best = lvl;
      }
    }
  }
  return best;
}

/**
 * Normalizes a target into one of { exact, min, max, range } for violation() math.
 * Reuses the app's existing target model and mode resolution.
 * Invalid targets (missing, T/M/X/L <= 0, or range with L > U) return { valid: false }.
 *
 * @param {*} rawTarget - Number, { min, max } / { lower, upper }, or { value, mode/type }
 * @param {string} [nutrient='']
 * @param {object|string|null} [targetModes=null]
 * @returns {{ valid: boolean, mode: string|null, value: number|null, min: number|null, max: number|null, reason: string|null }}
 */
export function normalizeSeverityTarget(rawTarget, nutrient = '', targetModes = null) {
  if (rawTarget === null || rawTarget === undefined || rawTarget === '' || typeof rawTarget === 'boolean') {
    return { valid: false, mode: null, value: null, min: null, max: null, reason: 'missing_target' };
  }

  const canonicalNutrient = normalizeNutrientKey(nutrient);
  const resolveExplicitOrFallback = (explicitMode) => {
    if (explicitMode === TARGET_MODES.EXACT || explicitMode === TARGET_MODES.MIN ||
        explicitMode === TARGET_MODES.MAX || explicitMode === TARGET_MODES.RANGE) {
      return explicitMode;
    }
    if (explicitMode === 'minimum') return TARGET_MODES.MIN;
    if (explicitMode === 'maximum') return TARGET_MODES.MAX;
    if (typeof targetModes === 'string') {
      if (targetModes === TARGET_MODES.EXACT || targetModes === TARGET_MODES.MIN ||
          targetModes === TARGET_MODES.MAX || targetModes === TARGET_MODES.RANGE) {
        return targetModes;
      }
    }
    const modeMap = getEffectiveTargetModes(targetModes);
    if (modeMap && modeMap[canonicalNutrient]) {
      const m = modeMap[canonicalNutrient];
      if (m === TARGET_MODES.EXACT || m === TARGET_MODES.MIN ||
          m === TARGET_MODES.MAX || m === TARGET_MODES.RANGE) {
        return m;
      }
    }
    return canonicalNutrient ? resolveTargetMode(canonicalNutrient, modeMap) : TARGET_MODES.EXACT;
  };

  if (typeof rawTarget === 'number') {
    if (!Number.isFinite(rawTarget) || rawTarget <= 0) {
      return { valid: false, mode: resolveExplicitOrFallback(null), value: null, min: null, max: null, reason: 'invalid_target' };
    }
    const mode = resolveExplicitOrFallback(null);
    return { valid: true, mode, value: rawTarget, min: null, max: null, reason: null };
  }

  if (typeof rawTarget === 'object' && !Array.isArray(rawTarget)) {
    const rawMin = rawTarget.min !== undefined ? rawTarget.min : rawTarget.lower;
    const rawMax = rawTarget.max !== undefined ? rawTarget.max : rawTarget.upper;
    const hasMin = rawMin !== undefined && rawMin !== null && rawMin !== '';
    const hasMax = rawMax !== undefined && rawMax !== null && rawMax !== '';
    const explicitMode = rawTarget.mode || rawTarget.type || null;

    if (explicitMode === TARGET_MODES.RANGE || (hasMin && hasMax)) {
      const min = hasMin ? Number(rawMin) : NaN;
      const max = hasMax ? Number(rawMax) : NaN;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max <= 0 || min > max) {
        return { valid: false, mode: TARGET_MODES.RANGE, value: null, min: Number.isFinite(min) ? min : null, max: Number.isFinite(max) ? max : null, reason: 'invalid_target' };
      }
      return { valid: true, mode: TARGET_MODES.RANGE, value: null, min, max, reason: null };
    }

    if (hasMin && !hasMax) {
      const min = Number(rawMin);
      if (!Number.isFinite(min) || min <= 0) {
        return { valid: false, mode: TARGET_MODES.MIN, value: null, min: null, max: null, reason: 'invalid_target' };
      }
      return { valid: true, mode: TARGET_MODES.MIN, value: min, min: null, max: null, reason: null };
    }

    if (hasMax && !hasMin) {
      const max = Number(rawMax);
      if (!Number.isFinite(max) || max <= 0) {
        return { valid: false, mode: TARGET_MODES.MAX, value: null, min: null, max: null, reason: 'invalid_target' };
      }
      return { valid: true, mode: TARGET_MODES.MAX, value: max, min: null, max: null, reason: null };
    }

    if ('value' in rawTarget) {
      const val = rawTarget.value === null || rawTarget.value === undefined || rawTarget.value === ''
        ? NaN
        : Number(rawTarget.value);
      const mode = resolveExplicitOrFallback(explicitMode);
      if (!Number.isFinite(val) || val <= 0) {
        return { valid: false, mode, value: null, min: null, max: null, reason: 'invalid_target' };
      }
      return { valid: true, mode, value: val, min: null, max: null, reason: null };
    }
  }

  return { valid: false, mode: null, value: null, min: null, max: null, reason: 'invalid_target' };
}

/**
 * Single signed percentage violation function reused across daily, WTD,
 * scenario, and past-week evaluations:
 *   - exact T:     (V - T) / T * 100
 *   - minimum M:   0 if V >= M, else (V - M) / M * 100   (negative)
 *   - maximum X:   0 if V <= X, else (V - X) / X * 100   (positive)
 *   - range [L,U]: 0 if L <= V <= U; (V - L)/L*100 below; (V - U)/U*100 above
 *
 * Invalid target (T, M, X, or L <= 0, or L > U) or missing V -> unavailable.
 * Note: 0 is a valid value for V.
 *
 * @param {number|null|undefined} V
 * @param {*} rawTarget
 * @param {object} [options={}]
 * @returns {{
 *   available: boolean,
 *   value: number|null,
 *   absValue: number|null,
 *   mode: string|null,
 *   target: object|null,
 *   reason: string|null
 * }}
 */
export function violation(V, rawTarget, options = {}) {
  const { nutrient = '', targetModes = null, mode = null } = options;
  const target = normalizeSeverityTarget(rawTarget, nutrient, mode ?? targetModes);

  if (!target.valid) {
    return {
      available: false,
      value: null,
      absValue: null,
      mode: target.mode,
      target: null,
      reason: target.reason || 'invalid_target'
    };
  }

  if (!isFiniteNumber(V)) {
    return {
      available: false,
      value: null,
      absValue: null,
      mode: target.mode,
      target,
      reason: 'missing_value'
    };
  }

  let pct;
  if (target.mode === TARGET_MODES.EXACT) {
    pct = ((V - target.value) / target.value) * 100;
  } else if (target.mode === TARGET_MODES.MIN) {
    pct = V >= target.value ? 0 : ((V - target.value) / target.value) * 100;
  } else if (target.mode === TARGET_MODES.MAX) {
    pct = V <= target.value ? 0 : ((V - target.value) / target.value) * 100;
  } else if (target.mode === TARGET_MODES.RANGE) {
    if (V < target.min) {
      pct = ((V - target.min) / target.min) * 100;
    } else if (V > target.max) {
      pct = ((V - target.max) / target.max) * 100;
    } else {
      pct = 0;
    }
  } else {
    return {
      available: false,
      value: null,
      absValue: null,
      mode: target.mode,
      target,
      reason: 'invalid_target'
    };
  }

  // Normalize -0 to 0
  if (pct === 0 || Object.is(pct, -0)) pct = 0;

  return {
    available: true,
    value: pct,
    absValue: Math.abs(pct),
    mode: target.mode,
    target,
    reason: null
  };
}

/**
 * Classifies a signed violation percentage against threshold bounds.
 * Boundaries are inclusive to the LOWER severity, using 1e-9 epsilon
 * to avoid floating-point misclassification at exact boundaries:
 *   |v| <= minor_above      -> 'none'
 *   |v| <= moderate_above   -> 'minor'
 *   |v| <= severe_above     -> 'moderate'
 *   |v| >  severe_above     -> 'severe'
 *
 * @param {number|null|undefined} signedViolationPct
 * @param {{ minor_above: number, moderate_above: number, severe_above: number }} thresholds
 * @returns {'none'|'minor'|'moderate'|'severe'|'unavailable'}
 */
export function classifySeverity(signedViolationPct, thresholds) {
  if (!isFiniteNumber(signedViolationPct)) {
    return SEVERITY_STATES.UNAVAILABLE;
  }
  const absV = Math.abs(signedViolationPct);
  if (absV <= thresholds.minor_above + BOUNDARY_EPS) return SEVERITY_LEVELS.NONE;
  if (absV <= thresholds.moderate_above + BOUNDARY_EPS) return SEVERITY_LEVELS.MINOR;
  if (absV <= thresholds.severe_above + BOUNDARY_EPS) return SEVERITY_LEVELS.MODERATE;
  return SEVERITY_LEVELS.SEVERE;
}

function makeUnavailableComponent({ label = null, reason = 'missing_value', actual = null, target = null, eligible = false, eligibilityLabel = null } = {}) {
  return {
    label,
    state: SEVERITY_STATES.UNAVAILABLE,
    severity: null,
    severityContribution: SEVERITY_LEVELS.NONE,
    colored: false,
    isGated: false,
    eligible,
    eligibilityLabel,
    actual,
    target,
    violationPct: null,
    absViolationPct: null,
    colorState: SEVERITY_STATES.UNAVAILABLE,
    statusLabel: SEVERITY_LABELS.unavailable,
    icon: SEVERITY_ICONS.unavailable,
    cssClass: SEVERITY_CSS_CLASSES.unavailable,
    reason
  };
}

/**
 * Shared snapshot accessor used by adaptive replay, daily, and weekly evaluation.
 * A snapshot with eatenItemCount === 0 or an empty items array is treated as NO snapshot.
 * A recorded 0 for a nutrient inside a non-empty (or legacy totals-only) snapshot is a valid value.
 *
 * @param {object} intakeHistory
 * @param {string} dateKey
 * @param {string} nutrient
 * @returns {{ hasSnapshot: boolean, value: number|null, snapshot: object|null }}
 */
export function readSnapshotNutrientValue(intakeHistory, dateKey, nutrient) {
  if (!intakeHistory || typeof intakeHistory !== 'object') {
    return { hasSnapshot: false, value: null, snapshot: null };
  }
  if (!Object.prototype.hasOwnProperty.call(intakeHistory, dateKey) || !intakeHistory[dateKey]) {
    return { hasSnapshot: false, value: null, snapshot: null };
  }
  const snapshot = intakeHistory[dateKey];
  // Empty snapshot guard: eatenItemCount === 0 or empty items array -> treated as no snapshot
  if (snapshot.eatenItemCount === 0 || (Array.isArray(snapshot.items) && snapshot.items.length === 0)) {
    return { hasSnapshot: false, value: null, snapshot: null };
  }
  const totals = snapshot.totals && typeof snapshot.totals === 'object' ? snapshot.totals : null;
  if (!totals) {
    return { hasSnapshot: true, value: null, snapshot };
  }
  const raw = totals[nutrient];
  // Preserve recorded 0; null / undefined / non-finite remain null
  return {
    hasSnapshot: true,
    value: isFiniteNumber(raw) ? raw : null,
    snapshot
  };
}

function scaleThresholds(thresholds, factor) {
  return {
    minor_above: thresholds.minor_above * factor,
    moderate_above: thresholds.moderate_above * factor,
    severe_above: thresholds.severe_above * factor
  };
}

/**
 * Pure, deterministic asymmetric adaptive tolerance replay for a single nutrient.
 * Replays snapshot days strictly in [cutoffKey - lookback_days, cutoffKey).
 * Never reads the clock; never includes cutoffKey or any later day.
 *
 * Naming: deviation_load (D in [0, 1]), tightening / restoration.
 * Parameters are UNVALIDATED defaults (enabled = false by default).
 *
 * @param {object} params
 * @param {string} params.nutrient
 * @param {object} [params.intakeHistory={}]
 * @param {string} params.cutoffKey - Exclusive YYYY-MM-DD upper bound (e.g. todayKey for daily, Monday for weekly)
 * @param {*} [params.fallbackTarget=null]
 * @param {object|string|null} [params.targetModes=null]
 * @param {object} [params.config=DEFAULT_SEVERITY_CONFIG]
 * @returns {object}
 */
export function computeAdaptiveTolerance({
  nutrient,
  intakeHistory = {},
  cutoffKey = null,
  fallbackTarget = null,
  targetModes = null,
  config = DEFAULT_SEVERITY_CONFIG
}) {
  const canonicalNutrient = normalizeNutrientKey(nutrient);
  const resolvedCfg = resolveNutrientSeverityConfig(canonicalNutrient, config);
  const adaptiveCfg = resolvedCfg.adaptive;
  const baselineDaily = resolvedCfg.dailyThresholds;
  const baselineWeekly = resolvedCfg.weeklyThresholds;

  const baseResult = {
    enabled: adaptiveCfg.enabled,
    nutrient: canonicalNutrient,
    cutoffKey: cutoffKey || null,
    lookbackDays: adaptiveCfg.lookback_days,
    maxGapDays: adaptiveCfg.max_gap_days,
    minToleranceFactor: adaptiveCfg.min_tolerance_factor,
    tightenRate: adaptiveCfg.tighten_rate,
    restorationRate: adaptiveCfg.restoration_rate,
    restorationStreakDays: adaptiveCfg.restoration_streak_days,
    accumulateShortfall: adaptiveCfg.accumulate_shortfall,
    deviation_load: 0,
    tolerance_factor: 1,
    streak: 0,
    countedDays: 0,
    skippedDays: 0,
    gapResets: 0,
    baselineDailyThresholds: baselineDaily,
    baselineWeeklyThresholds: baselineWeekly,
    effectiveDailyThresholds: baselineDaily,
    effectiveWeeklyThresholds: baselineWeekly,
    summaryLine: null
  };

  if (!adaptiveCfg.enabled || !cutoffKey || !intakeHistory || typeof intakeHistory !== 'object') {
    return baseResult;
  }

  const cutoffMs = parseDateToMs(cutoffKey);
  if (!Number.isFinite(cutoffMs)) {
    return baseResult;
  }

  const windowStartKey = formatDateStr(cutoffMs - adaptiveCfg.lookback_days * DAY_MS);
  const candidateDates = Object.keys(intakeHistory)
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= windowStartKey && d < cutoffKey)
    .sort();

  const {
    minor_above: bMinor,
    moderate_above: bModerate,
    severe_above: bSevere
  } = baselineDaily;

  let D = 0; // deviation_load in [0, 1]
  let S = 0; // consecutive adherent streak
  let prevCountedMs = null;
  let countedDays = 0;
  let skippedDays = 0;
  let gapResets = 0;

  for (const dateKey of candidateDates) {
    const rec = readSnapshotNutrientValue(intakeHistory, dateKey, canonicalNutrient);
    if (!rec.hasSnapshot || rec.value === null) {
      skippedDays++;
      continue;
    }

    const snapTarget = rec.snapshot?.targets && Object.prototype.hasOwnProperty.call(rec.snapshot.targets, canonicalNutrient)
      ? rec.snapshot.targets[canonicalNutrient]
      : undefined;
    const hasSnapTarget = snapTarget !== undefined && snapTarget !== null && snapTarget !== '';
    const effectiveRawTarget = hasSnapTarget ? snapTarget : fallbackTarget;

    const snapModes = rec.snapshot?.targetModes && typeof rec.snapshot.targetModes === 'object'
      ? rec.snapshot.targetModes
      : targetModes;

    const v = violation(rec.value, effectiveRawTarget, {
      nutrient: canonicalNutrient,
      targetModes: snapModes
    });

    if (!v.available) {
      skippedDays++;
      continue;
    }

    const dayMs = parseDateToMs(dateKey);
    if (prevCountedMs !== null) {
      const gapDays = Math.round((dayMs - prevCountedMs) / DAY_MS);
      if (gapDays > adaptiveCfg.max_gap_days) {
        D = 0;
        S = 0;
        gapResets++;
      }
    }
    prevCountedMs = dayMs;
    countedDays++;

    const absV = v.absValue;
    if (absV <= bMinor + BOUNDARY_EPS) {
      // Adherent day
      S += 1;
      if (S >= adaptiveCfg.restoration_streak_days) {
        D = Math.max(0, D * (1 - adaptiveCfg.restoration_rate));
      }
    } else if (absV <= bModerate + BOUNDARY_EPS) {
      // Neutral band: D and S unchanged
    } else {
      // Violation day (|v| > b_moderate)
      const isShortfall = v.value < -BOUNDARY_EPS;
      if (isShortfall && !adaptiveCfg.accumulate_shortfall) {
        // Decision D: shortfall treated as Neutral when accumulate_shortfall is false
      } else {
        S = 0;
        const e = Math.min(1, (absV - bModerate) / (bSevere - bModerate));
        D = Math.min(1, D + adaptiveCfg.tighten_rate * e * (1 - D));
      }
    }
  }

  const tau = 1 - (1 - adaptiveCfg.min_tolerance_factor) * D;
  const effectiveDailyThresholds = scaleThresholds(baselineDaily, tau);
  const effectiveWeeklyThresholds = scaleThresholds(baselineWeekly, tau);
  const pctOfBaseline = (tau * 100).toFixed(1).replace(/\.0$/, '');
  const summaryLine = tau < 1 - BOUNDARY_EPS
    ? `Tolerance: ${pctOfBaseline}% of baseline for ${canonicalNutrient} (tightened after recent deviations)`
    : null;

  return {
    ...baseResult,
    deviation_load: D,
    tolerance_factor: tau,
    streak: S,
    countedDays,
    skippedDays,
    gapResets,
    effectiveDailyThresholds,
    effectiveWeeklyThresholds,
    summaryLine
  };
}

/**
 * Evaluates a single day's intake against its target.
 *
 * - Previous (finalized) day: both shortfalls and excesses are colored.
 * - Today (in progress): only irreversible violations (positive signed violation:
 *   over exact, over max, over range upper bound) are colored and feed severity.
 *   Negative violations (shortfalls) are displayed with the "in progress" treatment.
 *
 * @param {number|null|undefined} value
 * @param {*} rawTarget
 * @param {object} [options={}]
 * @returns {object}
 */
export function evaluateDailySeverity(value, rawTarget, options = {}) {
  const {
    isInProgress = false,
    nutrient = '',
    targetModes = null,
    mode = null,
    config = DEFAULT_SEVERITY_CONFIG,
    label = null,
    thresholds = null,
    intakeHistory = null,
    cutoffKey = null,
    dateKey = null
  } = options;

  const resolvedCfg = resolveNutrientSeverityConfig(nutrient, config);
  const adaptiveCutoff = cutoffKey || dateKey || null;
  const adaptive = (!thresholds && resolvedCfg.adaptive.enabled && intakeHistory && adaptiveCutoff)
    ? computeAdaptiveTolerance({
        nutrient,
        intakeHistory,
        cutoffKey: adaptiveCutoff,
        fallbackTarget: rawTarget,
        targetModes: mode ?? targetModes,
        config
      })
    : null;
  const effThresholds = thresholds || (adaptive ? adaptive.effectiveDailyThresholds : resolvedCfg.dailyThresholds);
  const v = violation(value, rawTarget, { nutrient, targetModes, mode });

  if (!v.available) {
    return {
      ...makeUnavailableComponent({
        label,
        reason: v.reason,
        actual: isFiniteNumber(value) ? value : null,
        target: v.target,
        eligible: false
      }),
      ...(adaptive ? { adaptive } : {})
    };
  }

  // Direction gate for an in-progress day: negative violation is reversible
  if (isInProgress && v.value < -BOUNDARY_EPS) {
    return {
      label,
      state: SEVERITY_STATES.IN_PROGRESS,
      severity: null,
      severityContribution: SEVERITY_LEVELS.NONE,
      colored: false,
      isGated: true,
      eligible: true,
      eligibilityLabel: null,
      actual: value,
      target: v.target,
      violationPct: v.value,
      absViolationPct: v.absValue,
      colorState: SEVERITY_STATES.IN_PROGRESS,
      statusLabel: SEVERITY_LABELS.in_progress,
      icon: SEVERITY_ICONS.in_progress,
      cssClass: SEVERITY_CSS_CLASSES.in_progress,
      reason: 'in_progress_shortfall',
      ...(adaptive ? { adaptive } : {})
    };
  }

  const severity = classifySeverity(v.value, effThresholds);
  return {
    label,
    state: 'evaluated',
    severity,
    severityContribution: severity,
    colored: severity !== SEVERITY_LEVELS.NONE,
    isGated: false,
    eligible: true,
    eligibilityLabel: null,
    actual: value,
    target: v.target,
    violationPct: v.value,
    absViolationPct: v.absValue,
    colorState: severity,
    statusLabel: SEVERITY_LABELS[severity],
    icon: SEVERITY_ICONS[severity],
    cssClass: SEVERITY_CSS_CLASSES[severity],
    reason: null,
    ...(adaptive ? { adaptive } : {})
  };
}

function resolveSnapshotOrFallbackTarget(snapshot, nutrient, fallbackTarget, targetModes) {
  const fromSnap = snapshot?.targets && Object.prototype.hasOwnProperty.call(snapshot.targets, nutrient)
    ? snapshot.targets[nutrient]
    : undefined;
  const hasSnapTarget = fromSnap !== undefined && fromSnap !== null && fromSnap !== '';
  const raw = hasSnapTarget ? fromSnap : fallbackTarget;
  const normalized = normalizeSeverityTarget(raw, nutrient, targetModes);
  return {
    raw,
    normalized,
    source: hasSnapTarget ? 'snapshot' : (normalized.valid ? 'fallback' : 'none')
  };
}

/**
 * Computes the effective weekly target from per-day targets over counted days.
 * When snapshots store per-day targets, uses the mean of those targets.
 *
 * @param {Array<{ normalized: object, source: string }>} targetEntries
 * @param {string} nutrient
 * @param {*} fallbackTarget
 * @param {object|null} targetModes
 * @returns {{ raw: *, normalized: object, source: 'snapshot_mean'|'fallback'|'mixed'|'none' }}
 */
function combineWeeklyTargets(targetEntries, nutrient, fallbackTarget, targetModes) {
  const validEntries = targetEntries.filter(e => e && e.normalized && e.normalized.valid);
  if (validEntries.length === 0) {
    const fb = normalizeSeverityTarget(fallbackTarget, nutrient, targetModes);
    return {
      raw: fallbackTarget,
      normalized: fb,
      source: fb.valid ? 'fallback' : 'none'
    };
  }

  const snapshotCount = validEntries.filter(e => e.source === 'snapshot').length;
  const source = snapshotCount === validEntries.length
    ? 'snapshot_mean'
    : (snapshotCount === 0 ? 'fallback' : 'mixed');

  const firstMode = validEntries[0].normalized.mode;
  const sameMode = validEntries.every(e => e.normalized.mode === firstMode);
  if (!sameMode) {
    // Mixed target modes cannot be meaningfully averaged; use fallback if valid, else invalid
    const fb = normalizeSeverityTarget(fallbackTarget, nutrient, targetModes);
    return { raw: fallbackTarget, normalized: fb, source: fb.valid ? 'fallback' : 'none' };
  }

  if (firstMode === TARGET_MODES.RANGE) {
    const meanMin = validEntries.reduce((s, e) => s + e.normalized.min, 0) / validEntries.length;
    const meanMax = validEntries.reduce((s, e) => s + e.normalized.max, 0) / validEntries.length;
    const raw = { min: meanMin, max: meanMax, mode: TARGET_MODES.RANGE };
    return {
      raw,
      normalized: normalizeSeverityTarget(raw, nutrient, targetModes),
      source
    };
  }

  const meanVal = validEntries.reduce((s, e) => s + e.normalized.value, 0) / validEntries.length;
  const raw = { value: meanVal, mode: firstMode };
  return {
    raw,
    normalized: normalizeSeverityTarget(raw, nutrient, targetModes),
    source
  };
}

function getExpectedSum(targetEntries) {
  if (!Array.isArray(targetEntries) || targetEntries.length === 0) return null;
  let sum = 0;
  for (const e of targetEntries) {
    if (!e || !e.normalized || !e.normalized.valid) return null;
    if (e.normalized.mode === TARGET_MODES.RANGE) {
      sum += (e.normalized.min + e.normalized.max) / 2;
    } else {
      sum += e.normalized.value;
    }
  }
  return sum;
}

/**
 * Evaluates a single nutrient over a calendar week (Mon-Sun) using the centralized
 * weekContext and single violation() function.
 *
 * @param {object} params
 * @param {string} params.nutrient - Canonical nutrient key (calories, protein, carbs, fat, fiber, sodium, potassium)
 * @param {object} [params.intakeHistory={}] - Map of YYYY-MM-DD -> intake snapshot
 * @param {string} params.todayKey - Injected local calendar date key (YYYY-MM-DD)
 * @param {string|null} [params.viewedWeekDateKey=null] - Optional date inside the viewed week (defaults to todayKey)
 * @param {number|null|undefined} [params.todayValueOverride] - Optional override for today's in-progress value
 * @param {*} [params.fallbackTarget=null] - Current daily target (used when snapshot lacks per-day target)
 * @param {object|string|null} [params.targetModes=null] - Target mode map or mode string
 * @param {object} [params.config=DEFAULT_SEVERITY_CONFIG] - Severity configuration
 * @returns {object}
 */
export function evaluateWeeklyNutrientSeverity({
  nutrient,
  intakeHistory = {},
  todayKey,
  viewedWeekDateKey = null,
  todayValueOverride = undefined,
  fallbackTarget = null,
  targetModes = null,
  config = DEFAULT_SEVERITY_CONFIG
}) {
  const canonicalNutrient = normalizeNutrientKey(nutrient);
  const weekCtx = getWeekContext(todayKey, viewedWeekDateKey);
  const resolvedCfg = resolveNutrientSeverityConfig(canonicalNutrient, config);
  const { min_days_for_weekly: minDays } = resolvedCfg;

  // Adaptive tolerance states:
  // - Weekly components use cutoff = weekStart (Monday), so the week's own days
  //   never tighten its own thresholds (past-week views are independent of todayKey).
  // - Today's daily evaluation uses cutoff = todayKey (exclusive).
  const weeklyAdaptive = computeAdaptiveTolerance({
    nutrient: canonicalNutrient,
    intakeHistory,
    cutoffKey: weekCtx.weekStart,
    fallbackTarget,
    targetModes,
    config
  });
  const dailyAdaptive = weekCtx.isCurrentWeek
    ? computeAdaptiveTolerance({
        nutrient: canonicalNutrient,
        intakeHistory,
        cutoffKey: weekCtx.todayKey,
        fallbackTarget,
        targetModes,
        config
      })
    : null;
  const dailyThresholds = dailyAdaptive ? dailyAdaptive.effectiveDailyThresholds : resolvedCfg.dailyThresholds;
  const weeklyThresholds = weeklyAdaptive.effectiveWeeklyThresholds;
  const adaptiveMeta = {
    enabled: resolvedCfg.adaptive.enabled,
    daily: dailyAdaptive,
    weekly: weeklyAdaptive
  };

  // Future week: nothing logged or evaluated yet
  if (weekCtx.isFutureWeek) {
    return {
      nutrient: canonicalNutrient,
      weekLabel: `${weekCtx.weekStart} to ${weekCtx.weekEnd}`,
      weekContext: weekCtx,
      config: resolvedCfg,
      adaptive: adaptiveMeta,
      k: null,
      n: 0,
      m: 0,
      excludedDayKeys: [],
      countedDayKeys: [],
      weeklyTarget: null,
      weeklyTargetSource: 'none',
      daily: makeUnavailableComponent({ reason: 'future_week' }),
      wtd: null,
      scenario: null,
      actualWeekly: null,
      cumulative: { actual: null, expected: null, deviation: null },
      finalState: SEVERITY_STATES.UNAVAILABLE,
      finalSeverity: null,
      finalColorState: SEVERITY_STATES.UNAVAILABLE,
      finalStatusLabel: SEVERITY_LABELS.unavailable,
      finalIcon: SEVERITY_ICONS.unavailable,
      finalCssClass: SEVERITY_CSS_CLASSES.unavailable
    };
  }

  // Gather previous-day observations (per-nutrient exclusion)
  const previousValues = [];
  const previousTargetEntries = [];
  const countedDayKeys = [];
  const excludedDayKeys = [];

  for (const dateKey of weekCtx.previousDayKeys) {
    const rec = readSnapshotNutrientValue(intakeHistory, dateKey, canonicalNutrient);
    if (rec.hasSnapshot && rec.value !== null) {
      previousValues.push(rec.value);
      countedDayKeys.push(dateKey);
      previousTargetEntries.push(
        resolveSnapshotOrFallbackTarget(rec.snapshot, canonicalNutrient, fallbackTarget, targetModes)
      );
    } else {
      excludedDayKeys.push(dateKey);
    }
  }

  const n = previousValues.length;
  const sumPrev = previousValues.reduce((acc, v) => acc + v, 0);

  // ── PAST (COMPLETE) WEEK ──
  if (weekCtx.isPastWeek) {
    const m = 7 - n;
    const weeklyTargetInfo = combineWeeklyTargets(previousTargetEntries, canonicalNutrient, fallbackTarget, targetModes);
    const label = m > 0
      ? `${WEEKLY_LABELS.PAST_WEEK_ACTUAL} (${m} day${m === 1 ? '' : 's'} excluded)`
      : WEEKLY_LABELS.PAST_WEEK_ACTUAL;

    if (n === 0) {
      const actualWeekly = makeUnavailableComponent({
        label,
        reason: 'no_data',
        eligible: false
      });
      return {
        nutrient: canonicalNutrient,
        weekLabel: `${weekCtx.weekStart} to ${weekCtx.weekEnd}`,
        weekContext: weekCtx,
        config: resolvedCfg,
        adaptive: adaptiveMeta,
        k: null,
        n: 0,
        m,
        excludedDayKeys,
        countedDayKeys,
        weeklyTarget: weeklyTargetInfo.normalized.valid ? weeklyTargetInfo.normalized : null,
        weeklyTargetSource: weeklyTargetInfo.source,
        daily: null,
        wtd: null,
        scenario: null,
        actualWeekly,
        cumulative: { actual: null, expected: null, deviation: null },
        finalState: SEVERITY_STATES.UNAVAILABLE,
        finalSeverity: null,
        finalColorState: SEVERITY_STATES.UNAVAILABLE,
        finalStatusLabel: SEVERITY_LABELS.unavailable,
        finalIcon: SEVERITY_ICONS.unavailable,
        finalCssClass: SEVERITY_CSS_CLASSES.unavailable
      };
    }

    const actualMean = sumPrev / n;
    const vActual = violation(actualMean, weeklyTargetInfo.raw, {
      nutrient: canonicalNutrient,
      targetModes
    });

    const actualWeekly = !vActual.available
      ? makeUnavailableComponent({
          label,
          reason: vActual.reason,
          actual: actualMean,
          target: vActual.target,
          eligible: false
        })
      : (() => {
          const sev = classifySeverity(vActual.value, weeklyThresholds);
          return {
            label,
            state: 'evaluated',
            severity: sev,
            severityContribution: sev,
            colored: sev !== SEVERITY_LEVELS.NONE,
            isGated: false,
            eligible: true,
            eligibilityLabel: null,
            actual: actualMean,
            target: vActual.target,
            violationPct: vActual.value,
            absViolationPct: vActual.absValue,
            excludedDays: m,
            colorState: sev,
            statusLabel: SEVERITY_LABELS[sev],
            icon: SEVERITY_ICONS[sev],
            cssClass: SEVERITY_CSS_CLASSES[sev],
            reason: null
          };
        })();

    const cumExpected = getExpectedSum(previousTargetEntries);
    const cumulative = {
      actual: sumPrev,
      expected: cumExpected,
      deviation: cumExpected !== null ? sumPrev - cumExpected : null,
      dayCount: n
    };

    const isAvail = actualWeekly.state === 'evaluated';
    return {
      nutrient: canonicalNutrient,
      weekLabel: `${weekCtx.weekStart} to ${weekCtx.weekEnd}`,
      weekContext: weekCtx,
      config: resolvedCfg,
      adaptive: adaptiveMeta,
      k: null,
      n,
      m,
      excludedDayKeys,
      countedDayKeys,
      weeklyTarget: weeklyTargetInfo.normalized.valid ? weeklyTargetInfo.normalized : null,
      weeklyTargetSource: weeklyTargetInfo.source,
      daily: null,
      wtd: null,
      scenario: null,
      actualWeekly,
      cumulative,
      finalState: isAvail ? 'evaluated' : SEVERITY_STATES.UNAVAILABLE,
      finalSeverity: isAvail ? actualWeekly.severity : null,
      finalColorState: isAvail ? actualWeekly.severity : SEVERITY_STATES.UNAVAILABLE,
      finalStatusLabel: actualWeekly.statusLabel,
      finalIcon: actualWeekly.icon,
      finalCssClass: actualWeekly.cssClass
    };
  }

  // ── CURRENT (IN-PROGRESS) WEEK ──
  const k = weekCtx.todayIndex; // 0..6
  const m = k - n;
  const todayRec = readSnapshotNutrientValue(intakeHistory, weekCtx.todayKey, canonicalNutrient);
  const todayVal = todayValueOverride !== undefined
    ? (isFiniteNumber(todayValueOverride) ? todayValueOverride : null)
    : (todayRec.hasSnapshot ? todayRec.value : null);

  const todayTargetInfo = resolveSnapshotOrFallbackTarget(
    todayRec.snapshot,
    canonicalNutrient,
    fallbackTarget,
    targetModes
  );

  // Weekly target averages per-day targets over counted previous days (or falls back to today/fallback)
  const weeklyTargetInfo = n > 0
    ? combineWeeklyTargets(previousTargetEntries, canonicalNutrient, fallbackTarget, targetModes)
    : todayTargetInfo.normalized.valid
      ? { raw: todayTargetInfo.raw, normalized: todayTargetInfo.normalized, source: todayTargetInfo.source === 'snapshot' ? 'snapshot_mean' : todayTargetInfo.source }
      : { raw: fallbackTarget, normalized: normalizeSeverityTarget(fallbackTarget, canonicalNutrient, targetModes), source: 'none' };

  // 1. Daily evaluation (today is always in progress)
  const daily = todayVal === null
    ? makeUnavailableComponent({
        label: 'Today (in progress)',
        reason: todayRec.hasSnapshot || todayValueOverride === null ? 'missing_today_value' : 'no_today_snapshot',
        target: todayTargetInfo.normalized.valid ? todayTargetInfo.normalized : null,
        eligible: false
      })
    : evaluateDailySeverity(todayVal, todayTargetInfo.raw, {
        isInProgress: true,
        nutrient: canonicalNutrient,
        targetModes,
        config,
        thresholds: dailyThresholds,
        label: 'Today (in progress)'
      });

  // 2. Week-to-date (completed days only)
  const weeklyEligible = n >= minDays;
  const insufficiencyLabel = `insufficient data (${n} of ${minDays})`;
  let wtd;
  if (n === 0) {
    wtd = makeUnavailableComponent({
      label: WEEKLY_LABELS.WTD,
      reason: 'no_completed_days',
      target: weeklyTargetInfo.normalized.valid ? weeklyTargetInfo.normalized : null,
      eligible: false,
      eligibilityLabel: insufficiencyLabel
    });
  } else {
    const wtdMean = sumPrev / n;
    const vWtd = violation(wtdMean, weeklyTargetInfo.raw, {
      nutrient: canonicalNutrient,
      targetModes
    });
    if (!vWtd.available) {
      wtd = makeUnavailableComponent({
        label: WEEKLY_LABELS.WTD,
        reason: vWtd.reason,
        actual: wtdMean,
        target: vWtd.target,
        eligible: false,
        eligibilityLabel: weeklyEligible ? null : insufficiencyLabel
      });
    } else if (!weeklyEligible) {
      wtd = {
        label: WEEKLY_LABELS.WTD,
        state: 'insufficient_data',
        severity: null,
        severityContribution: SEVERITY_LEVELS.NONE,
        colored: false,
        isGated: false,
        eligible: false,
        eligibilityLabel: insufficiencyLabel,
        actual: wtdMean,
        target: vWtd.target,
        violationPct: vWtd.value,
        absViolationPct: vWtd.absValue,
        colorState: SEVERITY_STATES.UNAVAILABLE,
        statusLabel: insufficiencyLabel,
        icon: SEVERITY_ICONS.unavailable,
        cssClass: SEVERITY_CSS_CLASSES.unavailable,
        reason: 'insufficient_days'
      };
    } else {
      const sev = classifySeverity(vWtd.value, weeklyThresholds);
      wtd = {
        label: WEEKLY_LABELS.WTD,
        state: 'evaluated',
        severity: sev,
        severityContribution: sev,
        colored: sev !== SEVERITY_LEVELS.NONE,
        isGated: false,
        eligible: true,
        eligibilityLabel: null,
        actual: wtdMean,
        target: vWtd.target,
        violationPct: vWtd.value,
        absViolationPct: vWtd.absValue,
        colorState: sev,
        statusLabel: SEVERITY_LABELS[sev],
        icon: SEVERITY_ICONS[sev],
        cssClass: SEVERITY_CSS_CLASSES[sev],
        reason: null
      };
    }
  }

  // 3. Persistence scenario: shown when n >= 1 and today's intake is numeric
  //    P = (sum(A_i) + (7 - k) * A_cur) / (7 - m)
  let scenario;
  if (n < 1 || todayVal === null) {
    scenario = makeUnavailableComponent({
      label: WEEKLY_LABELS.SCENARIO,
      reason: todayVal === null ? 'missing_today_value' : 'no_completed_days',
      target: weeklyTargetInfo.normalized.valid ? weeklyTargetInfo.normalized : null,
      eligible: false,
      eligibilityLabel: weeklyEligible ? null : insufficiencyLabel
    });
  } else {
    const P = (sumPrev + (7 - k) * todayVal) / (7 - m);
    const vScen = violation(P, weeklyTargetInfo.raw, {
      nutrient: canonicalNutrient,
      targetModes
    });
    if (!vScen.available) {
      scenario = makeUnavailableComponent({
        label: WEEKLY_LABELS.SCENARIO,
        reason: vScen.reason,
        actual: P,
        target: vScen.target,
        eligible: false,
        eligibilityLabel: weeklyEligible ? null : insufficiencyLabel
      });
    } else if (vScen.value < -BOUNDARY_EPS) {
      // Direction gate: negative scenario violation is uncolored and never feeds severity
      scenario = {
        label: WEEKLY_LABELS.SCENARIO,
        state: SEVERITY_STATES.IN_PROGRESS,
        severity: null,
        severityContribution: SEVERITY_LEVELS.NONE,
        colored: false,
        isGated: true,
        eligible: weeklyEligible,
        eligibilityLabel: weeklyEligible ? null : insufficiencyLabel,
        actual: P,
        target: vScen.target,
        violationPct: vScen.value,
        absViolationPct: vScen.absValue,
        colorState: SEVERITY_STATES.IN_PROGRESS,
        statusLabel: SEVERITY_LABELS.in_progress,
        icon: SEVERITY_ICONS.in_progress,
        cssClass: SEVERITY_CSS_CLASSES.in_progress,
        reason: 'gated_negative_scenario'
      };
    } else if (!weeklyEligible) {
      scenario = {
        label: WEEKLY_LABELS.SCENARIO,
        state: 'insufficient_data',
        severity: null,
        severityContribution: SEVERITY_LEVELS.NONE,
        colored: false,
        isGated: false,
        eligible: false,
        eligibilityLabel: insufficiencyLabel,
        actual: P,
        target: vScen.target,
        violationPct: vScen.value,
        absViolationPct: vScen.absValue,
        colorState: SEVERITY_STATES.UNAVAILABLE,
        statusLabel: insufficiencyLabel,
        icon: SEVERITY_ICONS.unavailable,
        cssClass: SEVERITY_CSS_CLASSES.unavailable,
        reason: 'insufficient_days'
      };
    } else {
      const sev = classifySeverity(vScen.value, weeklyThresholds);
      scenario = {
        label: WEEKLY_LABELS.SCENARIO,
        state: 'evaluated',
        severity: sev,
        severityContribution: sev,
        colored: sev !== SEVERITY_LEVELS.NONE,
        isGated: false,
        eligible: true,
        eligibilityLabel: null,
        actual: P,
        target: vScen.target,
        violationPct: vScen.value,
        absViolationPct: vScen.absValue,
        colorState: sev,
        statusLabel: SEVERITY_LABELS[sev],
        icon: SEVERITY_ICONS[sev],
        cssClass: SEVERITY_CSS_CLASSES[sev],
        reason: null
      };
    }
  }

  // Informational cumulative values (do not feed severity)
  const countedTargetEntries = todayVal !== null
    ? [...previousTargetEntries, todayTargetInfo]
    : previousTargetEntries;
  const cumCount = countedTargetEntries.length;
  const cumActual = cumCount > 0 ? sumPrev + (todayVal !== null ? todayVal : 0) : null;
  const cumExpected = getExpectedSum(countedTargetEntries);
  const cumulative = {
    actual: cumActual,
    expected: cumExpected,
    deviation: cumActual !== null && cumExpected !== null ? cumActual - cumExpected : null,
    dayCount: cumCount
  };

  // Combined final severity
  const anyActive = (
    daily.state === 'evaluated' ||
    daily.state === SEVERITY_STATES.IN_PROGRESS ||
    wtd.state === 'evaluated' ||
    scenario.state === 'evaluated'
  );

  if (!anyActive) {
    return {
      nutrient: canonicalNutrient,
      weekLabel: `${weekCtx.weekStart} to ${weekCtx.weekEnd}`,
      weekContext: weekCtx,
      config: resolvedCfg,
      adaptive: adaptiveMeta,
      k,
      n,
      m,
      excludedDayKeys,
      countedDayKeys,
      weeklyTarget: weeklyTargetInfo.normalized.valid ? weeklyTargetInfo.normalized : null,
      weeklyTargetSource: weeklyTargetInfo.source,
      daily,
      wtd,
      scenario,
      actualWeekly: null,
      cumulative,
      finalState: SEVERITY_STATES.UNAVAILABLE,
      finalSeverity: null,
      finalColorState: SEVERITY_STATES.UNAVAILABLE,
      finalStatusLabel: SEVERITY_LABELS.unavailable,
      finalIcon: SEVERITY_ICONS.unavailable,
      finalCssClass: SEVERITY_CSS_CLASSES.unavailable
    };
  }

  const finalSeverity = maxSeverityLevel(
    daily.severityContribution,
    wtd.severityContribution,
    scenario.severityContribution
  );

  return {
    nutrient: canonicalNutrient,
    weekLabel: `${weekCtx.weekStart} to ${weekCtx.weekEnd}`,
    weekContext: weekCtx,
    config: resolvedCfg,
    adaptive: adaptiveMeta,
    k,
    n,
    m,
    excludedDayKeys,
    countedDayKeys,
    weeklyTarget: weeklyTargetInfo.normalized.valid ? weeklyTargetInfo.normalized : null,
    weeklyTargetSource: weeklyTargetInfo.source,
    daily,
    wtd,
    scenario,
    actualWeekly: null,
    cumulative,
    finalState: 'evaluated',
    finalSeverity,
    finalColorState: finalSeverity,
    finalStatusLabel: SEVERITY_LABELS[finalSeverity],
    finalIcon: SEVERITY_ICONS[finalSeverity],
    finalCssClass: SEVERITY_CSS_CLASSES[finalSeverity]
  };
}

/**
 * Evaluates all seven canonical nutrients for a calendar week.
 */
export function evaluateWeeklyAllNutrients({
  intakeHistory = {},
  todayKey,
  viewedWeekDateKey = null,
  todayTotals = null,
  fallbackTargets = null,
  targetModes = null,
  config = DEFAULT_SEVERITY_CONFIG
}) {
  const weekContext = getWeekContext(todayKey, viewedWeekDateKey);
  const nutrients = {};
  for (const k of ALL_NUTRIENTS) {
    const todayValueOverride = todayTotals && Object.prototype.hasOwnProperty.call(todayTotals, k)
      ? todayTotals[k]
      : undefined;
    nutrients[k] = evaluateWeeklyNutrientSeverity({
      nutrient: k,
      intakeHistory,
      todayKey,
      viewedWeekDateKey,
      todayValueOverride,
      fallbackTarget: fallbackTargets?.[k] ?? null,
      targetModes,
      config
    });
  }
  return {
    label: WEEKLY_LABELS.THIS_WEEK,
    weekContext,
    nutrients
  };
}

/**
 * Pure per-row color-state decision for weekly severity components.
 * Returns the flags passed to getDeviationColor() without mutating the
 * component or altering its displayed signed value or hover label.
 *
 * Rules (in order):
 * 1. Missing/non-finite violationPct -> { unavailable: true, inProgress: false }
 * 2. isGated or state === 'in_progress' -> { unavailable: false, inProgress: true }
 * 3. eligible === false (insufficient_data) -> { unavailable: true, inProgress: false }
 * 4. Otherwise -> { unavailable: false, inProgress: false }
 *
 * @param {object|null|undefined} comp - Component from evaluateWeeklyNutrientSeverity
 * @returns {{ unavailable: boolean, inProgress: boolean }}
 */
export function resolveWeeklyComponentColorFlags(comp) {
  if (!comp || !isFiniteNumber(comp.violationPct)) {
    return { unavailable: true, inProgress: false };
  }
  if (comp.isGated || comp.state === SEVERITY_STATES.IN_PROGRESS) {
    return { unavailable: false, inProgress: true };
  }
  if (comp.eligible === false) {
    return { unavailable: true, inProgress: false };
  }
  return { unavailable: false, inProgress: false };
}
