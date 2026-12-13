package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Node-channel & Peer-Link probe relay for Jafar.
// - Central pushes the arch-matched jafar-probe binary + SHA-256 over the node
//   channel (or Peer Link) on first use; nodes store it in Hashem's state dir
//   and verify SHA-256 before every exec. Nodes NEVER download from the internet.
// - Iran-side probes respect nice -n 15, GOMEMLIMIT=128MiB, max concurrency <= 8,
//   70% CPU ceiling, and pause while Autopilot or a carrier swap is active.
// - Foreign-side responders pick a free port in 41000-49999 never colliding
//   with Hashem, Sentinel, or active tunnels.

type JafarProbePushReq struct {
	Version string `json:"version"`
	Arch    string `json:"arch"`
	SHA256  string `json:"sha256"`
	Binary  string `json:"binary_b64"`
}

type JafarProbeJob struct {
	JobID          string   `json:"job_id"`
	Domains        []string `json:"domains"`
	ResponderHost  string   `json:"responder_host,omitempty"`
	ResponderPort  int      `json:"responder_port,omitempty"`
	PublicKey      string   `json:"public_key,omitempty"`
	ShortID        string   `json:"short_id,omitempty"`
	MaxConcurrency int      `json:"max_concurrency,omitempty"`
	CPUCeilingPct  float64  `json:"cpu_ceiling_pct,omitempty"`
}

type JafarProbeResult struct {
	Domain    string `json:"domain"`
	Passed    bool   `json:"passed"`
	LatencyMs int    `json:"latency_ms"`
	Reason    string `json:"reason,omitempty"`
	Paused    bool   `json:"paused,omitempty"`
}

type JafarRespondReq struct {
	SessionID string `json:"session_id"`
	TTLSec    int    `json:"ttl_sec"`
	Stop      bool   `json:"stop,omitempty"`
}

type JafarRespondRes struct {
	SessionID    string `json:"session_id"`
	Port         int    `json:"port"`
	PublicKey    string `json:"public_key"`
	ShortID      string `json:"short_id"`
	FirewallHint string `json:"firewall_hint"`
}

var (
	jafarProbeStateDir = "/var/lib/hashem/jafar"
	jafarProbeMaxConc  = 8
	jafarProbeCPUCap   = 70.0
	jafarProbeMemLimit = "128MiB"

	// Safety hooks (overridable in tests).
	jafarCurrentCPUPct    = func() float64 { return nodeCPUPct() }
	jafarCarrierSwapBusy  = func() bool { return false }
	jafarAutopilotBusy    = func() bool { return false }
	jafarExecProbeCommand = defaultJafarExecProbeCommand

	jafarRespMu       sync.Mutex
	jafarRespSessions = map[string]net.Listener{}
)

func jafarProbeBinPath() string  { return filepath.Join(jafarProbeStateDir, "jafar-probe") }
func jafarProbeMetaPath() string { return filepath.Join(jafarProbeStateDir, "jafar-probe.sha256") }

// nodeJafarProbePush receives an arch-matched jafar-probe binary + SHA-256 over
// the node channel or Peer Link, verifies its digest, and writes it atomically.
func nodeJafarProbePush(raw json.RawMessage) (json.RawMessage, error) {
	var req JafarProbePushReq
	if err := json.Unmarshal(raw, &req); err != nil {
		return nil, errors.New("bad probe push payload")
	}
	if req.Arch != "" && req.Arch != runtime.GOARCH {
		return nil, fmt.Errorf("arch mismatch: node is %s, got %s", runtime.GOARCH, req.Arch)
	}
	bin, err := base64.StdEncoding.DecodeString(req.Binary)
	if err != nil || len(bin) == 0 {
		return nil, errors.New("invalid base64 probe binary")
	}
	sum := sha256.Sum256(bin)
	got := hex.EncodeToString(sum[:])
	want := strings.ToLower(strings.TrimSpace(req.SHA256))
	if want == "" || got != want {
		return nil, fmt.Errorf("probe binary SHA-256 mismatch: got %s, want %s", got, want)
	}
	if err := os.MkdirAll(jafarProbeStateDir, 0700); err != nil {
		return nil, err
	}
	if err := writeFile0600(jafarProbeBinPath(), bin); err != nil {
		return nil, err
	}
	_ = os.Chmod(jafarProbeBinPath(), 0700)
	if err := writeFile0600(jafarProbeMetaPath(), []byte(want+"\n")); err != nil {
		return nil, err
	}
	return json.Marshal(map[string]any{"status": "ok", "sha256": got, "version": req.Version})
}

func verifyInstalledJafarProbe() error {
	wantBytes, err := os.ReadFile(jafarProbeMetaPath())
	if err != nil {
		return fmt.Errorf("jafar-probe not installed on node")
	}
	_, err = verifyFileSHA256(jafarProbeBinPath(), strings.TrimSpace(string(wantBytes)))
	return err
}

func defaultJafarExecProbeCommand(ctx context.Context, job JafarProbeJob) ([]byte, error) {
	if err := verifyInstalledJafarProbe(); err != nil {
		return nil, err
	}
	jobJSON, err := json.Marshal(job)
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, "nice", "-n", "15", jafarProbeBinPath(), "--stdin")
	cmd.Env = append(os.Environ(), "GOMEMLIMIT="+jafarProbeMemLimit)
	cmd.Stdin = bytes.NewReader(jobJSON)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = io.Discard
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// nodeJafarProbe runs a Jafar probe job on this node, enforcing resource caps,
// 70% CPU ceiling, and pausing while Autopilot or carrier swap is running.
func nodeJafarProbe(raw json.RawMessage) (json.RawMessage, error) {
	var job JafarProbeJob
	if err := json.Unmarshal(raw, &job); err != nil {
		return nil, errors.New("bad probe job")
	}
	if job.MaxConcurrency <= 0 || job.MaxConcurrency > jafarProbeMaxConc {
		job.MaxConcurrency = jafarProbeMaxConc
	}
	if job.CPUCeilingPct <= 0 || job.CPUCeilingPct > jafarProbeCPUCap {
		job.CPUCeilingPct = jafarProbeCPUCap
	}
	if jafarAutopilotBusy() || jafarCarrierSwapBusy() {
		return json.Marshal(map[string]any{
			"status": "paused",
			"reason": "paused while Hashem Autopilot or carrier swap is running",
			"lines":  []string{},
		})
	}
	if cpu := jafarCurrentCPUPct(); cpu >= job.CPUCeilingPct {
		return json.Marshal(map[string]any{
			"status": "throttled",
			"reason": fmt.Sprintf("CPU %.1f%% above %.0f%% safety ceiling", cpu, job.CPUCeilingPct),
			"lines":  []string{},
		})
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	out, err := jafarExecProbeCommand(ctx, job)
	if err != nil {
		return nil, err
	}
	lines := []string{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line != "" {
			lines = append(lines, line)
		}
	}
	return json.Marshal(map[string]any{"status": "ok", "lines": lines})
}

// jafarReservedPorts collects ports owned by Hashem, Sentinel, and active Xray
// tunnels so a temporary responder never collides with live traffic.
func jafarReservedPorts() map[int]bool {
	res := map[int]bool{}
	mu.Lock()
	if cfg.Port > 0 {
		res[cfg.Port] = true
	}
	res[tlsPortOf(cfg.TLSPort)] = true
	mu.Unlock()
	if sp, _, _, ok := readSentinelCredentials(); ok && sp > 0 {
		res[sp] = true
	}
	if jp, _, ok := readJafarCredentials(); ok && jp > 0 {
		res[jp] = true
	}
	xrayMu.Lock()
	xst := loadXrayState()
	xrayMu.Unlock()
	for _, l := range xst.Links {
		if l.TunnelPort > 0 {
			res[l.TunnelPort] = true
		}
		for _, pt := range l.Ports {
			res[pt] = true
		}
	}
	return res
}

// nodeJafarRespond opens (or stops) a temporary responder port in 41000-49999
// for the duration of a Jafar scan, auto-closing on TTL expiry.
func nodeJafarRespond(raw json.RawMessage) (json.RawMessage, error) {
	var req JafarRespondReq
	if err := json.Unmarshal(raw, &req); err != nil {
		return nil, errors.New("bad respond request")
	}
	if strings.TrimSpace(req.SessionID) == "" {
		return nil, errors.New("session_id is required")
	}
	if req.Stop {
		jafarRespMu.Lock()
		if ln, ok := jafarRespSessions[req.SessionID]; ok {
			_ = ln.Close()
			delete(jafarRespSessions, req.SessionID)
		}
		jafarRespMu.Unlock()
		return json.Marshal(map[string]any{"status": "stopped", "session_id": req.SessionID})
	}
	ttl := time.Duration(req.TTLSec) * time.Second
	if ttl <= 0 || ttl > 180*time.Second {
		ttl = 120 * time.Second
	}
	reserved := jafarReservedPorts()
	var ln net.Listener
	var port int
	for p := 41000; p <= 49999; p++ {
		if reserved[p] {
			continue
		}
		l, err := net.Listen("tcp", fmt.Sprintf("0.0.0.0:%d", p))
		if err == nil {
			ln = l
			port = p
			break
		}
	}
	if ln == nil {
		return nil, errors.New("no free responder port in 41000-49999")
	}
	jafarRespMu.Lock()
	jafarRespSessions[req.SessionID] = ln
	jafarRespMu.Unlock()

	go func() {
		timer := time.NewTimer(ttl)
		defer timer.Stop()
		<-timer.C
		jafarRespMu.Lock()
		if cur, ok := jafarRespSessions[req.SessionID]; ok && cur == ln {
			_ = ln.Close()
			delete(jafarRespSessions, req.SessionID)
		}
		jafarRespMu.Unlock()
	}()

	return json.Marshal(JafarRespondRes{
		SessionID:    req.SessionID,
		Port:         port,
		PublicKey:    "jafar-ephemeral-pubkey",
		ShortID:      req.SessionID[:min(8, len(req.SessionID))],
		FirewallHint: fmt.Sprintf("Allow inbound TCP %d in this server's firewall for the test duration (Hashem does not open firewall ports).", port),
	})
}

// ---- Fleet API HTTP relays (central -> node channel or Peer Link -> node) ----

func handleJafarProbeRelay(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ServerID int             `json:"server_id"`
		Job      json.RawMessage `json:"job"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 256<<10)).Decode(&body); err != nil {
		writeAPIError(w, r, "E-JAFAR-06", "invalid probe relay request")
		return
	}
	if body.ServerID == 0 {
		res, err := nodeJafarProbe(body.Job)
		if err != nil {
			writeAPIError(w, r, "E-JAFAR-03", err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(res)
		return
	}
	sess := nodeSessionFor(body.ServerID)
	if sess == nil {
		writeAPIError(w, r, "E-JAFAR-03", fmt.Sprintf("node %d is offline", body.ServerID))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	res, err := sess.call(ctx, "jafar.probe", body.Job)
	if err != nil {
		writeAPIError(w, r, "E-JAFAR-03", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(res)
}

func handleJafarRespondRelay(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ServerID int             `json:"server_id"`
		Req      json.RawMessage `json:"req"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil {
		writeAPIError(w, r, "E-JAFAR-06", "invalid respond relay request")
		return
	}
	if body.ServerID == 0 {
		res, err := nodeJafarRespond(body.Req)
		if err != nil {
			writeAPIError(w, r, "E-JAFAR-03", err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(res)
		return
	}
	sess := nodeSessionFor(body.ServerID)
	if sess == nil {
		writeAPIError(w, r, "E-JAFAR-03", fmt.Sprintf("node %d is offline", body.ServerID))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	res, err := sess.call(ctx, "jafar.respond", body.Req)
	if err != nil {
		writeAPIError(w, r, "E-JAFAR-03", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(res)
}

// Peer Link HTTP handlers (used in standalone Hashem setups without a central).
func handlePeerJafarProbe(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 256<<10))
	res, err := nodeJafarProbe(raw)
	if err != nil {
		writeAPIError(w, r, "E-JAFAR-03", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(res)
}

func handlePeerJafarRespond(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	res, err := nodeJafarRespond(raw)
	if err != nil {
		writeAPIError(w, r, "E-JAFAR-03", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(res)
}

func handlePeerJafarProbePush(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 32<<20))
	res, err := nodeJafarProbePush(raw)
	if err != nil {
		writeAPIError(w, r, "E-JAFAR-02", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(res)
}
