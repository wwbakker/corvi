package nl.wwbakker.corvi;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.service.notification.StatusBarNotification;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * One thing the user should hear of, as the server says it (`Notice` in `apps/api/shapes.json`), and
 * the notification it becomes. Its words are the desktop's.
 */
final class Notice {
    /** The channels: the server decides which notice sounds, and Android how. */
    private static final String SOUND = "sound", SILENT = "silent";
    static final String CONNECTION = "connection";
    /** The tag of what is said about the app itself. The tag of a notice has a line break, and no other has. */
    private static final String UPDATE = "update";
    /** The tag of what stands for all notices of a channel; the channel is also their group. */
    private static final String SUMMARY = "summary";
    /** For {@link #clearSummariesSoon} alone. Notices are shown and taken away on the main thread. */
    private static final Handler TIDYING = new Handler(Looper.getMainLooper());
    private static final long SETTLED_MS = 2000;
    /** What a tapped notification opens, as {@link #about}. */
    static final String ABOUT = "about";
    /** How the kinds begin that no screen of the app tells of: only the notification does. */
    private static final String OF_SCHEDULE = "schedule.";
    private static final List<String> ABOUT_A_WINDOW = List.of("agent.input", "agent.done", "script.ended");

    /** The change or project it is about, by its key in the server's list of terminals (`core/owner.blood`
     * reads it); empty for neither. */
    final String about;
    /** Its id, for the user to read. */
    private final String name;
    private final String kind, window, label, note, reason;
    private final boolean sound;

    Notice(String json) throws JSONException {
        JSONObject said = new JSONObject(json);
        String change = said.optString("change"), project = said.optString("project");
        // One about both, such as a run that a change held up, leads to the change, as on the desktop.
        boolean isOfProject = change.isEmpty() && !project.isEmpty();
        name = isOfProject ? project : change;
        about = isOfProject ? "project/" + said.optString("workspace") + "/" + project : change;
        kind = said.optString("kind");
        window = said.optString("window");
        label = said.getString("label");
        note = said.optString("note").trim();
        reason = said.optString("reason");
        sound = said.getBoolean("sound");
    }

    /** Whether the user sees it in the app already. */
    boolean isOnScreen(Shell shell) {
        return !kind.startsWith(OF_SCHEDULE) && shell.isShowing(about);
    }

    private String body() {
        // What runs by itself is approved where its whole text can be read, which is not here.
        if (kind.equals("schedule.approval")) return note + " Do that in Corvi on a computer.";
        // An event of any other kind carries its own sentence.
        if (!kind.isEmpty() && !ABOUT_A_WINDOW.contains(kind)) return note;
        if (reason.equals("input")) return note.isEmpty() ? "Needs your input" : "Needs your input: " + note;
        if (!note.isEmpty()) return note;
        return reason.equals("done") ? "Done" : "Waiting for you";
    }

    /** One for each window: a newer one takes the place of the one before it. Those of schedules are about no window,
     * and each prompt or script has its own. */
    private String tag() {
        return about + "\n" + (!window.isEmpty() ? window : kind.startsWith(OF_SCHEDULE) ? kind + "\n" + label : kind);
    }

    /** Whether it falls under what is on screen: a key, or what the keys of several begin with, which ends with a slash. */
    static boolean isUnder(String about, String onScreen) {
        return onScreen.endsWith("/") ? about.startsWith(onScreen) : !onScreen.isEmpty() && about.equals(onScreen);
    }

    void show(Context context) {
        Intent open = new Intent(context, MainActivity.class).putExtra(ABOUT, about)
            // Intents that differ only in what they carry are one to Android.
            .setData(new Uri.Builder().scheme("corvi").authority("about").appendPath(about).build());
        String body = body(), channel = sound ? SOUND : SILENT;
        Notification shown = new Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.notice)
            .setContentTitle(label)
            .setContentText(body)
            .setSubText(name.isEmpty() ? null : name)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .setAutoCancel(true)
            .setGroup(channel)
            .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
            .build();
        NotificationManager manager = manager(context);
        manager.notify(tag(), 0, shown);
        // Not again: Android drops what an app changes more than some five times a second.
        if (!hasSummary(manager, channel)) showSummary(context, channel);
        // The one it takes the place of may be of the other channel.
        clearSummariesSoon(context);
    }

    private static boolean hasSummary(NotificationManager manager, String channel) {
        for (StatusBarNotification shown : manager.getActiveNotifications())
            if (SUMMARY.equals(shown.getTag()) && shown.getId() == idOf(channel)) return true;
        return false;
    }

    /** What Android shows for several of a channel. Without one it makes its own, and a tap on that takes all of them
     * away. One group for each channel, since Android puts a whole group among what sounds, or among the rest. */
    private static void showSummary(Context context, String channel) {
        // About neither, which leads to the list of them.
        Intent open = new Intent(context, MainActivity.class).putExtra(ABOUT, "").setData(Uri.parse("corvi://news"));
        // Not `setAutoCancel`: with a summary go all that it stands for.
        manager(context).notify(SUMMARY, idOf(channel), new Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.notice)
            .setContentTitle(channel.equals(SOUND) ? "Corvi needs you" : "News from Corvi")
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .setGroup(channel)
            .setGroupSummary(true)
            .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
            .build());
    }

    private static int idOf(String channel) {
        return channel.equals(SOUND) ? 1 : 2;
    }

    /** Take away what was said about a change or project, because the user is looking at it; empty for neither. What the
     * app does not show stays until the user puts it away. */
    static void clear(Context context, String about) {
        NotificationManager manager = manager(context);
        for (StatusBarNotification shown : manager.getActiveNotifications()) {
            String tag = shown.getTag();
            int end = tag == null ? -1 : tag.indexOf('\n');
            if (end >= 0 && isUnder(tag.substring(0, end), about) && !tag.startsWith(OF_SCHEDULE, end + 1))
                manager.cancel(tag, shown.getId());
        }
        clearSummariesSoon(context);
    }

    /** Take away the summaries that stand for no notice any more, once nothing was shown or taken away for a while. Android
     * lists a new notice a moment later than it is shown, and it would go unread with the summary of its group. */
    private static void clearSummariesSoon(Context context) {
        Context app = context.getApplicationContext();
        TIDYING.removeCallbacksAndMessages(null);
        TIDYING.postDelayed(() -> clearSummaries(manager(app)), SETTLED_MS);
    }

    private static void clearSummaries(NotificationManager manager) {
        Set<String> left = new HashSet<>();
        for (StatusBarNotification shown : manager.getActiveNotifications())
            if (!SUMMARY.equals(shown.getTag())) left.add(shown.getNotification().getGroup());
        for (String channel : List.of(SOUND, SILENT))
            if (!left.contains(channel)) manager.cancel(SUMMARY, idOf(channel));
    }

    /** About the app itself. Silent: it can wait. */
    static void showUpdate(Context context, String title, String text) {
        makeChannels(context);
        // About neither, which leads to the list of them.
        Intent open = new Intent(context, MainActivity.class).putExtra(ABOUT, "").setData(Uri.parse("corvi://update"));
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
