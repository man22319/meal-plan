/**
 * Canonical food quantity classification, serving synchronization,
 * and context-aware unit formatting helpers.
 */

import { ALL_NUTRIENTS, parseOptionalNutrient } from './nutrients.js';

export const QUANTITY_MODES = Object.freeze({
  DISCRETE: 'discrete',
  CONTINUOUS: 'continuous',
});

export const MASS_UNIT_FACTORS_TO_G = Object.freeze({
  g: 1,
  kg: 1000,
  mg: 0.001,
});

export const VOLUME_UNIT_FACTORS_TO_ML = Object.freeze({
  ml: 1,
  l: 1000,
});

/**
 * Normalize a physical mass or volume unit string case-insensitively.
 * Returns null for missing or unsupported units.
 *
 * @param {*} unit
 * @returns {{ canonical: string, dimension: 'mass'|'volume', factorToBase: number, baseUnit: 'g'|'mL', rawUnit: string } | null}
 */
export function normalizePhysicalUnit(unit) {
  if (typeof unit !== 'string') return null;
  const rawUnit = unit.trim();
  if (!rawUnit) return null;
  const lower = rawUnit.toLowerCase();

  if (Object.prototype.hasOwnProperty.call(MASS_UNIT_FACTORS_TO_G, lower)) {
    return {
      canonical: lower,
      dimension: 'mass',
      factorToBase: MASS_UNIT_FACTORS_TO_G[lower],
      baseUnit: 'g',
      rawUnit,
    };
  }

  if (Object.prototype.hasOwnProperty.call(VOLUME_UNIT_FACTORS_TO_ML, lower)) {
    return {
      canonical: lower === 'l' ? 'L' : 'mL',
      dimension: 'volume',
      factorToBase: VOLUME_UNIT_FACTORS_TO_ML[lower],
      baseUnit: 'mL',
      rawUnit,
    };
  }

  return null;
}

/**
 * Strictly parse an ingredient density value in g/mL without coercing missing
 * or invalid values to zero or one.
 *
 * @param {*} rawDensity
 * @returns {{ status: 'ok', value: number } | { status: 'missing', value: null } | { status: 'invalid', value: null }}
 */
export function parseDensityGPerMl(rawDensity) {
  if (rawDensity === undefined || rawDensity === null || rawDensity === '') {
    return { status: 'missing', value: null };
  }
  if (typeof rawDensity === 'string' && rawDensity.trim() === '') {
    return { status: 'missing', value: null };
  }
  if (typeof rawDensity === 'boolean') {
    return { status: 'invalid', value: null };
  }
  const num = typeof rawDensity === 'number' ? rawDensity : Number(String(rawDensity).trim());
  if (!Number.isFinite(num) || num <= 0) {
    return { status: 'invalid', value: null };
  }
  return { status: 'ok', value: num };
}

/**
 * Convert a physical quantity to grams using dimensionally valid conversions:
 * - Mass units (g, kg, mg) convert directly via exact metric factors.
 * - Volume units (mL, L) convert to mL first and require an explicit positive
 *   density (g/mL) to convert to grams. Never assumes 1 mL = 1 g.
 *
 * @param {number} value
 * @param {*} unit
 * @param {object} [options={}]
 * @param {*} [options.density] - Ingredient density in g/mL (required for volume units)
 * @returns {object} Conversion outcome with ok flag, grams (when ok), and structured reason (when not ok)
 */
export function convertQuantityToGrams(value, unit, { density = undefined } = {}) {
  const rawUnit = typeof unit === 'string' ? unit.trim() : '';
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { ok: false, reason: 'invalid_value', dimension: null, rawUnit };
  }
  if (!rawUnit) {
    return { ok: false, reason: 'missing_unit', dimension: null, rawUnit: '' };
  }

  const info = normalizePhysicalUnit(rawUnit);
  if (!info) {
    return { ok: false, reason: 'unsupported_unit', dimension: null, rawUnit };
  }

  if (info.dimension === 'mass') {
    return {
      ok: true,
      grams: value * info.factorToBase,
      dimension: 'mass',
      canonicalUnit: info.canonical,
      rawUnit: info.rawUnit,
      usedDensity: false,
    };
  }

  // Volume unit: convert strictly to mL, then require explicit positive density (g/mL)
  const volumeMl = value * info.factorToBase;
  const densityInfo = parseDensityGPerMl(density);
  if (densityInfo.status === 'missing') {
    return {
      ok: false,
      reason: 'missing_density',
      dimension: 'volume',
      volumeMl,
      canonicalUnit: info.canonical,
      rawUnit: info.rawUnit,
    };
  }
  if (densityInfo.status === 'invalid') {
    return {
      ok: false,
      reason: 'invalid_density',
      dimension: 'volume',
      volumeMl,
      canonicalUnit: info.canonical,
      rawUnit: info.rawUnit,
    };
  }

  return {
    ok: true,
    grams: volumeMl * densityInfo.value,
    volumeMl,
    density: densityInfo.value,
    dimension: 'volume',
    canonicalUnit: info.canonical,
    rawUnit: info.rawUnit,
    usedDensity: true,
  };
}

/**
 * Convert a physical quantity to milliliters using dimensionally valid conversions:
 * - Volume units (mL, L) convert directly via exact metric factors.
 * - Mass units (g, kg, mg) convert to grams first and require an explicit positive
 *   density (g/mL) to convert to milliliters. Never assumes 1 mL = 1 g.
 *
 * @param {number} value
 * @param {*} unit
 * @param {object} [options={}]
 * @param {*} [options.density] - Ingredient density in g/mL (required for mass units)
 * @returns {object} Conversion outcome with ok flag, milliliters (when ok), and structured reason (when not ok)
 */
export function convertQuantityToMilliliters(value, unit, { density = undefined } = {}) {
  const rawUnit = typeof unit === 'string' ? unit.trim() : '';
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { ok: false, reason: 'invalid_value', dimension: null, rawUnit };
  }
  if (!rawUnit) {
    return { ok: false, reason: 'missing_unit', dimension: null, rawUnit: '' };
  }

  const info = normalizePhysicalUnit(rawUnit);
  if (!info) {
    return { ok: false, reason: 'unsupported_unit', dimension: null, rawUnit };
  }

  if (info.dimension === 'volume') {
    return {
      ok: true,
      milliliters: value * info.factorToBase,
      dimension: 'volume',
      canonicalUnit: info.canonical,
      rawUnit: info.rawUnit,
      usedDensity: false,
    };
  }

  // Mass unit: convert strictly to grams, then require explicit positive density (g/mL)
  const grams = value * info.factorToBase;
  const densityInfo = parseDensityGPerMl(density);
  if (densityInfo.status === 'missing') {
    return {
      ok: false,
      reason: 'missing_density',
      dimension: 'mass',
      grams,
      canonicalUnit: info.canonical,
      rawUnit: info.rawUnit,
    };
  }
  if (densityInfo.status === 'invalid') {
    return {
      ok: false,
      reason: 'invalid_density',
      dimension: 'mass',
      grams,
      canonicalUnit: info.canonical,
      rawUnit: info.rawUnit,
    };
  }

  return {
    ok: true,
    milliliters: grams / densityInfo.value,
    grams,
    density: densityInfo.value,
    dimension: 'mass',
    canonicalUnit: info.canonical,
    rawUnit: info.rawUnit,
    usedDensity: true,
  };
}

/**
 * Convert a physical quantity between any supported mass/volume units (g, kg, mg, mL, L).
 * - Same-dimension conversions (mass↔mass, volume↔volume) use exact metric ratios.
 * - Cross-dimension conversions (mass↔volume) require an explicit positive density (g/mL).
 * - Never assumes 1 mL = 1 g and never silently invents density.
 * - Computes directly through the base unit (g or mL) with full floating-point precision.
 *
 * @param {number} value
 * @param {*} fromUnit
 * @param {*} toUnit
 * @param {object} [options={}]
 * @param {*} [options.density] - Ingredient density in g/mL (required for cross-dimension conversions)
 * @returns {object}
 */
export function convertQuantity(value, fromUnit, toUnit, { density = undefined } = {}) {
  const rawFrom = typeof fromUnit === 'string' ? fromUnit.trim() : '';
  const rawTo = typeof toUnit === 'string' ? toUnit.trim() : '';

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { ok: false, reason: 'invalid_value', fromUnit: rawFrom, toUnit: rawTo };
  }
  if (!rawFrom || !rawTo) {
    return { ok: false, reason: 'missing_unit', fromUnit: rawFrom, toUnit: rawTo };
  }

  const fromInfo = normalizePhysicalUnit(rawFrom);
  const toInfo = normalizePhysicalUnit(rawTo);
  if (!fromInfo || !toInfo) {
    return {
      ok: false,
      reason: 'unsupported_unit',
      fromUnit: rawFrom,
      toUnit: rawTo,
      unsupportedUnit: !fromInfo ? rawFrom : rawTo,
    };
  }

  // Same dimension: exact metric conversion (no density needed)
  if (fromInfo.dimension === toInfo.dimension) {
    const baseValue = value * fromInfo.factorToBase;
    return {
      ok: true,
      value: baseValue / toInfo.factorToBase,
      fromUnit: fromInfo.canonical,
      toUnit: toInfo.canonical,
      fromDimension: fromInfo.dimension,
      toDimension: toInfo.dimension,
      usedDensity: false,
    };
  }

  // Cross-dimension conversion: requires explicit positive density (g/mL)
  const densityInfo = parseDensityGPerMl(density);
  if (densityInfo.status === 'missing') {
    return {
      ok: false,
      reason: 'missing_density',
      fromUnit: fromInfo.canonical,
      toUnit: toInfo.canonical,
      fromDimension: fromInfo.dimension,
      toDimension: toInfo.dimension,
    };
  }
  if (densityInfo.status === 'invalid') {
    return {
      ok: false,
      reason: 'invalid_density',
      fromUnit: fromInfo.canonical,
      toUnit: toInfo.canonical,
      fromDimension: fromInfo.dimension,
      toDimension: toInfo.dimension,
    };
  }

  const fromBase = value * fromInfo.factorToBase;
  const toBase = fromInfo.dimension === 'volume'
    ? fromBase * densityInfo.value   // mL -> g
    : fromBase / densityInfo.value;  // g -> mL

  return {
    ok: true,
    value: toBase / toInfo.factorToBase,
    fromUnit: fromInfo.canonical,
    toUnit: toInfo.canonical,
    fromDimension: fromInfo.dimension,
    toDimension: toInfo.dimension,
    usedDensity: true,
    density: densityInfo.value,
  };
}

/**
 * Derive normalized nutrient values per reference basis (default: per 100 g or per 100 mL)
 * from an ingredient's existing serving definition without mutating the ingredient.
 *
 * Uses density (g/mL) only when converting between mass and volume representations.
 * Never assumes 1 mL = 1 g and preserves null/missing nutrient semantics.
 *
 * @param {object} ingredient
 * @param {'g'|'kg'|'mg'|'mL'|'L'} basisUnit - Target unit (typically 'g' or 'mL')
 * @param {object} [options={}]
 * @param {*} [options.density] - Optional density override (defaults to ingredient.density)
 * @param {number} [options.basisAmount=100] - Target reference amount (default 100)
 * @param {Array<string>} [options.nutrients=ALL_NUTRIENTS] - Nutrient keys to normalize
 * @returns {object}
 */
export function normalizeNutritionPerBasis(
  ingredient,
  basisUnit,
  { density = undefined, basisAmount = 100, nutrients = ALL_NUTRIENTS } = {}
) {
  const rawBasis = typeof basisUnit === 'string' ? basisUnit.trim() : '';
  const basisInfo = normalizePhysicalUnit(rawBasis);
  if (!basisInfo) {
    return { ok: false, reason: 'unsupported_unit', unit: rawBasis, basis: basisAmount };
  }
  if (typeof basisAmount !== 'number' || !Number.isFinite(basisAmount) || basisAmount <= 0) {
    return { ok: false, reason: 'invalid_basis', unit: basisInfo.canonical, basis: basisAmount };
  }
  if (!ingredient || typeof ingredient !== 'object') {
    return { ok: false, reason: 'invalid_ingredient', unit: basisInfo.canonical, basis: basisAmount };
  }

  const rawServing = (
    ingredient.servingSize !== undefined &&
    ingredient.servingSize !== null &&
    !(typeof ingredient.servingSize === 'string' && ingredient.servingSize.trim() === '')
  )
    ? ingredient.servingSize
    : ingredient.amount;

  const refQty = (typeof rawServing === 'number')
    ? rawServing
    : (typeof rawServing === 'string' && rawServing.trim() !== '' ? Number(rawServing.trim()) : NaN);

  if (!Number.isFinite(refQty) || refQty <= 0) {
    return { ok: false, reason: 'missing_serving_size', unit: basisInfo.canonical, basis: basisAmount };
  }

  const effectiveDensity = density !== undefined ? density : ingredient.density;
  const conv = convertQuantity(refQty, ingredient.unit, basisInfo.canonical, { density: effectiveDensity });
  if (!conv.ok) {
    return {
      ok: false,
      reason: conv.reason,
      unit: basisInfo.canonical,
      basis: basisAmount,
      fromUnit: conv.fromUnit,
      toUnit: conv.toUnit,
    };
  }

  const scaleFactor = basisAmount / conv.value;
  const normalizedNutrients = {};
  for (const key of nutrients) {
    const val = parseOptionalNutrient(ingredient[key]);
    normalizedNutrients[key] = val === null ? null : val * scaleFactor;
  }

  return {
    ok: true,
    basis: basisAmount,
    unit: basisInfo.canonical,
    perLabel: `${basisAmount} ${basisInfo.canonical}`,
    referenceQuantity: refQty,
    referenceUnit: conv.fromUnit,
    convertedReferenceQuantity: conv.value,
    scaleFactor,
    usedDensity: conv.usedDensity,
    density: conv.usedDensity ? conv.density : null,
    nutrients: normalizedNutrients,
  };
}

/**
 * Derive both per-100-g and per-100-mL nutritional representations for an ingredient
 * without mutating the original record.
 *
 * @param {object} ingredient
 * @param {object} [options={}]
 * @returns {{ per100g: object, per100mL: object }}
 */
export function getNormalizedNutrition(ingredient, options = {}) {
  return {
    per100g: normalizeNutritionPerBasis(ingredient, 'g', { ...options, basisAmount: 100 }),
    per100mL: normalizeNutritionPerBasis(ingredient, 'mL', { ...options, basisAmount: 100 }),
  };
}

/**
 * Look up an ingredient entry from a list or map by id or name.
 * @param {object} food
 * @param {Array|Map|null} knownIngredients
 * @returns {object|null}
 */
function lookupIngredient(food, knownIngredients) {
  if (!food || !knownIngredients) return null;
  const id = food.ingredientId || food.id;
  if (knownIngredients instanceof Map) {
    return (id && knownIngredients.get(id)) || null;
  }
  if (Array.isArray(knownIngredients)) {
    if (id) {
      const byId = knownIngredients.find((ing) => ing && ing.id === id);
      if (byId) return byId;
    }
    if (food.name) {
      const targetName = String(food.name).trim().toLowerCase();
      return knownIngredients.find(
        (ing) => ing && ing.name && String(ing.name).trim().toLowerCase() === targetName
      ) || null;
    }
  }
  return null;
}

/**
 * Normalize explicit quantityMode string to canonical 'discrete' or 'continuous'.
 * @param {*} mode
 * @returns {'discrete'|'continuous'|null}
 */
export function normalizeQuantityMode(mode) {
  if (typeof mode !== 'string') return null;
  const cleaned = mode.trim().toLowerCase();
  if (cleaned === 'discrete' || cleaned === 'serving' || cleaned === 'servings') {
    return QUANTITY_MODES.DISCRETE;
  }
  if (cleaned === 'continuous' || cleaned === 'measured' || cleaned === 'measurement') {
    return QUANTITY_MODES.CONTINUOUS;
  }
  return null;
}

/**
 * Resolve explicit or ingredient-backed quantityMode for any food/item/custom food.
 * Never guesses from unit unless the unit itself is 'serving'/'servings'.
 *
 * @param {object} food
 * @param {Array|Map|null} knownIngredients
 * @returns {'discrete'|'continuous'}
 */
export function resolveFoodQuantityMode(food, knownIngredients = null) {
  if (!food || typeof food !== 'object') return QUANTITY_MODES.CONTINUOUS;

  const direct = normalizeQuantityMode(food.quantityMode) || normalizeQuantityMode(food.mode);
  if (direct) return direct;

  const ing = lookupIngredient(food, knownIngredients);
  if (ing) {
    const ingMode = normalizeQuantityMode(ing.quantityMode) || normalizeQuantityMode(ing.mode);
    if (ingMode) return ingMode;
  }

  const unit = typeof food.unit === 'string' ? food.unit.trim().toLowerCase() : '';
  const servingUnit = typeof food.servingUnit === 'string' ? food.servingUnit.trim().toLowerCase() : '';
  if (unit === 'serving' || unit === 'servings' || servingUnit === 'serving' || servingUnit === 'servings') {
    return QUANTITY_MODES.DISCRETE;
  }

  return QUANTITY_MODES.CONTINUOUS;
}

/**
 * Resolve physical serving size for a food item.
 * @param {object} food
 * @param {Array|Map|null} knownIngredients
 * @returns {number|null}
 */
export function resolveServingSize(food, knownIngredients = null) {
  if (!food || typeof food !== 'object') return null;
  if (typeof food.servingSize === 'number' && Number.isFinite(food.servingSize) && food.servingSize > 0) {
    return food.servingSize;
  }
  const ing = lookupIngredient(food, knownIngredients);
  if (ing && typeof ing.servingSize === 'number' && Number.isFinite(ing.servingSize) && ing.servingSize > 0) {
    return ing.servingSize;
  }
  const servings = typeof food.servings === 'number' && Number.isFinite(food.servings) && food.servings > 0
    ? food.servings
    : (typeof food.plannedServings === 'number' && Number.isFinite(food.plannedServings) && food.plannedServings > 0
      ? food.plannedServings
      : 0);
  const amount = typeof food.amount === 'number' && Number.isFinite(food.amount) && food.amount > 0
    ? food.amount
    : (typeof food.plannedAmount === 'number' && Number.isFinite(food.plannedAmount) && food.plannedAmount > 0
      ? food.plannedAmount
      : (typeof food.quantity === 'number' && Number.isFinite(food.quantity) && food.quantity > 0
        ? food.quantity
        : 0));
  if (servings > 0 && amount > 0) {
    return amount / servings;
  }
  const unit = typeof food.unit === 'string' ? food.unit.trim().toLowerCase() : '';
  if (unit === 'serving' || unit === 'servings') {
    return 1;
  }
  return null;
}

/**
 * Compute serving count from physical quantity and serving size.
 * @param {number} physicalQty
 * @param {number|null} servingSize
 * @param {number} fallbackServings
 * @returns {number}
 */
export function computeServingsFromPhysical(physicalQty, servingSize, fallbackServings = 0) {
  if (typeof servingSize === 'number' && Number.isFinite(servingSize) && servingSize > 0) {
    if (typeof physicalQty === 'number' && Number.isFinite(physicalQty)) {
      const raw = Math.max(0, physicalQty / servingSize);
      return raw < 1e-6 ? 0 : raw;
    }
  }
  if (typeof fallbackServings === 'number' && Number.isFinite(fallbackServings)) {
    const clamped = Math.max(0, fallbackServings);
    return clamped < 1e-6 ? 0 : clamped;
  }
  return 0;
}

/**
 * Compute physical quantity from servings and serving size.
 * @param {number} servings
 * @param {number|null} servingSize
 * @returns {number}
 */
export function computePhysicalFromServings(servings, servingSize) {
  const s = typeof servings === 'number' && Number.isFinite(servings) ? Math.max(0, servings) : 0;
  if (typeof servingSize === 'number' && Number.isFinite(servingSize) && servingSize > 0) {
    return s * servingSize;
  }
  return s;
}

/**
 * Reconcile planned, consumed, and remaining physical quantities and serving counts.
 * Guarantees planned = consumed + remaining in both physical units and servings.
 *
 * @param {object} params
 * @param {number} params.plannedPhysical
 * @param {number} params.eatenPhysical
 * @param {number|null} [params.servingSize]
 * @param {number|null} [params.plannedServings]
 * @returns {{ plannedPhysical: number, eatenPhysical: number, remainingPhysical: number, plannedServings: number, eatenServings: number, remainingServings: number }}
 */
export function syncPartialServings({
  plannedPhysical = 0,
  eatenPhysical = 0,
  servingSize = null,
  plannedServings = null,
  clampEaten = false,
} = {}) {
  const planned = typeof plannedPhysical === 'number' && Number.isFinite(plannedPhysical)
    ? Math.max(0, plannedPhysical)
    : 0;
  const eatenRaw = typeof eatenPhysical === 'number' && Number.isFinite(eatenPhysical)
    ? Math.max(0, eatenPhysical)
    : 0;
  const eaten = clampEaten ? Math.min(planned, eatenRaw) : eatenRaw;
  const remainingRaw = Math.max(0, planned - eaten);
  const remaining = remainingRaw < 1e-6 ? 0 : remainingRaw;
  const cleanEaten = (clampEaten || eaten <= planned) ? Math.max(0, planned - remaining) : eaten;

  const hasValidServing = typeof servingSize === 'number' && Number.isFinite(servingSize) && servingSize > 0;
  const totalServings = hasValidServing
    ? (planned / servingSize)
    : (typeof plannedServings === 'number' && Number.isFinite(plannedServings) ? Math.max(0, plannedServings) : 0);

  let eatenServings = 0;
  if (hasValidServing) {
    eatenServings = cleanEaten / servingSize;
  } else if (planned > 0 && totalServings > 0) {
    eatenServings = totalServings * (cleanEaten / planned);
  }
  if (eatenServings < 1e-6) eatenServings = 0;

  let remainingServings = Math.max(0, totalServings - eatenServings);
  if (remainingServings < 1e-6) {
    remainingServings = 0;
    if (clampEaten || cleanEaten <= planned) {
      eatenServings = totalServings;
    }
  }

  return {
    plannedPhysical: planned,
    eatenPhysical: cleanEaten,
    remainingPhysical: remaining,
    plannedServings: totalServings < 1e-6 ? 0 : totalServings,
    eatenServings,
    remainingServings,
  };
}

/**
 * Format serving numeric value without trailing ".00" noise.
 * Preserves fractional servings accurately (e.g. 1 -> "1", 0.5 -> "0.5", 1.25 -> "1.25").
 *
 * @param {number} servings
 * @param {number} [maxDecimals=2]
 * @returns {string}
 */
export function formatServingNumber(servings, maxDecimals = 2) {
  if (typeof servings !== 'number' || !Number.isFinite(servings)) return '0';
  const clamped = Math.abs(servings) < 1e-6 ? 0 : servings;
  const factor = Math.pow(10, maxDecimals);
  const rounded = Math.round(clamped * factor) / factor;
  if (Math.abs(rounded) < 1e-6) return '0';
  if (Math.abs(rounded - Math.round(rounded)) < 1e-6) {
    return String(Math.round(rounded));
  }
  return rounded.toFixed(maxDecimals).replace(/\.?0+$/, '');
}

/**
 * Format serving quantity with grammatically correct singular/plural label.
 * @param {number} servings
 * @param {number} [maxDecimals=2]
 * @returns {string}
 */
export function formatServingLabel(servings, maxDecimals = 2) {
  const numStr = formatServingNumber(servings, maxDecimals);
  const numVal = Number(numStr);
  const unitWord = Math.abs(numVal - 1) < 1e-6 ? 'serving' : 'servings';
  return `${numStr} ${unitWord}`;
}

/**
 * Format physical quantity string for continuous foods.
 * @param {number} qty
 * @param {string} unit
 * @param {{ precision?: number, formatter?: Function }} [opts]
 * @returns {string}
 */
export function formatPhysicalLabel(qty, unit = 'g', opts = {}) {
  const safeQty = typeof qty === 'number' && Number.isFinite(qty) ? qty : 0;
  let numStr;
  if (typeof opts.formatter === 'function') {
    numStr = opts.formatter(safeQty);
  } else if (typeof opts.precision === 'number' && opts.precision > 0) {
    numStr = safeQty.toFixed(opts.precision).replace(/\.?0+$/, '');
  } else {
    const rounded = Math.round(safeQty * 10) / 10;
    numStr = Math.abs(rounded - Math.round(rounded)) < 0.001
      ? String(Math.round(rounded))
      : rounded.toFixed(1);
  }
  const cleanUnit = unit ? String(unit).trim() : 'g';
  return `${numStr} ${cleanUnit}`;
}

/**
 * Canonical context-aware food quantity formatter.
 * Discrete foods show servings without redundant physical units or duplicate parentheticals.
 * Continuous foods show physical units and optionally a serving count caption.
 *
 * @param {object} food
 * @param {object} [opts]
 * @returns {{ mode: 'discrete'|'continuous', text: string, numText: string, unitText: string, servings: number, physicalQty: number, servingSize: number|null, secondaryServingText: string|null }}
 */
export function describeFoodQuantity(food, opts = {}) {
  const knownIngredients = opts.knownIngredients || null;
  const mode = resolveFoodQuantityMode(food, knownIngredients);
  const servingSize = resolveServingSize(food, knownIngredients);
  const maxDecimals = typeof opts.maxServingDecimals === 'number' ? opts.maxServingDecimals : 2;

  const hasExplicitQty = typeof opts.quantity === 'number' && Number.isFinite(opts.quantity);
  const fallbackPhysical = typeof food?.quantity === 'number' && Number.isFinite(food.quantity)
    ? food.quantity
    : (typeof food?.plannedAmount === 'number' && Number.isFinite(food.plannedAmount)
      ? food.plannedAmount
      : (typeof food?.amount === 'number' && Number.isFinite(food.amount) ? food.amount : 0));
  const physicalQty = hasExplicitQty ? opts.quantity : fallbackPhysical;

  let servings;
  if (typeof opts.servings === 'number' && Number.isFinite(opts.servings)) {
    servings = Math.max(0, opts.servings);
  } else if (!hasExplicitQty && typeof food?.servings === 'number' && Number.isFinite(food.servings) && (!servingSize || mode === QUANTITY_MODES.DISCRETE)) {
    servings = computeServingsFromPhysical(physicalQty, servingSize, food.servings);
  } else {
    servings = computeServingsFromPhysical(physicalQty, servingSize, food?.servings || 0);
  }

  if (mode === QUANTITY_MODES.DISCRETE) {
    const numText = formatServingNumber(servings, maxDecimals);
    const numVal = Number(numText);
    const unitText = Math.abs(numVal - 1) < 1e-6 ? 'serving' : 'servings';
    const text = opts.omitUnit ? numText : `${numText} ${unitText}`;
    return {
      mode,
      text,
      numText,
      unitText,
      servings,
      physicalQty,
      servingSize,
      secondaryServingText: null,
    };
  }

  const unitText = food?.unit ? String(food.unit).trim() : 'g';
  const text = formatPhysicalLabel(physicalQty, unitText, {
    precision: opts.physicalPrecision,
    formatter: opts.physicalFormatter,
  });
  const numText = text.replace(/\s+\S+$/, '');
  const secondaryServingText = servingSize && servingSize > 0
    ? `${servings.toFixed(2)} serv`
    : null;

  return {
    mode,
    text,
    numText,
    unitText,
    servings,
    physicalQty,
    servingSize,
    secondaryServingText,
  };
}

/**
 * Format partial consumption ratio cleanly in canonical units.
 * Example (discrete): "1 / 3 servings eaten"
 * Example (continuous): "325 / 975 mL eaten"
 *
 * @param {object} food
 * @param {number} eatenPhysical
 * @param {number} plannedPhysical
 * @param {object} [opts]
 * @returns {string}
 */
export function formatConsumptionProgress(food, eatenPhysical, plannedPhysical, opts = {}) {
  const verb = opts.verb || 'eaten';
  const mode = resolveFoodQuantityMode(food, opts.knownIngredients || null);
  const servingSize = resolveServingSize(food, opts.knownIngredients || null);

  if (mode === QUANTITY_MODES.DISCRETE) {
    const maxDecimals = typeof opts.maxServingDecimals === 'number' ? opts.maxServingDecimals : 2;
    const eatenServ = typeof opts.eatenServings === 'number' && Number.isFinite(opts.eatenServings)
      ? opts.eatenServings
      : computeServingsFromPhysical(eatenPhysical, servingSize, 0);
    const plannedServ = typeof opts.plannedServings === 'number' && Number.isFinite(opts.plannedServings)
      ? opts.plannedServings
      : computeServingsFromPhysical(plannedPhysical, servingSize, food?.servings || 0);
    const eatenNum = formatServingNumber(eatenServ, maxDecimals);
    const plannedNum = formatServingNumber(plannedServ, maxDecimals);
    const unitWord = Math.abs(Number(plannedNum) - 1) < 1e-6 ? 'serving' : 'servings';
    return `${eatenNum} / ${plannedNum} ${unitWord} ${verb}`;
  }

  const unit = food?.unit ? String(food.unit).trim() : 'g';
  const fmt = typeof opts.physicalFormatter === 'function'
    ? opts.physicalFormatter
    : (v) => String(Math.round(v));
  return `${fmt(eatenPhysical)} / ${fmt(plannedPhysical)} ${unit} ${verb}`;
}
