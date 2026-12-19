#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    cat <<'EOF'
Usage: sudo ./deploy/install-ubuntu.sh

Installs DLSF into /opt/dlsf, installs Node.js 22 when the current Node version
is older than 20, enables the dlsf systemd service, and creates
/etc/dlsf/dlsf.env from the example file.

Environment overrides:
  DLSF_INSTALL_DIR  Installation directory (default: /opt/dlsf)
EOF
    exit 0
fi

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
    echo "Please run this installer as root: sudo $0" >&2
    exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
    echo "This installer requires Ubuntu/Debian with apt-get." >&2
    exit 1
fi

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL_DIR="${DLSF_INSTALL_DIR:-/opt/dlsf}"
if [[ ! "$INSTALL_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
    echo "DLSF_INSTALL_DIR must be an absolute path containing only letters, digits, dot, slash, underscore, and hyphen." >&2
    exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl git gnupg

node_major() {
    if command -v node >/dev/null 2>&1; then
        node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0
    else
        echo 0
    fi
}

if [[ "$(node_major)" -lt 20 ]]; then
    echo "Installing Node.js 22 from NodeSource..."
    curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
    bash /tmp/nodesource_setup.sh
    rm -f /tmp/nodesource_setup.sh
    apt-get install -y nodejs
fi

if [[ "$(node_major)" -lt 20 ]]; then
    echo "Node.js 20 or newer is required." >&2
    exit 1
fi

if ! id -u dlsf >/dev/null 2>&1; then
    useradd --system --home-dir "$INSTALL_DIR" --shell /usr/sbin/nologin dlsf
fi

install -d -m 0755 "$INSTALL_DIR"
if [[ "$SOURCE_DIR" != "$INSTALL_DIR" ]]; then
    # Copy the checkout without runtime data, local configuration, or Git metadata.
    tar -C "$SOURCE_DIR" \
        --exclude=.git \
        --exclude=.upstream \
        --exclude=node_modules \
        --exclude=data \
        --exclude=config.yml \
        --exclude=dist \
        -cf - . | tar -C "$INSTALL_DIR" -xf -
fi

install -d -m 0755 "$INSTALL_DIR/public" "$INSTALL_DIR/views"
install -d -m 0700 -o dlsf -g dlsf "$INSTALL_DIR/data"
if [[ ! -f "$INSTALL_DIR/config.yml" ]]; then
    install -m 0600 -o dlsf -g dlsf "$INSTALL_DIR/config.yml.default" "$INSTALL_DIR/config.yml"
fi

(
    cd "$INSTALL_DIR"
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
)
chown -R dlsf:dlsf "$INSTALL_DIR"

install -d -m 0750 -o root -g dlsf /etc/dlsf
if [[ ! -f /etc/dlsf/dlsf.env ]]; then
    install -m 0640 -o root -g dlsf "$INSTALL_DIR/deploy/dlsf.env.example" /etc/dlsf/dlsf.env
fi

if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then
    sed "s|/opt/dlsf|$INSTALL_DIR|g" "$INSTALL_DIR/deploy/dlsf.service" > /etc/systemd/system/dlsf.service
    chmod 0644 /etc/systemd/system/dlsf.service
    systemctl daemon-reload
    systemctl enable dlsf.service
    systemctl restart dlsf.service

    echo
    echo "DLSF installed at $INSTALL_DIR"
    echo "Next steps:"
    echo "  1. Edit /etc/dlsf/dlsf.env and $INSTALL_DIR/config.yml."
    echo "  2. Run: sudo systemctl restart dlsf"
    echo "  3. Check: curl http://127.0.0.1:3000/healthz"
    echo "  4. Logs:  journalctl -u dlsf -f"
    echo "  5. Update: cd <source-checkout> && git pull --ff-only && sudo ./deploy/install-ubuntu.sh"
else
    install -m 0755 "$INSTALL_DIR/deploy/dlsf-ctl.sh" /usr/local/bin/dlsf-ctl
    if command -v runuser >/dev/null 2>&1; then
        runuser -u dlsf -- dlsf-ctl restart
    else
        su -s /bin/bash dlsf -c "dlsf-ctl restart"
    fi

    echo
    echo "DLSF installed at $INSTALL_DIR (container mode, no systemd)"
    echo "Next steps:"
    echo "  1. Edit /etc/dlsf/dlsf.env and $INSTALL_DIR/config.yml."
    echo "  2. Run: sudo dlsf-ctl restart"
    echo "  3. Check: curl http://127.0.0.1:3000/healthz"
    echo "  4. Logs:  dlsf-ctl logs"
    echo "  5. Update: cd <source-checkout> && git pull --ff-only && sudo ./deploy/install-ubuntu.sh"
fi
