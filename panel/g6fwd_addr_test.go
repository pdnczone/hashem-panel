package main

import (
	"reflect"
	"sync"
	"testing"
	"time"
)

// The output of a real Iran server whose provider routes only the static
// address (documentation prefix here): the kernel's source was the SLAAC one.
const g6TwoAddrs = `2: eth0    inet6 2001:db8:4:f:216:3eff:feb0:82a5/64 scope global dynamic mngtmpaddr noprefixroute \       valid_lft 2591577sec preferred_lft 604377sec
2: eth0    inet6 2001:db8:4:f::8cc7:9dfa/64 scope global \       valid_lft forever preferred_lft forever
2: eth0    inet6 2001:db8:4:f:aaaa::1/64 scope global temporary dynamic \       valid_lft 1sec preferred_lft 1sec
2: eth0    inet6 2001:db8:4:f:bbbb::1/64 scope global deprecated \       valid_lft 1sec preferred_lft 0sec
3: wg0    inet6 fd00::1/64 scope global \       valid_lft forever preferred_lft forever`

func withG6Addrs(t *testing.T, addrs []string, works map[string]bool) *[]string {
	t.Helper()
	oldAddrs, oldProbe, oldHas := g6LocalAddrs, g6Probe6, g6HasAddr6
	probes := &[]string{}
	g6LocalAddrs = func() []string { return addrs }
	g6Probe6 = func(src, dst string) bool { *probes = append(*probes, src+">"+dst); return works[src] }
	g6HasAddr6 = func(ip string) bool { return containsString(addrs, ip) }
	t.Cleanup(func() { g6LocalAddrs, g6Probe6, g6HasAddr6 = oldAddrs, oldProbe, oldHas })
	return probes
}

func TestParseG6Addrs(t *testing.T) {
	got := parseG6Addrs(g6TwoAddrs)
	want := []string{"2001:db8:4:f::8cc7:9dfa", "2001:db8:4:f:216:3eff:feb0:82a5"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("addrs = %v, want %v (static first; no temporary, deprecated or private ones)", got, want)
	}
}

func TestG6PickLocal6TakesTheAddressThatAnswers(t *testing.T) {
	slaac, static := "2001:db8:4:f:216:3eff:feb0:82a5", "2001:db8:4:f::8cc7:9dfa"
	// listed SLAAC first, as the kernel prefers it: only the static one works
	withG6Addrs(t, []string{slaac, static}, map[string]bool{static: true})
	if got := g6PickLocal6("2001:db8:9::1"); got != static {
		t.Fatalf("picked %s, want the address that answers (%s)", got, static)
	}
	if got := g6BetterLocal6(slaac, "2001:db8:9::1"); got != static {
		t.Fatalf("a link on the dead address was not healed: %s", got)
	}
	if got := g6BetterLocal6(static, ""); got != static {
		t.Fatalf("a working address was replaced: %s", got)
	}
}

func TestG6PickLocal6NoProbeWithOneAddress(t *testing.T) {
	probes := withG6Addrs(t, []string{"2001:db8:4:f::1"}, nil)
	if got := g6PickLocal6("2001:db8:9::1"); got != "2001:db8:4:f::1" {
		t.Fatalf("picked %s", got)
	}
	if got := g6BetterLocal6("2001:db8:4:f::1", "2001:db8:9::1"); got != "2001:db8:4:f::1" {
		t.Fatalf("better = %s", got)
	}
	if len(*probes) != 0 {
		t.Fatalf("one address needs no probe, got %v", *probes)
	}
}

func TestG6BetterLocal6KeepsWhenNothingAnswers(t *testing.T) {
	withG6Addrs(t, []string{"2001:db8:4:f::1", "2001:db8:4:f::2"}, nil)
	if got := g6BetterLocal6("2001:db8:4:f::2", "2001:db8:9::1"); got != "2001:db8:4:f::2" {
		t.Fatalf("with no answer anywhere the link's address must stay, got %s", got)
	}
}

// A link made on v3.2.11 on the dead address comes up on the working one when
// started again, and the IPv6 data test goes out from it.
func TestG6ActivateHealsDeadLocal6(t *testing.T) {
	g6Sandbox(t)
	f := &g6Fake{pingOK: true, tunnelOK: true}
	g6StubNet(t, f)
	dead := "2001:db8:1::99"
	withG6Addrs(t, []string{dead, tIR6}, map[string]bool{tIR6: true})
	var srcMu sync.Mutex // the data tests run in parallel
	var srcs []string
	g6DataTest = func(src, proto, host string, port, size int, timeout time.Duration) (float64, error) {
		if host == tF6 {
			srcMu.Lock()
			srcs = append(srcs, src)
			srcMu.Unlock()
		}
		return 20, nil
	}
	l := newG6IranLink(t)
	l.Local6 = dead
	if err := g6Put(l); err != nil {
		t.Fatal(err)
	}
	got, err := g6Activate(l, f.via, &g6Job{})
	if err != nil {
		t.Fatalf("activate: %v", err)
	}
	if got.Local6 != tIR6 {
		t.Fatalf("local6 = %s, want the address that answers", got.Local6)
	}
	if saved, _ := g6Get(l.ID); saved.Local6 != tIR6 {
		t.Fatalf("saved local6 = %s", saved.Local6)
	}
	srcMu.Lock()
	for _, s := range srcs {
		if s != tIR6 {
			t.Errorf("an IPv6 data test went out from %s", s)
		}
	}
	if len(srcs) == 0 {
		t.Error("no IPv6 data test ran")
	}
	srcMu.Unlock()
	// a way to the other panel made before the heal calls from the new address
	var from string
	g6CallFn = func(x g6Link, method, path string, payload any, timeout time.Duration) ([]byte, error) {
		from = x.Local6
		return []byte("{}"), nil
	}
	_, _ = g6ViaLink(l)("POST", "/api/peer/g6fwd/info", nil, time.Second)
	if from != tIR6 {
		t.Fatalf("the panel call went out from %s", from)
	}
}
