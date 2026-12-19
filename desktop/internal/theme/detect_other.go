//go:build !linux && !windows

package theme

// SystemDark is unused on platforms that do not run the Wails shell (macOS uses AppKit dynamic NSColor).
func SystemDark() bool { return false }
