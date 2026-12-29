// UI: weight tab (math: core/weightRegression.js, core/stats.js)
import { state } from '../core/state.js';
import {
  getLocalDateString,
  calculateCurrentWeight,
  calculateMovingAverage,
  calculateWeightTrend,
  calculateWeightDescriptiveStats,
  calculateRollingWeightTrends,
  calculateWeightGoalForecast,
  summarizeWeightConclusion,
  getWeightObservations,
  calculateIntakeStats,
  getCombinedHistoryRows
} from '../core/stats.js';
import { recalculateIntakeHistory } from '../core/history.js';
import {
  formatPercent,
  formatDateLongWithWeekday,
  formatTime12h,
  formatDateTimeLong12h
} from '../core/formatters.js';
import { ALL_NUTRIENTS, NUTRIENT_META, formatCleanNutrient } from '../core/nutrients.js';
import {
  evaluateWeeklyAllNutrients,
  resolveWeeklyComponentColorFlags,
  WEEKLY_LABELS
} from '../core/severity.js';
import { DEFAULT_SEVERITY_CONFIG } from '../core/severityConfig.js';
import { getWeekContext, shiftWeekDateKey } from '../core/weekContext.js';
import { getDeviationColor, formatSignedDeviationPercent } from '../core/deviationColor.js';
import { esc, escAttr } from './html.js';

let activeNutritionWindowDays = 7;
let activeCalendarWeekOffset = 0; // 0 = current week (Mon-Sun), -1 = previous completed week
let activeWeightWindowDays = null; // null = All recorded history
let activeGoalForecastWindowDays = 14;

export function getActiveNutritionWindowDays() {
  return activeNutritionWindowDays;
}

export function renderWeightTab() {
  const today = getLocalDateString();
  const todayDateEl = document.getElementById('weight-today-date');
  if (todayDateEl) {
    todayDateEl.textContent = formatDateLongWithWeekday(today);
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
        const recTimeStr = todayWeightRec.recordedAt ? ` at ${formatTime12h(todayWeightRec.recordedAt)}` : '';
        statusHint.innerHTML = `<span class="recorded-tag">Recorded today${esc(recTimeStr)}: <strong>${todayWeightRec.weight} lb</strong></span>`;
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

  // ── TIME TO GOAL FORECAST ──
  const goalSelector = document.getElementById('goal-window-selector');
  if (goalSelector && !goalSelector.dataset.bound) {
    goalSelector.dataset.bound = 'true';
    goalSelector.addEventListener('click', (e) => {
      const btn = e.target.closest('.goal-window-pill');
      if (!btn) return;
      const d = parseInt(btn.getAttribute('data-days'), 10);
      if (!isNaN(d) && d !== activeGoalForecastWindowDays) {
        activeGoalForecastWindowDays = d;
        renderWeightTab();
      }
    });
  }
  document.querySelectorAll('.goal-window-pill').forEach(pill => {
    const d = parseInt(pill.getAttribute('data-days'), 10);
    pill.classList.toggle('active', d === activeGoalForecastWindowDays);
  });

  const targetWeightInput = document.getElementById('target-weight-input');
  const clearTargetBtn = document.getElementById('clear-target-weight-btn');
  if (targetWeightInput) {
    if (typeof state.targetWeight === 'number' && Number.isFinite(state.targetWeight) && state.targetWeight > 0) {
      targetWeightInput.value = state.targetWeight;
    } else {
      targetWeightInput.value = '';
    }
  }
  if (clearTargetBtn) {
    clearTargetBtn.classList.toggle('hidden', !(typeof state.targetWeight === 'number' && state.targetWeight > 0));
  }

  const goalForecastEl = document.getElementById('weight-goal-forecast');
  if (goalForecastEl) {
    const forecast = calculateWeightGoalForecast(state.weightHistory, state.targetWeight, {
      windowDays: activeGoalForecastWindowDays,
      minObservations: 3,
      referenceDate: today,
      unit: 'lb'
    });

    const fmtDisplayDate = (iso) => formatDateLongWithWeekday(iso);

    const curStr = forecast.currentWeight !== null ? `${forecast.currentWeight.toFixed(1)} lb` : '—';
    const tgtStr = forecast.targetWeight !== null ? `${forecast.targetWeight.toFixed(1)} lb` : '—';
    const remStr = forecast.deltaWeight !== null
      ? `${forecast.deltaWeight > 0 ? '−' : forecast.deltaWeight < 0 ? '+' : ''}${Math.abs(forecast.deltaWeight).toFixed(1)} lb needed (${forecast.absRemaining.toFixed(1)} lb)`
      : '—';
    const rateStr = forecast.ratePerWeek !== null
      ? `${forecast.ratePerWeek > 0.001 ? '+' : forecast.ratePerWeek < -0.001 ? '−' : ''}${Math.abs(forecast.ratePerWeek).toFixed(2)} lb/wk`
      : '—';

    let projectionHtml = '';
    if (forecast.status === 'forecast') {
      const remDaysRounded = Math.round(forecast.remainingDays);
      const remWeeksStr = `${forecast.remainingWeeks.toFixed(1)} wk${Math.abs(forecast.remainingWeeks - 1) < 0.05 ? '' : 's'}`;
      const remDaysStr = `${remDaysRounded} day${remDaysRounded === 1 ? '' : 's'}`;
      const projDateStr = fmtDisplayDate(forecast.projectedDate);

      let uncertaintyHtml = '';
      if (forecast.uncertainty) {
        const u = forecast.uncertainty;
        const ciBoundsStr = `${u.ciRateLower > 0 ? '+' : u.ciRateLower < 0 ? '−' : ''}${Math.abs(u.ciRateLower).toFixed(2)} to ${u.ciRateUpper > 0 ? '+' : u.ciRateUpper < 0 ? '−' : ''}${Math.abs(u.ciRateUpper).toFixed(2)} lb/wk`;
        if (u.bounded && u.earliestDate && u.latestDate) {
          uncertaintyHtml = `
            <div class="weight-goal-uncertainty">
              <div class="weight-goal-unc-title">95% Trend Uncertainty Range</div>
              <div class="weight-goal-unc-val">${fmtDisplayDate(u.earliestDate)} – ${fmtDisplayDate(u.latestDate)} (${u.minWeeks.toFixed(1)}–${u.maxWeeks.toFixed(1)} wks)</div>
              <div class="weight-goal-unc-note">Rate 95% CI: [${ciBoundsStr}]. ${esc(u.note)}</div>
            </div>
          `;
        } else {
          const earliestPart = u.earliestDate ? `Earliest bound: ${fmtDisplayDate(u.earliestDate)} (${u.minWeeks.toFixed(1)} wks). ` : '';
          uncertaintyHtml = `
            <div class="weight-goal-uncertainty is-unbounded">
              <div class="weight-goal-unc-title">95% Trend Uncertainty (Unbounded)</div>
              <div class="weight-goal-unc-val">${earliestPart}Upper bound unbounded</div>
              <div class="weight-goal-unc-note">Rate 95% CI: [${ciBoundsStr}]. ${esc(u.note)}</div>
            </div>
          `;
        }
      }

      projectionHtml = `
        <div class="weight-goal-central">
          <div class="weight-goal-primary-metric">
            <span class="weight-goal-lbl">ESTIMATED TIME REMAINING (CENTRAL)</span>
            <span class="weight-goal-big-val">${remWeeksStr} <span class="weight-goal-sub-days">(${remDaysStr})</span></span>
          </div>
          <div class="weight-goal-primary-metric">
            <span class="weight-goal-lbl">PROJECTED COMPLETION DATE</span>
            <span class="weight-goal-date-val">${esc(projDateStr)}</span>
          </div>
        </div>
        ${uncertaintyHtml}
        <div class="weight-goal-disclaimer">
          Linear projection based on ${forecast.windowDays}-day observed scale weight (${forecast.observationCount} obs${forecast.isSmallSample ? ', small sample' : ''}). Not an outcome guarantee; weight loss/gain is rarely strictly linear.
        </div>
      `;
    } else if (forecast.status === 'at_goal') {
      projectionHtml = `
        <div class="weight-goal-status is-at-goal">
          <div class="weight-goal-status-title">Target Reached</div>
          <div class="weight-goal-status-desc">${esc(forecast.reason)} (0.0 weeks / 0 days remaining).</div>
        </div>
      `;
    } else {
      projectionHtml = `
        <div class="weight-goal-status">
          <div class="weight-goal-status-title">Projection Unavailable</div>
          <div class="weight-goal-status-desc">${esc(forecast.reason)}</div>
        </div>
      `;
    }

    goalForecastEl.innerHTML = `
      <div class="weight-goal-summary-grid">
        <div class="weight-goal-stat">
          <span class="weight-goal-lbl">CURRENT</span>
          <span class="weight-goal-val">${curStr}</span>
        </div>
        <div class="weight-goal-stat">
          <span class="weight-goal-lbl">TARGET</span>
          <span class="weight-goal-val">${tgtStr}</span>
        </div>
        <div class="weight-goal-stat">
          <span class="weight-goal-lbl">REMAINING CHANGE</span>
          <span class="weight-goal-val">${remStr}</span>
        </div>
        <div class="weight-goal-stat">
          <span class="weight-goal-lbl">${forecast.windowDays}D WEEKLY RATE</span>
          <span class="weight-goal-val">${rateStr}</span>
        </div>
      </div>
      ${projectionHtml}
    `;
  }

  // Weight statistics window selector
  const weightSelector = document.getElementById('weight-window-selector');
  if (weightSelector && !weightSelector.dataset.bound) {
    weightSelector.dataset.bound = 'true';
    weightSelector.addEventListener('click', (e) => {
      const btn = e.target.closest('.weight-window-pill');
      if (!btn) return;
      const rawDays = btn.getAttribute('data-days');
      const nextDays = rawDays === 'all' ? null : parseInt(rawDays, 10);
      if (nextDays !== activeWeightWindowDays && (nextDays === null || !isNaN(nextDays))) {
        activeWeightWindowDays = nextDays;
        renderWeightTab();
      }
    });
  }
  document.querySelectorAll('.weight-window-pill').forEach(pill => {
    const rawDays = pill.getAttribute('data-days');
    const d = rawDays === 'all' ? null : parseInt(rawDays, 10);
    pill.classList.toggle('active', d === activeWeightWindowDays);
  });

  // Stats Grid (1. Overview)
  const curW = calculateCurrentWeight(state.weightHistory, today);
  const avg7 = calculateMovingAverage(state.weightHistory, 7, today);
  const avg14 = calculateMovingAverage(state.weightHistory, 14, today);
  const trend14 = calculateWeightTrend(state.weightHistory, { windowDays: 14, minObservations: 3, referenceDate: today });
  const trend30 = calculateWeightTrend(state.weightHistory, { windowDays: 30, minObservations: 3, referenceDate: today });
  const weightDesc = calculateWeightDescriptiveStats(state.weightHistory, {
    windowDays: activeWeightWindowDays,
    referenceDate: today,
    unit: 'lb'
  });
  const rollingTrends = calculateRollingWeightTrends(state.weightHistory, {
    windows: [7, 14, 30, null],
    minObservations: 3,
    referenceDate: today
  });
  const trendRate = trend14 ? trend14.ratePerWeek : null;

  const fmtDateShort = (iso) => formatDateLongWithWeekday(iso);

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

    const dateRangeDisplay = weightDesc.dateRange.start && weightDesc.dateRange.end
      ? `${fmtDateShort(weightDesc.dateRange.start)} – ${fmtDateShort(weightDesc.dateRange.end)}`
      : '—';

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
      <div class="weight-meta-strip">
        <span class="weight-meta-pill">Window: <strong>${esc(weightDesc.windowLabel)}</strong></span>
        <span class="weight-meta-pill">Obs: <strong>${weightDesc.observationCount}</strong></span>
        <span class="weight-meta-pill">Missing: <strong>${weightDesc.missingObservations}</strong></span>
        <span class="weight-meta-pill">Range: <strong>${esc(dateRangeDisplay)}</strong></span>
        <span class="weight-meta-pill">Unit: <strong>${esc(weightDesc.unit)}</strong></span>
      </div>
    `;
  }

  // Descriptive Statistics Sections (2. Central Tendency, 3. Dispersion, 4. Extremes, 5. Weekly Summaries)
  const descContainer = document.getElementById('weight-descriptive-sections');
  if (descContainer) {
    if (weightDesc.observationCount === 0) {
      descContainer.innerHTML = `
        <div class="weight-desc-card">
          <div class="weight-desc-empty">No weight observations in ${esc(weightDesc.windowLabel.toLowerCase())}.</div>
        </div>
      `;
    } else {
      const fmtW = (v, dec = 1) => (typeof v === 'number' && Number.isFinite(v)
        ? `${v.toFixed(dec)} <span class="stat-unit">${esc(weightDesc.unit)}</span>`
        : '<span class="dim-dash">—</span>');
      const fmtSignedW = (v, dec = 1, unitStr = weightDesc.unit) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) return '<span class="dim-dash">—</span>';
        const s = Math.abs(v) < 0.0005 ? 0 : v;
        const sign = s > 0 ? '+' : s < 0 ? '−' : '';
        return `${sign}${Math.abs(s).toFixed(dec)} <span class="stat-unit">${esc(unitStr)}</span>`;
      };

      const smallSampleNote = weightDesc.isSmallSample
        ? `<span class="hac-diagnostic-tag">Small sample (n = ${weightDesc.observationCount})</span>`
        : '';

      const ct = weightDesc.centralTendency;
      const disp = weightDesc.dispersion;
      const ext = weightDesc.extremes;

      const recentWeeks = weightDesc.weeklySummaries.slice(0, 6);
      const olderWeeks = weightDesc.weeklySummaries.slice(6);
      const renderWeekRows = (wks) => wks.map(wk => {
        const chgStr = wk.weeklyChange !== null
          ? fmtSignedW(wk.weeklyChange, 2, 'lb')
          : '<span class="dim-dash">—</span>';
        return `
          <tr>
            <td class="col-date">${esc(fmtDateShort(wk.weekStart))} – ${esc(fmtDateShort(wk.weekEnd))}</td>
            <td>${wk.observationCount}</td>
            <td>${wk.mean.toFixed(1)}</td>
            <td>${wk.median.toFixed(1)}</td>
            <td>${chgStr}</td>
          </tr>
        `;
      }).join('');

      descContainer.innerHTML = `
        <div class="weight-desc-grid">
          <!-- 2. Central Tendency -->
          <div class="weight-desc-card">
            <div class="weight-desc-header">
              <span class="hac-title">CENTRAL TENDENCY</span>
              ${smallSampleNote}
            </div>
            <div class="weight-kv-list">
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Arithmetic Mean</span>
                <span class="weight-kv-val">${fmtW(ct.mean, 2)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Median (P50)</span>
                <span class="weight-kv-val">${fmtW(ct.median, 2)}</span>
              </div>
            </div>
          </div>

          <!-- 3. Dispersion -->
          <div class="weight-desc-card">
            <div class="weight-desc-header">
              <span class="hac-title">DISPERSION</span>
              <span class="weight-desc-note">n ≥ 2 for sample metrics</span>
            </div>
            <div class="weight-kv-list">
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Population SD (σ)</span>
                <span class="weight-kv-val">${fmtW(disp.populationSD, 2)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Sample SD (s)</span>
                <span class="weight-kv-val">${fmtW(disp.sampleSD, 2)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">IQR (Q3 − Q1)</span>
                <span class="weight-kv-val">${fmtW(disp.iqr, 2)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">MAD</span>
                <span class="weight-kv-val">${fmtW(disp.mad, 2)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Coeff. of Variation (CV)</span>
                <span class="weight-kv-val">${disp.cvPercent !== null ? `${disp.cvPercent.toFixed(2)}%` : '<span class="dim-dash">—</span>'}</span>
              </div>
            </div>
          </div>

          <!-- 4. Extremes & Longitudinal Delta -->
          <div class="weight-desc-card">
            <div class="weight-desc-header">
              <span class="hac-title">EXTREMES &amp; CHANGE</span>
              <span class="weight-desc-note">Scale weight only</span>
            </div>
            <div class="weight-kv-list">
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Minimum (${esc(fmtDateShort(ext.min?.date))})</span>
                <span class="weight-kv-val">${fmtW(ext.min?.value, 1)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Maximum (${esc(fmtDateShort(ext.max?.date))})</span>
                <span class="weight-kv-val">${fmtW(ext.max?.value, 1)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">Observed Range</span>
                <span class="weight-kv-val">${fmtW(ext.range, 1)}</span>
              </div>
              <div class="weight-kv-row">
                <span class="weight-kv-lbl">First → Latest Change</span>
                <span class="weight-kv-val">${ext.absoluteChange !== null ? `${fmtSignedW(ext.absoluteChange, 1)} (${ext.percentChange >= 0 ? '+' : '−'}${Math.abs(ext.percentChange).toFixed(2)}%)` : '<span class="dim-dash">—</span>'}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 5. Weekly Summaries -->
        <div class="weight-desc-card weight-weekly-card">
          <div class="weight-desc-header">
            <span class="hac-title">WEEKLY SUMMARIES</span>
            <span class="weight-desc-note"><span>${weightDesc.weeklySummaries.length} week${weightDesc.weeklySummaries.length === 1 ? '' : 's'}</span> <span>Mon–Sun</span></span>
          </div>
          <div class="table-responsive">
            <table class="history-table weight-weekly-table">
              <thead>
                <tr>
                  <th class="col-date">WEEK</th>
                  <th>OBS</th>
                  <th>MEAN (lb)</th>
                  <th>MEDIAN (lb)</th>
                  <th>Δ VS PRIOR WK</th>
                </tr>
              </thead>
              <tbody>
                ${renderWeekRows(recentWeeks)}
              </tbody>
            </table>
          </div>
          ${olderWeeks.length > 0 ? `
            <details class="weight-weekly-more">
              <summary>Show ${olderWeeks.length} earlier week${olderWeeks.length === 1 ? '' : 's'}</summary>
              <div class="table-responsive">
                <table class="history-table weight-weekly-table">
                  <tbody>
                    ${renderWeekRows(olderWeeks)}
                  </tbody>
                </table>
              </div>
            </details>
          ` : ''}
        </div>
      `;
    }
  }

  // Weight Trend Conclusion, 14D/30D Rates & Collapsed Regression Details
  const hacCard = document.getElementById('weight-hac-card');
  if (hacCard) {
    if (trend14 !== null || trend30 !== null) {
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

      const conclusion = summarizeWeightConclusion(trend14, trend30, 'lb');
      const badgeLabelFor = (cls) => {
        if (cls === 'losing') return 'Excludes 0: downward';
        if (cls === 'gaining') return 'Excludes 0: upward';
        if (cls === 'unclear') return 'Includes 0: no clear trend';
        return 'Insufficient data';
      };

      const renderRateCard = (title, windowTag, trendObj, classification) => {
        if (!trendObj) {
          return `
            <div class="hac-horizon-card secondary-horizon">
              <div class="hac-horizon-header">
                <div class="hac-horizon-title-group">
                  <span class="hac-horizon-badge secondary">${windowTag}</span>
                  <span class="hac-horizon-title">${title}</span>
                </div>
                <div class="hac-horizon-slope"><span class="dim-dash">—</span></div>
              </div>
              <div class="hac-rate-meta">Need at least 3 observations in this window.</div>
            </div>
          `;
        }
        const isPrimary = windowTag === '14D';
        const dirClass = classification === 'losing' ? 'is-losing' : (classification === 'gaining' ? 'is-gaining' : 'is-unclear');
        return `
          <div class="hac-horizon-card ${isPrimary ? 'primary-horizon' : 'secondary-horizon'}">
            <div class="hac-horizon-header">
              <div class="hac-horizon-title-group">
                <span class="hac-horizon-badge ${isPrimary ? '' : 'secondary'}">${windowTag}</span>
                <span class="hac-horizon-title">${title}</span>
              </div>
              <div class="hac-horizon-slope">${formatSigned(trendObj.ratePerWeek)} <span class="stat-unit">lb/wk</span></div>
            </div>
            <div class="hac-rate-ci-row">
              <span class="hac-ci-label">95% CI</span>
              <span class="hac-ci-val">${formatCi(trendObj.confidenceInterval95)} lb/wk</span>
            </div>
            <div class="hac-rate-status ${dirClass}">${badgeLabelFor(classification)}</div>
          </div>
        `;
      };

      const renderHorizonTechRows = (label, t) => {
        if (!t) return '';
        return `
          <div class="hac-detail-tech-card">
            <div class="hac-detail-tech-title">${esc(label)}</div>
            <div class="hac-horizon-substats">
              <div class="hac-horizon-subitem">
                <span class="subitem-label">SE</span>
                <span class="subitem-val">${t.standardErrorPerWeek.toFixed(2)} lb/wk</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">n</span>
                <span class="subitem-val">${t.observationCount}</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">L</span>
                <span class="subitem-val">${t.bandwidth}</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">df</span>
                <span class="subitem-val">${t.degreesOfFreedom}</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">t-critical</span>
                <span class="subitem-val">${t.hac.tCritical.toFixed(3)}</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">Residual SD</span>
                <span class="subitem-val">${typeof t.residualSD === 'number' ? `${t.residualSD.toFixed(2)} lb` : '—'}</span>
              </div>
              <div class="hac-horizon-subitem">
                <span class="subitem-label">Residual AC(1)</span>
                <span class="subitem-val">${typeof t.residualAutocorrelation === 'number' ? formatSigned(t.residualAutocorrelation) : '—'}</span>
              </div>
            </div>
          </div>
        `;
      };

      const looSource = trend14 || trend30;
      let sensitivityHtml = '';
      if (looSource?.sensitivity) {
        sensitivityHtml = `
          <div class="hac-sensitivity-panel">
            <div class="hac-sensitivity-header">
              <span class="hac-sensitivity-title">Leave-One-Out Sensitivity</span>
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
                  ${trend14?.sensitivity ? `
                  <tr>
                    <td class="sens-td-horizon">14-Day (n=${trend14.observationCount})</td>
                    <td class="sens-td-num">${formatSigned(trend14.sensitivity.fullSlope)}</td>
                    <td class="sens-td-num">${trend14.sensitivity.withoutLatestSlope !== null ? formatSigned(trend14.sensitivity.withoutLatestSlope) : '—'}</td>
                    <td class="sens-td-num">${formatSigned(trend14.sensitivity.minSlope)} to ${formatSigned(trend14.sensitivity.maxSlope)}</td>
                    <td class="sens-td-num">${formatSigned(trend14.sensitivity.medianSlope)}</td>
                  </tr>
                  ` : ''}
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
            ${looSource.sensitivity.mostInfluential ? `
              <div class="hac-influential-note">
                <span class="influential-prefix">Most influential observation (${trend14 ? '14D' : '30D'}):</span>
                <span>${looSource.sensitivity.mostInfluential.date ? esc(formatDateLongWithWeekday(looSource.sensitivity.mostInfluential.date)) : `obs #${looSource.sensitivity.mostInfluential.index + 1}`} (${looSource.sensitivity.mostInfluential.weight.toFixed(1)} lb) shifts slope to ${formatSigned(looSource.sensitivity.mostInfluential.slope)} lb/wk (Δ ${formatSigned(looSource.sensitivity.mostInfluential.deltaSlope)} lb/wk).</span>
              </div>
            ` : ''}
          </div>
        `;
      }

      const rollingRows = rollingTrends.map(rt => {
        const t = rt.trend;
        const slopeStr = t ? `${formatSigned(t.ratePerWeek)} lb/wk` : '<span class="dim-dash">Unavailable</span>';
        const ciStr = t ? `${formatCi(t.confidenceInterval95)} lb/wk` : '<span class="dim-dash">—</span>';
        const rsdStr = t && typeof t.residualSD === 'number' ? `${t.residualSD.toFixed(2)} lb` : '<span class="dim-dash">—</span>';
        const acStr = t && typeof t.residualAutocorrelation === 'number' ? formatSigned(t.residualAutocorrelation) : '<span class="dim-dash">—</span>';
        return `
          <tr>
            <td class="sens-td-horizon">${esc(rt.label)} (n=${rt.observationCount})</td>
            <td class="sens-td-num">${slopeStr}</td>
            <td class="sens-td-num">${ciStr}</td>
            <td class="sens-td-num">${rsdStr}</td>
            <td class="sens-td-num">${acStr}</td>
          </tr>
        `;
      }).join('');

      hacCard.innerHTML = `
        <div class="weight-conclusion-box">
          <div class="weight-conclusion-label">Trend Conclusion</div>
          <div class="weight-conclusion-headline">${esc(conclusion.headline)}</div>
          <p class="weight-conclusion-summary">${esc(conclusion.summary)}</p>
          <div class="hac-footnote">${esc(conclusion.fluidNote)}</div>
        </div>

        <div class="hac-rates-grid">
          ${renderRateCard('14-Day Weekly Rate', '14D', trend14, conclusion.classification14)}
          ${renderRateCard('30-Day Weekly Rate', '30D', trend30, conclusion.classification30)}
        </div>

        <details class="hac-details-section">
          <summary class="hac-details-toggle">Details</summary>
          <div class="hac-details-body">
            <div class="hac-detail-tech-grid">
              ${renderHorizonTechRows('14-Day Regression Parameters', trend14)}
              ${renderHorizonTechRows('30-Day Regression Parameters', trend30)}
            </div>

            ${sensitivityHtml}

            <div class="hac-sensitivity-panel">
              <div class="hac-sensitivity-header">
                <span class="hac-sensitivity-title">Rolling Regression Slopes &amp; Residual Diagnostics</span>
              </div>
              <div class="hac-sens-table-wrap">
                <table class="hac-sens-table">
                  <thead>
                    <tr>
                      <th class="sens-th-horizon">Window</th>
                      <th class="sens-th-num">Slope</th>
                      <th class="sens-th-num">95% CI</th>
                      <th class="sens-th-num">Resid SD</th>
                      <th class="sens-th-num">Resid AC(1)</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rollingRows}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </details>
      `;
    } else {
      const obsInWindow = getWeightObservations(state.weightHistory, 30, today);
      const fluidFallback = 'Short-term scale changes may include water and glycogen shifts rather than tissue change alone.';
      hacCard.innerHTML = `
        <div class="weight-conclusion-box">
          <div class="weight-conclusion-label">Trend Conclusion</div>
          <div class="weight-conclusion-headline">Not enough recent weight data for a trend conclusion.</div>
          <p class="weight-conclusion-summary">${obsInWindow.length} observation${obsInWindow.length === 1 ? '' : 's'} recorded in the last 30 days. At least 3 observations are required to estimate 14-day and 30-day weekly rates and 95% confidence intervals.</p>
          <div class="hac-footnote">${fluidFallback}</div>
        </div>
      `;
    }
  }

  // ── CALENDAR WEEK ("This week (Mon-Sun)") GRADUATED SEVERITY ──
  const calendarWeekContainer = document.getElementById('calendar-week-container');
  if (calendarWeekContainer) {
    const cwSelector = document.getElementById('calendar-week-selector');
    if (cwSelector && !cwSelector.dataset.bound) {
      cwSelector.dataset.bound = 'true';
      cwSelector.addEventListener('click', (e) => {
        const btn = e.target.closest('.cw-week-pill');
        if (!btn) return;
        const offset = parseInt(btn.getAttribute('data-week-offset'), 10);
        if (!isNaN(offset) && offset !== activeCalendarWeekOffset) {
          activeCalendarWeekOffset = offset;
          renderWeightTab();
        }
      });
    }
    const cwPills = document.querySelectorAll('.cw-week-pill');
    cwPills.forEach(pill => {
      const offset = parseInt(pill.getAttribute('data-week-offset'), 10);
      pill.classList.toggle('active', offset === activeCalendarWeekOffset);
    });

    const currentWeekCtx = getWeekContext(today);
    const viewedWeekDateKey = activeCalendarWeekOffset === 0
      ? today
      : shiftWeekDateKey(currentWeekCtx, activeCalendarWeekOffset);
    const cwResult = evaluateWeeklyAllNutrients({
      intakeHistory: state.intakeHistory,
      todayKey: today,
      viewedWeekDateKey,
      fallbackTargets: state.targets,
      targetModes: state.targetModes,
      config: {
        ...DEFAULT_SEVERITY_CONFIG,
        adaptive: {
          ...DEFAULT_SEVERITY_CONFIG.adaptive,
          enabled: Boolean(state.adaptiveSeverityEnabled)
        }
      }
    });
    const wk = cwResult.weekContext;

    const cwHeading = wk.isPastWeek
      ? `Past week (Mon-Sun): ${formatDateLongWithWeekday(wk.weekStart)} to ${formatDateLongWithWeekday(wk.weekEnd)}`
      : `${WEEKLY_LABELS.THIS_WEEK}: ${formatDateLongWithWeekday(wk.weekStart)} to ${formatDateLongWithWeekday(wk.weekEnd)}`;
    const cwStatusNote = wk.isPastWeek
      ? 'Completed week'
      : `In progress · ${wk.previousDayKeys.length} completed day${wk.previousDayKeys.length === 1 ? '' : 's'} before today`;

    const nutrientCardsHtml = ALL_NUTRIENTS.map(key => {
      const meta = NUTRIENT_META[key];
      const res = cwResult.nutrients[key];

      const renderCompRow = (comp) => {
        if (!comp) return '';
        const colorFlags = resolveWeeklyComponentColorFlags(comp);
        const color = getDeviationColor(comp.violationPct, colorFlags);
        const pctText = formatSignedDeviationPercent(comp.violationPct, 1);
        const rawTitle = comp.statusLabel || '';
        const titleText = rawTitle ? rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1) : '';
        const titleAttr = titleText ? ` title="${escAttr(titleText)}"` : '';
        return `
          <div class="cw-component-row">
            <span class="cw-component-label">${esc(comp.label || '')}</span>
            <span class="cw-component-val" style="color: ${color.oklch}"${titleAttr}>${esc(pctText)}</span>
          </div>
        `;
      };

      let bodyHtml = '';
      if (wk.isPastWeek) {
        bodyHtml = renderCompRow(res.actualWeekly);
      } else {
        bodyHtml = [
          renderCompRow(res.daily),
          renderCompRow(res.wtd),
          res.scenario && res.scenario.actual !== null ? renderCompRow(res.scenario) : ''
        ].join('');
      }

      return `
        <div class="cw-nutrient-group" data-nutrient="${escAttr(key)}">
          <div class="cw-nutrient-header">
            <span class="cw-nutrient-title">${esc(meta.label)}</span>
          </div>
          ${bodyHtml}
        </div>
      `;
    }).join('');

    calendarWeekContainer.innerHTML = `
      <div class="calendar-week-meta">
        <span>${esc(cwHeading)}</span>
        <span>${esc(cwStatusNote)}</span>
      </div>
      <div class="calendar-week-list">
        ${nutrientCardsHtml}
      </div>
    `;
  }

  // ── NUTRITIONAL TREND SUMMARY (HERO LAYOUT — ROLLING WINDOW) ──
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
          renderWeightTab();
        }
      });
    }

    const pills = document.querySelectorAll('#nutrition-window-selector .nutrition-window-pill');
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
            <span class="nutrition-days-badge">Last ${activeNutritionWindowDays} days (rolling) · 0 logged days</span>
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
            <span class="nutrition-days-badge">Last ${activeNutritionWindowDays} days (rolling) · ${intakeStats.distinctDays} logged day${intakeStats.distinctDays === 1 ? '' : 's'}</span>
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
            <span class="history-count-badge">Last ${activeNutritionWindowDays} days (rolling) · ${intakeStats.distinctDays} logged day${intakeStats.distinctDays === 1 ? '' : 's'}</span>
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

        const displayDate = formatDateLongWithWeekday(r.date);
        const lateTag = r.isLate
          ? ` <span class="late-snapshot-badge" title="Recorded late${r.recordedAt ? ` (${escAttr(formatDateTimeLong12h(r.recordedAt))})` : ''}">LATE</span>`
          : '';

        return `
          <tr>
            <td class="col-date">${esc(displayDate)}${lateTag}</td>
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

      let reportHtml = '';
      const hasIntakeData = state.intakeHistory && Object.keys(state.intakeHistory).length > 0;
      if (hasIntakeData) {
        const report = state.backfillReport || recalculateIntakeHistory(
          state.intakeHistory,
          state.ingredients,
          { customFoods: state.customFoods }
        );
        if (report && report.unavailableCount > 0) {
          const reasonLabel = (reason) => {
            switch (reason) {
              case 'ingredient_not_found': return 'ingredient not in database';
              case 'custom_food_without_source_data': return 'custom food without source data';
              case 'missing_custom_food_data': return 'custom food missing nutrient values';
              case 'missing_ingredient_data': return 'ingredient missing nutrient values';
              case 'no_item_breakdown': return 'legacy totals-only snapshot';
              default: return 'nutritional data unavailable';
            }
          };
          const listItems = report.unavailableRecords.map(rec => {
            const dDisp = formatDateLongWithWeekday(rec.date);
            const missingStr = (rec.missingNutrients || []).join(', ');
            const itemDesc = Array.isArray(rec.items) && rec.items.length > 0
              ? rec.items.map(it => `${esc(it.ingredientName)} (${reasonLabel(it.reason)}: ${(it.missingNutrients || []).join(', ')})`).join('; ')
              : reasonLabel(rec.reason);
            return `<li><strong>${esc(dDisp)}</strong> [${esc(missingStr)}]: ${itemDesc}</li>`;
          }).join('');
          reportHtml = `
            <details class="history-backfill-report">
              <summary class="history-backfill-summary">${report.unavailableCount} of ${report.processedCount} logged ${report.processedCount === 1 ? 'day has' : 'days have'} unavailable fiber, sodium, or potassium data</summary>
              <ul class="history-backfill-list">${listItems}</ul>
            </details>
          `;
        }
      }

      tableContainer.innerHTML = `
        <div class="table-responsive">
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
        </div>
        ${reportHtml}
      `;
    }
  }
}
