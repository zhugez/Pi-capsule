import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const target = path.join(root, 'home', '.pi', 'agent');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'agent'), { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  for (const name of ['sync-config.mjs', 'install-invar.mjs', 'install-traceveil.mjs']) {
    fs.copyFileSync(new URL(`../${name}`, import.meta.url), path.join(repo, 'scripts', name));
  }
  fs.cpSync(new URL('../sync-config/', import.meta.url), path.join(repo, 'scripts', 'sync-config'), { recursive: true });
  const put = (dir, name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  put(path.join(repo, 'agent'), 'settings.json', { defaultModel: 'repo', retry: { maxRetries: 3 } });
  put(path.join(repo, 'agent'), 'mcp.json', { mcpServers: { shared: { command: 'repo' } } });
  put(path.join(repo, 'agent'), 'models.json', { providers: { shared: { apiKey: '$KEY', baseUrl: 'https://example.invalid' } } });
  put(target, 'settings.json', { defaultModel: 'local', localOnly: true });
  put(target, 'mcp.json', { mcpServers: { shared: { command: 'local', env: { TOKEN: 'synthetic-secret' } } } });
  put(target, 'models.json', { providers: { shared: { apiKey: 'synthetic-secret' }, localOnly: { apiKey: 'local-secret' } } });
  put(target, 'auth.json', { token: 'untouched-secret' });
  const run = (...args) => spawnSync(process.execPath, [path.join(repo, 'scripts/sync-config.mjs'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), PI_AGENT_DIR: target, PI_TRACEVEIL_INSTALL: '0', npm_lifecycle_event: '', PI_CAPSULE_DELAYED_SYNC: '1' },
  });
  const snapshot = () => Object.fromEntries(fs.readdirSync(target).sort().map(name => [name, fs.readFileSync(path.join(target, name), 'utf8')]));
  const read = name => JSON.parse(fs.readFileSync(path.join(target, name), 'utf8'));
  return { repo, target, run, snapshot, read };
}
