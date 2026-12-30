package app.onepair.p2p;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.Settings;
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

/**
 * Native glue for things the web layer can't do well on Android:
 *  • instant notifications (LocalNotifications routes "now" through AlarmManager → up to a minute late)
 *  • a ringing, full-screen incoming-call notification with Answer / Decline
 *  • the keep-alive foreground service and battery-optimisation exemption
 *  • saving files (backups, chat attachments) through the system "Save as" picker
 *  • persisted SAF folder picker & batched reader for bulk-importing WhatsApp stickers
 */
@CapacitorPlugin(name = "OnePairNative")
public class OnePairNativePlugin extends Plugin {
    static final String CH_MESSAGES = "messages";
    static final String CH_CALLS = "calls_v1";
    static final int CALL_ID = 7000;
    static final String ACTION_DECLINE = "app.onepair.p2p.CALL_DECLINE";
    static final String EXTRA_CALL_ACTION = "onepair_call_action";
    static final String EXTRA_ROUTE = "onepair_route";
    private static final String PREFS_NAME = "onepair_native_prefs";
    private static final String KEY_STICKER_FOLDERS = "sticker_folders";
    private static final long MAX_STICKER_BYTES = 2_500_000L;

    private static OnePairNativePlugin instance;
    private static String pendingAction;
    private static String pendingRoute;
    private BroadcastReceiver declineReceiver;

    @Override
    public void load() {
        instance = this;
        createChannels(getContext());
        declineReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                stopRinging(c);
                emitCallAction("decline");
            }
        };
        ContextCompat.registerReceiver(getContext(), declineReceiver, new IntentFilter(ACTION_DECLINE), ContextCompat.RECEIVER_NOT_EXPORTED);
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
    protected void handleOnDestroy() {
        try {
            getContext().unregisterReceiver(declineReceiver);
        } catch (Exception ignored) {
        }
        if (instance == this) instance = null;
    }

    static void createChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CH_MESSAGES) == null) {
            NotificationChannel m = new NotificationChannel(CH_MESSAGES, "Messages & touches", NotificationManager.IMPORTANCE_HIGH);
            m.setDescription("New messages, touches and missed calls from your pair");
            m.enableVibration(true);
            m.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            nm.createNotificationChannel(m);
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
        return activityIntent(req, callAction, null);
    }

    private PendingIntent activityIntent(int req, String callAction, String route) {
        Context ctx = getContext();
        Intent i = new Intent(ctx, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (callAction != null) i.putExtra(EXTRA_CALL_ACTION, callAction);
        if (route != null) i.putExtra(EXTRA_ROUTE, route);
        return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    @PluginMethod
    public void show(PluginCall call) {
        Context ctx = getContext();
        String body = call.getString("body", "");
        int id = call.getInt("id", (int) (System.currentTimeMillis() % 100000));
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CH_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_heart)
            .setColor(0xFF6B3FA0)
            .setContentTitle(call.getString("title", "OnePair"))
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(activityIntent(100 + id, null, call.getString("route")))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setGroup("onepair-messages");
        try {
            NotificationManagerCompat.from(ctx).notify(id, b.build());
            call.resolve();
        } catch (SecurityException e) {
            call.reject("Notification permission not granted");
        }
    }

    @PluginMethod
    public void showCall(PluginCall call) {
        Context ctx = getContext();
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
            call.resolve();
        } catch (SecurityException e) {
            call.reject("Notification permission not granted");
        }
    }

    static void stopRinging(Context ctx) {
        NotificationManagerCompat.from(ctx).cancel(CALL_ID);
        KeepAliveService.stopRinging(ctx);
    }

    /** Chat is on screen: remove message notifications (keeps the service and call notifications). */
    @PluginMethod
    public void clearMessages(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = getContext().getSystemService(NotificationManager.class);
            for (android.service.notification.StatusBarNotification sbn : nm.getActiveNotifications()) {
                if (CH_MESSAGES.equals(sbn.getNotification().getChannelId())) nm.cancel(sbn.getTag(), sbn.getId());
            }
        }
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
}
