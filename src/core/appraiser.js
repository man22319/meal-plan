// ══════════════════════════════════════════
// INGREDIENT APPRAISER — Multidimensional Nutritional Appraisal
// ══════════════════════════════════════════
// Pure module. No DOM or solver dependency.
//
// Evaluates ingredients across independent nutritional dimensions normalized to 0.00–1.00:
//   - Directional metrics use sigmoid normalization:
//       Higher preferred: S(x) = 1 / (1 + exp(-k * (x - x0)))
//       Lower preferred:  S(x) = 1 / (1 + exp(k * (x - x0)))
//   - Reference-range metrics (CD, FTD) use a normalized double-sigmoid peaking at target:
//       S_range(x) = [S_higher(x; k, rangeMin) * S_lower(x; k, rangeMax)] / P_max
//
// Design guarantees:
//   - No aggregate health score or overall ingredient rating.
//   - Intrinsic density metrics (per 100 kcal) are independent of serving quantity.
//   - Serving contribution metrics reflect the selected serving quantity.
//   - Missing data displays as N/A (never coerced to 0) and is distinguished from
//     genuinely inapplicable metrics (e.g., 0 kcal denominator or non-mass units).
//   - All thresholds are descriptive comparison heuristics, not clinical standards.

import { mathFrac, mathSymbol } from './mathRender.js';
import { convertQuantityToGrams } from './units.js';

/**
 * Parses a nutritional value strictly without turning missing/blank values into 0.
 *
 * @param {*} value - Raw field value
 * @param {object} [options]
 * @param {boolean} [options.requirePositive=false] - Require strictly > 0
 * @returns {number|null} Finite non-negative (or positive) number, or null if missing/invalid
 */
export function parseNutrientValue(value, { requirePositive = false } = {}) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num)) {
    return null;
  }
  if (requirePositive ? num <= 0 : num < 0) {
    return null;
  }
  return num;
}

/**
 * Sigmoid normalization where higher values receive higher scores:
 * S(x) = 1 / (1 + exp(-k * (x - x0)))
 *
 * @param {number} x - Measured value
 * @param {number} k - Positive steepness parameter
 * @param {number} x0 - Inflection midpoint (where S(x0) = 0.5)
 * @returns {number|null} Normalized score in [0, 1], or null for invalid inputs
 */
export function sigmoidHigher(x, k, x0) {
  if (!Number.isFinite(x) || !Number.isFinite(k) || !Number.isFinite(x0) || k <= 0) {
    return null;
  }
  const exponent = -k * (x - x0);
  if (exponent > 700) return 0;
  if (exponent < -700) return 1;
  const val = 1 / (1 + Math.exp(exponent));
  return Math.min(1, Math.max(0, val));
}

/**
 * Sigmoid normalization where lower values receive higher scores:
 * S(x) = 1 / (1 + exp(k * (x - x0)))
 *
 * @param {number} x - Measured value
 * @param {number} k - Positive steepness parameter
 * @param {number} x0 - Inflection midpoint (where S(x0) = 0.5)
 * @returns {number|null} Normalized score in [0, 1], or null for invalid inputs
 */
export function sigmoidLower(x, k, x0) {
  if (!Number.isFinite(x) || !Number.isFinite(k) || !Number.isFinite(x0) || k <= 0) {
    return null;
  }
  const exponent = k * (x - x0);
  if (exponent > 700) return 0;
  if (exponent < -700) return 1;
  const val = 1 / (1 + Math.exp(exponent));
  return Math.min(1, Math.max(0, val));
}

/**
 * Dispatches directional sigmoid scoring for 'higher' or 'lower' direction.
 *
 * @param {number} x - Measured value
 * @param {number} k - Positive steepness parameter
 * @param {number} x0 - Midpoint threshold
 * @param {'higher'|'lower'} [direction='higher'] - Scoring direction
 * @returns {number|null}
 */
export function sigmoid(x, k, x0, direction = 'higher') {
  if (direction === 'lower') {
    return sigmoidLower(x, k, x0);
  }
  if (direction === 'higher') {
    return sigmoidHigher(x, k, x0);
  }
  return null;
}

/**
 * Reference-range scoring function built from two directional sigmoids,
 * normalized so the maximum (1.00) occurs at the target midpoint (rangeMin + rangeMax) / 2
 * and declines smoothly as x moves away from the target in either direction.
 *
 * S_range(x) = [S_higher(x; k, rangeMin) * S_lower(x; k, rangeMax)] / P_max
 *
 * @param {number} x - Measured value
 * @param {object} params
 * @param {number} params.rangeMin - Lower bound of reference range
 * @param {number} params.rangeMax - Upper bound of reference range
 * @param {number} params.k - Positive steepness parameter
 * @returns {number|null} Normalized score in [0, 1], or null for invalid inputs
 */
export function referenceRangeScore(x, { rangeMin, rangeMax, k } = {}) {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(rangeMin) ||
    !Number.isFinite(rangeMax) ||
    !Number.isFinite(k) ||
    k <= 0 ||
    rangeMin > rangeMax
  ) {
    return null;
  }
  const sLow = sigmoidHigher(x, k, rangeMin);
  const sHigh = sigmoidLower(x, k, rangeMax);
  if (sLow === null || sHigh === null) return null;

  const halfWidth = (rangeMax - rangeMin) / 2;
  const peakFactor = sigmoidHigher(halfWidth, k, 0);
  if (peakFactor === null || peakFactor <= 0) return null;

  const pMax = peakFactor * peakFactor;
  return Math.min(1, Math.max(0, (sLow * sHigh) / pMax));
}

function formatNumber(num, decimals = 2) {
  if (!Number.isFinite(num)) return 'N/A';
  return num.toFixed(decimals);
}

/**
 * Centralized scoring parameter configuration for every appraisal metric.
 * All reference thresholds and steepness values are descriptive comparison heuristics
 * (not clinically validated health thresholds) and can be overridden via createAppraisalConfig().
 */
export const APPRAISAL_CONFIG = Object.freeze({
  proteinDensity: Object.freeze({
    id: 'proteinDensity',
    abbr: 'PD',
    name: 'Protein Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'higher',
    x0: 8.0,
    k: 0.30,
    rationale: 'Heuristic midpoint 8.0 g/100 kcal (32% of energy from protein) separates low-protein staples (~2–4 g/100 kcal) from protein-dense foods (10–25 g/100 kcal).'
  }),
  carbohydrateDensity: Object.freeze({
    id: 'carbohydrateDensity',
    abbr: 'CD',
    name: 'Carbohydrate Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'range',
    rangeMin: 8.0,
    rangeMax: 17.0,
    target: 12.5,
    k: 0.35,
    rationale: 'Heuristic reference range 8.0–17.0 g/100 kcal (target 12.5 g/100 kcal, ~32%–68% energy from carbohydrates) scores moderate carbohydrate density highest without rewarding either 0% or 100% carbohydrate concentration.'
  }),
  fiberDensity: Object.freeze({
    id: 'fiberDensity',
    abbr: 'FD',
    name: 'Fiber Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'higher',
    x0: 1.4,
    k: 1.2,
    rationale: 'Heuristic midpoint 1.4 g/100 kcal (~28 g per 2,000 kcal) distinguishes fiber-rich plant foods from refined carbohydrate sources.'
  }),
  fatDensity: Object.freeze({
    id: 'fatDensity',
    abbr: 'FTD',
    name: 'Fat Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'range',
    rangeMin: 2.0,
    rangeMax: 5.5,
    target: 3.75,
    k: 0.75,
    rationale: 'Heuristic reference range 2.0–5.5 g/100 kcal (target 3.75 g/100 kcal, ~18%–50% energy from fat) avoids penalizing moderate-fat foods while distinguishing pure-fat or near-zero-fat extremes.'
  }),
  caloricEfficiency: Object.freeze({
    id: 'caloricEfficiency',
    abbr: 'CE',
    name: 'Caloric Efficiency',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'higher',
    x0: 60.0,
    k: 0.035,
    rationale: 'Heuristic midpoint 60.0 g/100 kcal (~167 kcal/100 g) compares food mass per 100 kcal: higher values indicate greater physical food mass per calorie.'
  }),
  sodiumModeration: Object.freeze({
    id: 'sodiumModeration',
    abbr: 'NaD',
    name: 'Sodium Moderation',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'mg / 100 kcal',
    direction: 'lower',
    x0: 115.0,
    k: 0.015,
    rationale: 'Heuristic midpoint 115 mg/100 kcal (~2,300 mg per 2,000 kcal) assigns higher scores to lower sodium concentration per 100 kcal.'
  }),
  potassiumDensity: Object.freeze({
    id: 'potassiumDensity',
    abbr: 'KD',
    name: 'Potassium Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'mg / 100 kcal',
    direction: 'higher',
    x0: 170.0,
    k: 0.012,
    rationale: 'Heuristic midpoint 170 mg/100 kcal (~3,400 mg per 2,000 kcal) assigns higher scores to greater potassium concentration per 100 kcal.'
  }),
  proteinPerServing: Object.freeze({
    id: 'proteinPerServing',
    abbr: 'PS',
    name: 'Protein per Serving',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'g / serving',
    direction: 'higher',
    x0: 20.0,
    k: 0.14,
    rationale: 'Heuristic allocation reference 20.0 g/serving communicates how much protein the selected serving contributes toward a typical meal protein target.'
  }),
  carbohydratesPerServing: Object.freeze({
    id: 'carbohydratesPerServing',
    abbr: 'CS',
    name: 'Carbohydrates per Serving',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'g / serving',
    direction: 'higher',
    x0: 35.0,
    k: 0.08,
    rationale: 'Heuristic allocation reference 35.0 g/serving communicates carbohydrate allocation magnitude for the selected serving without treating lower carbs as healthier.'
  }),
  fatPerServing: Object.freeze({
    id: 'fatPerServing',
    abbr: 'FS',
    name: 'Fat per Serving',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'g / serving',
    direction: 'higher',
    x0: 12.0,
    k: 0.20,
    rationale: 'Heuristic allocation reference 12.0 g/serving communicates total fat allocation magnitude for the selected serving without treating lower fat as healthier.'
  }),
  servingCalorieFootprint: Object.freeze({
    id: 'servingCalorieFootprint',
    abbr: 'SCF',
    name: 'Serving Calorie Footprint',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'kcal / serving',
    direction: 'higher',
    x0: 250.0,
    k: 0.012,
    rationale: 'Heuristic allocation reference 250 kcal/serving communicates the energy share occupied by the selected serving within a meal budget.'
  })
});

/**
 * Builds a complete scoring configuration by merging per-metric parameter overrides
 * onto APPRAISAL_CONFIG without mutating defaults.
 *
 * @param {object} [overrides={}] - Map of metricId -> parameter overrides (x0, k, rangeMin, rangeMax, target)
 * @returns {object} Merged configuration map
 */
export function createAppraisalConfig(overrides = {}) {
  const merged = {};
  for (const [metricId, base] of Object.entries(APPRAISAL_CONFIG)) {
    const patch = overrides && typeof overrides === 'object' ? overrides[metricId] : null;
    if (!patch || typeof patch !== 'object') {
      merged[metricId] = base;
      continue;
    }

    const next = { ...base };
    if (Number.isFinite(patch.k) && patch.k > 0) {
      next.k = patch.k;
    }

    if (base.direction === 'range') {
      const hasMin = Number.isFinite(patch.rangeMin);
      const hasMax = Number.isFinite(patch.rangeMax);
      const hasTarget = Number.isFinite(patch.target);
      const hasTolerance = Number.isFinite(patch.tolerance) && patch.tolerance >= 0;

      if (hasMin && hasMax && patch.rangeMin <= patch.rangeMax) {
        next.rangeMin = patch.rangeMin;
        next.rangeMax = patch.rangeMax;
        next.target = hasTarget ? patch.target : (patch.rangeMin + patch.rangeMax) / 2;
      } else if (hasTarget && hasTolerance) {
        next.target = patch.target;
        next.rangeMin = patch.target - patch.tolerance;
        next.rangeMax = patch.target + patch.tolerance;
      } else if (hasTarget) {
        const halfWidth = (base.rangeMax - base.rangeMin) / 2;
        next.target = patch.target;
        next.rangeMin = patch.target - halfWidth;
        next.rangeMax = patch.target + halfWidth;
      } else {
        if (hasMin && patch.rangeMin <= next.rangeMax) next.rangeMin = patch.rangeMin;
        if (hasMax && patch.rangeMax >= next.rangeMin) next.rangeMax = patch.rangeMax;
        next.target = (next.rangeMin + next.rangeMax) / 2;
      }
    } else if (Number.isFinite(patch.x0)) {
      next.x0 = patch.x0;
    }

    merged[metricId] = Object.freeze(next);
  }
  return Object.freeze(merged);
}

/**
 * Resolves the active serving multiplier for serving contribution metrics.
 * Defaults to 1 declared serving. Supports explicit `servings` multiplier or
 * `servingQuantity` (which is divided by `ingredient.servingSize`).
 *
 * @param {object} ingredient
 * @param {object} [options={}]
 * @returns {{ valid: boolean, multiplier: number|null, reason?: string }}
 */
export function resolveServingMultiplier(ingredient, options = {}) {
  if (options.servings !== undefined && options.servings !== null && options.servings !== '') {
    const s = parseNutrientValue(options.servings);
    if (s === null) {
      return { valid: false, multiplier: null, reason: 'Invalid serving multiplier.' };
    }
    return { valid: true, multiplier: s };
  }

  if (options.servingQuantity !== undefined && options.servingQuantity !== null && options.servingQuantity !== '') {
    const qty = parseNutrientValue(options.servingQuantity);
    const baseSize = parseNutrientValue(ingredient?.servingSize, { requirePositive: true });
    if (qty === null) {
      return { valid: false, multiplier: null, reason: 'Invalid serving quantity.' };
    }
    if (baseSize === null) {
      return { valid: false, multiplier: null, reason: 'Missing or non-positive base serving size.' };
    }
    return { valid: true, multiplier: qty / baseSize };
  }

  if (ingredient?.selectedServings !== undefined && ingredient?.selectedServings !== null && ingredient?.selectedServings !== '') {
    const s = parseNutrientValue(ingredient.selectedServings);
    if (s === null) {
      return { valid: false, multiplier: null, reason: 'Invalid selected servings.' };
    }
    return { valid: true, multiplier: s };
  }

  return { valid: true, multiplier: 1 };
}

function resolveReferenceQuantity(ing) {
  const hasServingSize =
    ing?.servingSize !== undefined &&
    ing?.servingSize !== null &&
    !(typeof ing.servingSize === 'string' && ing.servingSize.trim() === '');
  if (hasServingSize) {
    return parseNutrientValue(ing.servingSize, { requirePositive: true });
  }
  const hasAmount =
    ing?.amount !== undefined &&
    ing?.amount !== null &&
    !(typeof ing.amount === 'string' && ing.amount.trim() === '');
  if (hasAmount) {
    return parseNutrientValue(ing.amount, { requirePositive: true });
  }
  return null;
}

function evaluatePer100Kcal(ing, fieldKey, fieldLabel, unit, decimals) {
  const value = parseNutrientValue(ing?.[fieldKey]);
  const calories = parseNutrientValue(ing?.calories);

  if (value === null) {
    return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: `Missing ${fieldLabel} data.` };
  }
  if (calories === null) {
    return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: 'Missing calorie data.' };
  }
  if (calories <= 0) {
    return { status: 'na', naStatus: 'inapplicable', rawValue: null, rawDisplay: 'N/A', naReason: 'Inapplicable for 0 kcal ingredients (per-100-kcal denominator is 0).' };
  }

  const x = (value / calories) * 100;
  return {
    status: 'ok',
    rawValue: x,
    rawDisplay: `${formatNumber(x, decimals)} ${unit} (${formatNumber(value, 1)} ÷ ${formatNumber(calories, 0)} kcal)`
  };
}

function evaluateServingNutrient(ing, fieldKey, fieldLabel, unit, decimals, options) {
  const baseValue = parseNutrientValue(ing?.[fieldKey]);
  if (baseValue === null) {
    return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: `Missing ${fieldLabel} data.` };
  }

  const multInfo = resolveServingMultiplier(ing, options);
  if (!multInfo.valid || multInfo.multiplier === null) {
    return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: multInfo.reason || 'Invalid serving selection.' };
  }

  const mult = multInfo.multiplier;
  const x = baseValue * mult;
  const baseServingSize = parseNutrientValue(ing?.servingSize, { requirePositive: true });
  const ingUnit = typeof ing?.unit === 'string' && ing.unit.trim() ? ing.unit.trim() : 'unit';
  const qtyText = baseServingSize !== null
    ? `${formatNumber(baseServingSize * mult, 1)} ${ingUnit}`
    : `${formatNumber(mult, 2)}× serving`;

  return {
    status: 'ok',
    rawValue: x,
    servingMultiplier: mult,
    rawDisplay: `${formatNumber(x, decimals)} ${unit.replace(' / serving', '')} for ${qtyText} (${formatNumber(mult, 2)}×)`
  };
}

/**
 * Authoritative metric catalog for multidimensional ingredient appraisal.
 * Used identically by scoring logic, the global appraisal key, and score detail drawers.
 */
export const APPRAISAL_METRICS = Object.freeze([
  // ── Intrinsic Quality (per 100 kcal, invariant to selected serving size) ──
  {
    id: 'proteinDensity',
    abbr: 'PD',
    name: 'Protein Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'higher',
    directionLabel: 'Higher values receive higher scores',
    rawFormula: 'x = (protein ÷ calories) × 100',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = ${mathFrac('protein', 'calories')} × 100</span>`,
    legendDescription: 'Grams of protein per 100 kcal',
    explanation: 'Measures protein concentration relative to calories (higher score = more protein per 100 kcal). Descriptive comparison heuristic.',
    evaluate(ing) {
      return evaluatePer100Kcal(ing, 'protein', 'protein', 'g / 100 kcal', 2);
    }
  },
  {
    id: 'carbohydrateDensity',
    abbr: 'CD',
    name: 'Carbohydrate Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'range',
    directionLabel: 'Values near the configured target range receive higher scores',
    rawFormula: 'x = (carbs_total ÷ calories) × 100',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = ${mathFrac('carbs<sub>total</sub>', 'calories')} × 100</span>`,
    legendDescription: 'Grams of carbohydrates per 100 kcal (target range)',
    explanation: 'Measures total carbohydrate concentration per 100 kcal against a configurable reference range; scores peak near target and decline toward either extreme.',
    evaluate(ing) {
      return evaluatePer100Kcal(ing, 'carbs', 'carbohydrate', 'g / 100 kcal', 2);
    }
  },
  {
    id: 'fiberDensity',
    abbr: 'FD',
    name: 'Fiber Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'higher',
    directionLabel: 'Higher values receive higher scores',
    rawFormula: 'x = (fiber_dietary ÷ calories) × 100',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = ${mathFrac('fiber<sub>dietary</sub>', 'calories')} × 100</span>`,
    legendDescription: 'Grams of dietary fiber per 100 kcal',
    explanation: 'Measures dietary fiber concentration per 100 kcal (higher score = more fiber per 100 kcal). Inapplicable for zero-carbohydrate ingredients.',
    evaluate(ing) {
      const fiber = parseNutrientValue(ing?.fiber);
      const carbs = parseNutrientValue(ing?.carbs);
      const calories = parseNutrientValue(ing?.calories);

      if (carbs === 0 && (fiber === null || fiber === 0)) {
        return {
          status: 'na',
          naStatus: 'inapplicable',
          rawValue: null,
          rawDisplay: 'N/A',
          naReason: 'Inapplicable for zero-carbohydrate ingredients.'
        };
      }
      if (fiber === null) {
        return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: 'Missing dietary fiber data.' };
      }
      if (calories === null) {
        return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: 'Missing calorie data.' };
      }
      if (calories <= 0) {
        return { status: 'na', naStatus: 'inapplicable', rawValue: null, rawDisplay: 'N/A', naReason: 'Inapplicable for 0 kcal ingredients (per-100-kcal denominator is 0).' };
      }
      const x = (fiber / calories) * 100;
      return {
        status: 'ok',
        rawValue: x,
        rawDisplay: `${formatNumber(x, 2)} g / 100 kcal (${formatNumber(fiber, 1)} ÷ ${formatNumber(calories, 0)} kcal)`
      };
    }
  },
  {
    id: 'fatDensity',
    abbr: 'FTD',
    name: 'Fat Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'range',
    directionLabel: 'Values near the configured target range receive higher scores',
    rawFormula: 'x = (fat_total ÷ calories) × 100',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = ${mathFrac('fat<sub>total</sub>', 'calories')} × 100</span>`,
    legendDescription: 'Grams of total fat per 100 kcal (target range)',
    explanation: 'Measures total fat concentration per 100 kcal against a configurable reference range; scores peak near target and decline toward either extreme.',
    evaluate(ing) {
      return evaluatePer100Kcal(ing, 'fat', 'fat', 'g / 100 kcal', 2);
    }
  },
  {
    id: 'caloricEfficiency',
    abbr: 'CE',
    name: 'Caloric Efficiency',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'g / 100 kcal',
    direction: 'higher',
    directionLabel: 'Higher values receive higher scores',
    rawFormula: 'x = (mass_g ÷ calories) × 100',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = ${mathFrac('mass<sub>g</sub>', 'calories')} × 100</span>`,
    legendDescription: 'Grams of food per 100 kcal',
    explanation: 'Measures physical food mass in grams per 100 kcal (higher score = more grams of food per 100 kcal). Requires mass units (g, kg, mg), or volume units (mL, L) with known density (g/mL).',
    evaluate(ing) {
      const calories = parseNutrientValue(ing?.calories);
      const servingQty = resolveReferenceQuantity(ing);
      const rawUnit = typeof ing?.unit === 'string' ? ing.unit.trim() : '';

      if (servingQty === null) {
        return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: 'Missing or non-positive ingredient mass/serving size.' };
      }
      const massConv = convertQuantityToGrams(servingQty, rawUnit, { density: ing?.density });
      if (!massConv.ok) {
        if (massConv.reason === 'missing_density') {
          return {
            status: 'na',
            naStatus: 'inapplicable',
            rawValue: null,
            rawDisplay: 'N/A',
            naReason: `Inapplicable: volume unit ("${massConv.rawUnit}") requires ingredient density (g/mL) to compute mass-based Caloric Efficiency (g / 100 kcal).`
          };
        }
        if (massConv.reason === 'invalid_density') {
          return {
            status: 'na',
            naStatus: 'missing',
            rawValue: null,
            rawDisplay: 'N/A',
            naReason: `Invalid ingredient density for volume unit ("${massConv.rawUnit}"); density must be a positive number (g/mL).`
          };
        }
        return {
          status: 'na',
          naStatus: 'inapplicable',
          rawValue: null,
          rawDisplay: 'N/A',
          naReason: `Inapplicable: requires mass unit (g, kg, mg) or volume unit (mL, L) with density; found "${massConv.rawUnit || 'none'}".`
        };
      }
      if (calories === null) {
        return { status: 'na', naStatus: 'missing', rawValue: null, rawDisplay: 'N/A', naReason: 'Missing calorie data.' };
      }
      if (calories <= 0) {
        return { status: 'na', naStatus: 'inapplicable', rawValue: null, rawDisplay: 'N/A', naReason: 'Inapplicable for 0 kcal ingredients (per-100-kcal denominator is 0).' };
      }
      const x = (massConv.grams / calories) * 100;
      const rawDisplay = massConv.usedDensity
        ? `${formatNumber(x, 1)} g / 100 kcal (${formatNumber(massConv.grams, 1)} g from ${formatNumber(massConv.volumeMl, 1)} mL × ${massConv.density} g/mL ÷ ${formatNumber(calories, 0)} kcal)`
        : `${formatNumber(x, 1)} g / 100 kcal (${formatNumber(massConv.grams, 1)} g ÷ ${formatNumber(calories, 0)} kcal)`;
      return {
        status: 'ok',
        rawValue: x,
        rawDisplay
      };
    }
  },
  {
    id: 'sodiumModeration',
    abbr: 'NaD',
    name: 'Sodium Moderation',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'mg / 100 kcal',
    direction: 'lower',
    directionLabel: 'Lower values receive higher scores',
    rawFormula: 'x = (sodium_mg ÷ calories) × 100',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = ${mathFrac('Na<sub>mg</sub>', 'calories')} × 100</span>`,
    legendDescription: 'Milligrams of sodium per 100 kcal (lower = higher score)',
    explanation: 'Measures sodium concentration per 100 kcal (lower sodium per calorie receives a higher moderation score).',
    evaluate(ing) {
      return evaluatePer100Kcal(ing, 'sodium', 'sodium', 'mg / 100 kcal', 1);
    }
  },
  {
    id: 'potassiumDensity',
    abbr: 'KD',
    name: 'Potassium Density',
    category: 'intrinsic',
    categoryLabel: 'Intrinsic Quality',
    unit: 'mg / 100 kcal',
    direction: 'higher',
    directionLabel: 'Higher values receive higher scores',
    rawFormula: 'x = (potassium_mg ÷ calories) × 100',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = ${mathFrac('K<sub>mg</sub>', 'calories')} × 100</span>`,
    legendDescription: 'Milligrams of potassium per 100 kcal',
    explanation: 'Measures potassium concentration per 100 kcal (higher score = more potassium per 100 kcal).',
    evaluate(ing) {
      return evaluatePer100Kcal(ing, 'potassium', 'potassium', 'mg / 100 kcal', 1);
    }
  },

  // ── Serving Contribution (scales with selected serving quantity) ──
  {
    id: 'proteinPerServing',
    abbr: 'PS',
    name: 'Protein per Serving',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'g / serving',
    direction: 'higher',
    directionLabel: 'Higher contribution per serving yields a higher allocation score',
    rawFormula: 'x = protein_base × servings',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = protein<sub>base serv</sub> × servings</span>`,
    legendDescription: 'Grams of protein in the selected serving',
    explanation: 'Communicates absolute protein contribution for the selected serving quantity relative to the allocation reference; does not measure protein density.',
    evaluate(ing, options) {
      return evaluateServingNutrient(ing, 'protein', 'protein', 'g / serving', 1, options);
    }
  },
  {
    id: 'carbohydratesPerServing',
    abbr: 'CS',
    name: 'Carbohydrates per Serving',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'g / serving',
    direction: 'higher',
    directionLabel: 'Higher contribution per serving yields a higher allocation score',
    rawFormula: 'x = carbs_base × servings',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = carbs<sub>base serv</sub> × servings</span>`,
    legendDescription: 'Grams of carbohydrates in the selected serving',
    explanation: 'Communicates absolute carbohydrate allocation for the selected serving quantity relative to the reference; higher or lower scores reflect portion contribution, not healthfulness.',
    evaluate(ing, options) {
      return evaluateServingNutrient(ing, 'carbs', 'carbohydrate', 'g / serving', 1, options);
    }
  },
  {
    id: 'fatPerServing',
    abbr: 'FS',
    name: 'Fat per Serving',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'g / serving',
    direction: 'higher',
    directionLabel: 'Higher contribution per serving yields a higher allocation score',
    rawFormula: 'x = fat_base × servings',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = fat<sub>base serv</sub> × servings</span>`,
    legendDescription: 'Grams of total fat in the selected serving',
    explanation: 'Communicates absolute fat allocation for the selected serving quantity relative to the reference; higher or lower scores reflect portion contribution, not healthfulness.',
    evaluate(ing, options) {
      return evaluateServingNutrient(ing, 'fat', 'fat', 'g / serving', 1, options);
    }
  },
  {
    id: 'servingCalorieFootprint',
    abbr: 'SCF',
    name: 'Serving Calorie Footprint',
    category: 'serving',
    categoryLabel: 'Serving Contribution',
    unit: 'kcal / serving',
    direction: 'higher',
    directionLabel: 'Higher kcal per serving yields a higher allocation score',
    rawFormula: 'x = kcal_base × servings',
    rawFormulaHtml: `<span class="math-expr"><var>x</var> = kcal<sub>base serv</sub> × servings</span>`,
    legendDescription: 'Kilocalories in the selected serving',
    explanation: 'Communicates the calorie budget share occupied by the selected serving quantity relative to the allocation reference.',
    evaluate(ing, options) {
      return evaluateServingNutrient(ing, 'calories', 'calorie', 'kcal / serving', 0, options);
    }
  }
]);

function buildScoringMeta(metricConfig, rawValue, score) {
  const xStr = rawValue !== null ? formatNumber(rawValue, 2) : 'x';

  if (metricConfig.direction === 'range') {
    const { rangeMin, rangeMax, target, k } = metricConfig;
    const scoringFormula = 'S(x) = [S_higher(x; k, min) × S_lower(x; k, max)] / P_max';
    const scoringFormulaHtml = `<span class="math-expr">${mathSymbol('S')}(<var>x</var>) = ${mathFrac(`${mathSymbol('S', 'higher')}(<var>x</var>; <var>k</var>, min) × ${mathSymbol('S', 'lower')}(<var>x</var>; <var>k</var>, max)`, mathSymbol('P', 'max'))}</span>`;
    const paramsDisplay = `target = ${target} ${metricConfig.unit} (range ${rangeMin}–${rangeMax} ${metricConfig.unit}) · k = ${k}`;
    const scoringEvaluated = score !== null
      ? `S(${xStr}) = ${score.toFixed(3)} (target ${target}, range ${rangeMin}–${rangeMax}, k=${k})`
      : 'N/A';
    return {
      scoringFormula,
      scoringFormulaHtml,
      params: { rangeMin, rangeMax, target, k },
      paramsDisplay,
      scoringEvaluated
    };
  }

  const { x0, k, direction } = metricConfig;
  const scoringFormula = direction === 'lower'
    ? 'S(x) = 1 / (1 + exp(k × (x − x₀)))'
    : 'S(x) = 1 / (1 + exp(-k × (x − x₀)))';
  const signSymbol = direction === 'lower' ? '' : '−';
  const scoringFormulaHtml = `<span class="math-expr">${mathSymbol('S')}(<var>x</var>) = ${mathFrac('1', `1 + exp(${signSymbol}<var>k</var>(<var>x</var> − <var>x</var><sub>0</sub>))`)}</span>`;
  const signExpr = direction === 'lower' ? `${k}` : `−${k}`;
  const paramsDisplay = `x₀ = ${x0} ${metricConfig.unit} · k = ${k}`;
  const paramsDisplayHtml = `<span class="math-expr"><var>x</var><sub>0</sub> = ${x0} ${metricConfig.unit}</span> <span class="math-param-sep"></span> <span class="math-expr"><var>k</var> = ${k}</span>`;
  const scoringEvaluated = score !== null
    ? `S(${xStr}) = 1 / (1 + exp(${signExpr} × (${xStr} − ${x0}))) = ${score.toFixed(3)}`
    : 'N/A';
  const scoringEvaluatedHtml = score !== null
    ? `<span class="math-expr">${mathSymbol('S')}(${xStr}) = ${mathFrac('1', `1 + exp(${signExpr} × (${xStr} − ${x0}))`)} = ${score.toFixed(3)}</span>`
    : 'N/A';

  return {
    scoringFormula,
    scoringFormulaHtml,
    params: { x0, k },
    paramsDisplay,
    paramsDisplayHtml,
    scoringEvaluated,
    scoringEvaluatedHtml
  };
}

/**
 * Evaluates a single appraisal metric for an ingredient.
 *
 * @param {object} ingredient
 * @param {object} metric - Entry from APPRAISAL_METRICS
 * @param {object} [options={}] - { servings, servingQuantity, config }
 * @returns {object} Complete inspectable appraisal result for this metric
 */
export function evaluateMetric(ingredient, metric, options = {}) {
  const activeConfig = options.config || APPRAISAL_CONFIG;
  const metricConfig = activeConfig[metric.id] || APPRAISAL_CONFIG[metric.id];
  const evalOutcome = metric.evaluate(ingredient, options);

  if (evalOutcome.status !== 'ok' || evalOutcome.rawValue === null) {
    const meta = buildScoringMeta(metricConfig, null, null);
    const reason = evalOutcome.naReason || 'Missing nutritional data.';
    return {
      id: metric.id,
      abbr: metric.abbr,
      name: metric.name,
      category: metric.category,
      categoryLabel: metric.categoryLabel,
      unit: metric.unit,
      score: null,
      displayScore: 'N/A',
      tier: 'na',
      naStatus: evalOutcome.naStatus || 'missing',
      naReason: reason,
      rawValue: null,
      rawDisplay: 'N/A',
      rawFormula: metric.rawFormula,
      rawFormulaHtml: metric.rawFormulaHtml,
      scoringFormula: meta.scoringFormula,
      scoringFormulaHtml: meta.scoringFormulaHtml,
      scoringEvaluated: `N/A — ${reason}`,
      scoringEvaluatedHtml: `N/A — ${reason}`,
      params: meta.params,
      paramsDisplay: meta.paramsDisplay,
      paramsDisplayHtml: meta.paramsDisplayHtml || meta.paramsDisplay,
      direction: metricConfig.direction,
      directionLabel: metric.directionLabel,
      explanation: metric.explanation,
      rationale: metricConfig.rationale,
      servingMultiplier: null
    };
  }

  let score = null;
  if (metricConfig.direction === 'range') {
    score = referenceRangeScore(evalOutcome.rawValue, metricConfig);
  } else {
    score = sigmoid(evalOutcome.rawValue, metricConfig.k, metricConfig.x0, metricConfig.direction);
  }

  if (score === null) {
    const meta = buildScoringMeta(metricConfig, null, null);
    return {
      id: metric.id,
      abbr: metric.abbr,
      name: metric.name,
      category: metric.category,
      categoryLabel: metric.categoryLabel,
      unit: metric.unit,
      score: null,
      displayScore: 'N/A',
      tier: 'na',
      naStatus: 'inapplicable',
      naReason: 'Invalid numerical input or scoring parameter.',
      rawValue: null,
      rawDisplay: 'N/A',
      rawFormula: metric.rawFormula,
      rawFormulaHtml: metric.rawFormulaHtml,
      scoringFormula: meta.scoringFormula,
      scoringFormulaHtml: meta.scoringFormulaHtml,
      scoringEvaluated: 'N/A — Invalid numerical input or scoring parameter.',
      scoringEvaluatedHtml: 'N/A — Invalid numerical input or scoring parameter.',
      params: meta.params,
      paramsDisplay: meta.paramsDisplay,
      paramsDisplayHtml: meta.paramsDisplayHtml || meta.paramsDisplay,
      direction: metricConfig.direction,
      directionLabel: metric.directionLabel,
      explanation: metric.explanation,
      rationale: metricConfig.rationale,
      servingMultiplier: null
    };
  }

  const tier = score >= 0.70 ? 'high' : (score >= 0.35 ? 'mid' : 'low');
  const meta = buildScoringMeta(metricConfig, evalOutcome.rawValue, score);

  return {
    id: metric.id,
    abbr: metric.abbr,
    name: metric.name,
    category: metric.category,
    categoryLabel: metric.categoryLabel,
    unit: metric.unit,
    score,
    displayScore: score.toFixed(2),
    tier,
    naStatus: null,
    naReason: null,
    rawValue: evalOutcome.rawValue,
    rawDisplay: evalOutcome.rawDisplay,
    rawFormula: metric.rawFormula,
    rawFormulaHtml: metric.rawFormulaHtml,
    scoringFormula: meta.scoringFormula,
    scoringFormulaHtml: meta.scoringFormulaHtml,
    scoringEvaluated: meta.scoringEvaluated,
    scoringEvaluatedHtml: meta.scoringEvaluatedHtml || meta.scoringEvaluated,
    params: meta.params,
    paramsDisplay: meta.paramsDisplay,
    paramsDisplayHtml: meta.paramsDisplayHtml || meta.paramsDisplay,
    direction: metricConfig.direction,
    directionLabel: metric.directionLabel,
    explanation: metric.explanation,
    rationale: metricConfig.rationale,
    servingMultiplier: evalOutcome.servingMultiplier ?? null
  };
}

/**
 * Appraises an ingredient across all intrinsic and serving dimensions independently.
 * Never calculates an aggregate score or overall ingredient rating.
 *
 * @param {object} ingredient
 * @param {object} [options={}] - Optional { servings, servingQuantity, config }
 * @returns {{ intrinsic: Array<object>, serving: Array<object>, all: Array<object>, servings: number|null }}
 */
export function appraiseIngredient(ingredient, options = {}) {
  const activeConfig = options.config || APPRAISAL_CONFIG;
  const multInfo = resolveServingMultiplier(ingredient, options);
  const evalOptions = { ...options, config: activeConfig };
  const all = APPRAISAL_METRICS.map(metric => evaluateMetric(ingredient, metric, evalOptions));

  return {
    intrinsic: all.filter(m => m.category === 'intrinsic'),
    serving: all.filter(m => m.category === 'serving'),
    all,
    servings: multInfo.valid ? multInfo.multiplier : null
  };
}
