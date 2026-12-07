import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REMINDER_PREFS,
  REMINDER_ID_MAX,
  REMINDER_ID_MIN,
  dailyLocalTimes,
  formatMinutes,
  normalizePrefs,
  parseMinutes,
  planGameReminders,
  streakEndingOn,
  streakWidgetState,
  streakWidgetStatus
} from '../src/domain/dailyGameReminders';
import type { ReminderDay } from '../src/domain/dailyGameReminders';

const HOUR = 3_600_000;
const solved: ReminderDay = { ms: 40_000, gaveUp: false };
const gaveUp: ReminderDay = { ms: null, gaveUp: true };
const started: ReminderDay = { ms: null, gaveUp: false };

/** Fire times every 24 h from `first` (UTC), as a device in a fixed-offset zone would produce. */
function utcDaily(first: string) {
  return (now: number, _minutes: number, count: number) => {
    const times: number[] = [];
    for (let at = Date.parse(first); times.length < count; at += 24 * HOUR) if (at > now) times.push(at);
    return times;
  };
}

// 09:00 and 20:00 in China (UTC+8) fall on the same puzzle day.
const NOW = Date.parse('2026-12-07T00:00:00Z'); // 08:00 China time, 7 Dec
const READY_CN = utcDaily('2026-12-07T01:00:00Z');
const EVENING_CN = utcDaily('2026-12-07T12:00:00Z');
const both = { ...DEFAULT_REMINDER_PREFS, ready: true, streak: true };

describe('daily game reminders', () => {
  it('plans nothing until the player opts in', () => {
    expect(planGameReminders({ now: NOW, days: { '2026-12-06': solved }, prefs: DEFAULT_REMINDER_PREFS, localTimes: READY_CN })).toEqual([]);
  });

  it('announces each new puzzle for a week, skipping a day already started', () => {
    const plan = planGameReminders({ now: NOW, days: { '2026-12-07': started }, prefs: { ...both, streak: false }, localTimes: READY_CN });
    expect(plan.map(item => item.puzzleDate)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    expect(plan.every(item => item.kind === 'ready' && item.id >= REMINDER_ID_MIN && item.id <= REMINDER_ID_MAX)).toBe(true);
    expect(new Set(plan.map(item => item.id)).size).toBe(plan.length);
  });

  it('nudges this evening while yesterday’s streak is still alive', () => {
    const days = { '2026-12-05': solved, '2026-12-06': solved };
    const plan = planGameReminders({ now: NOW, days, prefs: { ...both, ready: false }, localTimes: EVENING_CN });
    expect(plan).toEqual([{ id: 24_200, kind: 'streak', at: Date.parse('2026-12-07T12:00:00Z'), puzzleDate: '2026-12-07', streak: 2 }]);
  });

  it('after today’s solve, only tomorrow evening can put the streak at risk', () => {
    const days = { '2026-12-06': solved, '2026-12-07': solved };
    const plan = planGameReminders({ now: NOW, days, prefs: { ...both, ready: false }, localTimes: EVENING_CN });
    expect(plan.map(item => [item.puzzleDate, item.streak])).toEqual([['2026-12-08', 2]]);
  });

  it('still nudges a started but unfinished day, and never one that is finished', () => {
    const base = { '2026-12-06': solved };
    const prefs = { ...both, ready: false };
    expect(planGameReminders({ now: NOW, days: { ...base, '2026-12-07': started }, prefs, localTimes: EVENING_CN })).toHaveLength(1);
    expect(planGameReminders({ now: NOW, days: { ...base, '2026-12-07': gaveUp }, prefs, localTimes: EVENING_CN })).toEqual([]);
  });

  it('never nudges without a streak to keep', () => {
    const prefs = { ...both, ready: false };
    expect(planGameReminders({ now: NOW, days: {}, prefs, localTimes: EVENING_CN })).toEqual([]);
    expect(planGameReminders({ now: NOW, days: { '2026-12-06': gaveUp }, prefs, localTimes: EVENING_CN })).toEqual([]);
    expect(planGameReminders({ now: NOW, days: { '2026-12-05': solved }, prefs, localTimes: EVENING_CN })).toEqual([]);
  });

  it('judges by the puzzle day at the moment it fires, not the local date', () => {
    // 20:00 in Berlin on 7 Dec is 03:00 on 8 Dec in China: that evening is about the 8 Dec puzzle.
    const berlinEvening = utcDaily('2026-12-07T19:00:00Z');
    const days = { '2026-12-06': solved, '2026-12-07': solved };
    const plan = planGameReminders({ now: NOW, days, prefs: { ...both, ready: false }, localTimes: berlinEvening });
    expect(plan.map(item => [item.puzzleDate, item.streak])).toEqual([['2026-12-08', 2]]);
  });

  it('sorts the combined plan by time', () => {
    const plan = planGameReminders({ now: NOW, days: { '2026-12-06': solved }, prefs: both, localTimes: (now, minutes, count) => (minutes < 600 ? READY_CN : EVENING_CN)(now, minutes, count) });
    expect(plan.slice(0, 3).map(item => item.kind)).toEqual(['ready', 'streak', 'ready']);
    expect([...plan].sort((a, b) => a.at - b.at)).toEqual(plan);
  });

  it('local fire times land on the requested clock time, after now', () => {
    const now = Date.now();
    const times = dailyLocalTimes(now, 9 * 60 + 30, 7);
    expect(times).toHaveLength(7);
    for (const at of times) {
      const date = new Date(at);
      expect(at).toBeGreaterThan(now);
      expect([date.getHours(), date.getMinutes()]).toEqual([9, 30]);
    }
  });

  it('keeps stored preferences sane', () => {
    expect(normalizePrefs(null)).toEqual(DEFAULT_REMINDER_PREFS);
    expect(normalizePrefs({ ready: 'yes', readyMinutes: 1_440, streak: true, streakMinutes: 75 })).toEqual({ ...DEFAULT_REMINDER_PREFS, streak: true, streakMinutes: 75 });
    expect(formatMinutes(75)).toBe('01:15');
    expect(parseMinutes('21:05')).toBe(1_265);
    expect(parseMinutes('24:00')).toBeNull();
    expect(parseMinutes('9:00')).toBeNull();
  });
});

describe('streak widget', () => {
  const days = { '2026-12-04': solved, '2026-12-05': solved, '2026-12-06': solved };

  it('remembers the latest streak so the widget can roll over on its own', () => {
    expect(streakEndingOn(days, '2026-12-06')).toBe(3);
    expect(streakEndingOn(days, '2026-12-07')).toBe(0);
    expect(streakWidgetState(days)).toEqual({ lastSolvedDate: '2026-12-06', streak: 3, lastFinishedDate: '2026-12-06', lastFinishedGaveUp: false });
  });

  it('says solved, at risk, gave up or ready', () => {
    const state = streakWidgetState(days);
    expect(streakWidgetStatus(state, '2026-12-06')).toEqual({ status: 'solved', streak: 3 });
    expect(streakWidgetStatus(state, '2026-12-07')).toEqual({ status: 'at-risk', streak: 3 });
    expect(streakWidgetStatus(state, '2026-12-08')).toEqual({ status: 'ready', streak: 0 });
    const quit = streakWidgetState({ ...days, '2026-12-07': gaveUp });
    expect(streakWidgetStatus(quit, '2026-12-07')).toEqual({ status: 'gave-up', streak: 0 });
    expect(streakWidgetStatus(streakWidgetState({}), '2026-12-07')).toEqual({ status: 'ready', streak: 0 });
  });
});

/**
 * The same rules run on DigitalMate HarmonyOS (DailyGameReminders.ts). Its
 * tools/daily_game/build_reminders_golden.mjs writes this file; keep the copy in step.
 */
describe('reminders golden file shared with DigitalMate HarmonyOS', () => {
  interface GoldenPlan { history: string; zone: string; now: string; prefs: typeof DEFAULT_REMINDER_PREFS; expected: unknown }
  interface GoldenCard { history: string; today: string; state: Record<string, unknown>; expected: unknown }
  const golden = JSON.parse(readFileSync(new URL('./fixtures/daily-game/reminders-golden.json', import.meta.url), 'utf8')) as {
    horizonDays: number;
    histories: Record<string, Record<string, 'S' | 'G' | 'P'>>;
    zones: Record<string, number>;
    plans: GoldenPlan[];
    cards: GoldenCard[];
  };
  const toDays = (codes: Record<string, string>): Record<string, ReminderDay> =>
    Object.fromEntries(Object.entries(codes).map(([date, code]) => [date, { ms: code === 'S' ? 42_000 : null, gaveUp: code === 'G' }]));
  const zoneTimes = (offset: number) => (now: number, minutes: number, count: number) => {
    const localMidnight = Math.floor((now + offset * HOUR) / (24 * HOUR)) * 24 * HOUR - offset * HOUR;
    const times: number[] = [];
    for (let at = localMidnight + minutes * 60_000; times.length < count; at += 24 * HOUR) if (at > now) times.push(at);
    return times;
  };

  it('plans exactly the same reminders', () => {
    expect(golden.plans.length).toBeGreaterThanOrEqual(100);
    for (const item of golden.plans) {
      const plan = planGameReminders({
        now: Date.parse(item.now),
        days: toDays(golden.histories[item.history]),
        prefs: item.prefs,
        horizonDays: golden.horizonDays,
        localTimes: zoneTimes(golden.zones[item.zone])
      });
      expect(plan, `${item.history} ${item.zone} ${item.now}`).toEqual(item.expected);
    }
  });

  it('draws the same widget line', () => {
    for (const item of golden.cards) {
      const state = streakWidgetState(toDays(golden.histories[item.history]));
      // HarmonyOS stores "no date" as an empty string; the web keeps null.
      expect({ ...state, lastSolvedDate: state.lastSolvedDate ?? '', lastFinishedDate: state.lastFinishedDate ?? '' }).toEqual(item.state);
      expect(streakWidgetStatus(state, item.today), `${item.history} ${item.today}`).toEqual(item.expected);
    }
  });
});
