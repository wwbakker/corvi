/* Where macOS draws the buttons of the window, over what the window draws itself. Elsewhere there are none. */
#include <stdint.h>

void corvi_window_buttons(float *right, float *bottom) {
    *right = 0;
    *bottom = 0;
}
