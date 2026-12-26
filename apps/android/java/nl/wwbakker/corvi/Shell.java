package nl.wwbakker.corvi;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.bloodlang.ui.BloodView;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.UnknownHostException;
import java.net.UnknownServiceException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLException;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSource;

/**
 * The network half of the app. It holds the device token, carries out the Blood app's commands and
 * reports back with numbered events; the numbers are `core/shell.blood`'s, change both together.
 *
 * Everything here runs on the main thread except the HTTP callbacks, which post their outcome to it.
 * {@code epoch} changes whenever the pairing does: what an earlier pairing's request brings is dropped.
 */
final class Shell {
    private static final int PAIRED = 1, UNPAIRED = 2, ONLINE = 3, OFFLINE = 4, NEWS = 5, ANSWERED = 6, PAIR_FAILED = 7;
    private static final int PAIR = 1, READ = 2, FORGET = 3;

    private static final MediaType JSON = MediaType.get("application/json");
    private static final long[] RETRY_MS = {500, 1000, 2000, 5000, 10_000};
    private static final String REVOKED = "Corvi no longer accepts this phone. Pair it again.";

    private static Shell instance;

    static synchronized Shell of(Context context) {
        if (instance == null) instance = new Shell(context.getApplicationContext());
        return instance;
    }

    /** Called from `app/shell.c`, on the view's render thread. */
    static void fromApp(int command, byte[] data) {
        Shell shell;
        synchronized (Shell.class) {
            shell = instance;
        }
        if (shell != null) shell.main.post(() -> shell.carryOut(command, data));
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ConnectivityManager connectivity;
    private final TokenStore store;
    /** A redirect is never followed: the token is for the address the user typed. */
    private final OkHttpClient client = new OkHttpClient.Builder()
        .followRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build();

    private TokenStore.Pairing pairing;
    private BloodView view;
    private boolean visible;
    private int epoch;
    private Call events;
    private int failures;
    private final Runnable connect = this::connect;

    private Shell(Context context) {
        connectivity = context.getSystemService(ConnectivityManager.class);
        store = new TokenStore(context);
        pairing = store.read();
    }

    void attach(BloodView attached) {
        view = attached;
        if (pairing == null) tell(UNPAIRED, "");
        else tell(PAIRED, pairing.address);
        restart();
    }

    void detach(BloodView detached) {
        if (view == detached) view = null;
        restart();
    }

    void setVisible(boolean now) {
        visible = now;
        restart();
    }

    private void carryOut(int command, byte[] data) {
        if (command == PAIR) pair(new String(data, StandardCharsets.UTF_8));
        else if (command == READ) read(data);
        else if (command == FORGET) forget("");
    }

    private void tell(int event, String text) {
        tell(event, text.getBytes(StandardCharsets.UTF_8));
    }

    private void tell(int event, byte[] data) {
        if (view != null) view.postEvent(event, data);
    }

    // Pairing.

    private void pair(String request) {
        String address;
        HttpUrl url;
        String body;
        try {
            JSONObject asked = new JSONObject(request);
            address = asked.getString("address");
            url = HttpUrl.parse(address + "/api/devices/pairing-codes/redeem");
            body = new JSONObject().put("code", asked.getString("code")).put("name", Build.MODEL).toString();
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        if (url == null) {
            tell(PAIR_FAILED, "That is not an address.");
            return;
        }
        client.newCall(new Request.Builder().url(url).post(RequestBody.create(body, JSON)).build()).enqueue(new Callback() {
            @Override public void onFailure(Call call, IOException failure) {
                main.post(() -> tell(PAIR_FAILED, reasonOf(url, failure)));
            }

            @Override public void onResponse(Call call, Response response) {
                try (Response answer = response) {
                    String text = answer.body().string();
                    if (answer.isSuccessful()) {
                        TokenStore.Pairing made = new TokenStore.Pairing(address, new JSONObject(text).getString("token"));
                        main.post(() -> paired(made));
                    } else {
                        String reason = refusalOf(answer.code(), text);
                        main.post(() -> tell(PAIR_FAILED, reason));
                    }
                } catch (IOException failure) {
                    main.post(() -> tell(PAIR_FAILED, reasonOf(url, failure)));
                } catch (JSONException unexpected) {
                    main.post(() -> tell(PAIR_FAILED, "There is no Corvi at that address."));
                }
            }
        });
    }

    private void paired(TokenStore.Pairing made) {
        try {
            store.write(made);
        } catch (GeneralSecurityException | IOException failure) {
            Log.w("corvi", "the pairing cannot be saved", failure);
            tell(PAIR_FAILED, "This phone cannot store the pairing safely.");
            return;
        }
        epoch++;
        pairing = made;
        tell(PAIRED, made.address);
        restart();
    }

    private void forget(String reason) {
        epoch++;
        store.clear();
        pairing = null;
        restart();
        tell(UNPAIRED, reason);
    }

    // Reading.

    private Request.Builder request(String path) {
        return new Request.Builder().url(pairing.address + path).header("Authorization", "Bearer " + pairing.token);
    }

    /** The tag (a little-endian int) comes back in front of the answer, with the HTTP status after it. */
    private void read(byte[] data) {
        if (pairing == null) return;
        int tag = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).getInt();
        String path = new String(data, 4, data.length - 4, StandardCharsets.UTF_8);
        int asked = epoch;
        client.newCall(request(path).build()).enqueue(new Callback() {
            @Override public void onFailure(Call call, IOException failure) {
                main.post(() -> answer(asked, tag, 0, new byte[0]));
            }

            @Override public void onResponse(Call call, Response response) {
                int status = 0;
                byte[] body = new byte[0];
                try (Response answer = response) {
                    body = answer.body().bytes();
                    status = answer.code();
                } catch (IOException lost) {
                    Log.i("corvi", "an answer was cut off", lost);
                }
                int code = status;
                byte[] bytes = body;
                main.post(() -> answer(asked, tag, code, bytes));
            }
        });
    }

    private void answer(int asked, int tag, int status, byte[] body) {
        if (asked != epoch) return;
        if (status == 401) {
            forget(REVOKED);
            return;
        }
        tell(ANSWERED, ByteBuffer.allocate(8 + body.length).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(tag).putInt(status).put(body).array());
    }

    // The event stream: open while the app can be seen, and how the app knows it is connected.

    private void restart() {
        main.removeCallbacks(connect);
        if (events != null) events.cancel();
        events = null;
        failures = 0;
        if (pairing != null && view != null && visible) connect();
    }

    private void connect() {
        Call call = client.newCall(request("/api/events").header("Accept", "text/event-stream").build());
        events = call;
        call.enqueue(new Callback() {
            @Override public void onFailure(Call failed, IOException failure) {
                main.post(() -> disconnected(call, reasonOf(call.request().url(), failure)));
            }

            @Override public void onResponse(Call answered, Response response) {
                String reason;
                try (Response stream = response) {
                    if (stream.code() == 401) {
                        main.post(() -> {
                            if (events == call) forget(REVOKED);
                        });
                        return;
                    }
                    if (stream.isSuccessful()) {
                        main.post(() -> connected(call));
                        follow(call, stream.body().source());
                        reason = "The connection to Corvi was lost.";
                    } else {
                        reason = refusalOf(stream.code(), "");
                    }
                } catch (IOException failure) {
                    reason = reasonOf(call.request().url(), failure);
                }
                String why = reason;
                main.post(() -> disconnected(call, why));
            }
        });
    }

    /** Pass on each event's name until the stream ends. The server's heartbeat keeps the read alive. */
    private void follow(Call call, BufferedSource lines) throws IOException {
        for (String line = lines.readUtf8Line(); line != null; line = lines.readUtf8Line()) {
            if (!line.startsWith("event:")) continue;
            String name = line.substring("event:".length()).trim();
            main.post(() -> {
                if (events == call) tell(NEWS, name);
            });
        }
    }

    private void connected(Call call) {
        if (events != call) return;
        failures = 0;
        tell(ONLINE, "");
    }

    private void disconnected(Call call, String reason) {
        if (events != call) return;
        tell(OFFLINE, reason);
        main.postDelayed(connect, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
        failures++;
    }

    // Saying what is wrong.

    private String reasonOf(HttpUrl url, IOException failure) {
        Log.i("corvi", "no answer from the server", failure);
        if (url.host().endsWith(".ts.net") && !hasVpn()) return "Tailscale is off on this phone. Turn it on to reach Corvi.";
        if (failure instanceof UnknownHostException) return "There is no computer called " + url.host() + ".";
        if (failure instanceof UnknownServiceException) return "The address must start with https://.";
        if (failure instanceof SSLException) return "The connection to " + url.host() + " is not secure, so it was not used.";
        return "Your computer cannot be reached. Check that it is on and connected to Tailscale.";
    }

    private static String refusalOf(int status, String body) {
        // Tailscale answers for a computer that is on while Corvi is not.
        if (status == 502 || status == 503) return "Your computer is on, but Corvi is not running there.";
        try {
            return new JSONObject(body).getString("error");
        } catch (JSONException notCorvi) {
            return "Corvi answered with an error (" + status + ").";
        }
    }

    /** Tailscale is Android's VPN: without one, no tailnet address can work. */
    private boolean hasVpn() {
        for (Network network : connectivity.getAllNetworks()) {
            NetworkCapabilities offers = connectivity.getNetworkCapabilities(network);
            if (offers != null && offers.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return true;
        }
        return false;
    }
}
