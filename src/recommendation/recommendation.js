// ══════════════════════════════════════════
// RECOMMENDATION — Orchestrator & Action Application
// ══════════════════════════════════════════

import { generateStateFingerprint, ensureId } from '../core/state.js';
import { solveModel, Optimization } from '../solver/solver.js';
import { extractObjectiveOutcome } from '../core/objectives.js';
import { StateStorage } from '../io/saveState.js';
import { generateCandidates } from './candidates.js';
import { simulateCandidate, simulateCandidates, simulateCandidatesAsync } from './simulation.js';
import { rankRecommendations, computeSigmoidScore, isCandidateEligible } from './scoring.js';
import { computeGapChanges, closesMaterialGap, foodAmount } from './payoff.js';
import { PRECISION } from '../core/precision.js';
import { getGroceryRecommendations, createSolverMarginalEvaluator } from './grocery.js';
import { restockCandidates, selectGroceries } from './restock.js';

export { getGroceryRecommendations, createSolverMarginalEvaluator };

function formatInterval(interval) {
  if (!interval || typeof interval.upper !== 'number' || !Number.isFinite(interval.upper)) {
    return 'unavailable';
  }
  if (!interval.valid || typeof interval.lower !== 'number' || !Number.isFinite(interval.lower)) {
    return `[bound unavailable, ${interval.upper.toFixed(6)}]`;
  }
  if (interval.exact) {
    return `${interval.upper.toFixed(6)}`;
  }
  return `[${interval.lower.toFixed(6)}, ${interval.upper.toFixed(6)}]`;
}

export function formatResult(ranked, stateFingerprint, baselineSolve, candidateCount, allSimResults = [], groceryRecs = []) {
  const baselineOutcome = extractObjectiveOutcome(baselineSolve);
  const formattedRecommendations = ranked.map(r => {
    const rawDeltaJ = (typeof r.objectiveImprovement === 'number' && Number.isFinite(r.objectiveImprovement))
      ? r.objectiveImprovement
      : null;
    const isUnresolved = Boolean(r.isUnresolved || r.comparisonStatus === 'unresolved' || r.rankingCertainty === 'unresolved');
    const sigmoidScore = (rawDeltaJ !== null && !isUnresolved) ? computeSigmoidScore(rawDeltaJ) : 0;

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
      relaxationGap: r.relaxationGap ?? null,
      integralityGapAbs: r.integralityGapAbs ?? r.relaxationGap ?? null,
      integralityGapRel: r.integralityGapRel ?? null,
      integralityGapIsUpperBound: Boolean(r.integralityGapIsUpperBound),
      objectivesBefore: r.objectivesBefore || null,
      objectivesAfter: r.objectivesAfter || null,
      objectiveInterval: r.objectiveInterval || null,
      objectiveStatus: r.objectiveStatus || null,
      certification: r.certification || null,
      solverStatus: r.solverStatus || null,
      isOptimal: r.isOptimal !== undefined ? Boolean(r.isOptimal) : null,
      isProvenOptimal: r.isProvenOptimal !== undefined ? Boolean(r.isProvenOptimal) : null,
      hasValidBounds: r.hasValidBounds !== undefined ? Boolean(r.hasValidBounds) : null,
      remainingOpenNodes: r.remainingOpenNodes ?? null,
      comparisonStatus: r.comparisonStatus || null,
      isUnresolved,
      rankingCertainty: r.rankingCertainty || (isUnresolved ? 'unresolved' : (r.isProvenOptimal ? 'proven' : 'separated_non_optimal')),
      unresolvedWith: Array.isArray(r.unresolvedWith) ? r.unresolvedWith : [],
      uncertaintyNote: r.uncertaintyNote || null,
      lexComparison: r.lexComparison || null,
      stage1Improvement: r.stage1Improvement ?? null,
      stage2Improvement: r.stage2Improvement ?? null,
      objectiveBefore: r.objectiveBefore,
      objectiveAfter: r.objectiveAfter,
      objectiveImprovement: isUnresolved ? null : rawDeltaJ,
      observedDeltaJ: rawDeltaJ,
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
  const timedOutCandidatesCount = allSimResults.filter(s =>
    s.certification === 'FEASIBLE_TIMEOUT' || s.solverStatus === 'TIMEOUT_NO_INCUMBENT'
  ).length;
  const unusableCandidatesCount = allSimResults.filter(s =>
    s.feasible === false && !s.pruned && (s.objectiveStatus === 'unusable' || s.candidate?.rejectionReason?.code === 'SOLVER_UNUSABLE' || s.candidate?.rejectionReason?.code === 'TIMEOUT_NO_INCUMBENT')
  ).length;
  const unresolvedComparisonsCount = formattedRecommendations.filter(r => r.isUnresolved).length;
  const winningRec = formattedRecommendations[0] || null;
  const hasAnyUncertainty = Boolean(
    !baselineOutcome.isProvenOptimal ||
    unresolvedComparisonsCount > 0 ||
    formattedRecommendations.some(r => r.isProvenOptimal === false || r.rankingCertainty !== 'proven')
  );
  const rankingCertainty = formattedRecommendations.length === 0
    ? (baselineOutcome.isProvenOptimal ? 'proven' : 'unresolved')
    : (formattedRecommendations.some(r => r.isUnresolved || r.rankingCertainty === 'unresolved')
      ? 'unresolved'
      : (formattedRecommendations.some(r => r.rankingCertainty === 'separated_non_optimal' || r.isProvenOptimal === false)
        ? 'separated_non_optimal'
        : (baselineOutcome.isProvenOptimal ? 'proven' : 'unresolved')));

  // Formulate natural language explainability without overstating solver certainty.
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
    const deltaText = winningRec.observedDeltaJ !== null
      ? `${winningRec.observedDeltaJ >= 0 ? '+' : ''}${winningRec.observedDeltaJ.toFixed(6)}`
      : 'unavailable';

    if (winningRec.isUnresolved || winningRec.rankingCertainty === 'unresolved') {
      const peerNote = winningRec.unresolvedWith.length > 0
        ? ` Comparison against [${winningRec.unresolvedWith.join(', ')}] is unresolved`
        : ' Comparison against the baseline is unresolved';
      winnerExplanation = `Ranking unresolved: ${winningRec.label} has the best observed feasible incumbent (observed ΔJ = ${deltaText}, objective ${formatInterval(winningRec.objectiveInterval)}, cert=${winningRec.certification || 'UNKNOWN'}).${peerNote} because solver optimality was not proven and objective intervals overlap or bounds are unavailable.${macroStr}${mealStr}`;
    } else if (winningRec.rankingCertainty === 'separated_non_optimal' || winningRec.isProvenOptimal === false) {
      winnerExplanation = `#1 ${winningRec.label} is separated ahead of lower-ranked candidates based on non-overlapping objective intervals (observed ΔJ = ${deltaText}, objective ${formatInterval(winningRec.objectiveInterval)}, cert=${winningRec.certification || 'UNKNOWN'}; exact optimum within interval not proven)${macroStr}${mealStr}.`;
    } else {
      winnerExplanation = `#1 ${winningRec.label} ranked first with the highest raw objective improvement (ΔJ = +${winningRec.objectiveImprovement.toFixed(6)}, impact score: ${(winningRec.normalizedScore * 100).toFixed(0)}%)${macroStr}${mealStr}.`;
    }
  } else {
    winnerExplanation = baselineOutcome.isProvenOptimal
      ? 'No candidate actions produced a meaningful positive objective improvement over the current baseline state.'
      : `No eligible plan adjustments returned. Baseline solve optimality was not proven (${baselineOutcome.certification}).`;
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
      const isUnusable = sim.objectiveStatus === 'unusable' || reasonCode === 'TIMEOUT_NO_INCUMBENT' || reasonCode === 'SOLVER_UNUSABLE';
      stage = isUnusable ? 'Stage 3 (Solver Non-Convergence / Failure)' : 'Stage 3 (Exact MILP)';
      if (isUnusable) {
        reasonCode = reasonCode === 'TIMEOUT_NO_INCUMBENT' ? 'TIMEOUT_NO_INCUMBENT' : 'SOLVER_UNUSABLE';
        reasonDetails = cand.rejectionReason?.details || `Solver did not return a usable feasible incumbent (${sim.solverStatus || sim.certification || 'UNUSABLE'})`;
      } else {
        reasonCode = 'EXACT_INFEASIBLE';
        reasonDetails = 'Exact discrete optimization solve was proven infeasible';
      }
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
    } else if (reasonCode === 'UNRESOLVED_COMPARISON') {
      stage = 'Scoring (Uncertainty)';
      reasonDetails = cand.rejectionReason?.details || 'Objective comparison is unresolved due to non-optimal termination or missing bounds';
    } else if (reasonCode === 'SUB_THRESHOLD') {
      stage = 'Scoring (Eligibility)';
      reasonDetails = cand.rejectionReason?.details || `Objective improvement ΔJ = ${(typeof sim.objectiveImprovement === 'number' ? sim.objectiveImprovement : 0).toFixed(6)} below meaningful threshold`;
    } else if (reasonCode === 'OMITTED_BY_LIMIT') {
      stage = 'Final Ranking (Result Limit)';
      reasonDetails = cand.rejectionReason?.details || 'Passed eligibility, dominance, and deduplication, but was omitted by the configured result limit';
    } else {
      const matchedRec = formattedRecommendations.find(r => r.id === cand.id);
      if (!matchedRec) {
        // Eligible survivor not present in formattedRecommendations was omitted by result limit —
        // never misclassify it as losing on objective.
        stage = 'Final Ranking (Result Limit)';
        reasonCode = 'OMITTED_BY_LIMIT';
        reasonDetails = 'Passed eligibility, dominance, and deduplication, but was omitted by the configured result limit';
      } else if (winningRec && winningRec.unresolvedWith.includes(cand.id)) {
        stage = 'Final Ranking (Unresolved)';
        reasonCode = 'UNRESOLVED_COMPARISON';
        reasonDetails = `Comparison against ${winningRec.label} is unresolved (objective ${formatInterval(matchedRec.objectiveInterval)} vs ${formatInterval(winningRec.objectiveInterval)})`;
      } else if (matchedRec.rankingCertainty === 'separated_non_optimal' || winningRec?.isProvenOptimal === false) {
        stage = 'Final Ranking (Interval-Separated)';
        reasonCode = 'INTERVAL_BEHIND_WINNER';
        reasonDetails = `Objective interval ${formatInterval(matchedRec.objectiveInterval)} lies strictly above ${winningRec ? formatInterval(winningRec.objectiveInterval) : 'winner'} (exact optima within intervals not proven)`;
      } else {
        // Survived and eligible, but ranked lower than winner
        stage = 'Final Ranking';
        reasonCode = 'LOWER_OBJECTIVE_IMPROVEMENT';
        reasonDetails = `Achieved ΔJ = +${(sim.objectiveImprovement || 0).toFixed(6)} (lower than winning action ΔJ = +${(winningRec?.objectiveImprovement || 0).toFixed(6)})`;
      }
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
      timedOutCandidatesCount,
      unusableCandidatesCount,
      unresolvedComparisonsCount,
      hasUncertainty: hasAnyUncertainty,
      rankingCertainty,
      eligibleRecommendations: ranked.length,
      winnerExplanation,
      rejections
    },
    baselineSummary: {
      feasible: baselineSolve.feasible,
      objective: baselineSolve.objectives?.stage1 ?? null,
      objectives: baselineSolve.objectives || null,
      objectiveStatus: baselineOutcome.objectiveStatus,
      objectiveInterval: baselineOutcome.primary,
      certification: baselineOutcome.certification,
      solverStatus: baselineSolve.solverStatus ?? null,
      isOptimal: baselineOutcome.isOptimal,
      isProvenOptimal: baselineOutcome.isProvenOptimal,
      bestBound: baselineOutcome.primary?.lower ?? null,
      remainingOpenNodes: baselineOutcome.remainingOpenNodes,
      totals: baselineSolve.result?.combinedTotals || baselineSolve.result?.totals || null,
      deviations: baselineSolve.result?.combinedDeviations || baselineSolve.result?.deviations || null,
      optimizerTotals: baselineSolve.result?.totals || null,
      result: baselineSolve.result || null
    },
    planAdjustments: formattedRecommendations,
    groceryRecommendations: groceryRecs,
    recommendations: formattedRecommendations,
    rawSimulations: allSimResults
  };
}

/**
 * Makes capacity cards match what the person would do. An increase must have them eating
 * more of that food, raises its limit only as far as that needs, and every card must close
 * a target gap worth naming. `all` feeds the audit trail; `rankable` feeds ranking.
 */
function refineCapacityResults(state, baselineSolve, simResults, options) {
  const rankable = [];
  const all = simResults.map(original => {
    let sim = original;
    const type = sim.candidate?.type;
    if (!['INCREASE_CAPACITY', 'REDUCE_CAPACITY'].includes(type) || !sim.result || !isCandidateEligible(sim)) {
      rankable.push(sim);
      return sim;
    }
    const reject = details => {
      sim.candidate.rejectionReason = { code: 'SUB_THRESHOLD', details };
      return sim;
    };
    if (type === 'INCREASE_CAPACITY') {
      const { ingredientId, ingredientName, from, to } = sim.candidate;
      const used = foodAmount(sim.result, ingredientId).servings;
      const usedNow = foodAmount(baselineSolve.result, ingredientId).servings;
      if (used <= Math.max(from, usedNow) + PRECISION.SERVING_MIN_EPS) {
        return reject('The gain does not come from eating more of this food');
      }
      const needed = Math.ceil(used - PRECISION.SERVING_MIN_EPS);
      if (needed < to) {
        const delta = needed - from;
        const tight = simulateCandidate(state, {
          ...sim.candidate,
          id: `capacity_${ingredientId || ingredientName}_${needed}`,
          to: needed,
          deltaServings: delta,
          label: `Increase ${ingredientName} by ${delta} serving${delta === 1 ? '' : 's'} (from ${from} to ${needed})`,
          mutation: { field: 'maxServings', value: needed }
        }, baselineSolve, options);
        if (
          isCandidateEligible(tight) &&
          tight.result &&
          foodAmount(tight.result, ingredientId).servings > Math.max(from, usedNow) + PRECISION.SERVING_MIN_EPS
        ) {
          sim = tight;
        }
      }
    }
    const totals = solve => solve?.combinedTotals || solve?.totals || null;
    const changes = computeGapChanges(totals(baselineSolve.result), totals(sim.result), state);
    if (changes.length && !closesMaterialGap(changes)) {
      return reject('No target gap closes by at least 1% of its target');
    }
    rankable.push(sim);
    return sim;
  });
  return { all, rankable };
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
  const { all: simResults, rankable } = refineCapacityResults(
    state, baselineSolve, simulateCandidates(state, candidates, baselineSolve, options), options
  );
  const ranked = rankRecommendations(rankable, options);

  const groceryLimit = typeof options.groceryLimit === 'number' ? options.groceryLimit : 5;
  const groceries = groceryLimit > 0 ? restockCandidates(state, options) : [];
  const groceryRecs = selectGroceries(
    state, baselineSolve, simulateCandidates(state, groceries, baselineSolve, options), groceryLimit
  );

  return {
    ...formatResult(ranked, stateFingerprint, baselineSolve, candidates.length, simResults, groceryRecs),
    groceryChecked: groceries.length
  };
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

  const { all: simResults, rankable } = refineCapacityResults(state, baselineSolve, await simulateCandidatesAsync(
    state, candidates, baselineSolve, options.onProgress || null, options
  ), options);

  const ranked = rankRecommendations(rankable, options);

  const groceryLimit = typeof options.groceryLimit === 'number' ? options.groceryLimit : 5;
  const groceries = groceryLimit > 0 ? restockCandidates(state, options) : [];
  const groceryRecs = selectGroceries(state, baselineSolve, await simulateCandidatesAsync(
    state, groceries, baselineSolve, options.onProgress || null, options
  ), groceryLimit);

  return {
    ...formatResult(ranked, stateFingerprint, baselineSolve, candidates.length, simResults, groceryRecs),
    groceryChecked: groceries.length
  };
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
  if (options.autoPersist !== false && typeof StateStorage !== 'undefined' && typeof StateStorage.save === 'function') {
    StateStorage.save();
  }

  const newFingerprint = generateStateFingerprint(targetState);
  return {
    success: true,
    state: targetState,
    newFingerprint
  };
}
