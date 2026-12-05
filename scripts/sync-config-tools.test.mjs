import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fixture } from './test-helpers/sync-config-fixture.mjs';

test('restore and postinstall ensure companion CLIs while dry-run and delayed sync install nothing', t => {
  const f = fixture(t);
  const preview = f.run('--dry-run', '--install-tools');
  assert.equal(preview.status, 0, preview.stderr);
  assert.doesNotMatch(preview.stdout, /Invar:|Traceveil:/);
  assert.equal(f.run().status, 0);
  const home = path.dirname(path.dirname(f.target));
  const binary = path.join(home, '.local', 'bin', 'invar');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const traceveil = path.join(home, '.local', 'bin', 'traceveil');
  fs.writeFileSync(traceveil, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const env = { ...process.env, HOME: home, USERPROFILE: home, PI_AGENT_DIR: f.target,
    INVAR_BIN: binary, PI_INVAR_INSTALL: '', TRACEVEIL_BIN: traceveil, PI_TRACEVEIL_INSTALL: '', npm_lifecycle_event: 'postinstall', PI_CAPSULE_DELAYED_SYNC: '' };
  const installed = spawnSync(process.execPath, [path.join(f.repo, 'scripts', 'sync-config.mjs')], { env, encoding: 'utf8' });
  assert.equal(installed.status, 0, installed.stderr);
  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.match(installed.stdout, /Invar: already installed/);
  } else {
    assert.match(installed.stdout, /Invar: automatic installation supports/);
  }
  const restored = spawnSync(process.execPath, [path.join(f.repo, 'scripts', 'sync-config.mjs'), '--install-tools'], {
    env: { ...env, npm_lifecycle_event: '', PI_CAPSULE_DELAYED_SYNC: '1' }, encoding: 'utf8',
  });
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /Invar:/);
  assert.match(restored.stdout, /Traceveil:/);
  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.match(installed.stdout, /Traceveil: existing executable preserved/);
    const optionalFailure = spawnSync(process.execPath, [path.join(f.repo, 'scripts', 'sync-config.mjs'), '--install-tools'], {
      env: { ...env, TRACEVEIL_BIN: path.join(home, 'missing-traceveil'), npm_lifecycle_event: '', PI_CAPSULE_DELAYED_SYNC: '1' }, encoding: 'utf8',
    });
    assert.equal(optionalFailure.status, 0);
    assert.match(optionalFailure.stderr, /Traceveil was not installed: TRACEVEIL_BIN does not exist/);
  }
  const delayed = spawnSync(process.execPath, [path.join(f.repo, 'scripts', 'sync-config.mjs')], {
    env: { ...env, PI_CAPSULE_DELAYED_SYNC: '1' }, encoding: 'utf8',
  });
  assert.equal(delayed.status, 0);
  assert.doesNotMatch(delayed.stdout, /Invar:|Traceveil:/);
});

test('dry-run, ordinary sync and delayed postinstall never call the Traceveil installer', t => {
  const f = fixture(t);
  const marker = path.join(f.repo, 'traceveil-installer-called');
  fs.writeFileSync(path.join(f.repo, 'scripts', 'install-traceveil.mjs'),
    "import fs from 'node:fs'; export function installTraceveil() { fs.writeFileSync(" + JSON.stringify(marker) + ", 'called'); return 'Traceveil: fixture'; }\n");
  assert.equal(f.run('--dry-run', '--install-tools').status, 0);
  assert.equal(f.run().status, 0);
  const delayed = spawnSync(process.execPath, [path.join(f.repo, 'scripts', 'sync-config.mjs')], {
    env: { ...process.env, HOME: path.dirname(path.dirname(f.target)), PI_AGENT_DIR: f.target, npm_lifecycle_event: 'postinstall', PI_CAPSULE_DELAYED_SYNC: '1', PI_INVAR_INSTALL: '0' },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(delayed.status, 0, delayed.stderr);
  assert.equal(fs.existsSync(marker), false);
});

test('dry-run does not change files', t => {
  const f = fixture(t);
  const before = f.snapshot();
  assert.equal(f.run('--dry-run', '--models').status, 0);
  assert.deepEqual(f.snapshot(), before);
});

for (const side of ['local', 'repo']) {
  for (const name of ['settings.json', 'mcp.json', 'models.json']) {
    for (const invalid of ['{"secret":"do-not-log",', 'null', '[]']) {
      test(`rejects invalid ${side} ${name}: ${invalid} before any writes`, t => {
        const f = fixture(t);
        fs.writeFileSync(path.join(side === 'local' ? f.target : path.join(f.repo, 'agent'), name), invalid);
        const before = f.snapshot();
        const result = f.run('--models');
        assert.notEqual(result.status, 0);
        assert.ok(result.stderr.includes(name));
        assert.ok(!result.stderr.includes('do-not-log'));
        assert.deepEqual(f.snapshot(), before);
      });
    }
  }
}

test('advisor repair is explicit, backed up and repeatable', t => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  const defaults = f.read('advisor.json');
  assert.equal(defaults.executor, 'codex-pool/gpt-6.2-sol');
  assert.equal(defaults.advisor, 'codex-pool/gpt-6.2-astra');
  assert.equal(defaults.advisorToolsEnabled, false);
  for (const raw of ['{"executor":"old","contextMaxChars":123,"advisorFallbackModel":"old"}', '{invalid', '[]']) {
    fs.writeFileSync(path.join(f.target, 'advisor.json'), raw);
    const before = f.snapshot();
    assert.equal(f.run().status, 0);
    assert.equal(f.run('--dry-run', '--repair-advisor').status, 0);
    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.run('--repair-advisor').status, 0);
    const repaired = f.snapshot();
    assert.ok(Object.entries(repaired).some(([k,v]) => k.startsWith('advisor.json.bak-') && v === raw));
    assert.deepEqual(f.read('advisor.json'), raw.includes('contextMaxChars') ? { ...defaults, contextMaxChars: 123 } : defaults);
    assert.equal(f.run('--repair-advisor').status, 0);
    assert.deepEqual(f.snapshot(), repaired);
  }
});
