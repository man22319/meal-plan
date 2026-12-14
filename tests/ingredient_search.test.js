// ══════════════════════════════════════════
// INGREDIENT LIVE SEARCH UNIT TESTS
// ══════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { state } from '../src/core/state.js';
import { UI } from '../src/ui/render.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let failed = 0;
function assert(name, condition, details = '') {
  if (condition) {
    console.log(`[PASS] ${name}`);
  } else {
    console.error(`[FAIL] ${name} ${details ? `— ${details}` : ''}`);
    failed++;
  }
}

export function runIngredientSearchTestSuite() {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' RUNNING INGREDIENT LIVE SEARCH TEST SUITE                         ');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  // Set up mock DOM elements
  const mockCards = [];
  const searchInput = {
    value: '',
    focusCallCount: 0,
    focus() { this.focusCallCount++; },
    blur() {}
  };
  const searchClearBtn = {
    classList: {
      classes: new Set(['hidden']),
      toggle(cls, force) {
        if (force) this.classes.add(cls);
        else this.classes.delete(cls);
      },
      add(cls) { this.classes.add(cls); },
      remove(cls) { this.classes.delete(cls); },
      contains(cls) { return this.classes.has(cls); }
    }
  };
  const querySpan = { textContent: '' };
  const emptyNotice = {
    classList: {
      classes: new Set(['hidden']),
      add(cls) { this.classes.add(cls); },
      remove(cls) { this.classes.delete(cls); },
      contains(cls) { return this.classes.has(cls); }
    },
    querySelector(sel) {
      if (sel === '.search-query-text') return querySpan;
      return null;
    }
  };

  const container = {
    innerHTML: '',
    querySelectorAll(sel) {
      if (sel === '.ingredient-card') return mockCards;
      if (sel === 'input, select' || sel.startsWith('.segmented-btn') || sel === '.del-btn') return [];
      return [];
    }
  };

  global.document = {
    getElementById(id) {
      if (id === 'ingredient-search-input') return searchInput;
      if (id === 'ingredient-search-clear') return searchClearBtn;
      if (id === 'ingredient-search-empty') return emptyNotice;
      if (id === 'ingredient-list') return container;
      return null;
    }
  };

  // Setup test ingredients
  state.ingredients = [
    { id: 'ing_1', name: 'Chicken Breast', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6 },
    { id: 'ing_2', name: 'Whole Milk', servingSize: 240, unit: 'mL', calories: 150, protein: 8, carbs: 12, fat: 8 },
    { id: 'ing_3', name: 'Almond Butter', servingSize: 32, unit: 'g', calories: 190, protein: 7, carbs: 6, fat: 18 }
  ];

  mockCards.length = 0;
  state.ingredients.forEach((ing, i) => {
    mockCards.push({
      dataset: { i: String(i) },
      style: { display: '' },
      querySelector(sel) {
        if (sel === '.ing-name-input') return { value: ing.name, focus() {}, scrollIntoView() {} };
        return null;
      }
    });
  });

  // [IS-1] Empty search query shows all cards and hides clear button
  searchInput.value = '';
  UI.filterIngredients();
  assert('[IS-1] Empty search query: all cards visible', mockCards.every(c => c.style.display === ''));
  assert('[IS-1] Empty search query: clear button hidden', searchClearBtn.classList.contains('hidden'));
  assert('[IS-1] Empty search query: empty notice hidden', emptyNotice.classList.contains('hidden'));

  // [IS-2] Query matching subset of ingredients
  searchInput.value = 'milk';
  UI.filterIngredients();
  assert('[IS-2] "milk" query: card 0 hidden', mockCards[0].style.display === 'none');
  assert('[IS-2] "milk" query: card 1 visible', mockCards[1].style.display === '');
  assert('[IS-2] "milk" query: card 2 hidden', mockCards[2].style.display === 'none');
  assert('[IS-2] "milk" query: clear button shown', !searchClearBtn.classList.contains('hidden'));
  assert('[IS-2] "milk" query: empty notice hidden', emptyNotice.classList.contains('hidden'));

  // [IS-3] Case-insensitive substring matching
  searchInput.value = 'CHICK';
  UI.filterIngredients();
  assert('[IS-3] "CHICK" query matches "Chicken Breast"', mockCards[0].style.display === '' && mockCards[1].style.display === 'none');

  // [IS-4] Query with no matches displays empty notice with query text
  searchInput.value = 'avocado';
  UI.filterIngredients();
  assert('[IS-4] "avocado" query: all cards hidden', mockCards.every(c => c.style.display === 'none'));
  assert('[IS-4] "avocado" query: empty notice visible', !emptyNotice.classList.contains('hidden'));
  assert('[IS-4] "avocado" query: search query text set in notice', querySpan.textContent === 'avocado');

  // [IS-5] Clearing search query restores cards and hides empty notice
  searchInput.value = '';
  UI.filterIngredients();
  assert('[IS-5] Reset query: all cards visible', mockCards.every(c => c.style.display === ''));
  assert('[IS-5] Reset query: empty notice hidden', emptyNotice.classList.contains('hidden'));
  assert('[IS-5] Reset query: clear button hidden', searchClearBtn.classList.contains('hidden'));

  // [IS-6] Top-of-Ingredients Add button placement, styling & shared creation workflow
  {
    const indexHtml = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    const ingSectionStart = indexHtml.indexOf('id="ingredients-section"');
    const topBtnPos = indexHtml.indexOf('id="add-ingredient-top-btn"');
    const appraisalKeyPos = indexHtml.indexOf('id="appraisal-key"');
    const ingListPos = indexHtml.indexOf('id="ingredient-list"');
    const bottomBtnPos = indexHtml.indexOf('id="add-ingredient-btn"');
    const resetBtnPos = indexHtml.indexOf('id="clear-data-btn"');

    assert('[IS-6] Top Add Ingredient button exists inside ingredients-section',
      ingSectionStart !== -1 && topBtnPos > ingSectionStart);
    assert('[IS-6] Top Add Ingredient button precedes appraisal-key and ingredient-list',
      topBtnPos < appraisalKeyPos && appraisalKeyPos < ingListPos);
    assert('[IS-6] Existing bottom Add and Reset buttons preserved',
      bottomBtnPos > ingListPos && resetBtnPos > bottomBtnPos);

    const inputsCss = fs.readFileSync(path.resolve(__dirname, '../styles/components/inputs.css'), 'utf8');
    const baseBtnIdx = inputsCss.indexOf('.btn {');
    const topBtnCssIdx = inputsCss.indexOf('.ingredient-add-top-btn {');
    assert('[IS-6] Monochrome larger button styles defined after .btn cascade',
      baseBtnIdx !== -1 && topBtnCssIdx > baseBtnIdx &&
      inputsCss.includes('min-height: 44px') &&
      inputsCss.includes('.ingredient-add-top-btn:focus-visible'));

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

    const makeMockButton = (id) => {
      const listeners = [];
      return {
        id,
        dataset: {},
        addEventListener(ev, fn) {
          if (ev === 'click') listeners.push(fn);
        },
        click() {
          listeners.forEach(fn => fn({ preventDefault() {}, stopPropagation() {} }));
        },
        get listenerCount() { return listeners.length; }
      };
    };

    const topBtn = makeMockButton('add-ingredient-top-btn');
    const bottomBtn = makeMockButton('add-ingredient-btn');
    let focusCalls = 0;
    let scrollCalls = 0;
    const listMock = {
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll(sel) {
        if (sel === '.ingredient-card') {
          return state.ingredients.map((_ing, i) => ({
            dataset: { i: String(i) },
            style: { display: '' },
            querySelector(subSel) {
              if (subSel === '.ing-name-input') {
                return {
                  value: state.ingredients[i].name,
                  focus() { focusCalls++; },
                  scrollIntoView() { scrollCalls++; }
                };
              }
              return null;
            }
          }));
        }
        return [];
      }
    };
    const searchMock = { value: 'milk' };

    global.document = {
      getElementById(id) {
        if (id === 'add-ingredient-top-btn') return topBtn;
        if (id === 'add-ingredient-btn') return bottomBtn;
        if (id === 'ingredient-list') return listMock;
        if (id === 'ingredient-search-input') return searchMock;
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
        { id: 'ing_1', name: 'Chicken Breast', servingSize: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6 }
      ];

      UI.renderIngredients();
      UI.renderIngredients(); // Re-render to verify idempotent listener binding

      assert('[IS-6] Listeners bound once on both top and bottom buttons',
        topBtn.listenerCount === 1 && bottomBtn.listenerCount === 1);

      const countBefore = state.ingredients.length;
      topBtn.click();
      assert('[IS-6] Clicking top button adds one ingredient via shared workflow',
        state.ingredients.length === countBefore + 1);
      assert('[IS-6] Clicking top button clears active search query',
        searchMock.value === '');
      assert('[IS-6] Clicking top button opens & focuses newly created card',
        focusCalls === 1 && scrollCalls === 1 && state.ingredients[state.ingredients.length - 1].name === '');

      bottomBtn.click();
      assert('[IS-6] Clicking bottom button still adds one ingredient via shared workflow',
        state.ingredients.length === countBefore + 2);
    } finally {
      state.ingredients = prevIngredients;
      global.document = prevDoc;
      global.localStorage = prevStorage;
    }
  }

  console.log(`\nIngredient Search Tests: ${failed === 0 ? 'ALL PASSED' : `${failed} FAILED`}\n`);
  return failed === 0;
}

if (process.argv[1] && process.argv[1].endsWith('ingredient_search.test.js')) {
  const ok = runIngredientSearchTestSuite();
  if (!ok) process.exit(1);
}
