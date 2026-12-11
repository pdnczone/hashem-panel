# The license service

A panel that runs on a license checks in with the author's license service, so the
author can see how many servers a license is active on and can revoke, renew or limit it.
This is the whole list of what happens.

## What is sent

Once shortly after start and then about every six hours, **only if a license is installed**
(a free server sends nothing):

| Field | What it is |
|---|---|
| `token` | the license key text |
| `machine_hash` | this server's license machine hash (the same one the panel shows in Settings) |
| `version` | the panel version |

To `https://pdnczone.com/v1/status` (or `https://pdnczone.ir/v1/status`, whichever answers).
The service keeps, per license: the customer name from the key, and per server its machine
hash, version, first and last time seen. Nothing else (no IP list, no traffic, no settings).

## What comes back

A statement signed by a key the author certified with the master key: `ok`, `revoked`,
`expired` or `over_limit`, for this license on this machine. The panel checks both signatures
against the trusted public keys it already has (`license_status.go`).

- A statement can only make a license **stricter**. A missing, old, forged or foreign
  statement is ignored and the local license check decides exactly as before.
- A refused license keeps its key file; when the author restores it, the next check brings it back.
- There is no setting for this check and nothing to see in the web page; `gre-panel license status`
  shows the reason when a license is refused by the service.

## When the service cannot be reached directly

An Iran server often cannot reach it. Then the panel asks through its own tunnels: the
foreign panel carries the TLS bytes to `pdnczone.com:443` over the relay the panel already uses
for Telegram and Cloudflare (`tunnel_egress.go`), and the answer is checked here like a direct
one. The relay only reaches an allow-listed set of hosts on port 443; it cannot read or change
the answer, and it learns nothing it did not already carry.

## For people who build the panel

- `panel/license_status.go`: reading and keeping a statement; `panel/license_status_fetch.go`: asking.
- The service's own code lives in the author's site repository, not here.
- `panel/testdata/license_status_fixture.json` was produced by that service with throwaway keys; the
  Go test `TestStatementFromTheWorker` proves the two sides agree on formats.
