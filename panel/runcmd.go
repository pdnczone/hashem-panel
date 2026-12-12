package main

import (
	"context"
	"errors"
	"log"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

// cmdRunner executes one external command and returns its output. Tests swap
// the package-level runner to stub the host.
type cmdRunner func(ctx context.Context, name string, args ...string) ([]byte, error)

type stdoutOnlyKey struct{}

// runner is the single seam for external commands that go through runCmdTimeout.
var runner cmdRunner = execRunner

// execRunner is the real implementation: combined output, or stdout only when
// the context was built by runCmdTimeoutOut. Uses its own process group and a
// bounded WaitDelay so timed-out grandchildren cannot hang stdout/stderr pipes.
func execRunner(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			return cmd.Process.Kill()
		}
		return nil
	}
	cmd.WaitDelay = 3 * time.Second
	if ctx.Value(stdoutOnlyKey{}) != nil {
		return cmd.Output()
	}
	return cmd.CombinedOutput()
}

// execStat accumulates per-command counters. buckets is a 60-slot per-second
// ring used for calls_last_60s without storing every call.
type execStat struct {
	calls    uint64
	total    time.Duration
	max      time.Duration
	timeouts uint64
	errors   uint64
	buckets  [60]struct {
		sec int64
		n   uint64
	}
}

var (
	execMu    sync.Mutex
	execStats = map[string]*execStat{}
)

func recordExec(name string, d time.Duration, err error, timedOut bool) {
	now := time.Now().Unix()
	execMu.Lock()
	defer execMu.Unlock()
	s := execStats[name]
	if s == nil {
		s = &execStat{}
		execStats[name] = s
	}
	s.calls++
	s.total += d
	if d > s.max {
		s.max = d
	}
	if timedOut {
		s.timeouts++
	}
	if err != nil {
		s.errors++
	}
	b := &s.buckets[now%60]
	if b.sec != now {
		b.sec, b.n = now, 0
	}
	b.n++
}

// absentIsAnswer: deleting, flushing or checking a firewall rule or chain
// that is not there (iptables exit 1), and deleting a tc qdisc that is not
// there (tc exit 2), is what the cleanup at start does on a server that never
// had them. Every caller that needs the result reads the error itself; a
// [CMD-ERROR] line for each one only buried the real failures.
func absentIsAnswer(name string, args []string, code int) bool {
	switch name {
	case "iptables", "ip6tables":
		if code != 1 {
			return false
		}
		for _, a := range args {
			switch a {
			case "-D", "-F", "-X", "-C":
				return true
			}
		}
	case "tc":
		if code != 2 {
			return false
		}
		for _, a := range args {
			if a == "del" || a == "delete" {
				return true
			}
		}
	}
	return false
}

func runCmdTimeoutCtx(ctx context.Context, timeout time.Duration, name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	out, err := runner(ctx, name, args...)
	timedOut := errors.Is(ctx.Err(), context.DeadlineExceeded)
	var exitErr *exec.ExitError
	answer := errors.As(err, &exitErr) && (exitIsAnswer(name, args, exitErr.ExitCode()) || outputSaysAbsent(name, args, exitErr.ExitCode(), string(out)))
	if answer {
		recordExec(name, time.Since(start), nil, false)
	} else {
		recordExec(name, time.Since(start), err, timedOut)
	}
	if err != nil && !timedOut && !answer {
		var exitCode = -1
		if exitErr != nil {
			exitCode = exitErr.ExitCode()
		}
		trimmed := strings.Join(strings.Fields(string(out)), " ") // one journal line
		if len(trimmed) > 120 {
			trimmed = trimmed[:120] + "..."
		}
		if trimmed != "" {
			log.Printf("[CMD-ERROR] command %q failed (exit %d): %v | output: %s", name, exitCode, err, trimmed)
		} else {
			log.Printf("[CMD-ERROR] command %q failed (exit %d): %v", name, exitCode, err)
		}
	}
	return out, err
}

// outputSaysAbsent: the command looked for, or took away, something that is
// not there, and says so. Every caller that needs to know reads the error
// itself; logged, these were most of a healthy server's [CMD-ERROR] lines:
// the cleanup at start probing chains this server never had (iptables-nft
// 1.8.10 exits 2 for a missing chain, not 1), the hand-made tunnel check
// (`ip link show pdtun`, `nft list table ip pdtun`) every few minutes, and a
// link's teardown finding its unit, table or device already gone. Anything
// else, such as a syntax error or the xtables lock, is still logged.
func outputSaysAbsent(name string, args []string, code int, out string) bool {
	has := func(xs ...string) bool {
		for _, a := range args {
			for _, x := range xs {
				if a == x {
					return true
				}
			}
		}
		return false
	}
	says := func(xs ...string) bool {
		for _, x := range xs {
			if strings.Contains(out, x) {
				return true
			}
		}
		return false
	}
	switch name {
	case "iptables", "ip6tables":
		return (code == 1 || code == 2) && has("-D", "-F", "-X", "-C", "-L", "-S", "-Z", "--delete", "--flush", "--delete-chain", "--check", "--list", "--list-rules") &&
			says("does not exist", "No chain/target/match by that name", "does a matching rule exist")
	case "ip":
		return code == 1 && has("show", "del", "delete") && says("does not exist", "Cannot find device")
	case "nft":
		return code == 1 && len(args) > 0 && (args[0] == "list" || args[0] == "delete" || args[0] == "flush") && says("No such file or directory")
	case "systemctl":
		return len(args) > 0 && (args[0] == "disable" || args[0] == "stop" || args[0] == "reset-failed") && says("does not exist", "not loaded")
	}
	return false
}

// exitIsAnswer reports whether a non-zero exit of this command is its answer
// rather than a failure: `systemctl is-active` exits 3 for a stopped unit and
// 4 for one that is not installed, which the status pollers ask every few
// seconds. Logging those filled the activity stream with false errors. So
// does `ping` exiting 1 for no reply: every caller reports that itself.
func exitIsAnswer(name string, args []string, code int) bool {
	if name == "ping" {
		return code == 1
	}
	if absentIsAnswer(name, args, code) {
		return true
	}
	if name != "systemctl" || len(args) == 0 {
		return false
	}
	switch args[0] {
	case "is-active", "is-enabled", "is-failed":
		return true
	}
	return false
}

// runCmdTimeout runs name with a hard timeout (combined stdout+stderr), counting the
// call in the exec metrics.
func runCmdTimeout(timeout time.Duration, name string, args ...string) ([]byte, error) {
	return runCmdTimeoutCtx(context.Background(), timeout, name, args...)
}

// runCmdTimeoutOut is runCmdTimeout returning stdout only (stderr is dropped).
func runCmdTimeoutOut(timeout time.Duration, name string, args ...string) ([]byte, error) {
	return runCmdTimeoutCtx(context.WithValue(context.Background(), stdoutOnlyKey{}, true), timeout, name, args...)
}

type execStatJSON struct {
	Command      string  `json:"command"`
	Calls        uint64  `json:"calls"`
	AvgMs        float64 `json:"avg_ms"`
	MaxMs        float64 `json:"max_ms"`
	Timeouts     uint64  `json:"timeouts"`
	Errors       uint64  `json:"errors"`
	CallsLast60s uint64  `json:"calls_last_60s"`
}

func execSnapshot() []execStatJSON {
	now := time.Now().Unix()
	execMu.Lock()
	defer execMu.Unlock()
	res := make([]execStatJSON, 0, len(execStats))
	for name, s := range execStats {
		e := execStatJSON{Command: name, Calls: s.calls, MaxMs: ms(s.max), Timeouts: s.timeouts, Errors: s.errors}
		if s.calls > 0 {
			e.AvgMs = ms(s.total) / float64(s.calls)
		}
		for _, b := range s.buckets {
			if now-b.sec < 60 && b.sec <= now {
				e.CallsLast60s += b.n
			}
		}
		res = append(res, e)
	}
	sort.Slice(res, func(i, j int) bool { return res[i].Command < res[j].Command })
	return res
}

func resetExecStats() {
	execMu.Lock()
	execStats = map[string]*execStat{}
	execMu.Unlock()
}

func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }
