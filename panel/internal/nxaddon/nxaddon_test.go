package nxaddon

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newAddon(t *testing.T) *Addon {
	t.Helper()
	return &Addon{Dir: t.TempDir()}
}

func setup(a *Addon, body string) *httptest.ResponseRecorder {
	rr := httptest.NewRecorder()
	a.HandleSetup(rr, httptest.NewRequest(http.MethodPost, "/nx/setup", strings.NewReader(body)))
	return rr
}

func setupBody(claim string) string {
	return `{"api":1,"claimCode":"` + claim + `","panel":{"url":"https://nx.example","version":"1.0.0","id":"p1"},` +
		`"webhook":{"id":7,"url":"https://h/nx/events","events":["panel.addon_removed"],"secret":"whsec"}}`
}

func TestClaimCodeIsKeptAndHidden(t *testing.T) {
	a := newAddon(t)
	c1, err := a.ClaimCode()
	if err != nil || len(c1) != 12 || strings.ToUpper(c1) != c1 {
		t.Fatalf("claim code %q %v", c1, err)
	}
	if c2, _ := (&Addon{Dir: a.Dir}).ClaimCode(); c2 != c1 {
		t.Fatalf("claim code not kept across restarts: %q != %q", c2, c1)
	}
	fi, err := os.Stat(filepath.Join(a.Dir, "nx-claim"))
	if err != nil || fi.Mode().Perm() != 0600 {
		t.Fatalf("nx-claim mode: %v %v", fi, err)
	}
}

func TestClaimCodeFromInstall(t *testing.T) {
	a := newAddon(t)
	_ = os.WriteFile(filepath.Join(a.Dir, "nx-claim"), []byte("ABC123ABC123\n"), 0600)
	if c, _ := a.ClaimCode(); c != "ABC123ABC123" {
		t.Fatalf("claim code written by the install not used: %q", c)
	}
}

func TestSetupOrder(t *testing.T) {
	a := newAddon(t)
	claim, _ := a.ClaimCode()
	refused := 0
	a.Refused = func(*http.Request) { refused++ }

	if rr := setup(a, `{bad`); rr.Code != 400 {
		t.Fatalf("bad json = %d", rr.Code)
	}
	if rr := setup(a, `{"claimCode":"`+strings.Repeat("x", maxSetupBody)+`"}`); rr.Code != 400 {
		t.Fatalf("over 64 KiB = %d", rr.Code)
	}
	if rr := setup(a, setupBody("WRONG")); rr.Code != 403 || refused != 1 {
		t.Fatalf("wrong claim = %d (refused %d)", rr.Code, refused)
	}
	if rr := setup(a, setupBody("")); rr.Code != 403 {
		t.Fatalf("empty claim = %d", rr.Code)
	}
	if a.Registered() != nil {
		t.Fatal("registered after refused setups")
	}
	if rr := setup(a, setupBody(claim)); rr.Code != 204 {
		t.Fatalf("right claim = %d %s", rr.Code, rr.Body)
	}
	c := a.Registered()
	if c == nil || c.PanelURL != "https://nx.example" || c.WebhookSecret != "whsec" || c.WebhookID != 7 {
		t.Fatalf("credentials %+v", c)
	}
	fi, err := os.Stat(filepath.Join(a.Dir, "nx.json"))
	if err != nil || fi.Mode().Perm() != 0600 {
		t.Fatalf("nx.json mode: %v %v", fi, err)
	}
	if _, err := os.Stat(filepath.Join(a.Dir, "nx-claim")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the spent claim code is still on disk")
	}
	if code, _ := a.ClaimCode(); code != "" {
		t.Fatalf("claim code shown after registration: %q", code)
	}
	// already registered wins over the claim check, as in addon-kit
	if rr := setup(a, setupBody("WRONG")); rr.Code != 409 {
		t.Fatalf("second setup = %d", rr.Code)
	}
	if (&Addon{Dir: a.Dir}).Registered() == nil {
		t.Fatal("registration not kept across restarts")
	}
}

func TestSetupLocked(t *testing.T) {
	a := newAddon(t)
	claim, _ := a.ClaimCode()
	a.Locked = func(*http.Request) bool { return true }
	if rr := setup(a, setupBody(claim)); rr.Code != 429 || a.Registered() != nil {
		t.Fatalf("locked client = %d", rr.Code)
	}
}

func TestVerify(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	body := []byte(`{"event":"x"}`)
	h := Sign("s", now.Unix(), body)
	if !strings.HasPrefix(h, "t=1800000000,v1=") || len(h) != len("t=1800000000,v1=")+64 {
		t.Fatalf("header %q", h)
	}
	if err := Verify("s", h, body, now); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		secret, header string
		body           []byte
		now            time.Time
	}{
		"other secret": {"t", h, body, now},
		"other body":   {"s", h, []byte(`{"event":"y"}`), now},
		"too old":      {"s", h, body, now.Add(MaxSkew + time.Second)},
		"future":       {"s", h, body, now.Add(-MaxSkew - time.Second)},
		"no v1":        {"s", "t=1800000000", body, now},
		"no t":         {"s", "v1=ab", body, now},
		"bad t":        {"s", "t=x,v1=ab", body, now},
		"no secret":    {"", h, body, now},
	} {
		if Verify(c.secret, c.header, c.body, c.now) == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func registered(t *testing.T) *Addon {
	t.Helper()
	a := newAddon(t)
	claim, _ := a.ClaimCode()
	if rr := setup(a, setupBody(claim)); rr.Code != 204 {
		t.Fatalf("setup %d", rr.Code)
	}
	return a
}

func deliver(a *Addon, delivery, body, sig string) int {
	r := httptest.NewRequest(http.MethodPost, "/nx/events", strings.NewReader(body))
	r.Header.Set("X-Nx-Delivery", delivery)
	r.Header.Set("X-Nx-Signature", sig)
	rr := httptest.NewRecorder()
	a.HandleEvent(rr, r)
	return rr.Code
}

func TestEvents(t *testing.T) {
	if code := deliver(newAddon(t), "d", `{}`, ""); code != 503 {
		t.Fatalf("not registered = %d", code)
	}
	a := registered(t)
	calls := 0
	fail := true
	a.OnEvent = func(ev Event) error {
		calls++
		if ev.Event != "user.created" || ev.Delivery != "d1" {
			t.Errorf("event %+v", ev)
		}
		if fail {
			return errors.New("busy")
		}
		return nil
	}
	body := `{"v":1,"id":3,"event":"user.created","time":1,"data":{"id":9}}`
	now := time.Now().Unix()
	if code := deliver(a, "d1", body, Sign("other", now, []byte(body))); code != 401 || calls != 0 {
		t.Fatalf("bad signature = %d", code)
	}
	if code := deliver(a, "d1", body, Sign("whsec", now, []byte(body))); code != 500 || calls != 1 {
		t.Fatalf("handler error = %d", code)
	}
	fail = false
	if code := deliver(a, "d1", body, Sign("whsec", now, []byte(body))); code != 204 || calls != 2 {
		t.Fatalf("retry = %d calls %d", code, calls)
	}
	if code := deliver(a, "d1", body, Sign("whsec", now, []byte(body))); code != 204 || calls != 2 {
		t.Fatalf("duplicate delivery handled again: %d calls %d", code, calls)
	}
	a.OnEvent = func(Event) error { panic("boom") }
	if code := deliver(a, "d2", body, Sign("whsec", now, []byte(body))); code != 500 {
		t.Fatalf("panicking handler = %d", code)
	}
}

func TestAddonRemovedForgets(t *testing.T) {
	a := registered(t)
	body := `{"v":1,"id":4,"event":"panel.addon_removed","time":1,"data":{}}`
	if code := deliver(a, "r1", body, Sign("whsec", time.Now().Unix(), []byte(body))); code != 204 {
		t.Fatalf("addon_removed = %d", code)
	}
	if a.Registered() != nil {
		t.Fatal("credentials kept after removal")
	}
	if _, err := os.Stat(filepath.Join(a.Dir, "nx.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("nx.json still on disk")
	}
	c, _ := a.ClaimCode()
	if len(c) != 12 {
		t.Fatalf("no new claim code: %q", c)
	}
	if rr := setup(a, setupBody(c)); rr.Code != 204 {
		t.Fatalf("re-registration with the new code = %d", rr.Code)
	}
}

func TestServeManifest(t *testing.T) {
	m := []byte(`{"api":1}` + "\n")
	rr := httptest.NewRecorder()
	ServeManifest(m)(rr, httptest.NewRequest(http.MethodGet, "/.well-known/nx-addon.json", nil))
	if rr.Body.String() != string(m) || rr.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("%q %q", rr.Body, rr.Header())
	}
}

// Another process (the CLI) dropping nx.json is seen by the running panel.
func TestForgetByAnotherProcess(t *testing.T) {
	a := registered(t)
	if _, err := (&Addon{Dir: a.Dir}).Forget(); err != nil {
		t.Fatal(err)
	}
	if a.Registered() != nil {
		t.Fatal("the running addon still sees the dropped credentials")
	}
}

// Setup is opt-in: without a claim code made by the install, the Settings
// card or the CLI, no code is accepted and none is drawn.
func TestSetupNeedsAClaimCode(t *testing.T) {
	a := newAddon(t)
	if rr := setup(a, setupBody("ANYTHING")); rr.Code != 403 || a.Registered() != nil {
		t.Fatalf("setup without a claim code = %d", rr.Code)
	}
	if _, err := os.Stat(filepath.Join(a.Dir, "nx-claim")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("setup drew a claim code itself")
	}
}

func TestLinkByHand(t *testing.T) {
	a := &Addon{Dir: t.TempDir()}
	if _, err := a.ClaimCode(); err != nil {
		t.Fatal(err)
	}
	if err := a.Link("", "s", ""); err == nil {
		t.Fatal("link without the panel's address accepted")
	}
	if err := a.Link("https://nx.example", "", ""); err == nil {
		t.Fatal("link without a secret or token accepted")
	}
	if err := a.Link("https://nx.example", "whsec", ""); err != nil {
		t.Fatal(err)
	}
	c := a.Registered()
	if c == nil || c.PanelURL != "https://nx.example" || c.WebhookSecret != "whsec" {
		t.Fatalf("kept %+v", c)
	}
	if _, err := os.Stat(filepath.Join(a.Dir, "nx-claim")); !os.IsNotExist(err) {
		t.Fatal("claim code kept after a link")
	}
	if err := a.Link("https://other", "x", ""); err != ErrRegistered {
		t.Fatalf("second link: %v", err)
	}
	body := []byte(`{"v":1,"id":9,"event":"panel.addon_removed","time":1,"data":{}}`)
	r := httptest.NewRequest("POST", "/nx/events", bytes.NewReader(body))
	r.Header.Set("X-Nx-Delivery", "d1")
	r.Header.Set("X-Nx-Signature", Sign("whsec", time.Now().Unix(), body))
	w := httptest.NewRecorder()
	a.HandleEvent(w, r)
	if w.Code != 204 || a.Registered() != nil {
		t.Fatalf("event with the linked secret: %d, still registered %v", w.Code, a.Registered() != nil)
	}
}
