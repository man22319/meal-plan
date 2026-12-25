// The optimizer solves ONE plan. This module is the only place that knows older data had several meals.
import { buildEatenItemRecord, resolveMealItemLock } from './consumptionLock.js';

export const PLAN = Object.freeze({ id: 'plan', name: 'Plan', pct: 100 });

/**
 * Folds meal-keyed consumption records into the single plan. Pure and idempotent.
 * Eaten amounts for one ingredient are summed, so nothing recorded is lost.
 */
export function toSinglePlan({ meals = [], ingredients = [], actuals = {}, eatenItems = {}, customFoods = [] } = {}) {
  const oldMeals = meals.length ? meals : [PLAN];
  // A lone meal keeps its identity, so existing keys and saved results stay valid.
  const plan = meals.length === 1 ? { ...meals[0], pct: 100 } : { ...PLAN };
  const nextActuals = {};
  const nextEaten = {};
  // Keys are `${mealRef}_${ingredientRef}`. Match on the ingredient, so a record survives
  // even if its meal is no longer listed. Aliases of one meal (id, name, index) count once.
  const refs = ingredients.flatMap((ing) => [ing.id, ing.name].filter(Boolean).map(ref => ({ ref, ing })))
    .sort((a, b) => b.ref.length - a.ref.length);
  const canonicalMeal = (ref) => {
    const at = oldMeals.findIndex((m, j) => m.id === ref || m.name === ref || String(j) === ref);
    return at === -1 ? ref : at;
  };
  const records = new Map(); // ingredient -> meal -> { a, e }
  for (const [field, dict] of [['a', actuals], ['e', eatenItems]]) {
    for (const [recordKey, record] of Object.entries(dict || {})) {
      const hit = refs.find(r => recordKey.endsWith(`_${r.ref}`));
      if (!hit || !record) continue;
      const meal = canonicalMeal(recordKey.slice(0, -(hit.ref.length + 1)));
      if (!records.has(hit.ing)) records.set(hit.ing, new Map());
      const byMeal = records.get(hit.ing);
      byMeal.set(meal, { ...byMeal.get(meal), [field]: record });
    }
  }

  ingredients.forEach((ing) => {
    const found = [...(records.get(ing)?.values() || [])];
    if (!found.length) return;
    const key = `${plan.id}_${ing.id || ing.name}`;
    if (found.length === 1) {
      if (found[0].a) nextActuals[key] = found[0].a;
      if (found[0].e) nextEaten[key] = found[0].e;
      return;
    }
    let locked = 0;
    let planned = 0;
    let anyActual = false;
    let anyLock = false;
    found.forEach(({ a, e }) => {
      const lock = resolveMealItemLock(a, e);
      if (!lock.locked) return;
      anyLock = true;
      anyActual = anyActual || lock.source === 'actual';
      locked += lock.lockQuantity;
      const p = lock.source === 'actual' ? a.plannedQuantityAtRecord : e.plannedQuantity;
      planned += Number.isFinite(p) ? p : lock.lockQuantity;
    });
    if (!anyLock) return;
    if (anyActual) {
      nextActuals[key] = { actualQuantity: locked, plannedQuantityAtRecord: planned };
    } else {
      nextEaten[key] = buildEatenItemRecord({ plannedQuantity: planned, eatenQuantity: locked, servingSize: ing.servingSize });
    }
  });

  return {
    meals: [plan],
    actuals: nextActuals,
    eatenItems: nextEaten,
    customFoods: customFoods.map(cf => ({ ...cf, meal: plan.id }))
  };
}
