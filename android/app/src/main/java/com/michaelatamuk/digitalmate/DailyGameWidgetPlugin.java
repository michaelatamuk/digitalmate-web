package com.michaelatamuk.digitalmate;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Receives the daily game snapshot from the web layer and redraws the streak widget. */
@CapacitorPlugin(name = "DailyGameWidget")
public class DailyGameWidgetPlugin extends Plugin {
    private static final String[] LABELS = { "title", "streakLine", "solved", "atRisk", "gaveUp", "ready" };

    private static String date(PluginCall call, String key) {
        String value = call.getString(key, "");
        return value != null && value.matches("\\d{4}-\\d{2}-\\d{2}") ? value : "";
    }

    private static String text(PluginCall call, String key) {
        String value = call.getString(key, "");
        if (value == null) return "";
        return value.length() > 80 ? value.substring(0, 80) : value;
    }

    @PluginMethod
    public void update(PluginCall call) {
        Integer streak = call.getInt("streak", 0);
        Boolean gaveUp = call.getBoolean("lastFinishedGaveUp", false);
        SharedPreferences.Editor editor = getContext()
            .getSharedPreferences(DailyGameWidget.PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString("lastSolvedDate", date(call, "lastSolvedDate"))
            .putString("lastFinishedDate", date(call, "lastFinishedDate"))
            .putBoolean("lastFinishedGaveUp", gaveUp != null && gaveUp)
            .putInt("streak", streak == null ? 0 : Math.max(0, Math.min(streak, 100_000)));
        for (String key : LABELS) {
            editor.putString(key, text(call, key));
        }
        editor.apply();
        DailyGameWidget.refreshAll(getContext());
        call.resolve();
    }
}
