package main

// Asking the author's license service whether this license is still good.
//
// It runs in the background and has no setting and no screen. What is sent, once at
// start and then about every six hours, is listed in docs/LICENSE_SERVICE.md: the
// license key, this server's machine hash and the panel version, to
// pdnczone.com (or pdnczone.ir). A server without a license sends only its
// machine hash and version, to a different route (/v1/ping, not /v1/status),
// so the author can count free installs next to licensed ones; see
// licensePingRefresh in license_status_fetch.go.
//
// When this server cannot reach the service itself (an Iran server often cannot), it
// asks through its own tunnels: the foreign panel only carries the encrypted bytes,
// over the relay the panel already uses for Telegram (tunnel_egress.go). The answer is
// checked here exactly like a direct one (license_status.go), so the relay can neither
// read nor forge it.

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// licenseStatusURLs: the service answers on both names, so one can be blocked.
// A var so tests can point it at a local server.
var licenseStatusURLs = []string{"https://pdnczone.com/v1/status", "https://pdnczone.ir/v1/status"}

// licensePingURLs: where a server with no license says it exists, so the
// author can count free installs the same open way licensed ones are
// counted. A var so tests can point it at a local server.
var licensePingURLs = []string{"https://pdnczone.com/v1/ping", "https://pdnczone.ir/v1/ping"}

const (
	licenseStatusEvery     = 6 * time.Hour
	licenseStatusRetry     = 30 * time.Minute
	licenseStatusMaxAnswer = 16 << 10
)

// currentLicenseToken is the key this server runs on, read like loadLicenseFromDisk does.
func currentLicenseToken() string {
	for _, p := range licenseKeyPaths() {
		if d, err := os.ReadFile(p); err == nil && len(bytes.TrimSpace(d)) > 0 {
			return strings.TrimSpace(string(d))
		}
	}
	return strings.TrimSpace(cfg.LicenseKey)
}

func licenseStatusBody(token string) []byte {
	b, _ := json.Marshal(map[string]string{"token": token, "machine_hash": getMachineHash(), "version": panelVersion})
	return b
}

// licensePingBody carries nothing but this machine's hash and the panel
// version: no name, no license, no settings. docs/LICENSE_SERVICE.md lists it.
func licensePingBody() []byte {
	b, _ := json.Marshal(map[string]string{"machine_hash": getMachineHash(), "version": panelVersion})
	return b
}

// licensePingRefresh tells the service this machine runs Hashem with no
// license, so the author can see how many free installs there are next to
// how many are licensed (and by which license). Best effort, direct only: a
// missed ping just waits for the next one, so it never retries and never
// goes through the tunnels the way a license status check does.
func licensePingRefresh() {
	if s := snapPtr.Load(); nodeCore || s != nil && strings.HasPrefix(s.Local.Role, "foreign") {
		return // a foreign server belongs to an Iran-side install: count each install once, from its Iran side
	}
	c := &http.Client{Timeout: 15 * time.Second}
	body := licensePingBody()
	for _, u := range licensePingURLs {
		if _, _, err := licenseStatusPost(c, u, body); err == nil {
			return
		}
	}
}

// licenseStatusPost returns reached=true when the service itself answered, whatever it said: its
// answers are JSON, while a block page, a captive portal or a site that does not have the route is
// not, and counts as "not reached" so the tunnels are tried.
func licenseStatusPost(c *http.Client, endpoint string, body []byte) (data []byte, reached bool, err error) {
	req, err := http.NewRequest("POST", endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.Do(req)
	if err != nil {
		return nil, false, err
	}
	defer resp.Body.Close()
	reached = strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json")
	if resp.StatusCode != http.StatusOK {
		return nil, reached, errors.New("license service answered " + resp.Status)
	}
	data, err = io.ReadAll(io.LimitReader(resp.Body, licenseStatusMaxAnswer))
	if err == nil && !reached {
		err = errors.New("license service answered something else than JSON")
	}
	return data, reached, err
}

// licenseRelayTunnels are this server's own tunnels, the main one first (a var for tests).
// An empty list (a foreign server, or no tunnels yet) simply means no relay.
var licenseRelayTunnels = func() []swapTunnel {
	var out []swapTunnel
	if t, err := resolveSwapTunnel(0); err == nil {
		out = append(out, t)
	}
	for _, p := range loadPeers() {
		if p.Legacy {
			continue // it is the main tunnel
		}
		if t, err := resolveSwapTunnel(p.ID); err == nil {
			out = append(out, t)
		}
	}
	return out
}

// licenseViaTunnel posts body to endpoint from the foreign server of t (a var for tests).
var licenseViaTunnel = func(t swapTunnel, endpoint string, body []byte) ([]byte, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return nil, err
	}
	c := &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{
		DisableKeepAlives: true,
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			raw, _, err := egressDial(t, net.JoinHostPort(u.Hostname(), "443"), 10*time.Second)
			if err != nil {
				return nil, err
			}
			tc := tls.Client(raw, &tls.Config{ServerName: u.Hostname(), NextProtos: []string{"http/1.1"}})
			if err := tc.HandshakeContext(ctx); err != nil {
				raw.Close()
				return nil, err
			}
			_ = tc.SetDeadline(time.Now().Add(25 * time.Second))
			return tc, nil
		},
	}}
	data, _, err := licenseStatusPost(c, endpoint, body)
	return data, err
}

// licenseStatusRefresh asks once and keeps a statement that checks out.
func licenseStatusRefresh() error {
	token := currentLicenseToken()
	if token == "" {
		licensePingRefresh()
		return nil // no license: only the open, anonymous ping above is sent
	}
	body := licenseStatusBody(token)
	direct := &http.Client{Timeout: 15 * time.Second}
	var lastErr error
	reachedAny := false
	for _, u := range licenseStatusURLs {
		data, reached, err := licenseStatusPost(direct, u, body)
		reachedAny = reachedAny || reached
		if err == nil {
			if _, err = acceptLicenseStatus(data, token); err == nil {
				return nil
			}
		}
		lastErr = err
	}
	if reachedAny {
		return nil // the service itself answered (not configured, an error, nothing new): no tunnels, no early retry
	}
	tunnels := licenseRelayTunnels()
	attempts := 0
	for _, u := range licenseStatusURLs {
		for _, t := range tunnels {
			if attempts++; attempts > 6 {
				return lastErr
			}
			data, err := licenseViaTunnel(t, u, body)
			if err == nil {
				if _, err = acceptLicenseStatus(data, token); err == nil {
					return nil
				}
			}
			lastErr = err
		}
	}
	return lastErr
}

// startLicenseStatusLoop is called once at start. Both the panel and the node core run it.
func startLicenseStatusLoop() {
	go func() {
		time.Sleep(time.Duration(20+rand.Intn(40)) * time.Second)
		fails := 0
		for {
			wait := licenseStatusEvery
			if licenseStatusRefresh() != nil {
				if fails < 4 {
					fails++
				}
				wait = licenseStatusRetry << (fails - 1) // 30m, 1h, 2h, 4h, then 4h until it works
			} else {
				fails = 0
			}
			time.Sleep(wait + time.Duration(rand.Intn(600))*time.Second)
		}
	}()
}
