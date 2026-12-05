import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { configure, loadState, operate, start } from '../../agent/extensions/scientific-engineering/engine.ts';

export function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
export function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-science-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo'), upstream = path.join(dir, 'upstream'), root = path.join(dir, 'runs');
  for (const p of [repo, upstream]) {
    fs.mkdirSync(p); git(p, 'init', '-q', '-b', 'main');
    git(p, 'config', 'user.name', 'Scientific Tests'); git(p, 'config', 'user.email', 'tests@example.invalid');
    git(p, 'config', 'commit.gpgsign', 'false');
  }
  const put = (cwd, file, text) => { fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }); fs.writeFileSync(path.join(cwd, file), text); };
  put(upstream, 'skills/aae/SKILL.md', 'Fixture resource. Not the upstream methodology.\n');
  put(upstream, 'skills/aae/templates/report/build_report.py', 'print("fixture")\n');
  git(upstream, 'add', '.'); git(upstream, 'commit', '-qm', 'fixture resource');
  const revision = git(upstream, 'rev-parse', 'HEAD');
  put(repo, 'target.json', JSON.stringify({ metric: 100, correct: true }));
  put(repo, 'user.txt', 'committed\n');
  put(repo, 'check.mjs', "import fs from 'node:fs';import assert from 'node:assert/strict';const x=JSON.parse(fs.readFileSync('target.json'));assert.equal(x.correct,true);if(x.tamper)fs.appendFileSync('bench.mjs','\\n// tampered');if(x.mutate)fs.writeFileSync('target.json',JSON.stringify({...x,metric:1}));\n");
  put(repo, 'bench.mjs', "import fs from 'node:fs';const x=JSON.parse(fs.readFileSync('target.json'));console.log(JSON.stringify({metric:x.invalid?-1:x.metric}));\n");
  put(repo, 'profile.mjs', "console.log('Synthetic profile: target.json controls work units.');\n");
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'baseline');
  const plan = {
    objective: 'Reduce synthetic work units while preserving correctness', kind: 'experiment',
    constraints: ['correct must remain true'], scope: ['target.json'], protectedFiles: ['check.mjs', 'bench.mjs', 'profile.mjs'],
    correctness: [[process.execPath, 'check.mjs']], benchmark: [process.execPath, 'bench.mjs'], profile: [process.execPath, 'profile.mjs'],
    metric: { name: 'work_units', direction: 'lower' },
    config: { upstreamRevision: revision, maxExperiments: 4, confidence: 0.8, repetitions: 5, warmups: 0, diminishingReturns: 3, runtimeMs: 60000, commandTimeoutMs: 2000, ...overrides },
  };
  let state;
  const init = () => (state = start(root, repo, plan, upstream, configure(), overrides.commitAccepted === true));
  const act = (action, data = {}, signal) => operate(root, state.id, action, data, signal);
  const ready = async () => { init(); await act('baseline'); await act('profile'); return state; };
  const propose = () => act('propose', { hypothesis: 'Reducing work reduces the primary metric without changing output.', prediction: 'At least 10% lower work units.', expectedImprovement: 0.1, evidence: 'The synthetic profile identifies the work counter.' });
  const change = value => put(state.candidate, 'target.json', JSON.stringify({ metric: value, correct: true }));
  const read = () => loadState(root, state.id);
  const reflect = () => act('reflect', { reflection: 'The measured result updates the next hypothesis. See the recorded samples and verdict.' });
  return { dir, repo, root, upstream, revision, plan, put, init, ready, act, propose, change, read, reflect };
}
