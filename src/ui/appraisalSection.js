// UI: ingredient appraisal key, pills and detail view
import { state } from '../core/state.js';
import { APPRAISAL_METRICS, appraiseIngredient } from '../core/appraiser.js';
import { formatMathHtml } from '../core/mathRender.js';
import { esc, escAttr } from './html.js';

const selectedAppraisalByIngId = {};
const appraisalServingsByIngId = {};

export function clearIngredientAppraisalState(ingId) {
  if (!ingId) return;
  delete selectedAppraisalByIngId[ingId];
  delete appraisalServingsByIngId[ingId];
}
export function renderAppraisalKey() {
  const keyEl = document.getElementById('appraisal-key');
  const toggleBtn = document.getElementById('appraisal-key-toggle-btn');

  if (toggleBtn && typeof toggleBtn.addEventListener === 'function' && !toggleBtn.dataset?.bound) {
    if (toggleBtn.dataset) toggleBtn.dataset.bound = 'true';
    toggleBtn.addEventListener('click', () => {
      const panel = document.getElementById('appraisal-key');
      if (!panel) return;
      const isNowHidden = panel.classList.toggle('hidden');
      toggleBtn.setAttribute('aria-expanded', isNowHidden ? 'false' : 'true');
      toggleBtn.classList.toggle('active', !isNowHidden);
    });
  }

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
        <div class="appraisal-key-meta">
          <span>0.00–1.00 scale</span>
          <span>N/A = missing or inapplicable</span>
          <span>Select score pill for math</span>
        </div>
      </div>
      <div class="appraisal-key-note">Descriptive comparison heuristics only, not clinically validated measures of ingredient healthfulness.</div>
    </div>
    <div class="appraisal-key-groups">
      ${renderGroup('Intrinsic Quality', intrinsicMetrics)}
      ${renderGroup('Serving Contribution', servingMetrics)}
    </div>
  `;
}

export function _renderAppraisalPillsHtml(metrics, idx, selectedMetricId) {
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
}

export function _renderAppraisalDetailInnerHtml(selectedMetric, idx) {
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
        <span class="appraisal-detail-val appraisal-math">${selectedMetric.rawFormulaHtml || formatMathHtml(selectedMetric.rawFormula)}</span>
      </div>
      <div class="appraisal-detail-row">
        <span class="appraisal-detail-lbl">Scoring Fn</span>
        <span class="appraisal-detail-val appraisal-math">${selectedMetric.scoringFormulaHtml || formatMathHtml(selectedMetric.scoringFormula)}</span>
      </div>
      <div class="appraisal-detail-row">
        <span class="appraisal-detail-lbl">Calculation</span>
        <span class="appraisal-detail-val appraisal-math">${selectedMetric.scoringEvaluatedHtml || formatMathHtml(selectedMetric.scoringEvaluated)}</span>
      </div>
      <div class="appraisal-detail-row">
        <span class="appraisal-detail-lbl">Parameters</span>
        <span class="appraisal-detail-val appraisal-math">${selectedMetric.paramsDisplayHtml || formatMathHtml(selectedMetric.paramsDisplay)}</span>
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
}

export function _getIngredientAppraisalServings(ing, idx) {
  const ingKey = ing?.id || String(idx);
  const val = appraisalServingsByIngId[ingKey];
  if (val === undefined || val === null) return 1;
  return val;
}

export function _formatServingContextLabel(ing, servingsVal) {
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
}

export function buildIngredientAppraisalInnerHtml(ing, idx) {
  const ingKey = ing.id || String(idx);
  const servingsVal = _getIngredientAppraisalServings(ing, idx);
  const appraisal = appraiseIngredient(ing, { servings: servingsVal });
  const selectedMetricId = selectedAppraisalByIngId[ingKey] || null;
  const selectedMetric = selectedMetricId
    ? appraisal.all.find(m => m.id === selectedMetricId) || null
    : null;

  const detailHtml = selectedMetric
    ? `<div class="appraisal-detail" role="region" aria-label="${escAttr(selectedMetric.name)} details">${_renderAppraisalDetailInnerHtml(selectedMetric, idx)}</div>`
    : '<div class="appraisal-detail hidden"></div>';

  const servingInputVal = servingsVal === '' ? '' : String(servingsVal);
  const servingQtyLabel = _formatServingContextLabel(ing, servingsVal);

  return `
    <div class="ing-appraisal-rows">
      <div class="ing-appraisal-group">
        <div class="ing-appraisal-group-meta">
          <span class="ing-appraisal-group-lbl">Intrinsic</span>
        </div>
        <div class="ing-appraisal-pills" data-group="intrinsic">${_renderAppraisalPillsHtml(appraisal.intrinsic, idx, selectedMetricId)}</div>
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
        <div class="ing-appraisal-pills" data-group="serving">${_renderAppraisalPillsHtml(appraisal.serving, idx, selectedMetricId)}</div>
      </div>
    </div>
    ${detailHtml}
  `;
}

export function _bindAppraisalPillAndCloseEvents(wrapEl) {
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
      updateIngredientAppraisal(cardIdx);
    });
  });

  const closeBtn = wrapEl.querySelector('.appraisal-detail-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      const cardIdx = parseInt(closeBtn.dataset.i, 10);
      const ing = state.ingredients[cardIdx];
      const ingKey = ing?.id || String(cardIdx);
      delete selectedAppraisalByIngId[ingKey];
      updateIngredientAppraisal(cardIdx);
    });
  }
}

export function bindAppraisalCardEvents(wrapEl, _idx) {
  if (!wrapEl) return;
  _bindAppraisalPillAndCloseEvents(wrapEl);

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
        servingPillsEl.innerHTML = _renderAppraisalPillsHtml(appraisal.serving, cardIdx, selectedMetricId);
        if (qtyEl) {
          qtyEl.textContent = _formatServingContextLabel(ing, parsed);
        }
        if (detailEl) {
          const selectedMetric = selectedMetricId
            ? appraisal.all.find(m => m.id === selectedMetricId) || null
            : null;
          if (selectedMetric) {
            detailEl.classList.remove('hidden');
            detailEl.setAttribute('role', 'region');
            detailEl.setAttribute('aria-label', `${selectedMetric.name} details`);
            detailEl.innerHTML = _renderAppraisalDetailInnerHtml(selectedMetric, cardIdx);
          } else {
            detailEl.classList.add('hidden');
            detailEl.innerHTML = '';
          }
        }
        _bindAppraisalPillAndCloseEvents(wrapEl);
      } else {
        updateIngredientAppraisal(cardIdx);
      }
    });
  }
}

export function updateIngredientAppraisal(idx) {
  const container = document.getElementById('ingredient-list');
  if (!container) return;
  const ing = state.ingredients[idx];
  if (!ing) return;
  const wrap = container.querySelector(`.ing-appraisal-wrap[data-i="${idx}"]`);
  if (!wrap) return;
  wrap.innerHTML = buildIngredientAppraisalInnerHtml(ing, idx);
  bindAppraisalCardEvents(wrap, idx);
}
