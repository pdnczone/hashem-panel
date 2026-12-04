package main

// IPv6 GRE Forward, encrypted: FRP inside the link. The Iran side runs frps on
// its inner address only (TLS forced, a token of the link's own), the foreign
// side runs frpc to it through the link, and the user ports belong to frps.
// What crosses the border inside GRE is then TLS, never the users' own
// packets. The kernel forwarding (DNAT) is not used in this mode, so the
// foreign services see 127.0.0.1 instead of the user's address.

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	g6FRPPortBase = 7400 // frps of link N listens on IranIn:7400+N (or the next free port)
	g6FeatureFRP  = "frp"
	// g6FeatureFRPNoMux: this panel writes FRP without tcpMux when the link
	// says so (FRPNoMux)
	g6FeatureFRPNoMux = "frp-nomux"
)

// g6FRPBinDir holds frps and frpc (installed with Hashem); a var for tests.
// A link runs its own copy from g6FRPRunDir, as sold customer tunnels do:
// hashem.sh's `pkill -f /usr/local/bin/frps` (update, removing the first
// tunnel) must never cut an encrypted link.
var (
	g6FRPBinDir = "/usr/local/bin"
	g6FRPRunDir = "/usr/local/lib/hashem-g6"
)

func (l g6Link) frpUnit() string {
	if l.iran() {
		return "hashem-g6frps-" + strconv.Itoa(l.ID)
	}
	return "hashem-g6frpc-" + strconv.Itoa(l.ID)
}

func (l g6Link) frpName() string {
	if l.iran() {
		return "frps"
	}
	return "frpc"
}

func (l g6Link) frpBin() string { return filepath.Join(g6FRPRunDir, l.frpName()) }

// g6PrepFRPBin puts the link's copy of frps/frpc in place (again when the
// installed one changed, after an FRP upgrade); a var for tests.
var g6PrepFRPBin = func(l g6Link) error {
	src := filepath.Join(g6FRPBinDir, l.frpName())
	si, err := os.Stat(src)
	if err != nil {
		return fmt.Errorf("FRP is not installed on this server (%s): run hashem update, which installs it", src)
	}
	dst := l.frpBin()
	if di, err := os.Stat(dst); err == nil && di.Size() == si.Size() && !di.ModTime().Before(si.ModTime()) {
		return nil
	}
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(g6FRPRunDir, 0755); err != nil {
		return err
	}
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, data, 0755); err != nil {
		return err
	}
	return os.Rename(tmp, dst) // a running copy keeps its old file
}

func (l g6Link) frpConf() string { return filepath.Join(l.dir(), "frp.toml") }

func g6FRPUnitPath(l g6Link) string { return filepath.Join(g6UnitDir, l.frpUnit()+".service") }

// frpToken is FRP's auth token, made from the link's token (both sides have
// it), so no second secret has to travel.
func (l g6Link) frpToken() string {
	sum := sha256.Sum256([]byte("hashem-g6frp:" + l.Token))
	return hex.EncodeToString(sum[:20])
}

// g6FRPReady reports whether this server can run FRP for a link.
var g6FRPReady = func() bool {
	for _, b := range []string{"frps", "frpc"} {
		if st, err := os.Stat(filepath.Join(g6FRPBinDir, b)); err != nil || st.Mode()&0111 == 0 {
			return false
		}
	}
	return true
}

// g6FRPConfig is the frps (Iran) or frpc (foreign) file of link l.
func g6FRPConfig(l g6Link) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Hashem panel: IPv6 GRE Forward link %d, FRP inside the link. Written by the panel; edits are replaced.\n", l.ID)
	if l.iran() {
		bind := "0.0.0.0"
		if l.Local4 != "" {
			bind = l.Local4
		}
		// frps answers only on the link's inner address: it cannot be
		// reached from the internet, only from the foreign side of the link
		fmt.Fprintf(&b, "bindAddr = %q\nbindPort = %d\nproxyBindAddr = %q\n", l.IranIn, l.FRPPort, bind)
		fmt.Fprintf(&b, "auth.method = \"token\"\nauth.token = %q\n", l.frpToken())
		b.WriteString("transport.tls.force = true\ntransport.tcpKeepalive = 15\ntransport.heartbeatTimeout = 45\n")
		maxPool := 50
		if l.FRPNoMux {
			maxPool = g6FRPMaxPoolFor() // the foreign side's Auto Pool grows under it
		}
		fmt.Fprintf(&b, "transport.maxPoolCount = %d\n", maxPool)
		if l.FRPNoMux {
			b.WriteString("transport.tcpMux = false\n")
		}
		b.WriteString("log.to = \"console\"\nlog.level = \"warn\"\n")
		b.WriteString("allowPorts = [\n")
		for _, p := range l.Ports {
			fmt.Fprintf(&b, "  { single = %d },\n", p.Port)
		}
		b.WriteString("]\n")
		return b.String()
	}
	fmt.Fprintf(&b, "serverAddr = %q\nserverPort = %d\nloginFailExit = false\n", l.IranIn, l.FRPPort)
	fmt.Fprintf(&b, "auth.method = \"token\"\nauth.token = %q\n", l.frpToken())
	// tcpMux (FRP's default) puts every user connection into one TCP
	// connection: the link then carries what one connection can over a lossy
	// border (on a real pair 74 Mbit/s for 8 streams), and one lost packet
	// stalls everyone. A connection each: 583 Mbit/s for 8, 917 for 16.
	// The warm pool sizes itself (Auto Pool, g6fwd_pool.go).
	if l.FRPNoMux {
		b.WriteString("transport.tcpMux = false\n")
	}
	fmt.Fprintf(&b, "transport.protocol = \"tcp\"\ntransport.tls.enable = true\ntransport.poolCount = %d\n", g6PoolSize(l))
	b.WriteString("transport.heartbeatInterval = 15\ntransport.heartbeatTimeout = 45\ntransport.dialServerTimeout = 10\ntransport.dialServerKeepalive = 15\n")
	b.WriteString("log.to = \"console\"\nlog.level = \"warn\"\n")
	for _, p := range l.Ports {
		for _, pr := range []string{"tcp", "udp"} {
			if (pr == "tcp" && !p.tcp()) || (pr == "udp" && !p.udp()) {
				continue
			}
			fmt.Fprintf(&b, "\n[[proxies]]\nname = \"g6-%s-%d\"\ntype = %q\nlocalIP = \"127.0.0.1\"\nlocalPort = %d\nremotePort = %d\n", pr, p.Port, pr, p.dst(), p.Port)
		}
	}
	return b.String()
}

// g6FRPUnitText runs FRP for as long as the link's own unit runs.
func g6FRPUnitText(l g6Link) string {
	return fmt.Sprintf(`[Unit]
Description=Hashem IPv6 GRE Forward link %d, FRP (TLS inside the link)
After=%[2]s.service
BindsTo=%[2]s.service

[Service]
Type=simple
ExecStart=%[3]s -c %[4]s
Restart=always
RestartSec=3
LimitNOFILE=1048576

[Install]
WantedBy=%[2]s.service
`, l.ID, l.unit(), l.frpBin(), l.frpConf())
}

// g6FreeFRPPort picks frps's port for link l: 7400+ID, or the next one that
// is no user port, not reserved and not in use.
func g6FreeFRPPort(l g6Link) int {
	res := g6Reserved()
	busy := map[int]bool{}
	for _, s := range g6ListenersFn() {
		if s.Proto == "tcp" {
			busy[s.Port] = true
		}
	}
	for _, p := range l.Ports {
		busy[p.Port] = true
	}
	for _, o := range loadG6().Links {
		if o.ID != l.ID && o.FRPPort > 0 {
			busy[o.FRPPort] = true
		}
	}
	for p := g6FRPPortBase + l.ID; p < g6FRPPortBase+l.ID+2000 && p <= 65535; p++ {
		if _, r := res[p]; !r && !busy[p] {
			return p
		}
	}
	return 0
}

// g6UseFRP turns FRP on or off for link l (not running), with a port for frps.
func g6UseFRP(l *g6Link, on bool) error {
	l.FRP = on
	if !on {
		l.FRPPort = 0
		return nil
	}
	if l.FRPPort == 0 || containsInt(g6PortNumbers(*l), l.FRPPort) {
		if l.FRPPort = g6FreeFRPPort(*l); l.FRPPort == 0 {
			return fmt.Errorf("no free port for FRP on this server")
		}
	}
	return nil
}

func g6PortNumbers(l g6Link) []int {
	var out []int
	for _, p := range l.Ports {
		out = append(out, p.Port)
	}
	return out
}

// g6WaitFRP waits until frpc on the foreign side has logged in through the
// link: frps then listens on the link's first TCP port. A UDP-only link has
// nothing to dial, so only frps itself is checked.
var g6WaitFRP = func(l g6Link) error {
	port := 0
	for _, p := range l.Ports {
		if p.tcp() {
			port = p.Port
			break
		}
	}
	host := "127.0.0.1"
	if l.Local4 != "" {
		host = l.Local4
	}
	for end := time.Now().Add(g6FRPWait); ; {
		if port == 0 {
			if engineServiceActive(l.frpUnit()) {
				return nil
			}
		} else if c, err := net.DialTimeout("tcp", hostPort(host, port), 2*time.Second); err == nil {
			_ = c.Close()
			return nil
		}
		if time.Now().After(end) {
			break
		}
		time.Sleep(g6PollEvery)
	}
	out, _ := g6Cmd("journalctl", "-u", l.frpUnit(), "-n", "6", "--no-pager", "-o", "cat")
	return fmt.Errorf("FRP on the foreign server did not connect through the link within %s: %s", g6FRPWait, g6Last(out, nil))
}

var g6FRPWait = 25 * time.Second
