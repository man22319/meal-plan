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
