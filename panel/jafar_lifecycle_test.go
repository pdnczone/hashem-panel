package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func makeFakeJafarBundle(t *testing.T) (path string, sumHex string) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	script := []byte("#!/bin/sh\nexit 0\n")
	if err := tw.WriteHeader(&tar.Header{Name: "install.sh", Mode: 0755, Size: int64(len(script))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(script); err != nil {
		t.Fatal(err)
	}
	_ = tw.Close()
	_ = gz.Close()

	p := filepath.Join(t.TempDir(), "jafar-bundle.tar.gz")
	if err := os.WriteFile(p, buf.Bytes(), 0644); err != nil {
		t.Fatal(err)
	}
	h := sha256.Sum256(buf.Bytes())
	return p, hex.EncodeToString(h[:])
}

func setupHermeticJafarEnv(t *testing.T) string {
	t.Helper()
	tmp := t.TempDir()
	oldCfg := configDir
	oldDir, oldData, oldUnit, oldDrop := jafarDir, jafarDataDir, jafarUnitPath, jafarTLSDropIn
	oldSock := jafarFleetSocketPath
	oldSys, oldAct, oldInst := jafarSystemctlHook, jafarSystemctlActive, jafarRunInstaller
	oldDelay := jafarUpgradeDelay
	oldSums := map[string]string{}
	for k, v := range jafarBundleChecksums {
		oldSums[k] = v
	}

	configDir = filepath.Join(tmp, "etc")
	jafarDir = filepath.Join(tmp, "opt-jafar")
	jafarDataDir = filepath.Join(tmp, "var-jafar")
	jafarUnitPath = filepath.Join(tmp, "systemd", "jafar.service")
	jafarTLSDropIn = filepath.Join(tmp, "systemd", "jafar.service.d", "hashem-tls.conf")
	jafarFleetSocketPath = filepath.Join(tmp, "run", "jafar-fleet.sock")
	jafarUpgradeDelay = 0
	jafarSystemctlHook = func(args ...string) error { return nil }
	jafarSystemctlActive = func() bool { return jafarInstalled() }
	jafarRunInstaller = func(script string, args ...string) ([]byte, error) {
		_ = os.MkdirAll(filepath.Dir(jafarUnitPath), 0755)
		_ = os.WriteFile(jafarUnitPath, []byte("[Unit]\nDescription=Jafar\n"), 0644)
		port := "34567"
		for i := 0; i < len(args)-1; i++ {
			if args[i] == "--port" {
				port = args[i+1]
			}
		}
		_ = os.WriteFile(jafarCredentialsPath(), []byte("port="+port+"\npassword=secret-pass\n"), 0600)
		return []byte("installed"), nil
	}

	t.Cleanup(func() {
		stopHTTPSListener()
		jafarTLSMu.Lock()
		jafarFleetMu.Lock()
		if jafarFleetSrv != nil {
			_ = jafarFleetSrv.Close()
			jafarFleetSrv = nil
			jafarFleetListenAddr = ""
		}
		jafarFleetTokenCache = ""
		jafarFleetMu.Unlock()
		configDir = oldCfg
		jafarDir, jafarDataDir, jafarUnitPath, jafarTLSDropIn = oldDir, oldData, oldUnit, oldDrop
		jafarFleetSocketPath = oldSock
		jafarSystemctlHook, jafarSystemctlActive, jafarRunInstaller = oldSys, oldAct, oldInst
		jafarUpgradeDelay = oldDelay
		jafarBundleChecksums = oldSums
		jafarTLSMu.Unlock()
	})
	return tmp
}

func TestJafar_LifecycleInstallVerifyAndUninstall(t *testing.T) {
	setupHermeticJafarEnv(t)
	bundlePath, sum := makeFakeJafarBundle(t)

	// 1. Wrong SHA-256 must be refused.
	jafarBundleChecksums["linux/"+runtime.GOARCH] = strings.Repeat("0", 64)
	if _, err := installJafarFromFile(bundlePath, runtime.GOARCH, "test"); err == nil {
		t.Fatal("expected SHA-256 mismatch to be refused")
	}
	if jafarInstalled() {
		t.Fatal("jafar should not be installed after checksum failure")
	}

	// 2. Valid SHA-256 installs cleanly, creates dedicated SSO key & fleet token.
	jafarBundleChecksums["linux/"+runtime.GOARCH] = sum
	req := httptest.NewRequest("POST", "/api/jafar", strings.NewReader(`{"action":"install","file":"`+bundlePath+`"}`))
	rr := httptest.NewRecorder()
	handleJafarPost(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("install failed (%d): %s", rr.Code, rr.Body.String())
	}
	if !jafarInstalled() {
		t.Fatal("expected jafarInstalled() == true")
	}
	if _, err := os.Stat(jafarSSOKeyPath()); err != nil {
		t.Fatalf("expected dedicated jafar-sso.key: %v", err)
	}
	if _, err := os.Stat(jafarIssuerPubPath()); err != nil {
		t.Fatalf("expected hashem-issuer.pub: %v", err)
	}
	if _, err := os.Stat(jafarFleetTokenPath()); err != nil {
		t.Fatalf("expected fleet.token: %v", err)
	}

	// 3. status.json schema 1 + stale detection.
	now := time.Now().Unix()
	statusJSON, _ := json.Marshal(JafarHealth{
		Schema:       1,
		GeneratedAt:  now,
		JafarVersion: "0.1.0",
		Interval:     600,
		ServersReady: 5,
		ServersTotal: 5,
		TopSNIs: []JafarTopSNI{
			{Domain: "www.hetzner.com", Grade: "A", LatencyMs: 74, PairsOK: 6, PairsTotal: 6},
		},
	})
	_ = os.WriteFile(jafarStatusPath(), statusJSON, 0644)
	h := readJafarHealth(time.Unix(now+60, 0))
	if h == nil || h.Stale || len(h.TopSNIs) != 1 || h.TopSNIs[0].Domain != "www.hetzner.com" {
		t.Fatalf("unexpected fresh health: %+v", h)
	}
	hStale := readJafarHealth(time.Unix(now+3600, 0))
	if hStale == nil || !hStale.Stale {
		t.Fatalf("expected stale=true after 1h")
	}

	// 4. Uninstall keep-data preserves jafarDataDir; purge removes it.
	rrUn := httptest.NewRecorder()
	handleJafarPost(rrUn, httptest.NewRequest("POST", "/api/jafar", strings.NewReader(`{"action":"uninstall","purge":false}`)))
	if rrUn.Code != http.StatusOK || jafarInstalled() {
		t.Fatalf("uninstall keep-data failed: code=%d installed=%v", rrUn.Code, jafarInstalled())
	}
	if _, err := os.Stat(jafarDataDir); err != nil {
		t.Fatalf("keep-data uninstall removed data dir: %v", err)
	}
}

func TestJafar_NodeRoleRefusesLocalInstall(t *testing.T) {
	setupHermeticJafarEnv(t)
	_ = os.MkdirAll(configDir, 0700)
	_ = writeFile0600(nodeSelfPath(), []byte(`{"role":"node","central":"https://central.example:7443"}`))

	st := GetJafarStatus()
	if !st.IsNode || st.CentralURL != "https://central.example:7443" {
		t.Fatalf("expected IsNode=true with CentralURL, got %+v", st)
	}
	rr := httptest.NewRecorder()
	handleJafarPost(rr, httptest.NewRequest("POST", "/api/jafar", strings.NewReader(`{"action":"install"}`)))
	if rr.Code != http.StatusConflict {
		t.Fatalf("expected 409 E-JAFAR-07 on node install, got %d: %s", rr.Code, rr.Body.String())
	}
}

func TestJafar_PinnedChecksumsValid(t *testing.T) {
	const emptySHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	amd64, ok1 := jafarBundleChecksums["linux/amd64"]
	arm64, ok2 := jafarBundleChecksums["linux/arm64"]
	if !ok1 || !ok2 {
		t.Fatalf("missing required linux/amd64 or linux/arm64 checksum")
	}
	for arch, sum := range map[string]string{"linux/amd64": amd64, "linux/arm64": arm64} {
		if len(sum) != 64 {
			t.Fatalf("%s checksum length %d != 64", arch, len(sum))
		}
		for _, ch := range sum {
			if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
				t.Fatalf("%s checksum %q is not lowercase hex", arch, sum)
			}
		}
		if sum == emptySHA256 {
			t.Fatalf("%s checksum must not be the empty-file SHA-256", arch)
		}
	}
	if amd64 == arm64 {
		t.Fatalf("linux/amd64 and linux/arm64 must not share the same checksum (%s)", amd64)
	}
}
