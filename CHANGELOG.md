# Changelog

## Unreleased

## [2.2.0] - 2026-12-31

- Fresh installs compact 1M-window models at 400,000 tokens. This covers the `claude-cli`, `anthropic` and `antigravity-pool` models in the default settings, `codex-pool/gpt-6.2-sol` and `xingchiapi/gpt-6.1-sol`. Before, the threshold ranged from 300,000 tokens to almost the full window. Sync keeps the thresholds already in your settings.
- Automatic handoff for `codex-pool/gpt-6.2-sol` and `xingchiapi/gpt-6.1-sol` now follows the `reserveTokens` override you set for the model. Before, it worked only at exactly 30% of the window. An existing 30% override still works. Without an override, or with one equal to your global `reserveTokens`, these models get normal Pi compaction.
- Remove the `cliproxy` and `tuoke` providers and their handoff defaults. Restore no longer asks for `CLIPROXY_API_KEY` or `TUOKE_API_KEY`. Providers already in your own `models.json` stay as they are.

## [2.1.2] - 2026-12-23

- Compact checkpoints now work with `claude-cli` models that have their own `reserveTokens` override. The `COMPACT` status appears, the checkpoint is saved, and an automatic compaction continues in a new session. Your thresholds stay the same.
- Fresh installs compact `claude-cli/claude-opus-5-6` and `claude-cli/claude-sonnet-5-6` at about 58% of the window, like the other 1M `claude-cli` models. Sync does not add these overrides to existing settings.

## [2.1.1] - 2026-12-14

- Simplify the internals of sync-config and the Scientific Engineering and DejaVu extensions. Commands, sync results, experiment runs and DejaVu rewrites work as before.

## [2.1.0] - 2026-12-06

- Fresh restores use Pi Pulse's bundled `/btw` instead of installing the standalone extension too.
- Auto-update skips git packages whose checkout has uncommitted changes, untracked files or commits not on upstream. Pi's git update runs `git reset --hard` and `git clean -fdx`, so the 6-hour update deleted local work in developer checkouts. Other packages are updated one by one in that case. Untracked `node_modules` from Pi's own installs does not count as local work.
- sync-config treats a local-path package that points at Pi's git checkout (`~/.pi/agent/git/<host>/<repo>`) as that git package, so it no longer adds the git source back. Pi never updates local packages; use this for repositories you develop in place.
- Use Bun as the package manager: Pi installs packages through Bun, and the restore scripts install Bun, then the global CLIs with it. Pi and the tests still run on Node.js.
- Wrap Bun in `npmCommand` so Pi 1.7.0 version lookups work: Pi runs `<cmd> view`, which Bun does not have, so the wrapper runs `bun info` instead. Without it, `pi update` reinstalled every npm package and startup never reported updates. Remove the wrapper once Pi uses `bun info` itself.
- Set `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR` to `:` for processes Pi starts. Agent shells have no terminal, so `git commit` without `-m` waited on an editor until the command timed out.
- Large scripts and test files are split into smaller modules. Commands and scripts work as before.

## [2.0.0] - 2026-12-01

- Move all bundled skills to Pi Pulse. Capsule continues to distribute extensions and prompt templates. Install or retain `git:github.com/zhugez/pi-pulse` to receive the skills.
- Resolve automatic handoff instructions from the skill selected by Pi, including package-only installs with skill commands disabled.
- Delegate duplicate skill selection to Pi. Preserve existing package filters and disabled resource settings. Old Pulse exclusions can keep skills hidden until removed.

## [1.2.0] - 2026-11-30

- Automatically continue supported handoffs in a new linked session after saving the checkpoint. Carry the summary, recent context and input received during the switch.
- Record each published update with a new package version and matching release notes for Pi's Extension Updates notice.
- Install the checksum-pinned optional Traceveil CLI during supported tool setup and package postinstall. Preserve existing executables and report skipped or failed installation.
- Document the shared Pulse command and skill for explicit analysis of the current saved Pi branch.

## [1.1.0] - 2026-11-02

### Added

- `pnpm typecheck` (`tsc --noEmit` over `agent/extensions`) and `pnpm check`, which runs typecheck then the existing tests. The pi extension types are a devDependency pinned to 1.5.0, so a future pi release that changes them fails loudly instead of silently.

### Fixed

- `dejavu.ts`: two message-content casts now bridge through `unknown`. pi 1.5.0 added `BashExecutionMessage` to `AgentMessage` and tightened message content to `(TextContent | ImageContent)[]`, so the previous direct casts to `{ content: Record<string, unknown>[] }` no longer overlapped. The code compiled against pi 1.4.0 and fails against 1.5.0 without this. Runtime behaviour is unchanged: the role whitelist and `Array.isArray` guard still decide what gets rewritten.

## [1.0.0] - 2026-11-02

### Changed

- Verified compatible with pi 1.5.0. The capsule extensions register hooks only, no tools, so the pi-schema tool-argument validation change does not reach them, and the extension API surface only gained members (`blocked`, `keyHint`, `keyText`, `messageId`).
