#define PARALLEL_DESKTOP_TEST 1
#import "macos-launcher.m"
#import <Carbon/Carbon.h>

static const struct {
    const char *name;
    unsigned short code;
    unichar character;
    NSEventModifierFlags modifiers;
} CanvasKeys[] = {
    {"return", kVK_Return, '\r', 0},
    {"command-return", kVK_Return, '\r', NSEventModifierFlagCommand},
    {"shift-return", kVK_Return, '\r', NSEventModifierFlagShift},
    {"tab", kVK_Tab, NSTabCharacter, 0},
    {"shift-tab", kVK_Tab, NSBackTabCharacter, NSEventModifierFlagShift},
    {"space", kVK_Space, ' ', 0},
    {"shift-space", kVK_Space, ' ', NSEventModifierFlagShift},
    {"up", kVK_UpArrow, NSUpArrowFunctionKey, 0},
    {"down", kVK_DownArrow, NSDownArrowFunctionKey, 0},
    {"left", kVK_LeftArrow, NSLeftArrowFunctionKey, 0},
    {"right", kVK_RightArrow, NSRightArrowFunctionKey, 0},
    {"option-up", kVK_UpArrow, NSUpArrowFunctionKey, NSEventModifierFlagOption},
    {"option-left", kVK_LeftArrow, NSLeftArrowFunctionKey, NSEventModifierFlagOption},
    {"option-right", kVK_RightArrow, NSRightArrowFunctionKey, NSEventModifierFlagOption},
    {"shift-f10", kVK_F10, NSF10FunctionKey, NSEventModifierFlagShift},
    {"f2", kVK_F2, NSF2FunctionKey, 0},
    {"question", kVK_ANSI_Slash, '?', NSEventModifierFlagShift},
    {"escape", kVK_Escape, 0x1b, 0},
    {"delete", kVK_Delete, NSDeleteCharacter, 0},
    {"d", kVK_ANSI_D, 'd', 0},
    {"f", kVK_ANSI_F, 'f', 0},
    {"l", kVK_ANSI_L, 'l', 0},
    {"m", kVK_ANSI_M, 'm', 0},
    {"x", kVK_ANSI_X, 'x', 0},
};

@interface PasteMenuProbe : NSMenuItem
@property(nonatomic, copy) void (^validated)(BOOL);
@end

@implementation PasteMenuProbe
- (void)setEnabled:(BOOL)enabled {
    [super setEnabled:enabled];
    void (^validated)(BOOL) = self.validated;
    self.validated = nil;
    if (validated) validated(enabled);
}
@end

@interface DesktopVerifier : ParallelLauncher <WKScriptMessageHandlerWithReply>
@property(nonatomic, strong) NSURL *evidence;
@property(nonatomic, strong) NSMutableDictionary *results;
@property(nonatomic, strong) NSUUID *profile;
@property(nonatomic) NSInteger phase;
@property(nonatomic) BOOL evaluationStarted;
@property(nonatomic) BOOL experienceOnly;
@property(nonatomic, copy) NSString *hiddenStage;
@property(nonatomic) NSUInteger settingsRequests;
@end

@interface VerificationApplication : NSApplication
@end

@implementation VerificationApplication
- (NSWindow *)keyWindow {
    NSWindow *window = super.keyWindow;
    if (window || self.active) return window;
    // Background verification sends menu events directly, without activating the app.
    DesktopVerifier *verifier = (DesktopVerifier *)self.delegate;
    return verifier.settingsWindow.isVisible ? verifier.settingsWindow : verifier.window;
}
@end

@implementation DesktopVerifier

- (void)showWorkspaceWindow {
    if (!self.hiddenStage) [super showWorkspaceWindow];
}

- (void)showSettingsWindow {
    if ([self.hiddenStage isEqualToString:@"keyboard"]) self.settingsRequests++;
    else [super showSettingsWindow];
}

- (WKWebViewConfiguration *)workspaceConfiguration {
    WKWebViewConfiguration *configuration = [super workspaceConfiguration];
    configuration.websiteDataStore = self.profile ? [WKWebsiteDataStore dataStoreForIdentifier:self.profile] :
        WKWebsiteDataStore.nonPersistentDataStore;
    [configuration.userContentController addScriptMessageHandlerWithReply:self
        contentWorld:WKContentWorld.pageWorld name:@"parallelVerification"];
    if ([@[@"canvas", @"example"] containsObject:self.hiddenStage ?: @""]) {
        // A hidden WebKit page suspends requestAnimationFrame. Drive the test canvas
        // through the same queued callbacks with a timer while the app stays inactive.
        WKUserScript *frames = [[WKUserScript alloc] initWithSource:
            @"window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);"
             "window.cancelAnimationFrame = handle => clearTimeout(handle);"
            injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];
        [configuration.userContentController addUserScript:frames];
    }
    return configuration;
}

- (void)chooseDownloadDestination:(NSString *)filename inWindow:(NSWindow *)window completion:(void (^)(NSURL *))complete {
    if ([filename.pathExtension.lowercaseString isEqualToString:@"json"]) {
        complete([self.evidence URLByAppendingPathComponent:@"native-export.json"]);
    } else if ([filename isEqualToString:@"desktop-image.png"]) {
        complete([self.evidence URLByAppendingPathComponent:@"native-image.png"]);
    } else if ([filename isEqualToString:@"desktop-detail-image.png"]) {
        complete([self.evidence URLByAppendingPathComponent:@"native-detail-image.png"]);
    } else if ([filename.pathExtension.lowercaseString isEqualToString:@"parallel"] && window == self.settingsWindow) {
        complete([self.evidence URLByAppendingPathComponent:@"native-workspace.parallel"]);
    } else {
        complete(nil);
    }
}

- (BOOL)sendCanvasKey:(NSString *)name {
    for (NSUInteger i = 0; i < sizeof(CanvasKeys) / sizeof(CanvasKeys[0]); i++) {
        if (![name isEqualToString:@(CanvasKeys[i].name)]) continue;
        NSString *characters = [NSString stringWithCharacters:&CanvasKeys[i].character length:1];
        NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:CanvasKeys[i].modifiers
            timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:self.window.windowNumber context:nil
            characters:characters charactersIgnoringModifiers:characters isARepeat:NO keyCode:CanvasKeys[i].code];
        [self.window sendEvent:event];
        return YES;
    }
    return NO;
}

- (BOOL)sendCanvasPointer:(NSDictionary *)sample {
    if (![self.hiddenStage isEqualToString:@"canvas"] || self.window.isVisible || NSApp.isActive) return NO;
    NSNumber *x = sample[@"x"], *y = sample[@"y"];
    if (![x isKindOfClass:NSNumber.class] || ![y isKindOfClass:NSNumber.class]) return NO;
    NSDictionary *types = @{@"down": @(NSEventTypeLeftMouseDown), @"move": @(NSEventTypeLeftMouseDragged),
                            @"up": @(NSEventTypeLeftMouseUp)};
    NSNumber *type = types[sample[@"phase"] ?: @""];
    if (!type) return NO;
    NSRect bounds = self.webView.bounds;
    NSPoint local = NSMakePoint(NSMinX(bounds) + x.doubleValue,
        self.webView.isFlipped ? NSMinY(bounds) + y.doubleValue : NSMaxY(bounds) - y.doubleValue);
    if (!NSPointInRect(local, bounds)) return NO;
    NSPoint location = [self.webView convertPoint:local toView:nil];
    NSEvent *event = [NSEvent mouseEventWithType:type.unsignedIntegerValue location:location modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:self.window.windowNumber context:nil
        eventNumber:0 clickCount:1 pressure:[sample[@"phase"] isEqual:@"up"] ? 0 : 1];
    if (!event) return NO;
    // Send the event to WebKit without asking AppKit to activate the hidden window.
    if (event.type == NSEventTypeLeftMouseDown) [self.webView mouseDown:event];
    else if (event.type == NSEventTypeLeftMouseDragged) [self.webView mouseDragged:event];
    else [self.webView mouseUp:event];
    return YES;
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                                  replyHandler:(void (^)(id, NSString *))reply {
    NSDictionary *request = [message.body isKindOfClass:NSDictionary.class] ? message.body : @{};
    NSString *action = request[@"action"];
    NSString *value = request[@"value"];
    if ([action isEqualToString:@"shortcut"]) {
        NSSet *keys = [NSSet setWithArray:@[@",", @"f", @"n", @"0", @"1", @"+", @"-", @"z", @"shift-z"]];
        if (![keys containsObject:value]) { reply(nil, @"Unexpected shortcut"); return; }
        if (NSApp.keyWindow != self.window) { reply(nil, @"Workspace must be the key window for this shortcut"); return; }
        BOOL shifted = [value isEqualToString:@"shift-z"];
        NSEvent *event;
        if (shifted || [value isEqualToString:@"z"]) {
            CGEventRef key = CGEventCreateKeyboardEvent(NULL, kVK_ANSI_Z, true);
            if (!key) { reply(nil, @"Could not create history shortcut event"); return; }
            CGEventSetFlags(key, kCGEventFlagMaskCommand | (shifted ? kCGEventFlagMaskShift : 0));
            event = [NSEvent eventWithCGEvent:key];
            CFRelease(key);
        } else {
            event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand
                timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:self.window.windowNumber context:nil
                characters:value charactersIgnoringModifiers:value isARepeat:NO keyCode:0];
        }
        if (event && [NSApp.mainMenu performKeyEquivalent:event]) reply(@YES, nil);
        else reply(nil, [@"Application menu did not handle Command + " stringByAppendingString:value]);
    } else if ([action isEqualToString:@"validatePaste"] && [self.hiddenStage isEqualToString:@"paste"]) {
        if (self.window.isVisible || NSApp.isActive) {
            reply(nil, @"Paste validation must use an inactive, hidden test window");
            return;
        }
        NSMenuItem *paste = nil;
        for (NSMenuItem *menuItem in NSApp.mainMenu.itemArray) {
            if (![menuItem.submenu.title isEqualToString:@"编辑"] && ![menuItem.submenu.title isEqualToString:@"Edit"]) continue;
            NSInteger index = [menuItem.submenu indexOfItemWithTarget:nil andAction:@selector(paste:)];
            if (index >= 0) paste = [menuItem.submenu itemAtIndex:index];
            break;
        }
        if (!paste) { reply(nil, @"The Edit menu has no Paste action"); return; }
        id target = [NSApp targetForAction:paste.action to:paste.target from:paste];
        if (target != self.webView || ![target respondsToSelector:@selector(validateUserInterfaceItem:)]) {
            reply(nil, @"The native Paste menu does not target the workspace web view");
            return;
        }
        if (![paste.keyEquivalent isEqualToString:@"v"] || paste.keyEquivalentModifierMask != NSEventModifierFlagCommand) {
            reply(nil, @"The native Paste menu no longer uses Command-V");
            return;
        }
        PasteMenuProbe *probe = [[PasteMenuProbe alloc] initWithTitle:paste.title action:paste.action keyEquivalent:paste.keyEquivalent];
        probe.validated = ^(BOOL enabled) { reply(@(enabled), nil); };
        // WebKit updates the menu item after its web process checks the editing command.
        [(id<NSUserInterfaceValidations>)target validateUserInterfaceItem:probe];
    } else if ([action isEqualToString:@"canvasKey"]) {
        if (NSApp.keyWindow != self.window) { reply(nil, @"Workspace must be the key window for this canvas key"); return; }
        if ([self sendCanvasKey:value]) reply(@YES, nil);
        else reply(nil, @"Unexpected canvas key");
    } else if ([action isEqualToString:@"canvasPointer"]) {
        NSDictionary *sample = [request[@"value"] isKindOfClass:NSDictionary.class] ? request[@"value"] : @{};
        if ([self sendCanvasPointer:sample]) reply(@YES, nil);
        else reply(nil, @"Unexpected pointer event for the hidden canvas");
    } else if ([action isEqualToString:@"canvasCheckpoint"]) {
        NSArray *checkpoints = @[@"default width and wrapping", @"drag preview", @"width and connector alignment",
                                 @"fold and focus", @"readable fit", @"width reset"];
        if (![self.hiddenStage isEqualToString:@"canvas"] || self.window.isVisible || NSApp.isActive ||
            ![checkpoints containsObject:value ?: @""]) {
            reply(nil, @"Unexpected checkpoint for the hidden canvas");
            return;
        }
        NSLog(@"Verified hidden canvas: %@", value);
        reply(@YES, nil);
    } else if ([action isEqualToString:@"canvasMagnify"]) {
        NSDictionary *sample = [request[@"value"] isKindOfClass:NSDictionary.class] ? request[@"value"] : @{};
        NSArray *amounts = sample[@"amounts"];
        BOOL installed = NO;
        for (NSGestureRecognizer *recognizer in self.webView.gestureRecognizers) {
            if ([recognizer isKindOfClass:NSMagnificationGestureRecognizer.class] && recognizer.action == @selector(canvasMagnified:)) {
                installed = YES;
                break;
            }
        }
        if (!installed || ![amounts isKindOfClass:NSArray.class] || amounts.count > 12 ||
            ![sample[@"x"] isKindOfClass:NSNumber.class] || ![sample[@"y"] isKindOfClass:NSNumber.class]) {
            reply(nil, @"Unexpected canvas magnification");
            return;
        }
        NSRect bounds = self.webView.bounds;
        NSPoint point = NSMakePoint(NSMinX(bounds) + [sample[@"x"] doubleValue],
            self.webView.isFlipped ? NSMinY(bounds) + [sample[@"y"] doubleValue] : NSMaxY(bounds) - [sample[@"y"] doubleValue]);
        for (NSNumber *amount in amounts) {
            if (![amount isKindOfClass:NSNumber.class]) { reply(nil, @"Unexpected magnification amount"); return; }
            [self magnifyCanvasBy:amount.doubleValue atPoint:point];
        }
        reply(@(self.webView.magnification), nil);
    } else if ([action isEqualToString:@"settingsRequests"] && [self.hiddenStage isEqualToString:@"keyboard"]) {
        reply(@(self.settingsRequests), nil);
    } else if ([action isEqualToString:@"settingsScript"]) {
        if (!self.settingsWindow.isVisible || ![self isWorkspaceURL:self.settingsView.URL]) { reply(@NO, nil); return; }
        [self.settingsView callAsyncJavaScript:value arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld
                             completionHandler:^(id result, NSError *error) {
            reply(result ?: NSNull.null, error ? (error.userInfo[@"WKJavaScriptExceptionMessage"] ?: error.localizedDescription) : nil);
        }];
    } else if ([action isEqualToString:@"closeSettings"]) {
        if (!self.settingsWindow.isVisible) { reply(nil, @"Settings window is not open"); return; }
        [self.settingsWindow performClose:nil];
        [self.window makeKeyAndOrderFront:nil];
        reply(@(!self.settingsWindow.isVisible), nil);
    } else if ([action isEqualToString:@"snapshot"]) {
        if (![@[@"native-settings", @"native-completion-before", @"native-completion-after", @"native-shortcuts",
                 @"native-hierarchy", @"native-pinned-sidebar", @"native-minimap", @"native-motion-preview", @"native-fit-selection",
                 @"native-side-by-side", @"native-backup-settings", @"native-fold-preview",
                 @"native-workspace-restart", @"native-deleted-topic", @"native-restored-topic", @"native-branch-delete-focus",
                 @"native-branch-task-form", @"native-branch-task-saved", @"native-recovered-draft", @"native-creation-retry",
                 @"native-restored-inline", @"native-project-conflict",
                 @"native-canvas-magnification", @"native-terminal-review", @"native-workspace-options",
                 @"native-task-detail", @"native-related-detail", @"native-branch-search",
                 @"native-filtered-completion", @"native-edge-drag"] containsObject:value]) {
            reply(nil, @"Unexpected screenshot name");
            return;
        }
        BOOL settingsSnapshot = [@[@"native-settings", @"native-motion-preview", @"native-backup-settings"] containsObject:value];
        WKWebView *snapshotView = settingsSnapshot ? self.settingsView : self.webView;
        [snapshotView takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
            CGImageRef pixels = [image CGImageForProposedRect:NULL context:nil hints:nil];
            NSBitmapImageRep *bitmap = pixels ? [[NSBitmapImageRep alloc] initWithCGImage:pixels] : nil;
            NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            NSURL *path = [self.evidence URLByAppendingPathComponent:[value stringByAppendingPathExtension:@"png"]];
            if (png && [png writeToURL:path options:NSDataWritingAtomic error:&error]) reply(@YES, nil);
            else reply(nil, error.localizedDescription ?: @"WKWebView snapshot contained no image");
        }];
    } else if ([action isEqualToString:@"backupSaved"]) {
        NSURL *file = [self.evidence URLByAppendingPathComponent:@"native-workspace.parallel"];
        reply(@([NSFileManager.defaultManager fileExistsAtPath:file.path]), nil);
    } else if ([action isEqualToString:@"exported"]) {
        if (![@[@"native-export.json", @"native-image.png", @"native-detail-image.png"] containsObject:value]) {
            reply(nil, @"Unexpected download name");
            return;
        }
        NSURL *path = [self.evidence URLByAppendingPathComponent:value];
        NSData *data = [NSData dataWithContentsOfURL:path];
        reply(data ? [data base64EncodedStringWithOptions:0] : NSNull.null, nil);
    } else {
        reply(nil, @"Unexpected verification request");
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    if (webView != self.webView || self.evaluationStarted || self.quitting || ![self isWorkspaceURL:webView.URL]) return;
    self.evaluationStarted = YES;
    if (self.hiddenStage && (self.window.isVisible || NSApp.isActive)) {
        [self reportError:@"This verification must use an inactive, hidden test window"];
        return;
    }
    if ([self.hiddenStage isEqualToString:@"canvas"]) NSLog(@"Loaded hidden canvas verification window");
    NSURL *scriptFile = [NSBundle.mainBundle URLForResource:@"desktop-verification" withExtension:@"js"];
    NSError *error = nil;
    NSString *script = [NSString stringWithContentsOfURL:scriptFile encoding:NSUTF8StringEncoding error:&error];
    if (!script) { [self reportError:error.localizedDescription]; return; }
    NSMutableDictionary *arguments = [@{@"phase": @(self.phase), @"hiddenStage": self.hiddenStage ?: @""} mutableCopy];
    if (self.phase == 2) {
        NSData *data = [NSData dataWithContentsOfURL:[self.evidence URLByAppendingPathComponent:@"native-restart-before.json"]];
        if (!data) data = [NSData dataWithContentsOfURL:[self.evidence URLByAppendingPathComponent:@"native-results.json"]];
        NSDictionary *record = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        if (!record[@"restartExpected"]) { [self reportError:@"The first process saved no viewport evidence"]; return; }
        arguments[@"expectedRestart"] = record[@"restartExpected"];
    }
    [webView callAsyncJavaScript:script arguments:arguments inFrame:nil
        inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *failure) {
            if (self.hiddenStage && (self.window.isVisible || NSApp.isActive)) {
                [self reportError:@"The hidden test window became visible or active"];
                return;
            }
            if (failure || ![result isKindOfClass:NSDictionary.class]) {
                NSString *details = failure.userInfo[@"WKJavaScriptExceptionMessage"] ?: failure.localizedDescription;
                [self reportError:details ?: @"Verification returned no result"];
                return;
            }
            [self.results addEntriesFromDictionary:result];
            NSError *writeFailure = nil;
            NSData *data = [NSJSONSerialization dataWithJSONObject:self.results options:NSJSONWritingPrettyPrinted error:&writeFailure];
            NSString *checkpoint = self.hiddenStage ? [NSString stringWithFormat:@"native-%@.json", self.hiddenStage] :
                @[@"native-experience.json", @"native-results.json", @"native-workspace-restart.json",
                  @"native-restart-before.json"][self.phase];
            NSURL *out = [self.evidence URLByAppendingPathComponent:checkpoint];
            if (![data writeToURL:out options:NSDataWritingAtomic error:&writeFailure]) {
                [self reportError:writeFailure.localizedDescription];
                return;
            }
            if (self.phase == 0 && !self.experienceOnly && !self.hiddenStage) {
                self.phase = 1;
                self.evaluationStarted = NO;
                NSURL *next = [NSURL URLWithString:@"/?desktop=1" relativeToURL:self.address].absoluteURL;
                [webView loadRequest:[NSURLRequest requestWithURL:next]];
                return;
            }
            [NSApp terminate:nil];
        }];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    // A navigation handed over to WKDownload is cancelled by policy.
    BOOL handedToDownload = [error.domain isEqualToString:@"WebKitErrorDomain"] && error.code == 102;
    if (!handedToDownload && error.code != NSURLErrorCancelled) [self reportError:error.localizedDescription];
}

- (void)showDownloadError:(NSError *)error { [self reportError:error.localizedDescription]; }

- (void)reportError:(NSString *)reason {
    fprintf(stderr, "%s\n", (reason ?: @"Desktop verification failed").UTF8String);
    self.exitStatus = 1;
    [reason writeToURL:[self.evidence URLByAppendingPathComponent:@"native-failure.txt"] atomically:YES
               encoding:NSUTF8StringEncoding error:nil];
    [NSApp terminate:nil];
}
@end

int main(void) {
    @autoreleasepool {
        NSDictionary *environment = NSProcessInfo.processInfo.environment;
        NSString *evidence = environment[@"PARALLEL_NATIVE_EVIDENCE"];
        if (!evidence) return 2;
        NSString *identifier = environment[@"PARALLEL_NATIVE_PROFILE"];
        NSUUID *profile = identifier ? [[NSUUID alloc] initWithUUIDString:identifier] : nil;
        NSString *stage = environment[@"PARALLEL_NATIVE_STAGE"];
        NSApplication *app = VerificationApplication.sharedApplication;
        if ([stage isEqualToString:@"cleanup"]) {
            if (!profile) return 2;
            app.activationPolicy = NSApplicationActivationPolicyProhibited;
            WKWebViewConfiguration *configuration = [[WKWebViewConfiguration alloc] init];
            configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
            if (![[WKWebView alloc] initWithFrame:NSZeroRect configuration:configuration]) return 2;
            dispatch_async(dispatch_get_main_queue(), ^{
                [WKWebsiteDataStore removeDataStoreForIdentifier:profile completionHandler:^(NSError *error) {
                    if (error) fprintf(stderr, "%s\n", error.localizedDescription.UTF8String);
                    exit(error ? 1 : 0);
                }];
            });
            [app run];
            return 2;
        }
        BOOL hidden = [@[@"paste", @"keyboard", @"canvas", @"example"] containsObject:stage ?: @""];
        app.activationPolicy = hidden ? NSApplicationActivationPolicyProhibited : NSApplicationActivationPolicyRegular;
        DesktopVerifier *test = [[DesktopVerifier alloc] init];
        test.profile = profile;
        test.hiddenStage = hidden ? stage : nil;
        test.experienceOnly = [stage isEqualToString:@"experience"];
        if ([stage isEqualToString:@"restart"]) test.phase = 2;
        if ([stage isEqualToString:@"prepare-restart"]) test.phase = 3;
        test.evidence = [NSURL fileURLWithPath:evidence isDirectory:YES];
        test.results = [NSMutableDictionary dictionary];
        app.delegate = test;
        [app run];
        return test.exitStatus;
    }
}
