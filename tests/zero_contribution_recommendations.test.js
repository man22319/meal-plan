// Regression tests: plan adjustments that change nothing, or add error, must not be surfaced.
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
const { simulateCandidate } = await import('../src/recommendation/simulation.js');
const { rankRecommendations } = await import('../src/recommendation/scoring.js');
const { getRecommendations, formatResult, applyRecommendation } = await import('../src/recommendation/recommendation.js');
const { computeGapChanges, closesMaterialGap, formatPayoff, foodAmount } = await import('../src/recommendation/payoff.js');

// ── Real solver: food lists reduced from the reporter's own ingredient export ──
const NO_OP_FOODS = [
  {"id": "45GJ", "name": "Crispy Fried Onions", "servingSize": 7, "unit": "g", "calories": 45, "protein": 0, "carbs": 3, "fiber": 0, "fat": 3.5, "sodium": 55, "potassium": 15, "minServings": 0, "maxServings": 8, "quantityMode": "continuous", "availability": "normal", "preference": "preferred"},
  {"id": "PK0V", "name": "Slate Protein Vanilla Shake", "servingSize": 325, "unit": "mL", "calories": 150, "protein": 32, "carbs": 2, "fiber": 2, "fat": 0.5, "sodium": 310, "potassium": 204, "minServings": 0, "maxServings": 1, "quantityMode": "discrete", "availability": "normal", "preference": "neutral", "density": 1.03},
  {"id": "KXKD", "name": "Slate Protein Mocha Shake", "servingSize": 325, "unit": "mL", "calories": 140, "protein": 32, "carbs": 5, "fiber": 2, "fat": 0.5, "sodium": 290, "potassium": 368, "minServings": 0, "maxServings": 3, "quantityMode": "discrete", "availability": "normal", "preference": "neutral", "density": 1.03},
  {"id": "5TST", "name": "Twix Minis", "servingSize": 10, "unit": "g", "calories": 50, "protein": 1, "carbs": 10, "fiber": 0, "fat": 4, "sodium": 20, "potassium": 20, "minServings": 0, "maxServings": 5, "quantityMode": "continuous", "availability": "normal", "preference": "neutral"},
  {"id": "YJ4P", "name": "Wellesley Farms Boneless Buffalo Chicken Bites", "servingSize": 84, "unit": "g", "calories": 170, "protein": 11, "carbs": 14, "fiber": 1, "fat": 8, "sodium": 540, "potassium": 390, "minServings": 0, "maxServings": 5, "quantityMode": "continuous", "availability": "normal", "preference": "neutral"}
];

const MORE_ERROR_FOODS = [
  {"id": "TPBJ", "name": "Beach Cliff Sardines in Soybean Oil", "servingSize": 70, "unit": "g", "calories": 180, "protein": 13, "carbs": 0, "fiber": 0, "fat": 14, "sodium": 320, "potassium": 160, "minServings": 0, "maxServings": 1, "quantityMode": "discrete", "availability": "normal", "preference": "neutral"},
  {"id": "MSFJ", "name": "Premier Protein Powder", "servingSize": 39, "unit": "g", "calories": 150, "protein": 30, "carbs": 3, "fiber": 0, "fat": 2, "sodium": 170, "potassium": 160, "minServings": 0, "maxServings": 5, "quantityMode": "continuous", "availability": "normal", "preference": "neutral"},
  {"id": "CH5B", "name": "Goya Coconut Water", "servingSize": 480, "unit": "mL", "calories": 170, "carbs": 39, "protein": 0, "fiber": 0, "fat": 1.5, "sodium": 110, "potassium": 1040, "minServings": 0, "maxServings": 3, "quantityMode": "discrete", "availability": "normal", "preference": "neutral", "density": 1.03},
  {"id": "BXXT", "name": "Kind Protein Bar (Peanut)", "servingSize": 50, "unit": "g", "calories": 250, "protein": 12, "carbs": 17, "fiber": 5, "fat": 18, "sodium": 140, "potassium": 210, "minServings": 0, "maxServings": 1, "quantityMode": "discrete", "availability": "normal", "preference": "neutral"},
  {"id": "60EZ", "name": "Barbell (Banana ) Protein Bar", "servingSize": 55, "unit": "g", "calories": 220, "protein": 20, "carbs": 18, "fiber": 3, "fat": 9, "sodium": 120, "potassium": 110, "minServings": 0, "maxServings": 2, "quantityMode": "discrete", "availability": "normal", "preference": "neutral"},
  {"id": "PK0V", "name": "Slate Protein Vanilla Shake", "servingSize": 325, "unit": "mL", "calories": 150, "protein": 32, "carbs": 2, "fiber": 2, "fat": 0.5, "sodium": 310, "potassium": 204, "minServings": 0, "maxServings": 1, "quantityMode": "discrete", "availability": "normal", "preference": "neutral", "density": 1.03},
  {"id": "KXKD", "name": "Slate Protein Mocha Shake", "servingSize": 325, "unit": "mL", "calories": 140, "protein": 32, "carbs": 5, "fiber": 2, "fat": 0.5, "sodium": 290, "potassium": 368, "minServings": 0, "maxServings": 3, "quantityMode": "discrete", "availability": "normal", "preference": "neutral", "density": 1.03},
  {"id": "1TVH", "name": "Sun-Maid Dried Whole Cranberries", "servingSize": 23, "unit": "g", "calories": 80, "protein": 0, "carbs": 20, "fiber": 1, "fat": 0, "sodium": 0, "potassium": 13, "minServings": 0, "maxServings": 5, "quantityMode": "discrete", "availability": "normal", "preference": "neutral"},
  {"id": "YJ4P", "name": "Wellesley Farms Boneless Buffalo Chicken Bites", "servingSize": 84, "unit": "g", "calories": 170, "protein": 11, "carbs": 14, "fiber": 1, "fat": 8, "sodium": 540, "potassium": 390, "minServings": 0, "maxServings": 5, "quantityMode": "continuous", "availability": "normal", "preference": "neutral"}
];

function realState(ingredients) {
  return {
    ...structuredClone(defaultState),
    ingredients: structuredClone(ingredients),
    targets: { calories: 1750, protein: 150, carbs: 170, fat: 50, fiber: 25, sodium: 2300, potassium: 3400 },
    mealConstraints: { minIngredients: 0, maxIngredients: 12 },
    weights: { calories: 5.1, protein: 5.2, carbs: 4.2, fat: 4.8, mealAllocation: 0, macroReconciliation: 0.5, preference: 3.8 },
    maxTotalError: 5,
    micronutrientOptimization: { enabled: true, weight: 1 }
  };
}

const quantities = result => Object.fromEntries(
  result.mealResults.flatMap(m => m.items || []).map(i => [i.id, i.quantity])
);

function analyze(foods, candidateId) {
  const state = realState(foods);
  const out = getRecommendations(state, { planOnly: true, groceryLimit: 0, limit: 20 });
  const sim = out.rawSimulations.find(s => s.candidate.id === candidateId);
  assert.ok(sim, `candidate ${candidateId} was generated`);
  assert.equal(sim.pruned, false, 'reached the eligibility gate');
  assert.equal(sim.certification, 'OPTIMAL_WITHIN_TOLERANCE');
  return { state, out, sim, surfaced: out.planAdjustments.some(r => r.id === candidateId) };
}

test('real solver: a reduction that returns the identical plan is not surfaced', () => {
  const { state, sim, surfaced } = analyze(NO_OP_FOODS, 'reduce_45GJ_4');
  const before = quantities(solveModel(state, { validate: false }).result);
  const after = quantities(sim.result);
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    assert.ok(Math.abs((before[id] || 0) - (after[id] || 0)) < 1e-6, `${id} unchanged`);
  }
  assert.equal(surfaced, false);
});

test('real solver: a reduction that adds error is not surfaced, even if one macro improves', () => {
  const { sim, surfaced } = analyze(MORE_ERROR_FOODS, 'reduce_1TVH_2');
  assert.ok(sim.objectiveImprovement < -0.01, 'plan is materially worse');
  assert.equal(sim.comparisonStatus, 'separated');
  assert.ok([sim.calorieImprovement, sim.proteinImprovement, sim.carbImprovement, sim.fatImprovement]
    .some(v => v >= 0.1), 'a single macro does improve');
  assert.equal(surfaced, false);
});

test('real solver: an adjustment that closes a real gap stays visible', () => {
  const state = realState([{
    id: 'CHKN', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0,
    fiber: 0, fat: 3.6, sodium: 70, potassium: 250, minServings: 0, maxServings: 1,
    quantityMode: 'continuous', availability: 'normal', preference: 'neutral'
  }]);
  const out = getRecommendations(state, { planOnly: true, groceryLimit: 0 });
  assert.equal(out.planAdjustments[0]?.type, 'INCREASE_CAPACITY');
  assert.ok(out.planAdjustments[0].observedDeltaJ > 0.01);
});

// ── Injected solves: exact control of objectives, bounds and quantities ──
function solve({ stage1, stage2 = 0.1, width = 1e-4, proven = false, protein = 5, carbs = 10,
  grams = { a: 100, b: 50 }, twoStage = true }) {
  const certification = proven ? 'PROVEN_OPTIMAL' : 'OPTIMAL_WITHIN_TOLERANCE';
  const meta = value => ({ certification, objective: value, bestBound: proven ? value : value - width });
  const total = stage1 + stage2;
  const devs = Object.fromEntries(Object.entries({ calories: 0, protein, carbs, fat: 0 })
    .map(([k, v]) => [k, { absolute: v }]));
  return {
    feasible: true,
    certification,
    solverStatus: certification,
    isOptimal: true,
    isProvenOptimal: proven,
    bestBound: proven ? total : total - width,
    objectives: {
      mode: twoStage ? 'two_stage' : 'single_stage',
      stage1, stage2, total, activeSolveObjective: twoStage ? stage2 : total
    },
    twoStage: twoStage ? { enabled: true, stage1: meta(stage1), stage2: meta(stage2) } : undefined,
    result: {
      mealResults: [{ items: Object.entries(grams).map(([id, quantity]) => ({ id, quantity, servings: quantity / 100 })) }],
      combinedDeviations: devs
    }
  };
}

function pipeline(baseSpec, afterSpec) {
  const base = solve(baseSpec);
  const after = solve(afterSpec);
  const candidate = { id: 'reduce_a_2', type: 'REDUCE_CAPACITY', ingredientId: 'a', ingredientName: 'A', from: 5, to: 2, label: 'Reduce A' };
  const state = { targets: { calories: 1750, protein: 150, carbs: 170, fat: 50 }, ingredients: [{ id: 'a', name: 'A', maxServings: 5 }] };
  // A loose relaxation bound keeps Stage 2 from pruning, so the eligibility gate decides.
  const sim = simulateCandidate(state, candidate, base, {
    solve: (_s, opts) => (opts.relaxIntegrality ? solve({ ...afterSpec, stage1: 0, stage2: 0, proven: false, width: 0 }) : after)
  });
  assert.equal(sim.pruned, false);
  const ranked = rankRecommendations([sim]);
  return { sim, after, out: formatResult(ranked, 'fp', base, 1, [sim]) };
}

const BASE = { stage1: 1.31618 };
const assertHidden = ({ out }) => assert.deepEqual(out.planAdjustments, []);
const assertShown = ({ out }) => assert.equal(out.planAdjustments.length, 1);

test('zero displayed deltas with floating-point residuals are suppressed', () => {
  assertHidden(pipeline(BASE, { stage1: BASE.stage1 - 1e-12, protein: 5 - 1e-9, carbs: 10 - 1e-9 }));
});

test('small but meaningful nutrient gains stay visible', () => {
  assertShown(pipeline(BASE, { stage1: BASE.stage1 - 0.005, protein: 4.85 }));
});

test('a proven gain smaller than the MIP gap stays visible', () => {
  assertShown(pipeline({ ...BASE, proven: true }, { stage1: BASE.stage1 - 5e-4, proven: true, protein: 4.98 }));
});

test('ingredient changes that cancel nutritionally are suppressed', () => {
  assertHidden(pipeline(BASE, { ...BASE, grams: { a: 50, b: 100 } }));
});

test('compensatory changes with a gain inside solver tolerance are suppressed', () => {
  assertHidden(pipeline(
    { ...BASE, width: 1e-3 },
    { stage1: BASE.stage1 - 5e-4, width: 1e-3, carbs: 9.2, grams: { a: 40, b: 82, c: 70 } }
  ));
});

test('suppression leaves solver certification and interval untouched', () => {
  const run = pipeline(BASE, BASE);
  assertHidden(run);
  assert.equal(run.sim.certification, 'OPTIMAL_WITHIN_TOLERANCE');
  assert.equal(run.sim.isProvenOptimal, false);
  assert.deepEqual([run.sim.objectiveInterval.lower, run.sim.objectiveInterval.upper],
    [BASE.stage1 - 1e-4, BASE.stage1]);
  assert.equal(run.out.auditTrail.rejections[0].reasonCode, 'UNRESOLVED_COMPARISON');
});

test('a proven-worse Stage 1 is not rescued by a better Stage 2', () => {
  assertHidden(pipeline(
    { stage1: 0.967544, stage2: 0.083786 },
    { stage1: 0.968142, stage2: 0.082130, protein: 4.66 }
  ));
});

test('a worse Stage 1 with overlapping intervals is not rescued by a better Stage 2', () => {
  assertHidden(pipeline(
    { stage1: 0.967544, stage2: 0.083786, width: 1e-3 },
    { stage1: 0.968142, stage2: 0.082130, width: 1e-3, protein: 4.66 }
  ));
});

test('two-stage: a Stage 2 gain beyond tolerance with Stage 1 unchanged stays visible', () => {
  assertShown(pipeline({ ...BASE, stage2: 0.2 }, { ...BASE, stage2: 0.15 }));
});

test('single-stage: no-op suppressed, real gain kept', () => {
  assertHidden(pipeline({ ...BASE, twoStage: false }, { ...BASE, twoStage: false }));
  assertShown(pipeline({ ...BASE, twoStage: false }, { stage1: 1.2, twoStage: false, protein: 3 }));
});

// ── Cards describe what the person would do, and only when it is worth doing ──
const food = (id, extra) => ({
  id, name: id, servingSize: 100, unit: 'g', fiber: 0, sodium: 0, potassium: 0, minServings: 0,
  quantityMode: 'continuous', availability: 'normal', preference: 'neutral', ...extra
});

test('an increase raises the limit only as far as needed, and Apply delivers the card', () => {
  // 1750 kcal / 150 g P / 170 g C / 50 g F needs about 5.2 servings; the cap is 4.
  const state = { ...realState([food('Bowl', { calories: 337, protein: 28.8, carbs: 32.7, fat: 9.6, maxServings: 4 })]),
    micronutrientOptimization: { enabled: false, weight: 1 } };
  const out = getRecommendations(state, { planOnly: true, groceryLimit: 0 });
  const [rec] = out.planAdjustments;
  assert.equal(rec.from, 4);
  assert.equal(rec.to, 6, 'ceil of servings used, not the generic 1.5x step');
  const card = out.rawSimulations.find(s => s.candidate.id === rec.id).result;
  assert.ok(foodAmount(card, 'Bowl').servings > 4);

  assert.ok(applyRecommendation(state, rec, { autoSolve: false, autoPersist: false }).success);
  const applied = solveModel(state, { validate: false }).result;
  assert.ok(Math.abs(foodAmount(applied, 'Bowl').servings - foodAmount(card, 'Bowl').servings) < 1e-3);
});

test('a tightened capacity increase updates its id and singular label', () => {
  const state = { ...realState([food('Shake', {
    servingSize: 325, unit: 'mL', calories: 150, protein: 30, carbs: 5, fat: 2,
    maxServings: 4, quantityMode: 'discrete'
  })]), micronutrientOptimization: { enabled: false, weight: 1 } };
  const out = getRecommendations(state, { planOnly: true, groceryLimit: 0 });
  const [rec] = out.planAdjustments;
  assert.equal(rec.from, 4);
  assert.equal(rec.to, 5);
  assert.equal(rec.id, 'capacity_Shake_5');
  assert.equal(rec.label, 'Increase Shake by 1 serving (from 4 to 5)');
});

test('a real but trivial gain is not worth a card', () => {
  const state = { ...realState([food('Crumb', { calories: 4, protein: 0.3, carbs: 0.4, fat: 0.1, maxServings: 1 })]),
    micronutrientOptimization: { enabled: false, weight: 1 } };
  const out = getRecommendations(state, { planOnly: true, groceryLimit: 0 });
  assert.deepEqual(out.planAdjustments, []);
  assert.ok(out.auditTrail.rejections.some(r => /at least 1%/.test(r.reasonDetails)));
});

test('the payoff names the gap that closes and any trade-off', () => {
  const state = { targets: { calories: 1750, protein: 150, carbs: 170, fat: 50 } };
  const now = { calories: 1692, protein: 150, carbs: 170, fat: 50 };
  const changes = computeGapChanges(now, { ...now, calories: 1750, fat: 52 }, state);
  assert.ok(closesMaterialGap(changes));
  assert.equal(formatPayoff(changes), 'Closes your 58 kcal gap. Trade-off: 2 g further off on fat.');
  assert.ok(!closesMaterialGap(computeGapChanges(now, { ...now, calories: 1700 }, state)), '8 kcal is under 1%');
});
