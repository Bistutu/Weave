package theme

import (
	"bufio"
	"os"
	"path/filepath"
	"strings"
)

const preferenceFileName = "theme.txt"

// Color represents an sRGB window background color.
type Color struct {
	R, G, B uint8
}

var (
	// LightBackground matches Weave's light paper surface (#ffffff).
	LightBackground = Color{R: 255, G: 255, B: 255}
	// DarkBackground matches Weave's dark graphite paper surface (#111419).
	DarkBackground = Color{R: 17, G: 20, B: 25}
)

// Preference is the user's persisted theme mode.
type Preference string

const (
	PreferenceSystem Preference = "system"
	PreferenceLight  Preference = "light"
	PreferenceDark   Preference = "dark"
)

// ParsePreference normalizes a persisted or incoming theme string.
func ParsePreference(raw string) Preference {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case string(PreferenceDark):
		return PreferenceDark
	case string(PreferenceLight):
		return PreferenceLight
	default:
		return PreferenceSystem
	}
}

// LoadPreference reads the saved theme preference from the desktop profile directory.
func LoadPreference(profileDir string) Preference {
	if strings.TrimSpace(profileDir) == "" {
		return PreferenceSystem
	}
	data, err := os.ReadFile(filepath.Join(profileDir, preferenceFileName))
	if err != nil {
		return PreferenceSystem
	}
	return ParsePreference(string(data))
}

// SavePreference persists the theme preference inside the desktop profile directory.
func SavePreference(profileDir string, pref Preference) error {
	if strings.TrimSpace(profileDir) == "" {
		return nil
	}
	if err := os.MkdirAll(profileDir, 0700); err != nil {
		return err
	}
	normalized := ParsePreference(string(pref))
	return os.WriteFile(filepath.Join(profileDir, preferenceFileName), []byte(string(normalized)+"\n"), 0600)
}

// ResolveBackground chooses the initial window background color and dark flag.
func ResolveBackground(pref Preference, systemDark bool) (Color, bool) {
	switch ParsePreference(string(pref)) {
	case PreferenceDark:
		return DarkBackground, true
	case PreferenceLight:
		return LightBackground, false
	default:
		if systemDark {
			return DarkBackground, true
		}
		return LightBackground, false
	}
}

// Resolve loads the persisted preference from profileDir and falls back to
// detectSystemDark only when the preference is "system".
func Resolve(profileDir string, detectSystemDark func() bool) (Color, bool) {
	pref := LoadPreference(profileDir)
	if pref != PreferenceSystem {
		return ResolveBackground(pref, false)
	}
	systemDark := false
	if detectSystemDark != nil {
		systemDark = detectSystemDark()
	}
	return ResolveBackground(pref, systemDark)
}

func isWindowsAppsUseLightThemeDark(value uint32, ok bool) bool {
	return ok && value == 0
}

func parseLinuxThemeHints(gtkThemeEnv, colorScheme, gtkTheme, gtkSettingsINI, kdeGlobalsINI string) bool {
	if strings.Contains(strings.ToLower(gtkThemeEnv), "dark") {
		return true
	}
	scheme := strings.ToLower(strings.Trim(strings.TrimSpace(colorScheme), "'\""))
	switch scheme {
	case "prefer-dark":
		return true
	case "prefer-light":
		return false
	}
	if strings.Contains(strings.ToLower(strings.Trim(strings.TrimSpace(gtkTheme), "'\"")), "dark") {
		return true
	}
	if parseGTKSettingsDark(gtkSettingsINI) {
		return true
	}
	return parseKDEGlobalsDark(kdeGlobalsINI)
}

func parseGTKSettingsDark(contents string) bool {
	scanner := bufio.NewScanner(strings.NewReader(contents))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "[") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.ToLower(strings.TrimSpace(key))
		value = strings.ToLower(strings.TrimSpace(value))
		if key == "gtk-application-prefer-dark-theme" && (value == "1" || value == "true" || value == "yes") {
			return true
		}
		if key == "gtk-theme-name" && strings.Contains(value, "dark") {
			return true
		}
	}
	return false
}

func parseKDEGlobalsDark(contents string) bool {
	scanner := bufio.NewScanner(strings.NewReader(contents))
	inGeneral := false
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			inGeneral = strings.EqualFold(line, "[General]")
			continue
		}
		if !inGeneral {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(key), "ColorScheme") &&
			strings.Contains(strings.ToLower(strings.TrimSpace(value)), "dark") {
			return true
		}
	}
	return false
}
