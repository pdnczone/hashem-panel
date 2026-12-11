package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// fetchEnv: a license on disk, a service at a local URL, relay hooks that never leave the process.
func fetchEnv(t *testing.T, state string) (e *statusEnv, hits *[]map[string]string, srv *httptest.Server) {
	t.Helper()
	e = newStatusEnv(t)
	oldCfgLoaded, oldURLs, oldTun, oldVia, oldKey := cfgLoaded.Load(), licenseStatusURLs, licenseRelayTunnels, licenseViaTunnel, cfg.LicenseKey
	cfgLoaded.Store(false)
	t.Cleanup(func() {
		cfg.LicenseKey = oldKey
		cfgLoaded.Store(oldCfgLoaded)
		licenseStatusURLs, licenseRelayTunnels, licenseViaTunnel = oldURLs, oldTun, oldVia
		_ = os.Remove("/etc/hashem/license.key")
		activeLicenseMu.Lock()
		activeLicense = nil
		licenseCheckedAt = time.Now()
		activeLicenseMu.Unlock()
	})
	if err := os.WriteFile(filepath.Join(configDir, "license.key"), []byte(e.token), 0600); err != nil {
		t.Fatal(err)
	}
	loadLicenseFromDisk()
	h := []map[string]string{}
	hits = &h
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var m map[string]string
		_ = json.Unmarshal(b, &m)
		*hits = append(*hits, m)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(e.good(state))
	}))
	t.Cleanup(srv.Close)
	licenseStatusURLs = []string{srv.URL + "/v1/status"}
	licenseRelayTunnels = func() []swapTunnel { return nil }
	return e, hits, srv
}

func TestFetchSendsOnlyKeyMachineVersionAndAppliesTheAnswer(t *testing.T) {
	e, hits, _ := fetchEnv(t, "revoked")
	if !HasFeature("cluster") {
		t.Fatal("license must be active first")
	}
	if err := licenseStatusRefresh(); err != nil {
		t.Fatal(err)
	}
	if len(*hits) != 1 {
		t.Fatalf("want one request, got %d", len(*hits))
	}
	m := (*hits)[0]
	if len(m) != 3 || m["token"] != e.token || m["machine_hash"] != getMachineHash() || m["version"] != panelVersion {
		t.Errorf("request must carry exactly token, machine_hash, version: %v", m)
	}
	if HasFeature("cluster") {
		t.Error("the revoked answer must take effect at once")
	}
}

func TestFetchSendsOnlyAnAnonymousPingWithoutALicense(t *testing.T) {
	_, hits, srv := fetchEnv(t, "ok")
	_ = os.Remove(filepath.Join(configDir, "license.key"))
	_ = os.Remove("/etc/hashem/license.key") // the one fetchEnv's own load wrote
	cfg.LicenseKey = ""
	if currentLicenseToken() != "" {
		t.Skip("a real license is installed on this machine")
	}
	oldPing, oldSnap := licensePingURLs, snapPtr.Load()
	licensePingURLs = []string{srv.URL + "/v1/ping"}
	snapPtr.Store(&HubSnapshot{}) // a server not set up yet still counts as an install
	t.Cleanup(func() { licensePingURLs = oldPing; snapPtr.Store(oldSnap) })
	if err := licenseStatusRefresh(); err != nil {
		t.Fatal(err)
	}
	if len(*hits) != 1 {
		t.Fatalf("a free server must send exactly one ping, got %d", len(*hits))
	}
	m := (*hits)[0]
	if len(m) != 2 || m["machine_hash"] != getMachineHash() || m["version"] != panelVersion {
		t.Errorf("a free server's ping must carry only machine_hash and version, no token, no name: %v", m)
	}
}

func TestFetchPingNeverRetriesOrUsesTunnels(t *testing.T) {
	oldPing, oldTun := licensePingURLs, licenseRelayTunnels
	t.Cleanup(func() { licensePingURLs, licenseRelayTunnels = oldPing, oldTun })
	licensePingURLs = []string{"http://127.0.0.1:1/v1/ping"} // nothing listens here
	relayed := false
	licenseRelayTunnels = func() []swapTunnel { relayed = true; return nil }
	licensePingRefresh() // must not panic, retry or touch the tunnels
	if relayed {
		t.Error("a free server's ping must never go through the tunnels")
	}
}

func TestFetchForeignServerSendsNoPing(t *testing.T) {
	_, hits, srv := fetchEnv(t, "ok")
	oldPing, oldSnap := licensePingURLs, snapPtr.Load()
	t.Cleanup(func() { licensePingURLs = oldPing; snapPtr.Store(oldSnap) })
	licensePingURLs = []string{srv.URL + "/v1/ping"}
	for _, r := range []string{"foreign (client)", "foreign (backhaul)"} {
		snapPtr.Store(&HubSnapshot{Local: tunnelStatus{Role: r}})
		licensePingRefresh()
	}
	if len(*hits) != 0 {
		t.Fatalf("a foreign server must not be counted as a free install, got %d pings", len(*hits))
	}
}

func TestFetchFallsBackToTunnelsAndChecksTheAnswer(t *testing.T) {
	e, hits, srv := fetchEnv(t, "revoked")
	srv.Close() // direct path is dead
	var via []int
	licenseRelayTunnels = func() []swapTunnel { return []swapTunnel{{ID: 0, Main: true}, {ID: 4}} }
	licenseViaTunnel = func(tn swapTunnel, endpoint string, body []byte) ([]byte, error) {
		via = append(via, tn.ID)
		if tn.ID == 0 {
			return nil, errors.New("tunnel down")
		}
		return e.good("revoked"), nil
	}
	if err := licenseStatusRefresh(); err != nil {
		t.Fatal(err)
	}
	if len(via) != 2 || via[0] != 0 || via[1] != 4 {
		t.Errorf("must try the main tunnel, then the next: %v", via)
	}
	if HasFeature("cluster") {
		t.Error("an answer that came through a tunnel must apply")
	}
	_ = hits
	// a relay that returns something forged changes nothing
	if _, err := acceptLicenseStatus(e.good("ok"), e.token); err != nil { // restore for the next half
		t.Fatal(err)
	}
	licenseViaTunnel = func(swapTunnel, string, []byte) ([]byte, error) { return []byte(`{"reply":"x"}`), nil }
	if err := licenseStatusRefresh(); err == nil {
		t.Error("a forged relay answer must be reported as a failure")
	}
	if !HasFeature("cluster") {
		t.Error("a forged relay answer must not change the license")
	}
}

func TestRelayAllowsTheLicenseHostsOnlyOn443(t *testing.T) {
	for _, h := range []string{"pdnczone.com", "pdnczone.ir", "api.telegram.org"} {
		if !egressAllow(h, 443) || egressAllow(h, 80) {
			t.Errorf("%s: 443 only", h)
		}
	}
	if egressAllow("example.com", 443) || egressAllow("evil.pdnczone.com", 443) {
		t.Error("nothing else may be relayed")
	}
}

// Only "no answer from the service" sends the key through the tunnels: not its 503, not a JSON
// answer we cannot use; but a block page (HTML, even with status 200) does.
func TestFetchUsesTunnelsOnlyWhenTheServiceDidNotAnswer(t *testing.T) {
	_, _, srv := fetchEnv(t, "ok")
	relayed := 0
	licenseRelayTunnels = func() []swapTunnel { return []swapTunnel{{ID: 0, Main: true}} }
	licenseViaTunnel = func(swapTunnel, string, []byte) ([]byte, error) { relayed++; return nil, errors.New("down") }
	answer := func(status int, ctype, body string) {
		srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", ctype)
			w.WriteHeader(status)
			_, _ = io.WriteString(w, body)
		})
	}
	answer(503, "application/json", `{"error":"not configured"}`)
	if err := licenseStatusRefresh(); err != nil || relayed != 0 {
		t.Errorf("503 from the service: err=%v relayed=%d (want nil, 0)", err, relayed)
	}
	answer(200, "application/json", `{"cert":"x"}`)
	if err := licenseStatusRefresh(); err != nil || relayed != 0 {
		t.Errorf("an unusable JSON answer: err=%v relayed=%d (want nil, 0)", err, relayed)
	}
	answer(200, "text/html", "<html>blocked</html>")
	if err := licenseStatusRefresh(); err == nil || relayed != 1 {
		t.Errorf("a block page must fall through to the tunnels: err=%v relayed=%d", err, relayed)
	}
}
