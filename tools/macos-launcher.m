#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <signal.h>
#import <math.h>

static BOOL isWeaveURLString(NSString *value) {
    if (![value isKindOfClass:NSString.class]) return NO;
    return [value.lowercaseString hasPrefix:@"weave://"];
}

static NSNumber *parsePositiveInt64(NSString *raw) {
    if (![raw isKindOfClass:NSString.class] || raw.length == 0 || raw.length > 18) return nil;
    NSCharacterSet *nonDigits = [NSCharacterSet.decimalDigitCharacterSet invertedSet];
    if ([raw rangeOfCharacterFromSet:nonDigits].location != NSNotFound) return nil;
    long long parsed = raw.longLongValue;
    if (parsed < 1) return nil;
    return @(parsed);
}

static NSDictionary *parseWeaveDeepLink(NSURL *url) {
    if (![url isKindOfClass:NSURL.class]) return nil;
    if (![url.scheme.lowercaseString isEqualToString:@"weave"]) return nil;
    NSString *host = url.host.lowercaseString;
    if (host.length == 0) return nil;

    if ([host isEqualToString:@"task"] || [host isEqualToString:@"project"]) {
        NSString *rawPath = [url.path stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@"/"]];
        if ([rawPath containsString:@"/"]) return nil;
        NSNumber *entityID = parsePositiveInt64(rawPath);
        if (!entityID) return nil;
        return @{@"kind": host, @"id": entityID, @"url": url.absoluteString ?: @""};
    }

    if ([host isEqualToString:@"capture"]) {
        NSMutableDictionary *payload = [NSMutableDictionary dictionaryWithDictionary:@{
            @"kind": @"capture",
            @"url": url.absoluteString ?: @"",
        }];
        NSURLComponents *components = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
        for (NSURLQueryItem *item in components.queryItems) {
            if (item.value.length == 0) continue;
            if ([item.name isEqualToString:@"title"] || [item.name isEqualToString:@"notes"] ||
                [item.name isEqualToString:@"dueAt"] || [item.name isEqualToString:@"priority"] ||
                [item.name isEqualToString:@"tags"]) {
                payload[item.name] = item.value;
            } else if ([item.name isEqualToString:@"projectId"]) {
                NSNumber *pid = parsePositiveInt64(item.value);
                if (pid) payload[@"projectId"] = pid;
            }
        }
        return [payload copy];
    }

    return nil;
}

static NSArray<NSString *> *workspaceArguments(NSDictionary *metadata, NSArray<NSString *> *commandLine) {
    BOOL demo = [metadata[@"ParallelDemo"] boolValue];
    BOOL preview = [metadata[@"WeavePreview"] boolValue];
    NSString *port = preview ? @"47635" : (demo ? @"47634" : @"47633");
    NSMutableArray<NSString *> *arguments = [NSMutableArray arrayWithArray:@[@"-port", port]];
    if (demo) [arguments addObject:@"-demo"];
    for (NSUInteger i = 1; i < commandLine.count; i++) {
        NSString *argument = commandLine[i];
        if (![argument hasPrefix:@"-psn_"] && !isWeaveURLString(argument)) [arguments addObject:argument];
    }
    if (preview) [arguments addObject:@"-preview"];
    [arguments addObject:@"-open=false"];
    return arguments;
}

static NSColor *workspaceWindowBackgroundColor(void) {
    return [NSColor colorWithName:@"WeavePaper" dynamicProvider:^NSColor *(NSAppearance *appearance) {
        BOOL dark = [appearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]] == NSAppearanceNameDarkAqua;
        return dark
            ? [NSColor colorWithSRGBRed:17.0 / 255.0 green:20.0 / 255.0 blue:25.0 / 255.0 alpha:1.0]
            : NSColor.whiteColor;
    }];
}

static NSString *newUISession(void) {
    uint8_t keys[64];
    arc4random_buf(keys, sizeof(keys));
    NSMutableString *hex = [NSMutableString stringWithCapacity:sizeof(keys) * 2];
    for (NSUInteger i = 0; i < sizeof(keys); i++) {
        [hex appendFormat:@"%02x", (unsigned int)keys[i]];
    }
    return hex;
}

static NSString *normalizeMenuLocale(NSString *locale) {
    if (![locale isKindOfClass:NSString.class]) return nil;
    NSString *trimmed = [[locale stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if ([trimmed hasPrefix:@"zh"]) return @"zh-CN";
    if ([trimmed hasPrefix:@"en"]) return @"en";
    return nil;
}

static NSString *resolveMenuLocale(NSArray<NSString *> *preferredLanguages, NSString *overrideLocale) {
    NSString *override = normalizeMenuLocale(overrideLocale);
    if (override) return override;
    for (NSString *language in preferredLanguages) {
        NSString *matched = normalizeMenuLocale(language);
        if (matched) return matched;
    }
    return @"en";
}

static NSDictionary<NSString *, NSString *> *localizedMenuStrings(NSString *locale) {
    if ([normalizeMenuLocale(locale) isEqualToString:@"zh-CN"]) {
        return @{
            @"settings": @"设置…",
            @"settingsTitle": @"设置",
            @"quitFormat": @"退出%@",
            @"file": @"文件",
            @"newTask": @"新建任务…",
            @"quickCapture": @"快速速记…",
            @"palette": @"命令面板…",
            @"edit": @"编辑",
            @"undo": @"撤销",
            @"redo": @"重做",
            @"cut": @"剪切",
            @"copy": @"复制",
            @"paste": @"粘贴",
            @"selectAll": @"全选",
            @"search": @"搜索任务…",
            @"view": @"视图",
            @"zoomIn": @"放大画布",
            @"zoomOut": @"缩小画布",
            @"fit": @"适应画布",
            @"zoomActual": @"实际大小",
            @"toggleSidebar": @"切换侧栏",
            @"window": @"窗口",
            @"closeWindow": @"关闭窗口",
            @"minimize": @"最小化",
            @"showMainWindow": @"显示主窗口",
            @"downloadErrorTitle": @"无法保存下载",
            @"downloadErrorDetail": @"请选择可写入的文件夹后重试。",
            @"startupErrorTitle": @"Weave 暂时无法启动",
            @"startupErrorDetail": @"请重新打开应用。",
        };
    }
    return @{
        @"settings": @"Settings…",
        @"settingsTitle": @"Settings",
        @"quitFormat": @"Quit %@",
        @"file": @"File",
        @"newTask": @"New Task…",
        @"quickCapture": @"Quick Capture…",
        @"palette": @"Command Palette…",
        @"edit": @"Edit",
        @"undo": @"Undo",
        @"redo": @"Redo",
        @"cut": @"Cut",
        @"copy": @"Copy",
        @"paste": @"Paste",
        @"selectAll": @"Select All",
        @"search": @"Search Tasks…",
        @"view": @"View",
        @"zoomIn": @"Zoom In",
        @"zoomOut": @"Zoom Out",
        @"fit": @"Fit to Canvas",
        @"zoomActual": @"Actual Size",
        @"toggleSidebar": @"Toggle Sidebar",
        @"window": @"Window",
        @"closeWindow": @"Close Window",
        @"minimize": @"Minimize",
        @"showMainWindow": @"Show Main Window",
        @"downloadErrorTitle": @"Could Not Save Download",
        @"downloadErrorDetail": @"Choose a writable folder and try again.",
        @"startupErrorTitle": @"Weave Could Not Start",
        @"startupErrorDetail": @"Please reopen the app.",
    };
}

@interface ParallelLauncher : NSObject <NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler>
@property(nonatomic, copy) NSString *appName;
@property(nonatomic, copy) NSString *menuLocale;
@property(nonatomic, strong) NSMenu *menuBar;
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) NSWindow *settingsWindow;
@property(nonatomic, strong) WKWebView *settingsView;
@property(nonatomic, strong) NSMapTable<WKDownload *, NSDictionary *> *downloads;
@property(nonatomic, strong) NSTask *server;
@property(nonatomic, strong) NSMutableData *output;
@property(nonatomic, strong) NSURL *address;
@property(nonatomic, copy) NSString *uiSession;
@property(nonatomic, strong) dispatch_source_t stopSignal;
@property(nonatomic) BOOL quitting;
@property(nonatomic) int exitStatus;
@property(nonatomic) CGFloat canvasMagnification;
@property(nonatomic) NSPoint canvasMagnificationPoint;
@property(nonatomic) BOOL forwardingCanvasMagnification;
@property(nonatomic, copy) NSDictionary *pendingDeepLink;
@property(nonatomic) BOOL workspaceLoaded;
@property(nonatomic) BOOL workspaceClosed;
@property(nonatomic) BOOL closeAfterExitingFullScreen;
@end

@implementation ParallelLauncher

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSBundle *bundle = NSBundle.mainBundle;
    NSString *name = [bundle objectForInfoDictionaryKey:@"CFBundleName"] ?: @"Weave";
    NSString *savedLocale = [NSUserDefaults.standardUserDefaults stringForKey:@"WeaveMenuLocale"];
    [self installMenu:name locale:resolveMenuLocale(NSLocale.preferredLanguages, savedLocale)];
    [self createWindow:name];
    for (NSString *arg in NSProcessInfo.processInfo.arguments) {
        if (isWeaveURLString(arg)) {
            NSDictionary *parsed = parseWeaveDeepLink([NSURL URLWithString:arg]);
            if (parsed) {
                self.pendingDeepLink = parsed;
                break;
            }
        }
    }

    self.server = [[NSTask alloc] init];
    self.server.executableURL = [bundle.executableURL.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"WeaveCore"];
    self.server.arguments = workspaceArguments(bundle.infoDictionary, NSProcessInfo.processInfo.arguments);
    self.uiSession = newUISession();
    NSMutableDictionary *environment = NSProcessInfo.processInfo.environment.mutableCopy;
    environment[@"WEAVE_UI_SESSION"] = self.uiSession;
    self.server.environment = environment;
    self.server.standardInput = NSFileHandle.fileHandleWithNullDevice;
    self.output = [NSMutableData data];
    NSPipe *pipe = [NSPipe pipe];
    self.server.standardOutput = pipe;
    self.server.standardError = pipe;
    __weak ParallelLauncher *launcher = self;
    pipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *file) {
        NSData *data = file.availableData;
        if (data.length == 0) {
            file.readabilityHandler = nil;
            return;
        }
        dispatch_async(dispatch_get_main_queue(), ^{ [launcher collectOutput:data]; });
    };
    self.server.terminationHandler = ^(NSTask *task) {
        // AppKit waits in its modal run loop after NSTerminateLater.
        [launcher performSelectorOnMainThread:@selector(serverExited:)
                                   withObject:@(task.terminationStatus)
                                waitUntilDone:NO
                                        modes:@[NSRunLoopCommonModes, NSModalPanelRunLoopMode]];
    };

    NSError *error = nil;
    if (![self.server launchAndReturnError:&error]) {
        pipe.fileHandleForReading.readabilityHandler = nil;
        [self reportError:error.localizedDescription];
        return;
    }

    signal(SIGTERM, SIG_IGN);
    self.stopSignal = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(self.stopSignal, ^{ [NSApp terminate:nil]; });
    dispatch_resume(self.stopSignal);
}

- (NSDictionary<NSString *, NSString *> *)currentMenuStrings {
    return localizedMenuStrings(self.menuLocale ?: resolveMenuLocale(NSLocale.preferredLanguages, nil));
}

- (NSMenu *)buildMenuBarForApp:(NSString *)name locale:(NSString *)locale windowsMenu:(NSMenu * __autoreleasing *)windowsMenuOut {
    NSString *appTitle = name.length ? name : @"Weave";
    NSDictionary<NSString *, NSString *> *strings = localizedMenuStrings(locale);
    NSMenu *menuBar = [[NSMenu alloc] init];
    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:appTitle];
    [self addCommand:@"settings" title:strings[@"settings"] key:@"," toMenu:appMenu];
    [appMenu addItem:NSMenuItem.separatorItem];
    NSString *quitTitle = [NSString stringWithFormat:strings[@"quitFormat"], appTitle];
    [appMenu addItemWithTitle:quitTitle action:@selector(terminate:) keyEquivalent:@"q"].target = NSApp;
    appItem.submenu = appMenu;
    [menuBar addItem:appItem];

    NSMenuItem *fileItem = [[NSMenuItem alloc] init];
    NSMenu *file = [[NSMenu alloc] initWithTitle:strings[@"file"]];
    [self addCommand:@"newTask" title:strings[@"newTask"] key:@"n" toMenu:file];
    NSMenuItem *captureItem = [file addItemWithTitle:strings[@"quickCapture"] action:@selector(workspaceCommand:) keyEquivalent:@"n"];
    captureItem.target = self;
    captureItem.representedObject = @"quickCapture";
    captureItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [file addItem:NSMenuItem.separatorItem];
    [self addCommand:@"palette" title:strings[@"palette"] key:@"k" toMenu:file];
    fileItem.submenu = file;
    [menuBar addItem:fileItem];

    NSMenuItem *editItem = [[NSMenuItem alloc] init];
    NSMenu *edit = [[NSMenu alloc] initWithTitle:strings[@"edit"]];
    [edit addItemWithTitle:strings[@"undo"] action:@selector(workspaceUndo:) keyEquivalent:@"z"].target = self;
    NSMenuItem *redo = [edit addItemWithTitle:strings[@"redo"] action:@selector(workspaceRedo:) keyEquivalent:@"z"];
    redo.target = self;
    redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [edit addItem:NSMenuItem.separatorItem];
    [edit addItemWithTitle:strings[@"cut"] action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:strings[@"copy"] action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:strings[@"paste"] action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:strings[@"selectAll"] action:@selector(selectAll:) keyEquivalent:@"a"];
    [edit addItem:NSMenuItem.separatorItem];
    [self addCommand:@"search" title:strings[@"search"] key:@"f" toMenu:edit];
    editItem.submenu = edit;
    [menuBar addItem:editItem];

    NSMenuItem *viewItem = [[NSMenuItem alloc] init];
    NSMenu *view = [[NSMenu alloc] initWithTitle:strings[@"view"]];
    [self addCommand:@"zoomIn" title:strings[@"zoomIn"] key:@"+" toMenu:view];
    [self addCommand:@"zoomOut" title:strings[@"zoomOut"] key:@"-" toMenu:view];
    [self addCommand:@"fit" title:strings[@"fit"] key:@"0" toMenu:view];
    [self addCommand:@"zoomActual" title:strings[@"zoomActual"] key:@"1" toMenu:view];
    [view addItem:NSMenuItem.separatorItem];
    [self addCommand:@"toggleSidebar" title:strings[@"toggleSidebar"] key:@"\\" toMenu:view];
    viewItem.submenu = view;
    [menuBar addItem:viewItem];

    NSMenuItem *windowItem = [[NSMenuItem alloc] init];
    NSMenu *windows = [[NSMenu alloc] initWithTitle:strings[@"window"]];
    [windows addItemWithTitle:strings[@"closeWindow"] action:@selector(performClose:) keyEquivalent:@"w"];
    [windows addItemWithTitle:strings[@"minimize"] action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [windows addItem:NSMenuItem.separatorItem];
    NSMenuItem *showMainItem = [windows addItemWithTitle:strings[@"showMainWindow"] action:@selector(showWorkspaceWindow:) keyEquivalent:@""];
    showMainItem.target = self;
    windowItem.submenu = windows;
    [menuBar addItem:windowItem];
    if (windowsMenuOut) *windowsMenuOut = windows;
    return menuBar;
}

- (void)installMenu:(NSString *)name locale:(NSString *)locale {
    self.appName = name.length ? name : @"Weave";
    self.menuLocale = resolveMenuLocale(NSLocale.preferredLanguages, locale);
    NSMenu *windows = nil;
    NSMenu *menuBar = [self buildMenuBarForApp:self.appName locale:self.menuLocale windowsMenu:&windows];
    self.menuBar = menuBar;
    NSApp.windowsMenu = windows;
    NSApp.mainMenu = menuBar;
    if (self.settingsWindow) {
        self.settingsWindow.title = [self currentMenuStrings][@"settingsTitle"];
    }
}

- (void)installMenu:(NSString *)name {
    [self installMenu:name locale:resolveMenuLocale(NSLocale.preferredLanguages, self.menuLocale)];
}

- (void)applyMenuLocale:(NSString *)locale persist:(BOOL)persist {
    NSString *normalized = normalizeMenuLocale(locale);
    if (!normalized) return;
    if (persist) {
        [NSUserDefaults.standardUserDefaults setObject:normalized forKey:@"WeaveMenuLocale"];
    }
    if (![normalized isEqualToString:self.menuLocale]) {
        [self installMenu:self.appName ?: @"Weave" locale:normalized];
    }
}

- (void)addCommand:(NSString *)command title:(NSString *)title key:(NSString *)key toMenu:(NSMenu *)menu {
    NSMenuItem *item = [menu addItemWithTitle:title action:@selector(workspaceCommand:) keyEquivalent:key];
    item.target = self;
    item.representedObject = command;
}

- (void)dispatchWorkspaceCommand:(NSString *)command completion:(void (^)(id, NSError *))completion {
    if (self.quitting || ![self isWorkspaceURL:self.webView.URL]) return;
    [self.webView callAsyncJavaScript:@"return !window.dispatchEvent(new CustomEvent('parallel:command', { detail: command, cancelable: true }));"
                            arguments:@{@"command": command}
                               inFrame:nil
                        inContentWorld:WKContentWorld.pageWorld
                    completionHandler:completion];
}

- (void)workspaceCommand:(NSMenuItem *)sender {
    NSString *command = [sender.representedObject isKindOfClass:NSString.class] ? sender.representedObject : nil;
    if (!command.length) return;
    if (![command isEqualToString:@"settings"] &&
        (self.workspaceClosed || !self.window.isVisible || self.window.isMiniaturized)) {
        [self showWorkspaceWindow];
    }
    [self dispatchWorkspaceCommand:command completion:nil];
}

- (void)dispatchDeepLink:(NSDictionary *)payload {
    if (!payload || self.quitting || ![self isWorkspaceURL:self.webView.URL]) return;
    [self.webView callAsyncJavaScript:@"window.dispatchEvent(new CustomEvent('weave:deeplink', { detail: payload }));"
                            arguments:@{@"payload": payload}
                               inFrame:nil
                        inContentWorld:WKContentWorld.pageWorld
                    completionHandler:nil];
}

- (void)handleDeepLink:(NSDictionary *)payload {
    if (!payload || self.quitting) return;
    [self showWorkspaceWindow];
    if (self.workspaceLoaded && [self isWorkspaceURL:self.webView.URL]) {
        [self dispatchDeepLink:payload];
    } else {
        self.pendingDeepLink = payload;
    }
}

- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    for (NSURL *url in urls) {
        NSDictionary *payload = parseWeaveDeepLink(url);
        if (payload) {
            [self handleDeepLink:payload];
            break;
        }
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    if (webView == self.webView && [self isWorkspaceURL:webView.URL]) {
        self.workspaceLoaded = YES;
        if (self.pendingDeepLink) {
            NSDictionary *payload = self.pendingDeepLink;
            self.pendingDeepLink = nil;
            [self dispatchDeepLink:payload];
        }
    }
}

- (void)sendCanvasMagnification {
    if (self.forwardingCanvasMagnification || self.canvasMagnification == 0) return;
    CGFloat delta = self.canvasMagnification;
    self.canvasMagnification = 0;
    if (self.quitting || ![self isWorkspaceURL:self.webView.URL]) return;
    NSPoint point = self.canvasMagnificationPoint;
    self.forwardingCanvasMagnification = YES;
    __weak ParallelLauncher *launcher = self;
    [self.webView callAsyncJavaScript:@"window.dispatchEvent(new CustomEvent('parallel:canvas-zoom', { detail: magnification }));"
                            arguments:@{@"magnification": @{@"delta": @(delta), @"x": @(point.x), @"y": @(point.y)}}
                               inFrame:nil
                        inContentWorld:WKContentWorld.pageWorld
                    completionHandler:^(id value, NSError *error) {
        launcher.forwardingCanvasMagnification = NO;
        if (error) launcher.canvasMagnification = 0;
        [launcher sendCanvasMagnification];
    }];
}

- (void)magnifyCanvasBy:(CGFloat)amount atPoint:(NSPoint)point {
    NSRect bounds = self.webView.bounds;
    if (!isfinite(amount) || amount <= -1 || amount == 0 || !NSPointInRect(point, bounds)) return;
    self.canvasMagnification += log1p(amount);
    self.canvasMagnificationPoint = NSMakePoint(point.x - NSMinX(bounds),
        self.webView.isFlipped ? point.y - NSMinY(bounds) : NSMaxY(bounds) - point.y);
    [self sendCanvasMagnification];
}

- (void)canvasMagnified:(NSMagnificationGestureRecognizer *)recognizer {
    if (recognizer.state == NSGestureRecognizerStateCancelled) return;
    [self magnifyCanvasBy:recognizer.magnification atPoint:[recognizer locationInView:self.webView]];
    recognizer.magnification = 0;
}

- (void)dispatchHistoryCommand:(NSString *)command nativeAction:(SEL)action sender:(NSMenuItem *)sender {
    if (self.quitting) return;
    NSWindow *window = NSApp.keyWindow;
    NSURL *location = self.webView.URL;
    if (window != self.window || window.attachedSheet || ![self isWorkspaceURL:location]) {
        [NSApp sendAction:action to:nil from:sender];
        return;
    }
    NSResponder *responder = window.firstResponder;
    id target = [NSApp targetForAction:action to:nil from:sender];
    [self dispatchWorkspaceCommand:command completion:^(id value, NSError *error) {
        if ([value isKindOfClass:NSNumber.class] && [value boolValue]) return;
        if (!self.quitting && target && NSApp.keyWindow == window && window.firstResponder == responder &&
            [self.webView.URL isEqual:location]) {
            [NSApp sendAction:action to:target from:sender];
        }
    }];
}

- (void)workspaceUndo:(NSMenuItem *)sender {
    [self dispatchHistoryCommand:@"undo" nativeAction:@selector(undo:) sender:sender];
}

- (void)workspaceRedo:(NSMenuItem *)sender {
    [self dispatchHistoryCommand:@"redo" nativeAction:@selector(redo:) sender:sender];
}

- (WKWebViewConfiguration *)workspaceConfiguration {
    return [[WKWebViewConfiguration alloc] init];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (message.webView != self.webView || !message.frameInfo.isMainFrame ||
        ![self isWorkspaceURL:message.frameInfo.request.URL] || self.quitting) return;
    if ([message.name isEqualToString:@"parallelSettings"] && [message.body isEqual:@"show"]) {
        [self showSettingsWindow];
    } else if ([message.name isEqualToString:@"weaveLocale"] && [message.body isKindOfClass:NSString.class]) {
        [self applyMenuLocale:(NSString *)message.body persist:YES];
    }
}

- (void)showSettingsWindow {
    if (!self.settingsWindow) {
        NSRect screen = (self.window.screen ?: NSScreen.mainScreen).visibleFrame;
        CGSize size = CGSizeMake(MIN(820, screen.size.width * .94), MIN(580, screen.size.height * .91));
        self.settingsWindow = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, size.width, size.height)
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
            backing:NSBackingStoreBuffered defer:NO];
        self.settingsWindow.contentMinSize = CGSizeMake(520, 380);
        self.settingsWindow.releasedWhenClosed = NO;
        self.settingsWindow.title = [self currentMenuStrings][@"settingsTitle"];
        self.settingsWindow.backgroundColor = workspaceWindowBackgroundColor();
        [self.settingsWindow center];

        WKWebViewConfiguration *configuration = [self workspaceConfiguration];
        configuration.websiteDataStore = self.webView.configuration.websiteDataStore;
        self.settingsView = [[WKWebView alloc] initWithFrame:self.settingsWindow.contentView.bounds configuration:configuration];
        self.settingsView.navigationDelegate = self;
        self.settingsView.UIDelegate = self;
        self.settingsWindow.contentView = self.settingsView;
        NSURL *page = [self workspacePage:@"window=settings"];
        [self.settingsView loadRequest:[NSURLRequest requestWithURL:page]];
    }
    [self.settingsWindow makeKeyAndOrderFront:nil];
}

- (NSURL *)workspacePage:(NSString *)query {
    NSURLComponents *components = [NSURLComponents componentsWithURL:self.address resolvingAgainstBaseURL:YES];
    components.path = @"/";
    components.query = query;
    components.fragment = [@"weave-session=" stringByAppendingString:self.uiSession];
    return components.URL;
}

- (void)createWindow:(NSString *)name {
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    NSRect screen = NSScreen.mainScreen.visibleFrame;
    CGSize size = CGSizeMake(MIN(1360, screen.size.width * .94), MIN(850, screen.size.height * .94));
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, size.width, size.height)
                                               styleMask:style backing:NSBackingStoreBuffered defer:NO];
    self.window.title = name;
    self.window.titleVisibility = NSWindowTitleHidden;
    self.window.titlebarAppearsTransparent = YES;
    self.window.backgroundColor = workspaceWindowBackgroundColor();
    self.window.contentMinSize = CGSizeMake(380, 440);
    self.window.releasedWhenClosed = NO;
    self.window.delegate = self;
    self.workspaceClosed = NO;
    self.closeAfterExitingFullScreen = NO;
    [self.window center];
    [self.window setFrameAutosaveName:@"ParallelWorkspace"];
    self.downloads = NSMapTable.strongToStrongObjectsMapTable;

    WKWebViewConfiguration *configuration = [self workspaceConfiguration];
    [configuration.userContentController addScriptMessageHandler:self name:@"parallelSettings"];
    [configuration.userContentController addScriptMessageHandler:self name:@"weaveLocale"];
    self.webView = [[WKWebView alloc] initWithFrame:self.window.contentView.bounds configuration:configuration];
    self.webView.navigationDelegate = self;
    self.webView.UIDelegate = self;
    [self.webView addGestureRecognizer:[[NSMagnificationGestureRecognizer alloc]
        initWithTarget:self action:@selector(canvasMagnified:)]];
    self.window.contentView = self.webView;
    [self.window makeFirstResponder:self.webView];
    [self showWorkspaceWindow];
}

- (void)showWorkspaceWindow {
    if (!self.window || self.quitting) return;
    self.workspaceClosed = NO;
    self.closeAfterExitingFullScreen = NO;
    if (self.window.isMiniaturized) {
        [self.window deminiaturize:nil];
    }
    [self.window makeKeyAndOrderFront:nil];
    if (self.webView && (self.window.firstResponder == nil || self.window.firstResponder == self.window)) {
        [self.window makeFirstResponder:self.webView];
    }
    NSApplication *app = NSApp;
    if ([app respondsToSelector:@selector(activate)]) {
        [app activate];
    }
}

- (void)showWorkspaceWindow:(id)sender {
    [self showWorkspaceWindow];
}

- (void)collectOutput:(NSData *)data {
    [self.output appendData:data];
    if (self.address == nil) {
        NSString *log = [[NSString alloc] initWithData:self.output encoding:NSUTF8StringEncoding];
        if (log != nil) {
            NSArray<NSString *> *lines = [log componentsSeparatedByString:@"\n"];
            for (NSUInteger i = 0; i + 1 < lines.count; i++) {
                NSString *line = lines[i];
                NSString *prefix = [line hasPrefix:@"Weave · "] ? @"Weave · " : @"并行 · ";
                if ([line hasPrefix:[prefix stringByAppendingString:@"http://127.0.0.1:"]]) {
                    NSURL *url = [NSURL URLWithString:[line substringFromIndex:prefix.length]];
                    if (url.port.integerValue > 0) {
                        self.address = url;
                        NSURL *page = [self workspacePage:@"desktop=1"];
                        [self.webView loadRequest:[NSURLRequest requestWithURL:page]];
                    }
                    break;
                }
            }
        }
    }
    if (self.output.length > 8192) {
        [self.output setData:[self.output subdataWithRange:NSMakeRange(self.output.length - 4096, 4096)]];
    }
}

- (void)checkpointWorkspace {
    if (self.quitting || ![self isWorkspaceURL:self.webView.URL]) return;
    [self.webView evaluateJavaScript:@"window.dispatchEvent(new Event('parallel:checkpoint'))"
                   completionHandler:nil];
}

- (BOOL)windowShouldClose:(NSWindow *)sender {
    if (sender == self.window && !self.quitting && (sender.styleMask & NSWindowStyleMaskFullScreen) != 0) {
        if (!self.closeAfterExitingFullScreen) {
            self.closeAfterExitingFullScreen = YES;
            [sender toggleFullScreen:nil];
        }
        return NO;
    }
    return YES;
}

- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object == self.window) {
        self.closeAfterExitingFullScreen = NO;
        if (!self.quitting) {
            self.workspaceClosed = YES;
            [self checkpointWorkspace];
        }
    }
}

- (void)windowDidExitFullScreen:(NSNotification *)notification {
    if (notification.object == self.window && self.closeAfterExitingFullScreen) {
        self.closeAfterExitingFullScreen = NO;
        if (!self.quitting) {
            [self.window close];
        }
    }
}

- (void)windowDidFailToExitFullScreen:(NSWindow *)window {
    if (window == self.window) {
        self.closeAfterExitingFullScreen = NO;
    }
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)hasVisibleWindows {
    if (!hasVisibleWindows || !self.window.isVisible || self.window.isMiniaturized) {
        [self showWorkspaceWindow];
    }
    return NO;
}

- (void)applicationDidBecomeActive:(NSNotification *)notification {
    if (self.workspaceClosed && !self.quitting && !self.window.isVisible && !self.window.isMiniaturized &&
        !self.settingsWindow.isVisible) {
        [self showWorkspaceWindow];
    }
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return NO;
}

- (BOOL)isWorkspaceURL:(NSURL *)url {
    return [url.scheme isEqualToString:self.address.scheme] &&
           [url.host isEqualToString:self.address.host] &&
           [url.port isEqualToNumber:self.address.port];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
                                  decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    NSURL *url = action.request.URL;
    if ([self isWorkspaceURL:url]) {
        if (action.shouldPerformDownload) {
            decision(WKNavigationActionPolicyDownload);
        } else if (!action.targetFrame) {
            [webView loadRequest:action.request];
            decision(WKNavigationActionPolicyCancel);
        } else {
            decision(WKNavigationActionPolicyAllow);
        }
        return;
    }
    if (action.navigationType == WKNavigationTypeLinkActivated &&
        ([url.scheme isEqualToString:@"https"] || [url.scheme isEqualToString:@"http"])) {
        [NSWorkspace.sharedWorkspace openURL:url];
    }
    decision(WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)navigation
                                  decisionHandler:(void (^)(WKNavigationResponsePolicy))decision {
    NSURLResponse *response = navigation.response;
    if (![self isWorkspaceURL:response.URL]) {
        decision(WKNavigationResponsePolicyCancel);
        return;
    }
    NSString *disposition = [response isKindOfClass:NSHTTPURLResponse.class]
        ? [(NSHTTPURLResponse *)response valueForHTTPHeaderField:@"Content-Disposition"] : nil;
    BOOL download = [disposition.lowercaseString hasPrefix:@"attachment"] || !navigation.canShowMIMEType;
    decision(download ? WKNavigationResponsePolicyDownload : WKNavigationResponsePolicyAllow);
}

- (void)webView:(WKWebView *)webView navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}

- (void)webView:(WKWebView *)webView navigationResponse:(WKNavigationResponse *)response didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
                                  initiatedByFrame:(WKFrameInfo *)frame
                                  completionHandler:(void (^)(NSArray<NSURL *> *))complete {
    if (![self isWorkspaceURL:frame.request.URL]) {
        complete(nil);
        return;
    }
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = parameters.allowsDirectories;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    [panel beginSheetModalForWindow:webView.window ?: self.window completionHandler:^(NSModalResponse reply) {
        complete(reply == NSModalResponseOK ? panel.URLs : nil);
    }];
}

- (void)chooseDownloadDestination:(NSString *)filename inWindow:(NSWindow *)window completion:(void (^)(NSURL *))complete {
    NSSavePanel *panel = NSSavePanel.savePanel;
    panel.nameFieldStringValue = filename.lastPathComponent;
    [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse reply) {
        complete(reply == NSModalResponseOK ? panel.URL : nil);
    }];
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
                               suggestedFilename:(NSString *)filename completionHandler:(void (^)(NSURL *))complete {
    [self chooseDownloadDestination:filename inWindow:download.webView.window ?: self.window completion:^(NSURL *destination) {
        if (!destination) {
            complete(nil);
            return;
        }
        NSURL *temporary = [destination.URLByDeletingLastPathComponent URLByAppendingPathComponent:
                            [@".parallel-" stringByAppendingString:NSUUID.UUID.UUIDString]];
        BOOL replace = [NSFileManager.defaultManager fileExistsAtPath:destination.path];
        [self.downloads setObject:@{@"temporary": temporary, @"destination": destination, @"replace": @(replace)}
                           forKey:download];
        complete(temporary);
    }];
}

- (void)downloadDidFinish:(WKDownload *)download {
    NSDictionary *paths = [self.downloads objectForKey:download];
    [self.downloads removeObjectForKey:download];
    if (!paths) return;
    NSURL *temporary = paths[@"temporary"];
    NSURL *destination = paths[@"destination"];
    NSFileManager *files = NSFileManager.defaultManager;
    NSError *error = nil;
    BOOL saved = [paths[@"replace"] boolValue]
        ? [files replaceItemAtURL:destination withItemAtURL:temporary backupItemName:nil options:0 resultingItemURL:nil error:&error]
        : [files moveItemAtURL:temporary toURL:destination error:&error];
    if (!saved) {
        [files removeItemAtURL:temporary error:nil];
        [self showDownloadError:error];
    }
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
    NSURL *temporary = [self.downloads objectForKey:download][@"temporary"];
    if (temporary) [NSFileManager.defaultManager removeItemAtURL:temporary error:nil];
    [self.downloads removeObjectForKey:download];
    if (error.code != NSURLErrorCancelled) [self showDownloadError:error];
}

- (void)showDownloadError:(NSError *)error {
    if (self.quitting) return;
    if (!self.window.isVisible || self.window.isMiniaturized) {
        [self showWorkspaceWindow];
    }
    NSDictionary<NSString *, NSString *> *strings = [self currentMenuStrings];
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = strings[@"downloadErrorTitle"];
    alert.informativeText = error.localizedDescription ?: strings[@"downloadErrorDetail"];
    [alert beginSheetModalForWindow:self.window completionHandler:nil];
}

- (void)applicationWillTerminate:(NSNotification *)note {
    [self.webView.configuration.userContentController removeScriptMessageHandlerForName:@"parallelSettings"];
    [self.webView.configuration.userContentController removeScriptMessageHandlerForName:@"weaveLocale"];
    for (NSDictionary *paths in self.downloads.objectEnumerator) {
        [NSFileManager.defaultManager removeItemAtURL:paths[@"temporary"] error:nil];
    }
}

- (void)serverExited:(NSNumber *)status {
    if (self.quitting) {
        [NSApp replyToApplicationShouldTerminate:YES];
    } else if (status.intValue != 0) {
        NSString *log = [[NSString alloc] initWithData:self.output encoding:NSUTF8StringEncoding];
        [self reportError:[log stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]];
    } else {
        [NSApp terminate:nil];
    }
}

- (void)reportError:(NSString *)reason {
    self.exitStatus = 1;
    NSDictionary<NSString *, NSString *> *strings = [self currentMenuStrings];
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = strings[@"startupErrorTitle"];
    alert.informativeText = reason.length ? reason : strings[@"startupErrorDetail"];
    [alert runModal];
    [NSApp terminate:nil];
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (!self.server.isRunning) return NSTerminateNow;
    if (self.quitting) return NSTerminateLater;
    self.quitting = YES;
    if (![self isWorkspaceURL:self.webView.URL]) {
        [self.server terminate];
        return NSTerminateLater;
    }
    // Give the workspace a chance to persist an in-flight pan before stopping the service.
    NSTimer *timeout = [NSTimer timerWithTimeInterval:0.3 repeats:NO block:^(NSTimer *timer) {
        if (self.server.isRunning) [self.server terminate];
    }];
    [NSRunLoop.mainRunLoop addTimer:timeout forMode:NSRunLoopCommonModes];
    [NSRunLoop.mainRunLoop addTimer:timeout forMode:NSModalPanelRunLoopMode];
    [self.webView evaluateJavaScript:@"window.dispatchEvent(new Event('parallel:checkpoint'))"
                  completionHandler:^(id result, NSError *error) {
        if (!timeout.isValid) return;
        [timeout invalidate];
        if (self.server.isRunning) [self.server terminate];
    }];
    return NSTerminateLater;
}

@end

#ifndef PARALLEL_DESKTOP_TEST
int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        app.activationPolicy = NSApplicationActivationPolicyRegular;
        ParallelLauncher *launcher = [[ParallelLauncher alloc] init];
        app.delegate = launcher;
        [app run];
        return launcher.exitStatus;
    }
}
#endif
