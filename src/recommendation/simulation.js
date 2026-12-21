// ══════════════════════════════════════════
// SIMULATION — Counterfactual Solver Simulator
// ══════════════════════════════════════════
// Evaluates candidate actions against a baseline MILP solve on isolated in-memory state clones.
// Guarantees 100% immutability of original application state.

import { solveModel } from '../core/solver.js';
import { compareLexObjectives } from '../core/objectives.js';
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

export function simulateCandidateLPBound(baseState, candidate, baseSolve, minThreshold = null) {
  const clonedState = cloneState(baseState);
  applyCandidateToState(clonedState, candidate);

  // Sequential relaxation matching baseline solve mode:
  // In two-stage mode, solveModel(..., { relaxIntegrality: true }) minimizes Stage 1 -> J1_LP,
  // constructs candidate's own cap stage1_cap = J1_LP + capTol, then minimizes Stage 2 -> J2_LP.
  const lpSolve = solveModel(clonedState, { validate: false, relaxIntegrality: true });

  const isCapacityType = ['INCREASE_CAPACITY', 'REDUCE_CAPACITY'].includes(candidate?.type);
  const defaultThreshold = isCapacityType ? PRECISION.OBJECTIVE_CAPACITY_EPS : PRECISION.PRUNING_EPS;
  const effectiveThreshold = typeof minThreshold === 'number' ? minThreshold : defaultThreshold;

  if (!lpSolve || !lpSolve.feasible || !lpSolve.result) {
    return {
      feasible: false,
      lowerBound: Infinity,
      maxPossibleImprovement: -Infinity,
      objectives: null,
      lexComparison: null,
      pruned: true,
      reason: 'LP_INFEASIBLE',
      effectiveThreshold,
      lpSolve: null
    };
  }

  const lpObj = lpSolve.objectives;
  const baseObj = baseSolve.objectives;
  const cmp = compareLexObjectives(lpObj, baseObj, {
    stage1: effectiveThreshold,
    stage2: effectiveThreshold
  });
  // Prune only when baseline wins or ties under the shared lexicographic comparator.
  const pruned = cmp.winner === 'b' || cmp.winner === 'tie';
  const maxPossibleImprovement = cmp.tieBroken
    ? (cmp.marginStage2 !== null ? -cmp.marginStage2 : 0)
    : -cmp.marginStage1;

  return {
    feasible: true,
    lowerBound: lpObj?.stage1 ?? Infinity,
    maxPossibleImprovement,
    objectives: lpObj,
    lexComparison: cmp,
    pruned,
    reason: pruned ? 'BOUND_BELOW_THRESHOLD' : null,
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
 * @param {object} [options] - Simulation options (minThreshold).
 * @returns {object} Simulation metrics and candidate evaluation result.
 */
export function simulateCandidate(baseState, candidate, baselineSolve = null, options = {}) {
  const baseSolve = baselineSolve || solveModel(baseState, { validate: false });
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
  const lpBound = simulateCandidateLPBound(baseState, candidate, baseSolve, minThreshold);

  candidate.stage2 = {
    evaluated: true,
    feasible: lpBound.feasible,
    lowerBound: lpBound.lowerBound,
    maxPossibleImprovement: lpBound.maxPossibleImprovement,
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
      : `LP upper bound on improvement ΔJ_max = ${lpBound.maxPossibleImprovement.toFixed(6)} < threshold ${lpBound.effectiveThreshold.toFixed(6)}`;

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
      objectivesBefore: baseSolve.objectives,
      objectivesAfter: lpBound.objectives,
      lexComparison: lpBound.lexComparison,
      stage1Improvement: (typeof baseSolve.objectives?.stage1 === 'number' && typeof lpBound.objectives?.stage1 === 'number')
        ? baseSolve.objectives.stage1 - lpBound.objectives.stage1
        : null,
      stage2Improvement: (typeof baseSolve.objectives?.stage2 === 'number' && typeof lpBound.objectives?.stage2 === 'number')
        ? baseSolve.objectives.stage2 - lpBound.objectives.stage2
        : null,
      objectiveBefore: baseSolve.objectives?.stage1 ?? Infinity,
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

  const candSolve = solveModel(clonedState, { validate: false, relaxIntegrality: false });
  const macros = ['calories', 'protein', 'carbs', 'fat'];

  // Handle infeasible exact solve
  if (!candSolve || !candSolve.feasible || !candSolve.result) {
    candidate.stage3 = {
      evaluated: true,
      feasible: false,
      objective: Infinity,
      exactImprovement: -Infinity,
      integralityGapAbs: Infinity,
      integralityGapRel: Infinity,
      prunedByBound: false
    };

    candidate.rejectionReason = {
      code: 'EXACT_INFEASIBLE',
      details: 'Stage 3 exact discrete MILP solve was infeasible'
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
      objectivesBefore: baseSolve.objectives,
      objectivesAfter: null,
      lexComparison: null,
      stage1Improvement: -Infinity,
      stage2Improvement: null,
      objectiveBefore: baseSolve.objectives?.stage1 ?? Infinity,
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

  // Compare lexicographically using the shared comparator (never mix Stage 1 and Stage 2).
  const baseObj = baseSolve.objectives;
  const candObj = candSolve.objectives;
  const exactCmp = compareLexObjectives(candObj, baseObj, {
    stage1: PRECISION.OBJECTIVE_COMPARISON_EPS,
    stage2: PRECISION.OBJECTIVE_COMPARISON_EPS
  });
  const stage1Improvement = (typeof baseObj?.stage1 === 'number' && typeof candObj?.stage1 === 'number')
    ? baseObj.stage1 - candObj.stage1
    : 0;
  const stage2Improvement = (typeof baseObj?.stage2 === 'number' && typeof candObj?.stage2 === 'number')
    ? baseObj.stage2 - candObj.stage2
    : null;
  const objBefore = exactCmp.tieBroken ? (baseObj?.stage2 ?? baseObj?.stage1) : baseObj?.stage1;
  const objAfter = exactCmp.tieBroken ? (candObj?.stage2 ?? candObj?.stage1) : candObj?.stage1;
  const objImprovement = exactCmp.tieBroken ? (stage2Improvement ?? 0) : stage1Improvement;
  const lpStage1 = lpBound.objectives?.stage1 ?? lpBound.lowerBound;
  const integralityGapAbs = (typeof candObj?.stage1 === 'number' && Number.isFinite(lpStage1))
    ? Math.max(0, candObj.stage1 - lpStage1)
    : 0;
  const integralityGapRel = integralityGapAbs / Math.max(Math.abs(candObj?.stage1 ?? 0), PRECISION.NUMERICAL_ZERO_EPS);

  candidate.stage3 = {
    evaluated: true,
    feasible: true,
    objective: objAfter,
    objectives: candObj,
    exactImprovement: objImprovement,
    stage1Improvement,
    stage2Improvement,
    lexComparison: exactCmp,
    relaxationGap: integralityGapAbs,
    integralityGapAbs,
    integralityGapRel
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

  const isMeaningful = (exactCmp.winner === 'a') || (totalNormImprovement > PRECISION.SERVING_MIN_EPS);

  return {
    candidate,
    feasible: true,
    pruned: false,
    lowerBound: lpBound.lowerBound,
    maxPossibleImprovement: lpBound.maxPossibleImprovement,
    relaxationGap: integralityGapAbs,
    integralityGapAbs,
    integralityGapRel,
    objectivesBefore: baseObj,
    objectivesAfter: candObj,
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


