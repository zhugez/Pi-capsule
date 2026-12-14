import fs from 'node:fs';
import path from 'node:path';
import { REPO_AGENT_DIR, TARGET_AGENT_DIR } from './paths.mjs';
import { isPlainObject } from './merge.mjs';
import { writeAtomicWithBackup } from './files.mjs';

export function migrateDuplicateResources(summary, isDryRun) {
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const migratedRoot = path.join(TARGET_AGENT_DIR, `migrated-${dateStamp}`);
  const movedItems = [];

  // Duplicate top-level extensions (*.ts) and prompts (*.md) shadow the package copies.
  for (const [kind, ext] of [['extensions', '.ts'], ['prompts', '.md']]) {
    const repoDir = path.join(REPO_AGENT_DIR, kind);
    const localDir = path.join(TARGET_AGENT_DIR, kind);
    if (!fs.existsSync(repoDir) || !fs.existsSync(localDir)) continue;
    const repoNames = new Set(
      fs.readdirSync(repoDir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith(ext))
        .map((d) => d.name)
    );
    for (const entry of fs.readdirSync(localDir, { withFileTypes: true })) {
      if ((entry.isFile() || entry.isSymbolicLink()) && repoNames.has(entry.name)) {
        const destDir = path.join(migratedRoot, kind);
        if (!isDryRun) {
          fs.mkdirSync(destDir, { recursive: true });
          fs.renameSync(path.join(localDir, entry.name), path.join(destDir, entry.name));
        }
        movedItems.push(`${kind}/${entry.name}`);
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
