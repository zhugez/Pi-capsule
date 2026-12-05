import fs from 'node:fs';
import path from 'node:path';
import { assertSafePath } from './paths.mjs';

export function generateLineDiff(oldStr, newStr) {
  const a = oldStr ? oldStr.split('\n') : [];
  const b = newStr ? newStr.split('\n') : [];
  const N = a.length;
  const M = b.length;

  const dp = Array.from({ length: N + 1 }, () => new Int32Array(M + 1));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < M; j++) {
      if (a[i] === b[j]) {
        dp[i + 1][j + 1] = dp[i][j] + 1;
      } else {
        dp[i + 1][j + 1] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  let i = N;
  let j = M;
  const edits = [];
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      edits.push({ type: ' ', line: a[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      edits.push({ type: '+', line: b[j - 1] });
      j--;
    } else {
      edits.push({ type: '-', line: a[i - 1] });
      i--;
    }
  }
  edits.reverse();

  const CONTEXT = 3;
  const hunks = [];
  let currentHunk = null;

  for (let idx = 0; idx < edits.length; idx++) {
    if (edits[idx].type !== ' ') {
      const start = Math.max(0, idx - CONTEXT);
      const end = Math.min(edits.length, idx + CONTEXT + 1);
      if (!currentHunk) {
        currentHunk = { start, end };
      } else if (idx - currentHunk.end <= CONTEXT) {
        currentHunk.end = end;
      } else {
        hunks.push(currentHunk);
        currentHunk = { start, end };
      }
    }
  }
  if (currentHunk) hunks.push(currentHunk);
  if (hunks.length === 0) return '';

  const lines = [];
  for (const h of hunks) {
    lines.push('@@ ... @@');
    for (let k = h.start; k < h.end; k++) {
      lines.push(`${edits[k].type} ${edits[k].line}`);
    }
  }
  return lines.join('\n');
}

export function writeAtomicWithBackup(targetPath, newContent, mode = null) {
  assertSafePath(targetPath);
  const exists = fs.existsSync(targetPath);

  if (exists) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const bakPath = `${targetPath}.bak-${timestamp}`;
    assertSafePath(bakPath);
    fs.copyFileSync(targetPath, bakPath);
  }

  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );

  const writeOptions = mode ? { encoding: 'utf8', mode } : 'utf8';
  fs.writeFileSync(tmpPath, newContent, writeOptions);
  fs.renameSync(tmpPath, targetPath);

  if (mode && process.platform !== 'win32') {
    try {
      fs.chmodSync(targetPath, mode);
    } catch {
      // ignore on systems not supporting chmod
    }
  }
}
