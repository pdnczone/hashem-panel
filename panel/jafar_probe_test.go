package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestJafar_ProbePushSafetyGuardsAndResponder(t *testing.T) {
	setupHermeticJafarEnv(t)
	oldState, oldCPU, oldAuto, oldSwap, oldExec := jafarProbeStateDir, jafarCurrentCPUPct, jafarAutopilotBusy, jafarCarrierSwapBusy, jafarExecProbeCommand
	t.Cleanup(func() {
		jafarProbeStateDir, jafarCurrentCPUPct, jafarAutopilotBusy, jafarCarrierSwapBusy, jafarExecProbeCommand = oldState, oldCPU, oldAuto, oldSwap, oldExec
	})
	jafarProbeStateDir = filepath.Join(t.TempDir(), "probe-state")

	// 1. Push rejects bad SHA-256 and accepts valid SHA-256.
	fakeBin := []byte("#!/bin/sh\necho '{\"domain\":\"www.hetzner.com\",\"passed\":true,\"latency_ms\":74}'\n")
	sum := sha256.Sum256(fakeBin)
	goodHex := hex.EncodeToString(sum[:])

	badPayload, _ := json.Marshal(JafarProbePushReq{
		Version: "0.1.0",
		Arch:    runtime.GOARCH,
		SHA256:  strings.Repeat("f", 64),
		Binary:  base64.StdEncoding.EncodeToString(fakeBin),
	})
	if _, err := nodeJafarProbePush(badPayload); err == nil {
		t.Fatal("expected probe push with bad SHA-256 to fail")
	}

	goodPayload, _ := json.Marshal(JafarProbePushReq{
		Version: "0.1.0",
		Arch:    runtime.GOARCH,
		SHA256:  goodHex,
		Binary:  base64.StdEncoding.EncodeToString(fakeBin),
	})
	if _, err := nodeJafarProbePush(goodPayload); err != nil {
		t.Fatalf("expected valid probe push to succeed: %v", err)
	}
	if err := verifyInstalledJafarProbe(); err != nil {
		t.Fatalf("verifyInstalledJafarProbe failed: %v", err)
	}

	// 2. Probe pauses during Autopilot / carrier swap.
	jobRaw, _ := json.Marshal(JafarProbeJob{JobID: "j1", Domains: []string{"www.hetzner.com"}})
	jafarAutopilotBusy = func() bool { return true }
	jafarCurrentCPUPct = func() float64 { return 20 }
	resPaused, err := nodeJafarProbe(jobRaw)
	if err != nil || !strings.Contains(string(resPaused), `"status":"paused"`) {
		t.Fatalf("expected paused during Autopilot, got err=%v body=%s", err, resPaused)
	}

	// 3. Probe throttles above 70% CPU ceiling.
	jafarAutopilotBusy = func() bool { return false }
	jafarCurrentCPUPct = func() float64 { return 82.5 }
	resCPU, err := nodeJafarProbe(jobRaw)
	if err != nil || !strings.Contains(string(resCPU), `"status":"throttled"`) {
		t.Fatalf("expected throttled above 70%% CPU, got err=%v body=%s", err, resCPU)
	}

	// 4. Normal probe executes and returns JSONL lines.
	jafarCurrentCPUPct = func() float64 { return 18.0 }
	jafarExecProbeCommand = func(ctx context.Context, job JafarProbeJob) ([]byte, error) {
		return []byte("{\"domain\":\"www.hetzner.com\",\"passed\":true,\"latency_ms\":74}\n"), nil
	}
	resOK, err := nodeJafarProbe(jobRaw)
	if err != nil || !strings.Contains(string(resOK), "www.hetzner.com") {
		t.Fatalf("expected probe JSONL result, got err=%v body=%s", err, resOK)
	}

	// 5. Responder allocates free port in 41000-49999 and stops cleanly.
	startRaw, _ := json.Marshal(JafarRespondReq{SessionID: "sess-12345678", TTLSec: 30})
	respRaw, err := nodeJafarRespond(startRaw)
	if err != nil {
		t.Fatalf("responder start failed: %v", err)
	}
	var resp JafarRespondRes
	if err := json.Unmarshal(respRaw, &resp); err != nil || resp.Port < 41000 || resp.Port > 49999 {
		t.Fatalf("unexpected responder port: %+v", resp)
	}
	stopRaw, _ := json.Marshal(JafarRespondReq{SessionID: "sess-12345678", Stop: true})
	if _, err := nodeJafarRespond(stopRaw); err != nil {
		t.Fatalf("responder stop failed: %v", err)
	}
}
