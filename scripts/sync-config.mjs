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
import { CAPSULE, isPlainObject, mergeMcp, mergeModels, mergeSettings, normalizePackageSource } from './sync-config/merge.mjs';
import { generateLineDiff, writeAtomicWithBackup } from './sync-config/files.mjs';
import { migrateDuplicateResources, syncAdvisor } from './sync-config/resources.mjs';

const __filename = fileURLToPath(import.meta.url);

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const includeModels = args.includes('--models');

// Merge one JSON config into the target; dry-run prints a diff instead of writing.
function syncJson(summary, filename, merge, mode) {
  const targetPath = path.join(TARGET_AGENT_DIR, filename);
  const repoPath = path.join(REPO_AGENT_DIR, filename);
  assertSafePath(targetPath);
  if (!fs.existsSync(repoPath)) return;

  const localExists = fs.existsSync(targetPath);
  const localRaw = localExists ? fs.readFileSync(targetPath, 'utf8') : '';
  let local = {};
  if (localExists) {
    try {
      local = JSON.parse(localRaw);
    } catch {
      throw new Error(`Cannot parse ${targetPath}; sync aborted.`);
    }
  }

  const newRaw = JSON.stringify(merge(local, JSON.parse(fs.readFileSync(repoPath, 'utf8'))), null, 2) + '\n';
  if (localExists && localRaw === newRaw) {
    summary.unchanged.push(filename);
    return;
  }
  if (isDryRun) {
    console.log(`\n--- ${filename} (diff) ---`);
    console.log(generateLineDiff(localRaw, newRaw));
  } else {
    writeAtomicWithBackup(targetPath, newRaw, mode);
  }
  summary.changed.push(filename);
}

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
  let hadCapsuleBefore = true;
  syncJson(summary, 'settings.json', (local, repo) => {
    const localPkgs = Array.isArray(local.packages) ? local.packages : [];
    hadCapsuleBefore = localPkgs.some((p) => normalizePackageSource(p) === CAPSULE);
    return mergeSettings(local, repo);
  }, 0o600);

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
  syncJson(summary, 'mcp.json', mergeMcp);

  // 3. pi-fff.json, subscription-usage-prefs.json, AGENTS.md (copy only if missing locally)
  for (const filename of ['pi-fff.json', 'subscription-usage-prefs.json', 'AGENTS.md']) {
    const targetPath = path.join(TARGET_AGENT_DIR, filename);
    const repoPath = path.join(REPO_AGENT_DIR, filename);
    assertSafePath(targetPath);
    if (!fs.existsSync(repoPath)) continue;
    if (fs.existsSync(targetPath)) {
      summary.unchanged.push(filename);
      continue;
    }
    if (isDryRun) console.log(`\n+ [create] ${filename}`);
    else writeAtomicWithBackup(targetPath, fs.readFileSync(repoPath, 'utf8'));
    summary.changed.push(filename);
  }

  // 4. models.json (only with --models)
  if (includeModels) syncJson(summary, 'models.json', mergeModels, 0o600);
  else if (fs.existsSync(path.join(REPO_AGENT_DIR, 'models.json'))) summary.skipped.push('models.json (requires --models)');

  if (!isDryRun && (args.includes('--install-tools') ||
      (process.env.npm_lifecycle_event === 'postinstall' && !process.env.PI_CAPSULE_DELAYED_SYNC))) {
    console.log(installInvar());
    try { console.log(installTraceveil()); }
    catch (error) { console.warn('Traceveil was not installed: ' + error.message); }
  }

  // Print Summary
  console.log('\nSummary:');
  const list = (items) => items.length > 0 ? items.join(', ') : 'none';
  console.log(`  ${isDryRun ? 'would change' : 'changed'}: ${list(summary.changed)}`);
  console.log(`  unchanged: ${list(summary.unchanged)}`);
  console.log(`  skipped: ${list(summary.skipped)}`);
}

main();
