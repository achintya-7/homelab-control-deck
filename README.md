# Homelab Control Deck

A small retro dashboard for your homelab: services, containers, systemd units,
Tailscale nets, Paseo agents, MCP auth, subscription usage and TCP listeners.
Zero npm dependencies; ships as a Docker container.

## Install (Docker)

Requirements: Linux host with Docker + Compose, user in the `docker` group.

```bash
git clone https://github.com/achintya-7/homelab-control-deck.git
cd homelab-control-deck
docker compose up -d --build
curl -fsS http://127.0.0.1:2205/api/health
```

Open http://127.0.0.1:2205 or `http://<host>:2205`.

For another user/host, create `.env` before running Compose:

```bash
cat > .env <<EOF
HOST_HOME=$HOME
DECK_UID=$(id -u)
DECK_GID=$(id -g)
DOCKER_GID=$(getent group docker | cut -d: -f3)
HOST_RUNTIME_DIR=/run/user/$(id -u)
EOF
docker compose up -d --build
```

The container runs as your uid/gid with host networking and mounts your home,
runtime dir, Tailscale socket and Docker socket. Optional host tools (`docker`,
`systemctl --user`, `ss`, `tailscale`, `claude`, `omp`, `paseo`) are detected
automatically. Trusted local software — do not expose it publicly.

## Agent install

Paste into any coding agent with shell access to the host:

```text
Install https://github.com/achintya-7/homelab-control-deck as a Docker container.
1. Clone the repo and cd into it.
2. Write .env with HOST_HOME=$HOME, DECK_UID=$(id -u), DECK_GID=$(id -g),
   DOCKER_GID=$(getent group docker | cut -d: -f3), HOST_RUNTIME_DIR=/run/user/$(id -u).
3. Run docker compose up -d --build. Stop any existing service bound to port 2205 first.
4. Verify /api/health and /api/status on 127.0.0.1:2205; check services, docker,
   systemd, tailscale and listeners fields.
5. Report the dashboard URL (http://<hostname>:2205) and any degraded cards.
Do not edit server.mjs or expose port 2205 publicly.
```
