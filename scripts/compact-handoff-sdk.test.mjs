import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { fixture, loadExtensions, sdk } from './test-helpers/compact-fixture.mjs';

test('SDK discovers package handoff without global links or enabled skill commands', async (t) => {
  const h = await fixture(t);
  const previousHome = process.env.HOME;
  process.env.HOME = h.dir;
  t.after(() => { if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome; });
  const cwd = path.join(h.dir, 'project');
  const pulse = path.join(h.dir, 'elsewhere', 'pulse');
  const packaged = path.join(pulse, 'skills', 'handoff', 'SKILL.md');
  const global = path.join(h.dir, '.agents', 'skills', 'handoff', 'SKILL.md');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(path.dirname(packaged), { recursive: true });
  fs.writeFileSync(path.join(pulse, 'package.json'), JSON.stringify({ name: 'pi-pulse', pi: { skills: ['./skills'] } }));
  fs.writeFileSync(packaged, '---\nname: handoff\ndescription: Preserve unfinished work.\n---\nPackage handoff instructions.');
  const settingsManager = sdk.SettingsManager.inMemory({ enableSkillCommands: false, packages: [pulse] });
  const source = fileURLToPath(new URL('../agent/extensions/compact-checkpoints.ts', import.meta.url));
  const loader = new sdk.DefaultResourceLoader({ cwd, agentDir: h.dir, settingsManager,
    noExtensions: true, additionalExtensionPaths: [source], noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await loader.reload();
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: path.join(h.dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  const { session } = await sdk.createAgentSession({ cwd, agentDir: h.dir, settingsManager, modelRuntime,
    sessionManager: sdk.SessionManager.inMemory(cwd), resourceLoader: loader, noTools: 'all', model: h.ctx.model });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: 'rpc' });
  const loaded = loader.getExtensions();
  const handler = loaded.extensions[0].handlers.get('session_before_compact')[0];
  const prompts = [];
  h.ctx.modelRegistry = { streamSimple: (_model, context) => {
    prompts.push(JSON.stringify(context));
    return { result: async () => ({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Saved handoff' }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) };
  } };
  const event = { preparation: { settings: { reserveTokens: 700000 }, firstKeptEntryId: 'kept', tokensBefore: 300001,
    messagesToSummarize: [{ role: 'user', content: 'Continue work', timestamp: 1 }], turnPrefixMessages: [],
    fileOps: { read: new Set(), written: new Set(), edited: new Set() } }, signal: new AbortController().signal };
  const check = async (expectedPath, expectedText) => {
    const skills = loader.getSkills().skills.filter(skill => skill.name === 'handoff');
    assert.equal(skills.length, 1);
    assert.equal(skills[0].sourceInfo.path, expectedPath);
    assert.equal((await handler(event, h.ctx)).compaction.details.handoff, true);
    assert.ok(prompts.at(-1).includes(expectedText));
  };
  assert.equal(fs.existsSync(path.join(h.dir, 'skills', 'handoff', 'SKILL.md')), false);
  await check(packaged, 'Package handoff instructions.');
  fs.mkdirSync(path.dirname(global), { recursive: true });
  fs.writeFileSync(global, '---\nname: handoff\ndescription: Global handoff.\n---\nGlobal handoff instructions.');
  await loader.reload();
  await check(global, 'Global handoff instructions.');
  fs.unlinkSync(global);
  await loader.reload();
  await check(packaged, 'Package handoff instructions.');
  fs.writeFileSync(global, '---\nname: handoff\n---\nMissing required description.');
  await loader.reload();
  await check(packaged, 'Package handoff instructions.');
  fs.unlinkSync(global);
  fs.symlinkSync(packaged, global);
  await loader.reload();
  assert.equal(loader.getSkills().skills.filter(skill => skill.name === 'handoff').length, 1);
  assert.equal(loader.getSkills().diagnostics.filter(item => item.type === 'collision').length, 0);
});

test('SDK command dispatch replaces the session and calls its continuation API', async (t) => {
  const h = await fixture(t);
  const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false } });
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: path.join(h.dir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  const source = fileURLToPath(new URL('../agent/extensions/compact-checkpoints.ts', import.meta.url));
  let host;
  let delivered;
  let complete;
  const done = new Promise((resolve) => { complete = resolve; });
  const factory = async ({ sessionManager, sessionStartEvent }) => {
    const loader = new sdk.DefaultResourceLoader({ cwd: h.dir, agentDir: h.dir, settingsManager,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
    await loader.reload();
    const loaded = await loadExtensions([source], h.dir);
    // Keep discovery isolated from the operator's installed extensions.
    loader.getExtensions = () => loaded;
    const result = await sdk.createAgentSession({ cwd: h.dir, agentDir: h.dir, settingsManager, modelRuntime,
      sessionManager, sessionStartEvent, resourceLoader: loader, noTools: 'all', model: h.ctx.model });
    result.session.extensionRunner.onError((error) => { complete(error); });
    loaded.extensions[0].handlers.set('session_before_switch', [async () => {
      await result.session.sendUserMessage('New input during the session switch');
    }]);
    return { ...result, services: { cwd: h.dir, agentDir: h.dir, modelRuntime }, diagnostics: [] };
  };
  const initial = await factory({ sessionManager: sdk.SessionManager.create(h.dir, path.join(h.dir, 'sessions')) });
  host = new sdk.AgentSessionRuntime(initial.session, initial.services, factory);
  t.after(() => host.dispose());
  const bind = async (session) => {
    await session.bindExtensions({ mode: 'rpc', commandContextActions: {
      waitForIdle: () => session.waitForIdle(), newSession: (options) => host.newSession(options),
    } });
  };
  host.setRebindSession(async (session) => {
    await bind(session);
    t.mock.method(session, 'sendUserMessage', async (text) => { delivered = text; complete(); });
  });
  await bind(host.session);
  const sm = host.session.sessionManager;
  const first = sm.appendMessage({ role: 'user', content: 'Unfinished task and newest constraint', timestamp: 1 });
  sm.appendCompaction('Earlier decisions', first, 300001, { handoff: true }, true);
  host.session.refreshContext();
  const parent = sm.getSessionFile();
  const parentId = sm.getSessionId();
  const entry = sm.getBranch().at(-1);
  await host.session.extensionRunner.emit({ type: 'session_compact', compactionEntry: entry, fromExtension: true, reason: 'threshold', willRetry: false });
  await host.session.extensionRunner.emit({ type: 'agent_settled', aborted: false });
  const error = await Promise.race([done, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('handoff command did not finish')), 5000); t.after(() => clearTimeout(timer)); })]);
  assert.equal(error, undefined);
  assert.notEqual(host.session.sessionManager.getSessionId(), parentId);
  assert.equal(host.session.sessionManager.getHeader().parentSession, parent);
  assert.match(JSON.stringify(host.session.sessionManager.buildSessionProjection().messages), /Earlier decisions/);
  assert.match(JSON.stringify(host.session.sessionManager.buildSessionProjection().messages), /newest constraint/);
  const modelMessages = sdk.convertToLlm(host.session.sessionManager.buildSessionProjection().messages);
  assert.match(JSON.stringify(modelMessages), /New input during the session switch/);
  assert.equal(modelMessages.at(-1).role, 'user');
  assert.match(delivered, /Continue the task/);
});
