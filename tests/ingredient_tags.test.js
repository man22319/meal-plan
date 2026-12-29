// ═══════════════════════════════════════════════════════════════════
// INGREDIENT TAGGING SYSTEM TEST SUITE (33-TAG REVISED DICTIONARY)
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

import {
  state,
  TAGS_KEY,
  STORAGE_KEY,
  generateStateFingerprint
} from '../src/core/state.js';
import {
  INITIAL_TAG_DICTIONARY,
  TAG_ICON_KEYS,
  createInitialTagDictionary,
  mergeTagDictionary,
  normalizeTagIds,
  resolveIngredientTags,
  searchTags,
  assignTagToIngredient,
  removeTagFromIngredient,
  createCustomTag,
  deleteCustomTag,
  countIngredientsWithTag,
  sanitizeAllIngredientTags
} from '../src/core/tags.js';
import { renderTagIconSvg, renderTagIconStripHtml } from '../src/ui/tagIcons.js';
import { Persistence } from '../src/io/persistence.js';
import { StateStorage } from '../src/io/saveState.js';
import { ImportExport } from '../src/io/importExport.js';
import { solveModel } from '../src/solver/solver.js';
import { UI } from '../src/ui/render.js';

function resetAll() {
  global.localStorage.clear();
  Persistence.resetToDefaults();
  UI.resetTagPickerState();
}

export function runIngredientTagsTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING EXPANDED INGREDIENT TAGGING SYSTEM TEST SUITE (33 TAGS)   ');
  console.log('═══════════════════════════════════════════════════════════════════');

  // ── TAG-1: Full 34-tag dictionary, zero Fermented, Shellfish rename, idempotent seeding ──
  {
    resetAll();
    const expectedNames = [
      // 12 food identity categories
      'Fish', 'Meat', 'Poultry', 'Eggs', 'Dairy', 'Fruit',
      'Vegetables', 'Tubers', 'Grains', 'Legumes', 'Nuts', 'Shellfish',
      // 8 product categories
      'Protein Shakes', 'Protein Bars', 'Sweets', 'Snacks',
      'Drinks', 'Sauces / Condiments', 'Bread / Baked Goods', 'Ready Meals',
      // 13 modifiers (Ready-to-eat removed)
      'Dried', 'Smoked', 'Fried', 'Breaded', 'Baked', 'Boiled',
      'Canned', 'Powdered', 'Sweetened', 'Unsweetened',
      'Processed', 'Ultra-processed', 'Frozen'
    ];
    assert.equal(INITIAL_TAG_DICTIONARY.length, 33);
    assert.deepEqual(INITIAL_TAG_DICTIONARY.map(t => t.name), expectedNames);
    assert.ok(!INITIAL_TAG_DICTIONARY.some(t => t.name.toLowerCase() === 'fermented'), 'Fermented must be removed');
    assert.ok(!INITIAL_TAG_DICTIONARY.some(t => t.name.toLowerCase() === 'seafood'), 'Seafood must be renamed to Shellfish');
    assert.ok(!INITIAL_TAG_DICTIONARY.some(t => t.name.toLowerCase() === 'ready-to-eat'), 'Ready-to-eat must be removed');

    // Every entry has stable unique ID, name, category, icon, color
    const ids = new Set();
    const icons = new Set();
    for (const tag of INITIAL_TAG_DICTIONARY) {
      assert.ok(tag.id && !ids.has(tag.id), `Duplicate or empty id: ${tag.id}`);
      ids.add(tag.id);
      assert.ok(tag.name.trim().length > 0);
      assert.ok(tag.category.trim().length > 0);
      assert.ok(TAG_ICON_KEYS.includes(tag.icon), `Unknown icon key: ${tag.icon}`);
      assert.ok(!icons.has(tag.icon), `Every tag must have its own distinct icon key: ${tag.icon}`);
      icons.add(tag.icon);
      assert.match(tag.color, /^#[0-9a-f]{6}$/i);
      assert.equal(tag.isBuiltIn, true);
    }

    // Two-tone specs
    const shellfish = INITIAL_TAG_DICTIONARY.find(t => t.name === 'Shellfish');
    assert.equal(shellfish.id, 'tag_shellfish');
    assert.equal(shellfish.secondaryColor, '#ffffff');
    const poultry = INITIAL_TAG_DICTIONARY.find(t => t.name === 'Poultry');
    assert.equal(poultry.color, '#f29cb8');
    assert.equal(poultry.secondaryColor, '#ffffff');

    // Repeated merges & reloads never duplicate built-in entries
    const merged = mergeTagDictionary([...createInitialTagDictionary(), ...createInitialTagDictionary()]);
    assert.equal(merged.length, 33);
    StateStorage.save();
    Persistence.load();
    StateStorage.save();
    Persistence.load();
    assert.equal(state.tags.length, 33);
    console.log('[TAG-1] 33-tag dictionary, distinct icons, no Fermented/Ready-to-eat, idempotent seeding: PASSED');
  }

  // ── TAG-2: All 34 SVG icons obey strict filled-form rules (no strokes, no rects, accessible) ──
  {
    const renderedMarkupByIcon = new Map();
    for (const tag of INITIAL_TAG_DICTIONARY) {
      const svg = renderTagIconSvg(tag, { size: 16 });
      assert.ok(svg.includes('viewBox="0 0 24 24"'), `${tag.name} must use 24x24 viewBox`);
      assert.ok(!/\bstroke\s*=/i.test(svg), `${tag.name} must have NO strokes/outlines`);
      assert.ok(!/\bstroke-width\s*=/i.test(svg), `${tag.name} must have NO stroke-width`);
      assert.ok(!/<rect\b/i.test(svg), `${tag.name} must have NO rect containers/backgrounds`);
      assert.ok(svg.includes('fill='), `${tag.name} must use solid fill`);
      assert.ok(svg.includes('role="img"'), `${tag.name} must expose role="img"`);
      assert.ok(svg.includes(`aria-label="${tag.name}"`), `${tag.name} must include accessible label`);
      if (tag.icon === 'shellfish') {
        assert.ok(svg.includes('fill="#ffffff"'));
        assert.equal((svg.match(/<circle\b/gi) || []).length, 2, 'Shellfish crab uses 2 crisp white eyes');
      }
      if (tag.icon === 'poultry') {
        assert.ok(svg.includes('fill="#f29cb8"'), 'Poultry meat is #f29cb8');
        assert.ok(svg.includes('fill="#ffffff"'), 'Poultry bone + knobs are #ffffff');
      }
      if (tag.icon === 'legumes') {
        assert.equal(tag.color, '#b34252', 'Legumes uses dark maroon');
        assert.equal((svg.match(/<circle\b/gi) || []).length, 0, 'Legumes is a single simple bean (no pea pod)');
      }
      if (tag.icon === 'sweets') {
        assert.ok(svg.includes('fill="#d94fd6"'), 'Sweets lollipop uses vivid pink-purple');
      }
      if (tag.icon === 'protein_shakes') {
        assert.ok(svg.includes('fill="#3b8eea"'), 'Protein Shakes has blue lid');
        assert.ok(svg.includes('fill="#e5e7eb"'), 'Protein Shakes has light-gray body');
      }
      if (tag.icon === 'unsweetened') {
        assert.ok(svg.includes('fill="#f5f5f5"'), 'Unsweetened has white sugar cubes');
        assert.ok(svg.includes('fill="#ef3b32"'), 'Unsweetened has red cross');
      }
      renderedMarkupByIcon.set(tag.icon, svg);
    }
    assert.notEqual(
      renderedMarkupByIcon.get('processed'),
      renderedMarkupByIcon.get('ultra_processed'),
      'Processed and Ultra-processed must be visually distinct'
    );
    console.log('[TAG-2] All 33 filled SVGs (no strokes/rects, two-tone specs, distinct factories): PASSED');
  }

  // ── TAG-3: Seafood → Shellfish migration & Fermented removal on load/import ──
  {
    resetAll();
    const legacyTags = [
      { id: 'tag_seafood', name: 'Seafood', category: 'Seafood', icon: 'seafood', color: '#f56f52', isBuiltIn: true },
      { id: 'tag_ready_to_eat', name: 'Ready-to-eat', category: 'Modifier', icon: 'ready_to_eat', color: '#a8d5a2', isBuiltIn: true },
      { id: 'tag_c_ferm', name: 'Fermented', category: 'Prep', icon: 'custom', color: '#4ea84f', isBuiltIn: false },
      { id: 'tag_c_keep', name: 'Organic', category: 'Source', icon: 'custom', color: '#7ec850', isBuiltIn: false }
    ];
    global.localStorage.setItem(TAGS_KEY, JSON.stringify(legacyTags));
    const rawIngs = JSON.parse(JSON.stringify(state.ingredients));
    rawIngs[0].tagIds = ['tag_seafood', 'tag_ready_to_eat', 'tag_c_ferm', 'tag_c_keep', 'tag_shellfish'];
    rawIngs[1].tagIds = ['tag_seafood', 'tag_dried'];
    global.localStorage.setItem(STORAGE_KEY, JSON.stringify(rawIngs));

    Persistence.load();
    assert.equal(state.tags.length, 34, '33 built-in + 1 kept custom Organic tag');
    assert.ok(!state.tags.some(t => t.id === 'tag_seafood' || t.name.toLowerCase() === 'seafood'));
    assert.ok(!state.tags.some(t => t.id === 'tag_ready_to_eat' || t.name.toLowerCase() === 'ready-to-eat'));
    assert.ok(state.tags.some(t => t.id === 'tag_shellfish' && t.name === 'Shellfish'));
    assert.ok(!state.tags.some(t => t.name.toLowerCase() === 'fermented'));
    assert.ok(state.tags.some(t => t.id === 'tag_c_keep' && t.name === 'Organic'));
    assert.deepEqual(state.ingredients[0].tagIds, ['tag_shellfish', 'tag_c_keep'], 'tag_seafood migrates & deduplicates; Fermented & Ready-to-eat stripped');
    assert.deepEqual(state.ingredients[1].tagIds, ['tag_shellfish', 'tag_dried']);

    // Creating removed tags is cleanly blocked
    assert.ok(createCustomTag(state.tags, { name: 'Fermented' }).error, 'Obsolete Fermented tag cannot be re-added');
    assert.ok(createCustomTag(state.tags, { name: 'Ready-to-eat' }).error, 'Obsolete Ready-to-eat tag cannot be re-added');

    // Resolving a legacy tag_seafood ID in-memory still finds Shellfish safely
    const resolved = resolveIngredientTags({ tagIds: ['tag_seafood'] }, state.tags);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].id, 'tag_shellfish');
    assert.equal(resolved[0].name, 'Shellfish');
    console.log('[TAG-3] Seafood→Shellfish migration & Fermented removal: PASSED');
  }

  // ── TAG-4: Assign multiple identity + modifier tags, dedup, search, safe removal ──
  {
    resetAll();
    const ing = state.ingredients[0];
    const ingCountBefore = state.ingredients.length;
    const dictCountBefore = state.tags.length;

    assert.equal(assignTagToIngredient(ing, 'tag_poultry', state.tags).changed, true);
    assert.equal(assignTagToIngredient(ing, 'tag_breaded', state.tags).changed, true);
    assert.equal(assignTagToIngredient(ing, 'tag_processed', state.tags).changed, true);
    assert.equal(assignTagToIngredient(ing, 'tag_poultry', state.tags).changed, false); // duplicate prevented
    assert.deepEqual(ing.tagIds, ['tag_poultry', 'tag_breaded', 'tag_processed']);

    assert.equal(removeTagFromIngredient(ing, 'tag_breaded').changed, true);
    assert.deepEqual(ing.tagIds, ['tag_poultry', 'tag_processed']);
    assert.equal(state.ingredients.length, ingCountBefore);
    assert.equal(state.tags.length, dictCountBefore);

    assert.deepEqual(searchTags(state.tags, 'ultra').map(t => t.id), ['tag_ultra_processed']);
    assert.deepEqual(searchTags(state.tags, 'shell').map(t => t.id), ['tag_shellfish']);
    assert.equal(searchTags(state.tags, 'modifier').length, 13);
    assert.equal(searchTags(state.tags, 'product').length, 8);
    assert.equal(searchTags(state.tags, 'food').length, 12);
    console.log('[TAG-4] Multi-tag identity+modifier assignment, search & safe removal: PASSED');
  }

  // ── TAG-5: Custom tag create, persist across reload, delete & orphan cleanup ──
  {
    resetAll();
    assert.ok(createCustomTag(state.tags, { name: '   ' }).error);
    assert.ok(createCustomTag(state.tags, { name: 'shellfish' }).error);

    const created = createCustomTag(state.tags, {
      name: 'Air-fried',
      category: 'Prep',
      icon: 'fried',
      color: '#e6b355'
    });
    assert.ok(created.tag);
    const customId = created.tag.id;

    assignTagToIngredient(state.ingredients[0], customId, state.tags);
    assignTagToIngredient(state.ingredients[1], customId, state.tags);
    assignTagToIngredient(state.ingredients[1], 'tag_tubers', state.tags);
    assert.equal(countIngredientsWithTag(state.ingredients, customId), 2);

    StateStorage.save();
    state.tags = [];
    state.ingredients.forEach(i => { i.tagIds = []; });
    Persistence.load();

    assert.ok(state.tags.some(t => t.id === customId && t.name === 'Air-fried'));
    assert.deepEqual(state.ingredients[0].tagIds, [customId]);
    assert.deepEqual(state.ingredients[1].tagIds, [customId, 'tag_tubers']);

    assert.equal(deleteCustomTag(state.tags, state.ingredients, 'tag_tubers').deleted, false);
    const del = deleteCustomTag(state.tags, state.ingredients, customId);
    assert.equal(del.deleted, true);
    assert.equal(del.removedCount, 2);
    assert.deepEqual(state.ingredients[0].tagIds, []);
    assert.deepEqual(state.ingredients[1].tagIds, ['tag_tubers']);

    const ingCopy = { tagIds: ['ghost', 'tag_seafood', 'tag_shellfish', 'tag_dairy'] };
    sanitizeAllIngredientTags([ingCopy], state.tags);
    assert.deepEqual(ingCopy.tagIds, ['tag_shellfish', 'tag_dairy']);
    assert.deepEqual(normalizeTagIds('invalid'), []);
    console.log('[TAG-5] Custom tag lifecycle, persistence, deletion & orphan cleanup: PASSED');
  }

  // ── TAG-6: Complete independence from solver, fingerprint & nutrition ──
  {
    resetAll();
    const fpBefore = generateStateFingerprint(state);
    const solveBefore = solveModel(state);

    assignTagToIngredient(state.ingredients[0], 'tag_poultry', state.tags);
    assignTagToIngredient(state.ingredients[0], 'tag_breaded', state.tags);
    assignTagToIngredient(state.ingredients[1], 'tag_tubers', state.tags);
    assignTagToIngredient(state.ingredients[1], 'tag_boiled', state.tags);
    assignTagToIngredient(state.ingredients[2], 'tag_dairy', state.tags);
    assignTagToIngredient(state.ingredients[2], 'tag_unsweetened', state.tags);

    assert.equal(generateStateFingerprint(state), fpBefore);
    const solveAfter = solveModel(state);
    assert.equal(solveAfter.feasible, solveBefore.feasible);
    assert.ok(Math.abs(solveAfter.objective - solveBefore.objective) < 1e-12);
    assert.deepEqual(solveAfter.result.totals, solveBefore.result.totals);
    console.log('[TAG-6] Complete independence from solver, fingerprint & nutrition: PASSED');
  }

  // ── TAG-7: Title strip rendering (0, 3, and 7+ overflow) & Import/Export validation ──
  {
    resetAll();
    assert.equal(renderTagIconStripHtml([]), '');
    const sevenHtml = renderTagIconStripHtml(INITIAL_TAG_DICTIONARY.slice(0, 7), { maxVisible: 3, size: 16, ingId: 'ing_0' });
    assert.equal((sevenHtml.match(/class="ing-title-tag-btn"/g) || []).length, 3);
    assert.ok(sevenHtml.includes('>+4<'));

    assert.deepEqual(ImportExport._validate({
      ingredients: [{
        name: 'Tuna', servingSize: 113, unit: 'g',
        calories: 130, protein: 29, carbs: 0, fat: 1.5,
        tagIds: ['tag_fish', 'tag_canned']
      }],
      tags: [{ id: 'tag_c_1', name: 'In Water', category: 'Prep', icon: 'unsweetened', color: '#a3d4e8' }]
    }), []);
    assert.ok(ImportExport._validate({
      ingredients: [{
        name: 'Tuna', servingSize: 113, unit: 'g',
        calories: 130, protein: 29, carbs: 0, fat: 1.5,
        tagIds: [123]
      }]
    }).some(e => e.includes('tagIds')));
    console.log('[TAG-7] Title strip overflow & Import/Export schema validation: PASSED');
  }

  // ── TAG-8: UI.renderIngredients renders expanded modifier + food tags safely ──
  {
    resetAll();
    assignTagToIngredient(state.ingredients[0], 'tag_poultry', state.tags);
    assignTagToIngredient(state.ingredients[0], 'tag_breaded', state.tags);
    assignTagToIngredient(state.ingredients[1], 'tag_tubers', state.tags);
    const prevDoc = global.document;
    const ingList = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    global.document = {
      getElementById: (id) => (id === 'ingredient-list' ? ingList : null),
      createElement: () => ({ textContent: '', innerHTML: '', classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {} }),
      querySelectorAll: () => []
    };
    try {
      UI.renderIngredients();
      assert.ok(ingList.innerHTML.includes('data-tag-icon="poultry"'));
      assert.ok(ingList.innerHTML.includes('data-tag-icon="breaded"'));
      assert.ok(ingList.innerHTML.includes('data-tag-icon="tubers"'));
      assert.ok(ingList.innerHTML.includes('ing-tags-empty-hint">None<'));
    } finally {
      global.document = prevDoc;
    }
    console.log('[TAG-8] UI ingredient title & expanded tags row rendering: PASSED');
  }

  resetAll();
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' ALL 33-TAG INGREDIENT TAGGING SYSTEM TESTS PASSED!                ');
  console.log('═══════════════════════════════════════════════════════════════════');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runIngredientTagsTestSuite();
}
