import { state, findIngredientById } from '../core/state.js';
import { StateStorage } from '../io/saveState.js';
import {
  addCustomFood,
  updateCustomFood,
  removeCustomFood,
  createCustomFoodFromIngredient,
  aggregateCustomFoods,
  recordPartialConsumption,
  resolveMeal,
  UNIT_OPTIONS,
  buildCustomFoodPayloadFromForm,
  resolveIngredientMeasurement,
  validateIngredientMacros,
  validateMeasuredQuantityInput
} from '../core/customFoods.js';
import { resolveCustomFoodConsumedQuantity } from '../core/consumptionLock.js';
import {
  QUANTITY_MODES,
  normalizeQuantityMode,
  resolveFoodQuantityMode,
  resolveServingSize,
  describeFoodQuantity,
  formatConsumptionProgress,
  formatServingNumber
} from '../core/units.js';
import { formatQuantity } from '../core/formatters.js';
import { parseOptionalNutrient, scaleNutrientByServings, formatCleanNutrient } from '../core/nutrients.js';
import { esc, escAttr } from './html.js';
export function renderCustomFoods() {
  const ui = this;
  const listEl = document.getElementById('custom-foods-list');
  const countBadge = document.getElementById('custom-foods-count');
  const totalsContainer = document.getElementById('custom-foods-totals-container');
  const addBtn = document.getElementById('add-custom-food-btn');
  const removeAllBtn = document.getElementById('remove-all-custom-foods-btn');

  ui.renderMeasuredFoodSection();

  const hasItems = Boolean(state.customFoods && state.customFoods.length > 0);

  if (countBadge) {
    countBadge.textContent = String(state.customFoods ? state.customFoods.length : 0);
  }

  if (addBtn && !addBtn.dataset.bound) {
    addBtn.dataset.bound = 'true';
    addBtn.addEventListener('click', () => {
      ui.openCustomFoodForm();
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
        StateStorage.save();
        ui.renderCustomFoods();
        ui.markSolutionStale();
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
    const isEstFib = cf.confidence?.fiber === 'estimated';
    const isEstSod = cf.confidence?.sodium === 'estimated';
    const isEstPot = cf.confidence?.potassium === 'estimated';

    const fmtRangeTag = (r) => (r && typeof r.min === 'number' && typeof r.max === 'number'
      ? ` <span class="cf-range-tag">[${formatCleanNutrient(r.min)}–${formatCleanNutrient(r.max)}]</span>`
      : '');

    const calStr = cf.calories !== null ? `${isEstCal ? '~' : ''}${Math.round(cf.calories)} kcal${fmtRangeTag(cf.ranges?.calories)}` : '—';
    const proStr = cf.protein !== null ? `${isEstPro ? '~' : ''}${formatCleanNutrient(cf.protein)}P${fmtRangeTag(cf.ranges?.protein)}` : '—P';
    const carbStr = cf.carbs !== null ? `${isEstCarb ? '~' : ''}${formatCleanNutrient(cf.carbs)}C${fmtRangeTag(cf.ranges?.carbs)}` : '—C';
    const fatStr = cf.fat !== null ? `${isEstFat ? '~' : ''}${formatCleanNutrient(cf.fat)}F${fmtRangeTag(cf.ranges?.fat)}` : '—F';

    const fibVal = parseOptionalNutrient(cf.fiber);
    const sodVal = parseOptionalNutrient(cf.sodium);
    const potVal = parseOptionalNutrient(cf.potassium);
    const hasMicros = fibVal !== null || sodVal !== null || potVal !== null;
    const microRowHtml = hasMicros
      ? `<div class="custom-food-micros">
          <span class="cf-stat-item">Fib: ${fibVal !== null ? `${isEstFib ? '~' : ''}${formatCleanNutrient(fibVal)}g${fmtRangeTag(cf.ranges?.fiber)}` : '—'}</span>
          <span class="cf-stat-item">Na: ${sodVal !== null ? `${isEstSod ? '~' : ''}${formatCleanNutrient(sodVal)}mg${fmtRangeTag(cf.ranges?.sodium)}` : '—'}</span>
          <span class="cf-stat-item">K: ${potVal !== null ? `${isEstPot ? '~' : ''}${formatCleanNutrient(potVal)}mg${fmtRangeTag(cf.ranges?.potassium)}` : '—'}</span>
        </div>`
      : '';

    // Confidence badge text
    const hasEstimated = isEstCal || isEstPro || isEstCarb || isEstFat || isEstFib || isEstSod || isEstPot;
    let confLabel = 'Known';
    if (hasEstimated) {
      confLabel = 'Estimated';
    } else if (cf.calories !== null && cf.protein === null && cf.carbs === null && cf.fat === null) {
      confLabel = 'Calories known';
    }

    const qtyDesc = describeFoodQuantity(cf, {
      knownIngredients: state.ingredients,
      physicalFormatter: formatQuantity
    });
    const resolvedCf = resolveCustomFoodConsumedQuantity(cf, state.eatenItems);
    const loggedAmt = resolvedCf.loggedQty;
    const eatenAmt = resolvedCf.eatenQuantity;
    const isFullyEaten = loggedAmt > 0 ? (loggedAmt - eatenAmt) < 1e-6 : eatenAmt > 0;
    const isUneaten = !(eatenAmt > 0);
    const isPartial = !isUneaten && !isFullyEaten;
    const consumptionStatus = isUneaten ? 'uneaten' : (isPartial ? 'partial' : 'eaten');
    const consumptionStatusLabel = isUneaten ? 'Not eaten' : (isPartial ? 'Partial' : 'Eaten');
    const hasIncompleteConsumption = isUneaten || isPartial;
    const progressNote = hasIncompleteConsumption
      ? ` · ${formatConsumptionProgress(cf, eatenAmt, loggedAmt, {
          knownIngredients: state.ingredients,
          eatenServings: cf.eatenServings,
          plannedServings: cf.servings,
          physicalFormatter: formatQuantity
        })}`
      : '';
    const qtyLabel = `${qtyDesc.text}${progressNote}`;

    const cfMode = resolveFoodQuantityMode(cf, state.ingredients);
    const cfIsDiscrete = cfMode === QUANTITY_MODES.DISCRETE;
    const cfServingSize = resolveServingSize(cf, state.ingredients) || 1;
    const cfMaxInput = cfIsDiscrete ? (loggedAmt / cfServingSize) : loggedAmt;
    const cfCurInput = cfIsDiscrete ? (eatenAmt / cfServingSize) : eatenAmt;
    const cfInputUnit = cfIsDiscrete ? 'servings' : (cf.unit || '');

    return `
      <div class="custom-food-entry is-cf-${consumptionStatus}" data-id="${escAttr(cf.id)}">
        <div class="custom-food-entry-top">
          <div class="custom-food-title-wrap">
            <span class="custom-food-name">${esc(cf.name)}</span>
            <span class="custom-food-sub">${esc(qtyLabel)} · ${esc(mealName)}</span>
          </div>
          <span class="custom-food-meal-tag">${esc(mealName)}</span>
        </div>
        <div class="custom-food-macros">
          <span class="cf-stat-item">${calStr}</span>
          <span class="cf-stat-item">${proStr}</span>
          <span class="cf-stat-item">${carbStr}</span>
          <span class="cf-stat-item">${fatStr}</span>
        </div>
        ${microRowHtml}
        <div class="custom-food-entry-bottom">
          <div class="custom-food-badges">
            <span class="custom-food-confidence-badge ${hasEstimated ? 'has-estimated' : ''}">${confLabel}</span>
            <span class="custom-food-status-badge is-${consumptionStatus}">${consumptionStatusLabel}</span>
          </div>
          <div class="custom-food-entry-actions">
            <button type="button" class="btn-cf-action btn-cf-toggle-eaten" data-id="${escAttr(cf.id)}" data-action="${isFullyEaten ? 'unmark' : 'mark'}">${isFullyEaten ? 'Uneaten' : 'Mark Eaten'}</button>
            <button type="button" class="btn-cf-action btn-cf-partial" data-id="${escAttr(cf.id)}">Log Eaten</button>
            <button type="button" class="btn-cf-action btn-cf-edit" data-id="${escAttr(cf.id)}">Edit</button>
            <button type="button" class="btn-cf-action btn-cf-remove" data-id="${escAttr(cf.id)}">Remove</button>
          </div>
        </div>
        <div class="custom-food-partial-form hidden" data-partial-for="${escAttr(cf.id)}" data-mode="${escAttr(cfMode)}" data-serving-size="${cfServingSize}" data-logged="${loggedAmt}">
          <div class="custom-food-partial-row">
            <label class="custom-food-partial-label" for="cf-partial-input-${escAttr(cf.id)}">Eaten (${esc(cfInputUnit)}, max ${formatCleanNutrient(cfMaxInput, { decimals: 2 })})</label>
            <input type="number" id="cf-partial-input-${escAttr(cf.id)}" class="cf-input-num custom-food-partial-input" min="0" max="${cfMaxInput}" step="any" value="${cfCurInput}" inputmode="decimal" />
            <button type="button" class="btn-cf-action btn-cf-partial-save" data-id="${escAttr(cf.id)}">Save</button>
            <button type="button" class="btn-cf-action btn-cf-partial-cancel" data-id="${escAttr(cf.id)}">Cancel</button>
          </div>
          <div class="cf-form-error-msg custom-food-partial-error hidden"></div>
        </div>
      </div>
    `;
  }).join('');

  // Wire up consumption, edit, and remove actions (single source of truth: recordPartialConsumption)
  const refreshAfterCustomFoodChange = () => {
    StateStorage.save();
    ui.renderCustomFoods();
    if (state.result) {
      ui.renderResults({ scroll: false });
    }
    ui.renderConsumptionCard();
  };

  listEl.querySelectorAll('.btn-cf-toggle-eaten').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cf = state.customFoods.find(item => item.id === btn.dataset.id);
      if (!cf) return;
      const resolvedCf = resolveCustomFoodConsumedQuantity(cf, state.eatenItems);
      const nextEaten = btn.dataset.action === 'unmark' ? 0 : resolvedCf.loggedQty;
      const res = recordPartialConsumption(cf.id, nextEaten, state);
      if (!res.errors?.length) {
        refreshAfterCustomFoodChange();
      }
    });
  });

  listEl.querySelectorAll('.btn-cf-partial').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const form = listEl.querySelector(`.custom-food-partial-form[data-partial-for="${btn.dataset.id}"]`);
      if (!form) return;
      const isHidden = form.classList.toggle('hidden');
      if (!isHidden) {
        const inp = form.querySelector('.custom-food-partial-input');
        inp?.focus();
        inp?.select?.();
      }
    });
  });

  listEl.querySelectorAll('.btn-cf-partial-cancel').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const form = listEl.querySelector(`.custom-food-partial-form[data-partial-for="${btn.dataset.id}"]`);
      if (form) {
        form.classList.add('hidden');
        const errEl = form.querySelector('.custom-food-partial-error');
        if (errEl) {
          errEl.textContent = '';
          errEl.classList.add('hidden');
        }
      }
    });
  });

  listEl.querySelectorAll('.btn-cf-partial-save').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const form = listEl.querySelector(`.custom-food-partial-form[data-partial-for="${btn.dataset.id}"]`);
      const inp = form?.querySelector('.custom-food-partial-input');
      const errEl = form?.querySelector('.custom-food-partial-error');
      if (!form || !inp) return;
      const raw = inp.value.trim();
      const num = raw === '' ? NaN : Number(raw);
      if (inp.validity?.badInput || !Number.isFinite(num) || num < 0) {
        if (errEl) {
          errEl.textContent = 'Enter a valid eaten amount >= 0.';
          errEl.classList.remove('hidden');
        }
        return;
      }
      const mode = form.dataset.mode;
      const servSize = Number(form.dataset.servingSize) || 1;
      const physicalEaten = mode === QUANTITY_MODES.DISCRETE ? num * servSize : num;
      const res = recordPartialConsumption(btn.dataset.id, physicalEaten, state);
      if (res.errors?.length) {
        if (errEl) {
          errEl.textContent = res.errors.join(' ');
          errEl.classList.remove('hidden');
        }
        return;
      }
      refreshAfterCustomFoodChange();
    });
  });

  listEl.querySelectorAll('.btn-cf-edit').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      ui.openCustomFoodForm(btn.dataset.id);
    });
  });

  listEl.querySelectorAll('.btn-cf-remove').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeCustomFood(btn.dataset.id);
      StateStorage.save();
      ui.renderCustomFoods();
      ui.markSolutionStale();
    });
  });

  // Render actual consumed totals (matches Daily Summary and snapshots)
  if (totalsContainer) {
    const agg = aggregateCustomFoods(null, state.customFoods, { eatenItems: state.eatenItems });
    const fmtCfMacroTotal = (bucket, round, suffix) => {
      if (bucket.hasUnknown && !bucket.hasKnown) return `—${suffix === ' kcal' ? '' : suffix}`;
      const prefix = bucket.hasUnknown ? '≥' : '';
      const valStr = round ? `${Math.round(bucket.known)}` : formatCleanNutrient(bucket.known, { decimals: 1 });
      return `${prefix}${valStr}${suffix}`;
    };
    const calStr = fmtCfMacroTotal(agg.calories, true, ' kcal');
    const proStr = fmtCfMacroTotal(agg.protein, false, 'P');
    const carbStr = fmtCfMacroTotal(agg.carbs, false, 'C');
    const fatStr = fmtCfMacroTotal(agg.fat, false, 'F');
    const fmtMicroTotal = (bucket, unit, lbl) => {
      if (!bucket.hasKnown) return `${lbl}: —`;
      return `${lbl}: ${bucket.hasUnknown ? '≥' : ''}${formatCleanNutrient(bucket.known)}${unit}`;
    };
    const hasAnyMicroInfo = agg.fiber.hasKnown || agg.sodium.hasKnown || agg.potassium.hasKnown;
    const totalItems = [
      calStr,
      proStr,
      carbStr,
      fatStr,
      ...(hasAnyMicroInfo
        ? [
            fmtMicroTotal(agg.fiber, 'g', 'Fib'),
            fmtMicroTotal(agg.sodium, 'mg', 'Na'),
            fmtMicroTotal(agg.potassium, 'mg', 'K')
          ]
        : [])
    ];

    totalsContainer.innerHTML = `
      <span class="cf-totals-label">Custom Food Eaten Total</span>
      <div class="cf-totals-values">${totalItems.map(v => `<span class="cf-total-pill">${esc(v)}</span>`).join('')}</div>
    `;
    totalsContainer.classList.remove('hidden');
  }
}

export function openCustomFoodForm(editId = null) {
  const ui = this;
  const wrap = document.getElementById('custom-food-form-wrap');
  const mainActions = document.getElementById('custom-food-main-actions');
  if (!wrap) return;

  if (mainActions) mainActions.classList.add('hidden');

  const food = editId ? state.customFoods.find(cf => cf.id === editId) : null;
  const isEdit = Boolean(food);

  const initialMode = isEdit
    ? resolveFoodQuantityMode(food, state.ingredients)
    : QUANTITY_MODES.CONTINUOUS;
  const isDiscreteInit = initialMode === QUANTITY_MODES.DISCRETE;
  const initialServingSize = isEdit ? resolveServingSize(food, state.ingredients) : null;

  const nameVal = isEdit ? food.name : '';
  const amountVal = isEdit
    ? (isDiscreteInit && typeof food.servings === 'number' ? food.servings : food.amount)
    : '';
  const unitVal = isEdit
    ? (isDiscreteInit ? 'serving' : (food.unit || ''))
    : '';
  const mealVal = isEdit ? (food.meal || '') : '';

  const cfFieldDefs = [
    { key: 'calories', short: 'cal', label: 'Calories', step: '1', inputMode: 'numeric', group: 'macro' },
    { key: 'protein', short: 'pro', label: 'Protein', step: '0.1', inputMode: 'decimal', group: 'macro' },
    { key: 'carbs', short: 'carb', label: 'Carbs', step: '0.1', inputMode: 'decimal', group: 'macro' },
    { key: 'fat', short: 'fat', label: 'Fat', step: '0.1', inputMode: 'decimal', group: 'macro' },
    { key: 'fiber', short: 'fiber', label: 'Fiber (g)', step: 'any', inputMode: 'decimal', group: 'micro' },
    { key: 'sodium', short: 'sodium', label: 'Sodium (mg)', step: 'any', inputMode: 'decimal', group: 'micro' },
    { key: 'potassium', short: 'potassium', label: 'Potassium (mg)', step: 'any', inputMode: 'decimal', group: 'micro' }
  ];

  const renderCfNutrientCol = (def) => {
    const rawVal = isEdit && food[def.key] !== null && food[def.key] !== undefined ? food[def.key] : '';
    const rangeObj = isEdit && food.ranges?.[def.key] ? food.ranges[def.key] : null;
    const conf = isEdit && food.confidence?.[def.key] === 'estimated' ? 'estimated' : 'known';
    const isEst = conf === 'estimated' || Boolean(rangeObj);
    return `
      <div class="cf-macro-col">
        <label for="cf-macro-${def.short}">${def.label}</label>
        <input type="number" id="cf-macro-${def.short}" class="cf-input-num" min="0" step="${def.step}" placeholder="${isEst ? 'Auto midpoint' : '—'}" value="${rawVal}" inputmode="${def.inputMode}" />
        <div class="cf-conf-toggle" data-macro="${def.key}">
          <button type="button" class="cf-conf-btn ${!isEst ? 'active' : ''}" data-val="known">Known</button>
          <button type="button" class="cf-conf-btn est ${isEst ? 'active' : ''}" data-val="estimated">Est</button>
        </div>
        <div class="cf-range-row ${isEst ? '' : 'hidden'}" data-range-macro="${def.key}">
          <div class="cf-range-label">Min – Max (opt Est)</div>
          <div class="cf-range-inputs">
            <input type="number" id="cf-range-min-${def.short}" class="cf-input-range" min="0" step="${def.step}" placeholder="Min" value="${rangeObj?.min ?? ''}" inputmode="${def.inputMode}" />
            <span class="cf-range-sep">–</span>
            <input type="number" id="cf-range-max-${def.short}" class="cf-input-range" min="0" step="${def.step}" placeholder="Max" value="${rangeObj?.max ?? ''}" inputmode="${def.inputMode}" />
          </div>
        </div>
      </div>
    `;
  };

  const macroColsHtml = cfFieldDefs.filter(d => d.group === 'macro').map(renderCfNutrientCol).join('');
  const microColsHtml = cfFieldDefs.filter(d => d.group === 'micro').map(renderCfNutrientCol).join('');

  wrap.innerHTML = `
    <div class="cf-form-title">${isEdit ? 'EDIT CUSTOM FOOD' : 'CUSTOM FOOD'}</div>
    <div class="cf-form-field">
      <label for="cf-input-name">Name</label>
      <input type="text" id="cf-input-name" class="cf-input-text" placeholder="Buffalo Chicken Wrap" value="${escAttr(nameVal)}" />
    </div>

    <div class="cf-form-field">
      <label id="cf-mode-label">Quantity Classification</label>
      <div class="cf-mode-toggle" role="radiogroup" aria-labelledby="cf-mode-label">
        <button type="button" class="cf-mode-btn ${isDiscreteInit ? 'active' : ''}" data-mode="discrete" role="radio" aria-checked="${isDiscreteInit}">Discrete (Servings)</button>
        <button type="button" class="cf-mode-btn ${!isDiscreteInit ? 'active' : ''}" data-mode="continuous" role="radio" aria-checked="${!isDiscreteInit}">Continuous (Mass / Volume)</button>
      </div>
    </div>

    <div class="cf-amount-unit-row">
      <div class="cf-form-field">
        <label for="cf-input-amount" id="cf-amount-label">${isDiscreteInit ? 'Servings' : 'Amount'}</label>
        <input type="number" id="cf-input-amount" class="cf-input-num" min="0.01" step="any" placeholder="${isDiscreteInit ? '1' : '100'}" value="${escAttr(String(amountVal))}" inputmode="decimal" />
      </div>
      <div class="cf-form-field ${isDiscreteInit ? 'hidden' : ''}" id="cf-unit-field">
        <label for="cf-input-unit">Unit</label>
        <input type="text" id="cf-input-unit" list="cf-unit-datalist" class="cf-input-text" placeholder="g, mL, oz" value="${escAttr(unitVal)}" />
        <datalist id="cf-unit-datalist">
          ${UNIT_OPTIONS.map(u => `<option value="${u}"></option>`).join('')}
        </datalist>
      </div>
    </div>

    <div class="cf-form-helper">Nutrition values represent the entire amount entered above. In Est mode, enter Min &amp; Max and leave the estimate blank to auto-calculate the midpoint.</div>

    <div class="cf-macros-grid">
      ${macroColsHtml}
    </div>

    <div class="cf-micros-grid">
      ${microColsHtml}
    </div>

    <div id="cf-form-error" class="cf-form-error-msg hidden"></div>

    <div class="cf-form-actions">
      <button type="button" class="btn btn-sm" id="cf-cancel-btn">Cancel</button>
      <button type="button" class="btn btn-sm btn-primary" id="cf-save-btn">${isEdit ? 'Save Changes' : 'Add Food'}</button>
    </div>
  `;

  wrap.classList.remove('hidden');

  // Wire Quantity Mode toggle
  let selectedMode = initialMode;
  let modeExplicitlyClicked = isEdit;
  const applyModeUI = (mode, fromClick = false) => {
    selectedMode = mode;
    if (fromClick) modeExplicitlyClicked = true;
    wrap.querySelectorAll('.cf-mode-btn').forEach(b => {
      const active = b.dataset.mode === mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    });
    const amountLabel = document.getElementById('cf-amount-label');
    const amountEl = document.getElementById('cf-input-amount');
    const unitField = document.getElementById('cf-unit-field');
    const unitEl = document.getElementById('cf-input-unit');
    if (mode === QUANTITY_MODES.DISCRETE) {
      if (amountLabel) amountLabel.textContent = 'Servings';
      if (amountEl) amountEl.placeholder = '1';
      if (unitField) unitField.classList.add('hidden');
      if (unitEl && (fromClick || !unitEl.value.trim())) unitEl.value = 'serving';
    } else {
      if (amountLabel) amountLabel.textContent = 'Amount';
      if (amountEl) amountEl.placeholder = '100';
      if (unitField) unitField.classList.remove('hidden');
      if (unitEl && fromClick && unitEl.value.trim().toLowerCase() === 'serving') {
        unitEl.value = '';
      }
    }
  };

  wrap.querySelectorAll('.cf-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextMode = normalizeQuantityMode(btn.dataset.mode) || QUANTITY_MODES.CONTINUOUS;
      applyModeUI(nextMode, true);
    });
  });

  document.getElementById('cf-input-unit')?.addEventListener('input', (e) => {
    const typed = (e.target?.value || '').trim().toLowerCase();
    if (typed === 'serving' || typed === 'servings') {
      selectedMode = QUANTITY_MODES.DISCRETE;
    } else if (typed !== '') {
      selectedMode = QUANTITY_MODES.CONTINUOUS;
      modeExplicitlyClicked = true;
      wrap.querySelectorAll('.cf-mode-btn').forEach(b => {
        const active = b.dataset.mode === QUANTITY_MODES.CONTINUOUS;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', String(active));
      });
      const amountLabel = document.getElementById('cf-amount-label');
      if (amountLabel) amountLabel.textContent = 'Amount';
    }
  });

  // Wire confidence buttons
  wrap.querySelectorAll('.cf-conf-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const toggle = btn.parentElement;
      const macro = toggle.dataset.macro;
      toggle.querySelectorAll('.cf-conf-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const rangeRow = wrap.querySelector(`.cf-range-row[data-range-macro="${macro}"]`);
      const def = cfFieldDefs.find(d => d.key === macro);
      const estInp = def ? document.getElementById(`cf-macro-${def.short}`) : null;
      if (rangeRow) {
        if (btn.dataset.val === 'estimated') {
          rangeRow.classList.remove('hidden');
          if (estInp) estInp.placeholder = 'Auto midpoint';
        } else {
          rangeRow.classList.add('hidden');
          if (estInp) estInp.placeholder = '—';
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
    closeCustomFoodForm();
  });

  // Wire Save
  document.getElementById('cf-save-btn')?.addEventListener('click', () => {
    const name = (document.getElementById('cf-input-name')?.value || '').trim();
    const amountEl = document.getElementById('cf-input-amount');
    const amountRaw = amountEl?.value ?? '';
    const amountBadInput = Boolean(amountEl?.validity?.badInput);
    const rawUnitVal = (document.getElementById('cf-input-unit')?.value || '').trim();
    const inferredUnitMode = (rawUnitVal.toLowerCase() === 'serving' || rawUnitVal.toLowerCase() === 'servings')
      ? QUANTITY_MODES.DISCRETE
      : (rawUnitVal !== '' ? QUANTITY_MODES.CONTINUOUS : null);
    const formMode = modeExplicitlyClicked
      ? selectedMode
      : (inferredUnitMode || selectedMode);
    const unit = formMode === QUANTITY_MODES.DISCRETE
      ? (isEdit && initialServingSize && initialServingSize !== 1 ? food.unit : 'serving')
      : rawUnitVal;

    const effectiveAmountRaw = (formMode === QUANTITY_MODES.DISCRETE && isEdit && initialServingSize && initialServingSize !== 1 && amountRaw !== '')
      ? String(Number(amountRaw) * initialServingSize)
      : amountRaw;

    const getConf = (macro) => {
      const toggle = wrap.querySelector(`.cf-conf-toggle[data-macro="${macro}"]`);
      const active = toggle?.querySelector('.cf-conf-btn.active');
      return active?.dataset?.val === 'estimated' ? 'estimated' : 'known';
    };

    const nutrientsSpec = {};
    cfFieldDefs.forEach(def => {
      const estEl = document.getElementById(`cf-macro-${def.short}`);
      const minEl = document.getElementById(`cf-range-min-${def.short}`);
      const maxEl = document.getElementById(`cf-range-max-${def.short}`);
      nutrientsSpec[def.key] = {
        estimateRaw: estEl?.value ?? '',
        estimateBadInput: Boolean(estEl?.validity?.badInput),
        minRaw: minEl?.value ?? '',
        minBadInput: Boolean(minEl?.validity?.badInput),
        maxRaw: maxEl?.value ?? '',
        maxBadInput: Boolean(maxEl?.validity?.badInput),
        mode: getConf(def.key)
      };
    });

    const mealSelect = document.getElementById('cf-select-meal');
    const meal = mealSelect?.value || null;

    const built = buildCustomFoodPayloadFromForm({
      name,
      amountRaw: effectiveAmountRaw,
      amountBadInput,
      unit,
      quantityMode: formMode,
      servingSize: formMode === QUANTITY_MODES.DISCRETE
        ? (isEdit && initialServingSize && initialServingSize !== 1 ? initialServingSize : 1)
        : null,
      meal,
      nutrients: nutrientsSpec
    });

    const errBox = document.getElementById('cf-form-error');
    if (built.errors.length > 0 || !built.payload) {
      if (errBox) {
        errBox.textContent = built.errors.join(' ');
        errBox.classList.remove('hidden');
      }
      return;
    }

    const payload = built.payload;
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

    StateStorage.save();
    closeCustomFoodForm();
    ui.renderCustomFoods();
    ui.markSolutionStale();
  });

  // Focus name
  const scheduleFocus = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
    ? window.setTimeout.bind(window)
    : setTimeout;
  scheduleFocus(() => {
    if (typeof document !== 'undefined') {
      document.getElementById('cf-input-name')?.focus();
    }
  }, 40);
}

export function closeCustomFoodForm() {
  const wrap = document.getElementById('custom-food-form-wrap');
  const mainActions = document.getElementById('custom-food-main-actions');
  if (wrap) {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
  }
  if (mainActions) {
    mainActions.classList.remove('hidden');
  }
}

export function updateMeasuredFoodPreview() {
  const idInput = document.getElementById('measured-food-id-input');
  const amountInput = document.getElementById('measured-food-amount-input');
  const amountLabel = document.getElementById('measured-food-amount-label');
  const unitDisplay = document.getElementById('measured-food-unit-display');
  const previewEl = document.getElementById('measured-food-preview');
  const errorEl = document.getElementById('measured-food-error');

  if (!idInput || !amountInput || !previewEl || !errorEl) return;

  const resetInputMetadata = () => {
    if (amountLabel) amountLabel.textContent = 'Quantity';
    if (unitDisplay) unitDisplay.textContent = '—';
    amountInput.placeholder = 'Enter ID first';
  };

  const idVal = idInput.value.trim();
  if (!idVal) {
    resetInputMetadata();
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.add('hidden');
    errorEl.textContent = '';
    return;
  }

  const ing = findIngredientById(idVal, state.ingredients);
  if (!ing) {
    resetInputMetadata();
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.remove('hidden');
    errorEl.textContent = 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.';
    return;
  }

  const meta = resolveIngredientMeasurement(ing);
  if (!meta.valid) {
    resetInputMetadata();
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.remove('hidden');
    errorEl.textContent = meta.error;
    return;
  }

  // Automatically select input label & unit from ingredient metadata
  if (amountLabel) amountLabel.textContent = meta.inputLabel;
  if (unitDisplay) unitDisplay.textContent = meta.unit;
  amountInput.placeholder = meta.mode === 'discrete' ? '1' : String(meta.servingSize);

  const macroCheck = validateIngredientMacros(ing);
  if (!macroCheck.valid) {
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.remove('hidden');
    errorEl.textContent = macroCheck.error;
    return;
  }

  const servingInfoText = meta.mode === 'discrete'
    ? `ID: ${esc(ing.id)} · Discrete · 1 serving = ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`
    : `ID: ${esc(ing.id)} · Continuous · Serving size: ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`;

  const rawAmount = amountInput.value.trim();
  const hasBadInput = Boolean(amountInput.validity?.badInput);

  if (hasBadInput) {
    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `
      <div class="preview-header">
        <span class="preview-found-title">Found: ${esc(ing.name)}</span>
        <span class="preview-serving-info">${servingInfoText}</span>
      </div>
    `;
    errorEl.classList.remove('hidden');
    errorEl.textContent = meta.mode === 'discrete'
      ? 'Enter a valid number of servings greater than 0.'
      : 'Enter a valid amount greater than 0 g or mL.';
    return;
  }

  if (rawAmount === '') {
    errorEl.classList.add('hidden');
    errorEl.textContent = '';
    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `
      <div class="preview-header">
        <span class="preview-found-title">Found: ${esc(ing.name)}</span>
        <span class="preview-serving-info">${servingInfoText}</span>
      </div>
    `;
    return;
  }

  const validated = validateMeasuredQuantityInput(ing, rawAmount, meta.unit);
  if (!validated.valid) {
    previewEl.classList.remove('hidden');
    previewEl.innerHTML = `
      <div class="preview-header">
        <span class="preview-found-title">Found: ${esc(ing.name)}</span>
        <span class="preview-serving-info">${servingInfoText}</span>
      </div>
    `;
    errorEl.classList.remove('hidden');
    errorEl.textContent = validated.error;
    return;
  }

  errorEl.classList.add('hidden');
  errorEl.textContent = '';

  const servings = validated.servings;
  const cal = macroCheck.macros.calories * servings;
  const pro = macroCheck.macros.protein * servings;
  const carb = macroCheck.macros.carbs * servings;
  const fat = macroCheck.macros.fat * servings;
  const fib = scaleNutrientByServings(ing.fiber, servings);
  const sod = scaleNutrientByServings(ing.sodium, servings);
  const pot = scaleNutrientByServings(ing.potassium, servings);

  const qtySummaryHtml = meta.mode === 'discrete'
    ? `<span class="preview-stat-item">Servings: <span class="p-val">${formatServingNumber(servings, 2)}</span></span>`
    : `<span class="preview-stat-item">Actual: <span class="p-val">${formatQuantity(validated.physicalAmount)} ${esc(meta.unit)}</span> <span class="preview-sub-unit">(${servings.toFixed(2)} serv)</span></span>`;

  previewEl.classList.remove('hidden');
  previewEl.innerHTML = `
    <div class="preview-header">
      <span class="preview-found-title">Found: ${esc(ing.name)}</span>
      <span class="preview-serving-info">${servingInfoText}</span>
    </div>
    <div class="preview-nutrition-grid">
      ${qtySummaryHtml}
      <span class="preview-stat-item">Calories: <span class="p-val">${Math.round(cal)}</span></span>
      <span class="preview-stat-item">Protein: <span class="p-val">${pro.toFixed(1)}g</span></span>
      <span class="preview-stat-item">Carbs: <span class="p-val">${carb.toFixed(1)}g</span></span>
      <span class="preview-stat-item">Fat: <span class="p-val">${fat.toFixed(1)}g</span></span>
      <span class="preview-stat-item">Fiber: <span class="p-val">${fib !== null ? `${formatCleanNutrient(fib)}g` : '—'}</span></span>
      <span class="preview-stat-item">Sodium: <span class="p-val">${sod !== null ? `${formatCleanNutrient(sod)}mg` : '—'}</span></span>
      <span class="preview-stat-item">Potassium: <span class="p-val">${pot !== null ? `${formatCleanNutrient(pot)}mg` : '—'}</span></span>
    </div>
  `;
}

export function renderMeasuredFoodSection() {
  const ui = this;
  const idInput = document.getElementById('measured-food-id-input');
  const amountInput = document.getElementById('measured-food-amount-input');
  const addBtn = document.getElementById('add-measured-food-btn');
  const previewEl = document.getElementById('measured-food-preview');
  const errorEl = document.getElementById('measured-food-error');

  if (!idInput || !amountInput || !addBtn) return;

  if (!idInput.dataset.bound) {
    idInput.dataset.bound = 'true';
    idInput.addEventListener('input', () => updateMeasuredFoodPreview());
  }

  if (!amountInput.dataset.bound) {
    amountInput.dataset.bound = 'true';
    amountInput.addEventListener('input', () => updateMeasuredFoodPreview());
  }

  if (!addBtn.dataset.bound) {
    addBtn.dataset.bound = 'true';
    addBtn.addEventListener('click', () => {
      const idVal = idInput.value.trim();
      const rawAmount = amountInput.value.trim();
      const hasBadInput = Boolean(amountInput.validity?.badInput);

      if (hasBadInput) {
        if (errorEl) {
          errorEl.classList.remove('hidden');
          errorEl.textContent = 'Enter a valid positive quantity.';
        }
        return;
      }

      const ing = idVal ? findIngredientById(idVal, state.ingredients) : null;
      const meta = ing ? resolveIngredientMeasurement(ing) : null;
      const derivedUnit = meta && meta.valid ? meta.unit : '';

      if (ing && meta && !meta.valid) {
        if (errorEl) {
          errorEl.classList.remove('hidden');
          errorEl.textContent = meta.error;
        }
        if (previewEl) previewEl.classList.add('hidden');
        return;
      }

      const outcome = createCustomFoodFromIngredient(idVal, rawAmount, derivedUnit);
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
      updateMeasuredFoodPreview();

      StateStorage.save();
      ui.renderCustomFoods();
      if (state.result) {
        ui.renderResults({ scroll: false });
      }
      ui.renderConsumptionCard();
      ui.markSolutionStale();
    });
  }
}
