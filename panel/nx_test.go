package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// The served manifest is the repository's nx-addon.json, byte for byte, and
// the NX routes answer under the base path without a panel login.
func TestNXRoutes(t *testing.T) {
	repo, err := os.ReadFile("../nx-addon.json")
	if err != nil || !bytes.Equal(repo, nxManifest) {
		t.Fatalf("panel/nx-addon.json differs from the repository's nx-addon.json (%v)", err)
	}
	old := configDir
	configDir = t.TempDir()
	t.Cleanup(func() { configDir = old; ResetAllLockouts() })
	mux := http.NewServeMux()
	nxMount(mux, "/b4se")

	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/b4se/.well-known/nx-addon.json", nil))
	if rr.Code != 200 || !bytes.Equal(rr.Body.Bytes(), nxManifest) {
		t.Fatalf("manifest = %d", rr.Code)
	}
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/b4se/nx/setup", strings.NewReader(`{"claimCode":"NOPE","panel":{"url":"https://nx"}}`)))
	if rr.Code != 403 || nxAddon.Registered() != nil {
		t.Fatalf("wrong claim = %d", rr.Code)
	}
	code, _ := nxAddon.ClaimCode()
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/b4se/nx/setup", strings.NewReader(`{"claimCode":"`+code+`","panel":{"url":"https://nx"}}`)))
	if rr.Code != 204 || nxAddon.Registered() == nil {
		t.Fatalf("setup = %d %s", rr.Code, rr.Body)
	}
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/b4se/nx/events", strings.NewReader(`{}`)))
	if rr.Code != 503 { // registered without a webhook: nothing to verify against
		t.Fatalf("events without a subscription = %d", rr.Code)
	}

	// the panel's own view: linked, then unlinked with a fresh claim code
	rr = httptest.NewRecorder()
	handleNXGet(rr, httptest.NewRequest(http.MethodGet, "/api/nx", nil))
	if !strings.Contains(rr.Body.String(), `"registered":true`) || strings.Contains(rr.Body.String(), "claim_code") {
		t.Fatalf("GET /api/nx linked = %s", rr.Body)
	}
	rr = httptest.NewRecorder()
	handleNXForget(rr, httptest.NewRequest(http.MethodPost, "/api/nx/forget", nil))
	if rr.Code != 200 || nxAddon.Registered() != nil {
		t.Fatalf("forget = %d %s", rr.Code, rr.Body)
	}
	rr = httptest.NewRecorder()
	handleNXGet(rr, httptest.NewRequest(http.MethodGet, "/api/nx", nil))
	if !strings.Contains(rr.Body.String(), `"registered":false`) || !strings.Contains(rr.Body.String(), "claim_code") {
		t.Fatalf("GET /api/nx unlinked = %s", rr.Body)
	}
}
