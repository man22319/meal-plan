// ══════════════════════════════════════════════════════════════════
// TEST SUITE: MAXIMUM SINGLE-INGREDIENT CONSUMPTION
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
  DEFAULT_INGREDIENTS,
  DEFAULT_MAX_TOTAL_ERROR,
  ensureIngredientId
} from '../src/core/state.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { solveModel } from '../src/solver/solver.js';
import {
  calculateTotalError,
  calculateTotalErrorDetails,
  computeNutrientErrorTerm
} from '../src/core/nutrientError.js';
import {
  getNutrientContributors,
  formatNutrientContributors
} from '../src/core/mscDiagnostics.js';
import {
  validateThreshold,
  validateMaxConsumptionInputs,
  findMaxIngredientConsumption,
  evaluateProposedConsumption,
  clearMscPredictionCache,
  getMscPredictionCacheStats,
  PREDICTION_STATUS,
  BOUNDARY_CERTIFICATION
} from '../src/core/maxConsumption.js';
import { UI } from '../src/ui/render.js';

function resetTestState() {
  global.localStorage.clear();
  state.targets = JSON.parse(JSON.stringify(DEFAULT_TARGETS));
  state.targetModes = {
    calories: 'exact',
    protein: 'exact',
    carbs: 'exact',
    fat: 'exact',
    fiber: 'min',
    sodium: 'max',
    potassium: 'min'
  };
  state.ingredients = JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
  // Single-plan baseline: scale default per-meal caps to cover daily targets
  state.ingredients.forEach(ing => {
    ensureIngredientId(ing, state.ingredients);
    if (ing.name === 'Chicken') ing.maxServings = 15;
    if (ing.name === 'Yuca') ing.maxServings = 15;
    if (ing.name === 'Whole Milk') ing.maxServings = 6;
  });
  state.customFoods = [];
  state.actuals = {};
  state.eatenItems = {};
  state.result = null;
  state.maxTotalError = DEFAULT_MAX_TOTAL_ERROR;
  state.weights = { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, macroReconciliation: 0.5, preference: 0.1 };
  state.penalties = { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002, availabilityLow: 0.0005, availabilityLimited: 0.002 };
  state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
}

function makeMockEl(id) {
  const classes = new Set();
  const listeners = {};
  const el = {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    placeholder: '',
    checked: true,
    dataset: {},
    validity: { badInput: false },
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => {
        const next = typeof f === 'boolean' ? f : !classes.has(c);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      }
    },
    set className(val) {
      classes.clear();
      String(val).split(/\s+/).filter(Boolean).forEach(x => classes.add(x));
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    addEventListener: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    dispatchEvent: (ev) => {
      (listeners[ev.type] || []).forEach(fn => fn({ target: el, preventDefault() {}, stopPropagation() {} }));
    },
    click: () => {
      (listeners.click || []).forEach(fn => fn({ target: el, preventDefault() {}, stopPropagation() {} }));
    }
  };
  return el;
}

export function runMaxConsumptionTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING MAXIMUM SINGLE-INGREDIENT CONSUMPTION TEST SUITE         ');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  let passed = 0;
  let failed = 0;

  function logPass(id, msg) {
    console.log(`[${id}] ${msg} - PASSED`);
    passed++;
  }

  function logFail(id, msg, err) {
    console.log(`[${id}] ${msg} - FAILED: ${err}`);
    failed++;
  }

  // [MC-1] Clearly feasible continuous ingredient (Twix example) + remaining diet re-optimizes
  try {
    resetTestState();
    state.ingredients.push({
      id: 'TWIX',
      name: 'Twix',
      servingSize: 50,
      unit: 'g',
      calories: 250,
      protein: 2,
      carbs: 33,
      fat: 12,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'normal'
    });

    const res = findMaxIngredientConsumption('TWIX', { threshold: 3.0 }, state);
    assert.ok(res.success && res.feasible && res.status === 'FEASIBLE');
    assert.strictEqual(res.unit, 'g');
    assert.ok(res.maxQuantity > 100, `Expected > 100g Twix, got ${res.maxQuantity}`);
    assert.ok(res.totalError <= 3.0, `Expected error <= 3.0%, got ${res.totalError}`);
    assert.ok(Math.abs(res.equivalentServings - (res.maxQuantity / 50)) < 1e-6);
    assert.ok(res.rawMaxQuantity >= res.maxQuantity - 0.1);
    assert.ok(res.optimizedResult && Array.isArray(res.optimizedResult.items));
    assert.ok(res.limitingConstraints.length > 0);
    assert.ok(Array.isArray(res.perNutrientBreakdown) && res.perNutrientBreakdown.length === 7, 'Must include all 7 dimensions in breakdown');
    assert.ok(res.stageCertification && res.stageCertification.stageA && res.stageCertification.stageB);
    // Verify the reported max passes safety self-check via unified findMaxIngredientConsumption
    const verify = findMaxIngredientConsumption('TWIX', { threshold: 3.0, checkQuantity: res.maxQuantity }, state);
    assert.ok(verify.success && verify.compatible && verify.requestedCheck.compatible);
    logPass('MC-1', `Twix feasible max (${res.maxQuantity} g, err=${res.totalError.toFixed(2)}%)`);
  } catch (e) {
    logFail('MC-1', 'Feasible continuous ingredient', e.message);
  }

  // [MC-2] Restrictive error threshold yields strictly smaller or equal max, and does NOT mutate persisted state.maxTotalError
  try {
    resetTestState();
    state.maxTotalError = 4.5;
    StateStorage.save();

    state.ingredients.push({
      id: 'TWIX',
      name: 'Twix',
      servingSize: 50,
      unit: 'g',
      calories: 250,
      protein: 2,
      carbs: 33,
      fat: 12,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'normal'
    });

    const resTight = findMaxIngredientConsumption('TWIX', { threshold: 1.0 }, state);
    const resLoose = findMaxIngredientConsumption('TWIX', { threshold: 6.0 }, state);

    assert.ok(resTight.success && resTight.feasible && resTight.totalError <= 1.0);
    assert.ok(resLoose.success && resLoose.feasible && resLoose.totalError <= 6.0);
    assert.ok(resTight.maxQuantity < resLoose.maxQuantity,
      `Tight max (${resTight.maxQuantity}) should be < loose max (${resLoose.maxQuantity})`);
    // Verify global persisted threshold was NOT modified
    assert.strictEqual(state.maxTotalError, 4.5);
    Persistence.load();
    assert.strictEqual(state.maxTotalError, 4.5);
    logPass('MC-2', 'Restrictive threshold reduces max without mutating persisted maxTotalError');
  } catch (e) {
    logFail('MC-2', 'Restrictive threshold & threshold isolation', e.message);
  }

  // [MC-3] Non-monotonic diet: q=0 violates threshold, but q > 0 achieves 0% error!
  try {
    resetTestState();
    state.targets = { calories: 593, protein: 30, carbs: 50, fat: 20 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 3 };
    state.ingredients = [
      { id: 'CHCK', name: 'Chicken', servingSize: 100, unit: 'g', calories: 100, protein: 28, carbs: 0, fat: 0, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' },
      { id: 'TWIX', name: 'Twix', servingSize: 50, unit: 'g', calories: 250, protein: 2, carbs: 25, fat: 10, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' }
    ];

    // Verify q=0 is infeasible (error > 100% because Chicken has 0 carbs/fat)
    const zeroOutcome = solveModel({
      ...state,
      ingredients: [state.ingredients[0]]
    }, { validate: false });
    assert.ok(calculateTotalError(zeroOutcome.result) > 50, 'Baseline at q=0 must exceed threshold');

    // Global MILP optimization MUST still find max Twix ~101 g instead of failing at q=0
    const res = findMaxIngredientConsumption('TWIX', { threshold: 3.0 }, state);
    assert.ok(res.success && res.feasible && res.status === 'FEASIBLE', `Should find feasible optimum despite q=0 exceeding threshold (got ${res.status})`);
    assert.ok(res.maxQuantity >= 100, `Expected >= 100 g Twix, got ${res.maxQuantity}`);
    assert.ok(res.totalError <= 3.0);
    logPass('MC-3', `Non-monotonic optimization succeeded when q=0 infeasible (found ${res.maxQuantity} g)`);
  } catch (e) {
    logFail('MC-3', 'Non-monotonic error curve', e.message);
  }

  // [MC-4] Extreme preference weights: theoretical max stays high (~197.7 g), while
  // production-consistent maxQuantity honestly reflects production Solve accepting worse error.
  try {
    resetTestState();
    clearMscPredictionCache();
    state.weights.preference = 25.0; // extreme preference bias
    state.ingredients.forEach(ing => { ing.preference = 'not_preferred'; });
    state.ingredients.push({
      id: 'TWIX',
      name: 'Twix',
      servingSize: 50,
      unit: 'g',
      calories: 250,
      protein: 2,
      carbs: 33,
      fat: 12,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'normal',
      preference: 'not_preferred'
    });

    const res = findMaxIngredientConsumption('TWIX', { threshold: 3.0 }, state);
    assert.ok(res.success, 'Must succeed cleanly');
    assert.ok(res.theoreticalMaxQuantity > 150, `Theoretical min-error max must ignore preference bias (got ${res.theoreticalMaxQuantity})`);
    assert.ok(res.theoreticalMinError <= 3.0 + 1e-6);
    // Actual production Solve with preference=25 accepts huge nutritional error (> 90%) at 197.7 g
    const atTheo = evaluateProposedConsumption('TWIX', res.theoreticalMaxQuantity, { threshold: 3.0 }, state);
    assert.ok(atTheo.feasible && atTheo.projectedError > 50, `Expected high production error under preference=25, got ${atTheo.projectedError}`);
    // Production-consistent maxQuantity MUST NOT falsely claim 197.7 g passes
    assert.ok(res.maxQuantity === null || res.maxQuantity < res.theoreticalMaxQuantity - 10,
      `Production maxQuantity (${res.maxQuantity}) must be well below theoretical (${res.theoreticalMaxQuantity}) under preference=25`);
    assert.strictEqual(res.boundaryCertification, BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE,
      'Continuous grid miss when theoretical bound exists must be certified SEARCH_INCOMPLETE, not INFEASIBLE');
    logPass('MC-4', `Extreme preference (25): theoreticalMax=${res.theoreticalMaxQuantity} g (${res.theoreticalMinError.toFixed(2)}%) vs production Solve at theoretical=${atTheo.projectedError.toFixed(2)}% (cert=${res.boundaryCertification})`);
  } catch (e) {
    logFail('MC-4', 'Preference weight divergence', e.message);
  }

  // [MC-5] Boundary rounding safeguard: never rounds upward into infeasibility
  try {
    resetTestState();
    state.ingredients.push({
      id: 'BARX',
      name: 'Precision Bar',
      servingSize: 33,
      unit: 'g',
      calories: 150,
      protein: 5,
      carbs: 20,
      fat: 5.5,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'normal'
    });

    const res = findMaxIngredientConsumption('BARX', { threshold: 3.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.ok(res.totalError <= 3.0, `Displayed quantity ${res.maxQuantity} g has error ${res.totalError} > 3.0%`);
    // Even +0.2 g above the reported max should either exceed 3.0% or hit a bound
    const overQty = Math.round((res.maxQuantity + 0.2) * 10) / 10;
    const overProbe = findMaxIngredientConsumption('BARX', { threshold: 3.0, checkQuantity: overQty }, state);
    if (res.maxQuantity < 33 * 15 - 0.5) {
      assert.ok(!overProbe.compatible, `Expected ${overQty} g to exceed threshold, got err=${overProbe.requestedCheck?.totalError}`);
    }
    logPass('MC-5', `Boundary rounding verified strictly feasible (${res.maxQuantity} g, err=${res.totalError.toFixed(4)}%)`);
  } catch (e) {
    logFail('MC-5', 'Boundary rounding validation', e.message);
  }

  // [MC-6] Discrete ingredient max consumption returns integer servings & physical equivalent
  try {
    resetTestState();
    state.ingredients.push({
      id: 'EGG1',
      name: 'Eggs',
      servingSize: 50,
      unit: 'g',
      calories: 72,
      protein: 6.3,
      carbs: 0.4,
      fat: 4.8,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'discrete',
      availability: 'normal'
    });

    const res = findMaxIngredientConsumption('EGG1', { threshold: 3.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.strictEqual(res.measurementMode, 'discrete');
    assert.strictEqual(res.unit, 'servings');
    assert.ok(Number.isInteger(res.maxQuantity), `Discrete maxQuantity must be integer servings, got ${res.maxQuantity}`);
    assert.strictEqual(res.physicalQuantity, res.maxQuantity * 50);
    assert.strictEqual(res.physicalUnit, 'g');
    assert.ok(res.totalError <= 3.0);
    logPass('MC-6', `Discrete max (${res.maxQuantity} servings = ${res.physicalQuantity} g)`);
  } catch (e) {
    logFail('MC-6', 'Discrete ingredient maximization', e.message);
  }

  // [MC-7] Respecting inventory/availability bounds & optional user quantity constraint
  try {
    resetTestState();
    state.ingredients.push({
      id: 'LIM1',
      name: 'Limited Treat',
      servingSize: 40,
      unit: 'g',
      calories: 180,
      protein: 2,
      carbs: 25,
      fat: 8,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'limited' // cap = 2.0 servings = 80 g
    });
    state.ingredients.push({
      id: 'OUT1',
      name: 'Out of Stock Treat',
      servingSize: 40,
      unit: 'g',
      calories: 180,
      protein: 2,
      carbs: 25,
      fat: 8,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'out' // cap = 0 g
    });

    const resLim = findMaxIngredientConsumption('LIM1', { threshold: 10.0, respectBounds: true }, state);
    assert.ok(resLim.success && resLim.feasible);
    assert.ok(resLim.maxQuantity <= 80 + 1e-6, `Limited availability must cap at 80g, got ${resLim.maxQuantity}`);

    const resLimUser = findMaxIngredientConsumption('LIM1', { threshold: 10.0, maxQuantity: 50, respectBounds: true }, state);
    assert.ok(resLimUser.success && resLimUser.feasible);
    assert.ok(resLimUser.maxQuantity <= 50 + 1e-6, `User cap must cap at 50g, got ${resLimUser.maxQuantity}`);

    const resOut = findMaxIngredientConsumption('OUT1', { threshold: 10.0, respectBounds: true }, state);
    assert.ok(resOut.success && resOut.feasible);
    assert.strictEqual(resOut.maxQuantity, 0, 'Out-of-stock item with respectBounds=true must yield 0');

    const resOutHypo = findMaxIngredientConsumption('OUT1', { threshold: 10.0, respectBounds: false }, state);
    assert.ok(resOutHypo.success && resOutHypo.feasible && resOutHypo.maxQuantity > 0, 'With respectBounds=false, hypothetical quantity > 0');
    logPass('MC-7', 'Availability bounds (limited/out) & optional quantity limit respected');
  } catch (e) {
    logFail('MC-7', 'Inventory & optional bounds', e.message);
  }

  // [MC-8] Infeasible error threshold vs Structural infeasibility vs Solver failure (unbounded)
  try {
    resetTestState();
    // 8a. Error-threshold infeasibility (0.01% impossible with default discrete/coarse bounds or huge custom food)
    state.customFoods = [{
      id: 'cf_over',
      name: 'Overload',
      amount: 1,
      unit: 'meal',
      calories: 5000,
      protein: 50,
      carbs: 100,
      fat: 50,
      confidence: { calories: 'known', protein: 'known', carbs: 'known', fat: 'known' },
      ranges: { calories: null, protein: null, carbs: null, fat: null }
    }];
    const resErrInf = findMaxIngredientConsumption(state.ingredients[0].id, { threshold: 3.0 }, state);
    assert.ok(resErrInf.success && !resErrInf.feasible && resErrInf.status === 'INFEASIBLE');
    assert.ok(Number.isFinite(resErrInf.totalError) && resErrInf.totalError > 3.0);

    // 8b. Structural infeasibility (minIngredients > available ingredients)
    resetTestState();
    state.mealConstraints = { minIngredients: 5, maxIngredients: 6 };
    const resStructInf = findMaxIngredientConsumption(state.ingredients[0].id, { threshold: 50.0 }, state);
    assert.ok(resStructInf.success && !resStructInf.feasible && resStructInf.status === 'INFEASIBLE');
    assert.strictEqual(resStructInf.totalError, Infinity);

    // 8c. Solver failure / unbounded (0-macro ingredient with respectBounds=false and no maxQuantity)
    resetTestState();
    state.ingredients.push({
      id: 'ZERO',
      name: 'Water',
      servingSize: 100,
      unit: 'mL',
      calories: 0,
      protein: 0,
      carbs: 0,
      fat: 0,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'normal'
    });
    const resUnbounded = findMaxIngredientConsumption('ZERO', { threshold: 50.0, respectBounds: false }, state);
    assert.ok(resUnbounded.success && !resUnbounded.feasible && resUnbounded.status === 'SOLVER_FAILURE');
    assert.strictEqual(resUnbounded.solverStatus, 'unbounded');
    logPass('MC-8', 'Distinguished error-threshold infeasibility, structural infeasibility, and solver failure');
  } catch (e) {
    logFail('MC-8', 'Infeasibility vs solver failure distinction', e.message);
  }

  // [MC-9] Estimated/ranged nutrition uses existing representations without inventing probabilities
  try {
    resetTestState();
    state.ingredients.push({
      id: 'EST1',
      name: 'Estimated Pastry',
      servingSize: 60,
      unit: 'g',
      calories: 250,
      protein: 4,
      carbs: 30,
      fat: 12,
      confidence: { calories: 'estimated', protein: 'known', carbs: 'estimated', fat: 'known' },
      ranges: { calories: { min: 220, max: 280 }, carbs: { min: 26, max: 34 } },
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'normal'
    });

    const res = findMaxIngredientConsumption('EST1', { threshold: 5.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.strictEqual(res.hasEstimates, true);
    assert.strictEqual(res.estimatedNutrients.length, 2);
    assert.deepStrictEqual(res.estimatedNutrients[0].range, { min: 220, max: 280 });
    logPass('MC-9', 'Estimated/range nutrition propagated without invented confidence percentages');
  } catch (e) {
    logFail('MC-9', 'Uncertainty handling', e.message);
  }

  // [MC-10] UI DOM & threshold non-persistence + monochrome CSS check
  try {
    resetTestState();
    state.maxTotalError = 4.2;
    state.ingredients.push({
      id: 'TWIX',
      name: 'Twix',
      servingSize: 50,
      unit: 'g',
      calories: 250,
      protein: 2,
      carbs: 33,
      fat: 12,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'normal'
    });

    const dom = {
      'max-consumption-id-input': makeMockEl('max-consumption-id-input'),
      'max-consumption-threshold-input': makeMockEl('max-consumption-threshold-input'),
      'max-consumption-check-input': makeMockEl('max-consumption-check-input'),
      'max-consumption-check-label': makeMockEl('max-consumption-check-label'),
      'max-consumption-check-unit-display': makeMockEl('max-consumption-check-unit-display'),
      'max-consumption-limit-input': makeMockEl('max-consumption-limit-input'),
      'max-consumption-limit-label': makeMockEl('max-consumption-limit-label'),
      'max-consumption-unit-display': makeMockEl('max-consumption-unit-display'),
      'max-consumption-respect-bounds': makeMockEl('max-consumption-respect-bounds'),
      'calc-max-consumption-btn': makeMockEl('calc-max-consumption-btn'),
      'max-consumption-preview': makeMockEl('max-consumption-preview'),
      'max-consumption-error': makeMockEl('max-consumption-error'),
      'max-consumption-result': makeMockEl('max-consumption-result')
    };
    const prevDoc = global.document;
    global.document = {
      getElementById: (id) => dom[id] || null,
      querySelector: () => null,
      querySelectorAll: () => []
    };

    UI.renderMaxConsumptionSection({ resetThreshold: true });
    assert.strictEqual(String(dom['max-consumption-threshold-input'].value), '4.2', 'Default threshold comes from state.maxTotalError');

    dom['max-consumption-id-input'].value = 'twix';
    dom['max-consumption-id-input'].dispatchEvent({ type: 'input' });
    assert.strictEqual(dom['max-consumption-unit-display'].textContent, 'g');
    assert.strictEqual(dom['max-consumption-check-unit-display'].textContent, 'g');
    assert.ok(dom['max-consumption-preview'].innerHTML.includes('Twix'));

    // Override threshold locally in UI and run max-only check
    dom['max-consumption-threshold-input'].value = '2.5';
    dom['max-consumption-threshold-input'].dispatchEvent({ type: 'input' });
    dom['calc-max-consumption-btn'].click();

    assert.strictEqual(state.maxTotalError, 4.2, 'Feature-specific override MUST NOT mutate persisted state.maxTotalError');
    assert.ok(dom['max-consumption-result'].className.includes('mc-outcome-feasible'));
    assert.ok(!dom['max-consumption-result'].className.includes('result-yes'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Twix'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('2.50%'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('FEASIBLE'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Seven-Dimension Nutritional Breakdown'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Dietary Fiber'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Sodium'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Potassium'));

    // Check unsafe target amount in UI alongside max safe amount
    dom['max-consumption-check-input'].value = '500';
    dom['calc-max-consumption-btn'].click();
    assert.ok(dom['max-consumption-result'].className.includes('mc-outcome-infeasible'));
    assert.ok(!dom['max-consumption-result'].className.includes('result-no'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('EXCEEDS LIMIT'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Maximum feasible quantity'));

    // Check safe target amount in UI
    dom['max-consumption-check-input'].value = '50';
    dom['calc-max-consumption-btn'].click();
    assert.ok(dom['max-consumption-result'].className.includes('mc-outcome-feasible'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('WITHIN LIMITS'));

    global.document = prevDoc;

    // Verify strictly monochrome CSS (no red/green status tokens or legacy classes)
    const css = fs.readFileSync(path.resolve(__dirname, '../styles/components/max-consumption.css'), 'utf8');
    assert.ok(!css.includes('#3b82f6') && !css.includes('59, 130, 246'), 'CSS must be strictly monochrome');
    for (const forbidden of [
      '--status-success', '--status-success-bg', '--status-success-border',
      '--status-error', '--status-error-bg', '--status-error-border',
      'result-yes', 'result-no', 'value-yes', 'value-no', 'badge-yes', 'badge-no'
    ]) {
      assert.ok(!css.includes(forbidden), `max-consumption.css must not contain forbidden token/selector: ${forbidden}`);
    }
    const mscSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/maxConsumptionSection.js'), 'utf8');
    for (const forbidden of ['result-yes', 'result-no', 'value-yes', 'value-no', 'badge-yes', 'badge-no', '--status-success', '--status-error']) {
      assert.ok(!mscSrc.includes(forbidden), `maxConsumptionSection.js must not contain forbidden class/token: ${forbidden}`);
    }
    const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    assert.ok(!html.includes('safety-checker-section'), 'Legacy safety-checker-section must be removed from index.html');

    logPass('MC-10', 'UI auto unit derivation, 7D breakdown, check amount + max, threshold isolation, and monochrome CSS');
  } catch (e) {
    logFail('MC-10', 'UI DOM & CSS verification', e.message);
  }

  // [MC-11] Consolidated Requested-Quantity Safety Checks (YES / NO, Baseline Invariance, Threshold Persistence)
  try {
    resetTestState();
    const chickenId = state.ingredients.find(i => i.name === 'Chicken')?.id;
    const baseOutcome = solveModel(state, { validate: false });
    assert.ok(baseOutcome.feasible);
    const baselineError = calculateTotalError(baseOutcome.result);

    // Safe quantity -> YES
    const safeCheck = findMaxIngredientConsumption(chickenId, { threshold: 50, checkQuantity: 200 }, state);
    assert.ok(safeCheck.success && safeCheck.compatible && safeCheck.requestedCheck.compatible);
    assert.ok(safeCheck.requestedCheck.totalError <= 50 + 1e-7);

    // Unsafe large quantity -> NO, still reports maxQuantity (Stage A/B min-error max)
    // and requestedCheck uses the ACTUAL production solveModel() pipeline.
    const tightThresh = baselineError + 2;
    const unsafeCheck = findMaxIngredientConsumption(chickenId, { threshold: tightThresh, checkQuantity: 1000 }, state);
    assert.ok(unsafeCheck.success && !unsafeCheck.compatible && !unsafeCheck.requestedCheck.compatible);
    assert.strictEqual(unsafeCheck.requestedCheck.usedProductionSolver, true);
    assert.ok(unsafeCheck.maxQuantity !== null && unsafeCheck.maxQuantity < 1000);
    if (unsafeCheck.maxQuantity > 0) {
      const verifyMax = findMaxIngredientConsumption(chickenId, { threshold: tightThresh, checkQuantity: unsafeCheck.maxQuantity }, state);
      assert.strictEqual(verifyMax.requestedCheck.usedProductionSolver, true);
      // Verify exact agreement with a direct production solveModel() at unsafeCheck.maxQuantity
      const cloned = JSON.parse(JSON.stringify(state));
      cloned.actuals = { [chickenId]: { actualQuantity: unsafeCheck.maxQuantity, unit: 'g', isActual: true } };
      const prodOutcome = solveModel(cloned, { validate: false });
      assert.ok(prodOutcome.feasible);
      const prodErr = calculateTotalError(prodOutcome.result);
      assert.ok(Math.abs(verifyMax.requestedCheck.totalError - prodErr) < 1e-6,
        `requestedCheck error (${verifyMax.requestedCheck.totalError}) must match production Solve (${prodErr})`);
      // Under weighted objectives, production solve error at Stage B's unweighted max
      // agrees with compatible flag strictly against tightThresh.
      assert.strictEqual(verifyMax.compatible, prodErr <= tightThresh + 1e-7);
    }

    // Baseline solver unchanged after safety evaluation
    const afterOutcome = solveModel(state, { validate: false });
    assert.ok(Math.abs(calculateTotalError(afterOutcome.result) - baselineError) < 1e-6);

    // DEFAULT_MAX_TOTAL_ERROR & Persistence roundtrip
    assert.strictEqual(DEFAULT_MAX_TOTAL_ERROR, 3.0);
    state.maxTotalError = 1.4;
    StateStorage.save();
    state.maxTotalError = DEFAULT_MAX_TOTAL_ERROR;
    Persistence.load();
    assert.strictEqual(state.maxTotalError, 1.4);

    logPass('MC-11', 'Consolidated requested-quantity YES/NO safety, max verification, baseline invariance & threshold persistence');
  } catch (e) {
    logFail('MC-11', 'Consolidated safety checks', e.message);
  }

  // [MC-12] Comprehensive Input, Threshold & Unit Compatibility Validation (absorbed from Safety Checker)
  try {
    resetTestState();
    const chickenId = state.ingredients.find(i => i.name === 'Chicken')?.id; // continuous g
    const milkId = state.ingredients.find(i => i.name === 'Whole Milk')?.id; // continuous mL
    state.ingredients.push({
      id: 'EGGD',
      name: 'Egg Whole Only',
      servingSize: 50,
      unit: 'g',
      calories: 72,
      protein: 6.3,
      carbs: 0.4,
      fat: 4.8,
      minServings: 0,
      maxServings: 4,
      quantityMode: 'discrete',
      allowFractionalServings: false,
      availability: 'normal'
    });

    // Threshold validation edge cases
    assert.ok(!validateThreshold(-1).valid);
    assert.ok(!validateThreshold(null).valid);
    assert.ok(!validateThreshold('abc').valid);
    assert.ok(!validateThreshold(Infinity).valid);
    assert.ok(validateThreshold(0).valid);
    assert.ok(validateThreshold(0.5).valid);

    // Invalid IDs & quantities
    assert.strictEqual(findMaxIngredientConsumption('', { checkQuantity: 100 }, state).success, false);
    assert.strictEqual(findMaxIngredientConsumption('ZZZZ', { checkQuantity: 100 }, state).success, false);
    assert.strictEqual(findMaxIngredientConsumption(chickenId, { checkQuantity: 0 }, state).success, false);
    assert.strictEqual(findMaxIngredientConsumption(chickenId, { checkQuantity: -50 }, state).success, false);
    assert.strictEqual(findMaxIngredientConsumption(chickenId, { checkQuantity: 'abc' }, state).success, false);

    // Unit mismatches strictly rejected
    assert.strictEqual(validateMaxConsumptionInputs(chickenId, { checkQuantity: 100, unit: 'mL' }, state).valid, false);
    assert.strictEqual(validateMaxConsumptionInputs(milkId, { checkQuantity: 200, unit: 'g' }, state).valid, false);
    assert.strictEqual(validateMaxConsumptionInputs('EGGD', { checkQuantity: 100, unit: 'g' }, state).valid, false);
    assert.strictEqual(validateMaxConsumptionInputs('EGGD', { checkQuantity: 1.5, unit: 'servings' }, state).valid, false);

    // Valid matching units succeed
    assert.strictEqual(validateMaxConsumptionInputs(chickenId, { checkQuantity: 100, unit: 'g' }, state).valid, true);
    assert.strictEqual(validateMaxConsumptionInputs(milkId, { checkQuantity: 200, unit: 'mL' }, state).valid, true);
    assert.strictEqual(validateMaxConsumptionInputs('EGGD', { checkQuantity: 2, unit: 'servings' }, state).valid, true);

    logPass('MC-12', 'Strict unit compatibility, threshold edge cases, and invalid input/discrete checks');
  } catch (e) {
    logFail('MC-12', 'Input & unit compatibility validation', e.message);
  }

  // [MC-13] Bound Violations & Non-Monotonic Requested-Quantity Safety Checks
  try {
    resetTestState();
    state.ingredients.push({
      id: 'LIMC',
      name: 'Limited Treat',
      servingSize: 40,
      unit: 'g',
      calories: 180,
      protein: 2,
      carbs: 25,
      fat: 8,
      minServings: 0,
      maxServings: 5,
      quantityMode: 'continuous',
      availability: 'limited' // max 2 servings = 80 g
    });

    // Checking 120 g exceeds availability cap (80 g) even with high threshold -> must report UNSAFE
    const overBound = findMaxIngredientConsumption('LIMC', { threshold: 25, checkQuantity: 120, respectBounds: true }, state);
    assert.ok(overBound.success && !overBound.compatible);
    assert.strictEqual(overBound.requestedCheck.status, 'EXCEEDS_BOUNDS');
    assert.strictEqual(overBound.requestedCheck.withinBounds, false);
    assert.ok(overBound.requestedCheck.boundViolations.length > 0);
    assert.ok(overBound.maxQuantity <= 80 + 1e-6);

    // Checking 120 g with respectBounds: false succeeds
    const ignoreBound = findMaxIngredientConsumption('LIMC', { threshold: 25, checkQuantity: 120, respectBounds: false }, state);
    assert.ok(ignoreBound.success && ignoreBound.compatible && ignoreBound.requestedCheck.compatible);

    // Non-monotonic curve: checking 10 g of Twix fails threshold, while checking 102 g succeeds
    resetTestState();
    state.targets = { calories: 593, protein: 30, carbs: 50, fat: 20 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 3 };
    state.ingredients = [
      { id: 'CHCK', name: 'Chicken', servingSize: 100, unit: 'g', calories: 100, protein: 28, carbs: 0, fat: 0, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' },
      { id: 'TWIX', name: 'Twix', servingSize: 50, unit: 'g', calories: 250, protein: 2, carbs: 25, fat: 10, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' }
    ];
    const tooLittle = findMaxIngredientConsumption('TWIX', { threshold: 3.0, checkQuantity: 10 }, state);
    assert.ok(tooLittle.success && !tooLittle.compatible && tooLittle.feasible && tooLittle.maxQuantity >= 100);
    const rightAmount = findMaxIngredientConsumption('TWIX', { threshold: 3.0, checkQuantity: 100 }, state);
    assert.ok(rightAmount.success && rightAmount.compatible && rightAmount.requestedCheck.compatible);

    logPass('MC-13', 'Inventory bound violations & non-monotonic requested-quantity safety verified');
  } catch (e) {
    logFail('MC-13', 'Bound & non-monotonic safety validation', e.message);
  }

  // [MC-14] Seven-dimension aggregate error & directional min/max semantics
  try {
    const mockDeviations = {
      calories: { state: 'evaluable', mode: 'exact', configured: true, actual: 2040, target: 2000, signedDifference: 40, percentage: 2.0 },
      protein: { state: 'evaluable', mode: 'exact', configured: true, actual: 147, target: 150, signedDifference: -3, percentage: -2.0 },
      carbs: { state: 'evaluable', mode: 'exact', configured: true, actual: 200, target: 200, signedDifference: 0, percentage: 0 },
      fat: { state: 'evaluable', mode: 'exact', configured: true, actual: 60, target: 60, signedDifference: 0, percentage: 0 },
      // Directional bounds SATISFIED -> must contribute 0% (no penalty!)
      fiber: { state: 'evaluable', mode: 'min', configured: true, actual: 35, target: 25, signedDifference: 10, percentage: 0 },
      sodium: { state: 'evaluable', mode: 'max', configured: true, actual: 1800, target: 2300, signedDifference: -500, percentage: 0 },
      potassium: { state: 'evaluable', mode: 'min', configured: true, actual: 4000, target: 3400, signedDifference: 600, percentage: 0 }
    };
    const satDetails = calculateTotalErrorDetails(mockDeviations);
    assert.ok(Math.abs(satDetails.totalError - 4.0) < 1e-9, `Satisfied directional bounds must add 0%, got ${satDetails.totalError}`);
    assert.strictEqual(satDetails.evaluatedNutrients.length, 7);
    assert.strictEqual(satDetails.perNutrient.fiber.errorContribution, 0);
    assert.strictEqual(satDetails.perNutrient.sodium.errorContribution, 0);
    assert.strictEqual(satDetails.perNutrient.potassium.errorContribution, 0);
    const satContribs = getNutrientContributors(mockDeviations).map(c => c.nutrient);
    assert.ok(!satContribs.includes('fiber') && !satContribs.includes('sodium') && !satContribs.includes('potassium'),
      'Satisfied directional bounds must never be reported as contributors');

    // Directional bounds VIOLATED -> must contribute exact unfavorable percentage deviations
    const violDeviations = {
      ...mockDeviations,
      fiber: { state: 'evaluable', mode: 'min', configured: true, actual: 20, target: 25, signedDifference: -5, percentage: 20 },
      sodium: { state: 'evaluable', mode: 'max', configured: true, actual: 2760, target: 2300, signedDifference: 460, percentage: 20 },
      potassium: { state: 'evaluable', mode: 'min', configured: true, actual: 3060, target: 3400, signedDifference: -340, percentage: 10 }
    };
    const violDetails = calculateTotalErrorDetails(violDeviations);
    assert.ok(Math.abs(violDetails.totalError - 54.0) < 1e-9, `Expected 2+2+20+20+10 = 54%, got ${violDetails.totalError}`);
    assert.strictEqual(violDetails.perNutrient.fiber.direction, 'below_min');
    assert.strictEqual(violDetails.perNutrient.sodium.direction, 'above_max');
    assert.strictEqual(violDetails.perNutrient.potassium.direction, 'below_min');

    // Contributors sorted descending by actual errorContribution
    const sortedContribs = getNutrientContributors(violDeviations);
    assert.ok(sortedContribs[0].errorContribution >= sortedContribs[1].errorContribution);
    assert.ok(sortedContribs[sortedContribs.length - 1].errorContribution <= 2.0 + 1e-9);
    const formatted = formatNutrientContributors(violDeviations);
    assert.ok(formatted.some(s => s.includes('Fiber') && s.includes('below min')));
    assert.ok(formatted.some(s => s.includes('Sodium') && s.includes('above max')));
    assert.ok(formatted.some(s => s.includes('Potassium') && s.includes('below min')));
    logPass('MC-14', '7D aggregate error, directional min/max semantics & contributor sorting verified');
  } catch (e) {
    logFail('MC-14', '7D error accounting & directional semantics', e.message);
  }

  // [MC-15] Zero targets, missing/unknown nutrients, and precision checks
  try {
    // Zero max target satisfied at 0
    const zMaxOk = computeNutrientErrorTerm('sodium', { state: 'evaluable', mode: 'max', configured: true, actual: 0, target: 0, signedDifference: 0 });
    assert.strictEqual(zMaxOk.errorContribution, 0);
    assert.strictEqual(zMaxOk.zeroTargetViolation, false);
    assert.strictEqual(zMaxOk.met, true);

    // Zero max target violated at > 0 -> no divide-by-zero, flagged explicitly
    const zMaxBad = computeNutrientErrorTerm('sodium', { state: 'evaluable', mode: 'max', configured: true, actual: 50, target: 0, signedDifference: 50 });
    assert.strictEqual(zMaxBad.zeroTargetViolation, true);
    assert.strictEqual(zMaxBad.percentage, null);
    assert.strictEqual(zMaxBad.errorContribution, Infinity);

    // Zero min target satisfied at 0 and > 0
    const zMinOk = computeNutrientErrorTerm('fiber', { state: 'evaluable', mode: 'min', configured: true, actual: 5, target: 0, signedDifference: 5 });
    assert.strictEqual(zMinOk.errorContribution, 0);
    assert.strictEqual(zMinOk.met, true);

    // Missing / unevaluable nutrient MUST stay unknown (never 0)
    const unkDetails = calculateTotalErrorDetails({
      calories: { state: 'evaluable', mode: 'exact', configured: true, actual: 2000, target: 2000, signedDifference: 0, percentage: 0 },
      sodium: { state: 'unevaluable', mode: 'max', configured: true, actual: 100, target: 2300, isPartial: true, reason: 'incomplete_intake' }
    });
    assert.strictEqual(unkDetails.hasUnknown, true);
    assert.strictEqual(unkDetails.unknownNutrients.length, 1);
    assert.strictEqual(unkDetails.unknownNutrients[0].nutrient, 'sodium');
    assert.strictEqual(unkDetails.perNutrient.sodium.errorContribution, null);
    assert.strictEqual(unkDetails.perNutrient.sodium.state, 'unknown');
    logPass('MC-15', 'Zero-target guards & explicit unknown nutrient handling (no zero imputation)');
  } catch (e) {
    logFail('MC-15', 'Zero targets & missing nutrient handling', e.message);
  }

  // [MC-16] Max consumption constrained by Sodium (max boundary)
  try {
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 66.6667, sodium: 2000 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'BASE', name: 'Balanced Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 3, sodium: 100, potassium: 400, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      // Salty snack matches macro ratio PERFECTLY (0% macro error!) but has 500 mg sodium per 100 g
      { id: 'SALT', name: 'Salty Perfect Macro', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 3, sodium: 500, potassium: 400, minServings: 0, maxServings: 10, quantityMode: 'continuous', availability: 'normal' }
    ];
    // Total 10 servings needed for macros. Let s = SALT servings, 10 - s = BASE servings.
    // Sodium = 500*s + 100*(10-s) = 1000 + 400*s <= 2000 * 1.05 = 2100 => s <= 2.75 servings = 275 g!
    const res = findMaxIngredientConsumption('SALT', { threshold: 5.0 }, state);
    assert.ok(res.success && res.feasible, `Expected feasible sodium-constrained solve, got ${res.status}`);
    assert.ok(res.maxQuantity >= 270 && res.maxQuantity <= 275.1, `Expected ~275g SALT limited by sodium, got ${res.maxQuantity}`);
    assert.strictEqual(res.limitingReason, 'NUTRITIONAL_ERROR');
    assert.ok(res.contributors.some(c => c.nutrient === 'sodium'), 'Sodium must be identified as an error contributor');
    assert.ok(res.limitingConstraints.some(l => l.includes('Sodium')), `Limiting constraints must mention Sodium, got ${JSON.stringify(res.limitingConstraints)}`);
    // Check that 300 g exceeds threshold via sodium
    const over = findMaxIngredientConsumption('SALT', { threshold: 5.0, checkQuantity: 300 }, state);
    assert.ok(!over.compatible && over.requestedCheck.totalError > 5.0, `Expected 300 g SALT to violate sodium error limit, got ${over.requestedCheck.totalError}`);
    logPass('MC-16', `Sodium-constrained MSC exact limit (${res.maxQuantity} g, err=${res.totalError.toFixed(2)}%)`);
  } catch (e) {
    logFail('MC-16', 'Sodium-constrained max consumption', e.message);
  }

  // [MC-17] Max consumption constrained by Fiber (min boundary)
  try {
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 66.6667, fiber: 30 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'HIFB', name: 'High Fiber Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 5, sodium: 0, potassium: 0, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      // Zero-fiber snack with identical macro ratio: 5*(10-s) >= 30*(1 - 0.05) = 28.5 => 50 - 5s >= 28.5 => s <= 4.3 servings = 430 g
      { id: 'NOFB', name: 'Zero Fiber Food', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 0, sodium: 0, potassium: 0, minServings: 0, maxServings: 10, quantityMode: 'continuous', availability: 'normal' }
    ];
    const res = findMaxIngredientConsumption('NOFB', { threshold: 5.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.ok(res.maxQuantity >= 425 && res.maxQuantity <= 430.1, `Expected ~430g NOFB limited by fiber, got ${res.maxQuantity}`);
    assert.strictEqual(res.limitingReason, 'NUTRITIONAL_ERROR');
    assert.ok(res.contributors.some(c => c.nutrient === 'fiber'), 'Fiber must be identified as contributor');
    assert.ok(res.limitingConstraints.some(l => l.includes('Fiber')), `Limiting constraints must mention Fiber, got ${JSON.stringify(res.limitingConstraints)}`);
    // Baseline at q=0 has 50g fiber (> 30g min) -> MUST have 0% fiber error (no penalty for exceeding min!)
    assert.strictEqual(res.perNutrientBreakdown.find(r => r.nutrient === 'fiber').baselineErrorContribution, 0,
      'Excess fiber at q=0 must have 0% error contribution');
    assert.ok(res.errorBeforeConsumption < 1e-3, `Baseline total error should be ~0%, got ${res.errorBeforeConsumption}`);
    logPass('MC-17', `Fiber-constrained MSC exact limit (${res.maxQuantity} g, baseline fiber excess 0% error)`);
  } catch (e) {
    logFail('MC-17', 'Fiber-constrained max consumption', e.message);
  }

  // [MC-18] Max consumption constrained by Potassium (min boundary)
  try {
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 66.6667, potassium: 3000 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'HIK1', name: 'High K Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 0, sodium: 0, potassium: 400, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      // 0 mg K with identical macro ratio: 400*(10-s) >= 3000*(1 - 0.10) = 2700 => s <= 3.25 servings = 325 g
      { id: 'LOK1', name: 'Zero K Food', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 0, sodium: 0, potassium: 0, minServings: 0, maxServings: 10, quantityMode: 'continuous', availability: 'normal' }
    ];
    const res = findMaxIngredientConsumption('LOK1', { threshold: 10.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.ok(res.maxQuantity >= 320 && res.maxQuantity <= 325.1, `Expected ~325g LOK1 limited by potassium, got ${res.maxQuantity}`);
    assert.ok(res.contributors.some(c => c.nutrient === 'potassium'));
    assert.ok(res.limitingConstraints.some(l => l.includes('Potassium')));
    logPass('MC-18', `Potassium-constrained MSC exact limit (${res.maxQuantity} g)`);
  } catch (e) {
    logFail('MC-18', 'Potassium-constrained max consumption', e.message);
  }

  // [MC-19] Simultaneous 7-dimension constraints & Stage B cannot compromise Stage A max
  try {
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 66.6667, fiber: 25, sodium: 2000, potassium: 3000 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'BAL1', name: 'Complete Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 3, sodium: 100, potassium: 350, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      { id: 'MIX1', name: 'Salty Low-Fiber Treat', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 0, sodium: 400, potassium: 0, minServings: 0, maxServings: 10, quantityMode: 'continuous', availability: 'normal' }
    ];
    // At s=0: fiber=30>=25 (0%), Na=1000<=2000 (0%), K=3500>=3000 (0%) -> error = 0%
    // Increasing s worsens Na, fiber, and K simultaneously!
    const res = findMaxIngredientConsumption('MIX1', { threshold: 10.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.ok(res.maxQuantity > 0 && res.maxQuantity < 350);
    assert.ok(res.totalError <= 10.0 + 1e-6);
    assert.strictEqual(res.errorDetails.evaluatedNutrients.length, 7);
    assert.ok(res.errorBeforeConsumption < 0.01, `Baseline error should be 0%, got ${res.errorBeforeConsumption}`);
    assert.ok(res.errorAfterConsumption > res.errorBeforeConsumption, 'More MIX1 worsens total error');
    assert.strictEqual(res.maxProducesMinError, false, 'Must NOT falsely claim max consumption produces minimum error');
    assert.ok(res.recommendedError < 0.01, `Recommended (min-error) quantity should achieve ~0% error, got ${res.recommendedError}`);
    assert.ok(res.recommendedQuantity < res.maxQuantity, 'Recommended quantity must be strictly below maxQuantity when eating less lowers error');
    // Verify Stage B strictly preserved Stage A maximum
    assert.ok(Math.abs(res.maxQuantity - res.rawMaxQuantity) <= 0.11, `Stage B must preserve Stage A max (${res.rawMaxQuantity} vs ${res.maxQuantity})`);
    logPass('MC-19', `7D simultaneous constraints: max=${res.maxQuantity} g (err=${res.totalError.toFixed(2)}%) vs recommended=${res.recommendedQuantity} g (err=0%)`);
  } catch (e) {
    logFail('MC-19', '7D simultaneous constraints & Stage A preservation', e.message);
  }

  // [MC-20] More consumption IMPROVES total 7D error & Stage B minimizes error at fixed max
  try {
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 66.6667, fiber: 25, sodium: 2300, potassium: 3000 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      // Low fiber, low K base -> error at q=0 is large!
      { id: 'LOWB', name: 'Low Micro Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 1, sodium: 100, potassium: 150, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      // High fiber, high K supplement -> eating MORE reduces 7D error to 0%!
      { id: 'SUP1', name: 'Fiber K Booster', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, fiber: 5, sodium: 50, potassium: 500, minServings: 0, maxServings: 6, quantityMode: 'continuous', availability: 'normal' }
    ];
    const res = findMaxIngredientConsumption('SUP1', { threshold: 10.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.ok(res.maxQuantity >= 599.9, `Should reach full 600g cap, got ${res.maxQuantity}`);
    assert.strictEqual(res.limitingReason, 'SERVING_BOUND');
    assert.ok(res.errorBeforeConsumption > 50, `Expected high baseline error, got ${res.errorBeforeConsumption}`);
    assert.ok(res.errorAfterConsumption < 0.01, `Expected 0% error at 600g SUP1, got ${res.errorAfterConsumption}`);
    assert.ok(res.errorDelta < -50, 'Error delta must show substantial improvement');
    assert.strictEqual(res.maxProducesMinError, true);
    assert.strictEqual(res.perNutrientBreakdown.find(r => r.nutrient === 'fiber').change, 'improved');
    assert.strictEqual(res.perNutrientBreakdown.find(r => r.nutrient === 'potassium').change, 'improved');
    // Satisfied sodium must NOT be listed as a contributor or limiting
    assert.ok(!res.contributors.some(c => c.nutrient === 'sodium'));
    logPass('MC-20', `Consumption improves 7D error (${res.errorBeforeConsumption.toFixed(1)}% -> ${res.errorAfterConsumption.toFixed(2)}%)`);
  } catch (e) {
    logFail('MC-20', 'Consumption improving total error', e.message);
  }

  // [MC-21] Target ingredient missing a configured micro stays UNKNOWN (never imputed as 0)
  try {
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 66.6667, sodium: 2000 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'KNO1', name: 'Known Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, sodium: 100, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      { id: 'UNK1', name: 'Unknown Sodium Food', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6.6667, sodium: '', minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' }
    ];
    const res = findMaxIngredientConsumption('UNK1', { threshold: 5.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.ok(res.missingTargetNutrients.includes('sodium'), 'Must flag sodium as missing on target ingredient');
    assert.ok(res.unknownNutrients.some(u => u.nutrient === 'sodium'), 'Sodium must remain unknown in errorDetails');
    const naRow = res.perNutrientBreakdown.find(r => r.nutrient === 'sodium');
    assert.strictEqual(naRow.state, 'unknown');
    assert.strictEqual(naRow.change, 'unknown');
    assert.ok(res.dataNotices.some(n => n.toLowerCase().includes('sodium')));
    logPass('MC-21', 'Missing target-ingredient sodium stays explicitly unknown (never coerced to 0)');
  } catch (e) {
    logFail('MC-21', 'Unknown target ingredient nutrient honesty', e.message);
  }

  // [MC-22] Stage B min-error strictly beats Stage A arbitrary diet without lowering maxQuantity
  try {
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60, sodium: 1500 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 5 };
    state.ingredients = [
      // Identical macros, LOW sodium
      { id: 'LOWS', name: 'Low Na Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, sodium: 100, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      // Identical macros, HIGH sodium (gives Stage A slack to pick suboptimal Na <= threshold)
      { id: 'HIGS', name: 'High Na Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, sodium: 300, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      // Target ingredient capped at 2 servings (200g)
      { id: 'TGT1', name: 'Capped Target', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, sodium: 200, minServings: 0, maxServings: 2, quantityMode: 'continuous', availability: 'normal' }
    ];
    const res = findMaxIngredientConsumption('TGT1', { threshold: 10.0 }, state);
    assert.ok(res.success && res.feasible);
    assert.strictEqual(res.theoreticalMaxQuantity, 200, 'Theoretical max must preserve exact 200g cap');
    assert.ok(res.theoreticalMinError < 1e-4, `Stage B min-error must achieve 0% sodium error at 200g, got ${res.theoreticalMinError}`);
    assert.ok(res.totalError <= 10.0 + 1e-6, `Reported production max (${res.maxQuantity}g) must satisfy threshold`);
    // Determinism check: repeat solve must return identical theoretical & production maxima
    const res2 = findMaxIngredientConsumption('TGT1', { threshold: 10.0 }, state);
    assert.strictEqual(res.maxQuantity, res2.maxQuantity);
    assert.strictEqual(res.theoreticalMaxQuantity, res2.theoreticalMaxQuantity);
    assert.ok(Math.abs(res.totalError - res2.totalError) < 1e-9);
    logPass('MC-22', `Stage B theoretical=${res.theoreticalMaxQuantity}g (${res.theoreticalMinError.toFixed(2)}%) vs prod=${res.maxQuantity}g (${res.totalError.toFixed(2)}%) deterministic`);
  } catch (e) {
    logFail('MC-22', 'Stage B min-error at fixed max & determinism', e.message);
  }

  // [MC-23] Unit conversion (kg -> g) & availability cap limiting reason
  try {
    resetTestState();
    state.ingredients.push({
      id: 'CNV1',
      name: 'Convertible Food',
      servingSize: 100,
      unit: 'g',
      calories: 180,
      protein: 10,
      carbs: 20,
      fat: 6,
      minServings: 0,
      maxServings: 10,
      quantityMode: 'continuous',
      availability: 'low' // cap = 3.0 servings = 300 g
    });
    const res = findMaxIngredientConsumption('CNV1', { threshold: 5.0, maxQuantity: 0.25, unit: 'kg', respectBounds: true }, state);
    assert.ok(res.success && res.feasible);
    assert.ok(Math.abs(res.maxQuantity - 250) < 1e-5, `0.25 kg cap must convert to 250 g, got ${res.maxQuantity}`);
    assert.strictEqual(res.limitingReason, 'USER_MAX_LIMIT');

    const resAvail = findMaxIngredientConsumption('CNV1', { threshold: 20.0, respectBounds: true }, state);
    assert.ok(resAvail.success && resAvail.feasible);
    assert.ok(Math.abs(resAvail.maxQuantity - 300) < 1e-5, `Low availability must cap at 300 g, got ${resAvail.maxQuantity}`);
    assert.strictEqual(resAvail.limitingReason, 'AVAILABILITY_CAP');
    logPass('MC-23', 'Unit conversion (kg -> g), USER_MAX_LIMIT & AVAILABILITY_CAP verified');
  } catch (e) {
    logFail('MC-23', 'Unit conversion & cap limiting reason', e.message);
  }

  // [MC-24] Mandatory regression: ingredients.json 6ZCT (Dot's Pretzels) 112 g
  // Verifies exact agreement with production Solve, State A vs State B comparison,
  // and elimination of bogus "Unknown" rows in INFEASIBLE UI path.
  try {
    clearMscPredictionCache();
    const realData = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../ingredients.json'), 'utf8'));
    const snapshotBefore = JSON.stringify({
      actuals: realData.actuals || {},
      eatenItems: realData.eatenItems || {},
      customFoods: realData.customFoods || [],
      intakeHistory: realData.intakeHistory || {}
    });

    const prodBase = solveModel(JSON.parse(JSON.stringify(realData)), { validate: false });
    assert.ok(prodBase.feasible);
    const prodBaseErr = calculateTotalError(prodBase.result);

    const lockedData = JSON.parse(JSON.stringify(realData));
    lockedData.actuals = { '6ZCT': { actualQuantity: 112, unit: 'g', isActual: true } };
    const prodProposed = solveModel(lockedData, { validate: false });
    assert.ok(prodProposed.feasible);
    const prodProposedErr = calculateTotalError(prodProposed.result);

    // Direct evaluateProposedConsumption
    const ev = evaluateProposedConsumption('6ZCT', 112, { threshold: realData.maxTotalError }, realData);
    assert.ok(ev.success && ev.feasible && ev.usedProductionSolver === true);
    assert.strictEqual(ev.optimizationStatus, PREDICTION_STATUS.OPTIMAL);
    assert.ok(Math.abs(ev.baselineError - prodBaseErr) < 1e-6, `Baseline mismatch: ${ev.baselineError} vs ${prodBaseErr}`);
    assert.ok(Math.abs(ev.projectedError - prodProposedErr) < 1e-6, `Projected mismatch: ${ev.projectedError} vs ${prodProposedErr}`);
    assert.ok(Math.abs(ev.errorDelta - (prodProposedErr - prodBaseErr)) < 1e-6);
    assert.strictEqual(ev.impact, 'worsens');
    for (const k of ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sodium', 'potassium']) {
      const row = ev.perNutrientBreakdown.find(r => r.nutrient === k);
      assert.ok(row && row.state === 'evaluable', `${k} must be evaluable`);
      assert.notStrictEqual(row.change, 'unknown', `${k} must NOT report unknown change`);
      const pActual = prodProposed.result.combinedTotals[k];
      assert.ok(Math.abs(row.projected - pActual) < 1e-5, `${k} projected mismatch: ${row.projected} vs ${pActual}`);
    }

    // Unified findMaxIngredientConsumption (INFEASIBLE branch because maxTotalError=5% < min 15.86%)
    const msc = findMaxIngredientConsumption('6ZCT', { threshold: realData.maxTotalError, checkQuantity: 112 }, realData);
    assert.ok(msc.success && msc.status === 'INFEASIBLE');
    assert.ok(msc.requestedCheck && msc.requestedCheck.usedProductionSolver === true);
    assert.ok(Math.abs(msc.requestedCheck.projectedError - prodProposedErr) < 1e-6);
    assert.ok(msc.perNutrientBreakdown.every(r => r.change !== 'unknown'), 'No bogus Unknown rows in INFEASIBLE breakdown');
    assert.ok(msc.requestedCheck.perNutrientBreakdown.every(r => r.change !== 'unknown'), 'No bogus Unknown rows in requestedCheck breakdown');

    // Verify source state was completely untouched
    const snapshotAfter = JSON.stringify({
      actuals: realData.actuals || {},
      eatenItems: realData.eatenItems || {},
      customFoods: realData.customFoods || [],
      intakeHistory: realData.intakeHistory || {}
    });
    assert.strictEqual(snapshotAfter, snapshotBefore, 'MSC must never mutate source state');

    // Verify UI renders post-optimization comparison and no bogus Unknown tags
    const prevStateSnap = {
      targets: state.targets, targetModes: state.targetModes,
      ingredients: state.ingredients, mealConstraints: state.mealConstraints,
      weights: state.weights, penalties: state.penalties, maxTotalError: state.maxTotalError,
      micronutrientOptimization: state.micronutrientOptimization,
      actuals: state.actuals, eatenItems: state.eatenItems, customFoods: state.customFoods
    };
    Object.assign(state, {
      targets: JSON.parse(JSON.stringify(realData.targets)),
      targetModes: JSON.parse(JSON.stringify(realData.targetModes)),
      ingredients: JSON.parse(JSON.stringify(realData.ingredients)),
      mealConstraints: JSON.parse(JSON.stringify(realData.mealConstraints)),
      weights: JSON.parse(JSON.stringify(realData.weights)),
      penalties: JSON.parse(JSON.stringify(realData.penalties || {})),
      maxTotalError: realData.maxTotalError,
      micronutrientOptimization: JSON.parse(JSON.stringify(realData.micronutrientOptimization)),
      actuals: {}, eatenItems: {}, customFoods: []
    });
    const dom = {
      'max-consumption-id-input': makeMockEl('max-consumption-id-input'),
      'max-consumption-threshold-input': makeMockEl('max-consumption-threshold-input'),
      'max-consumption-check-input': makeMockEl('max-consumption-check-input'),
      'max-consumption-check-label': makeMockEl('max-consumption-check-label'),
      'max-consumption-check-unit-display': makeMockEl('max-consumption-check-unit-display'),
      'max-consumption-limit-input': makeMockEl('max-consumption-limit-input'),
      'max-consumption-limit-label': makeMockEl('max-consumption-limit-label'),
      'max-consumption-unit-display': makeMockEl('max-consumption-unit-display'),
      'max-consumption-respect-bounds': makeMockEl('max-consumption-respect-bounds'),
      'calc-max-consumption-btn': makeMockEl('calc-max-consumption-btn'),
      'max-consumption-preview': makeMockEl('max-consumption-preview'),
      'max-consumption-error': makeMockEl('max-consumption-error'),
      'max-consumption-result': makeMockEl('max-consumption-result')
    };
    const prevDoc = global.document;
    global.document = { getElementById: (id) => dom[id] || null, querySelector: () => null, querySelectorAll: () => [] };
    UI.renderMaxConsumptionSection({ resetThreshold: true });
    dom['max-consumption-id-input'].value = '6ZCT';
    dom['max-consumption-check-input'].value = '112';
    dom['max-consumption-threshold-input'].value = String(realData.maxTotalError);
    dom['calc-max-consumption-btn'].click();
    const htmlOut = dom['max-consumption-result'].innerHTML;
    global.document = prevDoc;
    Object.assign(state, prevStateSnap);

    assert.ok(htmlOut.includes('Current optimized deviation (baseline)'));
    assert.ok(htmlOut.includes('Projected optimized deviation'));
    assert.ok(htmlOut.includes('Change in deviation'));
    assert.ok(htmlOut.includes('Optimal'));
    assert.ok(htmlOut.includes(`${prodProposedErr.toFixed(2)}%`));
    assert.ok(!htmlOut.includes('mc-change-unknown'), 'UI must NOT render bogus Unknown change tags');
    logPass('MC-24', `Real ingredients.json 6ZCT 112g matches production Solve (${ev.projectedError.toFixed(2)}% vs ${prodProposedErr.toFixed(2)}%, 0 Unknown tags)`);
  } catch (e) {
    logFail('MC-24', 'ingredients.json 6ZCT 112g regression', e.message);
  }

  // [MC-25] Fully compensated addition (raw addition exceeds target, post-opt error = 0%)
  try {
    clearMscPredictionCache();
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'BALF', name: 'Balanced Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      { id: 'COMP', name: 'Compensable Food', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 10, quantityMode: 'continuous', availability: 'normal' }
    ];
    // Adding 400g COMP adds +800 kcal raw (+40% over 2000), but solver reduces BALF from 10 to 6 servings -> 0% error!
    const ev = evaluateProposedConsumption('COMP', 400, { threshold: 3.0 }, state);
    assert.ok(ev.success && ev.feasible && ev.compatible);
    assert.strictEqual(ev.optimizationStatus, PREDICTION_STATUS.OPTIMAL);
    assert.ok(ev.baselineError < 1e-4);
    assert.ok(ev.projectedError < 1e-4, `Expected 0% post-opt error, got ${ev.projectedError}`);
    assert.strictEqual(ev.impact, 'unchanged');
    logPass('MC-25', `Fully compensated addition yields 0.00% post-opt error (delta=${ev.errorDelta.toFixed(4)}%)`);
  } catch (e) {
    logFail('MC-25', 'Fully compensated addition', e.message);
  }

  // [MC-26] Partially compensated addition (post-opt error << raw pre-opt deviation)
  try {
    clearMscPredictionCache();
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'BASE', name: 'Balanced Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      // Pure carb+fat food (high raw overshoot when added to 2000 kcal plan)
      { id: 'PART', name: 'Carb Fat Snack', servingSize: 100, unit: 'g', calories: 400, protein: 0, carbs: 80, fat: 10, minServings: 0, maxServings: 10, quantityMode: 'continuous', availability: 'normal' }
    ];
    // Raw addition of 150g PART adds +600 kcal (+30%), +120g C (+60%), +15g F (+25%) = 115% raw error
    const rawOvershootError = (600 / 2000 + 120 / 200 + 15 / 60) * 100;
    const ev = evaluateProposedConsumption('PART', 150, { threshold: 80.0 }, state);
    assert.ok(ev.success && ev.feasible);
    assert.strictEqual(ev.optimizationStatus, PREDICTION_STATUS.OPTIMAL);
    assert.ok(ev.projectedError > 0.1 && ev.projectedError < rawOvershootError, `Expected partial compensation (0 < ${ev.projectedError} < ${rawOvershootError})`);
    assert.strictEqual(ev.impact, 'worsens');
    logPass('MC-26', `Partially compensated addition: post-opt error=${ev.projectedError.toFixed(2)}% (vs ${rawOvershootError.toFixed(1)}% raw)`);
  } catch (e) {
    logFail('MC-26', 'Partially compensated addition', e.message);
  }

  // [MC-27] Addition that improves baseline plan vs one that worsens it
  try {
    clearMscPredictionCache();
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'GOOD', name: 'Balanced Food', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      { id: 'FATX', name: 'Pure Oil', servingSize: 15, unit: 'g', calories: 135, protein: 0, carbs: 0, fat: 15, minServings: 0, maxServings: 10, quantityMode: 'continuous', availability: 'normal' }
    ];
    const worse = evaluateProposedConsumption('FATX', 90, { threshold: 5.0 }, state);
    assert.ok(worse.success && worse.feasible && !worse.compatible);
    assert.strictEqual(worse.impact, 'worsens');
    assert.ok(worse.errorDelta > 10, `Expected large worsening delta, got ${worse.errorDelta}`);
    logPass('MC-27', `Addition worsening deviation despite optimization (0% -> ${worse.projectedError.toFixed(2)}%, worsens)`);
  } catch (e) {
    logFail('MC-27', 'Worsening addition detection', e.message);
  }

  // [MC-28] Infeasible proposed quantity explicitly classified as INFEASIBLE (never Unknown)
  try {
    clearMscPredictionCache();
    resetTestState();
    state.mealConstraints = { minIngredients: 5, maxIngredients: 6 };
    const ev = evaluateProposedConsumption(state.ingredients[0].id, 100, { threshold: 10.0 }, state);
    assert.ok(ev.success && !ev.feasible && !ev.compatible);
    assert.strictEqual(ev.optimizationStatus, PREDICTION_STATUS.INFEASIBLE);
    assert.strictEqual(ev.optimizationStatusLabel, 'Infeasible');
    assert.ok(!ev.message.toLowerCase().includes('unknown'));
    logPass('MC-28', 'Infeasible proposed quantity classified as INFEASIBLE');
  } catch (e) {
    logFail('MC-28', 'Infeasible status honesty', e.message);
  }

  // [MC-29] Timeout classification: TIMEOUT_NO_INCUMBENT vs FEASIBLE_TIMEOUT
  try {
    clearMscPredictionCache();
    resetTestState();
    const ingId = state.ingredients[0].id;
    const timeoutNoInc = evaluateProposedConsumption(ingId, 100, {
      threshold: 10.0,
      useCache: false,
      solve: () => ({
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        isOptimal: false,
        solverStatus: 'TIMEOUT_NO_INCUMBENT',
        terminationReason: 'TIMEOUT_NO_INCUMBENT',
        result: null,
        errors: ['Optimization timed out after 100 ms.']
      })
    }, state);
    assert.ok(timeoutNoInc.success && !timeoutNoInc.feasible);
    assert.strictEqual(timeoutNoInc.optimizationStatus, PREDICTION_STATUS.TIMEOUT);
    assert.strictEqual(timeoutNoInc.optimizationStatusLabel, 'Timeout');

    const baseResult = solveModel(state, { validate: false }).result;
    const timeoutWithInc = evaluateProposedConsumption(ingId, 100, {
      threshold: 50.0,
      useCache: false,
      solve: () => ({
        feasible: true,
        hasFeasibleIncumbent: true,
        isOptimal: false,
        isProvenOptimal: false,
        solverStatus: 'FEASIBLE_TIMEOUT',
        terminationReason: 'TIMEOUT',
        certification: 'FEASIBLE_TIMEOUT',
        result: baseResult,
        errors: []
      })
    }, state);
    assert.ok(timeoutWithInc.success && timeoutWithInc.feasible);
    assert.strictEqual(timeoutWithInc.optimizationStatus, PREDICTION_STATUS.FEASIBLE);
    assert.ok(Number.isFinite(timeoutWithInc.projectedError), 'Feasible timeout must still report actual projected error');
    assert.ok(timeoutWithInc.statusReason.toLowerCase().includes('optimality'));
    logPass('MC-29', 'Timeout distinguished cleanly (TIMEOUT vs FEASIBLE with projected error)');
  } catch (e) {
    logFail('MC-29', 'Timeout status classification', e.message);
  }

  // [MC-30] Numerical failure explicitly classified as NUMERICAL_FAILURE
  try {
    clearMscPredictionCache();
    resetTestState();
    const ingId = state.ingredients[0].id;
    const numFail = evaluateProposedConsumption(ingId, 100, {
      threshold: 10.0,
      useCache: false,
      solve: () => ({
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        isOptimal: false,
        solverStatus: 'NUMERICAL_FAILURE',
        certification: 'NO_FEASIBLE_SOLUTION',
        result: null,
        errors: ['Dual bound inverted past incumbent.']
      })
    }, state);
    assert.ok(numFail.success && !numFail.feasible);
    assert.strictEqual(numFail.optimizationStatus, PREDICTION_STATUS.NUMERICAL_FAILURE);
    assert.strictEqual(numFail.optimizationStatusLabel, 'Numerical failure');
    assert.ok(numFail.statusReason.includes('Dual bound'));
    logPass('MC-30', 'Numerical failure explicitly classified as NUMERICAL_FAILURE');
  } catch (e) {
    logFail('MC-30', 'Numerical failure status classification', e.message);
  }

  // [MC-31] Zero-quantity change produces exact delta = 0 and State B === State A
  try {
    clearMscPredictionCache();
    resetTestState();
    const ingId = state.ingredients[0].id;
    const zeroEv = evaluateProposedConsumption(ingId, 0, { threshold: 20.0 }, state);
    assert.ok(zeroEv.success && zeroEv.feasible);
    assert.strictEqual(zeroEv.isZeroChange, true);
    assert.strictEqual(zeroEv.errorDelta, 0);
    assert.strictEqual(zeroEv.impact, 'unchanged');
    assert.strictEqual(zeroEv.baselineError, zeroEv.projectedError);
    logPass('MC-31', 'Zero-quantity change yields exact delta=0 and unchanged impact');
  } catch (e) {
    logFail('MC-31', 'Zero-quantity change', e.message);
  }

  // [MC-32] Multiple consecutive quantity changes, determinism, and full production-state isolation
  try {
    clearMscPredictionCache();
    resetTestState();
    state.result = { marker: 'original_result' };
    state.intakeHistory = { '2026-12-28': { totals: { calories: 100 } } };
    const savedBefore = JSON.stringify({
      actuals: state.actuals, eatenItems: state.eatenItems,
      customFoods: state.customFoods, result: state.result,
      intakeHistory: state.intakeHistory, maxTotalError: state.maxTotalError
    });
    const prevLastSolved = global.solver.lastSolvedModel;
    const chickenId = state.ingredients.find(i => i.name === 'Chicken').id;

    const seq = [50, 150, 300, 150, 50];
    const results = seq.map(q => evaluateProposedConsumption(chickenId, q, { threshold: 25.0 }, state));
    assert.ok(results.every(r => r.success && r.feasible));
    // Determinism across repeated evaluations
    assert.strictEqual(results[0].projectedError, results[4].projectedError);
    assert.strictEqual(results[1].projectedError, results[3].projectedError);
    assert.strictEqual(results[4].proposedFromCache, true, 'Repeat quantity must hit cache');
    assert.strictEqual(results[3].proposedFromCache, true, 'Repeat quantity must hit cache');

    const savedAfter = JSON.stringify({
      actuals: state.actuals, eatenItems: state.eatenItems,
      customFoods: state.customFoods, result: state.result,
      intakeHistory: state.intakeHistory, maxTotalError: state.maxTotalError
    });
    assert.strictEqual(savedAfter, savedBefore, 'Live state must remain completely untouched');
    assert.strictEqual(global.solver.lastSolvedModel, prevLastSolved, 'solver.lastSolvedModel must be restored');
    logPass('MC-32', 'Consecutive changes deterministic, cached, and isolated from live state & solver singleton');
  } catch (e) {
    logFail('MC-32', 'Consecutive changes, determinism & isolation', e.message);
  }

  // [MC-33] Cache invalidation on constraint changes and nutritional target changes
  try {
    clearMscPredictionCache();
    resetTestState();
    const chickenId = state.ingredients.find(i => i.name === 'Chicken').id;

    const r1 = evaluateProposedConsumption(chickenId, 200, { threshold: 25.0 }, state);
    const stats1 = getMscPredictionCacheStats();
    assert.strictEqual(r1.baselineFromCache, false);
    assert.strictEqual(r1.proposedFromCache, false);
    assert.ok(stats1.size >= 2);

    // Identical state -> cache hit
    const r1b = evaluateProposedConsumption(chickenId, 200, { threshold: 25.0 }, state);
    assert.strictEqual(r1b.baselineFromCache, true);
    assert.strictEqual(r1b.proposedFromCache, true);

    // Change target -> MUST invalidate cache and recompute
    state.targets.calories = 1800;
    const r2 = evaluateProposedConsumption(chickenId, 200, { threshold: 25.0 }, state);
    assert.strictEqual(r2.baselineFromCache, false, 'Target change must miss cache for baseline');
    assert.strictEqual(r2.proposedFromCache, false, 'Target change must miss cache for proposed');
    assert.ok(Math.abs(r2.projectedError - r1.projectedError) > 1e-4, 'Target change must produce updated prediction');

    // Change constraint -> MUST invalidate cache and recompute
    state.ingredients.find(i => i.name === 'Yuca').maxServings = 2;
    const r3 = evaluateProposedConsumption(chickenId, 200, { threshold: 25.0 }, state);
    assert.strictEqual(r3.baselineFromCache, false, 'Constraint change must miss cache for baseline');
    assert.strictEqual(r3.proposedFromCache, false, 'Constraint change must miss cache for proposed');
    assert.ok(Math.abs(r3.projectedError - r2.projectedError) > 1e-4, 'Constraint change must produce updated prediction');

    logPass('MC-33', 'Cache hits on identical state & invalidates on target/constraint changes');
  } catch (e) {
    logFail('MC-33', 'Cache invalidation on target/constraint changes', e.message);
  }

  // [MC-34] Real ingredients.json 6ZCT at 20% and 25%: dual maxima + boundary verification
  try {
    clearMscPredictionCache();
    const realData = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../ingredients.json'), 'utf8'));
    for (const tau of [20.0, 25.0]) {
      const msc = findMaxIngredientConsumption('6ZCT', { threshold: tau }, realData);
      assert.ok(msc.success && msc.feasible, `Expected feasible 6ZCT at tau=${tau}`);
      assert.ok(msc.theoreticalMaxQuantity > msc.maxQuantity,
        `tau=${tau}: theoretical (${msc.theoreticalMaxQuantity}) should exceed prod (${msc.maxQuantity})`);
      assert.strictEqual(msc.boundaryCertification, BOUNDARY_CERTIFICATION.GRID_REFINED);
      assert.strictEqual(msc.isExactBoundary, false);
      assert.ok(msc.gridStep > 0);
      assert.ok(msc.evaluatedPointCount >= 2);
      assert.strictEqual(msc.highestVerifiedPassingQuantity, msc.maxQuantity);
      assert.ok(msc.nearestVerifiedFailingQuantity !== null && msc.nearestVerifiedFailingQuantity > msc.maxQuantity);
      // Compare boundary verification directly against independent production solveModel()
      const bv = msc.boundaryVerification;
      assert.ok(bv && bv.atMax && bv.atMax.compatible && bv.atMax.totalError <= tau + 1e-6);
      assert.ok(bv.aboveMax && !bv.aboveMax.compatible && bv.aboveMax.totalError > tau - 1e-6);
      const locked = JSON.parse(JSON.stringify(realData));
      locked.actuals = { '6ZCT': { actualQuantity: msc.maxQuantity, unit: 'g', isActual: true } };
      const prod = solveModel(locked, { validate: false });
      assert.ok(prod.feasible);
      assert.ok(Math.abs(calculateTotalError(prod.result) - bv.atMax.totalError) < 1e-6);
    }
    logPass('MC-34', '6ZCT tau=20%/25%: theoretical > prod max, GRID_REFINED, boundary verification exact vs Solve');
  } catch (e) {
    logFail('MC-34', '6ZCT 20%/25% dual maxima & boundary verification', e.message);
  }

  // [MC-35] Real ingredients.json 0AP8 disconnected feasible island (tau = 20.4%)
  try {
    clearMscPredictionCache();
    const realData = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../ingredients.json'), 'utf8'));
    const tau = 20.4;
    const msc = findMaxIngredientConsumption('0AP8', { threshold: tau }, realData);
    assert.ok(msc.success && msc.feasible);
    assert.strictEqual(msc.boundaryCertification, BOUNDARY_CERTIFICATION.GRID_REFINED);
    // 0AP8 peaks at ~30g (20.81% > 20.4%) and dips back below 20.4% near 55-61g!
    // Downward 16-point grid MUST discover the upper island (> 50g), unlike naive binary search!
    assert.ok(msc.maxQuantity >= 50, `Downward grid must find upper island >= 50g (got ${msc.maxQuantity})`);
    assert.ok(msc.totalError <= tau + 1e-6);
    assert.ok(msc.evaluatedPoints.some(p => p.quantity >= 25 && p.quantity <= 35 && !p.compatible) || msc.maxQuantity >= 55);
    assert.ok(msc.boundaryVerification?.atMax?.compatible);
    assert.ok(msc.boundaryVerification?.aboveMax && !msc.boundaryVerification.aboveMax.compatible);
    logPass('MC-35', `0AP8 disconnected island discovered at ${msc.maxQuantity}g (err=${msc.totalError.toFixed(3)}% <= ${tau}%, evals=${msc.evaluatedPointCount})`);
  } catch (e) {
    logFail('MC-35', '0AP8 disconnected feasible island', e.message);
  }

  // [MC-36] Discrete complete downward scan (EXACT_DISCRETE_SCAN)
  try {
    clearMscPredictionCache();
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'DBAS', name: 'Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      { id: 'DITG', name: 'Discrete Item', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 5, quantityMode: 'discrete', availability: 'normal' }
    ];
    // Inject a deterministic mock solver that rejects servings 5 and 4 as EXCEEDS_THRESHOLD, passes 3
    const realSolve = solveModel;
    const mockSolve = (sObj, opts) => {
      const lockedQty = sObj?.actuals?.DITG?.actualQuantity;
      const out = realSolve(sObj, opts);
      if (lockedQty === 500 || lockedQty === 400) {
        // Force a valid feasible solution with error > threshold
        const badResult = JSON.parse(JSON.stringify(out.result));
        badResult.combinedDeviations.calories = {
          ...badResult.combinedDeviations.calories,
          percentage: 25.0,
          actual: 2500,
          signedDifference: 500,
          met: false,
          status: 'above'
        };
        return { ...out, result: badResult };
      }
      return out;
    };
    const msc = findMaxIngredientConsumption('DITG', { threshold: 5.0, solve: mockSolve, useCache: false }, state);
    assert.ok(msc.success && msc.feasible);
    assert.strictEqual(msc.theoreticalMaxQuantity, 5);
    assert.strictEqual(msc.maxQuantity, 3);
    assert.strictEqual(msc.boundaryCertification, BOUNDARY_CERTIFICATION.EXACT_DISCRETE_SCAN);
    assert.strictEqual(msc.isExactBoundary, true);
    assert.ok(msc.boundaryVerification.atMax.compatible);
    assert.ok(msc.boundaryVerification.aboveMax && !msc.boundaryVerification.aboveMax.compatible);
    assert.ok(msc.boundaryVerification.belowMax && msc.boundaryVerification.belowMax.compatible);
    logPass('MC-36', 'Discrete downward scan certified EXACT_DISCRETE_SCAN (theo=5, prod=3 serv)');
  } catch (e) {
    logFail('MC-36', 'Discrete complete downward scan', e.message);
  }

  // [MC-37] Timeout/numerical failure during boundary search -> SEARCH_INCOMPLETE (never failing/infeasible)
  try {
    clearMscPredictionCache();
    resetTestState();
    state.targets = { calories: 2000, protein: 150, carbs: 200, fat: 60 };
    state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
    state.ingredients = [
      { id: 'TBAS', name: 'Base', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 15, quantityMode: 'continuous', availability: 'normal' },
      { id: 'TITM', name: 'Discrete Test', servingSize: 100, unit: 'g', calories: 200, protein: 15, carbs: 20, fat: 6, minServings: 0, maxServings: 5, quantityMode: 'discrete', availability: 'normal' }
    ];
    const realSolve = solveModel;
    const timeoutAtTopSolve = (sObj, opts) => {
      if (sObj?.actuals?.TITM?.actualQuantity === 500) {
        return {
          feasible: false,
          hasFeasibleIncumbent: false,
          isProvenInfeasible: false,
          isOptimal: false,
          solverStatus: 'TIMEOUT_NO_INCUMBENT',
          terminationReason: 'TIMEOUT_NO_INCUMBENT',
          result: null,
          errors: ['Timed out at 5 servings.']
        };
      }
      return realSolve(sObj, opts);
    };
    const msc = findMaxIngredientConsumption('TITM', { threshold: 5.0, solve: timeoutAtTopSolve, useCache: false }, state);
    assert.ok(msc.success && msc.feasible);
    assert.strictEqual(msc.maxQuantity, 4);
    assert.strictEqual(msc.boundaryCertification, BOUNDARY_CERTIFICATION.SEARCH_INCOMPLETE,
      'Indeterminate TIMEOUT above max must produce SEARCH_INCOMPLETE, never EXACT_DISCRETE_SCAN');
    assert.strictEqual(msc.isExactBoundary, false);
    assert.ok(msc.evaluatedPoints.some(p => p.indeterminate && p.optimizationStatus === PREDICTION_STATUS.TIMEOUT));
    logPass('MC-37', 'Timeout above max yields SEARCH_INCOMPLETE (never treated as failing)');
  } catch (e) {
    logFail('MC-37', 'Timeout handling during boundary search', e.message);
  }

  // [MC-38] UI renders theoretical vs production max, certification, resolution & boundary verification (monochrome)
  try {
    clearMscPredictionCache();
    const realData = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../ingredients.json'), 'utf8'));
    const prevStateSnap = {
      targets: state.targets, targetModes: state.targetModes,
      ingredients: state.ingredients, mealConstraints: state.mealConstraints,
      weights: state.weights, penalties: state.penalties, maxTotalError: state.maxTotalError,
      micronutrientOptimization: state.micronutrientOptimization,
      actuals: state.actuals, eatenItems: state.eatenItems, customFoods: state.customFoods
    };
    Object.assign(state, {
      targets: JSON.parse(JSON.stringify(realData.targets)),
      targetModes: JSON.parse(JSON.stringify(realData.targetModes)),
      ingredients: JSON.parse(JSON.stringify(realData.ingredients)),
      mealConstraints: JSON.parse(JSON.stringify(realData.mealConstraints)),
      weights: JSON.parse(JSON.stringify(realData.weights)),
      penalties: JSON.parse(JSON.stringify(realData.penalties || {})),
      maxTotalError: 25,
      micronutrientOptimization: JSON.parse(JSON.stringify(realData.micronutrientOptimization)),
      actuals: {}, eatenItems: {}, customFoods: []
    });
    const dom = {
      'max-consumption-id-input': makeMockEl('max-consumption-id-input'),
      'max-consumption-threshold-input': makeMockEl('max-consumption-threshold-input'),
      'max-consumption-check-input': makeMockEl('max-consumption-check-input'),
      'max-consumption-check-label': makeMockEl('max-consumption-check-label'),
      'max-consumption-check-unit-display': makeMockEl('max-consumption-check-unit-display'),
      'max-consumption-limit-input': makeMockEl('max-consumption-limit-input'),
      'max-consumption-limit-label': makeMockEl('max-consumption-limit-label'),
      'max-consumption-unit-display': makeMockEl('max-consumption-unit-display'),
      'max-consumption-respect-bounds': makeMockEl('max-consumption-respect-bounds'),
      'calc-max-consumption-btn': makeMockEl('calc-max-consumption-btn'),
      'max-consumption-preview': makeMockEl('max-consumption-preview'),
      'max-consumption-error': makeMockEl('max-consumption-error'),
      'max-consumption-result': makeMockEl('max-consumption-result')
    };
    const prevDoc = global.document;
    global.document = { getElementById: (id) => dom[id] || null, querySelector: () => null, querySelectorAll: () => [] };
    UI.renderMaxConsumptionSection({ resetThreshold: true });
    dom['max-consumption-id-input'].value = '6ZCT';
    dom['max-consumption-threshold-input'].value = '25';
    dom['calc-max-consumption-btn'].click();
    const htmlOut = dom['max-consumption-result'].innerHTML;
    global.document = prevDoc;
    Object.assign(state, prevStateSnap);

    assert.ok(htmlOut.includes('Theoretical max (upper bound)'));
    assert.ok(htmlOut.includes('Search certification'));
    assert.ok(htmlOut.includes('Approximate (grid-refined)'));
    assert.ok(htmlOut.includes('Search resolution'));
    assert.ok(htmlOut.includes('Passing / nearest failing'));
    assert.ok(htmlOut.includes('Boundary Verification (Production Solver)'));
    assert.ok(htmlOut.includes('Below max') && htmlOut.includes('At max') && htmlOut.includes('Above max'));
    logPass('MC-38', 'UI renders theoretical vs prod max, certification, resolution & boundary verification');
  } catch (e) {
    logFail('MC-38', 'UI dual-maxima & certification display', e.message);
  }

  // [MC-39] Target-excluded model accurately counts s_target toward minIngredients / maxIngredients
  try {
    const twoIngState = {
      targets: { calories: 500, protein: 40, carbs: 40, fat: 15 },
      targetModes: { ...DEFAULT_TARGET_MODES },
      mealConstraints: { minIngredients: 2, maxIngredients: 2 },
      weights: { calories: 1, protein: 1, carbs: 1, fat: 1, macroReconciliation: 0, preference: 0 },
      penalties: { simplicity: 0, quantity: 0, boundaryExcess: 0 },
      maxTotalError: 0.25,
      adaptiveSeverityEnabled: false,
      customFoods: [],
      actuals: {},
      eatenItems: {},
      ingredients: [
        { id: 'A', name: 'A', servingSize: 100, unit: 'g', calories: 250, protein: 20, carbs: 20, fat: 7.5, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' },
        { id: 'B', name: 'B', servingSize: 100, unit: 'g', calories: 250, protein: 20, carbs: 20, fat: 7.5, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal' }
      ]
    };
    const mscMin2 = findMaxIngredientConsumption('A', { threshold: 5 }, twoIngState);
    assert.strictEqual(mscMin2.status, 'FEASIBLE', 'minIngredients=2 on 2 ingredients must stay feasible when target counts toward ing_min');
    assert.ok(mscMin2.maxQuantity > 199 && mscMin2.maxQuantity < 202, `Expected maxQuantity near 200.5g, got ${mscMin2.maxQuantity}`);
    assert.ok(mscMin2.totalError <= 5.01, `Expected totalError <= 5%, got ${mscMin2.totalError}`);

    const max1State = JSON.parse(JSON.stringify(twoIngState));
    max1State.mealConstraints = { minIngredients: 1, maxIngredients: 1 };
    const mscMax1 = findMaxIngredientConsumption('A', { threshold: 5 }, max1State);
    assert.strictEqual(mscMax1.status, 'FEASIBLE');
    assert.ok(mscMax1.maxQuantity > 201 && mscMax1.maxQuantity < 204, `Expected A alone capped near 202.5g under maxIngredients=1, got ${mscMax1.maxQuantity}`);
    assert.ok(mscMax1.totalError <= 5.01, `Expected totalError <= 5%, got ${mscMax1.totalError}`);
    logPass('MC-39', 'Target-excluded model links s_target/z_target to ing_min and ing_max');
  } catch (e) {
    logFail('MC-39', 'Target-excluded model ing_min/ing_max linkage', e.message);
  }

  resetTestState();
  console.log(`\nMax Single-Ingredient Consumption: ${passed} passed, ${failed} failed out of ${passed + failed} tests.\n`);
  if (failed > 0) {
    throw new Error(`Max Consumption test suite had ${failed} failure(s)`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMaxConsumptionTestSuite();
}
