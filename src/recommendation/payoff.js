// What an adjustment does for the person: which target gaps close, and how much more they'd eat.
// Shared by the recommendation filter and the card, so the two cannot disagree.
import { evaluateNutrientTarget } from '../core/nutrients.js';
import { PRECISION } from '../core/precision.js';

const MACROS = ['calories', 'protein', 'carbs', 'fat'];
const MICROS = ['fiber', 'sodium', 'potassium'];

/** Per-nutrient gap before and after. `size` is the gap change as a share of the target. */
export function computeGapChanges(nowTotals, afterTotals, state) {
  if (!nowTotals || !afterTotals) return [];
  const keys = state.micronutrientOptimization?.enabled ? [...MACROS, ...MICROS] : MACROS;
  return keys.flatMap(key => {
    const [a, b] = [nowTotals, afterTotals].map(totals => evaluateNutrientTarget(
      key, totals[key], state.targets?.[key],
      { targetModes: state.targetModes, isUnknown: totals[`${key}Unknown`] === true }
    ));
    if (!a.evaluable || !b.evaluable) return [];
    const scale = Math.abs(b.target ?? b.targetRange?.max ?? b.targetRange?.min ?? 0);
    if (!(scale > 0)) return [];
    const before = Math.abs(a.absolute || 0);
    const after = Math.abs(b.absolute || 0);
    return [{ key, before, after, closed: before - after, size: (before - after) / scale }];
  });
}

/** Worth showing only if some gap closes by at least 1% of its target. */
export function closesMaterialGap(changes) {
  return changes.some(c => c.size >= PRECISION.MACRO_MATERIALITY_EPS);
}

/** Total servings and quantity of one food in a solved plan. */
export function foodAmount(result, ingredientId) {
  const items = (result?.mealResults || []).flatMap(m => m.items || [])
    .filter(i => (i.foodDefinitionId || i.id) === ingredientId);
  return {
    servings: items.reduce((sum, i) => sum + (Number(i.servings) || 0), 0),
    quantity: items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0),
    unit: items[0]?.unit || 'g',
    quantityMode: items[0]?.quantityMode || 'continuous'
  };
}

export function formatPayoff(changes) {
  const names = { calories: 'calorie', carbs: 'carb' };
  const amount = (key, v) => key === 'calories' ? `${Math.round(v)} kcal`
    : `${Math.round(v * 10) / 10} ${key === 'sodium' || key === 'potassium' ? 'mg' : 'g'}`;
  const material = changes.filter(c => Math.abs(c.size) >= PRECISION.MACRO_MATERIALITY_EPS)
    .sort((a, b) => Math.abs(b.size) - Math.abs(a.size));
  const better = material.filter(c => c.size > 0).slice(0, 2).map(c =>
    c.after < 0.05
      ? `Closes your ${amount(c.key, c.before)} ${c.key === 'calories' ? '' : `${names[c.key] || c.key} `}gap`
      : `Cuts your ${names[c.key] || c.key} gap by ${amount(c.key, c.closed)}`);
  if (!better.length) return null;
  const worse = material.filter(c => c.size < 0).map(c =>
    `${amount(c.key, -c.closed)} further off on ${c.key}`);
  return `${better.join('. ')}.${worse.length ? ` Trade-off: ${worse.join(', ')}.` : ''}`;
}
