// ══════════════════════════════════════════
// INGREDIENT SORTING — Centralized Pure Sorting Module
// ══════════════════════════════════════════
// Pure module. No DOM dependency.
//
// Reuses canonical calculation helpers without duplication:
//   - Nutrition per 100 g: normalizeNutritionPerBasis() from ./units.js
//   - Physical unit dim:   normalizePhysicalUnit() from ./units.js
//   - Nutrient metadata:   ALL_NUTRIENTS, NUTRIENT_META from ./nutrients.js
//   - Appraisal scores:    APPRAISAL_METRICS, evaluateMetric() from ./appraiser.js
//   - Property domains:    AVAILABILITY_STATES, PREFERENCE_STATES from ./state.js
//
// Guarantees:
//   - Never mutates the input ingredients array or any ingredient record.
//   - Never assumes 1 mL = 1 g or uses a fallback density.
//   - Never coerces missing/invalid nutrient values to 0.
//   - Never coerces missing/invalid property states to defaults or unavailable states.
//   - Always places unavailable/missing values AFTER valid values regardless of direction.
//   - Keeps ties stable using original database order.

import { ALL_NUTRIENTS, NUTRIENT_META } from './nutrients.js';
import { normalizeNutritionPerBasis, normalizePhysicalUnit } from './units.js';
import { APPRAISAL_METRICS, evaluateMetric } from './appraiser.js';
import { AVAILABILITY_STATES, PREFERENCE_STATES } from './state.js';

export const DEFAULT_SORT_STATE = Object.freeze({
  key: 'default',
  direction: 'asc'
});

const NUTRITION_LABELS = Object.freeze({
  calories: 'Calories',
  protein: 'Protein',
  carbs: 'Carbohydrates',
  fat: 'Fat',
  fiber: 'Fiber',
  sodium: 'Sodium',
  potassium: 'Potassium'
});

const BASIC_CRITERIA = Object.freeze([
  Object.freeze({
    key: 'default',
    category: 'basic',
    label: 'Default order',
    shortLabel: 'Default',
    defaultDirection: 'asc',
    valueType: 'order'
  }),
  Object.freeze({
    key: 'name',
    category: 'basic',
    label: 'Name',
    shortLabel: 'Name',
    defaultDirection: 'asc',
    valueType: 'text'
  }),
  Object.freeze({
    key: 'recency',
    category: 'basic',
    label: 'Recently added',
    shortLabel: 'Added',
    defaultDirection: 'desc',
    valueType: 'recency'
  })
]);

const NUTRITION_CRITERIA = Object.freeze(
  ALL_NUTRIENTS.map(nutrientKey => {
    const meta = NUTRIENT_META[nutrientKey];
    const baseLabel = NUTRITION_LABELS[nutrientKey] || meta?.label || nutrientKey;
    return Object.freeze({
      key: `nutrition:${nutrientKey}`,
      nutrientKey,
      category: 'nutrition',
      label: `${baseLabel} / 100 g`,
      shortLabel: baseLabel,
      unit: `${meta?.unit || ''} / 100 g`,
      defaultDirection: 'desc',
      valueType: 'number'
    });
  })
);

const INTRINSIC_CRITERIA = Object.freeze(
  APPRAISAL_METRICS
    .filter(m => m.category === 'intrinsic')
    .map(m => Object.freeze({
      key: `appraisal:${m.id}`,
      metricId: m.id,
      abbr: m.abbr,
      category: 'intrinsic',
      label: `${m.abbr} · ${m.name}`,
      shortLabel: m.abbr,
      name: m.name,
      unit: '0.00–1.00',
      directionHint: m.direction,
      defaultDirection: 'desc',
      valueType: 'score'
    }))
);

const SERVING_CRITERIA = Object.freeze(
  APPRAISAL_METRICS
    .filter(m => m.category === 'serving')
    .map(m => Object.freeze({
      key: `appraisal:${m.id}`,
      metricId: m.id,
      abbr: m.abbr,
      category: 'serving',
      label: `${m.abbr} · ${m.name}`,
      shortLabel: m.abbr,
      name: m.name,
      unit: '0.00–1.00',
      directionHint: m.direction,
      defaultDirection: 'desc',
      valueType: 'score'
    }))
);

const AVAILABILITY_RANK = Object.freeze(
  Object.fromEntries(AVAILABILITY_STATES.map((s, idx) => [s, idx]))
);
const PREFERENCE_RANK = Object.freeze(
  Object.fromEntries(PREFERENCE_STATES.map((s, idx) => [s, idx]))
);

const PROPERTY_CRITERIA = Object.freeze([
  Object.freeze({
    key: 'property:quantityMode',
    category: 'properties',
    label: 'Quantity Mode',
    shortLabel: 'Quantity Mode',
    defaultDirection: 'asc',
    valueType: 'enum',
    ascLabel: 'Mass first',
    descLabel: 'Volume first',
    ascSummary: 'Quantity Mode (mass first)',
    descSummary: 'Quantity Mode (volume first)'
  }),
  Object.freeze({
    key: 'property:availability',
    category: 'properties',
    label: 'Availability',
    shortLabel: 'Availability',
    defaultDirection: 'asc',
    valueType: 'enum',
    ascLabel: 'Available first',
    descLabel: 'Unavailable first',
    ascSummary: 'Availability (available first)',
    descSummary: 'Availability (unavailable first)'
  }),
  Object.freeze({
    key: 'property:preference',
    category: 'properties',
    label: 'Preference',
    shortLabel: 'Preference',
    defaultDirection: 'asc',
    valueType: 'enum',
    ascLabel: 'Preferred first',
    descLabel: 'Non-preferred first',
    ascSummary: 'Preference (preferred first)',
    descSummary: 'Preference (non-preferred first)'
  })
]);

export const SORT_CATEGORIES = Object.freeze([
  Object.freeze({
    id: 'basic',
    label: 'Basic',
    criteria: BASIC_CRITERIA
  }),
  Object.freeze({
    id: 'nutrition',
    label: 'Nutritional Composition (per 100 g)',
    criteria: NUTRITION_CRITERIA
  }),
  Object.freeze({
    id: 'intrinsic',
    label: 'Intrinsic Quality',
    criteria: INTRINSIC_CRITERIA
  }),
  Object.freeze({
    id: 'serving',
    label: 'Serving Contribution',
    criteria: SERVING_CRITERIA
  }),
  Object.freeze({
    id: 'properties',
    label: 'Ingredient Properties',
    criteria: PROPERTY_CRITERIA
  })
]);

export const SORT_CRITERIA = Object.freeze([
  ...BASIC_CRITERIA,
  ...NUTRITION_CRITERIA,
  ...INTRINSIC_CRITERIA,
  ...SERVING_CRITERIA,
  ...PROPERTY_CRITERIA
]);

const CRITERIA_BY_KEY = new Map(SORT_CRITERIA.map(c => [c.key, c]));
const APPRAISAL_BY_ID = new Map(APPRAISAL_METRICS.map(m => [m.id, m]));

/**
 * Looks up a sorting criterion definition by key.
 *
 * @param {string} key
 * @returns {object|null}
 */
export function getSortCriterion(key) {
  return CRITERIA_BY_KEY.get(key) || null;
}

/**
 * Validates and normalizes a sort state object without mutating it.
 *
 * @param {object|null|undefined} sortState
 * @returns {{ key: string, direction: 'asc'|'desc' }}
 */
export function normalizeSortState(sortState) {
  if (!sortState || typeof sortState !== 'object') {
    return { ...DEFAULT_SORT_STATE };
  }
  const criterion = getSortCriterion(sortState.key);
  if (!criterion) {
    return { ...DEFAULT_SORT_STATE };
  }
  if (criterion.key === 'default') {
    return { key: 'default', direction: 'asc' };
  }
  const direction = sortState.direction === 'asc' || sortState.direction === 'desc'
    ? sortState.direction
    : criterion.defaultDirection;
  return { key: criterion.key, direction };
}

/**
 * Creates a non-mutating session recency tracker backed by a WeakMap.
 * Preserves the database's insertion convention (index 0 = oldest, last = newest)
 * without adding timestamps or metadata to ingredient records.
 *
 * @returns {{ capture(ingredients: Array): void, getKey(ingredient: object, fallbackIndex: number): number, reset(ingredients?: Array): void }}
 */
export function createRecencyTracker() {
  let keys = new WeakMap();
  let nextSeq = 0;

  function ensureKey(ingredient) {
    if (!ingredient || typeof ingredient !== 'object') {
      return nextSeq++;
    }
    if (!keys.has(ingredient)) {
      keys.set(ingredient, nextSeq++);
    }
    return keys.get(ingredient);
  }

  return {
    /**
     * Ensures every ingredient in the list has a stable monotonic order key.
     * Existing keys are preserved; newly appended ingredients get higher keys.
     */
    capture(ingredients) {
      if (!Array.isArray(ingredients)) return;
      for (const ing of ingredients) {
        ensureKey(ing);
      }
    },

    /**
     * Returns the stable session recency key for an ingredient (higher = newer).
     */
    getKey(ingredient, fallbackIndex = 0) {
      if (!ingredient || typeof ingredient !== 'object') {
        return fallbackIndex;
      }
      return ensureKey(ingredient);
    },

    /**
     * Clears tracked keys and optionally re-captures the baseline order of a newly loaded list.
     */
    reset(ingredients = null) {
      keys = new WeakMap();
      nextSeq = 0;
      if (Array.isArray(ingredients)) {
        for (const ing of ingredients) {
          ensureKey(ing);
        }
      }
    }
  };
}

/**
 * Returns a human-readable direction label for the given criterion and direction.
 *
 * @param {string} key
 * @param {'asc'|'desc'} direction
 * @returns {string}
 */
export function getSortDirectionLabel(key, direction) {
  const norm = normalizeSortState({ key, direction });
  if (norm.key === 'default') return 'Database order';
  if (norm.key === 'name') return norm.direction === 'asc' ? 'A–Z' : 'Z–A';
  if (norm.key === 'recency') return norm.direction === 'desc' ? 'Newest' : 'Oldest';
  const criterion = getSortCriterion(norm.key);
  if (criterion?.ascLabel && criterion?.descLabel) {
    return norm.direction === 'asc' ? criterion.ascLabel : criterion.descLabel;
  }
  return norm.direction === 'asc' ? 'Low–High' : 'High–Low';
}

/**
 * Returns a concise human-readable summary label for the active sort state.
 *
 * @param {object} sortState
 * @returns {string}
 */
export function formatActiveSortLabel(sortState) {
  const norm = normalizeSortState(sortState);
  if (norm.key === 'default') return 'Default order';
  if (norm.key === 'name') {
    return norm.direction === 'asc' ? 'Alphabetical (A–Z)' : 'Reverse alphabetical (Z–A)';
  }
  if (norm.key === 'recency') {
    return norm.direction === 'desc' ? 'Recently added (newest first)' : 'Oldest added (oldest first)';
  }
  const criterion = getSortCriterion(norm.key);
  if (criterion?.ascSummary && criterion?.descSummary) {
    return norm.direction === 'asc' ? criterion.ascSummary : criterion.descSummary;
  }
  const arrow = norm.direction === 'asc' ? '↑' : '↓';
  const dirLabel = getSortDirectionLabel(norm.key, norm.direction);
  return `${criterion.label} · ${arrow} ${dirLabel}`;
}

/**
 * Computes the canonical sort value for a single ingredient under the given criterion.
 * Never coerces missing values to 0 and never assumes 1 mL = 1 g.
 *
 * @param {object} ingredient
 * @param {string} sortKey
 * @param {object} [options={}]
 * @param {number} [options.originalIndex=0]
 * @param {object|null} [options.recencyTracker=null]
 * @param {number|string|null|undefined} [options.servings=undefined]
 * @param {object|null} [options.appraisalConfig=undefined]
 * @returns {{ value: number|string|null, available: boolean, reason?: string }}
 */
export function getSortValueForIngredient(ingredient, sortKey, options = {}) {
  const {
    originalIndex = 0,
    recencyTracker = null,
    servings = undefined,
    appraisalConfig = undefined
  } = options;

  const criterion = getSortCriterion(sortKey);
  if (!criterion || criterion.key === 'default') {
    return { value: originalIndex, available: true };
  }

  if (criterion.key === 'name') {
    const rawName = typeof ingredient?.name === 'string' ? ingredient.name.trim() : '';
    if (!rawName) {
      return { value: null, available: false, reason: 'missing_name' };
    }
    return { value: rawName, available: true };
  }

  if (criterion.key === 'recency') {
    const key = recencyTracker && typeof recencyTracker.getKey === 'function'
      ? recencyTracker.getKey(ingredient, originalIndex)
      : originalIndex;
    return { value: key, available: true };
  }

  if (criterion.category === 'nutrition') {
    const norm = normalizeNutritionPerBasis(ingredient, 'g', {
      basisAmount: 100,
      nutrients: [criterion.nutrientKey]
    });
    if (!norm.ok) {
      return { value: null, available: false, reason: norm.reason };
    }
    const nutrientVal = norm.nutrients[criterion.nutrientKey];
    if (typeof nutrientVal !== 'number' || !Number.isFinite(nutrientVal)) {
      return { value: null, available: false, reason: 'missing_nutrient' };
    }
    return { value: nutrientVal, available: true };
  }

  if (criterion.category === 'intrinsic' || criterion.category === 'serving') {
    const metric = APPRAISAL_BY_ID.get(criterion.metricId);
    if (!metric) {
      return { value: null, available: false, reason: 'unknown_metric' };
    }
    const evalOpts = {};
    if (appraisalConfig) evalOpts.config = appraisalConfig;
    if (criterion.category === 'serving' && servings !== undefined) {
      evalOpts.servings = servings;
    }
    const outcome = evaluateMetric(ingredient, metric, evalOpts);
    if (typeof outcome.score !== 'number' || !Number.isFinite(outcome.score)) {
      return { value: null, available: false, reason: outcome.naReason || outcome.naStatus || 'unavailable' };
    }
    return { value: outcome.score, available: true };
  }

  if (criterion.category === 'properties') {
    if (criterion.key === 'property:quantityMode') {
      const rawUnit = ingredient?.unit;
      if (rawUnit === undefined || rawUnit === null || (typeof rawUnit === 'string' && rawUnit.trim() === '')) {
        return { value: null, available: false, reason: 'missing_unit' };
      }
      const unitInfo = normalizePhysicalUnit(rawUnit);
      if (!unitInfo) {
        return { value: null, available: false, reason: 'unsupported_unit' };
      }
      return { value: unitInfo.dimension === 'mass' ? 0 : 1, available: true };
    }
    if (criterion.key === 'property:availability') {
      const rawAvail = ingredient?.availability;
      if (rawAvail === undefined || rawAvail === null || (typeof rawAvail === 'string' && rawAvail.trim() === '')) {
        return { value: null, available: false, reason: 'missing_availability' };
      }
      if (typeof rawAvail !== 'string' || !Object.prototype.hasOwnProperty.call(AVAILABILITY_RANK, rawAvail)) {
        return { value: null, available: false, reason: 'invalid_availability' };
      }
      return { value: AVAILABILITY_RANK[rawAvail], available: true };
    }
    if (criterion.key === 'property:preference') {
      const rawPref = ingredient?.preference;
      if (rawPref === undefined || rawPref === null || (typeof rawPref === 'string' && rawPref.trim() === '')) {
        return { value: null, available: false, reason: 'missing_preference' };
      }
      if (typeof rawPref !== 'string' || !Object.prototype.hasOwnProperty.call(PREFERENCE_RANK, rawPref)) {
        return { value: null, available: false, reason: 'invalid_preference' };
      }
      return { value: PREFERENCE_RANK[rawPref], available: true };
    }
  }

  return { value: originalIndex, available: true };
}

/**
 * Returns whether editing a specific ingredient field can affect the given sort key.
 *
 * @param {string} sortKey
 * @param {string} field
 * @returns {boolean}
 */
export function doesFieldAffectSort(sortKey, field) {
  const criterion = getSortCriterion(sortKey);
  if (!criterion || criterion.key === 'default' || criterion.key === 'recency') {
    return false;
  }
  if (criterion.key === 'name') {
    return field === 'name';
  }
  if (criterion.category === 'properties') {
    if (criterion.key === 'property:quantityMode') return field === 'unit';
    if (criterion.key === 'property:availability') return field === 'availability';
    if (criterion.key === 'property:preference') return field === 'preference';
    return false;
  }
  if (criterion.category === 'nutrition') {
    return field === 'servingSize' || field === 'unit' || field === 'density' || field === criterion.nutrientKey;
  }
  if (criterion.category === 'intrinsic') {
    if (criterion.metricId === 'caloricEfficiency') {
      return field === 'servingSize' || field === 'unit' || field === 'density' || field === 'calories';
    }
    if (criterion.metricId === 'fiberDensity') {
      return field === 'fiber' || field === 'carbs' || field === 'calories';
    }
    const metricFieldMap = {
      proteinDensity: 'protein',
      carbohydrateDensity: 'carbs',
      fatDensity: 'fat',
      sodiumModeration: 'sodium',
      potassiumDensity: 'potassium'
    };
    return field === 'calories' || field === metricFieldMap[criterion.metricId];
  }
  if (criterion.category === 'serving') {
    const servingFieldMap = {
      proteinPerServing: 'protein',
      carbohydratesPerServing: 'carbs',
      fatPerServing: 'fat',
      servingCalorieFootprint: 'calories'
    };
    return field === servingFieldMap[criterion.metricId] || field === 'servings' || field === 'selectedServings' || field === 'servingSize';
  }
  return false;
}

/**
 * Computes a deterministic sorted array of canonical indices into `ingredients`.
 * Does NOT mutate `ingredients` or any ingredient record.
 *
 * @param {Array<object>} ingredients
 * @param {object} [sortState=DEFAULT_SORT_STATE]
 * @param {object} [options={}]
 * @param {object|null} [options.recencyTracker=null]
 * @param {Function} [options.getServings=null] - (ingredient, originalIndex) => servings multiplier
 * @param {object|null} [options.appraisalConfig=undefined]
 * @returns {Array<number>} Sorted array of original indices
 */
export function sortIngredientIndices(ingredients, sortState = DEFAULT_SORT_STATE, options = {}) {
  if (!Array.isArray(ingredients) || ingredients.length === 0) {
    return [];
  }

  const norm = normalizeSortState(sortState);
  const { recencyTracker = null, getServings = null, appraisalConfig = undefined } = options;

  if (recencyTracker && typeof recencyTracker.capture === 'function') {
    recencyTracker.capture(ingredients);
  }

  if (norm.key === 'default') {
    return ingredients.map((_, idx) => idx);
  }

  const decorated = ingredients.map((ing, originalIndex) => {
    const servings = typeof getServings === 'function' ? getServings(ing, originalIndex) : undefined;
    const extracted = getSortValueForIngredient(ing, norm.key, {
      originalIndex,
      recencyTracker,
      servings,
      appraisalConfig
    });
    return {
      originalIndex,
      available: extracted.available,
      value: extracted.value
    };
  });

  const dirMultiplier = norm.direction === 'asc' ? 1 : -1;
  const isText = norm.key === 'name';

  decorated.sort((a, b) => {
    // Unavailable/missing values always sort AFTER valid values, regardless of direction
    if (a.available !== b.available) {
      return a.available ? -1 : 1;
    }
    if (!a.available && !b.available) {
      return a.originalIndex - b.originalIndex;
    }

    let cmp = 0;
    if (isText) {
      cmp = a.value.localeCompare(b.value, undefined, { sensitivity: 'base', numeric: true });
    } else if (a.value < b.value) {
      cmp = -1;
    } else if (a.value > b.value) {
      cmp = 1;
    }

    if (cmp !== 0) {
      return cmp * dirMultiplier;
    }

    // Stable tie-breaking by original database order
    return a.originalIndex - b.originalIndex;
  });

  return decorated.map(entry => entry.originalIndex);
}

/**
 * Returns a new array of ingredient references ordered by `sortState`.
 * Does NOT mutate the input array or any ingredient object.
 *
 * @param {Array<object>} ingredients
 * @param {object} [sortState=DEFAULT_SORT_STATE]
 * @param {object} [options={}]
 * @returns {Array<object>}
 */
export function sortIngredients(ingredients, sortState = DEFAULT_SORT_STATE, options = {}) {
  if (!Array.isArray(ingredients)) return [];
  const indices = sortIngredientIndices(ingredients, sortState, options);
  return indices.map(i => ingredients[i]);
}
