#!/bin/bash
set -e

# YouTube Automations CLI wrapper
# This script bootstraps the TypeScript CLI, handling bun installation and dependencies

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUN_INSTALL_URL="https://bun.sh/install"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log_info() {
    echo -e "${GREEN}[info]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[warn]${NC} $1"
}

log_error() {
    echo -e "${RED}[error]${NC} $1"
}

check_bun() {
    command -v bun &> /dev/null
}

install_bun() {
    log_info "Installing bun..."
    curl -fsSL "$BUN_INSTALL_URL" | bash

    # Source bun in current shell
    export BUN_INSTALL="$HOME/.bun"
    export PATH="$BUN_INSTALL/bin:$PATH"

    if check_bun; then
        log_info "bun installed successfully: $(bun --version)"
    else
        log_error "Failed to install bun. Please install manually: https://bun.sh"
        exit 1
    fi
}

check_dependencies() {
    [[ -d "$SCRIPT_DIR/node_modules" ]]
}

install_dependencies() {
    log_info "Installing npm dependencies..."
    cd "$SCRIPT_DIR"
    bun install
    log_info "Dependencies installed"
}

check_playwright() {
    # Check if chromium is installed for playwright
    local playwright_cache="$HOME/.cache/ms-playwright"
    [[ -d "$playwright_cache" ]] && [[ -n "$(ls -A "$playwright_cache" 2>/dev/null)" ]]
}

install_playwright() {
    log_info "Installing Playwright browser (chromium)..."
    cd "$SCRIPT_DIR"
    bunx playwright install chromium
    log_info "Playwright browser installed"
}

do_install() {
    log_info "Starting youtube-automations installation..."
    echo

    # Step 1: Check/install bun
    if check_bun; then
        log_info "bun is already installed: $(bun --version)"
    else
        log_warn "bun is not installed"
        install_bun
    fi
    echo

    # Step 2: Install npm dependencies
    if check_dependencies; then
        log_info "npm dependencies already installed"
    else
        install_dependencies
    fi
    echo

    # Step 3: Install Playwright browser
    if check_playwright; then
        log_info "Playwright browser already installed"
    else
        install_playwright
    fi
    echo

    log_info "Installation complete!"
    echo
    echo "Next steps:"
    echo "  1. Add this script to your PATH, for example:"
    echo "     ln -sf \"$SCRIPT_DIR/youtube.sh\" ~/.local/bin/youtube"
    echo
    echo "  2. Log in to YouTube:"
    echo "     youtube login"
    echo
    echo "  3. Use the CLI:"
    echo "     youtube wl clear -t 80 --dry-run"
    echo "     youtube wl prune -k 10 --dry-run"
}

print_help() {
    cat <<EOF
Usage: youtube <command> [options]

Commands:
  login              Authenticate with YouTube
  wl                 Watch Later management commands
  --install          Install dependencies (bun, npm packages, playwright)
  --help, -h         Show this help message

Watch Later subcommands:
  wl clear -t <N>    Remove videos with N%+ watched
  wl prune -k <N>    Keep only the first N videos

Options:
  --dry-run          Preview changes without applying them

Examples:
  youtube --install              Install all dependencies
  youtube login                  Log in to YouTube
  youtube wl clear -t 80         Remove videos 80%+ watched
  youtube wl prune -k 10         Keep first 10 videos
  youtube wl clear -t 50 --dry-run   Preview what would be removed
EOF
}

ensure_ready() {
    if ! check_bun; then
        log_error "bun is not installed. Run 'youtube --install' first."
        exit 1
    fi

    if ! check_dependencies; then
        log_error "Dependencies not installed. Run 'youtube --install' first."
        exit 1
    fi
}

main() {
    case "${1:-}" in
        --install)
            do_install
            ;;
        --help|-h|"")
            print_help
            ;;
        *)
            ensure_ready
            exec bun run "$SCRIPT_DIR/src/cli.ts" "$@"
            ;;
    esac
}

main "$@"
