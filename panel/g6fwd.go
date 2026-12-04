package main

// IPv6 GRE Forward ("g6fwd"): a tunnel type of its own for two servers whose
// IPv4 path is broken in a way ping does not show (the TCP handshake passes,
// then no data in either direction; UDP never passes) while IPv6 between them
// carries data.
//
// The two servers get an ip6gre device between their public IPv6 addresses
// with a key of its own (so it never collides with another GRE tunnel between
// the same two addresses) and a private /30 inside it:
//
//	Iran     users' TCP/UDP to the chosen ports of its public IPv4 are DNAT'd to
//	         the foreign inner address; the MSS of TCP is clamped to the
//	         tunnel. A UDP port with "NAT back" is also masqueraded: the
//	         foreign service then sees the Iran inner address, and a service
//	         listening on 0.0.0.0 answers into the tunnel.
//	foreign  a routing table and an ip rule send every packet from its inner
//	         address back into the tunnel, so the service sees the user's real
//	         IP and its replies return the way they came.
//
// Each link is one systemd oneshot unit (hashem-g6fwd-N) running up.sh and
// down.sh, which this file writes. The scripts carry everything, so a link
// comes back after a reboot without the panel. The panel adds and removes
// only its own rules (comment "hashem-g6fwd-N", nft table hashem_g6fN) and
// never flushes a firewall.
//
// A link is a tunnel of its own (Tunnel == 0) or carries an existing tunnel's
// ports after a carrier swap (Tunnel == that tunnel's ID + 1, see g6fwd_swap.go):
// the tunnel's engine keeps running, the DNAT takes new connections first,
// so going back only takes the link away.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	g6DefaultMTU   = 1380
	g6MinMTU       = 1280
	g6MaxMTU       = 1452 // 1500 - 40 (IPv6) - 8 (GRE with key)
	g6MaxLinks     = 64
	g6MaxPorts     = 200
	g6TableBase    = 27900 // routing table and ip rule priority: base + link ID
	g6KeyMin       = 30000
	g6KeyMax       = 60000
	g6ConfirmAfter = 90 * time.Second // a side that is not confirmed by then takes itself down
)

// Paths are vars so tests point them at temp dirs.
var (
	g6UnitDir     = "/etc/systemd/system"
	g6SysctlConf  = "/etc/sysctl.d/99-hashem-g6fwd.conf"
	g6ManualPaths = struct{ Unit, Script string }{"/etc/systemd/system/pdtun.service", "/usr/local/sbin/pdtun.sh"}
)

// g6Port is one forwarded port.
type g6Port struct {
	Port  int    `json:"port"`
	To    int    `json:"to,omitempty"` // the port on the foreign server (0: the same)
	Proto string `json:"proto"`        // tcp | udp | both
	// NATBack (UDP only): masquerade on the Iran side, so the foreign service
	// sees the Iran inner address and answers into the tunnel even when it
	// listens on 0.0.0.0. Without it such a service answers from its public
	// IP and the reply is lost.
	NATBack bool `json:"nat_back,omitempty"`
}

func (p g6Port) tcp() bool { return p.Proto == "tcp" || p.Proto == "both" }

// dst is the port the traffic arrives on at the foreign server.
func (p g6Port) dst() int {
	if p.To > 0 {
		return p.To
	}
	return p.Port
}
func (p g6Port) udp() bool { return p.Proto == "udp" || p.Proto == "both" }

// g6Link is one IPv6 GRE Forward link, as this server sees it.
type g6Link struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Role string `json:"role"` // iran | foreign
	// Tunnel is 0 for a tunnel of its own, or (tunnel ID + 1) when the link
	// carries an existing tunnel's ports after a carrier swap.
	Tunnel int `json:"tunnel,omitempty"`

	Local6  string `json:"local6"`
	Remote6 string `json:"remote6"`
	// Local4 is the Iran server's public IPv4 the DNAT matches (empty: every
	// local address, for a server behind 1:1 NAT); Remote4 the other server's
	// IPv4, only to tell the admin which server it is.
	Local4  string `json:"local4,omitempty"`
	Remote4 string `json:"remote4,omitempty"`

	Key       int      `json:"key"`
	IranIn    string   `json:"iran_in"`    // inner address of the Iran side (/30)
	ForeignIn string   `json:"foreign_in"` // inner address of the foreign side
	MTU       int      `json:"mtu"`
	Ports     []g6Port `json:"ports,omitempty"`
	// FRP: the ports go through FRP with TLS inside the link (frps on the
	// Iran side's inner address, port FRPPort) instead of kernel DNAT, so
	// nothing readable crosses the border. See g6fwd_frp.go.
	FRP     bool `json:"frp,omitempty"`
	FRPPort int  `json:"frp_port,omitempty"`
	// FRPNoMux: each user connection gets a TCP connection of its own
	// through the link (FRP's tcpMux off, a warm pool). Set at Start when the
	// foreign panel can run it too: both sides must agree, or FRP cannot log
	// in. See g6FRPConfig.
	FRPNoMux bool `json:"frp_nomux,omitempty"`

	// Token authenticates the two panels to each other for this link and
	// names it in their calls; each side numbers its links itself (PeerID is
	// the other side's number, its device is h6f<PeerID> there).
	Token  string `json:"token,omitempty"`
	PeerID int    `json:"peer_id,omitempty"`
	// PeerPort/PeerBase: where the other panel answers (learned).
	PeerPort int    `json:"peer_port,omitempty"`
	PeerBase string `json:"peer_base,omitempty"`

	Enabled   bool   `json:"enabled"`
	State     string `json:"state"` // new | pending | up | down | failed
	LastError string `json:"last_error,omitempty"`
	UpdatedAt string `json:"updated_at,omitempty"`
	// ConfirmBy: the other side must confirm the link before this time
	// (RFC 3339), or this side takes it down again.
	ConfirmBy string `json:"confirm_by,omitempty"`
}

func (l g6Link) dev() string      { return "h6f" + strconv.Itoa(l.ID) }
func (l g6Link) nftTable() string { return "hashem_g6f" + strconv.Itoa(l.ID) }
func (l g6Link) table() int       { return g6TableBase + l.ID }
func (l g6Link) unit() string     { return "hashem-g6fwd-" + strconv.Itoa(l.ID) }
func (l g6Link) tag() string      { return "hashem-g6fwd-" + strconv.Itoa(l.ID) }
func (l g6Link) dir() string      { return filepath.Join(configDir, "g6fwd", strconv.Itoa(l.ID)) }
func (l g6Link) mss() int         { return l.MTU - 40 }
func (l g6Link) iran() bool       { return l.Role == "iran" }

// localIn / remoteIn are the inner addresses of this side and the other.
func (l g6Link) localIn() string {
	if l.iran() {
		return l.IranIn
	}
	return l.ForeignIn
}

func (l g6Link) remoteIn() string {
	if l.iran() {
		return l.ForeignIn
	}
	return l.IranIn
}

// tunnelID is the tunnel this link carries (ok=false: a tunnel of its own).
func (l g6Link) tunnelID() (int, bool) { return l.Tunnel - 1, l.Tunnel > 0 }

type g6State struct {
	Links []g6Link `json:"links"`
}

var g6Mu sync.Mutex

func g6StatePath() string { return filepath.Join(configDir, "g6fwd.json") }

func loadG6() g6State {
	var s g6State
	data, err := os.ReadFile(g6StatePath())
	if err != nil {
		return s
	}
	_ = json.Unmarshal(data, &s)
	return s
}

func saveG6(s g6State) error {
	sort.Slice(s.Links, func(i, j int) bool { return s.Links[i].ID < s.Links[j].ID })
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(configDir, 0700); err != nil {
		return err
	}
	tmp := g6StatePath() + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, g6StatePath())
}

func g6Get(id int) (g6Link, bool) {
	g6Mu.Lock()
	defer g6Mu.Unlock()
	for _, l := range loadG6().Links {
		if l.ID == id {
			return l, true
		}
	}
	return g6Link{}, false
}

// g6Put stores l (adds it, or replaces the link with its ID).
func g6Put(l g6Link) error {
	g6Mu.Lock()
	defer g6Mu.Unlock()
	s := loadG6()
	l.UpdatedAt = time.Now().Format(time.RFC3339)
	for i := range s.Links {
		if s.Links[i].ID == l.ID {
			s.Links[i] = l
			return saveG6(s)
		}
	}
	s.Links = append(s.Links, l)
	return saveG6(s)
}

func g6Update(id int, fn func(l *g6Link)) (g6Link, error) {
	g6Mu.Lock()
	defer g6Mu.Unlock()
	s := loadG6()
	for i := range s.Links {
		if s.Links[i].ID == id {
			fn(&s.Links[i])
			s.Links[i].UpdatedAt = time.Now().Format(time.RFC3339)
			return s.Links[i], saveG6(s)
		}
	}
	return g6Link{}, fmt.Errorf("IPv6 GRE Forward link %d not found", id)
}

func g6Delete(id int) error {
	g6Mu.Lock()
	defer g6Mu.Unlock()
	s := loadG6()
	out := s.Links[:0]
	for _, l := range s.Links {
		if l.ID != id {
			out = append(out, l)
		}
	}
	s.Links = out
	return saveG6(s)
}

// g6ByToken is the link whose token is tok.
func g6ByToken(tok string) (g6Link, bool) {
	if tok == "" {
		return g6Link{}, false
	}
	for _, l := range loadG6().Links {
		if l.Token != "" && ConstantTimeCompare(l.Token, tok) {
			return l, true
		}
	}
	return g6Link{}, false
}

// g6ForTunnel is the link that carries tunnel id after a swap.
func g6ForTunnel(id int) (g6Link, bool) {
	for _, l := range loadG6().Links {
		if t, ok := l.tunnelID(); ok && t == id {
			return l, true
		}
	}
	return g6Link{}, false
}

// g6Carries: tunnel id has an enabled IPv6 GRE Forward link carrying it.
func g6Carries(id int) bool {
	l, ok := g6ForTunnel(id)
	return ok && l.Enabled
}

// ---- validation ----

// g6CanonIP6 is s as a canonical public IPv6 address, or an error.
func g6CanonIP6(s, what string) (string, error) {
	s = strings.Trim(strings.TrimSpace(s), "[]")
	ip := net.ParseIP(s)
	if ip == nil || ip.To4() != nil {
		return "", fmt.Errorf("%s %q is not an IPv6 address", what, s)
	}
	if !validPublicIP(ip.String(), 6) || ip.IsLinkLocalUnicast() || ip.IsLoopback() || ip.IsMulticast() || ip.IsUnspecified() {
		return "", fmt.Errorf("%s %s is not a public IPv6 address", what, ip)
	}
	return ip.String(), nil
}

func g6CanonIP4(s, what string, public bool) (string, error) {
	s = strings.TrimSpace(s)
	ip := net.ParseIP(s).To4()
	if ip == nil {
		return "", fmt.Errorf("%s %q is not an IPv4 address", what, s)
	}
	if public && !validPublicIP(ip.String(), 4) {
		return "", fmt.Errorf("%s %s is not a public IPv4 address", what, ip)
	}
	return ip.String(), nil
}

// validate checks every value that goes into a script or a command. Nothing
// reaches a shell unless it passed here: addresses are re-printed from their
// parsed form, numbers are numbers, names never go into a script.
func (l *g6Link) validate() error { return l.check(false) }

// check is validate; noRemote lets the other server's IPv6 be unknown yet
// (a link waiting for its bundle to be imported).
func (l *g6Link) check(noRemote bool) error {
	if l.ID < 1 || l.ID > 999 {
		return fmt.Errorf("bad link id %d", l.ID)
	}
	if l.Role != "iran" && l.Role != "foreign" {
		return fmt.Errorf("role must be iran or foreign")
	}
	l.Name = strings.TrimSpace(l.Name)
	if err := validLinkName(l.Name); err != nil { // the name never goes into a script
		return err
	}
	var err error
	if l.Local6, err = g6CanonIP6(l.Local6, "this server's IPv6"); err != nil {
		return err
	}
	if noRemote && l.Remote6 == "" {
		// learned later
	} else if l.Remote6, err = g6CanonIP6(l.Remote6, "the other server's IPv6"); err != nil {
		return err
	}
	if l.Local6 == l.Remote6 {
		return fmt.Errorf("both ends have the same IPv6 address %s", l.Local6)
	}
	if l.Local4 != "" {
		if l.Local4, err = g6CanonIP4(l.Local4, "this server's IPv4", false); err != nil {
			return err
		}
	}
	if l.Remote4 != "" {
		if l.Remote4, err = g6CanonIP4(l.Remote4, "the other server's IPv4", false); err != nil {
			return err
		}
	}
	if l.Key < 1 || l.Key > 1<<31 {
		return fmt.Errorf("bad GRE key %d", l.Key)
	}
	if l.IranIn, err = g6CanonIP4(l.IranIn, "the Iran inner address", false); err != nil {
		return err
	}
	if l.ForeignIn, err = g6CanonIP4(l.ForeignIn, "the foreign inner address", false); err != nil {
		return err
	}
	if !grePairOK(l.IranIn, l.ForeignIn) {
		return fmt.Errorf("the inner addresses %s and %s are not the two hosts of one /30", l.IranIn, l.ForeignIn)
	}
	if !net.ParseIP(l.IranIn).IsPrivate() {
		return fmt.Errorf("the inner addresses must be private (10/8, 172.16/12, 192.168/16)")
	}
	if l.MTU == 0 {
		l.MTU = g6DefaultMTU
	}
	if l.MTU < g6MinMTU || l.MTU > g6MaxMTU {
		return fmt.Errorf("MTU must be between %d and %d", g6MinMTU, g6MaxMTU)
	}
	if len(l.Ports) > g6MaxPorts {
		return fmt.Errorf("too many ports (%d at most)", g6MaxPorts)
	}
	seen := map[string]bool{}
	for i := range l.Ports {
		p := &l.Ports[i]
		p.Proto = strings.ToLower(strings.TrimSpace(p.Proto))
		if p.Proto == "" {
			p.Proto = "both"
		}
		if p.Proto != "tcp" && p.Proto != "udp" && p.Proto != "both" {
			return fmt.Errorf("port %d: protocol must be tcp, udp or both", p.Port)
		}
		if p.Port < 1 || p.Port > 65535 || p.To < 0 || p.To > 65535 {
			return fmt.Errorf("port %d is out of range", p.Port)
		}
		if p.To == p.Port {
			p.To = 0
		}
		if p.NATBack && !p.udp() {
			p.NATBack = false
		}
		for _, pr := range []string{"tcp", "udp"} {
			if (pr == "tcp" && p.tcp()) || (pr == "udp" && p.udp()) {
				k := pr + "/" + strconv.Itoa(p.Port)
				if seen[k] {
					return fmt.Errorf("port %s is listed twice", k)
				}
				seen[k] = true
			}
		}
	}
	if l.FRP {
		if l.FRPPort < 1 || l.FRPPort > 65535 {
			return fmt.Errorf("bad FRP port %d", l.FRPPort)
		}
		if seen["tcp/"+strconv.Itoa(l.FRPPort)] {
			return fmt.Errorf("port %d is FRP's own port inside the link", l.FRPPort)
		}
	} else if l.FRPPort != 0 {
		l.FRPPort = 0
	}
	if l.iran() && len(l.Ports) == 0 && l.Enabled {
		return fmt.Errorf("pick at least one port to forward")
	}
	if l.Token != "" && !g6TokenRe.MatchString(l.Token) {
		return fmt.Errorf("bad link token")
	}
	if l.PeerPort < 0 || l.PeerPort > 65535 {
		return fmt.Errorf("bad panel port %d", l.PeerPort)
	}
	if l.PeerBase != "" && !g6BaseRe.MatchString(l.PeerBase) {
		return fmt.Errorf("bad panel base path")
	}
	return nil
}

var (
	g6TokenRe = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)
	g6BaseRe  = regexp.MustCompile(`^/[A-Za-z0-9._~/-]{0,100}$`)
)

// parseG6Ports reads "443, 8443/tcp, 1050/udp+nat, 2000-2010/both".
// A port without a protocol is both TCP and UDP; "+nat" turns on NAT back.
func parseG6Ports(spec string) ([]g6Port, error) {
	var out []g6Port
	for _, f := range strings.FieldsFunc(spec, func(r rune) bool { return r == ',' || r == ' ' || r == ';' || r == '\n' || r == '\t' }) {
		f = strings.ToLower(f)
		num, proto, _ := strings.Cut(f, "/")
		to := 0
		if a, b, ok := strings.Cut(num, "="); ok {
			n, err := strconv.Atoi(b)
			if err != nil || n < 1 || n > 65535 || strings.Contains(a, "-") {
				return nil, fmt.Errorf("port %q: a mapping is one port to one port, like 8080=80", f)
			}
			num, to = a, n
		}
		nat := false
		if strings.HasSuffix(proto, "+nat") {
			nat, proto = true, strings.TrimSuffix(proto, "+nat")
		}
		if proto == "" {
			proto = "both"
		}
		if proto != "tcp" && proto != "udp" && proto != "both" {
			return nil, fmt.Errorf("port %q: protocol must be tcp, udp or both", f)
		}
		ports, err := parsePortList(num)
		if err != nil {
			return nil, err
		}
		for _, p := range ports {
			gp := g6Port{Port: p, Proto: proto, NATBack: nat && proto != "tcp"}
			if to != p {
				gp.To = to
			}
			out = append(out, gp)
		}
	}
	if len(out) > g6MaxPorts {
		return nil, fmt.Errorf("too many ports (%d at most)", g6MaxPorts)
	}
	return out, nil
}

// g6PortsSpec is the text form parseG6Ports reads.
func g6PortsSpec(ps []g6Port) string {
	var parts []string
	for _, p := range ps {
		s := strconv.Itoa(p.Port)
		if p.To > 0 {
			s += "=" + strconv.Itoa(p.To)
		}
		s += "/" + p.Proto
		if p.NATBack {
			s += "+nat"
		}
		parts = append(parts, s)
	}
	return strings.Join(parts, ", ")
}

// ---- what is already taken on this server ----

// g6Manual is a hand-made tunnel of the same kind (the admin's pdtun.sh).
// It is never changed by the panel; its resources only count as taken.
type g6Manual struct {
	Found  bool     `json:"found"`
	Unit   string   `json:"unit,omitempty"`
	Script string   `json:"script,omitempty"`
	Active bool     `json:"active"`
	Dev    string   `json:"dev,omitempty"`
	Key    int      `json:"key,omitempty"`
	Table  int      `json:"table,omitempty"`
	Nets   []string `json:"nets,omitempty"`
	Ports  []int    `json:"ports,omitempty"`
	NftTbl string   `json:"nft_table,omitempty"`
}

var g6KVRe = regexp.MustCompile(`^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=["']?([^"'#\s]*)`)

// parseG6ManualScript reads DEV, KEY, TBL, IR_IN, F_IN and PORTS of a
// pdtun-style script.
func parseG6ManualScript(text string) g6Manual {
	m := g6Manual{}
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		k := g6KVRe.FindStringSubmatch(sc.Text())
		if k == nil {
			continue
		}
		v := k[2]
		switch k[1] {
		case "DEV":
			if v != "" && !strings.Contains(v, "$") {
				m.Dev = v
			}
		case "KEY":
			m.Key, _ = strconv.Atoi(v)
		case "TBL":
			m.Table, _ = strconv.Atoi(v)
		case "IR_IN", "F_IN":
			if ip, _, _ := strings.Cut(v, "/"); net.ParseIP(ip) != nil {
				m.Nets = append(m.Nets, ip)
			}
		case "PORTS":
			if ps, err := parsePortList(v); err == nil {
				m.Ports = ps
			}
		}
	}
	return m
}

var g6NftPortRe = regexp.MustCompile(`dport\s+(?:\{([^}]*)\}|(\d+))`)

// nftDports are the ports a `nft list table` names after dport.
func nftDports(text string) []int {
	var out []int
	seen := map[int]bool{}
	for _, m := range g6NftPortRe.FindAllStringSubmatch(text, -1) {
		s := m[1] + m[2]
		for _, f := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' }) {
			if ps, err := parsePortList(f); err == nil {
				for _, p := range ps {
					if !seen[p] {
						seen[p] = true
						out = append(out, p)
					}
				}
			}
		}
	}
	sort.Ints(out)
	return out
}

// g6Cmd runs one host command (a var for tests).
var g6Cmd = func(name string, args ...string) (string, error) {
	out, err := runCmdTimeout(15*time.Second, name, args...)
	return string(out), err
}

// detectG6Manual looks for the admin's own pdtun service and what it holds.
func detectG6Manual() g6Manual {
	m := g6Manual{}
	if data, err := os.ReadFile(g6ManualPaths.Script); err == nil {
		m = parseG6ManualScript(string(data))
		m.Found, m.Script = true, g6ManualPaths.Script
	}
	if _, err := os.Stat(g6ManualPaths.Unit); err == nil {
		m.Found, m.Unit = true, g6ManualPaths.Unit
	}
	if m.Dev == "" {
		m.Dev = "pdtun"
	}
	if out, err := g6Cmd("ip", "-d", "link", "show", "dev", m.Dev); err == nil && strings.Contains(out, m.Dev) {
		m.Found, m.Active = true, true
		if k := g6KeyFromLink(out); k > 0 && m.Key == 0 {
			m.Key = k
		}
	}
	m.NftTbl = "pdtun"
	if out, err := g6Cmd("nft", "list", "table", "ip", "pdtun"); err == nil && strings.Contains(out, "table ip pdtun") {
		m.Found = true
		for _, p := range nftDports(out) {
			if !containsInt(m.Ports, p) {
				m.Ports = append(m.Ports, p)
			}
		}
	}
	if !m.Found {
		return g6Manual{}
	}
	if m.Unit != "" {
		m.Active = m.Active || engineServiceActive("pdtun")
	}
	sort.Ints(m.Ports)
	return m
}

func containsInt(xs []int, x int) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

var g6KeyRe = regexp.MustCompile(`\b[io]?key ([0-9.]+)`)

// g6KeyFromLink reads the GRE key of `ip -d link show` ("key 4321" or the
// dotted "ikey 0.0.16.225").
func g6KeyFromLink(out string) int {
	m := g6KeyRe.FindStringSubmatch(out)
	if m == nil {
		return 0
	}
	if !strings.Contains(m[1], ".") {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	ip := net.ParseIP(m[1]).To4()
	if ip == nil {
		return 0
	}
	return int(ip[0])<<24 | int(ip[1])<<16 | int(ip[2])<<8 | int(ip[3])
}

// g6UsedKeys are the GRE keys of every GRE device on this server.
func g6UsedKeys() map[int]bool {
	used := map[int]bool{}
	for _, typ := range []string{"ip6gre", "gre", "ip6gretap", "gretap"} {
		out, err := g6Cmd("ip", "-d", "-o", "link", "show", "type", typ)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(out, "\n") {
			if k := g6KeyFromLink(line); k > 0 {
				used[k] = true
			}
		}
	}
	return used
}

// g6UsedNets are the inner addresses and networks a new /30 must stay out
// of: this server's networks, every tunnel's inner pair, the linked hubs'
// pairs, the other links and a manual tunnel.
func g6UsedNets(skipID int, man g6Manual) []string {
	used := greConnected()
	// the link's own device (still up when it is applied again) is no clash
	if own, ok := g6Get(skipID); ok && skipID > 0 && g6DevExists(own.dev()) {
		mine := map[string]bool{own.IranIn: true, own.ForeignIn: true}
		if _, n, err := net.ParseCIDR(own.IranIn + "/30"); err == nil {
			mine[n.String()] = true
		}
		kept := used[:0]
		for _, u := range used {
			if !mine[u] {
				kept = append(kept, u)
			}
		}
		used = kept
	}
	st := localStatus()
	used = append(used, st.Gre.Inner, st.GrePeer, defaultIranGRE)
	for _, p := range loadPeers() {
		used = append(used, p.LocalGre, p.PeerGre)
	}
	used = append(used, clusterGre()...)
	for _, l := range loadG6().Links {
		if l.ID != skipID {
			used = append(used, l.IranIn, l.ForeignIn)
		}
	}
	used = append(used, man.Nets...)
	out := used[:0]
	for _, u := range used {
		if strings.TrimSpace(u) != "" {
			out = append(out, u)
		}
	}
	return out
}

// g6FreePair is the first free /30 in 10.79.0.0/16 (Iran .1, foreign .2).
func g6FreePair(used []string) (string, string) {
	for k := 0; k < 256; k++ {
		for q := 0; q < 256; q += 4 {
			a := fmt.Sprintf("10.79.%d.%d", k, q+1)
			if greOverlap(a, used) == "" {
				return a, fmt.Sprintf("10.79.%d.%d", k, q+2)
			}
		}
	}
	return "", ""
}

// g6FreeKey picks a GRE key nothing on this server (or the manual tunnel)
// uses, nor the other server (also: its keys), derived from the link ID so
// both sides usually agree on it. 0 when every key is taken.
func g6FreeKey(id int, man g6Manual, also ...int) int {
	used := g6UsedKeys()
	if man.Key > 0 {
		used[man.Key] = true
	}
	for _, k := range also {
		used[k] = true
	}
	for _, l := range loadG6().Links {
		if l.ID != id {
			used[l.Key] = true
		}
	}
	k := g6KeyMin + id*97%(g6KeyMax-g6KeyMin)
	for n := 0; n <= g6KeyMax-g6KeyMin; n++ {
		if !used[k] {
			return k
		}
		if k++; k > g6KeyMax {
			k = g6KeyMin
		}
	}
	return 0
}

// g6NextID is the lowest link ID neither this server nor the other uses.
func g6NextID(alsoUsed []int) int {
	used := map[int]bool{}
	for _, l := range loadG6().Links {
		used[l.ID] = true
	}
	for _, id := range alsoUsed {
		used[id] = true
	}
	for id := 1; id <= 999; id++ {
		if !used[id] && !g6DevExists("h6f"+strconv.Itoa(id)) {
			return id
		}
	}
	return 0
}

var g6DevExists = func(dev string) bool {
	_, err := net.InterfaceByName(dev)
	return err == nil
}

// g6SSHPorts are the ports sshd listens on (22 always counts).
func g6SSHPorts() []int {
	ports := []int{22}
	if out, err := g6Cmd("sshd", "-T"); err == nil {
		for _, line := range strings.Split(out, "\n") {
			if f := strings.Fields(line); len(f) == 2 && f[0] == "port" {
				if p, err := strconv.Atoi(f[1]); err == nil && !containsInt(ports, p) {
					ports = append(ports, p)
				}
			}
		}
	}
	if data, err := os.ReadFile("/etc/ssh/sshd_config"); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			if f := strings.Fields(line); len(f) == 2 && strings.EqualFold(f[0], "port") {
				if p, err := strconv.Atoi(f[1]); err == nil && !containsInt(ports, p) {
					ports = append(ports, p)
				}
			}
		}
	}
	return ports
}

// g6Reserved are ports a link may never forward: SSH and the panel.
func g6Reserved() map[int]string {
	r := map[int]string{}
	for _, p := range g6SSHPorts() {
		r[p] = "SSH"
	}
	if cfg.Port > 0 {
		r[cfg.Port] = "the panel"
	}
	if tlsHasCert() {
		if p := effectiveTLSPort(); p > 0 {
			r[p] = "the panel's HTTPS"
		}
	}
	return r
}

// g6Listener is one listening socket with its local address.
type g6Listener struct {
	Proto, Addr string
	Port        int
	Proc        string
}

var g6ListenersFn = func() []g6Listener {
	out, err := runCmdTimeoutOut(5*time.Second, "ss", "-Htulnp")
	if err != nil {
		return nil
	}
	return parseG6Listeners(string(out))
}

func parseG6Listeners(out string) []g6Listener {
	var ls []g6Listener
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) < 5 || (f[0] != "tcp" && f[0] != "udp") {
			continue
		}
		host, port, err := net.SplitHostPort(f[4])
		if err != nil {
			continue
		}
		p, err := strconv.Atoi(port)
		if err != nil {
			continue
		}
		host = strings.Trim(host, "[]")
		if i := strings.IndexByte(host, '%'); i >= 0 {
			host = host[:i] // "0.0.0.0%eth0"
		}
		l := g6Listener{Proto: f[0], Addr: host, Port: p}
		if m := ssUsersRe.FindStringSubmatch(line); m != nil {
			l.Proc = m[1]
		}
		ls = append(ls, l)
	}
	return ls
}

// g6CheckPorts refuses ports this server must keep: SSH, the panel, a port
// another Hashem config or another link takes, the manual tunnel's, or one a
// program listens on. A link that carries tunnel id after a swap may take
// that tunnel's own ports (its engine listens on them).
func g6CheckPorts(l g6Link, man g6Manual) error {
	res := g6Reserved()
	claims := hashemPortClaims()
	tid, swap := l.tunnelID()
	skip := func(c portClaim) bool {
		return (c.Kind == claimG6 && c.Ref == l.ID) || (swap && c.Kind == claimPeer && c.Ref == tid)
	}
	var listen []g6Listener
	if !swap {
		listen = g6ListenersFn()
	}
	// a running encrypted link's frps holds its own ports
	ownFRP := l.FRP && engineServiceActive(l.frpUnit())
	for _, p := range l.Ports {
		if why, ok := res[p.Port]; ok {
			return fmt.Errorf("port %d is %s on this server and is never forwarded", p.Port, why)
		}
		if containsInt(man.Ports, p.Port) {
			return fmt.Errorf("port %d is forwarded by the manual tunnel (%s)", p.Port, firstNonEmpty(man.Script, man.Unit, man.Dev))
		}
		for _, pr := range []string{"tcp", "udp"} {
			if !((pr == "tcp" && p.tcp()) || (pr == "udp" && p.udp())) {
				continue
			}
			if who := claimOwner(claims, pr, p.Port, skip); who != "" {
				return fmt.Errorf("port %d/%s is already used by %s", p.Port, pr, who)
			}
			for _, s := range listen {
				if s.Proto == pr && s.Port == p.Port && !(ownFRP && s.Proc == "frps") {
					who := s.Proc
					if who == "" {
						who = "a program"
					}
					return fmt.Errorf("port %d/%s is already in use on this server by %s", p.Port, pr, who)
				}
			}
		}
	}
	return nil
}

func firstNonEmpty(xs ...string) string {
	for _, x := range xs {
		if x != "" {
			return x
		}
	}
	return ""
}

// g6ForeignWarnings names the forwarded ports no service listens on here (the
// foreign side), where the DNAT'd traffic would arrive: the inner address,
// 0.0.0.0 or [::]. A service on 127.0.0.1 only is not reached either.
func g6ForeignWarnings(l g6Link) []string {
	ls := g6ListenersFn()
	if ls == nil {
		return nil
	}
	var warn []string
	for _, p := range l.Ports {
		for _, pr := range []string{"tcp", "udp"} {
			if !((pr == "tcp" && p.tcp()) || (pr == "udp" && p.udp())) {
				continue
			}
			ok, localOnly := false, false
			for _, s := range ls {
				if s.Proto != pr || s.Port != p.dst() {
					continue
				}
				switch {
				case s.Addr == "0.0.0.0" || s.Addr == "::" || s.Addr == "*":
					ok = true
				case l.FRP && (s.Addr == "127.0.0.1" || s.Addr == "::1"):
					ok = true // frpc dials 127.0.0.1
				case !l.FRP && s.Addr == l.ForeignIn:
					ok = true
				case strings.HasPrefix(s.Addr, "127.") || s.Addr == "::1":
					localOnly = true
				}
			}
			switch {
			case ok:
			case localOnly && l.FRP:
				warn = append(warn, fmt.Sprintf("%d/%s: the service listens on %s only; FRP reaches it on 127.0.0.1, so make it listen there or on 0.0.0.0", p.dst(), pr, "another loopback address"))
			case localOnly:
				warn = append(warn, fmt.Sprintf("%d/%s: the service listens on 127.0.0.1 only, so forwarded users do not reach it; make it listen on 0.0.0.0 or %s", p.dst(), pr, l.ForeignIn))
			default:
				warn = append(warn, fmt.Sprintf("%d/%s: nothing listens on this port on the foreign server", p.dst(), pr))
			}
		}
	}
	return warn
}
