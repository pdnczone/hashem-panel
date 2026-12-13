package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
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

func TestAppConnect_PairSignReplayRevokeAndLockout(t *testing.T) {
	setupHermeticJafarEnv(t)
	appConnMu.Lock()
	appPairCodes = nil
	appWrongAttempts = 0
	appLockedUntil = time.Time{}
	appConnMu.Unlock()

	// 1. Mint a 5-min single-use pairing code.
	rrCode := httptest.NewRecorder()
	handleAppsPairCode(rrCode, httptest.NewRequest("POST", "/api/apps/pair-code", strings.NewReader(`{"role":"admin"}`)))
	if rrCode.Code != http.StatusOK {
		t.Fatalf("pair-code failed: %d %s", rrCode.Code, rrCode.Body.String())
	}
	var codeRes struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rrCode.Body.Bytes(), &codeRes)
	if !strings.HasPrefix(codeRes.Code, "hpair_") {
		t.Fatalf("unexpected pairing code: %q", codeRes.Code)
	}

	// 2. Pair a Jafar desktop device with its Ed25519 public key.
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	pairBody, _ := json.Marshal(map[string]string{
		"code":        codeRes.Code,
		"device_name": "MacBook-Air-M3",
		"os":          "macos/arm64",
		"public_key":  base64.StdEncoding.EncodeToString(pub),
	})
	rrPair := httptest.NewRecorder()
	handleAppsPair(rrPair, httptest.NewRequest("POST", "/api/apps/pair", bytes.NewReader(pairBody)))
	if rrPair.Code != http.StatusOK {
		t.Fatalf("pair failed: %d %s", rrPair.Code, rrPair.Body.String())
	}
	var pairRes struct {
		DeviceID string `json:"device_id"`
		Role     string `json:"role"`
	}
	_ = json.Unmarshal(rrPair.Body.Bytes(), &pairRes)
	if pairRes.DeviceID == "" || pairRes.Role != "admin" {
		t.Fatalf("unexpected pair response: %+v", pairRes)
	}

	// 3. Signed request to /api/app/fleet succeeds; replayed nonce fails; revoked device fails.
	handler := requireAppSigned(handleJafarFleetGet)
	now := time.Now().Unix()

	req1 := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(req1, pairRes.DeviceID, priv, nil, now, "nonce-1")
	rr1 := httptest.NewRecorder()
	handler(rr1, req1)
	if rr1.Code != http.StatusOK || !strings.Contains(rr1.Body.String(), `"servers"`) {
		t.Fatalf("signed fleet request failed: %d %s", rr1.Code, rr1.Body.String())
	}

	// Replay same nonce -> rejected
	reqReplay := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(reqReplay, pairRes.DeviceID, priv, nil, now, "nonce-1")
	rrReplay := httptest.NewRecorder()
	handler(rrReplay, reqReplay)
	if rrReplay.Code == http.StatusOK {
		t.Fatal("expected replay nonce to be rejected")
	}

	// Revoke device -> immediately rejected on next signed request
	rrRev := httptest.NewRecorder()
	handleAppsRevoke(rrRev, httptest.NewRequest("POST", "/api/apps/revoke", strings.NewReader(`{"id":"`+pairRes.DeviceID+`"}`)))
	if rrRev.Code != http.StatusOK {
		t.Fatalf("revoke failed: %d %s", rrRev.Code, rrRev.Body.String())
	}
	reqAfter := httptest.NewRequest("GET", "/api/app/fleet", nil)
	signAppRequest(reqAfter, pairRes.DeviceID, priv, nil, now, "nonce-2")
	rrAfter := httptest.NewRecorder()
	handler(rrAfter, reqAfter)
	if rrAfter.Code == http.StatusOK {
		t.Fatal("expected revoked device to be rejected")
	}

	// 4. 5 wrong pairing codes lock pairing for 15 minutes.
	badBody, _ := json.Marshal(map[string]string{
		"code":       "hpair_WRONG-CODE",
		"public_key": base64.StdEncoding.EncodeToString(pub),
	})
	for i := 0; i < 5; i++ {
		rrBad := httptest.NewRecorder()
		handleAppsPair(rrBad, httptest.NewRequest("POST", "/api/apps/pair", bytes.NewReader(badBody)))
		if i == 4 && rrBad.Code != http.StatusTooManyRequests {
			t.Fatalf("expected 429 lockout on 5th wrong code, got %d: %s", rrBad.Code, rrBad.Body.String())
		}
	}
}
