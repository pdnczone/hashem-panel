package main

// Auth: cookie session + login/logout/password.
// Session tokens are cryptographically random 256-bit values stored server-side
// in sessions.json with a 24-hour absolute expiry (see session.go/password.go).
// Changing the password invalidates all sessions.

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	mu    sync.Mutex
	nonce [32]byte
)

func rotateNonce() {
	mu.Lock()
	_, _ = rand.Read(nonce[:])
	mu.Unlock()
}

const (
	loginFailWindow     = 15 * time.Minute
	loginLockoutDur     = 15 * time.Minute
	loginMaxFails       = 5
	loginUserMaxFails   = 10
	loginUserLockoutDur = 15 * time.Minute
	// repeat offenders: every further lockout doubles, up to maxLockoutDur;
	// strikes are forgotten after strikeDecay without a new lockout.
	maxLockoutDur        = 24 * time.Hour
	strikeDecay          = 24 * time.Hour
	maxLockoutMapEntries = 10000
	lockoutPruneInterval = time.Minute
)

type lockStrike struct {
	n    int
	last time.Time
}

type ipAttempts struct {
	fails       []time.Time
	lockedUntil time.Time
}

type usernameAttempts struct {
	fails       []time.Time
	lockedUntil time.Time
}

var (
	attemptMu           sync.Mutex
	attempts            = map[string]*ipAttempts{}
	lockStrikes         = map[string]*lockStrike{}
	usernameAttemptsMap = map[string]*usernameAttempts{}
	lastAttemptPrune    time.Time
	lastUserPrune       time.Time
)

// lockoutFor returns the lockout length for the n-th consecutive lockout.
func lockoutFor(n int) time.Duration {
	if n < 1 {
		return loginLockoutDur
	}
	d := loginLockoutDur
	for i := 1; i < n; i++ {
		d *= 2
		if d >= maxLockoutDur {
			return maxLockoutDur
		}
	}
	return d
}

// lockRemaining reports how long ip stays locked (0 when not locked).
func lockRemaining(ip string) time.Duration {
	attemptMu.Lock()
	defer attemptMu.Unlock()
	if a, ok := attempts[ip]; ok {
		if d := time.Until(a.lockedUntil); d > 0 {
			return d
		}
	}
	return 0
}

func clientIP(r *http.Request) string {
	return ClientIP(r)
}

func pruneAttemptsLocked(now time.Time, force bool) {
	if !force && now.Sub(lastAttemptPrune) < lockoutPruneInterval && len(attempts) < maxLockoutMapEntries && len(lockStrikes) < maxLockoutMapEntries {
		return
	}
	lastAttemptPrune = now
	for ip, st := range lockStrikes { // bound memory: forget decayed strikes
		if now.Sub(st.last) > strikeDecay {
			delete(lockStrikes, ip)
		}
	}
	cutoff := now.Add(-loginFailWindow)
	for ip, a := range attempts {
		if now.Before(a.lockedUntil) {
			continue
		}
		n := 0
		for _, t := range a.fails {
			if t.After(cutoff) {
				a.fails[n] = t
				n++
			}
		}
		a.fails = a.fails[:n]
		if len(a.fails) == 0 {
			delete(attempts, ip)
		}
	}
	// Hard cap to prevent OOM under distributed spoofed floods.
	if len(attempts) >= maxLockoutMapEntries {
		for ip, a := range attempts {
			if !now.Before(a.lockedUntil) {
				delete(attempts, ip)
			}
			if len(attempts) < maxLockoutMapEntries/2 {
				break
			}
		}
	}
	if len(lockStrikes) >= maxLockoutMapEntries {
		for ip := range lockStrikes {
			delete(lockStrikes, ip)
			if len(lockStrikes) < maxLockoutMapEntries/2 {
				break
			}
		}
	}
}

func checkLocked(ip string) bool {
	attemptMu.Lock()
	defer attemptMu.Unlock()
	now := time.Now()
	pruneAttemptsLocked(now, false)
	a, ok := attempts[ip]
	if !ok {
		return false
	}
	return now.Before(a.lockedUntil)
}

// ResetAllLockouts clears all failed attempt records and IP lockouts (used on password reset).
func ResetAllLockouts() {
	attemptMu.Lock()
	defer attemptMu.Unlock()
	attempts = make(map[string]*ipAttempts)
	lockStrikes = make(map[string]*lockStrike)
	usernameAttemptsMap = make(map[string]*usernameAttempts)
	lastAttemptPrune = time.Time{}
	lastUserPrune = time.Time{}
}

func recordLoginFailure(ip string) {
	attemptMu.Lock()
	now := time.Now()
	pruneAttemptsLocked(now, false)
	a, ok := attempts[ip]
	if !ok {
		a = &ipAttempts{}
		attempts[ip] = a
	}
	cutoff := now.Add(-loginFailWindow)
	n := 0
	for _, t := range a.fails {
		if t.After(cutoff) {
			a.fails[n] = t
			n++
		}
	}
	a.fails = append(a.fails[:n], now)
	shouldLog := false
	if len(a.fails) >= loginMaxFails && (a.lockedUntil.IsZero() || !now.Before(a.lockedUntil)) {
		st := lockStrikes[ip]
		if st == nil || now.Sub(st.last) > strikeDecay {
			st = &lockStrike{}
			lockStrikes[ip] = st
		}
		st.n++
		st.last = now
		a.lockedUntil = now.Add(lockoutFor(st.n))
		shouldLog = true
	}
	attemptMu.Unlock()

	if shouldLog {
		recordError("E-AUTH-02", "login", "brute-force lockout for IP "+ip+" (5 failures, strike escalates)")
		LogSecurityAudit("lockout_triggered", "unknown", ip, "5 failed attempts within window")
	}
}

func recordLoginSuccess(ip string) {
	attemptMu.Lock()
	delete(attempts, ip)
	delete(lockStrikes, ip)
	attemptMu.Unlock()
}

func pruneUsernameAttemptsLocked(now time.Time, force bool) {
	if !force && now.Sub(lastUserPrune) < lockoutPruneInterval && len(usernameAttemptsMap) < maxLockoutMapEntries {
		return
	}
	lastUserPrune = now
	cutoff := now.Add(-loginFailWindow)
	for u, a := range usernameAttemptsMap {
		if now.Before(a.lockedUntil) {
			continue
		}
		n := 0
		for _, t := range a.fails {
			if t.After(cutoff) {
				a.fails[n] = t
				n++
			}
		}
		a.fails = a.fails[:n]
		if len(a.fails) == 0 {
			delete(usernameAttemptsMap, u)
		}
	}
	if len(usernameAttemptsMap) >= maxLockoutMapEntries {
		for u, a := range usernameAttemptsMap {
			if !now.Before(a.lockedUntil) {
				delete(usernameAttemptsMap, u)
			}
			if len(usernameAttemptsMap) < maxLockoutMapEntries/2 {
				break
			}
		}
	}
}

func checkUsernameLocked(username string) (bool, time.Duration) {
	if username == "" {
		return false, 0
	}
	if len(username) > 128 {
		username = username[:128]
	}
	attemptMu.Lock()
	defer attemptMu.Unlock()
	now := time.Now()
	pruneUsernameAttemptsLocked(now, false)
	a, ok := usernameAttemptsMap[strings.ToLower(username)]
	if !ok {
		return false, 0
	}
	if now.Before(a.lockedUntil) {
		return true, time.Until(a.lockedUntil)
	}
	return false, 0
}

func recordUsernameFailure(username string) {
	if username == "" {
		return
	}
	if len(username) > 128 {
		username = username[:128]
	}
	u := strings.ToLower(username)
	attemptMu.Lock()
	now := time.Now()
	pruneUsernameAttemptsLocked(now, false)
	a, ok := usernameAttemptsMap[u]
	if !ok {
		a = &usernameAttempts{}
		usernameAttemptsMap[u] = a
	}
	cutoff := now.Add(-loginFailWindow)
	n := 0
	for _, t := range a.fails {
		if t.After(cutoff) {
			a.fails[n] = t
			n++
		}
	}
	a.fails = append(a.fails[:n], now)
	shouldLog := false
	if len(a.fails) >= loginUserMaxFails && (a.lockedUntil.IsZero() || !now.Before(a.lockedUntil)) {
		a.lockedUntil = now.Add(loginUserLockoutDur)
		shouldLog = true
	}
	attemptMu.Unlock()

	if shouldLog {
		recordError("E-AUTH-02", "login", "brute-force lockout for user "+username+" (10 failures)")
		LogSecurityAudit("user_lockout_triggered", username, "unknown", "10 failed attempts within window")
	}
}

func recordUsernameSuccess(username string) {
	if username == "" {
		return
	}
	u := strings.ToLower(username)
	attemptMu.Lock()
	delete(usernameAttemptsMap, u)
	attemptMu.Unlock()
}

func isRequestHTTPS(r *http.Request) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	remoteHost, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		remoteHost = strings.Trim(r.RemoteAddr, "[]")
	}
	if IsTrustedProxy(remoteHost) {
		proto := r.Header.Get("X-Forwarded-Proto")
		if strings.EqualFold(proto, "https") {
			return true
		}
	}
	return false
}

func sessionCookie(r *http.Request, value string, maxAge int) *http.Cookie {
	mu.Lock()
	bp := cfg.BasePath
	mu.Unlock()
	return &http.Cookie{
		Name:     "gre_session",
		Value:    value,
		Path:     "/" + bp + "/",
		HttpOnly: true,
		Secure:   isRequestHTTPS(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   maxAge,
	}
}

func csrfCookie(r *http.Request, value string, maxAge int) *http.Cookie {
	mu.Lock()
	bp := cfg.BasePath
	mu.Unlock()
	return &http.Cookie{
		Name:     "gre_csrf",
		Value:    value,
		Path:     "/" + bp + "/",
		HttpOnly: false, // Accessible to frontend scripts to include in X-CSRF-Token header
		Secure:   isRequestHTTPS(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   maxAge,
	}
}

func authed(r *http.Request) bool {
	c, err := r.Cookie("gre_session")
	if err != nil || c.Value == "" {
		return false
	}
	// server-side random session ids (survive restarts, 24h absolute expiry)
	if !validSession(c.Value) {
		return false
	}
	if sessionIdleExpired(c.Value, r.Header.Get("X-User-Active") == "1") {
		dropSession(c.Value)
		mu.Lock()
		user := cfg.Username
		mu.Unlock()
		LogSecurityAudit("session_idle_expired", user, clientIP(r), "idle timeout")
		return false
	}
	return true
}

func requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if nodeRelayed(r) || botRelayed(r) || appSigned(r) { // the central's channel, Telegram bot, or paired app
			next(w, r)
			return
		}
		if r.Header.Get("X-App-Device") != "" {
			if authedReq := verifyAppSignedRequest(w, r); authedReq != nil {
				next(w, authedReq)
			}
			return
		}
		c, err := r.Cookie("gre_session")
		if err != nil || c.Value == "" {
			writeAPIError(w, r, "E-AUTH-01", "")
			return
		}
		if !authed(r) {
			writeAPIError(w, r, "E-AUTH-06", "")
			return
		}
		next(w, r)
	}
}

func handleLogin(w http.ResponseWriter, r *http.Request) {
	reloadConfigIfChanged()
	ip := clientIP(r)
	if checkLocked(ip) {
		w.Header().Set("Retry-After", strconv.Itoa(int(lockRemaining(ip).Seconds())+1))
		writeAPIError(w, r, "E-AUTH-02", "Too many failed attempts. Temporarily locked.")
		return
	}
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAPIError(w, r, "E-AUTH-03", "")
		return
	}
	bodyUser := strings.TrimSpace(body.Username)
	if len(bodyUser) > 128 {
		bodyUser = bodyUser[:128]
	}
	if locked, rem := checkUsernameLocked(bodyUser); locked {
		w.Header().Set("Retry-After", strconv.Itoa(int(rem.Seconds())+1))
		writeAPIError(w, r, "E-AUTH-02", "Too many failed attempts. Temporarily locked.")
		return
	}
	mu.Lock()
	cfgUser := strings.TrimSpace(cfg.Username)
	passHash := cfg.PassHash
	totpOn := cfg.TOTPEnabled
	mu.Unlock()
	if cfgUser == "" {
		cfgUser = "admin"
	}
	userMatches := subtle.ConstantTimeCompare([]byte(strings.ToLower(bodyUser)), []byte(strings.ToLower(cfgUser))) == 1

	passOK, upgrade := verifyPassword(passHash, body.Password)
	if !userMatches || !passOK {
		recordLoginFailure(ip)
		recordUsernameFailure(bodyUser)
		LogSecurityAudit("login_failed", bodyUser, ip, "invalid credentials")
		writeAPIError(w, r, "E-AUTH-02", "")
		return
	}
	if totpOn {
		if strings.TrimSpace(body.Code) == "" {
			writeAPIError(w, r, "E-AUTH-09", "") // password was right: no failure counted
			return
		}
		if !checkSecondFactor(body.Code) {
			recordLoginFailure(ip)
			recordUsernameFailure(bodyUser)
			LogSecurityAudit("login_failed", bodyUser, ip, "bad second factor")
			writeAPIError(w, r, "E-AUTH-11", "")
			return
		}
	}
	recordLoginSuccess(ip)
	recordUsernameSuccess(bodyUser)
	if upgrade { // transparent migration: legacy SHA-256 / weak argon2 params -> current argon2id
		mu.Lock()
		cfg.PassHash = hashPassword(body.Password)
		saveCfg()
		mu.Unlock()
		LogSecurityAudit("password_hash_upgraded", cfgUser, ip, "re-hashed with argon2id")
	}
	tok := newSessionToken()
	addSession(tok) // persistent: survives restarts, 24h absolute expiry
	touchSession(tok)

	csrfTok := GenerateCSRFToken(tok)
	http.SetCookie(w, sessionCookie(r, tok, 86400))
	http.SetCookie(w, csrfCookie(r, csrfTok, 86400))

	LogSecurityAudit("login_success", cfgUser, ip, "authenticated successfully")
	writeJSON(w, map[string]string{
		"status":     "ok",
		"csrf_token": csrfTok,
	})
}

func handleLogout(w http.ResponseWriter, r *http.Request) {
	dropped := false
	if c, err := r.Cookie("gre_session"); err == nil && c.Value != "" {
		dropped = dropSession(c.Value)
		dropIdle(c.Value)
	}
	http.SetCookie(w, sessionCookie(r, "", -1))
	http.SetCookie(w, csrfCookie(r, "", -1))
	if dropped {
		mu.Lock()
		user := cfg.Username
		mu.Unlock()
		LogSecurityAudit("logout", user, clientIP(r), "logged out")
	}
	writeJSON(w, map[string]string{"status": "ok"})
}

func handlePassword(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if checkLocked(ip) {
		w.Header().Set("Retry-After", strconv.Itoa(int(lockRemaining(ip).Seconds())+1))
		writeAPIError(w, r, "E-AUTH-02", "Too many failed attempts. Temporarily locked.")
		return
	}
	var body struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
		Password        string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeAPIError(w, r, "E-AUTH-04", "invalid request body")
		return
	}

	mu.Lock()
	storedHash, curUser := cfg.PassHash, cfg.Username
	mu.Unlock()

	// Verify current password
	if okCur, _ := verifyPassword(storedHash, body.CurrentPassword); !okCur {
		recordLoginFailure(ip)
		LogSecurityAudit("password_change_rejected", curUser, ip, "incorrect current password")
		writeAPIError(w, r, "E-AUTH-07", "current password does not match")
		return
	}

	targetPass := strings.TrimSpace(body.NewPassword)
	if targetPass == "" {
		targetPass = strings.TrimSpace(body.Password)
	}

	// Password strength validation (NIST 800-63B)
	if err := ValidatePasswordStrength(targetPass); err != nil {
		LogSecurityAudit("password_change_rejected", curUser, ip, "strength check failed: "+err.Error())
		writeAPIError(w, r, "E-AUTH-04", err.Error())
		return
	}

	mu.Lock()
	cfg.PassHash = hashPassword(targetPass)
	saveCfg()
	// CWE-256: Plaintext passwords are NEVER stored on disk!
	if _, err := rand.Read(nonce[:]); err != nil {
		mu.Unlock()
		writeAPIError(w, r, "E-AUTH-05", "")
		return
	}
	mu.Unlock()

	// Invalidate all existing sessions
	dropAllSessions()

	tok := newSessionToken()
	addSession(tok) // Keep the changer logged in with a fresh session
	touchSession(tok)
	csrfTok := GenerateCSRFToken(tok)

	http.SetCookie(w, sessionCookie(r, tok, 86400))
	http.SetCookie(w, csrfCookie(r, csrfTok, 86400))

	LogSecurityAudit("password_changed", curUser, ip, "password changed successfully")
	writeJSON(w, map[string]string{
		"status":     "ok",
		"csrf_token": csrfTok,
	})
}
