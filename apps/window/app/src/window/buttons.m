/* Where macOS draws the buttons of the window, over what the window draws itself. Blood's library does not tell. */
#include <stdint.h>
#ifdef __APPLE__
#import <AppKit/AppKit.h>
#endif

/* How far they reach from the left and from the top, in points of the screen. Nothing in full screen, where macOS hides them. */
void corvi_window_buttons(float *right, float *bottom) {
    *right = 0;
    *bottom = 0;
#ifdef __APPLE__
    @autoreleasepool {
        for (NSWindow *window in NSApp.windows) {
            NSWindowStyleMask style = window.styleMask;
            if ((style & NSWindowStyleMaskTitled) == 0 || (style & NSWindowStyleMaskFullSizeContentView) == 0) continue;
            if ([window isKindOfClass:[NSPanel class]] || (style & NSWindowStyleMaskFullScreen) != 0) continue;
            NSButton *last = [window standardWindowButton:NSWindowZoomButton];
            if (last == nil || last.hidden) continue;
            NSRect place = [last convertRect:last.bounds toView:nil];
            *right = (float)NSMaxX(place);
            *bottom = (float)(NSHeight(window.frame) - NSMinY(place));
            return;
        }
    }
#endif
}
