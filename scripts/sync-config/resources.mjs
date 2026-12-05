import fs from 'node:fs';
import path from 'node:path';
import { REPO_AGENT_DIR, TARGET_AGENT_DIR } from './paths.mjs';
import { isPlainObject } from './merge.mjs';
import { writeAtomicWithBackup } from './files.mjs';

export function migrateDuplicateResources(summary, isDryRun) {
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const migratedRoot = path.join(TARGET_AGENT_DIR, `migrated-${dateStamp}`);
  const movedItems = [];

  // 1. Duplicate extensions in ~/.pi/agent/extensions/<file>.ts
  const repoExtDir = path.join(REPO_AGENT_DIR, 'extensions');
  const localExtDir = path.join(TARGET_AGENT_DIR, 'extensions');
  if (fs.existsSync(repoExtDir) && fs.existsSync(localExtDir)) {
    const repoExts = new Set(
      fs.readdirSync(repoExtDir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith('.ts'))
        .map((d) => d.name)
    );
    for (const entry of fs.readdirSync(localExtDir, { withFileTypes: true })) {
      if ((entry.isFile() || entry.isSymbolicLink()) && repoExts.has(entry.name)) {
        const srcPath = path.join(localExtDir, entry.name);
        const destDir = path.join(migratedRoot, 'extensions');
        const destPath = path.join(destDir, entry.name);
        if (!isDryRun) {
          fs.mkdirSync(destDir, { recursive: true });
          fs.renameSync(srcPath, destPath);
        }
        movedItems.push(`extensions/${entry.name}`);
      }
    }
  }

  // 2. Duplicate prompts in ~/.pi/agent/prompts/<file>.md
  const repoPromptsDir = path.join(REPO_AGENT_DIR, 'prompts');
  const localPromptsDir = path.join(TARGET_AGENT_DIR, 'prompts');
  if (fs.existsSync(repoPromptsDir) && fs.existsSync(localPromptsDir)) {
    const repoPrompts = new Set(
      fs.readdirSync(repoPromptsDir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith('.md'))
        .map((d) => d.name)
    );
    for (const entry of fs.readdirSync(localPromptsDir, { withFileTypes: true })) {
      if ((entry.isFile() || entry.isSymbolicLink()) && repoPrompts.has(entry.name)) {
        const srcPath = path.join(localPromptsDir, entry.name);
        const destDir = path.join(migratedRoot, 'prompts');
        const destPath = path.join(destDir, entry.name);
        if (!isDryRun) {
          fs.mkdirSync(destDir, { recursive: true });
          fs.renameSync(srcPath, destPath);
        }
        movedItems.push(`prompts/${entry.name}`);
      }
    }
  }

  if (movedItems.length > 0) {
    summary.changed.push(`migrated duplicates (${movedItems.length}) -> migrated-${dateStamp}/`);
  }
}

// Seed new machines. Existing Advisor choices are changed only by explicit repair.
export function syncAdvisor(repair, isDryRun) {
  const target = path.join(TARGET_AGENT_DIR, 'advisor.json');
  const exists = fs.existsSync(target);
  if (exists && !repair) return;
  let current = {};
  if (exists) {
    const raw = fs.readFileSync(target, 'utf8');
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) current = parsed;
      else console.warn('Invalid advisor.json object; the original will be backed up on repair.');
    } catch {
      console.warn('Malformed advisor.json; the original will be backed up on repair.');
    }
  }

  const next = {
    ...current,
    executor: 'codex-pool/gpt-6.2-sol',
    executorEffort: 'medium',
    advisor: 'codex-pool/gpt-6.2-astra',
    advisorEffort: 'high',
    alwaysOn: false,
    advisorToolsEnabled: false,
  };
  delete next.advisorFallbackModel;
  if (JSON.stringify(current) === JSON.stringify(next)) return;
  console.log(isDryRun ? 'Would configure advisor.json' : 'Configuring advisor.json');
  if (!isDryRun) writeAtomicWithBackup(target, JSON.stringify(next, null, 2) + '\n', 0o600);
}
