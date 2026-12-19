#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="${DLSF_INSTALL_DIR:-/opt/dlsf}"
ENV_FILE="${DLSF_ENV_FILE:-/etc/dlsf/dlsf.env}"
NODE_BIN="${DLSF_NODE_BIN:-/usr/bin/node}"
DATA_DIR="${DLSF_DATA_DIR:-$INSTALL_DIR/data}"
PID_FILE="$DATA_DIR/dlsf.pid"
LOG_FILE="$DATA_DIR/dlsf.log"

if [[ "${EUID:-$(id -u)}" -eq 0 && "${DLSF_CTL_AS_ROOT:-0}" != "1" ]] \
    && id -u dlsf >/dev/null 2>&1 \
    && command -v runuser >/dev/null 2>&1; then
    export DLSF_CTL_AS_ROOT=1
    exec runuser -u dlsf -- env \
        DLSF_CTL_AS_ROOT=1 \
        DLSF_INSTALL_DIR="$INSTALL_DIR" \
        DLSF_ENV_FILE="$ENV_FILE" \
        DLSF_NODE_BIN="$NODE_BIN" \
        DLSF_DATA_DIR="$DATA_DIR" \
        "$0" "$@"
fi

usage() {
    cat <<'EOF'
Usage: dlsf-ctl {start|stop|restart|status|logs}
EOF
}

load_environment() {
    if [[ -f "$ENV_FILE" ]]; then
        set -a
        # shellcheck disable=SC1090
        source "$ENV_FILE"
        set +a
    fi
}

read_pid() {
    if [[ -f "$PID_FILE" ]]; then
        tr -d '[:space:]' < "$PID_FILE"
    fi
}

is_running() {
    local pid
    pid="$(read_pid)"
    [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

start_service() {
    local pid
    if is_running; then
        echo "dlsf is already running (PID $(read_pid))"
        return 0
    fi

    mkdir -p "$DATA_DIR"
    rm -f "$PID_FILE"
    load_environment
    cd "$INSTALL_DIR"
    nohup "$NODE_BIN" \
        --openssl-config="$INSTALL_DIR/openssl.cnf" \
        "$INSTALL_DIR/app.js" >>"$LOG_FILE" 2>&1 &
    pid="$!"
    echo "$pid" > "$PID_FILE"
    sleep 1

    if ! is_running; then
        rm -f "$PID_FILE"
        echo "dlsf failed to start; recent log output:" >&2
        tail -n 30 "$LOG_FILE" >&2 || true
        return 1
    fi

    echo "dlsf started (PID $pid)"
    echo "log: $LOG_FILE"
}

stop_service() {
    local pid
    if ! is_running; then
        rm -f "$PID_FILE"
        echo "dlsf is not running"
        return 0
    fi

    pid="$(read_pid)"
    kill -TERM "$pid"
    for _ in $(seq 1 120); do
        if ! kill -0 "$pid" 2>/dev/null; then
            rm -f "$PID_FILE"
            echo "dlsf stopped"
            return 0
        fi
        sleep 0.25
    done

    echo "dlsf did not stop within 30 seconds (PID $pid)" >&2
    return 1
}

status_service() {
    if is_running; then
        echo "dlsf is running (PID $(read_pid))"
        echo "log: $LOG_FILE"
        return 0
    fi
    echo "dlsf is not running"
    return 1
}

case "${1:-}" in
    start)
        start_service
        ;;
    stop)
        stop_service
        ;;
    restart)
        stop_service
        start_service
        ;;
    status)
        status_service
        ;;
    logs)
        tail -f "$LOG_FILE"
        ;;
    *)
        usage
        exit 2
        ;;
esac
