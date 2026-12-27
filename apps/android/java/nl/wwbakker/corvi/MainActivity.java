package nl.wwbakker.corvi;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.widget.FrameLayout;

import org.bloodlang.ui.BloodView;

/** The one screen: the Blood app, with {@link Shell} connected while it can be seen. */
public final class MainActivity extends Activity {
    static {
        System.loadLibrary("corvi");
    }

    private BloodView view;
    private TerminalInput input;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Shell shell = Shell.of(this);
        input = new TerminalInput(this, shell);
        view = new BloodView(this);
        view.setId(R.id.blood);
        // The view takes events only while it is attached.
        view.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            @Override public void onViewAttachedToWindow(View attached) { shell.attach(MainActivity.this, view, input); }
            @Override public void onViewDetachedFromWindow(View detached) { shell.detach(view); }
        });
        FrameLayout content = new FrameLayout(this);
        content.addView(input, new FrameLayout.LayoutParams(1, 1));
        content.addView(view);
        setContentView(content);
        // Android hands the same intent to an activity it makes again, and to one opened from the recent apps.
        if (state == null && (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) open(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        open(intent);
    }

    /** Go where a tapped notification leads. */
    private void open(Intent intent) {
        String change = intent.getStringExtra(Notice.CHANGE);
        if (change != null) Shell.of(this).open(change);
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        // Without a result the question was cut off.
        Shell.of(this).answered(request, results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED);
    }

    /** Before Android 13 Back is a key, and goes to what has the focus: to the terminal, which leaves
     * it to the view. */
    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        boolean asKey = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU && event.getKeyCode() == KeyEvent.KEYCODE_BACK;
        if (asKey && input.hasFocus() && view.dispatchKeyEvent(event)) return true;
        return super.dispatchKeyEvent(event);
    }

    @Override protected void onStart() {
        super.onStart();
        Shell.of(this).setVisible(true);
    }

    @Override protected void onResume() {
        super.onResume();
        Shell.of(this).tellNotices();
    }

    @Override protected void onStop() {
        Shell.of(this).setVisible(false);
        super.onStop();
    }
}
