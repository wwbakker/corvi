package nl.wwbakker.corvi;

import android.os.Handler;
import android.util.Log;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Semaphore;
import java.util.function.Consumer;

import okhttp3.OkHttpClient;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/** The socket of the terminal on screen. Everything here runs on the main thread, except what the socket
 * calls, which posts to it. */
final class TerminalLink {
    /** The events of `core/shell.blood`. */
    private static final int FRAME = 9, CLOSED = 10, OUTPUT = 11;
    /** How much output may wait for the app. */
    private static final int OUTPUT_AHEAD = 256 * 1024;

    private final Handler main;
    private final OkHttpClient sockets;
    private final Outlet app;
    private final Consumer<TokenStore.Pairing> refused;
    private WebSocket socket;
    private Listener listener;
    /** 0 when there is none to be. */
    private int number;
    /** The attach that waits for its delay. */
    private Runnable attaching;

    TerminalLink(Handler main, OkHttpClient sockets, Outlet app, Consumer<TokenStore.Pairing> refused) {
        this.main = main;
        this.sockets = sockets;
        this.app = app;
        this.refused = refused;
    }

    /** The payload is the socket's number and a delay, as little-endian ints, then the path. Without a
     * pairing the computer cannot be reached now. */
    void open(byte[] data, TokenStore.Pairing pairing) {
        close();
        ByteBuffer asked = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        int own = asked.getInt();
        int delay = asked.getInt();
        String path = new String(data, 8, data.length - 8, StandardCharsets.UTF_8);
        if (pairing == null) {
            tellClosed(own, false);
            return;
        }
        number = own;
        attaching = () -> {
            attaching = null;
            listener = new Listener(own, pairing);
            socket = sockets.newWebSocket(pairing.request(path).build(), listener);
        };
        main.postDelayed(attaching, delay);
    }

    void send(String frame) {
        if (socket != null) socket.send(frame);
    }

    void send(ByteString input) {
        if (socket != null) socket.send(input);
    }

    /** Close it because the app asked: it is not told. */
    void close() {
        number = 0;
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

    /** Close it for another reason than the app's, which is told. */
    void lose() {
        int own = number;
        close();
        if (own != 0) tellClosed(own, false);
    }

    /** The app drew this much of the output: the socket's number and the bytes, as little-endian ints. */
    void consumed(byte[] data) {
        ByteBuffer said = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        if (said.getInt() == number && listener != null) listener.room.release(Math.min(said.getInt(), OUTPUT_AHEAD));
    }

    private void tellClosed(int own, boolean missing) {
        app.tell(CLOSED, own, new byte[] {(byte) (missing ? 1 : 0)});
    }

    private final class Listener extends WebSocketListener {
        private final int own;
        private final TokenStore.Pairing pairing;
        /** Bytes that may still be handed to the app. Without room the reader waits, the connection fills
         * up, and the server sees a page that cannot keep up. */
        final Semaphore room = new Semaphore(OUTPUT_AHEAD);
        /** Set before the last room is made, so that the reader does not wait again for what it still had. */
        volatile boolean closed;

        Listener(int own, TokenStore.Pairing pairing) {
            this.own = own;
            this.pairing = pairing;
        }

        private void pass(int event, byte[] data) {
            main.post(() -> {
                if (listener == this) app.tell(event, own, data);
            });
        }

        private void over(boolean missing) {
            main.post(() -> {
                if (listener != this) return;
                close();
                tellClosed(own, missing);
            });
        }

        @Override public void onMessage(WebSocket from, String text) { pass(FRAME, text.getBytes(StandardCharsets.UTF_8)); }

        @Override public void onMessage(WebSocket from, ByteString bytes) {
            if (closed) return;
            room.acquireUninterruptibly(Math.min(bytes.size(), OUTPUT_AHEAD));
            pass(OUTPUT, bytes.toByteArray());
        }

        @Override public void onClosing(WebSocket closing, int code, String reason) {
            closing.close(1000, null);
            over(false);
        }

        @Override public void onFailure(WebSocket failed, Throwable failure, Response response) {
            int status = response == null ? 0 : response.code();
            if (status == 401) {
                main.post(() -> {
                    if (listener == this) refused.accept(pairing);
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
}
