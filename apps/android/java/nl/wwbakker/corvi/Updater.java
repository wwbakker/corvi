package nl.wwbakker.corvi;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.function.Consumer;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.OkHttpClient;
import okhttp3.Response;

/**
 * Replaces this app by the one the paired computer built. The download goes straight into an install
 * session of Android's, which is given up unless every byte is what the server promised.
 *
 * Everything runs on the main thread except the HTTP callbacks, which post their outcome to it.
 */
final class Updater {
    /** Numbered with `Shell`'s, as in `core/shell.blood`. */
    private static final int PROGRESS = 20, READY = 21, FAILED = 22, INSTALLING = 23;
    private static final String STARTED = "started", TOLD = "told";
    private static final String NOT_INSTALLED = "Android could not install the update.";

    /** Tells the app of one of the events above. */
    interface Listener {
        void tell(int event, byte[] data);
    }

    private final Context context;
    private final Handler main;
    private final OkHttpClient client;
    private final Listener listener;
    private final Consumer<TokenStore.Pairing> refused;

    /** The id of the app the fields below are about. */
    private String taken = "";
    private Call download;
    private int percent;
    /** The session that holds the whole app; -1 when none does. */
    private int ready = -1;
    /** Whether Android has that session: it takes one only once. */
    private boolean committed;
    /** Android's question about it, once there is one. */
    private Intent question;

    Updater(Context context, Handler main, OkHttpClient client, Listener listener, Consumer<TokenStore.Pairing> refused) {
        this.context = context;
        this.main = main;
        this.client = client;
        this.listener = listener;
        this.refused = refused;
        // Of a process that was stopped half way.
        abandonAll();
    }

    /** The id the build gave this app. */
    static String installedId(Context context) {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("update", Context.MODE_PRIVATE);
    }

    /** A view that was made again does not know how far it is. */
    void tellAgain() {
        if (download != null) tell(PROGRESS, percent);
        else if (committed) tell(INSTALLING, question == null ? 0 : 1);
        else if (ready != -1) tellReady();
    }

    void download(TokenStore.Pairing pairing, String offered) {
        cancel();
        String sha256;
        long size;
        try {
            JSONObject app = new JSONObject(offered);
            taken = app.getString("id");
            sha256 = app.getString("sha256");
            size = app.getLong("size");
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        Call call = client.newCall(pairing.request("/api/android-app/file").build());
        download = call;
        percent = 0;
        call.enqueue(new Callback() {
            @Override public void onFailure(Call failed, IOException failure) {
                Log.i("corvi", "the update was not downloaded", failure);
                main.post(() -> failed(call, "The connection was lost. Try again."));
            }

            @Override public void onResponse(Call answered, Response response) {
                try (Response answer = response) {
                    if (answer.code() == 401) {
                        main.post(() -> {
                            if (download == call) refused.accept(pairing);
                        });
                        return;
                    }
                    if (!answer.isSuccessful()) {
                        main.post(() -> failed(call, "Corvi does not have this version any more."));
                        return;
                    }
                    int session = receive(call, answer.body().byteStream(), size, sha256);
                    main.post(() -> received(call, session));
                } catch (WrongContents wrong) {
                    main.post(() -> failed(call, "The download was damaged. Try again."));
                } catch (IOException failure) {
                    Log.i("corvi", "the update was not downloaded whole", failure);
                    boolean full = context.getFilesDir().getUsableSpace() < size;
                    main.post(() -> failed(call, full ? "This phone has too little room." : "The connection was lost. Try again."));
                } catch (RuntimeException refusal) {
                    // Android's, of the session: too many of them, or a phone whose owner forbids installs.
                    Log.w("corvi", "the update could not be kept", refusal);
                    main.post(() -> failed(call, NOT_INSTALLED));
                }
            }
        });
    }

    private static final class WrongContents extends Exception {}

    /** Fill a session with the download, and answer with its id. */
    private int receive(Call call, InputStream from, long size, String sha256) throws IOException, WrongContents {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams asked = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        asked.setAppPackageName(context.getPackageName());
        asked.setSize(size);
        // An app may replace itself without a question. Android can ask one all the same.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            asked.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = installer.createSession(asked);
        boolean whole = false;
        try (PackageInstaller.Session session = installer.openSession(id)) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long done = 0;
            try (OutputStream to = session.openWrite("corvi.apk", 0, size)) {
                byte[] part = new byte[1 << 16];
                for (int length = from.read(part); length != -1; length = from.read(part)) {
                    done += length;
                    if (done > size) throw new WrongContents();
                    digest.update(part, 0, length);
                    to.write(part, 0, length);
                    int now = (int) (done * 100 / size);
                    main.post(() -> progressed(call, now));
                }
                session.fsync(to);
            }
            if (!hex(digest.digest()).equals(sha256)) throw new WrongContents();
            whole = true;
            return id;
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        } finally {
            if (!whole) abandon(id);
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte one : bytes) text.append(String.format("%02x", one));
        return text.toString();
    }

    private void progressed(Call call, int now) {
        if (download != call || now == percent) return;
        percent = now;
        tell(PROGRESS, percent);
    }

    /** A number, and the id of the app it is about. */
    private void tell(int event, int number) {
        byte[] id = taken.getBytes(StandardCharsets.UTF_8);
        byte[] data = new byte[id.length + 1];
        data[0] = (byte) number;
        System.arraycopy(id, 0, data, 1, id.length);
        listener.tell(event, data);
    }

    private void tellReady() {
        listener.tell(READY, taken.getBytes(StandardCharsets.UTF_8));
    }

    private void received(Call call, int session) {
        if (download != call) {
            abandon(session);
            return;
        }
        download = null;
        ready = session;
        tellReady();
    }

    private void failed(Call call, String reason) {
        if (download != call) return;
        download = null;
        fail(reason);
    }

    private void fail(String reason) {
        dropSession();
        listener.tell(FAILED, reason.getBytes(StandardCharsets.UTF_8));
    }

    /** Hand the app to Android, or show its question about it again. When it goes well, this process ends. */
    void install(Activity activity) {
        if (question != null) {
            ask(activity);
            return;
        }
        if (committed) return;
        if (ready == -1) {
            fail("The new version is gone. Try again.");
            return;
        }
        // Written now: there may be no later.
        preferences(context).edit().putBoolean(STARTED, true).commit();
        Intent outcome = new Intent(context, Outcome.class);
        // Mutable, because Android adds the outcome to it. It names its receiver, so nobody else can use it.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        try (PackageInstaller.Session session = context.getPackageManager().getPackageInstaller().openSession(ready)) {
            session.commit(PendingIntent.getBroadcast(context, ready, outcome, flags).getIntentSender());
            committed = true;
            tell(INSTALLING, 0);
        } catch (IOException | RuntimeException gone) {
            Log.w("corvi", "the update cannot be installed", gone);
            fail("The new version is gone. Try again.");
        }
    }

    /** What Android says of an install, unless it went well. */
    public static final class Outcome extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            Shell.of(context).installed(intent);
        }
    }

    @SuppressWarnings("deprecation") // The typed getter is of Android 13.
    void outcome(Intent said, Activity activity) {
        int session = said.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        int status = said.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (session != ready || status == PackageInstaller.STATUS_SUCCESS) return;
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            question = said.getParcelableExtra(Intent.EXTRA_INTENT);
            tell(INSTALLING, 1);
            ask(activity);
            return;
        }
        Log.w("corvi", "the update was not installed: " + status + " " + said.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        fail(reasonOf(status));
    }

    private static String reasonOf(int status) {
        switch (status) {
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                return "";
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                return "This phone does not allow the update.";
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                return "This phone has too little room.";
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                return "Another computer built this app. Uninstall it, install the new one over USB, and pair again.";
            default:
                return NOT_INSTALLED;
        }
    }

    /** Only an app in sight may open a screen: without one, the user asks for it when they are back. */
    private void ask(Activity activity) {
        if (activity == null) return;
        try {
            activity.startActivity(question);
        } catch (ActivityNotFoundException missing) {
            Log.w("corvi", "this phone cannot ask about an install", missing);
            fail("This phone does not allow the update.");
        }
    }

    /** The server it came from was left, or has another app now. */
    void cancel() {
        Call last = download;
        download = null;
        if (last != null) last.cancel();
        dropSession();
    }

    private void dropSession() {
        if (ready != -1) abandon(ready);
        ready = -1;
        committed = false;
        question = null;
        preferences(context).edit().remove(STARTED).apply();
    }

    private void abandonAll() {
        for (PackageInstaller.SessionInfo left : context.getPackageManager().getPackageInstaller().getMySessions())
            abandon(left.getSessionId());
    }

    private void abandon(int session) {
        try {
            context.getPackageManager().getPackageInstaller().abandonSession(session);
        } catch (SecurityException gone) {
            Log.i("corvi", "an install session was gone already", gone);
        }
    }

    /** Whether this app was just put here by itself, and not over USB. Says so once. */
    static boolean wasStarted(Context context) {
        boolean started = preferences(context).getBoolean(STARTED, false);
        preferences(context).edit().remove(STARTED).apply();
        return started;
    }

    /** Ask the server for another version, and notify of each one once. Called when a connection was made,
     * which is also after Corvi restarted. */
    static void look(Context context, Handler main, OkHttpClient client, TokenStore.Pairing pairing) {
        client.newCall(pairing.request("/api/android-app").build()).enqueue(new Callback() {
            @Override public void onFailure(Call call, IOException failure) {
                Log.i("corvi", "no word about a new version", failure);
            }

            @Override public void onResponse(Call call, Response response) {
                try (Response answer = response) {
                    if (!answer.isSuccessful()) return;
                    JSONObject offer = new JSONObject(answer.body().string()).optJSONObject("offer");
                    if (offer == null) return;
                    String id = offer.getString("id");
                    main.post(() -> offered(context, pairing, id));
                } catch (IOException | JSONException unreadable) {
                    Log.i("corvi", "no word about a new version", unreadable);
                }
            }
        });
    }

    private static void offered(Context context, TokenStore.Pairing asked, String id) {
        SharedPreferences saved = preferences(context);
        // The user may have left that server, or turned notifications off, since it was asked.
        if (!Shell.of(context).isPaired(asked) || !Notices.isShown(context)) return;
        // The app in sight shows it itself.
        if (id.equals(installedId(context)) || id.equals(saved.getString(TOLD, null)) || Shell.of(context).isVisible()) return;
        Notice.showUpdate(context, "A new version of this app is ready", "Open Corvi to install it.");
        saved.edit().putString(TOLD, id).apply();
    }
}
