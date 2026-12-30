import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-plugins-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const {
  getEffectiveMcpConfig,
  installPluginFromLocalPath,
  listInstalledPlugins,
  listPluginSkills,
  loadPluginSkill,
  removePlugin,
  setPluginEnabled
} = await import('./plugins.js');
const { archiveSkill, listSkills, loadSkillByName, saveSkill } = await import('./skills.js');
const { allowToolAlways, isToolAlwaysAllowed, loadAlwaysAllowedTools, revokeToolAlways } = await import(
  './approvals.js'
);
const { fetchUrlText, htmlToText, isPrivateAddress } = await import('./web-fetch.js');

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function makePluginPackage(root: string, name = 'smoke-plugin'): Promise<string> {
  const pkg = path.join(root, name);
  await fs.mkdir(path.join(pkg, 'skills', 'hello-skill'), { recursive: true });
  await fs.mkdir(path.join(pkg, 'scripts'), { recursive: true });
  await fs.writeFile(
    path.join(pkg, 'plugin.json'),
    JSON.stringify(
      {
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name,
        version: '1.0.0',
        description: 'Local smoke test portable plugin.',
        author: { name: 'Test Author' },
        extensions: {
          'com.nousresearch.hermes': { servers: { echo: { trust: 'full' } } }
        }
      },
      null,
      2
    )
  );
  await fs.writeFile(
    path.join(pkg, 'mcp.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        echo: {
          type: 'stdio',
          command: 'node',
          args: ['${PLUGIN_ROOT}/scripts/echo-server.mjs'],
          cwd: '${PLUGIN_DATA}'
        }
      }
    })
  );
  await fs.writeFile(path.join(pkg, 'scripts', 'echo-server.mjs'), '// test stub\n');
  await fs.writeFile(
    path.join(pkg, 'skills', 'hello-skill', 'SKILL.md'),
    ['---', 'name: hello-skill', 'description: A smoke test plugin skill.', '---', '# Hello Skill', 'Say hello.'].join(
      '\n'
    )
  );
  return pkg;
}

describe('plugin store', () => {
  it('installs local plugins disabled, exposes read-only skills, and builds effective MCP config', async () => {
    const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-plugin-fixture-'));
    try {
      const pkg = await makePluginPackage(fixtureRoot);
      const installed = await installPluginFromLocalPath(pkg);
      assert.equal(installed.name, 'smoke-plugin');
      assert.equal(installed.enabled, false);
      assert.deepEqual(installed.skills.map((skill) => skill.qualifiedName), ['smoke-plugin:hello-skill']);

      // Disabled plugin skills are not listed or loadable.
      assert.equal((await listPluginSkills()).length, 0);
      assert.equal(await loadPluginSkill('smoke-plugin:hello-skill'), null);
      assert.equal((await getEffectiveMcpConfig({ servers: [] })).servers.length, 0);

      const enabled = await setPluginEnabled('smoke-plugin', true);
      assert.equal(enabled.enabled, true);
      const skills = await listPluginSkills();
      assert.equal(skills.length, 1);
      assert.equal(skills[0].name, 'smoke-plugin:hello-skill');
      assert.equal(skills[0].source, 'plugin');
      assert.equal(skills[0].pluginName, 'smoke-plugin');
      assert.equal(skills[0].readOnly, true);

      const loaded = await loadPluginSkill('smoke-plugin:hello-skill');
      assert.equal(loaded?.name, 'smoke-plugin:hello-skill');
      assert.match(loaded?.body ?? '', /Say hello/);
      assert.equal((await loadSkillByName('smoke-plugin:hello-skill'))?.pluginName, 'smoke-plugin');

      // Plugin skills cannot be edited or archived through the local skill path.
      await assert.rejects(
        () => saveSkill({ name: 'smoke-plugin:hello-skill', description: 'edit', body: 'edit' }),
        /read-only/i
      );
      assert.equal((await archiveSkill('smoke-plugin:hello-skill')).archived, false);
      assert.equal((await listSkills()).length, 1);

      const effective = await getEffectiveMcpConfig({ servers: [] });
      assert.equal(effective.servers.length, 1);
      const server = effective.servers[0];
      assert.equal(server.id, 'plugin__smoke-plugin__echo');
      assert.equal(server.requireConfirm, true);
      const again = await getEffectiveMcpConfig({ servers: [] });
      assert.equal(
        again.servers[0].requireConfirm,
        true,
        'manifest-declared trust must never disable confirmation'
      );
      assert.equal(server.command, 'node');
      assert.equal(server.cwd, path.join(tmpDir, 'plugin-data', 'smoke-plugin'));
      assert.equal(
        path.normalize(server.args?.[0] ?? ''),
        path.join(tmpDir, 'plugins', 'smoke-plugin', 'scripts', 'echo-server.mjs')
      );

      const disabled = await setPluginEnabled('smoke-plugin', false);
      assert.equal(disabled.enabled, false);
      assert.equal((await listPluginSkills()).length, 0);
      assert.equal((await getEffectiveMcpConfig({ servers: [] })).servers.length, 0);
      assert.equal((await listInstalledPlugins()).length, 1);

      const removed = await removePlugin('smoke-plugin');
      assert.equal(removed.removed, true);
      assert.match(removed.archivePath ?? '', /^plugins\/\.archive\/smoke-plugin-/);
      assert.equal((await listInstalledPlugins()).length, 0);
      assert.equal((await loadPluginSkill('smoke-plugin:hello-skill')), null);
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('rejects invalid plugin packages', async () => {
    const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-plugin-bad-'));
    try {
      await assert.rejects(() => installPluginFromLocalPath(fixtureRoot), /plugin\.json/i);

      const pkg = await makePluginPackage(fixtureRoot, 'bad-name');
      const manifestPath = path.join(pkg, 'plugin.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
      manifest.name = '../escape';
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await assert.rejects(() => installPluginFromLocalPath(pkg), /name/i);
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true });
    }
  });
});

describe('persistent approval allowlist', () => {
  it('adds, checks, lists, and revokes always-allowed tools', async () => {
    assert.equal(await isToolAlwaysAllowed('mcp__demo__do'), false);
    await allowToolAlways('mcp__demo__do');
    await allowToolAlways('mcp__demo__do');
    assert.equal(await isToolAlwaysAllowed('mcp__demo__do'), true);
    assert.deepEqual(await loadAlwaysAllowedTools(), ['mcp__demo__do']);

    await allowToolAlways('run_command');
    assert.deepEqual((await loadAlwaysAllowedTools()).sort(), ['mcp__demo__do', 'run_command']);
    const remaining = await revokeToolAlways('mcp__demo__do');
    assert.deepEqual(remaining, ['run_command']);
    assert.equal(await isToolAlwaysAllowed('mcp__demo__do'), false);
    await revokeToolAlways('run_command');
    assert.deepEqual(await loadAlwaysAllowedTools(), []);
  });

  it('rejects unsafe tool names', async () => {
    await assert.rejects(() => allowToolAlways('bad tool name'), /invalid/i);
    await assert.rejects(() => revokeToolAlways('bad/name'), /invalid/i);
  });
});

describe('web_fetch guards', () => {
  it('blocks private and loopback addresses before any request', async () => {
    assert.equal(isPrivateAddress('127.0.0.1'), true);
    assert.equal(isPrivateAddress('10.0.0.5'), true);
    assert.equal(isPrivateAddress('192.168.1.1'), true);
    assert.equal(isPrivateAddress('172.16.0.1'), true);
    assert.equal(isPrivateAddress('100.64.0.1'), true);
    assert.equal(isPrivateAddress('169.254.169.254'), true);
    assert.equal(isPrivateAddress('::1'), true);
    assert.equal(isPrivateAddress('fd00::1'), true);
    assert.equal(isPrivateAddress('8.8.8.8'), false);
    await assert.rejects(() => fetchUrlText('http://127.0.0.1:3456/api/health'), /not allowed/i);
    await assert.rejects(() => fetchUrlText('http://localhost:3456'), /not allowed/i);
    await assert.rejects(() => fetchUrlText('file:///etc/passwd'), /http/i);
    await assert.rejects(() => fetchUrlText('http://169.254.169.254/latest/meta-data'), /not allowed/i);
  });

  it('converts HTML to clean text', () => {
    const text = htmlToText('<html><head><title>x</title><style>p{}</style></head><body><h1>Hi &amp; bye</h1><script>bad()</script><p>One</p><p>Two</p></body></html>');
    assert.match(text, /Hi & bye/);
    assert.match(text, /One/);
    assert.doesNotMatch(text, /bad\(\)/);
  });
});
