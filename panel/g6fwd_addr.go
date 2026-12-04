package main

import (
	"context"
	"net"
	"strings"
	"sync"
	"time"
)

// A server can carry two global IPv6 addresses of which its provider routes
// only one: on a real Iran server the static address from netplan worked and
// a SLAAC address next to it (dynamic, mngtmpaddr) reached nothing, yet the
// kernel chose the SLAAC one as the source towards every IPv6 host. A link
// built on the route's source address then never carries a packet, so the
// address of a link is chosen by trying each one.

// g6ProbeTargets are reached to tell a working IPv6 source from a dead one
// when the other server's address is not known (or does not answer ping).
var g6ProbeTargets = []string{"2001:4860:4860::8888", "2606:4700:4700::1111"}

// parseG6Addrs reads `ip -6 -o addr show scope global`: the public addresses
// that may be a link's source (no temporary, deprecated or tentative ones),
// static ones (no "dynamic") first.
func parseG6Addrs(out string) []string {
	var static, dynamic []string
	seen := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		i := indexOf(f, "inet6")
		if i < 0 || i+1 >= len(f) {
			continue
		}
		ip, _, _ := strings.Cut(f[i+1], "/")
		if !validPublicIP(ip, 6) || seen[ip] {
			continue
		}
		flags := " " + strings.Join(f[i+2:], " ") + " "
		if strings.Contains(flags, " temporary ") || strings.Contains(flags, " deprecated ") ||
			strings.Contains(flags, " tentative ") || strings.Contains(flags, " dadfailed ") {
			continue
		}
		seen[ip] = true
		if strings.Contains(flags, " dynamic ") {
			dynamic = append(dynamic, ip)
		} else {
			static = append(static, ip)
		}
	}
	return append(static, dynamic...)
}

func indexOf(f []string, s string) int {
	for i, x := range f {
		if x == s {
			return i
		}
	}
	return -1
}

// g6LocalAddrs lists this server's usable public IPv6 addresses; a var for tests.
var g6LocalAddrs = func() []string {
	out, err := g6Cmd("ip", "-6", "-o", "addr", "show", "scope", "global")
	if err != nil {
		return nil
	}
	return parseG6Addrs(out)
}

// g6Probe6 reports whether src gets an answer from dst over IPv6; a var for tests.
var g6Probe6 = func(src, dst string) bool {
	_, err := runCmdTimeout(5*time.Second, "ping", "-6", "-n", "-c", "2", "-i", "0.3", "-W", "2", "-I", src, dst)
	return err == nil
}

func g6Targets6(remote6 string) []string {
	var t []string
	if validPublicIP(remote6, 6) {
		t = append(t, remote6)
	}
	return append(t, g6ProbeTargets...)
}

func g6Reaches(src string, targets []string) bool {
	for _, t := range targets {
		if g6Probe6(src, t) {
			return true
		}
	}
	return false
}

// g6PickLocal6 is the IPv6 address this server should use for a link to
// remote6 ("" when not known yet): the first address that gets an answer,
// static addresses before SLAAC ones. With one address, or none answering,
// no time is spent: the static-first choice (or the route's source) is kept.
func g6PickLocal6(remote6 string) string {
	addrs := g6LocalAddrs()
	switch len(addrs) {
	case 0:
		return detectPublicIP6()
	case 1:
		return addrs[0]
	}
	targets := g6Targets6(remote6)
	for _, a := range addrs {
		if g6Reaches(a, targets) {
			return a
		}
	}
	if src := routeSourceIP6(); containsString(addrs, src) {
		return src
	}
	return addrs[0]
}

// g6BetterLocal6 heals a link made on a dead address: when local6 gets no
// answer and another address of this server does, that one is returned;
// local6 otherwise.
func g6BetterLocal6(local6, remote6 string) string {
	addrs := g6LocalAddrs()
	if len(addrs) < 2 {
		return local6
	}
	targets := g6Targets6(remote6)
	if containsString(addrs, local6) && g6Reaches(local6, targets) {
		return local6
	}
	for _, a := range addrs {
		if a != local6 && g6Reaches(a, targets) {
			return a
		}
	}
	return local6
}

var (
	g6PickMu   sync.Mutex
	g6PickVal  string
	g6PickTime time.Time
)

// g6PickLocal6Cached is g6PickLocal6("") for views and the peer handshake.
func g6PickLocal6Cached() string {
	g6PickMu.Lock()
	defer g6PickMu.Unlock()
	if !g6PickTime.IsZero() && time.Since(g6PickTime) < 10*time.Minute && g6PickVal != "" {
		return g6PickVal
	}
	g6PickVal, g6PickTime = g6PickLocal6(""), time.Now()
	return g6PickVal
}

func containsString(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// g6Dial dials addr, from src when addr is IPv6 and src is one of this
// server's IPv6 addresses (the kernel may otherwise pick a dead one).
func g6Dial(ctx context.Context, network, addr, src string, timeout time.Duration) (net.Conn, error) {
	d := &net.Dialer{Timeout: timeout}
	if host, _, err := net.SplitHostPort(addr); err == nil && isV6(host) && src != "" && isV6(src) && g6HasAddr6(src) {
		ip := net.ParseIP(src)
		if strings.HasPrefix(network, "udp") {
			d.LocalAddr = &net.UDPAddr{IP: ip}
		} else {
			d.LocalAddr = &net.TCPAddr{IP: ip}
		}
	}
	return d.DialContext(ctx, network, addr)
}
