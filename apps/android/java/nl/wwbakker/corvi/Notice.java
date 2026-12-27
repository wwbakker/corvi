package nl.wwbakker.corvi;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.service.notification.StatusBarNotification;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;

/**
 * One thing the user should hear of, as the server says it (`NoticeSchema` in `packages/contracts`), and
 * the notification it becomes. Its words are the desktop's (`noticeText` in `packages/ui-corvi`).
 */
final class Notice {
    /** The channels: the server decides which notice sounds, and Android how. */
    private static final String SOUND = "sound", SILENT = "silent";
    static final String CONNECTION = "connection";
    /** The tag of what is said about the app itself; one about a change has a line break in its tag. */
    private static final String UPDATE = "update";
    /** The change a tapped notification opens. */
    static final String CHANGE = "change";
    private static final List<String> ABOUT_A_WINDOW = List.of("agent.input", "agent.done", "script.ended");

    final String change;
    private final String kind, window, label, note, reason;
    private final boolean sound;

    Notice(String json) throws JSONException {
        JSONObject said = new JSONObject(json);
        change = said.optString("change");
        kind = said.optString("kind");
        window = said.optString("window");
        label = said.getString("label");
        note = said.optString("note").trim();
        reason = said.optString("reason");
        sound = said.getBoolean("sound");
    }

    private String body() {
        // An event of any other kind carries its own sentence.
        if (!kind.isEmpty() && !ABOUT_A_WINDOW.contains(kind)) return note;
        if (reason.equals("input")) return note.isEmpty() ? "Needs your input" : "Needs your input: " + note;
        if (!note.isEmpty()) return note;
        return reason.equals("done") ? "Done" : "Waiting for you";
    }

    /** One for each window: a newer one takes the place of the one before it. */
    private String tag() {
        return change + "\n" + (window.isEmpty() ? kind : window);
    }

    void show(Context context) {
        Intent open = new Intent(context, MainActivity.class).putExtra(CHANGE, change)
            // Intents that differ only in what they carry are one to Android.
            .setData(new Uri.Builder().scheme("corvi").authority("change").appendPath(change).build());
        String body = body();
        Notification shown = new Notification.Builder(context, sound ? SOUND : SILENT)
            .setSmallIcon(R.drawable.notice)
            .setContentTitle(label)
            .setContentText(body)
            .setSubText(change.isEmpty() ? null : change)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .setAutoCancel(true)
            .build();
        manager(context).notify(tag(), 0, shown);
    }

    /** Take away what was said about a change, because the user is looking at it. */
    static void clear(Context context, String change) {
        NotificationManager manager = manager(context);
        for (StatusBarNotification shown : manager.getActiveNotifications())
            if (shown.getTag() != null && shown.getTag().startsWith(change + "\n")) manager.cancel(shown.getTag(), shown.getId());
    }

    /** About the app itself. Silent: it can wait. */
    static void showUpdate(Context context, String title, String text) {
        makeChannels(context);
        // About no change, which leads to the list of them.
        Intent open = new Intent(context, MainActivity.class).putExtra(CHANGE, "").setData(Uri.parse("corvi://update"));
        manager(context).notify(UPDATE, 0, new Notification.Builder(context, SILENT)
            .setSmallIcon(R.drawable.notice)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .setAutoCancel(true)
            .build());
    }

    static void clearUpdate(Context context) {
        manager(context).cancel(UPDATE, 0);
    }

    static void clearAll(Context context) {
        manager(context).cancelAll();
    }

    /** Android wants a service that goes on to show that it does. */
    static Notification connection(Context context) {
        Intent open = new Intent(context, MainActivity.class);
        return new Notification.Builder(context, CONNECTION)
            .setSmallIcon(R.drawable.notice)
            .setContentTitle("Connected to Corvi")
            // Not among the news, where Android would put it.
            .setGroup(CONNECTION)
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .build();
    }

    static void makeChannels(Context context) {
        NotificationChannel connection = new NotificationChannel(CONNECTION, "Connection to Corvi", NotificationManager.IMPORTANCE_LOW);
        connection.setShowBadge(false);
        manager(context).createNotificationChannels(List.of(
            new NotificationChannel(SOUND, "Needs you", NotificationManager.IMPORTANCE_DEFAULT),
            new NotificationChannel(SILENT, "Other news", NotificationManager.IMPORTANCE_LOW),
            connection));
    }

    static NotificationManager manager(Context context) {
        return context.getSystemService(NotificationManager.class);
    }
}
