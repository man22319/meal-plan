// UI: consumption card and its drafts
import { state } from '../core/state.js';
import { StateStorage } from '../io/saveState.js';
import { applyConsolidatedToIngredients } from '../core/consumptionActions.js';
import { esc, escAttr } from './html.js';
import { aggregateIngredients, calculateConsumption } from '../core/consumption.js';
import {
  QUANTITY_MODES,
  resolveFoodQuantityMode,
  resolveServingSize,
  formatServingLabel,
  formatServingNumber
} from '../core/units.js';
import { formatCleanNutrient } from '../core/nutrients.js';

// Transient UI-only draft map for unapplied consolidated consumption inputs (never persisted).
const consolidatedDraftByFoodId = new Map();

export function deleteConsolidatedDraft(foodId) {
  if (!foodId) return;
  consolidatedDraftByFoodId.delete(foodId);
}

export function renderConsumptionCard() {
  const ui = this;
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

  const consumption = calculateConsumption(aggregated);
  const remTotals = consumption.remainingTotals;
  const eatTotals = consumption.eatenTotals;

  const rowsHTML = consumption.items.map(item => {
    const mode = item.quantityMode || resolveFoodQuantityMode(item, state.ingredients);
    const isDiscrete = mode === QUANTITY_MODES.DISCRETE;
    const servingSize = resolveServingSize(item, state.ingredients) || 1;
    const plannedServ = typeof item.plannedServings === 'number'
      ? item.plannedServings
      : ((item.plannedAmount || 0) / servingSize);
    const eatenServ = typeof item.eatenServings === 'number'
      ? item.eatenServings
      : ((item.eatenAmount || 0) / servingSize);
    const remServ = typeof item.remainingServings === 'number'
      ? item.remainingServings
      : Math.max(0, plannedServ - eatenServ);

    const roundedRemaining = Math.round(item.remainingAmount || 0);
    const isCompleted = isDiscrete ? remServ <= 1e-6 : roundedRemaining <= 0;
    const remValFormatted = isDiscrete
      ? (isCompleted ? `<span class="remaining-zero-badge">0 servings</span>` : esc(formatServingLabel(remServ, 2)))
      : (isCompleted ? `<span class="remaining-zero-badge">0 ${esc(item.unit)}</span>` : `${roundedRemaining} ${esc(item.unit)}`);
    const plannedValFormatted = isDiscrete
      ? esc(formatServingLabel(plannedServ, 2))
      : `${Math.round(item.plannedAmount || 0)} ${esc(item.unit)}`;
    const inputVal = isDiscrete
      ? (eatenServ > 1e-6 ? formatServingNumber(eatenServ, 2) : '')
      : (item.eatenAmount > 0 ? (Math.round(item.eatenAmount * 10) / 10) : '');
    const inputUnitLabel = isDiscrete ? 'serv' : esc(item.unit);

    const customBadge = item.custom ? '<span class="custom-badge">CUSTOM</span>' : '';
    const unplannedBadge = item.unplanned ? '<span class="unplanned-tag">UNPLANNED</span>' : '';

    return `
      <tr class="consumption-row ${isCompleted ? 'is-completed' : ''}" data-food-id="${escAttr(item.foodDefinitionId)}" data-quantity-mode="${escAttr(mode)}" data-serving-size="${servingSize}">
        <td class="col-food">
          <span class="consumption-food-name">
            ${esc(item.name)}
            ${customBadge}
            ${unplannedBadge}
          </span>
          <span class="consumption-food-id">ID: ${esc(item.foodDefinitionId)}</span>
        </td>
        <td class="col-planned">
          ${plannedValFormatted}
        </td>
        <td class="col-ate">
          <div class="ate-input-cell">
            <input type="number" class="ate-so-far-input"
                   data-food-id="${escAttr(item.foodDefinitionId)}"
                   data-quantity-mode="${escAttr(mode)}"
                   data-serving-size="${servingSize}"
                   value="${inputVal}"
                   min="0" step="any" placeholder="0" inputmode="decimal"
                   aria-label="Ate so far for ${escAttr(item.name)}" />
            <span class="ate-input-unit">${inputUnitLabel}</span>
            <button type="button" class="btn-apply-eaten" data-food-id="${escAttr(item.foodDefinitionId)}" title="Apply to meal ingredients">Apply</button>
          </div>
        </td>
        <td class="col-remaining">
          ${remValFormatted}
        </td>
      </tr>
    `;
  }).join('');

  const formatBannerNutrientVal = _formatConsumptionVal;

  const eatenItemsHtml = [
    { key: 'calories', label: 'Calories', unit: 'kcal', decimals: 0 },
    { key: 'protein', label: 'Protein', unit: 'g', decimals: 1 },
    { key: 'carbs', label: 'Carbs', unit: 'g', decimals: 1 },
    { key: 'fat', label: 'Fat', unit: 'g', decimals: 1 },
    { key: 'fiber', label: 'Fiber', unit: 'g', decimals: 1 },
    { key: 'sodium', label: 'Sodium', unit: 'mg', decimals: 1 },
    { key: 'potassium', label: 'Potassium', unit: 'mg', decimals: 1 }
  ].map(n => `
    <div class="remaining-eaten-item">
      <span class="remaining-eaten-lbl">${n.label}</span>
      <span class="remaining-eaten-val" data-eaten-nutrient="${n.key}">${formatBannerNutrientVal(eatTotals[n.key], n.unit, n.decimals, Boolean(eatTotals[`${n.key}Unknown`]))}</span>
    </div>
  `).join('');

  const consumptionCollapsed = ui.getCollapseState('consumption-container');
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
              <div class="remaining-hero-title-group">
                <span class="remaining-hero-title">Left in plan</span>
                <span class="remaining-hero-note">Planned total minus eaten</span>
              </div>
            </div>

            <div class="remaining-cal-hero">
              <span class="remaining-macro-label remaining-cal-label">Calories</span>
              <span class="remaining-macro-val remaining-cal-val" data-nutrient="calories">${formatBannerNutrientVal(remTotals.calories, 'kcal', 0, Boolean(remTotals.caloriesUnknown))}</span>
            </div>

            <div class="remaining-macro-grid">
              <div class="remaining-macro-pill">
                <span class="remaining-macro-label">Protein</span>
                <span class="remaining-macro-val" data-nutrient="protein">${formatBannerNutrientVal(remTotals.protein, 'g', 1, Boolean(remTotals.proteinUnknown))}</span>
              </div>
              <div class="remaining-macro-pill">
                <span class="remaining-macro-label">Carbs</span>
                <span class="remaining-macro-val" data-nutrient="carbs">${formatBannerNutrientVal(remTotals.carbs, 'g', 1, Boolean(remTotals.carbsUnknown))}</span>
              </div>
              <div class="remaining-macro-pill">
                <span class="remaining-macro-label">Fat</span>
                <span class="remaining-macro-val" data-nutrient="fat">${formatBannerNutrientVal(remTotals.fat, 'g', 1, Boolean(remTotals.fatUnknown))}</span>
              </div>
            </div>

            <div class="remaining-micro-section">
              <div class="remaining-micro-heading">Micronutrients left in plan</div>
              <div class="remaining-micro-grid">
                <div class="remaining-macro-pill remaining-micro-pill">
                  <span class="remaining-macro-label">Fiber</span>
                  <span class="remaining-macro-val" data-nutrient="fiber">${formatBannerNutrientVal(remTotals.fiber, 'g', 1, remTotals.fiberUnknown)}</span>
                </div>
                <div class="remaining-macro-pill remaining-micro-pill">
                  <span class="remaining-macro-label">Sodium</span>
                  <span class="remaining-macro-val" data-nutrient="sodium">${formatBannerNutrientVal(remTotals.sodium, 'mg', 1, remTotals.sodiumUnknown)}</span>
                </div>
                <div class="remaining-macro-pill remaining-micro-pill">
                  <span class="remaining-macro-label">Potassium</span>
                  <span class="remaining-macro-val" data-nutrient="potassium">${formatBannerNutrientVal(remTotals.potassium, 'mg', 1, remTotals.potassiumUnknown)}</span>
                </div>
              </div>
            </div>

            <div class="remaining-eaten-panel">
              <div class="remaining-eaten-title">Eaten so far</div>
              <div class="remaining-eaten-grid">
                ${eatenItemsHtml}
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
      ui.toggleSectionCollapse('consumption-container');
    });

    consumptionHeader.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target.closest('button, input, select, a')) return;
        e.preventDefault();
        ui.toggleSectionCollapse('consumption-container');
      }
    });
  }

  const toPhysicalFromInput = (input, val) => {
    const num = (!isNaN(val) && val > 0) ? val : 0;
    const mode = input?.dataset?.quantityMode || 'continuous';
    const servSize = parseFloat(input?.dataset?.servingSize);
    if (mode === QUANTITY_MODES.DISCRETE && Number.isFinite(servSize) && servSize > 0) {
      return num * servSize;
    }
    return num;
  };

  container.querySelectorAll('.btn-apply-eaten').forEach(btn => {
    btn.addEventListener('click', function () {
      const foodId = this.dataset.foodId;
      const row = container.querySelector(`.consumption-row[data-food-id="${foodId}"]`);
      const input = row?.querySelector('.ate-so-far-input');
      if (!input) return;
      const val = parseFloat(input.value);
      const totalEaten = toPhysicalFromInput(input, val);
      applyConsolidatedToIngredients(foodId, totalEaten);
      consolidatedDraftByFoodId.delete(foodId);
      StateStorage.save();
      ui.renderResults({ scroll: false });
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
      const totalEaten = toPhysicalFromInput(this, val);
      if (isNaN(val) || totalEaten <= 0) {
        consolidatedDraftByFoodId.delete(foodId);
      } else {
        consolidatedDraftByFoodId.set(foodId, totalEaten);
      }
    });
  });
}

export function _formatConsumptionVal(val, unit, decimals, isUnknown) {
  if (val === null || val === undefined || typeof val !== 'number' || !Number.isFinite(val)) {
    return '<span class="dim-dash">—</span>';
  }
  const prefix = isUnknown ? '≥' : '';
  const numStr = decimals === 0 ? `${Math.round(val)}` : formatCleanNutrient(val, { decimals });
  return `${prefix}${numStr} <span class="unit">${unit}</span>`;
}

export function updateConsumptionDisplay(container) {
  if (!container) container = document.getElementById('consumption-container');
  if (!container || !state.result) return;

  const aggregated = aggregateIngredients(state.result, state.customFoods, state.eatenItems, state.ingredients);
  const consumption = calculateConsumption(aggregated);
  const remTotals = consumption.remainingTotals;
  const eatTotals = consumption.eatenTotals;

  const bannerSpecs = [
    { key: 'calories', unit: 'kcal', decimals: 0 },
    { key: 'protein', unit: 'g', decimals: 1 },
    { key: 'carbs', unit: 'g', decimals: 1 },
    { key: 'fat', unit: 'g', decimals: 1 },
    { key: 'fiber', unit: 'g', decimals: 1 },
    { key: 'sodium', unit: 'mg', decimals: 1 },
    { key: 'potassium', unit: 'mg', decimals: 1 }
  ];

  bannerSpecs.forEach(({ key, unit, decimals }) => {
    const eatenEl = container.querySelector(`.remaining-eaten-val[data-eaten-nutrient="${key}"]`);
    if (eatenEl) {
      eatenEl.innerHTML = _formatConsumptionVal(eatTotals[key], unit, decimals, Boolean(eatTotals[`${key}Unknown`]));
    }
    const remEl = container.querySelector(`.remaining-macro-val[data-nutrient="${key}"]`);
    if (remEl) {
      remEl.innerHTML = _formatConsumptionVal(remTotals[key], unit, decimals, Boolean(remTotals[`${key}Unknown`]));
    }
  });

  consumption.items.forEach(item => {
    const row = container.querySelector(`.consumption-row[data-food-id="${item.foodDefinitionId}"]`);
    if (row) {
      const mode = item.quantityMode || resolveFoodQuantityMode(item, state.ingredients);
      const isDiscrete = mode === QUANTITY_MODES.DISCRETE;
      const remServ = typeof item.remainingServings === 'number'
        ? item.remainingServings
        : ((item.remainingAmount || 0) / (resolveServingSize(item, state.ingredients) || 1));
      const roundedRemaining = Math.round(item.remainingAmount || 0);
      const isCompleted = isDiscrete ? remServ <= 1e-6 : roundedRemaining <= 0;
      row.classList.toggle('is-completed', isCompleted);

      const remTd = row.querySelector('.col-remaining');
      if (remTd) {
        if (isDiscrete) {
          remTd.innerHTML = isCompleted
            ? `<span class="remaining-zero-badge">0 servings</span>`
            : esc(formatServingLabel(remServ, 2));
        } else {
          remTd.innerHTML = isCompleted
            ? `<span class="remaining-zero-badge">0 ${esc(item.unit)}</span>`
            : `${roundedRemaining} ${esc(item.unit)}`;
        }
      }
    }
  });
}
