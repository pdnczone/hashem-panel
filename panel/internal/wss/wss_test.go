package wss

import (
	"net/http/httptest"
	"os"
	"testing"
)

// useConfigDir points the carrier at a throw-away config directory (and no
// peer, no certificate) for one test, and puts the old wiring back after it.
func useConfigDir(t *testing.T, dir string) {
	t.Helper()
	old := deps
	deps = Deps{
		ConfigDir:   func() string { return dir },
		LocalRole:   func() string { return "" },
		PeerIP:      func() string { return "" },
		TLSCertFile: func() string { return dir + "/server.crt" },
		TLSKeyFile:  func() string { return dir + "/server.key" },
	}
	t.Cleanup(func() { deps = old })
}

func TestWSSConfigDefaultsAndLoadSave(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "hashem_wss_test_*")
	if err != nil {
		t.Fatalf("MkdirTemp failed: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	useConfigDir(t, tmpDir)

	cfg := defaultWSSConfig()
	if cfg.ListenPort != 8443 {
		t.Errorf("expected default listen port 8443, got %d", cfg.ListenPort)
	}
	if cfg.LocalBridgeUDP != 19998 {
		t.Errorf("expected default local bridge UDP 19998, got %d", cfg.LocalBridgeUDP)
	}

	cfg.ListenPort = 9443
	cfg.SNI = "cdn.example.com"
	if err := Save(cfg); err != nil {
		t.Fatalf("Save failed: %v", err)
	}

	loaded := Load()
	if loaded.ListenPort != 9443 {
		t.Errorf("expected loaded port 9443, got %d", loaded.ListenPort)
	}
	if loaded.SNI != "cdn.example.com" {
		t.Errorf("expected SNI 'cdn.example.com', got '%s'", loaded.SNI)
	}
}

func TestSelfSignedCertGeneration(t *testing.T) {
	cert, err := GenerateSelfSignedCert("speedtest.net")
	if err != nil {
		t.Fatalf("GenerateSelfSignedCert failed: %v", err)
	}
	if len(cert.Certificate) == 0 {
		t.Errorf("expected at least one certificate in chain")
	}
	if cert.PrivateKey == nil {
		t.Errorf("expected private key to be generated")
	}
}

func TestWSSCarrierStartStop(t *testing.T) {
	useConfigDir(t, t.TempDir())
	cfg := defaultWSSConfig()
	cfg.Enabled = true

	if err := Start(cfg); err != nil {
		t.Fatalf("Start failed: %v", err)
	}

	st := GetStatus()
	if !st.Running {
		t.Errorf("expected WSS carrier to be reported as running")
	}

	if err := Stop(); err != nil {
		t.Fatalf("Stop failed: %v", err)
	}

	st = GetStatus()
	if st.Running {
		t.Errorf("expected WSS carrier to be stopped")
	}
}

// M-02: browser-originated WebSocket upgrades to the carrier must be refused.
func TestWSSOriginPolicy(t *testing.T) {
	r := httptest.NewRequest("GET", "/tunnel-stream", nil)
	if !OriginAllowed(r) {
		t.Fatal("non-browser client (no Origin) must be allowed")
	}
	r.Header.Set("Origin", "https://evil.example")
	if OriginAllowed(r) {
		t.Fatal("cross-site browser Origin must be rejected")
	}
	if !TokenEqual("abc", "abc") || TokenEqual("abc", "abd") || TokenEqual("", "abc") {
		t.Fatal("token compare wrong")
	}
}
