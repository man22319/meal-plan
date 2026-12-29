// ══════════════════════════════════════════
// BOOT — Application Entry Point
// ══════════════════════════════════════════

import { state, generateId } from './core/state.js';
import { hasAnyConsumptionState } from './core/consumptionLock.js';
import { Optimization } from './solver/solver.js';
import { unmarkAllIngredientsEaten } from './core/consumptionActions.js';
import { resetSolverTelemetry } from './solver/solverStats.js';
import { formatDailySummary, formatWeightTrendAndHistorySummary, formatNutritionalTrendSummary } from './core/reportFormatters.js';
import { Persistence } from './io/persistence.js';
import { StateStorage } from './io/saveState.js';
import { ImportExport } from './io/importExport.js';
import { UI } from './ui/render.js';
import { recordWeightEntry } from './core/history.js';
import { getLocalDateString } from './core/stats.js';

function setupEventListeners() {
  // Copy daily summary
  const copyBtn = document.getElementById('copy-summary-btn');
  copyBtn?.addEventListener('click', async () => {
    if (!state.result) return;
    const summary = formatDailySummary(state.result, state.targets, state.customFoods, state.targetModes);

    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      UI.showErrors(['Clipboard unavailable. Please allow clipboard permissions.']);
      return;
    }

    try {
      await navigator.clipboard.writeText(summary);
      const originalText = copyBtn.textContent;
      copyBtn.textContent = 'COPIED';
      setTimeout(() => {
        copyBtn.textContent = originalText;
      }, 1500);
    } catch {
      UI.showErrors(['Clipboard write failed. Please check clipboard permissions.']);
    }
  });

  // Copy weight trend & longitudinal history summary
  const copyWeightBtn = document.getElementById('copy-weight-trend-btn') || document.getElementById('copy-weight-summary-btn');
  copyWeightBtn?.addEventListener('click', async () => {
    const summary = formatWeightTrendAndHistorySummary({
      weightHistory: state.weightHistory,
      intakeHistory: state.intakeHistory,
      referenceDate: getLocalDateString(),
      windowDays: 14
    });

    const markCopied = () => {
      const originalText = copyWeightBtn.textContent;
      copyWeightBtn.textContent = 'Copied';
      setTimeout(() => {
        copyWeightBtn.textContent = originalText;
      }, 1500);
    };

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(summary);
        markCopied();
      } else {
        throw new Error('Clipboard API unavailable');
      }
    } catch {
      // Fallback attempt with textarea
      try {
        const textArea = document.createElement('textarea');
        textArea.value = summary;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        const successful = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (successful) {
          markCopied();
          return;
        }
      } catch {
        // Fallback failed
      }
      UI.showErrors(['Clipboard write failed. Please check clipboard permissions.']);
    }
  });

  // Copy nutritional trend summary
  const copyNutrBtn = document.getElementById('copy-nutrition-trend-btn') ||
    document.getElementById('copy-nutritional-trend-btn') ||
    document.getElementById('copy-nutritional-trend-summary-btn') ||
    document.getElementById('copy-nutrition-summary-btn');
  copyNutrBtn?.addEventListener('click', async () => {
    const activeDays = (UI.getActiveNutritionWindowDays && typeof UI.getActiveNutritionWindowDays === 'function')
      ? UI.getActiveNutritionWindowDays()
      : 7;

    const summary = formatNutritionalTrendSummary({
      intakeHistory: state.intakeHistory,
      targets: state.targets,
      windowDays: activeDays,
      referenceDate: getLocalDateString()
    });

    const markCopied = () => {
      const originalText = copyNutrBtn.textContent;
      copyNutrBtn.textContent = 'Copied';
      setTimeout(() => {
        copyNutrBtn.textContent = originalText;
      }, 1500);
    };

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(summary);
        markCopied();
      } else {
        throw new Error('Clipboard API unavailable');
      }
    } catch {
      // Fallback attempt with textarea
      try {
        const textArea = document.createElement('textarea');
        textArea.value = summary;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        const successful = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (successful) {
          markCopied();
          return;
        }
      } catch {
        // Fallback failed
      }
      UI.showErrors(['Clipboard write failed. Please check clipboard permissions.']);
    }
  });

  // Uneaten all — nuclear reset of ALL consumption state
  document.getElementById('uneaten-all-btn')?.addEventListener('click', () => {
    if (!hasAnyConsumptionState(state)) return;

    if (window.confirm('Reset all consumption? This clears all EATEN markers and consumption amounts.')) {
      unmarkAllIngredientsEaten();
      StateStorage.save();
      UI.renderResults({ scroll: false });
    }
  });

  // Solve
  document.getElementById('solve-btn')?.addEventListener('click', () => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    UI.renderStatsForNerds({ solving: true });
    const outcome = Optimization.solve({ preserveActuals: false });
    if (outcome.errors && outcome.errors.length > 0) {
      UI.showErrors(outcome.errors);
      // If the solver failed but a previous result still exists (e.g. structural
      // infeasibility with eaten items locked), keep showing the old results so
      // the user can still see and unmark eaten ingredients. Only hide the results
      // section when there is truly nothing to display.
      if (state.result) {
        UI.renderResults({ scroll: false });
      } else {
        UI.hideResults();
      }
    } else {
      UI.clearErrors();
      UI.renderResults();
    }
    UI.renderStatsForNerds();
    StateStorage.save();
  });

  // Live Search Ingredients
  const searchInput = document.getElementById('ingredient-search-input');
  const searchClearBtn = document.getElementById('ingredient-search-clear');

  searchInput?.addEventListener('input', () => {
    UI.filterIngredients({ persist: true });
  });

  searchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (searchInput.value) {
        searchInput.value = '';
        UI.filterIngredients({ persist: true });
      }
      searchInput.blur();
    }
  });

  searchClearBtn?.addEventListener('click', () => {
    if (searchInput) {
      searchInput.value = '';
      UI.filterIngredients({ persist: true });
      searchInput.focus();
    }
  });

  // Close sort & filter panel with Escape when focused inside it
  const sortPanel = document.getElementById('ingredient-sort-panel');
  sortPanel?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      UI._toggleSortPanel(true);
      document.getElementById('ingredient-sort-toggle-btn')?.focus();
    }
  });

  // Add ingredient triggers (top and bottom buttons share UI.addIngredient)
  UI.initIngredientAddTriggers();

  // Import
  const fileInput = document.getElementById('import-file-input');
  document.getElementById('import-btn')?.addEventListener('click', () => {
    if (fileInput) {
      fileInput.value = '';
      fileInput.click();
    }
  });

  fileInput?.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      ImportExport.importJSON(
        fileInput.files[0],
        (report) => {
          UI.syncSearchInputFromState();
          UI.resetTagPickerState();
          UI.resetIngredientRecencyTracker();
          UI.renderTargets();
          UI.renderIngredients();
          UI.renderWeights();
          UI.renderCustomFoods();
          UI.renderMaxConsumptionSection({ resetThreshold: true });
          UI.renderWeightTab();
          resetSolverTelemetry();
          UI.hideResults();
          if (report?.warnings?.length > 0) {
            UI.showErrors(report.warnings);
          } else {
            UI.clearErrors();
          }
        },
        (errors) => {
          UI.showErrors(errors);
        }
      );
    }
  });

  // Export
  document.getElementById('export-btn')?.addEventListener('click', () => {
    ImportExport.exportJSON();
  });

  // Reset Data
  document.getElementById('clear-data-btn')?.addEventListener('click', () => {
    if (searchInput) searchInput.value = '';
    Persistence.resetToDefaults();
    UI.resetTagPickerState();
    UI.resetIngredientSort({ render: false });
    UI.resetIngredientRecencyTracker();
    UI.renderTargets();
    UI.renderIngredients();
    UI.renderWeights();
    UI.renderCustomFoods();
    UI.renderMaxConsumptionSection({ resetThreshold: true });
    UI.renderWeightTab();
    resetSolverTelemetry();
    UI.hideResults();
    UI.clearErrors();
  });

  // Tab Navigation
  const tabNav = document.querySelector('.tab-nav');
  const tabIndicator = tabNav?.querySelector('.tab-nav-indicator');
  const solverTabBtn = document.getElementById('tab-btn-solver');
  const ingredientsTabBtn = document.getElementById('tab-btn-ingredients');
  const weightTabBtn = document.getElementById('tab-btn-weight');
  const recommendTabBtn = document.getElementById('tab-btn-recommend');
  const solverPanel = document.getElementById('tab-solver');
  const ingredientsPanel = document.getElementById('tab-ingredients');
  const weightPanel = document.getElementById('tab-weight');
  const recommendPanel = document.getElementById('tab-recommend');
  const scrollByTab = { solver: 0, ingredients: 0, weight: 0, recommend: 0 };
  let activeTab = 'solver';

  function updateTabIndicator(immediate = false) {
    if (!tabNav || !tabIndicator) return;
    if (getComputedStyle(tabIndicator).display === 'none') {
      tabNav.classList.remove('has-indicator');
      return;
    }
    const activeBtn = tabNav.querySelector('.tab-btn.active');
    if (!activeBtn) return;
    const navRect = tabNav.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    if (navRect.width === 0 || btnRect.width === 0) return;
    const x = btnRect.left - navRect.left - tabNav.clientLeft;
    if (immediate) {
      tabIndicator.style.transition = 'none';
    }
    tabIndicator.style.width = `${btnRect.width}px`;
    tabIndicator.style.transform = `translate3d(${x}px, 0, 0)`;
    tabNav.classList.add('has-indicator');
    if (immediate) {
      // Flush style before re-enabling transitions so initial placement never slides in.
      void tabIndicator.offsetWidth;
      tabIndicator.style.transition = '';
    }
  }

  let uiVersion = 0;
  const drawn = {};
  for (const type of ['input', 'change', 'click', 'keyup', 'pointerup']) {
    document.addEventListener(type, (e) => {
      if (!e.target.closest?.('[role="tablist"]')) uiVersion++;
    }, true);
  }
  document.addEventListener('click', (e) => e.target.closest?.('button')?.classList.add('icon-go'), true);
  document.addEventListener('animationend', (e) => e.target.classList?.remove('icon-go'));

  function switchTab(target) {
    if (target === activeTab) return;
    scrollByTab[activeTab] = window.scrollY || 0;
    activeTab = target;

    const isSolver = target === 'solver';
    const isIngredients = target === 'ingredients';
    const isWeight = target === 'weight';
    const isRecommend = target === 'recommend';

    solverTabBtn?.classList.toggle('active', isSolver);
    solverTabBtn?.setAttribute('aria-selected', isSolver ? 'true' : 'false');
    ingredientsTabBtn?.classList.toggle('active', isIngredients);
    ingredientsTabBtn?.setAttribute('aria-selected', isIngredients ? 'true' : 'false');
    weightTabBtn?.classList.toggle('active', isWeight);
    weightTabBtn?.setAttribute('aria-selected', isWeight ? 'true' : 'false');
    recommendTabBtn?.classList.toggle('active', isRecommend);
    recommendTabBtn?.setAttribute('aria-selected', isRecommend ? 'true' : 'false');

    solverPanel?.classList.toggle('hidden', !isSolver);
    solverPanel?.classList.toggle('active', isSolver);
    ingredientsPanel?.classList.toggle('hidden', !isIngredients);
    ingredientsPanel?.classList.toggle('active', isIngredients);
    weightPanel?.classList.toggle('hidden', !isWeight);
    weightPanel?.classList.toggle('active', isWeight);
    recommendPanel?.classList.toggle('hidden', !isRecommend);
    recommendPanel?.classList.toggle('active', isRecommend);

    updateTabIndicator();

    // Re-render only if something may have changed since this tab was last drawn.
    const key = `${uiVersion}|${new Date().toDateString()}`;
    const last = drawn[target];
    const stale = !last || last.key !== key || last.result !== state.result;
    if (stale) drawn[target] = { key, result: state.result };

    if (!stale) {
      // Existing DOM is current: keep it, including open sections and inputs.
    } else if (isSolver) {
      UI.updateMeasuredFoodPreview();
      UI.updateMaxConsumptionPreview();
      if (state.result) {
        UI.renderResults({ scroll: false });
      }
    } else if (isWeight) {
      UI.renderWeightTab();
    } else if (isRecommend) {
      UI.renderRecommendationsTab();
    }

    const restoreY = scrollByTab[target] || 0;
    UI._closeTagInspector();
    if (typeof window.scrollTo === 'function') {
      window.scrollTo({ top: restoreY, behavior: 'instant' });
    }
  }

  solverTabBtn?.addEventListener('click', () => switchTab('solver'));
  ingredientsTabBtn?.addEventListener('click', () => switchTab('ingredients'));
  weightTabBtn?.addEventListener('click', () => switchTab('weight'));
  recommendTabBtn?.addEventListener('click', () => switchTab('recommend'));
  updateTabIndicator(true);
  window.addEventListener('resize', () => updateTabIndicator(true));
  window.addEventListener('orientationchange', () => requestAnimationFrame(() => updateTabIndicator(true)));
  document.fonts?.ready?.then(() => updateTabIndicator(true));

  // Recommendation analysis trigger
  document.getElementById('analyze-recommend-btn')?.addEventListener('click', () => {
    UI.runRecommendationAnalysis();
  });


  // Record Weight Action
  const handleRecordWeight = () => {
    const input = document.getElementById('daily-weight-input');
    if (!input) return;
    const val = parseFloat(input.value);
    if (isNaN(val) || val <= 0) {
      input.focus();
      return;
    }
    const today = getLocalDateString();
    const res = recordWeightEntry(state.weightHistory, val, today);
    if (!res.error) {
      state.weightHistory = res.weightHistory;
      StateStorage.save();
      UI.renderWeightTab();
    }
  };

  document.getElementById('record-weight-btn')?.addEventListener('click', handleRecordWeight);
  document.getElementById('daily-weight-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleRecordWeight();
    }
  });

  // Target Weight Goal Actions
  const handleSaveTargetWeight = () => {
    const input = document.getElementById('target-weight-input');
    const errEl = document.getElementById('weight-goal-error');
    if (!input) return;
    const raw = input.value.trim();
    if (raw === '') {
      state.targetWeight = null;
      if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
      }
      StateStorage.save();
      UI.renderWeightTab();
      return;
    }
    const val = Number(raw);
    if (!Number.isFinite(val) || val <= 0) {
      if (errEl) {
        errEl.textContent = 'Target weight must be a positive number.';
        errEl.classList.remove('hidden');
      }
      input.focus();
      return;
    }
    state.targetWeight = Math.round(val * 10) / 10;
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    StateStorage.save();
    UI.renderWeightTab();
  };

  document.getElementById('save-target-weight-btn')?.addEventListener('click', handleSaveTargetWeight);
  document.getElementById('target-weight-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSaveTargetWeight();
    }
  });
  document.getElementById('clear-target-weight-btn')?.addEventListener('click', () => {
    const errEl = document.getElementById('weight-goal-error');
    state.targetWeight = null;
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    StateStorage.save();
    UI.renderWeightTab();
  });

}

function syncStickyOffsets() {
  const header = document.querySelector('header');
  const tabNav = document.querySelector('.tab-nav');
  const rootStyle = document.documentElement.style;
  if (header) {
    const nextH = `${Math.floor(header.getBoundingClientRect().height)}px`;
    if (rootStyle.getPropertyValue('--header-h') !== nextH) {
      rootStyle.setProperty('--header-h', nextH);
    }
  }
  if (tabNav) {
    const nextNavH = `${Math.ceil(tabNav.getBoundingClientRect().height)}px`;
    if (rootStyle.getPropertyValue('--tab-nav-h') !== nextNavH) {
      rootStyle.setProperty('--tab-nav-h', nextNavH);
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  StateStorage.onSaveError = () => UI.showErrors([
    'Your latest change was not saved (browser storage is full or blocked). Export your data before closing this page.'
  ]);
  Persistence.load();
  UI.resetIngredientRecencyTracker();
  UI.syncSearchInputFromState();
  UI.renderTargets();
  UI.renderIngredients();
  UI.renderWeights();
  UI.renderCustomFoods();
  UI.renderMaxConsumptionSection();
  UI.renderWeightTab();
  if (state.result) {
    UI.renderResults();
  }
  UI.renderStatsForNerds();
  setupEventListeners();
  UI.initCollapsibleSections();
  syncStickyOffsets();
  window.addEventListener('resize', syncStickyOffsets);
  window.addEventListener('orientationchange', () => requestAnimationFrame(syncStickyOffsets));
  document.fonts?.ready?.then(syncStickyOffsets);
  if (typeof window.ResizeObserver === 'function') {
    const header = document.querySelector('header');
    const tabNav = document.querySelector('.tab-nav');
    const ro = new window.ResizeObserver(syncStickyOffsets);
    if (header) ro.observe(header);
    if (tabNav) ro.observe(tabNav);
  }
});
