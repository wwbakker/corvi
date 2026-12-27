package nl.wwbakker.corvi;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Handler;

import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;

import okhttp3.OkHttpClient;

/** The one dictation there is at a time, from Android's question whether the app may listen to its text.
 * Everything here runs on the main thread. */
final class Dictation {
    /** The events of `core/shell.blood`. */
    private static final int STARTED = 17, SAID = 18;
    static final int REQUEST = 2;

    private final Context context;
    private final Handler main;
    private final OkHttpClient sockets;
    private final Outlet app;
    private final Consumer<TokenStore.Pairing> refused;
    private Recorder recorder;
    /** 0 when there is none to be. */
    private int number;

    Dictation(Context context, Handler main, OkHttpClient sockets, Outlet app, Consumer<TokenStore.Pairing> refused) {
        this.context = context;
        this.main = main;
        this.sockets = sockets;
        this.app = app;
        this.refused = refused;
    }

    /** Without a pairing the computer cannot be reached now. */
    void begin(int asked, Activity activity, TokenStore.Pairing pairing) {
        cancel();
        number = asked;
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) record(pairing);
        else if (activity != null) activity.requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQUEST);
    }

    /** What the user answered to Android's question; it may have been cancelled meanwhile. */
    void answered(boolean allowed, TokenStore.Pairing pairing) {
        if (allowed) record(pairing);
        else fail("Corvi may not use the microphone. Allow it in Android's settings, under Apps, Corvi.");
    }

    /** No more sound. The text follows. */
    void stop() {
        if (recorder != null) recorder.stop();
    }

    void cancel() {
        number = 0;
        if (recorder != null) recorder.cancel();
        recorder = null;
    }

    /** End it and say why. */
    void fail(String sentence) {
        tell(number, SAID, Recorder.problem(sentence));
        cancel();
    }

    private void record(TokenStore.Pairing pairing) {
        int own = number;
        if (own == 0) return;
        if (pairing == null) {
            fail("The app is not connected to your computer.");
            return;
        }
        recorder = new Recorder(sockets, pairing.request("/api/voice/socket").build(), new Recorder.Listener() {
            @Override public void started() { main.post(() -> tell(own, STARTED, "")); }
            @Override public void said(String message) { main.post(() -> tell(own, SAID, message)); }
            @Override public void refused() { main.post(() -> refused.accept(pairing)); }
        });
    }

    private void tell(int from, int event, String text) {
        if (from != 0 && from == number) app.tell(event, from, text.getBytes(StandardCharsets.UTF_8));
    }
}
