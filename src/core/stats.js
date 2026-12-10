// ══════════════════════════════════════════
// STATS — Pure Longitudinal Statistical Functions
// ══════════════════════════════════════════

import { ALL_NUTRIENTS } from './nutrients.js';

/**
 * Parses YYYY-MM-DD string into a UTC midnight Date timestamp (in ms)
 * to avoid timezone shifting issues.
 */
export function parseDateToMs(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return NaN;
  const parts = dateStr.split('-');
  if (parts.length !== 3) return NaN;
  const [year, month, day] = parts.map(Number);
  if (isNaN(year) || isNaN(month) || isNaN(day)) return NaN;
  return Date.UTC(year, month - 1, day);
}

/**
 * Formats a Date object or UTC ms into YYYY-MM-DD string.
 */
export function formatDateStr(dateInput) {
  const d = typeof dateInput === 'number' ? new Date(dateInput) : dateInput;
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Helper to get local date string YYYY-MM-DD
 */
export function getLocalDateString(d = new Date()) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Retrieves sorted weight observations within the [endDate - (windowDays - 1), endDate] window.
 * If endDate is not provided, defaults to the latest recorded date or today.
 */
export function getWeightObservations(weightHistory, windowDays = null, referenceDate = null) {
  if (!weightHistory || typeof weightHistory !== 'object') return [];

  const entries = Object.entries(weightHistory)
    .map(([date, rec]) => {
      const weight = typeof rec === 'number' ? rec : rec?.weight;
      const ms = parseDateToMs(date);
      return { date, ms, weight: typeof weight === 'number' && !isNaN(weight) ? weight : null };
    })
    .filter(e => !isNaN(e.ms) && e.weight !== null)
    .sort((a, b) => a.ms - b.ms);

  if (entries.length === 0) return [];

  const refMs = referenceDate ? parseDateToMs(referenceDate) : entries[entries.length - 1].ms;
  if (isNaN(refMs)) return entries;

  if (windowDays === null) {
    return entries.filter(e => e.ms <= refMs);
  }

  const startMs = refMs - (windowDays - 1) * 86400000;
  return entries.filter(e => e.ms >= startMs && e.ms <= refMs);
}

/**
 * Retrieves sorted intake observations within the [endDate - (windowDays - 1), endDate] window.
 */
export function getIntakeObservations(intakeHistory, windowDays = null, referenceDate = null) {
  if (!intakeHistory || typeof intakeHistory !== 'object') return [];

  const entries = Object.entries(intakeHistory)
    .map(([date, rec]) => {
      const ms = parseDateToMs(date);
      const totals = rec?.totals || (rec && typeof rec === 'object' && ('calories' in rec || 'protein' in rec) ? rec : null);
      return { date, ms, totals, rec };
    })
    .filter(e => !isNaN(e.ms) && e.totals && (typeof e.totals.calories === 'number' || e.totals.calories === null))
    .sort((a, b) => a.ms - b.ms);

  if (entries.length === 0) return [];

  const refMs = referenceDate ? parseDateToMs(referenceDate) : entries[entries.length - 1].ms;
  if (isNaN(refMs)) return entries;

  if (windowDays === null) {
    return entries.filter(e => e.ms <= refMs);
  }

  const startMs = refMs - (windowDays - 1) * 86400000;
  return entries.filter(e => e.ms >= startMs && e.ms <= refMs);
}

/**
 * Calculates current weight (most recent observation up to referenceDate).
 */
export function calculateCurrentWeight(weightHistory, referenceDate = null) {
  const obs = getWeightObservations(weightHistory, null, referenceDate);
  if (obs.length === 0) return null;
  return obs[obs.length - 1].weight;
}

/**
 * Calculates arithmetic moving average of weight observations in the last `days` calendar window.
 * Returns null if 0 observations exist.
 */
export function calculateMovingAverage(weightHistory, days = 7, referenceDate = null) {
  const obs = getWeightObservations(weightHistory, days, referenceDate);
  if (obs.length === 0) return null;
  const sum = obs.reduce((acc, curr) => acc + curr.weight, 0);
  return sum / obs.length;
}

/**
 * Calculates weight change over the last `days` window (latest observation - earliest observation in window).
 */
export function calculateWeightChange(weightHistory, days = 7, referenceDate = null) {
  const obs = getWeightObservations(weightHistory, days, referenceDate);
  if (obs.length < 2) return null;
  return obs[obs.length - 1].weight - obs[0].weight;
}

/**
 * Precomputed exact two-sided 95% critical values t_{0.975, df} for df = 1..100.
 * Derived from Student's t distribution (scipy.stats.t.ppf(0.975, df)).
 */
export const STUDENT_T_975_TABLE = [
  12.70620474, 4.30265273, 3.18244631, 2.77644511, 2.57058184, 2.44691185, 2.36462425, 2.30600414, 2.26215716, 2.22813885,
  2.20098516, 2.17881283, 2.16036866, 2.14478669, 2.13144955, 2.1199053, 2.10981558, 2.10092204, 2.09302405, 2.08596345,
  2.07961384, 2.07387307, 2.06865761, 2.06389856, 2.05953855, 2.05552944, 2.05183052, 2.04840714, 2.04522964, 2.04227246,
  2.03951345, 2.03693334, 2.0345153, 2.03224451, 2.03010793, 2.028094, 2.02619246, 2.02439416, 2.02269092, 2.02107539,
  2.01954097, 2.0180817, 2.0166922, 2.01536757, 2.01410339, 2.0128956, 2.01174051, 2.01063476, 2.00957524, 2.00855911,
  2.00758377, 2.00664681, 2.005746, 2.00487929, 2.00404478, 2.00324072, 2.00246546, 2.00171748, 2.00099538, 2.00029782,
  1.99962358, 1.99897152, 1.99834054, 1.99772965, 1.99713791, 1.99656442, 1.99600835, 1.99546893, 1.99494542, 1.99443711,
  1.99394337, 1.99346357, 1.99299713, 1.9925435, 1.99210215, 1.99167261, 1.9912544, 1.99084707, 1.99045021, 1.99006342,
  1.98968632, 1.98931856, 1.98895978, 1.98860967, 1.98826791, 1.98793421, 1.98760828, 1.98728986, 1.9869787, 1.98667454,
  1.98637715, 1.98608632, 1.98580181, 1.98552344, 1.985251, 1.98498431, 1.98472319, 1.98446745, 1.98421695, 1.98397152
];

/**
 * Returns the two-sided 95% critical value t_{0.975, df} for degrees of freedom df.
 *
 * NOTE ON STATISTICAL CONVENTION:
 * Using Student's t critical value with df = n - 2 is a practical finite-sample
 * convention applied to the Newey-West standard error. Because Newey-West is an
 * asymptotic covariance estimator, this finite-sample convention does not imply
 * that the finite-sample HAC t-statistic has an exact Student's t distribution.
 *
 * Uses precomputed exact table for df in 1..100, and a 4th-order Cornish-Fisher
 * asymptotic expansion for df > 100 converging to z_{0.975} = 1.9599639845...
 */
export function getStudentTCriticalValue(df, confidence = 0.95) {
  if (typeof df !== 'number' || isNaN(df) || df < 1) return NaN;

  if (confidence === 0.95) {
    const intDf = Math.round(df);
    if (intDf >= 1 && intDf <= STUDENT_T_975_TABLE.length) {
      return STUDENT_T_975_TABLE[intDf - 1];
    }
    // Cornish-Fisher expansion for df > 100
    const z = 1.9599639845400542;
    const z2 = z * z;
    const z3 = z2 * z;
    const z5 = z3 * z2;
    const z7 = z5 * z2;
    const z9 = z7 * z2;

    const t1 = (z3 + z) / 4;
    const t2 = (5 * z5 + 16 * z3 + 3 * z) / 96;
    const t3 = (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / 384;
    const t4 = (79 * z9 + 776 * z7 + 1482 * z5 - 1920 * z3 - 945 * z) / 92160;

    return z + t1 / df + t2 / (df * df) + t3 / (df * df * df) + t4 / (df * df * df * df);
  }

  // Fallback for non-95% confidence using 1.96 standard normal approximation
  return 1.9599639845400542;
}

/**
 * Fits a simple linear regression W_i = alpha + beta * t_i + epsilon_i
 * using centered time x_i = t_i - bar{t} for numerical stability.
 *
 * Returns fitted slope beta (in lb/day), alpha, residuals, Sxx, and diagnostics.
 * Returns null if n < 3 or if elapsed time has zero variance.
 */
export function fitLinearRegression(observations) {
  if (!Array.isArray(observations) || observations.length < 3) return null;

  const n = observations.length;
  const t0 = observations[0].ms;

  const t = new Array(n);
  const w = new Array(n);
  let sumT = 0;
  let sumW = 0;

  for (let i = 0; i < n; i++) {
    const elapsedDays = (observations[i].ms - t0) / 86400000;
    const weight = observations[i].weight;
    if (typeof weight !== 'number' || isNaN(weight) || weight <= 0) return null;
    t[i] = elapsedDays;
    w[i] = weight;
    sumT += elapsedDays;
    sumW += weight;
  }

  const meanT = sumT / n;
  const meanW = sumW / n;

  let Sxx = 0;
  let Sxw = 0;
  const x = new Array(n);

  for (let i = 0; i < n; i++) {
    const xi = t[i] - meanT;
    x[i] = xi;
    Sxx += xi * xi;
    Sxw += xi * (w[i] - meanW);
  }

  // If time has zero or negligible variance (e.g. all timestamps identical)
  if (Sxx < 1e-10) {
    return null;
  }

  const beta = Sxw / Sxx; // lb/day
  const alpha = meanW - beta * meanT;

  const residuals = new Array(n);
  let rss = 0;
  for (let i = 0; i < n; i++) {
    const res = w[i] - (alpha + beta * t[i]);
    residuals[i] = res;
    rss += res * res;
  }

  const df = n - 2;
  const s2 = rss / df;
  const olsVarBeta = s2 / Sxx;
  const olsSeBeta = Math.sqrt(Math.max(0, olsVarBeta));

  return {
    n,
    df,
    t0,
    t,
    w,
    x,
    meanT,
    meanW,
    Sxx,
    beta, // lb/day
    alpha,
    ratePerWeek: beta * 7,
    residuals,
    rss,
    olsVarBeta,
    olsSeBeta
  };
}

/**
 * Computes standard automatic Newey-West / Bartlett bandwidth L based on sample size n:
 *   L = floor(4 * (n / 100)^(2/9))
 * subject to the practical constraint:
 *   0 <= L <= n - 1
 */
export function computeAutomaticBandwidth(n) {
  if (typeof n !== 'number' || isNaN(n) || n <= 1) return 0;
  const raw = Math.floor(4 * Math.pow(n / 100, 2 / 9));
  return Math.max(0, Math.min(raw, n - 1));
}

/**
 * Calculates ordinary least squares (OLS) slope (in lb/week) for a set of weight observations.
 * Supports subsets of size m >= 2 with non-zero timestamp variance.
 *
 * @param {Array<{ms: number, weight: number}>} observations
 * @returns {number|null} Slope in lb/week, or null if invalid or degenerate.
 */
export function calculateOlsSlope(observations) {
  if (!Array.isArray(observations) || observations.length < 2) return null;
  const m = observations.length;
  const t0 = observations[0].ms;

  let sumT = 0;
  let sumW = 0;
  for (let i = 0; i < m; i++) {
    const elapsedDays = (observations[i].ms - t0) / 86400000;
    const weight = typeof observations[i].weight === 'number' ? observations[i].weight : observations[i];
    if (typeof weight !== 'number' || isNaN(weight) || weight <= 0) return null;
    sumT += elapsedDays;
    sumW += weight;
  }

  const meanT = sumT / m;
  const meanW = sumW / m;

  let Sxx = 0;
  let Sxw = 0;
  for (let i = 0; i < m; i++) {
    const elapsedDays = (observations[i].ms - t0) / 86400000;
    const weight = typeof observations[i].weight === 'number' ? observations[i].weight : observations[i];
    const xi = elapsedDays - meanT;
    const wi = weight - meanW;
    Sxx += xi * xi;
    Sxw += xi * wi;
  }

  if (Sxx < 1e-10) return null;
  const beta = Sxw / Sxx; // lb/day
  return beta * 7; // lb/week
}

/**
 * Performs leave-one-out (LOO) sensitivity analysis for the weight slope.
 * For each observation i (i = 0..n-1):
 *   1. Removes observation i
 *   2. Refits the same OLS regression
 *   3. Records the resulting slope
 *
 * Reports:
 *   - fullSlope: full-sample slope (lb/week)
 *   - minSlope: minimum leave-one-out slope
 *   - maxSlope: maximum leave-one-out slope
 *   - medianSlope: median leave-one-out slope
 *   - withoutLatestSlope: slope with the latest chronological observation removed
 *   - mostInfluential: the observation whose removal changes the slope the most
 *   - loo: individual leave-one-out results
 *
 * @param {Array<{ms: number, weight: number, date?: string}>} observations
 * @param {number|null} [fullRatePerWeek=null]
 * @returns {Object|null}
 */
export function calculateSlopeSensitivity(observations, fullRatePerWeek = null) {
  if (!Array.isArray(observations) || observations.length < 3) return null;
  const n = observations.length;

  const fullSlope = typeof fullRatePerWeek === 'number' && !isNaN(fullRatePerWeek)
    ? fullRatePerWeek
    : calculateOlsSlope(observations);

  if (fullSlope === null) return null;

  const loo = [];
  for (let i = 0; i < n; i++) {
    const subset = observations.slice(0, i).concat(observations.slice(i + 1));
    const slope = calculateOlsSlope(subset);
    if (slope !== null) {
      const deltaSlope = slope - fullSlope;
      loo.push({
        index: i,
        date: observations[i].date || null,
        weight: observations[i].weight,
        slope,
        deltaSlope,
        absDeltaSlope: Math.abs(deltaSlope)
      });
    }
  }

  if (loo.length === 0) return null;

  const slopes = loo.map(e => e.slope).sort((a, b) => a - b);
  const minSlope = slopes[0];
  const maxSlope = slopes[slopes.length - 1];

  const mid = Math.floor(slopes.length / 2);
  const medianSlope = slopes.length % 2 !== 0
    ? slopes[mid]
    : (slopes[mid - 1] + slopes[mid]) / 2;

  // Observation whose removal changes slope the most (highest absDeltaSlope)
  let mostInfluential = loo[0];
  for (let i = 1; i < loo.length; i++) {
    if (loo[i].absDeltaSlope > mostInfluential.absDeltaSlope) {
      mostInfluential = loo[i];
    }
  }

  // Slope with latest chronological observation removed (last observation: index n - 1)
  const withoutLatestEntry = loo.find(e => e.index === n - 1) || null;
  const withoutLatestSlope = withoutLatestEntry ? withoutLatestEntry.slope : null;
  const withoutLatestDelta = withoutLatestEntry ? withoutLatestEntry.deltaSlope : null;

  return {
    fullSlope,
    minSlope,
    maxSlope,
    medianSlope,
    range: {
      min: minSlope,
      max: maxSlope
    },
    withoutLatestSlope,
    withoutLatestDelta,
    withoutLatest: withoutLatestEntry,
    mostInfluential,
    loo
  };
}

/**
 * Calculates Newey-West HAC covariance estimate for a fitted linear regression
 * with Bartlett kernel weights w_k = 1 - k / (L + 1).
 *
 * When requestedLag is omitted, null, or 'auto', automatically determines the
 * Bartlett bandwidth L from sample size n: L = floor(4 * (n / 100)^(2/9))
 * constrained to 0 <= L <= n - 1.
 *
 * MATHEMATICAL NOTE ON SCALAR EQUIVALENCE:
 * Because the regression includes an intercept and the predictor is centered (x_i = t_i - bar{t}),
 * the design matrix X_c = [1, x] has orthogonal columns (sum x_i = 0), so (X_c' X_c)^{-1}
 * is diag(1/n, 1/Sxx). The slope component of the Newey-West sandwich estimator
 * (X_c' X_c)^{-1} S_hat (X_c' X_c)^{-1} simplifies identically to S_hat_{22} / Sxx^2,
 * where s_i = x_i * hat{epsilon}_i. This is verified against an independent full 2x2
 * matrix sandwich implementation in unit tests.
 */
export function calculateNeweyWestCovariance(fittedModel, requestedLag = null) {
  if (!fittedModel || fittedModel.n < 3) return null;

  const { n, df, x, residuals, Sxx, ratePerWeek } = fittedModel;

  let lagUsed;
  if (requestedLag === null || requestedLag === undefined || requestedLag === 'auto') {
    lagUsed = computeAutomaticBandwidth(n);
  } else if (typeof requestedLag === 'number' && !isNaN(requestedLag)) {
    lagUsed = Math.max(0, Math.min(Math.floor(requestedLag), n - 1));
  } else {
    lagUsed = computeAutomaticBandwidth(n);
  }

  // Score vector element for slope: s_i = x_i * hat{epsilon}_i
  const s = new Array(n);
  let gamma0 = 0;
  for (let i = 0; i < n; i++) {
    const si = x[i] * residuals[i];
    s[i] = si;
    gamma0 += si * si;
  }

  let sumGamma = 0;
  if (lagUsed > 0) {
    for (let l = 1; l <= lagUsed; l++) {
      const w = 1 - l / (lagUsed + 1); // Bartlett kernel weight
      let gammaL = 0;
      for (let i = l; i < n; i++) {
        gammaL += s[i] * s[i - l];
      }
      sumGamma += w * 2 * gammaL;
    }
  }

  const S22 = gamma0 + sumGamma;
  const varBeta = Math.max(0, S22 / (Sxx * Sxx));
  const seBetaDay = Math.sqrt(varBeta);
  const standardErrorPerWeek = seBetaDay * 7;

  // Two-sided 95% confidence interval using Student's t finite-sample convention with df = n - 2
  const tCrit = getStudentTCriticalValue(df, 0.95);
  const margin = tCrit * standardErrorPerWeek;

  return {
    bandwidth: lagUsed,
    lagUsed,
    requestedLag,
    standardErrorPerWeek,
    confidenceInterval95: {
      lower: ratePerWeek - margin,
      upper: ratePerWeek + margin
    },
    tCritical: tCrit
  };
}

/**
 * Calculates weight rate of change (lb/week), automatic Newey-West HAC uncertainty,
 * and leave-one-out sensitivity analysis:
 *   W_i = alpha + beta * t_i + epsilon_i
 * where t is elapsed days from the first observation.
 *
 * Does not use an arbitrary fixed maximum lag cap. Automatically selects Bartlett
 * bandwidth L = floor(4 * (n / 100)^(2/9)) with 0 <= L <= n - 1.
 *
 * Returns a comprehensive domain object reporting:
 * - ratePerWeek: estimated OLS rate of weight change (7 * beta)
 * - observationCount: valid observations entering regression (n)
 * - degreesOfFreedom: regression degrees of freedom (df = n - 2)
 * - bandwidth: automatically selected HAC bandwidth L
 * - isSmallSample: boolean flag indicating n < 30
 * - standardErrorPerWeek: automatic HAC standard error (lb/week)
 * - confidenceInterval95: 95% CI from automatic HAC
 * - sensitivity: leave-one-out sensitivity metrics (range, median, without latest, most influential)
 * - hac: primary automatic HAC uncertainty result with legacy horizon properties preserved
 * - ols: conventional OLS SE and CI diagnostic
 *
 * Returns null if n < minObservations (default 3) or if observation time has zero variance.
 */
export function calculateWeightTrend(weightHistory, { windowDays = 14, minObservations = 3, referenceDate = null } = {}) {
  const obs = getWeightObservations(weightHistory, windowDays, referenceDate);
  if (obs.length < minObservations) return null;

  const model = fitLinearRegression(obs);
  if (!model) return null;

  const autoBandwidth = computeAutomaticBandwidth(model.n);
  const autoHac = calculateNeweyWestCovariance(model, autoBandwidth);

  // Conventional OLS diagnostic
  const tCrit = getStudentTCriticalValue(model.df, 0.95);
  const olsSePerWeek = model.olsSeBeta * 7;
  const olsMargin = tCrit * olsSePerWeek;

  // Leave-one-out sensitivity analysis
  const sensitivity = calculateSlopeSensitivity(obs, model.ratePerWeek);

  // Backward-compatible HAC proxy preserving legacy horizon lookups
  const hac = {
    ...autoHac,
    bandwidth: autoBandwidth,
    lagUsed: autoBandwidth,
    7: calculateNeweyWestCovariance(model, 7),
    14: calculateNeweyWestCovariance(model, 14),
    30: calculateNeweyWestCovariance(model, 30),
    auto: autoHac
  };

  return {
    ratePerWeek: model.ratePerWeek,
    observationCount: model.n,
    degreesOfFreedom: model.df,
    bandwidth: autoBandwidth,
    isSmallSample: model.n < 30,
    standardErrorPerWeek: autoHac.standardErrorPerWeek,
    confidenceInterval95: autoHac.confidenceInterval95,
    hac,
    standardErrorPerWeekHac: autoHac.standardErrorPerWeek,
    confidenceInterval95Hac: autoHac.confidenceInterval95,
    standardErrorPerWeekHac7: hac[7].standardErrorPerWeek,
    confidenceInterval95Hac7: hac[7].confidenceInterval95,
    standardErrorPerWeekHac14: hac[14].standardErrorPerWeek,
    confidenceInterval95Hac14: hac[14].confidenceInterval95,
    standardErrorPerWeekHac30: hac[30].standardErrorPerWeek,
    confidenceInterval95Hac30: hac[30].confidenceInterval95,
    sensitivity,
    ols: {
      standardErrorPerWeek: olsSePerWeek,
      confidenceInterval95: {
        lower: model.ratePerWeek - olsMargin,
        upper: model.ratePerWeek + olsMargin
      }
    }
  };
}

/**
 * Calculates comprehensive longitudinal daily intake statistics over the last `days` window.
 * Computes independent mean, sample SD, median, min, max, n, and target deviations for each nutrient.
 */
export function calculateIntakeStats(intakeHistory, days = 7, referenceDate = null, fallbackTargets = null) {
  const obs = getIntakeObservations(intakeHistory, days, referenceDate);
  const nutrients = ALL_NUTRIENTS;
  const distinctDays = new Set();

  obs.forEach(({ date, totals }) => {
    if (totals && nutrients.some(k => typeof totals[k] === 'number' && !isNaN(totals[k]))) {
      distinctDays.add(date);
    }
  });

  const result = {
    distinctDays: distinctDays.size,
    windowDays: days
  };

  nutrients.forEach(k => {
    const values = [];
    const targets = [];

    obs.forEach(({ totals, rec }) => {
      const v = totals ? totals[k] : null;
      if (typeof v === 'number' && !isNaN(v)) {
        values.push(v);
        const t = (rec && rec.targets && typeof rec.targets[k] === 'number')
          ? rec.targets[k]
          : (fallbackTargets && typeof fallbackTargets[k] === 'number' ? fallbackTargets[k] : null);
        if (typeof t === 'number' && !isNaN(t)) {
          targets.push(t);
        }
      }
    });

    const n = values.length;
    if (n === 0) {
      result[k] = {
        n: 0,
        mean: null,
        sd: null,
        median: null,
        min: null,
        max: null,
        target: null,
        difference: null,
        percentDifference: null
      };
    } else {
      const sum = values.reduce((acc, curr) => acc + curr, 0);
      const mean = sum / n;

      let sd = null;
      if (n >= 2) {
        const sumSqDiff = values.reduce((acc, curr) => acc + Math.pow(curr - mean, 2), 0);
        sd = Math.sqrt(sumSqDiff / (n - 1));
      }

      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(n / 2);
      const median = n % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      const min = sorted[0];
      const max = sorted[sorted.length - 1];

      let target = null;
      let difference = null;
      let percentDifference = null;

      if (targets.length > 0) {
        target = targets.reduce((acc, curr) => acc + curr, 0) / targets.length;
        difference = mean - target;
        percentDifference = target !== 0 ? (difference / target) * 100 : null;
      }

      result[k] = {
        n,
        mean,
        sd,
        median,
        min,
        max,
        target,
        difference,
        percentDifference
      };
    }
  });

  return result;
}

/**
 * Calculates average daily intake metrics over the last `days` window.
 * Preserved for backward compatibility.
 */
export function calculateAverageIntake(intakeHistory, days = 7, referenceDate = null) {
  const obs = getIntakeObservations(intakeHistory, days, referenceDate);
  if (obs.length === 0) return null;

  const stats = calculateIntakeStats(intakeHistory, days, referenceDate);
  return {
    count: obs.length,
    calories: stats.calories.mean,
    protein: stats.protein.mean,
    carbs: stats.carbs.mean,
    fat: stats.fat.mean,
    fiber: stats.fiber.mean,
    sodium: stats.sodium.mean,
    potassium: stats.potassium.mean
  };
}

/**
 * Combines weightHistory and intakeHistory via an outer join on calendar dates,
 * returning a unified list sorted descending by date.
 */
export function getCombinedHistoryRows(weightHistory = {}, intakeHistory = {}) {
  const dateSet = new Set([
    ...Object.keys(weightHistory || {}),
    ...Object.keys(intakeHistory || {})
  ]);

  const rows = Array.from(dateSet)
    .filter(d => !isNaN(parseDateToMs(d)))
    .map(date => {
      const weightRec = weightHistory[date];
      const intakeRec = intakeHistory[date];

      const weight = typeof weightRec === 'number' ? weightRec : (typeof weightRec?.weight === 'number' ? weightRec.weight : null);
      const totals = intakeRec?.totals || null;

      return {
        date,
        ms: parseDateToMs(date),
        weight,
        hasWeight: weight !== null,
        calories: totals ? totals.calories : null,
        protein: totals ? totals.protein : null,
        carbs: totals ? totals.carbs : null,
        fat: totals ? totals.fat : null,
        fiber: totals && typeof totals.fiber === 'number' ? totals.fiber : null,
        sodium: totals && typeof totals.sodium === 'number' ? totals.sodium : null,
        potassium: totals && typeof totals.potassium === 'number' ? totals.potassium : null,
        fiberUnknown: Boolean(totals?.fiberUnknown),
        sodiumUnknown: Boolean(totals?.sodiumUnknown),
        potassiumUnknown: Boolean(totals?.potassiumUnknown),
        hasIntake: totals !== null,
        items: intakeRec?.items || []
      };
    })
    .sort((a, b) => b.ms - a.ms);

  return rows;
}

/**
 * Calculates aligned calendar comparison windows with equivalent weekday boundaries.
 * For a window length of W calendar days ending on referenceDate:
 *   Current window:  [referenceDate - (W - 1) days, referenceDate]
 *   Previous window: [referenceDate - (2W - 1) days, referenceDate - W days]
 *
 * When W is a weekly multiple (7, 14, 28, 91), both windows start and end on the
 * identical day of the week.
 *
 * @param {string|null} referenceDate - End date for current window (YYYY-MM-DD). Defaults to today/latest.
 * @param {number} windowDays - Window length W in calendar days (e.g. 7, 14, 28, 91).
 * @returns {{ currentStart: string, currentEnd: string, previousStart: string, previousEnd: string, calendarDays: number }}
 */
export function getAlignedComparisonWindows(referenceDate = null, windowDays = 7) {
  const refDateStr = referenceDate || getLocalDateString();
  const refMs = parseDateToMs(refDateStr);
  const W = (typeof windowDays === 'number' && windowDays > 0) ? windowDays : 7;
  const dayMs = 86400000;

  const curEndMs = refMs;
  const curStartMs = refMs - (W - 1) * dayMs;

  const prevEndMs = refMs - W * dayMs;
  const prevStartMs = refMs - (2 * W - 1) * dayMs;

  return {
    currentStart: formatDateStr(curStartMs),
    currentEnd: formatDateStr(curEndMs),
    previousStart: formatDateStr(prevStartMs),
    previousEnd: formatDateStr(prevEndMs),
    calendarDays: W
  };
}

/**
 * Calculates nutritional trend comparison across two aligned calendar windows.
 * Distinguishes calendar span (W days) from the count of logged observations (n).
 * Missing observations inside or at boundaries do not shift window dates.
 *
 * @param {Object} intakeHistory - Intake history map
 * @param {Object} [options={}]
 * @param {number} [options.windowDays=7] - Calendar window span W
 * @param {string|null} [options.referenceDate=null] - End date of current window
 * @param {Object|null} [options.fallbackTargets=null] - Daily targets
 * @returns {Object} Comparison statistics object
 */
export function calculateNutritionalTrendComparison(intakeHistory, {
  windowDays = 7,
  referenceDate = null,
  fallbackTargets = null
} = {}) {
  const windows = getAlignedComparisonWindows(referenceDate, windowDays);

  const currentStats = calculateIntakeStats(intakeHistory, windowDays, windows.currentEnd, fallbackTargets);
  const previousStats = calculateIntakeStats(intakeHistory, windowDays, windows.previousEnd, fallbackTargets);

  const currentObservations = getIntakeObservations(intakeHistory, windowDays, windows.currentEnd);
  const previousObservations = getIntakeObservations(intakeHistory, windowDays, windows.previousEnd);

  const deltas = {};
  const nutrients = ALL_NUTRIENTS;
  nutrients.forEach(nutrient => {
    const cur = currentStats[nutrient];
    const prev = previousStats[nutrient];
    const deltaMean = (cur.mean !== null && prev.mean !== null) ? cur.mean - prev.mean : null;
    const deltaMedian = (cur.median !== null && prev.median !== null) ? cur.median - prev.median : null;
    deltas[nutrient] = {
      deltaMean,
      deltaMedian,
      percentChange: (prev.mean !== null && prev.mean !== 0 && deltaMean !== null)
        ? (deltaMean / prev.mean) * 100
        : null
    };
  });

  return {
    windows,
    calendarDays: windows.calendarDays,
    current: {
      startDate: windows.currentStart,
      endDate: windows.currentEnd,
      loggedDays: currentStats.distinctDays,
      observationCount: currentObservations.length,
      stats: currentStats
    },
    previous: {
      startDate: windows.previousStart,
      endDate: windows.previousEnd,
      loggedDays: previousStats.distinctDays,
      observationCount: previousObservations.length,
      stats: previousStats
    },
    deltas
  };
}

