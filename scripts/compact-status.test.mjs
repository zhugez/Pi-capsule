import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, sdk } from './test-helpers/compact-fixture.mjs';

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

test('packaged settings compact every 1M claude-cli model at the same point', () => {
  const { modelOverrides } = JSON.parse(fs.readFileSync(new URL('../agent/settings.json', import.meta.url), 'utf8')).compaction;
  for (const id of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5-6'])
    assert.equal(modelOverrides[`claude-cli/${id}`]?.reserveTokens, 419_430, id);
});

test('claude-cli models show and use the threshold set for that model', async (t) => {
  const h = await fixture(t);
  h.ctx.model = { ...h.ctx.model, provider: 'claude-cli', id: 'claude-opus-5-6' };
  h.setReserve(419_430);
  h.event('turn_end');
  assert.equal(h.status(), undefined, 'no badge without an override for the model');
  h.setDefaultReserve(16_384);
  h.event('turn_end');
  assert.equal(h.status(), '○ 󰘨 compact: @58.1% · ~434.5k left');
  const skill = path.join(h.dir, 'skills', 'handoff', 'SKILL.md');
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, 'Preserve the unfinished task.');
  h.ctx.modelRegistry = { streamSimple: () => ({ result: async () => ({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Saved handoff' }],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) }) };
  const compact = (reserveTokens) => h.event('session_before_compact', { signal: new AbortController().signal, preparation: {
    settings: { reserveTokens }, firstKeptEntryId: 'kept', tokensBefore: 580_571, turnPrefixMessages: [],
    messagesToSummarize: [{ role: 'user', content: 'Task', timestamp: 1 }], fileOps: { read: new Set(), written: new Set(), edited: new Set() } } });
  assert.equal((await compact(419_430)).compaction.details.handoff, true);
  h.setReserve(16_384);
  assert.equal(await compact(16_384), undefined);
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
