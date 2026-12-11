package main

// The license lock. A server that runs on a license which then stops counting
// (expired three days ago or more, or revoked, put over its server limit or
// called expired by the author's license service) stops every Hashem tunnel,
// and its panel answers only the license screen until a valid license is
// activated. Revoked locks at once; the others get licenseGrace, with a
// warning in the panel. A server that never had a license is never locked
// (free: one tunnel). Removing the key does not lift a lock: only a valid
// license does.
//
// The tunnels are stopped by `hashem license lock`: every Hashem unit gets a
// drop-in that keeps it from starting while licenseLockFlag exists (so no
// watchdog, autopilot or reboot starts one again), and is stopped. Nothing is
// removed: `hashem license unlock` starts again what is enabled.

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	licenseGrace     = 3 * 24 * time.Hour
	licenseLockEvery = 15 * time.Minute
)

type licenseLockState struct {
	Reason string `json:"reason,omitempty"` // expired | revoked | over_limit
	Since  int64  `json:"since,omitempty"`  // when the license stopped counting
	LockAt int64  `json:"lock_at,omitempty"`
	Locked bool   `json:"locked,omitempty"`
	ID     string `json:"id,omitempty"` // licenseID of the key that stopped counting
}

var (
	licenseLocked atomic.Bool
	licenseLockMu sync.Mutex
)

func licenseLockPath() string { return filepath.Join(configDir, "license_lock.json") }
func licenseLockFlag() string { return filepath.Join(configDir, "license.locked") }

func readLicenseLock() licenseLockState {
	var st licenseLockState
	if b, err := os.ReadFile(licenseLockPath()); err == nil {
		_ = json.Unmarshal(b, &st)
	}
	return st
}

// licenseStanding is why the installed license stopped counting; "" while it
// counts, and for a key that is not a license for this server.
func licenseStanding(token string, now time.Time) string {
	if token == "" {
		return ""
	}
	p, err := decodeLicenseKey(token)
	if err != nil || !licenseForThisMachine(p) {
		return ""
	}
	switch st := licenseStatusState(token); st {
	case "revoked", "over_limit", "expired":
		return st
	}
	if p.ExpiresAt > 0 && now.Unix() > p.ExpiresAt {
		return "expired"
	}
	return ""
}

// nextLicenseLock is the lock state after old, for the key token (pure: tests
// drive it with any clock).
func nextLicenseLock(old licenseLockState, token string, now time.Time) licenseLockState {
	reason := licenseStanding(token, now)
	st := old
	switch {
	case reason != "":
		// the grace counts from when this server saw it (a server updated
		// long after its key expired still gets its three days)
		if st.Reason != reason {
			st = licenseLockState{Reason: reason, Since: now.Unix(), Locked: st.Locked, ID: licenseID(token)}
		}
	case token != "":
		// another license that counts lifts it; the same one only on the
		// service's own "ok" (a statement that ran out while the service was
		// unreachable is not one)
		if _, err := verifyLicenseKey(token); err == nil && (st.Reason == "" || st.ID != licenseID(token) || licenseStatusState(token) == "ok") {
			return licenseLockState{}
		}
	}
	if st.Reason == "" {
		return licenseLockState{}
	}
	st.LockAt = st.Since + int64(licenseGrace/time.Second)
	if st.Reason == "revoked" {
		st.LockAt = st.Since
	}
	st.Locked = st.Locked || now.Unix() >= st.LockAt
	return st
}

// runLicenseLockCmd runs `hashem license lock|unlock`.
var runLicenseLockCmd = func(verb string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	script, err := greScriptPath()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, "bash", script, "license", verb)
	cmd.Env = append(os.Environ(), "GRE_SKIP_PANEL=1", "TERM=dumb", "GRE_PANEL_DIR="+configDir)
	return cmd.Run()
}

// licenseLockCheck works the lock out again and applies it: locking stops the
// tunnels (again on every check, in case one was started before its drop-in),
// lifting it starts them.
func licenseLockCheck() licenseLockState {
	licenseLockMu.Lock()
	defer licenseLockMu.Unlock()
	st := nextLicenseLock(readLicenseLock(), currentLicenseToken(), time.Now())
	if st.Reason == "" {
		_ = os.Remove(licenseLockPath())
	} else if b, err := json.Marshal(st); err == nil {
		_ = os.MkdirAll(configDir, 0755)
		_ = os.WriteFile(licenseLockPath(), b, 0600)
	}
	_, flagErr := os.Stat(licenseLockFlag())
	switch {
	case st.Locked:
		_ = os.WriteFile(licenseLockFlag(), []byte(st.Reason+"\n"), 0600)
		if err := runLicenseLockCmd("lock"); err != nil {
			log.Printf("%s", "license lock: stopping the tunnels failed: "+err.Error())
		} else if flagErr != nil {
			log.Printf("%s", "license "+st.Reason+": every tunnel is stopped and the panel is locked until a valid license is activated")
		}
	case flagErr == nil:
		_ = os.Remove(licenseLockFlag())
		if err := runLicenseLockCmd("unlock"); err != nil {
			log.Printf("%s", "license unlock: starting the tunnels failed: "+err.Error())
		} else {
			log.Printf("%s", "a valid license is active again: the tunnels are started")
		}
	}
	licenseLocked.Store(st.Locked)
	return st
}

// startLicenseLockLoop checks at start and then every licenseLockEvery.
// The node core has no license screen and is never locked.
func startLicenseLockLoop() {
	if nodeCore {
		return
	}
	_, err := os.Stat(licenseLockFlag())
	licenseLocked.Store(err == nil)
	go func() {
		for {
			licenseLockCheck()
			time.Sleep(licenseLockEvery)
		}
	}()
}

// licenseLockGate answers every API call but the license screen's with
// E-LIC-07 while the server is locked.
func licenseLockGate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if licenseLocked.Load() && strings.Contains(r.URL.Path, "/api/") && !licenseLockOpen(r.URL.Path) {
			writeAPIError(w, r, "E-LIC-07", "")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func licenseLockOpen(path string) bool {
	for _, s := range []string{"/api/license", "/api/login", "/api/logout", "/api/health", "/api/session-settings"} {
		if strings.HasSuffix(path, s) {
			return true
		}
	}
	return false
}
