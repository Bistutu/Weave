package session

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"testing"
	"time"
)

func TestWorkspaceOrigin(t *testing.T) {
	for _, line := range []string{
		"Weave · http://localhost:9001", "Weave · http://10.0.0.1:80", "Weave · https://127.0.0.1:5",
		"Weave · http://127.0.0.1:1/path", "Weave · http://127.0.0.1:2?query", "Weave · http://127.0.0.1:3#hash",
		"Weave · http://u:p@127.0.0.1:1", "Weave · http://127.0.0.1:0", "Weave · http://127.0.0.1:99999",
		"Weave · http://127.0.0.1:letters", "Weave · http://127.0.0.1", "Weave · :::", "another log line",
	} {
		if workspaceOrigin(line) != nil {
			t.Errorf("accepted %q", line)
		}
	}
	for _, prefix := range []string{"Weave", "并行"} {
		if got := workspaceOrigin(prefix + " · http://127.0.0.1:47633"); got == nil || got.Port() != "47633" {
			t.Fatalf("valid workspace URL is missing for %q", prefix)
		}
	}
}

func TestFixtureProcess(t *testing.T) {
	if len(os.Args) != 4 || os.Args[2] != "--" {
		return
	}
	switch os.Args[3] {
	case "wait":
		fmt.Println("Weave · http://127.0.0.1:47633")
		_, _ = io.Copy(io.Discard, os.Stdin)
	case "quiet":
		_, _ = io.Copy(io.Discard, os.Stdin)
	case "exit":
		fmt.Fprintln(os.Stderr, "startup failure")
		os.Exit(7)
	}
	os.Exit(0)
}

func TestManagedSession(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	arguments := []string{"-test.run=TestFixtureProcess", "--", "wait"}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	s, err := Start(ctx, executable, arguments, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-s.Done():
		t.Fatal("child exited before the shutdown signal")
	default:
	}
	s.Close()
	s.Close()
	<-s.Done()
}

func TestStartupFailures(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Start(t.Context(), executable+".missing", nil, io.Discard); err == nil {
		t.Fatal("missing executable did not fail")
	}
	var diagnostics bytes.Buffer
	if _, err := Start(t.Context(), executable,
		[]string{"-test.run=TestFixtureProcess", "--", "exit"}, &diagnostics); err == nil || diagnostics.String() != "startup failure\n" {
		t.Fatalf("unexpected error %v or diagnostics %q", err, diagnostics.String())
	}
	if _, err := Start(t.Context(), executable,
		[]string{"-test.run=TestFixtureProcess", "--", "silent-exit"}, io.Discard); err == nil || err.Error() != "工作区在报告地址前退出" {
		t.Fatalf("expected a missing startup address, got %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := Start(ctx, executable, []string{"-test.run=TestFixtureProcess", "--", "quiet"}, io.Discard); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected bounded startup, got %v", err)
	}
}
