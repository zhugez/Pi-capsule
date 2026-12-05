import path from 'node:path';
import os from 'node:os';
import { TARGET_AGENT_DIR } from './paths.mjs';

export function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

export function deepMerge(target, source) {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (isPlainObject(source[key]) && isPlainObject(target[key])) {
      result[key] = deepMerge(target[key], source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

// A local-path package pointing at Pi's own git checkout (<agent>/git/<host>/<path>) is the same
// package as git:<host>/<path>. Pi never updates local sources, so this keeps developer work.
function localGitCheckoutSource(src) {
  if (!/^(?:[~./]|[A-Za-z]:[\\/])/.test(src)) return undefined;
  const expanded = src === '~' || src.startsWith('~/') ? path.join(os.homedir(), src.slice(1)) : src;
  const rel = path.relative(path.join(TARGET_AGENT_DIR, 'git'), path.resolve(TARGET_AGENT_DIR, expanded));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return 'git:' + rel.split(path.sep).join('/');
}

export function normalizePackageSource(pkg) {
  const src = typeof pkg === 'string' ? pkg : (pkg?.source || '');
  return (localGitCheckoutSource(src) ?? src).replace(/\.git$/, '');
}

function isShotcraftPackage(pkg) {
  const source = (typeof pkg === 'string' ? pkg : pkg?.source ?? '').trim();
  const hasGitPrefix = source.startsWith('git:');
  const url = hasGitPrefix ? source.slice(4).trim() : source;
  let repo;
  if (/^(?:https?|ssh|git):\/\//.test(url)) {
    if (!URL.canParse(url)) return false;
    const parsed = new URL(url);
    if (parsed.hostname !== 'github.com') return false;
    repo = parsed.pathname.slice(1);
  } else if (hasGitPrefix) {
    repo = url.match(/^(?:github\.com\/|github:|git@github\.com:)(.+)$/)?.[1];
  }
  return /^Vincentwei1021\/video-shotcraft(?:\.git)?\/?(?:[@#].+|\/tree\/.+)?$/.test(repo ?? '');
}

function mergePackages(localPackages = [], repoPackages = []) {
  const result = [];
  const seenSources = new Set();
  const capsuleNormalized = normalizePackageSource('git:github.com/zhugez/pi-capsule');
  const configuredCapsuleEntry = 'git:github.com/zhugez/pi-capsule';
  const shotcraft = repoPackages.find((pkg) => pkg?.autoload === false && isShotcraftPackage(pkg));

  // 1. Process local packages first to preserve order and local-only packages
  for (const pkg of localPackages) {
    const norm = normalizePackageSource(pkg);
    if (!norm) continue;

    if (shotcraft && isShotcraftPackage(pkg)) {
      if (seenSources.has(shotcraft.source)) continue;
      result.push(typeof pkg === 'string' ? shotcraft : { ...pkg, source: shotcraft.source, autoload: shotcraft.autoload });
      seenSources.add(shotcraft.source);
    } else if (norm === capsuleNormalized) {
      if (typeof pkg === 'string') {
        result.push(localGitCheckoutSource(pkg) ? pkg : configuredCapsuleEntry);
      } else {
        const defaults = typeof configuredCapsuleEntry === 'string' ? {} : configuredCapsuleEntry;
        const entry = { ...defaults, ...pkg };
        if (entry.skills?.length) entry.skills = [...new Set([...(entry.skills ?? []), ...(defaults.skills ?? [])])];
        result.push(entry);
      }
      seenSources.add(norm);
    } else {
      // Keep local package as-is (including object form)
      result.push(pkg);
      seenSources.add(norm);
    }
  }

  // 2. Add repo packages that are not present locally
  for (const repoPackage of repoPackages) {
    const pkg = shotcraft && isShotcraftPackage(repoPackage) ? shotcraft : repoPackage;
    const norm = normalizePackageSource(pkg);
    if (!norm || seenSources.has(norm)) continue;

    if (norm === capsuleNormalized) {
      result.push(configuredCapsuleEntry);
      seenSources.add(norm);
    } else {
      result.push(pkg);
      seenSources.add(norm);
    }
  }

  // 3. Ensure capsule package is always present
  if (!seenSources.has(capsuleNormalized)) {
    result.push(configuredCapsuleEntry);
    seenSources.add(capsuleNormalized);
  }

  return result;
}

const LEGACY_NPM_COMMANDS = [
  ['pnpm', '--config.lockfile=false', '--config.prefer-frozen-lockfile=false'],
  ['bun'],
].map(command => JSON.stringify(command));

export function mergeSettings(local = {}, repo = {}) {
  // Seed missing defaults while preserving this machine's explicit choices.
  const merged = deepMerge(repo, local);
  // Preserve operational profiles without restoring unrelated repo defaults.
  for (const key of ['retry', 'compaction', 'notices', 'extensionChangelogVersions']) {
    if (local[key] !== undefined) merged[key] = local[key];
  }

  // Seed missing handoff overrides. Keep explicit global and per-model choices intact.
  if (isPlainObject(local.compaction) && !Object.hasOwn(local.compaction, 'reserveTokens') && (local.compaction.modelOverrides === undefined || isPlainObject(local.compaction.modelOverrides))) {
    const modelOverrides = { ...local.compaction.modelOverrides };
    for (const model of ['codex-pool/gpt-6.2-sol', 'cliproxy/gemini-3.8-flash-high', 'xingchiapi/gpt-6.1-sol']) {
      const defaults = repo.compaction?.modelOverrides?.[model];
      if (!Object.hasOwn(modelOverrides, model) && isPlainObject(defaults)) modelOverrides[model] = defaults;
    }
    if (Object.keys(modelOverrides).length) merged.compaction = { ...local.compaction, modelOverrides };
  }

  // Packages exception: union by source identity with local priority
  const localPackages = Array.isArray(local.packages) ? local.packages : [];
  const repoPackages = Array.isArray(repo.packages) ? repo.packages : [];
  merged.packages = mergePackages(localPackages, repoPackages);

  if (Array.isArray(local.skills) && Array.isArray(repo.skills)) {
    merged.skills = [...new Set([...local.skills, ...repo.skills])];
  }

  // The WorkBuddy provider was removed from Pulse; a default pointing at it fails every startup.
  if (merged.defaultProvider === 'workbuddy') {
    for (const key of ['defaultProvider', 'defaultModel', 'defaultThinkingLevel']) {
      if (repo[key] !== undefined) merged[key] = repo[key];
      else delete merged[key];
    }
  }

  // Move machines still on an earlier Capsule default to the repo's npmCommand.
  // A custom npmCommand is a deliberate local choice and stays.
  if (LEGACY_NPM_COMMANDS.includes(JSON.stringify(local.npmCommand)) && repo.npmCommand !== undefined) {
    merged.npmCommand = repo.npmCommand;
  }

  return merged;
}

export function mergeMcp(local = {}, repo = {}) {
  const localServers = local.mcpServers && typeof local.mcpServers === 'object' ? local.mcpServers : {};
  const repoServers = repo.mcpServers && typeof repo.mcpServers === 'object' ? repo.mcpServers : {};

  // Local wins on conflict
  const mergedServers = { ...repoServers, ...localServers };

  const merged = { ...repo, ...local };
  merged.mcpServers = mergedServers;
  return merged;
}

export function mergeModels(local = {}, repo = {}) {
  const localProviders = local.providers && typeof local.providers === 'object' ? local.providers : {};
  const repoProviders = repo.providers && typeof repo.providers === 'object' ? repo.providers : {};

  const mergedProviders = {};

  // An existing catalog owns provider selection; seed repo-only providers only on a fresh install.
  const selected = Object.hasOwn(local, 'providers') ? localProviders : repoProviders;
  for (const [key, provider] of Object.entries(selected)) {
    mergedProviders[key] = deepMerge(repoProviders[key] ?? {}, provider);
  }

  const merged = { ...repo, ...local };
  merged.providers = mergedProviders;
  return merged;
}
