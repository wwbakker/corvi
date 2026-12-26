package nl.wwbakker.corvi;

import android.app.Activity;
import android.os.Bundle;
import android.view.View;

import org.bloodlang.ui.BloodView;

/** The one screen: the Blood app, with {@link Shell} connected while it can be seen. */
public final class MainActivity extends Activity {
    static {
        System.loadLibrary("corvi");
    }

    private BloodView view;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Shell shell = Shell.of(this);
        view = new BloodView(this);
        view.setId(R.id.blood);
        // The view takes events only while it is attached.
        view.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            @Override public void onViewAttachedToWindow(View attached) { shell.attach(view); }
            @Override public void onViewDetachedFromWindow(View detached) { shell.detach(view); }
        });
        setContentView(view);
    }

    @Override protected void onStart() {
        super.onStart();
        Shell.of(this).setVisible(true);
    }

    @Override protected void onStop() {
        Shell.of(this).setVisible(false);
        super.onStop();
    }
}
