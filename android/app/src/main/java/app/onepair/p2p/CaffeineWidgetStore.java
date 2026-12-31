package app.onepair.p2p;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.Iterator;
import java.util.Locale;

/**
 * SharedPreferences-backed store bridging Android home-screen caffeine widgets and the WebView Yjs doc.
 * Tracks offline widget taps in {@code pending} so counts are never overwritten by a stale web sync.
 */
final class CaffeineWidgetStore {
    private static final String PREFS = "onepair_caffeine_prefs";
    private static final String KEY_COUNTS = "counts_json";
    private static final String KEY_PENDING = "pending_json";
    private static final String KEY_GOAL = "goal";
    private static final String KEY_MG = "mg_per_cup";
    private static final String KEY_PEER_TODAY = "peer_today";
    private static final String KEY_PEER_DAY = "peer_day";
    private static final String KEY_PEER_NAME = "peer_name";
    private static final String[] WEEKDAY_LETTERS = {"S", "M", "T", "W", "T", "F", "S"};
    private static final int MAX_CUPS = 50;

    static final class DeltaResult {
        final String day;
        final int delta;
        final int count;

        DeltaResult(String day, int delta, int count) {
            this.day = day;
            this.delta = delta;
            this.count = count;
        }
    }

    static final class DaySlot {
        final String label;
        final int count;
        final boolean isToday;

        DaySlot(String label, int count, boolean isToday) {
            this.label = label;
            this.count = count;
            this.isToday = isToday;
        }
    }

    static final class Snapshot {
        final String today;
        final int todayCount;
        final int goal;
        final int mgPerCup;
        final int peerToday;
        final String peerName;
        final int weekTotal;
        final int monthTotal;
        final int yearTotal;
        final DaySlot[] weekDays;

        Snapshot(
            String today,
            int todayCount,
            int goal,
            int mgPerCup,
            int peerToday,
            String peerName,
            int weekTotal,
            int monthTotal,
            int yearTotal,
            DaySlot[] weekDays
        ) {
            this.today = today;
            this.todayCount = todayCount;
            this.goal = goal;
            this.mgPerCup = mgPerCup;
            this.peerToday = peerToday;
            this.peerName = peerName;
            this.weekTotal = weekTotal;
            this.monthTotal = monthTotal;
            this.yearTotal = yearTotal;
            this.weekDays = weekDays;
        }
    }

    private CaffeineWidgetStore() {
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String formatKey(Calendar cal) {
        return String.format(
            Locale.ROOT,
            "%04d-%02d-%02d",
            cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH) + 1,
            cal.get(Calendar.DAY_OF_MONTH)
        );
    }

    static String todayKey() {
        return formatKey(Calendar.getInstance());
    }

    private static JSONObject parseObject(String raw) {
        if (raw == null || raw.isEmpty()) return new JSONObject();
        try {
            return new JSONObject(raw);
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private static int clamp(int v) {
        return Math.max(0, Math.min(MAX_CUPS, v));
    }

    static synchronized DeltaResult applyDelta(Context ctx, int delta) {
        SharedPreferences p = prefs(ctx);
        String today = todayKey();
        JSONObject counts = parseObject(p.getString(KEY_COUNTS, "{}"));
        JSONObject pending = parseObject(p.getString(KEY_PENDING, "{}"));

        int prev = counts.optInt(today, 0);
        int next = clamp(prev + delta);
        int applied = next - prev;

        try {
            if (next <= 0) counts.remove(today);
            else counts.put(today, next);

            if (applied != 0) {
                int pend = pending.optInt(today, 0) + applied;
                if (pend == 0) pending.remove(today);
                else pending.put(today, pend);
            }
        } catch (Exception ignored) {
        }

        p.edit()
            .putString(KEY_COUNTS, counts.toString())
            .putString(KEY_PENDING, pending.toString())
            .apply();

        return new DeltaResult(today, applied, next);
    }

    static synchronized JSONArray drainPendingDeltas(Context ctx) {
        SharedPreferences p = prefs(ctx);
        JSONObject pending = parseObject(p.getString(KEY_PENDING, "{}"));
        JSONArray out = new JSONArray();
        Iterator<String> keys = pending.keys();
        while (keys.hasNext()) {
            String day = keys.next();
            int delta = pending.optInt(day, 0);
            if (delta == 0) continue;
            try {
                JSONObject item = new JSONObject();
                item.put("day", day);
                item.put("delta", delta);
                out.put(item);
            } catch (Exception ignored) {
            }
        }
        if (pending.length() > 0) {
            p.edit().putString(KEY_PENDING, "{}").apply();
        }
        return out;
    }

    static synchronized void syncFromWeb(Context ctx, JSONObject snap) {
        if (snap == null) return;
        SharedPreferences p = prefs(ctx);
        JSONObject pending = parseObject(p.getString(KEY_PENDING, "{}"));
        JSONObject webCounts = snap.optJSONObject("counts");
        JSONObject merged = new JSONObject();

        if (webCounts != null) {
            Iterator<String> keys = webCounts.keys();
            while (keys.hasNext()) {
                String day = keys.next();
                int v = clamp(webCounts.optInt(day, 0));
                if (v > 0) {
                    try {
                        merged.put(day, v);
                    } catch (Exception ignored) {
                    }
                }
            }
        }

        // Preserve any offline widget taps not yet drained into Yjs.
        Iterator<String> pKeys = pending.keys();
        while (pKeys.hasNext()) {
            String day = pKeys.next();
            int delta = pending.optInt(day, 0);
            if (delta == 0) continue;
            int next = clamp(merged.optInt(day, 0) + delta);
            try {
                if (next <= 0) merged.remove(day);
                else merged.put(day, next);
            } catch (Exception ignored) {
            }
        }

        int goal = Math.max(1, Math.min(20, snap.optInt("goal", p.getInt(KEY_GOAL, 4))));
        int mg = Math.max(10, Math.min(400, snap.optInt("mgPerCup", p.getInt(KEY_MG, 95))));
        int peerToday = Math.max(0, snap.optInt("peerToday", 0));
        String peerDay = snap.optString("today", todayKey());
        String peerName = snap.optString("peerName", "Partner");
        if (peerName == null || peerName.isEmpty()) peerName = "Partner";

        p.edit()
            .putString(KEY_COUNTS, merged.toString())
            .putInt(KEY_GOAL, goal)
            .putInt(KEY_MG, mg)
            .putInt(KEY_PEER_TODAY, peerToday)
            .putString(KEY_PEER_DAY, peerDay)
            .putString(KEY_PEER_NAME, peerName)
            .apply();
    }

    static synchronized Snapshot getSnapshot(Context ctx) {
        SharedPreferences p = prefs(ctx);
        JSONObject counts = parseObject(p.getString(KEY_COUNTS, "{}"));
        Calendar now = Calendar.getInstance();
        String today = formatKey(now);
        String monthPrefix = String.format(Locale.ROOT, "%04d-%02d-", now.get(Calendar.YEAR), now.get(Calendar.MONTH) + 1);
        String yearPrefix = String.format(Locale.ROOT, "%04d-", now.get(Calendar.YEAR));

        int todayCount = clamp(counts.optInt(today, 0));
        int goal = Math.max(1, Math.min(20, p.getInt(KEY_GOAL, 4)));
        int mg = Math.max(10, Math.min(400, p.getInt(KEY_MG, 95)));
        String peerDay = p.getString(KEY_PEER_DAY, "");
        int peerToday = today.equals(peerDay) ? Math.max(0, p.getInt(KEY_PEER_TODAY, 0)) : 0;
        String peerName = p.getString(KEY_PEER_NAME, "Partner");
        if (peerName == null || peerName.isEmpty()) peerName = "Partner";

        DaySlot[] weekDays = new DaySlot[7];
        int weekTotal = 0;
        for (int i = 6; i >= 0; i--) {
            Calendar cal = (Calendar) now.clone();
            cal.add(Calendar.DAY_OF_MONTH, -i);
            String key = formatKey(cal);
            int c = clamp(counts.optInt(key, 0));
            weekTotal += c;
            int dow = cal.get(Calendar.DAY_OF_WEEK) - 1; // 0=Sun..6=Sat
            String lbl = (dow >= 0 && dow < WEEKDAY_LETTERS.length) ? WEEKDAY_LETTERS[dow] : "·";
            weekDays[6 - i] = new DaySlot(lbl, c, i == 0);
        }

        int monthTotal = 0;
        int yearTotal = 0;
        Iterator<String> keys = counts.keys();
        while (keys.hasNext()) {
            String day = keys.next();
            int c = clamp(counts.optInt(day, 0));
            if (c <= 0) continue;
            if (day.startsWith(monthPrefix)) monthTotal += c;
            if (day.startsWith(yearPrefix)) yearTotal += c;
        }

        return new Snapshot(today, todayCount, goal, mg, peerToday, peerName, weekTotal, monthTotal, yearTotal, weekDays);
    }
}
