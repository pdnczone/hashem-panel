package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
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
	CodeHash  string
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
)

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

func panelTLSCertFingerprint() string {
	if !tlsHasCert() {
		return "http-no-tls"
	}
	b, err := os.ReadFile(tlsCertFile())
	if err != nil {
		return "unknown"
	}
	sum := sha256.Sum256(b)
	return "SHA256:" + hex.EncodeToString(sum[:])
}

func hashPairCode(code string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(code)))
	return hex.EncodeToString(sum[:])
}

// handleAppsList (GET /api/apps) returns connected apps for Settings -> Access.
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
	writeJSON(w, map[string]any{
		"apps":          out,
		"cert_fp":       panelTLSCertFingerprint(),
		"panel_version": panelVersion,
		"locked_until":  lockedUntil.Unix(),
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
		CodeHash:  hashPairCode(code),
		Role:      role,
		CreatedAt: now,
		ExpiresAt: exp,
	})
	appConnMu.Unlock()

	fp := panelTLSCertFingerprint()
	LogSecurityAudit("app_pair_code_created", role, r.RemoteAddr, "expires="+exp.UTC().Format(time.RFC3339))
	writeJSON(w, map[string]any{
		"status":        "ok",
		"code":          code,
		"expires_at":    exp.Unix(),
		"role":          role,
		"cert_fp":       fp,
		"panel_version": panelVersion,
		"qr_payload":    fmt.Sprintf("hashem-pair://?code=%s&fp=%s", code, fp),
	})
}

// handleAppsPair (POST /api/apps/pair) exchanges a one-time pairing code +
// device Ed25519 public key for a registered device ID. 5 wrong codes lock
// pairing for 15 minutes.
func handleAppsPair(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code       string `json:"code"`
		DeviceName string `json:"device_name"`
		OS         string `json:"os"`
		PublicKey  string `json:"public_key"` // base64 Ed25519 pubkey
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body); err != nil {
		writeAPIError(w, r, "E-APP-01", "invalid json")
		return
	}
	pubRaw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(body.PublicKey))
	if err != nil || len(pubRaw) != ed25519.PublicKeySize {
		writeAPIError(w, r, "E-APP-01", "valid base64 Ed25519 public_key is required")
		return
	}
	name := strings.TrimSpace(body.DeviceName)
	if name == "" {
		name = "Jafar Desktop"
	}
	if len(name) > 48 {
		name = name[:48]
	}

	now := time.Now()
	appConnMu.Lock()
	if now.Before(appLockedUntil) {
		rem := int(time.Until(appLockedUntil).Seconds())
		appConnMu.Unlock()
		writeAPIError(w, r, "E-APP-03", fmt.Sprintf("pairing locked for %ds after too many wrong codes", rem))
		return
	}

	wantHash := hashPairCode(body.Code)
	matchedIdx := -1
	for i := range appPairCodes {
		c := &appPairCodes[i]
		if c.Used || now.After(c.ExpiresAt) {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(c.CodeHash), []byte(wantHash)) == 1 {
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

	role := appPairCodes[matchedIdx].Role
	appPairCodes[matchedIdx].Used = true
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
	LogSecurityAudit("app_revoked", "admin", r.RemoteAddr, "device="+body.ID+" name="+found)
	writeJSON(w, map[string]any{"status": "ok", "revoked": body.ID})
}

// requireAppSigned verifies Ed25519 request signatures from paired apps:
// Headers: X-App-Device, X-App-Timestamp (unix sec, ±60s), X-App-Nonce, X-App-Signature (base64).
// Signed message: METHOD + "\n" + PATH + "\n" + hex(SHA256(body)) + "\n" + TS + "\n" + NONCE.
func requireAppSigned(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		devID := strings.TrimSpace(r.Header.Get("X-App-Device"))
		tsStr := strings.TrimSpace(r.Header.Get("X-App-Timestamp"))
		nonce := strings.TrimSpace(r.Header.Get("X-App-Nonce"))
		sigB64 := strings.TrimSpace(r.Header.Get("X-App-Signature"))
		if devID == "" || tsStr == "" || nonce == "" || sigB64 == "" {
			writeAPIError(w, r, "E-APP-05", "missing signed app headers")
			return
		}
		ts, err := strconv.ParseInt(tsStr, 10, 64)
		now := time.Now().Unix()
		if err != nil || absInt64(now-ts) > appSignWindowSec {
			writeAPIError(w, r, "E-APP-05", "request timestamp outside 60s window")
			return
		}

		// Replay protection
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
			return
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
			return
		}
		pubBytes, perr := base64.StdEncoding.DecodeString(dev.PublicKey)
		devRole := dev.Role
		devName := dev.Name
		dev.LastSeen = now
		_ = saveConnectedAppsLocked(f)
		appConnMu.Unlock()
		if perr != nil || len(pubBytes) != ed25519.PublicKeySize {
			writeAPIError(w, r, "E-APP-05", "corrupt device public key")
			return
		}

		bodyBytes, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		r.Body = io.NopCloser(bytes.NewReader(bodyBytes))
		bodyHash := sha256.Sum256(bodyBytes)
		msg := fmt.Sprintf("%s\n%s\n%s\n%s\n%s",
			r.Method, r.URL.Path, hex.EncodeToString(bodyHash[:]), tsStr, nonce)
		sig, serr := base64.StdEncoding.DecodeString(sigB64)
		if serr != nil || !ed25519.Verify(ed25519.PublicKey(pubBytes), []byte(msg), sig) {
			writeAPIError(w, r, "E-APP-05", "invalid request signature")
			return
		}

		r.Header.Set("X-Hashem-Role", devRole)
		r.Header.Set("X-Hashem-Audit-Actor", "via_app:"+devName)
		next(w, r)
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
