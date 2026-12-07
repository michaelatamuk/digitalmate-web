import { Capacitor, registerPlugin } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { LocalNotifications } from '@capacitor/local-notifications';
import { StatusBar, Style } from '@capacitor/status-bar';

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

export async function configureNativeShell(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: '#f7f3ee' });
  } catch {
    // Status bar customization is best-effort.
  }
}

/** Returns true when the native share sheet handled the text. */
export async function nativeShare(title: string, text: string): Promise<boolean> {
  if (!isNativeApp()) return false;
  await Share.share({
    title,
    text,
    dialogTitle: title
  });
  return true;
}

/** Returns true/false for native permission, or null when running on the web. */
export async function requestNativeNotificationPermission(): Promise<boolean | null> {
  if (!isNativeApp()) return null;
  const result = await LocalNotifications.requestPermissions();
  return result.display === 'granted';
}

/** Returns true when a native local notification was scheduled. */
export async function nativeNotification(title: string, body: string): Promise<boolean> {
  if (!isNativeApp()) return false;
  const permission = await LocalNotifications.checkPermissions();
  if (permission.display !== 'granted') return false;
  await LocalNotifications.schedule({
    notifications: [
      {
        id: Math.floor(Date.now() % 2_000_000_000),
        title,
        body,
        schedule: { at: new Date(Date.now() + 500) },
        // An exact alarm would make the plugin open the "Alarms & reminders" settings screen on
        // Android 12+ when that permission is not granted; half a second late does not matter here.
        isExactNotification: false
      }
    ]
  });
  return true;
}

const SharedText = registerPlugin<{ getSharedText: () => Promise<{ text: string }> }>('SharedText');

/** Read text received from Android's share sheet, then clear it. */
export async function consumeSharedText(): Promise<string> {
  if (!isNativeApp()) return '';
  try {
    const result = await SharedText.getSharedText();
    return typeof result.text === 'string' ? result.text : '';
  } catch {
    return '';
  }
}

/** Call the handler when the user taps a local notification, with the route it was scheduled with. */
export function onNativeNotificationTap(handler: (route: string | null) => void): () => void {
  if (!isNativeApp()) return () => undefined;
  let remove = () => undefined as void;
  void LocalNotifications.addListener('localNotificationActionPerformed', action => {
    const route = (action.notification.extra as { route?: unknown } | undefined)?.route;
    handler(typeof route === 'string' ? route : null);
  }).then(
    listener => {
      remove = () => {
        void listener.remove();
      };
    }
  );
  return () => remove();
}

const SharedTextPluginRef = SharedText;

/** Read a tab requested by a widget, shortcut or Quick Settings tile. */
export async function consumeLaunchTab(): Promise<string> {
  if (!isNativeApp()) return '';
  try {
    const result = await (SharedTextPluginRef as unknown as {
      getLaunchTab: () => Promise<{ tab: string }>;
    }).getLaunchTab();
    return typeof result.tab === 'string' ? result.tab : '';
  } catch {
    return '';
  }
}

export interface ScheduledNotification {
  id: number;
  at: number;
  title: string;
  body: string;
  /** Where a tap opens, e.g. `dailyGame`. */
  route: string;
}

/**
 * Replace every pending notification whose id is in [minId, maxId] with `items`. Ids outside the
 * range (task completions) are left alone. Returns false when nothing could be scheduled.
 */
export async function replaceScheduledNotifications(minId: number, maxId: number, items: ScheduledNotification[]): Promise<boolean> {
  if (!isNativeApp()) return false;
  const pending = await LocalNotifications.getPending();
  const stale = pending.notifications.filter(item => item.id >= minId && item.id <= maxId).map(item => ({ id: item.id }));
  if (stale.length) await LocalNotifications.cancel({ notifications: stale });
  if (!items.length) return true;
  const permission = await LocalNotifications.checkPermissions();
  if (permission.display !== 'granted') return false;
  await LocalNotifications.schedule({
    notifications: items.map(item => ({
      id: item.id,
      title: item.title,
      body: item.body,
      schedule: { at: new Date(item.at), allowWhileIdle: true },
      // Minutes late is fine for a daily reminder. An exact alarm would make the plugin open the
      // system "Alarms & reminders" screen on Android 12+ whenever that permission is not granted.
      isExactNotification: false,
      extra: { route: item.route }
    }))
  });
  return true;
}

export interface DailyGameWidgetData {
  lastSolvedDate: string;
  streak: number;
  lastFinishedDate: string;
  lastFinishedGaveUp: boolean;
  /** Labels in the app's language; `{n}` is replaced with the streak. */
  title: string;
  streakLine: string;
  solved: string;
  atRisk: string;
  gaveUp: string;
  ready: string;
}

const DailyGameWidget = registerPlugin<{ update: (data: DailyGameWidgetData) => Promise<void> }>('DailyGameWidget');

/** Hand the streak to the Android home-screen widget; a no-op on the web. */
export async function updateDailyGameWidget(data: DailyGameWidgetData): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await DailyGameWidget.update(data);
  } catch {
    // An older shell without the widget plugin: the game itself is unaffected.
  }
}
