// UI: recommendations tab (logic: recommendation/)
import { state, generateStateFingerprint } from '../core/state.js';
import { getRecommendationsAsync, applyRecommendation } from '../recommendation/recommendation.js';
import { computeGapChanges, foodAmount, formatPayoff } from '../recommendation/payoff.js';
import { QUANTITY_MODES, resolveFoodQuantityMode, formatServingNumber } from '../core/units.js';
import { formatPercent, formatDeltaJ, formatQuantity } from '../core/formatters.js';
import { PRECISION } from '../core/precision.js';
import { esc, escAttr } from './html.js';
import {
  formatCompactObjInterval,
  resolveCompletePlanTotals,
  formatPlanAdjustmentSolverStatus,
  buildPlanAdjustmentNutritionRows,
  computePlanFoodChanges,
  formatGroceryCardSolverMeta,
  normalizeGroceryRelativeScores,
  formatRelativeFit,
  formatGroceryPrimaryReason,
  formatGroceryAvailabilityLabel
} from './recommendationsFormat.js';
export async function runRecommendationAnalysis() {
  if (this._analysisRunning) return;
  this._analysisRunning = true;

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
    logLines.push(`    Baseline Certification: ${outcome.baselineSummary.certification || 'UNKNOWN'}${outcome.baselineSummary.isProvenOptimal === false ? ' (not proven optimal)' : ''}`);
    logLines.push(`    Baseline Objective (J_B): ${outcome.baselineSummary.objective?.toFixed(6) ?? 'N/A'}`);
    if (outcome.baselineSummary.objectiveInterval && outcome.baselineSummary.objectiveInterval.valid && !outcome.baselineSummary.objectiveInterval.exact) {
      logLines.push(`    Baseline Objective Interval: [${outcome.baselineSummary.objectiveInterval.lower.toFixed(6)}, ${outcome.baselineSummary.objectiveInterval.upper.toFixed(6)}]`);
    }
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
    logLines.push(`    Ranking Certainty: ${outcome.auditTrail?.rankingCertainty || 'unknown'}${outcome.auditTrail?.unresolvedComparisonsCount ? ` (${outcome.auditTrail.unresolvedComparisonsCount} unresolved)` : ''}`);
    if (outcome.auditTrail?.timedOutCandidatesCount || outcome.auditTrail?.unusableCandidatesCount) {
      logLines.push(`    Non-Optimal/Unusable Solves: ${outcome.auditTrail.timedOutCandidatesCount || 0} timed out, ${outcome.auditTrail.unusableCandidatesCount || 0} unusable`);
    }
    logLines.push(`    Grocery Stocking Items: ${outcome.groceryRecommendations?.length ?? 0}`);
    logLines.push(`    Cascade Execution Time: ${elapsed} ms`);

    logLines.push(`\n[3] GROCERY STOCKING RECOMMENDATIONS (Future Flexibility & Store Shopping):`);
    if (outcome.groceryRecommendations && outcome.groceryRecommendations.length > 0) {
      const logNormalized = normalizeGroceryRelativeScores(outcome.groceryRecommendations);
      logNormalized.forEach(({ item: g, relativeFit }, i) => {
        const fitText = formatRelativeFit(relativeFit);
        logLines.push(`    #${i + 1} [${g.roleLabel || g.role}] ${g.ingredientName} (Relative fit: ${fitText}, Raw: ${g.score ?? '-'}, ${g.urgencyLabel})`);
        logLines.push(`        Metrics: Marginal=${g.metrics?.marginalValue ?? '-'} (${g.metrics?.marginalSource || 'heur'}${g.marginalStatus ? `, status=${g.marginalStatus}` : ''}) | Complement=${g.metrics?.complementarity ?? '-'} | Redundancy=${g.metrics?.macroRedundancy ?? g.metrics?.redundancy ?? '-'}`);
        if (g.uncertaintyNote) {
          logLines.push(`        Uncertainty: ${g.uncertaintyNote}`);
        }
        if (g.reasons?.length > 0) {
          logLines.push(`        Reasons: ${g.reasons.join('; ')}`);
        }
      });
    } else {
      logLines.push(`    (No grocery recommendations generated)`);
    }

    logLines.push(`\n[4] PLAN ADJUSTMENTS (Today's Active Plan Counterfactuals):`);
    if (outcome.planAdjustments && outcome.planAdjustments.length > 0) {
      outcome.planAdjustments.forEach((r, i) => {
        const rankTag = r.isUnresolved ? `~#${i + 1} (UNRESOLVED)` : `#${i + 1}`;
        logLines.push(`    ${rankTag} [${r.type}] ${r.label}`);
        if (r.isUnresolved) {
          const obsStr = typeof r.observedDeltaJ === 'number' ? `${r.observedDeltaJ >= 0 ? '+' : ''}${r.observedDeltaJ.toFixed(6)}` : 'unavailable';
          logLines.push(`        Observed ΔJ = ${obsStr} (UNRESOLVED — optimality not proven; cert=${r.certification || 'UNKNOWN'})`);
        } else {
          const djText = typeof r.objectiveImprovement === 'number' ? `+${r.objectiveImprovement.toFixed(6)}` : 'unavailable';
          logLines.push(`        Raw ΔJ = ${djText} | Visual Score: ${Math.round(r.normalizedScore * 100)}% (tanh mapped)${r.isProvenOptimal === false ? ` | cert=${r.certification || 'UNKNOWN'}` : ''}`);
        }
        if (r.objectiveInterval && typeof r.objectiveInterval.upper === 'number') {
          const intText = r.objectiveInterval.valid && typeof r.objectiveInterval.lower === 'number'
            ? `[${r.objectiveInterval.lower.toFixed(6)}, ${r.objectiveInterval.upper.toFixed(6)}]`
            : `[bound unavailable, ${r.objectiveInterval.upper.toFixed(6)}]`;
          logLines.push(`        Objective Interval: ${intText} | Comparison: ${r.comparisonStatus || 'unknown'} | Ranking: ${r.rankingCertainty || 'unknown'}`);
        }
        if (typeof r.lowerBound === 'number') {
          if (typeof r.integralityGapAbs === 'number') {
            const gapPct = formatPercent((r.integralityGapRel || 0) * 100, 2, false);
            const gapLbl = r.integralityGapIsUpperBound ? 'Gap vs LP (upper bound incl. MIP gap)' : 'Integrality Gap';
            logLines.push(`        LP Bound (J_LP*): ${r.lowerBound.toFixed(6)} | ${gapLbl}: ${r.integralityGapAbs.toFixed(6)} (${gapPct})`);
          } else {
            logLines.push(`        LP Bound (J_LP*): ${r.lowerBound.toFixed(6)} | Integrality Gap: unavailable`);
          }
        }
        if (r.uncertaintyNote) {
          logLines.push(`        Uncertainty: ${r.uncertaintyNote}`);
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

    this.recommendationCache = outcome;
    this.recommendationDebugLog = logLines.join('\n');

    if (statusBadge) statusBadge.textContent = 'Ready';
    this.renderRecommendationsTab();
  } catch (err) {
    if (statusBadge) statusBadge.textContent = 'ERROR';
    console.error('Recommendation analysis failed:', err);
  } finally {
    this._analysisRunning = false;
    if (analyzeBtn) analyzeBtn.disabled = false;
  }
}

export function renderRecommendationsTab() {
  const container = document.getElementById('recommendation-cards-container');
  const countBadge = document.getElementById('recommend-count-badge');
  const statusBadge = document.getElementById('recommend-status-badge');
  if (!container) return;

  const cache = this.recommendationCache;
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

  // ── 1. Grocery Recommendations HTML (Compact, Monochrome, Relative Fit) ──
  let groceryHtml = '';
  if (groceryRecs.length > 0) {
    // Normalize against the complete eligible list before any display limit/truncation
    const normalizedGrocery = normalizeGroceryRelativeScores(groceryRecs);

    const groceryCardsHtml = normalizedGrocery.map(({ item: g, rawScore, relativeFit }, idx) => {
      const avail = g.availability || null;
      const isPool = g.isPoolItem === true || avail === 'candidate';
      const needsRestock = avail === 'out' || avail === 'limited' || avail === 'low';
      const isInStock = avail === 'normal';

      // Solver-verified picks say what they do; the older utility score shows relative fit.
      const verified = typeof g.servingsUsed === 'number';
      const dropPct = verified && g.errorBefore > 0 ? Math.round((g.drop / g.errorBefore) * 100) : null;
      const fitLabel = verified ? (dropPct === null ? '✓' : `−${dropPct}%`) : formatRelativeFit(relativeFit);
      const fitCaption = verified ? (dropPct === null ? 'Fixes plan' : 'Less error') : 'Relative fit';
      const fitTitle = verified
        ? 'How much today’s error score drops with this food'
        : (relativeFit !== null && rawScore !== null
          ? `Relative fit to top option (${rawScore} raw utility)`
          : 'Relative fit unavailable');

      let primaryReason = verified ? g.payoff : formatGroceryPrimaryReason(g);
      if (verified) {
        const amount = formatServingNumber(g.servingsUsed, 1);
        const grams = g.quantityMode === QUANTITY_MODES.DISCRETE ? '' : ` (${formatQuantity(g.quantityUsed)} ${g.unit})`;
        primaryReason += ` You’d eat ${amount} serving${amount === '1' ? '' : 's'}${grams}.`;
        if (g.mostEaten !== null && g.servingsUsed > g.mostEaten * 1.5) {
          primaryReason += ` Your most in one day so far is ${formatServingNumber(g.mostEaten, 1)}.`;
        }
      }
      const stockLabel = formatGroceryAvailabilityLabel(g);
      const roleText = g.roleLabel || g.role || '';

      const solverMeta = formatGroceryCardSolverMeta(g);
      const isSeparated = Boolean(
        g.marginalStatus === 'improves' &&
        g.comparisonStatus === 'separated' &&
        g.certification &&
        g.certification !== 'PROVEN_OPTIMAL'
      );
      const certClass = solverMeta.isUnconfirmed
        ? 'cert-unconfirmed'
        : (isSeparated ? 'cert-separated' : 'cert-proven');
      const solverIndicatorHtml = solverMeta.badgeLabel
        ? `<span class="grocery-cert-indicator ${certClass}"${solverMeta.uncertaintyNote ? ` title="${escAttr(solverMeta.uncertaintyNote)}"` : ''}>${esc(solverMeta.badgeLabel)}</span>`
        : '';

      const servingLabel = resolveFoodQuantityMode(g, state.ingredients) === QUANTITY_MODES.DISCRETE
        ? '1 serving'
        : `${g.servingSize || 100} ${esc(g.unit || 'g')}`;

      const metaParts = [];
      if (roleText) metaParts.push(`<span class="grocery-meta-text">${esc(roleText)}</span>`);
      if (stockLabel) metaParts.push(`<span class="grocery-meta-text">${esc(stockLabel)}</span>`);
      const metaLineHtml = metaParts.join('<span class="grocery-meta-sep" aria-hidden="true">·</span>');

      const rawReasons = Array.isArray(g.reasons) ? g.reasons.filter(r => typeof r === 'string' && r.trim() !== '') : [];
      const detailsReasonsHtml = rawReasons.length > 0
        ? `<ul class="grocery-details-reasons">${rawReasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`
        : '';

      const detailMetrics = [esc(solverMeta.marginalPillText)];
      if (typeof g.metrics?.complementarity === 'number' && Number.isFinite(g.metrics.complementarity)) {
        detailMetrics.push(`Complement: ${g.metrics.complementarity.toFixed(2)}`);
      }
      const redundancyVal = g.metrics?.macroRedundancy ?? g.metrics?.redundancy;
      if (typeof redundancyVal === 'number' && Number.isFinite(redundancyVal)) {
        detailMetrics.push(`Redundancy: ${redundancyVal.toFixed(2)}`);
      }
      if (verified) {
        detailMetrics.length = 0;
        if (g.errorBefore !== null) detailMetrics.push(`Error ${g.errorBefore.toFixed(3)} → ${g.errorAfter.toFixed(3)}`);
        detailMetrics.push(esc(g.certification || 'UNKNOWN'));
      } else if (rawScore !== null) {
        detailMetrics.push(`Raw: ${rawScore}`);
      }

      const uncertaintyDetailHtml = solverMeta.uncertaintyNote
        ? `<div class="grocery-details-note">${esc(solverMeta.uncertaintyNote)}</div>`
        : '';

      let actionHtml = '';
      if (needsRestock) {
        actionHtml = `<button type="button" class="btn btn-sm btn-apply-grocery" data-ing-id="${escAttr(g.ingredientId || '')}" data-ing-name="${escAttr(g.ingredientName)}">Restock</button>`;
      } else if (isPool) {
        actionHtml = `<button type="button" class="btn btn-sm btn-apply-grocery" data-ing-id="${escAttr(g.ingredientId || '')}" data-ing-name="${escAttr(g.ingredientName)}">Add</button>`;
      } else if (isInStock) {
        actionHtml = `<span class="grocery-stock-state">In stock</span>`;
      }

      return `
        <article class="recommend-card grocery-card" data-ing-id="${escAttr(g.ingredientId || g.ingredientName)}">
          <div class="grocery-card-top">
            <div class="grocery-card-identity">
              <div class="grocery-title-row">
                <span class="grocery-rank">#${idx + 1}</span>
                <h3 class="grocery-card-title">${esc(g.ingredientName)}</h3>
              </div>
              <div class="grocery-nutrition-line">
                ${Math.round(g.calories || 0)} kcal · P ${(g.protein || 0).toFixed(1)}g · C ${(g.carbs || 0).toFixed(1)}g · F ${(g.fat || 0).toFixed(1)}g · ${servingLabel}
              </div>
            </div>
            <div class="grocery-fit-block" title="${escAttr(fitTitle)}">
              <span class="grocery-fit-value">${esc(fitLabel)}</span>
              <span class="grocery-fit-label">${esc(fitCaption)}</span>
            </div>
          </div>

          <div class="grocery-action-row">
            <p class="grocery-primary-reason">${esc(primaryReason)}</p>
            ${actionHtml}
          </div>

          <details class="grocery-details">
            <summary class="grocery-details-summary">
              <span class="grocery-details-meta">
                ${solverIndicatorHtml}
                ${metaLineHtml}
              </span>
              <span class="grocery-details-toggle">Details</span>
            </summary>
            <div class="grocery-details-body">
              ${uncertaintyDetailHtml}
              ${detailsReasonsHtml}
              <div class="grocery-details-metrics">${detailMetrics.join(' <span class="grocery-meta-sep" aria-hidden="true">·</span> ')}</div>
            </div>
          </details>
        </article>
      `;
    }).join('');

    groceryHtml = `
      <div class="recommend-section-block">
        <div class="recommend-section-heading-wrap">
          <div class="recommend-section-heading">Grocery Recommendations</div>
          <div class="recommend-section-desc">${typeof groceryRecs[0].servingsUsed === 'number'
            ? 'Each food is tested on its own against today’s plan. Best first.'
            : 'Scores show relative fit to the top option in this list (100).'}</div>
        </div>
        <div class="recommendation-cards-container grocery-cards-list">
          ${groceryCardsHtml}
        </div>
      </div>
    `;
  }

  if (groceryRecs.length === 0 && cache.groceryChecked > 0) {
    groceryHtml = `
      <div class="recommend-section-block">
        <div class="recommend-section-heading">Grocery Recommendations</div>
        <div class="pa-empty-status">Nothing you could restock would lower today’s error.</div>
      </div>
    `;
  }

  // ── 2. Plan Adjustments HTML (Compact, Responsive ≤440px, Monochrome) ──
  let planHtml = '';
  if (planRecs.length > 0) {
    const baselineResultRef = (!isStale && state.result?.mealResults)
      ? state.result
      : (cache.baselineResult?.mealResults ? cache.baselineResult : null);
    const rawNowTotals = cache.baselineSummary?.totals || baselineResultRef?.combinedTotals || baselineResultRef?.totals || null;
    const nowTotals = resolveCompletePlanTotals(
      baselineResultRef,
      rawNowTotals,
      state.ingredients,
      state.customFoods,
      state.meals
    );
    const simByCandId = new Map();
    if (Array.isArray(cache.rawSimulations)) {
      for (const sim of cache.rawSimulations) {
        if (sim?.candidate?.id) {
          simByCandId.set(sim.candidate.id, sim);
        }
      }
    }

    const planCardsHtml = planRecs.map((rec, idx) => {
      const typeLabel = String(rec.type || 'ADJUSTMENT').replace(/_/g, ' ').toUpperCase();
      const fromNum = typeof rec.from === 'number' ? rec.from : null;
      const toNum = typeof rec.to === 'number' ? rec.to : null;
      const deltaServings = typeof rec.deltaServings === 'number'
        ? rec.deltaServings
        : (toNum !== null && fromNum !== null ? toNum - fromNum : null);

      let actionTitle = rec.label || typeLabel;
      let transitionText = '';
      if (rec.type === 'INCREASE_CAPACITY' && fromNum !== null && toNum !== null) {
        const deltaAbs = deltaServings !== null ? Math.abs(deltaServings) : Math.abs(toNum - fromNum);
        actionTitle = `Add ${deltaAbs} serving${deltaAbs === 1 ? '' : 's'} of ${rec.ingredientName}`;
        transitionText = `${fromNum} → ${toNum} servings`;
      } else if (rec.type === 'REDUCE_CAPACITY' && fromNum !== null && toNum !== null) {
        const deltaAbs = deltaServings !== null ? Math.abs(deltaServings) : Math.abs(fromNum - toNum);
        actionTitle = `Remove ${deltaAbs} serving${deltaAbs === 1 ? '' : 's'} of ${rec.ingredientName}`;
        transitionText = `${fromNum} → ${toNum} servings`;
      } else if (rec.from !== undefined && rec.to !== undefined && rec.from !== null && rec.to !== null) {
        transitionText = `${rec.from} → ${rec.to}`;
      }

      const sim = simByCandId.get(rec.id) || null;
      const afterResult = rec.result || sim?.result || null;
      const afterTotals = resolveCompletePlanTotals(
        afterResult,
        rec.afterTotals || null,
        state.ingredients,
        state.customFoods,
        state.meals
      );

      const nutRows = buildPlanAdjustmentNutritionRows(nowTotals, afterTotals, state.targets, state.targetModes);
      const hasAnyIncomplete = nutRows.some(r => r.nowIncomplete || r.afterIncomplete || r.changeIncomplete);

      const rowsHtml = nutRows.map(row => {
        const devTagHtml = row.deviationTag
          ? `<span class="pa-dev-tag">${esc(row.deviationTag)}</span>`
          : '';
        const incTitle = (row.nowIncomplete || row.afterIncomplete)
          ? ` title="${escAttr(`Incomplete: some foods lack ${row.label.toLowerCase()} data`)}"`
          : '';
        const fmtCellHtml = (numStr, unit) => numStr === '—'
          ? '—'
          : `${esc(numStr)}<span class="pa-u"> ${esc(unit)}</span>`;
        return `
          <tr class="pa-row"${incTitle}>
            <th scope="row" class="pa-col-nut">
              <span class="pa-nut-name">${esc(row.label)}</span>
              <span class="pa-nut-unit">${esc(row.unit)}</span>
              ${devTagHtml}
            </th>
            <td class="pa-col-num">${fmtCellHtml(row.nowNum, row.unit)}</td>
            <td class="pa-col-num">${fmtCellHtml(row.afterNum, row.unit)}</td>
            <td class="pa-col-num">${fmtCellHtml(row.changeNum, row.unit)}</td>
            <td class="pa-col-target">${esc(row.targetText)}</td>
          </tr>
        `;
      }).join('');

      const incompleteNoteHtml = hasAnyIncomplete
        ? `<div class="pa-incomplete-note">≥ Incomplete total: some foods lack data for this nutrient.</div>`
        : '';

      if (rec.type === 'INCREASE_CAPACITY') {
        const planNow = cache.baselineSummary?.result || baselineResultRef;
        if (planNow && afterResult) {
          const now = foodAmount(planNow, rec.ingredientId);
          const after = foodAmount(afterResult, rec.ingredientId);
          const extra = after.servings - now.servings;
          if (extra > PRECISION.SERVING_MIN_EPS) {
            const extraText = formatServingNumber(extra, 2);
            const grams = after.quantityMode === QUANTITY_MODES.DISCRETE
              ? '' : ` (+${formatQuantity(after.quantity - now.quantity)} ${after.unit})`;
            actionTitle = `Eat ${extraText} more serving${extraText === '1' ? '' : 's'} of ${rec.ingredientName}${grams}`;
            transitionText = `${formatServingNumber(now.servings, 2)} → ${formatServingNumber(after.servings, 2)} servings today. Apply raises the limit from ${fromNum} to ${toNum}.`;
          }
        }
      }

      const statusInfo = formatPlanAdjustmentSolverStatus(rec);
      const payoff = formatPayoff(computeGapChanges(nowTotals, afterTotals, state)) || statusInfo.text;
      const statusText = isStale ? `Outdated · ${payoff}` : payoff;

      // Progressive disclosure Details: solver codes, chips, ΔJ, objective interval, other changed foods
      const isUnresolved = Boolean(rec.isUnresolved || rec.rankingCertainty === 'unresolved');
      const visualScorePct = Math.round((rec.normalizedScore ?? 0) * 100);
      const deltaJText = (isUnresolved || typeof rec.objectiveImprovement !== 'number')
        ? 'unconfirmed'
        : `${formatDeltaJ(rec.objectiveImprovement, visualScorePct)} (${rec.objectiveImprovement >= 0 ? '+' : ''}${rec.objectiveImprovement.toFixed(6)})`;
      const intervalText = formatCompactObjInterval(rec.objectiveInterval);

      const diagChips = [
        `<span class="pa-chip">${esc(isUnresolved ? `~#${idx + 1}` : `#${idx + 1}`)}</span>`,
        `<span class="pa-chip">${esc(typeLabel)}</span>`,
        `<span class="pa-chip">${esc(statusInfo.code)}</span>`
      ];
      if (rec.comparisonStatus) {
        diagChips.push(`<span class="pa-chip">${esc(String(rec.comparisonStatus).replace(/_/g, ' '))}</span>`);
      }
      if (typeof rec.remainingOpenNodes === 'number' && Number.isFinite(rec.remainingOpenNodes)) {
        diagChips.push(`<span class="pa-chip">nodes: ${rec.remainingOpenNodes}</span>`);
      }

      const otherChanges = computePlanFoodChanges(baselineResultRef, afterResult, {
        excludeIngredientId: rec.ingredientId || null
      });
      let changedFoodsHtml;
      if (otherChanges === null) {
        changedFoodsHtml = `<div class="pa-details-muted">Other food changes unavailable.</div>`;
      } else if (otherChanges.length === 0) {
        changedFoodsHtml = `<div class="pa-details-muted">No other foods change quantity.</div>`;
      } else {
        changedFoodsHtml = `<ul class="pa-changed-list">${otherChanges.map(ch => {
          const fmtItem = (qty, serv) => ch.quantityMode === QUANTITY_MODES.DISCRETE
            ? `${formatServingNumber(serv, 2)} serv`
            : `${formatQuantity(qty)} ${ch.unit}`;
          const fromStr = ch.changeType === 'added' ? '0' : fmtItem(ch.fromQty, ch.fromServings);
          const toStr = ch.changeType === 'removed' ? '0' : fmtItem(ch.toQty, ch.toServings);
          return `<li class="pa-changed-item"><span class="pa-changed-name">${esc(ch.name)}</span><span class="pa-changed-delta">${esc(fromStr)} → ${esc(toStr)}</span></li>`;
        }).join('')}</ul>`;
      }

      const uncertaintyDetailHtml = rec.uncertaintyNote
        ? `<div class="pa-details-note">${esc(rec.uncertaintyNote)}</div>`
        : '';

      return `
        <article class="pa-card" data-rec-id="${escAttr(rec.id)}">
          <div class="pa-card-head">
            <div class="pa-card-title">${esc(actionTitle)}</div>
            ${transitionText ? `<div class="pa-card-transition">${esc(transitionText)}</div>` : ''}
          </div>

          <div class="pa-table-wrap">
            <table class="pa-table">
              <thead>
                <tr>
                  <th scope="col" class="pa-col-nut">Nutrient</th>
                  <th scope="col" class="pa-col-num">Now</th>
                  <th scope="col" class="pa-col-num">After</th>
                  <th scope="col" class="pa-col-num">Change</th>
                  <th scope="col" class="pa-col-target">Target</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
          </div>
          ${incompleteNoteHtml}

          <div class="pa-status-row">
            <span class="pa-status-text" title="${escAttr(statusText)}">${esc(statusText)}</span>
            <button type="button" class="btn-apply-rec pa-apply-btn" data-rec-id="${escAttr(rec.id)}">Apply</button>
          </div>

          <details class="pa-details">
            <summary class="pa-details-summary">
              <span>Details</span>
              <span class="pa-details-chevron" aria-hidden="true"></span>
            </summary>
            <div class="pa-details-body">
              <div class="pa-chip-row">${diagChips.join('')}</div>
              <div class="pa-diag-grid">
                <span class="pa-diag-label">ΔJ</span>
                <span class="pa-diag-val">${esc(deltaJText)}</span>
                <span class="pa-diag-label">Interval</span>
                <span class="pa-diag-val">${esc(intervalText)}</span>
                <span class="pa-diag-label">Status</span>
                <span class="pa-diag-val">${esc(statusInfo.text)}</span>
                ${rec.solverStatus ? `<span class="pa-diag-label">Solver</span><span class="pa-diag-val">${esc(rec.solverStatus)}</span>` : ''}
              </div>
              ${uncertaintyDetailHtml}
              <div class="pa-changed-section">
                <div class="pa-changed-heading">Other foods changed</div>
                ${changedFoodsHtml}
              </div>
            </div>
          </details>
        </article>
      `;
    }).join('');


    planHtml = `
      <section class="recommend-section-block pa-section" aria-label="Plan Adjustments">
        <div class="pa-section-header">
          <h2 class="pa-section-heading">Plan Adjustments</h2>
        </div>
        <div class="pa-cards-list">
          ${planCardsHtml}
        </div>
      </section>
    `;
  } else {
    const baseSummary = cache.baselineSummary || {};
    const baseFeasible = baseSummary.feasible !== false;
    const baseProvenOptimal = baseSummary.isProvenOptimal !== false && baseSummary.certification !== 'FEASIBLE_TIMEOUT' && baseSummary.certification !== 'FEASIBLE_UNPROVEN' && baseSummary.certification !== 'UNKNOWN';
    const baseDevs = baseSummary.deviations || {};
    const primaryKeys = ['calories', 'protein', 'carbs', 'fat'];
    const configuredPrimary = primaryKeys.filter(k => baseDevs[k]?.configured !== false && baseDevs[k]);
    const anyUnevaluable = configuredPrimary.some(k => baseDevs[k]?.evaluable === false);
    const allEvaluableWithinTol = configuredPrimary.length > 0 && configuredPrimary.every(k => {
      const d = baseDevs[k];
      if (!d || d.evaluable === false) return false;
      const pct = typeof d.percentage === 'number' && Number.isFinite(d.percentage) ? Math.abs(d.percentage) : null;
      return d.met === true || (pct !== null && pct <= PRECISION.MACRO_MATERIALITY_EPS * 100);
    });
    const stage1Val = baseSummary.objectives?.stage1;
    const stage1WithinEps = typeof stage1Val === 'number' && Number.isFinite(stage1Val) && stage1Val <= PRECISION.OBJECTIVE_EPS;
    const isTrulyOptimal = baseFeasible && baseProvenOptimal && !anyUnevaluable && allEvaluableWithinTol && stage1WithinEps;

    let bannerText;
    if (!baseFeasible) {
      bannerText = 'Current plan is infeasible. No single-step adjustments resolved the constraint conflicts.';
    } else if (!baseProvenOptimal && baseSummary.certification !== 'OPTIMAL_WITHIN_TOLERANCE') {
      bannerText = `No verified adjustments returned (baseline: ${baseSummary.certification || 'NON_OPTIMAL'}).`;
    } else if (isTrulyOptimal) {
      bannerText = "Today's plan is optimal (0.0 macro error). No adjustments needed.";
    } else if (anyUnevaluable) {
      bannerText = 'No single-step adjustments found. Incomplete intake data prevents confirming optimality.';
    } else {
      bannerText = 'Nothing worth changing today.';
    }

    planHtml = `
      <section class="recommend-section-block pa-section" aria-label="Plan Adjustments">
        <div class="pa-section-header">
          <h2 class="pa-section-heading">Plan Adjustments</h2>
        </div>
        <div class="pa-empty-status">${esc(bannerText)}</div>
      </section>
    `;
  }

  // Debug log toggle
  let debugHtml = '';
  if (this.recommendationDebugLog) {
    debugHtml = `
      <div class="recommend-debug-toggle-wrap">
        <button type="button" class="recommend-debug-toggle-btn" id="toggle-debug-log-btn">SHOW CALCULATION DEBUG LOG</button>
        <pre class="recommend-debug-log hidden" id="recommend-debug-log">${esc(this.recommendationDebugLog)}</pre>
      </div>
    `;
  }

  container.innerHTML = `${staleHtml}${groceryHtml}${planHtml}${debugHtml}`;
  this._bindRecommendListeners(cache);
}

export function _bindRecommendListeners(cache) {
  const ui = this;
  const reanalyzeBtn = document.getElementById('reanalyze-btn');
  reanalyzeBtn?.addEventListener('click', () => ui.runRecommendationAnalysis());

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
          ui.showErrors(['Recommendation is stale. Re-analyzing...']);
          ui.runRecommendationAnalysis();
        } else {
          ui.showErrors([applyOutcome.message || 'Failed to apply recommendation.']);
        }
        return;
      }

      // Applied successfully
      ui.renderIngredients();
      ui.renderTargets();
      ui.renderResults({ scroll: false });
      ui.clearErrors();

      // Re-analyze on new state
      ui.runRecommendationAnalysis();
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
          ui.showErrors(['Recommendation is stale. Re-analyzing...']);
          ui.runRecommendationAnalysis();
        } else {
          ui.showErrors([applyOutcome.message || 'Failed to restock ingredient.']);
        }
        return;
      }

      // Applied successfully
      ui.renderIngredients();
      ui.renderTargets();
      ui.renderResults({ scroll: false });
      ui.clearErrors();

      // Re-analyze on new state
      ui.runRecommendationAnalysis();
    });
  });
}
