// ══════════════════════════════════════════
// CANONICAL REDESIGN & CONSUMPTION UNITS TEST SUITE
// ══════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  describeFoodQuantity,
  formatConsumptionProgress,
  formatServingLabel,
  formatServingNumber,
  resolveFoodQuantityMode,
  syncPartialServings
} from '../src/core/units.js';
import { formatMathHtml } from '../src/core/mathRender.js';
import {
  aggregateIngredients,
  calculateConsumption,
  distributeConsolidatedEaten
} from '../src/core/consumption.js';
import {
  addCustomFood,
  buildCustomFoodPayloadFromForm,
  recordPartialConsumption
} from '../src/core/customFoods.js';
import { formatDailySummary } from '../src/core/reportFormatters.js';
import { applyConsolidatedToIngredients } from '../src/core/consumptionActions.js';
import { getStatsForNerdsSnapshot } from '../src/solver/solverStats.js';
import { state } from '../src/core/state.js';
import { UI } from '../src/ui/render.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeMockElement(id = '') {
  const classes = new Set();
  const listeners = {};
  const el = {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {},
    validity: { badInput: false },
    classList: {
      add(...names) { names.forEach(n => classes.add(n)); },
      remove(...names) { names.forEach(n => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); }
    },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatchEvent(evt) {
      (listeners[evt.type] || []).forEach(fn => fn.call(el, evt));
    },
    click() { el.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} }); },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  return el;
}

export function runCanonicalRedesignTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING CANONICAL REDESIGN & CONSUMPTION UNITS TEST SUITE         ');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  // ── 1. Unit Classification & Display Rules ──
  {
    const milk = { id: 'ing_milk', name: 'Fat Free Milk', quantityMode: 'continuous', unit: 'mL', servingSize: 240, quantity: 180, servings: 0.75 };
    const latte = { id: 'ing_latte', name: 'Premier Protein Latte Shake', quantityMode: 'discrete', unit: 'mL', servingSize: 325, quantity: 325, servings: 1 };
    const mocha = { id: 'ing_mocha', name: 'Slate Protein Mocha Shake', quantityMode: 'discrete', unit: 'mL', servingSize: 325, quantity: 975, servings: 3 };
    const halfShake = { id: 'ing_half', name: 'Half Shake', quantityMode: 'discrete', unit: 'mL', servingSize: 325, quantity: 162.5, servings: 0.5 };

    assert.strictEqual(resolveFoodQuantityMode(milk), 'continuous');
    assert.strictEqual(resolveFoodQuantityMode(latte), 'discrete');

    const dMilk = describeFoodQuantity(milk);
    const dLatte = describeFoodQuantity(latte);
    const dMocha = describeFoodQuantity(mocha);
    const dHalf = describeFoodQuantity(halfShake);

    assert.strictEqual(dMilk.text, '180 mL');
    assert.strictEqual(dMilk.secondaryServingText, '0.75 serv');
    assert.strictEqual(dLatte.text, '1 serving');
    assert.strictEqual(dLatte.secondaryServingText, null);
    assert.strictEqual(dMocha.text, '3 servings');
    assert.strictEqual(dHalf.text, '0.5 servings');
    assert.strictEqual(formatServingNumber(3.0), '3');
    assert.strictEqual(formatServingLabel(1.0), '1 serving');
    assert.strictEqual(formatServingLabel(1.25), '1.25 servings');

    console.log('[CR-1] Discrete vs Continuous Canonical Classification & Labels: PASSED');
  }

  // ── 2. Partial Consumption Synchronization & Invariant (planned = consumed + remaining) ──
  {
    const mochaMealItem = {
      id: 'ing_mocha',
      foodDefinitionId: 'ing_mocha',
      mealId: 'm1',
      name: 'Slate Protein Mocha Shake',
      quantityMode: 'discrete',
      unit: 'mL',
      servingSize: 325,
      servings: 3,
      quantity: 975,
      plannedQuantity: 975,
      calories: 480,
      protein: 60,
      carbs: 15,
      fat: 12,
      caloriesPerServing: 160,
      proteinPerServing: 20,
      carbsPerServing: 5,
      fatPerServing: 4
    };
    const mealResults = [{ id: 'm1', name: 'All Food', pct: 100, items: [mochaMealItem] }];
    const eatenItems = {};

    // Apply 1 serving consumed (= 325 mL physical)
    distributeConsolidatedEaten('ing_mocha', 325, mealResults, eatenItems);
    assert.strictEqual(mochaMealItem.eatenQuantity, 325);
    assert.strictEqual(mochaMealItem.eatenServings, 1);
    assert.strictEqual(mochaMealItem.remainingServings, 2);
    assert.strictEqual(mochaMealItem.isCompleted, false);
    assert.strictEqual(mochaMealItem.isLocked, true);
    assert.strictEqual(mochaMealItem.lockQuantity, 325);

    const agg = aggregateIngredients({ mealResults }, [], eatenItems, []);
    const cons = calculateConsumption(agg, {});
    const item = cons.items[0];

    assert.strictEqual(item.quantityMode, 'discrete');
    assert.strictEqual(item.plannedServings, 3);
    assert.strictEqual(item.eatenServings, 1);
    assert.strictEqual(item.remainingServings, 2);
    assert.strictEqual(item.plannedAmount, item.eatenAmount + item.remainingAmount);
    assert.strictEqual(item.plannedServings, item.eatenServings + item.remainingServings);

    const progress = formatConsumptionProgress(mochaMealItem, item.eatenAmount, item.plannedAmount, {
      eatenServings: item.eatenServings,
      plannedServings: item.plannedServings
    });
    assert.strictEqual(progress, '1 / 3 servings eaten');

    // Fractional serving check: 0.5 servings eaten (= 162.5 mL) out of 3
    const fracSync = syncPartialServings({ plannedPhysical: 975, eatenPhysical: 162.5, servingSize: 325 });
    assert.strictEqual(fracSync.eatenServings, 0.5);
    assert.strictEqual(fracSync.remainingServings, 2.5);
    assert.strictEqual(fracSync.plannedServings, fracSync.eatenServings + fracSync.remainingServings);

    console.log('[CR-2] Partial Consumption Serving Synchronization & Reconciled Invariants: PASSED');
  }

  // ── 3. Custom Food Explicit Quantity Mode & Synchronized Partial Consumption ──
  {
    const prevCustomFoods = state.customFoods;
    const prevMeals = state.meals;
    const prevResult = state.result;
    const prevEaten = state.eatenItems;
    const prevAte = state.ateSoFar;

    state.customFoods = [];
    state.meals = [{ id: 'm1', name: 'All Food', pct: 100 }];
    state.result = null;
    state.eatenItems = {};
    state.ateSoFar = {};

    const discretePayloadRes = buildCustomFoodPayloadFromForm({
      name: 'Built Puff Bar',
      amountRaw: '3',
      unit: 'serving',
      quantityMode: 'discrete',
      meal: 'm1',
      nutrients: {
        calories: { estimateRaw: '420', mode: 'known' },
        protein: { estimateRaw: '51', mode: 'known' },
        carbs: { estimateRaw: '42', mode: 'known' },
        fat: { estimateRaw: '7.5', mode: 'known' }
      }
    });
    assert.strictEqual(discretePayloadRes.errors.length, 0);
    assert.strictEqual(discretePayloadRes.payload.quantityMode, 'discrete');
    assert.strictEqual(discretePayloadRes.payload.unit, 'serving');
    assert.strictEqual(discretePayloadRes.payload.servings, 3);

    const added = addCustomFood(discretePayloadRes.payload);
    assert.ok(added.entry);
    assert.strictEqual(added.entry.quantityMode, 'discrete');
    assert.strictEqual(added.entry.servings, 3);
    assert.strictEqual(added.entry.eatenServings, 3);
    assert.strictEqual(added.entry.remainingServings, 0);

    // Apply partial consumption of 1 serving
    const partialRes = recordPartialConsumption(added.entry.id, 1, state);
    assert.strictEqual(partialRes.errors.length, 0);
    assert.strictEqual(partialRes.entry.amountLogged, 3);
    assert.strictEqual(partialRes.entry.amountEaten, 1);
    assert.strictEqual(partialRes.entry.amountRemaining, 2);
    assert.strictEqual(partialRes.entry.servings, 3);
    assert.strictEqual(partialRes.entry.eatenServings, 1);
    assert.strictEqual(partialRes.entry.remainingServings, 2);

    // Daily summary formats discrete custom food in servings without physical mL/g
    const summaryText = formatDailySummary({
      totals: { calories: 480, protein: 60, carbs: 15, fat: 12 },
      mealResults: [{
        id: 'm1',
        name: 'All Food',
        pct: 100,
        items: [{
          id: 'ing_mocha',
          name: 'Slate Protein Mocha Shake',
          quantityMode: 'discrete',
          unit: 'mL',
          servingSize: 325,
          servings: 3,
          quantity: 975,
          calories: 480,
          protein: 60,
          carbs: 15,
          fat: 12
        }]
      }]
    }, { calories: 2000, protein: 150, carbs: 200, fat: 60 }, state.customFoods);

    assert.ok(summaryText.includes('Slate Protein Mocha Shake — 3 servings — 480 kcal'), summaryText);
    assert.ok(!summaryText.includes('(975 mL)'), summaryText);
    assert.ok(summaryText.includes('Custom · Built Puff Bar — 3 servings — 420 kcal'), summaryText);

    state.customFoods = prevCustomFoods;
    state.meals = prevMeals;
    state.result = prevResult;
    state.eatenItems = prevEaten;
    state.ateSoFar = prevAte;

    console.log('[CR-3] Custom Food Explicit Mode, Partial Sync & Summary Formatting: PASSED');
  }

  // ── 4. Results Card UI Verification (No stale serv / No redundant physical mL / No pipes) ──
  {
    const prevDoc = global.document;
    const prevLS = global.localStorage;
    const prevResult = state.result;
    const prevCustom = state.customFoods;
    const prevMeals = state.meals;
    const prevTargets = state.targets;
    const prevEaten = state.eatenItems;
    const prevAte = state.ateSoFar;

    const elements = {};
    const ids = [
      'results-section', 'uneaten-all-btn', 'meal-result-cards', 'unassigned-custom-cards',
      'consumption-container', 'daily-summary-container', 'approx-notice', 'solver-debug-container',
      'custom-food-infeasible-notice', 'results-meta', 'actual-modal-backdrop'
    ];
    ids.forEach(id => { elements[id] = makeMockElement(id); });
    const store = {};
    global.localStorage = {
      getItem: (k) => store[k] ?? null,
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.document = {
      getElementById: (id) => elements[id] || null,
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => ({
        _text: '',
        set textContent(v) {
          this._text = String(v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        },
        get innerHTML() { return this._text; }
      })
    };

    state.targets = { calories: 1750, protein: 150, carbs: 100, fat: 50 };
    state.meals = [{ id: 'all', name: 'ALL FOOD', pct: 100 }];
    state.customFoods = [{
      id: 'cf_bar',
      name: 'KitKat',
      amount: 3,
      amountLogged: 3,
      amountEaten: 3,
      amountRemaining: 0,
      unit: 'serving',
      servingSize: 1,
      servings: 3,
      quantityMode: 'discrete',
      calories: 420,
      protein: 6,
      carbs: 60,
      fat: 24,
      confidence: { calories: 'known', protein: 'known', carbs: 'known', fat: 'known' },
      ranges: {},
      meal: null,
      isEaten: true,
      eatenQuantity: 3
    }];
    state.eatenItems = {};
    state.ateSoFar = {};
    state.result = {
      feasible: true,
      approximate: false,
      totals: { calories: 648, protein: 132, carbs: 28.8, fat: 4.5 },
      deviations: {
        calories: { absolute: -1102, percentage: -63.0 },
        protein: { absolute: -18, percentage: -12.0 },
        carbs: { absolute: -71.2, percentage: -71.2 },
        fat: { absolute: -45.5, percentage: -91.0 }
      },
      mealResults: [{
        id: 'all',
        name: 'ALL FOOD',
        pct: 100,
        targetCalories: 1750,
        totalCalories: 648,
        totalProtein: 132,
        totalCarbs: 28.8,
        totalFat: 4.5,
        items: [
          {
            id: 'milk',
            foodDefinitionId: 'milk',
            mealId: 'all',
            name: 'Fat Free Milk',
            quantityMode: 'continuous',
            unit: 'mL',
            servingSize: 240,
            servings: 0.75,
            quantity: 180,
            plannedQuantity: 180,
            eatenQuantity: 0,
            calories: 68,
            protein: 6.8,
            carbs: 9.8,
            fat: 0.2
          },
          {
            id: 'latte',
            foodDefinitionId: 'latte',
            mealId: 'all',
            name: 'Premier Protein Latte Shake',
            quantityMode: 'discrete',
            unit: 'mL',
            servingSize: 325,
            servings: 1,
            quantity: 325,
            plannedQuantity: 325,
            eatenQuantity: 0,
            calories: 160,
            protein: 30,
            carbs: 4,
            fat: 3
          },
          {
            id: 'mocha',
            foodDefinitionId: 'mocha',
            mealId: 'all',
            name: 'Slate Protein Mocha Shake',
            quantityMode: 'discrete',
            unit: 'mL',
            servingSize: 325,
            servings: 3,
            quantity: 975,
            plannedQuantity: 975,
            eatenQuantity: 0,
            calories: 420,
            protein: 95.2,
            carbs: 15,
            fat: 1.3
          }
        ]
      }]
    };

    // Apply partial consumption of 1 serving (= 325 mL) on Mocha Shake
    applyConsolidatedToIngredients('mocha', 325);
    UI.renderResults({ scroll: false });

    const cardsHtml = elements['meal-result-cards'].innerHTML;
    assert.ok(cardsHtml.includes('180 mL'), 'Continuous Milk shows 180 mL');
    assert.ok(cardsHtml.includes('(0.75 serv)'), 'Continuous Milk shows (0.75 serv)');
    assert.ok(cardsHtml.includes('>1 serving<'), 'Discrete Latte Shake shows 1 serving');
    assert.ok(!cardsHtml.includes('325 mL'), 'Discrete Latte Shake omits redundant 325 mL');
    assert.ok(!cardsHtml.includes('(1.00 serv)'), 'Discrete Latte Shake omits redundant (1.00 serv)');
    assert.ok(cardsHtml.includes('>2 servings<'), 'Partial discrete Mocha Shake shows remaining 2 servings');
    assert.ok(cardsHtml.includes('1 / 3 servings drank'), 'Partial discrete liquid Mocha Shake shows synchronized drank/planned servings');
    assert.ok(!cardsHtml.includes('(3.00 serv)'), 'No stale (3.00 serv) left on partially consumed discrete shake');
    assert.ok(!cardsHtml.includes('975 mL'), 'Discrete Mocha Shake omits redundant physical mL');

    const unassignedHtml = elements['unassigned-custom-cards'].innerHTML;
    assert.ok(unassignedHtml.includes('3 servings'), 'Discrete custom food renders servings cleanly');

    const consHtml = elements['consumption-container'].innerHTML;
    assert.ok(consHtml.includes('3 servings'), 'Consolidated consumption shows planned servings for discrete item');
    assert.ok(consHtml.includes('2 servings'), 'Consolidated consumption shows remaining servings for discrete item');
    assert.ok(!consHtml.includes('975 mL'), 'Consolidated consumption omits physical mL on discrete items');

    global.document = prevDoc;
    global.localStorage = prevLS;
    state.result = prevResult;
    state.customFoods = prevCustom;
    state.meals = prevMeals;
    state.targets = prevTargets;
    state.eatenItems = prevEaten;
    state.ateSoFar = prevAte;

    console.log('[CR-4] Results Card, Unassigned Custom & Consumption UI Rendering Sync: PASSED');
  }

  // ── 5. Mathematical Equation Rendering ──
  {
    const m1 = formatMathHtml('x_1');
    const m2 = formatMathHtml('sigma_weight');
    const m3 = formatMathHtml('P_total');
    const m4 = formatMathHtml('kcal_remaining');
    const m5 = formatMathHtml('weight_goal_rate');

    assert.ok(m1.includes('<var>x</var><sub>1</sub>'), m1);
    assert.ok(m2.includes('σ<sub>weight</sub>') && !m2.includes('sigma_'), m2);
    assert.ok(m3.includes('<var>P</var><sub>total</sub>') && !m3.includes('P_total'), m3);
    assert.ok(m4.includes('kcal<sub>remaining</sub>') && !m4.includes('kcal_remaining'), m4);
    assert.ok(m5.includes('weight<sub>goal rate</sub>') && !m5.includes('_'), m5);

    const snap = getStatsForNerdsSnapshot(state);
    if (snap?.displaySolve?.config?.objectiveFormulaHtml) {
      assert.ok(snap.displaySolve.config.objectiveFormulaHtml.includes('<span class="math-frac">'));
      assert.ok(!snap.displaySolve.config.objectiveFormulaHtml.includes('w_m'));
    }

    console.log('[CR-5] Mathematical Equation & Subscript/Fraction Rendering: PASSED');
  }

  // ── 6. Visual System, Typography, Tables & Zero Pipes Audit ──
  {
    const cssFiles = [];
    const collectCss = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectCss(full);
        else if (entry.name.endsWith('.css')) cssFiles.push(full);
      }
    };
    collectCss(path.join(ROOT_DIR, 'styles'));

    const allCss = cssFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    const renderJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'ui', 'render.js'), 'utf8');

    // Typography invariants
    assert.ok(!indexHtml.includes('Barlow Condensed'), 'index.html removed Barlow Condensed');
    assert.ok(!allCss.includes('Barlow Condensed'), 'CSS removed Barlow Condensed');
    assert.ok(!/font-weight:\s*(900|800)\b/.test(allCss), 'No extreme 800/900 weights remain in CSS');

    // Color restraint invariants
    for (const forbidden of ['#e5a93c', '#e6c07b', '#ff6b6b', '#fca5a5', '255, 180, 0', '230, 192, 123', '229, 169, 60']) {
      assert.ok(!allCss.includes(forbidden), `Forbidden saturated color removed from CSS: ${forbidden}`);
    }
    const varsCss = fs.readFileSync(path.join(ROOT_DIR, 'styles', 'base', 'variables.css'), 'utf8');
    assert.ok(varsCss.includes('--status-success:'), 'Muted status success token defined');
    assert.ok(varsCss.includes('--status-warning:'), 'Muted status warning token defined');
    assert.ok(varsCss.includes('--status-error:'), 'Muted status error token defined');

    // Math CSS classes defined
    const layoutCss = fs.readFileSync(path.join(ROOT_DIR, 'styles', 'components', 'layout.css'), 'utf8');
    assert.ok(layoutCss.includes('.math-expr'), 'Shared math-expr class defined');
    assert.ok(layoutCss.includes('.math-frac'), 'Shared math-frac class defined');

    // Zero literal UI pipes in render.js
    assert.ok(!renderJs.includes('class="cf-sep"'), 'Removed cf-sep pipe elements');
    assert.ok(!renderJs.includes('class="p-sep"'), 'Removed p-sep pipe elements');
    assert.ok(!renderJs.includes("join(' | ')"), 'Removed join(" | ") in UI rendering');

    console.log('[CR-6] Visual Color System, Typography, Tables & Zero Pipes Audit: PASSED');
  }

  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' ALL CANONICAL REDESIGN TESTS PASSED (0 failures)                  ');
  console.log('═══════════════════════════════════════════════════════════════════\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCanonicalRedesignTestSuite();
}
