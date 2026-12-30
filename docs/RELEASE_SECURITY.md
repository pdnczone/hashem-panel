# Release security

How a release can be checked. Each layer has its own key; they are independent and never share one.

| Layer | What it covers | Checked by |
|---|---|---|
| `checksums.txt` | SHA-256 of the panel, the node core and the scripts | the panel's updater and `hashem update` |
| `install.sh` of a release | the SHA-256 of that release's files are written into it (`tools/release_files.py`) | the installer itself |
| `SHA256SUMS`, `SHA256SUMS.sig` | every file of the release | NX, see [NX_ADDON.md](NX_ADDON.md) |
| integrity seal | the program code of each binary (`tools/stamp_integrity.py`) | the panel at start |
| `release-manifest.json`, `.sig` | version, channel and every file | anyone with the release public key |

## The signed manifest

The signature covers the ASCII string `hashem-release-manifest/v1`, one newline, and the exact bytes of
`release-manifest.json` with its final newline. `release-manifest.json.sig` is standard base64 of an Ed25519
signature. The manifest holds the version, channel (`stable`, `main` or `dev`), build time in UTC, edition, and for
every file its SHA-256, size, architecture and kind.

When built with `RELEASE_PUB_KEY_B64`, the authenticated Pro updater requires a signed
manifest for the Pro edition. It checks the version, channel, asset size and digest before
installing the watermarked binary. `hashem update` asks the installed panel first
(`gre-panel pro-fetch`), which does the same checks; without it, the shell uses the checksums. For manual verification, obtain the public key independently
of the download.

```bash
printf 'hashem-release-manifest/v1\n' | cat - release-manifest.json > signed.bin
base64 -d release-manifest.json.sig > sig.bin
{ printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'; printf %s "$RELEASE_PUB_KEY_B64" | base64 -d; } > pub.der
openssl pkeyutl -verify -pubin -keyform DER -inkey pub.der -rawin -in signed.bin -sigfile sig.bin
```

## Free-only public releases (v3.9.0 and later)

The public release carries the Free panel, the node core and the scripts, and no Pro panel. Pro builds are in the
private release and reach a server only through `POST /v1/pro-download`, with its license.

- A server with a license that cannot get its Pro build is left as it is. It never falls back to Free. The public
  release is a fallback only when its `checksums.txt` lists the Pro build (v3.8.0, or `PUBLISH_PUBLIC_PRO=true`).
- A Pro build with no license is refused too, with a message. `HASHEM_EDITION=free hashem update` moves it to Free.
- A server that runs v3.7.0 has an updater from before this: its first `hashem update` ends with an error but installs
  the new `hashem.sh`, and the second one gets Pro. The Update button of v3.7.0 cannot; use the terminal.

## For the maintainer

| Setting in GitHub Actions | Meaning |
|---|---|
| Secret `RELEASE_SIGNING_KEY` | base64 of a 32-byte Ed25519 seed (or a 64-byte Go private key) made for this and nothing else. The build fails if the public key is configured without this secret. |
| Variable `RELEASE_PUB_KEY_B64` | base64 of the raw 32-byte public key. It is built into the binaries, and signing stops when it does not belong to the secret. |

The step runs last, so the manifest covers `SHA256SUMS` and its signature too. By hand, from `panel/`:
`go run ./cmd/relsign -dir release -version vX.Y.Z -channel stable` signs every file in that folder except the
manifest itself (use `-edition pro` for the private Pro release directory served by `/v1/pro-download`, and `-edition free` for a Free-only public release). `tools/build_release.sh` does not do it.

`PUBLISH_PUBLIC_PRO` (default `false`; an Actions variable, or an environment variable for `tools/build_release.sh`)
puts Pro builds in the public release only when it is exactly `true`. `tools/build_release.sh KEY FOLDER` writes
`FOLDER/pro-release` (private: the Pro download service) and `FOLDER/public-release`. Publish the private one first,
so no server is told of a version whose Pro build is not there yet. `tools/release_files.py --assert-free DIR` fails
when a Pro build is in a folder.

`gre-panel --build-info` prints version, edition and channel as JSON. `gre-panel --version` is unchanged.
