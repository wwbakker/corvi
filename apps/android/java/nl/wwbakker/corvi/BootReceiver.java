package nl.wwbakker.corvi;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Goes on notifying after the phone restarted, and after the app was replaced by a newer one. */
public final class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action))
            NoticeService.update(context);
        // Android closes an app that it replaces, and does not let it open itself again.
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(action) && Updater.wasStarted(context) && Notices.isShown(context))
            Notice.showUpdate(context, "Corvi is updated", "Tap to go on.");
    }
}
