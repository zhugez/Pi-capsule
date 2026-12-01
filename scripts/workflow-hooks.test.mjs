import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import warmup from '../agent/extensions/auto-warmup.ts';
import nonInteractiveGit from '../agent/extensions/non-interactive-git.ts';
import autoUpdate from '../agent/extensions/auto-update-check.ts';

test('auto-update leaves git checkouts with local commits or changes alone', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-update-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sh = (cwd, ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd }).status, 0, args.join(' '));
  const agent = path.join(root, 'agent');
  const checkout = name => {
    const remote = path.join(root, 'remotes', name);
    fs.mkdirSync(remote, { recursive: true });
    sh(remote, 'init', '-q', '-b', 'main');
    sh(remote, 'commit', '-q', '--allow-empty', '-m', 'init');
    const dir = path.join(agent, 'git', 'example.invalid', 'owner', name);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    sh(root, 'clone', '-q', remote, dir);
    return dir;
  };
  fs.mkdirSync(path.join(checkout('clean'), 'node_modules'));
  fs.writeFileSync(path.join(agent, 'git', 'example.invalid', 'owner', 'clean', 'node_modules', 'dependency.js'), '');
  sh(checkout('ahead'), 'commit', '-q', '--allow-empty', '-m', 'local work');
  fs.writeFileSync(path.join(checkout('dirty'), 'notes.txt'), 'uncommitted');
  fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ packages: [
    'npm:example-package', 'git:example.invalid/owner/clean', { source: 'git:example.invalid/owner/ahead' }, 'https://example.invalid/owner/dirty.git',
  ] }));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'calls.jsonl');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'pi'), `#!/bin/sh\n${JSON.stringify(process.execPath)} -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' ${JSON.stringify(log)} "$@"\n`, { mode: 0o700 });
  const saved = { PATH: process.env.PATH, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PI_AUTO_UPDATE_EXTENSIONS: process.env.PI_AUTO_UPDATE_EXTENSIONS };
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  process.env.PATH = bin + path.delimiter + process.env.PATH;
  process.env.PI_CODING_AGENT_DIR = agent;
  delete process.env.PI_AUTO_UPDATE_EXTENSIONS;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const handlers = new Map();
  autoUpdate({ on: (name, handler) => handlers.set(name, handler) });
  handlers.get('session_start')({ reason: 'startup' }, { mode: 'tui' });
  t.mock.timers.tick(15_000);
  handlers.get('session_shutdown')();
  t.mock.timers.reset();
  const deadline = Date.now() + 10_000;
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  while (calls().length < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  await new Promise(resolve => setTimeout(resolve, 200));
  // Pi's git update runs reset --hard and clean -fdx, which would delete the local work.
  assert.deepEqual(calls(), [['update', 'npm:example-package'], ['update', 'git:example.invalid/owner/clean']]);
});

// Run like Pi's bash tool: detached, no stdin. Kill the whole group on timeout.
function runDetached(command, args, options, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(command, args, { ...options, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.platform === 'win32' ? child.kill() : process.kill(-child.pid, 'SIGKILL'); } catch {}
    }, timeoutMs);
    child.on('close', code => { clearTimeout(timer); resolve({ code, output, timedOut }); });
  });
}

test('git commands that would open an editor finish in an agent shell', async t => {
  const saved = { GIT_EDITOR: process.env.GIT_EDITOR, GIT_SEQUENCE_EDITOR: process.env.GIT_SEQUENCE_EDITOR };
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  nonInteractiveGit();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = ['-c', 'core.hooksPath=' + path.join(dir, 'no-hooks'), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
  fs.writeFileSync(path.join(dir, 'f'), 'x');
  assert.equal(spawnSync('git', ['add', 'f'], { cwd: dir }).status, 0);
  // An editor that never exits stands in for vim waiting on a terminal that does not exist.
  const env = { ...process.env, EDITOR: `"${process.execPath}" -e "setInterval(() => {}, 1000)"` };
  delete env.VISUAL;
  const result = await runDetached('git', [...git, 'commit'], { cwd: dir, env }, 10_000);
  assert.equal(result.timedOut, false, 'git commit waited on the editor');
  assert.notEqual(result.code, 0);
  assert.match(result.output, /empty commit message/i);
});

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const handlers = new Map();
  const sent = [];
  const entries = [];
  const ctx = { mode: 'tui', sessionManager: { getBranch: () => entries }, isIdle: () => true, hasPendingMessages: () => false };
  warmup({ on: (name, handler) => handlers.set(name, handler), sendUserMessage: text => sent.push(text) });
  const previous = process.env.PI_AUTO_WARMUP;
  delete process.env.PI_AUTO_WARMUP;
  t.after(() => { if (previous === undefined) delete process.env.PI_AUTO_WARMUP; else process.env.PI_AUTO_WARMUP = previous; });
  return { ctx, entries, sent, fire: (name, event = {}) => handlers.get(name)(event, ctx) };
}

test('warmup does not add a model turn after user work finishes during its delay', t => {
  const h = fixture(t);
  h.fire('session_start', { reason: 'startup' });
  h.entries.push({ type: 'message', message: { role: 'user', content: 'Fix the bug' } });
  h.entries.push({ type: 'message', message: { role: 'assistant', content: 'Done' } });
  t.mock.timers.tick(400);
  assert.deepEqual(h.sent, []);
});

test('warmup still primes an empty idle TUI once and cancels on shutdown', t => {
  const h = fixture(t);
  h.fire('session_start', { reason: 'startup' });
  t.mock.timers.tick(400);
  assert.equal(h.sent.length, 1);
  h.fire('session_start', { reason: 'new' });
  h.fire('session_shutdown');
  t.mock.timers.tick(400);
  assert.equal(h.sent.length, 1);
});

test('warmup follows branch replacement and ignores invalidated contexts', t => {
  const h = fixture(t);
  h.fire('session_start', { reason: 'startup' });
  h.ctx.sessionManager.getBranch = () => [{ type: 'message' }];
  t.mock.timers.tick(400);
  assert.deepEqual(h.sent, []);

  h.ctx.sessionManager.getBranch = () => [];
  h.fire('session_start', { reason: 'new' });
  h.ctx.sessionManager.getBranch = () => { throw new Error('stale after session replacement'); };
  t.mock.timers.tick(400);
  assert.deepEqual(h.sent, []);

  h.ctx.sessionManager.getBranch = () => [];
  h.fire('session_start', { reason: 'new' });
  h.fire('session_start', { reason: 'new' });
  t.mock.timers.tick(400);
  assert.equal(h.sent.length, 1);
});

test('warmup respects activity, queued input, restored sessions and non-TUI modes', t => {
  const h = fixture(t);
  for (const overrides of [{ isIdle: () => false }, { hasPendingMessages: () => true }, { mode: 'rpc' }]) {
    const old = { ...h.ctx };
    Object.assign(h.ctx, overrides);
    h.fire('session_start', { reason: 'new' });
    t.mock.timers.tick(400);
    Object.assign(h.ctx, old);
  }
  h.fire('session_start', { reason: 'resume' });
  t.mock.timers.tick(400);
  assert.deepEqual(h.sent, []);
});
