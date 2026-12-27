// Grocery picks that are verified by the solver: a food is listed only if having it makes
// today's plan better. Each food is tested on its own, against the same gates as plan cards.
import { resolveAvailability } from '../core/state.js';
import { PRECISION } from '../core/precision.js';
import { isCandidateEligible } from './scoring.js';
import { computeGapChanges, closesMaterialGap, foodAmount, formatPayoff } from './payoff.js';

// Drops this close (as a share of the best) count as equal, so the smaller amount wins.
export const SIMILAR_DROP_RATIO = 0.9;

/** Every food that could be bought: out, low or limited pantry items, plus any explicit pool. */
export function restockCandidates(state, { candidatePool = [] } = {}) {
  const pantry = (state.ingredients || [])
    .filter(i => ['out', 'low', 'limited'].includes(resolveAvailability(i.availability)))
    .map(i => ({
      id: `grocery_${i.id}`, type: 'RESTOCK', ingredientId: i.id, ingredientName: i.name,
      from: resolveAvailability(i.availability), to: 'normal', food: i
    }));
  const known = new Set((state.ingredients || []).map(i => i.id));
  const pool = candidatePool.filter(i => !known.has(i.id)).map(i => ({
    id: `grocery_${i.id}`, type: 'ADD_INGREDIENT', ingredientId: i.id, ingredientName: i.name,
    candidateData: { ...i, availability: 'normal' }, food: i, isPoolItem: true
  }));
  return [...pantry, ...pool];
}

/** Most servings of a food eaten on any recorded day, or null if never recorded. */
export function mostEatenInADay(intakeHistory, ingredientId) {
  const days = Object.values(intakeHistory || {}).map(day => (day?.items || [])
    .filter(i => i.isEaten && (i.foodDefinitionId || i.ingredientId) === ingredientId)
    .reduce((sum, i) => sum + (Number(i.servings) || 0), 0));
  const most = Math.max(0, ...days);
  return most > 0 ? most : null;
}

/** Biggest error drop first; among near-equal drops, the food needing fewer servings. */
export function orderPicks(picks) {
  const left = [...picks].sort((a, b) => b.drop - a.drop || a.ingredientName.localeCompare(b.ingredientName));
  const ordered = [];
  while (left.length) {
    const floor = left[0].drop > 0 ? left[0].drop * SIMILAR_DROP_RATIO : left[0].drop;
    const similar = left.filter(p => p.drop >= floor);
    const next = similar.reduce((a, b) => (b.servingsUsed < a.servingsUsed ? b : a));
    ordered.push(left.splice(left.indexOf(next), 1)[0]);
  }
  return ordered;
}

export function selectGroceries(state, baselineSolve, sims, limit = 5) {
  // Error means the nutrition term alone, without preference or quantity penalties.
  const errorBefore = baselineSolve?.feasible ? baselineSolve.objectives?.stage1 ?? null : null;
  const totals = result => result?.combinedTotals || result?.totals || null;

  const picks = sims.flatMap(sim => {
    const { candidate, result } = sim;
    if (!result || !isCandidateEligible(sim)) return [];
    const { food, ingredientId } = candidate;
    const used = foodAmount(result, ingredientId);
    if (used.servings <= foodAmount(baselineSolve.result, ingredientId).servings + PRECISION.SERVING_MIN_EPS) return [];
    const changes = computeGapChanges(totals(baselineSolve.result), totals(result), state);
    if (changes.length && !closesMaterialGap(changes)) return [];

    const errorAfter = sim.objectivesAfter?.stage1 ?? null;
    if (errorAfter === null || (errorBefore !== null && errorAfter >= errorBefore)) return [];
    return [{
      ingredientId,
      ingredientName: candidate.ingredientName,
      servingSize: food.servingSize,
      unit: food.unit || 'g',
      calories: food.calories,
      protein: food.protein,
      carbs: food.carbs,
      fat: food.fat,
      availability: candidate.isPoolItem ? 'candidate' : candidate.from,
      isPoolItem: candidate.isPoolItem === true,
      marginalStatus: 'improves',
      comparisonStatus: sim.comparisonStatus,
      certification: sim.certification,
      errorBefore,
      errorAfter,
      // With no feasible plan today there is nothing to subtract from: lower error ranks higher.
      drop: errorBefore === null ? -errorAfter : errorBefore - errorAfter,
      servingsUsed: used.servings,
      quantityUsed: used.quantity,
      quantityMode: used.quantityMode,
      mostEaten: mostEatenInADay(state.intakeHistory, ingredientId),
      payoff: formatPayoff(changes) || 'Lowers today’s error.'
    }];
  });

  const ordered = orderPicks(picks).slice(0, limit);
  const best = Math.max(0, ...ordered.map(p => p.drop));
  return ordered.map(p => ({ ...p, score: best > 0 ? Math.round((p.drop / best) * 1000) / 10 : 100 }));
}
