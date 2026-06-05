#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# ACE-Step-Max — Stop Script (Linux)
#
# Stops all ACE-Step-Max services (ACE-Step API, Express, React frontend).
# Works even if services were started from another terminal.
#
# Usage:
#   ./stop.sh              — Stop all services
#   ./stop.sh --force      — Send SIGKILL instead of SIGTERM
# ═══════════════════════════════════════════════════════════════════════════════

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

FORCE=false
[[ "${1:-}" == "--force" ]] && FORCE=true

SIGNAL="TERM"
[[ "$FORCE" == true ]] && SIGNAL="KILL"

echo -e "${BOLD}${CYAN}Stopping ACE-Step-Max services...${NC}"
echo

KILLED=0

# Find and kill processes by port
kill_by_port() {
    local port=$1
    local name=$2
    local pids=""

    if command -v ss &>/dev/null; then
        pids=$(ss -tlnp 2>/dev/null | grep ":${port} " | grep -oP 'pid=\K[0-9]+' | sort -u || true)
    elif command -v lsof &>/dev/null; then
        pids=$(lsof -ti ":$port" -sTCP:LISTEN 2>/dev/null || true)
    fi

    if [[ -n "$pids" ]]; then
        for pid in $pids; do
            if [[ "$pid" == "1" ]]; then
                echo -e "  ${YELLOW}Skipping PID 1 for $name (port $port)${NC}"
                continue
            fi
            kill -"$SIGNAL" "$pid" 2>/dev/null && {
                echo -e "  ${GREEN}Stopped${NC} $name (PID $pid, port $port)"
                KILLED=$((KILLED + 1))
            } || echo -e "  ${YELLOW}Could not stop${NC} $name (PID $pid)"
        done
    else
        echo -e "  ${CYAN}Not running${NC}: $name (port $port)"
    fi
}

# Also kill by process name (fallback for processes not bound to a port)
kill_by_name() {
    local pattern=$1
    local name=$2
    local pids

    pids=$(pgrep -f "$pattern" 2>/dev/null || true)

    if [[ -n "$pids" ]]; then
        for pid in $pids; do
            # Don't kill ourselves or init
            [[ "$pid" == "$$" || "$pid" == "1" ]] && continue
            kill -"$SIGNAL" "$pid" 2>/dev/null && {
                echo -e "  ${GREEN}Stopped${NC} $name (PID $pid)"
                KILLED=$((KILLED + 1))
            }
        done
    fi
}

# ─── Stop services ───────────────────────────────────────────────────────────
echo -e "${BOLD}By port:${NC}"
kill_by_port 8001 "ACE-Step API"
kill_by_port 3001 "Express Server"
kill_by_port 3000 "React Frontend"

echo
echo -e "${BOLD}By process name (fallback):${NC}"
kill_by_name "acestep-api" "ACE-Step API process"
kill_by_name "tsx.*server.*index" "Express server process"
kill_by_name "vite.*--host" "Vite dev server"

echo

if [[ $KILLED -gt 0 ]]; then
    echo -e "${GREEN}${BOLD}$KILLED process(es) stopped.${NC}"
    # Wait for ports to free up
    sleep 1
else
    echo -e "${YELLOW}No running services found.${NC}"
fi
