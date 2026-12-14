/**
 * Semantic HTML mathematical notation formatter.
 * Converts mathematical variable names, subscripts, superscripts, Greek letters,
 * operators, and fractions into clean, readable HTML without literal underscores.
 */

function escapeMathText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const GREEK_BASE_MAP = Object.freeze({
  sigma: 'σ',
  Delta: 'Δ',
  delta: 'δ',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  lambda: 'λ',
  mu: 'μ',
  tau: 'τ',
  eps: 'ε',
});

const SUBSCRIPT_TOKEN_ALIASES = Object.freeze({
  weight_goal_rate: { base: 'weight', sub: 'goal rate', isVar: false },
  kcal_remaining: { base: 'kcal', sub: 'remaining', isVar: false },
  P_total: { base: 'P', sub: 'total', isVar: true },
  sigma_weight: { base: 'σ', sub: 'weight', isVar: false },
  total_carbs: { base: 'carbs', sub: 'total', isVar: false },
  dietary_fiber: { base: 'fiber', sub: 'dietary', isVar: false },
  total_fat: { base: 'fat', sub: 'total', isVar: false },
  saturated_fat: { base: 'fat', sub: 'saturated', isVar: false },
  protein_per_base_serving: { base: 'protein', sub: 'base serv', isVar: false },
  not_pref: { base: 'n', sub: 'non-pref', isVar: true },
  s_recommended: { base: 's', sub: 'rec', isVar: true },
  s_current: { base: 's', sub: 'curr', isVar: true },
  J_LP_star: { base: 'J', sub: 'LP', sup: '*', isVar: true },
});

/**
 * Render a stacked mathematical fraction.
 * @param {string} numeratorHtml
 * @param {string} denominatorHtml
 * @returns {string}
 */
export function mathFrac(numeratorHtml, denominatorHtml) {
  return `<span class="math-frac"><span class="math-num">${numeratorHtml}</span><span class="math-den">${denominatorHtml}</span></span>`;
}

/**
 * Render a mathematical variable with optional subscript and superscript.
 * @param {string} base
 * @param {string|null} [sub]
 * @param {string|null} [sup]
 * @param {boolean} [italicBase=true]
 * @returns {string}
 */
export function mathSymbol(base, sub = null, sup = null, italicBase = true) {
  const safeBase = escapeMathText(base);
  const mappedBase = GREEK_BASE_MAP[safeBase] || safeBase;
  const shouldItalic = italicBase && mappedBase.length <= 3 && /^[A-Za-z]+$/.test(mappedBase);
  let out = shouldItalic ? `<var>${mappedBase}</var>` : mappedBase;
  if (sub) out += `<sub>${escapeMathText(sub)}</sub>`;
  if (sup) out += `<sup>${escapeMathText(sup)}</sup>`;
  return out;
}

/**
 * Convert an underscore/ASCII mathematical expression into rich semantic HTML.
 * Wraps the result in <span class="math-expr">...</span>.
 *
 * @param {string} expr
 * @returns {string}
 */
export function formatMathHtml(expr) {
  if (expr === null || expr === undefined) return '';
  let text = escapeMathText(expr);

  // Normalize common mathematical keywords and operators
  text = text
    .replace(/\bDelta\s+J_max\b/g, 'ΔJ_max')
    .replace(/\bDelta\s+/g, 'Δ')
    .replace(/\bSigma\b/g, 'Σ')
    .replace(/Sum_([A-Za-z0-9]+)/g, 'Σ<sub>$1</sub>')
    .replace(/\*/g, '∗')
    .replace(/>=/g, '≥')
    .replace(/<=/g, '≤')
    .replace(/!=/g, '≠')
    .replace(/\s-\s/g, ' − ');

  // Replace known multi-part identifiers first, then general base_sub(*|sup) tokens
  text = text.replace(/\b([A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+)(∗|\^[A-Za-z0-9]+)?\b/g, (full, token, supPart) => {
    const alias = SUBSCRIPT_TOKEN_ALIASES[token];
    const cleanSup = supPart ? supPart.replace(/^\^/, '').replace(/∗/g, '*') : null;
    if (alias) {
      return mathSymbol(alias.base, alias.sub, cleanSup || alias.sup || null, alias.isVar);
    }
    const idx = token.indexOf('_');
    const rawBase = token.slice(0, idx);
    const rawSub = token.slice(idx + 1).replace(/_/g, ' ');
    const mappedBase = GREEK_BASE_MAP[rawBase] || rawBase;
    const isSingleLetterVar = mappedBase.length <= 3 && /^[A-Za-z]+$/.test(mappedBase);
    return mathSymbol(mappedBase, rawSub, cleanSup, isSingleLetterVar);
  });

  // Replace remaining standalone ∗ superscripts like J_LP∗ already handled or trailing ^n
  text = text.replace(/([A-Za-z0-9⟩>])∗/g, '$1<sup>*</sup>');
  text = text.replace(/([A-Za-z0-9⟩>])\^([A-Za-z0-9*+-]+)/g, '$1<sup>$2</sup>');

  // Replace remaining multiplication operator ∗ surrounded by spaces
  text = text.replace(/\s∗\s/g, ' × ');

  return `<span class="math-expr">${text}</span>`;
}

/**
 * Convert an underscore/ASCII mathematical expression into clean Unicode plain text
 * (for aria labels, titles, or non-HTML contexts).
 *
 * @param {string} expr
 * @returns {string}
 */
export function formatMathPlain(expr) {
  if (expr === null || expr === undefined) return '';
  return String(expr)
    .replace(/\bDelta\s+/g, 'Δ')
    .replace(/\bsigma_/g, 'σ_')
    .replace(/\bSum_([A-Za-z0-9]+)/g, 'Σ_$1')
    .replace(/>=/g, '≥')
    .replace(/<=/g, '≤')
    .replace(/!=/g, '≠')
    .replace(/\s-\s/g, ' − ');
}
