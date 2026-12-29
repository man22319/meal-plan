// ═══════════════════════════════════════════════════════════════════
// SECTION 12 UI REDESIGNS & FEATURE 8 BUG AUDIT TEST SUITE
// ═══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (typeof global.localStorage === 'undefined') {
  const store = new Map();
  global.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

import { state, DEFAULT_MEALS } from '../src/core/state.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { ImportExport } from '../src/io/importExport.js';
import { aggregateIngredients, calculateConsumption } from '../src/core/consumption.js';
import { summarizeWeightConclusion } from '../src/core/stats.js';
import { APPRAISAL_METRICS } from '../src/core/appraiser.js';
import { UI } from '../src/ui/render.js';

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach(c => set.add(c)),
    remove: (...cls) => cls.forEach(c => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) { set.add(c); return true; }
      set.delete(c); return false;
    }
  };
}

function makeMockElement(id, initialClasses = []) {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    dataset: {},
    style: {},
    classList: createClassList(initialClasses),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    click: () => (listeners.get('click') || []).forEach(fn => fn({ target: el, preventDefault() {}, stopPropagation() {} })),
    querySelector: () => null,
    querySelectorAll: () => [],
    insertAdjacentElement: () => {},
    scrollIntoView: () => {},
    focus: () => {},
    remove: () => {}
  };
  return el;
}

export function runSection12AuditSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING SECTION 12 UI REDESIGN & FEATURE 8 BUG AUDIT SUITE        ');
  console.log('═══════════════════════════════════════════════════════════════════');

  const prevDoc = global.document;

  function withDom(ids, fn) {
    const domMap = new Map();
    Object.entries(ids).forEach(([id, classes]) => {
      domMap.set(id, makeMockElement(id, classes || []));
    });
    global.document = {
      getElementById: (id) => domMap.get(id) ?? null,
      createElement: () => {
        let txt = '';
        let html = '';
        return {
          className: '',
          classList: createClassList(),
          set textContent(v) {
            txt = v === null || v === undefined ? '' : String(v);
            html = txt.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          },
          get textContent() { return txt; },
          set innerHTML(v) { html = String(v); },
          get innerHTML() { return html; }
        };
      },
      querySelector: () => null,
      querySelectorAll: () => []
    };
    try {
      return fn(domMap);
    } finally {
      global.document = prevDoc;
    }
  }

  // ── 12.4: Appraisal Key collapsed by default & Score key button toggles ──
  {
    const indexHtml = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    assert.ok(
      indexHtml.includes('id="appraisal-key" class="appraisal-key hidden"'),
      'index.html must collapse #appraisal-key by default'
    );
    assert.ok(
      indexHtml.includes('id="appraisal-key-toggle-btn"') && indexHtml.includes('aria-label="Score key"'),
      'index.html must include toggle button with accessible label Score key'
    );

    withDom({ 'appraisal-key': ['appraisal-key', 'hidden'], 'appraisal-key-toggle-btn': ['appraisal-key-toggle-btn'] }, (domMap) => {
      const btn = domMap.get('appraisal-key-toggle-btn');
      const panel = domMap.get('appraisal-key');
      btn.setAttribute('aria-expanded', 'false');

      UI.renderAppraisalKey();

      assert.strictEqual(panel.classList.contains('hidden'), true, 'Appraisal key stays collapsed on initial render');
      assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');

      // Contains all 11 abbreviations, disclaimer, and no middle-dot separator
      APPRAISAL_METRICS.forEach(m => {
        assert.ok(panel.innerHTML.includes(m.abbr), `Appraisal key includes ${m.abbr}`);
      });
      assert.ok(panel.innerHTML.includes('not clinically validated'), 'Includes disclaimer');
      assert.ok(!panel.innerHTML.includes('·'), 'Must not contain middle-dot separators');

      // Clicking opens, clicking again closes
      btn.click();
      assert.strictEqual(panel.classList.contains('hidden'), false, 'Click opens appraisal key');
      assert.strictEqual(btn.getAttribute('aria-expanded'), 'true');
      btn.click();
      assert.strictEqual(panel.classList.contains('hidden'), true, 'Second click closes appraisal key');
      assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');
    });
    console.log('[S12-1] Appraisal Key collapsed default, toggle & metadata checks: PASSED');
  }

  // ── 12.2 & 12.3: Left in plan, Daily Summary table, complete removal, approx-notice, float precision ──
  {
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 65 };
    state.meals = JSON.parse(JSON.stringify(DEFAULT_MEALS));
    state.customFoods = [
      {
        id: 'cf_ham',
        foodDefinitionId: 'cf_ham',
        name: 'Ham',
        amount: 71,
        unit: 'g',
        calories: 76,
        protein: 10.142857142857142,
        carbs: 2.5357142857142856,
        fat: 3.1696428571428568,
        fiber: 0,
        sodium: 608.6,
        potassium: 152.1,
        meal: null,
        confidence: { calories: 'known', protein: 'known', carbs: 'known', fat: 'known', fiber: 'known', sodium: 'known', potassium: 'known' },
        custom: true
      }
    ];
    state.ateSoFar = {};
    state.eatenItems = {};
    state.intakeHistory = {};
    state.result = {
      feasible: true,
      approximate: true, // Intentionally stale flag while combined macros match targets!
      totals: { calories: 1924, protein: 139.85714285714286, carbs: 197.46428571428572, fat: 61.83035714285714, fiber: 15, sodium: 400, potassium: 1200 },
      combinedTotals: { calories: 2000, protein: 150, carbs: 200, fat: 65, fiber: 15, sodium: 1008.6, potassium: 1352.1, fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false },
      deviations: { calories: { absolute: -76, percentage: -3.8 }, protein: { absolute: -10.14, percentage: -6.76 }, carbs: { absolute: -2.53, percentage: -1.27 }, fat: { absolute: -3.17, percentage: -4.88 } },
      combinedDeviations: { calories: { absolute: 0, percentage: 0 }, protein: { absolute: 0, percentage: 0 }, carbs: { absolute: 0, percentage: 0 }, fat: { absolute: 0, percentage: 0 } },
      mealResults: [
        {
          id: state.meals[0].id,
          name: state.meals[0].name,
          pct: 100,
          calories: 1924,
          targetCalories: 2000,
          protein: 139.85714285714286,
          carbs: 197.46428571428572,
          fat: 61.83035714285714,
          fiber: 15,
          sodium: 400,
          potassium: 1200,
          optimizedTotals: {
            calories: 1924,
            protein: 139.85714285714286,
            carbs: 197.46428571428572,
            fat: 61.83035714285714,
            fiber: 15,
            sodium: 400,
            potassium: 1200
          },
          items: [
            {
              id: 'ing_opt',
              foodDefinitionId: 'ing_opt',
              name: 'Optimized Mix',
              quantity: 100,
              plannedQuantity: 100,
              unit: 'g',
              servings: 1,
              servingSize: 100,
              calories: 1924,
              protein: 139.85714285714286,
              carbs: 197.46428571428572,
              fat: 61.83035714285714,
              fiber: 15,
              sodium: 400,
              potassium: 1200,
              caloriesPerServing: 1924,
              proteinPerServing: 139.85714285714286,
              carbsPerServing: 197.46428571428572,
              fatPerServing: 61.83035714285714,
              fiberPerServing: 15,
              sodiumPerServing: 400,
              potassiumPerServing: 1200
            }
          ]
        }
      ]
    };

    withDom({
      'results-section': [],
      'uneaten-all-btn': [],
      'custom-food-infeasible-notice': ['hidden'],
      'meal-result-cards': [],
      'unassigned-custom-cards': [],
      'consumption-container': [],
      'daily-summary': [],
      'approx-notice': ['hidden'],
      'solver-debug-container': []
    }, (domMap) => {
      UI.renderResults({ scroll: false });

      const consHtml = domMap.get('consumption-container').innerHTML;
      const summaryHtml = domMap.get('daily-summary').innerHTML;
      const unassignedHtml = domMap.get('unassigned-custom-cards').innerHTML;
      const approxEl = domMap.get('approx-notice');

      // 12.2 Left in plan
      assert.ok(consHtml.includes('Left in plan'), 'Banner uses Left in plan label');
      assert.ok(!consHtml.includes('Remaining Today'), 'Legacy Remaining Today heading removed');
      assert.ok(consHtml.includes('remaining-cal-hero'), 'Calories has hero prominence container');
      assert.ok(consHtml.includes('Micronutrients left in plan'), 'Left in plan framing applies to micronutrients');
      assert.ok(consHtml.includes('Eaten so far') && consHtml.includes('remaining-eaten-panel'), 'Readable eaten panel rendered');

      // Agreement check: Eaten + Remaining == Daily Summary Total
      const agg = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
      const cons = calculateConsumption(agg, state.ateSoFar);
      assert.strictEqual(Math.round(cons.eatenTotals.calories + cons.remainingTotals.calories), 2000);
      assert.strictEqual(Math.round(cons.eatenTotals.sodium + cons.remainingTotals.sodium), Math.round(1008.6));

      // 12.3 Daily Summary
      assert.ok(summaryHtml.includes('daily-summary-table'), 'Single unified daily summary table present');
      assert.ok(!summaryHtml.includes('summary-breakdown-box'), 'No duplicate summary breakdown box');
      assert.ok(!summaryHtml.includes('complete'), 'Unclear complete label must not be shown when data is complete');
      assert.ok(!summaryHtml.includes('·'), 'Daily Summary has no middle-dot separators');
      assert.ok(summaryHtml.includes('>Total</th>') && summaryHtml.includes('>Target</th>'), 'Totals shown against targets');
      assert.strictEqual(approxEl.classList.contains('hidden'), true, 'No macro deviation notice shown when all macros match targets');

      // Bug fix: no 16-digit float leakage in unassigned custom card
      assert.ok(!unassignedHtml.includes('10.142857142857142'), 'Float tail eliminated in unassigned custom card');
      assert.ok(unassignedHtml.includes('10.1P') && unassignedHtml.includes('2.5C') && unassignedHtml.includes('3.2F'));
    });

    console.log('[S12-2] Left in plan, Daily Summary merge, zero-dev footer & float rounding: PASSED');
  }

  // ── 12.5: Weight Statistics conclusion, CI zero-exclusion rule & collapsed Details ──
  {
    const unclear14 = {
      ratePerWeek: -0.42,
      standardErrorPerWeek: 0.35,
      observationCount: 8,
      bandwidth: 2,
      degreesOfFreedom: 6,
      hac: { tCritical: 2.447 },
      residualSD: 0.72,
      residualAutocorrelation: 0.15,
      confidenceInterval95: { lower: -1.28, upper: 0.44 }
    };
    const clearDown30 = {
      ratePerWeek: -0.95,
      standardErrorPerWeek: 0.18,
      observationCount: 18,
      bandwidth: 2,
      degreesOfFreedom: 16,
      hac: { tCritical: 2.120 },
      residualSD: 0.65,
      residualAutocorrelation: 0.08,
      confidenceInterval95: { lower: -1.33, upper: -0.57 }
    };
    const unclear30 = {
      ...clearDown30,
      ratePerWeek: -0.20,
      confidenceInterval95: { lower: -0.60, upper: 0.20 }
    };

    const cNone = summarizeWeightConclusion(unclear14, unclear30, 'lb');
    assert.strictEqual(cNone.direction, 'none');
    assert.ok(cNone.headline.toLowerCase().includes('no clear'), 'Must state no clear trend when intervals cross zero');
    assert.ok(!cNone.headline.toLowerCase().includes('down') && !cNone.headline.toLowerCase().includes('up'), 'Must not claim direction when CI crosses zero');
    assert.ok(cNone.fluidNote.toLowerCase().includes('water') && cNone.fluidNote.toLowerCase().includes('glycogen'));

    const cMixed = summarizeWeightConclusion(unclear14, clearDown30, 'lb');
    assert.ok(cMixed.headline.toLowerCase().includes('no clear 14-day trend'));

    const clearBoth = summarizeWeightConclusion(clearDown30, clearDown30, 'lb');
    assert.strictEqual(clearBoth.direction, 'losing');
    assert.ok(clearBoth.headline.toLowerCase().includes('trending down'));

    // UI render check in renderWeightTab
    state.weightHistory = {};
    for (let i = 0; i < 10; i++) {
      const day = String(1 + i).padStart(2, '0');
      state.weightHistory[`2026-12-${day}`] = { weight: 185 - i * 0.05 };
    }
    state.targetWeight = 175;
    state.intakeHistory = {
      '2026-12-05': {
        date: '2026-12-05',
        isLate: true,
        recordedAt: new Date(2026, 11, 6, 17, 21).toISOString(),
        totals: { calories: 2000, protein: 150, carbs: 200, fat: 55 }
      }
    };

    withDom({
      'weight-today-date': [],
      'weight-status-hint': [],
      'daily-weight-input': [],
      'target-weight-input': [],
      'clear-target-weight-btn': ['hidden'],
      'weight-goal-forecast': [],
      'weight-stats-grid': [],
      'weight-descriptive-sections': [],
      'weight-hac-card': [],
      'calendar-week-container': [],
      'nutrition-hero-container': [],
      'history-count-badge': [],
      'history-table-container': []
    }, (domMap) => {
      UI.renderWeightTab();
      const hacHtml = domMap.get('weight-hac-card').innerHTML;
      const descHtml = domMap.get('weight-descriptive-sections').innerHTML;

      assert.ok(hacHtml.includes('Trend Conclusion'), 'Leads with Trend Conclusion');
      assert.ok(hacHtml.includes('14-Day Weekly Rate') && hacHtml.includes('30-Day Weekly Rate'), 'Shows 14D and 30D rates');
      assert.ok(hacHtml.includes('water and glycogen'), 'Mentions water and glycogen');
      assert.ok(hacHtml.includes('<details class="hac-details-section">'), 'Details collapsed by default (no open attr)');
      assert.ok(hacHtml.includes('<summary class="hac-details-toggle">Details</summary>'));
      assert.ok(hacHtml.includes('Residual SD') && hacHtml.includes('Leave-One-Out') && hacHtml.includes('t-critical'));
      assert.ok(!hacHtml.includes('·') && !descHtml.includes('·'), 'Weight Statistics contains no middle-dot separators');

      // Audit: every date displayed in the Weight tab must use "Month Day, Year (Weekday)" with no numeric dates
      const numericDateRe = /\b(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\b/;
      const longDateRe = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4} \((?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\)/;
      const todayText = domMap.get('weight-today-date').textContent;
      assert.ok(longDateRe.test(todayText), `weight-today-date must use long weekday format, got: ${todayText}`);

      const dateContainers = [
        'weight-today-date',
        'weight-goal-forecast',
        'weight-stats-grid',
        'weight-descriptive-sections',
        'weight-hac-card',
        'calendar-week-container',
        'history-table-container'
      ];
      for (const id of dateContainers) {
        const el = domMap.get(id);
        const content = id === 'weight-today-date' ? el.textContent : el.innerHTML;
        assert.ok(!numericDateRe.test(content), `${id} must not contain numeric dates, found in: ${content}`);
      }
      assert.ok(domMap.get('history-table-container').innerHTML.includes('December 5, 2026 (Saturday)'), 'History table formats row date');
      assert.ok(domMap.get('history-table-container').innerHTML.includes('December 6, 2026 (Sunday) 05:21 PM'), 'Late badge tooltip formats timestamp with weekday');
      assert.ok(longDateRe.test(domMap.get('calendar-week-container').innerHTML), 'Calendar week heading formats dates with weekday');
      assert.ok(longDateRe.test(domMap.get('weight-stats-grid').innerHTML), 'Weight stats range pill formats dates with weekday');
      assert.ok(longDateRe.test(descHtml), 'Descriptive section formats dates with weekday');
      assert.ok(longDateRe.test(hacHtml), 'HAC sensitivity formats influential date with weekday');
    });

    console.log('[S12-3] Weight Statistics plain-language conclusion, CI rule & collapsed Details: PASSED');
  }

  // ── Bug Audit Fix Checks: targetWeight persistence + consumption isActual agreement ──
  {
    global.localStorage.clear();
    state.targetWeight = 172.5;
    StateStorage.save();
    state.targetWeight = null;
    Persistence.load();
    assert.strictEqual(state.targetWeight, 172.5, 'targetWeight persists across save/load');

    const badErrs = ImportExport._validate({
      ingredients: [{ name: 'Eggs', servingSize: 50, unit: 'g', calories: 72, protein: 6.3, carbs: 0.4, fat: 4.8 }],
      targetWeight: -10
    });
    assert.ok(badErrs.some(e => e.includes('targetWeight')), 'Rejects negative targetWeight in import validation');

    Persistence.resetToDefaults();
    assert.strictEqual(state.targetWeight, null, 'resetToDefaults clears targetWeight');

    // Consumption isActual agreement
    const mealRes = {
      mealResults: [{
        id: 'm1',
        name: 'Breakfast',
        items: [{
          id: 'chicken',
          foodDefinitionId: 'chicken',
          name: 'Chicken',
          unit: 'g',
          servingSize: 100,
          quantity: 150,
          actualQuantity: 150,
          plannedQuantity: 100,
          isActual: true,
          caloriesPerServing: 165,
          proteinPerServing: 31,
          carbsPerServing: 0,
          fatPerServing: 3.6
        }]
      }]
    };
    const aggActual = aggregateIngredients(mealRes, [], {});
    const consActual = calculateConsumption(aggActual, {});
    assert.strictEqual(consActual.remainingTotals.calories, 165 * 1.5, 'Consumption respects locked actualQuantity for agreement with Daily Summary');

    console.log('[AUDIT-1] targetWeight persistence/validation & isActual agreement: PASSED');
  }

  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' ALL SECTION 12 & BUG AUDIT TESTS PASSED!                          ');
  console.log('═══════════════════════════════════════════════════════════════════');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runSection12AuditSuite();
}
