import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-workspace-test-'));
const dataDir = path.join(tmpRoot, 'data');
const workspaceDir = path.join(tmpRoot, 'space');
const outsideDir = path.join(tmpRoot, 'outside');
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(workspaceDir, { recursive: true });
await fs.mkdir(outsideDir, { recursive: true });
process.env.MARIMO_DATA_DIR = dataDir;

const workspace = await import('./workspace.js');
const toolsModule = await import('./tools.js');

const tools = workspace.getWorkspaceTools(workspaceDir);
const tool = (name: string) => {
  const found = tools.find((entry) => entry.name === name);
  assert.ok(found, `missing tool ${name}`);
  return found;
};
const checkpointOf = (text: string): string => {
  const match = text.match(/\[checkpoint:\s*(cp_[a-z0-9_]+)\]/);
  assert.ok(match, `no checkpoint in: ${text}`);
  return match[1];
};

before(async () => {
  await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'top secret', 'utf8');
  await fs.writeFile(path.join(outsideDir, 'secret-dir.txt'), 'outside dir', 'utf8');
});

after(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('workspace tools wiring', () => {
  it('is opt-in: workspace tools are absent without a workspaceRoot and present with one', () => {
    const without = toolsModule.getBuiltinTools({});
    const withSpace = toolsModule.getBuiltinTools({ workspaceRoot: workspaceDir });
    for (const name of ['list_dir', 'read_file', 'search_files', 'write_file', 'edit_file', 'move_file', 'delete_file']) {
      assert.equal(without.some((entry) => entry.name === name), false, `${name} should be off by default`);
      assert.equal(withSpace.some((entry) => entry.name === name), true, `${name} should be on with a space`);
    }
  });

  it('reports workspace abilities in the capability summary only when those tools exist', () => {
    const readOnly = workspace.getWorkspaceTools(workspaceDir).filter(
      (entry) => entry.name === 'list_dir' || entry.name === 'read_file' || entry.name === 'search_files'
    );
    assert.match(toolsModule.formatCapabilitySummary(readOnly), /workspace/);
    assert.match(toolsModule.formatCapabilitySummary(tools), /undo checkpoints/);
    assert.equal(toolsModule.formatCapabilitySummary([]).includes('workspace'), false);
  });

  it('validates settings folders: rejects relative paths and the filesystem root, creates missing folders', async () => {
    await assert.rejects(() => workspace.prepareWorkspaceRoot('relative/folder'), /absolute path/i);
    const root =
      process.platform === 'win32' ? path.parse(process.cwd()).root : '/';
    await assert.rejects(() => workspace.prepareWorkspaceRoot(root), /filesystem root/i);
    const created = await workspace.prepareWorkspaceRoot(path.join(tmpRoot, 'new-space'));
    const stat = await fs.stat(created);
    assert.equal(stat.isDirectory(), true);
    assert.equal(await workspace.prepareWorkspaceRoot(''), '');
  });
});

describe('workspace confinement', () => {
  it('refuses path traversal, absolute outside paths, symlinks and dangling symlinks', async () => {
    await fs.symlink(path.join(outsideDir, 'secret.txt'), path.join(workspaceDir, 'link-out.txt'));
    await fs.symlink(outsideDir, path.join(workspaceDir, 'link-dir'));
    await fs.symlink(path.join(outsideDir, 'never-created.txt'), path.join(workspaceDir, 'dangling.txt'));

    const attempts: Array<[string, Record<string, unknown>]> = [
      ['read_file', { path: '../outside/secret.txt' }],
      ['read_file', { path: '../../outside/secret.txt' }],
      ['read_file', { path: path.join(outsideDir, 'secret.txt') }],
      ['read_file', { path: 'link-out.txt' }],
      ['read_file', { path: 'link-dir/secret.txt' }],
      ['read_file', { path: 'dangling.txt' }],
      ['list_dir', { path: '..' }],
      ['list_dir', { path: 'link-dir' }],
      ['search_files', { query: 'secret', path: '..' }],
      ['write_file', { path: '../outside/escape.txt', content: 'nope' }],
      ['write_file', { path: 'link-dir/escape.txt', content: 'nope' }],
      ['write_file', { path: 'dangling.txt', content: 'nope' }],
      ['edit_file', { path: '../outside/secret.txt', find: 'top', replace: 'no' }],
      ['delete_file', { path: 'link-out.txt' }],
      ['move_file', { path: 'link-out.txt', to: 'stolen.txt' }]
    ];
    for (const [name, args] of attempts) {
      const result = await tool(name).execute(args);
      assert.match(result, /^Error:/, `${name} ${JSON.stringify(args)} should fail: ${result}`);
      assert.match(result, /outside the agent workspace/i, `${name} should explain confinement: ${result}`);
    }
    assert.equal(await fs.readFile(path.join(outsideDir, 'secret.txt'), 'utf8'), 'top secret');
    await assert.rejects(() => fs.stat(path.join(outsideDir, 'escape.txt')));
    await assert.rejects(() => fs.stat(path.join(workspaceDir, 'stolen.txt')));
  });
});

describe('workspace read/search/write tools', () => {
  let helloCheckpoint = '';

  it('writes a new nested file without confirmation and checkpoints it', async () => {
    const write = tool('write_file');
    assert.equal(await toolsModule.toolNeedsConfirmation(write, { path: 'notes/hello.txt', content: 'x' }), false);
    const result = await write.execute({
      path: 'notes/hello.txt',
      content: ['alpha line', 'beta line', 'gamma line', 'beta again'].join('\n')
    });
    assert.match(result, /^Wrote notes\/hello\.txt/);
    helloCheckpoint = checkpointOf(result);
    assert.equal(await fs.readFile(path.join(workspaceDir, 'notes', 'hello.txt'), 'utf8'), 'alpha line\nbeta line\ngamma line\nbeta again');
  });

  it('requires confirmation for overwriting, editing, moving over a file, and deleting', async () => {
    const write = tool('write_file');
    const edit = tool('edit_file');
    const del = tool('delete_file');
    const move = tool('move_file');
    await fs.writeFile(path.join(workspaceDir, 'dest.txt'), 'existing', 'utf8');
    assert.equal(await toolsModule.toolNeedsConfirmation(write, { path: 'notes/hello.txt', content: 'new' }), true);
    assert.equal(await toolsModule.toolNeedsConfirmation(edit, { path: 'notes/hello.txt', find: 'a', replace: 'b' }), true);
    assert.equal(await toolsModule.toolNeedsConfirmation(del, { path: 'notes/hello.txt' }), true);
    assert.equal(await toolsModule.toolNeedsConfirmation(move, { path: 'notes/hello.txt', to: 'dest.txt' }), true);
    assert.equal(await toolsModule.toolNeedsConfirmation(move, { path: 'notes/hello.txt', to: 'moved.txt' }), false);
  });

  it('lists and reads with line windows and refuses binary files and folders', async () => {
    const listed = await tool('list_dir').execute({ path: '.' });
    assert.match(listed, /dir\s+notes/);
    assert.match(listed, /file\s+dest\.txt/);
    assert.match(listed, /link\s+link-out\.txt/);
    const first = await tool('read_file').execute({ path: 'notes/hello.txt', from: 1, lines: 2 });
    assert.equal(first, '1| alpha line\n2| beta line\n[Showing lines 1-2 of 4. Call read_file again with from=3 to continue.]');
    const next = await tool('read_file').execute({ path: 'notes/hello.txt', from: 3, lines: 2 });
    assert.match(next, /^3\| gamma line\n4\| beta again$/);
    assert.match(await tool('read_file').execute({ path: 'notes' }), /^Error: .*not a file/);
    assert.match(await tool('read_file').execute({ path: 'notes/hello.txt', from: 99 }), /^Error: from=99 is past the end/);
    await fs.writeFile(path.join(workspaceDir, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0]));
    assert.match(await tool('read_file').execute({ path: 'blob.bin' }), /binary file/);
  });

  it('searches names and text with path:line: text results', async () => {
    const result = await tool('search_files').execute({ query: 'beta' });
    assert.match(result, /notes\/hello\.txt:2: beta line/);
    assert.match(result, /notes\/hello\.txt:4: beta again/);
    const byName = await tool('search_files').execute({ query: 'dest' });
    assert.match(byName, /dest\.txt \(file name matches\)/);
    assert.equal(await tool('search_files').execute({ query: 'nothing-here-xyz' }), 'No matches for "nothing-here-xyz".');
  });

  it('edits only a unique match and refuses missing or duplicate matches', async () => {
    const edit = tool('edit_file');
    const missing = await edit.execute({ path: 'notes/hello.txt', find: 'delta', replace: 'x' });
    assert.match(missing, /^Error: .*not found/);
    const duplicate = await edit.execute({ path: 'notes/hello.txt', find: 'beta', replace: 'x' });
    assert.match(duplicate, /^Error: .*more than once/);
    const ok = await edit.execute({ path: 'notes/hello.txt', find: 'gamma line', replace: 'gamma edited' });
    assert.match(ok, /^Updated notes\/hello\.txt/);
    const checkpoint = checkpointOf(ok);
    const edited = await fs.readFile(path.join(workspaceDir, 'notes', 'hello.txt'), 'utf8');
    assert.match(edited, /gamma edited/);
    assert.doesNotMatch(edited, /gamma line/);
    // Undo restores the pre-edit content.
    const undo = await workspace.undoCheckpoint(checkpoint);
    assert.deepEqual(undo.restored, ['notes/hello.txt']);
    const restored = await fs.readFile(path.join(workspaceDir, 'notes', 'hello.txt'), 'utf8');
    assert.match(restored, /gamma line/);
    assert.doesNotMatch(restored, /gamma edited/);
  });

  it('undoes creation, move and deletion from checkpoints', async () => {
    // Undo the creation checkpoint from the first write.
    const createdEarlier = await fs.readFile(path.join(workspaceDir, 'notes', 'hello.txt'), 'utf8');
    assert.match(createdEarlier, /alpha line/);
    await workspace.undoCheckpoint(helloCheckpoint);
    await assert.rejects(() => fs.stat(path.join(workspaceDir, 'notes', 'hello.txt')));

    // Create a fresh file, move it, then undo the move.
    const create = await tool('write_file').execute({ path: 'move-src.txt', content: 'move me\n' });
    checkpointOf(create);
    const move = await tool('move_file').execute({ path: 'move-src.txt', to: 'sub/move-dst.txt' });
    assert.match(move, /^Moved move-src\.txt to sub\/move-dst\.txt/);
    assert.equal(await fs.readFile(path.join(workspaceDir, 'sub', 'move-dst.txt'), 'utf8'), 'move me\n');
    await workspace.undoCheckpoint(checkpointOf(move));
    assert.equal(await fs.readFile(path.join(workspaceDir, 'move-src.txt'), 'utf8'), 'move me\n');
    await assert.rejects(() => fs.stat(path.join(workspaceDir, 'sub', 'move-dst.txt')));

    // Delete then undo restores the original bytes.
    const del = await tool('delete_file').execute({ path: 'move-src.txt' });
    assert.match(del, /^Deleted move-src\.txt/);
    await assert.rejects(() => fs.stat(path.join(workspaceDir, 'move-src.txt')));
    await workspace.undoCheckpoint(checkpointOf(del));
    assert.equal(await fs.readFile(path.join(workspaceDir, 'move-src.txt'), 'utf8'), 'move me\n');
  });

  it('refuses plain delete overwrite on folders and undo when the file changed manually unless forced', async () => {
    const create = await tool('write_file').execute({ path: 'conflict.txt', content: 'agent version\n' });
    assert.match(await tool('delete_file').execute({ path: 'sub' }), /^Error: .*not a folder|^Error: .*one file/);
    await fs.writeFile(path.join(workspaceDir, 'conflict.txt'), 'manual edit\n', 'utf8');
    await assert.rejects(() => workspace.undoCheckpoint(checkpointOf(create)), /Undo blocked: conflict\.txt changed/);
    await workspace.undoCheckpoint(checkpointOf(create), { force: true });
    await assert.rejects(() => fs.stat(path.join(workspaceDir, 'conflict.txt')));
    await assert.rejects(() => workspace.undoCheckpoint(checkpointOf(create)), /already undone/);
    await assert.rejects(() => workspace.undoCheckpoint('cp_missing_000000'), /not found/i);
  });

  it('preserves existing file permissions across write, edit, delete and undo', async (context) => {
    if (process.platform === 'win32') {
      context.skip('POSIX mode bits are not preserved by Windows fs.chmod');
      return;
    }
    const permPath = path.join(workspaceDir, 'perm-test.txt');
    await fs.writeFile(permPath, 'original\n', 'utf8');
    await fs.chmod(permPath, 0o640);
    const write = await tool('write_file').execute({ path: 'perm-test.txt', content: 'updated\n' });
    assert.match(write, /^Wrote perm-test\.txt/);
    assert.equal((await fs.stat(permPath)).mode & 0o777, 0o640);
    const edit = await tool('edit_file').execute({ path: 'perm-test.txt', find: 'updated', replace: 'edited' });
    assert.match(edit, /^Updated perm-test\.txt/);
    assert.equal((await fs.stat(permPath)).mode & 0o777, 0o640);
    const del = await tool('delete_file').execute({ path: 'perm-test.txt' });
    assert.match(del, /^Deleted perm-test\.txt/);
    await workspace.undoCheckpoint(checkpointOf(del));
    assert.equal((await fs.stat(permPath)).mode & 0o777, 0o640);
    assert.equal(await fs.readFile(permPath, 'utf8'), 'edited\n');
  });

  it('lists checkpoints without leaking file contents', async () => {
    const listed = await workspace.listCheckpoints();
    assert.ok(listed.length > 0);
    const serialized = JSON.stringify(listed);
    assert.equal(serialized.includes('dataBase64'), false);
    assert.equal(serialized.includes('move me'), false);
  });

  it('keeps run_command off until shellEnabled, then runs commands in the workspace root', async () => {
    const withoutShell = workspace.getWorkspaceTools(workspaceDir);
    assert.equal(withoutShell.some((entry) => entry.name === 'run_command'), false);
    const withShell = workspace.getWorkspaceTools(workspaceDir, { shellEnabled: true });
    const runCommand = withShell.find((entry) => entry.name === 'run_command');
    assert.ok(runCommand);
    assert.equal(await runCommand.needsApproval?.({ command: 'echo hi' }), true);
    const result = await runCommand.execute({ command: 'node -p "1+1"', timeout_seconds: 20 });
    assert.match(result, /^Exit code: 0/);
    assert.match(result, /2/);
  });

  it('reads workspace AGENTS.md instructions with confinement and truncation', async () => {
    const instructionsDir = path.join(tmpRoot, 'instructions-space');
    await fs.mkdir(instructionsDir, { recursive: true });
    await fs.writeFile(
      path.join(instructionsDir, 'AGENTS.md'),
      '# Project rules\nAlways run the tests before finishing.\n',
      'utf8'
    );
    const text = await workspace.readWorkspaceInstructions(instructionsDir);
    assert.match(text, /Always run the tests before finishing/);

    const truncated = await workspace.readWorkspaceInstructions(instructionsDir, 12);
    assert.match(truncated, /truncated/);
    assert.ok(truncated.length < 40);

    await fs.rm(path.join(instructionsDir, 'AGENTS.md'));
    await fs.symlink(path.join(outsideDir, 'secret.txt'), path.join(instructionsDir, 'AGENTS.md'));
    assert.equal(await workspace.readWorkspaceInstructions(instructionsDir), '');
    await fs.rm(path.join(instructionsDir, 'AGENTS.md'));
    assert.equal(await workspace.readWorkspaceInstructions(instructionsDir), '');
  });
});
