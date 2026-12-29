// UI: ingredient list sorting and recency (pure sort logic: core/ingredientSort.js)
import { state } from '../core/state.js';
import { StateStorage } from '../io/saveState.js';
import {
  DEFAULT_SORT_STATE,
  SORT_CATEGORIES,
  getSortCriterion,
  normalizeSortState,
  createRecencyTracker,
  getSortDirectionLabel,
  formatActiveSortLabel,
  doesFieldAffectSort,
  sortIngredientIndices
} from '../core/ingredientSort.js';
import {
  resolveIngredientTags,
  groupTagsByFamily,
  normalizeIngredientFilters,
  matchesIngredientFilters,
  toggleFilterTagId,
  clearFilterFamily
} from '../core/tags.js';
import { renderTagIconSvg, renderTagIconStripHtml } from './tagIcons.js';
import { _getIngredientAppraisalServings } from './appraisalSection.js';
import { MAX_VISIBLE_TITLE_TAGS, _getTagDictionary, _bindTagInspectEvents } from './tagPicker.js';
import { esc, escAttr } from './html.js';

let activeIngredientSort = { ...DEFAULT_SORT_STATE };
const ingredientRecencyTracker = createRecencyTracker();

export function captureIngredientRecency(ingredients = state.ingredients) {
  ingredientRecencyTracker.capture(ingredients);
}

export function refreshSortIfFieldAffected(field) {
  if (!doesFieldAffectSort(activeIngredientSort.key, field)) return false;
  applyIngredientSortOrder();
  return true;
}
export function getIngredientSortState() {
  return { ...activeIngredientSort };
}

export function resetIngredientRecencyTracker(ingredients = state.ingredients) {
  ingredientRecencyTracker.reset(ingredients);
}

export function getSortedIngredientIndices() {
  return sortIngredientIndices(state.ingredients, activeIngredientSort, {
    recencyTracker: ingredientRecencyTracker,
    getServings: (ing, idx) => _getIngredientAppraisalServings(ing, idx)
  });
}

export function setIngredientSort(key, direction = undefined, { render = true } = {}) {
  const criterion = getSortCriterion(key);
  if (!criterion) {
    activeIngredientSort = { ...DEFAULT_SORT_STATE };
  } else if (criterion.key === 'default') {
    activeIngredientSort = { ...DEFAULT_SORT_STATE };
  } else if (direction === 'asc' || direction === 'desc') {
    activeIngredientSort = normalizeSortState({ key: criterion.key, direction });
  } else if (activeIngredientSort.key === criterion.key) {
    activeIngredientSort = {
      key: criterion.key,
      direction: activeIngredientSort.direction === 'asc' ? 'desc' : 'asc'
    };
  } else {
    activeIngredientSort = normalizeSortState({
      key: criterion.key,
      direction: criterion.defaultDirection
    });
  }

  if (render) {
    renderIngredientSortControls();
    applyIngredientSortOrder();
  }
  return { ...activeIngredientSort };
}

export function resetIngredientSort({ render = true } = {}) {
  activeIngredientSort = { ...DEFAULT_SORT_STATE };
  if (render) {
    renderIngredientSortControls();
    applyIngredientSortOrder();
  }
  return { ...activeIngredientSort };
}

export function applyIngredientSortOrder() {
  const container = document.getElementById('ingredient-list');
  if (!container || typeof container.querySelectorAll !== 'function' || typeof container.appendChild !== 'function') {
    filterIngredients();
    return;
  }

  const cards = Array.from(container.querySelectorAll('.ingredient-card'));
  if (cards.length <= 1) {
    filterIngredients();
    return;
  }

  const cardByIndex = new Map();
  cards.forEach(card => {
    const idx = parseInt(card.dataset?.i, 10);
    if (Number.isInteger(idx)) {
      cardByIndex.set(idx, card);
    }
  });

  const orderedIndices = getSortedIngredientIndices();
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;

  orderedIndices.forEach(idx => {
    const card = cardByIndex.get(idx);
    if (card) {
      container.appendChild(card);
    }
  });

  if (activeEl && typeof activeEl.focus === 'function' && container.contains?.(activeEl)) {
    activeEl.focus({ preventScroll: true });
  }

  filterIngredients();
}

export function _toggleSortPanel(forceHidden) {
  const panel = document.getElementById('ingredient-sort-panel');
  const toggleBtn = document.getElementById('ingredient-sort-toggle-btn');
  if (!panel) return;
  const isNowHidden = typeof forceHidden === 'boolean'
    ? panel.classList.toggle('hidden', forceHidden)
    : panel.classList.toggle('hidden');
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', isNowHidden ? 'false' : 'true');
    toggleBtn.classList.toggle('active', !isNowHidden);
  }
}

export function renderIngredientSortControls() {
  const toggleBtn = document.getElementById('ingredient-sort-toggle-btn');
  const activeDot = document.getElementById('ingredient-sort-active-dot');
  const activeBar = document.getElementById('ingredient-sort-active-bar');
  const panelEl = document.getElementById('ingredient-sort-panel');

  if (toggleBtn && typeof toggleBtn.addEventListener === 'function' && !toggleBtn.dataset?.bound) {
    if (toggleBtn.dataset) toggleBtn.dataset.bound = 'true';
    toggleBtn.addEventListener('click', () => {
      _toggleSortPanel();
    });
  }

  const isDefault = activeIngredientSort.key === 'default';
  const hasTagFilters = (getIngredientFilterState().selectedTagIds || []).length > 0;
  const summaryLabel = formatActiveSortLabel(activeIngredientSort);
  const arrow = activeIngredientSort.direction === 'asc' ? '↑' : '↓';
  const dirLabel = getSortDirectionLabel(activeIngredientSort.key, activeIngredientSort.direction);

  if (toggleBtn?.classList) {
    toggleBtn.classList.toggle('has-sort', !isDefault || hasTagFilters);
  }
  if (activeDot?.classList) {
    activeDot.classList.toggle('hidden', isDefault && !hasTagFilters);
  }

  if (activeBar) {
    if (isDefault) {
      activeBar.classList?.add('hidden');
      activeBar.innerHTML = '';
    } else {
      activeBar.classList?.remove('hidden');
      activeBar.innerHTML = `
        <div class="sort-active-info">
          <span class="sort-active-lbl">Sorted</span>
          <span class="sort-active-val">${esc(summaryLabel)}</span>
        </div>
        <div class="sort-active-actions">
          <button type="button" class="sort-mini-btn" data-sort-action="flip-dir" title="Reverse sort direction">${esc(arrow)} ${esc(dirLabel)}</button>
          <button type="button" class="sort-mini-btn" data-sort-action="reset" title="Restore default database order">Reset</button>
        </div>
      `;
      activeBar.querySelector?.('[data-sort-action="flip-dir"]')?.addEventListener('click', () => {
        setIngredientSort(activeIngredientSort.key);
      });
      activeBar.querySelector?.('[data-sort-action="reset"]')?.addEventListener('click', () => {
        resetIngredientSort();
      });
    }
  }

  if (!panelEl) return;

  const activeCriterion = getSortCriterion(activeIngredientSort.key);
  const ascLabel = activeCriterion?.ascLabel
    ? `↑ ${activeCriterion.ascLabel}`
    : activeIngredientSort.key === 'name'
      ? '↑ A–Z'
      : activeIngredientSort.key === 'recency'
        ? '↑ Oldest'
        : '↑ Low–High';
  const descLabel = activeCriterion?.descLabel
    ? `↓ ${activeCriterion.descLabel}`
    : activeIngredientSort.key === 'name'
      ? '↓ Z–A'
      : activeIngredientSort.key === 'recency'
        ? '↓ Newest'
        : '↓ High–Low';

  const renderBasicGroup = () => {
    const items = [
      { key: 'default', dir: 'asc', label: 'Default' },
      { key: 'name', dir: 'asc', label: 'A–Z' },
      { key: 'name', dir: 'desc', label: 'Z–A' },
      { key: 'recency', dir: 'desc', label: 'Newest' },
      { key: 'recency', dir: 'asc', label: 'Oldest' }
    ];
    return items.map(item => {
      const isActive = activeIngredientSort.key === item.key && activeIngredientSort.direction === item.dir;
      return `<button type="button" class="sort-option-btn${isActive ? ' active' : ''}" data-sort-key="${escAttr(item.key)}" data-sort-dir="${escAttr(item.dir)}" aria-pressed="${isActive ? 'true' : 'false'}">${esc(item.label)}</button>`;
    }).join('');
  };

  const renderCategoryOptions = (category) => {
    if (category.id === 'basic') return renderBasicGroup();
    return category.criteria.map(c => {
      const isActive = activeIngredientSort.key === c.key;
      const dirGlyph = isActive ? `<span class="sort-opt-dir" aria-hidden="true">${arrow}</span>` : '';
      if (category.id === 'intrinsic' || category.id === 'serving') {
        return `<button type="button" class="sort-option-btn${isActive ? ' active' : ''}" data-sort-key="${escAttr(c.key)}" title="${escAttr(c.name)}" aria-pressed="${isActive ? 'true' : 'false'}"><span class="sort-opt-abbr">${esc(c.abbr)}</span><span class="sort-opt-name">${esc(c.name)}</span>${dirGlyph}</button>`;
      }
      return `<button type="button" class="sort-option-btn${isActive ? ' active' : ''}" data-sort-key="${escAttr(c.key)}" title="${escAttr(c.label)}" aria-pressed="${isActive ? 'true' : 'false'}">${esc(c.shortLabel)}${dirGlyph}</button>`;
    }).join('');
  };

  panelEl.innerHTML = `
    <div class="sort-panel-header">
      <div class="sort-panel-title-wrap">
        <span class="sort-panel-title">Sort</span>
        <span class="sort-panel-current">${esc(summaryLabel)}</span>
      </div>
      <div class="sort-panel-controls">
        <div class="sort-dir-group" role="group" aria-label="Sort direction">
          <button type="button" class="sort-dir-btn${!isDefault && activeIngredientSort.direction === 'asc' ? ' active' : ''}" data-sort-set-dir="asc"${isDefault ? ' disabled' : ''} aria-pressed="${!isDefault && activeIngredientSort.direction === 'asc' ? 'true' : 'false'}">${esc(ascLabel)}</button>
          <button type="button" class="sort-dir-btn${!isDefault && activeIngredientSort.direction === 'desc' ? ' active' : ''}" data-sort-set-dir="desc"${isDefault ? ' disabled' : ''} aria-pressed="${!isDefault && activeIngredientSort.direction === 'desc' ? 'true' : 'false'}">${esc(descLabel)}</button>
        </div>
        <button type="button" class="sort-mini-btn" data-sort-action="reset"${isDefault ? ' disabled' : ''}>Reset</button>
        <button type="button" class="sort-panel-close" data-sort-action="close" aria-label="Close sort panel" title="Close">×</button>
      </div>
    </div>
    <div class="sort-groups">
      ${SORT_CATEGORIES.map(cat => `
        <div class="sort-group">
          <span class="sort-group-label">${esc(cat.label)}</span>
          <div class="sort-options-grid">${renderCategoryOptions(cat)}</div>
        </div>
      `).join('')}
    </div>
    <div class="sort-panel-note">mL entries normalized to per 100 g using density (g/mL) when set. Unavailable values always appear last.</div>
    <div id="ingredient-filter-panel" class="ingredient-filter-section" role="region" aria-label="Filter ingredients by tag"></div>
  `;

  panelEl.querySelectorAll?.('.sort-option-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sortKey;
      const explicitDir = btn.dataset.sortDir;
      if (explicitDir === 'asc' || explicitDir === 'desc') {
        setIngredientSort(key, explicitDir);
      } else {
        setIngredientSort(key);
      }
    });
  });

  panelEl.querySelectorAll?.('[data-sort-set-dir]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (activeIngredientSort.key === 'default') return;
      setIngredientSort(activeIngredientSort.key, btn.dataset.sortSetDir);
    });
  });

  panelEl.querySelector?.('[data-sort-action="reset"]')?.addEventListener('click', () => {
    resetIngredientSort();
  });

  panelEl.querySelector?.('[data-sort-action="close"]')?.addEventListener('click', () => {
    _toggleSortPanel(true);
  });

  renderIngredientFilterControls();
}

export function getIngredientFilterState() {
  if (!state.ingredientFilters || typeof state.ingredientFilters !== 'object') {
    state.ingredientFilters = { query: '', selectedTagIds: [] };
  }
  return normalizeIngredientFilters(state.ingredientFilters, _getTagDictionary());
}

export function _toggleFilterPanel(forceHidden) {
  _toggleSortPanel(forceHidden);
}

export function setIngredientFilterTag(tagId, { persist = true, render = true } = {}) {
  const dict = _getTagDictionary();
  const cur = getIngredientFilterState();
  const nextSelected = toggleFilterTagId(cur.selectedTagIds, tagId).filter(id => dict.some(t => t.id === id));
  state.ingredientFilters = { query: cur.query, selectedTagIds: nextSelected };
  if (persist) StateStorage.save();
  if (render) {
    renderIngredientFilterControls();
    filterIngredients();
  }
  return { ...state.ingredientFilters };
}

export function clearIngredientFilterFamily(familyKey, { persist = true, render = true } = {}) {
  const dict = _getTagDictionary();
  const cur = getIngredientFilterState();
  state.ingredientFilters = {
    query: cur.query,
    selectedTagIds: clearFilterFamily(cur.selectedTagIds, familyKey, dict)
  };
  if (persist) StateStorage.save();
  if (render) {
    renderIngredientFilterControls();
    filterIngredients();
  }
  return { ...state.ingredientFilters };
}

export function clearAllIngredientFilters({ persist = true, render = true, clearQuery = true } = {}) {
  const cur = getIngredientFilterState();
  const nextQuery = clearQuery ? '' : cur.query;
  state.ingredientFilters = { query: nextQuery, selectedTagIds: [] };
  if (clearQuery) {
    const searchInput = document.getElementById('ingredient-search-input');
    if (searchInput) searchInput.value = '';
  }
  if (persist) StateStorage.save();
  if (render) {
    renderIngredientFilterControls();
    filterIngredients();
  }
  return { ...state.ingredientFilters };
}

export function syncSearchInputFromState() {
  const searchInput = document.getElementById('ingredient-search-input');
  if (searchInput) {
    const cur = getIngredientFilterState();
    searchInput.value = cur.query || '';
  }
}

export function renderIngredientFilterControls(matchCount = null, totalCount = null) {
  const sortToggleBtn = document.getElementById('ingredient-sort-toggle-btn');
  const sortActiveDot = document.getElementById('ingredient-sort-active-dot');
  const activeBar = document.getElementById('ingredient-filter-active-bar');
  const panelEl = document.getElementById('ingredient-filter-panel');

  const dict = _getTagDictionary();
  const filters = getIngredientFilterState();
  state.ingredientFilters = filters;
  const selectedSet = new Set(filters.selectedTagIds);
  const hasTagFilters = selectedSet.size > 0;
  const isDefaultSort = activeIngredientSort.key === 'default';
  const total = totalCount !== null ? totalCount : state.ingredients.length;
  const matched = matchCount !== null
    ? matchCount
    : state.ingredients.filter(ing => matchesIngredientFilters(ing, filters, dict)).length;
  const countLabel = `${matched} of ${total} ingredient${total === 1 ? '' : 's'}`;

  if (sortToggleBtn?.classList) {
    sortToggleBtn.classList.toggle('has-sort', !isDefaultSort || hasTagFilters);
  }
  if (sortActiveDot?.classList) {
    sortActiveDot.classList.toggle('hidden', isDefaultSort && !hasTagFilters);
  }

  if (activeBar) {
    const hasQuery = Boolean(filters.query && filters.query.trim() !== '');
    if (!hasTagFilters && !hasQuery) {
      activeBar.classList?.add('hidden');
      activeBar.innerHTML = '';
    } else {
      const selectedTags = filters.selectedTagIds
        .map(id => dict.find(t => t.id === id))
        .filter(Boolean);
      const chipsHtml = selectedTags.map(tag => `
        <span class="filter-active-chip" data-filter-chip="${escAttr(tag.id)}">
          ${renderTagIconSvg(tag, { size: 14, decorative: true })}
          <span>${esc(tag.name)}</span>
          <button type="button" class="filter-active-chip-remove" data-filter-remove="${escAttr(tag.id)}" aria-label="${escAttr(`Remove ${tag.name} filter`)}" title="${escAttr(`Remove ${tag.name}`)}">×</button>
        </span>
      `).join('');

      activeBar.classList?.remove('hidden');
      activeBar.innerHTML = `
        <div class="filter-active-top">
          <span class="filter-match-count">${esc(countLabel)}</span>
          <button type="button" class="filter-mini-btn" data-filter-action="clear-all">Clear all</button>
        </div>
        ${chipsHtml ? `<div class="filter-active-chips">${chipsHtml}</div>` : ''}
      `;
      activeBar.querySelectorAll?.('[data-filter-remove]').forEach(btn => {
        btn.addEventListener('click', () => {
          setIngredientFilterTag(btn.dataset.filterRemove);
        });
      });
      activeBar.querySelector?.('[data-filter-action="clear-all"]')?.addEventListener('click', () => {
        clearAllIngredientFilters();
      });
    }
  }

  if (!panelEl) return;

  const families = groupTagsByFamily(dict);
  panelEl.innerHTML = `
    <div class="filter-panel-header">
      <div class="filter-panel-title-wrap">
        <span class="filter-panel-title">Filter by Tag</span>
        <span class="filter-panel-count">${esc(countLabel)}</span>
      </div>
      <div class="filter-panel-controls">
        <button type="button" class="filter-mini-btn" data-filter-action="clear-all"${!hasTagFilters && !(filters.query || '').trim() ? ' disabled' : ''}>Clear all</button>
      </div>
    </div>
    <div class="filter-groups">
      ${families.map(fam => {
        const famHasActive = fam.tags.some(t => selectedSet.has(t.id));
        return `
          <div class="filter-group" data-filter-family="${escAttr(fam.key)}">
            <div class="filter-group-head">
              <div class="filter-group-label-wrap">
                <span class="filter-group-label">${esc(fam.label)}</span>
                <span class="filter-group-hint">any match</span>
              </div>
              ${famHasActive ? `<button type="button" class="filter-mini-btn" data-filter-clear-family="${escAttr(fam.key)}">Clear</button>` : ''}
            </div>
            <div class="filter-options-grid">
              ${fam.tags.map(tag => {
                const isActive = selectedSet.has(tag.id);
                return `<button type="button" class="filter-option-btn${isActive ? ' active' : ''}" data-filter-tag="${escAttr(tag.id)}" aria-pressed="${isActive ? 'true' : 'false'}">${renderTagIconSvg(tag, { size: 15, decorative: true })}<span>${esc(tag.name)}</span></button>`;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}
    </div>
    <div class="filter-panel-note">Matches any selected tag within a group, and every active group together with text search.</div>
  `;

  panelEl.querySelectorAll?.('[data-filter-tag]').forEach(btn => {
    btn.addEventListener('click', () => {
      setIngredientFilterTag(btn.dataset.filterTag);
    });
  });
  panelEl.querySelectorAll?.('[data-filter-clear-family]').forEach(btn => {
    btn.addEventListener('click', () => {
      clearIngredientFilterFamily(btn.dataset.filterClearFamily);
    });
  });
  panelEl.querySelector?.('[data-filter-action="clear-all"]')?.addEventListener('click', () => {
    clearAllIngredientFilters();
  });
}

export function _renderIngredientSearchResults(matchingIndices, totalCount, isFiltered) {
  const resultsEl = document.getElementById('ingredient-search-results');
  if (!resultsEl) return;
  if (!isFiltered || matchingIndices.length === 0) {
    resultsEl.classList?.add('hidden');
    resultsEl.innerHTML = '';
    return;
  }

  const dict = _getTagDictionary();
  const rowsHtml = matchingIndices.map(idx => {
    const ing = state.ingredients[idx];
    if (!ing) return '';
    const assignedTags = resolveIngredientTags(ing, dict);
    const iconsHtml = assignedTags.length > 0
      ? renderTagIconStripHtml(assignedTags, {
          maxVisible: MAX_VISIBLE_TITLE_TAGS,
          size: 14,
          context: 'search',
          ingIndex: idx,
          ingId: ing.id
        })
      : '';
    return `
      <div class="search-result-row" role="button" tabindex="0" data-scroll-ing-idx="${idx}" data-scroll-ing-id="${escAttr(ing.id || '')}">
        <div class="search-result-title-cluster">
          <span class="search-result-name">${esc(ing.name || 'Unnamed ingredient')}</span>
          ${iconsHtml}
        </div>
        <span class="search-result-id">${esc(ing.id || '')}</span>
      </div>
    `;
  }).join('');

  resultsEl.classList?.remove('hidden');
  resultsEl.innerHTML = `
    <div class="search-results-header">
      <span>Matching ingredients</span>
      <span>${matchingIndices.length} of ${totalCount}</span>
    </div>
    <div class="search-results-list">${rowsHtml}</div>
  `;

  _bindTagInspectEvents(resultsEl);

  resultsEl.querySelectorAll?.('.search-result-row').forEach(row => {
    const scrollToCard = () => {
      const listEl = document.getElementById('ingredient-list');
      const idx = row.dataset?.scrollIngIdx;
      const card = listEl?.querySelector?.(`.ingredient-card[data-i="${idx}"]`);
      card?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    };
    row.addEventListener('click', (e) => {
      if (e.target?.closest?.('.ing-title-tag-btn, .ing-tags-overflow-btn')) return;
      scrollToCard();
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target?.closest?.('.ing-title-tag-btn, .ing-tags-overflow-btn')) return;
        e.preventDefault();
        scrollToCard();
      }
    });
  });
}

export function filterIngredients({ persist = false } = {}) {
  const searchInput = document.getElementById('ingredient-search-input');
  const clearBtn = document.getElementById('ingredient-search-clear');
  const emptyNotice = document.getElementById('ingredient-search-empty');
  const container = document.getElementById('ingredient-list');
  if (!container) return;

  const dict = _getTagDictionary();
  const rawQuery = searchInput ? String(searchInput.value ?? '') : (state.ingredientFilters?.query || '');
  const query = rawQuery.toLowerCase().trim();
  const selectedTagIds = normalizeIngredientFilters(state.ingredientFilters, dict).selectedTagIds;
  state.ingredientFilters = { query: rawQuery, selectedTagIds };
  if (persist) {
    StateStorage.save();
  }

  if (clearBtn) {
    clearBtn.classList.toggle('hidden', query === '');
  }

  const hasTagFilters = selectedTagIds.length > 0;
  const isFiltered = query !== '' || hasTagFilters;

  if (state.ingredients.length === 0) {
    if (emptyNotice) emptyNotice.classList.add('hidden');
    _renderIngredientSearchResults([], 0, false);
    renderIngredientFilterControls(0, 0);
    return;
  }

  const cards = container.querySelectorAll('.ingredient-card');
  const matchingIndices = [];
  let visibleCount = 0;

  cards.forEach(card => {
    const idx = parseInt(card.dataset.i, 10);
    const stateIng = state.ingredients[idx];
    const ingName = stateIng?.name ?? card.querySelector('.ing-name-input')?.value ?? '';
    const candidate = stateIng
      ? { ...stateIng, name: ingName }
      : { name: ingName, tagIds: [] };
    const matches = matchesIngredientFilters(candidate, { query: rawQuery, selectedTagIds }, dict);
    card.style.display = matches ? '' : 'none';
    if (matches) {
      visibleCount++;
      matchingIndices.push(idx);
    }
  });

  renderIngredientFilterControls(visibleCount, state.ingredients.length);
  _renderIngredientSearchResults(matchingIndices, state.ingredients.length, isFiltered);

  if (emptyNotice) {
    if (isFiltered && visibleCount === 0) {
      emptyNotice.classList.remove('hidden');
      const querySpan = emptyNotice.querySelector('.search-query-text');
      if (querySpan) {
        querySpan.textContent = rawQuery.trim() || 'selected tag filters';
      }
    } else {
      emptyNotice.classList.add('hidden');
    }
  }
}
