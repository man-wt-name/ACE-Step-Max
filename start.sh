#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# ACE-Step-Max — Start Script (Linux)
#
# Starts the full stack in the correct order:
#   1. ACE-Step-1.5 API server   (port 8001) — Python/FastAPI + Gradio
#   2. ace-step-ui Express server (port 3001) — Node.js backend
#   3. ace-step-ui React frontend (port 3000) — Vite dev server
#
# Usage:
#   ./start.sh             — Start all (default)
#   ./start.sh --no-ui     — Skip React frontend (production mode)
#   ./start.sh --api-only  — Start only ACE-Step API server
#
# Ctrl+C gracefully shuts down all services.
# ═══════════════════════════════════════════════════════════════════════════════

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ACE_STEP_DIR="$SCRIPT_DIR/ACE-Step-1.5"
UI_DIR="$SCRIPT_DIR/ace-step-ui"
UI_SERVER_DIR="$UI_DIR/server"

# ─── Colors ───────────────────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

info()    { echo -e "${BLUE}[INFO]${NC} $*"; }
success() { echo -e "${GREEN}[OK]${NC} $*"; }
warn()    { echo -e "${YELLOW}[WARN]${NC} $*"; }
error()   { echo -e "${RED}[ERROR]${NC} $*"; }

# ─── Parse arguments ─────────────────────────────────────────────────────────
START_API=true
START_SERVER=true
START_FRONTEND=true

for arg in "$@"; do
    case "$arg" in
        --no-ui)      START_FRONTEND=false ;;
        --api-only)   START_SERVER=false; START_FRONTEND=false ;;
        --server-only) START_API=false; START_FRONTEND=false ;;
        --help|-h)
            echo "Usage: ./start.sh [options]"
            echo
            echo "Options:"
            echo "  (none)        Start all services (default)"
            echo "  --no-ui       Skip React frontend (production / API-only mode)"
            echo "  --api-only    Start only ACE-Step API server (port 8001)"
            echo "  --server-only Start only Express server (port 3001)"
            echo "  --help        Show this help"
            exit 0
            ;;
        *)
            error "Unknown option: $arg"
            echo "Run ./start.sh --help for usage"
            exit 1
            ;;
    esac
done

# ─── PIDs for cleanup ────────────────────────────────────────────────────────
ACE_PID=""
SERVER_PID=""
FRONTEND_PID=""

cleanup() {
    echo
    echo -e "${YELLOW}Shutting down...${NC}"

    [[ -n "$FRONTEND_PID" ]] && kill "$FRONTEND_PID" 2>/dev/null && echo -e "  ${CYAN}Stopped React frontend (PID $FRONTEND_PID)${NC}"
    [[ -n "$SERVER_PID" ]]   && kill "$SERVER_PID" 2>/dev/null && echo -e "  ${CYAN}Stopped Express server (PID $SERVER_PID)${NC}"
    [[ -n "$ACE_PID" ]]      && kill "$ACE_PID" 2>/dev/null && echo -e "  ${CYAN}Stopped ACE-Step API   (PID $ACE_PID)${NC}"

    # Wait a moment for processes to exit, then force-kill stragglers
    sleep 1
    [[ -n "$FRONTEND_PID" ]] && kill -9 "$FRONTEND_PID" 2>/dev/null || true
    [[ -n "$SERVER_PID" ]]   && kill -9 "$SERVER_PID" 2>/dev/null || true
    [[ -n "$ACE_PID" ]]      && kill -9 "$ACE_PID" 2>/dev/null || true

    echo -e "${GREEN}All services stopped.${NC}"
    exit 0
}

trap cleanup SIGINT SIGTERM

# ─── Pre-flight checks ──────────────────────────────────────────────────────
echo
echo -e "${BOLD}${CYAN}╔══════════════════════════════════════════════════════╗${NC}"
echo -e "${BOLD}${CYAN}║       ACE-Step-Max — Starting Services              ║${NC}"
echo -e "${BOLD}${CYAN}╚══════════════════════════════════════════════════════╝${NC}"
echo

# Check uv
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
if ! command -v uv &>/dev/null; then
    error "uv not found. Run ./install.sh first."
    exit 1
fi

# Check Node.js
if [[ "$START_SERVER" == true || "$START_FRONTEND" == true ]]; then
    if ! command -v node &>/dev/null; then
        # Try nvm
        export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
        [[ -s "$NVM_DIR/nvm.sh" ]] && . "$NVM_DIR/nvm.sh" 2>/dev/null || true
    fi
    if ! command -v node &>/dev/null; then
        error "Node.js not found. Run ./install.sh first or install Node.js 18+."
        exit 1
    fi
fi

# Check that environments exist
if [[ "$START_API" == true ]] && [[ ! -d "$ACE_STEP_DIR/.venv" ]]; then
    error "ACE-Step Python environment not found. Run ./install.sh first."
    exit 1
fi

# Load .env from ace-step-ui if it exists
if [[ -f "$UI_DIR/.env" ]]; then
    set -a
    # Only export variables, don't fail on comments or empty lines
    while IFS='=' read -r key value || [[ -n "$key" ]]; do
        [[ -z "$key" || "$key" =~ ^[[:space:]]*# ]] && continue
        key="${key#"${key%%[![:space:]]*}"}"
        key="${key%"${key##*[![:space:]]}"}"
        value="${value#"${value%%[![:space:]]*}"}"
        value="${value%"${value##*[![:space:]]}"}"
        export "$key=$value" 2>/dev/null || true
    done < "$UI_DIR/.env"
    set +a
fi

ACE_PORT="${ACESTEP_API_PORT:-8001}"
ACE_HOST="${ACESTEP_API_HOST:-127.0.0.1}"
EXPRESS_PORT="${PORT:-3001}"

# Read model configuration from .env
DIT_MODEL="${ACESTEP_CONFIG_PATH:-acestep-v15-turbo}"
LM_MODEL="${ACESTEP_LM_MODEL_PATH:-acestep-5Hz-lm-1.7B}"
BATCH_SIZE="${ACESTEP_BATCH_SIZE:-1}"
INIT_LLM="${ACESTEP_INIT_LLM:-true}"

info "Configuration:"
echo -e "  DiT model:     ${CYAN}$DIT_MODEL${NC}"
echo -e "  LM model:      ${CYAN}$LM_MODEL${NC}"
echo -e "  Batch size:    ${CYAN}$BATCH_SIZE${NC}"
echo -e "  Init LLM:      ${CYAN}$INIT_LLM${NC}"
echo -e "  ACE-Step host: ${CYAN}$ACE_HOST:$ACE_PORT${NC}"
echo

# ─── Check if models are downloaded ─────────────────────────────────────────
CHECKPOINTS_DIR="$ACE_STEP_DIR/checkpoints"
DIT_MODEL_DIR="$CHECKPOINTS_DIR/$DIT_MODEL"
LM_MODEL_DIR="$CHECKPOINTS_DIR/$LM_MODEL"

if [[ "$START_API" == true ]]; then
    if [[ ! -d "$DIT_MODEL_DIR" ]]; then
        error "DiT model not found: $DIT_MODEL_DIR"
        error "Run ./install.sh first to download models."
        exit 1
    fi
    
    if [[ "$INIT_LLM" == "true" ]] && [[ ! -d "$LM_MODEL_DIR" ]]; then
        error "LM model not found: $LM_MODEL_DIR"
        error "Run ./install.sh first to download models."
        exit 1
    fi
    
    success "Models verified"
fi

# ─── Check for port conflicts ────────────────────────────────────────────────
check_port() {
    local port=$1
    local name=$2
    if command -v ss &>/dev/null; then
        if ss -tlnp 2>/dev/null | grep -q ":${port} " ; then
            error "Port $port ($name) is already in use!"
            error "Kill the existing process or change the port in .env"
            return 1
        fi
    elif command -v lsof &>/dev/null; then
        if lsof -i ":$port" -sTCP:LISTEN &>/dev/null; then
            error "Port $port ($name) is already in use!"
            return 1
        fi
    fi
    return 0
}

if [[ "$START_API" == true ]]; then
    check_port "$ACE_PORT" "ACE-Step API" || exit 1
fi
if [[ "$START_SERVER" == true ]]; then
    check_port "$EXPRESS_PORT" "Express server" || exit 1
fi
if [[ "$START_FRONTEND" == true ]]; then
    check_port 3000 "React frontend" || exit 1
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Start ACE-Step API Server
# ═══════════════════════════════════════════════════════════════════════════════
if [[ "$START_API" == true ]]; then
    echo -e "${BOLD}[1/3] Starting ACE-Step API server...${NC}"

    cd "$ACE_STEP_DIR"

    # Set env vars for ACE-Step
    export ACESTEP_API_HOST="$ACE_HOST"
    export ACESTEP_API_PORT="$ACE_PORT"
    export ACESTEP_INIT_LLM="$INIT_LLM"
    export ACESTEP_CONFIG_PATH="$DIT_MODEL"
    export ACESTEP_LM_MODEL_PATH="$LM_MODEL"
    export ACESTEP_BATCH_SIZE="$BATCH_SIZE"

    # Build uv run command with model arguments
    ACE_ARGS="acestep-api --host $ACE_HOST --port $ACE_PORT"
    ACE_ARGS="$ACE_ARGS --lm-model-path $LM_MODEL"

    # Start in background, redirect output to log
    ACE_LOG="$SCRIPT_DIR/logs/acestep-api.log"
    mkdir -p "$SCRIPT_DIR/logs"

    uv run --no-sync $ACE_ARGS > "$ACE_LOG" 2>&1 &
    ACE_PID=$!
    cd "$SCRIPT_DIR"

    echo -e "  PID: ${CYAN}$ACE_PID${NC}"
    echo -e "  Log: ${CYAN}$ACE_LOG${NC}"
    echo -e "  URL: ${YELLOW}http://${ACE_HOST}:${ACE_PORT}${NC}"
    echo

    # Wait for ACE-Step to be ready (health check)
    # XL models (9GB DiT + 8GB LM) take longer to load
    if [[ "$DIT_MODEL" == *"xl"* ]]; then
        MAX_WAIT=180  # 3 minutes for XL models
    else
        MAX_WAIT=120  # 2 minutes for standard models
    fi
    
    info "Waiting for ACE-Step API to be ready (up to ${MAX_WAIT}s)..."
    WAITED=0
    while [[ $WAITED -lt $MAX_WAIT ]]; do
        # Check if process is still alive
        if ! kill -0 "$ACE_PID" 2>/dev/null; then
            error "ACE-Step API process exited unexpectedly!"
            error "Check log: $ACE_LOG"
            error "Last 10 lines:"
            tail -10 "$ACE_LOG" 2>/dev/null || true
            exit 1
        fi

        if curl -sf "http://${ACE_HOST}:${ACE_PORT}/health" &>/dev/null; then
            success "ACE-Step API is ready! (${WAITED}s)"
            break
        fi

        sleep 2
        WAITED=$((WAITED + 2))

        # Progress indicator every 10 seconds
        if (( WAITED % 10 == 0 )); then
            info "Still waiting... (${WAITED}s / ${MAX_WAIT}s)"
        fi
    done

    if [[ $WAITED -ge $MAX_WAIT ]]; then
        warn "ACE-Step API didn't respond within ${MAX_WAIT}s."
        warn "It may still be loading models. Continuing startup..."
        warn "Check status: curl http://${ACE_HOST}:${ACE_PORT}/health"
    fi
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Start Express Server
# ═══════════════════════════════════════════════════════════════════════════════
if [[ "$START_SERVER" == true ]]; then
    echo -e "${BOLD}[2/3] Starting Express server...${NC}"

    cd "$UI_SERVER_DIR"

    SERVER_LOG="$SCRIPT_DIR/logs/express-server.log"

    # Ensure data and audio dirs exist
    mkdir -p "$UI_SERVER_DIR/public/audio"
    mkdir -p "$UI_SERVER_DIR/data"

    # Set env for Express
    export ACESTEP_API_URL="http://${ACE_HOST}:${ACE_PORT}"
    export PORT="$EXPRESS_PORT"
    export ACESTEP_PATH="$ACE_STEP_DIR"

    npx tsx src/index.ts > "$SERVER_LOG" 2>&1 &
    SERVER_PID=$!
    cd "$SCRIPT_DIR"

    echo -e "  PID: ${CYAN}$SERVER_PID${NC}"
    echo -e "  Log: ${CYAN}$SERVER_LOG${NC}"
    echo -e "  URL: ${YELLOW}http://localhost:${EXPRESS_PORT}${NC}"
    echo

    # Quick health check
    info "Waiting for Express server..."
    sleep 3
    if curl -sf "http://localhost:${EXPRESS_PORT}/health" &>/dev/null; then
        success "Express server is ready!"
    else
        warn "Express server may still be starting. Check: $SERVER_LOG"
    fi
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Start React Frontend (Vite dev server)
# ═══════════════════════════════════════════════════════════════════════════════
if [[ "$START_FRONTEND" == true ]]; then
    echo -e "${BOLD}[3/3] Starting React frontend...${NC}"

    cd "$UI_DIR"

    FRONTEND_LOG="$SCRIPT_DIR/logs/vite-frontend.log"

    npx vite --host 0.0.0.0 > "$FRONTEND_LOG" 2>&1 &
    FRONTEND_PID=$!
    cd "$SCRIPT_DIR"

    echo -e "  PID: ${CYAN}$FRONTEND_PID${NC}"
    echo -e "  Log: ${CYAN}$FRONTEND_LOG${NC}"
    echo -e "  URL: ${YELLOW}http://localhost:3000${NC}"
    echo
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Print summary and LAN addresses
# ═══════════════════════════════════════════════════════════════════════════════
echo
echo -e "${BOLD}${GREEN}╔══════════════════════════════════════════════════════╗${NC}"
echo -e "${BOLD}${GREEN}║            All Services Running! ✓                  ║${NC}"
echo -e "${BOLD}${GREEN}╚══════════════════════════════════════════════════════╝${NC}"
echo

echo -e "${BOLD}Services:${NC}"
[[ "$START_API" == true ]]      && echo -e "  ${CYAN}ACE-Step API:${NC}     http://${ACE_HOST}:${ACE_PORT}  (docs: http://${ACE_HOST}:${ACE_PORT}/docs)"
[[ "$START_SERVER" == true ]]   && echo -e "  ${CYAN}Express Server:${NC}   http://localhost:${EXPRESS_PORT}"
[[ "$START_FRONTEND" == true ]] && echo -e "  ${CYAN}React Frontend:${NC}   http://localhost:3000"
echo

# Show LAN addresses
LAN_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || echo "")

# Detect if running on a cloud VM and try to get external IP
EXTERNAL_IP=""
if [[ "$ACE_HOST" == "0.0.0.0" ]]; then
    # Try Google Cloud metadata
    if command -v curl &>/dev/null; then
        EXTERNAL_IP=$(curl -s -f -m 2 http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip -H "Metadata-Flavor: Google" 2>/dev/null || echo "")
    fi
    # Fallback to public IP via external service
    if [[ -z "$EXTERNAL_IP" ]]; then
        EXTERNAL_IP=$(curl -s -f -m 5 ifconfig.me 2>/dev/null || curl -s -f -m 5 ipinfo.io/ip 2>/dev/null || echo "")
    fi
fi

if [[ -n "$LAN_IP" ]]; then
    echo -e "${BOLD}LAN Access:${NC}"
    [[ "$START_API" == true ]]      && echo -e "  ACE-Step API:     ${YELLOW}http://${LAN_IP}:${ACE_PORT}${NC}"
    [[ "$START_SERVER" == true ]]   && echo -e "  Express Server:   ${YELLOW}http://${LAN_IP}:${EXPRESS_PORT}${NC}"
    [[ "$START_FRONTEND" == true ]] && echo -e "  React Frontend:   ${YELLOW}http://${LAN_IP}:3000${NC}"
    echo
fi

if [[ -n "$EXTERNAL_IP" ]]; then
    echo -e "${BOLD}${GREEN}External Access (Cloud VM):${NC}"
    [[ "$START_API" == true ]]      && echo -e "  ACE-Step API:     ${YELLOW}http://${EXTERNAL_IP}:${ACE_PORT}${NC}"
    [[ "$START_SERVER" == true ]]   && echo -e "  Express Server:   ${YELLOW}http://${EXTERNAL_IP}:${EXPRESS_PORT}${NC}"
    [[ "$START_FRONTEND" == true ]] && echo -e "  React Frontend:   ${YELLOW}http://${EXTERNAL_IP}:3000${NC}"
    echo
    echo -e "${YELLOW}Note: Make sure firewall rules allow inbound traffic on these ports${NC}"
    echo
fi

echo -e "${BOLD}Logs:${NC}"
echo -e "  ${CYAN}tail -f $SCRIPT_DIR/logs/acestep-api.log${NC}"
echo -e "  ${CYAN}tail -f $SCRIPT_DIR/logs/express-server.log${NC}"
[[ "$START_FRONTEND" == true ]] && echo -e "  ${CYAN}tail -f $SCRIPT_DIR/logs/vite-frontend.log${NC}"
echo

echo -e "${BOLD}Press ${RED}Ctrl+C${NC}${BOLD} to stop all services${NC}"
echo

# ═══════════════════════════════════════════════════════════════════════════════
# Wait for any child process to exit
# ═══════════════════════════════════════════════════════════════════════════════

# Monitor child processes — if any dies unexpectedly, notify the user
while true; do
    if [[ -n "$ACE_PID" ]] && ! kill -0 "$ACE_PID" 2>/dev/null; then
        echo
        warn "ACE-Step API process (PID $ACE_PID) exited!"
        warn "Check log: $SCRIPT_DIR/logs/acestep-api.log"
        warn "Restarting won't happen automatically."
        ACE_PID=""
    fi

    if [[ -n "$SERVER_PID" ]] && ! kill -0 "$SERVER_PID" 2>/dev/null; then
        echo
        warn "Express server (PID $SERVER_PID) exited!"
        warn "Check log: $SCRIPT_DIR/logs/express-server.log"
        SERVER_PID=""
    fi

    if [[ -n "$FRONTEND_PID" ]] && ! kill -0 "$FRONTEND_PID" 2>/dev/null; then
        echo
        warn "React frontend (PID $FRONTEND_PID) exited!"
        warn "Check log: $SCRIPT_DIR/logs/vite-frontend.log"
        FRONTEND_PID=""
    fi

    # If all processes are gone, exit
    if [[ -z "$ACE_PID" && -z "$SERVER_PID" && -z "$FRONTEND_PID" ]]; then
        echo -e "${YELLOW}All services have exited.${NC}"
        exit 0
    fi

    sleep 3
done
