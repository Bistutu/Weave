//go:build linux || windows

package main

import (
	"bytes"
	"context"
	_ "embed"
	"flag"
	"fmt"
	"html"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"parallel-desktop/internal/deeplink"
	"parallel-desktop/internal/session"
	"parallel-desktop/internal/theme"
)

func windowBackground(profile string) (application.RGBA, bool) {
	color, dark := theme.Resolve(profile, theme.SystemDark)
	return application.NewRGB(color.R, color.G, color.B), dark
}

//go:embed brand.png
var brand []byte

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	database := flag.String("db", "", "workspace database")
	demo := flag.Bool("demo", false, "open the example workspace")
	port := flag.Int("port", 47633, "loopback port; use 0 for isolated runs")
	profile := flag.String("profile", "", "separate desktop preferences directory")
	openURL := flag.String("url", "", "optional weave:// deep link URL")
	var debugPort int
	if desktopQA {
		flag.IntVar(&debugPort, "debug-port", 0, "inspection port for a disposable test workspace")
	}
	flag.Parse()

	initialDeepLink, hasDeepLink := deeplink.Parse(*openURL)
	if !hasDeepLink {
		initialDeepLink, hasDeepLink = deeplink.ExtractArg(flag.Args())
	}

	executable, err := os.Executable()
	if err != nil {
		return err
	}
	serviceName := "parallel-core"
	if runtime.GOOS == "windows" {
		serviceName += ".exe"
	}
	workspacePort := *port
	if *demo && workspacePort == 47633 {
		workspacePort = 47634
	}
	args := []string{"-managed", "-open=false", "-port", strconv.Itoa(workspacePort)}
	if *demo {
		args = append(args, "-demo")
	}
	if *database != "" {
		args = append(args, "-db", *database)
	}
	if *profile == "" {
		config, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		*profile = filepath.Join(config, "Parallel", "WebView")
	}
	config := application.Options{
		Name: "Weave", Description: "用导图整理任务和计划", Icon: brand,
		Windows: application.WindowsOptions{WebviewUserDataPath: *profile},
		Linux:   application.LinuxOptions{ProgramName: "parallel", ApplicationID: "local.parallel.desktop"},
	}
	if desktopQA && debugPort > 0 && debugPort <= 65535 && *demo && *database != "" && workspacePort != 47633 {
		config.Windows.AdditionalBrowserArgs = []string{
			"--remote-debugging-port=" + strconv.Itoa(debugPort), "--remote-debugging-address=127.0.0.1",
		}
	}
	type bgResult struct {
		color application.RGBA
		dark  bool
	}
	bgCh := make(chan bgResult, 1)
	go func() {
		c, d := windowBackground(*profile)
		bgCh <- bgResult{color: c, dark: d}
	}()
	var diagnostics bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
	active, err := session.Start(ctx, filepath.Join(filepath.Dir(executable), serviceName), args, &diagnostics)
	cancel()
	resolvedBG := <-bgCh
	bg, dark := resolvedBG.color, resolvedBG.dark
	if err != nil {
		startupError := err.Error()
		if detail := strings.TrimSpace(diagnostics.String()); detail != "" {
			startupError += "\n" + detail
		}
		errorStyle := "font:14px system-ui;margin:24px;background:#ffffff;color:#111419"
		if dark {
			errorStyle = "font:14px system-ui;margin:24px;background:#111419;color:#eef1f6"
		}
		app := application.New(config)
		app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title: "Weave", Width: 560, Height: 260, BackgroundColour: bg,
			HTML: "<meta charset=utf-8><body style='" + errorStyle + "'><main><h2>Weave 暂时无法启动</h2><pre style='white-space:pre-wrap'>" +
				html.EscapeString(startupError) + "</pre></main></body>",
		})
		return app.Run()
	}
	defer active.Close()
	config.OnShutdown = active.Close
	app := application.New(config)
	workspaceQuery := url.Values{"desktop": {"1"}}
	if hasDeepLink {
		deeplink.ApplyToQuery(workspaceQuery, initialDeepLink)
	}
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name: "workspace", Title: "Weave", Width: 1280, Height: 800, MinWidth: 380, MinHeight: 440,
		URL: active.Page(workspaceQuery), BackgroundColour: bg,
		DefaultContextMenuDisabled: true, AllowSimpleEventEmit: true,
	})
	for eventName, pref := range map[string]theme.Preference{
		"parallel-theme-dark":   theme.PreferenceDark,
		"parallel-theme-light":  theme.PreferenceLight,
		"parallel-theme-system": theme.PreferenceSystem,
	} {
		eventName, pref := eventName, pref
		app.Event.On(eventName, func(event *application.CustomEvent) {
			if event.Sender == "workspace" || event.Sender == "settings" {
				_ = theme.SavePreference(*profile, pref)
			}
		})
	}
	var settingsLock sync.Mutex
	app.Event.On("parallel-settings", func(event *application.CustomEvent) {
		if event.Sender != "workspace" {
			return
		}
		settingsLock.Lock()
		defer settingsLock.Unlock()
		if settings, ok := app.Window.GetByName("settings"); ok {
			settings.Show()
			settings.Focus()
			return
		}
		settingsBG, _ := windowBackground(*profile)
		app.Window.NewWithOptions(application.WebviewWindowOptions{
			Name: "settings", Title: "设置", Width: 820, Height: 580, MinWidth: 520, MinHeight: 380,
			URL: active.Page(url.Values{"window": {"settings"}}), BackgroundColour: settingsBG,
			DefaultContextMenuDisabled: true,
		})
	})
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
		go func() {
			select {
			case <-active.Done():
				app.Quit()
			case <-app.Context().Done():
			}
		}()
	})
	return app.Run()
}
