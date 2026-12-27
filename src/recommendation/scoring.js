// ══════════════════════════════════════════
// SCORING & RANKING — Multi-metric Ranking & Dominance Pruning
// ══════════════════════════════════════════

import { PRECISION } from '../core/precision.js';
import {
  OBJECTIVE_CERTIFICATION,
  extractObjectiveOutcome,
  compareLexObjectives,
  compareObjectiveOutcomes
} from '../core/objectives.js';

const ACTION_TYPE_PRIORITY = {
  REDUCE_CAPACITY: 1,
  RESTOCK: 2,
  INCREASE_CAPACITY: 3,
  ADD_INGREDIENT: 4
};

function resolveSimOutcome(sim, side = 'after') {
  if (!sim || typeof sim !== 'object') return null;
  if (side === 'before') {
    if (sim.objectiveOutcomeBefore) return sim.objectiveOutcomeBefore;
    if (sim.objectivesBefore) {
      return extractObjectiveOutcome({
        feasible: true,
        objectives: sim.objectivesBefore
      });
    }
    return null;
  }
  if (sim.objectiveOutcomeAfter) return sim.objectiveOutcomeAfter;
  if (sim.objectivesAfter) {
    const inferredBound = (typeof sim.objectiveInterval?.lower === 'number' && Number.isFinite(sim.objectiveInterval.lower))
      ? sim.objectiveInterval.lower
      : (typeof sim.bestBound === 'number' && Number.isFinite(sim.bestBound) ? sim.bestBound : null);
    return extractObjectiveOutcome({
      feasible: Boolean(sim.feasible),
      objectives: sim.objectivesAfter,
      certification: sim.certification,
      solverStatus: sim.solverStatus,
      isOptimal: sim.isOptimal,
      isProvenOptimal: sim.isProvenOptimal,
      bestBound: inferredBound,
      twoStage: sim.twoStage
    });
  }
  return null;
}

function isCertifiedOptimalOutcome(outcome) {
  return Boolean(outcome && outcome.isProvenOptimal === true && outcome.certification === OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL);
}

/**
 * Selects a SINGLE consistent objective comparison space for an entire
 * dominance/ranking pass so proven-optimal and non-optimal candidates are
 * never compared in incompatible objective spaces (eliminating A > C > B > A cycles).
 *
 * - All proven-optimal (or legacy null outcomes): null (exact legacy compareLexObjectives).
 * - All two-stage with any non-optimal outcome: 'two_stage' (Stage 1 interval first).
 * - Single-stage (or mixed mode) with any non-optimal outcome: 'total' (bounded scalar total).
 */
function resolveBatchComparisonSpace(outcomes) {
  const present = outcomes.filter(Boolean);
  if (present.length === 0) return null;
  const allProven = present.every(isCertifiedOptimalOutcome);
  if (allProven) return null;
  const allTwoStage = present.every(out => out.mode === 'two_stage');
  return allTwoStage ? 'two_stage' : 'total';
}

/**
 * Presentation Metric (UI layer only):
 * Computes a smooth monotonic presentation score in [0, 1] from raw objective improvement ΔJ.
 * Uses S(ΔJ) = tanh(k * ΔJ / 2) for ΔJ >= 0.
 *
 * Optimization Contract:
 *   - Raw ΔJ strictly drives ranking, pruning, and dominance.
 *   - Sigmoid score is strictly for UI presentation and human readability.
 *
 * @param {number} deltaJ - Raw objective improvement.
 * @param {number} [k=5.0] - Scaling factor for visual score normalization.
 * @returns {number} Presentation score in [0, 1].
 */
export function computeSigmoidScore(deltaJ, k = 5.0) {
  if (typeof deltaJ !== 'number' || isNaN(deltaJ) || deltaJ <= 0) {
    return 0;
  }
  const score = Math.tanh((k * deltaJ) / 2);
  return Math.max(0, Math.min(1, score));
}

/**
 * True when the candidate's returned plan is better than the baseline's returned plan
 * by more than the solver can resolve. This compares incumbents (what Apply delivers),
 * never dual bounds: a bound below the baseline says nothing about this plan.
 */
function incumbentImproves(after, before, objEps) {
  const tolFor = (a, b) => Math.max(
    objEps,
    PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE,
    PRECISION.SOLVER_MIP_GAP_TOLERANCE * Math.max(Math.abs(a), Math.abs(b))
  );
  if (after.mode === 'two_stage' && before.mode === 'two_stage') {
    const a1 = after.stage1.upper;
    const b1 = before.stage1.upper;
    const tol1 = tolFor(a1, b1);
    if (b1 - a1 > tol1) return true;
    // Never let a better Stage 2 rescue a worse Stage 1 incumbent (even within MIP gap tolerance).
    if (a1 > b1 + PRECISION.NUMERICAL_ZERO_EPS) return false;
    const a2 = after.stage2?.upper ?? null;
    const b2 = before.stage2?.upper ?? null;
    if (a2 === null || b2 === null) return false;
    return b2 - a2 > tolFor(a2, b2);
  }
  const a = after.total.upper;
  const b = before.total.upper;
  return b - a > tolFor(a, b);
}

/**
 * Checks whether a simulation result is eligible for recommendation.
 * Requires the candidate to actually be utilized in the solution and to provide
 * meaningful improvement (avoiding fractional LP penalty jitter).
 *
 * @param {object} simResult - Simulation outcome.
 * @returns {boolean} True if candidate is feasible and provides meaningful positive improvement.
 */
export function isCandidateEligible(simResult) {
  if (!simResult || !simResult.feasible || !simResult.candidate || simResult.pruned) {
    return false;
  }

  // 1. The ingredient must actually be used in the meal plan (if evaluated)
  if (simResult.ingredientUsed === false &&
      !['INCREASE_CAPACITY', 'REDUCE_CAPACITY'].includes(simResult.candidate?.type)) {
    if (simResult.candidate && !simResult.candidate.rejectionReason) {
      simResult.candidate.rejectionReason = {
        code: 'UNUTILIZED',
        details: 'Ingredient was not utilized in the solved meal plan (0 servings)'
      };
    }
    return false;
  }

  const isCapType = ['INCREASE_CAPACITY', 'REDUCE_CAPACITY'].includes(simResult.candidate?.type);
  const objEps = isCapType ? PRECISION.OBJECTIVE_CAPACITY_EPS : PRECISION.OBJECTIVE_EPS;
  const outAfter = resolveSimOutcome(simResult, 'after');
  const outBefore = resolveSimOutcome(simResult, 'before');
  const objCmp = (outAfter && outBefore)
    ? compareObjectiveOutcomes(outAfter, outBefore, { stage1: objEps, stage2: objEps })
    : ((simResult.objectivesAfter && simResult.objectivesBefore)
      ? compareLexObjectives(simResult.objectivesAfter, simResult.objectivesBefore, { stage1: objEps, stage2: objEps })
      : null);
  const improvesObjective = objCmp
    ? (objCmp.winner === 'a' && objCmp.status !== 'unresolved')
    : false;
  const improvesMacros = (simResult.totalNormalizedMacroImprovement || 0) >= PRECISION.SERVING_MIN_EPS;

  // D5: null improvements (unevaluable nutrients) are incomparable — never trigger eligibility.
  const improvesAnyMacroDirect =
    (typeof simResult.calorieImprovement === 'number' && simResult.calorieImprovement >= PRECISION.CALORIE_DIRECT_IMP_EPS) ||
    (typeof simResult.proteinImprovement === 'number' && simResult.proteinImprovement >= PRECISION.MACRO_DIRECT_IMP_EPS) ||
    (typeof simResult.carbImprovement === 'number' && simResult.carbImprovement >= PRECISION.MACRO_DIRECT_IMP_EPS) ||
    (typeof simResult.fatImprovement === 'number' && simResult.fatImprovement >= PRECISION.MACRO_DIRECT_IMP_EPS);

  // With both plans in hand, the objective decides: a macro that got closer never excuses
  // a plan that is unchanged or worse overall. Macro signals apply only without that comparison.
  const eligible = (outAfter?.usable && outBefore?.usable)
    ? improvesObjective || (
      objCmp?.winner !== 'b' &&
      !(outAfter.isProvenOptimal && outBefore.isProvenOptimal) &&
      incumbentImproves(outAfter, outBefore, objEps)
    )
    : improvesObjective || improvesMacros || improvesAnyMacroDirect;
  if (!eligible && simResult.candidate && !simResult.candidate.rejectionReason) {
    const isUnresolved = objCmp?.status === 'unresolved';
    simResult.candidate.rejectionReason = {
      code: isUnresolved ? 'UNRESOLVED_COMPARISON' : 'SUB_THRESHOLD',
      details: isUnresolved
        ? `Comparison against baseline is unresolved (${objCmp.reason || 'non-optimal or missing bounds'}) and the returned plan is not better`
        : `Objective improvement ΔJ = ${(typeof simResult.objectiveImprovement === 'number' ? simResult.objectiveImprovement : 0).toFixed(6)} is not a gain beyond threshold/solver tolerance`
    };
  }
  return eligible;
}


/**
 * Checks whether Candidate A is mathematically dominated by Candidate B.
 * Candidate A is dominated by B if B achieves:
 * 1. ΔJ_B >= ΔJ_A (equal or better objective improvement) — never asserted from overlapping
 *    or missing-bound objective intervals.
 * 2. I_{m,B} >= I_{m,A} for all tracked macros (calories, protein, carbs, fat) within numerical tolerance
 * 3. At least one strict inequality.
 *
 * @param {object} simA - Candidate A simulation outcome.
 * @param {object} simB - Candidate B simulation outcome.
 * @returns {boolean} True if Candidate A is dominated by Candidate B.
 */
export function isCandidateDominated(simA, simB, options = {}) {
  if (!simA || !simB || !simA.feasible || !simB.feasible) {
    return false;
  }

  const outA = resolveSimOutcome(simA, 'after');
  const outB = resolveSimOutcome(simB, 'after');
  const hasOutcomes = Boolean(outA && outB);
  const cmpOpts = options?.forceSpace ? { forceSpace: options.forceSpace } : undefined;

  // Condition 1: Candidate B must definitively win or tie lexicographically vs Candidate A.
  // Never assert dominance from overlapping intervals or missing/invalid bounds.
  let objCmp = null;
  if (hasOutcomes) {
    objCmp = compareObjectiveOutcomes(outB, outA, {
      stage1: PRECISION.DOMINANCE_TOL_EPS,
      stage2: PRECISION.DOMINANCE_TOL_EPS
    }, cmpOpts);
    if (objCmp.status === 'unresolved' || objCmp.winner === 'unresolved' || objCmp.winner === 'b') {
      return false;
    }
  }

  // Condition 2: I_{m, B} >= I_{m, A} across all comparable (non-null) macros
  const impA = [
    simA.calorieImprovement,
    simA.proteinImprovement,
    simA.carbImprovement,
    simA.fatImprovement
  ];
  const impB = [
    simB.calorieImprovement,
    simB.proteinImprovement,
    simB.carbImprovement,
    simB.fatImprovement
  ];

  let strictMacro = false;
  for (let i = 0; i < impA.length; i++) {
    // D5: null improvement (unevaluable nutrient) is excluded from dominance math
    if (typeof impA[i] !== 'number' || typeof impB[i] !== 'number') continue;
    if (impB[i] < impA[i] - PRECISION.DOMINANCE_TOL_EPS) {
      return false;
    }
    if (impB[i] > impA[i] + PRECISION.DOMINANCE_TOL_EPS) {
      strictMacro = true;
    }
  }

  // Condition 3: At least one strict inequality
  let strictObj = false;
  if (hasOutcomes) {
    const strictCmp = compareObjectiveOutcomes(outB, outA, {
      stage1: PRECISION.OBJECTIVE_EPS,
      stage2: PRECISION.OBJECTIVE_EPS
    }, cmpOpts);
    strictObj = strictCmp.winner === 'a' && (strictCmp.status === 'proven' || strictCmp.status === 'separated');
    // Do not let a non-optimal incumbent dominate via macro tie-breaks when objective intervals are not separated.
    if ((!isCertifiedOptimalOutcome(outA) || !isCertifiedOptimalOutcome(outB)) && !strictObj) {
      return false;
    }
  }

  return strictObj || strictMacro;
}

/**
 * Prunes dominated candidates from a collection of candidate simulation results.
 * Uses a SINGLE consistent objective comparison space for the entire pass.
 * Attaches structured rejection reasons to dominated candidates.
 * @param {Array<object>} eligibleResults - List of eligible simulation results.
 * @returns {Array<object>} Filtered list with all dominated candidates removed.
 */
export function pruneDominatedCandidates(eligibleResults, options = {}) {
  if (!Array.isArray(eligibleResults) || eligibleResults.length === 0) {
    return [];
  }

  const batchOutcomes = eligibleResults.map(sim => resolveSimOutcome(sim, 'after'));
  const forceSpace = options?.forceSpace !== undefined
    ? options.forceSpace
    : resolveBatchComparisonSpace(batchOutcomes);
  const nonDominated = [];

  for (let i = 0; i < eligibleResults.length; i++) {
    const candidateA = eligibleResults[i];
    let dominated = false;
    let dominator = null;

    for (let j = 0; j < eligibleResults.length; j++) {
      if (i === j) continue;
      const candidateB = eligibleResults[j];
      if (isCandidateDominated(candidateA, candidateB, { forceSpace })) {
        dominated = true;
        dominator = candidateB;
        break;
      }
    }

    if (!dominated) {
      nonDominated.push(candidateA);
    } else if (candidateA.candidate) {
      candidateA.candidate.rejectionReason = {
        code: 'DOMINATED',
        details: `Mathematically dominated by ${dominator?.candidate?.label || dominator?.candidate?.id}`
      };
    }
  }

  return nonDominated;
}

/**
 * Generates a deduplication key from the counterfactual result vector.
 * Candidates targeting the same ingredient that produce identical solver outcomes
 * (within tolerance) are considered duplicates — only the minimal action is kept.
 */
function resultDeduplicationKey(sim) {
  const out = resolveSimOutcome(sim, 'after');
  // Never collapse non-optimal / uncertain outcomes as identical duplicates.
  if (out && !isCertifiedOptimalOutcome(out)) {
    return `nonoptimal|${sim.candidate?.id || ''}|${sim.candidate?.to ?? ''}`;
  }
  const ingId = sim.candidate?.ingredientId || sim.candidate?.ingredientName || '';
  const s1 = typeof sim.objectivesAfter?.stage1 === 'number' && Number.isFinite(sim.objectivesAfter.stage1)
    ? Math.round(sim.objectivesAfter.stage1 * 1e4)
    : 'null';
  const s2 = typeof sim.objectivesAfter?.stage2 === 'number' && Number.isFinite(sim.objectivesAfter.stage2)
    ? Math.round(sim.objectivesAfter.stage2 * 1e4)
    : 'null';
  const fmtM = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) : 'null');
  const dc = fmtM(sim.calorieImprovement);
  const dp = fmtM(sim.proteinImprovement);
  const dk = fmtM(sim.carbImprovement);
  const df = fmtM(sim.fatImprovement);
  return `${ingId}|${s1}|${s2}|${dc}|${dp}|${dk}|${df}`;
}

/**
 * Deduplicates candidates that produce identical counterfactual outcomes.
 * When two candidates for the same ingredient yield the same ΔJ and macro deltas,
 * keeps the one with the smallest transition (minimal action principle).
 */
function deduplicateByResult(candidates) {
  const seen = new Map();
  for (const sim of candidates) {
    const key = resultDeduplicationKey(sim);
    if (!seen.has(key)) {
      seen.set(key, sim);
    } else {
      // Keep the minimal action: prefer lower 'to' value (smallest sufficient change)
      const existing = seen.get(key);
      const existingTo = typeof existing.candidate?.to === 'number' ? existing.candidate.to : Infinity;
      const currentTo = typeof sim.candidate?.to === 'number' ? sim.candidate.to : Infinity;
      if (currentTo < existingTo) {
        if (existing.candidate) {
          existing.candidate.rejectionReason = {
            code: 'DUPLICATE',
            details: `Duplicate counterfactual outcome; superseded by minimal action ${sim.candidate?.label || sim.candidate?.id}`
          };
        }
        seen.set(key, sim);
      } else {
        if (sim.candidate) {
          sim.candidate.rejectionReason = {
            code: 'DUPLICATE',
            details: `Duplicate counterfactual outcome; superseded by minimal action ${existing.candidate?.label || existing.candidate?.id}`
          };
        }
      }
    }
  }
  return [...seen.values()];
}

/**
 * Ranks candidate simulations deterministically and returns the top recommendations.
 * Primary ranking is strictly driven by raw objective improvement ΔJ.
 * Secondary tie-breakers operate only when |ΔJ_b - ΔJ_a| <= OBJECTIVE_COMPARISON_EPS:
 * 1. ΔJ (Objective improvement) descending
 * 2. Total normalized macro improvement descending
 * 3. Action simplicity (RESTOCK < INCREASE_CAPACITY < REDUCE_CAPACITY < ADD_INGREDIENT)
 * 4. Deterministic Candidate ID string ascending (terminal key)
 *
 * @param {Array<object>} simulationResults - List of candidate simulation results.
 * @param {object} [options] - Options including limit (default: 10).
 * @returns {Array<object>} Ranked recommendations.
 */
export function rankRecommendations(simulationResults, options = {}) {
  const limit = typeof options.limit === 'number' && options.limit > 0 ? options.limit : 10;

  // 1. Filter eligible candidates
  const eligible = (simulationResults || []).filter(isCandidateEligible);

  // Determine ONE comparison space for the entire ranking pass (dominance + sorting)
  // so pruning a non-optimal candidate cannot flip the remaining pool to an incompatible space.
  const eligibleOutcomes = eligible.map(sim => resolveSimOutcome(sim, 'after'));
  const batchForceSpace = resolveBatchComparisonSpace(eligibleOutcomes);

  // 2. Prune mathematically dominated candidates
  const nonDominated = pruneDominatedCandidates(eligible, { forceSpace: batchForceSpace });

  // 3. Deduplicate candidates producing identical counterfactual outcomes
  const deduplicated = deduplicateByResult(nonDominated);

  // 4. Sort by deterministic, transitive keys while honoring objective uncertainty.
  const outcomes = deduplicated.map(sim => resolveSimOutcome(sim, 'after'));
  const allProvenOrLegacy = batchForceSpace === null && outcomes.every(out => out === null || isCertifiedOptimalOutcome(out));

  if (allProvenOrLegacy) {
    const ranked = [...deduplicated].sort((a, b) => {
      // 1. Primary: Lexicographic objective comparison via shared compareLexObjectives
      if (a.objectivesAfter && b.objectivesAfter) {
        const cmp = compareLexObjectives(a.objectivesAfter, b.objectivesAfter, {
          stage1: PRECISION.OBJECTIVE_COMPARISON_EPS,
          stage2: PRECISION.OBJECTIVE_COMPARISON_EPS
        });
        if (cmp.winner === 'a') return -1;
        if (cmp.winner === 'b') return 1;
      }

      // 2. Secondary: Total normalized macro improvement descending
      const diffNorm = (b.totalNormalizedMacroImprovement || 0) - (a.totalNormalizedMacroImprovement || 0);
      if (Math.abs(diffNorm) > PRECISION.OBJECTIVE_COMPARISON_EPS) {
        return diffNorm;
      }

      // 3. Tertiary: Action type priority (RESTOCK first, then CAPACITY, then ADD)
      const prioA = ACTION_TYPE_PRIORITY[a.candidate?.type] || 99;
      const prioB = ACTION_TYPE_PRIORITY[b.candidate?.type] || 99;
      if (prioA !== prioB) {
        return prioA - prioB;
      }

      // 4. Quaternary: Deterministic candidate ID ascending
      const idA = String(a.candidate?.id || '');
      const idB = String(b.candidate?.id || '');
      return idA.localeCompare(idB);
    });

    ranked.forEach((sim, idx) => {
      if (outcomes[deduplicated.indexOf(sim)] !== null) {
        sim.rankingCertainty = 'proven';
        sim.unresolvedWith = [];
        sim.rankIndex = idx;
      }
      if (idx >= limit && sim.candidate && !sim.candidate.rejectionReason) {
        sim.candidate.rejectionReason = {
          code: 'OMITTED_BY_LIMIT',
          details: `Passed eligibility, dominance, and deduplication, but was omitted by the configured result limit (${limit})`
        };
      }
    });

    return ranked.slice(0, limit);
  }

  // At least one candidate in this ranking pass had a non-optimal / uncertain objective interval.
  // Reuse the SAME batchForceSpace computed from `eligible` so dominance and sorting always agree.
  const forceSpace = batchForceSpace;
  const n = deduplicated.length;
  const inDegree = new Array(n).fill(0);
  const unresolvedWith = Array.from({ length: n }, () => []);
  const cmpTol = {
    stage1: PRECISION.OBJECTIVE_COMPARISON_EPS,
    stage2: PRECISION.OBJECTIVE_COMPARISON_EPS
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const outI = outcomes[i];
      const outJ = outcomes[j];
      const idI = String(deduplicated[i].candidate?.id || `idx_${i}`);
      const idJ = String(deduplicated[j].candidate?.id || `idx_${j}`);

      if (!outI || !outJ) {
        unresolvedWith[i].push(idJ);
        unresolvedWith[j].push(idI);
        continue;
      }

      const cmp = compareObjectiveOutcomes(outI, outJ, cmpTol, { forceSpace });
      if (cmp.status === 'unresolved' || cmp.winner === 'unresolved') {
        unresolvedWith[i].push(idJ);
        unresolvedWith[j].push(idI);
      } else if (cmp.winner === 'a') {
        inDegree[j] += 1;
      } else if (cmp.winner === 'b') {
        inDegree[i] += 1;
      }
    }
  }

  const indexed = deduplicated.map((sim, idx) => {
    const out = outcomes[idx];
    const upper = (typeof out?.primary?.upper === 'number' && Number.isFinite(out.primary.upper))
      ? out.primary.upper
      : Infinity;
    const isProven = isCertifiedOptimalOutcome(out);
    const hasUnresolvedPair = unresolvedWith[idx].length > 0;
    const selfUnresolved = Boolean(sim.comparisonStatus === 'unresolved');
    const rankingCertainty = (hasUnresolvedPair || selfUnresolved)
      ? 'unresolved'
      : (isProven ? 'proven' : 'separated_non_optimal');

    return {
      sim,
      inDegree: inDegree[idx],
      upper,
      isProven,
      unresolvedWith: unresolvedWith[idx],
      rankingCertainty
    };
  });

  // Strict weak ordering (every key is a pure scalar function of one item).
  indexed.sort((a, b) => {
    if (a.inDegree !== b.inDegree) return a.inDegree - b.inDegree;
    if (a.upper !== b.upper) return a.upper - b.upper;
    if (a.isProven !== b.isProven) return a.isProven ? -1 : 1;
    const diffNorm = (b.sim.totalNormalizedMacroImprovement || 0) - (a.sim.totalNormalizedMacroImprovement || 0);
    if (Math.abs(diffNorm) > PRECISION.OBJECTIVE_COMPARISON_EPS) return diffNorm;
    const prioA = ACTION_TYPE_PRIORITY[a.sim.candidate?.type] || 99;
    const prioB = ACTION_TYPE_PRIORITY[b.sim.candidate?.type] || 99;
    if (prioA !== prioB) return prioA - prioB;
    return String(a.sim.candidate?.id || '').localeCompare(String(b.sim.candidate?.id || ''));
  });

  // Attach explicit omission metadata to eligible non-dominated candidates excluded by `limit`.
  const finalized = indexed.map((entry, idx) => {
    entry.sim.rankingCertainty = entry.rankingCertainty;
    entry.sim.unresolvedWith = entry.unresolvedWith;
    entry.sim.rankIndex = idx;
    entry.sim.strictlyBeatenByCount = entry.inDegree;
    return entry.sim;
  });
  for (let idx = limit; idx < finalized.length; idx++) {
    if (finalized[idx].candidate && !finalized[idx].candidate.rejectionReason) {
      finalized[idx].candidate.rejectionReason = {
        code: 'OMITTED_BY_LIMIT',
        details: `Passed eligibility, dominance, and deduplication, but was omitted by the configured result limit (${limit})`
      };
    }
  }
  return finalized.slice(0, limit);
}
