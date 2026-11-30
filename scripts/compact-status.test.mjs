import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const sdkRoot = new URL('../node_modules/@earendil-works/pi-coding-agent/dist/', import.meta.url);
const sdk = await import(new URL('index.js', sdkRoot));
const { loadExtensions } = await import(new URL('core/extensions/loader.js', sdkRoot));

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-compact-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const bus = sdk.createEventBus();
  t.after(() => {
    bus.clear();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let reserve = 700_000;
  const retry = { enabled: false, maxRetries: 0, baseDelayMs: 1 };
  t.mock.method(sdk.SettingsManager, 'create', () => ({ getCompactionReserveTokens: () => reserve, getRetrySettings: () => retry }));
  const source = fileURLToPath(new URL('../agent/extensions/compact-checkpoints.ts', import.meta.url));
  const loaded = await loadExtensions([source], root, bus);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  assert.equal(loaded.extensions[0].path, source);
  const dispatched = [];
  loaded.runtime.sendUserMessage = (content, options) => dispatched.push({ content, options });
  loaded.runtime.getCommands = () => [];
  const resume = (args, ctx) => loaded.extensions[0].commands.get("capsule-resume-handoff").handler(args, ctx);
  const handlers = loaded.extensions[0].handlers;
  for (const event of ['session_start', 'turn_end', 'session_before_compact', 'session_compact']) assert.equal(handlers.get(event).length, 1);
  const statuses = new Map();
  const styles = [];
  const notices = [];
  let tokens = 146_076;
  const ctx = {
    mode: 'tui', hasUI: true, cwd: root, thinkingLevel: 'medium', isProjectTrusted: () => false,
    model: { provider: 'xingchiapi', id: 'gpt-6.1-sol', api: 'openai-responses', reasoning: true, contextWindow: 1_000_000 },
    getContextUsage: () => ({ contextWindow: 1_000_000, tokens }),
    sessionManager: { getSessionId: () => 'test-session', getSessionFile: () => path.join(dir, 'session.jsonl'), getBranch: () => [] },
    ui: {
      theme: { fg: (color, text) => { styles.push([color, text]); return text; } },
      setStatus: (key, text) => statuses.set(key, text),
      notify: (message) => notices.push(message),
    },
  };
  const event = (name, value = {}, context = ctx) => handlers.get(name)[0](value, context);
  return { dir, bus, ctx, notices, styles, event, dispatched, resume, status: () => statuses.get('compact-checkpoints'),
    setTokens: (next) => { tokens = next; }, setReserve: (next) => { reserve = next; } };
}

test('packaged settings trigger native compaction just above 30% used context for supported profile models', () => {
  const packaged = JSON.parse(fs.readFileSync(new URL('../agent/settings.json', import.meta.url), 'utf8'));
  const settings = sdk.SettingsManager.inMemory(packaged);
  for (const [provider, id, contextWindow] of [
    ['codex-pool', 'gpt-6.2-sol', 1_050_000],
    ['cliproxy', 'gemini-3.8-flash-high', 1_000_000],
    ['xingchiapi', 'gpt-6.1-sol', 1_000_000],
  ]) {
    const compaction = settings.getCompactionSettings({ provider, id });
    const limit = contextWindow * 3 / 10;
    assert.equal(compaction.reserveTokens, contextWindow - limit);
    assert.equal(sdk.shouldCompact(limit, contextWindow, compaction), false);
    assert.equal(sdk.shouldCompact(limit + 1, contextWindow, compaction), true);
  }
});

test('packaged compact footer preserves threshold, unknown usage and non-TUI behavior', async (t) => {
  const h = await fixture(t);
  h.event('turn_end');
  assert.equal(h.status(), '○ 󰘨 compact: @30% · ~153.9k left');
  assert.deepEqual(h.styles.at(-1), ['muted', '~153.9k left']);
  for (const [tokens, expected] of [[299_999, '~2 left'], [300_000, '~1 left'], [300_001, 'over threshold'], [null, 'usage unknown']]) {
    h.setTokens(tokens); h.event('turn_end');
    assert.equal(h.status(), `○ 󰘨 compact: @30% · ${expected}`);
  }
  const before = h.status();
  h.event('turn_end', {}, { ...h.ctx, mode: 'rpc' });
  assert.equal(h.status(), before);
  h.setReserve(699_999); h.event('turn_end');
  assert.equal(h.status(), undefined);
  h.setReserve(700_000);
  h.event('model_select', {}, { ...h.ctx, model: { ...h.ctx.model, provider: 'other' } });
  assert.equal(h.status(), undefined);
});

test('compact publishes a scoped snapshot and restores fallback when dock releases ownership', async (t) => {
  const h = await fixture(t);
  const snapshots = [];
  h.bus.on('pi-pulse:telemetry:v1', (value) => snapshots.push(value));
  h.event('session_start');
  assert.equal(h.status(), '○ 󰘨 compact: @30% · ~153.9k left');
  assert.deepEqual(snapshots.at(-1), { kind: 'compact', scope: 'test-session:xingchiapi/gpt-6.1-sol', data: { tokens: 146_076, limit: 300_000, contextWindow: 1_000_000 } });
  h.bus.emit('pi-pulse:telemetry-dock:v1', { available: true });
  assert.equal(h.status(), undefined);
  h.bus.emit('pi-pulse:telemetry-request:v1', {});
  assert.equal(snapshots.at(-1).data.tokens, 146_076);
  h.bus.emit('pi-pulse:telemetry-dock:v1', { available: false });
  assert.equal(h.status(), '○ 󰘨 compact: @30% · ~153.9k left');
  h.event('session_shutdown');
  const count = snapshots.length;
  h.bus.emit('pi-pulse:telemetry-request:v1', {});
  h.bus.emit('pi-pulse:telemetry-dock:v1', { available: true });
  assert.equal(snapshots.length, count);
  assert.equal(h.status(), undefined);
});

test('packaged handoff uses one summary request and preserves checkpoint location, permissions and idempotence', async (t) => {
  const h = await fixture(t);
  const skill = path.join(h.dir, 'skills', 'handoff', 'SKILL.md');
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, 'Preserve the unfinished task and next steps.');
  const calls = [];
  h.ctx.modelRegistry = { streamSimple: (model, context, options) => {
    calls.push({ model, context, options });
    return { result: async () => ({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '# Saved handoff\nContinue the pending task.' }], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) };
  } };
  const preparation = {
    settings: { reserveTokens: 700_000 }, firstKeptEntryId: 'kept-entry', tokensBefore: 300_001, isSplitTurn: true,
    messagesToSummarize: [{ role: 'user', content: 'Original pending task', timestamp: 1 }],
    turnPrefixMessages: [{ role: 'user', content: 'Latest task constraint', timestamp: 2 }],
    fileOps: { read: new Set(['/private/not-for-handoff']), written: new Set(), edited: new Set() },
  };
  const signal = new AbortController().signal;
  const result = await h.event('session_before_compact', { preparation, signal, customInstructions: 'Keep the current branch.' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.reasoning, 'medium');
  assert.equal(calls[0].options.signal, signal);
  const prompt = JSON.stringify(calls[0].context);
  assert.ok(prompt.includes('Original pending task') && prompt.includes('Latest task constraint') && prompt.includes('Keep the current branch.'));
  assert.deepEqual(result.compaction.details, { handoff: true });
  assert.equal(result.compaction.firstKeptEntryId, 'kept-entry');
  assert.ok(!result.compaction.summary.includes('/private/not-for-handoff'));
  const entry = { ...result.compaction, type: 'compaction', id: 'compact-entry', timestamp: '2026-11-26T00:00:00Z' };
  h.ctx.sessionManager.getBranch = () => [entry];
  await h.event('session_compact', { fromExtension: true, compactionEntry: entry, reason: 'threshold' });
  const checkpoint = path.join(h.dir, 'compact-checkpoints', 'test-session', 'compact-entry.md');
  const saved = fs.readFileSync(checkpoint, 'utf8');
  assert.ok(saved.includes('# Saved handoff') && saved.includes('300001 tokens before compact'));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(checkpoint).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(checkpoint)).mode & 0o777, 0o700);
  }
  entry.summary = 'Do not overwrite the checkpoint';
  await h.event('session_compact', { fromExtension: true, compactionEntry: entry, reason: 'threshold' });
  assert.equal(fs.readFileSync(checkpoint, 'utf8'), saved);
  const skipped = await h.event('session_before_compact', { preparation: { ...preparation, settings: { reserveTokens: 600_000 } }, signal });
  assert.equal(skipped, undefined);
  assert.equal(calls.length, 1);
  fs.unlinkSync(skill);
  assert.equal(await h.event('session_before_compact', { preparation, signal }), undefined);
  assert.equal(calls.length, 1);
  assert.match(h.notices.at(-1), /Handoff unavailable/);
});

for (const mode of ['tui', 'rpc']) test(`automatic handoff replaces the ` + mode + ' session after settlement and preserves recent context', async (t) => {
  const h = await fixture(t);
  h.ctx.mode = mode;
  const entry = { type: 'compaction', id: 'rollover', timestamp: new Date().toISOString(), tokensBefore: 300001, summary: 'Earlier decisions', details: { handoff: true } };
  const recent = { role: 'user', content: 'Latest constraint after compaction', timestamp: 2 };
  const messages = [{ role: 'compactionSummary', summary: entry.summary, tokensBefore: entry.tokensBefore, timestamp: 1 }, recent];
  h.ctx.sessionManager.getBranch = () => [entry];
  h.ctx.sessionManager.buildSessionProjection = () => ({ messages });
  let switched = 0;
  let seeded = [];
  let kickoff;
  const commandCtx = { ...h.ctx, waitForIdle: async () => {}, hasPendingMessages: () => false,
    newSession: async (options) => {
      switched++;
      assert.equal(options.parentSession, h.ctx.sessionManager.getSessionFile());
      await h.event('session_shutdown');
      await options.setup({ appendMessage: (message) => seeded.push(message) });
      await options.withSession({ sendUserMessage: async (text) => { kickoff = text; } });
      return { cancelled: false };
    },
  };
  await h.event('session_compact', { fromExtension: true, compactionEntry: entry, reason: 'threshold' });
  assert.equal(switched, 0);
  await h.event('agent_settled', { aborted: false });
  await h.event('agent_settled', { aborted: false });
  assert.deepEqual(h.dispatched, [{ content: '/capsule-resume-handoff rollover', options: { expandPromptTemplates: true } }]);
  await h.resume('stale-command', commandCtx);
  assert.equal(switched, 0);
  await h.resume('rollover', commandCtx);
  assert.equal(switched, 1);
  assert.deepEqual(seeded, sdk.convertToLlm(messages));
  assert.match(kickoff, /Preserve all user constraints and permissions/);
  await h.resume('rollover', commandCtx);
  assert.equal(switched, 1);
});

test('handoff leaves the current session on manual compact, abort, save failure, or session change', async (t) => {
  const h = await fixture(t);
  const entry = { type: 'compaction', id: 'rollover', timestamp: new Date().toISOString(), tokensBefore: 300001, summary: 'Pending work', details: { handoff: true } };
  h.ctx.sessionManager.getBranch = () => [entry];
  const compact = (reason) => h.event('session_compact', { fromExtension: true, compactionEntry: entry, reason });
  await compact('manual');
  await h.event('agent_settled', { aborted: false });
  assert.equal(h.dispatched.length, 0);
  await compact('threshold');
  await h.event('agent_settled', { aborted: true });
  await h.event('agent_settled', { aborted: false });
  assert.equal(h.dispatched.length, 0);
  await compact('overflow');
  await h.event('agent_settled', { aborted: false });
  let switched = false;
  await h.resume('rollover', { ...h.ctx, waitForIdle: async () => { h.ctx.sessionManager.getSessionId = () => 'other-session'; }, hasPendingMessages: () => false,
    newSession: async () => { switched = true; } });
  assert.equal(switched, false);
  entry.id = '../invalid';
  await compact('threshold');
  await h.event('agent_settled', { aborted: false });
  assert.equal(h.dispatched.length, 1);
  assert.match(h.notices.at(-1), /Invalid checkpoint ID/);
});

test('queued input and cancelled replacement keep the parent session without retrying', async (t) => {
  const h = await fixture(t);
  const entry = { type: 'compaction', id: 'rollover', timestamp: new Date().toISOString(), tokensBefore: 300001, summary: 'Pending work', details: { handoff: true } };
  h.ctx.sessionManager.getBranch = () => [entry];
  h.ctx.sessionManager.buildSessionProjection = () => ({ messages: [] });
  let queued = true;
  let switches = 0;
  const ctx = { ...h.ctx, waitForIdle: async () => {}, hasPendingMessages: () => queued,
    newSession: async () => { switches++; return { cancelled: true }; } };
  const compact = () => h.event('session_compact', { fromExtension: true, compactionEntry: entry, reason: 'threshold' });
  await compact();
  await h.event('agent_settled', { aborted: false });
  await h.resume('rollover', ctx);
  assert.equal(switches, 0);
  queued = false;
  await compact();
  await h.event('agent_settled', { aborted: false });
  await h.resume('rollover', ctx);
  assert.equal(switches, 1);
  assert.match(h.notices.at(-1), /New handoff session cancelled/);
  await h.event('agent_settled', { aborted: false });
  await h.resume('rollover', ctx);
  assert.equal(switches, 1);
});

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
