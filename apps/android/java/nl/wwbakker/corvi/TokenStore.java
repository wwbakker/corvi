package nl.wwbakker.corvi;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.ProviderException;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import okhttp3.Request;

/**
 * The server this phone is paired with. The device token opens every terminal on that computer, so it
 * is stored encrypted with a key that never leaves the phone's keystore.
 */
final class TokenStore {
    static final class Pairing {
        final String address;
        final String token;

        Pairing(String address, String token) {
            this.address = address;
            this.token = token;
        }

        /** A request to the server, as this phone. */
        Request.Builder request(String path) {
            return new Request.Builder().url(address + path).header("Authorization", "Bearer " + token);
        }
    }

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY = "device-token";
    private static final String CIPHER = "AES/GCM/NoPadding";

    private final SharedPreferences saved;

    TokenStore(Context context) {
        saved = context.getSharedPreferences("pairing", Context.MODE_PRIVATE);
    }

    /** Null when not paired, and when the token can no longer be decrypted: pairing again mends both. */
    Pairing read() {
        String address = saved.getString("address", null);
        String iv = saved.getString("iv", null);
        String token = saved.getString("token", null);
        if (address == null || iv == null || token == null) return null;
        try {
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            byte[] plain = cipher.doFinal(Base64.decode(token, Base64.NO_WRAP));
            return new Pairing(address, new String(plain, StandardCharsets.UTF_8));
        } catch (GeneralSecurityException | java.io.IOException | IllegalArgumentException | ProviderException unreadable) {
            Log.w("corvi", "the saved pairing cannot be decrypted", unreadable);
            return null;
        }
    }

    void write(Pairing pairing) throws GeneralSecurityException, java.io.IOException {
        Cipher cipher = Cipher.getInstance(CIPHER);
        try {
            cipher.init(Cipher.ENCRYPT_MODE, key());
        } catch (GeneralSecurityException | ProviderException unusable) {
            // A key the phone no longer accepts protects nothing: make another.
            Log.w("corvi", "the key for the pairing is replaced", unusable);
            KeyStore store = KeyStore.getInstance(KEYSTORE);
            store.load(null);
            store.deleteEntry(KEY);
            cipher.init(Cipher.ENCRYPT_MODE, key());
        }
        byte[] token = cipher.doFinal(pairing.token.getBytes(StandardCharsets.UTF_8));
        saved.edit()
            .putString("address", pairing.address)
            .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
            .putString("token", Base64.encodeToString(token, Base64.NO_WRAP))
            .apply();
    }

    void clear() {
        saved.edit().clear().apply();
    }

    private static SecretKey key() throws GeneralSecurityException, java.io.IOException {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        SecretKey known = (SecretKey) store.getKey(KEY, null);
        if (known != null) return known;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
        return generator.generateKey();
    }
}
