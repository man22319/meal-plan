import { state, findIngredientById } from '../core/state.js';
import { hasAnyConsumptionState } from '../core/consumptionLock.js';
import { StateStorage } from '../io/saveState.js';
import { toggleIngredientEaten } from '../core/consumptionActions.js';
import { validateSolutionMinQuantity } from '../core/minQuantity.js';
import { bindPressAndHold } from './pressHold.js';
import { esc, escAttr } from './html.js';
import { getLocalDateString, addLocalCalendarDays } from '../core/stats.js';
import { createIntakeSnapshot, recordIntakeSnapshot, compareSnapshotToLiveConsumption } from '../core/history.js';
import {
  countConsumedCustomFoods,
  detectInfeasibleDimensions,
  getUnassignedCustomFoods,
  summarizeCustomFoodTotals,
  combineNutrientTotals,
  resolveMealTotals
} from '../core/customFoods.js';
import { resolveCustomFoodConsumedQuantity } from '../core/consumptionLock.js';
import {
  QUANTITY_MODES,
  resolveFoodQuantityMode,
  resolveServingSize,
  syncPartialServings,
  describeFoodQuantity,
  formatConsumptionProgress,
  formatServingLabel,
  formatServingNumber
} from '../core/units.js';
import {
  formatDateMMDDYYYY,
  formatDateTime12h,
  formatNutrientTarget
} from '../core/formatters.js';
import { formatNutrientEvaluation } from '../core/reportFormatters.js';
import {
  NUTRIENT_META,
  parseOptionalNutrient,
  formatCleanNutrient,
  evaluateAllNutrientTargets
} from '../core/nutrients.js';
import { getDeviationColor, formatSignedDeviationPercent } from '../core/deviationColor.js';
import { resolveIngredientTags } from '../core/tags.js';
import { renderTagIconStripHtml } from './tagIcons.js';
import { PRECISION } from '../core/precision.js';
import { renderWeightTab } from './weightTab.js';
import { renderStatsForNerds } from './statsForNerds.js';
import { MAX_VISIBLE_TITLE_TAGS, _getTagDictionary, _bindTagInspectEvents } from './tagPicker.js';

export function formatSolveStatusLine(solveInfo) {
  if (!solveInfo || typeof solveInfo !== 'object') return '';
  const absGap = (typeof solveInfo.absoluteGap === 'number' && Number.isFinite(solveInfo.absoluteGap))
    ? solveInfo.absoluteGap
    : null;
  const gapText = absGap !== null
    ? (Math.abs(absGap) < 1e-4 && absGap !== 0 ? absGap.toExponential(2) : absGap.toFixed(4))
    : 'unknown';
  const effAbsTol = (typeof solveInfo.absTolerance === 'number' && Number.isFinite(solveInfo.absTolerance))
    ? solveInfo.absTolerance
    : PRECISION.SOLVER_MIP_ABS_GAP_TOLERANCE;
  const isProven = Boolean(
    solveInfo.isProvenOptimal === true ||
    solveInfo.certification === 'PROVEN_OPTIMAL' ||
    solveInfo.terminationReason === 'ROOT_INTEGRAL' ||
    solveInfo.terminationReason === 'TREE_EXHAUSTED' ||
    solveInfo.terminationReason === 'LP_OPTIMAL'
  );
  if (solveInfo.isOptimal === true) {
    if (isProven) {
      if (solveInfo.microOptimizationEnabled === true) {
        return `Proven optimal for macros + micronutrients (gap ${gapText})`;
      }
      if (solveInfo.microOptimizationEnabled === false) {
        return `Proven optimal for macro targets (micronutrients not optimized, gap ${gapText})`;
      }
      return `Proven optimal (gap ${gapText})`;
    }
    const triggerNote = solveInfo.gapTrigger === 'relative' && typeof solveInfo.relTolerance === 'number'
      ? `${(solveInfo.relTolerance * 100).toFixed(4)}% rel`
      : `${effAbsTol}`;
    if (solveInfo.microOptimizationEnabled === true) {
      return `Optimal for macros + micronutrients within ${triggerNote} (gap ${gapText})`;
    }
    if (solveInfo.microOptimizationEnabled === false) {
      return `Optimal for macro targets within ${triggerNote} (micronutrients not optimized)`;
    }
    return `Optimal within ${triggerNote} (gap ${gapText})`;
  }
  if (absGap !== null && absGap <= PRECISION.SOLVER_NEAR_OPTIMAL_ABS_GAP) {
    return `Near-optimal, not proven (gap ${gapText})`;
  }
  return `Best plan found in the time limit; it may be well below optimal (gap ${gapText})`;
}

/**
 * Returns true when an ingredient unit represents liquid volume in mL.
 * @param {string} unit
 * @returns {boolean}
 */
export function isLiquidUnit(unit) {
  return typeof unit === 'string' && unit.trim().toLowerCase() === 'ml';
}

/**
 * Returns display badge and status wording for an ingredient based on its unit.
 * Liquid (mL) items display DRANK/drank; solid (g and other) items display EATEN/eaten.
 * @param {string} unit
 */
export function getConsumptionLabels(unit) {
  if (isLiquidUnit(unit)) {
    return {
      badge: 'DRANK',
      pastLower: 'drank',
      pastTitle: 'Drank',
      partialPrefix: 'Partially drank',
      holdPrompt: 'Hold to mark drank'
    };
  }
  return {
    badge: 'EATEN',
    pastLower: 'eaten',
    pastTitle: 'Eaten',
    partialPrefix: 'Partially eaten',
    holdPrompt: 'Hold to mark eaten'
  };
}

export function renderResults({ scroll = true } = {}) {
  const ui = this;
  const r = state.result;
  if (!r) { ui.hideResults(); return; }

  const section = document.getElementById('results-section');
  if (!section) return;

  // Final invariant gate: never display a meal plan containing sub-2 g or active 0 g solver items.
  const minCheck = validateSolutionMinQuantity(r, { ingredients: state.ingredients });
  if (!minCheck.ok) {
    const cardsEl = document.getElementById('meal-result-cards');
    if (cardsEl) {
      cardsEl.innerHTML = `<div class="plan-adjustment-warning" role="alert"><div class="plan-adjustment-title">SOLUTION VALIDATION FAILED</div><div class="plan-adjustment-body">${esc(minCheck.error)}</div></div>`;
    }
    const consEl = document.getElementById('consumption-container');
    if (consEl) consEl.innerHTML = '';
    section.classList.remove('hidden');
    return;
  }

  ui.initActualModal();

  const uneatenAllBtn = document.getElementById('uneaten-all-btn');
  if (uneatenAllBtn) {
    uneatenAllBtn.disabled = !hasAnyConsumptionState(state);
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

  // Shared canonical row renderer for assigned and unassigned custom foods
  const renderCustomFoodResultRow = (cf, { includeMicros = false } = {}) => {
    const isEstCal = cf.confidence?.calories === 'estimated';
    const isEstPro = cf.confidence?.protein === 'estimated';
    const isEstCarb = cf.confidence?.carbs === 'estimated';
    const isEstFat = cf.confidence?.fat === 'estimated';

    const resolvedCf = resolveCustomFoodConsumedQuantity(cf, state.eatenItems);
    const cfPlanned = resolvedCf.loggedQty;
    const cfEaten = resolvedCf.eatenQuantity;
    const cfRatio = resolvedCf.ratio;
    const cfIsUneaten = !(cfEaten > 0);
    const cfHasIncomplete = cfPlanned > 0 && (cfPlanned - cfEaten) > 1e-6;

    const calStr = cf.calories !== null ? `${isEstCal ? '~' : ''}${Math.round(cf.calories * cfRatio)} kcal` : '—';
    const proStr = cf.protein !== null ? `${isEstPro ? '~' : ''}${formatCleanNutrient(cf.protein * cfRatio, { decimals: 1 })}P` : '—P';
    const carbStr = cf.carbs !== null ? `${isEstCarb ? '~' : ''}${formatCleanNutrient(cf.carbs * cfRatio, { decimals: 1 })}C` : '—C';
    const fatStr = cf.fat !== null ? `${isEstFat ? '~' : ''}${formatCleanNutrient(cf.fat * cfRatio, { decimals: 1 })}F` : '—F';

    const cfDesc = describeFoodQuantity(cf, {
      quantity: cfHasIncomplete ? cfEaten : cfPlanned,
      knownIngredients: state.ingredients,
      physicalFormatter: (v) => formatCleanNutrient(v, { decimals: 1 })
    });
    const cfSubText = cfHasIncomplete
      ? formatConsumptionProgress(cf, cfEaten, cfPlanned, {
          knownIngredients: state.ingredients,
          eatenServings: cf.eatenServings,
          plannedServings: cf.servings,
          physicalFormatter: (v) => formatCleanNutrient(v, { decimals: 1 })
        })
      : cfDesc.text;

    const cfFibRaw = includeMicros ? parseOptionalNutrient(cf.fiber) : null;
    const cfSodRaw = includeMicros ? parseOptionalNutrient(cf.sodium) : null;
    const cfPotRaw = includeMicros ? parseOptionalNutrient(cf.potassium) : null;
    const cfMicroStr = includeMicros && (cfFibRaw !== null || cfSodRaw !== null || cfPotRaw !== null)
      ? ` · Fib ${cfFibRaw !== null ? `${formatCleanNutrient(cfFibRaw * cfRatio)}g` : '—'} / Na ${cfSodRaw !== null ? `${formatCleanNutrient(cfSodRaw * cfRatio)}mg` : '—'} / K ${cfPotRaw !== null ? `${formatCleanNutrient(cfPotRaw * cfRatio)}mg` : '—'}`
      : '';
    const badgeText = cfIsUneaten ? 'NOT EATEN' : (cfHasIncomplete ? 'PARTIAL' : 'CUSTOM');

    return `
      <div class="result-ingredient-row is-custom-consumed${cfIsUneaten ? ' is-custom-uneaten' : ''}">
        <div class="result-ingredient-left">
          <span class="result-ingredient-name">Custom · ${esc(cf.name)}</span>
          <span class="result-planned-sub">${esc(cfSubText)}</span>
        </div>
        <div class="result-ingredient-right">
          <div class="result-qty-line">
            <span class="result-ingredient-qty">${calStr}</span>
            <span class="custom-badge">${badgeText}</span>
          </div>
          <span class="result-servings">${proStr} / ${carbStr} / ${fatStr}${cfMicroStr}</span>
        </div>
      </div>
    `;
  };

  // Meal cards
  const cardsEl = document.getElementById('meal-result-cards');
  if (cardsEl) {
    cardsEl.innerHTML = r.mealResults.map((meal, mealIdx) => {
      const mealResolved = resolveMealTotals(meal, state.customFoods, state.meals, { eatenItems: state.eatenItems });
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
          const currentQty = item.quantity ?? plannedQty;
          const eatenQty = typeof item.eatenQuantity === 'number'
            ? item.eatenQuantity
            : (item.isCompleted ? plannedQty : 0);
          const isReoptimizedEaten = Boolean(
            item.isLocked && eatenQty > 0 && currentQty > 0 && (currentQty - eatenQty) < 1e-6
          );
          const isCompleted = Boolean(
            item.isCompleted || (plannedQty > 0 && (plannedQty - eatenQty) < 1e-6) || isReoptimizedEaten
          );
          const isPartiallyEaten = eatenQty > 0 && !isCompleted;
          const isActual = Boolean(item.isActual);
          const qty = isActual ? item.actualQuantity : item.quantity;

          const mode = resolveFoodQuantityMode(item, state.ingredients);
          const servingSize = resolveServingSize(item, state.ingredients);
          const synced = syncPartialServings({
            plannedPhysical: plannedQty,
            eatenPhysical: eatenQty,
            servingSize,
            plannedServings: typeof item.servings === 'number' ? item.servings : null
          });
          const remainingQty = synced.remainingPhysical;
          const activeQty = isPartiallyEaten ? remainingQty : qty;
          const activeServ = isPartiallyEaten
            ? synced.remainingServings
            : (servingSize > 0 ? activeQty / servingSize : synced.plannedServings);

          const consumptionLabels = getConsumptionLabels(item.unit);
          const badges = [
            isCompleted ? `<span class="eaten-badge">${consumptionLabels.badge}</span>` : '',
            isPartiallyEaten ? '<span class="partial-badge">PARTIAL</span>' : '',
            isActual && !isCompleted ? '<span class="actual-badge">ACTUAL</span>' : ''
          ].join('');

          const isDiscreteItem = mode === QUANTITY_MODES.DISCRETE;
          let qtyDisplay = isDiscreteItem
            ? formatServingLabel(activeServ, 2)
            : `${Math.round(activeQty)} ${esc(item.unit)}`;
          let subDisplay = '';
          if (isPartiallyEaten || (isCompleted && !isActual && eatenQty > 0 && remainingQty > 0)) {
            const progressText = formatConsumptionProgress(item, synced.eatenPhysical, synced.plannedPhysical, {
              verb: consumptionLabels.pastLower,
              eatenServings: synced.eatenServings,
              plannedServings: synced.plannedServings,
              knownIngredients: state.ingredients
            });
            subDisplay = `<span class="result-planned-sub">${esc(progressText)}</span>`;
          } else if (isActual) {
            const plannedText = isDiscreteItem
              ? formatServingLabel(synced.plannedServings, 2)
              : `${Math.round(item.plannedQuantity)} ${esc(item.unit)}`;
            subDisplay = `<span class="result-planned-sub">planned ${esc(plannedText)}</span>`;
          }
          const servingsCaptionHtml = isDiscreteItem
            ? ''
            : `<span class="result-servings">(${activeServ.toFixed(2)} serv)</span>`;

          const statusAriaLabel = isCompleted
            ? consumptionLabels.pastTitle
            : (isPartiallyEaten
              ? (isDiscreteItem
                ? `${consumptionLabels.partialPrefix}: ${formatServingNumber(synced.eatenServings, 2)}/${formatServingNumber(synced.plannedServings, 2)} servings`
                : `${consumptionLabels.partialPrefix}: ${Math.round(synced.eatenPhysical)}/${Math.round(synced.plannedPhysical)}`)
              : consumptionLabels.holdPrompt);

          const dbIng = findIngredientById(item.id || item.foodDefinitionId, state.ingredients);
          const rowTags = dbIng ? resolveIngredientTags(dbIng, _getTagDictionary()) : [];
          const rowTagsHtml = rowTags.length > 0
            ? renderTagIconStripHtml(rowTags, {
                maxVisible: MAX_VISIBLE_TITLE_TAGS,
                size: 14,
                context: 'result',
                ingId: dbIng.id
              })
            : '';

          return `
              <div class="result-ingredient-row ${isActual ? 'is-actual' : ''} ${isCompleted ? 'is-eaten' : ''} ${isPartiallyEaten ? 'is-partial' : ''}"
                   role="button"
                   tabindex="0"
                   data-meal-id="${escAttr(item.mealId || meal.id || mealIdx)}"
                   data-ing-id="${escAttr(item.id || item.name)}"
                   data-meal-name="${escAttr(meal.name)}"
                   data-ing-name="${escAttr(item.name)}"
                   data-unit="${escAttr(item.unit)}"
                   data-quantity-mode="${escAttr(mode)}"
                   data-serving-size="${servingSize || ''}"
                   data-planned="${plannedQty}"
                   data-eaten="${eatenQty}"
                   data-remaining="${remainingQty}"
                   data-actual="${isActual ? item.actualQuantity : ''}"
                   data-is-actual="${isActual ? 'true' : 'false'}"
                   data-is-eaten="${isCompleted ? 'true' : 'false'}"
                   data-is-partial="${isPartiallyEaten ? 'true' : 'false'}"
                   aria-label="${statusAriaLabel}: ${escAttr(item.name)} in ${escAttr(meal.name)}">
                <div class="hold-progress" aria-hidden="true">
                  <svg class="hold-progress-svg" preserveAspectRatio="none">
                    <path class="hold-progress-track" fill="none" vector-effect="non-scaling-stroke" />
                    <path class="hold-progress-value" fill="none" vector-effect="non-scaling-stroke" />
                  </svg>
                </div>
                <div class="result-ingredient-left">
                  <span class="result-ingredient-name"><span class="result-ingredient-name-text">${esc(item.name)}</span>${rowTagsHtml}</span>
                  ${subDisplay}
                </div>
                <div class="result-ingredient-right">
                  <div class="result-qty-line">
                    <span class="result-ingredient-qty">${qtyDisplay}</span>
                    ${badges}
                  </div>
                  ${servingsCaptionHtml}
                </div>
              </div>
            `;
        }).join('')
        : '<div class="result-no-items">No ingredients assigned</div>';

      let customGroupHTML = '';
      if (hasCustom) {
        const customRows = assignedCustom.map(cf => renderCustomFoodResultRow(cf, { includeMicros: true })).join('');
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
          const outcome = toggleIngredientEaten(row.dataset.mealId, row.dataset.ingId);
          if (outcome.errors && outcome.errors.length > 0) {
            ui.showErrors(outcome.errors);
            return;
          }
          StateStorage.save();
          ui.renderResults({ scroll: false });
        }
      });

      const handleOpen = () => {
        const mealId = row.dataset.mealId;
        const ingId = row.dataset.ingId;
        const mealName = row.dataset.mealName;
        const ingName = row.dataset.ingName;
        const unit = row.dataset.unit;
        const quantityMode = row.dataset.quantityMode || 'continuous';
        const servingSize = row.dataset.servingSize ? parseFloat(row.dataset.servingSize) : null;
        const plannedQuantity = parseFloat(row.dataset.planned) || 0;
        const actualQuantity = row.dataset.actual !== '' ? parseFloat(row.dataset.actual) : null;
        const isActual = row.dataset.isActual === 'true';

        ui.openActualModal({
          mealId,
          ingId,
          mealName,
          ingName,
          unit,
          quantityMode,
          servingSize,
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

    _bindTagInspectEvents(cardsEl);
  }

  // ── Unassigned Custom Foods Result Card ──
  const unassignedEl = document.getElementById('unassigned-custom-cards');
  if (unassignedEl) {
    const unassigned = getUnassignedCustomFoods(state.customFoods, state.meals);
    if (unassigned.length > 0) {
      const unassignedTotals = summarizeCustomFoodTotals(unassigned, { meals: state.meals, eatenItems: state.eatenItems });
      const unassignedRows = unassigned.map(cf => renderCustomFoodResultRow(cf, { includeMicros: false })).join('');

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
  ui.renderConsumptionCard();

  // Consolidated Daily Summary + Complete 7-Nutrient Target Evaluation
  // Always derive custom-food totals from canonical actual consumption (amountEaten).
  let effectiveTotals = r.combinedTotals || r.totals;
  let effectiveCfTotals = r.customFoodTotals;

  if (Array.isArray(state.customFoods) && r.totals) {
    const optItemsCount = Array.isArray(r.mealResults)
      ? r.mealResults.reduce((sum, m) => sum + (m.items?.length || 0), 0)
      : 0;
    effectiveCfTotals = summarizeCustomFoodTotals(state.customFoods, {
      meals: state.meals,
      eatenItems: state.eatenItems
    });
    const activeCfCount = countConsumedCustomFoods(state.customFoods, state.eatenItems);
    effectiveTotals = combineNutrientTotals(r.totals, effectiveCfTotals, optItemsCount, activeCfCount);
  }

  const effectiveDeviations = evaluateAllNutrientTargets(effectiveTotals, state.targets, {
    targetModes: state.targetModes
  });

  const macroLabels = [
    { key: 'calories', label: 'Calories', unit: 'kcal', round: true },
    { key: 'protein', label: 'Protein', unit: 'g', round: false },
    { key: 'carbs', label: 'Carbs', unit: 'g', round: false },
    { key: 'fat', label: 'Fat', unit: 'g', round: false }
  ];

  const fmtSummaryVal = (val, isUnknown, round, hasKnown = true) => {
    if (isUnknown && (!hasKnown || val === null || val === undefined)) return '—';
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const prefix = isUnknown ? '≥' : '';
    return `${prefix}${round ? Math.round(val) : val.toFixed(1)}`;
  };

  const hasCustomFoods = Boolean(state.customFoods && state.customFoods.length > 0 && effectiveCfTotals);

  const summaryTableRows = macroLabels.map(m => {
    const ev = effectiveDeviations[m.key];
    const targetStr = ev.configured
      ? esc(formatNutrientTarget(ev, { includeUnit: false }))
      : '—';

    const cfRaw = hasCustomFoods ? effectiveCfTotals[m.key] : 0;
    const cfUnknown = hasCustomFoods && Boolean(effectiveCfTotals[`${m.key}Unknown`]);
    const cfHasKnown = hasCustomFoods
      ? (effectiveCfTotals[`${m.key}HasKnown`] !== undefined
        ? Boolean(effectiveCfTotals[`${m.key}HasKnown`])
        : (typeof cfRaw === 'number' && cfRaw > 0))
      : true;
    const customStr = hasCustomFoods
      ? fmtSummaryVal(cfRaw, cfUnknown, m.round, cfHasKnown)
      : (m.round ? '0' : '0.0');

    const optRaw = r.totals?.[m.key];
    const optStr = fmtSummaryVal(optRaw, Boolean(r.totals?.[`${m.key}Unknown`]), m.round);

    const totRaw = effectiveTotals[m.key];
    const totUnknown = Boolean(effectiveTotals[`${m.key}Unknown`]);
    const totStr = fmtSummaryVal(totRaw, totUnknown, m.round);

    return `
      <tr>
        <th scope="row" class="summary-col-metric">
          <span class="summary-metric-name">${m.label}</span>
          <span class="summary-metric-unit">${m.unit}</span>
        </th>
        <td class="summary-col-num summary-col-muted">${customStr}</td>
        <td class="summary-col-num summary-col-muted">${optStr}</td>
        <td class="summary-col-num summary-col-total">${totStr}</td>
        <td class="summary-col-num summary-col-target">${targetStr}</td>
      </tr>
    `;
  }).join('');

  const configuredDeviationRowsHtml = macroLabels
    .map(m => effectiveDeviations[m.key])
    .filter(ev => ev && ev.configured)
    .map(ev => {
      const meta = NUTRIENT_META[ev.nutrient];
      const fmt = formatNutrientEvaluation(ev);
      const isUnavailable = ev.state === 'unevaluable' || fmt.adverseMagnitudePct === null;
      const color = getDeviationColor(fmt.adverseMagnitudePct, fmt.colorOptions || { unavailable: isUnavailable });
      const pctText = isUnavailable ? '—' : formatSignedDeviationPercent(fmt.signedViolationPct, 1);
      const titleAttr = isUnavailable ? ` title="${escAttr(fmt.statusText || 'Unavailable')}"` : '';
      return `
        <div class="summary-dev-row" data-nutrient="${escAttr(ev.nutrient)}">
          <span class="summary-dev-lbl">${esc(meta.label)}</span>
          <span class="summary-dev-val" style="color: ${color.oklch}"${titleAttr}>${esc(pctText)}</span>
        </div>
      `;
    }).join('');

  const configuredPrimary = macroLabels.filter(m => effectiveDeviations[m.key]?.configured);
  const allMacrosMatch = configuredPrimary.length > 0 && configuredPrimary.every(m => effectiveDeviations[m.key]?.met === true);

  const calAbs = effectiveDeviations.calories?.absolute;
  const proPct = effectiveDeviations.protein?.percentage;
  const carbPct = effectiveDeviations.carbs?.percentage;
  const fatPct = effectiveDeviations.fat?.percentage;

  const effectiveApproximate = !allMacrosMatch && (
    (typeof calAbs === 'number' && Math.abs(calAbs) > 50) ||
    (typeof proPct === 'number' && Math.abs(proPct) > 5) ||
    (typeof carbPct === 'number' && Math.abs(carbPct) > 5) ||
    (typeof fatPct === 'number' && Math.abs(fatPct) > 5)
  );

  const microSummaryDefs = [
    { key: 'fiber', label: 'Dietary Fiber', unit: 'g' },
    { key: 'sodium', label: 'Sodium', unit: 'mg' },
    { key: 'potassium', label: 'Potassium', unit: 'mg' }
  ];

  const microSummaryRows = microSummaryDefs.map(m => {
    const ev = effectiveDeviations[m.key];
    const rawVal = effectiveTotals[m.key];
    const isUnknown = Boolean(effectiveTotals[`${m.key}Unknown`]);
    const hasNumeric = typeof rawVal === 'number' && Number.isFinite(rawVal);
    const valHtml = hasNumeric
      ? `${isUnknown ? '≥' : ''}${formatCleanNutrient(rawVal, { decimals: 1 })} ${m.unit}`
      : '—';
    const incompleteTagHtml = !hasNumeric
      ? '<span class="summary-micro-tag is-missing" title="No ingredients have recorded data for this nutrient">no data</span>'
      : (isUnknown
        ? '<span class="summary-micro-tag is-partial" title="Some ingredients are missing data for this nutrient">partial data</span>'
        : '');

    if (!ev.configured) {
      return `
        <div class="summary-micro-row">
          <span class="summary-micro-name">${m.label}</span>
          <div class="summary-micro-right">
            <span class="summary-micro-val">${valHtml}</span>
            ${incompleteTagHtml}
          </div>
        </div>
      `;
    }

    const fmt = formatNutrientEvaluation(ev);
    const targetTagHtml = `<span class="summary-micro-target">/ ${esc(fmt.targetText)}</span>`;
    const isUnavailable = ev.state === 'unevaluable' || fmt.signedViolationPct === null;
    const evalDetailHtml = ev.state === 'unevaluable'
      ? `<div class="summary-micro-eval deviation-unavailable">${esc(fmt.statusText)}</div>`
      : (isUnavailable
        ? `<div class="summary-micro-eval deviation-unavailable" title="Unavailable">—</div>`
        : `<div class="summary-micro-eval ${fmt.cssClass}">${esc(formatSignedDeviationPercent(fmt.signedViolationPct, 1))}</div>`);

    return `
      <div class="summary-micro-row summary-micro-row-targeted">
        <div class="summary-micro-top">
          <span class="summary-micro-name">${m.label}</span>
          <div class="summary-micro-right">
            <span class="summary-micro-val">${valHtml}</span>
            ${targetTagHtml}
            ${incompleteTagHtml}
          </div>
        </div>
        ${evalDetailHtml}
      </div>
    `;
  }).join('');

  const dailySummaryEl = document.getElementById('daily-summary');
  if (dailySummaryEl) {
    const today = getLocalDateString();
    const existingSnapshot = state.intakeHistory && state.intakeHistory[today];
    const isSnapshotted = Boolean(existingSnapshot);
    const snapStatus = compareSnapshotToLiveConsumption(existingSnapshot, state, { todayDate: today });
    const isSnapshotStale = Boolean(isSnapshotted && snapStatus.isStale);
    const snapshotBtnText = isSnapshotted ? 'UPDATE TODAY SNAPSHOT' : 'SNAPSHOT TODAY';
    const yesterday = addLocalCalendarDays(today, -1);
    const snapshotItemCount = existingSnapshot?.eatenItemCount ?? null;

    let snapshotKcalDisplay = '—';
    if (existingSnapshot && existingSnapshot.totals) {
      if (typeof existingSnapshot.totals.calories === 'number') {
        const isCalUnknown = Boolean(existingSnapshot.totals.caloriesUnknown);
        const rounded = Math.round(existingSnapshot.totals.calories);
        snapshotKcalDisplay = isCalUnknown ? `≥${rounded} kcal` : `${rounded} kcal`;
      }
    }

    const liveKcalDisplay = (() => {
      const val = snapStatus.liveTotals?.calories;
      if (typeof val !== 'number' || !Number.isFinite(val)) return '0 kcal';
      const isUnknown = Boolean(snapStatus.liveTotals?.caloriesUnknown);
      return `${isUnknown ? '≥' : ''}${Math.round(val)} kcal`;
    })();

    const snapshotRecordedText = existingSnapshot?.recordedAt
      ? formatDateTime12h(existingSnapshot.recordedAt)
      : '';
    const snapshotBadgeLabel = isSnapshotStale ? 'Snapshot (outdated)' : 'Snapshot';
    const snapshotBadgeTitle = isSnapshotStale
      ? `Saved snapshot does not match current consumption (${snapshotKcalDisplay} saved vs ${liveKcalDisplay} current)`
      : (existingSnapshot?.totals?.caloriesUnknown
        ? `Saved snapshot (not live) — known subtotal; contains items with unknown calories${snapshotRecordedText ? ` (recorded ${snapshotRecordedText})` : ''}`
        : `Saved snapshot (not live)${snapshotRecordedText ? ` — recorded ${snapshotRecordedText}` : ''}; click UPDATE TODAY SNAPSHOT to refresh`);
    const snapshotBadge = isSnapshotted
      ? `<span class="snapshot-status-badge${isSnapshotStale ? ' is-stale' : ''}" title="${escAttr(snapshotBadgeTitle)}"><span>${snapshotBadgeLabel}</span>${snapshotItemCount !== null ? `<span>${snapshotItemCount} item${snapshotItemCount !== 1 ? 's' : ''}</span>` : ''}<span>${snapshotKcalDisplay}</span>${snapshotRecordedText ? `<span class="snapshot-recorded-time">saved ${esc(snapshotRecordedText)}</span>` : ''}</span>`
      : '';

    const staleCountDiff = isSnapshotStale && snapStatus.savedCount !== snapStatus.liveCount
      ? ` (${snapStatus.savedCount} saved item${snapStatus.savedCount !== 1 ? 's' : ''} vs ${snapStatus.liveCount} current)`
      : '';
    const snapshotStaleBanner = isSnapshotStale
      ? `<div class="snapshot-stale-banner" role="status" data-snapshot-stale="true">Saved snapshot represents an earlier state: <strong>${esc(snapshotKcalDisplay)}</strong> saved vs <strong>${esc(liveKcalDisplay)}</strong> consumed${esc(staleCountDiff)}. Click <strong>UPDATE TODAY SNAPSHOT</strong> to sync.</div>`
      : '';

    dailySummaryEl.innerHTML = `
      <div class="summary-card">
        <div class="summary-header-row">
          <div class="summary-title">Daily Summary</div>
          ${snapshotBadge}
        </div>
        ${snapshotStaleBanner}

        <div class="summary-table-wrap">
          <table class="daily-summary-table">
            <thead>
              <tr>
                <th scope="col" class="summary-col-metric">Nutrient</th>
                <th scope="col" class="summary-col-num">Custom</th>
                <th scope="col" class="summary-col-num">Optimized</th>
                <th scope="col" class="summary-col-num">Total</th>
                <th scope="col" class="summary-col-num">Target</th>
              </tr>
            </thead>
            <tbody>
              ${summaryTableRows}
            </tbody>
          </table>
        </div>

        ${configuredDeviationRowsHtml ? `<div class="summary-deviations-section">
          <div class="summary-deviations-title">Deviations</div>
          <div class="summary-deviations-list">
            ${configuredDeviationRowsHtml}
          </div>
        </div>` : ''}

        <div class="summary-micros-section">
          <div class="summary-micros-title">Micronutrients</div>
          <div class="summary-micros-list">
            ${microSummaryRows}
          </div>
        </div>
        <div class="summary-actions">
          <button type="button" class="btn btn-sm ${isSnapshotted ? 'btn-update-snapshot' : 'btn-snapshot'}${isSnapshotStale ? ' is-stale' : ''}" id="snapshot-intake-btn">
            ${snapshotBtnText}
          </button>
          <button type="button" class="btn btn-sm" id="late-snapshot-toggle-btn">LOG LATE SNAPSHOT</button>
        </div>
        <div id="late-snapshot-panel" class="late-snapshot-panel hidden">
          <div class="late-snapshot-row">
            <label for="late-snapshot-date" class="late-snapshot-label">Snapshot Date</label>
            <input type="date" id="late-snapshot-date" class="late-snapshot-date-input" value="${escAttr(yesterday)}" max="${escAttr(yesterday)}" />
          </div>
          <div id="late-snapshot-duplicate-warning" class="late-snapshot-warning hidden"></div>
          <label id="late-snapshot-overwrite-wrap" class="late-snapshot-overwrite-wrap hidden">
            <input type="checkbox" id="late-snapshot-overwrite-confirm" />
            <span>Overwrite existing snapshot for this date</span>
          </label>
          <div id="late-snapshot-error" class="late-snapshot-error hidden"></div>
          <div class="late-snapshot-actions">
            <button type="button" class="btn btn-sm btn-primary" id="late-snapshot-save-btn">SAVE LATE SNAPSHOT</button>
            <button type="button" class="btn btn-sm" id="late-snapshot-cancel-btn">CANCEL</button>
          </div>
        </div>
      </div>
    `;

    const commitSnapshotForDate = (targetDate, anchorBtn, { isLate = false, allowOverwrite = false } = {}) => {
      const snapshot = createIntakeSnapshot(state, targetDate, new Date().toISOString(), {
        todayDate: today,
        isLate
      });

      if (!snapshot || snapshot.eatenItemCount === 0) {
        ui._showSnapshotHint(anchorBtn, 'Mark items as EATEN first (hold an ingredient row) or add custom foods.', 'warn');
        return false;
      }

      const res = recordIntakeSnapshot(state.intakeHistory, snapshot, { allowOverwrite });
      if (!res.error) {
        state.intakeHistory = res.intakeHistory;
        state.backfillReport = null;
        StateStorage.save();
        ui.renderResults({ scroll: false });
        renderWeightTab();
        return true;
      } else {
        ui._showSnapshotHint(anchorBtn, `Snapshot failed: ${res.error}`, 'error');
        return false;
      }
    };

    const snapshotBtn = document.getElementById('snapshot-intake-btn');

    if (snapshotBtn) {
      snapshotBtn.addEventListener('click', () => {
        const checkSnap = createIntakeSnapshot(state, today, null, { todayDate: today, isLate: false });
        if (!checkSnap || checkSnap.eatenItemCount === 0) {
          ui._showSnapshotHint(snapshotBtn, 'Mark items as EATEN first (hold an ingredient row) or add custom foods.', 'warn');
          return;
        }
        // Routine updates to today's snapshot save directly without redundant overwrite confirmation.
        commitSnapshotForDate(today, snapshotBtn, { isLate: false, allowOverwrite: isSnapshotted });
      });
    }

    const lateToggleBtn = document.getElementById('late-snapshot-toggle-btn');
    const latePanel = document.getElementById('late-snapshot-panel');
    const lateDateInput = document.getElementById('late-snapshot-date');
    const lateDupWarn = document.getElementById('late-snapshot-duplicate-warning');
    const lateOverwriteWrap = document.getElementById('late-snapshot-overwrite-wrap');
    const lateOverwriteCheck = document.getElementById('late-snapshot-overwrite-confirm');
    const lateErrEl = document.getElementById('late-snapshot-error');
    const lateSaveBtn = document.getElementById('late-snapshot-save-btn');
    const lateCancelBtn = document.getElementById('late-snapshot-cancel-btn');

    const updateLateDuplicateState = () => {
      const selDate = lateDateInput?.value || '';
      const existing = selDate && state.intakeHistory ? state.intakeHistory[selDate] : null;
      if (lateErrEl) {
        lateErrEl.textContent = '';
        lateErrEl.classList.add('hidden');
      }
      if (existing) {
        const exCal = existing.totals && typeof existing.totals.calories === 'number'
          ? `${Math.round(existing.totals.calories)} kcal`
          : 'recorded intake';
        if (lateDupWarn) {
          lateDupWarn.textContent = `Warning: Snapshot already exists for ${formatDateMMDDYYYY(selDate)} (${exCal}). Confirm below to overwrite.`;
          lateDupWarn.classList.remove('hidden');
        }
        lateOverwriteWrap?.classList.remove('hidden');
      } else {
        lateDupWarn?.classList.add('hidden');
        lateOverwriteWrap?.classList.add('hidden');
        if (lateOverwriteCheck) lateOverwriteCheck.checked = false;
      }
    };

    lateToggleBtn?.addEventListener('click', () => {
      if (!latePanel) return;
      const nowHidden = latePanel.classList.toggle('hidden');
      if (!nowHidden) {
        if (lateDateInput && !lateDateInput.value) {
          lateDateInput.value = yesterday;
        }
        updateLateDuplicateState();
      }
    });

    lateDateInput?.addEventListener('change', updateLateDuplicateState);
    lateCancelBtn?.addEventListener('click', () => {
      latePanel?.classList.add('hidden');
    });

    lateSaveBtn?.addEventListener('click', () => {
      const selDate = lateDateInput?.value?.trim() || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(selDate)) {
        if (lateErrEl) {
          lateErrEl.textContent = 'Select a valid date (MM/DD/YYYY).';
          lateErrEl.classList.remove('hidden');
        }
        return;
      }
      if (selDate >= today) {
        if (lateErrEl) {
          lateErrEl.textContent = 'Late snapshot date must be prior to today. Use Snapshot Today for today.';
          lateErrEl.classList.remove('hidden');
        }
        return;
      }
      const exists = Boolean(state.intakeHistory && state.intakeHistory[selDate]);
      if (exists && !lateOverwriteCheck?.checked) {
        if (lateErrEl) {
          lateErrEl.textContent = 'Check the overwrite confirmation box to replace the existing snapshot for this date.';
          lateErrEl.classList.remove('hidden');
        }
        return;
      }
      commitSnapshotForDate(selDate, lateSaveBtn, { isLate: true, allowOverwrite: exists });
    });
  }

  // Solve optimality status line (backward compatible: hidden if solveInfo is missing)
  const solveStatusLine = document.getElementById('solve-status-line');
  if (solveStatusLine) {
    const text = formatSolveStatusLine(r.solveInfo);
    if (!text) {
      solveStatusLine.classList.add('hidden');
      solveStatusLine.textContent = '';
    } else {
      solveStatusLine.textContent = text;
      solveStatusLine.classList.remove('hidden');
    }
  }

  // Micronutrient missing-data notice (only when optimization is enabled and ingredients lack data)
  const microDataNotice = document.getElementById('micro-data-notice');
  if (microDataNotice) {
    const microNotices = Array.isArray(r.solveInfo?.microNotices) ? r.solveInfo.microNotices : [];
    if (r.solveInfo?.microOptimizationEnabled === true && microNotices.length > 0) {
      microDataNotice.textContent = microNotices.join('; ');
      microDataNotice.classList.remove('hidden');
    } else {
      microDataNotice.classList.add('hidden');
      microDataNotice.textContent = '';
    }
  }

  // Approximate notice
  const notice = document.getElementById('approx-notice');
  if (notice) {
    if (effectiveApproximate) {
      notice.textContent = 'Approximate nutritional solution: Result deviates from target macros due to ingredient bounds or limits.';
      notice.classList.remove('hidden');
    } else {
      notice.classList.add('hidden');
    }
  }

  // Solver Calculation Debug Log
  const debugContainer = document.getElementById('solver-debug-container');
  if (debugContainer) {
    const debugText = ui.generateSolverDebugLog(state);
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
  renderStatsForNerds();
  if (scroll) {
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
