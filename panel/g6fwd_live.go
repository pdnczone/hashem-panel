package main

// IPv6 GRE Forward links in the shared snapshot, so the Dashboard, the
// Tunnel tab's badges, the traffic history and the Telegram bot show them
// like every other tunnel: state, latency, speed and volume. Built from the
// host view the collector already has (no command per link); their own key
// space ("g6-N" in the UI, "g6N" in the ledger) never meets a peer's ID.

import (
	"strconv"
	"time"
)

// g6DebBase keeps the links' health debounce apart from peer IDs.
const g6DebBase = 1_000_000

type g6Live struct {
	ID          int      `json:"id"`
	Name        string   `json:"name"`
	Role        string   `json:"role"`
	Remote6     string   `json:"remote6"`
	Remote4     string   `json:"remote4,omitempty"`
	Ports       []g6Port `json:"ports,omitempty"`
	FRP         bool     `json:"frp,omitempty"`
	Dev         string   `json:"dev"`
	UnitUp      bool     `json:"unit_up"`
	GreUp       bool     `json:"gre_up"`
	FRPUp       bool     `json:"frp_up"` // the FRP service of an encrypted link (the unit for a plain one)
	PingOK      bool     `json:"ping_ok"`
	Rx          *uint64  `json:"rx"`
	Tx          *uint64  `json:"tx"`
	HealthState string   `json:"health_state"`
	Reasons     []string `json:"reasons"`
	LatencyMs   float64  `json:"latency_ms"`
	LatencyKind string   `json:"latency_kind"`
	icmpTarget  string
}

// g6LiveName is the name the card shows too.
func g6LiveName(l g6Link) string {
	if l.Name != "" {
		return l.Name
	}
	return "IPv6 GRE #" + strconv.Itoa(l.ID)
}

// g6ShownLinks are the links shown as tunnels: started ones of their own
// (a link carrying a swapped tunnel is that tunnel's carrier, not one more).
func g6ShownLinks(ls []g6Link) []g6Link {
	var out []g6Link
	for _, l := range ls {
		if l.Enabled && l.Tunnel == 0 {
			out = append(out, l)
		}
	}
	return out
}

// g6Units are the services the collector asks systemctl about.
func g6Units(ls []g6Link) []string {
	var out []string
	for _, l := range g6ShownLinks(ls) {
		out = append(out, l.unit())
		if l.FRP {
			out = append(out, l.frpUnit())
		}
	}
	return out
}

// liveG6From derives the links' state from a collected host view.
func liveG6From(v *hostView, ls []g6Link) []g6Live {
	var out []g6Live
	for _, l := range g6ShownLinks(ls) {
		dev := l.dev()
		x := g6Live{ID: l.ID, Name: g6LiveName(l), Role: l.Role, Remote6: l.Remote6, Remote4: l.Remote4, FRP: l.FRP, Dev: dev,
			UnitUp: v.active[l.unit()], GreUp: v.inner[dev] != "", icmpTarget: l.remoteIn()}
		if l.iran() {
			x.Ports = l.Ports
		}
		x.FRPUp = x.UnitUp
		if l.FRP {
			x.FRPUp = x.UnitUp && v.active[l.frpUnit()]
		}
		x.Rx, x.Tx = v.traffic(dev)
		ic := v.icmpFor(x.icmpTarget)
		x.PingOK = ic.Known && ic.OK
		sig := LinkSignals{ServiceActive: x.FRPUp, GreIfUp: x.GreUp, TCPRTTms: -1, ICMPOK: x.PingOK, ICMPFresh: ic.Known,
			Rx: x.Rx, Tx: x.Tx, TrafficFlowing: v.flowing[dev]}
		if ic.OK {
			sig.ICMPms = ic.Ms
		}
		h := ComputeHealth(sig)
		x.HealthState, x.Reasons, x.LatencyMs, x.LatencyKind = h.State, g6Reasons(x, l.FRP, ic), h.LatencyMs, h.LatencyKind
		out = append(out, x)
	}
	return out
}

// g6Reasons says why in the link's own terms (it has no control session).
func g6Reasons(x g6Live, frp bool, ic icmpResult) []string {
	var r []string
	switch {
	case !x.UnitUp:
		r = append(r, "the link's service is not running")
	case frp && !x.FRPUp:
		r = append(r, "FRP (TLS inside the link) is not running")
	}
	if !x.GreUp {
		r = append(r, "the link's device "+x.Dev+" is down")
	}
	switch {
	case !ic.Known:
		r = append(r, "not pinged through the link yet")
	case !ic.OK:
		r = append(r, "the other end of the link ("+x.icmpTarget+") does not answer ping")
	default:
		r = append(r, "the other end of the link answers ping")
	}
	return r
}

func g6UsageKey(id int) string { return "g6" + strconv.Itoa(id) }

func g6OrEmpty(g []g6Live) []g6Live {
	if g == nil {
		return []g6Live{}
	}
	return g
}

// g6Rollup folds the links into the dashboard's overall state: each counts as
// one more tunnel next to the verdict the others gave (other: whether any
// other tunnel exists at all).
func g6Rollup(s *HubSnapshot, health string, anyUp bool, latMs float64, latKind string, reasons []string, other bool) (string, bool, float64, string, []string) {
	if s == nil || len(s.G6) == 0 {
		return health, anyUp, latMs, latKind, reasons
	}
	healthy, up, total := 0, 0, len(s.G6)
	for _, g := range s.G6 {
		anyUp = anyUp || g.GreUp || g.FRPUp
		switch g.HealthState {
		case stateHealthy:
			healthy++
			up++
		case stateDegraded:
			up++
		}
		if g.HealthState != stateHealthy {
			for _, rs := range g.Reasons {
				reasons = append(reasons, g.Name+": "+rs)
			}
		}
		if latKind == "" && g.LatencyKind != "" {
			latMs, latKind = g.LatencyMs, g.LatencyKind
		}
	}
	if other {
		total++
		switch health {
		case "HEALTHY":
			healthy++
			up++
		case "DEGRADED":
			up++
		}
	}
	switch {
	case healthy == total:
		health = "HEALTHY"
	case up > 0:
		health = "DEGRADED"
	default:
		health = "DOWN"
	}
	return health, anyUp, latMs, latKind, reasons
}

// g6ClusterLink is a link as the Cluster page draws it: with its traffic per
// second, like the map's other tunnels (it is never a pool member: its ports
// are its own).
type g6ClusterLink struct {
	g6Live
	Bps float64 `json:"bps"`
}

func g6ClusterLinks(s *HubSnapshot) []g6ClusterLink {
	out := []g6ClusterLink{}
	if s == nil {
		return out
	}
	now := time.Now()
	for _, g := range s.G6 {
		out = append(out, g6ClusterLink{g6Live: g, Bps: linkBps(g6UsageKey(g.ID)+"|"+g.Remote6, g.Rx, g.Tx, now)})
	}
	return out
}
