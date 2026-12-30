package app.onepair.p2p;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/**
 * Restores reachability after a reboot or app update:
 *  • if built-in ntfy wake-up pings are enabled, attempts to restart KeepAliveService
 *  • otherwise posts a single gentle tap-to-reconnect notice (Android cannot launch WebRTC silently without user tap)
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }
        SharedPreferences prefs = ctx.getSharedPreferences(OnePairNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        boolean keepAlive = prefs.getBoolean(OnePairNativePlugin.KEY_KEEP_ALIVE, false);
        if (!keepAlive) return;

        boolean ntfyEnabled = prefs.getBoolean(OnePairNativePlugin.KEY_NTFY_ENABLED, false);
        String topics = prefs.getString(OnePairNativePlugin.KEY_NTFY_TOPICS, "");
        if (ntfyEnabled && topics != null && !topics.trim().isEmpty()) {
            try {
                KeepAliveService.start(ctx, false, false);
                return;
            } catch (Exception ignored) {
                // Android 15+/OEM restrictions may block FGS start on boot — fall through to tap notice.
            }
        }
        KeepAliveService.postPausedNotice(ctx, "OnePair is ready", "Tap once to stay reachable for messages & calls");
    }
}
