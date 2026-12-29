// SOLVER OBJECTIVES: micronutrient objective presets and band parameters
import { DEFAULT_MICRONUTRIENT_OPTIMIZATION } from '../core/state.js';
import { PRECISION } from '../core/precision.js';
import { getPlanningValue } from '../core/customFoods.js';
import {
  ADDITIONAL_NUTRIENTS,
  PRIMARY_MACROS,
  parseOptionalNutrient,
  normalizeTargetConfig,
  TARGET_MODES
} from '../core/nutrients.js';

const DEFAULT_MODE_KNOWN = Object.freeze({
  calories: true,
  protein: true,
  carbs: true,
  fat: true,
  fiber: true,
  sodium: true,
  potassium: true
});
export const DEFAULT_MICRO_OBJECTIVE_CONFIG = Object.freeze({
  sodium: Object.freeze({ enabled: false, lower: null, upper: null, wL: 0, wU: 0 }),
  potassium: Object.freeze({ enabled: false, lower: null, upper: null, wL: 0, wU: 0 }),
  fiber: Object.freeze({ enabled: false, lower: null, upper: null, wL: 0, wU: 0 })
});

/**
 * Default parameters for two-segment piecewise-linear nutrient bands.
 * These are configurable product preferences — NOT clinical safety limits
 * and NOT population standard deviations.
 */
export const DEFAULT_BAND_PARAMS = Object.freeze({
  k: 3.0,                 // Second-segment slope multiplier (must satisfy k > 1)
  rho: 0.5,               // Weight on worst normalized violation z (>= 0)
  defaultScaleRatio: 0.1  // Fallback deviation scale as fraction of bound when dL/dU omitted
});

/**
 * Validated opt-in F1 multi-nutrient band preset.
 * Disabled by default; pass `MICRO_OBJECTIVE_PRESET_F1.config` explicitly as
 * `nutrientBands` or `microObjectives` to `solveModel()` / `buildDietMilpModel()` / `Optimization.solve()`.
 *
 * Uses two-segment piecewise-linear band penalties with zero directional reward
 * inside configured bounds. Missing opposite bounds are intentionally omitted
 * (not invented) — all values are configurable product preferences, not clinical limits:
 *   - sodium:    upper 2,300 mg (lower intentionally omitted)
 *   - potassium: lower 3,400 mg (upper intentionally omitted)
 *   - fiber:     lower 25 g     (upper intentionally omitted)
 */
export const MICRO_OBJECTIVE_PRESET_F1 = Object.freeze({
  id: 'F1',
  name: 'Multi-Nutrient Band (F1)',
  enabledByDefault: false,
  timeoutMs: PRECISION.F1_SOLVER_TIMEOUT_MS,
  targets: Object.freeze({
    sodium: 2300,
    potassium: 3400,
    fiber: 25
  }),
  weights: Object.freeze({
    sodium: 0.25,
    potassium: 0.25,
    fiber: 0.25
  }),
  rho: 0.25,
  k: 3.0,
  config: Object.freeze({
    rho: 0.25,
    k: 3.0,
    sodium: Object.freeze({ enabled: true, lower: null, upper: 2300, dU: 230, wL: 0, wU: 0.25, k: 3.0 }),
    potassium: Object.freeze({ enabled: true, lower: 3400, upper: null, dL: 340, wL: 0.25, wU: 0, k: 3.0 }),
    fiber: Object.freeze({ enabled: true, lower: 25, upper: null, dL: 2.5, wL: 0.25, wU: 0, k: 3.0 })
  })
});

const BAND_META_KEYS = new Set(['rho', 'k', 'twoStage', 'stage1Tolerance', 'stage1AbsTolerance']);

function isFiniteNonNeg(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isFinitePos(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function parseOptionalBound(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const num = Number(v);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return num;
}

function resolveDefaultScale(bound) {
  if (typeof bound === 'number' && Number.isFinite(bound) && bound > 0) {
    return bound * DEFAULT_BAND_PARAMS.defaultScaleRatio;
  }
  return 1.0;
}

export function hasActiveMicroObjectives(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object') return false;
  return Object.entries(rawConfig).some(([k, entry]) => {
    if (BAND_META_KEYS.has(k) || !entry || typeof entry !== 'object') return false;
    if (entry.enabled === false) return false;
    const hasExplicitBound = (
      (entry.lower !== undefined && entry.lower !== null && entry.lower !== '') ||
      (entry.min !== undefined && entry.min !== null && entry.min !== '') ||
      (entry.upper !== undefined && entry.upper !== null && entry.upper !== '') ||
      (entry.max !== undefined && entry.max !== null && entry.max !== '') ||
      (entry.target !== undefined && entry.target !== null && entry.target !== '')
    );
    if (!hasExplicitBound) return false;
    const wL = entry.wL ?? entry.weight ?? 0;
    const wU = entry.wU ?? entry.weight ?? 0;
    const hasWeight = (isFinitePos(wL) || isFinitePos(wU));
    return entry.enabled === true && hasWeight;
  });
}

export function resolveMicroObjectiveTimeout(rawConfig, fallbackTimeout = PRECISION.SOLVER_TIMEOUT_MS) {
  return hasActiveMicroObjectives(rawConfig)
    ? PRECISION.F1_SOLVER_TIMEOUT_MS
    : fallbackTimeout;
}

/**
 * Decomposes a solved MILP/LP objective value into individual additive components.
 * In single-stage mode, `total` matches `raw.result` up to floating-point precision.
 * In two-stage mode, `stage1Total` matches Stage 1 objective and `stage2Total` matches Stage 2.
 */
export function computeObjectiveBreakdown(built, raw) {
  const comps = {
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    macroReconciliation: 0,
    sodium: 0,
    potassium: 0,
    fiber: 0,
    otherMicro: 0,
    worstViolation: 0,
    preference: 0,
    simplicity: 0,
    quantity: 0,
    boundaryExcess: 0,
    other: 0,
    macroTotal: 0,
    microTotal: 0,
    stage1Total: 0,
    stage2Total: 0,
    total: 0
  };
  if (!built?.model?.variables || !raw || typeof raw !== 'object') return comps;

  const useStageCosts = Boolean(built.stage1Costs || built.stage2Costs);
  let total = 0;
  for (const [vName, vObj] of Object.entries(built.model.variables)) {
    const val = typeof raw[vName] === 'number' ? raw[vName] : 0;
    if (val === 0) continue;

    const cost = useStageCosts
      ? ((built.stage1Costs?.[vName] || 0) + (built.stage2Costs?.[vName] || 0))
      : (typeof vObj?.cost === 'number' ? vObj.cost : 0);
    if (cost === 0) continue;
    const contrib = val * cost;
    total += contrib;

    if (useStageCosts) {
      if (built.stage1Costs?.[vName]) comps.stage1Total += val * built.stage1Costs[vName];
      if (built.stage2Costs?.[vName]) comps.stage2Total += val * built.stage2Costs[vName];
    }

    if (vName === 'dP_calories' || vName === 'dM_calories') comps.calories += contrib;
    else if (vName === 'dP_protein' || vName === 'dM_protein') comps.protein += contrib;
    else if (vName === 'dP_carbs' || vName === 'dM_carbs') comps.carbs += contrib;
    else if (vName === 'dP_fat' || vName === 'dM_fat') comps.fat += contrib;
    else if (vName === 'e_macroKcal') comps.macroReconciliation += contrib;
    else if (vName === 'band_z') comps.worstViolation += contrib;
    else if (/^band_(s1|s2|e1|e2)_sodium$/.test(vName)) comps.sodium += contrib;
    else if (/^band_(s1|s2|e1|e2)_potassium$/.test(vName)) comps.potassium += contrib;
    else if (/^band_(s1|s2|e1|e2)_fiber$/.test(vName)) comps.fiber += contrib;
    else if (/^band_(s1|s2|e1|e2)_/.test(vName)) comps.otherMicro += contrib;
    else if (vName.startsWith('z_')) comps.simplicity += contrib;
    else if (vName.startsWith('excess_')) comps.boundaryExcess += contrib;
    else if (vName.startsWith('x_')) {
      const prefCost = built.prefCostByVar?.[vName] || 0;
      comps.preference += val * prefCost;
      comps.quantity += val * (cost - prefCost);
    } else {
      comps.other += contrib;
    }
  }

  comps.macroTotal = comps.calories + comps.protein + comps.carbs + comps.fat;
  comps.microTotal = comps.sodium + comps.potassium + comps.fiber + comps.otherMicro + comps.worstViolation;
  comps.total = total;
  if (!useStageCosts) {
    comps.stage1Total = comps.macroTotal + comps.macroReconciliation + comps.microTotal;
    comps.stage2Total = comps.preference + comps.simplicity + comps.quantity + comps.boundaryExcess + comps.other;
  }
  return comps;
}

/**
 * Resolves unified two-segment piecewise-linear nutrient bands from explicit
 * `nutrientBands` / `microObjectives` config and/or opt-in
 * `state.micronutrientOptimization` targets.
 *
 * Guarantees:
 * - Zero stacking: each nutrient appears at most once (explicit band config overrides targets-derived band).
 * - Zero invented bounds: omitting `lower` or `upper` omits that side's constraints and variables entirely.
 * - Zero silent zero-imputation: missing ingredient nutrient values stay `null` and are tracked
 *   in `excludedIngredientIndices` / `missingDataByNutrient` / `notices`.
 * - Measured `0` remains strictly distinguished from missing data.
 */
export function resolveNutrientBands({
  explicitConfig = null,
  legacyOptConfig = null,
  targets = {},
  targetModes = {},
  customFoodPlanningTotals = {},
  rawIngredients = []
} = {}) {
  const hasExplicit = Boolean(explicitConfig && typeof explicitConfig === 'object');
  const hasLegacyOpt = Boolean(legacyOptConfig && legacyOptConfig.enabled === true);

  const defaultWeight = DEFAULT_MICRONUTRIENT_OPTIMIZATION.weight;
  const legacyWeight = (legacyOptConfig && isFiniteNonNeg(legacyOptConfig.weight))
    ? legacyOptConfig.weight
    : defaultWeight;

  if (!hasExplicit && !hasLegacyOpt) {
    return {
      enabled: false,
      weight: legacyWeight,
      rho: 0,
      k: DEFAULT_BAND_PARAMS.k,
      participants: [],
      notices: [],
      valuesByNutrient: {},
      missingDataByNutrient: {},
      excludedIngredientIndices: new Set(),
      hasWorstViolation: false
    };
  }

  const globalRho = (hasExplicit && isFiniteNonNeg(explicitConfig.rho))
    ? explicitConfig.rho
    : (hasLegacyOpt && isFiniteNonNeg(legacyOptConfig.rho) ? legacyOptConfig.rho : DEFAULT_BAND_PARAMS.rho);
  const globalK = (hasExplicit && typeof explicitConfig.k === 'number' && Number.isFinite(explicitConfig.k) && explicitConfig.k > 1)
    ? explicitConfig.k
    : (hasLegacyOpt && typeof legacyOptConfig.k === 'number' && Number.isFinite(legacyOptConfig.k) && legacyOptConfig.k > 1
      ? legacyOptConfig.k
      : DEFAULT_BAND_PARAMS.k);

  // Merge nutrient specs per key WITHOUT stacking (explicit overrides targets-derived)
  const specMap = new Map();

  if (hasLegacyOpt) {
    const candidateKeys = [...ADDITIONAL_NUTRIENTS];
    if (targets && typeof targets === 'object') {
      Object.keys(targets).forEach(key => {
        if (!PRIMARY_MACROS.includes(key) && !candidateKeys.includes(key)) {
          const hasMode = targetModes && typeof targetModes === 'object' &&
            (targetModes[key] === TARGET_MODES.MIN || targetModes[key] === TARGET_MODES.MAX || targetModes[key] === TARGET_MODES.EXACT || targetModes[key] === TARGET_MODES.RANGE);
          const objMode = targets[key] && typeof targets[key] === 'object' && !Array.isArray(targets[key]) &&
            (targets[key].mode || targets[key].type || targets[key].min !== undefined || targets[key].max !== undefined || targets[key].lower !== undefined || targets[key].upper !== undefined);
          if (hasMode || objMode) {
            candidateKeys.push(key);
          }
        }
      });
    }

    candidateKeys.forEach(key => {
      const rawTarget = targets?.[key];
      const cfg = normalizeTargetConfig(key, rawTarget, targetModes);
      if (!cfg.configured || !cfg.valid) return;
      const rawExplicitMode = (rawTarget && typeof rawTarget === 'object' && !Array.isArray(rawTarget) && (rawTarget.mode || rawTarget.type))
        ? (rawTarget.mode || rawTarget.type)
        : targetModes?.[key];
      const mode = (!(key in DEFAULT_MODE_KNOWN) && (rawExplicitMode === TARGET_MODES.MIN || rawExplicitMode === TARGET_MODES.MAX || rawExplicitMode === TARGET_MODES.EXACT || rawExplicitMode === TARGET_MODES.RANGE))
        ? rawExplicitMode
        : cfg.mode;

      let lower = null;
      let upper = null;
      if (mode === TARGET_MODES.RANGE) {
        lower = cfg.min;
        upper = cfg.max;
      } else if (mode === TARGET_MODES.MIN) {
        if (!isFiniteNonNeg(cfg.value)) return;
        lower = cfg.value;
      } else if (mode === TARGET_MODES.MAX) {
        if (!isFiniteNonNeg(cfg.value)) return;
        upper = cfg.value;
      } else if (mode === TARGET_MODES.EXACT) {
        if (!isFiniteNonNeg(cfg.value)) return;
        lower = cfg.value;
        upper = cfg.value;
      } else {
        return;
      }

      if (lower === null && upper === null) return;
      specMap.set(key, {
        source: 'targets',
        lower,
        upper,
        wL: lower !== null ? legacyWeight : 0,
        wU: upper !== null ? legacyWeight : 0,
        dL: null,
        dU: null,
        k: globalK
      });
    });
  }

  if (hasExplicit) {
    Object.entries(explicitConfig).forEach(([key, entry]) => {
      if (BAND_META_KEYS.has(key)) return;
      if (!entry || typeof entry !== 'object') return;
      if (entry.enabled === false) {
        specMap.delete(key);
        return;
      }

      // Accept explicit band fields (`lower`/`min`, `upper`/`max`) OR legacy `target`
      let lower = null;
      let upper = null;
      const hasBandLower = entry.lower !== undefined || entry.min !== undefined;
      const hasBandUpper = entry.upper !== undefined || entry.max !== undefined;

      if (hasBandLower || hasBandUpper) {
        const parsedL = parseOptionalBound(entry.lower !== undefined ? entry.lower : entry.min);
        const parsedU = parseOptionalBound(entry.upper !== undefined ? entry.upper : entry.max);
        if (Number.isNaN(parsedL) || Number.isNaN(parsedU)) {
          throw new Error(`Invalid band bounds for nutrient "${key}": bounds must be non-negative numbers or omitted.`);
        }
        lower = parsedL;
        upper = parsedU;
      } else if (entry.target !== undefined) {
        const cfg = normalizeTargetConfig(key, entry.target, targetModes);
        if (!cfg.configured || !cfg.valid) return;
        if (cfg.mode === TARGET_MODES.RANGE) {
          lower = cfg.min;
          upper = cfg.max;
        } else if (cfg.mode === TARGET_MODES.MIN) {
          lower = cfg.value;
        } else if (cfg.mode === TARGET_MODES.MAX) {
          upper = cfg.value;
        } else if (cfg.mode === TARGET_MODES.EXACT) {
          lower = cfg.value;
          upper = cfg.value;
        }
      } else if (targets?.[key] !== undefined && entry.enabled === true) {
        const cfg = normalizeTargetConfig(key, targets[key], targetModes);
        if (!cfg.configured || !cfg.valid) return;
        if (cfg.mode === TARGET_MODES.RANGE) {
          lower = cfg.min;
          upper = cfg.max;
        } else if (cfg.mode === TARGET_MODES.MIN) {
          lower = cfg.value;
        } else if (cfg.mode === TARGET_MODES.MAX) {
          upper = cfg.value;
        } else if (cfg.mode === TARGET_MODES.EXACT) {
          lower = cfg.value;
          upper = cfg.value;
        }
      }

      if (lower !== null && upper !== null && lower > upper) {
        throw new Error(`Invalid band for nutrient "${key}": lower (${lower}) cannot exceed upper (${upper}).`);
      }
      if (lower === null && upper === null) {
        specMap.delete(key);
        return;
      }

      const baseWeight = isFiniteNonNeg(entry.weight) ? entry.weight : null;
      const wL = lower !== null
        ? (isFiniteNonNeg(entry.wL) ? entry.wL : (baseWeight !== null ? baseWeight : 0))
        : 0;
      const wU = upper !== null
        ? (isFiniteNonNeg(entry.wU) ? entry.wU : (baseWeight !== null ? baseWeight : 0))
        : 0;

      if (wL <= 0 && wU <= 0) {
        specMap.delete(key);
        return;
      }

      if (entry.dL !== undefined && entry.dL !== null && !isFinitePos(entry.dL)) {
        throw new Error(`Invalid dL for nutrient "${key}": must be a positive finite number.`);
      }
      if (entry.dU !== undefined && entry.dU !== null && !isFinitePos(entry.dU)) {
        throw new Error(`Invalid dU for nutrient "${key}": must be a positive finite number.`);
      }
      if (entry.k !== undefined && entry.k !== null && !(typeof entry.k === 'number' && Number.isFinite(entry.k) && entry.k > 1)) {
        throw new Error(`Invalid slope multiplier k for nutrient "${key}": must satisfy k > 1.`);
      }

      const kVal = (typeof entry.k === 'number' && Number.isFinite(entry.k) && entry.k > 1)
        ? entry.k
        : globalK;

      specMap.set(key, {
        source: 'explicit',
        lower,
        upper,
        wL,
        wU,
        dL: isFinitePos(entry.dL) ? entry.dL : null,
        dU: isFinitePos(entry.dU) ? entry.dU : null,
        k: kVal
      });
    });
  }

  const participants = [];
  const notices = [];
  const valuesByNutrient = {};
  const missingDataByNutrient = {};
  const excludedIngredientIndices = new Set();

  specMap.forEach((spec, key) => {
    const hasLower = spec.lower !== null && (spec.wL > 0 || globalRho > 0);
    const hasUpper = spec.upper !== null && (spec.wU > 0 || globalRho > 0);
    if (!hasLower && !hasUpper) return;

    const dL = hasLower ? (spec.dL ?? resolveDefaultScale(spec.lower)) : null;
    const dU = hasUpper ? (spec.dU ?? resolveDefaultScale(spec.upper)) : null;

    const cfUnknown = Boolean(customFoodPlanningTotals?.[`${key}Unknown`]);
    const cfConsumed = (!cfUnknown && typeof customFoodPlanningTotals?.[key] === 'number' && Number.isFinite(customFoodPlanningTotals[key]))
      ? customFoodPlanningTotals[key]
      : 0;
    const remainingLower = hasLower ? (cfUnknown ? spec.lower : (spec.lower - cfConsumed)) : null;
    const remainingUpper = hasUpper ? (cfUnknown ? spec.upper : (spec.upper - cfConsumed)) : null;

    const missingIds = [];
    const values = rawIngredients.map((rawIng, idx) => {
      const pv = getPlanningValue(key, rawIng);
      if (pv !== null && Number.isFinite(pv) && pv >= 0) return pv;
      const parsed = parseOptionalNutrient(rawIng?.[key]);
      if (parsed !== null) return parsed;
      // Do NOT coerce missing to 0 — keep null and exclude unrecorded ingredient from selection
      missingIds.push(rawIng?.id || rawIng?.name || `ing_${idx}`);
      excludedIngredientIndices.add(idx);
      return null;
    });

    if (missingIds.length > 0) {
      notices.push(`${missingIds.length} ingredients lack ${key} data (excluded from free selection; not imputed as 0)`);
    }
    if (cfUnknown) {
      notices.push(`Custom foods have incomplete ${key} data`);
    }

    valuesByNutrient[key] = values;
    missingDataByNutrient[key] = missingIds;

    const mode = (hasLower && hasUpper)
      ? (spec.lower === spec.upper ? TARGET_MODES.EXACT : TARGET_MODES.RANGE)
      : (hasLower ? TARGET_MODES.MIN : TARGET_MODES.MAX);

    participants.push({
      nutrient: key,
      source: spec.source,
      mode,
      hasLower,
      hasUpper,
      lower: hasLower ? spec.lower : null,
      upper: hasUpper ? spec.upper : null,
      remainingLower,
      remainingUpper,
      dL,
      dU,
      wL: hasLower ? spec.wL : 0,
      wU: hasUpper ? spec.wU : 0,
      k: spec.k,
      consumedByCustomFoods: cfUnknown ? null : cfConsumed,
      customFoodUnknown: cfUnknown,
      lowerConstraintName: hasLower ? `band_L_${key}` : null,
      upperConstraintName: hasUpper ? `band_U_${key}` : null,
      s1VarName: hasLower ? `band_s1_${key}` : null,
      s2VarName: hasLower ? `band_s2_${key}` : null,
      s1CapName: hasLower ? `band_s1cap_${key}` : null,
      zLowerConstraintName: (hasLower && globalRho > 0) ? `band_zL_${key}` : null,
      e1VarName: hasUpper ? `band_e1_${key}` : null,
      e2VarName: hasUpper ? `band_e2_${key}` : null,
      e1CapName: hasUpper ? `band_e1cap_${key}` : null,
      zUpperConstraintName: (hasUpper && globalRho > 0) ? `band_zU_${key}` : null,
      missingIngredientCount: missingIds.length,
      missingIngredientIds: missingIds,
      incompleteLockedData: cfUnknown
    });
  });

  const hasWorstViolation = globalRho > 0 && participants.length > 0;

  return {
    enabled: participants.length > 0,
    weight: legacyWeight,
    rho: hasWorstViolation ? globalRho : 0,
    k: globalK,
    participants,
    notices,
    valuesByNutrient,
    missingDataByNutrient,
    excludedIngredientIndices,
    hasWorstViolation
  };
}
