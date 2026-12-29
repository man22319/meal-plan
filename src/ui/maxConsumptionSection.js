// UI: maximum single-ingredient consumption (math: core/maxConsumption.js)
import { resolveAvailability, state, findIngredientById, DEFAULT_MAX_TOTAL_ERROR } from '../core/state.js';
import { findMaxIngredientConsumption } from '../core/maxConsumption.js';
import { resolveIngredientMeasurement, validateIngredientMacros } from '../core/customFoods.js';
import { formatServingLabel } from '../core/units.js';
import { formatQuantity } from '../core/formatters.js';
import { formatCleanNutrient } from '../core/nutrients.js';
import { esc } from './html.js';
export function syncMaxConsumptionDefaultThreshold(force = false) {
  const thresholdInput = document.getElementById('max-consumption-threshold-input');
  if (!thresholdInput) return;
  if (force) {
    delete thresholdInput.dataset.userModified;
  }
  if (!thresholdInput.dataset.userModified) {
    thresholdInput.value = state.maxTotalError ?? DEFAULT_MAX_TOTAL_ERROR;
  }
}

export function updateMaxConsumptionPreview() {
  const idInput = document.getElementById('max-consumption-id-input');
  const checkLabel = document.getElementById('max-consumption-check-label');
  const checkUnitDisplay = document.getElementById('max-consumption-check-unit-display');
  const limitLabel = document.getElementById('max-consumption-limit-label');
  const unitDisplay = document.getElementById('max-consumption-unit-display');
  const previewEl = document.getElementById('max-consumption-preview');
  const errorEl = document.getElementById('max-consumption-error');

  if (!idInput || !previewEl || !errorEl) return;

  const resetMeta = () => {
    if (unitDisplay) unitDisplay.textContent = '—';
    if (checkUnitDisplay) checkUnitDisplay.textContent = '—';
    if (limitLabel) limitLabel.textContent = 'Max Limit (Optional)';
    if (checkLabel) checkLabel.textContent = 'Check Amount (Optional)';
  };

  const idVal = idInput.value.trim();
  if (!idVal) {
    resetMeta();
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.add('hidden');
    errorEl.textContent = '';
    return;
  }

  const ing = findIngredientById(idVal, state.ingredients);
  if (!ing) {
    resetMeta();
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.remove('hidden');
    errorEl.textContent = 'That ingredient ID does not exist. Check the ID shown on the ingredient card and try again.';
    return;
  }

  const meta = resolveIngredientMeasurement(ing);
  if (!meta.valid) {
    resetMeta();
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.remove('hidden');
    errorEl.textContent = meta.error;
    return;
  }

  if (unitDisplay) unitDisplay.textContent = meta.unit;
  if (checkUnitDisplay) checkUnitDisplay.textContent = meta.unit;
  if (limitLabel) limitLabel.textContent = `Max Limit (${meta.unit}, opt.)`;
  if (checkLabel) checkLabel.textContent = meta.mode === 'discrete' ? 'Check Servings (opt.)' : `Check Amount (${meta.unit}, opt.)`;

  const macroCheck = validateIngredientMacros(ing);
  if (!macroCheck.valid) {
    previewEl.classList.add('hidden');
    previewEl.innerHTML = '';
    errorEl.classList.remove('hidden');
    errorEl.textContent = macroCheck.error;
    return;
  }

  errorEl.classList.add('hidden');
  errorEl.textContent = '';

  const avail = resolveAvailability(ing.availability);
  const modeLabel = meta.mode === 'discrete'
    ? `Discrete · 1 serving = ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`
    : `Continuous · Serving size: ${formatQuantity(meta.servingSize)} ${esc(meta.servingUnit)}`;
  const availTag = avail !== 'normal' ? ` · Availability: ${avail}` : '';
  const estTag = macroCheck.hasEstimates ? ' · Contains estimated nutrition' : '';

  previewEl.classList.remove('hidden');
  previewEl.innerHTML = `
    <div class="preview-header">
      <span class="preview-found-title">Found: ${esc(ing.name)}</span>
      <span class="preview-serving-info">ID: ${esc(ing.id)} · ${modeLabel}${esc(availTag)}${esc(estTag)}</span>
    </div>
  `;
}

export function renderMaxConsumptionSection({ resetThreshold = false } = {}) {
  const idInput = document.getElementById('max-consumption-id-input');
  const thresholdInput = document.getElementById('max-consumption-threshold-input');
  const checkInput = document.getElementById('max-consumption-check-input');
  const limitInput = document.getElementById('max-consumption-limit-input');
  const respectBoundsEl = document.getElementById('max-consumption-respect-bounds');
  const calcBtn = document.getElementById('calc-max-consumption-btn');
  const resultEl = document.getElementById('max-consumption-result');
  const errorEl = document.getElementById('max-consumption-error');

  if (!idInput || !thresholdInput || !calcBtn) return;

  syncMaxConsumptionDefaultThreshold(resetThreshold);
  updateMaxConsumptionPreview();

  if (!idInput.dataset.maxConsumptionBound) {
    idInput.dataset.maxConsumptionBound = 'true';
    idInput.addEventListener('input', () => updateMaxConsumptionPreview());
  }

  if (!thresholdInput.dataset.maxConsumptionBound) {
    thresholdInput.dataset.maxConsumptionBound = 'true';
    const markModified = () => {
      thresholdInput.dataset.userModified = 'true';
    };
    thresholdInput.addEventListener('input', markModified);
    thresholdInput.addEventListener('change', markModified);
  }

  if (!calcBtn.dataset.maxConsumptionBound) {
    calcBtn.dataset.maxConsumptionBound = 'true';
    let mscRequestSeq = 0;
    calcBtn.addEventListener('click', () => {
      const currentRequestId = ++mscRequestSeq;
      if (resultEl) {
        resultEl.classList.add('hidden');
        resultEl.innerHTML = '';
        resultEl.className = 'max-consumption-result hidden';
      }
      if (errorEl) {
        errorEl.classList.add('hidden');
        errorEl.textContent = '';
      }

      if (thresholdInput.validity?.badInput) {
        if (errorEl) {
          errorEl.classList.remove('hidden');
          errorEl.textContent = 'Maximum allowed error must be a non-negative number.';
        }
        return;
      }
      if (checkInput?.validity?.badInput) {
        if (errorEl) {
          errorEl.classList.remove('hidden');
          errorEl.textContent = 'Enter a valid test amount greater than 0.';
        }
        return;
      }
      if (limitInput?.validity?.badInput) {
        if (errorEl) {
          errorEl.classList.remove('hidden');
          errorEl.textContent = 'Optional quantity limit must be a positive number.';
        }
        return;
      }

      const foodId = idInput.value.trim();
      const thresholdRaw = thresholdInput.value.trim();
      const checkRaw = checkInput ? checkInput.value.trim() : '';
      const limitRaw = limitInput ? limitInput.value.trim() : '';
      const respectBounds = respectBoundsEl ? Boolean(respectBoundsEl.checked) : true;

      const outcome = findMaxIngredientConsumption(
        foodId,
        {
          threshold: thresholdRaw,
          checkQuantity: checkRaw === '' ? null : checkRaw,
          maxQuantity: limitRaw === '' ? null : limitRaw,
          respectBounds
        },
        state
      );

      // Guard against stale / out-of-order responses
      if (currentRequestId !== mscRequestSeq) return;

      if (!outcome.success) {
        if (errorEl) {
          errorEl.classList.remove('hidden');
          errorEl.textContent = outcome.error;
        }
        return;
      }

      if (!resultEl) return;

      const estDetail = Array.isArray(outcome.estimatedNutrients) && outcome.estimatedNutrients.length > 0
        ? ` (${outcome.estimatedNutrients.map(e => e.range ? `${e.nutrient} [${formatCleanNutrient(e.range.min)}–${formatCleanNutrient(e.range.max)}]` : `${e.nutrient} estimated`).join(', ')})`
        : '';
      const noteHtml = outcome.hasEstimates
        ? `<div class="max-consumption-note">Modeled feasibility is deterministic using estimated/midpoint nutritional values${esc(estDetail)} and does not guarantee real-world nutritional certainty.</div>`
        : '<div class="max-consumption-note">Modeled feasibility is deterministic under the current ingredient definitions and solver constraints.</div>';

      const limitsListHtml = Array.isArray(outcome.limitingConstraints) && outcome.limitingConstraints.length > 0
        ? `<ul class="max-consumption-limits">${outcome.limitingConstraints.map(c => `<li>${esc(c)}</li>`).join('')}</ul>`
        : '<span>—</span>';

      const formatErrVal = (v) => {
        if (v === null || v === undefined) return 'Unavailable';
        if (!Number.isFinite(v)) return '∞ (zero-target violation)';
        return `${v.toFixed(2)}%`;
      };

      const formatTargetCell = (row) => {
        if (row.state === 'unconfigured') return '—';
        if (row.mode === 'range' && row.targetRange) {
          return `${formatCleanNutrient(row.targetRange.min, { decimals: row.decimals })}–${formatCleanNutrient(row.targetRange.max, { decimals: row.decimals })} ${row.unit}`;
        }
        if (typeof row.target !== 'number' || !Number.isFinite(row.target)) return '—';
        const op = row.mode === 'min' ? '≥ ' : (row.mode === 'max' ? '≤ ' : '');
        return `${op}${formatCleanNutrient(row.target, { decimals: row.decimals })} ${row.unit}`;
      };

      const formatChangeTag = (change) => {
        if (change === 'improved') return '<span class="mc-change-tag mc-change-improved">Improved</span>';
        if (change === 'worsened') return '<span class="mc-change-tag mc-change-worsened">Worsened</span>';
        if (change === 'unknown') return '<span class="mc-change-tag mc-change-unknown">Unknown</span>';
        if (change === 'unconfigured') return '<span class="mc-change-tag mc-change-unconfigured">No target</span>';
        return '<span class="mc-change-tag mc-change-unchanged">Unchanged</span>';
      };

      const renderBreakdownTable = (rows) => {
        if (!Array.isArray(rows) || rows.length === 0) return '';
        const bodyRows = rows.map(row => {
          const modeTag = row.configured
            ? `<span class="mc-mode-tag">(${row.mode === 'min' ? 'min' : (row.mode === 'max' ? 'max' : (row.mode === 'range' ? 'range' : 'target'))})</span>`
            : '';
          const curStr = row.currentUnknown
            ? (row.current !== null ? `${formatCleanNutrient(row.current, { decimals: row.decimals })}*` : 'Unknown')
            : (row.current !== null ? formatCleanNutrient(row.current, { decimals: row.decimals }) : '—');
          const projStr = row.projectedUnknown
            ? (row.projected !== null ? `${formatCleanNutrient(row.projected, { decimals: row.decimals })}*` : 'Unknown')
            : (row.projected !== null ? formatCleanNutrient(row.projected, { decimals: row.decimals }) : '—');
          const devStr = row.state === 'unknown'
            ? 'Unknown'
            : (row.state === 'unconfigured'
              ? '—'
              : (row.deviation !== null ? `${formatCleanNutrient(row.deviation, { decimals: row.decimals })} ${row.unit}` : '—'));
          const pctStr = row.state === 'unknown'
            ? 'Unknown'
            : (row.state === 'unconfigured'
              ? '—'
              : (row.zeroTargetViolation
                ? 'Zero-bound'
                : (Number.isFinite(row.errorContribution) ? `${row.errorContribution.toFixed(2)}%` : '—')));
          return `
            <tr>
              <td>${esc(row.label)} ${modeTag}</td>
              <td class="mc-num">${esc(curStr)}</td>
              <td class="mc-num">${esc(formatTargetCell(row))}</td>
              <td class="mc-num">${esc(projStr)}</td>
              <td class="mc-num">${esc(devStr)}</td>
              <td class="mc-num">${esc(pctStr)}</td>
              <td>${formatChangeTag(row.change)}</td>
            </tr>
          `;
        }).join('');
        return `
          <div class="mc-block">
            <div class="mc-section-title">Seven-Dimension Nutritional Breakdown</div>
            <div class="table-responsive">
              <table class="max-consumption-table">
                <thead>
                  <tr>
                    <th>Nutrient</th>
                    <th class="mc-num">Current</th>
                    <th class="mc-num">Target</th>
                    <th class="mc-num">Projected</th>
                    <th class="mc-num">Deviation</th>
                    <th class="mc-num">% Error</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>${bodyRows}</tbody>
              </table>
            </div>
          </div>
        `;
      };

      const renderContributors = (contributors, totalError) => {
        if (!Array.isArray(contributors) || contributors.length === 0) {
          return `
            <div class="mc-block">
              <div class="mc-section-title">Error Contribution by Nutrient</div>
              <div class="max-consumption-note">No unfavorable deviations across configured, evaluable nutrients (0.00% total error).</div>
            </div>
          `;
        }
        const rowsHtml = contributors.map(c => {
          const widthPct = (Number.isFinite(totalError) && totalError > 0 && Number.isFinite(c.errorContribution))
            ? Math.max(2, Math.min(100, (c.errorContribution / totalError) * 100))
            : 100;
          const shareText = (c.shareOfTotalError !== null && Number.isFinite(c.shareOfTotalError))
            ? ` (${c.shareOfTotalError.toFixed(0)}% of E)`
            : '';
          const valText = c.zeroTargetViolation
            ? 'Zero-bound violated'
            : `${c.errorContribution.toFixed(2)}%${shareText}`;
          const dirSuffix = c.mode === 'min' || c.direction === 'below_range'
            ? ' below min'
            : (c.mode === 'max' || c.direction === 'above_range' ? ' above max' : '');
          return `
            <div class="mc-contrib-row">
              <span class="mc-contrib-label">${esc(c.label)}${esc(dirSuffix)}</span>
              <div class="mc-contrib-bar-track"><div class="mc-contrib-bar-fill" style="width:${widthPct.toFixed(1)}%"></div></div>
              <span class="mc-contrib-val">${esc(valText)}</span>
            </div>
          `;
        }).join('');
        return `
          <div class="mc-block">
            <div class="mc-section-title">Error Contribution by Nutrient (Sorted by Impact)</div>
            <div class="mc-contrib-list">${rowsHtml}</div>
          </div>
        `;
      };

      const renderTradeoffTable = (points, maxQty, recommendedQty) => {
        if (!Array.isArray(points) || points.length <= 1) return '';
        const rows = points.map(pt => {
          const isMax = Math.abs(pt.quantity - maxQty) <= 1e-6;
          const isRec = recommendedQty !== null && Math.abs(pt.quantity - recommendedQty) <= 1e-6;
          const flags = [
            isMax ? 'Max' : null,
            isRec ? 'Min Err' : null
          ].filter(Boolean).join(' / ');
          const qtyLabel = outcome.measurementMode === 'discrete'
            ? formatServingLabel(pt.quantity, 2)
            : `${formatQuantity(pt.quantity)} ${pt.unit}`;
          const errStr = pt.feasible ? formatErrVal(pt.totalError) : 'Infeasible';
          return `
            <tr class="${isMax || isRec ? 'mc-tradeoff-active' : ''}">
              <td>${esc(qtyLabel)}</td>
              <td class="mc-num">${esc(errStr)}</td>
              <td>${esc(pt.feasible ? (flags || 'Feasible') : 'Infeasible')}</td>
            </tr>
          `;
        }).join('');
        return `
          <div class="mc-block">
            <div class="mc-section-title">Quantity vs. Error Tradeoff</div>
            <div class="table-responsive">
              <table class="max-consumption-table">
                <thead><tr><th>Quantity</th><th class="mc-num">Min 7D Error</th><th>Note</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
        `;
      };

      const stageCert = outcome.stageCertification;
      const certLineHtml = stageCert
        ? `<span class="mc-cert-status">Stage A (Max): ${esc(stageCert.stageA?.certification || stageCert.stageA?.solverStatus || '—')} · Stage B (Min Err): ${esc(stageCert.stageB?.certification || stageCert.stageB?.solverStatus || '—')}</span>`
        : '';

      const formatDeltaLabel = (delta) => {
        if (typeof delta !== 'number' || !Number.isFinite(delta)) return 'Unavailable';
        if (delta < -0.005) return `−${Math.abs(delta).toFixed(2)}% (Improves plan)`;
        if (delta > 0.005) return `+${delta.toFixed(2)}% (Worsens plan)`;
        return '0.00% (Unchanged)';
      };

      const renderPostOptSummaryRows = (req) => {
        if (!req) return '';
        const optStatus = req.optimizationStatusLabel || req.optimizationStatus || 'Unavailable';
        const baseStatus = req.baseline?.optimizationStatusLabel || req.baseline?.optimizationStatus || 'Unavailable';
        const baseErrStr = formatErrVal(req.baselineError);
        const projErrStr = req.feasible ? formatErrVal(req.projectedError) : (req.optimizationStatusLabel || 'Unavailable');
        const deltaStr = req.feasible ? formatDeltaLabel(req.errorDelta) : 'Unavailable';
        return `
          <tr><td class="mc-metric">Optimization status (proposed)</td><td class="mc-val">${esc(optStatus)}</td></tr>
          <tr><td class="mc-metric">Current optimized deviation (baseline)</td><td class="mc-val">${esc(baseErrStr)} (${esc(baseStatus)})</td></tr>
          <tr><td class="mc-metric">Projected optimized deviation</td><td class="mc-val">${esc(projErrStr)}</td></tr>
          <tr><td class="mc-metric">Change in deviation</td><td class="mc-val">${esc(deltaStr)}</td></tr>
        `;
      };

      const renderRequestedNotice = (req) => {
        if (!req) return '';
        if (req.optimizationStatus === 'FEASIBLE') {
          return `<div class="mc-notice-box">Feasible solution (optimality not proven): ${esc(req.statusReason || 'Solver returned a valid feasible plan without proving optimality.')}</div>`;
        }
        if (req.optimizationStatus === 'TIMEOUT' || req.optimizationStatus === 'NUMERICAL_FAILURE' || req.optimizationStatus === 'INFEASIBLE') {
          return `<div class="mc-notice-box">${esc(req.optimizationStatusLabel || req.optimizationStatus)}: ${esc(req.statusReason || req.message || 'No reliable optimized prediction available.')}</div>`;
        }
        return '';
      };

      const rc = outcome.requestedCheck;
      const activeBreakdown = (rc && Array.isArray(rc.perNutrientBreakdown) && rc.perNutrientBreakdown.length > 0)
        ? rc.perNutrientBreakdown
        : outcome.perNutrientBreakdown;
      const activeContributors = (rc && Array.isArray(rc.contributorDetails))
        ? rc.contributorDetails
        : outcome.contributors;
      const activeContribTotal = (rc && Number.isFinite(rc.projectedError))
        ? rc.projectedError
        : outcome.totalError;
      const activeBreakdownTitle = (rc && rc.feasible)
        ? 'Post-Optimization Seven-Dimension Breakdown (Checked Amount)'
        : 'Seven-Dimension Nutritional Breakdown';

      const renderBreakdownWithTitle = (rows, titleText) => {
        const tableHtml = renderBreakdownTable(rows);
        if (!tableHtml || !titleText) return tableHtml;
        return tableHtml.replace('Seven-Dimension Nutritional Breakdown', esc(titleText));
      };

      if (outcome.status === 'SOLVER_FAILURE') {
        const failureLabel = outcome.optimizationStatusLabel || outcome.solverStatus || 'Solver failure';
        const failureRows = rc
          ? `
            <div class="table-responsive">
              <table class="max-consumption-table">
                <thead><tr><th>Metric</th><th>Result</th></tr></thead>
                <tbody>
                  <tr><td class="mc-metric">Ingredient</td><td class="mc-val">${esc(outcome.ingredientName)} (${esc(outcome.ingredientId)})</td></tr>
                  ${renderPostOptSummaryRows(rc)}
                </tbody>
              </table>
            </div>
            ${renderRequestedNotice(rc)}
            ${rc.feasible ? renderContributors(activeContributors, activeContribTotal) : ''}
            ${rc.feasible ? renderBreakdownWithTitle(activeBreakdown, activeBreakdownTitle) : ''}
          `
          : '';
        resultEl.innerHTML = `
          <div class="mc-header-row">
            <div class="mc-result-badge mc-badge-neutral">${esc(failureLabel.toUpperCase())} — RELIABILITY CHECK FAILED</div>
          </div>
          <div class="mc-result-details">${esc(outcome.statusReason || outcome.error || outcome.message || 'Optimization did not converge reliably.')}</div>
          ${failureRows}
        `;
        resultEl.className = 'max-consumption-result mc-outcome-failure';
        return;
      }

      const threshPct = outcome.threshold.toFixed(2);
      const evalCount = outcome.errorDetails?.evaluatedNutrients?.length ?? 0;
      const unkList = (rc && Array.isArray(rc.unknownNutrients) && rc.unknownNutrients.length > 0)
        ? rc.unknownNutrients
        : (Array.isArray(outcome.unknownNutrients) ? outcome.unknownNutrients : []);
      const unkHtml = unkList.length > 0
        ? `<div class="mc-notice-box">Unknown / unevaluable configured nutrient(s): ${esc(unkList.map(u => `${u.label || u.nutrient} (${u.reason || 'missing_intake'})`).join(', '))}. Missing data is never treated as 0.</div>`
        : '';

      let requestedRows = '';
      if (rc) {
        const reqQtyStr = outcome.measurementMode === 'discrete'
          ? formatServingLabel(rc.quantity, 2)
          : `${formatQuantity(rc.quantity)} ${esc(rc.unit)}`;
        const reqBoundNote = !rc.withinBounds && rc.boundViolations.length > 0
          ? ` · ${esc(rc.boundViolations[0])}`
          : '';
        requestedRows = `
          <tr><td class="mc-metric">Checked amount</td><td class="mc-val">${reqQtyStr} — ${rc.compatible ? 'WITHIN LIMITS' : 'EXCEEDS LIMITS'}${reqBoundNote}</td></tr>
          ${renderPostOptSummaryRows(rc)}
        `;
      }

      const fmtQtyUnit = (q) => (q === null || q === undefined || !Number.isFinite(q))
        ? '—'
        : (outcome.measurementMode === 'discrete'
          ? formatServingLabel(q, 2)
          : `${formatQuantity(q)} ${outcome.unit}`);

      const renderSearchMetaRows = () => {
        const rows = [];
        if (typeof outcome.theoreticalMaxQuantity === 'number' && Number.isFinite(outcome.theoreticalMaxQuantity)) {
          const theoErr = (typeof outcome.theoreticalMinError === 'number' && Number.isFinite(outcome.theoreticalMinError))
            ? ` (${outcome.theoreticalMinError.toFixed(2)}% min err; upper bound, not guaranteed under production objective)`
            : ' (upper bound, not guaranteed under production objective)';
          rows.push(`<tr><td class="mc-metric">Theoretical max (upper bound)</td><td class="mc-val mc-val-muted">${esc(fmtQtyUnit(outcome.theoreticalMaxQuantity))}${esc(theoErr)}</td></tr>`);
        }
        if (outcome.boundaryCertification) {
          const exactLabel = outcome.isExactBoundary ? 'Exact' : 'Approximate';
          const certText = outcome.boundaryCertificationLabel || outcome.boundaryCertification;
          rows.push(`<tr><td class="mc-metric">Search certification</td><td class="mc-val">${esc(certText)} · ${esc(exactLabel)}</td></tr>`);
        }
        if (outcome.searchCoverage) {
          const sc = outcome.searchCoverage;
          const resText = sc.mode === 'discrete'
            ? `1 serving step · ${outcome.evaluatedPointCount ?? sc.gridPoints} point(s) evaluated`
            : (sc.gridStep > 0
              ? `${formatQuantity(sc.gridStep)} ${outcome.unit} coarse step (${sc.gridPoints}-pt grid) · ${outcome.evaluatedPointCount ?? sc.gridPoints} point(s) evaluated`
              : `${outcome.evaluatedPointCount ?? 1} point(s) evaluated (upper bound verified)`);
          rows.push(`<tr><td class="mc-metric">Search resolution</td><td class="mc-val mc-val-muted">${esc(resText)}</td></tr>`);
          if (sc.mode === 'continuous' && outcome.highestVerifiedPassingQuantity !== null && outcome.highestVerifiedPassingQuantity !== undefined) {
            const failStr = (outcome.nearestVerifiedFailingQuantity !== null && outcome.nearestVerifiedFailingQuantity !== undefined)
              ? fmtQtyUnit(outcome.nearestVerifiedFailingQuantity)
              : 'None in range';
            rows.push(`<tr><td class="mc-metric">Passing / nearest failing</td><td class="mc-val mc-val-muted">${esc(fmtQtyUnit(outcome.highestVerifiedPassingQuantity))} / ${esc(failStr)}</td></tr>`);
          }
        }
        return rows.join('');
      };

      const renderBoundaryVerificationBlock = () => {
        const bv = outcome.boundaryVerification;
        if (!bv || !bv.atMax) return '';
        const fmtPt = (label, pt) => {
          if (!pt) return `<tr><td>${esc(label)}</td><td class="mc-num">—</td><td class="mc-num">—</td><td>Outside valid bounds</td></tr>`;
          const errStr = pt.feasible ? formatErrVal(pt.totalError) : (pt.optimizationStatusLabel || 'Unavailable');
          const st = pt.indeterminate
            ? `${pt.optimizationStatusLabel || 'Indeterminate'} (not failing)`
            : (pt.compatible ? 'Within limits' : (pt.feasible ? 'Exceeds threshold' : 'Infeasible'));
          return `<tr><td>${esc(label)}</td><td class="mc-num">${esc(fmtQtyUnit(pt.quantity))}</td><td class="mc-num">${esc(errStr)}</td><td>${esc(st)}</td></tr>`;
        };
        return `
          <div class="mc-block">
            <div class="mc-section-title">Boundary Verification (Production Solver)</div>
            <div class="table-responsive">
              <table class="max-consumption-table">
                <thead><tr><th>Point</th><th class="mc-num">Quantity</th><th class="mc-num">7D Error</th><th>Status</th></tr></thead>
                <tbody>
                  ${fmtPt('Below max', bv.belowMax)}
                  ${fmtPt('At max', bv.atMax)}
                  ${fmtPt('Above max', bv.aboveMax)}
                </tbody>
              </table>
            </div>
          </div>
        `;
      };

      if (!outcome.feasible || outcome.status === 'INFEASIBLE' || outcome.status === 'SEARCH_INCOMPLETE') {
        const isIncomplete = outcome.status === 'SEARCH_INCOMPLETE' || outcome.boundaryCertification === 'SEARCH_INCOMPLETE';
        const minErrStr = Number.isFinite(outcome.minErrorAtMax)
          ? `${outcome.minErrorAtMax.toFixed(2)}%`
          : (Number.isFinite(outcome.totalError) ? `${outcome.totalError.toFixed(2)}%` : 'Infeasible');
        const badgeTitle = isIncomplete
          ? 'SEARCH INCOMPLETE — BOUNDARY NOT ESTABLISHED'
          : (rc ? 'INFEASIBLE — EXCEEDS CONSTRAINTS' : 'INFEASIBLE UNDER CONSTRAINTS');
        resultEl.innerHTML = `
          <div class="mc-header-row">
            <div class="mc-result-badge ${isIncomplete ? 'mc-badge-neutral' : 'mc-badge-infeasible'}">${badgeTitle}</div>
            ${certLineHtml}
          </div>
          ${renderRequestedNotice(rc)}
          ${unkHtml}
          <div class="table-responsive">
            <table class="max-consumption-table">
              <thead><tr><th>Metric</th><th>Result</th></tr></thead>
              <tbody>
                <tr><td class="mc-metric">Ingredient</td><td class="mc-val">${esc(outcome.ingredientName)} (${esc(outcome.ingredientId)})</td></tr>
                ${requestedRows}
                <tr><td class="mc-metric">Production-consistent max</td><td class="mc-val mc-val-muted">—</td></tr>
                ${renderSearchMetaRows()}
                <tr><td class="mc-metric">Minimum achievable error</td><td class="mc-val">${esc(minErrStr)}</td></tr>
                <tr><td class="mc-metric">Maximum allowed error</td><td class="mc-val">${threshPct}% (${evalCount}/7 active)</td></tr>
                <tr><td class="mc-metric">Status</td><td class="mc-val">${esc(outcome.boundaryCertificationLabel || outcome.optimizationStatusLabel || 'Infeasible')} (${esc(outcome.limitingReason || 'CONSTRAINTS')})</td></tr>
                <tr><td class="mc-metric">Limiting constraints</td><td class="mc-val">${limitsListHtml}</td></tr>
              </tbody>
            </table>
          </div>
          ${renderContributors(activeContributors, activeContribTotal)}
          ${renderBreakdownWithTitle(activeBreakdown, activeBreakdownTitle)}
          <div class="max-consumption-note">${esc(rc?.message || outcome.message || '')}</div>
        `;
        resultEl.className = `max-consumption-result ${isIncomplete ? 'mc-outcome-failure' : 'mc-outcome-infeasible'}`;
        return;
      }

      const isDiscreteOutcome = outcome.measurementMode === 'discrete';
      const maxQtyStr = isDiscreteOutcome
        ? formatServingLabel(outcome.maxQuantity, 2)
        : `${formatQuantity(outcome.maxQuantity)} ${esc(outcome.unit)}`;
      const recQtyStr = outcome.recommendedQuantity !== null && outcome.recommendedQuantity !== undefined
        ? (isDiscreteOutcome
          ? formatServingLabel(outcome.recommendedQuantity, 2)
          : `${formatQuantity(outcome.recommendedQuantity)} ${esc(outcome.unit)}`)
        : '—';
      const recNote = outcome.maxProducesMinError
        ? ' (matches maximum)'
        : (Number.isFinite(outcome.recommendedError) ? ` (${outcome.recommendedError.toFixed(2)}% error)` : '');
      const eqServRow = isDiscreteOutcome
        ? ''
        : `<tr><td class="mc-metric">Equivalent servings</td><td class="mc-val mc-val-muted">${outcome.equivalentServings.toFixed(2)}</td></tr>`;

      const errBeforeStr = formatErrVal(outcome.errorBeforeConsumption);
      const errAfterStr = formatErrVal(outcome.totalError);
      const errDeltaStr = (typeof outcome.errorDelta === 'number' && Number.isFinite(outcome.errorDelta))
        ? (outcome.errorDelta < -0.005
          ? `Improved by ${Math.abs(outcome.errorDelta).toFixed(2)}%`
          : (outcome.errorDelta > 0.005 ? `Worsened by ${outcome.errorDelta.toFixed(2)}%` : 'Unchanged'))
        : '—';
      const stageARow = (typeof outcome.errorAtMaxBeforeMin === 'number' && Number.isFinite(outcome.errorAtMaxBeforeMin) && Math.abs(outcome.errorAtMaxBeforeMin - outcome.totalError) > 0.01)
        ? `<tr><td class="mc-metric">Error at max (Stage A → Stage B)</td><td class="mc-val">${outcome.errorAtMaxBeforeMin.toFixed(2)}% → ${errAfterStr}</td></tr>`
        : '';

      const isOverallPass = rc ? rc.compatible : true;
      const badgeText = rc
        ? (rc.compatible ? 'FEASIBLE — CHECKED AMOUNT WITHIN LIMITS' : 'EXCEEDS LIMIT — CHECKED AMOUNT UNSAFE')
        : (outcome.boundaryCertification === 'SEARCH_INCOMPLETE'
          ? 'FEASIBLE — SEARCH INCOMPLETE'
          : (outcome.isExactBoundary === false ? 'FEASIBLE — APPROXIMATE MAXIMUM' : 'FEASIBLE — MAXIMUM QUANTITY'));
      const nonOptimalWarningHtml = outcome.isOptimal === false
        ? `<div class="mc-notice-box">Boundary note: ${esc(outcome.boundaryCertificationLabel || outcome.solverStatus || outcome.certification || 'NON_OPTIMAL')}.${outcome.isExactBoundary === false ? ' Continuous grid search cannot rule out a narrow feasible island smaller than the grid step.' : ''}</div>`
        : '';

      resultEl.innerHTML = `
        <div class="mc-header-row">
          <div class="mc-result-badge ${isOverallPass ? 'mc-badge-feasible' : 'mc-badge-infeasible'}">${badgeText}</div>
          ${certLineHtml}
        </div>
        ${renderRequestedNotice(rc)}
        ${nonOptimalWarningHtml}
        ${unkHtml}
        <div class="table-responsive">
          <table class="max-consumption-table">
            <thead><tr><th>Metric</th><th>Result</th></tr></thead>
            <tbody>
              <tr><td class="mc-metric">Ingredient</td><td class="mc-val">${esc(outcome.ingredientName)} (${esc(outcome.ingredientId)})</td></tr>
              ${requestedRows}
              <tr><td class="mc-metric">Maximum feasible quantity</td><td class="mc-val mc-val-primary">${maxQtyStr}</td></tr>
              ${eqServRow}
              ${renderSearchMetaRows()}
              <tr><td class="mc-metric">Recommended quantity</td><td class="mc-val">${recQtyStr}${esc(recNote)}</td></tr>
              <tr><td class="mc-metric">Aggregate error (before → after)</td><td class="mc-val">${esc(errBeforeStr)} → ${esc(errAfterStr)} · ${esc(errDeltaStr)}</td></tr>
              ${stageARow}
              <tr><td class="mc-metric">Maximum allowed error</td><td class="mc-val">${threshPct}% (${evalCount}/7 active)</td></tr>
              <tr><td class="mc-metric">${rc ? 'Requested within limits' : 'Feasible'}</td><td class="mc-val">${isOverallPass ? 'Yes' : 'No'}</td></tr>
              <tr><td class="mc-metric">Primary limit</td><td class="mc-val">${esc(outcome.limitingReason || '—')}</td></tr>
              <tr><td class="mc-metric">Limiting constraints</td><td class="mc-val">${limitsListHtml}</td></tr>
            </tbody>
          </table>
        </div>
        ${renderBoundaryVerificationBlock()}
        ${renderContributors(activeContributors, activeContribTotal)}
        ${renderBreakdownWithTitle(activeBreakdown, activeBreakdownTitle)}
        ${renderTradeoffTable(outcome.tradeoffPoints, outcome.maxQuantity, outcome.recommendedQuantity)}
        ${rc && !rc.compatible ? `<div class="max-consumption-note">${esc(rc.message)}</div>` : ''}
        ${noteHtml}
      `;
      resultEl.className = `max-consumption-result ${isOverallPass ? 'mc-outcome-feasible' : 'mc-outcome-infeasible'}`;
    });
  }
}
