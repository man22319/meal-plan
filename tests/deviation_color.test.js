// ══════════════════════════════════════════════════════════════════
// CONTINUOUS OKLCH DEVIATION COLOR & SIMPLIFIED DISPLAY TEST SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import {
  DEFAULT_DEVIATION_COLOR_CONFIG,
  getDeviationColor,
  getContrastRatio,
  formatSignedDeviationPercent
} from '../src/core/deviationColor.js';
import { ALL_NUTRIENTS } from '../src/core/nutrients.js';

export function runDeviationColorTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING CONTINUOUS OKLCH DEVIATION COLOR TEST SUITE               ');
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

  test('DC-1: Zero deviation renders strictly neutral gray (C=0, t=0, "0.0%")', () => {
    const zPos = getDeviationColor(0);
    const zNeg = getDeviationColor(-0);
    assert.strictEqual(zPos.t, 0);
    assert.strictEqual(zPos.C, 0);
    assert.strictEqual(zPos.state, 'neutral');
    assert.strictEqual(zPos.oklch, zNeg.oklch);
    assert.strictEqual(zPos.hex, zNeg.hex);
    assert.strictEqual(formatSignedDeviationPercent(0), '0.0%');
    assert.strictEqual(formatSignedDeviationPercent(-0.04), '0.0%');
    assert.strictEqual(formatSignedDeviationPercent(0.04), '0.0%');
  });

  test('DC-2: Positive and negative deviations of equal magnitude yield identical colors', () => {
    for (const mag of [0.2, 1, 2.5, 5, 8, 12, 18, 30, 75, 150]) {
      const pos = getDeviationColor(mag);
      const neg = getDeviationColor(-mag);
      assert.strictEqual(pos.t, neg.t, `t mismatch for ±${mag}`);
      assert.strictEqual(pos.oklch, neg.oklch, `oklch mismatch for ±${mag}`);
      assert.strictEqual(pos.hex, neg.hex, `hex mismatch for ±${mag}`);
      assert.ok(formatSignedDeviationPercent(mag).startsWith('+'), `Missing + for ${mag}`);
      assert.ok(formatSignedDeviationPercent(-mag).startsWith('−'), `Missing Unicode − for -${mag}`);
    }
  });

  test('DC-3: Continuous smooth progression from gray -> yellow -> orange -> red (monotonic t, decreasing hue)', () => {
    const mags = [0, 0.5, 1, 2, 4, 6, 9, 12, 16, 22, 35, 60, 100];
    let prevT = -1;
    let prevH = 999;
    let prevC = -1;
    for (const m of mags) {
      const c = getDeviationColor(m);
      assert.ok(c.t > prevT, `t not strictly increasing at ${m}%`);
      assert.ok(c.h < prevH, `hue not smoothly decreasing yellow->red at ${m}%`);
      assert.ok(c.C > prevC, `chroma not strictly increasing at ${m}%`);
      assert.strictEqual(c.inGamut, true, `out of sRGB gamut at ${m}% (${c.oklch})`);
      prevT = c.t;
      prevH = c.h;
      prevC = c.C;
    }
    // Check smoothness around default scalePercent (12%) — no abrupt bucket jump
    const belowScale = getDeviationColor(11.99);
    const atScale = getDeviationColor(12.0);
    const aboveScale = getDeviationColor(12.01);
    assert.ok(Math.abs(atScale.t - (1 - Math.exp(-1))) < 1e-12);
    assert.ok(Math.abs(atScale.h - belowScale.h) < 0.05);
    assert.ok(Math.abs(aboveScale.h - atScale.h) < 0.05);
    // Also verify no discontinuity around 3%, 7%, 15%
    for (const boundary of [3, 7, 15]) {
      const lo = getDeviationColor(boundary - 0.01);
      const hi = getDeviationColor(boundary + 0.01);
      assert.ok(Math.abs(hi.t - lo.t) < 0.01, `Unexpected jump near ${boundary}%`);
    }
  });

  test('DC-4: WCAG contrast >= 4.5:1 against dark background (#0c0c0e) across full range', () => {
    const BG = '#0c0c0e';
    for (const m of [0, 0.5, 1, 2, 4, 6, 10, 12, 18, 25, 40, 80, 200]) {
      const c = getDeviationColor(m);
      const cr = getContrastRatio(c.hex, BG);
      assert.ok(cr >= 4.5, `Insufficient contrast (${cr.toFixed(2)}) at ${m}% (${c.hex})`);
    }
  });

  test('DC-5: Configurable scalePercent operates independently of severity thresholds', () => {
    const s6 = getDeviationColor(6, { config: { scalePercent: 6 } });
    const s24 = getDeviationColor(24, { config: { scalePercent: 24 } });
    assert.ok(Math.abs(s6.t - s24.t) < 1e-12);
    assert.strictEqual(s6.oklch, s24.oklch);

    // Module must not import severityConfig or severity.js
    const src = fs.readFileSync(path.resolve(__dirname, '../src/core/deviationColor.js'), 'utf8');
    const importLines = src.split('\n').filter(l => /^\s*import\b/.test(l)).join('\n');
    assert.ok(!importLines.includes('severityConfig'), 'deviationColor.js must not import severityConfig');
    assert.ok(!importLines.includes('severity.js'), 'deviationColor.js must not import severity.js');
    assert.strictEqual(DEFAULT_DEVIATION_COLOR_CONFIG.scalePercent, 12);
  });

  test('DC-6: Missing, unavailable, and in-progress values use distinct non-red colors', () => {
    const redMax = getDeviationColor(100);
    for (const val of [null, undefined, NaN, Infinity, -Infinity]) {
      const c = getDeviationColor(val);
      assert.strictEqual(c.state, 'unavailable');
      assert.notStrictEqual(c.hex, redMax.hex);
      assert.strictEqual(formatSignedDeviationPercent(val), '—');
    }
    const forcedUnavail = getDeviationColor(80, { unavailable: true });
    assert.strictEqual(forcedUnavail.state, 'unavailable');
    assert.notStrictEqual(forcedUnavail.hex, redMax.hex);

    const inProg = getDeviationColor(-40, { inProgress: true });
    assert.strictEqual(inProg.state, 'in_progress');
    assert.notStrictEqual(inProg.hex, redMax.hex);
    assert.notStrictEqual(inProg.hex, forcedUnavail.hex);
  });

  test('DC-7: All seven canonical nutrients are covered cleanly', () => {
    assert.strictEqual(ALL_NUTRIENTS.length, 7);
    const samplePcts = [0, 1.2, -3.4, 6.8, -11.5, 19.2, -35.0];
    ALL_NUTRIENTS.forEach((nutrient, idx) => {
      const pct = samplePcts[idx];
      const c = getDeviationColor(pct);
      const text = formatSignedDeviationPercent(pct);
      assert.ok(c.oklch.startsWith('oklch('), `${nutrient} should yield OKLCH color`);
      assert.ok(text.endsWith('%'), `${nutrient} should format as percentage`);
    });
  });

  console.log(`\nDeviation color test suite completed: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
  return { passed, failed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runDeviationColorTestSuite();
}
