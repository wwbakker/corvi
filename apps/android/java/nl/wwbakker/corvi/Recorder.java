package nl.wwbakker.corvi;

import android.annotation.SuppressLint;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * One recording, sent to the server while it is made (`apps/server/voice` says how). It
 * begins once the server listens, so that nobody speaks to a computer that does not.
 *
 * The socket's callbacks come on their own threads, and so does {@code listener}'s.
 */
final class Recorder extends WebSocketListener {
    interface Listener {
        /** The microphone is on. */
        void started();

        /** A message of the server, or one that says why the recording ended. */
        void said(String message);

        /** The server no longer takes the token. */
        void refused();
    }

    private static final int SAMPLES_PER_SECOND = 16_000;
    /** A tenth of a second, in 16-bit samples. */
    private static final int CHUNK = SAMPLES_PER_SECOND / 10 * 2;

    private final Listener listener;
    private final WebSocket socket;
    private volatile boolean recording = true;

    Recorder(OkHttpClient client, Request request, Listener listener) {
        this.listener = listener;
        socket = client.newWebSocket(request, this);
    }

    /** No more sound. The text follows. */
    void stop() {
        recording = false;
    }

    /** Nobody waits for the text. */
    void cancel() {
        recording = false;
        socket.cancel();
    }

    /** `VoiceMessage`'s way to say what went wrong. */
    static String problem(String sentence) {
        try {
            return new JSONObject().put("error", sentence).toString();
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    @Override public void onOpen(WebSocket opened, Response response) {
        new Thread(this::record, "corvi-recorder").start();
    }

    /** The permission was asked for before this was made. */
    @SuppressLint("MissingPermission")
    private void record() {
        AudioRecord microphone = null;
        try {
            int room = AudioRecord.getMinBufferSize(SAMPLES_PER_SECOND, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            microphone = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLES_PER_SECOND,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(room, CHUNK * 10));
            microphone.startRecording();
            listener.started();
            byte[] chunk = new byte[CHUNK];
            while (recording) {
                int read = microphone.read(chunk, 0, chunk.length);
                if (read < 0) throw new IllegalStateException("the microphone stopped (" + read + ")");
                // Read before the stop was seen: it was still spoken.
                if (!socket.send(ByteString.of(chunk, 0, read))) return;
            }
            socket.send("stop");
        } catch (IllegalStateException | IllegalArgumentException | SecurityException failure) {
            Log.w("corvi", "recording failed", failure);
            listener.said(problem("The microphone cannot be used now. Another app may have it."));
            socket.cancel();
        } finally {
            if (microphone != null) microphone.release();
        }
    }

    @Override public void onMessage(WebSocket from, String message) {
        listener.said(message);
    }

    /** After the text this says nothing new, and the app no longer listens. */
    @Override public void onClosing(WebSocket closing, int code, String reason) {
        recording = false;
        closing.close(1000, null);
        listener.said(problem("The connection to your computer was lost."));
    }

    @Override public void onFailure(WebSocket failed, Throwable failure, Response response) {
        recording = false;
        if (response != null && response.code() == 401) listener.refused();
        else listener.said(problemOf(response));
    }

    /** The word that a refusal can have for the app goes along: it may know what to do about it. */
    private static String problemOf(Response response) {
        if (response == null) return problem("The connection to your computer was lost.");
        if (response.code() == 404) return problem("This Corvi is too old to listen. Update it on your computer.");
        try {
            JSONObject refusal = new JSONObject(response.body().string());
            return new JSONObject().put("error", refusal.getString("error")).put("reason", refusal.optString("reason")).toString();
        } catch (IOException | JSONException unreadable) {
            return problem("Corvi answered with an error (" + response.code() + ").");
        }
    }
}
