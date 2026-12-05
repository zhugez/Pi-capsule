import fs from 'node:fs';
import path from 'node:path';
import { fail, nonempty } from './contract.ts';
import type { Result } from './contract.ts';
import { atomic, candidateChanged, git, integrity, json, ownership, persist, privateDir, tracked } from './workspace.ts';
import { assertBudget, loadState, stopReason, summary } from './state.ts';
import { compare, geometric } from './stats.ts';
import { checks, findingsAdapter, metric, patch, recoverChild, restore, run } from './execution.ts';

export { UPSTREAM, DEFAULTS, configure, validatePlan } from './contract.ts';
export type { Config, Plan, State } from './contract.ts';
export { readConfig } from './workspace.ts';
export { loadState, summary, assertBudget, negativeFindings, start } from './state.ts';
export { geometric, compare } from './stats.ts';

export async function operate(root: string, id: string, action: string, data: Record<string, unknown> = {}, signal?: AbortSignal) {
  const initial = loadState(root, id);
  const lock = path.join(initial.dir, 'operation.lock');
  if (fs.existsSync(lock)) {
    const owner = json(lock) as { pid: number };
    let alive = true; try { process.kill(owner.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
    if (alive || action !== 'recover') fail('Run is locked. A dead owner requires explicit recover.');
    fs.unlinkSync(lock);
  }
  const fd = fs.openSync(lock, 'wx', 0o600); fs.writeFileSync(fd, JSON.stringify({ pid: process.pid })); fs.closeSync(fd);
  const state = loadState(root, id);
  try {
    ownership(state);
    if (action === 'status') return summary(state);
    if (action === 'usage') {
      const key = String(data.key ?? '');
      if (!key || state.completedUsage.includes(key)) return summary(state);
      state.completedUsage.push(key);
      if (typeof data.tokens !== 'number' || !Number.isFinite(data.tokens) || data.tokens < 0) state.usageKnown = false;
      else state.tokensUsed += data.tokens;
      state.stopReason = stopReason(state); persist(state); return summary(state);
    }
    if (action === 'report') {
      const upstream = state.upstream.path;
      if (git(upstream, ['rev-parse', 'HEAD']) !== state.upstream.revision || git(upstream, ['status', '--porcelain']).length) fail('Upstream report resources changed since setup.');
      const reportDir = path.join(state.dir, 'report');
      persist(state);
      const output = await run(state, reportDir, ['python3', path.join(upstream, 'skills/aae/templates/report/build_report.py'), reportDir], 'report', signal);
      return { ...summary(state), report: output.trim(), pdf: fs.existsSync(path.join(reportDir, 'report.pdf')) ? path.join(reportDir, 'report.pdf') : null };
    }
    if (action === 'finish') {
      if (['evaluating', 'baselining', 'profiling', 'needs_recovery', 'proposed', 'review'].includes(state.phase)) fail('Recover or evaluate the pending change before finishing.');
      integrity(state); state.phase = 'finished'; state.stopReason ??= 'Stopped by operator.'; persist(state); return summary(state);
    }
    if (action === 'reflect') {
      if (state.phase !== 'review' || !nonempty(data.reflection)) fail('Reflect on the completed experiment before continuing.');
      const result = state.results.at(-1)!;
      result.reflection = data.reflection; state.phase = 'ready';
      state.stopReason = stopReason(state); persist(state);
      await findingsAdapter(state, result, signal);
      return summary(state);
    }
    if (action === 'recover') {
      recoverChild(state);
      // A crash after tree/commit creation but before state publication can leave an
      // orphan object. Never infer acceptance from HEAD or rerun a commit.
      privateDir(path.join(state.dir, 'recovery'));
      patch(state, path.join(state.dir, 'recovery', 'candidate-' + Date.now() + '.patch'), true);
      restore(state);
      if (state.hypothesis) state.results.push({ exp: state.results.length + 1, ...state.hypothesis, status: 'inconclusive', reason: 'Interrupted experiment recovered without acceptance.', reflection: 'Inspect recovery patch and logs before retrying.' });
      delete state.pending; delete state.hypothesis;
      state.phase = state.profileLog ? 'ready' : state.baseline !== undefined ? 'baselined' : 'created';
      state.lastError = undefined; state.stopReason = stopReason(state); persist(state); return summary(state);
    }
    if (state.phase === 'finished') fail('This run is finished. Start a new run.');
    assertBudget(state); integrity(state);
    if (action === 'baseline') {
      if (state.phase !== 'created') fail('Baseline can only run once on the unmodified source.');
      if (candidateChanged(state)) fail('Candidate changed before the baseline.');
      state.phase = 'baselining'; persist(state);
      await checks(state, state.control, 'baseline', signal);
      for (let i = 0; i < state.config.warmups; i++) await run(state, state.control, state.plan.benchmark, 'baseline-warmup-' + i, signal);
      const values: number[] = [];
      for (let i = 0; i < state.config.repetitions; i++) { integrity(state); values.push(metric(await run(state, state.control, state.plan.benchmark, 'baseline-' + i, signal))); integrity(state); }
      state.baseline = state.bestMetric = geometric(values);
      state.results.push({ exp: 1, status: 'baseline', reason: 'Correctness verified before optimization.', metric: state.baseline, candidate: values, reflection: 'Use the profile to propose the first hypothesis.' });
      state.phase = 'baselined';
    } else if (action === 'profile') {
      if (state.phase !== 'baselined' && state.phase !== 'ready') fail('Establish the baseline before profiling.');
      state.phase = 'profiling'; persist(state);
      await run(state, state.control, state.plan.profile, 'profile', signal); integrity(state);
      state.profileLog = path.join(state.dir, 'logs', 'profile.log'); state.phase = 'ready';
    } else if (action === 'propose') {
      if (state.phase !== 'ready') fail('Baseline and profile are required before proposing a hypothesis.');
      for (const key of ['hypothesis', 'prediction', 'evidence']) if (!nonempty(data[key])) fail('Define ' + key + ' before implementation.');
      if (typeof data.expectedImprovement !== 'number' || !Number.isFinite(data.expectedImprovement) || data.expectedImprovement <= 0) fail('Predict a positive fractional improvement before implementation.');
      if (candidateChanged(state)) fail('Record the hypothesis before changing the implementation.');
      state.hypothesis = { hypothesis: String(data.hypothesis), prediction: String(data.prediction), evidence: String(data.evidence), expectedImprovement: data.expectedImprovement };
      state.phase = 'proposed';
    } else if (action === 'evaluate') {
      if (state.phase !== 'proposed' || !state.hypothesis) fail('Propose a falsifiable hypothesis before evaluation.');
      state.phase = 'evaluating'; persist(state);
      const exp = state.results.length + 1;
      const dir = path.join(state.dir, 'report', 'experiments', String(exp).padStart(3, '0')); privateDir(dir);
      const diff = patch(state, path.join(dir, 'change.patch'));
      if (!diff) fail('The candidate has no change to evaluate.');
      const files = tracked(state.candidate);
      const paths = state.plan.scope.filter(p => files.includes(p) || fs.existsSync(path.join(state.candidate, p)));
      if (paths.length) git(state.candidate, ['add', '--', ...paths]);
      state.evaluationTree = git(state.candidate, ['write-tree']); persist(state);
      atomic(path.join(dir, 'meta.json'), JSON.stringify({ exp, ...state.hypothesis, status: 'running', tree: state.evaluationTree }));
      const result: Result = { exp, ...state.hypothesis, status: 'inconclusive', reason: '', reflection: '' };
      let correctness = false;
      try {
        await checks(state, state.candidate, 'exp-' + exp, signal); correctness = true;
        for (let i = 0; i < state.config.warmups; i++) for (const [label, cwd] of [['control', state.control], ['candidate', state.candidate]]) { integrity(state); await run(state, cwd, state.plan.benchmark, 'exp-' + exp + '-warmup-' + label + '-' + i, signal); integrity(state); }
        const control: number[] = [], candidate: number[] = [];
        for (let i = 0; i < state.config.repetitions; i++) {
          const arms = i % 2 ? [['candidate', state.candidate], ['control', state.control]] : [['control', state.control], ['candidate', state.candidate]];
          for (const [label, cwd] of arms) { integrity(state); const value = metric(await run(state, cwd, state.plan.benchmark, 'exp-' + exp + '-' + i + '-' + label, signal)); integrity(state); (label === 'control' ? control : candidate).push(value); }
          atomic(path.join(dir, 'samples.json'), JSON.stringify({ control, candidate }));
        }
        Object.assign(result, compare(control, candidate, state.config, state.plan.metric.direction), { control, candidate });
        result.reason = result.status === 'keep' ? 'Correctness passed. Minimum gain and family-adjusted paired sign test passed.' : result.status === 'discard' ? 'Paired test rejects a median gain above the minimum threshold.' : 'Evidence does not distinguish the candidate at the configured confidence.';
      } catch (error) {
        const interrupted = signal?.aborted || /cancelled|timeout|budget reached|exceeds/.test(String(error));
        result.status = correctness || interrupted ? 'inconclusive' : 'discard'; result.reason = String(error);
      }
      integrity(state);
      if (result.status === 'keep') {
        result.tree = state.evaluationTree;
        state.pending = result; persist(state);
        if (state.config.commitAccepted) {
          // Explicit plan opt-in only. Normal hooks and signing remain active.
          git(state.candidate, ['commit', '-m', 'AAE: ' + state.hypothesis.hypothesis]);
          result.commit = git(state.candidate, ['rev-parse', 'HEAD']);
          if (git(state.candidate, ['rev-parse', 'HEAD^{tree}']) !== result.tree || git(state.candidate, ['diff', result.tree, '--']).length) fail('Commit hooks changed the evaluated patch. Recover before continuing.');
          integrity(state);
        }
        privateDir(path.join(state.dir, 'patches'));
        const accepted = state.results.filter(r => r.status === 'keep').length + 1;
        result.patch = 'patches/' + String(accepted).padStart(4, '0') + '.patch';
        atomic(path.join(state.dir, result.patch), diff + '\n');
        // Anchor the checkpoint without inventing a commit or moving a user branch.
        git(state.repo, ['update-ref', 'refs/pi-capsule/scientific/' + state.id, result.tree!]);
        git(state.control, ['restore', '--source', result.tree!, '--staged', '--worktree', '--', '.']);
        if (result.commit) git(state.control, ['switch', '--detach', result.commit]);
        state.bestTree = result.tree!; state.bestMetric = result.metric;
        if (result.commit) state.bestCommit = result.commit;
        delete state.evaluationTree;
      } else restore(state);
      result.reflection = result.reason;
      state.results.push(result); delete state.hypothesis; delete state.pending; state.phase = 'review';
      persist(state);
    } else fail('Unknown scientific action: ' + action);
    state.stopReason = stopReason(state); state.lastError = undefined; persist(state); return summary(state);
  } catch (error) {
    if (['baselining', 'profiling', 'evaluating'].includes(state.phase)) state.phase = 'needs_recovery';
    state.lastError = String(error); persist(state); throw error;
  } finally { fs.unlinkSync(lock); }
}

export interface CatalogModel { provider: string; id: string; name: string }
export function selectModel<T extends CatalogModel>(models: T[], preference: string): T | undefined {
  const exact = models.find(m => m.provider + '/' + m.id === preference);
  if (exact) return exact;
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '').replace('deepseekv', 'deepseek');
  const name = normalize(preference);
  if (!name) return undefined;
  const named = models.filter(m => normalize(m.name) === name || normalize(m.id) === name);
  return named.length === 1 ? named[0] : undefined;
}
