# Direct download

[فارسی](DIRECT_DOWNLOAD.fa.md) · [Engine guide](ENGINES.md)

Users upload through the Iran server and download straight from the foreign server.

```
upload:    user ──> Iran :2087 ══ your tunnel ══> foreign :2087 (3x-ui or PasarGuard)
download:  user <──────────────────────────────── foreign :2087
```

The user's app opens two connections (Xray's XHTTP `downloadSettings`), one to the real address of each server, and the inbound on the foreign server joins them. No address is forged, so it needs no permission from the datacenter, and it works over any of Hashem's tunnels.

On our two servers (Iran 1 core, 2026-12-24, one user in Iran), next to the same link all through Iran:

| | Direct download | All through Iran |
|---|---|---|
| One download | 183 Mbps | 136 Mbps |
| Four downloads together | 230 Mbps | 181 Mbps |
| Sent back through Iran for a 20 MB download | 8 KB | 20 MB |
| CPU of the Iran server at 84 Mbps | 5% (as when idle) | 23% |

## Set it up

**Configs** page → **Direct download** → **Set up**. The whole Configs page needs a **lifetime** Hashem Pro license on the server where you make the configs or links. Configs and links you already made keep working without it.

> **Before you turn it on:** the Iran server is then used almost only for upload, and the datacenter may block or suspend it for heavy upload use. Hashem asks you to accept that this is your own responsibility, and writes the answer in the audit log.

- **New config:** pick your panel, a free port and the site it looks like. Hashem makes the whole inbound with new keys. Your tunnel must carry that port from Iran, with the same number on both servers. You import it yourself; the config maker below does that for you.
- **I have a link:** paste VLESS links with XHTTP, or the text of a subscription. For each you get two: the direct one, and a spare all through Iran. Nothing is stored.
- **Guide:** the steps below, inside the panel.

## Let Hashem make it: the config maker

**Configs** page. Hashem makes the inbounds inside your own panel, sets the Iran address on them and adds one user to all of them. You get the links.

| Name | What it is | Good for |
|---|---|---|
| 🦅 Falcon | VLESS, XHTTP, REALITY, direct download | speed; comes with a spare link through Iran |
| 🐎 Mustang | VLESS, TCP, REALITY, Vision | everyday use |
| 👻 Ghost | VLESS, XHTTP packet-up, REALITY | networks that cut long connections |
| 🛡 Titan | VLESS Encryption (ML-KEM-768), TCP | light, with no TLS |
| 🌪 Storm | Hysteria2 | lines that lose packets; needs the port's UDP |

- **Custom:** choose the protocol (VLESS, VMess, Trojan, Hysteria2), the transport (TCP, XHTTP, WebSocket, gRPC, HTTPUpgrade), the security (REALITY, TLS, none) and the rest yourself. The page only offers what works together.
- **User, volume and days:** a name, a limit in GB, days and, in 3x-ui, devices for the first user. The new configs can also go to everyone already in the panel.
- **Ports:** each config needs a port of its own that your tunnel carries. The free ones are filled in; add more to the tunnel for more configs.
- **3x-ui 3.12 or newer, on one of the two servers:** nothing to sign in to. Hashem asks 3x-ui for a token, uses it and deletes it. From the Iran server this goes over the Peer Link, so both servers need this version of Hashem.
- **3x-ui on another server:** give its address with the secret path, and an API token from its settings.
- **PasarGuard:** give its address and an admin, or an API key. Its core restarts for a moment.
- What you type is saved only if you tick **Keep this sign-in**: then it stays on this server, in a file only root reads, and the page never shows it again. An address must be HTTPS, or `http://127.0.0.1` when Hashem runs on the panel's own server.
- **Main panel and nodes:** connect to the main panel and choose the server that gets the configs. In PasarGuard, nodes with the same core get them together; Hashem names them.
- Titan, Falcon and Ghost need an app built on a recent Xray.
- To undo, delete them under **Configs in the panel**, and the user in your panel.

**Configs in the panel** lists every config of 3x-ui or PasarGuard, not only Hashem's: change its name, address, ports or REALITY site, turn it off and on, delete it, or take its users' links. In PasarGuard, off means that users no longer get it in their subscription.

On the Iran server, Hashem also checks whether the foreign port answers from outside the tunnel.

### 3x-ui 3.12 or newer

With the new config: Inbounds → **Import an Inbound**, paste, save. Then add your users to that inbound; every link and subscription it gives downloads directly.

By hand, on an XHTTP inbound:

1. **Stream** tab, transport XHTTP: right below **Uplink HTTP Method**, turn on **Use separate download**. Address: the foreign server. Port: the inbound's port. Security, SNI, public key, short ID and path: the same as the inbound itself.
2. Save. Then **Hosts** → **Add Host**: choose this inbound, and give the Iran server's address and the port your tunnel carries. Leave Security on `same`.
3. Take the user's link or subscription again.

### PasarGuard 5.3 or newer

1. Add the inbound to the core's config.
2. In Hosts, create a host for it with the foreign server's address, and disable it: it only supplies the download.
3. Create a second host with the Iran server's address. In Transport Settings, XHTTP, set **Download Settings** to the first host.
4. Create a third host with the Iran server's address and no Download Settings: the spare.

### Older versions and other panels

Make a VLESS inbound with XHTTP and paste its links in **I have a link**.

## Good to know

- **Users see the foreign address.** Where it is blocked, only the spare works, so give both.
- The port must be open in the foreign server's firewall. The inbound must listen on every address, must not expect the PROXY protocol, and its mode must not be `stream-one`.
- The user's app must be built on Xray and up to date.
- The download runs over the user's own international line. Where that is worse than the Iran server's, all through Iran is faster.
- The first connection after the inbound's Xray starts can take about 5 seconds.
- Errors are E-DIRECT-01, E-CFG-01 and E-CFG-02 in [error codes](ERROR_CODES.md).
