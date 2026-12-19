package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"parallel/internal/httpapi"
	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

const testUIRequestKey = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const testUIResourceKey = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

func TestWorkspaceProfilesUseSeparateDatabasesAndAgentNames(t *testing.T) {
	tests := []struct {
		name          string
		demo, preview bool
		want          workspaceProfile
	}{
		{"workspace", false, false, workspaceProfile{"Parallel", "workspace.db", "parallel"}},
		{"demo", true, false, workspaceProfile{"Parallel", "demo-v2.db", "parallel-demo"}},
		{"preview", false, true, workspaceProfile{"Weave Preview", "workspace.db", "weave-preview"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if actual := profileFor(test.demo, test.preview); actual != test.want {
				t.Errorf("profileFor(%t, %t) = %+v, want %+v", test.demo, test.preview, actual, test.want)
			}
		})
	}
}

func TestWorkspaceFlagsBeforeDatabaseStartup(t *testing.T) {
	tests := []struct {
		args []string
		want string
	}{
		{[]string{"-port=-1"}, "port must be between 0 and 65535"},
		{[]string{"-port=65536"}, "port must be between 0 and 65535"},
		{[]string{"-demo", "-preview"}, "-demo and -preview use separate workspaces"},
	}
	for _, test := range tests {
		file := filepath.Join(t.TempDir(), "workspace.db")
		args := append([]string{"-db", file}, test.args...)
		err := run(context.Background(), flag.NewFlagSet("Weave", flag.ContinueOnError), args, nil, io.Discard)
		if err == nil || err.Error() != test.want {
			t.Fatalf("run(%v) = %v, want %q", test.args, err, test.want)
		}
		if _, err := os.Stat(file); !os.IsNotExist(err) {
			t.Fatalf("invalid flags touched the database: %v", err)
		}
	}
	var output bytes.Buffer
	if err := run(context.Background(), flag.NewFlagSet("Weave", flag.ContinueOnError), []string{"-version"}, nil, &output); err != nil {
		t.Fatal(err)
	}
	version, err := appVersion()
	if err != nil || strings.TrimSpace(output.String()) != "Weave "+version {
		t.Fatalf("invalid version output %q: %v", output.String(), err)
	}
}

const workspaceTestTimeout = 10 * time.Second

type startupOutput chan string

func (output startupOutput) Write(data []byte) (int, error) {
	line, _, _ := strings.Cut(string(data), "\n")
	output <- strings.TrimPrefix(line, "Weave · ")
	return len(data), nil
}

func startTestWorkspace(t *testing.T, file string, managed bool) (origin string, stop func(), wait func() error) {
	t.Helper()
	t.Setenv(httpapi.UISessionEnv, testUIRequestKey+testUIResourceKey)
	ctx, cancel := context.WithCancel(context.Background())
	input, host := io.Pipe()
	ready := make(startupOutput, 1)
	done := make(chan struct{})
	var runError error
	args := []string{"-db", file, "-port", "0", "-preview", "-empty"}
	if managed {
		args = append(args, "-managed")
	}
	go func() {
		runError = run(ctx, flag.NewFlagSet("Weave", flag.ContinueOnError), args, input, ready)
		close(done)
	}()
	wait = func() error {
		select {
		case <-done:
			return runError
		case <-time.After(workspaceTestTimeout):
			return fmt.Errorf("workspace did not stop within %s", workspaceTestTimeout)
		}
	}
	t.Cleanup(func() {
		cancel()
		host.Close()
		input.Close()
		select {
		case <-done:
		case <-time.After(workspaceTestTimeout):
			t.Error("workspace test left the server running")
		}
	})
	stop = cancel
	if managed {
		stop = func() { host.Close() }
	}
	select {
	case origin = <-ready:
	case <-done:
		t.Fatalf("workspace exited before startup: %v", runError)
	case <-time.After(workspaceTestTimeout):
		t.Fatal("workspace did not report its address")
	}
	return origin, stop, wait
}

func beginTaskUpload(t *testing.T, origin, body string) (net.Conn, *bufio.Reader) {
	t.Helper()
	address := strings.TrimPrefix(origin, "http://")
	conn, err := net.DialTimeout("tcp4", address, workspaceTestTimeout)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	if err := conn.SetDeadline(time.Now().Add(workspaceTestTimeout)); err != nil {
		t.Fatal(err)
	}
	_, err = fmt.Fprintf(conn, "POST /api/tasks HTTP/1.1\r\nHost: %s\r\nOrigin: %s\r\n"+
		"%s: %s\r\n"+
		"Content-Type: application/json\r\nContent-Length: %d\r\nExpect: 100-continue\r\nConnection: close\r\n\r\n",
		address, origin, httpapi.UISessionHeader, testUIRequestKey, len(body))
	if err != nil {
		t.Fatal(err)
	}
	reader := bufio.NewReader(conn)
	interim, err := http.ReadResponse(reader, nil)
	if err != nil || interim.StatusCode != http.StatusContinue {
		t.Fatalf("task handler did not accept the upload: %v, %v", interim, err)
	}
	return conn, reader
}

func TestWorkspaceShutdownDrainsAcceptedWrite(t *testing.T) {
	for _, test := range []struct {
		name    string
		managed bool
	}{{"desktop exit signal", false}, {"managed stdin closes", true}} {
		t.Run(test.name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "workspace.db")
			origin, stop, wait := startTestWorkspace(t, file, test.managed)
			client := &http.Client{Timeout: workspaceTestTimeout}
			stream, err := client.Get(origin + "/api/agent/v1/revisions?changes=1&resourceKey=" + testUIResourceKey)
			if err != nil {
				t.Fatal(err)
			}
			defer stream.Body.Close()
			if stream.StatusCode != http.StatusOK || stream.Header.Get("Content-Type") != "text/event-stream" {
				t.Fatalf("initial revision stream = %s, %s", stream.Status, stream.Header.Get("Content-Type"))
			}
			body := `{"titles":["确认周末行程"],"status":"todo","inbox":true}`
			conn, reader := beginTaskUpload(t, origin, body)
			stop()
			// The server has begun shutting down when the active revision stream reaches EOF.
			if _, err := io.Copy(io.Discard, stream.Body); err != nil {
				t.Fatalf("revision stream did not close on shutdown: %v", err)
			}
			if incoming, err := net.DialTimeout("tcp4", conn.RemoteAddr().String(), time.Second); err == nil {
				incoming.Close()
				t.Fatal("workspace accepted a new connection while draining")
			}
			if _, err := io.WriteString(conn, body); err != nil {
				t.Fatal(err)
			}
			reply, err := http.ReadResponse(reader, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer reply.Body.Close()
			if reply.StatusCode != http.StatusCreated {
				details, _ := io.ReadAll(reply.Body)
				t.Fatalf("accepted task upload during shutdown received %s: %s", reply.Status, details)
			}
			var change workspace.Change
			if err := json.NewDecoder(reply.Body).Decode(&change); err != nil || len(change.Tasks) != 1 {
				t.Fatalf("task creation reply = %+v, %v", change, err)
			}
			if err := wait(); err != nil {
				t.Fatal(err)
			}
			store, err := workspace.Open(context.Background(), file)
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			saved, err := store.Task(context.Background(), change.Tasks[0].ID)
			if err != nil || saved.Title != "确认周末行程" || saved.Status != "todo" {
				t.Fatalf("saved task after reopening the database = %+v, %v", saved, err)
			}
			t.Logf("revision stream closed and task %d survived reopening", saved.ID)
		})
	}
}

func TestManagedShutdownClosesAnIncompleteUpload(t *testing.T) {
	file := filepath.Join(t.TempDir(), "workspace.db")
	origin, stop, wait := startTestWorkspace(t, file, true)
	_, reader := beginTaskUpload(t, origin, `{"titles":["未发送的任务"],"status":"todo","inbox":true}`)
	stop()
	if err := wait(); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("shutdown with an incomplete upload = %v, want deadline exceeded", err)
	}
	if firstByte, err := reader.ReadByte(); !errors.Is(err, io.EOF) {
		t.Fatalf("incomplete upload was not disconnected: got byte %d, %v", firstByte, err)
	}
	store, err := workspace.Open(context.Background(), file)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	data, err := store.Snapshot(context.Background(), false)
	if err != nil || data.Revision != 0 || len(data.Projects) != 0 || len(data.Tasks) != 0 {
		t.Fatalf("incomplete upload changed the workspace: %+v, %v", data, err)
	}
}

func TestWorkspaceWritesAndCleansUpRuntimeDiscoveryFile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "workspace.db")
	origin, stop, wait := startTestWorkspace(t, file, false)
	runtimeDir := runtimeinfo.RuntimeDirForDB(file)
	info, err := runtimeinfo.ReadRuntime(runtimeDir)
	if err != nil {
		t.Fatalf("ReadRuntime while server running: %v", err)
	}
	wantOrigin := "http://127.0.0.1:" + strconv.Itoa(info.Port)
	if origin != wantOrigin || info.PID != os.Getpid() || info.ProtocolVersion != runtimeinfo.ProtocolVersion {
		t.Fatalf("runtime.json mismatch: got %+v (origin=%s)", info, origin)
	}
	if runtime.GOOS != "windows" {
		rtPath := filepath.Join(runtimeDir, runtimeinfo.RuntimeFileName)
		if st, err := os.Stat(rtPath); err != nil || st.Mode().Perm() != 0600 {
			t.Fatalf("runtime.json mode = %o, want 0600 (%v)", st.Mode().Perm(), err)
		}
	}
	stop()
	if err := wait(); err != nil {
		t.Fatalf("workspace shutdown: %v", err)
	}
	if _, err := runtimeinfo.ReadRuntime(runtimeDir); !os.IsNotExist(err) {
		t.Fatalf("runtime.json was not removed on shutdown: %v", err)
	}
}

func TestSystemVersionEndpointAndMCPSubcommandDispatch(t *testing.T) {
	file := filepath.Join(t.TempDir(), "workspace.db")
	origin, stop, wait := startTestWorkspace(t, file, false)

	req, err := http.NewRequest("GET", origin+"/api/v1/system/version", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set(httpapi.UISessionHeader, testUIRequestKey)
	resp, err := (&http.Client{Timeout: workspaceTestTimeout}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("system/version status = %d", resp.StatusCode)
	}
	var sysVer httpapi.SystemVersion
	if err := json.NewDecoder(resp.Body).Decode(&sysVer); err != nil {
		t.Fatal(err)
	}
	wantVer, wantBuild, err := appReleaseInfo()
	if err != nil {
		t.Fatal(err)
	}
	if sysVer.Version != wantVer || sysVer.Build != wantBuild || sysVer.SchemaVersion != workspace.SchemaVersion() {
		t.Fatalf("system/version = %+v, want version=%q build=%q schema=%d", sysVer, wantVer, wantBuild, workspace.SchemaVersion())
	}

	// Verify `mcp status --db <file>` detects the live running server!
	var statusOut bytes.Buffer
	if err := run(context.Background(), flag.NewFlagSet("Weave", flag.ContinueOnError), []string{"mcp", "status", "--db", file}, nil, &statusOut); err != nil {
		t.Fatalf("mcp status failed: %v", err)
	}
	if !strings.Contains(statusOut.String(), "healthy") {
		t.Fatalf("expected mcp status to report healthy runtime, got:\n%s", statusOut.String())
	}

	stop()
	if err := wait(); err != nil {
		t.Fatal(err)
	}
}
