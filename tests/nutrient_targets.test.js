// ══════════════════════════════════════════════════════════════════
// CONFIGURABLE NUTRIENT TARGETS & COMPLETE DEVIATION REPORTING SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (typeof global.solver === 'undefined') {
  const vendorSolverPath = path.resolve(__dirname, '../src/vendor/solver.js');
  const vendorCode = fs.readFileSync(vendorSolverPath, 'utf8');
  const solverSandbox = {};
  const initSolver = new Function('window', 'self', 'exports', 'module', vendorCode);
  initSolver(solverSandbox, solverSandbox, undefined, undefined);
  global.solver = solverSandbox.solver;
}

if (typeof global.localStorage === 'undefined') {
  const store = new Map();
  global.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

import {
  state,
  DEFAULT_TARGETS,
  DEFAULT_TARGET_MODES,
  DEFAULT_MEALS,
  DEFAULT_INGREDIENTS
} from '../src/core/state.js';
import {
  ALL_NUTRIENTS,
  TARGET_MODES,
  resolveTargetMode,
  normalizeTargetConfig,
  isTargetConfigured,
  evaluateNutrientTarget,
  evaluateAllNutrientTargets
} from '../src/core/nutrients.js';
import { Validation } from '../src/core/validation.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { addCustomFood, getPlanningValue } from '../src/core/customFoods.js';
import { solveModel } from '../src/solver/solver.js';
import { extractResults, recalculateSolverResultMicros } from '../src/solver/solverResult.js';
import { aggregateIngredients, calculateConsumption } from '../src/core/consumption.js';
import { formatNutrientTarget } from '../src/core/formatters.js';
import { formatDailySummary, formatNutrientEvaluation } from '../src/core/reportFormatters.js';
import { UI } from '../src/ui/render.js';

export function runNutrientTargetsTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING CONFIGURABLE NUTRIENT TARGETS & DEVIATION TEST SUITE      ');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name} — ${err.message}`);
      failed++;
    }
  }

  function resetState() {
    global.localStorage.clear();
    Persistence.resetToDefaults();
    state.targets = JSON.parse(JSON.stringify(DEFAULT_TARGETS));
    state.targetModes = { ...DEFAULT_TARGET_MODES };
    state.meals = JSON.parse(JSON.stringify(DEFAULT_MEALS));
    state.ingredients = JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
    state.customFoods = [];
    state.actuals = {};
    state.eatenItems = {};
    state.ateSoFar = {};
    state.result = null;
  }

  function approxEqual(a, b, eps = 1e-6) {
    return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= eps;
  }

  function withDom(ids, fn) {
    const prevDoc = global.document;
    const domMap = new Map();
    const makeEl = (id) => {
      const classes = new Set();
      const listeners = {};
      const el = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        className: '',
        disabled: false,
        dataset: {},
        classList: {
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          toggle(c, force) {
            if (force === undefined) {
              if (classes.has(c)) { classes.delete(c); return false; }
              classes.add(c); return true;
            }
            if (force) classes.add(c); else classes.delete(c);
            return Boolean(force);
          },
          contains(c) { return classes.has(c); }
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener(evt, handler) { listeners[evt] = handler; },
        _listeners: listeners,
        setAttribute() {},
        removeAttribute() {},
        scrollIntoView() {}
      };
      domMap.set(id, el);
      return el;
    };
    ids.forEach(makeEl);
    global.document = {
      getElementById: (id) => domMap.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({
        _t: '',
        set textContent(v) { this._t = v; },
        get innerHTML() { return String(this._t); }
      })
    };
    try {
      return fn(domMap);
    } finally {
      global.document = prevDoc;
    }
  }

  // ══════════════════════════════════════════
  // 1. TARGET CONFIGURATION
  // ══════════════════════════════════════════

  test('TC-1: All targets absent leaves every nutrient unconfigured without inventing defaults', () => {
    const totals = { calories: 2000, protein: 140, carbs: 200, fat: 65, fiber: 28, sodium: 1900, potassium: 3100 };
    const evals = evaluateAllNutrientTargets(totals, {});
    assert.deepStrictEqual(Object.keys(evals), [...ALL_NUTRIENTS]);
    ALL_NUTRIENTS.forEach(k => {
      assert.strictEqual(evals[k].state, 'unconfigured', `${k} must be unconfigured`);
      assert.strictEqual(evals[k].configured, false);
      assert.strictEqual(evals[k].target, null);
      assert.strictEqual(evals[k].absolute, null);
      assert.strictEqual(evals[k].percentage, null);
      assert.strictEqual(evals[k].met, null);
      assert.strictEqual(evals[k].actual, totals[k], `${k} actual intake must still be reported`);
    });
    // DEFAULT_TARGETS must not assign targets for fiber, sodium, potassium
    assert.strictEqual(isTargetConfigured('fiber', DEFAULT_TARGETS), false);
    assert.strictEqual(isTargetConfigured('sodium', DEFAULT_TARGETS), false);
    assert.strictEqual(isTargetConfigured('potassium', DEFAULT_TARGETS), false);
  });

  test('TC-2: Single-nutrient configurations (calories only, fiber only, sodium only, potassium only)', () => {
    const totals = { calories: 2000, protein: 140, carbs: 200, fat: 65, fiber: 25, sodium: 2400, potassium: 3000 };

    const onlyCal = evaluateAllNutrientTargets(totals, { calories: 2100 });
    assert.strictEqual(onlyCal.calories.configured, true);
    ['protein', 'carbs', 'fat', 'fiber', 'sodium', 'potassium'].forEach(k => {
      assert.strictEqual(onlyCal[k].state, 'unconfigured');
    });

    const onlyFib = evaluateAllNutrientTargets(totals, { fiber: 30 });
    assert.strictEqual(onlyFib.fiber.state, 'evaluable');
    assert.strictEqual(onlyFib.fiber.mode, 'min');
    assert.strictEqual(onlyFib.fiber.absolute, 5);
    assert.strictEqual(onlyFib.fiber.met, false);
    assert.strictEqual(onlyFib.calories.state, 'unconfigured');

    const onlySod = evaluateAllNutrientTargets(totals, { sodium: 2300 });
    assert.strictEqual(onlySod.sodium.state, 'evaluable');
    assert.strictEqual(onlySod.sodium.mode, 'max');
    assert.strictEqual(onlySod.sodium.absolute, 100);
    assert.strictEqual(onlySod.sodium.met, false);

    const onlyPot = evaluateAllNutrientTargets(totals, { potassium: 2500 });
    assert.strictEqual(onlyPot.potassium.state, 'evaluable');
    assert.strictEqual(onlyPot.potassium.mode, 'min');
    assert.strictEqual(onlyPot.potassium.absolute, 0);
    assert.strictEqual(onlyPot.potassium.met, true);
  });

  test('TC-3: Arbitrary combinations, independent edits, and clearing without affecting other targets', () => {
    resetState();
    state.targets.fiber = 32;
    state.targets.potassium = 3500;
    state.targetModes.protein = 'min';
    StateStorage.save();

    // Clear fiber only
    state.targets.fiber = null;
    StateStorage.save();

    state.targets = {};
    state.targetModes = { ...DEFAULT_TARGET_MODES };
    Persistence.load();

    assert.strictEqual(state.targets.calories, 2335);
    assert.strictEqual(state.targets.protein, 151);
    assert.strictEqual(state.targetModes.protein, 'min');
    assert.strictEqual(state.targets.fiber, null);
    assert.strictEqual(state.targets.sodium, undefined);
    assert.strictEqual(state.targets.potassium, 3500);
  });

  test('TC-4: Range-based target config preserves bounds without collapsing to equality', () => {
    const cfg = normalizeTargetConfig('protein', { min: 140, max: 165 });
    assert.strictEqual(cfg.configured, true);
    assert.strictEqual(cfg.valid, true);
    assert.strictEqual(cfg.mode, TARGET_MODES.RANGE);
    assert.strictEqual(cfg.min, 140);
    assert.strictEqual(cfg.max, 165);
    assert.strictEqual(cfg.value, null);

    const inRange = evaluateNutrientTarget('protein', 152, { min: 140, max: 165 });
    assert.strictEqual(inRange.met, true);
    assert.strictEqual(inRange.statusLabel, 'Within range');
    assert.strictEqual(inRange.absolute, 0);
    assert.strictEqual(formatNutrientTarget(inRange), '140–165 g');

    const belowRange = evaluateNutrientTarget('protein', 130, { min: 140, max: 165 });
    assert.strictEqual(belowRange.met, false);
    assert.strictEqual(belowRange.deviationType, 'shortfall');
    assert.strictEqual(belowRange.absolute, 10);
    assert.strictEqual(belowRange.statusLabel, 'Below range');

    const aboveRange = evaluateNutrientTarget('protein', 175, { min: 140, max: 165 });
    assert.strictEqual(aboveRange.met, false);
    assert.strictEqual(aboveRange.deviationType, 'excess');
    assert.strictEqual(aboveRange.absolute, 10);
    assert.strictEqual(aboveRange.statusLabel, 'Above range');
  });

  test('TC-5: Validation supports optional/zero/range targets and rejects invalid values and modes', () => {
    resetState();
    assert.strictEqual(Validation.validateTargets(state).length, 0);

    // Optional zero target is valid
    state.targets.sodium = 0;
    state.targets.fiber = 30;
    state.targets.potassium = null;
    assert.strictEqual(Validation.validateTargets(state).length, 0);

    // Range target on protein is valid
    state.targets.protein = { min: 140, max: 160 };
    assert.strictEqual(Validation.validateTargets(state).length, 0);

    // Negative optional rejected
    state.targets.fiber = -5;
    assert.ok(Validation.validateTargets(state).some(e => e.includes('fiber')));

    // Inverted range rejected
    state.targets.fiber = { min: 40, max: 20 };
    assert.ok(Validation.validateTargets(state).some(e => e.includes('fiber')));

    // Unsupported mode rejected (e.g. sodium cannot be 'min', calories cannot be 'max')
    state.targets.fiber = 30;
    state.targetModes.sodium = 'min';
    assert.ok(Validation.validateTargets(state).some(e => e.includes('sodium')));
    assert.strictEqual(resolveTargetMode('sodium', 'min'), 'max');
  });

  // ══════════════════════════════════════════
  // 2. TARGET EVALUATION MATH & STATES
  // ══════════════════════════════════════════

  test('TE-1: Exact target met, above, and below calculations (D = A - T, D% = (A-T)/T*100)', () => {
    const met = evaluateNutrientTarget('calories', 2000.4, 2000);
    assert.strictEqual(met.met, true);
    assert.strictEqual(met.status, 'met');
    assert.strictEqual(formatNutrientEvaluation(met).deviationText, '0 kcal (0.0%)');

    const above = evaluateNutrientTarget('protein', 165, 150);
    assert.strictEqual(above.met, false);
    assert.strictEqual(above.deviationType, 'signed');
    assert.strictEqual(above.status, 'above');
    assert.strictEqual(above.absolute, 15);
    assert.ok(approxEqual(above.percentage, 10));

    const below = evaluateNutrientTarget('carbs', 180, 200);
    assert.strictEqual(below.met, false);
    assert.strictEqual(below.status, 'below');
    assert.strictEqual(below.absolute, -20);
    assert.ok(approxEqual(below.percentage, -10));
  });

  test('TE-2: Minimum target met vs shortfall (S = max(0, T - A)) including protein min mode', () => {
    const proMet = evaluateNutrientTarget('protein', 165, 150, { mode: 'min' });
    assert.strictEqual(proMet.met, true);
    assert.strictEqual(proMet.deviationType, 'shortfall');
    assert.strictEqual(proMet.absolute, 0);
    assert.strictEqual(proMet.percentage, 0);
    assert.strictEqual(proMet.statusLabel, 'Met');
    assert.strictEqual(formatNutrientEvaluation(proMet).cssClass, 'deviation-zero');

    const fibShort = evaluateNutrientTarget('fiber', 22.5, 30);
    assert.strictEqual(fibShort.mode, 'min');
    assert.strictEqual(fibShort.met, false);
    assert.strictEqual(fibShort.deviationType, 'shortfall');
    assert.ok(approxEqual(fibShort.absolute, 7.5));
    assert.ok(approxEqual(fibShort.percentage, 25));
    assert.strictEqual(fibShort.statusLabel, 'Shortfall');
    assert.strictEqual(formatNutrientEvaluation(fibShort).deviationText, '7.5 g shortfall (25.0%)');
  });

  test('TE-3: Maximum target met below limit (never flagged as failure) vs excess (E = max(0, A - T))', () => {
    const sodUnder = evaluateNutrientTarget('sodium', 1500, 2300);
    assert.strictEqual(sodUnder.mode, 'max');
    assert.strictEqual(sodUnder.met, true);
    assert.strictEqual(sodUnder.deviationType, 'excess');
    assert.strictEqual(sodUnder.absolute, 0);
    assert.strictEqual(sodUnder.signedDifference, -800);
    assert.strictEqual(sodUnder.percentage, 0);
    assert.strictEqual(sodUnder.statusLabel, 'Met');
    const sodUnderFmt = formatNutrientEvaluation(sodUnder);
    assert.strictEqual(sodUnderFmt.cssClass, 'deviation-zero');
    assert.strictEqual(sodUnderFmt.deviationText, '0 mg excess');

    const sodOver = evaluateNutrientTarget('sodium', 2530, 2300);
    assert.strictEqual(sodOver.met, false);
    assert.strictEqual(sodOver.absolute, 230);
    assert.ok(approxEqual(sodOver.percentage, 10));
    assert.strictEqual(sodOver.statusLabel, 'Excess');
    const sodOverFmt = formatNutrientEvaluation(sodOver);
    assert.strictEqual(sodOverFmt.cssClass, 'deviation-moderate');
    assert.strictEqual(sodOverFmt.deviationText, '230 mg excess (10.0%)');
  });

  test('TE-4: Zero target handled explicitly without division errors or misleading percentages', () => {
    const zeroExact = evaluateNutrientTarget('fat', 5, 0);
    assert.strictEqual(zeroExact.configured, true);
    assert.strictEqual(zeroExact.state, 'evaluable');
    assert.strictEqual(zeroExact.absolute, 5);
    assert.strictEqual(zeroExact.percentage, null);
    assert.ok(!formatNutrientEvaluation(zeroExact).deviationText.includes('%'));

    const zeroMaxMet = evaluateNutrientTarget('sodium', 0, 0);
    assert.strictEqual(zeroMaxMet.met, true);
    assert.strictEqual(zeroMaxMet.absolute, 0);
    assert.strictEqual(zeroMaxMet.percentage, null);

    const zeroMaxOver = evaluateNutrientTarget('sodium', 120, 0);
    assert.strictEqual(zeroMaxOver.met, false);
    assert.strictEqual(zeroMaxOver.absolute, 120);
    assert.strictEqual(zeroMaxOver.percentage, null);
    assert.strictEqual(formatNutrientEvaluation(zeroMaxOver).deviationText, '120 mg excess');

    const zeroMinMet = evaluateNutrientTarget('fiber', 0, 0);
    assert.strictEqual(zeroMinMet.met, true);
    assert.strictEqual(zeroMinMet.absolute, 0);
    assert.strictEqual(zeroMinMet.percentage, null);
  });

  test('TE-5: Missing intake and partial aggregation produce unevaluable state preserving target', () => {
    const missing = evaluateNutrientTarget('potassium', null, 3500, { isUnknown: true });
    assert.strictEqual(missing.state, 'unevaluable');
    assert.strictEqual(missing.configured, true);
    assert.strictEqual(missing.evaluable, false);
    assert.strictEqual(missing.target, 3500);
    assert.strictEqual(missing.actual, null);
    assert.strictEqual(missing.met, null);
    assert.strictEqual(missing.absolute, null);
    assert.strictEqual(missing.percentage, null);
    assert.strictEqual(missing.statusLabel, 'Data unavailable');
    assert.strictEqual(missing.reason, 'missing_intake');

    const partial = evaluateNutrientTarget('fiber', 18, 30, { isUnknown: true });
    assert.strictEqual(partial.state, 'unevaluable');
    assert.strictEqual(partial.isPartial, true);
    assert.strictEqual(partial.target, 30);
    assert.strictEqual(partial.actual, 18);
    assert.strictEqual(partial.met, null);
    assert.strictEqual(partial.statusLabel, 'Insufficient data');
    assert.strictEqual(partial.reason, 'incomplete_intake');
    assert.strictEqual(formatNutrientEvaluation(partial).actualText, '≥18 g');
    assert.strictEqual(formatNutrientEvaluation(partial).targetText, 'min 30 g');
  });

  // ══════════════════════════════════════════
  // 3. RESULTS REPORTING REGRESSION TESTS
  // ══════════════════════════════════════════

  test('RR-1: Regression — extractResults includes ALL 7 nutrients in deviations and combinedDeviations', () => {
    const mockRaw = { x_0: 1, z_0: 1, x_1: 1, z_1: 1 };
    const customState = {
      targets: {
        calories: 500,
        protein: 40,
        carbs: 50,
        fat: 10,
        fiber: 10,
        sodium: 500,
        potassium: 1000
      },
      targetModes: { ...DEFAULT_TARGET_MODES, protein: 'min' },
      meals: [{ id: 'm1', name: 'Breakfast', pct: 100 }],
      ingredients: [
        { id: 'A1', name: 'Food A', servingSize: 100, unit: 'g', calories: 250, protein: 25, carbs: 20, fat: 5, fiber: 6, sodium: 200, potassium: 400 },
        { id: 'B1', name: 'Food B', servingSize: 100, unit: 'g', calories: 250, protein: 20, carbs: 30, fat: 5, fiber: '', sodium: 100, potassium: '' }
      ],
      actuals: {},
      eatenItems: {},
      customFoods: []
    };

    const res = extractResults(mockRaw, customState);

    ALL_NUTRIENTS.forEach(k => {
      assert.ok(res.deviations[k], `deviations.${k} must exist`);
      assert.ok(res.combinedDeviations[k], `combinedDeviations.${k} must exist`);
    });

    // Calories exact met
    assert.strictEqual(res.combinedDeviations.calories.state, 'evaluable');
    assert.strictEqual(res.combinedDeviations.calories.met, true);
    // Protein min met (45 >= 40)
    assert.strictEqual(res.combinedDeviations.protein.mode, 'min');
    assert.strictEqual(res.combinedDeviations.protein.met, true);
    assert.strictEqual(res.combinedDeviations.protein.absolute, 0);
    // Fiber partial (Food B missing) -> unevaluable, target preserved!
    assert.strictEqual(res.combinedDeviations.fiber.state, 'unevaluable');
    assert.strictEqual(res.combinedDeviations.fiber.target, 10);
    assert.strictEqual(res.combinedDeviations.fiber.actual, 6);
    assert.strictEqual(res.combinedDeviations.fiber.met, null);
    // Sodium complete (300 <= 500) -> met, 0 excess
    assert.strictEqual(res.combinedDeviations.sodium.state, 'evaluable');
    assert.strictEqual(res.combinedDeviations.sodium.met, true);
    assert.strictEqual(res.combinedDeviations.sodium.absolute, 0);
    // Potassium partial (Food B missing) -> unevaluable, target preserved!
    assert.strictEqual(res.combinedDeviations.potassium.state, 'unevaluable');
    assert.strictEqual(res.combinedDeviations.potassium.target, 1000);
    assert.strictEqual(res.combinedDeviations.potassium.actual, 400);
    assert.strictEqual(res.combinedDeviations.potassium.met, null);
  });

  test('RR-2: Regression — UI.renderResults displays deviations for all 7 nutrients, not only calories', () => {
    resetState();
    state.targets = {
      calories: 2000,
      protein: 150,
      carbs: 200,
      fat: 60,
      fiber: 30,
      sodium: 2300,
      potassium: 3500
    };
    state.targetModes = { ...DEFAULT_TARGET_MODES, protein: 'min' };
    state.result = {
      totals: {
        calories: 2050, protein: 160, carbs: 180, fat: 65,
        fiber: 22, sodium: 1800, potassium: null,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: true
      },
      combinedTotals: {
        calories: 2050, protein: 160, carbs: 180, fat: 65,
        fiber: 22, sodium: 1800, potassium: null,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: true
      },
      mealResults: [
        {
          id: 'm1', name: 'All Day', pct: 100,
          calories: 2050, targetCalories: 2000,
          protein: 160, carbs: 180, fat: 65,
          fiber: 22, sodium: 1800, potassium: null,
          fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: true,
          items: [{ id: 'X', name: 'Meal', quantity: 100, plannedQuantity: 100, unit: 'g', servings: 1 }]
        }
      ]
    };

    withDom([
      'results-section', 'meal-result-cards', 'unassigned-custom-cards',
      'consumption-container', 'daily-summary', 'approx-notice',
      'custom-food-infeasible-notice', 'solver-debug-container', 'uneaten-all-btn'
    ], (domMap) => {
      UI.renderResults({ scroll: false });
      const summaryHtml = domMap.get('daily-summary').innerHTML;

      // Top Deviations section contains only calories/macros (no duplicate micronutrients)
      assert.ok(summaryHtml.includes('Deviations'));
      const devSectionMatch = summaryHtml.match(/<div class="summary-deviations-section">[\s\S]*?<\/div>\s*<\/div>/);
      assert.ok(devSectionMatch, 'Deviations section should be rendered');
      const devHtml = devSectionMatch[0];
      assert.deepStrictEqual(
        [...devHtml.matchAll(/data-nutrient="([^"]+)"/g)].map(m => m[1]),
        ['calories', 'protein', 'carbs', 'fat']
      );
      assert.ok(devHtml.includes('+2.5%'));
      assert.ok(devHtml.includes('>0.0%<'));
      assert.ok(devHtml.includes('−10.0%'));
      assert.ok(devHtml.includes('+8.3%'));
      assert.ok(!devHtml.includes('kcal') && !devHtml.includes(' mg') && !devHtml.includes(' g<'));
      assert.ok(!devHtml.includes('severity-pill'));
      assert.ok(!/(Minor|Moderate|Severe|Within tolerance)/.test(devHtml));

      // Bottom Micronutrients section displays all 3 micronutrients with intake, target, and deviation/state
      const microSectionMatch = summaryHtml.match(/<div class="summary-micros-section">[\s\S]*?<\/div>\s*<div class="summary-actions">/);
      assert.ok(microSectionMatch, 'Micronutrients section should be rendered');
      const microHtml = microSectionMatch[0];
      assert.ok(microHtml.includes('Dietary Fiber'));
      assert.ok(microHtml.includes('min 30 g'));
      assert.ok(microHtml.includes('−26.7%'));
      assert.ok(microHtml.includes('Sodium'));
      assert.ok(microHtml.includes('max 2300 mg'));
      assert.ok(microHtml.includes('>0.0%<'));
      assert.ok(microHtml.includes('Potassium'));
      assert.ok(microHtml.includes('min 3500 mg'));
      assert.ok(microHtml.includes('Data unavailable'));
      // No middle dots or unclear 'complete' word
      assert.ok(!summaryHtml.includes('·'));
      assert.ok(!summaryHtml.includes('complete'));
    });
  });

  test('RR-3: formatDailySummary & generateSolverDebugLog report all 7 nutrients cleanly', () => {
    resetState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60, fiber: 30, sodium: 2300, potassium: 3500 };
    state.targetModes = { ...DEFAULT_TARGET_MODES, protein: 'min' };
    state.result = {
      totals: {
        calories: 2000, protein: 140, carbs: 200, fat: 60,
        fiber: 32, sodium: 2500, potassium: 2000,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: true
      },
      combinedTotals: {
        calories: 2000, protein: 140, carbs: 200, fat: 60,
        fiber: 32, sodium: 2500, potassium: 2000,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: true
      },
      mealResults: []
    };

    const text = formatDailySummary(state.result, state.targets, [], state.targetModes);
    assert.ok(text.includes('Calories: 2000 / 2000 kcal (0 kcal, 0.0%)'));
    assert.ok(text.includes('Protein: 140.0 / min 150 g — Shortfall (10 g shortfall (6.7%))'));
    assert.ok(text.includes('Dietary Fiber: 32 g / min 30 g — Met (0 g shortfall)'));
    assert.ok(text.includes('Sodium: 2500 mg / max 2300 mg — Excess (200 mg excess (8.7%))'));
    assert.ok(text.includes('Potassium: ≥2000 mg / min 3500 mg (insufficient data)'));

    const debugText = UI.generateSolverDebugLog(state);
    ALL_NUTRIENTS.forEach(k => {
      assert.ok(debugText.includes(`${k.toUpperCase()}:`), `Debug summary must include ${k}`);
    });
  });

  test('RR-5: Unconfigured nutrients do not display adherence indicators or fake target values in UI', () => {
    resetState();
    state.targets = { calories: 2000, protein: null, carbs: null, fat: null };
    state.result = {
      totals: { calories: 2000, protein: 140, carbs: 200, fat: 60, fiber: 28, sodium: 1800, potassium: 3200, fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false },
      combinedTotals: { calories: 2000, protein: 140, carbs: 200, fat: 60, fiber: 28, sodium: 1800, potassium: 3200, fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false },
      mealResults: []
    };

    withDom([
      'results-section', 'meal-result-cards', 'unassigned-custom-cards',
      'consumption-container', 'daily-summary', 'approx-notice',
      'custom-food-infeasible-notice', 'solver-debug-container', 'uneaten-all-btn'
    ], (domMap) => {
      UI.renderResults({ scroll: false });
      const html = domMap.get('daily-summary').innerHTML;
      assert.ok(html.includes('data-nutrient="calories"'));
      assert.ok(!html.includes('data-nutrient="protein"'), 'Unconfigured macros must not render deviation rows');
      assert.ok(!html.includes('data-nutrient="carbs"'), 'Unconfigured macros must not render deviation rows');
      assert.ok(!html.includes('data-nutrient="fat"'), 'Unconfigured macros must not render deviation rows');
      assert.ok(!html.includes('data-nutrient="fiber"'), 'Unconfigured micros must not render deviation rows');
      assert.ok(!html.includes('data-nutrient="sodium"'), 'Unconfigured micros must not render deviation rows');
      assert.ok(!html.includes('data-nutrient="potassium"'), 'Unconfigured micros must not render deviation rows');
      assert.ok(!html.includes('shortfall') && !html.includes('excess'));
      assert.ok(html.includes('28 g') && html.includes('1800 mg') && html.includes('3200 mg'));
    });
  });

  test('RR-4: recalculateSolverResultMicros upgrades legacy 4-nutrient persisted result to 7 nutrients', () => {
    resetState();
    state.targets = { calories: 300, protein: 20, carbs: 30, fat: 5, fiber: 10, sodium: 500, potassium: 1000 };
    const ingredients = [
      { id: 'OATS', name: 'Oats', servingSize: 100, unit: 'g', calories: 300, protein: 20, carbs: 30, fat: 5, fiber: 8, sodium: 100, potassium: 400 }
    ];
    const legacyResult = {
      mealResults: [
        {
          id: 'm1', name: 'Breakfast', pct: 100,
          calories: 300, protein: 20, carbs: 30, fat: 5,
          items: [{ id: 'OATS', name: 'Oats', quantity: 100, unit: 'g', servings: 1, servingSize: 100, calories: 300, protein: 20, carbs: 30, fat: 5 }]
        }
      ],
      totals: { calories: 300, protein: 20, carbs: 30, fat: 5 },
      deviations: {
        calories: { absolute: 0, percentage: 0 },
        protein: { absolute: 0, percentage: 0 },
        carbs: { absolute: 0, percentage: 0 },
        fat: { absolute: 0, percentage: 0 }
      }
    };

    const res = recalculateSolverResultMicros(legacyResult, ingredients, [], [{ id: 'm1', name: 'Breakfast', pct: 100 }]);
    assert.strictEqual(res.changed, true);
    ALL_NUTRIENTS.forEach(k => {
      assert.ok(res.result.combinedDeviations[k], `Upgraded result must include combinedDeviations.${k}`);
      assert.ok(res.result.deviations[k], `Upgraded result must include deviations.${k}`);
    });
    assert.strictEqual(res.result.combinedDeviations.fiber.absolute, 2); // 10 - 8 = 2 shortfall
    assert.strictEqual(res.result.combinedDeviations.sodium.met, true); // 100 <= 500
    assert.strictEqual(res.result.combinedDeviations.potassium.absolute, 600); // 1000 - 400 = 600 shortfall
  });

  // ══════════════════════════════════════════
  // 4. UI TARGET BINDING & INDEPENDENT CLEAR
  // ══════════════════════════════════════════

  test('UI-1: renderTargets handles independent set, zero, clear, and protein mode toggle', () => {
    resetState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60, fiber: 30, sodium: 2000, potassium: null };
    const inputMap = {};
    const clearBtnMap = {};

    const prevDoc = global.document;
    const makeInput = (id, value) => {
      const el = {
        id,
        value: String(value),
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener(evt, fn) { el._fn = fn; }
      };
      inputMap[id] = el;
      return el;
    };
    const makeClearBtn = (key) => {
      const el = {
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener(evt, fn) { el._fn = fn; }
      };
      clearBtnMap[key] = el;
      return el;
    };
    const targetFieldsEl = {
      innerHTML: '',
      querySelector(sel) {
        const m = /^\[data-clear-target="([^"]+)"\]$/.exec(sel);
        if (m) return clearBtnMap[m[1]] || makeClearBtn(m[1]);
        return null;
      }
    };

    makeInput('target-calories', 2000);
    makeInput('target-protein', 150);
    makeInput('target-carbs', 200);
    makeInput('target-fat', 60);
    makeInput('target-fiber', 30);
    makeInput('target-sodium', 2000);
    makeInput('target-potassium', '');
    makeInput('target-mode-protein', 'exact');

    global.document = {
      getElementById: (id) => (id === 'target-fields' ? targetFieldsEl : (inputMap[id] || null)),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ _t: '', set textContent(v) { this._t = v; }, get innerHTML() { return String(this._t); } })
    };

    try {
      UI.renderTargets();
      assert.ok(targetFieldsEl.innerHTML.includes('Optional Nutrient Targets'));
      assert.ok(targetFieldsEl.innerHTML.includes('Dietary Fiber'));
      assert.ok(targetFieldsEl.innerHTML.includes('Sodium'));
      assert.ok(targetFieldsEl.innerHTML.includes('Potassium'));

      // Set potassium to 0 (explicit zero, distinct from unconfigured)
      inputMap['target-potassium'].value = '0';
      inputMap['target-potassium']._fn.call(inputMap['target-potassium']);
      assert.strictEqual(state.targets.potassium, 0);
      assert.strictEqual(isTargetConfigured('potassium', state.targets), true);

      // Clear sodium via button without affecting fiber/potassium
      clearBtnMap.sodium._fn();
      assert.strictEqual(state.targets.sodium, null);
      assert.strictEqual(state.targets.fiber, 30);
      assert.strictEqual(state.targets.potassium, 0);

      // Blank fiber input sets null (unconfigured), not 0
      inputMap['target-fiber'].value = '';
      inputMap['target-fiber']._fn.call(inputMap['target-fiber']);
      assert.strictEqual(state.targets.fiber, null);
      assert.strictEqual(isTargetConfigured('fiber', state.targets), false);

      // Toggle protein target mode to min
      inputMap['target-mode-protein'].value = 'min';
      inputMap['target-mode-protein']._fn.call(inputMap['target-mode-protein']);
      assert.strictEqual(state.targetModes.protein, 'min');
    } finally {
      global.document = prevDoc;
    }
  });

  // ══════════════════════════════════════════
  // 5. AGGREGATION, CONSUMPTION, RANGE MIDPOINT & OPTIMIZER INVARIANCE
  // ══════════════════════════════════════════

  test('AG-1: Mixed standard/custom meal with range midpoint, partial consumption, and no double-counting', () => {
    resetState();
    state.targets = {
      calories: 600, protein: 50, carbs: 60, fat: 15,
      fiber: 15, sodium: 600, potassium: 1000
    };
    state.meals = [{ id: 'm1', name: 'Lunch', pct: 100 }];
    state.ingredients = [
      { id: 'CHK1', name: 'Chicken', servingSize: 100, unit: 'g', calories: 200, protein: 30, carbs: 0, fat: 4, fiber: 0, sodium: 100, potassium: 300, minServings: 0, maxServings: 4 }
    ];
    state.actuals = { 'm1_CHK1': { actualQuantity: 100, plannedQuantityAtRecord: 100 } };

    // Range-only custom food: calories [300, 500] -> midpoint 400; explicit fiber 8 preserved with range metadata
    const cfRes = addCustomFood({
      name: 'Veggie Bowl',
      amount: 1,
      unit: 'bowl',
      calories: null,
      protein: 20,
      carbs: 60,
      fat: 11,
      fiber: 8,
      sodium: 300,
      potassium: 500,
      confidence: { calories: 'estimated', fiber: 'estimated' },
      ranges: { calories: { min: 300, max: 500 }, fiber: { min: 6, max: 12 } },
      meal: 'm1'
    });
    assert.ok(cfRes.entry);
    assert.strictEqual(getPlanningValue('calories', cfRes.entry), 400);
    assert.strictEqual(getPlanningValue('fiber', cfRes.entry), 9); // range midpoint when estimated
    assert.deepStrictEqual(cfRes.entry.ranges.calories, { min: 300, max: 500 });

    const out = solveModel(state, { validate: true });
    assert.ok(out.feasible);
    const res = out.result;

    // Combined totals: Chicken (200/30/0/4, fib 0, na 100, k 300) + Veggie Bowl (400/20/60/11, fib 8, na 300, k 500)
    assert.ok(approxEqual(res.combinedTotals.calories, 600));
    assert.ok(approxEqual(res.combinedTotals.fiber, 8));
    assert.ok(approxEqual(res.combinedTotals.sodium, 400));
    assert.ok(approxEqual(res.combinedTotals.potassium, 800));

    // All 7 evaluated
    assert.strictEqual(res.combinedDeviations.fiber.absolute, 7); // 15 - 8
    assert.strictEqual(res.combinedDeviations.sodium.met, true); // 400 <= 600
    assert.strictEqual(res.combinedDeviations.potassium.absolute, 200); // 1000 - 800

    // Partial consumption accounting: planned minus consumed = remaining (via canonical eatenItems)
    const testEaten = { [res.mealResults[0].id + '_CHK1']: { plannedQuantity: 100, eatenQuantity: 40, lockQuantity: 40, isLocked: true, isCompleted: false } };
    const agg = aggregateIngredients(res, state.customFoods, testEaten, state.ingredients);
    const cons = calculateConsumption(agg); // 40g of 100g Chicken eaten, custom bowl eaten
    assert.ok(approxEqual(cons.plannedTotals.sodium, 400));
    assert.ok(approxEqual(cons.eatenTotals.sodium, 340)); // 40 + 300
    assert.ok(approxEqual(cons.remainingTotals.sodium, 60)); // 60 remaining from Chicken
    assert.ok(approxEqual(cons.plannedTotals.potassium, 800));
    assert.ok(approxEqual(cons.remainingTotals.potassium, 180)); // 0.6 * 300
  });

  test('AG-2: Configuring optional nutrient targets or protein min mode does not alter optimizer objective', () => {
    resetState();
    const baseOut = solveModel(state, { validate: true });
    assert.ok(baseOut.feasible);

    state.targets.fiber = 45;
    state.targets.sodium = 500;
    state.targets.potassium = 4500;
    state.targetModes.protein = 'min';

    const withTargetsOut = solveModel(state, { validate: true });
    assert.ok(withTargetsOut.feasible);
    assert.strictEqual(baseOut.objective, withTargetsOut.objective);
    assert.deepStrictEqual(
      baseOut.result.mealResults.map(m => m.items.map(i => ({ id: i.id, servings: i.servings }))),
      withTargetsOut.result.mealResults.map(m => m.items.map(i => ({ id: i.id, servings: i.servings })))
    );
    assert.strictEqual(withTargetsOut.result.combinedDeviations.protein.mode, 'min');
    assert.strictEqual(withTargetsOut.result.combinedDeviations.fiber.target, 45);
    assert.strictEqual(withTargetsOut.result.combinedDeviations.sodium.target, 500);
    assert.strictEqual(withTargetsOut.result.combinedDeviations.potassium.target, 4500);
  });

  test('RR-6: Micronutrient rows display only signed percentage deviation beneath intake and target', () => {
    const domIds = [
      'results-section', 'meal-result-cards', 'unassigned-custom-cards',
      'consumption-container', 'daily-summary', 'approx-notice',
      'custom-food-infeasible-notice', 'solver-debug-container', 'uneaten-all-btn'
    ];

    // Case 1: Fiber shortfall (-65.6%), Sodium excess (+29.5%), Potassium shortfall (-45.7%)
    resetState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60, fiber: 25, sodium: 2300, potassium: 3500 };
    state.result = {
      totals: {
        calories: 2000, protein: 150, carbs: 200, fat: 60,
        fiber: 8.6, sodium: 2977.9, potassium: 1900.5,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
      },
      combinedTotals: {
        calories: 2000, protein: 150, carbs: 200, fat: 60,
        fiber: 8.6, sodium: 2977.9, potassium: 1900.5,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
      },
      mealResults: []
    };

    withDom(domIds, (domMap) => {
      UI.renderResults({ scroll: false });
      const html = domMap.get('daily-summary').innerHTML;
      const microSection = html.match(/<div class="summary-micros-section">[\s\S]*?<\/div>\s*<div class="summary-actions">/);
      assert.ok(microSection, 'Micronutrients section should be rendered');
      const microHtml = microSection[0];

      // Intake and target preserved
      assert.ok(microHtml.includes('8.6 g'));
      assert.ok(microHtml.includes('/ min 25 g'));
      assert.ok(microHtml.includes('2977.9 mg'));
      assert.ok(microHtml.includes('/ max 2300 mg'));
      assert.ok(microHtml.includes('1900.5 mg'));
      assert.ok(microHtml.includes('/ min 3500 mg'));

      // Signed percentages with severity classes beneath intake & target
      const evalMatches = [...microHtml.matchAll(/<div class="summary-micro-eval ([^"]+)">([^<]+)<\/div>/g)];
      assert.strictEqual(evalMatches.length, 3, 'All 3 micronutrients must render an eval line');
      assert.strictEqual(evalMatches[0][1], 'deviation-severe');
      assert.strictEqual(evalMatches[0][2], '−65.6%');
      assert.strictEqual(evalMatches[1][1], 'deviation-severe');
      assert.strictEqual(evalMatches[1][2], '+29.5%');
      assert.strictEqual(evalMatches[2][1], 'deviation-severe');
      assert.strictEqual(evalMatches[2][2], '−45.7%');

      // No verbose words
      assert.ok(!/shortfall|excess|above target|below target/i.test(microHtml), 'Must not include verbose status words');
    });

    // Case 2: Zero deviation (0.0%), unavailable (no fabricated %), and zero target (—)
    resetState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60, fiber: 25, sodium: 0, potassium: 3500 };
    state.result = {
      totals: {
        calories: 2000, protein: 150, carbs: 200, fat: 60,
        fiber: 30, sodium: 120, potassium: null,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: true
      },
      combinedTotals: {
        calories: 2000, protein: 150, carbs: 200, fat: 60,
        fiber: 30, sodium: 120, potassium: null,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: true
      },
      mealResults: []
    };

    withDom(domIds, (domMap) => {
      UI.renderResults({ scroll: false });
      const html = domMap.get('daily-summary').innerHTML;
      const microSection = html.match(/<div class="summary-micros-section">[\s\S]*?<\/div>\s*<div class="summary-actions">/);
      assert.ok(microSection, 'Micronutrients section should be rendered');
      const microHtml = microSection[0];

      const evalMatches = [...microHtml.matchAll(/<div class="summary-micro-eval ([^"]+)"[^>]*>([^<]+)<\/div>/g)];
      assert.strictEqual(evalMatches.length, 3);
      assert.strictEqual(evalMatches[0][1], 'deviation-zero');
      assert.strictEqual(evalMatches[0][2], '0.0%');
      assert.strictEqual(evalMatches[1][1], 'deviation-unavailable');
      assert.strictEqual(evalMatches[1][2], '—');
      assert.strictEqual(evalMatches[2][1], 'deviation-unavailable');
      assert.strictEqual(evalMatches[2][2], 'Data unavailable');
      assert.ok(!/shortfall|excess|above target/i.test(microHtml));
    });

    // Case 3: Unconfigured micronutrients render no eval line or target
    resetState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60 };
    state.result = {
      totals: {
        calories: 2000, protein: 150, carbs: 200, fat: 60,
        fiber: 20, sodium: 1800, potassium: 2800,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
      },
      combinedTotals: {
        calories: 2000, protein: 150, carbs: 200, fat: 60,
        fiber: 20, sodium: 1800, potassium: 2800,
        fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
      },
      mealResults: []
    };

    withDom(domIds, (domMap) => {
      UI.renderResults({ scroll: false });
      const html = domMap.get('daily-summary').innerHTML;
      const microSection = html.match(/<div class="summary-micros-section">[\s\S]*?<\/div>\s*<div class="summary-actions">/);
      assert.ok(microSection, 'Micronutrients section should be rendered');
      const microHtml = microSection[0];
      assert.ok(!microHtml.includes('summary-micro-eval'));
      assert.ok(!microHtml.includes('summary-micro-row-targeted'));
      assert.ok(!microHtml.includes('%'));
      assert.ok(microHtml.includes('20 g') && microHtml.includes('1800 mg') && microHtml.includes('2800 mg'));
    });
  });

  console.log(`\nNutrient Targets Tests Completed: ${passed} PASSED, ${failed} FAILED\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
  return { passed, failed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runNutrientTargetsTestSuite();
}
