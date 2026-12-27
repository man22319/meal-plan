import test from 'node:test';
import assert from 'node:assert/strict';

import {
  collectEnvironmentDiagnostics,
  formatEnvironmentDiagnostics,
  detectDisplayMode,
  detectIosVersion,
  measureSafeAreaInsets,
  resolveStandaloneStatus,
  bindEnvironmentDiagnosticsRefresh
} from '../src/ui/environmentDiagnostics.js';
import { UI } from '../src/ui/render.js';

function createMockDom({
  viewportMeta = 'width=device-width, initial-scale=1.0, viewport-fit=cover',
  insets = { top: '62px', right: '0px', bottom: '34px', left: '0px' },
  supportsEnv = true
} = {}) {
  const appended = [];
  let removedCount = 0;

  const doc = {
    body: {
      appendChild(node) {
        appended.push(node);
      }
    },
    createElement() {
      const attrs = {};
      return {
        style: { cssText: '' },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return attrs[k] ?? null; },
        remove() { removedCount++; }
      };
    },
    querySelector(sel) {
      if (sel === 'meta[name="viewport"]' && viewportMeta !== null) {
        return { getAttribute: (name) => (name === 'content' ? viewportMeta : null) };
      }
      return null;
    }
  };

  const getComputedStyleFn = () => ({
    paddingTop: insets.top,
    paddingRight: insets.right,
    paddingBottom: insets.bottom,
    paddingLeft: insets.left
  });

  const cssObj = supportsEnv === null
    ? undefined
    : { supports: () => supportsEnv };

  return {
    doc,
    getComputedStyle: getComputedStyleFn,
    cssObj,
    getAppendedCount: () => appended.length,
    getRemovedCount: () => removedCount
  };
}

function createEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) || []) fn({ type });
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    }
  };
}

test('collects and formats complete standalone iPhone PWA metadata', () => {
  const mockDom = createMockDom({
    viewportMeta: 'width=device-width, initial-scale=1.0, viewport-fit=cover',
    insets: { top: '62px', right: '0px', bottom: '34px', left: '0px' },
    supportsEnv: true
  });

  const win = {
    innerWidth: 440,
    innerHeight: 956,
    devicePixelRatio: 3,
    visualViewport: { width: 440, height: 956, scale: 1 },
    CSS: mockDom.cssObj,
    screen: {
      width: 440,
      height: 956,
      orientation: { type: 'portrait-primary', angle: 0 }
    },
    matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' })
  };

  const nav = {
    standalone: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
  };

  const diag = collectEnvironmentDiagnostics(
    {
      window: win,
      document: mockDom.doc,
      navigator: nav,
      screen: win.screen,
      getComputedStyle: mockDom.getComputedStyle
    },
    { now: new Date(2026, 11, 27, 13, 25, 4) }
  );

  assert.equal(diag.screen.width, 440);
  assert.equal(diag.screen.height, 956);
  assert.equal(diag.layoutViewport.width, 440);
  assert.equal(diag.layoutViewport.height, 956);
  assert.equal(diag.visualViewport.width, 440);
  assert.equal(diag.visualViewport.height, 956);
  assert.equal(diag.visualViewport.scale, 1);
  assert.equal(diag.devicePixelRatio, 3);
  assert.deepEqual(diag.safeArea, { supported: true, top: 62, right: 0, bottom: 34, left: 0 });
  assert.equal(diag.displayMode, 'standalone');
  assert.equal(diag.navigatorStandalone, true);
  assert.equal(diag.standaloneStatus.isStandalone, true);
  assert.equal(diag.orientation.type, 'portrait-primary');
  assert.equal(diag.orientation.angle, 0);
  assert.equal(diag.ios.version, '18.3.1');
  assert.equal(diag.viewportMeta, 'width=device-width, initial-scale=1.0, viewport-fit=cover');

  // Probe must be cleaned up after measuring
  assert.equal(mockDom.getAppendedCount(), 1);
  assert.equal(mockDom.getRemovedCount(), 1);

  const text = formatEnvironmentDiagnostics(diag);
  assert.match(text, /Environment & PWA Diagnostics \(CSS px, updated 13:25:04\):/);
  assert.match(text, /Home Screen PWA Standalone: YES \(standalone Home Screen PWA/);
  assert.match(text, /display-mode: standalone/);
  assert.match(text, /navigator\.standalone: true/);
  assert.match(text, /Physical Screen \(screen\.width × screen\.height\): 440 CSS px × 956 CSS px/);
  assert.match(text, /Layout Viewport \(window\.innerWidth × innerHeight\): 440 CSS px × 956 CSS px/);
  assert.match(text, /Visual Viewport \(visualViewport\): 440 CSS px × 956 CSS px \(scale: 1\)/);
  assert.match(text, /devicePixelRatio: 3/);
  assert.match(text, /Safe-Area Insets \(env CSS px\): top=62 CSS px, right=0 CSS px, bottom=34 CSS px, left=0 CSS px/);
  assert.match(text, /Screen Orientation \(screen\.orientation\): type=portrait-primary, angle=0°/);
  assert.match(text, /Detected iOS Version: 18\.3\.1 \(from UA\)/);
  assert.match(text, /Viewport Meta: width=device-width, initial-scale=1\.0, viewport-fit=cover/);
  assert.match(text, /User Agent: Mozilla\/5\.0 \(iPhone; CPU iPhone OS 18_3_1/);
});

test('handles unavailable properties gracefully without throwing', () => {
  const diag = collectEnvironmentDiagnostics({
    window: null,
    document: null,
    navigator: null,
    screen: null,
    getComputedStyle: null
  });

  assert.equal(diag.screen.width, null);
  assert.equal(diag.layoutViewport.width, null);
  assert.equal(diag.visualViewport.available, false);
  assert.equal(diag.devicePixelRatio, null);
  assert.equal(diag.displayMode, null);
  assert.equal(diag.navigatorStandalone, null);
  assert.equal(diag.standaloneStatus.isStandalone, null);
  assert.equal(diag.orientation.type, null);
  assert.equal(diag.orientation.angle, null);
  assert.equal(diag.ios.version, null);
  assert.equal(diag.viewportMeta, null);
  assert.equal(diag.userAgent, null);

  const text = formatEnvironmentDiagnostics(diag);
  assert.match(text, /Home Screen PWA Standalone: unavailable/);
  assert.match(text, /Physical Screen.*: unavailable/);
  assert.match(text, /Layout Viewport.*: unavailable/);
  assert.match(text, /Visual Viewport.*: unavailable/);
  assert.match(text, /devicePixelRatio: unavailable/);
  assert.match(text, /top=unavailable, right=unavailable, bottom=unavailable, left=unavailable/);
  assert.match(text, /type=unavailable, angle=unavailable/);
  assert.match(text, /Detected iOS Version: Not reliably detected/);
  assert.match(text, /Viewport Meta: unavailable/);
  assert.match(text, /User Agent: unavailable/);
});

test('reports unsupported CSS env() safe-area insets as unavailable instead of 0', () => {
  const mockDom = createMockDom({ supportsEnv: false });
  const sa = measureSafeAreaInsets({
    window: { CSS: mockDom.cssObj },
    document: mockDom.doc,
    getComputedStyle: mockDom.getComputedStyle
  });

  assert.deepEqual(sa, { supported: false, top: null, right: null, bottom: null, left: null });
  assert.equal(mockDom.getAppendedCount(), 0);
});

test('distinguishes standalone, browser, fullscreen, and single-signal PWA states', () => {
  assert.equal(resolveStandaloneStatus('standalone', true).isStandalone, true);
  assert.equal(resolveStandaloneStatus('standalone', undefined).isStandalone, true);
  assert.equal(resolveStandaloneStatus(null, true).isStandalone, true);
  assert.equal(resolveStandaloneStatus('browser', false).isStandalone, false);
  assert.match(resolveStandaloneStatus('browser', false).summary, /^NO /);
  assert.equal(resolveStandaloneStatus('fullscreen', false).isStandalone, false);
  assert.equal(resolveStandaloneStatus(null, null).isStandalone, null);

  assert.equal(detectDisplayMode({ matchMedia: (q) => ({ matches: q.includes('browser') }) }), 'browser');
  assert.equal(detectDisplayMode({ matchMedia: () => ({ matches: false }) }), 'unknown');
  assert.equal(detectDisplayMode({}), null);
});

test('detects iOS versions reliably from common iOS UAs and rejects non-iOS UAs', () => {
  assert.equal(
    detectIosVersion('Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15').version,
    '18.2'
  );
  assert.equal(
    detectIosVersion('Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_2 like Mac OS X) CriOS/132.0.0.0 Mobile/15E148').version,
    '18.3.2'
  );
  assert.equal(
    detectIosVersion('Mozilla/5.0 (iPad; CPU OS 17_6_1 like Mac OS X) AppleWebKit/605.1.15').version,
    '17.6.1'
  );
  assert.equal(
    detectIosVersion('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15').version,
    null
  );
  assert.equal(
    detectIosVersion('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36').version,
    null
  );
  assert.equal(detectIosVersion('').version, null);
});

test('bindEnvironmentDiagnosticsRefresh is idempotent and refreshes on geometry events', () => {
  const winTarget = createEventTarget();
  const vvTarget = createEventTarget();
  const orientTarget = createEventTarget();
  const mqlTarget = createEventTarget();
  const timers = [];

  const mockWin = {
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    visualViewport: vvTarget,
    screen: { orientation: orientTarget },
    matchMedia: () => ({
      matches: false,
      addEventListener: mqlTarget.addEventListener.bind(mqlTarget),
      removeEventListener: mqlTarget.removeEventListener.bind(mqlTarget)
    }),
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout: (cb, ms) => {
      timers.push({ cb, ms });
      return timers.length;
    },
    clearTimeout: () => {}
  };

  let callsFirst = 0;
  let callsSecond = 0;

  const cleanup1 = bindEnvironmentDiagnosticsRefresh(() => { callsFirst++; }, mockWin);
  const cleanup2 = bindEnvironmentDiagnosticsRefresh(() => { callsSecond++; }, mockWin);

  // Idempotent: still only 1 listener per event type
  assert.equal(winTarget.listenerCount('resize'), 1);
  assert.equal(winTarget.listenerCount('orientationchange'), 1);
  assert.equal(vvTarget.listenerCount('resize'), 1);
  assert.equal(orientTarget.listenerCount('change'), 1);
  assert.equal(cleanup1, cleanup2);

  // Triggers latest callback on resize, visualViewport resize, orientationchange, screen.orientation change, display-mode change
  winTarget.dispatch('resize');
  vvTarget.dispatch('resize');
  orientTarget.dispatch('change');
  mqlTarget.dispatch('change');
  winTarget.dispatch('orientationchange');

  assert.equal(callsFirst, 0);
  assert.equal(callsSecond, 5);

  // Orientation events schedule a settled follow-up refresh
  assert.ok(timers.length >= 1);
  timers[timers.length - 1].cb();
  assert.equal(callsSecond, 6);

  // Cleanup removes all listeners
  cleanup2();
  assert.equal(winTarget.listenerCount('resize'), 0);
  assert.equal(winTarget.listenerCount('orientationchange'), 0);
  assert.equal(vvTarget.listenerCount('resize'), 0);
  assert.equal(orientTarget.listenerCount('change'), 0);
});

test('UI.generateSolverDebugLog integrates environment diagnostics section', () => {
  const out = UI.generateSolverDebugLog({ result: null });
  assert.match(out, /No solver result available\./);
  assert.match(out, /---\nEnvironment & PWA Diagnostics/);
  assert.match(out, /Home Screen PWA Standalone:/);
  assert.match(out, /Safe-Area Insets \(env CSS px\):/);
});
