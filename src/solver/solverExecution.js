// ══════════════════════════════════════════
// SOLVER EXECUTION — MILP invocation, gap calculation, integrality & certification
// ══════════════════════════════════════════
// Pure execution/classification boundary with no dependency on app state,
// solver model construction, or telemetry collection.

import { PRECISION, RAW_INTEGRALITY_TOL } from '../core/precision.js';
import { validateModelLinkMinInvariant } from '../core/minQuantity.js';

export function getVendorComputeMipGap(solverInstance = null) {
  const fn = solverInstance?.computeMipGap
    || (typeof globalThis !== 'undefined' && globalThis.solver?.computeMipGap)
    || (typeof window !== 'undefined' && window.solver?.computeMipGap)
    || null;
  if (typeof fn !== 'function') {
    throw new Error('Vendor solver computeMipGap helper is not loaded.');
  }
  return fn;
}

export function computeMipGap(incumbent, bound, {
  isMin = true,
  absTol = 0,
  relTol = 0,
  solverInstance = null
} = {}) {
  const fn = getVendorComputeMipGap(solverInstance);
  return fn(incumbent, bound, isMin, absTol, relTol);
}

export const CERTIFICATION_STATUS = Object.freeze({
  PROVEN_OPTIMAL: 'PROVEN_OPTIMAL',
  OPTIMAL_WITHIN_TOLERANCE: 'OPTIMAL_WITHIN_TOLERANCE',
  FEASIBLE_UNPROVEN: 'FEASIBLE_UNPROVEN',
  FEASIBLE_TIMEOUT: 'FEASIBLE_TIMEOUT',
  NO_FEASIBLE_SOLUTION: 'NO_FEASIBLE_SOLUTION'
});

const CERTIFICATION_RANK = Object.freeze({
  [CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION]: 0,
  [CERTIFICATION_STATUS.FEASIBLE_TIMEOUT]: 1,
  [CERTIFICATION_STATUS.FEASIBLE_UNPROVEN]: 2,
  [CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE]: 3,
  [CERTIFICATION_STATUS.PROVEN_OPTIMAL]: 4
});

export function extractModelDimensionsOnly(model, solverInstance = null) {
  if (!model || typeof model !== 'object') return null;
  const lm = solverInstance?.lastSolvedModel || null;
  const tab = lm?.tableau || null;
  const varNames = Object.keys(model.variables || {});
  const totalVariables = varNames.length;
  const binSet = new Set(Object.keys(model.binaries || {}));
  const intOnlySet = new Set(Object.keys(model.ints || {}).filter(k => !binSet.has(k)));
  const binaryVariables = binSet.size;
  const integerVariables = intOnlySet.size;
  const continuousVariables = Math.max(0, totalVariables - binaryVariables - integerVariables);

  const constraints = model.constraints || {};
  const constraintNames = Object.keys(constraints);
  const totalConstraints = constraintNames.length;
  let equalityConstraints = 0;
  let minOnlyConstraints = 0;
  let maxOnlyConstraints = 0;
  let rangeConstraints = 0;
  let stage1CapConstraints = 0;

  for (const cName of constraintNames) {
    if (cName === 'stage1_cap') stage1CapConstraints++;
    const c = constraints[cName];
    if (!c || typeof c !== 'object') continue;
    if (c.equal !== undefined) {
      equalityConstraints++;
    } else {
      const hasMin = c.min !== undefined;
      const hasMax = c.max !== undefined;
      if (hasMin && hasMax) rangeConstraints++;
      else if (hasMin) minOnlyConstraints++;
      else if (hasMax) maxOnlyConstraints++;
    }
  }
  const inequalityConstraints = totalConstraints - equalityConstraints;
  const optKey = typeof model.optimize === 'string' ? model.optimize : 'cost';
  let objectiveTerms = 0;
  let logicalNNZ = 0;

  for (const vName of varNames) {
    const vObj = model.variables[vName];
    if (!vObj || typeof vObj !== 'object') continue;
    if (typeof vObj[optKey] === 'number' && vObj[optKey] !== 0) {
      objectiveTerms++;
    }
    for (const k of Object.keys(vObj)) {
      if (k !== optKey && k in constraints && typeof vObj[k] === 'number' && vObj[k] !== 0) {
        logicalNNZ++;
      }
    }
  }

  const logicalCells = totalConstraints * totalVariables;
  const logicalDensity = logicalCells > 0 ? (logicalNNZ / logicalCells) : null;
  const tableauRows = typeof tab?.height === 'number' ? tab.height : null;
  const tableauCols = typeof tab?.width === 'number' ? tab.width : null;
  const tableauVars = typeof tab?.nVars === 'number' ? tab.nVars : null;
  const expandedConstraints = typeof lm?.nConstraints === 'number' ? lm.nConstraints : null;
  const tableauDensity = (tab && typeof tab.density === 'function') ? tab.density() : null;
  const tableauNNZ = (tableauDensity !== null && tableauRows !== null && tableauCols !== null)
    ? Math.round(tableauDensity * tableauRows * tableauCols)
    : null;
  const cutRows = (tableauRows !== null && expandedConstraints !== null)
    ? Math.max(0, tableauRows - expandedConstraints - 1)
    : null;

  return {
    totalVariables,
    continuousVariables,
    integerVariables,
    binaryVariables,
    totalConstraints,
    equalityConstraints,
    inequalityConstraints,
    minOnlyConstraints,
    maxOnlyConstraints,
    rangeConstraints,
    binaryUpperBoundConstraints: binaryVariables,
    stage1CapConstraints,
    equalityTransformations: equalityConstraints,
    objectiveTerms,
    logicalNNZ,
    logicalMatrixDimensions: `${totalConstraints} × ${totalVariables}`,
    logicalDensity,
    expandedConstraints,
    tableauRows,
    tableauCols,
    tableauVars,
    cutVariables: cutRows,
    tableauMatrixDimensions: (tableauRows !== null && tableauCols !== null) ? `${tableauRows} × ${tableauCols}` : null,
    tableauNNZ,
    tableauDensity
  };
}

/**
 * Identifies which stage has the larger finite relative optimality gap (%) in a two-stage solve.
 * Separate from certification-based `limitingStage` (which compares certification ranks).
 * Returns 'stage1' | 'stage2' | 'tie' | null (null when either stage's gap is unavailable/skipped).
 */
export function computeLargerGapStage(s1, s2, tol = 1e-9) {
  if (!s1 || !s2 || typeof s1 !== 'object' || typeof s2 !== 'object') return null;
  if (s2.skipped === true) return null;
  const g1 = s1.relativeGap;
  const g2 = s2.relativeGap;
  if (typeof g1 !== 'number' || !Number.isFinite(g1) || typeof g2 !== 'number' || !Number.isFinite(g2)) {
    return null;
  }
  if (Math.abs(g1 - g2) <= tol) return 'tie';
  return g1 > g2 ? 'stage1' : 'stage2';
}

export function combineTwoStageOutcome(cls1, cls2, { fellBackToStage1 = false } = {}) {
  const c1Cert = cls1?.certification || CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION;
  if (!cls1?.ok || !cls1?.hasFeasibleIncumbent || c1Cert === CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION) {
    return {
      ...cls1,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      limitingStage: 'stage1',
      largerGapStage: null
    };
  }

  if (!cls2) {
    return {
      ...cls1,
      isOptimal: Boolean(cls1.isOptimal),
      isProvenOptimal: Boolean(cls1.isProvenOptimal),
      certification: c1Cert,
      limitingStage: 'stage1',
      largerGapStage: null
    };
  }

  const c2Cert = cls2?.certification || CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION;
  const r1 = CERTIFICATION_RANK[c1Cert] ?? 0;
  const r2 = CERTIFICATION_RANK[c2Cert] ?? 0;
  const largerGapStage = computeLargerGapStage(cls1, cls2);
  const stage2TimedOut = cls2.certification === CERTIFICATION_STATUS.FEASIBLE_TIMEOUT ||
    cls2.terminationReason === 'TIMEOUT' ||
    cls2.terminationReason === 'TIMEOUT_NO_INCUMBENT';

  // If Stage 2 fell back to Stage 1's verified incumbent:
  // - Still preserve Stage 1's feasible solution (ok: true),
  // - But NEVER claim full optimality if Stage 2 timed out or failed unexpectedly.
  if (fellBackToStage1) {
    const fallbackCert = stage2TimedOut
      ? CERTIFICATION_STATUS.FEASIBLE_TIMEOUT
      : (r1 <= r2 ? c1Cert : CERTIFICATION_STATUS.FEASIBLE_UNPROVEN);
    const fallbackStatus = stage2TimedOut
      ? 'FEASIBLE_TIMEOUT'
      : (fallbackCert === CERTIFICATION_STATUS.FEASIBLE_UNPROVEN ? 'FEASIBLE_UNPROVEN' : cls1.solverStatus);
    const fallbackReason = stage2TimedOut
      ? `STAGE2_${cls2.terminationReason || 'TIMEOUT'}`
      : (r1 <= r2 ? cls1.terminationReason : `STAGE2_${cls2.terminationReason || 'FAILED'}`);
    return {
      ...cls1,
      ok: true,
      feasible: true,
      hasFeasibleIncumbent: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: fallbackCert,
      solverStatus: fallbackStatus,
      terminationReason: fallbackReason,
      limitingStage: r1 < r2 ? 'stage1' : 'stage2',
      largerGapStage
    };
  }

  // Stage 2 succeeded and preserved Stage 1 cap:
  // Overall certification is the WORSE (minimum rank) of Stage 1 and Stage 2.
  const overallCert = r1 <= r2 ? c1Cert : c2Cert;
  const limitingStage = r1 < r2 ? 'stage1' : (r2 < r1 ? 'stage2' : 'both');
  const isOptimal = Boolean(cls1.isOptimal && cls2.isOptimal);
  const isProvenOptimal = Boolean(cls1.isProvenOptimal && cls2.isProvenOptimal);

  let overallStatus;
  let overallReason;
  if (r1 < r2) {
    overallStatus = cls1.solverStatus;
    overallReason = cls1.terminationReason ? `STAGE1_${cls1.terminationReason}` : cls1.terminationReason;
  } else if (r2 < r1) {
    overallStatus = cls2.solverStatus;
    overallReason = cls2.terminationReason ? `STAGE2_${cls2.terminationReason}` : cls2.terminationReason;
  } else {
    overallStatus = overallCert === CERTIFICATION_STATUS.PROVEN_OPTIMAL
      ? 'PROVEN_OPTIMAL'
      : (overallCert === CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE
        ? 'OPTIMAL_WITHIN_TOLERANCE'
        : cls2.solverStatus);
    overallReason = cls1.terminationReason === cls2.terminationReason
      ? cls1.terminationReason
      : `STAGE1_${cls1.terminationReason || 'UNKNOWN'}+STAGE2_${cls2.terminationReason || 'UNKNOWN'}`;
  }

  // Always surface Stage 1 (primary nutrition objective) bound/gap/open-node metadata
  // as the headline nutrition telemetry — never promote Stage 2 when ranks tie (r1 === r2)
  // or silently replace Stage 1's objective/gap with Stage 2's preference/tiebreaker values.
  // Overall certification, solverStatus, terminationReason, and limitingStage still reflect
  // the worse (minimum rank) stage so incomplete Stage 2 never claims full optimality.
  const primary = cls1;

  return {
    ...primary,
    ok: true,
    feasible: true,
    hasFeasibleIncumbent: true,
    isOptimal,
    isProvenOptimal,
    certification: overallCert,
    solverStatus: overallStatus,
    terminationReason: overallReason,
    limitingStage,
    largerGapStage
  };
}

/**
 * Independent value-level integrality check on raw solver output.
 * Never relies on tableau state alone.
 */
export function verifyRawIntegrality(model, raw, tol = RAW_INTEGRALITY_TOL) {
  if (!model || !raw || typeof raw !== 'object') {
    return { ok: false, error: 'Solver returned no valid solution object.' };
  }
  const intKeys = model.ints ? Object.keys(model.ints) : [];
  const binKeys = model.binaries ? Object.keys(model.binaries) : [];

  for (const k of intKeys) {
    const v = typeof raw[k] === 'number' ? raw[k] : 0;
    if (!Number.isFinite(v) || Math.abs(v - Math.round(v)) > tol) {
      return { ok: false, variable: k, value: v, error: `Integrality check failed: non-integer value ${v} for integer variable ${k}.` };
    }
  }

  for (const k of binKeys) {
    const v = typeof raw[k] === 'number' ? raw[k] : 0;
    if (!Number.isFinite(v) || Math.abs(v - Math.round(v)) > tol || v < -tol || v > 1 + tol) {
      return { ok: false, variable: k, value: v, error: `Integrality check failed: invalid binary value ${v} for binary variable ${k}.` };
    }
  }

  return { ok: true };
}

/**
 * Single shared classifier for MILP/LP solve outcomes used by both
 * solveModel() and executeMilpSolve().
 */
export function classifyMilpOutcome({
  model,
  raw,
  solverInstance = null,
  tolerance = PRECISION.SOLVER_MIP_GAP_TOLERANCE,
  absTolerance = 0,
  timeoutMs = null,
  elapsedMs = null
} = {}) {
  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_error',
      solverStatus: 'SOLVER_ERROR',
      terminationReason: null,
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: 0,
      relToleranceUsed: 0,
      remainingOpenNodes: null,
      noise: false,
      gapInverted: false,
      error: 'Solver returned an empty response.'
    };
  }

  const lm = solverInstance?.lastSolvedModel || null;
  const tab = lm?.tableau || null;
  const rawTermReason = typeof tab?.terminationReason === 'string' ? tab.terminationReason : null;
  const remainingOpenNodes = typeof tab?.remainingOpenNodes === 'number' ? tab.remainingOpenNodes : null;
  const isMin = lm ? Boolean(lm.isMinimization) : (model?.opType !== 'max');
  const effTol = (typeof tolerance === 'number' && Number.isFinite(tolerance)) ? tolerance : 0;
  const effAbsTol = (typeof absTolerance === 'number' && Number.isFinite(absTolerance))
    ? absTolerance
    : (typeof lm?.absTolerance === 'number' ? lm.absTolerance : (typeof model?.options?.absTolerance === 'number' ? model.options.absTolerance : 0));

  if (raw.bounded === false || rawTermReason === 'UNBOUNDED') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: false,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'unbounded',
      solverStatus: 'UNBOUNDED',
      terminationReason: rawTermReason || 'UNBOUNDED',
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Optimization problem is unbounded; finite maximum cannot be determined.'
    };
  }

  if (rawTermReason === 'CYCLE_DETECTED') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'CYCLE_DETECTED',
      terminationReason: rawTermReason,
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Simplex cycle guard terminated the solve before a solution was proven.'
    };
  }

  if (rawTermReason === 'TIMEOUT_NO_INCUMBENT') {
    const tLabel = typeof timeoutMs === 'number' && timeoutMs > 0 ? ` after ${timeoutMs} ms` : '';
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'TIMEOUT_NO_INCUMBENT',
      terminationReason: rawTermReason,
      bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: `Optimization timed out${tLabel} before locating any integer-feasible solution. No meal plan was generated; the previous valid solution (if any) was preserved.`
    };
  }

  if (!raw.feasible || rawTermReason === 'INFEASIBLE') {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: rawTermReason !== 'NUMERICAL_INCOMPLETE' && rawTermReason !== 'NUMERICAL_INCONSISTENCY',
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'infeasible',
      solverStatus: rawTermReason === 'NUMERICAL_INCOMPLETE' || rawTermReason === 'NUMERICAL_INCONSISTENCY'
        ? rawTermReason
        : 'INFEASIBLE',
      terminationReason: rawTermReason || 'INFEASIBLE',
      bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Structural infeasibility: No valid solution satisfies the current constraints (e.g. ingredient serving bounds or meal ingredient limits). EATEN ingredients were left unchanged. Try adjusting ingredient limits.'
    };
  }

  const hasDiscreteVars = Boolean(
    (model?.ints && Object.keys(model.ints).length > 0) ||
    (model?.binaries && Object.keys(model.binaries).length > 0)
  );
  // Fail closed when tableau is missing for MILPs.
  const solvedIsIntegral = tab && typeof tab.isIntegral === 'function'
    ? Boolean(tab.isIntegral())
    : (raw.isIntegral !== undefined ? Boolean(raw.isIntegral) : !hasDiscreteVars);

  if (rawTermReason === 'TIMEOUT_NO_INCUMBENT' || (hasDiscreteVars && !solvedIsIntegral)) {
    const tLabel = typeof timeoutMs === 'number' && timeoutMs > 0 ? ` after ${timeoutMs} ms` : '';
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'TIMEOUT_NO_INCUMBENT',
      terminationReason: rawTermReason || 'TIMEOUT_NO_INCUMBENT',
      bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: `Optimization timed out${tLabel} before locating any integer-feasible solution. No meal plan was generated; the previous valid solution (if any) was preserved.`
    };
  }

  if (typeof raw.result !== 'number' || !Number.isFinite(raw.result)) {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: false,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_error',
      solverStatus: 'SOLVER_ERROR',
      terminationReason: rawTermReason,
      bestBound: null,
      absoluteGap: null,
      relativeGap: null,
      relativeGapSym: null,
      relGapDenom: null,
      denomSym: null,
      gapTrigger: null,
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: false,
      error: 'Solver produced a non-finite objective result.'
    };
  }

  if (hasDiscreteVars) {
    const intCheck = verifyRawIntegrality(model, raw);
    if (!intCheck.ok) {
      return {
        ok: false,
        feasible: false,
        hasFeasibleIncumbent: false,
        isProvenInfeasible: false,
        bounded: true,
        isOptimal: false,
        isProvenOptimal: false,
        certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
        status: 'solver_failure',
        solverStatus: 'NUMERICAL_FAILURE',
        terminationReason: rawTermReason,
        bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
        absoluteGap: null,
        relativeGap: null,
        relativeGapSym: null,
        relGapDenom: null,
        denomSym: null,
        gapTrigger: null,
        absToleranceUsed: effAbsTol,
        relToleranceUsed: effTol,
        remainingOpenNodes,
        noise: false,
        gapInverted: false,
        error: intCheck.error
      };
    }

    // BUG-020 guard: only applies to termination paths that replay applyCuts(n.cuts) restoration.
    const reachedRestoration = tab?.hasIncumbent === true
      && rawTermReason !== 'ROOT_INTEGRAL'
      && rawTermReason !== 'UNBOUNDED'
      && rawTermReason !== 'CYCLE_DETECTED';
    const incVal = tab?.incumbentValue;
    if (reachedRestoration && typeof incVal === 'number' && Number.isFinite(incVal)) {
      const restoreTol = 1e-6 * Math.max(1, Math.abs(incVal));
      const restoreDiff = Math.abs(raw.result - incVal);
      if (restoreDiff > restoreTol) {
        return {
          ok: false,
          feasible: false,
          hasFeasibleIncumbent: true,
          isProvenInfeasible: false,
          bounded: true,
          isOptimal: false,
          isProvenOptimal: false,
          certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
          status: 'solver_failure',
          solverStatus: 'NUMERICAL_FAILURE',
          terminationReason: rawTermReason,
          restorationMismatch: true,
          incumbentValue: incVal,
          restoredObjective: raw.result,
          restorationDiff: restoreDiff,
          restorationTolerance: restoreTol,
          bestBound: (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound)) ? tab.bestBound : null,
          absoluteGap: (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap)) ? tab.absoluteGap : null,
          relativeGap: (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap)) ? tab.relativeGap : null,
          relativeGapSym: (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym)) ? tab.relativeGapSym : null,
          relGapDenom: (typeof tab?.relGapDenom === 'number' && Number.isFinite(tab.relGapDenom)) ? tab.relGapDenom : null,
          denomSym: null,
          gapTrigger: null,
          absToleranceUsed: effAbsTol,
          relToleranceUsed: effTol,
          remainingOpenNodes,
          noise: false,
          gapInverted: false,
          error: `Numerical failure: restored objective (${raw.result}) diverged from accepted incumbent (${incVal}) by ${restoreDiff.toExponential(3)} > ${restoreTol.toExponential(3)}.`
        };
      }
    }
  }

  const bestBound = (typeof tab?.bestBound === 'number' && Number.isFinite(tab.bestBound))
    ? tab.bestBound
    : (!hasDiscreteVars ? raw.result : null);

  let absoluteGap = null;
  let relativeGap = null;
  let relativeGapSym = null;
  let relGapDenom = null;
  let denomSym = null;
  let gapTrigger = null;
  let noise = false;
  let gapInverted = false;
  let gapCertified = false;
  let absSatisfied = false;
  let relSatisfied = false;

  if (bestBound !== null) {
    const gapInfo = computeMipGap(raw.result, bestBound, {
      isMin,
      absTol: effAbsTol,
      relTol: effTol,
      solverInstance
    });
    if (gapInfo) {
      noise = gapInfo.noise;
      gapInverted = gapInfo.inverted;
      gapCertified = gapInfo.certified;
      relGapDenom = gapInfo.relGapDenom ?? null;
      denomSym = gapInfo.denomSym ?? null;
      gapTrigger = gapInfo.gapTrigger ?? null;
      absSatisfied = Boolean(gapInfo.absSatisfied);
      relSatisfied = Boolean(gapInfo.relSatisfied);
      if (gapInverted) {
        absoluteGap = (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap) && tab.absoluteGap < 0)
          ? tab.absoluteGap
          : gapInfo.signedAbs;
        const rf = (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap) && tab.relativeGap < 0)
          ? tab.relativeGap
          : gapInfo.relativeGap;
        relativeGap = rf !== null ? rf * 100 : null;
        const rsf = (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym))
          ? tab.relativeGapSym
          : gapInfo.relativeGapSym;
        relativeGapSym = rsf !== null ? rsf * 100 : null;
      } else if (noise) {
        absoluteGap = 0;
        relativeGap = 0;
        relativeGapSym = 0;
      } else {
        absoluteGap = (typeof tab?.absoluteGap === 'number' && Number.isFinite(tab.absoluteGap))
          ? tab.absoluteGap
          : gapInfo.absGap;
        const rf = (typeof tab?.relativeGap === 'number' && Number.isFinite(tab.relativeGap))
          ? tab.relativeGap
          : gapInfo.relativeGap;
        relativeGap = rf !== null ? rf * 100 : null;
        const rsf = (typeof tab?.relativeGapSym === 'number' && Number.isFinite(tab.relativeGapSym))
          ? tab.relativeGapSym
          : gapInfo.relativeGapSym;
        relativeGapSym = rsf !== null ? rsf * 100 : null;
      }
    }
  }

  if (gapInverted) {
    return {
      ok: false,
      feasible: false,
      hasFeasibleIncumbent: true,
      isProvenInfeasible: false,
      bounded: true,
      isOptimal: false,
      isProvenOptimal: false,
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      status: 'solver_failure',
      solverStatus: 'NUMERICAL_FAILURE',
      terminationReason: rawTermReason,
      bestBound,
      absoluteGap,
      relativeGap,
      relativeGapSym,
      relGapDenom,
      denomSym,
      gapTrigger: 'inverted',
      absToleranceUsed: effAbsTol,
      relToleranceUsed: effTol,
      remainingOpenNodes,
      noise: false,
      gapInverted: true,
      error: `Numerical failure: dual bound (${bestBound}) inverted past incumbent (${raw.result}).`
    };
  }

  const bcIters = tab?.branchAndCutIterations || 0;
  const timedOutHeuristic = hasDiscreteVars && rawTermReason === null &&
    typeof timeoutMs === 'number' && timeoutMs > 0 && bcIters > 1 &&
    typeof elapsedMs === 'number' && elapsedMs >= timeoutMs;

  let solverStatus = 'FEASIBLE_UNPROVEN';
  let status = 'feasible';
  let isOptimal = false;
  let isProvenOptimal = false;
  let certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;

  if (rawTermReason === 'NUMERICAL_INCONSISTENCY') {
    solverStatus = 'NUMERICAL_INCONSISTENCY';
    status = 'feasible_unproven';
    isOptimal = false;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;
  } else if (rawTermReason === 'NUMERICAL_INCOMPLETE') {
    solverStatus = 'NUMERICAL_INCOMPLETE';
    status = 'feasible_unproven';
    isOptimal = false;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;
  } else if (rawTermReason === 'TIMEOUT' || timedOutHeuristic) {
    solverStatus = 'FEASIBLE_TIMEOUT';
    status = 'feasible_timeout';
    isOptimal = false;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.FEASIBLE_TIMEOUT;
  } else if (rawTermReason === 'LP_OPTIMAL' || rawTermReason === 'ROOT_INTEGRAL' || rawTermReason === 'TREE_EXHAUSTED') {
    solverStatus = 'PROVEN_OPTIMAL';
    status = 'feasible';
    isOptimal = true;
    isProvenOptimal = true;
    certification = CERTIFICATION_STATUS.PROVEN_OPTIMAL;
    if (!gapTrigger || gapTrigger === 'none') gapTrigger = 'exact';
  } else if (rawTermReason === 'GAP_TOLERANCE_SATISFIED') {
    if (gapCertified) {
      solverStatus = 'OPTIMAL_WITHIN_TOLERANCE';
      status = 'feasible';
      isOptimal = true;
      isProvenOptimal = false;
      certification = CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE;
    } else {
      solverStatus = 'FEASIBLE_SUBOPTIMAL';
      status = 'feasible_unproven';
      isOptimal = false;
      isProvenOptimal = false;
      certification = CERTIFICATION_STATUS.FEASIBLE_UNPROVEN;
    }
  } else if (!hasDiscreteVars) {
    solverStatus = 'PROVEN_OPTIMAL';
    status = 'feasible';
    isOptimal = true;
    isProvenOptimal = true;
    certification = CERTIFICATION_STATUS.PROVEN_OPTIMAL;
    gapTrigger = 'exact';
  } else if (gapCertified) {
    solverStatus = 'OPTIMAL_WITHIN_TOLERANCE';
    status = 'feasible';
    isOptimal = true;
    isProvenOptimal = false;
    certification = CERTIFICATION_STATUS.OPTIMAL_WITHIN_TOLERANCE;
  }

  return {
    ok: true,
    feasible: true,
    hasFeasibleIncumbent: true,
    isProvenInfeasible: false,
    bounded: true,
    isOptimal,
    isProvenOptimal,
    certification,
    status,
    solverStatus,
    terminationReason: rawTermReason,
    bestBound,
    absoluteGap,
    relativeGap,
    relativeGapSym,
    relGapDenom,
    denomSym,
    gapTrigger,
    absSatisfied,
    relSatisfied,
    absToleranceUsed: effAbsTol,
    relToleranceUsed: effTol,
    remainingOpenNodes,
    noise,
    gapInverted: false,
    error: null
  };
}

/**
 * Executes a MILP/LP model and checks feasibility, boundedness, integrality,
 * and timeout convergence so callers can distinguish infeasibility from solver failure.
 * TIMEOUT with a verified incumbent is returned as usable (ok: true) but non-optimal.
 */
export function executeMilpSolve(model) {
  let solverInstance;
  try {
    solverInstance = typeof solver !== 'undefined' ? solver : (typeof window !== 'undefined' ? window.solver : null);
    if (!solverInstance || typeof solverInstance.Solve !== 'function') {
      throw new Error('LP Solver library is not loaded. Please ensure solver.js is included.');
    }
  } catch (e) {
    return {
      ok: false,
      status: 'solver_error',
      feasible: false,
      bounded: true,
      raw: null,
      error: e.message || 'LP Solver library is not loaded.'
    };
  }

  const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
  let raw;
  try {
    raw = solverInstance.Solve(model);
  } catch (e) {
    return {
      ok: false,
      status: 'solver_error',
      feasible: false,
      bounded: true,
      raw: null,
      error: 'Solver error: ' + (e.message || 'unknown failure.')
    };
  }
  const elapsedMs = (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()) - t0;

  const cls = classifyMilpOutcome({
    model,
    raw,
    solverInstance,
    tolerance: model?.options?.tolerance ?? model?.tolerance ?? 0,
    absTolerance: model?.options?.absTolerance ?? model?.absTolerance ?? 0,
    timeoutMs: model?.options?.timeout ?? model?.timeout ?? null,
    elapsedMs
  });

  if (!cls.ok) {
    return {
      ok: false,
      status: cls.status,
      solverStatus: cls.solverStatus,
      terminationReason: cls.terminationReason,
      feasible: false,
      bounded: cls.bounded,
      isOptimal: false,
      raw: cls.status === 'solver_error' ? null : raw,
      elapsedMs,
      error: cls.error
    };
  }

  const minQtyCheck = validateModelLinkMinInvariant(model, raw);
  if (!minQtyCheck.ok) {
    return {
      ok: false,
      status: 'invariant_violation',
      solverStatus: 'INVARIANT_VIOLATION',
      certification: CERTIFICATION_STATUS.NO_FEASIBLE_SOLUTION,
      terminationReason: cls.terminationReason,
      feasible: false,
      bounded: true,
      isOptimal: false,
      raw: null,
      violations: minQtyCheck.violations,
      elapsedMs,
      error: minQtyCheck.error
    };
  }

  return {
    ok: true,
    status: cls.status,
    solverStatus: cls.solverStatus,
    certification: cls.certification,
    isProvenOptimal: cls.isProvenOptimal,
    terminationReason: cls.terminationReason,
    feasible: true,
    bounded: true,
    isOptimal: cls.isOptimal,
    bestBound: cls.bestBound,
    absoluteGap: cls.absoluteGap,
    relativeGap: cls.relativeGap,
    relativeGapSym: cls.relativeGapSym,
    relGapDenom: cls.relGapDenom,
    gapTrigger: cls.gapTrigger,
    absToleranceUsed: cls.absToleranceUsed,
    relToleranceUsed: cls.relToleranceUsed,
    remainingOpenNodes: cls.remainingOpenNodes,
    raw,
    elapsedMs
  };
}
