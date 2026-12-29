// ═══════════════════════════════════════════════════════════════════
// INGREDIENT PREFERENCE OPTIMIZATION TEST SUITE
// ═══════════════════════════════════════════════════════════════════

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
  PREFERENCE_STATES,
  DEFAULT_PREFERENCE_WEIGHT,
  DEFAULT_INGREDIENTS,
  resolvePreference
} from '../src/core/state.js';
import { solveModel, Optimization } from '../src/solver/solver.js';
import { markIngredientEaten } from '../src/core/consumptionActions.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { ImportExport } from '../src/io/importExport.js';
import { recordIntakeSnapshot, createIntakeSnapshot } from '../src/core/history.js';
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

function makeMockEl(id, extra = {}) {
  const attrs = new Map();
  const listeners = new Map();
  return {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    style: {},
    dataset: {},
    classList: createClassList(),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    click: function () {
      (listeners.get('click') || []).forEach(fn => fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} }));
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: () => {},
    scrollIntoView: () => {},
    ...extra
  };
}

function totalServingsFor(result, ingId) {
  return (result?.mealResults || []).reduce((sum, m) => {
    const it = (m.items || []).find(x => x.id === ingId || x.foodDefinitionId === ingId);
    return sum + (it ? (it.servings || 0) : 0);
  }, 0);
}

export function runIngredientPreferenceTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING INGREDIENT PREFERENCE OPTIMIZATION TEST SUITE             ');
  console.log('═══════════════════════════════════════════════════════════════════');

  function resetAll() {
    global.localStorage.clear();
    Persistence.resetToDefaults();
  }

  // ── PREF-1: New & default ingredients default to Neutral ──
  {
    resetAll();
    assert.deepStrictEqual(PREFERENCE_STATES, ['preferred', 'neutral', 'not_preferred']);
    DEFAULT_INGREDIENTS.forEach(ing => {
      assert.strictEqual(ing.preference, 'neutral', `Default ingredient ${ing.name} must be neutral`);
    });
    assert.strictEqual(resolvePreference(undefined), 'neutral');
    assert.strictEqual(resolvePreference('invalid_val'), 'neutral');

    const prevDoc = global.document;
    const ingList = makeMockEl('ingredient-list');
    global.document = {
      getElementById: (id) => (id === 'ingredient-list' ? ingList : null),
      createElement: () => makeMockEl('dyn'),
      querySelectorAll: () => []
    };
    try {
      UI.addIngredient();
      const added = state.ingredients[state.ingredients.length - 1];
      assert.strictEqual(added.preference, 'neutral', 'UI.addIngredient must initialize preference as neutral');
    } finally {
      global.document = prevDoc;
    }
    console.log('[PREF-1] New & default ingredients default to Neutral: PASSED');
  }

  // ── PREF-2, 3, 4, 5: Preference classifications & weight persist across reloads & reset to Neutral ──
  {
    resetAll();
    state.ingredients[0].preference = 'preferred';
    state.ingredients[1].preference = 'not_preferred';
    state.ingredients[2].preference = 'neutral';
    state.weights.preference = 0.25;
    StateStorage.save();

    // Mutate in memory then reload
    state.ingredients.forEach(i => { i.preference = 'neutral'; });
    state.weights.preference = 999;
    Persistence.load();

    assert.strictEqual(state.ingredients[0].preference, 'preferred', 'Preferred persisted across reload');
    assert.strictEqual(state.ingredients[1].preference, 'not_preferred', 'Not Preferred persisted across reload');
    assert.strictEqual(state.ingredients[2].preference, 'neutral', 'Neutral persisted across reload');
    assert.strictEqual(state.weights.preference, 0.25, 'Preference weight persisted across reload');

    // Explicit weight 0 persists cleanly across reload
    state.weights.preference = 0;
    StateStorage.save();
    state.weights.preference = 0.5;
    Persistence.load();
    assert.strictEqual(state.weights.preference, 0, 'Zero preference weight must persist cleanly without reverting to default');

    // Reset classification back to Neutral
    state.ingredients[0].preference = 'neutral';
    state.ingredients[1].preference = 'neutral';
    StateStorage.save();
    Persistence.load();
    assert.strictEqual(state.ingredients[0].preference, 'neutral');
    assert.strictEqual(state.ingredients[1].preference, 'neutral');

    // Validation & ImportExport._validate checks
    const badErrors = ImportExport._validate({
      ingredients: [{ name: 'Eggs', servingSize: 50, unit: 'g', calories: 72, protein: 6.3, carbs: 0.4, fat: 4.8, preference: 'favorite' }],
      weights: { preference: -0.5 }
    });
    assert.ok(badErrors.some(e => e.includes('preference must be')), 'Rejects invalid preference enum on import');
    assert.ok(badErrors.some(e => e.includes('weights.preference')), 'Rejects negative preference weight on import');

    console.log('[PREF-2..5] Persistence, validation, reset to Neutral & Preference Weight: PASSED');
  }

  // ── PREF-6 & 10: All Neutral and Preference Weight = 0 preserve existing solver behavior ──
  {
    resetAll();
    const baseState = {
      targets: { calories: 1650, protein: 120, carbs: 165, fat: 45 },
      meals: [{ id: 'm1', name: 'All Day', pct: 100 }],
      weights: { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, mealAllocation: 0.2, macroReconciliation: 0.5, preference: 0.2 },
      mealConstraints: { minIngredients: 1, maxIngredients: 4 },
      ingredients: [
        { id: 'chk', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 6, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' },
        { id: 'rice', name: 'Rice', servingSize: 100, unit: 'g', calories: 130, protein: 2.7, carbs: 28.2, fat: 0.3, minServings: 0, maxServings: 6, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' },
        { id: 'oil', name: 'Olive Oil', servingSize: 10, unit: 'g', calories: 90, protein: 0, carbs: 0, fat: 10, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
      ],
      customFoods: []
    };

    const resNeutral = solveModel(baseState);
    assert.strictEqual(resNeutral.feasible, true);

    const zeroWeightState = JSON.parse(JSON.stringify(baseState));
    zeroWeightState.weights.preference = 0;
    zeroWeightState.ingredients[0].preference = 'not_preferred';
    zeroWeightState.ingredients[1].preference = 'preferred';
    const resZero = solveModel(zeroWeightState);

    assert.strictEqual(resZero.feasible, true);
    assert.ok(Math.abs(resZero.objective - resNeutral.objective) < 1e-9, 'Zero weight objective identical to Neutral');
    assert.ok(Math.abs(totalServingsFor(resZero.result, 'chk') - totalServingsFor(resNeutral.result, 'chk')) < 1e-6);
    assert.ok(Math.abs(totalServingsFor(resZero.result, 'rice') - totalServingsFor(resNeutral.result, 'rice')) < 1e-6);

    console.log('[PREF-6 & 10] Neutral baseline & Zero weight preserve exact solver behavior: PASSED');
  }

  // ── PREF-7, 8, 11: Preferred favored & Not Preferred discouraged on comparable alternatives across solves ──
  {
    const makeCompetingState = (prefChk, prefTrk, prefWeight = DEFAULT_PREFERENCE_WEIGHT) => ({
      targets: { calories: 900, protein: 93, carbs: 100, fat: 14 },
      meals: [{ id: 'm1', name: 'Meal 1', pct: 100 }],
      weights: { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, mealAllocation: 0.2, macroReconciliation: 0.5, preference: prefWeight },
      mealConstraints: { minIngredients: 1, maxIngredients: 4 },
      ingredients: [
        { id: 'chk', name: 'Chicken Breast', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 6, quantityMode: 'continuous', availability: 'normal', preference: prefChk },
        { id: 'trk', name: 'Turkey Breast', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 6, quantityMode: 'continuous', availability: 'normal', preference: prefTrk },
        { id: 'oats', name: 'White Rice', servingSize: 100, unit: 'g', calories: 405, protein: 0, carbs: 100, fat: 3.2, minServings: 0, maxServings: 2, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
      ],
      customFoods: []
    });

    // Favor Turkey over neutral Chicken
    const resTrkPref = solveModel(makeCompetingState('neutral', 'preferred'));
    assert.strictEqual(resTrkPref.feasible, true);
    assert.ok(totalServingsFor(resTrkPref.result, 'trk') >= 2.9, `Expected Turkey favored (~3 serv), got ${totalServingsFor(resTrkPref.result, 'trk')}`);
    assert.ok(totalServingsFor(resTrkPref.result, 'chk') < 0.05, 'Chicken should not be chosen when identical Turkey is Preferred');

    // Flip preference on next solve -> Chicken favored immediately
    const resChkPref = solveModel(makeCompetingState('preferred', 'neutral'));
    assert.ok(totalServingsFor(resChkPref.result, 'chk') >= 2.9, 'Subsequent solve flips cleanly to Preferred Chicken');
    assert.ok(totalServingsFor(resChkPref.result, 'trk') < 0.05);

    // Discourage Not Preferred Chicken while Turkey is Neutral -> Turkey chosen
    const resChkAvoid = solveModel(makeCompetingState('not_preferred', 'neutral'));
    assert.ok(totalServingsFor(resChkAvoid.result, 'trk') >= 2.9, 'Neutral Turkey chosen when Chicken is Not Preferred');
    assert.ok(totalServingsFor(resChkAvoid.result, 'chk') < 0.05);

    console.log('[PREF-7, 8, 11] Preferred favored, Not Preferred avoided, subsequent solves respond: PASSED');
  }

  // ── PREF-9: Nutritional constraints & superiority always override preferences ──
  {
    // A: Only Not Preferred protein source exists -> must still be used to satisfy protein target!
    const mustUseAvoided = solveModel({
      targets: { calories: 800, protein: 90, carbs: 80, fat: 12 },
      meals: [{ id: 'm1', name: 'Meal 1', pct: 100 }],
      weights: { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, mealAllocation: 0.2, macroReconciliation: 0.5, preference: 2.0 },
      mealConstraints: { minIngredients: 1, maxIngredients: 4 },
      ingredients: [
        { id: 'only_pro', name: 'Cod', servingSize: 100, unit: 'g', calories: 130, protein: 30, carbs: 0, fat: 1, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'not_preferred' },
        { id: 'carb', name: 'Rice', servingSize: 100, unit: 'g', calories: 410, protein: 0, carbs: 80, fat: 9, minServings: 0, maxServings: 3, quantityMode: 'continuous', availability: 'normal', preference: 'preferred' }
      ],
      customFoods: []
    });
    assert.strictEqual(mustUseAvoided.feasible, true);
    assert.ok(Math.abs(totalServingsFor(mustUseAvoided.result, 'only_pro') - 3.0) < 0.05,
      'Not Preferred food remains eligible and selected when needed for nutrition');
    assert.ok(Math.abs(mustUseAvoided.result.totals.calories - 800) < 10,
      'Preferred carb food must not overshoot calorie target even at high preference weight');

    // B: Nutritionally superior Neutral solution beats nutritionally inferior Preferred food even at extreme Preference Weight
    const nutSuperiority = solveModel({
      targets: { calories: 1000, protein: 100, carbs: 100, fat: 22 },
      meals: [{ id: 'm1', name: 'Meal 1', pct: 100 }],
      weights: { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, mealAllocation: 0.2, macroReconciliation: 0.5, preference: 50.0 },
      mealConstraints: { minIngredients: 1, maxIngredients: 4 },
      ingredients: [
        { id: 'good_pro', name: 'Lean Chicken', servingSize: 100, unit: 'g', calories: 200, protein: 40, carbs: 0, fat: 4, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' },
        { id: 'bad_pref', name: 'Sugar Candy', servingSize: 100, unit: 'g', calories: 400, protein: 0, carbs: 100, fat: 0, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'preferred' },
        { id: 'oats', name: 'Whole Oats', servingSize: 100, unit: 'g', calories: 500, protein: 0, carbs: 100, fat: 12, minServings: 0, maxServings: 2, quantityMode: 'continuous', availability: 'normal', preference: 'neutral' }
      ],
      customFoods: []
    });
    assert.strictEqual(nutSuperiority.feasible, true);
    assert.ok(totalServingsFor(nutSuperiority.result, 'good_pro') >= 2.4,
      'Nutritional fit beats Preferred Sugar Candy even at preference weight 50');

    console.log('[PREF-9] Nutritional constraints & superiority always take priority: PASSED');
  }

  // ── PREF-12: UI switching & zero automatic preference learning ──
  {
    resetAll();
    const origPrefs = state.ingredients.map(i => i.preference);
    const solve1 = Optimization.solve({ preserveActuals: false });
    assert.ok(solve1.result, 'Initial solve succeeds');
    markIngredientEaten(state.meals[0].id, state.ingredients[0].id);
    Optimization.recordActual(state.meals[0].id, state.ingredients[0].id, 150, 100);
    const snap = createIntakeSnapshot(state, '2026-12-10');
    if (snap) recordIntakeSnapshot(state.intakeHistory, snap, { allowOverwrite: true });
    Optimization.solve({ preserveActuals: false });
    assert.deepStrictEqual(state.ingredients.map(i => i.preference), origPrefs,
      'Eating history, actuals, snapshots, and repeated solves never auto-modify ingredient preferences');

    // UI button interaction test (Preferred -> Not Preferred -> Neutral)
    const prevDoc = global.document;
    const prefButtons = [];
    const listContainer = {
      innerHTML: '',
      querySelectorAll: (sel) => {
        if (sel === '.segmented-btn[data-preference]') return prefButtons;
        return [];
      }
    };
    const weightFieldsEl = { innerHTML: '' };
    const prefWeightInput = makeMockEl('setting-preference', { value: '0.1', dataset: { group: 'weights', key: 'preference' } });
    const mockById = {
      'ingredient-list': listContainer,
      'weight-fields': weightFieldsEl,
      'setting-preference': prefWeightInput
    };
    global.document = {
      getElementById: (id) => mockById[id] ?? null,
      createElement: () => makeMockEl('dyn'),
      querySelectorAll: () => []
    };
    try {
      // Simulate buttons wired inside renderIngredients
      const btnPref = makeMockEl('btnPref', { dataset: { i: '0', preference: 'preferred' } });
      const btnAvoid = makeMockEl('btnAvoid', { dataset: { i: '0', preference: 'not_preferred' } });
      const btnNeutral = makeMockEl('btnNeutral', { dataset: { i: '0', preference: 'neutral' } });
      prefButtons.push(btnPref, btnAvoid, btnNeutral);

      UI.renderIngredients();
      btnPref.click();
      assert.strictEqual(state.ingredients[0].preference, 'preferred');
      btnAvoid.click();
      assert.strictEqual(state.ingredients[0].preference, 'not_preferred');
      btnNeutral.click();
      assert.strictEqual(state.ingredients[0].preference, 'neutral');

      UI.renderWeights();
      assert.ok(weightFieldsEl.innerHTML.includes('Preference Weight') && weightFieldsEl.innerHTML.includes('setting-preference'),
        'Weights section renders Preference Weight setting');
    } finally {
      global.document = prevDoc;
    }

    console.log('[PREF-12] UI preference switching & zero automatic learning: PASSED');
  }

  resetAll();
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' ALL INGREDIENT PREFERENCE TESTS PASSED!                           ');
  console.log('═══════════════════════════════════════════════════════════════════');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runIngredientPreferenceTestSuite();
}
