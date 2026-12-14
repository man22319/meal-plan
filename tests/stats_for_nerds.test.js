// ══════════════════════════════════════════════════════════════════
// TEST SUITE: STATS FOR NERDS (SOLVER TELEMETRY & DIAGNOSTICS)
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
  DEFAULT_PREFERENCE_WEIGHT,
  ensureIngredientId
} from '../src/core/state.js';
import { Optimization, buildDietMilpModel, solveModel } from '../src/core/solver.js';
import {
  resetSolverTelemetry,
  recordSolveStarted,
  getStatsForNerdsSnapshot,
  collectSolveTelemetry,
  recordSolveCompleted
} from '../src/core/solverStats.js';
import { calculateTotalError } from '../src/core/maxConsumption.js';
import { UI } from '../src/ui/render.js';

function resetTestState() {
  global.localStorage.clear();
  resetSolverTelemetry();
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
  state.weights = {
    calories: 1.0,
    protein: 1.0,
    carbs: 0.5,
    fat: 0.5,
    mealAllocation: 0.2,
    macroReconciliation: 0.5,
    preference: DEFAULT_PREFERENCE_WEIGHT
  };
  state.penalties = {
    simplicity: 0.0005,
    quantity: 0.00001,
    boundaryExcess: 0.002,
    availabilityLow: 0.0005,
    availabilityLimited: 0.002
  };
  state.mealConstraints = { minIngredients: 1, maxIngredients: 4 };
}

function makeMockElement(initialClasses = []) {
  const classes = new Set(initialClasses);
  const attrs = {};
  return {
    textContent: '',
    innerHTML: '',
    className: initialClasses.join(' '),
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c);
          return true;
        }
        if (force) classes.add(c);
        else classes.delete(c);
        return force;
      },
      contains: (c) => classes.has(c)
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    querySelector: () => null
  };
}

export function runStatsForNerdsTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING STATS FOR NERDS TELEMETRY & UI TEST SUITE                ');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  // ── [SFN-1] HTML placement, monochrome CSS & collapsed-by-default persistence ──
  {
    resetTestState();
    const htmlPath = path.resolve(__dirname, '../index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    const recommendIdx = html.indexOf('id="tab-recommend"');
    const sfnIdx = html.indexOf('id="stats-for-nerds-section"');
    const importIdx = html.indexOf('id="import-file-input"');

    assert.ok(recommendIdx > 0, 'tab-recommend must exist in index.html');
    assert.ok(sfnIdx > recommendIdx, 'stats-for-nerds-section must appear after tab-recommend');
    assert.ok(importIdx > sfnIdx, 'stats-for-nerds-section must sit at bottom of main before import-file-input');
    assert.ok(/class="section\s+collapsed"\s+id="stats-for-nerds-section"/.test(html), 'stats-for-nerds-section must include collapsed class in HTML');
    assert.ok(html.includes('id="sfn-header-status"'), 'Header status element must exist');
    assert.ok(html.includes('id="stats-for-nerds-body"'), 'Stats for Nerds body element must exist');

    const mainCss = fs.readFileSync(path.resolve(__dirname, '../styles/base/main.css'), 'utf8');
    assert.ok(mainCss.includes('stats-for-nerds.css'), 'main.css must import stats-for-nerds.css');

    const sfnCss = fs.readFileSync(path.resolve(__dirname, '../styles/components/stats-for-nerds.css'), 'utf8');
    assert.ok(sfnCss.includes('.sfn-card') && sfnCss.includes('.sfn-group') && sfnCss.includes('.sfn-debug-details'), 'Stats for Nerds monochrome stylesheet classes must exist');

    assert.strictEqual(UI.getCollapseState('stats-for-nerds-section'), true, 'Stats for Nerds must default to collapsed (true)');
    assert.strictEqual(UI.getCollapseState('targets-section'), false, 'Normal sections must remain expanded by default');

    UI.setCollapseState('stats-for-nerds-section', false);
    assert.strictEqual(UI.getCollapseState('stats-for-nerds-section'), false, 'Expanding Stats for Nerds must persist');
    assert.strictEqual(UI.getCollapseState('targets-section'), false, 'Other sections stay unaffected');
    UI.setCollapseState('stats-for-nerds-section', true);
    assert.strictEqual(UI.getCollapseState('stats-for-nerds-section'), true, 'Collapsing Stats for Nerds must persist');

    console.log('[PASS] [SFN-1] Layout Placement, Monochrome CSS & Default Collapse State');
  }

  // ── [SFN-2] Model Dimensions reconcile exactly against constructed MILP model & tableau ──
  {
    resetTestState();
    const built = buildDietMilpModel(state, { preserveActuals: false });
    const outcome = Optimization.solve({ preserveActuals: false });
    assert.ok(!outcome.errors && outcome.result, 'Default optimization should succeed');

    const snap = getStatsForNerdsSnapshot(state);
    assert.strictEqual(snap.hasSolveData, true);
    assert.strictEqual(snap.latestFailed, false);

    const dims = snap.displaySolve.dimensions;
    const m = built.model;
    const varNames = Object.keys(m.variables);
    const binCount = Object.keys(m.binaries || {}).length;
    const binSet = new Set(Object.keys(m.binaries || {}));
    const intOnlyCount = Object.keys(m.ints || {}).filter(k => !binSet.has(k)).length;
    const contCount = varNames.length - binCount - intOnlyCount;

    assert.strictEqual(dims.totalVariables, varNames.length, 'totalVariables mismatch');
    assert.strictEqual(dims.binaryVariables, binCount, 'binaryVariables mismatch');
    assert.strictEqual(dims.integerVariables, intOnlyCount, 'integerVariables mismatch');
    assert.strictEqual(dims.continuousVariables, contCount, 'continuousVariables mismatch');

    const cNames = Object.keys(m.constraints);
    let eqCount = 0;
    let ineqCount = 0;
    cNames.forEach(k => {
      if (m.constraints[k].equal !== undefined) eqCount++;
      else ineqCount++;
    });
    assert.strictEqual(dims.totalConstraints, cNames.length, 'totalConstraints mismatch');
    assert.strictEqual(dims.equalityConstraints, eqCount, 'equalityConstraints mismatch');
    assert.strictEqual(dims.inequalityConstraints, ineqCount, 'inequalityConstraints mismatch');

    let objTerms = 0;
    let nnz = 0;
    varNames.forEach(v => {
      const entry = m.variables[v];
      if (typeof entry.cost === 'number' && entry.cost !== 0) objTerms++;
      Object.keys(entry).forEach(k => {
        if (k !== 'cost' && k in m.constraints && typeof entry[k] === 'number' && entry[k] !== 0) nnz++;
      });
    });
    assert.strictEqual(dims.objectiveTerms, objTerms, 'objectiveTerms mismatch');
    assert.strictEqual(dims.logicalNNZ, nnz, 'logicalNNZ mismatch');
    assert.strictEqual(dims.logicalMatrixDimensions, `${cNames.length} × ${varNames.length}`);

    const tab = global.solver.lastSolvedModel.tableau;
    assert.strictEqual(dims.tableauRows, tab.height, 'tableauRows mismatch');
    assert.strictEqual(dims.tableauCols, tab.width, 'tableauCols mismatch');
    assert.strictEqual(dims.tableauVars, tab.nVars, 'tableauVars mismatch');
    assert.strictEqual(dims.tableauDensity, tab.density(), 'tableauDensity mismatch');

    console.log('[PASS] [SFN-2] Model Dimensions & Matrix Sparsity Reconciliation');
  }

  // ── [SFN-3] Solver Performance, Unavailable Metrics vs Real Zeroes, & Continuous LP vs MILP modes ──
  {
    // Part A: Pure Continuous LP problem (default 3 continuous ingredients, maxIngredients=4 >= 3)
    resetTestState();
    const lpOutcome = Optimization.solve({ preserveActuals: false });
    assert.ok(!lpOutcome.errors && lpOutcome.result);

    const lpSnap = getStatsForNerdsSnapshot(state);
    const { specs: lpSpecs, performance: lpPerf } = lpSnap.displaySolve;
    const lpTab = global.solver.lastSolvedModel.tableau;

    assert.strictEqual(lpSpecs.libraryName, 'javascript-lp-solver');
    assert.strictEqual(lpSpecs.libraryVersion, null, 'Unavailable version must be null (not fabricated)');
    assert.strictEqual(lpSpecs.algorithm, '2-Phase Simplex (Continuous LP)');
    assert.strictEqual(lpSpecs.numericalPrecision, lpTab.precision);
    assert.strictEqual(lpSpecs.precisionSource, 'runtime_tableau');

    assert.strictEqual(lpPerf.finalStatus, 'OPTIMAL');
    assert.strictEqual(lpPerf.isIntegral, true);
    assert.ok(typeof lpPerf.modelBuildMs === 'number' && lpPerf.modelBuildMs >= 0);
    assert.ok(typeof lpPerf.optimizationMs === 'number' && lpPerf.optimizationMs >= 0);
    assert.ok(typeof lpPerf.extractionMs === 'number' && lpPerf.extractionMs >= 0);
    assert.ok(typeof lpPerf.totalSolveMs === 'number' && lpPerf.totalSolveMs >= 0);
    assert.strictEqual(lpPerf.simplexLPSolves, lpTab.simplexIters, 'simplexLPSolves must equal tableau.simplexIters');
    assert.strictEqual(lpPerf.branchAndBoundNodes, 0, 'Genuine zero B&B nodes on pure LP');
    assert.strictEqual(lpPerf.bestObjective, lpOutcome.result.objective);
    assert.strictEqual(lpPerf.absoluteGap, 0);
    assert.strictEqual(lpPerf.relativeGap, 0);
    assert.strictEqual(lpPerf.presolveMs, null, 'Presolve stage absent -> must be null (Unavailable), not 0');
    assert.strictEqual(lpPerf.simplexPivots, null, 'Pivot counter absent -> must be null (Unavailable), not 0');
    assert.strictEqual(lpPerf.incumbentSolutions, null, 'Incumbent counter absent -> must be null (Unavailable), not 0');

    // Part B: Active MILP problem (discrete eggs + meal ingredient cap requiring binary indicators)
    resetTestState();
    state.ingredients.push({
      id: 'EGG1',
      name: 'Large Egg',
      servingSize: 50,
      unit: 'g',
      calories: 72,
      protein: 6.3,
      carbs: 0.4,
      fat: 4.8,
      minServings: 0,
      maxServings: 4,
      quantityMode: 'discrete',
      availability: 'normal',
      preference: 'neutral'
    });
    state.mealConstraints = { minIngredients: 1, maxIngredients: 2 };
    const milpOutcome = Optimization.solve({ preserveActuals: false });
    assert.ok(!milpOutcome.errors && milpOutcome.result);

    const milpSnap = getStatsForNerdsSnapshot(state);
    const { specs: milpSpecs, dimensions: milpDims, performance: milpPerf } = milpSnap.displaySolve;
    const milpTab = global.solver.lastSolvedModel.tableau;

    assert.strictEqual(milpSpecs.algorithm, '2-Phase Simplex + Branch-and-Cut MILP');
    assert.ok(milpDims.integerVariables > 0 && milpDims.binaryVariables > 0);
    assert.strictEqual(milpPerf.branchAndBoundNodes, milpTab.branchAndCutIterations, 'branchAndBoundNodes must match tableau.branchAndCutIterations');
    assert.strictEqual(milpPerf.simplexLPSolves, milpTab.simplexIters);
    assert.strictEqual(milpPerf.bestObjective, milpOutcome.result.objective);
    assert.strictEqual(milpPerf.finalStatus, 'OPTIMAL');

    console.log('[PASS] [SFN-3] Performance Counters, Unavailable vs Zero Distinction & LP vs MILP Specs');
  }

  // ── [SFN-4] Nutritional Solution Diagnostics match actual result & preferences ──
  {
    resetTestState();
    state.weights.preference = 2.0;
    const outcome = Optimization.solve({ preserveActuals: false });
    assert.ok(!outcome.errors && outcome.result);

    const sol = getStatsForNerdsSnapshot(state).displaySolve.solution;
    const expectedTotalErr = calculateTotalError(outcome.result);

    assert.strictEqual(sol.totals.calories, outcome.result.combinedTotals.calories);
    assert.strictEqual(sol.totals.protein, outcome.result.combinedTotals.protein);
    assert.strictEqual(sol.totals.carbs, outcome.result.combinedTotals.carbs);
    assert.strictEqual(sol.totals.fat, outcome.result.combinedTotals.fat);
    assert.ok(Math.abs(sol.totalError - expectedTotalErr) < 1e-9, 'totalError must match calculateTotalError');
    assert.strictEqual(sol.selectedCount + sol.excludedCount, state.ingredients.length);
    assert.strictEqual(sol.preferenceEnabled, true);
    assert.ok(typeof sol.preferenceContribution === 'number' && Number.isFinite(sol.preferenceContribution));

    const maxActualAbsPct = Math.max(
      ...['calories', 'protein', 'carbs', 'fat'].map(m => Math.abs(outcome.result.combinedDeviations[m].percentage))
    );
    assert.ok(Math.abs(sol.maxIndividualDeviation.absPct - maxActualAbsPct) < 1e-9);

    // Preference disabled check
    state.weights.preference = 0;
    Optimization.solve({ preserveActuals: false });
    const solNoPref = getStatsForNerdsSnapshot(state).displaySolve.solution;
    assert.strictEqual(solNoPref.preferenceEnabled, false);
    assert.strictEqual(solNoPref.preferenceContribution, null);

    console.log('[PASS] [SFN-4] Nutritional Solution & Preference Contribution Diagnostics');
  }

  // ── [SFN-5] Failure Preservation, Counterfactual Isolation, Live Solving State & Non-Integral Timeout ──
  {
    resetTestState();
    const first = Optimization.solve({ preserveActuals: false });
    assert.ok(!first.errors && first.result);
    const seq1 = getStatsForNerdsSnapshot(state).displaySolve.solveSeq;
    const obj1 = first.result.objective;

    // Counterfactual solve (default captureTelemetry = false) must NOT pollute Stats for Nerds
    const probeState = JSON.parse(JSON.stringify(state));
    probeState.targets.calories = 1500;
    const probeRes = solveModel(probeState);
    assert.strictEqual(probeRes.feasible, true);
    const snapAfterProbe = getStatsForNerdsSnapshot(state);
    assert.strictEqual(snapAfterProbe.displaySolve.solveSeq, seq1, 'Counterfactual solve must not overwrite live telemetry');
    assert.strictEqual(snapAfterProbe.displaySolve.performance.bestObjective, obj1);

    // Live solving state
    recordSolveStarted();
    assert.strictEqual(getStatsForNerdsSnapshot(state).isSolving, true, 'isSolving must be true after recordSolveStarted');

    // Trigger pre-solve validation error -> latestFailed true AND preservedPreviousSolve retains solve #1!
    state.ingredients.forEach(ing => { ing.availability = 'out'; });
    const valFail = Optimization.solve({ preserveActuals: false });
    assert.ok(valFail.errors && valFail.errors.length > 0, 'All ingredients out triggers validation error');
    assert.strictEqual(getStatsForNerdsSnapshot(state).latestAttempt.performance.finalStatus, 'VALIDATION_ERROR');
    assert.strictEqual(getStatsForNerdsSnapshot(state).preservedPreviousSolve.solveSeq, seq1);

    // Trigger true MILP structural infeasibility (passes Validation, infeasible in MILP):
    // All 3 ingredients limited (cap <= 1 serv/day each), yet each meal needs >= 2 ingredients with minServings = 2.
    state.ingredients.forEach(ing => {
      ing.availability = 'limited';
      ing.minServings = 2;
      ing.maxServings = 5;
    });
    state.mealConstraints = { minIngredients: 2, maxIngredients: 4 };
    const failedOutcome = Optimization.solve({ preserveActuals: false });
    assert.ok(failedOutcome.errors && failedOutcome.errors.length > 0, 'Conflicting daily cap vs minServings must fail in solver');

    const failSnap = getStatsForNerdsSnapshot(state);
    assert.strictEqual(failSnap.isSolving, false);
    assert.strictEqual(failSnap.latestFailed, true);
    assert.strictEqual(failSnap.latestAttempt.isSuccess, false);
    assert.strictEqual(failSnap.latestAttempt.performance.finalStatus, 'INFEASIBLE');
    assert.ok(failSnap.preservedPreviousSolve !== null, 'Previous successful solve must be preserved');
    assert.strictEqual(failSnap.preservedPreviousSolve.solveSeq, seq1);
    assert.strictEqual(failSnap.displaySolve.performance.bestObjective, obj1);
    assert.ok(failSnap.displaySolve.solution !== null, 'Preserved solution diagnostics must remain intact');

    // Non-integral MILP timeout status classification
    const fakeBuilt = { model: { optimize: 'cost', opType: 'min', constraints: { a: { equal: 1 } }, variables: { x: { cost: 1, a: 1 } }, binaries: { x: 1 } }, prefCostByVar: {} };
    const fakeSolver = { lastSolvedModel: { isMinimization: true, messages: [], tableau: { precision: 1e-8, height: 2, width: 3, nVars: 1, density: () => 0.5, simplexIters: 4, branchAndCutIterations: 12, isIntegral: () => false } } };
    const nonIntegralTelem = collectSolveTelemetry({
      phase: 'solve',
      built: fakeBuilt,
      solverInstance: fakeSolver,
      raw: { feasible: true, bounded: true, result: 0.5 },
      result: { combinedTotals: {}, combinedDeviations: {} },
      timings: { modelBuildMs: 1, solveMs: 305, extractMs: 0, totalMs: 306 },
      customState: state
    });
    assert.strictEqual(nonIntegralTelem.performance.finalStatus, 'INCOMPLETE (NON-INTEGRAL TIMEOUT)');
    assert.strictEqual(nonIntegralTelem.isSuccess, false);

    recordSolveCompleted(nonIntegralTelem);
    assert.strictEqual(getStatsForNerdsSnapshot(state).preservedPreviousSolve.solveSeq, seq1, 'Non-integral timeout must preserve prior successful solve');

    console.log('[PASS] [SFN-5] Failure Preservation, Counterfactual Isolation & Non-Integral Timeout');
  }

  // ── [SFN-6] Grouped UI Rendering, Expandable Debug Drawer & Zero Sensitive Leaks ──
  {
    resetTestState();
    const dom = {
      'stats-for-nerds-section': makeMockElement(['section', 'collapsed']),
      'sfn-header-status': makeMockElement(['sfn-header-status']),
      'stats-for-nerds-body': makeMockElement(['card', 'sfn-card'])
    };
    dom['stats-for-nerds-section'].querySelector = (sel) => (sel === '.section-header' ? makeMockElement() : null);

    const prevDoc = global.document;
    global.document = {
      getElementById: (id) => dom[id] || null,
      querySelector: () => null,
      querySelectorAll: () => []
    };

    try {
      // Idle render
      UI.renderStatsForNerds();
      assert.strictEqual(dom['sfn-header-status'].textContent, 'IDLE');
      assert.ok(dom['stats-for-nerds-body'].innerHTML.includes('No optimization run recorded yet'));

      // Solving state render
      recordSolveStarted();
      UI.renderStatsForNerds({ solving: true });
      assert.strictEqual(dom['sfn-header-status'].textContent, 'SOLVING...');
      assert.ok(dom['stats-for-nerds-body'].innerHTML.includes('SOLVE IN PROGRESS'));

      // Completed optimal solve render
      const res = Optimization.solve({ preserveActuals: false });
      assert.ok(!res.errors && res.result);
      UI.renderStatsForNerds();
      assert.strictEqual(dom['sfn-header-status'].textContent, 'OPTIMAL');

      const htmlOut = dom['stats-for-nerds-body'].innerHTML;
      assert.ok(htmlOut.includes('data-sfn-group="specs"'));
      assert.ok(htmlOut.includes('data-sfn-group="dimensions"'));
      assert.ok(htmlOut.includes('data-sfn-group="config"'));
      assert.ok(htmlOut.includes('data-sfn-group="performance"'));
      assert.ok(htmlOut.includes('data-sfn-group="solution"'));
      assert.ok(htmlOut.includes('<details class="sfn-debug-details" id="sfn-debug-details">'));
      assert.ok(!htmlOut.includes('id="sfn-debug-details" open'), 'Debug Outputs drawer must start collapsed');

      // Unavailable vs real zero check in DOM output
      assert.ok(htmlOut.includes('Library Version</span><span class="sfn-v is-unavailable">Unavailable</span>'));
      assert.ok(htmlOut.includes('Presolve Time</span><span class="sfn-v is-unavailable">Unavailable</span>'));
      assert.ok(htmlOut.includes('Simplex Pivots</span><span class="sfn-v is-unavailable">Unavailable</span>'));
      assert.ok(htmlOut.includes('Incumbent Solutions</span><span class="sfn-v is-unavailable">Unavailable</span>'));

      // No sensitive secrets or localStorage dump in debug log
      assert.ok(!/password|api[_-]?key|token|localStorage/i.test(htmlOut), 'Debug output must not leak sensitive terms');

      // Subsequent MILP infeasibility failure preserves previous solve banner + shows error banner
      state.ingredients.forEach(ing => {
        ing.availability = 'limited';
        ing.minServings = 2;
        ing.maxServings = 5;
      });
      state.mealConstraints = { minIngredients: 2, maxIngredients: 4 };
      Optimization.solve({ preserveActuals: false });
      UI.renderStatsForNerds();
      assert.strictEqual(dom['sfn-header-status'].textContent, 'INFEASIBLE');
      const failHtml = dom['stats-for-nerds-body'].innerHTML;
      assert.ok(failHtml.includes('LATEST ATTEMPT FAILED'));
      assert.ok(failHtml.includes('PRESERVED LAST SUCCESSFUL SOLVE'));
      assert.ok(failHtml.includes('=== Latest Failed Attempt Debug ==='));
    } finally {
      global.document = prevDoc;
    }

    console.log('[PASS] [SFN-6] Grouped UI Rendering, Expandable Debug Drawer & Safety Checks');
  }

  resetTestState();
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' ALL STATS FOR NERDS TESTS PASSED (0 failures)                    ');
  console.log('═══════════════════════════════════════════════════════════════════\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runStatsForNerdsTestSuite();
}
