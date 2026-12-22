<p align="center">
  <img src="assets/banner.svg" alt="pi-capsule: Your Pi setup, packed for every machine." width="100%">
</p>

# pi-capsule

<p align="center">
  <a href="https://capsule.lyngocvu.tech"><img src="https://img.shields.io/badge/website-capsule.lyngocvu.tech-059669.svg?style=flat" alt="Live Website"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue.svg" alt="License"></a>
</p>

A portable capsule for my [Pi Coding Agent](https://pi.dev) setup ([Live Console](https://capsule.lyngocvu.tech)). One script snapshots `~/.pi/agent` into this repo; one script unpacks it on a fresh machine. Secrets stay home.

- **Settings** — theme, default provider/model, thinking level, compaction overrides, package list.
- **Providers** — custom `models.json` providers, with literal API keys swapped for `$ENV_VAR` references.
- **Extensions & prompts** — Capsule supplies its own extensions and prompts. Pi Pulse supplies shared workflows, including `/btw`, `/skill:impeccable`, and `/skill:humanizer`. Keep the Pulse package in the restored settings. Do not install separate copies of these resources.
- **Subagents** — Capsule restores `npm:pi-subagents`. Use its built-in reviewer for independent review and managed worktrees when multiple authorized agents need to edit in parallel.
- **Compact checkpoints** — preserve the configured 30% handoff on supported models and save private Markdown checkpoints under `~/.pi/agent/compact-checkpoints/`. Compact appears in the Pulse session dock, with a footer fallback when that dock is unavailable. The extension leaves other reserve settings unchanged. Remove any separately installed copy of `compact-checkpoints.ts` before reloading Capsule.
- **Integrated pi-pulse extension suite** — automatically synced via `git:github.com/zhugez/pi-pulse`:
  - **Goal Planner (`/goal`)** — conversational goal planning with subtasks, persistent progress tracking, and independent verification auditor.
  - **Interactive Todo (`todo`, `/todos`)** — persistent task engine with state machine (`pending` → `in_progress` → `completed`), dependency blockers (`blockedBy`), active spinner form labels, and live visual task board.
  - **Advisor Oversight (`ask_advisor`)** — on-demand strategic guidance and review gates on a secondary model, with draft verification and follow-up chains.
  - **Model Pool (`codex-pool`)** — multi-account pooling with account labels, per-model rate limits and automatic failover.
  - **Fast Mode (`/fast`)** — bundled Fast processing toggle for OpenAI Responses models, including the local Xingchi API provider.
  - **Code Lens (`code_inspect`)** — syntax diagnostics, unread file edit guards, and instant symbol outlines.
  - **Code Mode (`code_exec`)** — in-sandbox async JavaScript orchestration to run file operations and commands without context bloat.
  - **Traceveil (`/traceveil`)** — on-demand local diagnostics. See [Traceveil setup and usage](#traceveil).
  - **Loop Guard** — automated detection that blocks repeating identical tool calls with actionable escalation reasons.
  - **CRAP & Mutation Gates (`/crap`, `/mutator`)** — Uncle Bob complexity metrics (CRAP <= 10) and mutation testing gates.
  - **Invar** — first-launch setup offers behavior capture and baseline review, then verifies commands after code changes. No `/invar setup` command is needed.
  - **Provider Bridges** — Antigravity (Google OAuth / Gemini / Claude), Gemini Web, and Claude Code CLI with local MCP bridging.
  - **ExoMind Second Brain** — persistent graph-based second brain with typed relations (`REL:CAUSED_BY`) and automated inbox capture.
  - **Ponytail Mode** — senior developer guidance enforcing YAGNI, standard library reuse, and minimal working diffs.
- **Companion CLIs** — `restore.sh` installs these tools on Unix/WSL if missing and restores available configs from `home/`:
  - [no-mistakes](https://github.com/kunchenguid/no-mistakes) — git push gate, plus a global `git gate` alias · `~/.no-mistakes/config.yaml`
  - [rtk](https://github.com/rtk-ai/rtk) — token-saving CLI proxy, hooked into Pi via `rtk init -g --agent pi` · `~/.config/rtk/*.toml`
  - [treehouse](https://github.com/kunchenguid/treehouse) — reusable worktree pool · `~/.config/treehouse/config.toml`
  - [gitleaks](https://github.com/gitleaks/gitleaks) — secret scanner CLI, integrated into global git pre-commit hook and Pi (`/gitleaks`) · `~/.config/git/hooks/pre-commit`
  - [agent-browser](https://github.com/vercel-labs/agent-browser) — fast browser automation CLI for AI agents (Rust CLI + Chrome CDP) · `~/.agent-browser/config.json`
  - [witr](https://github.com/pranshuparmar/witr) — traces processes and occupied ports. Pi Pulse provides `/skill:witr`; both restore scripts install the CLI if missing.
  - [Invar](https://github.com/zhugez/invar) — installed automatically during restore, `pi install`, and package updates on Linux/WSL x86_64. The installer is pinned by commit and SHA-256 and checks the release archive checksum.
  - [modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance) — modern web platform expertise, best practices & browser compatibility CLI · `npx modern-web-guidance` / `~/.agents/skills/modern-web-guidance`
  - [ExoMind](https://github.com/zhugez/ExoMind) — portable knowledge & memory runtime (`exom`)
  - [crapper](https://github.com/unclebob/crapper) + [mutator](https://github.com/unclebob/mutator) — ub-mode's CRAP and mutation gates, behind pi-pulse's `/crap` and `/mutator` · `~/.local/share/ub-tools/` (must stay siblings; wrappers in `~/.local/bin`)
- **Extension prefs** — `pi-fff.json`, `subscription-usage-prefs.json`, plus `AGENTS.md` / `SYSTEM.md` / `keybindings.json` when present.

## How it works

```text
~/.pi/agent ──export.sh──▶ agent/ ──git push──▶ GitHub
                                                  │
new machine ◀──restore.sh── agent/ ◀──git clone───┘
```

| Step | What happens |
| --- | --- |
| Local packages | `/home/dev/pi-pulse` becomes `git:github.com/zhugez/pi-pulse` (read from the repo's `origin`) |
| API keys | `"apiKey": "sk-…"` becomes `"apiKey": "$MACMINI_CODEX_API_KEY"`; existing `$VAR` / `!command` values are kept |
| Restore / Sync | config files are safely merged with atomic writes and timestamped backups (`*.bak-<timestamp>`); API keys and credentials are preserved |
| Companion CLIs (Unix/WSL) | installed only when not on `PATH`; add one by appending `<command> <install-url>` to the `TOOLS` list in `restore.sh` and its config path to `DOTFILES` in `export.sh`. CLIs without an install script (crapper, mutator) get their own block |
| First launch | Pi installs any missing `npm:` / `git:` packages from `settings.json` on startup |

## Update

If a machine was set up before `pi-capsule` became a Pi package, register it **once**:

```bash
pi install git:github.com/zhugez/pi-capsule
```

From then on, update Capsule extensions and prompts, Pulse skills and extensions, and merged config/models without overwriting local API keys or credentials with a single command:

```bash
pi update --extensions
```

`pi install` and `pi update --extensions` automatically run `node scripts/sync-config.mjs --models` via `postinstall` (and move any duplicate legacy extensions/prompts into `~/.pi/agent/migrated-<date>/`). Pi Pulse owns the shared skills directory. Pi resolves duplicate skill names through its resource loader.

Config sync preserves existing package filters, including skill exclusions from earlier installs. If a Pulse skill is missing, inspect its `skills` filters in your Pi settings. Remove only exclusions you no longer need.

Updates follow the package's installation ref. For default-branch installs, reviewed changes must reach `master` before `pi update --extensions` can distribute them.

Config sync also seeds 30% handoff defaults for these model references:

- `codex-pool/gpt-6.2-sol`: 735,000 reserved tokens for a 1,050,000-token window.
- `cliproxy/gemini-3.8-flash-high`: 700,000 reserved tokens for a 1,000,000-token window.
- `xingchiapi/gpt-6.1-sol`: 700,000 reserved tokens for a 1,000,000-token window.

Pi compacts when usage exceeds 30% of those windows. `claude-cli` models use the same handoff at the threshold you set in `compaction.modelOverrides`. A `claude-cli` model without its own override gets normal Pi compaction. After a successful automatic handoff, Capsule saves the checkpoint and waits for the run to settle. In interactive and RPC modes, it then creates a new session linked to the previous session. The new session receives the handoff summary and retained recent messages, then continues the task. Manual compaction saves a checkpoint without creating a session. An aborted run or a checkpoint save failure prevents the automatic session change.

Sync adds a default only when both the global reserve and that model's override are absent. Sync preserves other compaction settings, including disabled compaction. Reload or restart Pi after updating.

To preview or run config sync manually:

```bash
node scripts/sync-config.mjs --dry-run
node scripts/sync-config.mjs [--models] [--install-tools]
```

Restore and package `postinstall` ensure Invar is installed at `~/.local/bin/invar`. Existing executables are preserved. Manual config sync installs no tools unless you pass `--install-tools`; `--dry-run` never installs tools. Set `PI_INVAR_INSTALL=0` to skip installation. Native Windows and other unsupported platforms receive an informational message; use WSL x86_64 for the prebuilt Invar CLI.

When you next open a trusted project in Pi's interactive or RPC mode, Pulse offers Invar setup automatically. Review the selected commands before capture, then review and approve their captured behavior. Declining the offer or using `/invar off` prevents repeated prompts for that project. `/invar setup` remains available to enable it later. Set `PI_INVAR_AUTO_SETUP=0` to suppress startup offers globally. Capsule does not copy project registrations or startup choices between machines. Each machine requires its own baseline approval.

If ShotCraft is already installed, syncing a new pin does not update its checkout. After manual sync or a Capsule install or update that changes the pin, run this command before starting Pi:

```bash
pi update git:github.com/Vincentwei1021/video-shotcraft
```

### Traceveil

Pulse supplies the Traceveil command and shared skill. Update the packages, then reload Pi and try the synthetic demo:

```text
pi update --extensions
/reload
/traceveil demo
/traceveil
```

The last command analyzes only the current saved Pi session and selected branch. The command requires a saved branch and opens its report in a dialog. Reports stay out of model context and session history. Run the full CLI inspection command printed in that report for finding details. Findings are recorded patterns, and missing telemetry remains visible. Use `/traceveil doctor` to check CLI availability.

The optional installer runs during restore with `--install-tools` and package `postinstall` during installation and updates. Ordinary config sync, dry-run and delayed sync do not install it.

Automatic installation supports Linux/WSL x86_64 with glibc 2.34 or newer and defaults to `~/.local/bin/traceveil`. Other systems receive source-install guidance. The setup script verifies a commit-pinned installer SHA256 before execution. That installer verifies its pinned release archive. No session data is read during setup.

Existing regular executable files are preserved. Set `TRACEVEIL_BIN` to an existing absolute path to such a file to preserve a custom installation. Pulse can use a source-built CLI on other platforms through `TRACEVEIL_BIN`. Missing overrides and optional download failures produce a diagnostic without blocking config sync. Retry only Traceveil setup with `node scripts/install-traceveil.mjs`, or include it with `node scripts/sync-config.mjs --install-tools`. Set `PI_TRACEVEIL_INSTALL=0` to skip it.

### Edit workflow

1. Edit inside `~/.pi/agent/git/github.com/zhugez/pi-capsule` (or your local clone).
2. Commit and push changes to GitHub.
3. Always commit before running `pi update --extensions`, because Pi may reset and clean the clone during package reconciliation.

## Optional Scientific Engineering Mode

Use upstream AAE for measured optimization and experiments with isolated Git worktrees, fixed evaluators, paired benchmarks, budgets and recovery. The mode defaults off and leaves existing model, Advisor and goal settings intact.

See the [installation and operating guide](docs/scientific-engineering.md), [ecosystem audit](docs/scientific-engineering-audit.md), and [runnable example](examples/scientific-engineering/README.md). Install the pinned upstream resources with `node scripts/scientific-engineering.mjs install-upstream`, then enable `/scientific on` and invoke `/skill:scientific-engineering`.

## Backup

```bash
./scripts/export.sh
git add -A && git commit -m "sync pi config" && git push
```

## Restore

```bash
git clone https://github.com/zhugez/pi-capsule && cd pi-capsule
./scripts/restore.sh                 # prints every env var it needs
export MACMINI_CODEX_API_KEY=...
export PATH="$HOME/.local/bin:$PATH"
pi
```

Then sign in to OAuth providers, and run `git gate` inside each repo you want gated:

```text
/login antigravity
/antigravity.accounts
/antigravity.refresh
/usage refresh antigravity
```

After upgrading a Google subscription, select that account with
`/antigravity.accounts switch <email>`; switching automatically refreshes its available
models. Use `/antigravity.refresh` to retry a failed refresh, and
`/usage refresh antigravity` to refresh quota and plan labels. pi-pulse reads each account's paid tier (including
Google AI Ultra) from the API; it does not assume every linked account is Pro.
Model catalogs and account credentials remain local and are not included in the capsule.

```bash
cd my-repo && git gate   # no-mistakes init + plain `git push` now goes through the gate
```

Bypass the gate for one push with `git push origin <branch>`.

Requires `bash`, `jq`, `git` and `curl`. Set `PI_AGENT_DIR` to target a directory other than `~/.pi/agent`.

## Windows (PowerShell)

Same flow, native scripts — no bash/jq needed (requires Git for Windows; Node.js LTS for `pi` / `agent-browser`):

```powershell
git clone https://github.com/zhugez/pi-capsule; cd pi-capsule
powershell -ExecutionPolicy Bypass -File .\scripts\restore.ps1   # installs CLIs to ~\.local\bin, prints env vars
[Environment]::SetEnvironmentVariable('MACMINI_CODEX_API_KEY', '...', 'User')
# open a new terminal, then: pi
```

Backup from a Windows machine: `powershell -ExecutionPolicy Bypass -File .\scripts\export.ps1`.
Shared skills are linked with junctions (no admin rights needed).

## Security and privacy

These files are **never** exported:

- `auth.json` — provider OAuth/API credentials
- `antigravity-accounts.json` — linked Google accounts and refresh tokens
- `sessions/`, `run-history.jsonl`, caches, installed packages

`export.sh` rewrites literal keys, but review `git diff` before pushing: `settings.json` and `models.json` still reveal hostnames and model IDs.

## Credits

Banner layout follows [pi-pulse](https://github.com/zhugez/pi-pulse). Illustration generated with Gemini via [`pi-antigravity`](https://github.com/Rahularya01/pi-antigravity).

## License

GPL-3.0 (SPDX: `GPL-3.0-only`). See [`LICENSE`](LICENSE).
