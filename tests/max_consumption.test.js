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
  DEFAULT_MEALS,
  DEFAULT_INGREDIENTS,
  DEFAULT_MAX_TOTAL_ERROR,
  ensureIngredientId
} from '../src/core/state.js';
import { Persistence } from '../src/io/persistence.js';
import { solveModel } from '../src/core/solver.js';
import {
  calculateTotalError,
  validateThreshold,
  validateMaxConsumptionInputs,
  findMaxIngredientConsumption
} from '../src/core/maxConsumption.js';
import { UI } from '../src/ui/render.js';

function resetTestState() {
  global.localStorage.clear();
  state.targets = JSON.parse(JSON.stringify(DEFAULT_TARGETS));
  state.meals = JSON.parse(JSON.stringify(DEFAULT_MEALS));
  state.ingredients = JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
  state.ingredients.forEach(ing => ensureIngredientId(ing, state.ingredients));
  state.customFoods = [];
  state.actuals = {};
  state.eatenItems = {};
  state.ateSoFar = {};
  state.result = null;
  state.maxTotalError = DEFAULT_MAX_TOTAL_ERROR;
  state.weights = { calories: 1.0, protein: 1.0, carbs: 0.5, fat: 0.5, mealAllocation: 0.2, macroReconciliation: 0.5, preference: 0.1 };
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
    assert.ok(res.optimizedResult && res.optimizedResult.mealResults.length === 3);
    assert.ok(res.limitingConstraints.length > 0);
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
    Persistence.save();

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
    state.meals = [{ id: 'm1', name: 'Meal 1', pct: 100 }];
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

  // [MC-4] Preference weights do NOT compromise hard nutritional error constraint
  try {
    resetTestState();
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
    assert.ok(res.success && res.feasible);
    assert.ok(res.totalError <= 3.0, `Total error ${res.totalError} exceeded 3.0% under high preference weight`);
    assert.ok(res.maxQuantity > 150, `Preference penalty must not suppress max quantity (got ${res.maxQuantity})`);
    logPass('MC-4', 'Extreme preference weights do not violate threshold or suppress maximum');
  } catch (e) {
    logFail('MC-4', 'Preference weight isolation', e.message);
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
    assert.ok(dom['max-consumption-result'].className.includes('result-yes'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Twix'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('2.50%'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('YES'));

    // Check unsafe target amount in UI alongside max safe amount
    dom['max-consumption-check-input'].value = '500';
    dom['calc-max-consumption-btn'].click();
    assert.ok(dom['max-consumption-result'].className.includes('result-no'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('CHECKED AMOUNT EXCEEDS LIMIT'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('Maximum safe quantity'));

    // Check safe target amount in UI
    dom['max-consumption-check-input'].value = '50';
    dom['calc-max-consumption-btn'].click();
    assert.ok(dom['max-consumption-result'].className.includes('result-yes'));
    assert.ok(dom['max-consumption-result'].innerHTML.includes('CHECKED AMOUNT IS SAFE'));

    global.document = prevDoc;

    // Verify monochrome CSS (no blue accent hex/rgb) & zero Safety Checker HTML remnants
    const css = fs.readFileSync(path.resolve(__dirname, '../styles/components/max-consumption.css'), 'utf8');
    assert.ok(!css.includes('#3b82f6') && !css.includes('59, 130, 246'), 'CSS must be strictly monochrome');
    const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    assert.ok(!html.includes('safety-checker-section'), 'Legacy safety-checker-section must be removed from index.html');

    logPass('MC-10', 'UI auto unit derivation, check amount safety + max calculation, threshold isolation, and monochrome CSS');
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

    // Unsafe large quantity -> NO, still reports maxQuantity which verifies as safe
    const tightThresh = baselineError + 2;
    const unsafeCheck = findMaxIngredientConsumption(chickenId, { threshold: tightThresh, checkQuantity: 1000 }, state);
    assert.ok(unsafeCheck.success && !unsafeCheck.compatible && !unsafeCheck.requestedCheck.compatible);
    assert.ok(unsafeCheck.maxQuantity !== null && unsafeCheck.maxQuantity < 1000);
    if (unsafeCheck.maxQuantity > 0) {
      const verifyMax = findMaxIngredientConsumption(chickenId, { threshold: tightThresh, checkQuantity: unsafeCheck.maxQuantity }, state);
      assert.ok(verifyMax.compatible, 'Reported maxQuantity must pass checkQuantity safety verification');
    }

    // Baseline solver unchanged after safety evaluation
    const afterOutcome = solveModel(state, { validate: false });
    assert.ok(Math.abs(calculateTotalError(afterOutcome.result) - baselineError) < 1e-6);

    // DEFAULT_MAX_TOTAL_ERROR & Persistence roundtrip
    assert.strictEqual(DEFAULT_MAX_TOTAL_ERROR, 3.0);
    state.maxTotalError = 1.4;
    Persistence.save();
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
    state.meals = [{ id: 'm1', name: 'Meal 1', pct: 100 }];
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

  resetTestState();
  console.log(`\nMax Single-Ingredient Consumption: ${passed} passed, ${failed} failed out of ${passed + failed} tests.\n`);
  if (failed > 0) {
    throw new Error(`Max Consumption test suite had ${failed} failure(s)`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMaxConsumptionTestSuite();
}
