import { resolveAvailability, resolvePreference, DEFAULT_PREFERENCE_WEIGHT, DEFAULT_MICRONUTRIENT_OPTIMIZATION, state, generateIngredientId, generateStateFingerprint, ensureIngredientId, COLLAPSE_KEY, COLLAPSE_KEY_PREFIX } from '../core/state.js';

import { StateStorage } from '../io/saveState.js';
import { Optimization } from '../solver/solver.js';
import { esc, escAttr } from './html.js';
import { getActiveNutritionWindowDays, renderWeightTab } from './weightTab.js';
import { renderStatsForNerds } from './statsForNerds.js';
import { renderResults } from './resultsSection.js';
import {
  deleteConsolidatedDraft,
  renderConsumptionCard,
  _formatConsumptionVal,
  updateConsumptionDisplay
} from './consumptionCard.js';
import { syncMaxConsumptionDefaultThreshold, updateMaxConsumptionPreview, renderMaxConsumptionSection } from './maxConsumptionSection.js';
import { runRecommendationAnalysis, renderRecommendationsTab, _bindRecommendListeners } from './recommendationsTab.js';
import {
  renderCustomFoods,
  openCustomFoodForm,
  closeCustomFoodForm,
  updateMeasuredFoodPreview,
  renderMeasuredFoodSection
} from './customFoodsSection.js';
import { resolveMealTotals } from '../core/customFoods.js';
import {
  QUANTITY_MODES,
  resolveFoodQuantityMode,
  resolveServingSize,
  describeFoodQuantity,
  formatServingLabel,
  formatServingNumber,
  normalizePhysicalUnit
} from '../core/units.js';
import { formatQuantity } from '../core/formatters.js';
import { formatNutrientEvaluation } from '../core/reportFormatters.js';
import {
  ALL_NUTRIENTS,
  TARGET_MODES,
  resolveTargetMode,
  normalizeTargetConfig,
  evaluateAllNutrientTargets
} from '../core/nutrients.js';
import { resolveIngredientTags } from '../core/tags.js';
import { renderTagIconStripHtml } from './tagIcons.js';
import {
  captureIngredientRecency,
  refreshSortIfFieldAffected,
  getIngredientSortState,
  resetIngredientRecencyTracker,
  getSortedIngredientIndices,
  setIngredientSort,
  resetIngredientSort,
  applyIngredientSortOrder,
  _toggleSortPanel,
  renderIngredientSortControls,
  getIngredientFilterState,
  _toggleFilterPanel,
  setIngredientFilterTag,
  clearIngredientFilterFamily,
  clearAllIngredientFilters,
  syncSearchInputFromState,
  renderIngredientFilterControls,
  _renderIngredientSearchResults,
  filterIngredients
} from './ingredientSortFilter.js';
import {
  clearIngredientAppraisalState,
  renderAppraisalKey,
  _renderAppraisalPillsHtml,
  _renderAppraisalDetailInnerHtml,
  _getIngredientAppraisalServings,
  _formatServingContextLabel,
  buildIngredientAppraisalInnerHtml,
  _bindAppraisalPillAndCloseEvents,
  bindAppraisalCardEvents,
  updateIngredientAppraisal
} from './appraisalSection.js';
import {
  MAX_VISIBLE_TITLE_TAGS,
  _getTagDictionary,
  resetTagPickerState,
  _ensureTagPopoverEl,
  _closeTagInspector,
  _openTagInspector,
  _bindTagInspectEvents,
  _buildTagPickerDictRowsHtml,
  _buildTagCreateFormHtml,
  buildIngredientTagsRowHtml,
  _bindTagDictEvents,
  bindIngredientTagsRowEvents,
  updateIngredientTagsUI
} from './tagPicker.js';



const EPSILON = 0.001;

export const UI = {
  getActiveNutritionWindowDays,

  // ── TARGETS ──
  renderTargets() {
    const container = document.getElementById('target-fields');
    if (!container) return;
    if (!state.targetModes || typeof state.targetModes !== 'object') {
      state.targetModes = {
        calories: TARGET_MODES.EXACT,
        protein: TARGET_MODES.EXACT,
        carbs: TARGET_MODES.EXACT,
        fat: TARGET_MODES.EXACT,
        fiber: TARGET_MODES.MIN,
        sodium: TARGET_MODES.MAX,
        potassium: TARGET_MODES.MIN
      };
    }

    const primaryFields = [
      { key: 'calories', label: 'Calories', unit: 'kcal', step: '1' },
      { key: 'protein', label: 'Protein', unit: 'g', step: '1', allowModeToggle: true },
      { key: 'carbs', label: 'Carbs', unit: 'g', step: '1' },
      { key: 'fat', label: 'Fat', unit: 'g', step: '1' }
    ];
    const optionalFields = [
      { key: 'fiber', label: 'Dietary Fiber', unit: 'g', modeLabel: 'min', step: 'any' },
      { key: 'sodium', label: 'Sodium', unit: 'mg', modeLabel: 'max', step: 'any' },
      { key: 'potassium', label: 'Potassium', unit: 'mg', modeLabel: 'min', step: 'any' }
    ];

    const getInputVal = (key) => {
      const raw = state.targets[key];
      if (raw === null || raw === undefined || raw === '') return '';
      if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
      return '';
    };

    const getRangeHint = (key) => {
      const raw = state.targets[key];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
      const cfg = normalizeTargetConfig(key, raw, state.targetModes);
      if (!cfg.configured || cfg.mode !== TARGET_MODES.RANGE) return '';
      const minStr = cfg.min !== null ? String(cfg.min) : '0';
      const maxStr = cfg.max !== null ? String(cfg.max) : '∞';
      return `<span class="target-range-hint">Range: ${esc(minStr)}–${esc(maxStr)}</span>`;
    };

    const primaryHtml = primaryFields.map(f => {
      const mode = resolveTargetMode(f.key, state.targetModes);
      const modeControlHtml = f.allowModeToggle
        ? `<select id="target-mode-${f.key}" class="target-mode-select" data-key="${f.key}" aria-label="${f.label} target type">
             <option value="exact" ${mode === 'exact' ? 'selected' : ''}>Exact</option>
             <option value="min" ${mode === 'min' ? 'selected' : ''}>Min</option>
           </select>`
        : '';
      const valStr = getInputVal(f.key);
      const rangeHint = getRangeHint(f.key);
      return `
      <div class="target-field">
        <div class="target-label-row">
          <label for="target-${f.key}">${f.label} <span class="target-unit">(${f.unit})</span></label>
          ${modeControlHtml}
        </div>
        ${rangeHint || `<input type="number" id="target-${f.key}"
               value="${escAttr(valStr)}"
               placeholder="—"
               min="0" step="${f.step}" inputmode="decimal" />`}
      </div>
    `;
    }).join('');

    const optionalHtml = optionalFields.map(f => {
      const valStr = getInputVal(f.key);
      const isSet = valStr !== '' || Boolean(state.targets[f.key] && typeof state.targets[f.key] === 'object');
      const rangeHint = getRangeHint(f.key);
      return `
      <div class="target-field target-field-optional">
        <div class="target-label-row">
          <label for="target-${f.key}">${f.label} <span class="target-mode-tag">${f.modeLabel}</span> <span class="target-unit">(${f.unit})</span></label>
        </div>
        ${rangeHint ? `<div class="target-optional-input-wrap">${rangeHint}<button type="button" class="target-clear-btn" data-clear-target="${f.key}" aria-label="Clear ${f.label} target" title="Clear">×</button></div>` : `<div class="target-optional-input-wrap">
          <input type="number" id="target-${f.key}"
                 value="${escAttr(valStr)}"
                 placeholder="—"
                 min="0" step="${f.step}" inputmode="decimal" />
          <button type="button" class="target-clear-btn${isSet ? '' : ' hidden'}" data-clear-target="${f.key}" aria-label="Clear ${f.label} target" title="Clear">×</button>
        </div>`}
      </div>
    `;
    }).join('');

    container.innerHTML = `${primaryHtml}
      <div class="target-optional-section">
        <div class="target-optional-heading">Optional Nutrient Targets</div>
        <div class="target-optional-grid">${optionalHtml}</div>
      </div>`;

    const syncTargetChange = (key) => {
      StateStorage.save();
      if (state.result) {
        UI.renderResults({ scroll: false });
      }
    };

    [...primaryFields, ...optionalFields].forEach(f => {
      const input = document.getElementById(`target-${f.key}`);
      const clearBtn = container.querySelector?.(`[data-clear-target="${f.key}"]`) || null;
      if (input) {
        input.addEventListener('input', function () {
          const rawStr = String(this.value ?? '').trim();
          if (rawStr === '') {
            state.targets[f.key] = null;
            this.classList?.remove?.('input-error');
            clearBtn?.classList?.add?.('hidden');
          } else {
            const val = parseFloat(rawStr);
            if (!Number.isFinite(val) || val < 0) {
              this.classList?.add?.('input-error');
              return;
            }
            this.classList?.remove?.('input-error');
            state.targets[f.key] = val;
            clearBtn?.classList?.remove?.('hidden');
          }
          syncTargetChange(f.key);
        });
      }
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          state.targets[f.key] = null;
          if (input) {
            input.value = '';
            input.classList?.remove?.('input-error');
          }
          clearBtn.classList?.add?.('hidden');
          syncTargetChange(f.key);
        });
      }
      if (f.allowModeToggle) {
        const modeSelect = document.getElementById(`target-mode-${f.key}`);
        if (modeSelect) {
          modeSelect.addEventListener('change', function () {
            state.targetModes[f.key] = resolveTargetMode(f.key, this.value);
            syncTargetChange(f.key);
          });
        }
      }
    });
  },

  // ── MEALS ──
  // ── INGREDIENTS ──
  getIngredientSortState,
  resetIngredientRecencyTracker,
  getSortedIngredientIndices,
  setIngredientSort,
  resetIngredientSort,
  applyIngredientSortOrder,
  _toggleSortPanel,
  renderIngredientSortControls,
  getIngredientFilterState,
  _toggleFilterPanel,
  setIngredientFilterTag,
  clearIngredientFilterFamily,
  clearAllIngredientFilters,
  syncSearchInputFromState,
  renderIngredientFilterControls,
  _renderIngredientSearchResults,
  filterIngredients,

  renderAppraisalKey,
  _renderAppraisalPillsHtml,
  _renderAppraisalDetailInnerHtml,
  _getIngredientAppraisalServings,
  _formatServingContextLabel,
  buildIngredientAppraisalInnerHtml,
  _bindAppraisalPillAndCloseEvents,
  bindAppraisalCardEvents,
  updateIngredientAppraisal,

  initIngredientAddTriggers() {
    ['add-ingredient-top-btn', 'add-ingredient-btn'].forEach(btnId => {
      const btn = document.getElementById(btnId);
      if (btn && typeof btn.addEventListener === 'function' && !btn.dataset?.bound) {
        if (btn.dataset) btn.dataset.bound = 'true';
        btn.addEventListener('click', () => {
          UI.addIngredient();
        });
      }
    });
  },

  _getTagDictionary,
  resetTagPickerState,
  _ensureTagPopoverEl,
  _closeTagInspector,
  _openTagInspector,
  _bindTagInspectEvents,
  _buildTagPickerDictRowsHtml,
  _buildTagCreateFormHtml,
  buildIngredientTagsRowHtml,
  _bindTagDictEvents,
  bindIngredientTagsRowEvents,
  updateIngredientTagsUI,

  renderIngredients() {
    UI.renderAppraisalKey();
    UI.renderIngredientSortControls();
    UI.renderIngredientFilterControls();
    UI.initIngredientAddTriggers();
    const container = document.getElementById('ingredient-list');
    if (!container) return;

    if (state.ingredients.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-title">No ingredients</div>
          <div class="empty-desc">Add an ingredient or import a JSON database.</div>
        </div>
      `;
      UI.filterIngredients();
      return;
    }

    state.ingredients.forEach(ing => {
      ensureIngredientId(ing, state.ingredients);
    });
    captureIngredientRecency(state.ingredients);

    const orderedIndices = UI.getSortedIngredientIndices();

    container.innerHTML = orderedIndices.map((i) => {
      const ing = state.ingredients[i];
      const mode = ing.quantityMode === 'discrete' ? 'discrete' : 'continuous';
      const avail = resolveAvailability(ing.availability);
      const availHint = avail === 'low'
        ? 'Limited supply'
        : avail === 'limited'
          ? 'Very little remaining'
          : avail === 'out'
            ? 'None available — will not be used'
            : 'Fully available';
      const pref = resolvePreference(ing.preference);
      const isVolumeUnit = normalizePhysicalUnit(ing.unit)?.dimension === 'volume';
      const hasInvalidDensity = typeof ing.density === 'number' && (!Number.isFinite(ing.density) || ing.density <= 0);
      const prefHint = pref === 'preferred'
        ? 'Favored when comparable'
        : pref === 'not_preferred'
          ? 'Avoided unless needed'
          : 'No preference bias';
      const dict = UI._getTagDictionary();
      const assignedTags = resolveIngredientTags(ing, dict);
      const titleTagsHtml = renderTagIconStripHtml(assignedTags, {
        maxVisible: MAX_VISIBLE_TITLE_TAGS,
        size: 16,
        context: 'title',
        ingIndex: i,
        ingId: ing.id
      });

      return `
      <div class="ingredient-card" data-i="${i}" data-id="${escAttr(ing.id)}" data-preference="${pref}">
        <div class="ing-row ing-name-row">
          <div class="ing-name-wrap">
            <div class="ing-name-title-cluster">
              <span class="ing-name-sizer" data-value="${escAttr(ing.name || 'Ingredient name')}">
                <input type="text" size="1" class="ing-name-input" aria-label="Ingredient name" value="${escAttr(ing.name)}" data-i="${i}" data-f="name" placeholder="Ingredient name" />
              </span>
              ${titleTagsHtml}
            </div>
            <div class="ing-id-meta ing-id-badge"><span class="ing-id-label">ID:</span> <span class="ing-id-value">${esc(ing.id)}</span></div>
          </div>
          <button type="button" class="del-btn" data-del="${i}" aria-label="Delete ingredient" title="Delete">×</button>
        </div>

        <div class="ing-grid ing-serving-grid">
          <div class="ing-field">
            <label for="ing-${i}-serv">Serving size</label>
            <input type="number" id="ing-${i}-serv" value="${ing.servingSize !== undefined && ing.servingSize !== null ? ing.servingSize : ''}" min="0" step="1"
                   data-i="${i}" data-f="servingSize" placeholder="100" inputmode="decimal" />
          </div>
          <div class="ing-field">
            <label for="ing-${i}-unit">Unit</label>
            <select id="ing-${i}-unit" class="unit-select" data-i="${i}" data-f="unit">
              <option value="g" ${ing.unit === 'g' ? 'selected' : ''}>g</option>
              <option value="mL" ${ing.unit === 'mL' ? 'selected' : ''}>mL</option>
              ${ing.unit && ing.unit !== 'g' && ing.unit !== 'mL' ? `<option value="${escAttr(ing.unit)}" selected>${esc(ing.unit)}</option>` : ''}
            </select>
          </div>
          <div class="ing-field ing-density-field${isVolumeUnit ? '' : ' hidden'}">
            <label for="ing-${i}-density">Density (g/mL)</label>
            <input type="number" id="ing-${i}-density" class="${hasInvalidDensity ? 'input-error' : ''}"
                   value="${ing.density !== undefined && ing.density !== null ? ing.density : ''}"
                   min="0" step="any" data-i="${i}" data-f="density"
                   placeholder="Required for CE (e.g. 1.03)" inputmode="decimal" />
          </div>
        </div>

        <div class="ing-macros-wrap">
          <div class="ing-macro-header">
            <span>Calories</span>
            <span>Protein</span>
            <span>Carbs</span>
            <span>Fat</span>
          </div>
          <div class="ing-macro-inputs">
            <input type="number" aria-label="Calories" value="${ing.calories !== undefined && ing.calories !== null ? ing.calories : ''}" min="0" step="1"
                   data-i="${i}" data-f="calories" placeholder="0" inputmode="decimal" />
            <input type="number" aria-label="Protein" value="${ing.protein !== undefined && ing.protein !== null ? ing.protein : ''}" min="0" step="0.1"
                   data-i="${i}" data-f="protein" placeholder="0" inputmode="decimal" />
            <input type="number" aria-label="Carbs" value="${ing.carbs !== undefined && ing.carbs !== null ? ing.carbs : ''}" min="0" step="0.1"
                   data-i="${i}" data-f="carbs" placeholder="0" inputmode="decimal" />
            <input type="number" aria-label="Fat" value="${ing.fat !== undefined && ing.fat !== null ? ing.fat : ''}" min="0" step="0.1"
                   data-i="${i}" data-f="fat" placeholder="0" inputmode="decimal" />
          </div>
          <div class="ing-micro-header">
            <span>Fiber (g)</span>
            <span>Sodium (mg)</span>
            <span>Potassium (mg)</span>
          </div>
          <div class="ing-micro-inputs">
            <input type="number" aria-label="Dietary Fiber (g)" class="${typeof ing.fiber === 'number' && ing.fiber < 0 ? 'input-error' : ''}" value="${ing.fiber !== undefined && ing.fiber !== null ? ing.fiber : ''}" min="0" step="any"
                   data-i="${i}" data-f="fiber" placeholder="—" inputmode="decimal" />
            <input type="number" aria-label="Sodium (mg)" class="${typeof ing.sodium === 'number' && ing.sodium < 0 ? 'input-error' : ''}" value="${ing.sodium !== undefined && ing.sodium !== null ? ing.sodium : ''}" min="0" step="any"
                   data-i="${i}" data-f="sodium" placeholder="—" inputmode="decimal" />
            <input type="number" aria-label="Potassium (mg)" class="${typeof ing.potassium === 'number' && ing.potassium < 0 ? 'input-error' : ''}" value="${ing.potassium !== undefined && ing.potassium !== null ? ing.potassium : ''}" min="0" step="any"
                   data-i="${i}" data-f="potassium" placeholder="—" inputmode="decimal" />
          </div>
        </div>

        <div class="ing-appraisal-wrap" data-i="${i}">
          ${UI.buildIngredientAppraisalInnerHtml(ing, i)}
        </div>

        <div class="ing-grid ing-bounds-grid">
          <div class="ing-field">
            <label for="ing-${i}-min">Min servings</label>
            <input type="number" id="ing-${i}-min" value="${ing.minServings !== undefined && ing.minServings !== null ? ing.minServings : ''}" min="0" step="0.5"
                   data-i="${i}" data-f="minServings" placeholder="0" inputmode="decimal" />
          </div>
          <div class="ing-field">
            <label for="ing-${i}-max">Max servings</label>
            <input type="number" id="ing-${i}-max" value="${ing.maxServings !== undefined && ing.maxServings !== null ? ing.maxServings : ''}" min="0.1" step="0.5"
                   data-i="${i}" data-f="maxServings" placeholder="5" inputmode="decimal" />
          </div>
        </div>

        <div class="ing-mode-row">
          <div class="ing-mode-header">
            <label>Quantity Mode</label>
            <span class="ing-mode-hint">${mode === 'discrete' ? 'Whole servings only' : 'Fractional servings allowed'}</span>
          </div>
          <div class="segmented-control" role="radiogroup" aria-label="Quantity Mode">
            <button type="button" class="segmented-btn ${mode === 'discrete' ? 'active' : ''}"
                    data-i="${i}" data-mode="discrete" role="radio" aria-checked="${mode === 'discrete'}">
              Discrete
            </button>
            <button type="button" class="segmented-btn ${mode !== 'discrete' ? 'active' : ''}"
                    data-i="${i}" data-mode="continuous" role="radio" aria-checked="${mode !== 'discrete'}">
              Continuous
            </button>
          </div>
        </div>

        <div class="ing-mode-row">
          <div class="ing-mode-header">
            <label>Availability</label>
            <span class="ing-mode-hint">${availHint}</span>
          </div>
          <div class="segmented-control segmented-control-avail" role="radiogroup" aria-label="Availability">
            <button type="button" class="segmented-btn ${avail === 'normal' ? 'active' : ''}"
                    data-i="${i}" data-availability="normal" role="radio" aria-checked="${avail === 'normal'}">
              Normal
            </button>
            <button type="button" class="segmented-btn ${avail === 'low' ? 'active' : ''}"
                    data-i="${i}" data-availability="low" role="radio" aria-checked="${avail === 'low'}">
              Low
            </button>
            <button type="button" class="segmented-btn ${avail === 'limited' ? 'active' : ''}"
                    data-i="${i}" data-availability="limited" role="radio" aria-checked="${avail === 'limited'}">
              Limited
            </button>
            <button type="button" class="segmented-btn ${avail === 'out' ? 'active' : ''}"
                    data-i="${i}" data-availability="out" role="radio" aria-checked="${avail === 'out'}">
              Out
            </button>
          </div>
        </div>

        <div class="ing-mode-row">
          <div class="ing-mode-header">
            <label>Preference</label>
            <span class="ing-mode-hint">${prefHint}</span>
          </div>
          <div class="segmented-control segmented-control-pref" role="radiogroup" aria-label="Preference">
            <button type="button" class="segmented-btn ${pref === 'preferred' ? 'active' : ''}"
                    data-i="${i}" data-preference="preferred" role="radio" aria-checked="${pref === 'preferred'}">
              Preferred
            </button>
            <button type="button" class="segmented-btn ${pref === 'neutral' ? 'active' : ''}"
                    data-i="${i}" data-preference="neutral" role="radio" aria-checked="${pref === 'neutral'}">
              Neutral
            </button>
            <button type="button" class="segmented-btn ${pref === 'not_preferred' ? 'active' : ''}"
                    data-i="${i}" data-preference="not_preferred" role="radio" aria-checked="${pref === 'not_preferred'}">
              Not Preferred
            </button>
          </div>
        </div>

        <div class="ing-tags-row" data-i="${i}">
          ${UI.buildIngredientTagsRowHtml(ing, i)}
        </div>
      </div>
    `;
    }).join('');

    container.querySelectorAll('input, select').forEach(input => {
      const eventName = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(eventName, function () {
        const field = this.dataset.f;
        if (!field) return;
        const idx = parseInt(this.dataset.i, 10);
        if (field === 'name' || field === 'unit') {
          state.ingredients[idx][field] = this.value;
          if (field === 'name') {
            if (this.parentElement?.classList?.contains?.('ing-name-sizer')) {
              this.parentElement.dataset.value = this.value || this.placeholder || '';
            }
            UI.filterIngredients();
          } else {
            if (field === 'unit') {
              const card = this.closest?.('.ingredient-card');
              const densityWrap = card?.querySelector?.('.ing-density-field');
              if (densityWrap?.classList) {
                const isVol = normalizePhysicalUnit(this.value)?.dimension === 'volume';
                densityWrap.classList.toggle('hidden', !isVol);
              }
            }
            UI.updateIngredientAppraisal(idx);
            if (field === 'unit') {
              UI.updateMeasuredFoodPreview();
              UI.updateMaxConsumptionPreview();
              refreshSortIfFieldAffected('unit');
            }
          }
        } else {
          const val = this.value.trim();
          if (val === '') {
            state.ingredients[idx][field] = '';
            this.classList?.remove('input-error');
          } else {
            const parsed = Number(val);
            const isPositiveField = field === 'servingSize' || field === 'maxServings' || field === 'density';
            const isInvalid = !Number.isFinite(parsed) || (isPositiveField ? parsed <= 0 : parsed < 0);
            this.classList?.toggle('input-error', isInvalid);
            state.ingredients[idx][field] = Number.isFinite(parsed) ? parsed : val;
          }
          if (['servingSize', 'density', 'calories', 'protein', 'carbs', 'fiber', 'fat', 'sodium', 'potassium'].includes(field)) {
            UI.updateIngredientAppraisal(idx);
          }
          if (['servingSize', 'fiber', 'sodium', 'potassium'].includes(field) && val !== '' && Number.isFinite(Number(val)) && Number(val) >= 0) {
            Optimization.recalculateHistoricalNutrients();
          }
          UI.updateMeasuredFoodPreview();
          UI.updateMaxConsumptionPreview();
        }
        StateStorage.save();
      });
    });

    if (typeof container.addEventListener === 'function' && !container.dataset?.sortChangeBound) {
      if (container.dataset) container.dataset.sortChangeBound = 'true';
      container.addEventListener('change', (e) => {
        const target = e?.target;
        if (!target) return;
        const field = target.dataset?.f;
        if (field && refreshSortIfFieldAffected(field)) {
          return;
        }
        if (target.classList?.contains('appraisal-servings-input')) {
          refreshSortIfFieldAffected('servings');
        }
      });
    }

    container.querySelectorAll('.ing-appraisal-wrap').forEach(wrap => {
      const idx = parseInt(wrap.dataset.i, 10);
      UI.bindAppraisalCardEvents(wrap, idx);
    });

    container.querySelectorAll('.ing-tags-row').forEach(rowEl => {
      const idx = parseInt(rowEl.dataset.i, 10);
      UI.bindIngredientTagsRowEvents(rowEl, idx);
    });

    UI._bindTagInspectEvents(container);

    container.querySelectorAll('.segmented-btn[data-mode]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const mode = this.dataset.mode;
        state.ingredients[idx].quantityMode = mode;
        StateStorage.save();
        UI.renderIngredients();
        UI.updateMeasuredFoodPreview();
        UI.updateMaxConsumptionPreview();
      });
    });

    container.querySelectorAll('.segmented-btn[data-availability]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const avail = this.dataset.availability;
        state.ingredients[idx].availability = avail;
        StateStorage.save();
        UI.renderIngredients();
        UI.updateMaxConsumptionPreview();
      });
    });

    container.querySelectorAll('.segmented-btn[data-preference]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const prefVal = resolvePreference(this.dataset.preference);
        state.ingredients[idx].preference = prefVal;
        StateStorage.save();
        UI.renderIngredients();
      });
    });

    UI.filterIngredients();

    container.querySelectorAll('.del-btn').forEach(btn => {
      btn.addEventListener('click', function () {
        const delIdx = parseInt(this.dataset.del, 10);
        const removed = state.ingredients.splice(delIdx, 1)[0];
        if (removed) {
          clearIngredientAppraisalState(removed.id);
          const matchKey = (key) => Boolean(removed.id && key.endsWith(`_${removed.id}`));

          if (state.eatenItems) {
            Object.keys(state.eatenItems).forEach(key => {
              if (matchKey(key)) delete state.eatenItems[key];
            });
          }
          if (state.actuals) {
            Object.keys(state.actuals).forEach(key => {
              if (matchKey(key)) delete state.actuals[key];
            });
          }
          deleteConsolidatedDraft(removed.id);
        }
        if (state.result) {
          state.result = null;
          UI.hideResults();
        }
        StateStorage.save();
        UI.renderIngredients();
      });
    });

    UI.filterIngredients();
  },

  addIngredient() {
    const searchInput = document.getElementById('ingredient-search-input');
    if (searchInput && searchInput.value) {
      searchInput.value = '';
    }
    if (state.ingredientFilters) {
      state.ingredientFilters = { query: '', selectedTagIds: [] };
    }
    const newIng = {
      id: generateIngredientId(state.ingredients),
      name: '',
      servingSize: '',
      unit: 'g',
      calories: '',
      protein: '',
      carbs: '',
      fiber: '',
      fat: '',
      sodium: '',
      potassium: '',
      minServings: '',
      maxServings: '',
      quantityMode: 'continuous',
      availability: 'normal',
      preference: 'neutral',
      tagIds: []
    };
    state.ingredients.push(newIng);
    captureIngredientRecency(state.ingredients);
    const newIdx = state.ingredients.length - 1;
    StateStorage.save();
    UI.renderIngredients();
    const listEl = document.getElementById('ingredient-list');
    const cards = listEl?.querySelectorAll('.ingredient-card');
    if (cards && cards.length > 0) {
      const targetCard = Array.from(cards).find(
        c => (c.dataset?.id && c.dataset.id === newIng.id) || c.dataset?.i === String(newIdx)
      ) || cards[cards.length - 1];
      const nameInput = targetCard.querySelector('.ing-name-input');
      if (nameInput) {
        nameInput.focus();
        nameInput.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  },

  // ── WEIGHTS & LIMITS ──
  renderWeights() {
    const fields = [
      { key: 'calories', label: 'Calories Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.calories },
      { key: 'protein', label: 'Protein Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.protein },
      { key: 'carbs', label: 'Carbs Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.carbs },
      { key: 'fat', label: 'Fat Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.fat },
      { key: 'preference', label: 'Preference Weight', group: 'weights', step: '0.05', min: 0, val: (typeof state.weights?.preference === 'number' && Number.isFinite(state.weights.preference) && state.weights.preference >= 0) ? state.weights.preference : DEFAULT_PREFERENCE_WEIGHT },
      { key: 'minIngredients', label: 'Min Items', group: 'mealConstraints', step: '1', min: 0, val: state.mealConstraints?.minIngredients ?? 1 },
      { key: 'maxIngredients', label: 'Max Items', group: 'mealConstraints', step: '1', min: 1, val: state.mealConstraints?.maxIngredients ?? 4 }
    ];
    const container = document.getElementById('weight-fields');
    if (!container) return;

    container.innerHTML = fields.map(f => `
      <div class="weight-field">
        <label for="setting-${f.key}">${f.label}</label>
        <input type="number" id="setting-${f.key}"
               value="${f.val}"
               data-group="${f.group}"
               data-key="${f.key}"
               min="${f.min}" step="${f.step}" inputmode="decimal" />
      </div>
    `).join('');

    fields.forEach(f => {
      const input = document.getElementById(`setting-${f.key}`);
      if (input) {
        input.addEventListener('input', function () {
          const val = parseFloat(this.value);
          const num = isNaN(val) ? 0 : Math.max(0, val);
          if (this.dataset.group === 'weights') {
            state.weights[this.dataset.key] = num;
          } else if (this.dataset.group === 'mealConstraints') {
            if (!state.mealConstraints) state.mealConstraints = {};
            state.mealConstraints[this.dataset.key] = num;
          }
          StateStorage.save();
        });
      }
    });

    const microContainer = document.getElementById('micro-opt-controls');
    if (microContainer) {
      const mo = state.micronutrientOptimization || DEFAULT_MICRONUTRIENT_OPTIMIZATION;
      const moEnabled = mo.enabled === true;
      const moWeight = (typeof mo.weight === 'number' && Number.isFinite(mo.weight) && mo.weight >= 0)
        ? mo.weight
        : DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight;
      microContainer.innerHTML = `
        <div class="micro-opt-controls">
          <label class="max-consumption-bounds-toggle" for="setting-micro-opt-enabled">
            <input type="checkbox" id="setting-micro-opt-enabled" ${moEnabled ? 'checked' : ''} />
            <span>Optimize Micronutrients (soft)</span>
          </label>
          <div class="weight-field">
            <label for="setting-micro-opt-weight">Micronutrient Weight</label>
            <input type="number" id="setting-micro-opt-weight"
                   value="${moWeight}"
                   min="0" step="0.1" inputmode="decimal" />
          </div>
        </div>
      `;
      const toggleEl = document.getElementById('setting-micro-opt-enabled');
      const weightEl = document.getElementById('setting-micro-opt-weight');
      if (toggleEl) {
        toggleEl.addEventListener('change', function () {
          if (!state.micronutrientOptimization || typeof state.micronutrientOptimization !== 'object') {
            state.micronutrientOptimization = { ...DEFAULT_MICRONUTRIENT_OPTIMIZATION };
          }
          state.micronutrientOptimization.enabled = Boolean(this.checked);
          StateStorage.save();
        });
      }
      if (weightEl) {
        weightEl.addEventListener('input', function () {
          const val = parseFloat(this.value);
          const num = isNaN(val) ? 0 : Math.max(0, val);
          if (!state.micronutrientOptimization || typeof state.micronutrientOptimization !== 'object') {
            state.micronutrientOptimization = { ...DEFAULT_MICRONUTRIENT_OPTIMIZATION };
          }
          state.micronutrientOptimization.weight = num;
          StateStorage.save();
        });
      }
    }
  },

  renderCustomFoods,
  openCustomFoodForm,
  closeCustomFoodForm,
  updateMeasuredFoodPreview,
  renderMeasuredFoodSection,

  markSolutionStale() {
    if (state.result) {
      UI.renderResults({ scroll: false });
    }
  },

  // ── ACTUAL PORTION MODAL ──
  currentModalContext: null,

  initActualModal() {
    const backdrop = document.getElementById('actual-modal-backdrop');
    if (!backdrop || backdrop.dataset.initialized === 'true') return;
    backdrop.dataset.initialized = 'true';

    const closeBtn = document.getElementById('modal-close-btn');
    const cancelBtn = document.getElementById('modal-cancel-btn');
    const applyBtn = document.getElementById('modal-apply-btn');
    const clearBtn = document.getElementById('modal-clear-btn');
    const input = document.getElementById('actual-qty-input');

    const closeModal = () => {
      backdrop.classList.add('hidden');
      UI.currentModalContext = null;
    };

    closeBtn?.addEventListener('click', closeModal);
    cancelBtn?.addEventListener('click', closeModal);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !backdrop.classList.contains('hidden')) {
        closeModal();
      }
    });

    const submitApply = () => {
      if (!UI.currentModalContext) return;
      const valStr = input.value.trim();
      const val = parseFloat(valStr);
      if (isNaN(val) || val < 0) {
        input.focus();
        return;
      }

      const { mealId, ingId, plannedQuantity, quantityMode, servingSize } = UI.currentModalContext;
      const submitPhysical = (quantityMode === QUANTITY_MODES.DISCRETE && servingSize > 0)
        ? val * servingSize
        : val;
      const outcome = Optimization.recordActual(mealId, ingId, submitPhysical, plannedQuantity);
      if (outcome.errors && outcome.errors.length > 0) {
        UI.showErrors(outcome.errors);
      } else {
        UI.clearErrors();
      }
      StateStorage.save();
      UI.renderResults({ scroll: false });
      UI.renderStatsForNerds();
      closeModal();
    };

    applyBtn?.addEventListener('click', submitApply);

    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitApply();
      }
    });

    clearBtn?.addEventListener('click', () => {
      if (!UI.currentModalContext) return;
      const { mealId, ingId } = UI.currentModalContext;
      const outcome = Optimization.clearActual(mealId, ingId);
      if (outcome.errors && outcome.errors.length > 0) {
        UI.showErrors(outcome.errors);
      } else {
        UI.clearErrors();
      }
      StateStorage.save();
      UI.renderResults({ scroll: false });
      UI.renderStatsForNerds();
      closeModal();
    });
  },

  openActualModal(context) {
    UI.initActualModal();
    UI.currentModalContext = context;
    const backdrop = document.getElementById('actual-modal-backdrop');
    if (!backdrop) return;

    const mealTag = document.getElementById('modal-meal-name');
    if (mealTag) mealTag.textContent = context.mealName || 'MEAL';

    const ingTitle = document.getElementById('modal-ingredient-title');
    if (ingTitle) ingTitle.textContent = context.ingName || 'INGREDIENT';

    const mode = context.quantityMode || resolveFoodQuantityMode(context, state.ingredients);
    const servingSize = Number(context.servingSize) || resolveServingSize(context, state.ingredients);
    const isDiscreteModal = mode === QUANTITY_MODES.DISCRETE && servingSize > 0;

    const plannedDisp = document.getElementById('modal-planned-display');
    if (plannedDisp) {
      plannedDisp.textContent = isDiscreteModal
        ? formatServingLabel(context.plannedQuantity / servingSize, 2)
        : `${Math.round(context.plannedQuantity)} ${context.unit}`;
    }

    const unitDisp = document.getElementById('modal-unit-display');
    if (unitDisp) {
      if (isDiscreteModal) {
        const refServ = (context.isActual ? context.actualQuantity : context.plannedQuantity) / servingSize;
        unitDisp.textContent = Math.abs(refServ - 1) < 1e-6 ? 'serving' : 'servings';
      } else {
        unitDisp.textContent = context.unit;
      }
    }

    const input = document.getElementById('actual-qty-input');
    if (input) {
      const defaultVal = context.isActual ? context.actualQuantity : context.plannedQuantity;
      if (isDiscreteModal) {
        input.value = typeof defaultVal === 'number' && !isNaN(defaultVal)
          ? formatServingNumber(defaultVal / servingSize, 2)
          : '';
      } else {
        input.value = typeof defaultVal === 'number' && !isNaN(defaultVal) ? Math.round(defaultVal * 10) / 10 : '';
      }
    }

    const clearBtn = document.getElementById('modal-clear-btn');
    if (clearBtn) {
      if (context.isActual) {
        clearBtn.classList.remove('hidden');
      } else {
        clearBtn.classList.add('hidden');
      }
    }

    backdrop.classList.remove('hidden');
    window.setTimeout(() => {
      input?.focus();
      input?.select();
    }, 50);
  },

  renderResults,
  renderConsumptionCard,
  _formatConsumptionVal,
  updateConsumptionDisplay,

  generateSolverDebugLog(state) {
    const r = state.result;
    if (!r) return 'No solver result available.';

    const fp = generateStateFingerprint(state);
    const lines = [];

    lines.push(`State Fingerprint: ${fp}`);
    lines.push(`Solve Feasible: ${r.feasible !== false}, Approximate: ${Boolean(r.approximate)}`);
    if (typeof r.objective === 'number') {
      lines.push(`Objective Value (J): ${r.objective.toFixed(6)}`);
    }

    // Model Dimensions
    const activeIngs = (state.ingredients || []).filter(i => resolveAvailability(i.availability) !== 'out');
    const lockedCount = Object.keys(state.actuals || {}).length;
    const eatenCount = Object.keys(state.eatenItems || {}).length;
    lines.push(`Model Dimensions: ${state.meals?.length || 0} meals, ${activeIngs.length} active ingredients (${(state.ingredients || []).length} total)`);
    lines.push(`Active Locks: ${lockedCount} actual portions locked, ${eatenCount} items marked eaten`);
    lines.push(`Meal Constraints: [${state.mealConstraints?.minIngredients ?? 1}, ${state.mealConstraints?.maxIngredients ?? 4}] ingredients per meal`);

    // Target Deviations (all 7 nutrients)
    const dispTotals = r.combinedTotals || r.totals;
    if (dispTotals) {
      lines.push(`---`);
      lines.push(`Target Deviations:`);
      const allEvals = evaluateAllNutrientTargets(dispTotals, state.targets, { targetModes: state.targetModes });
      ALL_NUTRIENTS.forEach(m => {
        const ev = allEvals[m];
        const fmt = formatNutrientEvaluation(ev);
        if (!ev.configured) {
          lines.push(`  ${m.toUpperCase()}: ${fmt.actualText} (unconfigured)`);
          return;
        }
        if (ev.state === 'unevaluable') {
          lines.push(`  ${m.toUpperCase()}: ${fmt.actualText} / ${fmt.targetText} (${fmt.statusText})`);
          return;
        }
        lines.push(`  ${m.toUpperCase()}: ${fmt.actualText} / ${fmt.targetText} [${fmt.statusText}] (Δ: ${fmt.deviationText})`);
      });
    }

    // Meal Allocation Breakdown
    if (r.mealResults && r.mealResults.length > 0) {
      lines.push(`---`);
      lines.push(`Meal Allocations:`);
      r.mealResults.forEach((m, idx) => {
        const resolved = resolveMealTotals(m, state.customFoods, state.meals);
        const optNames = (m.items || []).map(it => {
          const desc = describeFoodQuantity(it, { knownIngredients: state.ingredients });
          return `${it.name} (${desc.text})`;
        });
        const cfNames = resolved.assignedCustom.map(cf => {
          const desc = describeFoodQuantity(cf, { knownIngredients: state.ingredients, physicalFormatter: formatQuantity });
          return `Custom: ${cf.name} (${desc.text})`;
        });
        const allNames = [...optNames, ...cfNames].join(', ');
        const mealCal = typeof resolved.combinedTotals.calories === 'number'
          ? `${resolved.combinedTotals.caloriesUnknown ? '≥' : ''}${Math.round(resolved.combinedTotals.calories)}`
          : '—';
        const mealTgt = Math.round(resolved.targetCalories ?? m.targetCalories ?? 0);
        lines.push(`  #${idx + 1} ${m.name} (${m.pct}%): ${mealCal}/${mealTgt} kcal [${allNames || 'None'}]`);
      });
    }

    // Weights & Penalties
    lines.push(`---`);
    lines.push(`Optimization Weights & Penalties:`);
    lines.push(`  Weights: Calories=${state.weights?.calories ?? 1}, Protein=${state.weights?.protein ?? 1}, Carbs=${state.weights?.carbs ?? 0.5}, Fat=${state.weights?.fat ?? 0.5}, Preference=${state.weights?.preference ?? DEFAULT_PREFERENCE_WEIGHT}`);
    lines.push(`  Penalties: Simplicity=${state.penalties?.simplicity ?? 0.0005}, Quantity=${state.penalties?.quantity ?? 0.00001}, BoundaryExcess=${state.penalties?.boundaryExcess ?? 0.002}`);

    return lines.join('\n');
  },


  renderWeightTab,
  // ── Snapshot feedback helpers ──


  /**
   * Shows a transient inline hint beneath a button.
   * type: 'error' | 'warn'
   */
  _showSnapshotHint(anchorBtn, message, type = 'warn') {
    // Remove existing hint
    const existing = anchorBtn.parentElement?.querySelector('.snapshot-inline-hint');
    if (existing) existing.remove();

    const hint = document.createElement('div');
    hint.className = `snapshot-inline-hint snapshot-inline-hint--${type}`;
    hint.textContent = message;
    anchorBtn.insertAdjacentElement('afterend', hint);

    setTimeout(() => hint.remove(), 3000);
  },

  hideResults() {
    const section = document.getElementById('results-section');
    if (section) section.classList.remove('visible');
    const uneatenAllBtn = document.getElementById('uneaten-all-btn');
    if (uneatenAllBtn) uneatenAllBtn.disabled = true;
    const cardsEl = document.getElementById('meal-result-cards');
    if (cardsEl) cardsEl.innerHTML = '';
    const unassignedEl = document.getElementById('unassigned-custom-cards');
    if (unassignedEl) unassignedEl.innerHTML = '';
    const dailySummaryEl = document.getElementById('daily-summary');
    if (dailySummaryEl) dailySummaryEl.innerHTML = '';
    const approxNotice = document.getElementById('approx-notice');
    if (approxNotice) approxNotice.classList.add('hidden');
    const solveStatusLine = document.getElementById('solve-status-line');
    if (solveStatusLine) {
      solveStatusLine.classList.add('hidden');
      solveStatusLine.textContent = '';
    }
    const microDataNotice = document.getElementById('micro-data-notice');
    if (microDataNotice) {
      microDataNotice.classList.add('hidden');
      microDataNotice.textContent = '';
    }
    const infeasibleNotice = document.getElementById('custom-food-infeasible-notice');
    if (infeasibleNotice) {
      infeasibleNotice.classList.add('hidden');
      infeasibleNotice.innerHTML = '';
    }
    const debugContainer = document.getElementById('solver-debug-container');
    if (debugContainer) debugContainer.innerHTML = '';
    const consumptionContainer = document.getElementById('consumption-container');
    if (consumptionContainer) {
      consumptionContainer.classList.add('hidden');
      consumptionContainer.innerHTML = '';
    }
    UI.renderStatsForNerds();
  },

  showErrors(errors) {
    const container = document.getElementById('error-list');
    if (!container) return;
    container.innerHTML = errors.map(e => `<li>${esc(e)}</li>`).join('');
    const errorSection = document.getElementById('error-section');
    if (errorSection) {
      errorSection.classList.remove('hidden');
      errorSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  },

  clearErrors() {
    const container = document.getElementById('error-list');
    if (container) container.innerHTML = '';
    const errorSection = document.getElementById('error-section');
    if (errorSection) errorSection.classList.add('hidden');
  },

  recommendationCache: null,
  recommendationDebugLog: null,
  _analysisRunning: false,

  runRecommendationAnalysis,
  renderRecommendationsTab,
  _bindRecommendListeners,

  syncMaxConsumptionDefaultThreshold,
  updateMaxConsumptionPreview,
  renderMaxConsumptionSection,

  // ── COLLAPSIBLE SECTIONS ──

  /**
   * Major section identifiers that support independent expand/collapse.
   * Maps to the major sections/badges in the Solver tab.
   */
  COLLAPSIBLE_SECTION_IDS: [
    'targets-section',
    'weights-section',
    'custom-foods-section',
    'measured-food-section',
    'max-consumption-section',
    'results-section',
    'consumption-container',
    'stats-for-nerds-section'
  ],

  /**
   * Read the persisted collapse state for a section (true = collapsed, false = expanded).
   * Sensible default for first-time use: false (meal-planning sections expanded),
   * except 'stats-for-nerds-section' which is collapsed by default (true).
   * Checks the independent per-section localStorage key first, then falls back to aggregate key.
   */
  getCollapseState(sectionId) {
    try {
      const val = localStorage.getItem(`${COLLAPSE_KEY_PREFIX}${sectionId}`);
      if (val !== null) {
        return val === 'true' || val === '1' || val === 'collapsed';
      }
      const raw = localStorage.getItem(COLLAPSE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && sectionId in parsed) {
          return Boolean(parsed[sectionId]);
        }
      }
    } catch { /* storage unavailable */ }
    return sectionId === 'stats-for-nerds-section';
  },

  /**
   * Set collapse state for a section and persist across reloads and sessions.
   * Persists to both the section's independent key and the aggregate key.
   */
  setCollapseState(sectionId, isCollapsed) {
    try {
      localStorage.setItem(`${COLLAPSE_KEY_PREFIX}${sectionId}`, isCollapsed ? 'true' : 'false');
      let agg = {};
      try {
        const raw = localStorage.getItem(COLLAPSE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') agg = parsed;
        }
      } catch { }
      if (isCollapsed) {
        agg[sectionId] = true;
      } else {
        delete agg[sectionId];
      }
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(agg));
    } catch { /* quota exceeded or private mode */ }
  },

  /**
   * Toggle a section's collapse state, update DOM attributes and persist.
   * Returns the new collapsed boolean.
   */
  toggleSectionCollapse(sectionId) {
    if (sectionId === 'consumption-container') {
      const card = document.querySelector('#consumption-container .consumption-card');
      const header = document.querySelector('#consumption-container .consumption-header-row');
      if (!card) return false;
      const isCollapsed = card.classList.toggle('collapsed');
      if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      UI.setCollapseState(sectionId, isCollapsed);
      return isCollapsed;
    }

    const section = document.getElementById(sectionId);
    if (!section) return false;
    const isCollapsed = section.classList.toggle('collapsed');
    const header = section.querySelector('.section-header');
    if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    UI.setCollapseState(sectionId, isCollapsed);
    return isCollapsed;
  },

  /**
   * Initialize collapsible behavior on all major sections.
   * Adds 'collapsible' class, keyboard navigation, and restores persisted collapse states.
   * Safe to call multiple times (idempotent).
   */
  initCollapsibleSections() {
    UI.COLLAPSIBLE_SECTION_IDS.forEach(sectionId => {
      if (sectionId === 'consumption-container') return;

      const section = document.getElementById(sectionId);
      if (!section) return;

      const header = section.querySelector('.section-header');
      if (!header) return;

      // Ensure content is wrapped in smooth accordion container if not already
      let content = section.querySelector(':scope > .section-content');
      if (!content) {
        content = document.createElement('div');
        content.className = 'section-content';
        const inner = document.createElement('div');
        inner.className = 'section-content-inner';
        const toMove = Array.from(section.children).filter(el => el !== header && el !== content);
        toMove.forEach(el => inner.appendChild(el));
        content.appendChild(inner);
        section.appendChild(content);
      }

      if (header.dataset.collapseInit === '1') return;
      header.dataset.collapseInit = '1';

      header.classList.add('collapsible');
      header.setAttribute('role', 'button');
      header.setAttribute('tabindex', '0');

      header.addEventListener('click', (e) => {
        // Don't toggle when clicking interactive controls (buttons, links, inputs)
        if (e.target.closest('button, input, select, a')) return;
        UI.toggleSectionCollapse(sectionId);
      });

      header.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target.closest('button, input, select, a')) return;
          e.preventDefault();
          UI.toggleSectionCollapse(sectionId);
        }
      });
    });

    // Restore persisted states
    UI.restoreCollapseStates();
  },

  /**
   * Restore collapse states from localStorage for all collapsible sections.
   * Called on boot and after dynamic updates.
   */
  restoreCollapseStates() {
    UI.COLLAPSIBLE_SECTION_IDS.forEach(sectionId => {
      const isCollapsed = UI.getCollapseState(sectionId);
      if (sectionId === 'consumption-container') {
        const card = document.querySelector('#consumption-container .consumption-card');
        const header = document.querySelector('#consumption-container .consumption-header-row');
        if (card) card.classList.toggle('collapsed', isCollapsed);
        if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      } else {
        const section = document.getElementById(sectionId);
        if (!section) return;
        const header = section.querySelector('.section-header');
        section.classList.toggle('collapsed', isCollapsed);
        if (header) header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      }
    });
  },

  renderStatsForNerds
};
