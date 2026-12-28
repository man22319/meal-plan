// ══════════════════════════════════════════
// PERSISTENCE & IMPORT / EXPORT
// ══════════════════════════════════════════

import { toSinglePlan } from '../core/singlePlan.js';
import {
  state,
  ensureId,
  ensureIngredientId,
  findIngredientById,
  resolveAvailability,
  AVAILABILITY_STATES,
  resolvePreference,
  PREFERENCE_STATES,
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
import { getEatenItemRecord, recalculateSolverResultMicros, validateSolutionMinQuantity } from '../core/solver.js';
import {
  createInitialTagDictionary,
  mergeTagDictionary,
  mergeImportedTags,
  normalizeTagEntry,
  normalizeTagIds,
  normalizeIngredientFilters,
  resolveImportedIngredientTagState,
  sanitizeAllIngredientTags
} from '../core/tags.js';

const LEGACY_CONSUMPTION_KEY = 'macroSolver_' + 'ateSoFar';

const SAVED_KEYS = [
  STORAGE_KEY, SETTINGS_KEY, TARGETS_KEY, MEALS_KEY,
  WEIGHT_KEY, INTAKE_KEY, CUSTOM_FOODS_KEY, TAGS_KEY, RESULT_KEY
];

/**
 * Data saved by older versions may hold several meals. Fold it into the single plan once.
 * Ingredient-count limits were per meal, so they are multiplied by the old meal count.
 */
function adoptSinglePlan() {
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
  /** Set by the UI. Called when a save fails. */
  onSaveError: null,

  /** Returns true if everything was written, false if nothing was changed. */
  save() {
    if (state.result) {
      const minCheck = validateSolutionMinQuantity(state.result, { ingredients: state.ingredients });
      if (!minCheck.ok) {
        const err = new Error(minCheck.error);
        err.code = 'MIN_QUANTITY_INVARIANT_VIOLATION';
        err.violations = minCheck.violations;
        console.error('Save rejected:', err);
        this.onSaveError?.(err);
        return false;
      }
    }
    let previous = null;
    try {
      previous = SAVED_KEYS.map((key) => [key, localStorage.getItem(key)]);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.ingredients));
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        mealConstraints: state.mealConstraints,
        weights: state.weights,
        targetModes: state.targetModes || { ...DEFAULT_TARGET_MODES },
        maxTotalError: (typeof state.maxTotalError === 'number' && !isNaN(state.maxTotalError) && state.maxTotalError >= 0)
          ? state.maxTotalError
          : DEFAULT_MAX_TOTAL_ERROR,
        targetWeight: (typeof state.targetWeight === 'number' && Number.isFinite(state.targetWeight) && state.targetWeight > 0)
          ? state.targetWeight
          : null,
        adaptiveSeverityEnabled: Boolean(state.adaptiveSeverityEnabled),
        micronutrientOptimization: {
          enabled: state.micronutrientOptimization?.enabled === true,
          weight: (typeof state.micronutrientOptimization?.weight === 'number' && Number.isFinite(state.micronutrientOptimization.weight) && state.micronutrientOptimization.weight >= 0)
            ? state.micronutrientOptimization.weight
            : DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight
        },
        ingredientFilters: normalizeIngredientFilters(state.ingredientFilters, state.tags)
      }));
      localStorage.setItem(TARGETS_KEY, JSON.stringify(state.targets));
      localStorage.setItem(MEALS_KEY, JSON.stringify(state.meals));
      localStorage.setItem(WEIGHT_KEY, JSON.stringify(state.weightHistory || {}));
      localStorage.setItem(INTAKE_KEY, JSON.stringify(state.intakeHistory || {}));
      localStorage.setItem(CUSTOM_FOODS_KEY, JSON.stringify(state.customFoods || []));
      localStorage.setItem(TAGS_KEY, JSON.stringify(mergeTagDictionary(state.tags)));
      if (state.result) {
        localStorage.setItem(RESULT_KEY, JSON.stringify({
          ...state.result,
          actuals: state.actuals || {},
          eatenItems: state.eatenItems || {}
        }));
      } else {
        localStorage.removeItem(RESULT_KEY);
      }
      return true;
    } catch (error) {
      // Put the old values back so storage is never left half-written.
      try {
        if (previous) {
          previous.forEach(([key]) => localStorage.removeItem(key));
          previous.forEach(([key, value]) => {
            if (value !== null && value !== undefined) localStorage.setItem(key, value);
          });
        }
      } catch {
        // Storage is unavailable; the message below still has to reach the user.
      }
      console.error('Save failed:', error);
      this.onSaveError?.(error);
      return false;
    }
  },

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

export const ImportExport = {
  buildExportPayload() {
    return {
      ingredients: state.ingredients.map(ing => {
        const exported = {
          id: ensureIngredientId(ing, state.ingredients),
          name: ing.name,
          servingSize: (ing.servingSize === '' || typeof ing.servingSize === 'undefined') ? 100 : Number(ing.servingSize),
          unit: ing.unit,
          calories: (ing.calories === '' || typeof ing.calories === 'undefined') ? 0 : Number(ing.calories),
          protein: (ing.protein === '' || typeof ing.protein === 'undefined') ? 0 : Number(ing.protein),
          carbs: (ing.carbs === '' || typeof ing.carbs === 'undefined') ? 0 : Number(ing.carbs),
          fiber: (typeof ing.fiber === 'number' && Number.isFinite(ing.fiber) && ing.fiber >= 0) ? ing.fiber : null,
          fat: (ing.fat === '' || typeof ing.fat === 'undefined') ? 0 : Number(ing.fat),
          sodium: (typeof ing.sodium === 'number' && Number.isFinite(ing.sodium) && ing.sodium >= 0) ? ing.sodium : null,
          potassium: (typeof ing.potassium === 'number' && Number.isFinite(ing.potassium) && ing.potassium >= 0) ? ing.potassium : null,
          minServings: (ing.minServings === '' || typeof ing.minServings === 'undefined') ? 0 : (typeof ing.minServings === 'number' && ing.minServings >= 0 ? ing.minServings : 0),
          maxServings: (ing.maxServings === '' || typeof ing.maxServings === 'undefined') ? 5 : (typeof ing.maxServings === 'number' && ing.maxServings > 0 ? ing.maxServings : 5),
          quantityMode: ing.quantityMode === 'discrete' ? 'discrete' : 'continuous',
          availability: resolveAvailability(ing.availability),
          preference: resolvePreference(ing.preference)
        };
        if (Object.prototype.hasOwnProperty.call(ing, 'tagIds') && ing.tagIds !== undefined) {
          exported.tagIds = normalizeTagIds(ing.tagIds, state.tags);
        }
        if (typeof ing.density === 'number' && Number.isFinite(ing.density) && ing.density > 0) {
          exported.density = ing.density;
        }
        return exported;
      }),
      mealConstraints: {
        minIngredients: state.mealConstraints?.minIngredients ?? 1,
        maxIngredients: state.mealConstraints?.maxIngredients ?? 4
      },
      weights: {
        calories: state.weights?.calories ?? 1.0,
        protein: state.weights?.protein ?? 1.0,
        carbs: state.weights?.carbs ?? 0.5,
        fat: state.weights?.fat ?? 0.5,
        macroReconciliation: state.weights?.macroReconciliation ?? 0.5,
        preference: (typeof state.weights?.preference === 'number' && Number.isFinite(state.weights.preference) && state.weights.preference >= 0)
          ? state.weights.preference
          : DEFAULT_PREFERENCE_WEIGHT
      },
      maxTotalError: state.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR,
      targets: JSON.parse(JSON.stringify(state.targets || DEFAULT_TARGETS)),
      targetModes: { ...DEFAULT_TARGET_MODES, ...(state.targetModes || {}) },
      meals: JSON.parse(JSON.stringify(state.meals || DEFAULT_MEALS)),
      micronutrientOptimization: {
        enabled: state.micronutrientOptimization?.enabled === true,
        weight: (typeof state.micronutrientOptimization?.weight === 'number' && Number.isFinite(state.micronutrientOptimization.weight) && state.micronutrientOptimization.weight >= 0)
          ? state.micronutrientOptimization.weight
          : DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight
      },
      targetWeight: (typeof state.targetWeight === 'number' && Number.isFinite(state.targetWeight) && state.targetWeight > 0)
        ? state.targetWeight
        : null,
      adaptiveSeverityEnabled: Boolean(state.adaptiveSeverityEnabled),
      weightHistory: state.weightHistory || {},
      intakeHistory: state.intakeHistory || {},
      customFoods: state.customFoods || [],
      tags: mergeTagDictionary(state.tags)
    };
  },

  exportJSON() {
    const data = ImportExport.buildExportPayload();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ingredients.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  applyImportData(parsed) {
    const errors = ImportExport._validate(parsed);
    if (errors.length > 0) {
      return { ok: false, errors, report: null };
    }

    const existingIngredients = Array.isArray(state.ingredients) ? state.ingredients : [];
    const { tags: nextTags, removedInImport } = mergeImportedTags(state.tags, parsed.tags);
    const unknownTagReferences = [];
    const removedTagReferences = [];
    let preservedTagCount = 0;
    let omittedTagCount = 0;

    state.tags = nextTags;
    state.ingredients = parsed.ingredients.map((ing) => {
      const existingIng = (typeof ing.id === 'string' && ing.id.trim() !== '')
        ? findIngredientById(ing.id, existingIngredients)
        : null;
      const imported = {
        id: ensureIngredientId(ing, parsed.ingredients),
        name: ing.name.trim(),
        servingSize: ing.servingSize,
        unit: ing.unit.trim(),
        calories: ing.calories,
        protein: ing.protein,
        carbs: ing.carbs,
        fiber: (typeof ing.fiber === 'number' && Number.isFinite(ing.fiber) && ing.fiber >= 0) ? ing.fiber : '',
        fat: ing.fat,
        sodium: (typeof ing.sodium === 'number' && Number.isFinite(ing.sodium) && ing.sodium >= 0) ? ing.sodium : '',
        potassium: (typeof ing.potassium === 'number' && Number.isFinite(ing.potassium) && ing.potassium >= 0) ? ing.potassium : '',
        minServings: typeof ing.minServings === 'number' && ing.minServings >= 0 ? ing.minServings : 0,
        maxServings: typeof ing.maxServings === 'number' && ing.maxServings > 0 ? ing.maxServings : 5,
        quantityMode: ing.quantityMode === 'discrete' ? 'discrete' : 'continuous',
        availability: resolveAvailability(ing.availability),
        preference: resolvePreference(ing.preference)
      };

      const tagState = resolveImportedIngredientTagState(ing, existingIng, nextTags);
      if (tagState.hasTagIds) {
        imported.tagIds = tagState.tagIds;
      }
      if (tagState.preservedFromExisting) {
        preservedTagCount++;
      } else if (tagState.omitted) {
        omittedTagCount++;
      }
      for (const unkId of tagState.unknownTagIds) {
        unknownTagReferences.push({ ingredientId: imported.id, ingredientName: imported.name, tagId: unkId });
      }
      for (const remId of tagState.removedTagIds) {
        removedTagReferences.push({ ingredientId: imported.id, ingredientName: imported.name, tagId: remId });
      }

      if (typeof ing.density === 'number' && Number.isFinite(ing.density) && ing.density > 0) {
        imported.density = ing.density;
      }
      return imported;
    });

    if (parsed.mealConstraints && typeof parsed.mealConstraints === 'object') {
      if (!state.mealConstraints) state.mealConstraints = {};
      if (typeof parsed.mealConstraints.minIngredients === 'number') {
        state.mealConstraints.minIngredients = parsed.mealConstraints.minIngredients;
      }
      if (typeof parsed.mealConstraints.maxIngredients === 'number') {
        state.mealConstraints.maxIngredients = parsed.mealConstraints.maxIngredients;
      }
    }

    if (parsed.weights && typeof parsed.weights === 'object') {
      if (!state.weights) state.weights = { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, macroReconciliation: 0.5, preference: DEFAULT_PREFERENCE_WEIGHT };
      ['calories', 'protein', 'carbs', 'fat', 'macroReconciliation', 'preference'].forEach(k => {
        if (typeof parsed.weights[k] === 'number' && Number.isFinite(parsed.weights[k]) && parsed.weights[k] >= 0) {
          state.weights[k] = parsed.weights[k];
        }
      });
    }

    if (typeof parsed.maxTotalError === 'number' && !isNaN(parsed.maxTotalError) && parsed.maxTotalError >= 0) {
      state.maxTotalError = parsed.maxTotalError;
    }

    if (parsed.targetModes && typeof parsed.targetModes === 'object' && !Array.isArray(parsed.targetModes)) {
      const nextModes = { ...DEFAULT_TARGET_MODES };
      ALL_NUTRIENTS.forEach(k => {
        const m = parsed.targetModes[k];
        if ((SUPPORTED_TARGET_MODES[k] || ['exact']).includes(m)) {
          nextModes[k] = m;
        }
      });
      state.targetModes = nextModes;
    }

    if (parsed.targets && typeof parsed.targets === 'object' && !Array.isArray(parsed.targets)) {
      ALL_NUTRIENTS.forEach(k => {
        if (!Object.prototype.hasOwnProperty.call(parsed.targets, k)) {
          if (!PRIMARY_MACROS.includes(k)) {
            delete state.targets[k];
          }
          return;
        }
        const rawVal = parsed.targets[k];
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
            state.targets[k] = JSON.parse(JSON.stringify(rawVal));
          }
        }
      });
    }

    if (Array.isArray(parsed.meals) && parsed.meals.length >= 1) {
      state.meals = parsed.meals.map((m, i) => {
        const id = (typeof m.id === 'string' && m.id.trim() !== '') ? m.id.trim() : ensureId(m, `meal_${i}`);
        const name = typeof m.name === 'string' ? m.name : `Meal ${i + 1}`;
        const pct = typeof m.pct === 'number' && !isNaN(m.pct) && m.pct >= 0 ? m.pct : 0;
        return { id, name, pct };
      });
    }

    if (parsed.micronutrientOptimization && typeof parsed.micronutrientOptimization === 'object' && !Array.isArray(parsed.micronutrientOptimization)) {
      const mo = parsed.micronutrientOptimization;
      state.micronutrientOptimization = {
        enabled: mo.enabled === true,
        weight: (typeof mo.weight === 'number' && Number.isFinite(mo.weight) && mo.weight >= 0)
          ? mo.weight
          : DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight
      };
    }

    if (parsed.targetWeight === null) {
      state.targetWeight = null;
    } else if (typeof parsed.targetWeight === 'number' && Number.isFinite(parsed.targetWeight) && parsed.targetWeight > 0) {
      state.targetWeight = Math.round(parsed.targetWeight * 10) / 10;
    } else if (!('targetWeight' in parsed)) {
      state.targetWeight = null;
    }
    state.adaptiveSeverityEnabled = parsed.adaptiveSeverityEnabled === true;

    if (parsed.weightHistory && typeof parsed.weightHistory === 'object' && !Array.isArray(parsed.weightHistory)) {
      state.weightHistory = parsed.weightHistory;
    }

    if (parsed.intakeHistory && typeof parsed.intakeHistory === 'object' && !Array.isArray(parsed.intakeHistory)) {
      state.intakeHistory = parsed.intakeHistory;
    }

    if (Array.isArray(parsed.customFoods)) {
      state.customFoods = parsed.customFoods.filter(isValidCustomFoodEntry).map(normalizeCustomFood);
    } else {
      state.customFoods = [];
    }

    state.ingredientFilters = normalizeIngredientFilters(state.ingredientFilters, state.tags);

    const warnings = [];
    if (unknownTagReferences.length > 0) {
      const list = unknownTagReferences.map(r => `"${r.ingredientName}" (${r.tagId})`).join(', ');
      warnings.push(`Unknown tag references were skipped and not imported: ${list}.`);
    }
    if (removedTagReferences.length > 0) {
      const list = removedTagReferences.map(r => `"${r.ingredientName}" (${r.tagId})`).join(', ');
      warnings.push(`Removed obsolete tag references were skipped: ${list}.`);
    }
    if (removedInImport.length > 0) {
      warnings.push(`Removed obsolete tag definitions were skipped: ${removedInImport.map(t => t.name || t.id).join(', ')}.`);
    }

    const report = {
      unknownTagReferences,
      removedTagReferences,
      removedInImport,
      preservedTagCount,
      omittedTagCount,
      warnings
    };
    state.tagImportReport = report;

    state.actuals = {};
    state.eatenItems = {};
    state.result = null;
    if (state.intakeHistory && Object.keys(state.intakeHistory).length > 0) {
      const historyRes = recalculateIntakeHistory(state.intakeHistory, state.ingredients, {
        customFoods: state.customFoods
      });
      if (historyRes.changed) {
        state.intakeHistory = historyRes.intakeHistory;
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
    adoptSinglePlan();
    Persistence.save();
    return { ok: true, errors: [], report };
  },

  importJSON(file, onSuccess, onError) {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = JSON.parse(e.target.result);
        const res = ImportExport.applyImportData(parsed);
        if (!res.ok) {
          if (onError) onError(res.errors);
          return;
        }
        if (onSuccess) onSuccess(res.report);
      } catch {
        if (onError) onError(['Import failed: file is not valid JSON.']);
      }
    };
    reader.onerror = () => {
      if (onError) onError(['Import failed: could not read file.']);
    };
    reader.readAsText(file);
  },

  _validate(data) {
    const errors = [];
    if (!data || typeof data !== 'object') {
      errors.push('Import failed: expected a JSON object.');
      return errors;
    }
    if (!Array.isArray(data.ingredients)) {
      errors.push('Import failed: missing "ingredients" array.');
      return errors;
    }
    if (data.ingredients.length === 0) {
      errors.push('Import failed: "ingredients" array is empty.');
      return errors;
    }
    const fields = [
      { key: 'name', type: 'string' },
      { key: 'servingSize', type: 'number' },
      { key: 'unit', type: 'string' },
      { key: 'calories', type: 'number' },
      { key: 'protein', type: 'number' },
      { key: 'carbs', type: 'number' },
      { key: 'fat', type: 'number' }
    ];
    data.ingredients.forEach((ing, idx) => {
      if (!ing || typeof ing !== 'object') {
        errors.push(`Ingredient [${idx}]: not a valid object.`);
        return;
      }
      const label = ing.name || `#${idx}`;
      if (typeof ing.id !== 'undefined' && (typeof ing.id !== 'string' || ing.id.trim() === '')) {
        errors.push(`"${label}": "id" must be a non-empty string when provided.`);
      }
      fields.forEach(f => {
        if (typeof ing[f.key] !== f.type) {
          errors.push(`"${label}": "${f.key}" must be a ${f.type}.`);
        }
      });
      if (typeof ing.servingSize === 'number' && ing.servingSize <= 0) {
        errors.push(`"${label}": servingSize must be positive.`);
      }
      if (typeof ing.name === 'string' && ing.name.trim() === '') {
        errors.push(`Ingredient [${idx}]: name is empty.`);
      }
      ['calories', 'protein', 'carbs', 'fat'].forEach(k => {
        if (typeof ing[k] === 'number' && ing[k] < 0) {
          errors.push(`"${label}": "${k}" cannot be negative.`);
        }
      });
      ['fiber', 'sodium', 'potassium'].forEach(k => {
        if (typeof ing[k] !== 'undefined' && ing[k] !== null) {
          if (typeof ing[k] !== 'number' || !Number.isFinite(ing[k]) || ing[k] < 0) {
            errors.push(`"${label}": "${k}" must be a non-negative number or null.`);
          }
        }
      });
      if (typeof ing.density !== 'undefined' && ing.density !== null) {
        if (typeof ing.density !== 'number' || !Number.isFinite(ing.density) || ing.density <= 0) {
          errors.push(`"${label}": "density" must be a positive number (g/mL) or null.`);
        }
      }
      if (typeof ing.minServings !== 'undefined') {
        if (typeof ing.minServings !== 'number' || ing.minServings < 0) {
          errors.push(`"${label}": minServings must be a non-negative number.`);
        }
      }
      if (typeof ing.maxServings !== 'undefined') {
        if (typeof ing.maxServings !== 'number' || ing.maxServings <= 0) {
          errors.push(`"${label}": maxServings must be a positive number.`);
        }
      }
      if (typeof ing.minServings === 'number' && typeof ing.maxServings === 'number' && ing.minServings > ing.maxServings) {
        errors.push(`"${label}": minServings cannot exceed maxServings.`);
      }
      if (typeof ing.quantityMode !== 'undefined' && ing.quantityMode !== 'continuous' && ing.quantityMode !== 'discrete') {
        errors.push(`"${label}": quantityMode must be "continuous" or "discrete".`);
      }
      if (typeof ing.availability !== 'undefined' && !AVAILABILITY_STATES.includes(ing.availability)) {
        errors.push(`"${label}": availability must be "normal", "low", "limited", or "out".`);
      }
      if (typeof ing.preference !== 'undefined' && !PREFERENCE_STATES.includes(ing.preference)) {
        errors.push(`"${label}": preference must be "preferred", "neutral", or "not_preferred".`);
      }
      if (typeof ing.tagIds !== 'undefined') {
        if (!Array.isArray(ing.tagIds) || ing.tagIds.some(id => typeof id !== 'string' || id.trim() === '')) {
          errors.push(`"${label}": tagIds must be an array of non-empty strings.`);
        }
      }
    });

    if (typeof data.tags !== 'undefined') {
      if (!Array.isArray(data.tags)) {
        errors.push('tags must be an array of tag objects.');
      } else {
        data.tags.forEach((t, idx) => {
          if (!normalizeTagEntry(t)) {
            errors.push(`tags[${idx}] must be a valid tag object with id and name.`);
          }
        });
      }
    }

    if (typeof data.mealConstraints !== 'undefined') {
      if (!data.mealConstraints || typeof data.mealConstraints !== 'object' || Array.isArray(data.mealConstraints)) {
        errors.push('mealConstraints must be an object.');
      } else {
        const mc = data.mealConstraints;
        if (typeof mc.minIngredients !== 'undefined') {
          if (typeof mc.minIngredients !== 'number' || isNaN(mc.minIngredients) || mc.minIngredients < 0) {
            errors.push('mealConstraints.minIngredients must be a non-negative number.');
          }
        }
        if (typeof mc.maxIngredients !== 'undefined') {
          if (typeof mc.maxIngredients !== 'number' || isNaN(mc.maxIngredients) || mc.maxIngredients < 1) {
            errors.push('mealConstraints.maxIngredients must be a positive number.');
          }
        }
        if (typeof mc.minIngredients === 'number' && typeof mc.maxIngredients === 'number' && mc.minIngredients > mc.maxIngredients) {
          errors.push('mealConstraints.minIngredients cannot exceed mealConstraints.maxIngredients.');
        }
      }
    }

    if (typeof data.weights !== 'undefined') {
      if (!data.weights || typeof data.weights !== 'object' || Array.isArray(data.weights)) {
        errors.push('weights must be an object.');
      } else {
        const w = data.weights;
        ['calories', 'protein', 'carbs', 'fat', 'macroReconciliation', 'preference'].forEach(k => {
          if (typeof w[k] !== 'undefined') {
            if (typeof w[k] !== 'number' || !Number.isFinite(w[k]) || w[k] < 0) {
              errors.push(`weights.${k} must be a non-negative number.`);
            }
          }
        });
      }
    }

    if (typeof data.maxTotalError !== 'undefined') {
      if (typeof data.maxTotalError !== 'number' || !Number.isFinite(data.maxTotalError) || data.maxTotalError < 0) {
        errors.push('maxTotalError must be a non-negative number.');
      }
    }

    let effectiveModes = { ...DEFAULT_TARGET_MODES };
    if (typeof data.targetModes !== 'undefined') {
      if (!data.targetModes || typeof data.targetModes !== 'object' || Array.isArray(data.targetModes)) {
        errors.push('targetModes must be an object.');
      } else {
        ALL_NUTRIENTS.forEach(k => {
          if (typeof data.targetModes[k] !== 'undefined') {
            const allowed = SUPPORTED_TARGET_MODES[k] || ['exact'];
            if (!allowed.includes(data.targetModes[k])) {
              errors.push(`targetModes.${k} must be one of: ${allowed.join(', ')}.`);
            } else {
              effectiveModes[k] = data.targetModes[k];
            }
          }
        });
      }
    }

    if (typeof data.targets !== 'undefined') {
      if (!data.targets || typeof data.targets !== 'object' || Array.isArray(data.targets)) {
        errors.push('targets must be an object.');
      } else {
        ALL_NUTRIENTS.forEach(k => {
          if (!Object.prototype.hasOwnProperty.call(data.targets, k)) return;
          const v = data.targets[k];
          if (v === null || v === '') return;
          if (typeof v === 'number') {
            if (!Number.isFinite(v) || v < 0) {
              errors.push(`targets.${k} must be a non-negative number, null, or valid target config.`);
            }
            return;
          }
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            const cfg = normalizeTargetConfig(k, v, effectiveModes);
            if (!cfg.valid) {
              errors.push(`targets.${k} is not a valid target config.`);
            }
            return;
          }
          errors.push(`targets.${k} must be a non-negative number, null, or valid target config.`);
        });
      }
    }

    if (typeof data.meals !== 'undefined') {
      if (!Array.isArray(data.meals) || data.meals.length < 1) {
        errors.push('meals must be a non-empty array of meal objects.');
      } else {
        data.meals.forEach((m, idx) => {
          if (!m || typeof m !== 'object' || Array.isArray(m)) {
            errors.push(`meals[${idx}] must be an object.`);
            return;
          }
          if (typeof m.id !== 'undefined' && (typeof m.id !== 'string' || m.id.trim() === '')) {
            errors.push(`meals[${idx}].id must be a non-empty string when provided.`);
          }
          if (typeof m.name !== 'string') {
            errors.push(`meals[${idx}].name must be a string.`);
          }
          if (typeof m.pct !== 'number' || !Number.isFinite(m.pct) || m.pct < 0) {
            errors.push(`meals[${idx}].pct must be a non-negative number.`);
          }
        });
      }
    }

    if (typeof data.micronutrientOptimization !== 'undefined') {
      if (!data.micronutrientOptimization || typeof data.micronutrientOptimization !== 'object' || Array.isArray(data.micronutrientOptimization)) {
        errors.push('micronutrientOptimization must be an object.');
      } else {
        const mo = data.micronutrientOptimization;
        if (typeof mo.enabled !== 'undefined' && typeof mo.enabled !== 'boolean') {
          errors.push('micronutrientOptimization.enabled must be a boolean.');
        }
        if (typeof mo.weight !== 'undefined' && (typeof mo.weight !== 'number' || !Number.isFinite(mo.weight) || mo.weight < 0)) {
          errors.push('micronutrientOptimization.weight must be a non-negative number.');
        }
      }
    }

    if (typeof data.targetWeight !== 'undefined' && data.targetWeight !== null) {
      if (typeof data.targetWeight !== 'number' || !Number.isFinite(data.targetWeight) || data.targetWeight <= 0) {
        errors.push('targetWeight must be a positive number or null.');
      }
    }

    if (typeof data.adaptiveSeverityEnabled !== 'undefined' && typeof data.adaptiveSeverityEnabled !== 'boolean') {
      errors.push('adaptiveSeverityEnabled must be a boolean.');
    }

    if (typeof data.weightHistory !== 'undefined') {
      if (!data.weightHistory || typeof data.weightHistory !== 'object' || Array.isArray(data.weightHistory)) {
        errors.push('weightHistory must be an object.');
      } else {
        Object.entries(data.weightHistory).forEach(([date, rec]) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            errors.push(`weightHistory key "${date}" is not a valid YYYY-MM-DD date.`);
            return;
          }
          const weight = typeof rec === 'number' ? rec : rec?.weight;
          if (typeof weight !== 'number' || isNaN(weight) || weight <= 0) {
            errors.push(`weightHistory["${date}"]: weight must be a positive number.`);
          }
        });
      }
    }

    if (typeof data.intakeHistory !== 'undefined') {
      if (!data.intakeHistory || typeof data.intakeHistory !== 'object' || Array.isArray(data.intakeHistory)) {
        errors.push('intakeHistory must be an object.');
      } else {
        Object.entries(data.intakeHistory).forEach(([date, rec]) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            errors.push(`intakeHistory key "${date}" is not a valid YYYY-MM-DD date.`);
            return;
          }
          if (!rec || typeof rec !== 'object') {
            errors.push(`intakeHistory["${date}"]: must be an object.`);
            return;
          }
          if (!rec.totals || typeof rec.totals !== 'object') {
            errors.push(`intakeHistory["${date}"]: missing "totals" object.`);
            return;
          }
          if (typeof rec.isLate !== 'undefined' && typeof rec.isLate !== 'boolean') {
            errors.push(`intakeHistory["${date}"].isLate must be a boolean.`);
          }
          ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sodium', 'potassium'].forEach(k => {
            const v = rec.totals[k];
            if (typeof v !== 'undefined' && v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
              errors.push(`intakeHistory["${date}"].totals.${k} must be a non-negative number or null.`);
            }
          });
          ['caloriesUnknown', 'proteinUnknown', 'carbsUnknown', 'fatUnknown', 'fiberUnknown', 'sodiumUnknown', 'potassiumUnknown'].forEach(k => {
            const v = rec.totals[k];
            if (typeof v !== 'undefined' && typeof v !== 'boolean') {
              errors.push(`intakeHistory["${date}"].totals.${k} must be a boolean.`);
            }
          });
          if (typeof rec.items !== 'undefined') {
            if (!Array.isArray(rec.items)) {
              errors.push(`intakeHistory["${date}"].items must be an array.`);
            } else {
              rec.items.forEach((it, itIdx) => {
                if (!it || typeof it !== 'object') {
                  errors.push(`intakeHistory["${date}"].items[${itIdx}] must be an object.`);
                  return;
                }
                if (typeof it.isCustomFood !== 'undefined' && typeof it.isCustomFood !== 'boolean') {
                  errors.push(`intakeHistory["${date}"].items[${itIdx}].isCustomFood must be a boolean.`);
                }
                if (it.nutrients && typeof it.nutrients === 'object') {
                  ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sodium', 'potassium'].forEach(k => {
                    const nv = it.nutrients[k];
                    if (typeof nv !== 'undefined' && nv !== null && (typeof nv !== 'number' || !Number.isFinite(nv) || nv < 0)) {
                      errors.push(`intakeHistory["${date}"].items[${itIdx}].nutrients.${k} must be a non-negative number or null.`);
                    }
                  });
                }
              });
            }
          }
        });
      }
    }

    return errors;
  }
};
