// ══════════════════════════════════════════
// DEVIATION COLOR — Continuous Perceptual OKLCH Mapping
// ══════════════════════════════════════════
// Pure presentation module. No DOM, clock, or I/O dependencies.
// Completely independent of severity classification thresholds
// (does NOT import or reference severityConfig.js / 3% / 7% / 15%).
//
// Scaling model:
//   t(|p|) = 1 - exp(-|p| / scalePercent)
// where scalePercent is a configurable presentation parameter (default: 12).
// - Smooth (C^inf), strictly increasing in |p|, symmetric in +p and -p.
// - t(0) = 0 (strictly neutral gray, chroma = 0).
// - Approaches t = 1 asymptotically (muted red) without abrupt buckets.
//
// Color interpolation (OKLCH):
//   L(t) = baseLightness + midLightnessLift * sin(pi * t) - endLightnessDrop * t
//   C(t) = maxChroma * t^chromaExponent
//   h(t) = startHueDeg + (endHueDeg - startHueDeg) * t
// Sweeps smoothly along the warm yellow -> orange -> red arc (100 deg -> 24 deg)
// while keeping chroma = 0 at zero deviation and all colors inside sRGB gamut
// with >= 6:1 contrast against the app's dark background (#0c0c0e).

export const DEFAULT_DEVIATION_COLOR_CONFIG = Object.freeze({
  // Exponential saturation scale (percentage points where t ~= 0.632).
  // Deliberately decoupled from severity-classification thresholds (3/7/15%).
  scalePercent: 12,
  // Neutral gray lightness at t = 0 (matches muted dark-UI contrast band).
  baseLightness: 0.69,
  // Gentle lightness lift in the yellow/orange mid-band for legibility on dark bg.
  midLightnessLift: 0.08,
  // Slight lightness drop toward the red endpoint to preserve muted weight.
  endLightnessDrop: 0.02,
  // Maximum chroma at saturation (kept muted to match app palette).
  maxChroma: 0.135,
  // Exponent < 1 gently accelerates chroma pickup near small non-zero values
  // while keeping chroma strictly 0 at t = 0.
  chromaExponent: 0.65,
  // Warm hue sweep: yellow (100 deg) -> orange (~57 deg) -> muted red (24 deg).
  startHueDeg: 100,
  endHueDeg: 24,
  // Distinct neutral color for missing/unavailable values (never red).
  unavailableColor: Object.freeze({
    L: 0.54,
    C: 0.01,
    h: 265,
    oklch: 'oklch(0.540 0.010 265.0)',
    hex: '#6d707a'
  }),
  // Distinct non-red neutral slate color for gated/in-progress states.
  inProgressColor: Object.freeze({
    L: 0.66,
    C: 0.045,
    h: 240,
    oklch: 'oklch(0.660 0.045 240.0)',
    hex: '#7e98ad'
  })
});

const ZERO_EPS = 1e-9;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function linearToSrgbChannel(c) {
  const cl = clamp01(c);
  return cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
}

/**
 * Converts an OKLCH color (L in [0,1], C >= 0, hDeg in degrees) to sRGB hex
 * and reports whether the unclipped linear RGB lies within the sRGB gamut.
 *
 * @param {number} L
 * @param {number} C
 * @param {number} hDeg
 * @returns {{ r: number, g: number, b: number, hex: string, inGamut: boolean }}
 */
export function oklchToSrgb(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  const inGamut = rLin >= 0 && rLin <= 1 && gLin >= 0 && gLin <= 1 && bLin >= 0 && bLin <= 1;

  const r = Math.round(linearToSrgbChannel(rLin) * 255);
  const g = Math.round(linearToSrgbChannel(gLin) * 255);
  const bl = Math.round(linearToSrgbChannel(bLin) * 255);
  const hex = `#${[r, g, bl].map(x => x.toString(16).padStart(2, '0')).join('')}`;

  return { r, g, b: bl, hex, inGamut };
}

/**
 * Computes WCAG relative luminance from an sRGB hex string.
 */
export function getRelativeLuminance(hex) {
  const clean = String(hex).replace('#', '');
  const channels = [0, 2, 4].map(idx => {
    const v = parseInt(clean.slice(idx, idx + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/**
 * Computes WCAG contrast ratio between two sRGB hex strings.
 */
export function getContrastRatio(hexA, hexB) {
  const l1 = getRelativeLuminance(hexA);
  const l2 = getRelativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Maps a signed normalized percentage deviation to a continuous OKLCH color.
 * Color depends strictly on |violationPercent|; positive and negative values
 * of equal magnitude always produce identical colors.
 *
 * @param {number|null|undefined} violationPercent - Signed normalized percentage deviation.
 * @param {object} [options={}]
 * @param {boolean} [options.unavailable=false] - Force distinct neutral unavailable color.
 * @param {boolean} [options.inProgress=false] - Force distinct non-red in-progress color.
 * @param {object} [options.config=DEFAULT_DEVIATION_COLOR_CONFIG] - Optional tuning overrides.
 * @returns {{
 *   t: number|null,
 *   L: number,
 *   C: number,
 *   h: number,
 *   oklch: string,
 *   hex: string,
 *   inGamut: boolean,
 *   state: 'neutral'|'gradient'|'unavailable'|'in_progress'
 * }}
 */
export function getDeviationColor(violationPercent, options = {}) {
  const cfg = {
    ...DEFAULT_DEVIATION_COLOR_CONFIG,
    ...(options.config && typeof options.config === 'object' ? options.config : {})
  };

  if (options.unavailable || typeof violationPercent !== 'number' || !Number.isFinite(violationPercent)) {
    const u = cfg.unavailableColor;
    return { t: null, L: u.L, C: u.C, h: u.h, oklch: u.oklch, hex: u.hex, inGamut: true, state: 'unavailable' };
  }

  if (options.inProgress) {
    const ip = cfg.inProgressColor;
    return { t: null, L: ip.L, C: ip.C, h: ip.h, oklch: ip.oklch, hex: ip.hex, inGamut: true, state: 'in_progress' };
  }

  const scale = typeof cfg.scalePercent === 'number' && Number.isFinite(cfg.scalePercent) && cfg.scalePercent > 0
    ? cfg.scalePercent
    : DEFAULT_DEVIATION_COLOR_CONFIG.scalePercent;

  const absPct = Math.abs(violationPercent);
  const t = absPct <= ZERO_EPS ? 0 : 1 - Math.exp(-absPct / scale);

  const L = cfg.baseLightness + cfg.midLightnessLift * Math.sin(Math.PI * t) - cfg.endLightnessDrop * t;
  const C = t === 0 ? 0 : cfg.maxChroma * Math.pow(t, cfg.chromaExponent);
  const h = cfg.startHueDeg + (cfg.endHueDeg - cfg.startHueDeg) * t;

  const oklch = `oklch(${L.toFixed(3)} ${C.toFixed(3)} ${h.toFixed(1)})`;
  const srgb = oklchToSrgb(L, C, h);

  return {
    t,
    L,
    C,
    h,
    oklch,
    hex: srgb.hex,
    inGamut: srgb.inGamut,
    state: t === 0 ? 'neutral' : 'gradient'
  };
}

/**
 * Formats a normalized percentage deviation with preserved sign ('+' or Unicode '−').
 * Values that round to 0.0% display cleanly as '0.0%' (no sign).
 * Missing/non-finite values return '—'.
 *
 * @param {number|null|undefined} violationPercent
 * @param {number} [decimals=1]
 * @returns {string}
 */
export function formatSignedDeviationPercent(violationPercent, decimals = 1) {
  if (typeof violationPercent !== 'number' || !Number.isFinite(violationPercent)) {
    return '—';
  }
  const fixed = Math.abs(violationPercent).toFixed(decimals);
  if (parseFloat(fixed) === 0) {
    return `${fixed}%`;
  }
  return violationPercent > 0 ? `+${fixed}%` : `−${fixed}%`;
}
