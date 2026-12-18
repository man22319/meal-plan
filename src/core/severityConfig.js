// ══════════════════════════════════════════
// SEVERITY CONFIG — Centralized Thresholds & Validation
// ══════════════════════════════════════════
// Pure module. No DOM, clock, or I/O dependencies.
// Code-level configuration (only adaptive.enabled is persisted in settings UI).
//
// IMPORTANT: Adaptive tolerance parameters below are UNVALIDATED defaults.
// They have not yet been calibrated against real longitudinal intake data.

import { ALL_NUTRIENTS } from './nutrients.js';

const NUTRIENT_KEY_ALIASES = Object.freeze({
  carbohydrates: 'carbs'
});

export function normalizeNutrientKey(nutrient) {
  if (typeof nutrient !== 'string') return '';
  const k = nutrient.trim().toLowerCase();
  return NUTRIENT_KEY_ALIASES[k] || k;
}

export const DEFAULT_SEVERITY_THRESHOLDS = Object.freeze({
  minor_above: 3,
  moderate_above: 7,
  severe_above: 15
});

// UNVALIDATED defaults for asymmetric adaptive tolerance (enabled = false by default).
export const DEFAULT_ADAPTIVE_CONFIG = Object.freeze({
  enabled: false,
  min_tolerance_factor: 0.5, // 0 < x <= 1; floor on 3/7/15 gives 1.5 / 3.5 / 7.5
  tighten_rate: 0.25,        // 0 < x <= 1
  restoration_rate: 0.05,    // 0 < x <= 1
  restoration_streak_days: 3, // integer >= 1
  lookback_days: 56,         // integer >= 1
  max_gap_days: 14,          // integer >= 1
  accumulate_shortfall: false // boolean; false avoids partial-day snapshot shortfalls
});

export const DEFAULT_SEVERITY_CONFIG = Object.freeze({
  minor_above: DEFAULT_SEVERITY_THRESHOLDS.minor_above,
  moderate_above: DEFAULT_SEVERITY_THRESHOLDS.moderate_above,
  severe_above: DEFAULT_SEVERITY_THRESHOLDS.severe_above,
  weekly_sensitivity: 1.0,
  min_days_for_weekly: 3,
  adaptive: DEFAULT_ADAPTIVE_CONFIG,
  nutrients: Object.freeze(ALL_NUTRIENTS.slice()),
  nutrientOverrides: Object.freeze({})
});

/**
 * Validates that severity thresholds are positive finite numbers and strictly increasing:
 *   0 < minor_above < moderate_above < severe_above
 *
 * @param {object} thresholds
 * @param {string} [label='thresholds']
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateSeverityThresholds(thresholds, label = 'thresholds') {
  const errors = [];
  if (!thresholds || typeof thresholds !== 'object') {
    return { valid: false, errors: [`${label} must be an object.`] };
  }

  const { minor_above: minor, moderate_above: moderate, severe_above: severe } = thresholds;

  if (typeof minor !== 'number' || !Number.isFinite(minor) || minor <= 0) {
    errors.push(`${label}.minor_above must be a positive finite number.`);
  }
  if (typeof moderate !== 'number' || !Number.isFinite(moderate) || moderate <= 0) {
    errors.push(`${label}.moderate_above must be a positive finite number.`);
  }
  if (typeof severe !== 'number' || !Number.isFinite(severe) || severe <= 0) {
    errors.push(`${label}.severe_above must be a positive finite number.`);
  }

  if (errors.length === 0) {
    if (!(minor < moderate && moderate < severe)) {
      errors.push(`${label} must be strictly increasing (minor_above < moderate_above < severe_above).`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validates adaptive tolerance parameters.
 *
 * @param {object} adaptive
 * @param {string} [label='adaptive']
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateAdaptiveConfig(adaptive, label = 'adaptive') {
  const errors = [];
  if (!adaptive || typeof adaptive !== 'object') {
    return { valid: false, errors: [`${label} must be an object.`] };
  }

  if (typeof adaptive.enabled !== 'boolean') {
    errors.push(`${label}.enabled must be a boolean.`);
  }
  if (typeof adaptive.min_tolerance_factor !== 'number' || !Number.isFinite(adaptive.min_tolerance_factor) || adaptive.min_tolerance_factor <= 0 || adaptive.min_tolerance_factor > 1) {
    errors.push(`${label}.min_tolerance_factor must be in (0, 1].`);
  }
  if (typeof adaptive.tighten_rate !== 'number' || !Number.isFinite(adaptive.tighten_rate) || adaptive.tighten_rate <= 0 || adaptive.tighten_rate > 1) {
    errors.push(`${label}.tighten_rate must be in (0, 1].`);
  }
  if (typeof adaptive.restoration_rate !== 'number' || !Number.isFinite(adaptive.restoration_rate) || adaptive.restoration_rate <= 0 || adaptive.restoration_rate > 1) {
    errors.push(`${label}.restoration_rate must be in (0, 1].`);
  }
  if (typeof adaptive.restoration_streak_days !== 'number' || !Number.isInteger(adaptive.restoration_streak_days) || adaptive.restoration_streak_days < 1) {
    errors.push(`${label}.restoration_streak_days must be an integer >= 1.`);
  }
  if (typeof adaptive.lookback_days !== 'number' || !Number.isInteger(adaptive.lookback_days) || adaptive.lookback_days < 1) {
    errors.push(`${label}.lookback_days must be an integer >= 1.`);
  }
  if (typeof adaptive.max_gap_days !== 'number' || !Number.isInteger(adaptive.max_gap_days) || adaptive.max_gap_days < 1) {
    errors.push(`${label}.max_gap_days must be an integer >= 1.`);
  }
  if (typeof adaptive.accumulate_shortfall !== 'boolean') {
    errors.push(`${label}.accumulate_shortfall must be a boolean.`);
  }

  return { valid: errors.length === 0, errors };
}

function mergeAdaptiveConfig(base, patch) {
  const b = { ...DEFAULT_ADAPTIVE_CONFIG, ...(base && typeof base === 'object' ? base : {}) };
  if (!patch || typeof patch !== 'object') return b;
  const nested = patch.adaptive && typeof patch.adaptive === 'object' ? patch.adaptive : {};
  return {
    enabled: nested.enabled !== undefined ? nested.enabled : (patch.enabled !== undefined ? patch.enabled : b.enabled),
    min_tolerance_factor: nested.min_tolerance_factor !== undefined ? nested.min_tolerance_factor : (patch.min_tolerance_factor !== undefined ? patch.min_tolerance_factor : b.min_tolerance_factor),
    tighten_rate: nested.tighten_rate !== undefined ? nested.tighten_rate : (patch.tighten_rate !== undefined ? patch.tighten_rate : b.tighten_rate),
    restoration_rate: nested.restoration_rate !== undefined ? nested.restoration_rate : (patch.restoration_rate !== undefined ? patch.restoration_rate : b.restoration_rate),
    restoration_streak_days: nested.restoration_streak_days !== undefined ? nested.restoration_streak_days : (patch.restoration_streak_days !== undefined ? patch.restoration_streak_days : b.restoration_streak_days),
    lookback_days: nested.lookback_days !== undefined ? nested.lookback_days : (patch.lookback_days !== undefined ? patch.lookback_days : b.lookback_days),
    max_gap_days: nested.max_gap_days !== undefined ? nested.max_gap_days : (patch.max_gap_days !== undefined ? patch.max_gap_days : b.max_gap_days),
    accumulate_shortfall: nested.accumulate_shortfall !== undefined ? nested.accumulate_shortfall : (patch.accumulate_shortfall !== undefined ? patch.accumulate_shortfall : b.accumulate_shortfall)
  };
}

/**
 * Validates a full severity configuration object including optional per-nutrient overrides
 * and adaptive tolerance parameters.
 *
 * @param {object} [config=DEFAULT_SEVERITY_CONFIG]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateSeverityConfig(config = DEFAULT_SEVERITY_CONFIG) {
  const errors = [];
  if (!config || typeof config !== 'object') {
    return { valid: false, errors: ['Severity config must be an object.'] };
  }

  const baseCheck = validateSeverityThresholds(config, 'config');
  errors.push(...baseCheck.errors);

  if (typeof config.weekly_sensitivity !== 'number' || !Number.isFinite(config.weekly_sensitivity) || config.weekly_sensitivity <= 0) {
    errors.push('config.weekly_sensitivity must be a positive finite number.');
  }

  if (
    typeof config.min_days_for_weekly !== 'number' ||
    !Number.isInteger(config.min_days_for_weekly) ||
    config.min_days_for_weekly < 1 ||
    config.min_days_for_weekly > 7
  ) {
    errors.push('config.min_days_for_weekly must be an integer between 1 and 7.');
  }

  if (config.adaptive !== undefined) {
    const adaptiveCheck = validateAdaptiveConfig({ ...DEFAULT_ADAPTIVE_CONFIG, ...config.adaptive }, 'config.adaptive');
    errors.push(...adaptiveCheck.errors);
  }

  if (config.nutrientOverrides !== undefined && config.nutrientOverrides !== null) {
    if (typeof config.nutrientOverrides !== 'object' || Array.isArray(config.nutrientOverrides)) {
      errors.push('config.nutrientOverrides must be a plain object.');
    } else {
      Object.entries(config.nutrientOverrides).forEach(([rawKey, ov]) => {
        if (!ov || typeof ov !== 'object') {
          errors.push(`nutrientOverrides.${rawKey} must be an object.`);
          return;
        }
        const merged = {
          minor_above: ov.minor_above !== undefined ? ov.minor_above : config.minor_above,
          moderate_above: ov.moderate_above !== undefined ? ov.moderate_above : config.moderate_above,
          severe_above: ov.severe_above !== undefined ? ov.severe_above : config.severe_above
        };
        const ovCheck = validateSeverityThresholds(merged, `nutrientOverrides.${rawKey}`);
        errors.push(...ovCheck.errors);

        if (ov.weekly_sensitivity !== undefined) {
          if (typeof ov.weekly_sensitivity !== 'number' || !Number.isFinite(ov.weekly_sensitivity) || ov.weekly_sensitivity <= 0) {
            errors.push(`nutrientOverrides.${rawKey}.weekly_sensitivity must be a positive finite number.`);
          }
        }
        if (ov.min_days_for_weekly !== undefined) {
          if (
            typeof ov.min_days_for_weekly !== 'number' ||
            !Number.isInteger(ov.min_days_for_weekly) ||
            ov.min_days_for_weekly < 1 ||
            ov.min_days_for_weekly > 7
          ) {
            errors.push(`nutrientOverrides.${rawKey}.min_days_for_weekly must be an integer between 1 and 7.`);
          }
        }
        const mergedAdaptive = mergeAdaptiveConfig(config.adaptive, ov);
        const adOvCheck = validateAdaptiveConfig(mergedAdaptive, `nutrientOverrides.${rawKey}.adaptive`);
        errors.push(...adOvCheck.errors);
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Resolves the effective baseline daily/weekly severity thresholds and adaptive
 * parameters for a single nutrient. Throws if the resulting configuration is invalid.
 *
 * @param {string} nutrient
 * @param {object} [config=DEFAULT_SEVERITY_CONFIG]
 * @returns {{
 *   nutrient: string,
 *   dailyThresholds: { minor_above: number, moderate_above: number, severe_above: number },
 *   weeklyThresholds: { minor_above: number, moderate_above: number, severe_above: number },
 *   weekly_sensitivity: number,
 *   min_days_for_weekly: number,
 *   adaptive: object
 * }}
 */
export function resolveNutrientSeverityConfig(nutrient, config = DEFAULT_SEVERITY_CONFIG) {
  const canonicalKey = normalizeNutrientKey(nutrient);
  const src = config && typeof config === 'object' ? config : DEFAULT_SEVERITY_CONFIG;
  const overrides = src.nutrientOverrides && typeof src.nutrientOverrides === 'object'
    ? src.nutrientOverrides
    : {};
  const ov = overrides[canonicalKey] || overrides[nutrient] || {};

  const dailyThresholds = {
    minor_above: ov.minor_above !== undefined ? ov.minor_above : (src.minor_above !== undefined ? src.minor_above : DEFAULT_SEVERITY_CONFIG.minor_above),
    moderate_above: ov.moderate_above !== undefined ? ov.moderate_above : (src.moderate_above !== undefined ? src.moderate_above : DEFAULT_SEVERITY_CONFIG.moderate_above),
    severe_above: ov.severe_above !== undefined ? ov.severe_above : (src.severe_above !== undefined ? src.severe_above : DEFAULT_SEVERITY_CONFIG.severe_above)
  };

  const weekly_sensitivity = ov.weekly_sensitivity !== undefined
    ? ov.weekly_sensitivity
    : (src.weekly_sensitivity !== undefined ? src.weekly_sensitivity : DEFAULT_SEVERITY_CONFIG.weekly_sensitivity);

  const min_days_for_weekly = ov.min_days_for_weekly !== undefined
    ? ov.min_days_for_weekly
    : (src.min_days_for_weekly !== undefined ? src.min_days_for_weekly : DEFAULT_SEVERITY_CONFIG.min_days_for_weekly);

  const adaptive = mergeAdaptiveConfig(src.adaptive, ov);

  const thresholdCheck = validateSeverityThresholds(dailyThresholds, `severity(${canonicalKey})`);
  if (!thresholdCheck.valid) {
    throw new Error(`Invalid severity thresholds: ${thresholdCheck.errors.join(' ')}`);
  }
  if (typeof weekly_sensitivity !== 'number' || !Number.isFinite(weekly_sensitivity) || weekly_sensitivity <= 0) {
    throw new Error(`Invalid weekly_sensitivity for ${canonicalKey}: must be a positive finite number.`);
  }
  if (typeof min_days_for_weekly !== 'number' || !Number.isInteger(min_days_for_weekly) || min_days_for_weekly < 1 || min_days_for_weekly > 7) {
    throw new Error(`Invalid min_days_for_weekly for ${canonicalKey}: must be an integer between 1 and 7.`);
  }
  const adaptiveCheck = validateAdaptiveConfig(adaptive, `adaptive(${canonicalKey})`);
  if (!adaptiveCheck.valid) {
    throw new Error(`Invalid adaptive config: ${adaptiveCheck.errors.join(' ')}`);
  }

  const weeklyThresholds = {
    minor_above: dailyThresholds.minor_above * weekly_sensitivity,
    moderate_above: dailyThresholds.moderate_above * weekly_sensitivity,
    severe_above: dailyThresholds.severe_above * weekly_sensitivity
  };

  return {
    nutrient: canonicalKey,
    dailyThresholds,
    weeklyThresholds,
    weekly_sensitivity,
    min_days_for_weekly,
    adaptive
  };
}
