#!/usr/bin/env node
/**
 * Safe config sync for Pi Coding Agent.
 * Syncs repo agent/ configuration to target PI_AGENT_DIR (~/.pi/agent).
 *
 * Usage:
 *   node scripts/sync-config.mjs [--dry-run] [--models] [--install-tools]
 *   node scripts/sync-config.mjs --repair-advisor [--dry-run]
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installInvar } from './install-invar.mjs';
import { installTraceveil } from './install-traceveil.mjs';
import { REPO_AGENT_DIR, TARGET_AGENT_DIR, assertSafePath } from './sync-config/paths.mjs';
import { isPlainObject, mergeMcp, mergeModels, mergeSettings, normalizePackageSource } from './sync-config/merge.mjs';
import { generateLineDiff, writeAtomicWithBackup } from './sync-config/files.mjs';
import { migrateDuplicateResources, syncAdvisor } from './sync-config/resources.mjs';

const __filename = fileURLToPath(import.meta.url);

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const includeModels = args.includes('--models');

function main() {
  if (args.includes('--repair-advisor')) {
    syncAdvisor(true, isDryRun);
    return;
  }
  const summary = {
    changed: [],
    unchanged: [],
    skipped: [],
  };

  // Validate every selected input before writes or resource migrations. Do not
  // include parser errors: they can echo credentials from malformed JSON.
  for (const filename of ['settings.json', 'mcp.json', ...(includeModels ? ['models.json'] : [])]) {
    for (const dir of [REPO_AGENT_DIR, TARGET_AGENT_DIR]) {
      const filePath = path.join(dir, filename);
      if (!fs.existsSync(filePath)) continue;
      try {
        if (!isPlainObject(JSON.parse(fs.readFileSync(filePath, 'utf8')))) throw new Error();
      } catch {
        console.error(`Invalid JSON object: ${filePath}. Sync aborted; no files changed.`);
        process.exitCode = 1;
        return;
      }
    }
  }

  if (!fs.existsSync(TARGET_AGENT_DIR) && !isDryRun) {
    fs.mkdirSync(TARGET_AGENT_DIR, { recursive: true });
  }

  console.log(`Sync config: repo agent/ -> ${TARGET_AGENT_DIR}`);
  if (isDryRun) console.log('[dry-run mode enabled - no files will be written]');

  // 1. settings.json
  const settingsTargetPath = path.join(TARGET_AGENT_DIR, 'settings.json');
  const settingsRepoPath = path.join(REPO_AGENT_DIR, 'settings.json');
  assertSafePath(settingsTargetPath);

  let hadCapsuleBefore = true;
  if (fs.existsSync(settingsRepoPath)) {
    let localSettings = {};
    let localExists = false;
    let localRaw = '';

    if (fs.existsSync(settingsTargetPath)) {
      localExists = true;
      localRaw = fs.readFileSync(settingsTargetPath, 'utf8');
      try {
        localSettings = JSON.parse(localRaw);
      } catch (err) {
        throw new Error(`Cannot parse ${settingsTargetPath}; sync aborted.`);
      }
    }

    const capsuleNormalized = normalizePackageSource('git:github.com/zhugez/pi-capsule');
    const localPkgs = Array.isArray(localSettings.packages) ? localSettings.packages : [];
    hadCapsuleBefore = localPkgs.some((p) => normalizePackageSource(p) === capsuleNormalized);

    const repoSettings = JSON.parse(fs.readFileSync(settingsRepoPath, 'utf8'));
    const mergedSettings = mergeSettings(localSettings, repoSettings);
    const newSettingsRaw = JSON.stringify(mergedSettings, null, 2) + '\n';

    if (localExists && localRaw === newSettingsRaw) {
      summary.unchanged.push('settings.json');
    } else {
      if (isDryRun) {
        console.log('\n--- settings.json (diff) ---');
        console.log(generateLineDiff(localRaw, newSettingsRaw));
        summary.changed.push('settings.json');
      } else {
        writeAtomicWithBackup(settingsTargetPath, newSettingsRaw, 0o600);
        summary.changed.push('settings.json');
      }
    }
  }

  syncAdvisor(false, isDryRun);

  // Migrate any duplicate top-level extensions/prompts/non-symlink skills
  migrateDuplicateResources(summary, isDryRun);

  // If invoked via `pi install git:github.com/zhugez/pi-capsule` for the first time,
  // `pi install` flushes its in-memory settings right after `npm install` finishes.
  // Re-run the (idempotent) sync a few times so a slow machine still ends up merged.
  if (
    !isDryRun &&
    !hadCapsuleBefore &&
    process.env.npm_lifecycle_event === 'postinstall' &&
    !process.env.PI_CAPSULE_DELAYED_SYNC
  ) {
    const delays = [1500, 4000, 10000, 20000];
    const child = spawn(
      process.execPath,
      [
        '-e',
        `const { spawnSync } = require('node:child_process');
for (const d of ${JSON.stringify(delays)}) {
  setTimeout(() => {
    spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(__filename)}, '--models'], {
      stdio: 'ignore',
      env: { ...process.env, PI_CAPSULE_DELAYED_SYNC: '1' },
    });
  }, d);
}`,
      ],
      { detached: true, stdio: 'ignore' }
    );
    child.unref();
  }

  // 2. mcp.json
  const mcpTargetPath = path.join(TARGET_AGENT_DIR, 'mcp.json');
  const mcpRepoPath = path.join(REPO_AGENT_DIR, 'mcp.json');
  assertSafePath(mcpTargetPath);

  if (fs.existsSync(mcpRepoPath)) {
    let localMcp = {};
    let localExists = false;
    let localRaw = '';

    if (fs.existsSync(mcpTargetPath)) {
      localExists = true;
      localRaw = fs.readFileSync(mcpTargetPath, 'utf8');
      try {
        localMcp = JSON.parse(localRaw);
      } catch (err) {
        throw new Error(`Cannot parse ${mcpTargetPath}; sync aborted.`);
      }
    }

    const repoMcp = JSON.parse(fs.readFileSync(mcpRepoPath, 'utf8'));
    const mergedMcp = mergeMcp(localMcp, repoMcp);
    const newMcpRaw = JSON.stringify(mergedMcp, null, 2) + '\n';

    if (localExists && localRaw === newMcpRaw) {
      summary.unchanged.push('mcp.json');
    } else {
      if (isDryRun) {
        console.log('\n--- mcp.json (diff) ---');
        console.log(generateLineDiff(localRaw, newMcpRaw));
        summary.changed.push('mcp.json');
      } else {
        writeAtomicWithBackup(mcpTargetPath, newMcpRaw);
        summary.changed.push('mcp.json');
      }
    }
  }

  // 3. pi-fff.json, subscription-usage-prefs.json, AGENTS.md (copy only if missing locally)
  const copyIfMissing = ['pi-fff.json', 'subscription-usage-prefs.json', 'AGENTS.md'];
  for (const filename of copyIfMissing) {
    const targetPath = path.join(TARGET_AGENT_DIR, filename);
    const repoPath = path.join(REPO_AGENT_DIR, filename);
    assertSafePath(targetPath);

    if (!fs.existsSync(repoPath)) continue;

    if (fs.existsSync(targetPath)) {
      summary.unchanged.push(filename);
    } else {
      const content = fs.readFileSync(repoPath, 'utf8');
      if (isDryRun) {
        console.log(`\n+ [create] ${filename}`);
        summary.changed.push(filename);
      } else {
        writeAtomicWithBackup(targetPath, content);
        summary.changed.push(filename);
      }
    }
  }

  // 4. models.json (only with --models)
  const modelsTargetPath = path.join(TARGET_AGENT_DIR, 'models.json');
  const modelsRepoPath = path.join(REPO_AGENT_DIR, 'models.json');
  assertSafePath(modelsTargetPath);

  if (fs.existsSync(modelsRepoPath)) {
    if (!includeModels) {
      summary.skipped.push('models.json (requires --models)');
    } else {
      let localModels = {};
      let localExists = false;
      let localRaw = '';

      if (fs.existsSync(modelsTargetPath)) {
        localExists = true;
        localRaw = fs.readFileSync(modelsTargetPath, 'utf8');
        try {
          localModels = JSON.parse(localRaw);
        } catch (err) {
          throw new Error(`Cannot parse ${modelsTargetPath}; sync aborted.`);
        }
      }

      const repoModels = JSON.parse(fs.readFileSync(modelsRepoPath, 'utf8'));
      const mergedModels = mergeModels(localModels, repoModels);
      const newModelsRaw = JSON.stringify(mergedModels, null, 2) + '\n';

      if (localExists && localRaw === newModelsRaw) {
        summary.unchanged.push('models.json');
      } else {
        if (isDryRun) {
          console.log('\n--- models.json (diff) ---');
          console.log(generateLineDiff(localRaw, newModelsRaw));
          summary.changed.push('models.json');
        } else {
          writeAtomicWithBackup(modelsTargetPath, newModelsRaw, 0o600);
          summary.changed.push('models.json');
        }
      }
    }
  }

  if (!isDryRun && (args.includes('--install-tools') ||
      (process.env.npm_lifecycle_event === 'postinstall' && !process.env.PI_CAPSULE_DELAYED_SYNC))) {
    console.log(installInvar());
    try { console.log(installTraceveil()); }
    catch (error) { console.warn('Traceveil was not installed: ' + error.message); }
  }

  // Print Summary
  console.log('\nSummary:');
  const prefix = isDryRun ? 'would change' : 'changed';
  console.log(`  ${prefix}: ${summary.changed.length > 0 ? summary.changed.join(', ') : 'none'}`);
  console.log(`  unchanged: ${summary.unchanged.length > 0 ? summary.unchanged.join(', ') : 'none'}`);
  console.log(`  skipped: ${summary.skipped.length > 0 ? summary.skipped.join(', ') : 'none'}`);
}

main();
