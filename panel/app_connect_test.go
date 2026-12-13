package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func signAppRequest(req *http.Request, devID string, priv ed25519.PrivateKey, body []byte, ts int64, nonce string) {
	sum := sha256.Sum256(body)
	msg := fmt.Sprintf("%s\n%s\n%s\n%d\n%s", req.Method, req.URL.Path, hex.EncodeToString(sum[:]), ts, nonce)
	sig := ed25519.Sign(priv, []byte(msg))
	req.Header.Set("X-App-Device", devID)
	req.Header.Set("X-App-Timestamp", strconv.FormatInt(ts, 10))
	req.Header.Set("X-App-Nonce", nonce)
	req.Header.Set("X-App-Signature", base64.StdEncoding.EncodeToString(sig))
}

func TestAppConnect_LeafDERFingerprint(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(42),
		Subject:      pkix.Name{CommonName: "test.hashem.local"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	got, err := pemLeafCertFingerprint(pemBytes)
	if err != nil {
		t.Fatalf("pemLeafCertFingerprint failed: %v", err)
	}
	want := certDERFingerprint(der)
	if got != want {
		t.Fatalf("fingerprint mismatch: got %q, want %q", got, want)
	}
	if !strings.HasPrefix(got, "SHA256:") || len(strings.Split(strings.TrimPrefix(got, "SHA256:"), ":")) != 32 {
		t.Fatalf("unexpected fingerprint format: %q", got)
	}
	// Must NOT equal SHA256 of raw PEM bytes
	rawSum := sha256.Sum256(pemBytes)
	if strings.Contains(got, strings.ToUpper(hex.EncodeToString(rawSum[:4]))) {
		t.Fatalf("fingerprint must hash DER, not PEM bytes")
	}
}

func TestAppConnect_PairHMACSignReplaySkewRevokeLockoutAndSSE(t *testing.T) {
	setupHermeticJafarEnv(t)
	appConnMu.Lock()
	appPairCodes = nil
	appWrongAttempts = 0
	appLockedUntil = time.Time{}
	appConnMu.Unlock()

	// 1. Enable HTTPS for apps -> issues IP cert and returns DER fingerprint.
	rrTLS := httptest.NewRecorder()
	handleAppsEnableHTTPS(rrTLS, httptest.NewRequest("POST", "/api/apps/enable-https", nil))
	if rrTLS.Code != http.StatusOK {
		t.Fatalf("enable-https failed: %d %s", rrTLS.Code, rrTLS.Body.String())
	}
	var tlsRes struct {
		TLSEnabled bool   `json:"tls_enabled"`
		CertFP     string `json:"cert_fp"`
		HTTPSURL   string `json:"https_url"`
	}
	_ = json.Unmarshal(rrTLS.Body.Bytes(), &tlsRes)
	if !tlsRes.TLSEnabled || !strings.HasPrefix(tlsRes.CertFP, "SHA256:") {
		t.Fatalf("unexpected enable-https response: %+v", tlsRes)
	}

	// 2. Mint a 5-min single-use pairing code.
	rrCode := httptest.NewRecorder()
	handleAppsPairCode(rrCode, httptest.NewRequest("POST", "/api/apps/pair-code", strings.NewReader(`{"role":"admin"}`)))
	if rrCode.Code != http.StatusOK {
		t.Fatalf("pair-code failed: %d %s", rrCode.Code, rrCode.Body.String())
	}
	var codeRes struct {
		Code   string `json:"code"`
		CertFP string `json:"cert_fp"`
	}
	_ = json.Unmarshal(rrCode.Body.Bytes(), &codeRes)
	if !strings.HasPrefix(codeRes.Code, "hpair_") || codeRes.CertFP != tlsRes.CertFP {
		t.Fatalf("unexpected pair-code response: %+v", codeRes)
	}

	// 3. HMAC computed with a DIFFERENT public key must be rejected (MITM key-swap defense).
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	attackerPub, _, _ := ed25519.GenerateKey(rand.Reader)
	pubB64 := base64.StdEncoding.EncodeToString(pub)
	attackerPubB64 := base64.StdEncoding.EncodeToString(attackerPub)

	swapBody, _ := json.Marshal(map[string]string{
		"code_hmac":   computePairClientHMAC(codeRes.Code, pubB64, codeRes.CertFP),
		"device_name": "Attacker",
		"os":          "linux/amd64",
		"public_key":  attackerPubB64, // swapped key!
	})
	rrSwap := httptest.NewRecorder()
	handleAppsPair(rrSwap, httptest.NewRequest("POST", "/api/apps/pair", bytes.NewReader(swapBody)))
	if rrSwap.Code == http.StatusOK {
		t.Fatal("expected key-swapped pair HMAC to be rejected")
	}

	// 4. Valid HMAC-bound pairing succeeds and returns verifiable server_hmac.
	pairBody, _ := json.Marshal(map[string]string{
		"code_hmac":   computePairClientHMAC(codeRes.Code, pubB64, codeRes.CertFP),
		"device_name": "MacBook-Air-M3",
		"os":          "macos/arm64",
		"public_key":  pubB64,
	})
	rrPair := httptest.NewRecorder()
	handleAppsPair(rrPair, httptest.NewRequest("POST", "/api/apps/pair", bytes.NewReader(pairBody)))
	if rrPair.Code != http.StatusOK {
		t.Fatalf("pair failed: %d %s", rrPair.Code, rrPair.Body.String())
	}
	var pairRes struct {
		DeviceID     string `json:"device_id"`
		Role         string `json:"role"`
		PanelVersion string `json:"panel_version"`
		ServerHMAC   string `json:"server_hmac"`
	}
	_ = json.Unmarshal(rrPair.Body.Bytes(), &pairRes)
	if pairRes.DeviceID == "" || pairRes.Role != "admin" {
		t.Fatalf("unexpected pair response: %+v", pairRes)
	}
	wantServerHMAC := computePairServerHMAC(codeRes.Code, pairRes.DeviceID, pairRes.PanelVersion)
	if pairRes.ServerHMAC != wantServerHMAC {
		t.Fatalf("server_hmac mismatch: got %q, want %q", pairRes.ServerHMAC, wantServerHMAC)
	}

	// 5. Signed requests: valid, bad signature, clock skew, replay nonce, audit actor.
	var gotActor, gotRole string
	handler := requireAppSigned(func(w http.ResponseWriter, r *http.Request) {
		gotActor = r.Header.Get("X-Hashem-Audit-Actor")
		gotRole = r.Header.Get("X-Hashem-Role")
		handleJafarFleetGet(w, r)
	})
	now := time.Now().Unix()

	req1 := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(req1, pairRes.DeviceID, priv, nil, now, "nonce-1")
	rr1 := httptest.NewRecorder()
	handler(rr1, req1)
	if rr1.Code != http.StatusOK || !strings.Contains(rr1.Body.String(), `"servers"`) {
		t.Fatalf("signed fleet request failed: %d %s", rr1.Code, rr1.Body.String())
	}
	if gotActor != "via_app:MacBook-Air-M3" || gotRole != "admin" {
		t.Fatalf("unexpected audit/role headers: actor=%q role=%q", gotActor, gotRole)
	}

	// Bad signature
	reqBadSig := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(reqBadSig, pairRes.DeviceID, priv, nil, now, "nonce-badsig")
	reqBadSig.Header.Set("X-App-Signature", base64.StdEncoding.EncodeToString(make([]byte, 64)))
	rrBadSig := httptest.NewRecorder()
	handler(rrBadSig, reqBadSig)
	if rrBadSig.Code == http.StatusOK {
		t.Fatal("expected bad signature to be rejected")
	}

	// Clock skew (>60s)
	reqSkew := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(reqSkew, pairRes.DeviceID, priv, nil, now-180, "nonce-skew")
	rrSkew := httptest.NewRecorder()
	handler(rrSkew, reqSkew)
	if rrSkew.Code == http.StatusOK {
		t.Fatal("expected clock skew > 60s to be rejected")
	}

	// Replay same nonce -> rejected
	reqReplay := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(reqReplay, pairRes.DeviceID, priv, nil, now, "nonce-1")
	rrReplay := httptest.NewRecorder()
	handler(rrReplay, reqReplay)
	if rrReplay.Code == http.StatusOK {
		t.Fatal("expected replay nonce to be rejected")
	}

	// 6. Open SSE stream closes immediately when device is revoked.
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	defer cancelSSE()
	sseReq := httptest.NewRequest("GET", "/api/app/fleet/events", nil).WithContext(sseCtx)
	signAppRequest(sseReq, pairRes.DeviceID, priv, nil, now, "nonce-sse")
	sseRR := httptest.NewRecorder()
	sseDone := make(chan struct{})
	go func() {
		defer close(sseDone)
		requireAppSigned(handleJafarFleetSSE)(sseRR, sseReq)
	}()
	time.Sleep(40 * time.Millisecond)

	rrRev := httptest.NewRecorder()
	handleAppsRevoke(rrRev, httptest.NewRequest("POST", "/api/apps/revoke", strings.NewReader(`{"id":"`+pairRes.DeviceID+`"}`)))
	if rrRev.Code != http.StatusOK {
		t.Fatalf("revoke failed: %d %s", rrRev.Code, rrRev.Body.String())
	}
	select {
	case <-sseDone:
		if !strings.Contains(sseRR.Body.String(), "event: revoked") {
			t.Fatalf("expected revoked SSE event, got: %s", sseRR.Body.String())
		}
	case <-time.After(1 * time.Second):
		t.Fatal("SSE stream did not close upon device revocation")
	}

	// Next signed request after revoke -> rejected
	reqAfter := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(reqAfter, pairRes.DeviceID, priv, nil, now, "nonce-2")
	rrAfter := httptest.NewRecorder()
	handler(rrAfter, reqAfter)
	if rrAfter.Code == http.StatusOK {
		t.Fatal("expected revoked device to be rejected")
	}

	// 7. 5 wrong pairing codes lock pairing for 15 minutes.
	badBody, _ := json.Marshal(map[string]string{
		"code_hmac":  computePairClientHMAC("hpair_WRONG-CODE", pubB64, codeRes.CertFP),
		"public_key": pubB64,
	})
	for i := 0; i < 5; i++ {
		rrBad := httptest.NewRecorder()
		handleAppsPair(rrBad, httptest.NewRequest("POST", "/api/apps/pair", bytes.NewReader(badBody)))
		if i == 4 && rrBad.Code != http.StatusTooManyRequests {
			t.Fatalf("expected 429 lockout on 5th wrong code, got %d: %s", rrBad.Code, rrBad.Body.String())
		}
	}
}

func TestAppConnect_RoleMappingViewerReadOnlyAndAdminControl(t *testing.T) {
	setupHermeticJafarEnv(t)
	appConnMu.Lock()
	appPairCodes = nil
	appWrongAttempts = 0
	appLockedUntil = time.Time{}
	appConnMu.Unlock()

	pairWithRole := func(role, name string) (string, ed25519.PrivateKey) {
		rrCode := httptest.NewRecorder()
		handleAppsPairCode(rrCode, httptest.NewRequest("POST", "/api/apps/pair-code", strings.NewReader(`{"role":"`+role+`"}`)))
		var cr struct {
			Code   string `json:"code"`
			CertFP string `json:"cert_fp"`
		}
		_ = json.Unmarshal(rrCode.Body.Bytes(), &cr)
		pub, priv, _ := ed25519.GenerateKey(rand.Reader)
		pubB64 := base64.StdEncoding.EncodeToString(pub)
		pb, _ := json.Marshal(map[string]string{
			"code_hmac":   computePairClientHMAC(cr.Code, pubB64, cr.CertFP),
			"device_name": name,
			"os":          "macos/arm64",
			"public_key":  pubB64,
		})
		rrP := httptest.NewRecorder()
		handleAppsPair(rrP, httptest.NewRequest("POST", "/api/apps/pair", bytes.NewReader(pb)))
		if rrP.Code != http.StatusOK {
			t.Fatalf("pair %s failed: %d %s", role, rrP.Code, rrP.Body.String())
		}
		var pr struct {
			DeviceID string `json:"device_id"`
		}
		_ = json.Unmarshal(rrP.Body.Bytes(), &pr)
		return pr.DeviceID, priv
	}

	adminID, adminPriv := pairWithRole("admin", "Admin-Mac")
	viewerID, viewerPriv := pairWithRole("viewer", "Viewer-Mac")

	protectedWrite := requireAuth(requireCSRF(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"ok": true, "actor": r.Header.Get("X-Hashem-Audit-Actor")})
	}))
	protectedRead := requireAuth(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"ok": true, "role": r.Header.Get("X-Hashem-Role")})
	})
	now := time.Now().Unix()

	// Viewer GET -> 200 OK
	reqVR := httptest.NewRequest("GET", "/api/status", nil)
	signAppRequest(reqVR, viewerID, viewerPriv, nil, now, "vr-1")
	rrVR := httptest.NewRecorder()
	protectedRead(rrVR, reqVR)
	if rrVR.Code != http.StatusOK {
		t.Fatalf("viewer GET failed: %d %s", rrVR.Code, rrVR.Body.String())
	}

	// Viewer POST -> 403 Forbidden
	body := []byte(`{"x":1}`)
	reqVW := httptest.NewRequest("POST", "/api/action", bytes.NewReader(body))
	signAppRequest(reqVW, viewerID, viewerPriv, body, now, "vw-1")
	rrVW := httptest.NewRecorder()
	protectedWrite(rrVW, reqVW)
	if rrVW.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer POST, got %d %s", rrVW.Code, rrVW.Body.String())
	}

	// Admin POST -> 200 OK with via_app:Admin-Mac audit actor
	reqAW := httptest.NewRequest("POST", "/api/action", bytes.NewReader(body))
	signAppRequest(reqAW, adminID, adminPriv, body, now, "aw-1")
	rrAW := httptest.NewRecorder()
	protectedWrite(rrAW, reqAW)
	if rrAW.Code != http.StatusOK || !strings.Contains(rrAW.Body.String(), `"via_app:Admin-Mac"`) {
		t.Fatalf("admin POST failed: %d %s", rrAW.Code, rrAW.Body.String())
	}
}
