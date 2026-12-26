package nl.wwbakker.corvi;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;

/** Whether the phone notifies: what the user wants, and what Android allows. */
final class Notices {
    /** As `Notices` in `core/model.blood`. */
    static final byte OFF = 0, ON = 1, BLOCKED = 2, DELAYED = 3;
    static final int REQUEST = 1;
    private static final String WANTED = "wanted";

    private Notices() {}

    static boolean isWanted(Context context) {
        return context.getSharedPreferences("notices", Context.MODE_PRIVATE).getBoolean(WANTED, true);
    }

    static void want(Context context, boolean wanted) {
        context.getSharedPreferences("notices", Context.MODE_PRIVATE).edit().putBoolean(WANTED, wanted).apply();
    }

    static byte state(Context context) {
        if (!isWanted(context)) return OFF;
        if (!Notice.manager(context).areNotificationsEnabled()) return BLOCKED;
        return runsWhileAsleep(context) ? ON : DELAYED;
    }

    /** Whether there is a reason to listen: what Android does not let the phone show is told later, once it
     * does. */
    static boolean isShown(Context context) {
        byte state = state(context);
        return state == ON || state == DELAYED;
    }

    private static boolean runsWhileAsleep(Context context) {
        return context.getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(context.getPackageName());
    }

    /** Ask for the first thing that is missing. Android asks a question at most twice; after that only its
     * settings help, which `insist` opens. */
    static void ask(Activity activity, boolean insist) {
        byte state = state(activity);
        if (state == BLOCKED) {
            boolean asks = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED;
            boolean refused = asks && wasAsked(activity) && !activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
            if (asks && !refused) {
                activity.getSharedPreferences("notices", Context.MODE_PRIVATE).edit().putBoolean("asked", true).apply();
                activity.requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQUEST);
            } else if (insist) {
                open(activity, new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName()));
            }
        } else if (state == DELAYED) askToRunWhileAsleep(activity);
    }

    private static boolean wasAsked(Context context) {
        return context.getSharedPreferences("notices", Context.MODE_PRIVATE).getBoolean("asked", false);
    }

    /** The store's rule against asking for this is for apps that can use a push service. This one is not in
     * the store, and has none. */
    @SuppressLint("BatteryLife")
    private static void askToRunWhileAsleep(Activity activity) {
        open(activity, new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + activity.getPackageName())));
    }

    private static void open(Activity activity, Intent intent) {
        try {
            activity.startActivity(intent);
        } catch (ActivityNotFoundException missing) {
            Log.w("corvi", "this phone has no such settings", missing);
        }
    }
}
