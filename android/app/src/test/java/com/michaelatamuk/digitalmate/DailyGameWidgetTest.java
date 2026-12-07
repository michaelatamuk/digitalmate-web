package com.michaelatamuk.digitalmate;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/**
 * The widget's own rules, which must match streakWidgetStatus in src/domain/dailyGameReminders.ts
 * (and the `cards` in tests/fixtures/daily-game/reminders-golden.json).
 */
public class DailyGameWidgetTest {
    private static long utc(String isoInstant) {
        return java.time.Instant.parse(isoInstant).toEpochMilli();
    }

    @Test
    public void statusFollowsTheGoldenCards() {
        // solvedYesterday: solved 5 and 6 Dec.
        assertEquals(DailyGameWidget.SOLVED, DailyGameWidget.status("2026-12-06", "2026-12-06", "2026-12-06", false));
        assertEquals(DailyGameWidget.AT_RISK, DailyGameWidget.status("2026-12-07", "2026-12-06", "2026-12-06", false));
        assertEquals(DailyGameWidget.READY, DailyGameWidget.status("2026-12-08", "2026-12-06", "2026-12-06", false));
        // gaveUpToday: solved 6 Dec, gave up 7 Dec.
        assertEquals(DailyGameWidget.GAVE_UP, DailyGameWidget.status("2026-12-07", "2026-12-06", "2026-12-07", true));
        // gaveUpYesterday: solved 5 Dec, gave up 6 Dec.
        assertEquals(DailyGameWidget.GAVE_UP, DailyGameWidget.status("2026-12-06", "2026-12-05", "2026-12-06", true));
        assertEquals(DailyGameWidget.READY, DailyGameWidget.status("2026-12-07", "2026-12-05", "2026-12-06", true));
        // empty history.
        assertEquals(DailyGameWidget.READY, DailyGameWidget.status("2026-12-07", "", "", false));
    }

    @Test
    public void puzzleDaysTurnOverAtMidnightChinaTime() {
        assertEquals("2026-12-07", DailyGameWidget.puzzleDate(utc("2026-12-07T15:59:59Z"), 0));
        assertEquals("2026-12-08", DailyGameWidget.puzzleDate(utc("2026-12-07T16:00:00Z"), 0));
        assertEquals("2026-12-06", DailyGameWidget.puzzleDate(utc("2026-12-07T04:00:00Z"), -1));
        assertEquals("2026-12-31", DailyGameWidget.previousDate("2027-01-01"));
        assertEquals("2024-02-29", DailyGameWidget.previousDate("2024-03-01"));
        // Wakes one minute after the next China midnight.
        assertEquals(utc("2026-12-07T16:01:00Z"), DailyGameWidget.nextRolloverMs(utc("2026-12-07T04:00:00Z")));
        assertEquals(utc("2026-12-08T16:01:00Z"), DailyGameWidget.nextRolloverMs(utc("2026-12-07T16:00:30Z")));
    }
}
