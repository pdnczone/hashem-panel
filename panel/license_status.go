package main

// The author's license service can say that a license is revoked, over its
// server limit or expired. This file only reads such a statement; it can make a
// license stricter and never grants anything: a missing, stale, forged or
// foreign statement is ignored, and the local license check decides as before.
//
// A statement is signed by a delegated key. The master key certifies that key
// (only the public side of the master key is here: the trusted keys the license
// check already uses). Both signatures cover a tagged message, so a certificate
// or a statement can never parse as a license (verifyLicenseKey reads JSON).

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	statusCertTag  = "hashem-status-cert/v1\n"
	statusReplyTag = "hashem-status/v1\n"
)

// licenseStatusFile is what the service sends and what is kept on disk. The
// four fields are base64: the certificate and the statement as JSON, each with
// its signature.
type licenseStatusFile struct {
	Cert     string `json:"cert"`
	CertSig  string `json:"cert_sig"`
	Reply    string `json:"reply"`
	ReplySig string `json:"reply_sig"`
}

type licenseStatusCert struct {
	Pub      string `json:"pub"` // base64 Ed25519 public key
	NotAfter int64  `json:"not_after"`
}

type licenseStatusReply struct {
	License    string `json:"license"` // licenseID(token)
	Machine    string `json:"machine"`
	State      string `json:"state"` // ok | revoked | over_limit | expired
	IssuedAt   int64  `json:"issued_at"`
	ValidUntil int64  `json:"valid_until"`
}

func licenseStatusPath() string { return filepath.Join(configDir, "license_status.json") }

// licenseID names a license without a field in it: the hash of the key text without any
// whitespace (the key decoder ignores it too, so a key broken across lines is the same key;
// the service does the same).
func licenseID(token string) string {
	sum := sha256.Sum256([]byte(strings.Join(strings.Fields(token), "")))
	return hex.EncodeToString(sum[:16])
}

func statusVerify(tag, msg, sig string, pubs [][]byte) ([]byte, error) {
	raw, err1 := base64.StdEncoding.DecodeString(msg)
	s, err2 := base64.StdEncoding.DecodeString(sig)
	if err1 != nil || err2 != nil || len(s) != ed25519.SignatureSize {
		return nil, errors.New("bad encoding")
	}
	for _, p := range pubs {
		if len(p) == ed25519.PublicKeySize && ed25519.Verify(p, append([]byte(tag), raw...), s) {
			return raw, nil
		}
	}
	return nil, errors.New("bad signature")
}

// parseLicenseStatus checks both signatures and the certificate's and the
// statement's dates, and returns the statement.
func parseLicenseStatus(data []byte, now time.Time) (*licenseStatusReply, error) {
	var f licenseStatusFile
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, err
	}
	certRaw, err := statusVerify(statusCertTag, f.Cert, f.CertSig, getTrustedPublicKeys())
	if err != nil {
		return nil, fmt.Errorf("certificate: %w", err)
	}
	var c licenseStatusCert
	if json.Unmarshal(certRaw, &c) != nil || c.NotAfter <= 0 || now.Unix() > c.NotAfter {
		return nil, errors.New("certificate expired or malformed")
	}
	pub, err := base64.StdEncoding.DecodeString(c.Pub)
	if err != nil {
		return nil, errors.New("certificate key")
	}
	replyRaw, err := statusVerify(statusReplyTag, f.Reply, f.ReplySig, [][]byte{pub})
	if err != nil {
		return nil, fmt.Errorf("statement: %w", err)
	}
	var r licenseStatusReply
	if json.Unmarshal(replyRaw, &r) != nil || now.Unix() > r.ValidUntil {
		return nil, errors.New("statement expired or malformed")
	}
	return &r, nil
}

// licenseStatusDenies is the one extra line verifyLicenseKey calls. It returns
// an error only for a valid, current statement about this license on this
// machine that says it is not ok.
func licenseStatusDenies(token string) error {
	switch st := licenseStatusState(token); st {
	case "revoked", "over_limit", "expired":
		return fmt.Errorf("license %s by the license service", strings.ReplaceAll(st, "_", " "))
	}
	return nil
}

// licenseStatusState is the state a valid, current statement gives this
// license on this machine ("" when there is none).
func licenseStatusState(token string) string {
	data, err := os.ReadFile(licenseStatusPath())
	if err != nil {
		return ""
	}
	r, err := parseLicenseStatus(data, time.Now())
	if err != nil || r.License != licenseID(token) || !strings.EqualFold(r.Machine, getMachineHash()) {
		return ""
	}
	return r.State
}

// acceptLicenseStatus keeps a statement from the service when it is valid, is
// about this license and machine, and is not older than the one already kept.
// It reports whether the license's standing (denied or not) changed.
func acceptLicenseStatus(data []byte, token string) (changed bool, err error) {
	r, err := parseLicenseStatus(data, time.Now())
	if err != nil {
		return false, err
	}
	if r.License != licenseID(token) || !strings.EqualFold(r.Machine, getMachineHash()) {
		return false, errors.New("statement is about another license or machine")
	}
	before := licenseStatusDenies(token) != nil
	if old, err := os.ReadFile(licenseStatusPath()); err == nil {
		if o, err := parseLicenseStatus(old, time.Now()); err == nil && o.IssuedAt > r.IssuedAt {
			return false, errors.New("statement is older than the one kept")
		}
	}
	if err := os.MkdirAll(configDir, 0755); err != nil {
		return false, err
	}
	if err := os.WriteFile(licenseStatusPath(), data, 0600); err != nil {
		return false, err
	}
	changed = before != (licenseStatusDenies(token) != nil)
	if changed {
		loadLicenseFromDisk() // HasFeature keeps the loaded license until told otherwise
	}
	return changed, nil
}
