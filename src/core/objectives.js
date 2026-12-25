// ══════════════════════════════════════════
// OBJECTIVE COMPARISON — Shared Lexicographic Contract
// ══════════════════════════════════════════
// Single canonical comparator for both two-stage and single-stage solves.
// Used identically across simulation, LP pruning, scoring, deduplication,
// ranking, and grocery marginal evaluation.

/**
 * Compares two objective pairs lexicographically (lower is better).
 *
 * Contract:
 *  - Compare stage1 first; if |a.stage1 - b.stage1| > tol.stage1, stage1 decides.
 *  - Otherwise (stage1 tied within tolerance), compare stage2 ONLY when both
 *    sides have finite stage2 values (never subtract across stage1 and stage2).
 *  - Non-finite / missing stage1 is treated as +Infinity (infeasible / unavailable).
 *
 * @param {{ stage1: number|null, stage2: number|null }} a
 * @param {{ stage1: number|null, stage2: number|null }} b
 * @param {{ stage1?: number, stage2?: number }} [tol]
 * @returns {{ winner: 'a'|'b'|'tie', marginStage1: number, marginStage2: number|null, tieBroken: boolean }}
 */
export function compareLexObjectives(a, b, tol = { stage1: 1e-4, stage2: 1e-4 }) {
  const a1 = (a && typeof a.stage1 === 'number' && Number.isFinite(a.stage1)) ? a.stage1 : Infinity;
  const b1 = (b && typeof b.stage1 === 'number' && Number.isFinite(b.stage1)) ? b.stage1 : Infinity;
  const tol1 = (tol && typeof tol.stage1 === 'number' && Number.isFinite(tol.stage1)) ? tol.stage1 : 1e-4;
  const tol2 = (tol && typeof tol.stage2 === 'number' && Number.isFinite(tol.stage2)) ? tol.stage2 : 1e-4;

  if (!Number.isFinite(a1) || !Number.isFinite(b1)) {
    if (a1 === b1) {
      return { winner: 'tie', marginStage1: 0, marginStage2: null, tieBroken: false };
    }
    return { winner: a1 < b1 ? 'a' : 'b', marginStage1: a1 - b1, marginStage2: null, tieBroken: false };
  }

  const d1 = a1 - b1;
  if (Math.abs(d1) > tol1) {
    return { winner: d1 < 0 ? 'a' : 'b', marginStage1: d1, marginStage2: null, tieBroken: false };
  }

  const a2 = (a && typeof a.stage2 === 'number' && Number.isFinite(a.stage2)) ? a.stage2 : null;
  const b2 = (b && typeof b.stage2 === 'number' && Number.isFinite(b.stage2)) ? b.stage2 : null;
  if (a2 === null || b2 === null) {
    return { winner: 'tie', marginStage1: d1, marginStage2: null, tieBroken: false };
  }

  const d2 = a2 - b2;
  return {
    winner: Math.abs(d2) <= tol2 ? 'tie' : (d2 < 0 ? 'a' : 'b'),
    marginStage1: d1,
    marginStage2: d2,
    tieBroken: true
  };
}

// ══════════════════════════════════════════
// CERTIFICATION & INTERVAL-AWARE COMPARISON
// ══════════════════════════════════════════
// Preserves the distinction between:
//   - Proven optimal objective (point interval [J*, J*])
//   - Feasible incumbent with optimality gap / tolerance ([bestBound, incumbent])
//   - Unresolved / missing / invalid bounds (never treated as exact optimum)
//   - Infeasible vs unusable outcomes
//
// Minimization convention: a feasible incumbent is an UPPER bound on J*,
// and a valid solver dual bound (bestBound) is a LOWER bound on J*.

export const OBJECTIVE_CERTIFICATION = Object.freeze({
  PROVEN_OPTIMAL: 'PROVEN_OPTIMAL',
  OPTIMAL_WITHIN_TOLERANCE: 'OPTIMAL_WITHIN_TOLERANCE',
  FEASIBLE_UNPROVEN: 'FEASIBLE_UNPROVEN',
  FEASIBLE_TIMEOUT: 'FEASIBLE_TIMEOUT',
  NO_FEASIBLE_SOLUTION: 'NO_FEASIBLE_SOLUTION',
  UNKNOWN: 'UNKNOWN'
});

export const OBJECTIVE_STATUS = Object.freeze({
  PROVEN_OPTIMAL: 'proven_optimal',
  OPTIMAL_WITHIN_TOLERANCE: 'optimal_within_tolerance',
  FEASIBLE_INCUMBENT: 'feasible_incumbent',
  INFEASIBLE: 'infeasible',
  UNUSABLE: 'unusable'
});

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function buildBoundInterval(lower, upper, { exact = false, certification = OBJECTIVE_CERTIFICATION.UNKNOWN, source = null } = {}) {
  if (!isFiniteNumber(upper)) {
    return {
      lower: null,
      upper: null,
      point: null,
      valid: false,
      exact: false,
      gap: null,
      certification,
      source: source || 'missing_upper'
    };
  }

  if (exact) {
    return {
      lower: upper,
      upper,
      point: upper,
      valid: true,
      exact: true,
      gap: 0,
      certification,
      source: source || 'proven_exact'
    };
  }

  if (!isFiniteNumber(lower)) {
    return {
      lower: null,
      upper,
      point: upper,
      valid: false,
      exact: false,
      gap: null,
      certification,
      source: source || 'missing_lower_bound'
    };
  }

  // Allow tiny floating-point noise without accepting genuinely inverted bounds.
  const noiseTol = 1e-7 * Math.max(1, Math.abs(upper), Math.abs(lower));
  if (lower > upper + noiseTol) {
    return {
      lower,
      upper,
      point: upper,
      valid: false,
      exact: false,
      gap: null,
      certification,
      source: source || 'inverted_bound'
    };
  }

  const clampedLower = lower > upper ? upper : lower;
  return {
    lower: clampedLower,
    upper,
    point: upper,
    valid: true,
    exact: false,
    gap: Math.max(0, upper - clampedLower),
    certification,
    source: source || 'dual_bound'
  };
}

function resolveStageCertification(meta, { fallbackUnknown = true } = {}) {
  if (!meta || typeof meta !== 'object') {
    return fallbackUnknown ? OBJECTIVE_CERTIFICATION.UNKNOWN : OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION;
  }
  const cert = meta.certification;
  if (cert && cert in OBJECTIVE_CERTIFICATION) {
    return cert;
  }
  if (meta.isProvenOptimal === true) {
    return OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL;
  }
  const status = meta.solverStatus || meta.status;
  if (status === 'PROVEN_OPTIMAL') return OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL;
  if (status === 'OPTIMAL_WITHIN_TOLERANCE') return OBJECTIVE_CERTIFICATION.OPTIMAL_WITHIN_TOLERANCE;
  if (status === 'FEASIBLE_TIMEOUT') return OBJECTIVE_CERTIFICATION.FEASIBLE_TIMEOUT;
  if (status === 'FEASIBLE_UNPROVEN' || status === 'FEASIBLE_SUBOPTIMAL') return OBJECTIVE_CERTIFICATION.FEASIBLE_UNPROVEN;
  if (status === 'INFEASIBLE' || status === 'NO_FEASIBLE_SOLUTION') return OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION;
  if (meta.isOptimal === false) return OBJECTIVE_CERTIFICATION.FEASIBLE_UNPROVEN;
  return OBJECTIVE_CERTIFICATION.UNKNOWN;
}

function certificationToObjectiveStatus(cert, feasible) {
  if (!feasible) return OBJECTIVE_STATUS.INFEASIBLE;
  if (cert === OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL) return OBJECTIVE_STATUS.PROVEN_OPTIMAL;
  if (cert === OBJECTIVE_CERTIFICATION.OPTIMAL_WITHIN_TOLERANCE) return OBJECTIVE_STATUS.OPTIMAL_WITHIN_TOLERANCE;
  if (cert === OBJECTIVE_CERTIFICATION.FEASIBLE_TIMEOUT ||
      cert === OBJECTIVE_CERTIFICATION.FEASIBLE_UNPROVEN ||
      cert === OBJECTIVE_CERTIFICATION.UNKNOWN) {
    return OBJECTIVE_STATUS.FEASIBLE_INCUMBENT;
  }
  return OBJECTIVE_STATUS.UNUSABLE;
}

function isInfeasibleOutcome(solve) {
  if (!solve || typeof solve !== 'object') return false;
  return (
    solve.isProvenInfeasible === true ||
    solve.solverStatus === 'INFEASIBLE' ||
    solve.terminationReason === 'INFEASIBLE'
  );
}

/**
 * Extracts a canonical, certification-preserving objective outcome from a
 * `solveModel()` return value (or compatible test fixture).
 *
 * Never treats an uncertified, timed-out, or missing-bound incumbent as exact.
 */
export function extractObjectiveOutcome(solve) {
  if (!solve || typeof solve !== 'object') {
    return {
      usable: false,
      feasible: false,
      mode: 'unknown',
      objectiveStatus: OBJECTIVE_STATUS.UNUSABLE,
      certification: OBJECTIVE_CERTIFICATION.UNKNOWN,
      solverStatus: null,
      terminationReason: null,
      isOptimal: false,
      isProvenOptimal: false,
      hasValidBounds: false,
      remainingOpenNodes: null,
      objectives: null,
      stage1: buildBoundInterval(null, null, { certification: OBJECTIVE_CERTIFICATION.UNKNOWN, source: 'missing_solve' }),
      stage2: null,
      total: buildBoundInterval(null, null, { certification: OBJECTIVE_CERTIFICATION.UNKNOWN, source: 'missing_solve' }),
      primary: buildBoundInterval(null, null, { certification: OBJECTIVE_CERTIFICATION.UNKNOWN, source: 'missing_solve' })
    };
  }

  if (!solve.feasible) {
    const provenInfeasible = isInfeasibleOutcome(solve);
    const cert = provenInfeasible
      ? OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION
      : (resolveStageCertification(solve) === OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION
        ? OBJECTIVE_CERTIFICATION.NO_FEASIBLE_SOLUTION
        : OBJECTIVE_CERTIFICATION.UNKNOWN);
    return {
      usable: false,
      feasible: false,
      mode: solve.objectives?.mode || (solve.twoStage?.enabled ? 'two_stage' : 'single_stage'),
      objectiveStatus: provenInfeasible ? OBJECTIVE_STATUS.INFEASIBLE : OBJECTIVE_STATUS.UNUSABLE,
      certification: cert,
      solverStatus: solve.solverStatus ?? null,
      terminationReason: solve.terminationReason ?? null,
      isOptimal: false,
      isProvenOptimal: false,
      hasValidBounds: false,
      remainingOpenNodes: isFiniteNumber(solve.remainingOpenNodes) ? solve.remainingOpenNodes : null,
      objectives: null,
      stage1: buildBoundInterval(null, null, { certification: cert, source: provenInfeasible ? 'infeasible' : 'unusable' }),
      stage2: null,
      total: buildBoundInterval(null, null, { certification: cert, source: provenInfeasible ? 'infeasible' : 'unusable' }),
      primary: buildBoundInterval(null, null, { certification: cert, source: provenInfeasible ? 'infeasible' : 'unusable' })
    };
  }

  const obj = solve.objectives && typeof solve.objectives === 'object' ? solve.objectives : null;
  const mode = obj?.mode || (solve.twoStage?.enabled ? 'two_stage' : 'single_stage');
  const cert = resolveStageCertification(solve);
  const isProvenOptimal = cert === OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL;
  const isOptimal = isProvenOptimal || cert === OBJECTIVE_CERTIFICATION.OPTIMAL_WITHIN_TOLERANCE;
  const objectiveStatus = certificationToObjectiveStatus(cert, true);
  const remainingOpenNodes = isFiniteNumber(solve.remainingOpenNodes) ? solve.remainingOpenNodes : null;

  if (mode === 'two_stage') {
    const s1Meta = solve.twoStage?.stage1 || null;
    const s2Meta = (solve.twoStage?.stage2 && !solve.twoStage.stage2.skipped && !solve.twoStage.stage2.fellBackToStage1)
      ? solve.twoStage.stage2
      : null;

    const s1Upper = isFiniteNumber(obj?.stage1) ? obj.stage1 : (isFiniteNumber(s1Meta?.objective) ? s1Meta.objective : null);
    const s1Cert = s1Meta ? resolveStageCertification(s1Meta) : cert;
    const s1Exact = s1Cert === OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL;
    const s1Lower = s1Exact
      ? s1Upper
      : (isFiniteNumber(s1Meta?.bestBound)
        ? s1Meta.bestBound
        : (solve.twoStage?.limitingStage === 'stage1' && isFiniteNumber(solve.bestBound)
          ? solve.bestBound
          : (!s1Meta && isFiniteNumber(solve.bestBound) ? solve.bestBound : null)));

    const stage1 = buildBoundInterval(s1Lower, s1Upper, {
      exact: s1Exact,
      certification: s1Cert,
      source: s1Exact ? 'stage1_proven_optimal' : (isFiniteNumber(s1Lower) ? 'stage1_dual_bound' : 'stage1_missing_bound')
    });

    let stage2 = null;
    const s2Upper = isFiniteNumber(obj?.stage2) ? obj.stage2 : (isFiniteNumber(s2Meta?.objective) ? s2Meta.objective : null);
    if (s2Upper !== null) {
      const s2Cert = s2Meta ? resolveStageCertification(s2Meta) : cert;
      const s2Exact = s2Cert === OBJECTIVE_CERTIFICATION.PROVEN_OPTIMAL;
      const s2Lower = s2Exact
        ? s2Upper
        : (isFiniteNumber(s2Meta?.bestBound)
          ? s2Meta.bestBound
          : (solve.twoStage?.limitingStage === 'stage2' && isFiniteNumber(solve.bestBound) ? solve.bestBound : null));
      stage2 = buildBoundInterval(s2Lower, s2Upper, {
        exact: s2Exact,
        certification: s2Cert,
        source: s2Exact ? 'stage2_proven_optimal' : (isFiniteNumber(s2Lower) ? 'stage2_dual_bound' : 'stage2_missing_bound')
      });
    }

    const totalUpper = isFiniteNumber(obj?.total)
      ? obj.total
      : (s1Upper !== null && s2Upper !== null ? s1Upper + s2Upper : s1Upper);
    const total = buildBoundInterval(isProvenOptimal ? totalUpper : null, totalUpper, {
      exact: isProvenOptimal,
      certification: cert,
      source: isProvenOptimal ? 'two_stage_proven_optimal' : 'two_stage_unbounded_sum'
    });

    return {
      usable: stage1.upper !== null,
      feasible: true,
      mode: 'two_stage',
      objectiveStatus: stage1.upper !== null ? objectiveStatus : OBJECTIVE_STATUS.UNUSABLE,
      certification: cert,
      solverStatus: solve.solverStatus ?? null,
      terminationReason: solve.terminationReason ?? null,
      isOptimal,
      isProvenOptimal,
      hasValidBounds: stage1.valid && (stage2 === null || stage2.valid),
      remainingOpenNodes,
      objectives: obj || (stage1.upper !== null ? { mode: 'two_stage', stage1: stage1.upper, stage2: stage2?.upper ?? null, total: total.upper } : null),
      stage1,
      stage2,
      total,
      primary: stage1
    };
  }

  // Single-stage mode: solve.bestBound bounds activeSolveObjective (total = stage1 + stage2),
  // NOT stage1 individually (because preference costs in stage2 can be negative).
  const s1Upper = isFiniteNumber(obj?.stage1) ? obj.stage1 : (isFiniteNumber(solve.objective) && !obj ? solve.objective : null);
  const s2Upper = isFiniteNumber(obj?.stage2) ? obj.stage2 : null;
  const totalUpper = isFiniteNumber(obj?.activeSolveObjective)
    ? obj.activeSolveObjective
    : (isFiniteNumber(obj?.total)
      ? obj.total
      : (isFiniteNumber(solve.objective) ? solve.objective : s1Upper));

  const totalLower = isProvenOptimal
    ? totalUpper
    : (isFiniteNumber(solve.bestBound) ? solve.bestBound : null);

  const total = buildBoundInterval(totalLower, totalUpper, {
    exact: isProvenOptimal,
    certification: cert,
    source: isProvenOptimal ? 'proven_optimal' : (isFiniteNumber(totalLower) ? 'dual_bound' : 'missing_lower_bound')
  });

  const stage1 = buildBoundInterval(isProvenOptimal ? s1Upper : null, s1Upper, {
    exact: isProvenOptimal,
    certification: cert,
    source: isProvenOptimal ? 'proven_optimal' : 'single_stage_non_optimal_subterm'
  });

  const stage2 = s2Upper !== null
    ? buildBoundInterval(isProvenOptimal ? s2Upper : null, s2Upper, {
        exact: isProvenOptimal,
        certification: cert,
        source: isProvenOptimal ? 'proven_optimal' : 'single_stage_non_optimal_subterm'
      })
    : null;

  return {
    usable: total.upper !== null,
    feasible: true,
    mode: 'single_stage',
    objectiveStatus: total.upper !== null ? objectiveStatus : OBJECTIVE_STATUS.UNUSABLE,
    certification: cert,
    solverStatus: solve.solverStatus ?? null,
    terminationReason: solve.terminationReason ?? null,
    isOptimal,
    isProvenOptimal,
    hasValidBounds: total.valid,
    remainingOpenNodes,
    objectives: obj || (total.upper !== null ? { mode: 'single_stage', stage1: stage1.upper, stage2: stage2?.upper ?? null, total: total.upper, activeSolveObjective: total.upper } : null),
    stage1,
    stage2,
    total,
    primary: total
  };
}

/**
 * Compares two minimization objective intervals [lower, upper].
 *
 * Rules:
 *   - If either interval is missing/invalid: winner = 'unresolved'
 *   - If both are exact (proven optimal): behaves identically to exact scalar compare
 *   - If intervals are strictly separated beyond tol (upperA < lowerB - tol or vice versa):
 *     returns definitive winner ('a' or 'b') with status = 'separated'
 *   - If their entire union fits within tol: winner = 'tie', status = 'within_tolerance'
 *   - Otherwise (overlapping intervals): winner = 'unresolved', status = 'unresolved'
 *
 * Margins are expressed as (a - b), so negative values favor `a`.
 */
export function compareObjectiveIntervals(a, b, tol = 1e-4) {
  const eps = isFiniteNumber(tol) && tol >= 0 ? tol : 1e-4;
  if (!a || !b || !a.valid || !b.valid || !isFiniteNumber(a.lower) || !isFiniteNumber(a.upper) || !isFiniteNumber(b.lower) || !isFiniteNumber(b.upper)) {
    return {
      winner: 'unresolved',
      status: 'unresolved',
      reason: 'missing_or_invalid_bounds',
      overlap: null,
      minMargin: null,
      maxMargin: null
    };
  }

  const bestCaseDiff = a.lower - b.upper;  // Most favorable to A (A at lower, B at upper)
  const worstCaseDiff = a.upper - b.lower; // Most favorable to B (A at upper, B at lower)

  if (a.exact && b.exact) {
    const d = a.upper - b.upper;
    if (Math.abs(d) <= eps) {
      return {
        winner: 'tie',
        status: 'proven',
        reason: 'exact_tie',
        overlap: false,
        minMargin: d,
        maxMargin: d
      };
    }
    return {
      winner: d < 0 ? 'a' : 'b',
      status: 'proven',
      reason: 'exact',
      overlap: false,
      minMargin: d,
      maxMargin: d
    };
  }

  if (worstCaseDiff < -eps) {
    return {
      winner: 'a',
      status: 'separated',
      reason: 'disjoint_intervals',
      overlap: false,
      minMargin: bestCaseDiff,
      maxMargin: worstCaseDiff
    };
  }

  if (b.upper - a.lower < -eps) {
    return {
      winner: 'b',
      status: 'separated',
      reason: 'disjoint_intervals',
      overlap: false,
      minMargin: bestCaseDiff,
      maxMargin: worstCaseDiff
    };
  }

  // Union fits strictly within tolerance: provably equivalent within tol.
  const unionSpan = Math.max(a.upper, b.upper) - Math.min(a.lower, b.lower);
  if (unionSpan <= eps) {
    return {
      winner: 'tie',
      status: 'within_tolerance',
      reason: 'union_within_tolerance',
      overlap: true,
      minMargin: bestCaseDiff,
      maxMargin: worstCaseDiff
    };
  }

  return {
    winner: 'unresolved',
    status: 'unresolved',
    reason: 'overlapping_intervals',
    overlap: true,
    minMargin: bestCaseDiff,
    maxMargin: worstCaseDiff
  };
}

/**
 * Compares two objective outcomes (`extractObjectiveOutcome` outputs) while
 * honoring optimality certification and valid dual bounds.
 *
 * - Both proven optimal -> delegates directly to `compareLexObjectives` (exact legacy behavior).
 * - Two-stage with any non-optimal side -> compares Stage 1 intervals; only enters Stage 2
 *   when Stage 1 is resolved as a tie.
 * - Single-stage with any non-optimal side -> compares bounded `total` (`activeSolveObjective`)
 *   intervals (never applies the total dual bound to Stage 1 alone).
 */
export function compareObjectiveOutcomes(a, b, tol = { stage1: 1e-4, stage2: 1e-4 }, options = {}) {
  const tol1 = (tol && isFiniteNumber(tol.stage1) && tol.stage1 >= 0) ? tol.stage1 : 1e-4;
  const tol2 = (tol && isFiniteNumber(tol.stage2) && tol.stage2 >= 0) ? tol.stage2 : 1e-4;
  const forceSpace = options?.forceSpace || null; // null | 'total' | 'stage1' | 'two_stage'

  const aUsable = Boolean(a && a.usable && a.feasible);
  const bUsable = Boolean(b && b.usable && b.feasible);

  if (!aUsable || !bUsable) {
    if (!aUsable && !bUsable) {
      return {
        winner: 'unresolved',
        status: 'unresolved',
        reason: 'both_unusable',
        marginStage1: null,
        marginStage2: null,
        minMargin: null,
        maxMargin: null,
        tieBroken: false,
        overlap: null,
        comparedSpace: null
      };
    }
    return {
      winner: 'unresolved',
      status: 'unresolved',
      reason: !aUsable ? `a_${a?.objectiveStatus || 'unusable'}` : `b_${b?.objectiveStatus || 'unusable'}`,
      marginStage1: null,
      marginStage2: null,
      minMargin: null,
      maxMargin: null,
      tieBroken: false,
      overlap: null,
      comparedSpace: null
    };
  }

  // Explicit single-space overrides guarantee global transitivity across a ranking pass.
  if (forceSpace === 'stage1') {
    const s1Cmp = compareObjectiveIntervals(a.stage1, b.stage1, tol1);
    const pointMargin1 = (isFiniteNumber(a.stage1?.upper) && isFiniteNumber(b.stage1?.upper))
      ? a.stage1.upper - b.stage1.upper
      : null;
    return {
      winner: s1Cmp.winner,
      status: s1Cmp.status,
      reason: s1Cmp.reason,
      marginStage1: pointMargin1,
      marginStage2: null,
      minMargin: s1Cmp.minMargin,
      maxMargin: s1Cmp.maxMargin,
      tieBroken: false,
      overlap: s1Cmp.overlap,
      comparedSpace: 'stage1'
    };
  }

  if (forceSpace === 'total') {
    const totalCmp = compareObjectiveIntervals(a.total, b.total, tol1);
    const pointMargin = (isFiniteNumber(a.total?.upper) && isFiniteNumber(b.total?.upper))
      ? a.total.upper - b.total.upper
      : null;
    return {
      winner: totalCmp.winner,
      status: totalCmp.status,
      reason: totalCmp.reason,
      marginStage1: pointMargin,
      marginStage2: null,
      minMargin: totalCmp.minMargin,
      maxMargin: totalCmp.maxMargin,
      tieBroken: false,
      overlap: totalCmp.overlap,
      comparedSpace: 'total'
    };
  }

  // Exact legacy path when both solves are proven optimal and no batch override is forced.
  if (!forceSpace && a.isProvenOptimal && b.isProvenOptimal && a.objectives && b.objectives) {
    const lex = compareLexObjectives(a.objectives, b.objectives, { stage1: tol1, stage2: tol2 });
    return {
      ...lex,
      status: 'proven',
      reason: lex.winner === 'tie' ? 'exact_tie' : 'exact',
      minMargin: lex.tieBroken ? lex.marginStage2 : lex.marginStage1,
      maxMargin: lex.tieBroken ? lex.marginStage2 : lex.marginStage1,
      overlap: false,
      comparedSpace: lex.tieBroken ? 'stage2' : 'stage1'
    };
  }

  // Two-stage mode when both sides are two-stage (or forceSpace === 'two_stage').
  if ((forceSpace === 'two_stage' || !forceSpace) && a.mode === 'two_stage' && b.mode === 'two_stage') {
    const s1Cmp = compareObjectiveIntervals(a.stage1, b.stage1, tol1);
    const pointMargin1 = (isFiniteNumber(a.stage1?.upper) && isFiniteNumber(b.stage1?.upper))
      ? a.stage1.upper - b.stage1.upper
      : null;
    if (s1Cmp.winner === 'a' || s1Cmp.winner === 'b') {
      return {
        winner: s1Cmp.winner,
        status: s1Cmp.status,
        reason: s1Cmp.reason,
        marginStage1: pointMargin1,
        marginStage2: null,
        minMargin: s1Cmp.minMargin,
        maxMargin: s1Cmp.maxMargin,
        tieBroken: false,
        overlap: s1Cmp.overlap,
        comparedSpace: 'stage1'
      };
    }
    if (s1Cmp.winner === 'unresolved') {
      return {
        winner: 'unresolved',
        status: 'unresolved',
        reason: s1Cmp.reason,
        marginStage1: pointMargin1,
        marginStage2: null,
        minMargin: s1Cmp.minMargin,
        maxMargin: s1Cmp.maxMargin,
        tieBroken: false,
        overlap: s1Cmp.overlap,
        comparedSpace: 'stage1'
      };
    }
    // Stage 1 resolved as tie -> compare Stage 2 only when both sides have Stage 2 intervals.
    if (!a.stage2 || !b.stage2) {
      return {
        winner: 'tie',
        status: s1Cmp.status,
        reason: s1Cmp.reason,
        marginStage1: pointMargin1,
        marginStage2: null,
        minMargin: s1Cmp.minMargin,
        maxMargin: s1Cmp.maxMargin,
        tieBroken: false,
        overlap: s1Cmp.overlap,
        comparedSpace: 'stage1'
      };
    }
    const s2Cmp = compareObjectiveIntervals(a.stage2, b.stage2, tol2);
    const pointMargin2 = (isFiniteNumber(a.stage2?.upper) && isFiniteNumber(b.stage2?.upper))
      ? a.stage2.upper - b.stage2.upper
      : null;
    return {
      winner: s2Cmp.winner,
      status: s2Cmp.status,
      reason: s2Cmp.reason,
      marginStage1: pointMargin1,
      marginStage2: pointMargin2,
      minMargin: s2Cmp.minMargin,
      maxMargin: s2Cmp.maxMargin,
      tieBroken: true,
      overlap: s2Cmp.overlap,
      comparedSpace: 'stage2'
    };
  }

  // Single-stage (or mismatched mode): compare bounded active total objective intervals.
  const totalCmp = compareObjectiveIntervals(a.total, b.total, tol1);
  const pointMargin = (isFiniteNumber(a.total?.upper) && isFiniteNumber(b.total?.upper))
    ? a.total.upper - b.total.upper
    : null;
  return {
    winner: totalCmp.winner,
    status: totalCmp.status,
    reason: totalCmp.reason,
    marginStage1: pointMargin,
    marginStage2: null,
    minMargin: totalCmp.minMargin,
    maxMargin: totalCmp.maxMargin,
    tieBroken: false,
    overlap: totalCmp.overlap,
    comparedSpace: 'total'
  };
}
