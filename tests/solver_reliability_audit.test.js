// ══════════════════════════════════════════════════════════════════
// SOLVER RELIABILITY & DIAGNOSTICS AUDIT REGRESSION TEST SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createFreshSolver() {
  const vendorCode = fs.readFileSync(path.join(ROOT, 'src/vendor/solver.js'), 'utf8');
  const sandbox = {};
  const initSolver = new Function('window', 'self', 'exports', 'module', vendorCode);
  initSolver(sandbox, sandbox, undefined, undefined);
  return sandbox.solver;
}

if (typeof global.solver === 'undefined') {
  global.solver = createFreshSolver();
}

const { solveModel } = await import('../src/solver/solver.js');
const {
  buildDietMilpModel,
  sortIngredientsCanonically
} = await import('../src/solver/solverModel.js');
const {
  CERTIFICATION_STATUS,
  combineTwoStageOutcome
} = await import('../src/solver/solverExecution.js');
const { extractResults } = await import('../src/solver/solverResult.js');
const { isMeaningfulSolverQuantity } = await import('../src/core/minQuantity.js');
const {
  collectSolveTelemetry,
  resetSolverTelemetry
} = await import('../src/solver/solverStats.js');
const { aggregateIngredients } = await import('../src/core/consumption.js');
const { formatDailySummary } = await import('../src/core/reportFormatters.js');
const { state } = await import('../src/core/state.js');
const { UI } = await import('../src/ui/render.js');
const { formatSolveStatusLine } = await import('../src/ui/resultsSection.js');

const exportData = JSON.parse(fs.readFileSync(path.join(ROOT, 'ingredients.json'), 'utf8'));
const dec19 = exportData.intakeHistory['2026-12-19'];

function makeDec19State(ingredients = exportData.ingredients) {
  return {
    targets: { ...dec19.targets },
    targetModes: {
      calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact',
      fiber: 'min', sodium: 'max', potassium: 'min'
    },
    meals: [{ id: 'meal_breakfast', name: 'Breakfast', pct: 100 }],
    ingredients: JSON.parse(JSON.stringify(ingredients)),
    mealConstraints: JSON.parse(JSON.stringify(exportData.mealConstraints)),
    weights: JSON.parse(JSON.stringify(exportData.weights)),
    penalties: { simplicity: 0.0005, quantity: 0.00001, boundaryExcess: 0.002 },
    maxTotalError: exportData.maxTotalError,
    actuals: {},
    eatenItems: {},
    customFoods: [],
    micronutrientOptimization: { enabled: true, weight: 1.0 }
  };
}

function seededShuffle(arr, seed) {
  let s = (seed * 1234567) >>> 0;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

export function runSolverReliabilityAuditTestSuite() {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING SOLVER RELIABILITY & DIAGNOSTICS AUDIT TEST SUITE');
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

  // ── 1. Two-Stage Status Propagation ──
  const mkCls = (overrides) => ({
    ok: true,
    feasible: true,
    hasFeasibleIncumbent: true,
    isProvenInfeasible: false,
    bounded: true,
    isOptimal: true,
    isProvenOptimal: true,
    certification: CERTIFICATION_STATUS.PROVEN_OPTIMAL,
    status: 'feasible',
    solverStatus: 'PROVEN_OPTIMAL',
    terminationReason: 'TREE_EXHAUSTED',
    bestBound: 0.1,
    absoluteGap: 0,
    relativeGap: 0,
    relativeGapSym: 0,
    relGapDenom: 0.1,
    denomSym: 0.1,
    gapTrigger: 'exact',
    absToleranceUsed: 0.001,
    relToleranceUsed: 0.0001,
    remainingOpenNodes: 0,
    ...overrides
  });

  test('1A. Stage 1 timeout + Stage 2 OPTIMAL never reports optimal', () => {
    const s1 = mkCls({
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.FEASIBLE_TIMEOUT,
      status: 'feasible_timeout',
      solverStatus: 'FEASIBLE_TIMEOUT',
      terminationReason: 'TIMEOUT',
      absoluteGap: 2.42,
      relativeGap: 93.71,
      relativeGapSym: 93.71,
      remainingOpenNodes: 150
    });
    const s2 = mkCls({
      isOptimal: true,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE,
      solverStatus: 'OPTIMAL_WITHIN_TOLERANCE',
      terminationReason: 'GAP_TOLERANCE_SATISFIED',
      absoluteGap: 0.0008,
      relativeGap: 0.2,
      relativeGapSym: 0.2,
      gapTrigger: 'absolute',
      remainingOpenNodes: 8
    });
    const combined = combineTwoStageOutcome(s1, s2, { fellBackToStage1: false });
    assert.strictEqual(combined.isOptimal, false);
    assert.strictEqual(combined.isProvenOptimal, false);
    assert.strictEqual(combined.certification, CERTIFICATION_STATUS.FEASIBLE_TIMEOUT);
    assert.strictEqual(combined.solverStatus, 'FEASIBLE_TIMEOUT');
    assert.strictEqual(combined.terminationReason, 'STAGE1_TIMEOUT');
    assert.strictEqual(combined.limitingStage, 'stage1');
    assert.strictEqual(combined.absoluteGap, 2.42);
    assert.strictEqual(combined.remainingOpenNodes, 150);
  });

  test('1B. Stage 1 optimal + Stage 2 timeout never claims full optimality', () => {
    const s1 = mkCls();
    const s2 = mkCls({
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.FEASIBLE_TIMEOUT,
      status: 'feasible_timeout',
      solverStatus: 'FEASIBLE_TIMEOUT',
      terminationReason: 'TIMEOUT',
      absoluteGap: 0.05,
      remainingOpenNodes: 20
    });
    const combined = combineTwoStageOutcome(s1, s2, { fellBackToStage1: true });
    assert.strictEqual(combined.ok, true);
    assert.strictEqual(combined.hasFeasibleIncumbent, true);
    assert.strictEqual(combined.isOptimal, false);
    assert.strictEqual(combined.isProvenOptimal, false);
    assert.strictEqual(combined.certification, CERTIFICATION_STATUS.FEASIBLE_TIMEOUT);
    assert.strictEqual(combined.solverStatus, 'FEASIBLE_TIMEOUT');
    assert.strictEqual(combined.terminationReason, 'STAGE2_TIMEOUT');
  });

  test('1C. Both stages PROVEN_OPTIMAL -> PROVEN_OPTIMAL', () => {
    const combined = combineTwoStageOutcome(mkCls(), mkCls());
    assert.strictEqual(combined.isOptimal, true);
    assert.strictEqual(combined.isProvenOptimal, true);
    assert.strictEqual(combined.certification, CERTIFICATION_STATUS.PROVEN_OPTIMAL);
    assert.strictEqual(combined.solverStatus, 'PROVEN_OPTIMAL');
  });

  test('1D. Both stages gap-qualified -> OPTIMAL_WITHIN_TOLERANCE (not PROVEN_OPTIMAL)', () => {
    const gq = mkCls({
      isOptimal: true,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE,
      solverStatus: 'OPTIMAL_WITHIN_TOLERANCE',
      terminationReason: 'GAP_TOLERANCE_SATISFIED',
      absoluteGap: 0.0005,
      gapTrigger: 'absolute',
      remainingOpenNodes: 12
    });
    const combined = combineTwoStageOutcome(gq, gq);
    assert.strictEqual(combined.isOptimal, true);
    assert.strictEqual(combined.isProvenOptimal, false);
    assert.strictEqual(combined.certification, CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE);
    assert.strictEqual(combined.solverStatus, 'OPTIMAL_WITHIN_TOLERANCE');
  });

  test('1E. Stage 1 without incumbent -> NO_FEASIBLE_SOLUTION', () => {
    const s1 = mkCls({
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      solverStatus: 'TIMEOUT_NO_INCUMBENT',
      terminationReason: 'TIMEOUT_NO_INCUMBENT'
    });
    const combined = combineTwoStageOutcome(s1, null);
    assert.strictEqual(combined.ok, false);
    assert.strictEqual(combined.isOptimal, false);
    assert.strictEqual(combined.certification, CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION);
    assert.strictEqual(combined.solverStatus, 'TIMEOUT_NO_INCUMBENT');
  });

  test('1F. Stage 2 without incumbent falls back cleanly without false optimality', () => {
    const s1 = mkCls({
      isOptimal: true,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE,
      solverStatus: 'OPTIMAL_WITHIN_TOLERANCE',
      terminationReason: 'GAP_TOLERANCE_SATISFIED'
    });
    const s2 = mkCls({
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      solverStatus: 'INFEASIBLE',
      terminationReason: 'INFEASIBLE'
    });
    const combined = combineTwoStageOutcome(s1, s2, { fellBackToStage1: true });
    assert.strictEqual(combined.ok, true);
    assert.strictEqual(combined.hasFeasibleIncumbent, true);
    assert.strictEqual(combined.isOptimal, false);
    assert.strictEqual(combined.certification, CERTIFICATION_STATUS.FEASIBLE_UNPROVEN);
  });

  test('1G. End-to-end telemetry preserves Stage 1 TIMEOUT when Stage 2 succeeds', () => {
    resetSolverTelemetry();
    const st = makeDec19State();
    const realSolve = global.solver.Solve.bind(global.solver);
    let callIdx = 0;
    const origSolve = global.solver.Solve;
    // Intercept Stage 1 to simulate the audit seed-3 timeout while Stage 2 converges
    global.solver.Solve = function (model) {
      callIdx++;
      if (callIdx === 1) {
        const res = realSolve({ ...model, options: { ...model.options, timeout: 1 } });
        // Force explicit TIMEOUT state in case fast CPU finished early
        if (global.solver.lastSolvedModel?.tableau) {
          global.solver.lastSolvedModel.tableau.terminationReason = 'TIMEOUT';
          global.solver.lastSolvedModel.tableau.remainingOpenNodes = 99;
        }
        return res;
      }
      return realSolve(model);
    };
    try {
      const out = solveModel(st, { twoStage: true, timeout: 5000, captureTelemetry: true });
      if (out.feasible) {
        assert.strictEqual(out.isOptimal, false);
        assert.strictEqual(out.isProvenOptimal, false);
        assert.strictEqual(out.certification, CERTIFICATION_STATUS.FEASIBLE_TIMEOUT);
        assert.strictEqual(out.solverStatus, 'FEASIBLE_TIMEOUT');
        assert.strictEqual(out.twoStage.stage1.certification, CERTIFICATION_STATUS.FEASIBLE_TIMEOUT);
      } else {
        assert.strictEqual(out.certification, CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION);
      }
    } finally {
      global.solver.Solve = origSolve;
    }
  });

  // ── 2. Canonical Ingredient Ordering (10 Seeded Permutations + Seed-3 Fixture) ──
  test('2. 10 seeded permutations (incl. seed-3) produce identical model, objectives, totals, IDs, and B&C nodes', () => {
    const baseSt = makeDec19State();
    const baseBuilt = buildDietMilpModel(baseSt);
    const baseHash = sha256(JSON.stringify(baseBuilt.model));
    const baseOut = solveModel(baseSt, { twoStage: true, timeout: 5000 });
    assert.strictEqual(baseOut.feasible, true);
    assert.strictEqual(baseOut.twoStage.stage1.certification, CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE);
    const baseIds = baseOut.result.mealResults[0].items.map(i => i.id);
    const baseS1Obj = baseOut.twoStage.stage1.objective;
    const baseS1Nodes = baseOut.twoStage.stage1.branchAndCutIterations;

    for (let seed = 1; seed <= 10; seed++) {
      const shuffled = seededShuffle(exportData.ingredients, seed);
      const sorted = sortIngredientsCanonically(shuffled);
      assert.strictEqual(sorted.length, exportData.ingredients.length);
      const st = makeDec19State(shuffled);
      const built = buildDietMilpModel(st);
      assert.strictEqual(sha256(JSON.stringify(built.model)), baseHash, `Model hash differed on seed ${seed}`);

      const out = solveModel(st, { twoStage: true, timeout: 5000 });
      assert.strictEqual(out.feasible, true, `Seed ${seed} infeasible`);
      assert.strictEqual(out.twoStage.stage1.certification, baseOut.twoStage.stage1.certification, `Seed ${seed} S1 cert mismatch`);
      assert.ok(Math.abs(out.twoStage.stage1.objective - baseS1Obj) < 1e-9, `Seed ${seed} S1 obj mismatch`);
      assert.strictEqual(out.twoStage.stage1.branchAndCutIterations, baseS1Nodes, `Seed ${seed} S1 B&C node count mismatch`);
      assert.ok(Math.abs(out.result.totals.calories - baseOut.result.totals.calories) < 1e-6, `Seed ${seed} cal mismatch`);
      assert.deepStrictEqual(out.result.mealResults[0].items.map(i => i.id), baseIds, `Seed ${seed} selected IDs mismatch`);
    }
  });

  // ── 3. Minimum Meaningful Serving (>= 2 g) Invariant Rejection & Unit Semantics ──
  test('3. extractResults rejects sub-2 g values, accepts >= 2 g / mL / discrete, and excludes 0 g', () => {
    const customState = {
      targets: { calories: 500, protein: 40, carbs: 50, fat: 15 },
      targetModes: { calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact' },
      meals: [{ id: 'm0', name: 'All Food', pct: 100 }],
      ingredients: [
        { id: 'C004', name: 'Micro004', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, quantityMode: 'continuous' },
        { id: 'C046', name: 'Micro046', servingSize: 7, unit: 'g', calories: 45, protein: 0, carbs: 3, fat: 3.5, quantityMode: 'continuous' },
        { id: 'C199', name: 'Micro199', servingSize: 100, unit: 'g', calories: 200, protein: 5, carbs: 30, fat: 5, quantityMode: 'continuous' },
        { id: 'C200', name: 'Exact200', servingSize: 100, unit: 'g', calories: 300, protein: 20, carbs: 20, fat: 10, quantityMode: 'continuous' },
        { id: 'C201', name: 'Valid201', servingSize: 100, unit: 'g', calories: 300, protein: 20, carbs: 20, fat: 10, quantityMode: 'continuous' },
        { id: 'ZERO', name: 'ZeroItem', servingSize: 100, unit: 'g', calories: 400, protein: 0, carbs: 0, fat: 40, quantityMode: 'continuous' },
        { id: 'DISC', name: 'WholeEgg', servingSize: 50, unit: 'g', calories: 70, protein: 6, carbs: 0, fat: 5, quantityMode: 'discrete' },
        { id: 'DFRC', name: 'TinyDisc', servingSize: 50, unit: 'g', calories: 70, protein: 6, carbs: 0, fat: 5, quantityMode: 'discrete' },
        { id: 'DPKT', name: 'TwoGramPacket', servingSize: 2, unit: 'g', calories: 5, protein: 0, carbs: 1, fat: 0, quantityMode: 'discrete' },
        { id: 'DEGG', name: 'SmallUnitDisc', servingSize: 0.5, unit: 'egg', calories: 35, protein: 3, carbs: 0, fat: 2.5, quantityMode: 'discrete' },
        { id: 'ML01', name: 'OneMlOil', servingSize: 100, unit: 'mL', calories: 800, protein: 0, carbs: 0, fat: 90, quantityMode: 'continuous' },
        { id: 'ML02', name: 'TwoMlOil', servingSize: 100, unit: 'mL', calories: 800, protein: 0, carbs: 0, fat: 90, quantityMode: 'continuous' },
        { id: 'BULK', name: 'BulkFlour', servingSize: 3000, unit: 'g', calories: 10000, protein: 300, carbs: 2100, fat: 30, quantityMode: 'continuous' },
        { id: 'ZSRV', name: 'ZeroServingSize', servingSize: 0, unit: 'g', calories: 100, protein: 5, carbs: 10, fat: 2, quantityMode: 'continuous' }
      ],
      actuals: {}, eatenItems: {}, customFoods: []
    };
    const rawInvalid = {
      feasible: true,
      result: 0,
      x_0: 0.0004,         // 0.04 g -> rejected
      x_1: 0.46 / 7,       // 0.46 g -> rejected
      x_2: 0.0199,         // 1.99 g -> rejected
      x_3: 0.02,           // 2.00 g -> accepted
      x_4: 0.0201,         // 2.01 g -> accepted
      x_5: 0,              // 0 g -> excluded
      z_5: 1,              // z=1 with x=0 must never leak
      x_6: 2,              // 2 discrete eggs -> accepted
      z_6: 1,
      x_7: 0.2,            // fractional discrete -> rounded to 0, reported in omittedItems
      x_8: 1,              // 1 discrete 2 g packet -> accepted
      x_9: 1,              // 1 discrete 0.5 egg -> accepted
      x_10: 0.01,          // 1.0 mL -> rejected
      x_11: 0.02,          // 2.0 mL -> accepted
      x_12: 0.0007,        // 2.1 g (0.0007 * 3000) -> accepted
      x_13: 0.5            // degenerate servingSize 0 -> rejected
    };

    // Strict extraction MUST reject invalid sub-2 g values rather than silently dropping/rounding
    assert.throws(
      () => extractResults(rawInvalid, customState),
      (err) => {
        assert.strictEqual(err.code, 'MIN_QUANTITY_INVARIANT_VIOLATION');
        const badIds = new Set(err.violations.map(v => v.id));
        assert.deepStrictEqual([...badIds].sort(), ['C004', 'C046', 'C199', 'ML01', 'ZSRV']);
        return true;
      }
    );

    // Valid raw solution (>= 2 g, >= 2 mL, 0 g excluded) succeeds with exact totals
    const rawValid = { ...rawInvalid, x_0: 0, x_1: 0, x_2: 0, x_10: 0, x_13: 0 };
    const res = extractResults(rawValid, customState);
    const byId = new Map(res.mealResults[0].items.map(it => [it.id, it]));

    for (const excl of ['C004', 'C046', 'C199', 'ZERO', 'DFRC', 'ML01', 'ZSRV']) {
      assert.ok(!byId.has(excl), `Expected ${excl} to be excluded from meal items`);
    }

    assert.ok(byId.has('C200') && Math.abs(byId.get('C200').quantity - 2.0) < 1e-6);
    assert.ok(byId.has('C201') && Math.abs(byId.get('C201').quantity - 2.01) < 1e-6);
    assert.strictEqual(byId.get('C201').isMicroServing, false);
    assert.strictEqual(isMeaningfulSolverQuantity(1.999, 'g', 'continuous'), false);
    assert.strictEqual(isMeaningfulSolverQuantity(2.0, 'g', 'continuous'), true);
    assert.strictEqual(isMeaningfulSolverQuantity(2.01, 'g', 'continuous'), true);
    assert.strictEqual(isMeaningfulSolverQuantity(2.0, 'G', 'continuous'), true);
    assert.strictEqual(isMeaningfulSolverQuantity(2.0, 'mL', 'continuous'), true);
    assert.ok(byId.has('DISC') && byId.get('DISC').servings === 2);
    assert.ok(byId.has('DPKT') && byId.get('DPKT').servings === 1 && byId.get('DPKT').quantity === 2);
    assert.ok(byId.has('DEGG') && byId.get('DEGG').servings === 1 && byId.get('DEGG').quantity === 0.5);
    assert.ok(byId.has('ML02') && Math.abs(byId.get('ML02').quantity - 2.0) < 1e-6);
    assert.ok(byId.has('BULK') && Math.abs(byId.get('BULK').quantity - 2.1) < 1e-6);

    const omittedById = new Map(res.omittedItems.map(it => [it.id, it]));
    assert.ok(!omittedById.has('ZERO'), 'Exact 0 g item must not clutter omittedItems');
    assert.strictEqual(omittedById.get('DFRC')?.reason, 'below_discrete_unit');

    // Reconcile extracted calories strictly against retained items
    const expectedCal = 0.02 * 300 + 0.0201 * 300 + 2 * 70 + 1 * 5 + 1 * 35 + 0.02 * 800 + 0.0007 * 10000;
    assert.ok(Math.abs(res.totals.calories - expectedCal) < 1e-9);

    // LP relaxation mode still retains fractional discrete and sub-2 g diagnostics
    const lpRes = extractResults(rawInvalid, customState, { relaxIntegrality: true });
    const lpIds = new Set(lpRes.mealResults[0].items.map(it => it.id));
    assert.ok(lpIds.has('C004') && lpIds.has('C199') && lpIds.has('C200') && lpIds.has('DFRC'));
    assert.ok(!lpIds.has('ZERO'), 'Zero item must remain excluded even in LP relaxation mode');
  });

  // ── 3B. Eaten, Actual, Custom Food & Corrupted Zero-Lock Preservation ──
  test('3B. Eaten/actual items and custom foods stay intact while non-actual zero locks are rejected', () => {
    const customState = {
      targets: { calories: 500, protein: 40, carbs: 50, fat: 15 },
      targetModes: { calories: 'exact', protein: 'exact', carbs: 'exact', fat: 'exact' },
      meals: [{ id: 'm0', name: 'All Food', pct: 100 }],
      ingredients: [
        { id: 'ACT1', name: 'ActualOneGram', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, quantityMode: 'continuous' },
        { id: 'ACT0', name: 'ActualZeroGram', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, quantityMode: 'continuous' },
        { id: 'EAT1', name: 'EatenOneGram', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, quantityMode: 'continuous' },
        { id: 'BAD0', name: 'CorruptZeroLock', servingSize: 100, unit: 'g', calories: 100, protein: 10, carbs: 10, fat: 2, quantityMode: 'continuous' },
        { id: 'REC1', name: 'ValidRec', servingSize: 100, unit: 'g', calories: 200, protein: 20, carbs: 20, fat: 5, quantityMode: 'continuous' }
      ],
      actuals: {
        m0_ACT1: { actualQuantity: 1, plannedQuantityAtRecord: 100 },
        m0_ACT0: { actualQuantity: 0, plannedQuantityAtRecord: 50 }
      },
      eatenItems: {
        m0_EAT1: { plannedQuantity: 100, eatenQuantity: 1, lockQuantity: 1, isLocked: true, isCompleted: false },
        m0_BAD0: { plannedQuantity: 100, eatenQuantity: 0, lockQuantity: 0, isLocked: true, isCompleted: false }
      },
      customFoods: [
        {
          id: 'cf_salt',
          foodDefinitionId: 'cf_salt',
          name: 'Sea Salt',
          amount: 2,
          amountLogged: 2,
          amountEaten: 2,
          unit: 'g',
          servingSize: 2,
          quantityMode: 'continuous',
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
          confidence: { calories: 'known', protein: 'known', carbs: 'known', fat: 'known' },
          meal: 'm0'
        },
        {
          id: 'cf_bar',
          foodDefinitionId: 'cf_bar',
          name: 'Mini Candy',
          amount: 10,
          amountLogged: 10,
          amountEaten: 10,
          unit: 'g',
          servingSize: 10,
          quantityMode: 'continuous',
          calories: 45,
          protein: 1,
          carbs: 6,
          fat: 2,
          confidence: { calories: 'known', protein: 'known', carbs: 'known', fat: 'known' },
          meal: 'm0'
        }
      ]
    };
    const raw = {
      feasible: true,
      result: 0,
      x_0: 0.01,
      x_1: 0,
      x_2: 0.01,
      x_3: 0,
      z_3: 1, // must NOT leak BAD0 when !isActual and lockQuantity === 0
      x_4: 1.5
    };
    const res = extractResults(raw, customState);
    const byId = new Map(res.mealResults[0].items.map(it => [it.id, it]));
    assert.ok(byId.has('ACT1') && byId.get('ACT1').quantity === 1 && byId.get('ACT1').isActual === true);
    assert.ok(byId.has('ACT0') && byId.get('ACT0').quantity === 0 && byId.get('ACT0').isActual === true);
    assert.ok(byId.has('EAT1') && byId.get('EAT1').quantity === 1 && byId.get('EAT1').isLocked === true);
    assert.ok(!byId.has('BAD0'), 'Non-actual corrupted lockQuantity=0 must never leak via z > 0.5');
    assert.ok(byId.has('REC1') && byId.get('REC1').quantity === 150);

    // Custom food aggregation stays completely unaffected (including 2 g custom food)
    assert.strictEqual(res.customFoodTotals.calories, 45);
    assert.strictEqual(res.combinedTotals.calories, res.totals.calories + 45);
    const agg = aggregateIngredients(res, customState.customFoods, customState.eatenItems, customState.ingredients);
    const aggIds = new Set(agg.map(g => g.foodDefinitionId));
    assert.ok(aggIds.has('cf_salt'), '2 g custom food must remain in aggregateIngredients');
    assert.ok(aggIds.has('cf_bar'), 'Custom food must remain in aggregateIngredients');
    assert.ok(aggIds.has('ACT1') && aggIds.has('EAT1') && aggIds.has('REC1'));
    assert.ok(!aggIds.has('BAD0'));
  });

  // ── 3C. Reproduce Original dec19 All Food Zero-Quantity Regression End-to-End ──
  test('3C. dec19 All Food regression enforces hard >= 2 g MILP constraint with consistent totals', () => {
    const st = makeDec19State();
    st.meals = [{ id: 'meal_breakfast', name: 'All Food', pct: 100 }];
    const out = solveModel(st, { twoStage: true, timeout: 5000 });
    assert.strictEqual(out.feasible, true);

    // Solver satisfies true semi-continuous MILP optimum (no sub-2 g cheating)
    assert.ok(Math.abs(out.objectives.stage1 - 0.1800735867337143) < 1e-9, `Stage 1 objective changed: ${out.objectives.stage1}`);
    assert.ok(Math.abs(out.objectives.stage2 - 0.008479753995700012) < 1e-9, `Stage 2 objective changed: ${out.objectives.stage2}`);

    const items = out.result.mealResults[0].items;
    const itemIds = items.map(it => it.id);
    assert.strictEqual(items.length, 11, `Expected 11 valid items, got ${items.length}: ${itemIds.join(', ')}`);
    assert.ok(!itemIds.includes('45GJ'), 'Crispy Fried Onions must be excluded (0 g)');
    const milkPowder = items.find(it => it.id === '9WQN');
    assert.ok(milkPowder && milkPowder.quantity >= 2, `Milk Powder must be >= 2 g when included, got ${milkPowder?.quantity}`);

    // Every retained ingredient satisfies hard >= 2 g / 2 mL / 1 discrete invariant
    for (const it of items) {
      assert.ok(
        it.quantityMode === 'discrete' ? it.servings >= 1 : isMeaningfulSolverQuantity(it.quantity, it.unit, it.quantityMode),
        `Invalid retained item ${it.id}: ${it.quantity} ${it.unit} (${it.quantityMode})`
      );
    }

    // Nutritional totals match retained items with ZERO post-hoc dropping
    const sumCal = items.reduce((s, it) => s + it.calories, 0);
    assert.ok(Math.abs(sumCal - out.result.totals.calories) < 1e-9);
    assert.strictEqual(out.result.omittedItems.length, 0, 'Hard MILP constraint produces zero post-hoc omitted micro-servings');

    // Downstream aggregation & text export contain no zero-quantity leaked items
    const agg = aggregateIngredients(out.result, st.customFoods, st.eatenItems, st.ingredients);
    assert.ok(!agg.some(g => g.foodDefinitionId === '45GJ'));
    const summaryText = formatDailySummary(out.result, st.targets, st.customFoods, { targetModes: st.targetModes });
    assert.ok(!summaryText.includes('Crispy Fried Onions'));
    assert.ok(!summaryText.includes('(0 g)'));

    // Final UI rendering contains no zero-quantity or 1 g ingredients
    const makeEl = () => ({
      innerHTML: '',
      textContent: '',
      disabled: false,
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      removeEventListener() {},
      scrollIntoView() {},
      setAttribute() {},
      getAttribute() { return null; }
    });
    const elements = {
      'results-section': makeEl(),
      'results-placeholder': makeEl(),
      'meal-result-cards': makeEl(),
      'consumption-container': makeEl(),
      'unassigned-custom-cards': makeEl(),
      'infeasible-notice': makeEl()
    };
    const prevDocument = global.document;
    const prevState = {
      targets: state.targets,
      targetModes: state.targetModes,
      meals: state.meals,
      ingredients: state.ingredients,
      customFoods: state.customFoods,
      eatenItems: state.eatenItems,
      actuals: state.actuals,
      result: state.result
    };
    try {
      global.document = {
        getElementById: (id) => elements[id] || null,
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => ({
          _text: '',
          set textContent(v) {
            this._text = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          },
          get innerHTML() { return this._text; }
        })
      };
      state.targets = st.targets;
      state.targetModes = st.targetModes;
      state.meals = st.meals;
      state.ingredients = st.ingredients;
      state.customFoods = [];
      state.eatenItems = {};
      state.actuals = {};
      state.result = out.result;

      UI.renderResults({ scroll: false });
      const cardsHtml = elements['meal-result-cards'].innerHTML;
      const consHtml = elements['consumption-container'].innerHTML;
      assert.ok(!cardsHtml.includes('Crispy Fried Onions'));
      assert.ok(!cardsHtml.includes('>0 g<'), 'All Food card must not render 0 g ingredients');
      assert.ok(!cardsHtml.includes('>1 g<'), 'All Food card must not render 1 g ingredients');
      assert.ok(!consHtml.includes('Crispy Fried Onions'));
      assert.ok(!consHtml.includes('>0 g<'), 'Consolidated Consumption must not render 0 g ingredients');
      assert.ok(!consHtml.includes('>1 g<'), 'Consolidated Consumption must not render 1 g ingredients');
      assert.ok(cardsHtml.includes('Tyson Crispy Chicken Breast Strips') && cardsHtml.includes('Slate Protein Mocha Shake'));
    } finally {
      global.document = prevDocument;
      Object.assign(state, prevState);
    }
  });

  // ── 4. MIP Gap Diagnostics ──
  test('4. computeMipGap trigger classification & non-contradictory diagnostics across objective signs', () => {
    const fn = global.solver.computeMipGap;
    // Positive, abs-triggered
    const posAbs = fn(0.05, 0.0495, true, 0.001, 0.0001);
    assert.strictEqual(posAbs.gapTrigger, 'absolute');
    assert.strictEqual(posAbs.certified, true);
    assert.ok(posAbs.absSatisfied && !posAbs.relSatisfied);

    // Negative, abs-triggered (exact audit numbers)
    const negAbs = fn(-0.029735, -0.0302133, true, 0.001, 0.0001);
    assert.strictEqual(negAbs.gapTrigger, 'absolute');
    assert.strictEqual(negAbs.certified, true);
    assert.strictEqual((negAbs.relativeGap * 100).toFixed(4), '1.6085');
    assert.strictEqual((negAbs.relativeGapSym * 100).toFixed(4), '1.5831');
    assert.strictEqual(negAbs.relGapDenom, 0.029735);
    assert.strictEqual(negAbs.denomSym, 0.0302133);

    // Relative-triggered (large objective magnitude > 10)
    const relOnly = fn(100, 99.995, true, 0.001, 0.0001);
    assert.strictEqual(relOnly.gapTrigger, 'relative');
    assert.strictEqual(relOnly.certified, true);
    assert.ok(!relOnly.absSatisfied && relOnly.relSatisfied);

    // Both satisfied
    const both = fn(100, 99.9995, true, 0.001, 0.0001);
    assert.strictEqual(both.gapTrigger, 'both');
    assert.strictEqual(both.certified, true);

    // Zero and near-zero objective
    const zero = fn(0, 0, true, 0.001, 0.0001);
    assert.strictEqual(zero.gapTrigger, 'exact');
    assert.strictEqual(zero.relativeGapSym, 0);

    const nearZero = fn(0.0001, -0.0002, true, 0.001, 0.0001);
    assert.strictEqual(nearZero.gapTrigger, 'absolute');
    assert.strictEqual(nearZero.certified, true);
    assert.ok(Number.isFinite(nearZero.relativeGapSym));

    // formatSolveStatusLine uses run-specific absTolerance and distinguishes PROVEN_OPTIMAL
    const provenLine = formatSolveStatusLine({
      isOptimal: true,
      isProvenOptimal: true,
      certification: CERTIFICATION_STATUS.PROVEN_OPTIMAL,
      absoluteGap: 0
    });
    assert.ok(provenLine.includes('Proven optimal'));
    const customTolLine = formatSolveStatusLine({
      isOptimal: true,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE,
      absTolerance: 0.005,
      gapTrigger: 'absolute',
      absoluteGap: 0.002
    });
    assert.ok(customTolLine.includes('0.005') && !customTolLine.includes('0.001'));

    // Contradictory message check on telemetry
    const fakeSolver = {
      lastSolvedModel: {
        isMinimization: true,
        tolerance: 0.0001,
        absTolerance: 0.001,
        timeout: 1000,
        messages: [],
        tableau: {
          precision: 1e-8, height: 2, width: 3, nVars: 3, density: () => 0.5,
          simplexIters: 5, branchAndCutIterations: 5, remainingOpenNodes: 31,
          hasIncumbent: true, incumbentValue: -0.029735, rootLpBound: -0.031,
          bestBound: -0.0302133, terminationReason: 'GAP_TOLERANCE_SATISFIED',
          isIntegral: () => true
        }
      }
    };
    const telem = collectSolveTelemetry({
      phase: 'solve',
      built: { model: { optimize: 'cost', opType: 'min', constraints: { a: { max: 1 } }, variables: { x: { cost: -0.029735, a: 1 } }, binaries: { x: 1 } }, prefCostByVar: {} },
      solverInstance: fakeSolver,
      raw: { feasible: true, bounded: true, isIntegral: true, result: -0.029735 },
      result: { combinedTotals: {}, combinedDeviations: {} },
      timings: { modelBuildMs: 0, solveMs: 5, extractMs: 0, totalMs: 5 },
      customState: makeDec19State()
    });
    assert.strictEqual(telem.performance.finalStatus, 'OPTIMAL_WITHIN_TOLERANCE');
    assert.strictEqual(telem.performance.gapTrigger, 'absolute');
    assert.ok(!telem.debug.terminationReason.includes('<= 0.01%'));
    assert.ok(telem.debug.terminationReason.includes('via absolute criterion'));
    assert.ok(telem.debug.terminationReason.includes('31 open node(s)'));
  });

  // ── 5. Tableau nVars Accounting ──
  test('5. Tableau.addCutConstraints does not double-count cut slack variables (0, 1, multiple cuts)', () => {
    const s = createFreshSolver();
    // 0 cuts (LP)
    s.Solve({
      optimize: 'cost', opType: 'min',
      constraints: { c1: { min: 1 } },
      variables: { a: { cost: 1, c1: 1 } }
    });
    let tab = s.lastSolvedModel.tableau;
    assert.strictEqual(tab.nVars, tab.width + tab.height - 2, '0-cut LP nVars mismatch');

    // Multiple cuts (MILP)
    const raw = s.Solve({
      optimize: 'cost', opType: 'min',
      options: { tolerance: 0, timeout: 5000 },
      constraints: { c1: { max: 1 }, c2: { min: 1.5 } },
      variables: {
        x: { cost: 10, c1: 1 },
        y1: { cost: 2, c2: 1 },
        y2: { cost: 2, c2: 1 },
        y3: { cost: 2, c2: 1 }
      },
      binaries: { y1: 1, y2: 1, y3: 1 }
    });
    assert.strictEqual(raw.feasible, true);
    assert.strictEqual(raw.result, 4);
    tab = s.lastSolvedModel.tableau;
    assert.ok(tab.height > s.lastSolvedModel.nConstraints + 1, 'Expected at least 1 cut row');
    assert.strictEqual(tab.nVars, tab.width + tab.height - 2, 'MILP with cuts nVars must equal width + height - 2');
  });

  // ── 6. Two-Stage Model Dimensions ──
  test('6. Two-stage telemetry reports independent base, stage1, and stage2 dimensions accurately', () => {
    resetSolverTelemetry();
    const st = makeDec19State();
    const out = solveModel(st, { twoStage: true, timeout: 5000, captureTelemetry: true });
    assert.strictEqual(out.feasible, true);
    const dims = out.twoStage;
    const s1 = dims.stage1.dimensions;
    const s2 = dims.stage2.dimensions;
    assert.ok(s1 && s2, 'Both stage1 and stage2 dimensions must be present');
    assert.strictEqual(s1.stage1CapConstraints, 0);
    assert.strictEqual(s2.stage1CapConstraints, 1);
    assert.strictEqual(s2.totalConstraints, s1.totalConstraints + 1);
    assert.strictEqual(
      s1.expandedConstraints,
      s1.totalConstraints + s1.equalityTransformations + s1.binaryUpperBoundConstraints
    );
    assert.strictEqual(
      s2.expandedConstraints,
      s2.totalConstraints + s2.equalityTransformations + s2.binaryUpperBoundConstraints
    );
    assert.strictEqual(s1.tableauVars, s1.tableauCols + s1.tableauRows - 2);
    assert.strictEqual(s2.tableauVars, s2.tableauCols + s2.tableauRows - 2);
    assert.strictEqual(s1.cutVariables, s1.tableauRows - s1.expandedConstraints - 1);
    assert.strictEqual(s2.cutVariables, s2.tableauRows - s2.expandedConstraints - 1);
  });

  console.log(`\nSolver Reliability Audit Tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    throw new Error(`${failed} solver reliability audit test(s) failed`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runSolverReliabilityAuditTestSuite();
}
