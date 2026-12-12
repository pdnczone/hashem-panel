package main

import "testing"

func TestMirrorURL(t *testing.T) {
	for in, want := range map[string]string{
		"https://github.com/pdnczone/hashem-panel/releases/download/v3.3.0/checksums.txt": "https://pdnczone.com/dl/github.com/pdnczone/hashem-panel/releases/download/v3.3.0/checksums.txt",
		"https://api.github.com/repos/pdnczone/hashem-panel/releases?per_page=100":        "https://pdnczone.com/dl/api.github.com/repos/pdnczone/hashem-panel/releases?per_page=100",
		"https://raw.githubusercontent.com/pdnczone/hashem-panel/main/hashem.sh":          "https://pdnczone.com/dl/raw.githubusercontent.com/pdnczone/hashem-panel/main/hashem.sh",
		"https://mirror.ghproxy.com/https://github.com/x":                                 "",
		"http://github.com/x": "",
	} {
		if got := mirrorURL(in); got != want {
			t.Errorf("mirrorURL(%q) = %q, want %q", in, got, want)
		}
	}
}

// The author's mirror is an official download source (only its /dl/ path,
// only over HTTPS); the manifest is looked for on GitHub, then on it.
func TestMirrorIsOfficial(t *testing.T) {
	for u, want := range map[string]bool{
		"https://pdnczone.com/dl/github.com/pdnczone/hashem-panel/releases/latest/download/x": true,
		"https://pdnczone.com/v1/status":      false,
		"http://pdnczone.com/dl/github.com/x": false,
		"https://pdnczone.com.evil.io/dl/x":   false,
		"https://evil.io/dl/github.com/x":     false,
	} {
		if got := isOfficialGitHubURL(u); got != want {
			t.Errorf("isOfficialGitHubURL(%q) = %v, want %v", u, got, want)
		}
	}
	if got := withMirror("https://github.com/a"); len(got) != 2 || !isMirrorURL(got[1]) {
		t.Errorf("withMirror: %v", got)
	}
	if got := apiURLs("/latest"); len(got) < 2 || !isMirrorURL(got[1]) {
		t.Errorf("apiURLs: the mirror is second: %v", got)
	}
}
