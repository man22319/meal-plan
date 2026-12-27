// ══════════════════════════════════════════
// ENVIRONMENT & PWA DIAGNOSTICS
// Runtime viewport, safe-area, display-mode, and iOS metadata capture
// for the existing Solver Calculation Debug Log (#solver-debug-log).
// ══════════════════════════════════════════

const DISPLAY_MODES = [
  'fullscreen',
  'standalone',
  'minimal-ui',
  'window-controls-overlay',
  'browser'
];

const ORIENTATION_SETTLE_MS = 150;

function getDefaultEnv() {
  const win = typeof window !== 'undefined' ? window : null;
  const doc = typeof document !== 'undefined' ? document : null;
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  return {
    window: win,
    document: doc,
    navigator: nav,
    screen: win?.screen ?? null,
    getComputedStyle: typeof getComputedStyle === 'function'
      ? getComputedStyle
      : (typeof win?.getComputedStyle === 'function' ? win.getComputedStyle.bind(win) : null)
  };
}

function toFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatNumber(value) {
  const num = toFiniteNumber(value);
  if (num === null) return null;
  if (Number.isInteger(num)) return String(num);
  return String(Number(num.toFixed(2)));
}

function formatCssPx(value) {
  const formatted = formatNumber(value);
  return formatted === null ? 'unavailable' : `${formatted} CSS px`;
}

function formatDimensionPair(width, height) {
  if (toFiniteNumber(width) === null && toFiniteNumber(height) === null) {
    return 'unavailable';
  }
  return `${formatCssPx(width)} × ${formatCssPx(height)}`;
}

function parsePxValue(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(-?\d+(?:\.\d+)?)px$/i);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatLocalTime(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'unavailable';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function detectDisplayMode(win) {
  if (!win || typeof win.matchMedia !== 'function') return null;
  for (const mode of DISPLAY_MODES) {
    try {
      const mql = win.matchMedia(`(display-mode: ${mode})`);
      if (mql && mql.matches) return mode;
    } catch {
      return null;
    }
  }
  return 'unknown';
}

export function detectIosVersion(userAgent) {
  if (typeof userAgent !== 'string' || !userAgent.trim()) {
    return { version: null, source: null };
  }

  // Matches iPhone, iPad, and iPod OS tokens (including CriOS, FxiOS, EdgiOS, and WebKit PWA UAs)
  const cpuMatch = userAgent.match(/\bCPU(?: iPhone)? OS (\d+)[._](\d+)(?:[._](\d+))? like Mac OS X\b/i);
  if (cpuMatch) {
    const parts = [cpuMatch[1], cpuMatch[2], cpuMatch[3]].filter(Boolean);
    return { version: parts.join('.'), source: 'UA' };
  }

  const deviceMatch = userAgent.match(/\b(?:iPhone|iPad|iPod)[^)]*?\bOS (\d+)[._](\d+)(?:[._](\d+))?\b/i);
  if (deviceMatch) {
    const parts = [deviceMatch[1], deviceMatch[2], deviceMatch[3]].filter(Boolean);
    return { version: parts.join('.'), source: 'UA' };
  }

  return { version: null, source: null };
}

export function measureSafeAreaInsets(env = getDefaultEnv()) {
  const unavailable = {
    supported: false,
    top: null,
    right: null,
    bottom: null,
    left: null
  };

  const win = env?.window;
  const doc = env?.document;
  const readStyle = env?.getComputedStyle;
  if (!doc || !doc.body || typeof doc.createElement !== 'function' || typeof readStyle !== 'function') {
    return { ...unavailable, supported: null };
  }

  if (typeof win?.CSS?.supports === 'function') {
    try {
      if (!win.CSS.supports('padding-top', 'env(safe-area-inset-top)')) {
        return unavailable;
      }
    } catch {
      // Proceed to probe measurement below
    }
  }

  const probe = doc.createElement('div');
  probe.setAttribute?.('aria-hidden', 'true');
  probe.style.cssText = [
    'position:fixed',
    'top:0',
    'left:0',
    'width:0',
    'height:0',
    'margin:0',
    'border:0',
    'visibility:hidden',
    'pointer-events:none',
    'overflow:hidden',
    'padding-top:env(safe-area-inset-top, 0px)',
    'padding-right:env(safe-area-inset-right, 0px)',
    'padding-bottom:env(safe-area-inset-bottom, 0px)',
    'padding-left:env(safe-area-inset-left, 0px)'
  ].join(';');

  try {
    doc.body.appendChild(probe);
    const computed = readStyle(probe);
    const top = parsePxValue(computed?.paddingTop);
    const right = parsePxValue(computed?.paddingRight);
    const bottom = parsePxValue(computed?.paddingBottom);
    const left = parsePxValue(computed?.paddingLeft);
    const anyMeasured = [top, right, bottom, left].some(v => v !== null);
    return {
      supported: anyMeasured ? true : null,
      top,
      right,
      bottom,
      left
    };
  } catch {
    return { ...unavailable, supported: null };
  } finally {
    if (typeof probe.remove === 'function') {
      probe.remove();
    } else if (probe.parentNode && typeof probe.parentNode.removeChild === 'function') {
      probe.parentNode.removeChild(probe);
    }
  }
}

export function resolveStandaloneStatus(displayMode, navigatorStandalone) {
  const hasDisplayMode = typeof displayMode === 'string' && displayMode !== 'unknown';
  const hasNavStandalone = typeof navigatorStandalone === 'boolean';

  if (!hasDisplayMode && !hasNavStandalone) {
    return { isStandalone: null, summary: 'unavailable' };
  }

  const signals = [];
  if (hasDisplayMode) signals.push(`display-mode=${displayMode}`);
  if (hasNavStandalone) signals.push(`navigator.standalone=${String(navigatorStandalone)}`);

  if (displayMode === 'standalone' || navigatorStandalone === true) {
    return {
      isStandalone: true,
      summary: `YES (standalone Home Screen PWA — ${signals.join(', ')})`
    };
  }

  if (displayMode === 'fullscreen') {
    return {
      isStandalone: false,
      summary: `NO (fullscreen web app, not standalone — ${signals.join(', ')})`
    };
  }

  return {
    isStandalone: false,
    summary: `NO (not standalone — ${signals.join(', ')})`
  };
}

export function collectEnvironmentDiagnostics(env = getDefaultEnv(), options = {}) {
  const win = env?.window ?? null;
  const doc = env?.document ?? null;
  const nav = env?.navigator ?? null;
  const scr = env?.screen ?? win?.screen ?? null;
  const now = options.now instanceof Date ? options.now : new Date();

  const screenWidth = toFiniteNumber(scr?.width);
  const screenHeight = toFiniteNumber(scr?.height);
  const innerWidth = toFiniteNumber(win?.innerWidth);
  const innerHeight = toFiniteNumber(win?.innerHeight);

  const vv = win?.visualViewport ?? null;
  const visualViewport = {
    available: Boolean(vv),
    width: toFiniteNumber(vv?.width),
    height: toFiniteNumber(vv?.height),
    scale: toFiniteNumber(vv?.scale)
  };

  const devicePixelRatio = toFiniteNumber(win?.devicePixelRatio);
  const safeArea = measureSafeAreaInsets({ ...env, window: win, document: doc });

  const displayMode = detectDisplayMode(win);
  const navigatorStandalone = typeof nav?.standalone === 'boolean' ? nav.standalone : null;
  const standaloneStatus = resolveStandaloneStatus(displayMode, navigatorStandalone);

  const userAgent = typeof nav?.userAgent === 'string' && nav.userAgent.trim()
    ? nav.userAgent.trim()
    : null;
  const ios = detectIosVersion(userAgent);

  const orientObj = scr?.orientation ?? null;
  const orientation = {
    type: typeof orientObj?.type === 'string' && orientObj.type.trim() ? orientObj.type.trim() : null,
    angle: toFiniteNumber(orientObj?.angle)
  };

  let viewportMeta = null;
  if (doc && typeof doc.querySelector === 'function') {
    try {
      const metaEl = doc.querySelector('meta[name="viewport"]');
      const content = metaEl?.getAttribute?.('content');
      if (typeof content === 'string' && content.trim()) {
        viewportMeta = content.trim();
      }
    } catch {
      viewportMeta = null;
    }
  }

  return {
    capturedAt: formatLocalTime(now),
    screen: { width: screenWidth, height: screenHeight },
    layoutViewport: { width: innerWidth, height: innerHeight },
    visualViewport,
    devicePixelRatio,
    safeArea,
    displayMode,
    navigatorStandalone,
    standaloneStatus,
    orientation,
    ios,
    viewportMeta,
    userAgent
  };
}

export function formatEnvironmentDiagnostics(diag) {
  if (!diag || typeof diag !== 'object') {
    return 'Environment & PWA Diagnostics: unavailable';
  }

  const lines = [];
  const headerSuffix = diag.capturedAt && diag.capturedAt !== 'unavailable'
    ? ` (CSS px, updated ${diag.capturedAt})`
    : ' (CSS px)';
  lines.push(`Environment & PWA Diagnostics${headerSuffix}:`);

  // Standalone PWA status
  lines.push(`  Home Screen PWA Standalone: ${diag.standaloneStatus?.summary ?? 'unavailable'}`);
  lines.push(`  display-mode: ${diag.displayMode ?? 'unavailable'}`);
  lines.push(`  navigator.standalone: ${diag.navigatorStandalone === null || diag.navigatorStandalone === undefined ? 'unavailable' : String(diag.navigatorStandalone)}`);

  // Geometry: explicitly separate screen, layout viewport, visual viewport, and safe-area insets
  lines.push(`  Physical Screen (screen.width × screen.height): ${formatDimensionPair(diag.screen?.width, diag.screen?.height)}`);
  lines.push(`  Layout Viewport (window.innerWidth × innerHeight): ${formatDimensionPair(diag.layoutViewport?.width, diag.layoutViewport?.height)}`);

  if (diag.visualViewport?.available) {
    const vvDims = formatDimensionPair(diag.visualViewport.width, diag.visualViewport.height);
    const vvScale = formatNumber(diag.visualViewport.scale);
    lines.push(`  Visual Viewport (visualViewport): ${vvDims} (scale: ${vvScale ?? 'unavailable'})`);
  } else {
    lines.push(`  Visual Viewport (visualViewport): unavailable`);
  }

  const dpr = formatNumber(diag.devicePixelRatio);
  lines.push(`  devicePixelRatio: ${dpr ?? 'unavailable'}`);

  const sa = diag.safeArea;
  if (sa && sa.supported === false) {
    lines.push('  Safe-Area Insets (env CSS px): unavailable (env() unsupported)');
  } else {
    lines.push(
      `  Safe-Area Insets (env CSS px): top=${formatCssPx(sa?.top)}, right=${formatCssPx(sa?.right)}, bottom=${formatCssPx(sa?.bottom)}, left=${formatCssPx(sa?.left)}`
    );
  }

  // Orientation
  const orientType = diag.orientation?.type ?? 'unavailable';
  const orientAngle = toFiniteNumber(diag.orientation?.angle);
  const angleText = orientAngle === null ? 'unavailable' : `${formatNumber(orientAngle)}°`;
  lines.push(`  Screen Orientation (screen.orientation): type=${orientType}, angle=${angleText}`);

  // iOS version & viewport meta & UA
  const iosText = diag.ios?.version
    ? `${diag.ios.version}${diag.ios.source ? ` (from ${diag.ios.source})` : ''}`
    : 'Not reliably detected';
  lines.push(`  Detected iOS Version: ${iosText}`);
  lines.push(`  Viewport Meta: ${diag.viewportMeta ?? 'unavailable'}`);
  lines.push(`  User Agent: ${diag.userAgent ?? 'unavailable'}`);

  return lines.join('\n');
}

const activeBindings = new WeakMap();

/**
 * Registers idempotent listeners on viewport, orientation, visualViewport, and display-mode
 * media-query changes to invoke `onRefresh` whenever display geometry changes.
 * Calling again with the same `win` updates the active callback without adding duplicate listeners.
 */
export function bindEnvironmentDiagnosticsRefresh(onRefresh, win = (typeof window !== 'undefined' ? window : null)) {
  if (!win || typeof win.addEventListener !== 'function' || typeof onRefresh !== 'function') {
    return () => {};
  }

  const existing = activeBindings.get(win);
  if (existing) {
    existing.onRefresh = onRefresh;
    return existing.cleanup;
  }

  const binding = { onRefresh };
  let rafId = null;
  let settleTimerId = null;

  const raf = typeof win.requestAnimationFrame === 'function'
    ? win.requestAnimationFrame.bind(win)
    : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
  const caf = typeof win.cancelAnimationFrame === 'function'
    ? win.cancelAnimationFrame.bind(win)
    : (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);
  const setTimer = typeof win.setTimeout === 'function'
    ? win.setTimeout.bind(win)
    : setTimeout;
  const clearTimer = typeof win.clearTimeout === 'function'
    ? win.clearTimeout.bind(win)
    : clearTimeout;

  const runRefresh = () => {
    try {
      binding.onRefresh();
    } catch {
      // Never break host app on diagnostics refresh failure
    }
  };

  const scheduleRefresh = ({ settle = false } = {}) => {
    if (raf) {
      if (rafId !== null && caf) caf(rafId);
      rafId = raf(() => {
        rafId = null;
        runRefresh();
      });
    } else {
      runRefresh();
    }

    if (settle) {
      if (settleTimerId !== null) clearTimer(settleTimerId);
      settleTimerId = setTimer(() => {
        settleTimerId = null;
        runRefresh();
      }, ORIENTATION_SETTLE_MS);
    }
  };

  const onResize = () => scheduleRefresh();
  const onOrientation = () => scheduleRefresh({ settle: true });
  const onDisplayModeChange = () => scheduleRefresh();

  win.addEventListener('resize', onResize, { passive: true });
  win.addEventListener('orientationchange', onOrientation, { passive: true });

  const vv = win.visualViewport;
  if (vv && typeof vv.addEventListener === 'function') {
    vv.addEventListener('resize', onResize, { passive: true });
  }

  const orientationObj = win.screen?.orientation;
  if (orientationObj && typeof orientationObj.addEventListener === 'function') {
    orientationObj.addEventListener('change', onOrientation);
  }

  const mqls = [];
  if (typeof win.matchMedia === 'function') {
    for (const mode of DISPLAY_MODES) {
      try {
        const mql = win.matchMedia(`(display-mode: ${mode})`);
        if (mql && typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', onDisplayModeChange);
          mqls.push(mql);
        }
      } catch {
        // Ignore unsupported media query listener
      }
    }
  }

  const cleanup = () => {
    if (rafId !== null && caf) {
      caf(rafId);
      rafId = null;
    }
    if (settleTimerId !== null) {
      clearTimer(settleTimerId);
      settleTimerId = null;
    }
    win.removeEventListener?.('resize', onResize);
    win.removeEventListener?.('orientationchange', onOrientation);
    vv?.removeEventListener?.('resize', onResize);
    orientationObj?.removeEventListener?.('change', onOrientation);
    for (const mql of mqls) {
      mql.removeEventListener?.('change', onDisplayModeChange);
    }
    activeBindings.delete(win);
  };

  binding.cleanup = cleanup;
  activeBindings.set(win, binding);
  return cleanup;
}
