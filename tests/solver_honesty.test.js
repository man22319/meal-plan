import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const vendorSolverPath = path.resolve(__dirname, '../src/vendor/solver.js');
const vendorSrc = fs.readFileSync(vendorSolverPath, 'utf8');

function createFreshSolver() {
  const win = {};
  const ctx = {
    window: win,
    performance,
    Date,
    Math,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Error,
    JSON,
    RegExp,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    console
  };
  vm.createContext(ctx);
  vm.runInContext(vendorSrc, ctx, { filename: 'src/vendor/solver.js' });
  return win.solver;
}

// Install global solver before importing app modules
globalThis.solver = createFreshSolver();
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { solver: globalThis.solver };
}

const { state, DEFAULT_TARGETS, DEFAULT_TARGET_MODES } = await import('../src/core/state.js');
const { PRECISION } = await import('../src/core/precision.js');
const {
  solveModel,
  Optimization
} = await import('../src/solver/solver.js');
const { executeMilpSolve, verifyRawIntegrality } = await import('../src/solver/solverExecution.js');
const {
  collectSolveTelemetry,
  resetSolverTelemetry
} = await import('../src/solver/solverStats.js');
const { formatSolveStatusLine } = await import('../src/ui/resultsSection.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    console.error(`[FAIL] ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('═══════════════════════════════════════════════════════════════════');
console.log(' RUNNING SOLVER HONESTY & CORRECTNESS TEST SUITE');
console.log('═══════════════════════════════════════════════════════════════════\n');

// 1. Toy MILPs with known optimum: minimization, negative optimum, positive optimum
test('Toy MILP: positive minimization optimum', () => {
  const s = createFreshSolver();
  const raw = s.Solve({
    optimize: 'cost',
    opType: 'min',
    options: { tolerance: 1e-4, absTolerance: PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE, timeout: 5000 },
    constraints: { c1: { min: 1 }, c2: { min: 0.5 } },
    variables: {
      a: { cost: 3, c1: 1 },
      b: { cost: 5, c2: 1 }
    },
    binaries: { b: 1 }
  });
  assert.strictEqual(raw.feasible, true);
  assert.strictEqual(raw.isIntegral, true);
  assert.strictEqual(raw.result, 8);
  const tab = s.lastSolvedModel.tableau;
  assert.strictEqual(tab.bestBound, 8);
  assert.strictEqual(tab.absoluteGap, 0);
  assert.strictEqual(tab.relativeGapSym, 0);
  assert.strictEqual(tab.lostBound, null);
  assert.ok(['TREE_EXHAUSTED', 'GAP_TOLERANCE_SATISFIED', 'ROOT_INTEGRAL'].includes(tab.terminationReason));
});

test('Toy MILP: negative minimization optimum', () => {
  const s = createFreshSolver();
  const raw = s.Solve({
    optimize: 'cost',
    opType: 'min',
    options: { tolerance: 1e-4, absTolerance: PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE, timeout: 5000 },
    constraints: { c1: { max: 1 }, c2: { max: 0.5 } },
    variables: {
      a: { cost: -10, c1: 1 },
      b: { cost: -3, c2: 1 }
    },
    binaries: { b: 1 }
  });
  assert.strictEqual(raw.feasible, true);
  assert.strictEqual(raw.isIntegral, true);
  assert.strictEqual(raw.result, -10);
  const tab = s.lastSolvedModel.tableau;
  assert.strictEqual(tab.bestBound, -10);
  assert.strictEqual(tab.absoluteGap, 0);
  assert.strictEqual(tab.relativeGapSym, 0);
  assert.ok(Math.abs(tab.rootRelativeGapSym - (1.5 / 11.5)) < 1e-9);
});

test('Toy MILP: positive maximization optimum', () => {
  const s = createFreshSolver();
  const raw = s.Solve({
    optimize: 'profit',
    opType: 'max',
    options: { tolerance: 1e-4, absTolerance: PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE, timeout: 5000 },
    constraints: { c1: { max: 1 }, c2: { max: 1.5 } },
    variables: {
      a: { profit: 4, c1: 1 },
      b: { profit: 7, c2: 1 }
    },
    ints: { b: 1 }
  });
  assert.strictEqual(raw.feasible, true);
  assert.strictEqual(raw.isIntegral, true);
  assert.strictEqual(raw.result, 11);
  const tab = s.lastSolvedModel.tableau;
  assert.strictEqual(tab.bestBound, 11);
  assert.strictEqual(tab.absoluteGap, 0);
  assert.strictEqual(tab.relativeGapSym, 0);
});

// 2. Bound inversion injected into telemetry -> NUMERICAL_FAILURE, never OPTIMAL
test('Telemetry: injected bound inversion yields NUMERICAL_FAILURE, never OPTIMAL', () => {
  const s = createFreshSolver();
  const fakeSolver = {
    computeMipGap: s.computeMipGap,
    lastSolvedModel: {
      isMinimization: true,
      tolerance: 1e-4,
      absTolerance: PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE,
      timeout: 1000,
      messages: [],
      tableau: {
        precision: 1e-8,
        height: 2,
        width: 3,
        nVars: 1,
        density: () => 0.5,
        simplexIters: 5,
        branchAndCutIterations: 5,
        remainingOpenNodes: 0,
        hasIncumbent: true,
        incumbentValue: 1.0,
        rootLpBound: 0.9,
        bestBound: 1.05, // Inverted past incumbent!
        terminationReason: 'TREE_EXHAUSTED',
        isIntegral: () => true
      }
    }
  };
  const built = {
    model: {
      optimize: 'cost',
      opType: 'min',
      options: { tolerance: 1e-4, absTolerance: PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE, timeout: 1000 },
      constraints: { c: { equal: 1 } },
      variables: { x: { cost: 1, c: 1 } },
      binaries: { x: 1 }
    },
    prefCostByVar: {}
  };
  const telem = collectSolveTelemetry({
    phase: 'solve',
    built,
    solverInstance: fakeSolver,
    raw: { feasible: true, bounded: true, isIntegral: true, result: 1.0 },
    result: { combinedTotals: {}, combinedDeviations: {} },
    timings: { modelBuildMs: 0, solveMs: 5, extractMs: 0, totalMs: 5 },
    customState: state
  });
  assert.strictEqual(telem.performance.finalStatus, 'NUMERICAL_FAILURE');
  assert.notStrictEqual(telem.performance.finalStatus, 'OPTIMAL');
  assert.strictEqual(telem.performance.gapInverted, true);
  assert.strictEqual(telem.performance.noise, false);
  assert.ok(telem.performance.absoluteGap < 0, `Expected negative unclamped absoluteGap, got ${telem.performance.absoluteGap}`);
  assert.strictEqual(telem.isSuccess, false);
});

test('Telemetry: tiny inversion within 1e-7*max(1,|z|) sets gap=0 and noise=true', () => {
  const s = createFreshSolver();
  const fakeSolver = {
    computeMipGap: s.computeMipGap,
    lastSolvedModel: {
      isMinimization: true,
      tolerance: 1e-4,
      absTolerance: PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE,
      timeout: 1000,
      messages: [],
      tableau: {
        precision: 1e-8,
        height: 2,
        width: 3,
        nVars: 1,
        density: () => 0.5,
        simplexIters: 5,
        branchAndCutIterations: 5,
        remainingOpenNodes: 0,
        hasIncumbent: true,
        incumbentValue: 1.0,
        rootLpBound: 0.9,
        bestBound: 1.0 + 1e-9, // Within noise tolerance
        terminationReason: 'TREE_EXHAUSTED',
        isIntegral: () => true
      }
    }
  };
  const built = {
    model: {
      optimize: 'cost',
      opType: 'min',
      options: { tolerance: 1e-4, absTolerance: PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE, timeout: 1000 },
      constraints: { c: { equal: 1 } },
      variables: { x: { cost: 1, c: 1 } },
      binaries: { x: 1 }
    },
    prefCostByVar: {}
  };
  const telem = collectSolveTelemetry({
    phase: 'solve',
    built,
    solverInstance: fakeSolver,
    raw: { feasible: true, bounded: true, isIntegral: true, result: 1.0 },
    result: { combinedTotals: {}, combinedDeviations: {} },
    timings: { modelBuildMs: 0, solveMs: 5, extractMs: 0, totalMs: 5 },
    customState: state
  });
  assert.strictEqual(telem.performance.finalStatus, 'PROVEN_OPTIMAL');
  assert.strictEqual(telem.performance.absoluteGap, 0);
  assert.strictEqual(telem.performance.noise, true);
  assert.strictEqual(telem.performance.gapInverted, false);
});

// 2b. Missing tableau for MILP defaults isIntegral to false in telemetry (fail closed)
test('Telemetry: missing tableau for MILP defaults isIntegral to false', () => {
  const s = createFreshSolver();
  const fakeSolver = { computeMipGap: s.computeMipGap, lastSolvedModel: null };
  const built = {
    model: {
      optimize: 'cost',
      opType: 'min',
      constraints: { c: { equal: 1 } },
      variables: { x: { cost: 1, c: 1 } },
      binaries: { x: 1 }
    },
    prefCostByVar: {}
  };
  const telem = collectSolveTelemetry({
    phase: 'solve',
    built,
    solverInstance: fakeSolver,
    raw: { feasible: true, bounded: true, result: 1.0 }, // no isIntegral property
    result: null,
    timings: { modelBuildMs: 0, solveMs: 5, extractMs: 0, totalMs: 5 },
    customState: state
  });
  assert.strictEqual(telem.performance.isIntegral, false);
  assert.notStrictEqual(telem.performance.finalStatus, 'OPTIMAL');
  assert.strictEqual(telem.isSuccess, false);
});

// 2c. Telemetry tolerance fields no longer mislabel tab.precision
test('Telemetry: feasibility/integrality tolerances are real app values, not tab.precision', () => {
  const s = createFreshSolver();
  const fakeSolver = {
    computeMipGap: s.computeMipGap,
    lastSolvedModel: {
      isMinimization: true,
      tolerance: 1e-4,
      absTolerance: 1e-3,
      timeout: 1000,
      messages: [],
      tableau: {
        precision: 1e-8,
        height: 2,
        width: 3,
        nVars: 1,
        density: () => 0.5,
        hasIncumbent: true,
        incumbentValue: 1,
        bestBound: 1,
        terminationReason: 'ROOT_INTEGRAL',
        isIntegral: () => true
      }
    }
  };
  const telem = collectSolveTelemetry({
    phase: 'solve',
    built: {
      model: {
        optimize: 'cost',
        opType: 'min',
        constraints: { c: { equal: 1 } },
        variables: { x: { cost: 1, c: 1 } },
        binaries: { x: 1 }
      },
      prefCostByVar: {}
    },
    solverInstance: fakeSolver,
    raw: { feasible: true, bounded: true, isIntegral: true, result: 1 },
    result: { combinedTotals: {}, combinedDeviations: {} },
    timings: { modelBuildMs: 0, solveMs: 1, extractMs: 0, totalMs: 1 },
    customState: state
  });
  assert.strictEqual(telem.specs.numericalPrecision, 1e-8);
  assert.strictEqual(telem.specs.feasibilityTolerance, 1e-5);
  assert.strictEqual(telem.specs.integralityTolerance, 1e-6);
  assert.strictEqual(telem.specs.vendorIsIntegralTolerance, 1e-8);
});

// 2d. NUMERICAL_INCOMPLETE and NUMERICAL_INCONSISTENCY map to distinct statuses
test('Telemetry: NUMERICAL_INCOMPLETE and NUMERICAL_INCONSISTENCY map to distinct statuses', () => {
  const s = createFreshSolver();
  const makeTelem = (termReason, lostBound = null) => collectSolveTelemetry({
    phase: 'solve',
    built: {
      model: {
        optimize: 'cost',
        opType: 'min',
        options: { tolerance: 1e-4, absTolerance: 1e-3, timeout: 1000 },
        constraints: { c: { equal: 1 } },
        variables: { x: { cost: 1, c: 1 } },
        binaries: { x: 1 }
      },
      prefCostByVar: {}
    },
    solverInstance: {
      computeMipGap: s.computeMipGap,
      lastSolvedModel: {
        isMinimization: true,
        tolerance: 1e-4,
        absTolerance: 1e-3,
        timeout: 1000,
        messages: [],
        tableau: {
          precision: 1e-8,
          height: 2,
          width: 3,
          nVars: 1,
          density: () => 0.5,
          hasIncumbent: true,
          incumbentValue: 10,
          bestBound: 8,
          lostBound,
          terminationReason: termReason,
          isIntegral: () => true
        }
      }
    },
    raw: { feasible: true, bounded: true, isIntegral: true, result: 10 },
    result: { combinedTotals: {}, combinedDeviations: {} },
    timings: { modelBuildMs: 0, solveMs: 1, extractMs: 0, totalMs: 1 },
    customState: state
  });

  const tInc = makeTelem('NUMERICAL_INCOMPLETE', 8);
  assert.strictEqual(tInc.performance.finalStatus, 'NUMERICAL_INCOMPLETE');
  assert.strictEqual(tInc.performance.lostBound, 8);

  const tCons = makeTelem('NUMERICAL_INCONSISTENCY');
  assert.strictEqual(tCons.performance.finalStatus, 'NUMERICAL_INCONSISTENCY');
  assert.notStrictEqual(tInc.performance.finalStatus, tCons.performance.finalStatus);
});

// 3. TIMEOUT_NO_INCUMBENT (real tiny timeout) -> feasible:false, state.result unchanged
test('TIMEOUT_NO_INCUMBENT with tiny timeout returns feasible:false and preserves state.result', () => {
  const realData = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../ingredients.json'), 'utf8'));
  const sentinel = { __sentinel: true, id: 'keep_me' };
  state.ingredients = structuredClone(realData.ingredients);
  state.mealConstraints = structuredClone(realData.mealConstraints);
  state.weights = structuredClone(realData.weights);
  state.maxTotalError = realData.maxTotalError;
  state.customFoods = [];
  state.actuals = {};
  state.eatenItems = {};
  state.targets = structuredClone(DEFAULT_TARGETS);
  state.targetModes = structuredClone(DEFAULT_TARGET_MODES);
  state.result = sentinel;

  resetSolverTelemetry();
  globalThis.solver = createFreshSolver();
  globalThis.window.solver = globalThis.solver;

  const optOut = Optimization.solve({ preserveActuals: false, timeout: 1 });
  assert.ok(Array.isArray(optOut.errors) && optOut.errors.length > 0, 'Expected errors on tiny timeout');
  assert.strictEqual(state.result, sentinel, 'state.result must be unchanged on TIMEOUT_NO_INCUMBENT');

  const smOut = solveModel(state, { validate: false, timeout: 1, captureTelemetry: true });
  assert.strictEqual(smOut.feasible, false);
  assert.strictEqual(smOut.hasFeasibleIncumbent, false);
  assert.strictEqual(smOut.solverStatus, 'TIMEOUT_NO_INCUMBENT');
  assert.strictEqual(smOut.terminationReason, 'TIMEOUT_NO_INCUMBENT');
  assert.strictEqual(smOut.isOptimal, false);
});

// 4. raw with a fractional binary -> rejected by 4a
test('App gate 4a rejects raw output containing a fractional binary even if tableau claims integral', () => {
  const model = {
    optimize: 'cost',
    opType: 'min',
    constraints: { c1: { min: 1 } },
    variables: { b: { cost: 1, c1: 1 } },
    binaries: { b: 1 }
  };
  const checkFrac = verifyRawIntegrality(model, { feasible: true, result: 0.5, b: 0.5 });
  assert.strictEqual(checkFrac.ok, false);
  assert.strictEqual(checkFrac.variable, 'b');

  const checkOutOfRange = verifyRawIntegrality(model, { feasible: true, result: 2, b: 2 });
  assert.strictEqual(checkOutOfRange.ok, false);
  assert.strictEqual(checkOutOfRange.variable, 'b');

  // Through solveModel with a mocked solver returning a fractional binary and lying tableau
  const s = createFreshSolver();
  const origSolve = s.Solve.bind(s);
  const testState = {
    targets: { calories: 500, protein: 40, carbs: 50, fat: 15 },
    targetModes: {},
    ingredients: [
      { id: 'I1', name: 'Egg', servingSize: 1, unit: 'unit', calories: 100, protein: 8, carbs: 1, fat: 7, minServings: 1, maxServings: 10, availability: 'normal', quantityMode: 'discrete' }
    ],
    mealConstraints: { minIngredients: 1, maxIngredients: 1 },
    weights: { calories: 1, protein: 1, carbs: 1, fat: 1, macroReconciliation: 0.5, preference: 0 },
    penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
    customFoods: [],
    actuals: {},
    eatenItems: {}
  };
  s.Solve = (m) => {
    const res = origSolve(m);
    const binKey = Object.keys(m.binaries || {})[0];
    if (binKey) res[binKey] = 0.5;
    else {
      const intKey = Object.keys(m.ints || {})[0];
      res[intKey] = 0.5;
    }
    return res;
  };
  globalThis.solver = s;
  globalThis.window.solver = s;

  const out = solveModel(testState, { validate: false });
  assert.strictEqual(out.feasible, false);
  assert.strictEqual(out.solverStatus, 'NUMERICAL_FAILURE');
  assert.ok(out.errors[0].includes('Integrality check failed'));
});

// 5. Mocked cycle at a non-root node -> NUMERICAL_INCOMPLETE, never TREE_EXHAUSTED
test('Mocked cycle at a non-root node yields NUMERICAL_INCOMPLETE and conservative lostBound', () => {
  const s = createFreshSolver();
  const origApplyCuts = s.Tableau.prototype.applyCuts;
  let calls = 0;
  s.Tableau.prototype.applyCuts = function (cuts) {
    calls++;
    if (calls === 2) {
      this.model.messages.push('Cycle in phase 2');
      this.feasible = false;
      return;
    }
    return origApplyCuts.call(this, cuts);
  };
  try {
    s.Solve({
      optimize: 'cost',
      opType: 'min',
      options: { tolerance: 1e-4, absTolerance: 1e-3, timeout: 5000 },
      constraints: { c1: { min: 1 }, c2: { min: 0.5 } },
      variables: {
        a: { cost: 3, c1: 1 },
        b: { cost: 5, c2: 1 }
      },
      binaries: { b: 1 }
    });
    const tab = s.lastSolvedModel.tableau;
    assert.strictEqual(tab.terminationReason, 'NUMERICAL_INCOMPLETE');
    assert.notStrictEqual(tab.terminationReason, 'TREE_EXHAUSTED');
    assert.notStrictEqual(tab.terminationReason, 'GAP_TOLERANCE_SATISFIED');
    assert.ok(typeof tab.lostBound === 'number' && Number.isFinite(tab.lostBound), 'Expected finite lostBound');
    assert.ok(tab.bestBound <= tab.lostBound + 1e-12, `Expected bestBound (${tab.bestBound}) <= lostBound (${tab.lostBound})`);
  } finally {
    s.Tableau.prototype.applyCuts = origApplyCuts;
  }
});

// 6. lastSolvedModel is null after a thrown Solve
test('lastSolvedModel is reset to null when Solve throws', () => {
  const s = createFreshSolver();
  // First run a successful solve so lastSolvedModel is non-null
  const ok = s.Solve({
    optimize: 'cost',
    opType: 'min',
    constraints: { c: { min: 1 } },
    variables: { x: { cost: 1, c: 1 } }
  });
  assert.strictEqual(ok.feasible, true);
  assert.ok(s.lastSolvedModel !== null);

  // Now force t.solve() to throw
  const origSolve = s.Model.prototype.solve;
  s.Model.prototype.solve = function () {
    throw new Error('Injected solver crash');
  };
  try {
    assert.throws(() => {
      s.Solve({
        optimize: 'cost',
        opType: 'min',
        constraints: { c: { min: 1 } },
        variables: { x: { cost: 1, c: 1 } }
      });
    }, /Injected solver crash/);
    assert.strictEqual(s.lastSolvedModel, null, 'lastSolvedModel must be null after thrown Solve');
  } finally {
    s.Model.prototype.solve = origSolve;
  }
});

// Bonus: executeMilpSolve shares classifier and returns TIMEOUT incumbent as usable non-optimal
test('executeMilpSolve returns TIMEOUT with verified incumbent as ok:true, isOptimal:false', () => {
  const s = createFreshSolver();
  globalThis.solver = s;
  globalThis.window.solver = s;

  const model = {
    optimize: 'cost',
    opType: 'min',
    options: { tolerance: 1e-4, absTolerance: 1e-3, timeout: 5000 },
    constraints: { c1: { min: 1 }, c2: { min: 0.5 } },
    variables: { a: { cost: 3, c1: 1 }, b: { cost: 5, c2: 1 } },
    binaries: { b: 1 }
  };
  const origSolve = s.Solve.bind(s);
  s.Solve = (m) => {
    const res = origSolve(m);
    s.lastSolvedModel.tableau.terminationReason = 'TIMEOUT';
    return res;
  };
  const exec = executeMilpSolve(model);
  assert.strictEqual(exec.ok, true);
  assert.strictEqual(exec.feasible, true);
  assert.strictEqual(exec.isOptimal, false);
  assert.strictEqual(exec.solverStatus, 'FEASIBLE_TIMEOUT');
  assert.strictEqual(exec.terminationReason, 'TIMEOUT');
});

// Bonus: Optimization.solve persists solveInfo on state.result
test('Optimization.solve persists solveInfo on state.result', () => {
  const s = createFreshSolver();
  globalThis.solver = s;
  globalThis.window.solver = s;

  state.targets = { calories: 500, protein: 40, carbs: 50, fat: 15 };
  state.targetModes = {};
  state.ingredients = [
    { id: 'I1', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 5, availability: 'normal', quantityMode: 'continuous' },
    { id: 'I2', name: 'Rice', servingSize: 100, unit: 'g', calories: 130, protein: 2.7, carbs: 28, fat: 0.3, minServings: 0, maxServings: 5, availability: 'normal', quantityMode: 'continuous' }
  ];
  state.mealConstraints = { minIngredients: 1, maxIngredients: 2 };
  state.weights = { calories: 1, protein: 1, carbs: 1, fat: 1, macroReconciliation: 0.5, preference: 0 };
  state.customFoods = [];
  state.actuals = {};
  state.eatenItems = {};
  state.result = null;

  const out = Optimization.solve({ preserveActuals: false });
  assert.ok(out.result && out.result.solveInfo);
  const si = out.result.solveInfo;
  assert.ok('status' in si && 'isOptimal' in si && 'terminationReason' in si && 'bestBound' in si && 'absoluteGap' in si && 'relativeGap' in si && 'timeoutMs' in si);
  assert.strictEqual(si.isOptimal, true);
  assert.ok(['PROVEN_OPTIMAL', 'OPTIMAL_WITHIN_TOLERANCE'].includes(si.status), `Unexpected status: ${si.status}`);
  assert.strictEqual(si.isProvenOptimal, si.status === 'PROVEN_OPTIMAL');
  if (si.status === 'OPTIMAL_WITHIN_TOLERANCE') {
    assert.ok(si.absoluteGap <= si.absTolerance + 1e-12, `Gap ${si.absoluteGap} must be within absTolerance ${si.absTolerance}`);
  } else {
    assert.strictEqual(si.absoluteGap, 0);
  }
});

// Bonus: Numerical inconsistency check (child LP < parent LP)
test('Branch-and-cut detects child LP < parent LP and stops with NUMERICAL_INCONSISTENCY', () => {
  const s = createFreshSolver();
  const origApplyCuts = s.Tableau.prototype.applyCuts;
  let calls = 0;
  s.Tableau.prototype.applyCuts = function (cuts) {
    calls++;
    const ret = origApplyCuts.call(this, cuts);
    if (calls === 2) {
      // Force child LP value drastically below parent's relaxedEvaluation
      this.evaluation = -999999;
      this.feasible = true;
    }
    return ret;
  };
  try {
    s.Solve({
      optimize: 'cost',
      opType: 'min',
      options: { tolerance: 1e-4, absTolerance: 1e-3, timeout: 5000 },
      constraints: { c1: { min: 1 }, c2: { min: 0.5 } },
      variables: {
        a: { cost: 3, c1: 1 },
        b: { cost: 5, c2: 1 }
      },
      binaries: { b: 1 }
    });
    const tab = s.lastSolvedModel.tableau;
    assert.strictEqual(tab.terminationReason, 'NUMERICAL_INCONSISTENCY');
  } finally {
    s.Tableau.prototype.applyCuts = origApplyCuts;
  }
});

// Solve status line 3 tiers (synthetic solveInfo objects)
test('Solve status line tier 1: isOptimal includes absTol and gap in objective units', () => {
  const text = formatSolveStatusLine({
    status: 'OPTIMAL',
    isOptimal: true,
    terminationReason: 'GAP_TOLERANCE_SATISFIED',
    bestBound: -0.45647,
    absoluteGap: 0.00049,
    relativeGap: 0.11,
    timeoutMs: 1000
  });
  assert.strictEqual(text, `Optimal within ${PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE} (gap 0.0005)`);
  assert.ok(!text.includes('Good') && !text.includes('Proven') && !text.includes('%'));
});

test('Solve status line tier 2: non-optimal with absoluteGap <= SOLVER_NEAR_OPTIMAL_ABS_GAP', () => {
  const text = formatSolveStatusLine({
    status: 'FEASIBLE_TIMEOUT',
    isOptimal: false,
    terminationReason: 'TIMEOUT',
    bestBound: -0.45827,
    absoluteGap: 0.00191,
    relativeGap: 0.42,
    timeoutMs: 1000
  });
  assert.strictEqual(text, 'Near-optimal, not proven (gap 0.0019)');
  assert.ok(!text.includes('Good') && !text.includes('Proven') && !text.includes('%'));

  // Boundary exact 0.05 stays in near-optimal tier
  const exact = formatSolveStatusLine({
    status: 'FEASIBLE_TIMEOUT',
    isOptimal: false,
    terminationReason: 'TIMEOUT',
    bestBound: -0.4,
    absoluteGap: 0.05,
    relativeGap: 12.5,
    timeoutMs: 1000
  });
  assert.strictEqual(exact, 'Near-optimal, not proven (gap 0.0500)');
});

test('Solve status line tier 3: non-optimal with absoluteGap > SOLVER_NEAR_OPTIMAL_ABS_GAP', () => {
  const text = formatSolveStatusLine({
    status: 'FEASIBLE_TIMEOUT',
    isOptimal: false,
    terminationReason: 'TIMEOUT',
    bestBound: -0.4,
    absoluteGap: 0.124,
    relativeGap: 30.9,
    timeoutMs: 1000
  });
  assert.strictEqual(text, 'Best plan found in the time limit; it may be well below optimal (gap 0.1240)');
  assert.ok(!text.includes('Good') && !text.includes('Proven') && !text.includes('%'));
});

console.log(`\nSolver Honesty Tests: ${passed} passed`);
