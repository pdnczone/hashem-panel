// Package certs is the panel's local certificate authority for HTTPS by IP
// address: a CA kept on disk and the server certificates it signs. It only
// makes and reads certificates; installing them, the metadata and the HTTPS
// listener stay in the panel (panel/tls_ip.go).
package certs

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"time"
)

const (
	IPCertValidityDays = 825  // the browser maximum
	CAValidityDays     = 3650 // 10 years: install once, trust for a decade
)

// PEM is der as one PEM block of blockType.
func PEM(blockType string, der []byte) []byte {
	return pem.EncodeToMemory(&pem.Block{Type: blockType, Bytes: der})
}

func serial() (*big.Int, error) {
	return rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
}

// EnsureCA loads the CA from caFile and keyFile, or creates it there (0600,
// the directory 0700) when either is missing or unreadable. errMsg is "" on
// success.
func EnsureCA(caFile, keyFile string) (ca *x509.Certificate, caKey *ecdsa.PrivateKey, errMsg string) {
	if data, err := os.ReadFile(caFile); err == nil {
		if kdata, kerr := os.ReadFile(keyFile); kerr == nil {
			if blk, _ := pem.Decode(data); blk != nil {
				if c, perr := x509.ParseCertificate(blk.Bytes); perr == nil && c.IsCA {
					if kblk, _ := pem.Decode(kdata); kblk != nil {
						if k, kperr := x509.ParseECPrivateKey(kblk.Bytes); kperr == nil {
							return c, k, ""
						}
					}
				}
			}
		}
		// unreadable CA = corrupt install; start over (old server certs are
		// replaced by the new chain, nothing else depends on the CA).
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, "cannot generate CA key: " + err.Error()
	}
	sn, err := serial()
	if err != nil {
		return nil, nil, "cannot randomize CA serial: " + err.Error()
	}
	tmpl := &x509.Certificate{
		SerialNumber:          sn,
		Subject:               pkix.Name{Organization: []string{"Hashem Panel Local CA"}, CommonName: "Hashem Panel Local CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(CAValidityDays * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLen:            0,
		MaxPathLenZero:        true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, "cannot sign CA: " + err.Error()
	}
	ca, err = x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, "cannot parse CA: " + err.Error()
	}
	_ = os.MkdirAll(filepath.Dir(caFile), 0700)
	if err := os.WriteFile(caFile, PEM("CERTIFICATE", der), 0600); err != nil {
		return nil, nil, "cannot write CA: " + err.Error()
	}
	kb, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, nil, "cannot encode CA key: " + err.Error()
	}
	if err := os.WriteFile(keyFile, PEM("EC PRIVATE KEY", kb), 0600); err != nil {
		return nil, nil, "cannot write CA key: " + err.Error()
	}
	return ca, key, ""
}

// SignIPCert makes a server certificate for ip, signed by ca, valid from a
// minute before now for IPCertValidityDays. It returns the certificate and
// key as PEM and the parsed certificate; errMsg is "" on success.
func SignIPCert(ca *x509.Certificate, caKey *ecdsa.PrivateKey, ip net.IP, now time.Time) (certPEM, keyPEM []byte, leaf *x509.Certificate, errMsg string) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, nil, "cannot generate server key: " + err.Error()
	}
	sn, err := serial()
	if err != nil {
		return nil, nil, nil, "cannot randomize serial: " + err.Error()
	}
	tmpl := &x509.Certificate{
		SerialNumber: sn,
		Subject:      pkix.Name{Organization: []string{"Hashem Panel"}, CommonName: ip.String()},
		NotBefore:    now.Add(-time.Minute),
		NotAfter:     now.Add(IPCertValidityDays * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{ip},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca, &key.PublicKey, caKey)
	if err != nil {
		return nil, nil, nil, "cannot sign server cert: " + err.Error()
	}
	kb, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, nil, nil, "cannot encode server key: " + err.Error()
	}
	leaf, err = x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, nil, "cannot parse server cert: " + err.Error()
	}
	return PEM("CERTIFICATE", der), PEM("EC PRIVATE KEY", kb), leaf, ""
}
