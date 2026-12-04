package main

import (
	"os"
	"strings"
	"testing"
	"time"
)

func TestG6PoolDecide(t *testing.T) {
	cases := []struct {
		pool, active, quiet, free int
		hot                       bool
		want, wantQuiet           int
		decision                  string
	}{
		{20, 25, 0, 1000, false, 30, 0, "scale_up"},    // more in use than the pool: ×1.5
		{180, 250, 0, 1000, false, 200, 0, "scale_up"}, // up to the ceiling
		{200, 250, 0, 1000, false, 200, 0, "hold"},     // at the ceiling
		{20, 25, 0, 100, false, 20, 0, "hold"},         // little free RAM: never grows
		{20, 25, 0, 1000, true, 20, 0, "hold"},         // busy CPU
		{60, 5, 0, 1000, false, 60, 1, "hold"},         // quiet, not yet
		{60, 5, 2, 1000, false, 48, 0, "scale_down"},   // third quiet minute: ×0.8
		{60, 55, 2, 1000, false, 55, 0, "scale_down"},  // never below what is in use
		{20, 0, 5, 1000, false, 20, 6, "hold"},         // never below the floor
	}
	for _, c := range cases {
		got, q, d, _ := g6PoolDecide(c.pool, c.active, c.quiet, c.free, c.hot)
		if got != c.want || q != c.wantQuiet || d != c.decision {
			t.Errorf("%+v: got %d %d %s", c, got, q, d)
		}
	}
}

// The foreign side grows the pool when more connections are in use than it
// holds, writes frpc's file and restarts frpc; not again within the
// cooldown, and not while many users are connected.
func TestG6PoolTick(t *testing.T) {
	calls := g6Sandbox(t)
	l := g6Mirror(g6FRPLink())
	l.ID, l.Enabled, l.State, l.FRPNoMux = 5, true, "up", true
	_ = g6Put(l)
	if err := g6WriteFiles(l); err != nil {
		t.Fatal(err)
	}
	if g6LivePool(l) != g6PoolMin {
		t.Fatalf("a new link starts at %d: %d", g6PoolMin, g6LivePool(l))
	}
	conns, oldProbe, oldHost := 0, g6PoolProbe, g6PoolHost
	g6PoolProbe = func(g6Link) (int, error) { return conns, nil }
	g6PoolHost = func() (int, bool) { return 2048, false }
	t.Cleanup(func() { g6PoolProbe, g6PoolHost = oldProbe, oldHost })

	now := time.Now()
	conns = 1 + 20 + 25 // control, idle pool, 25 in use
	g6PoolTickLink(l, now)
	if g6LivePool(l) != 30 || !strings.Contains(strings.Join(*calls, "\n"), "systemctl restart hashem-g6frpc-5") {
		t.Fatalf("not grown: pool %d, %v", g6LivePool(l), *calls)
	}
	// within the cooldown: decided, not applied
	*calls = nil
	conns = 1 + 30 + 40
	g6PoolTickLink(l, now.Add(10*time.Second))
	if st := loadG6Pool(l); st.Pool != 45 || st.Decision != "deferred" || g6LivePool(l) != 30 || len(*calls) != 0 {
		t.Fatalf("cooldown: %+v live %d %v", st, g6LivePool(l), *calls)
	}
	// after it, but 40 users connected: still waits
	g6PoolTickLink(l, now.Add(2*time.Minute))
	if g6LivePool(l) != 30 || len(*calls) != 0 {
		t.Fatalf("restarted under load: %v", *calls)
	}
	// once they are fewer, the pending size is applied
	conns = 1 + 30 + 10
	g6PoolTickLink(l, now.Add(3*time.Minute))
	if g6LivePool(l) != 45 {
		t.Fatalf("pending size not applied: %d %+v", g6LivePool(l), loadG6Pool(l))
	}
	// a new start writes the size Auto Pool reached
	if err := g6WriteFiles(l); err != nil || g6LivePool(l) != 45 {
		t.Fatalf("rewrite lost the pool: %v %d", err, g6LivePool(l))
	}
}

// Auto Pool off (Performance): the pool typed there, never resized.
func TestG6PoolManual(t *testing.T) {
	calls := g6Sandbox(t)
	c := loadPerfConfig()
	c.AutoPool, c.FRPPoolCount = false, 64
	if err := savePerfConfig(c); err != nil {
		t.Fatal(err)
	}
	l := g6Mirror(g6FRPLink())
	l.ID, l.Enabled, l.State, l.FRPNoMux = 6, true, "up", true
	_ = g6Put(l)
	if err := g6WriteFiles(l); err != nil || g6LivePool(l) != 64 {
		t.Fatalf("manual pool: %v %d", err, g6LivePool(l))
	}
	oldProbe := g6PoolProbe
	g6PoolProbe = func(g6Link) (int, error) { return 500, nil }
	t.Cleanup(func() { g6PoolProbe = oldProbe })
	g6PoolTick()
	if g6LivePool(l) != 64 || len(*calls) != 0 {
		t.Fatalf("resized with Auto Pool off: %d %v", g6LivePool(l), *calls)
	}
	// the Iran side's frps ceiling is never below the largest pool
	ir := g6FRPLink()
	ir.FRPNoMux = true
	if !strings.Contains(g6FRPConfig(ir), "transport.maxPoolCount = 300") {
		t.Fatalf("frps:\n%s", g6FRPConfig(ir))
	}
	_ = os.Remove(g6PoolPath(l))
}
