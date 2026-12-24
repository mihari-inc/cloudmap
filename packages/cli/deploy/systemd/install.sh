#!/bin/sh
# SPDX-License-Identifier: MIT
#
# Installs the cloudmap agent as a systemd service.
#
# It creates the service user, the state directory and a 0600 environment file,
# then leaves the unit stopped: the operator fills in the token, the key and the
# ingest URL, starts it, and approves the fingerprint the agent prints.
set -eu

UNIT_DIR="${UNIT_DIR:-/etc/systemd/system}"
ENV_DIR="${ENV_DIR:-/etc/cloudmap}"
ENV_FILE="${ENV_FILE:-${ENV_DIR}/agent.env}"
STATE_DIR="${STATE_DIR:-/var/lib/cloudmap}"
SERVICE_USER="${SERVICE_USER:-cloudmap}"
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "install.sh must run as root: it creates a system user and writes to ${UNIT_DIR}." >&2
  exit 1
fi

if ! command -v cloudmap >/dev/null 2>&1; then
  echo "cloudmap is not on PATH. Install it first: npm i -g @mihari/cloudmap-cli" >&2
  exit 1
fi

if ! id "${SERVICE_USER}" >/dev/null 2>&1; then
  useradd --system --home-dir "${STATE_DIR}" --shell /usr/sbin/nologin "${SERVICE_USER}"
fi

install -d -m 0700 -o "${SERVICE_USER}" -g "${SERVICE_USER}" "${STATE_DIR}"
install -d -m 0750 -o root -g "${SERVICE_USER}" "${ENV_DIR}"

if [ ! -f "${ENV_FILE}" ]; then
  umask 077
  cat > "${ENV_FILE}" <<'TEMPLATE'
# Filled in by the operator. Keep this file 0600: it holds the agent's identity.
CLOUDMAP_INGEST_URL=https://example.invalid/v1/ingest/cloudmap
CLOUDMAP_TOKEN=
# Leave empty to let the agent generate and keep a key in /var/lib/cloudmap/agent.key.
CLOUDMAP_AGENT_KEY=
TEMPLATE
  chmod 0600 "${ENV_FILE}"
  echo "wrote ${ENV_FILE} — fill in CLOUDMAP_TOKEN and CLOUDMAP_INGEST_URL before starting"
fi

install -m 0644 "${SOURCE_DIR}/cloudmap-agent.service" "${UNIT_DIR}/cloudmap-agent.service"
systemctl daemon-reload

echo "installed. Next:"
echo "  1. edit ${ENV_FILE}"
echo "  2. systemctl enable --now cloudmap-agent"
echo "  3. journalctl -u cloudmap-agent  # note the Fingerprint line, then approve it in Mihari"
