package session

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Session struct {
	origin *url.URL
	uiKeys string
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	done   chan struct{}
	err    error
	stop   sync.Once
}

func Start(ctx context.Context, executable string, args []string, diagnostics io.Writer) (*Session, error) {
	var keys [64]byte
	if _, err := rand.Read(keys[:]); err != nil {
		return nil, err
	}
	uiKeys := hex.EncodeToString(keys[:])
	cmd := exec.Command(executable, args...)
	cmd.Env = append(cmd.Environ(), "WEAVE_UI_SESSION="+uiKeys)
	hideConsole(cmd)
	cmd.Stderr = diagnostics
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		stdout.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		stdin.Close()
		stdout.Close()
		return nil, err
	}

	active := &Session{cmd: cmd, stdin: stdin, done: make(chan struct{}), uiKeys: uiKeys}
	ready := make(chan *url.URL, 1)
	go func() {
		scan := bufio.NewScanner(stdout)
		for scan.Scan() {
			if address := workspaceOrigin(scan.Text()); address != nil {
				select {
				case ready <- address:
				default:
				}
			}
		}
		if scanErr := scan.Err(); scanErr != nil {
			_, _ = io.Copy(io.Discard, stdout)
		}
		active.err = cmd.Wait()
		close(active.done)
	}()

	select {
	case address := <-ready:
		active.origin = address
		return active, nil
	case <-active.done:
		if active.err != nil {
			return nil, fmt.Errorf("启动工作区: %w", active.err)
		}
		return nil, errors.New("工作区在报告地址前退出")
	case <-ctx.Done():
		active.Close()
		return nil, ctx.Err()
	}
}

func (s *Session) Page(query url.Values) string {
	page := *s.origin
	page.Path = "/"
	page.RawQuery = query.Encode()
	page.Fragment = "weave-session=" + s.uiKeys
	return page.String()
}

func (s *Session) Close() {
	s.stop.Do(func() {
		_ = s.stdin.Close()
		timer := time.NewTimer(6 * time.Second)
		defer timer.Stop()
		select {
		case <-s.done:
		case <-timer.C:
			_ = s.cmd.Process.Kill()
			<-s.done
		}
	})
}

func (s *Session) Done() <-chan struct{} { return s.done }

func workspaceOrigin(line string) *url.URL {
	value, ok := strings.CutPrefix(line, "Weave · ")
	if !ok {
		value, ok = strings.CutPrefix(line, "并行 · ")
	}
	if !ok {
		return nil
	}
	address, err := url.Parse(value)
	if err != nil || address.Scheme != "http" || address.Hostname() != "127.0.0.1" || address.User != nil ||
		address.Path != "" || address.RawQuery != "" || address.ForceQuery || address.Fragment != "" {
		return nil
	}
	port, err := strconv.ParseUint(address.Port(), 10, 16)
	if err != nil || port == 0 {
		return nil
	}
	return address
}
