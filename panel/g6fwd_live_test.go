package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLiveG6From(t *testing.T) {
	up := g6FRPLink()
	up.ID, up.Enabled, up.Name = 1, true, ""
	stopped := g6TestLink()
	stopped.ID, stopped.Enabled = 2, false
	swapped := g6TestLink()
	swapped.ID, swapped.Enabled, swapped.Tunnel = 3, true, 1
	ls := []g6Link{up, stopped, swapped}
	if u := g6Units(ls); strings.Join(u, " ") != "hashem-g6fwd-1 hashem-g6frps-1" {
		t.Fatalf("units = %v", u)
	}
	v := &hostView{
		inner:   map[string]string{"h6f1": "10.79.0.1/30"},
		active:  map[string]bool{"hashem-g6fwd-1": true, "hashem-g6frps-1": true},
		dev:     map[string]devCounters{"h6f1": {rx: 1000, tx: 2000}},
		flowing: map[string]bool{},
		icmp:    func(string) icmpResult { return icmpResult{OK: true, Ms: 82.5, Known: true} },
	}
	got := liveG6From(v, ls)
	if len(got) != 1 {
		t.Fatalf("only a started link of its own is a tunnel: %+v", got)
	}
	g := got[0]
	if g.Name != "IPv6 GRE #1" || !g.GreUp || !g.FRPUp || !g.PingOK || g.HealthState != stateHealthy || g.LatencyMs != 82.5 {
		t.Fatalf("live = %+v", g)
	}
	if g.Rx == nil || *g.Rx != 1000 || *g.Tx != 2000 || g.icmpTarget != "10.79.0.2" {
		t.Fatalf("counters/target = %+v", g)
	}
	// FRP down on an encrypted link: degraded, not healthy
	v.active["hashem-g6frps-1"] = false
	if g := liveG6From(v, ls)[0]; g.HealthState == stateHealthy || g.FRPUp {
		t.Fatalf("FRP down must show: %+v", g)
	}
	if !isTunnelInterface("h6f1") {
		t.Fatal("the link's device counts in this server's tunnel total")
	}
}

func TestG6Rollup(t *testing.T) {
	s := &HubSnapshot{G6: []g6Live{{Name: "a", HealthState: stateHealthy, GreUp: true, LatencyKind: "icmp", LatencyMs: 80}}}
	h, up, lat, kind, _ := g6Rollup(s, "DOWN", false, -1, "", nil, false)
	if h != "HEALTHY" || !up || lat != 80 || kind != "icmp" {
		t.Fatalf("only a link: %s %v %v %s", h, up, lat, kind)
	}
	if h, _, _, _, _ := g6Rollup(s, "DOWN", false, -1, "", nil, true); h != "DEGRADED" {
		t.Fatalf("a down tunnel next to a healthy link: %s", h)
	}
	s.G6[0].HealthState, s.G6[0].Reasons = stateDown, []string{"x"}
	h, _, _, _, rs := g6Rollup(s, "HEALTHY", true, 10, "tcp", nil, true)
	if h != "DEGRADED" || len(rs) != 1 || !strings.HasPrefix(rs[0], "a: ") {
		t.Fatalf("a down link next to a healthy tunnel: %s %v", h, rs)
	}
	if h, _, _, _, _ := g6Rollup(&HubSnapshot{}, "HEALTHY", true, 1, "tcp", nil, true); h != "HEALTHY" {
		t.Fatal("no link: unchanged")
	}
}

func TestTgListsG6(t *testing.T) {
	c := tgBotConfig{}
	rx, tx := uint64(5), uint64(7)
	snapPtr.Store(&HubSnapshot{G6: []g6Live{{ID: 4, Name: "fra", Role: "iran", Remote6: "2001:db8::2", FRP: true, Dev: "h6f4",
		HealthState: stateHealthy, Rx: &rx, Tx: &tx, Ports: []g6Port{{Port: 443, Proto: "tcp"}}}}})
	t.Cleanup(func() { snapPtr.Store(nil) })
	_, list := tgAllTunnels(c)
	var found *tgTun
	for i := range list {
		if list[i].Data == "g6:4" {
			found = &list[i]
		}
	}
	if found == nil || !strings.Contains(found.Name, "fra") || found.Rx == nil || !strings.Contains(strings.Join(found.Detail, " "), "FRP") {
		t.Fatalf("telegram: %+v", list)
	}
}

// The Cluster page gets the links with their traffic per second, and an empty
// list (never null) without a snapshot.
func TestG6ClusterLinks(t *testing.T) {
	if got := g6ClusterLinks(nil); got == nil || len(got) != 0 {
		t.Fatalf("no snapshot: %#v", got)
	}
	rx, tx := uint64(100), uint64(200)
	s := &HubSnapshot{G6: []g6Live{{ID: 2, Name: "fra", Role: "iran", Remote6: "2001:db8::2", FRP: true, Rx: &rx, Tx: &tx, HealthState: stateHealthy}}}
	got := g6ClusterLinks(s)
	if len(got) != 1 || got[0].ID != 2 || got[0].Name != "fra" || !got[0].FRP {
		t.Fatalf("links: %#v", got)
	}
	b, _ := json.Marshal(got[0])
	if !strings.Contains(string(b), `"bps":`) || !strings.Contains(string(b), `"remote6":"2001:db8::2"`) {
		t.Fatalf("json: %s", b)
	}
}

// Every new link is IPv6 GRE + FRP: create makes it encrypted even when the
// request asks for a plain one.
func TestG6CreateAlwaysFRP(t *testing.T) {
	withPro(t)
	g6Sandbox(t)
	rr := httptest.NewRecorder()
	handleG6Post(rr, httptest.NewRequest("POST", "/api/g6fwd", strings.NewReader(`{"action":"create","ports":"443","local6":"2001:db8:1::10","frp":false}`)))
	if rr.Code != 200 {
		t.Fatalf("create: %d %s", rr.Code, rr.Body.String())
	}
	ls := loadG6().Links
	if len(ls) != 1 || !ls[0].FRP || ls[0].FRPPort == 0 {
		t.Fatalf("not encrypted: %+v", ls)
	}
}
