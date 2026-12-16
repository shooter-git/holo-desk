// The CLAP test plugin's window on macOS: four preset buttons and "Load", drawn by AppKit.
#import <Cocoa/Cocoa.h>

@interface HoloTestView : NSView
@property(nonatomic, assign) void *ctx;
@property(nonatomic, assign) void (*pressed)(void *, int, int);
@property(nonatomic, assign) int (*preset)(void *);
@property(nonatomic, assign) int (*loaded)(void *);
@end

@implementation HoloTestView
- (BOOL)isFlipped {
  return YES;
}
- (BOOL)acceptsFirstMouse:(NSEvent *)e {
  (void)e;
  return YES;
}
- (void)drawRect:(NSRect)dirty {
  (void)dirty;
  [[NSColor colorWithSRGBRed:0x20 / 255.0 green:0x28 / 255.0 blue:0x30 / 255.0 alpha:1] setFill];
  NSRectFill(self.bounds);
  int preset = self.preset ? self.preset(self.ctx) : 0;
  for (int k = 0; k < 4; k++) {
    if (k == preset) [[NSColor colorWithSRGBRed:0xF0 / 255.0 green:0xC0 / 255.0 blue:0x40 / 255.0 alpha:1] setFill];
    else [[NSColor colorWithSRGBRed:0x60 / 255.0 green:0x80 / 255.0 blue:0xA0 / 255.0 alpha:1] setFill];
    NSRectFill(NSMakeRect(20 + k * 70, 20, 60, 40));
  }
  int loaded = self.loaded ? self.loaded(self.ctx) : 0;
  if (loaded) [[NSColor colorWithSRGBRed:0x40 / 255.0 green:0xC0 / 255.0 blue:0x60 / 255.0 alpha:1] setFill];
  else [[NSColor colorWithSRGBRed:0xA0 / 255.0 green:0x40 / 255.0 blue:0x40 / 255.0 alpha:1] setFill];
  NSRectFill(NSMakeRect(20, 90, 120, 40));
}
- (void)mouseDown:(NSEvent *)e {
  NSPoint p = [self convertPoint:e.locationInWindow fromView:nil];
  if (self.pressed) self.pressed(self.ctx, (int)p.x, (int)p.y);
  [self setNeedsDisplay:YES];
}
@end

void *holo_test_view_new(void *parent, int w, int h, void *ctx, void (*pressed)(void *, int, int), int (*preset)(void *),
                         int (*loaded)(void *)) {
  HoloTestView *v = [[HoloTestView alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
  v.ctx = ctx;
  v.pressed = pressed;
  v.preset = preset;
  v.loaded = loaded;
  [(__bridge NSView *)parent addSubview:v];
  return (__bridge_retained void *)v;
}

void holo_test_view_free(void *view) {
  HoloTestView *v = (__bridge_transfer HoloTestView *)view;
  [v removeFromSuperview];
}

void holo_test_view_resize(void *view, int w, int h) {
  HoloTestView *v = (__bridge HoloTestView *)view;
  [v setFrameSize:NSMakeSize(w, h)];
  [v setNeedsDisplay:YES];
}
