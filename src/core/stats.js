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
  const residualSD = Math.sqrt(Math.max(0, s2));
  const olsVarBeta = s2 / Sxx;
  const olsSeBeta = Math.sqrt(Math.max(0, olsVarBeta));

  // Lag-1 sample autocorrelation of OLS residuals: sum(e_i * e_{i-1}) / sum(e_i^2)
  let residualAutocorrelation = null;
  if (n >= 4 && rss > 1e-12) {
    let num = 0;
    for (let i = 1; i < n; i++) {
      num += residuals[i] * residuals[i - 1];
    }
    residualAutocorrelation = num / rss;
  }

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
    residualSD,
    residualAutocorrelation,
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
    residualSD: model.residualSD,
    residualAutocorrelation: model.residualAutocorrelation,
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
        isLate: Boolean(intakeRec?.isLate),
        recordedAt: intakeRec?.recordedAt || null,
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

/**
 * Computes quantile p in [0, 1] from a pre-sorted ascending numeric array
 * using standard Type-7 linear interpolation:
 *   pos = p * (n - 1), q = sorted[lo] * (1 - frac) + sorted[hi] * frac
 */
export function calculateQuantile(sortedValues, p) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) return null;
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) return null;
  const n = sortedValues.length;
  if (n === 1) return sortedValues[0];
  const pos = p * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sortedValues[lo] * (1 - frac) + sortedValues[hi] * frac;
}

/**
 * Computes Monday-start calendar week bounds (YYYY-MM-DD) for a UTC midnight ms timestamp.
 */
export function getIsoWeekBounds(ms) {
  const d = new Date(ms);
  const dayOfWeek = d.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const offsetFromMon = (dayOfWeek + 6) % 7;
  const weekStartMs = ms - offsetFromMon * 86400000;
  const weekEndMs = weekStartMs + 6 * 86400000;
  return {
    weekStartMs,
    weekStart: formatDateStr(weekStartMs),
    weekEnd: formatDateStr(weekEndMs)
  };
}

/**
 * Calculates rigorous descriptive statistics exclusively on actual weight observations.
 * Never treats missing observations as zero.
 *
 * @param {Object} weightHistory
 * @param {Object} [options={}]
 * @param {number|null} [options.windowDays=null] - Calendar window days (null = all available history)
 * @param {string|null} [options.referenceDate=null] - YYYY-MM-DD reference end date
 * @param {string} [options.unit='lb'] - Measurement unit label
 * @returns {Object} Structured weight descriptive statistics
 */
export function calculateWeightDescriptiveStats(weightHistory, {
  windowDays = null,
  referenceDate = null,
  unit = 'lb'
} = {}) {
  const obs = getWeightObservations(weightHistory, windowDays, referenceDate);
  const n = obs.length;
  const refDateStr = referenceDate || (n > 0 ? obs[n - 1].date : null);

  let windowStartDate = null;
  let windowEndDate = refDateStr;
  if (windowDays !== null && refDateStr) {
    const refMs = parseDateToMs(refDateStr);
    if (!isNaN(refMs)) {
      windowStartDate = formatDateStr(refMs - (windowDays - 1) * 86400000);
    }
  }

  if (n === 0) {
    return {
      unit,
      windowDays,
      windowLabel: windowDays === null ? 'All recorded history' : `Last ${windowDays} days`,
      windowStartDate,
      windowEndDate,
      observationCount: 0,
      dateRange: { start: null, end: null },
      calendarSpanDays: 0,
      missingObservations: windowDays !== null ? windowDays : 0,
      missingInObservedSpan: 0,
      missingInWindow: windowDays !== null ? windowDays : null,
      isSmallSample: true,
      centralTendency: { mean: null, median: null },
      dispersion: {
        populationSD: null,
        sampleSD: null,
        q1: null,
        q3: null,
        iqr: null,
        mad: null,
        cvPercent: null
      },
      extremes: {
        min: null,
        max: null,
        range: null,
        first: null,
        latest: null,
        absoluteChange: null,
        percentChange: null
      },
      weeklySummaries: []
    };
  }

  const startObs = obs[0];
  const endObs = obs[n - 1];
  const calendarSpanDays = Math.round((endObs.ms - startObs.ms) / 86400000) + 1;
  const missingInObservedSpan = Math.max(0, calendarSpanDays - n);
  const missingInWindow = windowDays !== null ? Math.max(0, windowDays - n) : null;
  const missingObservations = windowDays !== null ? missingInWindow : missingInObservedSpan;

  const weights = obs.map(o => o.weight);
  const sorted = [...weights].sort((a, b) => a - b);

  // Central tendency
  const sum = weights.reduce((acc, w) => acc + w, 0);
  const mean = sum / n;
  const median = calculateQuantile(sorted, 0.5);

  // Dispersion
  const sumSqDiff = weights.reduce((acc, w) => acc + Math.pow(w - mean, 2), 0);
  const populationSD = Math.sqrt(sumSqDiff / n);
  const sampleSD = n >= 2 ? Math.sqrt(sumSqDiff / (n - 1)) : null;

  const q1 = n >= 2 ? calculateQuantile(sorted, 0.25) : null;
  const q3 = n >= 2 ? calculateQuantile(sorted, 0.75) : null;
  const iqr = (q1 !== null && q3 !== null) ? (q3 - q1) : null;

  let mad = null;
  if (n >= 2) {
    const absDevs = weights.map(w => Math.abs(w - median)).sort((a, b) => a - b);
    mad = calculateQuantile(absDevs, 0.5);
  }

  const cvPercent = (sampleSD !== null && mean > 0) ? (sampleSD / mean) * 100 : null;

  // Extremes & longitudinal delta
  let minObs = obs[0];
  let maxObs = obs[0];
  for (let i = 1; i < n; i++) {
    if (obs[i].weight < minObs.weight) minObs = obs[i];
    if (obs[i].weight > maxObs.weight) maxObs = obs[i];
  }
  const range = maxObs.weight - minObs.weight;
  const absoluteChange = n >= 2 ? endObs.weight - startObs.weight : null;
  const percentChange = (n >= 2 && startObs.weight > 0)
    ? ((endObs.weight - startObs.weight) / startObs.weight) * 100
    : null;

  // Weekly summaries grouped by Monday-start calendar week (ascending first to compute week-over-week deltas, then reversed)
  const weekBuckets = new Map();
  for (const o of obs) {
    const bounds = getIsoWeekBounds(o.ms);
    let bucket = weekBuckets.get(bounds.weekStart);
    if (!bucket) {
      bucket = {
        weekStart: bounds.weekStart,
        weekEnd: bounds.weekEnd,
        weekStartMs: bounds.weekStartMs,
        entries: []
      };
      weekBuckets.set(bounds.weekStart, bucket);
    }
    bucket.entries.push(o);
  }

  const sortedWeeksAsc = Array.from(weekBuckets.values()).sort((a, b) => a.weekStartMs - b.weekStartMs);
  const weeklySummariesAsc = sortedWeeksAsc.map((wk, idx) => {
    const wkWeights = wk.entries.map(e => e.weight);
    const wkSorted = [...wkWeights].sort((a, b) => a - b);
    const wkMean = wkWeights.reduce((acc, w) => acc + w, 0) / wkWeights.length;
    const wkMedian = calculateQuantile(wkSorted, 0.5);
    const wkFirst = wk.entries[0].weight;
    const wkLast = wk.entries[wk.entries.length - 1].weight;
    const withinWeekChange = wk.entries.length >= 2 ? (wkLast - wkFirst) : null;
    const prevMean = idx > 0 ? sortedWeeksAsc[idx - 1]._mean : null;
    wk._mean = wkMean;
    const weeklyChange = prevMean !== null ? (wkMean - prevMean) : null;

    return {
      weekStart: wk.weekStart,
      weekEnd: wk.weekEnd,
      observationCount: wk.entries.length,
      missingDays: Math.max(0, 7 - wk.entries.length),
      mean: wkMean,
      median: wkMedian,
      weeklyChange,
      withinWeekChange
    };
  });

  return {
    unit,
    windowDays,
    windowLabel: windowDays === null ? 'All recorded history' : `Last ${windowDays} days`,
    windowStartDate: windowStartDate || startObs.date,
    windowEndDate: windowEndDate || endObs.date,
    observationCount: n,
    dateRange: { start: startObs.date, end: endObs.date },
    calendarSpanDays,
    missingObservations,
    missingInObservedSpan,
    missingInWindow,
    isSmallSample: n < 5,
    centralTendency: {
      mean,
      median
    },
    dispersion: {
      populationSD,
      sampleSD,
      q1,
      q3,
      iqr,
      mad,
      cvPercent
    },
    extremes: {
      min: { value: minObs.weight, date: minObs.date },
      max: { value: maxObs.weight, date: maxObs.date },
      range,
      first: { value: startObs.weight, date: startObs.date },
      latest: { value: endObs.weight, date: endObs.date },
      absoluteChange,
      percentChange
    },
    weeklySummaries: weeklySummariesAsc.reverse()
  };
}

/**
 * Computes rolling regression slopes and diagnostics across multiple observation windows
 * using the existing calculateWeightTrend engine.
 */
export function calculateRollingWeightTrends(weightHistory, {
  windows = [7, 14, 30],
  minObservations = 3,
  referenceDate = null
} = {}) {
  return windows.map(w => {
    const label = w === null ? 'All' : `${w}D`;
    const trend = calculateWeightTrend(weightHistory, {
      windowDays: w,
      minObservations,
      referenceDate
    });
    const obsCount = getWeightObservations(weightHistory, w, referenceDate).length;
    return {
      windowDays: w,
      label,
      observationCount: obsCount,
      trend
    };
  });
}

/**
 * Adds whole calendar days to a YYYY-MM-DD local date string and returns YYYY-MM-DD
 * using local calendar arithmetic.
 */
export function addLocalCalendarDays(dateStr, daysToAdd) {
  if (!dateStr || typeof dateStr !== 'string' || !Number.isFinite(daysToAdd)) return null;
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  const d = new Date(parts[0], parts[1] - 1, parts[2] + Math.round(daysToAdd));
  return getLocalDateString(d);
}

/**
 * Forecasts time until weight goal using existing weight observations and regression trend.
 * Enforces safeguards against zero trends, diverging trends, insufficient sample sizes,
 * already-at-goal states, and unbounded regression confidence intervals.
 */
export function calculateWeightGoalForecast(weightHistory, targetWeight, {
  windowDays = 14,
  minObservations = 3,
  referenceDate = null,
  unit = 'lb'
} = {}) {
  const allObs = getWeightObservations(weightHistory, null, referenceDate);
  const currentWeight = allObs.length > 0 ? allObs[allObs.length - 1].weight : null;
  const latestObsDate = allObs.length > 0 ? allObs[allObs.length - 1].date : null;
  const refDate = referenceDate || latestObsDate || getLocalDateString();

  const parsedTarget = (typeof targetWeight === 'number' && Number.isFinite(targetWeight) && targetWeight > 0)
    ? targetWeight
    : null;

  if (parsedTarget === null) {
    return {
      status: 'no_target',
      reason: 'Enter a positive target weight to calculate a goal forecast.',
      unit,
      windowDays,
      referenceDate: refDate,
      currentWeight,
      targetWeight: null,
      deltaWeight: null,
      absRemaining: null,
      ratePerWeek: null,
      remainingWeeks: null,
      remainingDays: null,
      projectedDate: null,
      uncertainty: null,
      trend: null
    };
  }

  if (currentWeight === null) {
    return {
      status: 'no_weight_data',
      reason: 'Record at least one weight observation to calculate a goal forecast.',
      unit,
      windowDays,
      referenceDate: refDate,
      currentWeight: null,
      targetWeight: parsedTarget,
      deltaWeight: null,
      absRemaining: null,
      ratePerWeek: null,
      remainingWeeks: null,
      remainingDays: null,
      projectedDate: null,
      uncertainty: null,
      trend: null
    };
  }

  const deltaWeight = currentWeight - parsedTarget;
  const absRemaining = Math.abs(deltaWeight);
  const goalDirection = deltaWeight > 0 ? 'lose' : 'gain';

  if (absRemaining <= 0.05) {
    return {
      status: 'at_goal',
      reason: 'Current weight is at your configured target weight.',
      unit,
      windowDays,
      referenceDate: refDate,
      currentWeight,
      targetWeight: parsedTarget,
      deltaWeight: 0,
      absRemaining: 0,
      goalDirection: 'at_goal',
      ratePerWeek: null,
      remainingWeeks: 0,
      remainingDays: 0,
      projectedDate: refDate,
      uncertainty: null,
      trend: calculateWeightTrend(weightHistory, { windowDays, minObservations, referenceDate: refDate })
    };
  }

  const windowObs = getWeightObservations(weightHistory, windowDays, refDate);
  const trend = calculateWeightTrend(weightHistory, {
    windowDays,
    minObservations,
    referenceDate: refDate
  });

  if (!trend) {
    return {
      status: 'insufficient_data',
      reason: `Need at least ${minObservations} weight observations across distinct dates in the ${windowDays}-day window (currently ${windowObs.length}).`,
      unit,
      windowDays,
      referenceDate: refDate,
      currentWeight,
      targetWeight: parsedTarget,
      deltaWeight,
      absRemaining,
      goalDirection,
      observationCount: windowObs.length,
      ratePerWeek: null,
      remainingWeeks: null,
      remainingDays: null,
      projectedDate: null,
      uncertainty: null,
      trend: null
    };
  }

  const ratePerWeek = trend.ratePerWeek;
  const RATE_EPS = 1e-4;

  if (Math.abs(ratePerWeek) <= RATE_EPS) {
    return {
      status: 'zero_trend',
      reason: `Estimated ${windowDays}-day trend is approximately zero (0.00 ${unit}/wk); cannot project a finite completion date.`,
      unit,
      windowDays,
      referenceDate: refDate,
      currentWeight,
      targetWeight: parsedTarget,
      deltaWeight,
      absRemaining,
      goalDirection,
      observationCount: trend.observationCount,
      ratePerWeek,
      remainingWeeks: null,
      remainingDays: null,
      projectedDate: null,
      uncertainty: null,
      trend
    };
  }

  const movingTowardTarget = goalDirection === 'lose'
    ? ratePerWeek < -RATE_EPS
    : ratePerWeek > RATE_EPS;

  if (!movingTowardTarget) {
    const dirSign = ratePerWeek > 0 ? '+' : '−';
    return {
      status: 'moving_away',
      reason: `Estimated ${windowDays}-day trend (${dirSign}${Math.abs(ratePerWeek).toFixed(2)} ${unit}/wk) is moving away from your ${parsedTarget.toFixed(1)} ${unit} target; cannot project a finite completion date.`,
      unit,
      windowDays,
      referenceDate: refDate,
      currentWeight,
      targetWeight: parsedTarget,
      deltaWeight,
      absRemaining,
      goalDirection,
      observationCount: trend.observationCount,
      ratePerWeek,
      remainingWeeks: null,
      remainingDays: null,
      projectedDate: null,
      uncertainty: null,
      trend
    };
  }

  const remainingWeeks = absRemaining / Math.abs(ratePerWeek);
  const remainingDays = remainingWeeks * 7;
  const projectedDate = addLocalCalendarDays(refDate, remainingDays);

  // Translate regression 95% CI into projected duration/date uncertainty
  const ci = trend.confidenceInterval95;
  let uncertainty = null;
  if (ci && typeof ci.lower === 'number' && typeof ci.upper === 'number') {
    const bothToward = goalDirection === 'lose'
      ? (ci.lower < -RATE_EPS && ci.upper < -RATE_EPS)
      : (ci.lower > RATE_EPS && ci.upper > RATE_EPS);

    const fastRate = goalDirection === 'lose'
      ? (ci.lower < -RATE_EPS ? Math.abs(ci.lower) : null)
      : (ci.upper > RATE_EPS ? Math.abs(ci.upper) : null);
    const slowRate = bothToward
      ? (goalDirection === 'lose' ? Math.abs(ci.upper) : Math.abs(ci.lower))
      : null;

    const minWeeks = fastRate !== null ? absRemaining / fastRate : null;
    const maxWeeks = slowRate !== null ? absRemaining / slowRate : null;
    const minDays = minWeeks !== null ? minWeeks * 7 : null;
    const maxDays = maxWeeks !== null ? maxWeeks * 7 : null;

    uncertainty = {
      bounded: bothToward,
      ciRateLower: ci.lower,
      ciRateUpper: ci.upper,
      minWeeks,
      maxWeeks,
      minDays,
      maxDays,
      earliestDate: minDays !== null ? addLocalCalendarDays(refDate, minDays) : null,
      latestDate: maxDays !== null ? addLocalCalendarDays(refDate, maxDays) : null,
      note: bothToward
        ? 'Range reflects 95% HAC confidence bounds on the linear trend rate, assuming constant continuation.'
        : '95% confidence interval includes zero or trend reversal; slower completion bound is unbounded.'
    };
  }

  return {
    status: 'forecast',
    reason: null,
    unit,
    windowDays,
    referenceDate: refDate,
    currentWeight,
    targetWeight: parsedTarget,
    deltaWeight,
    absRemaining,
    goalDirection,
    observationCount: trend.observationCount,
    isSmallSample: trend.isSmallSample,
    ratePerWeek,
    remainingWeeks,
    remainingDays,
    projectedDate,
    uncertainty,
    trend
  };
}

/**
 * Generates a plain-language conclusion from 14-day and 30-day weight trends.
 * Direction is only stated when a 95% confidence interval strictly excludes zero;
 * otherwise states that there is no clear trend.
 */
export function summarizeWeightConclusion(trend14, trend30, unit = 'lb') {
  const RATE_EPS = 1e-4;
  const fmtSigned = (v) => {
    const clean = Math.abs(v) < 0.0005 ? 0 : v;
    const sign = clean > 0.001 ? '+' : clean < -0.001 ? '−' : '';
    return `${sign}${Math.abs(clean).toFixed(2)}`;
  };
  const fmtRate = (v) => `${fmtSigned(v)} ${unit}/wk`;
  const fmtCi = (ci) => `${fmtSigned(ci.lower)} to ${fmtSigned(ci.upper)} ${unit}/wk`;

  const classify = (t) => {
    const ci = t?.confidenceInterval95;
    if (!t || !ci || typeof ci.lower !== 'number' || typeof ci.upper !== 'number' ||
        !Number.isFinite(ci.lower) || !Number.isFinite(ci.upper)) {
      return 'unavailable';
    }
    if (ci.upper < -RATE_EPS) return 'losing';
    if (ci.lower > RATE_EPS) return 'gaining';
    return 'unclear';
  };

  const c14 = classify(trend14);
  const c30 = classify(trend30);
  const fluidNote = 'Short-term scale changes may include water and glycogen shifts rather than tissue change alone.';

  if (c14 === 'unavailable' && c30 === 'unavailable') {
    return {
      direction: 'insufficient',
      headline: 'Not enough recent weight data for a trend conclusion.',
      summary: 'Record at least 3 weight entries over a 14- or 30-day window to estimate weekly change and confidence intervals.',
      fluidNote,
      classification14: c14,
      classification30: c30
    };
  }

  let direction = 'none';
  let headline = 'No clear weight trend.';
  let summary = '';

  const s14 = c14 !== 'unavailable'
    ? `14-day rate is ${fmtRate(trend14.ratePerWeek)} (95% CI ${fmtCi(trend14.confidenceInterval95)})`
    : null;
  const s30 = c30 !== 'unavailable'
    ? `30-day rate is ${fmtRate(trend30.ratePerWeek)} (95% CI ${fmtCi(trend30.confidenceInterval95)})`
    : null;

  if (c14 === 'losing' && (c30 === 'losing' || c30 === 'unavailable')) {
    direction = 'losing';
    headline = c30 === 'losing' ? 'Weight is trending down across 14 and 30 days.' : 'Weight is trending down over 14 days.';
    summary = c30 === 'losing'
      ? `Both intervals exclude zero: the ${s14}, and the ${s30}.`
      : `The 95% interval excludes zero: the ${s14}.`;
  } else if (c14 === 'gaining' && (c30 === 'gaining' || c30 === 'unavailable')) {
    direction = 'gaining';
    headline = c30 === 'gaining' ? 'Weight is trending up across 14 and 30 days.' : 'Weight is trending up over 14 days.';
    summary = c30 === 'gaining'
      ? `Both intervals exclude zero: the ${s14}, and the ${s30}.`
      : `The 95% interval excludes zero: the ${s14}.`;
  } else if (c14 === 'unclear' && (c30 === 'unclear' || c30 === 'unavailable')) {
    direction = 'none';
    headline = 'No clear weight trend.';
    summary = c30 === 'unclear'
      ? `Both the 14-day and 30-day 95% intervals include zero (${s14}; ${s30}), so there is no clear trend.`
      : `The ${s14}, which includes zero, so there is no clear trend.`;
  } else if (c14 === 'losing' && c30 === 'unclear') {
    direction = 'losing_14d';
    headline = '14-day trend is downward, while the 30-day window shows no clear trend.';
    summary = `Over 14 days the interval excludes zero (${s14}), while over 30 days the interval includes zero (${s30}).`;
  } else if (c14 === 'gaining' && c30 === 'unclear') {
    direction = 'gaining_14d';
    headline = '14-day trend is upward, while the 30-day window shows no clear trend.';
    summary = `Over 14 days the interval excludes zero (${s14}), while over 30 days the interval includes zero (${s30}).`;
  } else if (c14 === 'unclear' && (c30 === 'losing' || c30 === 'gaining')) {
    direction = c30 === 'losing' ? 'none_14d_losing_30d' : 'none_14d_gaining_30d';
    const dirWord = c30 === 'losing' ? 'downward' : 'upward';
    headline = `No clear 14-day trend; 30-day trend is ${dirWord}.`;
    summary = `The ${s14}, whose 95% interval includes zero (no clear short-term trend), whereas the ${s30}, whose 95% interval excludes zero.`;
  } else if (c14 !== 'unavailable' && c30 !== 'unavailable') {
    direction = 'mixed';
    headline = 'No consistent direction across 14- and 30-day windows.';
    const d14 = c14 === 'losing' ? 'downward' : 'upward';
    const d30 = c30 === 'losing' ? 'downward' : 'upward';
    summary = `The 14-day window points ${d14} (${s14}), while the 30-day window points ${d30} (${s30}).`;
  } else {
    // Only 30-day window has >= 3 points
    if (c30 === 'losing') {
      direction = 'losing';
      headline = 'Weight is trending down over 30 days.';
      summary = `The ${s30}, with the 95% interval entirely below zero.`;
    } else if (c30 === 'gaining') {
      direction = 'gaining';
      headline = 'Weight is trending up over 30 days.';
      summary = `The ${s30}, with the 95% interval entirely above zero.`;
    } else {
      direction = 'none';
      headline = 'No clear 30-day weight trend.';
      summary = `The ${s30}, which includes zero, so there is no clear trend.`;
    }
  }

  return {
    direction,
    headline,
    summary,
    fluidNote,
    classification14: c14,
    classification30: c30
  };
}

