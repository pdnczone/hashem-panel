package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLicenseLockRules(t *testing.T) {
	e := newStatusEnv(t)
	now := time.Now()
	day := 24 * time.Hour
	if st := nextLicenseLock(licenseLockState{}, e.token, now); st.Reason != "" {
		t.Fatal("a license that counts:", st)
	}
	if st := nextLicenseLock(licenseLockState{}, "", now); st.Reason != "" {
		t.Fatal("a server that never had a license is never locked:", st)
	}

	// expired: a warning for three days, then locked
	exp := generateTestToken(t, "C2", getMachineHash(), nil, now.Add(-day).Unix(), e.master)
	st := nextLicenseLock(licenseLockState{}, exp, now)
	if st.Reason != "expired" || st.Locked || st.LockAt != now.Unix()+3*86400 {
		t.Fatal("expired: three days from when this server saw it:", st)
	}
	old := generateTestToken(t, "C5", getMachineHash(), nil, now.Add(-10*day).Unix(), e.master)
	if s := nextLicenseLock(licenseLockState{}, old, now); s.Locked {
		t.Fatal("a server updated long after its key expired still gets its grace:", s)
	}
	st = nextLicenseLock(st, exp, now.Add(3*day))
	if !st.Locked {
		t.Fatal("three days after expiry:", st)
	}
	if s := nextLicenseLock(st, "", now.Add(3*day)); !s.Locked {
		t.Fatal("removing the key must not lift the lock")
	}
	if s := nextLicenseLock(licenseLockState{Reason: "expired", Since: now.Add(-4 * day).Unix()}, "", now); !s.Locked {
		t.Fatal("a key removed during the grace still locks when it ends")
	}
	if s := nextLicenseLock(st, e.token, now); s.Reason != "" || s.Locked {
		t.Fatal("a renewed license lifts the lock:", s)
	}

	// revoked: at once, and only the service's ok or another key lifts it
	e.put(t, e.good("revoked"))
	st = nextLicenseLock(licenseLockState{}, e.token, now)
	if st.Reason != "revoked" || !st.Locked {
		t.Fatal("revoked:", st)
	}
	_ = os.Remove(licenseStatusPath())
	if s := nextLicenseLock(st, e.token, now); !s.Locked {
		t.Fatal("a revocation must not lift because its statement ran out")
	}
	e.put(t, e.good("ok"))
	if s := nextLicenseLock(st, e.token, now); s.Locked {
		t.Fatal("the service's ok lifts it:", s)
	}
	_ = os.Remove(licenseStatusPath())
	fresh := generateTestToken(t, "C3", getMachineHash(), nil, now.Add(day).Unix(), e.master)
	if s := nextLicenseLock(st, fresh, now); s.Locked {
		t.Fatal("a new license lifts a revocation:", s)
	}

	// the service's own expired: its statement running out does not restart the grace
	e.put(t, e.good("expired"))
	st = nextLicenseLock(licenseLockState{}, e.token, now)
	_ = os.Remove(licenseStatusPath())
	if s := nextLicenseLock(st, e.token, now.Add(day)); s.Reason != "expired" || s.Since != st.Since {
		t.Fatal("service expired, statement ran out:", s)
	}

	// over the server limit: a grace like expiry
	e.put(t, e.good("over_limit"))
	if st = nextLicenseLock(licenseLockState{}, e.token, now); st.Reason != "over_limit" || st.Locked {
		t.Fatal("over limit:", st)
	}

	// a key for another machine is not this server's license
	other := generateTestToken(t, "C4", strings.Repeat("a", 32), nil, now.Add(-4*day).Unix(), e.master)
	if s := nextLicenseLock(licenseLockState{}, other, now); s.Reason != "" {
		t.Fatal("another machine's key:", s)
	}
}

func TestLicenseLockStopsTunnelsAndGatesThePanel(t *testing.T) {
	e := newStatusEnv(t)
	oldCmd, oldKey := runLicenseLockCmd, cfg.LicenseKey
	var verbs []string
	runLicenseLockCmd = func(v string) error { verbs = append(verbs, v); return nil }
	cfg.LicenseKey = ""
	t.Cleanup(func() { runLicenseLockCmd, cfg.LicenseKey = oldCmd, oldKey; licenseLocked.Store(false) })
	key := filepath.Join(configDir, "license.key")
	exp := generateTestToken(t, "C2", getMachineHash(), nil, time.Now().Add(-4*24*time.Hour).Unix(), e.master)
	_ = os.WriteFile(key, []byte(exp), 0600)
	if st := licenseLockCheck(); st.Locked || len(verbs) != 0 {
		t.Fatal("the first check gives the grace:", st, verbs)
	}
	seen := readLicenseLock()
	seen.Since -= 3 * 86400 // three days later
	b, _ := json.Marshal(seen)
	_ = os.WriteFile(licenseLockPath(), b, 0600)
	if st := licenseLockCheck(); !st.Locked || len(verbs) != 1 || verbs[0] != "lock" {
		t.Fatal(st, verbs)
	}
	if _, err := os.Stat(licenseLockFlag()); err != nil {
		t.Fatal("the flag that keeps the units from starting:", err)
	}
	gate := licenseLockGate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	for path, want := range map[string]int{"/x/api/status": 403, "/x/api/license": 200, "/x/api/login": 200, "/x/": 200} {
		rr := httptest.NewRecorder()
		gate.ServeHTTP(rr, httptest.NewRequest("GET", path, nil))
		if rr.Code != want || (want == 403 && !strings.Contains(rr.Body.String(), "E-LIC-07")) {
			t.Errorf("%s while locked: %d %s", path, rr.Code, rr.Body)
		}
	}
	_ = os.WriteFile(key, []byte(e.token), 0600)
	if st := licenseLockCheck(); st.Locked || verbs[len(verbs)-1] != "unlock" || licenseLocked.Load() {
		t.Fatal("a valid license lifts it:", st, verbs)
	}
	if _, err := os.Stat(licenseLockFlag()); err == nil {
		t.Fatal("the flag must go")
	}
}
