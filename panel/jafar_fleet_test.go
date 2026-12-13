package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestJafar_FleetAuthAndSSESnapshotResync(t *testing.T) {
	setupHermeticJafarEnv(t)
	tok, err := rotateJafarFleetToken()
	if err != nil {
		t.Fatal(err)
	}
	mux := newJafarFleetMux()

	// Missing / wrong token rejected with 401.
	rrUnauth := httptest.NewRecorder()
	mux.ServeHTTP(rrUnauth, httptest.NewRequest("GET", "/api/jafar/fleet", nil))
	if rrUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rrUnauth.Code)
	}

	// Valid bearer token returns fleet snapshot (standalone mode with 2 peers).
	_ = os.MkdirAll(configDir, 0700)
	_ = os.WriteFile(peersFile(), []byte(`{"peers":[
		{"id":1,"name":"hetzner-de","remote_pub":"95.216.144.81","engine":"frp","carrier":"direct","ports":[443]},
		{"id":2,"name":"vultr-nl","remote_pub":"45.76.42.19","engine":"backhaul","carrier":"wss","ports":[2053]}
	]}`), 0600)

	req := httptest.NewRequest("GET", "/api/jafar/fleet", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rr.Code, rr.Body.String())
	}
	var snap JafarFleetSnapshot
	if err := json.Unmarshal(rr.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.Mode != "standalone" || len(snap.Servers) < 3 || len(snap.Tunnels) < 2 {
		t.Fatalf("expected standalone fleet with 2 peers, got mode=%s servers=%d tunnels=%d",
			snap.Mode, len(snap.Servers), len(snap.Tunnels))
	}

	// SSE: sends full snapshot on connect AND on Last-Event-ID gap.
	sseReq := httptest.NewRequest("GET", "/api/jafar/fleet/events?once=1", nil)
	sseReq.Header.Set("Authorization", "Bearer "+tok)
	sseRR := httptest.NewRecorder()
	mux.ServeHTTP(sseRR, sseReq)
	if !strings.Contains(sseRR.Body.String(), "event: snapshot") {
		t.Fatalf("expected initial snapshot event, got: %s", sseRR.Body.String())
	}

	// Emit an event and request with a gap Last-Event-ID (999999 -> snapshot resync).
	emitJafarFleetEvent("node.added", map[string]any{"id": 9})
	gapReq := httptest.NewRequest("GET", "/api/jafar/fleet/events?once=1", nil)
	gapReq.Header.Set("Authorization", "Bearer "+tok)
	gapReq.Header.Set("Last-Event-ID", "999999")
	gapRR := httptest.NewRecorder()
	mux.ServeHTTP(gapRR, gapReq)
	if !strings.Contains(gapRR.Body.String(), "event: snapshot") {
		t.Fatalf("expected full snapshot resync on gap, got: %s", gapRR.Body.String())
	}
}

func TestJafar_XrayApplyForeignCheckRollbackAndViewer(t *testing.T) {
	setupHermeticJafarEnv(t)
	_ = os.MkdirAll(configDir, 0700)

	// Seed one Xray Reality link and two sold customers using that foreign IP.
	xrayMu.Lock()
	_ = saveXrayState(xrayState{
		Links: []XrayLink{{
			ID:         1,
			Name:       "xray-eu-01",
			Mode:       "reverse",
			Side:       "iran",
			Remote:     "95.216.144.81",
			TunnelPort: 443,
			Ports:      []int{2053},
			Profile:    XrayProfile{Security: "reality", SNI: "www.samsung.com", Target: "www.samsung.com:443"},
		}},
	})
	xrayMu.Unlock()
	_ = os.WriteFile(filepath.Join(configDir, "customers.json"), []byte(`{
		"customers":[
			{"foreign_ip":"95.216.144.81","status":"active"},
			{"foreign_ip":"95.216.144.81","status":"active"}
		]
	}`), 0600)

	oldCheck, oldVerify, oldSync, oldTO := jafarCheckForeignSNI, jafarVerifyTunnelHealth, jafarSyncForeignXraySNI, jafarApplyVerifyTimeout
	t.Cleanup(func() {
		jafarCheckForeignSNI, jafarVerifyTunnelHealth, jafarSyncForeignXraySNI, jafarApplyVerifyTimeout = oldCheck, oldVerify, oldSync, oldTO
	})
	jafarApplyVerifyTimeout = 50 * time.Millisecond
	jafarSyncForeignXraySNI = func(ctx context.Context, link XrayLink) error { return nil }

	// 1. Viewer is read-only and rejected.
	vReq := httptest.NewRequest("POST", "/api/jafar/xray/apply", strings.NewReader(`{"link_id":1,"new_sni":"www.hetzner.com"}`))
	vReq.Header.Set("X-Hashem-Role", "viewer")
	vRR := httptest.NewRecorder()
	handleJafarXrayApply(vRR, vReq)
	if vRR.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected viewer rejection (422), got %d", vRR.Code)
	}

	// 2. Foreign-side REALITY check failure blocks Apply with exact reason.
	jafarCheckForeignSNI = func(ctx context.Context, link XrayLink, newSNI string) JafarForeignCheckResult {
		return JafarForeignCheckResult{OK: false, Reason: "certificate hostname mismatch on foreign server"}
	}
	bRR := httptest.NewRecorder()
	handleJafarXrayApply(bRR, httptest.NewRequest("POST", "/api/jafar/xray/apply", strings.NewReader(`{"link_id":1,"new_sni":"bad.example.com"}`)))
	if bRR.Code != http.StatusUnprocessableEntity || !strings.Contains(bRR.Body.String(), "certificate hostname mismatch") {
		t.Fatalf("expected blocked apply with reason, got %d: %s", bRR.Code, bRR.Body.String())
	}

	// 3. Dry-run returns affected customer count = 2 and all 3 REALITY fields.
	jafarCheckForeignSNI = func(ctx context.Context, link XrayLink, newSNI string) JafarForeignCheckResult {
		return JafarForeignCheckResult{OK: true, TLS13: true, X25519: true, H2: true, CertValid: true}
	}
	dRR := httptest.NewRecorder()
	handleJafarXrayApply(dRR, httptest.NewRequest("POST", "/api/jafar/xray/apply", strings.NewReader(`{"link_id":1,"new_sni":"www.hetzner.com","dry_run":true}`)))
	if dRR.Code != http.StatusOK || !strings.Contains(dRR.Body.String(), `"affected_customers":2`) {
		t.Fatalf("expected dry-run with affected_customers=2, got %d: %s", dRR.Code, dRR.Body.String())
	}

	// 4. Failed health check triggers automatic rollback of both SNI and Target.
	jafarVerifyTunnelHealth = func(ctx context.Context, link XrayLink) bool { return false }
	rbRR := httptest.NewRecorder()
	handleJafarXrayApply(rbRR, httptest.NewRequest("POST", "/api/jafar/xray/apply", strings.NewReader(`{"link_id":1,"new_sni":"www.hetzner.com"}`)))
	if !strings.Contains(rbRR.Body.String(), `"rolled_back":true`) {
		t.Fatalf("expected rollback, got: %s", rbRR.Body.String())
	}
	xrayMu.Lock()
	afterRB := loadXrayState().Links[0].Profile
	xrayMu.Unlock()
	if afterRB.SNI != "www.samsung.com" || afterRB.Target != "www.samsung.com:443" {
		t.Fatalf("expected SNI+Target reverted, got %+v", afterRB)
	}

	// 5. Healthy apply updates both SNI and Target and records via_jafar.
	jafarVerifyTunnelHealth = func(ctx context.Context, link XrayLink) bool { return true }
	okRR := httptest.NewRecorder()
	handleJafarXrayApply(okRR, httptest.NewRequest("POST", "/api/jafar/xray/apply", strings.NewReader(`{"link_id":1,"new_sni":"www.hetzner.com"}`)))
	if okRR.Code != http.StatusOK || !strings.Contains(okRR.Body.String(), `"audit_tag":"via_jafar"`) {
		t.Fatalf("expected successful apply, got %d: %s", okRR.Code, okRR.Body.String())
	}
	xrayMu.Lock()
	afterOK := loadXrayState().Links[0].Profile
	xrayMu.Unlock()
	if afterOK.SNI != "www.hetzner.com" || afterOK.Target != "www.hetzner.com:443" {
		t.Fatalf("expected both SNI and Target updated, got %+v", afterOK)
	}
}
