package main

// Asking the author's license service whether this license is still good.
//
// It runs in the background and has no setting and no screen. What is sent, once at
// start and then about every six hours, is listed in docs/LICENSE_SERVICE.md: the
// license key, this server's machine hash and the panel version, to
// pdnczone.com (or pdnczone.ir). A server without a license sends nothing.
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

func licenseStatusPost(c *http.Client, endpoint string, body []byte) ([]byte, error) {
	req, err := http.NewRequest("POST", endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("license service answered " + resp.Status)
	}
	return io.ReadAll(io.LimitReader(resp.Body, licenseStatusMaxAnswer))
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
	return licenseStatusPost(c, endpoint, body)
}

// licenseStatusRefresh asks once and keeps a statement that checks out.
func licenseStatusRefresh() error {
	token := currentLicenseToken()
	if token == "" {
		return nil // no license, nothing is sent
	}
	body := licenseStatusBody(token)
	direct := &http.Client{Timeout: 15 * time.Second}
	var lastErr error
	for _, u := range licenseStatusURLs {
		data, err := licenseStatusPost(direct, u, body)
		if err == nil {
			if _, err = acceptLicenseStatus(data, token); err == nil {
				return nil
			}
		}
		lastErr = err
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
		for {
			wait := licenseStatusEvery
			if licenseStatusRefresh() != nil {
				wait = licenseStatusRetry
			}
			time.Sleep(wait + time.Duration(rand.Intn(600))*time.Second)
		}
	}()
}
