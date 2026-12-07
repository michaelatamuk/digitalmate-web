import { readStorage, writeStorage } from './storage';
import { replaceScheduledNotifications, updateDailyGameWidget } from './native';
import type { ScheduledNotification } from './native';
import { loadLocalState } from '../transport/dailyGame';
import {
  REMINDER_ID_MAX,
  REMINDER_ID_MIN,
  normalizePrefs,
  planGameReminders,
  streakWidgetState
} from '../domain/dailyGameReminders';
import type { PlannedReminder, ReminderPrefs } from '../domain/dailyGameReminders';

/**
 * Keeps the game's reminders and the home-screen widget in step with the player's history.
 * Called on launch, on resume, after every finish and whenever the reminder settings change.
 */

export const REMINDER_PREFS_KEY = 'digitalmate.web.v2.dailyGame.reminders.v1';

type Tr = (en: string, zh: string) => string;

export function loadReminderPrefs(): ReminderPrefs {
  return normalizePrefs(readStorage<unknown>(REMINDER_PREFS_KEY, null));
}

export function saveReminderPrefs(prefs: ReminderPrefs): void {
  writeStorage(REMINDER_PREFS_KEY, prefs);
}

export function reminderNotification(item: PlannedReminder, tr: Tr): ScheduledNotification {
  const text =
    item.kind === 'ready'
      ? {
          title: tr('Today’s 24 is ready', '今天的 24 点已上线'),
          body: tr('Four new numbers. How fast can you make 24?', '四个新数字，你多快能算出 24？')
        }
      : {
          title: tr(`🔥 Your ${item.streak}-day streak is at risk`, `🔥 连续 ${item.streak} 天，别断了`),
          body: tr('Solve today’s 24 to keep it going.', '完成今天的 24 点，保持连胜。')
        };
  return { id: item.id, at: item.at, route: 'dailyGame', ...text };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Best-effort: a failure here must never get in the way of playing. Calls run one after another,
 * so a launch and a resume arriving together cannot interleave their cancel and schedule steps.
 */
export function syncDailyGameSurfaces(tr: Tr, now?: number): Promise<boolean> {
  const run = queue.then(() => syncNow(tr, now ?? Date.now()));
  queue = run.catch(() => undefined);
  return run;
}

async function syncNow(tr: Tr, now: number): Promise<boolean> {
  const { days } = loadLocalState();
  const widget = streakWidgetState(days);
  let scheduled = true;
  try {
    const plan = planGameReminders({ now, days, prefs: loadReminderPrefs() });
    scheduled = await replaceScheduledNotifications(REMINDER_ID_MIN, REMINDER_ID_MAX, plan.map(item => reminderNotification(item, tr)));
  } catch {
    scheduled = false;
  }
  await updateDailyGameWidget({
    lastSolvedDate: widget.lastSolvedDate ?? '',
    streak: widget.streak,
    lastFinishedDate: widget.lastFinishedDate ?? '',
    lastFinishedGaveUp: widget.lastFinishedGaveUp,
    title: tr('24 of the day', '每日 24 点'),
    streakLine: tr('🔥 {n}-day streak', '🔥 连续 {n} 天'),
    solved: tr('Solved today · new puzzle tomorrow', '今天已完成 · 明天有新题'),
    atRisk: tr('Play today to keep your streak', '今天玩一局，保持连胜'),
    gaveUp: tr('New puzzle tomorrow', '明天有新题'),
    ready: tr('Today’s puzzle is ready', '今天的题目已上线')
  });
  return scheduled;
}
