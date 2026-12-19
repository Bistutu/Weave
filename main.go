package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"parallel/internal/agent"
	"parallel/internal/httpapi"
	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

// Include generated split chunks whose names start with an underscore.
//
//go:embed all:web/dist
var frontend embed.FS

//go:embed package.json
var releaseMetadata []byte

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, flag.CommandLine, os.Args[1:], os.Stdin, os.Stdout); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, flags *flag.FlagSet, args []string, stdin io.Reader, stdout io.Writer) error {
	if len(args) > 0 && args[0] == "agent" {
		version, err := appVersion()
		if err != nil {
			return err
		}
		return agent.Run(ctx, version, args[1:])
	}
	if len(args) > 0 && args[0] == "mcp" {
		version, err := appVersion()
		if err != nil {
			return err
		}
		return agent.RunMCP(ctx, version, args[1:], stdout)
	}
	filename := flags.String("db", "", "SQLite file (defaults to the user's Weave data directory)")
	port := flags.Int("port", 47631, "loopback port; use 0 to pick a free port")
	demo := flags.Bool("demo", false, "open an example workspace")
	empty := flags.Bool("empty", false, "skip the example when initializing a workspace")
	preview := flags.Bool("preview", false, "open the isolated Weave Preview workspace")
	version := flags.Bool("version", false, "print application version")
	open := flags.Bool("open", false, "open the app in the default browser")
	managed := flags.Bool("managed", false, "shut down when the desktop host closes stdin")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *version {
		release, err := appVersion()
		if err != nil {
			return err
		}
		fmt.Fprintln(stdout, "Weave "+release)
		return nil
	}
	if *port < 0 || *port > 65535 {
		return errors.New("port must be between 0 and 65535")
	}
	if *demo && *preview {
		return errors.New("-demo and -preview use separate workspaces")
	}
	uiSession, err := httpapi.NewUISession(os.Getenv(httpapi.UISessionEnv))
	if err != nil {
		return err
	}

	profile := profileFor(*demo, *preview)
	if *filename == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		*filename = filepath.Join(dir, profile.directory, profile.database)
	}

	ctx, stop := context.WithCancel(ctx)
	defer stop()
	if *managed {
		go func() {
			_, _ = io.Copy(io.Discard, stdin)
			stop()
		}()
	}
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(*port)))
	if err != nil {
		return err
	}
	defer listener.Close()
	openWorkspace := workspace.OpenWithExample
	if *demo || *empty {
		openWorkspace = workspace.Open
	}
	store, err := openWorkspace(ctx, *filename)
	if err != nil {
		return err
	}
	defer store.Close()
	if *demo && !*empty {
		if err := store.SeedDemo(ctx); err != nil {
			return err
		}
	}
	assets, err := fs.Sub(frontend, "web/dist")
	if err != nil {
		return err
	}
	address := listener.Addr().(*net.TCPAddr)
	host := address.String()
	runtimeDir := runtimeinfo.RuntimeDirForDB(store.DBPath())
	if runtimeDir != "" {
		pid := os.Getpid()
		runtimePath, runtimeErr := runtimeinfo.WriteRuntime(runtimeDir, runtimeinfo.RuntimeInfo{
			PID:             pid,
			Port:            address.Port,
			ProtocolVersion: runtimeinfo.ProtocolVersion,
			StartedAt:       time.Now().UTC().Format(time.RFC3339),
		})
		if runtimeErr != nil {
			log.Printf("write runtime discovery file: %v", runtimeErr)
		} else {
			defer runtimeinfo.RemoveRuntime(runtimePath, pid, address.Port)
		}
	}
	connection := httpapi.AgentConnection{
		Name: profile.agent,
		Args: []string{"agent", "-port", strconv.Itoa(address.Port)},
	}
	if executable, err := os.Executable(); err == nil {
		connection.Command = executable
	}
	handler := httpapi.New(store, assets, host, connection, uiSession)
	if releaseVer, releaseBuild, relErr := appReleaseInfo(); relErr == nil {
		handler.SetReleaseInfo(releaseVer, releaseBuild)
	}
	defer handler.Close()
	// Give active requests their own lifetime so they can finish during the shutdown window.
	requests, cancelRequests := context.WithCancel(context.WithoutCancel(ctx))
	server := &http.Server{
		Handler:           handler,
		BaseContext:       func(net.Listener) context.Context { return requests },
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      20 * time.Second,
		IdleTimeout:       time.Minute,
	}
	defer server.Close()
	defer cancelRequests()
	server.RegisterOnShutdown(handler.StopRevisionStreams)
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	url := "http://" + host
	fmt.Fprintf(stdout, "Weave · %s\n数据库 · %s\n", url, *filename)
	if *open {
		if err := openBrowser(url + "/?desktop=1" + uiSession.Fragment()); err != nil {
			log.Printf("无法自动打开 Weave。请检查默认浏览器后重新启动。")
		}
	}
	select {
	case err := <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
	return nil
}

type workspaceProfile struct {
	directory string
	database  string
	agent     string
}

func profileFor(demo, preview bool) workspaceProfile {
	switch {
	case preview:
		return workspaceProfile{"Weave Preview", "workspace.db", "weave-preview"}
	case demo:
		return workspaceProfile{"Parallel", "demo-v2.db", "parallel-demo"}
	default:
		return workspaceProfile{"Parallel", "workspace.db", "parallel"}
	}
}

func appReleaseInfo() (version, build string, err error) {
	var release struct {
		Version           string `json:"version"`
		MacOSBuildVersion string `json:"macosBuildVersion"`
	}
	err = json.Unmarshal(releaseMetadata, &release)
	return release.Version, release.MacOSBuildVersion, err
}

func appVersion() (string, error) {
	version, _, err := appReleaseInfo()
	return version, err
}

func openBrowser(address string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", address).Run()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", address).Run()
	default:
		return exec.Command("xdg-open", address).Run()
	}
}
