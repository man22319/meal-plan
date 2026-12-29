// ══════════════════════════════════════════════════════════════════
// GRADUATED SEVERITY & WEEK-CONTEXT TEST SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

import {
  getIsoWeekBounds,
  parseDateToMs,
  formatDateStr,
  calculateIntakeStats,
  calculateAverageIntake,
  calculateNutritionalTrendComparison
} from '../src/core/stats.js';
import {
  DEFAULT_SEVERITY_CONFIG,
  DEFAULT_ADAPTIVE_CONFIG,
  validateSeverityThresholds,
  validateSeverityConfig,
  validateAdaptiveConfig,
  resolveNutrientSeverityConfig
} from '../src/core/severityConfig.js';
import { getWeekContext, shiftWeekDateKey } from '../src/core/weekContext.js';
import {
  violation,
  readSnapshotNutrientValue,
  computeAdaptiveTolerance,
  evaluateDailySeverity,
  evaluateWeeklyNutrientSeverity,
  evaluateWeeklyAllNutrients,
  resolveWeeklyComponentColorFlags,
  SEVERITY_LEVELS,
  SEVERITY_STATES,
  WEEKLY_LABELS
} from '../src/core/severity.js';
import { getDeviationColor, formatSignedDeviationPercent } from '../src/core/deviationColor.js';
import { formatNutrientEvaluation } from '../src/core/reportFormatters.js';
import { evaluateNutrientTarget } from '../src/core/nutrients.js';
import { state, SETTINGS_KEY } from '../src/core/state.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { ImportExport } from '../src/io/importExport.js';
import { addLocalCalendarDays, getLocalDateString } from '../src/core/stats.js';
import { UI } from '../src/ui/render.js';

const FIXTURE_DAYS = [
  '2026-12-14', // Mon (0)
  '2026-12-15', // Tue (1)
  '2026-12-16', // Wed (2)
  '2026-12-17', // Thu (3)
  '2026-12-18', // Fri (4)
  '2026-12-19', // Sat (5)
  '2026-12-20'  // Sun (6)
];

function makeHistory(entries, nutrient = 'calories', targets = null) {
  const history = {};
  for (const [dateKey, val] of Object.entries(entries)) {
    history[dateKey] = {
      date: dateKey,
      targets: targets ? { ...targets } : null,
      totals: {
        calories: null,
        protein: null,
        carbs: null,
        fat: null,
        fiber: null,
        sodium: null,
        potassium: null,
        [nutrient]: val
      }
    };
  }
  return history;
}

function approx(a, b, tol = 1e-2) {
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runSeverityTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING GRADUATED SEVERITY & WEEK-CONTEXT TEST SUITE              ');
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

  // ── 1. Confirm fixture week against getIsoWeekBounds ──
  test('Fixture week Mon 2026-12-14 to Sun 2026-12-20 matches getIsoWeekBounds()', () => {
    for (const d of FIXTURE_DAYS) {
      const b = getIsoWeekBounds(parseDateToMs(d));
      assert.strictEqual(b.weekStart, '2026-12-14');
      assert.strictEqual(b.weekEnd, '2026-12-20');
    }
  });

  // ── 2. Daily-only finalized previous day, both signs ──
  test('Daily finalized severity boundaries (both signs): 0.1, 1, 3, 5, 10, 20, 50, 100%', () => {
    const cases = [
      [0.1, 'none'],
      [1, 'none'],
      [3, 'none'],
      [5, 'minor'],
      [10, 'moderate'],
      [20, 'severe'],
      [50, 'severe'],
      [100, 'severe']
    ];
    for (const [pct, expected] of cases) {
      const pos = evaluateDailySeverity(100 + pct, 100, { isInProgress: false, nutrient: 'calories', mode: 'exact' });
      assert.strictEqual(pos.severity, expected, `+${pct}% expected ${expected}, got ${pos.severity}`);
      assert.ok(approx(pos.violationPct, pct, 1e-9));
      assert.strictEqual(pos.colored, expected !== 'none');

      const neg = evaluateDailySeverity(100 - pct, 100, { isInProgress: false, nutrient: 'calories', mode: 'exact' });
      assert.strictEqual(neg.severity, expected, `-${pct}% expected ${expected}, got ${neg.severity}`);
      assert.ok(approx(neg.violationPct, -pct, 1e-9));
      assert.strictEqual(neg.colored, expected !== 'none');
    }
  });

  // ── 3. Week context ──
  test('Week context: each weekday Mon..Sun gives k = 0..6; Sunday still current; next Mon is new week n=0', () => {
    FIXTURE_DAYS.forEach((dayKey, idx) => {
      const ctx = getWeekContext(dayKey);
      assert.strictEqual(ctx.weekStart, '2026-12-14');
      assert.strictEqual(ctx.weekEnd, '2026-12-20');
      assert.strictEqual(ctx.isCurrentWeek, true);
      assert.strictEqual(ctx.isPastWeek, false);
      assert.strictEqual(ctx.todayIndex, idx);
      assert.strictEqual(ctx.previousDayKeys.length, idx);
      assert.strictEqual(ctx.days[idx].status, 'today');
      for (let i = 0; i < idx; i++) assert.strictEqual(ctx.days[i].status, 'previous');
      for (let i = idx + 1; i < 7; i++) assert.strictEqual(ctx.days[i].status, 'future');
    });

    const nextMon = getWeekContext('2026-12-21');
    assert.strictEqual(nextMon.weekStart, '2026-12-21');
    assert.strictEqual(nextMon.weekEnd, '2026-12-27');
    assert.strictEqual(nextMon.todayIndex, 0);
    assert.strictEqual(nextMon.previousDayKeys.length, 0);

    const pastCtx = getWeekContext('2026-12-21', '2026-12-16');
    assert.strictEqual(pastCtx.isPastWeek, true);
    assert.strictEqual(pastCtx.isCurrentWeek, false);
    assert.strictEqual(pastCtx.todayIndex, null);
    assert.strictEqual(pastCtx.previousDayKeys.length, 7);
    assert.ok(pastCtx.days.every(d => d.status === 'previous'));
    assert.strictEqual(shiftWeekDateKey(nextMon, -1), '2026-12-14');
  });

  test('Week context: year-boundary week Mon 2026-12-28 to Sun 2027-01-03', () => {
    for (const d of ['2026-12-28', '2026-12-31', '2027-01-01', '2027-01-03']) {
      const ctx = getWeekContext(d);
      assert.strictEqual(ctx.weekStart, '2026-12-28');
      assert.strictEqual(ctx.weekEnd, '2027-01-03');
      assert.deepStrictEqual(ctx.dayKeys, [
        '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
        '2027-01-01', '2027-01-02', '2027-01-03'
      ]);
    }
  });

  test('Week context: DST-transition week Mon 2026-10-26 to Sun 2026-11-01 has 7 distinct keys', () => {
    const ctx = getWeekContext('2026-11-01');
    assert.strictEqual(ctx.weekStart, '2026-10-26');
    assert.strictEqual(ctx.weekEnd, '2026-11-01');
    assert.strictEqual(new Set(ctx.dayKeys).size, 7);
    assert.deepStrictEqual(ctx.dayKeys, [
      '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29',
      '2026-10-30', '2026-10-31', '2026-11-01'
    ]);
  });

  test('Week context: parity against getIsoWeekBounds() for every day of 2026', () => {
    let ms = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 365; i++) {
      const dateKey = formatDateStr(ms);
      const expected = getIsoWeekBounds(parseDateToMs(dateKey));
      const actual = getWeekContext(dateKey);
      assert.strictEqual(actual.weekStart, expected.weekStart, `Start mismatch on ${dateKey}`);
      assert.strictEqual(actual.weekEnd, expected.weekEnd, `End mismatch on ${dateKey}`);
      assert.strictEqual(actual.dayKeys.length, 7);
      assert.strictEqual(new Set(actual.dayKeys).size, 7);
      ms += 86400000;
    }
  });

  test('Rolling 7-day baseline regression (including week-boundary straddle)', () => {
    const h = {
      '2026-12-10': { date: '2026-12-10', targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 }, totals: { calories: 2100, protein: 155, carbs: 210, fat: 62, fiber: 30, sodium: 2000, potassium: 3200 } },
      '2026-12-12': { date: '2026-12-12', targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 }, totals: { calories: 1900, protein: 140, carbs: 190, fat: 58, fiber: 25, sodium: null, potassium: 3000 } },
      '2026-12-14': { date: '2026-12-14', targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 }, totals: { calories: 2200, protein: 160, carbs: 220, fat: 65, fiber: 28, sodium: 2400, potassium: 3500 } },
      '2026-12-16': { date: '2026-12-16', targets: { calories: 2000, protein: 150, carbs: 200, fat: 60 }, totals: { calories: 2000, protein: 150, carbs: 200, fat: 60, fiber: 0, sodium: 1800, potassium: 3400 } }
    };
    const fb = { calories: 2000, protein: 150, carbs: 200, fat: 60, fiber: 30, sodium: 2300, potassium: 3500 };
    const s = calculateIntakeStats(h, 7, '2026-12-16', fb);
    assert.strictEqual(s.distinctDays, 4);
    assert.strictEqual(s.windowDays, 7);
    assert.strictEqual(s.calories.mean, 2050);
    assert.strictEqual(s.calories.sd, 129.09944487358058);
    assert.strictEqual(s.calories.median, 2050);
    assert.strictEqual(s.calories.difference, 50);
    assert.strictEqual(s.calories.percentDifference, 2.5);
    assert.strictEqual(s.protein.mean, 151.25);
    assert.strictEqual(s.fiber.mean, 20.75);
    assert.strictEqual(s.sodium.n, 3);
    assert.strictEqual(s.sodium.mean, 2066.6666666666665);
    assert.strictEqual(s.potassium.mean, 3275);

    const avg = calculateAverageIntake(h, 7, '2026-12-16');
    assert.strictEqual(avg.count, 4);
    assert.strictEqual(avg.calories, 2050);
    assert.strictEqual(avg.sodium, 2066.6666666666665);

    const comp = calculateNutritionalTrendComparison(h, { windowDays: 7, referenceDate: '2026-12-16', fallbackTargets: { calories: 2000 } });
    assert.strictEqual(comp.windows.currentStart, '2026-12-10');
    assert.strictEqual(comp.windows.currentEnd, '2026-12-16');
    assert.strictEqual(comp.windows.previousStart, '2026-12-03');
    assert.strictEqual(comp.windows.previousEnd, '2026-12-09');
    assert.strictEqual(comp.current.stats.calories.mean, 2050);
  });

  // ── 4. Weekly scenarios T1..T11 ──
  const exactTargets = { calories: 100 };

  test('T1: Mon-Thu 112, Fri 105 -> D +5% minor; WTD +12% moderate; S P=109 (+9%) moderate; final moderate', () => {
    const h = makeHistory({ '2026-12-14': 112, '2026-12-15': 112, '2026-12-16': 112, '2026-12-17': 112, '2026-12-18': 105 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.daily.severity, 'minor');
    assert.ok(approx(r.daily.violationPct, 5));
    assert.strictEqual(r.wtd.severity, 'moderate');
    assert.ok(approx(r.wtd.violationPct, 12));
    assert.ok(approx(r.scenario.actual, 109));
    assert.ok(approx(r.scenario.violationPct, 9));
    assert.strictEqual(r.scenario.severity, 'moderate');
    assert.strictEqual(r.finalSeverity, 'moderate');
  });

  test('T2: Mon-Thu 100, Fri 105 -> D minor; WTD none; S P=102.14 (+2.1%) none; final minor', () => {
    const h = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100, '2026-12-17': 100, '2026-12-18': 105 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.daily.severity, 'minor');
    assert.strictEqual(r.wtd.severity, 'none');
    assert.ok(approx(r.scenario.actual, 102.142857, 1e-3));
    assert.ok(approx(r.scenario.violationPct, 2.142857, 1e-2));
    assert.strictEqual(r.scenario.severity, 'none');
    assert.strictEqual(r.finalSeverity, 'minor');
  });

  test('T3: Mon 150, Tue 100 -> n=1, weekly ineligible; final none', () => {
    const h = makeHistory({ '2026-12-14': 150, '2026-12-15': 100 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-15', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.n, 1);
    assert.strictEqual(r.wtd.eligible, false);
    assert.strictEqual(r.wtd.statusLabel, 'insufficient data (1 of 3)');
    assert.strictEqual(r.wtd.severityContribution, 'none');
    assert.strictEqual(r.scenario.eligible, false);
    assert.strictEqual(r.scenario.severityContribution, 'none');
    assert.strictEqual(r.finalSeverity, 'none');
  });

  test('T4: Mon 150, Tue-Thu 100, Fri 100 -> D none; WTD 112.5 moderate; S 107.14 moderate; final moderate', () => {
    const h = makeHistory({ '2026-12-14': 150, '2026-12-15': 100, '2026-12-16': 100, '2026-12-17': 100, '2026-12-18': 100 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.daily.severity, 'none');
    assert.ok(approx(r.wtd.actual, 112.5));
    assert.strictEqual(r.wtd.severity, 'moderate');
    assert.ok(approx(r.scenario.actual, 107.142857, 1e-3));
    assert.strictEqual(r.scenario.severity, 'moderate');
    assert.strictEqual(r.finalSeverity, 'moderate');
  });

  test('T5: Mon-Wed 110, Thu 110 -> D, WTD, S all moderate; final moderate (earliest day weekly can color)', () => {
    const h = makeHistory({ '2026-12-14': 110, '2026-12-15': 110, '2026-12-16': 110, '2026-12-17': 110 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-17', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.n, 3);
    assert.strictEqual(r.daily.severity, 'moderate');
    assert.strictEqual(r.wtd.severity, 'moderate');
    assert.strictEqual(r.scenario.severity, 'moderate');
    assert.strictEqual(r.finalSeverity, 'moderate');
  });

  test('T6: Mon-Thu 105, Fri 105 -> D, WTD, S all minor; final minor', () => {
    const h = makeHistory({ '2026-12-14': 105, '2026-12-15': 105, '2026-12-16': 105, '2026-12-17': 105, '2026-12-18': 105 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.daily.severity, 'minor');
    assert.strictEqual(r.wtd.severity, 'minor');
    assert.strictEqual(r.scenario.severity, 'minor');
    assert.strictEqual(r.finalSeverity, 'minor');
  });

  test('T7 (breakfast): Mon-Thu 100, Fri 40 -> D in progress; WTD none; S P=74.29 gated uncolored; final none', () => {
    const h = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100, '2026-12-17': 100, '2026-12-18': 40 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.daily.state, SEVERITY_STATES.IN_PROGRESS);
    assert.strictEqual(r.daily.colored, false);
    assert.strictEqual(r.wtd.severity, 'none');
    assert.ok(approx(r.scenario.actual, 74.285714, 1e-2));
    assert.ok(approx(r.scenario.violationPct, -25.714286, 1e-2));
    assert.strictEqual(r.scenario.isGated, true);
    assert.strictEqual(r.scenario.colored, false);
    assert.strictEqual(r.scenario.severityContribution, 'none');
    assert.strictEqual(r.finalSeverity, 'none');
  });

  test('T8: Mon-Thu 110, Fri 40 -> D in progress; WTD +10% moderate; S P=80 (-20%) gated; final moderate', () => {
    const h = makeHistory({ '2026-12-14': 110, '2026-12-15': 110, '2026-12-16': 110, '2026-12-17': 110, '2026-12-18': 40 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.daily.state, SEVERITY_STATES.IN_PROGRESS);
    assert.strictEqual(r.wtd.severity, 'moderate');
    assert.ok(approx(r.scenario.actual, 80));
    assert.ok(approx(r.scenario.violationPct, -20));
    assert.strictEqual(r.scenario.isGated, true);
    assert.strictEqual(r.scenario.colored, false);
    assert.strictEqual(r.finalSeverity, 'moderate');
  });

  test('T9: min protein 100, Mon-Thu 100: today 40 -> in progress/none; today 130 -> none everywhere', () => {
    const h40 = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100, '2026-12-17': 100, '2026-12-18': 40 }, 'protein', { protein: 100 });
    const r40 = evaluateWeeklyNutrientSeverity({ nutrient: 'protein', intakeHistory: h40, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { protein: 'min' } });
    assert.strictEqual(r40.daily.state, SEVERITY_STATES.IN_PROGRESS);
    assert.strictEqual(r40.scenario.isGated, true);
    assert.strictEqual(r40.finalSeverity, 'none');

    const h130 = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100, '2026-12-17': 100, '2026-12-18': 130 }, 'protein', { protein: 100 });
    const r130 = evaluateWeeklyNutrientSeverity({ nutrient: 'protein', intakeHistory: h130, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { protein: 'min' } });
    assert.strictEqual(r130.daily.severity, 'none');
    assert.strictEqual(r130.wtd.severity, 'none');
    assert.strictEqual(r130.scenario.severity, 'none');
    assert.strictEqual(r130.finalSeverity, 'none');
  });

  test('T10: max sodium 2300, Mon-Thu 2300, Fri 2645 -> D +15% moderate; S P=2447.86 (+6.4%) minor colored; WTD none; final moderate', () => {
    const h = makeHistory({ '2026-12-14': 2300, '2026-12-15': 2300, '2026-12-16': 2300, '2026-12-17': 2300, '2026-12-18': 2645 }, 'sodium', { sodium: 2300 });
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'sodium', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 2300, targetModes: { sodium: 'max' } });
    assert.strictEqual(r.daily.severity, 'moderate');
    assert.ok(approx(r.daily.violationPct, 15));
    assert.ok(approx(r.scenario.actual, 2447.857, 1e-2));
    assert.ok(approx(r.scenario.violationPct, 6.4285, 1e-2));
    assert.strictEqual(r.scenario.severity, 'minor');
    assert.strictEqual(r.scenario.colored, true);
    assert.strictEqual(r.wtd.severity, 'none');
    assert.strictEqual(r.finalSeverity, 'moderate');
  });

  test('T11: Sunday in progress, Mon-Sat 100, Sun 130 -> D +30% severe; WTD none; S P=104.29 minor (scenario, not actual); final severe', () => {
    const h = makeHistory({
      '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100,
      '2026-12-17': 100, '2026-12-18': 100, '2026-12-19': 100, '2026-12-20': 130
    }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-20', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.weekContext.isCurrentWeek, true);
    assert.strictEqual(r.daily.severity, 'severe');
    assert.strictEqual(r.wtd.severity, 'none');
    assert.ok(approx(r.scenario.actual, 104.2857, 1e-2));
    assert.strictEqual(r.scenario.severity, 'minor');
    assert.strictEqual(r.scenario.label, WEEKLY_LABELS.SCENARIO);
    assert.strictEqual(r.actualWeekly, null);
    assert.strictEqual(r.finalSeverity, 'severe');
  });

  // ── 5. Past week ──
  test('Past week: Mon-Sat 100, Sun 130 viewed after Sunday -> 104.29 (+4.3%) minor, Weekly average (actual), no scenario', () => {
    const h = makeHistory({
      '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100,
      '2026-12-17': 100, '2026-12-18': 100, '2026-12-19': 100, '2026-12-20': 130
    }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-21', viewedWeekDateKey: '2026-12-16', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.weekContext.isPastWeek, true);
    assert.strictEqual(r.scenario, null);
    assert.strictEqual(r.actualWeekly.label, 'Weekly average (actual)');
    assert.ok(approx(r.actualWeekly.actual, 104.2857, 1e-2));
    assert.ok(approx(r.actualWeekly.violationPct, 4.2857, 1e-2));
    assert.strictEqual(r.actualWeekly.severity, 'minor');
    assert.strictEqual(r.finalSeverity, 'minor');
  });

  test('Past week: missing Wednesday snapshot -> mean over 6 days = 100, none, label states 1 day excluded', () => {
    const h = makeHistory({
      '2026-12-14': 100, '2026-12-15': 100,
      '2026-12-17': 100, '2026-12-18': 100, '2026-12-19': 100, '2026-12-20': 100
    }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-21', viewedWeekDateKey: '2026-12-16', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.n, 6);
    assert.strictEqual(r.m, 1);
    assert.strictEqual(r.actualWeekly.actual, 100);
    assert.strictEqual(r.actualWeekly.severity, 'none');
    assert.ok(r.actualWeekly.label.includes('1 day excluded'), `Expected excluded count in label: ${r.actualWeekly.label}`);
  });

  // ── 6. Data states ──
  test('Data states: logged 0 vs unlogged Thursday (Fri 100 in progress)', () => {
    const hZero = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100, '2026-12-17': 0, '2026-12-18': 100 }, 'calories', exactTargets);
    const rZero = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: hZero, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(rZero.n, 4);
    assert.strictEqual(rZero.m, 0);
    assert.strictEqual(rZero.wtd.actual, 75);
    assert.strictEqual(rZero.wtd.violationPct, -25);
    assert.strictEqual(rZero.wtd.severity, 'severe');
    assert.ok(approx(rZero.scenario.actual, 85.714286, 1e-2));
    assert.ok(approx(rZero.scenario.violationPct, -14.285714, 1e-2));
    assert.strictEqual(rZero.scenario.isGated, true);
    assert.strictEqual(rZero.finalSeverity, 'severe');

    const hMiss = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100, '2026-12-18': 100 }, 'calories', exactTargets);
    const rMiss = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: hMiss, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(rMiss.n, 3);
    assert.strictEqual(rMiss.m, 1);
    assert.strictEqual(rMiss.wtd.actual, 100);
    assert.strictEqual(rMiss.wtd.severity, 'none');
    assert.strictEqual(rMiss.scenario.actual, 100);
    assert.strictEqual(rMiss.scenario.severity, 'none');
    assert.strictEqual(rMiss.finalSeverity, 'none');
  });

  test('Data states: today with no snapshot -> daily & scenario unavailable; WTD still computed', () => {
    const h = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.daily.state, SEVERITY_STATES.UNAVAILABLE);
    assert.strictEqual(r.scenario.state, SEVERITY_STATES.UNAVAILABLE);
    assert.strictEqual(r.wtd.actual, 100);
    assert.strictEqual(r.wtd.severity, 'none');
  });

  test('Data states: null sodium on one previous day excludes only sodium, leaves calories unaffected', () => {
    const h = {
      '2026-12-14': { date: '2026-12-14', totals: { calories: 2000, sodium: 2000 } },
      '2026-12-15': { date: '2026-12-15', totals: { calories: 2000, sodium: null } },
      '2026-12-16': { date: '2026-12-16', totals: { calories: 2000, sodium: 2000 } },
      '2026-12-17': { date: '2026-12-17', totals: { calories: 2000, sodium: 2000 } }
    };
    const res = evaluateWeeklyAllNutrients({
      intakeHistory: h,
      todayKey: '2026-12-18',
      fallbackTargets: { calories: 2000, sodium: 2300 },
      targetModes: { calories: 'exact', sodium: 'max' }
    });
    assert.strictEqual(res.nutrients.calories.n, 4);
    assert.strictEqual(res.nutrients.calories.m, 0);
    assert.strictEqual(res.nutrients.sodium.n, 3);
    assert.strictEqual(res.nutrients.sodium.m, 1);
  });

  test('Data states: no data, invalid target, or null today -> unavailable, never red', () => {
    const rEmpty = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: {}, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } });
    assert.strictEqual(rEmpty.finalState, SEVERITY_STATES.UNAVAILABLE);
    assert.notStrictEqual(rEmpty.finalCssClass, 'deviation-severe');

    const rInv = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: {}, todayKey: '2026-12-18', fallbackTarget: -50, targetModes: { calories: 'exact' } });
    assert.strictEqual(rInv.finalState, SEVERITY_STATES.UNAVAILABLE);
    assert.notStrictEqual(rInv.finalCssClass, 'deviation-severe');

    const dNull = evaluateDailySeverity(null, 100, { isInProgress: false, nutrient: 'calories', mode: 'exact' });
    assert.strictEqual(dNull.state, SEVERITY_STATES.UNAVAILABLE);
    assert.notStrictEqual(dNull.cssClass, 'deviation-severe');
  });

  // ── 7. Target semantics & in-progress day ──
  test('Target semantics: max sodium 2300, min protein 100, range 90-110, invalid range L > U', () => {
    assert.strictEqual(evaluateDailySeverity(2000, 2300, { nutrient: 'sodium', mode: 'max' }).severity, 'none');
    const sod2645 = evaluateDailySeverity(2645, 2300, { nutrient: 'sodium', mode: 'max' });
    assert.strictEqual(sod2645.violationPct, 15);
    assert.strictEqual(sod2645.severity, 'moderate');
    assert.strictEqual(evaluateDailySeverity(2646, 2300, { nutrient: 'sodium', mode: 'max' }).severity, 'severe');

    assert.strictEqual(evaluateDailySeverity(130, 100, { nutrient: 'protein', mode: 'min' }).severity, 'none');
    const pro90 = evaluateDailySeverity(90, 100, { nutrient: 'protein', mode: 'min' });
    assert.strictEqual(pro90.violationPct, -10);
    assert.strictEqual(pro90.severity, 'moderate');

    assert.strictEqual(evaluateDailySeverity(100, { min: 90, max: 110 }, { nutrient: 'calories' }).severity, 'none');
    const rHigh = evaluateDailySeverity(115.5, { min: 90, max: 110 }, { nutrient: 'calories' });
    assert.ok(approx(rHigh.violationPct, 5, 1e-9));
    assert.strictEqual(rHigh.severity, 'minor');
    const rLow = evaluateDailySeverity(85, { min: 90, max: 110 }, { nutrient: 'calories' });
    assert.ok(approx(rLow.violationPct, -5.555556, 1e-4));
    assert.strictEqual(rLow.severity, 'minor');

    assert.strictEqual(violation(100, { min: 110, max: 90 }).available, false);
    assert.strictEqual(violation(100, 0, { mode: 'exact' }).available, false);
  });

  test('In-progress day, exact 100: 40 -> in progress (not red); 120 -> severe', () => {
    const low = evaluateDailySeverity(40, 100, { isInProgress: true, nutrient: 'calories', mode: 'exact' });
    assert.strictEqual(low.state, SEVERITY_STATES.IN_PROGRESS);
    assert.strictEqual(low.colored, false);
    assert.notStrictEqual(low.cssClass, 'deviation-severe');

    const high = evaluateDailySeverity(120, 100, { isInProgress: true, nutrient: 'calories', mode: 'exact' });
    assert.strictEqual(high.severity, 'severe');
    assert.strictEqual(high.colored, true);
  });

  // ── 8. Per-day target mean ──
  test('Weekly target uses mean of stored per-day targets over counted days', () => {
    const h = {
      '2026-12-14': { date: '2026-12-14', targets: { calories: 100 }, totals: { calories: 100 } },
      '2026-12-15': { date: '2026-12-15', targets: { calories: 200 }, totals: { calories: 200 } },
      '2026-12-16': { date: '2026-12-16', targets: { calories: 300 }, totals: { calories: 300 } }
    };
    const r = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 999, targetModes: { calories: 'exact' } });
    assert.strictEqual(r.weeklyTargetSource, 'snapshot_mean');
    assert.strictEqual(r.weeklyTarget.value, 200);
    assert.strictEqual(r.wtd.actual, 200);
    assert.strictEqual(r.wtd.severity, 'none');
  });

  // ── 9. Config validation ──
  test('Config validation rejects non-positive or non-increasing thresholds and supports overrides', () => {
    assert.strictEqual(validateSeverityConfig(DEFAULT_SEVERITY_CONFIG).valid, true);
    assert.strictEqual(validateSeverityThresholds({ minor_above: 0, moderate_above: 7, severe_above: 15 }).valid, false);
    assert.strictEqual(validateSeverityThresholds({ minor_above: 7, moderate_above: 7, severe_above: 15 }).valid, false);
    assert.strictEqual(validateSeverityThresholds({ minor_above: 3, moderate_above: 20, severe_above: 15 }).valid, false);
    assert.strictEqual(validateSeverityConfig({ ...DEFAULT_SEVERITY_CONFIG, weekly_sensitivity: 0 }).valid, false);
    assert.strictEqual(validateSeverityConfig({ ...DEFAULT_SEVERITY_CONFIG, min_days_for_weekly: 0 }).valid, false);

    const custom = resolveNutrientSeverityConfig('carbohydrates', {
      ...DEFAULT_SEVERITY_CONFIG,
      weekly_sensitivity: 0.5,
      nutrientOverrides: { carbohydrates: { minor_above: 4, moderate_above: 8, severe_above: 16 } }
    });
    assert.strictEqual(custom.nutrient, 'carbs');
    assert.strictEqual(custom.dailyThresholds.minor_above, 4);
    assert.strictEqual(custom.weeklyThresholds.minor_above, 2);
  });

  // ── 10. Formatter integration ──
  test('formatNutrientEvaluation returns graduated severity metadata (icon, label, signed %)', () => {
    const evMinor = evaluateNutrientTarget('calories', 2100, 2000); // +5% minor
    const fmtMinor = formatNutrientEvaluation(evMinor);
    assert.strictEqual(fmtMinor.severity, SEVERITY_LEVELS.MINOR);
    assert.strictEqual(fmtMinor.cssClass, 'deviation-minor');
    assert.strictEqual(fmtMinor.signedPercentText, '+5.0%');
    assert.ok(fmtMinor.severityLabel && fmtMinor.severityIcon);

    const evShortInProg = evaluateNutrientTarget('protein', 60, 150, { mode: 'min' });
    const fmtInProg = formatNutrientEvaluation(evShortInProg, { isInProgress: true });
    assert.strictEqual(fmtInProg.cssClass, 'deviation-in-progress');
    assert.strictEqual(fmtInProg.severityLabel, 'In progress');
    assert.strictEqual(fmtInProg.signedPercentText, '-60.0%');
  });

  // ── 11. Property tests (Jensen's inequality + Direction gate) ──
  test('Property tests (1000 randomized trials): Jensen invariant & negative scenario gate', () => {
    const rng = mulberry32(20261218);
    const modes = ['exact', 'min', 'max', 'range'];
    const TOL = 1e-9;

    for (let trial = 0; trial < 1000; trial++) {
      const mode = modes[Math.floor(rng() * modes.length)];
      const n = 1 + Math.floor(rng() * 6); // 1..6
      const k = n + Math.floor(rng() * (7 - n)); // n..6
      const m = k - n;

      let target;
      if (mode === 'range') {
        const low = 20 + rng() * 2000;
        const high = low + 1 + rng() * 500;
        target = { min: low, max: high, mode: 'range' };
      } else {
        target = { value: 20 + rng() * 2500, mode };
      }

      const prevVals = [];
      const history = {};
      for (let i = 0; i < n; i++) {
        const val = rng() * 3500;
        prevVals.push(val);
        const dateKey = FIXTURE_DAYS[i];
        history[dateKey] = { date: dateKey, targets: { calories: target }, totals: { calories: val } };
      }
      const todayKey = FIXTURE_DAYS[k];
      const todayVal = rng() * 3500;
      history[todayKey] = { date: todayKey, targets: { calories: target }, totals: { calories: todayVal } };

      const sumPrev = prevVals.reduce((s, v) => s + v, 0);
      const meanPrev = sumPrev / n;
      const P = (sumPrev + (7 - k) * todayVal) / (7 - m);

      const fMean = violation(meanPrev, target).absValue;
      const fCur = violation(todayVal, target).absValue;
      const fP = violation(P, target).absValue;

      assert.ok(
        fP <= Math.max(fMean, fCur) + TOL,
        `Jensen invariant violated at trial ${trial} (${mode}): f(P)=${fP} > max(${fMean}, ${fCur})`
      );

      const evaluated = evaluateWeeklyNutrientSeverity({
        nutrient: 'calories',
        intakeHistory: history,
        todayKey,
        fallbackTarget: target
      });
      if (evaluated.scenario && evaluated.scenario.violationPct !== null && evaluated.scenario.violationPct < -TOL) {
        assert.strictEqual(evaluated.scenario.colored, false, `Gate failed (colored) on trial ${trial}`);
        assert.strictEqual(evaluated.scenario.severityContribution, 'none', `Gate failed (contribution) on trial ${trial}`);
      }
    }
  });

  // ── 12. Adaptive tolerance (Section H + Item 7) ──
  const ADAPTIVE_ON = {
    ...DEFAULT_SEVERITY_CONFIG,
    adaptive: { ...DEFAULT_ADAPTIVE_CONFIG, enabled: true }
  };

  function makeSeries(startDate, values, nutrient = 'calories', target = 100, mode = 'exact') {
    const h = {};
    values.forEach((v, idx) => {
      const dateKey = addLocalCalendarDays(startDate, idx);
      h[dateKey] = {
        date: dateKey,
        targets: { [nutrient]: { value: target, mode } },
        totals: { [nutrient]: v }
      };
    });
    return h;
  }

  test('Adaptive defaults: enabled=false, baseline 3/7/15, parameters validated', () => {
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.enabled, false);
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.min_tolerance_factor, 0.5);
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.tighten_rate, 0.25);
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.restoration_rate, 0.05);
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.restoration_streak_days, 3);
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.lookback_days, 56);
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.max_gap_days, 14);
    assert.strictEqual(DEFAULT_ADAPTIVE_CONFIG.accumulate_shortfall, false);
    assert.strictEqual(validateAdaptiveConfig(DEFAULT_ADAPTIVE_CONFIG).valid, true);
    assert.strictEqual(validateAdaptiveConfig({ ...DEFAULT_ADAPTIVE_CONFIG, min_tolerance_factor: 0 }).valid, false);
    assert.strictEqual(validateAdaptiveConfig({ ...DEFAULT_ADAPTIVE_CONFIG, min_tolerance_factor: 1.1 }).valid, false);
    assert.strictEqual(validateAdaptiveConfig({ ...DEFAULT_ADAPTIVE_CONFIG, tighten_rate: 0 }).valid, false);
    assert.strictEqual(validateAdaptiveConfig({ ...DEFAULT_ADAPTIVE_CONFIG, restoration_streak_days: 0 }).valid, false);
    assert.strictEqual(validateAdaptiveConfig({ ...DEFAULT_ADAPTIVE_CONFIG, lookback_days: 0 }).valid, false);
    assert.strictEqual(validateAdaptiveConfig({ ...DEFAULT_ADAPTIVE_CONFIG, max_gap_days: 0 }).valid, false);

    // enabled:false matches baseline identically
    const h = makeSeries('2026-12-01', [120, 120, 120, 120]);
    const off = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: h, cutoffKey: '2026-12-10', fallbackTarget: 100, config: DEFAULT_SEVERITY_CONFIG });
    assert.strictEqual(off.enabled, false);
    assert.strictEqual(off.deviation_load, 0);
    assert.strictEqual(off.tolerance_factor, 1);
    assert.deepStrictEqual(off.effectiveDailyThresholds, { minor_above: 3, moderate_above: 7, severe_above: 15 });
  });

  test('Adaptive: single 20% day -> D=0.25, tau=0.875, thresholds 2.625/6.125/13.125', () => {
    const h = makeSeries('2026-12-17', [120], 'calories', 100, 'exact');
    const st = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: h, cutoffKey: '2026-12-18', fallbackTarget: 100, config: ADAPTIVE_ON });
    assert.ok(approx(st.deviation_load, 0.25, 1e-12));
    assert.ok(approx(st.tolerance_factor, 0.875, 1e-12));
    assert.ok(approx(st.effectiveDailyThresholds.minor_above, 2.625, 1e-12));
    assert.ok(approx(st.effectiveDailyThresholds.moderate_above, 6.125, 1e-12));
    assert.ok(approx(st.effectiveDailyThresholds.severe_above, 13.125, 1e-12));
    assert.ok(st.summaryLine && st.summaryLine.includes('87.5%'));
  });

  test('Adaptive: 60 days of 5% deviations (neutral band) -> D=0, tau=1', () => {
    const h = makeSeries('2026-10-01', Array(60).fill(105), 'calories', 100, 'exact');
    const cutoff = addLocalCalendarDays('2026-10-01', 60);
    const st = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: h, cutoffKey: cutoff, fallbackTarget: 100, config: ADAPTIVE_ON });
    assert.strictEqual(st.deviation_load, 0);
    assert.strictEqual(st.tolerance_factor, 1);
  });

  test('Adaptive: persistent 10% deviations tighten monotonically and never fall below 0.5', () => {
    let prevTau = 1.0001;
    for (let len = 1; len <= 40; len++) {
      const h = makeSeries('2026-11-01', Array(len).fill(110), 'calories', 100, 'exact');
      const cutoff = addLocalCalendarDays('2026-11-01', len);
      const st = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: h, cutoffKey: cutoff, fallbackTarget: 100, config: ADAPTIVE_ON });
      assert.ok(st.tolerance_factor < prevTau, `tau should decrease at len=${len}`);
      assert.ok(st.tolerance_factor >= 0.5 - 1e-12, `tau below floor at len=${len}: ${st.tolerance_factor}`);
      prevTau = st.tolerance_factor;
    }
  });

  test('Adaptive: 2 adherent days after tightening -> no restoration; 3rd day begins it; neutral holds streak; violation resets streak', () => {
    const base = [120, 120, 120];
    const s0 = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: makeSeries('2026-12-01', base), cutoffKey: '2026-12-04', config: ADAPTIVE_ON });
    const s1 = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: makeSeries('2026-12-01', [...base, 100]), cutoffKey: '2026-12-05', config: ADAPTIVE_ON });
    const s2 = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: makeSeries('2026-12-01', [...base, 100, 100]), cutoffKey: '2026-12-06', config: ADAPTIVE_ON });
    const sNeutral = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: makeSeries('2026-12-01', [...base, 100, 100, 105]), cutoffKey: '2026-12-07', config: ADAPTIVE_ON });
    const s3 = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: makeSeries('2026-12-01', [...base, 100, 100, 105, 100]), cutoffKey: '2026-12-08', config: ADAPTIVE_ON });
    const sReset = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: makeSeries('2026-12-01', [...base, 100, 100, 110, 100]), cutoffKey: '2026-12-08', config: ADAPTIVE_ON });

    assert.strictEqual(s1.deviation_load, s0.deviation_load);
    assert.strictEqual(s2.deviation_load, s0.deviation_load);
    // Neutral day neither advances nor resets streak
    assert.strictEqual(sNeutral.streak, 2);
    assert.strictEqual(sNeutral.deviation_load, s0.deviation_load);
    // 3rd adherent day begins restoration
    assert.strictEqual(s3.streak, 3);
    assert.ok(approx(s3.deviation_load, s0.deviation_load * (1 - 0.05), 1e-12));
    // Violation resets streak and raises D
    assert.strictEqual(sReset.streak, 1);
    assert.ok(sReset.deviation_load > s0.deviation_load);
  });

  test('Adaptive: gap > 14 days resets state; observations older than 56 days ignored', () => {
    const hGap = {
      '2026-11-01': { date: '2026-11-01', targets: { calories: { value: 100, mode: 'exact' } }, totals: { calories: 130 } },
      '2026-11-16': { date: '2026-11-16', targets: { calories: { value: 100, mode: 'exact' } }, totals: { calories: 100 } }
    };
    const stGap = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: hGap, cutoffKey: '2026-11-17', config: ADAPTIVE_ON });
    assert.strictEqual(stGap.gapResets, 1);
    assert.strictEqual(stGap.deviation_load, 0);
    assert.strictEqual(stGap.tolerance_factor, 1);

    // Observation 57 days before cutoff (2026-12-18 - 57 = 2026-10-22) is ignored
    const hOld1 = {
      '2026-10-22': { date: '2026-10-22', targets: { calories: { value: 100, mode: 'exact' } }, totals: { calories: 500 } },
      '2026-12-15': { date: '2026-12-15', targets: { calories: { value: 100, mode: 'exact' } }, totals: { calories: 100 } }
    };
    const hOld2 = {
      '2026-10-22': { date: '2026-10-22', targets: { calories: { value: 100, mode: 'exact' } }, totals: { calories: 100 } },
      '2026-12-15': { date: '2026-12-15', targets: { calories: { value: 100, mode: 'exact' } }, totals: { calories: 100 } }
    };
    const o1 = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: hOld1, cutoffKey: '2026-12-18', config: ADAPTIVE_ON });
    const o2 = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: hOld2, cutoffKey: '2026-12-18', config: ADAPTIVE_ON });
    assert.strictEqual(o1.deviation_load, o2.deviation_load);
    assert.strictEqual(o1.deviation_load, 0);
  });

  test('Adaptive: today/scenario/later days never enter state; past-week independent of todayKey; week cutoff = Monday', () => {
    const h = makeHistory({
      '2026-12-14': 125, // Mon
      '2026-12-15': 125, // Tue
      '2026-12-16': 125, // Wed
      '2026-12-17': 125, // Thu
      '2026-12-18': 105, // Fri (today)
      '2026-12-25': 500  // future
    }, 'calories', { calories: { value: 100, mode: 'exact' } });

    const r1 = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' }, config: ADAPTIVE_ON });
    // This week's Mon-Thu did NOT tighten this week's weekly thresholds (cutoff = Mon 2026-12-14)
    assert.strictEqual(r1.adaptive.weekly.tolerance_factor, 1);
    // This week's Mon-Thu DID tighten Friday's daily thresholds (cutoff = Fri 2026-12-18)
    assert.ok(r1.adaptive.daily.tolerance_factor < 1);

    // Perturb today and future -> daily state before today unchanged
    const hPert = { ...h, '2026-12-18': { date: '2026-12-18', targets: { calories: 100 }, totals: { calories: 999 } }, '2026-12-25': { date: '2026-12-25', targets: { calories: 100 }, totals: { calories: 1 } } };
    const rPert = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: hPert, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' }, config: ADAPTIVE_ON });
    assert.strictEqual(rPert.adaptive.daily.deviation_load, r1.adaptive.daily.deviation_load);
    assert.strictEqual(rPert.adaptive.weekly.deviation_load, r1.adaptive.weekly.deviation_load);

    // Past week identical under two different todayKeys
    const p1 = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-22', viewedWeekDateKey: '2026-12-16', fallbackTarget: 100, targetModes: { calories: 'exact' }, config: ADAPTIVE_ON });
    const p2 = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2027-01-15', viewedWeekDateKey: '2026-12-16', fallbackTarget: 100, targetModes: { calories: 'exact' }, config: ADAPTIVE_ON });
    assert.deepStrictEqual(p1.actualWeekly, p2.actualWeekly);
    assert.strictEqual(p1.adaptive.weekly.deviation_load, p2.adaptive.weekly.deviation_load);
  });

  test('Adaptive: accumulate_shortfall=false vs true, and min-mode inertness', () => {
    const hShort = makeSeries('2026-12-17', [60], 'calories', 100, 'exact'); // -40% shortfall
    const stFalse = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: hShort, cutoffKey: '2026-12-18', config: ADAPTIVE_ON });
    assert.strictEqual(stFalse.deviation_load, 0);
    assert.strictEqual(stFalse.streak, 0);

    const cfgTrue = {
      ...DEFAULT_SEVERITY_CONFIG,
      adaptive: { ...DEFAULT_ADAPTIVE_CONFIG, enabled: true, accumulate_shortfall: true }
    };
    const stTrue = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: hShort, cutoffKey: '2026-12-18', config: cfgTrue });
    assert.ok(approx(stTrue.deviation_load, 0.25, 1e-12));

    // Minimum-mode nutrient (fiber) stays inert (D = 0) for any history with default config
    const hFiber = makeSeries('2026-12-01', [0, 5, 10, 15, 20, 40, 100], 'fiber', 30, 'min');
    const stFiber = computeAdaptiveTolerance({ nutrient: 'fiber', intakeHistory: hFiber, cutoffKey: '2026-12-18', targetModes: { fiber: 'min' }, config: ADAPTIVE_ON });
    assert.strictEqual(stFiber.deviation_load, 0);
    assert.strictEqual(stFiber.tolerance_factor, 1);
  });

  test('Empty snapshot accessor: items:[] and eatenItemCount:0 excluded; recorded 0 with items counts', () => {
    const h = {
      '2026-12-14': { date: '2026-12-14', eatenItemCount: 0, items: [], totals: { calories: 0 } },
      '2026-12-15': { date: '2026-12-15', items: [], totals: { calories: 0 } },
      '2026-12-16': { date: '2026-12-16', eatenItemCount: 1, items: [{ id: 'x' }], totals: { calories: 0 } }
    };
    assert.strictEqual(readSnapshotNutrientValue(h, '2026-12-14', 'calories').hasSnapshot, false);
    assert.strictEqual(readSnapshotNutrientValue(h, '2026-12-15', 'calories').hasSnapshot, false);
    const validZero = readSnapshotNutrientValue(h, '2026-12-16', 'calories');
    assert.strictEqual(validZero.hasSnapshot, true);
    assert.strictEqual(validZero.value, 0);

    const w = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' }, config: ADAPTIVE_ON });
    assert.strictEqual(w.n, 1);
    assert.strictEqual(w.wtd.actual, 0);
  });

  test('Adaptive: mid-history target/mode change scored with stored target; unlogged/null/invalid skipped', () => {
    const h = {
      '2026-12-10': { date: '2026-12-10', targets: { protein: { value: 100, mode: 'exact' } }, totals: { protein: 120 } }, // +20% -> D=0.25
      '2026-12-11': { date: '2026-12-11', targets: { protein: { value: 100, mode: 'exact' } }, totals: { protein: null } }, // skipped
      '2026-12-12': { date: '2026-12-12', targets: { protein: { value: -5, mode: 'exact' } }, totals: { protein: 120 } },  // invalid target skipped
      '2026-12-13': { date: '2026-12-13', targets: { protein: { value: 100, mode: 'min' } }, totals: { protein: 140 } }    // min met (v=0) -> adherent S=1
    };
    const st = computeAdaptiveTolerance({ nutrient: 'protein', intakeHistory: h, cutoffKey: '2026-12-15', config: ADAPTIVE_ON });
    assert.strictEqual(st.countedDays, 2);
    assert.strictEqual(st.skippedDays, 2);
    assert.strictEqual(st.streak, 1);
    assert.ok(approx(st.deviation_load, 0.25, 1e-12));
  });

  test('Settings persistence & import/export round-trip for adaptiveSeverityEnabled', () => {
    const store = new Map();
    const prevLS = global.localStorage;
    global.localStorage = {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
      clear: () => store.clear()
    };
    try {
      // Old saved settings without flag load as false
      global.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ mealConstraints: { minIngredients: 1, maxIngredients: 4 } }));
      state.adaptiveSeverityEnabled = true;
      Persistence.load();
      assert.strictEqual(state.adaptiveSeverityEnabled, false);

      // Toggle true persists across save/load
      state.adaptiveSeverityEnabled = true;
      StateStorage.save();
      state.adaptiveSeverityEnabled = false;
      Persistence.load();
      assert.strictEqual(state.adaptiveSeverityEnabled, true);

      // _validate accepts boolean and rejects non-boolean
      const validIng = { id: 'CHKN', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 5 };
      assert.strictEqual(ImportExport._validate({ ingredients: [validIng], adaptiveSeverityEnabled: true }).length, 0);
      assert.ok(ImportExport._validate({ ingredients: [validIng], adaptiveSeverityEnabled: 'yes' }).length > 0);

      // Full exportJSON -> importJSON round-trip for adaptiveSeverityEnabled
      let exportedText = null;
      const prevBlob = global.Blob;
      const prevURL = global.URL;
      const prevDoc = global.document;
      const prevFR = global.FileReader;
      global.Blob = class { constructor(parts) { this.text = parts.join(''); exportedText = this.text; } };
      global.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };
      global.document = {
        createElement: () => ({ href: '', download: '', click() {} }),
        body: { appendChild() {}, removeChild() {} }
      };
      global.FileReader = class {
        readAsText(file) { this.onload({ target: { result: file.text } }); }
      };
      try {
        state.ingredients = [validIng];
        state.adaptiveSeverityEnabled = true;
        ImportExport.exportJSON();
        assert.ok(exportedText && JSON.parse(exportedText).adaptiveSeverityEnabled === true);

        state.adaptiveSeverityEnabled = false;
        let importErrors = null;
        ImportExport.importJSON({ text: exportedText }, () => {}, (errs) => { importErrors = errs; });
        assert.strictEqual(importErrors, null);
        assert.strictEqual(state.adaptiveSeverityEnabled, true);
      } finally {
        global.Blob = prevBlob;
        global.URL = prevURL;
        global.document = prevDoc;
        global.FileReader = prevFR;
      }
    } finally {
      global.localStorage = prevLS;
    }
  });

  test('Adaptive property tests (300 randomized histories): bounds, ordering, monotonicity, determinism', () => {
    const rng = mulberry32(990123);
    for (let trial = 0; trial < 300; trial++) {
      const len = 1 + Math.floor(rng() * 35);
      const vals = [];
      for (let i = 0; i < len; i++) {
        vals.push(rng() < 0.15 ? null : rng() * 200);
      }
      const h = makeSeries('2026-11-01', vals, 'calories', 100, 'exact');
      const cutoff = addLocalCalendarDays('2026-11-01', len + 1);
      const a = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: h, cutoffKey: cutoff, config: ADAPTIVE_ON });
      const b = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: h, cutoffKey: cutoff, config: ADAPTIVE_ON });

      assert.deepStrictEqual(a, b);
      assert.ok(a.deviation_load >= 0 && a.deviation_load <= 1);
      assert.ok(a.tolerance_factor >= 0.5 && a.tolerance_factor <= 1);
      const { minor_above: mi, moderate_above: mo, severe_above: se } = a.effectiveDailyThresholds;
      assert.ok(mi > 0 && mi < mo && mo < se);

      // Adding a violation day at cutoff never lowers D
      const hPlus = { ...h, [cutoff]: { date: cutoff, targets: { calories: { value: 100, mode: 'exact' } }, totals: { calories: 140 } } };
      const after = computeAdaptiveTolerance({ nutrient: 'calories', intakeHistory: hPlus, cutoffKey: addLocalCalendarDays(cutoff, 1), config: ADAPTIVE_ON });
      assert.ok(after.deviation_load >= a.deviation_load - 1e-12);
    }
  });

  // ── 13. Weekly component color-gate helper (Section C) ──
  test('Color-gate: Mon-Tue 120, Wed 100 -> WTD (+20.0%) and scenario (+5.7%) muted non-gradient, signed text & hover title kept', () => {
    const h = makeHistory({ '2026-12-14': 120, '2026-12-15': 120, '2026-12-16': 100 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({
      nutrient: 'calories',
      intakeHistory: h,
      todayKey: '2026-12-16',
      fallbackTarget: 100,
      targetModes: { calories: 'exact' }
    });
    assert.strictEqual(r.n, 2);
    assert.strictEqual(r.wtd.eligible, false);
    assert.strictEqual(r.wtd.state, 'insufficient_data');
    assert.ok(approx(r.wtd.violationPct, 20, 1e-2));
    assert.strictEqual(r.scenario.eligible, false);
    assert.strictEqual(r.scenario.state, 'insufficient_data');
    assert.ok(approx(r.scenario.violationPct, 5.714286, 1e-2));

    const wtdFlags = resolveWeeklyComponentColorFlags(r.wtd);
    const wtdColor = getDeviationColor(r.wtd.violationPct, wtdFlags);
    assert.deepStrictEqual(wtdFlags, { unavailable: true, inProgress: false });
    assert.strictEqual(wtdColor.state, 'unavailable');
    assert.strictEqual(wtdColor.hex, '#6d707a');
    assert.strictEqual(formatSignedDeviationPercent(r.wtd.violationPct, 1), '+20.0%');

    const scenFlags = resolveWeeklyComponentColorFlags(r.scenario);
    const scenColor = getDeviationColor(r.scenario.violationPct, scenFlags);
    assert.deepStrictEqual(scenFlags, { unavailable: true, inProgress: false });
    assert.strictEqual(scenColor.state, 'unavailable');
    assert.strictEqual(scenColor.hex, '#6d707a');
    assert.strictEqual(formatSignedDeviationPercent(r.scenario.violationPct, 1), '+5.7%');

    // Verify rendered HTML in renderWeightTab uses muted color, signed value, and "Insufficient data (2 of 3)" title
    const prevDoc = global.document;
    const prevHist = state.intakeHistory;
    const prevTargets = state.targets;
    const prevModes = state.targetModes;
    const prevAdaptive = state.adaptiveSeverityEnabled;
    const mockCwEl = { innerHTML: '' };
    const prevWeightHist = state.weightHistory;
    const prevSettings = state.weightSettings;
    global.document = {
      getElementById: (id) => (id === 'calendar-week-container' ? mockCwEl : null),
      querySelectorAll: () => []
    };
    try {
      const todayKey = getLocalDateString();
      const wk = getWeekContext(todayKey);
      // Only run the full renderWeightTab assertion when today is at least Wed (index >= 2)
      // otherwise test with a synthetic 2-day history prior to today
      const hDom = {};
      if (wk.todayIndex >= 2) {
        hDom[wk.previousDayKeys[0]] = { date: wk.previousDayKeys[0], targets: { calories: 100 }, totals: { calories: 120 } };
        hDom[wk.previousDayKeys[1]] = { date: wk.previousDayKeys[1], targets: { calories: 100 }, totals: { calories: 120 } };
        hDom[todayKey] = { date: todayKey, targets: { calories: 100 }, totals: { calories: 100 } };
        state.intakeHistory = hDom;
        state.targets = { calories: 100 };
        state.targetModes = { calories: 'exact' };
        state.adaptiveSeverityEnabled = false;
        state.weightHistory = [];
        state.weightSettings = {};
        UI.renderWeightTab();
        const html = mockCwEl.innerHTML;
        assert.ok(html.includes('+20.0%'), 'Rendered WTD row must keep signed +20.0%');
        assert.ok(html.includes('Insufficient data (2 of 3)'), 'Rendered hover title must be "Insufficient data (2 of 3)"');
        assert.ok(!html.includes('title="Data unavailable"'), 'Insufficient data hover title must never be "Data unavailable"');
        assert.ok(html.includes('oklch(0.540 0.010 265.0)'), 'Rendered insufficient-data row must use muted non-gradient color');
      }
    } finally {
      global.document = prevDoc;
      state.intakeHistory = prevHist;
      state.targets = prevTargets;
      state.targetModes = prevModes;
      state.adaptiveSeverityEnabled = prevAdaptive;
      state.weightHistory = prevWeightHist;
      state.weightSettings = prevSettings;
    }
  });

  test('Color-gate: Thursday with Mon-Wed logged (n=3 default minimum) is colored', () => {
    const h = makeHistory({ '2026-12-14': 120, '2026-12-15': 120, '2026-12-16': 120, '2026-12-17': 100 }, 'calories', exactTargets);
    const r = evaluateWeeklyNutrientSeverity({
      nutrient: 'calories',
      intakeHistory: h,
      todayKey: '2026-12-17',
      fallbackTarget: 100,
      targetModes: { calories: 'exact' }
    });
    assert.strictEqual(r.n, 3);
    assert.strictEqual(r.wtd.eligible, true);
    assert.strictEqual(r.scenario.eligible, true);
    const wtdColor = getDeviationColor(r.wtd.violationPct, resolveWeeklyComponentColorFlags(r.wtd));
    const scenColor = getDeviationColor(r.scenario.violationPct, resolveWeeklyComponentColorFlags(r.scenario));
    assert.strictEqual(wtdColor.state, 'gradient');
    assert.strictEqual(scenColor.state, 'gradient');
  });

  test('Color-gate: per-nutrient min_days_for_weekly override is respected', () => {
    const h = {
      '2026-12-14': { date: '2026-12-14', targets: { calories: 100, sodium: 100 }, totals: { calories: 120, sodium: 120 } },
      '2026-12-15': { date: '2026-12-15', targets: { calories: 100, sodium: 100 }, totals: { calories: 120, sodium: 120 } },
      '2026-12-16': { date: '2026-12-16', targets: { calories: 100, sodium: 100 }, totals: { calories: 100, sodium: 100 } }
    };
    const cfg = {
      ...DEFAULT_SEVERITY_CONFIG,
      nutrientOverrides: {
        sodium: { min_days_for_weekly: 2 }
      }
    };
    const cal = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: h, todayKey: '2026-12-16', fallbackTarget: 100, targetModes: { calories: 'exact' }, config: cfg });
    const sod = evaluateWeeklyNutrientSeverity({ nutrient: 'sodium', intakeHistory: h, todayKey: '2026-12-16', fallbackTarget: 100, targetModes: { sodium: 'max' }, config: cfg });
    assert.strictEqual(cal.wtd.eligible, false);
    assert.strictEqual(getDeviationColor(cal.wtd.violationPct, resolveWeeklyComponentColorFlags(cal.wtd)).state, 'unavailable');
    assert.strictEqual(sod.wtd.eligible, true);
    assert.strictEqual(getDeviationColor(sod.wtd.violationPct, resolveWeeklyComponentColorFlags(sod.wtd)).state, 'gradient');

    // Higher override (4) keeps n=3 ineligible
    const cfgHigh = {
      ...DEFAULT_SEVERITY_CONFIG,
      nutrientOverrides: { calories: { min_days_for_weekly: 4 } }
    };
    const hThu = { ...h, '2026-12-17': { date: '2026-12-17', targets: { calories: 100 }, totals: { calories: 100 } } };
    const calThu = evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: hThu, todayKey: '2026-12-17', fallbackTarget: 100, targetModes: { calories: 'exact' }, config: cfgHigh });
    assert.strictEqual(calThu.n, 3);
    assert.strictEqual(calThu.wtd.eligible, false);
    assert.strictEqual(calThu.wtd.statusLabel, 'insufficient data (3 of 4)');
    assert.strictEqual(getDeviationColor(calThu.wtd.violationPct, resolveWeeklyComponentColorFlags(calThu.wtd)).state, 'unavailable');
  });

  test('Color-gate: T7, T8, T10 reproduce exact color states and hex values', () => {
    const check = (res, expected) => {
      for (const part of ['daily', 'wtd', 'scenario']) {
        const comp = res[part];
        const flags = resolveWeeklyComponentColorFlags(comp);
        const color = getDeviationColor(comp.violationPct, flags);
        assert.strictEqual(color.state, expected[part].state, `${part} state mismatch`);
        assert.strictEqual(color.hex, expected[part].hex, `${part} hex mismatch`);
      }
    };

    const hT7 = makeHistory({ '2026-12-14': 100, '2026-12-15': 100, '2026-12-16': 100, '2026-12-17': 100, '2026-12-18': 40 }, 'calories', exactTargets);
    check(evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: hT7, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } }), {
      daily: { state: 'in_progress', hex: '#7e98ad' },
      wtd: { state: 'neutral', hex: '#9b9b9b' },
      scenario: { state: 'in_progress', hex: '#7e98ad' }
    });

    const hT8 = makeHistory({ '2026-12-14': 110, '2026-12-15': 110, '2026-12-16': 110, '2026-12-17': 110, '2026-12-18': 40 }, 'calories', exactTargets);
    check(evaluateWeeklyNutrientSeverity({ nutrient: 'calories', intakeHistory: hT8, todayKey: '2026-12-18', fallbackTarget: 100, targetModes: { calories: 'exact' } }), {
      daily: { state: 'in_progress', hex: '#7e98ad' },
      wtd: { state: 'gradient', hex: '#dea175' },
      scenario: { state: 'in_progress', hex: '#7e98ad' }
    });

    const hT10 = makeHistory({ '2026-12-14': 2300, '2026-12-15': 2300, '2026-12-16': 2300, '2026-12-17': 2300, '2026-12-18': 2645 }, 'sodium', { sodium: 2300 });
    check(evaluateWeeklyNutrientSeverity({ nutrient: 'sodium', intakeHistory: hT10, todayKey: '2026-12-18', fallbackTarget: 2300, targetModes: { sodium: 'max' } }), {
      daily: { state: 'gradient', hex: '#e3946f' },
      wtd: { state: 'neutral', hex: '#9b9b9b' },
      scenario: { state: 'gradient', hex: '#d1a87c' }
    });

    // Rule precedence: null violationPct beats isGated/eligible
    assert.deepStrictEqual(resolveWeeklyComponentColorFlags({ violationPct: null, isGated: true, state: 'in_progress', eligible: false }), { unavailable: true, inProgress: false });
    // Rule precedence: isGated/in_progress beats eligible === false
    assert.deepStrictEqual(resolveWeeklyComponentColorFlags({ violationPct: -20, isGated: true, state: 'in_progress', eligible: false }), { unavailable: false, inProgress: true });
    assert.deepStrictEqual(resolveWeeklyComponentColorFlags({ violationPct: -20, isGated: false, state: 'in_progress', eligible: false }), { unavailable: false, inProgress: true });
  });

  test('Color-gate randomized (500 trials): eligible===false or isGated never yields gradient', () => {
    const rng = mulberry32(424242);
    const states = ['evaluated', 'in_progress', 'insufficient_data', 'unavailable'];
    for (let i = 0; i < 500; i++) {
      const comp = {
        violationPct: rng() < 0.15 ? null : (rng() * 200 - 100),
        isGated: rng() < 0.35,
        state: states[Math.floor(rng() * states.length)],
        eligible: rng() < 0.5
      };
      const flags = resolveWeeklyComponentColorFlags(comp);
      const color = getDeviationColor(comp.violationPct, flags);
      if (comp.eligible === false || comp.isGated || comp.state === 'in_progress' || comp.violationPct === null) {
        assert.notStrictEqual(color.state, 'gradient', `Trial ${i} leaked gradient for ${JSON.stringify(comp)}`);
      }
    }
  });

  test('Color-gate: Daily Summary deviation output is unchanged', () => {
    const ev = evaluateNutrientTarget('calories', 2120, 2000);
    const fmt = formatNutrientEvaluation(ev);
    const color = getDeviationColor(fmt.signedViolationPct, { unavailable: ev.state === 'unevaluable' || fmt.signedViolationPct === null });
    assert.strictEqual(fmt.signedViolationPct, 6);
    assert.strictEqual(formatSignedDeviationPercent(fmt.signedViolationPct, 1), '+6.0%');
    assert.strictEqual(color.state, 'gradient');
  });

  console.log(`\nSeverity test suite completed: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
  return { passed, failed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runSeverityTestSuite();
}
