package com.michaelatamuk.digitalmate;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.view.View;
import android.widget.RemoteViews;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;

/**
 * "24 of the day" home-screen widget: the streak and whether today's puzzle is done.
 *
 * The web layer hands over a snapshot through {@link DailyGameWidgetPlugin}. The widget then works
 * out "today" itself, so the line stays right after the puzzle day turns over (midnight, China
 * time) while the app is closed. The rules mirror streakWidgetStatus in
 * src/domain/dailyGameReminders.ts.
 */
public class DailyGameWidget extends AppWidgetProvider {
    static final String PREFS = "digitalmate_daily_game_widget";
    static final String ACTION_ROLLOVER = "com.michaelatamuk.digitalmate.DAILY_GAME_ROLLOVER";
    private static final TimeZone PUZZLE_ZONE = TimeZone.getTimeZone("GMT+08:00");

    static String puzzleDate(long timeMs, int dayOffset) {
        Calendar calendar = Calendar.getInstance(PUZZLE_ZONE, Locale.US);
        calendar.setTimeInMillis(timeMs);
        calendar.add(Calendar.DAY_OF_MONTH, dayOffset);
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        format.setTimeZone(PUZZLE_ZONE);
        return format.format(calendar.getTime());
    }

    static long nextRolloverMs(long nowMs) {
        Calendar calendar = Calendar.getInstance(PUZZLE_ZONE, Locale.US);
        calendar.setTimeInMillis(nowMs);
        calendar.set(Calendar.HOUR_OF_DAY, 0);
        calendar.set(Calendar.MINUTE, 0);
        calendar.set(Calendar.SECOND, 0);
        calendar.set(Calendar.MILLISECOND, 0);
        calendar.add(Calendar.DAY_OF_MONTH, 1);
        return calendar.getTimeInMillis() + 60_000L;
    }

    static final String SOLVED = "solved";
    static final String AT_RISK = "atRisk";
    static final String GAVE_UP = "gaveUp";
    static final String READY = "ready";

    /** Which line to show for {@code today}; mirrors streakWidgetStatus in dailyGameReminders.ts. */
    static String status(String today, String lastSolved, String lastFinished, boolean lastFinishedGaveUp) {
        if (today.equals(lastSolved)) return SOLVED;
        if (today.equals(lastFinished) && lastFinishedGaveUp) return GAVE_UP;
        if (!lastSolved.isEmpty() && lastSolved.equals(previousDate(today))) return AT_RISK;
        return READY;
    }

    static String previousDate(String date) {
        try {
            SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("UTC"));
            return format.format(format.parse(date).getTime() - 86_400_000L);
        } catch (java.text.ParseException error) {
            return "";
        }
    }

    private static String label(SharedPreferences prefs, String key, String fallback) {
        String value = prefs.getString(key, "");
        return value == null || value.isEmpty() ? fallback : value;
    }

    private static PendingIntent openGame(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.putExtra("digitalmate_tab", "dailyGame");
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(
            context,
            24,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    static RemoteViews render(Context context, long nowMs) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String lastSolved = prefs.getString("lastSolvedDate", "");
        String lastFinished = prefs.getString("lastFinishedDate", "");
        String which = status(puzzleDate(nowMs, 0), lastSolved == null ? "" : lastSolved,
            lastFinished == null ? "" : lastFinished, prefs.getBoolean("lastFinishedGaveUp", false));
        int shown = SOLVED.equals(which) || AT_RISK.equals(which) ? prefs.getInt("streak", 0) : 0;
        String status;
        if (SOLVED.equals(which)) status = label(prefs, SOLVED, "Solved today · new puzzle tomorrow");
        else if (GAVE_UP.equals(which)) status = label(prefs, GAVE_UP, "New puzzle tomorrow");
        else if (AT_RISK.equals(which)) status = label(prefs, AT_RISK, "Play today to keep your streak");
        else status = label(prefs, READY, "Today’s puzzle is ready");

        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_daily_game);
        views.setTextViewText(R.id.game_widget_title, label(prefs, "title", "24 of the day"));
        if (shown > 0) {
            String line = label(prefs, "streakLine", "🔥 {n}-day streak").replace("{n}", String.valueOf(shown));
            views.setTextViewText(R.id.game_widget_streak, line);
            views.setViewVisibility(R.id.game_widget_streak, View.VISIBLE);
        } else {
            views.setViewVisibility(R.id.game_widget_streak, View.GONE);
        }
        views.setTextViewText(R.id.game_widget_status, status);
        views.setOnClickPendingIntent(R.id.game_widget_root, openGame(context));
        return views;
    }

    /** Redraw every placed widget and wake once more just after the next puzzle day starts. */
    static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, DailyGameWidget.class));
        long now = System.currentTimeMillis();
        for (int id : ids) {
            manager.updateAppWidget(id, render(context, now));
        }
        scheduleRollover(context, ids.length > 0, now);
    }

    private static void scheduleRollover(Context context, boolean active, long now) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        Intent intent = new Intent(context, DailyGameWidget.class);
        intent.setAction(ACTION_ROLLOVER);
        PendingIntent pending = PendingIntent.getBroadcast(
            context,
            2400,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        if (active) {
            // Inexact on purpose: no exact-alarm permission, and a few minutes late is fine.
            alarms.set(AlarmManager.RTC, nextRolloverMs(now), pending);
        } else {
            alarms.cancel(pending);
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        refreshAll(context);
    }

    @Override
    public void onDisabled(Context context) {
        scheduleRollover(context, false, System.currentTimeMillis());
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (intent != null && ACTION_ROLLOVER.equals(intent.getAction())) {
            refreshAll(context);
        }
    }
}
