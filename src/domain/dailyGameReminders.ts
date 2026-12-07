/**
 * Daily game reminders and the streak widget: pure rules, no platform calls.
 *
 * Both reminders are opt-in. Times are the player's local clock, but what a reminder says is
 * decided by the puzzle day at the moment it fires (puzzle days turn over at midnight China time),
 * so the rules stay right in every timezone:
 *
 * - "ready" fires when that puzzle day has not been started yet.
 * - "streak" fires when that puzzle day is not finished and the day before it was solved, so a
 *   streak is still alive and would break. It is never sent when there is no streak to keep.
 *
 * Reminders are planned a few days ahead because a scheduled local notification fires without the
 * app running. Every launch, resume and finish replans them, so a solved day cancels its reminders.
 * A player who stops opening the app stops getting reminders after the horizon: no endless nagging.
 */

import { puzzleDate } from './dailyGame';

export interface ReminderDay {
  ms: number | null;
  gaveUp: boolean;
}

export interface ReminderPrefs {
  /** "Today's puzzle is ready" once a day. */
  ready: boolean;
  /** Minutes after local midnight, 0–1439. */
  readyMinutes: number;
  /** "Keep your streak" in the evening, only while a streak is at risk. */
  streak: boolean;
  streakMinutes: number;
}

export const DEFAULT_REMINDER_PREFS: ReminderPrefs = {
  ready: false,
  readyMinutes: 9 * 60,
  streak: false,
  streakMinutes: 20 * 60
};

/** Days ahead that reminders are scheduled for. */
export const REMINDER_HORIZON_DAYS = 7;

export type ReminderKind = 'ready' | 'streak';

export interface PlannedReminder {
  /** Stable notification id: 24100+ for ready, 24200+ for streak. */
  id: number;
  kind: ReminderKind;
  at: number;
  /** The puzzle day the reminder is about. */
  puzzleDate: string;
  /** For `streak`: the streak that is at risk. 0 for `ready`. */
  streak: number;
}

export const REMINDER_ID_MIN = 24_100;
export const REMINDER_ID_MAX = 24_299;
const ID_BASE: Record<ReminderKind, number> = { ready: 24_100, streak: 24_200 };

function minutesOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1_440 ? value : fallback;
}

export function normalizePrefs(value: unknown): ReminderPrefs {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    ready: raw.ready === true,
    readyMinutes: minutesOf(raw.readyMinutes, DEFAULT_REMINDER_PREFS.readyMinutes),
    streak: raw.streak === true,
    streakMinutes: minutesOf(raw.streakMinutes, DEFAULT_REMINDER_PREFS.streakMinutes)
  };
}

/** `HH:MM` for an `<input type="time">`. */
export function formatMinutes(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function parseMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes < 1_440 ? minutes : null;
}

/** The next `count` times, strictly after `now`, that the local clock shows `minutes`. */
export function dailyLocalTimes(now: number, minutes: number, count: number): number[] {
  const start = new Date(now);
  const times: number[] = [];
  for (let offset = 0; times.length < count && offset < count + 2; offset += 1) {
    const at = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, Math.floor(minutes / 60), minutes % 60).getTime();
    if (at > now) times.push(at);
  }
  return times;
}

export function previousPuzzleDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

function isSolved(day: ReminderDay | undefined): boolean {
  return Boolean(day && !day.gaveUp && day.ms !== null);
}

function isFinished(day: ReminderDay | undefined): boolean {
  return Boolean(day && (day.gaveUp || day.ms !== null));
}

/** Consecutive solved days ending on `date` itself (0 when `date` was not solved). */
export function streakEndingOn(days: Record<string, ReminderDay>, date: string): number {
  let streak = 0;
  for (let cursor = date; isSolved(days[cursor]); cursor = previousPuzzleDate(cursor)) streak += 1;
  return streak;
}

export interface PlanInput {
  now: number;
  days: Record<string, ReminderDay>;
  prefs: ReminderPrefs;
  horizonDays?: number;
  /** Injectable for tests; defaults to the device's local clock. */
  localTimes?: (now: number, minutes: number, count: number) => number[];
}

export function planGameReminders(input: PlanInput): PlannedReminder[] {
  const { now, days, prefs } = input;
  const horizon = input.horizonDays ?? REMINDER_HORIZON_DAYS;
  const times = input.localTimes ?? dailyLocalTimes;
  const plan: PlannedReminder[] = [];
  const add = (kind: ReminderKind, at: number, date: string, streak: number) => {
    if (plan.some(item => item.kind === kind && item.puzzleDate === date)) return;
    const index = plan.filter(item => item.kind === kind).length;
    plan.push({ id: ID_BASE[kind] + index, kind, at, puzzleDate: date, streak });
  };

  if (prefs.ready) {
    for (const at of times(now, prefs.readyMinutes, horizon)) {
      const date = puzzleDate(at);
      if (!days[date]) add('ready', at, date, 0);
    }
  }
  if (prefs.streak) {
    for (const at of times(now, prefs.streakMinutes, horizon)) {
      const date = puzzleDate(at);
      if (isFinished(days[date])) continue;
      const streak = streakEndingOn(days, previousPuzzleDate(date));
      if (streak > 0) add('streak', at, date, streak);
    }
  }
  return plan.sort((a, b) => a.at - b.at);
}

/**
 * What the home-screen widget needs to draw itself until the next launch, including after the
 * puzzle day rolls over while the app is closed. The widget re-derives today from the clock.
 */
export interface StreakWidgetState {
  /** Latest solved puzzle day, or null. */
  lastSolvedDate: string | null;
  /** Streak ending on `lastSolvedDate`. */
  streak: number;
  /** Latest finished puzzle day (solved or given up), or null. */
  lastFinishedDate: string | null;
  lastFinishedGaveUp: boolean;
}

export function streakWidgetState(days: Record<string, ReminderDay>): StreakWidgetState {
  const dates = Object.keys(days).sort();
  const lastSolvedDate = [...dates].reverse().find(date => isSolved(days[date])) ?? null;
  const lastFinishedDate = [...dates].reverse().find(date => isFinished(days[date])) ?? null;
  return {
    lastSolvedDate,
    streak: lastSolvedDate ? streakEndingOn(days, lastSolvedDate) : 0,
    lastFinishedDate,
    lastFinishedGaveUp: Boolean(lastFinishedDate && days[lastFinishedDate].gaveUp)
  };
}

export type StreakWidgetStatus = 'solved' | 'at-risk' | 'gave-up' | 'ready';

/** The widget's line for `today`; the Android widget mirrors this in Java (DailyGameWidget). */
export function streakWidgetStatus(state: StreakWidgetState, today: string): { status: StreakWidgetStatus; streak: number } {
  if (state.lastSolvedDate === today) return { status: 'solved', streak: state.streak };
  if (state.lastFinishedDate === today && state.lastFinishedGaveUp) return { status: 'gave-up', streak: 0 };
  if (state.lastSolvedDate === previousPuzzleDate(today)) return { status: 'at-risk', streak: state.streak };
  return { status: 'ready', streak: 0 };
}
