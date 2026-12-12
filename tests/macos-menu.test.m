#define PARALLEL_DESKTOP_TEST 1
#import "../tools/macos-launcher.m"
#import <assert.h>

@interface TestWindow : NSObject
@property(nonatomic, strong) NSResponder *firstResponder;
@property(nonatomic, strong) NSWindow *attachedSheet;
@end
@implementation TestWindow
@end

@interface TestWebView : NSObject
@property(nonatomic, copy) NSURL *URL;
@property(nonatomic, copy) NSString *command;
@property(nonatomic, copy) void (^reply)(id, NSError *);
@end
@implementation TestWebView
- (void)callAsyncJavaScript:(NSString *)source arguments:(NSDictionary *)arguments inFrame:(WKFrameInfo *)frame
            inContentWorld:(WKContentWorld *)world completionHandler:(void (^)(id, NSError *))completion {
    self.command = arguments[@"command"];
    assert([source containsString:@"cancelable: true"]);
    self.reply = completion;
}
@end

@interface TestApplication : NSObject
@property(nonatomic, strong) NSWindow *keyWindow;
@property(nonatomic, strong) id undoTarget;
@property(nonatomic, strong) id lastTarget;
@property(nonatomic) SEL lastAction;
@property(nonatomic) NSUInteger fallbackCount;
@end
@implementation TestApplication
- (id)targetForAction:(SEL)action to:(id)target from:(id)sender {
    assert((action == @selector(undo:) || action == @selector(redo:)) && target == nil);
    return self.undoTarget;
}
- (BOOL)sendAction:(SEL)action to:(id)target from:(id)sender {
    self.lastAction = action;
    self.lastTarget = target;
    self.fallbackCount++;
    return YES;
}
@end

static void reply(TestWebView *webView, BOOL handled) {
    assert(webView.reply);
    void (^completion)(id, NSError *) = webView.reply;
    webView.reply = nil;
    completion(@(handled), nil);
}

static void checkWorkspaceArguments(void) {
    assert([workspaceArguments(@{}, @[@"launcher", @"-psn_0_0"])
        isEqualToArray:(@[@"-port", @"47633", @"-open=false"])]);
    assert([workspaceArguments(@{@"ParallelDemo": @YES}, @[@"launcher"])
        isEqualToArray:(@[@"-port", @"47634", @"-demo", @"-open=false"])]);
    assert([workspaceArguments(@{@"WeavePreview": @YES}, @[@"launcher"])
        isEqualToArray:(@[@"-port", @"47635", @"-preview", @"-open=false"])]);
    assert([workspaceArguments(@{@"WeavePreview": @YES}, (@[@"launcher", @"-db", @"/tmp/preview.db", @"-port", @"0"]))
        isEqualToArray:(@[@"-port", @"47635", @"-db", @"/tmp/preview.db", @"-port", @"0", @"-preview", @"-open=false"])]);
}

int main(void) {
    @autoreleasepool {
        checkWorkspaceArguments();
        TestApplication *app = [TestApplication new];
        NSApp = (NSApplication *)app;
        TestWindow *mainWindow = [TestWindow new];
        TestWindow *otherWindow = [TestWindow new];
        mainWindow.firstResponder = (NSResponder *)[NSObject new];
        app.keyWindow = (NSWindow *)mainWindow;
        app.undoTarget = [NSObject new];
        TestWebView *web = [TestWebView new];
        web.URL = [NSURL URLWithString:@"http://127.0.0.1:47231/?view=mind"];
        ParallelLauncher *launcher = [ParallelLauncher new];
        launcher.address = web.URL;
        launcher.window = (NSWindow *)mainWindow;
        launcher.webView = (WKWebView *)web;
        NSMenuItem *item = (NSMenuItem *)[NSObject new];

        [launcher workspaceUndo:item];
        assert([web.command isEqual:@"undo"]);
        reply(web, YES);
        assert(app.fallbackCount == 0);

        [launcher workspaceUndo:item];
        reply(web, NO);
        assert(app.fallbackCount == 1 && app.lastTarget == app.undoTarget && app.lastAction == @selector(undo:));

        [launcher workspaceUndo:item];
        app.keyWindow = (NSWindow *)otherWindow;
        reply(web, NO);
        assert(app.fallbackCount == 1);
        [launcher workspaceUndo:item];
        assert(app.fallbackCount == 2 && app.lastTarget == nil && !web.reply);

        app.keyWindow = (NSWindow *)mainWindow;
        [launcher workspaceUndo:item];
        mainWindow.firstResponder = (NSResponder *)[NSObject new];
        reply(web, NO);
        assert(app.fallbackCount == 2);

        [launcher workspaceUndo:item];
        web.URL = [NSURL URLWithString:@"http://127.0.0.1:47231/?view=board"];
        reply(web, NO);
        assert(app.fallbackCount == 2);
        [launcher workspaceRedo:item];
        assert([web.command isEqual:@"redo"]);
        reply(web, YES);
        assert(app.fallbackCount == 2);
        [launcher workspaceRedo:item];
        reply(web, NO);
        assert(app.fallbackCount == 3 && app.lastTarget == app.undoTarget && app.lastAction == @selector(redo:));
        [launcher workspaceRedo:item];
        app.keyWindow = (NSWindow *)otherWindow;
        reply(web, NO);
        assert(app.fallbackCount == 3);
        [launcher workspaceRedo:item];
        assert(app.fallbackCount == 4 && app.lastTarget == nil && app.lastAction == @selector(redo:) && !web.reply);
        NSApp = nil;
        puts("Mac workspace launch arguments and history command routing passed.");
    }
}
