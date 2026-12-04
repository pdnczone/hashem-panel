package main

// IPv6 GRE Forward: making a link (and taking it away) on both servers, the
// carrier swap onto a link, the background watch and the admin API.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---- jobs ----

type g6Job struct {
	ID       int            `json:"id"`
	Kind     string         `json:"kind"`  // activate | stop | remove | test
	State    string         `json:"state"` // running | ok | failed | rolled_back
	Error    string         `json:"error,omitempty"`
	Steps    []swapStep     `json:"steps"`
	Tests    []g6DataResult `json:"tests,omitempty"`
	Warnings []string       `json:"warnings,omitempty"`
	Started  string         `json:"started"`
	Finished string         `json:"finished,omitempty"`
}

var (
	g6JobsMu sync.Mutex
	g6Jobs   = map[int]*g6Job{}
	// waits: vars so tests run fast
	g6PingWait     = 20 * time.Second
	g6PollEvery    = time.Second
	g6ForeignWait  = 120 * time.Second // the foreign side's confirm deadline
	g6LocalConfirm = 180 * time.Second // this side's, while the job runs
)

func (j *g6Job) step(key, state, detail string) {
	g6JobsMu.Lock()
	defer g6JobsMu.Unlock()
	for i := range j.Steps {
		if j.Steps[i].Key == key {
			j.Steps[i].State = state
			if detail != "" {
				j.Steps[i].Detail = detail
			}
			return
		}
	}
	j.Steps = append(j.Steps, swapStep{Key: key, State: state, Detail: detail})
}

func (j *g6Job) finish(state, msg string) {
	g6JobsMu.Lock()
	defer g6JobsMu.Unlock()
	j.State, j.Error = state, msg
	j.Finished = time.Now().Format(time.RFC3339)
}

func (j *g6Job) setTests(t []g6DataResult) {
	g6JobsMu.Lock()
	j.Tests = append(j.Tests, t...)
	g6JobsMu.Unlock()
}

func (j *g6Job) warn(w ...string) {
	g6JobsMu.Lock()
	j.Warnings = append(j.Warnings, w...)
	g6JobsMu.Unlock()
}

func g6JobView(id int) *g6Job {
	g6JobsMu.Lock()
	defer g6JobsMu.Unlock()
	j := g6Jobs[id]
	if j == nil {
		return nil
	}
	c := *j
	c.Steps = append([]swapStep(nil), j.Steps...)
	c.Tests = append([]g6DataResult(nil), j.Tests...)
	c.Warnings = append([]string(nil), j.Warnings...)
	return &c
}

// startG6Job runs kind for link l in the background. via reaches the other
// panel before it knows the link (nil: the link's own token).
func startG6Job(l g6Link, kind string, via g6Via) (*g6Job, error) {
	g6JobsMu.Lock()
	if j := g6Jobs[l.ID]; j != nil && j.State == "running" {
		g6JobsMu.Unlock()
		return nil, fmt.Errorf("something is already running on this link; wait for it to finish")
	}
	j := &g6Job{ID: l.ID, Kind: kind, State: "running", Started: time.Now().Format(time.RFC3339)}
	g6Jobs[l.ID] = j
	g6JobsMu.Unlock()
	if via == nil {
		via = g6ViaLink(l)
	}
	go func() {
		var err error
		switch kind {
		case "activate":
			_, err = g6Activate(l, via, j)
		case "stop", "remove":
			err = g6StopBoth(l, kind == "remove", "stopped by the admin", j)
		case "test":
			err = g6TestOnly(l, j)
		}
		if err != nil {
			g6Log(l, kind+" failed: "+err.Error())
		}
		switch {
		case err == nil:
			j.finish("ok", "")
		case errors.Is(err, errG6RolledBack):
			j.finish("rolled_back", strings.TrimPrefix(err.Error(), errG6RolledBack.Error()+": "))
		default:
			j.finish("failed", err.Error())
		}
	}()
	return j, nil
}

var errG6RolledBack = errors.New("rolled back")

// g6Activate makes link l (the Iran half) work on both servers:
//
//	check    this side's ports and IPv6, the other server's IPv6, and real
//	         data over IPv4 and IPv6 (64 and 1200 bytes, TCP and UDP)
//	foreign  the foreign side comes up (it goes down by itself unless confirmed)
//	local    this side comes up
//	verify   ping and data through the link itself
//	confirm  the foreign side is told it may stay
//
// When a step after "foreign" fails, both sides are taken down again.
func g6Activate(l g6Link, via g6Via, j *g6Job) (g6Link, error) {
	for _, k := range []string{"check", "foreign", "local", "verify", "confirm"} {
		j.step(k, "pending", "")
	}
	if !l.iran() {
		return l, errors.New("start a link from its Iran server")
	}
	// check
	j.step("check", "run", "")
	l.Enabled = true
	if err := l.validate(); err != nil {
		j.step("check", "fail", err.Error())
		return l, err
	}
	// a link made on an address the provider does not route gets one that answers
	if better := g6BetterLocal6(l.Local6, l.Remote6); better != l.Local6 {
		g6Log(l, "this server's IPv6 "+l.Local6+" gets no answer; using "+better+" instead")
		l.Local6 = better
		_ = g6Put(l)
	}
	if !g6HasAddr6(l.Local6) {
		err := fmt.Errorf("the IPv6 address %s is not on this server", l.Local6)
		j.step("check", "fail", err.Error())
		return l, err
	}
	man := detectG6Manual()
	if err := g6CheckPorts(l, man); err != nil {
		j.step("check", "fail", err.Error())
		return l, err
	}
	var info g6PeerInfo
	raw, err := via("POST", "/api/peer/g6fwd/info", struct{}{}, 15*time.Second)
	if err == nil {
		err = json.Unmarshal(raw, &info)
	}
	if err != nil {
		err = fmt.Errorf("the foreign panel could not be asked: %v", err)
		j.step("check", "fail", err.Error())
		return l, err
	}
	if l.Remote6 == "" {
		l.Remote6 = info.PublicIP6
	}
	if !validPublicIP(l.Remote6, 6) {
		err := errors.New("the foreign server has no public IPv6 address")
		j.step("check", "fail", err.Error())
		return l, err
	}
	if info.PanelPort > 0 {
		l.PeerPort = info.PanelPort
	}
	if l.FRP && !containsString(info.Features, g6FeatureFRP) {
		err := fmt.Errorf("the foreign server cannot run FRP inside the link (it runs %s): run hashem update there, or turn encryption off for this link", firstNonEmpty(info.Version, "an older version"))
		j.step("check", "fail", err.Error())
		return l, err
	}
	// a connection each through the link when the foreign panel writes its
	// side the same way (an older one keeps tcpMux, which both then use)
	l.FRPNoMux = l.FRP && containsString(info.Features, g6FeatureFRPNoMux)
	if l.FRP && !g6FRPReady() {
		err := errors.New("FRP is not installed on this server: run hashem update, which installs it")
		j.step("check", "fail", err.Error())
		return l, err
	}
	if l.Remote4 == "" {
		l.Remote4 = info.PublicIP4
	}
	tests, err := g6PathTests(l, via)
	j.setTests(tests)
	if err != nil {
		j.step("check", "fail", err.Error())
		return l, err
	}
	j.step("check", "ok", g6TestSummary(tests))
	_ = g6Put(l)

	// foreign
	j.step("foreign", "run", "")
	raw, err = via("POST", "/api/peer/g6fwd/apply", g6ApplyRequest{Link: l, ConfirmSec: int(g6ForeignWait / time.Second), IranPort: cfg.Port}, 40*time.Second)
	if err != nil {
		j.step("foreign", "fail", err.Error())
		_, _ = g6Update(l.ID, func(x *g6Link) { x.State, x.LastError = "failed", "foreign side: "+err.Error() })
		return l, fmt.Errorf("the foreign server did not bring its side up, so nothing was changed: %v", err)
	}
	var ar struct {
		ID       int      `json:"id"`
		Warnings []string `json:"warnings"`
	}
	_ = json.Unmarshal(raw, &ar)
	if ar.ID > 0 {
		l.PeerID = ar.ID
	}
	j.warn(ar.Warnings...)
	j.step("foreign", "ok", fmt.Sprintf("device h6f%d on the foreign server", l.PeerID))

	// local
	j.step("local", "run", "")
	l.State, l.LastError = "pending", ""
	l.ConfirmBy = time.Now().Add(g6LocalConfirm).Format(time.RFC3339)
	if err := g6Put(l); err != nil {
		g6RollBack(l, via, j, "")
		return l, err
	}
	if err := g6Up(l); err != nil {
		j.step("local", "fail", err.Error())
		g6RollBack(l, via, j, err.Error())
		return l, fmt.Errorf("%w: this server could not bring its side up, so both sides were taken down: %v", errG6RolledBack, err)
	}
	j.step("local", "ok", "device "+l.dev())

	// verify
	j.step("verify", "run", "")
	ok, ms := false, -1.0
	for end := time.Now().Add(g6PingWait); ; {
		if ok, ms = g6Ping(l.dev(), l.ForeignIn); ok || time.Now().After(end) {
			break
		}
		time.Sleep(g6PollEvery)
	}
	if !ok {
		why := fmt.Sprintf("%s does not answer ping through the link", l.ForeignIn)
		j.step("verify", "fail", why)
		g6RollBack(l, via, j, why)
		return l, fmt.Errorf("%w: %s; both sides were taken down", errG6RolledBack, why)
	}
	tt, terr := g6TunnelTests(l)
	j.setTests(tt)
	if terr != nil {
		j.step("verify", "fail", terr.Error())
		g6RollBack(l, via, j, terr.Error())
		return l, fmt.Errorf("%w: %s; both sides were taken down", errG6RolledBack, terr.Error())
	}
	if !g6Passed(tt, "tunnel", "udp") {
		j.warn("UDP through the link did not come back from the foreign server's echo: check the foreign firewall for UDP on the link's device")
	}
	verified := fmt.Sprintf("ping %.1f ms, data both ways", ms)
	if l.FRP {
		if err := g6WaitFRP(l); err != nil {
			j.step("verify", "fail", err.Error())
			g6RollBack(l, via, j, err.Error())
			return l, fmt.Errorf("%w: %s; both sides were taken down", errG6RolledBack, err.Error())
		}
		verified += ", FRP with TLS connected"
	}
	j.step("verify", "ok", verified)

	// confirm
	j.step("confirm", "run", "")
	if _, err := g6ViaLink(l)("POST", "/api/peer/g6fwd/confirm", g6IDRequest{ID: l.PeerID}, 15*time.Second); err != nil {
		j.step("confirm", "fail", err.Error())
		g6RollBack(l, via, j, "the foreign server could not be confirmed: "+err.Error())
		return l, fmt.Errorf("%w: the foreign server could not be confirmed (%v); both sides were taken down", errG6RolledBack, err)
	}
	l, _ = g6Update(l.ID, func(x *g6Link) {
		x.State, x.ConfirmBy, x.LastError, x.PeerID, x.PeerPort = "up", "", "", l.PeerID, l.PeerPort
	})
	j.step("confirm", "ok", "")
	g6Log(l, "up")
	return l, nil
}

// g6RollBack takes both halves of a link down after a failed start.
func g6RollBack(l g6Link, via g6Via, j *g6Job, why string) {
	j.step("rollback", "run", "")
	_ = g6Down(l, false)
	_, _ = g6Update(l.ID, func(x *g6Link) { x.State, x.LastError, x.Enabled, x.ConfirmBy = "failed", why, false, "" })
	req := g6IDRequest{ID: l.PeerID, Why: "the Iran side could not finish the link: " + why}
	_, err := g6ViaLink(l)("POST", "/api/peer/g6fwd/down", req, 15*time.Second)
	if err != nil && via != nil {
		_, err = via("POST", "/api/peer/g6fwd/down", req, 15*time.Second)
	}
	if err != nil {
		j.step("rollback", "ok", "this side is down; the foreign side could not be told and takes itself down when it is not confirmed")
		return
	}
	j.step("rollback", "ok", "both sides are down")
}

// g6StopBoth takes link l down on both servers (remove: and forgets it).
// The foreign side is told first; it is fine when it cannot be reached.
func g6StopBoth(l g6Link, remove bool, why string, j *g6Job) error {
	j.step("foreign", "run", "")
	_, err := g6ViaLink(l)("POST", "/api/peer/g6fwd/down", g6IDRequest{ID: l.PeerID, Remove: remove, Why: why}, 15*time.Second)
	if err != nil {
		j.step("foreign", "fail", "the foreign server could not be told ("+err.Error()+"); remove the link there too")
	} else {
		j.step("foreign", "ok", "")
	}
	j.step("local", "run", "")
	if remove {
		g6TakeDown(l, true, why)
	} else {
		_ = g6Down(l, false)
		_, _ = g6Update(l.ID, func(x *g6Link) { x.Enabled, x.State, x.ConfirmBy = false, "down", "" })
	}
	j.step("local", "ok", "")
	return nil
}

// g6PathTests: data over IPv4 and IPv6 to the foreign server's echo. IPv6
// must carry TCP data in both sizes; IPv4 is only reported.
func g6PathTests(l g6Link, via g6Via) ([]g6DataResult, error) {
	raw, err := via("POST", "/api/peer/g6fwd/echo", map[string]int{"seconds": 40}, 15*time.Second)
	var e struct {
		Port int `json:"port"`
	}
	if err == nil {
		err = json.Unmarshal(raw, &e)
	}
	if err != nil || e.Port <= 0 {
		return nil, fmt.Errorf("the foreign server could not open the data test: %v", err)
	}
	targets := map[string]string{"ipv6": l.Remote6}
	if l.Remote4 != "" {
		targets["ipv4"] = l.Remote4
	}
	rs := g6RunDataTests(targets, e.Port, l.Local6)
	if !g6Passed(rs, "ipv6", "tcp") {
		return rs, errors.New("IPv6 between the two servers does not carry TCP data (see the data test), so the link would not either")
	}
	return rs, nil
}

// g6TunnelTests: data through the link to the foreign inner address.
func g6TunnelTests(l g6Link) ([]g6DataResult, error) {
	raw, err := g6ViaLink(l)("POST", "/api/peer/g6fwd/echo", map[string]int{"seconds": 30}, 15*time.Second)
	var e struct {
		Port int `json:"port"`
	}
	if err == nil {
		err = json.Unmarshal(raw, &e)
	}
	if err != nil || e.Port <= 0 {
		return nil, fmt.Errorf("the foreign server could not open the data test over IPv6: %v", err)
	}
	rs := g6RunDataTests(map[string]string{"tunnel": l.ForeignIn}, e.Port, "")
	if !g6Passed(rs, "tunnel", "tcp") {
		return rs, errors.New("TCP data does not pass through the link (ping does): MTU or the foreign firewall")
	}
	return rs, nil
}

// g6TestOnly runs the data tests of a link without changing anything.
func g6TestOnly(l g6Link, j *g6Job) error {
	j.step("check", "run", "")
	rs, err := g6PathTests(l, g6ViaLink(l))
	j.setTests(rs)
	if err != nil {
		j.step("check", "fail", err.Error())
	} else {
		j.step("check", "ok", g6TestSummary(rs))
	}
	if l.Enabled {
		j.step("verify", "run", "")
		tt, terr := g6TunnelTests(l)
		j.setTests(tt)
		if terr != nil {
			j.step("verify", "fail", terr.Error())
			return terr
		}
		j.step("verify", "ok", "")
	}
	return err
}

func g6TestSummary(rs []g6DataResult) string {
	var parts []string
	for _, fam := range []string{"ipv4", "ipv6", "tunnel"} {
		for _, pr := range []string{"tcp", "udp"} {
			n, ok := 0, 0
			for _, r := range rs {
				if r.Family == fam && r.Proto == pr {
					n++
					if r.OK {
						ok++
					}
				}
			}
			if n > 0 {
				parts = append(parts, fmt.Sprintf("%s %s %d/%d", strings.Replace(fam, "ipv", "IPv", 1), strings.ToUpper(pr), ok, n))
			}
		}
	}
	return strings.Join(parts, ", ")
}

// ---- making a new link ----

// g6NewIran builds the Iran half of a new link to a server whose panel info
// is known (zero info: a link for a bundle).
func g6NewIran(name, local6, remote6, local4, remote4 string, ports []g6Port, mtu int, tunnel int, info *g6PeerInfo) (g6Link, error) {
	man := detectG6Manual()
	var peerIDs, peerKeys []int
	var peerNets []string
	if info != nil {
		peerIDs, peerKeys, peerNets = info.IDs, info.Keys, info.Nets
		if remote6 == "" {
			remote6 = info.PublicIP6
		}
		if remote4 == "" {
			remote4 = info.PublicIP4
		}
	}
	if local6 == "" {
		local6 = g6PickLocal6(remote6)
	}
	if local4 == "" {
		local4 = savedPublicIP()
	}
	if local4 != "" && !g6HasAddr4(local4) {
		local4 = "" // behind 1:1 NAT: match every local address
	}
	l := g6Link{Name: name, Role: "iran", Tunnel: tunnel, Local6: local6, Remote6: remote6, Local4: local4, Remote4: remote4,
		MTU: mtu, Ports: ports, Token: randomToken(32), Enabled: false, State: "new"}
	if info != nil && info.PanelPort > 0 {
		l.PeerPort = info.PanelPort
	}
	if l.ID = g6NextID(nil); l.ID == 0 {
		return l, errors.New("no free link number")
	}
	used := append(g6UsedNets(0, man), peerNets...)
	if l.IranIn, l.ForeignIn = g6FreePair(used); l.IranIn == "" {
		return l, errors.New("no free inner /30 in 10.79.0.0/16")
	}
	if l.Key = g6FreeKey(l.ID, man, peerKeys...); l.Key == 0 {
		return l, errors.New("no free GRE key")
	}
	_ = peerIDs // each side numbers its own links
	// a bundle link may learn the foreign IPv6 when that server says hello
	return l, l.check(info == nil)
}

var g6HasAddr4 = func(ip string) bool {
	out, err := g6Cmd("ip", "-4", "-o", "addr", "show")
	return err == nil && strings.Contains(out, " "+ip+"/")
}

// g6Bundle is what the foreign server imports when the two panels have no
// channel yet.
type g6Bundle struct {
	V        int    `json:"v"`
	Link     g6Link `json:"link"`
	IranPort int    `json:"iran_port"`
}

const g6BundlePrefix = "hg6_"

func makeG6Bundle(l g6Link) string {
	b := g6Bundle{V: 1, Link: l, IranPort: cfg.Port}
	b.Link.State, b.Link.LastError, b.Link.ConfirmBy, b.Link.UpdatedAt = "", "", "", ""
	data, _ := json.Marshal(b)
	return g6BundlePrefix + base64.RawURLEncoding.EncodeToString(data)
}

func parseG6Bundle(s string) (g6Bundle, error) {
	var b g6Bundle
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, g6BundlePrefix) || len(s) > 64<<10 {
		return b, errors.New("this is not an IPv6 GRE Forward bundle (it starts with hg6_)")
	}
	data, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(s, g6BundlePrefix))
	if err != nil || json.Unmarshal(data, &b) != nil || b.V != 1 {
		return b, errors.New("the bundle is damaged: copy it again in one piece")
	}
	if !b.Link.iran() || b.Link.Token == "" {
		return b, errors.New("the bundle does not describe an Iran server's link")
	}
	return b, nil
}

// g6ImportBundle (foreign side): bring this side up from a bundle and tell
// the Iran panel, which then checks the link and confirms it.
func g6ImportBundle(s string) (g6Link, []string, error) {
	b, err := parseG6Bundle(s)
	if err != nil {
		return g6Link{}, nil, err
	}
	l := g6Mirror(b.Link)
	if l.Local6 == "" {
		l.Local6 = g6PickLocal6(l.Remote6)
	} else {
		l.Local6 = g6BetterLocal6(l.Local6, l.Remote6)
	}
	if old, ok := g6ByToken(b.Link.Token); ok {
		l.ID = old.ID
	} else if l.ID = g6NextID(nil); l.ID == 0 {
		return l, nil, errors.New("no free link number on this server")
	}
	if b.IranPort > 0 && b.IranPort <= 65535 {
		l.PeerPort = b.IranPort
	}
	l.Enabled = true
	// the Iran side runs its checks once it hears from this server: give it time
	warn, err := g6ApplyForeign(l, 300)
	if err != nil {
		return l, nil, err
	}
	l, _ = g6Get(l.ID)
	if _, err := g6ViaLink(l)("POST", "/api/peer/g6fwd/hello", map[string]any{"id": l.ID, "panel_port": cfg.Port, "local6": l.Local6}, 15*time.Second); err != nil {
		warn = append(warn, "the Iran panel could not be told over IPv6 ("+err.Error()+"); press Start on the Iran server within 5 minutes, or this side goes down again")
	}
	return l, warn, nil
}

// ---- carrier swap onto a link ----

// g6ViaTunnelFn reaches the foreign panel of tunnel t over its own channel,
// IPv6 first; a var for tests.
var g6ViaTunnelFn = func(t swapTunnel) g6Via {
	return func(method, path string, payload any, timeout time.Duration) ([]byte, error) {
		if t.Main {
			c := loadPeerConfig()
			if c.Role != "master" || c.PeerSecret == "" {
				return nil, errNoPeerLink
			}
			return sendToPeerOpts(path, method, payload, timeout, true)
		}
		return tunnelPeerCallOpts(t, method, path, payload, timeout, true)
	}
}

// g6TunnelPorts are tunnel t's user ports as link ports: TCP and UDP, with
// NAT back for UDP (the engine hid the user's address from UDP services
// before, so nothing is lost, and a service on 0.0.0.0 keeps answering).
// Backhaul's "8080=80" keeps its mapping; a many-to-one range or a port tied
// to an address cannot be carried.
func g6TunnelPorts(t swapTunnel) ([]g6Port, error) {
	var out []g6Port
	seen := map[int]bool{}
	add := func(p, to int) {
		if p > 0 && p <= 65535 && !seen[p] {
			seen[p] = true
			out = append(out, g6Port{Port: p, To: to, Proto: "both", NATBack: true})
		}
	}
	if len(t.Raw) == 0 {
		for _, p := range t.Ports {
			add(p, 0)
		}
		return out, nil
	}
	for _, raw := range t.Raw {
		raw = strings.TrimSpace(raw)
		left, right, mappedPort := strings.Cut(raw, "=")
		if strings.Contains(left, ":") || strings.Contains(right, ":") {
			return nil, fmt.Errorf("the tunnel's port %q is tied to an address, which an IPv6 GRE Forward link cannot carry", raw)
		}
		if mappedPort {
			to, err := strconv.Atoi(right)
			if err != nil || strings.Contains(left, "-") {
				return nil, fmt.Errorf("the tunnel's port %q maps a range to one port, which an IPv6 GRE Forward link cannot carry", raw)
			}
			from, err := strconv.Atoi(left)
			if err != nil {
				return nil, fmt.Errorf("bad port %q", raw)
			}
			add(from, to)
			continue
		}
		ps, err := parsePortList(left)
		if err != nil {
			return nil, fmt.Errorf("bad port %q: %v", raw, err)
		}
		for _, p := range ps {
			add(p, 0)
		}
	}
	if len(out) > g6MaxPorts {
		return nil, fmt.Errorf("the tunnel has %d ports; a link carries %d at most", len(out), g6MaxPorts)
	}
	return out, nil
}

// startG6Swap moves tunnel t onto an IPv6 GRE Forward link (the swap dialog).
func startG6Swap(t swapTunnel, to carrierChoice) (*swapJob, error) {
	return startSwapWith(t, to, false, []string{"check", "foreign", "local", "verify", "confirm"}, func(j *swapJob) { runG6Swap(j, t) })
}

func runG6Swap(j *swapJob, t swapTunnel) {
	LogSecurityAudit("carrier_swap", "admin", "127.0.0.1", fmt.Sprintf("tunnel=%d from=%s to=g6fwd:ip6gre", t.ID, t.Current.ID()))
	via := g6ViaTunnelFn(t)
	j.step("check", "run", "")
	raw, err := via("POST", "/api/peer/g6fwd/info", struct{}{}, 20*time.Second)
	var info g6PeerInfo
	if err == nil {
		err = json.Unmarshal(raw, &info)
	}
	if err != nil {
		j.step("check", "fail", err.Error())
		j.finish("failed", "The foreign panel could not be asked (it must run this version or newer), so nothing was changed: "+err.Error())
		return
	}
	remote6 := info.PublicIP6
	if remote6 == "" {
		remote6 = loadTunnelLinks()[t.ID].PublicIP6
	}
	ports, err := g6TunnelPorts(t)
	if err != nil {
		j.step("check", "fail", err.Error())
		j.finish("failed", "Nothing was changed: "+err.Error())
		return
	}
	l, err := g6NewIran(t.Name, "", remote6, t.LocalPub, t.RemotePub, ports, g6DefaultMTU, t.ID+1, &info)
	if err == nil {
		err = g6Put(l)
	}
	if err != nil {
		j.step("check", "fail", err.Error())
		j.finish("failed", "Nothing was changed: "+err.Error())
		return
	}
	gj := &g6Job{ID: l.ID, Kind: "activate", State: "running"}
	g6JobsMu.Lock()
	g6Jobs[l.ID] = gj
	g6JobsMu.Unlock()
	done := make(chan struct{})
	go func() { // mirror the link job's steps into the swap job
		for {
			select {
			case <-done:
				return
			case <-time.After(300 * time.Millisecond):
			}
			if v := g6JobView(l.ID); v != nil {
				for _, s := range v.Steps {
					j.step(s.Key, s.State, s.Detail)
				}
			}
		}
	}()
	_, aerr := g6Activate(l, via, gj)
	close(done)
	if v := g6JobView(l.ID); v != nil {
		for _, s := range v.Steps {
			j.step(s.Key, s.State, s.Detail)
		}
		swapJobsMu.Lock()
		j.Note = strings.Join(v.Warnings, "; ")
		swapJobsMu.Unlock()
	}
	if aerr != nil {
		gj.finish("failed", aerr.Error())
		if cur, ok := g6Get(l.ID); ok && !cur.Enabled {
			_ = g6Down(cur, true)
			_ = g6Delete(l.ID)
		}
		state := "failed"
		if errors.Is(aerr, errG6RolledBack) {
			state = "reverted"
			swapJobsMu.Lock()
			j.Back = true
			swapJobsMu.Unlock()
		}
		j.finish(state, "The tunnel stays on "+carrierLabel(t.Current)+": "+aerr.Error())
		return
	}
	gj.finish("ok", "")
	saveSwapState(t.ID, "g6fwd:ip6gre")
	j.finish("ok", "")
	go runTunnelHealthOnce()
}

// startG6SwapBack takes tunnel t off its link, back to its own carrier. The
// tunnel's own carrier must be connected first, or users would be cut off.
func startG6SwapBack(t swapTunnel, l g6Link) (*swapJob, error) {
	to := t.Current
	return startSwapWith(t, to, false, []string{"check", "foreign", "local"}, func(j *swapJob) {
		j.step("check", "run", "")
		if !swapLinkedFn(t, t.Current) {
			why := "the tunnel's own carrier (" + carrierLabel(t.Current) + ") is not connected, so going back would cut users off; the link stays"
			j.step("check", "fail", why)
			j.finish("failed", why)
			return
		}
		j.step("check", "ok", "")
		gj := &g6Job{ID: l.ID}
		_ = g6StopBoth(l, true, "the tunnel went back to "+carrierLabel(t.Current), gj)
		for _, s := range gj.Steps {
			j.step(s.Key, s.State, s.Detail)
		}
		saveSwapState(t.ID, t.Current.ID())
		j.finish("ok", "")
		go runTunnelHealthOnce()
	})
}

// ---- background watch ----

var g6MonitorEvery = 15 * time.Second

// startG6Monitor runs the watch for the panel's lifetime.
func startG6Monitor() {
	go func() {
		time.Sleep(20 * time.Second)
		n := 0
		for {
			g6Tick(n%8 == 0) // the IPv6 check every 2 minutes
			if n%4 == 3 {
				g6PoolTick() // Auto Pool once a minute
			}
			n++
			time.Sleep(g6MonitorEvery)
		}
	}()
}

// g6Tick: a side not confirmed in time goes down; a link whose unit stopped
// is started again; a changed IPv6 address is taken over and the other
// server is told.
func g6Tick(check6 bool) {
	now := time.Now()
	for _, l := range loadG6().Links {
		if g6JobRunning(l.ID) {
			continue
		}
		if l.ConfirmBy != "" {
			if t, err := time.Parse(time.RFC3339, l.ConfirmBy); err == nil && now.After(t) {
				g6TakeDown(l, false, "the other server did not confirm the link in time, so this side was taken down again")
			}
			continue
		}
		if !l.Enabled || l.State != "up" {
			continue
		}
		if check6 && !g6HasAddr6(l.Local6) {
			if v6 := g6PickLocal6(l.Remote6); v6 != "" && v6 != l.Local6 && validPublicIP(v6, 6) {
				old := l.Local6
				l, _ = g6Update(l.ID, func(x *g6Link) { x.Local6 = v6 })
				g6Log(l, "this server's IPv6 changed from "+old+" to "+v6)
				if err := g6Up(l); err != nil {
					g6Log(l, "could not come up on the new address: "+err.Error())
					continue
				}
				if _, err := g6ViaLink(l)("POST", "/api/peer/g6fwd/update6", map[string]any{"id": l.PeerID, "remote6": v6}, 20*time.Second); err != nil {
					_, _ = g6Update(l.ID, func(x *g6Link) {
						x.LastError = "the other server could not be told about the new IPv6 " + v6 + ": " + err.Error()
					})
				}
				continue
			}
		}
		if !engineServiceActive(l.unit()) {
			g6Log(l, "the unit was not running: starting it again")
			if _, err := g6Cmd("systemctl", "restart", l.unit()); err != nil {
				_, _ = g6Update(l.ID, func(x *g6Link) { x.LastError = "the unit did not start again: " + err.Error() })
			}
		}
		if l.FRP && !engineServiceActive(l.frpUnit()) {
			g6Log(l, "FRP was not running: starting it again")
			if _, err := g6Cmd("systemctl", "restart", l.frpUnit()); err != nil {
				_, _ = g6Update(l.ID, func(x *g6Link) { x.LastError = "FRP did not start again: " + err.Error() })
			}
		}
	}
}

func g6JobRunning(id int) bool {
	g6JobsMu.Lock()
	defer g6JobsMu.Unlock()
	j := g6Jobs[id]
	return j != nil && j.State == "running"
}

// ---- admin API ----

type g6View struct {
	g6Link
	Health     *g6Health `json:"health,omitempty"`
	PeerHealth *g6Health `json:"peer_health,omitempty"`
	PeerError  string    `json:"peer_error,omitempty"`
	Job        *g6Job    `json:"job,omitempty"`
	TunnelName string    `json:"tunnel_name,omitempty"`
	// Bundle: an Iran link still waiting for its foreign server, so the
	// admin can copy it again from the Tunnel tab
	Bundle string `json:"bundle,omitempty"`
}

// g6Targets are the foreign servers this panel already reaches over a
// tunnel: a new link can be made with them without a bundle.
func g6Targets() []map[string]any {
	var out []map[string]any
	if st := currentLocal(); strings.Contains(strings.ToLower(st.Role), "iran") && st.RemotePub != "" {
		if c := loadPeerConfig(); c.Role == "master" && c.PeerSecret != "" {
			out = append(out, map[string]any{"tunnel": mainTunnelID, "name": linkNameOr("main", "first tunnel"), "remote4": st.RemotePub, "remote6": c.PeerIP6})
		}
	}
	links := loadTunnelLinks()
	for _, p := range loadPeers() {
		if p.Token == "" || p.Legacy {
			continue
		}
		out = append(out, map[string]any{"tunnel": p.ID, "name": p.Name, "remote4": p.RemotePub, "remote6": links[p.ID].PublicIP6})
	}
	return out
}

func linkNameOr(key, def string) string {
	if n := linkLabel(key); n != "" {
		return n
	}
	return def
}

func handleG6Get(w http.ResponseWriter, r *http.Request) {
	live := r.URL.Query().Get("live") == "1"
	only, _ := strconv.Atoi(r.URL.Query().Get("id"))
	var views []g6View
	for _, l := range loadG6().Links {
		if only > 0 && l.ID != only {
			continue
		}
		v := g6View{g6Link: g6Public(l), Job: g6JobView(l.ID)}
		if l.iran() && l.State == "waiting" && l.Token != "" {
			v.Bundle = makeG6Bundle(l)
		}
		if tid, ok := l.tunnelID(); ok {
			if t, err := resolveSwapTunnel(tid); err == nil {
				v.TunnelName = t.Name
			}
		}
		if live {
			h := g6LiveHealth(l)
			v.Health = &h
			if only > 0 && l.Token != "" {
				raw, err := g6ViaLink(l)("POST", "/api/peer/g6fwd/status", g6IDRequest{ID: l.PeerID}, 10*time.Second)
				var ps struct {
					Health g6Health `json:"health"`
				}
				if err == nil && json.Unmarshal(raw, &ps) == nil {
					v.PeerHealth = &ps.Health
				} else if err != nil {
					v.PeerError = err.Error()
				}
			}
		}
		views = append(views, v)
	}
	writeJSON(w, map[string]any{
		"links":   views,
		"manual":  detectG6Manual(),
		"local6":  g6PickLocal6Cached(),
		"local4":  savedPublicIP(),
		"targets": g6Targets(),
		"mtu":     map[string]int{"default": g6DefaultMTU, "min": g6MinMTU, "max": g6MaxMTU},
	})
}

type g6PostRequest struct {
	Action  string `json:"action"`
	ID      int    `json:"id"`
	Name    string `json:"name"`
	Target  *int   `json:"target"` // a tunnel whose foreign server gets the link; nil: a bundle
	Local6  string `json:"local6"`
	Remote6 string `json:"remote6"`
	Local4  string `json:"local4"`
	Ports   string `json:"ports"`
	MTU     int    `json:"mtu"`
	Bundle  string `json:"bundle"`
	// FRP: edit only, to turn FRP on for an older plain link. A new link
	// always has it (IPv6 GRE + FRP).
	FRP *bool `json:"frp"`
}

func handleG6Post(w http.ResponseWriter, r *http.Request) {
	var req g6PostRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 128<<10)).Decode(&req); err != nil {
		writeAPIError(w, r, "E-G6-01", "invalid request json")
		return
	}
	// Making, importing, starting, editing and testing a link is Pro; stop
	// and remove never are, so a link can always be taken away.
	switch req.Action {
	case "create", "import", "start", "edit", "test":
		if proRequired(w, r, proG6Fwd, "IPv6 GRE Forward") {
			return
		}
	}
	switch req.Action {
	case "create":
		g6Create(w, r, req)
	case "import":
		l, warn, err := g6ImportBundle(req.Bundle)
		if err != nil {
			writeAPIError(w, r, "E-G6-02", err.Error())
			return
		}
		LogSecurityAudit("g6fwd_import", "admin", ClientIP(r), fmt.Sprintf("link=%d", l.ID))
		writeJSON(w, map[string]any{"status": "ok", "link": g6Public(l), "warnings": warn})
	case "start", "stop", "remove", "test", "edit":
		l, ok := g6Get(req.ID)
		if !ok {
			writeAPIError(w, r, "E-G6-03", fmt.Sprintf("no IPv6 GRE Forward link %d", req.ID))
			return
		}
		if !l.iran() && req.Action != "stop" && req.Action != "remove" {
			writeAPIError(w, r, "E-G6-01", "this is the foreign side of the link: start, edit and test it from the Iran server")
			return
		}
		if req.Action == "edit" {
			if err := g6Edit(&l, req); err != nil {
				writeAPIError(w, r, "E-G6-01", err.Error())
				return
			}
			if !l.Enabled {
				writeJSON(w, map[string]any{"status": "ok", "link": g6Public(l)})
				return
			}
			req.Action = "start"
		}
		kind := map[string]string{"start": "activate", "stop": "stop", "remove": "remove", "test": "test"}[req.Action]
		if !l.iran() {
			// the foreign side only takes itself down (and tells nobody: the
			// Iran side sees the link fail)
			g6TakeDown(l, req.Action == "remove", "taken down on the foreign server by its admin")
			writeJSON(w, map[string]any{"status": "ok"})
			return
		}
		if kind == "activate" && l.Remote6 == "" {
			writeAPIError(w, r, "E-G6-01", "import the bundle on the foreign server first: this link learns that server's IPv6 from it")
			return
		}
		LogSecurityAudit("g6fwd_"+req.Action, "admin", ClientIP(r), fmt.Sprintf("link=%d", l.ID))
		j, err := startG6Job(l, kind, nil)
		if err != nil {
			writeAPIError(w, r, "E-G6-01", err.Error())
			return
		}
		writeJSON(w, map[string]any{"status": "started", "job": j})
	default:
		writeAPIError(w, r, "E-ACTION-01", "")
	}
}

// g6Edit changes name, ports and MTU of link l (and saves it).
func g6Edit(l *g6Link, req g6PostRequest) error {
	if _, swapped := l.tunnelID(); swapped && strings.TrimSpace(req.Ports) != "" {
		return errors.New("this link carries a tunnel's ports: change the tunnel's ports instead")
	}
	if req.Name != "" {
		if err := validLinkName(req.Name); err != nil {
			return err
		}
		l.Name = req.Name
	}
	if strings.TrimSpace(req.Ports) != "" {
		ps, err := parseG6Ports(req.Ports)
		if err != nil {
			return err
		}
		l.Ports = ps
		if err := g6CheckPorts(*l, detectG6Manual()); err != nil {
			return err
		}
	}
	if req.MTU != 0 {
		l.MTU = req.MTU
	}
	if v := strings.TrimSpace(req.Remote6); v != "" && v != l.Remote6 {
		// a bundle link learns it when the foreign server says hello; when
		// that call never arrives, the admin enters it here
		if l.Enabled {
			return errors.New("stop the link before changing the foreign server's IPv6")
		}
		c, err := g6CanonIP6(v, "the foreign server's IPv6")
		if err != nil {
			return err
		}
		l.Remote6 = c
	}
	if req.FRP != nil && *req.FRP != l.FRP {
		if l.Enabled {
			return errors.New("stop the link before turning encryption on or off")
		}
		if _, swapped := l.tunnelID(); swapped && *req.FRP {
			return errors.New("a link that carries a tunnel's ports stays without FRP")
		}
		if err := g6UseFRP(l, *req.FRP); err != nil {
			return err
		}
	} else if l.FRP && strings.TrimSpace(req.Ports) != "" {
		_ = g6UseFRP(l, true) // a new user port may be FRP's own port
	}
	// a bundle link may still wait for the foreign server's IPv6
	if err := l.check(l.Remote6 == ""); err != nil {
		return err
	}
	return g6Put(*l)
}

func g6Create(w http.ResponseWriter, r *http.Request, req g6PostRequest) {
	if len(loadG6().Links) >= g6MaxLinks {
		writeAPIError(w, r, "E-G6-01", fmt.Sprintf("%d links at most", g6MaxLinks))
		return
	}
	if err := validLinkName(req.Name); err != nil {
		writeAPIError(w, r, "E-G6-01", err.Error())
		return
	}
	ports, err := parseG6Ports(req.Ports)
	if err == nil && len(ports) == 0 {
		err = errors.New("pick at least one port to forward")
	}
	if err != nil {
		writeAPIError(w, r, "E-G6-01", err.Error())
		return
	}
	for _, v := range []*string{&req.Local6, &req.Remote6} {
		if strings.TrimSpace(*v) != "" {
			c, err := g6CanonIP6(*v, "IPv6")
			if err != nil {
				writeAPIError(w, r, "E-G6-01", err.Error())
				return
			}
			*v = c
		}
	}
	if req.Target == nil {
		// no channel yet: a bundle for the foreign server
		l, err := g6NewIran(req.Name, req.Local6, req.Remote6, req.Local4, "", ports, req.MTU, 0, nil)
		if err == nil {
			err = g6UseFRP(&l, true)
		}
		if err == nil {
			err = g6CheckPorts(l, detectG6Manual())
		}
		if err != nil {
			writeAPIError(w, r, "E-G6-01", err.Error())
			return
		}
		l.State = "waiting"
		if err := g6Put(l); err != nil {
			writeAPIError(w, r, "E-G6-02", err.Error())
			return
		}
		LogSecurityAudit("g6fwd_create", "admin", ClientIP(r), fmt.Sprintf("link=%d bundle", l.ID))
		writeJSON(w, map[string]any{"status": "waiting", "link": g6Public(l), "bundle": makeG6Bundle(l)})
		return
	}
	t, err := resolveSwapTunnel(*req.Target)
	if err != nil {
		writeAPIError(w, r, "E-G6-01", err.Error())
		return
	}
	via := g6ViaTunnelFn(t)
	raw, err := via("POST", "/api/peer/g6fwd/info", struct{}{}, 20*time.Second)
	var info g6PeerInfo
	if err == nil {
		err = json.Unmarshal(raw, &info)
	}
	if err != nil {
		writeAPIError(w, r, "E-G6-04", "the foreign panel of "+t.Name+" could not be asked (it must run this version or newer): "+err.Error())
		return
	}
	l, err := g6NewIran(req.Name, req.Local6, req.Remote6, req.Local4, t.RemotePub, ports, req.MTU, 0, &info)
	if err == nil {
		err = g6UseFRP(&l, true)
	}
	if err == nil {
		err = g6CheckPorts(l, detectG6Manual())
	}
	if err != nil {
		writeAPIError(w, r, "E-G6-01", err.Error())
		return
	}
	if err := g6Put(l); err != nil {
		writeAPIError(w, r, "E-G6-02", err.Error())
		return
	}
	LogSecurityAudit("g6fwd_create", "admin", ClientIP(r), fmt.Sprintf("link=%d tunnel=%d", l.ID, t.ID))
	j, err := startG6Job(l, "activate", via)
	if err != nil {
		writeAPIError(w, r, "E-G6-01", err.Error())
		return
	}
	writeJSON(w, map[string]any{"status": "started", "link": g6Public(l), "job": j})
}

// g6DropForRemovedTunnel takes away the link that carried a tunnel that was
// just removed (base: it was the first tunnel), on both servers; and every
// carrying link when no tunnel is left at all.
func g6DropForRemovedTunnel(peerID int, base bool) {
	none := len(loadPeers()) == 0 && !tunnelExists()
	for _, l := range loadG6().Links {
		tid, ok := l.tunnelID()
		if !ok {
			continue
		}
		if none || tid == peerID || (base && tid == mainTunnelID) {
			_ = g6StopBoth(l, true, "its tunnel was removed", &g6Job{ID: l.ID})
		}
	}
}
