import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ExtensionRunner } from '@earendil-works/pi-coding-agent';
import geminiRules from '../agent/extensions/gemini-rules.ts';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-rules-'));
  const previous = process.env.HOME;
  process.env.HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(os.homedir(), dir);
  const handlers = new Map();
  geminiRules({ on: (name, fn) => handlers.set(name, [fn]) });
  const ctx = { cwd: dir, model: { id: 'gemini-synthetic' } };
  const runner = new ExtensionRunner([{ path: 'synthetic-rules', handlers }], {}, dir, {}, {});
  runner.createContext = () => ctx;
  const errors = [];
  runner.onError(error => errors.push(error));
  let options = { cwd: dir, sections: { unrelated: 'keep this policy' } };
  let tick = 0;
  return {
    dir, ctx, handlers,
    write(name, text) {
      const file = path.join(dir, '.gemini', name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      const time = new Date(1_700_000_000_000 + ++tick * 10_000);
      fs.utimesSync(file, time, time);
    },
    remove: name => fs.rmSync(path.join(dir, '.gemini', name)),
    async start(model = ctx.model.id) {
      ctx.model = { id: model };
      const result = await runner.emitBeforeAgentStart({ prompt: 'synthetic input' }, options);
      options = result.systemPromptOptions;
      assert.deepEqual(errors, []);
      assert.equal(options.sections.unrelated, 'keep this policy');
      return options.sections;
    },
  };
}

test('rules refresh edits, stop injecting removed primary and reload recreated files through SDK', async t => {
  const h = fixture(t);
  h.write('GEMINI.md', 'first primary');
  assert.equal((await h.start()).gemini_rules, 'first primary');
  h.write('GEMINI.md', 'edited primary');
  assert.equal((await h.start()).gemini_rules, 'edited primary');
  h.remove('GEMINI.md');
  assert.equal((await h.start()).gemini_rules, undefined);
  h.write('GEMINI.md', 'recreated primary');
  assert.equal((await h.start()).gemini_rules, 'recreated primary');
});

test('rules remove deleted core without dropping primary and never inject core alone', async t => {
  const h = fixture(t);
  h.write('GEMINI.md', 'primary');
  h.write('references/core.md', 'core baseline');
  assert.match((await h.start()).gemini_rules, /core baseline/);
  h.remove('references/core.md');
  assert.equal((await h.start()).gemini_rules, 'primary');
  h.write('references/core.md', 'new core baseline');
  h.remove('GEMINI.md');
  assert.equal((await h.start()).gemini_rules, undefined);
});

test('rules clear stale sections on empty primary and across model switches', async t => {
  const h = fixture(t);
  h.write('GEMINI.md', 'gemini policy');
  h.write('CLAUDE_OPUS.md', 'claude policy');
  assert.equal((await h.start()).gemini_rules, 'gemini policy');
  assert.equal((await h.start('claude-synthetic')).gemini_rules, 'claude policy');
  h.write('CLAUDE_OPUS.md', '');
  assert.equal((await h.start()).gemini_rules, undefined);
  assert.equal((await h.start('gemini-synthetic')).gemini_rules, 'gemini policy');
  assert.equal((await h.start('other-synthetic')).gemini_rules, undefined);
  assert.equal((await h.start('opus-synthetic')).gemini_rules, undefined);
  h.write('CLAUDE_OPUS.md', 'restored claude policy');
  assert.equal((await h.start()).gemini_rules, 'restored claude policy');
});

test('rules preserve last-good content on read errors but invalidate non-directory core parents', async t => {
  const h = fixture(t);
  h.write('GEMINI.md', 'primary');
  h.write('references/core.md', 'core baseline');
  assert.match((await h.start()).gemini_rules, /core baseline/);
  const references = path.join(h.dir, '.gemini', 'references');
  fs.rmSync(references, { recursive: true });
  fs.writeFileSync(references, 'not a directory');
  assert.equal((await h.start()).gemini_rules, 'primary');
  h.remove('GEMINI.md');
  const primary = path.join(h.dir, '.gemini', 'GEMINI.md');
  fs.mkdirSync(primary);
  assert.equal((await h.start()).gemini_rules, 'primary');
  fs.rmdirSync(primary);
  h.write('GEMINI.md', 'repaired primary');
  assert.equal((await h.start()).gemini_rules, 'repaired primary');
});

test('rules preserve legacy prompt, unrelated sections and structured tail placement', async t => {
  const h = fixture(t);
  h.write('GEMINI.md', 'synthetic policy');
  const result = h.handlers.get('before_agent_start')[0]({ systemPrompt: 'legacy prompt' }, h.ctx);
  assert.ok(result.systemPrompt.startsWith('legacy prompt'));
  assert.ok(result.systemPrompt.endsWith('synthetic policy'));
  const sections = { gemini_rules: 'synthetic policy', unrelated: 'preserved' };
  const event = { messages: [{ role: 'system', sections }] };
  h.handlers.get('context_with_system')[0](event, h.ctx);
  assert.deepEqual(Object.keys(sections), ['unrelated', 'gemini_rules']);
  assert.equal(sections.unrelated, 'preserved');
});
