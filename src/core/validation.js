// ══════════════════════════════════════════
// VALIDATION — target, meal, ingredient checks
// ══════════════════════════════════════════

import { AVAILABILITY_STATES, PREFERENCE_STATES, state } from './state.js';
import { PRECISION } from './precision.js';
import { formatPercent } from './formatters.js';
import { getPlanningValue } from './customFoods.js';
import {
  PRIMARY_MACROS,
  ADDITIONAL_NUTRIENTS,
  ALL_NUTRIENTS,
  SUPPORTED_TARGET_MODES,
  normalizeTargetConfig
} from './nutrients.js';

export const Validation = {
  validateAll(customState = state) {
    return [
      ...Validation.validateTargets(customState),
      ...Validation.validateMeals(customState),
      ...Validation.validateIngredients(customState),
      ...Validation.validateMealConstraints(customState)
    ];
  },

  validateTargets(customState = state) {
    const errors = [];
    const t = customState?.targets || state.targets || {};
    const modes = customState?.targetModes || state.targetModes || {};

    PRIMARY_MACROS.forEach(k => {
      const raw = t[k];
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const cfg = normalizeTargetConfig(k, raw, modes);
        if (!cfg.valid) {
          errors.push(`Target ${k}: invalid target range or value.`);
        } else if (cfg.configured && cfg.mode !== 'range' && (cfg.value === null || cfg.value <= 0)) {
          errors.push(`Target ${k}: must be positive.`);
        }
        return;
      }
      if (typeof raw !== 'number' || isNaN(raw)) {
        errors.push(`Target ${k}: must be a number.`);
      } else if (raw <= 0) {
        errors.push(`Target ${k}: must be positive.`);
      }
    });

    ADDITIONAL_NUTRIENTS.forEach(k => {
      const raw = t[k];
      if (raw === undefined || raw === null || raw === '') return;
      const cfg = normalizeTargetConfig(k, raw, modes);
      if (!cfg.valid) {
        if (typeof raw === 'number' && Number.isFinite(raw) && raw < 0) {
          errors.push(`Target ${k}: cannot be negative.`);
        } else {
          errors.push(`Target ${k}: must be a non-negative number or valid range.`);
        }
      }
    });

    ALL_NUTRIENTS.forEach(k => {
      const modeVal = modes?.[k];
      if (modeVal !== undefined && modeVal !== null && modeVal !== '') {
        const supported = SUPPORTED_TARGET_MODES[k] || ['exact'];
        if (!supported.includes(modeVal)) {
          errors.push(`Target mode for ${k}: unsupported mode "${modeVal}".`);
        }
      }
    });

    return errors;
  },

  validateMeals(customState = state) {
    const errors = [];
    const meals = customState?.meals || state.meals;
    if (!meals || meals.length === 0) {
      errors.push('At least one meal is required.');
      return errors;
    }
    let totalPct = 0;
    meals.forEach((m, i) => {
      if (!m.name || m.name.trim() === '') {
        errors.push(`Meal ${i + 1}: name is empty.`);
      }
      if (typeof m.pct !== 'number' || isNaN(m.pct)) {
        errors.push(`Meal ${i + 1}: percentage must be a number.`);
      } else if (m.pct < 0) {
        errors.push(`Meal ${i + 1}: percentage cannot be negative.`);
      } else if (m.pct > 100) {
        errors.push(`Meal ${i + 1}: percentage cannot exceed 100.`);
      } else {
        totalPct += m.pct;
      }
    });
    if (Math.abs(totalPct - 100) > PRECISION.MEAL_PCT_SUM_TOLERANCE) {
      errors.push(`Meal percentages total ${formatPercent(totalPct, 1, false)}. Must equal 100%.`);
    }
    return errors;
  },

  validateIngredients(customState = state) {
    const errors = [];
    const ingredients = customState?.ingredients || state.ingredients;
    if (!ingredients || ingredients.length === 0) {
      errors.push('At least one ingredient is required.');
      return errors;
    }
    const recordKeys = [
      ...Object.keys((customState?.actuals ?? state.actuals) || {}),
      ...Object.keys((customState?.eatenItems ?? state.eatenItems) || {})
    ];
    const isRecorded = ing => recordKeys.some(key => key.endsWith(`_${ing.id}`) || key.endsWith(`_${ing.name}`));
    ingredients.forEach((ing, i) => {
      const label = ing.name || `#${i + 1}`;
      if (!ing.name || ing.name.trim() === '') {
        errors.push(`Ingredient ${i + 1}: name is empty.`);
      }

      const servingSize = (ing.servingSize === '' || typeof ing.servingSize === 'undefined') ? 100 : ing.servingSize;
      const resolveMacro = (k) => {
        const p = getPlanningValue(k, ing);
        if (p !== null && typeof p === 'number' && !isNaN(p)) return p;
        const v = ing[k];
        if (v !== '' && v !== null && typeof v !== 'undefined') return v;
        // Blank is unknown. It only blocks the solve if the food can be planned or has been recorded.
        return (ing.availability === 'out' && !isRecorded(ing)) ? 0 : null;
      };
      const calories = resolveMacro('calories');
      const protein = resolveMacro('protein');
      const carbs = resolveMacro('carbs');
      const fat = resolveMacro('fat');
      const minServings = (ing.minServings === '' || typeof ing.minServings === 'undefined') ? 0 : ing.minServings;
      const maxServings = (ing.maxServings === '' || typeof ing.maxServings === 'undefined') ? 5 : ing.maxServings;

      if (typeof servingSize !== 'number' || isNaN(servingSize) || servingSize <= 0) {
        errors.push(`"${label}": serving size must be positive.`);
      }
      if (!ing.unit || ing.unit.trim() === '') {
        errors.push(`"${label}": unit is empty.`);
      }
      const macros = { calories, protein, carbs, fat };
      ['calories', 'protein', 'carbs', 'fat'].forEach(k => {
        if (typeof macros[k] !== 'number' || !Number.isFinite(macros[k])) {
          errors.push(macros[k] === null
            ? `"${label}": ${k} is blank. Enter the value (0 only if it is really zero).`
            : `"${label}": ${k} must be a number.`);
        } else if (macros[k] < 0) {
          errors.push(`"${label}": ${k} cannot be negative.`);
        }
      });
      ['fiber', 'sodium', 'potassium'].forEach(k => {
        const val = ing[k];
        if (val !== undefined && val !== null && val !== '') {
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            errors.push(`"${label}": ${k} must be a number.`);
          } else if (val < 0) {
            errors.push(`"${label}": ${k} cannot be negative.`);
          }
        }
      });
      if (ing.density !== undefined && ing.density !== null && ing.density !== '') {
        if (typeof ing.density !== 'number' || !Number.isFinite(ing.density) || ing.density <= 0) {
          errors.push(`"${label}": density must be a positive number (g/mL).`);
        }
      }
      if (typeof minServings !== 'undefined' && (typeof minServings !== 'number' || isNaN(minServings) || minServings < 0)) {
        errors.push(`"${label}": min servings cannot be negative.`);
      }
      if (typeof maxServings !== 'undefined' && (typeof maxServings !== 'number' || isNaN(maxServings) || maxServings <= 0)) {
        errors.push(`"${label}": max servings must be positive.`);
      }
      if (typeof minServings === 'number' && typeof maxServings === 'number' && minServings > maxServings) {
        errors.push(`"${label}": min servings (${minServings}) cannot exceed max servings (${maxServings}).`);
      }
      if (typeof ing.quantityMode !== 'undefined' && ing.quantityMode !== 'continuous' && ing.quantityMode !== 'discrete') {
        errors.push(`"${label}": quantity mode must be "continuous" or "discrete".`);
      }
      if (typeof ing.availability !== 'undefined' && !AVAILABILITY_STATES.includes(ing.availability)) {
        errors.push(`"${label}": availability must be "normal", "low", "limited", or "out".`);
      }
      if (typeof ing.preference !== 'undefined' && !PREFERENCE_STATES.includes(ing.preference)) {
        errors.push(`"${label}": preference must be "preferred", "neutral", or "not_preferred".`);
      }
    });
    return errors;
  },

  validateMealConstraints(customState = state) {
    const errors = [];
    const mc = customState?.mealConstraints || state.mealConstraints;
    if (!mc) return errors;
    const ingredients = customState?.ingredients || state.ingredients;
    const availableCount = ingredients.filter(ing => ing.availability !== 'out').length;
    if (typeof mc.minIngredients === 'number') {
      if (mc.minIngredients < 0) {
        errors.push('Min ingredients per meal cannot be negative.');
      } else if (mc.minIngredients > availableCount) {
        errors.push(`Min ingredients per meal (${mc.minIngredients}) cannot exceed available ingredients (${availableCount}).`);
      }
    }
    if (typeof mc.maxIngredients === 'number') {
      if (mc.maxIngredients < 1) {
        errors.push('Max ingredients per meal must be at least 1.');
      }
    }
    if (typeof mc.minIngredients === 'number' && typeof mc.maxIngredients === 'number') {
      if (mc.minIngredients > mc.maxIngredients) {
        errors.push(`Min ingredients per meal (${mc.minIngredients}) cannot exceed max ingredients per meal (${mc.maxIngredients}).`);
      }
    }
    return errors;
  }
};
