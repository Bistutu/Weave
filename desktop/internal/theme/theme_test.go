package theme

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseAndResolveBackground(t *testing.T) {
	if got := ParsePreference("DARK\n"); got != PreferenceDark {
		t.Fatalf("ParsePreference(DARK) = %q, want dark", got)
	}
	if got := ParsePreference(" Light "); got != PreferenceLight {
		t.Fatalf("ParsePreference(Light) = %q, want light", got)
	}
	if got := ParsePreference("unexpected"); got != PreferenceSystem {
		t.Fatalf("ParsePreference(unexpected) = %q, want system", got)
	}

	bg, dark := ResolveBackground(PreferenceDark, false)
	if !dark || bg != (Color{17, 20, 25}) {
		t.Fatalf("dark preference: got (%+v, %v), want (#111419, true)", bg, dark)
	}
	bg, dark = ResolveBackground(PreferenceLight, true)
	if dark || bg != (Color{255, 255, 255}) {
		t.Fatalf("light preference: got (%+v, %v), want (#ffffff, false)", bg, dark)
	}
	bg, dark = ResolveBackground(PreferenceSystem, true)
	if !dark || bg != DarkBackground {
		t.Fatalf("system dark: got (%+v, %v), want (%+v, true)", bg, dark, DarkBackground)
	}
	bg, dark = ResolveBackground(PreferenceSystem, false)
	if dark || bg != LightBackground {
		t.Fatalf("system light: got (%+v, %v), want (%+v, false)", bg, dark, LightBackground)
	}
}

func TestPreferencePersistenceAndShortCircuit(t *testing.T) {
	profile := filepath.Join(t.TempDir(), "WebView")

	// Missing directory defaults to system theme and queries OS detector.
	called := false
	bg, dark := Resolve(profile, func() bool {
		called = true
		return true
	})
	if !called || !dark || bg != DarkBackground {
		t.Fatalf("missing preference: called=%v bg=%+v dark=%v", called, bg, dark)
	}

	// Saving explicit dark skips system detector and resolves to #111419.
	if err := SavePreference(profile, PreferenceDark); err != nil {
		t.Fatalf("SavePreference: %v", err)
	}
	called = false
	bg, dark = Resolve(profile, func() bool {
		called = true
		return false
	})
	if called || !dark || bg != DarkBackground {
		t.Fatalf("saved dark preference: called=%v bg=%+v dark=%v", called, bg, dark)
	}

	// Corrupt preference file falls back cleanly to system.
	if err := os.WriteFile(filepath.Join(profile, preferenceFileName), []byte("corrupt-value"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := LoadPreference(profile); got != PreferenceSystem {
		t.Fatalf("corrupt preference should fall back to system, got %q", got)
	}
	if got := LoadPreference(""); got != PreferenceSystem {
		t.Fatalf("empty profile dir should fall back to system, got %q", got)
	}
	if err := SavePreference("", PreferenceDark); err != nil {
		t.Fatalf("empty profile SavePreference should be no-op, got %v", err)
	}
}

func TestPlatformDarkModeParsers(t *testing.T) {
	if !isWindowsAppsUseLightThemeDark(0, true) {
		t.Fatal("AppsUseLightTheme=0 should be dark")
	}
	if isWindowsAppsUseLightThemeDark(1, true) {
		t.Fatal("AppsUseLightTheme=1 should be light")
	}
	if isWindowsAppsUseLightThemeDark(0, false) {
		t.Fatal("missing AppsUseLightTheme should default to light")
	}

	cases := []struct {
		name        string
		gtkEnv      string
		colorScheme string
		gtkTheme    string
		gtkINI      string
		kdeINI      string
		want        bool
	}{
		{name: "gtk env dark", gtkEnv: "Adwaita:dark", want: true},
		{name: "gnome prefer-dark", colorScheme: "'prefer-dark'\n", want: true},
		{name: "gnome prefer-light overrides old gtk theme", colorScheme: "'prefer-light'", gtkTheme: "'Yaru-dark'", want: false},
		{name: "gtk theme name dark", gtkTheme: "'Yaru-dark'", want: true},
		{name: "gtk3 ini prefer dark", gtkINI: "[Settings]\ngtk-application-prefer-dark-theme=1\n", want: true},
		{name: "gtk3 ini dark theme name", gtkINI: "[Settings]\ngtk-theme-name=Breeze-Dark\n", want: true},
		{name: "kde dark color scheme", kdeINI: "[General]\nColorScheme=BreezeDark\n", want: true},
		{name: "kde light color scheme", kdeINI: "[General]\nColorScheme=BreezeLight\n", want: false},
		{name: "all light/empty", gtkINI: "[Settings]\ngtk-application-prefer-dark-theme=0\n", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseLinuxThemeHints(tc.gtkEnv, tc.colorScheme, tc.gtkTheme, tc.gtkINI, tc.kdeINI); got != tc.want {
				t.Fatalf("parseLinuxThemeHints() = %v, want %v", got, tc.want)
			}
		})
	}
}
