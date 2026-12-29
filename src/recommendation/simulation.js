// ══════════════════════════════════════════
// SIMULATION — Counterfactual Solver Simulator
// ══════════════════════════════════════════
// Evaluates candidate actions against a baseline MILP solve on isolated in-memory state clones.
// Guarantees 100% immutability of original application state.

import { solveModel } from '../solver/solver.js';
import {
  OBJECTIVE_CERTIFICATION,
  OBJECTIVE_STATUS,
  extractObjectiveOutcome,
  compareObjectiveOutcomes
} from '../core/objectives.js';
import { PRECISION } from '../core/precision.js';

/**
 * Deep clones an application state payload.
 * @param {object} state - Application state to clone.
 * @returns {object} Isolated clone.
 */
export function cloneState(state) {
  if (!state || typeof state !== 'object') return {};
  return JSON.parse(JSON.stringify(state));
}

/**
 * Applies a candidate action mutation to an isolated in-memory state clone.
 * @param {object} stateClone - In-memory cloned state.
 * @param {object} candidate - Candidate action descriptor.
 */
export function applyCandidateToState(stateClone, candidate) {
  if (!stateClone || !candidate) return;

  if (candidate.type === 'RESTOCK') {
    const ing = stateClone.ingredients?.find(i =>
      i.id === candidate.ingredientId || i.name === candidate.ingredientName
    );
    if (ing) {
      ing.availability = candidate.to;
    } else {
      console.warn(`RESTOCK candidate ingredient not found: ${candidate.ingredientName} (id: ${candidate.ingredientId})`);
    }
  } else if (candidate.type === 'INCREASE_CAPACITY' || candidate.type === 'REDUCE_CAPACITY') {
    const ing = stateClone.ingredients?.find(i =>
      i.id === candidate.ingredientId || i.name === candidate.ingredientName
    );
    if (ing) {
      ing.maxServings = Number(candidate.to);
    } else {
      console.warn(`${candidate.type} candidate ingredient not found: ${candidate.ingredientName} (id: ${candidate.ingredientId})`);
    }
  } else if (candidate.type === 'ADD_INGREDIENT') {
    if (!stateClone.ingredients) stateClone.ingredients = [];
    const newIng = JSON.parse(JSON.stringify(candidate.candidateData || candidate.mutation?.ingredient));
    if (newIng) {
      stateClone.ingredients.push(newIng);
    }
  }
}

/**
 * Simulates the Continuous LP Relaxation of a candidate action to compute a rigorous lower bound.
 *
 * Mathematical Contract (Continuous LP Relaxation of Minimization MILP):
 *   Since continuous LP is a relaxation of discrete MILP:
 *     J*_LP <= J*_MILP
 *   Therefore, the maximum possible improvement achievable by the candidate is bounded:
 *     ΔJ_MILP = J_B - J*_MILP <= J_B - J*_LP = ΔJ_max
 *   Consequently, if ΔJ_max < ε_J, then ΔJ_MILP < ε_J is mathematically guaranteed.
 *   This provides a provably safe pruning condition:
 *     ΔJ_max < ε_J => PRUNE (candidate cannot achieve meaningful improvement in Stage 3 exact solve).
 *
 * @param {object} baseState - Base application state.
 * @param {object} candidate - Candidate action descriptor.
 * @param {object} baseSolve - Baseline MILP solve result.
 * @param {number} [minThreshold] - Objective improvement pruning threshold.
 * @returns {object} { feasible, lowerBound, maxPossibleImprovement, pruned, reason, lpSolve, effectiveThreshold }
 */
function extractMacroErrors(devs) {
  const out = {};
  ['calories', 'protein', 'carbs', 'fat'].forEach(m => {
    const d = devs?.[m];
    out[m] = (!d || d.evaluable === false || typeof d.absolute !== 'number' || !Number.isFinite(d.absolute))
      ? null
      : Math.abs(d.absolute);
  });
  return out;
}

function buildUncertaintyNote(outcome, cmp) {
  if (!outcome || !outcome.usable) {
    return outcome?.objectiveStatus === OBJECTIVE_STATUS.INFEASIBLE
      ? 'Solver proved no feasible solution exists.'
      : `Solver did not produce a usable feasible incumbent (${outcome?.solverStatus || outcome?.certification || 'UNUSABLE'}).`;
  }
  const interval = outcome.primary;
  if (!outcome.hasValidBounds || !interval?.valid) {
    return `Solver optimality was not proven (${outcome.certification}) and valid dual bounds are unavailable; comparison is unresolved.`;
  }
  if (cmp?.status === 'unresolved') {
    const lo = interval.lower.toFixed(6);
    const hi = interval.upper.toFixed(6);
    return `Optimality not proven (${outcome.certification}); objective interval [${lo}, ${hi}] overlaps comparison (${cmp.reason}).`;
  }
  if (!outcome.isProvenOptimal) {
    const lo = interval.lower.toFixed(6);
    const hi = interval.upper.toFixed(6);
    return `Feasible incumbent (${outcome.certification}) with objective interval [${lo}, ${hi}].`;
  }
  return null;
}

export function simulateCandidateLPBound(baseState, candidate, baseSolve, minThreshold = null, options = {}) {
  const solveFn = typeof options?.solve === 'function' ? options.solve : solveModel;
  const clonedState = cloneState(baseState);
  applyCandidateToState(clonedState, candidate);

  // Sequential relaxation matching baseline solve mode:
  // In two-stage mode, solveModel(..., { relaxIntegrality: true }) minimizes Stage 1 -> J1_LP,
  // constructs candidate's own cap stage1_cap = J1_LP + capTol, then minimizes Stage 2 -> J2_LP.
  const lpSolve = solveFn(clonedState, { validate: false, relaxIntegrality: true });

  const isCapacityType = ['INCREASE_CAPACITY', 'REDUCE_CAPACITY'].includes(candidate?.type);
  const defaultThreshold = isCapacityType ? PRECISION.OBJECTIVE_CAPACITY_EPS : PRECISION.PRUNING_EPS;
  const effectiveThreshold = typeof minThreshold === 'number' ? minThreshold : defaultThreshold;

  const lpOutcome = extractObjectiveOutcome(lpSolve);
  const baseOutcome = extractObjectiveOutcome(baseSolve);

  if (!lpSolve || !lpSolve.feasible || !lpSolve.result || !lpOutcome.usable) {
    const isProvenInfeasible = lpOutcome.objectiveStatus === OBJECTIVE_STATUS.INFEASIBLE;
    // Only prune on proven LP infeasibility. Timeout/numerical failure in the relaxation
    // does NOT prove the integer problem is infeasible or unpromising.
    return {
      feasible: false,
      lowerBound: isProvenInfeasible ? Infinity : null,
      maxPossibleImprovement: isProvenInfeasible ? -Infinity : Infinity,
      objectives: null,
      objectiveOutcome: lpOutcome,
      lexComparison: null,
      comparisonStatus: isProvenInfeasible ? 'proven' : 'unresolved',
      pruned: isProvenInfeasible,
      reason: isProvenInfeasible ? 'LP_INFEASIBLE' : 'LP_UNRESOLVED',
      effectiveThreshold,
      lpSolve: null
    };
  }

  // An LP relaxation only yields a rigorous lower bound when its own solve is certified optimal
  // or carries a valid dual lower bound.
  const lpPrimary = lpOutcome.primary;
  const lpHasValidLower = Boolean(lpPrimary?.valid && typeof lpPrimary.lower === 'number' && Number.isFinite(lpPrimary.lower));
  // Preserve legacy stage1 bound space when the LP relaxation is proven optimal;
  // for non-optimal single-stage solves, use the dual lower bound on the bounded active total objective.
  const lpBoundVal = lpOutcome.isProvenOptimal && typeof lpOutcome.objectives?.stage1 === 'number' && Number.isFinite(lpOutcome.objectives.stage1)
    ? lpOutcome.objectives.stage1
    : (lpHasValidLower ? lpPrimary.lower : null);
  const lpBoundSpace = (lpOutcome.isProvenOptimal && typeof lpOutcome.objectives?.stage1 === 'number')
    ? 'stage1'
    : (lpOutcome.mode === 'two_stage' ? 'stage1' : 'total');

  // If baseline is infeasible (or not provided), never prune a feasible LP relaxation.
  if (!baseSolve || !baseSolve.feasible) {
    return {
      feasible: true,
      lowerBound: lpBoundVal ?? lpPrimary?.upper ?? null,
      maxPossibleImprovement: Infinity,
      objectives: lpOutcome.objectives,
      objectiveOutcome: lpOutcome,
      lexComparison: null,
      comparisonStatus: lpHasValidLower ? 'proven' : 'unresolved',
      boundSpace: lpBoundSpace,
      pruned: false,
      reason: null,
      effectiveThreshold,
      lpSolve
    };
  }

  const isTwoStage = lpOutcome.mode === 'two_stage' || baseOutcome.mode === 'two_stage';
  // In two-stage mode, the LP relaxation builds a tighter Stage 1 cap (J1_LP + capTol <= J1_MILP + capTol),
  // so J2_LP is NOT a valid lower bound on J2_MILP. Pruning must use Stage 1 only.
  const cmp = compareObjectiveOutcomes(
    lpOutcome,
    baseOutcome,
    { stage1: effectiveThreshold, stage2: effectiveThreshold },
    isTwoStage ? { forceSpace: 'stage1' } : undefined
  );

  const baseUpper = (baseOutcome.primary?.valid && typeof baseOutcome.primary.upper === 'number')
    ? baseOutcome.primary.upper
    : (typeof baseOutcome.primary?.upper === 'number' ? baseOutcome.primary.upper : null);

  // Conservative bound-based pruning:
  // Only prune when LP has a valid lower bound, baseline has valid bounds/certification,
  // AND the comparison definitively rules out beating baseline by more than effectiveThreshold.
  // In two-stage mode, a Stage 1 tie MUST NOT prune because Stage 2 can still strictly improve.
  const stage1TieNoPrune = Boolean(isTwoStage && cmp.winner === 'tie');
  const canPruneSafely = (
    !stage1TieNoPrune &&
    lpHasValidLower &&
    baseOutcome.usable &&
    baseOutcome.hasValidBounds &&
    (cmp.status === 'proven' || cmp.status === 'separated' || cmp.status === 'within_tolerance') &&
    (isTwoStage ? cmp.winner === 'b' : (cmp.winner === 'b' || cmp.winner === 'tie'))
  );

  // Extra conservative check: if LP is strictly within [lb_B - eps, ub_B] on a non-optimal baseline,
  // it could still beat the baseline incumbent, so do NOT prune unless lpLower >= baseUpper - eps.
  const nonOptimalBaseCheck = (!baseOutcome.isProvenOptimal && lpHasValidLower && baseUpper !== null)
    ? (baseUpper - lpPrimary.lower <= effectiveThreshold)
    : true;

  // For single-stage proven-optimal solves, preserve exact legacy maxPossibleImprovement calculation.
  let maxPossibleImprovement;
  if (!lpHasValidLower || !baseOutcome.usable || !baseOutcome.hasValidBounds) {
    maxPossibleImprovement = Infinity;
  } else if (cmp.status === 'proven' || (cmp.status === 'separated' && cmp.comparedSpace === 'stage1')) {
    maxPossibleImprovement = cmp.tieBroken
      ? (cmp.marginStage2 !== null ? -cmp.marginStage2 : 0)
      : (cmp.marginStage1 !== null ? -cmp.marginStage1 : (baseUpper !== null ? baseUpper - lpPrimary.lower : Infinity));
  } else if (baseUpper !== null && lpPrimary.lower !== null) {
    // Upper bound on improvement over baseline's verified incumbent: ub_B - lb_LP.
    maxPossibleImprovement = baseUpper - lpPrimary.lower;
  } else {
    maxPossibleImprovement = Infinity;
  }

  const pruned = Boolean(canPruneSafely && nonOptimalBaseCheck);
  let reason = null;
  if (pruned) {
    reason = 'BOUND_BELOW_THRESHOLD';
  } else if (stage1TieNoPrune) {
    reason = 'STAGE1_TIE_NO_STAGE2_PRUNE';
  } else if (!lpHasValidLower || !baseOutcome.hasValidBounds || cmp.status === 'unresolved') {
    reason = 'BOUND_UNRESOLVED';
  }

  return {
    feasible: true,
    lowerBound: lpBoundVal ?? lpPrimary?.upper ?? null,
    maxPossibleImprovement,
    objectives: lpOutcome.objectives,
    objectiveOutcome: lpOutcome,
    lexComparison: cmp,
    comparisonStatus: cmp.status,
    boundSpace: lpBoundSpace,
    pruned,
    reason,
    effectiveThreshold,
    lpSolve
  };
}

/**
 * Simulates a single candidate action against a baseline solution using the 2-stage solver cascade
 * (Stage 2 LP Lower Bound -> Stage 3 Exact MILP).
 *
 * @param {object} baseState - Original application state (never mutated).
 * @param {object} candidate - Candidate action descriptor.
 * @param {object} [baselineSolve] - Precomputed baseline solve result.
 * @param {object} [options] - Simulation options (minThreshold, solve).
 * @returns {object} Simulation metrics and candidate evaluation result.
 */
export function simulateCandidate(baseState, candidate, baselineSolve = null, options = {}) {
  const solveFn = typeof options?.solve === 'function' ? options.solve : solveModel;
  const baseSolve = baselineSolve || solveFn(baseState, { validate: false });
  const baseOutcome = extractObjectiveOutcome(baseSolve);
  const targets = baseState.targets || { calories: 2000, protein: 150, carbs: 200, fat: 60 };
  const minThreshold = typeof options.minThreshold === 'number' ? options.minThreshold : null;

  // Initialize Stage 1 metadata if not already attached
  if (!candidate.stage1) {
    candidate.stage1 = {
      directionalMagnitude: 0,
      cosineAlignment: 0,
      geometricScore: 0,
      passed: true
    };
  }

  // ── Stage 2: Continuous LP Relaxation Bound ─────────────────────────
  const lpBound = simulateCandidateLPBound(baseState, candidate, baseSolve, minThreshold, { solve: solveFn });

  candidate.stage2 = {
    evaluated: true,
    feasible: lpBound.feasible,
    lowerBound: lpBound.lowerBound,
    maxPossibleImprovement: lpBound.maxPossibleImprovement,
    certification: lpBound.objectiveOutcome?.certification ?? null,
    isOptimal: Boolean(lpBound.objectiveOutcome?.isOptimal),
    comparisonStatus: lpBound.comparisonStatus ?? null,
    pruned: lpBound.pruned,
    reason: lpBound.reason,
    effectiveThreshold: lpBound.effectiveThreshold
  };

  // If Stage 2 bound proves the candidate cannot achieve sufficient improvement, skip Stage 3 exact solve
  if (lpBound.pruned) {
    candidate.stage3 = {
      evaluated: false,
      feasible: false,
      objective: Infinity,
      exactImprovement: -Infinity,
      integralityGapAbs: 0,
      integralityGapRel: 0,
      prunedByBound: true
    };

    const pruneReasonDetails = lpBound.reason === 'LP_INFEASIBLE'
      ? 'Continuous LP relaxation was infeasible'
      : `LP upper bound on improvement ΔJ_max = ${Number.isFinite(lpBound.maxPossibleImprovement) ? lpBound.maxPossibleImprovement.toFixed(6) : '∞'} <= threshold ${lpBound.effectiveThreshold.toFixed(6)}`;

    candidate.rejectionReason = {
      code: 'LP_PRUNED',
      details: pruneReasonDetails
    };

    const baseCombinedDevs = baseSolve.result?.combinedDeviations || baseSolve.result?.deviations || {};
    const baseErr = extractMacroErrors(baseCombinedDevs);

    return {
      candidate,
      feasible: lpBound.feasible,
      pruned: true,
      pruneStage: 'stage2_lp_bound',
      pruneReason: lpBound.reason,
      rejectionReason: candidate.rejectionReason,
      lowerBound: lpBound.lowerBound,
      maxPossibleImprovement: lpBound.maxPossibleImprovement,
      relaxationGap: 0,
      integralityGapAbs: 0,
      integralityGapRel: 0,
      objectivesBefore: baseOutcome.objectives || baseSolve.objectives,
      objectivesAfter: lpBound.objectives,
      objectiveOutcomeBefore: baseOutcome,
      objectiveOutcomeAfter: lpBound.objectiveOutcome,
      objectiveStatus: lpBound.objectiveOutcome?.objectiveStatus ?? OBJECTIVE_STATUS.INFEASIBLE,
      certification: lpBound.objectiveOutcome?.certification ?? OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION,
      isOptimal: Boolean(lpBound.objectiveOutcome?.isOptimal),
      isProvenOptimal: Boolean(lpBound.objectiveOutcome?.isProvenOptimal),
      comparisonStatus: lpBound.comparisonStatus ?? 'proven',
      lexComparison: lpBound.lexComparison,
      stage1Improvement: (typeof baseOutcome.stage1?.upper === 'number' && typeof lpBound.objectives?.stage1 === 'number')
        ? baseOutcome.stage1.upper - lpBound.objectives.stage1
        : null,
      stage2Improvement: (typeof baseOutcome.stage2?.upper === 'number' && typeof lpBound.objectives?.stage2 === 'number')
        ? baseOutcome.stage2.upper - lpBound.objectives.stage2
        : null,
      objectiveBefore: baseOutcome.primary?.upper ?? baseSolve.objectives?.stage1 ?? Infinity,
      objectiveAfter: lpBound.lowerBound,
      objectiveImprovement: lpBound.maxPossibleImprovement,
      calorieErrorBefore: baseErr.calories,
      calorieErrorAfter: baseErr.calories === null ? null : Infinity,
      calorieImprovement: baseErr.calories === null ? null : -Infinity,
      proteinErrorBefore: baseErr.protein,
      proteinErrorAfter: baseErr.protein === null ? null : Infinity,
      proteinImprovement: baseErr.protein === null ? null : -Infinity,
      carbErrorBefore: baseErr.carbs,
      carbErrorAfter: baseErr.carbs === null ? null : Infinity,
      carbImprovement: baseErr.carbs === null ? null : -Infinity,
      fatErrorBefore: baseErr.fat,
      fatErrorAfter: baseErr.fat === null ? null : Infinity,
      fatImprovement: baseErr.fat === null ? null : -Infinity,
      normalizedMacroImprovements: {
        calories: baseErr.calories === null ? null : -Infinity,
        protein: baseErr.protein === null ? null : -Infinity,
        carbs: baseErr.carbs === null ? null : -Infinity,
        fat: baseErr.fat === null ? null : -Infinity
      },
      totalNormalizedMacroImprovement: -Infinity,
      mealsImproved: 0,
      ingredientUsed: false,
      isMeaningful: false,
      result: null
    };
  }

  // ── Stage 3: Exact Discrete MILP Solve ─────────────────────────────
  const clonedState = cloneState(baseState);
  applyCandidateToState(clonedState, candidate);

  const candSolve = solveFn(clonedState, { validate: false, relaxIntegrality: false });
  const candOutcome = extractObjectiveOutcome(candSolve);
  const macros = ['calories', 'protein', 'carbs', 'fat'];

  // Handle infeasible or unusable exact solve (distinguish proven infeasibility from timeout/failure).
  if (!candSolve || !candSolve.feasible || !candSolve.result || !candOutcome.usable) {
    const isProvenInfeasible = candOutcome.objectiveStatus === OBJECTIVE_STATUS.INFEASIBLE;
    const rejCode = isProvenInfeasible
      ? 'EXACT_INFEASIBLE'
      : (candSolve?.solverStatus === 'TIMEOUT_NO_INCUMBENT' ? 'TIMEOUT_NO_INCUMBENT' : 'SOLVER_UNUSABLE');
    const rejDetails = isProvenInfeasible
      ? 'Stage 3 exact discrete MILP solve was proven infeasible'
      : `Stage 3 MILP solve did not return a usable feasible incumbent (${candSolve?.solverStatus || candOutcome.certification || 'UNUSABLE'})`;

    candidate.stage3 = {
      evaluated: true,
      feasible: false,
      objective: Infinity,
      exactImprovement: -Infinity,
      certification: candOutcome.certification,
      solverStatus: candSolve?.solverStatus ?? null,
      objectiveStatus: candOutcome.objectiveStatus,
      isOptimal: false,
      isProvenOptimal: false,
      integralityGapAbs: Infinity,
      integralityGapRel: Infinity,
      prunedByBound: false
    };

    candidate.rejectionReason = {
      code: rejCode,
      details: rejDetails
    };

    const baseCombinedDevs = baseSolve.result?.combinedDeviations || baseSolve.result?.deviations || {};
    const baseErr = extractMacroErrors(baseCombinedDevs);

    return {
      candidate,
      feasible: false,
      pruned: false,
      rejectionReason: candidate.rejectionReason,
      lowerBound: lpBound.lowerBound,
      maxPossibleImprovement: lpBound.maxPossibleImprovement,
      relaxationGap: Infinity,
      integralityGapAbs: Infinity,
      integralityGapRel: Infinity,
      objectivesBefore: baseOutcome.objectives || baseSolve.objectives,
      objectivesAfter: null,
      objectiveOutcomeBefore: baseOutcome,
      objectiveOutcomeAfter: candOutcome,
      objectiveStatus: candOutcome.objectiveStatus,
      certification: candOutcome.certification,
      solverStatus: candSolve?.solverStatus ?? null,
      isOptimal: false,
      isProvenOptimal: false,
      comparisonStatus: 'unresolved',
      lexComparison: null,
      stage1Improvement: -Infinity,
      stage2Improvement: null,
      objectiveBefore: baseOutcome.primary?.upper ?? baseSolve.objectives?.stage1 ?? Infinity,
      objectiveAfter: Infinity,
      objectiveImprovement: -Infinity,
      calorieErrorBefore: baseErr.calories,
      calorieErrorAfter: baseErr.calories === null ? null : Infinity,
      calorieImprovement: baseErr.calories === null ? null : -Infinity,
      proteinErrorBefore: baseErr.protein,
      proteinErrorAfter: baseErr.protein === null ? null : Infinity,
      proteinImprovement: baseErr.protein === null ? null : -Infinity,
      carbErrorBefore: baseErr.carbs,
      carbErrorAfter: baseErr.carbs === null ? null : Infinity,
      carbImprovement: baseErr.carbs === null ? null : -Infinity,
      fatErrorBefore: baseErr.fat,
      fatErrorAfter: baseErr.fat === null ? null : Infinity,
      fatImprovement: baseErr.fat === null ? null : -Infinity,
      normalizedMacroImprovements: {
        calories: baseErr.calories === null ? null : -Infinity,
        protein: baseErr.protein === null ? null : -Infinity,
        carbs: baseErr.carbs === null ? null : -Infinity,
        fat: baseErr.fat === null ? null : -Infinity
      },
      totalNormalizedMacroImprovement: -Infinity,
      mealsImproved: 0,
      ingredientUsed: false,
      isMeaningful: false,
      result: null
    };
  }

  // Compare certification-aware objective intervals (never mix Stage 1 and Stage 2,
  // and never treat a non-optimal incumbent as an exact optimum).
  const baseObj = baseOutcome.objectives || baseSolve.objectives;
  const candObj = candOutcome.objectives || candSolve.objectives;
  const exactCmp = compareObjectiveOutcomes(candOutcome, baseOutcome, {
    stage1: PRECISION.OBJECTIVE_COMPARISON_EPS,
    stage2: PRECISION.OBJECTIVE_COMPARISON_EPS
  });
  const stage1Improvement = (typeof baseObj?.stage1 === 'number' && typeof candObj?.stage1 === 'number')
    ? baseObj.stage1 - candObj.stage1
    : null;
  const stage2Improvement = (typeof baseObj?.stage2 === 'number' && typeof candObj?.stage2 === 'number')
    ? baseObj.stage2 - candObj.stage2
    : null;
  const useTotalSpace = exactCmp.comparedSpace === 'total';
  const objBefore = exactCmp.tieBroken
    ? (baseObj?.stage2 ?? baseObj?.stage1)
    : (useTotalSpace ? baseOutcome.total?.upper : baseObj?.stage1);
  const objAfter = exactCmp.tieBroken
    ? (candObj?.stage2 ?? candObj?.stage1)
    : (useTotalSpace ? candOutcome.total?.upper : candObj?.stage1);
  const objImprovement = (typeof objBefore === 'number' && typeof objAfter === 'number')
    ? objBefore - objAfter
    : (exactCmp.tieBroken ? (stage2Improvement ?? null) : stage1Improvement);
  const comparisonStatus = exactCmp.status; // 'proven' | 'separated' | 'within_tolerance' | 'unresolved'
  const isUnresolved = comparisonStatus === 'unresolved';
  const lpStage1 = lpBound.boundSpace === 'stage1'
    ? (lpBound.objectives?.stage1 ?? lpBound.lowerBound)
    : null;
  const integralityGapIsUpperBound = !candOutcome.isProvenOptimal;
  const integralityGapAbs = (typeof candObj?.stage1 === 'number' && typeof lpStage1 === 'number' && Number.isFinite(lpStage1) && lpBound.objectiveOutcome?.hasValidBounds)
    ? Math.max(0, candObj.stage1 - lpStage1)
    : null;
  const integralityGapRel = (integralityGapAbs !== null && typeof candObj?.stage1 === 'number')
    ? integralityGapAbs / Math.max(Math.abs(candObj.stage1), PRECISION.NUMERICAL_ZERO_EPS)
    : null;
  const uncertaintyNote = buildUncertaintyNote(candOutcome, exactCmp) ||
    (!baseOutcome.isProvenOptimal ? `Baseline ${buildUncertaintyNote(baseOutcome, exactCmp)}` : null);

  candidate.stage3 = {
    evaluated: true,
    feasible: true,
    objective: objAfter,
    objectives: candObj,
    objectiveInterval: candOutcome.primary,
    objectiveStatus: candOutcome.objectiveStatus,
    certification: candOutcome.certification,
    solverStatus: candSolve.solverStatus ?? null,
    terminationReason: candSolve.terminationReason ?? null,
    isOptimal: candOutcome.isOptimal,
    isProvenOptimal: candOutcome.isProvenOptimal,
    bestBound: candOutcome.primary?.lower ?? null,
    hasValidBounds: candOutcome.hasValidBounds,
    absoluteGap: candSolve.absoluteGap ?? candOutcome.primary?.gap ?? null,
    relativeGap: candSolve.relativeGap ?? null,
    remainingOpenNodes: candOutcome.remainingOpenNodes,
    exactImprovement: objImprovement,
    stage1Improvement,
    stage2Improvement,
    comparisonStatus,
    lexComparison: exactCmp,
    relaxationGap: integralityGapAbs,
    integralityGapAbs,
    integralityGapRel,
    integralityGapIsUpperBound,
    uncertaintyNote
  };

  // Macro deviations and improvements against ORIGINAL full-day targets (combinedDeviations)
  const baseDevs = baseSolve.result?.combinedDeviations || baseSolve.result?.deviations || {};
  const candDevs = candSolve.result?.combinedDeviations || candSolve.result?.deviations || {};
  const baseErr = extractMacroErrors(baseDevs);
  const candErr = extractMacroErrors(candDevs);

  const macroMetrics = {};
  const normImprovements = {};
  let totalNormImprovement = 0;

  macros.forEach(m => {
    const errBefore = baseErr[m];
    const errAfter = candErr[m];
    if (errBefore === null || errAfter === null) {
      // D5: unevaluable nutrient is never imputed or penalized
      macroMetrics[m] = { before: errBefore, after: errAfter, improvement: null };
      normImprovements[m] = null;
      return;
    }
    const improvement = errBefore - errAfter;
    const tgt = targets[m] > 0 ? targets[m] : 100;
    const normImp = improvement / tgt;

    macroMetrics[m] = {
      before: errBefore,
      after: errAfter,
      improvement
    };
    normImprovements[m] = normImp;
    totalNormImprovement += normImp;
  });

  // Calculate meal allocation improvements
  let mealsImproved = 0;
  const baseMeals = baseSolve.result?.mealResults || [];
  const candMeals = candSolve.result?.mealResults || [];

  baseMeals.forEach((bm, idx) => {
    const cm = candMeals[idx];
    if (!cm) return;
    const baseMealDev = Math.abs(bm.calDeviation || 0);
    const candMealDev = Math.abs(cm.calDeviation || 0);
    if (candMealDev < baseMealDev - 0.5) {
      mealsImproved++;
    }
  });

  // Check if candidate ingredient was actively utilized in the solved candidate meal plan
  let ingredientUsed = false;
  candMeals.forEach(m => {
    (m.items || []).forEach(it => {
      if ((candidate.ingredientId && it.id === candidate.ingredientId) ||
          (candidate.ingredientName && it.name === candidate.ingredientName)) {
        if (it.servings > PRECISION.SERVING_MIN_EPS || it.quantity > PRECISION.MACRO_MATERIALITY_EPS) {
          ingredientUsed = true;
        }
      }
    });
  });

  const isMeaningful = (
    (exactCmp.winner === 'a' && (comparisonStatus === 'proven' || comparisonStatus === 'separated')) ||
    (isUnresolved && typeof objImprovement === 'number' && objImprovement > PRECISION.OBJECTIVE_EPS) ||
    (totalNormImprovement > PRECISION.SERVING_MIN_EPS)
  );

  return {
    candidate,
    feasible: true,
    pruned: false,
    lowerBound: lpBound.lowerBound,
    maxPossibleImprovement: lpBound.maxPossibleImprovement,
    relaxationGap: integralityGapAbs,
    integralityGapAbs,
    integralityGapRel,
    integralityGapIsUpperBound,
    objectivesBefore: baseObj,
    objectivesAfter: candObj,
    objectiveOutcomeBefore: baseOutcome,
    objectiveOutcomeAfter: candOutcome,
    objectiveInterval: candOutcome.primary,
    objectiveStatus: candOutcome.objectiveStatus,
    certification: candOutcome.certification,
    solverStatus: candSolve.solverStatus ?? null,
    isOptimal: candOutcome.isOptimal,
    isProvenOptimal: candOutcome.isProvenOptimal,
    hasValidBounds: candOutcome.hasValidBounds,
    remainingOpenNodes: candOutcome.remainingOpenNodes,
    comparisonStatus,
    isUnresolved,
    uncertaintyNote,
    lexComparison: exactCmp,
    stage1Improvement,
    stage2Improvement,
    objectiveBefore: objBefore,
    objectiveAfter: objAfter,
    objectiveImprovement: objImprovement,
    calorieErrorBefore: macroMetrics.calories.before,
    calorieErrorAfter: macroMetrics.calories.after,
    calorieImprovement: macroMetrics.calories.improvement,
    proteinErrorBefore: macroMetrics.protein.before,
    proteinErrorAfter: macroMetrics.protein.after,
    proteinImprovement: macroMetrics.protein.improvement,
    carbErrorBefore: macroMetrics.carbs.before,
    carbErrorAfter: macroMetrics.carbs.after,
    carbImprovement: macroMetrics.carbs.improvement,
    fatErrorBefore: macroMetrics.fat.before,
    fatErrorAfter: macroMetrics.fat.after,
    fatImprovement: macroMetrics.fat.improvement,
    normalizedMacroImprovements: normImprovements,
    totalNormalizedMacroImprovement: totalNormImprovement,
    mealsImproved,
    ingredientUsed,
    isMeaningful,
    result: candSolve.result
  };
}

/**
 * Evaluates an array of candidates sequentially against the baseline state.
 * @param {object} baseState - Application state.
 * @param {Array<object>} candidates - List of candidate actions.
 * @param {object} [baselineSolve] - Optional precomputed baseline solve.
 * @param {object} [options] - Options (minThreshold).
 * @returns {Array<object>} List of evaluated simulation outcomes.
 */
export function simulateCandidates(baseState, candidates, baselineSolve = null, options = {}) {
  const baseSolve = baselineSolve || solveModel(baseState, { validate: false });
  const results = [];

  for (const candidate of candidates) {
    const simResult = simulateCandidate(baseState, candidate, baseSolve, options);
    results.push(simResult);
  }

  return results;
}

/**
 * Async version of simulateCandidates that yields to the event loop between solves
 * to prevent the browser UI from freezing.
 * @param {object} baseState - Application state.
 * @param {Array<object>} candidates - List of candidate actions.
 * @param {object} [baselineSolve] - Optional precomputed baseline solve.
 * @param {function} [onProgress] - Optional callback(completed, total) called after each solve.
 * @param {object} [options] - Options (minThreshold).
 * @returns {Promise<Array<object>>} List of evaluated simulation outcomes.
 */
export async function simulateCandidatesAsync(baseState, candidates, baselineSolve = null, onProgress = null, options = {}) {
  const baseSolve = baselineSolve || solveModel(baseState, { validate: false });
  const results = [];
  const total = candidates.length;

  for (let i = 0; i < total; i++) {
    const simResult = simulateCandidate(baseState, candidates[i], baseSolve, options);
    results.push(simResult);

    if (onProgress) onProgress(i + 1, total);

    // Yield to the event loop every candidate so the browser stays responsive
    if (i < total - 1) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  return results;
}


