import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, git } from './test-helpers/scientific-fixture.mjs';

test('recovery preserves an ignored in-scope file generated during frozen evaluation', async t => {
  const f = fixture(t);
  f.put(f.repo, '.gitignore', 'optional.txt\n');
  fs.appendFileSync(path.join(f.repo, 'check.mjs'), "if(x.metric<100)fs.writeFileSync('optional.txt','generated evidence');");
  git(f.repo, 'add', '.'); git(f.repo, 'commit', '-qm', 'ignored generated scope file');
  f.plan.scope.push('optional.txt');
  await f.ready(); await f.propose(); f.change(80);
  const before = f.read();
  await assert.rejects(f.act('evaluate'), /Candidate changed during evaluation/);
  assert.equal(f.read().phase, 'needs_recovery');
  assert.equal(f.read().bestTree, before.bestTree);
  await f.act('recover');
  const recovered = f.read();
  assert.equal(recovered.phase, 'ready');
  assert.equal(recovered.results.length, before.results.length + 1);
  assert.equal(fs.existsSync(path.join(recovered.candidate, 'optional.txt')), false);
  assert.equal(recovered.bestTree, before.bestTree);
  assert.equal(git(recovered.candidate, 'write-tree'), before.bestTree);
  assert.equal(JSON.parse(fs.readFileSync(path.join(recovered.candidate, 'target.json'))).metric, 100);
  const recovery = path.join(recovered.dir, 'recovery');
  const savedPatch = fs.readdirSync(recovery).find(p => p.endsWith('.patch'));
  assert.ok(savedPatch);
  const replay = path.join(f.dir, 'recovery-replay');
  git(f.repo, 'worktree', 'add', '--detach', replay, before.sourceHead);
  git(replay, 'restore', '--source', before.bestTree, '--staged', '--worktree', '--', '.');
  git(replay, 'apply', '--index', path.join(recovery, savedPatch));
  assert.equal(fs.readFileSync(path.join(replay, 'optional.txt'), 'utf8'), 'generated evidence');
  assert.equal(JSON.parse(fs.readFileSync(path.join(replay, 'target.json'))).metric, 80);
  await f.act('recover');
  assert.equal(f.read().results.length, recovered.results.length);
});

test('recovery preserves ignored siblings of literal scope paths and records success only after restoration', async t => {
  const f = fixture(t);
  f.put(f.repo, '.gitignore', 'cache*.txt\n');
  git(f.repo, 'add', '--', '.gitignore'); git(f.repo, 'commit', '-qm', 'ignored recovery inputs');
  f.plan.scope.push('cache[1].txt');
  f.put(f.repo, 'user.txt', 'staged source work\n'); git(f.repo, 'add', '--', 'user.txt');
  const sourceIndex = git(f.repo, 'write-tree');
  await f.ready(); await f.propose(); f.change(80);
  const before = f.read();
  f.put(before.candidate, 'cache[1].txt', 'scoped recovery evidence\n');
  f.put(before.candidate, 'cache1.txt', 'unrelated ignored work\n');
  for (let retry = 0; retry < 2; retry++) {
    let failure;
    try { await f.act('recover'); } catch (error) { failure = error; }
    assert.equal(fs.existsSync(path.join(before.candidate, 'cache1.txt')), true, 'Recovery must preserve unrelated ignored files');
    assert.equal(fs.readFileSync(path.join(before.candidate, 'cache1.txt'), 'utf8'), 'unrelated ignored work\n');
    assert.match(failure?.message ?? '', /Untracked out-of-scope/);
    assert.deepEqual(f.read().results, before.results);
    assert.deepEqual(f.read().hypothesis, before.hypothesis);
    assert.equal(f.read().bestTree, before.bestTree);
    assert.equal(git(f.repo, 'write-tree'), sourceIndex);
    assert.equal(git(before.candidate, 'write-tree'), before.bestTree);
  }
  const recovery = path.join(before.dir, 'recovery');
  const savedPatch = fs.readdirSync(recovery).filter(p => p.endsWith('.patch')).sort()[0];
  assert.ok(savedPatch);
  const replay = path.join(f.dir, 'literal-recovery-replay');
  git(f.repo, 'worktree', 'add', '--detach', replay, before.sourceHead);
  git(replay, 'apply', '--index', path.join(recovery, savedPatch));
  assert.equal(fs.readFileSync(path.join(replay, 'cache[1].txt'), 'utf8'), 'scoped recovery evidence\n');
  assert.equal(fs.existsSync(path.join(replay, 'cache1.txt')), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(replay, 'target.json'))).metric, 80);
  fs.renameSync(path.join(before.candidate, 'cache1.txt'), path.join(f.dir, 'preserved-sibling.txt'));
  await f.act('recover');
  assert.equal(f.read().results.length, before.results.length + 1);
  assert.equal(f.read().results.at(-1).status, 'inconclusive');
  assert.equal(f.read().phase, 'ready');
  await f.act('recover');
  assert.equal(f.read().results.length, before.results.length + 1);
  assert.equal(fs.readFileSync(path.join(f.dir, 'preserved-sibling.txt'), 'utf8'), 'unrelated ignored work\n');
});

test('recovery refuses directories at scope file paths before staging or deleting their contents', async t => {
  const f = fixture(t);
  f.plan.scope.push('optional.txt');
  f.init();
  const before = f.read();
  f.put(before.candidate, 'optional.txt/evidence.txt', 'preserve directory contents\n');
  let failure;
  try { await f.act('recover'); } catch (error) { failure = error; }
  assert.equal(fs.existsSync(path.join(before.candidate, 'optional.txt/evidence.txt')), true, 'Recovery must not delete a directory supplied in place of a scope file');
  assert.equal(fs.readFileSync(path.join(before.candidate, 'optional.txt/evidence.txt'), 'utf8'), 'preserve directory contents\n');
  assert.match(failure?.message ?? '', /Expected a file/);
  assert.deepEqual(f.read().results, before.results);
  assert.equal(git(before.candidate, 'write-tree'), before.bestTree);
});

test('recovery preflights both worktrees before capturing pending candidate changes', async t => {
  for (const arm of ['candidate', 'control']) for (const obstruction of ['directory', 'symlink', 'dangling symlink', 'symlink ancestor', 'file ancestor']) {
    await t.test(arm + ': ' + obstruction, async t => {
      const f = fixture(t);
      f.put(f.repo, 'scope/leaf.txt', 'original scoped input\n');
      git(f.repo, 'add', '.'); git(f.repo, 'commit', '-qm', 'nested scope');
      f.plan.scope.push('scope/leaf.txt', 'pending.txt', 'missing/leaf.txt');
      f.put(f.repo, 'user.txt', 'staged source work\n'); git(f.repo, 'add', 'user.txt');
      await f.ready(); await f.propose(); f.change(80);
      const before = f.read();
      f.put(before.candidate, 'pending.txt', 'pending candidate addition\n');
      const external = path.join(f.dir, 'external');
      f.put(external, 'leaf.txt', 'external contents\n');
      const target = path.join(before[arm], 'scope', 'leaf.txt');
      fs.unlinkSync(target);
      let invalid = target;
      if (obstruction.endsWith('ancestor')) {
        invalid = path.dirname(target); fs.rmdirSync(invalid);
      }
      if (obstruction === 'directory') f.put(invalid, 'evidence.txt', 'directory contents\n');
      else if (obstruction === 'file ancestor') fs.writeFileSync(invalid, 'ancestor contents\n');
      else fs.symlinkSync(obstruction === 'dangling symlink' ? path.join(f.dir, 'absent') : obstruction === 'symlink ancestor' ? external : path.join(external, 'leaf.txt'), invalid);
      const indexes = [f.repo, before.candidate, before.control].map(cwd => {
        const file = path.resolve(cwd, git(cwd, 'rev-parse', '--git-path', 'index'));
        return { file, bytes: fs.readFileSync(file) };
      });
      const invalidContents = () => obstruction === 'directory' ? fs.readFileSync(path.join(invalid, 'evidence.txt'), 'utf8') : obstruction === 'file ancestor' ? fs.readFileSync(invalid, 'utf8') : fs.readlinkSync(invalid);
      const contents = invalidContents();
      for (let retry = 0; retry < 2; retry++) {
        await assert.rejects(f.act('recover'), /Expected a file|Symlink|Missing or inaccessible/);
        for (const index of indexes) assert.deepEqual(fs.readFileSync(index.file), index.bytes);
        for (const cwd of [before.candidate, before.control]) assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'target.json'))).metric, cwd === before.candidate ? 80 : 100);
        assert.equal(fs.readFileSync(path.join(before.candidate, 'pending.txt'), 'utf8'), 'pending candidate addition\n');
        assert.equal(invalidContents(), contents);
        assert.equal(fs.readFileSync(path.join(external, 'leaf.txt'), 'utf8'), 'external contents\n');
        assert.equal(fs.existsSync(path.join(f.dir, 'absent')), false);
        const failed = f.read();
        for (const key of ['results', 'hypothesis', 'pending', 'phase', 'bestTree', 'evaluationTree', 'stopReason']) assert.deepEqual(failed[key], before[key]);
        assert.deepEqual(fs.readdirSync(path.join(before.dir, 'recovery')), []);
      }
      fs.renameSync(invalid, path.join(f.dir, 'preserved-obstruction'));
      await f.act('recover');
      const recovered = f.read();
      assert.equal(recovered.phase, 'ready');
      assert.equal(recovered.results.length, before.results.length + 1);
      assert.equal(recovered.results.at(-1).status, 'inconclusive');
      assert.equal(recovered.hypothesis, undefined);
      assert.equal(recovered.bestTree, before.bestTree);
      for (const cwd of [before.candidate, before.control]) {
        assert.equal(git(cwd, 'write-tree'), before.bestTree);
        assert.equal(fs.readFileSync(path.join(cwd, 'scope/leaf.txt'), 'utf8'), 'original scoped input\n');
      }
      const recovery = path.join(before.dir, 'recovery');
      const savedPatch = fs.readdirSync(recovery).find(p => p.endsWith('.patch'));
      assert.ok(savedPatch);
      const replay = path.join(f.dir, 'replay');
      git(f.repo, 'worktree', 'add', '--detach', replay, before.sourceHead);
      git(replay, 'apply', '--index', path.join(recovery, savedPatch));
      assert.equal(JSON.parse(fs.readFileSync(path.join(replay, 'target.json'))).metric, 80);
      assert.equal(fs.readFileSync(path.join(replay, 'pending.txt'), 'utf8'), 'pending candidate addition\n');
      await f.act('recover');
      assert.equal(f.read().results.length, recovered.results.length);
      assert.deepEqual(fs.readFileSync(indexes[0].file), indexes[0].bytes);
      assert.equal(fs.readFileSync(path.join(external, 'leaf.txt'), 'utf8'), 'external contents\n');
    });
  }
});

test('restore preflights both worktrees again after recovery capture', async t => {
  for (const arm of ['candidate', 'control']) {
    await t.test(arm, async t => {
      const f = fixture(t); f.plan.scope.push('pending.txt');
      await f.ready(); await f.propose(); f.change(80);
      const before = f.read();
      before.evaluationTree = before.bestTree;
      fs.writeFileSync(path.join(before.dir, 'state.json'), JSON.stringify(before));
      f.put(before.candidate, 'pending.txt', 'pending addition\n');
      const rename = fs.renameSync;
      let indexes;
      fs.renameSync = (source, destination) => {
        rename(source, destination);
        if (path.dirname(destination) !== path.join(before.dir, 'recovery') || !destination.endsWith('.patch')) return;
        const target = path.join(before[arm], 'target.json');
        fs.unlinkSync(target); f.put(target, 'evidence.txt', 'late obstruction\n');
        indexes = [before.candidate, before.control].map(cwd => {
          const file = path.resolve(cwd, git(cwd, 'rev-parse', '--git-path', 'index'));
          return { file, bytes: fs.readFileSync(file) };
        });
      };
      try { await assert.rejects(f.act('recover'), /Expected a file/); }
      finally { fs.renameSync = rename; }
      assert.ok(indexes);
      for (const index of indexes) assert.deepEqual(fs.readFileSync(index.file), index.bytes);
      assert.equal(fs.readFileSync(path.join(before[arm], 'target.json/evidence.txt'), 'utf8'), 'late obstruction\n');
      if (arm === 'control') assert.equal(JSON.parse(fs.readFileSync(path.join(before.candidate, 'target.json'))).metric, 80);
      assert.equal(fs.readFileSync(path.join(before.candidate, 'pending.txt'), 'utf8'), 'pending addition\n');
      const failed = f.read();
      for (const key of ['results', 'hypothesis', 'pending', 'phase', 'bestTree', 'evaluationTree', 'stopReason']) assert.deepEqual(failed[key], before[key]);
    });
  }
});

test('accepted deletions tolerate unused scope paths and publish the frozen tree', async t => {
  const f = fixture(t);
  f.put(f.repo, 'obsolete.txt', 'remove this scoped file');
  fs.appendFileSync(path.join(f.repo, 'check.mjs'), "if(x.metric<100)fs.writeFileSync('../evaluated-tree.txt',JSON.parse(fs.readFileSync('../state.json')).evaluationTree);");
  git(f.repo, 'add', '.'); git(f.repo, 'commit', '-qm', 'optional scope');
  f.plan.scope.push('obsolete.txt', 'unused.txt');
  await f.ready(); await f.propose(); f.change(80);
  fs.unlinkSync(path.join(f.read().candidate, 'obsolete.txt'));
  const result = await f.act('evaluate'), state = f.read();
  assert.equal(result.latest.status, 'keep');
  assert.equal(state.bestTree, fs.readFileSync(path.join(state.dir, 'evaluated-tree.txt'), 'utf8'));
  for (const arm of ['candidate', 'control']) {
    assert.equal(fs.existsSync(path.join(state[arm], 'obsolete.txt')), false);
    assert.equal(fs.existsSync(path.join(state[arm], 'unused.txt')), false);
    assert.equal(git(state[arm], 'write-tree'), state.bestTree);
  }
  const replay = path.join(f.dir, 'replay');
  git(f.repo, 'worktree', 'add', '--detach', replay, state.sourceHead);
  git(replay, 'apply', '--index', path.join(state.dir, result.latest.patch));
  assert.equal(git(replay, 'write-tree'), state.bestTree);
  await f.reflect(); await f.propose(); f.change(60);
  assert.equal((await f.act('evaluate')).latest.status, 'keep');
});

test('failed recovery retries preserve pending bookkeeping until restoration succeeds', async t => {
  const f = fixture(t); await f.ready(); await f.propose(); f.change(80);
  f.put(f.read().candidate, 'build-artifact.txt', 'preserve for inspection');
  const before = f.read();
  for (let retry = 0; retry < 2; retry++) {
    await assert.rejects(f.act('recover'), /Untracked out-of-scope/);
    const state = f.read();
    assert.deepEqual(state.results, before.results);
    assert.deepEqual(state.hypothesis, before.hypothesis);
    assert.equal(state.stopReason, before.stopReason);
    assert.equal(fs.readFileSync(path.join(state.candidate, 'build-artifact.txt'), 'utf8'), 'preserve for inspection');
  }
  fs.unlinkSync(path.join(before.candidate, 'build-artifact.txt'));
  await f.act('recover');
  assert.equal(f.read().results.length, before.results.length + 1);
  assert.equal(f.read().results.at(-1).status, 'inconclusive');
  assert.equal(f.read().hypothesis, undefined);
  assert.equal(f.read().phase, 'ready');
  await f.act('recover');
  assert.equal(f.read().results.length, before.results.length + 1);
  await f.propose(); f.change(70);
  assert.equal((await f.act('evaluate')).latest.status, 'keep');
});

test('cancelled commands release locks; recovery reconciles a dead owner and an unacknowledged commit', async t => {
  const f = fixture(t, { commitAccepted: true });
  f.plan.profile = [process.execPath, '-e', 'setInterval(()=>{},1000)']; f.init(); await f.act('baseline');
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 50);
  await assert.rejects(f.act('profile', {}, controller.signal), /cancelled/); clearTimeout(timer);
  assert.equal(fs.existsSync(path.join(f.read().dir, 'operation.lock')), false);
  await f.act('recover');
  const state = f.read();
  state.phase = 'evaluating'; state.hypothesis = { hypothesis: 'Interrupted', prediction: 'Unknown', evidence: 'crash test', expectedImprovement: 0.1 };
  f.change(40); git(state.candidate, 'add', 'target.json'); git(state.candidate, 'commit', '-qm', 'unacknowledged candidate');
  fs.writeFileSync(path.join(state.dir, 'state.json'), JSON.stringify(state));
  fs.writeFileSync(path.join(state.dir, 'operation.lock'), JSON.stringify({ pid: 2147483647 }));
  await assert.rejects(f.act('status'), /locked/);
  await f.act('recover');
  assert.equal(git(state.candidate, 'rev-parse', 'HEAD'), state.bestCommit);
  assert.equal(f.read().results.at(-1).status, 'inconclusive');
  const count = f.read().results.length; await f.act('recover'); assert.equal(f.read().results.length, count);
});
