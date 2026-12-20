//go:build linux

package theme

import (
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// SystemDark inspects standard Linux desktop hints (GTK_THEME, GNOME gsettings,
// GTK3 settings.ini, KDE kdeglobals) with a bounded timeout so startup never stalls.
func SystemDark() bool {
	gtkEnv := os.Getenv("GTK_THEME")
	if strings.Contains(strings.ToLower(gtkEnv), "dark") {
		return true
	}
	var colorScheme, gtkTheme string
	if gsettings, err := exec.LookPath("gsettings"); err == nil {
		colorScheme = readCommandOutput(gsettings, "get", "org.gnome.desktop.interface", "color-scheme")
		scheme := strings.ToLower(strings.Trim(strings.TrimSpace(colorScheme), "'\""))
		if scheme == "prefer-dark" {
			return true
		}
		if scheme == "prefer-light" {
			return false
		}
		gtkTheme = readCommandOutput(gsettings, "get", "org.gnome.desktop.interface", "gtk-theme")
	}
	configDir, _ := os.UserConfigDir()
	var gtkSettings, kdeGlobals string
	if configDir != "" {
		gtkSettings = readSmallFile(filepath.Join(configDir, "gtk-3.0", "settings.ini"))
		kdeGlobals = readSmallFile(filepath.Join(configDir, "kdeglobals"))
	}
	return parseLinuxThemeHints(gtkEnv, colorScheme, gtkTheme, gtkSettings, kdeGlobals)
}

func readCommandOutput(binary string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	out, err := exec.CommandContext(ctx, binary, args...).Output()
	if err != nil {
		return ""
	}
	return string(out)
}

func readSmallFile(path string) string {
	file, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 64*1024))
	if err != nil {
		return ""
	}
	return string(data)
}
