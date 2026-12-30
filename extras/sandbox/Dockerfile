# Minimal hardened non-root Node.js image for agent-rig Layer 2 B0 container execution.
# node:20-alpine already includes non-root user `nobody:nogroup` (65534:65534).
# On Linux hosts, pass `--user $(id -u):$(id -g)` if bind-mounted /workspace requires host UID write access.
FROM node:20-alpine

RUN apk add --no-cache git

ENV HOME=/tmp \
    npm_config_cache=/tmp/.npm

WORKDIR /workspace
USER 65534:65534
CMD ["node", "--version"]
