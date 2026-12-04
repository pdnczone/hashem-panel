package main

import (
	"errors"
	"os"
	"strings"
	"testing"
)

func g6FRPLink() g6Link {
	l := g6TestLink()
	l.FRP, l.FRPPort = true, 7403
	return l
}

func TestG6FRPConfigIran(t *testing.T) {
	l := g6FRPLink()
	c := g6FRPConfig(l)
	for _, want := range []string{
		`bindAddr = "10.79.0.1"`, // the inner address only: never the internet
		`bindPort = 7403`,
		`proxyBindAddr = "203.0.113.10"`,
		`transport.tls.force = true`,
		`auth.token = "` + l.frpToken() + `"`,
		`{ single = 443 }`, `{ single = 1050 }`, `{ single = 2083 }`,
	} {
		if !strings.Contains(c, want) {
			t.Errorf("frps config lacks %q:\n%s", want, c)
		}
	}
	if strings.Contains(c, l.Token) {
		t.Fatal("the link token itself must not be in the FRP file")
	}
	l.Local4 = ""
	if !strings.Contains(g6FRPConfig(l), `proxyBindAddr = "0.0.0.0"`) {
		t.Fatal("behind 1:1 NAT frps must take the ports on every address")
	}
}

func TestG6FRPConfigForeign(t *testing.T) {
	l := g6Mirror(g6FRPLink())
	l.ID = 9
	l.Ports = append(l.Ports, g6Port{Port: 8080, To: 80, Proto: "tcp"})
	c := g6FRPConfig(l)
	for _, want := range []string{
		`serverAddr = "10.79.0.1"`, `serverPort = 7403`, `transport.tls.enable = true`,
		"name = \"g6-tcp-443\"\ntype = \"tcp\"\nlocalIP = \"127.0.0.1\"\nlocalPort = 443\nremotePort = 443",
		"name = \"g6-udp-1050\"\ntype = \"udp\"",
		"name = \"g6-tcp-2083\"", "name = \"g6-udp-2083\"",
		"localPort = 80\nremotePort = 8080",
	} {
		if !strings.Contains(c, want) {
			t.Errorf("frpc config lacks %q:\n%s", want, c)
		}
	}
	if strings.Contains(c, "g6-udp-443") {
		t.Fatal("a TCP-only port got a UDP proxy")
	}
	if g6Mirror(g6FRPLink()).frpToken() != g6FRPLink().frpToken() {
		t.Fatal("both sides must derive the same FRP token")
	}
}

func TestG6FRPNoKernelForwarding(t *testing.T) {
	r := g6NftRules(g6FRPLink())
	if strings.Contains(r, "dnat") || strings.Contains(r, "masquerade") {
		t.Fatalf("an encrypted link must not forward in the kernel:\n%s", r)
	}
	if !strings.Contains(r, "maxseg size set") {
		t.Fatal("the MSS clamp must stay")
	}
	fw := strings.Join(g6FirewallCmds(g6FRPLink(), true), "\n")
	for _, want := range []string{"INPUT -p tcp --dport 443", "INPUT -p udp --dport 1050", "INPUT -p tcp --dport 2083", "INPUT -p udp --dport 2083"} {
		if !strings.Contains(fw, want) {
			t.Errorf("firewall lacks %q", want)
		}
	}
	if strings.Contains(fw, "INPUT -p udp --dport 443") {
		t.Fatal("UDP opened for a TCP-only port")
	}
	if strings.Contains(strings.Join(g6FirewallCmds(g6TestLink(), true), "\n"), "--dport") {
		t.Fatal("a plain link opens no INPUT ports")
	}
}

func TestG6FRPValidate(t *testing.T) {
	l := g6FRPLink()
	l.FRPPort = 443
	if err := l.validate(); err == nil {
		t.Fatal("FRP's port may not be a user port")
	}
	l.FRPPort = 0
	if err := l.validate(); err == nil {
		t.Fatal("FRP needs a port")
	}
	g6Sandbox(t)
	l = g6FRPLink()
	l.FRPPort = 0
	if err := g6UseFRP(&l, true); err != nil || l.FRPPort != g6FRPPortBase+l.ID {
		t.Fatalf("port = %d, %v", l.FRPPort, err)
	}
	l.Ports = append(l.Ports, g6Port{Port: g6FRPPortBase + l.ID, Proto: "tcp"})
	if err := g6UseFRP(&l, true); err != nil || l.FRPPort == g6FRPPortBase+l.ID {
		t.Fatalf("FRP kept a port that became a user port: %d %v", l.FRPPort, err)
	}
	if err := g6UseFRP(&l, false); err != nil || l.FRP || l.FRPPort != 0 {
		t.Fatalf("off: %+v %v", l, err)
	}
}

func withFRPReady(t *testing.T, ok bool) {
	old, oldWait, oldPrep := g6FRPReady, g6WaitFRP, g6PrepFRPBin
	g6FRPReady = func() bool { return ok }
	g6WaitFRP = func(g6Link) error { return nil }
	g6PrepFRPBin = func(g6Link) error { return nil }
	t.Cleanup(func() { g6FRPReady, g6WaitFRP, g6PrepFRPBin = old, oldWait, oldPrep })
}

func TestG6FRPUpAndDown(t *testing.T) {
	calls := g6Sandbox(t)
	withFRPReady(t, true)
	l := g6FRPLink()
	if err := g6Up(l); err != nil {
		t.Fatal(err)
	}
	all := strings.Join(*calls, "\n")
	if !strings.Contains(all, "systemctl restart hashem-g6frps-3") || !strings.Contains(all, "systemctl enable hashem-g6frps-3") {
		t.Fatalf("frps was not started: %v", *calls)
	}
	if st, err := os.Stat(l.frpConf()); err != nil || st.Mode().Perm() != 0600 {
		t.Fatalf("the FRP file must be root-only: %v %v", st, err)
	}
	unit, _ := os.ReadFile(g6FRPUnitPath(l))
	if !strings.Contains(string(unit), "BindsTo=hashem-g6fwd-3.service") {
		t.Fatalf("unit:\n%s", unit)
	}
	*calls = nil
	if err := g6Down(l, true); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(*calls, "\n"), "systemctl disable --now hashem-g6frps-3") {
		t.Fatalf("frps was not stopped: %v", *calls)
	}
	if _, err := os.Stat(g6FRPUnitPath(l)); err == nil {
		t.Fatal("the FRP unit was left behind")
	}
}

func TestG6FRPNotInstalled(t *testing.T) {
	g6Sandbox(t)
	withFRPReady(t, false)
	if err := g6Up(g6FRPLink()); err == nil || !strings.Contains(err.Error(), "hashem update") {
		t.Fatalf("err = %v", err)
	}
}

func TestG6FRPActivateNeedsForeignFRP(t *testing.T) {
	g6Sandbox(t)
	withFRPReady(t, true)
	f := &g6Fake{pingOK: true, tunnelOK: true}
	g6StubNet(t, f)
	l := newG6IranLink(t)
	if err := g6UseFRP(&l, true); err != nil {
		t.Fatal(err)
	}
	_ = g6Put(l)
	if _, err := g6Activate(l, f.via, &g6Job{}); err == nil || !strings.Contains(err.Error(), "cannot run FRP") {
		t.Fatalf("an old foreign panel must stop the start: %v", err)
	}
	if f.saw("/apply") {
		t.Fatal("the foreign side was changed before the check")
	}
	f.features = []string{g6FeatureFRP}
	j := &g6Job{}
	got, err := g6Activate(l, f.via, j)
	if err != nil {
		t.Fatalf("activate: %v (%+v)", err, j.Steps)
	}
	if !got.FRP || got.State != "up" {
		t.Fatalf("link = %+v", got)
	}
	for _, s := range j.Steps {
		if s.Key == "verify" && !strings.Contains(s.Detail, "FRP") {
			t.Fatalf("verify did not check FRP: %+v", s)
		}
	}
	// a foreign panel that only knows tcpMux keeps it on both sides
	if got.FRPNoMux || !f.saw("/apply") {
		t.Fatalf("an older foreign panel got no tcpMux: %+v", got)
	}
	// one that writes FRP without it gets a connection per user connection
	f.features = []string{g6FeatureFRP, g6FeatureFRPNoMux}
	if got, err = g6Activate(l, f.via, &g6Job{}); err != nil || !got.FRPNoMux {
		t.Fatalf("no-mux not taken: %v %+v", err, got)
	}
}

// tcpMux puts every user connection into one TCP connection through the
// link, which a lossy border holds to one connection's speed: without it
// both sides turn it off together, and frpc keeps a warm pool.
func TestG6FRPNoMuxConfig(t *testing.T) {
	g6Sandbox(t)
	l := g6FRPLink()
	for _, side := range []g6Link{l, g6Mirror(l)} {
		c := g6FRPConfig(side)
		if strings.Contains(c, "tcpMux") {
			t.Fatalf("an older link keeps FRP's default:\n%s", c)
		}
	}
	if c := g6FRPConfig(g6Mirror(l)); !strings.Contains(c, "transport.poolCount = 5") {
		t.Fatalf("frpc pool:\n%s", c)
	}
	l.FRPNoMux = true
	for _, side := range []g6Link{l, g6Mirror(l)} {
		if c := g6FRPConfig(side); !strings.Contains(c, "transport.tcpMux = false\n") {
			t.Fatalf("%s side keeps tcpMux:\n%s", side.Role, c)
		}
	}
	if c := g6FRPConfig(g6Mirror(l)); !strings.Contains(c, "transport.poolCount = 20") {
		t.Fatalf("frpc pool:\n%s", c)
	}
}

func TestG6FRPActivateRollsBackWhenFRPDoesNotConnect(t *testing.T) {
	g6Sandbox(t)
	withFRPReady(t, true)
	g6WaitFRP = func(g6Link) error { return errors.New("frpc did not log in") }
	f := &g6Fake{pingOK: true, tunnelOK: true, features: []string{g6FeatureFRP}}
	g6StubNet(t, f)
	l := newG6IranLink(t)
	_ = g6UseFRP(&l, true)
	_ = g6Put(l)
	if _, err := g6Activate(l, f.via, &g6Job{}); err == nil {
		t.Fatal("want a rollback")
	}
	if !f.saw("/down") && !f.saw("/remove") {
		t.Fatalf("the foreign side was not taken down: %v", f.calls)
	}
}

func TestG6FRPEditOnlyWhenStopped(t *testing.T) {
	g6Sandbox(t)
	l := newG6IranLink(t)
	on := true
	l.Enabled = true
	if err := g6Edit(&l, g6PostRequest{FRP: &on}); err == nil {
		t.Fatal("turning FRP on must need a stopped link")
	}
	l.Enabled = false
	if err := g6Edit(&l, g6PostRequest{FRP: &on}); err != nil || !l.FRP || l.FRPPort == 0 {
		t.Fatalf("edit: %v %+v", err, l)
	}
	saved, _ := g6Get(l.ID)
	if !saved.FRP {
		t.Fatal("not saved")
	}
}

// Starting a link again while the foreign side is still up re-applies it
// there: its own live device must not count as an overlap.
func TestG6UsedNetsSkipsOwnLiveDevice(t *testing.T) {
	g6Sandbox(t)
	old := procNetRoot
	procNetRoot = t.TempDir()
	t.Cleanup(func() { procNetRoot = old })
	route := "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\nh6f1\t00004F0A\t00000000\t0001\t0\t0\t0\tFCFFFFFF\t0\t0\t0\n"
	if err := os.WriteFile(procNetRoot+"/route", []byte(route), 0644); err != nil {
		t.Fatal(err)
	}
	l := g6Mirror(g6TestLink())
	l.ID = 1
	if err := g6Put(l); err != nil {
		t.Fatal(err)
	}
	g6DevExists = func(d string) bool { return d == "h6f1" }
	if why := greOverlap(l.ForeignIn, g6UsedNets(1, g6Manual{})); why != "" {
		t.Fatalf("the link's own device was taken for a clash: %s", why)
	}
	if why := greOverlap(l.ForeignIn, g6UsedNets(0, g6Manual{})); why == "" {
		t.Fatal("for another link the network is in use")
	}
}

// The link runs its own copy of frps, out of reach of hashem.sh's pkill of
// /usr/local/bin/frps, and takes a new one after an FRP upgrade.
func TestG6FRPOwnBinaryCopy(t *testing.T) {
	oldBin, oldRun := g6FRPBinDir, g6FRPRunDir
	g6FRPBinDir, g6FRPRunDir = t.TempDir(), t.TempDir()+"/run"
	t.Cleanup(func() { g6FRPBinDir, g6FRPRunDir = oldBin, oldRun })
	l := g6FRPLink()
	if err := g6PrepFRPBin(l); err == nil {
		t.Fatal("no FRP installed: want an error")
	}
	if err := os.WriteFile(g6FRPBinDir+"/frps", []byte("v1"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := g6PrepFRPBin(l); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(l.frpBin()); string(b) != "v1" || !strings.HasPrefix(l.frpBin(), g6FRPRunDir) {
		t.Fatalf("copy = %q at %s", b, l.frpBin())
	}
	if !strings.Contains(g6FRPUnitText(l), "ExecStart="+g6FRPRunDir+"/frps -c") {
		t.Fatal("the unit must run the copy")
	}
	if err := os.WriteFile(g6FRPBinDir+"/frps", []byte("v2-longer"), 0755); err != nil {
		t.Fatal(err)
	}
	_ = g6PrepFRPBin(l)
	if b, _ := os.ReadFile(l.frpBin()); string(b) != "v2-longer" {
		t.Fatalf("an upgraded FRP was not taken: %q", b)
	}
}
