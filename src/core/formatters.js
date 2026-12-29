// ══════════════════════════════════════════
// FORMATTERS — Pure Scalar, Date, Quantity & Target Formatting
// ══════════════════════════════════════════
// Lightweight, dependency-minimal formatting utilities shared across core and UI.

import { PRECISION } from './precision.js';
import {
  NUTRIENT_META,
  TARGET_MODES,
  formatCleanNutrient
} from './nutrients.js';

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
