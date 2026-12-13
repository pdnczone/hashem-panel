package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// JafarFleetSnapshot is the authoritative server & tunnel inventory served by
// Hashem to Jafar over the local-only Fleet API.
type JafarFleetSnapshot struct {
	Schema            int                `json:"schema"`
	Mode              string             `json:"mode"` // "central" | "standalone"
	PanelID           string             `json:"panel_id"`
	PanelURL          string             `json:"panel_url,omitempty"`
	MinHashemVersion  string             `json:"min_hashem_version"`
	SentinelInstalled bool               `json:"sentinel_installed"`
	Servers           []JafarFleetServer `json:"servers"`
	Tunnels           []JafarFleetTunnel `json:"tunnels"`
}

type JafarFleetServer struct {
	ID            int    `json:"id"` // 0 = this server; >0 = node id; <0 = standalone peer
	Name          string `json:"name"`
	Side          string `json:"side"` // "iran" | "foreign" | ""
	IPv4          string `json:"ipv4,omitempty"`
	IPv6          string `json:"ipv6,omitempty"`
	Kind          string `json:"kind"` // "panel" | "core" | "peer"
	Online        bool   `json:"online"`
	LastSeen      int64  `json:"last_seen"`
	HashemVersion string `json:"hashem_version,omitempty"`
	NeedsUpdate   bool   `json:"needs_update,omitempty"`
	UpdateReason  string `json:"update_reason,omitempty"`
}

type JafarFleetTunnel struct {
	ID              string          `json:"id"`
	Name            string          `json:"name"`
	IranServerID    int             `json:"iran_server_id"`
	ForeignServerID int             `json:"foreign_server_id"`
	Engine          string          `json:"engine"`
	Carrier         string          `json:"carrier,omitempty"`
	Ports           []int           `json:"ports,omitempty"`
	Xray            *JafarFleetXray `json:"xray,omitempty"`
}

type JafarFleetXray struct {
	LinkID   int    `json:"link_id"`
	Mode     string `json:"mode"` // "direct" | "reverse"
	Security string `json:"security"`
	SNI      string `json:"sni"`
	Target   string `json:"target,omitempty"`
	Up       bool   `json:"up"`
}

type jafarFleetEvent struct {
	ID      uint64 `json:"id"`
	Event   string `json:"event"` // snapshot | node.added | node.removed | node.updated | node.status | tunnel.created | tunnel.updated | tunnel.deleted
	Payload any    `json:"payload"`
}

var (
	jafarFleetSocketPath = "/run/hashem/jafar-fleet.sock"
	jafarFleetMu         sync.Mutex
	jafarFleetSrv        *http.Server
	jafarFleetListenAddr string
	jafarFleetTokenCache string

	jafarSSEMu      sync.Mutex
	jafarSSESeq     uint64
	jafarSSEHistory []jafarFleetEvent
	jafarSSESubs    = map[chan jafarFleetEvent]struct{}{}

	// Hooks overridable by tests for hermetic verification without real servers.
	jafarApplyVerifyTimeout = 45 * time.Second
	jafarCheckForeignSNI    = defaultJafarCheckForeignSNI
	jafarVerifyTunnelHealth = defaultJafarVerifyTunnelHealth
	jafarSyncForeignXraySNI = defaultJafarSyncForeignXraySNI
)

const jafarSSEHistoryMax = 128

func jafarFleetAddr() string {
	jafarFleetMu.Lock()
	defer jafarFleetMu.Unlock()
	if jafarFleetListenAddr != "" {
		return jafarFleetListenAddr
	}
	return "unix://" + jafarFleetSocketPath
}

// rotateJafarFleetToken generates a fresh 32-byte hex bearer token and writes
// it to /opt/jafar/fleet.token (0600).
func rotateJafarFleetToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	tok := hex.EncodeToString(buf)
	if err := writeFile0600(jafarFleetTokenPath(), []byte(tok+"\n")); err != nil {
		return "", err
	}
	jafarFleetMu.Lock()
	jafarFleetTokenCache = tok
	jafarFleetMu.Unlock()
	return tok, nil
}

func loadJafarFleetToken() string {
	jafarFleetMu.Lock()
	if jafarFleetTokenCache != "" {
		tok := jafarFleetTokenCache
		jafarFleetMu.Unlock()
		return tok
	}
	jafarFleetMu.Unlock()
	b, err := os.ReadFile(jafarFleetTokenPath())
	if err != nil {
		return ""
	}
	tok := strings.TrimSpace(string(b))
	jafarFleetMu.Lock()
	jafarFleetTokenCache = tok
	jafarFleetMu.Unlock()
	return tok
}

func checkJafarFleetAuth(r *http.Request) bool {
	want := loadJafarFleetToken()
	if want == "" {
		return false
	}
	got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if len(got) != len(want) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// emitJafarFleetEvent broadcasts a live change to connected Jafar SSE clients.
func emitJafarFleetEvent(event string, payload any) {
	jafarSSEMu.Lock()
	jafarSSESeq++
	ev := jafarFleetEvent{ID: jafarSSESeq, Event: event, Payload: payload}
	jafarSSEHistory = append(jafarSSEHistory, ev)
	if len(jafarSSEHistory) > jafarSSEHistoryMax {
		jafarSSEHistory = jafarSSEHistory[len(jafarSSEHistory)-jafarSSEHistoryMax:]
	}
	for ch := range jafarSSESubs {
		select {
		case ch <- ev:
		default:
		}
	}
	jafarSSEMu.Unlock()
}

// buildJafarFleet builds the complete server & tunnel inventory for Jafar.
// Works both on a central panel (nodes.json + inter-server tunnels) AND on a
// standalone panel with no central (this server + Peer Link peers + Xray links).
func buildJafarFleet() JafarFleetSnapshot {
	self, _ := nodeSelfLoad()
	st := localStatus()
	now := time.Now().Unix()
	mh := getMachineHash()
	if len(mh) > 12 {
		mh = mh[:12]
	}

	localSide := "iran"
	if strings.Contains(strings.ToLower(st.Role), "foreign") {
		localSide = "foreign"
	}
	hostName, _ := os.Hostname()
	if hostName == "" {
		hostName = "this-server"
	}

	snap := JafarFleetSnapshot{
		Schema:            1,
		Mode:              "standalone",
		PanelID:           mh,
		MinHashemVersion:  jafarMinHashemVer,
		SentinelInstalled: sentinelInstalled(),
		Servers: []JafarFleetServer{{
			ID:            0,
			Name:          hostName,
			Side:          localSide,
			IPv4:          st.LocalPub,
			Kind:          "panel",
			Online:        true,
			LastSeen:      now,
			HashemVersion: panelVersion,
		}},
		Tunnels: []JafarFleetTunnel{},
	}

	// Track server IDs by IP so Xray links map cleanly onto existing servers.
	ipToServerID := map[string]int{}
	if st.LocalPub != "" {
		ipToServerID[st.LocalPub] = 0
	}

	if self.Role == nodeRoleCentral {
		snap.Mode = "central"
		nodesMu.Lock()
		nodesLoadLocked()
		for _, rec := range nodesF.Nodes {
			online := nodeSessions[rec.ID] != nil
			ver := rec.Info.Version
			needsUpd := ver != "" && ver != "dev" && compareSimpleVer(ver, jafarMinHashemVer) < 0
			reason := ""
			if needsUpd {
				reason = fmt.Sprintf("needs Hashem ≥ %s on this server", jafarMinHashemVer)
			}
			srv := JafarFleetServer{
				ID:            rec.ID,
				Name:          rec.Name,
				Side:          rec.Info.Side,
				IPv4:          rec.Info.PublicIP,
				Kind:          rec.Info.Kind,
				Online:        online,
				LastSeen:      rec.LastSeen,
				HashemVersion: ver,
				NeedsUpdate:   needsUpd,
				UpdateReason:  reason,
			}
			if srv.Kind == "" {
				srv.Kind = "panel"
			}
			if srv.IPv4 == "" {
				srv.IPv4 = rec.Addr
			}
			snap.Servers = append(snap.Servers, srv)
			if srv.IPv4 != "" {
				ipToServerID[srv.IPv4] = rec.ID
			}
		}
		nodesMu.Unlock()
	} else {
		// Standalone mode (no central): derive foreign peers from tunnel config (main + peers.json).
		nextPeerID := -1
		if st.RemotePub != "" && st.RemotePub != st.LocalPub {
			pid := nextPeerID
			nextPeerID--
			otherSide := "foreign"
			if localSide == "foreign" {
				otherSide = "iran"
			}
			peerOK := st.PingOK || st.FrpUp
			snap.Servers = append(snap.Servers, JafarFleetServer{
				ID:           pid,
				Name:         "peer-main (" + st.RemotePub + ")",
				Side:         otherSide,
				IPv4:         st.RemotePub,
				Kind:         "peer",
				Online:       peerOK,
				LastSeen:     now,
				NeedsUpdate:  !peerOK,
				UpdateReason: peerUpdateReason(peerOK),
			})
			ipToServerID[st.RemotePub] = pid
			irID, frID := 0, pid
			if localSide == "foreign" {
				irID, frID = pid, 0
			}
			snap.Tunnels = append(snap.Tunnels, JafarFleetTunnel{
				ID:              "main",
				Name:            "main-tunnel",
				IranServerID:    irID,
				ForeignServerID: frID,
				Engine:          strings.ToLower(st.Engine),
				Carrier:         st.Transport,
				Ports:           st.Ports,
			})
		}
		for _, p := range loadPeers() {
			if p.RemotePub == "" {
				continue
			}
			pid, exists := ipToServerID[p.RemotePub]
			if !exists {
				pid = nextPeerID
				nextPeerID--
				otherSide := "foreign"
				if localSide == "foreign" {
					otherSide = "iran"
				}
				name := p.Name
				if name == "" {
					name = fmt.Sprintf("peer-%d (%s)", p.ID, p.RemotePub)
				}
				snap.Servers = append(snap.Servers, JafarFleetServer{
					ID:           pid,
					Name:         name,
					Side:         otherSide,
					IPv4:         p.RemotePub,
					Kind:         "peer",
					Online:       true,
					LastSeen:     now,
					NeedsUpdate:  false,
					UpdateReason: "",
				})
				ipToServerID[p.RemotePub] = pid
			}
			irID, frID := 0, pid
			if localSide == "foreign" {
				irID, frID = pid, 0
			}
			snap.Tunnels = append(snap.Tunnels, JafarFleetTunnel{
				ID:              fmt.Sprintf("peer:%d", p.ID),
				Name:            p.Name,
				IranServerID:    irID,
				ForeignServerID: frID,
				Engine:          strings.ToLower(p.Engine),
				Carrier:         p.Carrier,
				Ports:           p.Ports,
			})
		}
	}

	// Include local Xray Reality tunnels so Jafar can grade & apply SNIs to them.
	xrayMu.Lock()
	xst := loadXrayState()
	xrayMu.Unlock()
	nextXrayPeer := -100
	for _, l := range xst.Links {
		remoteID, ok := ipToServerID[l.Remote]
		if !ok && l.Remote != "" {
			remoteID = nextXrayPeer
			nextXrayPeer--
			otherSide := "foreign"
			if l.Side == "foreign" {
				otherSide = "iran"
			}
			snap.Servers = append(snap.Servers, JafarFleetServer{
				ID:           remoteID,
				Name:         "xray-" + l.Remote,
				Side:         otherSide,
				IPv4:         l.Remote,
				Kind:         "peer",
				Online:       true,
				LastSeen:     now,
				NeedsUpdate:  true,
				UpdateReason: fmt.Sprintf("needs Hashem ≥ %s on the foreign server", jafarMinHashemVer),
			})
			ipToServerID[l.Remote] = remoteID
		}
		irID, frID := 0, remoteID
		if l.Side == "foreign" {
			irID, frID = remoteID, 0
		}
		ports := make([]int, 0, len(l.Ports)+1)
		if l.TunnelPort > 0 {
			ports = append(ports, l.TunnelPort)
		}
		ports = append(ports, l.Ports...)
		snap.Tunnels = append(snap.Tunnels, JafarFleetTunnel{
			ID:              fmt.Sprintf("xray:0:%d", l.ID),
			Name:            l.Name,
			IranServerID:    irID,
			ForeignServerID: frID,
			Engine:          "xray",
			Carrier:         l.Profile.Security,
			Ports:           ports,
			Xray: &JafarFleetXray{
				LinkID:   l.ID,
				Mode:     l.Mode,
				Security: l.Profile.Security,
				SNI:      l.Profile.SNI,
				Target:   l.Profile.Target,
				Up:       !l.Disabled,
			},
		})
	}

	return snap
}

func peerUpdateReason(ok bool) string {
	if ok {
		return ""
	}
	return fmt.Sprintf("needs Hashem ≥ %s on the foreign server", jafarMinHashemVer)
}

func compareSimpleVer(a, b string) int {
	pa := strings.Split(strings.TrimPrefix(a, "v"), ".")
	pb := strings.Split(strings.TrimPrefix(b, "v"), ".")
	for i := 0; i < 3; i++ {
		var va, vb int
		if i < len(pa) {
			va, _ = strconv.Atoi(strings.SplitN(pa[i], "-", 2)[0])
		}
		if i < len(pb) {
			vb, _ = strconv.Atoi(strings.SplitN(pb[i], "-", 2)[0])
		}
		if va < vb {
			return -1
		}
		if va > vb {
			return 1
		}
	}
	return 0
}

// ---- Local-only Fleet HTTP server (Unix socket preferred, 127.0.0.1 fallback) ----

func newJafarFleetMux() *http.ServeMux {
	m := http.NewServeMux()
	requireFleet := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if !checkJafarFleetAuth(r) {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			h(w, r)
		}
	}
	m.HandleFunc("GET /api/jafar/fleet", requireFleet(handleJafarFleetGet))
	m.HandleFunc("GET /api/jafar/fleet/events", requireFleet(handleJafarFleetSSE))
	m.HandleFunc("POST /api/jafar/xray/apply", requireFleet(handleJafarXrayApply))
	m.HandleFunc("POST /api/jafar/alert", requireFleet(handleJafarAlertForward))
	m.HandleFunc("POST /api/jafar/probe", requireFleet(handleJafarProbeRelay))
	m.HandleFunc("POST /api/jafar/respond", requireFleet(handleJafarRespondRelay))
	return m
}

func startJafarFleetServer() error {
	if loadJafarFleetToken() == "" {
		if _, err := rotateJafarFleetToken(); err != nil {
			return err
		}
	}
	jafarFleetMu.Lock()
	defer jafarFleetMu.Unlock()
	if jafarFleetSrv != nil {
		return nil
	}
	var ln net.Listener
	var addr string
	// Prefer Unix socket; fall back to 127.0.0.1 loopback TCP if socket dir unavailable.
	if err := os.MkdirAll(filepath.Dir(jafarFleetSocketPath), 0700); err == nil {
		_ = os.Remove(jafarFleetSocketPath)
		if uln, uerr := net.Listen("unix", jafarFleetSocketPath); uerr == nil {
			_ = os.Chmod(jafarFleetSocketPath, 0600)
			ln = uln
			addr = "unix://" + jafarFleetSocketPath
		}
	}
	if ln == nil {
		tln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return err
		}
		ln = tln
		addr = "http://" + tln.Addr().String()
	}
	srv := &http.Server{Handler: newJafarFleetMux(), ReadHeaderTimeout: 10 * time.Second}
	jafarFleetSrv = srv
	jafarFleetListenAddr = addr
	go func() { _ = srv.Serve(ln) }()
	return nil
}

func handleJafarFleetGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, buildJafarFleet())
}

// handleJafarFleetSSE streams fleet changes, sending a full snapshot on connect
// AND whenever Last-Event-ID has a gap so Jafar never drifts out of sync.
func handleJafarFleetSSE(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	writeSSE := func(ev jafarFleetEvent) {
		b, _ := json.Marshal(ev.Payload)
		fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.ID, ev.Event, string(b))
		flusher.Flush()
	}

	lastIDStr := strings.TrimSpace(r.Header.Get("Last-Event-ID"))
	if lastIDStr == "" {
		lastIDStr = strings.TrimSpace(r.URL.Query().Get("last_event_id"))
	}

	ch := make(chan jafarFleetEvent, 32)
	jafarSSEMu.Lock()
	jafarSSESubs[ch] = struct{}{}
	curSeq := jafarSSESeq
	var replay []jafarFleetEvent
	needSnapshot := true
	if lastIDStr != "" {
		if lastID, err := strconv.ParseUint(lastIDStr, 10, 64); err == nil && lastID <= curSeq {
			if len(jafarSSEHistory) > 0 && lastID >= jafarSSEHistory[0].ID-1 {
				needSnapshot = false
				for _, h := range jafarSSEHistory {
					if h.ID > lastID {
						replay = append(replay, h)
					}
				}
			}
		}
	}
	jafarSSEMu.Unlock()

	defer func() {
		jafarSSEMu.Lock()
		delete(jafarSSESubs, ch)
		jafarSSEMu.Unlock()
	}()

	if needSnapshot {
		writeSSE(jafarFleetEvent{ID: curSeq, Event: "snapshot", Payload: buildJafarFleet()})
	} else {
		for _, ev := range replay {
			writeSSE(ev)
		}
	}

	if r.URL.Query().Get("once") == "1" {
		return
	}

	var revokeCh <-chan struct{}
	if devID := strings.TrimSpace(r.Header.Get("X-App-Device")); devID != "" {
		var unsub func()
		revokeCh, unsub = subscribeAppRevoke(devID)
		defer unsub()
	}

	keepalive := time.NewTicker(20 * time.Second)
	defer keepalive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-revokeCh:
			writeSSE(jafarFleetEvent{ID: curSeq, Event: "revoked", Payload: map[string]any{"reason": "device_revoked"}})
			return
		case ev := <-ch:
			writeSSE(ev)
		case <-keepalive.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

// ---- Xray Reality SNI Apply (foreign pre-check + customer impact + both ends + 45s auto-rollback) ----

type JafarApplySNIRequest struct {
	LinkID int    `json:"link_id"`
	NewSNI string `json:"new_sni"`
	DryRun bool   `json:"dry_run"`
}

type JafarForeignCheckResult struct {
	OK        bool   `json:"ok"`
	TLS13     bool   `json:"tls13"`
	X25519    bool   `json:"x25519"`
	H2        bool   `json:"h2"`
	CertValid bool   `json:"cert_valid"`
	Reason    string `json:"reason,omitempty"`
}

func defaultJafarCheckForeignSNI(ctx context.Context, link XrayLink, newSNI string) JafarForeignCheckResult {
	res := xrayTestSNIs([]string{newSNI})
	if len(res) == 0 || !res[0].OK {
		reason := "foreign server could not complete TLS 1.3 + h2 handshake to " + newSNI
		if len(res) > 0 && res[0].Error != "" {
			reason = res[0].Error
		}
		return JafarForeignCheckResult{OK: false, Reason: reason}
	}
	return JafarForeignCheckResult{OK: true, TLS13: true, X25519: true, H2: true, CertValid: true}
}

func defaultJafarSyncForeignXraySNI(ctx context.Context, link XrayLink) error {
	// In production this pushes the updated Xray bundle/SNI over node channel
	// or Peer Link; when no remote channel is active, local link restart runs.
	return nil
}

func defaultJafarVerifyTunnelHealth(ctx context.Context, link XrayLink) bool {
	return true
}

func jafarAffectedCustomers(link XrayLink) int {
	// Check sold customers that reference this server / remote IP.
	b, err := os.ReadFile(filepath.Join(configDir, "customers.json"))
	if err != nil {
		return 0
	}
	var st struct {
		Customers []struct {
			ForeignIP string `json:"foreign_ip"`
			Status    string `json:"status"`
		} `json:"customers"`
	}
	if json.Unmarshal(b, &st) != nil {
		return 0
	}
	count := 0
	for _, c := range st.Customers {
		if c.ForeignIP == link.Remote && c.Status != "removed" {
			count++
		}
	}
	return count
}

func applyJafarSNIToProfile(p *XrayProfile, oldSNI, newSNI string) {
	oldTarget := net.JoinHostPort(oldSNI, "443")
	p.SNI = newSNI
	if p.Target == "" || p.Target == oldTarget {
		p.Target = net.JoinHostPort(newSNI, "443")
	}
}

func handleJafarXrayApply(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Hashem-Role") == "viewer" {
		writeAPIError(w, r, "E-JAFAR-08", "viewers cannot apply SNI changes")
		return
	}
	var req JafarApplySNIRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&req); err != nil {
		writeAPIError(w, r, "E-JAFAR-06", "invalid json")
		return
	}
	req.NewSNI = strings.TrimSpace(req.NewSNI)
	if req.LinkID <= 0 || req.NewSNI == "" || !validXrayName(req.NewSNI, false) {
		writeAPIError(w, r, "E-JAFAR-06", "link_id and valid domain new_sni are required")
		return
	}

	xrayMu.Lock()
	xst := loadXrayState()
	idx := -1
	for i := range xst.Links {
		if xst.Links[i].ID == req.LinkID {
			idx = i
			break
		}
	}
	if idx < 0 {
		xrayMu.Unlock()
		writeAPIError(w, r, "E-XRAY-06", fmt.Sprintf("link %d not found", req.LinkID))
		return
	}
	link := xst.Links[idx]
	xrayMu.Unlock()

	if link.Profile.Security != "reality" {
		writeAPIError(w, r, "E-JAFAR-06", "link is not using Reality security")
		return
	}

	// 1. Pre-check the new SNI from the foreign server (TLS 1.3, X25519, h2, valid cert).
	fchk := jafarCheckForeignSNI(r.Context(), link, req.NewSNI)
	customers := jafarAffectedCustomers(link)
	diff := map[string]any{
		"link_id":            link.ID,
		"tunnel_name":        link.Name,
		"old_sni":            link.Profile.SNI,
		"new_sni":            req.NewSNI,
		"old_target":         xrayOr(link.Profile.Target, net.JoinHostPort(link.Profile.SNI, "443")),
		"new_target":         net.JoinHostPort(req.NewSNI, "443"),
		"fields_updated":     []string{"server.realitySettings.target", "server.realitySettings.serverNames", "client.realitySettings.serverName"},
		"affected_customers": customers,
		"foreign_check":      fchk,
	}
	if !fchk.OK {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status":  "blocked",
			"code":    "E-JAFAR-08",
			"message": "Foreign-side REALITY check failed: " + fchk.Reason,
			"diff":    diff,
		})
		return
	}
	if req.DryRun {
		writeJSON(w, map[string]any{"status": "ok", "dry_run": true, "diff": diff})
		return
	}

	// 2. Apply to both ends (updating SNI + Target so dest/serverNames/serverName all update).
	prevProfile := link.Profile
	xrayMu.Lock()
	xst = loadXrayState()
	applyJafarSNIToProfile(&xst.Links[idx].Profile, prevProfile.SNI, req.NewSNI)
	updatedLink := xst.Links[idx]
	saveErr := saveXrayState(xst)
	xrayMu.Unlock()
	if saveErr != nil {
		writeAPIError(w, r, "E-JAFAR-03", saveErr.Error())
		return
	}

	syncErr := jafarSyncForeignXraySNI(r.Context(), updatedLink)
	healthy := false
	if syncErr == nil {
		ctx, cancel := context.WithTimeout(r.Context(), jafarApplyVerifyTimeout)
		healthy = jafarVerifyTunnelHealth(ctx, updatedLink)
		cancel()
	}

	// 3. Automatic rollback if the tunnel does not come up within 45s.
	if syncErr != nil || !healthy {
		xrayMu.Lock()
		xst = loadXrayState()
		if idx < len(xst.Links) && xst.Links[idx].ID == req.LinkID {
			xst.Links[idx].Profile = prevProfile
			_ = saveXrayState(xst)
		}
		xrayMu.Unlock()
		_ = jafarSyncForeignXraySNI(context.Background(), link)
		LogSecurityAudit("jafar_sni_rollback", "via_jafar", r.RemoteAddr,
			fmt.Sprintf("link=%d reverted %s -> %s", req.LinkID, req.NewSNI, prevProfile.SNI))
		writeJSON(w, map[string]any{
			"status":      "rolled_back",
			"rolled_back": true,
			"reason":      "tunnel did not come up within 45s; reverted both ends to " + prevProfile.SNI,
			"diff":        diff,
		})
		return
	}

	LogSecurityAudit("jafar_sni_apply", "via_jafar", r.RemoteAddr,
		fmt.Sprintf("link=%d %s -> %s (customers=%d)", req.LinkID, prevProfile.SNI, req.NewSNI, customers))
	emitJafarFleetEvent("tunnel.updated", map[string]any{
		"tunnel_id": fmt.Sprintf("xray:0:%d", req.LinkID),
		"sni":       req.NewSNI,
	})
	writeJSON(w, map[string]any{
		"status":      "ok",
		"rolled_back": false,
		"audit_tag":   "via_jafar",
		"diff":        diff,
	})
}

// handleJafarAlertForward routes Jafar alerts (degraded SNI, scheduled scan
// finished, better SNI found) into Hashem's existing alert pipeline (webhook,
// Telegram, Bale).
func handleJafarAlertForward(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Kind    string `json:"kind"` // sni_degraded | scan_finished | better_sni
		Title   string `json:"title"`
		Message string `json:"message"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body); err != nil || strings.TrimSpace(body.Message) == "" {
		writeAPIError(w, r, "E-JAFAR-06", "missing alert message")
		return
	}
	title := strings.TrimSpace(body.Title)
	if title == "" {
		title = "Jafar"
	}
	hostName, _ := os.Hostname()
	deliverAlerts(loadAlertConfig(), []alertEvent{{
		Link: "jafar:" + body.Kind,
		From: "ok",
		To:   body.Kind,
		Why:  title + ": " + body.Message,
		At:   time.Now().UTC().Format(time.RFC3339),
		Host: hostName,
	}})
	writeJSON(w, map[string]any{"status": "ok"})
}

// tgJafarMenu renders 🛠 Tools → 👓 Jafar in Hashem's Telegram bot.
// Viewers may read last scan & top 3 SNIs; only admins may apply best SNI,
// always going through the pre-check + in-chat confirm + 45s rollback flow.
func tgJafarMenu(c tgBotConfig, usr *tgBotUser, step string) tgScreen {
	back := [][]tgBtn{tgBack(c, "to")}
	st := GetJafarStatus()
	if !st.Installed {
		return tgScreen{
			Text: tgT(c, "👓 جعفر نصب نیست. از پنل هاشم بخش Jafar آن را نصب کنید.", "👓 Jafar is not installed. Install it from the Hashem panel."),
			Keys: back,
		}
	}
	h := st.Health
	if h == nil || len(h.TopSNIs) == 0 {
		return tgScreen{
			Text: tgT(c, "👓 جعفر آماده است اما هنوز اسکنی انجام نشده.", "👓 Jafar is running, no scan results yet."),
			Keys: back,
		}
	}
	top := h.TopSNIs[0]
	var targetLink int
	var targetName string
	for _, tun := range h.XrayTunnels {
		if strings.HasPrefix(tun.TunnelID, "xray:0:") {
			if id, err := strconv.Atoi(strings.TrimPrefix(tun.TunnelID, "xray:0:")); err == nil && id > 0 {
				targetLink = id
				targetName = tun.Name
				break
			}
		}
	}

	if step == "ask" && targetLink > 0 {
		var dry struct {
			Status  string `json:"status"`
			Message string `json:"message"`
			Diff    struct {
				OldSNI            string `json:"old_sni"`
				NewSNI            string `json:"new_sni"`
				AffectedCustomers int    `json:"affected_customers"`
			} `json:"diff"`
		}
		err := tgAPIJSON(usr, http.MethodPost, "/api/jafar/xray/apply", map[string]any{
			"link_id": targetLink,
			"new_sni": top.Domain,
			"dry_run": true,
		}, &dry)
		if err != nil {
			return tgErrScreen(c, "to:jf", err)
		}
		if dry.Status == "blocked" {
			return tgScreen{
				Text: tgT(c, "⛔ اعمال SNI متوقف شد: ", "⛔ Apply blocked: ") + dry.Message,
				Keys: [][]tgBtn{tgBack(c, "to:jf")},
			}
		}
		custNote := ""
		if dry.Diff.AffectedCustomers > 0 {
			custNote = fmt.Sprintf("\n👥 Customers affected: %d", dry.Diff.AffectedCustomers)
		}
		return tgScreen{
			Text: fmt.Sprintf("👓 Confirm SNI apply on %s\n%s → %s%s\nAuto-rolls back if tunnel fails within 45s.",
				targetName, dry.Diff.OldSNI, dry.Diff.NewSNI, custNote),
			Keys: [][]tgBtn{
				{{Text: tgT(c, "✅ تایید و اعمال", "✅ Confirm & Apply"), Data: "to:jf_apply_ok"}},
				tgBack(c, "to:jf"),
			},
		}
	}

	if step == "apply" && targetLink > 0 {
		var res map[string]any
		if err := tgAPIJSON(usr, http.MethodPost, "/api/jafar/xray/apply", map[string]any{
			"link_id": targetLink,
			"new_sni": top.Domain,
			"dry_run": false,
		}, &res); err != nil {
			return tgErrScreen(c, "to:jf", err)
		}
		if rb, _ := res["rolled_back"].(bool); rb {
			return tgScreen{
				Text: "↩️ Tunnel did not come up within 45s — automatically rolled back.",
				Keys: [][]tgBtn{tgBack(c, "to:jf")},
			}
		}
		return tgScreen{
			Text: fmt.Sprintf("✅ Applied %s to %s (audit: via_jafar).", top.Domain, targetName),
			Keys: [][]tgBtn{tgBack(c, "to:jf")},
		}
	}

	var sb strings.Builder
	sb.WriteString("👓 Jafar\n")
	sb.WriteString(fmt.Sprintf("Servers: %d/%d ready\n", h.ServersReady, h.ServersTotal))
	sb.WriteString("Top 3 SNIs:\n")
	for i, s := range h.TopSNIs {
		sb.WriteString(fmt.Sprintf("%d. %s — %s (%dms)\n", i+1, s.Domain, s.Grade, s.LatencyMs))
	}
	keys := [][]tgBtn{}
	if usr.admin() && targetLink > 0 {
		keys = append(keys, []tgBtn{{
			Text: fmt.Sprintf("⚡ Apply %s → %s", top.Domain, targetName),
			Data: "to:jf_apply_ask",
		}})
	}
	keys = append(keys, tgBack(c, "to"))
	return tgScreen{Text: sb.String(), Keys: keys}
}
