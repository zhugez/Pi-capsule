import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { configure, fail, validatePlan } from './contract.ts';
import type { Config, State } from './contract.ts';
import { atomic, digest, git, integrity, json, persist, privateDir, safeFile, tracked, upstreamChanged } from './workspace.ts';

export function loadState(root: string, id: string): State {
  if (!/^\d{13}-[a-f0-9-]{36}$/.test(id)) fail('Invalid scientific run id.');
  const dir = path.join(path.resolve(root), id);
  const state = json(path.join(dir, 'state.json')) as State;
  if (state.version !== 1 || state.id !== id || state.dir !== dir || state.candidate !== path.join(dir, 'candidate') || state.control !== path.join(dir, 'control')) fail('Invalid scientific state paths or version.');
  validatePlan(state.plan); configure(state.config);
  return state;
}
export function stopReason(state: State): string | undefined {
  if (!state.usageKnown) return 'Token usage is unavailable. Preserve results and obtain a separately authorized budget before starting another run.';
  if (state.tokensUsed >= state.config.tokenBudget) return 'Token budget reached.';
  if (Date.now() - state.startedAt >= state.config.runtimeMs) return 'Runtime budget reached.';
  const results = state.results.filter(r => r.status !== 'baseline');
  if (results.length >= state.config.maxExperiments) return 'Experiment limit reached.';
  if (results.length >= state.config.diminishingReturns && results.slice(-state.config.diminishingReturns).every(r => r.status !== 'keep')) return 'Diminishing returns: consecutive experiments did not produce an accepted gain.';
  const target = state.plan.metric.target;
  if (target !== undefined && state.bestMetric !== undefined && (state.plan.metric.direction === 'lower' ? state.bestMetric <= target : state.bestMetric >= target)) return 'Objective reached.';
}
export function summary(state: State) {
  return { id: state.id, objective: state.plan.objective, phase: state.phase, candidate: state.candidate, control: state.control, artifacts: state.dir, baseline: state.baseline, bestMetric: state.bestMetric, bestTree: state.bestTree, bestCommit: state.bestCommit, experiments: state.results.length - (state.baseline === undefined ? 0 : 1), tokensUsed: state.tokensUsed, usageKnown: state.usageKnown, tokenBudget: state.config.tokenBudget, stopReason: state.stopReason ?? stopReason(state), lastError: state.lastError, latest: state.results.at(-1), upstream: state.upstream };
}
export function settle(state: State) { state.stopReason = stopReason(state); persist(state); return summary(state); }
export function assertBudget(state: State) { const reason = stopReason(state); if (reason) fail(reason); }
export function negativeFindings(root: string, repo: string): unknown[] {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).sort().reverse().slice(0, 100).flatMap(id => {
    try { const s = loadState(root, id); return s.repo === repo && s.config.negativeMemory ? s.results.filter(r => r.status === 'discard' || r.status === 'inconclusive').map(r => ({ runId: s.id, hypothesis: r.hypothesis?.slice(0, 400), reason: r.reason.slice(0, 400), reflection: r.reflection.slice(0, 400) })) : []; } catch { return []; }
  }).slice(0, 10);
}
const environmentKeys = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'TZ', 'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONHASHSEED', 'LD_LIBRARY_PATH', 'CC', 'CXX', 'CFLAGS', 'CXXFLAGS', 'LDFLAGS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'EXOMIND_NOTES_ROOT'];
export function start(root: string, cwd: string, value: unknown, upstreamPath: string, config: Config = configure(), commitAuthorized = false): State {
  const plan = validatePlan(value);
  config = configure({ ...config, ...plan.config, models: { ...config.models, ...plan.config?.models }, adapters: { ...config.adapters, ...plan.config?.adapters } });
  if (config.commitAccepted && !commitAuthorized) fail('Explicit commit authorization is required in addition to commitAccepted configuration.');
  const upstream = fs.realpathSync(upstreamPath);
  if (upstreamChanged(upstream, config.upstreamRevision)) fail('AAE resources must be clean at audited revision ' + config.upstreamRevision + '.');
  for (const file of ['skills/aae/SKILL.md', 'skills/aae/templates/report/build_report.py']) if (!fs.existsSync(path.join(upstream, file))) fail('Missing upstream AAE resource: ' + file);
  const repo = fs.realpathSync(git(cwd, ['rev-parse', '--show-toplevel']));
  root = path.resolve(root);
  if (root === repo || !path.relative(repo, root).startsWith('..')) fail('Scientific state must be outside the target checkout.');
  const head = git(repo, ['rev-parse', 'HEAD']);
  const files = tracked(repo);
  for (const p of plan.scope) { safeFile(repo, p, true); if (plan.protectedFiles.includes(p)) fail('Evaluator cannot be in scope.'); }
  for (const p of plan.protectedFiles) { safeFile(repo, p); if (!files.includes(p)) fail('Evaluator must be committed: ' + p); }
  const dirty = git(repo, ['status', '--porcelain']).length > 0;
  privateDir(root); root = fs.realpathSync(root);
  if (root === repo || !path.relative(repo, root).startsWith('..')) fail('Scientific state must resolve outside the target checkout.');
  const id = String(Date.now()) + '-' + crypto.randomUUID();
  const dir = path.join(root, id); privateDir(dir);
  const state: State = { version: 1, id, dir, repo, sourceHead: head, sourceDirty: dirty, candidate: path.join(dir, 'candidate'), control: path.join(dir, 'control'), upstream: { path: upstream, revision: config.upstreamRevision }, plan, config, environment: { ...Object.fromEntries(environmentKeys.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]!])), ...plan.environment }, protectedDigest: '', bestTree: git(repo, ['rev-parse', 'HEAD^{tree}']), bestCommit: head, phase: 'created', startedAt: Date.now(), tokensUsed: 0, usageKnown: true, completedUsage: [], results: [] };
  atomic(path.join(dir, 'plan.json'), JSON.stringify({ plan, config, sourceHead: head, sourceDirty: dirty, upstream: state.upstream, machine: { platform: os.platform(), arch: os.arch(), cpus: os.cpus().map(c => c.model), node: process.version }, environment: state.environment }, null, 2));
  // Worktrees share Git metadata. They isolate checkouts, not hostile code.
  try {
    git(repo, ['worktree', 'add', '--detach', state.control, head]);
    git(repo, ['worktree', 'add', '--detach', state.candidate, head]);
    state.gitDirs = { candidate: git(state.candidate, ['rev-parse', '--absolute-git-dir']), control: git(state.control, ['rev-parse', '--absolute-git-dir']) };
    for (const p of plan.protectedFiles) safeFile(state.control, p);
    for (const p of plan.scope) safeFile(state.candidate, p, true);
    state.protectedDigest = digest(state, state.control);
    integrity(state); persist(state);
  } catch (error) {
    atomic(path.join(dir, 'setup-error.txt'), String(error));
    // Keep partial worktrees and diagnostics for inspection; never force-remove them.
    throw error;
  }
  return state;
}
