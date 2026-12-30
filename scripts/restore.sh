#!/usr/bin/env bash
# Setup a fresh machine: sync config, install companion CLIs and home dotfiles.
# Existing files are backed up to <file>.bak first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/agent"
DST="${PI_AGENT_DIR:-$HOME/.pi/agent}"
mkdir -p "$DST"

# Safe config sync and package setup
node "$ROOT/scripts/sync-config.mjs" --models --install-tools
if command -v pi >/dev/null; then
  pi update --extensions
fi

# Dotfiles of companion tools, mirrored from ~ (see DOTFILES/DOTDIRS in export.sh).
if [ -d "$ROOT/home" ]; then
  (cd "$ROOT/home" && find . -type f) | while read -r rel; do
    mkdir -p "$(dirname "$HOME/$rel")"
    [ -e "$HOME/$rel" ] && cp "$HOME/$rel" "$HOME/$rel.bak"
    cp -p "$ROOT/home/$rel" "$HOME/$rel"
  done
fi

# Companion CLIs: <command> <official install script>. Skipped when already on PATH.
while read -r cmd url; do
  command -v "$cmd" >/dev/null || curl -fsSL "$url" | sh
done <<'TOOLS'
no-mistakes https://raw.githubusercontent.com/kunchenguid/no-mistakes/main/docs/install.sh
rtk https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh
treehouse https://kunchenguid.github.io/treehouse/install.sh
TOOLS

# Gitleaks: secret scanner CLI (installed to ~/.local/bin if missing)
if ! command -v gitleaks >/dev/null; then
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m)"
  [ "$arch" = "x86_64" ] && arch="x64"
  [ "$arch" = "aarch64" ] && arch="arm64"
  mkdir -p "$HOME/.local/bin"
  tag="$(curl -fsSL https://api.github.com/repos/gitleaks/gitleaks/releases/latest 2>/dev/null | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/' || true)"
  ver="${tag#v}"
  if [ -n "$ver" ]; then
    curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/${tag}/gitleaks_${ver}_${os}_${arch}.tar.gz" 2>/dev/null | tar -xz -C "$HOME/.local/bin" gitleaks 2>/dev/null || true
  fi
  chmod +x "$HOME/.local/bin/gitleaks" 2>/dev/null || true
fi
export PATH="$HOME/.local/bin:$PATH"

# witr: local process and port diagnostics for the Pi Pulse skill.
if ! command -v witr >/dev/null; then
  if ! curl -fsSL https://raw.githubusercontent.com/pranshuparmar/witr/v0.3.4/install.sh | INSTALL_PREFIX="$HOME/.local" bash; then
    printf '%s\n' 'witr: install failed; see https://github.com/pranshuparmar/witr#2-installation' >&2
  fi
fi

# Global git hooks: enable pre-commit secret leak guardrail via gitleaks
if [ -f "$HOME/.config/git/hooks/pre-commit" ]; then
  chmod +x "$HOME/.config/git/hooks/pre-commit"
  git config --global core.hooksPath "$HOME/.config/git/hooks"
fi

# Bun: package manager for Pi packages (settings npmCommand) and the global CLIs below.
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"
if ! command -v bun >/dev/null; then
  curl -fsSL https://bun.sh/install | bash || printf '%s\n' 'bun: install failed; see https://bun.sh' >&2
fi

# agent-browser: browser automation CLI. Default engine is Obscura (headless Rust
# engine) via ~/.agent-browser/config.json; install its binary instead of Chrome.
if ! command -v agent-browser >/dev/null && command -v bun >/dev/null; then
  bun add -g agent-browser 2>/dev/null || true
fi
# Obscura engine binary (h4ckf0r0day/obscura). Linux/macOS only; no Windows build.
if ! command -v obscura >/dev/null; then
  case "$(uname -m)" in x86_64|amd64) oarch=x86_64 ;; aarch64|arm64) oarch=aarch64 ;; *) oarch= ;; esac
  case "$(uname -s)" in Linux) oos=linux ;; Darwin) oos=macos ;; *) oos= ;; esac
  if [ -n "$oarch" ] && [ -n "$oos" ]; then
    mkdir -p "$HOME/.local/bin"; otmp="$(mktemp -d)"
    ourl="https://github.com/h4ckf0r0day/obscura/releases/latest/download/obscura-$oarch-$oos.tar.gz"
    if curl -fsSL "$ourl" -o "$otmp/o.tgz" 2>/dev/null && tar xzf "$otmp/o.tgz" -C "$otmp" 2>/dev/null; then
      ob="$(find "$otmp" -type f -name obscura | head -1)"
      [ -n "$ob" ] && install -m755 "$ob" "$HOME/.local/bin/obscura" && echo "installed obscura ($oos/$oarch)"
    else
      echo "warn: obscura download failed ($ourl). Run 'agent-browser install' for Chrome, or set engine in ~/.agent-browser/config.json" >&2
    fi
    rm -rf "$otmp"
  fi
fi

# modern-web-guidance: modern web best practices and browser compatibility CLI
if ! command -v modern-web-guidance >/dev/null && command -v bun >/dev/null; then
  bun add -g modern-web-guidance 2>/dev/null || true
fi

# exom: ExoMind knowledge & memory runtime
if ! command -v exom >/dev/null; then
  cargo install --git https://github.com/zhugez/ExoMind 2>/dev/null || true
fi

# agy: official Antigravity CLI (pi-pulse Antigravity Pool provider). Large one-time
# download to ~/.local/bin/agy. Sign in afterwards with:  agy login
if ! command -v agy >/dev/null; then
  curl -fsSL https://antigravity.google/cli/install.sh | bash || echo "warn: agy install failed; see https://antigravity.google/cli" >&2
fi

# crapper + mutator: ub-mode's CRAP and mutation gates, behind pi-pulse's /crap and /mutator.
# mutator reads function namespaces from ../crapper, so they must stay siblings, and both
# launchers resolve their own directory (a symlink would break them), hence the wrappers.
UB_TOOLS="$HOME/.local/share/ub-tools"
if ! command -v crapper >/dev/null || ! command -v mutator >/dev/null; then
  mkdir -p "$UB_TOOLS" "$HOME/.local/bin"
  for repo in crapper mutator; do
    [ -d "$UB_TOOLS/$repo/.git" ] || git clone --depth 1 -q "https://github.com/unclebob/$repo" "$UB_TOOLS/$repo" 2>/dev/null || true
    printf '#!/bin/sh\nexec "%s/%s/%s" "$@"\n' "$UB_TOOLS" "$repo" "$repo" >"$HOME/.local/bin/$repo" 2>/dev/null || true
    chmod +x "$HOME/.local/bin/$repo" 2>/dev/null || true
  done
fi

# `git gate`: enable the no-mistakes gate in a repo and route plain `git push` through it.
git config --global alias.gate '!no-mistakes init && git config remote.pushDefault no-mistakes'

echo "restored to $DST"
jq -r '.. | .apiKey? | select(type=="string" and startswith("$")) | "set env var: " + gsub("[${}]"; "")' "$SRC/models.json" 2>/dev/null
echo 'then run: export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"'
echo "          pi   (missing npm:/git: packages install on first startup), then /login for OAuth providers"
echo "Antigravity Pool: run  agy login   to sign in (agy was installed above)."
echo "per repo: git gate   (no-mistakes init + plain git push goes through the gate)"
