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
export function extractModelSpecsAndDimensions(built, solverInstance, raw, customState = state) {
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

    const hasDiscreteOrBinary = (binaryVariables + integerVariables) > 0;
    const useMIRCuts = lm ? Boolean(lm.useMIRCuts) : Boolean(model.options?.useMIRCuts);
    const checkForCycles = lm ? Boolean(lm.checkForCycles) : (model.options?.exitOnCycles !== false);

    dimensions = {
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
      objectiveTerms,
      logicalNNZ,
      logicalMatrixDimensions: `${totalConstraints} × ${totalVariables}`,
      logicalDensity,
      tableauRows,
      tableauCols,
      tableauVars,
      tableauMatrixDimensions: (tableauRows !== null && tableauCols !== null) ? `${tableauRows} × ${tableauCols}` : null,
      tableauNNZ,
      tableauDensity,
      expandedConstraints: typeof lm?.nConstraints === 'number' ? lm.nConstraints : null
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
      feasibilityTolerance: typeof tab?.precision === 'number' ? tab.precision : 1e-8,
      integralityTolerance: typeof tab?.precision === 'number' ? tab.precision : 1e-8,
      optimalityMipGapTolerance: typeof lm?.tolerance === 'number'
        ? lm.tolerance
        : (model.options?.tolerance ?? PRECISION.SOLVER_MIP_GAP_TOLERANCE),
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
      feasibilityTolerance: 1e-8,
      integralityTolerance: 1e-8,
      optimalityMipGapTolerance: PRECISION.SOLVER_MIP_GAP_TOLERANCE,
      configuredTimeoutMs: 300,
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
      mealAllocation: weights.mealAllocation ?? 0.2,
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
    customFoodsCount: Array.isArray(s.customFoods) ? s.customFoods.length : 0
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

      meals.forEach((_, j) => {
        const val = typeof raw[`x_${i}_${j}`] === 'number' ? raw[`x_${i}_${j}`] : 0;
        const isFixed = Boolean(built?.model?.constraints?.[`fix_${i}_${j}`]);
        if (isFixed && val > 1e-6) {
          const lockedText = ing.quantityMode === 'discrete'
            ? formatServingLabel(val, 2)
            : `${(val * (ing.servingSize || 100)).toFixed(1)} ${ing.unit}`;
          bindingConstraints.push(`${ing.name} (${meals[j]?.name || `Meal ${j + 1}`}): locked at ${lockedText}`);
        } else if (!isFixed) {
          dailyUnrecorded += val;
          if (val > 1e-6 && Math.abs(val - maxS) <= 1e-3) {
            bindingConstraints.push(`${ing.name} (${meals[j]?.name || `Meal ${j + 1}`}): at maxServings (${maxS})`);
          }
          if (minS > 0 && val > 1e-6 && Math.abs(val - minS) <= 1e-3) {
            bindingConstraints.push(`${ing.name} (${meals[j]?.name || `Meal ${j + 1}`}): at minServings (${minS})`);
          }
        }
      });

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
  customState = state
} = {}) {
  const s = customState || state;
  const lm = solverInstance?.lastSolvedModel || null;
  const tab = lm?.tableau || null;
  const { dimensions, specs, config } = extractModelSpecsAndDimensions(built, solverInstance, raw, s);

  const hasDiscreteOrBinary = Boolean(
    dimensions && (dimensions.binaryVariables + dimensions.integerVariables) > 0
  );
  const timeoutMs = specs?.configuredTimeoutMs;
  const solveMs = typeof timings.solveMs === 'number' ? timings.solveMs : null;
  const bcIters = typeof tab?.branchAndCutIterations === 'number' ? tab.branchAndCutIterations : null;
  const isIntegral = (tab && typeof tab.isIntegral === 'function')
    ? Boolean(tab.isIntegral())
    : (raw?.isIntegral !== undefined ? Boolean(raw.isIntegral) : true);

  let finalStatus = 'SOLVER_ERROR';
  let terminationReason = 'Unknown termination';
  let isSuccess = false;

  if (phase === 'validation_error') {
    finalStatus = 'VALIDATION_ERROR';
    terminationReason = 'Pre-solve validation failed';
  } else if (phase === 'solver_error') {
    finalStatus = 'SOLVER_ERROR';
    terminationReason = errors[0] || 'Solver threw an execution error';
  } else if (!raw || typeof raw !== 'object') {
    finalStatus = 'SOLVER_ERROR';
    terminationReason = 'Solver returned no response';
  } else if (raw.bounded === false) {
    finalStatus = 'UNBOUNDED';
    terminationReason = 'Simplex Phase 2 detected an unbounded objective direction';
  } else if (!raw.feasible) {
    finalStatus = 'INFEASIBLE';
    const msgs = sanitizeMessages(lm?.messages);
    terminationReason = msgs.length > 0
      ? `Infeasible (${msgs.join('; ')})`
      : 'Simplex / Branch-and-Cut proved no feasible solution exists';
  } else if (hasDiscreteOrBinary && !isIntegral) {
    finalStatus = 'INCOMPLETE (NON-INTEGRAL TIMEOUT)';
    terminationReason = 'Branch-and-Cut terminated before locating any integer-feasible solution';
  } else if (hasDiscreteOrBinary && typeof timeoutMs === 'number' && timeoutMs > 0 && bcIters > 1 && solveMs !== null && solveMs >= timeoutMs) {
    finalStatus = 'FEASIBLE (TIMEOUT / NON-OPTIMAL)';
    terminationReason = `Branch-and-Cut hit ${timeoutMs} ms timeout with incumbent solution`;
    isSuccess = true;
  } else {
    finalStatus = 'OPTIMAL';
    terminationReason = hasDiscreteOrBinary
      ? 'Branch-and-Cut converged within configured MIP gap tolerance'
      : '2-Phase Simplex reached optimal basic feasible solution';
    isSuccess = true;
  }

  const bestObjective = (raw?.feasible && typeof raw.result === 'number' && Number.isFinite(raw.result))
    ? raw.result
    : null;
  const bestBound = (raw?.feasible && typeof tab?.bestPossibleEval === 'number' && Number.isFinite(tab.bestPossibleEval))
    ? tab.bestPossibleEval
    : null;

  let absGap = null;
  let relGap = null;
  if (raw?.feasible && bestObjective !== null && bestBound !== null) {
    if (!hasDiscreteOrBinary) {
      absGap = 0;
      relGap = 0;
    } else {
      const isMin = lm ? Boolean(lm.isMinimization) : true;
      absGap = isMin ? Math.max(0, bestObjective - bestBound) : Math.max(0, bestBound - bestObjective);
      relGap = Math.abs(bestObjective) > 1e-12
        ? (absGap / Math.abs(bestObjective)) * 100
        : (absGap <= 1e-12 ? 0 : null);
    }
  }

  const performance = {
    modelBuildMs: typeof timings.modelBuildMs === 'number' ? timings.modelBuildMs : null,
    presolveMs: null, // javascript-lp-solver has no separate presolve stage
    optimizationMs: solveMs,
    extractionMs: typeof timings.extractMs === 'number' ? timings.extractMs : null,
    totalSolveMs: typeof timings.totalMs === 'number' ? timings.totalMs : null,
    simplexLPSolves: typeof tab?.simplexIters === 'number' ? tab.simplexIters : null,
    simplexPivots: null, // Individual pivot counts not exposed by vendor solver
    branchAndBoundNodes: hasDiscreteOrBinary ? bcIters : 0,
    cutsGenerated: specs?.milpDetails?.mirCutsEnabled ? null : 0,
    incumbentSolutions: null, // Not exposed by vendor branchAndCut
    bestObjective,
    bestBound,
    bestBoundNote: hasDiscreteOrBinary ? 'Root LP relaxation bound (bestPossibleEval)' : 'LP optimum',
    absoluteGap: absGap,
    relativeGap: relGap,
    finalStatus,
    isIntegral
  };

  const solution = isSuccess && result
    ? computeNutritionalSolutionDiagnostics(result, built, raw, s)
    : null;

  const constraintViolations = isSuccess
    ? inspectModelConstraintViolations(built, raw, Math.max(1e-5, (specs?.feasibilityTolerance || 1e-8) * 100))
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
      bestObjective !== null ? `Objective: ${bestObjective.toFixed(6)}` : null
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
          configuredTimeoutMs: 300,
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
          cutsGenerated: null,
          incumbentSolutions: null,
          bestObjective: typeof s.result.objective === 'number' ? s.result.objective : null,
          bestBound: null,
          bestBoundNote: null,
          absoluteGap: null,
          relativeGap: null,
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
