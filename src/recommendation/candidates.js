import { resolveAvailability } from '../core/state.js';
import { PRECISION } from '../core/precision.js';

export const AVAILABILITY_UPWARD_TRANSITIONS = {
  out: ['limited', 'low', 'normal'],
  limited: ['low', 'normal'],
  low: ['normal'],
  normal: []
};

/**
 * Computes Stage 1 geometric compatibility metrics between a candidate ingredient and current macro deficits.
 * Evaluates directional magnitude (D_k), cosine alignment (C_k), and composite geometric score (S_k).
 *
 * @param {object} candidateIng - Candidate ingredient nutritional definition.
 * @param {object} residualDeficit - Normalized macro deficit vector e_m = (Target_m - Current_m) / Target_m.
 * @param {object} targets - Daily macro targets.
 * @param {object} weights - Optimization macro weights.
 * @returns {object} { directionalMagnitude, cosineAlignment, geometricScore }
 */
export function scoreCandidateGeometry(candidateIng, residualDeficit = {}, targets = {}, weights = {}) {
  const macros = ['calories', 'protein', 'carbs', 'fat'];
  const tgt = {
    calories: targets.calories > 0 ? targets.calories : 2000,
    protein: targets.protein > 0 ? targets.protein : 150,
    carbs: targets.carbs > 0 ? targets.carbs : 200,
    fat: targets.fat > 0 ? targets.fat : 60
  };

  const w = {
    calories: typeof weights.calories === 'number' ? weights.calories : 1.0,
    protein: typeof weights.protein === 'number' ? weights.protein : 1.0,
    carbs: typeof weights.carbs === 'number' ? weights.carbs : 0.5,
    fat: typeof weights.fat === 'number' ? weights.fat : 0.5
  };

  let dotProduct = 0;       // D_k = e^T W v_k
  let normDeficitSq = 0;    // ||e||_W^2
  let normCandidateSq = 0;  // ||v_k||_W^2

  macros.forEach(m => {
    const weight = w[m];
    const e_m = typeof residualDeficit[m] === 'number' ? residualDeficit[m] : 0;
    const v_m = (Number(candidateIng[m]) || 0) / tgt[m];

    dotProduct += weight * e_m * v_m;
    normDeficitSq += weight * (e_m * e_m);
    normCandidateSq += weight * (v_m * v_m);
  });

  const normDeficit = Math.sqrt(normDeficitSq);
  const normCandidate = Math.sqrt(normCandidateSq);

  let cosineAlignment = 0;
  if (normDeficit > PRECISION.NUMERICAL_ZERO_EPS && normCandidate > PRECISION.NUMERICAL_ZERO_EPS) {
    cosineAlignment = Math.max(-1, Math.min(1, dotProduct / (normDeficit * normCandidate)));
  }

  // Modified scoring: handle both deficits (positive residual) and excess (negative residual)
  // For deficits: positive dotProduct is good (adds what's missing)
  // For excess: negative dotProduct is good (candidate with opposite composition could help balance)
  const absoluteScore = Math.abs(dotProduct) * Math.abs(cosineAlignment);

  return {
    directionalMagnitude: dotProduct,
    cosineAlignment,
    geometricScore: absoluteScore
  };
}

/**
 * Extracts normalized residual macro deficits e_m from baseline solve result.
 * e_m > 0 indicates a deficit (need more), e_m < 0 indicates an excess (over target).
 */
export function extractResidualDeficit(baselineSolve, targets = {}) {
  const macros = ['calories', 'protein', 'carbs', 'fat'];
  const residual = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const tgt = {
    calories: targets.calories > 0 ? targets.calories : 2000,
    protein: targets.protein > 0 ? targets.protein : 150,
    carbs: targets.carbs > 0 ? targets.carbs : 200,
    fat: targets.fat > 0 ? targets.fat : 60
  };

  if (!baselineSolve || !baselineSolve.result) {
    return residual;
  }

  const combinedTotals = baselineSolve.result.combinedTotals || baselineSolve.result.totals || {};
  const combinedDevs = baselineSolve.result.combinedDeviations || baselineSolve.result.deviations || {};
  macros.forEach(m => {
    const dev = combinedDevs[m];
    if (dev && dev.evaluable === false) {
      // D5: never fabricate deficits/excesses from incomplete/unknown intake
      residual[m] = 0;
      return;
    }
    if (dev && typeof dev.signedDifference === 'number' && Number.isFinite(dev.signedDifference)) {
      residual[m] = -dev.signedDifference / tgt[m];
      return;
    }
    if (dev && typeof dev.absolute === 'number' && Number.isFinite(dev.absolute)) {
      // Respect targetModes ('min' shortfall > 0 -> positive deficit; 'max' excess > 0 -> negative residual)
      if (dev.deviationType === 'shortfall') {
        residual[m] = dev.absolute / tgt[m];
        return;
      }
      if (dev.deviationType === 'excess') {
        residual[m] = -dev.absolute / tgt[m];
        return;
      }
      residual[m] = -dev.absolute / tgt[m];
      return;
    }
    const actual = typeof combinedTotals[m] === 'number' ? combinedTotals[m] : 0;
    residual[m] = (tgt[m] - actual) / tgt[m];
  });

  return residual;
}

/**
 * Generates candidate actions from a given application state with Stage 1 heuristic screening.
 * @param {object} state - Application state object.
 * @param {object} [options] - Optional configuration (candidatePool, poolLimit, baselineSolve).
 * @returns {Array<object>} Array of pure candidate action descriptors with Stage 1 metadata.
 */
export function generateCandidates(state, options = {}) {
  const candidates = [];
  const ingredients = state?.ingredients || [];
  const targets = state?.targets || { calories: 2000, protein: 150, carbs: 200, fat: 60 };
  const weights = state?.weights || { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5 };
  const baselineSolve = options.baselineSolve;
  const residualDeficit = extractResidualDeficit(baselineSolve, targets);

  // Materiality threshold: distinguish actionable gaps from numerical noise
  const hasDeficit = Object.values(residualDeficit).some(v => v > PRECISION.MACRO_MATERIALITY_EPS);
  const hasExcess = Object.values(residualDeficit).some(v => v < -PRECISION.MACRO_MATERIALITY_EPS);
  const hasMealDeviations = baselineSolve?.result?.mealResults?.some(m => Math.abs(m.calDeviation || 0) > 0.5) ?? false;
  const baselineStage1 = baselineSolve?.objectives?.stage1;
  const hasObjectiveOpportunity = (typeof baselineStage1 === 'number' && Number.isFinite(baselineStage1) ? baselineStage1 : Infinity) > PRECISION.OBJECTIVE_EPS;
  const isImprovable = !baselineSolve || !baselineSolve.feasible || hasDeficit || hasExcess || hasMealDeviations || hasObjectiveOpportunity;

  const includeRestock = options.includeRestock ?? (options.planOnly ? false : true);
  const includePoolAdditions = options.includePoolAdditions ?? (options.planOnly ? false : true);

  // 1. Availability Upgrades (RESTOCK) — emit maximal target (→ normal)
  // Generated only when restock is enabled (excluded from plan-only adjustments)
  if (isImprovable && includeRestock) {
    ingredients.forEach(ing => {
      const currentAvail = resolveAvailability(ing.availability);
      if (currentAvail === 'normal') return;

      const targetAvail = 'normal';
      const ingId = ing.id || ing.name;
      const geom = scoreCandidateGeometry(ing, residualDeficit, targets, weights);

      candidates.push({
        id: `restock_${ingId}_${targetAvail}`,
        type: 'RESTOCK',
        ingredientId: ing.id,
        ingredientName: ing.name,
        from: currentAvail,
        to: targetAvail,
        label: `Restock ${ing.name} (${currentAvail} → ${targetAvail})`,
        mutation: {
          field: 'availability',
          value: targetAvail
        },
        stage1: {
          directionalMagnitude: geom.directionalMagnitude,
          cosineAlignment: geom.cosineAlignment,
          geometricScore: geom.geometricScore,
          passed: true
        }
      });
    });
  }

  // 2. Capacity Expansions (INCREASE_CAPACITY)
  // Generate when we have deficits, infeasibility, or optimization opportunities
  if (isImprovable && (hasDeficit || !baselineSolve?.feasible || hasMealDeviations)) {
    const usageMap = new Map();
    if (baselineSolve && Array.isArray(baselineSolve.result?.mealResults)) {
      baselineSolve.result.mealResults.forEach(m => {
        (m.items || []).forEach(it => {
          const id = it.id || it.name;
          const cur = usageMap.get(id) || 0;
          usageMap.set(id, cur + (it.servings || 0));
        });
      });
    }

    ingredients.forEach(ing => {
      const avail = resolveAvailability(ing.availability);
      if (avail === 'out') return;

      const currentMax = (typeof ing.maxServings === 'number' && ing.maxServings > 0)
        ? ing.maxServings
        : 5;

      if (currentMax >= 10) return;

      // Prioritize ingredients actively used in the plan
      if (baselineSolve && baselineSolve.feasible) {
        const ingKey = ing.id || ing.name;
        const usage = usageMap.get(ingKey) || 0;
        let effectiveCap = currentMax;
        if (avail === 'low') effectiveCap = Math.min(currentMax, 3);
        if (avail === 'limited') effectiveCap = Math.min(currentMax, 2);

        if (usage < effectiveCap * 0.1) {
          return;
        }
      }

      let targetMax = Math.min(Math.ceil(currentMax * 1.5), 10);
      if (targetMax <= currentMax) {
        targetMax = Math.min(currentMax + 1, 10);
      }
      if (targetMax <= currentMax) return;

      const ingId = ing.id || ing.name;
      const deltaS = targetMax - currentMax;
      const geom = scoreCandidateGeometry(ing, residualDeficit, targets, weights);

      candidates.push({
        id: `capacity_${ingId}_${targetMax}`,
        type: 'INCREASE_CAPACITY',
        ingredientId: ing.id,
        ingredientName: ing.name,
        from: currentMax,
        to: targetMax,
        deltaServings: deltaS,
        label: `Increase ${ing.name} by ${deltaS} servings (from ${currentMax} to ${targetMax})`,
        mutation: {
          field: 'maxServings',
          value: targetMax
        },
        stage1: {
          directionalMagnitude: geom.directionalMagnitude,
          cosineAlignment: geom.cosineAlignment,
          geometricScore: geom.geometricScore,
          passed: true
        }
      });
    });
  }

  // 3. Reduction Candidates (when over target)
  if (hasExcess) {
    // Reduce max servings for ingredients that are currently used and contribute to excess
    const usageMap = new Map();
    const ingredientCalories = new Map();

    if (baselineSolve && Array.isArray(baselineSolve.result?.mealResults)) {
      baselineSolve.result.mealResults.forEach(m => {
        (m.items || []).forEach(it => {
          const id = it.id || it.name;
          const cur = usageMap.get(id) || 0;
          usageMap.set(id, cur + (it.servings || 0));
          ingredientCalories.set(id, (ingredientCalories.get(id) || 0) + (it.calories || 0));
        });
      });
    }

    ingredients.forEach(ing => {
      const avail = resolveAvailability(ing.availability);
      if (avail === 'out') return;

      const currentMax = (typeof ing.maxServings === 'number' && ing.maxServings > 0)
        ? ing.maxServings
        : 5;

      const ingKey = ing.id || ing.name;
      const usage = usageMap.get(ingKey) || 0;

      // Only consider reducing ingredients that are actually being used
      if (usage < 0.1) return;

      // Only reduce if we have room to reduce (currentMax > 1)
      if (currentMax <= 1) return;

      // Target: reduce by 50% or to 1, whichever is higher
      const targetMax = Math.max(1, Math.floor(currentMax * 0.5));
      if (targetMax >= currentMax) return;

      const ingId = ing.id || ing.name;
      const deltaS = currentMax - targetMax;
      const geom = scoreCandidateGeometry(ing, residualDeficit, targets, weights);

      candidates.push({
        id: `reduce_${ingId}_${targetMax}`,
        type: 'REDUCE_CAPACITY',
        ingredientId: ing.id,
        ingredientName: ing.name,
        from: currentMax,
        to: targetMax,
        deltaServings: -deltaS,
        label: `Decrease ${ing.name} by ${deltaS} servings (from ${currentMax} to ${targetMax})`,
        mutation: {
          field: 'maxServings',
          value: targetMax
        },
        stage1: {
          directionalMagnitude: geom.directionalMagnitude,
          cosineAlignment: geom.cosineAlignment,
          geometricScore: geom.geometricScore,
          passed: true
        }
      });
    });
  }

  // 4. Pool Ingredient Additions (ADD_INGREDIENT) — Stage 1 Heuristic Prioritization
  const candidatePool = options.candidatePool || options.candidateIngredients || [];
  if (includePoolAdditions && Array.isArray(candidatePool) && candidatePool.length > 0) {
    const activeNames = new Set(ingredients.map(i => i.name.trim().toLowerCase()));
    const activeIds = new Set(ingredients.map(i => i.id).filter(Boolean));

    // Score all distinct candidate pool ingredients
    const scoredPool = [];

    candidatePool.forEach((poolIng, idx) => {
      const ingNameNorm = (poolIng.name || '').trim().toLowerCase();
      if (!ingNameNorm || activeNames.has(ingNameNorm) || (poolIng.id && activeIds.has(poolIng.id))) {
        return;
      }

      const ingId = poolIng.id || `candidate_${idx}_${ingNameNorm.replace(/\s+/g, '_')}`;
      const candidateCopy = {
        ...poolIng,
        id: ingId,
        availability: 'normal',
        minServings: typeof poolIng.minServings === 'number' ? poolIng.minServings : 0,
        maxServings: typeof poolIng.maxServings === 'number' ? poolIng.maxServings : 5,
        quantityMode: poolIng.quantityMode || 'continuous'
      };

      const geom = scoreCandidateGeometry(candidateCopy, residualDeficit, targets, weights);

      scoredPool.push({
        candidateData: candidateCopy,
        ingId,
        poolIng,
        geom
      });
    });

    // Stage 1 Heuristic Prioritization: sort by composite geometric score descending, tie-broken by ID
    scoredPool.sort((a, b) => {
      const diff = b.geom.geometricScore - a.geom.geometricScore;
      if (Math.abs(diff) > PRECISION.NUMERICAL_ZERO_EPS) return diff;
      return a.ingId.localeCompare(b.ingId);
    });

    const poolLimit = typeof options.poolLimit === 'number' && options.poolLimit > 0
      ? options.poolLimit
      : 25;

    const selectedPool = scoredPool.slice(0, poolLimit);

    selectedPool.forEach(({ candidateData, ingId, poolIng, geom }, pIdx) => {
      candidates.push({
        id: `add_${ingId}`,
        type: 'ADD_INGREDIENT',
        ingredientId: ingId,
        ingredientName: poolIng.name,
        from: null,
        to: 'normal',
        label: `Add ${poolIng.name} to ingredient pool`,
        candidateData,
        mutation: {
          action: 'add',
          ingredient: candidateData
        },
        stage1: {
          directionalMagnitude: geom.directionalMagnitude,
          cosineAlignment: geom.cosineAlignment,
          geometricScore: geom.geometricScore,
          priorityRank: pIdx + 1,
          passed: true
        }
      });
    });
  }

  return candidates;
}

