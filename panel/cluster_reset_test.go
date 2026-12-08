package main

// Leaving and resetting a cluster, reinstalled hubs, members of removed
// tunnels, and DNS control moving on when its controller is gone.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A hub reinstalled at the same address (a new id) replaces its old entry.
func TestMeshUpsertReplacesAReinstalledHub(t *testing.T) {
	c := ClusterConfig{Hubs: []HubPeer{
		{ID: "hub-b", URL: "http://6.6.6.6:2053"},
		{ID: "hub-c", URL: "http://7.7.7.7:2053"},
	}}
	gone := meshUpsert(&c, HubPeer{ID: "hub-c2", URL: "http://7.7.7.7:2053/"})
	if len(gone) != 1 || gone[0] != "hub-c" {
		t.Fatalf("replaced %v", gone)
	}
	if len(c.Hubs) != 2 || c.Hubs[0].ID != "hub-b" || c.Hubs[1].ID != "hub-c2" {
		t.Fatalf("hubs %+v", c.Hubs)
	}
	// another port is another panel
	if gone := meshUpsert(&c, HubPeer{ID: "hub-d", URL: "http://7.7.7.7:2054"}); len(gone) != 0 || len(c.Hubs) != 3 {
		t.Fatalf("another port: %v %+v", gone, c.Hubs)
	}
	// an update of the same id keeps one entry
	meshUpsert(&c, HubPeer{ID: "hub-b", Name: "new", URL: "http://6.6.6.6:2053"})
	if len(c.Hubs) != 3 || c.Hubs[0].Name != "new" {
		t.Fatalf("update %+v", c.Hubs)
	}
}

// A Bye meant for the hub that answered at this address before is not for
// this one: it must not unlink the hub that sent it.
func TestMeshByeForAnotherHubIsIgnored(t *testing.T) {
	newClusterFixture(t, true)
	syncHub(t, "203.0.113.9")
	bye := func(to string) {
		rec := httptest.NewRecorder()
		syncMux().ServeHTTP(rec, syncSigned(t, "/beat", meshBeat{ID: "hub-a", Name: "mashhad", Bye: true, To: to}))
		if rec.Code != 200 {
			t.Fatalf("bye: %d", rec.Code)
		}
	}
	bye("hub-old")
	if len(loadClusterConfig().Hubs) != 1 {
		t.Fatal("a Bye for another hub unlinked this one")
	}
	bye("hub-self")
	if len(loadClusterConfig().Hubs) != 0 {
		t.Fatal("a Bye for this hub did not unlink")
	}
	meshMu.Lock()
	_, kept := meshState["hub-a"]
	meshMu.Unlock()
	if kept {
		t.Fatal("the hub that left is still in the heartbeat state")
	}
}

// Leaving tells every hub (each Bye names it) and clears the membership,
// the pools and DNS failover; the id, the name and the tunnels stay.
func TestMeshLeave(t *testing.T) {
	newClusterFixture(t, true)
	got := make(chan meshBeat, 4)
	a := fakeHub(t, syncTestSecret, func(path string, body []byte) any {
		var b meshBeat
		_ = json.Unmarshal(body, &b)
		got <- b
		return meshBeat{ID: "hub-a"}
	})
	if _, err := updateClusterConfig(func(c *ClusterConfig) error {
		c.NodeID, c.Name, c.Secret = "hub-self", "tehran", syncTestSecret
		c.Hubs = []HubPeer{{ID: "hub-a", URL: a.URL}, {ID: "hub-gone", URL: "http://127.0.0.1:1"}}
		c.Pools = []LBPool{{Port: 443, Proto: "tcp", Mode: lbFailover}}
		c.HubForward = false
		c.DNS = DNSConfig{Enabled: true, Provider: "cloudflare", Token: "t", Name: "vpn.example.com", TTL: 60, Version: 5, Master: true}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := meshLeave(); err != nil {
		t.Fatal(err)
	}
	select {
	case b := <-got:
		if !b.Bye || b.To != "hub-a" || b.ID != "hub-self" {
			t.Fatalf("the hub was told %+v", b)
		}
	default:
		t.Fatal("the linked hub was not told")
	}
	c := loadClusterConfig()
	if c.Secret != "" || len(c.Hubs) != 0 || len(c.Pools) != 0 || c.DNS.Enabled || c.DNS.Token != "" || !c.HubForward {
		t.Fatalf("left over: %+v", c)
	}
	if c.NodeID != "hub-self" || c.Name != "tehran" {
		t.Fatalf("identity changed: %s %s", c.NodeID, c.Name)
	}
	if _, err := os.Stat(filepath.Join(configDir, "lb-ports")); err == nil {
		t.Fatal("lb-ports still lists pooled ports")
	}
}

// Pasting a code on a hub whose old cluster is gone (no hub answers) works:
// it forgets the old hubs and joins the new cluster.
func TestMeshAddHubForgetsADeadCluster(t *testing.T) {
	newClusterFixture(t, true)
	a := fakeHub(t, syncTestSecret, func(path string, body []byte) any {
		return meshBeat{ID: "hub-a", Name: "mashhad", IP: "192.0.2.1", Version: panelVersion}
	})
	if _, err := updateClusterConfig(func(c *ClusterConfig) error {
		c.NodeID, c.Name, c.PublicIP, c.Secret = "hub-self", "tehran", "192.0.2.9", hubsSecretB
		c.Hubs = []HubPeer{{ID: "hub-old", URL: "http://127.0.0.1:1"}}
		c.DNS = DNSConfig{Enabled: true, Provider: "cloudflare", Token: "t", Name: "old.example.com", TTL: 60, Version: 3, ManagedBy: "hub-old"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	code := meshCodeHead + b64JSON(meshCode{ID: "hub-a", Name: "mashhad", URL: a.URL, IP: "192.0.2.1", Secret: syncTestSecret})
	if _, err := meshAddHub(code); err != nil {
		t.Fatalf("add: %v", err)
	}
	c := loadClusterConfig()
	if c.Secret != syncTestSecret || len(c.Hubs) != 1 || c.Hubs[0].ID != "hub-a" || c.DNS.Enabled || c.DNS.Token != "" {
		t.Fatalf("after joining, the followed settings must go: %+v", c)
	}

	// a hub that controlled DNS failover in its dead cluster keeps its own settings
	if _, err := updateClusterConfig(func(c *ClusterConfig) error {
		c.Secret = hubsSecretB
		c.Hubs = []HubPeer{{ID: "hub-old", URL: "http://127.0.0.1:1"}}
		c.DNS = DNSConfig{Enabled: true, Master: true, Provider: "cloudflare", Token: "mine", Name: "old.example.com", TTL: 60, Version: 3}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := meshAddHub(code); err != nil {
		t.Fatalf("add: %v", err)
	}
	if d := loadClusterConfig().DNS; !d.Enabled || d.Token != "mine" || !d.Master {
		t.Fatalf("its own DNS settings were lost: %+v", d)
	}
}

// Members of a tunnel that is gone from the snapshot for lbGoneAfter leave
// their pools; a tunnel that is only missing for a moment stays.
func TestLBPruneGone(t *testing.T) {
	rt := newClusterRuntime()
	c := ClusterConfig{Pools: []LBPool{{Port: 443, Proto: "tcp", Members: []LBMember{{Link: 1}, {Link: 2}}, Excluded: []int{3}}}}
	snap := &HubSnapshot{At: time.Now(), Peers: []peerLive{{peerRecord: peerRecord{ID: 1}}}}
	t0 := time.Now()
	if g := lbPruneGone(rt, c, snap, t0); len(g) != 0 {
		t.Fatalf("pruned at once: %v", g)
	}
	if g := lbPruneGone(rt, c, nil, t0.Add(time.Hour)); len(g) != 0 {
		t.Fatalf("pruned without a snapshot: %v", g)
	}
	// tunnel 2 is back for a tick: its clock starts again
	back := &HubSnapshot{At: time.Now(), Peers: []peerLive{{peerRecord: peerRecord{ID: 1}}, {peerRecord: peerRecord{ID: 2}}}}
	lbPruneGone(rt, c, back, t0.Add(time.Minute))
	if g := lbPruneGone(rt, c, snap, t0.Add(lbGoneAfter+time.Second)); len(g) != 1 || g[0] != 3 {
		t.Fatalf("only the excluded 3 is gone long enough: %v", g)
	}
	g := lbPruneGone(rt, c, snap, t0.Add(2*lbGoneAfter+2*time.Second))
	if len(g) != 1 || g[0] != 2 {
		t.Fatalf("gone: %v", g)
	}
	lbDropMembers(&c, []int{2, 3}, false)
	if p := c.Pools[0]; len(p.Members) != 1 || p.Members[0].Link != 1 || len(p.Excluded) != 0 {
		t.Fatalf("after drop: %+v", p)
	}
}

// The controller is silent for dnsPromoteAfter: the follower the writer rule
// picks takes control; another follower waits for its settings.
func TestDNSPromoteAfterSilence(t *testing.T) {
	newClusterFixture(t, true)
	dnsCtlFresh(t)
	if _, err := updateClusterConfig(func(c *ClusterConfig) error {
		c.NodeID, c.Secret = "hub-c", syncTestSecret
		c.Hubs = []HubPeer{{ID: "hub-a", URL: "http://192.0.2.1:1"}, {ID: "hub-b", URL: "http://192.0.2.2:1"}}
		c.DNS = DNSConfig{Enabled: true, Provider: "cloudflare", Token: "t", Name: "vpn.example.com", TTL: 60, Version: 7, ManagedBy: "hub-a"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	old := dnsPromoteAfter
	dnsPromoteAfter = time.Minute
	defer func() { dnsPromoteAfter = old }()
	silent := func(d time.Duration) {
		meshMu.Lock()
		meshState["hub-a"] = &hubRT{Up: false, LastSeen: time.Now().Add(-d), Beat: meshBeat{ID: "hub-a"}}
		meshMu.Unlock()
	}
	setBeat("hub-b", true, meshBeat{DNSBy: "hub-a", DNSVer: 7, DNS: "vpn.example.com"})
	silent(30 * time.Second)
	dnsFollowerCheck(loadClusterConfig())
	if loadClusterConfig().DNS.ManagedBy != "hub-a" {
		t.Fatal("took control before dnsPromoteAfter")
	}
	silent(2 * time.Minute)
	dnsFollowerCheck(loadClusterConfig())
	if loadClusterConfig().DNS.ManagedBy != "hub-a" {
		t.Fatal("hub-c took control although hub-b (a lower id) follows too")
	}
	// hub-b cannot reach Cloudflare: hub-c takes it
	setBeat("hub-b", true, meshBeat{DNSBy: "hub-a", DNSVer: 7, DNS: "vpn.example.com", DNSDown: true})
	dnsFollowerCheck(loadClusterConfig())
	d := loadClusterConfig().DNS
	if !d.Enabled || d.ManagedBy != "" || !d.Master || d.Version <= 7 {
		t.Fatalf("hub-c must control it now: %+v", d)
	}
}

// A follower of a newer controller does not go back to an older one that
// comes back; the old controller takes the newer settings.
func TestDNSOldControllerDoesNotTakeFollowersBack(t *testing.T) {
	newClusterFixture(t, true)
	dnsCtlFresh(t)
	if _, err := updateClusterConfig(func(c *ClusterConfig) error {
		c.NodeID, c.Secret = "hub-c", syncTestSecret
		c.Hubs = []HubPeer{{ID: "hub-a"}, {ID: "hub-b"}}
		c.DNS = DNSConfig{Enabled: true, Provider: "cloudflare", Token: "t", Name: "vpn.example.com", TTL: 60, Version: 20, ManagedBy: "hub-b"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ans := dnsTakeSettings(HubPeer{ID: "hub-a"}, dnsPush{Type: "dnsconf", From: "hub-a", Version: 10, Enabled: true, Provider: "cloudflare", Token: "t", Name: "vpn.example.com", TTL: 60})
	if ans.OK || !ans.Newer || loadClusterConfig().DNS.ManagedBy != "hub-b" {
		t.Fatalf("followed the older controller: %+v %+v", ans, loadClusterConfig().DNS)
	}
	ans = dnsTakeSettings(HubPeer{ID: "hub-b"}, dnsPush{Type: "dnsconf", From: "hub-b", Version: 21, Enabled: true, Provider: "cloudflare", Token: "t", Name: "vpn.example.com", TTL: 60})
	if !ans.OK || loadClusterConfig().DNS.Version != 21 {
		t.Fatalf("its own controller's newer settings: %+v", ans)
	}
}

// A foreign server replaces an earlier join for the same Iran server when the
// hub there made a new tunnel (another token) and the old one never connects.
func TestPeerJoinHubReplacesAStaleJoin(t *testing.T) {
	newClusterFixture(t, true)
	conf := filepath.Join(configDir, "frpc-h2.toml")
	_ = os.WriteFile(conf, []byte("serverAddr = \"203.0.113.9\"\nauth.token = \"old-token\"\n"), 0o600)
	data := `{"hubs":[{"id":2,"name":"mashhad","iran_pub":"203.0.113.9","engine":"frp","svc":"frpc-h2","port":7001,"conf":"` + conf + `"}]}`
	if err := os.WriteFile(hubsFile(), []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	var left []int
	old := peerLeaveHub
	peerLeaveHub = func(id int) (string, error) { left = append(left, id); return "", nil }
	defer func() { peerLeaveHub = old }()
	call := func(token string) string {
		joinedMu.Lock()
		joinedAt = time.Time{}
		joinedMu.Unlock()
		hub := MakeBundle("203.0.113.9", 7001, "10.11.0.2", "10.11.0.1", token, []int{443})
		body, _ := json.Marshal(map[string]string{"bundle": hub})
		rec := httptest.NewRecorder()
		handlePeerJoinHub(rec, httptest.NewRequest(http.MethodPost, "/_hp/api/peer/join-hub", bytes.NewReader(body)))
		return rec.Body.String()
	}
	if out := call("old-token"); !strings.Contains(out, `"already"`) || len(left) != 0 {
		t.Fatalf("the same join again: %s %v", out, left)
	}
	call("new-token") // join-hub itself cannot run here; the old join must be gone first
	if len(left) != 1 || left[0] != 2 {
		t.Fatalf("the stale join was not removed: %v", left)
	}
}

func b64JSON(v any) string {
	data, _ := json.Marshal(v)
	return base64.RawURLEncoding.EncodeToString(data)
}
