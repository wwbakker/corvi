package nl.wwbakker.corvi;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.pm.PackageManager;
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
import java.util.concurrent.Semaphore;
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
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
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
    private static final int PAIRED = 1, UNPAIRED = 2, ONLINE = 3, OFFLINE = 4, NEWS = 5, ANSWERED = 6, PAIR_FAILED = 7,
        SOCKET_FRAME = 9, SOCKET_CLOSED = 10, SOCKET_OUTPUT = 11, TYPED = 12, KEY = 13, PASTED = 14,
        NOTICES = 15, OPENED = 16, VOICE_STARTED = 17, VOICE_SAID = 18;
    private static final int PAIR = 1, READ = 2, FORGET = 3, ATTACH = 4, DETACH = 5, SEND_FRAME = 6, SEND_INPUT = 7, KEYBOARD = 8,
        COPY = 9, PASTE = 10, POST = 11, CONSUMED = 12, VIEWING = 13, SET_NOTICES = 14, DICTATE = 15, STOP_DICTATING = 16,
        CANCEL_DICTATING = 17;
    static final int MICROPHONE_REQUEST = 2;
    /** How much terminal output may wait for the app. */
    private static final int OUTPUT_AHEAD = 256 * 1024;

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
    /** The change on screen; empty when none is. */
    private String viewing = "";
    /** The change of a tapped notification, until the app can be told. */
    private String toOpen;
    private Recorder recorder;
    /** The recording's number; the app drops what an earlier one says. */
    private int recording;
    /** The terminal's socket and its number; 0 when there is none to be. */
    private WebSocket socket;
    private TerminalSocket listener;
    private int socketNumber;
    /** The attach that waits for its delay. */
    private Runnable attaching;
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
        if (pairing == null) tell(UNPAIRED, "");
        else tell(PAIRED, pairing.address);
        tellNotices();
        if (toOpen != null) tell(OPENED, toOpen);
        toOpen = null;
        restart();
    }

    void detach(BloodView detached) {
        if (view != detached) return;
        activity = null;
        view = null;
        input = null;
        viewing = "";
        stopRecording();
        closeSocket();
        restart();
    }

    /** Out of sight nothing is connected, which also leaves the terminal to the computer. The app is
     * told, so that it waits for the connection instead of trying the terminal again. */
    void setVisible(boolean now) {
        visible = now;
        if (!now) {
            tell(OFFLINE, "");
            int number = socketNumber;
            closeSocket();
            if (number != 0) tellClosed(number, false);
            // Also while Android still asks whether it may.
            if (recording != 0) said(recording, Recorder.problem("The recording stopped, because the app was put away."));
            stopRecording();
        } else {
            if (!viewing.isEmpty()) Notice.clear(context, viewing);
        }
        restart();
    }

    private void carryOut(int command, byte[] data) {
        if (command == PAIR) pair(new String(data, StandardCharsets.UTF_8));
        else if (command == READ) read(data);
        else if (command == FORGET) forget("");
        else if (command == ATTACH) attachTerminal(data);
        else if (command == DETACH) closeSocket();
        else if (command == SEND_FRAME && socket != null) socket.send(new String(data, StandardCharsets.UTF_8));
        else if (command == SEND_INPUT && socket != null) socket.send(ByteString.of(data));
        else if (command == KEYBOARD) keyboard(data[0]);
        else if (command == COPY) copy(new String(data, StandardCharsets.UTF_8));
        else if (command == PASTE) paste();
        else if (command == POST) post(data);
        else if (command == CONSUMED) consumed(data);
        else if (command == VIEWING) viewing(new String(data, StandardCharsets.UTF_8));
        else if (command == SET_NOTICES) setNotices(data[0] == 1, true);
        else if (command == DICTATE) dictate(ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).getInt());
        else if (command == STOP_DICTATING && recorder != null) recorder.stop();
        else if (command == CANCEL_DICTATING) stopRecording();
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
        } catch (GeneralSecurityException | IOException | ProviderException failure) {
            Log.w("corvi", "the pairing cannot be saved", failure);
            tell(PAIR_FAILED, "This phone cannot store the pairing safely.");
            return;
        }
        epoch++;
        pairing = made;
        NoticeService.forget(context);
        tell(PAIRED, made.address);
        restart();
        setNotices(true, false);
    }

    private void forget(String reason) {
        epoch++;
        store.clear();
        pairing = null;
        closeSocket();
        stopRecording();
        restart();
        NoticeService.update(context);
        Notice.clearAll(context);
        tell(UNPAIRED, reason);
    }

    /** The server refused the token, of notifications or of a recording. */
    void refused(TokenStore.Pairing asked) {
        if (pairing != null && pairing.token.equals(asked.token)) forget(REVOKED);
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

    /** Open the change of a notification that was tapped; empty for one about no change. */
    void open(String change) {
        if (view == null) toOpen = change;
        else tell(OPENED, change);
    }

    private void viewing(String change) {
        viewing = change;
        if (visible && !change.isEmpty()) Notice.clear(context, change);
    }

    /** What the user is looking at needs no notification. */
    boolean isShowing(String change) {
        return visible && !change.isEmpty() && change.equals(viewing);
    }

    /** What the user answered to one of Android's questions. */
    void answered(int request, boolean allowed) {
        if (request == Notices.REQUEST) {
            tellNotices();
            // The next question, about sleep, only after a yes to this one.
            if (allowed && activity != null) Notices.ask(activity, false);
        } else if (request == MICROPHONE_REQUEST) {
            if (allowed) record();
            else said(recording, Recorder.problem("Corvi may not use the microphone. Allow it in Android's settings, under Apps, Corvi."));
        }
    }

    // Dictation.

    private void dictate(int number) {
        stopRecording();
        recording = number;
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) record();
        else if (activity != null) activity.requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE_REQUEST);
    }

    /** Begin the recording that was asked for, unless it was cancelled while Android asked its question. */
    private void record() {
        int number = recording;
        if (number == 0) return;
        if (pairing == null || !visible) {
            said(number, Recorder.problem("The app is not connected to your computer."));
            return;
        }
        TokenStore.Pairing asked = pairing;
        recorder = new Recorder(sockets, asked.request("/api/voice/socket").build(), new Recorder.Listener() {
            @Override public void started() { main.post(() -> tellRecording(VOICE_STARTED, number, "")); }
            @Override public void said(String message) { main.post(() -> Shell.this.said(number, message)); }
            @Override public void refused() { main.post(() -> Shell.this.refused(asked)); }
        });
    }

    private void said(int number, String message) {
        tellRecording(VOICE_SAID, number, message);
    }

    private void tellRecording(int event, int number, String text) {
        if (number == recording) tellSocket(event, number, text.getBytes(StandardCharsets.UTF_8));
    }

    private void stopRecording() {
        recording = 0;
        if (recorder != null) recorder.cancel();
        recorder = null;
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

    /** The payload is the socket's number and a delay, as little-endian ints, then the path. */
    private void attachTerminal(byte[] data) {
        closeSocket();
        ByteBuffer asked = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        int number = asked.getInt();
        int delay = asked.getInt();
        String path = new String(data, 8, data.length - 8, StandardCharsets.UTF_8);
        if (!visible || pairing == null) {
            tellClosed(number, false);
            return;
        }
        socketNumber = number;
        attaching = () -> {
            attaching = null;
            listener = new TerminalSocket(number);
            socket = sockets.newWebSocket(pairing.request(path).build(), listener);
        };
        main.postDelayed(attaching, delay);
    }

    private void closeSocket() {
        socketNumber = 0;
        if (attaching != null) main.removeCallbacks(attaching);
        attaching = null;
        if (socket == null) return;
        listener.closed = true;
        socket.cancel();
        // Its reader may be waiting for room that nobody will make any more.
        listener.room.release(OUTPUT_AHEAD);
        socket = null;
        listener = null;
    }

    private void consumed(byte[] data) {
        ByteBuffer said = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        if (said.getInt() == socketNumber && listener != null) listener.room.release(Math.min(said.getInt(), OUTPUT_AHEAD));
    }

    private void tellClosed(int number, boolean missing) {
        tellSocket(SOCKET_CLOSED, number, new byte[] {(byte) (missing ? 1 : 0)});
    }

    private void tellSocket(int event, int number, byte[] data) {
        tell(event, ByteBuffer.allocate(4 + data.length).order(ByteOrder.LITTLE_ENDIAN).putInt(number).put(data).array());
    }

    private final class TerminalSocket extends WebSocketListener {
        private final int number;
        /** Bytes that may still be handed to the app. Without room the reader waits, the connection fills
         * up, and the server sees a page that cannot keep up. */
        final Semaphore room = new Semaphore(OUTPUT_AHEAD);
        /** Set before the last room is made, so that the reader does not wait again for what it still had. */
        volatile boolean closed;

        TerminalSocket(int number) {
            this.number = number;
        }

        private void pass(int event, byte[] data) {
            main.post(() -> {
                if (listener == this) tellSocket(event, number, data);
            });
        }

        private void over(boolean missing) {
            main.post(() -> {
                if (listener != this) return;
                closeSocket();
                tellClosed(number, missing);
            });
        }

        @Override public void onMessage(WebSocket from, String text) { pass(SOCKET_FRAME, text.getBytes(StandardCharsets.UTF_8)); }

        @Override public void onMessage(WebSocket from, ByteString bytes) {
            if (closed) return;
            room.acquireUninterruptibly(Math.min(bytes.size(), OUTPUT_AHEAD));
            pass(SOCKET_OUTPUT, bytes.toByteArray());
        }

        @Override public void onClosing(WebSocket closing, int code, String reason) {
            closing.close(1000, null);
            over(false);
        }

        @Override public void onFailure(WebSocket failed, Throwable failure, Response response) {
            int status = response == null ? 0 : response.code();
            if (status == 401) {
                main.post(() -> {
                    if (listener == this) forget(REVOKED);
                });
                return;
            }
            main.post(() -> {
                // One that was closed here fails too.
                if (listener == this) Log.i("corvi", "the terminal's connection failed (" + status + ")", failure);
            });
            over(status == 404);
        }
    }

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
