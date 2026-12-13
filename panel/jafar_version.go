package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
)

// Pinned Jafar release metadata. Hashem never embeds the multi-MB Jafar bundle
// inside its own binary; instead it downloads the arch-matched bundle on
// install/upgrade (GitHub release with dlMirror fallback) and refuses any
// archive whose SHA-256 does not match the pinned digest here.
const (
	jafarPinnedVersion = "1.0.0"
	jafarMinHashemVer  = "3.4.0"
	jafarReleaseBase   = "https://github.com/pdnczone/jafar/releases/download/v"
)

// jafarReleasePublished is true once the pinned v1.0.0 bundles are published on
// GitHub Releases; online Install verifies the exact pinned SHA-256 below.
var jafarReleasePublished = true

// jafarBundleChecksums maps GOOS/GOARCH to the expected lowercase hex SHA-256
// of jafar-bundle-v<jafarPinnedVersion>-linux-<arch>.tar.gz published on
// github.com/pdnczone/jafar/releases/tag/v1.0.0.
var jafarBundleChecksums = map[string]string{
	"linux/amd64": "9d09d2a8afe959c47eefe9f76caee91e770d92e728adeb3749f0c2716634f8f9",
	"linux/arm64": "3cb475408417c4f6867c4b5330af6c91e88c6ef049221e8cb66fb7cb0d507bcc",
}

// jafarReleaseURLs returns the primary GitHub release URL followed by
// Hashem's first-party mirror (pdnczone.com/dl/...) for the requested arch.
func jafarReleaseURLs(arch string) []string {
	if arch == "" {
		arch = runtime.GOARCH
	}
	u := fmt.Sprintf("%s%s/jafar-bundle-v%s-linux-%s.tar.gz",
		jafarReleaseBase, jafarPinnedVersion, jafarPinnedVersion, arch)
	return withMirror(u)
}

// jafarExpectedSHA256 returns the pinned hex SHA-256 for linux/<arch>.
func jafarExpectedSHA256(arch string) (string, error) {
	if arch == "" {
		arch = runtime.GOARCH
	}
	key := "linux/" + arch
	sum, ok := jafarBundleChecksums[key]
	if !ok || strings.TrimSpace(sum) == "" {
		return "", fmt.Errorf("no pinned Jafar bundle checksum for %s", key)
	}
	return strings.ToLower(strings.TrimSpace(sum)), nil
}

// verifyFileSHA256 streams path and verifies its lowercase hex SHA-256 matches
// wantHex. Wrong hash is always refused.
func verifyFileSHA256(path, wantHex string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	got := hex.EncodeToString(h.Sum(nil))
	want := strings.ToLower(strings.TrimSpace(wantHex))
	if want == "" || got != want {
		return got, fmt.Errorf("bundle SHA-256 mismatch: got %s, want %s", got, want)
	}
	return got, nil
}
