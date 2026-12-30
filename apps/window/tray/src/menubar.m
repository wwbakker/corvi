/* Corvi's icon in the menu bar of macOS, with its menu. What is pressed goes into a pipe, so that the window's loop can wait for it
 * as it waits for a connection. All of it is called from the window's own thread, as AppKit wants. Elsewhere there is no such bar. */
#include <stddef.h>
#include <stdint.h>
#ifdef __APPLE__
#import <AppKit/AppKit.h>
#include <fcntl.h>
#include <unistd.h>

/* What stands for a click on the icon in the Dock; rows are above 0. */
enum { DOCK = -1 };

static int ends[2] = {-1, -1};
static NSStatusItem *item = nil;
static NSMenu *building = nil;

/* The program's own icon, with a dot when something waits for the user. */
static NSImage *picture(BOOL waits) {
    NSImage *own = [NSImage imageNamed:NSImageNameApplicationIcon];
    NSImage *made = [NSImage imageWithSize:NSMakeSize(18, 18)
                                   flipped:NO
                            drawingHandler:^BOOL(NSRect room) {
                                [own drawInRect:room];
                                if (waits) {
                                    [[NSColor colorWithSRGBRed:1.0 green:0.81 blue:0.35 alpha:1.0] setFill];
                                    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(11, 11, 7, 7)] fill];
                                }
                                return YES;
                            }];
    if (waits) made.accessibilityDescription = @"Something waits for you";
    return made;
}

static void tell(int32_t number) {
    if (ends[1] >= 0 && write(ends[1], &number, sizeof number) < 0) { /* Nobody listens, or not fast enough. */ }
}

@interface CorviTrayTarget : NSObject
- (void)press:(NSMenuItem *)row;
- (void)reopen:(NSAppleEventDescriptor *)event withReply:(NSAppleEventDescriptor *)reply;
@end

@implementation CorviTrayTarget
- (void)press:(NSMenuItem *)row {
    tell((int32_t)row.tag);
}
- (void)reopen:(NSAppleEventDescriptor *)event withReply:(NSAppleEventDescriptor *)reply {
    (void)event;
    (void)reply;
    tell(DOCK);
}
@end

static CorviTrayTarget *target = nil;

static NSMenuItem *row_in(NSMenu *menu, NSInteger number) {
    for (NSMenuItem *row in menu.itemArray) {
        if (row.tag == number && !row.separatorItem) return row;
        NSMenuItem *found = row.submenu == nil ? nil : row_in(row.submenu, number);
        if (found != nil) return found;
    }
    return nil;
}

void corvi_tray_close(void) {
    @autoreleasepool {
        if (item != nil) {
            [[NSAppleEventManager sharedAppleEventManager] removeEventHandlerForEventClass:kCoreEventClass andEventID:kAEReopenApplication];
            /* Its rows know the target, and do not keep it. */
            item.menu = nil;
            [[NSStatusBar systemStatusBar] removeStatusItem:item];
        }
        [item release];
        [building release];
        [target release];
        item = nil;
        building = nil;
        target = nil;
        for (int i = 0; i < 2; i++) {
            if (ends[i] >= 0) close(ends[i]);
            ends[i] = -1;
        }
    }
}

/* What to wait for, or -1 when there can be no icon. */
int32_t corvi_tray_open(void) {
    if (item != nil || ![NSThread isMainThread] || pipe(ends) != 0) return -1;
    for (int i = 0; i < 2; i++) {
        fcntl(ends[i], F_SETFL, O_NONBLOCK);
        fcntl(ends[i], F_SETFD, FD_CLOEXEC);
    }
    @autoreleasepool {
        [NSApplication sharedApplication];
        item = [[[NSStatusBar systemStatusBar] statusItemWithLength:NSSquareStatusItemLength] retain];
    }
    if (item == nil) {
        corvi_tray_close();
        return -1;
    }
    @autoreleasepool {
        target = [[CorviTrayTarget alloc] init];
        item.button.image = picture(NO);
        /* Blood's library hears that the Dock was clicked, but does not tell. */
        [[NSAppleEventManager sharedAppleEventManager] setEventHandler:target
                                                           andSelector:@selector(reopen:withReply:)
                                                         forEventClass:kCoreEventClass
                                                            andEventID:kAEReopenApplication];
    }
    return ends[0];
}

static NSString *words(const uint8_t *text, uint64_t length) {
    if (text == NULL || length == 0) return @"";
    NSString *made = [[[NSString alloc] initWithBytes:text length:(NSUInteger)length encoding:NSUTF8StringEncoding] autorelease];
    return made == nil ? @"" : made;
}

/* Another menu: its rows follow, each after the one that it is under, and then corvi_tray_show. */
void corvi_tray_begin(void) {
    @autoreleasepool {
        [building release];
        building = [[NSMenu alloc] init];
        building.autoenablesItems = NO;
    }
}

/* `under` is 0 for a row of the menu itself. */
void corvi_tray_row(int32_t number, int32_t under, int32_t is_enabled, int32_t is_line, const uint8_t *label, uint64_t length) {
    @autoreleasepool {
        NSMenu *menu = building;
        if (under != 0) {
            NSMenuItem *parent = row_in(building, under);
            if (parent == nil) return;
            if (parent.submenu == nil) {
                NSMenu *made = [[NSMenu alloc] init];
                made.autoenablesItems = NO;
                parent.submenu = made;
                [made release];
            }
            menu = parent.submenu;
        }
        if (is_line) {
            [menu addItem:[NSMenuItem separatorItem]];
            return;
        }
        NSMenuItem *row = [menu addItemWithTitle:words(label, length) action:@selector(press:) keyEquivalent:@""];
        row.target = target;
        row.tag = number;
        row.enabled = is_enabled != 0;
    }
}

void corvi_tray_show(const uint8_t *title, uint64_t length, int32_t waits) {
    @autoreleasepool {
        item.button.image = picture(waits != 0);
        item.button.toolTip = words(title, length);
        item.menu = building;
        [building release];
        building = nil;
    }
}

/* The next row that was pressed, DOCK, or 0 when there is none. */
int32_t corvi_tray_heard(void) {
    int32_t number = 0;
    return ends[0] >= 0 && read(ends[0], &number, sizeof number) == (ssize_t)sizeof number ? number : 0;
}

/* For a test: press a row as the mouse does. */
void corvi_tray_press(int32_t number) {
    @autoreleasepool {
        NSMenuItem *row = row_in(item.menu, number);
        if (row != nil) [row.menu performActionForItemAtIndex:[row.menu indexOfItem:row]];
    }
}

/* For a test: whether the icon has the dot. */
int32_t corvi_tray_waits(void) {
    @autoreleasepool {
        return item.button.image.accessibilityDescription.length > 0;
    }
}
#else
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
#endif
