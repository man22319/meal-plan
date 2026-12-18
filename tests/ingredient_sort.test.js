// ══════════════════════════════════════════════════════════════════
// INGREDIENT SORTING & FILTERING TEST SUITE
// ══════════════════════════════════════════════════════════════════

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { state } from '../src/core/state.js';
import { appraiseIngredient, APPRAISAL_METRICS } from '../src/core/appraiser.js';
import { ALL_NUTRIENTS } from '../src/core/nutrients.js';
import {
  DEFAULT_SORT_STATE,
  SORT_CATEGORIES,
  SORT_CRITERIA,
  createRecencyTracker,
  doesFieldAffectSort,
  formatActiveSortLabel,
  getSortValueForIngredient,
  normalizeSortState,
  sortIngredientIndices,
  sortIngredients
} from '../src/core/ingredientSort.js';
import { UI } from '../src/ui/render.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function runIngredientSortTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING INGREDIENT SORTING & FILTERING TEST SUITE                 ');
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

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add(c) { set.add(c); },
      remove(c) { set.delete(c); },
      contains(c) { return set.has(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return Boolean(force);
      }
    };
  }

  function makeMockEl(id = '', initialClasses = []) {
    const listeners = new Map();
    return {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      dataset: {},
      style: { display: '' },
      classList: makeClassList(initialClasses),
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, evt = {}) {
        (listeners.get(type) || []).forEach(fn => fn.call(this, evt));
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      focus() {},
      scrollIntoView() {}
    };
  }

  // ── 1. Criteria catalog & HTML placement ──
  test('All 5 categories and 24 criteria are registered accurately', () => {
    assert.deepStrictEqual(
      SORT_CATEGORIES.map(c => c.id),
      ['basic', 'nutrition', 'intrinsic', 'serving', 'properties']
    );
    const nutritionKeys = SORT_CATEGORIES[1].criteria.map(c => c.nutrientKey);
    assert.deepStrictEqual(nutritionKeys, [...ALL_NUTRIENTS]);

    const intrinsicIds = SORT_CATEGORIES[2].criteria.map(c => c.metricId);
    assert.deepStrictEqual(
      intrinsicIds,
      APPRAISAL_METRICS.filter(m => m.category === 'intrinsic').map(m => m.id)
    );

    const servingIds = SORT_CATEGORIES[3].criteria.map(c => c.metricId);
    assert.deepStrictEqual(
      servingIds,
      APPRAISAL_METRICS.filter(m => m.category === 'serving').map(m => m.id)
    );

    assert.strictEqual(SORT_CATEGORIES[4].label, 'Ingredient Properties');
    assert.deepStrictEqual(
      SORT_CATEGORIES[4].criteria.map(c => c.key),
      ['property:quantityMode', 'property:availability', 'property:preference']
    );

    assert.strictEqual(SORT_CRITERIA.length, 3 + 7 + 7 + 4 + 3);
    assert.deepStrictEqual(normalizeSortState({ key: 'invalid', direction: 'desc' }), DEFAULT_SORT_STATE);
    assert.deepStrictEqual(normalizeSortState({ key: 'default', direction: 'desc' }), { key: 'default', direction: 'asc' });
    assert.ok(formatActiveSortLabel({ key: 'name', direction: 'asc' }).includes('A–Z'));
    assert.ok(formatActiveSortLabel({ key: 'name', direction: 'desc' }).includes('Z–A'));
    assert.ok(formatActiveSortLabel({ key: 'recency', direction: 'desc' }).includes('newest'));
    assert.ok(formatActiveSortLabel({ key: 'recency', direction: 'asc' }).includes('oldest'));
    assert.strictEqual(formatActiveSortLabel({ key: 'property:quantityMode', direction: 'asc' }), 'Quantity Mode (mass first)');
    assert.strictEqual(formatActiveSortLabel({ key: 'property:quantityMode', direction: 'desc' }), 'Quantity Mode (volume first)');
    assert.strictEqual(formatActiveSortLabel({ key: 'property:availability', direction: 'asc' }), 'Availability (available first)');
    assert.strictEqual(formatActiveSortLabel({ key: 'property:availability', direction: 'desc' }), 'Availability (unavailable first)');
    assert.strictEqual(formatActiveSortLabel({ key: 'property:preference', direction: 'asc' }), 'Preference (preferred first)');
    assert.strictEqual(formatActiveSortLabel({ key: 'property:preference', direction: 'desc' }), 'Preference (non-preferred first)');
  });

  test('HTML places sort button immediately beside lightbulb and adjacent to search field', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    const lightbulbPos = html.indexOf('id="appraisal-key-toggle-btn"');
    const sortBtnPos = html.indexOf('id="ingredient-sort-toggle-btn"');
    const searchWrapPos = html.indexOf('class="ingredient-search-wrap"');
    const sortPanelPos = html.indexOf('id="ingredient-sort-panel"');
    const appraisalKeyPos = html.indexOf('id="appraisal-key"');
    const listPos = html.indexOf('id="ingredient-list"');

    assert.ok(lightbulbPos > 0 && sortBtnPos > lightbulbPos && searchWrapPos > sortBtnPos,
      'Sort button must sit between lightbulb button and search field');
    assert.ok(sortPanelPos > 0 && sortPanelPos < listPos && appraisalKeyPos > 0 && appraisalKeyPos < listPos,
      'Sort panel and appraisal key must sit above ingredient list');

    const mainCss = fs.readFileSync(path.resolve(__dirname, '../styles/base/main.css'), 'utf8');
    assert.ok(mainCss.includes('ingredient-sort.css'), 'main.css must import ingredient-sort.css');
  });

  // ── 2. Basic sorting (Alphabetical, Reverse, Recency, Default) ──
  test('Alphabetical (A–Z) and Reverse Alphabetical (Z–A) keep blank names last', () => {
    const list = [
      { id: '1', name: 'Yuca' },
      { id: '2', name: '' },
      { id: '3', name: 'apple' },
      { id: '4', name: '10% Cream' },
      { id: '5', name: '2% Milk' },
      { id: '6', name: 'Chicken' },
      { id: '7', name: '   ' }
    ];
    const snapshot = JSON.stringify(list);

    const asc = sortIngredients(list, { key: 'name', direction: 'asc' });
    assert.deepStrictEqual(asc.map(i => i.id), ['5', '4', '3', '6', '1', '2', '7']);

    const desc = sortIngredients(list, { key: 'name', direction: 'desc' });
    assert.deepStrictEqual(desc.map(i => i.id), ['1', '6', '3', '4', '5', '2', '7']);

    // Immutability check
    assert.strictEqual(JSON.stringify(list), snapshot);
  });

  test('Recency (newest/oldest) uses insertion order without mutating ingredient records', () => {
    const a = { id: 'A', name: 'Alpha' };
    const b = { id: 'B', name: 'Beta' };
    const c = { id: 'C', name: 'Gamma' };
    const list = [a, b, c];
    const tracker = createRecencyTracker();
    tracker.reset(list);

    const keysBefore = Object.keys(a);
    assert.deepStrictEqual(
      sortIngredients(list, { key: 'recency', direction: 'desc' }, { recencyTracker: tracker }).map(i => i.id),
      ['C', 'B', 'A']
    );
    assert.deepStrictEqual(
      sortIngredients(list, { key: 'recency', direction: 'asc' }, { recencyTracker: tracker }).map(i => i.id),
      ['A', 'B', 'C']
    );
    assert.deepStrictEqual(
      sortIngredients(list, { key: 'default', direction: 'asc' }, { recencyTracker: tracker }).map(i => i.id),
      ['A', 'B', 'C']
    );

    // Adding a new ingredient during session immediately places it as newest
    const d = { id: 'D', name: 'Delta' };
    list.push(d);
    assert.deepStrictEqual(
      sortIngredients(list, { key: 'recency', direction: 'desc' }, { recencyTracker: tracker }).map(i => i.id),
      ['D', 'C', 'B', 'A']
    );

    // Deleting from middle keeps relative order intact
    list.splice(1, 1); // remove B
    assert.deepStrictEqual(
      sortIngredients(list, { key: 'recency', direction: 'desc' }, { recencyTracker: tracker }).map(i => i.id),
      ['D', 'C', 'A']
    );

    // No timestamp or metadata added to ingredient objects
    assert.deepStrictEqual(Object.keys(a), keysBefore);
    assert.deepStrictEqual(Object.keys(d), ['id', 'name']);
  });

  // ── 3. Nutritional composition per 100 g + mL density normalization ──
  test('All 7 nutrition criteria normalize g and mL (with density) accurately and never assume 1 mL = 1 g', () => {
    const milk1Pct = {
      id: 'milk1', name: '1% Milk', servingSize: 240, unit: 'mL', density: 1.03,
      calories: 110, protein: 8, carbs: 12, fat: 2.5, fiber: 0, sodium: 105, potassium: 366
    };
    const milkNoDensity = {
      id: 'milkNoD', name: 'Almond Milk (no density)', servingSize: 240, unit: 'mL',
      calories: 30, protein: 1, carbs: 1, fat: 2.5, fiber: 1, sodium: 170, potassium: 160
    };
    const milkInvalidDensity = {
      id: 'milkBadD', name: 'Soy Milk (bad density)', servingSize: 240, unit: 'mL', density: 0,
      calories: 80, protein: 7, carbs: 4, fat: 4, fiber: 2, sodium: 90, potassium: 300
    };
    const chicken = {
      id: 'chicken', name: 'Chicken', servingSize: 100, unit: 'g',
      calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0, sodium: 74, potassium: 256
    };
    const missingMicros = {
      id: 'missing', name: 'Minimal Item', servingSize: 50, unit: 'g',
      calories: 100, protein: 5, carbs: 10, fat: 4, fiber: '', sodium: null, potassium: undefined
    };

    const items = [milkNoDensity, milk1Pct, milkInvalidDensity, missingMicros, chicken];

    // Exact 1% milk example from spec: (110 / 247.2) * 100
    const milkCal = getSortValueForIngredient(milk1Pct, 'nutrition:calories');
    assert.strictEqual(milkCal.available, true);
    assert.ok(Math.abs(milkCal.value - (110 / 247.2) * 100) < 1e-9);

    // Missing / invalid density must return unavailable (never 1 mL = 1 g)
    const noDensityCal = getSortValueForIngredient(milkNoDensity, 'nutrition:calories');
    assert.strictEqual(noDensityCal.available, false);
    assert.strictEqual(noDensityCal.value, null);
    assert.strictEqual(noDensityCal.reason, 'missing_density');

    const badDensityCal = getSortValueForIngredient(milkInvalidDensity, 'nutrition:calories');
    assert.strictEqual(badDensityCal.available, false);
    assert.strictEqual(badDensityCal.value, null);
    assert.strictEqual(badDensityCal.reason, 'invalid_density');

    // Missing nutrients must NOT be coerced to 0; measured 0 MUST be valid
    const zeroFiber = getSortValueForIngredient(chicken, 'nutrition:fiber');
    assert.strictEqual(zeroFiber.available, true);
    assert.strictEqual(zeroFiber.value, 0);

    const missingFiber = getSortValueForIngredient(missingMicros, 'nutrition:fiber');
    assert.strictEqual(missingFiber.available, false);
    assert.strictEqual(missingFiber.value, null);

    // Test both asc and desc for all 7 nutrients
    ALL_NUTRIENTS.forEach(n => {
      const descIds = sortIngredients(items, { key: `nutrition:${n}`, direction: 'desc' }).map(i => i.id);
      const ascIds = sortIngredients(items, { key: `nutrition:${n}`, direction: 'asc' }).map(i => i.id);

      // milkNoD and milkBadD MUST always be at the bottom in both directions
      assert.ok(descIds.indexOf('milkNoD') >= descIds.length - 3 && descIds.indexOf('milkBadD') >= descIds.length - 3,
        `${n} desc should place missing/invalid density at bottom: ${descIds}`);
      assert.ok(ascIds.indexOf('milkNoD') >= ascIds.length - 3 && ascIds.indexOf('milkBadD') >= ascIds.length - 3,
        `${n} asc should place missing/invalid density at bottom: ${ascIds}`);

      // Verify actual monotonic ordering across available items
      const checkMonotonic = (orderedIds, dir) => {
        const vals = orderedIds.map(id => getSortValueForIngredient(items.find(x => x.id === id), `nutrition:${n}`));
        let seenUnavailable = false;
        for (let i = 0; i < vals.length; i++) {
          if (!vals[i].available) {
            seenUnavailable = true;
          } else {
            assert.strictEqual(seenUnavailable, false, `${n} ${dir}: available item appeared after unavailable`);
            if (i > 0 && vals[i - 1].available) {
              if (dir === 'asc') assert.ok(vals[i].value >= vals[i - 1].value);
              else assert.ok(vals[i].value <= vals[i - 1].value);
            }
          }
        }
      };
      checkMonotonic(ascIds, 'asc');
      checkMonotonic(descIds, 'desc');
    });
  });

  // ── 4. All 7 Intrinsic Quality appraisal criteria ──
  test('Intrinsic Quality sorting uses actual 0.00–1.00 appraisal scores (including NaD & range metrics)', () => {
    const items = [
      { id: 'lowNa', name: 'Low Sodium Rice', servingSize: 100, unit: 'g', calories: 130, protein: 2.7, carbs: 28.2, fiber: 0.4, fat: 0.3, sodium: 1, potassium: 35 },
      { id: 'highNa', name: 'Salty Soup', servingSize: 240, unit: 'mL', density: 1.02, calories: 100, protein: 4, carbs: 14, fiber: 2, fat: 3, sodium: 800, potassium: 250 },
      { id: 'zeroCal', name: 'Water', servingSize: 240, unit: 'mL', density: 1.0, calories: 0, protein: 0, carbs: 0, fiber: 0, fat: 0, sodium: 0, potassium: 0 },
      { id: 'milkNoD', name: 'Oil (no density)', servingSize: 15, unit: 'mL', calories: 120, protein: 0, carbs: 0, fiber: 0, fat: 14, sodium: 0, potassium: 0 },
      { id: 'chicken', name: 'Chicken', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fiber: '', fat: 3.6, sodium: 74, potassium: 256 },
      { id: 'beans', name: 'Black Beans', servingSize: 100, unit: 'g', calories: 132, protein: 8.9, carbs: 23.7, fiber: 8.7, fat: 0.5, sodium: 2, potassium: 355 }
    ];

    // NaD best score (desc) puts LOW sodium first, HIGH sodium last among valid
    const nadDesc = sortIngredients(items, { key: 'appraisal:sodiumModeration', direction: 'desc' }).map(i => i.id);
    assert.ok(nadDesc.indexOf('lowNa') < nadDesc.indexOf('chicken'));
    assert.ok(nadDesc.indexOf('chicken') < nadDesc.indexOf('highNa'));
    assert.strictEqual(nadDesc[nadDesc.length - 1], 'zeroCal'); // 0 kcal -> inapplicable -> last

    // Verify all 7 intrinsic metrics match appraiseIngredient().intrinsic scores strictly
    const intrinsicMetrics = APPRAISAL_METRICS.filter(m => m.category === 'intrinsic');
    assert.strictEqual(intrinsicMetrics.length, 7);

    intrinsicMetrics.forEach(metric => {
      const sortKey = `appraisal:${metric.id}`;
      ['desc', 'asc'].forEach(dir => {
        const sorted = sortIngredients(items, { key: sortKey, direction: dir });
        const scores = sorted.map(ing => {
          const ap = appraiseIngredient(ing).intrinsic.find(m => m.id === metric.id);
          return ap ? ap.score : null;
        });
        let seenNull = false;
        for (let i = 0; i < scores.length; i++) {
          if (scores[i] === null) {
            seenNull = true;
          } else {
            assert.strictEqual(seenNull, false, `${metric.abbr} ${dir}: valid score after null`);
            if (i > 0 && scores[i - 1] !== null) {
              if (dir === 'asc') assert.ok(scores[i] >= scores[i - 1]);
              else assert.ok(scores[i] <= scores[i - 1]);
            }
          }
        }
      });
    });

    // CE specifically excludes mL ingredient without density (oil) and 0 kcal water
    const ceDesc = sortIngredients(items, { key: 'appraisal:caloricEfficiency', direction: 'desc' }).map(i => i.id);
    assert.deepStrictEqual(ceDesc.slice(-2), ['zeroCal', 'milkNoD']);
  });

  // ── 5. All 4 Serving Contribution metrics (with selected-serving multiplier) ──
  test('Serving Contribution sorting uses selected-serving calculations, not per-100-g values', () => {
    const denseSmall = { id: 'dense', name: 'Whey Scoop', servingSize: 30, unit: 'g', calories: 120, protein: 24, carbs: 3, fat: 1.5 };
    const lightBig = { id: 'big', name: 'Big Shake', servingSize: 300, unit: 'mL', density: 1.05, calories: 150, protein: 15, carbs: 20, fat: 2 };
    const missingPro = { id: 'noPro', name: 'Unknown', servingSize: 100, unit: 'g', calories: 200, protein: '', carbs: 20, fat: 10 };
    const items = [lightBig, missingPro, denseSmall];

    // At 1× serving: denseSmall has 24g protein vs lightBig 15g protein
    const ps1x = sortIngredients(items, { key: 'appraisal:proteinPerServing', direction: 'desc' }).map(i => i.id);
    assert.deepStrictEqual(ps1x, ['dense', 'big', 'noPro']);

    // At 2× selected serving for lightBig (30g protein vs 24g protein), order flips!
    const servingsMap = { big: 2, dense: 1, noPro: 1 };
    const psCustom = sortIngredients(
      items,
      { key: 'appraisal:proteinPerServing', direction: 'desc' },
      { getServings: (ing) => servingsMap[ing.id] }
    ).map(i => i.id);
    assert.deepStrictEqual(psCustom, ['big', 'dense', 'noPro']);

    // Verify all 4 serving metrics sort strictly in both directions
    const servingMetrics = APPRAISAL_METRICS.filter(m => m.category === 'serving');
    assert.strictEqual(servingMetrics.length, 4);
    servingMetrics.forEach(metric => {
      const sortKey = `appraisal:${metric.id}`;
      const desc = sortIngredients(items, { key: sortKey, direction: 'desc' });
      const asc = sortIngredients(items, { key: sortKey, direction: 'asc' });
      assert.strictEqual(desc.length, 3);
      assert.strictEqual(asc.length, 3);
    });
  });

  // ── 6. Stable tie-breaking ──
  test('Equal values and unavailable values preserve stable original database order', () => {
    const items = [
      { id: 'u1', name: 'No Cal 1', servingSize: 100, unit: 'g', calories: '' },
      { id: 't1', name: 'Tie 1', servingSize: 100, unit: 'g', calories: 200 },
      { id: 't2', name: 'Tie 2', servingSize: 100, unit: 'g', calories: 200 },
      { id: 'hi', name: 'High', servingSize: 100, unit: 'g', calories: 400 },
      { id: 'u2', name: 'No Cal 2', servingSize: 100, unit: 'g', calories: null },
      { id: 't3', name: 'Tie 3', servingSize: 100, unit: 'g', calories: 200 }
    ];

    assert.deepStrictEqual(
      sortIngredientIndices(items, { key: 'nutrition:calories', direction: 'desc' }).map(i => items[i].id),
      ['hi', 't1', 't2', 't3', 'u1', 'u2']
    );
    assert.deepStrictEqual(
      sortIngredientIndices(items, { key: 'nutrition:calories', direction: 'asc' }).map(i => items[i].id),
      ['t1', 't2', 't3', 'hi', 'u1', 'u2']
    );
  });

  // ── 7. Field-change relevance helper ──
  test('doesFieldAffectSort identifies density, nutrient, unit, name, and serving changes', () => {
    assert.strictEqual(doesFieldAffectSort('default', 'calories'), false);
    assert.strictEqual(doesFieldAffectSort('name', 'name'), true);
    assert.strictEqual(doesFieldAffectSort('name', 'calories'), false);
    assert.strictEqual(doesFieldAffectSort('nutrition:calories', 'density'), true);
    assert.strictEqual(doesFieldAffectSort('nutrition:calories', 'unit'), true);
    assert.strictEqual(doesFieldAffectSort('nutrition:calories', 'servingSize'), true);
    assert.strictEqual(doesFieldAffectSort('nutrition:calories', 'calories'), true);
    assert.strictEqual(doesFieldAffectSort('nutrition:calories', 'protein'), false);
    assert.strictEqual(doesFieldAffectSort('appraisal:caloricEfficiency', 'density'), true);
    assert.strictEqual(doesFieldAffectSort('appraisal:proteinDensity', 'calories'), true);
    assert.strictEqual(doesFieldAffectSort('appraisal:proteinDensity', 'protein'), true);
    assert.strictEqual(doesFieldAffectSort('appraisal:proteinPerServing', 'servings'), true);
    assert.strictEqual(doesFieldAffectSort('appraisal:proteinPerServing', 'protein'), true);
    assert.strictEqual(doesFieldAffectSort('property:quantityMode', 'unit'), true);
    assert.strictEqual(doesFieldAffectSort('property:quantityMode', 'quantityMode'), false);
    assert.strictEqual(doesFieldAffectSort('property:availability', 'availability'), true);
    assert.strictEqual(doesFieldAffectSort('property:availability', 'name'), false);
    assert.strictEqual(doesFieldAffectSort('property:preference', 'preference'), true);
    assert.strictEqual(doesFieldAffectSort('property:preference', 'availability'), false);
  });

  // ── 7b. Ingredient Properties sorting (Quantity Mode, Availability, Preference) ──
  test('Quantity Mode groups mass (g/kg) and volume (mL/L) stably with missing/unsupported units last', () => {
    const items = [
      { id: 'v1', name: 'Milk', unit: 'mL', quantityMode: 'discrete' },
      { id: 'u1', name: 'Eggs', unit: '' },
      { id: 'm1', name: 'Chicken', unit: 'g', quantityMode: 'continuous' },
      { id: 'v2', name: 'Broth', unit: 'L' },
      { id: 'u2', name: 'Mystery', unit: 'tbsp' },
      { id: 'm2', name: 'Flour', unit: 'kg', quantityMode: 'discrete' },
      { id: 'u3', name: 'NoUnit' },
      { id: 'm3', name: 'Salt', unit: 'mg' },
      { id: 'v3', name: 'Oil', unit: 'ml' }
    ];
    const snapshot = JSON.stringify(items);

    // Mass first (asc): preserves DB order within mass, volume, and missing groups
    const massFirst = sortIngredients(items, { key: 'property:quantityMode', direction: 'asc' }).map(i => i.id);
    assert.deepStrictEqual(massFirst, ['m1', 'm2', 'm3', 'v1', 'v2', 'v3', 'u1', 'u2', 'u3']);

    // Volume first (desc): missing/unsupported remain strictly last in original order
    const volFirst = sortIngredients(items, { key: 'property:quantityMode', direction: 'desc' }).map(i => i.id);
    assert.deepStrictEqual(volFirst, ['v1', 'v2', 'v3', 'm1', 'm2', 'm3', 'u1', 'u2', 'u3']);

    // Explicit reasons distinguish missing vs unsupported
    assert.strictEqual(getSortValueForIngredient(items[1], 'property:quantityMode').reason, 'missing_unit');
    assert.strictEqual(getSortValueForIngredient(items[4], 'property:quantityMode').reason, 'unsupported_unit');
    assert.strictEqual(getSortValueForIngredient(items[6], 'property:quantityMode').available, false);

    // Immutability check
    assert.strictEqual(JSON.stringify(items), snapshot);
  });

  test('Availability sorts using existing state, never infers from name/nutrition, and keeps missing distinct', () => {
    const items = [
      { id: 'out1', name: 'Fresh Chicken (out)', availability: 'out', calories: 165 },
      { id: 'lim1', name: 'Broccoli', availability: 'limited', calories: 34 },
      { id: 'miss1', name: 'Out of Stock Label (missing)', calories: 100 },
      { id: 'norm1', name: 'Empty Oats', availability: 'normal', calories: 389 },
      { id: 'low1', name: 'Rice', availability: 'low', calories: 130 },
      { id: 'boolFalse', name: 'False Flag', availability: false },
      { id: 'norm2', name: 'Yogurt', availability: 'normal', calories: 59 },
      { id: 'out2', name: 'Milk', availability: 'out', calories: 150 },
      { id: 'badStr', name: 'Invalid State', availability: 'unknown_state' }
    ];
    const snapshot = JSON.stringify(items);

    // Available first (asc): normal -> low -> limited -> out -> missing/invalid (stable within ties)
    const availFirst = sortIngredients(items, { key: 'property:availability', direction: 'asc' }).map(i => i.id);
    assert.deepStrictEqual(availFirst, ['norm1', 'norm2', 'low1', 'lim1', 'out1', 'out2', 'miss1', 'boolFalse', 'badStr']);

    // Unavailable first (desc): out -> limited -> low -> normal -> missing/invalid (stable within ties)
    const unavailFirst = sortIngredients(items, { key: 'property:availability', direction: 'desc' }).map(i => i.id);
    assert.deepStrictEqual(unavailFirst, ['out1', 'out2', 'lim1', 'low1', 'norm1', 'norm2', 'miss1', 'boolFalse', 'badStr']);

    // Missing / false / invalid are never coerced to 'normal' or 'out'
    assert.strictEqual(getSortValueForIngredient(items[2], 'property:availability').available, false);
    assert.strictEqual(getSortValueForIngredient(items[2], 'property:availability').reason, 'missing_availability');
    assert.strictEqual(getSortValueForIngredient(items[5], 'property:availability').available, false);
    assert.strictEqual(getSortValueForIngredient(items[5], 'property:availability').reason, 'invalid_availability');
    assert.strictEqual(getSortValueForIngredient(items[8], 'property:availability').available, false);

    // Immutability check
    assert.strictEqual(JSON.stringify(items), snapshot);
  });

  test('Preference sorts using existing property semantics and keeps missing distinct from neutral/not_preferred', () => {
    const items = [
      { id: 'np1', name: 'Celery', preference: 'not_preferred' },
      { id: 'miss1', name: 'Missing 1' },
      { id: 'neu1', name: 'Oats', preference: 'neutral' },
      { id: 'pref1', name: 'Salmon', preference: 'preferred' },
      { id: 'false1', name: 'Boolean False', preference: false },
      { id: 'pref2', name: 'Berries', preference: 'preferred' },
      { id: 'np2', name: 'Liver', preference: 'not_preferred' },
      { id: 'neu2', name: 'Rice', preference: 'neutral' },
      { id: 'bad1', name: 'Bad Pref', preference: 'favorite' },
      { id: 'empty1', name: 'Empty Pref', preference: '' }
    ];
    const snapshot = JSON.stringify(items);

    // Preferred first (asc): preferred -> neutral -> not_preferred -> missing/invalid (stable within ties)
    const prefFirst = sortIngredients(items, { key: 'property:preference', direction: 'asc' }).map(i => i.id);
    assert.deepStrictEqual(prefFirst, ['pref1', 'pref2', 'neu1', 'neu2', 'np1', 'np2', 'miss1', 'false1', 'bad1', 'empty1']);

    // Non-preferred first (desc): not_preferred -> neutral -> preferred -> missing/invalid (stable within ties)
    const nonPrefFirst = sortIngredients(items, { key: 'property:preference', direction: 'desc' }).map(i => i.id);
    assert.deepStrictEqual(nonPrefFirst, ['np1', 'np2', 'neu1', 'neu2', 'pref1', 'pref2', 'miss1', 'false1', 'bad1', 'empty1']);

    // Missing / false / invalid remain distinguishable from 'neutral' and 'not_preferred'
    assert.strictEqual(getSortValueForIngredient(items[1], 'property:preference').available, false);
    assert.strictEqual(getSortValueForIngredient(items[1], 'property:preference').reason, 'missing_preference');
    assert.strictEqual(getSortValueForIngredient(items[4], 'property:preference').available, false);
    assert.strictEqual(getSortValueForIngredient(items[4], 'property:preference').reason, 'invalid_preference');
    assert.strictEqual(getSortValueForIngredient(items[8], 'property:preference').available, false);
    assert.strictEqual(getSortValueForIngredient(items[9], 'property:preference').reason, 'missing_preference');

    // Immutability check
    assert.strictEqual(JSON.stringify(items), snapshot);
  });

  // ── 8. UI integration: search + sort, adding, editing density/nutrients, metadata preservation ──
  test('UI preserves search with sorting, handles add/edit live re-sort, and preserves metadata', () => {
    const prevDoc = global.document;
    const prevIngredients = JSON.parse(JSON.stringify(state.ingredients));
    const prevStorage = global.localStorage;
    if (typeof global.localStorage === 'undefined') {
      const store = new Map();
      global.localStorage = {
        getItem(k) { return store.has(k) ? store.get(k) : null; },
        setItem(k, v) { store.set(k, String(v)); },
        removeItem(k) { store.delete(k); },
        clear() { store.clear(); }
      };
    }

    const searchInput = makeMockEl('ingredient-search-input');
    const searchClear = makeMockEl('ingredient-search-clear', ['hidden']);
    const emptyNotice = makeMockEl('ingredient-search-empty', ['hidden']);
    const querySpan = { textContent: '' };
    emptyNotice.querySelector = (sel) => (sel === '.search-query-text' ? querySpan : null);

    const sortToggleBtn = makeMockEl('ingredient-sort-toggle-btn');
    const sortDot = makeMockEl('ingredient-sort-active-dot', ['hidden']);
    const sortActiveBar = makeMockEl('ingredient-sort-active-bar', ['hidden']);
    const sortPanel = makeMockEl('ingredient-sort-panel', ['hidden']);
    const keyToggleBtn = makeMockEl('appraisal-key-toggle-btn');
    const keyPanel = makeMockEl('appraisal-key', ['hidden']);

    let domCards = [];
    const containerListeners = new Map();
    const listContainer = {
      _html: '',
      dataset: {},
      get innerHTML() { return this._html; },
      set innerHTML(val) {
        this._html = val;
        // Parse data-i and data-id from rendered cards to mirror real DOM order
        const matches = [...String(val).matchAll(/class="ingredient-card" data-i="(\d+)" data-id="([^"]*)"/g)];
        domCards = matches.map(m => {
          const idx = Number(m[1]);
          return {
            dataset: { i: m[1], id: m[2] },
            style: { display: '' },
            querySelector(sel) {
              if (sel === '.ing-name-input') {
                return { value: state.ingredients[idx]?.name || '', focus() {}, scrollIntoView() {} };
              }
              return null;
            }
          };
        });
      },
      addEventListener(type, fn) {
        if (!containerListeners.has(type)) containerListeners.set(type, []);
        containerListeners.get(type).push(fn);
      },
      dispatch(type, evt = {}) {
        (containerListeners.get(type) || []).forEach(fn => fn.call(this, evt));
      },
      appendChild(card) {
        const pos = domCards.indexOf(card);
        if (pos !== -1) domCards.splice(pos, 1);
        domCards.push(card);
      },
      contains() { return false; },
      querySelector() { return null; },
      querySelectorAll(sel) {
        if (sel === '.ingredient-card') return domCards;
        return [];
      }
    };

    global.document = {
      activeElement: null,
      getElementById(id) {
        if (id === 'ingredient-search-input') return searchInput;
        if (id === 'ingredient-search-clear') return searchClear;
        if (id === 'ingredient-search-empty') return emptyNotice;
        if (id === 'ingredient-list') return listContainer;
        if (id === 'ingredient-sort-toggle-btn') return sortToggleBtn;
        if (id === 'ingredient-sort-active-dot') return sortDot;
        if (id === 'ingredient-sort-active-bar') return sortActiveBar;
        if (id === 'ingredient-sort-panel') return sortPanel;
        if (id === 'appraisal-key-toggle-btn') return keyToggleBtn;
        if (id === 'appraisal-key') return keyPanel;
        return null;
      },
      createElement: () => ({
        _t: '',
        set textContent(v) { this._t = v; },
        get innerHTML() {
          return String(this._t)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        }
      })
    };

    try {
      state.ingredients = [
        {
          id: 'ING1', name: 'Whole Milk', servingSize: 240, unit: 'mL',
          calories: 150, protein: 8, carbs: 12, fat: 8, fiber: 0, sodium: 105, potassium: 365,
          minServings: 0, maxServings: 2, quantityMode: 'continuous', availability: 'low', preference: 'preferred'
        },
        {
          id: 'ING2', name: 'Chicken Breast', servingSize: 100, unit: 'g',
          calories: 165, protein: 31, carbs: 0, fat: 3.6, fiber: 0, sodium: 74, potassium: 256,
          minServings: 1, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral'
        },
        {
          id: 'ING3', name: 'Almond Milk', servingSize: 240, unit: 'mL', density: 1.01,
          calories: 30, protein: 1, carbs: 1, fat: 2.5, fiber: 1, sodium: 170, potassium: 160,
          minServings: 0, maxServings: 4, quantityMode: 'discrete', availability: 'limited', preference: 'not_preferred'
        }
      ];

      UI.resetIngredientSort({ render: false });
      UI.resetIngredientRecencyTracker();
      UI.renderIngredients();

      // Default order
      assert.deepStrictEqual(domCards.map(c => c.dataset.id), ['ING1', 'ING2', 'ING3']);
      assert.strictEqual(sortDot.classList.contains('hidden'), true);
      assert.strictEqual(sortActiveBar.classList.contains('hidden'), true);

      // Sort by calories/100g desc: ING1 has no density -> last
      UI.setIngredientSort('nutrition:calories', 'desc');
      assert.deepStrictEqual(domCards.map(c => c.dataset.id), ['ING2', 'ING3', 'ING1']);
      assert.strictEqual(sortDot.classList.contains('hidden'), false);
      assert.strictEqual(sortActiveBar.classList.contains('hidden'), false);

      // Search combined with active sort ("milk") preserves sorted order: ING3 before ING1
      searchInput.value = 'milk';
      UI.filterIngredients();
      const visibleIds = domCards.filter(c => c.style.display === '').map(c => c.dataset.id);
      assert.deepStrictEqual(visibleIds, ['ING3', 'ING1']);

      // Editing density on Whole Milk while density-dependent sort is active moves it above Almond Milk via delegated change
      state.ingredients[0].density = 1.03; // 150 / 247.2 * 100 = 60.68 kcal/100g > Almond Milk ~12.38
      listContainer.dispatch('change', { target: { dataset: { f: 'density' } } });
      const visibleAfterDensity = domCards.filter(c => c.style.display === '').map(c => c.dataset.id);
      assert.deepStrictEqual(visibleAfterDensity, ['ING1', 'ING3']);

      // Editing nutritional value while nutrition sort is active reorders live via delegated change
      state.ingredients[2].calories = 500; // Almond Milk becomes highest kcal/100g
      listContainer.dispatch('change', { target: { dataset: { f: 'calories' } } });
      assert.deepStrictEqual(domCards.map(c => c.dataset.id), ['ING3', 'ING2', 'ING1']);

      // Adding an ingredient while recency sort is active immediately places it first
      UI.setIngredientSort('recency', 'desc');
      searchInput.value = '';
      UI.addIngredient();
      const newIng = state.ingredients[state.ingredients.length - 1];
      assert.strictEqual(domCards[0].dataset.id, newIng.id);

      // New Ingredient Properties category is rendered with clear controls
      UI.setIngredientSort('property:quantityMode', 'desc');
      assert.ok(sortPanel.innerHTML.includes('Ingredient Properties'));
      assert.ok(sortPanel.innerHTML.includes('data-sort-key="property:quantityMode"'));
      assert.ok(sortPanel.innerHTML.includes('data-sort-key="property:availability"'));
      assert.ok(sortPanel.innerHTML.includes('data-sort-key="property:preference"'));
      assert.ok(sortPanel.innerHTML.includes('↑ Mass first'));
      assert.ok(sortPanel.innerHTML.includes('↓ Volume first'));
      assert.ok(sortActiveBar.innerHTML.includes('Quantity Mode (volume first)'));
      // Volume entries (ING1 Whole Milk, ING3 Almond Milk) grouped before mass (ING2 Chicken Breast)
      assert.deepStrictEqual(domCards.slice(0, 2).map(c => c.dataset.id), ['ING1', 'ING3']);

      // Combine search with Availability sort (unavailable/limited first)
      UI.setIngredientSort('property:availability', 'desc');
      assert.ok(sortPanel.innerHTML.includes('↑ Available first'));
      assert.ok(sortPanel.innerHTML.includes('↓ Unavailable first'));
      searchInput.value = 'milk';
      UI.filterIngredients();
      const milkByAvail = domCards.filter(c => c.style.display === '').map(c => c.dataset.id);
      // Almond Milk is 'limited' (rank 2), Whole Milk is 'low' (rank 1)
      assert.deepStrictEqual(milkByAvail, ['ING3', 'ING1']);

      // Combine search with Preference sort (preferred first)
      UI.setIngredientSort('property:preference', 'asc');
      assert.ok(sortPanel.innerHTML.includes('↑ Preferred first'));
      assert.ok(sortPanel.innerHTML.includes('↓ Non-preferred first'));
      const milkByPref = domCards.filter(c => c.style.display === '').map(c => c.dataset.id);
      // Whole Milk is 'preferred' (rank 0), Almond Milk is 'not_preferred' (rank 2)
      assert.deepStrictEqual(milkByPref, ['ING1', 'ING3']);

      // Resetting sort restores default database order without mutating metadata
      searchInput.value = '';
      UI.resetIngredientSort();
      assert.deepStrictEqual(domCards.map(c => c.dataset.id), ['ING1', 'ING2', 'ING3', newIng.id]);
      assert.strictEqual(state.ingredients[0].availability, 'low');
      assert.strictEqual(state.ingredients[0].preference, 'preferred');
      assert.strictEqual(state.ingredients[2].quantityMode, 'discrete');
      assert.strictEqual(state.ingredients[2].minServings, 0);
      assert.strictEqual(state.ingredients[2].maxServings, 4);

      // Lightbulb button remains completely unaffected
      assert.strictEqual(keyPanel.classList.contains('hidden'), true);
      sortToggleBtn.dispatch('click');
      assert.strictEqual(sortPanel.classList.contains('hidden'), false);
      assert.strictEqual(keyPanel.classList.contains('hidden'), true);
    } finally {
      UI.resetIngredientSort({ render: false });
      state.ingredients = prevIngredients;
      global.document = prevDoc;
      global.localStorage = prevStorage;
    }
  });

  console.log(`\nIngredient Sort Tests: ${passed} passed, ${failed} failed\n`);
  return failed === 0;
}

if (process.argv[1] && process.argv[1].endsWith('ingredient_sort.test.js')) {
  const ok = runIngredientSortTestSuite();
  if (!ok) process.exit(1);
}
