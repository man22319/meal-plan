import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

if (typeof global.solver === 'undefined') {
  const vendorCode = fs.readFileSync(path.resolve(ROOT, 'src/vendor/solver.js'), 'utf8');
  const solverSandbox = {};
  new Function('window', 'self', 'exports', 'module', vendorCode)(solverSandbox, solverSandbox, undefined, undefined);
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

import { DEFAULT_MEALS, DEFAULT_TARGET_MODES } from '../src/core/state.js';
import { solveModel } from '../src/solver/solver.js';
import {
  CERTIFICATION_STATUS,
  combineTwoStageOutcome,
  computeLargerGapStage
} from '../src/solver/solverExecution.js';
import {
  collectSolveTelemetry,
  getStatsForNerdsSnapshot,
  resetSolverTelemetry
} from '../src/solver/solverStats.js';

const exportData = JSON.parse(fs.readFileSync(path.resolve(ROOT, 'ingredients.json'), 'utf8'));

function makeMockSolver(s2Obj = 0.013, s2Bound = 0.01205) {
  return {
    lastSolvedModel: {
      isMinimization: true,
      messages: [],
      tableau: {
        precision: 1e-8,
        height: 4,
        width: 6,
        nVars: 2,
        density: () => 0.5,
        simplexIters: 42,
        branchAndCutIterations: 19,
        remainingOpenNodes: 7,
        bestPossibleEval: s2Bound,
        absoluteGap: s2Obj - s2Bound,
        relativeGap: (s2Obj - s2Bound) / Math.abs(s2Obj),
        relativeGapSym: (s2Obj - s2Bound) / Math.max(Math.abs(s2Obj), Math.abs(s2Bound)),
        isIntegral: () => true,
        telemetry: {
          simplexPivots: 311,
          feasibleIntegerSolutionsFound: 5,
          incumbentImprovements: 3,
          cutsGenerated: 0,
          cutsAccepted: 0,
          cutConstraintsApplied: 4
        }
      }
    }
  };
}

function makeCls(overrides = {}) {
  return {
    ok: true,
    feasible: true,
    hasFeasibleIncumbent: true,
    isOptimal: true,
    isProvenOptimal: false,
    certification: CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE,
    status: 'optimal_within_tolerance',
    solverStatus: 'OPTIMAL_WITHIN_TOLERANCE',
    terminationReason: 'GAP_TOLERANCE_SATISFIED',
    bestBound: 0.17917553,
    absoluteGap: 0.00079806,
    relativeGap: 0.4434,
    relativeGapSym: 0.4454,
    relGapDenom: 0.17997359,
    denomSym: 0.17997359,
    gapTrigger: 'absolute',
    absToleranceUsed: 0.001,
    relToleranceUsed: 0.0001,
    remainingOpenNodes: 3,
    ...overrides
  };
}

function makeStageSnap(overrides = {}) {
  return {
    ok: true,
    hasIncumbent: true,
    solverStatus: 'OPTIMAL_WITHIN_TOLERANCE',
    certification: CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE,
    terminationReason: 'GAP_TOLERANCE_SATISFIED',
    isOptimal: true,
    isProvenOptimal: false,
    objective: 3.27,
    bestBound: 3.2692,
    absoluteGap: 0.0008,
    relativeGap: 0.0245,
    relativeGapSym: 0.0245,
    relGapDenom: 3.27,
    denomSym: 3.27,
    gapTrigger: 'absolute',
    absTolerance: 0.001,
    relTolerance: 0.0001,
    remainingOpenNodes: 2,
    branchAndCutIterations: 11,
    simplexLPSolves: 23,
    telemetry: {
      simplexPivots: 120,
      feasibleIntegerSolutionsFound: 4,
      incumbentImprovements: 2,
      cutsGenerated: 0,
      cutsAccepted: 0,
      cutConstraintsApplied: 1
    },
    elapsedMs: 35,
    ...overrides
  };
}

function makeB0State() {
  return {
    targets: { calories: 1750, protein: 150, carbs: 170, fat: 50, fiber: 25, sodium: 2300, potassium: 3400 },
    targetModes: { ...DEFAULT_TARGET_MODES },
    meals: JSON.parse(JSON.stringify(DEFAULT_MEALS)),
    ingredients: JSON.parse(JSON.stringify(exportData.ingredients)),
    mealConstraints: JSON.parse(JSON.stringify(exportData.mealConstraints)),
    weights: JSON.parse(JSON.stringify(exportData.weights)),
    penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002, availabilityLow: 0.0005, availabilityLimited: 0.002 },
    maxTotalError: exportData.maxTotalError,
    adaptiveSeverityEnabled: false,
    micronutrientOptimization: { enabled: true, weight: 1.0 },
    customFoods: [],
    actuals: {},
    eatenItems: {}
  };
}

test('two-stage telemetry: Stage 1 optimal + Stage 2 much larger gap (audit 0.013 / ~7.3% fixture)', () => {
  const s1Cls = makeCls({
    bestBound: 3.2692,
    absoluteGap: 0.0008,
    relativeGap: 0.0245,
    relativeGapSym: 0.0245,
    relGapDenom: 3.27,
    denomSym: 3.27,
    remainingOpenNodes: 2
  });
  const s2Cls = makeCls({
    bestBound: 0.01205,
    absoluteGap: 0.00095,
    relativeGap: 7.3077,
    relativeGapSym: 7.3077,
    relGapDenom: 0.013,
    denomSym: 0.013,
    remainingOpenNodes: 7
  });

  const combined = combineTwoStageOutcome(s1Cls, s2Cls);
  assert.equal(combined.limitingStage, 'both');
  assert.equal(combined.bestBound, 3.2692);
  assert.equal(combined.absoluteGap, 0.0008);
  assert.equal(combined.relativeGap, 0.0245);
  assert.equal(combined.remainingOpenNodes, 2);

  const tel = collectSolveTelemetry({
    phase: 'solve',
    built: null,
    solverInstance: makeMockSolver(0.013, 0.01205),
    raw: { feasible: true, result: 0.013 },
    result: null,
    timings: {},
    twoStageInfo: {
      enabled: true,
      limitingStage: combined.limitingStage,
      stage1: makeStageSnap(),
      stage2: makeStageSnap({
        objective: 0.013,
        bestBound: 0.01205,
        absoluteGap: 0.00095,
        relativeGap: 7.3077,
        relativeGapSym: 7.3077,
        relGapDenom: 0.013,
        denomSym: 0.013,
        remainingOpenNodes: 7
      })
    },
    overallClassification: combined,
    customState: makeB0State()
  });

  const p = tel.performance;
  assert.equal(p.bestObjective, 3.27);
  assert.equal(p.bestBound, 3.2692);
  assert.equal(p.bestBoundNote, 'Stage 1 dual bound');
  assert.equal(p.absoluteGap, 0.0008);
  assert.equal(p.relativeGap, 0.0245);
  assert.equal(p.remainingOpenNodes, 2);
  assert.equal(p.limitingStage, 'both');
  assert.equal(p.finalStatus, 'OPTIMAL_WITHIN_TOLERANCE');
  // Stage 2 remains separately preserved
  assert.equal(p.twoStage.stage2.objective, 0.013);
  assert.equal(p.twoStage.stage2.bestBound, 0.01205);
  assert.equal(p.twoStage.stage2.relativeGap, 7.3077);
  assert.equal(p.twoStage.stage2.remainingOpenNodes, 7);
  // Debug optimization log matches Stage 1 objective, not Stage 2
  assert.ok(tel.debug.optimizationLog.some(line => line === 'Objective: 3.270000'));
});

test('two-stage telemetry: equal Stage 1 and Stage 2 objective values keep Stage 1 primary', () => {
  const s1Cls = makeCls({ bestBound: 0.4999, absoluteGap: 0.0001, relativeGap: 0.02, remainingOpenNodes: 1 });
  const s2Cls = makeCls({ bestBound: 0.4950, absoluteGap: 0.0050, relativeGap: 1.0, remainingOpenNodes: 9 });
  const combined = combineTwoStageOutcome(s1Cls, s2Cls);
  assert.equal(combined.limitingStage, 'both');
  assert.equal(combined.bestBound, 0.4999);
  assert.equal(combined.relativeGap, 0.02);
  assert.equal(combined.remainingOpenNodes, 1);

  const tel = collectSolveTelemetry({
    phase: 'solve',
    built: null,
    solverInstance: makeMockSolver(0.5, 0.495),
    raw: { feasible: true, result: 0.5 },
    result: null,
    timings: {},
    twoStageInfo: {
      enabled: true,
      limitingStage: 'both',
      stage1: makeStageSnap({ objective: 0.5, bestBound: 0.4999, absoluteGap: 0.0001, relativeGap: 0.02, remainingOpenNodes: 1 }),
      stage2: makeStageSnap({ objective: 0.5, bestBound: 0.4950, absoluteGap: 0.0050, relativeGap: 1.0, remainingOpenNodes: 9 })
    },
    overallClassification: combined,
    customState: makeB0State()
  });

  assert.equal(tel.performance.bestObjective, 0.5);
  assert.equal(tel.performance.bestBound, 0.4999);
  assert.equal(tel.performance.relativeGap, 0.02);
  assert.equal(tel.performance.twoStage.stage2.bestBound, 0.4950);
  assert.equal(tel.performance.twoStage.stage2.relativeGap, 1.0);
});

test('two-stage telemetry: Stage 1 not optimal + Stage 2 optimal preserves Stage 1 status & metrics', () => {
  const s1Cls = makeCls({
    isOptimal: false,
    certification: CERTIFICATION_STATUS.FEASIBLE_TIMEOUT,
    solverStatus: 'FEASIBLE_TIMEOUT',
    terminationReason: 'TIMEOUT',
    bestBound: 1.2,
    absoluteGap: 0.8,
    relativeGap: 40.0,
    remainingOpenNodes: 44
  });
  const s2Cls = makeCls({ bestBound: 0.009, absoluteGap: 0.0005, relativeGap: 5.2, remainingOpenNodes: 0 });
  const combined = combineTwoStageOutcome(s1Cls, s2Cls);

  assert.equal(combined.limitingStage, 'stage1');
  assert.equal(combined.certification, CERTIFICATION_STATUS.FEASIBLE_TIMEOUT);
  assert.equal(combined.isOptimal, false);
  assert.equal(combined.relativeGap, 40.0);
  assert.equal(combined.remainingOpenNodes, 44);

  const tel = collectSolveTelemetry({
    phase: 'solve',
    built: null,
    solverInstance: makeMockSolver(0.0095, 0.009),
    raw: { feasible: true, result: 0.0095 },
    result: null,
    timings: {},
    twoStageInfo: {
      enabled: true,
      limitingStage: 'stage1',
      stage1: makeStageSnap({
        certification: CERTIFICATION_STATUS.FEASIBLE_TIMEOUT,
        solverStatus: 'FEASIBLE_TIMEOUT',
        terminationReason: 'TIMEOUT',
        isOptimal: false,
        objective: 2.0,
        bestBound: 1.2,
        absoluteGap: 0.8,
        relativeGap: 40.0,
        remainingOpenNodes: 44
      }),
      stage2: makeStageSnap({ objective: 0.0095, bestBound: 0.009, absoluteGap: 0.0005, relativeGap: 5.2, remainingOpenNodes: 0 })
    },
    overallClassification: combined,
    customState: makeB0State()
  });

  assert.equal(tel.performance.finalStatus, 'FEASIBLE (TIMEOUT / NON-OPTIMAL)');
  assert.equal(tel.performance.limitingStage, 'stage1');
  assert.equal(tel.performance.bestObjective, 2.0);
  assert.equal(tel.performance.relativeGap, 40.0);
  assert.equal(tel.performance.twoStage.stage2.objective, 0.0095);
});

test('two-stage telemetry: Stage 1 optimal + Stage 2 timeout downgrades status while keeping Stage 1 headline metrics', () => {
  const s1Cls = makeCls({ bestBound: 0.1792, absoluteGap: 0.0008, relativeGap: 0.44, remainingOpenNodes: 3 });
  const s2Cls = makeCls({
    isOptimal: false,
    certification: CERTIFICATION_STATUS.FEASIBLE_TIMEOUT,
    solverStatus: 'FEASIBLE_TIMEOUT',
    terminationReason: 'TIMEOUT',
    bestBound: 0.001,
    absoluteGap: 0.05,
    relativeGap: 98.0,
    remainingOpenNodes: 60
  });
  const combined = combineTwoStageOutcome(s1Cls, s2Cls, { fellBackToStage1: true });
  assert.equal(combined.isOptimal, false);
  assert.equal(combined.certification, CERTIFICATION_STATUS.FEASIBLE_TIMEOUT);
  assert.equal(combined.bestBound, 0.1792);
  assert.equal(combined.relativeGap, 0.44);

  const tel = collectSolveTelemetry({
    phase: 'solve',
    built: null,
    solverInstance: makeMockSolver(0.051, 0.001),
    raw: { feasible: true, result: 0.18 },
    result: null,
    timings: {},
    twoStageInfo: {
      enabled: true,
      limitingStage: combined.limitingStage,
      stage1: makeStageSnap({ objective: 0.18, bestBound: 0.1792, absoluteGap: 0.0008, relativeGap: 0.44, remainingOpenNodes: 3 }),
      stage2: makeStageSnap({
        ok: false,
        fellBackToStage1: true,
        certification: CERTIFICATION_STATUS.FEASIBLE_TIMEOUT,
        solverStatus: 'FEASIBLE_TIMEOUT',
        terminationReason: 'TIMEOUT',
        isOptimal: false,
        objective: null,
        bestBound: 0.001,
        absoluteGap: 0.05,
        relativeGap: 98.0,
        remainingOpenNodes: 60
      })
    },
    overallClassification: combined,
    customState: makeB0State()
  });

  assert.equal(tel.performance.finalStatus, 'FEASIBLE (TIMEOUT / NON-OPTIMAL)');
  assert.equal(tel.performance.bestObjective, 0.18);
  assert.equal(tel.performance.bestBound, 0.1792);
  assert.equal(tel.performance.relativeGap, 0.44);
  assert.equal(tel.performance.limitingStage, 'stage2');
  assert.equal(tel.performance.twoStage.stage2.fellBackToStage1, true);
  assert.equal(tel.performance.twoStage.stage2.remainingOpenNodes, 60);
});

test('two-stage telemetry: both stages PROVEN_OPTIMAL keeps Stage 1 primary and reports PROVEN_OPTIMAL', () => {
  const s1Cls = makeCls({ isProvenOptimal: true, certification: CERTIFICATION_STATUS.PROVEN_OPTIMAL, solverStatus: 'PROVEN_OPTIMAL', bestBound: 1.5, absoluteGap: 0, relativeGap: 0, remainingOpenNodes: 0 });
  const s2Cls = makeCls({ isProvenOptimal: true, certification: CERTIFICATION_STATUS.PROVEN_OPTIMAL, solverStatus: 'PROVEN_OPTIMAL', bestBound: -0.1, absoluteGap: 0, relativeGap: 0, remainingOpenNodes: 0 });
  const combined = combineTwoStageOutcome(s1Cls, s2Cls);
  assert.equal(combined.certification, CERTIFICATION_STATUS.PROVEN_OPTIMAL);
  assert.equal(combined.isProvenOptimal, true);
  assert.equal(combined.bestBound, 1.5);
  assert.equal(combined.limitingStage, 'both');
});

test('two-stage telemetry: missing or skipped Stage 2 telemetry degrades cleanly', () => {
  const s1Cls = makeCls({ bestBound: 0.42, absoluteGap: 0.0002, relativeGap: 0.05, remainingOpenNodes: 0 });
  const combined = combineTwoStageOutcome(s1Cls, null);
  assert.equal(combined.limitingStage, 'stage1');
  assert.equal(combined.bestBound, 0.42);
  assert.equal(combined.relativeGap, 0.05);

  const tel = collectSolveTelemetry({
    phase: 'solve',
    built: null,
    solverInstance: makeMockSolver(0.4202, 0.42),
    raw: { feasible: true, result: 0.4202 },
    result: null,
    timings: {},
    twoStageInfo: {
      enabled: true,
      limitingStage: 'stage1',
      stage1: makeStageSnap({ objective: 0.4202, bestBound: 0.42, absoluteGap: 0.0002, relativeGap: 0.05, remainingOpenNodes: 0 }),
      stage2: { skipped: true, fellBackToStage1: false, reason: 'no_stage2_terms' }
    },
    overallClassification: combined,
    customState: makeB0State()
  });

  assert.equal(tel.performance.bestObjective, 0.4202);
  assert.equal(tel.performance.relativeGap, 0.05);
  assert.equal(tel.performance.limitingStage, 'stage1');
  assert.equal(tel.performance.twoStage.stage2.skipped, true);
});

test('end-to-end B0 two-stage solve reports Stage 1 headline metrics while preserving Stage 2 & single-stage behavior', () => {
  resetSolverTelemetry();
  const st = makeB0State();
  const out = solveModel(st, { twoStage: true, timeout: 10000, captureTelemetry: true });
  assert.equal(out.feasible, true);
  assert.equal(out.objectives.mode, 'two_stage');
  assert.equal(out.objective, out.objectives.stage1);
  assert.equal(out.bestBound, out.twoStage.stage1.bestBound);
  assert.equal(out.absoluteGap, out.twoStage.stage1.absoluteGap);
  assert.equal(out.relativeGap, out.twoStage.stage1.relativeGap);
  assert.ok(out.twoStage.stage2.relativeGap > 5.0, 'Expected real B0 Stage 2 gap > 5%');
  assert.ok(out.relativeGap < 1.0, 'Headline nutrition gap must reflect Stage 1 (< 1%)');

  const perf = getStatsForNerdsSnapshot(st).displaySolve.performance;
  assert.equal(perf.bestObjective, out.twoStage.stage1.objective);
  assert.equal(perf.bestBound, out.twoStage.stage1.bestBound);
  assert.equal(perf.bestBoundNote, 'Stage 1 dual bound');
  assert.equal(perf.relativeGap, out.twoStage.stage1.relativeGap);
  assert.equal(perf.limitingStage, 'both');
  assert.equal(perf.largerGapStage, 'stage2');
  assert.equal(out.twoStage.largerGapStage, 'stage2');
  assert.equal(perf.twoStage.stage2.objective, out.objectives.stage2);
  assert.equal(perf.twoStage.stage2.relativeGap, out.twoStage.stage2.relativeGap);

  // Explicit B0 objective relationship:
  //   perf.bestObjective === j1 (Stage 1's own solve incumbent, pre-Stage-2)
  //   out.objective === out.objectives.stage1 === j1After (post-Stage-2 evaluation)
  //   j1After - j1 === twoStage.stage2.stage1Drift <= twoStage.stage1Tolerance
  const drift = out.objectives.stage1 - perf.bestObjective;
  assert.ok(Math.abs(drift - out.twoStage.stage2.stage1Drift) < 1e-9, 'out.objective - perf.bestObjective must equal stage1Drift');
  assert.ok(drift >= -1e-9 && drift <= out.twoStage.stage1Tolerance + 1e-9, `Stage 1 drift (${drift}) must stay within stage1Tolerance (${out.twoStage.stage1Tolerance})`);

  // Single-stage behavior preserved
  resetSolverTelemetry();
  const stSingle = { ...makeB0State(), targets: { calories: 1750, protein: 150, carbs: 170, fat: 50 }, micronutrientOptimization: { enabled: false, weight: 0 } };
  const sOut = solveModel(stSingle, { twoStage: false, timeout: 10000, captureTelemetry: true });
  const sPerf = getStatsForNerdsSnapshot(stSingle).displaySolve.performance;
  assert.equal(sOut.objectives.mode, 'single_stage');
  assert.equal(sOut.objective, sOut.raw.result);
  assert.equal(sPerf.bestObjective, sOut.result.objective);
  assert.equal(sPerf.limitingStage, null);
  assert.equal(sPerf.largerGapStage, null);
});

test('largerGapStage: equal certification ranks with different relative gaps', () => {
  const s1 = makeCls({ relativeGap: 0.4434 });
  const s2 = makeCls({ relativeGap: 5.7523 });
  const combined = combineTwoStageOutcome(s1, s2);
  assert.equal(combined.limitingStage, 'both');
  assert.equal(combined.largerGapStage, 'stage2');
});

test('largerGapStage: different certification ranks with equal relative gaps', () => {
  const s1 = makeCls({
    isOptimal: false,
    certification: CERTIFICATION_STATUS.FEASIBLE_TIMEOUT,
    solverStatus: 'FEASIBLE_TIMEOUT',
    terminationReason: 'TIMEOUT',
    relativeGap: 1.25
  });
  const s2 = makeCls({ relativeGap: 1.25 });
  const combined = combineTwoStageOutcome(s1, s2);
  assert.equal(combined.limitingStage, 'stage1');
  assert.equal(combined.largerGapStage, 'tie');

  const s1Opt = makeCls({ relativeGap: 0.5 });
  const s2Unp = makeCls({
    isOptimal: false,
    certification: CERTIFICATION_STATUS.FEASIBLE_UNPROVEN,
    solverStatus: 'FEASIBLE_UNPROVEN',
    terminationReason: 'UNPROVEN',
    relativeGap: 0.5
  });
  const combined2 = combineTwoStageOutcome(s1Opt, s2Unp);
  assert.equal(combined2.limitingStage, 'stage2');
  assert.equal(combined2.largerGapStage, 'tie');
});

test('largerGapStage: Stage 1 larger gap vs Stage 2 larger gap', () => {
  assert.equal(computeLargerGapStage({ relativeGap: 4.0 }, { relativeGap: 0.5 }), 'stage1');
  assert.equal(computeLargerGapStage({ relativeGap: 0.4 }, { relativeGap: 7.3 }), 'stage2');
  assert.equal(computeLargerGapStage({ relativeGap: 0.0 }, { relativeGap: 0.0 }), 'tie');
});

test('largerGapStage: missing, skipped, or non-finite gap telemetry returns null', () => {
  assert.equal(computeLargerGapStage({ relativeGap: 0.5 }, null), null);
  assert.equal(computeLargerGapStage(null, { relativeGap: 0.5 }), null);
  assert.equal(computeLargerGapStage({ relativeGap: 0.5 }, { skipped: true, relativeGap: 9.0 }), null);
  assert.equal(computeLargerGapStage({ relativeGap: null }, { relativeGap: 2.0 }), null);
  assert.equal(computeLargerGapStage({ relativeGap: 0.5 }, { relativeGap: NaN }), null);
  assert.equal(computeLargerGapStage({ relativeGap: Infinity }, { relativeGap: 0.5 }), null);

  const tel = collectSolveTelemetry({
    phase: 'solve',
    built: null,
    solverInstance: makeMockSolver(0.01, 0.009),
    raw: { feasible: true, result: 0.01 },
    result: null,
    timings: {},
    twoStageInfo: {
      enabled: true,
      limitingStage: 'both',
      stage1: makeStageSnap({ relativeGap: null }),
      stage2: makeStageSnap({ relativeGap: 5.0 })
    },
    overallClassification: combineTwoStageOutcome(makeCls({ relativeGap: null }), makeCls({ relativeGap: 5.0 })),
    customState: makeB0State()
  });
  assert.equal(tel.performance.limitingStage, 'both');
  assert.equal(tel.performance.largerGapStage, null);
});

test('Stage 1 fallback keeps out.objective === objectives.stage1 === perf.bestObjective', () => {
  resetSolverTelemetry();
  const st = makeB0State();
  const realSolve = global.solver.Solve.bind(global.solver);
  let call = 0;
  const orig = global.solver.Solve;
  global.solver.Solve = function (model) {
    call++;
    if (call === 2) {
      // Force Stage 2 failure so Stage 1 incumbent is restored directly
      return { feasible: false, bounded: true };
    }
    return realSolve(model);
  };
  try {
    const out = solveModel(st, { twoStage: true, timeout: 10000, captureTelemetry: true });
    assert.equal(out.feasible, true);
    assert.equal(out.twoStage.stage2.fellBackToStage1, true);
    assert.equal(out.objectives.stage2, null);
    assert.equal(out.objective, out.objectives.stage1);
    const perf = getStatsForNerdsSnapshot(st).displaySolve.performance;
    assert.equal(perf.bestObjective, out.twoStage.stage1.objective);
    assert.ok(Math.abs(out.objective - perf.bestObjective) < 1e-12, 'Fallback must have zero Stage 1 drift');
  } finally {
    global.solver.Solve = orig;
  }
});
