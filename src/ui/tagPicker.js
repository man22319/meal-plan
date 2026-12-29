// UI: tag picker and tag inspector (tag data: core/tags.js)
import { state, findIngredientById } from '../core/state.js';
import { StateStorage } from '../io/saveState.js';
import {
  TAG_ICON_KEYS,
  TAG_COLOR_PRESETS,
  mergeTagDictionary,
  resolveIngredientTags,
  searchTags,
  assignTagToIngredient,
  removeTagFromIngredient,
  createCustomTag,
  deleteCustomTag,
  countIngredientsWithTag,
  normalizeIngredientFilters
} from '../core/tags.js';
import { renderTagIconSvg, renderTagIconStripHtml, TAG_ICON_LABELS } from './tagIcons.js';
import { esc, escAttr } from './html.js';

export const MAX_VISIBLE_TITLE_TAGS = 3;
let openTagPickerIngId = null;
let tagPickerCreateOpen = false;
let tagPickerCreateDraft = { name: '', category: 'Custom', icon: 'custom', color: '#f5f5f5' };
let tagPickerCreateError = '';
const tagPickerSearchByIngId = {};
let activeTagPopoverAnchor = null;
let tagPopoverGlobalBound = false;
export function _getTagDictionary() {
  if (!Array.isArray(state.tags) || state.tags.length === 0) {
    state.tags = mergeTagDictionary(state.tags);
  }
  return state.tags;
}

export function resetTagPickerState() {
  openTagPickerIngId = null;
  tagPickerCreateOpen = false;
  tagPickerCreateDraft = { name: '', category: 'Custom', icon: 'custom', color: '#f5f5f5' };
  tagPickerCreateError = '';
  Object.keys(tagPickerSearchByIngId).forEach(k => delete tagPickerSearchByIngId[k]);
  _closeTagInspector();
}

export function _ensureTagPopoverEl() {
  if (typeof document === 'undefined' || !document.body) return null;
  let pop = document.getElementById('tag-inspector-popover');
  if (!pop && typeof document.createElement === 'function') {
    pop = document.createElement('div');
    pop.id = 'tag-inspector-popover';
    pop.className = 'tag-inspector-popover hidden';
    pop.setAttribute('role', 'tooltip');
    document.body.appendChild(pop);
  }
  if (!tagPopoverGlobalBound && typeof document.addEventListener === 'function') {
    tagPopoverGlobalBound = true;
    document.addEventListener('click', (e) => {
      if (!activeTagPopoverAnchor) return;
      const popEl = document.getElementById('tag-inspector-popover');
      if (popEl && popEl.contains?.(e.target)) return;
      if (e.target?.closest?.('.ing-title-tag-btn, .ing-tags-overflow-btn')) return;
      _closeTagInspector();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && activeTagPopoverAnchor) {
        _closeTagInspector();
      }
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('scroll', () => {
        if (activeTagPopoverAnchor) _closeTagInspector();
      }, true);
      window.addEventListener('resize', () => {
        if (activeTagPopoverAnchor) _closeTagInspector();
      });
    }
  }
  return pop;
}

export function _closeTagInspector() {
  activeTagPopoverAnchor = null;
  if (typeof document === 'undefined') return;
  const pop = document.getElementById('tag-inspector-popover');
  if (pop) {
    pop.classList?.add('hidden');
    pop.innerHTML = '';
  }
}

export function _openTagInspector(anchorEl, tags) {
  if (!anchorEl || !Array.isArray(tags) || tags.length === 0) return;
  if (activeTagPopoverAnchor === anchorEl) {
    _closeTagInspector();
    return;
  }
  const pop = _ensureTagPopoverEl();
  if (!pop) return;

  pop.innerHTML = `<div class="tag-inspector-list">${tags.map(tag => {
    const showCat = tag.category && tag.category.toLowerCase() !== (tag.name || '').toLowerCase();
    return `<div class="tag-inspector-item">${renderTagIconSvg(tag, { size: 15, decorative: true })}<span class="tag-inspector-name">${esc(tag.name)}</span>${showCat ? `<span class="tag-inspector-cat">${esc(tag.category)}</span>` : ''}</div>`;
  }).join('')}</div>`;
  pop.classList?.remove('hidden');
  activeTagPopoverAnchor = anchorEl;

  if (typeof anchorEl.getBoundingClientRect === 'function' && typeof pop.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
    const aRect = anchorEl.getBoundingClientRect();
    const pRect = pop.getBoundingClientRect();
    const vw = window.innerWidth || 440;
    const vh = window.innerHeight || 800;
    const margin = 10;
    let left = aRect.left + (aRect.width / 2) - (pRect.width / 2);
    left = Math.max(margin, Math.min(vw - pRect.width - margin, left));
    let top = aRect.bottom + 6;
    if (top + pRect.height > vh - margin) {
      top = Math.max(margin, aRect.top - pRect.height - 6);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }
}

export function _bindTagInspectEvents(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
  rootEl.querySelectorAll('.ing-title-tag-btn, .ing-tags-overflow-btn').forEach(btn => {
    if (btn.dataset?.inspectBound) return;
    if (btn.dataset) btn.dataset.inspectBound = 'true';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const dict = _getTagDictionary();
      const ingId = btn.dataset?.ingId;
      const ingIdx = btn.dataset?.ingIndex;
      const ing = ingId
        ? findIngredientById(ingId, state.ingredients)
        : (ingIdx !== undefined && ingIdx !== null ? state.ingredients[parseInt(ingIdx, 10)] : null);

      if (btn.dataset?.tagOverflow === 'true') {
        const allTags = ing ? resolveIngredientTags(ing, dict) : [];
        _openTagInspector(btn, allTags);
      } else {
        const tagId = btn.dataset?.tagInspect;
        const tag = dict.find(t => t && t.id === tagId);
        if (tag) _openTagInspector(btn, [tag]);
      }
    });
  });
}

export function _buildTagPickerDictRowsHtml(ing, idx, query) {
  const dict = _getTagDictionary();
  const matches = searchTags(dict, query);
  const assignedSet = new Set(resolveIngredientTags(ing, dict).map(t => t.id));
  const trimmedQuery = (query || '').trim();
  const exactMatch = trimmedQuery !== '' && dict.some(t => t.name.trim().toLowerCase() === trimmedQuery.toLowerCase());

  if (matches.length === 0) {
    return `
      <div class="ing-tag-dict-empty">
        <span>No tags match "${esc(trimmedQuery)}".</span>
        ${trimmedQuery ? `<button type="button" class="ing-tag-quick-create" data-i="${idx}" data-tag-quick-create="${escAttr(trimmedQuery)}">+ Create "${esc(trimmedQuery)}"</button>` : ''}
      </div>
    `;
  }

  const rowsHtml = matches.map(tag => {
    const isAssigned = assignedSet.has(tag.id);
    const showCat = tag.category && tag.category.toLowerCase() !== tag.name.toLowerCase();
    const deleteBtnHtml = tag.isBuiltIn
      ? ''
      : `<button type="button" class="ing-tag-dict-delete" data-i="${idx}" data-tag-delete="${escAttr(tag.id)}" aria-label="${escAttr(`Delete custom tag ${tag.name}`)}" title="${escAttr(`Delete custom tag ${tag.name}`)}">×</button>`;
    return `
      <div class="ing-tag-dict-row">
        <button type="button"
                class="ing-tag-option-btn${isAssigned ? ' assigned' : ''}"
                data-i="${idx}"
                data-tag-toggle="${escAttr(tag.id)}"
                aria-pressed="${isAssigned ? 'true' : 'false'}">
          ${renderTagIconSvg(tag, { size: 16, decorative: true })}
          <span class="ing-tag-option-name">${esc(tag.name)}</span>
          ${showCat ? `<span class="ing-tag-option-cat">${esc(tag.category)}</span>` : ''}
          <span class="ing-tag-option-check" aria-hidden="true">${isAssigned ? '✓' : ''}</span>
        </button>
        ${deleteBtnHtml}
      </div>
    `;
  }).join('');

  const createHintHtml = trimmedQuery && !exactMatch
    ? `<button type="button" class="ing-tag-quick-create" data-i="${idx}" data-tag-quick-create="${escAttr(trimmedQuery)}">+ Create "${esc(trimmedQuery)}"</button>`
    : '';

  return `${rowsHtml}${createHintHtml}`;
}

export function _buildTagCreateFormHtml(idx) {
  const draft = tagPickerCreateDraft;
  const iconChoicesHtml = TAG_ICON_KEYS.map(key => {
    const isSelected = draft.icon === key;
    const previewTag = {
      name: TAG_ICON_LABELS[key] || key,
      icon: key,
      color: draft.color || '#f5f5f5',
      secondaryColor: '#ffffff'
    };
    return `<button type="button" class="ing-tag-icon-choice${isSelected ? ' selected' : ''}" data-i="${idx}" data-tag-icon-choice="${escAttr(key)}" aria-label="${escAttr(TAG_ICON_LABELS[key] || key)}" title="${escAttr(TAG_ICON_LABELS[key] || key)}" aria-pressed="${isSelected ? 'true' : 'false'}">${renderTagIconSvg(previewTag, { size: 16, decorative: true })}</button>`;
  }).join('');

  const colorChoicesHtml = TAG_COLOR_PRESETS.map(preset => {
    const isSelected = (draft.color || '').toLowerCase() === preset.value.toLowerCase();
    return `<button type="button" class="ing-tag-color-choice${isSelected ? ' selected' : ''}" data-i="${idx}" data-tag-color-choice="${escAttr(preset.value)}" style="background-color:${escAttr(preset.value)}" aria-label="${escAttr(preset.label)}" title="${escAttr(preset.label)}" aria-pressed="${isSelected ? 'true' : 'false'}"></button>`;
  }).join('');

  const errHtml = tagPickerCreateError
    ? `<div class="ing-tag-create-error" role="alert">${esc(tagPickerCreateError)}</div>`
    : '';

  return `
    <div class="ing-tag-create-form" data-i="${idx}">
      <div class="ing-tag-create-fields">
        <input type="text" class="ing-tag-create-name" data-i="${idx}" value="${escAttr(draft.name)}" placeholder="Tag name" aria-label="Custom tag name" maxlength="36" autocomplete="off" />
        <input type="text" class="ing-tag-create-category" data-i="${idx}" value="${escAttr(draft.category)}" placeholder="Category" aria-label="Custom tag category" maxlength="32" autocomplete="off" />
      </div>
      <div>
        <div class="ing-tag-create-sub-label">Symbol</div>
        <div class="ing-tag-icon-palette">${iconChoicesHtml}</div>
      </div>
      <div>
        <div class="ing-tag-create-sub-label">Color</div>
        <div class="ing-tag-color-palette">${colorChoicesHtml}</div>
      </div>
      ${errHtml}
      <div class="ing-tag-create-actions">
        <button type="button" class="ing-tag-create-cancel" data-i="${idx}">Cancel</button>
        <button type="button" class="ing-tag-create-submit" data-i="${idx}">Create &amp; Assign</button>
      </div>
    </div>
  `;
}

export function buildIngredientTagsRowHtml(ing, idx) {
  const dict = _getTagDictionary();
  const ingKey = ing.id || String(idx);
  const assigned = resolveIngredientTags(ing, dict);
  const isOpen = openTagPickerIngId === ingKey;
  const query = tagPickerSearchByIngId[ingKey] || '';

  const assignedHtml = assigned.length > 0
    ? assigned.map(tag => `
        <span class="ing-assigned-tag" data-tag-id="${escAttr(tag.id)}">
          ${renderTagIconSvg(tag, { size: 15, decorative: true })}
          <span class="ing-assigned-tag-name">${esc(tag.name)}</span>
          <button type="button" class="ing-assigned-tag-remove" data-i="${idx}" data-tag-remove="${escAttr(tag.id)}" aria-label="${escAttr(`Remove tag ${tag.name}`)}" title="${escAttr(`Remove ${tag.name}`)}">×</button>
        </span>
      `).join('')
    : '<span class="ing-tags-empty-hint">None</span>';

  const pickerHtml = isOpen
    ? `
      <div class="ing-tag-picker" data-i="${idx}" data-id="${escAttr(ingKey)}">
        <div class="ing-tag-picker-top">
          <input type="text" class="ing-tag-search-input" data-i="${idx}" value="${escAttr(query)}" placeholder="Search tags..." aria-label="Search tag dictionary" autocomplete="off" />
          <button type="button" class="ing-tag-new-toggle${tagPickerCreateOpen ? ' active' : ''}" data-i="${idx}" aria-expanded="${tagPickerCreateOpen ? 'true' : 'false'}">+ New</button>
        </div>
        <div class="ing-tag-dict-list" data-i="${idx}">
          ${_buildTagPickerDictRowsHtml(ing, idx, query)}
        </div>
        ${tagPickerCreateOpen ? _buildTagCreateFormHtml(idx) : ''}
      </div>
    `
    : '';

  return `
    <div class="ing-tags-summary-line">
      <label class="ing-tags-label">Tags</label>
      <div class="ing-tags-assigned-list">${assignedHtml}</div>
      <button type="button" class="ing-tags-edit-btn${isOpen ? ' active' : ''}" data-i="${idx}" data-tag-picker-toggle="${escAttr(ingKey)}" aria-expanded="${isOpen ? 'true' : 'false'}">${isOpen ? 'Done' : '+ Tag'}</button>
    </div>
    ${pickerHtml}
  `;
}

export function _bindTagDictEvents(rowEl, idx) {
  const ui = this;
  if (!rowEl || typeof rowEl.querySelectorAll !== 'function') return;
  const ing = state.ingredients[idx];
  if (!ing) return;
  const ingKey = ing.id || String(idx);

  rowEl.querySelectorAll('[data-tag-toggle]').forEach(btn => {
    btn.addEventListener('click', function () {
      const tagId = this.dataset.tagToggle;
      const dict = _getTagDictionary();
      const isAssigned = resolveIngredientTags(ing, dict).some(t => t.id === tagId);
      if (isAssigned) {
        removeTagFromIngredient(ing, tagId);
      } else {
        assignTagToIngredient(ing, tagId, dict);
      }
      StateStorage.save();
      ui.updateIngredientTagsUI(idx, { preserveSearchFocus: true });
    });
  });

  rowEl.querySelectorAll('[data-tag-delete]').forEach(btn => {
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      const tagId = this.dataset.tagDelete;
      const dict = _getTagDictionary();
      const tag = dict.find(t => t && t.id === tagId);
      if (!tag || tag.isBuiltIn) return;
      const useCount = countIngredientsWithTag(state.ingredients, tagId);
      const msg = useCount > 0
        ? `Delete custom tag "${tag.name}"? It will be removed from ${useCount} ingredient${useCount === 1 ? '' : 's'}.`
        : `Delete custom tag "${tag.name}"?`;
      if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(msg)) {
        return;
      }
      const res = deleteCustomTag(dict, state.ingredients, tagId);
    if (res.deleted) {
      state.ingredientFilters = normalizeIngredientFilters(state.ingredientFilters, dict);
      _closeTagInspector();
      StateStorage.save();
      state.ingredients.forEach((_, i) => ui.updateIngredientTagsUI(i, { syncResults: false }));
      ui.renderIngredientFilterControls();
      ui.filterIngredients();
      if (state.result) ui.renderResults({ scroll: false });
    }
    });
  });

  rowEl.querySelectorAll('[data-tag-quick-create]').forEach(btn => {
    btn.addEventListener('click', function () {
      const prefill = this.dataset.tagQuickCreate || tagPickerSearchByIngId[ingKey] || '';
      tagPickerCreateOpen = true;
      tagPickerCreateError = '';
      tagPickerCreateDraft = { name: prefill.trim(), category: 'Custom', icon: 'custom', color: '#f5f5f5' };
      ui.updateIngredientTagsUI(idx);
      const card = document.querySelector?.(`.ingredient-card[data-i="${idx}"]`);
      card?.querySelector?.('.ing-tag-create-name')?.focus?.();
    });
  });
}

export function bindIngredientTagsRowEvents(rowEl, idx) {
  const ui = this;
  if (!rowEl || typeof rowEl.querySelectorAll !== 'function') return;
  const ing = state.ingredients[idx];
  if (!ing) return;
  const ingKey = ing.id || String(idx);

  const toggleBtn = rowEl.querySelector?.('[data-tag-picker-toggle]');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      if (openTagPickerIngId === ingKey) {
        openTagPickerIngId = null;
        tagPickerCreateOpen = false;
        tagPickerCreateError = '';
      } else {
        const prevKey = openTagPickerIngId;
        openTagPickerIngId = ingKey;
        tagPickerCreateOpen = false;
        tagPickerCreateError = '';
        if (prevKey && prevKey !== ingKey) {
          const prevIdx = state.ingredients.findIndex((it, i2) => (it.id || String(i2)) === prevKey);
          if (prevIdx !== -1) ui.updateIngredientTagsUI(prevIdx, { syncResults: false });
        }
      }
      ui.updateIngredientTagsUI(idx, { syncResults: false });
      if (openTagPickerIngId === ingKey) {
        rowEl.querySelector?.('.ing-tag-search-input')?.focus?.();
      }
    });
  }

  rowEl.querySelectorAll('[data-tag-remove]').forEach(btn => {
    btn.addEventListener('click', function () {
      const tagId = this.dataset.tagRemove;
      removeTagFromIngredient(ing, tagId);
      _closeTagInspector();
      StateStorage.save();
      ui.updateIngredientTagsUI(idx);
    });
  });

  const searchInput = rowEl.querySelector?.('.ing-tag-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      tagPickerSearchByIngId[ingKey] = this.value;
      const listEl = rowEl.querySelector?.('.ing-tag-dict-list');
      if (listEl) {
        listEl.innerHTML = _buildTagPickerDictRowsHtml(ing, idx, this.value);
        ui._bindTagDictEvents(listEl, idx);
      }
    });
  }

  const newToggleBtn = rowEl.querySelector?.('.ing-tag-new-toggle');
  if (newToggleBtn) {
    newToggleBtn.addEventListener('click', () => {
      tagPickerCreateOpen = !tagPickerCreateOpen;
      tagPickerCreateError = '';
      if (tagPickerCreateOpen) {
        const currentQuery = (tagPickerSearchByIngId[ingKey] || '').trim();
        tagPickerCreateDraft = { name: currentQuery, category: 'Custom', icon: 'custom', color: '#f5f5f5' };
      }
      ui.updateIngredientTagsUI(idx, { syncResults: false });
      if (tagPickerCreateOpen) {
        rowEl.querySelector?.('.ing-tag-create-name')?.focus?.();
      }
    });
  }

  ui._bindTagDictEvents(rowEl, idx);

  const createNameInput = rowEl.querySelector?.('.ing-tag-create-name');
  if (createNameInput) {
    createNameInput.addEventListener('input', function () {
      tagPickerCreateDraft.name = this.value;
      if (tagPickerCreateError) {
        tagPickerCreateError = '';
        const errEl = rowEl.querySelector?.('.ing-tag-create-error');
        if (errEl) errEl.textContent = '';
      }
    });
  }
  const createCatInput = rowEl.querySelector?.('.ing-tag-create-category');
  if (createCatInput) {
    createCatInput.addEventListener('input', function () {
      tagPickerCreateDraft.category = this.value;
    });
  }

  rowEl.querySelectorAll('[data-tag-icon-choice]').forEach(btn => {
    btn.addEventListener('click', function () {
      tagPickerCreateDraft.icon = this.dataset.tagIconChoice || 'custom';
      rowEl.querySelectorAll('[data-tag-icon-choice]').forEach(other => {
        const active = other.dataset.tagIconChoice === tagPickerCreateDraft.icon;
        other.classList?.toggle('selected', active);
        other.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      });
    });
  });

  rowEl.querySelectorAll('[data-tag-color-choice]').forEach(btn => {
    btn.addEventListener('click', function () {
      tagPickerCreateDraft.color = this.dataset.tagColorChoice || '#f5f5f5';
      rowEl.querySelectorAll('[data-tag-color-choice]').forEach(other => {
        const active = other.dataset.tagColorChoice === tagPickerCreateDraft.color;
        other.classList?.toggle('selected', active);
        other.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      });
      rowEl.querySelectorAll('[data-tag-icon-choice] .food-tag-icon').forEach(svg => {
        svg.querySelectorAll?.('path, ellipse, circle').forEach(shape => {
          if (shape.getAttribute?.('data-secondary') === 'true') return;
          shape.setAttribute?.('fill', tagPickerCreateDraft.color);
        });
      });
    });
  });

  rowEl.querySelector?.('.ing-tag-create-cancel')?.addEventListener('click', () => {
    tagPickerCreateOpen = false;
    tagPickerCreateError = '';
    ui.updateIngredientTagsUI(idx, { syncResults: false });
  });

  const submitCreate = () => {
    const dict = _getTagDictionary();
    const res = createCustomTag(dict, {
      name: tagPickerCreateDraft.name,
      category: tagPickerCreateDraft.category,
      icon: tagPickerCreateDraft.icon,
      color: tagPickerCreateDraft.color
    });
    if (res.error) {
      tagPickerCreateError = res.error;
      ui.updateIngredientTagsUI(idx, { syncResults: false });
      return;
    }
    assignTagToIngredient(ing, res.tag.id, dict);
    tagPickerCreateOpen = false;
    tagPickerCreateError = '';
    tagPickerCreateDraft = { name: '', category: 'Custom', icon: 'custom', color: '#f5f5f5' };
    tagPickerSearchByIngId[ingKey] = '';
    StateStorage.save();
    ui.updateIngredientTagsUI(idx);
  };

  rowEl.querySelector?.('.ing-tag-create-submit')?.addEventListener('click', submitCreate);
  [createNameInput, createCatInput].forEach(inp => {
    inp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitCreate();
      }
    });
  });
}

export function updateIngredientTagsUI(idx, { preserveSearchFocus = false, syncResults = true } = {}) {
  const ui = this;
  const container = document.getElementById('ingredient-list');
  const ing = state.ingredients[idx];
  if (!container || !ing) return;
  const dict = _getTagDictionary();
  const card = container.querySelector?.(`.ingredient-card[data-i="${idx}"]`);
  if (card) {
    const cluster = card.querySelector?.('.ing-name-title-cluster');
    if (cluster) {
      const oldStrip = cluster.querySelector?.('.ing-title-tags');
      const assignedTags = resolveIngredientTags(ing, dict);
      const stripHtml = renderTagIconStripHtml(assignedTags, {
        maxVisible: MAX_VISIBLE_TITLE_TAGS,
        size: 16,
        context: 'title',
        ingIndex: idx,
        ingId: ing.id
      });
      if (oldStrip) oldStrip.remove?.();
      if (stripHtml && typeof cluster.insertAdjacentHTML === 'function') {
        cluster.insertAdjacentHTML('beforeend', stripHtml);
        _bindTagInspectEvents(cluster);
      }
    }
    const tagsRow = card.querySelector?.(`.ing-tags-row[data-i="${idx}"]`);
    if (tagsRow) {
      tagsRow.innerHTML = buildIngredientTagsRowHtml(ing, idx);
      ui.bindIngredientTagsRowEvents(tagsRow, idx);
      if (preserveSearchFocus) {
        const searchEl = tagsRow.querySelector?.('.ing-tag-search-input');
        if (searchEl) {
          searchEl.focus?.();
          const len = searchEl.value?.length || 0;
          searchEl.setSelectionRange?.(len, len);
        }
      }
    }
  }
    if (syncResults && state.result) {
      ui.renderResults({ scroll: false });
    }
    ui.renderIngredientFilterControls();
    if (state.ingredientFilters?.selectedTagIds?.length > 0 || (state.ingredientFilters?.query || '').trim() !== '') {
      ui.filterIngredients();
    }
}
