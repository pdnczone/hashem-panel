package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// JafarConfig is the public status returned by GET /api/jafar.
// It is never license-gated: Jafar is available to every Hashem install.
type JafarConfig struct {
	Installed        bool         `json:"installed"`
	Running          bool         `json:"running"`
	Port             int          `json:"port"`
	URL              string       `json:"url"`
	Password         string       `json:"password,omitempty"`
	Version          string       `json:"version"`
	PinnedVersion    string       `json:"pinned_version"`
	ReleasePublished bool         `json:"release_published"`
	HTTPS            bool         `json:"https"`
	Host             string       `json:"host,omitempty"`
	IsNode           bool         `json:"is_node,omitempty"`
	CentralURL       string       `json:"central_url,omitempty"`
	FleetSocket      string       `json:"fleet_socket,omitempty"`
	InstallSource    string       `json:"install_source,omitempty"`
	Health           *JafarHealth `json:"health,omitempty"`
}

// JafarHealth is /opt/jafar/status.json (schema 1). Contains no IPs or secrets.
type JafarHealth struct {
	Schema       int                 `json:"schema"`
	GeneratedAt  int64               `json:"generated_at"`
	JafarVersion string              `json:"jafar_version"`
	Interval     int64               `json:"interval"`
	LastScanAt   *int64              `json:"last_scan_at"`
	ServersReady int                 `json:"servers_ready"`
	ServersTotal int                 `json:"servers_total"`
	TopSNIs      []JafarTopSNI       `json:"top_snis"`
	XrayTunnels  []JafarTunnelStatus `json:"xray_tunnels"`
	Stale        bool                `json:"stale"`
}

type JafarTopSNI struct {
	Domain     string `json:"domain"`
	Grade      string `json:"grade"`
	LatencyMs  int    `json:"latency_ms"`
	PairsOK    int    `json:"pairs_ok"`
	PairsTotal int    `json:"pairs_total"`
}

type JafarTunnelStatus struct {
	TunnelID string `json:"tunnel_id"`
	Name     string `json:"name"`
	SNI      string `json:"sni"`
	Grade    string `json:"grade"`
	State    string `json:"state"` // ok | degraded | failing
}

// Paths & hooks are vars so hermetic tests can point them at temp dirs without
// touching /opt, /var/opt, /etc/systemd or the network.
var (
	jafarDir          = "/opt/jafar"
	jafarDataDir      = "/var/opt/jafar"
	jafarUnitPath     = "/etc/systemd/system/jafar.service"
	jafarTLSDropIn    = "/etc/systemd/system/jafar.service.d/hashem-tls.conf"
	jafarInstallMu    sync.Mutex
	jafarTLSMu        sync.Mutex
	jafarUpgradeDelay = 2 * time.Minute

	jafarSystemctlHook = func(args ...string) error {
		_, err := runCmdTimeout(30*time.Second, "systemctl", args...)
		return err
	}
	jafarSystemctlActive = func() bool {
		_, err := runCmdTimeout(10*time.Second, "systemctl", "is-active", "--quiet", "jafar.service")
		return err == nil
	}
	jafarRunInstaller = func(script string, args ...string) ([]byte, error) {
		argv := append([]string{script}, args...)
		return runCmdTimeout(10*time.Minute, "bash", argv...)
	}
	jafarHTTPClient = &http.Client{Timeout: 5 * time.Minute}
)

const (
	jafarStartWait    = 25 * time.Second
	jafarMaxUploadLen = 128 << 20 // 128 MiB cap for offline bundle uploads
	jafarSSOTTL       = 60 * time.Second
)

func jafarStatusPath() string      { return filepath.Join(jafarDir, "status.json") }
func jafarCredentialsPath() string { return filepath.Join(jafarDir, "credentials.txt") }
func jafarBundleStamp() string     { return filepath.Join(jafarDir, ".hashem-bundle") }
func jafarFleetTokenPath() string  { return filepath.Join(jafarDir, "fleet.token") }
func jafarIssuerPubPath() string   { return filepath.Join(jafarDir, "hashem-issuer.pub") }
func jafarSSOKeyPath() string      { return filepath.Join(configDir, "jafar-sso.key") }
func jafarTLSCertPath() string     { return filepath.Join(jafarDir, "certs", "hashem.crt") }
func jafarTLSKeyPath() string      { return filepath.Join(jafarDir, "certs", "hashem.key") }

func jafarInstalled() bool {
	st, err := os.Stat(jafarUnitPath)
	return err == nil && !st.IsDir()
}

// readJafarHealth reads /opt/jafar/status.json (schema 1) with a 256 KiB cap.
func readJafarHealth(now time.Time) *JafarHealth {
	f, err := os.Open(jafarStatusPath())
	if err != nil {
		return nil
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 256<<10+1))
	if err != nil || len(data) > 256<<10 {
		return nil
	}
	var h JafarHealth
	if json.Unmarshal(data, &h) != nil || h.Schema != 1 || h.GeneratedAt <= 0 {
		return nil
	}
	if len(h.TopSNIs) > 3 {
		h.TopSNIs = h.TopSNIs[:3]
	}
	limit := 3 * h.Interval
	if limit < 900 {
		limit = 900
	}
	h.Stale = now.Unix()-h.GeneratedAt > limit
	return &h
}

func jafarTLSDropInBody() string {
	return "# Written by the Hashem panel: Jafar serves HTTPS with the panel's certificate.\n" +
		"[Service]\n" +
		"Environment=JAFAR_USE_HTTPS=1\n" +
		"Environment=JAFAR_SSL_CERT=" + jafarTLSCertPath() + "\n" +
		"Environment=JAFAR_SSL_KEY=" + jafarTLSKeyPath() + "\n"
}

func jafarTLSActive() bool {
	_, err := os.Stat(jafarTLSDropIn)
	return err == nil
}

// syncJafarTLS mirrors the panel's TLS certificate into Jafar's systemd drop-in,
// matching syncSentinelTLS.
func syncJafarTLS() bool {
	jafarTLSMu.Lock()
	defer jafarTLSMu.Unlock()
	if !jafarInstalled() {
		return false
	}
	var crt, key []byte
	if tlsHasCert() {
		c, err1 := os.ReadFile(tlsCertFile())
		k, err2 := os.ReadFile(tlsKeyFile())
		if err1 == nil && err2 == nil {
			if _, err := tls.X509KeyPair(c, k); err == nil {
				crt, key = c, k
			}
		}
	}
	curDropIn, _ := os.ReadFile(jafarTLSDropIn)
	if crt == nil {
		if len(curDropIn) == 0 {
			return false
		}
		_ = os.Remove(jafarTLSDropIn)
		_ = os.Remove(jafarTLSCertPath())
		_ = os.Remove(jafarTLSKeyPath())
	} else {
		curCrt, _ := os.ReadFile(jafarTLSCertPath())
		curKey, _ := os.ReadFile(jafarTLSKeyPath())
		if string(curDropIn) == jafarTLSDropInBody() && bytes.Equal(curCrt, crt) && bytes.Equal(curKey, key) {
			return false
		}
		if err := os.MkdirAll(filepath.Dir(jafarTLSCertPath()), 0700); err != nil {
			recordError("E-JAFAR-03", "jafar TLS", err.Error())
			return false
		}
		if err := os.WriteFile(jafarTLSKeyPath(), key, 0600); err != nil {
			recordError("E-JAFAR-03", "jafar TLS", err.Error())
			return false
		}
		if err := os.WriteFile(jafarTLSCertPath(), crt, 0600); err != nil {
			recordError("E-JAFAR-03", "jafar TLS", err.Error())
			return false
		}
		if err := os.MkdirAll(filepath.Dir(jafarTLSDropIn), 0755); err != nil {
			recordError("E-JAFAR-03", "jafar TLS", err.Error())
			return false
		}
		if err := os.WriteFile(jafarTLSDropIn, []byte(jafarTLSDropInBody()), 0644); err != nil {
			recordError("E-JAFAR-03", "jafar TLS", err.Error())
			return false
		}
	}
	_ = jafarSystemctlHook("daemon-reload")
	_ = jafarSystemctlHook("try-restart", "jafar.service")
	return true
}

// pickRandomJafarPort allocates a free port in 30000-39999, explicitly avoiding
// Hashem's own HTTP/HTTPS ports and Sentinel's port.
func pickRandomJafarPort() (int, error) {
	sentPort, _, _, _ := readSentinelCredentials()
	mu.Lock()
	panelPort := cfg.Port
	panelTLS := tlsPortOf(cfg.TLSPort)
	mu.Unlock()
	for i := 0; i < 100; i++ {
		cand, err := PickRandomSentinelPort(30000, 39999)
		if err != nil {
			return 0, err
		}
		if cand == sentPort || cand == panelPort || cand == panelTLS {
			continue
		}
		return cand, nil
	}
	return 0, fmt.Errorf("could not allocate a Jafar port distinct from Hashem/Sentinel")
}

func readJafarCredentials() (port int, password string, ok bool) {
	data, err := os.ReadFile(jafarCredentialsPath())
	if err != nil {
		return 0, "", false
	}
	for _, line := range strings.Split(string(data), "\n") {
		parts := strings.SplitN(strings.TrimSpace(line), "=", 2)
		if len(parts) != 2 {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(parts[0])) {
		case "port":
			fmt.Sscanf(strings.TrimSpace(parts[1]), "%d", &port)
		case "password":
			password = strings.TrimSpace(parts[1])
		}
	}
	return port, password, port > 0
}

func jafarPortOpen(port int) bool {
	if port <= 0 {
		return false
	}
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 400*time.Millisecond)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func waitJafarPort(want bool, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		port, _, _ := readJafarCredentials()
		if port > 0 && jafarPortOpen(port) == want {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(250 * time.Millisecond)
	}
}

// ---- Dedicated Ed25519 SSO keypair (never reuses node.key) ----

// rotateJafarSSOKey generates a fresh Ed25519 keypair at /etc/gre-panel/jafar-sso.key
// (0600) and writes only the public key to /opt/jafar/hashem-issuer.pub.
func rotateJafarSSOKey() (ed25519.PublicKey, error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	privB64 := base64.StdEncoding.EncodeToString(priv) + "\n"
	if err := writeFile0600(jafarSSOKeyPath(), []byte(privB64)); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(jafarDir, 0755); err != nil {
		return nil, err
	}
	pubB64 := base64.StdEncoding.EncodeToString(pub) + "\n"
	if err := os.WriteFile(jafarIssuerPubPath(), []byte(pubB64), 0644); err != nil {
		return nil, err
	}
	return pub, nil
}

func loadJafarSSOPrivKey() (ed25519.PrivateKey, error) {
	b, err := os.ReadFile(jafarSSOKeyPath())
	if err != nil {
		return nil, err
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(raw) != ed25519.PrivateKeySize {
		return nil, fmt.Errorf("corrupt jafar-sso.key")
	}
	return ed25519.PrivateKey(raw), nil
}

// JafarSSOPayload is signed with Hashem's dedicated jafar-sso.key.
type JafarSSOPayload struct {
	Iss       string `json:"iss"`
	Sub       string `json:"sub"`
	Role      string `json:"role"` // "admin" | "viewer"
	JTI       string `json:"jti"`
	Iat       int64  `json:"iat"`
	Exp       int64  `json:"exp"`
	Theme     string `json:"theme,omitempty"`
	Lang      string `json:"lang,omitempty"`
	ReturnURL string `json:"return_url,omitempty"`
}

// mintJafarSSOToken creates a short-lived (60s), single-use, Ed25519-signed token:
// jfsso1.<base64url(payload)>.<base64url(sig)>.
func mintJafarSSOToken(sub, role, theme, lang, returnURL string, now time.Time) (string, JafarSSOPayload, error) {
	priv, err := loadJafarSSOPrivKey()
	if err != nil {
		return "", JafarSSOPayload{}, err
	}
	if role != "admin" && role != "viewer" {
		role = "viewer"
	}
	jtiBytes := make([]byte, 16)
	if _, err := rand.Read(jtiBytes); err != nil {
		return "", JafarSSOPayload{}, err
	}
	mh := getMachineHash()
	if len(mh) > 12 {
		mh = mh[:12]
	}
	payload := JafarSSOPayload{
		Iss:       "hashem:" + mh,
		Sub:       sub,
		Role:      role,
		JTI:       hex.EncodeToString(jtiBytes),
		Iat:       now.Unix(),
		Exp:       now.Add(jafarSSOTTL).Unix(),
		Theme:     theme,
		Lang:      lang,
		ReturnURL: returnURL,
	}
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return "", JafarSSOPayload{}, err
	}
	encPayload := base64.RawURLEncoding.EncodeToString(rawPayload)
	sig := ed25519.Sign(priv, []byte("jfsso1."+encPayload))
	encSig := base64.RawURLEncoding.EncodeToString(sig)
	return "jfsso1." + encPayload + "." + encSig, payload, nil
}

// ---- Bundle download (GitHub + dlMirror fallback), SHA-256 verification & unpack ----

func downloadJafarBundle(ctx context.Context, arch string) (bundlePath, sourceURL string, err error) {
	wantHash, err := jafarExpectedSHA256(arch)
	if err != nil {
		return "", "", err
	}
	urls := jafarReleaseURLs(arch)
	var lastErr error
	for _, u := range urls {
		tmp, err := os.CreateTemp("", "jafar-bundle-*.tar.gz")
		if err != nil {
			return "", "", err
		}
		tmpPath := tmp.Name()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			lastErr = err
			continue
		}
		resp, err := jafarHTTPClient.Do(req)
		if err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			lastErr = err
			continue
		}
		if resp.StatusCode != http.StatusOK {
			_ = resp.Body.Close()
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			lastErr = fmt.Errorf("HTTP %d from %s", resp.StatusCode, u)
			continue
		}
		_, copyErr := io.Copy(tmp, io.LimitReader(resp.Body, jafarMaxUploadLen+1))
		_ = resp.Body.Close()
		_ = tmp.Close()
		if copyErr != nil {
			_ = os.Remove(tmpPath)
			lastErr = copyErr
			continue
		}
		if _, err := verifyFileSHA256(tmpPath, wantHash); err != nil {
			_ = os.Remove(tmpPath)
			return "", u, err // wrong hash = immediate refuse
		}
		return tmpPath, u, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("no download URLs available")
	}
	return "", "", lastErr
}

func extractJafarTarGz(tarPath, destDir string) error {
	f, err := os.Open(tarPath)
	if err != nil {
		return err
	}
	defer f.Close()
	gzr, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("invalid gzip bundle: %v", err)
	}
	defer gzr.Close()
	tr := tar.NewReader(gzr)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return fmt.Errorf("tar read error: %v", err)
		}
		cleanRel := filepath.Clean(hdr.Name)
		if strings.HasPrefix(cleanRel, "..") || strings.HasPrefix(cleanRel, "/") {
			continue
		}
		target := filepath.Join(destDir, cleanRel)
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
				return err
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_RDWR|os.O_TRUNC, os.FileMode(hdr.Mode)&0777)
			if err != nil {
				return err
			}
			if _, err := io.Copy(out, tr); err != nil {
				_ = out.Close()
				return err
			}
			_ = out.Close()
			if strings.HasSuffix(target, ".sh") {
				_ = os.Chmod(target, 0755)
			}
		}
	}
	return nil
}

// installJafarFromFile verifies SHA-256 of bundlePath, unpacks into jafarDir,
// rotates the dedicated SSO key and fleet token, runs install.sh, syncs TLS,
// and writes the .hashem-bundle version stamp.
func installJafarFromFile(bundlePath, arch, sourceLabel string) (JafarConfig, error) {
	if !jafarInstallMu.TryLock() {
		return JafarConfig{}, fmt.Errorf("already_running")
	}
	defer jafarInstallMu.Unlock()

	wantHash, err := jafarExpectedSHA256(arch)
	if err != nil {
		return JafarConfig{}, err
	}
	if _, err := verifyFileSHA256(bundlePath, wantHash); err != nil {
		return JafarConfig{}, err
	}
	port, err := pickRandomJafarPort()
	if err != nil {
		return JafarConfig{}, err
	}
	if err := os.MkdirAll(jafarDir, 0755); err != nil {
		return JafarConfig{}, err
	}
	if err := os.MkdirAll(jafarDataDir, 0700); err != nil {
		return JafarConfig{}, err
	}
	if err := extractJafarTarGz(bundlePath, jafarDir); err != nil {
		return JafarConfig{}, err
	}
	if _, err := rotateJafarSSOKey(); err != nil {
		return JafarConfig{}, fmt.Errorf("sso key setup: %v", err)
	}
	if _, err := rotateJafarFleetToken(); err != nil {
		return JafarConfig{}, fmt.Errorf("fleet token setup: %v", err)
	}

	script := filepath.Join(jafarDir, "install.sh")
	if out, err := jafarRunInstaller(script, "--yes", "--port", fmt.Sprintf("%d", port), "--data-dir", jafarDataDir); err != nil {
		return JafarConfig{}, fmt.Errorf("installer failed: %v: %s", err, trimLen(strings.TrimSpace(string(out)), 1000))
	}
	_ = os.WriteFile(jafarBundleStamp(), []byte(jafarPinnedVersion+"\n"), 0644)
	syncJafarTLS()
	_ = startJafarFleetServer()

	st := GetJafarStatus()
	st.InstallSource = sourceLabel
	return st, nil
}

// upgradeJafarIfStale downloads and installs a newer pinned Jafar version when
// Hashem itself was upgraded. Never runs if Jafar is not installed; a stopped
// Jafar stays stopped.
func upgradeJafarIfStale() bool {
	if jafarUpgradeDelay > 0 {
		time.Sleep(jafarUpgradeDelay)
	}
	if !jafarInstalled() {
		return false
	}
	if b, _ := os.ReadFile(jafarBundleStamp()); strings.TrimSpace(string(b)) == jafarPinnedVersion {
		return false
	}
	wasRunning := jafarSystemctlActive()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	bundlePath, src, err := downloadJafarBundle(ctx, runtime.GOARCH)
	if err != nil {
		recordError("E-JAFAR-02", "jafar upgrade", err.Error())
		return false
	}
	defer os.Remove(bundlePath)
	if _, err := installJafarFromFile(bundlePath, runtime.GOARCH, src); err != nil {
		recordError("E-JAFAR-02", "jafar upgrade", err.Error())
		if wasRunning {
			_ = jafarSystemctlHook("start", "jafar.service")
		}
		return false
	}
	if !wasRunning {
		_ = jafarSystemctlHook("stop", "jafar.service")
	}
	return true
}

// GetJafarStatus returns the current Jafar addon status.
func GetJafarStatus() JafarConfig {
	st := localStatus()
	self, _ := nodeSelfLoad()
	out := JafarConfig{
		Version:          jafarPinnedVersion,
		PinnedVersion:    jafarPinnedVersion,
		ReleasePublished: jafarReleasePublished,
		FleetSocket:      jafarFleetAddr(),
	}
	if self.Role == nodeRoleNode {
		out.IsNode = true
		out.CentralURL = self.Central
		return out
	}
	out.Installed = jafarInstalled()
	if !out.Installed {
		return out
	}
	if h := readJafarHealth(time.Now()); h != nil {
		out.Health = h
		if h.JafarVersion != "" {
			out.Version = h.JafarVersion
		}
	}
	out.Port, out.Password, _ = readJafarCredentials()
	if out.Port > 0 {
		out.Running = jafarPortOpen(out.Port) || jafarSystemctlActive()
		pubHost := st.LocalPub
		if pubHost == "" {
			pubHost = detectPublicIPCached()
		}
		if pubHost == "" {
			pubHost = "127.0.0.1"
		}
		scheme := "http://"
		if jafarTLSActive() {
			out.HTTPS = true
			scheme = "https://"
			if m := tlsMetaLoad(); m != nil && m.Domain != "" {
				out.Host = m.Domain
				pubHost = m.Domain
			}
		}
		out.URL = scheme + hostPort(pubHost, out.Port) + "/"
	}
	return out
}

// ---- HTTP Handlers ----

func handleJafarGet(w http.ResponseWriter, r *http.Request) {
	st := GetJafarStatus()
	if botRelayed(r) {
		st.Password = ""
	}
	writeJSON(w, st)
}

func handleJafarPost(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Action string `json:"action"`
		Purge  bool   `json:"purge"`
		File   string `json:"file"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil {
		writeAPIError(w, r, "E-JAFAR-06", "invalid json body")
		return
	}
	self, _ := nodeSelfLoad()
	if self.Role == nodeRoleNode && body.Action != "status" {
		writeAPIError(w, r, "E-JAFAR-07", "install Jafar on your central panel: "+self.Central)
		return
	}

	act := strings.ToLower(strings.TrimSpace(body.Action))
	switch act {
	case "status":
		writeJSON(w, GetJafarStatus())

	case "install":
		var bundlePath, src string
		var err error
		if strings.TrimSpace(body.File) != "" {
			bundlePath = strings.TrimSpace(body.File)
			src = "local-file"
		} else {
			if !jafarReleasePublished {
				writeAPIError(w, r, "E-JAFAR-02", "No Jafar release pinned yet. Use offline install (--file or upload) with a verified bundle.")
				return
			}
			bundlePath, src, err = downloadJafarBundle(r.Context(), runtime.GOARCH)
			if err != nil {
				writeAPIError(w, r, "E-JAFAR-02", err.Error())
				return
			}
			defer os.Remove(bundlePath)
		}
		stNow, err := installJafarFromFile(bundlePath, runtime.GOARCH, src)
		if err != nil {
			if err.Error() == "already_running" {
				writeAPIError(w, r, "E-JAFAR-05", "")
				return
			}
			writeAPIError(w, r, "E-JAFAR-02", err.Error())
			return
		}
		writeJSON(w, map[string]any{
			"status":  "ok",
			"message": fmt.Sprintf("Jafar %s installed on port %d", stNow.Version, stNow.Port),
			"data":    stNow,
		})

	case "start", "stop", "restart":
		if !jafarInstalled() {
			writeAPIError(w, r, "E-JAFAR-04", "")
			return
		}
		if err := jafarSystemctlHook(act, "jafar.service"); err != nil {
			writeAPIError(w, r, "E-JAFAR-03", err.Error())
			return
		}
		writeJSON(w, map[string]any{"status": "ok", "message": "Jafar " + act + " done", "data": GetJafarStatus()})

	case "uninstall":
		if !jafarInstalled() {
			writeAPIError(w, r, "E-JAFAR-04", "")
			return
		}
		_ = jafarSystemctlHook("disable", "--now", "jafar.service")
		if err := os.Remove(jafarUnitPath); err != nil && !os.IsNotExist(err) {
			writeAPIError(w, r, "E-JAFAR-03", err.Error())
			return
		}
		_ = os.Remove(jafarTLSDropIn)
		_ = jafarSystemctlHook("daemon-reload")
		msg := "Jafar uninstalled. Scan history is kept in " + jafarDataDir + " and reused on reinstall."
		if body.Purge {
			_ = os.RemoveAll(jafarDir)
			_ = os.RemoveAll(jafarDataDir)
			_ = os.Remove(jafarSSOKeyPath())
			msg = "Jafar uninstalled and all data purged."
		}
		writeJSON(w, map[string]any{"status": "ok", "message": msg, "data": GetJafarStatus()})

	default:
		writeAPIError(w, r, "E-JAFAR-06", fmt.Sprintf("unsupported action %q", act))
	}
}

// handleJafarUpload accepts an offline bundle upload (multipart or raw body),
// verifies its SHA-256 against the pinned hash, and installs Jafar.
func handleJafarUpload(w http.ResponseWriter, r *http.Request) {
	self, _ := nodeSelfLoad()
	if self.Role == nodeRoleNode {
		writeAPIError(w, r, "E-JAFAR-07", "install Jafar on your central panel: "+self.Central)
		return
	}
	tmp, err := os.CreateTemp("", "jafar-upload-*.tar.gz")
	if err != nil {
		writeAPIError(w, r, "E-JAFAR-02", err.Error())
		return
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	var src io.Reader = io.LimitReader(r.Body, jafarMaxUploadLen+1)
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			_ = tmp.Close()
			writeAPIError(w, r, "E-JAFAR-06", "invalid multipart upload: "+err.Error())
			return
		}
		f, _, err := r.FormFile("bundle")
		if err != nil {
			_ = tmp.Close()
			writeAPIError(w, r, "E-JAFAR-06", "missing bundle form field")
			return
		}
		defer f.Close()
		src = io.LimitReader(f, jafarMaxUploadLen+1)
	}
	if _, err := io.Copy(tmp, src); err != nil {
		_ = tmp.Close()
		writeAPIError(w, r, "E-JAFAR-02", err.Error())
		return
	}
	_ = tmp.Close()

	stNow, err := installJafarFromFile(tmpPath, runtime.GOARCH, "offline-upload")
	if err != nil {
		if err.Error() == "already_running" {
			writeAPIError(w, r, "E-JAFAR-05", "")
			return
		}
		writeAPIError(w, r, "E-JAFAR-02", err.Error())
		return
	}
	writeJSON(w, map[string]any{"status": "ok", "message": "Jafar installed from uploaded bundle", "data": stNow})
}

// handleJafarSSO mints a short-lived (60s), single-use Ed25519 SSO token for
// the logged-in Hashem user and returns the redirect URL with #token= fragment.
func handleJafarSSO(w http.ResponseWriter, r *http.Request) {
	if !jafarInstalled() {
		writeAPIError(w, r, "E-JAFAR-04", "")
		return
	}
	var body struct {
		Theme     string `json:"theme"`
		Lang      string `json:"lang"`
		ReturnURL string `json:"return_url"`
		TunnelID  string `json:"tunnel_id"`
		Role      string `json:"role"` // optional override only for tests; viewers stay viewer
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body)

	role := "admin"
	sub := "admin"
	if r.Header.Get("X-Hashem-Role") == "viewer" {
		role = "viewer"
		sub = "viewer"
	}
	tok, payload, err := mintJafarSSOToken(sub, role, body.Theme, body.Lang, body.ReturnURL, time.Now())
	if err != nil {
		writeAPIError(w, r, "E-JAFAR-03", "failed minting SSO token: "+err.Error())
		return
	}
	st := GetJafarStatus()
	u := strings.TrimRight(st.URL, "/") + "/auth/sso"
	if body.TunnelID != "" {
		u += "?tunnel=" + body.TunnelID
	}
	u += "#token=" + tok
	writeJSON(w, map[string]any{
		"status":     "ok",
		"url":        u,
		"expires_at": payload.Exp,
		"role":       payload.Role,
	})
}

// jafarCLI handles `gre-panel jafar install --file <path>` (called by hashem.sh).
func jafarCLI(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: hashem jafar <status|install [--file <path>]>")
		return 2
	}
	switch args[0] {
	case "status":
		b, _ := json.MarshalIndent(GetJafarStatus(), "", "  ")
		fmt.Println(string(b))
		return 0
	case "install":
		var file string
		for i := 1; i < len(args); i++ {
			if args[i] == "--file" && i+1 < len(args) {
				file = args[i+1]
				i++
			}
		}
		var err error
		src := "local-file"
		if file == "" {
			file, src, err = downloadJafarBundle(context.Background(), runtime.GOARCH)
			if err != nil {
				fmt.Fprintln(os.Stderr, "jafar download failed:", err)
				return 1
			}
			defer os.Remove(file)
		}
		st, err := installJafarFromFile(file, runtime.GOARCH, src)
		if err != nil {
			fmt.Fprintln(os.Stderr, "jafar install failed:", err)
			return 1
		}
		fmt.Printf("Jafar %s installed on port %d (%s)\n", st.Version, st.Port, src)
		return 0
	default:
		fmt.Fprintln(os.Stderr, "unknown jafar subcommand:", args[0])
		return 2
	}
}
