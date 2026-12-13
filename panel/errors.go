package main

// Error codes: every backend failure returns a stable E-XXXX code so the
// exact cause is identifiable from the UI or API. Codes are also recorded
// into a small on-disk journal (panel-errors.log) and served via
// GET /api/errors. Journald/frps lines are annotated with the same codes
// by matchLogCode() so raw logs and API errors speak one language.
//
// Families:
//   E-AUTH-xx    login / session / password
//   E-SETUP-xx   setup form validation
//   E-PEER-xx    multi-peer registry (full / clash / unknown peer)
//   E-INSTALL-xx hashem.sh missing / installer failed
//   E-ACTION-xx  tunnel actions (restart/ping/remove/tune)
//   E-UPDATE-xx  version check / download / install
//   E-GRE-xx     GRE interface / ping diagnostics (log annotation)
//   E-FRP-xx     FRP diagnostics (log annotation)
//   E-BH-xx      Backhaul diagnostics (log annotation)
//   E-SYS-xx     host tooling (journalctl/systemctl missing)
//   E-WD-xx      watchdog / telegram alerts / backup
//   E-XRAY-xx    Xray tunnel (links, ports, the core)
//   E-CUST-xx    sold customer tunnels (customers, plans, links)

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type errInfo struct {
	Status int    `json:"-"`
	Msg    string `json:"msg"`
	Hint   string `json:"hint"`
}

var errCatalog = map[string]errInfo{
	// auth
	"E-AUTH-01": {401, "unauthorized (login required)", "Log in again from the login screen."},
	"E-AUTH-02": {401, "wrong username or password", "Check caps-lock; or use GRE_PANEL_PASSWORD to reset."},
	"E-AUTH-03": {400, "bad login request", "Reload the page and try again."},
	"E-AUTH-04": {400, "password does not meet complexity requirements", "Must be at least 12 characters and contain uppercase, lowercase, numbers, and special symbols."},
	"E-AUTH-05": {500, "cannot switch password", "Disk write failed — check /etc/gre-panel permissions."},
	"E-AUTH-06": {401, "session expired", "Log in again from the login screen."},
	"E-AUTH-07": {401, "current password is incorrect", "Verify your current password before setting a new one."},
	"E-AUTH-09": {403, "second factor required", "Enter the 6-digit code from your authenticator app (or a recovery code)."},
	"E-AUTH-10": {409, "2FA state does not allow this", "Check whether 2FA is already enabled, or run setup first."},
	"E-AUTH-11": {400, "invalid 2FA code", "Check the code and your phone's clock, then try again."},
	"E-AUTH-12": {400, "idle timeout out of range", "Use 0 (off) or 5-1440 minutes."},
	"E-AUTH-08": {403, "invalid or missing CSRF token", "Refresh the page and try again."},
	// setup validation
	"E-SETUP-01": {400, "bad setup request (invalid JSON)", "Reload the page and resubmit the form."},
	"E-SETUP-02": {400, "role must be iran, foreign or add-peer", "Pick the role from the Setup tab buttons."},
	"E-SETUP-03": {400, "invalid local public IP", "Use the server's real public IPv4 (Setup tab auto-detects it)."},
	"E-SETUP-04": {400, "invalid remote public IP", "Enter the other side's public IPv4 exactly."},
	"E-SETUP-05": {400, "invalid local GRE IP", "Use the suggested 10.x address or another private IPv4."},
	"E-SETUP-06": {400, "invalid peer GRE IP", "Use the suggested 10.x address or another private IPv4."},
	"E-SETUP-07": {400, "frp port must be 1-65535", "Use any free port 1-65535 (default is random 20000-60000)."},
	"E-SETUP-08": {400, "token from Iran side is required", "Copy the token shown on the Iran panel into this form — or paste the whole hsh1_... bundle (it fills every field)."},
	"E-SETUP-09": {400, "token too long (max 128, bundles longer than 8192 rejected)", "Paste the token/bundle as-is; do not add extra text."},
	"E-SETUP-10": {400, "at least one reverse port is required (e.g. 443, 2083)", "Add the ports clients will connect to. If your bundle has no ports (e.g. ends with __fou...), enter ports manually in the Reverse Ports field."},
	// peers
	"E-PEER-01":     {409, "peer table full (maximum foreign servers reached)", "Remove one peer card before adding another, or increase GRE_MAX_PEERS in environment variables."},
	"E-PEER-02":     {409, "reverse port already served by another tunnel", "Pick a different port — the conflicting peer is named in the message."},
	"E-PEER-03":     {409, "tunnel already exists on this server", "Resubmit with force:true to overwrite, or remove it first."},
	"E-PEER-04":     {404, "unknown peer id", "Refresh the page; the peer may have been removed."},
	"E-PEER-05":     {400, "bad peer id", "Refresh the page and try again."},
	"E-PEER-06":     {400, "use POST /api/setup with role=add-peer", "This endpoint is read-only; create peers from the Tunnel tab."},
	"E-PEER-07":     {400, "invalid peer edit request", "Check the peer ID and forwarded ports list."},
	"E-PEER-08":     {409, "foreign IP already used by another tunnel", "One foreign server can only back one tunnel; edit the existing peer instead."},
	"E-CARRIER-01":  {500, "carrier switch failed", "See the detail; both servers must be able to apply the same carrier (check the Peer Link)."},
	"E-PATHTEST-01": {400, "path test could not start", "See the detail: usually a port in use (pick another first port) or a damaged code (copy it again from the Iran server)."},
	"E-ENGINE-01":   {500, "engine switch failed", "See the detail: nothing changed or the previous engine was restored. Check journalctl for the unit it names."},
	"E-ENGINE-02":   {400, "engine settings are incomplete", "Fill in what the detail names first: on the foreign server paste the bundle from the Iran server (Spoof tab → Bundle); nothing was changed."},
	// installer
	"E-INSTALL-01": {500, "hashem.sh installer not found", "Reinstall the panel or set HASHEM_SCRIPT=/path/to/hashem.sh (legacy GRE_SCRIPT still works)."},
	"E-INSTALL-02": {500, "installer (hashem.sh) failed", "Open the steps output — failing detail is appended. \"Unknown command\" = panel hashem.sh is an old version: run Update to latest."},
	// actions
	"E-ACTION-01": {400, "unknown action", "Reload the page; the button may be from an older version."},
	"E-SPOOF-01":  {400, "the spoof bundle could not be made", "Fill in what the message names in the Spoof form, then make the bundle again."},
	"E-G6-01":     {400, "the IPv6 GRE Forward request is not valid", "Fix what the message names and try again."},
	"E-G6-02":     {500, "the IPv6 GRE Forward link could not be brought up here", "The message names the step that failed; nothing of the link is left up on this server."},
	"E-G6-03":     {404, "no such IPv6 GRE Forward link", "Reload the page: the link was removed."},
	"E-G6-04":     {502, "the other panel did not answer", "Both panels must run this version or newer, and the other one must answer over IPv6 or IPv4."},
	"E-ACTION-02": {400, "bad action request (invalid JSON)", "Reload the page and try again."},
	"E-ACTION-03": {400, "action command failed", "See the Logs tab for this service right after the failure."},
	// update
	"E-UPDATE-01": {502, "cannot check latest release", "Server has no GitHub access (filter/DNS) — retry later."},
	"E-UPDATE-02": {502, "panel download failed", "GitHub unreachable mid-download — retry; check Iran network filter."},
	"E-UPDATE-03": {502, "downloaded file failed verification", "Corrupted download or non-ELF binary — retry update."},
	"E-UPDATE-04": {500, "cannot install new binary (rolled back)", "Disk full or /usr/local/bin not writable — old binary kept."},
	"E-UPDATE-05": {400, "unsupported arch for update", "Only amd64/arm64 prebuilt binaries are published."},
	"E-UPDATE-06": {500, "cannot sync hashem.sh installer script", "Panel binary updated, but installer script download failed — check internet or DNS."},
	"E-UPDATE-07": {502, "checksum verification failed", "Downloaded binary or script failed SHA256 checksum check."},
	"E-UPDATE-08": {400, "invalid update channel", "Channel must be stable or dev."},
	"E-UPDATE-09": {500, "new version did not start (rolled back)", "The panel went back to the previous version. Check the Logs tab, then try again or pick another version."},
	"E-UPDATE-10": {500, "FRP was not upgraded (old FRP kept)", "The download failed, a config did not pass the new FRP's check, or a service did not come back. Run hashem cores-upgrade on the server to see which."},
	"E-UPDATE-11": {400, "cannot update the other servers", "Pick linked Iran hubs or foreign servers of this server's tunnels that answer; only one such update runs at a time."},
	"E-DANGER-01": {400, "not confirmed", "Type DELETE ALL TUNNELS in the box, exactly, to remove every tunnel."},
	"E-DANGER-02": {403, "wrong password", "Enter this panel's login password to remove every tunnel."},
	"E-DANGER-03": {409, "already removing the tunnels", "A reset is running: wait for it to finish."},
	// license & premium
	"E-LIC-01": {403, "premium license required for this feature", "Activate a valid Premium license key in Settings to unlock this feature."},
	"E-LIC-02": {400, "invalid license key format", "Check that the complete license string was pasted without extra spaces or line breaks."},
	"E-LIC-03": {400, "license key signature invalid", "This license token has been tampered with or issued by an unrecognized authority."},
	"E-LIC-04": {400, "license key expired", "This license has expired. Contact your provider for renewal."},
	"E-LIC-05": {400, "license machine id mismatch", "This license is bound to a different server. Machine hash does not match."},
	"E-LIC-06": {500, "failed saving license", "Check that /etc/gre-panel is writable (disk full or read-only?)."},
	"E-LIC-07": {403, "this server's license is no longer valid: every tunnel is stopped and the panel is locked", "Activate a valid license key (Settings, License, or hashem license activate <KEY>). Get one at https://pdnczone.com"},
	// sentinel addon
	"E-SENTINEL-01": {403, "license missing the sentinel feature", "Activate a license that includes the 'sentinel' feature."},
	"E-SENTINEL-02": {500, "sentinel install failed", "The installer output is appended; check internet access for dependencies and Xray."},
	"E-SENTINEL-03": {500, "sentinel service failed", "Check: journalctl -u sentinel -n 50"},
	"E-SENTINEL-04": {409, "sentinel is not installed", "Install Sentinel first."},
	"E-SENTINEL-05": {409, "a sentinel install is already running", "Wait for the current install to finish, then refresh."},
	"E-SENTINEL-06": {400, "bad sentinel request", "Reload the page and try again."},
	// jafar addon
	"E-JAFAR-01": {400, "jafar bundle checksum mismatch", "The downloaded or uploaded bundle failed SHA-256 verification and was refused."},
	"E-JAFAR-02": {500, "jafar install failed", "Check internet/mirror access or upload an offline bundle with matching SHA-256."},
	"E-JAFAR-03": {500, "jafar service failed", "Check: journalctl -u jafar -n 50"},
	"E-JAFAR-04": {409, "jafar is not installed", "Install Jafar first."},
	"E-JAFAR-05": {409, "a jafar install is already running", "Wait for the current install to finish, then refresh."},
	"E-JAFAR-06": {400, "bad jafar request", "Reload the page and try again."},
	"E-JAFAR-07": {409, "install jafar on the central panel", "This server is a node; install Jafar on your central panel instead."},
	"E-JAFAR-08": {422, "sni apply blocked", "The foreign server could not validate this SNI over TLS 1.3 + h2, or the caller is read-only."},
	// connected apps (desktop pairing & signed requests)
	"E-APP-01": {400, "bad connected-app request", "Check the request payload and try again."},
	"E-APP-02": {401, "invalid or expired pairing code", "Generate a fresh 5-minute pairing code in Settings → Access → Connected apps."},
	"E-APP-03": {429, "app pairing temporarily locked", "Too many wrong pairing codes; wait 15 minutes before trying again."},
	"E-APP-04": {403, "2FA code required", "Enter your current 6-digit authenticator code to create a pairing code."},
	"E-APP-05": {401, "app authentication failed or device revoked", "Re-pair this device from Settings → Access → Connected apps."},
	"E-APP-06": {409, "replayed app request nonce", "Each signed request must use a fresh nonce within the 60-second window."},
	// Xray tunnel
	"E-XRAY-01": {400, "bad Xray tunnel request", "The detail names the field; fix it and try again."},
	"E-XRAY-02": {409, "Xray-core is not installed", "Install it from the Xray tab (or: hashem xray install)."},
	"E-XRAY-03": {409, "a port the link needs is taken", "The detail names the program that holds it and a free port to use instead."},
	"E-XRAY-04": {500, "Xray rejected the config", "The detail has Xray's own message. Undo the last expert change, or reset the link to its preset."},
	"E-XRAY-05": {500, "the Xray link did not stay up", "Check: hashem xray logs"},
	"E-XRAY-06": {404, "no such Xray link", "Reload the page: the link may have been removed."},
	"E-XRAY-07": {409, "an Xray-core install is already running", "Wait for it to finish; the tab shows its progress."},
	// speed and volume limits
	"E-LIMIT-01": {400, "bad limits request", "The detail names the field; fix it and try again."},
	// sold customer tunnels
	"E-CUST-01": {400, "bad customers request", "Reload the page and try again."},
	"E-CUST-02": {400, "invalid customer or plan", "The detail names the field; fix it and try again."},
	"E-CUST-03": {409, "a foreign server's ports are not usable", "The detail names the port and what holds it: pick another port."},
	"E-CUST-04": {404, "unknown customer or foreign server", "Refresh the page; it may have been removed."},
	"E-CUST-05": {409, "not possible in the customer's current state", "The detail says what to do first (renew, reset the usage, or set an address)."},
	"E-NODE-01": {400, "bad nodes request", "The detail names the field; fix it and try again."},
	"E-NODE-02": {409, "not possible in this panel's role", "The detail says what to do first (leave the central, remove the nodes, or make this panel the central)."},
	"E-NODE-03": {404, "unknown node", "Refresh the page; it may have been removed."},
	"E-NODE-04": {502, "the node or server cannot be reached", "Check the address and that the server is up; the detail has the network error."},
	"E-NODE-07": {409, "a tunnel job on these servers is running", "Wait for it to finish (its log is on the Nodes page), then try again."},
	"E-NODE-06": {403, "not available through the central", "Open the node's own panel for this (terminal, logins and the panel's access settings stay local)."},
	"E-NODE-05": {500, "cannot save the node settings", "The detail names the file: check free space and /etc/gre-panel permissions."},
	"E-CUST-06": {500, "cannot save customers.json", "Disk write failed: check free space and /etc/gre-panel permissions."},
	// log diagnostics (annotation only, also reused by status hints)
	"E-GRE-01":     {0, "GRE interface missing / down", "Tunnel setup did not create it, or it was deleted — reinstall that peer."},
	"E-GRE-02":     {0, "GRE ping failed (100% loss / unreachable)", "Peers cannot reach each other: firewall, wrong public IP, or GRE blocked."},
	"E-FRP-01":     {0, "frps service not active", "Start it from the peer card (Restart) or check its log."},
	"E-FRP-02":     {0, "frp authentication failed (token mismatch)", "Re-copy the token from the Iran peer card to the Foreign side."},
	"E-FRP-03":     {0, "frp bind conflict (address already in use)", "Another tunnel uses this port — change frp_port or the reverse port."},
	"E-FRP-04":     {0, "frp cannot reach server (connection refused/timeout)", "Iran unreachable: wrong IP/port, firewall, or frps down."},
	"E-FRP-05":     {0, "file descriptor limit reached (too many open files)", "Process hit LimitNOFILE. Ensure LimitNOFILE=1048576 in systemd and kernel fs.file-max."},
	"E-FRP-06":     {0, "heartbeat timeout (FRP control link dropped)", "Network jitter or heavy bandwidth contention delayed heartbeat packets. Heartbeat timeout relaxed to 90s."},
	"E-FRP-07":     {0, "connection reset by peer / broken pipe", "Remote peer or network carrier reset the TCP stream."},
	"E-FRP-08":     {0, "connection tracking table full (packet dropped)", "Kernel nf_conntrack_max limit reached under high concurrent connections. Run Optimize in Tunnel tab."},
	"E-FRP-09":     {0, "yamux stream capacity / buffer overflow", "High stream contention on single TCP mux. Increase poolCount in frpc."},
	"E-BH-01":      {0, "backhaul authentication failed (token mismatch)", "The client token differs from the server token. Re-copy it from the Iran side; the token shown in logs is masked."},
	"E-BH-02":      {0, "backhaul control channel failed (EOF)", "Usually a wrong token or a transport mismatch (e.g. tcp vs tcpmux/ws) between hub and spoke. Make both ends use the same transport and token."},
	"E-BH-03":      {0, "backhaul rejected the config file", "The binary does not understand this config dialect (sectioned premium schema vs flat server/client). Re-run the Backhaul setup in `hashem`."},
	"E-BH-04":      {0, "backhaul transport mismatch: the link is up but carries no data", "The two servers use different Backhaul transports of the same family (tcp vs tcpmux, ws vs wsmux): the control channel connects, every connection fails. Set the same transport on both, or set the foreign side up again from the Iran bundle."},
	"E-FRP-10":     {0, "frpc login failed with EOF (likely tcpMux mismatch)", "tcpMux mismatch: hub is likely tcpMux=true, run `hashem perf tcpmux on|off` so both ends match (default OFF)."},
	"E-SYS-01":     {0, "host tool unavailable", "journalctl/systemctl/ip missing on this host."},
	"E-SYS-02":     {503, "panel is busy (too many requests in flight)", "Retry in a couple of seconds; /api/selfstats still answers."},
	"E-SUPPORT-01": {400, "bad support request (invalid JSON)", "Reload the page and try again."},
	"E-SUPPORT-02": {400, "unknown support action", "Use claim, close, snooze or buy."},
	"E-RESCUE-01":  {400, "bad rescue request", "Reload the page and try again."},
	"E-RESCUE-02":  {409, "no peer address known to test against", "Pair this server with its peer first (Settings > Peer link) or create a tunnel."},
	"E-RESCUE-03":  {400, "invalid port list", "Use ports like 1020, 1030 or a range 2000-2005 (max 64)."},
	"E-RESCUE-04":  {400, "cannot enable rescue", "See the message for the cause; nothing was left behind."},
	"E-RESCUE-05":  {400, "cannot apply rescue code", "Paste the full code generated on the blocked server."},
	"E-RESCUE-06":  {409, "rescue is not active on this server", "Enable rescue on the blocked server first."},
	"E-RESCUE-07":  {403, "rescue offer denied", "Only the server named when rescue was enabled may fetch the offer."},
	// ssh forward carrier (Phase 4)
	"E-SSHFWD-01": {400, "invalid ssh-forward request", "Check required fields (remote host, ports)."},
	"E-SSHFWD-02": {400, "invalid port list", "Provide valid TCP ports between 1 and 65535."},
	"E-SSHFWD-03": {500, "failed generating ssh key", "Ensure ssh-keygen is installed and permissions are valid."},
	"E-SSHFWD-04": {500, "failed starting ssh forward service", "Check host journalctl and remote sshd authorized_keys."},
	"E-SSHFWD-05": {409, "peer not configured or unreachable", "Configure peer link or install public key manually on remote host."},
	"E-SSHFWD-06": {500, "failed installing authorized_keys on remote", "Ensure remote user authorized_keys is writable."},
	"E-SSHFWD-07": {400, "invalid or unavailable Bagher bundle", "Paste the complete bundle generated by the Iran panel, or set remote host and ports first."},
	"E-SSHFWD-08": {500, "failed applying Bagher bundle", "See the detail; check that frpc is installed and /root/.ssh is writable."},
	// terminal (Phase 3)
	"E-TERM-00": {0, "terminal command audit", "Informational: redacted command line from the terminal session."},
	"E-TERM-01": {500, "cannot start shell", "bash/sh missing or PTY unavailable on this host."},
	"E-TERM-06": {500, "terminal output overflow (session killed)", "A command produced >256KB unread output — avoid full dumps, use pipes/less."},
	"E-TERM-07": {409, "terminal busy (another shell is active)", "Kill the active session from the Terminal tab first."},
	"E-TERM-08": {440, "terminal session idle too long (killed)", "Reconnect from the Terminal tab; sessions die after 10 idle minutes."},
	"E-TERM-09": {440, "terminal session reached 30 minute cap (killed)", "Reconnect for a fresh shell."},
	"E-TERM-10": {400, "no active terminal session", "Nothing to kill — connect first."},
	"E-TERM-12": {403, "terminal not allowed from this IP", "Your IP is not on the terminal allowlist (Settings)."},
	"E-TERM-13": {401, "terminal re-authentication failed", "Enter your panel password (and 2FA code if enabled)."},
	"E-TERM-14": {400, "bad terminal allowlist", "Send up to 32 IPs or CIDRs, e.g. 203.0.113.7 or 198.51.100.0/24."},
	"E-TERM-15": {409, "allowlist would lock you out", "Include your own IP in the list."},
	"E-TERM-16": {401, "terminal ticket missing or expired", "Re-enter your password to connect."},
	"E-TERM-11": {400, "bad terminal flag request", "Send {\"enabled\":true|false}."},
	// panel TLS (Let's Encrypt)
	"E-TLS-00": {0, "TLS certificate installed", "Informational: HTTPS is now served alongside HTTP."},
	"E-TLS-01": {400, "bad TLS request (invalid JSON)", "Reload the page and resubmit the form."},
	"E-TLS-02": {400, "invalid domain name", "Enter the panel domain exactly (e.g. panel.example.com) — it must point to this server."},
	"E-TLS-03": {400, "https port must be 1-65535", "Use 7443 (default) or another free port."},
	"E-TLS-04": {500, "certbot not available", "The panel tried to install certbot and failed. Install it by hand (apt install certbot), then retry."},
	"E-TLS-05": {502, "Let's Encrypt refused the certificate", "Port 80 must be reachable from the internet (provider firewall too) and the domain's A record must point to this server. With Cloudflare, use DNS only (grey cloud)."},
	"E-TLS-06": {500, "cannot install certificate", "Disk write failed — check /etc/gre-panel permissions."},
	"E-TLS-07": {400, "no certificate to renew", "Issue a certificate first from the Settings tab."},
	"E-TLS-08": {500, "HTTPS listener failed", "Port in use or bad cert — HTTP still works; check the error detail."},
	"E-TLS-09": {400, "domain DNS resolution failed", "The domain does not resolve to this server's public IP. Please verify DNS A/AAAA records before setting domain."},
	"E-TLS-10": {409, "port conflict detected", "The requested port or ACME port 80 conflicts with an active tunnel or service. Resolve port conflict or use a reverse proxy."},
	"E-TLS-11": {200, "domain removed successfully", "TLS configuration removed. Panel reverted to HTTP IP access without interrupting tunnels."},
	"E-TLS-12": {400, "bad custom certificate", "Paste a matching cert+key PEM pair, upload both files, or give readable server paths."},
	"E-TLS-13": {400, "bad IP certificate request", "Send {\"ip\":\"1.2.3.4\"} with a valid IPv4/IPv6 address of this server."},
	"E-TLS-14": {400, "a custom certificate cannot be renewed here", "Renew it where you got it, then install the new pair under Use your own certificate."},
	// cluster
	"E-CLUSTER-01": {400, "bad cluster request", "Reload the page and try again."},
	"E-CLUSTER-02": {400, "invalid cluster value", "Check the port (1-65535), protocol (tcp, udp, both), mode, weight (1-100) and priority (0-1000)."},
	"E-CLUSTER-03": {409, "the port is already used", "Pick a port that is not another pool, the panel port or a tunnel's control port."},
	"E-CLUSTER-04": {400, "unknown tunnel", "Use a tunnel of this server: 0 is the tunnel made in Setup, N is peer N (Tunnel tab)."},
	"E-CLUSTER-05": {404, "no such pool or hub", "Reload the Cluster tab: it may have been removed already."},
	"E-CLUSTER-06": {500, "cannot save cluster.json", "Check that /etc/gre-panel is writable (disk full or read-only?)."},
	"E-CLUSTER-07": {400, "invalid code or bundle", "Copy the whole code again: hc1_ for an Iran hub, hsh1_/bh1_/gh1_ for a tunnel bundle."},
	"E-CLUSTER-08": {502, "cannot link with the other Iran hub", "Both panels need the same version, the panel port open between the hubs, and correct clocks (NTP)."},
	"E-CLUSTER-10": {502, "DNS provider refused the request", "Use a Cloudflare API token with Zone > DNS > Edit for the zone, and a DNS-only (grey cloud) record."},
	"E-CLUSTER-11": {500, "hashem could not change the hub links", "Read the message; the full log is in journalctl -u gre-panel."},
	// panel access settings
	"E-ACCESS-00": {0, "access settings changed", "Informational: panel port/username/path saved; gre-panel restarts, tunnels unaffected."},
	"E-NX-01":     {500, "NX addon state could not be kept", "Check that /etc/gre-panel is writable."},
	"E-ACCESS-01": {400, "bad access-settings request", "Send current_password plus at least one of port, username, base_path."},
	"E-ACCESS-02": {401, "current password is incorrect", "Verify your current password before changing access settings."},
	"E-ACCESS-03": {409, "port conflict detected", "The requested port is reserved or used by a tunnel/proxy. Pick a free port."},
	// watchdog & backup
	"E-WD-01": {400, "bad watchdog request", "Check request parameters and try again."},
	"E-WD-02": {502, "telegram alert failed", "Verify bot token, chat ID, and selected route."},
	"E-WD-03": {500, "backup creation failed", "Check disk space and write permissions in /var/backups/hashem."},
	"E-TG-01": {502, "telegram bot cannot reach Telegram", "Check the bot token and the route in Settings → Telegram bot. On the automatic route a blocked server goes through its tunnels: the foreign server's panel must be running. Each server needs a bot of its own."},
	"E-TG-02": {502, "telegram bot message not sent", "Telegram refused or could not be reached: see the detail."},
	"E-TG-03": {500, "telegram bot update failed", "An internal error while answering a Telegram message: see the detail."},
	"E-TG-05": {0, "one Telegram bot", "Informational: the bot and the watchdog's alerts are one bot now; the other token is no longer used."},
	"E-TG-04": {400, "bad telegram bot request", "Check the request parameters."},
	"E-WD-04": {500, "backup restore failed", "Decryption failed or backup archive is corrupted."},
	"E-WD-05": {502, "telegram route unreachable", "Ensure tunnel is up or switch route to direct."},
	"E-WD-00": {0, "Watchdog settings updated", "Informational: watchdog, backup or schedule settings changed."},
	// performance & obfuscation
	"E-PERF-00": {0, "Performance settings applied", "Informational: settings saved and tunnels updated."},
	"E-PERF-01": {400, "bad performance request", "Check request parameters and try again."},
	"E-PERF-02": {500, "cannot save performance settings", "Disk write failed — check /etc/gre-panel permissions."},
	"E-PERF-03": {500, "cannot apply performance settings", "Check FRP services and configuration."},
}

type errEvent struct {
	Time     string `json:"time"`
	Code     string `json:"code"`
	Endpoint string `json:"endpoint"`
	Detail   string `json:"detail"`
}

var (
	errMu     sync.Mutex
	errEvents []errEvent // in-memory ring, capped
)

func errorLogPath() string { return filepath.Join(configDir, "panel-errors.log") }

const (
	errLogMaxBytes = 5 << 20 // rotate at 5 MiB
	errLogKeep     = 1       // panel-errors.log.1
)

// rotateErrorLogLocked renames a full log to .1 (the older .1 goes). A peer
// of a removed tunnel that keeps polling with its old secret wrote an
// E-AUTH-01 line every few seconds, tens of megabytes over time. Caller
// holds errMu.
func rotateErrorLogLocked(path string) {
	fi, err := os.Stat(path)
	if err != nil || fi.Size() < errLogMaxBytes {
		return
	}
	for i := errLogKeep; i >= 1; i-- {
		src := path
		if i > 1 {
			src = path + "." + strconv.Itoa(i-1)
		}
		_ = os.Rename(src, path+"."+strconv.Itoa(i))
	}
}

// writeAPIError is the single way backend handlers report failures:
// stable JSON {error_code, error, hint} + journal entry.
func writeAPIError(w http.ResponseWriter, r *http.Request, code, detail string) {
	info, ok := errCatalog[code]
	if !ok {
		info = errInfo{Status: http.StatusBadRequest, Msg: "request failed", Hint: ""}
		code = "E-SYS-01"
	}
	msg := info.Msg
	if detail != "" {
		msg = detail
	}
	ep := ""
	if r != nil {
		ep = r.Method + " " + nodeViewRedact(r.URL.Path) // a node view's token stays out of the log
	}
	recordError(code, ep, msg)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(info.Status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"error_code": code, "error": msg, "hint": info.Hint,
	})
}

func recordError(code, endpoint, detail string) {
	ev := errEvent{
		Time:     time.Now().Format("2006-01-02 15:04:05"),
		Code:     code,
		Endpoint: endpoint,
		Detail:   detail,
	}
	errMu.Lock()
	errEvents = append(errEvents, ev)
	if len(errEvents) > 200 {
		errEvents = errEvents[len(errEvents)-200:]
	}
	line, _ := json.Marshal(ev)
	rotateErrorLogLocked(errorLogPath())
	f, err := os.OpenFile(errorLogPath(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err == nil {
		_, _ = f.Write(append(line, '\n'))
		_ = f.Close()
	}
	errMu.Unlock()
}

// tunnelErrFamilies are the error families about the tunnel itself. The
// dashboard's Diagnostics cell showed the newest error of any kind, so a
// mistyped login password (E-AUTH-01) marked the tunnel red indefinitely.
var tunnelErrFamilies = map[string]bool{
	"GRE": true, "FRP": true, "BH": true, "PEER": true, "ACTION": true,
	"RESCUE": true, "CARRIER": true, "ENGINE": true, "SSHFWD": true,
}

// lastErrorEvent returns the newest tunnel error from the last 24 hours.
func lastErrorEvent() *errEvent {
	return lastTunnelErrorAt(time.Now())
}

func lastTunnelErrorAt(now time.Time) *errEvent {
	errMu.Lock()
	evs := append([]errEvent(nil), errEvents...)
	errMu.Unlock()
	if len(evs) == 0 {
		// After a restart the in-memory ring is empty; fall back to the log file.
		if data, err := os.ReadFile(errorLogPath()); err == nil {
			for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
				var e errEvent
				if json.Unmarshal([]byte(line), &e) == nil {
					evs = append(evs, e)
				}
			}
		}
	}
	for i := len(evs) - 1; i >= 0; i-- {
		e := evs[i]
		t, err := time.ParseInLocation("2006-01-02 15:04:05", e.Time, time.Local)
		if err != nil || now.Sub(t) > 24*time.Hour {
			return nil // events are in time order: everything older is stale too
		}
		if parts := strings.SplitN(e.Code, "-", 3); len(parts) == 3 && tunnelErrFamilies[parts[1]] {
			return &e
		}
	}
	return nil
}

// GET /api/errors?n=100 — recent panel error events (newest last).
func handleErrors(w http.ResponseWriter, r *http.Request) {
	n := 100
	if v := r.URL.Query().Get("n"); v != "" {
		if q, err := strconv.Atoi(v); err == nil {
			if q < 10 {
				q = 10
			}
			if q > 200 {
				q = 200
			}
			n = q
		}
	}
	errMu.Lock()
	mem := append([]errEvent(nil), errEvents...)
	errMu.Unlock()
	// merge with on-disk journal (dedupe by full line, keep last 200)
	seen := map[string]bool{}
	for _, e := range mem {
		b, _ := json.Marshal(e)
		seen[string(b)] = true
	}
	if data, err := os.ReadFile(errorLogPath()); err == nil {
		for _, ln := range strings.Split(string(data), "\n") {
			ln = strings.TrimSpace(ln)
			if ln == "" || seen[ln] {
				continue
			}
			var e errEvent
			if json.Unmarshal([]byte(ln), &e) == nil {
				mem = append(mem, e)
				seen[ln] = true
			}
		}
	}
	if len(mem) > 200 {
		mem = mem[len(mem)-200:]
	}
	if len(mem) > n {
		mem = mem[len(mem)-n:]
	}
	for i := range mem {
		mem[i].Detail = redactLogSecrets(mem[i].Detail)
	}
	writeJSON(w, map[string]any{"events": mem, "count": len(mem)})
}

// matchLogCode annotates one journald/frps log line with a stable code.
// Returns "" when the line carries no known failure signature.
func matchLogCode(line string) (code, hint string) {
	l := strings.ToLower(line)
	has := func(words ...string) bool {
		for _, wd := range words {
			if strings.Contains(l, wd) {
				return true
			}
		}
		return false
	}
	switch {
	case has("invalid security token"):
		return "E-BH-01", errCatalog["E-BH-01"].Hint
	case has("failed to receive control channel response"):
		return "E-BH-02", errCatalog["E-BH-02"].Hint
	case has("neither server nor client configuration is properly set"):
		return "E-BH-03", errCatalog["E-BH-03"].Hint
	// what the v0.7.2 core logs when the transports differ (seen in a GRE lab)
	case has("failed to resolve remote port: invalid port format", "unexpected response from channel",
		"invalid signal received for channel", "control channel dialer: unexpected eof"):
		return "E-BH-04", errCatalog["E-BH-04"].Hint
	case has("connect to server error: eof"):
		return "E-FRP-10", errCatalog["E-FRP-10"].Hint
	case has("too many open files") || has("emfile", "enfile") || has("socket: too many"):
		return "E-FRP-05", errCatalog["E-FRP-05"].Hint
	case has("heartbeat timeout") || has("heartbeat out of date") || has("heartbeat failed"):
		return "E-FRP-06", errCatalog["E-FRP-06"].Hint
	case has("broken pipe") || has("connection reset by peer") || has("connection reset"):
		return "E-FRP-07", errCatalog["E-FRP-07"].Hint
	case has("nf_conntrack: table full") || has("conntrack full") || has("table full, dropping"):
		return "E-FRP-08", errCatalog["E-FRP-08"].Hint
	case has("yamux: stream reset") || has("session is closed") || has("stream reset"):
		return "E-FRP-09", errCatalog["E-FRP-09"].Hint
	case has("address already in use", "bind:") && has("7000", "bind", "listen", "error", "fail"):
		return "E-FRP-03", errCatalog["E-FRP-03"].Hint
	case has("address already in use"):
		return "E-FRP-03", errCatalog["E-FRP-03"].Hint
	case has("token", "auth") && has("mismatch", "invalid", "incorrect", "unauthorized", "failed", "reject", "denied"):
		return "E-FRP-02", errCatalog["E-FRP-02"].Hint
	case has("authentication failed", "login failed", "authorization failed"):
		return "E-FRP-02", errCatalog["E-FRP-02"].Hint
	case has("connection refused"):
		return "E-FRP-04", errCatalog["E-FRP-04"].Hint
	case has("i/o timeout", "dial timeout", "connect timeout", "deadline exceeded") && has("frp", "proxy", "tunnel", "server", "dial"):
		return "E-FRP-04", errCatalog["E-FRP-04"].Hint
	case has("cannot find device", "no such device", "network is unreachable") && has("gre"):
		return "E-GRE-01", errCatalog["E-GRE-01"].Hint
	case has("destination host unreachable", "100% packet loss", "packet loss 100%"):
		return "E-GRE-02", errCatalog["E-GRE-02"].Hint
	case has("permission denied") && has("frp", "gre", "tunnel", "bind"):
		return "E-SYS-01", errCatalog["E-SYS-01"].Hint
	case has("unauthorized", "wrong username or password") && has("login", "session", "panel"):
		return "E-AUTH-02", errCatalog["E-AUTH-02"].Hint
	case has("port", "already") && has("served", "peer", "tunnel"):
		return "E-PEER-02", errCatalog["E-PEER-02"].Hint
	case has("peer table full"):
		return "E-PEER-01", errCatalog["E-PEER-01"].Hint
	}
	return "", ""
}

type logFinding struct {
	Code  string `json:"code"`
	Msg   string `json:"msg"`
	Hint  string `json:"hint"`
	Count int    `json:"count"`
	Line  string `json:"line"` // first matching line (trimmed)
}

// summarizeLogs folds raw log text into per-code findings for the UI header.
func summarizeLogs(raw string) []logFinding {
	by := map[string]*logFinding{}
	order := []string{}
	for _, ln := range strings.Split(raw, "\n") {
		ln = strings.TrimSpace(ln)
		if ln == "" {
			continue
		}
		code, _ := matchLogCode(ln)
		if code == "" {
			continue
		}
		f, ok := by[code]
		if !ok {
			info := errCatalog[code]
			f = &logFinding{Code: code, Msg: info.Msg, Hint: info.Hint, Line: trimLen(ln, 220)}
			by[code] = f
			order = append(order, code)
		}
		f.Count++
	}
	out := []logFinding{}
	for _, c := range order {
		out = append(out, *by[c])
	}
	return out
}

func trimLen(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
