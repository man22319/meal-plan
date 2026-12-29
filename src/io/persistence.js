// ══════════════════════════════════════════
// PERSISTENCE & IMPORT / EXPORT
// ══════════════════════════════════════════


import { toSinglePlan } from '../core/singlePlan.js';
import {
  state,
  ensureId,
  ensureIngredientId,
  resolveAvailability,
  resolvePreference,
  DEFAULT_PREFERENCE_WEIGHT,
  STORAGE_KEY,
  SETTINGS_KEY,
  TARGETS_KEY,
  MEALS_KEY,
  RESULT_KEY,
  WEIGHT_KEY,
  INTAKE_KEY,
  CUSTOM_FOODS_KEY,
  TAGS_KEY,
  DEFAULT_INGREDIENTS,
  DEFAULT_TARGETS,
  DEFAULT_TARGET_MODES,
  DEFAULT_MEALS,
  DEFAULT_MAX_TOTAL_ERROR,
  DEFAULT_MICRONUTRIENT_OPTIMIZATION
} from '../core/state.js';
import {
  PRIMARY_MACROS,
  ALL_NUTRIENTS,
  SUPPORTED_TARGET_MODES,
  normalizeTargetConfig
} from '../core/nutrients.js';
import { isValidCustomFoodEntry, normalizeCustomFood, recordPartialConsumption } from '../core/customFoods.js';
import { distributeConsolidatedEaten } from '../core/consumption.js';
import { normalizeEatenItemRecord } from '../core/consumptionLock.js';
import { resolveServingSize } from '../core/units.js';
import { recalculateIntakeHistory } from '../core/history.js';
import { getEatenItemRecord, recalculateSolverResultMicros } from '../solver/solverResult.js';
import { validateSolutionMinQuantity } from '../core/minQuantity.js';
import {
  createInitialTagDictionary,
  mergeTagDictionary,
  normalizeTagIds,
  normalizeIngredientFilters,
  sanitizeAllIngredientTags
} from '../core/tags.js';

const LEGACY_CONSUMPTION_KEY = 'macroSolver_' + 'ateSoFar';

/**
 * Data saved by older versions may hold several meals. Fold it into the single plan once.
 * Ingredient-count limits were per meal, so they are multiplied by the old meal count.
 */
export function adoptSinglePlan() {
  if (state.meals.length === 1) {
    state.meals[0].pct = 100;
    delete state.weights?.mealAllocation;
    return;
  }
  const count = Math.max(1, state.meals.length);
  Object.assign(state, toSinglePlan(state));
  state.mealConstraints = {
    minIngredients: (state.mealConstraints?.minIngredients ?? 0) * count,
    maxIngredients: (state.mealConstraints?.maxIngredients ?? 0) * count
  };
  delete state.weights?.mealAllocation;
  state.result = null; // keyed to the old meals; the next solve rebuilds it
}

export const Persistence = {
  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const validated = parsed.map((ing) => {
            if (!ing || typeof ing.name !== 'string' || ing.name.trim() === '') return null;
            if (typeof ing.unit !== 'string' || ing.unit.trim() === '') return null;

            const parseOptNutrient = (val) => (
              val === '' || val === null || typeof val === 'undefined'
                ? ''
                : (typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : '')
            );

            const parseOptDensity = (val) => (
              val === '' || val === null || typeof val === 'undefined'
                ? ''
                : (typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : '')
            );

            const normalizedIng = {
              id: ensureIngredientId(ing, parsed),
              name: ing.name.trim(),
              servingSize: (ing.servingSize === '' || typeof ing.servingSize === 'undefined') ? '' : (typeof ing.servingSize === 'number' && ing.servingSize > 0 ? ing.servingSize : 100),
              unit: ing.unit.trim(),
              calories: (ing.calories === '' || typeof ing.calories === 'undefined') ? '' : (typeof ing.calories === 'number' && ing.calories >= 0 ? ing.calories : 0),
              protein: (ing.protein === '' || typeof ing.protein === 'undefined') ? '' : (typeof ing.protein === 'number' && ing.protein >= 0 ? ing.protein : 0),
              carbs: (ing.carbs === '' || typeof ing.carbs === 'undefined') ? '' : (typeof ing.carbs === 'number' && ing.carbs >= 0 ? ing.carbs : 0),
              fiber: parseOptNutrient(ing.fiber),
              fat: (ing.fat === '' || typeof ing.fat === 'undefined') ? '' : (typeof ing.fat === 'number' && ing.fat >= 0 ? ing.fat : 0),
              sodium: parseOptNutrient(ing.sodium),
              potassium: parseOptNutrient(ing.potassium),
              minServings: (ing.minServings === '' || typeof ing.minServings === 'undefined') ? '' : (typeof ing.minServings === 'number' && ing.minServings >= 0 ? ing.minServings : 0),
              maxServings: (ing.maxServings === '' || typeof ing.maxServings === 'undefined') ? '' : (typeof ing.maxServings === 'number' && ing.maxServings > 0 ? ing.maxServings : 5),
              quantityMode: ing.quantityMode === 'discrete' ? 'discrete' : 'continuous',
              availability: resolveAvailability(ing.availability),
              preference: resolvePreference(ing.preference)
            };
            if (Object.prototype.hasOwnProperty.call(ing, 'tagIds') && ing.tagIds !== undefined) {
              normalizedIng.tagIds = normalizeTagIds(ing.tagIds);
            }
            if (Object.prototype.hasOwnProperty.call(ing, 'density')) {
              const parsedDensity = parseOptDensity(ing.density);
              if (parsedDensity !== '') {
                normalizedIng.density = parsedDensity;
              }
            }
            return normalizedIng;
          }).filter(Boolean);

          if (validated.length > 0) {
            state.ingredients = validated;
          }
        }
      }

      const rawSettings = localStorage.getItem(SETTINGS_KEY);
      if (rawSettings) {
        const parsedSettings = JSON.parse(rawSettings);
        if (parsedSettings && typeof parsedSettings === 'object') {
          if (parsedSettings.mealConstraints && typeof parsedSettings.mealConstraints === 'object') {
            if (typeof parsedSettings.mealConstraints.minIngredients === 'number') {
              state.mealConstraints.minIngredients = parsedSettings.mealConstraints.minIngredients;
            }
            if (typeof parsedSettings.mealConstraints.maxIngredients === 'number') {
              state.mealConstraints.maxIngredients = parsedSettings.mealConstraints.maxIngredients;
            }
          }
          if (parsedSettings.weights && typeof parsedSettings.weights === 'object') {
            Object.assign(state.weights, parsedSettings.weights);
            if (typeof state.weights.preference !== 'number' || !Number.isFinite(state.weights.preference) || state.weights.preference < 0) {
              state.weights.preference = DEFAULT_PREFERENCE_WEIGHT;
            }
          }
          if (typeof parsedSettings.maxTotalError === 'number' && !isNaN(parsedSettings.maxTotalError) && parsedSettings.maxTotalError >= 0) {
            state.maxTotalError = parsedSettings.maxTotalError;
          }
          if (parsedSettings.targetWeight === null) {
            state.targetWeight = null;
          } else if (typeof parsedSettings.targetWeight === 'number' && Number.isFinite(parsedSettings.targetWeight) && parsedSettings.targetWeight > 0) {
            state.targetWeight = Math.round(parsedSettings.targetWeight * 10) / 10;
          }
          if (parsedSettings.targetModes && typeof parsedSettings.targetModes === 'object' && !Array.isArray(parsedSettings.targetModes)) {
            const nextModes = { ...DEFAULT_TARGET_MODES };
            ALL_NUTRIENTS.forEach(k => {
              const m = parsedSettings.targetModes[k];
              if ((SUPPORTED_TARGET_MODES[k] || ['exact']).includes(m)) {
                nextModes[k] = m;
              }
            });
            state.targetModes = nextModes;
          }
          state.adaptiveSeverityEnabled = parsedSettings.adaptiveSeverityEnabled === true;
          if (parsedSettings.micronutrientOptimization && typeof parsedSettings.micronutrientOptimization === 'object' && !Array.isArray(parsedSettings.micronutrientOptimization)) {
            const mo = parsedSettings.micronutrientOptimization;
            state.micronutrientOptimization = {
              enabled: mo.enabled === true,
              weight: (typeof mo.weight === 'number' && Number.isFinite(mo.weight) && mo.weight >= 0)
                ? mo.weight
                : DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight
            };
          } else {
            state.micronutrientOptimization = { ...DEFAULT_MICRONUTRIENT_OPTIMIZATION };
          }
          state.ingredientFilters = normalizeIngredientFilters(parsedSettings.ingredientFilters);
        }
      }

      const rawTargets = localStorage.getItem(TARGETS_KEY);
      if (rawTargets) {
        const parsedTargets = JSON.parse(rawTargets);
        if (parsedTargets && typeof parsedTargets === 'object' && !Array.isArray(parsedTargets)) {
          ALL_NUTRIENTS.forEach(k => {
            if (!Object.prototype.hasOwnProperty.call(parsedTargets, k)) {
              if (!PRIMARY_MACROS.includes(k)) {
                delete state.targets[k];
              }
              return;
            }
            const rawVal = parsedTargets[k];
            if (rawVal === null || rawVal === '') {
              state.targets[k] = null;
              return;
            }
            if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 0) {
              state.targets[k] = rawVal;
              return;
            }
            if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
              const cfg = normalizeTargetConfig(k, rawVal, state.targetModes);
              if (cfg.configured && cfg.valid) {
                state.targets[k] = rawVal;
              }
            }
          });
        }
      }

      const rawMeals = localStorage.getItem(MEALS_KEY);
      if (rawMeals) {
        const parsedMeals = JSON.parse(rawMeals);
        if (Array.isArray(parsedMeals) && parsedMeals.length >= 1 && parsedMeals.length <= 6) {
          const validatedMeals = parsedMeals.map((m, i) => {
            if (!m || typeof m !== 'object') return null;
            const id = (typeof m.id === 'string' && m.id.trim() !== '') ? m.id.trim() : ensureId(m, `meal_${i}`);
            const name = typeof m.name === 'string' ? m.name : `Meal ${i + 1}`;
            const pct = typeof m.pct === 'number' && !isNaN(m.pct) && m.pct >= 0 ? m.pct : 0;
            return { id, name, pct };
          }).filter(Boolean);
          if (validatedMeals.length === parsedMeals.length) {
            state.meals = validatedMeals;
          }
        }
      }

      const rawWeight = localStorage.getItem(WEIGHT_KEY);
      if (rawWeight) {
        const parsedWeight = JSON.parse(rawWeight);
        if (parsedWeight && typeof parsedWeight === 'object' && !Array.isArray(parsedWeight)) {
          state.weightHistory = parsedWeight;
        }
      }

      const rawIntake = localStorage.getItem(INTAKE_KEY);
      if (rawIntake) {
        const parsedIntake = JSON.parse(rawIntake);
        if (parsedIntake && typeof parsedIntake === 'object' && !Array.isArray(parsedIntake)) {
          state.intakeHistory = parsedIntake;
        }
      }

      const rawCustomFoods = localStorage.getItem(CUSTOM_FOODS_KEY);
      if (rawCustomFoods) {
        try {
          const parsedCustomFoods = JSON.parse(rawCustomFoods);
          if (Array.isArray(parsedCustomFoods)) {
            // Discard malformed entries rather than crashing, then normalize schema fields
            state.customFoods = parsedCustomFoods.filter(isValidCustomFoodEntry).map(normalizeCustomFood);
          }
        } catch {
          state.customFoods = [];
        }
      }

      const rawTags = localStorage.getItem(TAGS_KEY);
      if (rawTags) {
        try {
          const parsedTags = JSON.parse(rawTags);
          state.tags = mergeTagDictionary(parsedTags);
        } catch {
          state.tags = createInitialTagDictionary();
        }
      } else {
        state.tags = createInitialTagDictionary();
      }
      sanitizeAllIngredientTags(state.ingredients, state.tags);
      state.ingredientFilters = normalizeIngredientFilters(state.ingredientFilters, state.tags);

      const rawResult = localStorage.getItem(RESULT_KEY);
      if (rawResult) {
        const parsedResult = JSON.parse(rawResult);
        if (parsedResult && typeof parsedResult === 'object' && Array.isArray(parsedResult.mealResults) && parsedResult.totals && parsedResult.deviations) {
          const minCheck = validateSolutionMinQuantity(parsedResult, { ingredients: state.ingredients });
          if (!minCheck.ok) {
            // Reject invalid persisted solution — do not load, round, or silently repair it.
            state.result = null;
            state.resultValidationError = minCheck.error;
            console.error('Rejected invalid persisted meal plan:', minCheck.error);
          } else {
            state.resultValidationError = null;
            state.result = parsedResult;
            if (parsedResult.actuals && typeof parsedResult.actuals === 'object') {
              state.actuals = parsedResult.actuals;
            }
            if (parsedResult.eatenItems && typeof parsedResult.eatenItems === 'object' && !Array.isArray(parsedResult.eatenItems)) {
              const normalizedEatenItems = {};
              Object.entries(parsedResult.eatenItems).forEach(([k, v]) => {
                const norm = normalizeEatenItemRecord(v);
                if (norm) normalizedEatenItems[k] = norm;
              });
              state.eatenItems = normalizedEatenItems;
              state.result.mealResults.forEach((meal, mealIdx) => {
                if (Array.isArray(meal.items)) {
                  meal.items.forEach(item => {
                    const mealId = item.mealId || meal.id;
                    const ingId = item.id || item.foodDefinitionId;
                    const key = `${mealId}_${ingId}`;
                    const rawRec = parsedResult.eatenItems[key] || getEatenItemRecord(meal, item, mealIdx, 0, parsedResult.eatenItems);
                    if (rawRec !== null && rawRec !== undefined) {
                      const plannedQty = item.plannedQuantity ?? item.quantity ?? 0;
                      const canonical = normalizeEatenItemRecord(rawRec, {
                        plannedQuantity: plannedQty,
                        servingSize: resolveServingSize(item, state.ingredients),
                        plannedServings: item.servings ?? null,
                      });
                      if (!canonical) return;
                      state.eatenItems[key] = canonical;
                      item.eatenQuantity = canonical.eatenQuantity;
                      item.eatenServings = canonical.eatenServings;
                      item.remainingServings = canonical.remainingServings;
                      item.lockQuantity = canonical.lockQuantity;
                      item.isLocked = canonical.isLocked;
                      item.isCompleted = canonical.isCompleted;
                    }
                  });
                }
              });
            }
          }
        }
      }

      // One-time migration for legacy persisted consolidated consumption map.
      const rawLegacyConsumption = localStorage.getItem(LEGACY_CONSUMPTION_KEY);
      if (rawLegacyConsumption) {
        try {
          const parsedLegacy = JSON.parse(rawLegacyConsumption);
          if (parsedLegacy && typeof parsedLegacy === 'object' && !Array.isArray(parsedLegacy)) {
            Object.entries(parsedLegacy).forEach(([foodDefId, val]) => {
              if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return;
              let remaining = val;
              if (state.result?.mealResults) {
                const alreadyTracked = Object.keys(state.eatenItems || {}).some(k => k.endsWith(`_${foodDefId}`));
                if (!alreadyTracked) {
                  distributeConsolidatedEaten(foodDefId, remaining, state.result.mealResults, state.eatenItems);
                }
              }
              if (Array.isArray(state.customFoods)) {
                state.customFoods.forEach(cf => {
                  const cfDefId = cf.foodDefinitionId || cf.foodDefId || cf.id;
                  if (cfDefId !== foodDefId) return;
                  if ((cf.amountEaten || 0) > 0) return;
                  const logged = typeof cf.amountLogged === 'number' ? cf.amountLogged : (cf.amount || 0);
                  const alloc = Math.min(remaining, logged);
                  recordPartialConsumption(cf.id, alloc, state);
                  remaining -= alloc;
                });
              }
            });
          }
        } catch {
          // Ignore malformed legacy entry
        }
        try {
          localStorage.removeItem(LEGACY_CONSUMPTION_KEY);
        } catch {
          // private mode
        }
      }

      if (state.intakeHistory && Object.keys(state.intakeHistory).length > 0) {
        const historyRes = recalculateIntakeHistory(state.intakeHistory, state.ingredients, {
          customFoods: state.customFoods
        });
        if (historyRes.changed) {
          state.intakeHistory = historyRes.intakeHistory;
          try {
            localStorage.setItem(INTAKE_KEY, JSON.stringify(state.intakeHistory));
          } catch {
            // quota exceeded or private mode
          }
        }
        state.backfillReport = {
          processedCount: historyRes.processedCount,
          updatedCount: historyRes.updatedCount,
          unavailableCount: historyRes.unavailableCount,
          unavailableRecords: historyRes.unavailableRecords
        };
      } else {
        state.backfillReport = null;
      }

      if (state.result) {
        const resultRes = recalculateSolverResultMicros(
          state.result,
          state.ingredients,
          state.customFoods,
          state.meals
        );
        if (resultRes.changed) {
          state.result = resultRes.result;
          try {
            localStorage.setItem(RESULT_KEY, JSON.stringify({
              ...state.result,
              actuals: state.actuals || {},
              eatenItems: state.eatenItems || {}
            }));
          } catch {
            // quota exceeded or private mode
          }
        }
      }

      adoptSinglePlan();
      return true;
    } catch {
      return false;
    }
  },

  resetToDefaults() {
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(SETTINGS_KEY);
      localStorage.removeItem(TARGETS_KEY);
      localStorage.removeItem(MEALS_KEY);
      localStorage.removeItem(WEIGHT_KEY);
      localStorage.removeItem(INTAKE_KEY);
      localStorage.removeItem(CUSTOM_FOODS_KEY);
      localStorage.removeItem(TAGS_KEY);
      localStorage.removeItem(LEGACY_CONSUMPTION_KEY);
      localStorage.removeItem(RESULT_KEY);
    } catch { }
    state.targets = JSON.parse(JSON.stringify(DEFAULT_TARGETS));
    state.targetModes = { ...DEFAULT_TARGET_MODES };
    state.meals = JSON.parse(JSON.stringify(DEFAULT_MEALS));
    state.ingredients = JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
    state.mealConstraints = { minIngredients: 1, maxIngredients: 12 };
    state.weights = { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, macroReconciliation: 0.5, preference: DEFAULT_PREFERENCE_WEIGHT };
    state.maxTotalError = DEFAULT_MAX_TOTAL_ERROR;
    state.adaptiveSeverityEnabled = false;
    state.micronutrientOptimization = { ...DEFAULT_MICRONUTRIENT_OPTIMIZATION };
    state.actuals = {};
    state.eatenItems = {};
    state.weightHistory = {};
    state.intakeHistory = {};
    state.customFoods = [];
    state.tags = createInitialTagDictionary();
    state.ingredientFilters = { query: '', selectedTagIds: [] };
    state.tagImportReport = null;
    state.result = null;
    state.backfillReport = null;
    state.targetWeight = null;
  }
};
