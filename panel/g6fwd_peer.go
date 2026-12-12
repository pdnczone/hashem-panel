package main

// IPv6 GRE Forward: what the two panels say to each other. Every call goes to
// the fixed peer prefix (/_hp) and tries the other server's IPv6 first: the
// link exists because IPv4 between the two does not carry data.
//
// The Iran side drives a link. The foreign side is asked for what it holds
// (info), told to bring its side up (apply), confirmed once the Iran side has
// seen the link carry data (confirm), or told to take it down (down). A side
// that applied a link and is not confirmed in time takes it down itself, so a
// failure on either side never leaves the other half up.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---- auth ----

type g6CtxKey struct{}

// g6Caller is who called: any=true for a server this one already trusts with
// its tunnels (the Peer Link secret, a tunnel's token, a hub it serves), else
// only the link whose token was sent.
type g6Caller struct {
	any  bool
	hub  bool // an Iran hub this server is the foreign server of: it may make links here
	link int
}

func peerSecretOf(r *http.Request) string {
	got := strings.TrimSpace(r.Header.Get("X-Peer-Secret"))
	if got == "" {
		if h := r.Header.Get("Authorization"); strings.HasPrefix(strings.ToLower(h), "bearer ") {
			got = strings.TrimSpace(h[7:])
		}
	}
	return got
}

func g6Authorize(secret string) (g6Caller, bool) {
	if secret == "" {
		return g6Caller{}, false
	}
	if c := loadPeerConfig(); c.PeerSecret != "" && ConstantTimeCompare(c.PeerSecret, secret) {
		return g6Caller{any: true, hub: c.Role != "master"}, true
	}
	for _, t := range servedHubTokens() {
		if ConstantTimeCompare(t, secret) {
			return g6Caller{any: true, hub: true}, true
		}
	}
	if tunnelTokenOwner(secret) > 0 {
		return g6Caller{any: true}, true
	}
	if l, ok := g6ByToken(secret); ok {
		return g6Caller{link: l.ID}, true
	}
	return g6Caller{}, false
}

func requireG6Hidden(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got := peerSecretOf(r)
		c, ok := g6Authorize(got)
		if !ok {
			if got != "" {
				peerAuthRejected("peer_auth_rejected", r, "the secret matches no Peer Link, tunnel or IPv6 GRE Forward link on this server")
			}
			http.NotFound(w, r)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), g6CtxKey{}, c)))
	}
}

func g6CallerOf(r *http.Request) g6Caller {
	c, _ := r.Context().Value(g6CtxKey{}).(g6Caller)
	return c
}

// may reports whether the caller may act on link id.
func (c g6Caller) may(id int) bool { return c.any || (c.link > 0 && c.link == id) }

// resolve is the link a call is about: the one whose token was sent, or (a
// trusted caller without a link token) the ID it names.
func (c g6Caller) resolve(id int) (int, bool) {
	if c.link > 0 {
		return c.link, true
	}
	return id, c.any && id > 0
}

func mountG6PeerRoutes(mux *http.ServeMux) {
	for path, h := range map[string]http.HandlerFunc{
		"/api/peer/g6fwd/info":    handleG6PeerInfo,
		"/api/peer/g6fwd/apply":   handleG6PeerApply,
		"/api/peer/g6fwd/confirm": handleG6PeerConfirm,
		"/api/peer/g6fwd/down":    handleG6PeerDown,
		"/api/peer/g6fwd/status":  handleG6PeerStatus,
		"/api/peer/g6fwd/echo":    handleG6PeerEcho,
		"/api/peer/g6fwd/update6": handleG6PeerUpdate6,
		"/api/peer/g6fwd/hello":   handleG6PeerHello,
	} {
		mux.HandleFunc("POST "+peerRoutePrefix+path, requireG6Hidden(h))
	}
}

// ---- the calls ----

// g6PeerInfo is what one server tells the other before a link is made.
type g6PeerInfo struct {
	Version   string   `json:"version"`
	PublicIP6 string   `json:"public_ip6"`
	PublicIP4 string   `json:"public_ip4"`
	PanelPort int      `json:"panel_port"`
	IDs       []int    `json:"ids"`  // link IDs in use (and h6fN devices)
	Keys      []int    `json:"keys"` // GRE keys in use
	Nets      []string `json:"nets"` // inner addresses and networks in use
	Manual    g6Manual `json:"manual"`
	// Features this panel can run for a link ("frp": FRP inside the link,
	// its binaries installed); absent on panels older than it.
	Features []string `json:"features,omitempty"`
}

func localG6Info() g6PeerInfo {
	man := detectG6Manual()
	in := g6PeerInfo{Version: panelVersion, PublicIP6: g6PickLocal6Cached(), PublicIP4: savedPublicIP(), PanelPort: cfg.Port, Manual: man,
		Nets: g6UsedNets(0, man)}
	if g6FRPReady() {
		in.Features = append(in.Features, g6FeatureFRP, g6FeatureFRPNoMux)
	}
	for _, l := range loadG6().Links {
		in.IDs = append(in.IDs, l.ID)
	}
	for id := 1; id <= 999; id++ {
		if !containsInt(in.IDs, id) && g6DevExists("h6f"+strconv.Itoa(id)) {
			in.IDs = append(in.IDs, id)
		}
	}
	for k := range g6UsedKeys() {
		in.Keys = append(in.Keys, k)
	}
	if man.Key > 0 {
		in.Keys = append(in.Keys, man.Key)
	}
	for _, l := range loadG6().Links {
		in.Keys = append(in.Keys, l.Key)
	}
	return in
}

func handleG6PeerInfo(w http.ResponseWriter, r *http.Request) {
	markPeerSeen()
	writeJSON(w, localG6Info())
}

type g6ApplyRequest struct {
	Link       g6Link `json:"link"` // as the Iran side sees it
	ConfirmSec int    `json:"confirm_sec"`
	IranPort   int    `json:"iran_port"` // where the Iran panel answers
}

// g6Mirror is link l as the other side sees it.
func g6Mirror(l g6Link) g6Link {
	m := l
	m.ID, m.PeerID = 0, l.ID
	m.Role = "foreign"
	if !l.iran() {
		m.Role = "iran"
	}
	m.Local6, m.Remote6 = l.Remote6, l.Local6
	m.Local4, m.Remote4 = l.Remote4, l.Local4
	if m.Role == "foreign" {
		m.Local4 = "" // only the Iran side matches its IPv4
	}
	m.PeerPort, m.PeerBase = 0, ""
	m.State, m.LastError, m.ConfirmBy = "", "", ""
	return m
}

// handleG6PeerApply (foreign side): bring this side of a link up. It stays
// up only when the Iran side confirms it in time.
func handleG6PeerApply(w http.ResponseWriter, r *http.Request) {
	var req g6ApplyRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 256<<10)).Decode(&req); err != nil {
		writeAPIError(w, r, "E-G6-01", "invalid request json")
		return
	}
	caller := g6CallerOf(r)
	l := g6Mirror(req.Link)
	if old, ok := g6ByToken(req.Link.Token); ok {
		l.ID = old.ID // the same link again
	} else if !caller.hub {
		// only this server's Iran hub makes links here
		writeAPIError(w, r, "E-G6-01", "only the Iran server this one serves may make an IPv6 GRE Forward link here")
		return
	} else if !hasPro(proG6Fwd) {
		// a new link needs a license on both servers; one already made
		// keeps being applied (edits, a new address) without it
		writeAPIError(w, r, "E-LIC-01", "IPv6 GRE Forward is a Hashem Pro feature, on both servers: activate a license on the foreign server (Machine: "+getMachineHash()+")")
		return
	} else if l.ID = g6NextID(nil); l.ID == 0 {
		writeAPIError(w, r, "E-G6-02", "no free link number on this server")
		return
	}
	l.Enabled = true
	if req.IranPort > 0 && req.IranPort <= 65535 {
		l.PeerPort = req.IranPort
	}
	warn, err := g6ApplyForeign(l, req.ConfirmSec)
	if err != nil {
		writeAPIError(w, r, "E-G6-02", err.Error())
		return
	}
	markPeerSeen()
	writeJSON(w, map[string]any{"status": "ok", "id": l.ID, "warnings": warn})
}

// g6ApplyForeign checks link l (the foreign half) against this server and
// brings it up, to be confirmed within confirmSec.
func g6ApplyForeign(l g6Link, confirmSec int) ([]string, error) {
	if l.Role != "foreign" {
		return nil, errors.New("this server is the foreign side of the link")
	}
	if err := l.validate(); err != nil {
		return nil, err
	}
	if !g6HasAddr6(l.Local6) {
		return nil, fmt.Errorf("the IPv6 address %s is not on this server (its addresses changed?)", l.Local6)
	}
	man := detectG6Manual()
	if old, ok := g6Get(l.ID); ok && old.Token != l.Token {
		return nil, fmt.Errorf("link number %d is already used here by another IPv6 GRE Forward link", l.ID)
	} else if !ok && g6DevExists(l.dev()) {
		return nil, fmt.Errorf("a device named %s already exists here", l.dev())
	}
	for _, o := range loadG6().Links {
		if o.ID != l.ID && o.Remote6 == l.Remote6 && o.Key == l.Key {
			return nil, fmt.Errorf("link %d already uses GRE key %d with %s", o.ID, l.Key, l.Remote6)
		}
	}
	used := g6UsedKeys()
	if old, ok := g6Get(l.ID); ok && old.Key == l.Key {
		delete(used, l.Key) // our own device
	}
	if used[l.Key] || (man.Key > 0 && man.Key == l.Key) {
		return nil, fmt.Errorf("GRE key %d is already used on this server", l.Key)
	}
	if why := greOverlap(l.ForeignIn, g6UsedNets(l.ID, man)); why != "" {
		return nil, fmt.Errorf("the inner network of %s overlaps %s on this server", l.ForeignIn, why)
	}
	if confirmSec <= 0 || confirmSec > 600 {
		confirmSec = int(g6ConfirmAfter / time.Second)
	}
	l.State = "pending"
	l.ConfirmBy = time.Now().Add(time.Duration(confirmSec) * time.Second).Format(time.RFC3339)
	l.LastError = ""
	if err := g6Put(l); err != nil {
		return nil, err
	}
	if err := g6Up(l); err != nil {
		_, _ = g6Update(l.ID, func(x *g6Link) { x.State, x.LastError, x.Enabled, x.ConfirmBy = "failed", err.Error(), false, "" })
		return nil, err
	}
	g6Log(l, "this side is up, waiting for the Iran side to confirm")
	return g6ForeignWarnings(l), nil
}

type g6IDRequest struct {
	ID     int    `json:"id"`
	Remove bool   `json:"remove,omitempty"`
	Why    string `json:"why,omitempty"`
}

// g6ReqID reads an ID request and resolves the link it is about.
func g6ReqID(r *http.Request, req *g6IDRequest) (int, bool) {
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(req) != nil {
		return 0, false
	}
	return g6CallerOf(r).resolve(req.ID)
}

func handleG6PeerConfirm(w http.ResponseWriter, r *http.Request) {
	var req g6IDRequest
	id, ok := g6ReqID(r, &req)
	if !ok {
		writeAPIError(w, r, "E-G6-01", "")
		return
	}
	l, err := g6Update(id, func(x *g6Link) { x.State, x.ConfirmBy, x.LastError = "up", "", "" })
	if err != nil {
		writeAPIError(w, r, "E-G6-03", err.Error())
		return
	}
	g6Log(l, "confirmed by the Iran side")
	markPeerSeen()
	writeJSON(w, map[string]any{"status": "ok"})
}

func handleG6PeerDown(w http.ResponseWriter, r *http.Request) {
	var req g6IDRequest
	id, ok := g6ReqID(r, &req)
	if !ok {
		writeAPIError(w, r, "E-G6-01", "")
		return
	}
	l, ok := g6Get(id)
	if !ok {
		writeJSON(w, map[string]any{"status": "ok", "note": "no such link here"})
		return
	}
	g6TakeDown(l, req.Remove, req.Why)
	writeJSON(w, map[string]any{"status": "ok"})
}

// g6TakeDown takes link l down on this server (and forgets it with remove).
func g6TakeDown(l g6Link, remove bool, why string) {
	_ = g6Down(l, remove)
	if remove {
		_ = g6Delete(l.ID)
		g6RestoreRPFilter()
		g6Log(l, "removed: "+why)
		return
	}
	_, _ = g6Update(l.ID, func(x *g6Link) {
		x.Enabled, x.ConfirmBy = false, ""
		if why != "" {
			x.State, x.LastError = "failed", why
		} else {
			x.State = "down"
		}
	})
	g6Log(l, "taken down: "+why)
}

func handleG6PeerStatus(w http.ResponseWriter, r *http.Request) {
	var req g6IDRequest
	id, ok := g6ReqID(r, &req)
	if !ok {
		writeAPIError(w, r, "E-G6-01", "")
		return
	}
	l, ok := g6Get(id)
	if !ok {
		writeAPIError(w, r, "E-G6-03", "the other server does not have this IPv6 GRE Forward link (any more)")
		return
	}
	markPeerSeen()
	writeJSON(w, map[string]any{"link": g6Public(l), "health": g6LiveHealth(l)})
}

// g6Public is l without its token.
func g6Public(l g6Link) g6Link { l.Token = ""; return l }

func handleG6PeerUpdate6(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID      int    `json:"id"`
		Remote6 string `json:"remote6"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req) != nil {
		writeAPIError(w, r, "E-G6-01", "")
		return
	}
	id, ok := g6CallerOf(r).resolve(req.ID)
	if !ok {
		writeAPIError(w, r, "E-G6-01", "")
		return
	}
	v6, err := g6CanonIP6(req.Remote6, "the other server's new IPv6")
	if err != nil {
		writeAPIError(w, r, "E-G6-01", err.Error())
		return
	}
	l, err := g6Update(id, func(x *g6Link) { x.Remote6 = v6 })
	if err != nil {
		writeAPIError(w, r, "E-G6-03", err.Error())
		return
	}
	if l.Enabled {
		if err := g6Up(l); err != nil {
			writeAPIError(w, r, "E-G6-02", err.Error())
			return
		}
	}
	g6Log(l, "the other server's IPv6 is now "+v6)
	writeJSON(w, map[string]any{"status": "ok"})
}

// handleG6PeerHello (Iran side): the foreign server imported a link bundle
// and says where its panel answers; the Iran side finishes the link.
func handleG6PeerHello(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID        int    `json:"id"` // the foreign side's number for the link
		PanelPort int    `json:"panel_port"`
		Local6    string `json:"local6"`
	}
	c := g6CallerOf(r)
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req) != nil || c.link == 0 {
		writeAPIError(w, r, "E-G6-01", "")
		return
	}
	l, err := g6Update(c.link, func(x *g6Link) {
		if req.ID > 0 && req.ID <= 999 {
			x.PeerID = req.ID
		}
		if req.PanelPort > 0 && req.PanelPort <= 65535 {
			x.PeerPort = req.PanelPort
		}
		if v6, err := g6CanonIP6(req.Local6, "the foreign IPv6"); err == nil {
			x.Remote6 = v6
		}
	})
	if err != nil || !l.iran() {
		writeAPIError(w, r, "E-G6-03", "no such IPv6 GRE Forward link on the Iran side")
		return
	}
	markPeerSeen()
	writeJSON(w, map[string]any{"status": "ok"})
	if l.State == "waiting" {
		go func() {
			if _, err := startG6Job(l, "activate", nil); err != nil {
				log.Printf("[g6fwd] link %d: %v", l.ID, err)
			}
		}()
	}
}

// ---- echo: the data test ----

// handleG6PeerEcho opens a TCP and a UDP echo on one free port for a short
// while, so the other server can send real data both ways over IPv4, IPv6
// and the link itself. It echoes at most what it is sent (no amplification).
func handleG6PeerEcho(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Seconds int `json:"seconds"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req)
	if req.Seconds <= 0 || req.Seconds > 120 {
		req.Seconds = 45
	}
	port, err := g6StartEcho(time.Duration(req.Seconds) * time.Second)
	if err != nil {
		writeAPIError(w, r, "E-G6-04", err.Error())
		return
	}
	writeJSON(w, map[string]any{"port": port, "seconds": req.Seconds})
}

var (
	g6EchoMu     sync.Mutex
	g6EchoActive int
)

const g6EchoMaxActive = 4

// g6StartEcho listens on one port for TCP and UDP (both families) and echoes.
var g6StartEcho = func(d time.Duration) (int, error) {
	g6EchoMu.Lock()
	defer g6EchoMu.Unlock()
	if g6EchoActive >= g6EchoMaxActive {
		return 0, errors.New("too many echo tests running already: wait a moment")
	}
	for try := 0; try < 20; try++ {
		tl, err := net.Listen("tcp", ":0")
		if err != nil {
			return 0, err
		}
		port := tl.Addr().(*net.TCPAddr).Port
		ul, err := net.ListenPacket("udp", ":"+strconv.Itoa(port))
		if err != nil {
			_ = tl.Close()
			continue
		}
		undo := g6UFWTemp(port)
		g6EchoActive++
		go g6EchoServe(tl, ul, d, func() {
			undo()
			g6EchoMu.Lock()
			if g6EchoActive > 0 {
				g6EchoActive--
			}
			g6EchoMu.Unlock()
		})
		return port, nil
	}
	return 0, errors.New("no free port for the echo test")
}

func g6EchoServe(tl net.Listener, ul net.PacketConn, d time.Duration, undo func()) {
	deadline := time.Now().Add(d)
	_ = ul.SetDeadline(deadline)
	go func() {
		time.Sleep(d)
		_ = tl.Close()
		_ = ul.Close()
		undo()
	}()
	go func() {
		buf := make([]byte, 2048)
		for {
			n, addr, err := ul.ReadFrom(buf)
			if err != nil {
				return
			}
			_, _ = ul.WriteTo(buf[:n], addr)
		}
	}()
	sem := make(chan struct{}, 32)
	for {
		c, err := tl.Accept()
		if err != nil {
			return
		}
		select {
		case sem <- struct{}{}:
			go func(c net.Conn) {
				defer func() { <-sem }()
				defer c.Close()
				_ = c.SetDeadline(deadline)
				buf := make([]byte, 4096)
				for {
					n, err := c.Read(buf)
					if n > 0 {
						if _, werr := c.Write(buf[:n]); werr != nil {
							return
						}
					}
					if err != nil {
						return
					}
				}
			}(c)
		default:
			_ = c.Close()
		}
	}
}

// g6UFWTemp opens port in an active ufw and returns what closes it again (a
// rule that was there before is left alone).
func g6UFWTemp(port int) func() {
	out, err := exec.Command("ufw", "status").CombinedOutput()
	if err != nil || !strings.Contains(string(out), "Status: active") {
		return func() {}
	}
	var added []string
	for _, pr := range []string{"tcp", "udp"} {
		rule := fmt.Sprintf("%d/%s", port, pr)
		if o, err := exec.Command("ufw", "allow", rule).CombinedOutput(); err == nil && !strings.Contains(string(o), "Skipping") {
			added = append(added, rule)
		}
	}
	return func() {
		for _, rule := range added {
			_, _ = exec.Command("ufw", "delete", "allow", rule).CombinedOutput()
		}
	}
}

// g6DataResult is one data test: family, protocol and size.
type g6DataResult struct {
	Family string  `json:"family"` // ipv4 | ipv6 | tunnel
	Proto  string  `json:"proto"`  // tcp | udp
	Size   int     `json:"size"`
	OK     bool    `json:"ok"`
	Ms     float64 `json:"ms,omitempty"`
	Error  string  `json:"error,omitempty"`
}

// g6DataTest sends size random bytes to host:port and expects them back.
var g6DataTest = func(src, proto, host string, port, size int, timeout time.Duration) (float64, error) {
	payload := make([]byte, size)
	for i := range payload {
		payload[i] = byte('a' + i%26)
	}
	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	c, err := g6Dial(ctx, proto, hostPort(host, port), src, timeout)
	if err != nil {
		return 0, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(timeout))
	got := make([]byte, size)
	if proto == "udp" {
		// UDP may lose one datagram: try three times
		var lastErr error
		for try := 0; try < 3; try++ {
			if _, err := c.Write(payload); err != nil {
				return 0, err
			}
			_ = c.SetReadDeadline(time.Now().Add(timeout / 3))
			n, err := c.Read(got)
			if err == nil && n == size && bytes.Equal(got[:n], payload) {
				return float64(time.Since(start).Microseconds()) / 1000, nil
			}
			lastErr = err
		}
		if lastErr == nil {
			lastErr = errors.New("the answer was not the data sent")
		}
		return 0, lastErr
	}
	if _, err := c.Write(payload); err != nil {
		return 0, err
	}
	if _, err := io.ReadFull(c, got); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return 0, errors.New("connected, but the data did not come back")
		}
		return 0, err
	}
	if !bytes.Equal(got, payload) {
		return 0, errors.New("the answer was not the data sent")
	}
	return float64(time.Since(start).Microseconds()) / 1000, nil
}

// g6RunDataTests sends 64 and 1200 bytes over TCP and UDP to each target.
// src6 is the source for the IPv6 target (the link's own address).
func g6RunDataTests(targets map[string]string, port int, src6 string) []g6DataResult {
	var out []g6DataResult
	var mu sync.Mutex
	var wg sync.WaitGroup
	for fam, host := range targets {
		if host == "" {
			continue
		}
		for _, proto := range []string{"tcp", "udp"} {
			for _, size := range []int{64, 1200} {
				wg.Add(1)
				go func(fam, host, proto string, size int) {
					defer wg.Done()
					src := ""
					if fam == "ipv6" {
						src = src6
					}
					ms, err := g6DataTest(src, proto, host, port, size, 4*time.Second)
					r := g6DataResult{Family: fam, Proto: proto, Size: size, OK: err == nil, Ms: rttRound(ms)}
					if err != nil {
						r.Error = g6ShortErr(err)
					}
					mu.Lock()
					out = append(out, r)
					mu.Unlock()
				}(fam, host, proto, size)
			}
		}
	}
	wg.Wait()
	order := map[string]int{"ipv4": 0, "ipv6": 1, "tunnel": 2}
	sortG6Results(out, order)
	return out
}

func sortG6Results(rs []g6DataResult, order map[string]int) {
	less := func(a, b g6DataResult) bool {
		if order[a.Family] != order[b.Family] {
			return order[a.Family] < order[b.Family]
		}
		if a.Proto != b.Proto {
			return a.Proto < b.Proto
		}
		return a.Size < b.Size
	}
	for i := 1; i < len(rs); i++ {
		for j := i; j > 0 && less(rs[j], rs[j-1]); j-- {
			rs[j], rs[j-1] = rs[j-1], rs[j]
		}
	}
}

func g6ShortErr(err error) string {
	s := err.Error()
	switch {
	case strings.Contains(s, "i/o timeout"):
		return "no answer (timeout)"
	case strings.Contains(s, "connection refused"):
		return "refused"
	case strings.Contains(s, "network is unreachable"), strings.Contains(s, "no route"):
		return "no route"
	}
	if i := strings.LastIndex(s, ": "); i >= 0 && len(s)-i < 60 {
		return s[i+2:]
	}
	return s
}

// g6Passed reports whether every test of family and protocol passed.
func g6Passed(rs []g6DataResult, fam, proto string) bool {
	n := 0
	for _, r := range rs {
		if r.Family == fam && r.Proto == proto {
			n++
			if !r.OK {
				return false
			}
		}
	}
	return n > 0
}

// ---- the client ----

// g6Via is a way to reach the other panel for link l (its token over IPv6,
// or a tunnel's own channel before the other side knows the link).
type g6Via func(method, path string, payload any, timeout time.Duration) ([]byte, error)

// g6CallFn sends one call for link l with its token; a var for tests.
var g6CallFn = g6CallReal

func g6ViaLink(l g6Link) g6Via {
	return func(method, path string, payload any, timeout time.Duration) ([]byte, error) {
		// the link's address may have been healed since this was made
		if cur, ok := g6Get(l.ID); ok && cur.Token == l.Token && cur.Local6 != "" {
			l.Local6 = cur.Local6
		}
		return g6CallFn(l, method, path, payload, timeout)
	}
}

// g6Bases are the other panel's base URLs: its IPv6 first.
func g6Bases(l g6Link) []string {
	var ports []int
	for _, p := range []int{l.PeerPort, cfg.Port, 7777} {
		if p > 0 && p <= 65535 && !containsInt(ports, p) {
			ports = append(ports, p)
		}
	}
	var out []string
	for _, h := range []string{l.Remote6, l.Remote4} {
		if h == "" {
			continue
		}
		for _, p := range ports {
			out = append(out, "http://"+hostPort(h, p))
		}
	}
	return out
}

func g6CallReal(l g6Link, method, path string, payload any, timeout time.Duration) ([]byte, error) {
	if l.Token == "" {
		return nil, errors.New("the link has no token")
	}
	var body []byte
	if payload != nil {
		var err error
		if body, err = json.Marshal(payload); err != nil {
			return nil, err
		}
	}
	tr := &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		return g6Dial(ctx, network, addr, l.Local6, peerDialTimeout)
	}}
	defer tr.CloseIdleConnections()
	client := &http.Client{Timeout: timeout, Transport: tr,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var lastErr error
	for _, base := range peerOrderURLs(g6Bases(l)) {
		req, err := http.NewRequest(method, base+peerRoutePrefix+path, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Peer-Secret", l.Token)
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			if peerConnectFailed(err) {
				peerMarkDown(peerHostKey(base))
			}
			continue
		}
		peerMarkUp(peerHostKey(base))
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		_ = resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 && json.Valid(data) {
			if p := g6PortOf(base); p > 0 && p != l.PeerPort {
				_, _ = g6Update(l.ID, func(x *g6Link) { x.PeerPort = p })
			}
			return data, nil
		}
		if resp.StatusCode == http.StatusNotFound {
			lastErr = errors.New("the other panel does not know this link's token: the link was removed there, or that panel is older than this feature (update it)")
			continue
		}
		lastErr = peerAnswerErr(data)
		if lastErr == nil {
			lastErr = fmt.Errorf("the other panel answered HTTP %d", resp.StatusCode)
		}
		return nil, lastErr
	}
	if lastErr == nil {
		lastErr = errors.New("no address of the other panel is known")
	}
	return nil, fmt.Errorf("the other panel could not be reached over IPv6 or IPv4: %v", lastErr)
}

func g6PortOf(base string) int {
	i := strings.LastIndexByte(base, ':')
	if i < 0 {
		return 0
	}
	p, _ := strconv.Atoi(base[i+1:])
	return p
}

// g6Log writes one line about a link to the panel log.
func g6Log(l g6Link, msg string) {
	log.Printf("[g6fwd] link %d (%s, %s): %s", l.ID, l.Name, l.Role, msg)
}
