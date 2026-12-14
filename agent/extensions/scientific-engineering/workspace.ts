import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { configure, fail, relativeFile } from './contract.ts';
import type { Config, State } from './contract.ts';

export function git(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, '--literal-pathspecs', ...args], { encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (r.error || r.status !== 0) fail('Git ' + args[0] + ' failed: ' + (r.error?.message ?? r.stderr.trim()));
  return r.stdout.replace(/\n$/, '');
}
export function privateDir(dir: string) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700); }
export function atomic(file: string, text: string) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
export function json(file: string): unknown { return JSON.parse(fs.readFileSync(file, 'utf8')); }
export function readConfig(file: string): Config { return configure(fs.existsSync(file) ? json(file) : {}); }
export function safeFile(root: string, file: string, missing = false) {
  relativeFile(file);
  let current = root;
  for (const segment of file.split('/')) {
    current = path.join(current, segment);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(current); } catch (error) {
      if (missing && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      fail('Missing or inaccessible file: ' + file);
    }
    if (stat.isSymbolicLink()) fail('Symlink in evaluator or scope path: ' + file);
  }
  if (fs.existsSync(current) && !fs.statSync(current).isFile()) fail('Expected a file: ' + file);
  return current;
}
export function tracked(cwd: string): string[] { return git(cwd, ['ls-files', '-z']).split('\0').filter(Boolean); }
export function digest(state: State, cwd: string): string {
  const hash = crypto.createHash('sha256');
  const paths = new Set([...tracked(cwd).filter(p => !state.plan.scope.includes(p)), ...state.plan.protectedFiles]);
  for (const p of [...paths].sort()) {
    const full = path.join(cwd, p);
    const stat = fs.lstatSync(full);
    hash.update(JSON.stringify([p, stat.mode & 0o111, stat.isSymbolicLink() ? 'link' : 'file']));
    hash.update(stat.isSymbolicLink() ? fs.readlinkSync(full) : fs.readFileSync(full));
  }
  return hash.digest('hex');
}
export function ownership(state: State) {
  if (!state.gitDirs) fail('Missing worktree ownership record.');
  for (const arm of ['candidate', 'control'] as const) {
    if (fs.realpathSync(state[arm]) !== state[arm] || git(state[arm], ['rev-parse', '--absolute-git-dir']) !== state.gitDirs[arm]) fail('Experiment worktree identity changed. Refusing Git mutations.');
  }
}
export function integrity(state: State) {
  ownership(state);
  if (state.evaluationTree && (git(state.candidate, ['diff', state.evaluationTree, '--']).length || git(state.candidate, ['write-tree']) !== state.evaluationTree)) fail('Candidate changed during evaluation. Measurements are invalid.');
  for (const cwd of [state.candidate, state.control]) {
    if (digest(state, cwd) !== state.protectedDigest) fail('Protected evaluator or other out-of-scope input changed. Measurements are invalid.');
    for (const p of state.plan.scope) safeFile(cwd, p, true);
    const extras = git(cwd, ['ls-files', '--others', '-z']).split('\0').filter(Boolean);
    if (extras.some(p => !state.plan.scope.includes(p))) fail('Untracked out-of-scope files in ' + cwd + '. Preserve and inspect them before recovery.');
    if (extras.length && (cwd === state.control || state.evaluationTree)) fail((cwd === state.control ? 'Control implementation changed' : 'Candidate changed during evaluation') + '. Untracked files invalidate measurements.');
    const staged = git(cwd, ['diff', '--cached', '--name-only', '-z', state.bestTree, '--']).split('\0').filter(Boolean);
    if (staged.some(p => !state.plan.scope.includes(p))) fail('Protected index entries changed.');
  }
  if (git(state.control, ['diff', state.bestTree, '--']).length || git(state.control, ['write-tree']) !== state.bestTree) fail('Control implementation changed. Measurements are invalid.');
}
export function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; } }
export function upstreamChanged(upstream: string, revision: string): boolean { return git(upstream, ['rev-parse', 'HEAD']) !== revision || git(upstream, ['status', '--porcelain']).length > 0; }
export function scopeSafe(state: State) { for (const cwd of [state.candidate, state.control]) for (const p of state.plan.scope) safeFile(cwd, p, true); }
export function candidateChanged(state: State): boolean {
  return !!git(state.candidate, ['diff', state.bestTree, '--']).length || !!git(state.candidate, ['ls-files', '--others', '--exclude-standard', '-z']).length;
}
export function persist(state: State) {
  atomic(path.join(state.dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  // These are projections. state.json is the recovery authority.
  const clean = (s: unknown) => String(s ?? '').replace(/[\t\r\n]/g, ' ');
  atomic(path.join(state.dir, 'results.tsv'), 'commit\tmetric_value\tresource_usage\tstatus\thypothesis\n' + state.results.map(r => [r.commit ?? r.tree ?? state.sourceHead, r.metric ?? 0, 0, r.status === 'baseline' ? 'keep' : r.status, r.hypothesis ?? 'baseline'].map(clean).join('\t')).join('\n') + '\n');
  atomic(path.join(state.dir, 'findings.jsonl'), state.results.map(r => JSON.stringify(r)).join('\n') + '\n');
  privateDir(path.join(state.dir, 'report'));
  atomic(path.join(state.dir, 'report', 'session.json'), JSON.stringify({ title: state.plan.objective, target: state.plan.scope.join(', '), metric: state.plan.metric.name, direction: state.plan.metric.direction, branch: 'detached:' + state.bestCommit, date: new Date(state.startedAt).toISOString().slice(0, 10), baseline_commit: state.sourceHead, best_commit: state.bestCommit, best_tree: state.bestTree, remaining_tokens: Math.max(0, state.config.tokenBudget - state.tokensUsed), benchmark: state.plan.benchmark, assertions: state.plan.constraints, kb_contributions: false, summary: state.stopReason ?? state.phase }, null, 2));
  for (const result of state.results) {
    const dir = path.join(state.dir, 'report', 'experiments', String(result.exp).padStart(3, '0'));
    privateDir(dir);
    atomic(path.join(dir, 'meta.json'), JSON.stringify({ ...result, title: result.hypothesis ?? 'Unmodified baseline', intuition: result.evidence ?? '', prediction: result.prediction ?? '', verdict: result.reason, measurements: result.candidate?.map((value, i) => ({ input: 'pair-' + (i + 1), value })) ?? [], status: result.status === 'inconclusive' ? 'discard' : result.status, scientific_status: result.status }, null, 2));
  }
}
