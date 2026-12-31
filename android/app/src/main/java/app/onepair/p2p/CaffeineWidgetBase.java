package app.onepair.p2p;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.widget.RemoteViews;

/**
 * Shared AppWidgetProvider base for the 1x1, 2x2, and 4x4 OnePair Caffeine widgets.
 * Handles direct + / - button broadcasts, updates SharedPreferences, emits live deltas to WebView,
 * and refreshes every installed widget size in lockstep.
 */
public abstract class CaffeineWidgetBase extends AppWidgetProvider {
    static final String ACTION_INC = "app.onepair.p2p.CAFFEINE_INC";
    static final String ACTION_DEC = "app.onepair.p2p.CAFFEINE_DEC";
    static final String ROUTE_CAFFEINE = "{\"tab\":\"more\",\"sub\":\"caffeine\"}";

    private static final int[] DAY_VAL_IDS = {
        R.id.widget_day_0_val,
        R.id.widget_day_1_val,
        R.id.widget_day_2_val,
        R.id.widget_day_3_val,
        R.id.widget_day_4_val,
        R.id.widget_day_5_val,
        R.id.widget_day_6_val
    };

    private static final int[] DAY_LBL_IDS = {
        R.id.widget_day_0_lbl,
        R.id.widget_day_1_lbl,
        R.id.widget_day_2_lbl,
        R.id.widget_day_3_lbl,
        R.id.widget_day_4_lbl,
        R.id.widget_day_5_lbl,
        R.id.widget_day_6_lbl
    };

    protected abstract String widgetSize();

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        CaffeineWidgetStore.Snapshot snap = CaffeineWidgetStore.getSnapshot(context);
        for (int id : appWidgetIds) {
            appWidgetManager.updateAppWidget(id, buildViews(context, widgetSize(), snap));
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (intent == null) return;
        String action = intent.getAction();
        if (ACTION_INC.equals(action) || ACTION_DEC.equals(action)) {
            int delta = ACTION_INC.equals(action) ? 1 : -1;
            CaffeineWidgetStore.DeltaResult res = CaffeineWidgetStore.applyDelta(context, delta);
            if (res.delta != 0) {
                OnePairNativePlugin.emitCaffeineDelta(res.day, res.delta);
            }
            refreshAll(context);
        }
    }

    static void refreshAll(Context context) {
        Context appCtx = context.getApplicationContext();
        AppWidgetManager mgr = AppWidgetManager.getInstance(appCtx);
        CaffeineWidgetStore.Snapshot snap = CaffeineWidgetStore.getSnapshot(appCtx);
        updateClass(appCtx, mgr, CaffeineWidget1x1.class, "1x1", snap);
        updateClass(appCtx, mgr, CaffeineWidget2x2.class, "2x2", snap);
        updateClass(appCtx, mgr, CaffeineWidget4x4.class, "4x4", snap);
    }

    private static void updateClass(
        Context ctx,
        AppWidgetManager mgr,
        Class<? extends CaffeineWidgetBase> cls,
        String size,
        CaffeineWidgetStore.Snapshot snap
    ) {
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, cls));
        if (ids == null || ids.length == 0) return;
        RemoteViews views = buildViews(ctx, size, snap);
        for (int id : ids) {
            mgr.updateAppWidget(id, views);
        }
    }

    private static PendingIntent actionIntent(Context ctx, String action, int requestCode) {
        Intent i = new Intent(ctx, CaffeineWidget1x1.class);
        i.setAction(action);
        i.setPackage(ctx.getPackageName());
        return PendingIntent.getBroadcast(
            ctx,
            requestCode,
            i,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
    }

    private static PendingIntent openAppIntent(Context ctx) {
        return OnePairNativePlugin.activityIntentStatic(ctx, 8100, null, ROUTE_CAFFEINE);
    }

    static RemoteViews buildViews(Context ctx, String size, CaffeineWidgetStore.Snapshot snap) {
        int layoutRes = "1x1".equals(size)
            ? R.layout.widget_caffeine_1x1
            : "2x2".equals(size)
                ? R.layout.widget_caffeine_2x2
                : R.layout.widget_caffeine_4x4;

        RemoteViews v = new RemoteViews(ctx.getPackageName(), layoutRes);
        v.setTextViewText(R.id.widget_count, String.valueOf(snap.todayCount));
        v.setOnClickPendingIntent(R.id.widget_root, openAppIntent(ctx));
        v.setOnClickPendingIntent(R.id.widget_btn_inc, actionIntent(ctx, ACTION_INC, 8101));
        v.setOnClickPendingIntent(R.id.widget_btn_dec, actionIntent(ctx, ACTION_DEC, 8102));

        int mgToday = snap.todayCount * snap.mgPerCup;
        String cupWord = snap.todayCount == 1 ? "cup" : "cups";

        if ("2x2".equals(size)) {
            v.setTextViewText(R.id.widget_goal_badge, "/ " + snap.goal);
            v.setTextViewText(R.id.widget_cups_label, cupWord);
            v.setTextViewText(R.id.widget_subtitle, mgToday + " mg · " + snap.weekTotal + " wk");
            v.setProgressBar(R.id.widget_progress, Math.max(1, snap.goal), Math.min(snap.todayCount, snap.goal), false);
        } else if ("4x4".equals(size)) {
            v.setTextViewText(R.id.widget_cups_label, cupWord + " today");
            v.setTextViewText(R.id.widget_goal_text, "Daily goal: " + snap.goal + (snap.goal == 1 ? " cup" : " cups"));
            v.setTextViewText(R.id.widget_mg_badge, mgToday + " mg");
            String peerLine = snap.peerToday > 0
                ? snap.peerName + ": " + snap.peerToday + (snap.peerToday == 1 ? " cup today" : " cups today")
                : "Synced with OnePair memories";
            v.setTextViewText(R.id.widget_peer_line, peerLine);
            v.setProgressBar(R.id.widget_progress, Math.max(1, snap.goal), Math.min(snap.todayCount, snap.goal), false);
            v.setTextViewText(R.id.widget_week_total, String.valueOf(snap.weekTotal));
            v.setTextViewText(R.id.widget_month_total, String.valueOf(snap.monthTotal));
            v.setTextViewText(R.id.widget_year_total, String.valueOf(snap.yearTotal));

            for (int i = 0; i < 7 && i < snap.weekDays.length; i++) {
                CaffeineWidgetStore.DaySlot slot = snap.weekDays[i];
                v.setTextViewText(DAY_VAL_IDS[i], String.valueOf(slot.count));
                v.setTextViewText(DAY_LBL_IDS[i], slot.label);
                if (slot.isToday) {
                    v.setInt(DAY_VAL_IDS[i], "setBackgroundResource", R.drawable.bg_widget_pill_today);
                    v.setTextColor(DAY_VAL_IDS[i], Color.parseColor("#171222"));
                    v.setTextColor(DAY_LBL_IDS[i], Color.parseColor("#D9A066"));
                } else if (slot.count > 0) {
                    v.setInt(DAY_VAL_IDS[i], "setBackgroundResource", R.drawable.bg_widget_pill_filled);
                    v.setTextColor(DAY_VAL_IDS[i], Color.parseColor("#FFFFFF"));
                    v.setTextColor(DAY_LBL_IDS[i], Color.parseColor("#B5A4CC"));
                } else {
                    v.setInt(DAY_VAL_IDS[i], "setBackgroundResource", R.drawable.bg_widget_pill_empty);
                    v.setTextColor(DAY_VAL_IDS[i], Color.parseColor("#8A7A9F"));
                    v.setTextColor(DAY_LBL_IDS[i], Color.parseColor("#9C8DB3"));
                }
            }
        }
        return v;
    }
}
