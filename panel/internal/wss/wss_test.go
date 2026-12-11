package wss

import (
	"net/http/httptest"
	"os"
	"strings"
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

// A wss_carrier.json written by an earlier release (these keys, exactly) must
// load into the same values after an update, and saving must write the same keys.
func TestLoadReadsFileFromEarlierRelease(t *testing.T) {
	dir := t.TempDir()
	useConfigDir(t, dir)
	old := `{"enabled":true,"role":"client","listen_port":2096,"remote_addr":"203.0.113.9:2096",` +
		`"local_bridge_udp":19998,"auth_token":"tok","use_tls":true,"sni":"cdn.example.com","insecure_tls":false}`
	if err := os.WriteFile(dir+"/wss_carrier.json", []byte(old), 0600); err != nil {
		t.Fatal(err)
	}
	c := Load()
	want := Config{Enabled: true, Role: "client", ListenPort: 2096, RemoteAddr: "203.0.113.9:2096",
		LocalBridgeUDP: 19998, AuthToken: "tok", UseTLS: true, SNI: "cdn.example.com", InsecureTLS: false}
	if c != want {
		t.Fatalf("loaded %+v, want %+v", c, want)
	}
	if err := Save(c); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(dir + "/wss_carrier.json")
	for _, k := range []string{"enabled", "role", "listen_port", "remote_addr", "local_bridge_udp", "auth_token", "use_tls", "sni", "insecure_tls"} {
		if !strings.Contains(string(b), `"`+k+`"`) {
			t.Errorf("saved file lost key %q: %s", k, b)
		}
	}
}
