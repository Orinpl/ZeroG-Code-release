#!/usr/bin/env bash
set -euo pipefail

# ZeroG Code Remote Relay — One-Command Linux VPS Installer (systemd)
# Usage:
#   sudo bash deploy.sh
#   sudo PORT=18766 PUBLIC_URL="https://remote.example.com" ZEROG_RELAY_KEY="my-secret" bash deploy.sh

INSTALL_DIR="${INSTALL_DIR:-/opt/zerog-remote-relay}"
SERVICE_NAME="${SERVICE_NAME:-zerog-remote-relay}"
PORT="${PORT:-18766}"
HOST="${HOST:-0.0.0.0}"
PUBLIC_URL="${PUBLIC_URL:-}"
ZEROG_RELAY_KEY="${ZEROG_RELAY_KEY:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "[Error] Node.js >= 18 is required. Install Node.js first (e.g. via NodeSource or nvm)." >&2
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[Error] Node.js >= 18 is required (found $("$NODE_BIN" -v))." >&2
  exit 1
fi

if [ -z "$ZEROG_RELAY_KEY" ]; then
  ZEROG_RELAY_KEY="$("$NODE_BIN" -e "console.log(require('crypto').randomBytes(24).toString('base64url'))")"
  echo "[Info] Generated random ZEROG_RELAY_KEY: $ZEROG_RELAY_KEY"
fi

echo "[1/4] Copying relay files to $INSTALL_DIR ..."
mkdir -p "$INSTALL_DIR/mobile"
cp -f "$SCRIPT_DIR/server.mjs" "$INSTALL_DIR/server.mjs"
cp -f "$SCRIPT_DIR/mcpGateway.mjs" "$INSTALL_DIR/mcpGateway.mjs"
cp -rf "$SCRIPT_DIR/mobile/"* "$INSTALL_DIR/mobile/"

if [ ! -f "$INSTALL_DIR/config.json" ]; then
  cat > "$INSTALL_DIR/config.json" <<EOF
{
  "host": "${HOST}",
  "port": ${PORT},
  "publicUrl": "${PUBLIC_URL}",
  "trustProxy": true,
  "accessKey": "${ZEROG_RELAY_KEY}",
  "usersFile": "${INSTALL_DIR}/users.json",
  "pairCodeTtlMs": 900000,
  "roomGraceMs": 90000
}
EOF
  chmod 600 "$INSTALL_DIR/config.json"
  echo "[2/4] Created $INSTALL_DIR/config.json"
else
  echo "[2/4] Keeping existing $INSTALL_DIR/config.json"
fi

if [ ! -f "$INSTALL_DIR/users.json" ]; then
  cat > "$INSTALL_DIR/users.json" <<EOF
{
  "users": {}
}
EOF
  chmod 600 "$INSTALL_DIR/users.json"
fi

echo "[3/4] Writing systemd service /etc/systemd/system/${SERVICE_NAME}.service ..."
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=ZeroG Code Remote Relay Server
After=network.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
ExecStart=${NODE_BIN} ${INSTALL_DIR}/server.mjs
Restart=always
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF

echo "[4/4] Enabling and starting ${SERVICE_NAME} ..."
systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"
sleep 1
systemctl --no-pager --full status "${SERVICE_NAME}" || true

echo ""
echo "============================================================"
echo " ZeroG Code Remote Relay is running!"
echo " Config file : ${INSTALL_DIR}/config.json"
echo " Users file  : ${INSTALL_DIR}/users.json (hot-reloaded!)"
echo " Access Key  : ${ZEROG_RELAY_KEY}"
echo " Health URL  : http://127.0.0.1:${PORT}/api/health"
echo "============================================================"
echo " Tip: Put Caddy or Nginx with HTTPS in front of port ${PORT},"
echo " then enter your HTTPS URL & Access Key in VS Code -> ZeroG Remote!"
