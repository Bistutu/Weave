#define PARALLEL_DESKTOP_TEST 1
#import "../tools/macos-launcher.m"
#import <assert.h>

@interface TestWindow : NSObject
@property(nonatomic, strong) NSResponder *firstResponder;
@property(nonatomic, strong) NSWindow *attachedSheet;
@property(nonatomic, copy) NSString *title;
@property(nonatomic) NSUInteger frontCount;
@end
@implementation TestWindow
- (void)makeKeyAndOrderFront:(id)sender {
    self.frontCount++;
}
@end

@interface TestWebView : NSObject
@property(nonatomic, copy) NSURL *URL;
@property(nonatomic, copy) NSString *command;
@property(nonatomic, copy) NSDictionary *deepLink;
@property(nonatomic, copy) void (^reply)(id, NSError *);
@end
@implementation TestWebView
- (void)callAsyncJavaScript:(NSString *)source arguments:(NSDictionary *)arguments inFrame:(WKFrameInfo *)frame
            inContentWorld:(WKContentWorld *)world completionHandler:(void (^)(id, NSError *))completion {
    if ([source containsString:@"weave:deeplink"]) {
        self.deepLink = arguments[@"payload"];
        if (completion) completion(nil, nil);
        return;
    }
    self.command = arguments[@"command"];
    assert([source containsString:@"cancelable: true"]);
    self.reply = completion;
}
@end

@interface TestApplication : NSObject
@property(nonatomic, strong) NSWindow *keyWindow;
@property(nonatomic, strong) NSMenu *mainMenu;
@property(nonatomic, strong) NSMenu *windowsMenu;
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
    assert([workspaceArguments(@{}, (@[@"launcher", @"weave://task/42", @"-psn_0_1"]))
        isEqualToArray:(@[@"-port", @"47633", @"-open=false"])]);
}

static void checkDeepLinks(void) {
    NSDictionary *taskLink = parseWeaveDeepLink([NSURL URLWithString:@"weave://task/42"]);
    assert([taskLink[@"kind"] isEqualToString:@"task"] && [taskLink[@"id"] isEqual:@(42)]);

    NSDictionary *projLink = parseWeaveDeepLink([NSURL URLWithString:@"WEAVE://PROJECT/7/"]);
    assert([projLink[@"kind"] isEqualToString:@"project"] && [projLink[@"id"] isEqual:@(7)]);

    NSDictionary *captureLink = parseWeaveDeepLink([NSURL URLWithString:@"weave://capture?title=Ship%20P3&projectId=3&priority=high"]);
    assert([captureLink[@"kind"] isEqualToString:@"capture"]);
    assert([captureLink[@"title"] isEqualToString:@"Ship P3"]);
    assert([captureLink[@"projectId"] isEqual:@(3)]);
    assert([captureLink[@"priority"] isEqualToString:@"high"]);

    assert(parseWeaveDeepLink([NSURL URLWithString:@"weave://task/0"]) == nil);
    assert(parseWeaveDeepLink([NSURL URLWithString:@"weave://task/abc"]) == nil);
    assert(parseWeaveDeepLink([NSURL URLWithString:@"weave://task/1/extra"]) == nil);
    assert(parseWeaveDeepLink([NSURL URLWithString:@"https://example.com/task/1"]) == nil);

    ParallelLauncher *launcher = [ParallelLauncher new];
    TestApplication *dummyApp = [TestApplication new];
    TestWindow *win = [TestWindow new];
    TestWebView *web = [TestWebView new];
    web.URL = [NSURL URLWithString:@"http://127.0.0.1:47633/?desktop=1"];
    launcher.address = [NSURL URLWithString:@"http://127.0.0.1:47633"];
    launcher.window = (NSWindow *)win;
    launcher.webView = (WKWebView *)web;

    // Deep link arriving before workspace finishes loading is queued and flushed on didFinishNavigation.
    [launcher application:(NSApplication *)dummyApp openURLs:@[[NSURL URLWithString:@"weave://task/88"]]];
    assert(win.frontCount == 1);
    assert(web.deepLink == nil);
    assert([launcher.pendingDeepLink[@"id"] isEqual:@(88)]);
    [launcher webView:(WKWebView *)web didFinishNavigation:nil];
    assert(launcher.workspaceLoaded);
    assert(launcher.pendingDeepLink == nil);
    assert([web.deepLink[@"kind"] isEqualToString:@"task"] && [web.deepLink[@"id"] isEqual:@(88)]);

    // Once loaded, subsequent weave:// openURLs dispatch immediately.
    [launcher application:(NSApplication *)dummyApp openURLs:@[[NSURL URLWithString:@"weave://capture?title=Instant"]]];
    assert(win.frontCount == 2);
    assert([web.deepLink[@"kind"] isEqualToString:@"capture"] && [web.deepLink[@"title"] isEqualToString:@"Instant"]);
}

static void checkMenuLocalization(void) {
    assert([resolveMenuLocale(@[@"zh-Hans-CN", @"en-US"], nil) isEqualToString:@"zh-CN"]);
    assert([resolveMenuLocale(@[@"en-US", @"zh-Hans-CN"], nil) isEqualToString:@"en"]);
    assert([resolveMenuLocale(@[@"ja-JP", @"zh-Hant-TW"], nil) isEqualToString:@"zh-CN"]);
    assert([resolveMenuLocale(@[@"fr-FR"], nil) isEqualToString:@"en"]);
    assert([resolveMenuLocale(@[], nil) isEqualToString:@"en"]);
    assert([resolveMenuLocale(@[@"zh-Hans-CN"], @"en") isEqualToString:@"en"]);
    assert([resolveMenuLocale(@[@"en-US"], @"zh-CN") isEqualToString:@"zh-CN"]);
    assert([resolveMenuLocale(@[@"zh-Hans-CN"], @"invalid") isEqualToString:@"zh-CN"]);

    ParallelLauncher *launcher = [ParallelLauncher new];
    TestWindow *settingsWin = [TestWindow new];
    launcher.settingsWindow = (NSWindow *)settingsWin;

    // Verify English native menu bar.
    [launcher installMenu:@"Weave" locale:@"en"];
    assert([launcher.menuLocale isEqualToString:@"en"]);
    assert([settingsWin.title isEqualToString:@"Settings"]);
    assert(launcher.menuBar.itemArray.count == 5);
    NSMenu *appMenuEn = launcher.menuBar.itemArray[0].submenu;
    NSMenu *fileMenuEn = launcher.menuBar.itemArray[1].submenu;
    NSMenu *editMenuEn = launcher.menuBar.itemArray[2].submenu;
    NSMenu *viewMenuEn = launcher.menuBar.itemArray[3].submenu;
    NSMenu *winMenuEn = launcher.menuBar.itemArray[4].submenu;
    assert([appMenuEn.title isEqualToString:@"Weave"]);
    assert([[appMenuEn itemAtIndex:0].title isEqualToString:@"Settings…"]);
    assert([[appMenuEn itemAtIndex:0].representedObject isEqual:@"settings"]);
    assert([[appMenuEn itemAtIndex:2].title isEqualToString:@"Quit Weave"]);
    assert([fileMenuEn.title isEqualToString:@"File"]);
    assert([[fileMenuEn itemAtIndex:0].title isEqualToString:@"New Task…"]);
    assert([[fileMenuEn itemAtIndex:0].keyEquivalent isEqualToString:@"n"]);
    assert([[fileMenuEn itemAtIndex:1].title isEqualToString:@"Quick Capture…"]);
    assert([[fileMenuEn itemAtIndex:1].representedObject isEqual:@"quickCapture"]);
    assert([editMenuEn.title isEqualToString:@"Edit"]);
    assert([[editMenuEn itemAtIndex:0].title isEqualToString:@"Undo"]);
    assert([[editMenuEn itemAtIndex:1].title isEqualToString:@"Redo"]);
    assert([editMenuEn indexOfItemWithTarget:nil andAction:@selector(paste:)] >= 0);
    assert([[editMenuEn itemAtIndex:editMenuEn.numberOfItems - 1].title isEqualToString:@"Search Tasks…"]);
    assert([viewMenuEn.title isEqualToString:@"View"]);
    assert([[viewMenuEn itemAtIndex:0].title isEqualToString:@"Zoom In"]);
    assert([[viewMenuEn itemAtIndex:1].title isEqualToString:@"Zoom Out"]);
    assert([[viewMenuEn itemAtIndex:2].title isEqualToString:@"Fit to Canvas"]);
    assert([[viewMenuEn itemAtIndex:3].title isEqualToString:@"Actual Size"]);
    assert([winMenuEn.title isEqualToString:@"Window"]);
    assert([[winMenuEn itemAtIndex:0].title isEqualToString:@"Close Window"]);
    assert([[winMenuEn itemAtIndex:1].title isEqualToString:@"Minimize"]);

    // Dynamically switch to Simplified Chinese native menu bar.
    [launcher applyMenuLocale:@"zh-CN" persist:NO];
    assert([launcher.menuLocale isEqualToString:@"zh-CN"]);
    assert([settingsWin.title isEqualToString:@"设置"]);
    NSMenu *appMenuZh = launcher.menuBar.itemArray[0].submenu;
    NSMenu *fileMenuZh = launcher.menuBar.itemArray[1].submenu;
    NSMenu *editMenuZh = launcher.menuBar.itemArray[2].submenu;
    NSMenu *viewMenuZh = launcher.menuBar.itemArray[3].submenu;
    NSMenu *winMenuZh = launcher.menuBar.itemArray[4].submenu;
    assert([[appMenuZh itemAtIndex:0].title isEqualToString:@"设置…"]);
    assert([[appMenuZh itemAtIndex:2].title isEqualToString:@"退出Weave"]);
    assert([fileMenuZh.title isEqualToString:@"文件"]);
    assert([[fileMenuZh itemAtIndex:0].title isEqualToString:@"新建任务…"]);
    assert([[fileMenuZh itemAtIndex:1].title isEqualToString:@"快速速记…"]);
    assert([editMenuZh.title isEqualToString:@"编辑"]);
    assert([[editMenuZh itemAtIndex:0].title isEqualToString:@"撤销"]);
    assert([[editMenuZh itemAtIndex:1].title isEqualToString:@"重做"]);
    assert([[editMenuZh itemAtIndex:editMenuZh.numberOfItems - 1].title isEqualToString:@"搜索任务…"]);
    assert([viewMenuZh.title isEqualToString:@"视图"]);
    assert([[viewMenuZh itemAtIndex:0].title isEqualToString:@"放大画布"]);
    assert([[viewMenuZh itemAtIndex:2].title isEqualToString:@"适应画布"]);
    assert([winMenuZh.title isEqualToString:@"窗口"]);
    assert([[winMenuZh itemAtIndex:0].title isEqualToString:@"关闭窗口"]);
    assert([[winMenuZh itemAtIndex:1].title isEqualToString:@"最小化"]);

    // Unknown locale does not overwrite active locale.
    [launcher applyMenuLocale:@"de-DE" persist:NO];
    assert([launcher.menuLocale isEqualToString:@"zh-CN"]);
    launcher.settingsWindow = nil;
}

int main(void) {
    @autoreleasepool {
        checkWorkspaceArguments();
        checkDeepLinks();
        checkMenuLocalization();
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
