import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { UI } from '../src/ui/render.js';
import {
  buildPlanAdjustmentNutritionRows,
  resolveCompletePlanTotals,
  computePlanFoodChanges,
  formatPlanAdjustmentSolverStatus
} from '../src/ui/recommendationsFormat.js';
import { state, generateStateFingerprint } from '../src/core/state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function withMockEnv(fn) {
  const origDoc = globalThis.document;
  const origCache = UI.recommendationCache;
  const origDebug = UI.recommendationDebugLog;
  const origState = {
    targets: state.targets,
    targetModes: state.targetModes,
    ingredients: state.ingredients,
    customFoods: state.customFoods,
    meals: state.meals,
    result: state.result
  };
  const elements = {
    'recommendation-cards-container': { innerHTML: '' },
    'recommend-count-badge': { textContent: '' },
    'recommend-status-badge': { textContent: '', style: {} }
  };
  globalThis.document = {
    getElementById(id) {
      return elements[id] || null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      let text = '';
      return {
        set textContent(v) { text = String(v); },
        get innerHTML() {
          return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        }
      };
    }
  };
  try {
    return fn(elements);
  } finally {
    UI.recommendationCache = origCache;
    UI.recommendationDebugLog = origDebug;
    Object.assign(state, origState);
    globalThis.document = origDoc;
  }
}

test('buildPlanAdjustmentNutritionRows computes full-day Now/After/Change/Target, deviation tags, missing & incomplete states', () => {
  const now = {
    calories: 2300, caloriesUnknown: false,
    protein: 145, proteinUnknown: false,
    carbs: 280, carbsUnknown: false,
    fat: 60, fatUnknown: false,
    fiber: 22, fiberUnknown: false,
    sodium: 2450, sodiumUnknown: false,
    potassium: null, potassiumUnknown: true
  };
  const after = {
    calories: 2335, caloriesUnknown: false,
    protein: 151, proteinUnknown: false,
    carbs: 291, carbsUnknown: false,
    fat: 62, fatUnknown: false,
    fiber: 20, fiberUnknown: true, // incomplete partial sum below min 25 -> must NOT say short!
    sodium: 2500, sodiumUnknown: true, // partial sum ALREADY > max 2300 -> MUST say over!
    potassium: null, potassiumUnknown: true
  };
  const targets = {
    calories: 2335,
    protein: 151,
    carbs: 291,
    fat: 62,
    fiber: 25,
    sodium: 2300,
    potassium: 3400
  };
  const modes = {
    calories: 'exact',
    protein: 'exact',
    carbs: 'exact',
    fat: 'exact',
    fiber: 'min',
    sodium: 'max',
    potassium: 'min'
  };

  const rows = buildPlanAdjustmentNutritionRows(now, after, targets, modes);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows.map(r => r.label), ['Calories', 'Protein', 'Carbs', 'Fat', 'Fiber', 'Sodium', 'Potassium']);

  const byKey = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.equal(byKey.calories.nowText, '2300 kcal');
  assert.equal(byKey.calories.afterText, '2335 kcal');
  assert.equal(byKey.calories.changeText, '+35 kcal');
  assert.equal(byKey.calories.targetText, '2335 kcal');
  assert.equal(byKey.calories.deviationTag, null);

  assert.equal(byKey.protein.changeText, '+6 g');
  assert.equal(byKey.carbs.changeText, '+11 g');
  assert.equal(byKey.fat.changeText, '+2 g');

  // Incomplete fiber below min: marked ≥20, NOT falsely labeled short
  assert.equal(byKey.fiber.afterText, '≥20 g');
  assert.equal(byKey.fiber.afterIncomplete, true);
  assert.equal(byKey.fiber.changeIncomplete, true);
  assert.equal(byKey.fiber.deviationTag, null);
  assert.equal(byKey.fiber.targetText, 'min 25 g');

  // Partial sodium already exceeding max 2300: marked ≥2500 AND over
  assert.equal(byKey.sodium.afterText, '≥2500 mg');
  assert.equal(byKey.sodium.deviationTag, 'over');
  assert.equal(byKey.sodium.targetText, 'max 2300 mg');

  // Missing potassium stays '—' (never '0')
  assert.equal(byKey.potassium.nowText, '—');
  assert.equal(byKey.potassium.afterText, '—');
  assert.equal(byKey.potassium.changeText, '—');
  assert.equal(byKey.potassium.targetText, 'min 3400 mg');

  // Complete fiber below min -> MUST display 'short'
  const completeShort = buildPlanAdjustmentNutritionRows(now, { ...after, fiber: 21, fiberUnknown: false }, targets, modes);
  const fibRow = completeShort.find(r => r.key === 'fiber');
  assert.equal(fibRow.afterText, '21 g');
  assert.equal(fibRow.deviationTag, 'short');
});

test('resolveCompletePlanTotals calculates missing micros via existing nutrition functions without mutating input', () => {
  const resultObj = {
    mealResults: [{
      id: 'plan',
      items: [
        { id: 'A', name: 'Oats', servings: 2, quantity: 80, unit: 'g', calories: 300, protein: 10, carbs: 54, fat: 6 },
        { id: 'B', name: 'Milk', servings: 1, quantity: 240, unit: 'mL', calories: 120, protein: 8, carbs: 12, fat: 5 }
      ]
    }],
    totals: { calories: 420, protein: 18, carbs: 66, fat: 11 },
    combinedTotals: { calories: 420, protein: 18, carbs: 66, fat: 11 }
  };
  const ingredients = [
    { id: 'A', name: 'Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fat: 3, fiber: 4, sodium: 0, potassium: 150 },
    { id: 'B', name: 'Milk', servingSize: 240, unit: 'mL', calories: 120, protein: 8, carbs: 12, fat: 5, fiber: 0, sodium: 110, potassium: 360 }
  ];
  const snapshot = JSON.stringify(resultObj);

  const totals = resolveCompletePlanTotals(resultObj, null, ingredients, [], [{ id: 'plan', name: 'Plan', pct: 100 }]);
  assert.equal(JSON.stringify(resultObj), snapshot, 'must not mutate input result');
  assert.equal(totals.fiber, 8);
  assert.equal(totals.sodium, 110);
  assert.equal(totals.potassium, 660);
  assert.equal(totals.fiberUnknown, false);
});

test('computePlanFoodChanges reports all other changed foods excluding primary adjustment ingredient', () => {
  const base = {
    mealResults: [{
      id: 'plan',
      items: [
        { id: 'LATTE', name: 'Premier Protein Latte Shake', servings: 1, quantity: 325, unit: 'mL', quantityMode: 'discrete' },
        { id: 'OATS', name: 'Oats', servings: 2, quantity: 80, unit: 'g', quantityMode: 'continuous' },
        { id: 'OLD', name: 'Honey', servings: 1, quantity: 21, unit: 'g', quantityMode: 'continuous' }
      ]
    }]
  };
  const after = {
    mealResults: [{
      id: 'plan',
      items: [
        { id: 'LATTE', name: 'Premier Protein Latte Shake', servings: 2, quantity: 650, unit: 'mL', quantityMode: 'discrete' },
        { id: 'OATS', name: 'Oats', servings: 1.5, quantity: 60, unit: 'g', quantityMode: 'continuous' },
        { id: 'NEW', name: 'Almonds', servings: 1, quantity: 28, unit: 'g', quantityMode: 'continuous' }
      ]
    }]
  };

  const changes = computePlanFoodChanges(base, after, { excludeIngredientId: 'LATTE' });
  assert.equal(changes.length, 3);
  assert.deepEqual(changes.map(c => [c.id, c.changeType]), [
    ['NEW', 'added'],
    ['OLD', 'removed'],
    ['OATS', 'changed']
  ]);
});

test('formatPlanAdjustmentSolverStatus reflects actual solver status honestly', () => {
  assert.equal(formatPlanAdjustmentSolverStatus({ certification: 'PROVEN_OPTIMAL', isProvenOptimal: true }).text, 'Proven optimal');
  assert.equal(formatPlanAdjustmentSolverStatus({ certification: 'OPTIMAL_WITHIN_TOLERANCE' }).text, 'Optimal within tolerance');
  assert.equal(formatPlanAdjustmentSolverStatus({ certification: 'FEASIBLE_TIMEOUT' }).text, 'Feasible (time limit reached)');
  assert.equal(formatPlanAdjustmentSolverStatus({ certification: 'FEASIBLE_UNPROVEN' }).text, 'Feasible (optimality unproven)');
  assert.equal(formatPlanAdjustmentSolverStatus({ certification: 'FEASIBLE_TIMEOUT', isUnresolved: true }).text, 'Feasible (time limit) · unresolved');
  assert.equal(formatPlanAdjustmentSolverStatus({}).text, 'Solver status unavailable');
});

test('renderRecommendationsTab renders compact monochrome 5-column Plan Adjustments table with Details disclosure', () => {
  withMockEnv((elements) => {
    state.targets = { calories: 2335, protein: 151, carbs: 291, fat: 62, fiber: 25, sodium: 2300, potassium: 3400 };
    state.targetModes = { calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact', fiber: 'min', sodium: 'max', potassium: 'min' };
    state.meals = [{ id: 'plan', name: 'Plan', pct: 100 }];
    state.customFoods = [];
    state.ingredients = [
      { id: 'LATTE', name: 'Premier Protein Latte Shake', servingSize: 325, unit: 'mL', calories: 160, protein: 30, carbs: 5, fat: 3, fiber: 1, sodium: 290, potassium: 420 },
      { id: 'OATS', name: 'Rolled Oats', servingSize: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fat: 3, fiber: 4, sodium: 0, potassium: 150 }
    ];
    state.result = {
      mealResults: [{
        id: 'plan',
        items: [
          { id: 'LATTE', name: 'Premier Protein Latte Shake', servings: 1, quantity: 325, unit: 'mL', quantityMode: 'discrete', calories: 160, protein: 30, carbs: 5, fat: 3 },
          { id: 'OATS', name: 'Rolled Oats', servings: 2, quantity: 80, unit: 'g', quantityMode: 'continuous', calories: 300, protein: 10, carbs: 54, fat: 6 }
        ]
      }],
      totals: { calories: 460, protein: 40, carbs: 59, fat: 9, fiber: 9, sodium: 290, potassium: 720 }
    };

    const candAfterResult = {
      mealResults: [{
        id: 'plan',
        items: [
          { id: 'LATTE', name: 'Premier Protein Latte Shake', servings: 2, quantity: 650, unit: 'mL', quantityMode: 'discrete', calories: 320, protein: 60, carbs: 10, fat: 6 },
          { id: 'OATS', name: 'Rolled Oats', servings: 1, quantity: 40, unit: 'g', quantityMode: 'continuous', calories: 150, protein: 5, carbs: 27, fat: 3 }
        ]
      }],
      // Intentionally omit fiber, sodium, potassium so UI must derive them via existing nutrition functions
      totals: { calories: 470, protein: 65, carbs: 37, fat: 9 },
      combinedTotals: { calories: 470, protein: 65, carbs: 37, fat: 9 }
    };

    UI.recommendationCache = {
      stateFingerprint: generateStateFingerprint(state),
      groceryRecommendations: [],
      planAdjustments: [{
        id: 'cap_LATTE_2',
        type: 'INCREASE_CAPACITY',
        ingredientId: 'LATTE',
        ingredientName: 'Premier Protein Latte Shake',
        from: 1,
        to: 2,
        deltaServings: 1,
        label: 'Increase Premier Protein Latte Shake by 1 serving',
        normalizedScore: 0.72,
        objectiveImprovement: 0.0425,
        objectiveInterval: { valid: true, exact: false, lower: 0.1234, upper: 0.1245 },
        certification: 'FEASIBLE_TIMEOUT',
        solverStatus: 'FEASIBLE_TIMEOUT',
        comparisonStatus: 'separated',
        isProvenOptimal: false,
        remainingOpenNodes: 14,
        stateFingerprint: generateStateFingerprint(state)
      }],
      rawSimulations: [{ candidate: { id: 'cap_LATTE_2' }, result: candAfterResult }],
      auditTrail: { hasUncertainty: true, rankingCertainty: 'separated_non_optimal' },
      baselineSummary: {
        feasible: true,
        isProvenOptimal: true,
        totals: { calories: 460, protein: 40, carbs: 59, fat: 9, fiber: 9, sodium: 290, potassium: 720, fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false },
        deviations: {}
      }
    };

    UI.renderRecommendationsTab();
    const html = elements['recommendation-cards-container'].innerHTML;

    // Heading & action header
    assert.ok(html.includes('Plan Adjustments'));
    assert.ok(html.includes('Eat 1 more serving of Premier Protein Latte Shake'));
    assert.ok(html.includes('1 → 2 servings today. Apply raises the limit from 1 to 2.'));
    assert.ok(/pa-status-text[^>]*>(Closes|Cuts) your /.test(html), 'status row leads with the payoff');

    // Exact 5-column headers
    for (const h of ['Nutrient', 'Now', 'After', 'Change', 'Target']) {
      assert.ok(html.includes(`>${h}</th>`), `Missing column header ${h}`);
    }

    // Complete recommended plan micros derived via recalculateSolverResultMicros (NOT single-item delta!)
    // After = 2*LATTE + 1*OATS => fiber 2*1+4=6, sodium 2*290+0=580, potassium 2*420+150=990
    assert.ok(html.includes('6<span class="pa-u"> g</span>'));
    assert.ok(html.includes('580<span class="pa-u"> mg</span>'));
    assert.ok(html.includes('990<span class="pa-u"> mg</span>'));

    // Text-only deviation indicators
    assert.ok(html.includes('<span class="pa-dev-tag">short</span>'));

    // Compact grey status row + Apply button; NO bright white warning banner
    assert.ok(html.includes('class="pa-status-row"'));
    assert.ok(html.includes('Feasible (time limit reached)'));
    assert.ok(html.includes('>Apply</button>'));
    assert.ok(!html.includes('recommend-stale-banner'));

    // Technical diagnostics and changed foods are strictly inside collapsed <details>
    const detailsStart = html.indexOf('<details class="pa-details">');
    assert.ok(detailsStart > -1 && !html.slice(detailsStart, detailsStart + 40).includes('open'));
    const outsideDetails = html.slice(0, detailsStart);
    const insideDetails = html.slice(detailsStart);
    assert.ok(!outsideDetails.includes('ΔJ'));
    assert.ok(!outsideDetails.includes('FEASIBLE_TIMEOUT'));
    assert.ok(!outsideDetails.includes('nodes:'));
    assert.ok(!outsideDetails.includes('Rolled Oats'));
    assert.ok(insideDetails.includes('ΔJ'));
    assert.ok(insideDetails.includes('FEASIBLE_TIMEOUT'));
    assert.ok(insideDetails.includes('nodes: 14'));
    assert.ok(insideDetails.includes('[0.123400, 0.124500]'));
    assert.ok(insideDetails.includes('Rolled Oats'));
    assert.ok(insideDetails.includes('80 g → 40 g'));

    // Zero semantic colors inside Plan Adjustments CSS
    const css = fs.readFileSync(path.join(ROOT, 'styles/components/recommendations.css'), 'utf8');
    const paCss = css.slice(css.indexOf('PLAN ADJUSTMENTS — Compact'));
    assert.ok(!/status-(error|success|warning)|severity-/i.test(paCss), 'Plan Adjustments CSS must not use severity/semantic colors');
    const hexColors = (paCss.match(/#[0-9a-f]{3,6}\b/gi) || []).filter(c => c.toLowerCase() !== '#0c0c0e');
    assert.deepEqual(hexColors, [], 'Plan Adjustments CSS must remain strictly monochrome');
    assert.ok(paCss.includes('font-variant-numeric: tabular-nums'));
    assert.ok(paCss.includes('box-sizing: border-box'));
    assert.ok(paCss.includes('max-width: 440px'));
    assert.ok(paCss.includes('container-type: inline-size'));
  });
});
