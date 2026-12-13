package main

// Hashem as an NX Panel addon (docs/NX_ADDON_PLAN.md). The contract lives in
// internal/nxaddon; this file mounts it under the panel's base path and adds
// the CLI. Nothing here touches the license.

import (
	"bufio"
	_ "embed"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"

	"github.com/pdnczone/hashem-panel/panel/internal/nxaddon"
)

// nxManifest is a byte-for-byte copy of the repository's nx-addon.json
// (tools/check.sh fails when they differ): NX compares the two.
//
//go:embed nx-addon.json
var nxManifest []byte

var nxAddon = &nxaddon.Addon{
	Locked:  func(r *http.Request) bool { return checkLocked(clientIP(r)) },
	Refused: nxRefused,
	OnEvent: nxEvent,
}

func nxRefused(r *http.Request) {
	ip := clientIP(r)
	recordLoginFailure(ip)
	LogSecurityAudit("nx_setup_refused", "", ip, "wrong NX claim code")
}

func nxEvent(ev nxaddon.Event) error {
	if ev.Event == "panel.addon_removed" {
		LogSecurityAudit("nx_removed", "", "", "removed from the NX panel: credentials dropped")
	}
	return nil
}

// nxMount adds the NX routes under the base path (setup and events need no
// panel login: setup is guarded by the claim code, events by the signature).
func nxMount(mux *http.ServeMux, base string) {
	nxAddon.Dir = configDir
	mux.HandleFunc("GET "+base+"/.well-known/nx-addon.json", nxaddon.ServeManifest(nxManifest))
	mux.HandleFunc("POST "+base+"/nx/setup", func(w http.ResponseWriter, r *http.Request) {
		was := nxAddon.Registered() != nil
		nxAddon.HandleSetup(w, r)
		if c := nxAddon.Registered(); c != nil && !was {
			LogSecurityAudit("nx_registered", "", clientIP(r), "registered with the NX panel at "+c.PanelURL)
		}
	})
	mux.HandleFunc("POST "+base+"/nx/events", nxAddon.HandleEvent)
	mux.HandleFunc("GET "+base+"/api/nx", requireAuth(handleNXGet))
	mux.HandleFunc("POST "+base+"/api/nx/forget", requireAuth(requireCSRF(handleNXForget)))
}

// GET /api/nx: the link to an NX panel, or the claim code to give it.
func handleNXGet(w http.ResponseWriter, r *http.Request) {
	if c := nxAddon.Registered(); c != nil {
		writeJSON(w, map[string]any{"registered": true, "panel_url": c.PanelURL, "panel_version": c.PanelVersion, "registered_at": c.RegisteredAt})
		return
	}
	code, err := nxAddon.ClaimCode()
	if err != nil {
		writeAPIError(w, r, "E-NX-01", "cannot keep a claim code: "+err.Error())
		return
	}
	writeJSON(w, map[string]any{"registered": false, "claim_code": code})
}

// POST /api/nx/forget: drop the NX credentials (the NX panel must register again).
func handleNXForget(w http.ResponseWriter, r *http.Request) {
	code, err := nxAddon.Forget()
	if err != nil {
		writeAPIError(w, r, "E-NX-01", err.Error())
		return
	}
	LogSecurityAudit("nx_forget", "", clientIP(r), "NX credentials dropped from the panel")
	writeJSON(w, map[string]any{"status": "ok", "claim_code": code})
}

// cliNX: hashem-panel nx [status|claim|forget]
func cliNX(args []string) int {
	nxAddon.Dir = configDir
	cmd := "status"
	if len(args) > 0 {
		cmd = args[0]
	}
	switch cmd {
	case "status", "claim":
		if c := nxAddon.Registered(); c != nil {
			fmt.Printf("NX: registered with %s (since %s)\n", c.PanelURL, c.RegisteredAt.Format("2006-01-02 15:04"))
			return 0
		}
		code, err := nxAddon.ClaimCode()
		if err != nil {
			fmt.Println("NX: cannot keep a claim code:", err)
			return 1
		}
		fmt.Println("NX: not registered yet. Claim code:", code)
		return 0
	case "forget":
		code, err := nxAddon.Forget()
		if err != nil {
			fmt.Println("NX:", err)
			return 1
		}
		log.Printf("nx: credentials dropped by the CLI")
		fmt.Println("NX: credentials dropped. New claim code:", code)
		return 0
	case "link":
		// NX's "Add your own addon": the operator copies the token and the
		// webhook's signing secret, shown once, from the NX panel. They are
		// read from stdin so they stay out of the shell's history.
		if len(args) != 2 || !strings.HasPrefix(args[1], "http") {
			fmt.Println("Usage: " + binName() + " nx link https://NX-PANEL-ADDRESS  (then paste the webhook secret and the API token)")
			return 2
		}
		in := bufio.NewReader(os.Stdin)
		ask := func(q string) string {
			fmt.Print(q)
			l, _ := in.ReadString('\n')
			return strings.TrimSpace(l)
		}
		secret := ask("Webhook signing secret (empty if the webhook is off): ")
		token := ask("API token (empty if the token is off): ")
		if err := nxAddon.Link(strings.TrimRight(args[1], "/"), secret, token); err != nil {
			fmt.Println("NX:", err)
			return 1
		}
		log.Printf("nx: linked by hand to %s", args[1])
		fmt.Println("NX: linked to", args[1])
		return 0
	}
	fmt.Println("Usage: " + binName() + " nx [status|link URL|forget]")
	return 2
}
