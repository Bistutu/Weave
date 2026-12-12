//go:build !windows

package session

import "os/exec"

func hideConsole(_ *exec.Cmd) {}
