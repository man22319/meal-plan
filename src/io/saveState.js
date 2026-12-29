// ══════════════════════════════════════════
// STATE STORAGE — Lightweight localStorage Saving
// ══════════════════════════════════════════
// Isolates ordinary state persistence (min-quantity gate + atomic rollback)
// from loading, migration, backfills, and domain recalculation in persistence.js.

import {
  state,
  STORAGE_KEY,
  SETTINGS_KEY,
  TARGETS_KEY,
  MEALS_KEY,
  RESULT_KEY,
  WEIGHT_KEY,
  INTAKE_KEY,
  CUSTOM_FOODS_KEY,
  TAGS_KEY,
  DEFAULT_TARGET_MODES,
  DEFAULT_MAX_TOTAL_ERROR,
  DEFAULT_MICRONUTRIENT_OPTIMIZATION
} from '../core/state.js';
import { validateSolutionMinQuantity } from '../core/minQuantity.js';
import { mergeTagDictionary, normalizeIngredientFilters } from '../core/tags.js';

const SAVED_KEYS = [
  STORAGE_KEY, SETTINGS_KEY, TARGETS_KEY, MEALS_KEY,
  WEIGHT_KEY, INTAKE_KEY, CUSTOM_FOODS_KEY, TAGS_KEY, RESULT_KEY
];

export const StateStorage = {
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
  }
};
