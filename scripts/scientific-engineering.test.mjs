import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { UPSTREAM, configure, compare, negativeFindings, selectModel, start, validatePlan } from '../agent/extensions/scientific-engineering/engine.ts';
import { fixture, git } from './test-helpers/scientific-fixture.mjs';

test('configuration, task scope and exact paired acceptance have explicit boundaries', () => {
  const cfg = configure({ maxExperiments: 4, repetitions: 5, confidence: 0.8 });
  const base = [100, 100, 100, 100, 100];
  assert.equal(compare(base, [80, 80, 80, 80, 80], cfg, 'lower').status, 'keep');
  assert.equal(compare(base, [120, 120, 120, 120, 120], cfg, 'higher').status, 'keep');
  assert.equal(compare(base, base, cfg, 'lower').status, 'discard');
  assert.equal(compare(base, [80, 120, 80, 120, 100], cfg, 'lower').status, 'inconclusive');
  assert.throws(() => compare(base, [80, 80], cfg, 'lower'), /complete/);
  assert.throws(() => compare(base, [0, 80, 80, 80, 80], cfg, 'lower'), /positive/);
  assert.throws(() => compare(Array(5).fill(1e308), Array(5).fill(1e-308), cfg, 'lower'), /numeric range/);
  for (const invalid of [{ repetitions: 1 }, { runtimeMs: -1 }, { tokenBudget: NaN }, { confidence: 1 }, { warmups: -1 }, { unknown: true }, { adapters: { memory: 'exom' } }, { models: { routine: '' } }]) assert.throws(() => configure(invalid));
  assert.equal(configure().commitAccepted, false);
  assert.equal(configure().upstreamRevision, UPSTREAM.revision);
});

test('catalog routing accepts only exact references and unique normalized full names or IDs', () => {
  const models = [{ provider: 'local', id: 'a', name: 'GPT-6.2 Sol' }, { provider: 'other', id: 'b', name: 'HMS · DeepSeek V4.1 Flash Free' }, { provider: 'local', id: 'c', name: 'GPT-6.2 Astra' }];
  assert.equal(selectModel(models, 'local/c'), models[2]);
  assert.equal(selectModel(models, 'GPT-6.2 Sol'), models[0]);
  assert.equal(selectModel(models, 'gpt 6.2 SOL'), models[0]);
  assert.equal(selectModel(models, 'b'), models[1]);
  assert.equal(selectModel(models, 'DeepSeek 4.1 Flash'), undefined);
  assert.equal(selectModel(models, 'HMS · DeepSeek V4.1 Flash Free'), models[1]);
  const routine = { provider: 'other', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' };
  assert.equal(selectModel([routine], 'DeepSeek 4.1 Flash'), routine);
  const mini = { provider: 'local', id: 'mini', name: 'GPT-6.2 Sol Mini' };
  assert.equal(selectModel([mini], 'GPT-6.2 Sol'), undefined);
  assert.equal(selectModel([mini], 'local/mini'), mini);
  assert.equal(selectModel(models, 'not-installed'), undefined);
  assert.equal(selectModel(models, '---'), undefined);
  const ambiguous = [...models, { provider: 'second', id: 'a', name: 'GPT-6.2 Sol' }];
  assert.equal(selectModel(ambiguous, 'GPT-6.2 Sol'), undefined);
  assert.equal(selectModel(ambiguous, 'a'), undefined);
  assert.equal(selectModel(ambiguous, 'local/a'), models[0]);
  assert.equal(selectModel([...models, { provider: 'second', id: 'gpt-6.2-sol', name: 'Other model' }], 'GPT-6.2 Sol'), undefined);
  assert.equal(selectModel(models, 'GPT'), undefined);
  assert.throws(() => configure({ models: { routine: '---' } }), /catalog name/);
});

test('one accepted experiment preserves dirty source, index, refs and config; checkpoints without a commit', async t => {
  const f = fixture(t);
  f.put(f.repo, 'user.txt', 'staged user work\n'); git(f.repo, 'add', 'user.txt');
  f.put(f.repo, 'user.txt', 'unstaged user work\n'); f.put(f.repo, 'private.txt', 'untracked user work\n');
  const before = { diff: git(f.repo, 'diff', '--binary'), staged: git(f.repo, 'diff', '--cached', '--binary'), head: git(f.repo, 'rev-parse', 'HEAD'), branch: git(f.repo, 'symbolic-ref', 'HEAD'), config: fs.readFileSync(path.join(f.repo, '.git/config'), 'utf8'), refs: git(f.repo, 'show-ref') };
  await f.ready();
  assert.equal(f.read().sourceDirty, true);
  assert.equal(fs.readFileSync(path.join(f.read().candidate, 'user.txt'), 'utf8'), 'committed\n');
  await f.propose(); f.change(80);
  const result = await f.act('evaluate');
  assert.equal(result.latest.status, 'keep'); assert.equal(result.phase, 'review');
  assert.ok(Math.abs(result.bestMetric - 80) < 1e-8);
  assert.equal(result.bestCommit, before.head);
  git(f.repo, 'apply', '--check', path.join(f.read().dir, 'patches/0001.patch'));
  git(f.repo, 'gc', '--prune=now');
  assert.equal(git(f.repo, 'cat-file', '-t', f.read().bestTree), 'tree');
  assert.equal(git(f.read().candidate, 'rev-parse', 'HEAD'), before.head);
  assert.ok(fs.readFileSync(path.join(f.read().dir, 'patches/0001.patch'), 'utf8').includes('metric'));
  assert.equal(fs.statSync(path.join(f.read().dir, 'state.json')).mode & 0o777, 0o600);
  await assert.rejects(f.propose(), /profile|required|before|hypothesis/i);
  await f.reflect();
  assert.equal(git(f.repo, 'diff', '--binary'), before.diff);
  assert.equal(git(f.repo, 'diff', '--cached', '--binary'), before.staged);
  assert.equal(git(f.repo, 'rev-parse', 'HEAD'), before.head);
  assert.equal(git(f.repo, 'symbolic-ref', 'HEAD'), before.branch);
  assert.equal(fs.readFileSync(path.join(f.repo, '.git/config'), 'utf8'), before.config);
  assert.equal(git(f.repo, 'show-ref').split('\n').filter(line => !line.includes('refs/pi-capsule/scientific/')).join('\n'), before.refs);
  assert.equal(fs.readFileSync(path.join(f.repo, 'private.txt'), 'utf8'), 'untracked user work\n');
  await f.propose(); f.change(90);
  assert.equal((await f.act('evaluate')).latest.status, 'discard');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.read().candidate, 'target.json'))).metric, 80);
  await f.reflect(); await f.act('finish');
  assert.equal(f.read().phase, 'finished');
  assert.equal(negativeFindings(f.root, f.repo).length, 1);
});

test('explicit commit opt-in commits the accepted patch only inside the owned worktree', async t => {
  const f = fixture(t, { commitAccepted: true }); await f.ready(); const head = f.read().sourceHead;
  await f.propose(); f.change(70); const result = await f.act('evaluate');
  assert.equal(result.latest.status, 'keep'); assert.notEqual(result.latest.commit, head);
  assert.equal(git(f.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(git(f.read().candidate, 'rev-parse', 'HEAD'), result.latest.commit);
  assert.equal(git(f.read().control, 'rev-parse', 'HEAD'), result.latest.commit);
});

test('correctness failure is discarded and invalid benchmark measurements remain inconclusive', async t => {
  const f = fixture(t); await f.ready(); await f.propose();
  f.put(f.read().candidate, 'target.json', JSON.stringify({ metric: 1, correct: false }));
  assert.equal((await f.act('evaluate')).latest.status, 'discard');
  await f.reflect(); await f.propose();
  f.put(f.read().candidate, 'target.json', JSON.stringify({ metric: 1, correct: true, invalid: true }));
  assert.equal((await f.act('evaluate')).latest.status, 'inconclusive');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.read().candidate, 'target.json'))).metric, 100);
  assert.ok(fs.readFileSync(path.join(f.read().dir, 'findings.jsonl'), 'utf8').includes('inconclusive'));
});

test('evaluator tampering blocks measurement and recovery preserves the rejected evidence', async t => {
  const f = fixture(t); await f.ready(); await f.propose(); f.change(50);
  fs.appendFileSync(path.join(f.read().candidate, 'bench.mjs'), '\nprocess.exit(0);');
  await assert.rejects(f.act('evaluate'), /Protected evaluator/);
  const result = await f.act('recover');
  assert.equal(result.latest.status, 'inconclusive');
  assert.equal(fs.readFileSync(path.join(f.read().candidate, 'bench.mjs'), 'utf8'), fs.readFileSync(path.join(f.repo, 'bench.mjs'), 'utf8'));
  const patches = fs.readdirSync(path.join(f.read().dir, 'recovery'));
  assert.ok(fs.readFileSync(path.join(f.read().dir, 'recovery', patches[0]), 'utf8').includes('process.exit'));
});

test('commands cannot change the evaluated candidate and then receive acceptance', async t => {
  const f = fixture(t); await f.ready(); await f.propose();
  f.put(f.read().candidate, 'target.json', JSON.stringify({ metric: 50, correct: true, mutate: true }));
  await assert.rejects(f.act('evaluate'), /Candidate changed during evaluation/);
  assert.equal(f.read().phase, 'needs_recovery');
  await f.act('recover'); assert.equal(f.read().results.at(-1).status, 'inconclusive');
});

test('evaluation rejects regenerated deleted scope files across command paths', async t => {
  for (const mode of ['correctness', 'failed correctness', 'verification', 'benchmark']) {
    const f = fixture(t);
    f.put(f.repo, 'generated.txt', 'original generated output');
    const regenerate = "if(JSON.parse(fs.readFileSync('target.json')).metric<100)fs.writeFileSync('generated.txt','regenerated output');";
    if (mode === 'verification') f.plan.config.adapters = { verification: [process.execPath, '-e', "const fs=require('fs');" + regenerate], memory: [], telemetry: false };
    else fs.appendFileSync(path.join(f.repo, mode === 'benchmark' ? 'bench.mjs' : 'check.mjs'), regenerate + (mode === 'failed correctness' ? "if(x.metric<100)process.exit(1);" : ''));
    if (mode === 'benchmark') f.plan.config.warmups = 1;
    git(f.repo, 'add', '.'); git(f.repo, 'commit', '-qm', 'generated workload');
    f.plan.scope.push('generated.txt');
    await f.ready(); await f.propose(); f.change(80);
    const before = f.read(); fs.unlinkSync(path.join(before.candidate, 'generated.txt'));
    await assert.rejects(f.act('evaluate'), /Candidate changed during evaluation/, mode);
    assert.equal(f.read().phase, 'needs_recovery');
    assert.equal(f.read().bestTree, before.bestTree);
    assert.equal(f.read().results.length, before.results.length);
    assert.equal(fs.readFileSync(path.join(before.candidate, 'generated.txt'), 'utf8'), 'regenerated output');
    await f.act('recover');
    assert.equal(fs.readFileSync(path.join(before.candidate, 'generated.txt'), 'utf8'), 'original generated output');
    assert.equal(f.read().evaluationTree, undefined);
  }
});

test('integrity rejects untracked control scope files and ignored evaluation additions', async t => {
  for (const mode of ['baseline', 'profile', 'benchmark', 'memory', 'candidate ignored', 'control ignored']) {
    const f = fixture(t);
    f.plan.scope.push('optional.txt');
    if (mode.endsWith('ignored')) f.put(f.repo, '.gitignore', 'optional.txt\n');
    const write = "require('fs').writeFileSync('optional.txt','unexpected input')";
    if (mode === 'baseline') f.plan.correctness.push([process.execPath, '-e', write]);
    if (mode === 'profile') f.plan.profile = [process.execPath, '-e', write];
    if (mode === 'benchmark' || mode === 'control ignored') fs.appendFileSync(path.join(f.repo, 'bench.mjs'), "if(x.metric===100&&process.cwd().endsWith('control')&&fs.existsSync('../trigger'))fs.writeFileSync('optional.txt','unexpected input');");
    if (mode === 'candidate ignored') fs.appendFileSync(path.join(f.repo, 'check.mjs'), "if(x.metric<100)fs.writeFileSync('optional.txt','unexpected input');");
    if (mode === 'memory') f.plan.config.adapters = { verification: [], memory: [process.execPath, '-e', write], telemetry: false };
    git(f.repo, 'add', '.'); git(f.repo, 'commit', '--allow-empty', '-qm', 'generated input workload');
    f.init();
    if (mode !== 'baseline') await f.act('baseline');
    if (!['baseline', 'profile'].includes(mode)) {
      await f.act('profile'); await f.propose(); f.change(80);
      f.put(f.read().dir, 'trigger', 'evaluate');
      if (mode === 'memory') await f.act('evaluate');
    }
    const action = mode === 'baseline' || mode === 'profile' ? mode : mode === 'memory' ? 'reflect' : 'evaluate';
    const error = mode === 'candidate ignored' ? /Candidate changed during evaluation/ : /Control implementation changed/;
    await assert.rejects(action === 'reflect' ? f.reflect() : f.act(action), error, mode);
    if (mode !== 'memory') assert.equal(f.read().results.some(r => r.status === 'keep'), false);
  }
});

test('lifecycle, limits, idempotent token accounting and missing usage fail closed', async t => {
  const f = fixture(t, { maxExperiments: 1, tokenBudget: 100 }); f.init();
  await assert.rejects(f.propose(), /Baseline and profile/);
  await f.act('usage', { key: 'turn-1', tokens: 60 }); await f.act('usage', { key: 'turn-1', tokens: 60 });
  assert.equal(f.read().tokensUsed, 60);
  await f.act('usage', { key: 'turn-2', tokens: 40 });
  await assert.rejects(f.act('baseline'), /Token budget/);
  const g = fixture(t); g.init(); await g.act('usage', { key: 'unknown' });
  assert.equal(g.read().usageKnown, false); await assert.rejects(g.act('baseline'), /usage is unavailable/);
  const h = fixture(t, { maxExperiments: 1 }); await h.ready(); await h.propose(); h.change(70);
  await h.act('evaluate'); await h.reflect(); await assert.rejects(h.propose(), /Experiment limit/);
  const k = fixture(t, { diminishingReturns: 1 }); await k.ready(); await k.propose(); k.change(101);
  await k.act('evaluate'); await k.reflect(); await assert.rejects(k.propose(), /Diminishing returns/);
});

test('concurrent execution is refused and worktree identity checks protect the source Git directory', async t => {
  const f = fixture(t); f.init();
  fs.writeFileSync(path.join(f.read().dir, 'operation.lock'), JSON.stringify({ pid: process.pid }));
  await assert.rejects(f.act('baseline'), /locked/); fs.unlinkSync(path.join(f.read().dir, 'operation.lock'));
  const state = f.read(), original = fs.readFileSync(path.join(state.candidate, '.git'), 'utf8');
  fs.writeFileSync(path.join(state.candidate, '.git'), 'gitdir: ' + path.join(f.repo, '.git'));
  await assert.rejects(f.act('recover'), /identity changed/);
  fs.writeFileSync(path.join(state.candidate, '.git'), original);
  assert.equal(fs.readFileSync(path.join(f.repo, 'target.json'), 'utf8'), JSON.stringify({ metric: 100, correct: true }));
});

test('plan rejects evaluator scope, traversal, missing commands and dirty or unpinned upstream resources', t => {
  const f = fixture(t);
  for (const override of [{ scope: ['bench.mjs'] }, { scope: ['../target.json'] }, { scope: ['.git/config'] }, { correctness: [] }, { kind: 'bugfix' }, { benchmark: 'node bench.mjs' }]) assert.throws(() => validatePlan({ ...f.plan, ...override }));
  f.plan.config.upstreamRevision = UPSTREAM.revision;
  assert.throws(f.init, /audited revision/); f.plan.config.upstreamRevision = f.revision;
  fs.appendFileSync(path.join(f.upstream, 'skills/aae/SKILL.md'), 'dirty');
  assert.throws(f.init, /clean/);
});

test('schemas match runtime defaults and reject structurally invalid configuration', async () => {
  const { Check } = await import('typebox/value');
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/scientific-engineering.schema.json', import.meta.url)));
  const defaults = configure();
  assert.equal(Check(schema, defaults), true);
  assert.deepEqual(Object.keys(schema.properties).filter(k => k !== '$schema').sort(), Object.keys(defaults).sort());
  for (const key of Object.keys(defaults).filter(k => !['models', 'adapters'].includes(k))) assert.deepEqual(schema.properties[key].default, defaults[key]);
  assert.equal(Check(schema, { unknown: true }), false);
  assert.equal(Check(schema, { commandTimeoutMs: -1 }), false);
});

test('plan schema consumer and runtime agree on scope and protected file paths', async t => {
  const { Check } = await import('typebox/value');
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/scientific-plan.schema.json', import.meta.url)));
  const base = {
    objective: 'Validate plan paths', kind: 'experiment', constraints: ['Preserve correctness'],
    scope: ['target.ts'], protectedFiles: ['check.ts'], correctness: [['node', 'check.ts']],
    benchmark: ['node', 'bench.ts'], profile: ['node', 'profile.ts'], metric: { name: 'time', direction: 'lower' },
  };
  for (const field of ['scope', 'protectedFiles']) {
    for (const file of ['io/target.ts', 'agit/main.ts', 'a/b.ts', '.github/check.ts', 'src/v1.2.ts', 'git/file.ts', '\u2028io/target.ts', '.git\u2028', 'src\u2028/target.ts']) {
      const plan = { ...base, [field]: [file] };
      assert.equal(Check(schema, plan), true, field + ': ' + file);
      assert.doesNotThrow(() => validatePlan(plan));
    }
    const invalid = ['/target.ts', '.', '..', './target.ts', '../target.ts', 'src/../target.ts', '.git', '.git/config', 'src/.git/config', 'src/.', 'src/..', 'src//target.ts', 'src/', 'src\\target.ts', 'src\u2028/.git/config', '', '   '];
    for (let code = 0; code < 32; code++) {
      const control = String.fromCharCode(code);
      invalid.push(control + 'target.ts', 'src/' + control + 'target.ts', 'target.ts' + control);
    }
    for (const file of invalid) {
      const plan = { ...base, [field]: [file] };
      assert.equal(Check(schema, plan), false, field + ': ' + JSON.stringify(file));
      assert.throws(() => validatePlan(plan));
    }
  }
});

test('configuration alone cannot authorize experiment commits', t => {
  const f = fixture(t, { commitAccepted: true });
  assert.throws(() => start(f.root, f.repo, f.plan, f.upstream), /Explicit commit authorization/);
  assert.equal(fs.existsSync(f.root), false);
});
