// Grocery picks must be solver-verified: each one listed makes today's plan better.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { URL } from 'node:url';

{
  const box = {};
  const code = fs.readFileSync(new URL('../src/vendor/solver.js', import.meta.url), 'utf8');
  new Function('window', 'self', 'exports', 'module', code)(box, box);
  global.solver = box.solver;
}

const { solveModel } = await import('../src/solver/solver.js');
const { state: defaultState } = await import('../src/core/state.js');
const { getRecommendations, getRecommendationsAsync, applyRecommendation } = await import('../src/recommendation/recommendation.js');
const { orderPicks, mostEatenInADay } = await import('../src/recommendation/restock.js');

const food = (id, extra) => ({
  id, name: id, servingSize: 100, unit: 'g', calories: 0, protein: 0, carbs: 0, fat: 0,
  fiber: 0, sodium: 0, potassium: 0, minServings: 0, maxServings: 6,
  quantityMode: 'continuous', availability: 'out', preference: 'neutral', ...extra
});
const chicken = food('Chicken', { calories: 165, protein: 31, fat: 3.6, availability: 'normal' });
const makeState = ingredients => ({
  ...structuredClone(defaultState),
  ingredients: structuredClone(ingredients),
  targets: { calories: 1750, protein: 150, carbs: 170, fat: 50 },
  mealConstraints: { minIngredients: 0, maxIngredients: 12 },
  maxTotalError: 5,
  micronutrientOptimization: { enabled: false, weight: 1 }
});
const rice = food('Rice', { calories: 130, protein: 3, carbs: 28, fat: 0.3 });
const celery = food('Celery', { calories: 14, protein: 0.7, carbs: 3, fat: 0.2, maxServings: 1 });
const error = state => solveModel(state, { validate: false }).objectives.stage1;
const names = out => out.groceryRecommendations.map(g => g.ingredientName);

test('only missing foods that lower error are listed, and restocking delivers', () => {
  const state = makeState([chicken, rice, food('Water')]);
  const out = getRecommendations(state);
  assert.deepEqual(names(out), ['Rice'], 'not the owned chicken, not the useless water');
  assert.equal(out.groceryChecked, 2);
  const [pick] = out.groceryRecommendations;
  const before = error(state);
  assert.ok(applyRecommendation(state, {
    type: 'GROCERY_RESTOCK', ingredientId: pick.ingredientId, to: 'normal', stateFingerprint: out.stateFingerprint
  }, { autoSolve: false, autoPersist: false }).success);
  assert.ok(Math.abs((before - error(state)) - pick.drop) < 1e-3);
});

test('a food whose gain is trivial is not listed', () => {
  const state = makeState([chicken, rice, { ...celery, calories: 4, carbs: 1, protein: 0, fat: 0 }]);
  state.ingredients[1].availability = 'normal';
  const out = getRecommendations(state);
  assert.deepEqual(names(out), []);
  assert.equal(out.groceryChecked, 1);
});

test('async analysis returns the same picks', async () => {
  const state = makeState([chicken, rice, celery]);
  assert.deepEqual(names(await getRecommendationsAsync(state)), names(getRecommendations(state)));
});

test('near-equal drops: fewer servings ranks first; a clearly bigger drop still wins', () => {
  const pick = (ingredientName, drop, servingsUsed) => ({ ingredientName, drop, servingsUsed });
  const ordered = orderPicks([pick('Small', 0.5, 5), pick('Big', 0.48, 2), pick('Weak', 0.2, 1)]);
  assert.deepEqual(ordered.map(p => p.ingredientName), ['Big', 'Small', 'Weak']);
});

test('most eaten in a day counts only eaten amounts of that food', () => {
  const history = {
    a: { items: [{ ingredientId: 'R', servings: 1, isEaten: true }, { ingredientId: 'R', servings: 1.5, isEaten: true }] },
    b: { items: [{ ingredientId: 'R', servings: 9, isEaten: false }, { ingredientId: 'X', servings: 9, isEaten: true }] }
  };
  assert.equal(mostEatenInADay(history, 'R'), 2.5);
  assert.equal(mostEatenInADay(history, 'Z'), null);
});
