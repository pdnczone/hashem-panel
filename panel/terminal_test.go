package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/gorilla/websocket"
)

func TestRedactTermLine(t *testing.T) {
	cases := []struct{ in, mustNot string }{
		{"mysql -u root -pSuperSecret123", "SuperSecret123"},
		{"mysql -u root -p SuperSecret123", "SuperSecret123"},
		{"export secret=TopSecret999", "TopSecret999"},
		{"curl -H 'Authorization: Bearer eyJhbGciOi.payload.sig' https://x", "eyJhbGciOi"},
		{"frpc --token mySecretTok", "mySecretTok"},
	}
	for _, tc := range cases {
		got := redactTermLine(tc.in)
		if strings.Contains(got, tc.mustNot) {
			t.Errorf("redactTermLine(%q) leaked %q -> %q", tc.in, tc.mustNot, got)
		}
	}
}

func TestTermSessConcurrentWriteJSON(t *testing.T) {
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	done := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		s := &termSess{id: "test", conn: c, closed: make(chan struct{})}
		var wg sync.WaitGroup
		for i := 0; i < 8; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for j := 0; j < 20; j++ {
					_ = s.writeJSON(termMsg{V: termProtoV, T: "out", D: "b2s="})
				}
			}()
		}
		wg.Wait()
		close(done)
	}))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	c, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	go func() {
		for {
			if _, _, err := c.ReadMessage(); err != nil {
				return
			}
		}
	}()
	<-done
}

func TestReadRegularFileLimitedRejectsSpecial(t *testing.T) {
	if _, err := readRegularFileLimited("/dev/zero", 1024); err == nil {
		t.Fatal("expected /dev/zero to be rejected as non-regular file")
	}
	dir := t.TempDir()
	big := filepath.Join(dir, "big.pem")
	if err := os.WriteFile(big, make([]byte, 2048), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readRegularFileLimited(big, 1024); err == nil {
		t.Fatal("expected oversized file to be rejected")
	}
}

func TestBackupTLSCertsKeepsMode0600(t *testing.T) {
	old := configDir
	configDir = t.TempDir()
	defer func() { configDir = old }()
	_ = os.MkdirAll(tlsDir(), 0700)
	_ = os.WriteFile(tlsKeyFile(), []byte("key"), 0600)
	backupTLSCerts()
	fi, err := os.Stat(tlsKeyFile() + ".bak")
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0600 {
		t.Fatalf("backup key mode = %o, want 0600", fi.Mode().Perm())
	}
}
