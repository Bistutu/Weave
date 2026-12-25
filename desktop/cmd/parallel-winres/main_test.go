package main

import (
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func writeTestIcon(t *testing.T, dir string) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, 128, 128))
	for y := 0; y < 128; y++ {
		for x := 0; x < 128; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 50, G: 78, B: 120, A: 255})
		}
	}
	path := filepath.Join(dir, "icon.png")
	f, err := os.Create(path)
	if err != nil {
		t.Fatalf("create icon: %v", err)
	}
	if err := png.Encode(f, img); err != nil {
		f.Close()
		t.Fatalf("encode png: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("close icon: %v", err)
	}
	return path
}

func TestVersionWords(t *testing.T) {
	if version, err := versionWords("0.7.9.36"); err != nil || version != [4]uint16{0, 7, 9, 36} {
		t.Fatalf("versionWords = %v, %v", version, err)
	}
	if version, err := versionWords("1.0.0.42"); err != nil || version != [4]uint16{1, 0, 0, 42} {
		t.Fatalf("versionWords = %v, %v", version, err)
	}
	for _, invalid := range []string{"0.7.9", "0.7.9.36.1", "0.7.9.65536", "0.7.9.-1", "0.7.9.036", "0.7.9."} {
		if _, err := versionWords(invalid); err == nil {
			t.Errorf("accepted %q", invalid)
		}
	}
}

func TestWriteResourceArchitecturesAndErrors(t *testing.T) {
	dir := t.TempDir()
	iconPath := writeTestIcon(t, dir)

	cases := []struct {
		arch        string
		wantMachine uint16
	}{
		{arch: "amd64", wantMachine: 0x8664},
		{arch: "arm64", wantMachine: 0xAA64},
	}
	for _, tc := range cases {
		t.Run(tc.arch, func(t *testing.T) {
			syso := filepath.Join(dir, "res_"+tc.arch+".syso")
			if err := writeResource(tc.arch, "1.0.0.42", iconPath, syso); err != nil {
				t.Fatalf("writeResource(%s): %v", tc.arch, err)
			}
			raw, err := os.ReadFile(syso)
			if err != nil {
				t.Fatalf("read syso: %v", err)
			}
			if len(raw) < 20 {
				t.Fatalf("syso too small: %d bytes", len(raw))
			}
			if got := binary.LittleEndian.Uint16(raw[:2]); got != tc.wantMachine {
				t.Fatalf("COFF machine = 0x%04x, want 0x%04x", got, tc.wantMachine)
			}
		})
	}

	// Negative paths
	if err := writeResource("386", "1.0.0.42", iconPath, filepath.Join(dir, "bad-arch.syso")); err == nil || !strings.Contains(err.Error(), "unsupported Windows architecture") {
		t.Fatalf("expected unsupported arch error, got %v", err)
	}
	if err := writeResource("amd64", "1.0.0", iconPath, filepath.Join(dir, "bad-ver.syso")); err == nil {
		t.Fatal("expected invalid version error")
	}
	if err := writeResource("amd64", "1.0.0.42", filepath.Join(dir, "missing.png"), filepath.Join(dir, "missing.syso")); err == nil {
		t.Fatal("expected missing icon error")
	}
	corruptIcon := filepath.Join(dir, "corrupt.png")
	if err := os.WriteFile(corruptIcon, []byte("not a png"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeResource("amd64", "1.0.0.42", corruptIcon, filepath.Join(dir, "corrupt.syso")); err == nil {
		t.Fatal("expected corrupt PNG decode error")
	}
}

func TestWriteAndVerifyResourceRoundTrip(t *testing.T) {
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go binary not found in PATH")
	}
	dir := t.TempDir()
	iconPath := writeTestIcon(t, dir)

	for _, arch := range []string{"amd64", "arm64"} {
		t.Run(arch, func(t *testing.T) {
			pkgDir := filepath.Join(dir, "app-"+arch)
			if err := os.MkdirAll(pkgDir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(pkgDir, "go.mod"), []byte("module winresroundtrip\n\ngo 1.23\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(pkgDir, "main.go"), []byte("package main\nfunc main() {}\n"), 0o644); err != nil {
				t.Fatal(err)
			}

			// First build without .syso and verify verifyResource rejects missing resources.
			bareExe := filepath.Join(pkgDir, "bare.exe")
			build := func(out string) {
				cmd := exec.Command(goBin, "build", "-trimpath", "-o", out, ".")
				cmd.Dir = pkgDir
				cmd.Env = append(os.Environ(), "GOOS=windows", "GOARCH="+arch, "CGO_ENABLED=0")
				if output, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("go build (%s): %v\n%s", arch, err, output)
				}
			}
			build(bareExe)
			if err := verifyResource("1.0.0.42", bareExe); err == nil {
				t.Fatal("expected verifyResource to reject executable without embedded resources")
			}

			// Generate .syso and rebuild so Go links the PE resource section.
			syso := filepath.Join(pkgDir, "brand_windows_"+arch+".syso")
			if err := writeResource(arch, "1.0.0.42", iconPath, syso); err != nil {
				t.Fatalf("writeResource: %v", err)
			}
			signedExe := filepath.Join(pkgDir, "Weave.exe")
			build(signedExe)

			if err := verifyResource("1.0.0.42", signedExe); err != nil {
				t.Fatalf("verifyResource valid round-trip failed: %v", err)
			}
			if err := verifyResource("1.0.0.43", signedExe); err == nil || !strings.Contains(err.Error(), "does not match") {
				t.Fatalf("expected version mismatch error, got %v", err)
			}
		})
	}

	// Negative paths for verifyResource
	if err := verifyResource("bad-ver", filepath.Join(dir, "any.exe")); err == nil {
		t.Fatal("expected invalid version error")
	}
	if err := verifyResource("1.0.0.42", filepath.Join(dir, "nonexistent.exe")); err == nil {
		t.Fatal("expected missing executable error")
	}
	notPE := filepath.Join(dir, "notpe.exe")
	if err := os.WriteFile(notPE, []byte("plain text"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := verifyResource("1.0.0.42", notPE); err == nil {
		t.Fatal("expected non-PE executable error")
	}
}
