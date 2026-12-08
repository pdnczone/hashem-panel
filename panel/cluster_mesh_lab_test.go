package main

// Three Iran hubs as three processes, over the real hub channel: linking a
// third hub from any hub, a hub that was reinstalled (new id, same address),
// a hub that left the cluster, a hub with a dead cluster of its own, and DNS
// control moving when the controller dies or is unlinked. Each hub has its
// own fake public IP; every dial is sent to 127.0.0.1 on the same port.
// About 2 minutes, so only with HASHEM_MESH_LAB=1.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

var meshLabIPs = map[string]string{"a": "5.5.5.5", "b": "6.6.6.6", "c": "7.7.7.7"}

type meshLab struct {
	t     *testing.T
	dir   string
	cf    string
	ports map[string]string
	procs map[string]*exec.Cmd
}

func (l *meshLab) start(id string) {
	c := exec.Command(os.Args[0], "-test.run", "^TestMeshThreeHubsLab$", "-test.timeout", "20m")
	c.Env = append(os.Environ(), "HASHEM_MESH_HUB="+id, "HASHEM_MESH_DIR="+l.dir, "HASHEM_MESH_ADDR="+l.ports[id], "HASHEM_MESH_CF="+l.cf)
	c.Stderr = io.Discard
	if err := c.Start(); err != nil {
		l.t.Fatal(err)
	}
	l.procs[id] = c
	for i := 0; i < 100; i++ { // listening
		if cn, err := net.Dial("tcp", l.ports[id]); err == nil {
			cn.Close()
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	l.t.Fatalf("hub %s did not start", id)
}

func (l *meshLab) kill(id string) {
	if p := l.procs[id]; p != nil {
		_ = p.Process.Kill()
		_ = p.Wait()
		delete(l.procs, id)
	}
}

// fresh writes a new hub's cluster.json: an id, a name, its address.
func (l *meshLab) fresh(id, node string) {
	_ = os.MkdirAll(filepath.Join(l.dir, id), 0o700)
	c := defaultClusterConfig()
	c.NodeID, c.Name, c.PublicIP = node, "hub "+id, meshLabIPs[id]
	l.write(id, c)
}

func (l *meshLab) write(id string, c ClusterConfig) {
	c.Version = 2
	b, _ := json.Marshal(c)
	_ = os.WriteFile(filepath.Join(l.dir, id, "cluster.json"), b, 0o600)
}

func (l *meshLab) conf(id string) (c ClusterConfig) {
	b, _ := os.ReadFile(filepath.Join(l.dir, id, "cluster.json"))
	_ = json.Unmarshal(b, &c)
	return
}

func (l *meshLab) hubIDs(id string) string {
	var ids []string
	for _, h := range l.conf(id).Hubs {
		ids = append(ids, h.ID)
	}
	slices.Sort(ids)
	return strings.Join(ids, ",")
}

// call runs a test action on hub id (POST /t/<what>).
func (l *meshLab) call(id, what string, in any) (map[string]any, error) {
	body, _ := json.Marshal(in)
	resp, err := http.Post("http://"+l.ports[id]+"/t/"+what, "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if e, _ := out["error"].(string); e != "" {
		return out, fmt.Errorf("%s", e)
	}
	return out, nil
}

func (l *meshLab) link(on, codeFrom string) {
	l.t.Helper()
	out, err := l.call(codeFrom, "code", nil)
	if err != nil {
		l.t.Fatalf("join code of %s: %v", codeFrom, err)
	}
	if _, err := l.call(on, "add", map[string]any{"code": out["code"]}); err != nil {
		l.t.Fatalf("pasting the code of %s on %s: %v", codeFrom, on, err)
	}
}

func (l *meshLab) wait(what string, max time.Duration, ok func() bool) {
	l.t.Helper()
	from := time.Now()
	for !ok() {
		if time.Since(from) > max {
			for _, id := range []string{"a", "b", "c"} {
				ev, _ := os.ReadFile(filepath.Join(l.dir, id, "cluster-events.json"))
				l.t.Logf("%s: hubs %s dns %+v\n%s", id, l.hubIDs(id), l.conf(id).DNS, ev)
			}
			l.t.Fatalf("%s: not within %s", what, max)
		}
		time.Sleep(200 * time.Millisecond)
	}
	l.t.Logf("%s: after %.1f s", what, time.Since(from).Seconds())
}

func TestMeshThreeHubsLab(t *testing.T) {
	if os.Getenv("HASHEM_MESH_HUB") != "" {
		meshLabHub(t)
		return
	}
	if os.Getenv("HASHEM_MESH_LAB") == "" {
		t.Skip("set HASHEM_MESH_LAB=1")
	}
	cf := &fakeCF{recs: map[string]cfRecord{}}
	cfSrv := httptest.NewServer(cf)
	defer cfSrv.Close()
	l := &meshLab{t: t, dir: t.TempDir(), cf: cfSrv.URL, ports: map[string]string{}, procs: map[string]*exec.Cmd{}}
	defer func() {
		for id := range l.procs {
			l.kill(id)
		}
	}()
	for _, id := range []string{"a", "b", "c"} {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		l.ports[id] = ln.Addr().String()
		ln.Close()
		l.fresh(id, "hub-"+id)
		l.start(id)
	}
	all3 := func() bool {
		return l.hubIDs("a") == "hub-b,hub-c" && l.hubIDs("b") == "hub-a,hub-c" && l.hubIDs("c") == "hub-a,hub-b"
	}

	// 1. a's code on b, then c's own code on b: c joins the cluster of a and b
	l.link("b", "a")
	l.wait("a and b linked", 10*time.Second, func() bool { return l.hubIDs("a") == "hub-b" && l.hubIDs("b") == "hub-a" })
	l.link("b", "c")
	l.wait("a third hub from its own code", 15*time.Second, all3)

	// 2. c is reinstalled: a new id at the same address, no cluster. It
	// links again from a's code: nobody keeps the old c, and c does not list
	// itself.
	l.kill("c")
	l.fresh("c", "hub-c2")
	l.start("c")
	l.link("c", "a")
	l.wait("the reinstalled hub replaces its old self", 15*time.Second, func() bool {
		return l.hubIDs("a") == "hub-b,hub-c2" && l.hubIDs("b") == "hub-a,hub-c2" && l.hubIDs("c") == "hub-a,hub-b"
	})

	// 3. c leaves: the others forget it, c keeps nothing of the cluster
	if _, err := l.call("c", "leave", nil); err != nil {
		t.Fatalf("leave: %v", err)
	}
	l.wait("c left", 10*time.Second, func() bool {
		cc := l.conf("c")
		return l.hubIDs("a") == "hub-b" && l.hubIDs("b") == "hub-a" && len(cc.Hubs) == 0 && cc.Secret == "" && !cc.DNS.Enabled
	})

	// 4. c comes back with a dead cluster of its own (another secret, a
	// hub that is gone): its own code on a, then a's code on c, both work.
	stale := l.conf("c")
	stale.Secret = "0123456789abcdef0123456789abcdef"
	stale.Hubs = []HubPeer{{ID: "hub-gone", Name: "gone", URL: "http://9.9.9.9:1", PublicIP: "9.9.9.9"}}
	l.kill("c")
	l.write("c", stale)
	l.start("c")
	time.Sleep(12 * time.Second) // c's beats find hub-gone down
	l.link("a", "c")
	l.wait("a hub with a dead cluster joins from its own code", 15*time.Second, func() bool {
		return l.hubIDs("a") == "hub-b,hub-c2" && l.hubIDs("b") == "hub-a,hub-c2" && l.hubIDs("c") == "hub-a,hub-b"
	})
	if _, err := l.call("c", "leave", nil); err != nil {
		t.Fatal(err)
	}
	l.wait("c left again", 10*time.Second, func() bool { return l.hubIDs("a") == "hub-b" })
	stale = l.conf("c")
	stale.Secret = "0123456789abcdef0123456789abcdef"
	stale.Hubs = []HubPeer{{ID: "hub-gone", Name: "gone", URL: "http://9.9.9.9:1", PublicIP: "9.9.9.9"}}
	l.kill("c")
	l.write("c", stale)
	l.start("c")
	l.link("c", "a")
	l.wait("a hub with a dead cluster joins from the other's code", 15*time.Second, func() bool {
		return l.hubIDs("a") == "hub-b,hub-c2" && l.hubIDs("b") == "hub-a,hub-c2" && l.hubIDs("c") == "hub-a,hub-b"
	})

	// 5. DNS failover: a controls it; a dies; after dnsPromoteAfter b (the
	// lowest id) controls it and writes; a comes back as a follower.
	if _, err := l.call("a", "dns", nil); err != nil {
		t.Fatal(err)
	}
	l.wait("b and c follow a", 20*time.Second, func() bool {
		return l.conf("b").DNS.ManagedBy == "hub-a" && l.conf("c").DNS.ManagedBy == "hub-a"
	})
	l.wait("every hub in the record", 30*time.Second, func() bool { return cf.ips() == "5.5.5.5,6.6.6.6,7.7.7.7" })
	l.kill("a")
	l.wait("a is out of the record", 40*time.Second, func() bool { return cf.ips() == "6.6.6.6,7.7.7.7" })
	l.wait("b controls DNS failover after a is gone a while", 60*time.Second, func() bool {
		b, c := l.conf("b").DNS, l.conf("c").DNS
		return b.Enabled && b.ManagedBy == "" && b.Master && c.Enabled && c.ManagedBy == "hub-b"
	})
	l.start("a")
	l.wait("a is back and follows b", 30*time.Second, func() bool {
		a := l.conf("a").DNS
		return a.Enabled && a.ManagedBy == "hub-b" && !a.Master
	})
	l.wait("a is in the record again", 40*time.Second, func() bool { return cf.ips() == "5.5.5.5,6.6.6.6,7.7.7.7" })

	// 6. the controller b is unlinked on a and c (it died for good): DNS
	// failover stays on, a takes control at once.
	l.kill("b")
	for _, id := range []string{"a", "c"} {
		if _, err := l.call(id, "remove", map[string]any{"id": "hub-b"}); err != nil {
			t.Fatal(err)
		}
	}
	l.wait("a controls it, c follows a, nobody turned it off", 20*time.Second, func() bool {
		a, c := l.conf("a").DNS, l.conf("c").DNS
		return a.Enabled && a.ManagedBy == "" && a.Token != "" && c.Enabled && c.ManagedBy == "hub-a" && c.Token != ""
	})
	l.wait("b is out of the record", 40*time.Second, func() bool { return cf.ips() == "5.5.5.5,7.7.7.7" })
}

// meshLabHub is one hub of the lab.
func meshLabHub(t *testing.T) {
	id, dir := os.Getenv("HASHEM_MESH_HUB"), os.Getenv("HASHEM_MESH_DIR")
	withPro(t)
	configDir = filepath.Join(dir, id)
	resetClusterState()
	cfAPI = os.Getenv("HASHEM_MESH_CF")
	_, port, _ := net.SplitHostPort(os.Getenv("HASHEM_MESH_ADDR"))
	fmt.Sscan(port, &cfg.Port)
	meshIP6 = func() string { return "" }
	dnsPromoteAfter = 15 * time.Second
	// every hub's fake public IP is this machine
	d := &net.Dialer{Timeout: 2 * time.Second}
	http.DefaultTransport = &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		h, p, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		for _, ip := range meshLabIPs {
			if ip == h {
				return d.DialContext(ctx, network, net.JoinHostPort("127.0.0.1", p))
			}
		}
		if h == "127.0.0.1" {
			return d.DialContext(ctx, network, addr)
		}
		return nil, fmt.Errorf("connect: connection refused")
	}}
	started := time.Now()
	lbSnapshot = func() *HubSnapshot {
		if time.Since(started) < 3*time.Second {
			return nil
		}
		rx := uint64(time.Since(started).Seconds() * 1000)
		s := &HubSnapshot{At: time.Now()}
		p := peerLive{peerRecord: peerRecord{ID: 1, Name: "de", RemotePub: "9.9.9.1", FrpPort: 7000, Ports: []int{443}}, Rx: &rx, Tx: &rx}
		p.HealthState = stateHealthy
		s.Peers = []peerLive{p}
		return s
	}
	ans := func(w http.ResponseWriter, v map[string]any, err error) {
		if err != nil {
			v = map[string]any{"error": err.Error()}
		}
		_ = json.NewEncoder(w).Encode(v)
	}
	mux := http.NewServeMux()
	mountMeshRoutes(mux)
	mux.HandleFunc("POST /t/code", func(w http.ResponseWriter, r *http.Request) {
		code, err := meshJoinCode(loadClusterConfig())
		ans(w, map[string]any{"code": code}, err)
	})
	mux.HandleFunc("POST /t/add", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Code string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		_, err := meshAddHub(in.Code)
		ans(w, map[string]any{}, err)
	})
	mux.HandleFunc("POST /t/remove", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ ID string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		meshRemoveHub(in.ID)
		ans(w, map[string]any{}, nil)
	})
	mux.HandleFunc("POST /t/leave", func(w http.ResponseWriter, r *http.Request) {
		ans(w, map[string]any{}, meshLeave())
	})
	mux.HandleFunc("POST /t/dns", func(w http.ResponseWriter, r *http.Request) {
		_, err := updateClusterConfig(func(c *ClusterConfig) error {
			c.DNS = DNSConfig{Enabled: true, Master: true, Version: time.Now().UnixMilli(), Provider: "cloudflare", Token: "tok", Name: "vpn.example.com", TTL: 60}
			return nil
		})
		ans(w, map[string]any{}, err)
	})
	go startMeshLoop()
	go startDNSLoop()
	fmt.Fprintln(os.Stderr, http.ListenAndServe(os.Getenv("HASHEM_MESH_ADDR"), mux))
}
