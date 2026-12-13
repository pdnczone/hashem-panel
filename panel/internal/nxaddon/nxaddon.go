// Package nxaddon is Hashem's side of the NX Panel addon contract (api 1,
// https://github.com/nx-panel/addon-kit/blob/main/SPEC.md): the claim code,
// the one-time setup call that hands Hashem its NX credentials, and the
// signed event webhook. It knows nothing of the panel: the panel mounts the
// handlers under its base path and gives the directory to keep state in.
//
// Nothing here reads or reports the license: NX checks nothing of an addon's
// licence, and Hashem tells NX nothing about it.
package nxaddon

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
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

// MaxSkew is how far an event's timestamp may be from now.
const MaxSkew = 5 * time.Minute

const maxSetupBody = 64 << 10

// Setup is the body the NX panel posts to the setup route.
type Setup struct {
	API       int    `json:"api"`
	ClaimCode string `json:"claimCode"`
	Panel     struct {
		URL       string `json:"url"`
		Version   string `json:"version"`
		ID        string `json:"id,omitempty"`
		PublicURL string `json:"publicUrl,omitempty"`
	} `json:"panel"`
	Token   string   `json:"token,omitempty"`
	Scopes  []string `json:"scopes,omitempty"`
	Webhook *struct {
		ID     uint     `json:"id"`
		URL    string   `json:"url"`
		Events []string `json:"events"`
		Secret string   `json:"secret"`
	} `json:"webhook,omitempty"`
}

// Credentials is what Hashem keeps of a registration (nx.json, 0600).
type Credentials struct {
	PanelURL      string    `json:"panel_url"`
	PanelVersion  string    `json:"panel_version,omitempty"`
	PanelID       string    `json:"panel_id,omitempty"`
	Token         string    `json:"token,omitempty"`
	Scopes        []string  `json:"scopes,omitempty"`
	WebhookID     uint      `json:"webhook_id,omitempty"`
	WebhookSecret string    `json:"webhook_secret,omitempty"`
	Events        []string  `json:"events,omitempty"`
	RegisteredAt  time.Time `json:"registered_at"`
}

// Event is one webhook delivery.
type Event struct {
	V          int             `json:"v"`
	ID         uint64          `json:"id"`
	Event      string          `json:"event"`
	Time       int64           `json:"time"`
	Data       json.RawMessage `json:"data"`
	Recipients []uint          `json:"recipients,omitempty"`
	Delivery   string          `json:"-"`
}

// Addon holds the registration state kept in Dir.
type Addon struct {
	Dir string
	// OnEvent handles an event after it is verified; an error makes NX retry.
	OnEvent func(Event) error
	// Refused is told of a setup call with a wrong claim code (lockouts).
	Refused func(r *http.Request)
	// Locked reports whether r's client may not try a claim code now.
	Locked func(r *http.Request) bool
	Now    func() time.Time

	mu      sync.Mutex
	creds   *Credentials
	seen    map[string]time.Time
	running map[string]bool
}

func (a *Addon) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

func (a *Addon) credsPath() string { return filepath.Join(a.Dir, "nx.json") }
func (a *Addon) claimPath() string { return filepath.Join(a.Dir, "nx-claim") }

// loadLocked reads nx.json each time: the CLI (another process) may have
// dropped or written it while the panel runs.
func (a *Addon) loadLocked() {
	a.creds = nil
	b, err := os.ReadFile(a.credsPath())
	if err != nil {
		return
	}
	var c Credentials
	if json.Unmarshal(b, &c) == nil && c.PanelURL != "" {
		a.creds = &c
	}
}

// Registered returns a copy of the credentials, or nil before setup.
func (a *Addon) Registered() *Credentials {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.loadLocked()
	if a.creds == nil {
		return nil
	}
	c := *a.creds
	return &c
}

// ClaimCode returns the code to give the NX panel, drawing and keeping one
// when there is none; it is "" once registered.
func (a *Addon) ClaimCode() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.loadLocked()
	if a.creds != nil {
		return "", nil
	}
	return a.claimLocked()
}

func (a *Addon) claimLocked() (string, error) {
	if b, err := os.ReadFile(a.claimPath()); err == nil {
		if c := strings.TrimSpace(string(b)); c != "" {
			return c, nil
		}
	}
	c, err := newClaim()
	if err != nil {
		return "", err
	}
	return c, writeAtomic(a.claimPath(), []byte(c+"\n"))
}

func newClaim() (string, error) {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return strings.ToUpper(hex.EncodeToString(b)), nil
}

// Forget drops the credentials and draws a new claim code (the addon was
// removed from the NX panel, or the operator asked).
func (a *Addon) Forget() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.creds = nil
	if err := os.Remove(a.credsPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	c, err := newClaim()
	if err != nil {
		return "", err
	}
	return c, writeAtomic(a.claimPath(), []byte(c+"\n"))
}

// ErrRegistered is Link's answer while a registration is kept.
var ErrRegistered = errors.New("already registered: forget it first")

// Link keeps a registration made by hand in the NX panel ("Add your own
// addon"), whose token and webhook secret the operator copies over: the way
// for an addon NX does not list as verified yet.
func (a *Addon) Link(panelURL, webhookSecret, token string) error {
	if panelURL == "" || (webhookSecret == "" && token == "") {
		return errors.New("needs the NX panel's address and its webhook secret or token")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.loadLocked()
	if a.creds != nil {
		return ErrRegistered
	}
	c := &Credentials{PanelURL: panelURL, Token: token, WebhookSecret: webhookSecret, RegisteredAt: a.now().UTC()}
	cb, _ := json.MarshalIndent(c, "", "  ")
	if err := writeAtomic(a.credsPath(), cb); err != nil {
		return err
	}
	_ = os.Remove(a.claimPath())
	a.creds = c
	return nil
}

// HandleSetup answers the NX panel's setup call, in addon-kit's order:
// 400 bad body, 409 already registered, 403 wrong claim code, 204 saved.
func (a *Addon) HandleSetup(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxSetupBody+1))
	var req Setup
	if err != nil || len(body) > maxSetupBody || json.Unmarshal(body, &req) != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	if a.Locked != nil && a.Locked(r) {
		http.Error(w, "too many wrong claim codes: try again later", http.StatusTooManyRequests)
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.loadLocked()
	if a.creds != nil {
		http.Error(w, "already registered", http.StatusConflict)
		return
	}
	// opt-in: only a code the install, the admin's Settings card or the CLI
	// made is accepted; setup never draws one itself
	b, _ := os.ReadFile(a.claimPath())
	want := strings.TrimSpace(string(b))
	if want == "" || req.ClaimCode == "" || subtle.ConstantTimeCompare([]byte(req.ClaimCode), []byte(want)) != 1 {
		if a.Refused != nil {
			a.Refused(r)
		}
		http.Error(w, "wrong claim code", http.StatusForbidden)
		return
	}
	c := &Credentials{
		PanelURL: req.Panel.URL, PanelVersion: req.Panel.Version, PanelID: req.Panel.ID,
		Token: req.Token, Scopes: req.Scopes, RegisteredAt: a.now().UTC(),
	}
	if c.PanelURL == "" {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	if req.Webhook != nil {
		c.WebhookID, c.WebhookSecret, c.Events = req.Webhook.ID, req.Webhook.Secret, req.Webhook.Events
	}
	cb, _ := json.MarshalIndent(c, "", "  ")
	if err := writeAtomic(a.credsPath(), cb); err != nil {
		http.Error(w, "could not keep the credentials", http.StatusInternalServerError)
		return
	}
	_ = os.Remove(a.claimPath()) // the code is spent
	a.creds = c
	w.WriteHeader(http.StatusNoContent)
}

// Sign is the X-Nx-Signature value for body at t.
func Sign(secret string, t int64, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(strconv.FormatInt(t, 10)))
	m.Write([]byte{'.'})
	m.Write(body)
	return fmt.Sprintf("t=%d,v1=%s", t, hex.EncodeToString(m.Sum(nil)))
}

// Verify checks an X-Nx-Signature header against body.
func Verify(secret, header string, body []byte, now time.Time) error {
	if secret == "" {
		return errors.New("no webhook secret")
	}
	var t int64 = -1
	v1 := ""
	for _, part := range strings.Split(header, ",") {
		k, v, ok := strings.Cut(strings.TrimSpace(part), "=")
		if !ok {
			continue
		}
		switch k {
		case "t":
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil {
				return errors.New("malformed signature header")
			}
			t = n
		case "v1":
			v1 = v
		}
	}
	if t < 0 || v1 == "" {
		return errors.New("malformed signature header")
	}
	if d := now.Sub(time.Unix(t, 0)); d > MaxSkew || d < -MaxSkew {
		return errors.New("signature too old or from the future")
	}
	want := Sign(secret, t, body)
	if subtle.ConstantTimeCompare([]byte(want), []byte(fmt.Sprintf("t=%d,v1=%s", t, v1))) != 1 {
		return errors.New("signature mismatch")
	}
	return nil
}

// HandleEvent verifies and handles one webhook delivery.
func (a *Addon) HandleEvent(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	c := a.Registered()
	if c == nil || c.WebhookSecret == "" {
		http.Error(w, "not registered", http.StatusServiceUnavailable)
		return
	}
	now := a.now()
	if err := Verify(c.WebhookSecret, r.Header.Get("X-Nx-Signature"), body, now); err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	var ev Event
	if json.Unmarshal(body, &ev) != nil || ev.Event == "" {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	ev.Delivery = strings.TrimSpace(r.Header.Get("X-Nx-Delivery"))

	a.mu.Lock()
	if a.seen == nil {
		a.seen, a.running = map[string]time.Time{}, map[string]bool{}
	}
	for k, at := range a.seen {
		if now.Sub(at) > 2*MaxSkew {
			delete(a.seen, k)
		}
	}
	if ev.Delivery != "" {
		if _, done := a.seen[ev.Delivery]; done {
			a.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if a.running[ev.Delivery] {
			a.mu.Unlock()
			http.Error(w, "still being handled; try again", http.StatusServiceUnavailable)
			return
		}
		a.running[ev.Delivery] = true
	}
	a.mu.Unlock()

	herr := a.handle(ev)

	a.mu.Lock()
	if ev.Delivery != "" {
		delete(a.running, ev.Delivery)
		if herr == nil {
			a.seen[ev.Delivery] = now
		}
	}
	a.mu.Unlock()
	if herr != nil {
		http.Error(w, "not taken; try again", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *Addon) handle(ev Event) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("panic: %v", p)
		}
	}()
	if ev.Event == "panel.addon_removed" {
		if _, err := a.Forget(); err != nil {
			return err
		}
	}
	if a.OnEvent != nil {
		return a.OnEvent(ev)
	}
	return nil
}

// ServeManifest serves the manifest bytes as they are (NX compares them
// with the copy in the repository).
func ServeManifest(manifest []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.Copy(w, bytes.NewReader(manifest))
	}
}

func writeAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	err = f.Chmod(0600)
	if err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}
