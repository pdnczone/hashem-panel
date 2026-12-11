package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// statusEnv installs a throwaway master key, a throwaway delegated key
// certified by it, and a valid license, and returns what a test needs to
// sign statements. No real key or license is involved.
type statusEnv struct {
	token       string
	master, del ed25519.PrivateKey
	delPub      ed25519.PublicKey
}

func newStatusEnv(t *testing.T) *statusEnv {
	t.Helper()
	mpub, mpriv, _ := ed25519.GenerateKey(rand.Reader)
	dpub, dpriv, _ := ed25519.GenerateKey(rand.Reader)
	oldMaster, oldTrusted, oldDir := masterPublicKeyB64, trustedMasterPublicKeysB64, configDir
	masterPublicKeyB64 = base64.StdEncoding.EncodeToString(mpub)
	trustedMasterPublicKeysB64 = nil
	configDir = t.TempDir()
	t.Cleanup(func() {
		masterPublicKeyB64, trustedMasterPublicKeysB64, configDir = oldMaster, oldTrusted, oldDir
	})
	tok := generateTestToken(t, "C1", getMachineHash(), []string{"cluster"}, time.Now().Add(time.Hour).Unix(), mpriv)
	return &statusEnv{token: tok, master: mpriv, del: dpriv, delPub: dpub}
}

func statusB64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

func (e *statusEnv) file(certKey, replyKey ed25519.PrivateKey, cert licenseStatusCert, r licenseStatusReply) []byte {
	cj, _ := json.Marshal(cert)
	rj, _ := json.Marshal(r)
	f := licenseStatusFile{
		Cert: statusB64(cj), CertSig: statusB64(ed25519.Sign(certKey, append([]byte(statusCertTag), cj...))),
		Reply: statusB64(rj), ReplySig: statusB64(ed25519.Sign(replyKey, append([]byte(statusReplyTag), rj...))),
	}
	out, _ := json.Marshal(f)
	return out
}

// good is a certified statement about the env's license on this machine.
func (e *statusEnv) good(state string) []byte {
	now := time.Now().Unix()
	return e.file(e.master, e.del,
		licenseStatusCert{Pub: statusB64(e.delPub), NotAfter: now + 3600},
		licenseStatusReply{License: licenseID(e.token), Machine: getMachineHash(), State: state, IssuedAt: now, ValidUntil: now + 600})
}

func (e *statusEnv) put(t *testing.T, data []byte) {
	t.Helper()
	if err := os.WriteFile(licenseStatusPath(), data, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestStatusDeniesOnlyOnAValidStatementAboutThisLicense(t *testing.T) {
	e := newStatusEnv(t)
	if _, err := verifyLicenseKey(e.token); err != nil {
		t.Fatalf("no statement: license must verify, got %v", err)
	}
	for _, st := range []string{"revoked", "over_limit", "expired"} {
		e.put(t, e.good(st))
		if _, err := verifyLicenseKey(e.token); err == nil || !strings.Contains(err.Error(), "license service") {
			t.Errorf("state %q: want a license-service denial, got %v", st, err)
		}
	}
	e.put(t, e.good("ok"))
	if _, err := verifyLicenseKey(e.token); err != nil {
		t.Errorf("state ok must not deny, got %v", err)
	}
	e.put(t, e.good("something_new"))
	if _, err := verifyLicenseKey(e.token); err != nil {
		t.Errorf("an unknown state must not deny, got %v", err)
	}
}

func TestStatusIgnoredWhenNotForThisLicenseOrNotTrusted(t *testing.T) {
	e := newStatusEnv(t)
	now := time.Now().Unix()
	okCert := licenseStatusCert{Pub: statusB64(e.delPub), NotAfter: now + 3600}
	rev := func(mod func(*licenseStatusReply)) licenseStatusReply {
		r := licenseStatusReply{License: licenseID(e.token), Machine: getMachineHash(), State: "revoked", IssuedAt: now, ValidUntil: now + 600}
		mod(&r)
		return r
	}
	_, otherMaster, _ := ed25519.GenerateKey(rand.Reader)
	_, otherDel, _ := ed25519.GenerateKey(rand.Reader)
	cases := map[string][]byte{
		"another license":           e.file(e.master, e.del, okCert, rev(func(r *licenseStatusReply) { r.License = "deadbeef" })),
		"another machine":           e.file(e.master, e.del, okCert, rev(func(r *licenseStatusReply) { r.Machine = "other" })),
		"statement expired":         e.file(e.master, e.del, okCert, rev(func(r *licenseStatusReply) { r.ValidUntil = now - 1 })),
		"certificate expired":       e.file(e.master, e.del, licenseStatusCert{Pub: statusB64(e.delPub), NotAfter: now - 1}, rev(func(*licenseStatusReply) {})),
		"certificate without date":  e.file(e.master, e.del, licenseStatusCert{Pub: statusB64(e.delPub)}, rev(func(*licenseStatusReply) {})),
		"certificate not by master": e.file(otherMaster, e.del, okCert, rev(func(*licenseStatusReply) {})),
		"statement not by the cert": e.file(e.master, otherDel, okCert, rev(func(*licenseStatusReply) {})),
		"garbage":                   []byte("{not json"),
	}
	for name, data := range cases {
		e.put(t, data)
		if _, err := verifyLicenseKey(e.token); err != nil {
			t.Errorf("%s: must be ignored, got %v", name, err)
		}
	}
	// a tampered statement keeps its old signature
	var f licenseStatusFile
	_ = json.Unmarshal(e.good("ok"), &f)
	rj, _ := json.Marshal(licenseStatusReply{License: licenseID(e.token), Machine: getMachineHash(), State: "revoked", IssuedAt: now, ValidUntil: now + 600})
	f.Reply = statusB64(rj)
	data, _ := json.Marshal(f)
	e.put(t, data)
	if _, err := verifyLicenseKey(e.token); err != nil {
		t.Errorf("tampered statement: must be ignored, got %v", err)
	}
}

// The certificate and a statement are signed with the master key / delegated
// key over a tagged message, so neither can be pasted into the license field.
func TestCertificateIsNotALicense(t *testing.T) {
	e := newStatusEnv(t)
	now := time.Now().Unix()
	cj, _ := json.Marshal(licenseStatusCert{Pub: statusB64(e.delPub), NotAfter: now + 3600})
	signed := append([]byte(statusCertTag), cj...)
	tok := base64.RawURLEncoding.EncodeToString(signed) + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(e.master, signed))
	if _, err := verifyLicenseKey(tok); err == nil {
		t.Fatal("a status certificate must not verify as a license")
	}
	// and the untagged JSON, which the master key would never sign, has no features and no expiry:
	// that is exactly the shape that would unlock Pro, which is why the tag exists.
	if _, err := verifyLicenseKey(base64.RawURLEncoding.EncodeToString(cj) + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(e.master, append([]byte(statusCertTag), cj...)))); err == nil {
		t.Fatal("a tagged signature must not verify untagged JSON")
	}
}

func TestAcceptLicenseStatus(t *testing.T) {
	e := newStatusEnv(t)
	if _, err := acceptLicenseStatus([]byte("x"), e.token); err == nil {
		t.Fatal("garbage must be refused")
	}
	changed, err := acceptLicenseStatus(e.good("revoked"), e.token)
	if err != nil || !changed {
		t.Fatalf("revoked statement: changed=%v err=%v", changed, err)
	}
	if _, err := verifyLicenseKey(e.token); err == nil {
		t.Fatal("license must now be denied")
	}
	// a newer ok statement restores it
	now := time.Now().Unix()
	newer := e.file(e.master, e.del, licenseStatusCert{Pub: statusB64(e.delPub), NotAfter: now + 3600},
		licenseStatusReply{License: licenseID(e.token), Machine: getMachineHash(), State: "ok", IssuedAt: now + 5, ValidUntil: now + 600})
	if changed, err = acceptLicenseStatus(newer, e.token); err != nil || !changed {
		t.Fatalf("newer ok: changed=%v err=%v", changed, err)
	}
	// replaying the older revoked statement is refused
	if _, err = acceptLicenseStatus(e.good("revoked"), e.token); err == nil {
		t.Fatal("an older statement must not replace a newer one")
	}
	if _, err := verifyLicenseKey(e.token); err != nil {
		t.Fatalf("license must stay valid: %v", err)
	}
	// a statement about another machine is refused outright
	other := e.file(e.master, e.del, licenseStatusCert{Pub: statusB64(e.delPub), NotAfter: now + 3600},
		licenseStatusReply{License: licenseID(e.token), Machine: "elsewhere", State: "revoked", IssuedAt: now + 9, ValidUntil: now + 600})
	if _, err := acceptLicenseStatus(other, e.token); err == nil {
		t.Fatal("a statement for another machine must be refused")
	}
}

// A running panel must follow a new statement without a restart, both ways.
func TestAcceptedStatusTakesEffectWithoutRestart(t *testing.T) {
	e := newStatusEnv(t)
	oldCfgLoaded := cfgLoaded.Load()
	cfgLoaded.Store(false)
	t.Cleanup(func() {
		cfgLoaded.Store(oldCfgLoaded)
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
	if !HasFeature("cluster") {
		t.Fatal("license must be active before any statement")
	}
	if _, err := acceptLicenseStatus(e.good("revoked"), e.token); err != nil {
		t.Fatal(err)
	}
	if HasFeature("cluster") {
		t.Fatal("a revoked statement must switch Pro off at once")
	}
	if data, err := os.ReadFile(filepath.Join(configDir, "license.key")); err != nil || strings.TrimSpace(string(data)) != e.token {
		t.Fatal("a revoked license must keep its key on disk so a restore can bring it back")
	}
	now := time.Now().Unix()
	newer := e.file(e.master, e.del, licenseStatusCert{Pub: statusB64(e.delPub), NotAfter: now + 3600},
		licenseStatusReply{License: licenseID(e.token), Machine: getMachineHash(), State: "ok", IssuedAt: now + 5, ValidUntil: now + 600})
	if _, err := acceptLicenseStatus(newer, e.token); err != nil {
		t.Fatal(err)
	}
	if !HasFeature("cluster") {
		t.Fatal("a newer ok statement must switch Pro back on at once")
	}
}

// A statement made by the author's Worker, and a license key it minted, must be read by this code.
// The fixture is produced by the Worker's own test (throwaway keys, never-expiring key):
// LIC_FIXTURE_OUT=panel/testdata/license_status_fixture.json node tests/license.test.mjs
func TestStatementFromTheWorker(t *testing.T) {
	raw, err := os.ReadFile("testdata/license_status_fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		MasterPub string          `json:"master_pub"`
		Token     string          `json:"token"`
		Machine   string          `json:"machine"`
		Now       int64           `json:"now"`
		Status    json.RawMessage `json:"status"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	oldMaster, oldTrusted := masterPublicKeyB64, trustedMasterPublicKeysB64
	masterPublicKeyB64, trustedMasterPublicKeysB64 = fx.MasterPub, nil
	t.Cleanup(func() { masterPublicKeyB64, trustedMasterPublicKeysB64 = oldMaster, oldTrusted })

	if _, err := verifyLicenseKey(fx.Token); err != nil {
		t.Fatalf("a key minted by the Worker must verify here: %v", err)
	}
	r, err := parseLicenseStatus(fx.Status, time.Unix(fx.Now, 0))
	if err != nil {
		t.Fatalf("a statement signed by the Worker must verify here: %v", err)
	}
	if r.License != licenseID(fx.Token) {
		t.Errorf("license id differs between the Worker (%s) and the panel (%s)", r.License, licenseID(fx.Token))
	}
	if r.Machine != fx.Machine || r.State != "ok" {
		t.Errorf("got machine %q state %q", r.Machine, r.State)
	}
	// the same statement under another master key is refused
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	masterPublicKeyB64 = base64.StdEncoding.EncodeToString(other)
	if _, err := parseLicenseStatus(fx.Status, time.Unix(fx.Now, 0)); err == nil {
		t.Error("a statement certified by an untrusted key must be refused")
	}
}

func TestLicenseIDIgnoresWhitespace(t *testing.T) {
	if licenseID("abc.def") != licenseID(" ab\nc. def\r\n") {
		t.Fatal("a key broken across lines must have the same id")
	}
	if licenseID("abc.def") == licenseID("abc.deg") {
		t.Fatal("different keys must differ")
	}
}
