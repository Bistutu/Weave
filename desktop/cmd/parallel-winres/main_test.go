package main

import "testing"

func TestVersionWords(t *testing.T) {
	if version, err := versionWords("0.7.9.36"); err != nil || version != [4]uint16{0, 7, 9, 36} {
		t.Fatalf("versionWords = %v, %v", version, err)
	}
	for _, invalid := range []string{"0.7.9", "0.7.9.36.1", "0.7.9.65536", "0.7.9.-1", "0.7.9.036", "0.7.9."} {
		if _, err := versionWords(invalid); err == nil {
			t.Errorf("accepted %q", invalid)
		}
	}
}
