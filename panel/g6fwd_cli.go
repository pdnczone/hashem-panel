package main

// gre-panel g6fwd: IPv6 GRE Forward from the terminal (hashem g6fwd and the
// terminal app call it).

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

func cliG6(args []string) int {
	if !cliStart() {
		return 1
	}
	usage := func() int {
		fmt.Fprintln(os.Stderr, "Usage: gre-panel g6fwd [status | check | import BUNDLE | start ID | stop ID | encrypt ID on|off]")
		return 2
	}
	sub := "status"
	if len(args) > 0 {
		sub, args = args[0], args[1:]
	}
	linkArg := func() (g6Link, bool) {
		if len(args) != 1 {
			usage()
			return g6Link{}, false
		}
		id, _ := strconv.Atoi(args[0])
		l, ok := g6Get(id)
		if !ok {
			fmt.Fprintf(os.Stderr, "No IPv6 GRE Forward link %s on this server.\n", args[0])
		}
		return l, ok
	}
	// making or starting a link is Pro (the panel's own rule); status,
	// check (the watchdog) and stop never are
	if (sub == "import" || sub == "start" || sub == "encrypt") && !hasPro(proG6Fwd) {
		fmt.Fprintln(os.Stderr, "[!] IPv6 GRE Forward is a Hashem Pro feature: activate a license (hashem license activate KEY). Machine: "+getMachineHash())
		return 1
	}
	switch sub {
	case "status":
		cliG6Status()
	case "check":
		// one line per link for the watchdog (hashem.sh watchdog_check)
		for _, l := range loadG6().Links {
			if !l.Enabled || l.State != "up" {
				continue
			}
			unit := "inactive"
			if engineServiceActive(l.unit()) {
				unit = "active"
			}
			ping := "fail"
			if ok, _ := g6Ping(l.dev(), l.remoteIn()); ok {
				ping = "ok"
			}
			fmt.Printf("G6 id=%d tunnel=%d role=%s unit=%s ping=%s peer=%s\n", l.ID, l.Tunnel, l.Role, unit, ping, l.remoteIn())
		}
	case "import":
		if len(args) != 1 {
			return usage()
		}
		l, warn, err := g6ImportBundle(args[0])
		if err != nil {
			fmt.Fprintln(os.Stderr, "[!] "+err.Error())
			return 1
		}
		fmt.Printf("[OK] Link %d is up on this side (device %s), waiting for the Iran server to confirm it.\n", l.ID, l.dev())
		for _, w := range warn {
			fmt.Println("  [!] " + w)
		}
	case "encrypt":
		// FRP with TLS inside the link on or off (the Iran side, stopped)
		if len(args) != 2 || (args[1] != "on" && args[1] != "off") {
			return usage()
		}
		on, word := args[1] == "on", args[1]
		args = args[:1]
		l, ok := linkArg()
		if !ok {
			return 1
		}
		if !l.iran() {
			fmt.Fprintln(os.Stderr, "[!] Turn encryption on or off on the link's Iran server.")
			return 1
		}
		if err := g6Edit(&l, g6PostRequest{FRP: &on}); err != nil {
			fmt.Fprintln(os.Stderr, "[!] "+err.Error())
			return 1
		}
		fmt.Printf("[OK] Link %d: encryption %s. Start it to apply on both servers (hashem g6fwd start %d).\n", l.ID, word, l.ID)
	case "stop":
		l, ok := linkArg()
		if !ok {
			return 1
		}
		g6TakeDown(l, false, "")
		fmt.Printf("[OK] Link %d is down on this server. Stop it on the other server too (its panel, or hashem g6fwd stop there).\n", l.ID)
	case "start":
		l, ok := linkArg()
		if !ok {
			return 1
		}
		if !l.iran() {
			l.Enabled, l.State, l.ConfirmBy = true, "up", ""
			err := g6Put(l)
			if err == nil {
				err = g6Up(l)
			}
			if err != nil {
				fmt.Fprintln(os.Stderr, "[!] "+err.Error())
				return 1
			}
			fmt.Printf("[OK] Link %d started on this server; the Iran server must be up too.\n", l.ID)
			return 0
		}
		j := &g6Job{ID: l.ID}
		_, err := g6Activate(l, g6ViaLink(l), j)
		for _, s := range j.Steps {
			fmt.Printf("  %-8s %-5s %s\n", s.Key, s.State, s.Detail)
		}
		for _, t := range j.Tests {
			res := "passes"
			if !t.OK {
				res = "fails: " + t.Error
			}
			fmt.Printf("  data %-6s %s %4d B  %s\n", t.Family, t.Proto, t.Size, res)
		}
		for _, w := range j.Warnings {
			fmt.Println("  [!] " + w)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "[!] "+err.Error())
			return 1
		}
		fmt.Printf("[OK] Link %d is up on both servers.\n", l.ID)
	default:
		return usage()
	}
	return 0
}

func cliG6Status() {
	if m := detectG6Manual(); m.Found {
		fmt.Printf("Manual tunnel found (never changed by the panel): %s\n", strings.Join(nonEmpty(m.Unit, m.Script, "device "+m.Dev,
			fmt.Sprintf("key %d", m.Key), fmt.Sprintf("table %d", m.Table), "ports "+joinInts(m.Ports)), " · "))
	}
	ls := loadG6().Links
	if len(ls) == 0 {
		fmt.Println("No IPv6 GRE Forward link on this server. Make one in the panel on the Iran server: Setup, engine IPv6 GRE + FRP.")
		return
	}
	for _, l := range ls {
		unit := "inactive"
		if engineServiceActive(l.unit()) {
			unit = "active"
		}
		carries := ""
		if t, ok := l.tunnelID(); ok {
			carries = fmt.Sprintf(" (carries tunnel %d)", t)
		}
		fmt.Printf("Link %d %q%s: %s side, %s, service %s\n", l.ID, l.Name, carries, l.Role, l.State, unit)
		fmt.Printf("  %s <-> %s  device %s key %d  inner %s <-> %s  MTU %d\n", l.Local6, l.Remote6, l.dev(), l.Key, l.IranIn, l.ForeignIn, l.MTU)
		if l.iran() {
			fmt.Printf("  ports: %s\n", g6PortsSpec(l.Ports))
		}
		if l.FRP {
			frp := "inactive"
			if engineServiceActive(l.frpUnit()) {
				frp = "active"
			}
			fmt.Printf("  encrypted: FRP with TLS inside the link (%s:%d), service %s %s\n", l.IranIn, l.FRPPort, l.frpUnit(), frp)
		}
		if l.LastError != "" {
			fmt.Printf("  last error: %s\n", l.LastError)
		}
	}
}

func nonEmpty(xs ...string) []string {
	var out []string
	for _, x := range xs {
		if x != "" && x != "device " && x != "key 0" && x != "table 0" && x != "ports " {
			out = append(out, x)
		}
	}
	return out
}

func joinInts(xs []int) string {
	var s []string
	for _, x := range xs {
		s = append(s, strconv.Itoa(x))
	}
	return strings.Join(s, ", ")
}
