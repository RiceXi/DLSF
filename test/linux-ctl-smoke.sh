#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="${NODE_BIN:-node}"
TEST_PORT="${DLSF_TEST_PORT:-32200}"
TEMP_DIR="$(mktemp -d)"

ctl() {
    env \
        DLSF_CTL_AS_ROOT=1 \
        DLSF_INSTALL_DIR="$ROOT_DIR" \
        DLSF_ENV_FILE="$TEMP_DIR/none.env" \
        DLSF_NODE_BIN="$NODE_BIN" \
        DLSF_DATA_DIR="$TEMP_DIR/data" \
        DLSF_CONFIG="$TEMP_DIR/config.yml" \
        DLSF_STATE_FILE="$TEMP_DIR/runtime.json" \
        DLSF_PORT="$TEST_PORT" \
        DLSF_SAFE_MODE=true \
        DLSF_AUTO_START_BROWSER=false \
        DLSF_POLLING_ENABLED=false \
        bash "$ROOT_DIR/deploy/dlsf-ctl.sh" "$@"
}

cleanup() {
    ctl stop >/dev/null 2>&1 || true
    rm -rf "$TEMP_DIR"
}
trap cleanup EXIT

ctl start
ready=0
for _ in $(seq 1 160); do
    if curl --noproxy '*' -fsS "http://127.0.0.1:$TEST_PORT/healthz" >/dev/null 2>&1; then
        ready=1
        break
    fi
    sleep 0.25
done
if [[ "$ready" -ne 1 ]]; then
    echo "dlsf-ctl service failed to become ready" >&2
    tail -n 40 "$TEMP_DIR/data/dlsf.log" >&2 || true
    exit 1
fi

ctl status
ctl stop
if ctl status >/dev/null 2>&1; then
    echo "dlsf-ctl reported a stopped service as running" >&2
    exit 1
fi
echo "LINUX_CTL_SMOKE_OK"
