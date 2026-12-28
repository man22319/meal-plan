// ══════════════════════════════════════════
// MAXIMUM SINGLE-INGREDIENT CONSUMPTION (MSC)
// ══════════════════════════════════════════
// Seven-dimension nutritional optimization, minimum-error refinement at fixed
// maximum consumption, tradeoff diagnostics, and full constraint transparency.
//
// Stage A: Maximize feasible ingredient consumption subject to availability,
//          serving bounds, hard constraints, and 7D total error <= threshold.
// Stage B: Minimize aggregate 7D unfavorable percentage error while strictly
//          fixing consumption at the Stage A verified maximum quantity q*.
// Stage C: Compute tradeoff diagnostics (baseline q=0, interior samples, q*,
//          limiting reason, per-nutrient breakdown, and certification status).

import {
  state,
  findIngredientById,
  DEFAULT_MAX_TOTAL_ERROR,
  canonicalJsonStringify
} from './state.js';
import {
  buildDietMilpModel,
  executeMilpSolve,
  extractResults,
  computeMinHardServings,
  getActualRecord,
  getEatenItemRecord,
  solveModel,
  CERTIFICATION_STATUS
} from './solver.js';
import { toSinglePlan } from './singlePlan.js';
import { resolveMealItemLock } from './consumptionLock.js';
import {
  resolveIngredientMeasurement,
  validateIngredientMacros,
  parseRange
} from './customFoods.js';
import {
  PRIMARY_MACROS,
  ADDITIONAL_NUTRIENTS,
  ALL_NUTRIENTS,
  NUTRIENT_META,
  TARGET_MODES,
  parseOptionalNutrient,
  resolveTargetMode,
  normalizeTargetConfig
} from './nutrients.js';
import { convertQuantity } from './units.js';
import { Validation } from './validation.js';
import { PRECISION } from './precision.js';
import { formatQuantity, formatPercent } from './formatters.js';

const AVAILABILITY_CAPS = {
  low: 3.0,
  limited: 2.0
};
const ERROR_TOLERANCE_EPS = 1e-7;
const CONTRIBUTOR_MIN_PCT = 0.005;
const ZERO_TARGET_EPS = 1e-6;
const TRADEOFF_TIE_EPS = 1e-4;

export const MSC_THRESHOLD_SCALE_NOTE =
  'Aggregate error sums unfavorable percentage deviations (w_i = 1, s_i = configured target/boundary) across all configured, evaluable dimensions among calories, protein, carbs, fat, fiber, sodium, and potassium. Directional bounds (min/max/range) contribute 0% when satisfied. For diets with only primary macros configured, the scale is identical to the prior 4-macro metric; when fiber, sodium, or potassium targets are configured and violated, existing maxTotalError thresholds become stricter.';

export const PREDICTION_STATUS = Object.freeze({
  OPTIMAL: 'OPTIMAL',
  FEASIBLE: 'FEASIBLE',
  INFEASIBLE: 'INFEASIBLE',
  TIMEOUT: 'TIMEOUT',
  NUMERICAL_FAILURE: 'NUMERICAL_FAILURE',
  INVALID_INPUT: 'INVALID_INPUT'
});

export const PREDICTION_STATUS_LABELS = Object.freeze({
  [PREDICTION_STATUS.OPTIMAL]: 'Optimal',
  [PREDICTION_STATUS.FEASIBLE]: 'Feasible (optimality not proven)',
  [PREDICTION_STATUS.INFEASIBLE]: 'Infeasible',
  [PREDICTION_STATUS.TIMEOUT]: 'Timeout',
  [PREDICTION_STATUS.NUMERICAL_FAILURE]: 'Numerical failure',
  [PREDICTION_STATUS.INVALID_INPUT]: 'Invalid input'
});

export const BOUNDARY_CERTIFICATION = Object.freeze({
  EXACT_UPPER_BOUND: 'EXACT_UPPER_BOUND',
  EXACT_DISCRETE_SCAN: 'EXACT_DISCRETE_SCAN',
  GRID_REFINED: 'GRID_REFINED',
  SEARCH_INCOMPLETE: 'SEARCH_INCOMPLETE',
  INFEASIBLE: 'INFEASIBLE'
});

export const BOUNDARY_CERTIFICATION_LABELS = Object.freeze({
  [BOUNDARY_CERTIFICATION.EXACT_UPPER_BOUND]: 'Exact (upper bound verified)',
  [BOUNDARY_CERTIFICATION.EXACT_DISCRETE_SCAN]: 'Exact (complete discrete scan)',
  [BOUNDARY_CERTIFICATION.GRID_REFINED]: 'Approximate (grid-refined)',
  [BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE]: 'Incomplete search',
  [BOUNDARY_CERTIFICATION.INFEASIBLE]: 'Infeasible'
});

const DEFAULT_CONTINUOUS_GRID_POINTS = 16;

const MSC_CACHE_MAX_ENTRIES = 120;
const mscSolveCache = new Map();
let mscCacheHits = 0;
let mscCacheMisses = 0;

function deepCloneJsonSafe(val) {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(deepCloneJsonSafe);
  const out = {};
  for (const k of Object.keys(val)) {
    const v = val[k];
    if (typeof v !== 'function' && typeof v !== 'undefined') {
      out[k] = deepCloneJsonSafe(v);
    }
  }
  return out;
}

/**
 * Produces an isolated deep clone of all solver-relevant state fields so
 * MSC evaluations never mutate live consumption, history, or saved results.
 */
export function cloneStateForSolver(sourceState = state) {
  const s = sourceState || state;
  const cloned = {
    targets: deepCloneJsonSafe(s.targets || {}),
    targetModes: deepCloneJsonSafe(s.targetModes || {}),
    meals: deepCloneJsonSafe(Array.isArray(s.meals) ? s.meals : []),
    ingredients: deepCloneJsonSafe(Array.isArray(s.ingredients) ? s.ingredients : []),
    mealConstraints: deepCloneJsonSafe(s.mealConstraints || {}),
    weights: deepCloneJsonSafe(s.weights || {}),
    penalties: deepCloneJsonSafe(s.penalties || {}),
    actuals: deepCloneJsonSafe(s.actuals || {}),
    eatenItems: deepCloneJsonSafe(s.eatenItems || {}),
    customFoods: deepCloneJsonSafe(Array.isArray(s.customFoods) ? s.customFoods : []),
    maxTotalError: s.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR
  };
  if (s.micronutrientOptimization !== undefined) {
    cloned.micronutrientOptimization = deepCloneJsonSafe(s.micronutrientOptimization);
  }
  if (s.nutrientBands !== undefined) {
    cloned.nutrientBands = deepCloneJsonSafe(s.nutrientBands);
  }
  if (s.microObjectives !== undefined) {
    cloned.microObjectives = deepCloneJsonSafe(s.microObjectives);
  }
  if (s.solverTimeoutMs !== undefined) {
    cloned.solverTimeoutMs = s.solverTimeoutMs;
  }
  if (s.tolerance !== undefined) {
    cloned.tolerance = s.tolerance;
  }
  return cloned;
}

/**
 * Builds a complete, collision-free canonical signature covering every input
 * that can affect the production solver's optimization result.
 */
export function computeMscStateSignature(customState = state, extra = {}) {
  const s = customState || state;
  const payload = {
    targets: s.targets || {},
    targetModes: s.targetModes || {},
    meals: (Array.isArray(s.meals) ? s.meals : []).map(m => ({
      id: m?.id ?? null,
      name: m?.name ?? null,
      pct: m?.pct ?? null
    })),
    ingredients: (Array.isArray(s.ingredients) ? s.ingredients : []).map(i => ({
      id: i?.id ?? null,
      foodDefinitionId: i?.foodDefinitionId ?? null,
      legacyId: i?.legacyId ?? null,
      name: i?.name ?? null,
      servingSize: i?.servingSize ?? null,
      unit: i?.unit ?? null,
      calories: i?.calories ?? null,
      protein: i?.protein ?? null,
      carbs: i?.carbs ?? null,
      fiber: i?.fiber ?? null,
      fat: i?.fat ?? null,
      sodium: i?.sodium ?? null,
      potassium: i?.potassium ?? null,
      minServings: i?.minServings ?? null,
      maxServings: i?.maxServings ?? null,
      preferredServings: i?.preferredServings ?? null,
      quantityMode: i?.quantityMode ?? null,
      allowFractionalServings: i?.allowFractionalServings ?? null,
      availability: i?.availability ?? null,
      preference: i?.preference ?? null,
      density: i?.density ?? null,
      confidence: i?.confidence ?? null,
      ranges: i?.ranges ?? null
    })).sort((a, b) => String(a.id || a.name || '').localeCompare(String(b.id || b.name || ''))),
    mealConstraints: s.mealConstraints || {},
    weights: s.weights || {},
    penalties: s.penalties || {},
    actuals: s.actuals || {},
    eatenItems: s.eatenItems || {},
    customFoods: (Array.isArray(s.customFoods) ? s.customFoods : []).map(cf => ({
      id: cf?.id ?? null,
      name: cf?.name ?? null,
      amount: cf?.amount ?? null,
      amountLogged: cf?.amountLogged ?? null,
      amountEaten: typeof cf?.amountEaten === 'number' ? cf.amountEaten : 0,
      eatenQuantity: cf?.eatenQuantity ?? null,
      isCompleted: Boolean(cf?.isCompleted),
      unit: cf?.unit ?? null,
      calories: cf?.calories ?? null,
      protein: cf?.protein ?? null,
      carbs: cf?.carbs ?? null,
      fiber: cf?.fiber ?? null,
      fat: cf?.fat ?? null,
      sodium: cf?.sodium ?? null,
      potassium: cf?.potassium ?? null,
      confidence: cf?.confidence ?? null,
      ranges: cf?.ranges ?? null,
      meal: cf?.meal ?? null,
      foodDefId: cf?.foodDefId || cf?.foodDefinitionId || null
    })),
    micronutrientOptimization: s.micronutrientOptimization ?? null,
    nutrientBands: s.nutrientBands ?? null,
    microObjectives: s.microObjectives ?? null,
    solverTimeoutMs: s.solverTimeoutMs ?? null,
    tolerance: s.tolerance ?? null,
    extra
  };
  return canonicalJsonStringify(payload);
}

function getCachedSolve(key) {
  if (!mscSolveCache.has(key)) {
    mscCacheMisses++;
    return null;
  }
  const value = mscSolveCache.get(key);
  // Refresh LRU ordering
  mscSolveCache.delete(key);
  mscSolveCache.set(key, value);
  mscCacheHits++;
  return value;
}

function setCachedSolve(key, value) {
  if (mscSolveCache.has(key)) {
    mscSolveCache.delete(key);
  } else if (mscSolveCache.size >= MSC_CACHE_MAX_ENTRIES) {
    const oldestKey = mscSolveCache.keys().next().value;
    if (oldestKey !== undefined) mscSolveCache.delete(oldestKey);
  }
  mscSolveCache.set(key, value);
}

export function clearMscPredictionCache() {
  mscSolveCache.clear();
  mscCacheHits = 0;
  mscCacheMisses = 0;
}

export function getMscPredictionCacheStats() {
  return {
    size: mscSolveCache.size,
    hits: mscCacheHits,
    misses: mscCacheMisses,
    maxEntries: MSC_CACHE_MAX_ENTRIES
  };
}

/**
 * Maps raw production solver outcome metadata into an explicit, honest
 * prediction status without silently collapsing failures into "Unknown".
 */
export function classifyPredictionStatus(outcome) {
  if (!outcome || typeof outcome !== 'object') {
    return {
      status: PREDICTION_STATUS.NUMERICAL_FAILURE,
      label: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.NUMERICAL_FAILURE],
      reason: 'Solver returned no outcome object.'
    };
  }

  const solverStatus = String(outcome.solverStatus || outcome.status || '').toUpperCase();
  const termReason = String(outcome.terminationReason || '').toUpperCase();
  const errText = Array.isArray(outcome.errors) && outcome.errors.length > 0
    ? outcome.errors[0]
    : (typeof outcome.error === 'string' ? outcome.error : '');

  if (outcome.feasible && outcome.result) {
    if (outcome.isOptimal === true || outcome.isProvenOptimal === true) {
      return {
        status: PREDICTION_STATUS.OPTIMAL,
        label: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.OPTIMAL],
        reason: outcome.isProvenOptimal
          ? 'Solver proved optimality for this solution.'
          : 'Solver reached optimality within configured MIP gap tolerance.'
      };
    }
    const reason = solverStatus === 'FEASIBLE_TIMEOUT' || termReason === 'TIMEOUT'
      ? 'Solver exceeded allowed time after finding a valid solution; optimality was not established.'
      : (solverStatus === 'NUMERICAL_INCONSISTENCY' || solverStatus === 'NUMERICAL_INCOMPLETE'
        ? `Valid solution found, but numerical precision prevented proving optimality (${solverStatus}).`
        : 'Valid feasible solution found, but optimality was not established.');
    return {
      status: PREDICTION_STATUS.FEASIBLE,
      label: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.FEASIBLE],
      reason
    };
  }

  if (solverStatus === 'TIMEOUT_NO_INCUMBENT' || termReason === 'TIMEOUT_NO_INCUMBENT' || solverStatus === 'TIMEOUT' || termReason === 'TIMEOUT') {
    return {
      status: PREDICTION_STATUS.TIMEOUT,
      label: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.TIMEOUT],
      reason: errText || 'Optimization exceeded its allowed time before finding a valid solution.'
    };
  }

  if (
    solverStatus === 'NUMERICAL_FAILURE' ||
    solverStatus === 'NUMERICAL_INCOMPLETE' ||
    solverStatus === 'NUMERICAL_INCONSISTENCY' ||
    solverStatus === 'CYCLE_DETECTED' ||
    solverStatus === 'UNBOUNDED' ||
    solverStatus === 'INVARIANT_VIOLATION' ||
    solverStatus === 'SOLVER_ERROR' ||
    solverStatus === 'SOLVER_FAILURE' ||
    solverStatus === 'VERIFICATION_FAILED' ||
    termReason === 'CYCLE_DETECTED' ||
    termReason === 'UNBOUNDED'
  ) {
    return {
      status: PREDICTION_STATUS.NUMERICAL_FAILURE,
      label: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.NUMERICAL_FAILURE],
      reason: errText || `Solver could not reliably establish a result (${solverStatus || termReason}).`
    };
  }

  if (outcome.isProvenInfeasible === true || solverStatus === 'INFEASIBLE' || termReason === 'INFEASIBLE') {
    return {
      status: PREDICTION_STATUS.INFEASIBLE,
      label: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INFEASIBLE],
      reason: errText || 'No valid solution exists under the current constraints.'
    };
  }

  return {
    status: PREDICTION_STATUS.NUMERICAL_FAILURE,
    label: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.NUMERICAL_FAILURE],
    reason: errText || `Solver failed without a feasible result (${solverStatus || 'UNKNOWN'}).`
  };
}

/**
 * Executes the actual production solver on an isolated state clone while
 * saving/restoring solver.lastSolvedModel to prevent any singleton leakage.
 */
function runIsolatedProductionSolve(clonedState, {
  solveFn = solveModel,
  solveOptions = {},
  cacheKey = null,
  useCache = true
} = {}) {
  const canUseCache = useCache && solveFn === solveModel && typeof cacheKey === 'string' && cacheKey.length > 0;
  if (canUseCache) {
    const cached = getCachedSolve(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  const solverRef = typeof globalThis !== 'undefined' && globalThis.solver
    ? globalThis.solver
    : (typeof window !== 'undefined' && window.solver ? window.solver : null);
  const hadLastSolved = Boolean(solverRef && Object.prototype.hasOwnProperty.call(solverRef, 'lastSolvedModel'));
  const prevLastSolved = solverRef ? solverRef.lastSolvedModel : undefined;

  let outcome;
  try {
    outcome = solveFn(clonedState, { validate: false, captureTelemetry: false, ...solveOptions });
  } catch (e) {
    outcome = {
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      solverStatus: 'SOLVER_ERROR',
      result: null,
      errors: [e?.message || 'Unexpected solver exception.']
    };
  } finally {
    if (solverRef) {
      if (hadLastSolved) {
        solverRef.lastSolvedModel = prevLastSolved;
      } else {
        delete solverRef.lastSolvedModel;
      }
    }
  }

  const classified = classifyPredictionStatus(outcome);
  const hasResult = Boolean(outcome?.feasible && outcome?.result);
  const errorDetails = hasResult ? calculateTotalErrorDetails(outcome.result.combinedDeviations) : null;
  const entry = {
    feasible: hasResult,
    optimizationStatus: classified.status,
    optimizationStatusLabel: classified.label,
    statusReason: classified.reason,
    solverStatus: outcome?.solverStatus ?? null,
    certification: outcome?.certification ?? null,
    terminationReason: outcome?.terminationReason ?? null,
    isOptimal: Boolean(outcome?.isOptimal),
    isProvenOptimal: Boolean(outcome?.isProvenOptimal),
    isProvenInfeasible: Boolean(outcome?.isProvenInfeasible),
    totalError: errorDetails ? errorDetails.totalError : Infinity,
    errorDetails,
    totals: hasResult ? outcome.result.combinedTotals : null,
    deviations: hasResult ? outcome.result.combinedDeviations : null,
    result: hasResult ? outcome.result : null,
    errors: Array.isArray(outcome?.errors) ? outcome.errors : [],
    timeoutMs: outcome?.timeoutMs ?? null,
    fromCache: false
  };

  if (canUseCache) {
    setCachedSolve(cacheKey, entry);
  }

  return entry;
}

/**
 * Resolves the canonical single-plan meal ID and injects a proposed locked
 * consumption quantity into an isolated state clone (never mutating input).
 */
function buildProposedConsumptionState(sourceState, ingredient, physicalQuantity, meta) {
  const cloned = cloneStateForSolver(sourceState);
  const plan = toSinglePlan({
    meals: cloned.meals,
    ingredients: cloned.ingredients,
    actuals: cloned.actuals,
    eatenItems: cloned.eatenItems,
    customFoods: cloned.customFoods
  });
  const targetMealId = plan.meals?.[0]?.id || 'plan';
  const lockKey = `${targetMealId}_${ingredient.id}`;

  // Use canonical actuals lock so buildDietMilpModel treats it identically to
  // a committed/recorded portion during the real Solve operation.
  cloned.actuals = {
    ...plan.actuals,
    [lockKey]: {
      actualQuantity: physicalQuantity,
      unit: meta.servingUnit,
      isActual: true
    }
  };
  cloned.eatenItems = { ...plan.eatenItems };
  return { cloned, lockKey, targetMealId };
}

/**
 * Evaluates the post-optimization nutritional consequence of consuming a
 * proposed ingredient quantity by running the ACTUAL production solver
 * (`solveModel`) on both:
 *   State A: current consumption state after optimization (baseline)
 *   State B: proposed consumption state after optimization (projected)
 *
 * Guarantees production-state isolation (cloned state + restored solver
 * singleton metadata) and explicit optimization status reporting.
 *
 * @param {string} foodId - Ingredient ID
 * @param {number|string} quantity - Proposed consumption quantity (in ingredient unit or options.unit; 0 allowed)
 * @param {object} [options] - { threshold?, unit?, maxQuantity?, respectBounds?, timeout?, tolerance?, twoStage?, nutrientBands?, microObjectives?, useCache?, solve?, forceLockZero? }
 * @param {object} [customState] - Source application state (defaults to global state)
 * @returns {object} Post-optimization comparison between State A and State B
 */
export function evaluateProposedConsumption(foodId, quantity, options = {}, customState = state) {
  const s = customState || state;

  // Validate threshold & state prerequisites using existing validators, while allowing quantity === 0
  const rawThreshold = options?.threshold;
  const effectiveThreshold = (rawThreshold !== null && rawThreshold !== undefined && rawThreshold !== '')
    ? rawThreshold
    : (s?.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR);
  const threshVal = validateThreshold(effectiveThreshold);
  if (!threshVal.valid) {
    return {
      success: false,
      optimizationStatus: PREDICTION_STATUS.INVALID_INPUT,
      optimizationStatusLabel: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INVALID_INPUT],
      status: 'INVALID_INPUT',
      statusReason: threshVal.error,
      error: threshVal.error
    };
  }

  if (quantity === null || quantity === undefined || quantity === '' || typeof quantity === 'boolean') {
    const err = 'Enter a valid proposed quantity (0 or greater).';
    return {
      success: false,
      optimizationStatus: PREDICTION_STATUS.INVALID_INPUT,
      optimizationStatusLabel: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INVALID_INPUT],
      status: 'INVALID_INPUT',
      statusReason: err,
      error: err
    };
  }
  const numQty = typeof quantity === 'string' ? (quantity.trim() === '' ? NaN : Number(quantity.trim())) : Number(quantity);
  if (!Number.isFinite(numQty) || numQty < 0) {
    const err = 'Enter a valid proposed quantity (0 or greater).';
    return {
      success: false,
      optimizationStatus: PREDICTION_STATUS.INVALID_INPUT,
      optimizationStatusLabel: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INVALID_INPUT],
      status: 'INVALID_INPUT',
      statusReason: err,
      error: err
    };
  }

  // Reuse validateMaxConsumptionInputs for ID, unit, macro, and state validation
  // (pass checkQuantity: null when numQty === 0 so 0 is accepted here without breaking MC-12).
  const validation = validateMaxConsumptionInputs(
    foodId,
    {
      ...options,
      threshold: threshVal.value,
      checkQuantity: numQty === 0 ? null : numQty
    },
    s
  );
  if (!validation.valid) {
    return {
      success: false,
      optimizationStatus: PREDICTION_STATUS.INVALID_INPUT,
      optimizationStatusLabel: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INVALID_INPUT],
      status: 'INVALID_INPUT',
      statusReason: validation.error,
      error: validation.error
    };
  }

  const {
    ingredient,
    meta,
    threshold,
    maxQuantityConstraint,
    respectBounds
  } = validation;

  const resolvedQty = numQty === 0 ? 0 : validation.requestedQuantity;
  const requestedServings = meta.mode === 'discrete'
    ? resolvedQty
    : (resolvedQty / meta.servingSize);
  const physicalQuantity = meta.mode === 'discrete'
    ? resolvedQty * meta.servingSize
    : resolvedQty;

  const bounds = computeIngredientServingBounds(ingredient, s, meta, {
    maxQuantityConstraint,
    respectBounds
  });

  const boundViolations = [];
  if (resolvedQty > 0) {
    if (bounds.availCap <= 0) {
      boundViolations.push(bounds.availCapLabel || 'Ingredient availability is set to "Out" (0 available).');
    } else if (Number.isFinite(bounds.availCap) && requestedServings > bounds.availCap + 1e-7) {
      boundViolations.push(bounds.availCapLabel);
    }
    if (Number.isFinite(bounds.servingBoundCap) && requestedServings > bounds.servingBoundCap + 1e-7) {
      boundViolations.push(bounds.servingBoundLabel);
    }
    if (Number.isFinite(bounds.userMaxServings) && requestedServings > bounds.userMaxServings + 1e-7) {
      boundViolations.push(bounds.userCapLabel);
    }
    if (bounds.minServings > 0 && requestedServings < bounds.minServings - 1e-7) {
      boundViolations.push(`Below ingredient minServings (${bounds.minServings} servings)`);
    }
  }
  const withinBounds = boundViolations.length === 0;

  const solveFn = typeof options?.solve === 'function' ? options.solve : solveModel;
  const useCache = options?.useCache !== false;
  const solveOptions = {};
  if (typeof options?.timeout === 'number' && Number.isFinite(options.timeout) && options.timeout > 0) {
    solveOptions.timeout = options.timeout;
  }
  if (typeof options?.tolerance === 'number' && Number.isFinite(options.tolerance) && options.tolerance >= 0) {
    solveOptions.tolerance = options.tolerance;
  }
  if (options?.twoStage !== undefined) {
    solveOptions.twoStage = options.twoStage;
  }
  if (options?.nutrientBands !== undefined) {
    solveOptions.nutrientBands = options.nutrientBands;
  } else if (options?.microObjectives !== undefined) {
    solveOptions.microObjectives = options.microObjectives;
  }

  // State A: Current consumption state after production optimization
  const baselineStateClone = cloneStateForSolver(s);
  const baselineCacheKey = computeMscStateSignature(baselineStateClone, {
    kind: 'baseline',
    solveOptions
  });
  const baselineRun = runIsolatedProductionSolve(baselineStateClone, {
    solveFn,
    solveOptions,
    cacheKey: baselineCacheKey,
    useCache
  });

  // State B: Proposed consumption state after production optimization
  // When resolvedQty === 0 and not explicitly locking 0, treat as zero-quantity change (State B === State A)
  const isZeroChange = resolvedQty === 0 && !options?.forceLockZero;
  let proposedRun;
  if (isZeroChange) {
    proposedRun = { ...baselineRun, fromCache: baselineRun.fromCache };
  } else {
    const { cloned: proposedStateClone } = buildProposedConsumptionState(s, ingredient, physicalQuantity, meta);
    const proposedCacheKey = computeMscStateSignature(proposedStateClone, {
      kind: 'proposed',
      ingredientId: ingredient.id,
      physicalQuantity,
      solveOptions
    });
    proposedRun = runIsolatedProductionSolve(proposedStateClone, {
      solveFn,
      solveOptions,
      cacheKey: proposedCacheKey,
      useCache
    });
  }

  const verifiedLimit = threshold === 0 ? 1e-6 : threshold + ERROR_TOLERANCE_EPS;
  const dietFeasible = Boolean(proposedRun.feasible);
  const totalError = dietFeasible ? proposedRun.totalError : Infinity;
  const baselineError = baselineRun.feasible && Number.isFinite(baselineRun.totalError)
    ? baselineRun.totalError
    : null;
  const projectedError = dietFeasible && Number.isFinite(totalError)
    ? totalError
    : null;
  const errorDelta = (baselineError !== null && projectedError !== null)
    ? projectedError - baselineError
    : null;

  let impact = 'unavailable';
  if (errorDelta !== null) {
    if (errorDelta < -CONTRIBUTOR_MIN_PCT) impact = 'improves';
    else if (errorDelta > CONTRIBUTOR_MIN_PCT) impact = 'worsens';
    else impact = 'unchanged';
  }

  const withinThreshold = dietFeasible && Number.isFinite(totalError) && totalError <= verifiedLimit;
  const compatible = dietFeasible && withinThreshold && withinBounds;

  const qtyText = meta.mode === 'discrete'
    ? `${formatQuantity(resolvedQty)} ${Math.abs(resolvedQty - 1) < 1e-6 ? 'serving' : 'servings'}`
    : `${formatQuantity(resolvedQty)} ${meta.unit}`;

  let status;
  let message;
  if (!dietFeasible) {
    status = proposedRun.optimizationStatus;
    if (proposedRun.optimizationStatus === PREDICTION_STATUS.TIMEOUT) {
      message = `Optimization timed out while evaluating ${qtyText}: ${proposedRun.statusReason}`;
    } else if (proposedRun.optimizationStatus === PREDICTION_STATUS.NUMERICAL_FAILURE) {
      message = `Numerical failure while evaluating ${qtyText}: ${proposedRun.statusReason}`;
    } else {
      message = `No valid optimized meal plan exists for ${qtyText} under current constraints.`;
    }
  } else if (compatible) {
    status = 'SAFE';
    const optSuffix = proposedRun.optimizationStatus === PREDICTION_STATUS.FEASIBLE
      ? ' (feasible solution; optimality not proven)'
      : '';
    message = `After optimization, ${qtyText} is within the ${threshold.toFixed(2)}% error limit (projected error: ${totalError.toFixed(2)}%)${optSuffix}.`;
  } else if (!withinBounds && withinThreshold) {
    status = 'EXCEEDS_BOUNDS';
    message = `${qtyText} violates consumption limits: ${boundViolations[0]}`;
  } else if (!Number.isFinite(totalError)) {
    status = 'EXCEEDS_THRESHOLD';
    message = `After optimization, ${qtyText} violates a zero-target nutritional boundary.`;
  } else {
    status = 'EXCEEDS_THRESHOLD';
    const optSuffix = proposedRun.optimizationStatus === PREDICTION_STATUS.FEASIBLE
      ? ' (feasible solution; optimality not proven)'
      : '';
    message = `After optimization, ${qtyText} produces ${totalError.toFixed(2)}% error, exceeding the ${threshold.toFixed(2)}% limit${optSuffix}.`;
  }

  const perNutrientBreakdown = proposedRun.feasible
    ? buildSevenDimensionBreakdown(
      baselineRun.feasible ? baselineRun.totals : null,
      baselineRun.feasible ? baselineRun.deviations : null,
      proposedRun.totals,
      proposedRun.deviations
    )
    : [];

  return {
    success: true,
    ingredientId: ingredient.id,
    ingredientName: ingredient.name,
    quantity: resolvedQty,
    unit: meta.unit,
    physicalQuantity,
    physicalUnit: meta.servingUnit,
    servings: requestedServings,
    compatible,
    feasible: dietFeasible,
    withinThreshold,
    withinBounds,
    boundViolations,
    totalError,
    baselineError,
    projectedError,
    errorDelta,
    impact,
    optimizationStatus: proposedRun.optimizationStatus,
    optimizationStatusLabel: proposedRun.optimizationStatusLabel,
    statusReason: proposedRun.statusReason,
    solverStatus: proposedRun.solverStatus,
    certification: proposedRun.certification,
    terminationReason: proposedRun.terminationReason,
    isOptimal: proposedRun.isOptimal,
    isProvenOptimal: proposedRun.isProvenOptimal,
    baseline: {
      feasible: baselineRun.feasible,
      optimizationStatus: baselineRun.optimizationStatus,
      optimizationStatusLabel: baselineRun.optimizationStatusLabel,
      statusReason: baselineRun.statusReason,
      solverStatus: baselineRun.solverStatus,
      certification: baselineRun.certification,
      isOptimal: baselineRun.isOptimal,
      totalError: baselineRun.totalError,
      errorDetails: baselineRun.errorDetails,
      totals: baselineRun.totals,
      deviations: baselineRun.deviations,
      result: baselineRun.result,
      fromCache: baselineRun.fromCache
    },
    proposed: {
      feasible: proposedRun.feasible,
      optimizationStatus: proposedRun.optimizationStatus,
      optimizationStatusLabel: proposedRun.optimizationStatusLabel,
      statusReason: proposedRun.statusReason,
      solverStatus: proposedRun.solverStatus,
      certification: proposedRun.certification,
      isOptimal: proposedRun.isOptimal,
      totalError: proposedRun.totalError,
      errorDetails: proposedRun.errorDetails,
      totals: proposedRun.totals,
      deviations: proposedRun.deviations,
      result: proposedRun.result,
      fromCache: proposedRun.fromCache
    },
    deviations: proposedRun.deviations,
    totals: proposedRun.totals,
    errorDetails: proposedRun.errorDetails,
    perNutrientBreakdown,
    contributors: proposedRun.deviations ? getNutrientContributors(proposedRun.deviations) : [],
    formattedContributors: proposedRun.deviations ? formatNutrientContributors(proposedRun.deviations) : [],
    unknownNutrients: proposedRun.errorDetails?.unknownNutrients || [],
    usedProductionSolver: solveFn === solveModel,
    isZeroChange,
    threshold,
    status,
    message,
    baselineFromCache: baselineRun.fromCache,
    proposedFromCache: proposedRun.fromCache
  };
}

/**
 * Computes the canonical error term for a single nutrient deviation entry.
 * Preserves directional semantics (exact, min, max, range), zero-target safety,
 * and explicit unknown/unconfigured states without coercing missing values to 0.
 *
 * @param {string} nutrient - Canonical nutrient key from ALL_NUTRIENTS.
 * @param {object|null|undefined} dev - Entry from combinedDeviations / deviations.
 * @returns {object} Normalized error term descriptor.
 */
export function computeNutrientErrorTerm(nutrient, dev) {
  const meta = NUTRIENT_META[nutrient] || { key: nutrient, label: nutrient, unit: '', decimals: 1 };

  if (!dev || typeof dev !== 'object') {
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'unconfigured',
      mode: resolveTargetMode(nutrient),
      configured: false,
      evaluable: false,
      actual: null,
      target: null,
      targetRange: null,
      signedDifference: null,
      unfavorableDeviation: 0,
      percentage: null,
      errorContribution: 0,
      direction: 'none',
      met: null,
      zeroTargetViolation: false,
      reason: null
    };
  }

  // Unconfigured dimension (no target set)
  if (dev.configured === false || dev.state === 'unconfigured') {
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'unconfigured',
      mode: dev.mode || resolveTargetMode(nutrient),
      configured: false,
      evaluable: false,
      actual: typeof dev.actual === 'number' && Number.isFinite(dev.actual) ? dev.actual : null,
      target: null,
      targetRange: null,
      signedDifference: null,
      unfavorableDeviation: 0,
      percentage: null,
      errorContribution: 0,
      direction: 'none',
      met: null,
      zeroTargetViolation: false,
      reason: null
    };
  }

  // Explicitly unevaluable / missing nutritional data
  if (dev.state === 'unevaluable') {
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'unknown',
      mode: dev.mode || resolveTargetMode(nutrient),
      configured: true,
      evaluable: false,
      actual: typeof dev.actual === 'number' && Number.isFinite(dev.actual) ? dev.actual : null,
      target: typeof dev.target === 'number' && Number.isFinite(dev.target) ? dev.target : null,
      targetRange: dev.targetRange || null,
      signedDifference: null,
      unfavorableDeviation: null,
      percentage: null,
      errorContribution: null,
      direction: 'unknown',
      met: null,
      zeroTargetViolation: false,
      reason: dev.reason || 'missing_intake'
    };
  }

  const mode = dev.mode || resolveTargetMode(nutrient);
  const actual = typeof dev.actual === 'number' && Number.isFinite(dev.actual) ? dev.actual : null;
  const target = typeof dev.target === 'number' && Number.isFinite(dev.target) ? dev.target : null;
  const targetRange = dev.targetRange || null;

  // Handle range target explicitly
  if (mode === TARGET_MODES.RANGE && targetRange && typeof actual === 'number') {
    const { min, max } = targetRange;
    if (min !== null && actual < min - ZERO_TARGET_EPS) {
      const shortfall = min - actual;
      const pct = min > 0 ? (shortfall / min) * 100 : null;
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target: null,
        targetRange,
        signedDifference: actual - min,
        unfavorableDeviation: shortfall,
        percentage: pct !== null ? -pct : null,
        errorContribution: pct !== null ? pct : Infinity,
        direction: 'below_range',
        met: false,
        zeroTargetViolation: min === 0,
        reason: min === 0 ? 'zero_target_violation' : null
      };
    }
    if (max !== null && actual > max + ZERO_TARGET_EPS) {
      const excess = actual - max;
      const pct = max > 0 ? (excess / max) * 100 : null;
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target: null,
        targetRange,
        signedDifference: actual - max,
        unfavorableDeviation: excess,
        percentage: pct !== null ? pct : null,
        errorContribution: pct !== null ? pct : Infinity,
        direction: 'above_range',
        met: false,
        zeroTargetViolation: max === 0,
        reason: max === 0 ? 'zero_target_violation' : null
      };
    }
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode,
      configured: true,
      evaluable: true,
      actual,
      target: null,
      targetRange,
      signedDifference: 0,
      unfavorableDeviation: 0,
      percentage: 0,
      errorContribution: 0,
      direction: 'within_range',
      met: true,
      zeroTargetViolation: false,
      reason: null
    };
  }

  // Handle minimum target (e.g., fiber, potassium, optional protein min)
  if (mode === TARGET_MODES.MIN) {
    if (actual !== null && target !== null) {
      const diff = actual - target;
      const shortfall = target - actual > ZERO_TARGET_EPS ? target - actual : 0;
      const pct = shortfall > 0
        ? (target > 0 ? (shortfall / target) * 100 : null)
        : 0;
      const direction = shortfall > 0 ? 'below_min' : (diff > ZERO_TARGET_EPS ? 'above_min' : 'at_min');
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target,
        targetRange: null,
        signedDifference: diff,
        unfavorableDeviation: shortfall,
        percentage: shortfall > 0 ? (pct !== null ? -pct : null) : 0,
        errorContribution: shortfall > 0 ? (pct !== null ? pct : 0) : 0,
        direction,
        met: shortfall === 0,
        zeroTargetViolation: false,
        reason: null
      };
    }
  }

  // Handle maximum target (e.g., sodium)
  if (mode === TARGET_MODES.MAX) {
    if (actual !== null && target !== null) {
      const diff = actual - target;
      const excess = actual - target > ZERO_TARGET_EPS ? actual - target : 0;
      if (excess > 0 && target === 0) {
        return {
          nutrient,
          label: meta.label,
          unit: meta.unit,
          decimals: meta.decimals,
          state: 'evaluable',
          mode,
          configured: true,
          evaluable: true,
          actual,
          target: 0,
          targetRange: null,
          signedDifference: diff,
          unfavorableDeviation: excess,
          percentage: null,
          errorContribution: Infinity,
          direction: 'above_max',
          met: false,
          zeroTargetViolation: true,
          reason: 'zero_target_violation'
        };
      }
      const pct = excess > 0
        ? (target > 0 ? (excess / target) * 100 : 0)
        : 0;
      const direction = excess > 0 ? 'above_max' : (diff < -ZERO_TARGET_EPS ? 'below_max' : 'at_max');
      return {
        nutrient,
        label: meta.label,
        unit: meta.unit,
        decimals: meta.decimals,
        state: 'evaluable',
        mode,
        configured: true,
        evaluable: true,
        actual,
        target,
        targetRange: null,
        signedDifference: diff,
        unfavorableDeviation: excess,
        percentage: excess > 0 ? pct : 0,
        errorContribution: excess > 0 ? pct : 0,
        direction,
        met: excess === 0,
        zeroTargetViolation: false,
        reason: null
      };
    }
  }

  // Exact target (or minimal { absolute, percentage } deviation record from solver diagnostics)
  const signedDiff = (typeof dev.signedDifference === 'number' && Number.isFinite(dev.signedDifference))
    ? dev.signedDifference
    : (typeof dev.absolute === 'number' && Number.isFinite(dev.absolute) ? dev.absolute : null);

  if (actual !== null && target === 0) {
    const absDiff = Math.abs(actual);
    const violated = absDiff > ZERO_TARGET_EPS;
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode: TARGET_MODES.EXACT,
      configured: true,
      evaluable: true,
      actual,
      target: 0,
      targetRange: null,
      signedDifference: actual,
      unfavorableDeviation: violated ? absDiff : 0,
      percentage: violated ? null : 0,
      errorContribution: violated ? Infinity : 0,
      direction: violated ? 'above' : 'on_target',
      met: !violated,
      zeroTargetViolation: violated,
      reason: violated ? 'zero_target_violation' : null
    };
  }

  let pct = null;
  if (typeof dev.percentage === 'number' && Number.isFinite(dev.percentage)) {
    pct = dev.percentage;
  } else if (signedDiff !== null && target !== null && target > 0) {
    pct = (signedDiff / target) * 100;
  }

  // If a minimal directional record arrived without actual/target
  if (mode === TARGET_MODES.MIN && typeof pct === 'number') {
    const unfavorablePct = pct < 0 ? Math.abs(pct) : 0;
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode,
      configured: true,
      evaluable: true,
      actual,
      target,
      targetRange: null,
      signedDifference: signedDiff,
      unfavorableDeviation: (signedDiff !== null && signedDiff < 0) ? Math.abs(signedDiff) : 0,
      percentage: pct < 0 ? pct : 0,
      errorContribution: unfavorablePct,
      direction: pct < -ZERO_TARGET_EPS ? 'below_min' : 'above_min',
      met: unfavorablePct <= ZERO_TARGET_EPS,
      zeroTargetViolation: false,
      reason: null
    };
  }
  if (mode === TARGET_MODES.MAX && typeof pct === 'number') {
    const unfavorablePct = pct > 0 ? pct : 0;
    return {
      nutrient,
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      state: 'evaluable',
      mode,
      configured: true,
      evaluable: true,
      actual,
      target,
      targetRange: null,
      signedDifference: signedDiff,
      unfavorableDeviation: (signedDiff !== null && signedDiff > 0) ? signedDiff : 0,
      percentage: pct > 0 ? pct : 0,
      errorContribution: unfavorablePct,
      direction: pct > ZERO_TARGET_EPS ? 'above_max' : 'below_max',
      met: unfavorablePct <= ZERO_TARGET_EPS,
      zeroTargetViolation: false,
      reason: null
    };
  }

  const absDiff = signedDiff !== null ? Math.abs(signedDiff) : null;
  const errContrib = pct !== null ? Math.abs(pct) : 0;
  const direction = signedDiff === null
    ? 'none'
    : (signedDiff > ZERO_TARGET_EPS ? 'above' : (signedDiff < -ZERO_TARGET_EPS ? 'below' : 'on_target'));

  return {
    nutrient,
    label: meta.label,
    unit: meta.unit,
    decimals: meta.decimals,
    state: 'evaluable',
    mode: TARGET_MODES.EXACT,
    configured: true,
    evaluable: true,
    actual,
    target,
    targetRange: null,
    signedDifference: signedDiff,
    unfavorableDeviation: absDiff !== null ? absDiff : 0,
    percentage: pct,
    errorContribution: errContrib,
    direction,
    met: typeof dev.met === 'boolean' ? dev.met : (errContrib <= ZERO_TARGET_EPS),
    zeroTargetViolation: false,
    reason: null
  };
}

/**
 * Computes the complete seven-dimension nutritional error breakdown from a
 * solver result or deviations map.
 *
 * Aggregate error formula:
 *   E = sum_{i in configured & evaluable} (unfavorable_deviation_i / scale_i) * 100
 *
 * @param {object} resultOrDeviations - Solver result or combinedDeviations map.
 * @returns {object} Detailed error breakdown across all 7 canonical nutrients.
 */
export function calculateTotalErrorDetails(resultOrDeviations) {
  if (!resultOrDeviations || typeof resultOrDeviations !== 'object') {
    return {
      totalError: Infinity,
      perNutrient: {},
      configuredNutrients: [],
      evaluatedNutrients: [],
      unknownNutrients: [],
      unconfiguredNutrients: [],
      zeroTargetViolations: [],
      hasUnknown: false,
      formula: 'E = Σ (unfavorable deviation_i / scale_i) × 100%'
    };
  }

  const devs = resultOrDeviations.combinedDeviations
    || resultOrDeviations.deviations
    || resultOrDeviations;
  if (!devs || typeof devs !== 'object') {
    return {
      totalError: Infinity,
      perNutrient: {},
      configuredNutrients: [],
      evaluatedNutrients: [],
      unknownNutrients: [],
      unconfiguredNutrients: [],
      zeroTargetViolations: [],
      hasUnknown: false,
      formula: 'E = Σ (unfavorable deviation_i / scale_i) × 100%'
    };
  }

  const perNutrient = {};
  const configuredNutrients = [];
  const evaluatedNutrients = [];
  const unknownNutrients = [];
  const unconfiguredNutrients = [];
  const zeroTargetViolations = [];
  let sum = 0;
  let hasInf = false;

  for (const k of ALL_NUTRIENTS) {
    const term = computeNutrientErrorTerm(k, devs[k]);
    perNutrient[k] = term;
    if (term.state === 'unconfigured') {
      unconfiguredNutrients.push(k);
    } else if (term.state === 'unknown') {
      configuredNutrients.push(k);
      unknownNutrients.push(term);
    } else if (term.state === 'evaluable') {
      configuredNutrients.push(k);
      evaluatedNutrients.push(k);
      if (term.zeroTargetViolation || !Number.isFinite(term.errorContribution)) {
        zeroTargetViolations.push(term);
        hasInf = true;
      } else {
        sum += term.errorContribution;
      }
    }
  }

  return {
    totalError: hasInf ? Infinity : sum,
    perNutrient,
    configuredNutrients,
    evaluatedNutrients,
    unknownNutrients,
    unconfiguredNutrients,
    zeroTargetViolations,
    hasUnknown: unknownNutrients.length > 0,
    formula: 'E = Σ (unfavorable deviation_i / scale_i) × 100%'
  };
}

/**
 * Calculates the total seven-dimension nutritional error percentage from a
 * solver result. Sums unfavorable percentage deviations across all configured,
 * evaluable dimensions among calories, protein, carbs, fat, fiber, sodium,
 * and potassium.
 *
 * @param {object} result - Solver result containing combinedDeviations or deviations.
 * @returns {number} Full precision total error percentage (or Infinity on invalid / zero-target violation).
 */
export function calculateTotalError(result) {
  if (!result || typeof result !== 'object') return Infinity;
  const devs = result.combinedDeviations || result.deviations;
  if (!devs || typeof devs !== 'object') return Infinity;
  return calculateTotalErrorDetails(devs).totalError;
}

/**
 * Validates a user-defined error threshold.
 * Must be numeric, finite, and non-negative.
 *
 * @param {*} threshold - The threshold to validate.
 * @returns {{ valid: boolean, value?: number, error?: string }}
 */
export function validateThreshold(threshold) {
  if (threshold === null || threshold === undefined || threshold === '' || typeof threshold === 'boolean') {
    return { valid: false, error: 'Maximum allowed error must be a non-negative number.' };
  }
  const num = Number(threshold);
  if (isNaN(num) || !isFinite(num) || num < 0) {
    return { valid: false, error: 'Maximum allowed error must be a non-negative number.' };
  }
  return { valid: true, value: num };
}

/**
 * Validates all inputs and state prerequisites for maximum single-ingredient
 * consumption and optional requested-quantity nutritional safety evaluation.
 * Does NOT mutate state.maxTotalError or call persistence.
 */
export function validateMaxConsumptionInputs(foodId, options = {}, customState = state) {
  const s = customState || state;
  const rawThreshold = options?.threshold;
  const effectiveThreshold = (rawThreshold !== null && rawThreshold !== undefined)
    ? rawThreshold
    : (s?.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR);

  const threshVal = validateThreshold(effectiveThreshold);
  if (!threshVal.valid) {
    return { valid: false, error: threshVal.error };
  }

  if (!foodId || typeof foodId !== 'string' || foodId.trim() === '') {
    return { valid: false, error: 'You need to enter an ingredient ID.' };
  }

  const trimmedId = foodId.trim().toUpperCase();
  const ingredients = s?.ingredients || [];
  const ingredient = findIngredientById(trimmedId, ingredients);
  if (!ingredient) {
    return { valid: false, error: 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.' };
  }

  const meta = resolveIngredientMeasurement(ingredient);
  if (!meta.valid) {
    return { valid: false, error: meta.error };
  }

  // Optional unit compatibility check when a caller specifies an explicit unit
  const rawUnit = options?.unit;
  let conversionSourceUnit = null;
  if (rawUnit !== undefined && rawUnit !== null && String(rawUnit).trim() !== '') {
    if (typeof rawUnit !== 'string') {
      return { valid: false, error: `Invalid unit for ${ingredient.name}. Expected ${meta.unit}.` };
    }
    const lu = rawUnit.trim().toLowerCase();
    if (meta.mode === 'discrete') {
      if (lu !== 'serving' && lu !== 'servings') {
        return { valid: false, error: `Discrete ingredient "${ingredient.name}" must be evaluated in servings.` };
      }
    } else if (meta.unit === 'g' && lu !== 'g') {
      const convCheck = convertQuantity(1, rawUnit, meta.unit, { density: ingredient.density });
      if (!convCheck.ok) {
        if (convCheck.reason === 'invalid_density') {
          return { valid: false, error: `Invalid ingredient density for converting ${rawUnit.trim()} to ${meta.unit}; density must be a positive number (g/mL).` };
        }
        return { valid: false, error: 'This food is measured in mass (g) and cannot be evaluated using another unit.' };
      }
      conversionSourceUnit = rawUnit.trim();
    } else if (meta.unit === 'mL' && lu !== 'ml') {
      const convCheck = convertQuantity(1, rawUnit, meta.unit, { density: ingredient.density });
      if (!convCheck.ok) {
        if (convCheck.reason === 'invalid_density') {
          return { valid: false, error: `Invalid ingredient density for converting ${rawUnit.trim()} to ${meta.unit}; density must be a positive number (g/mL).` };
        }
        return { valid: false, error: 'This food is measured in volume (mL) and cannot be evaluated using another unit.' };
      }
      conversionSourceUnit = rawUnit.trim();
    }
  }

  const macroCheck = validateIngredientMacros(ingredient);
  if (!macroCheck.valid) {
    return { valid: false, error: macroCheck.error };
  }

  // Parse optional additional nutrients WITHOUT coercing missing values to 0
  const nutrientsPerServing = { ...macroCheck.macros };
  const missingTargetNutrients = [];
  const targets = s?.targets || {};
  const targetModes = s?.targetModes || {};
  for (const k of ADDITIONAL_NUTRIENTS) {
    const parsed = parseOptionalNutrient(ingredient[k]);
    nutrientsPerServing[k] = parsed;
    const tCfg = normalizeTargetConfig(k, targets[k], targetModes);
    if (tCfg.configured && tCfg.valid && parsed === null) {
      missingTargetNutrients.push(k);
    }
  }

  let requestedQuantity = null;
  const rawCheckQty = options?.checkQuantity;
  if (rawCheckQty !== undefined && rawCheckQty !== null && rawCheckQty !== '') {
    if (typeof rawCheckQty === 'boolean') {
      return { valid: false, error: `Enter a valid test amount greater than 0 (${meta.unit}).` };
    }
    const strCheck = typeof rawCheckQty === 'string' ? rawCheckQty.trim() : rawCheckQty;
    if (strCheck !== '') {
      const parsedCheck = Number(strCheck);
      if (!Number.isFinite(parsedCheck) || parsedCheck <= 0) {
        return { valid: false, error: `Enter a valid test amount greater than 0 (${meta.unit}).` };
      }
      if (meta.mode === 'discrete' && !meta.allowFractionalServings && !Number.isInteger(parsedCheck)) {
        return { valid: false, error: 'This discrete ingredient requires whole-number servings.' };
      }
      requestedQuantity = conversionSourceUnit
        ? convertQuantity(parsedCheck, conversionSourceUnit, meta.unit, { density: ingredient.density }).value
        : parsedCheck;
    }
  }

  let maxQuantityConstraint = null;
  const rawMaxQty = options?.maxQuantity;
  if (rawMaxQty !== undefined && rawMaxQty !== null && rawMaxQty !== '') {
    if (typeof rawMaxQty === 'boolean') {
      return { valid: false, error: `Optional quantity limit must be a positive number (${meta.unit}).` };
    }
    const strMax = typeof rawMaxQty === 'string' ? rawMaxQty.trim() : rawMaxQty;
    if (strMax !== '') {
      const parsedMax = Number(strMax);
      if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
        return { valid: false, error: `Optional quantity limit must be a positive number (${meta.unit}).` };
      }
      maxQuantityConstraint = conversionSourceUnit
        ? convertQuantity(parsedMax, conversionSourceUnit, meta.unit, { density: ingredient.density }).value
        : parsedMax;
    }
  }

  const stateErrors = [
    ...Validation.validateTargets(s),
    ...Validation.validateMeals(s)
  ];
  if (stateErrors.length > 0) {
    return { valid: false, error: stateErrors[0] };
  }

  const estimatedNutrients = [];
  for (const m of PRIMARY_MACROS) {
    if (macroCheck.confidence[m] === 'estimated') {
      const rawRange = ingredient.ranges?.[m] ?? ingredient[`${m}Range`] ?? ingredient[m]?.range;
      const parsed = parseRange(rawRange);
      const validRange = parsed && !parsed.invalid && Number.isFinite(parsed.min) && Number.isFinite(parsed.max)
        ? { min: parsed.min, max: parsed.max }
        : null;
      estimatedNutrients.push({ nutrient: m, value: macroCheck.macros[m], range: validRange });
    }
  }

  return {
    valid: true,
    ingredient,
    meta,
    macroCheck: {
      ...macroCheck,
      nutrients: nutrientsPerServing
    },
    missingTargetNutrients,
    threshold: threshVal.value,
    requestedQuantity,
    maxQuantityConstraint,
    respectBounds: options?.respectBounds !== false,
    estimatedNutrients
  };
}

function computeIngredientServingBounds(ingredient, s, meta, { maxQuantityConstraint, respectBounds }) {
  const meals = Array.isArray(s.meals) ? s.meals : [];
  const actuals = s.actuals || {};
  const eatenItems = s.eatenItems || {};
  const customFoods = Array.isArray(s.customFoods) ? s.customFoods : [];

  const unrecordedMealsCount = meals.filter((meal, j) => {
    const a = getActualRecord(meal, ingredient, j, -1, actuals);
    const e = getEatenItemRecord(meal, ingredient, j, -1, eatenItems);
    return !resolveMealItemLock(a, e).locked;
  }).length;

  const isMeasuredEaten = customFoods.some(cf =>
    ((cf.amountEaten || 0) > 0 || cf.isCompleted === true) && (
      (cf.foodDefId && String(cf.foodDefId).toUpperCase() === String(ingredient.id).toUpperCase()) ||
      (cf.foodDefinitionId && String(cf.foodDefinitionId).toUpperCase() === String(ingredient.id).toUpperCase())
    )
  );

  let availCap = Infinity;
  let availCapLabel = null;
  let servingBoundCap = Infinity;
  let servingBoundLabel = null;
  let minServings = 0;

  if (respectBounds) {
    if (ingredient.availability === 'out') {
      availCap = 0;
      availCapLabel = 'Inventory availability is set to "Out" (0 available)';
    } else if (ingredient.availability in AVAILABILITY_CAPS) {
      availCap = AVAILABILITY_CAPS[ingredient.availability];
      availCapLabel = `Inventory availability "${ingredient.availability}" limit (max ${availCap} servings)`;
    }

    const perMealMax = (typeof ingredient.maxServings === 'number' && Number.isFinite(ingredient.maxServings) && ingredient.maxServings > 0)
      ? ingredient.maxServings
      : Infinity;
    if (Number.isFinite(perMealMax)) {
      servingBoundCap = perMealMax * unrecordedMealsCount;
      servingBoundLabel = `Ingredient max serving bound (${perMealMax} serv/meal × ${unrecordedMealsCount} unrecorded meal${unrecordedMealsCount === 1 ? '' : 's'})`;
    }

    if (typeof ingredient.minServings === 'number' && Number.isFinite(ingredient.minServings) && ingredient.minServings > 0) {
      minServings = ingredient.minServings;
    }
  }

  let userMaxServings = Infinity;
  let userCapLabel = null;
  if (typeof maxQuantityConstraint === 'number' && Number.isFinite(maxQuantityConstraint) && maxQuantityConstraint > 0) {
    userMaxServings = meta.mode === 'discrete'
      ? maxQuantityConstraint
      : (maxQuantityConstraint / meta.servingSize);
    userCapLabel = `User quantity constraint (${maxQuantityConstraint} ${meta.unit})`;
  }

  const upperServings = Math.min(availCap, servingBoundCap, userMaxServings);

  return {
    availCap,
    availCapLabel,
    servingBoundCap,
    servingBoundLabel,
    userMaxServings,
    userCapLabel,
    minServings,
    upperServings,
    unrecordedMealsCount,
    isMeasuredEaten
  };
}

/**
 * Derives a tight, mathematically valid upper bound on s_target from upper-bounded
 * nutrient constraints and the total_error threshold when no explicit serving cap exists.
 * Returns Infinity if no upper-bounded nutrient has a positive coefficient (truly unbounded).
 */
function deriveTightTargetUpperBound(built, macroCheck, lpThreshold) {
  const errorTerms = built.errorTermsByNutrient || {};
  const nutrients = macroCheck.nutrients || macroCheck.macros || {};
  const tolFraction = (typeof lpThreshold === 'number' && Number.isFinite(lpThreshold) && lpThreshold >= 0)
    ? lpThreshold / 100
    : Infinity;
  if (!Number.isFinite(tolFraction)) return Infinity;

  let tightest = Infinity;
  for (const k of ALL_NUTRIENTS) {
    const term = errorTerms[k];
    const coeff = nutrients[k];
    if (!term || !term.evaluable || typeof coeff !== 'number' || !Number.isFinite(coeff) || coeff <= 0) continue;

    if (term.mode === TARGET_MODES.EXACT && typeof term.target === 'number') {
      const rem = Math.max(0, term.remainingTarget ?? term.target);
      const bound = (rem + term.target * tolFraction) / coeff;
      if (Number.isFinite(bound) && bound < tightest) tightest = bound;
    } else if (term.mode === TARGET_MODES.MAX && typeof term.target === 'number') {
      const rem = Math.max(0, term.remainingUpper ?? term.target);
      const bound = (rem + term.target * tolFraction) / coeff;
      if (Number.isFinite(bound) && bound < tightest) tightest = bound;
    } else if (term.mode === TARGET_MODES.RANGE && term.targetRange && typeof term.targetRange.max === 'number') {
      const maxT = term.targetRange.max;
      const upperC = built.model.constraints?.[term.upperConstraint];
      const rem = Math.max(0, upperC?.max ?? maxT);
      const bound = (rem + maxT * tolFraction) / coeff;
      if (Number.isFinite(bound) && bound < tightest) tightest = bound;
    }
  }
  return tightest;
}

/**
 * Attaches the queried ingredient variable s_target to a built MILP model across
 * all seven canonical nutrients. Missing additional nutrients on s_target are NEVER
 * coerced to 0; instead those dimensions are explicitly omitted from total_error
 * and flagged as unknown in `built.targetMissingNutrients`.
 */
function attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
  maximize = true,
  fixedServings = null,
  lpThreshold = null
} = {}) {
  const { model } = built;
  const errorTerms = built.errorTermsByNutrient || {};
  const nutrients = macroCheck.nutrients || macroCheck.macros || {};

  if (maximize) {
    model.optimize = 'maxQObj';
    model.opType = 'max';
    model.options = { ...model.options, timeout: 3000, tolerance: 0 };
  }

  const sVar = maximize ? { maxQObj: 1 } : { cost: 0 };
  const targetMissingNutrients = [];

  for (const m of PRIMARY_MACROS) {
    sVar[`daily_${m}`] = macroCheck.macros[m];
  }

  // Attach ALL 7 canonical nutrient error constraints
  const enforceZeroTarget = fixedServings === null || fixedServings > PRECISION.NUMERICAL_ZERO_EPS;
  for (const k of ALL_NUTRIENTS) {
    const term = errorTerms[k];
    if (!term || !term.evaluable || !Array.isArray(term.constraintNames) || term.constraintNames.length === 0) {
      continue;
    }
    const val = nutrients[k];
    if (val === null || val === undefined || !Number.isFinite(val)) {
      // Missing nutrient on s_target: NEVER treat as 0 when s_target can be positive!
      if (enforceZeroTarget) {
        targetMissingNutrients.push(k);
        term.targetMissing = true;
        // Remove total_error linkage so an unmeasured target ingredient cannot silently satisfy a boundary
        for (const vName of [term.errPlusVar, term.errMinusVar]) {
          if (vName && model.variables[vName] && 'total_error' in model.variables[vName]) {
            delete model.variables[vName]['total_error'];
          }
        }
        // Relax error constraints for this unknown dimension so other foods aren't falsely bound against 0
        for (const cName of term.constraintNames) {
          if (cName !== `daily_${k}` && model.constraints[cName]) {
            delete model.constraints[cName];
          }
        }
      }
      continue;
    }
    for (const cName of term.constraintNames) {
      if (cName !== `daily_${k}`) {
        sVar[cName] = val;
      }
    }
  }

  built.targetMissingNutrients = targetMissingNutrients;

  const dMacro = macroCheck.macros.calories -
    (4 * macroCheck.macros.protein + 4 * macroCheck.macros.carbs + 9 * macroCheck.macros.fat);
  sVar['macro_reconcile_pos'] = dMacro;
  sVar['macro_reconcile_neg'] = -dMacro;

  if (fixedServings !== null) {
    model.constraints['target_fixed'] = { equal: fixedServings };
    sVar['target_fixed'] = 1;
  } else {
    if (Number.isFinite(bounds.upperServings)) {
      model.constraints['target_upper_cap'] = { max: bounds.upperServings };
      sVar['target_upper_cap'] = 1;
    }

    const minHardInfo = computeMinHardServings(ingredient);
    const effectiveMinS = minHardInfo.enforced
      ? Math.max(bounds.minServings, minHardInfo.minServings)
      : bounds.minServings;
    if (effectiveMinS > 0) {
      const derivedUpper = Number.isFinite(bounds.upperServings)
        ? bounds.upperServings
        : deriveTightTargetUpperBound(built, macroCheck, lpThreshold);
      if (Number.isFinite(derivedUpper)) {
        const tightM = Math.max(derivedUpper, effectiveMinS) * (Number.isFinite(bounds.upperServings) ? 1 : 1.0001);
        model.constraints['target_link_max'] = { max: 0 };
        model.constraints['target_link_min'] = { min: 0 };
        sVar['target_link_max'] = 1;
        sVar['target_link_min'] = 1;
        model.binaries = model.binaries || {};
        model.binaries['z_target'] = 1;
        model.variables['z_target'] = {
          ...(maximize ? { maxQObj: 0 } : { cost: 0 }),
          target_link_max: -tightM,
          target_link_min: -effectiveMinS
        };
      }
      // If derivedUpper is not finite (e.g. zero-macro water with no bounds),
      // omit arbitrary Big-M so maximize detects true unboundedness honestly.
    }
  }

  if (meta.mode === 'discrete') {
    model.ints = model.ints || {};
    model.ints['s_target'] = 1;
  }

  model.variables['s_target'] = sVar;
}

function buildFallbackMealModeModel(s, ingredient, meta, bounds, lpThreshold, {
  maximize = true,
  fixedServings = null,
  includeSevenDimErrorModel = true
} = {}) {
  const built = buildDietMilpModel(s, {
    excludeUnrecordedIngredientId: null,
    includeTotalErrorConstraint: lpThreshold,
    includeSevenDimErrorModel,
    timeout: 3000,
    tolerance: 0
  });
  const { model, ingredients } = built;
  const targetIdx = ingredients.findIndex(ing => String(ing.id).toUpperCase() === String(ingredient.id).toUpperCase());
  if (targetIdx === -1) return { built, targetVarNames: [] };

  const targetVarNames = [];
  const targetVar = `x_${targetIdx}`;
  if (model.variables[targetVar] && !model.constraints[`fix_${targetIdx}`]) targetVarNames.push(targetVar);

  if (maximize) {
    model.optimize = 'maxQObj';
    model.opType = 'max';
    targetVarNames.forEach(vn => {
      model.variables[vn].maxQObj = 1;
    });
  }

  if (fixedServings !== null) {
    model.constraints['target_meal_sum_fixed'] = { equal: fixedServings };
    targetVarNames.forEach(vn => {
      model.variables[vn].target_meal_sum_fixed = 1;
    });
  } else if (Number.isFinite(bounds.userMaxServings)) {
    model.constraints['target_meal_sum_cap'] = { max: bounds.userMaxServings };
    targetVarNames.forEach(vn => {
      model.variables[vn].target_meal_sum_cap = 1;
    });
  }

  return { built, targetVarNames };
}

/**
 * Combines the remaining-diet solver result with the fixed s_target intake
 * across all seven canonical nutrients without double-counting or coercing
 * missing nutritional values to 0.
 */
function buildCombinedResultWithTarget(rawResult, built, ingredient, macroCheck, meta, sVal, s) {
  if (!rawResult || typeof sVal !== 'number' || !Number.isFinite(sVal) || sVal <= PRECISION.NUMERICAL_ZERO_EPS) {
    return rawResult;
  }

  const nutrients = macroCheck.nutrients || macroCheck.macros || {};
  const targets = built.targets || s?.targets || {};
  const targetModes = built.targetModes || s?.targetModes || {};

  const combinedTotals = { ...rawResult.combinedTotals };
  const combinedDeviations = { ...rawResult.combinedDeviations };

  for (const k of ALL_NUTRIENTS) {
    const baseVal = rawResult.combinedTotals?.[k];
    const baseUnknown = Boolean(rawResult.combinedTotals?.[`${k}Unknown`]);
    const targetVal = nutrients[k];
    const targetIsMissing = targetVal === null || targetVal === undefined || !Number.isFinite(targetVal);

    let nextTotal;
    let nextUnknown;
    if (targetIsMissing) {
      nextTotal = (typeof baseVal === 'number' && Number.isFinite(baseVal)) ? baseVal : null;
      nextUnknown = true;
    } else {
      const add = targetVal * sVal;
      nextTotal = ((typeof baseVal === 'number' && Number.isFinite(baseVal)) ? baseVal : 0) + add;
      nextUnknown = baseUnknown;
    }

    combinedTotals[k] = nextTotal;
    combinedTotals[`${k}Unknown`] = nextUnknown;

    // Re-evaluate deviation canonically against configured targets and targetModes
    const cfg = normalizeTargetConfig(k, targets[k], targetModes);
    if (!cfg.configured) {
      combinedDeviations[k] = {
        nutrient: k,
        state: 'unconfigured',
        mode: cfg.mode,
        configured: false,
        evaluable: false,
        actual: nextTotal,
        isPartial: Boolean(nextUnknown && typeof nextTotal === 'number'),
        target: null,
        targetRange: null,
        deviationType: null,
        absolute: null,
        signedDifference: null,
        percentage: null,
        met: null,
        status: 'unconfigured',
        statusLabel: '',
        reason: null
      };
    } else if (!cfg.valid) {
      combinedDeviations[k] = {
        nutrient: k,
        state: 'unevaluable',
        mode: cfg.mode,
        configured: true,
        evaluable: false,
        actual: nextTotal,
        isPartial: Boolean(nextUnknown && typeof nextTotal === 'number'),
        target: cfg.value,
        targetRange: cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null,
        deviationType: null,
        absolute: null,
        signedDifference: null,
        percentage: null,
        met: null,
        status: 'unevaluable',
        statusLabel: 'Invalid target',
        reason: 'invalid_target'
      };
    } else if (nextUnknown || typeof nextTotal !== 'number' || !Number.isFinite(nextTotal)) {
      combinedDeviations[k] = {
        nutrient: k,
        state: 'unevaluable',
        mode: cfg.mode,
        configured: true,
        evaluable: false,
        actual: nextTotal,
        isPartial: Boolean(nextUnknown && typeof nextTotal === 'number'),
        target: cfg.value,
        targetRange: cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null,
        deviationType: null,
        absolute: null,
        signedDifference: null,
        percentage: null,
        met: null,
        status: 'unevaluable',
        statusLabel: typeof nextTotal === 'number' ? 'Insufficient data' : 'Data unavailable',
        reason: typeof nextTotal === 'number' ? 'incomplete_intake' : 'missing_intake'
      };
    } else {
      const targetRange = cfg.mode === TARGET_MODES.RANGE ? { min: cfg.min, max: cfg.max } : null;
      if (cfg.mode === TARGET_MODES.RANGE) {
        if (cfg.min !== null && nextTotal < cfg.min - ZERO_TARGET_EPS) {
          const shortfall = cfg.min - nextTotal;
          combinedDeviations[k] = {
            nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
            actual: nextTotal, isPartial: false, target: null, targetRange,
            deviationType: 'shortfall', absolute: shortfall, signedDifference: nextTotal - cfg.min,
            percentage: cfg.min > 0 ? (shortfall / cfg.min) * 100 : null,
            met: false, status: 'shortfall', statusLabel: 'Below range', reason: null
          };
        } else if (cfg.max !== null && nextTotal > cfg.max + ZERO_TARGET_EPS) {
          const excess = nextTotal - cfg.max;
          combinedDeviations[k] = {
            nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
            actual: nextTotal, isPartial: false, target: null, targetRange,
            deviationType: 'excess', absolute: excess, signedDifference: nextTotal - cfg.max,
            percentage: cfg.max > 0 ? (excess / cfg.max) * 100 : null,
            met: false, status: 'excess', statusLabel: 'Above range', reason: null
          };
        } else {
          combinedDeviations[k] = {
            nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
            actual: nextTotal, isPartial: false, target: null, targetRange,
            deviationType: 'range', absolute: 0, signedDifference: 0, percentage: 0,
            met: true, status: 'met', statusLabel: 'Within range', reason: null
          };
        }
      } else if (cfg.mode === TARGET_MODES.MIN) {
        const shortfall = Math.max(0, cfg.value - nextTotal);
        const cleanShortfall = shortfall <= ZERO_TARGET_EPS ? 0 : shortfall;
        combinedDeviations[k] = {
          nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
          actual: nextTotal, isPartial: false, target: cfg.value, targetRange: null,
          deviationType: 'shortfall', absolute: cleanShortfall, signedDifference: nextTotal - cfg.value,
          percentage: cfg.value > 0 ? (cleanShortfall / cfg.value) * 100 : null,
          met: cleanShortfall === 0, status: cleanShortfall === 0 ? 'met' : 'shortfall',
          statusLabel: cleanShortfall === 0 ? 'Met' : 'Shortfall', reason: null
        };
      } else if (cfg.mode === TARGET_MODES.MAX) {
        const excess = Math.max(0, nextTotal - cfg.value);
        const cleanExcess = excess <= ZERO_TARGET_EPS ? 0 : excess;
        combinedDeviations[k] = {
          nutrient: k, state: 'evaluable', mode: cfg.mode, configured: true, evaluable: true,
          actual: nextTotal, isPartial: false, target: cfg.value, targetRange: null,
          deviationType: 'excess', absolute: cleanExcess, signedDifference: nextTotal - cfg.value,
          percentage: cfg.value > 0 ? (cleanExcess / cfg.value) * 100 : null,
          met: cleanExcess === 0, status: cleanExcess === 0 ? 'met' : 'excess',
          statusLabel: cleanExcess === 0 ? 'Met' : 'Excess', reason: null
        };
      } else {
        const diff = nextTotal - cfg.value;
        const tol = k === 'calories' ? 1 : 0.05;
        const met = Math.abs(diff) < tol;
        combinedDeviations[k] = {
          nutrient: k, state: 'evaluable', mode: TARGET_MODES.EXACT, configured: true, evaluable: true,
          actual: nextTotal, isPartial: false, target: cfg.value, targetRange: null,
          deviationType: 'signed', absolute: diff, signedDifference: diff,
          percentage: cfg.value > 0 ? (diff / cfg.value) * 100 : null,
          met, status: met ? 'met' : (diff > 0 ? 'above' : 'below'),
          statusLabel: met ? 'Met' : (diff > 0 ? 'Above target' : 'Below target'), reason: null
        };
      }
    }
  }

  return {
    ...rawResult,
    targetIngredientAllocation: {
      id: ingredient.id,
      name: ingredient.name,
      servings: sVal,
      quantity: meta.mode === 'discrete' ? sVal : sVal * meta.servingSize,
      unit: meta.unit
    },
    combinedTotals,
    combinedDeviations
  };
}

/**
 * Minimizes aggregate seven-dimension unfavorable percentage error across all
 * configured, evaluable nutrients (optionally at a strictly fixed serving count).
 * Never alters fixedServings to lower nutritional error.
 */
function runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
  fixedServings = null,
  fallbackMealMode = false
} = {}) {
  const built = fallbackMealMode
    ? buildFallbackMealModeModel(baseState, ingredient, meta, bounds, null, {
      maximize: false,
      fixedServings,
      includeSevenDimErrorModel: true
    }).built
    : buildDietMilpModel(baseState, {
      excludeUnrecordedIngredientId: ingredient.id,
      includeTotalErrorConstraint: null,
      includeSevenDimErrorModel: true,
      timeout: 3000,
      tolerance: 0
    });

  if (!fallbackMealMode) {
    attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
      maximize: false,
      fixedServings
    });
  }

  const { model } = built;
  const errorTerms = built.errorTermsByNutrient || {};
  model.optimize = 'minErrObj';
  model.opType = 'min';

  // Ensure every variable has an explicit numeric minErrObj default
  Object.values(model.variables).forEach(vObj => {
    if (vObj && typeof vObj === 'object') {
      vObj.minErrObj = 0;
    }
  });

  // Attach exact 7-dimension unfavorable percentage-deviation objective coefficients
  for (const k of ALL_NUTRIENTS) {
    const term = errorTerms[k];
    if (!term || !term.evaluable || term.targetMissing || term.zeroTargetSatisfied) continue;
    if (term.errPlusVar && model.variables[term.errPlusVar] && typeof term.coeffPlus === 'number' && term.coeffPlus > 0) {
      model.variables[term.errPlusVar].minErrObj = term.coeffPlus;
    }
    if (term.errMinusVar && model.variables[term.errMinusVar] && typeof term.coeffMinus === 'number' && term.coeffMinus > 0) {
      model.variables[term.errMinusVar].minErrObj = term.coeffMinus;
    }
  }

  const exec = executeMilpSolve(model);
  if (!exec.ok) {
    return {
      feasible: false,
      status: exec.status,
      solverStatus: exec.solverStatus ?? null,
      certification: exec.certification ?? CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      terminationReason: exec.terminationReason ?? null,
      isOptimal: false,
      totalError: Infinity,
      result: null,
      deviations: null,
      dataNotices: built.errorModelMeta?.notices || []
    };
  }

  const rawResult = extractResults(exec.raw, built);
  const sVal = !fallbackMealMode && typeof exec.raw.s_target === 'number' ? exec.raw.s_target : 0;
  const fullResult = (!fallbackMealMode && sVal > 0)
    ? buildCombinedResultWithTarget(rawResult, built, ingredient, macroCheck, meta, sVal, baseState)
    : rawResult;

  const details = calculateTotalErrorDetails(fullResult.combinedDeviations);
  const dataNotices = [
    ...(built.errorModelMeta?.notices || [])
  ];
  if (Array.isArray(built.targetMissingNutrients) && built.targetMissingNutrients.length > 0) {
    dataNotices.push(`${ingredient.name} lacks ${built.targetMissingNutrients.join(', ')} data; excluded from error sum rather than treated as 0.`);
  }

  return {
    feasible: true,
    status: exec.status,
    solverStatus: exec.solverStatus ?? null,
    certification: exec.certification ?? null,
    terminationReason: exec.terminationReason ?? null,
    isOptimal: exec.isOptimal !== false,
    isProvenOptimal: exec.isProvenOptimal !== false,
    totalError: details.totalError,
    errorDetails: details,
    deviations: fullResult.combinedDeviations,
    totals: fullResult.combinedTotals,
    result: fullResult,
    raw: exec.raw,
    dataNotices
  };
}

/**
 * Evaluates a candidate quantity by minimizing 7D error at that fixed quantity
 * and verifying the exact combined 7D error against verifiedLimit.
 */
function evaluateCandidateQuantity(qtyInUnit, {
  baseState,
  ingredient,
  macroCheck,
  meta,
  bounds,
  verifiedLimit,
  fallbackMealMode
}) {
  const servings = meta.mode === 'discrete' ? qtyInUnit : (qtyInUnit / meta.servingSize);
  const diag = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
    fixedServings: servings,
    fallbackMealMode
  });

  if (!diag.feasible || !diag.result) {
    return {
      verified: false,
      feasible: false,
      totalError: Infinity,
      diag,
      solverStatus: diag.solverStatus ?? null,
      certification: diag.certification ?? null,
      terminationReason: diag.terminationReason ?? null,
      isOptimal: false
    };
  }

  const totalError = diag.totalError;
  if (Number.isFinite(totalError) && totalError <= verifiedLimit) {
    return {
      verified: true,
      feasible: true,
      totalError,
      result: diag.result,
      raw: diag.raw,
      diag,
      isOptimal: diag.isOptimal !== false,
      isProvenOptimal: diag.isProvenOptimal !== false,
      solverStatus: diag.solverStatus ?? null,
      certification: diag.certification ?? null,
      terminationReason: diag.terminationReason ?? null
    };
  }

  return {
    verified: false,
    feasible: true,
    totalError,
    result: diag.result,
    diag,
    isOptimal: diag.isOptimal !== false,
    solverStatus: diag.solverStatus ?? null,
    certification: diag.certification ?? null,
    terminationReason: diag.terminationReason ?? null
  };
}

/**
 * Returns structured error contributors across all 7 canonical nutrients,
 * sorted strictly descending by their actual contribution to aggregate error E.
 * Never includes a nutrient that is satisfying its directional constraint.
 *
 * @param {object} deviations - combinedDeviations or deviations map.
 * @returns {Array<object>} Sorted contributor descriptors.
 */
export function getNutrientContributors(deviations) {
  if (!deviations || typeof deviations !== 'object') return [];
  const details = calculateTotalErrorDetails(deviations);
  const totalErr = details.totalError;
  const list = [];

  for (const k of ALL_NUTRIENTS) {
    const term = details.perNutrient[k];
    if (!term || term.state !== 'evaluable') continue;
    if (term.zeroTargetViolation) {
      list.push({
        ...term,
        shareOfTotalError: null
      });
      continue;
    }
    if (term.errorContribution > CONTRIBUTOR_MIN_PCT) {
      list.push({
        ...term,
        shareOfTotalError: (Number.isFinite(totalErr) && totalErr > 0)
          ? (term.errorContribution / totalErr) * 100
          : null
      });
    }
  }

  list.sort((a, b) => {
    if (a.zeroTargetViolation !== b.zeroTargetViolation) return a.zeroTargetViolation ? -1 : 1;
    if (b.errorContribution !== a.errorContribution) return b.errorContribution - a.errorContribution;
    return ALL_NUTRIENTS.indexOf(a.nutrient) - ALL_NUTRIENTS.indexOf(b.nutrient);
  });

  return list;
}

/**
 * Formats all unfavorable nutritional error contributors across all 7 dimensions,
 * sorted by actual contribution to aggregate error.
 * Satisfied directional bounds (e.g. fiber >= min, sodium <= max) are omitted.
 *
 * @param {object} deviations - combinedDeviations or deviations map.
 * @returns {string[]} Formatted contributor labels.
 */
export function formatNutrientContributors(deviations) {
  return getNutrientContributors(deviations).map(item => {
    if (item.zeroTargetViolation) {
      const boundLabel = item.mode === TARGET_MODES.MAX ? 'max 0' : 'target 0';
      return `${item.label} (exceeds ${boundLabel}${item.unit ? ` ${item.unit}` : ''})`;
    }
    const pctVal = item.percentage !== null ? item.percentage : item.errorContribution;
    if (item.mode === TARGET_MODES.MIN || item.direction === 'below_range') {
      return `${item.label} (${formatPercent(pctVal, 2, true)} below min)`;
    }
    if (item.mode === TARGET_MODES.MAX || item.direction === 'above_range') {
      return `${item.label} (${formatPercent(pctVal, 2, true)} above max)`;
    }
    return `${item.label} (${formatPercent(pctVal, 2, true)})`;
  });
}

function buildSevenDimensionBreakdown(baselineTotals, baselineDevs, projectedTotals, projectedDevs) {
  const projDetails = calculateTotalErrorDetails(projectedDevs);
  const baseDetails = baselineDevs ? calculateTotalErrorDetails(baselineDevs) : null;
  const totalErr = projDetails.totalError;

  return ALL_NUTRIENTS.map(k => {
    const pTerm = projDetails.perNutrient[k];
    const bTerm = baseDetails ? baseDetails.perNutrient[k] : null;
    const current = (baselineTotals && typeof baselineTotals[k] === 'number' && Number.isFinite(baselineTotals[k]))
      ? baselineTotals[k]
      : null;
    const projected = (projectedTotals && typeof projectedTotals[k] === 'number' && Number.isFinite(projectedTotals[k]))
      ? projectedTotals[k]
      : pTerm.actual;

    let change = 'unchanged';
    let changeDelta = 0;

    if (pTerm.state === 'unconfigured') {
      change = 'unconfigured';
      changeDelta = null;
    } else if (pTerm.state === 'unknown' || !bTerm || bTerm.state === 'unknown') {
      change = 'unknown';
      changeDelta = null;
    } else if (Number.isFinite(pTerm.errorContribution) && Number.isFinite(bTerm.errorContribution)) {
      changeDelta = pTerm.errorContribution - bTerm.errorContribution;
      if (changeDelta < -CONTRIBUTOR_MIN_PCT) {
        change = 'improved';
      } else if (changeDelta > CONTRIBUTOR_MIN_PCT) {
        change = 'worsened';
      } else {
        change = 'unchanged';
      }
    } else if (pTerm.zeroTargetViolation && !bTerm.zeroTargetViolation) {
      change = 'worsened';
      changeDelta = Infinity;
    } else if (!pTerm.zeroTargetViolation && bTerm.zeroTargetViolation) {
      change = 'improved';
      changeDelta = -Infinity;
    } else {
      change = 'unchanged';
      changeDelta = 0;
    }

    const shareOfTotalError = (
      pTerm.state === 'evaluable' &&
      Number.isFinite(pTerm.errorContribution) &&
      Number.isFinite(totalErr) &&
      totalErr > 0
    )
      ? (pTerm.errorContribution / totalErr) * 100
      : null;

    return {
      nutrient: k,
      label: pTerm.label,
      unit: pTerm.unit,
      decimals: pTerm.decimals,
      mode: pTerm.mode,
      state: pTerm.state,
      configured: pTerm.configured,
      evaluable: pTerm.evaluable,
      current,
      currentUnknown: Boolean(baselineTotals?.[`${k}Unknown`]),
      target: pTerm.target,
      targetRange: pTerm.targetRange,
      projected,
      projectedUnknown: Boolean(projectedTotals?.[`${k}Unknown`]),
      deviation: pTerm.unfavorableDeviation,
      signedDifference: pTerm.signedDifference,
      percentage: pTerm.percentage,
      errorContribution: pTerm.errorContribution,
      shareOfTotalError,
      baselineDeviation: bTerm ? bTerm.unfavorableDeviation : null,
      baselineErrorContribution: bTerm ? bTerm.errorContribution : null,
      direction: pTerm.direction,
      met: pTerm.met,
      zeroTargetViolation: pTerm.zeroTargetViolation,
      change,
      changeDelta,
      reason: pTerm.reason
    };
  });
}

function identifyLimitingConstraints({
  baseState,
  ingredient,
  macroCheck,
  meta,
  bounds,
  verifiedServings,
  verifiedResult,
  threshold,
  fallbackMealMode,
  isOptimal,
  dataNotices
}) {
  const limits = [];
  let limitingReason = 'NUTRITIONAL_ERROR';
  const eps = 1e-3;

  if (Number.isFinite(bounds.availCap)) {
    const hitAvail = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.availCap && verifiedServings <= bounds.availCap)
      : Math.abs(verifiedServings - bounds.availCap) <= eps;
    if (hitAvail && bounds.availCapLabel) {
      limits.push(bounds.availCapLabel);
      limitingReason = bounds.availCap <= 0 ? 'ZERO_UPPER_BOUND' : 'AVAILABILITY_CAP';
    }
  }

  if (Number.isFinite(bounds.servingBoundCap)) {
    const hitBound = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.servingBoundCap && verifiedServings <= bounds.servingBoundCap)
      : Math.abs(verifiedServings - bounds.servingBoundCap) <= eps;
    if (hitBound && bounds.servingBoundLabel) {
      limits.push(bounds.servingBoundLabel);
      if (limitingReason === 'NUTRITIONAL_ERROR') limitingReason = 'SERVING_BOUND';
    }
  }

  if (Number.isFinite(bounds.userMaxServings)) {
    const hitUserCap = meta.mode === 'discrete'
      ? (verifiedServings + 1 > bounds.userMaxServings && verifiedServings <= bounds.userMaxServings)
      : Math.abs(verifiedServings - bounds.userMaxServings) <= eps;
    if (hitUserCap && bounds.userCapLabel) {
      limits.push(bounds.userCapLabel);
      if (limitingReason === 'NUTRITIONAL_ERROR') limitingReason = 'USER_MAX_LIMIT';
    }
  }

  const atExplicitCap = limits.length > 0;
  const actualDetails = calculateTotalErrorDetails(verifiedResult.combinedDeviations);
  const actualErr = actualDetails.totalError;
  const contributors = formatNutrientContributors(verifiedResult.combinedDeviations);

  if (!atExplicitCap) {
    if (meta.mode === 'discrete') {
      const nextServings = verifiedServings + 1;
      const probe = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
        fixedServings: nextServings,
        fallbackMealMode
      });
      if (!probe.feasible) {
        limits.push(`Next whole serving (${nextServings}) is structurally infeasible under remaining diet bounds.`);
        limitingReason = 'STRUCTURAL_INFEASIBILITY';
      } else if (probe.totalError > threshold + ERROR_TOLERANCE_EPS) {
        const probeContrib = formatNutrientContributors(probe.deviations);
        const detail = probeContrib.length > 0 ? `: ${probeContrib.join(', ')}` : '';
        const errText = Number.isFinite(probe.totalError) ? `${probe.totalError.toFixed(2)}%` : '∞ (zero-target violation)';
        limits.push(`Next whole serving (${nextServings}) reaches ${errText} error > ${threshold.toFixed(2)}% threshold${detail}`);
        limitingReason = 'NUTRITIONAL_ERROR';
      } else if (isOptimal === false) {
        limitingReason = 'UNPROVEN_OPTIMALITY';
      }
    } else if (threshold - actualErr <= 0.1) {
      const detail = contributors.length > 0 ? `: ${contributors.join(', ')}` : '';
      limits.push(`Maximum total error threshold (${threshold.toFixed(2)}%)${detail}`);
      limitingReason = 'NUTRITIONAL_ERROR';
    } else {
      const probeStep = Math.max(0.5, meta.servingSize * 0.1);
      const probeServings = verifiedServings + (probeStep / meta.servingSize);
      const probe = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
        fixedServings: probeServings,
        fallbackMealMode
      });
      if (!probe.feasible) {
        limits.push('Remaining diet ingredient bounds or meal constraints prevent further compensation.');
        limitingReason = 'STRUCTURAL_INFEASIBILITY';
      } else if (probe.totalError > threshold + ERROR_TOLERANCE_EPS) {
        const probeContrib = formatNutrientContributors(probe.deviations);
        const detail = probeContrib.length > 0 ? `: ${probeContrib.join(', ')}` : '';
        limits.push(`Maximum total error threshold (${threshold.toFixed(2)}%)${detail}`);
        limitingReason = 'NUTRITIONAL_ERROR';
      } else if (isOptimal === false) {
        limitingReason = 'UNPROVEN_OPTIMALITY';
      }
    }
  } else if (contributors.length > 0 && threshold - actualErr <= 0.1) {
    limits.push(`Total error near threshold (${actualErr.toFixed(2)}% / ${threshold.toFixed(2)}%): ${contributors.join(', ')}`);
  }

  // Explicitly surface any unknown configured nutrients
  for (const unk of actualDetails.unknownNutrients) {
    const label = NUTRIENT_META[unk.nutrient]?.label || unk.nutrient;
    limits.push(`${label} target configured, but intake data is unknown/incomplete (${unk.reason || 'missing_intake'}).`);
  }

  if (Array.isArray(dataNotices)) {
    for (const notice of dataNotices) {
      if (!limits.includes(notice)) limits.push(notice);
    }
  }

  if (isOptimal === false) {
    limits.push('Solver terminated before proving optimality; reported maximum may be below the true feasible limit.');
  }

  if (limits.length === 0 && contributors.length > 0) {
    limits.push(`Active unfavorable deviations: ${contributors.join(', ')}`);
  }

  return { limits, limitingReason };
}

/**
 * Evaluates representative consumption quantities (0, interior samples, and q*)
 * to expose the tradeoff between consumption quantity and 7D aggregate error.
 */
function buildTradeoffDiagnostics({
  baseState,
  ingredient,
  macroCheck,
  meta,
  bounds,
  verifiedQty,
  verifiedServings,
  verifiedMinError,
  verifiedIsOptimal,
  baselineDiag,
  fallbackMealMode
}) {
  const points = [];
  const addPoint = (qty, diag, label) => {
    const serv = meta.mode === 'discrete' ? qty : qty / meta.servingSize;
    points.push({
      quantity: qty,
      servings: serv,
      unit: meta.unit,
      feasible: Boolean(diag?.feasible),
      totalError: diag?.feasible ? diag.totalError : Infinity,
      isOptimal: Boolean(diag?.isOptimal),
      certification: diag?.certification ?? null,
      label
    });
  };

  addPoint(0, baselineDiag, 'Baseline (0)');

  // Sample up to 3 unique interior points between 0 and verifiedQty
  const interiorQtys = [];
  if (verifiedQty > 0) {
    if (meta.mode === 'discrete') {
      if (verifiedServings > 1) {
        const candidates = [
          Math.floor(verifiedServings * 0.25),
          Math.floor(verifiedServings * 0.5),
          Math.floor(verifiedServings * 0.75)
        ];
        for (const c of candidates) {
          if (c > 0 && c < verifiedServings && !interiorQtys.includes(c)) {
            if (bounds.minServings > 0 && c < bounds.minServings) continue;
            interiorQtys.push(c);
          }
        }
      }
    } else {
      for (const frac of [0.25, 0.5, 0.75]) {
        const q = Math.round(verifiedQty * frac * 10) / 10;
        const serv = q / meta.servingSize;
        if (q > 0 && q < verifiedQty - 0.05 && !interiorQtys.includes(q)) {
          if (bounds.minServings > 0 && serv < bounds.minServings - 1e-7) continue;
          interiorQtys.push(q);
        }
      }
    }
  }

  for (const q of interiorQtys) {
    const serv = meta.mode === 'discrete' ? q : q / meta.servingSize;
    const d = runMinErrorDiagnostic(baseState, ingredient, macroCheck, meta, bounds, {
      fixedServings: serv,
      fallbackMealMode
    });
    addPoint(q, d, `${formatQuantity(q)} ${meta.unit}`);
  }

  if (verifiedQty > 0) {
    points.push({
      quantity: verifiedQty,
      servings: verifiedServings,
      unit: meta.unit,
      feasible: true,
      totalError: verifiedMinError,
      isOptimal: verifiedIsOptimal,
      certification: null,
      label: `Maximum (${formatQuantity(verifiedQty)} ${meta.unit})`
    });
  }

  // Determine recommended quantity: lowest feasible 7D error, ties broken in favor of larger consumption
  let bestPoint = points.find(p => p.feasible && Number.isFinite(p.totalError)) || null;
  for (const p of points) {
    if (!p.feasible || !Number.isFinite(p.totalError)) continue;
    if (!bestPoint) {
      bestPoint = p;
      continue;
    }
    if (p.totalError < bestPoint.totalError - TRADEOFF_TIE_EPS) {
      bestPoint = p;
    } else if (Math.abs(p.totalError - bestPoint.totalError) <= TRADEOFF_TIE_EPS && p.quantity > bestPoint.quantity) {
      bestPoint = p;
    }
  }

  return {
    tradeoffPoints: points,
    recommendedQuantity: bestPoint ? bestPoint.quantity : verifiedQty,
    recommendedError: bestPoint ? bestPoint.totalError : verifiedMinError,
    maxProducesMinError: Boolean(bestPoint && Math.abs(bestPoint.quantity - verifiedQty) <= 1e-6)
  };
}

function isValidCandidateQuantity(q, meta, bounds, upperQuantity) {
  if (typeof q !== 'number' || !Number.isFinite(q) || q < 0) return false;
  if (q > upperQuantity + 1e-9) return false;
  const serv = meta.mode === 'discrete' ? q : (q / meta.servingSize);
  if (meta.mode === 'discrete' && !Number.isInteger(q)) return false;
  if (bounds.minServings > 0 && serv > 0 && serv < bounds.minServings - 1e-7) return false;
  return true;
}

/**
 * Searches [0, theoreticalMaxQty] for the highest quantity whose ACTUAL
 * production solveModel() output satisfies the error threshold and bounds.
 *
 * - Never assumes monotonicity of E_prod(q).
 * - Never treats a timed-out or numerically failed evaluation as failing/infeasible.
 * - Uses complete downward scan for discrete ingredients.
 * - Uses a deterministic 16-point downward grid + non-monotonic local grid
 *   refinement for continuous ingredients, honestly certifying GRID_REFINED
 *   (or SEARCH_INCOMPLETE when indeterminate points exist above the maximum).
 */
function searchProductionConsistentMax({
  baseState,
  ingredient,
  meta,
  bounds,
  threshold,
  theoreticalMaxQty,
  upperQuantity,
  rawServings,
  options = {}
}) {
  const convertedMaxQuantity = Number.isFinite(bounds?.userMaxServings)
    ? (meta.mode === 'discrete' ? bounds.userMaxServings : bounds.userMaxServings * meta.servingSize)
    : null;
  const evalBaseOptions = {
    threshold,
    maxQuantity: convertedMaxQuantity,
    respectBounds: options?.respectBounds !== false,
    timeout: options?.timeout,
    tolerance: options?.tolerance,
    twoStage: options?.twoStage,
    nutrientBands: options?.nutrientBands,
    microObjectives: options?.microObjectives,
    useCache: options?.useCache !== false,
    solve: options?.solve
  };

  const probeCache = new Map();
  const evaluatedPoints = [];
  const keyOf = (q) => q.toFixed(6);

  const probe = (qRaw) => {
    const q = meta.mode === 'discrete' ? Math.round(qRaw) : Math.max(0, Math.round(qRaw * 1e6) / 1e6);
    const k = keyOf(q);
    if (probeCache.has(k)) {
      return probeCache.get(k);
    }
    const ev = evaluateProposedConsumption(ingredient.id, q, evalBaseOptions, baseState);
    const isIndeterminate = !ev.success || (
      !ev.feasible && (
        ev.optimizationStatus === PREDICTION_STATUS.TIMEOUT ||
        ev.optimizationStatus === PREDICTION_STATUS.NUMERICAL_FAILURE
      )
    );
    const isPass = Boolean(ev.success && ev.feasible && ev.withinThreshold && ev.withinBounds);
    const isFail = Boolean(ev.success && !isIndeterminate && !isPass);
    const summary = {
      quantity: q,
      servings: meta.mode === 'discrete' ? q : q / meta.servingSize,
      feasible: Boolean(ev.feasible),
      withinThreshold: Boolean(ev.withinThreshold),
      withinBounds: Boolean(ev.withinBounds),
      compatible: isPass,
      indeterminate: isIndeterminate,
      status: ev.status,
      optimizationStatus: ev.optimizationStatus,
      optimizationStatusLabel: ev.optimizationStatusLabel,
      statusReason: ev.statusReason ?? null,
      totalError: ev.feasible ? ev.totalError : Infinity,
      fromCache: Boolean(ev.proposedFromCache)
    };
    evaluatedPoints.push(summary);
    const wrapped = { quantity: q, ev, summary, isPass, isFail, isIndeterminate };
    probeCache.set(k, wrapped);
    return wrapped;
  };

  const buildBoundaryVerification = (qMax, maxProbe) => {
    const step = meta.mode === 'discrete' ? 1 : 0.1;
    const rawBelow = meta.mode === 'discrete'
      ? qMax - 1
      : Math.max(0, Math.round((qMax - step) * 10) / 10);
    const rawAbove = meta.mode === 'discrete'
      ? qMax + 1
      : Math.round((qMax + step) * 10) / 10;

    const belowProbe = (qMax > 0 && isValidCandidateQuantity(rawBelow, meta, bounds, upperQuantity))
      ? probe(rawBelow)
      : null;
    const aboveProbe = isValidCandidateQuantity(rawAbove, meta, bounds, upperQuantity)
      ? probe(rawAbove)
      : null;

    const serialize = (p) => {
      if (!p) return null;
      return {
        quantity: p.quantity,
        unit: meta.unit,
        feasible: p.summary.feasible,
        withinThreshold: p.summary.withinThreshold,
        withinBounds: p.summary.withinBounds,
        compatible: p.isPass,
        indeterminate: p.isIndeterminate,
        status: p.summary.status,
        optimizationStatus: p.summary.optimizationStatus,
        optimizationStatusLabel: p.summary.optimizationStatusLabel,
        statusReason: p.summary.statusReason,
        totalError: p.summary.totalError,
        deviations: p.ev.deviations || null,
        fromCache: p.summary.fromCache
      };
    };

    return {
      step,
      atMax: serialize(maxProbe),
      belowMax: serialize(belowProbe),
      aboveMax: serialize(aboveProbe)
    };
  };

  const computeNearestFailingAbove = (qMax) => {
    let nearest = null;
    for (const pt of evaluatedPoints) {
      if (!pt.indeterminate && !pt.compatible && pt.quantity > qMax + 1e-9) {
        if (nearest === null || pt.quantity < nearest) nearest = pt.quantity;
      }
    }
    return nearest;
  };

  const countIndeterminate = (minExclusive = -Infinity) => {
    let n = 0;
    for (const pt of evaluatedPoints) {
      if (pt.indeterminate && pt.quantity > minExclusive + 1e-9) n++;
    }
    return n;
  };

  const qTop = meta.mode === 'discrete'
    ? Math.min(Math.floor(upperQuantity + 1e-9), Math.max(0, Math.round(rawServings)))
    : Math.min(upperQuantity, Math.max(0, theoreticalMaxQty));

  // Fast path: probe the theoretical upper bound first (1 production solve).
  if (isValidCandidateQuantity(qTop, meta, bounds, upperQuantity)) {
    const topProbe = probe(qTop);
    if (topProbe.isPass) {
      const bv = buildBoundaryVerification(topProbe.quantity, topProbe);
      return {
        found: true,
        maxQuantity: topProbe.quantity,
        maxProbe: topProbe,
        boundaryCertification: BOUNDARY_CERTIFICATION.EXACT_UPPER_BOUND,
        boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[BOUNDARY_CERTIFICATION.EXACT_UPPER_BOUND],
        isExact: true,
        highestVerifiedPassingQuantity: topProbe.quantity,
        nearestVerifiedFailingQuantity: computeNearestFailingAbove(topProbe.quantity),
        gridStep: 0,
        evaluatedPointCount: evaluatedPoints.length,
        evaluatedPoints,
        searchCoverage: {
          mode: meta.mode,
          rangeMin: 0,
          rangeMax: qTop,
          gridPoints: 1,
          gridStep: 0,
          indeterminateCount: countIndeterminate(),
          indeterminateAboveMax: 0,
          refinedInterval: null,
          isExact: true
        },
        boundaryVerification: bv
      };
    }
  }

  // Discrete mode: complete downward scan across every valid integer serving.
  if (meta.mode === 'discrete') {
    let passProbe = null;
    for (let cand = qTop; cand >= 0; cand--) {
      if (!isValidCandidateQuantity(cand, meta, bounds, upperQuantity)) continue;
      const p = probe(cand);
      if (p.isPass) {
        passProbe = p;
        break;
      }
    }

    if (!passProbe) {
      const indCount = countIndeterminate();
      const cert = indCount > 0 ? BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE : BOUNDARY_CERTIFICATION.INFEASIBLE;
      return {
        found: false,
        maxQuantity: null,
        maxProbe: null,
        boundaryCertification: cert,
        boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[cert],
        isExact: indCount === 0,
        highestVerifiedPassingQuantity: null,
        nearestVerifiedFailingQuantity: computeNearestFailingAbove(-1),
        gridStep: 1,
        evaluatedPointCount: evaluatedPoints.length,
        evaluatedPoints,
        searchCoverage: {
          mode: 'discrete',
          rangeMin: 0,
          rangeMax: qTop,
          gridPoints: evaluatedPoints.length,
          gridStep: 1,
          indeterminateCount: indCount,
          indeterminateAboveMax: indCount,
          refinedInterval: null,
          isExact: indCount === 0
        },
        boundaryVerification: null
      };
    }

    const indAbove = countIndeterminate(passProbe.quantity);
    const cert = indAbove > 0 ? BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE : BOUNDARY_CERTIFICATION.EXACT_DISCRETE_SCAN;
    const bv = buildBoundaryVerification(passProbe.quantity, passProbe);
    return {
      found: true,
      maxQuantity: passProbe.quantity,
      maxProbe: passProbe,
      boundaryCertification: cert,
      boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[cert],
      isExact: indAbove === 0,
      highestVerifiedPassingQuantity: passProbe.quantity,
      nearestVerifiedFailingQuantity: computeNearestFailingAbove(passProbe.quantity),
      gridStep: 1,
      evaluatedPointCount: evaluatedPoints.length,
      evaluatedPoints,
      searchCoverage: {
        mode: 'discrete',
        rangeMin: 0,
        rangeMax: qTop,
        gridPoints: evaluatedPoints.length,
        gridStep: 1,
        indeterminateCount: countIndeterminate(),
        indeterminateAboveMax: indAbove,
        refinedInterval: null,
        isExact: indAbove === 0
      },
      boundaryVerification: bv
    };
  }

  // Continuous mode: deterministic 16-point downward grid + non-monotonic local grid refinement.
  const gridPoints = Math.max(2, Math.floor(Number(options?.gridPoints) || DEFAULT_CONTINUOUS_GRID_POINTS));
  const gridStep = qTop > 0 ? qTop / (gridPoints - 1) : 0;
  const coarseGrid = [];
  for (let i = 0; i < gridPoints; i++) {
    const rawQ = i === gridPoints - 1 ? 0 : Math.max(0, qTop - i * gridStep);
    const roundedQ = Math.round(rawQ * 1000) / 1000;
    if (isValidCandidateQuantity(roundedQ, meta, bounds, upperQuantity)) {
      if (coarseGrid.length === 0 || Math.abs(coarseGrid[coarseGrid.length - 1] - roundedQ) > 1e-6) {
        coarseGrid.push(roundedQ);
      }
    }
  }
  if (coarseGrid.length === 0 || coarseGrid[coarseGrid.length - 1] !== 0) {
    if (isValidCandidateQuantity(0, meta, bounds, upperQuantity)) coarseGrid.push(0);
  }

  let highestPassProbe = null;
  let upperBracket = null; // smallest evaluated point strictly above highestPassProbe
  for (const q of coarseGrid) {
    const p = probe(q);
    if (p.isPass) {
      highestPassProbe = p;
      break;
    }
    upperBracket = p;
  }

  if (!highestPassProbe) {
    const indCount = countIndeterminate();
    // Even if all 16 continuous grid points fail, Stage A indicated feasibility,
    // so a discrete grid miss is NOT proof of infeasibility -> SEARCH_INCOMPLETE.
    return {
      found: false,
      maxQuantity: null,
      maxProbe: null,
      boundaryCertification: BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE,
      boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE],
      isExact: false,
      highestVerifiedPassingQuantity: null,
      nearestVerifiedFailingQuantity: computeNearestFailingAbove(-1),
      gridStep,
      evaluatedPointCount: evaluatedPoints.length,
      evaluatedPoints,
      searchCoverage: {
        mode: 'continuous',
        rangeMin: 0,
        rangeMax: qTop,
        gridPoints,
        gridStep,
        indeterminateCount: indCount,
        indeterminateAboveMax: indCount,
        refinedInterval: null,
        isExact: false
      },
      boundaryVerification: null
    };
  }

  // Refine the highest discovered passing region with bounded downward sub-grids
  // (never assuming monotonicity across the interval).
  let refinedLo = highestPassProbe.quantity;
  let refinedHi = upperBracket ? upperBracket.quantity : highestPassProbe.quantity;
  const maxRefinementRounds = 3;
  for (let round = 0; round < maxRefinementRounds && refinedHi - refinedLo > 0.15; round++) {
    const subCount = 5;
    const subStep = (refinedHi - refinedLo) / (subCount + 1);
    const subPoints = [];
    for (let sIdx = 1; sIdx <= subCount; sIdx++) {
      const candidate = Math.round((refinedHi - sIdx * subStep) * 10) / 10;
      if (candidate > refinedLo + 1e-6 && candidate < refinedHi - 1e-6 && isValidCandidateQuantity(candidate, meta, bounds, upperQuantity)) {
        if (!subPoints.includes(candidate)) subPoints.push(candidate);
      }
    }
    if (subPoints.length === 0) break;

    let roundHit = null;
    let prevAbove = upperBracket;
    for (const q of subPoints) {
      const p = probe(q);
      if (p.isPass) {
        roundHit = p;
        highestPassProbe = p;
        refinedLo = p.quantity;
        if (prevAbove) {
          upperBracket = prevAbove;
          refinedHi = prevAbove.quantity;
        }
        break;
      }
      prevAbove = p;
    }
    if (!roundHit && prevAbove) {
      upperBracket = prevAbove;
      refinedHi = prevAbove.quantity;
    }
  }

  // Snap to 0.1 precision conservatively if needed while preserving strict verification
  let finalPassProbe = highestPassProbe;
  const snappedFloor = Math.floor(highestPassProbe.quantity * 10) / 10;
  if (Math.abs(snappedFloor - highestPassProbe.quantity) > 1e-6 && isValidCandidateQuantity(snappedFloor, meta, bounds, upperQuantity)) {
    const snapProbe = probe(snappedFloor);
    if (snapProbe.isPass) finalPassProbe = snapProbe;
  }

  const bv = buildBoundaryVerification(finalPassProbe.quantity, finalPassProbe);
  const indAbove = countIndeterminate(finalPassProbe.quantity);
  const nearestFail = computeNearestFailingAbove(finalPassProbe.quantity);
  const cert = indAbove > 0
    ? BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE
    : BOUNDARY_CERTIFICATION.GRID_REFINED;

  return {
    found: true,
    maxQuantity: finalPassProbe.quantity,
    maxProbe: finalPassProbe,
    boundaryCertification: cert,
    boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[cert],
    isExact: false,
    highestVerifiedPassingQuantity: finalPassProbe.quantity,
    nearestVerifiedFailingQuantity: nearestFail,
    gridStep,
    evaluatedPointCount: evaluatedPoints.length,
    evaluatedPoints,
    searchCoverage: {
      mode: 'continuous',
      rangeMin: 0,
      rangeMax: qTop,
      gridPoints,
      gridStep,
      indeterminateCount: countIndeterminate(),
      indeterminateAboveMax: indAbove,
      refinedInterval: upperBracket ? { low: refinedLo, high: refinedHi } : null,
      isExact: false
    },
    boundaryVerification: bv
  };
}

/**
 * Evaluates a specific requested quantity using the actual production solver
 * (`solveModel`) on both the current consumption state (State A) and the
 * proposed consumption state (State B), preserving explicit optimization status,
 * isolation, and caching.
 */
function evaluateRequestedQuantityCheck(requestedQuantity, {
  baseState,
  ingredient,
  meta,
  bounds,
  threshold,
  options = {}
}) {
  const convertedMaxQtyForCheck = Number.isFinite(bounds?.userMaxServings)
    ? (meta.mode === 'discrete' ? bounds.userMaxServings : bounds.userMaxServings * meta.servingSize)
    : null;
  const evalOptions = {
    threshold,
    maxQuantity: convertedMaxQtyForCheck,
    respectBounds: options?.respectBounds !== false,
    timeout: options?.timeout,
    tolerance: options?.tolerance,
    twoStage: options?.twoStage,
    nutrientBands: options?.nutrientBands,
    microObjectives: options?.microObjectives,
    useCache: options?.useCache !== false,
    solve: options?.solve
  };
  // Note: requestedQuantity is already converted into meta.unit by validateMaxConsumptionInputs.
  const evaluated = evaluateProposedConsumption(ingredient.id, requestedQuantity, evalOptions, baseState);
  if (!evaluated.success) {
    return {
      quantity: requestedQuantity,
      unit: meta.unit,
      physicalQuantity: meta.mode === 'discrete' ? requestedQuantity * meta.servingSize : requestedQuantity,
      physicalUnit: meta.servingUnit,
      servings: meta.mode === 'discrete' ? requestedQuantity : (requestedQuantity / meta.servingSize),
      compatible: false,
      feasible: false,
      withinThreshold: false,
      withinBounds: false,
      boundViolations: [],
      totalError: Infinity,
      baselineError: null,
      projectedError: null,
      errorDelta: null,
      impact: 'unavailable',
      optimizationStatus: PREDICTION_STATUS.INVALID_INPUT,
      optimizationStatusLabel: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INVALID_INPUT],
      statusReason: evaluated.error || 'Invalid input.',
      solverStatus: null,
      certification: null,
      terminationReason: null,
      isOptimal: false,
      deviations: null,
      totals: null,
      errorDetails: null,
      perNutrientBreakdown: [],
      contributors: [],
      status: PREDICTION_STATUS.INVALID_INPUT,
      message: evaluated.error || 'Invalid input.',
      usedProductionSolver: false
    };
  }

  // Ensure bound violations reflect caller-computed bounds consistently
  const boundViolations = evaluated.boundViolations;
  const withinBounds = evaluated.withinBounds && (bounds ? boundViolations.length === 0 : true);
  return {
    quantity: evaluated.quantity,
    unit: evaluated.unit,
    physicalQuantity: evaluated.physicalQuantity,
    physicalUnit: evaluated.physicalUnit,
    servings: evaluated.servings,
    compatible: evaluated.compatible,
    feasible: evaluated.feasible,
    withinThreshold: evaluated.withinThreshold,
    withinBounds,
    boundViolations,
    totalError: evaluated.totalError,
    baselineError: evaluated.baselineError,
    projectedError: evaluated.projectedError,
    errorDelta: evaluated.errorDelta,
    impact: evaluated.impact,
    optimizationStatus: evaluated.optimizationStatus,
    optimizationStatusLabel: evaluated.optimizationStatusLabel,
    statusReason: evaluated.statusReason,
    solverStatus: evaluated.solverStatus,
    certification: evaluated.certification,
    terminationReason: evaluated.terminationReason,
    isOptimal: evaluated.isOptimal,
    isProvenOptimal: evaluated.isProvenOptimal,
    baseline: evaluated.baseline,
    proposed: evaluated.proposed,
    deviations: evaluated.deviations,
    totals: evaluated.totals,
    errorDetails: evaluated.errorDetails,
    perNutrientBreakdown: evaluated.perNutrientBreakdown,
    contributors: evaluated.formattedContributors,
    contributorDetails: evaluated.contributors,
    unknownNutrients: evaluated.unknownNutrients,
    usedProductionSolver: evaluated.usedProductionSolver,
    baselineFromCache: evaluated.baselineFromCache,
    proposedFromCache: evaluated.proposedFromCache,
    status: evaluated.status,
    message: evaluated.message
  };
}

/**
 * Unified ingredient consumption optimizer and safety validator across all
 * seven canonical nutritional dimensions (calories, protein, carbs, fat,
 * fiber, sodium, potassium).
 *
 * @param {string} foodId - Ingredient ID
 * @param {object} [options] - { threshold?, maxQuantity?, checkQuantity?, unit?, respectBounds? }
 * @param {object} [customState] - Application state (defaults to global state)
 * @returns {object} Comprehensive 3-stage optimization, breakdown, and diagnostic result
 */
export function findMaxIngredientConsumption(foodId, options = {}, customState = state) {
  const s = customState || state;
  const validation = validateMaxConsumptionInputs(foodId, options, s);
  if (!validation.valid) {
    return {
      success: false,
      status: 'INVALID_INPUT',
      error: validation.error
    };
  }

  const {
    ingredient,
    meta,
    macroCheck,
    missingTargetNutrients,
    threshold,
    requestedQuantity,
    maxQuantityConstraint,
    respectBounds,
    estimatedNutrients
  } = validation;

  const bounds = computeIngredientServingBounds(ingredient, s, meta, {
    maxQuantityConstraint,
    respectBounds
  });

  const lpThreshold = threshold > 1e-5 ? threshold - 1e-6 : threshold;
  const verifiedLimit = threshold === 0 ? 1e-6 : threshold + ERROR_TOLERANCE_EPS;

  const withRequestedCheck = (baseOutcome, fallbackFlag = false) => {
    if (requestedQuantity === null) return baseOutcome;
    const reqCheck = evaluateRequestedQuantityCheck(requestedQuantity, {
      baseState: s,
      ingredient,
      meta,
      bounds,
      threshold,
      fallbackMealMode: fallbackFlag,
      options
    });
    return {
      ...baseOutcome,
      compatible: reqCheck.compatible,
      requestedQuantity: reqCheck.quantity,
      requestedCheck: reqCheck
    };
  };

  // Fast path if upperServings is strictly 0 (e.g. availability === 'out')
  if (bounds.upperServings <= 0) {
    const diagZero = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fixedServings: 0 });
    if (!diagZero.feasible || !Number.isFinite(diagZero.totalError) || diagZero.totalError > verifiedLimit) {
      const msg = diagZero.feasible
        ? (Number.isFinite(diagZero.totalError)
          ? `No feasible solution exists within ${threshold.toFixed(2)}% error (minimum achievable error at 0 ${meta.unit} is ${diagZero.totalError.toFixed(2)}%).`
          : `No feasible solution exists: a zero-target nutritional boundary is violated at 0 ${meta.unit}.`)
        : 'Structural infeasibility: No valid diet satisfies all hard constraints.';
      const errDetails = diagZero.feasible ? diagZero.errorDetails : null;
      return withRequestedCheck({
        success: true,
        status: 'INFEASIBLE',
        feasible: false,
        compatible: false,
        ingredientId: ingredient.id,
        ingredientName: ingredient.name,
        measurementMode: meta.mode,
        unit: meta.unit,
        maxQuantity: 0,
        theoreticalMaxQuantity: 0,
        highestVerifiedPassingQuantity: null,
        nearestVerifiedFailingQuantity: null,
        gridStep: 0,
        evaluatedPointCount: 0,
        evaluatedPoints: [],
        searchCoverage: null,
        boundaryCertification: BOUNDARY_CERTIFICATION.INFEASIBLE,
        boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[BOUNDARY_CERTIFICATION.INFEASIBLE],
        isExactBoundary: true,
        boundaryVerification: null,
        rawMaxQuantity: 0,
        recommendedQuantity: null,
        equivalentServings: 0,
        rawMaxServings: 0,
        physicalQuantity: 0,
        physicalUnit: meta.servingUnit,
        servingSize: meta.servingSize,
        totalError: diagZero.feasible ? diagZero.totalError : Infinity,
        errorBeforeConsumption: diagZero.feasible ? diagZero.totalError : null,
        errorAfterConsumption: diagZero.feasible ? diagZero.totalError : null,
        errorAtMaxBeforeMin: null,
        minErrorAtMax: diagZero.feasible ? diagZero.totalError : Infinity,
        errorDelta: null,
        threshold,
        thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
        deviations: diagZero.feasible ? diagZero.deviations : null,
        errorDetails: errDetails,
        perNutrientBreakdown: diagZero.feasible ? buildSevenDimensionBreakdown(diagZero.totals, diagZero.deviations, diagZero.totals, diagZero.deviations) : [],
        contributors: diagZero.feasible ? getNutrientContributors(diagZero.deviations) : [],
        unknownNutrients: errDetails?.unknownNutrients || [],
        limitingReason: diagZero.feasible ? 'NUTRITIONAL_ERROR' : 'STRUCTURAL_INFEASIBILITY',
        limitingConstraints: diagZero.feasible ? formatNutrientContributors(diagZero.deviations) : [msg],
        tradeoffPoints: [],
        maxProducesMinError: false,
        dataNotices: diagZero.dataNotices || [],
        hasEstimates: macroCheck.hasEstimates,
        estimatedNutrients,
        missingTargetNutrients,
        isOptimal: diagZero.isOptimal,
        maxCertified: true,
        errorCertified: diagZero.isOptimal,
        solverStatus: diagZero.solverStatus,
        certification: diagZero.certification,
        terminationReason: diagZero.terminationReason,
        stageCertification: { stageA: null, stageB: { solverStatus: diagZero.solverStatus, certification: diagZero.certification, isOptimal: diagZero.isOptimal } },
        message: msg
      });
    }

    const limiting = [bounds.availCapLabel || bounds.servingBoundLabel || 'Upper quantity bound is 0.'];
    const contributors = getNutrientContributors(diagZero.deviations);
    const breakdown = buildSevenDimensionBreakdown(diagZero.totals, diagZero.deviations, diagZero.totals, diagZero.deviations);
    return withRequestedCheck({
      success: true,
      status: 'FEASIBLE',
      feasible: true,
      compatible: true,
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      maxQuantity: 0,
      theoreticalMaxQuantity: 0,
      highestVerifiedPassingQuantity: 0,
      nearestVerifiedFailingQuantity: null,
      gridStep: 0,
      evaluatedPointCount: 1,
      evaluatedPoints: [],
      searchCoverage: { mode: meta.mode, rangeMin: 0, rangeMax: 0, gridPoints: 1, gridStep: 0, indeterminateCount: 0, indeterminateAboveMax: 0, refinedInterval: null, isExact: true },
      boundaryCertification: BOUNDARY_CERTIFICATION.EXACT_UPPER_BOUND,
      boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[BOUNDARY_CERTIFICATION.EXACT_UPPER_BOUND],
      isExactBoundary: true,
      boundaryVerification: null,
      rawMaxQuantity: 0,
      recommendedQuantity: 0,
      equivalentServings: 0,
      rawMaxServings: 0,
      physicalQuantity: 0,
      physicalUnit: meta.servingUnit,
      servingSize: meta.servingSize,
      totalError: diagZero.totalError,
      errorBeforeConsumption: diagZero.totalError,
      errorAfterConsumption: diagZero.totalError,
      errorAtMaxBeforeMin: diagZero.totalError,
      minErrorAtMax: diagZero.totalError,
      errorDelta: 0,
      threshold,
      thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
      deviations: diagZero.deviations,
      errorDetails: diagZero.errorDetails,
      perNutrientBreakdown: breakdown,
      contributors,
      unknownNutrients: diagZero.errorDetails?.unknownNutrients || [],
      limitingReason: 'ZERO_UPPER_BOUND',
      limitingConstraints: limiting,
      tradeoffPoints: [{ quantity: 0, servings: 0, unit: meta.unit, feasible: true, totalError: diagZero.totalError, isOptimal: diagZero.isOptimal, label: 'Baseline / Max (0)' }],
      maxProducesMinError: true,
      dataNotices: diagZero.dataNotices || [],
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      missingTargetNutrients,
      isOptimal: diagZero.isOptimal !== false,
      maxCertified: true,
      errorCertified: diagZero.isOptimal !== false,
      solverStatus: diagZero.solverStatus ?? null,
      certification: diagZero.certification ?? null,
      terminationReason: diagZero.terminationReason ?? null,
      stageCertification: {
        stageA: { solverStatus: 'BOUND_ZERO', certification: CERTIFICATION_STATUS.PROVEN_OPTIMAL, isOptimal: true },
        stageB: { solverStatus: diagZero.solverStatus, certification: diagZero.certification, isOptimal: diagZero.isOptimal }
      },
      optimizedResult: diagZero.result
    });
  }

  // ── STAGE A: Global MILP maximization of s_target subject to 7D total_error <= threshold ──
  let fallbackMealMode = false;
  let built = buildDietMilpModel(s, {
    excludeUnrecordedIngredientId: ingredient.id,
    includeTotalErrorConstraint: lpThreshold,
    includeSevenDimErrorModel: true,
    timeout: 3000,
    tolerance: 0
  });
  attachTargetVariableToModel(built, ingredient, macroCheck, meta, bounds, {
    maximize: true,
    lpThreshold
  });

  let exec = executeMilpSolve(built.model);
  let targetVarNames = [];

  if (!exec.ok && exec.status === 'infeasible' && respectBounds && ingredient.availability !== 'out' && !bounds.isMeasuredEaten && (s.mealConstraints?.minIngredients || 0) > 0) {
    const fallback = buildFallbackMealModeModel(s, ingredient, meta, bounds, lpThreshold, {
      maximize: true,
      includeSevenDimErrorModel: true
    });
    if (fallback.targetVarNames.length > 0) {
      const fbExec = executeMilpSolve(fallback.built.model);
      if (fbExec.ok) {
        fallbackMealMode = true;
        built = fallback.built;
        exec = fbExec;
        targetVarNames = fallback.targetVarNames;
      }
    }
  }

  if (!exec.ok) {
    if (exec.status === 'unbounded' || exec.status === 'solver_error' || exec.status === 'solver_failure' || exec.status === 'invariant_violation') {
      const classifiedFailure = classifyPredictionStatus({
        feasible: false,
        solverStatus: exec.status,
        rawSolverStatus: exec.solverStatus || exec.status,
        terminationReason: exec.terminationReason,
        errors: exec.error ? [exec.error] : []
      });
      return withRequestedCheck({
        success: true,
        status: 'SOLVER_FAILURE',
        optimizationStatus: classifiedFailure.status,
        optimizationStatusLabel: classifiedFailure.label,
        statusReason: classifiedFailure.reason,
        feasible: false,
        compatible: false,
        solverStatus: exec.status,
        rawSolverStatus: exec.solverStatus || exec.status,
        certification: exec.certification ?? null,
        terminationReason: exec.terminationReason ?? null,
        isOptimal: false,
        maxCertified: false,
        errorCertified: false,
        ingredientId: ingredient.id,
        ingredientName: ingredient.name,
        measurementMode: meta.mode,
        unit: meta.unit,
        threshold,
        thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
        hasEstimates: macroCheck.hasEstimates,
        estimatedNutrients,
        missingTargetNutrients,
        error: exec.error,
        message: exec.error
      });
    }

    // Distinguish error-threshold infeasibility vs structural hard-constraint infeasibility
    let diagResult = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fallbackMealMode: false });
    if (!diagResult.feasible && respectBounds && ingredient.availability !== 'out' && !bounds.isMeasuredEaten && (s.mealConstraints?.minIngredients || 0) > 0) {
      const diagFb = runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, { fallbackMealMode: true });
      if (diagFb.feasible) diagResult = diagFb;
    }

    // Compute actual production optimized baseline (State A) so breakdown rows
    // never emit misleading "Unknown" change tags when baseline data is valid.
    const solveFnOpt = typeof options?.solve === 'function' ? options.solve : solveModel;
    const solveOptsOpt = {};
    if (typeof options?.timeout === 'number' && Number.isFinite(options.timeout) && options.timeout > 0) {
      solveOptsOpt.timeout = options.timeout;
    }
    if (typeof options?.tolerance === 'number' && Number.isFinite(options.tolerance) && options.tolerance >= 0) {
      solveOptsOpt.tolerance = options.tolerance;
    }
    if (options?.twoStage !== undefined) solveOptsOpt.twoStage = options.twoStage;
    if (options?.nutrientBands !== undefined) solveOptsOpt.nutrientBands = options.nutrientBands;
    else if (options?.microObjectives !== undefined) solveOptsOpt.microObjectives = options.microObjectives;

    const baseStateClone = cloneStateForSolver(s);
    const baseBaselineRun = runIsolatedProductionSolve(baseStateClone, {
      solveFn: solveFnOpt,
      solveOptions: solveOptsOpt,
      cacheKey: computeMscStateSignature(baseStateClone, { kind: 'baseline', solveOptions: solveOptsOpt }),
      useCache: options?.useCache !== false
    });

    const msg = diagResult.feasible
      ? (Number.isFinite(diagResult.totalError)
        ? `No feasible quantity of ${ingredient.name} keeps total nutritional error at or below ${threshold.toFixed(2)}%. Minimum achievable 7-dimension error under current constraints is ${diagResult.totalError.toFixed(2)}%.`
        : `No feasible quantity of ${ingredient.name} satisfies all configured nutritional boundaries (a zero-target boundary would be violated).`)
      : 'Structural infeasibility: No valid diet satisfies the current hard constraints (ingredient bounds, meal limits, or recorded items).';

    return withRequestedCheck({
      success: true,
      status: 'INFEASIBLE',
      optimizationStatus: PREDICTION_STATUS.INFEASIBLE,
      optimizationStatusLabel: PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INFEASIBLE],
      statusReason: msg,
      feasible: false,
      compatible: false,
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      maxQuantity: null,
      theoreticalMaxQuantity: null,
      highestVerifiedPassingQuantity: null,
      nearestVerifiedFailingQuantity: null,
      gridStep: 0,
      evaluatedPointCount: 0,
      evaluatedPoints: [],
      searchCoverage: null,
      boundaryCertification: BOUNDARY_CERTIFICATION.INFEASIBLE,
      boundaryCertificationLabel: BOUNDARY_CERTIFICATION_LABELS[BOUNDARY_CERTIFICATION.INFEASIBLE],
      isExactBoundary: true,
      boundaryVerification: null,
      rawMaxQuantity: null,
      recommendedQuantity: null,
      equivalentServings: null,
      rawMaxServings: null,
      physicalQuantity: null,
      physicalUnit: meta.servingUnit,
      servingSize: meta.servingSize,
      totalError: diagResult.feasible ? diagResult.totalError : Infinity,
      errorBeforeConsumption: baseBaselineRun.feasible && Number.isFinite(baseBaselineRun.totalError) ? baseBaselineRun.totalError : null,
      errorAfterConsumption: diagResult.feasible ? diagResult.totalError : null,
      errorAtMaxBeforeMin: null,
      minErrorAtMax: diagResult.feasible ? diagResult.totalError : Infinity,
      errorDelta: (baseBaselineRun.feasible && Number.isFinite(baseBaselineRun.totalError) && diagResult.feasible && Number.isFinite(diagResult.totalError))
        ? diagResult.totalError - baseBaselineRun.totalError
        : null,
      threshold,
      thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
      deviations: diagResult.deviations || null,
      errorDetails: diagResult.errorDetails || null,
      perNutrientBreakdown: diagResult.feasible
        ? buildSevenDimensionBreakdown(
          baseBaselineRun.feasible ? baseBaselineRun.totals : null,
          baseBaselineRun.feasible ? baseBaselineRun.deviations : null,
          diagResult.totals,
          diagResult.deviations
        )
        : [],
      contributors: diagResult.feasible ? getNutrientContributors(diagResult.deviations) : [],
      unknownNutrients: diagResult.errorDetails?.unknownNutrients || [],
      limitingReason: diagResult.feasible ? 'NUTRITIONAL_ERROR' : 'STRUCTURAL_INFEASIBILITY',
      limitingConstraints: diagResult.feasible
        ? [...formatNutrientContributors(diagResult.deviations), ...(diagResult.dataNotices || [])]
        : [msg, ...(diagResult.dataNotices || [])],
      tradeoffPoints: [],
      maxProducesMinError: false,
      dataNotices: diagResult.dataNotices || [],
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      missingTargetNutrients,
      isOptimal: diagResult.isOptimal,
      maxCertified: false,
      errorCertified: diagResult.isOptimal,
      solverStatus: exec.solverStatus ?? null,
      certification: exec.certification ?? CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      terminationReason: exec.terminationReason ?? null,
      message: msg
    });
  }

  const rawServings = fallbackMealMode
    ? targetVarNames.reduce((sum, vn) => sum + (Number(exec.raw[vn]) || 0), 0)
    : (Number(exec.raw.s_target) || 0);

  const stageARawResult = extractResults(exec.raw, built);
  const stageAFullResult = (!fallbackMealMode && rawServings > 0)
    ? buildCombinedResultWithTarget(stageARawResult, built, ingredient, macroCheck, meta, rawServings, s)
    : stageARawResult;
  const stageAError = calculateTotalError(stageAFullResult);

  const rawQuantity = meta.mode === 'discrete'
    ? Math.round(rawServings)
    : rawServings * meta.servingSize;

  const upperQuantity = Number.isFinite(bounds.upperServings)
    ? (meta.mode === 'discrete' ? Math.floor(bounds.upperServings + 1e-9) : bounds.upperServings * meta.servingSize)
    : Infinity;

  // ── STAGE B: Verify & minimize 7D error at strictly FIXED maximum quantity q* ──
  const evalCtx = {
    baseState: s,
    ingredient,
    macroCheck,
    meta,
    bounds,
    verifiedLimit,
    fallbackMealMode
  };

  let verifiedQty = null;
  let verifiedOutcome = null;

  if (meta.mode === 'discrete') {
    for (let cand = Math.max(0, Math.round(rawServings)); cand >= 0; cand--) {
      if (cand > upperQuantity) continue;
      if (bounds.minServings > 0 && cand > 0 && cand < bounds.minServings) continue;
      const ev = evaluateCandidateQuantity(cand, evalCtx);
      if (ev.verified) {
        verifiedQty = cand;
        verifiedOutcome = ev;
        break;
      }
    }
  } else {
    const candidates = [];
    const round1 = Math.round(rawQuantity * 10) / 10;
    const floor1 = Math.floor(rawQuantity * 10) / 10;

    if (round1 <= upperQuantity + 1e-9) {
      candidates.push(Math.min(round1, upperQuantity));
    }
    if (floor1 !== round1 && floor1 <= upperQuantity + 1e-9) {
      candidates.push(Math.min(floor1, upperQuantity));
    }
    if (floor1 <= 0 && rawQuantity > 0.001) {
      const floor2 = Math.floor(rawQuantity * 100) / 100;
      if (floor2 > 0 && floor2 <= upperQuantity + 1e-9) candidates.push(floor2);
      candidates.push(Math.min(rawQuantity, upperQuantity));
    }
    const floorInt = Math.floor(rawQuantity);
    if (!candidates.includes(floorInt) && floorInt >= 0 && floorInt <= upperQuantity + 1e-9) {
      candidates.push(floorInt);
    }

    for (const cand of candidates) {
      if (cand < 0) continue;
      const candServings = cand / meta.servingSize;
      if (bounds.minServings > 0 && candServings > 0 && candServings < bounds.minServings - 1e-7) continue;
      const ev = evaluateCandidateQuantity(cand, evalCtx);
      if (ev.verified) {
        verifiedQty = cand;
        verifiedOutcome = ev;
        break;
      }
    }

    // Fallback binary refinement if rounding / micro-serving boundary shifted limit below floor1
    if (!verifiedOutcome && rawQuantity > 0) {
      let lo = 0;
      let hi = Math.min(rawQuantity, upperQuantity);
      const ev0 = evaluateCandidateQuantity(0, evalCtx);
      if (ev0.verified) {
        let bestEv = ev0;
        let bestQty = 0;
        for (let iter = 0; iter < 14; iter++) {
          const mid = (lo + hi) / 2;
          const evMid = evaluateCandidateQuantity(mid, evalCtx);
          if (evMid.verified) {
            lo = mid;
            bestEv = evMid;
            bestQty = mid;
          } else {
            hi = mid;
          }
        }
        const floored = Math.floor(bestQty * 10) / 10;
        if (floored > 0) {
          const evFloored = evaluateCandidateQuantity(floored, evalCtx);
          if (evFloored.verified) {
            verifiedQty = floored;
            verifiedOutcome = evFloored;
          }
        }
        if (!verifiedOutcome) {
          verifiedQty = bestQty;
          verifiedOutcome = bestEv;
        }
      }
    }
  }

  // Last-resort safeguard: if Stage B's verification failed due to solver tolerance jitter
  // on a continuous raw optimum whose Stage A solution itself strictly satisfies verifiedLimit,
  // retain the verified raw Stage A solution at exact rawQuantity rather than discarding it.
  if (!verifiedOutcome && Number.isFinite(stageAError) && stageAError <= verifiedLimit && rawQuantity <= upperQuantity + 1e-7) {
    verifiedQty = meta.mode === 'discrete' ? Math.round(rawServings) : Math.floor(rawQuantity * 1000) / 1000;
    verifiedOutcome = {
      verified: true,
      feasible: true,
      totalError: stageAError,
      result: stageAFullResult,
      raw: exec.raw,
      diag: {
        feasible: true,
        totalError: stageAError,
        errorDetails: calculateTotalErrorDetails(stageAFullResult.combinedDeviations),
        deviations: stageAFullResult.combinedDeviations,
        totals: stageAFullResult.combinedTotals,
        isOptimal: false,
        solverStatus: 'STAGE_A_FALLBACK',
        certification: CERTIFICATION_STATUS.FEASIBLE_UNPROVEN,
        terminationReason: 'stage_b_verification_fallback',
        dataNotices: built.errorModelMeta?.notices || []
      },
      isOptimal: false,
      solverStatus: 'STAGE_A_FALLBACK',
      certification: CERTIFICATION_STATUS.FEASIBLE_UNPROVEN,
      terminationReason: 'stage_b_verification_fallback'
    };
  }

  if (!verifiedOutcome || verifiedQty === null) {
    return {
      success: true,
      status: 'SOLVER_FAILURE',
      feasible: false,
      compatible: false,
      solverStatus: 'verification_failed',
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      isOptimal: false,
      maxCertified: false,
      errorCertified: false,
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      threshold,
      thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      missingTargetNutrients,
      error: 'Could not verify a reliable feasible solution within solver tolerances.',
      message: 'Could not verify a reliable feasible solution within solver tolerances.'
    };
  }

  const theoreticalVerifiedQty = verifiedQty;
  const theoreticalVerifiedServings = meta.mode === 'discrete' ? theoreticalVerifiedQty : (theoreticalVerifiedQty / meta.servingSize);
  const theoreticalMinError = verifiedOutcome.totalError;
  const effectiveRawQuantity = Math.max(rawQuantity, theoreticalVerifiedQty);
  const effectiveRawServings = meta.mode === 'discrete' ? effectiveRawQuantity : (effectiveRawQuantity / meta.servingSize);

  // ── STAGE B2: Production-Solver-Consistent Boundary Search over [0, theoreticalVerifiedQty] ──
  // Uses the ACTUAL production solveModel() pipeline without assuming monotonicity.
  const prodSearch = searchProductionConsistentMax({
    baseState: s,
    ingredient,
    meta,
    bounds,
    threshold,
    theoreticalMaxQty: theoreticalVerifiedQty,
    upperQuantity,
    rawServings: theoreticalVerifiedServings,
    options
  });

  if (!prodSearch.found || prodSearch.maxQuantity === null) {
    const indCount = prodSearch.searchCoverage?.indeterminateCount || 0;
    const isDiscreteExactMiss = prodSearch.boundaryCertification === BOUNDARY_CERTIFICATION.INFEASIBLE;
    const baseStateClone = cloneStateForSolver(s);
    const solveFnOpt = typeof options?.solve === 'function' ? options.solve : solveModel;
    const solveOptsOpt = {};
    if (typeof options?.timeout === 'number' && Number.isFinite(options.timeout) && options.timeout > 0) solveOptsOpt.timeout = options.timeout;
    if (typeof options?.tolerance === 'number' && Number.isFinite(options.tolerance) && options.tolerance >= 0) solveOptsOpt.tolerance = options.tolerance;
    if (options?.twoStage !== undefined) solveOptsOpt.twoStage = options.twoStage;
    if (options?.nutrientBands !== undefined) solveOptsOpt.nutrientBands = options.nutrientBands;
    else if (options?.microObjectives !== undefined) solveOptsOpt.microObjectives = options.microObjectives;
    const baselineRun = runIsolatedProductionSolve(baseStateClone, {
      solveFn: solveFnOpt,
      solveOptions: solveOptsOpt,
      cacheKey: computeMscStateSignature(baseStateClone, { kind: 'baseline', solveOptions: solveOptsOpt }),
      useCache: options?.useCache !== false
    });
    const statusLabel = prodSearch.boundaryCertificationLabel;
    const msg = indCount > 0
      ? `Search incomplete: ${indCount} evaluated point(s) timed out or failed numerically while searching [0, ${formatQuantity(theoreticalVerifiedQty)} ${meta.unit}]. Theoretical min-error upper bound is ${formatQuantity(theoreticalVerifiedQty)} ${meta.unit}.`
      : (isDiscreteExactMiss
        ? `No discrete quantity in [0, ${formatQuantity(theoreticalVerifiedQty)} ${meta.unit}] satisfied the ${threshold.toFixed(2)}% error limit under the production solver objective (theoretical min-error upper bound: ${formatQuantity(theoreticalVerifiedQty)} ${meta.unit}).`
        : `No qualifying production-solver solution was found on the ${prodSearch.searchCoverage?.gridPoints || 16}-point search grid over [0, ${formatQuantity(theoreticalVerifiedQty)} ${meta.unit}] (theoretical min-error upper bound: ${formatQuantity(theoreticalVerifiedQty)} ${meta.unit}). A narrow feasible island between sampled points cannot be ruled out.`);

    return withRequestedCheck({
      success: true,
      status: isDiscreteExactMiss ? 'INFEASIBLE' : 'SEARCH_INCOMPLETE',
      optimizationStatus: isDiscreteExactMiss ? PREDICTION_STATUS.INFEASIBLE : PREDICTION_STATUS.FEASIBLE,
      optimizationStatusLabel: isDiscreteExactMiss ? PREDICTION_STATUS_LABELS[PREDICTION_STATUS.INFEASIBLE] : statusLabel,
      statusReason: msg,
      feasible: false,
      compatible: false,
      ingredientId: ingredient.id,
      ingredientName: ingredient.name,
      measurementMode: meta.mode,
      unit: meta.unit,
      maxQuantity: null,
      theoreticalMaxQuantity: theoreticalVerifiedQty,
      theoreticalMaxServings: theoreticalVerifiedServings,
      theoreticalMinError,
      highestVerifiedPassingQuantity: null,
      nearestVerifiedFailingQuantity: prodSearch.nearestVerifiedFailingQuantity,
      gridStep: prodSearch.gridStep,
      evaluatedPointCount: prodSearch.evaluatedPointCount,
      evaluatedPoints: prodSearch.evaluatedPoints,
      searchCoverage: prodSearch.searchCoverage,
      boundaryCertification: prodSearch.boundaryCertification,
      boundaryCertificationLabel: statusLabel,
      isExactBoundary: prodSearch.isExact,
      boundaryVerification: prodSearch.boundaryVerification,
      rawMaxQuantity: effectiveRawQuantity,
      recommendedQuantity: null,
      equivalentServings: null,
      rawMaxServings: effectiveRawServings,
      physicalQuantity: null,
      physicalUnit: meta.servingUnit,
      servingSize: meta.servingSize,
      totalError: Infinity,
      errorBeforeConsumption: baselineRun.feasible && Number.isFinite(baselineRun.totalError) ? baselineRun.totalError : null,
      errorAfterConsumption: null,
      errorAtMaxBeforeMin: null,
      minErrorAtMax: theoreticalMinError,
      errorDelta: null,
      threshold,
      thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
      deviations: verifiedOutcome.result.combinedDeviations,
      errorDetails: calculateTotalErrorDetails(verifiedOutcome.result.combinedDeviations),
      perNutrientBreakdown: buildSevenDimensionBreakdown(
        baselineRun.feasible ? baselineRun.totals : null,
        baselineRun.feasible ? baselineRun.deviations : null,
        verifiedOutcome.result.combinedTotals,
        verifiedOutcome.result.combinedDeviations
      ),
      contributors: getNutrientContributors(verifiedOutcome.result.combinedDeviations),
      unknownNutrients: calculateTotalErrorDetails(verifiedOutcome.result.combinedDeviations).unknownNutrients,
      limitingReason: 'PRODUCTION_OBJECTIVE_DIVERGENCE',
      limitingConstraints: [msg],
      tradeoffPoints: [],
      maxProducesMinError: false,
      dataNotices: built.errorModelMeta?.notices || [],
      hasEstimates: macroCheck.hasEstimates,
      estimatedNutrients,
      missingTargetNutrients,
      isOptimal: false,
      maxCertified: false,
      errorCertified: false,
      solverStatus: prodSearch.boundaryCertification,
      certification: CERTIFICATION_STATUS.FEASIBLE_UNPROVEN,
      terminationReason: isDiscreteExactMiss ? 'discrete_scan_exhausted' : 'search_incomplete',
      message: msg
    }, fallbackMealMode);
  }

  // Promote production-consistent max & result as headline output while preserving theoreticalMaxQuantity
  const prodMaxQty = prodSearch.maxQuantity;
  const prodMaxEv = prodSearch.maxProbe.ev;
  const verifiedServings = meta.mode === 'discrete' ? prodMaxQty : (prodMaxQty / meta.servingSize);
  const physicalQuantity = meta.mode === 'discrete' ? prodMaxQty * meta.servingSize : prodMaxQty;
  const prodResult = prodMaxEv.result || verifiedOutcome.result;
  const prodTotalError = prodMaxEv.totalError;
  const prodBaseline = prodMaxEv.baseline;

  // Stage A error before Stage B minimization (only meaningful when q_raw ≈ q*)
  const errorAtMaxBeforeMin = Math.abs(rawQuantity - prodMaxQty) <= Math.max(0.15, meta.servingSize * 0.01)
    ? stageAError
    : null;

  // ── STAGE C: Baseline (q = 0) & Tradeoff Diagnostics ──
  const baselineDiag = prodMaxQty === 0
    ? {
      feasible: prodBaseline.feasible,
      totalError: prodBaseline.totalError,
      deviations: prodBaseline.deviations,
      totals: prodBaseline.totals,
      isOptimal: prodBaseline.isOptimal,
      certification: prodBaseline.certification
    }
    : (prodBaseline.feasible
      ? {
        feasible: true,
        totalError: prodBaseline.totalError,
        deviations: prodBaseline.deviations,
        totals: prodBaseline.totals,
        isOptimal: prodBaseline.isOptimal,
        certification: prodBaseline.certification
      }
      : runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, {
        fixedServings: 0,
        fallbackMealMode
      }));

  // Keep q=0 min-error baseline for legacy tradeoffPoints while reporting actual baseline in comparison
  const zeroMinErrDiag = prodMaxQty === 0
    ? verifiedOutcome.diag
    : runMinErrorDiagnostic(s, ingredient, macroCheck, meta, bounds, {
      fixedServings: 0,
      fallbackMealMode
    });

  const errorBeforeConsumption = zeroMinErrDiag.feasible && Number.isFinite(zeroMinErrDiag.totalError)
    ? zeroMinErrDiag.totalError
    : (baselineDiag.feasible && Number.isFinite(baselineDiag.totalError) ? baselineDiag.totalError : null);
  const errorAfterConsumption = prodTotalError;
  const errorDelta = (errorBeforeConsumption !== null && Number.isFinite(errorAfterConsumption))
    ? errorAfterConsumption - errorBeforeConsumption
    : null;

  const tradeoff = buildTradeoffDiagnostics({
    baseState: s,
    ingredient,
    macroCheck,
    meta,
    bounds,
    verifiedQty: prodMaxQty,
    verifiedServings,
    verifiedMinError: prodTotalError,
    verifiedIsOptimal: prodMaxEv.isOptimal !== false,
    baselineDiag: zeroMinErrDiag,
    fallbackMealMode
  });

  const dataNotices = Array.from(new Set([
    ...(built.errorModelMeta?.notices || []),
    ...(verifiedOutcome.diag?.dataNotices || [])
  ]));

  const maxCertified = exec.isOptimal !== false && prodSearch.isExact;
  const errorCertified = prodMaxEv.isOptimal !== false;
  const isOptimalResult = maxCertified && errorCertified;

  const { limits: limitingConstraints, limitingReason } = identifyLimitingConstraints({
    baseState: s,
    ingredient,
    macroCheck,
    meta,
    bounds,
    verifiedQty: prodMaxQty,
    verifiedServings,
    verifiedResult: prodResult,
    threshold,
    fallbackMealMode,
    isOptimal: maxCertified,
    dataNotices
  });
  if (prodMaxQty < theoreticalVerifiedQty - 0.15) {
    limitingConstraints.unshift(
      `Production solver objective diverges from theoretical min-error bound: theoretical max is ${formatQuantity(theoreticalVerifiedQty)} ${meta.unit} (${theoreticalMinError.toFixed(2)}%), while production-consistent max is ${formatQuantity(prodMaxQty)} ${meta.unit} (${prodTotalError.toFixed(2)}%).`
    );
  }
  if (prodSearch.boundaryCertification === BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE) {
    limitingConstraints.unshift(
      `Search incomplete: ${prodSearch.searchCoverage.indeterminateAboveMax} higher candidate(s) timed out or failed numerically.`
    );
  }

  const optMetaSource = !maxCertified
    ? exec
    : (!errorCertified ? prodMaxEv : exec);

  const errorDetails = calculateTotalErrorDetails(prodResult.combinedDeviations);
  const breakdownBaseline = zeroMinErrDiag.feasible ? zeroMinErrDiag : baselineDiag;
  const perNutrientBreakdown = buildSevenDimensionBreakdown(
    breakdownBaseline.feasible ? breakdownBaseline.totals : null,
    breakdownBaseline.feasible ? breakdownBaseline.deviations : null,
    prodResult.combinedTotals,
    prodResult.combinedDeviations
  );
  const contributors = getNutrientContributors(prodResult.combinedDeviations);

  return withRequestedCheck({
    success: true,
    status: 'FEASIBLE',
    feasible: true,
    compatible: true,
    isOptimal: isOptimalResult,
    maxCertified,
    errorCertified,
    usedProductionSolver: true,
    solverStatus: optMetaSource.solverStatus ?? null,
    certification: optMetaSource.certification ?? null,
    terminationReason: optMetaSource.terminationReason ?? null,
    stageCertification: {
      stageA: {
        solverStatus: exec.solverStatus ?? null,
        certification: exec.certification ?? null,
        terminationReason: exec.terminationReason ?? null,
        isOptimal: exec.isOptimal !== false
      },
      stageB: {
        solverStatus: prodMaxEv.solverStatus ?? null,
        certification: prodMaxEv.certification ?? null,
        terminationReason: prodMaxEv.terminationReason ?? null,
        isOptimal: errorCertified,
        boundaryCertification: prodSearch.boundaryCertification
      }
    },
    ingredientId: ingredient.id,
    ingredientName: ingredient.name,
    measurementMode: meta.mode,
    unit: meta.unit,
    maxQuantity: prodMaxQty,
    theoreticalMaxQuantity: theoreticalVerifiedQty,
    theoreticalMaxServings: theoreticalVerifiedServings,
    theoreticalMinError,
    highestVerifiedPassingQuantity: prodSearch.highestVerifiedPassingQuantity,
    nearestVerifiedFailingQuantity: prodSearch.nearestVerifiedFailingQuantity,
    gridStep: prodSearch.gridStep,
    evaluatedPointCount: prodSearch.evaluatedPointCount,
    evaluatedPoints: prodSearch.evaluatedPoints,
    searchCoverage: prodSearch.searchCoverage,
    boundaryCertification: prodSearch.boundaryCertification,
    boundaryCertificationLabel: prodSearch.boundaryCertificationLabel,
    isExactBoundary: prodSearch.isExact,
    boundaryVerification: prodSearch.boundaryVerification,
    rawMaxQuantity: effectiveRawQuantity,
    recommendedQuantity: tradeoff.recommendedQuantity,
    recommendedError: tradeoff.recommendedError,
    maxProducesMinError: tradeoff.maxProducesMinError,
    equivalentServings: verifiedServings,
    rawMaxServings: effectiveRawServings,
    physicalQuantity,
    physicalUnit: meta.servingUnit,
    servingSize: meta.servingSize,
    totalError: errorAfterConsumption,
    errorBeforeConsumption,
    errorAfterConsumption,
    baselineOptimizedError: prodBaseline.feasible && Number.isFinite(prodBaseline.totalError) ? prodBaseline.totalError : null,
    errorAtMaxBeforeMin,
    minErrorAtMax: theoreticalMinError,
    errorDelta,
    threshold,
    thresholdScaleNote: MSC_THRESHOLD_SCALE_NOTE,
    deviations: prodResult.combinedDeviations,
    errorDetails,
    perNutrientBreakdown,
    contributors,
    unknownNutrients: errorDetails.unknownNutrients,
    limitingReason,
    limitingConstraints,
    tradeoffPoints: tradeoff.tradeoffPoints,
    dataNotices,
    hasEstimates: macroCheck.hasEstimates,
    estimatedNutrients,
    missingTargetNutrients,
    optimizedResult: prodResult
  }, fallbackMealMode);
}
