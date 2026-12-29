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
  DEFAULT_INGREDIENTS,
  DEFAULT_MAX_TOTAL_ERROR,
  DEFAULT_PREFERENCE_WEIGHT,
  ensureIngredientId
} from '../src/core/state.js';
import { Optimization, solveModel } from '../src/solver/solver.js';
import { buildDietMilpModel } from '../src/solver/solverModel.js';
import {
  resetSolverTelemetry,
  recordSolveStarted,
  getStatsForNerdsSnapshot,
  collectSolveTelemetry,
  computeRelativeGapFraction,
  recordSolveCompleted
} from '../src/solver/solverStats.js';
import { calculateTotalError } from '../src/core/nutrientError.js';
import { UI } from '../src/ui/render.js';

function resetTestState() {
  global.localStorage.clear();
  resetSolverTelemetry();
  state.targets = JSON.parse(JSON.stringify(DEFAULT_TARGETS));
  state.ingredients = JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
  state.ingredients.forEach(ing => ensureIngredientId(ing, state.ingredients));
  state.customFoods = [];
  state.actuals = {};
  state.eatenItems = {};
  state.result = null;
  state.maxTotalError = DEFAULT_MAX_TOTAL_ERROR;
  state.weights = {
    calories: 1.0,
    protein: 1.0,
    carbs: 0.5,
    fat: 0.5,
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
  // Part A: Pure Continuous LP problem (continuous non-mass/non-volume units so no semi-continuous 2g/2mL binaries are created)
  {
    resetTestState();
    state.ingredients.forEach(ing => { ing.unit = 'serving'; ing.minServings = 0; });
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

    assert.strictEqual(lpPerf.finalStatus, 'PROVEN_OPTIMAL');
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
    assert.strictEqual(lpPerf.simplexPivots, lpTab.telemetry.simplexPivots, 'simplexPivots must match tableau.telemetry.simplexPivots');
    assert.ok(lpPerf.simplexPivots > 0, 'LP solve must execute at least one simplex pivot');
    assert.strictEqual(lpPerf.feasibleIntegerSolutionsFound, 0, 'Pure LP has 0 B&C feasible integer solutions');
    assert.strictEqual(lpPerf.incumbentImprovements, 0, 'Pure LP has 0 B&C incumbent improvements');
    assert.strictEqual(lpPerf.incumbentSolutions, 0, 'incumbentSolutions alias must match incumbentImprovements');
    assert.strictEqual(lpPerf.cutsGenerated, 0);
    assert.strictEqual(lpPerf.cutsAccepted, 0);
    assert.strictEqual(lpPerf.cutConstraintsApplied, 0);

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
    assert.strictEqual(milpPerf.simplexPivots, milpTab.telemetry.simplexPivots);
    assert.ok(milpPerf.simplexPivots >= milpPerf.simplexLPSolves, 'simplexPivots must be >= simplexLPSolves');
    assert.strictEqual(milpPerf.feasibleIntegerSolutionsFound, milpTab.telemetry.feasibleIntegerSolutionsFound);
    assert.strictEqual(milpPerf.incumbentImprovements, milpTab.telemetry.incumbentImprovements);
    assert.strictEqual(milpPerf.incumbentSolutions, milpTab.telemetry.incumbentImprovements);
    assert.ok(milpPerf.feasibleIntegerSolutionsFound >= milpPerf.incumbentImprovements && milpPerf.incumbentImprovements >= 1);
    assert.strictEqual(milpPerf.cutsGenerated, 0, 'MIR cuts disabled and stubbed -> 0 cutsGenerated');
    assert.strictEqual(milpPerf.cutsAccepted, 0, 'MIR cuts disabled and stubbed -> 0 cutsAccepted');
    assert.strictEqual(milpPerf.cutConstraintsApplied, milpTab.telemetry.cutConstraintsApplied);
    assert.ok(milpPerf.cutConstraintsApplied >= 0, 'cutConstraintsApplied must be a non-negative count');
    assert.strictEqual(milpPerf.bestObjective, milpOutcome.result.objective);
    assert.ok(milpPerf.finalStatus === 'PROVEN_OPTIMAL' || milpPerf.finalStatus === 'OPTIMAL_WITHIN_TOLERANCE', `Unexpected MILP finalStatus: ${milpPerf.finalStatus}`);
    if (milpPerf.finalStatus === 'PROVEN_OPTIMAL') {
      assert.strictEqual(milpPerf.absoluteGap, 0);
    } else {
      assert.ok(milpPerf.absoluteGap <= PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE + 1e-9);
    }

    // Part C: Two-stage independent telemetry snapshots (via solveModel)
    const twoStageOutcome = solveModel(state, { twoStage: true, captureTelemetry: true });
    assert.ok(twoStageOutcome.feasible && twoStageOutcome.result && twoStageOutcome.twoStage?.enabled);
    const s1Tel = twoStageOutcome.twoStage.stage1?.telemetry;
    const s2Tel = twoStageOutcome.twoStage.stage2?.telemetry;
    assert.ok(s1Tel && typeof s1Tel.simplexPivots === 'number' && s1Tel.simplexPivots > 0, 'Stage 1 telemetry snapshot missing');
    assert.strictEqual(typeof twoStageOutcome.twoStage.stage1.simplexLPSolves, 'number', 'Stage 1 simplexLPSolves snapshot missing');
    if (twoStageOutcome.twoStage.stage2 && !twoStageOutcome.twoStage.stage2.skipped) {
      assert.ok(s2Tel && typeof s2Tel.simplexPivots === 'number' && s2Tel.simplexPivots >= 0, 'Stage 2 telemetry snapshot missing');
      assert.notStrictEqual(s1Tel, s2Tel, 'Stage 1 and Stage 2 telemetry snapshots must be independent');
      // Verify limitingStage === 'stage1' reports Stage 1 counters, not Stage 2 counters
      const s1Limited = collectSolveTelemetry({
        phase: 'solve',
        built: null,
        solverInstance: {
          lastSolvedModel: {
            isMinimization: true,
            messages: [],
            tableau: {
              precision: 1e-8, height: 2, width: 3, nVars: 1, density: () => 0.5,
              simplexIters: 99, branchAndCutIterations: 99, isIntegral: () => true,
              telemetry: { simplexPivots: 999, feasibleIntegerSolutionsFound: 9, incumbentImprovements: 8, cutsGenerated: 7, cutsAccepted: 6, cutConstraintsApplied: 55 }
            }
          }
        },
        raw: { feasible: true, result: 1 },
        result: null,
        timings: {},
        twoStageInfo: {
          enabled: true,
          limitingStage: 'stage1',
          stage1: {
            ...twoStageOutcome.twoStage.stage1,
            simplexLPSolves: 4,
            telemetry: { simplexPivots: 17, feasibleIntegerSolutionsFound: 2, incumbentImprovements: 1, cutsGenerated: 0, cutsAccepted: 0, cutConstraintsApplied: 6 }
          },
          stage2: twoStageOutcome.twoStage.stage2
        },
        overallClassification: {
          certification: 'FEASIBLE_TIMEOUT',
          isProvenOptimal: false,
          limitingStage: 'stage1',
          terminationReason: 'TIMEOUT'
        },
        customState: state
      });
      assert.strictEqual(s1Limited.performance.simplexLPSolves, 4);
      assert.strictEqual(s1Limited.performance.simplexPivots, 17);
      assert.strictEqual(s1Limited.performance.feasibleIntegerSolutionsFound, 2);
      assert.strictEqual(s1Limited.performance.incumbentImprovements, 1);
      assert.strictEqual(s1Limited.performance.incumbentSolutions, 1);
      assert.strictEqual(s1Limited.performance.cutsGenerated, 0);
      assert.strictEqual(s1Limited.performance.cutsAccepted, 0);
      assert.strictEqual(s1Limited.performance.cutConstraintsApplied, 6);
    }

    // Part D: Applying cut constraints (restoration/branching) never inflates cutsGenerated/cutsAccepted
    const cutTab = global.solver.lastSolvedModel.tableau;
    const prevCutGen = cutTab.telemetry.cutsGenerated;
    const prevCutAcc = cutTab.telemetry.cutsAccepted;
    const prevCutApp = cutTab.telemetry.cutConstraintsApplied;
    cutTab.addCutConstraints([]);
    assert.strictEqual(cutTab.telemetry.cutsGenerated, prevCutGen);
    assert.strictEqual(cutTab.telemetry.cutsAccepted, prevCutAcc);
    assert.strictEqual(cutTab.telemetry.cutConstraintsApplied, prevCutApp);

    // Part E: Missing tableau telemetry (e.g., mock solver) must report null, not 0
    const mockTel = collectSolveTelemetry({
      phase: 'solve',
      built: null,
      solverInstance: { lastSolvedModel: { isMinimization: true, messages: [], tableau: { precision: 1e-8, height: 2, width: 3, nVars: 1, density: () => 0.5, simplexIters: 3, branchAndCutIterations: 0, isIntegral: () => true } } },
      raw: { feasible: true, result: 0 },
      result: null,
      timings: {},
      customState: state
    });
    assert.strictEqual(mockTel.performance.simplexPivots, null);
    assert.strictEqual(mockTel.performance.feasibleIntegerSolutionsFound, null);
    assert.strictEqual(mockTel.performance.incumbentImprovements, null);
    assert.strictEqual(mockTel.performance.incumbentSolutions, null);
    assert.strictEqual(mockTel.performance.cutConstraintsApplied, null);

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
    // Two locked eaten ingredients cannot fit within maxIngredients = 1.
    state.ingredients.forEach(ing => {
      ing.availability = 'normal';
    });
    state.mealConstraints = { minIngredients: 1, maxIngredients: 1 };
    state.eatenItems = {
      [state.ingredients[0].id]: { plannedQuantity: 100, eatenQuantity: 100, lockQuantity: 100, isLocked: true, isCompleted: true },
      [state.ingredients[1].id]: { plannedQuantity: 103, eatenQuantity: 103, lockQuantity: 103, isLocked: true, isCompleted: true }
    };
    const failedOutcome = Optimization.solve({ preserveActuals: true });
    assert.ok(failedOutcome.errors && failedOutcome.errors.length > 0, 'Two locked ingredients with maxIngredients=1 must fail in solver');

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
      assert.ok(res.result.solveInfo.isOptimal, 'Default solve must reach optimal status');
      assert.ok(
        res.result.solveInfo.status === 'PROVEN_OPTIMAL' || res.result.solveInfo.status === 'OPTIMAL_WITHIN_TOLERANCE',
        `Unexpected solve status: ${res.result.solveInfo.status}`
      );
      UI.renderStatsForNerds();
      assert.strictEqual(dom['sfn-header-status'].textContent, res.result.solveInfo.status);

      const htmlOut = dom['stats-for-nerds-body'].innerHTML;
      assert.ok(htmlOut.includes('data-sfn-group="specs"'));
      assert.ok(htmlOut.includes('data-sfn-group="dimensions"'));
      assert.ok(htmlOut.includes('data-sfn-group="config"'));
      assert.ok(htmlOut.includes('data-sfn-group="performance"'));
      assert.ok(htmlOut.includes('data-sfn-group="solution"'));
      assert.ok(htmlOut.includes('<details class="sfn-debug-details" id="sfn-debug-details">'));
      assert.ok(!htmlOut.includes('id="sfn-debug-details" open'), 'Debug Outputs drawer must start collapsed');

      // Unavailable vs real count check in DOM output
      const domPerf = getStatsForNerdsSnapshot(state).displaySolve.performance;
      assert.ok(htmlOut.includes('Library Version</span><span class="sfn-v is-unavailable">Unavailable</span>'));
      assert.ok(htmlOut.includes('Presolve Time</span><span class="sfn-v is-unavailable">Unavailable</span>'));
      assert.ok(!htmlOut.includes('Simplex Pivots</span><span class="sfn-v is-unavailable">Unavailable</span>'));
      assert.ok(htmlOut.includes(`Feasible Integer Solutions</span><span class="sfn-v">${domPerf.feasibleIntegerSolutionsFound}</span>`));
      assert.ok(htmlOut.includes(`Incumbent Improvements</span><span class="sfn-v">${domPerf.incumbentImprovements}</span>`));
      assert.ok(htmlOut.includes(`Incumbent Solutions</span><span class="sfn-v">${domPerf.incumbentSolutions}</span>`));
      assert.ok(htmlOut.includes('Cuts Accepted</span><span class="sfn-v">0</span>'));
      assert.ok(htmlOut.includes(`Cut Constraints Applied</span><span class="sfn-v">${domPerf.cutConstraintsApplied}</span>`));

      // No sensitive secrets or localStorage dump in debug log
      assert.ok(!/password|api[_-]?key|token|localStorage/i.test(htmlOut), 'Debug output must not leak sensitive terms');

      // Subsequent MILP infeasibility failure preserves previous solve banner + shows error banner
      state.mealConstraints = { minIngredients: 1, maxIngredients: 1 };
      state.eatenItems = {
        [state.ingredients[0].id]: { plannedQuantity: 100, eatenQuantity: 100, lockQuantity: 100, isLocked: true, isCompleted: true },
        [state.ingredients[1].id]: { plannedQuantity: 103, eatenQuantity: 103, lockQuantity: 103, isLocked: true, isCompleted: true }
      };
      Optimization.solve({ preserveActuals: true });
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

  // ── [SFN-7] MILP Dual Bound, Termination Reason, Relative Gap & Regression Tests ──
  {
    // Helper to build telemetry from a real vendor solver model run
    const runVendorMilpTelemetry = (model) => {
      const raw = global.solver.Solve(model);
      const built = { model, prefCostByVar: {} };
      return {
        raw,
        tab: global.solver.lastSolvedModel.tableau,
        telem: collectSolveTelemetry({
          phase: 'solve',
          built,
          solverInstance: global.solver,
          raw,
          result: raw?.feasible ? { combinedTotals: {}, combinedDeviations: {} } : null,
          timings: { modelBuildMs: 0, solveMs: 1, extractMs: 0, totalMs: 1 },
          customState: state
        })
      };
    };

    // 7A. Exact reproduction: root LP gap 0.0285% (1.529353 vs 1.528917), tree exhausted -> proven OPTIMAL with 0% final gap
    {
      const { raw, tab, telem } = runVendorMilpTelemetry({
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 0.0001, timeout: 5000 },
        constraints: { c1: { min: 1 }, c2: { min: 0.5 } },
        variables: {
          a: { cost: 1.528481, c1: 1 },
          b: { cost: 0.000872, c2: 1 }
        },
        binaries: { b: 1 }
      });
      assert.strictEqual(raw.feasible, true);
      assert.strictEqual(raw.result, 1.529353);
      assert.strictEqual(tab.terminationReason, 'TREE_EXHAUSTED');
      assert.strictEqual(tab.remainingOpenNodes, 0);
      assert.strictEqual(telem.performance.finalStatus, 'PROVEN_OPTIMAL');
      assert.strictEqual(telem.performance.solverTerminationReason, 'TREE_EXHAUSTED');
      assert.strictEqual(telem.performance.bestObjective, 1.529353);
      assert.strictEqual(telem.performance.bestBound, 1.529353);
      assert.strictEqual(telem.performance.absoluteGap, 0);
      assert.strictEqual(telem.performance.relativeGap, 0);
      assert.strictEqual(telem.performance.rootLpBound, 1.528917);
      assert.strictEqual(telem.performance.rootRelativeGap.toFixed(4), '0.0285');
      assert.ok(telem.debug.terminationReason.includes('exhausted search tree'));
    }

    // 7B. Early termination within MIP gap tolerance (nonzero remaining gap <= tolerance, open nodes > 0)
    {
      // Construct a multi-variable knapsack/set-cover MILP where root LP gives an integer incumbent
      // only after branching, leaving open nodes within a generous tolerance (e.g. 20%).
      // min 10*x + 2*y1 + 2*y2 + 2*y3 + 2*y4
      // s.t. x >= 1, y1+y2+y3+y4 >= 1.5 (all binary, so root LP = 10 + 3 = 13, IP = 10 + 4 = 14, gap = 1/14 = 7.14% <= 20%)
      const { tab, telem } = runVendorMilpTelemetry({
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 0.20, timeout: 5000 },
        constraints: { c1: { min: 1 }, c2: { min: 1.5 } },
        variables: {
          x: { cost: 10, c1: 1 },
          y1: { cost: 2, c2: 1 },
          y2: { cost: 2, c2: 1 },
          y3: { cost: 2, c2: 1 },
          y4: { cost: 2, c2: 1 }
        },
        binaries: { y1: 1, y2: 1, y3: 1, y4: 1 }
      });
      assert.strictEqual(tab.terminationReason, 'GAP_TOLERANCE_SATISFIED');
      assert.ok(tab.remainingOpenNodes > 0, 'Early gap termination should leave open nodes');
      assert.strictEqual(telem.performance.finalStatus, 'OPTIMAL_WITHIN_TOLERANCE');
      assert.strictEqual(telem.performance.solverTerminationReason, 'GAP_TOLERANCE_SATISFIED');
      assert.strictEqual(telem.performance.bestObjective, 14);
      assert.strictEqual(telem.performance.bestBound, 13);
      assert.ok(telem.performance.relativeGap > 0 && telem.performance.relativeGap <= 20.0);
      assert.ok(telem.debug.terminationReason.includes('within MIP gap tolerance'));
    }

    // 7C. Timeout with an unresolved gap (even when isIntegral === true and solveMs < timeoutMs)
    {
      const fakeBuilt = {
        model: {
          optimize: 'cost',
          opType: 'min',
          options: { tolerance: 0.0001, timeout: 300 },
          constraints: { a: { equal: 1 } },
          variables: { x: { cost: 1, a: 1 } },
          binaries: { x: 1 }
        },
        prefCostByVar: {}
      };
      const fakeTimeoutSolver = {
        lastSolvedModel: {
          isMinimization: true,
          tolerance: 0.0001,
          timeout: 300,
          messages: [],
          tableau: {
            precision: 1e-8,
            height: 2,
            width: 3,
            nVars: 1,
            density: () => 0.5,
            simplexIters: 40,
            branchAndCutIterations: 40,
            remainingOpenNodes: 12,
            hasIncumbent: true,
            incumbentValue: 1.529353,
            rootLpBound: 1.528917,
            bestBound: 1.529000,
            terminationReason: 'TIMEOUT',
            isIntegral: () => true
          }
        }
      };
      const timeoutTelem = collectSolveTelemetry({
        phase: 'solve',
        built: fakeBuilt,
        solverInstance: fakeTimeoutSolver,
        raw: { feasible: true, bounded: true, isIntegral: true, result: 1.529353 },
        result: { combinedTotals: {}, combinedDeviations: {} },
        // Deliberately below 300 ms to prove telemetry trusts explicit TIMEOUT rather than clock heuristic
        timings: { modelBuildMs: 1, solveMs: 299.4, extractMs: 0, totalMs: 300.4 },
        customState: state
      });
      assert.strictEqual(timeoutTelem.performance.finalStatus, 'FEASIBLE (TIMEOUT / NON-OPTIMAL)');
      assert.strictEqual(timeoutTelem.performance.solverTerminationReason, 'TIMEOUT');
      assert.strictEqual(timeoutTelem.performance.remainingOpenNodes, 12);
      assert.strictEqual(timeoutTelem.performance.bestBound, 1.529000);
      assert.strictEqual(timeoutTelem.performance.rootLpBound, 1.528917);
      assert.ok(timeoutTelem.performance.relativeGap > 0.01);
      assert.ok(timeoutTelem.performance.rootRelativeGap > timeoutTelem.performance.relativeGap);
    }

    // 7C-bis. Real vendor timeout via huge branching model with tiny timeout (1 ms)
    {
      const vars = {};
      const bins = {};
      for (let k = 0; k < 18; k++) {
        vars[`y_${k}`] = { cost: 1 + (k % 3) * 0.01, cap: 1 };
        bins[`y_${k}`] = 1;
      }
      const { tab, telem } = runVendorMilpTelemetry({
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 0.0001, timeout: 1 },
        constraints: { cap: { min: 9.5 } },
        variables: vars,
        binaries: bins
      });
      assert.ok(tab.terminationReason === 'TIMEOUT' || tab.terminationReason === 'TIMEOUT_NO_INCUMBENT', `Expected real timeout, got ${tab.terminationReason}`);
      assert.notStrictEqual(telem.performance.finalStatus, 'OPTIMAL');
      assert.ok(tab.remainingOpenNodes > 0, 'Timed-out solve must report remaining open nodes');
    }

    // 7D. Negative & zero objectives (min & max)
    {
      // Negative minimization: min -10*a - 3*b, s.t. a <= 1, b <= 0.5 (b binary)
      // LP = -11.5, IP = -10, tree exhausted -> final bound = -10, gap = 0, root gap = 15%
      const negMin = runVendorMilpTelemetry({
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 0.0001, timeout: 5000 },
        constraints: { c1: { max: 1 }, c2: { max: 0.5 } },
        variables: { a: { cost: -10, c1: 1 }, b: { cost: -3, c2: 1 } },
        binaries: { b: 1 }
      });
      assert.strictEqual(negMin.raw.result, -10);
      assert.strictEqual(negMin.tab.terminationReason, 'TREE_EXHAUSTED');
      assert.strictEqual(negMin.telem.performance.bestBound, -10);
      assert.strictEqual(negMin.telem.performance.rootLpBound, -11.5);
      assert.strictEqual(negMin.telem.performance.relativeGap, 0);
      assert.ok(Math.abs(negMin.telem.performance.rootRelativeGap - 15) < 1e-6);

      // Negative minimization early stop (fixed sign bug): root LP = -11.5, IP = -10, gap = 15% <= 20%
      const negEarly = runVendorMilpTelemetry({
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 0.20, timeout: 5000 },
        constraints: { c1: { max: 1 }, c2: { max: 1.5 } },
        variables: {
          a: { cost: -10, c1: 1 },
          b1: { cost: -2, c2: 1 },
          b2: { cost: -2, c2: 1 },
          b3: { cost: -2, c2: 1 },
          b4: { cost: -2, c2: 1 }
        },
        binaries: { b1: 1, b2: 1, b3: 1, b4: 1 }
      });
      assert.strictEqual(negEarly.tab.terminationReason, 'GAP_TOLERANCE_SATISFIED');
      assert.strictEqual(negEarly.telem.performance.finalStatus, 'OPTIMAL_WITHIN_TOLERANCE');
      assert.ok(negEarly.telem.performance.relativeGap <= 20.0);
      assert.ok(negEarly.tab.remainingOpenNodes > 0);

      // Maximization with positive objective: max 1.528481*a + 0.000872*b, a <= 1, b <= 1.5, b int
      const maxPos = runVendorMilpTelemetry({
        optimize: 'profit',
        opType: 'max',
        options: { tolerance: 0.0001, timeout: 5000 },
        constraints: { c1: { max: 1 }, c2: { max: 1.5 } },
        variables: { a: { profit: 1.528481, c1: 1 }, b: { profit: 0.000872, c2: 1 } },
        ints: { b: 1 }
      });
      assert.strictEqual(maxPos.raw.result, 1.529353);
      assert.strictEqual(maxPos.tab.terminationReason, 'TREE_EXHAUSTED');
      assert.strictEqual(maxPos.telem.performance.bestBound, 1.529353);
      assert.strictEqual(maxPos.telem.performance.rootLpBound, 1.529789);
      assert.strictEqual(maxPos.telem.performance.relativeGap, 0);
      assert.strictEqual(maxPos.telem.performance.rootRelativeGap.toFixed(4), '0.0285');

      // Zero objective MILP
      const zeroObj = runVendorMilpTelemetry({
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 0.0001, timeout: 5000 },
        constraints: { c1: { equal: 1 } },
        variables: { a: { cost: 0, c1: 1 }, b: { cost: 0, c1: 2 } },
        binaries: { a: 1, b: 1 }
      });
      assert.strictEqual(zeroObj.raw.result, 0);
      assert.strictEqual(zeroObj.tab.terminationReason, 'ROOT_INTEGRAL');
      assert.strictEqual(zeroObj.telem.performance.finalStatus, 'PROVEN_OPTIMAL');
      assert.strictEqual(zeroObj.telem.performance.bestBound, 0);
      assert.strictEqual(zeroObj.telem.performance.relativeGap, 0);

      // Zero incumbent with nonzero bound uses bound denominator (no NaN/null)
      assert.strictEqual(computeRelativeGapFraction(0, -0.5, 0.5), 1.0);
      assert.strictEqual(computeRelativeGapFraction(0, 0, 0), 0);
    }

    // 7E. Infeasible MILP & never claim OPTIMAL solely from integrality when gap > tolerance
    {
      const infeas = runVendorMilpTelemetry({
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 0.0001, timeout: 5000 },
        constraints: { c1: { equal: 0.5 } },
        variables: { a: { cost: 1, c1: 1 } },
        binaries: { a: 1 }
      });
      assert.strictEqual(infeas.raw.feasible, false);
      assert.strictEqual(infeas.tab.terminationReason, 'INFEASIBLE');
      assert.strictEqual(infeas.telem.performance.finalStatus, 'INFEASIBLE');

      // Defensive check: if GAP_TOLERANCE_SATISFIED reports gap > tolerance, do NOT claim OPTIMAL
      const badGapSolver = {
        lastSolvedModel: {
          isMinimization: true,
          tolerance: 0.0001,
          timeout: 300,
          messages: [],
          tableau: {
            precision: 1e-8, height: 2, width: 3, nVars: 1, density: () => 0.5,
            simplexIters: 5, branchAndCutIterations: 5, remainingOpenNodes: 2,
            hasIncumbent: true, incumbentValue: 1.529353, rootLpBound: 1.528917, bestBound: 1.528917,
            terminationReason: 'GAP_TOLERANCE_SATISFIED', isIntegral: () => true
          }
        }
      };
      const badGapTelem = collectSolveTelemetry({
        phase: 'solve',
        built: { model: { optimize: 'cost', opType: 'min', constraints: { a: { equal: 1 } }, variables: { x: { cost: 1, a: 1 } }, binaries: { x: 1 } }, prefCostByVar: {} },
        solverInstance: badGapSolver,
        raw: { feasible: true, bounded: true, isIntegral: true, result: 1.529353 },
        result: { combinedTotals: {}, combinedDeviations: {} },
        timings: { modelBuildMs: 0, solveMs: 5, extractMs: 0, totalMs: 5 },
        customState: state
      });
      assert.strictEqual(badGapTelem.performance.finalStatus, 'FEASIBLE (SUBOPTIMAL)');

      // Unknown termination reason with integral solution & gap > tolerance -> UNPROVEN OPTIMALITY
      const noReasonSolver = {
        lastSolvedModel: {
          ...badGapSolver.lastSolvedModel,
          tableau: { ...badGapSolver.lastSolvedModel.tableau, terminationReason: null }
        }
      };
      const noReasonTelem = collectSolveTelemetry({
        phase: 'solve',
        built: { model: { optimize: 'cost', opType: 'min', constraints: { a: { equal: 1 } }, variables: { x: { cost: 1, a: 1 } }, binaries: { x: 1 } }, prefCostByVar: {} },
        solverInstance: noReasonSolver,
        raw: { feasible: true, bounded: true, isIntegral: true, result: 1.529353 },
        result: { combinedTotals: {}, combinedDeviations: {} },
        timings: { modelBuildMs: 0, solveMs: 5, extractMs: 0, totalMs: 5 },
        customState: state
      });
      assert.strictEqual(noReasonTelem.performance.finalStatus, 'FEASIBLE (UNPROVEN OPTIMALITY)');
    }

    // 7F. UI distinguishes Root LP Relaxation Gap vs Final MIP Optimality Gap
    {
      const dom = {
        'stats-for-nerds-section': makeMockElement(['section']),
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
        const { telem } = runVendorMilpTelemetry({
          optimize: 'cost',
          opType: 'min',
          options: { tolerance: 0.0001, timeout: 5000 },
          constraints: { c1: { min: 1 }, c2: { min: 0.5 } },
          variables: { a: { cost: 1.528481, c1: 1 }, b: { cost: 0.000872, c2: 1 } },
          binaries: { b: 1 }
        });
        recordSolveCompleted(telem);
        UI.renderStatsForNerds();
        const htmlOut = dom['stats-for-nerds-body'].innerHTML;
        assert.ok(htmlOut.includes('Root LP Relaxation Bound'), 'UI must display Root LP Relaxation Bound');
        assert.ok(htmlOut.includes('Root LP Relaxation Gap'), 'UI must display Root LP Relaxation Gap');
        assert.ok(htmlOut.includes('Final Dual Bound'), 'UI must display Final Dual Bound');
        assert.ok(htmlOut.includes('Final MIP Optimality Gap'), 'UI must display Final MIP Optimality Gap');
        assert.ok(htmlOut.includes('Solver Exit Reason'), 'UI must display Solver Exit Reason');
        assert.ok(htmlOut.includes('0.0285%'), 'UI must show root LP gap 0.0285%');
        assert.ok(htmlOut.includes('0.0000%'), 'UI must show final proven gap 0.0000%');
        assert.ok(htmlOut.includes('TREE_EXHAUSTED'), 'UI must display TREE_EXHAUSTED exit reason');
      } finally {
        global.document = prevDoc;
      }
    }

    console.log('[PASS] [SFN-7] MILP Dual Bound, Termination Reason & Gap Regression Tests');
  }

  // ── [SFN-8] Hybrid Diving -> Best-Bound Search, Non-Integral Timeout Rejection & Timeout Config ──
  {
    const ingredientsPath = path.resolve(__dirname, '../ingredients.json');
    const realData = JSON.parse(fs.readFileSync(ingredientsPath, 'utf8'));
    const realState = {
      ingredients: realData.ingredients,
      targets: structuredClone(DEFAULT_TARGETS),
      targetModes: {},
      weights: realData.weights,
      penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
      mealConstraints: realData.mealConstraints,
      customFoods: realData.customFoods || [],
      actuals: {},
      eatenItems: {}
    };

    // 8A. Hybrid search finds an integer incumbent early & continues best-bound dual improvement on the 561-var model
    const realOutcome = solveModel(realState, { timeout: 1000, captureTelemetry: true });
    assert.strictEqual(realOutcome.feasible, true, 'Hybrid search must find a valid integer incumbent within 1000 ms');
    assert.ok(realOutcome.result !== null, 'Valid integer incumbent must be extracted');
    assert.strictEqual(realOutcome.terminationReason, 'TIMEOUT');

    const realTab = global.solver.lastSolvedModel.tableau;
    const realSnap = getStatsForNerdsSnapshot(realState).displaySolve;
    const realPerf = realSnap.performance;
    assert.strictEqual(realTab.isIntegral(), true, 'Returned incumbent on timeout must be strictly integral');
    assert.strictEqual(realPerf.searchStrategy, 'HYBRID_DIVING_BEST_BOUND');
    assert.strictEqual(realPerf.finalStatus, 'FEASIBLE (TIMEOUT / NON-OPTIMAL)');
    assert.strictEqual(realPerf.solverTerminationReason, 'TIMEOUT');
    assert.ok(realPerf.firstIncumbentNode !== null && realPerf.firstIncumbentNode <= 50, `Expected early incumbent, got node ${realPerf.firstIncumbentNode}`);
    assert.ok(realPerf.branchAndBoundNodes > realPerf.firstIncumbentNode, 'Best-bound phase must continue exploring after first incumbent');
    assert.ok(realPerf.bestBound > realPerf.rootLpBound, `Expected dual bound to tighten past root LP (${realPerf.bestBound} vs ${realPerf.rootLpBound})`);
    assert.ok(realPerf.bestBound <= realPerf.bestObjective + 1e-8, 'Global dual bound must remain valid (<= incumbent for minimization)');
    assert.ok(realPerf.relativeGap > 0 && realPerf.relativeGap < realPerf.rootRelativeGap, 'Tightened dual bound must shrink gap below root LP gap');
    // Verify all discrete planned items are strictly integral
    (realOutcome.result.items || []).forEach(item => {
      if (item.quantityMode === 'discrete') {
        assert.ok(Math.abs(item.servings - Math.round(item.servings)) <= 1e-5, `Discrete item ${item.name} must have integer servings`);
      }
    });

    // 8B. Timeout WITHOUT incumbent (TIMEOUT_NO_INCUMBENT) is strictly rejected & preserves previous valid meal plan
    resetTestState();
    const goodOutcome = Optimization.solve({ preserveActuals: false });
    assert.ok(!goodOutcome.errors && goodOutcome.result);
    const savedGoodObj = goodOutcome.result.objective;
    const savedGoodSeq = getStatsForNerdsSnapshot(state).displaySolve.solveSeq;

    const origSolve = global.solver.Solve;
    const origLastSolved = global.solver.lastSolvedModel;
    try {
      global.solver.Solve = () => {
        global.solver.lastSolvedModel = {
          isMinimization: true,
          tolerance: 0.0001,
          timeout: 50,
          messages: [],
          tableau: {
            precision: 1e-8,
            height: 2,
            width: 3,
            nVars: 1,
            density: () => 0.5,
            simplexIters: 20,
            branchAndCutIterations: 20,
            remainingOpenNodes: 15,
            firstIncumbentNode: null,
            firstIncumbentMs: null,
            searchStrategy: 'HYBRID_DIVING_BEST_BOUND',
            hasIncumbent: false,
            incumbentValue: null,
            rootLpBound: -0.33772,
            bestBound: -0.33188,
            terminationReason: 'TIMEOUT_NO_INCUMBENT',
            isIntegral: () => false
          }
        };
        // Simulate legacy raw response with feasible=true on a fractional LP node
        return { feasible: true, bounded: true, result: -0.33188 };
      };
      // Trigger on a model that contains discrete/binary variables
      state.ingredients.push({
        id: 'EGG_TO', name: 'Egg Timeout Test', servingSize: 50, unit: 'g',
        calories: 72, protein: 6.3, carbs: 0.4, fat: 4.8,
        minServings: 0, maxServings: 4, quantityMode: 'discrete',
        availability: 'normal', preference: 'neutral'
      });
      const toOutcome = Optimization.solve({ preserveActuals: false, timeout: 50 });
      assert.ok(toOutcome.errors && toOutcome.errors.length > 0, 'TIMEOUT_NO_INCUMBENT must return an error');
      assert.strictEqual(toOutcome.result, undefined, 'TIMEOUT_NO_INCUMBENT must not return a meal plan');
      assert.strictEqual(state.result.objective, savedGoodObj, 'Previous valid state.result must be preserved');

      const toSnap = getStatsForNerdsSnapshot(state);
      assert.strictEqual(toSnap.latestFailed, true);
      assert.strictEqual(toSnap.latestAttempt.performance.finalStatus, 'INCOMPLETE (NON-INTEGRAL TIMEOUT)');
      assert.strictEqual(toSnap.latestAttempt.performance.solverTerminationReason, 'TIMEOUT_NO_INCUMBENT');
      assert.strictEqual(toSnap.latestAttempt.performance.bestObjective, null, 'Fractional LP objective must not be reported as incumbent');
      assert.strictEqual(toSnap.latestAttempt.performance.relativeGap, null);
      assert.strictEqual(toSnap.preservedPreviousSolve.solveSeq, savedGoodSeq, 'Previous successful telemetry must be preserved');

      // Direct solveModel check
      const directRes = solveModel(state, { timeout: 50, captureTelemetry: false });
      assert.strictEqual(directRes.feasible, false);
      assert.strictEqual(directRes.result, null);
      assert.strictEqual(directRes.raw, null);
      assert.strictEqual(directRes.terminationReason, 'TIMEOUT_NO_INCUMBENT');
    } finally {
      global.solver.Solve = origSolve;
      global.solver.lastSolvedModel = origLastSolved;
    }

    // 8C. Configurable timeout defaults to 1000 ms and stays independent of MIP gap tolerance
    resetTestState();
    const defaultBuilt = buildDietMilpModel(state);
    assert.strictEqual(defaultBuilt.model.options.timeout, 1000, 'Default solver timeout must be 1000 ms');
    assert.strictEqual(defaultBuilt.model.options.tolerance, 0.0001, 'MIP gap tolerance must remain 0.0001 independent of timeout');
    const customBuilt = buildDietMilpModel(state, { timeout: 2500, tolerance: 0.002 });
    assert.strictEqual(customBuilt.model.options.timeout, 2500);
    assert.strictEqual(customBuilt.model.options.tolerance, 0.002);

    const stateOverrideOutcome = solveModel({ ...state, solverTimeoutMs: 750 }, { captureTelemetry: true });
    assert.strictEqual(stateOverrideOutcome.feasible, true);
    assert.strictEqual(getStatsForNerdsSnapshot(state).displaySolve.specs.configuredTimeoutMs, 750);

    console.log('[PASS] [SFN-8] Hybrid Diving->Best-Bound, Timeout Rejection & Config Tests');
  }

  resetTestState();
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' ALL STATS FOR NERDS TESTS PASSED (0 failures)                    ');
  console.log('═══════════════════════════════════════════════════════════════════\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runStatsForNerdsTestSuite();
}
