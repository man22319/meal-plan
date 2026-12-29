// ══════════════════════════════════════════
// FORMATTERS UNIT TESTS — Pure Daily Summary Tests
// ══════════════════════════════════════════

import {
  formatPercent,
  formatCalorieDeviation,
  formatMacroDeviation,
  formatDeltaJ,
  formatDateMMDDYYYY,
  formatDateLongWithWeekday,
  formatTime12h,
  formatDateTime12h,
  formatDateTimeLong12h
} from '../src/core/formatters.js';
import {
  formatDailySummary,
  formatWeightAndNutritionSummary,
  formatWeightTrendAndHistorySummary,
  formatNutritionalTrendSummary,
  formatNutritionalSummary,
  formatNutritionalTrendComparison
} from '../src/core/reportFormatters.js';
import { solveModel } from '../src/solver/solver.js';
import { addCustomFood } from '../src/core/customFoods.js';
import { state, DEFAULT_TARGETS, DEFAULT_MEALS, DEFAULT_INGREDIENTS } from '../src/core/state.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
if (typeof global.solver === 'undefined') {
  const vendorSolverPath = path.resolve(__dirname, '../src/vendor/solver.js');
  const vendorCode = fs.readFileSync(vendorSolverPath, 'utf8');
  const solverSandbox = {};
  const initSolver = new Function('window', 'self', 'exports', 'module', vendorCode);
  initSolver(solverSandbox, solverSandbox, undefined, undefined);
  global.solver = solverSandbox.solver;
}

let failed = 0;
function assert(name, condition, details = '') {
  if (condition) {
    console.log(`[PASS] ${name}`);
  } else {
    console.error(`[FAIL] ${name} ${details ? `— ${details}` : ''}`);
    failed++;
  }
}

console.log('═══════════════════════════════════════════════════════════════════');
console.log(' RUNNING FORMATTERS & DAILY SUMMARY TEST SUITE                     ');
console.log('═══════════════════════════════════════════════════════════════════\n');

// ── TEST A: Basic Summary ──
{
  const mockTargets = {
    calories: 2335,
    protein: 151,
    carbs: 291,
    fat: 62
  };

  const mockResult = {
    totals: {
      calories: 2304,
      protein: 151.0,
      carbs: 291.0,
      fat: 58.1
    },
    deviations: {
      calories: { absolute: -31, percentage: -1.3 },
      protein: { absolute: 0.0, percentage: 0.0 },
      carbs: { absolute: 0.0, percentage: 0.0 },
      fat: { absolute: -3.9, percentage: -6.2 }
    },
    mealResults: [
      {
        name: 'Breakfast',
        items: [
          {
            name: 'Chicken',
            servings: 1.00,
            quantity: 100,
            unit: 'g',
            calories: 165,
            protein: 31,
            carbs: 0,
            fat: 3.6
          },
          {
            name: 'Yuca',
            servings: 1.50,
            quantity: 154.5,
            unit: 'g',
            calories: 270,
            protein: 4.5,
            carbs: 63,
            fat: 0
          }
        ]
      }
    ]
  };

  const text = formatDailySummary(mockResult, mockTargets);

  assert('Test A: Starts with DAILY SUMMARY header', text.startsWith('DAILY SUMMARY\n\n'));
  assert('Test A: Formats calories with actual, target, and negative deviation',
    text.includes('Calories: 2304 / 2335 kcal (-31 kcal, -1.3%)'), `Output:\n${text}`);
  assert('Test A: Formats protein with 1 decimal actual and zero deviation',
    text.includes('Protein: 151.0 / 151 g (0.0 g, 0.0%)'), `Output:\n${text}`);
  assert('Test A: Formats carbs with 1 decimal actual and zero deviation',
    text.includes('Carbs: 291.0 / 291 g (0.0 g, 0.0%)'), `Output:\n${text}`);
  assert('Test A: Formats fat with 1 decimal actual and negative deviation',
    text.includes('Fat: 58.1 / 62 g (-3.9 g, -6.2%)'), `Output:\n${text}`);
}

// ── TEST B: Negative, Positive, and Zero Deviations ──
{
  const targets = { calories: 2000, protein: 150, carbs: 200, fat: 50 };

  // Case 1: Positive deviations (actual > target)
  const posResult = {
    totals: { calories: 2050, protein: 155.0, carbs: 210.0, fat: 55.0 },
    mealResults: []
  };
  const posText = formatDailySummary(posResult, targets);
  assert('Test B: Positive calorie deviation has + sign',
    posText.includes('Calories: 2050 / 2000 kcal (+50 kcal, +2.5%)'), `Got:\n${posText}`);
  assert('Test B: Positive macro deviation has + sign',
    posText.includes('Protein: 155.0 / 150 g (+5.0 g, +3.3%)'), `Got:\n${posText}`);

  // Case 2: Exact target match (actual = target)
  const exactResult = {
    totals: { calories: 2000, protein: 150.0, carbs: 200.0, fat: 50.0 },
    mealResults: []
  };
  const exactText = formatDailySummary(exactResult, targets);
  assert('Test B: Zero calorie deviation has no sign prefix',
    exactText.includes('Calories: 2000 / 2000 kcal (0 kcal, 0.0%)'), `Got:\n${exactText}`);
  assert('Test B: Zero macro deviation has 0.0 g and 0.0%',
    exactText.includes('Protein: 150.0 / 150 g (0.0 g, 0.0%)'), `Got:\n${exactText}`);

  // Case 3: Negative deviations (actual < target)
  const negResult = {
    totals: { calories: 1950, protein: 145.0, carbs: 190.0, fat: 45.0 },
    mealResults: []
  };
  const negText = formatDailySummary(negResult, targets);
  assert('Test B: Negative calorie deviation has - sign',
    negText.includes('Calories: 1950 / 2000 kcal (-50 kcal, -2.5%)'), `Got:\n${negText}`);
  assert('Test B: Negative macro deviation has - sign',
    negText.includes('Fat: 45.0 / 50 g (-5.0 g, -10.0%)'), `Got:\n${negText}`);
}

// ── TEST C: Meal Ordering ──
{
  const mockResult = {
    totals: { calories: 2000, protein: 150, carbs: 200, fat: 50 },
    mealResults: [
      { name: 'Breakfast', items: [{ name: 'Eggs', servings: 2, quantity: 100, unit: 'g', calories: 144, protein: 12.6, carbs: 0.8, fat: 9.6 }] },
      { name: 'Lunch', items: [{ name: 'Chicken', servings: 1, quantity: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6 }] },
      { name: 'Snack', items: [{ name: 'Whole Milk', servings: 1, quantity: 240, unit: 'mL', calories: 150, protein: 8, carbs: 12, fat: 8 }] },
      { name: 'Dinner', items: [{ name: 'Tuna', servings: 1.5, quantity: 150, unit: 'g', calories: 195, protein: 42, carbs: 0, fat: 1.5 }] }
    ]
  };

  const text = formatDailySummary(mockResult, { calories: 2000, protein: 150, carbs: 200, fat: 50 });
  const breakfastIdx = text.indexOf('BREAKFAST');
  const lunchIdx = text.indexOf('LUNCH');
  const snackIdx = text.indexOf('SNACK');
  const dinnerIdx = text.indexOf('DINNER');

  assert('Test C: All meal headers present in uppercase',
    breakfastIdx !== -1 && lunchIdx !== -1 && snackIdx !== -1 && dinnerIdx !== -1);
  assert('Test C: Meals preserve exact order',
    breakfastIdx < lunchIdx && lunchIdx < snackIdx && snackIdx < dinnerIdx);
}

// ── TEST D: Ingredient Formatting & Precision ──
{
  const mockResult = {
    totals: { calories: 1000, protein: 50, carbs: 100, fat: 20 },
    mealResults: [
      {
        name: 'Breakfast',
        items: [
          {
            name: 'Chicken',
            servings: 1.00,
            quantity: 100,
            unit: 'g',
            calories: 165,
            protein: 31,
            carbs: 0,
            fat: 3.6
          },
          {
            name: 'Yuca',
            servings: 1.50,
            quantity: 154.5,
            unit: 'g',
            calories: 270,
            protein: 4.5,
            carbs: 63,
            fat: 0
          },
          {
            name: 'Whole Milk',
            servings: 0.50,
            quantity: 120,
            unit: 'mL',
            calories: 75,
            protein: 4,
            carbs: 6,
            fat: 4
          }
        ]
      }
    ]
  };

  const text = formatDailySummary(mockResult, { calories: 1000, protein: 50, carbs: 100, fat: 20 });

  assert('Test D: 1.00 serving singular format',
    text.includes('Chicken — 1.00 serving (100 g) — 165 kcal — 31P / 0C / 3.6F'), `Got:\n${text}`);
  assert('Test D: 1.50 servings plural format with decimal quantity and macros',
    text.includes('Yuca — 1.50 servings (154.5 g) — 270 kcal — 4.5P / 63C / 0F'), `Got:\n${text}`);
  assert('Test D: 0.50 servings plural format with mL unit',
    text.includes('Whole Milk — 0.50 servings (120 mL) — 75 kcal — 4P / 6C / 4F'), `Got:\n${text}`);
}

// ── TEST E: Actual / EATEN Quantities ──
{
  // Scenario 1: Item where planned = 2.00 serv (200 g), actual = 1.30 serv (130 g)
  const actualItem = {
    name: 'Chicken',
    plannedQuantity: 200,
    actualQuantity: 130,
    quantity: 130,
    servings: 1.30,
    unit: 'g',
    calories: 214.5, // 1.3 * 165
    protein: 40.3,   // 1.3 * 31
    carbs: 0,        // 1.3 * 0
    fat: 4.68,       // 1.3 * 3.6
    isActual: true,
    isEaten: false
  };

  const mockResult = {
    totals: { calories: 215, protein: 40.3, carbs: 0, fat: 4.7 },
    mealResults: [
      {
        name: 'Lunch',
        items: [actualItem]
      }
    ]
  };

  const text = formatDailySummary(mockResult, { calories: 215, protein: 40, carbs: 0, fat: 5 });

  assert('Test E: Formatter outputs actual quantity (130 g) and actual servings (1.30 servings)',
    text.includes('Chicken — 1.30 servings (130 g) — 215 kcal — 40.3P / 0C / 4.7F'), `Got:\n${text}`);
  assert('Test E: Formatter does not mention planned quantity in plain-text output',
    !text.includes('200 g') && !text.includes('2.00 serving'));

  // Scenario 2: Item where planned == actual (2.00 serv, 200 g)
  const exactItem = {
    name: 'Chicken',
    plannedQuantity: 200,
    actualQuantity: 200,
    quantity: 200,
    servings: 2.00,
    unit: 'g',
    calories: 330,
    protein: 62,
    carbs: 0,
    fat: 7.2,
    isActual: true,
    isEaten: true
  };

  const exactResult = {
    totals: { calories: 330, protein: 62, carbs: 0, fat: 7.2 },
    mealResults: [{ name: 'Dinner', items: [exactItem] }]
  };

  const exactText = formatDailySummary(exactResult, { calories: 330, protein: 62, carbs: 0, fat: 7 });
  assert('Test E: Planned equals actual formatted consistently',
    exactText.includes('Chicken — 2.00 servings (200 g) — 330 kcal — 62P / 0C / 7.2F'), `Got:\n${exactText}`);
}

// ── TEST F: Empty Meal / Zero-Result Edge Cases ──
{
  assert('Test F: Null result returns empty string', formatDailySummary(null) === '');
  assert('Test F: Undefined result returns empty string', formatDailySummary(undefined) === '');
  assert('Test F: Empty object result returns summary header without crashing',
    formatDailySummary({}).includes('DAILY SUMMARY'));

  const emptyMealResult = {
    totals: { calories: 0, protein: 0, carbs: 0, fat: 0 },
    mealResults: [
      { name: 'Breakfast', items: [] },
      { name: 'Lunch', items: null }
    ]
  };

  const emptyText = formatDailySummary(emptyMealResult, { calories: 2000, protein: 150, carbs: 200, fat: 50 });
  assert('Test F: Empty meal results render meal headers without throwing',
    emptyText.includes('BREAKFAST') && emptyText.includes('LUNCH'));
}

// ── TEST G: Zero and Sub-Threshold Percentage Formatting (No -0.0%) ──
{
  // formatPercent edge cases
  assert('Test G: formatPercent(0) is "0.0%"', formatPercent(0) === '0.0%');
  assert('Test G: formatPercent(-0) is "0.0%"', formatPercent(-0) === '0.0%');
  assert('Test G: formatPercent(-0.04) rounds to "0.0%" (no negative)', formatPercent(-0.04) === '0.0%');
  assert('Test G: formatPercent(0.04) rounds to "0.0%"', formatPercent(0.04) === '0.0%');
  assert('Test G: formatPercent(-0.0001) is "0.0%"', formatPercent(-0.0001) === '0.0%');
  assert('Test G: formatPercent(-0.04, 1, true) is "0.0%" (no sign prefix on zero)', formatPercent(-0.04, 1, true) === '0.0%');
  assert('Test G: formatPercent(0.04, 1, true) is "0.0%" (no + prefix on zero)', formatPercent(0.04, 1, true) === '0.0%');
  assert('Test G: formatPercent(-1.5, 1, true) is "-1.5%"', formatPercent(-1.5, 1, true) === '-1.5%');
  assert('Test G: formatPercent(1.5, 1, true) is "+1.5%"', formatPercent(1.5, 1, true) === '+1.5%');
  assert('Test G: formatPercent(-1.5, 1, false) is "-1.5%"', formatPercent(-1.5, 1, false) === '-1.5%');
  assert('Test G: formatPercent(1.5, 1, false) is "1.5%"', formatPercent(1.5, 1, false) === '1.5%');
  assert('Test G: formatPercent(-0.004, 2) is "0.00%"', formatPercent(-0.004, 2) === '0.00%');

  // formatCalorieDeviation sub-threshold edge cases
  assert('Test G: Calorie deviation with negative fraction does not show -0.0%',
    formatCalorieDeviation(-1, -0.033) === '(-1 kcal, 0.0%)');
  assert('Test G: Calorie deviation with positive fraction does not show +0.0%',
    formatCalorieDeviation(1, 0.033) === '(+1 kcal, 0.0%)');

  // formatMacroDeviation sub-threshold edge cases
  assert('Test G: Macro deviation with negative fraction does not show -0.0%',
    formatMacroDeviation(-0.1, -0.04) === '(-0.1 g, 0.0%)');
  assert('Test G: Macro deviation with positive fraction does not show +0.0%',
    formatMacroDeviation(0.1, 0.04) === '(+0.1 g, 0.0%)');

  // formatDailySummary end-to-end with near-zero percentage
  const nearZeroResult = {
    totals: { calories: 2499, protein: 149.9, carbs: 200, fat: 50 },
    mealResults: []
  };
  const summaryText = formatDailySummary(nearZeroResult, { calories: 2500, protein: 150, carbs: 200, fat: 50 });
  assert('Test G: Daily summary does not contain -0.0%', !summaryText.includes('-0.0%'), `Got:\n${summaryText}`);
  assert('Test G: Daily summary formats near-zero calorie deviation as (0.0%)',
    summaryText.includes('Calories: 2499 / 2500 kcal (-1 kcal, 0.0%)'), `Got:\n${summaryText}`);
}

// ── TEST H: Weight & Nutritional Trend Summary ──
{
  const weightHistory = {
    '2026-08-20': { weight: 187.0 },
    '2026-08-21': { weight: 186.5 },
    '2026-08-23': { weight: 185.8 },
    '2026-08-24': { weight: 185.4 },
    '2026-08-25': { weight: 184.3 }
  };

  const intakeHistory = {
    '2026-08-23': {
      totals: { calories: 2000, protein: 150, carbs: 200, fat: 50 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    },
    '2026-08-24': {
      totals: { calories: 2100, protein: 160, carbs: 210, fat: 55 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    },
    '2026-08-25': {
      totals: { calories: 2200, protein: 170, carbs: 220, fat: 60 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    }
  };

  const targets = { calories: 2000, protein: 150, carbs: 200, fat: 50 };

  // 1. Full data
  const fullText = formatWeightAndNutritionSummary({
    weightHistory,
    intakeHistory,
    targets,
    windowDays: 7,
    referenceDate: '2026-08-25'
  });

  assert('Test H: Contains header', fullText.includes('WEIGHT & NUTRITIONAL SUMMARY'));
  assert('Test H: Formats current weight', fullText.includes('Current:    184.3 lb'));
  assert('Test H: Formats 7-day avg weight', fullText.includes('7-Day Avg:  185.8 lb'));
  assert('Test H: Formats 14-day avg weight', fullText.includes('14-Day Avg: 185.8 lb'));
  assert('Test H: Formats weight trend rate', fullText.includes('Rate:       -3.42 lb/wk'));
  assert('Test H: Contains nutritional statistics section header', fullText.includes('NUTRITIONAL STATISTICS  (n=3 logged days, all history)'));
  assert('Test H: Formats calories with mean, SD, and target deviation',
    fullText.includes('mean=2,100 kcal') && fullText.includes('SD=100 kcal') && fullText.includes('diff=+100 kcal') && fullText.includes('%diff=+5.00%'));
  assert('Test H: Formats carbs with mean, SD, and target deviation',
    fullText.includes('mean=210.0 g') && fullText.includes('SD=10.0 g') && fullText.includes('diff=+10.0 g') && fullText.includes('%diff=+5.00%'));
  assert('Test H: Formats fat with mean, SD, and target deviation',
    fullText.includes('mean=55.0 g') && fullText.includes('SD=5.0 g') && fullText.includes('diff=+5.0 g') && fullText.includes('%diff=+10.00%'));
  assert('Test H: Formats protein with mean, SD, and target deviation',
    fullText.includes('mean=160.0 g') && fullText.includes('SD=10.0 g') && fullText.includes('diff=+10.0 g') && fullText.includes('%diff=+6.67%'));
  assert('Test H: Formats macro split lines',
    fullText.includes('Carbs (4 kcal/g)') && fullText.includes('(42.5%)') &&
    fullText.includes('Fat (9 kcal/g)') && fullText.includes('(25.1%)') &&
    fullText.includes('Protein (4 kcal/g)') && fullText.includes('(32.4%)'));

  // 2. Empty data handling
  const emptyText = formatWeightAndNutritionSummary({
    weightHistory: {},
    intakeHistory: {},
    referenceDate: '2026-08-25'
  });
  assert('Test H: Empty weight displays dash', emptyText.includes('Current:    —') && emptyText.includes('7-Day Avg:  —') && emptyText.includes('Rate:       —'));
  assert('Test H: Empty intake displays notice', emptyText.includes('No intake snapshots recorded.'));

  // 3. Default options call
  const defaultText = formatWeightAndNutritionSummary();
  assert('Test H: Calling with no arguments does not crash', typeof defaultText === 'string' && defaultText.includes('WEIGHT & NUTRITIONAL SUMMARY'));
}

// ── TEST I: Copy Weight Trend & Tab-Separated Longitudinal History ──
{
  const weightHistory = {
    '2026-08-20': { weight: 187.0 },
    '2026-08-21': { weight: 186.5 },
    '2026-08-23': { weight: 185.8 },
    '2026-08-24': { weight: 185.4 },
    '2026-08-25': { weight: 184.3 }
  };

  const intakeHistory = {
    '2026-08-23': {
      totals: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    },
    '2026-08-24': {
      totals: { calories: 2100, protein: 160, carbs: 210, fat: 55 }
    },
    '2026-08-25': {
      totals: { calories: 2200, protein: 170, carbs: 220, fat: 60 }
    }
  };

  // 1. Full data export
  const trendText = formatWeightTrendAndHistorySummary({
    weightHistory,
    intakeHistory,
    referenceDate: '2026-08-25',
    windowDays: 14
  });

  assert('Test I: Starts with WEIGHT TREND section', trendText.includes('WEIGHT TREND'));
  assert('Test I: Formats weight slope', trendText.includes('Weight slope: −3.42 lb/week'));
  assert('Test I: Formats observation count n = 5', trendText.includes('n = 5'));
  assert('Test I: Formats HAC bandwidth', trendText.includes('HAC bandwidth = 2'));
  assert('Test I: Formats small-sample diagnostic label', trendText.includes('Small-sample HAC estimate'));
  assert('Test I: Formats HAC SE', trendText.includes('HAC SE = 0.29 lb/week'));
  assert('Test I: Formats 95% CI', trendText.includes('95% CI = −4.34 to −2.50 lb/week'));
  assert('Test I: Includes slope sensitivity section', trendText.includes('Slope sensitivity:'));
  assert('Test I: Formats LOO range', trendText.includes('LOO range:'));
  assert('Test I: Formats without latest slope', trendText.includes('Without latest:    −2.73 lb/week'));
  assert('Test I: Includes neutral disclaimer', trendText.includes('Observed weight slope: −3.42 lb/week.'));
  assert('Test I: Includes degrees of freedom', trendText.includes('Degrees of freedom: 3'));
  assert('Test I: Includes LONGITUDINAL HISTORY section', trendText.includes('LONGITUDINAL HISTORY\n5 DAYS'));
  assert('Test I: Includes tab-separated table header', trendText.includes('DATE\tWEIGHT (LB)\tKCAL\tPROTEIN\tCARBS\tFAT'));
  assert('Test I: Formats full row with tab separation', trendText.includes('08/25/2026\t184.3\t2200\t170.0g\t220.0g\t60.0g'));
  assert('Test I: Formats missing intake row with dashes', trendText.includes('08/20/2026\t187.0\t—\t—\t—\t—'));

  // 2. Insufficient data (< 3 observations)
  const insufficientText = formatWeightTrendAndHistorySummary({
    weightHistory: {
      '2026-08-24': { weight: 185.0 },
      '2026-08-25': { weight: 184.3 }
    },
    intakeHistory: {},
    referenceDate: '2026-08-25'
  });

  assert('Test I: Insufficient data shows unavailable rate', insufficientText.includes('Estimated rate: unavailable'));
  assert('Test I: Insufficient data gives reason', insufficientText.includes('Reason: insufficient weight observations'));
  assert('Test I: Insufficient data shows observations count n = 2', insufficientText.includes('Observations: n = 2'));
  assert('Test I: Insufficient data shows minimum required: 3', insufficientText.includes('Minimum required: 3'));
  assert('Test I: Insufficient data still includes longitudinal history table', insufficientText.includes('LONGITUDINAL HISTORY\n2 DAYS'));
  assert('Test I: Insufficient data contains no NaN or undefined', !insufficientText.includes('NaN') && !insufficientText.includes('undefined'));
}

// ── TEST J: formatDeltaJ Presentation Rules ──
{
  // Exact zero -> neutral display
  assert('Test J: 0 displays neutral ≈ 0', formatDeltaJ(0) === '≈ 0');
  assert('Test J: null/undefined displays neutral ≈ 0', formatDeltaJ(null) === '≈ 0' && formatDeltaJ(undefined) === '≈ 0');

  // Floating-point noise (< 1e-6) -> neutral display
  assert('Test J: 1e-7 floating-point noise displays ≈ 0', formatDeltaJ(1e-7) === '≈ 0');
  assert('Test J: -1e-7 floating-point noise displays ≈ 0', formatDeltaJ(-1e-7) === '≈ 0');

  // Below presentation threshold (< 0.005) -> neutral display
  assert('Test J: +0.001 displays ≈ 0', formatDeltaJ(0.001) === '≈ 0');
  assert('Test J: -0.001 displays ≈ 0', formatDeltaJ(-0.001) === '≈ 0');
  assert('Test J: +0.0049 displays ≈ 0', formatDeltaJ(0.0049) === '≈ 0');

  // Non-zero delta with 0% scorePct -> suppressed to ≈ 0 (no misleading "+0.001 ΔJ (0%)")
  assert('Test J: Non-zero delta with 0% scorePct displays ≈ 0', formatDeltaJ(0.001, 0) === '≈ 0');
  assert('Test J: Threshold delta with 0% scorePct displays ≈ 0', formatDeltaJ(0.006, 0) === '≈ 0');
  assert('Test J: String "0%" scorePct displays ≈ 0', formatDeltaJ(0.006, '0%') === '≈ 0');

  // Threshold boundary (>= 0.005) with meaningful percentage
  assert('Test J: Boundary 0.005 with 5% formats readable positive change', formatDeltaJ(0.005, 5) === '+0.005 ΔJ (5%)');

  // Meaningful positive delta
  assert('Test J: Meaningful positive delta formats sign, 3 decimals and score', formatDeltaJ(0.05, 12) === '+0.050 ΔJ (12%)');
  assert('Test J: Meaningful positive delta without scorePct formats correctly', formatDeltaJ(0.05) === '+0.050 ΔJ');

  // Meaningful negative delta
  assert('Test J: Meaningful negative delta formats negative sign and score', formatDeltaJ(-0.05, 12) === '-0.050 ΔJ (12%)');
  assert('Test J: Meaningful negative delta without scorePct formats correctly', formatDeltaJ(-0.05) === '-0.050 ΔJ');
}

// ── TEST K: formatNutritionalTrendComparison Formatting ──
{
  const mockTrend = {
    calendarDays: 7,
    windows: {
      currentStart: '2026-09-14',
      currentEnd: '2026-09-20',
      previousStart: '2026-09-07',
      previousEnd: '2026-09-13',
      calendarDays: 7
    },
    current: {
      startDate: '2026-09-14',
      endDate: '2026-09-20',
      loggedDays: 6,
      stats: {
        calories: { mean: 2200 },
        protein: { mean: 160 },
        carbs: { mean: 220 },
        fat: { mean: 60 }
      }
    },
    previous: {
      startDate: '2026-09-07',
      endDate: '2026-09-13',
      loggedDays: 7,
      stats: {
        calories: { mean: 2000 },
        protein: { mean: 150 },
        carbs: { mean: 200 },
        fat: { mean: 55 }
      }
    },
    deltas: {
      calories: { deltaMean: 200, percentChange: 10 },
      protein: { deltaMean: 10, percentChange: 6.7 },
      carbs: { deltaMean: 20, percentChange: 10 },
      fat: { deltaMean: 5, percentChange: 9.1 }
    }
  };

  const text = formatNutritionalTrendComparison(mockTrend);
  assert('Test K: Starts with 7-DAY COMPARISON', text.includes('7-DAY COMPARISON'));
  assert('Test K: Reports current window dates and 6 logged days', text.includes('Current:  09/14/2026 to 09/20/2026 (6 logged days)'));
  assert('Test K: Reports previous window dates and 7 logged days', text.includes('Previous: 09/07/2026 to 09/13/2026 (7 logged days)'));
  assert('Test K: Distinguishes calendar span from observation count (no 6/7 fraction)', !text.includes('6/7'));
  assert('Test K: Formats calorie delta with mean and percent', text.includes('+200.0 kcal (+10.0%)'));
}

// ── TEST L: formatNutritionalTrendSummary Comprehensive Output ──
{
  const intakeHistory = {
    // Current 7-day window (2026-08-19 to 2026-08-25)
    '2026-08-23': {
      totals: { calories: 2000, protein: 150, carbs: 200, fat: 50 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    },
    '2026-08-24': {
      totals: { calories: 2100, protein: 160, carbs: 210, fat: 55 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    },
    '2026-08-25': {
      totals: { calories: 2200, protein: 170, carbs: 220, fat: 60 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    },
    // Previous 7-day window (2026-08-12 to 2026-08-18)
    '2026-08-15': {
      totals: { calories: 1900, protein: 140, carbs: 190, fat: 45 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    },
    '2026-08-16': {
      totals: { calories: 1950, protein: 145, carbs: 195, fat: 50 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    }
  };

  const targets = { calories: 2000, protein: 150, carbs: 200, fat: 50 };

  // 1. Full 7-Day Window Summary
  const summary7 = formatNutritionalTrendSummary({
    intakeHistory,
    targets,
    windowDays: 7,
    referenceDate: '2026-08-25'
  });

  assert('Test L: Header is NUTRITIONAL TREND SUMMARY', summary7.includes('NUTRITIONAL TREND SUMMARY'));
  assert('Test L: States 7-day calendar window with 3 logged days', summary7.includes('7-day calendar window · 3 logged days'));
  assert('Test L: Does not produce misleading fraction notation (no 3/7)', !summary7.includes('3/7'));
  assert('Test L: Formats calories with mean, median, SD, range, target, diff, %diff',
    summary7.includes('mean=2,100 kcal') && summary7.includes('median=2,100 kcal') &&
    summary7.includes('SD=100 kcal') && summary7.includes('range=2,000–2,200 kcal') &&
    summary7.includes('target=2,000 kcal') && summary7.includes('diff=+100 kcal') &&
    summary7.includes('%diff=+5.00%'));
  assert('Test L: Includes energy balance heuristic calculation',
    summary7.includes('Theoretical weight change: +0.20 lb/week') &&
    summary7.includes('theoretical 3,500 kcal/lb equivalence'));
  assert('Test L: Includes macro statistics for carbs, fat, protein',
    summary7.includes('mean=210.0 g') && summary7.includes('mean=55.0 g') && summary7.includes('mean=160.0 g'));
  assert('Test L: Includes macro calorie split block',
    summary7.includes('MACRO CALORIE SPLIT (based on mean intakes)') &&
    summary7.includes('Carbs (4 kcal/g)') && summary7.includes('Fat (9 kcal/g)') &&
    summary7.includes('Protein (4 kcal/g)'));
  assert('Test L: Includes aligned comparison window trend',
    summary7.includes('TREND COMPARISON (7-DAY ALIGNED WINDOWS)') &&
    summary7.includes('7-DAY COMPARISON') &&
    summary7.includes('Current:  08/19/2026 to 08/25/2026 (3 logged days)') &&
    summary7.includes('Previous: 08/12/2026 to 08/18/2026 (2 logged days)'));
  assert('Test L: Comparison section includes deltaMean and percentChange',
    summary7.includes('+175.0 kcal (+9.1%)'));
  assert('Test L: Includes tab-separated statistical breakdown table',
    summary7.includes('STATISTICAL BREAKDOWN (7-day window · 3 logged days)') &&
    summary7.includes('METRIC\tMEAN\tSD (±)\tMEDIAN\tMIN–MAX\tTARGET\t% DIFF\tN') &&
    summary7.includes('CALORIES\t2,100 kcal\t±100\t2,100 kcal\t2,000–2,200 kcal\t2,000 kcal\t+5.0%\t3'));
  assert('Test L: Output contains no NaN or undefined',
    !summary7.includes('NaN') && !summary7.includes('undefined'));

  // 2. 14-Day Window Summary
  const summary14 = formatNutritionalTrendSummary({
    intakeHistory,
    targets,
    windowDays: 14,
    referenceDate: '2026-08-25'
  });
  assert('Test L: 14-day window reports 5 logged days',
    summary14.includes('14-day calendar window · 5 logged days') || summary14.includes('14-day window · 5 logged days'));
  assert('Test L: 14-day window comparison references 14-day windows',
    summary14.includes('14-DAY COMPARISON'));

  // 3. Single observation day (n=1) edge case
  const singleObsHistory = {
    '2026-08-25': {
      totals: { calories: 2000, protein: 150, carbs: 200, fat: 50 },
      targets: { calories: 2000, protein: 150, carbs: 200, fat: 50 }
    }
  };
  const summarySingle = formatNutritionalTrendSummary({
    intakeHistory: singleObsHistory,
    targets,
    windowDays: 7,
    referenceDate: '2026-08-25'
  });
  assert('Test L: Single obs formats SD as dash', summarySingle.includes('SD=— kcal'));
  assert('Test L: Single obs table row has SD as dash', summarySingle.includes('CALORIES\t2,000 kcal\t—\t2,000 kcal'));
  assert('Test L: Single obs contains no NaN or undefined', !summarySingle.includes('NaN') && !summarySingle.includes('undefined'));

  // 4. Empty intake history handling
  const emptySummary = formatNutritionalTrendSummary({
    intakeHistory: {},
    targets,
    windowDays: 7,
    referenceDate: '2026-08-25'
  });
  assert('Test L: Empty history shows notice', emptySummary.includes('No intake snapshots recorded in this period.'));
  assert('Test L: Empty history displays 0 logged days', emptySummary.includes('7-DAY WINDOW · 0 logged days'));
  assert('Test L: Empty history contains no NaN or undefined', !emptySummary.includes('NaN') && !emptySummary.includes('undefined'));

  // 5. Default options call without parameters
  const defaultSummary = formatNutritionalTrendSummary();
  assert('Test L: Calling formatNutritionalTrendSummary with no arguments does not throw',
    typeof defaultSummary === 'string' && defaultSummary.includes('NUTRITIONAL TREND SUMMARY'));

  // 6. formatNutritionalSummary alias
  assert('Test L: formatNutritionalSummary alias exists and is identical',
    formatNutritionalSummary === formatNutritionalTrendSummary);
}

// ── TEST M: formatDailySummary Meal-Level Accounting & Scope Reconciliation ──
{
  state.targets = JSON.parse(JSON.stringify(DEFAULT_TARGETS));
  state.meals = JSON.parse(JSON.stringify(DEFAULT_MEALS));
  state.ingredients = JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
  state.customFoods = [];
  state.actuals = {};
  state.eatenItems = {};

  addCustomFood({
    name: 'Lunch Salad',
    amount: 1,
    unit: 'bowl',
    calories: 300,
    protein: 20,
    carbs: 25,
    fat: 12,
    meal: 'Lunch'
  });

  const outcome = solveModel(state);
  const res = outcome.result;
  assert('Test M: Solver feasible for formatter test', outcome.feasible && Boolean(res));

  if (res) {
    const text3 = formatDailySummary(res, state.targets, state.customFoods);
    const text2 = formatDailySummary(res, state.targets);

    const lunch = res.mealResults[1];
    const dinner = res.mealResults[2];
    const lunchCal = Math.round(lunch.calories);
    const lunchTgt = Math.round(lunch.targetCalories);
    const lunchOpt = Math.round(lunch.optimizedTotals.calories);
    const lunchRem = Math.round(lunch.remainingTargetCalories);
    const dinnerCal = Math.round(dinner.calories);
    const dinnerTgt = Math.round(dinner.targetCalories);

    assert('Test M: Lunch Meal Total reconciles combined calories against full meal target',
      text3.includes(`Meal Total: ${lunchCal} / ${lunchTgt} kcal`), `Got:\n${text3}`);
    assert('Test M: Lunch explicitly labels optimized vs remaining target and custom calories',
      text3.includes(`Optimized: ${lunchOpt} / ${lunchRem} kcal · Custom: 300 kcal`), `Got:\n${text3}`);
    assert('Test M: Dinner without custom foods prints Meal Total without Optimized sub-line',
      text3.includes(`Meal Total: ${dinnerCal} / ${dinnerTgt} kcal`));
    assert('Test M: 2-arg formatDailySummary preserves meal and daily totals without double-counting',
      text2.includes(`Meal Total: ${lunchCal} / ${lunchTgt} kcal`) &&
      text2.includes(`Optimized: ${lunchOpt} / ${lunchRem} kcal · Custom: 300 kcal`) &&
      text2.includes(`TOTAL: ${Math.round(res.combinedTotals.calories)} kcal`) &&
      text3.includes('Custom · Lunch Salad — 1 bowl — 300 kcal'));
  }

  state.customFoods = [];
}

// ── TEST N: Date (MM/DD/YYYY) and 12-Hour Time (hh:mm AM/PM) Formatting ──
{
  assert('Test N: formatDateMMDDYYYY converts YYYY-MM-DD', formatDateMMDDYYYY('2026-12-05') === '12/05/2026');
  assert('Test N: formatDateMMDDYYYY handles Date instance', formatDateMMDDYYYY(new Date(2026, 0, 9, 15, 30)) === '01/09/2026');
  assert('Test N: formatTime12h converts midnight to 12:05 AM', formatTime12h('00:05') === '12:05 AM');
  assert('Test N: formatTime12h converts noon to 12:30 PM', formatTime12h('12:30') === '12:30 PM');
  assert('Test N: formatTime12h converts evening 17:45 to 05:45 PM', formatTime12h('17:45') === '05:45 PM');
  assert('Test N: formatDateTime12h formats MM/DD/YYYY hh:mm AM/PM',
    formatDateTime12h(new Date(2026, 11, 13, 17, 21)) === '12/13/2026 05:21 PM');
  assert('Test N: formatDateLongWithWeekday formats 2027-01-23 as January 23, 2027 (Saturday)',
    formatDateLongWithWeekday('2027-01-23') === 'January 23, 2027 (Saturday)');
  assert('Test N: formatDateLongWithWeekday formats 2027-01-25 as January 25, 2027 (Monday)',
    formatDateLongWithWeekday('2027-01-25') === 'January 25, 2027 (Monday)');
  assert('Test N: formatDateLongWithWeekday omits leading zero on day',
    formatDateLongWithWeekday('2026-12-05') === 'December 5, 2026 (Saturday)');
  assert('Test N: formatDateLongWithWeekday handles leap day accurately',
    formatDateLongWithWeekday('2024-02-29') === 'February 29, 2024 (Thursday)');
  assert('Test N: formatDateLongWithWeekday rejects invalid calendar date without rollover',
    formatDateLongWithWeekday('2027-02-30') === '2027-02-30');
  assert('Test N: formatDateLongWithWeekday handles Date instance using local calendar',
    formatDateLongWithWeekday(new Date(2026, 0, 9, 23, 55)) === 'January 9, 2026 (Friday)');
  assert('Test N: formatDateLongWithWeekday handles null/empty as em-dash',
    formatDateLongWithWeekday(null) === '—' && formatDateLongWithWeekday('') === '—');
  assert('Test N: formatDateTimeLong12h formats full date with weekday and 12h time',
    formatDateTimeLong12h(new Date(2026, 11, 13, 17, 21)) === 'December 13, 2026 (Sunday) 05:21 PM');
}


console.log('\n═══════════════════════════════════════════════════════════════════');
if (failed === 0) {
  console.log(' ALL FORMATTERS TESTS PASSED (0 failures)                         ');
} else {
  console.error(` FORMATTERS TESTS FAILED (${failed} failures)                     `);
  process.exitCode = 1;
}
console.log('═══════════════════════════════════════════════════════════════════\n');

export function runFormattersTests() {
  return failed === 0;
}
