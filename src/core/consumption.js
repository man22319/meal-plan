// ══════════════════════════════════════════
// CONSUMPTION — Derived consumption state & ingredient aggregation
// ══════════════════════════════════════════
// Pure module. No DOM dependencies.
// Decoupled from MILP solver state.
// Aggregation groups identical food definitions across meals.
// Consumption derives non-negative remaining quantities and canonical remaining macros.
//
// Architecture: Individual meal item eatenQuantity is the SINGLE source of truth.
// Consolidated Consumption is always an aggregate view of individual states.
// Invariant: Σ eatenQuantity(foodDefId) = Consolidated eaten display

import { generateId } from './state.js';
import { ADDITIONAL_NUTRIENTS, parseOptionalNutrient, scaleNutrientByServings } from './nutrients.js';
import { resolveFoodQuantityMode, resolveServingSize, syncPartialServings } from './units.js';

/**
 * Duplicates a meal item instance while preserving its food definition
 * and complete nutritional macro attributes.
 *
 * @param {Object} item - Original meal item or custom food
 * @returns {Object} Duplicated meal item instance
 */
export function duplicateMealItem(item) {
  if (!item || typeof item !== 'object') return null;

  const foodDefinitionId = item.foodDefinitionId || item.id;
  const servingSize = (typeof item.servingSize === 'number' && item.servingSize > 0)
    ? item.servingSize
    : (typeof item.amount === 'number' && item.amount > 0 ? item.amount : 100);

  const servings = typeof item.servings === 'number' ? item.servings : 1;

  const caloriesPerServing = item.caloriesPerServing ?? (item.calories !== undefined && item.calories !== null ? (item.calories / servings) : 0);
  const proteinPerServing = item.proteinPerServing ?? (item.protein !== undefined && item.protein !== null ? (item.protein / servings) : 0);
  const carbsPerServing = item.carbsPerServing ?? (item.carbs !== undefined && item.carbs !== null ? (item.carbs / servings) : 0);
  const fatPerServing = item.fatPerServing ?? (item.fat !== undefined && item.fat !== null ? (item.fat / servings) : 0);

  const resolveOptPerServing = (k) => {
    const direct = parseOptionalNutrient(item[`${k}PerServing`]);
    if (direct !== null) return direct;
    const totalVal = parseOptionalNutrient(item[k]);
    if (totalVal !== null && servings > 0) return totalVal / servings;
    return null;
  };
  const fiberPerServing = resolveOptPerServing('fiber');
  const sodiumPerServing = resolveOptPerServing('sodium');
  const potassiumPerServing = resolveOptPerServing('potassium');

  return {
    mealItemId: generateId('item'),
    foodDefinitionId,
    id: foodDefinitionId,
    name: item.name,
    unit: item.unit || 'g',
    servingSize,
    servings,
    quantity: item.quantity ?? (servings * servingSize),
    plannedQuantity: item.plannedQuantity ?? item.quantity ?? (servings * servingSize),
    calories: item.calories ?? (caloriesPerServing * servings),
    protein: item.protein ?? (proteinPerServing * servings),
    carbs: item.carbs ?? (carbsPerServing * servings),
    fiber: parseOptionalNutrient(item.fiber) ?? scaleNutrientByServings(fiberPerServing, servings),
    fat: item.fat ?? (fatPerServing * servings),
    sodium: parseOptionalNutrient(item.sodium) ?? scaleNutrientByServings(sodiumPerServing, servings),
    potassium: parseOptionalNutrient(item.potassium) ?? scaleNutrientByServings(potassiumPerServing, servings),
    caloriesPerServing,
    proteinPerServing,
    carbsPerServing,
    fiberPerServing,
    fatPerServing,
    sodiumPerServing,
    potassiumPerServing,
    custom: Boolean(item.custom),
    quantityMode: item.quantityMode || 'continuous',
    minServings: item.minServings,
    maxServings: item.maxServings
  };
}

/**
 * Derives canonical per-unit nutrient density d_i = nutrientPerServing / servingSize.
 *
 * @param {Object} item
 * @returns {{ caloriesPerUnit: number, proteinPerUnit: number, carbsPerUnit: number, fatPerUnit: number }}
 */
export function getCanonicalNutrientDensity(item) {
  const servingSize = (typeof item.servingSize === 'number' && item.servingSize > 0)
    ? item.servingSize
    : 100;

  const calPerServing = typeof item.caloriesPerServing === 'number'
    ? item.caloriesPerServing
    : (typeof item.calories === 'number' ? item.calories : 0);

  const proPerServing = typeof item.proteinPerServing === 'number'
    ? item.proteinPerServing
    : (typeof item.protein === 'number' ? item.protein : 0);

  const carbPerServing = typeof item.carbsPerServing === 'number'
    ? item.carbsPerServing
    : (typeof item.carbs === 'number' ? item.carbs : 0);

  const fatPerServing = typeof item.fatPerServing === 'number'
    ? item.fatPerServing
    : (typeof item.fat === 'number' ? item.fat : 0);

  const resolveOptPerUnit = (k) => {
    const perServ = parseOptionalNutrient(item[`${k}PerServing`]);
    if (perServ !== null) return perServ / servingSize;
    const total = parseOptionalNutrient(item[k]);
    if (total !== null) return total / servingSize;
    return null;
  };

  return {
    caloriesPerUnit: calPerServing / servingSize,
    proteinPerUnit: proPerServing / servingSize,
    carbsPerUnit: carbPerServing / servingSize,
    fiberPerUnit: resolveOptPerUnit('fiber'),
    fatPerUnit: fatPerServing / servingSize,
    sodiumPerUnit: resolveOptPerUnit('sodium'),
    potassiumPerUnit: resolveOptPerUnit('potassium')
  };
}

/**
 * Resolves the eatenQuantity for a specific meal item from the eatenItems map.
 *
 * @param {string} mealId - Meal ID
 * @param {string} ingId - Ingredient/food definition ID
 * @param {Object} eatenItems - The eatenItems state map
 * @returns {number} The eaten quantity (0 if not found)
 */
export function getItemEatenQuantity(mealId, ingId, eatenItems = {}) {
  if (!eatenItems || typeof eatenItems !== 'object') return 0;
  const key = `${mealId}_${ingId}`;
  const rec = eatenItems[key];
  if (rec && typeof rec === 'object') {
    if (typeof rec.eatenQuantity === 'number' && rec.eatenQuantity > 0) {
      return rec.eatenQuantity;
    }
    // Legacy support: old format stored { quantity } instead of { eatenQuantity }
    if (typeof rec.quantity === 'number' && rec.quantity > 0) {
      return rec.quantity;
    }
  }
  return 0;
}

/**
 * Computes the consolidated eaten total for a food definition by summing
 * eatenQuantity across all meal item instances.
 *
 * @param {string} foodDefId - The food definition ID to aggregate
 * @param {Object} eatenItems - The eatenItems state map
 * @param {Array} mealResults - Array of meal result objects with items[]
 * @returns {number} Total eaten quantity across all meal instances
 */
export function getConsolidatedEaten(foodDefId, eatenItems = {}, mealResults = []) {
  let total = 0;
  if (!mealResults || !Array.isArray(mealResults)) return total;

  mealResults.forEach(meal => {
    if (!Array.isArray(meal.items)) return;
    meal.items.forEach(item => {
      const itemFoodId = item.foodDefinitionId || item.id;
      if (itemFoodId === foodDefId) {
        const mealId = item.mealId || meal.id;
        const ingId = item.id || item.foodDefinitionId;
        total += getItemEatenQuantity(mealId, ingId, eatenItems);
      }
    });
  });

  return total;
}

/**
 * Distributes a consolidated eaten amount across individual meal item instances
 * for a given food definition. Uses deterministic meal-order allocation:
 * fills each item up to its plannedQuantity before moving to the next.
 *
 * Mutates the eatenItems map directly and also updates result items' isEaten flag.
 *
 * @param {string} foodDefId - The food definition ID to distribute for
 * @param {number} totalEaten - The total amount to distribute
 * @param {Array} mealResults - Array of meal result objects with items[]
 * @param {Object} eatenItems - The current eatenItems state map (will be mutated)
 * @returns {Object} Updated eatenItems map
 */
export function distributeConsolidatedEaten(foodDefId, totalEaten, mealResults, eatenItems = {}) {
  if (!mealResults || !Array.isArray(mealResults)) return eatenItems;

  let remaining = Math.max(0, totalEaten);

  // Collect all instances of this food in meal order
  mealResults.forEach(meal => {
    if (!Array.isArray(meal.items)) return;
    meal.items.forEach(item => {
      const itemFoodId = item.foodDefinitionId || item.id;
      if (itemFoodId !== foodDefId) return;

      const mealId = item.mealId || meal.id;
      const ingId = item.id || item.foodDefinitionId;
      const key = `${mealId}_${ingId}`;
      const planned = item.plannedQuantity ?? item.quantity ?? 0;
      const allocate = Math.min(remaining, planned);
      const servingSize = resolveServingSize(item);
      const synced = syncPartialServings({
        plannedPhysical: planned,
        eatenPhysical: allocate,
        servingSize,
        plannedServings: item.servings ?? null,
      });

      if (allocate > 0) {
        eatenItems[key] = {
          eatenQuantity: synced.eatenPhysical,
          plannedQuantity: synced.plannedPhysical,
          eatenServings: synced.eatenServings,
          plannedServings: synced.plannedServings,
          remainingServings: synced.remainingServings,
        };
        item.eatenQuantity = synced.eatenPhysical;
        item.eatenServings = synced.eatenServings;
        item.remainingServings = synced.remainingServings;
        item.isEaten = synced.remainingPhysical <= 0;
      } else {
        delete eatenItems[key];
        item.eatenQuantity = 0;
        item.eatenServings = 0;
        item.remainingServings = synced.plannedServings;
        item.isEaten = false;
      }

      remaining -= allocate;
    });
  });

  return eatenItems;
}

/**
 * Groups identical ingredients across meals by stable foodDefinitionId.
 * Derives per-item eatenQuantity from the eatenItems state map.
 *
 * @param {Object} solverResult - State result containing mealResults
 * @param {Array} customFoods - Optional custom food entries from state
 * @param {Object} eatenItems - Eaten items state map { "mealId_ingId": { eatenQuantity, plannedQuantity } }
 * @param {Array} knownIngredients - Optional ingredients database for metadata lookup
 * @returns {Array} List of consolidated food objects
 */
export function aggregateIngredients(solverResult, customFoods = [], eatenItems = {}, knownIngredients = []) {
  const groups = new Map();

  // 1. Group solver-allocated meal items
  if (solverResult && Array.isArray(solverResult.mealResults)) {
    solverResult.mealResults.forEach(meal => {
      if (Array.isArray(meal.items)) {
        meal.items.forEach(item => {
          const foodDefId = item.foodDefinitionId || item.id;
          if (!foodDefId) return;

          let group = groups.get(foodDefId);
          if (!group) {
            const knownIng = Array.isArray(knownIngredients)
              ? knownIngredients.find(i => i.id === foodDefId || i.name === item.name)
              : null;
            const quantityMode = resolveFoodQuantityMode(item, knownIngredients);
            const servingSize = resolveServingSize(item, knownIngredients) || 100;

            const calPerServing = item.caloriesPerServing ?? (item.calories !== undefined && item.servings ? item.calories / item.servings : (item.calories ?? 0));
            const proPerServing = item.proteinPerServing ?? (item.protein !== undefined && item.servings ? item.protein / item.servings : (item.protein ?? 0));
            const carbPerServing = item.carbsPerServing ?? (item.carbs !== undefined && item.servings ? item.carbs / item.servings : (item.carbs ?? 0));
            const fatPerServing = item.fatPerServing ?? (item.fat !== undefined && item.servings ? item.fat / item.servings : (item.fat ?? 0));
            const resolveItemOpt = (k) => {
              const direct = parseOptionalNutrient(item[`${k}PerServing`]);
              if (direct !== null) return direct;
              const scaled = parseOptionalNutrient(item[k]);
              if (scaled !== null && typeof item.servings === 'number' && item.servings > 0) {
                return scaled / item.servings;
              }
              return parseOptionalNutrient(knownIng?.[k]);
            };

            group = {
              foodDefinitionId: foodDefId,
              name: item.name,
              unit: item.unit || 'g',
              quantityMode,
              servingSize,
              caloriesPerServing: calPerServing,
              proteinPerServing: proPerServing,
              carbsPerServing: carbPerServing,
              fiberPerServing: resolveItemOpt('fiber'),
              fatPerServing: fatPerServing,
              sodiumPerServing: resolveItemOpt('sodium'),
              potassiumPerServing: resolveItemOpt('potassium'),
              custom: Boolean(item.custom),
              plannedAmount: 0,
              totalServings: 0,
              meals: []
            };
            groups.set(foodDefId, group);
          }

          const qty = (item.isActual && typeof item.actualQuantity === 'number')
            ? item.actualQuantity
            : (item.plannedQuantity ?? item.quantity ?? 0);
          const serv = (item.isActual && typeof item.actualQuantity === 'number')
            ? (group.servingSize > 0 ? qty / group.servingSize : 0)
            : (item.servings ?? (group.servingSize > 0 ? qty / group.servingSize : 0));

          group.plannedAmount += qty;
          group.totalServings += serv;

          // Resolve per-item eaten quantity from eatenItems source of truth
          const mealId = item.mealId || meal.id;
          const ingId = item.id || item.foodDefinitionId;
          const itemEaten = getItemEatenQuantity(mealId, ingId, eatenItems);

          group.meals.push({
            mealId: mealId,
            mealName: meal.name,
            quantityMode: group.quantityMode,
            amount: qty,
            servings: serv,
            unit: item.unit || group.unit,
            eatenQuantity: itemEaten
          });
        });
      }
    });
  }

  // 2. Group custom foods
  if (Array.isArray(customFoods)) {
    customFoods.forEach(cf => {
      const foodDefId = cf.foodDefinitionId || cf.foodDefId || cf.id;
      if (!foodDefId) return;

      const loggedQty = typeof cf.amountLogged === 'number'
        ? cf.amountLogged
        : (typeof cf.amount === 'number' && cf.amount > 0 ? cf.amount : 1);

      let group = groups.get(foodDefId);
      if (!group) {
        const amount = typeof cf.amount === 'number' && cf.amount > 0 ? cf.amount : 1;
        const quantityMode = resolveFoodQuantityMode(cf, knownIngredients);
        const resolvedServingSize = resolveServingSize(cf, knownIngredients);
        const servingSize = (resolvedServingSize && resolvedServingSize > 0) ? resolvedServingSize : amount;
        const baseServings = servingSize > 0 && amount > 0 ? (amount / servingSize) : 1;

        const isMacroUnk = (k) => cf[k] === null || cf.confidence?.[k] === 'unknown';
        const cal = typeof cf.calories === 'number' ? cf.calories : 0;
        const pro = typeof cf.protein === 'number' ? cf.protein : 0;
        const carb = typeof cf.carbs === 'number' ? cf.carbs : 0;
        const fat = typeof cf.fat === 'number' ? cf.fat : 0;
        const optFib = parseOptionalNutrient(cf.fiber);
        const optSod = parseOptionalNutrient(cf.sodium);
        const optPot = parseOptionalNutrient(cf.potassium);

        group = {
          foodDefinitionId: foodDefId,
          name: cf.name,
          unit: cf.unit || 'serving',
          quantityMode,
          servingSize,
          caloriesPerServing: cal / baseServings,
          proteinPerServing: pro / baseServings,
          carbsPerServing: carb / baseServings,
          fiberPerServing: optFib !== null ? optFib / baseServings : null,
          fatPerServing: fat / baseServings,
          sodiumPerServing: optSod !== null ? optSod / baseServings : null,
          potassiumPerServing: optPot !== null ? optPot / baseServings : null,
          caloriesUnknown: isMacroUnk('calories'),
          proteinUnknown: isMacroUnk('protein'),
          carbsUnknown: isMacroUnk('carbs'),
          fatUnknown: isMacroUnk('fat'),
          custom: true,
          plannedAmount: 0,
          totalServings: 0,
          meals: []
        };
        groups.set(foodDefId, group);
      }

      group.plannedAmount += loggedQty;
      group.totalServings += (group.servingSize > 0 ? loggedQty / group.servingSize : 1);

      // Resolve custom food eaten quantity with deterministic precedence:
      // 1. Explicit eaten quantity in eatenItems state map
      // 2. Explicit cf.amountEaten property on custom food object
      // 3. Explicit cf.eatenQuantity property on custom food object
      // 4. Explicit cf.isEaten === false (marked uneaten -> 0)
      // 5. Default: loggedQty (custom foods represent fixed consumed nutrition already eaten)
      let itemEaten = loggedQty;
      const mealKey = `${cf.meal || 'custom'}_${foodDefId}`;
      const eatenFromMap = getItemEatenQuantity(cf.meal || 'custom', foodDefId, eatenItems)
        || (eatenItems?.[mealKey]?.eatenQuantity ?? eatenItems?.[mealKey]?.quantity);

      if (typeof eatenFromMap === 'number' && eatenFromMap >= 0) {
        itemEaten = eatenFromMap;
      } else if (typeof cf.amountEaten === 'number') {
        itemEaten = cf.amountEaten;
      } else if (typeof cf.eatenQuantity === 'number') {
        itemEaten = cf.eatenQuantity;
      } else if (cf.isEaten === false) {
        itemEaten = 0;
      }

      group.meals.push({
        mealId: cf.meal || null,
        mealName: cf.meal || 'Custom Food',
        quantityMode: group.quantityMode,
        amount: loggedQty,
        servings: group.servingSize > 0 ? loggedQty / group.servingSize : 1,
        unit: cf.unit || group.unit,
        eatenQuantity: itemEaten
      });
    });
  }

  // 3. Preserve unplanned items that were eaten (P = 0, E > 0)
  if (eatenItems && typeof eatenItems === 'object') {
    const knownMealIds = [];
    const seenMealIds = new Set();
    const mealNameById = new Map();
    if (solverResult && Array.isArray(solverResult.mealResults)) {
      solverResult.mealResults.forEach(meal => {
        if (meal?.id && !seenMealIds.has(meal.id)) {
          seenMealIds.add(meal.id);
          knownMealIds.push(meal.id);
          if (meal.name) mealNameById.set(meal.id, meal.name);
        }
      });
    }
    if (Array.isArray(customFoods)) {
      customFoods.forEach(cf => {
        if (cf?.meal && !seenMealIds.has(cf.meal)) {
          seenMealIds.add(cf.meal);
          knownMealIds.push(cf.meal);
        }
      });
    }
    knownMealIds.sort((a, b) => b.length - a.length);

    const knownIngIds = Array.isArray(knownIngredients)
      ? Array.from(new Set(
          knownIngredients.flatMap(i => [i?.id, i?.foodDefinitionId, i?.legacyId].filter(v => typeof v === 'string' && v))
        )).sort((a, b) => b.length - a.length)
      : [];

    Object.keys(eatenItems).forEach(key => {
      const rec = eatenItems[key];
      const eatenVal = typeof rec === 'object'
        ? (rec.eatenQuantity || rec.quantity || 0)
        : Number(rec);
      if (eatenVal <= 0) return;

      // Check if any group already accounts for this key
      let found = false;
      groups.forEach(group => {
        group.meals.forEach(m => {
          const checkKey = `${m.mealId}_${group.foodDefinitionId}`;
          if (checkKey === key) found = true;
        });
      });

      if (!found) {
        // Match known mealId prefixes (longest first), then known ingredient ID suffixes
        // (longest first), before falling back to split('_').
        let mealId = null;
        let foodDefId = null;
        const matchedMealId = knownMealIds.find(id => key.startsWith(`${id}_`));
        if (matchedMealId) {
          mealId = matchedMealId;
          foodDefId = key.slice(matchedMealId.length + 1);
        } else {
          const matchedIngId = knownIngIds.find(id => key.endsWith(`_${id}`));
          if (matchedIngId) {
            foodDefId = matchedIngId;
            mealId = key.slice(0, key.length - matchedIngId.length - 1) || null;
          } else {
            const parts = key.split('_');
            mealId = parts.length > 1 ? parts[0] : null;
            foodDefId = parts.length > 1 ? parts.slice(1).join('_') : key;
          }
        }
        if (groups.has(foodDefId)) return; // Already tracked

        const known = Array.isArray(knownIngredients)
          ? knownIngredients.find(i => i.id === foodDefId || i.foodDefinitionId === foodDefId || i.legacyId === foodDefId || i.name === foodDefId)
          : null;

        const servingSize = known?.servingSize || 100;
        const quantityMode = resolveFoodQuantityMode(known || { foodDefinitionId: foodDefId }, knownIngredients);
        const calPerServing = known?.calories || 0;
        const proPerServing = known?.protein || 0;
        const carbPerServing = known?.carbs || 0;
        const fatPerServing = known?.fat || 0;

        groups.set(foodDefId, {
          foodDefinitionId: foodDefId,
          name: known?.name || foodDefId,
          unit: known?.unit || 'g',
          quantityMode,
          servingSize,
          caloriesPerServing: calPerServing,
          proteinPerServing: proPerServing,
          carbsPerServing: carbPerServing,
          fiberPerServing: parseOptionalNutrient(known?.fiber),
          fatPerServing: fatPerServing,
          sodiumPerServing: parseOptionalNutrient(known?.sodium),
          potassiumPerServing: parseOptionalNutrient(known?.potassium),
          custom: Boolean(known?.custom),
          plannedAmount: 0,
          totalServings: 0,
          meals: [{
            mealId,
            mealName: (mealId && mealNameById.get(mealId)) || mealId || 'Unplanned',
            quantityMode,
            amount: 0,
            servings: 0,
            unit: known?.unit || 'g',
            eatenQuantity: eatenVal
          }],
          unplanned: true
        });
      }
    });
  }

  // Calculate canonical densities and derive consolidated eaten from individual items
  return Array.from(groups.values()).map(group => {
    const density = getCanonicalNutrientDensity(group);

    // Consolidated eaten = Σ eatenQuantity across individual meal items
    const consolidatedEaten = group.meals.reduce((sum, m) => sum + (m.eatenQuantity || 0), 0);

    return {
      ...group,
      density,
      consolidatedEaten
    };
  });
}

/**
 * Calculates consumption state, remaining quantities, and remaining macros
 * from aggregated foods. Eaten amounts are derived from the individual
 * meal item eatenQuantity values (single source of truth).
 *
 * Enforces core invariants:
 *  - E_i = Σ eatenQuantity across meal instances (consolidated)
 *  - R_i = max(0, P_i - E_i)
 *  - N_remaining,i = d_i * R_i (using canonical nutrient density)
 *
 * @param {Array} aggregatedFoods - Output of aggregateIngredients (includes consolidatedEaten)
 * @returns {Object} Consumption state with items and daily remaining totals
 */
export function calculateConsumption(aggregatedFoods = [], ateSoFar = {}) {
  const items = [];
  const PRIMARY_MACROS = ['calories', 'protein', 'carbs', 'fat'];
  const remainingTotals = {
    calories: 0, protein: 0, carbs: 0, fat: 0,
    caloriesUnknown: false, proteinUnknown: false, carbsUnknown: false, fatUnknown: false,
    fiber: 0, sodium: 0, potassium: 0,
    fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
  };
  const eatenTotals = {
    calories: 0, protein: 0, carbs: 0, fat: 0,
    caloriesUnknown: false, proteinUnknown: false, carbsUnknown: false, fatUnknown: false,
    fiber: 0, sodium: 0, potassium: 0,
    fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
  };
  const plannedTotals = {
    calories: 0, protein: 0, carbs: 0, fat: 0,
    caloriesUnknown: false, proteinUnknown: false, carbsUnknown: false, fatUnknown: false,
    fiber: 0, sodium: 0, potassium: 0,
    fiberUnknown: false, sodiumUnknown: false, potassiumUnknown: false
  };

  const makePrimaryTrack = () => ({
    calories: { hasKnown: false, hasUnknown: false },
    protein: { hasKnown: false, hasUnknown: false },
    carbs: { hasKnown: false, hasUnknown: false },
    fat: { hasKnown: false, hasUnknown: false }
  });
  const priTrack = {
    remaining: makePrimaryTrack(),
    eaten: makePrimaryTrack(),
    planned: makePrimaryTrack()
  };

  const secTrack = {
    remaining: { fiber: { sum: 0, hasKnown: false, hasUnknown: false }, sodium: { sum: 0, hasKnown: false, hasUnknown: false }, potassium: { sum: 0, hasKnown: false, hasUnknown: false } },
    eaten: { fiber: { sum: 0, hasKnown: false, hasUnknown: false }, sodium: { sum: 0, hasKnown: false, hasUnknown: false }, potassium: { sum: 0, hasKnown: false, hasUnknown: false } },
    planned: { fiber: { sum: 0, hasKnown: false, hasUnknown: false }, sodium: { sum: 0, hasKnown: false, hasUnknown: false }, potassium: { sum: 0, hasKnown: false, hasUnknown: false } }
  };

  aggregatedFoods.forEach(food => {
    // Precedence:
    // 1. Explicit ateSoFar override for this food definition
    // 2. Individual meal-item consolidated eaten derivation (food.consolidatedEaten)
    let rawEaten;
    if (typeof ateSoFar?.[food.foodDefinitionId] === 'number') {
      rawEaten = ateSoFar[food.foodDefinitionId];
    } else if (typeof food.consolidatedEaten === 'number') {
      rawEaten = food.consolidatedEaten;
    } else {
      rawEaten = 0;
    }
    const synced = syncPartialServings({
      plannedPhysical: food.plannedAmount ?? 0,
      eatenPhysical: rawEaten,
      servingSize: food.servingSize,
      plannedServings: food.totalServings ?? null,
    });
    const planned = synced.plannedPhysical;
    const eaten = synced.eatenPhysical;
    const remaining = synced.remainingPhysical;

    const d = food.density || getCanonicalNutrientDensity(food);

    // Remaining macros from canonical density
    const remCal = d.caloriesPerUnit * remaining;
    const remPro = d.proteinPerUnit * remaining;
    const remCarb = d.carbsPerUnit * remaining;
    const remFat = d.fatPerUnit * remaining;

    // Eaten macros from canonical density
    const eatCal = d.caloriesPerUnit * eaten;
    const eatPro = d.proteinPerUnit * eaten;
    const eatCarb = d.carbsPerUnit * eaten;
    const eatFat = d.fatPerUnit * eaten;

    // Planned macros from canonical density
    const planCal = d.caloriesPerUnit * planned;
    const planPro = d.proteinPerUnit * planned;
    const planCarb = d.carbsPerUnit * planned;
    const planFat = d.fatPerUnit * planned;

    remainingTotals.calories += remCal;
    remainingTotals.protein += remPro;
    remainingTotals.carbs += remCarb;
    remainingTotals.fat += remFat;

    eatenTotals.calories += eatCal;
    eatenTotals.protein += eatPro;
    eatenTotals.carbs += eatCarb;
    eatenTotals.fat += eatFat;

    plannedTotals.calories += planCal;
    plannedTotals.protein += planPro;
    plannedTotals.carbs += planCarb;
    plannedTotals.fat += planFat;

    PRIMARY_MACROS.forEach(k => {
      const isUnk = Boolean(food[`${k}Unknown`]);
      if (remaining > 0) {
        if (isUnk) priTrack.remaining[k].hasUnknown = true;
        else priTrack.remaining[k].hasKnown = true;
      }
      if (eaten > 0) {
        if (isUnk) priTrack.eaten[k].hasUnknown = true;
        else priTrack.eaten[k].hasKnown = true;
      }
      if (planned > 0) {
        if (isUnk) priTrack.planned[k].hasUnknown = true;
        else priTrack.planned[k].hasKnown = true;
      }
    });

    const remSec = {};
    const eatSec = {};
    const planSec = {};

      ADDITIONAL_NUTRIENTS.forEach(k => {
      const dens = parseOptionalNutrient(d[`${k}PerUnit`]);
      remSec[k] = dens !== null ? dens * remaining : null;
      eatSec[k] = dens !== null ? dens * eaten : null;
      planSec[k] = dens !== null ? dens * planned : null;

      if (remaining > 0) {
        if (remSec[k] !== null) {
          secTrack.remaining[k].sum += remSec[k];
          secTrack.remaining[k].hasKnown = true;
        } else {
          secTrack.remaining[k].hasUnknown = true;
        }
      }
      if (eaten > 0) {
        if (eatSec[k] !== null) {
          secTrack.eaten[k].sum += eatSec[k];
          secTrack.eaten[k].hasKnown = true;
        } else {
          secTrack.eaten[k].hasUnknown = true;
        }
      }
      if (planned > 0) {
        if (planSec[k] !== null) {
          secTrack.planned[k].sum += planSec[k];
          secTrack.planned[k].hasKnown = true;
        } else {
          secTrack.planned[k].hasUnknown = true;
        }
      }
    });

    items.push({
      foodDefinitionId: food.foodDefinitionId,
      name: food.name,
      unit: food.unit,
      quantityMode: resolveFoodQuantityMode(food),
      servingSize: food.servingSize,
      caloriesPerServing: food.caloriesPerServing,
      proteinPerServing: food.proteinPerServing,
      carbsPerServing: food.carbsPerServing,
      fiberPerServing: parseOptionalNutrient(food.fiberPerServing),
      fatPerServing: food.fatPerServing,
      sodiumPerServing: parseOptionalNutrient(food.sodiumPerServing),
      potassiumPerServing: parseOptionalNutrient(food.potassiumPerServing),
      density: food.density,
      custom: food.custom,
      unplanned: Boolean(food.unplanned),
      meals: food.meals,
      plannedAmount: planned,
      totalServings: food.totalServings,
      eatenAmount: eaten,
      remainingAmount: remaining,
      plannedServings: synced.plannedServings,
      eatenServings: synced.eatenServings,
      remainingServings: synced.remainingServings,
      remainingMacros: {
        calories: remCal,
        protein: remPro,
        carbs: remCarb,
        fat: remFat,
        ...remSec
      },
      eatenMacros: {
        calories: eatCal,
        protein: eatPro,
        carbs: eatCarb,
        fat: eatFat,
        ...eatSec
      },
      plannedMacros: {
        calories: planCal,
        protein: planPro,
        carbs: planCarb,
        fat: planFat,
        ...planSec
      }
    });
  });

  PRIMARY_MACROS.forEach(k => {
    const applyPrimaryTrack = (totalsObj, track) => {
      totalsObj[`${k}Unknown`] = track.hasUnknown;
      if (track.hasUnknown && !track.hasKnown && totalsObj[k] === 0) {
        totalsObj[k] = null;
      }
    };
    applyPrimaryTrack(remainingTotals, priTrack.remaining[k]);
    applyPrimaryTrack(eatenTotals, priTrack.eaten[k]);
    applyPrimaryTrack(plannedTotals, priTrack.planned[k]);
  });

  ADDITIONAL_NUTRIENTS.forEach(k => {
    const applyTrack = (totalsObj, track) => {
      if (track.hasKnown) {
        totalsObj[k] = track.sum;
      } else if (track.hasUnknown) {
        totalsObj[k] = null;
      } else {
        totalsObj[k] = 0;
      }
      totalsObj[`${k}Unknown`] = track.hasUnknown;
    };
    applyTrack(remainingTotals, secTrack.remaining[k]);
    applyTrack(eatenTotals, secTrack.eaten[k]);
    applyTrack(plannedTotals, secTrack.planned[k]);
  });

  return {
    items,
    remainingTotals,
    eatenTotals,
    plannedTotals
  };
}
