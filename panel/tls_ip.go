package main

// Self-signed TLS for IP access: a persistent local CA plus a server cert
// carrying the IP as SAN. The CA lives for 10 years (browsers trust it once
// after the admin installs hashem-ca.crt); server certs live 825 days (the
// browser maximum) and rotate with Regenerate while the CA stays the same.
// In-process HTTPS reload; tunnels never touched.

import (
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/pdnczone/hashem-panel/panel/internal/certs"
)

func tlsCAFile() string    { return filepath.Join(tlsDir(), "hashem-ca.crt") }
func tlsCAKeyFile() string { return filepath.Join(tlsDir(), "hashem-ca.key") }

// tlsEnsureCA creates the local CA on first use, loads it afterwards.
func tlsEnsureCA() (*x509.Certificate, *ecdsa.PrivateKey, string) {
	return certs.EnsureCA(tlsCAFile(), tlsCAKeyFile())
}

// tlsIssueIPCert signs a server cert for ip from the local CA and installs it.
func tlsIssueIPCert(ip net.IP) (map[string]any, string) {
	ca, caKey, errMsg := tlsEnsureCA()
	if errMsg != "" {
		return nil, errMsg
	}
	now := time.Now()
	certPEM, keyPEM, leaf, errMsg := certs.SignIPCert(ca, caKey, ip, now)
	if errMsg != "" {
		return nil, errMsg
	}
	backupTLSCerts()
	_ = os.MkdirAll(tlsDir(), 0700)
	if err := os.WriteFile(tlsCertFile(), certPEM, 0600); err != nil {
		rollbackTLSCerts()
		return nil, "cannot write certificate: " + err.Error()
	}
	if err := os.WriteFile(tlsKeyFile(), keyPEM, 0600); err != nil {
		rollbackTLSCerts()
		return nil, "cannot write key: " + err.Error()
	}
	expiry := leaf.NotAfter.Format("2006-01-02 15:04:05")
	meta := tlsMeta{
		Domain:   ip.String(),
		IssuedAt: now.Format("2006-01-02 15:04:05"),
		Expiry:   expiry,
		Issuer:   "Hashem Panel Local CA (self-signed)",
		Source:   tlsSourceIP,
	}
	_ = os.WriteFile(tlsMetaFile(), mustJSON(meta), 0600)
	clearTLSBackups()
	startHTTPSListener()
	return map[string]any{
		"status":     "ok",
		"tls_status": "valid",
		"ip":         ip.String(),
		"expiry":     expiry,
		"issuer":     meta.Issuer,
		"https_url":  tlsHTTPSURL(),
	}, ""
}

// POST /api/tls/ip {"ip":"1.2.3.4","regenerate":true?} — empty ip = this server.
func handleTLSIPPost(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IP         string `json:"ip"`
		Regenerate bool   `json:"regenerate"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAPIError(w, r, "E-TLS-13", "invalid JSON (send {\"ip\":\"1.2.3.4\"})")
		return
	}
	ipStr := strings.TrimSpace(body.IP)
	if ipStr == "" {
		if !body.Regenerate {
			writeAPIError(w, r, "E-TLS-13", "no IP given and the server IP cannot be detected here")
			return
		}
		if m := tlsMetaLoad(); m != nil && net.ParseIP(m.Domain) != nil {
			ipStr = m.Domain
		} else if cip := detectPublicIP(); net.ParseIP(cip) != nil {
			ipStr = cip
		} else {
			writeAPIError(w, r, "E-TLS-13", "no IP given and the server IP cannot be detected here")
			return
		}
	}
	ip := net.ParseIP(CleanHost(ipStr))
	if ip == nil {
		writeAPIError(w, r, "E-TLS-13", "not a valid IP address: "+ipStr)
		return
	}
	out, fail := tlsIssueIPCert(ip)
	if fail != "" {
		writeAPIError(w, r, "E-TLS-13", fail)
		return
	}
	LogSecurityAudit("TLS_IP_ISSUED", cfg.Username, ClientIP(r), "self-signed IP certificate for "+ip.String())
	recordError("E-TLS-00", r.Method+" "+r.URL.Path, "self-signed IP certificate for "+ip.String())
	writeJSON(w, out)
}

// GET /api/tls/ip/ca — download the CA cert (install in browser/OS once).
func handleTLSIPCAGet(w http.ResponseWriter, r *http.Request) {
	data, err := os.ReadFile(tlsCAFile())
	if err != nil {
		writeAPIError(w, r, "E-TLS-07", "no local CA yet — issue an IP certificate first")
		return
	}
	w.Header().Set("Content-Type", "application/x-pem-file")
	w.Header().Set("Content-Disposition", `attachment; filename="hashem-ca.crt"`)
	_, _ = w.Write(data)
}
