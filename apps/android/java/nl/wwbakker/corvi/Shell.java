package nl.wwbakker.corvi;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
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
import java.security.ProviderException;
import java.util.Arrays;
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
import okio.ByteString;

/**
 * The network half of the app. It holds the device token, carries out the Blood app's commands and
 * reports back with numbered events; the numbers are `core/shell.blood`'s, change both together.
 *
 * Everything here runs on the main thread except the HTTP callbacks, which post their outcome to it.
 * {@code epoch} changes whenever the pairing does: what an earlier pairing's request brings is dropped.
 */
final class Shell implements TerminalInput.Receiver {
    /** The other events are `TerminalLink`'s, `Dictation`'s and `Updater`'s. */
    private static final int PAIRED = 1, UNPAIRED = 2, ONLINE = 3, OFFLINE = 4, NEWS = 5, ANSWERED = 6, PAIR_FAILED = 7,
        TYPED = 12, KEY = 13, PASTED = 14, NOTICES = 15, OPENED = 16, INSTALLED = 19, REMEMBERED = 24, FOLDED = 25;
    private static final int PAIR = 1, READ = 2, FORGET = 3, ATTACH = 4, DETACH = 5, SEND_FRAME = 6, SEND_INPUT = 7, KEYBOARD = 8,
        COPY = 9, PASTE = 10, POST = 11, CONSUMED = 12, VIEWING = 13, SET_NOTICES = 14, DICTATE = 15, STOP_DICTATING = 16,
        CANCEL_DICTATING = 17, DOWNLOAD_UPDATE = 18, INSTALL_UPDATE = 19, DROP_UPDATE = 20, REMEMBER = 21, KEEP_FOLDED = 22;

    /** The project that was used last, by its key, and what is folded in the tree. */
    private static final String PROJECT = "project", TREE_FOLDED = "folded";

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

    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ConnectivityManager connectivity;
    private final TokenStore store;
    /** A redirect is never followed: the token is for the address the user typed. */
    private final OkHttpClient client = new OkHttpClient.Builder()
        .followRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build();

    /** Pings, because a terminal may be silent for hours and its loss would go unnoticed. */
    private final OkHttpClient sockets = client.newBuilder().pingInterval(10, TimeUnit.SECONDS).build();

    private TokenStore.Pairing pairing;
    private Activity activity;
    private BloodView view;
    private TerminalInput input;
    /** The change or project on screen, by its key as {@link Notice#about}, or what the keys of all projects begin with;
     * empty when none is. */
    private String viewing = "";
    /** What a tapped notification is about, until the app can be told. */
    private String toOpen;
    private final TerminalLink terminal;
    private final Dictation dictation;
    private final Updater updater;
    /** Whether the keyboard is the terminal's. */
    private boolean terminalHasKeys;
    private boolean visible;
    private int epoch;
    private Call events;
    private int failures;
    private final Runnable connect = this::connect;

    private Shell(Context context) {
        this.context = context;
        connectivity = context.getSystemService(ConnectivityManager.class);
        store = new TokenStore(context);
        pairing = store.read();
        // A refusal of either socket is the server's, of this phone.
        terminal = new TerminalLink(main, sockets, this::tellNumbered, this::refused);
        dictation = new Dictation(context, main, sockets, this::tellNumbered, this::refused);
        updater = new Updater(context, main, client, this::tell, this::refused);
    }

    void attach(Activity shown, BloodView attached, TerminalInput keyboard) {
        activity = shown;
        view = attached;
        input = keyboard;
        terminalHasKeys = false;
        // The view asks for the focus back when its own text field closes, also as a terminal opens.
        attached.setOnFocusChangeListener((focused, has) -> {
            if (!has || !terminalHasKeys) return;
            // The terminal may have been left by the time this runs.
            main.post(() -> {
                if (terminalHasKeys && input != null) input.requestFocus();
            });
        });
        tell(INSTALLED, Updater.installedId(context));
        if (pairing == null) tell(UNPAIRED, "");
        else tell(PAIRED, pairing.address);
        // Before what a notification opens, which uses a project too.
        if (pairing != null) {
            tell(REMEMBERED, remembered().getString(PROJECT, ""));
            tell(FOLDED, remembered().getString(TREE_FOLDED, ""));
        }
        updater.tellAgain();
        tellNotices();
        if (toOpen != null) tell(OPENED, toOpen);
        toOpen = null;
        restart();
    }

    private void remember(String name, byte[] data) {
        remembered().edit().putString(name, new String(data, StandardCharsets.UTF_8)).apply();
    }

    /** What the app wants to find again, of the server it is paired with. */
    private SharedPreferences remembered() {
        return context.getSharedPreferences("remembered", Context.MODE_PRIVATE);
    }

    void detach(BloodView detached) {
        if (view != detached) return;
        activity = null;
        view = null;
        input = null;
        viewing = "";
        dictation.cancel();
        terminal.close();
        restart();
    }

    /** Out of sight nothing is connected, which also leaves the terminal to the computer. The app is
     * told, so that it waits for the connection instead of trying the terminal again. */
    void setVisible(boolean now) {
        visible = now;
        if (!now) {
            tell(OFFLINE, "");
            terminal.lose();
            dictation.fail("The recording stopped, because the app was put away.");
        } else Notice.clearUpdate(context);
        restart();
    }

    /** The user looks at the screen. Android tells of a tapped notification between {@link #setVisible} and this, so
     * only now is it known whether what was on screen before is what they see. */
    void resumed() {
        Notice.clear(context, viewing);
        tellNotices();
    }

    private void carryOut(int command, byte[] data) {
        if (command == PAIR) pair(new String(data, StandardCharsets.UTF_8));
        else if (command == READ) read(data);
        else if (command == FORGET) forget("");
        else if (command == ATTACH) terminal.open(data, visible ? pairing : null);
        else if (command == DETACH) terminal.close();
        else if (command == SEND_FRAME) terminal.send(new String(data, StandardCharsets.UTF_8));
        else if (command == SEND_INPUT) terminal.send(ByteString.of(data));
        else if (command == KEYBOARD) keyboard(data[0]);
        else if (command == COPY) copy(new String(data, StandardCharsets.UTF_8));
        else if (command == PASTE) paste();
        else if (command == POST) post(data);
        else if (command == CONSUMED) terminal.consumed(data);
        else if (command == VIEWING) viewing(new String(data, StandardCharsets.UTF_8));
        else if (command == SET_NOTICES) setNotices(data[0] == 1, true);
        else if (command == DICTATE) dictation.begin(ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).getInt(), activity, visible ? pairing : null);
        else if (command == STOP_DICTATING) dictation.stop();
        else if (command == CANCEL_DICTATING) dictation.cancel();
        else if (command == DOWNLOAD_UPDATE) {
            if (pairing != null) updater.download(pairing, new String(data, StandardCharsets.UTF_8));
        } else if (command == INSTALL_UPDATE) updater.install(visible ? activity : null);
        else if (command == DROP_UPDATE) updater.cancel();
        else if (command == REMEMBER) remember(PROJECT, data);
        else if (command == KEEP_FOLDED) remember(TREE_FOLDED, data);
    }

    private void tell(int event, String text) {
        tell(event, text.getBytes(StandardCharsets.UTF_8));
    }

    private void tell(int event, byte[] data) {
        if (view != null) view.postEvent(event, data);
    }

    /** Tell of one socket among those that came one after another: its number goes first. */
    private void tellNumbered(int event, int number, byte[] data) {
        tell(event, ByteBuffer.allocate(4 + data.length).order(ByteOrder.LITTLE_ENDIAN).putInt(number).put(data).array());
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
        } catch (GeneralSecurityException | IOException | ProviderException failure) {
            Log.w("corvi", "the pairing cannot be saved", failure);
            tell(PAIR_FAILED, "This phone cannot store the pairing safely.");
            return;
        }
        epoch++;
        pairing = made;
        // Of a server before this one, whose pairing could not be read any more.
        remembered().edit().clear().apply();
        NoticeService.forget(context);
        updater.cancel();
        tell(PAIRED, made.address);
        restart();
        setNotices(true, false);
    }

    private void forget(String reason) {
        epoch++;
        store.clear();
        remembered().edit().clear().apply();
        pairing = null;
        terminal.close();
        dictation.cancel();
        updater.cancel();
        restart();
        NoticeService.update(context);
        Notice.clearAll(context);
        tell(UNPAIRED, reason);
    }

    /** The server refused the token, of notifications, a terminal or a recording. */
    void refused(TokenStore.Pairing asked) {
        if (isPaired(asked)) forget(REVOKED);
    }

    boolean isPaired(TokenStore.Pairing asked) {
        return pairing != null && pairing.token.equals(asked.token);
    }

    // Notifications.

    /** Android may allow more or less than before: its settings and its questions are screens over this one.
     * Only with the app in sight does it let the service be started. */
    void tellNotices() {
        if (visible) NoticeService.update(context);
        tell(NOTICES, new byte[] {Notices.state(context)});
    }

    /** Android's settings are opened only for a user who `insists`, by the button for it. */
    private void setNotices(boolean wanted, boolean insists) {
        Notices.want(context, wanted);
        tellNotices();
        if (wanted && activity != null) Notices.ask(activity, insists);
    }

    /** Open what a tapped notification is about; empty for one about no change or project. */
    void open(String about) {
        // The app leaves what is on screen, and tells what comes in its place.
        if (!Notice.isUnder(about, viewing)) viewing = "";
        if (view == null) toOpen = about;
        else tell(OPENED, about);
    }

    private void viewing(String about) {
        viewing = about;
        if (visible) Notice.clear(context, about);
    }

    /** What the user is looking at needs no notification. */
    boolean isShowing(String about) {
        return visible && !about.isEmpty() && about.equals(viewing);
    }

    boolean isVisible() {
        return visible;
    }

    /** What Android says of an update of this app. */
    void installed(Intent outcome) {
        updater.outcome(outcome, visible ? activity : null);
    }

    /** What the user answered to one of Android's questions. */
    void answered(int request, boolean allowed) {
        if (request == Notices.REQUEST) {
            tellNotices();
            // The next question, about sleep, only after a yes to this one.
            if (allowed && activity != null) Notices.ask(activity, false);
        } else if (request == Dictation.REQUEST) dictation.answered(allowed, visible ? pairing : null);
    }

    // Reading.

    /** The tag (a little-endian int) comes back in front of the answer, with the HTTP status after it. */
    private void read(byte[] data) {
        if (pairing == null) return;
        int tag = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).getInt();
        ask(client, tag, pairing.request(new String(data, 4, data.length - 4, StandardCharsets.UTF_8)).build());
    }

    /** The payload is the tag, the seconds an answer may take and the length of the path, as little-endian
     * ints, the path and a JSON body. */
    private void post(byte[] data) {
        if (pairing == null) return;
        ByteBuffer asked = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        int tag = asked.getInt();
        int seconds = asked.getInt();
        int length = asked.getInt();
        String path = new String(data, 12, length, StandardCharsets.UTF_8);
        RequestBody body = RequestBody.create(Arrays.copyOfRange(data, 12 + length, data.length), JSON);
        ask(client.newBuilder().readTimeout(seconds, TimeUnit.SECONDS).build(), tag, pairing.request(path).post(body).build());
    }

    private void ask(OkHttpClient by, int tag, Request request) {
        int asked = epoch;
        BloodView asker = view;
        by.newCall(request).enqueue(new Callback() {
            @Override public void onFailure(Call call, IOException failure) {
                main.post(() -> answer(asked, asker, tag, 0, new byte[0]));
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
                main.post(() -> answer(asked, asker, tag, code, bytes));
            }
        });
    }

    /** What another view asked for says nothing to this one, but a refused token is refused for both. */
    private void answer(int asked, BloodView asker, int tag, int status, byte[] body) {
        if (asked != epoch) return;
        if (status == 401) {
            forget(REVOKED);
            return;
        }
        if (asker == view) tell(ANSWERED, ByteBuffer.allocate(8 + body.length).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(tag).putInt(status).put(body).array());
    }

    // The terminal.

    /** 0 gives the focus back to the app, 1 takes keys for the terminal, 2 also shows the keyboard. */
    private void keyboard(byte mode) {
        terminalHasKeys = mode != 0;
        if (input == null) return;
        if (mode == 0) {
            input.hide();
            view.requestFocus();
        } else if (mode == 1) input.requestFocus();
        else input.show();
    }

    @Override public void typed(String text) {
        tell(TYPED, text);
    }

    @Override public void key(int code, int mods) {
        tell(KEY, ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putInt(code).putInt(mods).array());
    }

    private void copy(String text) {
        context.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Corvi", text));
    }

    private void paste() {
        ClipData clip = context.getSystemService(ClipboardManager.class).getPrimaryClip();
        if (clip == null || clip.getItemCount() == 0) return;
        CharSequence text = clip.getItemAt(0).coerceToText(context);
        if (text != null && text.length() > 0) tell(PASTED, text.toString());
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
        Call call = client.newCall(pairing.request("/api/events").header("Accept", "text/event-stream").build());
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
        if (failure instanceof UnknownServiceException) return "The address must start with https://.";
        if (url.host().endsWith(".ts.net") && !hasVpn()) return "Tailscale is off on this phone. Turn it on to reach Corvi.";
        if (failure instanceof UnknownHostException) return "There is no computer called " + url.host() + ".";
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
