# Hashem as an NX Panel addon

Hashem can be listed in the NX addon directory (https://addons.nx-panel.org)
and installed from an NX panel. Contract: https://addons.nx-panel.org/developers
and https://github.com/nx-panel/addon-kit/blob/main/SPEC.md (`api: 1`, which NX
may still change until NX Shop's first release).

NX never runs addon code. Hashem stays its own service (`gre-panel`) with its
own UI and data; the NX panel reads Hashem's manifest, asks its operator to
approve it, then calls Hashem's `setup` route once with its address and a
signed webhook subscription. NX checks nothing of an addon's licence, and
Hashem tells NX nothing about its license: the Pro license checks are not
touched by any of this.

## What is in the repository

| Piece | Where |
| --- | --- |
| Manifest (canonical) | `nx-addon.json`; `panel/nx-addon.json` is a byte-for-byte copy for `go:embed` (`tools/check.sh` fails when they differ) |
| Contract (claim code, setup, signed events) | `panel/internal/nxaddon` |
| Routes, CLI, `/api/nx` | `panel/nx.go` |
| NX install mode | `install.sh` (`nx_parse_args`, `nx_stage`, `nx_install`, `nx_uninstall`), tested by `tests/test_install_nx.sh` |
| Release files | `tools/release_files.py`: `checksums.txt`, the pinned `install.sh`, `SHA256SUMS` |
| Panel UI | Settings, card "NX Panel addon": the claim code, or the NX panel it is linked to, and Unlink |

Routes, all under the panel's secret base path:

- `GET /.well-known/nx-addon.json`: the manifest as it is in the repository.
- `POST /nx/setup`: 400 bad body, 409 already registered, 403 wrong or no
  claim code (setup is opt-in: it never draws a code itself),
  (counted by the login lockout and the audit log), 204 and the credentials
  saved to `/etc/gre-panel/nx.json` (0600; not in Hashem's backups, whose list
  of files is explicit).
- `POST /nx/events`: `X-Nx-Signature: t=<unix>,v1=<hex>`, v1 =
  HMAC-SHA256(webhook secret, "<t>.<body>"), 5 minutes skew, one handling per
  `X-Nx-Delivery`. `panel.addon_removed` drops the credentials and draws a new
  claim code.
- `GET /api/health`: health, as before.

Claim code: `/etc/gre-panel/nx-claim`, written by the NX install
(`--claim-code`), or drawn (12 hex) when the admin opens the Settings card or
runs the CLI. Until one exists, no NX panel can register. `gre-panel nx status` shows
it, `gre-panel nx forget` (or Unlink in the UI) drops the link.

## Before the listing: test on your own NX panel

An NX panel registers by claim code only a manifest signed with a key it
trusts: NX's, or a developer key the directory vouches for once NX has
reviewed a verified listing. Until then Hashem is added by hand:

1. In the NX panel: **Services → Addons → Registered → Add your own addon**.
   Name `Hashem`, Addon id `hashem`, Address `https://HASHEM-IP:PORT/BASE-PATH`
   (the panel's address with its secret path; plain `http://` only on a private
   network), Entry link `/`, Health `/api/health`, Webhook on, path
   `/nx/events`, event `panel.addon_removed` if offered. The API token can stay
   off: Hashem uses none yet.
2. Save. The panel shows the webhook's signing secret (and the token) once.
3. On Hashem's server: `gre-panel nx link https://NX-PANEL-ADDRESS`, then paste
   the secret (and the token, or Enter).
4. The NX panel shows Hashem as healthy; **Open** opens Hashem's login.
   `gre-panel nx status` shows the link, `gre-panel nx forget` drops it.

## The NX install

The NX panel runs the release's `install.sh` with its flags; without them
`install.sh` is the usual one-line installer, unchanged.

**What the signature covers.** NX checks `install.sh` against the signed
`SHA256SUMS`. The `install.sh` of a release carries the version and the sha256 of
that release's files (`NX_PINS`), so every step after it is fixed too:

- `nx_stage` downloads `hashem.sh`, `grepanel` and the panel from that release's
  tag (or a mirror; the hash decides, not the host) and checks each one. Until
  all of them match, nothing on the server is changed. A file that GitHub serves
  with another hash stops the install. There is no opt-out.
- `hashem.sh` gets those files in `HASHEM_PINNED_DIR` and installs them. In this
  mode it reads no `checksums.txt`, does not use the main branch and does not
  build from source.
- A new install gets the Free panel (`gre-panel-free-linux-*`, the build the manifest names). Activating a license in
  Settings upgrades it to Pro. A server that has a license keeps Pro: the build comes from the license service, not
  from the release, and is checked there. A Pro build with no license is refused before anything is changed.
- FRP and Backhaul come from their own releases; their sha256 is in `hashem.sh`
  (`verify_pinned_sha256`), and a build without one is refused. So are Xray,
  Raket and Spoof, which are downloaded only when the admin sets them up.
- Missing system tools come from the distribution's packages (`apt`), checked by
  its own signatures.

The copy in the source repository has no checksums and refuses an NX install.

```
install.sh --method script [--version vX.Y.Z] [--binary-file F --sha256 HEX]
           [--opt port=N] [--opt base_path=P] [--opt admin_password=S]
           [--panel-url URL] [--claim-code C]
install.sh --uninstall [--purge]
```

- Hashem installs with `--method script` only: it manages tunnels, firewall
  rules and systemd units on the host, which a container cannot do cleanly.
- It keeps its own layout (`/usr/local/bin`, `gre-panel.service`,
  `/etc/gre-panel`), not `/opt/nx-addons/<slug>` (NX's advice, not a rule).
- A first run is Hashem's full first-run install (`hashem` with no arguments:
  dependencies, FRP/Backhaul cores, panel), a later run `hashem update`.
  Nothing reads a terminal (stdin is `/dev/null`).
- `--version` may be left out: the version is the one `install.sh` belongs to,
  and another one is refused.
- `--binary-file` is used in place of the download, and `--sha256` may come
  without it; both must be what `install.sh` carries.
- `--uninstall` stops the panel and drops the NX link; tunnels keep running, the
  cores, scripts and settings stay, and it says so. `--uninstall --purge` is `hashem uninstall --force`: every
  tunnel, the panel and Hashem itself.

## Every release

1. Set `"version"` in `nx-addon.json` to the tag without `v` (3.3.2 for
   v3.3.2) and copy it to `panel/nx-addon.json`. The release workflow refuses a
   tag whose manifest says another version.
2. Sign the manifest again (the signature covers the version), see below.
3. Tag, build and stamp the binaries (they embed the signed manifest), and put
   every asset in one folder with `nx-addon.json`. Then
   `python3 tools/release_files.py --version vX.Y.Z FOLDER` writes
   `checksums.txt`, the pinned `install.sh` and `SHA256SUMS` over all of them.
   Nothing in the folder may be rebuilt after that.
4. Sign `SHA256SUMS`. Without the signature NX installs the release only by its
   command, not over SSH.
5. Upload the whole folder, and put the same pinned `install.sh` and
   `nx-addon.json` on the public repository's `main`.

By hand, `bash tools/build_release.sh addon.key FOLDER` does steps 2
to 4 in one go, run by the author: it signs the manifest in both copies, builds,
pins, signs `SHA256SUMS` and checks both signatures. Commit the signed manifest and
tag that commit, then upload `public-release` (`pro-release` goes to the private release only). The workflow does 3 to 5 on a tag, with the `NX_ADDON_KEY` secret. A wrong version
or a failed check only leaves the manifest and the signature out (a warning in the
run): the release itself goes on.

Check what was published, from a fresh download of the release:

```
nx-addon check nx-addon.json
nx-addon verify -pub <public key> nx-addon.json
nx-addon verify-sums -pub <public key> SHA256SUMS SHA256SUMS.sig
sha256sum -c SHA256SUMS
```

`panel-r*` and `dev-r*` releases never become GitHub's "latest", which NX reads.

A release tagged before `NX_ADDON_KEY` was set can get its signature by hand:
`gh release download vX.Y.Z -p SHA256SUMS`, then
`nx-addon sign-sums -key addon.key SHA256SUMS > SHA256SUMS.sig` and
`gh release upload vX.Y.Z SHA256SUMS.sig`. Its built-in manifest stays
unsigned, so prefer a new release once the key is set.

## For the author only: key, signature, submission

Hashem's public key (Ed25519, base64):
`LdH1n7I59ujJUmEeoWb3HBH2xmM11/wDzMf0fkmyq1Q=`. The private key is kept off
the repository by the author.

These steps make an identity for Hashem in the NX directory; an AI session
does not do them and never sees the key.

1. On your own machine:
   `go run github.com/nx-panel/addon-kit/cmd/nx-addon@v0.6.0 keygen -out addon.key`
   Keep `addon.key` out of the repository.
2. Sign the manifest and commit the result in both copies (`sign` prints the
   signed file, it does not change it):
   `nx-addon sign -key addon.key nx-addon.json > signed.json && mv signed.json nx-addon.json && cp nx-addon.json panel/nx-addon.json`
   then `nx-addon verify -pub <public key> nx-addon.json`.
3. Add the private key as the repository secret `NX_ADDON_KEY`
   (Settings, Secrets and variables, Actions) so releases sign `SHA256SUMS`.
4. NX reads `nx-addon.json` from the default branch (`main`) and the files
   from the latest release: merge `dev` into `main`, release a version (steps
   above) whose manifest has that version, then submit `pdnczone/hashem-panel` at
   https://addons.nx-panel.org/submit with your public key for a verified
   listing. NX reviews every submission.

## Open points

- An install that NX runs again with a new claim code while Hashem still
  holds an earlier registration (it was offline when NX removed it) keeps
  the earlier one, and NX's setup gets 409: Unlink in Settings, then add it.

- Setup over plain HTTP carries NX's token and webhook secret in the clear.
  With no scopes the token grants nothing yet; require HTTPS before Hashem asks
  NX for scopes.

- `license` is `proprietary` and `paid` is true: Hashem is free with paid Pro
  features. The description names the license service and what it can do
  (docs/LICENSE_SERVICE.md); change both together.
- A new port or base path (Access settings) breaks the address NX stored; the
  panel warns when it is linked. Unlink and add it again in NX.
- Unknown: whether NX checks the addon's TLS certificate. Hashem often answers
  on HTTP or with a self-signed certificate; give NX the address it can verify.
- Using NX's API (`scopes`, for example reading NX nodes to offer tunnels to
  them) is not done yet: NX holds new scopes until the operator approves the
  update.
