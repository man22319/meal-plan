// ═══════════════════════════════════════════════════════════════════
// INGREDIENT TAG FILTERING, PERSISTENCE & LOSSLESS I/O TEST SUITE
// ═══════════════════════════════════════════════════════════════════

import assert from 'node:assert/strict';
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

if (typeof global.localStorage === 'undefined') {
  const store = new Map();
  global.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

import { state, SETTINGS_KEY } from '../src/core/state.js';
import {
  INITIAL_TAG_DICTIONARY,
  groupTagsByFamily,
  filterIngredients,
  toggleFilterTagId,
  clearFilterFamily,
  createCustomTag,
  deleteCustomTag,
  assignTagToIngredient
} from '../src/core/tags.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { ImportExport } from '../src/io/importExport.js';
import { UI } from '../src/ui/render.js';

function resetAll() {
  global.localStorage.clear();
  Persistence.resetToDefaults();
  UI.resetTagPickerState();
}

function makeFixtureIngredients() {
  return [
    { id: 'CHK1', name: 'Panko Popcorn Chicken', servingSize: 84, unit: 'g', calories: 260, protein: 12, carbs: 23, fat: 14, minServings: 0, maxServings: 3, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: ['tag_poultry', 'tag_breaded', 'tag_fried', 'tag_processed'] },
    { id: 'BEF2', name: 'Breaded Beef Cutlet', servingSize: 100, unit: 'g', calories: 240, protein: 22, carbs: 14, fat: 10, minServings: 0, maxServings: 3, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: ['tag_meat', 'tag_breaded'] },
    { id: 'GRL3', name: 'Grilled Chicken Breast', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: ['tag_poultry'] },
    { id: 'MNG4', name: 'Organic Dried Mango', servingSize: 40, unit: 'g', calories: 130, protein: 1, carbs: 32, fat: 0, minServings: 0, maxServings: 3, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: ['tag_fruit', 'tag_dried', 'tag_sweetened'] },
    { id: 'SHK5', name: 'Premier Protein Shake', servingSize: 325, unit: 'mL', calories: 160, protein: 30, carbs: 4, fat: 3, minServings: 0, maxServings: 2, quantityMode: 'discrete', availability: 'normal', preference: 'neutral', tagIds: ['tag_protein_shakes', 'tag_unsweetened'] },
    { id: 'RMN6', name: 'Nissin Chicken Ramen', servingSize: 97, unit: 'g', calories: 390, protein: 9, carbs: 55, fat: 14, minServings: 0, maxServings: 2, quantityMode: 'discrete', availability: 'normal', preference: 'neutral', tagIds: ['tag_ready_meals', 'tag_ultra_processed', 'tag_grains', 'tag_poultry', 'tag_boiled'] },
    { id: 'PLN7', name: 'Plain Salt', servingSize: 1, unit: 'g', calories: 0, protein: 0, carbs: 0, fat: 0, minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral', tagIds: [] }
  ];
}

export function runIngredientFiltersIOTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING TAG FILTERING, PERSISTENCE & LOSSLESS I/O TEST SUITE      ');
  console.log('═══════════════════════════════════════════════════════════════════');

  // ── FLT-1: Families derived strictly from tag dictionary (no duplicate list) ──
  {
    resetAll();
    const families = groupTagsByFamily(state.tags);
    assert.deepEqual(families.map(f => f.key), ['Food', 'Product', 'Modifier']);
    assert.equal(families[0].tags.length, 12);
    assert.equal(families[1].tags.length, 8);
    assert.equal(families[2].tags.length, 13);
    console.log('[FLT-1] Tag families derived from dictionary (12 Food, 8 Product, 13 Modifier): PASSED');
  }

  // ── FLT-2: OR within family, AND across families, AND with text search ──
  {
    resetAll();
    state.ingredients = makeFixtureIngredients();

    // Independent family checks
    assert.deepEqual(filterIngredients(state.ingredients, { selectedTagIds: ['tag_fruit'] }, state.tags).matches.map(i => i.id), ['MNG4']);
    assert.deepEqual(filterIngredients(state.ingredients, { selectedTagIds: ['tag_protein_shakes'] }, state.tags).matches.map(i => i.id), ['SHK5']);
    assert.deepEqual(filterIngredients(state.ingredients, { selectedTagIds: ['tag_dried'] }, state.tags).matches.map(i => i.id), ['MNG4']);

    // OR within Food family: Poultry OR Meat
    const poultryOrMeat = filterIngredients(state.ingredients, { selectedTagIds: ['tag_poultry', 'tag_meat'] }, state.tags);
    assert.deepEqual(poultryOrMeat.matches.map(i => i.id), ['CHK1', 'BEF2', 'GRL3', 'RMN6']);

    // Prompt's exact example: (Poultry OR Meat) AND Breaded
    const example = filterIngredients(state.ingredients, { selectedTagIds: ['tag_poultry', 'tag_meat', 'tag_breaded'] }, state.tags);
    assert.deepEqual(example.matches.map(i => i.id), ['CHK1', 'BEF2']);
    assert.equal(example.count, 2);
    assert.equal(example.total, 7);
    assert.equal(example.activeFamilyCount, 2);

    // Text search AND tag filters
    const withQuery = filterIngredients(state.ingredients, { query: 'beef', selectedTagIds: ['tag_poultry', 'tag_meat', 'tag_breaded'] }, state.tags);
    assert.deepEqual(withQuery.matches.map(i => i.id), ['BEF2']);

    // Zero results state
    const zero = filterIngredients(state.ingredients, { query: 'salmon', selectedTagIds: ['tag_poultry', 'tag_breaded'] }, state.tags);
    assert.equal(zero.count, 0);
    assert.deepEqual(zero.matches, []);

    // Toggle individual filter & clear single family
    let sel = toggleFilterTagId(['tag_poultry', 'tag_meat', 'tag_breaded'], 'tag_poultry');
    assert.deepEqual(sel, ['tag_meat', 'tag_breaded']);
    sel = clearFilterFamily(sel, 'Food', state.tags);
    assert.deepEqual(sel, ['tag_breaded'], 'Clearing Food family must preserve Modifier selection');

    // Custom tags participate in the exact same filter pipeline
    const cust = createCustomTag(state.tags, { name: 'Gym Prep', category: 'Workflow', icon: 'protein_bars', color: '#a36034' });
    assignTagToIngredient(state.ingredients[4], cust.tag.id, state.tags);
    const famsWithCustom = groupTagsByFamily(state.tags);
    assert.ok(famsWithCustom.some(f => f.key === 'Workflow'));
    assert.deepEqual(filterIngredients(state.ingredients, { selectedTagIds: [cust.tag.id, 'tag_protein_shakes'] }, state.tags).matches.map(i => i.id), ['SHK5']);
    console.log('[FLT-2] OR-within-family, AND-across-families, query AND, clear family & custom tags: PASSED');
  }

  // ── FLT-3: Search results strip renders icons, overflow, and untagged items ──
  {
    resetAll();
    state.ingredients = makeFixtureIngredients();
    const prevDoc = global.document;
    const resultsEl = { innerHTML: '', classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); } }, querySelectorAll: () => [] };
    const filterPanelEl = { innerHTML: '', classList: { add() {}, remove() {}, toggle() { return false; } }, querySelectorAll: () => [] };
    const activeBarEl = { innerHTML: '', classList: { add() {}, remove() {}, toggle() { return false; } }, querySelectorAll: () => [], querySelector: () => null };
    const searchInput = { value: '' };
    const listEl = {
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll(sel) {
        if (sel === '.ingredient-card') {
          return state.ingredients.map((_ing, i) => ({ dataset: { i: String(i) }, style: { display: '' }, querySelector: () => null }));
        }
        return [];
      }
    };
    global.document = {
      getElementById(id) {
        if (id === 'ingredient-search-results') return resultsEl;
        if (id === 'ingredient-filter-panel') return filterPanelEl;
        if (id === 'ingredient-filter-active-bar') return activeBarEl;
        if (id === 'ingredient-search-input') return searchInput;
        if (id === 'ingredient-list') return listEl;
        return null;
      },
      createElement: () => ({
        _t: '',
        set textContent(v) { this._t = v; },
        get innerHTML() {
          return String(this._t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        },
        classList: { add() {}, remove() {}, toggle() {} },
        setAttribute() {},
        appendChild() {}
      }),
      querySelectorAll: () => []
    };
    try {
      // Filter to Poultry -> Chicken (4 tags -> overflow +1), Grilled (1 tag), Ramen (5 tags -> overflow +2)
      state.ingredientFilters = { query: '', selectedTagIds: ['tag_poultry'] };
      UI.filterIngredients();
      assert.ok(!resultsEl.classList.classes.has('hidden'), 'Search results strip shown when filter active');
      assert.ok(resultsEl.innerHTML.includes('Panko Popcorn Chicken'));
      assert.ok(resultsEl.innerHTML.includes('data-tag-icon="poultry"'));
      assert.ok(resultsEl.innerHTML.includes('>+1<'), '4 tags show +1 overflow beside title');
      assert.ok(resultsEl.innerHTML.includes('>+2<'), '5 tags show +2 overflow beside title');
      assert.ok(activeBarEl.innerHTML.includes('3 of 7 ingredients'), 'Active bar shows live match count');

      // Filter panel shows all 3 families from dictionary
      assert.ok(filterPanelEl.innerHTML.includes('Food identity'));
      assert.ok(filterPanelEl.innerHTML.includes('Product categories'));
      assert.ok(filterPanelEl.innerHTML.includes('Preparation &amp; modifiers'));

      // Untagged ingredient matched by text search displays NO tag icons
      state.ingredientFilters = { query: 'salt', selectedTagIds: [] };
      searchInput.value = 'salt';
      UI.filterIngredients();
      assert.ok(resultsEl.innerHTML.includes('Plain Salt'));
      assert.ok(!resultsEl.innerHTML.includes('data-tag-icon='), 'Untagged ingredient shows no icons');
      assert.ok(activeBarEl.innerHTML.includes('1 of 7 ingredients'));
    } finally {
      global.document = prevDoc;
    }
    console.log('[FLT-3] Search results strip icons, overflow, match count & untagged items: PASSED');
  }

  // ── FLT-4: Filter selections, custom tags & associations persist across reloads ──
  {
    resetAll();
    state.ingredients = makeFixtureIngredients();
    const cust = createCustomTag(state.tags, { name: 'Meal Prep', category: 'Workflow', icon: 'baked', color: '#cf9155' });
    assignTagToIngredient(state.ingredients[0], cust.tag.id, state.tags);
    state.ingredientFilters = { query: 'chicken', selectedTagIds: ['tag_poultry', cust.tag.id] };

    StateStorage.save();
    assert.ok(global.localStorage.getItem(SETTINGS_KEY).includes('tag_poultry'), 'Filters persisted inside existing SETTINGS_KEY');

    // Simulate reload
    state.tags = [];
    state.ingredients = [];
    state.ingredientFilters = { query: '', selectedTagIds: [] };
    Persistence.load();

    assert.ok(state.tags.some(t => t.id === cust.tag.id && t.name === 'Meal Prep'));
    assert.deepEqual(state.ingredientFilters, { query: 'chicken', selectedTagIds: ['tag_poultry', cust.tag.id] });
    assert.ok(state.ingredients[0].tagIds.includes(cust.tag.id));

    // Deleting custom tag removes it cleanly from persisted filter state too
    deleteCustomTag(state.tags, state.ingredients, cust.tag.id);
    UI.getIngredientFilterState();
    state.ingredientFilters = UI.getIngredientFilterState();
    assert.deepEqual(state.ingredientFilters.selectedTagIds, ['tag_poultry']);
    console.log('[FLT-4] Persistent filter selections, custom tags & safe delete cleanup: PASSED');
  }

  // ── FLT-5: Lossless Import / Export round trip & 3-way tagIds distinction ──
  {
    resetAll();
    state.ingredients = makeFixtureIngredients();
    const cust = createCustomTag(state.tags, {
      name: 'High Fiber',
      category: 'Nutrition',
      icon: 'grains',
      color: '#e2bc42'
    });
    assignTagToIngredient(state.ingredients[3], cust.tag.id, state.tags);
    // Add one ingredient with OMITTED tagIds (never included)
    state.ingredients.push({
      id: 'OMT8', name: 'Legacy Import Item', servingSize: 50, unit: 'g',
      calories: 100, protein: 5, carbs: 10, fat: 4,
      minServings: 0, maxServings: 5, quantityMode: 'continuous', availability: 'normal', preference: 'neutral'
    });

    const originalTags = JSON.parse(JSON.stringify(state.tags));
    const originalTagIdsByIngId = new Map(
      state.ingredients.map(i => [i.id, Object.prototype.hasOwnProperty.call(i, 'tagIds') ? [...i.tagIds] : '__OMITTED__'])
    );

    const exported = ImportExport.buildExportPayload();
    assert.equal(Object.prototype.hasOwnProperty.call(exported.ingredients.find(i => i.id === 'PLN7'), 'tagIds'), true, 'Explicit empty [] exported');
    assert.deepEqual(exported.ingredients.find(i => i.id === 'PLN7').tagIds, []);
    assert.equal(Object.prototype.hasOwnProperty.call(exported.ingredients.find(i => i.id === 'OMT8'), 'tagIds'), false, 'Omitted tagIds stays omitted on export');

    // Reset completely & re-import
    resetAll();
    const res1 = ImportExport.applyImportData(JSON.parse(JSON.stringify(exported)));
    assert.equal(res1.ok, true);
    assert.equal(res1.report.unknownTagReferences.length, 0);
    assert.deepEqual(state.tags, originalTags, 'Exact tag dictionary equality after round trip');
    for (const ing of state.ingredients) {
      const actual = Object.prototype.hasOwnProperty.call(ing, 'tagIds') ? ing.tagIds : '__OMITTED__';
      assert.deepEqual(actual, originalTagIdsByIngId.get(ing.id), `Exact tagIds state preserved for ${ing.id}`);
    }

    // Duplicate import does NOT duplicate tag definitions or associations
    const tagCountBefore = state.tags.length;
    const resDup = ImportExport.applyImportData(JSON.parse(JSON.stringify(exported)));
    assert.equal(resDup.ok, true);
    assert.equal(state.tags.length, tagCountBefore, 'Duplicate import creates zero duplicate tags');
    assert.deepEqual(state.ingredients.find(i => i.id === 'CHK1').tagIds, ['tag_poultry', 'tag_breaded', 'tag_fried', 'tag_processed']);

    // Importing an existing ingredient with OMITTED tagIds preserves its existing tags!
    const partialImport = JSON.parse(JSON.stringify(exported));
    const chk = partialImport.ingredients.find(i => i.id === 'CHK1');
    delete chk.tagIds;
    const resPartial = ImportExport.applyImportData(partialImport);
    assert.equal(resPartial.ok, true);
    assert.equal(resPartial.report.preservedTagCount, 1);
    assert.deepEqual(
      state.ingredients.find(i => i.id === 'CHK1').tagIds,
      ['tag_poultry', 'tag_breaded', 'tag_fried', 'tag_processed'],
      'Omitting tagIds on existing ingredient must preserve existing tag associations'
    );

    // Unknown tag references are reported explicitly, never silently discarded
    const unknownImport = JSON.parse(JSON.stringify(exported));
    unknownImport.ingredients[0].tagIds = ['tag_poultry', 'tag_unknown_xyz'];
    const resUnk = ImportExport.applyImportData(unknownImport);
    assert.equal(resUnk.ok, true);
    assert.equal(resUnk.report.unknownTagReferences.length, 1);
    assert.equal(resUnk.report.unknownTagReferences[0].tagId, 'tag_unknown_xyz');
    assert.ok(resUnk.report.warnings.some(w => w.includes('tag_unknown_xyz')));
    assert.deepEqual(state.ingredients[0].tagIds, ['tag_poultry'], 'Valid tags preserved alongside explicit unknown report');

    console.log('[FLT-5] Lossless export/import round trip, 3-way tagIds, dedup & explicit unknown report: PASSED');
  }

  resetAll();
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' ALL TAG FILTER, PERSISTENCE & LOSSLESS I/O TESTS PASSED!          ');
  console.log('═══════════════════════════════════════════════════════════════════');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runIngredientFiltersIOTestSuite();
}

assert.ok(INITIAL_TAG_DICTIONARY.length === 33);
