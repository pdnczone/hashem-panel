package main

// IPv6 GRE Forward: input checks, the scripts and rules, the two-sided start
// with its rollback, the confirm deadline, the manual pdtun tunnel, and the
// peer auth fixes. Only documentation addresses (2001:db8::/32, 192.0.2.0/24,
// 198.51.100.0/24, 203.0.113.0/24) are used.

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	tIR6 = "2001:db8:1::10"
	tF6  = "2001:db8:2::20"
	tIR4 = "203.0.113.10"
	tF4  = "198.51.100.20"
)

func g6TestLink() g6Link {
	return g6Link{ID: 3, Name: "test", Role: "iran", Local6: tIR6, Remote6: tF6, Local4: tIR4, Remote4: tF4,
		Key: 31234, IranIn: "10.79.0.1", ForeignIn: "10.79.0.2", MTU: 1380, Token: strings.Repeat("a", 32),
		Ports: []g6Port{{Port: 443, Proto: "tcp"}, {Port: 1050, Proto: "udp", NATBack: true}, {Port: 2083, Proto: "both"}}}
}

// g6Sandbox points every g6 path at a temp dir and stubs host commands.
func g6Sandbox(t *testing.T) *[]string {
	t.Helper()
	oldDir, oldUnit, oldManual := configDir, g6UnitDir, g6ManualPaths
	oldCmd, oldDev, oldHas6, oldHas4, oldListen := g6Cmd, g6DevExists, g6HasAddr6, g6HasAddr4, g6ListenersFn
	oldPing, oldEcho, oldData, oldCall := g6Ping, g6StartEcho, g6DataTest, g6CallFn
	oldWait, oldPoll := g6PingWait, g6PollEvery
	dir := t.TempDir()
	configDir, g6UnitDir = dir, filepath.Join(dir, "systemd")
	g6ManualPaths.Unit, g6ManualPaths.Script = filepath.Join(dir, "pdtun.service"), filepath.Join(dir, "pdtun.sh")
	var mu sync.Mutex
	calls := &[]string{}
	g6Cmd = func(name string, args ...string) (string, error) {
		mu.Lock()
		*calls = append(*calls, name+" "+strings.Join(args, " "))
		mu.Unlock()
		return "", nil
	}
	g6DevExists = func(string) bool { return false }
	g6HasAddr6 = func(ip string) bool { return ip == tIR6 || ip == tF6 }
	g6HasAddr4 = func(ip string) bool { return ip == tIR4 }
	g6ListenersFn = func() []g6Listener { return nil }
	g6PingWait, g6PollEvery = 50*time.Millisecond, 10*time.Millisecond
	t.Cleanup(func() {
		configDir, g6UnitDir, g6ManualPaths = oldDir, oldUnit, oldManual
		g6Cmd, g6DevExists, g6HasAddr6, g6HasAddr4, g6ListenersFn = oldCmd, oldDev, oldHas6, oldHas4, oldListen
		g6Ping, g6StartEcho, g6DataTest, g6CallFn = oldPing, oldEcho, oldData, oldCall
		g6PingWait, g6PollEvery = oldWait, oldPoll
	})
	return calls
}

func TestParseG6Ports(t *testing.T) {
	ps, err := parseG6Ports("443, 8443/tcp, 1050/udp+nat 2000-2002/both; 8080=80/tcp")
	if err != nil {
		t.Fatal(err)
	}
	if got := g6PortsSpec(ps); got != "443/both, 8443/tcp, 1050/udp+nat, 2000/both, 2001/both, 2002/both, 8080=80/tcp" {
		t.Fatalf("spec = %q", got)
	}
	for _, bad := range []string{"443/sctp", "70000", "1-2=3", "8080=x", "443/tcp;rm -rf /", "$(id)"} {
		if _, err := parseG6Ports(bad); err == nil {
			t.Errorf("%q: want an error", bad)
		}
	}
	// NAT back never on a TCP-only port
	ps, _ = parseG6Ports("443/tcp+nat")
	if ps[0].NATBack {
		t.Fatal("NAT back on a TCP port")
	}
}

func TestG6ValidateRejectsInjection(t *testing.T) {
	g6Sandbox(t)
	bad := []func(l *g6Link){
		func(l *g6Link) { l.Local6 = tIR6 + "; reboot" },
		func(l *g6Link) { l.Remote6 = "$(id)" },
		func(l *g6Link) { l.Remote6 = "::1" },
		func(l *g6Link) { l.Remote6 = "fe80::1" },
		func(l *g6Link) { l.Remote6 = "fd00::1" },
		func(l *g6Link) { l.Remote6 = tIR6 },
		func(l *g6Link) { l.Local4 = "203.0.113.10 && reboot" },
		func(l *g6Link) { l.IranIn = "10.79.0.5" },
		func(l *g6Link) { l.IranIn, l.ForeignIn = "8.8.8.1", "8.8.8.2" },
		func(l *g6Link) { l.MTU = 9000 },
		func(l *g6Link) { l.MTU = 576 },
		func(l *g6Link) { l.Key = 0 },
		func(l *g6Link) { l.Token = "short" },
		func(l *g6Link) { l.Token = strings.Repeat("a", 30) + "'\"" },
		func(l *g6Link) { l.Name = `x"; rm -rf /` },
		func(l *g6Link) { l.Role = "both" },
		func(l *g6Link) { l.ID = 0 },
		func(l *g6Link) { l.Ports = append(l.Ports, g6Port{Port: 443, Proto: "tcp"}) },
		func(l *g6Link) { l.Ports = []g6Port{{Port: 443, Proto: "icmp"}} },
		func(l *g6Link) { l.PeerBase = "/x y" },
	}
	for i, f := range bad {
		l := g6TestLink()
		f(&l)
		if err := l.validate(); err == nil {
			t.Errorf("case %d: want an error for %+v", i, l)
		}
	}
	l := g6TestLink()
	l.Local6 = "[2001:DB8:1:0::10]" // brackets and case are normalised
	if err := l.validate(); err != nil || l.Local6 != tIR6 {
		t.Fatalf("validate: %v, %q", err, l.Local6)
	}
}

func TestG6NftRules(t *testing.T) {
	l := g6TestLink()
	l.Ports = append(l.Ports, g6Port{Port: 8080, To: 80, Proto: "tcp"})
	got := g6NftRules(l)
	for _, want := range []string{
		"table ip hashem_g6f3\ndelete table ip hashem_g6f3\n",
		"ip daddr 203.0.113.10 tcp dport { 443, 2083 } counter dnat to 10.79.0.2",
		"ip daddr 203.0.113.10 udp dport { 1050, 2083 } counter dnat to 10.79.0.2",
		"ip daddr 203.0.113.10 tcp dport 8080 counter dnat to 10.79.0.2:80",
		`oifname "h6f3" ip daddr 10.79.0.2 udp dport { 1050 } counter masquerade`,
		`oifname "h6f3" tcp flags syn tcp option maxseg size set 1340`,
		`iifname "h6f3" tcp flags syn tcp option maxseg size set 1340`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("rules lack %q:\n%s", want, got)
		}
	}
	// a chain named after an nft keyword ("mss" in nft 1.0.2) breaks the file
	for _, m := range regexp.MustCompile(`chain (\w+) \{`).FindAllStringSubmatch(got, -1) {
		if m[1] != "pre" && m[1] != "post" && m[1] != "clamp" {
			t.Errorf("chain %q: keep to names nft never reads as a keyword", m[1])
		}
	}
	if strings.Contains(got, "2083 } counter masquerade") || strings.Count(got, "masquerade") != 1 {
		t.Errorf("only ports with NAT back are masqueraded:\n%s", got)
	}
	l.Local4 = "" // behind 1:1 NAT
	if got := g6NftRules(l); !strings.Contains(got, `iifname != "h6f3" fib daddr type local tcp dport`) {
		t.Errorf("without Local4 every local address counts:\n%s", got)
	}
	l.MTU = 1400
	if got := g6NftRules(l); !strings.Contains(got, "maxseg size set 1360") {
		t.Error("MSS follows the MTU")
	}
}

func TestG6Scripts(t *testing.T) {
	g6Sandbox(t)
	l := g6TestLink()
	up, down := g6UpScript(l), g6DownScript(l)
	for _, want := range []string{
		"set -eu",
		"ip -6 tunnel add h6f3 mode ip6gre local 2001:db8:1::10 remote 2001:db8:2::20 key 31234 encaplimit none hoplimit 64",
		"ip addr add 10.79.0.1/30 dev h6f3",
		"ip link set h6f3 mtu 1380 txqueuelen 1000 up",
		// BBR on the link's own routes (cubic collapses on a lossy path)
		"modprobe tcp_bbr 2>/dev/null || true",
		"cc='congctl bbr'",
		"ip route replace 10.79.0.0/30 dev h6f3 proto kernel scope link src 10.79.0.1 $cc",
		"sysctl -qw net.ipv4.conf.h6f3.rp_filter=0",
		"sysctl -qw net.ipv4.ip_forward=1",
		"nft -f ",
		"-I FORWARD 1 -i h6f3 -m comment --comment hashem-g6fwd-3 -j ACCEPT",
		"-I INPUT 1 -p 47 -s 2001:db8:2::20 -m comment --comment hashem-g6fwd-3 -j ACCEPT",
	} {
		if !strings.Contains(up, want) {
			t.Errorf("up.sh lacks %q:\n%s", want, up)
		}
	}
	if strings.Contains(up, "ip rule") || strings.Contains(up, "test") {
		t.Errorf("the Iran side has no policy route, and the name never goes into a script:\n%s", up)
	}
	// every line of the down script may find nothing to remove
	for _, line := range strings.Split(strings.TrimSpace(down), "\n") {
		if strings.HasPrefix(line, "#") || line == "exit 0" {
			continue
		}
		if !strings.Contains(line, "|| true") && !strings.Contains(line, "while ") {
			t.Errorf("down.sh line can stop the script: %q", line)
		}
	}
	if strings.Contains(down, "set -e") || strings.Contains(down, "flush ruleset") || strings.Contains(down, "-F") {
		t.Errorf("down.sh must never flush a firewall:\n%s", down)
	}
	f := g6Mirror(l)
	f.ID = 7
	fup := g6UpScript(f)
	for _, want := range []string{
		"ip -6 tunnel add h6f7 mode ip6gre local 2001:db8:2::20 remote 2001:db8:1::10 key 31234",
		"ip addr add 10.79.0.2/30 dev h6f7",
		"ip route replace 10.79.0.0/30 dev h6f7 proto kernel scope link src 10.79.0.2 $cc",
		"ip route replace default dev h6f7 table 27907 $cc",
		"ip rule add from 10.79.0.2 table 27907 priority 27907",
		"net.ipv4.conf.all.rp_filter=2",
	} {
		if !strings.Contains(fup, want) {
			t.Errorf("foreign up.sh lacks %q:\n%s", want, fup)
		}
	}
	if strings.Contains(fup, "nft") || strings.Contains(fup, "FORWARD") {
		t.Errorf("the foreign side has no DNAT and routes nothing:\n%s", fup)
	}
	if fd := g6DownScript(f); !strings.Contains(fd, "while ip rule del from 10.79.0.2 table 27907 2>/dev/null; do :; done") {
		t.Errorf("foreign down.sh:\n%s", fd)
	}
}

// The scripts run against fake ip/nft/sysctl/iptables: down.sh works on a
// server where nothing of the link exists, and up.sh stops at the first
// command that fails.
func TestG6ScriptsRun(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs a POSIX shell")
	}
	g6Sandbox(t)
	bin := t.TempDir()
	log := filepath.Join(bin, "log")
	fake := func(name, body string) {
		_ = os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\necho \""+name+" $*\" >> "+log+"\n"+body+"\n"), 0755)
	}
	for _, n := range []string{"ip", "nft", "sysctl", "iptables", "ip6tables", "modprobe", "sleep"} {
		fake(n, "exit 1") // nothing to remove: every command fails
	}
	l := g6TestLink()
	if err := g6WriteFiles(l); err != nil {
		t.Fatal(err)
	}
	run := func(script string) error {
		cmd := exec.Command("/bin/sh", filepath.Join(l.dir(), script))
		cmd.Env = append(os.Environ(), "PATH="+bin+":/usr/bin:/bin")
		return cmd.Run()
	}
	if err := run("down.sh"); err != nil {
		t.Fatalf("down.sh on a clean server: %v", err)
	}
	data, _ := os.ReadFile(log)
	if !strings.Contains(string(data), "ip link del h6f3") || !strings.Contains(string(data), "nft delete table ip hashem_g6f3") {
		t.Fatalf("down.sh did not try everything:\n%s", data)
	}
	_ = os.Remove(log)
	// up.sh: the address is there, the tunnel cannot be made
	fake("ip", `case "$*" in "-6 addr show") echo "    inet6 `+tIR6+`/64 scope global";; "-6 tunnel add"*) exit 1;; esac; exit 0`)
	fake("sysctl", "exit 0")
	if err := run("up.sh"); err == nil {
		t.Fatal("up.sh went on after the tunnel could not be made")
	}
	data, _ = os.ReadFile(log)
	if strings.Contains(string(data), "nft -f") {
		t.Fatalf("up.sh loaded the rules after a failure:\n%s", data)
	}
	// and everything works
	_ = os.Remove(log)
	fake("ip", `case "$*" in "-6 addr show") echo "    inet6 `+tIR6+`/64 scope global";; esac; exit 0`)
	fake("nft", "exit 0")
	// -C: not there yet; -D: nothing left to delete (as the real ones answer)
	fake("iptables", `case "$*" in *" -C "*|*" -D "*) exit 1;; esac; exit 0`)
	fake("ip6tables", `case "$*" in *" -C "*|*" -D "*) exit 1;; esac; exit 0`)
	if err := run("up.sh"); err != nil {
		data, _ = os.ReadFile(log)
		t.Fatalf("up.sh: %v\n%s", err, data)
	}
	data, _ = os.ReadFile(log)
	for _, want := range []string{"ip -6 tunnel add h6f3", "nft -f", "iptables -w 5 -I FORWARD 1 -o h6f3", "ip6tables -w 5 -I INPUT 1 -p 47 -s " + tF6} {
		if !strings.Contains(string(data), want) {
			t.Errorf("up.sh did not run %q:\n%s", want, data)
		}
	}
}

func TestG6Manual(t *testing.T) {
	g6Sandbox(t)
	script := "#!/bin/bash\nset -e\nIR6=2001:db8:1::10\nF6=2001:db8:2::20\nDEV=pdtun\nKEY=4321\nTBL=4321\nIR_IN=10.66.5.1/30\nF_IN=10.66.5.2/30\nPORTS=\"443, 1050\"\n"
	_ = os.WriteFile(g6ManualPaths.Script, []byte(script), 0755)
	_ = os.WriteFile(g6ManualPaths.Unit, []byte("[Service]\n"), 0644)
	g6Cmd = func(name string, args ...string) (string, error) {
		if name == "nft" {
			return "table ip pdtun {\n chain pre {\n ip daddr 203.0.113.10 tcp dport { 443, 8443 } counter dnat to 10.66.5.2\n udp dport 1050 dnat to 10.66.5.2\n }\n}", nil
		}
		return "", errors.New("no")
	}
	m := detectG6Manual()
	if !m.Found || m.Dev != "pdtun" || m.Key != 4321 || m.Table != 4321 || len(m.Nets) != 2 {
		t.Fatalf("manual = %+v", m)
	}
	if got := m.Ports; len(got) != 3 || got[0] != 443 || got[1] != 1050 || got[2] != 8443 {
		t.Fatalf("ports = %v", got)
	}
	// its resources count as taken; nothing of it is touched
	l := g6TestLink()
	l.Ports = []g6Port{{Port: 8443, Proto: "tcp"}}
	if err := g6CheckPorts(l, m); err == nil || !strings.Contains(err.Error(), "manual tunnel") {
		t.Fatalf("a port of the manual tunnel: %v", err)
	}
	if a, _ := g6FreePair(append(g6UsedNets(0, m), "10.79.0.0/24")); a == "" || strings.HasPrefix(a, "10.66.5.") {
		t.Fatalf("pair %q", a)
	}
	if k := g6FreeKey(1, m); k == 4321 {
		t.Fatal("the manual tunnel's key was picked")
	}
	if _, err := os.Stat(g6ManualPaths.Script); err != nil {
		t.Fatal("the manual script was touched")
	}
}

func TestG6CheckPortsReserved(t *testing.T) {
	g6Sandbox(t)
	oldPort := cfg.Port
	cfg.Port = 2096
	defer func() { cfg.Port = oldPort }()
	g6Cmd = func(name string, args ...string) (string, error) {
		if name == "sshd" {
			return "port 2222\nport 22\n", nil
		}
		return "", errors.New("no")
	}
	for _, p := range []int{22, 2222, 2096} {
		l := g6TestLink()
		l.Ports = []g6Port{{Port: p, Proto: "tcp"}}
		if err := g6CheckPorts(l, g6Manual{}); err == nil {
			t.Errorf("port %d was accepted", p)
		}
	}
	g6ListenersFn = func() []g6Listener {
		return []g6Listener{{Proto: "udp", Addr: "0.0.0.0", Port: 1050, Proc: "hysteria"}}
	}
	l := g6TestLink()
	if err := g6CheckPorts(l, g6Manual{}); err == nil || !strings.Contains(err.Error(), "hysteria") {
		t.Fatalf("a busy port: %v", err)
	}
	l.Tunnel = 1 // a swap: the tunnel's own engine listens there
	if err := g6CheckPorts(l, g6Manual{}); err != nil {
		t.Fatalf("swap: %v", err)
	}
}

func TestG6ForeignWarnings(t *testing.T) {
	g6Sandbox(t)
	g6ListenersFn = func() []g6Listener {
		return parseG6Listeners("tcp LISTEN 0 4096 0.0.0.0:443 0.0.0.0:*\nudp UNCONN 0 0 127.0.0.1:1050 0.0.0.0:*\ntcp LISTEN 0 4096 [::]:2083 [::]:*\n")
	}
	l := g6Mirror(g6TestLink())
	l.ID = 1
	w := strings.Join(g6ForeignWarnings(l), "\n")
	if strings.Contains(w, "443/tcp") || strings.Contains(w, "2083/tcp") {
		t.Errorf("listening ports were warned about:\n%s", w)
	}
	if !strings.Contains(w, "1050/udp: the service listens on 127.0.0.1 only") || !strings.Contains(w, "2083/udp: nothing listens") {
		t.Errorf("warnings:\n%s", w)
	}
}

func TestG6MirrorAndBundle(t *testing.T) {
	g6Sandbox(t)
	l := g6TestLink()
	m := g6Mirror(l)
	if m.Role != "foreign" || m.Local6 != tF6 || m.Remote6 != tIR6 || m.ID != 0 || m.PeerID != 3 || m.Local4 != "" || m.Remote4 != tIR4 {
		t.Fatalf("mirror = %+v", m)
	}
	b := makeG6Bundle(l)
	got, err := parseG6Bundle(b)
	if err != nil || got.Link.Token != l.Token || got.Link.Key != l.Key {
		t.Fatalf("bundle: %v %+v", err, got)
	}
	for _, bad := range []string{"hg6_!!!", "hsh1_x", b[:len(b)-5]} {
		if _, err := parseG6Bundle(bad); err == nil {
			t.Errorf("%q: want an error", bad)
		}
	}
}

func TestG6TunnelPorts(t *testing.T) {
	ps, err := g6TunnelPorts(swapTunnel{Raw: []string{"443", "2000-2001", "8080=80"}})
	if err != nil || g6PortsSpec(ps) != "443/both+nat, 2000/both+nat, 2001/both+nat, 8080=80/both+nat" {
		t.Fatalf("%v %q", err, g6PortsSpec(ps))
	}
	for _, raw := range []string{"2000-2010=80", "127.0.0.1:443=443"} {
		if _, err := g6TunnelPorts(swapTunnel{Raw: []string{raw}}); err == nil {
			t.Errorf("%q: want an error", raw)
		}
	}
}

// g6Fake answers the foreign panel's calls in tests.
type g6Fake struct {
	mu       sync.Mutex
	calls    []string
	failOn   string
	pingOK   bool
	tunnelOK bool
	features []string // what the foreign panel can run ("frp")
}

func (f *g6Fake) via(method, path string, payload any, timeout time.Duration) ([]byte, error) {
	f.mu.Lock()
	f.calls = append(f.calls, path)
	f.mu.Unlock()
	if f.failOn != "" && strings.HasSuffix(path, f.failOn) {
		return nil, errors.New("refused by the test")
	}
	switch {
	case strings.HasSuffix(path, "/info"):
		return json.Marshal(g6PeerInfo{PublicIP6: tF6, PublicIP4: tF4, PanelPort: 7777, Keys: []int{31234}, Features: f.features})
	case strings.HasSuffix(path, "/echo"):
		return []byte(`{"port":40000}`), nil
	case strings.HasSuffix(path, "/apply"):
		return []byte(`{"status":"ok","id":9,"warnings":["2083/udp: nothing listens on this port on the foreign server"]}`), nil
	}
	return []byte(`{"status":"ok"}`), nil
}

func (f *g6Fake) saw(path string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.calls {
		if strings.HasSuffix(c, path) {
			return true
		}
	}
	return false
}

func g6StubNet(t *testing.T, f *g6Fake) {
	g6CallFn = func(l g6Link, method, path string, payload any, timeout time.Duration) ([]byte, error) {
		return f.via(method, path, payload, timeout)
	}
	g6Ping = func(dev, addr string) (bool, float64) { return f.pingOK, 12.5 }
	g6DataTest = func(src, proto, host string, port, size int, timeout time.Duration) (float64, error) {
		if host == "10.79.0.2" && !f.tunnelOK {
			return 0, errors.New("i/o timeout")
		}
		if host == tF4 {
			return 0, errors.New("connected, but the data did not come back") // the broken IPv4 path
		}
		return 20, nil
	}
}

func newG6IranLink(t *testing.T) g6Link {
	l, err := g6NewIran("test", tIR6, tF6, tIR4, tF4, []g6Port{{Port: 443, Proto: "tcp"}}, 0, 0, &g6PeerInfo{PublicIP6: tF6, Keys: []int{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := g6Put(l); err != nil {
		t.Fatal(err)
	}
	return l
}

func TestG6ActivateUp(t *testing.T) {
	calls := g6Sandbox(t)
	f := &g6Fake{pingOK: true, tunnelOK: true}
	g6StubNet(t, f)
	l := newG6IranLink(t)
	j := &g6Job{}
	got, err := g6Activate(l, f.via, j)
	if err != nil {
		t.Fatalf("activate: %v (%+v)", err, j.Steps)
	}
	if got.State != "up" || got.PeerID != 9 || got.ConfirmBy != "" || !got.Enabled {
		t.Fatalf("link = %+v", got)
	}
	if !f.saw("/confirm") {
		t.Fatal("the foreign side was not confirmed")
	}
	if g6Passed(j.Tests, "ipv4", "tcp") || !g6Passed(j.Tests, "ipv6", "tcp") || !g6Passed(j.Tests, "tunnel", "tcp") {
		t.Fatalf("tests = %+v", j.Tests)
	}
	if len(j.Warnings) == 0 {
		t.Fatal("the foreign listener warning was lost")
	}
	if !strings.Contains(strings.Join(*calls, "\n"), "systemctl restart hashem-g6fwd-1") {
		t.Fatalf("the unit was not started: %v", *calls)
	}
	if _, err := os.Stat(filepath.Join(l.dir(), "rules.nft")); err != nil {
		t.Fatal("the rules were not written")
	}
}

func TestG6ActivateRollback(t *testing.T) {
	cases := []struct {
		name        string
		fake        g6Fake
		upFails     bool
		foreignDown bool // the foreign side must be told to go down
		localDown   bool
	}{
		{name: "foreign refuses", fake: g6Fake{failOn: "/apply", pingOK: true, tunnelOK: true}},
		{name: "IPv6 carries no data", fake: g6Fake{failOn: "/echo"}},
		{name: "local up fails", fake: g6Fake{pingOK: true, tunnelOK: true}, upFails: true, foreignDown: true, localDown: true},
		{name: "no ping", fake: g6Fake{tunnelOK: true}, foreignDown: true, localDown: true},
		{name: "no data through the link", fake: g6Fake{pingOK: true}, foreignDown: true, localDown: true},
		{name: "confirm lost", fake: g6Fake{failOn: "/confirm", pingOK: true, tunnelOK: true}, foreignDown: true, localDown: true},
	}
	for i := range cases {
		c := &cases[i]
		t.Run(c.name, func(t *testing.T) {
			calls := g6Sandbox(t)
			f := &c.fake
			g6StubNet(t, f)
			if c.upFails {
				g6Cmd = func(name string, args ...string) (string, error) {
					*calls = append(*calls, name+" "+strings.Join(args, " "))
					if name == "systemctl" && len(args) > 0 && args[0] == "restart" {
						return "", errors.New("exit 1")
					}
					return "", nil
				}
			}
			l := newG6IranLink(t)
			_, err := g6Activate(l, f.via, &g6Job{})
			if err == nil {
				t.Fatal("want an error")
			}
			if f.saw("/down") != c.foreignDown {
				t.Fatalf("foreign told to go down = %v, want %v (%v)", f.saw("/down"), c.foreignDown, f.calls)
			}
			downRan := strings.Contains(strings.Join(*calls, "\n"), "disable --now hashem-g6fwd-1")
			if downRan != c.localDown {
				t.Fatalf("local down = %v, want %v (%v)", downRan, c.localDown, *calls)
			}
			got, _ := g6Get(l.ID)
			if got.State == "up" || got.ConfirmBy != "" && c.localDown {
				t.Fatalf("link after a failure = %+v", got)
			}
			if c.localDown && got.Enabled {
				t.Fatal("a rolled back link stays enabled")
			}
			if (c.localDown) != errors.Is(err, errG6RolledBack) {
				t.Fatalf("rolled back = %v: %v", errors.Is(err, errG6RolledBack), err)
			}
			for _, cl := range *calls {
				// reading sshd's port (sshd -T) is fine; changing it or a firewall flush is not
				if (strings.HasPrefix(cl, "systemctl") && strings.Contains(cl, "ssh")) || strings.HasPrefix(cl, "ufw") ||
					strings.Contains(cl, "flush") || strings.Contains(cl, " -F") {
					t.Fatalf("touched SSH or flushed a firewall: %q", cl)
				}
			}
		})
	}
}

func TestG6ConfirmDeadline(t *testing.T) {
	calls := g6Sandbox(t)
	l := g6Mirror(g6TestLink())
	l.ID, l.Enabled, l.State = 4, true, "pending"
	l.ConfirmBy = time.Now().Add(-time.Second).Format(time.RFC3339)
	if err := g6Put(l); err != nil {
		t.Fatal(err)
	}
	g6Tick(false)
	got, _ := g6Get(4)
	if got.Enabled || got.State != "failed" || !strings.Contains(got.LastError, "did not confirm") {
		t.Fatalf("link = %+v", got)
	}
	if !strings.Contains(strings.Join(*calls, "\n"), "disable --now hashem-g6fwd-4") {
		t.Fatalf("not taken down: %v", *calls)
	}
	// in time: left alone
	l.ID, l.Enabled, l.State = 5, true, "pending"
	l.ConfirmBy = time.Now().Add(time.Minute).Format(time.RFC3339)
	_ = g6Put(l)
	g6Tick(false)
	if got, _ := g6Get(5); !got.Enabled {
		t.Fatal("a link inside its deadline was taken down")
	}
}

func TestG6Address6Change(t *testing.T) {
	g6Sandbox(t)
	f := &g6Fake{pingOK: true, tunnelOK: true}
	g6StubNet(t, f)
	var sent map[string]any
	g6CallFn = func(l g6Link, method, path string, payload any, timeout time.Duration) ([]byte, error) {
		data, _ := json.Marshal(payload)
		_ = json.Unmarshal(data, &sent)
		return f.via(method, path, payload, timeout)
	}
	oldExt := externalIP6Lookup
	externalIP6Lookup = func() string { return "2001:db8:1::99" }
	defer func() { externalIP6Lookup = oldExt }()
	l := g6TestLink()
	l.Enabled, l.State, l.Local6, l.PeerID = true, "up", "2001:db8:1::77", 9 // no longer on this server
	_ = g6Put(l)
	g6HasAddr6 = func(ip string) bool { return ip == "2001:db8:1::99" }
	g6Tick(true)
	got, _ := g6Get(l.ID)
	if detectPublicIP6() == "2001:db8:1::99" {
		if got.Local6 != "2001:db8:1::99" || !f.saw("/update6") || sent["remote6"] != "2001:db8:1::99" {
			t.Fatalf("link = %+v, sent %v", got, sent)
		}
	}
}

func TestG6PeerApplyAuth(t *testing.T) {
	withPro(t)
	g6Sandbox(t)
	oldPeer := loadPeerConfig()
	defer func() { _ = savePeerConfig(oldPeer) }()
	_ = savePeerConfig(PeerConfig{Role: "worker", PeerSecret: strings.Repeat("h", 32)})
	g6HasAddr6 = func(string) bool { return true }
	body, _ := json.Marshal(g6ApplyRequest{Link: g6TestLink()})
	call := func(secret string) *httptest.ResponseRecorder {
		mux := http.NewServeMux()
		mountG6PeerRoutes(mux)
		req := httptest.NewRequest("POST", peerRoutePrefix+"/api/peer/g6fwd/apply", strings.NewReader(string(body)))
		req.Header.Set("X-Peer-Secret", secret)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}
	if rec := call("wrong-secret-wrong-secret"); rec.Code != http.StatusNotFound {
		t.Fatalf("a wrong secret: %d", rec.Code)
	}
	// the link's own token cannot make a new link
	if rec := call(strings.Repeat("a", 32)); rec.Code == http.StatusOK {
		t.Fatalf("a link token made a link: %s", rec.Body)
	}
	rec := call(strings.Repeat("h", 32)) // this server's Iran hub
	if rec.Code != http.StatusOK {
		t.Fatalf("the hub: %d %s", rec.Code, rec.Body)
	}
	var out struct{ ID int }
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	got, ok := g6Get(out.ID)
	if !ok || got.Role != "foreign" || got.PeerID != 3 || got.ConfirmBy == "" || got.State != "pending" {
		t.Fatalf("foreign link = %+v", got)
	}
	// the same link again with its token: the same number
	rec = call(strings.Repeat("a", 32))
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if rec.Code != http.StatusOK || out.ID != got.ID {
		t.Fatalf("re-apply: %d %s", rec.Code, rec.Body)
	}
}

func TestPeerAuthRejectedRateLimit(t *testing.T) {
	old := peerRejectNow
	now := time.Now()
	peerRejectNow = func() time.Time { return now }
	defer func() { peerRejectNow = old }()
	peerRejectMu.Lock()
	peerRejects = map[string]*peerRejectEntry{}
	peerRejectMu.Unlock()
	r := httptest.NewRequest("GET", "/_hp/api/peer/rescue-offer", nil)
	r.RemoteAddr = "192.0.2.7:5555"
	before := auditLines(t)
	for i := 0; i < 30; i++ {
		peerAuthRejected("rescue_peer_auth_rejected", r, peerSecretMismatch)
	}
	if n := auditLines(t) - before; n != 1 {
		t.Fatalf("%d lines for 30 rejections in one minute", n)
	}
	now = now.Add(peerRejectEvery + time.Second)
	peerAuthRejected("rescue_peer_auth_rejected", r, peerSecretMismatch)
	data, _ := os.ReadFile(auditLogPath())
	if !strings.Contains(string(data), "repeated=29") || !strings.Contains(string(data), "does not match this server's Peer Link") {
		t.Fatalf("audit:\n%s", data)
	}
}

func auditLines(t *testing.T) int {
	data, _ := os.ReadFile(auditLogPath())
	return strings.Count(string(data), "rescue_peer_auth_rejected")
}

func TestRescueSecretFor(t *testing.T) {
	oldDir := configDir
	configDir = t.TempDir()
	defer func() { configDir = oldDir }()
	writeJSONFile(t, peersFile(), map[string]any{"peers": []peerRecord{{ID: 2, Name: "de", RemotePub: tF4, Token: strings.Repeat("p", 32)}}})
	pc := PeerConfig{PeerSecret: strings.Repeat("m", 32)}
	if got := rescueSecretFor(tF4, pc); got != strings.Repeat("p", 32) {
		t.Fatalf("a peer's server: %q", got)
	}
	if got := rescueSecretFor("192.0.2.1", pc); got != pc.PeerSecret {
		t.Fatalf("the first tunnel's server: %q", got)
	}
}

func TestPeerBasesIPv6(t *testing.T) {
	oldPort := cfg.Port
	cfg.Port = 2096
	defer func() { cfg.Port = oldPort }()
	c := PeerConfig{PeerURL: "http://" + tF4 + ":2096", InternalIP: "10.10.10.2", InternalPort: 2096, PeerIP6: tF6}
	bases := peerBases(c)
	if bases[len(bases)-1] != "http://["+tF6+"]:2096" {
		t.Fatalf("bases = %v", bases)
	}
	pre := peerPrefer6(peerTargetURLs(c, "/api/peer/ping"))
	if !strings.HasPrefix(pre[0], "http://["+tF6+"]:2096/") {
		t.Fatalf("prefer6 = %v", pre)
	}
	if !peerConnectFailed(errors.New(`Post "http://198.51.100.20:2096/_hp/api/peer/apply-carrier": EOF`)) {
		t.Fatal("an EOF after the connect is a broken path")
	}
}

func TestParseG6Counters(t *testing.T) {
	js := `{"nftables":[{"metainfo":{}},{"rule":{"chain":"pre","expr":[{"match":{"left":{"payload":{"protocol":"tcp","field":"dport"}}}},{"counter":{"packets":12,"bytes":3400}},{"dnat":{"addr":"10.79.0.2"}}]}},{"rule":{"chain":"post","expr":[{"counter":{"packets":3,"bytes":90}},{"masquerade":null}]}}]}`
	cs := parseG6Counters(js)
	if len(cs) != 2 || cs[0].Rule != "tcp DNAT" || cs[0].Packets != 12 || cs[1].Rule != "UDP NAT back" {
		t.Fatalf("%+v", cs)
	}
	if k := g6KeyFromLink("ip6gre remote 2001:db8::2 local 2001:db8::1 ttl 64 ikey 0.0.16.225 okey 0.0.16.225"); k != 4321 {
		t.Fatalf("dotted key = %d", k)
	}
}

// TestG6NetnsScripts writes the two sides' scripts for the namespace test
// (tests/g6fwd_netns.sh) into $G6_NETNS_OUT; it does nothing otherwise.
func TestG6NetnsScripts(t *testing.T) {
	out := os.Getenv("G6_NETNS_OUT")
	if out == "" {
		t.Skip("set G6_NETNS_OUT to write the namespace test's scripts")
	}
	oldDir, oldUnit := configDir, g6UnitDir
	defer func() { configDir, g6UnitDir = oldDir, oldUnit }()
	ir := g6Link{ID: 1, Name: "netns", Role: "iran", Local6: "2001:db8:1::10", Remote6: "2001:db8:1::20", Local4: tIR4,
		Key: 41234, IranIn: "10.79.0.1", ForeignIn: "10.79.0.2", MTU: 1380, Token: strings.Repeat("n", 32), Enabled: true,
		Ports: []g6Port{{Port: 443, Proto: "tcp"}, {Port: 1050, Proto: "udp", NATBack: true}, {Port: 2083, Proto: "udp"}, {Port: 8080, To: 80, Proto: "tcp"}}}
	fo := g6Mirror(ir)
	fo.ID = 2 // each side numbers its own links
	for side, l := range map[string]g6Link{"iran": ir, "foreign": fo} {
		configDir = filepath.Join(out, side)
		g6UnitDir = filepath.Join(out, side, "systemd")
		if err := g6WriteFiles(l); err != nil {
			t.Fatal(err)
		}
		// the scripts' own paths, relative to the output dir
		_ = os.WriteFile(filepath.Join(out, side+".dir"), []byte(l.dir()), 0644)
	}
}

// IPv6 GRE Forward is Pro: making, importing, starting, editing and testing
// a link need a license, on both servers; stop and remove never do, and a
// link already made keeps being applied without one.
func TestG6ProGate(t *testing.T) {
	post := func(body string) *httptest.ResponseRecorder {
		rr := httptest.NewRecorder()
		handleG6Post(rr, httptest.NewRequest("POST", "/api/g6fwd", strings.NewReader(body)))
		return rr
	}
	locked := []string{
		`{"action":"create","ports":"443","local6":"2001:db8:1::10"}`,
		`{"action":"import","bundle":"hg6_x"}`,
		`{"action":"start","id":3}`,
		`{"action":"edit","id":3,"mtu":1400}`,
		`{"action":"test","id":3}`,
	}
	t.Run("locked without a license", func(t *testing.T) {
		setTestLicense(t, nil)
		calls := g6Sandbox(t)
		l := g6TestLink()
		l.Enabled, l.State = true, "up"
		_ = g6Put(l)
		for _, b := range locked {
			if rr := post(b); rr.Code != 403 || apiCode(t, rr) != "E-LIC-01" {
				t.Errorf("%s: %d %s", b, rr.Code, rr.Body.String())
			}
		}
		if got, _ := g6Get(3); got.MTU != 1380 {
			t.Fatal("an edit went through without a license")
		}
		// stop and remove are free (here on the foreign side, which takes
		// only itself down, with no job and no call to the other server)
		f := g6Mirror(g6TestLink())
		f.ID, f.Enabled, f.State = 4, true, "up"
		_ = g6Put(f)
		if rr := post(`{"action":"stop","id":4}`); rr.Code != 200 {
			t.Fatalf("stop without a license: %d %s", rr.Code, rr.Body.String())
		}
		if rr := post(`{"action":"remove","id":4}`); rr.Code != 200 {
			t.Fatalf("remove without a license: %d %s", rr.Code, rr.Body.String())
		}
		if _, ok := g6Get(4); ok {
			t.Fatal("the link was not removed")
		}
		if !strings.Contains(strings.Join(*calls, "\n"), "disable --now hashem-g6fwd-4") {
			t.Fatalf("not taken down: %v", *calls)
		}
		// the swap onto a link is locked too; going back is not (tested in
		// startSwapOn: a carried tunnel never reaches the gate)
		rr := httptest.NewRecorder()
		startSwapOn(rr, httptest.NewRequest("POST", "/api/tunnel/swap", nil), swapTunnel{ID: 7}, carrierChoice{Engine: "g6fwd", Transport: "ip6gre"}, false)
		if apiCode(t, rr) != "E-LIC-01" {
			t.Fatalf("swap onto IPv6 GRE Forward: %d %s", rr.Code, rr.Body.String())
		}
	})
	t.Run("the foreign server needs a license for a new link", func(t *testing.T) {
		setTestLicense(t, nil)
		g6Sandbox(t)
		oldPeer := loadPeerConfig()
		defer func() { _ = savePeerConfig(oldPeer) }()
		_ = savePeerConfig(PeerConfig{Role: "worker", PeerSecret: strings.Repeat("h", 32)})
		g6HasAddr6 = func(string) bool { return true }
		body, _ := json.Marshal(g6ApplyRequest{Link: g6TestLink()})
		mux := http.NewServeMux()
		mountG6PeerRoutes(mux)
		req := httptest.NewRequest("POST", peerRoutePrefix+"/api/peer/g6fwd/apply", strings.NewReader(string(body)))
		req.Header.Set("X-Peer-Secret", strings.Repeat("h", 32))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != 403 || apiCode(t, rec) != "E-LIC-01" {
			t.Fatalf("new link without a license: %d %s", rec.Code, rec.Body)
		}
		if len(loadG6().Links) != 0 {
			t.Fatal("a link was saved")
		}
		// a link made while licensed is applied again without one
		m := g6Mirror(g6TestLink())
		m.ID = 1
		_ = g6Put(m)
		req = httptest.NewRequest("POST", peerRoutePrefix+"/api/peer/g6fwd/apply", strings.NewReader(string(body)))
		req.Header.Set("X-Peer-Secret", strings.Repeat("a", 32))
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != 200 {
			t.Fatalf("re-apply of a link already made: %d %s", rec.Code, rec.Body)
		}
	})
	t.Run("open with a Pro key", func(t *testing.T) {
		withPro(t)
		g6Sandbox(t)
		for _, b := range locked {
			if rr := post(b); apiCode(t, rr) == "E-LIC-01" {
				t.Errorf("%s: still locked: %s", b, rr.Body.String())
			}
		}
	})
}

// A bundle link whose foreign server never said hello: the admin can give
// it the foreign IPv6 by hand, and only while it is stopped.
func TestG6EditRemote6(t *testing.T) {
	withPro(t)
	g6Sandbox(t)
	l := g6TestLink()
	l.Remote6, l.State, l.Enabled = "", "waiting", false
	_ = g6Put(l)
	// an edit that leaves it out keeps it waiting (and is saved)
	if err := g6Edit(&l, g6PostRequest{MTU: 1400}); err != nil {
		t.Fatalf("edit of a waiting link: %v", err)
	}
	if err := g6Edit(&l, g6PostRequest{Remote6: "not-an-ip"}); err == nil {
		t.Fatal("a bad IPv6 was taken")
	}
	if err := g6Edit(&l, g6PostRequest{Remote6: tF6}); err != nil {
		t.Fatal(err)
	}
	if got, _ := g6Get(3); got.Remote6 != tF6 || got.MTU != 1400 {
		t.Fatalf("link = %+v", got)
	}
	l.Enabled = true
	if err := g6Edit(&l, g6PostRequest{Remote6: "2001:db8:2::99"}); err == nil {
		t.Fatal("the IPv6 of a running link changed")
	}
}

// The GRE key stays clear of this server's keys and the other server's.
func TestG6FreeKeyAvoidsPeer(t *testing.T) {
	g6Sandbox(t)
	first := g6FreeKey(1, g6Manual{})
	if k := g6FreeKey(1, g6Manual{}, first, first+1); k == first || k == first+1 || k < g6KeyMin || k > g6KeyMax {
		t.Fatalf("key %d (first %d)", k, first)
	}
	g6Cmd = func(name string, args ...string) (string, error) {
		if name == "ip" && len(args) > 5 && args[5] == "ip6gre" {
			return fmt.Sprintf("9: x@NONE: <> mtu 1380\\    ip6gre remote any local any key %d", first+2), nil
		}
		return "", nil
	}
	if k := g6FreeKey(1, g6Manual{}, first, first+1); k != first+3 {
		t.Fatalf("key %d, want %d", k, first+3)
	}
}
