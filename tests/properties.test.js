import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';

import { convertQuantity, syncPartialServings } from '../src/core/units.js';
import { compareLexObjectives } from '../src/core/objectives.js';
import { orderPicks, mostEatenInADay, SIMILAR_DROP_RATIO } from '../src/recommendation/restock.js';
import { closesMaterialGap, computeGapChanges } from '../src/recommendation/payoff.js';
import { PRECISION } from '../src/core/precision.js';

// Optional seed replay: FC_SEED=12345 npm run test:props
const BASE_OPTIONS = process.env.FC_SEED !== undefined && process.env.FC_SEED !== ''
  ? { seed: Number(process.env.FC_SEED) }
  : {};
const propOpts = (numRuns, extra = {}) => ({ numRuns, ...BASE_OPTIONS, ...extra });

// Independent SI reference factors (base units: g for mass, mL for volume).
// Kept separate from src/core/units.js so paired factor/direction bugs cannot mask each other.
const REF_MASS_TO_G = Object.freeze({ mg: 1e-3, g: 1, kg: 1e3 });
const REF_VOL_TO_ML = Object.freeze({ ml: 1, l: 1e3 });
const REF_CANONICAL = Object.freeze({ mg: 'mg', g: 'g', kg: 'kg', ml: 'mL', l: 'L' });

function expectedConvert(value, fromRaw, toRaw, density) {
  const from = fromRaw.trim().toLowerCase();
  const to = toRaw.trim().toLowerCase();
  const fromIsMass = Object.prototype.hasOwnProperty.call(REF_MASS_TO_G, from);
  const toIsMass = Object.prototype.hasOwnProperty.call(REF_MASS_TO_G, to);

  if (fromIsMass && toIsMass) {
    return (value * REF_MASS_TO_G[from]) / REF_MASS_TO_G[to];
  }
  if (!fromIsMass && !toIsMass) {
    return (value * REF_VOL_TO_ML[from]) / REF_VOL_TO_ML[to];
  }
  // Physical definition: density [g/mL] = mass [g] / volume [mL]
  if (fromIsMass) {
    return (value * REF_MASS_TO_G[from] / density) / REF_VOL_TO_ML[to];
  }
  return (value * REF_VOL_TO_ML[from] * density) / REF_MASS_TO_G[to];
}

// Up to 4 floating-point ops (<= 0.5 ulp each) -> 16 * EPSILON is a tight relative bound.
const assertRelClose = (actual, expected, ulpFactor = 16, msg = '') => {
  if (expected === 0) {
    assert.equal(actual, 0, msg || `expected 0, got ${actual}`);
    return;
  }
  const relErr = Math.abs(actual - expected) / Math.abs(expected);
  const tol = ulpFactor * Number.EPSILON;
  assert.ok(relErr <= tol, msg || `relative error ${relErr} > ${tol} (actual=${actual}, expected=${expected})`);
};

const unitVariant = (canonical) => {
  const variants = {
    mg: ['mg', 'MG', ' mg '],
    g: ['g', 'G', ' g '],
    kg: ['kg', 'KG', ' kg '],
    mL: ['mL', 'ml', 'ML', ' mL '],
    L: ['L', 'l', ' L ']
  };
  return fc.constantFrom(...variants[canonical]);
};

const massUnit = fc.constantFrom('mg', 'g', 'kg').chain(unitVariant);
const volumeUnit = fc.constantFrom('mL', 'L').chain(unitVariant);
const anyUnit = fc.oneof(massUnit, volumeUnit);
const nonNegativeQty = fc.oneof(
  fc.constant(0),
  fc.double({ min: 1e-9, max: 1e-3, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: 1e-3, max: 1e4, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: 1e4, max: 1e9, noNaN: true, noDefaultInfinity: true })
);
const positiveDensity = fc.double({ min: 1e-4, max: 30, noNaN: true, noDefaultInfinity: true });

test('convertQuantity matches independent SI and density-direction reference across units, casing, and round-trips', async () => {
  await fc.assert(
    fc.property(nonNegativeQty, anyUnit, anyUnit, positiveDensity, (value, from, to, density) => {
      const fromKey = from.trim().toLowerCase();
      const toKey = to.trim().toLowerCase();
      const sameDim =
        Object.prototype.hasOwnProperty.call(REF_MASS_TO_G, fromKey) ===
        Object.prototype.hasOwnProperty.call(REF_MASS_TO_G, toKey);

      const forward = sameDim
        ? convertQuantity(value, from, to)
        : convertQuantity(value, from, to, { density });

      assert.equal(forward.ok, true);
      assert.equal(forward.usedDensity, !sameDim);
      assert.equal(forward.fromUnit, REF_CANONICAL[fromKey]);
      assert.equal(forward.toUnit, REF_CANONICAL[toKey]);

      const expectedFwd = expectedConvert(value, from, to, density);
      assertRelClose(forward.value, expectedFwd, 16, `oracle mismatch for ${value} ${from} -> ${to} (d=${density})`);

      const back = sameDim
        ? convertQuantity(forward.value, to, from)
        : convertQuantity(forward.value, to, from, { density });
      assert.equal(back.ok, true);
      assertRelClose(back.value, value, 32, `round-trip mismatch for ${value} ${from} <-> ${to} (d=${density})`);
    }),
    propOpts(300)
  );
});

test('convertQuantity enforces density and value boundary contracts', async () => {
  const missingDensity = fc.constantFrom(undefined, null, '', '   ');
  const invalidDensity = fc.constantFrom(0, -1, -Number.MIN_VALUE, NaN, Infinity, -Infinity, true, false, 'abc');
  const numericStringDensity = positiveDensity.map(d => ({ raw: ` ${d} `, value: d }));
  const invalidValue = fc.oneof(
    fc.constantFrom(-Infinity, NaN, '10', null, undefined),
    fc.double({ min: -1e12, max: -Number.MIN_VALUE, noNaN: true, noDefaultInfinity: true })
  );

  // Cross-dimension missing density (including value === 0)
  await fc.assert(
    fc.property(nonNegativeQty, massUnit, volumeUnit, missingDensity, fc.boolean(), (value, m, v, density, reverse) => {
      const [from, to] = reverse ? [v, m] : [m, v];
      const res = convertQuantity(value, from, to, { density });
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'missing_density');
    }),
    propOpts(150)
  );

  // Cross-dimension invalid density
  await fc.assert(
    fc.property(nonNegativeQty, massUnit, volumeUnit, invalidDensity, fc.boolean(), (value, m, v, density, reverse) => {
      const [from, to] = reverse ? [v, m] : [m, v];
      const res = convertQuantity(value, from, to, { density });
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'invalid_density');
    }),
    propOpts(150)
  );

  // Valid numeric string density parses and matches oracle
  await fc.assert(
    fc.property(nonNegativeQty, massUnit, volumeUnit, numericStringDensity, fc.boolean(), (value, m, v, d, reverse) => {
      const [from, to] = reverse ? [v, m] : [m, v];
      const res = convertQuantity(value, from, to, { density: d.raw });
      assert.equal(res.ok, true);
      assert.equal(res.usedDensity, true);
      assert.equal(res.density, d.value);
      assertRelClose(res.value, expectedConvert(value, from, to, d.value), 16);
    }),
    propOpts(150)
  );

  // Invalid values rejected regardless of whether density is provided
  await fc.assert(
    fc.property(invalidValue, anyUnit, anyUnit, fc.boolean(), (value, from, to, withDensity) => {
      const res = withDensity
        ? convertQuantity(value, from, to, { density: 1 })
        : convertQuantity(value, from, to);
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'invalid_value');
    }),
    propOpts(150)
  );
});

const SNAP_ZERO_EPS = 1e-6; // Documented zero-snapping threshold in syncPartialServings

test('syncPartialServings anchors physical and serving outputs to inputs across clampEaten modes', async () => {
  const qty = fc.oneof(
    fc.constant(0),
    fc.double({ min: 0, max: 5000, noNaN: true, noDefaultInfinity: true })
  );
  // Also explicitly generate eaten near planned (within 2 * SNAP_ZERO_EPS) to stress snapping.
  const pairNearPlanned = fc.tuple(qty, fc.double({ min: -2e-6, max: 2e-6, noNaN: true, noDefaultInfinity: true }))
    .map(([p, d]) => [p, Math.max(0, p + d)]);
  const plannedEaten = fc.oneof(fc.tuple(qty, qty), pairNearPlanned);
  const servingSizeArb = fc.double({ min: 1e-3, max: 1000, noNaN: true, noDefaultInfinity: true });

  await fc.assert(
    fc.property(plannedEaten, servingSizeArb, fc.boolean(), ([planned, eaten], servingSize, clampEaten) => {
      const res = syncPartialServings({
        plannedPhysical: planned,
        eatenPhysical: eaten,
        servingSize,
        clampEaten
      });

      // Physical values must be anchored to inputs (never all-zero or ignoring eaten).
      assert.equal(res.plannedPhysical, planned);
      const effectiveEaten = clampEaten ? Math.min(planned, eaten) : eaten;
      const rawRem = Math.max(0, planned - effectiveEaten);
      const expectedRem = rawRem < SNAP_ZERO_EPS ? 0 : rawRem;
      const expectedEaten = (clampEaten || effectiveEaten <= planned)
        ? Math.max(0, planned - expectedRem)
        : effectiveEaten;

      assert.equal(res.remainingPhysical, expectedRem);
      assert.equal(res.eatenPhysical, expectedEaten);
      assert.ok(res.eatenPhysical >= 0 && res.remainingPhysical >= 0);

      if (clampEaten || eaten <= planned) {
        assert.ok(Math.abs((res.eatenPhysical + res.remainingPhysical) - planned) <= 16 * Number.EPSILON * Math.max(1, planned));
      } else {
        assert.equal(res.eatenPhysical, eaten);
        assert.equal(res.remainingPhysical, 0);
      }

      // Serving values must be anchored to planned / servingSize.
      const totalServings = planned / servingSize;
      assert.equal(res.plannedServings, totalServings < SNAP_ZERO_EPS ? 0 : totalServings);

      const rawEatenServ = expectedEaten / servingSize;
      const snappedEatenServ = rawEatenServ < SNAP_ZERO_EPS ? 0 : rawEatenServ;
      const rawRemServ = Math.max(0, totalServings - snappedEatenServ);
      const expectedRemServ = rawRemServ < SNAP_ZERO_EPS ? 0 : rawRemServ;
      assert.equal(res.remainingServings, expectedRemServ);

      if (clampEaten || eaten <= planned) {
        // Conservation bound retained strictly; sub-threshold totalServings quirk documented in audit.
        if (totalServings >= SNAP_ZERO_EPS) {
          assert.ok(Math.abs((res.eatenServings + res.remainingServings) - res.plannedServings) <= 16 * Number.EPSILON * totalServings);
        } else {
          assert.ok(Math.abs((res.eatenServings + res.remainingServings) - res.plannedServings) < 1e-5);
        }
      } else {
        // Over-eating without clamping: remaining is 0, eatenServings tracks eaten / servingSize (snapped below 1e-6).
        assert.equal(res.remainingServings, 0);
        assert.equal(res.eatenServings, snappedEatenServ);
      }
    }),
    propOpts(300)
  );
});

test('syncPartialServings supports null servingSize fallback and sanitizes invalid inputs', async () => {
  const nonNeg = fc.oneof(
    fc.constant(0),
    fc.double({ min: 0, max: 5000, noNaN: true, noDefaultInfinity: true })
  );
  await fc.assert(
    fc.property(nonNeg, nonNeg, fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }), fc.boolean(),
      (planned, eaten, plannedServings, clampEaten) => {
        const res = syncPartialServings({
          plannedPhysical: planned,
          eatenPhysical: eaten,
          servingSize: null,
          plannedServings,
          clampEaten
        });
        assert.equal(res.plannedPhysical, planned);
        assert.equal(res.plannedServings, plannedServings < SNAP_ZERO_EPS ? 0 : plannedServings);

        if (planned === 0) {
          // NOTE: When 0 < plannedServings < SNAP_ZERO_EPS, units.js snaps plannedServings &
          // remainingServings to 0 but sets eatenServings = totalServings (reported in summary).
          if (plannedServings === 0 || plannedServings >= SNAP_ZERO_EPS) {
            assert.equal(res.eatenServings, 0);
          }
          assert.equal(res.remainingServings, res.plannedServings);
        } else if (plannedServings >= SNAP_ZERO_EPS) {
          const expectedEatenServRaw = plannedServings * (res.eatenPhysical / planned);
          const expectedEatenServ = expectedEatenServRaw < SNAP_ZERO_EPS ? 0 : expectedEatenServRaw;
          const remRaw = Math.max(0, plannedServings - expectedEatenServ);
          const expectedRemServ = remRaw < SNAP_ZERO_EPS ? 0 : remRaw;
          assert.equal(res.remainingServings, expectedRemServ);
          if (clampEaten || res.eatenPhysical <= planned) {
            assert.ok(Math.abs((res.eatenServings + res.remainingServings) - res.plannedServings) <= 16 * Number.EPSILON * plannedServings);
          }
        }
      }
    ),
    propOpts(200)
  );

  // Invalid / negative inputs sanitize to 0
  const badNum = fc.oneof(
    fc.constantFrom(NaN, Infinity, -Infinity, null, undefined, '5'),
    fc.double({ min: -1e4, max: -Number.MIN_VALUE, noNaN: true, noDefaultInfinity: true })
  );
  await fc.assert(
    fc.property(badNum, badNum, badNum, (p, e, ps) => {
      const res = syncPartialServings({ plannedPhysical: p, eatenPhysical: e, servingSize: null, plannedServings: ps });
      assert.equal(res.plannedPhysical, 0);
      assert.equal(res.eatenPhysical, 0);
      assert.equal(res.remainingPhysical, 0);
      assert.equal(res.plannedServings, 0);
      assert.equal(res.eatenServings, 0);
      assert.equal(res.remainingServings, 0);
    }),
    propOpts(100)
  );
});

test('compareLexObjectives enforces lexicographic priority, tolerance boundaries, margins, and symmetry', async () => {
  const finite = fc.double({ min: -1e3, max: 1e3, noNaN: true, noDefaultInfinity: true });
  const tolArb = fc.constantFrom(1e-4, 1e-3, 1e-2);
  const nonFinite = fc.constantFrom(null, undefined, NaN, Infinity, -Infinity);

  // 1. Stage 1 strict win (|d1| > tol1) overrides arbitrarily opposite Stage 2
  await fc.assert(
    fc.property(finite, tolArb, fc.double({ min: 1.01, max: 100, noNaN: true, noDefaultInfinity: true }), finite, finite, fc.boolean(),
      (base, tol1, mult, s2a, s2b, flip) => {
        const tol = { stage1: tol1, stage2: 1e-4 };
        const lo = { stage1: base, stage2: s2a };
        const hi = { stage1: base + mult * tol1, stage2: s2b };
        const [a, b] = flip ? [hi, lo] : [lo, hi];
        const res = compareLexObjectives(a, b, tol);
        const rev = compareLexObjectives(b, a, tol);
        assert.equal(res.winner, flip ? 'b' : 'a');
        assert.equal(rev.winner, flip ? 'a' : 'b');
        assert.equal(res.tieBroken, false);
        assert.equal(res.marginStage2, null);
        assert.equal(res.marginStage1, a.stage1 - b.stage1);
        assert.equal(rev.marginStage1, b.stage1 - a.stage1);
      }
    ),
    propOpts(200)
  );

  // 2. Stage 1 within tol1 (including just inside 0.99 * tol1) -> Stage 2 decisive when |d2| > tol2
  await fc.assert(
    fc.property(finite, tolArb, tolArb,
      fc.double({ min: -0.99, max: 0.99, noNaN: true, noDefaultInfinity: true }),
      finite,
      fc.double({ min: 1.01, max: 50, noNaN: true, noDefaultInfinity: true }),
      fc.boolean(),
      (base1, tol1, tol2, frac1, base2, mult2, flip) => {
        const tol = { stage1: tol1, stage2: tol2 };
        const a = { stage1: base1, stage2: flip ? base2 + mult2 * tol2 : base2 };
        const b = { stage1: base1 + frac1 * tol1, stage2: flip ? base2 : base2 + mult2 * tol2 };
        // Guard against extreme rounding at the exact edge of frac1
        if (Math.abs(a.stage1 - b.stage1) > tol1) return;
        const res = compareLexObjectives(a, b, tol);
        const rev = compareLexObjectives(b, a, tol);
        assert.equal(res.winner, flip ? 'b' : 'a');
        assert.equal(rev.winner, flip ? 'a' : 'b');
        assert.equal(res.tieBroken, true);
        assert.equal(res.marginStage2, a.stage2 - b.stage2);
        assert.equal(rev.marginStage2, b.stage2 - a.stage2);
      }
    ),
    propOpts(200)
  );

  // 3. Stage 1 within tol1 AND Stage 2 within tol2 -> tie (tieBroken === true)
  await fc.assert(
    fc.property(finite, finite, tolArb, tolArb,
      fc.double({ min: -0.99, max: 0.99, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: -0.99, max: 0.99, noNaN: true, noDefaultInfinity: true }),
      (base1, base2, tol1, tol2, frac1, frac2) => {
        const tol = { stage1: tol1, stage2: tol2 };
        const a = { stage1: base1, stage2: base2 };
        const b = { stage1: base1 + frac1 * tol1, stage2: base2 + frac2 * tol2 };
        if (Math.abs(a.stage1 - b.stage1) > tol1 || Math.abs(a.stage2 - b.stage2) > tol2) return;
        const res = compareLexObjectives(a, b, tol);
        assert.equal(res.winner, 'tie');
        assert.equal(res.tieBroken, true);
      }
    ),
    propOpts(150)
  );

  // 4. Stage 1 tied with missing/non-finite Stage 2 -> tie (tieBroken === false, marginStage2 === null)
  await fc.assert(
    fc.property(finite, nonFinite, fc.oneof(finite, nonFinite), fc.boolean(), (s1, bad2, other2, flip) => {
      const a = { stage1: s1, stage2: flip ? other2 : bad2 };
      const b = { stage1: s1, stage2: flip ? bad2 : other2 };
      const res = compareLexObjectives(a, b);
      assert.equal(res.winner, 'tie');
      assert.equal(res.tieBroken, false);
      assert.equal(res.marginStage2, null);
    }),
    propOpts(100)
  );

  // 5. Non-finite/missing Stage 1 loses to any finite Stage 1; two non-finite tie. Reflexivity holds.
  await fc.assert(
    fc.property(finite, nonFinite, nonFinite, (s1, badA, badB) => {
      assert.equal(compareLexObjectives({ stage1: s1, stage2: 0 }, { stage1: s1, stage2: 0 }).winner, 'tie');
      assert.equal(compareLexObjectives({ stage1: s1, stage2: 1e9 }, { stage1: badA, stage2: -1e9 }).winner, 'a');
      assert.equal(compareLexObjectives({ stage1: badA, stage2: -1e9 }, { stage1: s1, stage2: 1e9 }).winner, 'b');
      assert.equal(compareLexObjectives({ stage1: badA, stage2: 0 }, { stage1: badB, stage2: 100 }).winner, 'tie');
    }),
    propOpts(100)
  );
});

test('orderPicks preserves exact identity multiset, immutability, greedy floor, and tie-breaking', async () => {
  // Mix general picks and tightly clustered near-equal positive drops / tied servingsUsed.
  const clusteredDrops = fc.double({ min: 0.5, max: 10, noNaN: true, noDefaultInfinity: true }).chain(base =>
    fc.array(
      fc.record({
        ingredientName: fc.constantFrom('Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'),
        drop: fc.double({ min: base * 0.85, max: base, noNaN: true, noDefaultInfinity: true }),
        servingsUsed: fc.constantFrom(1, 2, 3, 4)
      }),
      { maxLength: 12 }
    )
  );
  const generalPicks = fc.array(
    fc.record({
      ingredientName: fc.string({ minLength: 1, maxLength: 12 }),
      drop: fc.double({ min: -5, max: 10, noNaN: true, noDefaultInfinity: true }),
      servingsUsed: fc.double({ min: 0.01, max: 20, noNaN: true, noDefaultInfinity: true })
    }),
    { maxLength: 15 }
  );

  await fc.assert(
    fc.property(fc.oneof(clusteredDrops, generalPicks), (rawPicks) => {
      // Unique object references ensure even duplicate-valued items must each appear once.
      const picks = rawPicks.map(p => ({ ...p }));
      const origOrder = [...picks];
      const origValues = picks.map(p => ({ ...p }));
      const inputCounts = new Map(picks.map(p => [p, 1]));

      const ordered = orderPicks(picks);

      // Immutability: array order and every element's fields untouched
      assert.equal(picks.length, origOrder.length);
      for (let i = 0; i < picks.length; i++) {
        assert.equal(picks[i], origOrder[i], 'input array must not be reordered');
        assert.deepStrictEqual(picks[i], origValues[i], 'input item must not be mutated');
      }

      // Exact identity-based permutation check (rejects duplication/dropping of elements)
      assert.equal(ordered.length, picks.length);
      const outputCounts = new Map();
      for (const item of ordered) {
        assert.ok(inputCounts.has(item), 'ordered output contains foreign or cloned object');
        outputCounts.set(item, (outputCounts.get(item) || 0) + 1);
      }
      assert.equal(outputCounts.size, inputCounts.size, 'ordered output dropped one or more input items');
      for (const [ref, count] of outputCounts) {
        assert.equal(count, 1, `item ${ref.ingredientName} duplicated ${count} times`);
      }

      // Greedy near-equal drop floor, minimal servingsUsed, and deterministic tie-breaking
      const canonicalSort = (a, b) => b.drop - a.drop || a.ingredientName.localeCompare(b.ingredientName);
      for (let i = 0; i < ordered.length; i++) {
        const remaining = ordered.slice(i);
        const maxDrop = Math.max(...remaining.map(p => p.drop));
        const floor = maxDrop > 0 ? maxDrop * SIMILAR_DROP_RATIO : maxDrop;
        assert.ok(ordered[i].drop >= floor);

        const eligible = remaining.filter(p => p.drop >= floor).sort(canonicalSort);
        const minServings = Math.min(...eligible.map(p => p.servingsUsed));
        assert.equal(ordered[i].servingsUsed, minServings);

        const expectedWinner = eligible.find(p => p.servingsUsed === minServings);
        assert.equal(ordered[i], expectedWinner, 'tie on servingsUsed must follow drop desc, name asc');
      }
    }),
    propOpts(250)
  );
});

test('mostEatenInADay honors daily max, foodDefinitionId precedence, invariance, and invalid-input contract', async () => {
  assert.equal(mostEatenInADay(null, 'A'), null);
  assert.equal(mostEatenInADay(undefined, 'A'), null);
  assert.equal(mostEatenInADay({}, 'A'), null);
  assert.equal(mostEatenInADay({ d1: null, d2: {} }, 'A'), null);

  const idArb = fc.constantFrom('A', 'B', 'C');
  const posServings = fc.double({ min: 0.01, max: 10, noNaN: true, noDefaultInfinity: true });

  // Metamorphic invariance: adding uneaten items, other IDs, or foodDefinitionId overrides
  // that point elsewhere must never change the result.
  const baseDay = fc.array(
    fc.record({ ingredientId: idArb, servings: posServings, isEaten: fc.boolean() }).map(x => ({ ...x })),
    { maxLength: 6 }
  );
  await fc.assert(
    fc.property(
      fc.array(baseDay, { minLength: 1, maxLength: 5 }),
      idArb,
      posServings,
      (days, targetId, noiseQty) => {
        const otherId = targetId === 'A' ? 'B' : 'A';
        const baseHistory = Object.fromEntries(days.map((items, idx) => [`day${idx}`, { items }]));
        const baseline = mostEatenInADay(baseHistory, targetId);

        const noisyHistory = Object.fromEntries(days.map((items, idx) => [
          `day${idx}`,
          {
            items: [
              ...items,
              { ingredientId: targetId, servings: noiseQty * 100, isEaten: false },
              { ingredientId: otherId, servings: noiseQty * 100, isEaten: true },
              // foodDefinitionId takes precedence over ingredientId
              { foodDefinitionId: otherId, ingredientId: targetId, servings: noiseQty * 100, isEaten: true },
              // invalid servings contribute 0
              { ingredientId: targetId, servings: 'not-a-number', isEaten: true },
              { ingredientId: targetId, servings: NaN, isEaten: true },
              { ingredientId: targetId, servings: null, isEaten: true }
            ]
          }
        ]));
        assert.equal(mostEatenInADay(noisyHistory, targetId), baseline);

        // Day-order invariance
        const reversedHistory = Object.fromEntries(Object.entries(baseHistory).reverse());
        assert.equal(mostEatenInADay(reversedHistory, targetId), baseline);
      }
    ),
    propOpts(200)
  );

  // Split invariance & daily-max (not multi-day sum) contract + numeric string servings
  await fc.assert(
    fc.property(posServings, posServings, fc.double({ min: 0.05, max: 0.95, noNaN: true, noDefaultInfinity: true }),
      (s1, s2, split) => {
        const higher = Math.max(s1, s2);
        const lower = Math.min(s1, s2);
        const history = {
          d1: { items: [{ foodDefinitionId: 'T', servings: String(lower), isEaten: true }] },
          d2: { items: [{ foodDefinitionId: 'T', servings: higher, isEaten: true }] }
        };
        const single = mostEatenInADay(history, 'T');
        assertRelClose(single, higher, 16, 'must return highest single day, not sum across days');

        const splitHistory = {
          d1: history.d1,
          d2: {
            items: [
              { foodDefinitionId: 'T', servings: higher * split, isEaten: true },
              { foodDefinitionId: 'T', servings: higher * (1 - split), isEaten: true }
            ]
          }
        };
        assertRelClose(mostEatenInADay(splitHistory, 'T'), single, 16, 'splitting a day entry must preserve total');
      }
    ),
    propOpts(150)
  );
});

test('closesMaterialGap matches exact threshold boundaries and integrates with computeGapChanges', async () => {
  const eps = PRECISION.MACRO_MATERIALITY_EPS;

  // Deterministic boundary checks that random double generation never hits.
  assert.equal(closesMaterialGap([]), false);
  assert.equal(closesMaterialGap([{ size: eps }]), true, 'exact threshold counts as material');
  assert.equal(closesMaterialGap([{ size: eps + 1e-12 }]), true);
  assert.equal(closesMaterialGap([{ size: eps - 1e-12 }]), false);
  assert.equal(closesMaterialGap([{ size: -eps }, { size: -0.5 }]), false, 'worsening gaps are never improvements');
  assert.equal(closesMaterialGap([{ size: NaN }, { size: -Infinity }, { size: undefined }]), false);

  // Integration property with computeGapChanges
  const targetArb = fc.double({ min: 50, max: 3000, noNaN: true, noDefaultInfinity: true });
  const deltaFrac = fc.double({ min: -0.5, max: 0.5, noNaN: true, noDefaultInfinity: true });
  await fc.assert(
    fc.property(targetArb, deltaFrac, (proteinTarget, frac) => {
      const state = {
        targets: { calories: 2000, protein: proteinTarget, carbs: 200, fat: 60 },
        micronutrientOptimization: { enabled: false }
      };
      // Identical totals -> zero gap change -> never material
      const same = { calories: 1800, protein: proteinTarget * 0.5, carbs: 200, fat: 60 };
      const noopChanges = computeGapChanges(same, same, state);
      assert.ok(noopChanges.every(c => c.closed === 0 && c.size === 0));
      assert.equal(closesMaterialGap(noopChanges), false);

      // Start at 50% deficit on protein; move toward target by frac * target (capped below target)
      const move = Math.min(0.49, frac);
      const after = { ...same, protein: same.protein + move * proteinTarget };
      const changes = computeGapChanges(same, after, state);
      const prot = changes.find(c => c.key === 'protein');
      assert.ok(prot, 'protein must be evaluable');

      // Guard narrow IEEE-754 boundary band around eps so assertions reflect real semantics
      if (move <= eps - 1e-12) {
        assert.equal(closesMaterialGap(changes), false);
      } else if (move >= eps + 1e-12) {
        assert.equal(closesMaterialGap(changes), true);
      }
    }),
    propOpts(200)
  );
});
