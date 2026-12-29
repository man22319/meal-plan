// ══════════════════════════════════════════
// STATE — application data model
// ══════════════════════════════════════════

import { createInitialTagDictionary } from './tags.js';

export const STORAGE_KEY = 'macroSolver_ingredients';
export const SETTINGS_KEY = 'macroSolver_settings';
export const TARGETS_KEY = 'macroSolver_targets';
export const RESULT_KEY = 'macroSolver_result';
export const WEIGHT_KEY = 'macroSolver_weights';
export const INTAKE_KEY = 'macroSolver_intake';
export const CUSTOM_FOODS_KEY = 'macroSolver_customFoods';
export const TAGS_KEY = 'macroSolver_tags';
export const COLLAPSE_KEY = 'macroSolver_sectionCollapse';
export const COLLAPSE_KEY_PREFIX = 'macroSolver_collapse_';

export function generateId(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).substring(2, 8)}_${Date.now().toString(36)}`;
}

export const CROCKFORD_BASE32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Generates a random 4-character Crockford Base32 ID using rejection sampling
 * against all known ingredient IDs in the application namespace.
 *
 * @param {Array|Set} existingIngredients - Optional existing ingredients or ID set to check against.
 * @returns {string} Unique uppercase 4-character Crockford Base32 ID
 */
export function generateIngredientId(existingIngredients = state?.ingredients) {
  const existingIds = new Set();
  if (existingIngredients instanceof Set) {
    existingIngredients.forEach(id => {
      if (typeof id === 'string') existingIds.add(id.trim().toUpperCase());
    });
  } else if (Array.isArray(existingIngredients)) {
    existingIngredients.forEach(ing => {
      if (ing && typeof ing.id === 'string' && ing.id.trim() !== '') {
        existingIds.add(ing.id.trim().toUpperCase());
      }
      if (ing && typeof ing.foodDefinitionId === 'string' && ing.foodDefinitionId.trim() !== '') {
        existingIds.add(ing.foodDefinitionId.trim().toUpperCase());
      }
    });
  }

  if (state?.ingredients && Array.isArray(state.ingredients) && existingIngredients !== state.ingredients) {
    state.ingredients.forEach(ing => {
      if (ing && typeof ing.id === 'string' && ing.id.trim() !== '') {
        existingIds.add(ing.id.trim().toUpperCase());
      }
    });
  }

  const alphabetLen = CROCKFORD_BASE32_ALPHABET.length; // 32

  let id = '';
  let attempts = 0;
  do {
    id = '';
    for (let i = 0; i < 4; i++) {
      let randIdx;
      if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
        const randArray = new Uint8Array(1);
        globalThis.crypto.getRandomValues(randArray);
        randIdx = randArray[0] % alphabetLen;
      } else {
        randIdx = Math.floor(Math.random() * alphabetLen);
      }
      id += CROCKFORD_BASE32_ALPHABET[randIdx];
    }
    attempts++;
    if (attempts > 100000) break;
  } while (existingIds.has(id));

  return id;
}

export function isCrockfordBase32Id(id) {
  if (typeof id !== 'string') return false;
  const s = id.trim().toUpperCase();
  if (s.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    if (!CROCKFORD_BASE32_ALPHABET.includes(s[i])) return false;
  }
  return true;
}

/**
 * Ensures an ingredient has an immutable ID.
 * Once assigned, the ID never changes during normalization, rendering, solving, or persistence.
 * If missing, a unique 4-character Crockford Base32 ID is assigned.
 *
 * @param {Object} item - Ingredient object
 * @param {Array|Set} existingIngredients - Optional namespace of existing ingredients
 * @returns {string} The ingredient's immutable ID
 */
export function ensureIngredientId(item, existingIngredients = state?.ingredients) {
  if (!item || typeof item !== 'object') return null;
  if (!item.id || typeof item.id !== 'string' || item.id.trim() === '') {
    item.id = generateIngredientId(existingIngredients);
  }
  return item.id;
}

/**
 * Case-insensitive ingredient lookup by exact ID or foodDefinitionId.
 * No fuzzy or name matching.
 *
 * @param {string} id - The ID to look up
 * @param {Array} ingredients - Ingredients list (defaults to state.ingredients)
 * @returns {Object|null} Matching ingredient or null
 */
export function findIngredientById(id, ingredients = state?.ingredients) {
  if (!id || typeof id !== 'string' || id.trim() === '') return null;
  const searchId = id.trim().toUpperCase();
  const list = Array.isArray(ingredients) ? ingredients : [];
  return list.find(ing =>
    (typeof ing.id === 'string' && ing.id.trim().toUpperCase() === searchId) ||
    (typeof ing.foodDefinitionId === 'string' && ing.foodDefinitionId.trim().toUpperCase() === searchId)
  ) || null;
}

export function ensureId(item, prefix = 'id') {
  if (!item.id || typeof item.id !== 'string') {
    item.id = generateId(prefix);
  }
  return item.id;
}

export const AVAILABILITY_STATES = Object.freeze(['normal', 'low', 'limited', 'out']);

export function resolveAvailability(value) {
  return AVAILABILITY_STATES.includes(value) ? value : 'normal';
}

export const PREFERENCE_STATES = Object.freeze(['preferred', 'neutral', 'not_preferred']);
export const DEFAULT_PREFERENCE_WEIGHT = 0.1;

export function resolvePreference(value) {
  return PREFERENCE_STATES.includes(value) ? value : 'neutral';
}

export const DEFAULT_TARGETS = { calories: 2335, protein: 151, carbs: 291, fat: 62 };
export const DEFAULT_TARGET_MODES = Object.freeze({
  calories: 'exact',
  protein: 'exact',
  carbs: 'exact',
  fat: 'exact',
  fiber: 'min',
  sodium: 'max',
  potassium: 'min'
});
export const DEFAULT_INGREDIENTS = [
  { id: 'ing_chicken', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fiber: '', fat: 3.6, sodium: '', potassium: '', minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: [] },
  { id: 'ing_yuca', name: 'Yuca', servingSize: 103, unit: 'g', calories: 180, protein: 3, carbs: 42, fiber: '', fat: 0, sodium: '', potassium: '', minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: [] },
  { id: 'ing_milk', name: 'Whole Milk', servingSize: 240, unit: 'mL', calories: 150, protein: 8, carbs: 12, fiber: '', fat: 8, sodium: '', potassium: '', minServings: 0, maxServings: 6, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: [] }
];

export const DEFAULT_MAX_TOTAL_ERROR = 3.0;
export const DEFAULT_MICRONUTRIENT_OPTIMIZATION = Object.freeze({
  enabled: false,
  weight: 1.0
});

export const state = {
  targets: JSON.parse(JSON.stringify(DEFAULT_TARGETS)),
  targetModes: { ...DEFAULT_TARGET_MODES },
  ingredients: JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS)),
  mealConstraints: {
    minIngredients: 1,
    maxIngredients: 12
  },
  weights: { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, macroReconciliation: 0.5, preference: DEFAULT_PREFERENCE_WEIGHT },
  penalties: {
    simplicity: 0.0005,
    quantity: 0.00001,
    boundaryExcess: 0.002,
    availabilityLow: 0.0005,
    availabilityLimited: 0.002
  },
  maxTotalError: DEFAULT_MAX_TOTAL_ERROR,
  adaptiveSeverityEnabled: false,
  micronutrientOptimization: { ...DEFAULT_MICRONUTRIENT_OPTIMIZATION },
  actuals: {},
  eatenItems: {},
  weightHistory: {},
  targetWeight: null,
  intakeHistory: {},
  customFoods: [],
  tags: createInitialTagDictionary(),
  ingredientFilters: { query: '', selectedTagIds: [] },
  tagImportReport: null,
  result: null,
  backfillReport: null
};

export function canonicalizeValue(val) {
  if (val === null || typeof val !== 'object') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(canonicalizeValue);
  }
  const sortedKeys = Object.keys(val).sort();
  const res = {};
  for (const k of sortedKeys) {
    if (typeof val[k] !== 'undefined') {
      res[k] = canonicalizeValue(val[k]);
    }
  }
  return res;
}

export function canonicalJsonStringify(obj) {
  return JSON.stringify(canonicalizeValue(obj));
}

function fnv1a32(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function generateStateFingerprint(customState = state) {
  const s = customState || state;
  const canonicalPayload = {
    targets: s.targets || {},
    targetModes: s.targetModes || {},
    ingredients: (s.ingredients || []).map(i => ({
      id: i.id,
      name: i.name,
      servingSize: i.servingSize,
      unit: i.unit,
      calories: i.calories,
      protein: i.protein,
      carbs: i.carbs,
      fiber: i.fiber ?? '',
      fat: i.fat,
      sodium: i.sodium ?? '',
      potassium: i.potassium ?? '',
      minServings: i.minServings,
      maxServings: i.maxServings,
      quantityMode: i.quantityMode,
      availability: i.availability,
      preferredServings: i.preferredServings
    })),
    mealConstraints: s.mealConstraints || {},
    weights: s.weights || {},
    penalties: s.penalties || {},
    actuals: s.actuals || {},
    eatenItems: s.eatenItems || {},
    customFoods: (s.customFoods || []).map(cf => ({
      id: cf.id,
      name: cf.name,
      amount: cf.amount,
      unit: cf.unit,
      calories: cf.calories,
      protein: cf.protein,
      carbs: cf.carbs,
      fiber: cf.fiber ?? null,
      fat: cf.fat,
      sodium: cf.sodium ?? null,
      potassium: cf.potassium ?? null,
      confidence: cf.confidence,
      ranges: cf.ranges,
      foodDefId: cf.foodDefId || cf.foodDefinitionId || null,
      amountEaten: typeof cf.amountEaten === 'number' ? cf.amountEaten : 0,
      isCompleted: Boolean(cf.isCompleted)
    }))
  };

  const canonicalString = canonicalJsonStringify(canonicalPayload);
  return `fp_${fnv1a32(canonicalString)}`;
}


