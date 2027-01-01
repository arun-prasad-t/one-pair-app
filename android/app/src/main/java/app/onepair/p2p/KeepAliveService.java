package app.onepair.p2p;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Foreground service that keeps OnePair alive in the background so messages & calls arrive:
 *  • wakes the throttled WebView JS loop every 25s for P2P heartbeats & zombie-link recovery
 *  • listens for OS network changes via ConnectivityManager.NetworkCallback to trigger instant reconnects
 *  • optionally runs a lightweight built-in ntfy SSE listener (no separate app needed)
 *  • never falsely displays "reachable" if Android killed the WebView process
 *  • holds microphone/camera FGS types during active calls
 */
public class KeepAliveService extends Service {
    static final String CHANNEL = "connection_v2";
    static final String CHANNEL_LEGACY = "connection";
    static final int ID = 4242;
    static final int CLOSED_ID = 4243;
    static final String EXTRA_CALL_AUDIO = "callAudio";
    static final String EXTRA_CALL_VIDEO = "callVideo";

    static volatile boolean running = false;
    static volatile boolean lastAudio = false;
    static volatile boolean lastVideo = false;
    static volatile String statusTitle = "OnePair is reachable";
    static volatile String statusText = "Listening for messages and calls";
    private static volatile KeepAliveService activeService = null;
    private static volatile boolean ringingActive = false;

    private ScheduledExecutorService ticker;
    private ConnectivityManager.NetworkCallback netCallback;
    private volatile long lastNetTickAt = 0L;
    private volatile boolean deadNotified = false;

    // Built-in ntfy SSE listener state
    private final Object ntfyLock = new Object();
    private Thread ntfyThread;
    private volatile HttpURLConnection activeNtfyConn;
    private volatile boolean ntfyStop = false;
    private volatile boolean ntfyActive = false;
    private volatile int ntfyEpoch = 0;
    private final LinkedHashSet<String> seenNtfyIds = new LinkedHashSet<>();

    public static void start(Context ctx, boolean callAudio, boolean callVideo) {
        Intent i = new Intent(ctx, KeepAliveService.class);
        i.putExtra(EXTRA_CALL_AUDIO, callAudio);
        i.putExtra(EXTRA_CALL_VIDEO, callVideo);
        ContextCompat.startForegroundService(ctx, i);
    }

    public static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, KeepAliveService.class));
    }

    static void reconfigure(Context ctx) {
        KeepAliveService s = activeService;
        if (s != null && running) {
            s.syncNtfyThread();
        }
    }

    static void updateStatus(Context ctx, String title, String text) {
        if (title != null && !title.isEmpty()) statusTitle = title;
        if (text != null && !text.isEmpty()) statusText = text;
        if (!running || ringingActive) return;
        try {
            NotificationManagerCompat.from(ctx).notify(ID, buildIdle(ctx, lastAudio));
        } catch (SecurityException ignored) {
        }
    }

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) return;
        try {
            if (nm.getNotificationChannel(CHANNEL_LEGACY) != null) {
                nm.deleteNotificationChannel(CHANNEL_LEGACY);
            }
        } catch (Exception ignored) {
        }
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Background connection", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Keeps OnePair reachable so messages and calls arrive while the app is in the background");
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private PendingIntent openApp() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch != null) launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 1, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Replace the service notification with a ringing CallStyle one (stays on screen, Answer/Decline buttons). */
    static boolean showRinging(Context ctx, Notification ringing) {
        if (!running) return false;
        try {
            ringingActive = true;
            NotificationManagerCompat.from(ctx).notify(ID, ringing);
            return true;
        } catch (SecurityException e) {
            ringingActive = false;
            return false;
        }
    }

    /** Put the normal "reachable" notification back after ringing ends. */
    static void stopRinging(Context ctx) {
        ringingActive = false;
        if (!running) return;
        try {
            NotificationManagerCompat.from(ctx).notify(ID, buildIdle(ctx, lastAudio));
        } catch (SecurityException ignored) {
        }
    }

    static Notification buildIdle(Context ctx, boolean audio) {
        ensureChannel(ctx);
        Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (launch != null) launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(ctx, 1, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String title = audio ? "OnePair call in progress" : statusTitle;
        String text = audio ? "Tap to return to your call" : statusText;
        return new NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_heart)
            .setColor(0xFF6B3FA0)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(open)
            .build();
    }

    static void postPausedNotice(Context ctx, String title, String text) {
        try {
            OnePairNativePlugin.createChannels(ctx);
            if (!OnePairNativePlugin.hasPostNotificationsPermission(ctx)) return;
            Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (launch != null) launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent open = PendingIntent.getActivity(ctx, 5, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification n = new NotificationCompat.Builder(ctx, OnePairNativePlugin.CH_MESSAGES)
                .setSmallIcon(R.drawable.ic_stat_heart)
                .setColor(0xFF6B3FA0)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(open)
                .build();
            NotificationManagerCompat.from(ctx).notify(CLOSED_ID, n);
        } catch (SecurityException ignored) {
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(OnePairNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
    }

    private boolean hasNtfyConfig() {
        SharedPreferences p = prefs();
        if (!p.getBoolean(OnePairNativePlugin.KEY_NTFY_ENABLED, false)) return false;
        String topics = p.getString(OnePairNativePlugin.KEY_NTFY_TOPICS, "");
        return topics != null && !topics.trim().isEmpty();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeService = this;
        registerNetworkCallback();
        startTicker();
    }

    private void registerNetworkCallback() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            netCallback = new ConnectivityManager.NetworkCallback() {
                private void fire() {
                    long now = System.currentTimeMillis();
                    if (now - lastNetTickAt < 2000L) return;
                    lastNetTickAt = now;
                    OnePairNativePlugin.wakePulse(KeepAliveService.this, "net", 8000L);
                    if (OnePairNativePlugin.isWebAlive()) {
                        OnePairNativePlugin.emitKeepAliveTick("network");
                    }
                    kickNtfyStream();
                }

                @Override
                public void onAvailable(@NonNull Network network) {
                    fire();
                }

                @Override
                public void onLost(@NonNull Network network) {
                    fire();
                }

                @Override
                public void onLinkPropertiesChanged(@NonNull Network network, @NonNull LinkProperties linkProperties) {
                    fire();
                }
            };
            cm.registerDefaultNetworkCallback(netCallback);
        } catch (Exception ignored) {
        }
    }

    private void unregisterNetworkCallback() {
        if (netCallback == null) return;
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) cm.unregisterNetworkCallback(netCallback);
        } catch (Exception ignored) {
        }
        netCallback = null;
    }

    private void startTicker() {
        ticker = Executors.newSingleThreadScheduledExecutor();
        ticker.scheduleWithFixedDelay(() -> {
            if (!running) return;
            try {
                if (OnePairNativePlugin.isWebAlive()) {
                    deadNotified = false;
                    if (OnePairNativePlugin.isHiddenNow(KeepAliveService.this)) {
                        OnePairNativePlugin.wakePulse(KeepAliveService.this, "tick", 3000L);
                        OnePairNativePlugin.emitKeepAliveTick("tick");
                    }
                } else {
                    if (ntfyActive) {
                        statusTitle = "OnePair is listening";
                        statusText = "You'll still be notified. Open the app to sync";
                        if (!ringingActive) {
                            try {
                                NotificationManagerCompat.from(KeepAliveService.this).notify(ID, buildIdle(KeepAliveService.this, false));
                            } catch (SecurityException ignored) {
                            }
                        }
                    } else {
                        if (!deadNotified) {
                            deadNotified = true;
                            postPausedNotice(KeepAliveService.this, "OnePair was paused by Android", "Tap to reconnect for messages & calls");
                        }
                        stopSelf();
                    }
                }
            } catch (Exception ignored) {
            }
        }, 25, 25, TimeUnit.SECONDS);
    }

    private int foregroundTypes(boolean audio, boolean video) {
        int type = 0;
        if (Build.VERSION.SDK_INT >= 34) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING;
        else if (Build.VERSION.SDK_INT >= 29) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
        if (Build.VERSION.SDK_INT >= 30) {
            if (audio) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            if (video) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
        }
        return type;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannel(this);
        boolean stickyDeadRestart = (intent == null && !OnePairNativePlugin.isWebAlive());
        boolean audio = intent != null && intent.getBooleanExtra(EXTRA_CALL_AUDIO, false);
        boolean video = intent != null && intent.getBooleanExtra(EXTRA_CALL_VIDEO, false);

        if (stickyDeadRestart) {
            if (hasNtfyConfig()) {
                statusTitle = "OnePair is listening";
                statusText = "You'll still be notified. Open the app to sync";
            } else {
                // Start foreground briefly so Android doesn't throw, inform the user honestly, then stop.
                try {
                    ServiceCompat.startForeground(this, ID, buildIdle(this, false), foregroundTypes(false, false));
                } catch (Exception ignored) {
                }
                postPausedNotice(this, "OnePair was paused by Android", "Tap to reconnect for messages & calls");
                stopSelf();
                return START_NOT_STICKY;
            }
        }

        // If already running without expanding foreground service types, just refresh the notification.
        boolean needsTypeUpgrade = (audio && !lastAudio) || (video && !lastVideo);
        lastAudio = audio;
        lastVideo = video;
        Notification n = buildIdle(this, audio);

        if (running && !needsTypeUpgrade) {
            if (!ringingActive) {
                try {
                    NotificationManagerCompat.from(this).notify(ID, n);
                } catch (SecurityException ignored) {
                }
            }
            syncNtfyThread();
            return START_STICKY;
        }

        int type = foregroundTypes(audio, video);
        try {
            ServiceCompat.startForeground(this, ID, n, type);
            running = true;
        } catch (Exception e) {
            // e.g. started from background on Android 12+, or call types without permission – fall back.
            try {
                ServiceCompat.startForeground(this, ID, n, Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING : 0);
                running = true;
            } catch (Exception ignored) {
                stopSelf();
                return START_NOT_STICKY;
            }
        }
        syncNtfyThread();
        return START_STICKY;
    }

    // ---------- Built-in native ntfy SSE subscriber ----------

    private void kickNtfyStream() {
        // Also cuts short a back-off sleep, which could last a minute after the network came back.
        Thread t = ntfyThread;
        if (t != null) t.interrupt();
        HttpURLConnection conn = activeNtfyConn;
        if (conn != null) {
            new Thread(() -> {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                }
            }).start();
        }
    }

    private void syncNtfyThread() {
        synchronized (ntfyLock) {
            ntfyEpoch++;
            final int myEpoch = ntfyEpoch;
            stopNtfyLocked();
            SharedPreferences p = prefs();
            boolean enabled = p.getBoolean(OnePairNativePlugin.KEY_NTFY_ENABLED, false);
            String server = p.getString(OnePairNativePlugin.KEY_NTFY_SERVER, "https://ntfy.sh");
            String topics = p.getString(OnePairNativePlugin.KEY_NTFY_TOPICS, "");
            if (!enabled || topics == null || topics.trim().isEmpty()) {
                ntfyActive = false;
                return;
            }
            final String cleanServer = (server == null || server.trim().isEmpty() ? "https://ntfy.sh" : server.trim()).replaceAll("/+$", "");
            final String cleanTopics = topics.trim();
            ntfyStop = false;
            ntfyActive = true;
            ntfyThread = new Thread(() -> runNtfyLoop(myEpoch, cleanServer, cleanTopics), "onepair-ntfy");
            ntfyThread.setDaemon(true);
            ntfyThread.start();
        }
    }

    private void stopNtfyLocked() {
        ntfyStop = true;
        ntfyActive = false;
        HttpURLConnection conn = activeNtfyConn;
        activeNtfyConn = null;
        if (conn != null) {
            new Thread(() -> {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                }
            }).start();
        }
        if (ntfyThread != null) {
            ntfyThread.interrupt();
            ntfyThread = null;
        }
    }

    private boolean rememberNtfyId(String id) {
        if (id == null || id.isEmpty()) return true;
        synchronized (seenNtfyIds) {
            if (seenNtfyIds.contains(id)) return false;
            seenNtfyIds.add(id);
            if (seenNtfyIds.size() > 32) {
                Iterator<String> it = seenNtfyIds.iterator();
                if (it.hasNext()) {
                    it.next();
                    it.remove();
                }
            }
            return true;
        }
    }

    private void runNtfyLoop(int epoch, String server, String topics) {
        long backoffMs = 3000L;
        while (!ntfyStop && epoch == ntfyEpoch) {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(server + "/" + topics + "/sse?since=" + sinceParam());
                conn = (HttpURLConnection) url.openConnection();
                activeNtfyConn = conn;
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.setConnectTimeout(15_000);
                conn.setReadTimeout(70_000);
                conn.setUseCaches(false);

                int code = conn.getResponseCode();
                if (code >= 200 && code < 300) {
                    backoffMs = 3000L;
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while (!ntfyStop && epoch == ntfyEpoch && (line = br.readLine()) != null) {
                            if (!line.startsWith("data:")) continue;
                            String json = line.substring(5).trim();
                            if (json.isEmpty()) continue;
                            handleNtfyEvent(json);
                        }
                    }
                }
            } catch (Exception ignored) {
                // Network drop, kick, or timeout — retry with backoff.
            } finally {
                if (activeNtfyConn == conn) activeNtfyConn = null;
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }
            if (ntfyStop || epoch != ntfyEpoch) break;
            try {
                Thread.sleep(backoffMs);
            } catch (InterruptedException e) {
                if (ntfyStop || epoch != ntfyEpoch) break;
            }
            backoffMs = Math.min(backoffMs * 2L, 60_000L);
        }
    }

    /** Resume where we left off, so pings sent while this phone had no network are still delivered. */
    private String sinceParam() {
        long last = prefs().getLong(OnePairNativePlugin.KEY_NTFY_SINCE, 0L);
        long oldest = System.currentTimeMillis() / 1000L - 11 * 3600L; // ntfy keeps messages for 12 hours
        return last <= 0L ? "1m" : String.valueOf(Math.max(last, oldest));
    }

    private byte[] keyFor(String topic) {
        try {
            String k = new JSONObject(prefs().getString(OnePairNativePlugin.KEY_NTFY_KEYS, "{}")).optString(topic, "");
            return k.isEmpty() ? null : Base64.decode(k, Base64.DEFAULT);
        } catch (Exception e) {
            return null;
        }
    }

    /** Opens a ping sealed by the partner's phone (see sealPings in notify.ts), or returns null. */
    private JSONObject openPing(String topic, String message) {
        if (!message.startsWith("1.")) return null;
        byte[] key = keyFor(topic);
        if (key == null) return null;
        try {
            byte[] buf = Base64.decode(message.substring(2), Base64.DEFAULT);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, buf, 0, 12));
            return new JSONObject(new String(c.doFinal(buf, 12, buf.length - 12), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    private void showPing(JSONObject ping) {
        String pairId = ping.optString("p", "");
        String sender = ping.optString("s", "Your pair");
        boolean activity = prefs().getBoolean(OnePairNativePlugin.KEY_ACTIVITY_ALERTS, true);
        JSONArray items = ping.optJSONArray("i");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            boolean event = it.optBoolean("e", false);
            if (event && !activity) continue;
            String key = it.optString("k", "");
            String route = it.has("r") ? it.optString("r") : null;
            OnePairNativePlugin.postAlert(this, it.optString("t", sender), it.optString("b", ""), route, pairId, sender,
                event ? "event" : "message", it.optLong("ts", System.currentTimeMillis()), 0, false, key, event ? slotOf(key) : null);
        }
    }

    /** Mirrors slotOf in notify.ts: repeated updates of these kinds replace the previous one. */
    private static String slotOf(String key) {
        int c = key.indexOf(':');
        String kind = c > 0 ? key.substring(0, c) : "";
        switch (kind) {
            case "coffee": case "mood": case "loc": case "ttt": case "wyr":
            case "tot": case "tod": case "react": case "daily": case "photo":
                return kind;
            default:
                return null;
        }
    }

    private void handleNtfyEvent(String jsonStr) {
        try {
            JSONObject obj = new JSONObject(jsonStr);
            long at = obj.optLong("time", 0L);
            if (at > prefs().getLong(OnePairNativePlugin.KEY_NTFY_SINCE, 0L)) {
                prefs().edit().putLong(OnePairNativePlugin.KEY_NTFY_SINCE, at).apply();
            }
            if (!"message".equals(obj.optString("event", ""))) return;
            String id = obj.optString("id", "");
            if (!rememberNtfyId(id)) return;

            String title = obj.optString("title", "OnePair");
            String body = obj.optString("message", "Open OnePair to sync");
            final JSONObject ping = openPing(obj.optString("topic", ""), body);
            if (ping == null && body.startsWith("1.")) return; // not for us, or damaged
            int priority = obj.optInt("priority", 3);
            if (priority >= 4) OnePairNativePlugin.wakePulse(this, "ntfy", 8000L);
            else OnePairNativePlugin.wakePulse(this, "ntfy", 5000L);

            if (OnePairNativePlugin.isWebAlive()) {
                if (!OnePairNativePlugin.isHiddenNow(this)) {
                    OnePairNativePlugin.emitKeepAliveTick("ntfy");
                    return;
                }
                final long before = OnePairNativePlugin.getLastRealNotifyAt();
                OnePairNativePlugin.wakePulse(this, "ntfy-sync", 9000L);
                OnePairNativePlugin.emitKeepAliveTick("ntfy");
                // Give the app a moment to fetch the real thing; whatever it announces is skipped here by key.
                new Thread(() -> {
                    try {
                        Thread.sleep(6000L);
                    } catch (InterruptedException ignored) {
                        return;
                    }
                    if (!OnePairNativePlugin.isHiddenNow(this)) return;
                    if (ping != null) showPing(ping);
                    else if (OnePairNativePlugin.getLastRealNotifyAt() == before) {
                        OnePairNativePlugin.postAlert(this, title, body, null, null, title, "event", System.currentTimeMillis(), 0, false);
                    }
                }, "onepair-ntfy-fallback").start();
            } else if (ping != null) {
                showPing(ping);
            } else {
                OnePairNativePlugin.postAlert(this, title, body, null, null, title, "event", System.currentTimeMillis(), 0, false);
            }
        } catch (Exception ignored) {
        }
    }

    /**
     * Swiped away from recents: the web layer is gone. With wake-up pings on we keep listening, so messages still
     * notify and sync when the app is opened. Otherwise tell the user they're no longer reachable.
     */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (hasNtfyConfig()) {
            lastAudio = false;
            lastVideo = false;
            updateStatus(this, "OnePair is listening", "You'll still be notified. Open the app to sync");
            super.onTaskRemoved(rootIntent);
            return;
        }
        postPausedNotice(this, "OnePair was closed", "Tap to stay reachable for messages and calls");
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        ringingActive = false;
        unregisterNetworkCallback();
        synchronized (ntfyLock) {
            stopNtfyLocked();
        }
        if (ticker != null) {
            ticker.shutdownNow();
            ticker = null;
        }
        if (activeService == this) activeService = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
