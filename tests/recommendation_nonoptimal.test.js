// ══════════════════════════════════════════════════════════════════
// REGRESSION TESTS: NON-OPTIMAL MILP OUTCOMES IN RECOMMENDATIONS
// ══════════════════════════════════════════════════════════════════

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OBJECTIVE_CERTIFICATION,
  OBJECTIVE_STATUS,
  extractObjectiveOutcome,
  compareObjectiveIntervals,
  compareObjectiveOutcomes
} from '../src/core/objectives.js';
import {
  simulateCandidate,
  simulateCandidateLPBound
} from '../src/recommendation/simulation.js';
import {
  isCandidateEligible,
  isCandidateDominated,
  pruneDominatedCandidates,
  rankRecommendations
} from '../src/recommendation/scoring.js';
import {
  createSolverMarginalEvaluator,
  getGroceryRecommendations,
  scoreIngredientGroceryUtility
} from '../src/recommendation/grocery.js';
import { formatResult } from '../src/recommendation/recommendation.js';
import { UI } from '../src/ui/render.js';
import { formatGroceryCardSolverMeta } from '../src/ui/recommendationsFormat.js';
import { generateStateFingerprint } from '../src/core/state.js';

function makeResult(stage1Dev = 0, calErr = 0, ingId = 'ing_a', ingName = 'Food A', servings = 1) {
  return {
    mealResults: [
      {
        id: 'm1',
        name: 'Meal 1',
        calDeviation: 0,
        items: [{ id: ingId, name: ingName, servings, quantity: servings * 100 }]
      }
    ],
    totals: { calories: 2000 - calErr, protein: 150, carbs: 200, fat: 60 },
    combinedTotals: { calories: 2000 - calErr, protein: 150, carbs: 200, fat: 60 },
    combinedDeviations: {
      calories: { absolute: -calErr, percentage: -calErr / 20, evaluable: true },
      protein: { absolute: 0, percentage: 0, evaluable: true },
      carbs: { absolute: 0, percentage: 0, evaluable: true },
      fat: { absolute: 0, percentage: 0, evaluable: true }
    },
    objective: stage1Dev
  };
}

function makeOptimalSolve({ stage1 = 0.5, stage2 = 0.01, mode = 'single_stage', calErr = 20, ingId = 'ing_a', ingName = 'Food A' } = {}) {
  const total = stage1 + stage2;
  return {
    feasible: true,
    hasFeasibleIncumbent: true,
    isOptimal: true,
    isProvenOptimal: true,
    certification: OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL,
    solverStatus: 'PROVEN_OPTIMAL',
    terminationReason: 'TREE_EXHAUSTED',
    bestBound: mode === 'two_stage' ? stage1 : total,
    absoluteGap: 0,
    relativeGap: 0,
    remainingOpenNodes: 0,
    objectives: {
      mode,
      stage1,
      stage2,
      total,
      activeSolveObjective: mode === 'two_stage' ? stage2 : total,
      comparableToStage1Cap: mode === 'two_stage',
      fellBackToStage1: false
    },
    twoStage: mode === 'two_stage'
      ? {
          enabled: true,
          limitingStage: 'both',
          stage1: {
            ok: true,
            hasIncumbent: true,
            certification: 'PROVEN_OPTIMAL',
            isOptimal: true,
            isProvenOptimal: true,
            objective: stage1,
            bestBound: stage1,
            remainingOpenNodes: 0
          },
          stage2: {
            ok: true,
            hasIncumbent: true,
            certification: 'PROVEN_OPTIMAL',
            isOptimal: true,
            isProvenOptimal: true,
            objective: stage2,
            bestBound: stage2,
            remainingOpenNodes: 0
          }
        }
      : undefined,
    result: makeResult(stage1, calErr, ingId, ingName)
  };
}

function makeTimeoutSolve({
  stage1 = 0.5,
  stage2 = 0.01,
  bestBound = 0.3,
  mode = 'single_stage',
  calErr = 20,
  ingId = 'ing_a',
  ingName = 'Food A',
  openNodes = 42,
  omitStage1Meta = false
} = {}) {
  const total = stage1 + stage2;
  return {
    feasible: true,
    hasFeasibleIncumbent: true,
    isOptimal: false,
    isProvenOptimal: false,
    certification: OBJECTIVE_CERTIFICATION.FEASIBLE_TIMEOUT,
    solverStatus: 'FEASIBLE_TIMEOUT',
    terminationReason: 'TIMEOUT',
    bestBound,
    absoluteGap: (typeof bestBound === 'number' && Number.isFinite(bestBound)) ? (mode === 'two_stage' ? stage1 - bestBound : total - bestBound) : null,
    relativeGap: null,
    remainingOpenNodes: openNodes,
    objectives: {
      mode,
      stage1,
      stage2,
      total,
      activeSolveObjective: mode === 'two_stage' ? stage2 : total,
      comparableToStage1Cap: mode === 'two_stage',
      fellBackToStage1: false
    },
    twoStage: (mode === 'two_stage' && !omitStage1Meta)
      ? {
          enabled: true,
          limitingStage: 'stage1',
          stage1: {
            ok: true,
            hasIncumbent: true,
            certification: 'FEASIBLE_TIMEOUT',
            isOptimal: false,
            isProvenOptimal: false,
            objective: stage1,
            bestBound,
            remainingOpenNodes: openNodes
          },
          stage2: {
            ok: true,
            hasIncumbent: true,
            certification: 'PROVEN_OPTIMAL',
            isOptimal: true,
            isProvenOptimal: true,
            objective: stage2,
            bestBound: stage2,
            remainingOpenNodes: 0
          }
        }
      : undefined,
    result: makeResult(stage1, calErr, ingId, ingName)
  };
}

function makeInfeasibleSolve() {
  return {
    feasible: false,
    hasFeasibleIncumbent: false,
    isProvenInfeasible: true,
    isOptimal: false,
    isProvenOptimal: false,
    certification: OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION,
    solverStatus: 'INFEASIBLE',
    terminationReason: 'INFEASIBLE',
    objectives: null,
    result: null
  };
}

function makeUnusableSolve(solverStatus = 'TIMEOUT_NO_INCUMBENT') {
  return {
    feasible: false,
    hasFeasibleIncumbent: false,
    isProvenInfeasible: false,
    isOptimal: false,
    isProvenOptimal: false,
    certification: OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION,
    solverStatus,
    terminationReason: solverStatus,
    objectives: null,
    result: null
  };
}

const baseState = {
  targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 },
  meals: [{ id: 'm1', name: 'Meal 1', pct: 100 }],
  ingredients: [
    { id: 'ing_a', name: 'Food A', servingSize: 100, unit: 'g', calories: 200, protein: 20, carbs: 20, fat: 5, availability: 'low', maxServings: 5 },
    { id: 'ing_b', name: 'Food B', servingSize: 100, unit: 'g', calories: 150, protein: 30, carbs: 0, fat: 2, availability: 'low', maxServings: 5 }
  ]
};

function makeCand(id, ingId = 'ing_a', name = 'Food A') {
  return {
    id,
    type: 'RESTOCK',
    ingredientId: ingId,
    ingredientName: name,
    from: 'low',
    to: 'normal',
    label: `Restock ${name}`
  };
}

test('two proven-optimal candidates produce exact comparison, dominance, and ranking', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const candSolveA = makeOptimalSolve({ stage1: 0.4, stage2: 0.0, calErr: 40, ingId: 'ing_a', ingName: 'Food A' });
  const candSolveB = makeOptimalSolve({ stage1: 0.6, stage2: 0.0, calErr: 60, ingId: 'ing_b', ingName: 'Food B' });

  const simA = simulateCandidate(baseState, makeCand('cand_a', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.3, stage2: 0 }) : candSolveA)
  });
  const simB = simulateCandidate(baseState, makeCand('cand_b', 'ing_b', 'Food B'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.5, stage2: 0 }) : candSolveB)
  });

  assert.equal(simA.comparisonStatus, 'proven');
  assert.equal(simA.isProvenOptimal, true);
  assert.equal(simA.isUnresolved, false);
  assert.equal(isCandidateDominated(simB, simA), true);
  assert.equal(isCandidateDominated(simA, simB), false);

  const ranked = rankRecommendations([simB, simA]);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].candidate.id, 'cand_a');
  assert.equal(ranked[0].rankingCertainty, 'proven');
  assert.deepEqual(ranked[0].unresolvedWith, []);
});

test('one optimal and one timed-out candidate: separated optimal wins', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const optSolve = makeOptimalSolve({ stage1: 0.3, stage2: 0.0, calErr: 30, ingId: 'ing_a', ingName: 'Food A' });
  const toSolve = makeTimeoutSolve({ stage1: 0.6, stage2: 0.0, bestBound: 0.45, calErr: 50, ingId: 'ing_b', ingName: 'Food B' });

  const simOpt = simulateCandidate(baseState, makeCand('opt_a', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.25, stage2: 0 }) : optSolve)
  });
  const simTo = simulateCandidate(baseState, makeCand('to_b', 'ing_b', 'Food B'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.4, stage2: 0 }) : toSolve)
  });

  assert.equal(simTo.feasible, true);
  assert.equal(simTo.isOptimal, false);
  assert.equal(simTo.certification, OBJECTIVE_CERTIFICATION.FEASIBLE_TIMEOUT);
  // [0.3, 0.3] strictly beats [0.45, 0.6]
  assert.equal(isCandidateDominated(simTo, simOpt), true);
  assert.equal(isCandidateDominated(simOpt, simTo), false);

  const ranked = rankRecommendations([simTo, simOpt]);
  assert.equal(ranked[0].candidate.id, 'opt_a');
});

test('one optimal and one timed-out candidate: separated timeout strictly beats optimal', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const optSolve = makeOptimalSolve({ stage1: 0.6, stage2: 0.0, calErr: 60, ingId: 'ing_a', ingName: 'Food A' });
  // Timeout incumbent 0.45 with valid lower bound 0.25 -> entire interval [0.25, 0.45] < 0.6
  const toSolve = makeTimeoutSolve({ stage1: 0.45, stage2: 0.0, bestBound: 0.25, calErr: 40, ingId: 'ing_b', ingName: 'Food B' });

  const simOpt = simulateCandidate(baseState, makeCand('opt_a', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.55, stage2: 0 }) : optSolve)
  });
  const simTo = simulateCandidate(baseState, makeCand('to_b', 'ing_b', 'Food B'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.2, stage2: 0 }) : toSolve)
  });

  assert.equal(simTo.comparisonStatus, 'separated');
  assert.equal(isCandidateDominated(simOpt, simTo), true);
  const ranked = rankRecommendations([simOpt, simTo]);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].candidate.id, 'to_b');
  assert.equal(ranked[0].rankingCertainty, 'separated_non_optimal');
});

test('one optimal and one timed-out candidate: overlapping intervals are unresolved and preserve both', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const optSolve = makeOptimalSolve({ stage1: 0.5, stage2: 0.0, calErr: 50, ingId: 'ing_a', ingName: 'Food A' });
  // Timeout incumbent 0.60 with valid lower bound 0.30 -> overlaps optimal 0.50!
  const toSolve = makeTimeoutSolve({ stage1: 0.6, stage2: 0.0, bestBound: 0.3, calErr: 60, ingId: 'ing_b', ingName: 'Food B' });

  const simOpt = simulateCandidate(baseState, makeCand('opt_a', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.45, stage2: 0 }) : optSolve)
  });
  const simTo = simulateCandidate(baseState, makeCand('to_b', 'ing_b', 'Food B'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.25, stage2: 0 }) : toSolve)
  });

  assert.equal(isCandidateDominated(simTo, simOpt), false);
  assert.equal(isCandidateDominated(simOpt, simTo), false);
  assert.equal(pruneDominatedCandidates([simOpt, simTo]).length, 2);

  const ranked = rankRecommendations([simTo, simOpt]);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].rankingCertainty, 'unresolved');
  assert.equal(ranked[1].rankingCertainty, 'unresolved');
  assert.deepEqual(ranked.find(r => r.candidate.id === 'opt_a').unresolvedWith, ['to_b']);
  assert.deepEqual(ranked.find(r => r.candidate.id === 'to_b').unresolvedWith, ['opt_a']);
});

test('two timed-out candidates with clearly separated intervals rank definitively while marked non-optimal', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const toA = makeTimeoutSolve({ stage1: 0.35, stage2: 0.0, bestBound: 0.2, calErr: 35, ingId: 'ing_a', ingName: 'Food A' });
  const toB = makeTimeoutSolve({ stage1: 0.7, stage2: 0.0, bestBound: 0.5, calErr: 70, ingId: 'ing_b', ingName: 'Food B' });

  const simA = simulateCandidate(baseState, makeCand('to_a', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.15, stage2: 0 }) : toA)
  });
  const simB = simulateCandidate(baseState, makeCand('to_b', 'ing_b', 'Food B'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.45, stage2: 0 }) : toB)
  });

  // [0.20, 0.35] strictly below [0.50, 0.70]
  assert.equal(isCandidateDominated(simB, simA), true);
  assert.equal(isCandidateDominated(simA, simB), false);

  const ranked = rankRecommendations([simB, simA]);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].candidate.id, 'to_a');
  assert.equal(ranked[0].rankingCertainty, 'separated_non_optimal');
  assert.equal(ranked[0].isProvenOptimal, false);
});

test('two timed-out candidates with overlapping intervals are never pruned, dominated, or deduplicated', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  // Same incumbent value 0.50, overlapping bounds [0.20, 0.50] and [0.30, 0.50] on same ingredient
  const toA = makeTimeoutSolve({ stage1: 0.5, stage2: 0.0, bestBound: 0.2, calErr: 50, ingId: 'ing_a', ingName: 'Food A' });
  const toB = makeTimeoutSolve({ stage1: 0.5, stage2: 0.0, bestBound: 0.3, calErr: 50, ingId: 'ing_a', ingName: 'Food A' });

  const simA = simulateCandidate(baseState, makeCand('to_a', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.1, stage2: 0 }) : toA)
  });
  const simB = simulateCandidate(baseState, makeCand('to_b', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.2, stage2: 0 }) : toB)
  });

  assert.equal(isCandidateDominated(simA, simB), false);
  assert.equal(isCandidateDominated(simB, simA), false);

  const ranked = rankRecommendations([simA, simB]);
  assert.equal(ranked.length, 2, 'overlapping non-optimal candidates must not be deduplicated or dominated');
  assert.equal(ranked[0].rankingCertainty, 'unresolved');
  assert.equal(ranked[1].rankingCertainty, 'unresolved');
  assert.deepEqual(ranked[0].unresolvedWith.sort(), ['to_b'].sort());
  assert.deepEqual(ranked[1].unresolvedWith.sort(), ['to_a'].sort());
});

test('timed-out candidate with missing, NaN, or inverted bound is always unresolved', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const optSolve = makeOptimalSolve({ stage1: 0.6, stage2: 0.0, calErr: 60, ingId: 'ing_b', ingName: 'Food B' });

  for (const badBound of [null, undefined, Number.NaN, 0.9 /* inverted > 0.4 */]) {
    const toBad = makeTimeoutSolve({ stage1: 0.4, stage2: 0.0, bestBound: badBound, calErr: 40, ingId: 'ing_a', ingName: 'Food A' });
    if (badBound === undefined) delete toBad.bestBound;
    const simBad = simulateCandidate(baseState, makeCand('to_bad', 'ing_a', 'Food A'), base, {
      solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.2, stage2: 0 }) : toBad)
    });
    const simOpt = simulateCandidate(baseState, makeCand('opt_b', 'ing_b', 'Food B'), base, {
      solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.55, stage2: 0 }) : optSolve)
    });

    assert.equal(simBad.hasValidBounds, false, `badBound=${String(badBound)} must mark hasValidBounds=false`);
    assert.equal(simBad.comparisonStatus, 'unresolved', `badBound=${String(badBound)} must be unresolved`);
    assert.equal(simBad.isUnresolved, true);
    assert.equal(isCandidateEligible(simBad), true, 'feasible unresolved candidate with better incumbent should be preserved');
    assert.equal(isCandidateDominated(simBad, simOpt), false);
    assert.equal(isCandidateDominated(simOpt, simBad), false);

    const ranked = rankRecommendations([simOpt, simBad]);
    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].rankingCertainty, 'unresolved');
    assert.equal(ranked[1].rankingCertainty, 'unresolved');
  }
});

test('infeasible and unusable solver outcomes are distinguished and never treated as optimal', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });

  const simInf = simulateCandidate(baseState, makeCand('inf_cand'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.4, stage2: 0 }) : makeInfeasibleSolve())
  });
  assert.equal(simInf.feasible, false);
  assert.equal(simInf.objectiveStatus, OBJECTIVE_STATUS.INFEASIBLE);
  assert.equal(simInf.candidate.rejectionReason.code, 'EXACT_INFEASIBLE');

  for (const badStatus of ['TIMEOUT_NO_INCUMBENT', 'CYCLE_DETECTED', 'NUMERICAL_FAILURE']) {
    const simBad = simulateCandidate(baseState, makeCand(`bad_${badStatus}`), base, {
      solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.4, stage2: 0 }) : makeUnusableSolve(badStatus))
    });
    assert.equal(simBad.feasible, false);
    assert.equal(simBad.objectiveStatus, OBJECTIVE_STATUS.UNUSABLE);
    assert.notEqual(simBad.candidate.rejectionReason.code, 'EXACT_INFEASIBLE');
  }

  // LP relaxation timeout without incumbent must NOT prune as LP_INFEASIBLE.
  const lpTimeoutRes = simulateCandidateLPBound(baseState, makeCand('lp_to'), base, 0.0001, {
    solve: () => makeUnusableSolve('TIMEOUT_NO_INCUMBENT')
  });
  assert.equal(lpTimeoutRes.pruned, false);
  assert.equal(lpTimeoutRes.reason, 'LP_UNRESOLVED');
  assert.equal(lpTimeoutRes.comparisonStatus, 'unresolved');
});

test('LP pruning refuses to prune on uncertified LP bounds or overlapping non-optimal baseline', () => {
  // Non-optimal LP with missing lower bound must NOT prune even if incumbent > baseline.
  const optBase = makeOptimalSolve({ stage1: 0.5, stage2: 0.0 });
  const lpNoBound = simulateCandidateLPBound(baseState, makeCand('lp_nobnd'), optBase, 0.0001, {
    solve: () => makeTimeoutSolve({ stage1: 0.9, stage2: 0.0, bestBound: null })
  });
  assert.equal(lpNoBound.pruned, false);
  assert.equal(lpNoBound.reason, 'BOUND_UNRESOLVED');

  // Proven LP at 0.45 overlapping non-optimal baseline [0.30, 0.60] must NOT prune.
  const toBase = makeTimeoutSolve({ stage1: 0.6, stage2: 0.0, bestBound: 0.3 });
  const lpOverlap = simulateCandidateLPBound(baseState, makeCand('lp_ov'), toBase, 0.0001, {
    solve: () => makeOptimalSolve({ stage1: 0.45, stage2: 0.0 })
  });
  assert.equal(lpOverlap.pruned, false);
  assert.equal(lpOverlap.comparisonStatus, 'unresolved');

  // Proven LP at 0.70 strictly above non-optimal baseline's worst-case incumbent 0.60 MAY prune.
  const lpStrictlyWorse = simulateCandidateLPBound(baseState, makeCand('lp_worse'), toBase, 0.0001, {
    solve: () => makeOptimalSolve({ stage1: 0.7, stage2: 0.0 })
  });
  assert.equal(lpStrictlyWorse.pruned, true);
  assert.equal(lpStrictlyWorse.reason, 'BOUND_BELOW_THRESHOLD');
});

test('single-stage non-optimal comparison uses bounded total objective, never applying total dual bound to stage1', () => {
  // Negative preference cost in stage2 makes total < stage1.
  const optA = makeOptimalSolve({ stage1: 0.5, stage2: -0.1, mode: 'single_stage' }); // total = 0.40
  // Timeout B: stage1=0.40, stage2=0.08 -> total=0.48, dual bound on total=0.42.
  // If code mistakenly applied bestBound 0.42 to stage1=0.40 it would invert!
  const toB = makeTimeoutSolve({ stage1: 0.4, stage2: 0.08, bestBound: 0.42, mode: 'single_stage' });

  const outA = extractObjectiveOutcome(optA);
  const outB = extractObjectiveOutcome(toB);
  assert.equal(outB.hasValidBounds, true);
  assert.equal(outB.total.lower, 0.42);
  assert.ok(Math.abs(outB.total.upper - 0.48) < 1e-12);
  assert.equal(outB.stage1.valid, false); // subterm is not individually bounded in single-stage mode

  const cmp = compareObjectiveOutcomes(outA, outB, { stage1: 1e-4, stage2: 1e-4 });
  assert.equal(cmp.comparedSpace, 'total');
  assert.equal(cmp.winner, 'a'); // 0.40 < 0.42
  assert.equal(cmp.status, 'separated');
});

test('two-stage overlapping stage1 intervals do not fall through to stage2', () => {
  const toA = makeTimeoutSolve({ stage1: 0.5, stage2: 0.001, bestBound: 0.3, mode: 'two_stage' });
  const toB = makeTimeoutSolve({ stage1: 0.5, stage2: 0.999, bestBound: 0.35, mode: 'two_stage' });

  const cmp = compareObjectiveOutcomes(extractObjectiveOutcome(toA), extractObjectiveOutcome(toB), {
    stage1: 1e-4,
    stage2: 1e-4
  });
  assert.equal(cmp.winner, 'unresolved');
  assert.equal(cmp.status, 'unresolved');
  assert.equal(cmp.tieBroken, false);
  assert.equal(cmp.comparedSpace, 'stage1');
});

test('compareObjectiveIntervals treats exact union within tolerance as within_tolerance tie', () => {
  const a = { lower: 0.5, upper: 0.50004, valid: true, exact: false };
  const b = { lower: 0.50002, upper: 0.50008, valid: true, exact: false };
  const cmp = compareObjectiveIntervals(a, b, 1e-4);
  assert.equal(cmp.winner, 'tie');
  assert.equal(cmp.status, 'within_tolerance');
});

test('grocery solver marginal evaluator marks overlapping timeout outcomes unresolved and does not normalize them to 1.0', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0 });
  const toOverlap = makeTimeoutSolve({ stage1: 0.7, stage2: 0.0, bestBound: 0.5 }); // [0.5, 0.7] < 1.0 -> separated!
  const toBase = makeTimeoutSolve({ stage1: 1.0, stage2: 0.0, bestBound: 0.6 }); // overlaps [0.5, 0.7]!
  const optImprove = makeOptimalSolve({ stage1: 0.4, stage2: 0.0 }); // [0.4, 0.4] strictly < [0.6, 1.0]

  let calls = 0;
  const evalMap = new Map();
  const evaluator = createSolverMarginalEvaluator({
    state: baseState,
    solve: (s) => {
      calls++;
      if (calls === 1) return toBase;
      const changedIng = s.ingredients.find(i => i.availability === 'normal');
      if (changedIng?.id === 'ing_a') return toOverlap;
      if (changedIng?.id === 'ing_b') return optImprove;
      return makeUnusableSolve('TIMEOUT_NO_INCUMBENT');
    }
  });

  evaluator.beginRound([]);
  const resA = evaluator.evaluate(baseState.ingredients[0]);
  const resB = evaluator.evaluate(baseState.ingredients[1]);
  const resC = evaluator.evaluate({ id: 'ing_c', name: 'Bad', availability: 'out' });

  assert.equal(resA.status, 'unresolved');
  assert.equal(resA.comparisonStatus, 'unresolved');
  assert.equal(resB.status, 'improves');
  assert.equal(resB.comparisonStatus, 'separated');
  assert.equal(resC.status, 'unusable');

  evalMap.set('a', resA);
  evalMap.set('b', resB);
  evalMap.set('c', resC);
  evaluator.normalizeRoundEvaluations(evalMap);

  assert.equal(evalMap.get('a').value, 0, 'unresolved delta must not be normalized as proven improvement');
  assert.equal(evalMap.get('b').value, 1, 'separated improvement is normalized');

  // Verify getGroceryRecommendations surfaces uncertainty reason and marginalStatus
  const gRecs = getGroceryRecommendations(baseState, {
    limit: 2,
    useSolver: true,
    solve: (s) => {
      const hasNorm = s.ingredients.some(i => i.availability === 'normal');
      if (!hasNorm) return base;
      return makeTimeoutSolve({ stage1: 1.1, stage2: 0.0, bestBound: 0.8 }); // overlaps 1.0!
    }
  });
  assert.equal(gRecs[0].marginalStatus, 'unresolved');
  assert.equal(gRecs[0].comparisonStatus, 'unresolved');
  assert.ok(gRecs[0].reasons.some(r => /unresolved/i.test(r)));
});

// ─────────────────────────────────────────────────────────────────
// ADVERSARIAL AUDIT REGRESSION TESTS
// ─────────────────────────────────────────────────────────────────

test('audit counterexample 1: A/B/C single-stage lex vs total mix does NOT create a dominance cycle or empty ranking', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const optA = makeOptimalSolve({ stage1: 0.49, stage2: 0.10, calErr: 49, ingId: 'ing_a', ingName: 'Food A' }); // total = 0.59
  const toB = makeTimeoutSolve({ stage1: 0.50, stage2: -0.10, bestBound: 0.35, calErr: 50, ingId: 'ing_b', ingName: 'Food B' }); // total = 0.40, [0.35, 0.40]
  const optC = makeOptimalSolve({ stage1: 0.50, stage2: -0.20, calErr: 50, ingId: 'ing_c', ingName: 'Food C' }); // total = 0.30

  const simA = simulateCandidate(baseState, makeCand('cand_a', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.4, stage2: 0 }) : optA)
  });
  const simB = simulateCandidate(baseState, makeCand('cand_b', 'ing_b', 'Food B'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.3, stage2: 0 }) : toB)
  });
  const simC = simulateCandidate(baseState, makeCand('cand_c', 'ing_c', 'Food C'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.25, stage2: 0 }) : optC)
  });

  // Under unified 'total' comparison: C (0.30) > B ([0.35, 0.40]) > A (0.59).
  // No cycle is possible and the ranking MUST be non-empty with C as #1.
  const ranked = rankRecommendations([simA, simB, simC]);
  assert.ok(ranked.length >= 1, 'ranking must never become empty due to a comparison cycle');
  assert.equal(ranked[0].candidate.id, 'cand_c');
  assert.equal(ranked[0].strictlyBeatenByCount, 0);
  // Check pairwise transitivity when forceSpace='total' is requested explicitly.
  const oA = extractObjectiveOutcome(optA);
  const oB = extractObjectiveOutcome(toB);
  const oC = extractObjectiveOutcome(optC);
  assert.equal(compareObjectiveOutcomes(oC, oB, undefined, { forceSpace: 'total' }).winner, 'a');
  assert.equal(compareObjectiveOutcomes(oB, oA, undefined, { forceSpace: 'total' }).winner, 'a');
  assert.equal(compareObjectiveOutcomes(oC, oA, undefined, { forceSpace: 'total' }).winner, 'a');
});

test('audit counterexample 2: two-stage LP pruning does NOT prune on Stage 2 after a Stage 1 tie', () => {
  const base2s = makeOptimalSolve({ stage1: 1.0, stage2: 0.5, mode: 'two_stage', calErr: 100 });
  // LP has J1_LP = 0.99995 (tied with 1.0 within 1e-4) and J2_LP = 0.60 > J2_B = 0.50.
  // Because LP's stage1_cap is tighter than MILP's, J2_LP is NOT a lower bound on J2_MILP.
  const lp2s = makeOptimalSolve({ stage1: 0.99995, stage2: 0.6, mode: 'two_stage', calErr: 100 });

  const resTie = simulateCandidateLPBound(baseState, makeCand('two_stage_tie'), base2s, 1e-4, {
    solve: () => lp2s
  });
  assert.equal(resTie.pruned, false, 'two-stage LP MUST NOT prune on Stage 2 after Stage 1 tie');
  assert.equal(resTie.reason, 'STAGE1_TIE_NO_STAGE2_PRUNE');
  assert.equal(resTie.lexComparison.comparedSpace, 'stage1');
  assert.equal(resTie.lexComparison.tieBroken, false);

  // When Stage 1 LP strictly exceeds Stage 1 baseline upper bound beyond threshold, pruning IS valid.
  const lpWorse = makeOptimalSolve({ stage1: 1.005, stage2: 0.01, mode: 'two_stage', calErr: 100 });
  const resWorse = simulateCandidateLPBound(baseState, makeCand('two_stage_worse'), base2s, 1e-4, {
    solve: () => lpWorse
  });
  assert.equal(resWorse.pruned, true);
  assert.equal(resWorse.reason, 'BOUND_BELOW_THRESHOLD');
  assert.equal(resWorse.lexComparison.comparedSpace, 'stage1');

  // Missing Stage 1 bound in two-stage LP must NOT prune.
  const lpNoBound = makeTimeoutSolve({ stage1: 1.5, stage2: 0.9, bestBound: null, mode: 'two_stage' });
  const resNoBound = simulateCandidateLPBound(baseState, makeCand('two_stage_nobnd'), base2s, 1e-4, {
    solve: () => lpNoBound
  });
  assert.equal(resNoBound.pruned, false);
  assert.equal(resNoBound.reason, 'BOUND_UNRESOLVED');
});

test('audit counterexample 3: noise-clamped FEASIBLE_TIMEOUT interval never receives exact: true', () => {
  const toNoise = makeTimeoutSolve({ stage1: 0.5, stage2: 0.0, bestBound: 0.5 + 5e-8, mode: 'single_stage' });
  const out = extractObjectiveOutcome(toNoise);
  assert.equal(out.total.valid, true);
  assert.equal(out.total.exact, false, 'non-optimal noise-clamped interval must never be marked exact');
  assert.equal(out.total.gap, 0);
  assert.equal(out.certification, OBJECTIVE_CERTIFICATION.FEASIBLE_TIMEOUT);

  // Even exact endpoint equality on a non-optimal solve must stay exact: false.
  const toEqual = makeTimeoutSolve({ stage1: 0.5, stage2: 0.0, bestBound: 0.5, mode: 'single_stage' });
  assert.equal(extractObjectiveOutcome(toEqual).total.exact, false);
});

test('audit counterexample 4: reporting reflects ranking uncertainty, omits limit truncations cleanly, and preserves null ΔJ', () => {
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0, calErr: 100 });
  const opt1 = makeOptimalSolve({ stage1: 0.3, stage2: 0.0, calErr: 30, ingId: 'ing_a', ingName: 'Food A' });
  const to2 = makeTimeoutSolve({ stage1: 0.6, stage2: 0.0, bestBound: 0.45, calErr: 60, ingId: 'ing_b', ingName: 'Food B' });
  const to3 = makeTimeoutSolve({ stage1: 0.65, stage2: 0.0, bestBound: 0.5, calErr: 65, ingId: 'ing_c', ingName: 'Food C' });
  const opt4 = makeOptimalSolve({ stage1: 0.8, stage2: 0.0, calErr: 80, ingId: 'ing_d', ingName: 'Food D' });

  const sim1 = simulateCandidate(baseState, makeCand('c1_opt', 'ing_a', 'Food A'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.25, stage2: 0 }) : opt1)
  });
  const sim2 = simulateCandidate(baseState, makeCand('c2_to', 'ing_b', 'Food B'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.4, stage2: 0 }) : to2)
  });
  const sim3 = simulateCandidate(baseState, makeCand('c3_to', 'ing_c', 'Food C'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.45, stage2: 0 }) : to3)
  });
  const sim4 = simulateCandidate(baseState, makeCand('c4_lim', 'ing_d', 'Food D'), base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? makeOptimalSolve({ stage1: 0.75, stage2: 0 }) : opt4)
  });

  // Give sim2, sim3, and sim4 distinct macro profiles so none are Pareto-dominated by sim1,
  // allowing sim2 & sim3 (overlapping non-optimal) to remain ranked and sim4 to hit limit=3.
  sim2.proteinImprovement = 12;
  sim3.carbImprovement = 15;
  sim4.fatImprovement = 8;

  const ranked = rankRecommendations([sim1, sim2, sim3, sim4], { limit: 3 });
  assert.equal(ranked.length, 3);
  assert.equal(sim4.candidate.rejectionReason?.code, 'OMITTED_BY_LIMIT');

  // Force an unresolved ΔJ delta (missing bound) on sim2 to check unknown ΔJ preservation.
  sim2.objectiveImprovement = null;
  sim2.isUnresolved = true;
  sim2.comparisonStatus = 'unresolved';

  const formatted = formatResult(ranked, 'fp_test', base, 4, [sim1, sim2, sim3, sim4], []);
  // #1 is proven optimal, yet #2/#3 are unresolved -> auditTrail.rankingCertainty MUST be 'unresolved'.
  assert.equal(formatted.auditTrail.rankingCertainty, 'unresolved');
  assert.equal(formatted.auditTrail.hasUncertainty, true);

  const rec2 = formatted.planAdjustments.find(r => r.id === 'c2_to');
  assert.equal(rec2.objectiveImprovement, null, 'unresolved objectiveImprovement must remain null, not 0');
  assert.equal(rec2.observedDeltaJ, null);

  const rej4 = formatted.auditTrail.rejections.find(r => r.candidateId === 'c4_lim');
  assert.equal(rej4.reasonCode, 'OMITTED_BY_LIMIT', 'limit-truncated survivor must not be mislabeled LOWER_OBJECTIVE_IMPROVEMENT');
});

test('boundary conditions: negative objectives and IEEE-754 threshold equality in single-stage LP pruning', () => {
  const baseNeg = makeOptimalSolve({ stage1: -2.0, stage2: 0.0, mode: 'single_stage' });
  const lpNegJustBetter = makeOptimalSolve({ stage1: -2.0001, stage2: 0.0, mode: 'single_stage' });
  const resNegBetter = simulateCandidateLPBound(baseState, makeCand('neg_better'), baseNeg, 1e-4, {
    solve: () => lpNegJustBetter
  });
  assert.equal(resNegBetter.pruned, false);

  const lpNegEqual = makeOptimalSolve({ stage1: -2.00005, stage2: 0.0, mode: 'single_stage' });
  const resNegEqual = simulateCandidateLPBound(baseState, makeCand('neg_equal'), baseNeg, 1e-4, {
    solve: () => lpNegEqual
  });
  assert.equal(resNegEqual.pruned, true);
  assert.equal(resNegEqual.reason, 'BOUND_BELOW_THRESHOLD');

  const baseFloat = makeOptimalSolve({ stage1: 0.3, stage2: 0.0, mode: 'single_stage' });
  const lpFloat = makeOptimalSolve({ stage1: 0.2999, stage2: 0.0, mode: 'single_stage' });
  const resFloat = simulateCandidateLPBound(baseState, makeCand('float_eq'), baseFloat, 1e-4, {
    solve: () => lpFloat
  });
  // IEEE-754: 0.2999 - 0.3 = -0.00009999999999998899 >= -1e-4 -> pruned (<= eps)
  assert.equal(resFloat.pruned, true);
  assert.equal(resFloat.lexComparison.winner, 'tie');
});

test('grocery reasons and UI cards gate affirmative claims on proven/separated improvements', () => {
  const affirmativeReason = 'Directly expands future meal-plan optimization space';
  const base = makeOptimalSolve({ stage1: 1.0, stage2: 0.0 });
  const groceryState = {
    targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 },
    weights: { calories: 1, protein: 1, carbs: 0.5, fat: 0.5 },
    meals: [{ id: 'm1', name: 'M', pct: 100 }],
    ingredients: [
      { id: 'i1', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, availability: 'out' }
    ]
  };

  const runScenario = (candSolve) => getGroceryRecommendations(groceryState, {
    limit: 1,
    useSolver: true,
    solve: (s) => (s.ingredients.some(i => i.availability === 'normal') ? candSolve : base)
  })[0];

  // 1. Proven improvement retains the affirmative reason.
  const proven = runScenario(makeOptimalSolve({ stage1: 0.4, stage2: 0.0 }));
  assert.ok(proven.reasons.includes(affirmativeReason));
  assert.equal(formatGroceryCardSolverMeta(proven).badgeLabel, 'PROVEN');

  // 2. Separated timeout improvement is accurately qualified.
  const separated = runScenario(makeTimeoutSolve({ stage1: 0.6, stage2: 0.0, bestBound: 0.3 }));
  assert.ok(!separated.reasons.includes(affirmativeReason), 'separated non-optimal must be qualified, not unqualified');
  assert.ok(separated.reasons.some(r => /separated non-optimal/i.test(r) && /FEASIBLE_TIMEOUT/.test(r)));
  assert.equal(formatGroceryCardSolverMeta(separated).badgeLabel, 'SEPARATED (FEASIBLE TIMEOUT)');

  // 3. Overlapping timeout does not receive the affirmative reason.
  const overlapping = runScenario(makeTimeoutSolve({ stage1: 1.1, stage2: 0.0, bestBound: 0.8 }));
  assert.ok(!overlapping.reasons.includes(affirmativeReason));
  assert.ok(overlapping.reasons.some(r => /unresolved/i.test(r)));
  assert.equal(formatGroceryCardSolverMeta(overlapping).badgeLabel, 'UNRESOLVED');
  assert.equal(formatGroceryCardSolverMeta(overlapping).marginalPillText, 'Marginal: unconfirmed');

  // 4. Missing and inverted bounds do not receive the affirmative reason.
  const missingBnd = runScenario(makeTimeoutSolve({ stage1: 0.4, stage2: 0.0, bestBound: null }));
  const invertedBnd = runScenario(makeTimeoutSolve({ stage1: 0.4, stage2: 0.0, bestBound: 0.9 }));
  for (const item of [missingBnd, invertedBnd]) {
    assert.ok(!item.reasons.includes(affirmativeReason));
    assert.equal(item.marginalStatus, 'unresolved');
    assert.equal(formatGroceryCardSolverMeta(item).badgeLabel, 'UNRESOLVED');
  }

  // 5. No-incumbent timeout is presented as unusable.
  const unusable = runScenario(makeUnusableSolve('TIMEOUT_NO_INCUMBENT'));
  assert.ok(!unusable.reasons.includes(affirmativeReason));
  assert.equal(unusable.marginalStatus, 'unusable');
  assert.equal(formatGroceryCardSolverMeta(unusable).badgeLabel, 'UNUSABLE');
  assert.equal(formatGroceryCardSolverMeta(unusable).marginalPillText, 'Marginal: unavailable');

  // Direct scorer calls for neutral / worsens / omitted marginalStatus must not emit affirmative reason.
  for (const status of ['neutral', 'worsens', 'unresolved', 'unusable', 'infeasible', undefined]) {
    const scored = scoreIngredientGroceryUtility(
      groceryState.ingredients[0],
      groceryState.targets,
      groceryState.weights,
      groceryState,
      { marginalSource: 'solver', marginalValue: 0, marginalStatus: status }
    );
    assert.ok(!scored.reasons.includes(affirmativeReason), `status=${String(status)} must not emit affirmative reason`);
  }

  // 6. Verify actual UI.renderRecommendationsTab() HTML renders status badge and uncertaintyNote.
  const origDoc = globalThis.document;
  const origCache = UI.recommendationCache;
  const elements = {
    'recommendation-cards-container': { innerHTML: '' },
    'recommend-count-badge': { textContent: '' },
    'recommend-status-badge': { textContent: '', style: {} }
  };
  globalThis.document = {
    getElementById(id) { return elements[id] || null; },
    querySelectorAll() { return []; },
    createElement() {
      let text = '';
      return {
        set textContent(v) { text = String(v); },
        get innerHTML() {
          return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
      };
    }
  };
  try {
    UI.recommendationCache = {
      stateFingerprint: generateStateFingerprint({}),
      groceryRecommendations: [proven, separated, overlapping, unusable],
      planAdjustments: [],
      auditTrail: { hasUncertainty: true, rankingCertainty: 'unresolved' },
      baselineSummary: { feasible: true, isProvenOptimal: false, certification: 'FEASIBLE_TIMEOUT', deviations: {} }
    };
    UI.renderRecommendationsTab();
    const html = elements['recommendation-cards-container'].innerHTML;
    assert.ok(html.includes('PROVEN'), 'rendered grocery UI must include PROVEN badge');
    assert.ok(html.includes('SEPARATED (FEASIBLE TIMEOUT)'), 'rendered grocery UI must include SEPARATED badge');
    assert.ok(html.includes('UNRESOLVED'), 'rendered grocery UI must include UNRESOLVED badge');
    assert.ok(html.includes('UNUSABLE'), 'rendered grocery UI must include UNUSABLE badge');
    assert.ok(html.includes('Marginal: unconfirmed'), 'rendered grocery UI must show unconfirmed marginal pill');
    assert.ok(html.includes('Marginal: unavailable'), 'rendered grocery UI must show unavailable marginal pill');
    assert.ok(html.includes(overlapping.uncertaintyNote), 'rendered grocery UI must render overlapping uncertaintyNote');
    assert.ok(html.includes(unusable.uncertaintyNote), 'rendered grocery UI must render unusable uncertaintyNote');
  } finally {
    UI.recommendationCache = origCache;
    globalThis.document = origDoc;
  }
});
