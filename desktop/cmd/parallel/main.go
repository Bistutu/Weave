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
	"parallel-desktop/internal/session"
)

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
	var debugPort int
	if desktopQA {
		flag.IntVar(&debugPort, "debug-port", 0, "inspection port for a disposable test workspace")
	}
	flag.Parse()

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
	var diagnostics bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
	active, err := session.Start(ctx, filepath.Join(filepath.Dir(executable), serviceName), args, &diagnostics)
	cancel()
	if err != nil {
		startupError := err.Error()
		if detail := strings.TrimSpace(diagnostics.String()); detail != "" {
			startupError += "\n" + detail
		}
		app := application.New(config)
		app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title: "Weave", Width: 560, Height: 260, BackgroundColour: application.NewRGB(255, 255, 255),
			HTML: "<meta charset=utf-8><main style='font:14px system-ui;margin:24px'><h2>Weave 暂时无法启动</h2><pre style='white-space:pre-wrap'>" +
				html.EscapeString(startupError) + "</pre></main>",
		})
		return app.Run()
	}
	defer active.Close()
	config.OnShutdown = active.Close
	app := application.New(config)
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name: "workspace", Title: "Weave", Width: 1280, Height: 800, MinWidth: 380, MinHeight: 440,
		URL: active.Page(url.Values{"desktop": {"1"}}), BackgroundColour: application.NewRGB(255, 255, 255),
		DefaultContextMenuDisabled: true, AllowSimpleEventEmit: true,
	})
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
		app.Window.NewWithOptions(application.WebviewWindowOptions{
			Name: "settings", Title: "设置", Width: 704, Height: 484, MinWidth: 410, MinHeight: 330,
			URL: active.Page(url.Values{"window": {"settings"}}), BackgroundColour: application.NewRGB(255, 255, 255),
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
