package main

// Update API: check for a newer prebuilt panel release and install it.
// Same safety rules as hashem.sh update_all(): verify download, keep local
// config (panel.json) untouched, restart the service, and
// never leave the system in a broken state on failure.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

var updateClient = &http.Client{Timeout: 25 * time.Second}

// handleVersion / latestReleaseTag (channel aware) live in update_channel.go.

// handleUpdate downloads the latest prebuilt binary for this arch,
// verifies it (non-empty ELF), swaps it in, syncs the latest hashem.sh
// next to the panel binary, and restarts the service.
const panelScriptName = "hashem.sh"

func handleUpdate(w http.ResponseWriter, r *http.Request) {
	// Optional {"tag":"vX.Y.Z"}: install that exact release, older included
	// (downgrade). No body = newest of the channel, as before.
	var req struct {
		Tag string `json:"tag"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req)
	}
	res, code, err := panelUpdate(req.Tag, cfg.Username, ClientIP(r))
	if err != nil {
		writeAPIError(w, r, code, err.Error())
		return
	}
	if res.Already {
		writeJSON(w, map[string]string{"status": "ok", "detail": res.Detail})
		return
	}
	writeJSON(w, map[string]any{"status": "ok", "detail": res.Detail, "from": res.From, "to": res.To, "guarded": res.Guarded})
	restartSoon()
}

var panelUpdateMu sync.Mutex

// panelUpdateResult is what panelUpdate did.
type panelUpdateResult struct {
	Already  bool // nothing to install: Detail says why
	Detail   string
	From, To string
	Guarded  bool
}

// panelUpdate installs release tag ("" = the newest of this server's
// channel; a tag is installed as asked, older included). It does not
// restart: the caller answers first, then calls restartSoon. The page, the
// Telegram bot, a linked Iran hub and an Iran hub of this server's tunnels
// (update_remote.go) all update through here, with the same download,
// checksum check, rollback guard and audit lines. The string is the API
// error code when it fails.
func panelUpdate(tag, who, ip string) (panelUpdateResult, string, error) {
	// one at a time: a second run (a remote hub asking again after a timeout,
	// the page and the bot at once) would replace the .bak of the first
	if !panelUpdateMu.TryLock() {
		return panelUpdateResult{}, "E-UPDATE-04", errors.New("an update is running already on this server")
	}
	defer panelUpdateMu.Unlock()
	_, asset, err := panelAsset()
	if err != nil {
		return panelUpdateResult{}, "E-UPDATE-05", err
	}
	explicit := tag != ""
	if explicit && !validTag(tag) {
		return panelUpdateResult{}, "E-UPDATE-01", errors.New("unexpected release tag")
	}
	latest := tag
	if !explicit {
		latest, _ = latestReleaseTag()
		if latest == "" {
			latest = "latest"
		}
		if latest != "latest" && !validTag(latest) {
			return panelUpdateResult{}, "E-UPDATE-01", errors.New("unexpected release tag")
		}
	}
	already := panelUpdateResult{Already: true, Detail: "already latest (" + displayVersion(panelVersion) + ")"}
	if latest != "latest" && latest == panelVersion {
		return already, "", nil
	}
	// never install something that is not newer than what is running
	// (e.g. a stable host must not be "updated" to an older tag) —
	// unless the operator picked the tag, which is how a downgrade works
	if !explicit && latest != "latest" && !updateAvailable(panelVersion, latest, updateChannel()) {
		return already, "", nil
	}

	LogSecurityAudit("update_initiated", who, ip, "from="+panelVersion+" to="+latest+" asset="+asset)

	exe, code, err := installAsset(latest, asset, who, ip)
	if err != nil {
		return panelUpdateResult{}, code, err
	}
	// Keep hashem.sh in sync with the binary
	syncPanelScriptFrom(latest)

	LogSecurityAudit("update_success", who, ip, "installed version "+latest)
	guarded := guardUpdate(exe, panelVersion, latest)
	return panelUpdateResult{Detail: "updated to " + displayVersion(latest) + " — restarting panel",
		From: displayVersion(panelVersion), To: displayVersion(latest), Guarded: guarded}, "", nil
}

// restartSoon restarts the panel a second after the answer went out.
var restartSoon = func() {
	go func() {
		time.Sleep(1000 * time.Millisecond)
		restartSelf()
	}()
}

// installAsset downloads asset of release tag ("latest": the newest), checks
// it against that release's checksums.txt, and puts it in place of the
// running binary (the old one is kept as .bak). It does not restart. The
// string is the API error code when it fails.
func installAsset(tag, asset, who, ip string) (string, string, error) {
	var dlURL string
	if tag == "latest" {
		dlURL = "https://github.com/pdnczone/hashem-panel/releases/latest/download/" + asset
	} else {
		dlURL = "https://github.com/pdnczone/hashem-panel/releases/download/" + tag + "/" + asset
	}
	tmp, err := os.CreateTemp("", "gre-panel-update-*")
	if err != nil {
		return "", "E-UPDATE-04", errors.New("no temporary file")
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	// downloadFile closes tmp only on success; this covers every failure path
	// (L21). Deferred after Remove, so it runs first; a second Close is a no-op.
	defer tmp.Close()

	if err := downloadFile(dlURL, tmp); err != nil {
		LogSecurityAudit("update_failed", who, ip, "download error: "+err.Error())
		return "", "E-UPDATE-02", err
	}

	// Verify SHA256 against the release manifest. Fail-closed: an update with
	// no manifest entry for this asset is refused (M-01) unless the operator
	// explicitly opts out with GRE_PANEL_ALLOW_UNVERIFIED_UPDATE=1.
	if err := verifyAssetChecksum(tmpPath, tag, asset); err != nil {
		LogSecurityAudit("update_checksum_failed", who, ip, "asset="+asset+" err="+err.Error())
		return "", "E-UPDATE-07", err
	}

	if err := verifyELF(tmpPath); err != nil {
		LogSecurityAudit("update_failed", who, ip, "ELF verification failed: "+err.Error())
		return "", "E-UPDATE-03", err
	}
	exe, err := os.Executable()
	if err != nil {
		return "", "E-UPDATE-04", errors.New("this program's own path is not known")
	}
	// Swap in the new binary. Keep a .bak so a bad binary can be rolled back.
	bak := exe + ".bak"
	_ = os.Remove(bak)
	if err := os.Rename(exe, bak); err != nil {
		return "", "E-UPDATE-04", err
	}
	if err := copyFile(tmpPath, exe); err != nil {
		_ = os.Rename(bak, exe) // roll back
		LogSecurityAudit("update_rollback", who, ip, "copy failed: "+err.Error())
		return "", "E-UPDATE-04", err
	}
	_ = os.Chmod(exe, 0755)
	return exe, "", nil
}

// assetFor is the release asset of a build ("gre-panel" | "hashem-node")
// for this machine.
func assetFor(name string) (string, error) {
	switch runtime.GOARCH {
	case "amd64", "arm64":
		return name + "-linux-" + runtime.GOARCH, nil
	}
	return "", fmt.Errorf("unsupported arch for update: %s", runtime.GOARCH)
}

// handleUpdateKind (POST /api/update/kind {"kind":"core"|"panel"}) swaps this
// server between the node core and the panel: the other build of the release
// it runs, same files, same unit. To a core only on a node: a core is
// managed by its central, and a server with neither would have no page at
// all.
func handleUpdateKind(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kind string `json:"kind"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req)
	name := ""
	switch req.Kind {
	case nodeKindCore:
		name = "hashem-node"
	case "panel":
		name = "gre-panel"
	default:
		writeAPIError(w, r, "E-UPDATE-01", "kind: core or panel")
		return
	}
	if name == binName() {
		writeJSON(w, map[string]string{"status": "ok", "detail": "this server is already a " + req.Kind})
		return
	}
	if self, err := nodeSelfLoad(); req.Kind == nodeKindCore && (err != nil || self.Role != nodeRoleNode) {
		writeAPIError(w, r, "E-UPDATE-01", "only a node of a central can become a core: a core has no web panel of its own")
		return
	}
	tag := runningReleaseTag()
	if tag == "" {
		writeAPIError(w, r, "E-UPDATE-01", "this build ("+panelVersion+") is not a release: update this server first")
		return
	}
	asset, err := assetFor(name)
	if err != nil {
		writeAPIError(w, r, "E-UPDATE-05", err.Error())
		return
	}
	who := cfg.Username
	if nodeRelayed(r) {
		who = "central"
	}
	LogSecurityAudit("kind_change", who, ClientIP(r), "to="+req.Kind+" asset="+asset+" release="+tag)
	exe, code, err := installAsset(tag, asset, who, ClientIP(r))
	if err != nil {
		writeAPIError(w, r, code, err.Error())
		return
	}
	guarded := guardUpdate(exe, panelVersion, tag)
	detail := "this server is now a node core: its web panel is gone, the central manages it"
	if req.Kind == "panel" {
		detail = "the web panel is installed on this server; `hashem` on it shows the address and sets the password"
	}
	writeJSON(w, map[string]any{"status": "ok", "detail": detail, "kind": req.Kind, "guarded": guarded})
	go func() {
		time.Sleep(1000 * time.Millisecond)
		restartSelf()
	}()
}

// panelAsset maps runtime arch to the release asset name.
func panelAsset() (arch, asset string, err error) {
	// a core updates to a core: binName is "hashem-node" on that build
	asset, err = assetFor(binName())
	return runtime.GOARCH, asset, err
}

// isOfficialGitHubURL restricts downloads to official GitHub repositories only (CWE-494)
func isOfficialGitHubURL(u string) bool {
	parsed, err := url.Parse(u)
	if err != nil {
		return false
	}
	host := strings.ToLower(parsed.Host)
	if host == "pdnczone.com" {
		return parsed.Scheme == "https" && strings.HasPrefix(parsed.Path, "/dl/")
	}
	return host == "github.com" || host == "raw.githubusercontent.com" ||
		host == "api.github.com" || host == "objects.githubusercontent.com" ||
		host == "mirror.ghproxy.com" || host == "ghproxy.net" ||
		host == "gh.ddlc.top" || host == "fastly.jsdelivr.net"
}

// manifestFetcher is swapped in tests.
var manifestFetcher = fetchChecksumManifest

// verifyAssetChecksum checks tmpPath against the release's checksum manifest.
// Missing manifest / missing entry => error (fail-closed) unless
// GRE_PANEL_ALLOW_UNVERIFIED_UPDATE=1.
func verifyAssetChecksum(tmpPath, tag, asset string) error {
	allowUnverified := os.Getenv("GRE_PANEL_ALLOW_UNVERIFIED_UPDATE") == "1"
	manifest, ferr := manifestFetcher(tag)
	expected, ok := "", false
	if manifest != nil {
		expected, ok = manifest[asset]
	}
	if !ok {
		if allowUnverified {
			LogSecurityAudit("update_unverified_allowed", "system", "local", "asset="+asset)
			return nil
		}
		if ferr != nil {
			return fmt.Errorf("refusing unverified update: checksum manifest unavailable (%v)", ferr)
		}
		return fmt.Errorf("refusing unverified update: no checksum entry for %s", asset)
	}
	if err := VerifyFileSHA256(tmpPath, expected); err != nil {
		return err
	}
	LogSecurityAudit("update_checksum_verified", "system", "local", "asset="+asset+" sha256="+expected)
	return nil
}

// fetchChecksumManifest downloads checksums.txt or SHA256SUMS from the release.
// Only from GitHub itself or the author's own mirror of it (dlMirror): the
// binary may come through a third-party mirror, and a manifest from the same
// mirror could simply match a forged binary.
// If GitHub is unreachable the update fails closed (see verifyAssetChecksum).
func fetchChecksumManifest(tag string) (map[string]string, error) {
	base := "https://github.com/pdnczone/hashem-panel/releases/download/" + tag + "/"
	if tag == "latest" || tag == "" {
		base = "https://github.com/pdnczone/hashem-panel/releases/latest/download/"
	}
	var candidates []string
	for _, name := range []string{"checksums.txt", "SHA256SUMS"} {
		candidates = append(candidates, base+name)
	}
	for _, name := range []string{"checksums.txt", "SHA256SUMS"} {
		candidates = append(candidates, mirrorURL(base+name))
	}
	client := &http.Client{Timeout: 30 * time.Second}
	for _, u := range candidates {
		resp, err := client.Get(u)
		if err != nil {
			continue
		}
		if resp.StatusCode == http.StatusOK {
			data, rerr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			resp.Body.Close()
			if rerr == nil && len(data) > 0 {
				if m := ParseChecksumManifest(string(data)); len(m) > 0 {
					return m, nil
				}
			}
			continue
		}
		resp.Body.Close()
	}
	return nil, fmt.Errorf("no checksum manifest found")
}

func downloadFile(rawURL string, tmp *os.File) error {
	if !isOfficialGitHubURL(rawURL) {
		return fmt.Errorf("untrusted download URL domain: %s", rawURL)
	}

	// The author's own mirror (dlMirror) for every GitHub URL; third-party
	// mirrors only for release assets, which are then checked against the
	// checksum manifest from GitHub or the author's mirror.
	// raw.githubusercontent.com files (hashem.sh from main) have no checksum,
	// so for them TLS to GitHub or pdnczone.com is the only integrity check
	// and a third-party mirror could serve anything.
	urlsToTry := withMirror(rawURL)
	if strings.HasPrefix(rawURL, "https://github.com/") {
		urlsToTry = append(urlsToTry,
			"https://mirror.ghproxy.com/"+rawURL,
			"https://ghproxy.net/"+rawURL,
			"https://gh.ddlc.top/"+rawURL,
		)
	}

	client := &http.Client{Timeout: 60 * time.Second}
	var lastErr error

	for _, tryURL := range urlsToTry {
		for attempt := 1; attempt <= 2; attempt++ {
			req, err := http.NewRequest("GET", tryURL, nil)
			if err != nil {
				lastErr = err
				continue
			}
			req.Header.Set("User-Agent", "hashem-panel-updater/"+panelVersion)

			resp, err := client.Do(req)
			if err != nil {
				lastErr = err
				time.Sleep(300 * time.Millisecond)
				continue
			}

			if resp.StatusCode != http.StatusOK {
				resp.Body.Close()
				lastErr = fmt.Errorf("http %s from %s", resp.Status, tryURL)
				time.Sleep(300 * time.Millisecond)
				continue
			}

			// Clear temp file in case previous attempt wrote partial data
			if _, err := tmp.Seek(0, 0); err == nil {
				_ = tmp.Truncate(0)
			}
			if _, err := io.Copy(tmp, resp.Body); err != nil {
				resp.Body.Close()
				lastErr = err
				continue
			}
			resp.Body.Close()
			return tmp.Close()
		}
	}

	return fmt.Errorf("download failed across all mirrors: %v", lastErr)
}

// verifyELF rejects empty files and non-ELF downloads (e.g. an HTML
// error page from a stale release redirect).
func verifyELF(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	magic := make([]byte, 4)
	n, err := io.ReadFull(f, magic)
	if err != nil || n != 4 {
		return fmt.Errorf("file too small")
	}
	if magic[0] != 0x7f || magic[1] != 'E' || magic[2] != 'L' || magic[3] != 'F' {
		return fmt.Errorf("not an ELF binary")
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0755)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}

// restartSelf restarts the systemd unit when present, otherwise re-execs
// the new binary in place (dev / non-systemd environments).
func restartSelf() {
	if _, err := exec.LookPath("systemctl"); err == nil {
		_ = exec.Command("systemctl", "restart", "--no-block", "gre-panel").Run()
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	// Best effort: start the new binary; the old process exits.
	_ = exec.Command(exe).Start()
	os.Exit(0)
}

// sessionFile returns the path of the server-side session store.
func sessionFile() string { return filepath.Join(configDir, "sessions.json") }

// ---- hashem.sh sync (keeps server script in step with the binary) ----

// syncPanelScript refreshes hashem.sh from the running binary's own release.
func syncPanelScript() { syncPanelScriptFrom(runningReleaseTag()) }

// syncPanelScriptFrom downloads hashem.sh from release `tag` (checksum
// verified; main only if the tag has no such asset), syntax-checks
// it with `bash -n`, and installs it where greScriptPath() reads from
// (next to the running binary on servers).
// best-effort: never blocks the binary update.
func syncPanelScriptFrom(tag string) {
	target := greScriptTarget()
	if target == "" {
		return
	}
	dir := filepath.Dir(target)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0755); err != nil {
			recordError("E-UPDATE-06", "script-sync", "mkdir "+dir+": "+err.Error())
			return
		}
	}
	tmp, err := os.CreateTemp("", "hashem-*.sh")
	if err != nil {
		recordError("E-UPDATE-06", "script-sync", "tmpfile: "+err.Error())
		return
	}
	tmpPath := tmp.Name()
	_ = tmp.Close()
	defer func() { _ = os.Remove(tmpPath) }()
	if err := fetchScript(tag, "hashem.sh", scriptURL, tmpPath); err != nil {
		recordError("E-UPDATE-06", "script-sync", "download: "+err.Error())
		return
	}
	// Verify script integrity: minimum size and shebang check (CWE-95)
	content, err := os.ReadFile(tmpPath)
	if err != nil || len(content) < 500 || (!strings.HasPrefix(string(content), "#!/bin/bash") && !strings.HasPrefix(string(content), "#!/usr/bin/env bash")) {
		recordError("E-UPDATE-06", "script-sync", "integrity check failed: invalid or corrupt script header")
		return
	}
	chk := exec.Command("bash", "-n", tmpPath)
	if out, err := chk.CombinedOutput(); err != nil {
		recordError("E-UPDATE-06", "script-sync", "bash -n failed: "+string(out))
		return
	}
	if err := copyFile(tmpPath, target); err != nil {
		recordError("E-UPDATE-06", "script-sync", "install: "+err.Error())
		return
	}
	_ = os.Chmod(target, 0755)
	LogSecurityAudit("script_synced", "system", "local", "target="+target)
	// Migrate servers to the new name: refresh the hashem copies + legacy
	// gre.sh symlink, and drop a stale standalone gre.sh file (symlink wins
	// so old lookup paths keep working).
	for _, p := range []string{"/usr/local/bin/hashem.sh", "/usr/local/bin/hashem"} {
		if p == target {
			continue
		}
		if err := copyFile(tmpPath, p); err == nil {
			_ = os.Chmod(p, 0755)
		}
	}
	_ = os.Remove("/usr/local/bin/gre.sh")
	_ = os.Symlink("/usr/local/bin/hashem.sh", "/usr/local/bin/gre.sh")
}

const scriptURL = "https://raw.githubusercontent.com/pdnczone/hashem-panel/main/hashem.sh"

// greScriptURL stays as an alias: releases before the rename shipped gre.sh,
// and external tools may import the name.
const greScriptURL = scriptURL

var (
	_ = greScriptURL
	_ = sessionCount
)

func mustOpen(path string) *os.File {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0644)
	if err == nil {
		return f
	}
	f2, _ := os.Create(path)
	return f2
}

// sessionStore is the persisted set of valid session tokens.
type sessionStore struct {
	Tokens map[string]int64 `json:"tokens"` // token -> expires unix
}

func loadSessions() sessionStore {
	s := sessionStore{Tokens: map[string]int64{}}
	data, err := os.ReadFile(sessionFile())
	if err != nil {
		return s
	}
	_ = json.Unmarshal(data, &s)
	if s.Tokens == nil {
		s.Tokens = map[string]int64{}
	}
	return s
}

func (s sessionStore) save() {
	_ = writeFileAtomic(sessionFile(), mustJSON(s), 0600)
}

// pruneExpired drops expired tokens; true if anything changed.
func (s sessionStore) pruneExpired() bool {
	now := time.Now().Unix()
	changed := false
	for tok, exp := range s.Tokens {
		if exp < now {
			delete(s.Tokens, tok)
			changed = true
		}
	}
	return changed
}

// sessionLifetime is 24 hours (absolute expiry from login).
const (
	sessionLifetime = int64(24 * 3600)
	maxSessions     = 128
)

func validSession(token string) bool {
	if token == "" {
		return false
	}
	mu.Lock()
	defer mu.Unlock()
	s := loadSessions()
	exp, ok := s.Tokens[token]
	if !ok || exp < time.Now().Unix() {
		return false
	}
	return true
}

func addSession(token string) {
	mu.Lock()
	defer mu.Unlock()
	s := loadSessions()
	s.pruneExpired()
	for len(s.Tokens) >= maxSessions {
		var oldestTok string
		var oldestExp int64
		for t, e := range s.Tokens {
			if oldestTok == "" || e < oldestExp {
				oldestTok, oldestExp = t, e
			}
		}
		delete(s.Tokens, oldestTok)
	}
	s.Tokens[token] = time.Now().Unix() + sessionLifetime
	s.save()
}

func dropSession(token string) bool {
	if token == "" {
		return false
	}
	mu.Lock()
	defer mu.Unlock()
	s := loadSessions()
	if _, ok := s.Tokens[token]; !ok {
		return false
	}
	delete(s.Tokens, token)
	s.save()
	return true
}

func dropAllSessions() {
	mu.Lock()
	sessionStore{Tokens: map[string]int64{}}.save()
	mu.Unlock()
	dropAllIdle()
}

func sessionCount() int {
	mu.Lock()
	defer mu.Unlock()
	s := loadSessions()
	if s.pruneExpired() {
		s.save()
	}
	n := 0
	for range s.Tokens {
		n++
	}
	return n
}
