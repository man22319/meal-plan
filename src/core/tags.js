// ══════════════════════════════════════════
// TAGS — Ingredient food identity & modifier metadata
// ══════════════════════════════════════════
// Pure data module. No DOM, no solver dependency.
// Tags are strictly descriptive metadata and never affect
// preferences, availability, serving limits, or nutrition math.

export const TAG_ICON_KEYS = Object.freeze([
  // Food identity categories (12)
  'fish',
  'meat',
  'poultry',
  'eggs',
  'dairy',
  'fruit',
  'vegetables',
  'tubers',
  'grains',
  'legumes',
  'nuts',
  'shellfish',
  // Additional product categories (8)
  'protein_shakes',
  'protein_bars',
  'sweets',
  'snacks',
  'drinks',
  'sauces',
  'bread',
  'ready_meals',
  // Descriptive & preparation modifiers (14)
  'dried',
  'smoked',
  'fried',
  'breaded',
  'baked',
  'boiled',
  'canned',
  'powdered',
  'sweetened',
  'unsweetened',
  'processed',
  'ultra_processed',
  'frozen',
  // Custom fallback
  'custom'
]);

/** Maps obsolete or renamed tag IDs to their canonical replacements. */
export const LEGACY_TAG_ID_MAP = Object.freeze({
  tag_seafood: 'tag_shellfish'
});

/** Tag names & IDs removed from the dictionary and stripped cleanly on migration. */
const REMOVED_TAG_NAMES = new Set(['fermented', 'ready-to-eat']);
const REMOVED_TAG_IDS = new Set(['tag_fermented', 'tag_ready_to_eat']);

export function isRemovedTag(tag) {
  if (!tag || typeof tag !== 'object') return false;
  const name = typeof tag.name === 'string' ? tag.name.trim().toLowerCase() : '';
  const id = typeof tag.id === 'string' ? tag.id.trim().toLowerCase() : '';
  return REMOVED_TAG_NAMES.has(name) || REMOVED_TAG_IDS.has(id);
}

export function resolveCanonicalTagId(tagId) {
  if (typeof tagId !== 'string') return '';
  const trimmed = tagId.trim();
  if (!trimmed) return '';
  return LEGACY_TAG_ID_MAP[trimmed] || trimmed;
}

export const TAG_COLOR_PRESETS = Object.freeze([
  { id: 'orange', label: 'Orange', value: '#f28c28' },
  { id: 'crimson', label: 'Crimson red', value: '#e04856' },
  { id: 'scarlet', label: 'Scarlet red', value: '#f24432' },
  { id: 'coral', label: 'Coral red', value: '#f56f52' },
  { id: 'pink', label: 'Pink', value: '#f29cb8' },
  { id: 'white', label: 'White', value: '#f5f5f5' },
  { id: 'green', label: 'Green', value: '#4ea84f' },
  { id: 'pea-green', label: 'Pea green', value: '#7ec850' },
  { id: 'mint', label: 'Mint sage', value: '#a8d5a2' },
  { id: 'yellow-brown', label: 'Yellowish brown', value: '#c2923d' },
  { id: 'brown-yellow', label: 'Brownish yellow', value: '#e2bc42' },
  { id: 'brown', label: 'Brown', value: '#c47e49' },
  { id: 'light-brown', label: 'Light brown', value: '#d9b386' },
  { id: 'cyan', label: 'Sky cyan', value: '#4fc3e8' },
  { id: 'blue', label: 'Cool blue', value: '#6bb6e8' },
  { id: 'teal', label: 'Teal', value: '#62b5a4' },
  { id: 'purple', label: 'Soft purple', value: '#b586d6' },
  { id: 'silver', label: 'Silver', value: '#b8b8b8' }
]);

export const INITIAL_TAG_DICTIONARY = Object.freeze([
  // ── Food Identity Categories (12) ──
  Object.freeze({
    id: 'tag_fish',
    name: 'Fish',
    category: 'Food',
    icon: 'fish',
    color: '#f28c28',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_meat',
    name: 'Meat',
    category: 'Food',
    icon: 'meat',
    color: '#e04856',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_poultry',
    name: 'Poultry',
    category: 'Food',
    icon: 'poultry',
    color: '#f29cb8',
    secondaryColor: '#ffffff',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_eggs',
    name: 'Eggs',
    category: 'Food',
    icon: 'eggs',
    color: '#f5f5f5',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_dairy',
    name: 'Dairy',
    category: 'Food',
    icon: 'dairy',
    color: '#f5f5f5',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_fruit',
    name: 'Fruit',
    category: 'Food',
    icon: 'fruit',
    color: '#f24432',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_vegetables',
    name: 'Vegetables',
    category: 'Food',
    icon: 'vegetables',
    color: '#4ea84f',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_tubers',
    name: 'Tubers',
    category: 'Food',
    icon: 'tubers',
    color: '#c2923d',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_grains',
    name: 'Grains',
    category: 'Food',
    icon: 'grains',
    color: '#e2bc42',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_legumes',
    name: 'Legumes',
    category: 'Food',
    icon: 'legumes',
    color: '#b34252',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_nuts',
    name: 'Nuts',
    category: 'Food',
    icon: 'nuts',
    color: '#d9b386',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_shellfish',
    name: 'Shellfish',
    category: 'Food',
    icon: 'shellfish',
    color: '#f56f52',
    secondaryColor: '#ffffff',
    isBuiltIn: true
  }),

  // ── Additional Product Categories (8) ──
  Object.freeze({
    id: 'tag_protein_shakes',
    name: 'Protein Shakes',
    category: 'Product',
    icon: 'protein_shakes',
    color: '#e5e7eb',
    secondaryColor: '#3b8eea',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_protein_bars',
    name: 'Protein Bars',
    category: 'Product',
    icon: 'protein_bars',
    color: '#a36034',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_sweets',
    name: 'Sweets',
    category: 'Product',
    icon: 'sweets',
    color: '#d94fd6',
    secondaryColor: '#f5f5f5',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_snacks',
    name: 'Snacks',
    category: 'Product',
    icon: 'snacks',
    color: '#e0a856',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_drinks',
    name: 'Drinks',
    category: 'Product',
    icon: 'drinks',
    color: '#4fc3e8',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_sauces',
    name: 'Sauces / Condiments',
    category: 'Product',
    icon: 'sauces',
    color: '#e8382f',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_bread',
    name: 'Bread / Baked Goods',
    category: 'Product',
    icon: 'bread',
    color: '#d19b5a',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_ready_meals',
    name: 'Ready Meals',
    category: 'Product',
    icon: 'ready_meals',
    color: '#d9d2c5',
    isBuiltIn: true
  }),

  // ── Descriptive & Preparation Modifiers (13) ──
  Object.freeze({
    id: 'tag_dried',
    name: 'Dried',
    category: 'Modifier',
    icon: 'dried',
    color: '#b06b3c',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_smoked',
    name: 'Smoked',
    category: 'Modifier',
    icon: 'smoked',
    color: '#cf7366',
    secondaryColor: '#c8c8c8',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_fried',
    name: 'Fried',
    category: 'Modifier',
    icon: 'fried',
    color: '#f0c048',
    secondaryColor: '#b5bcc4',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_breaded',
    name: 'Breaded',
    category: 'Modifier',
    icon: 'breaded',
    color: '#deb068',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_baked',
    name: 'Baked',
    category: 'Modifier',
    icon: 'baked',
    color: '#cf9155',
    secondaryColor: '#dcdcdc',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_boiled',
    name: 'Boiled',
    category: 'Modifier',
    icon: 'boiled',
    color: '#9ec4db',
    secondaryColor: '#e2e8ed',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_canned',
    name: 'Canned',
    category: 'Modifier',
    icon: 'canned',
    color: '#b5bcc4',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_powdered',
    name: 'Powdered',
    category: 'Modifier',
    icon: 'powdered',
    color: '#eceae4',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_sweetened',
    name: 'Sweetened',
    category: 'Modifier',
    icon: 'sweetened',
    color: '#f5f5f5',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_unsweetened',
    name: 'Unsweetened',
    category: 'Modifier',
    icon: 'unsweetened',
    color: '#f5f5f5',
    secondaryColor: '#ef3b32',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_processed',
    name: 'Processed',
    category: 'Modifier',
    icon: 'processed',
    color: '#c7a98a',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_ultra_processed',
    name: 'Ultra-processed',
    category: 'Modifier',
    icon: 'ultra_processed',
    color: '#d9786c',
    isBuiltIn: true
  }),
  Object.freeze({
    id: 'tag_frozen',
    name: 'Frozen',
    category: 'Modifier',
    icon: 'frozen',
    color: '#8fd3f4',
    isBuiltIn: true
  })
]);

const BUILT_IN_BY_ID = new Map(INITIAL_TAG_DICTIONARY.map(t => [t.id, t]));
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Returns a fresh mutable copy of the seeded initial tag dictionary entries.
 */
export function createInitialTagDictionary() {
  return INITIAL_TAG_DICTIONARY.map(entry => ({ ...entry }));
}

/**
 * Generates a stable unique tag ID for custom tags.
 */
export function generateTagId(existingTags = []) {
  const existingIds = new Set(
    (Array.isArray(existingTags) ? existingTags : [])
      .map(t => (t && typeof t.id === 'string' ? t.id.trim() : ''))
      .filter(Boolean)
  );
  let id = '';
  let attempts = 0;
  do {
    const rand = Math.random().toString(36).slice(2, 8);
    const ts = Date.now().toString(36);
    id = `tag_c_${rand}_${ts}`;
    attempts++;
  } while (existingIds.has(id) && attempts < 1000);
  return id;
}

/**
 * Validates and normalizes a tag dictionary entry.
 * Automatically migrates legacy `tag_seafood` → `tag_shellfish` and drops removed tags (e.g. Fermented).
 */
export function normalizeTagEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (isRemovedTag(raw)) return null;

  const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!rawId) return null;

  const id = resolveCanonicalTagId(rawId);
  const builtIn = BUILT_IN_BY_ID.get(id);
  if (builtIn) {
    return { ...builtIn };
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;

  const category = (typeof raw.category === 'string' && raw.category.trim() !== '')
    ? raw.category.trim()
    : 'Custom';
  const rawIcon = typeof raw.icon === 'string' ? raw.icon.trim() : '';
  const icon = rawIcon === 'seafood'
    ? 'shellfish'
    : (TAG_ICON_KEYS.includes(rawIcon) ? rawIcon : 'custom');
  const color = (typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color.trim()))
    ? raw.color.trim().toLowerCase()
    : '#ececec';

  const normalized = {
    id,
    name,
    category,
    icon,
    color,
    isBuiltIn: false
  };

  const TWO_TONE_DEFAULTS = {
    shellfish: '#ffffff',
    poultry: '#ffffff',
    protein_shakes: '#3b8eea',
    sweets: '#f5f5f5',
    smoked: '#c8c8c8',
    fried: '#b5bcc4',
    baked: '#dcdcdc',
    boiled: '#e2e8ed',
    unsweetened: '#ef3b32'
  };
  if (Object.prototype.hasOwnProperty.call(TWO_TONE_DEFAULTS, icon)) {
    const sec = (typeof raw.secondaryColor === 'string' && HEX_COLOR_RE.test(raw.secondaryColor.trim()))
      ? raw.secondaryColor.trim().toLowerCase()
      : TWO_TONE_DEFAULTS[icon];
    normalized.secondaryColor = sec;
  } else if (typeof raw.secondaryColor === 'string' && HEX_COLOR_RE.test(raw.secondaryColor.trim())) {
    normalized.secondaryColor = raw.secondaryColor.trim().toLowerCase();
  }

  return normalized;
}

/**
 * Merges a persisted or imported tag dictionary with the initial seeded tags
 * without ever duplicating built-in or custom entries.
 * Migrates `tag_seafood` → `tag_shellfish` and removes obsolete `Fermented` entries.
 */
export function mergeTagDictionary(savedTags) {
  const merged = createInitialTagDictionary();
  const seenIds = new Set(merged.map(t => t.id));

  if (!Array.isArray(savedTags)) {
    return merged;
  }

  for (const raw of savedTags) {
    const entry = normalizeTagEntry(raw);
    if (!entry) continue;
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    merged.push(entry);
  }

  return merged;
}

/**
 * Deduplicates, migrates legacy IDs (`tag_seafood` → `tag_shellfish`), and normalizes
 * an ingredient's tagIds array. Optionally filters against a known tag dictionary.
 */
export function normalizeTagIds(rawTagIds, dictionary = null) {
  if (!Array.isArray(rawTagIds)) return [];
  const validIds = Array.isArray(dictionary)
    ? new Set(dictionary.map(t => t?.id).filter(id => typeof id === 'string' && id.trim() !== ''))
    : null;
  const seen = new Set();
  const result = [];
  for (const rawId of rawTagIds) {
    const id = resolveCanonicalTagId(rawId);
    if (!id || seen.has(id)) continue;
    if (validIds && !validIds.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Resolves valid tag objects assigned to an ingredient in assignment order.
 * Legacy `tag_seafood` IDs resolve cleanly to `tag_shellfish`; missing/removed IDs are skipped.
 */
export function resolveIngredientTags(ingredient, dictionary = []) {
  if (!ingredient || !Array.isArray(ingredient.tagIds) || ingredient.tagIds.length === 0) {
    return [];
  }
  const byId = new Map();
  if (Array.isArray(dictionary)) {
    for (const tag of dictionary) {
      if (tag && typeof tag.id === 'string' && !isRemovedTag(tag)) {
        byId.set(tag.id, tag);
      }
    }
  }
  const seen = new Set();
  const resolved = [];
  for (const rawId of ingredient.tagIds) {
    const id = resolveCanonicalTagId(rawId);
    if (!id || seen.has(id)) continue;
    const found = byId.get(id);
    if (!found) continue;
    seen.add(id);
    resolved.push(found);
  }
  return resolved;
}

/**
 * Searches the tag dictionary by name or category (case-insensitive).
 */
export function searchTags(dictionary = [], query = '') {
  const list = Array.isArray(dictionary) ? dictionary : [];
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!q) return [...list];
  return list.filter(tag => {
    const name = (tag?.name || '').toLowerCase();
    const cat = (tag?.category || '').toLowerCase();
    return name.includes(q) || cat.includes(q);
  });
}

/**
 * Assigns a tag ID to an ingredient, preventing duplicate assignments.
 * Does not mutate or validate nutritional/solver properties.
 */
export function assignTagToIngredient(ingredient, tagId, dictionary = []) {
  if (!ingredient || typeof ingredient !== 'object') {
    return { changed: false, error: 'Invalid ingredient.' };
  }
  const id = resolveCanonicalTagId(tagId);
  if (!id) {
    return { changed: false, error: 'Invalid tag ID.' };
  }
  const exists = Array.isArray(dictionary) && dictionary.some(t => t && t.id === id && !isRemovedTag(t));
  if (!exists) {
    return { changed: false, error: 'Tag does not exist in dictionary.' };
  }
  const current = normalizeTagIds(ingredient.tagIds);
  if (current.includes(id)) {
    ingredient.tagIds = current;
    return { changed: false, tagIds: current };
  }
  ingredient.tagIds = [...current, id];
  return { changed: true, tagIds: ingredient.tagIds };
}

/**
 * Removes a tag assignment from an ingredient without deleting the tag
 * from the dictionary or deleting the ingredient itself.
 */
export function removeTagFromIngredient(ingredient, tagId) {
  if (!ingredient || typeof ingredient !== 'object') {
    return { changed: false, tagIds: [] };
  }
  const id = resolveCanonicalTagId(tagId);
  const current = normalizeTagIds(ingredient.tagIds);
  const next = current.filter(existingId => existingId !== id);
  const changed = next.length !== current.length;
  ingredient.tagIds = next;
  return { changed, tagIds: next };
}

/**
 * Validates and appends a new custom tag to the dictionary.
 */
export function createCustomTag(dictionary, { name = '', category = 'Custom', icon = 'custom', color = '#ececec', secondaryColor = null } = {}) {
  if (!Array.isArray(dictionary)) {
    return { error: 'Tag dictionary is invalid.' };
  }
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName) {
    return { error: 'Tag name is required.' };
  }
  if (trimmedName.length > 36) {
    return { error: 'Tag name must be 36 characters or fewer.' };
  }
  const lower = trimmedName.toLowerCase();
  if (REMOVED_TAG_NAMES.has(lower)) {
    return { error: `Tag "${trimmedName}" is not supported.` };
  }
  const duplicate = dictionary.find(t => t && typeof t.name === 'string' && t.name.trim().toLowerCase() === lower);
  if (duplicate) {
    return { error: `A tag named "${duplicate.name}" already exists.`, existing: duplicate };
  }

  const trimmedCat = typeof category === 'string' && category.trim() !== ''
    ? category.trim().slice(0, 32)
    : 'Custom';
  const rawIcon = typeof icon === 'string' ? icon.trim() : '';
  const resolvedIcon = rawIcon === 'seafood'
    ? 'shellfish'
    : (TAG_ICON_KEYS.includes(rawIcon) ? rawIcon : 'custom');
  const resolvedColor = (typeof color === 'string' && HEX_COLOR_RE.test(color.trim()))
    ? color.trim().toLowerCase()
    : '#ececec';

  const entry = {
    id: generateTagId(dictionary),
    name: trimmedName,
    category: trimmedCat,
    icon: resolvedIcon,
    color: resolvedColor,
    isBuiltIn: false
  };

  const TWO_TONE_DEFAULTS = {
    shellfish: '#ffffff',
    poultry: '#ffffff',
    protein_shakes: '#3b8eea',
    sweets: '#f5f5f5',
    smoked: '#c8c8c8',
    fried: '#b5bcc4',
    baked: '#dcdcdc',
    boiled: '#e2e8ed',
    unsweetened: '#ef3b32'
  };
  if (Object.prototype.hasOwnProperty.call(TWO_TONE_DEFAULTS, resolvedIcon)) {
    entry.secondaryColor = (typeof secondaryColor === 'string' && HEX_COLOR_RE.test(secondaryColor.trim()))
      ? secondaryColor.trim().toLowerCase()
      : TWO_TONE_DEFAULTS[resolvedIcon];
  }

  dictionary.push(entry);
  return { tag: entry };
}

/**
 * Deletes a custom tag from the dictionary and removes its associations
 * from every ingredient record safely. Built-in tags cannot be deleted.
 */
export function deleteCustomTag(dictionary, ingredients, tagId) {
  if (!Array.isArray(dictionary)) {
    return { deleted: false, error: 'Tag dictionary is invalid.', removedCount: 0 };
  }
  const id = resolveCanonicalTagId(tagId);
  const idx = dictionary.findIndex(t => t && t.id === id);
  if (idx === -1) {
    return { deleted: false, error: 'Tag not found.', removedCount: 0 };
  }
  const target = dictionary[idx];
  if (target.isBuiltIn || BUILT_IN_BY_ID.has(target.id)) {
    return { deleted: false, error: 'Built-in tags cannot be deleted.', removedCount: 0 };
  }

  dictionary.splice(idx, 1);

  let removedCount = 0;
  if (Array.isArray(ingredients)) {
    for (const ing of ingredients) {
      if (!ing || !Array.isArray(ing.tagIds)) continue;
      const before = ing.tagIds.length;
      const next = normalizeTagIds(ing.tagIds).filter(tid => tid !== id);
      if (next.length !== before) {
        ing.tagIds = next;
        removedCount++;
      }
    }
  }

  return { deleted: true, tag: target, removedCount };
}

/**
 * Counts how many ingredients currently reference a given tag ID.
 */
export function countIngredientsWithTag(ingredients, tagId) {
  if (!Array.isArray(ingredients) || typeof tagId !== 'string' || !tagId.trim()) return 0;
  const id = resolveCanonicalTagId(tagId);
  let count = 0;
  for (const ing of ingredients) {
    if (ing && Array.isArray(ing.tagIds) && ing.tagIds.some(tid => resolveCanonicalTagId(tid) === id)) {
      count++;
    }
  }
  return count;
}

/**
 * Deduplicates, migrates legacy IDs (`tag_seafood` → `tag_shellfish`), and strips
 * dangling/removed tag IDs across all ingredients against the dictionary.
 * Leaves ingredients whose `tagIds` property was intentionally omitted untouched
 * unless `ensureArray` is true.
 */
export function sanitizeAllIngredientTags(ingredients, dictionary, { ensureArray = false } = {}) {
  if (!Array.isArray(ingredients)) return false;
  let changed = false;
  for (const ing of ingredients) {
    if (!ing || typeof ing !== 'object') continue;
    const hasProp = Object.prototype.hasOwnProperty.call(ing, 'tagIds') && ing.tagIds !== undefined;
    if (!hasProp && !ensureArray) continue;
    const prev = Array.isArray(ing.tagIds) ? ing.tagIds : null;
    const next = normalizeTagIds(prev, dictionary);
    if (!prev || prev.length !== next.length || prev.some((v, idx) => v !== next[idx])) {
      ing.tagIds = next;
      changed = true;
    }
  }
  return changed;
}

// ── Tag Families & Search / Filter Logic ────────────────────

const BUILT_IN_FAMILY_ORDER = Object.freeze(['Food', 'Product', 'Modifier']);
const FAMILY_LABELS = Object.freeze({
  Food: 'Food identity',
  Product: 'Product categories',
  Modifier: 'Preparation & modifiers'
});

/**
 * Returns the canonical family key for a tag entry derived directly from its metadata.
 */
export function getTagFamilyKey(tag) {
  if (!tag || typeof tag !== 'object') return 'Custom';
  const cat = typeof tag.category === 'string' ? tag.category.trim() : '';
  if (BUILT_IN_FAMILY_ORDER.includes(cat)) return cat;
  return cat || 'Custom';
}

/**
 * Returns the user-facing heading for a tag family key.
 */
export function getTagFamilyLabel(familyKey) {
  return FAMILY_LABELS[familyKey] || familyKey || 'Custom';
}

/**
 * Groups the tag dictionary into ordered families using the dictionary itself
 * as the single source of truth.
 *
 * @param {Array} dictionary
 * @returns {Array<{ key: string, label: string, tags: Array }>}
 */
export function groupTagsByFamily(dictionary = []) {
  const list = Array.isArray(dictionary) ? dictionary : [];
  const buckets = new Map();

  for (const tag of list) {
    if (!tag || typeof tag !== 'object' || isRemovedTag(tag)) continue;
    const key = getTagFamilyKey(tag);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(tag);
  }

  const orderedKeys = [];
  for (const k of BUILT_IN_FAMILY_ORDER) {
    if (buckets.has(k)) orderedKeys.push(k);
  }
  for (const k of buckets.keys()) {
    if (!orderedKeys.includes(k)) orderedKeys.push(k);
  }

  return orderedKeys.map(key => ({
    key,
    label: getTagFamilyLabel(key),
    tags: buckets.get(key)
  }));
}

/**
 * Normalizes persisted ingredient filter selections (migrates legacy IDs, removes
 * deleted/unknown tag IDs when a dictionary is supplied, and deduplicates).
 */
export function normalizeIngredientFilters(raw, dictionary = null) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const query = typeof src.query === 'string' ? src.query : '';
  const selectedTagIds = normalizeTagIds(src.selectedTagIds, dictionary);
  return { query, selectedTagIds };
}

/**
 * Groups selected tag IDs by their tag family key.
 * @returns {Map<string, Set<string>>}
 */
export function groupSelectedTagsByFamily(selectedTagIds = [], dictionary = []) {
  const byId = new Map();
  if (Array.isArray(dictionary)) {
    for (const tag of dictionary) {
      if (tag && typeof tag.id === 'string' && !isRemovedTag(tag)) {
        byId.set(tag.id, tag);
      }
    }
  }
  const activeByFamily = new Map();
  for (const rawId of normalizeTagIds(selectedTagIds)) {
    const tag = byId.get(rawId);
    if (!tag) continue;
    const familyKey = getTagFamilyKey(tag);
    if (!activeByFamily.has(familyKey)) activeByFamily.set(familyKey, new Set());
    activeByFamily.get(familyKey).add(tag.id);
  }
  return activeByFamily;
}

/**
 * Checks whether a single ingredient satisfies the active query + tag filters.
 * Semantics:
 * - Multiple selected tags within the same family use OR logic.
 * - Selections across different families use AND logic.
 * - Text search combines with selected tag filters using AND logic.
 */
export function matchesIngredientFilters(ingredient, filters = {}, dictionary = []) {
  if (!ingredient || typeof ingredient !== 'object') return false;
  const query = typeof filters?.query === 'string' ? filters.query.trim().toLowerCase() : '';
  if (query !== '') {
    const name = typeof ingredient.name === 'string' ? ingredient.name.toLowerCase() : '';
    if (!name.includes(query)) return false;
  }

  const activeByFamily = filters?._activeByFamily instanceof Map
    ? filters._activeByFamily
    : groupSelectedTagsByFamily(filters?.selectedTagIds, dictionary);

  if (activeByFamily.size === 0) return true;

  const ingTagSet = new Set(normalizeTagIds(ingredient.tagIds));
  for (const familySet of activeByFamily.values()) {
    let matchedInFamily = false;
    for (const tagId of familySet) {
      if (ingTagSet.has(tagId)) {
        matchedInFamily = true;
        break;
      }
    }
    if (!matchedInFamily) return false;
  }
  return true;
}

/**
 * Filters an ingredients array using text search + grouped tag OR/AND logic.
 */
export function filterIngredients(ingredients = [], filters = {}, dictionary = []) {
  const list = Array.isArray(ingredients) ? ingredients : [];
  const activeByFamily = groupSelectedTagsByFamily(filters?.selectedTagIds, dictionary);
  const compiled = {
    query: typeof filters?.query === 'string' ? filters.query : '',
    selectedTagIds: normalizeTagIds(filters?.selectedTagIds, dictionary),
    _activeByFamily: activeByFamily
  };

  const matchIndices = [];
  const matches = [];
  for (let i = 0; i < list.length; i++) {
    if (matchesIngredientFilters(list[i], compiled, dictionary)) {
      matchIndices.push(i);
      matches.push(list[i]);
    }
  }

  return {
    matches,
    matchIndices,
    count: matches.length,
    total: list.length,
    activeFamilyCount: activeByFamily.size,
    activeByFamily
  };
}

/**
 * Toggles a single tag ID in a selectedTagIds array.
 */
export function toggleFilterTagId(selectedTagIds = [], tagId) {
  const id = resolveCanonicalTagId(tagId);
  if (!id) return normalizeTagIds(selectedTagIds);
  const current = normalizeTagIds(selectedTagIds);
  if (current.includes(id)) {
    return current.filter(existing => existing !== id);
  }
  return [...current, id];
}

/**
 * Clears all selected tag IDs belonging to a single family without touching other families.
 */
export function clearFilterFamily(selectedTagIds = [], familyKey, dictionary = []) {
  const byId = new Map();
  if (Array.isArray(dictionary)) {
    for (const tag of dictionary) {
      if (tag && typeof tag.id === 'string') byId.set(tag.id, tag);
    }
  }
  return normalizeTagIds(selectedTagIds).filter(id => {
    const tag = byId.get(id);
    if (!tag) return false;
    return getTagFamilyKey(tag) !== familyKey;
  });
}

/**
 * Merges an imported tag dictionary and ingredient list with existing state losslessly:
 * - Preserves built-in tags and existing custom tags (no duplicates).
 * - Restores imported custom tags preserving stable IDs, names, categories, icons, and colors.
 * - Distinguishes:
 *   1) omitted `tagIds` on an imported ingredient (preserves existing ingredient's tagIds if matched; otherwise leaves `tagIds` absent!)
 *   2) explicit empty `tagIds: []` (stays explicitly untagged `[]`)
 *   3) explicit populated `tagIds: [...]` (migrates legacy IDs, deduplicates, reports unknown IDs explicitly!)
 */
export function mergeImportedTags(existingTags, importedTags) {
  const merged = mergeTagDictionary(existingTags);
  const indexById = new Map(merged.map((t, i) => [t.id, i]));
  const removedInImport = [];

  if (Array.isArray(importedTags)) {
    for (const raw of importedTags) {
      if (isRemovedTag(raw)) {
        removedInImport.push({
          id: raw?.id || null,
          name: raw?.name || null
        });
        continue;
      }
      const entry = normalizeTagEntry(raw);
      if (!entry) continue;
      if (indexById.has(entry.id)) {
        const idx = indexById.get(entry.id);
        // Preserve built-in canonical entries; update custom tag metadata if re-imported by stable ID.
        if (!merged[idx].isBuiltIn && !entry.isBuiltIn) {
          merged[idx] = entry;
        }
      } else {
        indexById.set(entry.id, merged.length);
        merged.push(entry);
      }
    }
  }

  return { tags: merged, removedInImport };
}

/**
 * Resolves imported ingredient `tagIds` safely while preserving state distinctions
 * and explicitly reporting unknown or removed tag references.
 */
export function resolveImportedIngredientTagState(rawIng, existingIng, dictionary) {
  const validIds = new Set(
    (Array.isArray(dictionary) ? dictionary : [])
      .map(t => t?.id)
      .filter(id => typeof id === 'string' && id.trim() !== '')
  );
  const hasExplicitTagIds = Boolean(
    rawIng && typeof rawIng === 'object' &&
    Object.prototype.hasOwnProperty.call(rawIng, 'tagIds') &&
    rawIng.tagIds !== undefined
  );

  if (!hasExplicitTagIds) {
    if (existingIng && Object.prototype.hasOwnProperty.call(existingIng, 'tagIds') && Array.isArray(existingIng.tagIds)) {
      return {
        hasTagIds: true,
        tagIds: normalizeTagIds(existingIng.tagIds, dictionary),
        unknownTagIds: [],
        removedTagIds: [],
        preservedFromExisting: true,
        omitted: true
      };
    }
    return {
      hasTagIds: false,
      tagIds: undefined,
      unknownTagIds: [],
      removedTagIds: [],
      preservedFromExisting: false,
      omitted: true
    };
  }

  const normalizedAll = normalizeTagIds(rawIng.tagIds);
  const valid = [];
  const unknownTagIds = [];
  const removedTagIds = [];

  for (const id of normalizedAll) {
    if (REMOVED_TAG_IDS.has(id.toLowerCase())) {
      removedTagIds.push(id);
    } else if (validIds.has(id)) {
      valid.push(id);
    } else {
      unknownTagIds.push(id);
    }
  }

  return {
    hasTagIds: true,
    tagIds: valid,
    unknownTagIds,
    removedTagIds,
    preservedFromExisting: false,
    omitted: false
  };
}
