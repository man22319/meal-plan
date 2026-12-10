import { resolveAvailability, state, generateIngredientId, generateStateFingerprint, ensureIngredientId, findIngredientById, COLLAPSE_KEY, COLLAPSE_KEY_PREFIX, DEFAULT_MAX_TOTAL_ERROR } from '../core/state.js';
import { Persistence } from '../io/persistence.js';
import { Optimization } from '../core/solver.js';
import { checkNutritionalSafety } from '../core/safetyChecker.js';
import { bindPressAndHold } from './pressHold.js';
import { getRecommendationsAsync, applyRecommendation } from '../recommendation/recommendation.js';
import {
  getLocalDateString,
  calculateCurrentWeight,
  calculateMovingAverage,
  calculateWeightTrend,
  getWeightObservations,
  calculateIntakeStats,
  getCombinedHistoryRows
} from '../core/stats.js';
import {
  createIntakeSnapshot,
  recordIntakeSnapshot
} from '../core/history.js';
import {
  addCustomFood,
  updateCustomFood,
  removeCustomFood,
  createCustomFoodFromIngredient,
  aggregateCustomFoods,
  detectInfeasibleDimensions,
  resolveMeal,
  getUnassignedCustomFoods,
  summarizeCustomFoodTotals,
  combineNutrientTotals,
  resolveMealTotals,
  UNIT_OPTIONS,
  validateCustomFood
} from '../core/customFoods.js';
import {
  aggregateIngredients,
  calculateConsumption
} from '../core/consumption.js';
import { formatPercent, formatDeltaJ } from '../core/formatters.js';
import { APPRAISAL_METRICS, appraiseIngredient } from '../core/appraiser.js';
import {
  ADDITIONAL_NUTRIENTS,
  parseOptionalNutrient,
  scaleNutrientByQuantity,
  aggregateNutrientFields,
  formatCleanNutrient
} from '../core/nutrients.js';



const EPSILON = 0.001;
let activeNutritionWindowDays = 7;
const selectedAppraisalByIngId = {};
const appraisalServingsByIngId = {};

export function esc(str) {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const d = document.createElement('div');
    d.textContent = String(str);
    return d.innerHTML;
  }
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const UI = {
  getActiveNutritionWindowDays() {
    return activeNutritionWindowDays;
  },

  // ── TARGETS ──
  renderTargets() {
    const container = document.getElementById('target-fields');
    if (!container) return;
    const fields = [
      { key: 'calories', label: 'Calories', unit: 'kcal' },
      { key: 'protein', label: 'Protein', unit: 'g' },
      { key: 'carbs', label: 'Carbs', unit: 'g' },
      { key: 'fat', label: 'Fat', unit: 'g' }
    ];

    container.innerHTML = fields.map(f => `
      <div class="target-field">
        <label for="target-${f.key}">${f.label} <span class="target-unit">(${f.unit})</span></label>
        <input type="number" id="target-${f.key}"
               value="${state.targets[f.key]}"
               min="0" step="1" inputmode="numeric" />
      </div>
    `).join('');

    fields.forEach(f => {
      const input = document.getElementById(`target-${f.key}`);
      if (input) {
        input.addEventListener('input', function () {
          const val = parseFloat(this.value);
          state.targets[f.key] = isNaN(val) ? 0 : val;
          if (f.key === 'calories') {
            UI.updateMealKcals();
          }
          Persistence.save();
        });
      }
    });
  },

  // ── MEALS ──
  renderMeals() {
    const countDisplay = document.getElementById('meal-count-display');
    if (countDisplay) {
      countDisplay.textContent = state.meals.length;
    }
    const decBtn = document.getElementById('meal-count-dec');
    const incBtn = document.getElementById('meal-count-inc');
    if (decBtn) decBtn.disabled = state.meals.length <= 1;
    if (incBtn) incBtn.disabled = state.meals.length >= 6;

    UI.renderMealRows();
  },

  renderMealRows() {
    const container = document.getElementById('meal-rows');
    if (!container) return;

    const dailyCal = state.targets.calories || 0;

    container.innerHTML = state.meals.map((m, i) => {
      const mealKcal = Math.round(dailyCal * ((m.pct || 0) / 100));
      return `
        <div class="meal-row" data-idx="${i}">
          <input type="text" class="meal-name-input" value="${escAttr(m.name)}" data-idx="${i}" data-f="name"
                 placeholder="Meal name" />
          <div class="meal-pct-wrap">
            <input type="number" class="meal-pct-input" value="${m.pct}" min="0" max="100" step="1"
                   data-idx="${i}" data-f="pct" inputmode="numeric" aria-label="Meal percentage" />
            <span class="pct-suffix">%</span>
          </div>
          <div class="meal-kcal-val" data-idx="${i}">${mealKcal} kcal</div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('input').forEach(input => {
      input.addEventListener('input', function () {
        const idx = parseInt(this.dataset.idx, 10);
        if (this.dataset.f === 'name') {
          state.meals[idx].name = this.value;
        } else {
          const val = parseFloat(this.value);
          state.meals[idx].pct = isNaN(val) ? 0 : val;
          UI.updateMealKcals();
          UI.updateMealTotal();
        }
        Persistence.save();
      });
    });

    UI.updateMealTotal();
  },

  updateMealKcals() {
    const dailyCal = state.targets.calories || 0;
    state.meals.forEach((m, i) => {
      const el = document.querySelector(`.meal-kcal-val[data-idx="${i}"]`);
      if (el) {
        const kcal = Math.round(dailyCal * ((m.pct || 0) / 100));
        el.textContent = `${kcal} kcal`;
      }
    });
  },

  updateMealTotal() {
    const total = state.meals.reduce((sum, m) => sum + (m.pct || 0), 0);
    const isValid = Math.abs(total - 100) < EPSILON;
    const el = document.getElementById('meal-total-value');
    if (el) {
      el.textContent = formatPercent(total, 1, false);
      el.className = 'meal-total-value ' + (isValid ? 'valid' : 'invalid');
    }

    const solveBtn = document.getElementById('solve-btn');
    if (solveBtn) {
      solveBtn.disabled = !isValid;
      solveBtn.classList.toggle('btn-disabled', !isValid);
      if (!isValid) {
        solveBtn.setAttribute('title', 'Total meal allocation must equal 100%');
      } else {
        solveBtn.removeAttribute('title');
      }
    }
  },

  // ── INGREDIENTS ──
  filterIngredients() {
    const searchInput = document.getElementById('ingredient-search-input');
    const clearBtn = document.getElementById('ingredient-search-clear');
    const emptyNotice = document.getElementById('ingredient-search-empty');
    const container = document.getElementById('ingredient-list');
    if (!container) return;

    const query = (searchInput?.value || '').toLowerCase().trim();
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', query === '');
    }

    if (state.ingredients.length === 0) {
      if (emptyNotice) emptyNotice.classList.add('hidden');
      return;
    }

    const cards = container.querySelectorAll('.ingredient-card');
    let visibleCount = 0;

    cards.forEach(card => {
      const idx = parseInt(card.dataset.i, 10);
      const ingName = (state.ingredients[idx]?.name || card.querySelector('.ing-name-input')?.value || '').toLowerCase();
      const matches = query === '' || ingName.includes(query);
      card.style.display = matches ? '' : 'none';
      if (matches) visibleCount++;
    });

    if (emptyNotice) {
      if (query !== '' && visibleCount === 0) {
        emptyNotice.classList.remove('hidden');
        const querySpan = emptyNotice.querySelector('.search-query-text');
        if (querySpan) querySpan.textContent = searchInput?.value.trim() || '';
      } else {
        emptyNotice.classList.add('hidden');
      }
    }
  },

  renderAppraisalKey() {
    const keyEl = document.getElementById('appraisal-key');
    if (!keyEl) return;

    const intrinsicMetrics = APPRAISAL_METRICS.filter(m => m.category === 'intrinsic');
    const servingMetrics = APPRAISAL_METRICS.filter(m => m.category === 'serving');

    const renderGroup = (label, metrics) => `
      <div class="appraisal-key-group">
        <span class="appraisal-key-group-label">${esc(label)}</span>
        <div class="appraisal-key-items">
          ${metrics.map(m => `
            <div class="appraisal-key-item">
              <span class="appraisal-key-abbr">${esc(m.abbr)}</span>
              <span class="appraisal-key-text"><strong>${esc(m.name)}</strong> — ${esc(m.legendDescription)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    keyEl.innerHTML = `
      <div class="appraisal-key-header">
        <div class="appraisal-key-title-row">
          <span class="appraisal-key-title">Appraisal Key</span>
          <span class="appraisal-key-meta">0.00–1.00 · N/A = missing or inapplicable · Select score for math</span>
        </div>
        <div class="appraisal-key-note">Descriptive comparison heuristics only, not clinically validated measures of ingredient healthfulness.</div>
      </div>
      <div class="appraisal-key-groups">
        ${renderGroup('Intrinsic Quality', intrinsicMetrics)}
        ${renderGroup('Serving Contribution', servingMetrics)}
      </div>
    `;
  },

  _renderAppraisalPillsHtml(metrics, idx, selectedMetricId) {
    return metrics.map(m => {
      const isSelected = selectedMetricId === m.id;
      return `
        <button type="button"
                class="appraisal-pill tier-${m.tier} ${isSelected ? 'selected' : ''}"
                data-i="${idx}"
                data-metric="${escAttr(m.id)}"
                aria-expanded="${isSelected ? 'true' : 'false'}"
                aria-label="${escAttr(m.name)}: ${escAttr(m.displayScore)}">
          <span class="appraisal-abbr">${esc(m.abbr)}</span>
          <span class="appraisal-val">${esc(m.displayScore)}</span>
        </button>
      `;
    }).join('');
  },

  _renderAppraisalDetailInnerHtml(selectedMetric, idx) {
    if (!selectedMetric) return '';
    const statusText = selectedMetric.score !== null
      ? selectedMetric.displayScore
      : (selectedMetric.naStatus === 'inapplicable' ? 'N/A (inapplicable)' : 'N/A (missing data)');
    return `
      <div class="appraisal-detail-header">
        <div class="appraisal-detail-title-wrap">
          <span class="appraisal-detail-abbr">${esc(selectedMetric.abbr)}</span>
          <span class="appraisal-detail-name">${esc(selectedMetric.name)}</span>
          <span class="appraisal-detail-cat">${esc(selectedMetric.categoryLabel)}</span>
        </div>
        <button type="button" class="appraisal-detail-close" data-i="${idx}" aria-label="Close score details" title="Close">×</button>
      </div>
      <div class="appraisal-detail-grid">
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Score</span>
          <span class="appraisal-detail-val">${esc(statusText)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Measurement</span>
          <span class="appraisal-detail-val">${esc(selectedMetric.rawDisplay)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Units</span>
          <span class="appraisal-detail-val appraisal-mono">${esc(selectedMetric.unit)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Raw Formula</span>
          <span class="appraisal-detail-val appraisal-mono">${esc(selectedMetric.rawFormula)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Scoring Fn</span>
          <span class="appraisal-detail-val appraisal-mono">${esc(selectedMetric.scoringFormula)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Calculation</span>
          <span class="appraisal-detail-val appraisal-mono">${esc(selectedMetric.scoringEvaluated)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Parameters</span>
          <span class="appraisal-detail-val appraisal-mono">${esc(selectedMetric.paramsDisplay)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Direction</span>
          <span class="appraisal-detail-val">${esc(selectedMetric.directionLabel)}</span>
        </div>
        <div class="appraisal-detail-row">
          <span class="appraisal-detail-lbl">Meaning</span>
          <span class="appraisal-detail-val">${esc(selectedMetric.explanation)}</span>
        </div>
      </div>
    `;
  },

  _getIngredientAppraisalServings(ing, idx) {
    const ingKey = ing?.id || String(idx);
    const val = appraisalServingsByIngId[ingKey];
    if (val === undefined || val === null) return 1;
    return val;
  },

  _formatServingContextLabel(ing, servingsVal) {
    const mult = typeof servingsVal === 'number' && Number.isFinite(servingsVal) && servingsVal >= 0 ? servingsVal : null;
    const baseSize = typeof ing?.servingSize === 'number' && Number.isFinite(ing.servingSize) && ing.servingSize > 0
      ? ing.servingSize
      : null;
    const unit = typeof ing?.unit === 'string' && ing.unit.trim() ? ing.unit.trim() : 'unit';
    if (mult === null) return 'invalid';
    if (baseSize !== null) {
      const qty = baseSize * mult;
      const qtyStr = Number.isInteger(qty) ? String(qty) : qty.toFixed(1);
      return `${qtyStr} ${unit}`;
    }
    return `${mult} serv`;
  },

  buildIngredientAppraisalInnerHtml(ing, idx) {
    const ingKey = ing.id || String(idx);
    const servingsVal = UI._getIngredientAppraisalServings(ing, idx);
    const appraisal = appraiseIngredient(ing, { servings: servingsVal });
    const selectedMetricId = selectedAppraisalByIngId[ingKey] || null;
    const selectedMetric = selectedMetricId
      ? appraisal.all.find(m => m.id === selectedMetricId) || null
      : null;

    const detailHtml = selectedMetric
      ? `<div class="appraisal-detail" role="region" aria-label="${escAttr(selectedMetric.name)} details">${UI._renderAppraisalDetailInnerHtml(selectedMetric, idx)}</div>`
      : '<div class="appraisal-detail hidden"></div>';

    const servingInputVal = servingsVal === '' ? '' : String(servingsVal);
    const servingQtyLabel = UI._formatServingContextLabel(ing, servingsVal);

    return `
      <div class="ing-appraisal-rows">
        <div class="ing-appraisal-group">
          <div class="ing-appraisal-group-meta">
            <span class="ing-appraisal-group-lbl">Intrinsic</span>
          </div>
          <div class="ing-appraisal-pills" data-group="intrinsic">${UI._renderAppraisalPillsHtml(appraisal.intrinsic, idx, selectedMetricId)}</div>
        </div>
        <div class="ing-appraisal-group">
          <div class="ing-appraisal-group-meta">
            <span class="ing-appraisal-group-lbl">Serving</span>
            <div class="appraisal-servings-ctrl">
              <input type="number"
                     class="appraisal-servings-input"
                     aria-label="Appraisal serving multiplier"
                     value="${escAttr(servingInputVal)}"
                     min="0"
                     step="0.25"
                     data-i="${idx}"
                     inputmode="decimal" />
              <span class="appraisal-servings-suffix">×</span>
            </div>
            <span class="appraisal-servings-qty">${esc(servingQtyLabel)}</span>
          </div>
          <div class="ing-appraisal-pills" data-group="serving">${UI._renderAppraisalPillsHtml(appraisal.serving, idx, selectedMetricId)}</div>
        </div>
      </div>
      ${detailHtml}
    `;
  },

  _bindAppraisalPillAndCloseEvents(wrapEl) {
    if (!wrapEl) return;
    wrapEl.querySelectorAll('.appraisal-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        const cardIdx = parseInt(btn.dataset.i, 10);
        const metricId = btn.dataset.metric;
        const ing = state.ingredients[cardIdx];
        if (!ing) return;
        const ingKey = ing.id || String(cardIdx);
        if (selectedAppraisalByIngId[ingKey] === metricId) {
          delete selectedAppraisalByIngId[ingKey];
        } else {
          selectedAppraisalByIngId[ingKey] = metricId;
        }
        UI.updateIngredientAppraisal(cardIdx);
      });
    });

    const closeBtn = wrapEl.querySelector('.appraisal-detail-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        const cardIdx = parseInt(closeBtn.dataset.i, 10);
        const ing = state.ingredients[cardIdx];
        const ingKey = ing?.id || String(cardIdx);
        delete selectedAppraisalByIngId[ingKey];
        UI.updateIngredientAppraisal(cardIdx);
      });
    }
  },

  bindAppraisalCardEvents(wrapEl, _idx) {
    if (!wrapEl) return;
    UI._bindAppraisalPillAndCloseEvents(wrapEl);

    const servingsInput = wrapEl.querySelector('.appraisal-servings-input');
    if (servingsInput) {
      servingsInput.addEventListener('input', function () {
        const cardIdx = parseInt(this.dataset.i, 10);
        const ing = state.ingredients[cardIdx];
        if (!ing) return;
        const ingKey = ing.id || String(cardIdx);
        const raw = this.value.trim();
        const parsed = raw === '' ? '' : (isNaN(parseFloat(raw)) ? '' : parseFloat(raw));
        appraisalServingsByIngId[ingKey] = parsed;

        const servingPillsEl = wrapEl.querySelector('.ing-appraisal-pills[data-group="serving"]');
        const qtyEl = wrapEl.querySelector('.appraisal-servings-qty');
        const detailEl = wrapEl.querySelector('.appraisal-detail');

        if (servingPillsEl) {
          const appraisal = appraiseIngredient(ing, { servings: parsed });
          const selectedMetricId = selectedAppraisalByIngId[ingKey] || null;
          servingPillsEl.innerHTML = UI._renderAppraisalPillsHtml(appraisal.serving, cardIdx, selectedMetricId);
          if (qtyEl) {
            qtyEl.textContent = UI._formatServingContextLabel(ing, parsed);
          }
          if (detailEl) {
            const selectedMetric = selectedMetricId
              ? appraisal.all.find(m => m.id === selectedMetricId) || null
              : null;
            if (selectedMetric) {
              detailEl.classList.remove('hidden');
              detailEl.setAttribute('role', 'region');
              detailEl.setAttribute('aria-label', `${selectedMetric.name} details`);
              detailEl.innerHTML = UI._renderAppraisalDetailInnerHtml(selectedMetric, cardIdx);
            } else {
              detailEl.classList.add('hidden');
              detailEl.innerHTML = '';
            }
          }
          UI._bindAppraisalPillAndCloseEvents(wrapEl);
        } else {
          UI.updateIngredientAppraisal(cardIdx);
        }
      });
    }
  },

  updateIngredientAppraisal(idx) {
    const container = document.getElementById('ingredient-list');
    if (!container) return;
    const ing = state.ingredients[idx];
    if (!ing) return;
    const wrap = container.querySelector(`.ing-appraisal-wrap[data-i="${idx}"]`);
    if (!wrap) return;
    wrap.innerHTML = UI.buildIngredientAppraisalInnerHtml(ing, idx);
    UI.bindAppraisalCardEvents(wrap, idx);
  },

  renderIngredients() {
    UI.renderAppraisalKey();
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

    container.innerHTML = state.ingredients.map((ing, i) => {
      const mode = ing.quantityMode === 'discrete' ? 'discrete' : 'continuous';
      const avail = resolveAvailability(ing.availability);
      const availHint = avail === 'low'
        ? 'Limited supply'
        : avail === 'limited'
          ? 'Very little remaining'
          : avail === 'out'
            ? 'None available — will not be used'
            : 'Fully available';

      return `
      <div class="ingredient-card" data-i="${i}" data-id="${escAttr(ing.id)}">
        <div class="ing-row ing-name-row">
          <div class="ing-name-wrap">
            <input type="text" class="ing-name-input" value="${escAttr(ing.name)}" data-i="${i}" data-f="name" placeholder="Ingredient name" />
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
            UI.filterIngredients();
          } else {
            UI.updateIngredientAppraisal(idx);
          }
        } else {
          const val = this.value.trim();
          if (val === '') {
            state.ingredients[idx][field] = '';
            this.classList?.remove('input-error');
          } else {
            const parsed = Number(val);
            const isPositiveField = field === 'servingSize' || field === 'maxServings';
            const isInvalid = !Number.isFinite(parsed) || (isPositiveField ? parsed <= 0 : parsed < 0);
            this.classList?.toggle('input-error', isInvalid);
            state.ingredients[idx][field] = Number.isFinite(parsed) ? parsed : val;
          }
          if (['servingSize', 'calories', 'protein', 'carbs', 'fiber', 'fat', 'sodium', 'potassium'].includes(field)) {
            UI.updateIngredientAppraisal(idx);
          }
        }
        Persistence.save();
      });
    });

    container.querySelectorAll('.ing-appraisal-wrap').forEach(wrap => {
      const idx = parseInt(wrap.dataset.i, 10);
      UI.bindAppraisalCardEvents(wrap, idx);
    });

    container.querySelectorAll('.segmented-btn[data-mode]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const mode = this.dataset.mode;
        state.ingredients[idx].quantityMode = mode;
        Persistence.save();
        UI.renderIngredients();
      });
    });

    container.querySelectorAll('.segmented-btn[data-availability]').forEach(btn => {
      btn.addEventListener('click', function () {
        const idx = parseInt(this.dataset.i, 10);
        const avail = this.dataset.availability;
        state.ingredients[idx].availability = avail;
        Persistence.save();
        UI.renderIngredients();
      });
    });

    container.querySelectorAll('.del-btn').forEach(btn => {
      btn.addEventListener('click', function () {
        const delIdx = parseInt(this.dataset.del, 10);
        const removed = state.ingredients.splice(delIdx, 1)[0];
        if (removed) {
          if (removed.id && selectedAppraisalByIngId[removed.id]) {
            delete selectedAppraisalByIngId[removed.id];
          }
          if (removed.id && appraisalServingsByIngId[removed.id] !== undefined) {
            delete appraisalServingsByIngId[removed.id];
          }
          const matchKey = (key) =>
            (removed.id && key.endsWith(`_${removed.id}`)) ||
            (removed.name && key.endsWith(`_${removed.name}`));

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
        }
        Persistence.save();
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
    state.ingredients.push({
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
      availability: 'normal'
    });
    Persistence.save();
    UI.renderIngredients();
    const cards = document.getElementById('ingredient-list')?.querySelectorAll('.ingredient-card');
    if (cards && cards.length > 0) {
      const last = cards[cards.length - 1];
      const nameInput = last.querySelector('.ing-name-input');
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
      { key: 'mealAllocation', label: 'Meal Alloc. Weight', group: 'weights', step: '0.1', min: 0, val: state.weights.mealAllocation },
      { key: 'minIngredients', label: 'Min Items / Meal', group: 'mealConstraints', step: '1', min: 0, val: state.mealConstraints?.minIngredients ?? 1 },
      { key: 'maxIngredients', label: 'Max Items / Meal', group: 'mealConstraints', step: '1', min: 1, val: state.mealConstraints?.maxIngredients ?? 4 }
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
          const num = isNaN(val) ? 0 : val;
          if (this.dataset.group === 'weights') {
            state.weights[this.dataset.key] = num;
          } else if (this.dataset.group === 'mealConstraints') {
            if (!state.mealConstraints) state.mealConstraints = {};
            state.mealConstraints[this.dataset.key] = num;
          }
          Persistence.save();
        });
      }
    });
  },

  // ── CUSTOM FOODS & MEALS ──
  renderCustomFoods() {
    const listEl = document.getElementById('custom-foods-list');
    const countBadge = document.getElementById('custom-foods-count');
    const totalsContainer = document.getElementById('custom-foods-totals-container');
    const addBtn = document.getElementById('add-custom-food-btn');
    const removeAllBtn = document.getElementById('remove-all-custom-foods-btn');

    UI.renderMeasuredFoodSection();

    const hasItems = Boolean(state.customFoods && state.customFoods.length > 0);

    if (countBadge) {
      countBadge.textContent = String(state.customFoods ? state.customFoods.length : 0);
    }

    if (addBtn && !addBtn.dataset.bound) {
      addBtn.dataset.bound = 'true';
      addBtn.addEventListener('click', () => {
        UI.openCustomFoodForm();
      });
    }

    if (removeAllBtn) {
      // Toggle visibility
      removeAllBtn.classList.toggle('hidden', !hasItems);

      // Bind once
      if (!removeAllBtn.dataset.bound) {
        removeAllBtn.dataset.bound = 'true';
        removeAllBtn.addEventListener('click', () => {
          if (!state.customFoods || state.customFoods.length === 0) return;
          const count = state.customFoods.length;
          const label = count === 1 ? '1 custom food' : `${count} custom foods`;
          if (!window.confirm(`Remove all ${label}? This cannot be undone.`)) return;
          state.customFoods.length = 0;
          Persistence.save();
          UI.renderCustomFoods();
          UI.markSolutionStale();
        });
      }
    }

    if (!listEl) return;

    if (!state.customFoods || state.customFoods.length === 0) {
      listEl.innerHTML = '<div class="custom-food-empty">No custom foods added.</div>';
      if (totalsContainer) {
        totalsContainer.classList.add('hidden');
        totalsContainer.innerHTML = '';
      }
      return;
    }

    listEl.innerHTML = state.customFoods.map(cf => {
      // Find assigned meal name
      const resolved = resolveMeal(cf.meal, state.meals);
      const mealName = resolved ? resolved.name : 'Unassigned';

      // Format macros
      const isEstCal = cf.confidence?.calories === 'estimated';
      const isEstPro = cf.confidence?.protein === 'estimated';
      const isEstCarb = cf.confidence?.carbs === 'estimated';
      const isEstFat = cf.confidence?.fat === 'estimated';

      const calStr = cf.calories !== null ? `${isEstCal ? '~' : ''}${Math.round(cf.calories)} kcal` : '—';
      const proStr = cf.protein !== null ? `${isEstPro ? '~' : ''}${cf.protein}P` : '—P';
      const carbStr = cf.carbs !== null ? `${isEstCarb ? '~' : ''}${cf.carbs}C` : '—C';
      const fatStr = cf.fat !== null ? `${isEstFat ? '~' : ''}${cf.fat}F` : '—F';

      const fibVal = parseOptionalNutrient(cf.fiber);
      const sodVal = parseOptionalNutrient(cf.sodium);
      const potVal = parseOptionalNutrient(cf.potassium);
      const hasMicros = fibVal !== null || sodVal !== null || potVal !== null;
      const microRowHtml = hasMicros
        ? `<div class="custom-food-micros">
            <span>Fib: ${fibVal !== null ? `${formatCleanNutrient(fibVal)}g` : '—'}</span>
            <span class="cf-sep">|</span>
            <span>Na: ${sodVal !== null ? `${formatCleanNutrient(sodVal)}mg` : '—'}</span>
            <span class="cf-sep">|</span>
            <span>K: ${potVal !== null ? `${formatCleanNutrient(potVal)}mg` : '—'}</span>
          </div>`
        : '';

      // Confidence badge text
      const hasEstimated = isEstCal || isEstPro || isEstCarb || isEstFat;
      let confLabel = 'Known';
      if (hasEstimated) {
        confLabel = 'Estimated';
      } else if (cf.calories !== null && cf.protein === null && cf.carbs === null && cf.fat === null) {
        confLabel = 'Calories known';
      }

      return `
        <div class="custom-food-entry" data-id="${escAttr(cf.id)}">
          <div class="custom-food-entry-top">
            <div class="custom-food-title-wrap">
              <span class="custom-food-name">${esc(cf.name)}</span>
              <span class="custom-food-sub">${cf.amount} ${esc(cf.unit)} · ${esc(mealName)}</span>
            </div>
            <span class="custom-food-meal-tag">${esc(mealName)}</span>
          </div>
          <div class="custom-food-macros">
            <span>${calStr}</span>
            <span class="cf-sep">|</span>
            <span>${proStr}</span>
            <span class="cf-sep">|</span>
            <span>${carbStr}</span>
            <span class="cf-sep">|</span>
            <span>${fatStr}</span>
          </div>
          ${microRowHtml}
          <div class="custom-food-entry-bottom">
            <span class="custom-food-confidence-badge ${hasEstimated ? 'has-estimated' : ''}">${confLabel}</span>
            <div class="custom-food-entry-actions">
              <button type="button" class="btn-cf-action btn-cf-edit" data-id="${escAttr(cf.id)}">Edit</button>
              <button type="button" class="btn-cf-action btn-cf-remove" data-id="${escAttr(cf.id)}">Remove</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    // Wire up edit / remove
    listEl.querySelectorAll('.btn-cf-edit').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        UI.openCustomFoodForm(btn.dataset.id);
      });
    });

    listEl.querySelectorAll('.btn-cf-remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeCustomFood(btn.dataset.id);
        Persistence.save();
        UI.renderCustomFoods();
        UI.markSolutionStale();
      });
    });

    // Render totals
    if (totalsContainer) {
      const agg = aggregateCustomFoods(null, state.customFoods);
      const calStr = `${Math.round(agg.calories.known)} kcal`;
      const proStr = `${agg.protein.hasUnknown ? '—' : (Math.round(agg.protein.known * 10) / 10).toString()}P`;
      const carbStr = `${agg.carbs.hasUnknown ? '—' : (Math.round(agg.carbs.known * 10) / 10).toString()}C`;
      const fatStr = `${agg.fat.hasUnknown ? '—' : (Math.round(agg.fat.known * 10) / 10).toString()}F`;
      const fmtMicroTotal = (bucket, unit, lbl) => {
        if (!bucket.hasKnown) return `${lbl}: —`;
        return `${lbl}: ${bucket.hasUnknown ? '≥' : ''}${formatCleanNutrient(bucket.known)}${unit}`;
      };
      const hasAnyMicroInfo = agg.fiber.hasKnown || agg.sodium.hasKnown || agg.potassium.hasKnown;
      const microTotalsStr = hasAnyMicroInfo
        ? ` | ${fmtMicroTotal(agg.fiber, 'g', 'Fib')} | ${fmtMicroTotal(agg.sodium, 'mg', 'Na')} | ${fmtMicroTotal(agg.potassium, 'mg', 'K')}`
        : '';

      totalsContainer.innerHTML = `
        <span class="cf-totals-label">Custom Food Total</span>
        <span class="cf-totals-values">${calStr} | ${proStr} | ${carbStr} | ${fatStr}${microTotalsStr}</span>
      `;
      totalsContainer.classList.remove('hidden');
    }
  },

  openCustomFoodForm(editId = null) {
    const wrap = document.getElementById('custom-food-form-wrap');
    const mainActions = document.getElementById('custom-food-main-actions');
    if (!wrap) return;

    if (mainActions) mainActions.classList.add('hidden');

    const food = editId ? state.customFoods.find(cf => cf.id === editId) : null;
    const isEdit = Boolean(food);

    const nameVal = isEdit ? food.name : '';
    const amountVal = isEdit ? food.amount : '';
    const unitVal = isEdit ? food.unit : '';
    const calVal = isEdit && food.calories !== null ? food.calories : '';
    const proVal = isEdit && food.protein !== null ? food.protein : '';
    const carbVal = isEdit && food.carbs !== null ? food.carbs : '';
    const fatVal = isEdit && food.fat !== null ? food.fat : '';
    const fibVal = isEdit && food.fiber !== null && food.fiber !== undefined ? food.fiber : '';
    const sodVal = isEdit && food.sodium !== null && food.sodium !== undefined ? food.sodium : '';
    const potVal = isEdit && food.potassium !== null && food.potassium !== undefined ? food.potassium : '';

    const rangeCal = isEdit && food.ranges?.calories ? food.ranges.calories : null;
    const rangePro = isEdit && food.ranges?.protein ? food.ranges.protein : null;
    const rangeCarb = isEdit && food.ranges?.carbs ? food.ranges.carbs : null;
    const rangeFat = isEdit && food.ranges?.fat ? food.ranges.fat : null;

    const mealVal = isEdit ? (food.meal || '') : '';

    const confCal = isEdit && food.confidence?.calories ? food.confidence.calories : 'known';
    const confPro = isEdit && food.confidence?.protein ? food.confidence.protein : 'known';
    const confCarb = isEdit && food.confidence?.carbs ? food.confidence.carbs : 'known';
    const confFat = isEdit && food.confidence?.fat ? food.confidence.fat : 'known';

    wrap.innerHTML = `
      <div class="cf-form-title">${isEdit ? 'EDIT CUSTOM FOOD' : 'CUSTOM FOOD'}</div>
      <div class="cf-form-field">
        <label for="cf-input-name">Name</label>
        <input type="text" id="cf-input-name" class="cf-input-text" placeholder="Buffalo Chicken Wrap" value="${escAttr(nameVal)}" />
      </div>

      <div class="cf-amount-unit-row">
        <div class="cf-form-field">
          <label for="cf-input-amount">Amount</label>
          <input type="number" id="cf-input-amount" class="cf-input-num" min="0.01" step="any" placeholder="1" value="${escAttr(String(amountVal))}" inputmode="decimal" />
        </div>
        <div class="cf-form-field">
          <label for="cf-input-unit">Unit</label>
          <input type="text" id="cf-input-unit" list="cf-unit-datalist" class="cf-input-text" placeholder="wrap" value="${escAttr(unitVal)}" />
          <datalist id="cf-unit-datalist">
            ${UNIT_OPTIONS.map(u => `<option value="${u}"></option>`).join('')}
          </datalist>
        </div>
      </div>

      <div class="cf-form-helper">Nutrition values should represent the entire amount entered above.</div>

      <div class="cf-macros-grid">
        <div class="cf-macro-col">
          <label for="cf-macro-cal">Calories</label>
          <input type="number" id="cf-macro-cal" class="cf-input-num" min="0" step="1" placeholder="—" value="${calVal}" inputmode="numeric" />
          <div class="cf-conf-toggle" data-macro="calories">
            <button type="button" class="cf-conf-btn ${confCal !== 'estimated' ? 'active' : ''}" data-val="known">Known</button>
            <button type="button" class="cf-conf-btn est ${confCal === 'estimated' ? 'active' : ''}" data-val="estimated">Est</button>
          </div>
          <div class="cf-range-row ${confCal === 'estimated' ? '' : 'hidden'}" data-range-macro="calories">
            <div class="cf-range-label">Range (opt)</div>
            <div class="cf-range-inputs">
              <input type="number" id="cf-range-min-cal" class="cf-input-range" min="0" step="1" placeholder="Min" value="${rangeCal?.min ?? ''}" inputmode="numeric" />
              <span class="cf-range-sep">–</span>
              <input type="number" id="cf-range-max-cal" class="cf-input-range" min="0" step="1" placeholder="Max" value="${rangeCal?.max ?? ''}" inputmode="numeric" />
            </div>
          </div>
        </div>

        <div class="cf-macro-col">
          <label for="cf-macro-pro">Protein</label>
          <input type="number" id="cf-macro-pro" class="cf-input-num" min="0" step="0.1" placeholder="—" value="${proVal}" inputmode="decimal" />
          <div class="cf-conf-toggle" data-macro="protein">
            <button type="button" class="cf-conf-btn ${confPro !== 'estimated' ? 'active' : ''}" data-val="known">Known</button>
            <button type="button" class="cf-conf-btn est ${confPro === 'estimated' ? 'active' : ''}" data-val="estimated">Est</button>
          </div>
          <div class="cf-range-row ${confPro === 'estimated' ? '' : 'hidden'}" data-range-macro="protein">
            <div class="cf-range-label">Range (opt)</div>
            <div class="cf-range-inputs">
              <input type="number" id="cf-range-min-pro" class="cf-input-range" min="0" step="0.1" placeholder="Min" value="${rangePro?.min ?? ''}" inputmode="decimal" />
              <span class="cf-range-sep">–</span>
              <input type="number" id="cf-range-max-pro" class="cf-input-range" min="0" step="0.1" placeholder="Max" value="${rangePro?.max ?? ''}" inputmode="decimal" />
            </div>
          </div>
        </div>

        <div class="cf-macro-col">
          <label for="cf-macro-carb">Carbs</label>
          <input type="number" id="cf-macro-carb" class="cf-input-num" min="0" step="0.1" placeholder="—" value="${carbVal}" inputmode="decimal" />
          <div class="cf-conf-toggle" data-macro="carbs">
            <button type="button" class="cf-conf-btn ${confCarb !== 'estimated' ? 'active' : ''}" data-val="known">Known</button>
            <button type="button" class="cf-conf-btn est ${confCarb === 'estimated' ? 'active' : ''}" data-val="estimated">Est</button>
          </div>
          <div class="cf-range-row ${confCarb === 'estimated' ? '' : 'hidden'}" data-range-macro="carbs">
            <div class="cf-range-label">Range (opt)</div>
            <div class="cf-range-inputs">
              <input type="number" id="cf-range-min-carb" class="cf-input-range" min="0" step="0.1" placeholder="Min" value="${rangeCarb?.min ?? ''}" inputmode="decimal" />
              <span class="cf-range-sep">–</span>
              <input type="number" id="cf-range-max-carb" class="cf-input-range" min="0" step="0.1" placeholder="Max" value="${rangeCarb?.max ?? ''}" inputmode="decimal" />
            </div>
          </div>
        </div>

        <div class="cf-macro-col">
          <label for="cf-macro-fat">Fat</label>
          <input type="number" id="cf-macro-fat" class="cf-input-num" min="0" step="0.1" placeholder="—" value="${fatVal}" inputmode="decimal" />
          <div class="cf-conf-toggle" data-macro="fat">
            <button type="button" class="cf-conf-btn ${confFat !== 'estimated' ? 'active' : ''}" data-val="known">Known</button>
            <button type="button" class="cf-conf-btn est ${confFat === 'estimated' ? 'active' : ''}" data-val="estimated">Est</button>
          </div>
          <div class="cf-range-row ${confFat === 'estimated' ? '' : 'hidden'}" data-range-macro="fat">
            <div class="cf-range-label">Range (opt)</div>
            <div class="cf-range-inputs">
              <input type="number" id="cf-range-min-fat" class="cf-input-range" min="0" step="0.1" placeholder="Min" value="${rangeFat?.min ?? ''}" inputmode="decimal" />
              <span class="cf-range-sep">–</span>
              <input type="number" id="cf-range-max-fat" class="cf-input-range" min="0" step="0.1" placeholder="Max" value="${rangeFat?.max ?? ''}" inputmode="decimal" />
            </div>
          </div>
        </div>
      </div>

      <div class="cf-micros-grid">
        <div class="cf-macro-col">
          <label for="cf-macro-fiber">Fiber (g)</label>
          <input type="number" id="cf-macro-fiber" class="cf-input-num" min="0" step="any" placeholder="—" value="${fibVal}" inputmode="decimal" />
        </div>
        <div class="cf-macro-col">
          <label for="cf-macro-sodium">Sodium (mg)</label>
          <input type="number" id="cf-macro-sodium" class="cf-input-num" min="0" step="any" placeholder="—" value="${sodVal}" inputmode="decimal" />
        </div>
        <div class="cf-macro-col">
          <label for="cf-macro-potassium">Potassium (mg)</label>
          <input type="number" id="cf-macro-potassium" class="cf-input-num" min="0" step="any" placeholder="—" value="${potVal}" inputmode="decimal" />
        </div>
      </div>

      <div class="cf-form-field">
        <label for="cf-select-meal">Meal</label>
        <select id="cf-select-meal" class="cf-select">
          <option value="" ${!mealVal ? 'selected' : ''}>Unassigned</option>
          ${state.meals.map(m => `
            <option value="${escAttr(m.id)}" ${mealVal === m.id || mealVal === m.name ? 'selected' : ''}>${esc(m.name)}</option>
          `).join('')}
        </select>
      </div>

      <div id="cf-form-error" class="cf-form-error-msg hidden"></div>

      <div class="cf-form-actions">
        <button type="button" class="btn btn-sm" id="cf-cancel-btn">Cancel</button>
        <button type="button" class="btn btn-sm btn-primary" id="cf-save-btn">${isEdit ? 'Save Changes' : 'Add Food'}</button>
      </div>
    `;

    wrap.classList.remove('hidden');

    // Wire confidence buttons
    wrap.querySelectorAll('.cf-conf-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const toggle = btn.parentElement;
        const macro = toggle.dataset.macro;
        toggle.querySelectorAll('.cf-conf-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const rangeRow = wrap.querySelector(`.cf-range-row[data-range-macro="${macro}"]`);
        if (rangeRow) {
          if (btn.dataset.val === 'estimated') {
            rangeRow.classList.remove('hidden');
          } else {
            rangeRow.classList.add('hidden');
            const minInp = rangeRow.querySelector('input[id^="cf-range-min"]');
            const maxInp = rangeRow.querySelector('input[id^="cf-range-max"]');
            if (minInp) minInp.value = '';
            if (maxInp) maxInp.value = '';
          }
        }
      });
    });

    // Wire Cancel
    document.getElementById('cf-cancel-btn')?.addEventListener('click', () => {
      UI.closeCustomFoodForm();
    });

    // Wire Save
    document.getElementById('cf-save-btn')?.addEventListener('click', () => {
      const name = (document.getElementById('cf-input-name')?.value || '').trim();
      const amount = parseFloat(document.getElementById('cf-input-amount')?.value);
      const unit = (document.getElementById('cf-input-unit')?.value || '').trim();

      const parseMacro = (id) => {
        const v = document.getElementById(id)?.value?.trim();
        if (!v && v !== '0') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : NaN;
      };

      const cal = parseMacro('cf-macro-cal');
      const pro = parseMacro('cf-macro-pro');
      const carb = parseMacro('cf-macro-carb');
      const fat = parseMacro('cf-macro-fat');
      const fib = parseMacro('cf-macro-fiber');
      const sod = parseMacro('cf-macro-sodium');
      const pot = parseMacro('cf-macro-potassium');

      const getConf = (macro) => {
        const toggle = wrap.querySelector(`.cf-conf-toggle[data-macro="${macro}"]`);
        const active = toggle?.querySelector('.cf-conf-btn.active');
        return active?.dataset?.val === 'estimated' ? 'estimated' : 'known';
      };

      const parseRange = (macroKey, minId, maxId) => {
        const toggle = wrap.querySelector(`.cf-conf-toggle[data-macro="${macroKey}"]`);
        const active = toggle?.querySelector('.cf-conf-btn.active');
        const isEst = active?.dataset?.val === 'estimated';
        if (!isEst) return null;

        const minEl = document.getElementById(minId);
        const maxEl = document.getElementById(maxId);
        const minStr = minEl?.value?.trim();
        const maxStr = maxEl?.value?.trim();
        if (!minStr && !maxStr) return null;

        const min = minStr ? parseFloat(minStr) : NaN;
        const max = maxStr ? parseFloat(maxStr) : NaN;
        return { min, max };
      };

      const mealSelect = document.getElementById('cf-select-meal');
      const meal = mealSelect?.value || null;

      const payload = {
        name,
        amount,
        unit,
        calories: cal,
        protein: pro,
        carbs: carb,
        fiber: fib,
        fat,
        sodium: sod,
        potassium: pot,
        confidence: {
          calories: cal === null ? 'unknown' : getConf('calories'),
          protein: pro === null ? 'unknown' : getConf('protein'),
          carbs: carb === null ? 'unknown' : getConf('carbs'),
          fiber: fib === null ? 'unknown' : 'known',
          fat: fat === null ? 'unknown' : getConf('fat'),
          sodium: sod === null ? 'unknown' : 'known',
          potassium: pot === null ? 'unknown' : 'known'
        },
        ranges: {
          calories: parseRange('calories', 'cf-range-min-cal', 'cf-range-max-cal'),
          protein: parseRange('protein', 'cf-range-min-pro', 'cf-range-max-pro'),
          carbs: parseRange('carbs', 'cf-range-min-carb', 'cf-range-max-carb'),
          fiber: null,
          fat: parseRange('fat', 'cf-range-min-fat', 'cf-range-max-fat'),
          sodium: null,
          potassium: null
        },
        meal
      };

      const errBox = document.getElementById('cf-form-error');
      const validationErrors = validateCustomFood(payload);
      if (validationErrors.length > 0) {
        if (errBox) {
          errBox.textContent = validationErrors.join(' ');
          errBox.classList.remove('hidden');
        }
        return;
      }

      if (isEdit) {
        const res = updateCustomFood(editId, payload);
        if (res.errors?.length) {
          if (errBox) {
            errBox.textContent = res.errors.join(' ');
            errBox.classList.remove('hidden');
          }
          return;
        }
      } else {
        const res = addCustomFood(payload);
        if (res.errors?.length) {
          if (errBox) {
            errBox.textContent = res.errors.join(' ');
            errBox.classList.remove('hidden');
          }
          return;
        }
      }

      Persistence.save();
      UI.closeCustomFoodForm();
      UI.renderCustomFoods();
      UI.markSolutionStale();
    });

    // Focus name
    window.setTimeout(() => {
      document.getElementById('cf-input-name')?.focus();
    }, 40);
  },

  closeCustomFoodForm() {
    const wrap = document.getElementById('custom-food-form-wrap');
    const mainActions = document.getElementById('custom-food-main-actions');
    if (wrap) {
      wrap.innerHTML = '';
      wrap.classList.add('hidden');
    }
    if (mainActions) {
      mainActions.classList.remove('hidden');
    }
  },

  updateMeasuredFoodPreview() {
    const idInput = document.getElementById('measured-food-id-input');
    const amountInput = document.getElementById('measured-food-amount-input');
    const unitSelect = document.getElementById('measured-food-unit-select');
    const previewEl = document.getElementById('measured-food-preview');
    const errorEl = document.getElementById('measured-food-error');

    if (!idInput || !amountInput || !unitSelect || !previewEl || !errorEl) return;

    const idVal = idInput.value.trim();
    if (!idVal) {
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
      return;
    }

    const ing = findIngredientById(idVal, state.ingredients);
    if (!ing) {
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.';
      return;
    }

    // Ingredient found
    errorEl.classList.add('hidden');
    errorEl.textContent = '';

    const rawAmount = amountInput.value.trim();
    const numAmount = rawAmount === '' ? NaN : Number(rawAmount);
    const unitVal = unitSelect.value;
    const ingServingSize = Number(ing.servingSize);

    if (isNaN(numAmount) || numAmount <= 0) {
      previewEl.classList.remove('hidden');
      previewEl.innerHTML = `
        <div class="preview-header">
          <span class="preview-found-title">Found: ${esc(ing.name)}</span>
          <span class="preview-serving-info">ID: ${esc(ing.id)} · Serving size: ${ingServingSize || 100} ${esc(ing.unit)}</span>
        </div>
      `;
      return;
    }

    // Check unit compatibility
    const ingUnit = (ing.unit || '').trim().toLowerCase();
    const reqUnit = unitVal.trim().toLowerCase();
    const isG = reqUnit === 'g' && ingUnit === 'g';
    const isML = reqUnit === 'ml' && ingUnit === 'ml';

    if (!isG && !isML) {
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = 'This ingredient does not have a valid g/mL serving definition and cannot be logged using this unit.';
      return;
    }

    const servings = numAmount / (ingServingSize || 100);
    const cal = (Number(ing.calories) || 0) * servings;
    const pro = (Number(ing.protein) || 0) * servings;
    const carb = (Number(ing.carbs) || 0) * servings;
    const fat = (Number(ing.fat) || 0) * servings;
    const fib = scaleNutrientByQuantity(ing.fiber, numAmount, ingServingSize || 100);
    const sod = scaleNutrientByQuantity(ing.sodium, numAmount, ingServingSize || 100);
    const pot = scaleNutrientByQuantity(ing.potassium, numAmount, ingServingSize || 100);

    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `
      <div class="preview-header">
        <span class="preview-found-title">Found: ${esc(ing.name)}</span>
        <span class="preview-serving-info">ID: ${esc(ing.id)} · Serving size: ${ingServingSize || 100} ${esc(ing.unit)}</span>
      </div>
      <div class="preview-nutrition-grid">
        <span>Actual: <span class="p-val">${numAmount} ${esc(unitVal)}</span> (${servings.toFixed(2)} serv)</span>
        <span class="p-sep">|</span>
        <span>Calories: <span class="p-val">${Math.round(cal)}</span></span>
        <span class="p-sep">|</span>
        <span>Protein: <span class="p-val">${pro.toFixed(1)}g</span></span>
        <span class="p-sep">|</span>
        <span>Carbs: <span class="p-val">${carb.toFixed(1)}g</span></span>
        <span class="p-sep">|</span>
        <span>Fat: <span class="p-val">${fat.toFixed(1)}g</span></span>
        <span class="p-sep">|</span>
        <span>Fiber: <span class="p-val">${fib !== null ? `${formatCleanNutrient(fib)}g` : '—'}</span></span>
        <span class="p-sep">|</span>
        <span>Sodium: <span class="p-val">${sod !== null ? `${formatCleanNutrient(sod)}mg` : '—'}</span></span>
        <span class="p-sep">|</span>
        <span>Potassium: <span class="p-val">${pot !== null ? `${formatCleanNutrient(pot)}mg` : '—'}</span></span>
      </div>
    `;
  },

  renderMeasuredFoodSection() {
    const idInput = document.getElementById('measured-food-id-input');
    const amountInput = document.getElementById('measured-food-amount-input');
    const unitSelect = document.getElementById('measured-food-unit-select');
    const addBtn = document.getElementById('add-measured-food-btn');
    const previewEl = document.getElementById('measured-food-preview');
    const errorEl = document.getElementById('measured-food-error');

    if (!idInput || !amountInput || !unitSelect || !addBtn) return;

    if (!idInput.dataset.bound) {
      idInput.dataset.bound = 'true';
      idInput.addEventListener('input', () => UI.updateMeasuredFoodPreview());
    }

    if (!amountInput.dataset.bound) {
      amountInput.dataset.bound = 'true';
      amountInput.addEventListener('input', () => UI.updateMeasuredFoodPreview());
    }

    if (!unitSelect.dataset.bound) {
      unitSelect.dataset.bound = 'true';
      unitSelect.addEventListener('change', () => UI.updateMeasuredFoodPreview());
    }

    if (!addBtn.dataset.bound) {
      addBtn.dataset.bound = 'true';
      addBtn.addEventListener('click', () => {
        const idVal = idInput.value.trim();
        const rawAmount = amountInput.value.trim();
        const numAmount = rawAmount === '' ? NaN : Number(rawAmount);
        const unitVal = unitSelect.value;

        const outcome = createCustomFoodFromIngredient(idVal, numAmount, unitVal);
        if (outcome.errors && outcome.errors.length > 0) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = outcome.errors[0];
          }
          if (previewEl) {
            previewEl.classList.add('hidden');
          }
          return;
        }

        // Successfully created!
        idInput.value = '';
        amountInput.value = '';
        if (previewEl) {
          previewEl.classList.add('hidden');
          previewEl.innerHTML = '';
        }
        if (errorEl) {
          errorEl.classList.add('hidden');
          errorEl.textContent = '';
        }

        Persistence.save();
        UI.renderCustomFoods();
        if (state.result) {
          UI.renderResults({ scroll: false });
        }
        UI.renderConsumptionCard();
        UI.markSolutionStale();
      });
    }
  },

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

      const { mealId, ingId, plannedQuantity } = UI.currentModalContext;
      const outcome = Optimization.recordActual(mealId, ingId, val, plannedQuantity);
      if (outcome.errors && outcome.errors.length > 0) {
        UI.showErrors(outcome.errors);
      } else {
        UI.clearErrors();
      }
      Persistence.save();
      UI.renderResults({ scroll: false });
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
      Persistence.save();
      UI.renderResults({ scroll: false });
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

    const plannedDisp = document.getElementById('modal-planned-display');
    if (plannedDisp) plannedDisp.textContent = `${Math.round(context.plannedQuantity)} ${context.unit}`;

    const unitDisp = document.getElementById('modal-unit-display');
    if (unitDisp) unitDisp.textContent = context.unit;

    const input = document.getElementById('actual-qty-input');
    if (input) {
      const defaultVal = context.isActual ? context.actualQuantity : context.plannedQuantity;
      input.value = typeof defaultVal === 'number' && !isNaN(defaultVal) ? Math.round(defaultVal * 10) / 10 : '';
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

  // ── RESULTS ──
  renderResults({ scroll = true } = {}) {
    const r = state.result;
    if (!r) { UI.hideResults(); return; }

    const section = document.getElementById('results-section');
    if (!section) return;

    UI.initActualModal();

    const uneatenAllBtn = document.getElementById('uneaten-all-btn');
    if (uneatenAllBtn) {
      const hasEaten = Boolean(state.eatenItems && Object.keys(state.eatenItems).length > 0) ||
        Boolean(r.mealResults?.some(m => m.items?.some(it => it.isEaten)));
      uneatenAllBtn.disabled = !hasEaten;
    }

    // ── Plan Adjustment Warning Banner ──
    const infeasibleNotice = document.getElementById('custom-food-infeasible-notice');
    if (infeasibleNotice) {
      const issues = detectInfeasibleDimensions(state.targets, state.customFoods);
      if (issues && issues.length > 0) {
        const issueDetails = issues.map(i => {
          const unit = i.macro === 'calories' ? 'kcal' : 'g';
          const amt = i.macro === 'calories' ? Math.round(i.deficit) : (Math.round(i.deficit * 10) / 10);
          return `${i.macro} target by ${amt} ${unit}`;
        }).join(', ');

        infeasibleNotice.innerHTML = `
          <div class="plan-adjustment-title">PLAN ADJUSTMENT</div>
          <div class="plan-adjustment-body">
            Your custom foods exceed today's ${issueDetails}. An exact match is impossible with the remaining food plan.
          </div>
          <div class="plan-adjustment-note">
            The optimizer will minimize nutritional deviation while respecting the existing food and serving constraints.
          </div>
        `;
        infeasibleNotice.classList.remove('hidden');
      } else {
        infeasibleNotice.classList.add('hidden');
      }
    }

    // Meal cards
    const cardsEl = document.getElementById('meal-result-cards');
    if (cardsEl) {
      cardsEl.innerHTML = r.mealResults.map((meal, mealIdx) => {
        const mealResolved = resolveMealTotals(meal, state.customFoods, state.meals);
        const assignedCustom = mealResolved.assignedCustom;
        const mealTotals = mealResolved.combinedTotals;
        const mealOpt = mealResolved.optimizedTotals;
        const mealCf = mealResolved.customFoodTotals;
        const mealTarget = mealResolved.targetCalories ?? meal.targetCalories ?? 0;
        const mealRemTarget = mealResolved.remainingTargetCalories;
        const hasCustom = assignedCustom.length > 0;

        const optGroupHeader = hasCustom ? '<div class="result-group-header">OPTIMIZED</div>' : '';

        const itemsHTML = meal.items.length > 0
          ? meal.items.map(item => {
              const plannedQty = item.plannedQuantity ?? item.quantity ?? 0;
              const eatenQty = typeof item.eatenQuantity === 'number'
                ? item.eatenQuantity
                : (item.isEaten ? plannedQty : 0);
              const isEaten = Boolean(item.isEaten || (eatenQty >= plannedQty && plannedQty > 0));
              const isPartiallyEaten = eatenQty > 0 && !isEaten;
              const remainingQty = Math.max(0, plannedQty - eatenQty);
              const isActual = Boolean(item.isActual);
              const qty = isActual ? item.actualQuantity : item.quantity;
              const badges = [
                isEaten ? '<span class="eaten-badge">EATEN</span>' : '',
                isPartiallyEaten ? '<span class="partial-badge">PARTIAL</span>' : '',
                isActual && !isEaten ? '<span class="actual-badge">ACTUAL</span>' : ''
              ].join('');

              let qtyDisplay = `${Math.round(qty)} ${esc(item.unit)}`;
              let subDisplay = '';
              if (isPartiallyEaten) {
                qtyDisplay = `${Math.round(remainingQty)} ${esc(item.unit)}`;
                subDisplay = `<span class="result-planned-sub">${Math.round(eatenQty)} / ${Math.round(plannedQty)} ${esc(item.unit)} eaten</span>`;
              } else if (isActual) {
                subDisplay = `<span class="result-planned-sub">planned ${Math.round(item.plannedQuantity)} ${esc(item.unit)}</span>`;
              }

              return `
                <div class="result-ingredient-row ${isActual ? 'is-actual' : ''} ${isEaten ? 'is-eaten' : ''} ${isPartiallyEaten ? 'is-partial' : ''}"
                     role="button"
                     tabindex="0"
                     data-meal-id="${escAttr(item.mealId || meal.id || mealIdx)}"
                     data-ing-id="${escAttr(item.id || item.name)}"
                     data-meal-name="${escAttr(meal.name)}"
                     data-ing-name="${escAttr(item.name)}"
                     data-unit="${escAttr(item.unit)}"
                     data-planned="${plannedQty}"
                     data-eaten="${eatenQty}"
                     data-remaining="${remainingQty}"
                     data-actual="${isActual ? item.actualQuantity : ''}"
                     data-is-actual="${isActual ? 'true' : 'false'}"
                     data-is-eaten="${isEaten ? 'true' : 'false'}"
                     data-is-partial="${isPartiallyEaten ? 'true' : 'false'}"
                     aria-label="${isEaten ? 'Eaten' : (isPartiallyEaten ? 'Partially eaten: ' + Math.round(eatenQty) + '/' + Math.round(plannedQty) : 'Hold to mark eaten')}: ${escAttr(item.name)} in ${escAttr(meal.name)}">
                  <div class="hold-progress" aria-hidden="true">
                    <svg class="hold-progress-svg" preserveAspectRatio="none">
                      <path class="hold-progress-track" fill="none" vector-effect="non-scaling-stroke" />
                      <path class="hold-progress-value" fill="none" vector-effect="non-scaling-stroke" />
                    </svg>
                  </div>
                  <div class="result-ingredient-left">
                    <span class="result-ingredient-name">${esc(item.name)}</span>
                    ${subDisplay}
                  </div>
                  <div class="result-ingredient-right">
                    <div class="result-qty-line">
                      <span class="result-ingredient-qty">${qtyDisplay}</span>
                      ${badges}
                    </div>
                    <span class="result-servings">(${item.servings.toFixed(2)} serv)</span>
                  </div>
                </div>
              `;
            }).join('')
          : '<div class="result-no-items">No ingredients assigned</div>';

        let customGroupHTML = '';
        if (hasCustom) {
          const customRows = assignedCustom.map(cf => {
            const isEstCal = cf.confidence?.calories === 'estimated';
            const isEstPro = cf.confidence?.protein === 'estimated';
            const isEstCarb = cf.confidence?.carbs === 'estimated';
            const isEstFat = cf.confidence?.fat === 'estimated';

            const calStr = cf.calories !== null ? `${isEstCal ? '~' : ''}${Math.round(cf.calories)} kcal` : '—';
            const proStr = cf.protein !== null ? `${isEstPro ? '~' : ''}${cf.protein}P` : '—P';
            const carbStr = cf.carbs !== null ? `${isEstCarb ? '~' : ''}${cf.carbs}C` : '—C';
            const fatStr = cf.fat !== null ? `${isEstFat ? '~' : ''}${cf.fat}F` : '—F';
            const cfFib = parseOptionalNutrient(cf.fiber);
            const cfSod = parseOptionalNutrient(cf.sodium);
            const cfPot = parseOptionalNutrient(cf.potassium);
            const cfMicroStr = (cfFib !== null || cfSod !== null || cfPot !== null)
              ? ` · Fib ${cfFib !== null ? `${formatCleanNutrient(cfFib)}g` : '—'} / Na ${cfSod !== null ? `${formatCleanNutrient(cfSod)}mg` : '—'} / K ${cfPot !== null ? `${formatCleanNutrient(cfPot)}mg` : '—'}`
              : '';

            return `
              <div class="result-ingredient-row is-custom-consumed">
                <div class="result-ingredient-left">
                  <span class="result-ingredient-name">Custom · ${esc(cf.name)}</span>
                  <span class="result-planned-sub">${cf.amount} ${esc(cf.unit)}</span>
                </div>
                <div class="result-ingredient-right">
                  <div class="result-qty-line">
                    <span class="result-ingredient-qty">${calStr}</span>
                    <span class="custom-badge">CUSTOM</span>
                  </div>
                  <span class="result-servings">${proStr} / ${carbStr} / ${fatStr}${cfMicroStr}</span>
                </div>
              </div>
            `;
          }).join('');

          customGroupHTML = `<div class="result-group-header">CONSUMED</div>${customRows}`;
        }

        const fmtMealCal = (val, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${Math.round(val)}`;
        };

        const fmtMealMacro = (val, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${val.toFixed(1)}<span class="unit">g</span>`;
        };

        const fmtMealMicro = (val, unit, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${formatCleanNutrient(val, { decimals: 1 })}<span class="unit">${unit}</span>`;
        };

        const mealHasPartialData = Boolean(
          mealTotals.caloriesUnknown ||
          mealTotals.proteinUnknown ||
          mealTotals.carbsUnknown ||
          mealTotals.fatUnknown ||
          mealTotals.fiberUnknown ||
          mealTotals.sodiumUnknown ||
          mealTotals.potassiumUnknown
        );

        let mealScopeBreakdownHtml = '';
        if (hasCustom) {
          const cfCalSub = mealCf.caloriesUnknown
            ? (mealCf.caloriesHasKnown && mealCf.calories > 0 ? `≥${Math.round(mealCf.calories)}` : '—')
            : `${Math.round(mealCf.calories)}`;
          const optCalSub = typeof mealOpt.calories === 'number' ? Math.round(mealOpt.calories) : 0;
          const remTargetSub = typeof mealRemTarget === 'number' ? Math.round(mealRemTarget) : 0;
          mealScopeBreakdownHtml = `<div class="result-planned-sub result-meal-scope-breakdown">Optimized: ${optCalSub} / ${remTargetSub} kcal · Custom: ${cfCalSub} kcal</div>`;
        }

        return `
          <div class="result-card" data-meal-id="${escAttr(meal.id || mealIdx)}" data-meal-idx="${mealIdx}">
            <div class="result-card-header">
              <span class="result-meal-name">${esc(meal.name)}</span>
              <span class="result-meal-pct">${meal.pct}%</span>
            </div>
            <div class="result-meal-calories">
              <span class="result-cal-actual">${fmtMealCal(mealTotals.calories, mealTotals.caloriesUnknown)}</span>
              <span class="result-cal-target">/ ${Math.round(mealTarget)} kcal</span>
            </div>
            ${mealScopeBreakdownHtml}
            <div class="result-ingredients-list">
              ${optGroupHeader}
              ${itemsHTML}
              ${customGroupHTML}
            </div>
            <div class="result-meal-macros">
              <span class="result-macro-item">
                <span class="lbl">P</span>
                <span class="val">${fmtMealMacro(mealTotals.protein, mealTotals.proteinUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">C</span>
                <span class="val">${fmtMealMacro(mealTotals.carbs, mealTotals.carbsUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">F</span>
                <span class="val">${fmtMealMacro(mealTotals.fat, mealTotals.fatUnknown)}</span>
              </span>
            </div>
            <div class="result-meal-micros"${mealHasPartialData ? ' title="Contains ingredients with missing data"' : ''}>
              <span class="result-micro-item">
                <span class="lbl">Fib</span>
                <span class="val">${fmtMealMicro(mealTotals.fiber, 'g', mealTotals.fiberUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">Na</span>
                <span class="val">${fmtMealMicro(mealTotals.sodium, 'mg', mealTotals.sodiumUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">K</span>
                <span class="val">${fmtMealMicro(mealTotals.potassium, 'mg', mealTotals.potassiumUnknown)}</span>
              </span>
            </div>
          </div>
        `;
      }).join('');


      cardsEl.querySelectorAll('.result-ingredient-row:not(.is-custom-consumed)').forEach(row => {
        bindPressAndHold(row, {
          onComplete: () => {
            const outcome = Optimization.toggleIngredientEaten(row.dataset.mealId, row.dataset.ingId);
            if (outcome.errors && outcome.errors.length > 0) {
              UI.showErrors(outcome.errors);
              return;
            }
            Persistence.save();
            UI.renderResults({ scroll: false });
          }
        });

        const handleOpen = () => {
          const mealId = row.dataset.mealId;
          const ingId = row.dataset.ingId;
          const mealName = row.dataset.mealName;
          const ingName = row.dataset.ingName;
          const unit = row.dataset.unit;
          const plannedQuantity = parseFloat(row.dataset.planned) || 0;
          const actualQuantity = row.dataset.actual !== '' ? parseFloat(row.dataset.actual) : null;
          const isActual = row.dataset.isActual === 'true';

          UI.openActualModal({
            mealId,
            ingId,
            mealName,
            ingName,
            unit,
            plannedQuantity,
            actualQuantity,
            isActual
          });
        };

        row.addEventListener('click', (e) => {
          if (row.dataset.holdConsumed === 'true') {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          handleOpen();
        });
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleOpen();
          }
        });
      });
    }

    // ── Unassigned Custom Foods Result Card ──
    const unassignedEl = document.getElementById('unassigned-custom-cards');
    if (unassignedEl) {
      const unassigned = getUnassignedCustomFoods(state.customFoods, state.meals);
      if (unassigned.length > 0) {
        const unassignedTotals = summarizeCustomFoodTotals(unassigned, { meals: state.meals });
        const unassignedRows = unassigned.map(cf => {
          const isEstCal = cf.confidence?.calories === 'estimated';
          const isEstPro = cf.confidence?.protein === 'estimated';
          const isEstCarb = cf.confidence?.carbs === 'estimated';
          const isEstFat = cf.confidence?.fat === 'estimated';

          const calStr = cf.calories !== null ? `${isEstCal ? '~' : ''}${Math.round(cf.calories)} kcal` : '—';
          const proStr = cf.protein !== null ? `${isEstPro ? '~' : ''}${cf.protein}P` : '—P';
          const carbStr = cf.carbs !== null ? `${isEstCarb ? '~' : ''}${cf.carbs}C` : '—C';
          const fatStr = cf.fat !== null ? `${isEstFat ? '~' : ''}${cf.fat}F` : '—F';

          return `
            <div class="result-ingredient-row is-custom-consumed">
              <div class="result-ingredient-left">
                <span class="result-ingredient-name">Custom · ${esc(cf.name)}</span>
                <span class="result-planned-sub">${cf.amount} ${esc(cf.unit)}</span>
              </div>
              <div class="result-ingredient-right">
                <div class="result-qty-line">
                  <span class="result-ingredient-qty">${calStr}</span>
                  <span class="custom-badge">CUSTOM</span>
                </div>
                <span class="result-servings">${proStr} / ${carbStr} / ${fatStr}</span>
              </div>
            </div>
          `;
        }).join('');

        const fmtUnassignedCal = (val, isUnknown, hasKnown) => {
          if (!hasKnown || val === null || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          return `${isUnknown ? '≥' : ''}${Math.round(val)}`;
        };
        const fmtUnassignedMacro = (val, isUnknown, hasKnown) => {
          if (!hasKnown || val === null || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          return `${isUnknown ? '≥' : ''}${val.toFixed(1)}<span class="unit">g</span>`;
        };
        const fmtUnassignedMicro = (val, unit, isUnknown) => {
          if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
            return '<span class="dim-dash">—</span>';
          }
          const prefix = isUnknown ? '≥' : '';
          return `${prefix}${formatCleanNutrient(val, { decimals: 1 })}<span class="unit">${unit}</span>`;
        };

        unassignedEl.innerHTML = `
          <div class="result-card">
            <div class="result-card-header">
              <span class="result-meal-name">CUSTOM FOODS (UNASSIGNED)</span>
              <span class="result-meal-pct">${unassigned.length} item${unassigned.length > 1 ? 's' : ''}</span>
            </div>
            <div class="result-meal-calories">
              <span class="result-cal-actual">${fmtUnassignedCal(unassignedTotals.calories, unassignedTotals.caloriesUnknown, unassignedTotals.caloriesHasKnown)}</span>
              <span class="result-cal-target">kcal</span>
            </div>
            <div class="result-ingredients-list">
              <div class="result-group-header">CONSUMED</div>
              ${unassignedRows}
            </div>
            <div class="result-meal-macros">
              <span class="result-macro-item">
                <span class="lbl">P</span>
                <span class="val">${fmtUnassignedMacro(unassignedTotals.protein, unassignedTotals.proteinUnknown, unassignedTotals.proteinHasKnown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">C</span>
                <span class="val">${fmtUnassignedMacro(unassignedTotals.carbs, unassignedTotals.carbsUnknown, unassignedTotals.carbsHasKnown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-macro-item">
                <span class="lbl">F</span>
                <span class="val">${fmtUnassignedMacro(unassignedTotals.fat, unassignedTotals.fatUnknown, unassignedTotals.fatHasKnown)}</span>
              </span>
            </div>
            <div class="result-meal-micros">
              <span class="result-micro-item">
                <span class="lbl">Fib</span>
                <span class="val">${fmtUnassignedMicro(unassignedTotals.fiber, 'g', unassignedTotals.fiberUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">Na</span>
                <span class="val">${fmtUnassignedMicro(unassignedTotals.sodium, 'mg', unassignedTotals.sodiumUnknown)}</span>
              </span>
              <span class="result-macro-divider"></span>
              <span class="result-micro-item">
                <span class="lbl">K</span>
                <span class="val">${fmtUnassignedMicro(unassignedTotals.potassium, 'mg', unassignedTotals.potassiumUnknown)}</span>
              </span>
            </div>
          </div>
        `;
      } else {
        unassignedEl.innerHTML = '';
      }
    }

    // Consolidated Consumption Card ("Ate So Far")
    UI.renderConsumptionCard();

    // Consolidated Daily Summary + Deviation
    const hasCanonicalMeals = Boolean(r.mealResults?.some(m => m.optimizedTotals));
    let effectiveTotals = r.combinedTotals || r.totals;
    let effectiveDeviations = r.combinedDeviations || r.deviations;
    let effectiveCfTotals = r.customFoodTotals;

    if (hasCanonicalMeals && Array.isArray(state.customFoods) && r.totals) {
      const optItemsCount = r.mealResults.reduce((sum, m) => sum + (m.items?.length || 0), 0);
      effectiveCfTotals = summarizeCustomFoodTotals(state.customFoods, { meals: state.meals });
      effectiveTotals = combineNutrientTotals(r.totals, effectiveCfTotals, optItemsCount, state.customFoods.length);
      effectiveDeviations = {};
      ['calories', 'protein', 'carbs', 'fat'].forEach(k => {
        const val = effectiveTotals[k];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          effectiveDeviations[k] = { absolute: 0, percentage: 0 };
        } else {
          const absDev = val - (state.targets[k] || 0);
          const pctDev = state.targets[k] > 0 ? (absDev / state.targets[k]) * 100 : 0;
          effectiveDeviations[k] = { absolute: absDev, percentage: pctDev };
        }
      });
    }

    const macroLabels = [
      { key: 'calories', label: 'Calories', unit: 'kcal', round: true },
      { key: 'protein', label: 'Protein', unit: 'g', round: false },
      { key: 'carbs', label: 'Carbs', unit: 'g', round: false },
      { key: 'fat', label: 'Fat', unit: 'g', round: false }
    ];

    const summaryRows = macroLabels.map(m => {
      const rawVal = effectiveTotals[m.key];
      const hasNumeric = typeof rawVal === 'number' && Number.isFinite(rawVal);
      const isUnknown = Boolean(effectiveTotals[`${m.key}Unknown`]);
      const actual = hasNumeric
        ? `${isUnknown ? '≥' : ''}${m.round ? Math.round(rawVal) : rawVal.toFixed(1)}`
        : '—';
      const target = state.targets[m.key];
      const dev = effectiveDeviations[m.key] || { absolute: 0, percentage: 0 };
      const absVal = m.round ? Math.abs(Math.round(dev.absolute)) : Math.abs(dev.absolute).toFixed(1);
      const sign = dev.absolute > 0.001 ? '+' : dev.absolute < -0.001 ? '-' : '';
      const isZero = Math.abs(dev.absolute) < (m.round ? 1 : 0.05);
      const cls = isZero ? 'deviation-zero' : 'deviation-error';
      const pctFormatted = isZero ? '0.0%' : formatPercent(dev.percentage, 1, true);
      const devFormatted = !hasNumeric
        ? '—'
        : (isZero ? `0${m.unit} (0.0%)` : `${sign}${absVal}${m.unit} (${pctFormatted})`);

      return `
        <div class="consolidated-row">
          <span class="macro-name">${m.label}</span>
          <div class="macro-values">
            <span class="macro-actual">${actual}</span>
            <span class="macro-target">/ ${target}${m.unit}</span>
            <span class="macro-slash">/</span>
            <span class="macro-dev ${cls}">${devFormatted}</span>
          </div>
        </div>
      `;
    }).join('');

    const microSummaryDefs = [
      { key: 'fiber', label: 'Dietary Fiber', unit: 'g' },
      { key: 'sodium', label: 'Sodium', unit: 'mg' },
      { key: 'potassium', label: 'Potassium', unit: 'mg' }
    ];

    const microSummaryRows = microSummaryDefs.map(m => {
      const rawVal = effectiveTotals[m.key];
      const isUnknown = Boolean(effectiveTotals[`${m.key}Unknown`]);
      const hasNumeric = typeof rawVal === 'number' && Number.isFinite(rawVal);
      const valHtml = hasNumeric
        ? `${isUnknown ? '≥' : ''}${formatCleanNutrient(rawVal, { decimals: 1 })} ${m.unit}`
        : '—';
      const statusHtml = !hasNumeric
        ? '<span class="macro-target">no data</span>'
        : (isUnknown
          ? '<span class="macro-target micro-partial-tag" title="Contains ingredients with missing data">partial</span>'
          : '<span class="macro-target">complete</span>');

      return `
        <div class="consolidated-row consolidated-micro-row">
          <span class="macro-name">${m.label}</span>
          <div class="macro-values">
            <span class="macro-actual">${valHtml}</span>
            <span class="macro-slash">·</span>
            ${statusHtml}
          </div>
        </div>
      `;
    }).join('');

    const dailySummaryEl = document.getElementById('daily-summary');
    if (dailySummaryEl) {
      const today = getLocalDateString();
      const existingSnapshot = state.intakeHistory && state.intakeHistory[today];
      const isSnapshotted = Boolean(existingSnapshot);
      const snapshotBtnText = isSnapshotted ? 'UPDATE EATEN SNAPSHOT' : 'SNAPSHOT EATEN ITEMS';
      const snapshotItemCount = existingSnapshot?.eatenItemCount ?? null;

      let snapshotKcalDisplay = '—';
      if (existingSnapshot && existingSnapshot.totals) {
        if (typeof existingSnapshot.totals.calories === 'number') {
          const isCalUnknown = Boolean(existingSnapshot.totals.caloriesUnknown);
          const rounded = Math.round(existingSnapshot.totals.calories);
          snapshotKcalDisplay = isCalUnknown ? `≥${rounded} kcal` : `${rounded} kcal`;
        }
      }

      const snapshotBadge = isSnapshotted
        ? `<span class="snapshot-status-badge"${existingSnapshot?.totals?.caloriesUnknown ? ' title="Known subtotal; contains items with unknown calories"' : ''}>Eaten: ${snapshotItemCount !== null ? `${snapshotItemCount} item${snapshotItemCount !== 1 ? 's' : ''} · ` : ''}${snapshotKcalDisplay}</span>`
        : '';

      let breakdownBoxHTML = '';
      if (state.customFoods && state.customFoods.length > 0 && effectiveCfTotals) {
        const cf = effectiveCfTotals;
        const calStr = cf.caloriesUnknown
          ? (cf.caloriesHasKnown && cf.calories > 0 ? `≥${Math.round(cf.calories)} kcal` : '—')
          : `${Math.round(cf.calories)} kcal`;
        const pStr = cf.proteinUnknown ? '—' : `${cf.protein.toFixed(1)}g`;
        const cStr = cf.carbsUnknown ? '—' : `${cf.carbs.toFixed(1)}g`;
        const fStr = cf.fatUnknown ? '—' : `${cf.fat.toFixed(1)}g`;
        const totCalStr = typeof effectiveTotals.calories === 'number'
          ? `${effectiveTotals.caloriesUnknown ? '≥' : ''}${Math.round(effectiveTotals.calories)} kcal`
          : '—';
        const totPStr = typeof effectiveTotals.protein === 'number'
          ? `${effectiveTotals.proteinUnknown ? '≥' : ''}${effectiveTotals.protein.toFixed(1)}P`
          : '—P';
        const totCStr = typeof effectiveTotals.carbs === 'number'
          ? `${effectiveTotals.carbsUnknown ? '≥' : ''}${effectiveTotals.carbs.toFixed(1)}C`
          : '—C';
        const totFStr = typeof effectiveTotals.fat === 'number'
          ? `${effectiveTotals.fatUnknown ? '≥' : ''}${effectiveTotals.fat.toFixed(1)}F`
          : '—F';

        breakdownBoxHTML = `
          <div class="summary-breakdown-box">
            <div class="summary-breakdown-row">
              <span class="summary-breakdown-lbl">TARGET</span>
              <span>${Math.round(state.targets.calories)} kcal | ${Math.round(state.targets.protein)}P | ${Math.round(state.targets.carbs)}C | ${Math.round(state.targets.fat)}F</span>
            </div>
            <div class="summary-breakdown-row">
              <span class="summary-breakdown-lbl">CUSTOM FOODS</span>
              <span>${calStr} | ${pStr}P | ${cStr}C | ${fStr}F</span>
            </div>
            <div class="summary-breakdown-row">
              <span class="summary-breakdown-lbl">OPTIMIZED FOODS</span>
              <span>${Math.round(r.totals.calories)} kcal | ${r.totals.protein.toFixed(1)}P | ${r.totals.carbs.toFixed(1)}C | ${r.totals.fat.toFixed(1)}F</span>
            </div>
            <div class="summary-breakdown-row is-total">
              <span class="summary-breakdown-lbl">TOTAL</span>
              <span>${totCalStr} | ${totPStr} | ${totCStr} | ${totFStr}</span>
            </div>
          </div>
        `;
      }

      dailySummaryEl.innerHTML = `
        <div class="summary-card">
          <div class="summary-header-row">
            <div class="summary-title">Daily Summary</div>
            ${snapshotBadge}
          </div>
          ${breakdownBoxHTML}
          <div class="consolidated-summary-list">
            ${summaryRows}
            ${microSummaryRows}
          </div>
          <div class="summary-actions">
            <button type="button" class="btn btn-sm ${isSnapshotted ? 'btn-update-snapshot' : 'btn-snapshot'}" id="snapshot-intake-btn">
              ${snapshotBtnText}
            </button>
          </div>
        </div>
      `;

      const snapshotBtn = document.getElementById('snapshot-intake-btn');
      if (snapshotBtn) {
        snapshotBtn.addEventListener('click', () => {
          const snapshot = createIntakeSnapshot(state, today);

          // No items to record
          if (!snapshot || snapshot.eatenItemCount === 0) {
            UI._showSnapshotHint(snapshotBtn, 'Mark items as EATEN first (hold an ingredient row) or add custom foods.', 'warn');
            return;
          }

          const res = recordIntakeSnapshot(state.intakeHistory, snapshot);
          if (!res.error) {
            state.intakeHistory = res.intakeHistory;
            Persistence.save();
            UI.renderResults({ scroll: false });
            UI.renderWeightTab();
          } else {
            UI._showSnapshotHint(snapshotBtn, `Snapshot failed: ${res.error}`, 'error');
          }
        });
      }
    }

    // Approximate notice
    const notice = document.getElementById('approx-notice');
    if (notice) {
      if (r.approximate) {
        notice.textContent = 'Approximate nutritional solution: Result deviates from target macros due to ingredient bounds or limits.';
        notice.classList.remove('hidden');
      } else {
        notice.classList.add('hidden');
      }
    }

    // Solver Calculation Debug Log
    const debugContainer = document.getElementById('solver-debug-container');
    if (debugContainer) {
      const debugText = UI.generateSolverDebugLog(state);
      debugContainer.innerHTML = `
        <div class="solver-debug-toggle-wrap">
          <button type="button" class="solver-debug-toggle-btn" id="toggle-solver-debug-btn">SHOW CALCULATION DEBUG LOG</button>
          <pre class="solver-debug-log hidden" id="solver-debug-log">${esc(debugText)}</pre>
        </div>
      `;

      const toggleBtn = document.getElementById('toggle-solver-debug-btn');
      const debugLogEl = document.getElementById('solver-debug-log');
      if (toggleBtn && debugLogEl) {
        toggleBtn.addEventListener('click', () => {
          const isHidden = debugLogEl.classList.toggle('hidden');
          toggleBtn.textContent = isHidden ? 'SHOW CALCULATION DEBUG LOG' : 'HIDE CALCULATION DEBUG LOG';
        });
      }
    }

    section.classList.add('visible');
    if (scroll) {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  },

  renderConsumptionCard() {
    const container = document.getElementById('consumption-container');
    if (!container) return;

    const r = state.result;
    if (!r || !r.mealResults || r.mealResults.length === 0) {
      container.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    const aggregated = aggregateIngredients(r, state.customFoods, state.eatenItems, state.ingredients);
    if (aggregated.length === 0) {
      container.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    const consumption = calculateConsumption(aggregated, state.ateSoFar);
    const remTotals = consumption.remainingTotals;
    const eatTotals = consumption.eatenTotals;

    const rowsHTML = consumption.items.map(item => {
      const roundedRemaining = Math.round(item.remainingAmount || 0);
      const isCompleted = roundedRemaining <= 0;
      const remValFormatted = isCompleted
        ? `<span class="remaining-zero-badge">0 ${esc(item.unit)}</span>`
        : `${roundedRemaining} ${esc(item.unit)}`;

      const customBadge = item.custom ? '<span class="custom-badge">CUSTOM</span>' : '';
      const unplannedBadge = item.unplanned ? '<span class="unplanned-tag">UNPLANNED</span>' : '';

      return `
        <tr class="consumption-row ${isCompleted ? 'is-completed' : ''}" data-food-id="${escAttr(item.foodDefinitionId)}">
          <td class="col-food">
            <span class="consumption-food-name">
              ${esc(item.name)}
              ${customBadge}
              ${unplannedBadge}
            </span>
            <span class="consumption-food-id">ID: ${esc(item.foodDefinitionId)}</span>
          </td>
          <td class="col-planned">
            ${Math.round(item.plannedAmount || 0)} ${esc(item.unit)}
          </td>
          <td class="col-ate">
            <div class="ate-input-cell">
              <input type="number" class="ate-so-far-input"
                     data-food-id="${escAttr(item.foodDefinitionId)}"
                     value="${item.eatenAmount > 0 ? (Math.round(item.eatenAmount * 10) / 10) : ''}"
                     min="0" step="any" placeholder="0" inputmode="decimal"
                     aria-label="Ate so far for ${escAttr(item.name)}" />
              <span class="ate-input-unit">${esc(item.unit)}</span>
              <button type="button" class="btn-apply-eaten" data-food-id="${escAttr(item.foodDefinitionId)}" title="Apply to meal ingredients">Apply</button>
            </div>
          </td>
          <td class="col-remaining">
            ${remValFormatted}
          </td>
        </tr>
      `;
    }).join('');

    const formatBannerMicros = (totalsObj) => {
      const fmtOne = (k, u, lbl) => {
        const v = totalsObj[k];
        const unk = Boolean(totalsObj[`${k}Unknown`]);
        if (v === null || v === undefined || typeof v !== 'number' || !Number.isFinite(v)) {
          return `${lbl}: —`;
        }
        return `${lbl}: ${unk ? '≥' : ''}${formatCleanNutrient(v, { decimals: 1 })}${u}`;
      };
      return `${fmtOne('fiber', 'g', 'Fib')} | ${fmtOne('sodium', 'mg', 'Na')} | ${fmtOne('potassium', 'mg', 'K')}`;
    };

    const formatRemMicroHtml = (val, unit, isUnknown) => {
      if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
        return '<span class="dim-dash">—</span>';
      }
      const prefix = isUnknown ? '≥' : '';
      return `${prefix}${formatCleanNutrient(val, { decimals: 1 })} <span class="unit">${unit}</span>`;
    };

    const consumptionCollapsed = UI.getCollapseState('consumption-container');
    container.innerHTML = `
      <div class="consumption-card${consumptionCollapsed ? ' collapsed' : ''}">
        <div class="consumption-header-row collapsible">
          <div class="consumption-title-wrap">
            <div class="consumption-title">Consolidated Consumption</div>
            <div class="consumption-sub">Track actual food eaten across all meal allocations</div>
          </div>
        </div>

        <div class="consumption-content">
          <div class="consumption-content-inner">
            <div class="remaining-hero-banner">
              <div class="remaining-hero-header">
                <span class="remaining-hero-title">Remaining Today</span>
                <span class="remaining-hero-sub">Eaten: ${Math.round(eatTotals.calories)} kcal | ${eatTotals.protein.toFixed(1)}P | ${eatTotals.carbs.toFixed(1)}C | ${eatTotals.fat.toFixed(1)}F | ${formatBannerMicros(eatTotals)}</span>
              </div>
              <div class="remaining-macro-grid">
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Calories</span>
                  <span class="remaining-macro-val" data-nutrient="calories">${Math.round(remTotals.calories)} <span class="unit">kcal</span></span>
                </div>
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Protein</span>
                  <span class="remaining-macro-val" data-nutrient="protein">${remTotals.protein.toFixed(1)} <span class="unit">g</span></span>
                </div>
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Carbs</span>
                  <span class="remaining-macro-val" data-nutrient="carbs">${remTotals.carbs.toFixed(1)} <span class="unit">g</span></span>
                </div>
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Fat</span>
                  <span class="remaining-macro-val" data-nutrient="fat">${remTotals.fat.toFixed(1)} <span class="unit">g</span></span>
                </div>
              </div>
              <div class="remaining-micro-grid">
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Fiber</span>
                  <span class="remaining-macro-val" data-nutrient="fiber">${formatRemMicroHtml(remTotals.fiber, 'g', remTotals.fiberUnknown)}</span>
                </div>
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Sodium</span>
                  <span class="remaining-macro-val" data-nutrient="sodium">${formatRemMicroHtml(remTotals.sodium, 'mg', remTotals.sodiumUnknown)}</span>
                </div>
                <div class="remaining-macro-pill">
                  <span class="remaining-macro-label">Potassium</span>
                  <span class="remaining-macro-val" data-nutrient="potassium">${formatRemMicroHtml(remTotals.potassium, 'mg', remTotals.potassiumUnknown)}</span>
                </div>
              </div>
            </div>

            <div class="consumption-table-wrap">
              <table class="consumption-table">
                <thead>
                  <tr>
                    <th>Ingredient</th>
                    <th>Planned</th>
                    <th>Ate So Far</th>
                    <th>Remaining</th>
                  </tr>
                </thead>
                <tbody>
                  ${rowsHTML}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    container.classList.remove('hidden');

    // Consumption card collapse toggle
    const consumptionHeader = container.querySelector('.consumption-header-row.collapsible');
    if (consumptionHeader) {
      consumptionHeader.setAttribute('role', 'button');
      consumptionHeader.setAttribute('tabindex', '0');
      consumptionHeader.setAttribute('aria-expanded', consumptionCollapsed ? 'false' : 'true');

      consumptionHeader.addEventListener('click', (e) => {
        // Don't collapse if clicking on an interactive element inside the header
        if (e.target.closest('button, input, select, a')) return;
        UI.toggleSectionCollapse('consumption-container');
      });

      consumptionHeader.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target.closest('button, input, select, a')) return;
          e.preventDefault();
          UI.toggleSectionCollapse('consumption-container');
        }
      });
    }

    container.querySelectorAll('.btn-apply-eaten').forEach(btn => {
      btn.addEventListener('click', function () {
        const foodId = this.dataset.foodId;
        const row = container.querySelector(`.consumption-row[data-food-id="${foodId}"]`);
        const input = row?.querySelector('.ate-so-far-input');
        if (!input) return;
        const val = parseFloat(input.value);
        const totalEaten = (!isNaN(val) && val > 0) ? val : 0;
        Optimization.applyConsolidatedToIngredients(foodId, totalEaten);
        if (!state.ateSoFar) state.ateSoFar = {};
        if (totalEaten > 0) {
          state.ateSoFar[foodId] = totalEaten;
        } else {
          delete state.ateSoFar[foodId];
        }
        Persistence.save();
        UI.renderResults({ scroll: false });
      });
    });

    container.querySelectorAll('.ate-so-far-input').forEach(input => {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          const foodId = this.dataset.foodId;
          const row = container.querySelector(`.consumption-row[data-food-id="${foodId}"]`);
          const applyBtn = row?.querySelector('.btn-apply-eaten');
          applyBtn?.click();
        }
      });
      input.addEventListener('input', function () {
        const foodId = this.dataset.foodId;
        const val = parseFloat(this.value);
        if (!state.ateSoFar) state.ateSoFar = {};
        if (isNaN(val) || val <= 0) {
          delete state.ateSoFar[foodId];
        } else {
          state.ateSoFar[foodId] = val;
        }
        Persistence.save();
        UI.updateConsumptionDisplay(container);
      });
    });
  },

  updateConsumptionDisplay(container) {
    if (!container) container = document.getElementById('consumption-container');
    if (!container || !state.result) return;

    const aggregated = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
    const consumption = calculateConsumption(aggregated, state.ateSoFar);
    const remTotals = consumption.remainingTotals;
    const eatTotals = consumption.eatenTotals;

    const fmtOneBanner = (k, u, lbl) => {
      const v = eatTotals[k];
      const unk = Boolean(eatTotals[`${k}Unknown`]);
      if (v === null || v === undefined || typeof v !== 'number' || !Number.isFinite(v)) {
        return `${lbl}: —`;
      }
      return `${lbl}: ${unk ? '≥' : ''}${formatCleanNutrient(v, { decimals: 1 })}${u}`;
    };

    const bannerSub = container.querySelector('.remaining-hero-sub');
    if (bannerSub) {
      bannerSub.textContent = `Eaten: ${Math.round(eatTotals.calories)} kcal | ${eatTotals.protein.toFixed(1)}P | ${eatTotals.carbs.toFixed(1)}C | ${eatTotals.fat.toFixed(1)}F | ${fmtOneBanner('fiber', 'g', 'Fib')} | ${fmtOneBanner('sodium', 'mg', 'Na')} | ${fmtOneBanner('potassium', 'mg', 'K')}`;
    }
    const setPill = (nutrient, html) => {
      const el = container.querySelector(`.remaining-macro-val[data-nutrient="${nutrient}"]`);
      if (el) el.innerHTML = html;
    };
    const fmtRemMicro = (val, unit, isUnknown) => {
      if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
        return '<span class="dim-dash">—</span>';
      }
      return `${isUnknown ? '≥' : ''}${formatCleanNutrient(val, { decimals: 1 })} <span class="unit">${unit}</span>`;
    };
    const pills = container.querySelectorAll('.remaining-macro-val');
    if (container.querySelector('.remaining-macro-val[data-nutrient]')) {
      setPill('calories', `${Math.round(remTotals.calories)} <span class="unit">kcal</span>`);
      setPill('protein', `${remTotals.protein.toFixed(1)} <span class="unit">g</span>`);
      setPill('carbs', `${remTotals.carbs.toFixed(1)} <span class="unit">g</span>`);
      setPill('fat', `${remTotals.fat.toFixed(1)} <span class="unit">g</span>`);
      setPill('fiber', fmtRemMicro(remTotals.fiber, 'g', remTotals.fiberUnknown));
      setPill('sodium', fmtRemMicro(remTotals.sodium, 'mg', remTotals.sodiumUnknown));
      setPill('potassium', fmtRemMicro(remTotals.potassium, 'mg', remTotals.potassiumUnknown));
    } else if (pills && pills.length === 4) {
      pills[0].innerHTML = `${Math.round(remTotals.calories)} <span class="unit">kcal</span>`;
      pills[1].innerHTML = `${remTotals.protein.toFixed(1)} <span class="unit">g</span>`;
      pills[2].innerHTML = `${remTotals.carbs.toFixed(1)} <span class="unit">g</span>`;
      pills[3].innerHTML = `${remTotals.fat.toFixed(1)} <span class="unit">g</span>`;
    }

    consumption.items.forEach(item => {
      const row = container.querySelector(`.consumption-row[data-food-id="${item.foodDefinitionId}"]`);
      if (row) {
        const roundedRemaining = Math.round(item.remainingAmount || 0);
        const isCompleted = roundedRemaining <= 0;
        row.classList.toggle('is-completed', isCompleted);

        const remTd = row.querySelector('.col-remaining');
        if (remTd) {
          remTd.innerHTML = isCompleted
            ? `<span class="remaining-zero-badge">0 ${esc(item.unit)}</span>`
            : `${roundedRemaining} ${esc(item.unit)}`;
        }
      }
    });
  },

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

    // Target Deviations
    const dispTotals = r.combinedTotals || r.totals;
    const dispDevs = r.combinedDeviations || r.deviations;
    if (dispTotals && dispDevs) {
      lines.push(`---`);
      lines.push(`Target Deviations:`);
      const macros = ['calories', 'protein', 'carbs', 'fat'];
      macros.forEach(m => {
        const tot = dispTotals[m];
        const tgt = state.targets[m];
        const dev = dispDevs[m];
        const unit = m === 'calories' ? 'kcal' : 'g';
        const valStr = typeof tot === 'number'
          ? (m === 'calories' ? Math.round(tot) : tot.toFixed(1))
          : '—';
        const devAbs = dev?.absolute ?? 0;
        const devStr = m === 'calories' ? Math.round(devAbs) : devAbs.toFixed(1);
        const sign = devAbs > 0 ? '+' : '';
        const pctStr = dev?.percentage != null ? formatPercent(dev.percentage, 1, false) : '0.0%';
        lines.push(`  ${m.toUpperCase()}: ${valStr} / ${tgt}${unit} (Δ: ${sign}${devStr}${unit}, ${pctStr})`);
      });
    }

    // Meal Allocation Breakdown
    if (r.mealResults && r.mealResults.length > 0) {
      lines.push(`---`);
      lines.push(`Meal Allocations:`);
      r.mealResults.forEach((m, idx) => {
        const resolved = resolveMealTotals(m, state.customFoods, state.meals);
        const optNames = (m.items || []).map(it => `${it.name} (${Math.round(it.quantity)}${it.unit})`);
        const cfNames = resolved.assignedCustom.map(cf => `Custom: ${cf.name} (${cf.amount} ${cf.unit})`);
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
    lines.push(`  Weights: Calories=${state.weights?.calories ?? 1}, Protein=${state.weights?.protein ?? 1}, Carbs=${state.weights?.carbs ?? 0.5}, Fat=${state.weights?.fat ?? 0.5}, MealAllocation=${state.weights?.mealAllocation ?? 0.2}`);
    lines.push(`  Penalties: Simplicity=${state.penalties?.simplicity ?? 0.0005}, Quantity=${state.penalties?.quantity ?? 0.00001}, BoundaryExcess=${state.penalties?.boundaryExcess ?? 0.002}`);

    return lines.join('\n');
  },


  // ── WEIGHT TAB ──
  renderWeightTab() {
    const today = getLocalDateString();
    const todayDateEl = document.getElementById('weight-today-date');
    if (todayDateEl) {
      const d = new Date();
      todayDateEl.textContent = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }

    const todayWeightRec = state.weightHistory && state.weightHistory[today];
    const weightInput = document.getElementById('daily-weight-input');
    const recordBtn = document.getElementById('record-weight-btn');
    const statusHint = document.getElementById('weight-status-hint');

    if (weightInput && recordBtn) {
      if (todayWeightRec && typeof todayWeightRec.weight === 'number') {
        weightInput.value = todayWeightRec.weight;
        recordBtn.textContent = 'UPDATE';
        if (statusHint) {
          statusHint.innerHTML = `<span class="recorded-tag">Recorded today: <strong>${todayWeightRec.weight} lb</strong></span>`;
        }
      } else {
        if (!weightInput.value) {
          weightInput.placeholder = '184.3';
        }
        recordBtn.textContent = 'RECORD';
        if (statusHint) {
          statusHint.textContent = 'Enter your morning weigh-in';
        }
      }
    }

    // Stats Grid
    const curW = calculateCurrentWeight(state.weightHistory, today);
    const avg7 = calculateMovingAverage(state.weightHistory, 7, today);
    const avg14 = calculateMovingAverage(state.weightHistory, 14, today);
    const trend14 = calculateWeightTrend(state.weightHistory, { windowDays: 14, minObservations: 3, referenceDate: today });
    const trend30 = calculateWeightTrend(state.weightHistory, { windowDays: 30, minObservations: 3, referenceDate: today });
    const trendRate = trend14 ? trend14.ratePerWeek : null;

    const statsGrid = document.getElementById('weight-stats-grid');
    if (statsGrid) {
      const curDisplay = curW !== null ? `${curW.toFixed(1)} <span class="stat-unit">lb</span>` : '<span class="dim-dash">—</span>';
      const avg7Display = avg7 !== null ? `${avg7.toFixed(1)} <span class="stat-unit">lb</span>` : '<span class="dim-dash">—</span>';
      const avg14Display = avg14 !== null ? `${avg14.toFixed(1)} <span class="stat-unit">lb</span>` : '<span class="dim-dash">—</span>';

      let rateDisplay = '<span class="dim-dash">—</span>';
      let rateClass = '';
      if (trendRate !== null) {
        const sign = trendRate > 0.001 ? '+' : '';
        rateDisplay = `${sign}${trendRate.toFixed(2)} <span class="stat-unit">lb/wk</span>`;
        rateClass = trendRate < -0.001 ? 'rate-negative' : trendRate > 0.001 ? 'rate-positive' : '';
      }

      statsGrid.innerHTML = `
        <div class="stat-card">
          <div class="stat-label">CURRENT</div>
          <div class="stat-value">${curDisplay}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">7-DAY AVG</div>
          <div class="stat-value">${avg7Display}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">14-DAY AVG</div>
          <div class="stat-value">${avg14Display}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">14D OBSERVED SLOPE</div>
          <div class="stat-value ${rateClass}">${rateDisplay}</div>
        </div>
      `;
    }

    // Newey-West HAC Uncertainty Card
    const hacCard = document.getElementById('weight-hac-card');
    if (hacCard) {
      if (trend14 !== null) {
        const formatSigned = (v) => {
          if (typeof v !== 'number' || isNaN(v)) return '—';
          const s = Math.abs(v) < 0.0001 ? 0 : v;
          const sign = s > 0.001 ? '+' : s < -0.001 ? '−' : '';
          return `${sign}${Math.abs(s).toFixed(2)}`;
        };

        const formatCi = (ci) => {
          if (!ci) return '—';
          return `${formatSigned(ci.lower)} to ${formatSigned(ci.upper)}`;
        };

        const smallSampleBadge = trend14.isSmallSample
          ? `<span class="hac-diagnostic-tag" id="hac-small-sample-badge">Small-Sample (t-dist)</span>`
          : '';

        let sensitivityHtml = '';
        if (trend14.sensitivity) {
          sensitivityHtml = `
            <div class="hac-sensitivity-panel">
              <div class="hac-sensitivity-header">
                <span class="hac-sensitivity-title">Slope Sensitivity (Leave-One-Out)</span>
              </div>
              <div class="hac-sens-table-wrap">
                <table class="hac-sens-table">
                  <thead>
                    <tr>
                      <th class="sens-th-horizon">Window</th>
                      <th class="sens-th-num">Full (lb/wk)</th>
                      <th class="sens-th-num">w/o Latest</th>
                      <th class="sens-th-num">LOO Range</th>
                      <th class="sens-th-num">Median</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td class="sens-td-horizon">14-Day (n=${trend14.observationCount})</td>
                      <td class="sens-td-num">${formatSigned(trend14.sensitivity.fullSlope)}</td>
                      <td class="sens-td-num">${trend14.sensitivity.withoutLatestSlope !== null ? formatSigned(trend14.sensitivity.withoutLatestSlope) : '—'}</td>
                      <td class="sens-td-num">${formatSigned(trend14.sensitivity.minSlope)} to ${formatSigned(trend14.sensitivity.maxSlope)}</td>
                      <td class="sens-td-num">${formatSigned(trend14.sensitivity.medianSlope)}</td>
                    </tr>
                    ${trend30?.sensitivity ? `
                    <tr>
                      <td class="sens-td-horizon">30-Day (n=${trend30.observationCount})</td>
                      <td class="sens-td-num">${formatSigned(trend30.sensitivity.fullSlope)}</td>
                      <td class="sens-td-num">${trend30.sensitivity.withoutLatestSlope !== null ? formatSigned(trend30.sensitivity.withoutLatestSlope) : '—'}</td>
                      <td class="sens-td-num">${formatSigned(trend30.sensitivity.minSlope)} to ${formatSigned(trend30.sensitivity.maxSlope)}</td>
                      <td class="sens-td-num">${formatSigned(trend30.sensitivity.medianSlope)}</td>
                    </tr>
                    ` : ''}
                  </tbody>
                </table>
              </div>
              ${trend14.sensitivity.mostInfluential ? `
                <div class="hac-influential-note">
                  <span class="influential-prefix">Observation shifting 14D slope most:</span>
                  <span>${trend14.sensitivity.mostInfluential.date || `obs #${trend14.sensitivity.mostInfluential.index + 1}`} (${trend14.sensitivity.mostInfluential.weight.toFixed(1)} lb) — shifts slope to ${formatSigned(trend14.sensitivity.mostInfluential.slope)} lb/wk (Δ ${formatSigned(trend14.sensitivity.mostInfluential.deltaSlope)} lb/wk).</span>
                </div>
              ` : ''}
            </div>
          `;
        }

        hacCard.innerHTML = `
          <div class="hac-card-header">
            <div class="hac-title-wrap">
              <span class="hac-title">HAC UNCERTAINTY &amp; SENSITIVITY</span>
              ${smallSampleBadge}
            </div>
            <div class="hac-meta-badge">Student's t (df = n − 2)</div>
          </div>

          <!-- PRIMARY HORIZON: 14-DAY OBSERVED WEIGHT SLOPE -->
          <div class="hac-horizon-card primary-horizon">
            <div class="hac-horizon-header">
              <div class="hac-horizon-title-group">
                <span class="hac-horizon-badge">PRIMARY</span>
                <span class="hac-horizon-title">14-Day Observed Weight Slope</span>
              </div>
              <div class="hac-horizon-slope">${formatSigned(trend14.ratePerWeek)} <span class="stat-unit">lb/wk</span></div>
            </div>
            <div class="hac-horizon-substats">
              <div class="hac-horizon-subitem">
                <span class="subitem-label">HAC SE:</span>
                <span class="subitem-val">${trend14.standardErrorPerWeek.toFixed(2)} lb/wk</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">95% CI:</span>
                <span class="subitem-val">${formatCi(trend14.confidenceInterval95)} lb/wk</span>
              </div>
              <div class="hac-horizon-subitem hac-subitem-spec">
                <span class="subitem-label">Specs:</span>
                <span class="subitem-val">n = ${trend14.observationCount} · L = ${trend14.bandwidth} · df = ${trend14.degreesOfFreedom} (t<sub>crit</sub> = ${trend14.hac.tCritical.toFixed(3)})</span>
              </div>
            </div>
          </div>

          <!-- SECONDARY HORIZON: 30-DAY OBSERVED WEIGHT SLOPE -->
          ${trend30 !== null ? `
          <div class="hac-horizon-card secondary-horizon">
            <div class="hac-horizon-header">
              <div class="hac-horizon-title-group">
                <span class="hac-horizon-badge secondary">EXTENDED</span>
                <span class="hac-horizon-title">30-Day Observed Weight Slope</span>
              </div>
              <div class="hac-horizon-slope">${formatSigned(trend30.ratePerWeek)} <span class="stat-unit">lb/wk</span></div>
            </div>
            <div class="hac-horizon-substats">
              <div class="hac-horizon-subitem">
                <span class="subitem-label">HAC SE:</span>
                <span class="subitem-val">${trend30.standardErrorPerWeek.toFixed(2)} lb/wk</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">95% CI:</span>
                <span class="subitem-val">${formatCi(trend30.confidenceInterval95)} lb/wk</span>
              </div>
              <div class="hac-horizon-subitem hac-subitem-spec">
                <span class="subitem-label">Specs:</span>
                <span class="subitem-val">n = ${trend30.observationCount} · L = ${trend30.bandwidth} · df = ${trend30.degreesOfFreedom} (t<sub>crit</sub> = ${trend30.hac.tCritical.toFixed(3)})</span>
              </div>
            </div>
          </div>
          ` : ''}

          ${sensitivityHtml}

          <div class="hac-footnote">
            Estimating statistical slope of observed scale weight, not biological tissue accretion. Scale weight contains short-term fluid and glycogen shifts.
          </div>
        `;
      } else {
        const obsInWindow = getWeightObservations(state.weightHistory, 14, today);
        hacCard.innerHTML = `
          <div class="hac-empty-notice">
            <span class="hac-empty-title">NEWEY-WEST UNCERTAINTY UNAVAILABLE</span>
            <span class="hac-empty-desc">${obsInWindow.length} observation${obsInWindow.length === 1 ? '' : 's'} recorded. Minimum 3 observations required for linear regression and HAC uncertainty.</span>
          </div>
        `;
      }
    }

    // ── NUTRITIONAL TREND SUMMARY (HERO LAYOUT) ──
    const nutritionHeroContainer = document.getElementById('nutrition-hero-container');
    if (nutritionHeroContainer) {
      const selector = document.getElementById('nutrition-window-selector');
      if (selector && !selector.dataset.bound) {
        selector.dataset.bound = 'true';
        selector.addEventListener('click', (e) => {
          const btn = e.target.closest('.nutrition-window-pill');
          if (!btn) return;
          const days = parseInt(btn.getAttribute('data-days'), 10);
          if (!isNaN(days) && days !== activeNutritionWindowDays) {
            activeNutritionWindowDays = days;
            UI.renderWeightTab();
          }
        });
      }

      const pills = document.querySelectorAll('.nutrition-window-pill');
      pills.forEach(pill => {
        const days = parseInt(pill.getAttribute('data-days'), 10);
        pill.classList.toggle('active', days === activeNutritionWindowDays);
      });

      const intakeStats = calculateIntakeStats(
        state.intakeHistory,
        activeNutritionWindowDays,
        today,
        state.targets
      );

      const formatNutrient = (key, stat, unit) => {
        const isKcal = key === 'calories';
        const fmt = (v) => (v !== null && typeof v === 'number'
          ? (isKcal ? Math.round(v).toLocaleString() : v.toFixed(1))
          : '<span class="dim-dash">—</span>');

        const meanDisplay = stat.mean !== null
          ? `${fmt(stat.mean)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const sdDisplay = stat.sd !== null
          ? `±${isKcal ? Math.round(stat.sd).toLocaleString() : stat.sd.toFixed(1)}`
          : '<span class="dim-dash">—</span>';

        const medianDisplay = stat.median !== null
          ? `${fmt(stat.median)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const minDisplay = stat.min !== null ? fmt(stat.min) : '—';
        const maxDisplay = stat.max !== null ? fmt(stat.max) : '—';
        const rangeDisplay = (stat.min !== null && stat.max !== null)
          ? `${minDisplay}–${maxDisplay} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const targetDisplay = stat.target !== null
          ? `${fmt(stat.target)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const diffDisplay = stat.difference !== null
          ? `${stat.difference > 0 ? '+' : ''}${fmt(stat.difference)} <span class="stat-unit">${unit}</span>`
          : '<span class="dim-dash">—</span>';

        const pctDiffDisplay = stat.percentDifference !== null
          ? formatPercent(stat.percentDifference, 1, true)
          : '<span class="dim-dash">—</span>';

        return {
          meanDisplay,
          sdDisplay,
          medianDisplay,
          rangeDisplay,
          targetDisplay,
          diffDisplay,
          pctDiffDisplay,
          n: stat.n
        };
      };

      if (!intakeStats || intakeStats.distinctDays === 0) {
        nutritionHeroContainer.innerHTML = `
          <div class="nutrition-hero-card nutrition-empty-card">
            <div class="nutrition-hero-header">
              <span class="nutrition-hero-label">AVERAGE DAILY CALORIES</span>
              <span class="nutrition-days-badge">${activeNutritionWindowDays}-day window · 0 logged days</span>
            </div>
            <div class="nutrition-hero-val"><span class="dim-dash">—</span></div>
            <div class="nutrition-hero-empty-msg">No intake snapshots in this period</div>
            <div class="nutrition-hero-empty-hint">Record a snapshot from the Solver tab.</div>
          </div>
          <div class="nutrition-macro-grid">
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">CARBS</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
              <div class="macro-sub-meta"><span class="dim-dash">—</span></div>
              <div class="macro-sub-pct"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">FAT</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
              <div class="macro-sub-meta"><span class="dim-dash">—</span></div>
              <div class="macro-sub-pct"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">PROTEIN</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
              <div class="macro-sub-meta"><span class="dim-dash">—</span></div>
              <div class="macro-sub-pct"><span class="dim-dash">—</span></div>
            </div>
          </div>
          <div class="nutrition-macro-grid nutrition-micro-grid">
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">DIETARY FIBER</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">SODIUM</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
            </div>
            <div class="stat-card nutrition-macro-card">
              <div class="stat-label">POTASSIUM</div>
              <div class="stat-value"><span class="dim-dash">—</span></div>
            </div>
          </div>
        `;
      } else {
        const cal = formatNutrient('calories', intakeStats.calories, 'kcal');
        const carbs = formatNutrient('carbs', intakeStats.carbs, 'g');
        const fat = formatNutrient('fat', intakeStats.fat, 'g');
        const pro = formatNutrient('protein', intakeStats.protein, 'g');
        const fib = formatNutrient('fiber', intakeStats.fiber, 'g');
        const sod = formatNutrient('sodium', intakeStats.sodium, 'mg');
        const pot = formatNutrient('potassium', intakeStats.potassium, 'mg');

        let targetBadgeHtml = '';
        if (intakeStats.calories.mean !== null && intakeStats.calories.target !== null) {
          const diff = Math.round(intakeStats.calories.difference);
          const targetVal = Math.round(intakeStats.calories.target).toLocaleString();
          const sign = diff > 0 ? '+' : '';
          const diffClass = Math.abs(diff) <= 15 ? 'target-match' : (diff > 0 ? 'target-over' : 'target-under');
          const pctStr = intakeStats.calories.percentDifference !== null
            ? ` (${formatPercent(intakeStats.calories.percentDifference, 1, true)})`
            : '';
          const label = diff === 0
            ? `On Target (${targetVal})`
            : `${sign}${diff} kcal${pctStr} vs target (${targetVal})`;
          targetBadgeHtml = `<span class="target-diff-pill ${diffClass}">${label}</span>`;
        }

        const avgCarbs = intakeStats.carbs.mean;
        const avgFat = intakeStats.fat.mean;
        const avgProtein = intakeStats.protein.mean;

        const carbKcal = avgCarbs !== null ? avgCarbs * 4 : null;
        const fatKcal = avgFat !== null ? avgFat * 9 : null;
        const proteinKcal = avgProtein !== null ? avgProtein * 4 : null;

        const carbsKcalDisplay = carbKcal !== null ? `${Math.round(carbKcal).toLocaleString()} <span class="stat-unit">kcal</span>` : '<span class="dim-dash">—</span>';
        const fatKcalDisplay = fatKcal !== null ? `${Math.round(fatKcal).toLocaleString()} <span class="stat-unit">kcal</span>` : '<span class="dim-dash">—</span>';
        const proteinKcalDisplay = proteinKcal !== null ? `${Math.round(proteinKcal).toLocaleString()} <span class="stat-unit">kcal</span>` : '<span class="dim-dash">—</span>';

        let carbsPctDisplay = '<span class="dim-dash">—</span>';
        let fatPctDisplay = '<span class="dim-dash">—</span>';
        let proteinPctDisplay = '<span class="dim-dash">—</span>';
        let macroBarHtml = '';

        const allMacrosKnown = carbKcal !== null && fatKcal !== null && proteinKcal !== null;
        const anyMacroKnown = carbKcal !== null || fatKcal !== null || proteinKcal !== null;

        if (allMacrosKnown) {
          const totalMacroKcal = carbKcal + fatKcal + proteinKcal;
          if (totalMacroKcal > 0) {
            const carbPct = (carbKcal / totalMacroKcal) * 100;
            const fatPct = (fatKcal / totalMacroKcal) * 100;
            const proPct = (proteinKcal / totalMacroKcal) * 100;

            carbsPctDisplay = formatPercent(carbPct, 1, false);
            fatPctDisplay = formatPercent(fatPct, 1, false);
            proteinPctDisplay = formatPercent(proPct, 1, false);

            macroBarHtml = `
              <div class="macro-split-bar" role="progressbar" aria-label="Macro distribution" title="Carbs ${formatPercent(carbPct, 1, false)}, Fat ${formatPercent(fatPct, 1, false)}, Protein ${formatPercent(proPct, 1, false)}">
                <div class="macro-bar-seg seg-carbs" style="width: ${carbPct}%;"></div>
                <div class="macro-bar-seg seg-fat" style="width: ${fatPct}%;"></div>
                <div class="macro-bar-seg seg-protein" style="width: ${proPct}%;"></div>
              </div>
            `;
          }
        } else if (anyMacroKnown) {
          macroBarHtml = `
            <div class="macro-split-incomplete">Macro distribution incomplete (missing nutrient observations)</div>
          `;
        }

        const calSdBadgeHtml = intakeStats.calories.sd !== null
          ? `<span class="stat-sd-tag">SD ${cal.sdDisplay}</span>`
          : '';

        let energyHeuristicHtml = '';
        if (intakeStats.calories.mean !== null && intakeStats.calories.target !== null) {
          const deltaE = intakeStats.calories.difference;
          const deltaWEnergy = (7 * deltaE) / 3500;
          const signW = deltaWEnergy > 0.001 ? '+' : deltaWEnergy < -0.001 ? '−' : '';
          energyHeuristicHtml = `
            <div class="nutrition-energy-heuristic">
              <span class="heuristic-tag">Rough energy-balance heuristic:</span>
              <span class="heuristic-val">${signW}${Math.abs(deltaWEnergy).toFixed(2)} lb/week</span>
              <span class="heuristic-note">(theoretical 3,500 kcal/lb equivalence; not an estimate of actual tissue gain)</span>
            </div>
          `;
        }

        nutritionHeroContainer.innerHTML = `
          <!-- HERO CALORIES CARD -->
          <div class="nutrition-hero-card">
            <div class="nutrition-hero-header">
              <span class="nutrition-hero-label">AVERAGE DAILY CALORIES</span>
              <span class="nutrition-days-badge">${activeNutritionWindowDays}-day window · ${intakeStats.distinctDays} logged day${intakeStats.distinctDays === 1 ? '' : 's'}</span>
            </div>
            <div class="nutrition-hero-primary-row">
              <div class="nutrition-hero-val-wrap">
                <div class="nutrition-hero-val">${cal.meanDisplay} <span class="hero-unit">/day</span></div>
                ${calSdBadgeHtml}
              </div>
              ${targetBadgeHtml}
            </div>

            <div class="nutrition-hero-substats">
              <div class="hero-substat">
                <span class="substat-label">MEDIAN</span>
                <span class="substat-val">${cal.medianDisplay}</span>
              </div>
              <div class="hero-substat">
                <span class="substat-label">MIN – MAX</span>
                <span class="substat-val">${cal.rangeDisplay}</span>
              </div>
              <div class="hero-substat">
                <span class="substat-label">AVG % DIFF</span>
                <span class="substat-val">${cal.pctDiffDisplay}</span>
              </div>
              <div class="hero-substat">
                <span class="substat-label">OBS</span>
                <span class="substat-val">n = ${cal.n}</span>
              </div>
            </div>

            ${macroBarHtml}
            ${energyHeuristicHtml}
          </div>

          <!-- 3 MACRO CARDS UNDER HERO (CARBS, FAT, PROTEIN) -->
          <div class="nutrition-macro-grid">
            <!-- 1. CARBS -->
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">CARBS</span>
                <span class="macro-sd-tag">${carbs.sdDisplay}</span>
              </div>
              <div class="stat-value">${carbs.meanDisplay}</div>
              <div class="macro-sub-meta">${carbsKcalDisplay}</div>
              <div class="macro-sub-pct">${carbsPctDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${carbs.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${carbs.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">% DIFF</span>
                  <span class="substat-val">${carbs.pctDiffDisplay}</span>
                </div>
              </div>
            </div>

            <!-- 2. FAT -->
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">FAT</span>
                <span class="macro-sd-tag">${fat.sdDisplay}</span>
              </div>
              <div class="stat-value">${fat.meanDisplay}</div>
              <div class="macro-sub-meta">${fatKcalDisplay}</div>
              <div class="macro-sub-pct">${fatPctDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${fat.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${fat.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">% DIFF</span>
                  <span class="substat-val">${fat.pctDiffDisplay}</span>
                </div>
              </div>
            </div>

            <!-- 3. PROTEIN -->
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">PROTEIN</span>
                <span class="macro-sd-tag">${pro.sdDisplay}</span>
              </div>
              <div class="stat-value">${pro.meanDisplay}</div>
              <div class="macro-sub-meta">${proteinKcalDisplay}</div>
              <div class="macro-sub-pct">${proteinPctDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${pro.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${pro.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">% DIFF</span>
                  <span class="substat-val">${pro.pctDiffDisplay}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 3 MICRONUTRIENT CARDS (FIBER, SODIUM, POTASSIUM) -->
          <div class="nutrition-macro-grid nutrition-micro-grid">
            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">DIETARY FIBER</span>
                <span class="macro-sd-tag">${fib.sdDisplay}</span>
              </div>
              <div class="stat-value">${fib.meanDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${fib.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${fib.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">OBS</span>
                  <span class="substat-val">n = ${fib.n}</span>
                </div>
              </div>
            </div>

            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">SODIUM</span>
                <span class="macro-sd-tag">${sod.sdDisplay}</span>
              </div>
              <div class="stat-value">${sod.meanDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${sod.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${sod.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">OBS</span>
                  <span class="substat-val">n = ${sod.n}</span>
                </div>
              </div>
            </div>

            <div class="stat-card nutrition-macro-card">
              <div class="macro-card-header">
                <span class="stat-label">POTASSIUM</span>
                <span class="macro-sd-tag">${pot.sdDisplay}</span>
              </div>
              <div class="stat-value">${pot.meanDisplay}</div>
              <div class="macro-card-substats">
                <div class="macro-stat-row">
                  <span class="substat-label">MED</span>
                  <span class="substat-val">${pot.medianDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">RANGE</span>
                  <span class="substat-val">${pot.rangeDisplay}</span>
                </div>
                <div class="macro-stat-row">
                  <span class="substat-label">OBS</span>
                  <span class="substat-val">n = ${pot.n}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- COMPACT LONGITUDINAL STATISTICAL BREAKDOWN TABLE -->
          <div class="card nutrition-breakdown-card">
            <div class="nutrition-breakdown-header">
              <span class="nutrition-breakdown-title">STATISTICAL BREAKDOWN</span>
              <span class="history-count-badge">${activeNutritionWindowDays}-day window · ${intakeStats.distinctDays} logged day${intakeStats.distinctDays === 1 ? '' : 's'}</span>
            </div>
            <div class="table-responsive">
              <table class="history-table nutrition-table">
                <thead>
                  <tr>
                    <th class="col-metric">METRIC</th>
                    <th class="col-mean">MEAN</th>
                    <th class="col-sd">SD (±)</th>
                    <th class="col-median">MEDIAN</th>
                    <th class="col-range">MIN – MAX</th>
                    <th class="col-target">TARGET</th>
                    <th class="col-diff">% DIFF</th>
                    <th class="col-n">N</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td class="col-metric">CALORIES</td>
                    <td class="col-mean">${cal.meanDisplay}</td>
                    <td class="col-sd">${cal.sdDisplay}</td>
                    <td class="col-median">${cal.medianDisplay}</td>
                    <td class="col-range">${cal.rangeDisplay}</td>
                    <td class="col-target">${cal.targetDisplay}</td>
                    <td class="col-diff">${cal.pctDiffDisplay}</td>
                    <td class="col-n">${cal.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">CARBS</td>
                    <td class="col-mean">${carbs.meanDisplay}</td>
                    <td class="col-sd">${carbs.sdDisplay}</td>
                    <td class="col-median">${carbs.medianDisplay}</td>
                    <td class="col-range">${carbs.rangeDisplay}</td>
                    <td class="col-target">${carbs.targetDisplay}</td>
                    <td class="col-diff">${carbs.pctDiffDisplay}</td>
                    <td class="col-n">${carbs.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">FAT</td>
                    <td class="col-mean">${fat.meanDisplay}</td>
                    <td class="col-sd">${fat.sdDisplay}</td>
                    <td class="col-median">${fat.medianDisplay}</td>
                    <td class="col-range">${fat.rangeDisplay}</td>
                    <td class="col-target">${fat.targetDisplay}</td>
                    <td class="col-diff">${fat.pctDiffDisplay}</td>
                    <td class="col-n">${fat.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">PROTEIN</td>
                    <td class="col-mean">${pro.meanDisplay}</td>
                    <td class="col-sd">${pro.sdDisplay}</td>
                    <td class="col-median">${pro.medianDisplay}</td>
                    <td class="col-range">${pro.rangeDisplay}</td>
                    <td class="col-target">${pro.targetDisplay}</td>
                    <td class="col-diff">${pro.pctDiffDisplay}</td>
                    <td class="col-n">${pro.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">FIBER</td>
                    <td class="col-mean">${fib.meanDisplay}</td>
                    <td class="col-sd">${fib.sdDisplay}</td>
                    <td class="col-median">${fib.medianDisplay}</td>
                    <td class="col-range">${fib.rangeDisplay}</td>
                    <td class="col-target">${fib.targetDisplay}</td>
                    <td class="col-diff">${fib.pctDiffDisplay}</td>
                    <td class="col-n">${fib.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">SODIUM</td>
                    <td class="col-mean">${sod.meanDisplay}</td>
                    <td class="col-sd">${sod.sdDisplay}</td>
                    <td class="col-median">${sod.medianDisplay}</td>
                    <td class="col-range">${sod.rangeDisplay}</td>
                    <td class="col-target">${sod.targetDisplay}</td>
                    <td class="col-diff">${sod.pctDiffDisplay}</td>
                    <td class="col-n">${sod.n}</td>
                  </tr>
                  <tr>
                    <td class="col-metric">POTASSIUM</td>
                    <td class="col-mean">${pot.meanDisplay}</td>
                    <td class="col-sd">${pot.sdDisplay}</td>
                    <td class="col-median">${pot.medianDisplay}</td>
                    <td class="col-range">${pot.rangeDisplay}</td>
                    <td class="col-target">${pot.targetDisplay}</td>
                    <td class="col-diff">${pot.pctDiffDisplay}</td>
                    <td class="col-n">${pot.n}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        `;
      }
    }

    // Longitudinal History Table (Outer Join)
    const rows = getCombinedHistoryRows(state.weightHistory, state.intakeHistory);
    const countBadge = document.getElementById('history-count-badge');
    if (countBadge) {
      countBadge.textContent = `${rows.length} ${rows.length === 1 ? 'day' : 'days'}`;
    }

    const tableContainer = document.getElementById('history-table-container');
    if (tableContainer) {
      if (rows.length === 0) {
        tableContainer.innerHTML = '<div class="history-empty">No historical weight or intake records logged yet.</div>';
      } else {
        const tableRows = rows.map(r => {
          const wStr = r.hasWeight ? `${r.weight.toFixed(1)}` : '<span class="dim-dash">—</span>';
          const calStr = r.hasIntake ? (typeof r.calories === 'number' ? `${Math.round(r.calories)}` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const proStr = r.hasIntake ? (typeof r.protein === 'number' ? `${r.protein.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const carbStr = r.hasIntake ? (typeof r.carbs === 'number' ? `${r.carbs.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const fatStr = r.hasIntake ? (typeof r.fat === 'number' ? `${r.fat.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const fibStr = r.hasIntake ? (typeof r.fiber === 'number' ? `${r.fiberUnknown ? '≥' : ''}${r.fiber.toFixed(1)}g` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const naStr = r.hasIntake ? (typeof r.sodium === 'number' ? `${r.sodiumUnknown ? '≥' : ''}${formatCleanNutrient(r.sodium, { decimals: 1 })}mg` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';
          const kStr = r.hasIntake ? (typeof r.potassium === 'number' ? `${r.potassiumUnknown ? '≥' : ''}${formatCleanNutrient(r.potassium, { decimals: 1 })}mg` : '<span class="dim-dash">—</span>') : '<span class="dim-dash">—</span>';

          const parts = r.date.split('-');
          const displayDate = parts.length === 3 ? `${parts[1]}/${parts[2]}/${parts[0].slice(2)}` : r.date;

          return `
            <tr>
              <td class="col-date">${esc(displayDate)}</td>
              <td class="col-weight">${wStr}</td>
              <td class="col-kcal">${calStr}</td>
              <td class="col-protein">${proStr}</td>
              <td class="col-carbs">${carbStr}</td>
              <td class="col-fat">${fatStr}</td>
              <td class="col-fiber">${fibStr}</td>
              <td class="col-sodium">${naStr}</td>
              <td class="col-potassium">${kStr}</td>
            </tr>
          `;
        }).join('');

        tableContainer.innerHTML = `
          <table class="history-table">
            <thead>
              <tr>
                <th class="col-date">DATE</th>
                <th class="col-weight">WEIGHT (lb)</th>
                <th class="col-kcal">KCAL</th>
                <th class="col-protein">PROTEIN</th>
                <th class="col-carbs">CARBS</th>
                <th class="col-fat">FAT</th>
                <th class="col-fiber">FIBER</th>
                <th class="col-sodium">SODIUM</th>
                <th class="col-potassium">POTASSIUM</th>
              </tr>
            </thead>
            <tbody>
              ${tableRows}
            </tbody>
          </table>
        `;
      }
    }
  },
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
    const debugContainer = document.getElementById('solver-debug-container');
    if (debugContainer) debugContainer.innerHTML = '';
    const consumptionContainer = document.getElementById('consumption-container');
    if (consumptionContainer) {
      consumptionContainer.classList.add('hidden');
      consumptionContainer.innerHTML = '';
    }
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

  async runRecommendationAnalysis() {
    if (UI._analysisRunning) return;
    UI._analysisRunning = true;

    const statusBadge = document.getElementById('recommend-status-badge');
    const analyzeBtn = document.getElementById('analyze-recommend-btn');
    if (statusBadge) statusBadge.textContent = 'ANALYZING...';
    if (analyzeBtn) analyzeBtn.disabled = true;

    const logLines = [];
    const t0 = performance.now();

    try {
      const outcome = await getRecommendationsAsync(state, {
        limit: 10,
        groceryLimit: 5,
        onProgress(done, total) {
          if (statusBadge) statusBadge.textContent = `${done}/${total}`;
        }
      });

      const elapsed = (performance.now() - t0).toFixed(1);

      logLines.push(`══════════════════════════════════════════════════════════════`);
      logLines.push(` RECOMMENDATION OPTIMIZATION CASCADE AUDIT TRAIL              `);
      logLines.push(`══════════════════════════════════════════════════════════════\n`);
      logLines.push(`[1] BASELINE STATE & OPTIMIZATION CONTEXT:`);
      logLines.push(`    State Fingerprint: ${outcome.stateFingerprint}`);
      logLines.push(`    Baseline Feasibility: ${outcome.baselineSummary.feasible ? 'FEASIBLE' : 'INFEASIBLE'}`);
      logLines.push(`    Baseline Objective (J_B): ${outcome.baselineSummary.objective?.toFixed(6) ?? 'N/A'}`);
      if (outcome.baselineSummary.totals) {
        const t = outcome.baselineSummary.totals;
        const tgts = state.targets || { calories: 2000, protein: 150, carbs: 200, fat: 60 };
        logLines.push(`    Current Totals:  kcal=${Math.round(t.calories || 0)} | P=${(t.protein || 0).toFixed(1)}g | C=${(t.carbs || 0).toFixed(1)}g | F=${(t.fat || 0).toFixed(1)}g`);
        logLines.push(`    Target Totals:   kcal=${tgts.calories} | P=${tgts.protein}g | C=${tgts.carbs}g | F=${tgts.fat}g`);
      }
      if (outcome.baselineSummary.deviations) {
        const d = outcome.baselineSummary.deviations;
        logLines.push(`    Macro Deviations: kcal=${d.calories?.absolute?.toFixed(1)} | P=${d.protein?.absolute?.toFixed(1)}g | C=${d.carbs?.absolute?.toFixed(1)}g | F=${d.fat?.absolute?.toFixed(1)}g`);
      }

      logLines.push(`\n[2] PIPELINE EXECUTION SUMMARY:`);
      logLines.push(`    Stage 1 Candidates Generated: ${outcome.auditTrail?.stage1Candidates ?? outcome.candidatesEvaluated ?? '0'}`);
      logLines.push(`    Stage 2 Continuous LP Evaluated: ${outcome.auditTrail?.stage2LPEvaluated ?? '0'}`);
      logLines.push(`    Stage 2 Provably Pruned (ΔJ_max < ε): ${outcome.auditTrail?.stage2BoundPruned ?? '0'}`);
      logLines.push(`    Stage 3 Exact MILP Solves: ${outcome.auditTrail?.stage3ExactSolved ?? '0'}`);
      logLines.push(`    Plan Adjustments Found: ${outcome.planAdjustments?.length ?? 0}`);
      logLines.push(`    Grocery Stocking Items: ${outcome.groceryRecommendations?.length ?? 0}`);
      logLines.push(`    Cascade Execution Time: ${elapsed} ms`);

      logLines.push(`\n[3] GROCERY STOCKING RECOMMENDATIONS (Future Flexibility & Store Shopping):`);
      if (outcome.groceryRecommendations && outcome.groceryRecommendations.length > 0) {
        outcome.groceryRecommendations.forEach((g, i) => {
          logLines.push(`    #${i + 1} [${g.roleLabel || g.role}] ${g.ingredientName} (Score: ${g.score}/100, ${g.urgencyLabel})`);
          logLines.push(`        Metrics: Marginal=${g.metrics?.marginalValue ?? '-'} (${g.metrics?.marginalSource || 'heur'}) | Complement=${g.metrics?.complementarity ?? '-'} | Redundancy=${g.metrics?.macroRedundancy ?? g.metrics?.redundancy ?? '-'}`);
          if (g.reasons?.length > 0) {
            logLines.push(`        Reasons: ${g.reasons.join(' | ')}`);
          }
        });
      } else {
        logLines.push(`    (No grocery recommendations generated)`);
      }

      logLines.push(`\n[4] PLAN ADJUSTMENTS (Today's Active Plan Counterfactuals):`);
      if (outcome.planAdjustments && outcome.planAdjustments.length > 0) {
        outcome.planAdjustments.forEach((r, i) => {
          logLines.push(`    #${i + 1} [${r.type}] ${r.label}`);
          logLines.push(`        Raw ΔJ = +${r.objectiveImprovement.toFixed(6)} | Visual Score: ${Math.round(r.normalizedScore * 100)}% (tanh mapped)`);
          if (typeof r.lowerBound === 'number') {
            const gapPct = formatPercent((r.integralityGapRel || 0) * 100, 2, false);
            logLines.push(`        LP Bound (J_LP*): ${r.lowerBound.toFixed(6)} | Integrality Gap: ${(r.integralityGapAbs || 0).toFixed(6)} (${gapPct})`);
          }
          logLines.push(`        Macro Deltas: ΔCal=${(r.calorieImprovement || 0).toFixed(1)} kcal, ΔP=${(r.proteinImprovement || 0).toFixed(1)}g, ΔC=${(r.carbImprovement || 0).toFixed(1)}g, ΔF=${(r.fatImprovement || 0).toFixed(1)}g`);
          logLines.push(`        Ingredient Used: ${r.ingredientUsed} | Meals Improved: ${r.mealsImproved}`);
        });
      } else {
        logLines.push(`    (No eligible plan adjustments found for today's solve)`);
      }

      logLines.push(`\n[5] DECISION EXPLANATIONS:`);
      logLines.push(`    WHY DID THE TOP PLAN ADJUSTMENT WIN?`);
      logLines.push(`      ${outcome.auditTrail?.winnerExplanation || 'No winning recommendation.'}`);

      logLines.push(`\n    WHY WERE THE ALTERNATIVES REJECTED / RANKED LOWER?`);
      if (outcome.auditTrail?.rejections && outcome.auditTrail.rejections.length > 0) {
        outcome.auditTrail.rejections.forEach(rej => {
          logLines.push(`      • [${rej.type}] ${rej.label}`);
          logLines.push(`        Stage: ${rej.stage} | Code: ${rej.reasonCode}`);
          logLines.push(`        Details: ${rej.reasonDetails}`);
        });
      } else {
        logLines.push(`      (No alternatives to reject)`);
      }

      UI.recommendationCache = outcome;
      UI.recommendationDebugLog = logLines.join('\n');

      if (statusBadge) statusBadge.textContent = 'Ready';
      UI.renderRecommendationsTab();
    } catch (err) {
      if (statusBadge) statusBadge.textContent = 'ERROR';
      console.error('Recommendation analysis failed:', err);
    } finally {
      UI._analysisRunning = false;
      if (analyzeBtn) analyzeBtn.disabled = false;
    }
  },

  renderRecommendationsTab() {
    const container = document.getElementById('recommendation-cards-container');
    const countBadge = document.getElementById('recommend-count-badge');
    const statusBadge = document.getElementById('recommend-status-badge');
    if (!container) return;

    const cache = UI.recommendationCache;
    const currentFp = generateStateFingerprint(state);

    if (!cache) {
      if (countBadge) countBadge.textContent = '0 actions';
      container.innerHTML = `
        <div class="recommend-empty-state">
          <div class="recommend-empty-title">No Analysis Run</div>
          <div class="recommend-empty-desc">Click "ANALYZE OPPORTUNITIES" above to evaluate grocery stocking staples and plan adjustments.</div>
        </div>
      `;
      return;
    }

    const isStale = cache.stateFingerprint !== currentFp;
    if (statusBadge) {
      if (isStale) {
        statusBadge.textContent = 'STALE';
        statusBadge.style.color = '';
      } else {
        statusBadge.textContent = 'Ready';
        statusBadge.style.color = '';
      }
    }

    const planRecs = cache.planAdjustments || cache.recommendations || [];
    const groceryRecs = cache.groceryRecommendations || [];

    if (countBadge) {
      countBadge.textContent = `${groceryRecs.length} grocery • ${planRecs.length} plan`;
    }

    let staleHtml = '';
    if (isStale) {
      staleHtml = `
        <div class="recommend-stale-banner">
          <span>Inputs changed since this analysis. Results may be outdated.</span>
          <button type="button" class="btn btn-sm" id="reanalyze-btn">Re-analyze</button>
        </div>
      `;
    }

    // ── 1. Grocery Recommendations HTML (Monochrome & No Emojis) ──
    let groceryHtml = '';
    if (groceryRecs.length > 0) {
      const groceryCardsHtml = groceryRecs.map((g, idx) => {
        const roleClass = `role-${(g.role || 'balanced_staple').toLowerCase()}`;
        const isUrgent = g.availability !== 'normal';
        const urgencyClass = isUrgent ? '' : 'avail-in_stock';
        const canRestock = isUrgent;

        const reasonsListHtml = (g.reasons || []).map(r => `
          <li class="grocery-reason-item">
            <span class="grocery-reason-bullet">•</span>
            <span>${esc(r)}</span>
          </li>
        `).join('');

        return `
          <div class="recommend-card grocery-card" data-ing-id="${escAttr(g.ingredientId || g.ingredientName)}">
            <div class="recommend-card-header">
              <div class="recommend-badges-wrap">
                <span class="recommend-rank-badge">#${idx + 1}</span>
                <span class="recommend-role-badge ${roleClass}">${esc(g.roleLabel || g.role)}</span>
                <span class="recommend-urgency-badge ${urgencyClass}">${esc(g.urgencyLabel || g.availability)}</span>
              </div>
              <span class="recommend-score-pill" title="Grocery Utility Score">${g.score} / 100</span>
            </div>

            <div class="recommend-card-title">${esc(g.ingredientName)}</div>

            <div class="recommend-transition-row">
              <span>Per serving:</span>
              <span class="recommend-to-val">${Math.round(g.calories || 0)} kcal • P:${(g.protein || 0).toFixed(1)}g • C:${(g.carbs || 0).toFixed(1)}g • F:${(g.fat || 0).toFixed(1)}g (${g.servingSize || 100} ${esc(g.unit || 'g')})</span>
            </div>

            <ul class="grocery-reasons-list">
              ${reasonsListHtml}
            </ul>

            <div class="recommend-card-footer">
              <div class="recommend-summary-hint">
                Marginal: ${(g.metrics?.marginalValue ?? 0).toFixed(2)} | Complement: ${(g.metrics?.complementarity ?? 0).toFixed(2)} | Redundancy: ${(g.metrics?.macroRedundancy ?? g.metrics?.redundancy ?? 0).toFixed(2)}
              </div>
              ${canRestock ? `
                <button type="button" class="btn btn-sm btn-apply-grocery" data-ing-id="${escAttr(g.ingredientId || '')}" data-ing-name="${escAttr(g.ingredientName)}">
                  RESTOCK
                </button>
              ` : `
                <span class="recommend-metric-val neutral" style="font-size:0.75rem;">IN STOCK</span>
              `}
            </div>
          </div>
        `;
      }).join('');

      groceryHtml = `
        <div class="recommend-section-block">
          <div class="recommend-section-heading-wrap">
            <div class="recommend-section-heading">GROCERY RECOMMENDATIONS</div>
            <div class="recommend-section-desc">High-utility pantry staples to stock up on for future meal plan flexibility and minimal solver error.</div>
          </div>
          <div class="recommendation-cards-container">
            ${groceryCardsHtml}
          </div>
        </div>
      `;
    }

    // ── 2. Plan Adjustments HTML (Explicit Serving Deltas & Monochrome) ──
    let planHtml = '';
    if (planRecs.length > 0) {
      const planCardsHtml = planRecs.map((rec, idx) => {
        const typeClass = `type-${rec.type.toLowerCase()}`;
        const typeLabel = rec.type.replace(/_/g, ' ').toUpperCase();
        const visualScorePct = Math.round((rec.normalizedScore ?? 0) * 100);

        const formatDelta = (val, suffix = '') => {
          if (typeof val !== 'number' || Math.abs(val) < 0.05) return `<span class="recommend-metric-val neutral">0${suffix}</span>`;
          const sign = val > 0 ? '+' : '';
          return `<span class="recommend-metric-val">${sign}${val.toFixed(1)}${suffix}</span>`;
        };

        // Explicit delta servings calculation: Δs = s_recommended - s_current
        const fromNum = typeof rec.from === 'number' ? rec.from : null;
        const toNum = typeof rec.to === 'number' ? rec.to : null;
        let deltaServings = typeof rec.deltaServings === 'number'
          ? rec.deltaServings
          : (toNum !== null && fromNum !== null ? toNum - fromNum : null);

        let actionTitle = esc(rec.label);
        let transitionText = '';

        if (rec.type === 'INCREASE_CAPACITY') {
          const deltaAbs = deltaServings !== null ? Math.abs(deltaServings) : (toNum - fromNum);
          actionTitle = `Increase ${rec.ingredientName} by ${deltaAbs} serving${deltaAbs === 1 ? '' : 's'}`;
          transitionText = `Current: ${fromNum} serv → Recommended: ${toNum} serv (+${deltaAbs} serv)`;
        } else if (rec.type === 'REDUCE_CAPACITY') {
          const deltaAbs = deltaServings !== null ? Math.abs(deltaServings) : (fromNum - toNum);
          actionTitle = `Decrease ${rec.ingredientName} by ${deltaAbs} serving${deltaAbs === 1 ? '' : 's'}`;
          transitionText = `Current: ${fromNum} serv → Recommended: ${toNum} serv (-${deltaAbs} serv)`;
        } else {
          transitionText = `Current: ${rec.from} → Recommended: ${rec.to}`;
        }

        return `
          <div class="recommend-card" data-rec-id="${escAttr(rec.id)}">
            <div class="recommend-card-header">
              <div class="recommend-badges-wrap">
                <span class="recommend-rank-badge">#${idx + 1}</span>
                <span class="recommend-type-badge ${typeClass}">${esc(typeLabel)}</span>
              </div>
              <span class="recommend-score-pill" title="Raw objective improvement: +${rec.objectiveImprovement.toFixed(6)} ΔJ (${visualScorePct}% visual impact score)">${formatDeltaJ(rec.objectiveImprovement, visualScorePct)}</span>
            </div>

            <div class="recommend-card-title">${actionTitle}</div>

            <div class="recommend-transition-row">
              <span class="recommend-to-val">${esc(transitionText)}</span>
            </div>

            <div class="recommend-metrics-grid">
              <div class="recommend-metric-col">
                <span class="recommend-metric-label">Calories</span>
                ${formatDelta(rec.calorieImprovement, ' kcal')}
              </div>
              <div class="recommend-metric-col">
                <span class="recommend-metric-label">Protein</span>
                ${formatDelta(rec.proteinImprovement, 'g')}
              </div>
              <div class="recommend-metric-col">
                <span class="recommend-metric-label">Carbs</span>
                ${formatDelta(rec.carbImprovement, 'g')}
              </div>
              <div class="recommend-metric-col">
                <span class="recommend-metric-label">Fat</span>
                ${formatDelta(rec.fatImprovement, 'g')}
              </div>
            </div>

            <div class="recommend-card-footer">
              <div class="recommend-summary-hint">
                ${rec.mealsImproved > 0 ? `Improves distribution across ${rec.mealsImproved} meal${rec.mealsImproved === 1 ? '' : 's'}` : 'Expands optimization feasible region'}
              </div>
              <button type="button" class="btn btn-sm btn-apply-rec" data-rec-id="${escAttr(rec.id)}">APPLY</button>
            </div>
          </div>
        `;
      }).join('');

      planHtml = `
        <div class="recommend-section-block">
          <div class="recommend-section-heading-wrap">
            <div class="recommend-section-heading">PLAN ADJUSTMENTS (CURRENT PLAN)</div>
            <div class="recommend-section-desc">Tactical parameter changes that directly improve today's active meal plan solution.</div>
          </div>
          <div class="recommendation-cards-container">
            ${planCardsHtml}
          </div>
        </div>
      `;
    } else {
      planHtml = `
        <div class="recommend-section-block">
          <div class="recommend-section-heading-wrap">
            <div class="recommend-section-heading">PLAN ADJUSTMENTS (CURRENT PLAN)</div>
            <div class="recommend-section-desc">Tactical parameter changes that directly improve today's active meal plan solution.</div>
          </div>
          <div class="recommend-optimal-banner">
            <strong>Today's meal plan is optimal (0.0 macro error).</strong> No tactical parameter adjustments are needed for today's solve. Check the grocery stocking list above for forward-looking pantry opportunities.
          </div>
        </div>
      `;
    }

    // Debug log toggle
    let debugHtml = '';
    if (UI.recommendationDebugLog) {
      debugHtml = `
        <div class="recommend-debug-toggle-wrap">
          <button type="button" class="recommend-debug-toggle-btn" id="toggle-debug-log-btn">SHOW CALCULATION DEBUG LOG</button>
          <pre class="recommend-debug-log hidden" id="recommend-debug-log">${esc(UI.recommendationDebugLog)}</pre>
        </div>
      `;
    }

    container.innerHTML = `${staleHtml}${groceryHtml}${planHtml}${debugHtml}`;
    UI._bindRecommendListeners(cache);
  },

  _bindRecommendListeners(cache) {
    const reanalyzeBtn = document.getElementById('reanalyze-btn');
    reanalyzeBtn?.addEventListener('click', () => UI.runRecommendationAnalysis());

    const debugToggle = document.getElementById('toggle-debug-log-btn');
    const debugLog = document.getElementById('recommend-debug-log');
    if (debugToggle && debugLog) {
      debugToggle.addEventListener('click', () => {
        const isHidden = debugLog.classList.toggle('hidden');
        debugToggle.textContent = isHidden ? 'SHOW CALCULATION DEBUG LOG' : 'HIDE CALCULATION DEBUG LOG';
      });
    }

    // Bind Plan Adjustment Apply Buttons
    document.querySelectorAll('.btn-apply-rec').forEach(btn => {
      btn.addEventListener('click', function () {
        const recId = this.dataset.recId;
        const planRecs = cache.planAdjustments || cache.recommendations || [];
        const rec = planRecs.find(r => r.id === recId);
        if (!rec) return;

        const applyOutcome = applyRecommendation(state, rec);
        if (!applyOutcome.success) {
          if (applyOutcome.error === 'STALE_FINGERPRINT') {
            UI.showErrors(['Recommendation is stale. Re-analyzing...']);
            UI.runRecommendationAnalysis();
          } else {
            UI.showErrors([applyOutcome.message || 'Failed to apply recommendation.']);
          }
          return;
        }

        // Applied successfully
        UI.renderIngredients();
        UI.renderMeals();
        UI.renderTargets();
        UI.renderResults({ scroll: false });
        UI.clearErrors();

        // Re-analyze on new state
        UI.runRecommendationAnalysis();
      });
    });

    // Bind Grocery Restock Buttons
    document.querySelectorAll('.btn-apply-grocery').forEach(btn => {
      btn.addEventListener('click', function () {
        const ingId = this.dataset.ingId;
        const ingName = this.dataset.ingName;
        const groceryRecs = cache.groceryRecommendations || [];
        const item = groceryRecs.find(g => (ingId && g.ingredientId === ingId) || g.ingredientName === ingName);

        const recPayload = {
          type: 'GROCERY_RESTOCK',
          ingredientId: ingId || item?.ingredientId,
          ingredientName: ingName || item?.ingredientName,
          to: 'normal',
          stateFingerprint: cache.stateFingerprint,
          candidateData: item ? { ...item, availability: 'normal' } : null,
          isPoolItem: item?.isPoolItem
        };

        const applyOutcome = applyRecommendation(state, recPayload);
        if (!applyOutcome.success) {
          if (applyOutcome.error === 'STALE_FINGERPRINT') {
            UI.showErrors(['Recommendation is stale. Re-analyzing...']);
            UI.runRecommendationAnalysis();
          } else {
            UI.showErrors([applyOutcome.message || 'Failed to restock ingredient.']);
          }
          return;
        }

        // Applied successfully
        UI.renderIngredients();
        UI.renderMeals();
        UI.renderTargets();
        UI.renderResults({ scroll: false });
        UI.clearErrors();

        // Re-analyze on new state
        UI.runRecommendationAnalysis();
      });
    });
  },

  // ── SAFETY CHECKER ──

  updateSafetyCheckerPreview() {
    const idInput = document.getElementById('safety-food-id-input');
    const previewEl = document.getElementById('safety-checker-preview');
    const errorEl = document.getElementById('safety-checker-error');

    if (!idInput || !previewEl || !errorEl) return;

    const idVal = idInput.value.trim();
    if (!idVal) {
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.add('hidden');
      errorEl.textContent = '';
      return;
    }

    const ing = findIngredientById(idVal, state.ingredients);
    if (!ing) {
      previewEl.classList.add('hidden');
      previewEl.innerHTML = '';
      errorEl.classList.remove('hidden');
      errorEl.textContent = 'That Food ID does not exist. Check the ID shown on the ingredient card and try again.';
      return;
    }

    errorEl.classList.add('hidden');
    errorEl.textContent = '';

    const ingServingSize = Number(ing.servingSize) || 100;
    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `
      <div class="preview-header">
        <span class="preview-found-title">Found: ${esc(ing.name)}</span>
        <span class="preview-serving-info">ID: ${esc(ing.id)} · Serving size: ${ingServingSize} ${esc(ing.unit)}</span>
      </div>
    `;
  },

  renderSafetyCheckerSection() {
    const idInput = document.getElementById('safety-food-id-input');
    const amountInput = document.getElementById('safety-amount-input');
    const unitSelect = document.getElementById('safety-unit-select');
    const thresholdInput = document.getElementById('safety-threshold-input');
    const checkBtn = document.getElementById('check-safety-btn');
    const resultEl = document.getElementById('safety-checker-result');
    const errorEl = document.getElementById('safety-checker-error');

    if (!idInput || !amountInput || !unitSelect || !thresholdInput || !checkBtn) return;

    // Restore persisted threshold
    const currentThreshold = state.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR;
    if (!thresholdInput.value) {
      thresholdInput.value = currentThreshold;
    }

    // Bind live preview on Food ID input
    if (!idInput.dataset.safetyBound) {
      idInput.dataset.safetyBound = 'true';
      idInput.addEventListener('input', () => UI.updateSafetyCheckerPreview());
    }

    // Persist threshold on change
    if (!thresholdInput.dataset.safetyBound) {
      thresholdInput.dataset.safetyBound = 'true';
      const persistThreshold = () => {
        const val = Number(thresholdInput.value);
        if (!isNaN(val) && isFinite(val) && val >= 0) {
          state.maxTotalError = val;
          Persistence.save();
        }
      };
      thresholdInput.addEventListener('change', persistThreshold);
      thresholdInput.addEventListener('blur', persistThreshold);
    }

    // Check Safety button
    if (!checkBtn.dataset.safetyBound) {
      checkBtn.dataset.safetyBound = 'true';
      checkBtn.addEventListener('click', () => {
        // Clear previous results
        if (resultEl) {
          resultEl.classList.add('hidden');
          resultEl.innerHTML = '';
          resultEl.className = 'safety-checker-result hidden';
        }
        if (errorEl) {
          errorEl.classList.add('hidden');
          errorEl.textContent = '';
        }

        const foodId = idInput.value.trim();
        const amount = amountInput.value.trim();
        const unit = unitSelect.value;
        const threshold = thresholdInput.value.trim();

        // Validate threshold first
        if (threshold === '' || isNaN(Number(threshold)) || !isFinite(Number(threshold)) || Number(threshold) < 0) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = 'Maximum allowed error must be a non-negative number.';
          }
          return;
        }

        // Persist threshold
        const threshNum = Number(threshold);
        state.maxTotalError = threshNum;
        Persistence.save();

        const outcome = checkNutritionalSafety(foodId, amount, unit, threshNum, state);

        if (!outcome.success) {
          if (errorEl) {
            errorEl.classList.remove('hidden');
            errorEl.textContent = outcome.error;
          }
          return;
        }

        if (!resultEl) return;

        if (outcome.compatible) {
          // YES result
          const errorPct = outcome.totalError.toFixed(2);
          const threshPct = outcome.threshold.toFixed(2);
          const estimateNote = outcome.hasEstimates
            ? '<div class="safety-result-note">Result is deterministic under the model\'s assumptions. Some nutritional values are marked as estimated.</div>'
            : '<div class="safety-result-note">Result is deterministic under the current model.</div>';

          resultEl.innerHTML = `
            <div class="safety-result-badge badge-yes">YES — within error limit</div>
            <div class="safety-result-details">
              <span class="detail-label">Requested:</span> <span class="detail-value">${esc(String(outcome.requestedAmount))} ${esc(outcome.unit)}</span> of <span class="detail-value">${esc(outcome.foodName)}</span><br>
              <span class="detail-label">Maximum allowed error:</span> <span class="detail-value">${threshPct}%</span><br>
              <span class="detail-label">Resulting total error:</span> <span class="detail-value value-yes">${errorPct}%</span>
            </div>
            ${estimateNote}
          `;
          resultEl.className = 'safety-checker-result result-yes';
        } else {
          // NO result
          const errorPct = isFinite(outcome.totalError) ? outcome.totalError.toFixed(2) : '∞';
          const threshPct = outcome.threshold.toFixed(2);
          const maxAmt = outcome.maxSafeAmount;
          const maxErrPct = isFinite(outcome.resultingErrorAtMax) ? outcome.resultingErrorAtMax.toFixed(2) : '—';
          const estimateNote = outcome.hasEstimates
            ? '<div class="safety-result-note">Result is deterministic under the model\'s assumptions. Some nutritional values are marked as estimated.</div>'
            : '<div class="safety-result-note">Result is deterministic under the current model.</div>';

          resultEl.innerHTML = `
            <div class="safety-result-badge badge-no">NO — exceeds error limit</div>
            <div class="safety-result-details">
              <span class="detail-label">Requested:</span> <span class="detail-value">${esc(String(outcome.requestedAmount))} ${esc(outcome.unit)}</span> of <span class="detail-value">${esc(outcome.foodName)}</span><br>
              <span class="detail-label">Resulting total error:</span> <span class="detail-value value-no">${errorPct}%</span><br>
              <span class="detail-label">Maximum allowed error:</span> <span class="detail-value">${threshPct}%</span><br>
              <span class="detail-label">Maximum safe amount:</span> <span class="detail-value value-yes">${maxAmt} ${esc(outcome.unit)}</span><br>
              <span class="detail-label">Error at maximum:</span> <span class="detail-value">${maxErrPct}%</span>
            </div>
            ${estimateNote}
          `;
          resultEl.className = 'safety-checker-result result-no';
        }
      });
    }
  },

  // ── COLLAPSIBLE SECTIONS ──

  /**
   * Major section identifiers that support independent expand/collapse.
   * Maps to the 7 major sections/badges in FIXME/ISSUES_1.md:
   * 1. DAILY TARGETS: 'targets-section'
   * 2. MEALS: 'meals-section'
   * 3. OPTIMIZATION & LIMITS: 'weights-section'
   * 4. CUSTOM FOODS & MEALS: 'custom-foods-section'
   * 5. LOG MEASURED INGREDIENT: 'measured-food-section'
   * 6. RESULTS: 'results-section'
   * 7. CONSOLIDATED CONSUMPTION: 'consumption-container'
   */
  COLLAPSIBLE_SECTION_IDS: [
    'targets-section',
    'meals-section',
    'weights-section',
    'custom-foods-section',
    'measured-food-section',
    'safety-checker-section',
    'results-section',
    'consumption-container'
  ],

  /**
   * Read the persisted collapse state for a section (true = collapsed, false = expanded).
   * Sensible default for first-time use: false (all sections expanded).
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
    return false;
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
      } catch {}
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
  }
};
