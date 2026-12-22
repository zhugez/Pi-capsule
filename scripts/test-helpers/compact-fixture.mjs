import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const sdkRoot = new URL('../../node_modules/@earendil-works/pi-coding-agent/dist/', import.meta.url);
export const sdk = await import(new URL('index.js', sdkRoot));
export const { loadExtensions } = await import(new URL('core/extensions/loader.js', sdkRoot));

export async function fixture(t) {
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
  let defaultReserve;
  const retry = { enabled: false, maxRetries: 0, baseDelayMs: 1 };
  t.mock.method(sdk.SettingsManager, 'create', () => ({ getCompactionReserveTokens: (model) => (model ? reserve : defaultReserve ?? reserve), getRetrySettings: () => retry }));
  const source = fileURLToPath(new URL('../../agent/extensions/compact-checkpoints.ts', import.meta.url));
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
    setTokens: (next) => { tokens = next; }, setReserve: (next) => { reserve = next; }, setDefaultReserve: (next) => { defaultReserve = next; } };
}
