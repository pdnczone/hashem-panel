package main

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

// withRunner swaps the command runner for one test and resets exec stats.
func withRunner(t *testing.T, r cmdRunner) {
	t.Helper()
	old := runner
	runner = r
	resetExecStats()
	t.Cleanup(func() { runner = old; resetExecStats() })
}

func execStatFor(name string) (execStatJSON, bool) {
	for _, e := range execSnapshot() {
		if e.Command == name {
			return e, true
		}
	}
	return execStatJSON{}, false
}

func TestRunCmdCountsAndOutput(t *testing.T) {
	withRunner(t, func(ctx context.Context, name string, args ...string) ([]byte, error) {
		if name == "bad" {
			return []byte("boom"), errors.New("exit 1")
		}
		return []byte(strings.Join(args, " ")), nil
	})
	out, err := runCmdTimeout(time.Second, "echo", "a", "b")
	if err != nil || string(out) != "a b" {
		t.Fatalf("got %q %v", out, err)
	}
	out, err = runCmdTimeout(time.Second, "bad")
	if err == nil || string(out) != "boom" {
		t.Fatalf("error output must pass through, got %q %v", out, err)
	}
	e, ok := execStatFor("echo")
	if !ok || e.Calls != 1 || e.Errors != 0 || e.CallsLast60s != 1 {
		t.Fatalf("echo stats: %+v", e)
	}
	if b, _ := execStatFor("bad"); b.Errors != 1 {
		t.Fatalf("bad stats: %+v", b)
	}
}

func TestRunCmdTimeout(t *testing.T) {
	withRunner(t, func(ctx context.Context, name string, args ...string) ([]byte, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	})
	start := time.Now()
	_, err := runCmdTimeout(40*time.Millisecond, "slow")
	if err == nil || time.Since(start) > time.Second {
		t.Fatalf("expected quick timeout, err=%v after %v", err, time.Since(start))
	}
	e, _ := execStatFor("slow")
	if e.Timeouts != 1 || e.Errors != 1 || e.MaxMs < 30 {
		t.Fatalf("slow stats: %+v", e)
	}
}

func TestRunCmdOutSelectsStdoutOnly(t *testing.T) {
	var got bool
	withRunner(t, func(ctx context.Context, name string, args ...string) ([]byte, error) {
		got = ctx.Value(stdoutOnlyKey{}) != nil
		return nil, nil
	})
	_, _ = runCmdTimeoutOut(time.Second, "x")
	if !got {
		t.Fatal("runCmdTimeoutOut must mark the context stdout-only")
	}
	_, _ = runCmdTimeout(time.Second, "x")
	if got {
		t.Fatal("runCmdTimeout must not be stdout-only")
	}
}

func TestRunCmdConcurrent(t *testing.T) {
	withRunner(t, func(ctx context.Context, name string, args ...string) ([]byte, error) { return nil, nil })
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); _, _ = runCmdTimeout(time.Second, "c") }()
	}
	wg.Wait()
	if e, _ := execStatFor("c"); e.Calls != 50 {
		t.Fatalf("calls=%d", e.Calls)
	}
}

func TestRunCmdRealExec(t *testing.T) {
	old := runner
	runner = execRunner
	defer func() { runner = old }()
	out, err := runCmdTimeout(5*time.Second, "sh", "-c", "echo out; echo err 1>&2")
	if err != nil || !strings.Contains(string(out), "out") || !strings.Contains(string(out), "err") {
		t.Fatalf("combined: %q %v", out, err)
	}
	out, _ = runCmdTimeoutOut(5*time.Second, "sh", "-c", "echo out; echo err 1>&2")
	if strings.Contains(string(out), "err") {
		t.Fatalf("stdout-only leaked stderr: %q", out)
	}
}

func TestExitIsAnswer(t *testing.T) {
	for _, c := range []struct {
		name string
		args []string
		code int
		want bool
	}{
		{"systemctl", []string{"is-active", "frps", "frpc"}, 3, true},
		{"systemctl", []string{"is-enabled", "frps"}, 1, true},
		{"systemctl", []string{"restart", "frps"}, 1, false},
		{"systemctl", nil, 1, false},
		{"ip", []string{"is-active"}, 1, false},
		{"ping", []string{"-c", "1", "10.10.10.4"}, 1, true},
		{"ping", []string{"-c", "1", "bad host"}, 2, false},
	} {
		if got := exitIsAnswer(c.name, c.args, c.code); got != c.want {
			t.Errorf("exitIsAnswer(%s %v) = %v, want %v", c.name, c.args, got, c.want)
		}
	}
}

// The [CMD-ERROR] lines of a healthy server (real outputs from Ubuntu 24.04,
// iptables-nft 1.8.10): none of them is a failure.
func TestOutputSaysAbsent(t *testing.T) {
	quiet := []struct {
		name string
		args []string
		code int
		out  string
	}{
		{"iptables", []string{"-w", "5", "-F", "HASHEM_LIMIT"}, 2, "iptables v1.8.10 (nf_tables): Chain 'HASHEM_LIMIT' does not exist Try `iptables -h' or 'iptables --help' for more information."},
		{"ip6tables", []string{"-w", "5", "-X", "HASHEM_LIMIT"}, 2, "ip6tables v1.8.10 (nf_tables): Chain 'HASHEM_LIMIT' does not exist"},
		{"iptables", []string{"-t", "nat", "-S", "HASHEM-CLUSTER-PREROUTING"}, 2, "iptables v1.8.10 (nf_tables): Chain 'HASHEM-CLUSTER-PREROUTING' does not exist"},
		{"iptables", []string{"-n", "-L", "HASHEM_CUST"}, 1, "iptables: No chain/target/match by that name."},
		{"ip", []string{"-d", "link", "show", "dev", "pdtun"}, 1, `Device "pdtun" does not exist.`},
		{"nft", []string{"list", "table", "ip", "pdtun"}, 1, "Error: No such file or directory\nlist table ip pdtun\n                 ^^^^^"},
		{"nft", []string{"delete", "table", "ip", "hashem_g6f1"}, 1, "Error: No such file or directory"},
		{"systemctl", []string{"disable", "--now", "hashem-g6fwd-1"}, 1, "Failed to disable unit: Unit file hashem-g6fwd-1.service does not exist."},
	}
	for _, c := range quiet {
		if !outputSaysAbsent(c.name, c.args, c.code, c.out) {
			t.Errorf("must not be logged: %s %v", c.name, c.args)
		}
	}
	loud := []struct {
		name string
		args []string
		code int
		out  string
	}{
		{"iptables", []string{"-F", "HASHEM_LIMIT"}, 4, "Another app is currently holding the xtables lock"},
		{"iptables", []string{"-A", "INPUT", "-j", "HASHEM_LIMIT"}, 2, "Chain 'HASHEM_LIMIT' does not exist"}, // adding a jump to a missing chain is a bug
		{"iptables", []string{"-D", "INPUT", "-p", "tcp", "--dport", "x"}, 2, "iptables v1.8.10: invalid port/service `x' specified"},
		{"ip", []string{"link", "add", "h6f1", "type", "ip6gre"}, 2, "RTNETLINK answers: File exists"},
		{"nft", []string{"-f", "/etc/gre-panel/g6fwd/1/rules.nft"}, 1, "Error: syntax error"},
		{"systemctl", []string{"restart", "hashem-g6fwd-1"}, 1, "Job for hashem-g6fwd-1.service failed"},
	}
	for _, c := range loud {
		if outputSaysAbsent(c.name, c.args, c.code, c.out) {
			t.Errorf("must still be logged: %s %v", c.name, c.args)
		}
	}
}
