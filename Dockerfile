FROM archlinux:latest

RUN pacman -Syu --noconfirm --needed \
      ca-certificates \
      docker \
      iproute2 \
      nodejs \
      systemd \
      systemd-sysvcompat \
      tailscale \
    && pacman -Scc --noconfirm

WORKDIR /app
COPY server.mjs ./
COPY public ./public

ENV NODE_ENV=production \
    PORT=2205 \
    HOST=0.0.0.0

EXPOSE 2205

CMD ["node", "server.mjs"]
