package app.onepair.p2p;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Native glue for things the web layer can't do well on Android:
 *  • instant MessagingStyle notifications with group summary & WakeLock burst
 *  • a ringing, full-screen incoming-call notification with Answer / Decline
 *  • authoritative visibility/screen-off/lock-screen tracking & keep-alive ticks
 *  • the keep-alive foreground service, native ntfy SSE config & battery-optimisation exemption
 *  • saving files (backups, chat attachments) through the system "Save as" picker
 *  • persisted SAF folder picker & batched reader for bulk-importing WhatsApp stickers
 */
@CapacitorPlugin(name = "OnePairNative")
public class OnePairNativePlugin extends Plugin {
    static final String CH_MESSAGES = "messages_v2";
    static final String CH_MESSAGES_LEGACY = "messages";
    static final String CH_CALLS = "calls_v1";
    static final String GROUP_MESSAGES = "onepair-messages";
    static final int SUMMARY_ID = 2999;
    static final int CALL_ID = 7000;
    static final String ACTION_DECLINE = "app.onepair.p2p.CALL_DECLINE";
    static final String EXTRA_CALL_ACTION = "onepair_call_action";
    static final String EXTRA_ROUTE = "onepair_route";
    static final String PREFS_NAME = "onepair_native_prefs";
    static final String KEY_KEEP_ALIVE = "bg_keep_alive";
    static final String KEY_NTFY_ENABLED = "bg_ntfy_enabled";
    static final String KEY_NTFY_SERVER = "bg_ntfy_server";
    static final String KEY_NTFY_TOPICS = "bg_ntfy_topics";
    static final String KEY_NTFY_KEYS = "bg_ntfy_keys";
    static final String KEY_NTFY_SINCE = "bg_ntfy_since";
    static final String KEY_ACTIVITY_ALERTS = "bg_activity_alerts";
    private static final String KEY_SHOWN = "shown_notification_keys";
    private static final int MAX_SHOWN = 200;
    /** Coffee, moods, reactions, games: shown normally, without the heads-up pop-over that messages get. */
    static final String CH_ACTIVITY = "activity_v1";
    private static final String KEY_STICKER_FOLDERS = "sticker_folders";
    private static final long MAX_STICKER_BYTES = 2_500_000L;
    private static final int MAX_PAIR_LINES = 8;

    private static final class MsgLine {
        final String sender;
        final String text;
        final long ts;

        MsgLine(String sender, String text, long ts) {
            this.sender = sender;
            this.text = text;
            this.ts = ts;
        }
    }

    private static OnePairNativePlugin instance;
    private static volatile boolean webAlive = false;
    private static volatile boolean activityResumed = false;
    private static volatile boolean lastHidden = false;
    private static volatile long lastRealNotifyAt = 0L;
    private static final AtomicInteger nextEventId = new AtomicInteger(4000);
    private static final ConcurrentHashMap<String, List<MsgLine>> pairLines = new ConcurrentHashMap<>();
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static String pendingAction;
    private static String pendingRoute;
    private final ExecutorService saveExecutor = Executors.newSingleThreadExecutor();
    private final ConcurrentHashMap<String, Uri> saveUris = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, OutputStream> saveStreams = new ConcurrentHashMap<>();
    private BroadcastReceiver declineReceiver;
    private BroadcastReceiver screenReceiver;

    static boolean isWebAlive() {
        return webAlive && instance != null;
    }

    static boolean isHiddenNow(Context ctx) {
        return computeHidden(ctx);
    }

    static long getLastRealNotifyAt() {
        return lastRealNotifyAt;
    }

    static void wakePulse(Context ctx, String tag, long ms) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "onepair:" + tag);
            wl.setReferenceCounted(false);
            wl.acquire(ms);
        } catch (Exception ignored) {
        }
    }

    static boolean computeHidden(Context ctx) {
        if (!activityResumed) return true;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) return true;
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) return true;
        } catch (Exception ignored) {
        }
        return false;
    }

    static void emitKeepAliveTick(String reason) {
        OnePairNativePlugin inst = instance;
        if (inst == null || !webAlive) return;
        mainHandler.post(() -> {
            OnePairNativePlugin cur = instance;
            if (cur == null || !webAlive) return;
            JSObject data = new JSObject();
            data.put("reason", reason);
            cur.notifyListeners("keepAliveTick", data, false);
        });
    }

    private void emitVisibility() {
        boolean hidden = computeHidden(getContext());
        if (hidden == lastHidden) return;
        lastHidden = hidden;
        mainHandler.post(() -> {
            JSObject data = new JSObject();
            data.put("hidden", hidden);
            notifyListeners("visibilityChanged", data, false);
        });
    }

    @Override
    public void load() {
        instance = this;
        webAlive = true;
        createChannels(getContext());
        lastHidden = computeHidden(getContext());
        declineReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                stopRinging(c);
                emitCallAction("decline");
            }
        };
        ContextCompat.registerReceiver(getContext(), declineReceiver, new IntentFilter(ACTION_DECLINE), ContextCompat.RECEIVER_NOT_EXPORTED);
        screenReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                emitVisibility();
                String act = i != null ? i.getAction() : null;
                if (Intent.ACTION_SCREEN_ON.equals(act) || Intent.ACTION_USER_PRESENT.equals(act)) {
                    emitKeepAliveTick("screen");
                }
            }
        };
        IntentFilter screenFilter = new IntentFilter();
        screenFilter.addAction(Intent.ACTION_SCREEN_OFF);
        screenFilter.addAction(Intent.ACTION_SCREEN_ON);
        screenFilter.addAction(Intent.ACTION_USER_PRESENT);
        ContextCompat.registerReceiver(getContext(), screenReceiver, screenFilter, ContextCompat.RECEIVER_NOT_EXPORTED);
        if (pendingAction != null) {
            emitCallAction(pendingAction);
            pendingAction = null;
        }
        if (pendingRoute != null) {
            emitRoute(pendingRoute);
            pendingRoute = null;
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        activityResumed = true;
        emitVisibility();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        activityResumed = false;
        emitVisibility();
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        activityResumed = false;
        emitVisibility();
    }

    @Override
    protected void handleOnDestroy() {
        webAlive = false;
        activityResumed = false;
        try {
            if (declineReceiver != null) getContext().unregisterReceiver(declineReceiver);
        } catch (Exception ignored) {
        }
        try {
            if (screenReceiver != null) getContext().unregisterReceiver(screenReceiver);
        } catch (Exception ignored) {
        }
        if (instance == this) instance = null;
    }

    static void createChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) return;
        try {
            if (nm.getNotificationChannel(CH_MESSAGES_LEGACY) != null) {
                nm.deleteNotificationChannel(CH_MESSAGES_LEGACY);
            }
        } catch (Exception ignored) {
        }
        if (nm.getNotificationChannel(CH_MESSAGES) == null) {
            NotificationChannel m = new NotificationChannel(CH_MESSAGES, "Messages & alerts", NotificationManager.IMPORTANCE_HIGH);
            m.setDescription("New messages, touches, activity alerts and missed calls from your pair");
            Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            m.setSound(sound, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
            m.enableVibration(true);
            m.setVibrationPattern(new long[]{0, 220, 120, 220});
            m.enableLights(true);
            m.setLightColor(0xFF6B3FA0);
            m.setShowBadge(true);
            m.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            nm.createNotificationChannel(m);
        }
        if (nm.getNotificationChannel(CH_ACTIVITY) == null) {
            NotificationChannel a = new NotificationChannel(CH_ACTIVITY, "Moments & activity", NotificationManager.IMPORTANCE_DEFAULT);
            a.setDescription("Memories, photos, coffee, moods, reactions, letters and games from your pair");
            a.enableVibration(false);
            a.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            nm.createNotificationChannel(a);
        }
        if (nm.getNotificationChannel(CH_CALLS) == null) {
            NotificationChannel c = new NotificationChannel(CH_CALLS, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
            c.setDescription("Rings when your pair calls you");
            Uri ring = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            c.setSound(ring, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
            c.enableVibration(true);
            c.setVibrationPattern(new long[]{0, 800, 600, 800, 600, 800});
            c.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(c);
        }
        KeepAliveService.ensureChannel(ctx);
    }

    static boolean hasPostNotificationsPermission(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33) {
            return ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private static boolean isChannelEnabled(NotificationManager nm, String channelId) {
        if (Build.VERSION.SDK_INT < 26 || nm == null) return true;
        NotificationChannel ch = nm.getNotificationChannel(channelId);
        return ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    /** Called by MainActivity for launches/new intents (Answer action, full-screen call intent). */
    static void handleIntent(Activity activity, Intent intent) {
        if (intent == null) return;
        String route = intent.getStringExtra(EXTRA_ROUTE);
        if (route != null) {
            intent.removeExtra(EXTRA_ROUTE);
            if (instance != null) instance.emitRoute(route);
            else pendingRoute = route;
        }
        String action = intent.getStringExtra(EXTRA_CALL_ACTION);
        if (action == null) return;
        intent.removeExtra(EXTRA_CALL_ACTION);
        if (Build.VERSION.SDK_INT >= 27) {
            // Let the incoming-call screen appear over the lock screen and wake the display.
            activity.setShowWhenLocked(true);
            activity.setTurnScreenOn(true);
        }
        if ("answer".equals(action)) stopRinging(activity);
        if (instance != null) instance.emitCallAction(action);
        else pendingAction = action;
    }

    /** Notification tapped: tell the web layer which screen to open (retained until a listener attaches). */
    private void emitRoute(String route) {
        JSObject data = new JSObject();
        data.put("route", route);
        notifyListeners("openRoute", data, true);
    }

    private void emitCallAction(String action) {
        JSObject data = new JSObject();
        data.put("action", action);
        notifyListeners("callAction", data, true);
    }

    private PendingIntent activityIntent(int req, String callAction) {
        return activityIntentStatic(getContext(), req, callAction, null);
    }

    static PendingIntent activityIntentStatic(Context ctx, int req, String callAction, String route) {
        Intent i = new Intent(ctx, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (callAction != null) i.putExtra(EXTRA_CALL_ACTION, callAction);
        if (route != null) i.putExtra(EXTRA_ROUTE, route);
        return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static int pairNotificationId(String pairId) {
        return 3000 + ((pairId.hashCode() & 0x7fffffff) % 1000);
    }

    private static boolean isOurs(StatusBarNotification sbn) {
        String ch = sbn.getNotification().getChannelId();
        return CH_MESSAGES.equals(ch) || CH_ACTIVITY.equals(ch);
    }

    /**
     * The same message can arrive directly, through the relay and as a wake-up ping. Remembers what was shown
     * (also across process restarts) and returns false if this key was already on screen once.
     */
    static synchronized boolean claimKey(Context ctx, String key) {
        if (key == null || key.isEmpty()) return true;
        SharedPreferences p = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        JSONArray cur;
        try {
            cur = new JSONArray(p.getString(KEY_SHOWN, "[]"));
        } catch (Exception e) {
            cur = new JSONArray();
        }
        for (int i = 0; i < cur.length(); i++) if (key.equals(cur.optString(i))) return false;
        JSONArray next = new JSONArray();
        for (int i = Math.max(0, cur.length() - MAX_SHOWN + 1); i < cur.length(); i++) next.put(cur.optString(i));
        next.put(key);
        p.edit().putString(KEY_SHOWN, next.toString()).apply();
        return true;
    }

    private static String checkCanPostReason(Context ctx, String channel) {
        if (!hasPostNotificationsPermission(ctx)) return "permission";
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return "disabled";
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (!isChannelEnabled(nm, channel)) return "channel_muted";
        }
        return null;
    }

    private static void updateGroupSummary(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return;
            int count = 0;
            for (StatusBarNotification sbn : nm.getActiveNotifications()) {
                int id = sbn.getId();
                if (isOurs(sbn)
                    && id != SUMMARY_ID
                    && id != KeepAliveService.CLOSED_ID) {
                    count++;
                }
            }
            if (count >= 2) {
                Notification summary = new NotificationCompat.Builder(ctx, CH_MESSAGES)
                    .setSmallIcon(R.drawable.ic_stat_heart)
                    .setColor(0xFF6B3FA0)
                    .setContentTitle("OnePair")
                    .setContentText(count + " new notifications")
                    .setGroup(GROUP_MESSAGES)
                    .setGroupSummary(true)
                    .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setContentIntent(activityIntentStatic(ctx, SUMMARY_ID, null, null))
                    .build();
                NotificationManagerCompat.from(ctx).notify(SUMMARY_ID, summary);
            } else {
                nm.cancel(SUMMARY_ID);
            }
        } catch (Exception ignored) {
        }
    }

    static String postAlert(Context ctx, String title, String body, String route, String pairId, String sender, String kind, long ts, int explicitId, boolean recordReal) {
        return postAlert(ctx, title, body, route, pairId, sender, kind, ts, explicitId, recordReal, null, null);
    }

    /** `key` stops duplicates; notifications sharing a `slot` replace each other instead of stacking. */
    static String postAlert(Context ctx, String title, String body, String route, String pairId, String sender, String kind, long ts, int explicitId, boolean recordReal, String key, String slot) {
        createChannels(ctx);
        // The test alert checks the channel that matters most.
        String channel = "event".equals(kind) && key != null ? CH_ACTIVITY : CH_MESSAGES;
        String blocked = checkCanPostReason(ctx, channel);
        if (blocked != null) return blocked;
        if (!claimKey(ctx, key)) return null;

        wakePulse(ctx, "alert", 3000L);
        String safeTitle = (title == null || title.isEmpty()) ? "OnePair" : title;
        String safeBody = body == null ? "" : body;
        long msgTs = ts > 0 ? ts : System.currentTimeMillis();

        Notification publicVersion = new NotificationCompat.Builder(ctx, channel)
            .setSmallIcon(R.drawable.ic_stat_heart)
            .setColor(0xFF6B3FA0)
            .setContentTitle("OnePair")
            .setContentText(CH_ACTIVITY.equals(channel) ? "New activity" : "New message")
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build();

        try {
            int nid;
            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, channel)
                .setSmallIcon(R.drawable.ic_stat_heart)
                .setColor(0xFF6B3FA0)
                .setContentTitle(safeTitle)
                .setContentText(safeBody)
                .setWhen(msgTs)
                .setShowWhen(true)
                .setOnlyAlertOnce(false)
                .setAutoCancel(true)
                .setPriority(CH_ACTIVITY.equals(channel) ? NotificationCompat.PRIORITY_DEFAULT : NotificationCompat.PRIORITY_HIGH)
                .setCategory(CH_ACTIVITY.equals(channel) ? NotificationCompat.CATEGORY_SOCIAL : NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(publicVersion)
                .setGroup(GROUP_MESSAGES)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN);

            if ("message".equals(kind) && pairId != null && !pairId.isEmpty()) {
                nid = pairNotificationId(pairId);
                String who = (sender == null || sender.isEmpty()) ? safeTitle : sender;
                List<MsgLine> lines;
                synchronized (pairLines) {
                    lines = pairLines.get(pairId);
                    if (lines == null) {
                        lines = new ArrayList<>();
                        pairLines.put(pairId, lines);
                    }
                    lines.add(new MsgLine(who, safeBody, msgTs));
                    while (lines.size() > MAX_PAIR_LINES) lines.remove(0);
                    lines = new ArrayList<>(lines);
                }
                Person me = new Person.Builder().setName("You").setKey("me").build();
                Person peerPerson = new Person.Builder().setName(who).setKey(pairId).build();
                NotificationCompat.MessagingStyle style = new NotificationCompat.MessagingStyle(me);
                for (MsgLine line : lines) {
                    style.addMessage(line.text, line.ts, peerPerson);
                }
                b.setStyle(style);
            } else {
                nid = slot != null && !slot.isEmpty() ? 6000 + (((pairId + "|" + slot).hashCode() & 0x7fffffff) % 2000) : explicitId >= 2000 ? explicitId : 4000 + ((nextEventId.getAndIncrement() & 0x7fffffff) % 2000);
                b.setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody));
            }
            b.setContentIntent(activityIntentStatic(ctx, nid, null, route));
            NotificationManagerCompat.from(ctx).notify(nid, b.build());
            if (recordReal) lastRealNotifyAt = System.currentTimeMillis();
            updateGroupSummary(ctx);
            return null;
        } catch (SecurityException e) {
            return "permission";
        }
    }

    @PluginMethod
    public void show(PluginCall call) {
        Context ctx = getContext();
        String title = call.getString("title", "OnePair");
        String body = call.getString("body", "");
        String route = call.getString("route", null);
        String pairId = call.getString("pairId", null);
        String sender = call.getString("sender", title);
        String kind = call.getString("kind", "event");
        Long tsObj = call.getLong("ts", System.currentTimeMillis());
        long ts = tsObj != null ? tsObj : System.currentTimeMillis();
        Integer idObj = call.getInt("id", 0);
        int explicitId = idObj != null ? idObj : 0;

        String err = postAlert(ctx, title, body, route, pairId, sender, kind, ts, explicitId, true, call.getString("key", null), call.getString("slot", null));
        JSObject r = new JSObject();
        if (err == null) {
            r.put("shown", true);
        } else {
            r.put("shown", false);
            r.put("reason", err);
        }
        call.resolve(r);
    }

    @PluginMethod
    public void sendTestNotification(PluginCall call) {
        String err = postAlert(
            getContext(),
            "OnePair test alert",
            "Notifications are working properly ✓",
            null,
            null,
            "OnePair",
            "event",
            System.currentTimeMillis(),
            5999,
            false
        );
        JSObject r = new JSObject();
        if (err == null) {
            r.put("shown", true);
        } else {
            r.put("shown", false);
            r.put("reason", err);
        }
        call.resolve(r);
    }

    @PluginMethod
    public void showCall(PluginCall call) {
        Context ctx = getContext();
        wakePulse(ctx, "call", 5000L);
        String name = call.getString("name", "Your pair");
        boolean video = Boolean.TRUE.equals(call.getBoolean("video", false));

        Intent decline = new Intent(ACTION_DECLINE).setPackage(ctx.getPackageName());
        PendingIntent declinePi = PendingIntent.getBroadcast(ctx, 2, decline, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent ringing = activityIntent(3, "show");

        Person caller = new Person.Builder().setName(name).setImportant(true).build();
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CH_CALLS)
            .setSmallIcon(R.drawable.ic_stat_heart)
            .setColor(0xFF6B3FA0)
            .setContentTitle(name)
            .setContentText(video ? "Incoming video call" : "Incoming voice call")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(ringing)
            // Android 14+: shown full-screen only if the user allowed it; otherwise a persistent heads-up.
            .setFullScreenIntent(ringing, true)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, declinePi, activityIntent(4, "answer")).setIsVideo(video));
        try {
            Notification n = b.build();
            n.flags |= Notification.FLAG_INSISTENT; // keep ringing until answered/declined
            // CallStyle needs to be attached to a foreground service to stay on screen – use the keep-alive one.
            if (!KeepAliveService.showRinging(ctx, n)) {
                Notification standalone = b.setTimeoutAfter(50_000).build();
                standalone.flags |= Notification.FLAG_INSISTENT;
                NotificationManagerCompat.from(ctx).notify(CALL_ID, standalone);
            }
            lastRealNotifyAt = System.currentTimeMillis();
            call.resolve();
        } catch (SecurityException e) {
            call.reject("Notification permission not granted");
        }
    }

    static void stopRinging(Context ctx) {
        NotificationManagerCompat.from(ctx).cancel(CALL_ID);
        KeepAliveService.stopRinging(ctx);
    }

    /** Chat is on screen: remove message notifications for that pair (or all pairs if pairId is omitted). */
    @PluginMethod
    public void clearMessages(PluginCall call) {
        Context ctx = getContext();
        String pairId = call.getString("pairId", null);
        NotificationManager nm = Build.VERSION.SDK_INT >= 26 ? ctx.getSystemService(NotificationManager.class) : null;
        if (pairId != null && !pairId.isEmpty()) {
            synchronized (pairLines) {
                pairLines.remove(pairId);
            }
            NotificationManagerCompat.from(ctx).cancel(pairNotificationId(pairId));
        } else {
            synchronized (pairLines) {
                pairLines.clear();
            }
            if (nm != null) {
                for (StatusBarNotification sbn : nm.getActiveNotifications()) {
                    if (isOurs(sbn)) {
                        nm.cancel(sbn.getTag(), sbn.getId());
                    }
                }
            }
        }
        updateGroupSummary(ctx);
        call.resolve();
    }

    @PluginMethod
    public void cancelCall(PluginCall call) {
        stopRinging(getContext());
        Activity a = getActivity();
        if (a != null && Build.VERSION.SDK_INT >= 27) {
            a.runOnUiThread(() -> {
                a.setShowWhenLocked(false);
                a.setTurnScreenOn(false);
            });
        }
        call.resolve();
    }

    @PluginMethod
    public void notificationStatus(PluginCall call) {
        Context ctx = getContext();
        createChannels(ctx);
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        NotificationManager nm = Build.VERSION.SDK_INT >= 26 ? ctx.getSystemService(NotificationManager.class) : null;
        boolean messagesEnabled = true;
        int messagesImportance = NotificationManagerCompat.IMPORTANCE_HIGH;
        boolean callsEnabled = true;
        if (Build.VERSION.SDK_INT >= 26 && nm != null) {
            NotificationChannel m = nm.getNotificationChannel(CH_MESSAGES);
            if (m != null) {
                messagesImportance = m.getImportance();
                messagesEnabled = messagesImportance != NotificationManager.IMPORTANCE_NONE;
            }
            NotificationChannel c = nm.getNotificationChannel(CH_CALLS);
            if (c != null) {
                callsEnabled = c.getImportance() != NotificationManager.IMPORTANCE_NONE;
            }
        }
        JSObject r = new JSObject();
        r.put("permissionGranted", hasPostNotificationsPermission(ctx));
        r.put("notificationsEnabled", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
        r.put("messagesEnabled", messagesEnabled);
        r.put("messagesImportance", messagesImportance);
        r.put("callsEnabled", callsEnabled);
        r.put("serviceRunning", KeepAliveService.running);
        r.put("unrestrictedBattery", pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName()));
        r.put("hidden", computeHidden(ctx));
        call.resolve(r);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent i;
            if (Build.VERSION.SDK_INT >= 26) {
                i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
            }
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        }
        call.resolve();
    }

    @PluginMethod
    public void getVisibility(PluginCall call) {
        JSObject r = new JSObject();
        r.put("hidden", computeHidden(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void configureBackground(PluginCall call) {
        boolean keepAlive = Boolean.TRUE.equals(call.getBoolean("keepAlive", true));
        boolean ntfyEnabled = Boolean.TRUE.equals(call.getBoolean("ntfyEnabled", false));
        String ntfyServer = call.getString("ntfyServer", "https://ntfy.sh");
        JSArray topicsArr = call.getArray("ntfyTopics", new JSArray());
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < topicsArr.length(); i++) {
            String t = topicsArr.optString(i, "").trim();
            if (t.isEmpty()) continue;
            if (sb.length() > 0) sb.append(',');
            sb.append(t);
        }
        prefs().edit()
            .putBoolean(KEY_KEEP_ALIVE, keepAlive)
            .putBoolean(KEY_NTFY_ENABLED, ntfyEnabled)
            .putString(KEY_NTFY_SERVER, ntfyServer != null ? ntfyServer.trim() : "https://ntfy.sh")
            .putString(KEY_NTFY_TOPICS, sb.toString())
            .putString(KEY_NTFY_KEYS, call.getObject("ntfyKeys", new JSObject()).toString())
            .putBoolean(KEY_ACTIVITY_ALERTS, Boolean.TRUE.equals(call.getBoolean("activityAlerts", true)))
            .apply();
        KeepAliveService.reconfigure(getContext());
        call.resolve();
    }

    /**
     * Publishes a wake-up ping. ntfy.sh refuses publishes made by web pages (anything with an Origin header, which the
     * WebView always adds), so the app sends them as an ordinary HTTP client instead.
     */
    @PluginMethod
    public void publishPing(PluginCall call) {
        String url = call.getString("url", "");
        String body = call.getString("body", "");
        JSObject headers = call.getObject("headers", new JSObject());
        new Thread(() -> {
            java.net.HttpURLConnection conn = null;
            try {
                conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(15_000);
                conn.setReadTimeout(15_000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
                for (java.util.Iterator<String> it = headers.keys(); it.hasNext(); ) {
                    String k = it.next();
                    conn.setRequestProperty(k, headers.optString(k));
                }
                byte[] bytes = body.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (java.io.OutputStream out = conn.getOutputStream()) {
                    out.write(bytes);
                }
                JSObject res = new JSObject();
                res.put("status", conn.getResponseCode());
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Ping failed");
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "onepair-ping").start();
    }

    @PluginMethod
    public void updateKeepAliveStatus(PluginCall call) {
        String title = call.getString("title", "OnePair is reachable");
        String text = call.getString("text", "Listening for messages and calls");
        KeepAliveService.updateStatus(getContext(), title, text);
        call.resolve();
    }

    @PluginMethod
    public void startKeepAlive(PluginCall call) {
        try {
            KeepAliveService.start(getContext(), Boolean.TRUE.equals(call.getBoolean("callAudio", false)), Boolean.TRUE.equals(call.getBoolean("callVideo", false)));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void stopKeepAlive(PluginCall call) {
        KeepAliveService.stop(getContext());
        call.resolve();
    }

    @PluginMethod
    public void batteryStatus(PluginCall call) {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        JSObject r = new JSObject();
        r.put("unrestricted", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        r.put("serviceRunning", KeepAliveService.running);
        call.resolve(r);
    }

    /** WebView ignores <a download> for blob: URLs, so let the user pick where to save via the system file picker. */
    @PluginMethod
    public void saveFile(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType(call.getString("mime", "application/octet-stream"));
        i.putExtra(Intent.EXTRA_TITLE, call.getString("name", "onepair-file"));
        startActivityForResult(call, i, "saveFileResult");
    }

    @ActivityCallback
    private void saveFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() != null ? result.getData().getData() : null;
        JSObject r = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            r.put("saved", false);
            call.resolve(r);
            return;
        }
        new Thread(() -> {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("Cannot open " + uri);
                out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
                r.put("saved", true);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Could not save file: " + e.getMessage());
            }
        }).start();
    }

    private void closeSaveSession(String id) {
        saveUris.remove(id);
        OutputStream os = saveStreams.remove(id);
        if (os != null) {
            try {
                os.close();
            } catch (Exception ignored) {
            }
        }
    }

    /** Opens the system "Save as" picker and returns a session id for chunked streaming writes. */
    @PluginMethod
    public void startSaveFile(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType(call.getString("mime", "application/octet-stream"));
        i.putExtra(Intent.EXTRA_TITLE, call.getString("name", "onepair-file"));
        startActivityForResult(call, i, "startSaveFileResult");
    }

    @ActivityCallback
    private void startSaveFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() != null ? result.getData().getData() : null;
        JSObject r = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            r.put("saved", false);
            call.resolve(r);
            return;
        }
        String id = UUID.randomUUID().toString();
        saveUris.put(id, uri);
        r.put("saved", true);
        r.put("id", id);
        call.resolve(r);
    }

    /** Writes a base64 chunk to a streaming save session; flushes & closes on done=true, cancels on abort=true. */
    @PluginMethod
    public void writeSaveChunk(PluginCall call) {
        String id = call.getString("id", "");
        if (id.isEmpty()) {
            call.reject("Missing save session id");
            return;
        }
        boolean abort = Boolean.TRUE.equals(call.getBoolean("abort", false));
        boolean done = Boolean.TRUE.equals(call.getBoolean("done", false));
        String data = call.getString("data", "");
        saveExecutor.execute(() -> {
            if (abort) {
                closeSaveSession(id);
                JSObject r = new JSObject();
                r.put("ok", true);
                call.resolve(r);
                return;
            }
            try {
                OutputStream os = saveStreams.get(id);
                if (os == null) {
                    Uri uri = saveUris.get(id);
                    if (uri == null) throw new IOException("Save session expired");
                    OutputStream raw = getContext().getContentResolver().openOutputStream(uri, "wt");
                    if (raw == null) throw new IOException("Cannot open " + uri);
                    os = new BufferedOutputStream(raw, 65536);
                    saveStreams.put(id, os);
                }
                if (data != null && !data.isEmpty()) {
                    os.write(Base64.decode(data, Base64.DEFAULT));
                }
                if (done) {
                    os.flush();
                    closeSaveSession(id);
                }
                JSObject r = new JSObject();
                r.put("ok", true);
                call.resolve(r);
            } catch (Exception e) {
                closeSaveSession(id);
                call.reject("Could not save file: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        }
        call.resolve();
    }

    // ---------- WhatsApp & custom sticker folder SAF bridge ----------

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private JSONArray loadSavedFolders() {
        try {
            return new JSONArray(prefs().getString(KEY_STICKER_FOLDERS, "[]"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private void saveFolders(JSONArray arr) {
        prefs().edit().putString(KEY_STICKER_FOLDERS, arr.toString()).apply();
    }

    private boolean isTreePersisted(String treeUri) {
        for (UriPermission p : getContext().getContentResolver().getPersistedUriPermissions()) {
            if (p.isReadPermission() && p.getUri().toString().equals(treeUri)) return true;
        }
        return false;
    }

    @PluginMethod
    public void getStickerFolders(PluginCall call) {
        JSONArray saved = loadSavedFolders();
        JSArray out = new JSArray();
        JSONArray pruned = new JSONArray();
        for (int i = 0; i < saved.length(); i++) {
            JSONObject obj = saved.optJSONObject(i);
            if (obj == null) continue;
            String uri = obj.optString("treeUri", "");
            if (uri.isEmpty() || !isTreePersisted(uri)) continue;
            pruned.put(obj);
            JSObject j = new JSObject();
            j.put("treeUri", uri);
            j.put("label", obj.optString("label", "WhatsApp Stickers"));
            j.put("source", obj.optString("source", "whatsapp"));
            out.put(j);
        }
        if (pruned.length() != saved.length()) saveFolders(pruned);
        JSObject r = new JSObject();
        r.put("folders", out);
        call.resolve(r);
    }

    @PluginMethod
    public void pickStickerFolder(PluginCall call) {
        String source = call.getString("source", "whatsapp");
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        if (Build.VERSION.SDK_INT >= 26) {
            String docId = null;
            if ("whatsapp".equals(source)) {
                if (new File("/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Stickers").exists()) {
                    docId = "primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Stickers";
                } else if (new File("/storage/emulated/0/WhatsApp/Media/WhatsApp Stickers").exists()) {
                    docId = "primary:WhatsApp/Media/WhatsApp Stickers";
                } else {
                    docId = "primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Stickers";
                }
            } else if ("whatsapp_business".equals(source)) {
                if (new File("/storage/emulated/0/Android/media/com.whatsapp.w4b/WhatsApp Business/Media/WhatsApp Business Stickers").exists()) {
                    docId = "primary:Android/media/com.whatsapp.w4b/WhatsApp Business/Media/WhatsApp Business Stickers";
                } else {
                    docId = "primary:Android/media/com.whatsapp.w4b/WhatsApp Business/Media/WhatsApp Business Stickers";
                }
            }
            if (docId != null) {
                Uri initial = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", docId);
                i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, initial);
            }
        }
        startActivityForResult(call, i, "pickStickerFolderResult");
    }

    @ActivityCallback
    private void pickStickerFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() != null ? result.getData().getData() : null;
        JSObject r = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            r.put("granted", false);
            call.resolve(r);
            return;
        }
        try {
            int flags = result.getData().getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION;
            getContext().getContentResolver().takePersistableUriPermission(uri, flags == 0 ? Intent.FLAG_GRANT_READ_URI_PERMISSION : flags);
        } catch (Exception ignored) {
            // Some third-party file providers don't support persistable URI grants; still usable for this session.
        }
        String source = call.getString("source", "whatsapp");
        String label = folderLabelFromTree(uri, source);
        try {
            JSONArray saved = loadSavedFolders();
            JSONArray next = new JSONArray();
            JSONObject entry = new JSONObject();
            entry.put("treeUri", uri.toString());
            entry.put("label", label);
            entry.put("source", source);
            next.put(entry);
            for (int i = 0; i < saved.length(); i++) {
                JSONObject o = saved.optJSONObject(i);
                if (o != null && !uri.toString().equals(o.optString("treeUri"))) next.put(o);
            }
            saveFolders(next);
        } catch (Exception ignored) {
        }
        r.put("granted", true);
        r.put("treeUri", uri.toString());
        r.put("label", label);
        r.put("source", source);
        call.resolve(r);
    }

    private String folderLabelFromTree(Uri tree, String source) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(tree);
            int slash = docId.lastIndexOf('/');
            String seg = slash >= 0 ? docId.substring(slash + 1) : docId;
            if (!seg.isEmpty() && !"primary:".equals(seg)) return seg;
        } catch (Exception ignored) {
        }
        return "whatsapp_business".equals(source) ? "WhatsApp Business" : "WhatsApp Stickers";
    }

    private static class StickerMeta {
        String uri;
        String name;
        String mime;
        long size;
        long modified;
        String pack;
    }

    private static boolean isSupportedStickerName(String name) {
        if (name == null || name.startsWith(".")) return false;
        String lower = name.toLowerCase(Locale.ROOT);
        return lower.endsWith(".webp") || lower.endsWith(".png") || lower.endsWith(".gif");
    }

    private void queryStickerDir(Uri tree, String parentDocId, String pack, int depth, List<StickerMeta> out) {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocId);
        String[] projection = new String[]{
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };
        try (Cursor c = getContext().getContentResolver().query(childrenUri, projection, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? 0L : c.getLong(3);
                long modified = c.isNull(4) ? 0L : c.getLong(4);
                if (name == null || name.startsWith(".")) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (depth < 1 && !"Sent".equalsIgnoreCase(name) && !"Private".equalsIgnoreCase(name)) {
                        queryStickerDir(tree, docId, name, depth + 1, out);
                    }
                    continue;
                }
                if (!isSupportedStickerName(name) || size <= 0 || size > MAX_STICKER_BYTES) continue;
                StickerMeta m = new StickerMeta();
                m.uri = DocumentsContract.buildDocumentUriUsingTree(tree, docId).toString();
                m.name = name;
                m.mime = mime != null ? mime : guessMime(name);
                m.size = size;
                m.modified = modified;
                m.pack = pack;
                out.add(m);
            }
        } catch (Exception ignored) {
        }
    }

    private static String guessMime(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".png")) return "image/png";
        return "image/webp";
    }

    @PluginMethod
    public void listStickerFolder(PluginCall call) {
        String treeStr = call.getString("treeUri", "");
        if (treeStr.isEmpty()) {
            call.reject("Missing treeUri");
            return;
        }
        new Thread(() -> {
            try {
                Uri tree = Uri.parse(treeStr);
                String rootId = DocumentsContract.getTreeDocumentId(tree);
                String defaultPack = folderLabelFromTree(tree, "whatsapp");
                List<StickerMeta> found = new ArrayList<>();
                queryStickerDir(tree, rootId, defaultPack, 0, found);
                Collections.sort(found, (a, b) -> Long.compare(b.modified, a.modified));
                JSArray files = new JSArray();
                for (StickerMeta m : found) {
                    JSObject o = new JSObject();
                    o.put("uri", m.uri);
                    o.put("name", m.name);
                    o.put("mime", m.mime);
                    o.put("size", m.size);
                    o.put("modified", m.modified);
                    o.put("pack", m.pack);
                    files.put(o);
                }
                JSObject r = new JSObject();
                r.put("files", files);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Could not read sticker folder: " + e.getMessage());
            }
        }).start();
    }

    private static boolean isAnimatedWebpBytes(byte[] b) {
        if (b.length < 16) return false;
        if (b[0] != 'R' || b[1] != 'I' || b[2] != 'F' || b[3] != 'F') return false;
        if (b[8] != 'W' || b[9] != 'E' || b[10] != 'B' || b[11] != 'P') return false;
        int limit = Math.min(b.length - 4, 512);
        for (int i = 12; i < limit; i++) {
            if (b[i] == 'A' && b[i + 1] == 'N' && b[i + 2] == 'I' && b[i + 3] == 'M') return true;
        }
        return false;
    }

    private static String sniffMime(byte[] b, String fallback) {
        if (b.length >= 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F'
            && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return "image/webp";
        if (b.length >= 4 && b[0] == 'G' && b[1] == 'I' && b[2] == 'F' && b[3] == '8') return "image/gif";
        if (b.length >= 8 && (b[0] & 0xFF) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "image/png";
        return fallback != null && !fallback.isEmpty() ? fallback : "image/webp";
    }

    private static String sha256Hex(byte[] b) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] dig = md.digest(b);
        StringBuilder sb = new StringBuilder(dig.length * 2);
        for (byte x : dig) sb.append(String.format(Locale.ROOT, "%02x", x & 0xFF));
        return sb.toString();
    }

    private static byte[] readCapped(InputStream in, long maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        long total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > maxBytes) return null;
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    @PluginMethod
    public void readStickerBatch(PluginCall call) {
        JSArray req = call.getArray("items");
        if (req == null) {
            call.reject("Missing items");
            return;
        }
        new Thread(() -> {
            JSArray out = new JSArray();
            int count = Math.min(req.length(), 15);
            for (int i = 0; i < count; i++) {
                try {
                    JSONObject item = req.getJSONObject(i);
                    String uriStr = item.getString("uri");
                    String name = item.optString("name", "sticker.webp");
                    String fallbackMime = item.optString("mime", guessMime(name));
                    String pack = item.optString("pack", "WhatsApp Stickers");
                    byte[] bytes;
                    try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(uriStr))) {
                        if (in == null) continue;
                        bytes = readCapped(in, MAX_STICKER_BYTES);
                    }
                    if (bytes == null || bytes.length == 0) continue;
                    String mime = sniffMime(bytes, fallbackMime);
                    boolean animated = "image/gif".equals(mime) || isAnimatedWebpBytes(bytes);
                    JSObject j = new JSObject();
                    j.put("uri", uriStr);
                    j.put("name", name);
                    j.put("mime", mime);
                    j.put("pack", pack);
                    j.put("hash", sha256Hex(bytes));
                    j.put("animated", animated);
                    j.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    out.put(j);
                } catch (Exception ignored) {
                    // Skip unreadable individual files so one bad file doesn't stop a 500-sticker import.
                }
            }
            JSObject r = new JSObject();
            r.put("items", out);
            call.resolve(r);
        }).start();
    }

    static void emitCaffeineDelta(String day, int delta) {
        OnePairNativePlugin inst = instance;
        if (inst == null || !webAlive) return;
        mainHandler.post(() -> {
            OnePairNativePlugin cur = instance;
            if (cur == null || !webAlive) return;
            JSObject data = new JSObject();
            data.put("day", day);
            data.put("delta", delta);
            cur.notifyListeners("caffeineDelta", data, false);
        });
    }

    @PluginMethod
    public void syncCaffeineWidgets(PluginCall call) {
        String raw = call.getString("snapshot", null);
        if (raw == null || raw.isEmpty()) {
            call.reject("Missing snapshot");
            return;
        }
        try {
            JSONObject snap = new JSONObject(raw);
            CaffeineWidgetStore.syncFromWeb(getContext(), snap);
            CaffeineWidgetBase.refreshAll(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("Invalid caffeine snapshot: " + e.getMessage());
        }
    }

    @PluginMethod
    public void drainCaffeineDeltas(PluginCall call) {
        JSONArray arr = CaffeineWidgetStore.drainPendingDeltas(getContext());
        JSArray out = new JSArray();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) continue;
            JSObject item = new JSObject();
            item.put("day", obj.optString("day", ""));
            item.put("delta", obj.optInt("delta", 0));
            out.put(item);
        }
        JSObject r = new JSObject();
        r.put("deltas", out);
        call.resolve(r);
    }

    @PluginMethod
    public void pinCaffeineWidget(PluginCall call) {
        JSObject r = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            r.put("supported", false);
            r.put("requested", false);
            call.resolve(r);
            return;
        }
        Context ctx = getContext();
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        if (mgr == null || !mgr.isRequestPinAppWidgetSupported()) {
            r.put("supported", false);
            r.put("requested", false);
            call.resolve(r);
            return;
        }
        String size = call.getString("size", "2x2");
        Class<?> cls = "1x1".equals(size)
            ? CaffeineWidget1x1.class
            : "4x4".equals(size)
                ? CaffeineWidget4x4.class
                : CaffeineWidget2x2.class;
        boolean ok = mgr.requestPinAppWidget(new ComponentName(ctx, cls), null, null);
        r.put("supported", true);
        r.put("requested", ok);
        call.resolve(r);
    }
}
