// ══════════════════════════════════════════
// SOLVER STATS — Technical Telemetry & Diagnostics ("Stats for Nerds")
// ══════════════════════════════════════════
// Pure diagnostic module. Collects real solver specs, model dimensions,
// runtime counters, nutritional solution diagnostics, constraint residuals,
// and debug traces directly from actual solver models and results.

import {
  state,
  DEFAULT_MAX_TOTAL_ERROR,
  DEFAULT_PREFERENCE_WEIGHT,
  DEFAULT_MICRONUTRIENT_OPTIMIZATION,
  resolveAvailability,
  resolvePreference,
  generateStateFingerprint
} from './state.js';
import { calculateTotalError } from './maxConsumption.js';
import { detectInfeasibleDimensions } from './customFoods.js';
import { ADDITIONAL_NUTRIENTS, parseOptionalNutrient } from './nutrients.js';
import { PRECISION } from './precision.js';
import { formatServingLabel } from './units.js';
import { mathFrac, mathSymbol } from './mathRender.js';

const MACROS = ['calories', 'protein', 'carbs', 'fat'];

const telemetryStore = {
  solveSeq: 0,
  isSolving: false,
  inProgressStartedAt: null,
  latestAttempt: null,
  lastSuccessfulSolve: null,
  lastFailedSolve: null
};

export function resetSolverTelemetry() {
  telemetryStore.solveSeq = 0;
  telemetryStore.isSolving = false;
  telemetryStore.inProgressStartedAt = null;
  telemetryStore.latestAttempt = null;
  telemetryStore.lastSuccessfulSolve = null;
  telemetryStore.lastFailedSolve = null;
}

export function recordSolveStarted() {
  telemetryStore.isSolving = true;
  telemetryStore.inProgressStartedAt = new Date().toISOString();
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(m => m !== null && m !== undefined && String(m).trim() !== '')
    .map(m => String(m));
}

/**
 * Computes exact model dimensions, variable counts, constraint counts,
 * objective terms, logical NNZ, and solved tableau metrics directly from
 * the constructed MILP model and solver instance.
 */
export function extractModelSpecsAndDimensions(built, solverInstance, raw, customState = state, twoStageInfo = null) {
  const model = built?.model || null;
  const lm = solverInstance?.lastSolvedModel || null;
  const tab = lm?.tableau || null;
  const s = customState || state;

  let dimensions = null;
  let specs = null;

  if (model) {
    const varNames = Object.keys(model.variables || {});
    const totalVariables = varNames.length;
    const binSet = new Set(Object.keys(model.binaries || {}));
    const intOnlySet = new Set(Object.keys(model.ints || {}).filter(k => !binSet.has(k)));
    const binaryVariables = binSet.size;
    const integerVariables = intOnlySet.size;
    const continuousVariables = Math.max(0, totalVariables - binaryVariables - integerVariables);

    const constraints = model.constraints || {};
    const constraintNames = Object.keys(constraints);
    const totalConstraints = constraintNames.length;
    let equalityConstraints = 0;
    let minOnlyConstraints = 0;
    let maxOnlyConstraints = 0;
    let rangeConstraints = 0;

    for (const cName of constraintNames) {
      const c = constraints[cName];
      if (!c || typeof c !== 'object') continue;
      if (c.equal !== undefined) {
        equalityConstraints++;
      } else {
        const hasMin = c.min !== undefined;
        const hasMax = c.max !== undefined;
        if (hasMin && hasMax) rangeConstraints++;
        else if (hasMin) minOnlyConstraints++;
        else if (hasMax) maxOnlyConstraints++;
      }
    }
    const inequalityConstraints = totalConstraints - equalityConstraints;

    const optKey = typeof model.optimize === 'string' ? model.optimize : 'cost';
    let objectiveTerms = 0;
    let logicalNNZ = 0;

    for (const vName of varNames) {
      const vObj = model.variables[vName];
      if (!vObj || typeof vObj !== 'object') continue;
      if (typeof vObj[optKey] === 'number' && vObj[optKey] !== 0) {
        objectiveTerms++;
      }
      for (const k of Object.keys(vObj)) {
        if (k !== optKey && k in constraints && typeof vObj[k] === 'number' && vObj[k] !== 0) {
          logicalNNZ++;
        }
      }
    }

    const logicalCells = totalConstraints * totalVariables;
    const logicalDensity = logicalCells > 0 ? (logicalNNZ / logicalCells) : null;

    const tableauRows = typeof tab?.height === 'number' ? tab.height : null;
    const tableauCols = typeof tab?.width === 'number' ? tab.width : null;
    const tableauVars = typeof tab?.nVars === 'number' ? tab.nVars : null;
    const tableauDensity = (tab && typeof tab.density === 'function') ? tab.density() : null;
    const tableauNNZ = (tableauDensity !== null && tableauRows !== null && tableauCols !== null)
      ? Math.round(tableauDensity * tableauRows * tableauCols)
      : null;
    const expandedConstraints = typeof lm?.nConstraints === 'number' ? lm.nConstraints : null;
    const cutVariables = (tableauRows !== null && expandedConstraints !== null)
      ? Math.max(0, tableauRows - expandedConstraints - 1)
      : null;
    const stage1CapConstraints = constraintNames.includes('stage1_cap') ? 1 : 0;

    const hasDiscreteOrBinary = (binaryVariables + integerVariables) > 0;
    const useMIRCuts = lm ? Boolean(lm.useMIRCuts) : Boolean(model.options?.useMIRCuts);
    const checkForCycles = lm ? Boolean(lm.checkForCycles) : (model.options?.exitOnCycles !== false);

    const baseLogicalDimensions = {
      totalVariables,
      continuousVariables,
      integerVariables,
      binaryVariables,
      totalConstraints,
      equalityConstraints,
      inequalityConstraints,
      minOnlyConstraints,
      maxOnlyConstraints,
      rangeConstraints,
      equalityTransformations: equalityConstraints,
      binaryUpperBoundConstraints: binaryVariables,
      stage1CapConstraints,
      objectiveTerms,
      logicalNNZ,
      logicalMatrixDimensions: `${totalConstraints} × ${totalVariables}`,
      logicalDensity
    };

    const isTwoStageActive = Boolean(twoStageInfo?.enabled);
    const stage1Dims = isTwoStageActive ? (twoStageInfo.stage1?.dimensions || null) : null;
    const stage2Dims = (isTwoStageActive && !twoStageInfo.stage2?.skipped) ? (twoStageInfo.stage2?.dimensions || null) : null;

    dimensions = {
      ...baseLogicalDimensions,
      dimensionsScope: isTwoStageActive ? 'two_stage' : 'single_stage',
      base: baseLogicalDimensions,
      stage1: stage1Dims,
      stage2: stage2Dims,
      tableauRows,
      tableauCols,
      tableauVars,
      cutVariables,
      tableauMatrixDimensions: (tableauRows !== null && tableauCols !== null) ? `${tableauRows} × ${tableauCols}` : null,
      tableauNNZ,
      tableauDensity,
      expandedConstraints
    };

    specs = {
      libraryName: 'javascript-lp-solver',
      libraryVersion: null, // Not exposed by vendor bundle
      algorithm: hasDiscreteOrBinary
        ? '2-Phase Simplex + Branch-and-Cut MILP'
        : '2-Phase Simplex (Continuous LP)',
      milpDetails: {
        branchAndCutActive: hasDiscreteOrBinary,
        mirCutsEnabled: useMIRCuts,
        cycleDetectionEnabled: checkForCycles,
        relaxIntegrality: Boolean(built?.relaxIntegrality)
      },
      numericalPrecision: typeof tab?.precision === 'number' ? tab.precision : 1e-8,
      precisionSource: typeof tab?.precision === 'number' ? 'runtime_tableau' : 'vendor_default',
      feasibilityTolerance: 1e-5, // App constraint residual check tolerance (inspectModelConstraintViolations)
      integralityTolerance: 1e-6, // App value-level integrality check tolerance (solveModel)
      vendorIsIntegralTolerance: typeof tab?.precision === 'number' ? tab.precision : 1e-8,
      optimalityMipGapTolerance: typeof lm?.tolerance === 'number'
        ? lm.tolerance
        : (model.options?.tolerance ?? PRECISION.SOLVER_MIP_GAP_TOLERANCE),
      optimalityMipAbsGapTolerance: typeof lm?.absTolerance === 'number'
        ? lm.absTolerance
        : (typeof model.options?.absTolerance === 'number' ? model.options.absTolerance : 0),
      configuredTimeoutMs: typeof lm?.timeout === 'number'
        ? lm.timeout
        : (model.options?.timeout ?? null),
      threadConfig: 'Single-threaded (JavaScript main thread)'
    };
  } else {
    specs = {
      libraryName: 'javascript-lp-solver',
      libraryVersion: null,
      algorithm: 'Unavailable (model not built)',
      milpDetails: null,
      numericalPrecision: 1e-8,
      precisionSource: 'vendor_default',
      feasibilityTolerance: 1e-5,
      integralityTolerance: 1e-6,
      vendorIsIntegralTolerance: 1e-8,
      optimalityMipGapTolerance: PRECISION.SOLVER_MIP_GAP_TOLERANCE,
      optimalityMipAbsGapTolerance: 0,
      configuredTimeoutMs: PRECISION.SOLVER_TIMEOUT_MS,
      threadConfig: 'Single-threaded (JavaScript main thread)'
    };
  }

  const weights = s.weights || {};
  const penalties = s.penalties || {};
  const ings = Array.isArray(s.ingredients) ? s.ingredients : [];
  const availabilityCounts = { normal: 0, low: 0, limited: 0, out: 0 };
  const preferenceCounts = { preferred: 0, neutral: 0, not_preferred: 0 };
  let discreteCount = 0;
  let continuousCount = 0;

  ings.forEach(ing => {
    const av = resolveAvailability(ing.availability);
    availabilityCounts[av]++;
    const pr = resolvePreference(ing.preference);
    preferenceCounts[pr]++;
    if (ing.quantityMode === 'discrete') discreteCount++;
    else continuousCount++;
  });

  const objectiveFormulaHtml = `<span class="math-expr">Σ ${mathFrac(mathSymbol('w', 'm'), mathSymbol('T', 'm'))}(${mathSymbol('d', 'm', '+')} + ${mathSymbol('d', 'm', '−')}) + ${mathFrac(mathSymbol('w', 'rec'), mathSymbol('T', 'cal'))}${mathSymbol('e', 'macro')} + Σ ${mathFrac(mathSymbol('w', 'meal'), mathSymbol('T', 'cal'))}(${mathSymbol('δ', 'j', '+')} + ${mathSymbol('δ', 'j', '−')}) + pref + penalties</span>`;

  const config = {
    objectiveSense: model?.opType === 'max' ? 'Maximize' : 'Minimize',
    objectiveName: model?.optimize || 'cost',
    objectiveFormula: 'Σ (wₘ / Tₘ)(d⁺ₘ + d⁻ₘ) + (w_rec / T_cal)·e_macro + Σ (w_meal / T_cal)(δ⁺ⱼ + δ⁻ⱼ) + pref + penalties',
    objectiveFormulaHtml,
    nutritionalWeights: {
      calories: weights.calories ?? 1.0,
      protein: weights.protein ?? 1.0,
      carbs: weights.carbs ?? 0.5,
      fat: weights.fat ?? 0.5,
      macroReconciliation: weights.macroReconciliation ?? 0.5
    },
    preferenceWeight: (typeof weights.preference === 'number' && Number.isFinite(weights.preference))
      ? weights.preference
      : DEFAULT_PREFERENCE_WEIGHT,
    penalties: {
      simplicity: penalties.simplicity ?? 0.0005,
      quantity: penalties.quantity ?? 0.00001,
      boundaryExcess: penalties.boundaryExcess ?? 0.002
    },
    preferenceCounts,
    ingredientModes: { discrete: discreteCount, continuous: continuousCount },
    availabilityCounts,
    mealConstraints: {
      minIngredients: s.mealConstraints?.minIngredients ?? 1,
      maxIngredients: s.mealConstraints?.maxIngredients ?? 4
    },
    activePriorityTiers: Array.isArray(tab?.optionalObjectives) ? tab.optionalObjectives.length : 0,
    currentErrorThreshold: s.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR,
    lockedActualsCount: Object.keys(s.actuals || {}).length,
    lockedEatenCount: Object.keys(s.eatenItems || {}).length,
    customFoodsCount: Array.isArray(s.customFoods) ? s.customFoods.length : 0,
    micronutrientOptimization: {
      enabled: Boolean(s.micronutrientOptimization?.enabled === true),
      weight: (typeof s.micronutrientOptimization?.weight === 'number' && Number.isFinite(s.micronutrientOptimization.weight) && s.micronutrientOptimization.weight >= 0)
        ? s.micronutrientOptimization.weight
        : DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight,
      participants: Array.isArray(built?.microOptimization?.participants)
        ? built.microOptimization.participants.map(p => p.nutrient)
        : [],
      notices: Array.isArray(built?.microOptimization?.notices)
        ? built.microOptimization.notices.slice()
        : [],
      deviations: {}
    }
  };

  return { dimensions, specs, config };
}

/**
 * Evaluates all linear constraints of `built.model` against `raw` solution values
 * to surface any numerical constraint residuals or violations above tolerance.
 */
export function inspectModelConstraintViolations(built, raw, tol = 1e-5) {
  const violations = [];
  if (!built?.model || !raw || !raw.feasible) return violations;

  const constraints = built.model.constraints || {};
  const variables = built.model.variables || {};
  const lhsByConstraint = {};

  for (const cName of Object.keys(constraints)) {
    lhsByConstraint[cName] = 0;
  }

  for (const [vName, vObj] of Object.entries(variables)) {
    const vVal = typeof raw[vName] === 'number' ? raw[vName] : 0;
    if (vVal === 0 || !vObj || typeof vObj !== 'object') continue;
    for (const [k, coeff] of Object.entries(vObj)) {
      if (k in lhsByConstraint && typeof coeff === 'number') {
        lhsByConstraint[k] += coeff * vVal;
      }
    }
  }

  for (const [cName, spec] of Object.entries(constraints)) {
    if (!spec || typeof spec !== 'object') continue;
    const lhs = lhsByConstraint[cName] || 0;
    if (spec.equal !== undefined) {
      const diff = Math.abs(lhs - spec.equal);
      if (diff > tol) {
        violations.push(`${cName}: |${lhs.toFixed(6)} - ${spec.equal.toFixed(6)}| = ${diff.toExponential(2)}`);
      }
    } else {
      if (spec.min !== undefined && lhs < spec.min - tol) {
        violations.push(`${cName}: ${lhs.toFixed(6)} < min ${spec.min.toFixed(6)}`);
      }
      if (spec.max !== undefined && lhs > spec.max + tol) {
        violations.push(`${cName}: ${lhs.toFixed(6)} > max ${spec.max.toFixed(6)}`);
      }
    }
  }

  return violations;
}

/**
 * Identifies active and binding/nearly-binding constraints from the solved diet.
 */
export function computeConstraintActivity(built, raw, result, customState = state) {
  const s = customState || state;
  const activeConstraints = [];
  const bindingConstraints = [];

  if (!result) return { activeConstraints, bindingConstraints };

  const devs = result.combinedDeviations || result.deviations || {};
  const threshold = s.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR;
  const totalErr = calculateTotalError(result);

  MACROS.forEach(m => {
    const targetVal = s.targets?.[m];
    const dev = devs[m];
    activeConstraints.push(`Daily ${m} target (${targetVal}${m === 'calories' ? ' kcal' : ' g'})`);
    if (dev && typeof dev.absolute === 'number') {
      const tol = m === 'calories' ? 1.0 : 0.05;
      if (Math.abs(dev.absolute) <= tol) {
        bindingConstraints.push(`Daily ${m} target exactly matched (Δ=${dev.absolute.toFixed(2)})`);
      }
    }
  });

  if (Number.isFinite(totalErr)) {
    if (totalErr > threshold + 1e-7) {
      bindingConstraints.push(`Max error threshold EXCEEDED (${totalErr.toFixed(2)}% > ${threshold.toFixed(2)}%)`);
    } else if (threshold - totalErr <= 0.1) {
      bindingConstraints.push(`Max error threshold nearly binding (${totalErr.toFixed(2)}% / ${threshold.toFixed(2)}%)`);
    }
  }

  // Ingredient bounds & inventory caps
  const ings = built?.ingredients || s.ingredients || [];
  const meals = built?.meals || s.meals || [];
  const availCaps = { low: 3.0, limited: 2.0 };

  if (raw && raw.feasible) {
    ings.forEach((ing, i) => {
      if (ing.availability === 'out') {
        activeConstraints.push(`${ing.name}: Out of stock (locked to 0)`);
        return;
      }
      const maxS = typeof ing.maxServings === 'number' && ing.maxServings > 0 ? ing.maxServings : 10;
      const minS = typeof ing.minServings === 'number' && ing.minServings > 0 ? ing.minServings : 0;
      let dailyUnrecorded = 0;

      {
        const val = typeof raw[`x_${i}`] === 'number' ? raw[`x_${i}`] : 0;
        const isFixed = Boolean(built?.model?.constraints?.[`fix_${i}`]);
        if (isFixed && val > 1e-6) {
          const lockedText = ing.quantityMode === 'discrete'
            ? formatServingLabel(val, 2)
            : `${(val * (ing.servingSize || 100)).toFixed(1)} ${ing.unit}`;
          bindingConstraints.push(`${ing.name} : locked at ${lockedText}`);
        } else if (!isFixed) {
          dailyUnrecorded += val;
          if (val > 1e-6 && Math.abs(val - maxS) <= 1e-3) {
            bindingConstraints.push(`${ing.name}: at maxServings (${maxS})`);
          }
          if (minS > 0 && val > 1e-6 && Math.abs(val - minS) <= 1e-3) {
            bindingConstraints.push(`${ing.name}: at minServings (${minS})`);
          }
        }
      }

      if (ing.availability in availCaps) {
        const cap = availCaps[ing.availability];
        activeConstraints.push(`${ing.name}: ${ing.availability} cap ≤ ${cap} serv/day`);
        if (Math.abs(dailyUnrecorded - cap) <= 1e-3) {
          bindingConstraints.push(`${ing.name}: at daily ${ing.availability} cap (${cap} serv)`);
        }
      }
    });
  }

  // Meal ingredient count limits
  const minIng = s.mealConstraints?.minIngredients ?? 0;
  const maxIng = s.mealConstraints?.maxIngredients ?? 0;
  if (minIng > 0 || maxIng > 0) {
    activeConstraints.push(`Meal ingredient limits [${minIng}, ${maxIng}]`);
    (result.mealResults || []).forEach(meal => {
      const cnt = Array.isArray(meal.items) ? meal.items.length : 0;
      if (minIng > 0 && cnt === minIng) {
        bindingConstraints.push(`${meal.name}: at minIngredients (${minIng})`);
      }
      if (maxIng > 0 && cnt === maxIng) {
        bindingConstraints.push(`${meal.name}: at maxIngredients (${maxIng})`);
      }
      if (typeof meal.optimizedCalDeviation === 'number' && Math.abs(meal.optimizedCalDeviation) <= 1.0) {
        bindingConstraints.push(`${meal.name}: calorie split target matched (${Math.round(meal.targetCalories || 0)} kcal)`);
      }
    });
  }

  return { activeConstraints, bindingConstraints };
}

/**
 * Computes nutritional solution diagnostics directly from the solved result.
 */
export function computeNutritionalSolutionDiagnostics(result, built, raw, customState = state) {
  const s = customState || state;
  if (!result) return null;

  const totals = result.combinedTotals || result.totals || {};
  const devs = result.combinedDeviations || result.deviations || {};
  const totalError = calculateTotalError(result);

  let maxIndividualDev = { macro: null, absPct: 0, pct: 0 };
  const deviations = {};

  MACROS.forEach(m => {
    const d = devs[m] || { absolute: 0, percentage: 0 };
    const absPct = typeof d.percentage === 'number' && Number.isFinite(d.percentage) ? Math.abs(d.percentage) : 0;
    deviations[m] = {
      value: totals[m] ?? null,
      target: s.targets?.[m] ?? null,
      absolute: d.absolute ?? 0,
      percentage: d.percentage ?? 0,
      unknown: Boolean(totals[`${m}Unknown`])
    };
    if (absPct >= maxIndividualDev.absPct) {
      maxIndividualDev = { macro: m, absPct, pct: d.percentage ?? 0 };
    }
  });

  const additionalNutrients = {};
  ADDITIONAL_NUTRIENTS.forEach(k => {
    additionalNutrients[k] = {
      value: parseOptionalNutrient(totals[k]),
      unknown: Boolean(totals[`${k}Unknown`])
    };
  });

  // Aggregate selected ingredient quantities across meals
  const selectedById = new Map();
  (result.mealResults || []).forEach(meal => {
    (meal.items || []).forEach(item => {
      const id = item.foodDefinitionId || item.id || item.name;
      const prev = selectedById.get(id);
      const qty = typeof item.quantity === 'number' ? item.quantity : 0;
      const serv = typeof item.servings === 'number' ? item.servings : 0;
      if (!prev) {
        selectedById.set(id, {
          id,
          name: item.name,
          quantity: qty,
          servings: serv,
          unit: item.unit || 'g',
          quantityMode: item.quantityMode || 'continuous'
        });
      } else {
        prev.quantity += qty;
        prev.servings += serv;
      }
    });
  });

  const selectedIngredients = Array.from(selectedById.values());
  const allIngs = s.ingredients || [];
  const selectedIdSet = new Set(selectedIngredients.map(x => String(x.id).toUpperCase()));
  const selectedNameSet = new Set(selectedIngredients.map(x => String(x.name || '').toUpperCase()));

  let outCount = 0;
  let unusedAvailableCount = 0;
  allIngs.forEach(ing => {
    const isSelected = (ing.id && selectedIdSet.has(String(ing.id).toUpperCase())) ||
      (ing.name && selectedNameSet.has(String(ing.name).toUpperCase()));
    if (!isSelected) {
      if (ing.availability === 'out') outCount++;
      else unusedAvailableCount++;
    }
  });

  const prefWeight = (s.weights && typeof s.weights.preference === 'number' && Number.isFinite(s.weights.preference))
    ? s.weights.preference
    : DEFAULT_PREFERENCE_WEIGHT;

  let preferenceContribution = null;
  if (prefWeight > 0 && built?.prefCostByVar && raw) {
    let sumPref = 0;
    for (const [vName, coeff] of Object.entries(built.prefCostByVar)) {
      const val = typeof raw[vName] === 'number' ? raw[vName] : 0;
      sumPref += coeff * val;
    }
    preferenceContribution = sumPref;
  }

  const { activeConstraints, bindingConstraints } = computeConstraintActivity(built, raw, result, s);

  return {
    totals: {
      calories: totals.calories ?? null,
      protein: totals.protein ?? null,
      carbs: totals.carbs ?? null,
      fat: totals.fat ?? null,
      ...additionalNutrients
    },
    deviations,
    totalError: Number.isFinite(totalError) ? totalError : null,
    maxIndividualDeviation: maxIndividualDev,
    selectedCount: selectedIngredients.length,
    excludedCount: Math.max(0, allIngs.length - selectedIngredients.length),
    outCount,
    unusedAvailableCount,
    selectedIngredients,
    activeConstraints,
    bindingConstraints,
    preferenceEnabled: prefWeight > 0,
    preferenceContribution
  };
}

export function getVendorComputeMipGap(solverInstance = null) {
  const fn = solverInstance?.computeMipGap
    || (typeof globalThis !== 'undefined' && globalThis.solver?.computeMipGap)
    || (typeof window !== 'undefined' && window.solver?.computeMipGap)
    || null;
  if (typeof fn !== 'function') {
    throw new Error('Vendor solver computeMipGap helper is not loaded.');
  }
  return fn;
}

export function computeMipGap(incumbent, bound, {
  isMin = true,
  absTol = 0,
  relTol = 0,
  solverInstance = null
} = {}) {
  const fn = getVendorComputeMipGap(solverInstance);
  return fn(incumbent, bound, isMin, absTol, relTol);
}

export function computeRelativeGapFraction(incumbent, bound, absGap, solverInstance = null) {
  if (!Number.isFinite(incumbent) || !Number.isFinite(bound) || !Number.isFinite(absGap)) {
    return null;
  }
  const gap = computeMipGap(incumbent, bound, { isMin: incumbent >= bound, absTol: 0, relTol: 0, solverInstance });
  return gap ? gap.relativeGap : null;
}

/**
 * Collects full solver telemetry for a completed solve attempt (success or failure).
 */
export function collectSolveTelemetry({
  phase = 'solve',
  built = null,
  solverInstance = null,
  raw = null,
  result = null,
  errors = [],
  timings = {},
  twoStageInfo = null,
  overallClassification = null,
  customState = state
} = {}) {
  const s = customState || state;
  const lm = solverInstance?.lastSolvedModel || null;
  const tab = lm?.tableau || null;
  const { dimensions, specs, config } = extractModelSpecsAndDimensions(built, solverInstance, raw, s, twoStageInfo);

  if (result && config?.micronutrientOptimization) {
    const devs = result.combinedDeviations || result.deviations || {};
    const microParticipants = Array.isArray(built?.microOptimization?.participants)
      ? built.microOptimization.participants
      : [];
    const microDevs = {};
    microParticipants.forEach(p => {
      const ev = devs[p.nutrient];
      const s1 = typeof raw?.[`band_s1_${p.nutrient}`] === 'number' ? raw[`band_s1_${p.nutrient}`] : 0;
      const s2 = typeof raw?.[`band_s2_${p.nutrient}`] === 'number' ? raw[`band_s2_${p.nutrient}`] : 0;
      const e1 = typeof raw?.[`band_e1_${p.nutrient}`] === 'number' ? raw[`band_e1_${p.nutrient}`] : 0;
      const e2 = typeof raw?.[`band_e2_${p.nutrient}`] === 'number' ? raw[`band_e2_${p.nutrient}`] : 0;
      const bandShortfall = p.hasLower ? ((s1 + s2) * p.dL) : null;
      const bandExcess = p.hasUpper ? ((e1 + e2) * p.dU) : null;
      microDevs[p.nutrient] = {
        mode: p.mode,
        lower: p.lower ?? null,
        upper: p.upper ?? null,
        remainingLower: p.remainingLower ?? null,
        remainingUpper: p.remainingUpper ?? null,
        target: p.hasLower && !p.hasUpper ? p.lower : (p.hasUpper && !p.hasLower ? p.upper : (p.lower === p.upper ? p.lower : null)),
        remainingTarget: p.hasLower && !p.hasUpper ? p.remainingLower : (p.hasUpper && !p.hasLower ? p.remainingUpper : (p.remainingLower === p.remainingUpper ? p.remainingLower : null)),
        actual: ev?.actual ?? null,
        signedDifference: ev?.signedDifference ?? null,
        deviation: ev?.absolute ?? null,
        deviationType: ev?.deviationType ?? null,
        shortfall: p.hasLower ? bandShortfall : (ev?.deviationType === 'shortfall' ? ev.absolute : null),
        excess: p.hasUpper ? bandExcess : (ev?.deviationType === 'excess' ? ev.absolute : null),
        s1: p.hasLower ? s1 : null,
        s2: p.hasLower ? s2 : null,
        e1: p.hasUpper ? e1 : null,
        e2: p.hasUpper ? e2 : null,
        percentage: ev?.percentage ?? null,
        met: ev?.met ?? null,
        status: ev?.status ?? null
      };
    });
    config.micronutrientOptimization.deviations = microDevs;
  }

  const hasDiscreteOrBinary = Boolean(
    dimensions && (dimensions.binaryVariables + dimensions.integerVariables) > 0
  );
  const timeoutMs = specs?.configuredTimeoutMs;
  const solveMs = typeof timings.solveMs === 'number' ? timings.solveMs : null;
  const bcIters = typeof tab?.branchAndCutIterations === 'number' ? tab.branchAndCutIterations : null;
  const rawTermReason = typeof tab?.terminationReason === 'string' ? tab.terminationReason : null;
  const remainingOpenNodes = typeof tab?.remainingOpenNodes === 'number' ? tab.remainingOpenNodes : null;
  const firstIncumbentNode = typeof tab?.firstIncumbentNode === 'number' ? tab.firstIncumbentNode : null;
  const firstIncumbentMs = typeof tab?.firstIncumbentMs === 'number' && Number.isFinite(tab.firstIncumbentMs)
    ? tab.firstIncumbentMs
    : null;
  const searchStrategy = typeof tab?.searchStrategy === 'string'
    ? tab.searchStrategy
    : (hasDiscreteOrBinary ? null : '2-PHASE_SIMPLEX');
  const isMin = lm ? Boolean(lm.isMinimization) : true;
  const gapTol = typeof specs?.optimalityMipGapTolerance === 'number'
    ? specs.optimalityMipGapTolerance
    : PRECISION.SOLVER_MIP_GAP_TOLERANCE;
  const absGapTol = typeof specs?.optimalityMipAbsGapTolerance === 'number'
    ? specs.optimalityMipAbsGapTolerance
    : 0;
  const isIntegral = (tab && typeof tab.isIntegral === 'function')
    ? Boolean(tab.isIntegral())
    : (raw?.isIntegral !== undefined ? Boolean(raw.isIntegral) : !hasDiscreteOrBinary);
  const hasIncumbent = typeof tab?.hasIncumbent === 'boolean'
    ? tab.hasIncumbent
    : Boolean(raw?.feasible && (!hasDiscreteOrBinary || isIntegral));

  const bestObjective = (hasIncumbent && typeof tab?.incumbentValue === 'number' && Number.isFinite(tab.incumbentValue))
    ? tab.incumbentValue
    : ((hasIncumbent && raw?.feasible && typeof raw.result === 'number' && Number.isFinite(raw.result))
      ? raw.result
      : null);

  const rootLpBound = (typeof tab?.rootLpBound === 'number' && Number.isFinite(tab.rootLpBound))
    ? tab.rootLpBound
    : ((typeof tab?.bestPossibleEval === 'number' && Number.isFinite(tab.bestPossibleEval))
      ? (isMin ? tab.bestPossibleEval : -tab.bestPossibleEval)
      : null);

  const hasExplicitBestBound = typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound);
  const bestBound = hasExplicitBestBound
    ? tab.bestBound
    : ((!hasDiscreteOrBinary && bestObjective !== null)
      ? bestObjective
      : ((rawTermReason === null && raw?.feasible && typeof tab?.bestPossibleEval === 'number' && Number.isFinite(tab.bestPossibleEval))
        ? (isMin ? tab.bestPossibleEval : -tab.bestPossibleEval)
        : null));

  const lostBound = (typeof tab?.lostBound === 'number' && Number.isFinite(tab.lostBound))
    ? tab.lostBound
    : null;

  let absGap = null;
  let relGapFrac = null;
  let relGap = null;
  let relGapSymFrac = null;
  let relGapSym = null;
  let relGapDenom = null;
  let denomSym = null;
  let gapTrigger = null;
  let gapNoise = Boolean(tab?.gapNoise);
  let gapInverted = Boolean(tab?.gapInverted);
  let gapCertified = false;
  if (bestObjective !== null && bestBound !== null) {
    const gapInfo = computeMipGap(bestObjective, bestBound, {
      isMin,
      absTol: absGapTol,
      relTol: gapTol,
      solverInstance
    });
    if (!hasDiscreteOrBinary && raw?.feasible) {
      absGap = gapInfo ? gapInfo.signedAbs : 0;
      gapNoise = Boolean(gapInfo?.noise);
      gapInverted = Boolean(gapInfo?.inverted);
      relGapDenom = gapInfo?.relGapDenom ?? Math.abs(bestObjective);
      denomSym = gapInfo?.denomSym ?? Math.abs(bestObjective);
      if (gapNoise) {
        absGap = 0;
        relGapFrac = 0;
        relGap = 0;
        relGapSymFrac = 0;
        relGapSym = 0;
        gapTrigger = 'exact';
        gapCertified = true;
      } else if (gapInverted) {
        relGapFrac = gapInfo.relativeGap;
        relGap = relGapFrac !== null ? relGapFrac * 100 : null;
        relGapSymFrac = gapInfo.relativeGapSym;
        relGapSym = relGapSymFrac !== null ? relGapSymFrac * 100 : null;
        gapTrigger = 'inverted';
        gapCertified = false;
      } else {
        absGap = 0;
        relGapFrac = 0;
        relGap = 0;
        relGapSymFrac = 0;
        relGapSym = 0;
        gapTrigger = 'exact';
        gapCertified = true;
      }
    } else if (gapInfo) {
      gapNoise = gapInfo.noise;
      gapInverted = gapInfo.inverted;
      gapCertified = gapInfo.certified;
      relGapDenom = gapInfo.relGapDenom ?? null;
      denomSym = gapInfo.denomSym ?? null;
      gapTrigger = gapInfo.gapTrigger ?? null;
      if (gapInverted) {
        // Never clamp a bound inversion to zero.
        absGap = (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap) && tab.absoluteGap < 0)
          ? tab.absoluteGap
          : gapInfo.signedAbs;
        relGapFrac = (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap) && tab.relativeGap < 0)
          ? tab.relativeGap
          : gapInfo.relativeGap;
        relGapSymFrac = (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym))
          ? tab.relativeGapSym
          : gapInfo.relativeGapSym;
      } else if (gapNoise) {
        absGap = 0;
        relGapFrac = 0;
        relGapSymFrac = 0;
      } else {
        // Prefer tableau's own gap fields when present.
        absGap = (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap))
          ? tab.absoluteGap
          : gapInfo.absGap;
        relGapFrac = (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap))
          ? tab.relativeGap
          : gapInfo.relativeGap;
        relGapSymFrac = (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym))
          ? tab.relativeGapSym
          : gapInfo.relativeGapSym;
      }
      relGap = relGapFrac !== null ? relGapFrac * 100 : null;
      relGapSym = relGapSymFrac !== null ? relGapSymFrac * 100 : null;
    }
  }

  let rootAbsGap = null;
  let rootRelGap = null;
  let rootRelGapSym = null;
  if (bestObjective !== null && rootLpBound !== null) {
    if (!hasDiscreteOrBinary && raw?.feasible) {
      rootAbsGap = 0;
      rootRelGap = 0;
      rootRelGapSym = 0;
    } else {
      const rootGapInfo = computeMipGap(bestObjective, rootLpBound, {
        isMin,
        absTol: absGapTol,
        relTol: gapTol,
        solverInstance
      });
      if (rootGapInfo) {
        if (rootGapInfo.inverted) {
          rootAbsGap = (typeof tab?.rootAbsoluteGap === 'number' && Number.isFinite(tab.rootAbsoluteGap) && tab.rootAbsoluteGap < 0)
            ? tab.rootAbsoluteGap
            : rootGapInfo.signedAbs;
          const rrFrac = (typeof tab?.rootRelativeGap === 'number' && Number.isFinite(tab.rootRelativeGap) && tab.rootRelativeGap < 0)
            ? tab.rootRelativeGap
            : rootGapInfo.relativeGap;
          rootRelGap = rrFrac !== null ? rrFrac * 100 : null;
          const rrsFrac = (typeof tab?.rootRelativeGapSym === 'number' && Number.isFinite(tab.rootRelativeGapSym))
            ? tab.rootRelativeGapSym
            : rootGapInfo.relativeGapSym;
          rootRelGapSym = rrsFrac !== null ? rrsFrac * 100 : null;
        } else if (rootGapInfo.noise) {
          rootAbsGap = 0;
          rootRelGap = 0;
          rootRelGapSym = 0;
        } else {
          rootAbsGap = (typeof tab?.rootAbsoluteGap === 'number' && Number.isFinite(tab.rootAbsoluteGap))
            ? tab.rootAbsoluteGap
            : rootGapInfo.absGap;
          const rrFrac = (typeof tab?.rootRelativeGap === 'number' && Number.isFinite(tab.rootRelativeGap))
            ? tab.rootRelativeGap
            : rootGapInfo.relativeGap;
          rootRelGap = rrFrac !== null ? rrFrac * 100 : null;
          const rrsFrac = (typeof tab?.rootRelativeGapSym === 'number' && Number.isFinite(tab.rootRelativeGapSym))
            ? tab.rootRelativeGapSym
            : rootGapInfo.relativeGapSym;
          rootRelGapSym = rrsFrac !== null ? rrsFrac * 100 : null;
        }
      }
    }
  }

  let bestBoundNote = null;
  if (!hasDiscreteOrBinary) {
    bestBoundNote = 'LP optimum';
  } else if (rawTermReason === 'ROOT_INTEGRAL') {
    bestBoundNote = 'Root LP relaxation (integral optimum)';
  } else if (rawTermReason === 'TREE_EXHAUSTED') {
    bestBoundNote = 'Global dual bound (tree exhausted)';
  } else if (rawTermReason === 'GAP_TOLERANCE_SATISFIED') {
    bestBoundNote = 'Global dual bound (active nodes)';
  } else if (rawTermReason === 'TIMEOUT' || rawTermReason === 'TIMEOUT_NO_INCUMBENT') {
    bestBoundNote = 'Active global dual bound at timeout';
  } else if (hasExplicitBestBound) {
    bestBoundNote = 'Global dual bound';
  } else if (bestBound !== null) {
    bestBoundNote = 'Root LP relaxation bound (legacy)';
  }

  const formatGapTermReason = (absG, relSymPct, trigger, aTol, rTol, openNodes) => {
    const absStr = typeof absG === 'number' && Number.isFinite(absG) ? absG.toExponential(3) : 'unavailable';
    const relSymStr = typeof relSymPct === 'number' && Number.isFinite(relSymPct) ? `${relSymPct.toFixed(4)}%` : 'unavailable';
    const rTolStr = `${(rTol * 100).toFixed(4)}%`;
    const openNote = typeof openNodes === 'number' ? `, ${openNodes} open node(s)` : '';
    if (trigger === 'exact') {
      return `Branch-and-Cut converged within MIP gap tolerance (exact zero gap${openNote})`;
    }
    if (trigger === 'both') {
      return `Branch-and-Cut converged within MIP gap tolerance (abs ${absStr} <= ${aTol} AND sym rel ${relSymStr} <= ${rTolStr}${openNote})`;
    }
    if (trigger === 'relative') {
      return `Branch-and-Cut converged within MIP gap tolerance via relative criterion (sym rel ${relSymStr} <= ${rTolStr}, abs ${absStr}${openNote})`;
    }
    if (trigger === 'absolute') {
      const relNote = rTol > 0 ? `; sym rel ${relSymStr} > ${rTolStr}` : '';
      return `Branch-and-Cut converged within MIP gap tolerance via absolute criterion (abs ${absStr} <= ${aTol}${relNote}${openNote})`;
    }
    return `Branch-and-Cut converged within MIP gap tolerance (abs ${absStr}, sym rel ${relSymStr}, abs tol ${aTol}, rel tol ${rTolStr}${openNote})`;
  };

  let finalStatus = 'SOLVER_ERROR';
  let certification = 'NO_FEASIBLE_SOLUTION';
  let isProvenOptimal = false;
  let terminationReason = 'Unknown termination';
  let isSuccess = false;
  let reportedTermReason = rawTermReason;
  let reportedOpenNodes = hasDiscreteOrBinary ? remainingOpenNodes : 0;

  if (phase === 'validation_error') {
    finalStatus = 'VALIDATION_ERROR';
    certification = 'NO_FEASIBLE_SOLUTION';
    terminationReason = 'Pre-solve validation failed';
  } else if (phase === 'solver_error') {
    finalStatus = 'SOLVER_ERROR';
    certification = 'NO_FEASIBLE_SOLUTION';
    terminationReason = errors[0] || 'Solver threw an execution error';
  } else if (!raw || typeof raw !== 'object') {
    finalStatus = 'SOLVER_ERROR';
    certification = 'NO_FEASIBLE_SOLUTION';
    terminationReason = 'Solver returned no response';
  } else if (raw.bounded === false || rawTermReason === 'UNBOUNDED') {
    finalStatus = 'UNBOUNDED';
    certification = 'NO_FEASIBLE_SOLUTION';
    terminationReason = 'Simplex Phase 2 detected an unbounded objective direction';
  } else if (rawTermReason === 'CYCLE_DETECTED') {
    finalStatus = 'CYCLE_DETECTED';
    certification = 'NO_FEASIBLE_SOLUTION';
    const msgs = sanitizeMessages(lm?.messages);
    terminationReason = msgs.length > 0
      ? `Cycle detected (${msgs.join('; ')})`
      : 'Simplex cycle guard terminated the solve';
  } else if (gapInverted) {
    finalStatus = 'NUMERICAL_FAILURE';
    certification = 'NO_FEASIBLE_SOLUTION';
    terminationReason = `Bound inversion detected (bestBound=${bestBound}, incumbent=${bestObjective})`;
    isSuccess = false;
  } else if (rawTermReason === 'NUMERICAL_INCONSISTENCY') {
    finalStatus = 'NUMERICAL_INCONSISTENCY';
    certification = 'FEASIBLE_UNPROVEN';
    terminationReason = 'Branch-and-Cut detected a dual/primal integrity violation and halted';
    isSuccess = Boolean(raw.feasible && (!hasDiscreteOrBinary || isIntegral));
  } else if (rawTermReason === 'NUMERICAL_INCOMPLETE') {
    finalStatus = 'NUMERICAL_INCOMPLETE';
    certification = 'FEASIBLE_UNPROVEN';
    terminationReason = lostBound !== null
      ? `Branch-and-Cut skipped cycled node(s); dual bound conservatively capped at ${lostBound}`
      : 'Branch-and-Cut encountered cycled node(s) and could not prove optimality';
    isSuccess = Boolean(raw.feasible && (!hasDiscreteOrBinary || isIntegral));
  } else if (!raw.feasible || rawTermReason === 'INFEASIBLE') {
    finalStatus = 'INFEASIBLE';
    certification = 'NO_FEASIBLE_SOLUTION';
    const msgs = sanitizeMessages(lm?.messages);
    terminationReason = msgs.length > 0
      ? `Infeasible (${msgs.join('; ')})`
      : 'Simplex / Branch-and-Cut proved no feasible solution exists';
  } else if (rawTermReason === 'TIMEOUT_NO_INCUMBENT' || (hasDiscreteOrBinary && !isIntegral)) {
    finalStatus = 'INCOMPLETE (NON-INTEGRAL TIMEOUT)';
    certification = 'NO_FEASIBLE_SOLUTION';
    terminationReason = 'Branch-and-Cut timed out before locating any integer-feasible solution (no meal plan generated)';
  } else if (rawTermReason === 'TIMEOUT') {
    finalStatus = 'FEASIBLE (TIMEOUT / NON-OPTIMAL)';
    certification = 'FEASIBLE_TIMEOUT';
    const openNote = remainingOpenNodes !== null ? `${remainingOpenNodes} open node(s)` : 'open nodes remain';
    const gapNote = relGapSym !== null ? `sym gap ${relGapSym.toFixed(4)}%` : (relGap !== null ? `gap ${relGap.toFixed(4)}%` : 'gap unavailable');
    terminationReason = `Branch-and-Cut hit ${timeoutMs} ms timeout with incumbent solution (${openNote}, ${gapNote})`;
    isSuccess = true;
  } else if (rawTermReason === 'ROOT_INTEGRAL') {
    finalStatus = 'PROVEN_OPTIMAL';
    certification = 'PROVEN_OPTIMAL';
    isProvenOptimal = true;
    terminationReason = 'Root LP relaxation was integral (proven globally optimal, 0.0000% gap)';
    isSuccess = true;
  } else if (rawTermReason === 'TREE_EXHAUSTED') {
    finalStatus = 'PROVEN_OPTIMAL';
    certification = 'PROVEN_OPTIMAL';
    isProvenOptimal = true;
    terminationReason = 'Branch-and-Cut exhausted search tree (proven globally optimal, 0.0000% gap)';
    isSuccess = true;
  } else if (rawTermReason === 'GAP_TOLERANCE_SATISFIED') {
    if (gapCertified) {
      finalStatus = 'OPTIMAL_WITHIN_TOLERANCE';
      certification = 'OPTIMAL_WITHIN_TOLERANCE';
      isProvenOptimal = false;
      terminationReason = formatGapTermReason(absGap, relGapSym, gapTrigger, absGapTol, gapTol, remainingOpenNodes);
    } else {
      finalStatus = 'FEASIBLE (SUBOPTIMAL)';
      certification = 'FEASIBLE_UNPROVEN';
      const gapNote = relGapSym !== null ? `sym ${relGapSym.toFixed(4)}%` : (relGap !== null ? `${relGap.toFixed(4)}%` : 'unavailable');
      terminationReason = `Branch-and-Cut stopped with unresolved gap (${gapNote} > ${(gapTol * 100).toFixed(4)}% rel / abs ${absGapTol})`;
    }
    isSuccess = true;
  } else if (rawTermReason === 'LP_OPTIMAL') {
    finalStatus = 'PROVEN_OPTIMAL';
    certification = 'PROVEN_OPTIMAL';
    isProvenOptimal = true;
    terminationReason = '2-Phase Simplex reached proven optimal basic feasible solution';
    isSuccess = true;
  } else if (hasDiscreteOrBinary && typeof timeoutMs === 'number' && timeoutMs > 0 && bcIters > 1 && solveMs !== null && solveMs >= timeoutMs) {
    finalStatus = 'FEASIBLE (TIMEOUT / NON-OPTIMAL)';
    certification = 'FEASIBLE_TIMEOUT';
    terminationReason = `Branch-and-Cut hit ${timeoutMs} ms timeout with incumbent solution`;
    isSuccess = true;
  } else if (hasDiscreteOrBinary) {
    if (gapCertified) {
      finalStatus = 'OPTIMAL_WITHIN_TOLERANCE';
      certification = 'OPTIMAL_WITHIN_TOLERANCE';
      isProvenOptimal = false;
      terminationReason = formatGapTermReason(absGap, relGapSym, gapTrigger, absGapTol, gapTol, remainingOpenNodes);
    } else {
      finalStatus = 'FEASIBLE (UNPROVEN OPTIMALITY)';
      certification = 'FEASIBLE_UNPROVEN';
      const gapNote = relGapSym !== null ? `sym ${relGapSym.toFixed(4)}%` : (relGap !== null ? `${relGap.toFixed(4)}%` : 'unavailable');
      terminationReason = `Integral solution returned without explicit optimality proof (gap ${gapNote})`;
    }
    isSuccess = true;
  } else {
    finalStatus = 'PROVEN_OPTIMAL';
    certification = 'PROVEN_OPTIMAL';
    isProvenOptimal = true;
    terminationReason = '2-Phase Simplex reached proven optimal basic feasible solution';
    isSuccess = true;
  }

  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const rawTel = tab?.telemetry && typeof tab.telemetry === 'object' ? tab.telemetry : null;
  const mirCutsEnabled = Boolean(specs?.milpDetails?.mirCutsEnabled);
  const cutsGenFallback = mirCutsEnabled ? null : 0;

  let reportedBestObjective = bestObjective;
  let reportedBestBound = bestBound;
  let reportedBestBoundNote = bestBoundNote;
  let reportedAbsTol = absGapTol;
  let reportedRelTol = gapTol;
  let reportedBcIters = hasDiscreteOrBinary ? bcIters : 0;
  let reportedSimplexLPSolves = typeof tab?.simplexIters === 'number' ? tab.simplexIters : null;
  let reportedSimplexPivots = numOrNull(rawTel?.simplexPivots);
  let reportedFeasibleIntegerSolutionsFound = numOrNull(rawTel?.feasibleIntegerSolutionsFound);
  let reportedIncumbentImprovements = numOrNull(rawTel?.incumbentImprovements);
  let reportedCutsGenerated = rawTel ? numOrNull(rawTel.cutsGenerated) : cutsGenFallback;
  let reportedCutsAccepted = rawTel ? numOrNull(rawTel.cutsAccepted) : cutsGenFallback;
  let reportedCutConstraintsApplied = numOrNull(rawTel?.cutConstraintsApplied);
  let reportedFirstIncumbentNode = hasDiscreteOrBinary ? firstIncumbentNode : null;
  let reportedFirstIncumbentMs = hasDiscreteOrBinary ? firstIncumbentMs : null;
  let reportedRootLpBound = rootLpBound;
  let reportedRootAbsGap = rootAbsGap;
  let reportedRootRelGap = rootRelGap;
  let reportedRootRelGapSym = rootRelGapSym;

  const twoStageLimitingStage = twoStageInfo?.enabled
    ? (overallClassification?.limitingStage ?? twoStageInfo.limitingStage ?? null)
    : null;
  const twoStageLargerGapStage = twoStageInfo?.enabled
    ? (() => {
        if (twoStageInfo.stage2?.skipped === true || !twoStageInfo.stage1 || !twoStageInfo.stage2) {
          return null;
        }
        if (overallClassification && 'largerGapStage' in overallClassification && overallClassification.largerGapStage !== undefined) {
          return overallClassification.largerGapStage;
        }
        if ('largerGapStage' in twoStageInfo && twoStageInfo.largerGapStage !== undefined) {
          return twoStageInfo.largerGapStage;
        }
        const g1 = twoStageInfo.stage1.relativeGap;
        const g2 = twoStageInfo.stage2.relativeGap;
        if (typeof g1 !== 'number' || !Number.isFinite(g1) || typeof g2 !== 'number' || !Number.isFinite(g2)) {
          return null;
        }
        if (Math.abs(g1 - g2) <= 1e-9) return 'tie';
        return g1 > g2 ? 'stage1' : 'stage2';
      })()
    : null;

  // Two-stage override: always report Stage 1 (primary nutrition objective) metrics as headline
  // bestObjective / dual bound / gap / node counters so Stage 2's preference/tiebreaker objective
  // and gap never mask Stage 1 — regardless of whether limitingStage is 'stage1', 'both', or 'stage2'.
  // Overall certification/status/terminationReason/limitingStage still honestly reflect the worse stage.
  if (twoStageInfo?.enabled && overallClassification && isSuccess) {
    certification = overallClassification.certification || certification;
    isProvenOptimal = Boolean(overallClassification.isProvenOptimal);
    reportedTermReason = overallClassification.terminationReason || reportedTermReason;
    if (twoStageInfo.stage1) {
      const s1 = twoStageInfo.stage1;
      const s1Tel = s1.telemetry && typeof s1.telemetry === 'object' ? s1.telemetry : null;
      reportedBestObjective = typeof s1.objective === 'number' && Number.isFinite(s1.objective) ? s1.objective : null;
      reportedBestBound = typeof s1.bestBound === 'number' && Number.isFinite(s1.bestBound) ? s1.bestBound : null;
      reportedBestBoundNote = 'Stage 1 dual bound';
      reportedAbsTol = typeof s1.absTolerance === 'number' && Number.isFinite(s1.absTolerance) ? s1.absTolerance : null;
      reportedRelTol = typeof s1.relTolerance === 'number' && Number.isFinite(s1.relTolerance) ? s1.relTolerance : null;
      reportedBcIters = typeof s1.branchAndCutIterations === 'number' ? s1.branchAndCutIterations : null;
      reportedSimplexLPSolves = numOrNull(s1.simplexLPSolves);
      reportedSimplexPivots = numOrNull(s1Tel?.simplexPivots);
      reportedFeasibleIntegerSolutionsFound = numOrNull(s1Tel?.feasibleIntegerSolutionsFound);
      reportedIncumbentImprovements = numOrNull(s1Tel?.incumbentImprovements);
      reportedCutsGenerated = s1Tel ? numOrNull(s1Tel.cutsGenerated) : cutsGenFallback;
      reportedCutsAccepted = s1Tel ? numOrNull(s1Tel.cutsAccepted) : cutsGenFallback;
      reportedCutConstraintsApplied = numOrNull(s1Tel?.cutConstraintsApplied);
      reportedFirstIncumbentNode = null;
      reportedFirstIncumbentMs = null;
      reportedRootLpBound = null;
      reportedRootAbsGap = null;
      reportedRootRelGap = null;
      reportedRootRelGapSym = null;
      absGap = typeof s1.absoluteGap === 'number' && Number.isFinite(s1.absoluteGap) ? s1.absoluteGap : null;
      relGap = typeof s1.relativeGap === 'number' && Number.isFinite(s1.relativeGap) ? s1.relativeGap : null;
      relGapSym = typeof s1.relativeGapSym === 'number' && Number.isFinite(s1.relativeGapSym) ? s1.relativeGapSym : null;
      relGapDenom = typeof s1.relGapDenom === 'number' && Number.isFinite(s1.relGapDenom) ? s1.relGapDenom : null;
      denomSym = typeof s1.denomSym === 'number' && Number.isFinite(s1.denomSym) ? s1.denomSym : null;
      gapTrigger = s1.gapTrigger ?? null;
      reportedOpenNodes = typeof s1.remainingOpenNodes === 'number' && Number.isFinite(s1.remainingOpenNodes) ? s1.remainingOpenNodes : null;
    }
    if (twoStageLimitingStage === 'stage1' && twoStageInfo.stage1) {
      const s1 = twoStageInfo.stage1;
      finalStatus = certification === 'FEASIBLE_TIMEOUT'
        ? 'FEASIBLE (TIMEOUT / NON-OPTIMAL)'
        : (certification === 'FEASIBLE_UNPROVEN'
          ? 'FEASIBLE (UNPROVEN OPTIMALITY)'
          : overallClassification.solverStatus || finalStatus);
      terminationReason = `Two-stage limited by Stage 1 (${s1.solverStatus}: ${s1.terminationReason}${typeof s1.remainingOpenNodes === 'number' ? `, ${s1.remainingOpenNodes} open node(s)` : ''})`;
    } else if (twoStageInfo.stage2?.fellBackToStage1 && certification === 'FEASIBLE_TIMEOUT') {
      finalStatus = 'FEASIBLE (TIMEOUT / NON-OPTIMAL)';
      terminationReason = `Two-stage fell back to Stage 1 because Stage 2 timed out (${twoStageInfo.stage2.terminationReason || 'TIMEOUT'})`;
    } else if (twoStageLimitingStage === 'stage2' && twoStageInfo.stage2 && !twoStageInfo.stage2.skipped) {
      const s2 = twoStageInfo.stage2;
      finalStatus = certification === 'FEASIBLE_TIMEOUT'
        ? 'FEASIBLE (TIMEOUT / NON-OPTIMAL)'
        : (certification === 'FEASIBLE_UNPROVEN'
          ? 'FEASIBLE (UNPROVEN OPTIMALITY)'
          : overallClassification.solverStatus || finalStatus);
      terminationReason = `Two-stage limited by Stage 2 (${s2.solverStatus || s2.certification}: ${s2.terminationReason || 'UNPROVEN'}${typeof s2.remainingOpenNodes === 'number' ? `, ${s2.remainingOpenNodes} open node(s)` : ''})`;
    } else if (certification === 'PROVEN_OPTIMAL') {
      finalStatus = 'PROVEN_OPTIMAL';
      terminationReason = 'Both Stage 1 and Stage 2 proven globally optimal';
    } else if (certification === 'OPTIMAL_WITHIN_TOLERANCE') {
      finalStatus = 'OPTIMAL_WITHIN_TOLERANCE';
      const s1Tag = twoStageInfo.stage1 ? `S1=${twoStageInfo.stage1.certification}` : '';
      const s2Tag = twoStageInfo.stage2 && !twoStageInfo.stage2.skipped ? `S2=${twoStageInfo.stage2.certification}` : '';
      terminationReason = `Two-stage optimal within tolerance (${[s1Tag, s2Tag].filter(Boolean).join(', ')})`;
    }
  }

  const performance = {
    modelBuildMs: typeof timings.modelBuildMs === 'number' ? timings.modelBuildMs : null,
    presolveMs: null, // javascript-lp-solver has no separate presolve stage
    optimizationMs: solveMs,
    extractionMs: typeof timings.extractMs === 'number' ? timings.extractMs : null,
    totalSolveMs: typeof timings.totalMs === 'number' ? timings.totalMs : null,
    simplexLPSolves: reportedSimplexLPSolves,
    simplexPivots: reportedSimplexPivots,
    branchAndBoundNodes: reportedBcIters,
    remainingOpenNodes: reportedOpenNodes,
    firstIncumbentNode: reportedFirstIncumbentNode,
    firstIncumbentMs: reportedFirstIncumbentMs,
    searchStrategy,
    cutsGenerated: reportedCutsGenerated,
    cutsAccepted: reportedCutsAccepted,
    cutConstraintsApplied: reportedCutConstraintsApplied,
    feasibleIntegerSolutionsFound: reportedFeasibleIntegerSolutionsFound,
    incumbentImprovements: reportedIncumbentImprovements,
    incumbentSolutions: reportedIncumbentImprovements,
    bestObjective: reportedBestObjective,
    bestBound: reportedBestBound,
    lostBound,
    bestBoundNote: reportedBestBoundNote,
    rootLpBound: reportedRootLpBound,
    rootAbsoluteGap: reportedRootAbsGap,
    rootRelativeGap: reportedRootRelGap,
    rootRelativeGapSym: reportedRootRelGapSym,
    absoluteGap: absGap,
    relativeGap: relGap,
    relativeGapSym: relGapSym,
    relGapDenom,
    denomSym,
    gapTrigger,
    absTolerance: reportedAbsTol,
    relTolerance: reportedRelTol,
    noise: gapNoise,
    gapInverted,
    solverTerminationReason: reportedTermReason,
    finalStatus,
    certification,
    isProvenOptimal,
    limitingStage: twoStageLimitingStage,
    largerGapStage: twoStageLargerGapStage,
    twoStage: twoStageInfo || null,
    isIntegral
  };

  const solution = isSuccess && result
    ? computeNutritionalSolutionDiagnostics(result, built, raw, s)
    : null;

  const constraintViolations = isSuccess
    ? inspectModelConstraintViolations(built, raw, Math.max(1e-5, (specs?.numericalPrecision || 1e-8) * 100))
    : [];

  const infeasibleDims = !isSuccess ? detectInfeasibleDimensions(s.targets || {}, s.customFoods || []) : [];
  const infeasibilityDiagnostics = [];
  if (Array.isArray(errors) && errors.length > 0) {
    infeasibilityDiagnostics.push(...errors);
  }
  if (infeasibleDims.length > 0) {
    infeasibleDims.forEach(d => {
      infeasibilityDiagnostics.push(`Custom foods already exceed ${d.macro} target (${d.consumed.toFixed(1)} > ${d.target})`);
    });
  }

  const numericalWarnings = [];
  const lmMessages = sanitizeMessages(lm?.messages);
  if (lmMessages.length > 0) {
    numericalWarnings.push(...lmMessages);
  }
  if (hasDiscreteOrBinary && !isIntegral && raw?.feasible) {
    numericalWarnings.push('Tableau did not reach integrality despite LP feasibility flag.');
  }
  if (typeof timeoutMs === 'number' && timeoutMs > 0 && solveMs !== null && solveMs >= timeoutMs * 0.8) {
    numericalWarnings.push(`Solve time (${solveMs.toFixed(1)} ms) approached or exceeded timeout (${timeoutMs} ms).`);
  }
  if (constraintViolations.length > 0) {
    numericalWarnings.push(`${constraintViolations.length} constraint residual(s) exceeded 1e-5 tolerance.`);
  }
  if (raw && typeof raw.e_macroKcal === 'number' && raw.e_macroKcal > 1.0) {
    numericalWarnings.push(`Atwater macro-calorie discrepancy e_macroKcal = ${raw.e_macroKcal.toFixed(1)} kcal.`);
  }
  if (result?.approximate) {
    numericalWarnings.push('Result flagged approximate (>50 kcal or >5% macro deviation).');
  }
  if (Array.isArray(result?.omittedItems) && result.omittedItems.length > 0) {
    numericalWarnings.push(`${result.omittedItems.length} raw solver allocation(s) omitted during extraction: ${result.omittedItems.map(o => `${o.name} (${o.quantity.toFixed(4)} ${o.unit}: ${o.reason})`).join(', ')}.`);
  }

  const fp = generateStateFingerprint(s);
  const debug = {
    initializationMessages: [
      solverInstance ? 'javascript-lp-solver runtime initialized' : 'Solver runtime unavailable',
      ...lmMessages
    ],
    modelConstructionLog: built
      ? `Constructed ${dimensions.totalConstraints} logical constraints (${dimensions.equalityConstraints} eq, ${dimensions.inequalityConstraints} ineq), ${dimensions.totalVariables} variables (${dimensions.continuousVariables} cont, ${dimensions.integerVariables} int, ${dimensions.binaryVariables} bin), ${dimensions.logicalNNZ} NNZ`
      : 'Model construction skipped due to validation errors.',
    presolveOutput: 'Not applicable (javascript-lp-solver executes 2-Phase Simplex directly without a presolve stage).',
    optimizationLog: [
      `State Fingerprint: ${fp}`,
      `Algorithm: ${specs.algorithm}`,
      dimensions?.tableauMatrixDimensions ? `Tableau Matrix: ${dimensions.tableauMatrixDimensions} (${dimensions.tableauVars} internal vars, density=${(dimensions.tableauDensity * 100).toFixed(2)}%)` : null,
      solveMs !== null ? `Optimization Time: ${solveMs.toFixed(2)} ms` : null,
      performance.simplexLPSolves !== null ? `Simplex LP Solves: ${performance.simplexLPSolves}` : null,
      hasDiscreteOrBinary && bcIters !== null ? `Branch-and-Cut Nodes: ${bcIters}` : null,
      reportedBestObjective !== null ? `Objective: ${reportedBestObjective.toFixed(6)}` : null
    ].filter(Boolean),
    infeasibilityDiagnostics,
    constraintViolations,
    numericalWarnings,
    terminationReason,
    errorMessages: Array.isArray(errors) ? errors.map(String) : []
  };

  return {
    solveSeq: ++telemetryStore.solveSeq,
    timestamp: new Date().toISOString(),
    source: 'live_solve',
    isSuccess,
    specs,
    dimensions,
    config,
    performance,
    solution,
    debug
  };
}

export function recordSolveCompleted(telemetry) {
  telemetryStore.isSolving = false;
  telemetryStore.inProgressStartedAt = null;
  telemetryStore.latestAttempt = telemetry;
  if (telemetry?.isSuccess) {
    telemetryStore.lastSuccessfulSolve = telemetry;
    telemetryStore.lastFailedSolve = null;
  } else {
    telemetryStore.lastFailedSolve = telemetry;
  }
  return telemetry;
}

/**
 * Returns the snapshot for Stats for Nerds:
 * - Includes live solving state
 * - Includes latest attempt & preserved lastSuccessfulSolve when latest attempt failed
 * - Falls back gracefully to session-loaded state.result diagnostics if no live solve ran yet
 */
export function getStatsForNerdsSnapshot(customState = state) {
  const s = customState || state;

  if (telemetryStore.latestAttempt) {
    const latest = telemetryStore.latestAttempt;
    const preserved = !latest.isSuccess ? telemetryStore.lastSuccessfulSolve : null;
    return {
      hasSolveData: true,
      isSolving: telemetryStore.isSolving,
      inProgressStartedAt: telemetryStore.inProgressStartedAt,
      latestAttempt: latest,
      displaySolve: latest.isSuccess ? latest : preserved,
      preservedPreviousSolve: preserved,
      latestFailed: !latest.isSuccess
    };
  }

  // Fallback when app loaded an existing persisted result without running SOLVE in this session
  if (s.result && typeof s.result === 'object') {
    const { config } = extractModelSpecsAndDimensions(null, null, null, s);
    const solution = computeNutritionalSolutionDiagnostics(s.result, null, null, s);
    return {
      hasSolveData: true,
      isSolving: telemetryStore.isSolving,
      inProgressStartedAt: telemetryStore.inProgressStartedAt,
      latestAttempt: null,
      preservedPreviousSolve: null,
      latestFailed: false,
      displaySolve: {
        solveSeq: null,
        timestamp: null,
        source: 'persisted_session',
        isSuccess: true,
        specs: {
          libraryName: 'javascript-lp-solver',
          libraryVersion: null,
          algorithm: 'Loaded from saved session (runtime metrics unavailable until next SOLVE)',
          milpDetails: null,
          numericalPrecision: null,
          precisionSource: 'unavailable_until_solve',
          feasibilityTolerance: null,
          integralityTolerance: null,
          optimalityMipGapTolerance: PRECISION.SOLVER_MIP_GAP_TOLERANCE,
          configuredTimeoutMs: PRECISION.SOLVER_TIMEOUT_MS,
          threadConfig: 'Single-threaded (JavaScript main thread)'
        },
        dimensions: null,
        config,
        performance: {
          modelBuildMs: null,
          presolveMs: null,
          optimizationMs: null,
          extractionMs: null,
          totalSolveMs: null,
          simplexLPSolves: null,
          simplexPivots: null,
          branchAndBoundNodes: null,
          remainingOpenNodes: null,
          firstIncumbentNode: null,
          firstIncumbentMs: null,
          searchStrategy: null,
          cutsGenerated: null,
          cutsAccepted: null,
          cutConstraintsApplied: null,
          feasibleIntegerSolutionsFound: null,
          incumbentImprovements: null,
          incumbentSolutions: null,
          bestObjective: typeof s.result.objective === 'number' ? s.result.objective : null,
          bestBound: null,
          lostBound: null,
          bestBoundNote: null,
          rootLpBound: null,
          rootAbsoluteGap: null,
          rootRelativeGap: null,
          rootRelativeGapSym: null,
          absoluteGap: null,
          relativeGap: null,
          relativeGapSym: null,
          noise: false,
          gapInverted: false,
          solverTerminationReason: null,
          finalStatus: 'RESTORED_SESSION',
          isIntegral: null
        },
        solution,
        debug: {
          initializationMessages: ['Result restored from localStorage; run SOLVE to capture live tableau & runtime metrics.'],
          modelConstructionLog: 'Unavailable (not executed in current browser session).',
          presolveOutput: 'Not applicable.',
          optimizationLog: [`State Fingerprint: ${generateStateFingerprint(s)}`],
          infeasibilityDiagnostics: [],
          constraintViolations: [],
          numericalWarnings: [],
          terminationReason: 'Restored persisted result',
          errorMessages: []
        }
      }
    };
  }

  return {
    hasSolveData: false,
    isSolving: telemetryStore.isSolving,
    inProgressStartedAt: telemetryStore.inProgressStartedAt,
    latestAttempt: null,
    displaySolve: null,
    preservedPreviousSolve: null,
    latestFailed: false
  };
}
