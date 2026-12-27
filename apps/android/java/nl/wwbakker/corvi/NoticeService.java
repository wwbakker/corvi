package nl.wwbakker.corvi;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONException;

import java.io.IOException;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.OkHttpClient;
import okhttp3.Response;
import okio.BufferedSource;

/**
 * Keeps one quiet connection to the server while the app is put away, and shows what comes over it. The
 * server names each message; the last name is kept and given back on the next connection, which then tells
 * what was missed.
 *
 * Everything runs on the main thread except the HTTP callbacks, which post their outcome to it.
 */
public final class NoticeService extends Service {
    private static final int CONNECTION = 1;
    /** The server says something every minute: a connection that is silent for longer is gone. */
    private static final long SILENT_MS = 150_000;
    /** While the phone sleeps nothing here runs, so Android wakes it now and then to look. */
    private static final long LOOK_MS = 15 * 60_000;
    /** Time to connect again after such a look. */
    private static final long LOOKING_MS = 20_000;
    private static final long[] RETRY_MS = {1000, 5000, 15_000, 60_000};
    private static final String LAST = "last";

    private final OkHttpClient client = new OkHttpClient.Builder()
        .followRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(SILENT_MS, TimeUnit.MILLISECONDS)
        .build();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable connect = this::connect;

    private final ConnectivityManager.NetworkCallback networks = new ConnectivityManager.NetworkCallback() {
        private Network last;

        /** The old connection does not always hear that its network went. */
        @Override public void onAvailable(Network network) {
            main.post(() -> {
                // The first call only says what the network is.
                if (stream == null || last != null && !network.equals(last)) reconnect();
                last = network;
            });
        }
    };

    private SharedPreferences saved;
    private Call stream;
    /** When something last came over the connection, in time that also counts the phone's sleep. */
    private volatile long heardAt;
    private int failures;

    /** Start or stop with the pairing and the user's wish. Android allows a start only while the app can be
     * seen, after a restart of the phone, or without battery optimisation. */
    static void update(Context context) {
        Intent service = new Intent(context, NoticeService.class);
        if (!isNeeded(context)) {
            context.stopService(service);
            return;
        }
        try {
            context.startForegroundService(service);
        } catch (IllegalStateException barred) {
            Log.w("corvi", "Android does not let the notifications start now", barred);
        }
    }

    private static boolean isNeeded(Context context) {
        return Notices.isShown(context) && new TokenStore(context).read() != null;
    }

    /** What the server told is another server's after pairing again. */
    static void forget(Context context) {
        preferences(context).edit().remove(LAST).apply();
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("notices", Context.MODE_PRIVATE);
    }

    @Override public IBinder onBind(Intent intent) {
        return null;
    }

    @Override public void onCreate() {
        saved = preferences(this);
        Notice.makeChannels(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
            startForeground(CONNECTION, Notice.connection(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(CONNECTION, Notice.connection(this));
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(networks);
    }

    /** Also what the alarm calls, and the app each time it is opened. */
    @Override public int onStartCommand(Intent intent, int flags, int id) {
        // An alarm of before, or Android that starts it again, does not know what the user turned off since.
        if (!isNeeded(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        AlarmManager alarms = getSystemService(AlarmManager.class);
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + LOOK_MS, look());
        if (stream == null || SystemClock.elapsedRealtime() - heardAt > SILENT_MS) {
            getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "corvi:look").acquire(LOOKING_MS);
            reconnect();
        }
        return START_STICKY;
    }

    @Override public void onDestroy() {
        getSystemService(AlarmManager.class).cancel(look());
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networks);
        main.removeCallbacks(connect);
        Call last = stream;
        stream = null;
        if (last != null) last.cancel();
    }

    private PendingIntent look() {
        return PendingIntent.getForegroundService(this, 0, new Intent(this, NoticeService.class), PendingIntent.FLAG_IMMUTABLE);
    }

    private void reconnect() {
        failures = 0;
        connect();
    }

    private void connect() {
        main.removeCallbacks(connect);
        Call before = stream;
        TokenStore.Pairing pairing = new TokenStore(this).read();
        if (pairing == null) {
            stopSelf();
            return;
        }
        okhttp3.Request.Builder asked = pairing.request("/api/notices").header("Accept", "text/event-stream");
        String last = saved.getString(LAST, null);
        if (last != null) asked.header("Last-Event-ID", last);
        Call call = client.newCall(asked.build());
        stream = call;
        heardAt = SystemClock.elapsedRealtime();
        if (before != null) before.cancel();
        call.enqueue(new Callback() {
            @Override public void onFailure(Call failed, IOException failure) {
                lost(call, failure.toString());
            }

            @Override public void onResponse(Call answered, Response response) {
                String reason = "it ended";
                try (Response answer = response) {
                    if (answer.code() == 401) {
                        main.post(() -> {
                            if (stream == call) Shell.of(NoticeService.this).refused(pairing);
                        });
                        return;
                    }
                    if (answer.isSuccessful()) {
                        Updater.look(NoticeService.this, main, client, pairing);
                        follow(call, answer.body().source());
                    } else reason = "status " + answer.code();
                } catch (IOException failure) {
                    reason = failure.toString();
                }
                lost(call, reason);
            }
        });
    }

    private void lost(Call call, String reason) {
        main.post(() -> {
            if (stream != call) return;
            Log.i("corvi", "the connection for notifications was lost: " + reason);
            stream = null;
            main.postDelayed(connect, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
            failures++;
        });
    }

    /** Read server-sent events until the connection ends: lines of a message, and an empty one after it. */
    private void follow(Call call, BufferedSource lines) throws IOException {
        String event = "", data = "", id = null;
        for (String line = lines.readUtf8Line(); line != null; line = lines.readUtf8Line()) {
            heardAt = SystemClock.elapsedRealtime();
            if (line.startsWith("event: ")) event = line.substring("event: ".length());
            else if (line.startsWith("data: ")) data = line.substring("data: ".length());
            else if (line.startsWith("id: ")) id = line.substring("id: ".length());
            else if (line.isEmpty()) {
                String name = event, text = data, last = id;
                main.post(() -> heard(call, name, text, last));
                event = "";
                data = "";
                id = null;
            }
        }
    }

    private void heard(Call call, String event, String data, String id) {
        if (stream != call) return;
        failures = 0;
        if (!Notices.isShown(this)) {
            stopSelf();
            return;
        }
        if (event.equals("notify")) {
            try {
                Notice notice = new Notice(data);
                if (!Shell.of(this).isShowing(notice.change)) notice.show(this);
            } catch (JSONException unreadable) {
                Log.w("corvi", "a notice could not be read", unreadable);
            }
        }
        // Kept after it was shown: what is told twice replaces itself, what is not told is lost.
        if (id != null) saved.edit().putString(LAST, id).apply();
    }
}
