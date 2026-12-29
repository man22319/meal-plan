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
