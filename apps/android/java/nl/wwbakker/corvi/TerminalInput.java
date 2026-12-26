package nl.wwbakker.corvi;

import android.content.Context;
import android.text.Editable;
import android.text.InputType;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;

/**
 * Takes the keyboard for the terminal. Blood's own text fields hold a text to edit; a terminal has
 * none, so everything typed is passed on at once and nothing is kept, suggested or learned.
 */
final class TerminalInput extends View {
    interface Receiver {
        void typed(String text);

        /** {@code code} is Blood's code for the key, {@code mods} its modifier bits. */
        void key(int code, int mods);
    }

    /** `ui.engine`'s HOST_KEY codes, and the modifier bits `mods_from_host_for(.Other)` reads. */
    private static final int BACKSPACE = 127, TAB = 9, ENTER = 13, ESCAPE = 27, UP = 63232, DOWN = 63233, LEFT = 63234,
        RIGHT = 63235, F1 = 63236, INSERT = 63271, DELETE = 63272, HOME = 63273, END = 63275, PAGE_UP = 63276, PAGE_DOWN = 63277;
    private static final int CTRL = 1, SHIFT = 2, ALT = 4;

    private final Receiver receiver;

    TerminalInput(Context context, Receiver receiver) {
        super(context);
        this.receiver = receiver;
        setFocusable(true);
        setFocusableInTouchMode(true);
        setDefaultFocusHighlightEnabled(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
    }

    void show() {
        requestFocus();
        keyboard().showSoftInput(this, 0);
    }

    void hide() {
        keyboard().hideSoftInputFromWindow(getWindowToken(), 0);
        clearFocus();
    }

    private InputMethodManager keyboard() {
        return getContext().getSystemService(InputMethodManager.class);
    }

    @Override public boolean onCheckIsTextEditor() {
        return true;
    }

    @Override public InputConnection onCreateInputConnection(EditorInfo info) {
        // The one kind of field keyboards agree not to correct, while still offering every character.
        info.inputType = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
        info.imeOptions = EditorInfo.IME_ACTION_NONE | EditorInfo.IME_FLAG_NO_ENTER_ACTION
            | EditorInfo.IME_FLAG_NO_FULLSCREEN | EditorInfo.IME_FLAG_NO_EXTRACT_UI
            | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
        return new BaseInputConnection(this, true) {
            @Override public boolean commitText(CharSequence text, int cursor) {
                super.commitText(text, cursor);
                pass();
                return true;
            }

            @Override public boolean finishComposingText() {
                super.finishComposingText();
                pass();
                return true;
            }

            @Override public boolean deleteSurroundingText(int before, int after) {
                for (int i = 0; i < before; i++) receiver.key(BACKSPACE, 0);
                for (int i = 0; i < after; i++) receiver.key(DELETE, 0);
                return true;
            }

            @Override public boolean deleteSurroundingTextInCodePoints(int before, int after) {
                return deleteSurroundingText(before, after);
            }

            private void pass() {
                Editable text = getEditable();
                if (text == null || text.length() == 0) return;
                String typed = text.toString();
                text.clear();
                receiver.typed(typed);
            }
        };
    }

    @Override public boolean onKeyDown(int code, KeyEvent event) {
        if (event.isSystem() || code == KeyEvent.KEYCODE_BACK) return super.onKeyDown(code, event);
        int mods = (event.isCtrlPressed() ? CTRL : 0) | (event.isShiftPressed() ? SHIFT : 0) | (event.isAltPressed() ? ALT : 0);
        int named = named(code);
        if (named != 0) {
            receiver.key(named, mods);
            return true;
        }
        // The character as it is without Ctrl and Alt, which are passed on beside it.
        boolean chord = event.isCtrlPressed() || event.isAltPressed();
        int character = event.getUnicodeChar(event.getMetaState() & ~(KeyEvent.META_CTRL_MASK | KeyEvent.META_ALT_MASK));
        if (character == 0 || (character & KeyCharacterMap.COMBINING_ACCENT) != 0) return super.onKeyDown(code, event);
        if (chord) receiver.key(character, mods);
        else receiver.typed(new String(Character.toChars(character)));
        return true;
    }

    private static int named(int code) {
        if (code >= KeyEvent.KEYCODE_F1 && code <= KeyEvent.KEYCODE_F12) return F1 + code - KeyEvent.KEYCODE_F1;
        switch (code) {
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER: return ENTER;
            case KeyEvent.KEYCODE_DEL: return BACKSPACE;
            case KeyEvent.KEYCODE_FORWARD_DEL: return DELETE;
            case KeyEvent.KEYCODE_INSERT: return INSERT;
            case KeyEvent.KEYCODE_TAB: return TAB;
            case KeyEvent.KEYCODE_ESCAPE: return ESCAPE;
            case KeyEvent.KEYCODE_DPAD_UP: return UP;
            case KeyEvent.KEYCODE_DPAD_DOWN: return DOWN;
            case KeyEvent.KEYCODE_DPAD_LEFT: return LEFT;
            case KeyEvent.KEYCODE_DPAD_RIGHT: return RIGHT;
            case KeyEvent.KEYCODE_MOVE_HOME: return HOME;
            case KeyEvent.KEYCODE_MOVE_END: return END;
            case KeyEvent.KEYCODE_PAGE_UP: return PAGE_UP;
            case KeyEvent.KEYCODE_PAGE_DOWN: return PAGE_DOWN;
            default: return 0;
        }
    }
}
