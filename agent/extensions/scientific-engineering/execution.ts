import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fail } from './contract.ts';
import type { Command, Result, State } from './contract.ts';
import { atomic, git, integrity, json, ownership, privateDir, safeFile, tracked } from './workspace.ts';

function processIdentity(pid: number): string | undefined {
  try { return fs.readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ').at(-1)!.split(' ')[19]; } catch { return undefined; }
}
export function recoverChild(state: State) {
  const file = path.join(state.dir, 'child.json');
  if (!fs.existsSync(file)) return;
  const saved = json(file) as { pid: number; identity?: string };
  let alive = true; try { process.kill(saved.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
  if (alive) {
    if (!saved.identity || processIdentity(saved.pid) !== saved.identity) fail('Cannot verify an orphan process identity. Terminate the recorded process tree before recovery.');
    process.kill(-saved.pid, 'SIGKILL');
  } else if (process.platform !== 'win32') {
    let groupAlive = true; try { process.kill(-saved.pid, 0); } catch { groupAlive = false; }
    if (groupAlive) fail('Orphan descendants remain. Terminate the recorded process group before recovery.');
  }
  fs.unlinkSync(file);
}
export async function run(state: State, cwd: string, argv: Command, label: string, signal?: AbortSignal, input?: string): Promise<string> {
  signal?.throwIfAborted();
  const remaining = state.config.runtimeMs - (Date.now() - state.startedAt);
  if (remaining <= 0) fail('Runtime budget reached.');
  const logs = path.join(state.dir, 'logs'); privateDir(logs);
  const log = fs.openSync(path.join(logs, label + '.log'), 'w', 0o600);
  const timeout = Math.min(state.config.commandTimeoutMs, remaining);
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env: state.environment, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    if (child.pid) atomic(path.join(state.dir, 'child.json'), JSON.stringify({ pid: child.pid, identity: processIdentity(child.pid) }));
    let output = '', bytes = 0, failure: Error | undefined;
    const kill = (reason: string) => {
      failure ??= new Error(reason);
      if (child.pid) {
        try { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']); else process.kill(-child.pid, 'SIGKILL'); } catch { /* Process already exited. */ }
      }
    };
    const abort = () => kill('Experiment cancelled.');
    const timer = setTimeout(() => kill('Command timeout or runtime budget reached.'), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= 16 * 1024 * 1024) fs.writeSync(log, chunk);
      if (Buffer.byteLength(output) + chunk.length <= 1024 * 1024) output += chunk.toString(); else kill('Command stdout exceeds 1 MiB.');
      if (bytes > 16 * 1024 * 1024) kill('Command log exceeds 16 MiB.');
    });
    child.stderr.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes <= 16 * 1024 * 1024) fs.writeSync(log, chunk); else kill('Command log exceeds 16 MiB.'); });
    child.on('error', error => { failure = error; });
    child.on('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort); fs.closeSync(log);
      if (fs.existsSync(path.join(state.dir, 'child.json'))) fs.unlinkSync(path.join(state.dir, 'child.json'));
      // A successful launcher must not leave benchmark workers running.
      if (process.platform !== 'win32' && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Group ended. */ } }
      if (failure || code !== 0) reject(failure ?? new Error(label + ' exited ' + code + '. See logs/' + label + '.log.')); else resolve(output);
    });
  });
}
export function metric(output: string): number {
  const last = output.trim().split('\n').at(-1) ?? '';
  const value = JSON.parse(last) as { metric?: unknown };
  if (typeof value.metric !== 'number' || !Number.isFinite(value.metric) || value.metric <= 0) fail('Benchmark final stdout line must be JSON with a positive finite metric.');
  return value.metric;
}
export async function checks(state: State, cwd: string, label: string, signal?: AbortSignal) {
  const commands = [...state.plan.correctness, ...(state.config.adapters.verification.length ? [state.config.adapters.verification] : [])];
  for (const [i, argv] of commands.entries()) { integrity(state); await run(state, cwd, argv, label + '-correctness-' + i, signal); integrity(state); }
}
export function patch(state: State, file: string, includeIgnored = false) {
  // Include untracked in-scope additions without staging unrelated paths.
  for (const cwd of [state.candidate, state.control]) for (const p of state.plan.scope) safeFile(cwd, p, true);
  const additions = state.plan.scope.filter(p => fs.existsSync(path.join(state.candidate, p)) && !tracked(state.candidate).includes(p));
  if (additions.length) git(state.candidate, ['add', '--intent-to-add', ...(includeIgnored ? ['--force'] : []), '--', ...additions]);
  const diff = git(state.candidate, ['diff', '--binary', state.bestTree, '--']);
  atomic(file, diff + (diff ? '\n' : ''));
  return diff;
}
export function restore(state: State) {
  ownership(state);
  for (const cwd of [state.candidate, state.control]) for (const p of state.plan.scope) safeFile(cwd, p, true);
  delete state.evaluationTree;
  for (const cwd of [state.candidate, state.control]) {
    git(cwd, ['restore', '--source', state.bestTree, '--staged', '--worktree', '--', '.']);
    for (const p of state.plan.scope) if (!tracked(cwd).includes(p) && fs.existsSync(path.join(cwd, p))) fs.unlinkSync(safeFile(cwd, p));
  }
  if (state.config.commitAccepted) git(state.candidate, ['switch', '--detach', state.bestCommit]);
  git(state.repo, ['update-ref', 'refs/pi-capsule/scientific/' + state.id, state.bestTree]);
  integrity(state);
}
export async function findingsAdapter(state: State, result: Result, signal?: AbortSignal) {
  if (!state.config.adapters.memory.length) return;
  integrity(state);
  try { await run(state, state.control, state.config.adapters.memory, 'memory-' + result.exp, signal, JSON.stringify({ objective: state.plan.objective, ...result })); }
  catch (error) { atomic(path.join(state.dir, 'memory-' + result.exp + '-error.txt'), String(error)); }
  integrity(state);
}
