package main

// IPv6 GRE Forward: the scripts, nftables rules and unit of one link, and
// bringing it up or down on this server.

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// shq quotes s for a POSIX shell. Every value in a script was validated, this
// only keeps a path with a space intact.
func shq(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// g6NftRules is the nftables file of the Iran side. The first two lines make
// loading it idempotent (create the table if missing, then drop it).
func g6NftRules(l g6Link) string {
	var tcp, udp, nat []string
	type mapped struct {
		proto    string
		from, to int
	}
	var maps []mapped
	for _, p := range l.Ports {
		ps := strconv.Itoa(p.Port)
		for _, pr := range []string{"tcp", "udp"} {
			if (pr == "tcp" && !p.tcp()) || (pr == "udp" && !p.udp()) {
				continue
			}
			switch {
			case p.To > 0:
				maps = append(maps, mapped{pr, p.Port, p.To})
			case pr == "tcp":
				tcp = append(tcp, ps)
			default:
				udp = append(udp, ps)
			}
		}
		if p.NATBack && p.udp() {
			nat = append(nat, strconv.Itoa(p.dst()))
		}
	}
	dev := l.dev()
	// Users reach the Iran server's public IPv4; a server behind 1:1 NAT sees
	// its private address instead, so with no Local4 every local address
	// counts (but never traffic that comes out of this tunnel).
	match := fmt.Sprintf(`iifname != "%s" fib daddr type local`, dev)
	if l.Local4 != "" {
		match = "ip daddr " + l.Local4
	}
	var b strings.Builder
	t := l.nftTable()
	fmt.Fprintf(&b, "table ip %s\ndelete table ip %s\ntable ip %s {\n", t, t, t)
	b.WriteString("  chain pre {\n    type nat hook prerouting priority dstnat - 6; policy accept;\n")
	if l.FRP {
		// frps on this server holds the ports: nothing is forwarded in the kernel
		tcp, udp, maps, nat = nil, nil, nil, nil
	}
	if len(tcp) > 0 {
		fmt.Fprintf(&b, "    %s tcp dport { %s } counter dnat to %s\n", match, strings.Join(tcp, ", "), l.ForeignIn)
	}
	if len(udp) > 0 {
		fmt.Fprintf(&b, "    %s udp dport { %s } counter dnat to %s\n", match, strings.Join(udp, ", "), l.ForeignIn)
	}
	for _, m := range maps {
		fmt.Fprintf(&b, "    %s %s dport %d counter dnat to %s:%d\n", match, m.proto, m.from, l.ForeignIn, m.to)
	}
	b.WriteString("  }\n")
	b.WriteString("  chain post {\n    type nat hook postrouting priority srcnat - 6; policy accept;\n")
	if len(nat) > 0 {
		fmt.Fprintf(&b, "    oifname \"%s\" ip daddr %s udp dport { %s } counter masquerade\n", dev, l.ForeignIn, strings.Join(nat, ", "))
	}
	b.WriteString("  }\n")
	// "mss" is a keyword to nft 1.0.2 (Ubuntu 22.04): a chain by that name
	// makes the whole file fail to load
	fmt.Fprintf(&b, "  chain clamp {\n    type filter hook forward priority mangle; policy accept;\n")
	fmt.Fprintf(&b, "    oifname \"%s\" tcp flags syn tcp option maxseg size set %d\n", dev, l.mss())
	fmt.Fprintf(&b, "    iifname \"%s\" tcp flags syn tcp option maxseg size set %d\n", dev, l.mss())
	b.WriteString("  }\n}\n")
	return b.String()
}

// g6FirewallCmds are the rules this link needs in iptables: traffic on its
// device may be routed and delivered (a FORWARD or INPUT policy of DROP, or
// ufw, would drop it), and GRE (protocol 47) from the other server's IPv6
// may come in. Each rule carries the link's comment, so only these are ever
// removed. add=false gives the delete commands.
func g6FirewallCmds(l g6Link, add bool) []string {
	tag := l.tag()
	dev := l.dev()
	rules := [][2]string{
		{"iptables", "INPUT -i " + dev},
	}
	if l.iran() {
		rules = append(rules, [2]string{"iptables", "FORWARD -i " + dev}, [2]string{"iptables", "FORWARD -o " + dev})
	}
	if l.iran() && l.FRP {
		// users reach frps on this server itself, not through FORWARD
		for _, p := range l.Ports {
			for _, pr := range []string{"tcp", "udp"} {
				if (pr == "tcp" && p.tcp()) || (pr == "udp" && p.udp()) {
					rules = append(rules, [2]string{"iptables", fmt.Sprintf("INPUT -p %s --dport %d", pr, p.Port)})
				}
			}
		}
	}
	rules = append(rules, [2]string{"ip6tables", "INPUT -p 47 -s " + l.Remote6})
	var out []string
	for _, r := range rules {
		chain, match, _ := strings.Cut(r[1], " ")
		spec := fmt.Sprintf("%s -m comment --comment %s -j ACCEPT", match, tag)
		if add {
			out = append(out, fmt.Sprintf("if command -v %[1]s >/dev/null 2>&1; then %[1]s -w 5 -C %[2]s %[3]s 2>/dev/null || %[1]s -w 5 -I %[2]s 1 %[3]s || true; fi", r[0], chain, spec))
		} else {
			out = append(out, fmt.Sprintf("if command -v %[1]s >/dev/null 2>&1; then while %[1]s -w 5 -D %[2]s %[3]s 2>/dev/null; do :; done; fi", r[0], chain, spec))
		}
	}
	return out
}

// g6DownScript takes everything of the link away. Every step may find
// nothing to remove, so none of them may stop the script.
func g6DownScript(l g6Link) string {
	var b strings.Builder
	fmt.Fprintf(&b, "#!/bin/sh\n# Hashem panel: IPv6 GRE Forward link %d, down. Written by the panel; edits are replaced.\n", l.ID)
	if l.iran() {
		fmt.Fprintf(&b, "nft delete table ip %s 2>/dev/null || true\n", l.nftTable())
	} else {
		fmt.Fprintf(&b, "while ip rule del from %s table %d 2>/dev/null; do :; done\n", l.ForeignIn, l.table())
		fmt.Fprintf(&b, "ip route flush table %d 2>/dev/null || true\n", l.table())
	}
	for _, c := range g6FirewallCmds(l, false) {
		b.WriteString(c + "\n")
	}
	fmt.Fprintf(&b, "ip link del %s 2>/dev/null || true\n", l.dev())
	b.WriteString("exit 0\n")
	return b.String()
}

// g6UpScript brings the link up from nothing (it runs the down script first,
// so running it twice is safe). It waits up to a minute for this server's
// IPv6 address after a reboot.
func g6UpScript(l g6Link) string {
	var b strings.Builder
	dev := l.dev()
	fmt.Fprintf(&b, "#!/bin/sh\n# Hashem panel: IPv6 GRE Forward link %d, up. Written by the panel; edits are replaced.\nset -eu\n", l.ID)
	fmt.Fprintf(&b, "sh %s >/dev/null 2>&1 || true\n", shq(filepath.Join(l.dir(), "down.sh")))
	fmt.Fprintf(&b, "i=0\nwhile ! ip -6 addr show | grep -q 'inet6 %s/'; do\n  i=$((i+1)); [ \"$i\" -ge 30 ] && { echo 'the IPv6 address %s is not on this server' >&2; exit 1; }\n  sleep 2\ndone\n", l.Local6, l.Local6)
	b.WriteString("modprobe ip6_gre 2>/dev/null || true\n")
	// TCP through the link uses BBR, set on the link's own routes only (the
	// server's default stays as it is). Cross-border IPv6 paths often lose a
	// few percent of packets in one direction whatever the rate: cubic reads
	// that as congestion and fell to about 1 Mbit/s on a real pair at 100 ms
	// (2% loss foreign to Iran), BBR carried 130 Mbit/s on the same path.
	// FRP's connection runs between the link's inner addresses, so it gets
	// BBR too; so do the replies of a plain link (from the inner address).
	b.WriteString("modprobe tcp_bbr 2>/dev/null || true\n")
	b.WriteString("cc=''; grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control 2>/dev/null && cc='congctl bbr' || true\n")
	fmt.Fprintf(&b, "ip -6 tunnel add %s mode ip6gre local %s remote %s key %d encaplimit none hoplimit 64\n", dev, l.Local6, l.Remote6, l.Key)
	fmt.Fprintf(&b, "ip addr add %s/30 dev %s\n", l.localIn(), dev)
	fmt.Fprintf(&b, "ip link set %s mtu %d txqueuelen 1000 up\n", dev, l.MTU)
	fmt.Fprintf(&b, "ip route replace %s dev %s proto kernel scope link src %s $cc\n", g6InnerNet(l.localIn()), dev, l.localIn())
	fmt.Fprintf(&b, "sysctl -qw net.ipv4.conf.%s.rp_filter=0\n", dev)
	if l.iran() {
		b.WriteString("sysctl -qw net.ipv4.ip_forward=1\n")
		fmt.Fprintf(&b, "nft -f %s\n", shq(filepath.Join(l.dir(), "rules.nft")))
	} else {
		// Users' packets arrive on the tunnel with their own source address:
		// strict reverse-path filtering (1) would drop them. Loose (2) keeps
		// the check for unroutable sources.
		b.WriteString("[ \"$(sysctl -n net.ipv4.conf.all.rp_filter 2>/dev/null || echo 0)\" = 1 ] && sysctl -qw net.ipv4.conf.all.rp_filter=2 || true\n")
		fmt.Fprintf(&b, "ip route replace default dev %s table %d $cc\n", dev, l.table())
		fmt.Fprintf(&b, "ip rule add from %s table %d priority %d\n", l.ForeignIn, l.table(), l.table())
	}
	for _, c := range g6FirewallCmds(l, true) {
		b.WriteString(c + "\n")
	}
	return b.String()
}

// g6InnerNet is the link's /30 (its two inner addresses), as the kernel
// names the route it makes for the address.
func g6InnerNet(in string) string {
	ip := net.ParseIP(in).To4()
	if ip == nil {
		return in + "/30"
	}
	return ip.Mask(net.CIDRMask(30, 32)).String() + "/30"
}

func g6UnitText(l g6Link) string {
	dir := l.dir()
	return fmt.Sprintf(`[Unit]
Description=Hashem IPv6 GRE Forward link %d
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh %s
ExecStop=/bin/sh %s

[Install]
WantedBy=multi-user.target
`, l.ID, filepath.Join(dir, "up.sh"), filepath.Join(dir, "down.sh"))
}

func g6UnitPath(l g6Link) string { return filepath.Join(g6UnitDir, l.unit()+".service") }

// g6WriteFiles writes the link's scripts, rules and unit.
func g6WriteFiles(l g6Link) error {
	if err := l.validate(); err != nil {
		return err
	}
	if err := os.MkdirAll(l.dir(), 0700); err != nil {
		return err
	}
	files := map[string]string{"up.sh": g6UpScript(l), "down.sh": g6DownScript(l)}
	if l.iran() {
		files["rules.nft"] = g6NftRules(l)
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(l.dir(), name), []byte(body), 0700); err != nil {
			return err
		}
	}
	if l.iran() {
		_ = os.Remove(filepath.Join(l.dir(), "rules.nft.old"))
	} else {
		_ = os.Remove(filepath.Join(l.dir(), "rules.nft"))
	}
	if err := os.MkdirAll(g6UnitDir, 0755); err != nil {
		return err
	}
	if l.FRP {
		// the file holds FRP's token: root only
		if err := os.WriteFile(l.frpConf(), []byte(g6FRPConfig(l)), 0600); err != nil {
			return err
		}
		if err := os.WriteFile(g6FRPUnitPath(l), []byte(g6FRPUnitText(l)), 0644); err != nil {
			return err
		}
	} else {
		_ = os.Remove(l.frpConf())
		_ = os.Remove(g6FRPUnitPath(l))
	}
	return os.WriteFile(g6UnitPath(l), []byte(g6UnitText(l)), 0644)
}

// g6Up writes the link and starts its unit. On failure the link is taken
// down again here, so a half-made link never stays.
func g6Up(l g6Link) error {
	if l.FRP && !g6FRPReady() {
		return fmt.Errorf("FRP is not installed on this server (%s): run hashem update, which installs it", filepath.Join(g6FRPBinDir, l.frpName()))
	}
	if l.FRP {
		if err := g6PrepFRPBin(l); err != nil {
			return err
		}
	}
	if !l.FRP {
		_, _ = g6Cmd("systemctl", "disable", "--now", l.frpUnit())
	}
	if err := g6WriteFiles(l); err != nil {
		return err
	}
	g6SaveRPFilter()
	_ = runSystemctl("daemon-reload")
	if _, err := g6Cmd("systemctl", "restart", l.unit()); err != nil {
		out, _ := g6Cmd("journalctl", "-u", l.unit(), "-n", "12", "--no-pager", "-o", "cat")
		_ = g6Down(l, false)
		return fmt.Errorf("the link did not come up on this server: %s", g6Last(out, err))
	}
	_, _ = g6Cmd("systemctl", "enable", l.unit())
	if l.FRP {
		if _, err := g6Cmd("systemctl", "restart", l.frpUnit()); err != nil {
			out, _ := g6Cmd("journalctl", "-u", l.frpUnit(), "-n", "12", "--no-pager", "-o", "cat")
			_ = g6Down(l, false)
			return fmt.Errorf("FRP did not start on this server: %s", g6Last(out, err))
		}
		_, _ = g6Cmd("systemctl", "enable", l.frpUnit())
	}
	return nil
}

func g6Last(out string, err error) string {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) > 4 {
		lines = lines[len(lines)-4:]
	}
	s := strings.TrimSpace(strings.Join(lines, "; "))
	if s == "" && err != nil {
		s = err.Error()
	}
	return s
}

// g6Down stops the link and runs its down script (also when the unit is
// gone). remove=true also deletes its files and unit.
func g6Down(l g6Link, remove bool) error {
	// FRP first (also for a link that had it before an edit turned it off)
	if _, err := os.Stat(g6FRPUnitPath(l)); err == nil || l.FRP {
		_, _ = g6Cmd("systemctl", "disable", "--now", l.frpUnit())
	}
	_, _ = g6Cmd("systemctl", "disable", "--now", l.unit())
	if _, err := os.Stat(filepath.Join(l.dir(), "down.sh")); err == nil {
		_, _ = g6Cmd("sh", filepath.Join(l.dir(), "down.sh"))
	} else if l.validate() == nil {
		// no files (a crash between writes): run the same steps directly
		_ = os.MkdirAll(l.dir(), 0700)
		if os.WriteFile(filepath.Join(l.dir(), "down.sh"), []byte(g6DownScript(l)), 0700) == nil {
			_, _ = g6Cmd("sh", filepath.Join(l.dir(), "down.sh"))
		}
	}
	if remove {
		_ = os.Remove(g6FRPUnitPath(l))
		_ = os.Remove(g6UnitPath(l))
		_ = os.RemoveAll(l.dir())
		_ = runSystemctl("daemon-reload")
		g6RestoreRPFilter()
	}
	return nil
}

// ---- rp_filter: put back what was there when the last link goes ----

func g6RPPrevPath() string { return filepath.Join(configDir, "g6fwd", "rp_filter.prev") }

// g6SaveRPFilter remembers net.ipv4.conf.all.rp_filter before the first link
// changes it.
func g6SaveRPFilter() {
	if _, err := os.Stat(g6RPPrevPath()); err == nil {
		return
	}
	out, err := g6Cmd("sysctl", "-n", "net.ipv4.conf.all.rp_filter")
	v := strings.TrimSpace(out)
	if err != nil || (v != "0" && v != "1" && v != "2") {
		return
	}
	_ = os.MkdirAll(filepath.Dir(g6RPPrevPath()), 0700)
	_ = os.WriteFile(g6RPPrevPath(), []byte(v), 0600)
}

// g6RestoreRPFilter puts the old value back when no foreign link is left and
// the value is still the one a link set.
func g6RestoreRPFilter() {
	for _, l := range loadG6().Links {
		if !l.iran() {
			return
		}
	}
	data, err := os.ReadFile(g6RPPrevPath())
	if err != nil {
		return
	}
	prev := strings.TrimSpace(string(data))
	if out, err := g6Cmd("sysctl", "-n", "net.ipv4.conf.all.rp_filter"); err == nil && strings.TrimSpace(out) == "2" && prev == "1" {
		_, _ = g6Cmd("sysctl", "-qw", "net.ipv4.conf.all.rp_filter=1")
	}
	_ = os.Remove(g6RPPrevPath())
}

// ---- live view ----

type g6Health struct {
	Unit      bool     `json:"unit"`      // the unit is active
	Dev       bool     `json:"dev"`       // the device exists and is up
	PingOK    bool     `json:"ping_ok"`   // the other inner address answers
	PingMs    float64  `json:"ping_ms"`   // round trip, -1 without an answer
	RxErrors  uint64   `json:"rx_errors"` // device counters
	TxErrors  uint64   `json:"tx_errors"`
	RxDropped uint64   `json:"rx_dropped"`
	TxDropped uint64   `json:"tx_dropped"`
	RxBytes   uint64   `json:"rx_bytes"`
	TxBytes   uint64   `json:"tx_bytes"`
	Counters  []g6Ctr  `json:"counters,omitempty"` // nft rule counters (Iran side)
	Local6Now string   `json:"local6_now,omitempty"`
	FRPUp     *bool    `json:"frp_up,omitempty"` // an encrypted link: its FRP service runs
	Warnings  []string `json:"warnings,omitempty"`
	CheckedAt string   `json:"checked_at"`
}

type g6Ctr struct {
	Rule    string `json:"rule"`
	Packets uint64 `json:"packets"`
	Bytes   uint64 `json:"bytes"`
}

var g6PingRe = regexp.MustCompile(`time[=<]([0-9.]+) ?ms`)

// g6Ping pings addr three times through the link's device.
var g6Ping = func(dev, addr string) (bool, float64) {
	out, err := runCmdTimeout(6*time.Second, "ping", "-n", "-c", "3", "-i", "0.3", "-W", "1", "-I", dev, addr)
	if err != nil && !strings.Contains(string(out), "time=") {
		return false, -1
	}
	var best float64 = -1
	for _, m := range g6PingRe.FindAllStringSubmatch(string(out), -1) {
		if v, e := strconv.ParseFloat(m[1], 64); e == nil && (best < 0 || v < best) {
			best = v
		}
	}
	return best >= 0, best
}

func g6LiveHealth(l g6Link) g6Health {
	h := g6Health{PingMs: -1, CheckedAt: time.Now().Format(time.RFC3339)}
	h.Unit = engineServiceActive(l.unit())
	if out, err := g6Cmd("ip", "-s", "-j", "link", "show", "dev", l.dev()); err == nil {
		var ls []struct {
			Flags []string `json:"flags"`
			Stats struct {
				Rx struct{ Bytes, Errors, Dropped uint64 } `json:"rx"`
				Tx struct{ Bytes, Errors, Dropped uint64 } `json:"tx"`
			} `json:"stats64"`
		}
		if json.Unmarshal([]byte(out), &ls) == nil && len(ls) == 1 {
			for _, f := range ls[0].Flags {
				if f == "UP" {
					h.Dev = true
				}
			}
			s := ls[0].Stats
			h.RxBytes, h.RxErrors, h.RxDropped = s.Rx.Bytes, s.Rx.Errors, s.Rx.Dropped
			h.TxBytes, h.TxErrors, h.TxDropped = s.Tx.Bytes, s.Tx.Errors, s.Tx.Dropped
		}
	}
	if h.Dev {
		h.PingOK, h.PingMs = g6Ping(l.dev(), l.remoteIn())
	}
	if l.iran() {
		if out, err := g6Cmd("nft", "-j", "list", "table", "ip", l.nftTable()); err == nil {
			h.Counters = parseG6Counters(out)
		}
	} else if l.Enabled {
		h.Warnings = g6ForeignWarnings(l)
	}
	if l.FRP {
		up := engineServiceActive(l.frpUnit())
		h.FRPUp = &up
	}
	if now := g6PickLocal6Cached(); now != "" && now != l.Local6 && !g6HasAddr6(l.Local6) {
		h.Local6Now = now
	}
	return h
}

// g6HasAddr6 reports whether ip is one of this server's addresses.
var g6HasAddr6 = func(ip string) bool {
	out, err := g6Cmd("ip", "-6", "-o", "addr", "show")
	return err == nil && strings.Contains(out, " "+ip+"/")
}

// parseG6Counters reads the counters of `nft -j list table`.
func parseG6Counters(js string) []g6Ctr {
	var v struct {
		Nftables []struct {
			Rule *struct {
				Chain string            `json:"chain"`
				Expr  []json.RawMessage `json:"expr"`
			} `json:"rule"`
		} `json:"nftables"`
	}
	if json.Unmarshal([]byte(js), &v) != nil {
		return nil
	}
	var out []g6Ctr
	for _, it := range v.Nftables {
		if it.Rule == nil {
			continue
		}
		var c g6Ctr
		has := false
		what := ""
		for _, e := range it.Rule.Expr {
			var x map[string]json.RawMessage
			if json.Unmarshal(e, &x) != nil {
				continue
			}
			if raw, ok := x["counter"]; ok {
				var cnt struct{ Packets, Bytes uint64 }
				if json.Unmarshal(raw, &cnt) == nil {
					c.Packets, c.Bytes, has = cnt.Packets, cnt.Bytes, true
				}
			}
			if raw, ok := x["match"]; ok {
				var m struct {
					Left struct {
						Payload struct{ Protocol string } `json:"payload"`
					} `json:"left"`
				}
				if json.Unmarshal(raw, &m) == nil && (m.Left.Payload.Protocol == "tcp" || m.Left.Payload.Protocol == "udp") {
					what = m.Left.Payload.Protocol
				}
			}
			if _, ok := x["dnat"]; ok {
				what += " DNAT"
			}
			if _, ok := x["masquerade"]; ok {
				what = "UDP NAT back"
			}
		}
		if has {
			c.Rule = strings.TrimSpace(what)
			if c.Rule == "" {
				c.Rule = it.Rule.Chain
			}
			out = append(out, c)
		}
	}
	return out
}
