# Homelab Control Deck

A retro-styled, single-page control deck for your homelab. It shows what is
running on the box, whether it is healthy, where to reach it, and what needs
attention — with zero npm dependencies.

![node](https://img.shields.io/badge/node-24%2B-3c873a) ![deps](https://img.shields.io/badge/dependencies-0-blue)

## Features

- **Service matrix** — Docker containers and systemd user services with live
  health, latency, ports, PID/ref, and Tailscale MagicDNS URLs.
- **Clickable, readable URLs** — every service endpoint is a real link that
  opens the site in a new tab, plus copy buttons in the expanded detail view.
- **MCP auth matrix** — Claude Code and omp MCP server status from their local
  configs/token stores.
- **Subscription burn** — Claude Code and OpenCode Go limits with reset times,
  plus an omp local token/cost ledger.
- **Tailnet cards** — primary and optional secondary Tailscale tailnet status.
- **Agents** — Paseo agent roster and status counts.
- **TCP listeners** — `ss` listener table behind a collapsible drawer.
- **Four themes** — Phosphor, Amber, Synthwave and Retro OS, switchable in the
  header and persisted in `localStorage`.
- **Responsive** — usable on laptops, phones, and tailnet browsers.
- **Read-only** — serves status data only; it never mutates services.

## Requirements

- **Node.js 24+** (tested on Node 26; uses the built-in `node:sqlite` module).
- No `npm install` step: everything is standard library.

Everything else is optional and degrades gracefully when missing:

- Docker (`docker ps`) for container rows
- `systemctl --user` for user-service rows
- `ss` for TCP listeners
- `tailscale` for tailnet cards and MagicDNS URLs
- Claude Code (`claude` CLI) for MCP status and usage
- omp (`omp` CLI) for MCP status, provider usage and local ledger
- Paseo (`paseo` CLI) for the agent roster

## Quick start

```bash
git clone https://github.com/achintya-7/homelab-control-deck.git
cd homelab-control-deck
PORT=8788 HOST=127.0.0.1 node server.mjs
```

Open <http://127.0.0.1:8788>. For access from your laptop/phone over Tailscale,
bind to `0.0.0.0` (or your tailnet IP) and open the host's MagicDNS name on
port `8788`.

Smoke checks:

```bash
curl -fsS http://127.0.0.1:8788/api/health
curl -fsS http://127.0.0.1:8788/api/status | jq '{services: (.services|length), magic: .tailscale.magicHost}'
```

## Run as a Docker container

The image is based on Arch Linux so the host's CLI tools and user configs work
unchanged inside the container. The compose file uses host networking and
mounts the host home, runtime dir, Tailscale socket and Docker socket so the
dashboard keeps collecting the same data as the native service.

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8788/api/health
```

Defaults match a typical single-user homelab (`uid/gid 1000`, home
`/home/achintya`, runtime `/run/user/1000`). Override these in a local `.env`
when needed:

```bash
cat > .env <<EOF
HOST_HOME=$HOME
DECK_UID=$(id -u)
DECK_GID=$(id -g)
DOCKER_GID=$(getent group docker | cut -d: -f3)
HOST_RUNTIME_DIR=/run/user/$(id -u)
MAGIC_FALLBACK=homelab.your-tailnet.ts.net
EOF
docker compose up -d --build
```

The container runs as your user (not root) but can read your home directory
and talk to the Docker/Tailscale sockets. Treat the container as trusted local
code; do not publish it to the public internet. The `systemd` package in the
image only provides the `systemctl` client for `systemctl --user` D-Bus calls.

Stop a native systemd instance before starting the container if it is already
bound to port `8788`:

```bash
systemctl --user disable --now homelab-dashboard.service
```

## Run as a systemd user service

A unit template lives at [`deploy/homelab-control-deck.service`](deploy/homelab-control-deck.service).
It assumes the checkout is at `~/homelab/dashboard`; adjust `WorkingDirectory`
and `ExecStart` if yours lives elsewhere.

```bash
mkdir -p ~/.config/systemd/user
cp deploy/homelab-control-deck.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now homelab-control-deck.service
systemctl --user status homelab-control-deck.service
```

If `node` is installed at a non-standard path, set `ExecStart` to its absolute
path (for example `%h/.local/bin/node`).

## Configuration

| Environment variable | Default | Purpose |
|---|---|---|
| `PORT` | `8788` | HTTP listen port |
| `HOST` | `0.0.0.0` | Bind address. Use `127.0.0.1` or a tailnet IP to avoid LAN exposure |
| `HOME` | current user's home | Root for reading `~/.claude*`, `~/.omp*`, `~/.paseo*`; in Docker, set via `HOST_HOME` |
| `MAGIC_FALLBACK` / `MAGIC_HOST` | hostname | Host used for service links when Tailscale MagicDNS is unavailable |
| `TAILSCALE_SECONDARY_SOCKET` | `$XDG_RUNTIME_DIR/tailscaled-aftershoot.sock` | Optional second tailscaled socket; ignored unless the socket exists |
| `XDG_RUNTIME_DIR` | `/run/user/<uid>` | Used for the secondary tailnet socket and MCP env lookup |

The HTTP server exposes no secrets: `/api/status` contains probe results,
service metadata, masked account labels and counts. Tokens are only used
server-side to probe status and are never serialized into API responses.
Still, the API exposes local service names, ports and paths — keep it on
localhost or your tailnet. There is no built-in authentication.

## Customize your services

Add or edit entries in the `DOCKER_META` and `SYSTEMD_META` maps near the top
of `server.mjs`. Systemd units only appear once they are listed there; Docker
containers appear automatically but use their container name as the label
until you add metadata.

```js
const DOCKER_META = {
  jellyfin: {
    label: 'Jellyfin',
    desc: 'Media streaming server',
    category: 'MEDIA',
    webPorts: [8096],
    path: '/',
  },
  samba: {
    label: 'Samba',
    desc: 'SMB shares',
    category: 'STORAGE',
    ports: [139, 445],
    noWeb: true,
  },
};

const SYSTEMD_META = {
  'my-app.service': {
    label: 'My App',
    desc: 'Local web app',
    category: 'APPS',
    ports: [9000],
    probe: { type: 'http', port: 9000, path: '/health' },
    webPort: 9000,
    webPath: '/',
    loopback: true, // link opens http://127.0.0.1:9000 instead of MagicDNS
  },
};
```

Useful metadata fields:

- `label`, `desc`, `category` — display text
- `ports` / `webPorts` — advertised ports; used when Docker does not publish ports
- `webPort`, `webPath`, `path` — port and path used to build the clickable URL
- `probe: { type: 'http' | 'tcp', port, path?, host? }` — health probe; use
  `host: 'tailscale'` to probe via the tailnet IPv4
- `loopback: true` — service listens only on `127.0.0.1`; links use loopback
- `noWeb: true` — skip URL/probe generation (for SMB, DNS, etc.)

## API

- `GET /api/health` — `{ ok: true, service: "homelab-control-deck", time }`
- `GET /api/status` — full dashboard snapshot (aggregated, cached where noted)
- `GET /` — dashboard HTML; `/style.css`, `/app.js` static assets

## Keyboard shortcuts & themes

- Click the theme buttons (Phosphor, Amber, Synthwave, Retro OS); the choice is
  persisted in `localStorage` under `control-deck-theme`.
- `T` cycles themes.
- `R` refreshes immediately.
- `AUTO 10s` toggles background polling (slower refresh while a scan is active).

## Notes

- Service URLs come from Tailscale MagicDNS when available. The primary node's
  MagicDNS name is derived from `tailscale status --json`; if Tailscale is not
  installed, set `MAGIC_FALLBACK` to the hostname you use to reach the box.
- The secondary tailnet card is optional; configure
  `TAILSCALE_SECONDARY_SOCKET` if you run a userspace tailscaled instance.
- The dashboard runs as your user and reads configs from your home directory.
  Review `server.mjs` before exposing it beyond your own tailnet or localhost.
- In Docker, `network_mode: host` makes probes and `ss` see the host's
  loopback/network; `pid: host` exposes process names for listeners. If your
  host does not run Docker/Tailscale, the corresponding cards degrade
  gracefully.

## License

MIT
