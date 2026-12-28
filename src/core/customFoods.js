// ══════════════════════════════════════════
// CUSTOM FOODS — temporary daily food entries
// ══════════════════════════════════════════
// Pure data module. No DOM, no solver dependency.
// Custom foods are fixed consumed nutrition that
// the optimizer works around, never optimization variables.
//
// Nutrition values represent the ENTIRE declared quantity.
// amount + unit are human-readable labels only — they do
// not independently scale the nutrition values.

import { state, generateId, findIngredientById } from './state.js';
import {
  PRIMARY_MACROS,
  ALL_NUTRIENTS,
  parseOptionalNutrient,
  scaleNutrientByServings,
  aggregateNutrientFields
} from './nutrients.js';
import {
  QUANTITY_MODES,
  normalizeQuantityMode,
  resolveFoodQuantityMode,
  resolveServingSize,
  syncPartialServings,
  convertQuantity
} from './units.js';
import { resolveCustomFoodConsumedQuantity } from './consumptionLock.js';

const MACROS = PRIMARY_MACROS;
const NUTRIENTS = ALL_NUTRIENTS;

const CONFIDENCE_VALUES = ['known', 'estimated', 'unknown'];

/**
 * Default unit options for the UI dropdown.
 * The system also accepts arbitrary strings.
 */
export const UNIT_OPTIONS = [
  'g', 'oz', 'ml', 'cup', 'tbsp', 'tsp',
  'piece', 'slice', 'bowl', 'plate',
  'wrap', 'sandwich', 'meal', 'serving'
];

// ── Range Parsing Helper ──────────────────────

/**
 * Parses and normalizes any supported range representation:
 * - [min, max] or [lower, upper]
 * - { min, max } or { lower, upper }
 *
 * @param {*} rawRange
 * @returns {{ min: number, max: number, raw: * } | null | { invalid: true }}
 */
export function parseRange(rawRange) {
  if (rawRange === null || rawRange === undefined) return null;

  if (Array.isArray(rawRange)) {
    if (rawRange.length >= 2) {
      const min = (rawRange[0] !== null && rawRange[0] !== undefined && rawRange[0] !== '') ? Number(rawRange[0]) : NaN;
      const max = (rawRange[1] !== null && rawRange[1] !== undefined && rawRange[1] !== '') ? Number(rawRange[1]) : NaN;
      return { min, max, raw: rawRange };
    }
    return { invalid: true };
  }

  if (typeof rawRange === 'object') {
    const minVal = rawRange.min !== undefined ? rawRange.min : rawRange.lower;
    const maxVal = rawRange.max !== undefined ? rawRange.max : rawRange.upper;
    const min = (minVal !== null && minVal !== undefined && minVal !== '') ? Number(minVal) : NaN;
    const max = (maxVal !== null && maxVal !== undefined && maxVal !== '') ? Number(maxVal) : NaN;
    return { min, max, raw: rawRange };
  }

  return { invalid: true };
}

// ── Validation ──────────────────────────────

export function validateCustomFood(food) {
  const errors = [];
  if (!food || typeof food !== 'object') {
    return ['Custom food must be an object.'];
  }
  if (typeof food.name !== 'string' || food.name.trim() === '') {
    errors.push('Name is required.');
  }
  if (typeof food.amount !== 'number' || isNaN(food.amount) || food.amount <= 0) {
    errors.push('Amount must be a positive number.');
  }
  if (typeof food.unit !== 'string' || food.unit.trim() === '') {
    errors.push('Unit is required.');
  }
  if (food.quantityMode !== undefined && food.quantityMode !== null && normalizeQuantityMode(food.quantityMode) === null) {
    errors.push('Quantity mode must be discrete or continuous.');
  }

  const rawConf = food.confidence || {};
  const rawRanges = food.ranges || {};

  NUTRIENTS.forEach(m => {
    const field = food[m];
    let val;
    let status = rawConf[m];
    let range = rawRanges[m] !== undefined ? rawRanges[m] : food[`${m}Range`];

    if (field && typeof field === 'object' && ('value' in field || 'status' in field || 'range' in field)) {
      val = field.value;
      if (field.status !== undefined) status = field.status;
      if (field.range !== undefined) range = field.range;
    } else {
      val = field;
    }

    // Validate value if provided
    if (val !== null && val !== undefined && val !== '') {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
        errors.push(`${m} must be a non-negative number or blank.`);
      }
    }

    const parsedR = parseRange(range);
    const hasRange = parsedR !== null;

    // Determine status:
    let effStatus = status;
    if (!effStatus) {
      if (val === null || val === undefined || val === '') {
        effStatus = hasRange ? 'estimated' : 'unknown';
      } else {
        effStatus = hasRange ? 'estimated' : 'known';
      }
    }

    // Range checks
    if (hasRange) {
      if (parsedR.invalid) {
        errors.push(`${m} range must be an object.`);
      } else if (effStatus === 'known') {
        errors.push(`${m} range cannot be supplied for known nutrients.`);
      } else if (effStatus === 'unknown') {
        errors.push(`${m} range cannot be supplied for unknown nutrients.`);
      } else if (effStatus === 'estimated') {
        const { min, max } = parsedR;
        const rawObj = parsedR.raw;
        const minMissing = Array.isArray(rawObj)
          ? (rawObj[0] === null || rawObj[0] === undefined || rawObj[0] === '')
          : (rawObj && typeof rawObj === 'object' && (rawObj.min === undefined || rawObj.min === null || rawObj.min === '') && (rawObj.lower === undefined || rawObj.lower === null || rawObj.lower === ''));
        const maxMissing = Array.isArray(rawObj)
          ? (rawObj[1] === null || rawObj[1] === undefined || rawObj[1] === '')
          : (rawObj && typeof rawObj === 'object' && (rawObj.max === undefined || rawObj.max === null || rawObj.max === '') && (rawObj.upper === undefined || rawObj.upper === null || rawObj.upper === ''));

        if (minMissing !== maxMissing) {
          errors.push(`${m} range requires both minimum and maximum values.`);
        } else {
          if (typeof min !== 'number' || !Number.isFinite(min) || min < 0) {
            errors.push(`${m} range min must be a non-negative number.`);
          }
          if (typeof max !== 'number' || !Number.isFinite(max) || max < 0) {
            errors.push(`${m} range max must be a non-negative number.`);
          }
        }
        if (typeof min === 'number' && typeof max === 'number' && Number.isFinite(min) && Number.isFinite(max)) {
          if (min > max) {
            errors.push(`${m} range min (${min}) cannot be greater than max (${max}).`);
          }
          if (typeof val === 'number' && Number.isFinite(val)) {
            if (val < min || val > max) {
              errors.push(`${m} value (${val}) must fall within the evidence range [${min}, ${max}].`);
            }
          }
        }
      }
    }
  });

  return errors;
}

// ── Canonical Normalization & Accessors ─────

/**
 * Normalizes any custom food representation (flat or nested compatibility format)
 * into the canonical flat schema with explicit confidence and ranges.
 */
export function normalizeCustomFood(rawFood) {
  if (!rawFood || typeof rawFood !== 'object') return rawFood;

  const normalized = {
    ...rawFood
  };

  const rawConf = rawFood.confidence || {};
  const rawRanges = rawFood.ranges || {};

  const finalConf = {};
  const finalRanges = {};

  NUTRIENTS.forEach(m => {
    const field = rawFood[m];
    let val;
    let status = rawConf[m];
    let range = rawRanges[m] !== undefined ? rawRanges[m] : rawFood[`${m}Range`];

    if (field && typeof field === 'object' && ('value' in field || 'status' in field || 'range' in field)) {
      val = (typeof field.value === 'number' && !isNaN(field.value))
        ? field.value
        : (field.value === null || field.value === undefined ? null : field.value);
      if (field.status !== undefined) status = field.status;
      if (field.range !== undefined) range = field.range;
    } else {
      val = (typeof field === 'number' && !isNaN(field))
        ? field
        : (field === null || field === undefined ? null : field);
    }

    normalized[m] = val;

    const parsedR = parseRange(range);
    const hasValidRange = parsedR && !parsedR.invalid &&
      typeof parsedR.min === 'number' && !isNaN(parsedR.min) &&
      typeof parsedR.max === 'number' && !isNaN(parsedR.max) &&
      parsedR.min <= parsedR.max;

    // Determine canonical status
    if (val === null || val === undefined) {
      status = (hasValidRange && status !== 'unknown') ? 'estimated' : 'unknown';
    } else if (!status || !CONFIDENCE_VALUES.includes(status) || status === 'unknown') {
      status = hasValidRange ? 'estimated' : 'known';
    }

    finalConf[m] = status;

    // Determine canonical range: preserve original range without destroying it
    if (hasValidRange && status === 'estimated') {
      finalRanges[m] = { min: parsedR.min, max: parsedR.max };
    } else {
      finalRanges[m] = null;
    }
  });

  normalized.confidence = finalConf;
  normalized.ranges = finalRanges;

  // Preserve quantity mode, serving size, and consumption accounting fields
  const quantityMode = resolveFoodQuantityMode(normalized, state?.ingredients || null);
  if (quantityMode === QUANTITY_MODES.DISCRETE && (!normalized.unit || String(normalized.unit).trim() === '')) {
    normalized.unit = 'serving';
  }
  const resolvedServingSize = resolveServingSize(normalized, state?.ingredients || null)
    || (quantityMode === QUANTITY_MODES.DISCRETE ? 1 : null);

  const amount = typeof normalized.amount === 'number' ? normalized.amount : 0;
  const logged = typeof rawFood.amountLogged === 'number'
    ? rawFood.amountLogged
    : (typeof rawFood.amount === 'number' ? rawFood.amount : amount);
  const eaten = typeof rawFood.amountEaten === 'number'
    ? rawFood.amountEaten
    : (typeof rawFood.eatenQuantity === 'number' ? rawFood.eatenQuantity : (rawFood.isEaten === false ? 0 : logged));

  const synced = syncPartialServings({
    plannedPhysical: logged,
    eatenPhysical: eaten,
    servingSize: resolvedServingSize,
    plannedServings: typeof rawFood.servings === 'number' ? rawFood.servings : (quantityMode === QUANTITY_MODES.DISCRETE ? logged : null),
  });

  normalized.quantityMode = quantityMode;
  if (resolvedServingSize && resolvedServingSize > 0) {
    normalized.servingSize = resolvedServingSize;
    normalized.servings = synced.plannedServings;
    normalized.eatenServings = synced.eatenServings;
    normalized.remainingServings = synced.remainingServings;
  } else if (typeof rawFood.servings === 'number') {
    normalized.servings = rawFood.servings;
    normalized.eatenServings = synced.eatenServings;
    normalized.remainingServings = synced.remainingServings;
  } else {
    normalized.servings = null;
    normalized.eatenServings = null;
    normalized.remainingServings = null;
  }

  normalized.amountLogged = synced.plannedPhysical;
  normalized.amountEaten = synced.eatenPhysical;
  normalized.amountRemaining = typeof rawFood.amountRemaining === 'number' && rawFood.amountRemaining === synced.remainingPhysical
    ? rawFood.amountRemaining
    : synced.remainingPhysical;
  normalized.eatenQuantity = synced.eatenPhysical;
  normalized.lockQuantity = synced.eatenPhysical > 0 ? synced.eatenPhysical : null;
  normalized.isLocked = normalized.lockQuantity !== null;
  normalized.isCompleted = synced.plannedPhysical > 0
    ? (synced.plannedPhysical - synced.eatenPhysical) < 1e-6
    : (synced.eatenPhysical > 0);
  delete normalized.isEaten;

  return normalized;
}

/**
 * Builds a confidence object, syncing with macro values.
 * A null macro forces confidence to 'unknown'.
 * A non-null macro with no explicit confidence defaults to 'known'.
 */
export function buildConfidence(food, explicitConfidence) {
  const conf = {};
  NUTRIENTS.forEach(m => {
    if (food[m] === null || food[m] === undefined) {
      conf[m] = 'unknown';
    } else if (explicitConfidence && CONFIDENCE_VALUES.includes(explicitConfidence[m])) {
      conf[m] = explicitConfidence[m] === 'unknown' ? 'estimated' : explicitConfidence[m];
    } else {
      conf[m] = 'known';
    }
  });
  return conf;
}

/**
 * Authoritative user-facing recorded consumption accessor.
 * Returns the exact stored numerical value entered by the user, or null if unknown.
 */
export function getRecordedValue(nutrient, customFood) {
  if (!customFood || typeof customFood !== 'object') return null;
  let val = customFood[nutrient];
  if (val && typeof val === 'object' && 'value' in val) {
    val = val.value;
  }
  return (typeof val === 'number' && !isNaN(val)) ? val : null;
}

/**
 * Authoritative solver-facing planning value accessor.
 *
 * Precedence contract:
 * - Explicit single value (if provided): preserved as authoritative value
 * - Range-only (empty single value + valid range): arithmetic midpoint (min + max) / 2
 * - Unknown (no value and no range): null (no numerical planning contribution)
 *
 * @param {string} nutrient - 'calories', 'protein', 'carbs', or 'fat'
 * @param {Object} customFood - Custom food or ingredient item
 * @returns {number|null} Planning value or null
 */
export function getPlanningValue(nutrient, customFood) {
  if (!customFood || typeof customFood !== 'object') return null;

  let val = customFood[nutrient];
  let status = customFood.confidence?.[nutrient];
  let range = customFood.ranges?.[nutrient] !== undefined
    ? customFood.ranges[nutrient]
    : customFood[`${nutrient}Range`];

  if (val && typeof val === 'object' && ('value' in val || 'status' in val || 'range' in val)) {
    if (val.status !== undefined) status = val.status;
    if (val.range !== undefined) range = val.range;
    val = val.value;
  }

  const parsedR = parseRange(range);
  const hasValidRange = parsedR && !parsedR.invalid &&
    typeof parsedR.min === 'number' && !isNaN(parsedR.min) &&
    typeof parsedR.max === 'number' && !isNaN(parsedR.max) &&
    parsedR.min <= parsedR.max;

  const hasExplicitVal = typeof val === 'number' && !isNaN(val);

  if (!status) {
    if (hasExplicitVal) {
      status = 'known';
    } else if (hasValidRange) {
      status = 'estimated';
    } else {
      status = 'unknown';
    }
  }

  if (status === 'known') {
    return hasExplicitVal ? val : null;
  }

  if (status === 'estimated') {
    if (hasValidRange) {
      return (parsedR.min + parsedR.max) / 2;
    }
    return hasExplicitVal ? val : null;
  }

  if (status !== 'unknown' && hasValidRange) {
    return (parsedR.min + parsedR.max) / 2;
  }

  return null;
}

/**
 * Resolves and validates a custom-food nutritional field's estimate, minimum, and maximum inputs.
 *
 * Rules:
 * - Min and max both valid with min <= max and blank estimate -> auto-calculates E = (L + U) / 2.
 * - All three provided -> preserves manually entered estimate (and validates L <= E <= U).
 * - Min === max with blank estimate -> uses exact bound value.
 * - Min > max -> validation error.
 * - Only min or only max provided -> validation error (never invents the missing bound or midpoint).
 * - All three blank -> unknown (null).
 * - Non-numeric or negative input -> validation error.
 */
export function resolveCustomFoodRangeInput({
  estimateRaw = '',
  minRaw = '',
  maxRaw = '',
  mode = 'known',
  fieldName = 'nutrient',
  estimateBadInput = false,
  minBadInput = false,
  maxBadInput = false
} = {}) {
  const parseField = (raw, badInput) => {
    if (badInput) return { blank: false, valid: false, value: NaN };
    if (raw === null || raw === undefined) return { blank: true, valid: true, value: null };
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || raw < 0) return { blank: false, valid: false, value: NaN };
      return { blank: false, valid: true, value: raw };
    }
    const str = String(raw).trim();
    if (str === '') return { blank: true, valid: true, value: null };
    const num = Number(str);
    if (!Number.isFinite(num) || num < 0) return { blank: false, valid: false, value: NaN };
    return { blank: false, valid: true, value: num };
  };

  const est = parseField(estimateRaw, estimateBadInput);
  const min = parseField(minRaw, minBadInput);
  const max = parseField(maxRaw, maxBadInput);
  const errors = [];

  if (!est.valid) {
    errors.push(`${fieldName} must be a non-negative number.`);
  }

  const hasAnyBound = !min.blank || !max.blank || minBadInput || maxBadInput;
  if (mode !== 'estimated' && !hasAnyBound) {
    return {
      value: est.valid ? est.value : null,
      confidence: (est.valid && !est.blank) ? 'known' : 'unknown',
      range: null,
      errors
    };
  }

  if (!min.valid) {
    errors.push(`${fieldName} minimum must be a non-negative number.`);
  }
  if (!max.valid) {
    errors.push(`${fieldName} maximum must be a non-negative number.`);
  }

  if (min.blank && max.blank && !minBadInput && !maxBadInput) {
    return {
      value: est.valid ? est.value : null,
      confidence: (est.valid && !est.blank) ? 'estimated' : 'unknown',
      range: null,
      errors
    };
  }

  if (!min.blank && max.blank && !maxBadInput) {
    errors.push(`${fieldName} requires both minimum and maximum values when specifying a range.`);
    return {
      value: est.valid ? est.value : null,
      confidence: 'estimated',
      range: null,
      errors
    };
  }

  if (min.blank && !minBadInput && !max.blank) {
    errors.push(`${fieldName} requires both minimum and maximum values when specifying a range.`);
    return {
      value: est.valid ? est.value : null,
      confidence: 'estimated',
      range: null,
      errors
    };
  }

  if (min.valid && max.valid && !min.blank && !max.blank) {
    if (min.value > max.value) {
      errors.push(`${fieldName} minimum (${min.value}) cannot be greater than maximum (${max.value}).`);
      return {
        value: est.valid ? est.value : null,
        confidence: 'estimated',
        range: { min: min.value, max: max.value },
        errors
      };
    }

    const range = { min: min.value, max: max.value };
    if (est.blank && !estimateBadInput) {
      const midpoint = min.value === max.value ? min.value : (min.value + max.value) / 2;
      return {
        value: midpoint,
        confidence: 'estimated',
        range,
        autoCalculated: true,
        errors
      };
    }

    if (est.valid && !est.blank) {
      if (est.value < min.value || est.value > max.value) {
        errors.push(`${fieldName} value (${est.value}) must fall within [${min.value}, ${max.value}].`);
      }
      return {
        value: est.value,
        confidence: 'estimated',
        range,
        autoCalculated: false,
        errors
      };
    }
  }

  return {
    value: est.valid ? est.value : null,
    confidence: 'estimated',
    range: null,
    errors
  };
}

/**
 * Builds and validates a canonical custom-food payload from form inputs across all 7 nutrients,
 * automatically computing midpoint estimates E = (L + U) / 2 when a valid range is supplied
 * and the estimate input is blank.
 */
export function buildCustomFoodPayloadFromForm({
  name = '',
  amountRaw = '',
  amountBadInput = false,
  unit = '',
  quantityMode = null,
  servingSize = null,
  meal = null,
  nutrients = {}
} = {}) {
  const errors = [];
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  const explicitMode = normalizeQuantityMode(quantityMode);
  let trimmedUnit = typeof unit === 'string' ? unit.trim() : '';
  const resolvedMode = explicitMode || resolveFoodQuantityMode({ unit: trimmedUnit });
  if (resolvedMode === QUANTITY_MODES.DISCRETE && !trimmedUnit) {
    trimmedUnit = 'serving';
  }

  if (!trimmedName) errors.push('Name is required.');

  const amtStr = amountRaw === null || amountRaw === undefined ? '' : String(amountRaw).trim();
  const parsedAmount = (amountBadInput || amtStr === '') ? NaN : Number(amtStr);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    errors.push(resolvedMode === QUANTITY_MODES.DISCRETE
      ? 'Servings must be a positive number.'
      : 'Amount must be a positive number.');
  }

  if (!trimmedUnit) errors.push('Unit is required.');

  const payload = {
    name: trimmedName,
    amount: parsedAmount,
    unit: trimmedUnit,
    quantityMode: resolvedMode,
    confidence: {},
    ranges: {},
    meal: meal || null
  };
  if (typeof servingSize === 'number' && Number.isFinite(servingSize) && servingSize > 0) {
    payload.servingSize = servingSize;
  } else if (resolvedMode === QUANTITY_MODES.DISCRETE && Number.isFinite(parsedAmount) && parsedAmount > 0) {
    payload.servingSize = 1;
    payload.servings = parsedAmount;
  }

  NUTRIENTS.forEach(k => {
    const spec = nutrients[k] || {};
    const resolved = resolveCustomFoodRangeInput({
      fieldName: k,
      ...spec
    });
    if (resolved.errors.length > 0) {
      errors.push(...resolved.errors);
    }
    payload[k] = resolved.value;
    payload.confidence[k] = resolved.confidence;
    payload.ranges[k] = resolved.range;
  });

  if (errors.length > 0) {
    return { errors, payload: null };
  }

  const schemaErrors = validateCustomFood(payload);
  if (schemaErrors.length > 0) {
    return { errors: schemaErrors, payload: null };
  }

  return { errors: [], payload };
}

// ── CRUD ────────────────────────────────────

export function addCustomFood(food) {
  const errors = validateCustomFood(food);
  if (errors.length > 0) return { errors };

  const norm = normalizeCustomFood(food);

  const entry = {
    id: generateId('cf'),
    name: norm.name.trim(),
    amount: norm.amount,
    amountLogged: norm.amountLogged,
    amountEaten: norm.amountEaten,
    amountRemaining: norm.amountRemaining,
    unit: norm.unit.trim(),
    quantityMode: norm.quantityMode,
    servingSize: norm.servingSize ?? null,
    calories: norm.calories ?? null,
    protein: norm.protein ?? null,
    carbs: norm.carbs ?? null,
    fiber: norm.fiber ?? null,
    fat: norm.fat ?? null,
    sodium: norm.sodium ?? null,
    potassium: norm.potassium ?? null,
    confidence: norm.confidence,
    ranges: norm.ranges,
    meal: norm.meal || null,
    foodDefId: norm.foodDefId || norm.foodDefinitionId || null,
    foodDefinitionId: norm.foodDefinitionId || norm.foodDefId || null,
    servings: typeof norm.servings === 'number' ? norm.servings : null,
    eatenServings: typeof norm.eatenServings === 'number' ? norm.eatenServings : null,
    remainingServings: typeof norm.remainingServings === 'number' ? norm.remainingServings : null,
    lockQuantity: norm.lockQuantity,
    isLocked: norm.isLocked,
    isCompleted: norm.isCompleted,
    eatenQuantity: norm.eatenQuantity
  };

  state.customFoods.push(entry);
  return { entry };
}

export function updateCustomFood(id, patch) {
  const idx = state.customFoods.findIndex(cf => cf.id === id);
  if (idx === -1) return { errors: ['Custom food not found.'] };

  const existing = state.customFoods[idx];

  const merged = {
    ...existing,
    ...patch,
    confidence: {
      ...(existing.confidence || {}),
      ...(patch.confidence || {})
    },
    ranges: {
      ...(existing.ranges || {}),
      ...(patch.ranges || {})
    }
  };

  // Reconcile consumption accounting when amount changes without explicit consumption fields.
  const amountChanged = typeof patch?.amount === 'number'
    && Number.isFinite(patch.amount)
    && patch.amount !== existing.amount;
  const hasExplicitAmountLogged = patch
    && Object.prototype.hasOwnProperty.call(patch, 'amountLogged')
    && typeof patch.amountLogged === 'number';
  const hasExplicitAmountEaten = patch && (
    (Object.prototype.hasOwnProperty.call(patch, 'amountEaten') && typeof patch.amountEaten === 'number')
    || (Object.prototype.hasOwnProperty.call(patch, 'eatenQuantity') && typeof patch.eatenQuantity === 'number')
  );
  const hasExplicitAmountRemaining = patch
    && Object.prototype.hasOwnProperty.call(patch, 'amountRemaining')
    && typeof patch.amountRemaining === 'number';
  const hasExplicitServings = patch
    && Object.prototype.hasOwnProperty.call(patch, 'servings')
    && typeof patch.servings === 'number';

  if (amountChanged && !hasExplicitAmountLogged) {
    merged.amountLogged = patch.amount;
    if (!hasExplicitAmountEaten) {
      const prevEaten = typeof existing.amountEaten === 'number' && Number.isFinite(existing.amountEaten)
        ? existing.amountEaten
        : (typeof existing.eatenQuantity === 'number' && Number.isFinite(existing.eatenQuantity) ? existing.eatenQuantity : 0);
      // Default policy: clamp amountEaten to the new amount if it exceeds it, otherwise keep it.
      const clampedEaten = Math.min(Math.max(0, prevEaten), Math.max(0, patch.amount));
      merged.amountEaten = clampedEaten;
      merged.eatenQuantity = clampedEaten;
    } else if (typeof patch.amountEaten !== 'number' && typeof patch.eatenQuantity === 'number') {
      merged.amountEaten = patch.eatenQuantity;
    }
    if (!hasExplicitAmountRemaining) {
      delete merged.amountRemaining;
    }
    if (!hasExplicitServings) {
      delete merged.servings;
    }
  }

  const errors = validateCustomFood(merged);
  if (errors.length > 0) return { errors };

  const norm = normalizeCustomFood(merged);

  existing.name = norm.name.trim();
  existing.amount = norm.amount;
  existing.amountLogged = norm.amountLogged;
  existing.amountEaten = norm.amountEaten;
  existing.amountRemaining = norm.amountRemaining;
  existing.unit = norm.unit.trim();
  existing.quantityMode = norm.quantityMode;
  existing.servingSize = norm.servingSize ?? null;
  existing.calories = norm.calories ?? null;
  existing.protein = norm.protein ?? null;
  existing.carbs = norm.carbs ?? null;
  existing.fiber = norm.fiber ?? null;
  existing.fat = norm.fat ?? null;
  existing.sodium = norm.sodium ?? null;
  existing.potassium = norm.potassium ?? null;
  existing.confidence = norm.confidence;
  existing.ranges = norm.ranges;
  existing.meal = norm.meal || null;
  if (norm.foodDefId !== undefined) existing.foodDefId = norm.foodDefId;
  if (norm.foodDefinitionId !== undefined) existing.foodDefinitionId = norm.foodDefinitionId;
  if (norm.servings !== undefined) existing.servings = norm.servings;
  if (norm.eatenServings !== undefined) existing.eatenServings = norm.eatenServings;
  if (norm.remainingServings !== undefined) existing.remainingServings = norm.remainingServings;
  existing.lockQuantity = norm.lockQuantity;
  existing.isLocked = norm.isLocked;
  existing.isCompleted = norm.isCompleted;
  delete existing.isEaten;
  existing.eatenQuantity = norm.eatenQuantity;

  return { entry: existing };
}

/**
 * Records cumulative partial consumption for a custom food / measured ingredient.
 * Updates amountEaten, derives amountRemaining = max(0, amountLogged - amountEaten),
 * and syncs eatenQuantity, lockQuantity, isLocked, and isCompleted.
 *
 * Repeated updates overwrite the current cumulative amountEaten rather than adding to it.
 *
 * @param {string} id - Custom food ID
 * @param {number} amountEaten - Cumulative amount consumed
 * @param {Object} customState - Application state (defaults to global state)
 * @returns {{ entry?: Object, errors?: string[] }}
 */
export function recordPartialConsumption(id, amountEaten, customState = state) {
  const foods = customState?.customFoods || state?.customFoods || [];
  const entry = foods.find(cf => cf.id === id);
  if (!entry) return { errors: ['Custom food not found.'] };

  if (amountEaten === null || amountEaten === undefined || amountEaten === '' || typeof amountEaten === 'boolean') {
    return { errors: ['Enter a valid eaten amount >= 0.'] };
  }
  const numEaten = Number(amountEaten);
  if (isNaN(numEaten) || !isFinite(numEaten) || numEaten < 0) {
    return { errors: ['Enter a valid eaten amount >= 0.'] };
  }

  const logged = (typeof entry.amountLogged === 'number')
    ? entry.amountLogged
    : ((typeof entry.amount === 'number') ? entry.amount : 0);

  const knownIngs = customState?.ingredients || state?.ingredients || [];
  const servingSize = resolveServingSize(entry, knownIngs);
  const synced = syncPartialServings({
    plannedPhysical: logged,
    eatenPhysical: numEaten,
    servingSize,
    plannedServings: typeof entry.servings === 'number' ? entry.servings : null,
    clampEaten: true,
  });

  entry.amountLogged = synced.plannedPhysical;
  entry.amountEaten = synced.eatenPhysical;
  entry.amountRemaining = synced.remainingPhysical;
  entry.eatenQuantity = synced.eatenPhysical;
  entry.lockQuantity = synced.eatenPhysical > 0 ? synced.eatenPhysical : null;
  entry.isLocked = entry.lockQuantity !== null;
  entry.isCompleted = synced.plannedPhysical > 0
    ? (synced.plannedPhysical - synced.eatenPhysical) < 1e-6
    : (synced.eatenPhysical > 0);
  delete entry.isEaten;
  if (servingSize && servingSize > 0) {
    entry.servingSize = servingSize;
    entry.servings = synced.plannedServings;
    entry.eatenServings = synced.eatenServings;
    entry.remainingServings = synced.remainingServings;
  } else if (typeof entry.servings === 'number') {
    entry.eatenServings = synced.eatenServings;
    entry.remainingServings = synced.remainingServings;
  }

  return { entry, errors: [] };
}

export function removeCustomFood(id) {
  const idx = state.customFoods.findIndex(cf => cf.id === id);
  if (idx === -1) return { errors: ['Custom food not found.'] };
  const removed = state.customFoods.splice(idx, 1)[0];
  return { removed };
}

/**
 * Resolves and validates an ingredient's measurement classification and unit metadata
 * using existing ingredient fields (`quantityMode`, `servingSize`, `unit`).
 *
 * @param {Object} ingredient - Ingredient definition
 * @returns {Object} Resolved measurement metadata or `{ valid: false, error }`
 */
export function resolveIngredientMeasurement(ingredient) {
  if (!ingredient || typeof ingredient !== 'object') {
    return { valid: false, error: 'Missing ingredient measurement metadata.' };
  }

  const hasRawMode = ingredient.quantityMode !== undefined &&
    ingredient.quantityMode !== null &&
    ingredient.quantityMode !== '';
  if (hasRawMode && ingredient.quantityMode !== 'discrete' && ingredient.quantityMode !== 'continuous') {
    return {
      valid: false,
      error: 'This ingredient has invalid measurement metadata (quantityMode must be "discrete" or "continuous").'
    };
  }
  const mode = hasRawMode ? ingredient.quantityMode : 'continuous';

  const rawServing = ingredient.servingSize;
  if (rawServing === null || rawServing === undefined || rawServing === '' || typeof rawServing === 'boolean') {
    return { valid: false, error: 'This ingredient does not have a valid serving size conversion factor.' };
  }
  const servingSize = Number(rawServing);
  if (!Number.isFinite(servingSize) || servingSize <= 0) {
    return { valid: false, error: 'This ingredient does not have a valid positive serving size conversion factor.' };
  }

  if (typeof ingredient.unit !== 'string' || ingredient.unit.trim() === '') {
    return { valid: false, error: 'This ingredient is missing unit measurement metadata.' };
  }
  const rawUnit = ingredient.unit.trim();
  const lowerUnit = rawUnit.toLowerCase();
  const canonicalIngUnit = lowerUnit === 'g' ? 'g' : (lowerUnit === 'ml' ? 'mL' : rawUnit);

  if (mode === 'discrete') {
    return {
      valid: true,
      mode: 'discrete',
      inputType: 'servings',
      inputLabel: 'Servings',
      unit: 'servings',
      supportedUnits: ['servings'],
      servingSize,
      servingUnit: canonicalIngUnit,
      allowFractionalServings: ingredient.allowFractionalServings !== false
    };
  }

  if (lowerUnit !== 'g' && lowerUnit !== 'ml') {
    return {
      valid: false,
      error: 'This ingredient does not have a valid g/mL serving definition and cannot be logged using this unit.'
    };
  }

  return {
    valid: true,
    mode: 'continuous',
    inputType: 'amount',
    inputLabel: 'Amount',
    unit: canonicalIngUnit,
    supportedUnits: [canonicalIngUnit],
    servingSize,
    servingUnit: canonicalIngUnit
  };
}

/**
 * Validates primary nutritional values for an ingredient without coercing
 * missing or invalid macros to zero. Supports explicit values and existing
 * range/estimated representations via getPlanningValue().
 *
 * @param {Object} ingredient - Ingredient definition
 * @returns {{ valid: boolean, macros?: Object, confidence?: Object, ranges?: Object, hasEstimates?: boolean, missingMacros?: string[], error?: string }}
 */
export function validateIngredientMacros(ingredient) {
  if (!ingredient || typeof ingredient !== 'object') {
    return { valid: false, error: 'Missing ingredient nutritional definition.', missingMacros: [...MACROS] };
  }

  const macros = {};
  const confidence = {};
  const ranges = {};
  const missingMacros = [];
  let hasEstimates = false;

  for (const m of MACROS) {
    const rawField = ingredient[m];
    const explicitConf = ingredient.confidence?.[m] ||
      (rawField && typeof rawField === 'object' ? rawField.status : undefined);
    const rawRange = ingredient.ranges?.[m] !== undefined
      ? ingredient.ranges[m]
      : (ingredient[`${m}Range`] !== undefined
        ? ingredient[`${m}Range`]
        : (rawField && typeof rawField === 'object' ? rawField.range : undefined));

    const parsedRange = parseRange(rawRange);
    const hasValidRange = Boolean(
      parsedRange &&
      !parsedRange.invalid &&
      typeof parsedRange.min === 'number' && Number.isFinite(parsedRange.min) && parsedRange.min >= 0 &&
      typeof parsedRange.max === 'number' && Number.isFinite(parsedRange.max) && parsedRange.max >= 0 &&
      parsedRange.min <= parsedRange.max
    );

    if (parsedRange && !hasValidRange) {
      return {
        valid: false,
        error: `This ingredient has an invalid nutritional range for ${m}.`,
        missingMacros: [m]
      };
    }

    if (explicitConf === 'unknown' && !hasValidRange) {
      missingMacros.push(m);
      continue;
    }

    const planVal = getPlanningValue(m, ingredient);
    if (planVal !== null && typeof planVal === 'number' && Number.isFinite(planVal) && planVal >= 0) {
      macros[m] = planVal;
      if (explicitConf === 'estimated' || hasValidRange) {
        confidence[m] = 'estimated';
        ranges[m] = hasValidRange ? { min: parsedRange.min, max: parsedRange.max } : null;
        hasEstimates = true;
      } else {
        confidence[m] = 'known';
        ranges[m] = null;
      }
      continue;
    }

    if (rawField !== null && rawField !== undefined && rawField !== '' && typeof rawField !== 'boolean') {
      const strVal = typeof rawField === 'string' ? rawField.trim() : rawField;
      if (strVal !== '') {
        const numVal = typeof strVal === 'number' ? strVal : Number(strVal);
        if (!Number.isFinite(numVal) || numVal < 0) {
          return {
            valid: false,
            error: `This ingredient has an invalid ${m} nutritional value.`,
            missingMacros: [m]
          };
        }
        macros[m] = numVal;
        confidence[m] = explicitConf === 'estimated' ? 'estimated' : 'known';
        if (confidence[m] === 'estimated') hasEstimates = true;
        ranges[m] = null;
        continue;
      }
    }

    missingMacros.push(m);
  }

  if (missingMacros.length > 0) {
    return {
      valid: false,
      error: `This ingredient is missing required nutritional values (${missingMacros.join(', ')}) and cannot be logged.`,
      missingMacros
    };
  }

  return {
    valid: true,
    macros,
    confidence,
    ranges,
    hasEstimates,
    missingMacros: []
  };
}

/**
 * Validates a measured quantity input (servings for discrete, g/mL amount for continuous)
 * against the ingredient's measurement and nutritional metadata.
 *
 * @param {Object} ingredient
 * @param {number|string} quantityInput
 * @param {string|null|undefined} unit
 * @returns {Object}
 */
export function validateMeasuredQuantityInput(ingredient, quantityInput, unit) {
  if (!ingredient || typeof ingredient !== 'object') {
    return { valid: false, error: 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.' };
  }

  const isExplicitDiscrete = ingredient.quantityMode === 'discrete';
  const parsePositiveNumber = (val) => {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
      return null;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '') return null;
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    return (typeof val === 'number' && Number.isFinite(val) && val > 0) ? val : null;
  };

  if (isExplicitDiscrete) {
    const meta = resolveIngredientMeasurement(ingredient);
    if (!meta.valid) {
      return { valid: false, error: meta.error };
    }

    const numQty = parsePositiveNumber(quantityInput);
    if (numQty === null) {
      return { valid: false, error: 'Enter a valid number of servings greater than 0.' };
    }

    if (unit !== undefined && unit !== null && unit !== '') {
      if (typeof unit !== 'string') {
        return { valid: false, error: 'Discrete ingredients must be logged in servings.' };
      }
      const lu = unit.trim().toLowerCase();
      if (lu !== 'serving' && lu !== 'servings') {
        return { valid: false, error: 'Discrete ingredients must be logged in servings.' };
      }
    }

    if (!meta.allowFractionalServings && !Number.isInteger(numQty)) {
      return { valid: false, error: 'This discrete ingredient requires whole-number servings.' };
    }

    const macroCheck = validateIngredientMacros(ingredient);
    if (!macroCheck.valid) {
      return { valid: false, error: macroCheck.error };
    }

    return {
      valid: true,
      meta,
      macroCheck,
      servings: numQty,
      physicalAmount: numQty * meta.servingSize,
      physicalUnit: meta.servingUnit,
      inputUnit: 'servings'
    };
  }

  // Continuous (or invalid/unspecified quantityMode)
  if (ingredient.quantityMode !== undefined && ingredient.quantityMode !== null && ingredient.quantityMode !== '' && ingredient.quantityMode !== 'continuous') {
    return {
      valid: false,
      error: 'This ingredient has invalid measurement metadata (quantityMode must be "discrete" or "continuous").'
    };
  }

  const numAmount = parsePositiveNumber(quantityInput);
  if (numAmount === null) {
    return { valid: false, error: 'Enter a valid amount greater than 0 g or mL.' };
  }

  if (typeof unit !== 'string' || unit.trim() === '') {
    return { valid: false, error: 'Unit must be either g or mL.' };
  }
  const lowerUnit = unit.trim().toLowerCase();
  let canonicalUnit;
  if (lowerUnit === 'g') {
    canonicalUnit = 'g';
  } else if (lowerUnit === 'ml') {
    canonicalUnit = 'mL';
  } else {
    return { valid: false, error: 'Unit must be either g or mL.' };
  }

  const meta = resolveIngredientMeasurement(ingredient);
  if (!meta.valid) {
    return { valid: false, error: meta.error };
  }

  let physicalAmount = numAmount;
  let usedDensity = false;
  let densityUsed = null;
  if (canonicalUnit !== meta.unit) {
    const conv = convertQuantity(numAmount, canonicalUnit, meta.unit, { density: ingredient.density });
    if (!conv.ok) {
      if (conv.reason === 'invalid_density') {
        return {
          valid: false,
          error: `Invalid ingredient density for converting ${canonicalUnit} to ${meta.unit}; density must be a positive number (g/mL).`
        };
      }
      return { valid: false, error: 'This ingredient does not have a valid g/mL serving definition and cannot be logged using this unit.' };
    }
    physicalAmount = conv.value;
    usedDensity = conv.usedDensity;
    densityUsed = conv.usedDensity ? conv.density : null;
  }

  const macroCheck = validateIngredientMacros(ingredient);
  if (!macroCheck.valid) {
    return { valid: false, error: macroCheck.error };
  }

  return {
    valid: true,
    meta,
    macroCheck,
    servings: physicalAmount / meta.servingSize,
    physicalAmount,
    physicalUnit: meta.unit,
    inputUnit: canonicalUnit,
    inputAmount: numAmount,
    usedDensity,
    ...(densityUsed !== null ? { density: densityUsed } : {})
  };
}

/**
 * Logs an actual consumed quantity of an existing ingredient by ingredient ID.
 *
 * Automatically validates discrete (servings) vs continuous (g/mL) metadata
 * without silently substituting units or missing nutritional values.
 *
 * @param {string} foodDefId - The ingredient's immutable ID
 * @param {number|string} actualQuantity - Servings (for discrete) or physical amount in g/mL (for continuous)
 * @param {string|null|undefined} unit - 'servings' (discrete) or 'g' / 'mL' (continuous)
 * @param {Object} customState - Application state (defaults to global state)
 * @returns {{ entry?: Object, errors?: string[] }}
 */
export function createCustomFoodFromIngredient(foodDefId, actualQuantity, unit, customState = state) {
  // 1. Validate ID
  if (foodDefId === undefined || foodDefId === null || typeof foodDefId !== 'string' || foodDefId.trim() === '') {
    return { errors: ['You need to enter an ingredient ID.'] };
  }

  const trimmedId = foodDefId.trim().toUpperCase();

  // 2. Resolve ingredient against existing ingredient definitions (exact match, case-insensitive)
  const ingredients = customState?.ingredients || state?.ingredients || [];
  const ingredient = findIngredientById(trimmedId, ingredients);

  if (!ingredient) {
    return { errors: ['That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.'] };
  }

  // 3. Validate quantity, measurement metadata, unit compatibility, and macros
  const validated = validateMeasuredQuantityInput(ingredient, actualQuantity, unit);
  if (!validated.valid) {
    return { errors: [validated.error] };
  }

  const { meta, macroCheck, servings, physicalAmount, physicalUnit } = validated;

  // 4. Calculate nutrition directly from source ingredient serving definition
  const calories = macroCheck.macros.calories * servings;
  const protein = macroCheck.macros.protein * servings;
  const carbs = macroCheck.macros.carbs * servings;
  const fat = macroCheck.macros.fat * servings;
  const fiber = scaleNutrientByServings(ingredient.fiber, servings);
  const sodium = scaleNutrientByServings(ingredient.sodium, servings);
  const potassium = scaleNutrientByServings(ingredient.potassium, servings);

  const scaledRanges = {
    calories: macroCheck.ranges.calories ? { min: macroCheck.ranges.calories.min * servings, max: macroCheck.ranges.calories.max * servings } : null,
    protein: macroCheck.ranges.protein ? { min: macroCheck.ranges.protein.min * servings, max: macroCheck.ranges.protein.max * servings } : null,
    carbs: macroCheck.ranges.carbs ? { min: macroCheck.ranges.carbs.min * servings, max: macroCheck.ranges.carbs.max * servings } : null,
    fat: macroCheck.ranges.fat ? { min: macroCheck.ranges.fat.min * servings, max: macroCheck.ranges.fat.max * servings } : null,
    fiber: null,
    sodium: null,
    potassium: null
  };

  // 5. Construct custom food entry
  const customFoodId = generateId('cf');
  const entry = {
    id: customFoodId,
    name: ingredient.name,
    foodDefId: ingredient.id,
    foodDefinitionId: ingredient.id,
    amount: physicalAmount,
    amountLogged: physicalAmount,
    amountEaten: physicalAmount,
    amountRemaining: 0,
    unit: physicalUnit,
    servings,
    servingSize: meta.servingSize,
    eatenServings: servings,
    remainingServings: 0,
    quantityMode: meta.mode,
    calories,
    protein,
    carbs,
    fiber,
    fat,
    sodium,
    potassium,
    confidence: {
      calories: macroCheck.confidence.calories,
      protein: macroCheck.confidence.protein,
      carbs: macroCheck.confidence.carbs,
      fiber: fiber !== null ? 'known' : 'unknown',
      fat: macroCheck.confidence.fat,
      sodium: sodium !== null ? 'known' : 'unknown',
      potassium: potassium !== null ? 'known' : 'unknown'
    },
    ranges: scaledRanges,
    meal: null,
    lockQuantity: physicalAmount > 0 ? physicalAmount : null,
    isLocked: physicalAmount > 0,
    isCompleted: true,
    eatenQuantity: physicalAmount
  };

  // 6. Add to customFoods
  const targetFoods = customState?.customFoods || state?.customFoods;
  if (Array.isArray(targetFoods)) {
    targetFoods.push(entry);
  }

  return { entry, errors: [] };
}

// ── Aggregation ─────────────────────────────

/**
 * Returns true if a custom food entry is assigned to the given meal reference.
 */
export function isCustomFoodInMeal(cf, mealRef, meals = state.meals) {
  if (!cf || typeof cf !== 'object' || !cf.meal || !mealRef) return false;
  if (typeof cf.meal === 'string' && cf.meal.trim().toLowerCase() === 'unassigned') return false;

  const mealsList = Array.isArray(meals) ? meals : [];
  const targetId = typeof mealRef === 'object' ? mealRef.id : mealRef;
  const targetName = typeof mealRef === 'object' ? mealRef.name : null;

  if ((targetId && cf.meal === targetId) || (targetName && cf.meal === targetName)) {
    return true;
  }

  const cfResolved = resolveMeal(cf.meal, mealsList);
  if (!cfResolved) return false;

  if (targetId && (cfResolved.id === targetId || cfResolved.name === targetId)) return true;
  if (targetName && (cfResolved.id === targetName || cfResolved.name === targetName)) return true;

  if (typeof mealRef === 'string') {
    const targetResolved = resolveMeal(mealRef, mealsList);
    if (targetResolved && (cfResolved.id === targetResolved.id || cfResolved.name === targetResolved.name)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns custom food entries assigned to the specified meal.
 */
export function getCustomFoodsForMeal(mealRef, customFoods = null, meals = null) {
  const foods = Array.isArray(customFoods) ? customFoods : (state.customFoods || []);
  if (!mealRef) return [];
  const mealsList = Array.isArray(meals) ? meals : state.meals;
  return foods.filter(cf => isCustomFoodInMeal(cf, mealRef, mealsList));
}

/**
 * Returns custom food entries not assigned to any meal in the meals list.
 */
export function getUnassignedCustomFoods(customFoods = null, meals = null) {
  const foods = Array.isArray(customFoods) ? customFoods : (state.customFoods || []);
  const mealsList = Array.isArray(meals) ? meals : (state.meals || []);
  return foods.filter(cf => {
    if (!cf || !cf.meal) return true;
    return !mealsList.some(m => isCustomFoodInMeal(cf, m, mealsList));
  });
}

/**
 * Aggregates custom food nutrition.
 *
 * Canonical modes:
 * - Default (`usePlanning: false, useLogged: false`): ACTUAL CONSUMPTION.
 *   Uses `resolveCustomFoodConsumedQuantity()` so `amountEaten` is authoritative:
 *   excludes zero-consumption entries (`eatenQuantity <= 0`) and scales all 7
 *   nutrients by `eatenQuantity / amountLogged`. Matches snapshots exactly.
 * - `usePlanning: true`: Planning values (unscaled, includes all entries) for
 *   solver target budgeting (`getRemainingTargets`, `getRemainingMealTarget`, etc.).
 * - `useLogged: true`: Full logged/recorded values (unscaled, includes all entries)
 *   solely for preserving existing solver `total_error` constraint semantics.
 *
 * Per-macro returns: { total: number, known: number, hasUnknown: boolean, hasKnown: boolean }
 * (`known` is an alias to `total` for backward compatibility).
 *
 * @param {string|object|null} mealFilter - if provided, only include custom foods assigned to this meal
 * @param {Array} customFoods - optional custom foods array (defaults to state.customFoods)
 * @param {object} options - { usePlanning?: boolean, useLogged?: boolean, meals?: Array, eatenItems?: Object, claimedKeys?: Set }
 */
export function aggregateCustomFoods(mealFilter = null, customFoods = null, options = {}) {
  const usePlanning = Boolean(options && options.usePlanning);
  const useLogged = Boolean(options && options.useLogged);
  const useActualConsumption = !usePlanning && !useLogged;
  const foods = customFoods || state.customFoods;
  const mealsList = options?.meals || state.meals;
  const eatenItems = options?.eatenItems !== undefined ? options.eatenItems : (state.eatenItems || {});
  const claimedKeys = options?.claimedKeys ?? null;
  const result = {};
  NUTRIENTS.forEach(m => {
    result[m] = { total: 0, known: 0, hasUnknown: false, hasKnown: false };
  });

  const filtered = mealFilter
    ? getCustomFoodsForMeal(mealFilter, foods, mealsList)
    : foods;

  filtered.forEach(cf => {
    let ratio = 1;
    if (useActualConsumption) {
      const resolved = resolveCustomFoodConsumedQuantity(cf, eatenItems, claimedKeys);
      if (!(resolved.eatenQuantity > 0)) return;
      ratio = resolved.ratio;
    }

    NUTRIENTS.forEach(m => {
      const pVal = getPlanningValue(m, cf);
      const rVal = getRecordedValue(m, cf);
      const parsedRaw = parseOptionalNutrient(cf[m]);
      const status = cf.confidence?.[m] || (parsedRaw === null ? 'unknown' : 'known');
      if (status === 'unknown' && pVal === null) {
        result[m].hasUnknown = true;
      }

      if (usePlanning) {
        if (pVal !== null) {
          result[m].total += pVal;
          result[m].known += pVal;
          result[m].hasKnown = true;
        } else {
          result[m].hasUnknown = true;
        }
      } else {
        const rawVal = rVal !== null ? rVal : pVal;
        if (rawVal !== null) {
          const contrib = useActualConsumption ? rawVal * ratio : rawVal;
          result[m].total += contrib;
          result[m].known += contrib;
          result[m].hasKnown = true;
        } else {
          result[m].hasUnknown = true;
        }
      }
    });
  });

  return result;
}

/**
 * Counts how many custom food entries contribute to actual consumption
 * (`eatenQuantity > 0` under canonical `resolveCustomFoodConsumedQuantity()`).
 */
export function countConsumedCustomFoods(customFoods = null, eatenItems = null) {
  const foods = Array.isArray(customFoods) ? customFoods : (state.customFoods || []);
  const eatenMap = eatenItems !== null && eatenItems !== undefined ? eatenItems : (state.eatenItems || {});
  let count = 0;
  foods.forEach(cf => {
    if (resolveCustomFoodConsumedQuantity(cf, eatenMap).eatenQuantity > 0) {
      count++;
    }
  });
  return count;
}

/**
 * Summarizes custom food nutrient totals into flat canonical totals with unknown flags.
 * By default reflects actual consumption (excludes zero-eaten, scales partial entries).
 */
export function summarizeCustomFoodTotals(customFoods = null, options = {}) {
  const foods = Array.isArray(customFoods) ? customFoods : (state.customFoods || []);
  const mealFilter = options?.mealFilter ?? null;
  const mealsList = options?.meals || state.meals;
  const eatenItems = options?.eatenItems !== undefined ? options.eatenItems : (state.eatenItems || {});
  const filtered = mealFilter
    ? getCustomFoodsForMeal(mealFilter, foods, mealsList)
    : foods;
  const agg = aggregateCustomFoods(null, filtered, options);
  const useFullCount = Boolean(options?.usePlanning || options?.useLogged);
  const activeCount = useFullCount
    ? filtered.length
    : countConsumedCustomFoods(filtered, eatenItems);
  const totals = {};

  NUTRIENTS.forEach(k => {
    if (MACROS.includes(k)) {
      totals[k] = agg[k].known;
    } else {
      totals[k] = activeCount === 0 ? 0 : (agg[k].hasKnown ? agg[k].known : null);
    }
    totals[`${k}Unknown`] = agg[k].hasUnknown;
    totals[`${k}HasKnown`] = agg[k].hasKnown;
  });

  return totals;
}

/**
 * Combines optimized nutrient totals and custom food totals into
 * reconciled combined totals without double-counting or fabricating unknowns.
 */
export function combineNutrientTotals(optimizedTotals, customFoodTotals, optCount = 0, cfCount = 0) {
  const combined = {};

  if (optCount === 0 && cfCount === 0) {
    NUTRIENTS.forEach(k => {
      combined[k] = 0;
      combined[`${k}Unknown`] = false;
    });
    return combined;
  }

  NUTRIENTS.forEach(k => {
    const rawOpt = optimizedTotals?.[k];
    const optVal = (optCount > 0 && typeof rawOpt === 'number' && Number.isFinite(rawOpt))
      ? rawOpt
      : null;

    const rawCf = customFoodTotals?.[k];
    const cfHasKnownFlag = customFoodTotals?.[`${k}HasKnown`];
    const cfHasVal = cfCount > 0 && typeof rawCf === 'number' && Number.isFinite(rawCf) &&
      (cfHasKnownFlag !== undefined ? Boolean(cfHasKnownFlag) : !customFoodTotals?.[`${k}Unknown`]);
    const cfVal = cfHasVal ? rawCf : null;

    const hasKnown = optVal !== null || cfVal !== null;
    const hasUnknown = Boolean(optimizedTotals?.[`${k}Unknown`]) || Boolean(customFoodTotals?.[`${k}Unknown`]);

    combined[k] = hasKnown ? ((optVal ?? 0) + (cfVal ?? 0)) : null;
    combined[`${k}Unknown`] = hasUnknown;
  });

  return combined;
}

/**
 * Canonical meal-level nutrient aggregator for solver results, UI, and formatters.
 * Resolves optimized-only totals, custom-food totals, combined totals, and aligned targets.
 */
export function resolveMealTotals(meal, customFoods = null, meals = null, options = {}) {
  const mealsList = Array.isArray(meals) ? meals : state.meals;
  const foods = Array.isArray(customFoods) ? customFoods : (state.customFoods || []);
  const eatenItems = options?.eatenItems !== undefined ? options.eatenItems : (state.eatenItems || {});
  const assignedCustom = meal ? getCustomFoodsForMeal(meal, foods, mealsList) : [];
  const customFoodTotals = summarizeCustomFoodTotals(assignedCustom, { meals: mealsList, eatenItems });
  const activeCfCount = countConsumedCustomFoods(assignedCustom, eatenItems);

  const items = Array.isArray(meal?.items) ? meal.items : [];
  let optimizedTotals;
  let optCount;

  if (meal?.optimizedTotals && typeof meal.optimizedTotals === 'object') {
    optimizedTotals = meal.optimizedTotals;
    optCount = items.length;
  } else if (meal?.combinedTotals && typeof meal.combinedTotals === 'object') {
    const targetCalories = typeof meal?.targetCalories === 'number' && Number.isFinite(meal.targetCalories)
      ? meal.targetCalories
      : null;
    const remainingTargetCalories = typeof meal?.remainingTargetCalories === 'number' && Number.isFinite(meal.remainingTargetCalories)
      ? meal.remainingTargetCalories
      : (targetCalories !== null
        ? (targetCalories > 0
          ? getRemainingMealTarget(meal, targetCalories, assignedCustom, { meals: mealsList }).value
          : 0)
        : null);
    const calDeviation = (targetCalories !== null && typeof meal.combinedTotals.calories === 'number')
      ? meal.combinedTotals.calories - targetCalories
      : null;
    return {
      assignedCustom,
      optimizedTotals: aggregateNutrientFields([], NUTRIENTS),
      customFoodTotals: meal.customFoodTotals || customFoodTotals,
      combinedTotals: meal.combinedTotals,
      targetCalories,
      remainingTargetCalories,
      calDeviation,
      optimizedCalDeviation: null
    };
  } else if (items.length > 0 && items.some(it => typeof it?.calories === 'number')) {
    optimizedTotals = aggregateNutrientFields(items, NUTRIENTS);
    optCount = items.length;
  } else if (meal && (typeof meal.calories === 'number' || typeof meal.protein === 'number' || typeof meal.carbs === 'number' || typeof meal.fat === 'number')) {
    optimizedTotals = {};
    NUTRIENTS.forEach(k => {
      const val = meal[k];
      optimizedTotals[k] = typeof val === 'number' && Number.isFinite(val) ? val : null;
      optimizedTotals[`${k}Unknown`] = Boolean(meal[`${k}Unknown`]);
    });
    optCount = (items.length > 0 || NUTRIENTS.some(k => typeof optimizedTotals[k] === 'number')) ? 1 : 0;
  } else {
    optimizedTotals = aggregateNutrientFields([], NUTRIENTS);
    optCount = 0;
  }

  const combinedTotals = combineNutrientTotals(
    optimizedTotals,
    customFoodTotals,
    optCount,
    activeCfCount
  );

  const targetCalories = typeof meal?.targetCalories === 'number' && Number.isFinite(meal.targetCalories)
    ? meal.targetCalories
    : null;
  const remainingTargetCalories = targetCalories !== null
    ? (targetCalories > 0
      ? getRemainingMealTarget(meal, targetCalories, assignedCustom, { meals: mealsList }).value
      : 0)
    : null;

  const calDeviation = (targetCalories !== null && typeof combinedTotals.calories === 'number')
    ? combinedTotals.calories - targetCalories
    : null;
  const optimizedCalDeviation = (remainingTargetCalories !== null && typeof optimizedTotals.calories === 'number')
    ? optimizedTotals.calories - remainingTargetCalories
    : null;

  return {
    assignedCustom,
    optimizedTotals,
    customFoodTotals,
    combinedTotals,
    targetCalories,
    remainingTargetCalories,
    calDeviation,
    optimizedCalDeviation
  };
}

/**
 * Computes remaining daily targets after subtracting planning custom food contributions.
 *
 * For each macro:
 * - If all custom foods have known values: remaining = target - sum(planning)
 * - If any custom food has unknown: remaining = target (no constraint imposed)
 *   but available contributions are still accumulated in consumed.
 *
 * @returns {{ [macro]: { value: number, known: boolean, consumed: number } }}
 */
export function getRemainingTargets(targets, customFoods = null) {
  const agg = aggregateCustomFoods(null, customFoods, { usePlanning: true });
  const result = {};

  MACROS.forEach(m => {
    const target = targets[m] || 0;
    if (agg[m].hasUnknown) {
      // Can't constrain this dimension — use original target
      result[m] = {
        value: target,
        known: false,
        consumed: agg[m].total
      };
    } else {
      result[m] = {
        value: target - agg[m].total,
        known: true,
        consumed: agg[m].total
      };
    }
  });

  return result;
}

/**
 * Computes remaining meal-level calorie allocation after subtracting
 * planning custom foods assigned to that meal.
 *
 * @returns {{ value: number, consumed: number, known: boolean }}
 */
export function getRemainingMealTarget(mealId, mealCalTarget, customFoods = null, options = {}) {
  const agg = aggregateCustomFoods(mealId, customFoods, { ...options, usePlanning: true });
  const calAgg = agg.calories;

  if (calAgg.hasUnknown) {
    return { value: mealCalTarget, consumed: calAgg.total, known: false };
  }
  return { value: mealCalTarget - calAgg.total, consumed: calAgg.total, known: true };
}

/**
 * Detects macro dimensions where planning custom food totals exceed daily targets.
 *
 * @returns {Array<{ macro: string, target: number, consumed: number, deficit: number }>}
 */
export function detectInfeasibleDimensions(targets, customFoods = null) {
  const agg = aggregateCustomFoods(null, customFoods, { usePlanning: true });
  const issues = [];

  MACROS.forEach(m => {
    if (!agg[m].hasUnknown) {
      const target = targets[m] || 0;
      if (agg[m].total > target) {
        issues.push({
          macro: m,
          target,
          consumed: agg[m].total,
          deficit: agg[m].total - target
        });
      }
    }
  });

  return issues;
}

/**
 * Validates a custom food entry loaded from persistence.
 * Returns true if the entry is structurally valid, false otherwise.
 */
export function isValidCustomFoodEntry(cf) {
  if (!cf || typeof cf !== 'object') return false;
  if (typeof cf.id !== 'string' || cf.id.trim() === '') return false;
  if (typeof cf.name !== 'string' || cf.name.trim() === '') return false;
  if (typeof cf.amount !== 'number' || isNaN(cf.amount) || cf.amount <= 0) return false;
  if (typeof cf.unit !== 'string' || cf.unit.trim() === '') return false;

  for (const m of NUTRIENTS) {
    const v = cf[m];
    if (v !== null && v !== undefined) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return false;
    }
    if (cf.ranges && cf.ranges[m]) {
      const r = cf.ranges[m];
      if (typeof r !== 'object') return false;
      if (typeof r.min !== 'number' || !Number.isFinite(r.min) || r.min < 0) return false;
      if (typeof r.max !== 'number' || !Number.isFinite(r.max) || r.max < 0) return false;
      if (r.min > r.max) return false;
      if (v !== null && v !== undefined && (v < r.min || v > r.max)) return false;
    }
  }

  return true;
}

/**
 * Canonical meal resolver for custom foods.
 * Resolves a meal reference string (id or name) against the meals list.
 * Returns { id: string, name: string } if resolved, or null if unassigned.
 */
export function resolveMeal(mealRef, meals = state.meals) {
  if (!mealRef || typeof mealRef !== 'string') return null;
  const trimmed = mealRef.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'unassigned') return null;

  const mealList = Array.isArray(meals) ? meals : [];
  const found = mealList.find(m =>
    m.id === trimmed ||
    m.name === trimmed ||
    (typeof m.name === 'string' && m.name.toLowerCase() === trimmed.toLowerCase())
  );

  if (found) {
    return { id: found.id, name: found.name };
  }

  return { id: trimmed, name: trimmed };
}
