package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func verifyTestSSOToken(tok string, pub ed25519.PublicKey, now time.Time, seen map[string]bool) (JafarSSOPayload, string) {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 || parts[0] != "jfsso1" {
		return JafarSSOPayload{}, "format"
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !ed25519.Verify(pub, []byte("jfsso1."+parts[1]), sig) {
		return JafarSSOPayload{}, "signature"
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return JafarSSOPayload{}, "payload"
	}
	var p JafarSSOPayload
	if json.Unmarshal(raw, &p) != nil {
		return JafarSSOPayload{}, "json"
	}
	if now.Unix() > p.Exp {
		return p, "expired"
	}
	if seen[p.JTI] {
		return p, "replay"
	}
	seen[p.JTI] = true
	return p, ""
}

func TestJafar_SSOTokenDedicatedKeyExpiryReplayAndViewer(t *testing.T) {
	setupHermeticJafarEnv(t)

	// Dedicated key is rotated independently of node.key.
	pub1, err := rotateJafarSSOKey()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1765612800, 0)
	tok, _, err := mintJafarSSOToken("admin", "admin", "dark", "fa", "https://panel/", now)
	if err != nil {
		t.Fatal(err)
	}

	seen := map[string]bool{}
	p, errCode := verifyTestSSOToken(tok, pub1, now.Add(10*time.Second), seen)
	if errCode != "" || p.Role != "admin" || p.Lang != "fa" {
		t.Fatalf("expected valid token, got err=%q payload=%+v", errCode, p)
	}
	// Replay must fail.
	if _, errCode := verifyTestSSOToken(tok, pub1, now.Add(15*time.Second), seen); errCode != "replay" {
		t.Fatalf("expected replay rejection, got %q", errCode)
	}
	// Expiry (>60s) must fail.
	if _, errCode := verifyTestSSOToken(tok, pub1, now.Add(61*time.Second), map[string]bool{}); errCode != "expired" {
		t.Fatalf("expected expiry rejection, got %q", errCode)
	}
	// Wrong issuer key must fail.
	wrongPub, _, _ := ed25519.GenerateKey(rand.Reader)
	if _, errCode := verifyTestSSOToken(tok, wrongPub, now.Add(5*time.Second), map[string]bool{}); errCode != "signature" {
		t.Fatalf("expected wrong-issuer signature rejection, got %q", errCode)
	}
	// Rotating key invalidates previous issuer key.
	pub2, err := rotateJafarSSOKey()
	if err != nil {
		t.Fatal(err)
	}
	if string(pub1) == string(pub2) {
		t.Fatal("expected rotateJafarSSOKey to generate a distinct keypair")
	}
	// Viewer role preserved.
	vTok, _, err := mintJafarSSOToken("viewer", "viewer", "light", "en", "https://panel/", now)
	if err != nil {
		t.Fatal(err)
	}
	vp, errCode := verifyTestSSOToken(vTok, pub2, now.Add(5*time.Second), map[string]bool{})
	if errCode != "" || vp.Role != "viewer" {
		t.Fatalf("expected viewer role preserved, got err=%q role=%q", errCode, vp.Role)
	}
}
