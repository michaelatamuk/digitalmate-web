import { useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { requestNativeNotificationPermission } from '../lib/native';
import { loadReminderPrefs, saveReminderPrefs, syncDailyGameSurfaces } from '../lib/dailyGameSurfaces';
import { formatMinutes, parseMinutes } from '../domain/dailyGameReminders';
import type { ReminderPrefs } from '../domain/dailyGameReminders';
import { puzzleDate } from '../domain/dailyGame';

/**
 * Opt-in game reminders, shown in Settings and after a game. Both read and write the same stored
 * settings, so a change in one place shows in the other. Only in the app: a browser tab cannot
 * schedule a notification.
 */
export function GameReminders() {
  const { tr } = useI18n();
  const [prefs, setPrefs] = useState<ReminderPrefs>(() => loadReminderPrefs());
  const [blocked, setBlocked] = useState(false);
  // Puzzles turn over at midnight China time; elsewhere, say when that is on this phone's clock.
  const rollover = new Date(Date.parse(`${puzzleDate(Date.now())}T00:00:00+08:00`) + 86_400_000);
  const rolloverMinutes = rollover.getHours() * 60 + rollover.getMinutes();

  const apply = async (next: ReminderPrefs) => {
    const turningOn = (next.ready && !prefs.ready) || (next.streak && !prefs.streak);
    if (turningOn && (await requestNativeNotificationPermission()) === false) {
      setBlocked(true);
      return;
    }
    setBlocked(false);
    setPrefs(next);
    saveReminderPrefs(next);
    if (!(await syncDailyGameSurfaces(tr)) && (next.ready || next.streak)) setBlocked(true);
  };
  const time = (key: 'readyMinutes' | 'streakMinutes', value: string) => {
    const minutes = parseMinutes(value);
    if (minutes !== null) void apply({ ...prefs, [key]: minutes });
  };

  const row = (
    label: string,
    description: string,
    on: boolean,
    minutes: number,
    timeLabel: string,
    toggle: (on: boolean) => void,
    setTime: (value: string) => void
  ) => (
    <div className="toggle-row game-reminder-row">
      <div>
        <strong>{label}</strong>
        <p>{description}</p>
      </div>
      <input type="time" aria-label={timeLabel} value={formatMinutes(minutes)} disabled={!on} onChange={event => setTime(event.target.value)} />
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'is-on' : ''}`} onClick={() => toggle(!on)}>
        <span />
      </button>
    </div>
  );

  return (
    <div className="game-reminders">
      {row(
        tr('Daily puzzle reminder', '每日题目提醒'),
        tr('When today’s 24 is out, on days you haven’t played yet.', '新题上线时提醒，只在你还没玩的日子。'),
        prefs.ready,
        prefs.readyMinutes,
        tr('Daily puzzle reminder time', '每日题目提醒时间'),
        on => void apply({ ...prefs, ready: on }),
        value => time('readyMinutes', value)
      )}
      {row(
        tr('Streak reminder', '连胜提醒'),
        tr('Only when your streak is about to break.', '只在连胜快断时提醒。'),
        prefs.streak,
        prefs.streakMinutes,
        tr('Streak reminder time', '连胜提醒时间'),
        on => void apply({ ...prefs, streak: on }),
        value => time('streakMinutes', value)
      )}
      {blocked ? (
        <p className="game-note" role="alert">
          {tr('Notifications are off for DigitalMate. Turn them on in Android settings to get reminders.', 'DigitalMate 的通知已关闭。请在安卓设置中开启后再使用提醒。')}
        </p>
      ) : (
        <p className="game-note">
          {tr('Stops by itself if you don’t open the app for a week.', '一周不打开应用就会自动停止。')}
          {rolloverMinutes !== 0
            ? tr(
                ` A new puzzle starts at ${formatMinutes(rolloverMinutes)} your time, so set the streak reminder before then.`,
                ` 新题在你当地时间 ${formatMinutes(rolloverMinutes)} 更新，连胜提醒请设在这之前。`
              )
            : null}
        </p>
      )}
    </div>
  );
}
