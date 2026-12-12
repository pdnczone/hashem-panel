package certs

import (
	"crypto/x509"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestEnsureCAKeepsTheCA(t *testing.T) {
	d := filepath.Join(t.TempDir(), "tls")
	ca1, _, msg := EnsureCA(filepath.Join(d, "ca.crt"), filepath.Join(d, "ca.key"))
	if msg != "" || !ca1.IsCA {
		t.Fatalf("first CA: %q %v", msg, ca1)
	}
	if fi, err := os.Stat(filepath.Join(d, "ca.key")); err != nil || fi.Mode().Perm() != 0600 {
		t.Fatalf("key file mode: %v %v", fi, err)
	}
	ca2, _, msg := EnsureCA(filepath.Join(d, "ca.crt"), filepath.Join(d, "ca.key"))
	if msg != "" || !ca2.Equal(ca1) {
		t.Fatal("the CA is loaded, not made again")
	}
	// a broken CA file is replaced
	_ = os.WriteFile(filepath.Join(d, "ca.crt"), []byte("junk"), 0600)
	ca3, _, msg := EnsureCA(filepath.Join(d, "ca.crt"), filepath.Join(d, "ca.key"))
	if msg != "" || ca3.Equal(ca1) {
		t.Fatal("a broken CA is made again")
	}
}

func TestSignIPCertChainsToTheCA(t *testing.T) {
	d := t.TempDir()
	ca, key, msg := EnsureCA(filepath.Join(d, "ca.crt"), filepath.Join(d, "ca.key"))
	if msg != "" {
		t.Fatal(msg)
	}
	now := time.Now()
	certPEM, keyPEM, leaf, msg := SignIPCert(ca, key, net.ParseIP("203.0.113.7"), now)
	if msg != "" {
		t.Fatal(msg)
	}
	if blk, _ := pem.Decode(keyPEM); blk == nil || blk.Type != "EC PRIVATE KEY" {
		t.Fatal("key PEM")
	}
	if blk, _ := pem.Decode(certPEM); blk == nil || blk.Type != "CERTIFICATE" {
		t.Fatal("cert PEM")
	}
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: pool, DNSName: "203.0.113.7"}); err != nil {
		t.Fatalf("does not chain to the CA for the IP: %v", err)
	}
	if got := leaf.NotAfter.Sub(now).Hours() / 24; got < IPCertValidityDays-1 || got > IPCertValidityDays {
		t.Fatalf("validity %v days", got)
	}
}
