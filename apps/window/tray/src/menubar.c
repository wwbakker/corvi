/* There is no menu bar icon here. */
#include <stdint.h>
int32_t corvi_tray_open(void) { return -1; }
void corvi_tray_close(void) {}
void corvi_tray_begin(void) {}
void corvi_tray_row(int32_t number, int32_t under, int32_t is_enabled, int32_t is_line, const uint8_t *label, uint64_t length) {
    (void)number, (void)under, (void)is_enabled, (void)is_line, (void)label, (void)length;
}
void corvi_tray_show(const uint8_t *title, uint64_t length, int32_t waits) { (void)title, (void)length, (void)waits; }
int32_t corvi_tray_heard(void) { return 0; }
void corvi_tray_press(int32_t number) { (void)number; }
int32_t corvi_tray_waits(void) { return 0; }
