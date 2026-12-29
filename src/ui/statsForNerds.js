// UI: solver telemetry view (data: solver/solverStats.js)
import { state } from '../core/state.js';
import { getStatsForNerdsSnapshot } from '../solver/solverStats.js';
import { QUANTITY_MODES, describeFoodQuantity } from '../core/units.js';
import { formatMathHtml } from '../core/mathRender.js';
import { formatCleanNutrient } from '../core/nutrients.js';
import { esc } from './html.js';

export function renderStatsForNerds({ solving = false } = {}) {
  const bodyEl = document.getElementById('stats-for-nerds-body');
  const statusEl = document.getElementById('sfn-header-status');
  const snapshot = getStatsForNerdsSnapshot(state);
  const activeSolving = solving || snapshot.isSolving;

  const fmtNum = (v, digits = 2) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : null);
  const fmtInt = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v)) : null);
  const fmtMs = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)} ms` : null);
  const fmtPct = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)}%` : null);
  const fmtTol = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toExponential(1) : null);

  const kv = (label, valueText, { cls = '', isHtml = false } = {}) => {
    const unavail = valueText === null || valueText === undefined || valueText === '';
    const disp = unavail ? 'Unavailable' : (isHtml ? String(valueText) : esc(String(valueText)));
    const valClass = `sfn-v${unavail ? ' is-unavailable' : ''}${cls ? ` ${cls}` : ''}`;
    return `<div class="sfn-kv"><span class="sfn-k">${esc(label)}</span><span class="${valClass}">${disp}</span></div>`;
  };

  const listBlock = (label, items, emptyText = 'None') => {
    const safeItems = Array.isArray(items) && items.length > 0 ? items : null;
    const body = safeItems
      ? `<ul class="sfn-list">${safeItems.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`
      : `<div class="sfn-banner-sub">${esc(emptyText)}</div>`;
    return `<div class="sfn-sublist-block"><div class="sfn-sublist-label">${esc(label)}</div>${body}</div>`;
  };

  if (statusEl) {
    statusEl.className = 'sfn-header-status';
    if (activeSolving) {
      statusEl.textContent = 'SOLVING...';
    } else if (!snapshot.hasSolveData) {
      statusEl.textContent = 'IDLE';
    } else if (snapshot.latestFailed) {
      statusEl.textContent = snapshot.latestAttempt?.performance?.finalStatus || 'FAILED';
      statusEl.classList.add('status-err');
    } else {
      const st = snapshot.displaySolve?.performance?.finalStatus || 'READY';
      statusEl.textContent = st;
    }
  }

  if (!bodyEl) return;

  if (!snapshot.hasSolveData && !activeSolving) {
    bodyEl.innerHTML = '<div class="sfn-empty">No optimization run recorded yet. Run OPTIMIZE MEAL PLAN to inspect solver specs, model dimensions, performance counters, and solution diagnostics.</div>';
    return;
  }

  const parts = [];

  if (activeSolving) {
    const started = snapshot.inProgressStartedAt ? ` (started ${snapshot.inProgressStartedAt})` : '';
    parts.push(`
      <div class="sfn-banner">
        <div class="sfn-banner-title">SOLVE IN PROGRESS</div>
        <div class="sfn-banner-sub">Live solver telemetry updating upon completion${esc(started)}.</div>
      </div>
    `);
  }

  if (snapshot.latestFailed && snapshot.latestAttempt) {
    const fail = snapshot.latestAttempt;
    const failStatus = fail.performance?.finalStatus || 'FAILED';
    const failReasons = [
      fail.debug?.terminationReason,
      ...(fail.debug?.errorMessages || []),
      ...(fail.debug?.infeasibilityDiagnostics || [])
    ].filter(Boolean);
    const uniqueReasons = Array.from(new Set(failReasons));
    parts.push(`
      <div class="sfn-banner sfn-banner-error">
        <div class="sfn-banner-title">LATEST ATTEMPT FAILED — ${esc(failStatus)}${fail.timestamp ? ` (${esc(fail.timestamp)})` : ''}</div>
        <div class="sfn-banner-sub">${esc(uniqueReasons.join('; ') || 'Solve failed without additional details.')}</div>
      </div>
    `);
  }

  const shown = snapshot.displaySolve || snapshot.latestAttempt;
  if (!shown) {
    bodyEl.innerHTML = parts.join('');
    return;
  }

  if (snapshot.preservedPreviousSolve) {
    const seqLabel = shown.solveSeq ? `#${shown.solveSeq}` : 'previous session';
    parts.push(`
      <div class="sfn-banner">
        <div class="sfn-banner-title">PRESERVED LAST SUCCESSFUL SOLVE (${esc(seqLabel)})</div>
        <div class="sfn-banner-sub">Showing diagnostics from the last successful solve${shown.timestamp ? ` at ${esc(shown.timestamp)}` : ''}.</div>
      </div>
    `);
  } else if (shown.source === 'persisted_session') {
    parts.push(`
      <div class="sfn-banner">
        <div class="sfn-banner-title">RESTORED SESSION RESULT</div>
        <div class="sfn-banner-sub">Loaded from saved browser session. Live solver tableau and timing metrics will populate on next SOLVE.</div>
      </div>
    `);
  }

  // 1. Solver Specifications
  const sp = shown.specs || {};
  const milp = sp.milpDetails;
  const milpSummary = milp
    ? `B&C: ${milp.branchAndCutActive ? 'ON' : 'OFF'} · MIR Cuts: ${milp.mirCutsEnabled ? 'ON' : 'OFF'} · Cycle Guard: ${milp.cycleDetectionEnabled ? 'ON' : 'OFF'}${milp.relaxIntegrality ? ' · Relaxed' : ''}`
    : null;
  const precText = fmtTol(sp.numericalPrecision)
    ? `${fmtTol(sp.numericalPrecision)} (${sp.precisionSource === 'runtime_tableau' ? 'tableau' : 'default'})`
    : null;
  const gapTolText = typeof sp.optimalityMipGapTolerance === 'number'
    ? `${sp.optimalityMipGapTolerance} (${(sp.optimalityMipGapTolerance * 100).toFixed(4)}%)`
    : null;
  const absGapTolText = typeof sp.optimalityMipAbsGapTolerance === 'number'
    ? `${sp.optimalityMipAbsGapTolerance}`
    : null;
  parts.push(`
    <div class="sfn-group" data-sfn-group="specs">
      <div class="sfn-group-title">Solver Specifications</div>
      <div class="sfn-grid">
        ${kv('Library', sp.libraryName)}
        ${kv('Library Version', sp.libraryVersion)}
        ${kv('Algorithm', sp.algorithm)}
        ${kv('Execution Threads', sp.threadConfig)}
        ${kv('Numerical Precision', precText)}
        ${kv('Feasibility Tolerance', fmtTol(sp.feasibilityTolerance))}
        ${kv('Integrality Tolerance', fmtTol(sp.integralityTolerance))}
        ${kv('MIP Rel Gap Tolerance', gapTolText)}
        ${kv('MIP Abs Gap Tolerance', absGapTolText)}
        ${kv('Timeout Limit', typeof sp.configuredTimeoutMs === 'number' && sp.configuredTimeoutMs > 0 ? `${sp.configuredTimeoutMs} ms` : (sp.configuredTimeoutMs === null ? null : 'None'))}
        ${kv('MILP Cut / B&C Config', milpSummary)}
      </div>
    </div>
  `);

  // 2. Model Dimensions
  const d = shown.dimensions;
  const varMix = d ? `${d.continuousVariables} cont / ${d.integerVariables} int / ${d.binaryVariables} bin` : null;
  const conMix = d ? `${d.equalityConstraints} eq / ${d.inequalityConstraints} ineq` : null;
  const ineqBounds = d ? `${d.minOnlyConstraints} min / ${d.maxOnlyConstraints} max / ${d.rangeConstraints} range` : null;
  const logicalMat = d?.logicalMatrixDimensions
    ? `${d.logicalMatrixDimensions} (${d.logicalDensity !== null ? `${(d.logicalDensity * 100).toFixed(2)}%` : 'Unavailable'})`
    : null;
  const tabMat = d?.tableauMatrixDimensions
    ? `${d.tableauMatrixDimensions}${d.tableauVars !== null ? ` (${d.tableauVars} vars)` : ''}`
    : null;
  const stage1DimSummary = d?.stage1
    ? `${d.stage1.totalConstraints} log / ${d.stage1.expandedConstraints ?? '—'} exp / ${d.stage1.tableauMatrixDimensions ?? '—'} tab / ${d.stage1.logicalNNZ} L-NNZ`
    : null;
  const stage2DimSummary = d?.stage2
    ? `${d.stage2.totalConstraints} log / ${d.stage2.expandedConstraints ?? '—'} exp / ${d.stage2.tableauMatrixDimensions ?? '—'} tab / ${d.stage2.logicalNNZ} L-NNZ`
    : null;
  parts.push(`
    <div class="sfn-group" data-sfn-group="dimensions">
      <div class="sfn-group-title">Model Dimensions</div>
      <div class="sfn-grid">
        ${kv('Total Variables', fmtInt(d?.totalVariables))}
        ${kv('Variables by Type', varMix)}
        ${kv('Logical Constraints', fmtInt(d?.totalConstraints))}
        ${kv('Equality / Inequality', conMix)}
        ${kv('Inequality Bounds', ineqBounds)}
        ${kv('Equality Splits', fmtInt(d?.equalityTransformations))}
        ${kv('Binary Bounds (z <= 1)', fmtInt(d?.binaryUpperBoundConstraints))}
        ${kv('Stage 1 Cap Constraints', fmtInt(d?.stage1CapConstraints))}
        ${kv('Objective Terms', fmtInt(d?.objectiveTerms))}
        ${kv('Logical NNZ', fmtInt(d?.logicalNNZ))}
        ${kv('Logical Matrix (Density)', logicalMat)}
        ${kv('Expanded Constraints', fmtInt(d?.expandedConstraints))}
        ${kv('Tableau Dimensions', tabMat)}
        ${kv('Cut Variables', fmtInt(d?.cutVariables))}
        ${kv('Tableau NNZ', fmtInt(d?.tableauNNZ))}
        ${kv('Tableau Density', d?.tableauDensity !== null && d?.tableauDensity !== undefined ? fmtPct(d.tableauDensity * 100) : null)}
        ${stage1DimSummary ? kv('Stage 1 Dimensions', stage1DimSummary) : ''}
        ${stage2DimSummary ? kv('Stage 2 Dimensions', stage2DimSummary) : ''}
      </div>
    </div>
  `);

  // 3. Optimization Configuration
  const cfg = shown.config || {};
  const nw = cfg.nutritionalWeights || {};
  const pen = cfg.penalties || {};
  const pc = cfg.preferenceCounts || {};
  const ac = cfg.availabilityCounts || {};
  const im = cfg.ingredientModes || {};
  const mc = cfg.mealConstraints || {};
  const weightsStr = `cal=${nw.calories}, pro=${nw.protein}, carb=${nw.carbs}, fat=${nw.fat}, rec=${nw.macroReconciliation}`;
  const penStr = `simp=${pen.simplicity}, qty=${pen.quantity}, bnd=${pen.boundaryExcess}`;
  const prefCountsStr = `pref=${pc.preferred ?? 0}, neu=${pc.neutral ?? 0}, non-pref=${pc.not_preferred ?? 0}`;
  const availStr = `norm=${ac.normal ?? 0}, low=${ac.low ?? 0}, lim=${ac.limited ?? 0}, out=${ac.out ?? 0}`;
  parts.push(`
    <div class="sfn-group" data-sfn-group="config">
      <div class="sfn-group-title">Optimization Configuration</div>
      <div class="sfn-grid">
        ${kv('Objective Sense / Var', `${cfg.objectiveSense || 'Minimize'} (${cfg.objectiveName || 'cost'})`)}
        ${kv('Objective Structure', cfg.objectiveFormulaHtml || formatMathHtml(cfg.objectiveFormula || ''), { isHtml: true })}
        ${kv('Nutritional Weights', weightsStr)}
        ${kv('Preference Weight', fmtNum(cfg.preferenceWeight, 2))}
        ${kv('Tie-Breaker Penalties', penStr)}
        ${kv('Preference Counts', prefCountsStr)}
        ${kv('Ingredient Modes', `${im.discrete ?? 0} discrete / ${im.continuous ?? 0} continuous`)}
        ${kv('Availability States', availStr)}
        ${kv('Meal Ingredient Cap', `[${mc.minIngredients ?? 1}, ${mc.maxIngredients ?? 4}] / meal`)}
        ${kv('Active Priority Tiers', fmtInt(cfg.activePriorityTiers))}
        ${kv('Error Threshold', cfg.currentErrorThreshold !== undefined ? `${cfg.currentErrorThreshold}%` : null)}
        ${kv('Micronutrient Opt', cfg.micronutrientOptimization ? `${cfg.micronutrientOptimization.enabled ? 'ON' : 'OFF'} (w=${cfg.micronutrientOptimization.weight})` : null)}
        ${kv('Locks & Custom Foods', `actuals=${cfg.lockedActualsCount ?? 0}, eaten=${cfg.lockedEatenCount ?? 0}, custom=${cfg.customFoodsCount ?? 0}`)}
      </div>
    </div>
  `);

  // 4. Solver Performance
  const p = shown.performance || {};
  const statusCls = p.finalStatus && (p.finalStatus.includes('FAIL') || p.finalStatus.includes('INFEASIBLE') || p.finalStatus.includes('ERROR') || p.finalStatus.includes('UNBOUNDED') || p.finalStatus.includes('INCOMPLETE') || p.finalStatus.includes('CYCLE')) ? 'is-err' : '';
  const bestBoundText = fmtNum(p.bestBound, 6)
    ? `${fmtNum(p.bestBound, 6)}${p.bestBoundNote ? ` (${p.bestBoundNote})` : ''}`
    : null;
  const rootRelGapText = typeof p.rootRelativeGap === 'number' && Number.isFinite(p.rootRelativeGap)
    ? `${p.rootRelativeGap.toFixed(4)}%`
    : null;
  const finalRelGapText = typeof p.relativeGap === 'number' && Number.isFinite(p.relativeGap)
    ? `${p.relativeGap.toFixed(4)}%`
    : null;
  const finalRelGapSymText = typeof p.relativeGapSym === 'number' && Number.isFinite(p.relativeGapSym)
    ? `${p.relativeGapSym.toFixed(4)}%`
    : null;
  const fmtStageSummary = (snap) => {
    if (!snap || typeof snap !== 'object') return null;
    const status = snap.certification || snap.solverStatus || 'UNKNOWN';
    const obj = fmtNum(snap.objective, 6) ?? '—';
    const bound = fmtNum(snap.bestBound, 6) ?? '—';
    const gap = typeof snap.relativeGap === 'number' && Number.isFinite(snap.relativeGap)
      ? `${snap.relativeGap.toFixed(4)}%`
      : '—';
    const open = snap.remainingOpenNodes ?? '—';
    return `${status} · obj=${obj} · bound=${bound} · gap=${gap} · open=${open}`;
  };
  const s1Summary = p.twoStage?.stage1 ? fmtStageSummary(p.twoStage.stage1) : null;
  const s2Summary = p.twoStage?.stage2 && !p.twoStage.stage2.skipped
    ? fmtStageSummary(p.twoStage.stage2)
    : null;
  const limitingStageText = p.twoStage?.enabled
    ? (p.limitingStage ?? p.twoStage.limitingStage ?? null)
    : null;
  const largerGapStageText = p.twoStage?.enabled
    ? (p.largerGapStage ?? p.twoStage.largerGapStage ?? 'Unavailable')
    : null;
  parts.push(`
    <div class="sfn-group" data-sfn-group="performance">
      <div class="sfn-group-title">Solver Performance</div>
      <div class="sfn-grid">
        ${kv('Final Status', p.finalStatus, { cls: statusCls })}
        ${kv('Certification', p.certification)}
        ${limitingStageText ? kv('Certification Limiting Stage', limitingStageText) : ''}
        ${largerGapStageText ? kv('Larger Relative Gap Stage', largerGapStageText) : ''}
        ${kv('Solver Exit Reason', p.solverTerminationReason)}
        ${kv('Gap Trigger', p.gapTrigger)}
        ${kv('Search Strategy', p.searchStrategy)}
        ${kv('Integrality Satisfied', p.isIntegral === null || p.isIntegral === undefined ? null : (p.isIntegral ? 'Yes' : 'No'))}
        ${kv('Model Build Time', fmtMs(p.modelBuildMs))}
        ${kv('Presolve Time', fmtMs(p.presolveMs))}
        ${kv('Optimization Time', fmtMs(p.optimizationMs))}
        ${kv('Time to First Incumbent', fmtMs(p.firstIncumbentMs))}
        ${kv('Extraction Time', fmtMs(p.extractionMs))}
        ${kv('Total Solve Time', fmtMs(p.totalSolveMs))}
        ${kv('Simplex LP Solves', fmtInt(p.simplexLPSolves))}
        ${kv('Simplex Pivots', fmtInt(p.simplexPivots))}
        ${kv('B&B Nodes Explored', fmtInt(p.branchAndBoundNodes))}
        ${kv('First Incumbent Node', fmtInt(p.firstIncumbentNode))}
        ${kv('Remaining Open Nodes', fmtInt(p.remainingOpenNodes))}
        ${kv('Cuts Generated', fmtInt(p.cutsGenerated))}
        ${kv('Cuts Accepted', fmtInt(p.cutsAccepted))}
        ${kv('Cut Constraints Applied', fmtInt(p.cutConstraintsApplied))}
        ${kv('Feasible Integer Solutions', fmtInt(p.feasibleIntegerSolutionsFound))}
        ${kv('Incumbent Improvements', fmtInt(p.incumbentImprovements))}
        ${kv('Incumbent Solutions', fmtInt(p.incumbentSolutions))}
        ${kv(p.twoStage?.enabled ? 'Best Objective Value (Stage 1 Nutrition)' : 'Best Objective Value', fmtNum(p.bestObjective, 6))}
        ${kv('Root LP Relaxation Bound', fmtNum(p.rootLpBound, 6))}
        ${kv('Root LP Relaxation Gap', rootRelGapText)}
        ${kv('Final Dual Bound', bestBoundText)}
        ${kv('Final Absolute Gap', typeof p.absoluteGap === 'number' && Number.isFinite(p.absoluteGap) ? p.absoluteGap.toExponential(3) : null)}
        ${kv('Symmetric Relative Gap', finalRelGapSymText)}
        ${kv(p.twoStage?.enabled ? 'Final MIP Optimality Gap (Stage 1 Nutrition)' : 'Final MIP Optimality Gap', finalRelGapText)}
        ${kv('Rel Gap Denominator', fmtNum(p.relGapDenom, 6))}
        ${s1Summary ? kv('Stage 1 (Nutrition)', s1Summary) : ''}
        ${s2Summary ? kv('Stage 2 (Preference / Tie-Breaker)', s2Summary) : ''}
      </div>
    </div>
  `);

  // 5. Nutritional Solution Diagnostics
  const sol = shown.solution;
  if (sol) {
    const t = sol.totals || {};
    const devs = sol.deviations || {};
    const fmtMacroDev = (k, unit) => {
      const dv = devs[k];
      if (!dv || dv.value === null || dv.value === undefined) return null;
      const sign = dv.percentage >= 0 ? '+' : '';
      return `${dv.value.toFixed(1)} / ${dv.target ?? '?'} ${unit} (${sign}${dv.percentage.toFixed(2)}%)`;
    };
    const fmtAddNut = (k, unit, digits = 1) => {
      const entry = t[k];
      if (!entry || entry.value === null || entry.value === undefined) return entry?.unknown ? 'Unknown' : null;
      return `${formatCleanNutrient(entry.value, digits)} ${unit}${entry.unknown ? ' (partial)' : ''}`;
    };
    const maxDevText = sol.maxIndividualDeviation?.macro
      ? `${sol.maxIndividualDeviation.macro}: ${sol.maxIndividualDeviation.pct >= 0 ? '+' : ''}${sol.maxIndividualDeviation.pct.toFixed(2)}%`
      : null;
    const prefContribText = sol.preferenceEnabled
      ? (sol.preferenceContribution !== null ? fmtNum(sol.preferenceContribution, 6) : null)
      : 'Disabled (weight = 0)';
    const ingQtyLines = (sol.selectedIngredients || []).map(item => {
      const desc = describeFoodQuantity(item, { knownIngredients: state.ingredients });
      return desc.mode === QUANTITY_MODES.DISCRETE
        ? `${item.name}: ${desc.text} (discrete)`
        : `${item.name}: ${desc.text} (${item.servings.toFixed(2)} serv, continuous)`;
    });

    parts.push(`
      <div class="sfn-group" data-sfn-group="solution">
        <div class="sfn-group-title">Nutritional Solution Diagnostics</div>
        <div class="sfn-grid">
          ${kv('Calories', fmtMacroDev('calories', 'kcal'))}
          ${kv('Protein', fmtMacroDev('protein', 'g'))}
          ${kv('Carbs', fmtMacroDev('carbs', 'g'))}
          ${kv('Fat', fmtMacroDev('fat', 'g'))}
          ${kv('Fiber', fmtAddNut('fiber', 'g', 1))}
          ${kv('Sodium', fmtAddNut('sodium', 'mg', 0))}
          ${kv('Potassium', fmtAddNut('potassium', 'mg', 0))}
          ${kv('Total Weighted Error', sol.totalError !== null ? `${sol.totalError.toFixed(2)}%` : null)}
          ${kv('Max Macro Deviation', maxDevText)}
          ${kv('Selected / Excluded', `${sol.selectedCount} selected / ${sol.excludedCount} excluded (${sol.outCount} out, ${sol.unusedAvailableCount} unused)`)}
          ${kv('Preference Contribution', prefContribText)}
        </div>
        ${listBlock('Solved Ingredient Quantities (Daily Aggregated)', ingQtyLines, 'No ingredients selected.')}
        ${listBlock('Binding / Nearly-Binding Constraints', sol.bindingConstraints, 'None within 1e-3 boundary tolerance.')}
        ${listBlock('Active Caps & Limits', sol.activeConstraints, 'No special availability or meal count caps active.')}
      </div>
    `);
  } else {
    parts.push(`
      <div class="sfn-group" data-sfn-group="solution">
        <div class="sfn-group-title">Nutritional Solution Diagnostics</div>
        <div class="sfn-banner-sub">Unavailable — no feasible nutritional solution for this solve.</div>
      </div>
    `);
  }

  // 6. Expandable Debug Outputs
  const dbg = shown.debug || {};
  const debugTextLines = [
    `Termination Reason: ${dbg.terminationReason || 'Unavailable'}`,
    `Model Construction: ${dbg.modelConstructionLog || 'Unavailable'}`,
    `Presolve: ${dbg.presolveOutput || 'Unavailable'}`,
    ...(dbg.initializationMessages?.length ? ['--- Init / Solver Messages ---', ...dbg.initializationMessages] : []),
    ...(dbg.optimizationLog?.length ? ['--- Optimization Log ---', ...dbg.optimizationLog] : []),
    ...(dbg.numericalWarnings?.length ? ['--- Numerical Warnings ---', ...dbg.numericalWarnings] : []),
    ...(dbg.constraintViolations?.length ? ['--- Constraint Residuals (>1e-5) ---', ...dbg.constraintViolations] : ['Constraint Residuals (>1e-5): None']),
    ...(dbg.infeasibilityDiagnostics?.length ? ['--- Infeasibility Diagnostics ---', ...dbg.infeasibilityDiagnostics] : []),
    ...(dbg.errorMessages?.length ? ['--- Errors ---', ...dbg.errorMessages] : [])
  ];
  if (snapshot.latestFailed && snapshot.preservedPreviousSolve && snapshot.latestAttempt?.debug) {
    const ld = snapshot.latestAttempt.debug;
    debugTextLines.push(
      '',
      '=== Latest Failed Attempt Debug ===',
      `Termination Reason: ${ld.terminationReason || 'Unavailable'}`,
      `Model Construction: ${ld.modelConstructionLog || 'Unavailable'}`,
      ...(ld.optimizationLog || []),
      ...(ld.infeasibilityDiagnostics || []),
      ...(ld.errorMessages || [])
    );
  }

  parts.push(`
    <details class="sfn-debug-details" id="sfn-debug-details">
      <summary class="sfn-debug-summary">Debug Outputs &amp; Diagnostics</summary>
      <div class="sfn-debug-content">
        <pre class="sfn-debug-pre">${esc(debugTextLines.join('\n'))}</pre>
      </div>
    </details>
  `);

  bodyEl.innerHTML = parts.join('');
}
