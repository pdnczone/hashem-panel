package main

// IPv6 GRE + FRP: the size of frpc's warm pool on the foreign side, set by
// itself like the GRE + FRP tunnel's Auto Pool (hashem.sh autopool_tick),
// with the same rules and the same switch (Performance → Auto Pool; off: the
// pool typed there). Without tcpMux every user connection takes one ready
// connection from the pool and FRP opens a new one behind it, so a pool
// smaller than the connections that open at once makes users wait for a TCP
// and TLS handshake across the border; a larger one only costs idle sockets.
//
// Once a minute: more connections in use than the pool → ×1.5 at once;
// three quiet minutes with fewer → ×0.8. frpc only reads its pool at start,
// so a new size is applied by restarting it, and only while fewer than 30
// user connections are open and not within a minute of the last restart
// (the GRE + FRP tunnel's rule). frps (Iran) never restarts for it: its
// ceiling is set high enough once.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	g6PoolMin       = 20  // hashem.sh AUTOPOOL_MIN
	g6PoolMax       = 200 // hashem.sh AUTOPOOL_MAX
	g6PoolLowConns  = 30  // apply a new size only below this many user connections
	g6PoolDownQuiet = 3   // quiet minutes before the pool shrinks
	g6PoolMinFreeMB = 150 // below this much free RAM the pool never grows
	// g6FRPMaxPool is frps's ceiling (Iran): at least 1.5 × the largest pool
	g6FRPMaxPool = 300
)

var g6PoolCooldown = 60 * time.Second

// g6PoolState is the foreign side's Auto Pool state of one link (pool.json
// in the link's folder).
type g6PoolState struct {
	Pool        int    `json:"pool"`
	Quiet       int    `json:"quiet_ticks"`
	LastRestart int64  `json:"last_restart"`
	Active      int    `json:"active_conns"`
	Decision    string `json:"last_decision,omitempty"`
	Reason      string `json:"last_reason,omitempty"`
}

func g6PoolPath(l g6Link) string { return filepath.Join(l.dir(), "pool.json") }

func loadG6Pool(l g6Link) g6PoolState {
	var st g6PoolState
	if b, err := os.ReadFile(g6PoolPath(l)); err == nil {
		_ = json.Unmarshal(b, &st)
	}
	return st
}

func saveG6Pool(l g6Link, st g6PoolState) {
	if b, err := json.Marshal(st); err == nil {
		_ = os.WriteFile(g6PoolPath(l), b, 0600)
	}
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// g6PoolSize is the pool frpc is written with: Auto Pool's size when the
// switch is on, the size set by hand otherwise. A link that keeps tcpMux
// (an older foreign panel) keeps FRP's 5.
func g6PoolSize(l g6Link) int {
	if !l.FRPNoMux {
		return 5
	}
	if c := loadPerfConfig(); !c.AutoPool {
		p, _ := effectivePoolValues()
		return clampInt(p, 2, perfMaxPoolMax)
	}
	if st := loadG6Pool(l); st.Pool > 0 {
		return clampInt(st.Pool, g6PoolMin, g6PoolMax)
	}
	return g6PoolMin
}

// g6FRPMaxPoolFor is frps's ceiling: never below what frpc may ask for.
func g6FRPMaxPoolFor() int {
	_, mp := effectivePoolValues()
	if mp < g6FRPMaxPool {
		mp = g6FRPMaxPool
	}
	return mp
}

// g6PoolDecide is one minute of Auto Pool: the new size, and why.
func g6PoolDecide(pool, active, quiet, freeMB int, hot bool) (newPool, newQuiet int, decision, reason string) {
	pool = clampInt(pool, g6PoolMin, g6PoolMax)
	switch {
	case active > pool && freeMB < g6PoolMinFreeMB:
		return pool, 0, "hold", fmt.Sprintf("free RAM %d MB below %d MB, not growing", freeMB, g6PoolMinFreeMB)
	case active > pool && !hot:
		n := clampInt((pool*3+1)/2, g6PoolMin, g6PoolMax)
		if n == pool {
			return pool, 0, "hold", fmt.Sprintf("at the ceiling %d", g6PoolMax)
		}
		return n, 0, "scale_up", fmt.Sprintf("%d connections in use, more than the pool of %d", active, pool)
	case active < pool && !hot:
		quiet++
		if quiet < g6PoolDownQuiet || pool <= g6PoolMin {
			return pool, quiet, "hold", fmt.Sprintf("quiet %d/%d", quiet, g6PoolDownQuiet)
		}
		n := pool * 4 / 5
		if n < active {
			n = active
		}
		n = clampInt(n, g6PoolMin, g6PoolMax)
		if n == pool {
			return pool, quiet, "hold", "steady"
		}
		return n, 0, "scale_down", fmt.Sprintf("%d quiet minutes", quiet)
	}
	return pool, 0, "hold", fmt.Sprintf("busy (%d connections in use, CPU busy: %v)", active, hot)
}

// g6PoolProbe counts the established connections from frpc to frps (the
// control connection, the idle pool and the ones in use); a var for tests.
var g6PoolProbe = func(l g6Link) (int, error) {
	out, err := g6Cmd("ss", "-Htn", "state", "established", "dst", hostPort(l.IranIn, l.FRPPort))
	if err != nil {
		return 0, err
	}
	n := 0
	for _, line := range strings.Split(out, "\n") {
		if strings.TrimSpace(line) != "" {
			n++
		}
	}
	return n, nil
}

// g6PoolHost: free RAM in MB, and whether the CPU is busy (load over twice
// the CPUs, as hashem.sh); vars for tests.
var g6PoolHost = func() (int, bool) {
	free := 1024
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if f := strings.Fields(line); len(f) >= 2 && f[0] == "MemAvailable:" {
				if kb, err := strconv.Atoi(f[1]); err == nil {
					free = kb / 1024
				}
			}
		}
	}
	hot := false
	if b, err := os.ReadFile("/proc/loadavg"); err == nil {
		if f := strings.Fields(string(b)); len(f) > 0 {
			if load, err := strconv.ParseFloat(f[0], 64); err == nil {
				hot = load > 2*float64(runtime.NumCPU())
			}
		}
	}
	return free, hot
}

var g6PoolLineRe = regexp.MustCompile(`(?m)^transport\.poolCount = (\d+)$`)

// g6LivePool is the pool frpc runs with now (its file).
func g6LivePool(l g6Link) int {
	b, err := os.ReadFile(l.frpConf())
	if err != nil {
		return 0
	}
	if m := g6PoolLineRe.FindSubmatch(b); m != nil {
		n, _ := strconv.Atoi(string(m[1]))
		return n
	}
	return 0
}

// g6PoolTick sizes the pool of every foreign-side link without tcpMux.
func g6PoolTick() {
	if !loadPerfConfig().AutoPool {
		return
	}
	for _, l := range loadG6().Links {
		if l.iran() || !l.FRP || !l.FRPNoMux || !l.Enabled || l.State != "up" || g6JobRunning(l.ID) {
			continue
		}
		g6PoolTickLink(l, time.Now())
	}
}

func g6PoolTickLink(l g6Link, now time.Time) {
	applied := g6LivePool(l)
	if applied <= 0 {
		return
	}
	total, err := g6PoolProbe(l)
	if err != nil {
		return
	}
	st := loadG6Pool(l)
	if st.Pool <= 0 {
		st.Pool = applied
	}
	active := total - 1 - applied
	if active < 0 {
		active = 0
	}
	freeMB, hot := g6PoolHost()
	st.Active = active
	st.Pool, st.Quiet, st.Decision, st.Reason = g6PoolDecide(st.Pool, active, st.Quiet, freeMB, hot)
	if st.Pool != applied {
		switch since := now.Sub(time.Unix(st.LastRestart, 0)); {
		case since < g6PoolCooldown:
			st.Decision, st.Reason = "deferred", st.Reason+fmt.Sprintf("; %ds of the cooldown left", int((g6PoolCooldown-since).Seconds()))
		case active >= g6PoolLowConns:
			st.Decision, st.Reason = "deferred", st.Reason+fmt.Sprintf("; applied once fewer than %d are in use", g6PoolLowConns)
		default:
			saveG6Pool(l, st) // g6PoolSize reads it
			if err := os.WriteFile(l.frpConf(), []byte(g6FRPConfig(l)), 0600); err != nil {
				return
			}
			if _, err := g6Cmd("systemctl", "restart", l.frpUnit()); err != nil {
				g6Log(l, "Auto Pool: FRP did not restart: "+err.Error())
			} else {
				g6Log(l, fmt.Sprintf("Auto Pool: %d → %d warm connections (%s)", applied, st.Pool, st.Reason))
			}
			st.LastRestart = now.Unix()
		}
	}
	saveG6Pool(l, st)
}
