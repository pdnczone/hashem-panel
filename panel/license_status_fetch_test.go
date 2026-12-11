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
	oldCfgLoaded, oldURLs, oldTun, oldVia := cfgLoaded.Load(), licenseStatusURLs, licenseRelayTunnels, licenseViaTunnel
	cfgLoaded.Store(false)
	t.Cleanup(func() {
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

func TestFetchSendsNothingWithoutALicense(t *testing.T) {
	_, hits, _ := fetchEnv(t, "ok")
	_ = os.Remove(filepath.Join(configDir, "license.key"))
	cfg.LicenseKey = ""
	if err := licenseStatusRefresh(); err != nil || len(*hits) != 0 {
		t.Fatalf("a free server must stay silent: err=%v requests=%d", err, len(*hits))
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
