// ══════════════════════════════════════════
// RECOMMENDATION — Orchestrator & Action Application
// ══════════════════════════════════════════

import { generateStateFingerprint, ensureId } from '../core/state.js';
import { solveModel, Optimization } from '../core/solver.js';
import { Persistence } from '../io/persistence.js';
import { generateCandidates } from './candidates.js';
import { simulateCandidates, simulateCandidatesAsync } from './simulation.js';
import { rankRecommendations, computeSigmoidScore } from './scoring.js';
import { getGroceryRecommendations, createSolverMarginalEvaluator } from './grocery.js';

export { getGroceryRecommendations, createSolverMarginalEvaluator };

function formatResult(ranked, stateFingerprint, baselineSolve, candidateCount, allSimResults = [], groceryRecs = []) {
  const formattedRecommendations = ranked.map(r => {
    const rawDeltaJ = r.objectiveImprovement ?? 0;
    const sigmoidScore = computeSigmoidScore(rawDeltaJ);

    return {
      id: r.candidate.id,
      type: r.candidate.type,
      ingredientId: r.candidate.ingredientId,
      ingredientName: r.candidate.ingredientName,
      label: r.candidate.label,
      from: r.candidate.from,
      to: r.candidate.to,
      deltaServings: r.candidate.deltaServings ?? (typeof r.candidate.to === 'number' && typeof r.candidate.from === 'number' ? r.candidate.to - r.candidate.from : 0),
      mutation: r.candidate.mutation,
      candidateData: r.candidate.candidateData || null,
      score: sigmoidScore,
      normalizedScore: sigmoidScore,
      lowerBound: r.lowerBound,
      maxPossibleImprovement: r.maxPossibleImprovement,
      relaxationGap: r.relaxationGap ?? 0,
      integralityGapAbs: r.integralityGapAbs ?? r.relaxationGap ?? 0,
      integralityGapRel: r.integralityGapRel ?? 0,
      objectivesBefore: r.objectivesBefore || null,
      objectivesAfter: r.objectivesAfter || null,
      lexComparison: r.lexComparison || null,
      stage1Improvement: r.stage1Improvement ?? null,
      stage2Improvement: r.stage2Improvement ?? null,
      objectiveBefore: r.objectiveBefore,
      objectiveAfter: r.objectiveAfter,
      objectiveImprovement: rawDeltaJ,
      calorieImprovement: r.calorieImprovement,
      proteinImprovement: r.proteinImprovement,
      carbImprovement: r.carbImprovement,
      fatImprovement: r.fatImprovement,
      totalNormalizedMacroImprovement: r.totalNormalizedMacroImprovement,
      mealsImproved: r.mealsImproved,
      ingredientUsed: r.ingredientUsed,
      stage1: r.candidate.stage1 || null,
      stage2: r.candidate.stage2 || null,
      stage3: r.candidate.stage3 || null,
      stateFingerprint
    };
  });

  const lpPrunedCount = allSimResults.filter(s => s.pruned).length;
  const exactSolvedCount = allSimResults.filter(s => s.candidate?.stage3?.evaluated).length;
  const winningRec = formattedRecommendations[0] || null;

  // Formulate natural language explainability
  let winnerExplanation = null;
  if (winningRec) {
    const macroDetails = [];
    if (typeof winningRec.calorieImprovement === 'number' && Math.abs(winningRec.calorieImprovement) >= 0.5) {
      macroDetails.push(`${winningRec.calorieImprovement > 0 ? 'reduced' : 'shifted'} calorie error by ${Math.abs(winningRec.calorieImprovement).toFixed(1)} kcal`);
    }
    if (typeof winningRec.proteinImprovement === 'number' && Math.abs(winningRec.proteinImprovement) >= 0.1) {
      macroDetails.push(`${winningRec.proteinImprovement > 0 ? 'reduced' : 'shifted'} protein error by ${Math.abs(winningRec.proteinImprovement).toFixed(1)}g`);
    }
    if (typeof winningRec.carbImprovement === 'number' && Math.abs(winningRec.carbImprovement) >= 0.1) {
      macroDetails.push(`carb error by ${Math.abs(winningRec.carbImprovement).toFixed(1)}g`);
    }
    if (typeof winningRec.fatImprovement === 'number' && Math.abs(winningRec.fatImprovement) >= 0.1) {
      macroDetails.push(`fat error by ${Math.abs(winningRec.fatImprovement).toFixed(1)}g`);
    }
    const macroStr = macroDetails.length > 0 ? ` (${macroDetails.join(', ')})` : '';
    const mealStr = winningRec.mealsImproved > 0 ? ` while improving balance across ${winningRec.mealsImproved} meal${winningRec.mealsImproved === 1 ? '' : 's'}` : '';

    winnerExplanation = `#1 ${winningRec.label} ranked first with the highest raw objective improvement (ΔJ = +${winningRec.objectiveImprovement.toFixed(6)}, impact score: ${(winningRec.normalizedScore * 100).toFixed(0)}%)${macroStr}${mealStr}.`;
  } else {
    winnerExplanation = 'No candidate actions produced a meaningful positive objective improvement over the current baseline state.';
  }

  // Formulate structured rejection reasons for all non-winning / pruned alternatives
  const winningId = winningRec?.id || null;
  const rejections = [];

  allSimResults.forEach(sim => {
    const cand = sim.candidate;
    if (!cand) return;
    if (cand.id === winningId) return;

    let stage = 'Unknown';
    let reasonCode = cand.rejectionReason?.code || 'REJECTED';
    let reasonDetails = cand.rejectionReason?.details || '';

    if (sim.pruned) {
      stage = 'Stage 2 (LP Relaxation Bound)';
      reasonCode = cand.rejectionReason?.code || 'LP_PRUNED';
      reasonDetails = cand.rejectionReason?.details || `Theoretical upper bound ΔJ_max = ${(sim.maxPossibleImprovement || 0).toFixed(6)} < threshold`;
    } else if (sim.feasible === false) {
      stage = 'Stage 3 (Exact MILP)';
      reasonCode = 'EXACT_INFEASIBLE';
      reasonDetails = 'Exact discrete optimization solve was infeasible';
    } else if (sim.ingredientUsed === false && !['INCREASE_CAPACITY', 'REDUCE_CAPACITY'].includes(cand.type)) {
      stage = 'Stage 3 (Eligibility)';
      reasonCode = 'UNUTILIZED';
      reasonDetails = 'Ingredient was not utilized in the solved meal plan (0 servings allocated)';
    } else if (reasonCode === 'DOMINATED') {
      stage = 'Scoring (Pareto Dominance)';
      reasonDetails = cand.rejectionReason?.details || 'Mathematically dominated by a superior candidate';
    } else if (reasonCode === 'DUPLICATE') {
      stage = 'Scoring (Deduplication)';
      reasonDetails = cand.rejectionReason?.details || 'Duplicate counterfactual outcome; superseded by minimal action';
    } else if (reasonCode === 'SUB_THRESHOLD') {
      stage = 'Scoring (Eligibility)';
      reasonDetails = cand.rejectionReason?.details || `Objective improvement ΔJ = ${(sim.objectiveImprovement || 0).toFixed(6)} below meaningful threshold`;
    } else {
      // Survived and eligible, but ranked lower than winner
      stage = 'Final Ranking';
      reasonCode = 'LOWER_OBJECTIVE_IMPROVEMENT';
      reasonDetails = `Achieved ΔJ = +${(sim.objectiveImprovement || 0).toFixed(6)} (lower than winning action ΔJ = +${(winningRec?.objectiveImprovement || 0).toFixed(6)})`;
    }

    rejections.push({
      candidateId: cand.id,
      label: cand.label,
      type: cand.type,
      stage,
      reasonCode,
      reasonDetails
    });
  });

  return {
    stateFingerprint,
    timestamp: Date.now(),
    candidatesEvaluated: candidateCount,
    auditTrail: {
      stage1Candidates: candidateCount,
      stage2LPEvaluated: allSimResults.length,
      stage2BoundPruned: lpPrunedCount,
      stage3ExactSolved: exactSolvedCount,
      eligibleRecommendations: ranked.length,
      winnerExplanation,
      rejections
    },
    baselineSummary: {
      feasible: baselineSolve.feasible,
      objective: baselineSolve.objectives?.stage1 ?? null,
      objectives: baselineSolve.objectives || null,
      totals: baselineSolve.result?.combinedTotals || baselineSolve.result?.totals || null,
      deviations: baselineSolve.result?.combinedDeviations || baselineSolve.result?.deviations || null,
      optimizerTotals: baselineSolve.result?.totals || null
    },
    planAdjustments: formattedRecommendations,
    groceryRecommendations: groceryRecs,
    recommendations: formattedRecommendations,
    rawSimulations: allSimResults
  };
}

/**
 * Runs end-to-end counterfactual analysis and generates top recommendations (synchronous).
 * @param {object} state - Application state.
 * @param {object} [options] - Options (limit, groceryLimit, candidatePool, planOnly).
 * @returns {object} Recommendation analysis result including fingerprint, planAdjustments, and groceryRecommendations.
 */
export function getRecommendations(state, options = {}) {
  const stateFingerprint = generateStateFingerprint(state);
  const baselineSolve = solveModel(state, { validate: false });

  const planOnly = options.planOnly ?? true;
  const candidates = generateCandidates(state, { ...options, baselineSolve, planOnly });
  const simResults = simulateCandidates(state, candidates, baselineSolve, options);
  const ranked = rankRecommendations(simResults, options);

  const groceryLimit = typeof options.groceryLimit === 'number' ? options.groceryLimit : 5;
  const groceryRecs = getGroceryRecommendations(state, { ...options, limit: groceryLimit });

  return formatResult(ranked, stateFingerprint, baselineSolve, candidates.length, simResults, groceryRecs);
}

/**
 * Async version of getRecommendations that yields to the event loop between solves.
 * Prevents the browser UI from freezing during analysis.
 * @param {object} state - Application state.
 * @param {object} [options] - Options (limit, groceryLimit, candidatePool, onProgress, planOnly).
 * @returns {Promise<object>} Recommendation analysis result.
 */
export async function getRecommendationsAsync(state, options = {}) {
  const stateFingerprint = generateStateFingerprint(state);
  const baselineSolve = solveModel(state, { validate: false });
  const planOnly = options.planOnly ?? true;
  const candidates = generateCandidates(state, { ...options, baselineSolve, planOnly });

  const simResults = await simulateCandidatesAsync(
    state, candidates, baselineSolve, options.onProgress || null, options
  );

  const ranked = rankRecommendations(simResults, options);

  const groceryLimit = typeof options.groceryLimit === 'number' ? options.groceryLimit : 5;
  const groceryRecs = getGroceryRecommendations(state, { ...options, limit: groceryLimit });

  return formatResult(ranked, stateFingerprint, baselineSolve, candidates.length, simResults, groceryRecs);
}

/**
 * Safely applies a recommendation to application state with fingerprint staleness validation.
 *
 * Transactional Invariant:
 *   1. Fingerprint is validated BEFORE any mutation (rejecting stale recommendations).
 *   2. State is mutated strictly according to the candidate specification.
 *   3. Solver re-solves on the mutated state.
 *   4. State is persisted and new fingerprint is returned.
 *
 * @param {object} targetState - State to mutate.
 * @param {object} recommendation - Recommendation object to apply.
 * @param {object} [options] - Options (autoSolve: boolean, autoPersist: boolean).
 * @returns {object} Application outcome ({ success, error, newFingerprint }).
 */
export function applyRecommendation(targetState, recommendation, options = {}) {
  if (!targetState || !recommendation) {
    return {
      success: false,
      error: 'INVALID_ARGUMENTS',
      message: 'State and recommendation objects are required.'
    };
  }

  // Fingerprint freshness check (MUST happen before any mutation)
  const currentFp = generateStateFingerprint(targetState);
  if (recommendation.stateFingerprint && recommendation.stateFingerprint !== currentFp) {
    return {
      success: false,
      error: 'STALE_FINGERPRINT',
      message: 'Recommendation was generated against a previous state. Please re-analyze before applying.'
    };
  }

  // Apply exact state mutation
  if (recommendation.type === 'RESTOCK' || recommendation.type === 'GROCERY_RESTOCK') {
    const targetId = recommendation.ingredientId || recommendation.candidateData?.ingredientId;
    const targetName = recommendation.ingredientName || recommendation.candidateData?.ingredientName || recommendation.name;

    const ing = targetState.ingredients?.find(i =>
      (targetId && i.id === targetId) || (targetName && i.name && i.name.toLowerCase() === targetName.toLowerCase())
    );
    if (!ing) {
      // If item is not in targetState ingredients, add it if data is present
      if (recommendation.candidateData || recommendation.isPoolItem) {
        if (!targetState.ingredients) targetState.ingredients = [];
        const source = recommendation.candidateData || recommendation;
        const newIng = {
          id: targetId || `ing_${targetState.ingredients.length}`,
          name: targetName || 'New Ingredient',
          servingSize: source.servingSize || 100,
          unit: source.unit || 'g',
          calories: source.calories || 0,
          protein: source.protein || 0,
          carbs: source.carbs || 0,
          fat: source.fat || 0,
          minServings: 0,
          maxServings: 5,
          quantityMode: 'continuous',
          availability: 'normal'
        };
        ensureId(newIng, 'ing');
        targetState.ingredients.push(newIng);
      } else {
        return { success: false, error: 'INGREDIENT_NOT_FOUND', message: `Ingredient ${targetName} not found in state.` };
      }
    } else {
      ing.availability = recommendation.to || 'normal';
    }
  } else if (recommendation.type === 'INCREASE_CAPACITY' || recommendation.type === 'REDUCE_CAPACITY') {
    const targetId = recommendation.ingredientId || recommendation.candidateData?.ingredientId;
    const targetName = recommendation.ingredientName || recommendation.candidateData?.ingredientName || recommendation.name;
    const ing = targetState.ingredients?.find(i =>
      (targetId && i.id === targetId) || (targetName && i.name && i.name.toLowerCase() === targetName.toLowerCase())
    );
    if (!ing) {
      return { success: false, error: 'INGREDIENT_NOT_FOUND', message: `Ingredient ${recommendation.ingredientName} not found in state.` };
    }
    ing.maxServings = Number(recommendation.to);
  } else if (recommendation.type === 'ADD_INGREDIENT') {
    if (!targetState.ingredients) targetState.ingredients = [];
    const sourceIng = recommendation.candidateData || recommendation.mutation?.ingredient;
    if (!sourceIng) {
      return { success: false, error: 'MISSING_INGREDIENT_DATA', message: 'Candidate ingredient payload is missing.' };
    }
    const newIng = JSON.parse(JSON.stringify(sourceIng));
    ensureId(newIng, 'ing');
    targetState.ingredients.push(newIng);
  } else {
    return { success: false, error: 'UNKNOWN_TYPE', message: `Unknown recommendation type: ${recommendation.type}. Supported types: RESTOCK, GROCERY_RESTOCK, INCREASE_CAPACITY, REDUCE_CAPACITY, ADD_INGREDIENT` };
  }

  // Re-solve on the new mutated state
  if (options.autoSolve !== false && typeof Optimization !== 'undefined' && typeof Optimization.solve === 'function') {
    Optimization.solve({ preserveActuals: true });
  }

  // Persist
  if (options.autoPersist !== false && typeof Persistence !== 'undefined' && typeof Persistence.save === 'function') {
    Persistence.save();
  }

  const newFingerprint = generateStateFingerprint(targetState);
  return {
    success: true,
    state: targetState,
    newFingerprint
  };
}
