// ══════════════════════════════════════════
// SCORING & RANKING — Multi-metric Ranking & Dominance Pruning
// ══════════════════════════════════════════

import { PRECISION } from '../core/precision.js';
import { compareLexObjectives } from '../core/objectives.js';

const ACTION_TYPE_PRIORITY = {
  REDUCE_CAPACITY: 1,
  RESTOCK: 2,
  INCREASE_CAPACITY: 3,
  ADD_INGREDIENT: 4
};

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
  const lexCmp = (simResult.objectivesAfter && simResult.objectivesBefore)
    ? compareLexObjectives(simResult.objectivesAfter, simResult.objectivesBefore, { stage1: objEps, stage2: objEps })
    : null;
  const improvesObjective = lexCmp ? lexCmp.winner === 'a' : false;
  const improvesMacros = (simResult.totalNormalizedMacroImprovement || 0) >= PRECISION.SERVING_MIN_EPS;

  // D5: null improvements (unevaluable nutrients) are incomparable — never trigger eligibility.
  const improvesAnyMacroDirect =
    (typeof simResult.calorieImprovement === 'number' && simResult.calorieImprovement >= PRECISION.CALORIE_DIRECT_IMP_EPS) ||
    (typeof simResult.proteinImprovement === 'number' && simResult.proteinImprovement >= PRECISION.MACRO_DIRECT_IMP_EPS) ||
    (typeof simResult.carbImprovement === 'number' && simResult.carbImprovement >= PRECISION.MACRO_DIRECT_IMP_EPS) ||
    (typeof simResult.fatImprovement === 'number' && simResult.fatImprovement >= PRECISION.MACRO_DIRECT_IMP_EPS);

  const eligible = improvesObjective || improvesMacros || improvesAnyMacroDirect;
  if (!eligible && simResult.candidate && !simResult.candidate.rejectionReason) {
    simResult.candidate.rejectionReason = {
      code: 'SUB_THRESHOLD',
      details: `Objective improvement ΔJ = ${(simResult.objectiveImprovement || 0).toFixed(6)} < threshold ${objEps}`
    };
  }
  return eligible;
}


/**
 * Checks whether Candidate A is mathematically dominated by Candidate B.
 * Candidate A is dominated by B if B achieves:
 * 1. ΔJ_B >= ΔJ_A (equal or better objective improvement)
 * 2. I_{m,B} >= I_{m,A} for all tracked macros (calories, protein, carbs, fat) within numerical tolerance
 * 3. At least one strict inequality.
 *
 * @param {object} simA - Candidate A simulation outcome.
 * @param {object} simB - Candidate B simulation outcome.
 * @returns {boolean} True if Candidate A is dominated by Candidate B.
 */
export function isCandidateDominated(simA, simB) {
  if (!simA || !simB || !simA.feasible || !simB.feasible) {
    return false;
  }

  // Condition 1: Candidate B must win or tie lexicographically vs Candidate A
  const objCmp = (simA.objectivesAfter && simB.objectivesAfter)
    ? compareLexObjectives(simB.objectivesAfter, simA.objectivesAfter, {
        stage1: PRECISION.DOMINANCE_TOL_EPS,
        stage2: PRECISION.DOMINANCE_TOL_EPS
      })
    : { winner: 'tie' };
  if (objCmp.winner === 'b') {
    return false;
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
  const strictObj = (simA.objectivesAfter && simB.objectivesAfter)
    ? compareLexObjectives(simB.objectivesAfter, simA.objectivesAfter, {
        stage1: PRECISION.OBJECTIVE_EPS,
        stage2: PRECISION.OBJECTIVE_EPS
      }).winner === 'a'
    : false;

  return strictObj || strictMacro;
}

/**
 * Prunes dominated candidates from a collection of candidate simulation results.
 * Attaches structured rejection reasons to dominated candidates.
 * @param {Array<object>} eligibleResults - List of eligible simulation results.
 * @returns {Array<object>} Filtered list with all dominated candidates removed.
 */
export function pruneDominatedCandidates(eligibleResults) {
  if (!Array.isArray(eligibleResults) || eligibleResults.length === 0) {
    return [];
  }

  const nonDominated = [];

  for (let i = 0; i < eligibleResults.length; i++) {
    const candidateA = eligibleResults[i];
    let dominated = false;
    let dominator = null;

    for (let j = 0; j < eligibleResults.length; j++) {
      if (i === j) continue;
      const candidateB = eligibleResults[j];
      if (isCandidateDominated(candidateA, candidateB)) {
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

  // 2. Prune mathematically dominated candidates
  const nonDominated = pruneDominatedCandidates(eligible);

  // 3. Deduplicate candidates producing identical counterfactual outcomes
  const deduplicated = deduplicateByResult(nonDominated);

  // 4. Sort by deterministic tie-breakers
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

  return ranked.slice(0, limit);
}
