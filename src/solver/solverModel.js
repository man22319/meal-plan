// ══════════════════════════════════════════
// SOLVER MODEL — Canonical ordering & MILP formulation
// ══════════════════════════════════════════
// Builds javascript-lp-solver models from solver state with deterministic
// ingredient ordering, hard >=2 g/mL minimums, immutable locks, nutrient
// bands, and optional micronutrient objectives.

import {
  state,
  ensureIngredientId,
  resolvePreference,
  DEFAULT_PREFERENCE_WEIGHT
} from '../core/state.js';
import { PRECISION } from '../core/precision.js';
import { resolveNutrientBands } from './solverObjectives.js';
import { getActualRecord, getEatenItemRecord } from './solverResult.js';
import { computeMinHardServings } from '../core/minQuantity.js';
import {
  getRemainingTargets,
  getPlanningValue,
  summarizeCustomFoodTotals
} from '../core/customFoods.js';
import { resolveMealItemLock } from '../core/consumptionLock.js';
import { toSinglePlan } from '../core/singlePlan.js';
import {
  ALL_NUTRIENTS,
  ADDITIONAL_NUTRIENTS,
  parseOptionalNutrient,
  normalizeTargetConfig,
  TARGET_MODES
} from '../core/nutrients.js';

export function sortIngredientsCanonically(ingredients = []) {
  if (!Array.isArray(ingredients)) return [];
  const keyed = ingredients.map((ing, origIdx) => ({ ing, origIdx }));
  keyed.sort((a, b) => {
    const ai = a.ing || {};
    const bi = b.ing || {};
    const idA = String(ai.id || ai.foodDefinitionId || ai.legacyId || '').trim().toUpperCase();
    const idB = String(bi.id || bi.foodDefinitionId || bi.legacyId || '').trim().toUpperCase();
    if (idA !== idB) return idA < idB ? -1 : 1;
    const nameA = String(ai.name || '').trim().toUpperCase();
    const nameB = String(bi.name || '').trim().toUpperCase();
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    const numFields = ['servingSize', 'calories', 'protein', 'carbs', 'fat', 'minServings', 'maxServings'];
    for (const f of numFields) {
      const va = Number(ai[f]) || 0;
      const vb = Number(bi[f]) || 0;
      if (va !== vb) return va - vb;
    }
    const modeA = String(ai.quantityMode || 'continuous');
    const modeB = String(bi.quantityMode || 'continuous');
    if (modeA !== modeB) return modeA < modeB ? -1 : 1;
    const unitA = String(ai.unit || '');
    const unitB = String(bi.unit || '');
    if (unitA !== unitB) return unitA < unitB ? -1 : 1;
    return a.origIdx - b.origIdx;
  });
  return keyed.map(x => x.ing);
}

function findUnknownMacros(ing) {
  return ['calories', 'protein', 'carbs', 'fat'].filter(k => (
    getPlanningValue(k, ing) === null && parseOptionalNutrient(ing[k]) === null
  ));
}
export function buildDietMilpModel(customState = state, {
  relaxIntegrality = false,
  excludeUnrecordedIngredientId = null,
  excludeVars = null,
  includeTotalErrorConstraint = null,
  includeSevenDimErrorModel = false,
  microObjectives = null,
  nutrientBands = null,
  timeout = PRECISION.SOLVER_TIMEOUT_MS,
  tolerance = PRECISION.SOLVER_MIP_GAP_TOLERANCE,
  absTolerance = undefined
} = {}) {
  const targets = customState.targets || state.targets;
  const targetModes = customState.targetModes || state.targetModes || {};
  // One plan. Records keyed to older meals are folded in by toSinglePlan.
  const plan = toSinglePlan({
    meals: customState.meals || state.meals,
    ingredients: customState.ingredients || state.ingredients,
    actuals: customState.actuals || {},
    eatenItems: customState.eatenItems || {},
    customFoods: customState.customFoods || state.customFoods || []
  });
  const meals = plan.meals;
  const weights = customState.weights || state.weights;
  const penalties = customState.penalties || state.penalties;
  const mealConstraints = customState.mealConstraints || state.mealConstraints;
  const { actuals, eatenItems } = plan;

  const unsortedIngredients = customState.ingredients || state.ingredients;
  // Canonical deterministic ordering prior to model/variable construction.
  // Assigns IDs on shallow copies only if missing so input array order is never mutated.
  const rawIngredients = sortIngredientsCanonically(
    unsortedIngredients.map(ing => {
      if (ing && typeof ing.id === 'string' && ing.id.trim() !== '') return ing;
      const copy = { ...ing };
      ensureIngredientId(copy, unsortedIngredients);
      return copy;
    })
  );
  // A blank macro is unknown, not zero: such a food cannot be planned.
  const unknownMacroIndices = new Set();
  rawIngredients.forEach((ing, i) => {
    if (findUnknownMacros(ing).length > 0) unknownMacroIndices.add(i);
  });
  const ingredients = rawIngredients.map((ing) => {
    const resolveNutrient = (nutrient) => {
      const p = getPlanningValue(nutrient, ing);
      if (p !== null) return p;
      const v = ing[nutrient];
      return (v === '' || typeof v === 'undefined' || v === null) ? 0 : Number(v);
    };
    return {
      ...ing,
      id: ensureIngredientId(ing, rawIngredients),
      servingSize: (ing.servingSize === '' || typeof ing.servingSize === 'undefined') ? 100 : Number(ing.servingSize),
      calories: resolveNutrient('calories'),
      protein: resolveNutrient('protein'),
      carbs: resolveNutrient('carbs'),
      fiber: parseOptionalNutrient(ing.fiber),
      fat: resolveNutrient('fat'),
      sodium: parseOptionalNutrient(ing.sodium),
      potassium: parseOptionalNutrient(ing.potassium),
      minServings: (ing.minServings === '' || typeof ing.minServings === 'undefined') ? 0 : Number(ing.minServings),
      maxServings: (ing.maxServings === '' || typeof ing.maxServings === 'undefined') ? 5 : Number(ing.maxServings),
      preference: resolvePreference(ing.preference)
    };
  });

  const prefWeight = (weights && typeof weights.preference === 'number' && Number.isFinite(weights.preference) && weights.preference >= 0)
    ? weights.preference
    : DEFAULT_PREFERENCE_WEIGHT;

  const PREF_OBJECTIVE_SCALE = 0.15;
  const calWeightForBound = (weights && typeof weights.calories === 'number' && Number.isFinite(weights.calories) && weights.calories > 0)
    ? weights.calories
    : 0.2;

  const computePreferenceCostPerServing = (ing) => {
    if (prefWeight <= 0 || ing.preference === 'neutral') return 0;
    const kcalEquiv = Math.max(ing.calories || 0, 4 * (ing.protein || 0) + 4 * (ing.carbs || 0) + 9 * (ing.fat || 0));
    const energyShare = targets.calories > 0 ? (kcalEquiv / targets.calories) : 0;
    const rawStrength = prefWeight * PREF_OBJECTIVE_SCALE;

    if (ing.preference === 'preferred') {
      if (energyShare <= 0) return 0;
      const safeStrength = Math.min(rawStrength, 0.35 * calWeightForBound);
      return -safeStrength * energyShare;
    }
    if (ing.preference === 'not_preferred') {
      const share = energyShare > 0 ? energyShare : 0.02;
      return rawStrength * share;
    }
    return 0;
  };

  const macros = ['calories', 'protein', 'carbs', 'fat'];
  const mw = [weights.calories, weights.protein, weights.carbs, weights.fat];

  const simplicityPenalty = (penalties && typeof penalties.simplicity === 'number') ? penalties.simplicity : 0.0005;
  const quantityPenalty = (penalties && typeof penalties.quantity === 'number') ? penalties.quantity : 0.00001;

  const minIng = mealConstraints && typeof mealConstraints.minIngredients === 'number' ? mealConstraints.minIngredients : 0;
  const maxIng = mealConstraints && typeof mealConstraints.maxIngredients === 'number' ? mealConstraints.maxIngredients : 0;

  // Hard minimum quantity metadata (universal x_i = 0 OR x_i >= 2 g semi-continuous constraint)
  const minHardInfos = ingredients.map(ing => computeMinHardServings(ing));
  const needsSemiContinuous = ingredients.some((ing, i) => {
    if (unknownMacroIndices.has(i)) return false;
    const info = minHardInfos[i];
    return Boolean(info && info.enforced && Number.isFinite(info.minServings) && info.minServings > 0);
  });

  // Determine if discrete integer/binary selection constraints are actively required
  const needsBinaries = (minIng > 1) ||
    (maxIng > 0 && maxIng < ingredients.length) ||
    ingredients.some(ing => typeof ing.minServings === 'number' && ing.minServings > 0) ||
    needsSemiContinuous;

  const hasDiscrete = ingredients.some(ing => ing.quantityMode === 'discrete');

  const effectiveAbsTolerance = (typeof absTolerance === 'number' && Number.isFinite(absTolerance) && absTolerance >= 0)
    ? absTolerance
    : (tolerance > 0 ? PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE : 0);

  const model = {
    optimize: 'cost',
    opType: 'min',
    constraints: {},
    variables: {},
    options: {
      timeout,
      tolerance,
      absTolerance: effectiveAbsTolerance
    }
  };

  if (needsBinaries && !relaxIntegrality) {
    model.binaries = {};
  }

  if (hasDiscrete && !relaxIntegrality) {
    model.ints = {};
  }

  // ── Custom food target adjustment ──
  const customFoods = customState.customFoods || state.customFoods || [];
  const remainingTargets = getRemainingTargets(targets, customFoods);
  // Keep full logged totals solely to preserve existing solver total_error constraint semantics
  const customFoodTotals = summarizeCustomFoodTotals(customFoods, { meals, useLogged: true });
  const customFoodPlanningTotals = summarizeCustomFoodTotals(customFoods, { meals, usePlanning: true });
  const nutrientBandModel = resolveNutrientBands({
    explicitConfig: nutrientBands ?? customState?.nutrientBands ?? microObjectives ?? customState?.microObjectives ?? null,
    legacyOptConfig: customState?.micronutrientOptimization ?? null,
    targets,
    targetModes,
    customFoodPlanningTotals,
    rawIngredients
  });
  const activeMicroObjectives = nutrientBandModel.participants.filter(p => p.source === 'explicit');

  const hasTotalErrBound = typeof includeTotalErrorConstraint === 'number' &&
    Number.isFinite(includeTotalErrorConstraint) &&
    includeTotalErrorConstraint >= 0;
  const buildErrorModel = hasTotalErrBound || Boolean(includeSevenDimErrorModel);

  if (hasTotalErrBound) {
    model.constraints['total_error'] = { max: includeTotalErrorConstraint };
  }

  // Track which constraint name tracks each macro's deviation for total_error
  // plus canonical seven-dimension error term metadata across ALL_NUTRIENTS.
  const errorConstraintByMacro = {};
  const errorTermsByNutrient = {};
  const errorModelMeta = {
    enabled: buildErrorModel,
    configuredNutrients: [],
    evaluatedNutrients: [],
    unknownNutrients: [],
    unconfiguredNutrients: [],
    zeroTargetNutrients: [],
    excludedMissingByNutrient: {},
    excludedIngredientIndices: new Set(),
    reasons: {},
    notices: []
  };

  // Pre-compute target-excluded ID and recorded-lock checks for additional nutrients
  // so missing values are never silently coerced to 0 in seven-dimension error constraints.
  const excludedIdUpper = excludeUnrecordedIngredientId ? String(excludeUnrecordedIngredientId).trim().toUpperCase() : null;
  const excludedVarSet = excludeVars instanceof Set
    ? excludeVars
    : (Array.isArray(excludeVars) ? new Set(excludeVars) : null);

  // Pre-scan missing data for additional nutrients when the 7D error model is active
  const precheckErrorLockInfo = ingredients.map((ing, i) => {
    const actualRec = getActualRecord(meals[0], ing, 0, i, actuals);
    const eatenRec = getEatenItemRecord(meals[0], ing, 0, i, eatenItems);
    const lockInfo = resolveMealItemLock(actualRec, eatenRec);
    const isMeasuredEaten = customFoods.some(cf =>
      ((cf.amountEaten || 0) > 0 || cf.isCompleted === true) && (
        (cf.foodDefId && String(cf.foodDefId).toUpperCase() === String(ing.id).toUpperCase()) ||
        (cf.foodDefinitionId && String(cf.foodDefinitionId).toUpperCase() === String(ing.id).toUpperCase())
      )
    );
    const isTargetExcluded = Boolean(excludedIdUpper && (
      String(ing.id).toUpperCase() === excludedIdUpper ||
      (ing.foodDefinitionId && String(ing.foodDefinitionId).toUpperCase() === excludedIdUpper) ||
      (ing.legacyId && String(ing.legacyId).toUpperCase() === excludedIdUpper)
    ));
    return {
      isRecorded: lockInfo.locked,
      lockQty: lockInfo.lockQuantity,
      isMeasuredEaten,
      isTargetExcluded
    };
  });

  // 1. Daily macro constraints (with deviation variables dP and dM)
  //    Use remaining targets for constraint RHS.
  //    Deviation coefficient normalization uses ORIGINAL targets for consistent weighting.
  macros.forEach((m, mi) => {
    const c = `daily_${m}`;
    const constraintTarget = remainingTargets[m].value;
    model.constraints[c] = { equal: constraintTarget };
    // Normalize using original target so weights remain meaningful
    const coeff = targets[m] > 0 ? mw[mi] / targets[m] : 1.0;

    const dP = { cost: coeff, [c]: -1 };
    const dM = { cost: coeff, [c]: 1 };

    if (buildErrorModel) {
      const cfg = normalizeTargetConfig(m, targets[m], targetModes);
      const customKnownM = (customFoodTotals && customFoodTotals[`${m}HasKnown`] && typeof customFoodTotals[m] === 'number')
        ? customFoodTotals[m]
        : 0;
      const cfUnknownM = Boolean(customFoodTotals?.[`${m}Unknown`]);

      if (!cfg.configured || !cfg.valid) {
        if (cfg.configured && !cfg.valid) {
          errorModelMeta.configuredNutrients.push(m);
          errorModelMeta.unknownNutrients.push(m);
          errorModelMeta.reasons[m] = 'invalid_target';
        } else {
          errorModelMeta.unconfiguredNutrients.push(m);
        }
      } else if (cfUnknownM) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.unknownNutrients.push(m);
        errorModelMeta.reasons[m] = 'incomplete_custom_food_intake';
        errorModelMeta.notices.push(`Custom foods have incomplete ${m} data; ${m} error cannot be evaluated.`);
      } else if (cfg.mode === TARGET_MODES.EXACT) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        const exactRemainingM = cfg.value - customKnownM;
        const errCoeff = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) errorModelMeta.zeroTargetNutrients.push(m);

        if (Math.abs(exactRemainingM - constraintTarget) <= 1e-9) {
          if (hasTotalErrBound && errCoeff > 0) {
            dP['total_error'] = errCoeff;
            dM['total_error'] = errCoeff;
          }
          errorConstraintByMacro[m] = c;
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.EXACT,
            evaluable: true,
            target: cfg.value,
            targetRange: null,
            remainingTarget: exactRemainingM,
            constraintNames: [c],
            exactConstraint: c,
            usesPrimaryDeviations: true,
            errPlusVar: `dP_${m}`,
            errMinusVar: `dM_${m}`,
            coeffPlus: errCoeff,
            coeffMinus: errCoeff
          };
        } else {
          const errC = `err_daily_${m}`;
          model.constraints[errC] = { equal: exactRemainingM };
          const errP = { cost: 0, [errC]: -1 };
          const errM = { cost: 0, [errC]: 1 };
          if (hasTotalErrBound && errCoeff > 0) {
            errP['total_error'] = errCoeff;
            errM['total_error'] = errCoeff;
          }
          if (cfg.value > 0) {
            model.variables[`errP_${m}`] = errP;
            model.variables[`errM_${m}`] = errM;
          }
          errorConstraintByMacro[m] = errC;
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.EXACT,
            evaluable: true,
            target: cfg.value,
            targetRange: null,
            remainingTarget: exactRemainingM,
            constraintNames: [errC],
            exactConstraint: errC,
            usesPrimaryDeviations: false,
            errPlusVar: cfg.value > 0 ? `errP_${m}` : null,
            errMinusVar: cfg.value > 0 ? `errM_${m}` : null,
            coeffPlus: errCoeff,
            coeffMinus: errCoeff
          };
        }
      } else if (cfg.mode === TARGET_MODES.MIN) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(m);
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.MIN,
            evaluable: true,
            target: 0,
            targetRange: null,
            constraintNames: [],
            zeroTargetSatisfied: true
          };
        } else {
          const remL = cfg.value - customKnownM;
          const errC = `err_L_${m}`;
          const errCoeff = 100 / cfg.value;
          model.constraints[errC] = { min: remL };
          const errM = { cost: 0, [errC]: 1 };
          if (hasTotalErrBound) errM['total_error'] = errCoeff;
          model.variables[`errM_${m}`] = errM;
          errorConstraintByMacro[m] = errC;
          errorTermsByNutrient[m] = {
            nutrient: m,
            mode: TARGET_MODES.MIN,
            evaluable: true,
            target: cfg.value,
            targetRange: null,
            remainingLower: remL,
            constraintNames: [errC],
            lowerConstraint: errC,
            errMinusVar: `errM_${m}`,
            coeffMinus: errCoeff
          };
        }
      } else if (cfg.mode === TARGET_MODES.MAX) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        const remU = cfg.value - customKnownM;
        const errC = `err_U_${m}`;
        model.constraints[errC] = { max: remU };
        const errCoeff = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(m);
        } else {
          const errP = { cost: 0, [errC]: -1 };
          if (hasTotalErrBound) errP['total_error'] = errCoeff;
          model.variables[`errP_${m}`] = errP;
        }
        errorConstraintByMacro[m] = errC;
        errorTermsByNutrient[m] = {
          nutrient: m,
          mode: TARGET_MODES.MAX,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingUpper: remU,
          constraintNames: [errC],
          upperConstraint: errC,
          errPlusVar: cfg.value > 0 ? `errP_${m}` : null,
          coeffPlus: errCoeff
        };
      } else if (cfg.mode === TARGET_MODES.RANGE) {
        errorModelMeta.configuredNutrients.push(m);
        errorModelMeta.evaluatedNutrients.push(m);
        const constraintNames = [];
        const term = {
          nutrient: m,
          mode: TARGET_MODES.RANGE,
          evaluable: true,
          target: null,
          targetRange: { min: cfg.min, max: cfg.max },
          constraintNames
        };
        if (cfg.min !== null && cfg.min > 0) {
          const errCL = `err_L_${m}`;
          const coeffL = 100 / cfg.min;
          model.constraints[errCL] = { min: cfg.min - customKnownM };
          const errM = { cost: 0, [errCL]: 1 };
          if (hasTotalErrBound) errM['total_error'] = coeffL;
          model.variables[`errM_${m}`] = errM;
          constraintNames.push(errCL);
          term.lowerConstraint = errCL;
          term.errMinusVar = `errM_${m}`;
          term.coeffMinus = coeffL;
        }
        if (cfg.max !== null) {
          const errCU = `err_U_${m}`;
          model.constraints[errCU] = { max: cfg.max - customKnownM };
          constraintNames.push(errCU);
          term.upperConstraint = errCU;
          if (cfg.max > 0) {
            const coeffU = 100 / cfg.max;
            const errP = { cost: 0, [errCU]: -1 };
            if (hasTotalErrBound) errP['total_error'] = coeffU;
            model.variables[`errP_${m}`] = errP;
            term.errPlusVar = `errP_${m}`;
            term.coeffPlus = coeffU;
          } else {
            errorModelMeta.zeroTargetNutrients.push(m);
          }
        }
        errorConstraintByMacro[m] = constraintNames[0] || c;
        errorTermsByNutrient[m] = term;
      }
    }

    model.variables[`dP_${m}`] = dP;
    model.variables[`dM_${m}`] = dM;
  });

  // 1b-err. Additional nutrient (fiber, sodium, potassium) exact/directional constraints
  //         for the unified seven-dimension total error model.
  if (buildErrorModel) {
    ADDITIONAL_NUTRIENTS.forEach(k => {
      const cfg = normalizeTargetConfig(k, targets[k], targetModes);
      if (!cfg.configured) {
        errorModelMeta.unconfiguredNutrients.push(k);
        return;
      }
      errorModelMeta.configuredNutrients.push(k);
      if (!cfg.valid) {
        errorModelMeta.unknownNutrients.push(k);
        errorModelMeta.reasons[k] = 'invalid_target';
        return;
      }
      if (customFoodTotals?.[`${k}Unknown`]) {
        errorModelMeta.unknownNutrients.push(k);
        errorModelMeta.reasons[k] = 'incomplete_custom_food_intake';
        errorModelMeta.notices.push(`Custom foods have incomplete ${k} data; ${k} cannot be evaluated without imputing zero.`);
        return;
      }

      // Check locked/recorded items for missing data (never impute 0)
      let lockedMissing = false;
      const missingIds = [];
      ingredients.forEach((ing, i) => {
        const info = precheckErrorLockInfo[i];
        const val = ing[k];
        if (info.isRecorded) {
          if (info.lockQty > PRECISION.NUMERICAL_ZERO_EPS && (val === null || val === undefined || !Number.isFinite(val))) {
            lockedMissing = true;
          }
          return;
        }
        if (ing.availability === 'out' || info.isMeasuredEaten || info.isTargetExcluded || unknownMacroIndices.has(i) || (excludedVarSet && excludedVarSet.has(`x_${i}`))) {
          return;
        }
        if (val === null || val === undefined || !Number.isFinite(val)) {
          missingIds.push(ing.id || ing.name || `ing_${i}`);
          errorModelMeta.excludedIngredientIndices.add(i);
        }
      });

      if (lockedMissing) {
        errorModelMeta.unknownNutrients.push(k);
        errorModelMeta.reasons[k] = 'incomplete_locked_intake';
        errorModelMeta.notices.push(`A recorded item lacks ${k} data; ${k} cannot be evaluated without imputing zero.`);
        return;
      }

      if (missingIds.length > 0) {
        errorModelMeta.excludedMissingByNutrient[k] = missingIds;
        errorModelMeta.notices.push(`${missingIds.length} ingredient(s) lack ${k} data and were excluded from ${k}-constrained selection (not treated as 0).`);
      }

      const cfKnown = (customFoodTotals && customFoodTotals[`${k}HasKnown`] && typeof customFoodTotals[k] === 'number' && Number.isFinite(customFoodTotals[k]))
        ? customFoodTotals[k]
        : 0;

      errorModelMeta.evaluatedNutrients.push(k);

      if (cfg.mode === TARGET_MODES.MIN) {
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(k);
          errorTermsByNutrient[k] = {
            nutrient: k,
            mode: TARGET_MODES.MIN,
            evaluable: true,
            target: 0,
            targetRange: null,
            constraintNames: [],
            zeroTargetSatisfied: true
          };
          return;
        }
        const remL = cfg.value - cfKnown;
        const errC = `err_L_${k}`;
        const coeffL = 100 / cfg.value;
        model.constraints[errC] = { min: remL };
        const errM = { cost: 0, [errC]: 1 };
        if (hasTotalErrBound) errM['total_error'] = coeffL;
        model.variables[`errM_${k}`] = errM;
        errorTermsByNutrient[k] = {
          nutrient: k,
          mode: TARGET_MODES.MIN,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingLower: remL,
          constraintNames: [errC],
          lowerConstraint: errC,
          errMinusVar: `errM_${k}`,
          coeffMinus: coeffL
        };
      } else if (cfg.mode === TARGET_MODES.MAX) {
        const remU = cfg.value - cfKnown;
        const errC = `err_U_${k}`;
        model.constraints[errC] = { max: remU };
        const coeffU = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(k);
        } else {
          const errP = { cost: 0, [errC]: -1 };
          if (hasTotalErrBound) errP['total_error'] = coeffU;
          model.variables[`errP_${k}`] = errP;
        }
        errorTermsByNutrient[k] = {
          nutrient: k,
          mode: TARGET_MODES.MAX,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingUpper: remU,
          constraintNames: [errC],
          upperConstraint: errC,
          errPlusVar: cfg.value > 0 ? `errP_${k}` : null,
          coeffPlus: coeffU
        };
      } else if (cfg.mode === TARGET_MODES.EXACT) {
        const remT = cfg.value - cfKnown;
        const errC = `err_daily_${k}`;
        model.constraints[errC] = { equal: remT };
        const coeff = cfg.value > 0 ? 100 / cfg.value : 0;
        if (cfg.value === 0) {
          errorModelMeta.zeroTargetNutrients.push(k);
        } else {
          const errP = { cost: 0, [errC]: -1 };
          const errM = { cost: 0, [errC]: 1 };
          if (hasTotalErrBound) {
            errP['total_error'] = coeff;
            errM['total_error'] = coeff;
          }
          model.variables[`errP_${k}`] = errP;
          model.variables[`errM_${k}`] = errM;
        }
        errorTermsByNutrient[k] = {
          nutrient: k,
          mode: TARGET_MODES.EXACT,
          evaluable: true,
          target: cfg.value,
          targetRange: null,
          remainingTarget: remT,
          constraintNames: [errC],
          exactConstraint: errC,
          usesPrimaryDeviations: false,
          errPlusVar: cfg.value > 0 ? `errP_${k}` : null,
          errMinusVar: cfg.value > 0 ? `errM_${k}` : null,
          coeffPlus: coeff,
          coeffMinus: coeff
        };
      } else if (cfg.mode === TARGET_MODES.RANGE) {
        const constraintNames = [];
        const term = {
          nutrient: k,
          mode: TARGET_MODES.RANGE,
          evaluable: true,
          target: null,
          targetRange: { min: cfg.min, max: cfg.max },
          constraintNames
        };
        if (cfg.min !== null && cfg.min > 0) {
          const errCL = `err_L_${k}`;
          const coeffL = 100 / cfg.min;
          model.constraints[errCL] = { min: cfg.min - cfKnown };
          const errM = { cost: 0, [errCL]: 1 };
          if (hasTotalErrBound) errM['total_error'] = coeffL;
          model.variables[`errM_${k}`] = errM;
          constraintNames.push(errCL);
          term.lowerConstraint = errCL;
          term.errMinusVar = `errM_${k}`;
          term.coeffMinus = coeffL;
        }
        if (cfg.max !== null) {
          const errCU = `err_U_${k}`;
          model.constraints[errCU] = { max: cfg.max - cfKnown };
          constraintNames.push(errCU);
          term.upperConstraint = errCU;
          if (cfg.max > 0) {
            const coeffU = 100 / cfg.max;
            const errP = { cost: 0, [errCU]: -1 };
            if (hasTotalErrBound) errP['total_error'] = coeffU;
            model.variables[`errP_${k}`] = errP;
            term.errPlusVar = `errP_${k}`;
            term.coeffPlus = coeffU;
          } else {
            errorModelMeta.zeroTargetNutrients.push(k);
          }
        }
        errorTermsByNutrient[k] = term;
      }
    });
  }

  // 1a. Unified two-segment piecewise-linear nutrient bands (no directional rewards, no stacking).
  //     Lower side (when configured):
  //       x/dL + s1 + s2 >= L_rem/dL,   0 <= s1 <= 1,  s2 >= 0,  cost = wL*(s1 + k*s2)
  //     Upper side (when configured):
  //       x/dU - e1 - e2 <= U_rem/dU,   0 <= e1 <= 1,  e2 >= 0,  cost = wU*(e1 + k*e2)
  //     Worst normalized violation (when rho > 0):
  //       z >= s1 + s2  and  z >= e1 + e2,  cost = rho * z
  if (nutrientBandModel.enabled && nutrientBandModel.participants.length > 0) {
    let worstVar = null;
    if (nutrientBandModel.hasWorstViolation) {
      worstVar = { cost: nutrientBandModel.rho };
    }

    nutrientBandModel.participants.forEach(p => {
      if (p.hasLower) {
        model.constraints[p.lowerConstraintName] = { min: p.remainingLower / p.dL };
        model.constraints[p.s1CapName] = { max: 1 };
        const s1Entry = {
          cost: p.wL,
          [p.lowerConstraintName]: 1,
          [p.s1CapName]: 1
        };
        const s2Entry = {
          cost: p.wL * p.k,
          [p.lowerConstraintName]: 1
        };
        if (p.zLowerConstraintName && worstVar) {
          model.constraints[p.zLowerConstraintName] = { min: 0 };
          s1Entry[p.zLowerConstraintName] = -1;
          s2Entry[p.zLowerConstraintName] = -1;
          worstVar[p.zLowerConstraintName] = 1;
        }
        model.variables[p.s1VarName] = s1Entry;
        model.variables[p.s2VarName] = s2Entry;
      }

      if (p.hasUpper) {
        model.constraints[p.upperConstraintName] = { max: p.remainingUpper / p.dU };
        model.constraints[p.e1CapName] = { max: 1 };
        const e1Entry = {
          cost: p.wU,
          [p.upperConstraintName]: -1,
          [p.e1CapName]: 1
        };
        const e2Entry = {
          cost: p.wU * p.k,
          [p.upperConstraintName]: -1
        };
        if (p.zUpperConstraintName && worstVar) {
          model.constraints[p.zUpperConstraintName] = { min: 0 };
          e1Entry[p.zUpperConstraintName] = -1;
          e2Entry[p.zUpperConstraintName] = -1;
          worstVar[p.zUpperConstraintName] = 1;
        }
        model.variables[p.e1VarName] = e1Entry;
        model.variables[p.e2VarName] = e2Entry;
      }
    });

    if (worstVar) {
      model.variables['band_z'] = worstVar;
    }
  }

  // 1b. Macro-calorie soft reconciliation constraints:
  //     -e_macroKcal <= sum_i d_i x_i <= e_macroKcal
  //     where d_i = calories_i - (4 * protein_i + 4 * carbs_i + 9 * fat_i).
  //     Represented as two standard upper-bound constraints:
  //       sum_i d_i x_i - e_macroKcal <= 0  (macro_reconcile_pos)
  //      -sum_i d_i x_i - e_macroKcal <= 0  (macro_reconcile_neg)
  // Reported energy need not equal 4P+4C+9F (fiber, label rounding), so this term is only a tie-breaker.
  // Moving a total by 1 unit changes e_macroKcal by at most k kcal (k = 1, 4, 4, 9). Keeping r*k/kcalTarget
  // below weight/target for every term means a plan that meets all four targets always beats one that does not.
  const tieBreakLimits = macros
    .map((m, idx) => (targets[m] > 0 ? (mw[idx] * targets.calories) / ([1, 4, 4, 9][idx] * targets[m]) : null))
    .filter(limit => limit !== null);
  const macroReconcileWeight = Math.min(
    (weights && typeof weights.macroReconciliation === 'number') ? weights.macroReconciliation : 0.5,
    ...tieBreakLimits.map(limit => 0.9 * limit)
  );
  const reconcileCoeff = targets.calories > 0
    ? (macroReconcileWeight / targets.calories)
    : 0.0005;

  model.constraints['macro_reconcile_pos'] = { max: 0 };
  model.constraints['macro_reconcile_neg'] = { max: 0 };
  model.variables['e_macroKcal'] = {
    cost: reconcileCoeff,
    macro_reconcile_pos: -1,
    macro_reconcile_neg: -1
  };

  // 2. Ingredient-count limits for the plan (if binaries needed)
  if (needsBinaries) {
    if (minIng > 0) model.constraints.ing_min = { min: minIng };
    if (maxIng > 0) model.constraints.ing_max = { max: maxIng };
  }

  const boundaryExcessPenalty = (penalties && typeof penalties.boundaryExcess === 'number') ? penalties.boundaryExcess : 0.002;

  const AVAILABILITY_CAPS = {
    low: 3.0,
    limited: 2.0
  };

  // 4. Daily aggregate availability capacity constraints on future inventory (LOW <= 3.0, LIMITED <= 2.0)
  ingredients.forEach((ing, i) => {
    if (ing.availability in AVAILABILITY_CAPS) {
      model.constraints[`daily_cap_${i}`] = { max: AVAILABILITY_CAPS[ing.availability] };
    }
  });

  const prefCostByVar = {};

  // 5. Decision variables: x_i_j (servings), optional z_i_j (binary selection), and soft boundary excess
  ingredients.forEach((ing, i) => {
    const maxS = typeof ing.maxServings === 'number' && ing.maxServings > 0 ? ing.maxServings : 10;
    const userMinS = typeof ing.minServings === 'number' && ing.minServings > 0 ? ing.minServings : 0;
    const minHardInfo = minHardInfos[i] || { enforced: false, minServings: 0 };
    const effectiveMinS = minHardInfo.enforced ? Math.max(userMinS, minHardInfo.minServings) : userMinS;
    const prefS = typeof ing.preferredServings === 'number' && ing.preferredServings > 0 ? ing.preferredServings : 1.0;
    const prefCost = computePreferenceCostPerServing(ing);
    const hasDailyCap = ing.availability in AVAILABILITY_CAPS;
    const effectiveMaxS = hasDailyCap ? Math.min(maxS, AVAILABILITY_CAPS[ing.availability]) : maxS;
    // If an ingredient's upper bound cannot even reach the hard 2 g minimum, its only valid state is 0 (excluded).
    const cannotReachMinQty = Boolean(
      minHardInfo.enforced &&
      userMinS <= effectiveMaxS + 1e-12 &&
      effectiveMaxS < effectiveMinS - 1e-12
    );
    const dMacro = ing.calories - (4 * ing.protein + 4 * ing.carbs + 9 * ing.fat);

    const isMeasuredEaten = customFoods.some(cf =>
      ((cf.amountEaten || 0) > 0 || cf.isCompleted === true) && (
        (cf.foodDefId && String(cf.foodDefId).toUpperCase() === String(ing.id).toUpperCase()) ||
        (cf.foodDefinitionId && String(cf.foodDefinitionId).toUpperCase() === String(ing.id).toUpperCase())
      )
    );

    const isTargetExcluded = Boolean(excludedIdUpper && (
      String(ing.id).toUpperCase() === excludedIdUpper ||
      (ing.foodDefinitionId && String(ing.foodDefinitionId).toUpperCase() === excludedIdUpper) ||
      (ing.legacyId && String(ing.legacyId).toUpperCase() === excludedIdUpper)
    ));

    {
      const meal = meals[0];
      const j = 0;
      const v_x = `x_${i}`;
      const v_z = `z_${i}`;
      const v_excess = `excess_${i}`;

      const actualRec = getActualRecord(meal, ing, j, i, actuals);
      const eatenRec = getEatenItemRecord(meal, ing, j, i, eatenItems);
      const lockInfo = resolveMealItemLock(actualRec, eatenRec);
      const lockQty = lockInfo.lockQuantity;
      const isRecorded = lockInfo.locked;

      if (isRecorded) {
        // Recorded actual quantity is an immutable physical observation
        const sActual = lockQty / (ing.servingSize || 100);
        const xEntry = {
          cost: 0
        };

        macros.forEach(m => {
          xEntry[`daily_${m}`] = ing[m];
        });
        if (buildErrorModel) {
          ALL_NUTRIENTS.forEach(k => {
            const term = errorTermsByNutrient[k];
            if (!term || !term.evaluable || !Array.isArray(term.constraintNames)) return;
            const val = ing[k];
            if (typeof val !== 'number' || !Number.isFinite(val)) return;
            term.constraintNames.forEach(cName => {
              if (cName !== `daily_${k}`) {
                xEntry[cName] = val;
              }
            });
          });
        }
        if (nutrientBandModel.enabled && nutrientBandModel.participants.length > 0) {
          nutrientBandModel.participants.forEach(p => {
            const val = nutrientBandModel.valuesByNutrient[p.nutrient]?.[i];
            if (val === null || val === undefined || !Number.isFinite(val)) {
              // Recorded observation lacks data for an active band nutrient: do not coerce to 0.
              p.incompleteLockedData = true;
              return;
            }
            if (val !== 0) {
              if (p.hasLower && p.lowerConstraintName) {
                xEntry[p.lowerConstraintName] = val / p.dL;
              }
              if (p.hasUpper && p.upperConstraintName) {
                xEntry[p.upperConstraintName] = val / p.dU;
              }
            }
          });
        }
        xEntry['macro_reconcile_pos'] = dMacro;
        xEntry['macro_reconcile_neg'] = -dMacro;

        // Note: Recorded consumption does NOT consume remaining inventory cap
        // (daily_cap_i is reserved for unrecorded allocation going forward)

        // Lock variable exactly to recorded physical portion
        const fixBnd = `fix_${i}`;
        model.constraints[fixBnd] = { equal: sActual };
        xEntry[fixBnd] = 1;

        if (needsBinaries) {
          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          }
          const isSelected = sActual > PRECISION.NUMERICAL_ZERO_EPS;
          const zEntry = { cost: 0 };
          const fixZ = `fix_z_${i}`;
          model.constraints[fixZ] = { equal: isSelected ? 1 : 0 };
          zEntry[fixZ] = 1;

          if (isSelected) {
            if (minIng > 0) zEntry.ing_min = 1;
            if (maxIng > 0) zEntry.ing_max = 1;
          }
          model.variables[v_z] = zEntry;
        }

        model.variables[v_x] = xEntry;
      } else if (ing.availability === 'out' || isMeasuredEaten || isTargetExcluded || cannotReachMinQty || nutrientBandModel.excludedIngredientIndices.has(i) || errorModelMeta.excludedIngredientIndices.has(i) || unknownMacroIndices.has(i) || (excludedVarSet && excludedVarSet.has(v_x))) {
        // Unrecorded item for an OUT ingredient, already-consumed measured ingredient, or target override cannot receive additional planned allocations
        const fixBnd = `fix_${i}`;
        model.constraints[fixBnd] = { equal: 0 };
        model.variables[v_x] = { cost: 0, [fixBnd]: 1 };

        if (needsBinaries) {
          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          }
          const fixZ = `fix_z_${i}`;
          model.constraints[fixZ] = { equal: 0 };
          model.variables[v_z] = { cost: 0, [fixZ]: 1 };
        }
      } else {
        // Unfixed decision variable (pure quantity penalty plus explicit user preference adjustment)
        const xEntry = {
          cost: quantityPenalty + prefCost
        };

        macros.forEach(m => {
          xEntry[`daily_${m}`] = ing[m];
        });
        if (buildErrorModel) {
          ALL_NUTRIENTS.forEach(k => {
            const term = errorTermsByNutrient[k];
            if (!term || !term.evaluable || !Array.isArray(term.constraintNames)) return;
            const val = ing[k];
            if (typeof val !== 'number' || !Number.isFinite(val)) return;
            term.constraintNames.forEach(cName => {
              if (cName !== `daily_${k}`) {
                xEntry[cName] = val;
              }
            });
          });
        }
        if (nutrientBandModel.enabled && nutrientBandModel.participants.length > 0) {
          nutrientBandModel.participants.forEach(p => {
            const val = nutrientBandModel.valuesByNutrient[p.nutrient]?.[i];
            if (typeof val === 'number' && Number.isFinite(val) && val !== 0) {
              if (p.hasLower && p.lowerConstraintName) {
                xEntry[p.lowerConstraintName] = val / p.dL;
              }
              if (p.hasUpper && p.upperConstraintName) {
                xEntry[p.upperConstraintName] = val / p.dU;
              }
            }
          });
        }
        xEntry['macro_reconcile_pos'] = dMacro;
        xEntry['macro_reconcile_neg'] = -dMacro;

        if (hasDailyCap) {
          xEntry[`daily_cap_${i}`] = 1;
        }

        // Soft boundary preference: penalize servings above preferred baseline
        if (maxS > prefS) {
          const softBnd = `soft_pref_${i}`;
          model.constraints[softBnd] = { max: prefS };
          xEntry[softBnd] = 1;
          model.variables[v_excess] = {
            cost: boundaryExcessPenalty,
            [softBnd]: -1
          };
        }

        if (needsBinaries) {
          const zEntry = {
            cost: simplicityPenalty
          };

          if (!relaxIntegrality) {
            if (!model.binaries) model.binaries = {};
            model.binaries[v_z] = 1;
          } else {
            // In continuous LP relaxation, enforce upper bound 0 <= z_ij <= 1
            const zBound = `z_bnd_${i}`;
            model.constraints[zBound] = { max: 1 };
            zEntry[zBound] = 1;
          }

          // Link upper bound: x_i - effectiveMaxS * z_i <= 0
          const linkMax = `link_max_${i}`;
          model.constraints[linkMax] = { max: 0 };
          xEntry[linkMax] = 1;
          zEntry[linkMax] = -effectiveMaxS;

          // Link hard lower bound: x_i - effectiveMinS * z_i >= 0
          // Enforces x_i = 0 (when z_i = 0) OR x_i >= effectiveMinS >= 2 g (when z_i = 1).
          if (effectiveMinS > 0) {
            const linkMin = `link_min_${i}`;
            model.constraints[linkMin] = { min: 0 };
            xEntry[linkMin] = 1;
            zEntry[linkMin] = -effectiveMinS;
          }

          if (minIng > 0) zEntry.ing_min = 1;
          if (maxIng > 0) zEntry.ing_max = 1;

          model.variables[v_z] = zEntry;
        } else {
          // Direct bounds for continuous LP (only reached when no ingredient requires semi-continuous binary)
          const bndMax = `bound_max_${i}`;
          model.constraints[bndMax] = { max: effectiveMaxS };
          xEntry[bndMax] = 1;

          if (effectiveMinS > 0) {
            const bndMin = `bound_min_${i}`;
            model.constraints[bndMin] = { min: effectiveMinS };
            xEntry[bndMin] = 1;
          }
        }

        if (ing.quantityMode === 'discrete' && !relaxIntegrality) {
          if (!model.ints) model.ints = {};
          model.ints[v_x] = 1;
        }

        if (prefCost !== 0) {
          prefCostByVar[v_x] = prefCost;
        }

        model.variables[v_x] = xEntry;
      }
    }
  });

  return {
    model,
    targets,
    targetModes,
    meals,
    ingredients,
    actuals,
    eatenItems,
    customFoods,
    customFoodTotals,
    remainingTargets,
    errorConstraintByMacro,
    errorTermsByNutrient,
    errorModelMeta: {
      ...errorModelMeta,
      excludedIngredientIndices: Array.from(errorModelMeta.excludedIngredientIndices)
    },
    activeMicroObjectives,
    nutrientBands: {
      enabled: nutrientBandModel.enabled,
      weight: nutrientBandModel.weight,
      rho: nutrientBandModel.rho,
      k: nutrientBandModel.k,
      participants: nutrientBandModel.participants,
      notices: nutrientBandModel.notices,
      missingDataByNutrient: nutrientBandModel.missingDataByNutrient,
      excludedIngredientIndices: Array.from(nutrientBandModel.excludedIngredientIndices),
      hasWorstViolation: nutrientBandModel.hasWorstViolation
    },
    microOptimization: {
      enabled: nutrientBandModel.enabled,
      weight: nutrientBandModel.weight,
      participants: nutrientBandModel.participants,
      notices: nutrientBandModel.notices
    },
    prefCostByVar,
    relaxIntegrality,
    needsBinaries,
    hasDiscrete
  };
}
