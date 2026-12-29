// ══════════════════════════════════════════
// SOLVER — MILP model construction + invocation
// ══════════════════════════════════════════
// Uses javascript-lp-solver (loaded as global `solver` via vendor script).
// Mixed-Integer Linear Programming with binary selection variables (z_ij),
// serving bounds (minServings / maxServings), meal ingredient limits,
// deviation linearization with d+/d- auxiliary variables,
// and immutable actual portion observation locking.

import { state, ensureId, ensureIngredientId } from '../core/state.js';
import { Validation } from '../core/validation.js';
import { PRECISION } from '../core/precision.js';
import {
  CERTIFICATION_STATUS,
  extractModelDimensionsOnly,
  combineTwoStageOutcome,
  classifyMilpOutcome
} from './solverExecution.js';
import { buildDietMilpModel } from './solverModel.js';
import { resolveMicroObjectiveTimeout } from './solverObjectives.js';
import {
  resolveMealAndIngIds,
  findResultItem,
  hasAnyEatenItems,
  extractResults,
  recalculateSolverResultMicros
} from './solverResult.js';
import {
  validateRawMinQuantityInvariant,
  validateSolutionMinQuantity
} from '../core/minQuantity.js';
import { recalculateIntakeHistory } from '../core/history.js';
import {
  collectSolveTelemetry,
  recordSolveStarted,
  recordSolveCompleted
} from './solverStats.js';

export function calculateMacroCalories(pOrObj, carbs, fat) {
  if (typeof pOrObj === 'object' && pOrObj !== null) {
    const p = Number(pOrObj.protein) || 0;
    const c = Number(pOrObj.carbs) || 0;
    const f = Number(pOrObj.fat) || 0;
    return 4 * p + 4 * c + 9 * f;
  }
  const p = Number(pOrObj) || 0;
  const c = Number(carbs) || 0;
  const f = Number(fat) || 0;
  return 4 * p + 4 * c + 9 * f;
}

export function calculateMacroCalorieDelta(dPOrObj, dCarbs, dFat) {
  if (typeof dPOrObj === 'object' && dPOrObj !== null) {
    const dp = Number(dPOrObj.protein ?? dPOrObj.dP) || 0;
    const dc = Number(dPOrObj.carbs ?? dPOrObj.dC) || 0;
    const df = Number(dPOrObj.fat ?? dPOrObj.dF) || 0;
    return 4 * dp + 4 * dc + 9 * df;
  }
  const dp = Number(dPOrObj) || 0;
  const dc = Number(dCarbs) || 0;
  const df = Number(dFat) || 0;
  return 4 * dp + 4 * dc + 9 * df;
}

export const calcMacroCalories = calculateMacroCalories;
export const calcMacroCalorieDelta = calculateMacroCalorieDelta;

function isStage1NutritionVar(vName) {
  return (
    vName === 'dP_calories' || vName === 'dM_calories' ||
    vName === 'dP_protein' || vName === 'dM_protein' ||
    vName === 'dP_carbs' || vName === 'dM_carbs' ||
    vName === 'dP_fat' || vName === 'dM_fat' ||
    vName === 'e_macroKcal' ||
    vName === 'band_z' ||
    /^band_(s1|s2|e1|e2)_/.test(vName)
  );
}

function buildStageModel(baseModel, objectiveKey, costMap, extraCap = null) {
  const constraints = {};
  Object.entries(baseModel.constraints || {}).forEach(([k, v]) => {
    constraints[k] = { ...v };
  });
  const variables = {};
  Object.entries(baseModel.variables || {}).forEach(([vName, vObj]) => {
    const next = { ...vObj };
    delete next.cost;
    const c = costMap[vName] || 0;
    next[objectiveKey] = c !== 0 ? c : 0;
    if (extraCap && extraCap.coeffs[vName]) {
      next[extraCap.name] = extraCap.coeffs[vName];
    }
    variables[vName] = next;
  });
  if (extraCap) {
    constraints[extraCap.name] = { max: extraCap.max };
  }
  const staged = {
    optimize: objectiveKey,
    opType: 'min',
    constraints,
    variables,
    options: { ...(baseModel.options || {}) }
  };
  if (baseModel.binaries) staged.binaries = { ...baseModel.binaries };
  if (baseModel.ints) staged.ints = { ...baseModel.ints };
  return staged;
}

function evaluateLinearCost(costMap, raw) {
  let sum = 0;
  for (const [vName, coeff] of Object.entries(costMap)) {
    if (!coeff) continue;
    const val = typeof raw?.[vName] === 'number' ? raw[vName] : 0;
    sum += val * coeff;
  }
  return sum;
}

export function solveModel(customState = state, {
  validate = false,
  relaxIntegrality = false,
  excludeUnrecordedIngredientId = null,
  excludeVars = null,
  includeTotalErrorConstraint = null,
  includeSevenDimErrorModel = false,
  microObjectives = null,
  nutrientBands = null,
  twoStage = undefined,
  stage1Tolerance = 1e-4,
  stage1AbsTolerance = 1e-5,
  timeout = undefined,
  tolerance = PRECISION.SOLVER_MIP_GAP_TOLERANCE,
  captureTelemetry = false
} = {}) {
  const effectiveBandConfig = nutrientBands ?? customState?.nutrientBands ?? microObjectives ?? customState?.microObjectives ?? null;
  const effectiveTimeout = (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0)
    ? timeout
    : ((typeof customState?.solverTimeoutMs === 'number' && customState.solverTimeoutMs > 0)
      ? customState.solverTimeoutMs
      : resolveMicroObjectiveTimeout(effectiveBandConfig, PRECISION.SOLVER_TIMEOUT_MS));

  const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now());
  const totalT0 = captureTelemetry ? nowMs() : 0;

  if (validate) {
    const errors = Validation.validateAll(customState);
    if (errors.length > 0) {
      if (captureTelemetry) {
        recordSolveCompleted(collectSolveTelemetry({
          phase: 'validation_error',
          errors,
          timings: { totalMs: nowMs() - totalT0 },
          customState
        }));
      }
      return { feasible: false, objective: Infinity, raw: null, result: null, errors };
    }
  }

  const buildT0 = captureTelemetry ? nowMs() : 0;
  let built;
  try {
    built = buildDietMilpModel(customState, {
      relaxIntegrality,
      excludeUnrecordedIngredientId,
      excludeVars,
      includeTotalErrorConstraint,
      includeSevenDimErrorModel,
      microObjectives: effectiveBandConfig,
      nutrientBands: effectiveBandConfig,
      timeout: effectiveTimeout,
      tolerance
    });
  } catch (e) {
    const errMsg = e.message || 'Invalid optimization model configuration.';
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'validation_error',
        errors: [errMsg],
        timings: { totalMs: nowMs() - totalT0 },
        customState
      }));
    }
    return { feasible: false, objective: Infinity, raw: null, result: null, errors: [errMsg] };
  }
  const modelBuildMs = captureTelemetry ? (nowMs() - buildT0) : 0;
  const { model, targets, meals, ingredients, actuals, eatenItems, customFoods } = built;
  const useTwoStage = twoStage !== undefined ? Boolean(twoStage) : Boolean(built.nutrientBands?.enabled);

  // Invoke solver
  let raw;
  let cls;
  let solverInstance = null;
  let twoStageInfo = null;
  const stage1Costs = {};
  const stage2Costs = {};
  Object.entries(model.variables || {}).forEach(([vName, vObj]) => {
    const c = typeof vObj?.cost === 'number' ? vObj.cost : 0;
    if (c === 0) return;
    if (isStage1NutritionVar(vName)) {
      stage1Costs[vName] = c;
    } else {
      stage2Costs[vName] = c;
    }
  });
  built.stage1Costs = stage1Costs;
  built.stage2Costs = stage2Costs;

  const solveT0 = captureTelemetry ? nowMs() : 0;
  try {
    solverInstance = typeof solver !== 'undefined' ? solver : (typeof window !== 'undefined' ? window.solver : null);
    if (!solverInstance || typeof solverInstance.Solve !== 'function') {
      throw new Error('LP Solver library is not loaded. Please ensure solver.js is included.');
    }

    if (useTwoStage) {
      // Stage 1: nutritional adequacy + bands + worst violation.
      // Stage 2: meal allocation, food preferences/dislikes, simplicity, quantity, boundary excess.
      const stage1Model = buildStageModel(model, 'stage1Cost', stage1Costs);
      const t1 = nowMs();
      const raw1 = solverInstance.Solve(stage1Model);
      const s1Ms = nowMs() - t1;
      const cls1 = classifyMilpOutcome({
        model: stage1Model,
        raw: raw1,
        solverInstance,
        tolerance,
        absTolerance: stage1Model?.options?.absTolerance ?? 0,
        timeoutMs: effectiveTimeout,
        elapsedMs: s1Ms
      });
      const stage1Tab = solverInstance?.lastSolvedModel?.tableau || null;
      const stage1Dimensions = extractModelDimensionsOnly(stage1Model, solverInstance);
      const snapshotTabTelemetry = (tabRef) => {
        const tel = tabRef?.telemetry;
        if (!tel || typeof tel !== 'object') return null;
        const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        return {
          simplexPivots: numOrNull(tel.simplexPivots),
          feasibleIntegerSolutionsFound: numOrNull(tel.feasibleIntegerSolutionsFound),
          incumbentImprovements: numOrNull(tel.incumbentImprovements),
          cutsGenerated: numOrNull(tel.cutsGenerated),
          cutsAccepted: numOrNull(tel.cutsAccepted),
          cutConstraintsApplied: numOrNull(tel.cutConstraintsApplied)
        };
      };
      const makeStageSnapshot = (clsStage, objVal, ms, tabRef, dimsRef) => ({
        ok: Boolean(clsStage?.ok),
        hasIncumbent: Boolean(clsStage?.hasFeasibleIncumbent),
        solverStatus: clsStage?.solverStatus ?? null,
        certification: clsStage?.certification ?? CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        terminationReason: clsStage?.terminationReason ?? null,
        isOptimal: Boolean(clsStage?.isOptimal),
        isProvenOptimal: Boolean(clsStage?.isProvenOptimal),
        objective: (typeof objVal === 'number' && Number.isFinite(objVal)) ? objVal : null,
        bestBound: clsStage?.bestBound ?? null,
        absoluteGap: clsStage?.absoluteGap ?? null,
        relativeGap: clsStage?.relativeGap ?? null,
        relativeGapSym: clsStage?.relativeGapSym ?? null,
        relGapDenom: clsStage?.relGapDenom ?? null,
        denomSym: clsStage?.denomSym ?? null,
        gapTrigger: clsStage?.gapTrigger ?? null,
        absTolerance: clsStage?.absToleranceUsed ?? null,
        relTolerance: clsStage?.relToleranceUsed ?? null,
        remainingOpenNodes: typeof tabRef?.remainingOpenNodes === 'number'
          ? tabRef.remainingOpenNodes
          : (clsStage?.remainingOpenNodes ?? null),
        branchAndCutIterations: typeof tabRef?.branchAndCutIterations === 'number'
          ? tabRef.branchAndCutIterations
          : null,
        simplexLPSolves: typeof tabRef?.simplexIters === 'number'
          ? tabRef.simplexIters
          : null,
        telemetry: snapshotTabTelemetry(tabRef),
        elapsedMs: ms,
        dimensions: dimsRef
      });

      if (!cls1.ok || !cls1.hasFeasibleIncumbent) {
        raw = raw1;
        cls = combineTwoStageOutcome(cls1, null);
        twoStageInfo = {
          enabled: true,
          limitingStage: 'stage1',
          largerGapStage: null,
          stage1: makeStageSnapshot(cls1, null, s1Ms, stage1Tab, stage1Dimensions),
          stage2: { skipped: true, fellBackToStage1: false, reason: 'stage1_no_incumbent' }
        };
      } else {
        const s1MinCheck = !relaxIntegrality
          ? validateRawMinQuantityInvariant(raw1, built)
          : { ok: true, violations: [], error: null };
        if (!s1MinCheck.ok) {
          return {
            feasible: false,
            hasFeasibleIncumbent: false,
            isProvenInfeasible: false,
            isOptimal: false,
            isProvenOptimal: false,
            certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
            solverStatus: 'INVARIANT_VIOLATION',
            terminationReason: cls1.terminationReason,
            violations: s1MinCheck.violations,
            objective: Infinity,
            raw: null,
            result: null,
            timeoutMs: effectiveTimeout,
            errors: [s1MinCheck.error]
          };
        }
        const j1 = evaluateLinearCost(stage1Costs, raw1);
        const stage1Snap = makeStageSnapshot(cls1, j1, s1Ms, stage1Tab, stage1Dimensions);
        const relTol = (typeof stage1Tolerance === 'number' && Number.isFinite(stage1Tolerance) && stage1Tolerance >= 0)
          ? stage1Tolerance
          : 1e-4;
        const absTol = (typeof stage1AbsTolerance === 'number' && Number.isFinite(stage1AbsTolerance) && stage1AbsTolerance >= 0)
          ? stage1AbsTolerance
          : 1e-5;
        const capTol = Math.max(absTol, relTol * Math.max(1, Math.abs(j1)));

        const hasStage2Terms = Object.keys(stage2Costs).length > 0;
        if (!hasStage2Terms) {
          raw = raw1;
          cls = combineTwoStageOutcome(cls1, null);
          twoStageInfo = {
            enabled: true,
            limitingStage: 'stage1',
            largerGapStage: null,
            stage1Tolerance: capTol,
            stage1: stage1Snap,
            stage2: { skipped: true, fellBackToStage1: false, reason: 'no_stage2_terms' }
          };
        } else {
          const stage2Model = buildStageModel(model, 'stage2Cost', stage2Costs, {
            name: 'stage1_cap',
            coeffs: stage1Costs,
            max: j1 + capTol
          });
          const t2 = nowMs();
          const raw2 = solverInstance.Solve(stage2Model);
          const s2Ms = nowMs() - t2;
          const cls2 = classifyMilpOutcome({
            model: stage2Model,
            raw: raw2,
            solverInstance,
            tolerance,
            absTolerance: stage2Model?.options?.absTolerance ?? 0,
            timeoutMs: effectiveTimeout,
            elapsedMs: s2Ms
          });
          const stage2Tab = solverInstance?.lastSolvedModel?.tableau || null;
          const stage2Dimensions = extractModelDimensionsOnly(stage2Model, solverInstance);

          const s2MinCheck = (!relaxIntegrality && cls2.ok && cls2.hasFeasibleIncumbent)
            ? validateRawMinQuantityInvariant(raw2, built)
            : { ok: true, violations: [], error: null };
          const j1After = (cls2.ok && cls2.hasFeasibleIncumbent && s2MinCheck.ok) ? evaluateLinearCost(stage1Costs, raw2) : Infinity;
          const j2After = (cls2.ok && cls2.hasFeasibleIncumbent && s2MinCheck.ok) ? evaluateLinearCost(stage2Costs, raw2) : null;
          const preservedStage1 = cls2.ok && cls2.hasFeasibleIncumbent && s2MinCheck.ok && (j1After <= j1 + capTol + 1e-4);

          if (preservedStage1) {
            raw = raw2;
            cls = combineTwoStageOutcome(cls1, cls2, { fellBackToStage1: false });
            twoStageInfo = {
              enabled: true,
              limitingStage: cls.limitingStage,
              largerGapStage: cls.largerGapStage,
              stage1Tolerance: capTol,
              stage1: stage1Snap,
              stage2: {
                ...makeStageSnapshot(cls2, j2After, s2Ms, stage2Tab, stage2Dimensions),
                fellBackToStage1: false,
                stage1ObjectiveAfter: j1After,
                stage1Drift: j1After - j1
              }
            };
          } else {
            // Preserve the verified Stage 1 nutritional solution when Stage 2 fails/times out/drifts/violates invariant,
            // while refusing to claim full optimality if Stage 2 timed out or failed unexpectedly.
            raw = raw1;
            cls = combineTwoStageOutcome(cls1, cls2, { fellBackToStage1: true });
            twoStageInfo = {
              enabled: true,
              limitingStage: cls.limitingStage,
              largerGapStage: cls.largerGapStage,
              stage1Tolerance: capTol,
              stage1: stage1Snap,
              stage2: {
                ...makeStageSnapshot(cls2, null, s2Ms, stage2Tab, stage2Dimensions),
                ok: false,
                fellBackToStage1: true,
                stage1ObjectiveAfter: Number.isFinite(j1After) ? j1After : null,
                stage1Drift: Number.isFinite(j1After) ? (j1After - j1) : null,
                reason: !s2MinCheck.ok
                  ? 'stage2_invariant_violation'
                  : (cls2.ok ? 'stage1_cap_drift' : cls2.solverStatus)
              }
            };
          }
        }
      }
    } else {
      raw = solverInstance.Solve(model);
      cls = classifyMilpOutcome({
        model,
        raw,
        solverInstance,
        tolerance,
        absTolerance: model?.options?.absTolerance ?? 0,
        timeoutMs: effectiveTimeout,
        elapsedMs: nowMs() - solveT0
      });
    }
  } catch (e) {
    const errMsg = 'Solver error: ' + (e.message || 'unknown failure.');
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'solver_error',
        built,
        solverInstance,
        errors: [errMsg],
        timings: {
          modelBuildMs,
          solveMs: nowMs() - solveT0,
          totalMs: nowMs() - totalT0
        },
        customState
      }));
    }
    return { feasible: false, objective: Infinity, raw: null, result: null, errors: [errMsg] };
  }
  const solveMs = captureTelemetry ? (nowMs() - solveT0) : 0;

  if (!cls.ok) {
    const errors = [cls.error];
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: cls.status === 'infeasible' ? 'infeasible' : 'solve',
        built,
        solverInstance,
        raw: raw || null,
        result: null,
        errors,
        timings: {
          modelBuildMs,
          solveMs,
          totalMs: nowMs() - totalT0
        },
        twoStageInfo,
        overallClassification: cls,
        customState
      }));
    }
    return {
      feasible: false,
      hasFeasibleIncumbent: cls.hasFeasibleIncumbent,
      isProvenInfeasible: cls.isProvenInfeasible,
      isOptimal: false,
      isProvenOptimal: false,
      certification: cls.certification || CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      solverStatus: cls.solverStatus,
      ...(cls.terminationReason ? { terminationReason: cls.terminationReason } : {}),
      bestBound: cls.bestBound,
      absoluteGap: cls.absoluteGap,
      relativeGap: cls.relativeGap,
      relativeGapSym: cls.relativeGapSym,
      relGapDenom: cls.relGapDenom,
      gapTrigger: cls.gapTrigger,
      absTolerance: cls.absToleranceUsed,
      relTolerance: cls.relToleranceUsed,
      remainingOpenNodes: cls.remainingOpenNodes,
      objective: Infinity,
      objectives: {
        mode: useTwoStage ? 'two_stage' : 'single_stage',
        stage1: null,
        stage2: null,
        total: null,
        activeSolveObjective: null,
        comparableToStage1Cap: false,
        fellBackToStage1: Boolean(twoStageInfo?.stage2?.fellBackToStage1)
      },
      raw: (!cls.restorationMismatch && (cls.solverStatus === 'TIMEOUT_NO_INCUMBENT' || cls.solverStatus === 'NUMERICAL_FAILURE')) ? null : (raw || null),
      ...(cls.restorationMismatch ? { restorationMismatch: true, incumbentValue: cls.incumbentValue, restorationDiff: cls.restorationDiff } : {}),
      result: null,
      timeoutMs: effectiveTimeout,
      ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
      errors
    };
  }

  const extractT0 = captureTelemetry ? nowMs() : 0;
  const targetModes = customState?.targetModes || state.targetModes || {};

  if (!relaxIntegrality) {
    const rawMinCheck = validateRawMinQuantityInvariant(raw, built);
    if (!rawMinCheck.ok) {
      if (captureTelemetry) {
        recordSolveCompleted(collectSolveTelemetry({
          phase: 'solver_error',
          built,
          solverInstance,
          raw: null,
          result: null,
          errors: [rawMinCheck.error],
          timings: { modelBuildMs, solveMs, totalMs: nowMs() - totalT0 },
          twoStageInfo,
          overallClassification: cls,
          customState
        }));
      }
      return {
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        isOptimal: false,
        isProvenOptimal: false,
        certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        solverStatus: 'INVARIANT_VIOLATION',
        terminationReason: cls.terminationReason,
        violations: rawMinCheck.violations,
        objective: Infinity,
        raw: null,
        result: null,
        timeoutMs: effectiveTimeout,
        ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
        errors: [rawMinCheck.error]
      };
    }
  }

  let result;
  try {
    result = extractResults(
      raw,
      { targets, targetModes, meals, ingredients, actuals, eatenItems, customFoods },
      { relaxIntegrality }
    );
  } catch (e) {
    const errMsg = e?.message || 'Solution extraction failed minimum quantity invariant check.';
    const violations = Array.isArray(e?.violations) ? e.violations : [];
    if (captureTelemetry) {
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'solver_error',
        built,
        solverInstance,
        raw: null,
        result: null,
        errors: [errMsg],
        timings: { modelBuildMs, solveMs, totalMs: nowMs() - totalT0 },
        twoStageInfo,
        overallClassification: cls,
        customState
      }));
    }
    return {
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      solverStatus: e?.code === 'MIN_QUANTITY_INVARIANT_VIOLATION' ? 'INVARIANT_VIOLATION' : 'SOLVER_ERROR',
      terminationReason: cls.terminationReason,
      violations,
      objective: Infinity,
      raw: null,
      result: null,
      timeoutMs: effectiveTimeout,
      ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
      errors: [errMsg]
    };
  }

  if (!relaxIntegrality) {
    const solMinCheck = validateSolutionMinQuantity(result, { ingredients });
    if (!solMinCheck.ok) {
      return {
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        isOptimal: false,
        isProvenOptimal: false,
        certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        solverStatus: 'INVARIANT_VIOLATION',
        terminationReason: cls.terminationReason,
        violations: solMinCheck.violations,
        objective: Infinity,
        raw: null,
        result: null,
        timeoutMs: effectiveTimeout,
        ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
        errors: [solMinCheck.error]
      };
    }
  }

  const extractMs = captureTelemetry ? (nowMs() - extractT0) : 0;

  if (captureTelemetry) {
    recordSolveCompleted(collectSolveTelemetry({
      phase: 'solve',
      built,
      solverInstance,
      raw,
      result,
      errors: [],
      timings: {
        modelBuildMs,
        solveMs,
        extractMs,
        totalMs: nowMs() - totalT0
      },
      twoStageInfo,
      overallClassification: cls,
      customState
    }));
  }

  const evalStage1 = evaluateLinearCost(stage1Costs, raw);
  const fellBackToStage1 = Boolean(twoStageInfo?.stage2?.fellBackToStage1);
  const stage2Skipped = Boolean(twoStageInfo?.stage2?.skipped);
  const evalStage2 = (useTwoStage && (fellBackToStage1 || stage2Skipped))
    ? null
    : evaluateLinearCost(stage2Costs, raw);
  const objectives = {
    mode: useTwoStage ? 'two_stage' : 'single_stage',
    stage1: evalStage1,
    stage2: evalStage2,
    total: (evalStage2 !== null) ? (evalStage1 + evalStage2) : evalStage1,
    activeSolveObjective: raw.result,
    comparableToStage1Cap: Boolean(useTwoStage && !fellBackToStage1 && !stage2Skipped),
    fellBackToStage1
  };

  return {
    feasible: true,
    hasFeasibleIncumbent: true,
    isProvenInfeasible: false,
    objective: useTwoStage ? evalStage1 : raw.result, // Deprecated scalar alias — Stage 1 nutrition objective in two-stage mode; internal callers should use `objectives`
    objectives,
    raw,
    result,
    ...(cls.terminationReason ? { terminationReason: cls.terminationReason } : {}),
    solverStatus: cls.solverStatus,
    certification: cls.certification,
    isOptimal: cls.isOptimal,
    isProvenOptimal: cls.isProvenOptimal,
    bestBound: cls.bestBound,
    absoluteGap: cls.absoluteGap,
    relativeGap: cls.relativeGap,
    relativeGapSym: cls.relativeGapSym,
    relGapDenom: cls.relGapDenom,
    gapTrigger: cls.gapTrigger,
    absTolerance: cls.absToleranceUsed,
    relTolerance: cls.relToleranceUsed,
    remainingOpenNodes: cls.remainingOpenNodes,
    noise: cls.noise,
    timeoutMs: effectiveTimeout,
    activeMicroObjectives: built.activeMicroObjectives,
    nutrientBands: built.nutrientBands,
    microOptimization: built.microOptimization,
    ...(twoStageInfo ? { twoStage: twoStageInfo } : {}),
    errors: []
  };
}

export const Optimization = {
  /**
   * Runs validation, builds MILP model, solves, and writes state.result.
   * preserveActuals: whether to keep recorded actual portion constraints (default: false).
   */
  solve({ preserveActuals = false, timeout = undefined, tolerance = undefined, microObjectives = undefined, nutrientBands = undefined, twoStage = undefined } = {}) {
    recordSolveStarted();
    const errors = Validation.validateAll();
    if (errors.length > 0) {
      if (!hasAnyEatenItems()) {
        state.result = null;
      }
      recordSolveCompleted(collectSolveTelemetry({
        phase: 'validation_error',
        errors,
        customState: state
      }));
      return { errors };
    }

    if (!preserveActuals) {
      if (state.actuals) {
        const eatenKeys = new Set(Object.keys(state.eatenItems || {}));
        Object.keys(state.actuals).forEach(key => {
          if (!eatenKeys.has(key)) {
            delete state.actuals[key];
          }
        });
      }
    }

    state.meals.forEach((m, idx) => ensureId(m, `meal_${idx}`));
    state.ingredients.forEach((ing) => ensureIngredientId(ing, state.ingredients));

    // Keep any historical food-log entries consistent with newly populated ingredient micronutrients
    const historySync = recalculateIntakeHistory(state.intakeHistory, state.ingredients, {
      customFoods: state.customFoods
    });
    if (historySync.changed) {
      state.intakeHistory = historySync.intakeHistory;
    }
    state.backfillReport = {
      processedCount: historySync.processedCount,
      updatedCount: historySync.updatedCount,
      unavailableCount: historySync.unavailableCount,
      unavailableRecords: historySync.unavailableRecords
    };

    const solveOpts = { validate: false, captureTelemetry: true };
    if (nutrientBands !== undefined) {
      solveOpts.nutrientBands = nutrientBands;
    } else if (microObjectives !== undefined) {
      solveOpts.microObjectives = microObjectives;
    }
    if (twoStage !== undefined) {
      solveOpts.twoStage = twoStage;
    }
    if (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) {
      solveOpts.timeout = timeout;
    }
    if (typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance >= 0) {
      solveOpts.tolerance = tolerance;
    }
    const outcome = solveModel(state, solveOpts);
    if (!outcome.feasible || outcome.errors?.length > 0) {
      return { errors: outcome.errors?.length ? outcome.errors : ['Optimization failed to find a feasible solution.'] };
    }

    const finalCheck = validateSolutionMinQuantity(outcome.result, { ingredients: state.ingredients });
    if (!finalCheck.ok) {
      return { errors: [finalCheck.error], violations: finalCheck.violations };
    }

    state.result = {
      ...outcome.result,
      solveInfo: {
        status: outcome.solverStatus ?? null,
        certification: outcome.certification ?? null,
        isOptimal: Boolean(outcome.isOptimal),
        isProvenOptimal: Boolean(outcome.isProvenOptimal),
        terminationReason: outcome.terminationReason ?? null,
        bestBound: outcome.bestBound ?? null,
        absoluteGap: outcome.absoluteGap ?? null,
        relativeGap: outcome.relativeGap ?? null,
        relativeGapSym: outcome.relativeGapSym ?? null,
        relGapDenom: outcome.relGapDenom ?? null,
        gapTrigger: outcome.gapTrigger ?? null,
        absTolerance: outcome.absTolerance ?? null,
        relTolerance: outcome.relTolerance ?? null,
        remainingOpenNodes: outcome.remainingOpenNodes ?? null,
        timeoutMs: outcome.timeoutMs ?? null,
        microOptimizationEnabled: Boolean(outcome.microOptimization?.enabled),
        microOptimizationWeight: outcome.microOptimization?.weight ?? null,
        microNotices: outcome.microOptimization?.notices || [],
        twoStage: outcome.twoStage || null
      }
    };
    return { result: state.result };
  },

  /**
   * Retroactively calculates sodium, fiber, and potassium across all historical
   * food-log snapshots and any active solver result.
   */
  recalculateHistoricalNutrients(options = {}) {
    const historyRes = recalculateIntakeHistory(state.intakeHistory, state.ingredients, {
      customFoods: state.customFoods,
      ...options
    });
    if (historyRes.changed) {
      state.intakeHistory = historyRes.intakeHistory;
    }
    state.backfillReport = {
      processedCount: historyRes.processedCount,
      updatedCount: historyRes.updatedCount,
      unavailableCount: historyRes.unavailableCount,
      unavailableRecords: historyRes.unavailableRecords
    };

    let resultChanged = false;
    if (state.result) {
      const resultRes = recalculateSolverResultMicros(
        state.result,
        state.ingredients,
        state.customFoods,
        state.meals,
        options
      );
      if (resultRes.changed) {
        state.result = resultRes.result;
        resultChanged = true;
      }
    }

    return {
      intakeHistory: state.intakeHistory,
      result: state.result,
      changed: historyRes.changed || resultChanged,
      processedCount: historyRes.processedCount,
      updatedCount: historyRes.updatedCount,
      unavailableCount: historyRes.unavailableCount,
      unavailableRecords: historyRes.unavailableRecords
    };
  },

  recordActual(mealRef, ingRef, actualQuantity, plannedQuantityAtRecord) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    const actQty = Number(actualQuantity);

    const existingItem = findResultItem(mealId, ingId);
    const planQty = typeof plannedQuantityAtRecord === 'number'
      ? plannedQuantityAtRecord
      : (typeof existingItem?.plannedQuantity === 'number' ? existingItem.plannedQuantity : null);

    if (planQty !== null && Math.abs(actQty - planQty) < 0.001) {
      return Optimization.clearActual(mealRef, ingRef);
    }

    if (!state.actuals) state.actuals = {};
    const key = `${mealId}_${ingId}`;
    state.actuals[key] = {
      actualQuantity: actQty,
      plannedQuantityAtRecord: planQty !== null ? planQty : actQty
    };
    return Optimization.solve({ preserveActuals: true });
  },

  clearActual(mealRef, ingRef) {
    const { mealId, ingId } = resolveMealAndIngIds(mealRef, ingRef);
    if (!state.actuals) return Optimization.solve({ preserveActuals: true });
    delete state.actuals[`${mealId}_${ingId}`];
    return Optimization.solve({ preserveActuals: true });
  },

  clearAllActuals() {
    state.actuals = {};
    return Optimization.solve({ preserveActuals: false });
  },

  _extract(raw) {
    return extractResults(raw, state);
  }
};

