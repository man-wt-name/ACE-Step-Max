#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# ACE-Step-Max — Install Script (Linux)
#
# Installs all dependencies for:
#   1. ACE-Step-1.5  (Python backend — DiT model, Gradio UI, REST API)
#   2. ace-step-ui   (Node.js Express server + React frontend)
#
# Usage:
#   chmod +x install.sh && ./install.sh
#
# Architecture after install:
#   [React :3000] → [Express :3001] → [ACE-Step API :8001]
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
header()  { echo -e "\n${BOLD}${CYAN}━━━ $* ━━━${NC}\n"; }

# ─── Check OS ─────────────────────────────────────────────────────────────────
if [[ "$(uname)" != "Linux" ]]; then
    error "This script is designed for Linux."
    error "Detected: $(uname)"
    exit 1
fi

echo
echo -e "${BOLD}${CYAN}╔══════════════════════════════════════════════════════╗${NC}"
echo -e "${BOLD}${CYAN}║     ACE-Step-Max — Full Installation (Linux)        ║${NC}"
echo -e "${BOLD}${CYAN}║                                                      ║${NC}"
echo -e "${BOLD}${CYAN}║  ACE-Step-1.5  →  Python backend (port 8001)        ║${NC}"
echo -e "${BOLD}${CYAN}║  ace-step-ui   →  Express server (port 3001)        ║${NC}"
echo -e "${BOLD}${CYAN}║                 →  React frontend (port 3000)        ║${NC}"
echo -e "${BOLD}${CYAN}╚══════════════════════════════════════════════════════╝${NC}"
echo

# ═══════════════════════════════════════════════════════════════════════════════
# Step 1: System dependencies + NVIDIA GPU check
# ═══════════════════════════════════════════════════════════════════════════════
header "Step 1/6: Checking system dependencies and GPU"

MISSING_PACKAGES=()

check_cmd() {
    if ! command -v "$1" &>/dev/null; then
        MISSING_PACKAGES+=("$2")
    fi
}

check_cmd curl curl
check_cmd git git
check_cmd python3 python3
check_cmd ffmpeg ffmpeg
check_cmd ffprobe ffmpeg
check_cmd nvidia-smi nvidia-driver-535

if [[ ${#MISSING_PACKAGES[@]} -gt 0 ]]; then
    warn "Missing packages: ${MISSING_PACKAGES[*]}"
    info "Installing via apt (Debian/Ubuntu)..."

    if command -v apt-get &>/dev/null; then
        sudo apt-get update -qq
        sudo apt-get install -y -qq "${MISSING_PACKAGES[@]}"
        success "System packages installed"
    elif command -v pacman &>/dev/null; then
        sudo pacman -Sy --noconfirm "${MISSING_PACKAGES[@]}"
        success "System packages installed (pacman)"
    elif command -v dnf &>/dev/null; then
        sudo dnf install -y "${MISSING_PACKAGES[@]}"
        success "System packages installed (dnf)"
    else
        error "Cannot auto-install packages. Please install manually:"
        error "  ${MISSING_PACKAGES[*]}"
        exit 1
    fi
else
    success "All system dependencies present"
fi

# Check NVIDIA GPU
if command -v nvidia-smi &>/dev/null; then
    GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader,nounits 2>/dev/null || echo "Unknown")
    GPU_VRAM_MB=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null || echo "0")
    GPU_VRAM_GB=$((GPU_VRAM_MB / 1024))
    
    if [[ "$GPU_VRAM_GB" -gt 0 ]]; then
        success "NVIDIA GPU detected: $GPU_NAME (${GPU_VRAM_GB}GB VRAM)"
        
        # Check CUDA version
        CUDA_VERSION=$(nvidia-smi | grep "CUDA Version" | awk '{print $9}' || echo "unknown")
        success "CUDA driver version: $CUDA_VERSION"
    else
        warn "nvidia-smi found but could not detect GPU VRAM"
    fi
else
    error "nvidia-smi not found. NVIDIA GPU driver is required."
    error "Install with: sudo apt install nvidia-driver-535"
    exit 1
fi

# Verify Python version (>= 3.11, < 3.13)
PYTHON_VERSION=$(python3 -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')")
PYTHON_MAJOR=$(echo "$PYTHON_VERSION" | cut -d. -f1)
PYTHON_MINOR=$(echo "$PYTHON_VERSION" | cut -d. -f2)

if [[ "$PYTHON_MAJOR" -lt 3 ]] || { [[ "$PYTHON_MAJOR" -eq 3 ]] && [[ "$PYTHON_MINOR" -lt 11 ]]; } || { [[ "$PYTHON_MAJOR" -eq 3 ]] && [[ "$PYTHON_MINOR" -ge 13 ]]; }; then
    error "Python $PYTHON_VERSION found, but ACE-Step requires Python >= 3.11 and < 3.13"
    error "Please install Python 3.11 or 3.12:"
    error "  sudo apt install python3.11 python3.11-venv"
    exit 1
fi
success "Python $PYTHON_VERSION — OK"

# ═══════════════════════════════════════════════════════════════════════════════
# Step 2: Install uv (Python package manager)
# ═══════════════════════════════════════════════════════════════════════════════
header "Step 2/5: Installing uv package manager"

# Add common uv paths
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

if command -v uv &>/dev/null; then
    success "uv already installed: $(uv --version)"
else
    info "Installing uv..."
    curl -LsSf https://astral.sh/uv/install.sh | sh
    export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

    if command -v uv &>/dev/null; then
        success "uv installed: $(uv --version)"
    else
        error "uv installation failed. Install manually:"
        error "  curl -LsSf https://astral.sh/uv/install.sh | sh"
        exit 1
    fi
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Step 3: Setup ACE-Step-1.5 (Python)
# ═══════════════════════════════════════════════════════════════════════════════
header "Step 3/5: Setting up ACE-Step-1.5 (Python backend)"

if [[ ! -d "$ACE_STEP_DIR" ]]; then
    error "ACE-Step-1.5 directory not found at: $ACE_STEP_DIR"
    error "Make sure you cloned ACE-Step into ACE-Step-Max/ACE-Step-1.5/"
    exit 1
fi

cd "$ACE_STEP_DIR"

if [[ ! -d ".venv" ]]; then
    info "Creating Python virtual environment and installing dependencies..."
    info "Running: uv sync (this may take 5-10 minutes on first run)"
    echo

    if ! uv sync; then
        warn "Online sync failed, trying offline mode..."
        if ! uv sync --offline; then
            error "Failed to setup ACE-Step Python environment"
            error "Check your internet connection and try: cd ACE-Step-1.5 && uv sync"
            exit 1
        fi
    fi

    success "ACE-Step Python environment ready"
else
    success "ACE-Step .venv already exists, skipping sync"
    info "To force re-sync: rm -rf .venv && uv sync"
fi

# Legacy NVIDIA GPU compatibility check
if [[ -x ".venv/bin/python" ]] && [[ "${ACESTEP_SKIP_LEGACY_TORCH_FIX:-}" != "true" ]]; then
    info "Checking NVIDIA GPU compatibility..."
    compat_status=0
    .venv/bin/python -c \
        "import os, sys; sys.path.insert(0, os.getcwd()); from acestep.launcher_compat import legacy_torch_fix_probe_exit_code; raise SystemExit(legacy_torch_fix_probe_exit_code())" \
        || compat_status=$?

    if [[ "$compat_status" -eq 42 ]]; then
        warn "Legacy NVIDIA GPU detected (Pascal/older). Installing compatible PyTorch..."
        uv pip install --python .venv/bin/python --force-reinstall \
            --index-url https://download.pytorch.org/whl/cu121 \
            torch==2.5.1+cu121 torchvision==0.20.1+cu121 torchaudio==2.5.1+cu121
        uv pip install --python .venv/bin/python --force-reinstall torchao==0.11.0 2>/dev/null || true
        success "Legacy PyTorch installed"
    elif [[ "$compat_status" -eq 0 ]]; then
        success "PyTorch CUDA compatibility — OK"
    fi
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Step 4: Install Node.js dependencies
# ═══════════════════════════════════════════════════════════════════════════════
header "Step 4/5: Installing Node.js dependencies (ace-step-ui)"

# Check Node.js
if ! command -v node &>/dev/null; then
    warn "Node.js not found. Installing via nvm..."

    if [[ ! -d "$HOME/.nvm" ]]; then
        curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
    fi

    # Load nvm
    export NVM_DIR="$HOME/.nvm"
    [[ -s "$NVM_DIR/nvm.sh" ]] && . "$NVM_DIR/nvm.sh"

    nvm install 20
    nvm use 20
    success "Node.js $(node --version) installed via nvm"
else
    NODE_VERSION=$(node --version)
    success "Node.js $NODE_VERSION found"
fi

# Load nvm if available (for users who already have it)
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
[[ -s "$NVM_DIR/nvm.sh" ]] && . "$NVM_DIR/nvm.sh" 2>/dev/null || true

if ! command -v node &>/dev/null; then
    error "Node.js still not available after install attempt."
    error "Please install Node.js 18+ manually: https://nodejs.org"
    exit 1
fi

# Frontend dependencies
if [[ -d "$UI_DIR" ]]; then
    cd "$UI_DIR"

    if [[ ! -d "node_modules" ]]; then
        info "Installing frontend dependencies..."
        npm install --prefer-offline 2>/dev/null || npm install
        success "Frontend dependencies installed"
    else
        success "Frontend node_modules already exists"
    fi

    # Server dependencies
    if [[ -d "$UI_SERVER_DIR" ]]; then
        cd "$UI_SERVER_DIR"

        if [[ ! -d "node_modules" ]]; then
            info "Installing server dependencies..."
            npm install --prefer-offline 2>/dev/null || npm install
            success "Server dependencies installed"
        else
            success "Server node_modules already exists"
        fi
    else
        warn "Server directory not found: $UI_SERVER_DIR"
    fi
else
    error "ace-step-ui directory not found at: $UI_DIR"
    exit 1
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Step 5: Download AI models
# ═══════════════════════════════════════════════════════════════════════════════
header "Step 5/6: Downloading AI models"

cd "$ACE_STEP_DIR"

# Determine optimal models based on detected VRAM
DIT_MODEL="acestep-v15-turbo"  # Default for most GPUs
LM_MODEL="acestep-5Hz-lm-1.7B"

if [[ "${GPU_VRAM_GB:-0}" -ge 24 ]]; then
    # NVIDIA L4 / RTX 3090 / RTX 4090 / A10G (24GB+) — use XL models
    DIT_MODEL="acestep-v15-xl-sft"
    LM_MODEL="acestep-5Hz-lm-4B"
    info "24GB+ VRAM detected — selecting XL-SFT + LM-4B models"
elif [[ "${GPU_VRAM_GB:-0}" -ge 16 ]]; then
    # 16-23GB — use standard turbo + LM-1.7B
    info "16-23GB VRAM detected — selecting turbo + LM-1.7B models"
elif [[ "${GPU_VRAM_GB:-0}" -ge 8 ]]; then
    # 8-15GB — use turbo + smallest LM
    LM_MODEL="acestep-5Hz-lm-0.6B"
    info "8-15GB VRAM detected — selecting turbo + LM-0.6B models"
else
    warn "Low VRAM detected (${GPU_VRAM_GB:-0}GB). Using turbo with minimal LM."
    LM_MODEL="acestep-5Hz-lm-0.6B"
fi

success "Selected models:"
echo -e "  DiT: ${CYAN}$DIT_MODEL${NC}"
echo -e "  LM:  ${CYAN}$LM_MODEL${NC}"
echo

# Check if models are already downloaded
CHECKPOINTS_DIR="$ACE_STEP_DIR/checkpoints"
DIT_MODEL_DIR="$CHECKPOINTS_DIR/$DIT_MODEL"
LM_MODEL_DIR="$CHECKPOINTS_DIR/$LM_MODEL"

if [[ ! -d "$DIT_MODEL_DIR" ]] || [[ ! -d "$LM_MODEL_DIR" ]]; then
    info "Downloading models (this may take 10-30 minutes)..."
    info "DiT model: $DIT_MODEL"
    info "LM model: $LM_MODEL"
    echo

    # Use the model downloader
    if uv run --no-sync acestep-download --models "$DIT_MODEL" "$LM_MODEL"; then
        success "Models downloaded successfully"
    else
        warn "Model download failed or was interrupted."
        warn "You can retry later with: cd ACE-Step-1.5 && uv run acestep-download"
        warn "Continuing installation..."
    fi
else
    success "Models already downloaded"
fi

# ═══════════════════════════════════════════════════════════════════════════════
# Step 6: Create .env files (optimized for detected hardware)
# ═══════════════════════════════════════════════════════════════════════════════
header "Step 6/6: Creating configuration files"

cd "$UI_DIR"

# Detect if running on a VM (cloud instance) — bind to 0.0.0.0 for external access
IS_VM=false
if [[ -f "/sys/class/dmi/id/product_name" ]]; then
    PRODUCT=$(cat /sys/class/dmi/id/product_name 2>/dev/null || echo "")
    if [[ "$PRODUCT" == *"Google"* ]] || [[ "$PRODUCT" == *"Virtual"* ]] || [[ "$PRODUCT" == *"KVM"* ]]; then
        IS_VM=true
    fi
elif [[ -n "${GOOGLE_CLOUD_PROJECT:-}" ]] || [[ -n "${AWS_REGION:-}" ]] || [[ -n "${AZURE_REGION:-}" ]]; then
    IS_VM=true
fi

# Determine host binding
if [[ "$IS_VM" == true ]]; then
    ACE_HOST="0.0.0.0"
    EXPRESS_HOST="0.0.0.0"
    info "VM detected — binding to 0.0.0.0 for external access"
else
    ACE_HOST="127.0.0.1"
    EXPRESS_HOST="127.0.0.1"
    info "Local machine — binding to 127.0.0.1"
fi

# Calculate safe batch size based on VRAM and model
BATCH_SIZE=1
if [[ "$DIT_MODEL" == *"xl"* ]] && [[ "${GPU_VRAM_GB:-0}" -ge 24 ]]; then
    # XL model on 24GB: batch=1 is safe, batch=2 possible but tight
    BATCH_SIZE=1
    info "XL model + 24GB VRAM → batch_size=1 (safe for single generation)"
elif [[ "$DIT_MODEL" == *"turbo"* ]] && [[ "${GPU_VRAM_GB:-0}" -ge 16 ]]; then
    # Turbo on 16GB+: batch=2 is safe
    BATCH_SIZE=2
    info "Turbo model + 16GB+ VRAM → batch_size=2"
elif [[ "${GPU_VRAM_GB:-0}" -ge 12 ]]; then
    BATCH_SIZE=2
else
    BATCH_SIZE=1
fi

if [[ ! -f ".env" ]]; then
    info "Creating .env optimized for $GPU_NAME (${GPU_VRAM_GB}GB)..."
    
    cat > .env <<ENVEOF
# ACE-Step-Max Configuration
# Auto-generated for: ${GPU_NAME:-Unknown GPU} (${GPU_VRAM_GB:-?}GB VRAM)

# === Server ===
PORT=3001
NODE_ENV=development

# === Database (SQLite, auto-created) ===
DATABASE_PATH=./data/acestep.db

# === ACE-Step Backend ===
ACESTEP_API_URL=http://localhost:8001
ACESTEP_API_HOST=$ACE_HOST
ACESTEP_API_PORT=8001

# === AI Models (selected for your GPU) ===
ACESTEP_CONFIG_PATH=$DIT_MODEL
ACESTEP_LM_MODEL_PATH=$LM_MODEL
ACESTEP_INIT_LLM=true

# === Performance (optimized for VRAM) ===
ACESTEP_BATCH_SIZE=$BATCH_SIZE

# === Storage ===
AUDIO_DIR=./public/audio

# === Frontend ===
FRONTEND_URL=http://localhost:3000
VITE_API_URL=http://localhost:3001

# === Optional: Pexels API Key (for video backgrounds) ===
# Get a free API key at https://www.pexels.com/api/
# PEXELS_API_KEY=
ENVEOF
    
    success "Created .env with optimized settings"
else
    warn ".env already exists. Checking if models need updating..."
    
    # Check if .env has the right models
    CURRENT_DIT=$(grep "^ACESTEP_CONFIG_PATH=" .env | cut -d= -f2 || echo "")
    CURRENT_LM=$(grep "^ACESTEP_LM_MODEL_PATH=" .env | cut -d= -f2 || echo "")
    
    if [[ "$CURRENT_DIT" != "$DIT_MODEL" ]] || [[ "$CURRENT_LM" != "$LM_MODEL" ]]; then
        warn "Current .env models differ from optimal:"
        echo -e "  Current:  DIT=$CURRENT_DIT, LM=$CURRENT_LM"
        echo -e "  Optimal:  DIT=$DIT_MODEL, LM=$LM_MODEL"
        echo
        read -p "Update .env to use optimal models? (Y/N): " UPDATE_ENV
        if [[ "${UPDATE_ENV^^}" == "Y" ]]; then
            # Update specific lines
            sed -i "s/^ACESTEP_CONFIG_PATH=.*/ACESTEP_CONFIG_PATH=$DIT_MODEL/" .env
            sed -i "s/^ACESTEP_LM_MODEL_PATH=.*/ACESTEP_LM_MODEL_PATH=$LM_MODEL/" .env
            sed -i "s/^ACESTEP_BATCH_SIZE=.*/ACESTEP_BATCH_SIZE=$BATCH_SIZE/" .env
            success ".env updated"
        else
            info "Keeping existing .env settings"
        fi
    else
        success ".env already has correct models"
    fi
fi

# Ensure audio and data directories exist
mkdir -p "$UI_DIR/server/public/audio"
mkdir -p "$UI_DIR/server/data"

# ═══════════════════════════════════════════════════════════════════════════════
# Done!
# ═══════════════════════════════════════════════════════════════════════════════
echo
echo -e "${BOLD}${GREEN}╔══════════════════════════════════════════════════════╗${NC}"
echo -e "${BOLD}${GREEN}║           Installation Complete! ✓                  ║${NC}"
echo -e "${BOLD}${GREEN}╚══════════════════════════════════════════════════════╝${NC}"
echo
echo -e "${BOLD}What was installed:${NC}"
echo -e "  ${CYAN}ACE-Step-1.5${NC}  Python venv at  $ACE_STEP_DIR/.venv"
echo -e "  ${CYAN}ace-step-ui${NC}   node_modules at  $UI_DIR/node_modules"
echo -e "  ${CYAN}ace-step-ui${NC}   server deps at   $UI_SERVER_DIR/node_modules"
echo
echo -e "${BOLD}To start everything:${NC}"
echo -e "  ${GREEN}./start.sh${NC}"
echo
echo -e "${BOLD}To start components individually:${NC}"
echo -e "  ${CYAN}ACE-Step API:${NC}    cd ACE-Step-1.5 && ./start_api_server.sh"
echo -e "  ${CYAN}Express server:${NC}  cd ace-step-ui/server && npm run dev"
echo -e "  ${CYAN}React frontend:${NC}  cd ace-step-ui && npm run dev"
echo
echo -e "${BOLD}Ports:${NC}"
echo -e "  Frontend:   ${YELLOW}http://localhost:3000${NC}"
echo -e "  API:        ${YELLOW}http://localhost:3001${NC}"
echo -e "  ACE-Step:   ${YELLOW}http://localhost:8001${NC}  (API docs: /docs)"
echo
echo -e "${BOLD}Configuration:${NC}"
echo -e "  Edit ${CYAN}$UI_DIR/.env${NC} to change ports, API keys, etc."
echo
