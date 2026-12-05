import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { fixture, git } from './test-helpers/scientific-fixture.mjs';

test('actual Pi loader registers an inert-by-default extension and supports explicit mode lifecycle', async t => {
  const f = fixture(t);
  const agent = path.join(f.dir, 'agent'); fs.mkdirSync(agent);
  fs.writeFileSync(path.join(agent, 'scientific-engineering.json'), JSON.stringify(f.plan.config));
  const priorAgent = process.env.PI_CODING_AGENT_DIR, priorUpstream = process.env.PI_AAE_UPSTREAM;
  process.env.PI_CODING_AGENT_DIR = agent; process.env.PI_AAE_UPSTREAM = f.upstream;
  t.after(() => { if (priorAgent === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = priorAgent; if (priorUpstream === undefined) delete process.env.PI_AAE_UPSTREAM; else process.env.PI_AAE_UPSTREAM = priorUpstream; });
  const sdkRoot = new URL('../node_modules/@earendil-works/pi-coding-agent/dist/', import.meta.url);
  const sdk = await import(new URL('index.js', sdkRoot));
  const { discoverAndLoadExtensions } = await import(new URL('core/extensions/loader.js', sdkRoot));
  const bus = sdk.createEventBus(); t.after(() => bus.clear());
  const source = fileURLToPath(new URL('../agent/extensions/scientific-engineering/index.ts', import.meta.url));
  fs.mkdirSync(path.join(agent, 'extensions'));
  fs.symlinkSync(path.dirname(source), path.join(agent, 'extensions', 'scientific-engineering'), 'dir');
  const loaded = await discoverAndLoadExtensions([], f.repo, agent, bus);
  assert.deepEqual(loaded.errors, []); assert.equal(loaded.extensions.length, 1);
  const extension = loaded.extensions[0], entries = [], statuses = new Map(), messages = [];
  loaded.runtime.appendEntry = (customType, data) => entries.push({ type: 'custom', customType, data });
  loaded.runtime.sendMessage = message => messages.push(message);
  const routed = [], available = [{ provider: 'test', id: 'routine', name: 'DeepSeek V4.1 Flash' }];
  let modelFailure = false;
  const ctx = { cwd: f.repo, hasUI: true, mode: 'tui', isProjectTrusted: () => true, scopedModels: [], modelRegistry: { getAvailable: () => available, streamSimple: (model, context, options) => { routed.push({ model, context, options }); return { result: async () => ({ role: 'assistant', stopReason: modelFailure ? 'error' : 'stop', errorMessage: modelFailure ? 'provider unavailable' : undefined, usage: { totalTokens: modelFailure ? 0 : 7 }, content: [{ type: 'text', text: 'Use the measured profile.' }] }) }; } }, sessionManager: { getBranch: () => entries, getSessionId: () => 'test-science' }, ui: { setStatus: (k, v) => statuses.set(k, v), notify() {} } };
  const event = (name, value = {}) => extension.handlers.get(name)[0](value, ctx);
  await event('session_start');
  const before = { systemPromptOptions: { sections: {} } }; await event('before_agent_start', before);
  assert.deepEqual(before.systemPromptOptions.sections, {}); assert.equal(fs.existsSync(path.join(agent, 'scientific-runs')), false);
  assert.ok(extension.commands.has('scientific'));
  const tool = extension.tools.get('scientific_engineering').definition;
  await assert.rejects(tool.execute('test', { action: 'start' }, undefined, undefined, ctx), /mode is off/);
  await extension.commands.get('scientific').handler('on', ctx);
  const planPath = path.join(f.dir, 'plan.json'); fs.writeFileSync(planPath, JSON.stringify({ ...f.plan, config: undefined }));
  const result = await tool.execute('start', { action: 'start', planPath }, undefined, undefined, ctx);
  assert.equal(result.details.phase, 'created');
  await tool.execute('baseline', { action: 'baseline' }, undefined, undefined, ctx);
  await tool.execute('profile', { action: 'profile' }, undefined, undefined, ctx);
  await event('message_end', { message: { role: 'assistant', timestamp: 100, usage: { totalTokens: 10 } } });
  const status = await tool.execute('status', { action: 'status' }, undefined, undefined, ctx);
  assert.equal(status.details.tokensUsed, 10);
  const reasoning = extension.tools.get('scientific_reason').definition;
  await assert.rejects(reasoning.execute('missing', { role: 'architecture', prompt: 'Analyze' }, undefined, undefined, ctx), /No available model/);
  const advice = await reasoning.execute('routine', { role: 'routine', prompt: 'Analyze the profile' }, undefined, undefined, ctx);
  assert.equal(advice.details.model, 'test/routine'); assert.equal(routed.length, 1);
  assert.ok(routed[0].options.maxTokens <= 4096);
  modelFailure = true;
  await assert.rejects(reasoning.execute('failed', { role: 'routine', prompt: 'Analyze' }, undefined, undefined, ctx), /provider unavailable/);
  const unknown = await tool.execute('status', { action: 'status' }, undefined, undefined, ctx); assert.equal(unknown.details.usageKnown, false);
  const enabledPrompt = { systemPromptOptions: { sections: {} } }; await event('before_agent_start', enabledPrompt);
  assert.ok(enabledPrompt.systemPromptOptions.sections.scientific_engineering.length < 1800);
  await event('session_start');
  assert.ok(statuses.get('scientific-engineering'));
  const guard = await event('tool_call', { toolName: 'write', input: { path: path.join(f.repo, 'target.json') } }); assert.equal(guard.block, true);
  await extension.commands.get('scientific').handler('off', ctx);
  assert.equal(statuses.get('scientific-engineering'), undefined);
  await event('session_shutdown');
});

test('configured verification fails closed and memory delivery failures preserve findings', async t => {
  const f = fixture(t, { adapters: { verification: ['capsule-nonexistent-verifier'], memory: [], telemetry: false } }); f.init();
  await assert.rejects(f.act('baseline'), /ENOENT/); assert.equal(f.read().baseline, undefined);
  const g = fixture(t, { adapters: { verification: [], memory: [process.execPath, '-e', 'process.exit(7)'], telemetry: false } });
  await g.ready(); await g.propose(); g.change(70); await g.act('evaluate'); await g.reflect();
  assert.equal(g.read().results.at(-1).status, 'keep');
  assert.ok(fs.existsSync(path.join(g.read().dir, 'memory-2-error.txt')));
  assert.ok(fs.readFileSync(path.join(g.read().dir, 'findings.jsonl'), 'utf8').includes('keep'));
});

test('memory adapter receives reflected JSON and mutations block further execution', async t => {
  const f = fixture(t);
  const capture = path.join(f.dir, 'finding.json');
  f.plan.config.adapters = { verification: [], memory: [process.execPath, '-e', "let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>require('fs').writeFileSync(process.argv[1],s));", capture], telemetry: false };
  await f.ready(); await f.propose(); f.change(80); await f.act('evaluate'); await f.reflect();
  assert.equal(JSON.parse(fs.readFileSync(capture)).status, 'keep');
  const g = fixture(t, { adapters: { verification: [], memory: [process.execPath, '-e', "require('fs').writeFileSync('target.json','{}')"], telemetry: false } });
  await g.ready(); await g.propose(); g.change(80); await g.act('evaluate');
  await assert.rejects(g.reflect(), /Control implementation changed/);
  await g.act('recover'); assert.equal(JSON.parse(fs.readFileSync(path.join(g.read().control, 'target.json'))).metric, 80);
});

test('runtime exhaustion during evaluation cannot keep a partial sample set', async t => {
  const f = fixture(t);
  fs.appendFileSync(path.join(f.repo, 'bench.mjs'), 'if(x.metric<100)setTimeout(()=>{},5000);');
  git(f.repo, 'add', 'bench.mjs'); git(f.repo, 'commit', '-qm', 'delayed candidate benchmark');
  await f.ready(); await f.propose(); f.change(80);
  const s = f.read(); s.startedAt = Date.now() - s.config.runtimeMs + 1800;
  fs.writeFileSync(path.join(s.dir, 'state.json'), JSON.stringify(s));
  const result = await f.act('evaluate');
  assert.equal(result.latest.status, 'inconclusive'); assert.match(result.stopReason, /Runtime/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.candidate, 'target.json'))).metric, 100);
});

test('orphan recovery refuses a reused process identity and cancellation kills descendants', async t => {
  const f = fixture(t); f.init();
  const marker = path.join(f.read().dir, 'child.json');
  fs.writeFileSync(marker, JSON.stringify({ pid: process.pid, identity: 'unrelated-process' }));
  await assert.rejects(f.act('recover'), /Cannot verify/); fs.unlinkSync(marker);
  const g = fixture(t, { commandTimeoutMs: 10000 }), pidFile = path.join(g.dir, 'descendant.pid');
  g.plan.environment = { PID_FILE: pidFile };
  g.plan.profile = [process.execPath, '-e', "const fs=require('fs');const {spawn}=require('child_process');setTimeout(()=>{const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.env.PID_FILE,String(c.pid))},900);setInterval(()=>{},1000)"];
  g.init(); await g.act('baseline');
  const controller = new AbortController();
  await Promise.all([
    assert.rejects(g.act('profile', {}, controller.signal), /cancelled/),
    (async () => {
      try {
        const deadline = Date.now() + 5000;
        let pid;
        while (Date.now() < deadline) {
          if (fs.existsSync(pidFile)) {
            pid = Number(fs.readFileSync(pidFile, 'utf8'));
            if (Number.isSafeInteger(pid) && pid > 0) break;
          }
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Wait for a valid descendant PID before cancellation');
      } finally { controller.abort(); }
    })(),
  ]);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  if (process.platform === 'linux' && fs.existsSync('/proc/' + pid + '/stat')) assert.equal(fs.readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ').at(-1).split(' ')[0], 'Z');
  else assert.throws(() => process.kill(pid, 0));
});

test('a commit hook cannot replace the measured patch', async t => {
  const f = fixture(t, { commitAccepted: true }); await f.ready();
  const hooks = path.join(f.dir, 'hooks'); fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nprintf \'{"metric":1,"correct":true}\' > target.json\ngit add target.json\n');
  fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755); git(f.repo, 'config', 'core.hooksPath', hooks);
  await f.propose(); f.change(80);
  await assert.rejects(f.act('evaluate'), /Commit hooks changed/);
  await f.act('recover'); assert.equal(f.read().results.at(-1).status, 'inconclusive');
  assert.equal(git(f.read().candidate, 'rev-parse', 'HEAD'), f.read().sourceHead);
});

test('hard interruption before acceptance publication recovers once without duplicate commits', async t => {
  for (const boundary of ['patch', 'state']) {
    const f = fixture(t, { commitAccepted: true }); await f.ready(); await f.propose(); f.change(80);
    const modulePath = fileURLToPath(new URL('../agent/extensions/scientific-engineering/engine.ts', import.meta.url));
    const code = "import fs from 'node:fs';import {operate} from " + JSON.stringify(new URL('file://' + modulePath).href) + ";const rename=fs.renameSync;fs.renameSync=(a,b)=>{if(" + (boundary === 'patch' ? "b.endsWith('/patches/0001.patch')" : "b.endsWith('/state.json')&&JSON.parse(fs.readFileSync(a)).phase==='review'") + "){process.kill(process.pid,'SIGKILL')}return rename(a,b)};await operate(" + JSON.stringify(f.root) + ',' + JSON.stringify(f.read().id) + ",'evaluate');";
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30000 });
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    await f.act('recover'); const s = f.read();
    assert.equal(s.results.at(-1).status, 'inconclusive');
    assert.equal(git(s.candidate, 'rev-parse', 'HEAD'), s.sourceHead);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.control, 'target.json'))).metric, 100);
    const count = s.results.length; await f.act('recover'); assert.equal(f.read().results.length, count);
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), s.sourceHead);
  }
});

test('new scope files require a recorded hypothesis and survive accepted checkpoints', async t => {
  const invalid = fixture(t);
  fs.symlinkSync(path.join(invalid.dir, 'missing'), path.join(invalid.repo, 'dangling'));
  invalid.plan.scope.push('dangling'); assert.throws(invalid.init, /Symlink/);
  const f = fixture(t); f.plan.scope.push('added.txt'); f.init();
  f.put(f.read().candidate, 'added.txt', 'premature implementation');
  await assert.rejects(f.act('baseline'), /before the baseline/);
  fs.unlinkSync(path.join(f.read().candidate, 'added.txt'));
  await f.act('baseline'); await f.act('profile');
  f.put(f.read().candidate, 'added.txt', 'premature implementation');
  await assert.rejects(f.propose(), /before changing/);
  fs.unlinkSync(path.join(f.read().candidate, 'added.txt'));
  await f.propose(); f.change(70); f.put(f.read().candidate, 'added.txt', 'accepted addition');
  const result = await f.act('evaluate'); assert.equal(result.latest.status, 'keep');
  assert.equal(fs.readFileSync(path.join(f.read().control, 'added.txt'), 'utf8'), 'accepted addition');
  git(f.repo, 'apply', '--check', path.join(f.read().dir, 'patches/0001.patch'));
});
