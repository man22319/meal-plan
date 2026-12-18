// ══════════════════════════════════════════
// WEEK CONTEXT — Centralized Calendar-Week Wrapper
// ══════════════════════════════════════════
// Pure module. No DOM, I/O, or system clock reads.
// Wraps getIsoWeekBounds() from src/core/stats.js (Monday first, Sunday last).
// Single source of week information for the graduated severity feature.

import { getIsoWeekBounds, parseDateToMs, formatDateStr } from './stats.js';

const DAY_MS = 86400000;
const DAY_LABELS = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

function isValidDateKey(dateKey) {
  if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;
  const ms = parseDateToMs(dateKey);
  return Number.isFinite(ms) && formatDateStr(ms) === dateKey;
}

/**
 * Computes the calendar-week context for a given viewed week relative to an injected todayKey.
 *
 * All week bounds come strictly from getIsoWeekBounds() in src/core/stats.js:
 * Monday (index 0) through Sunday (index 6), inclusive.
 *
 * @param {string} todayKey - Injected local calendar date key (YYYY-MM-DD). Never reads the clock.
 * @param {string|null} [viewedWeekDateKey=null] - Optional date key inside the week to view (defaults to todayKey).
 * @returns {{
 *   todayKey: string,
 *   weekStart: string,
 *   weekEnd: string,
 *   weekStartMs: number,
 *   days: Array<{ dateKey: string, dayIndex: number, dayLabel: string, status: 'previous'|'today'|'future' }>,
 *   dayKeys: string[],
 *   previousDayKeys: string[],
 *   todayIndex: number|null,
 *   isPastWeek: boolean,
 *   isCurrentWeek: boolean,
 *   isFutureWeek: boolean,
 *   remainingDayCount: number
 * }}
 */
export function getWeekContext(todayKey, viewedWeekDateKey = null) {
  if (!isValidDateKey(todayKey)) {
    throw new Error(`Invalid todayKey: expected YYYY-MM-DD, received ${String(todayKey)}`);
  }

  const targetKey = viewedWeekDateKey === null || viewedWeekDateKey === undefined
    ? todayKey
    : viewedWeekDateKey;

  if (!isValidDateKey(targetKey)) {
    throw new Error(`Invalid viewedWeekDateKey: expected YYYY-MM-DD, received ${String(targetKey)}`);
  }

  const targetMs = parseDateToMs(targetKey);
  const { weekStartMs, weekStart, weekEnd } = getIsoWeekBounds(targetMs);

  const isPastWeek = weekEnd < todayKey;
  const isFutureWeek = weekStart > todayKey;
  const isCurrentWeek = !isPastWeek && !isFutureWeek;

  const days = [];
  const dayKeys = [];
  const previousDayKeys = [];
  let todayIndex = null;

  for (let i = 0; i < 7; i++) {
    const dateKey = formatDateStr(weekStartMs + i * DAY_MS);
    let status;
    if (dateKey < todayKey) {
      status = 'previous';
      previousDayKeys.push(dateKey);
    } else if (dateKey === todayKey) {
      status = 'today';
      todayIndex = i;
    } else {
      status = 'future';
    }
    dayKeys.push(dateKey);
    days.push({
      dateKey,
      dayIndex: i,
      dayLabel: DAY_LABELS[i],
      status
    });
  }

  return {
    todayKey,
    weekStart,
    weekEnd,
    weekStartMs,
    days,
    dayKeys,
    previousDayKeys,
    todayIndex: isCurrentWeek ? todayIndex : null,
    isPastWeek,
    isCurrentWeek,
    isFutureWeek,
    remainingDayCount: isCurrentWeek && todayIndex !== null ? 7 - todayIndex : 0
  };
}

/**
 * Returns a date key inside the calendar week shifted by `weekOffset` weeks
 * relative to the given week context (e.g., -1 for the previous week, +1 for next).
 *
 * @param {{ weekStartMs: number }} weekContext
 * @param {number} weekOffset
 * @returns {string}
 */
export function shiftWeekDateKey(weekContext, weekOffset) {
  if (!weekContext || !Number.isFinite(weekContext.weekStartMs)) {
    throw new Error('Invalid weekContext supplied to shiftWeekDateKey.');
  }
  if (!Number.isFinite(weekOffset)) {
    throw new Error('weekOffset must be a finite number.');
  }
  const shiftedMs = weekContext.weekStartMs + Math.round(weekOffset) * 7 * DAY_MS;
  return formatDateStr(shiftedMs);
}
