import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const REPO_AGENT_DIR = path.join(REPO_ROOT, 'agent');

const envAgentDir = process.env.PI_AGENT_DIR || process.env.PI_CODING_AGENT_DIR;
export const TARGET_AGENT_DIR = envAgentDir
  ? path.resolve(envAgentDir)
  : path.join(os.homedir(), '.pi', 'agent');

const NEVER_TOUCH = new Set([
  'auth.json',
  'antigravity-accounts.json',
  'codex-accounts.json',
  'mcp-auth.json',
  'models-store.json',
  'sessions',
  'git',
  'npm',
]);

export function assertSafePath(filePath) {
  const rel = path.relative(TARGET_AGENT_DIR, filePath);
  if (rel.startsWith('..') && !path.isAbsolute(rel)) return;
  const segments = rel.split(/[\\/]/).filter(Boolean);
  if (segments.length > 0) {
    const first = segments[0].toLowerCase();
    for (const forbidden of NEVER_TOUCH) {
      if (first === forbidden.toLowerCase()) {
        throw new Error(`SECURITY: Attempted access to protected path: ${filePath}`);
      }
    }
  }
}
