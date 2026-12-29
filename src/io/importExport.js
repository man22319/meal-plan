// IMPORT / EXPORT: user-facing data import and export
import { adoptSinglePlan } from './persistence.js';
import { StateStorage } from './saveState.js';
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
import { isValidCustomFoodEntry, normalizeCustomFood } from '../core/customFoods.js';
import { recalculateIntakeHistory } from '../core/history.js';
import {
  mergeTagDictionary,
  mergeImportedTags,
  normalizeTagEntry,
  normalizeTagIds,
  normalizeIngredientFilters,
  resolveImportedIngredientTagState
} from '../core/tags.js';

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
    StateStorage.save();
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
