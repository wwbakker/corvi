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
    }
}
