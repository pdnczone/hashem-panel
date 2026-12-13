package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Connected Apps (Jafar desktop & future first-party clients):
// - Admin creates a 5-minute, single-use pairing code (requires TOTP if 2FA is enabled).
// - App exchanges code + Ed25519 public key (private key stays in OS keychain).
// - Every subsequent request is signed (METHOD\nPATH\nSHA256(body)\nTS\nNONCE) with
//   a 60s window and replay-nonce cache. Revoking a device refuses it immediately.

type ConnectedApp struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	OS        string `json:"os"`
	PublicKey string `json:"public_key"` // base64 Ed25519 pubkey
	Role      string `json:"role"`       // "admin" | "viewer"
	CreatedAt int64  `json:"created_at"`
	LastSeen  int64  `json:"last_seen"`
	Revoked   bool   `json:"revoked,omitempty"`
}

type appPairCode struct {
	Code      string // kept in memory only (5m TTL), used for HMAC binding
	Role      string
	CreatedAt time.Time
	ExpiresAt time.Time
	Used      bool
}

type connectedAppsFile struct {
	Apps []ConnectedApp `json:"apps"`
}

var (
	appConnMu        sync.Mutex
	appPairCodes     []appPairCode
	appWrongAttempts int
	appLockedUntil   time.Time
	appNonceMu       sync.Mutex
	appSeenNonces    = map[string]int64{}
	appRevokeMu      sync.Mutex
	appRevokeSubs    = map[string][]chan struct{}{}
)

func subscribeAppRevoke(devID string) (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	appRevokeMu.Lock()
	appRevokeSubs[devID] = append(appRevokeSubs[devID], ch)
	appRevokeMu.Unlock()
	return ch, func() {
		appRevokeMu.Lock()
		list := appRevokeSubs[devID]
		for i, c := range list {
			if c == ch {
				appRevokeSubs[devID] = append(list[:i], list[i+1:]...)
				break
			}
		}
		if len(appRevokeSubs[devID]) == 0 {
			delete(appRevokeSubs, devID)
		}
		appRevokeMu.Unlock()
	}
}

func notifyAppRevoked(devID string) {
	appRevokeMu.Lock()
	list := appRevokeSubs[devID]
	delete(appRevokeSubs, devID)
	appRevokeMu.Unlock()
	for _, ch := range list {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

const (
	appPairTTL        = 5 * time.Minute
	appPairMaxWrong   = 5
	appPairLockDur    = 15 * time.Minute
	appSignWindowSec  = 60
	appNonceRetention = 120
)

func connectedAppsPath() string { return filepath.Join(configDir, "connected_apps.json") }

func loadConnectedAppsLocked() connectedAppsFile {
	var f connectedAppsFile
	b, err := os.ReadFile(connectedAppsPath())
	if err == nil {
		_ = json.Unmarshal(b, &f)
	}
	if f.Apps == nil {
		f.Apps = []ConnectedApp{}
	}
	return f
}

func saveConnectedAppsLocked(f connectedAppsFile) error {
	b, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	return writeFile0600(connectedAppsPath(), b)
}

// certDERFingerprint returns SHA256:XX:XX:... over a leaf certificate's DER bytes.
func certDERFingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	parts := make([]string, len(sum))
	for i, b := range sum {
		parts[i] = fmt.Sprintf("%02X", b)
	}
	return "SHA256:" + strings.Join(parts, ":")
}

// pemLeafCertFingerprint parses the first CERTIFICATE block in pemBytes and hashes its DER bytes.
func pemLeafCertFingerprint(pemBytes []byte) (string, error) {
	rest := pemBytes
	for {
		block, r := pem.Decode(rest)
		if block == nil {
			return "", fmt.Errorf("no CERTIFICATE block in PEM")
		}
		rest = r
		if block.Type == "CERTIFICATE" {
			cert, err := x509.ParseCertificate(block.Bytes)
			if err != nil {
				return "", err
			}
			return certDERFingerprint(cert.Raw), nil
		}
	}
}

func panelTLSCertFingerprint() string {
	if !tlsHasCert() {
		return ""
	}
	b, err := os.ReadFile(tlsCertFile())
	if err != nil {
		return ""
	}
	fp, err := pemLeafCertFingerprint(b)
	if err != nil {
		return ""
	}
	return fp
}

func computePairClientHMAC(code, pubKeyB64, certFP string) string {
	mac := hmac.New(sha256.New, []byte(strings.TrimSpace(code)))
	mac.Write([]byte(strings.TrimSpace(pubKeyB64)))
	mac.Write([]byte(strings.TrimSpace(certFP)))
	return hex.EncodeToString(mac.Sum(nil))
}

func computePairServerHMAC(code, deviceID, panelVer string) string {
	mac := hmac.New(sha256.New, []byte(strings.TrimSpace(code)))
	mac.Write([]byte("hashem"))
	mac.Write([]byte(deviceID))
	mac.Write([]byte(panelVer))
	return hex.EncodeToString(mac.Sum(nil))
}

// handleAppsList (GET /api/apps) returns connected apps for Settings -> Connected apps.
func handleAppsList(w http.ResponseWriter, r *http.Request) {
	appConnMu.Lock()
	f := loadConnectedAppsLocked()
	lockedUntil := appLockedUntil
	appConnMu.Unlock()
	out := make([]ConnectedApp, 0, len(f.Apps))
	for _, a := range f.Apps {
		if !a.Revoked {
			out = append(out, a)
		}
	}
	tlsOn := tlsHasCert()
	httpsURL := ""
	if tlsOn {
		httpsURL = tlsHTTPSURL()
	}
	writeJSON(w, map[string]any{
		"apps":          out,
		"tls_enabled":   tlsOn,
		"https_url":     httpsURL,
		"cert_fp":       panelTLSCertFingerprint(),
		"panel_version": panelVersion,
		"locked_until":  lockedUntil.Unix(),
	})
}

// handleAppsEnableHTTPS (POST /api/apps/enable-https) turns on a local self-signed IP
// certificate on the TLS port for desktop app pairing without changing browser HTTP access.
func handleAppsEnableHTTPS(w http.ResponseWriter, r *http.Request) {
	if tlsHasCert() {
		writeJSON(w, map[string]any{
			"status":      "ok",
			"tls_enabled": true,
			"https_url":   tlsHTTPSURL(),
			"cert_fp":     panelTLSCertFingerprint(),
		})
		return
	}
	ipStr := strings.TrimSpace(detectPublicIP())
	if net.ParseIP(ipStr) == nil {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if net.ParseIP(host) != nil {
			ipStr = host
		} else {
			ipStr = "127.0.0.1"
		}
	}
	ip := net.ParseIP(ipStr)
	if ip == nil {
		writeAPIError(w, r, "E-TLS-13", "cannot determine server IP for HTTPS certificate")
		return
	}
	_, fail := tlsIssueIPCert(ip)
	if fail != "" {
		writeAPIError(w, r, "E-TLS-13", fail)
		return
	}
	fp := panelTLSCertFingerprint()
	LogSecurityAudit("app_https_enabled", cfg.Username, ClientIP(r), "ip="+ip.String()+" fp="+fp)
	writeJSON(w, map[string]any{
		"status":      "ok",
		"tls_enabled": true,
		"https_url":   tlsHTTPSURL(),
		"cert_fp":     fp,
	})
}

// handleAppsPairCode (POST /api/apps/pair-code) creates a 5-min single-use pairing code.
func handleAppsPairCode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Role     string `json:"role"`
		TotpCode string `json:"totp_code"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&body)

	// If 2FA is enabled on Hashem, require a valid TOTP code to mint a pairing code.
	mu.Lock()
	totpOn := cfg.TOTPEnabled
	totpSecret := cfg.TOTPSecret
	mu.Unlock()
	if totpOn && totpSecret != "" {
		if strings.TrimSpace(body.TotpCode) == "" || !verifyTOTP(totpSecret, strings.TrimSpace(body.TotpCode), time.Now(), true) {
			writeAPIError(w, r, "E-APP-04", "2FA code required to pair a new app")
			return
		}
	}

	role := "admin"
	if r.Header.Get("X-Hashem-Role") == "viewer" || body.Role == "viewer" {
		role = "viewer"
	}
	raw := make([]byte, 12)
	if _, err := rand.Read(raw); err != nil {
		writeAPIError(w, r, "E-APP-01", "entropy error")
		return
	}
	code := "hpair_" + strings.ToUpper(hex.EncodeToString(raw[:4])) + "-" + strings.ToUpper(hex.EncodeToString(raw[4:8]))
	now := time.Now()
	exp := now.Add(appPairTTL)

	appConnMu.Lock()
	// Prune expired codes
	kept := appPairCodes[:0]
	for _, c := range appPairCodes {
		if now.Before(c.ExpiresAt) && !c.Used {
			kept = append(kept, c)
		}
	}
	appPairCodes = append(kept, appPairCode{
		Code:      code,
		Role:      role,
		CreatedAt: now,
		ExpiresAt: exp,
	})
	appConnMu.Unlock()

	fp := panelTLSCertFingerprint()
	tlsOn := tlsHasCert()
	httpsURL := ""
	if tlsOn {
		httpsURL = tlsHTTPSURL()
	}
	LogSecurityAudit("app_pair_code_created", role, r.RemoteAddr, "expires="+exp.UTC().Format(time.RFC3339))
	writeJSON(w, map[string]any{
		"status":        "ok",
		"code":          code,
		"expires_at":    exp.Unix(),
		"role":          role,
		"tls_enabled":   tlsOn,
		"https_url":     httpsURL,
		"cert_fp":       fp,
		"panel_version": panelVersion,
		"qr_payload":    fmt.Sprintf("hashem-pair://?code=%s&fp=%s", code, fp),
	})
}

// handleAppsPair (POST /api/apps/pair) exchanges an HMAC-bound one-time pairing
// code + device Ed25519 public key for a registered device ID.
// Client sends code_hmac = HMAC-SHA256(code, public_key || cert_fingerprint) — never raw code.
// Server replies with server_hmac = HMAC-SHA256(code, "hashem" || device_id || panel_version).
// 5 wrong attempts lock pairing for 15 minutes.
func handleAppsPair(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CodeHMAC   string `json:"code_hmac"`
		DeviceName string `json:"device_name"`
		OS         string `json:"os"`
		PublicKey  string `json:"public_key"` // base64 Ed25519 pubkey
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body); err != nil {
		writeAPIError(w, r, "E-APP-01", "invalid json")
		return
	}
	pubB64 := strings.TrimSpace(body.PublicKey)
	pubRaw, err := base64.StdEncoding.DecodeString(pubB64)
	if err != nil || len(pubRaw) != ed25519.PublicKeySize {
		writeAPIError(w, r, "E-APP-01", "valid base64 Ed25519 public_key is required")
		return
	}
	gotHMAC, herr := hex.DecodeString(strings.TrimSpace(body.CodeHMAC))
	if herr != nil || len(gotHMAC) != sha256.Size {
		writeAPIError(w, r, "E-APP-01", "valid hex code_hmac is required")
		return
	}
	name := strings.TrimSpace(body.DeviceName)
	if name == "" {
		name = "Jafar Desktop"
	}
	if len(name) > 48 {
		name = name[:48]
	}

	fp := panelTLSCertFingerprint()
	now := time.Now()
	appConnMu.Lock()
	if now.Before(appLockedUntil) {
		rem := int(time.Until(appLockedUntil).Seconds())
		appConnMu.Unlock()
		writeAPIError(w, r, "E-APP-03", fmt.Sprintf("pairing locked for %ds after too many wrong codes", rem))
		return
	}

	matchedIdx := -1
	for i := range appPairCodes {
		c := &appPairCodes[i]
		if c.Used || now.After(c.ExpiresAt) {
			continue
		}
		wantHex := computePairClientHMAC(c.Code, pubB64, fp)
		wantBytes, _ := hex.DecodeString(wantHex)
		if subtle.ConstantTimeCompare(wantBytes, gotHMAC) == 1 {
			matchedIdx = i
			break
		}
	}
	if matchedIdx < 0 {
		appWrongAttempts++
		locked := false
		if appWrongAttempts >= appPairMaxWrong {
			appLockedUntil = now.Add(appPairLockDur)
			appWrongAttempts = 0
			locked = true
		}
		appConnMu.Unlock()
		if locked {
			LogSecurityAudit("app_pair_locked", "unknown", r.RemoteAddr, "5 wrong pairing codes -> locked 15m")
			writeAPIError(w, r, "E-APP-03", "too many wrong pairing codes; pairing locked for 15 minutes")
			return
		}
		LogSecurityAudit("app_pair_failed", "unknown", r.RemoteAddr, "invalid or expired pairing code")
		writeAPIError(w, r, "E-APP-02", "invalid or expired pairing code")
		return
	}

	matchedCode := appPairCodes[matchedIdx].Code
	role := appPairCodes[matchedIdx].Role
	appPairCodes[matchedIdx].Used = true
	appPairCodes[matchedIdx].Code = "" // wipe from memory once consumed
	appWrongAttempts = 0

	idBytes := make([]byte, 8)
	_, _ = rand.Read(idBytes)
	devID := "app_" + hex.EncodeToString(idBytes)
	dev := ConnectedApp{
		ID:        devID,
		Name:      name,
		OS:        strings.TrimSpace(body.OS),
		PublicKey: base64.StdEncoding.EncodeToString(pubRaw),
		Role:      role,
		CreatedAt: now.Unix(),
		LastSeen:  now.Unix(),
	}
	f := loadConnectedAppsLocked()
	f.Apps = append(f.Apps, dev)
	saveErr := saveConnectedAppsLocked(f)
	appConnMu.Unlock()
	if saveErr != nil {
		writeAPIError(w, r, "E-APP-01", saveErr.Error())
		return
	}

	serverHMAC := computePairServerHMAC(matchedCode, dev.ID, panelVersion)
	LogSecurityAudit("app_paired", "via_app:"+dev.Name, r.RemoteAddr, "device="+dev.ID+" role="+dev.Role)
	mh := getMachineHash()
	if len(mh) > 12 {
		mh = mh[:12]
	}
	writeJSON(w, map[string]any{
		"status":        "ok",
		"device_id":     dev.ID,
		"role":          dev.Role,
		"panel_id":      mh,
		"panel_version": panelVersion,
		"server_hmac":   serverHMAC,
	})
}

// handleAppsRevoke (POST /api/apps/revoke) revokes a connected app immediately.
func handleAppsRevoke(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&body); err != nil || strings.TrimSpace(body.ID) == "" {
		writeAPIError(w, r, "E-APP-01", "device id required")
		return
	}
	appConnMu.Lock()
	f := loadConnectedAppsLocked()
	found := ""
	for i := range f.Apps {
		if f.Apps[i].ID == body.ID && !f.Apps[i].Revoked {
			f.Apps[i].Revoked = true
			found = f.Apps[i].Name
			break
		}
	}
	var saveErr error
	if found != "" {
		saveErr = saveConnectedAppsLocked(f)
	}
	appConnMu.Unlock()
	if found == "" {
		writeAPIError(w, r, "E-APP-05", "connected app not found")
		return
	}
	if saveErr != nil {
		writeAPIError(w, r, "E-APP-01", saveErr.Error())
		return
	}
	notifyAppRevoked(body.ID)
	LogSecurityAudit("app_revoked", "admin", r.RemoteAddr, "device="+body.ID+" name="+found)
	writeJSON(w, map[string]any{"status": "ok", "revoked": body.ID})
}

type appSignedCtxKey struct{}

// appSigned reports whether r was authenticated via a valid Ed25519 paired-app signature.
func appSigned(r *http.Request) bool {
	v, _ := r.Context().Value(appSignedCtxKey{}).(bool)
	return v
}

// verifyAppSignedRequest verifies X-App-* Ed25519 signature headers on r.
// On success it returns the updated request carrying appSignedCtxKey, X-Hashem-Role,
// and X-Hashem-Audit-Actor = "via_app:<name>". If a viewer tries a mutating method,
// it writes 403 Forbidden and returns nil.
func verifyAppSignedRequest(w http.ResponseWriter, r *http.Request) *http.Request {
	devID := strings.TrimSpace(r.Header.Get("X-App-Device"))
	tsStr := strings.TrimSpace(r.Header.Get("X-App-Timestamp"))
	nonce := strings.TrimSpace(r.Header.Get("X-App-Nonce"))
	sigB64 := strings.TrimSpace(r.Header.Get("X-App-Signature"))
	if devID == "" || tsStr == "" || nonce == "" || sigB64 == "" {
		writeAPIError(w, r, "E-APP-05", "missing signed app headers")
		return nil
	}
	ts, err := strconv.ParseInt(tsStr, 10, 64)
	now := time.Now().Unix()
	if err != nil || absInt64(now-ts) > appSignWindowSec {
		writeAPIError(w, r, "E-APP-05", "request timestamp outside 60s window")
		return nil
	}

	nonceKey := devID + ":" + nonce
	appNonceMu.Lock()
	for k, exp := range appSeenNonces {
		if exp < now {
			delete(appSeenNonces, k)
		}
	}
	if _, exists := appSeenNonces[nonceKey]; exists {
		appNonceMu.Unlock()
		writeAPIError(w, r, "E-APP-06", "replayed request nonce")
		return nil
	}
	appSeenNonces[nonceKey] = now + appNonceRetention
	appNonceMu.Unlock()

	appConnMu.Lock()
	f := loadConnectedAppsLocked()
	var dev *ConnectedApp
	for i := range f.Apps {
		if f.Apps[i].ID == devID {
			dev = &f.Apps[i]
			break
		}
	}
	if dev == nil || dev.Revoked {
		appConnMu.Unlock()
		writeAPIError(w, r, "E-APP-05", "device revoked or unknown")
		return nil
	}
	pubBytes, perr := base64.StdEncoding.DecodeString(dev.PublicKey)
	devRole := dev.Role
	devName := dev.Name
	dev.LastSeen = now
	_ = saveConnectedAppsLocked(f)
	appConnMu.Unlock()
	if perr != nil || len(pubBytes) != ed25519.PublicKeySize {
		writeAPIError(w, r, "E-APP-05", "corrupt device public key")
		return nil
	}

	bodyBytes, _ := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	r.Body = io.NopCloser(bytes.NewReader(bodyBytes))
	bodyHash := sha256.Sum256(bodyBytes)
	msg := fmt.Sprintf("%s\n%s\n%s\n%s\n%s",
		r.Method, r.URL.Path, hex.EncodeToString(bodyHash[:]), tsStr, nonce)
	sig, serr := base64.StdEncoding.DecodeString(sigB64)
	if serr != nil || !ed25519.Verify(ed25519.PublicKey(pubBytes), []byte(msg), sig) {
		writeAPIError(w, r, "E-APP-05", "invalid request signature")
		return nil
	}

	if devRole == "viewer" && r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"code":    "E-APP-05",
			"error":   "viewer device is read-only",
			"message": "Viewer role cannot perform state-changing actions.",
		})
		return nil
	}

	r = r.WithContext(context.WithValue(r.Context(), appSignedCtxKey{}, true))
	r.Header.Set("X-Hashem-Role", devRole)
	r.Header.Set("X-Hashem-Audit-Actor", "via_app:"+devName)
	if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
		LogSecurityAudit("app_api", "via_app:"+devName, ClientIP(r), r.Method+" "+r.URL.Path)
	}
	return r
}

// requireAppSigned verifies Ed25519 request signatures from paired apps:
// Headers: X-App-Device, X-App-Timestamp (unix sec, ±60s), X-App-Nonce, X-App-Signature (base64).
// Signed message: METHOD + "\n" + PATH + "\n" + hex(SHA256(body)) + "\n" + TS + "\n" + NONCE.
func requireAppSigned(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		authedReq := verifyAppSignedRequest(w, r)
		if authedReq == nil {
			return
		}
		next(w, authedReq)
	}
}

func absInt64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}

func handleAppDisconnect(w http.ResponseWriter, r *http.Request) {
	devID := strings.TrimSpace(r.Header.Get("X-App-Device"))
	appConnMu.Lock()
	f := loadConnectedAppsLocked()
	for i := range f.Apps {
		if f.Apps[i].ID == devID {
			f.Apps[i].Revoked = true
			break
		}
	}
	_ = saveConnectedAppsLocked(f)
	appConnMu.Unlock()
	LogSecurityAudit("app_disconnected", r.Header.Get("X-Hashem-Audit-Actor"), r.RemoteAddr, "device="+devID)
	writeJSON(w, map[string]any{"status": "ok", "disconnected": devID})
}
