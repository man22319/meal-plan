// ══════════════════════════════════════════
// PRECISION POLICY — Single Source of Truth
// ══════════════════════════════════════════
// Defines explicit numerical tolerances, materiality thresholds,
// solver gap parameters, and display precision across all layers.

export const PRECISION = Object.freeze({
  /**
   * Minimum meaningful improvement in the optimization objective function (ΔJ).
   * Used for Stage 2 LP lower bound pruning, Stage 3 eligibility, and scoring.
   */
  OBJECTIVE_EPS: 1e-4, // 0.0001
  OBJECTIVE_COMPARISON_EPS: 1e-4, // Explicit epsilon for objective tie-breaking
  PRUNING_EPS: 1e-4, // Safe pruning threshold for Stage 2 LP lower bound

  /**
   * Minimum objective improvement specifically for capacity adjustments
   * which alter the boundary envelope of the feasible region.
   */
  OBJECTIVE_CAPACITY_EPS: 1e-5, // 0.00001

  /**
   * Materiality threshold for residual macro/calorie deficits and excesses (1% / 0.01).
   * Distinguishes actionable nutritional gaps from floating-point noise.
   */
  MACRO_MATERIALITY_EPS: 1e-2, // 0.01 (1%)

  /**
   * Numerical zero tolerance for floating point comparisons (|x| < 1e-6 => 0).
   */
  NUMERICAL_ZERO_EPS: 1e-6,

  /**
   * Practical threshold for non-zero serving detection (0.001 servings = 0.1g of a 100g item).
   * Prevents micro-portion floating point jitter.
   */
  SERVING_MIN_EPS: 1e-3, // 0.001

  /**
   * Direct macro improvement thresholds considered practically meaningful for user recommendations.
   */
  CALORIE_DIRECT_IMP_EPS: 0.5, // 0.5 kcal
  MACRO_DIRECT_IMP_EPS: 0.1,   // 0.1 g

  /**
   * Strict dominance tolerance for comparing two candidates across macro improvements.
   */
  DOMINANCE_TOL_EPS: 1e-2, // 0.01

  /**
   * Optimality MIP gap tolerance for branch-and-cut in javascript-lp-solver.
   * Tightened from 0.05 (5%) to 0.0001 (0.01%) for exact discrete solutions.
   */
  SOLVER_MIP_GAP_TOLERANCE: 1e-4, // 0.0001

  /**
   * Absolute optimality MIP gap tolerance (objective units) for branch-and-cut.
   * Tunable constant used together with SOLVER_MIP_GAP_TOLERANCE:
   * stop when absGap <= max(absTol, relTol * max(|incumbent|, |bound|)).
   */
  SOLVER_MIP_ABS_GAP_TOLERANCE: 1e-3, // 0.001

  /**
   * UI status-line threshold (objective units) separating "Near-optimal, not proven"
   * from "Best plan found in the time limit; it may be well below optimal".
   * Tunable display constant; does not affect solver termination.
   */
  SOLVER_NEAR_OPTIMAL_ABS_GAP: 0.05,

  /**
   * Default wall-clock timeout limit (ms) for main MILP solves.
   * Independent of SOLVER_MIP_GAP_TOLERANCE.
   */
  SOLVER_TIMEOUT_MS: 1000,

  /**
   * Configuration-specific wall-clock timeout limit (ms) for the optional F1
   * multi-nutrient optimization preset (sodium, potassium, fiber).
   * Preserves the 1,000 ms baseline timeout when disabled.
   */
  F1_SOLVER_TIMEOUT_MS: 3000,

  /**
   * Validation tolerance for meal percentage sum (e.g. 33.33 + 33.33 + 33.34 = 100).
   */
  MEAL_PCT_SUM_TOLERANCE: 1e-2, // 0.01%
  /**
   * Hard minimum ingredient quantity for included solver-generated ingredients (2 g or 2 mL).
   * Enforced as a strict MILP semi-continuous constraint: x_i = 0 OR x_i >= 2.
   * No positive quantity below 2 g (e.g., 0.001 g, 0.5 g, 1 g, 1.5 g, 1.999 g) is valid.
   */
  MIN_INGREDIENT_QTY_G: 2,
  MIN_MEANINGFUL_CONTINUOUS_QTY: 2,

  /**
   * Explicit tolerance below which a raw physical quantity is treated as numerical zero (excluded).
   * Consistent with RAW_INTEGRALITY_TOL (1e-6) and vendor tableau precision (1e-8).
   * Orders of magnitude smaller than 0.001 g so any real sub-2 g positive value is rejected.
   */
  MIN_QTY_ZERO_TOL: 1e-6,

  /**
   * Explicit feasibility tolerance for the >= 2 g hard minimum check.
   * Consistent with RAW_INTEGRALITY_TOL (1e-6) and vendor tableau precision (1e-8).
   * Orders of magnitude smaller than 1e-3 g so 1.999 g is always rejected.
   */
  MIN_QTY_FEASIBILITY_TOL: 1e-6,

  /**
   * User-facing presentation threshold for Delta J (ΔJ) objective improvement.
   * Suppresses floating-point noise and negligible changes in favor of neutral indicators.
   */
  DELTA_J_MIN_DISPLAY: 0.005,

  /**
   * UI Display Rounding Configuration (presentation layer only).
   */
  DISPLAY: Object.freeze({
    QUANTITY_DECIMALS: 0, // Whole numbers for kitchen food scale
    CALORIE_DECIMALS: 0,  // Whole numbers for calories
    MACRO_DECIMALS: 1,    // 1 decimal place for macro grams
    SERVINGS_DECIMALS: 2  // 2 decimal places for serving counts
  })
});

/**
 * Explicit integrality tolerance for raw MILP integer and binary variables.
 */
export const RAW_INTEGRALITY_TOL = 1e-6;
