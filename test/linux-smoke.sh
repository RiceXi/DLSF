#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="${NODE_BIN:-node}"
TEST_PORT="${DLSF_TEST_PORT:-32100}"
TEMP_DIR="$(mktemp -d)"
LOG_FILE="$TEMP_DIR/service.log"
SERVICE_PID=""

cleanup() {
    if [[ -n "$SERVICE_PID" ]] && kill -0 "$SERVICE_PID" 2>/dev/null; then
        kill -TERM "$SERVICE_PID" 2>/dev/null || true
        wait "$SERVICE_PID" 2>/dev/null || true
    fi
    rm -rf "$TEMP_DIR"
}
trap cleanup EXIT

cd "$ROOT_DIR"
env \
    DLSF_CONFIG="$TEMP_DIR/config.yml" \
    DLSF_STATE_FILE="$TEMP_DIR/runtime.json" \
    DLSF_PORT="$TEST_PORT" \
    DLSF_SAFE_MODE=true \
    DLSF_AUTO_START_BROWSER=false \
    DLSF_POLLING_ENABLED=false \
    "$NODE_BIN" --openssl-config=./openssl.cnf app.js >"$LOG_FILE" 2>&1 &
SERVICE_PID="$!"

ready=0
for _ in $(seq 1 160); do
    if curl --noproxy '*' -fsS "http://127.0.0.1:$TEST_PORT/healthz" >/dev/null 2>&1; then
        ready=1
        break
    fi
    if ! kill -0 "$SERVICE_PID" 2>/dev/null; then
        break
    fi
    sleep 0.25
done

if [[ "$ready" -ne 1 ]]; then
    echo "Service failed to start" >&2
    ps -o pid,stat,cmd -p "$SERVICE_PID" >&2 || true
    ss -lntp >&2 || true
    curl --noproxy '*' -v "http://127.0.0.1:$TEST_PORT/healthz" >&2 || true
    sleep 0.2
    cat "$LOG_FILE" >&2
    exit 1
fi

PING_JSON="$(curl --noproxy '*' -fsS "http://127.0.0.1:$TEST_PORT/api/dlsf/ping")"
STATUS_JSON="$(curl --noproxy '*' -fsS "http://127.0.0.1:$TEST_PORT/api/dlsf/worker/status")"
HOME_HTML="$(curl --noproxy '*' -fsS "http://127.0.0.1:$TEST_PORT/")"
[[ "$PING_JSON" == *'"ok":true'* ]]
[[ "$STATUS_JSON" == *'"enabled":false'* ]]
[[ "$HOME_HTML" == *"DLSF"* ]]
[[ "$HOME_HTML" == *'id="logs-content"'* ]]
[[ "$HOME_HTML" == *'id="switch-main" disabled'* ]]
[[ "$HOME_HTML" != *"fonts.googleapis.com"* ]]
LOGS_JS="$(curl --noproxy '*' -fsS "http://127.0.0.1:$TEST_PORT/js/logs.js")"
[[ "$LOGS_JS" == *"refreshLogsView"* ]]
ICON_CSS="$(curl --noproxy '*' -fsS "http://127.0.0.1:$TEST_PORT/css/material-icons.css")"
[[ "$ICON_CSS" == *"material-icons-outlined.otf"* ]]
curl --noproxy '*' -fsS -o /dev/null "http://127.0.0.1:$TEST_PORT/font/material-icons.ttf"

CONFIG_JSON="$(curl --noproxy '*' -fsS -X POST \
    -H 'Content-Type: application/json' \
    -d '{"intervalMs":100,"checkIfFull":false,"targets":[]}' \
    "http://127.0.0.1:$TEST_PORT/api/dlsf/worker/config")"
[[ "$CONFIG_JSON" == *'"DLSF_SUCCESS":true'* ]]
[[ "$CONFIG_JSON" == *'"intervalMs":100'* ]]
[[ "$CONFIG_JSON" == *'"enabled":false'* ]]

LOGS_JSON="$(curl --noproxy '*' -fsS \
    "http://127.0.0.1:$TEST_PORT/api/dlsf/worker/logs")"
[[ "$LOGS_JSON" == *'"latestId"'* ]]
[[ "$LOGS_JSON" == *'Configuration loaded from'* ]]

"$NODE_BIN" -e "
const WebSocket = require('ws')
const ws = new WebSocket('ws://127.0.0.1:$((TEST_PORT + 1))')
const timer = setTimeout(() => process.exit(1), 3000)
ws.on('message', message => {
    if (message.toString() !== '{\"type\":\"dlsf-ws-ready\"}') process.exit(1)
    clearTimeout(timer)
    ws.close()
    process.exit(0)
})
ws.on('error', error => {
    console.error(error.message)
    process.exit(1)
})
"

kill -TERM "$SERVICE_PID"
for _ in $(seq 1 80); do
    if ! kill -0 "$SERVICE_PID" 2>/dev/null; then
        break
    fi
    sleep 0.25
done
if kill -0 "$SERVICE_PID" 2>/dev/null; then
    echo "Service did not stop after SIGTERM" >&2
    cat "$LOG_FILE" >&2
    exit 1
fi
wait "$SERVICE_PID"
SERVICE_PID=""

grep -q "Shutting down (SIGTERM)" "$LOG_FILE"
grep -q "Configuration loaded from $TEMP_DIR/config.yml" "$LOG_FILE"
echo "LINUX_SMOKE_OK"
