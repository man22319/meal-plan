import test from 'node:test';
import assert from 'node:assert/strict';

import { UI } from '../src/ui/render.js';
import {
  normalizeGroceryRelativeScores,
  formatRelativeFit,
  formatGroceryPrimaryReason,
  formatGroceryAvailabilityLabel,
  formatGroceryCardSolverMeta
} from '../src/ui/recommendationsFormat.js';
import { getGroceryRecommendations } from '../src/recommendation/grocery.js';
import { generateStateFingerprint } from '../src/core/state.js';

function withMockDocument(fn) {
  const origDoc = globalThis.document;
  const origCache = UI.recommendationCache;
  const origDebug = UI.recommendationDebugLog;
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
        set textContent(v) {
          text = String(v);
        },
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
    globalThis.document = origDoc;
  }
}

test('normalizeGroceryRelativeScores computes R_i = 100 * (S_i / S_max) and preserves order', () => {
  const items = [
    { ingredientName: 'First', score: 40 },
    { ingredientName: 'Top', score: 80 },
    { ingredientName: 'Third', score: 20 },
    { ingredientName: 'TiedTop', score: 80 }
  ];
  const snapshot = JSON.stringify(items);

  const normalized = normalizeGroceryRelativeScores(items);

  assert.equal(JSON.stringify(items), snapshot, 'must not mutate input objects or order');
  assert.deepEqual(
    normalized.map(e => e.item.ingredientName),
    ['First', 'Top', 'Third', 'TiedTop'],
    'must preserve original ordering'
  );
  assert.deepEqual(
    normalized.map(e => e.relativeFit),
    [50, 100, 25, 100]
  );
  assert.deepEqual(
    normalized.map(e => e.maxScore),
    [80, 80, 80, 80]
  );
  assert.deepEqual(
    normalized.map(e => formatRelativeFit(e.relativeFit)),
    ['50', '100', '25', '100']
  );
});

test('normalizeGroceryRelativeScores handles single item and near-max rounding cleanly', () => {
  const single = normalizeGroceryRelativeScores([{ ingredientName: 'Solo', score: 48.7 }]);
  assert.equal(single[0].relativeFit, 100);
  assert.equal(formatRelativeFit(single[0].relativeFit), '100');

  // 49.9 / 50.0 = 99.8 should not visually masquerade as 100
  const close = normalizeGroceryRelativeScores([
    { ingredientName: 'Max', score: 50.0 },
    { ingredientName: 'Close', score: 49.9 }
  ]);
  assert.equal(formatRelativeFit(close[0].relativeFit), '100');
  assert.equal(formatRelativeFit(close[1].relativeFit), '99.8');

  // Values above 100 raw utility (due to urgency multiplier) still normalize cleanly to 100
  const overHundred = normalizeGroceryRelativeScores([
    { ingredientName: 'Boosted', score: 108 },
    { ingredientName: 'Normal', score: 54 }
  ]);
  assert.deepEqual(overHundred.map(e => formatRelativeFit(e.relativeFit)), ['100', '50']);
});

test('normalizeGroceryRelativeScores handles empty, zero, missing, non-finite, and non-numeric scores safely', () => {
  assert.deepEqual(normalizeGroceryRelativeScores([]), []);
  assert.deepEqual(normalizeGroceryRelativeScores(null), []);

  const allZero = normalizeGroceryRelativeScores([{ score: 0 }, { score: 0 }]);
  assert.deepEqual(allZero.map(e => e.relativeFit), [null, null]);
  assert.deepEqual(allZero.map(e => e.maxScore), [null, null]);
  assert.deepEqual(allZero.map(e => formatRelativeFit(e.relativeFit)), ['—', '—']);

  const allInvalid = normalizeGroceryRelativeScores([
    { score: undefined },
    { score: null },
    { score: NaN },
    { score: Infinity },
    { score: -Infinity },
    { score: '50' }
  ]);
  assert.deepEqual(allInvalid.map(e => e.relativeFit), [null, null, null, null, null, null]);
  assert.deepEqual(allInvalid.map(e => e.rawScore), [null, null, null, null, null, null]);

  const mixedValidAndInvalid = normalizeGroceryRelativeScores([
    { ingredientName: 'Zero', score: 0 },
    { ingredientName: 'Missing' },
    { ingredientName: 'NaN', score: NaN },
    { ingredientName: 'Inf', score: Infinity },
    { ingredientName: 'Half', score: 25 },
    { ingredientName: 'Max', score: 50 }
  ]);
  assert.deepEqual(
    mixedValidAndInvalid.map(e => formatRelativeFit(e.relativeFit)),
    ['0', '—', '—', '—', '50', '100']
  );
});

test('normalizeGroceryRelativeScores handles negative scores safely without rank inversion', () => {
  const allNegative = normalizeGroceryRelativeScores([
    { ingredientName: 'LessBad', score: -1 },
    { ingredientName: 'Worse', score: -5 }
  ]);
  assert.deepEqual(allNegative.map(e => e.relativeFit), [null, null]);
  assert.deepEqual(allNegative.map(e => e.maxScore), [null, null]);
  assert.deepEqual(allNegative.map(e => formatRelativeFit(e.relativeFit)), ['—', '—']);

  const mixedSign = normalizeGroceryRelativeScores([
    { ingredientName: 'Neg', score: -10 },
    { ingredientName: 'Zero', score: 0 },
    { ingredientName: 'Half', score: 25 },
    { ingredientName: 'Max', score: 50 }
  ]);
  assert.deepEqual(mixedSign.map(e => e.relativeFit), [null, 0, 50, 100]);
  assert.deepEqual(mixedSign.map(e => formatRelativeFit(e.relativeFit)), ['—', '0', '50', '100']);
});

test('normalization occurs against complete candidate set before display truncation', () => {
  const fullCandidates = [
    { ingredientName: 'DisplayedFirst', score: 40 },
    { ingredientName: 'DisplayedSecond', score: 20 },
    { ingredientName: 'TruncatedMax', score: 80 }
  ];

  // Normalize full set first, then truncate to 2 for display
  const displayed = normalizeGroceryRelativeScores(fullCandidates).slice(0, 2);
  assert.deepEqual(
    displayed.map(e => ({ name: e.item.ingredientName, fit: formatRelativeFit(e.relativeFit) })),
    [
      { name: 'DisplayedFirst', fit: '50' },
      { name: 'DisplayedSecond', fit: '25' }
    ]
  );

  // Also verify order preserved when non-truncated item is not the max
  assert.equal(displayed[0].item.ingredientName, 'DisplayedFirst');
});

test('renderRecommendationsTab renders compact grocery cards with Relative fit and progressive disclosure', () => {
  withMockDocument((elements) => {
    UI.recommendationCache = {
      stateFingerprint: generateStateFingerprint({}),
      groceryRecommendations: [
        {
          ingredientId: 'i_chick',
          ingredientName: 'Chicken <Breast>',
          servingSize: 100,
          unit: 'g',
          calories: 165,
          protein: 31,
          carbs: 0,
          fat: 3.6,
          score: 80,
          role: 'LEAN_PROTEIN',
          roleLabel: 'Protein Anchor',
          urgencyLabel: 'OUT → BUY',
          availability: 'out',
          isPoolItem: false,
          reasons: [
            'Adds useful planning capacity based on current pantry composition',
            'Strongly complements the current macro profile',
            'Adds a distinct, non-redundant macro profile',
            'Currently OUT OF STOCK in pantry'
          ],
          metrics: {
            marginalValue: 0.72,
            marginalSource: 'heuristic',
            complementarity: 0.68,
            macroRedundancy: 0.14
          }
        },
        {
          ingredientId: 'i_pool',
          ingredientName: 'Quinoa',
          servingSize: 100,
          unit: 'g',
          calories: 120,
          protein: 4.4,
          carbs: 21.3,
          fat: 1.9,
          score: 40,
          role: 'CLEAN_CARB',
          roleLabel: 'Carbohydrate Source',
          urgencyLabel: 'CANDIDATE',
          availability: 'candidate',
          isPoolItem: true,
          reasons: ['Adds a distinct, non-redundant macro profile'],
          metrics: {
            marginalValue: 0.45,
            marginalSource: 'heuristic',
            complementarity: 0.41,
            macroRedundancy: 0.22
          }
        },
        {
          ingredientId: 'i_stock',
          ingredientName: 'Oats',
          servingSize: 40,
          unit: 'g',
          calories: 150,
          protein: 5,
          carbs: 27,
          fat: 3,
          score: 20,
          role: 'CLEAN_CARB',
          roleLabel: 'Carbohydrate Source',
          urgencyLabel: 'AVAILABLE',
          availability: 'normal',
          isPoolItem: false,
          reasons: ['Adds useful planning capacity based on current pantry composition'],
          metrics: {
            marginalValue: 0.25,
            marginalSource: 'heuristic',
            complementarity: 0.30,
            macroRedundancy: 0.50
          }
        }
      ],
      planAdjustments: [],
      auditTrail: { hasUncertainty: false },
      baselineSummary: { feasible: true, isProvenOptimal: true, deviations: {} }
    };

    UI.renderRecommendationsTab();
    const html = elements['recommendation-cards-container'].innerHTML;

    // Relative fit labels and values (no "/100" rating label)
    assert.ok(html.includes('Relative fit'), 'must label metric Relative fit');
    assert.ok(!html.includes('/ 100'), 'must not display "/ 100"');
    assert.ok(!html.includes('/100'), 'must not display "/100"');
    assert.ok(!html.includes('Grocery Utility Score'), 'must not use Grocery Utility Score label');
    assert.ok(html.includes('>100<'), 'top candidate must display 100');
    assert.ok(html.includes('>50<'), 'second candidate must display 50');
    assert.ok(html.includes('>25<'), 'third candidate must display 25');

    // Escaping and concise nutrition/primary reason
    assert.ok(html.includes('Chicken &lt;Breast&gt;'), 'must escape HTML in ingredient name');
    assert.ok(html.includes('165 kcal · P 31.0g · C 0.0g · F 3.6g · 100 g'));
    assert.ok(html.includes('Fills gaps in your current macros'));
    assert.ok(html.includes('Adds variety to your macro mix'));
    assert.ok(html.includes('Supports current macro targets'));

    // Purchasing actions preserved
    assert.ok(html.includes('data-ing-id="i_chick"') && html.includes('>Restock<'));
    assert.ok(html.includes('data-ing-id="i_pool"') && html.includes('>Add<'));
    assert.ok(html.includes('>In stock<'));

    // Reduced badge clutter (no role/urgency pill badges on card face)
    assert.ok(!html.includes('recommend-role-badge'));
    assert.ok(!html.includes('recommend-urgency-badge'));
    assert.ok(!html.includes('OUT → BUY'));

    // Secondary details progressively disclosed inside <details>
    assert.ok(html.includes('<details class="grocery-details">'));
    assert.ok(html.includes('Marginal: 0.72'));
    assert.ok(html.includes('Complement: 0.68'));
    assert.ok(html.includes('Redundancy: 0.14'));
    assert.ok(html.includes('Raw: 80'));

    // Heuristic items must NOT display fabricated solver certification
    assert.ok(!html.includes('PROVEN'));
    assert.ok(!html.includes('UNRESOLVED'));
    assert.ok(!html.includes('UNUSABLE'));
    assert.ok(!html.includes('INFEASIBLE'));

    // Order preserved
    const posChick = html.indexOf('Chicken &lt;Breast&gt;');
    const posQuinoa = html.indexOf('Quinoa');
    const posOats = html.indexOf('Oats');
    assert.ok(posChick < posQuinoa && posQuinoa < posOats);
  });
});

test('solver certification, uncertainty, and missing metadata stay honest on grocery cards', () => {
  const cases = [
    {
      name: 'Proven',
      item: {
        ingredientName: 'ProvenItem',
        score: 90,
        availability: 'out',
        marginalStatus: 'improves',
        comparisonStatus: 'proven',
        certification: 'PROVEN_OPTIMAL',
        metrics: { marginalSource: 'solver', marginalValue: 0.9 },
        reasons: ['Directly expands future meal-plan optimization space']
      },
      expectBadge: 'PROVEN',
      expectClass: 'cert-proven',
      expectReason: 'Expands meal-plan options'
    },
    {
      name: 'SeparatedNonOptimal',
      item: {
        ingredientName: 'SeparatedItem',
        score: 70,
        availability: 'low',
        marginalStatus: 'improves',
        comparisonStatus: 'separated',
        certification: 'FEASIBLE_TIMEOUT',
        uncertaintyNote: 'Separated non-optimal comparison',
        metrics: { marginalSource: 'solver', marginalValue: 0.6 },
        reasons: ['Likely improves the future meal-plan objective (separated non-optimal interval, FEASIBLE_TIMEOUT)']
      },
      expectBadge: 'SEPARATED (FEASIBLE TIMEOUT)',
      expectClass: 'cert-separated',
      expectReason: 'Likely improves plan (non-optimal bound)'
    },
    {
      name: 'Unresolved',
      item: {
        ingredientName: 'UnresolvedItem',
        score: 30,
        availability: 'limited',
        marginalStatus: 'unresolved',
        comparisonStatus: 'unresolved',
        certification: 'FEASIBLE_TIMEOUT',
        uncertaintyNote: 'Intervals overlap',
        metrics: { marginalSource: 'solver', marginalValue: 0 },
        reasons: ['Marginal solver comparison is unresolved (optimality not proven or bounds unavailable)']
      },
      expectBadge: 'UNRESOLVED',
      expectClass: 'cert-unconfirmed',
      expectReason: 'Solver comparison unresolved; impact unconfirmed'
    },
    {
      name: 'Unusable',
      item: {
        ingredientName: 'UnusableItem',
        score: 20,
        availability: 'out',
        marginalStatus: 'unusable',
        comparisonStatus: 'unresolved',
        certification: 'TIMEOUT_NO_INCUMBENT',
        uncertaintyNote: 'No usable incumbent returned',
        metrics: { marginalSource: 'solver', marginalValue: 0 },
        reasons: ['Solver did not return a usable feasible outcome for this item']
      },
      expectBadge: 'UNUSABLE',
      expectClass: 'cert-unconfirmed',
      expectReason: 'No usable solver result; impact unconfirmed'
    },
    {
      name: 'Infeasible',
      item: {
        ingredientName: 'InfeasibleItem',
        score: 10,
        availability: 'out',
        marginalStatus: 'infeasible',
        comparisonStatus: 'unresolved',
        certification: 'INFEASIBLE',
        uncertaintyNote: 'Counterfactual solve proved infeasible.',
        metrics: { marginalSource: 'solver', marginalValue: 0 },
        reasons: ['Counterfactual solver check was infeasible']
      },
      expectBadge: 'INFEASIBLE',
      expectClass: 'cert-unconfirmed',
      expectReason: 'Infeasible in solver check'
    },
    {
      name: 'MissingCert',
      item: {
        ingredientName: 'MissingCertItem',
        score: 45,
        availability: 'out',
        marginalStatus: 'improves',
        comparisonStatus: null,
        certification: null,
        metrics: { marginalSource: 'solver', marginalValue: 0.5 },
        reasons: []
      },
      expectBadge: null,
      expectClass: null,
      expectReason: 'Possible improvement (certification unavailable)'
    }
  ];

  for (const c of cases) {
    assert.equal(formatGroceryCardSolverMeta(c.item).badgeLabel, c.expectBadge, `${c.name} badge`);
    assert.equal(formatGroceryPrimaryReason(c.item), c.expectReason, `${c.name} primary reason`);
  }

  withMockDocument((elements) => {
    UI.recommendationCache = {
      stateFingerprint: generateStateFingerprint({}),
      groceryRecommendations: cases.map(c => c.item),
      planAdjustments: [],
      auditTrail: { hasUncertainty: true, rankingCertainty: 'unresolved' },
      baselineSummary: { feasible: true, isProvenOptimal: false, deviations: {} }
    };
    UI.renderRecommendationsTab();
    const html = elements['recommendation-cards-container'].innerHTML;

    assert.ok(html.includes('cert-proven'));
    assert.ok(html.includes('cert-separated'));
    assert.ok(html.includes('cert-unconfirmed'));
    assert.ok(html.includes('PROVEN'));
    assert.ok(html.includes('SEPARATED (FEASIBLE TIMEOUT)'));
    assert.ok(html.includes('UNRESOLVED'));
    assert.ok(html.includes('UNUSABLE'));
    assert.ok(html.includes('INFEASIBLE'));
    assert.ok(html.includes('Marginal: unconfirmed'));
    assert.ok(html.includes('Marginal: unavailable'));
    assert.ok(html.includes('Marginal: infeasible'));
    assert.ok(html.includes('Possible improvement (certification unavailable)'));
    assert.ok(html.includes('Intervals overlap'));
    assert.ok(html.includes('No usable incumbent returned'));
    assert.ok(html.includes('Counterfactual solve proved infeasible.'));
  });
});

test('legacy grocery items and live heuristic output render cleanly without fabricated certainty', () => {
  assert.equal(formatGroceryAvailabilityLabel({ availability: 'out' }), 'Out of stock');
  assert.equal(formatGroceryAvailabilityLabel({ availability: 'limited' }), 'Limited stock');
  assert.equal(formatGroceryAvailabilityLabel({ availability: 'low' }), 'Low stock');
  assert.equal(formatGroceryAvailabilityLabel({ availability: 'normal' }), null);
  assert.equal(formatGroceryAvailabilityLabel({ availability: 'candidate' }), null);
  assert.equal(formatGroceryAvailabilityLabel({}), null);

  const legacyItem = {
    ingredientName: 'Eggs',
    score: 42,
    calories: 140,
    protein: 12,
    carbs: 1,
    fat: 10
  };
  assert.equal(formatGroceryPrimaryReason(legacyItem), '');

  const liveRecs = getGroceryRecommendations({
    targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 },
    weights: { calories: 1, protein: 1, carbs: 0.5, fat: 0.5 },
    ingredients: [
      { id: 'p1', name: 'Chicken', calories: 165, protein: 31, carbs: 0, fat: 3.6, availability: 'out' },
      { id: 'c1', name: 'Rice', calories: 205, protein: 4.3, carbs: 45, fat: 0.4, availability: 'low' },
      { id: 'f1', name: 'Olive Oil', calories: 119, protein: 0, carbs: 0, fat: 13.5, availability: 'normal' }
    ]
  }, { limit: 3 });

  withMockDocument((elements) => {
    UI.recommendationCache = {
      stateFingerprint: generateStateFingerprint({}),
      groceryRecommendations: [legacyItem, ...liveRecs],
      planAdjustments: [],
      auditTrail: { hasUncertainty: false },
      baselineSummary: { feasible: true, isProvenOptimal: true, deviations: {} }
    };
    UI.renderRecommendationsTab();
    const html = elements['recommendation-cards-container'].innerHTML;

    assert.ok(html.includes('Eggs'));
    assert.ok(html.includes('Chicken'));
    assert.ok(html.includes('Rice'));
    assert.ok(html.includes('Olive Oil'));
    assert.ok(html.includes('Relative fit'));
    assert.ok(html.includes('>100<'), 'highest-scored candidate must display 100');
    assert.ok(!html.includes('NaN'));
    assert.ok(!html.includes('PROVEN'));
    assert.ok(!html.includes('/100'));
  });
});

test('solver-verified picks lead with the payoff, and an empty result says so', () => {
  withMockDocument((elements) => {
    const pick = {
      ingredientId: 'R', ingredientName: 'Rice', availability: 'out', servingSize: 100, unit: 'g',
      calories: 130, protein: 3, carbs: 28, fat: 0.3, errorBefore: 1, errorAfter: 0.4, drop: 0.6,
      servingsUsed: 4, quantityUsed: 400, quantityMode: 'continuous', mostEaten: 2, score: 100,
      payoff: 'Cuts your carb gap by 112 g.', marginalStatus: 'improves', certification: 'PROVEN_OPTIMAL'
    };
    const cache = {
      stateFingerprint: generateStateFingerprint({}), groceryRecommendations: [pick], groceryChecked: 1,
      planAdjustments: [], auditTrail: {}, baselineSummary: { feasible: true, deviations: {} }
    };
    UI.recommendationCache = cache;
    UI.renderRecommendationsTab();
    let html = elements['recommendation-cards-container'].innerHTML;
    assert.ok(html.includes('Cuts your carb gap by 112 g. You’d eat 4 servings (400 g).'));
    assert.ok(html.includes('Your most in one day so far is 2.'));
    assert.ok(html.includes('−60%'));
    assert.ok(!html.includes('Relative fit'));

    UI.recommendationCache = { ...cache, groceryRecommendations: [] };
    UI.renderRecommendationsTab();
    html = elements['recommendation-cards-container'].innerHTML;
    assert.ok(html.includes('Nothing you could restock would lower today’s error.'));
  });
});
