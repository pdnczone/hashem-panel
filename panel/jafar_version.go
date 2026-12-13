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
	jafarPinnedVersion = "0.0.1"
	jafarMinHashemVer  = "2.18.0"
	jafarReleaseBase   = "https://github.com/pdnczone/jafar/releases/download/v"
)

// jafarReleasePublished is false until the pinned bundles are published on the
// GitHub release; online Install stays disabled with a clear notice while
// offline install (--file / upload) still works against these exact pins.
var jafarReleasePublished = false

// jafarBundleChecksums maps GOOS/GOARCH to the expected lowercase hex SHA-256
// of jafar-bundle-v<jafarPinnedVersion>-linux-<arch>.tar.gz built by
// scripts/build-hashem-bundle.sh.
var jafarBundleChecksums = map[string]string{
	"linux/amd64": "ff2b51d1a99385a75b1ed87b4372c09a051cdf394db06e9bf4722cd2308770ae",
	"linux/arm64": "2eb88283c1767799c4e05547dbf1b45b5ad3ac6638f2678634d74d5445087350",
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
