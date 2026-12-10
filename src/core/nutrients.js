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
