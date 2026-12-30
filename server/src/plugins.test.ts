import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-plugins-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const { DEFAULT_SETTINGS } = await import('./config.js');
type AppSettings = import('./config.js').AppSettings;
const { PluginRegistry, validatePluginManifest } = await import('./plugins/registry.js');
type OmniBackendPlugin = import('./plugins/types.js').OmniBackendPlugin;

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function fakeBackend(id: string): OmniBackendPlugin {
  return {
    id,
    displayName: `Fake ${id}`,
    version: '1.0.0',
    kind: 'backend',
    capabilities: {
      textTurns: true,
      duplexAudio: false,
      visionDuplex: false,
      functionCalling: 'none',
      modelTts: false,
      refAudioVoice: false,
      inputAudio: { format: 'float32', sampleRate: 16000 },
      outputAudioSampleRate: 24000,
      maxContextTokens: 4096
    },
    resolveWsUrl: () => `ws://127.0.0.1:9/${id}`,
    resolveHttpBase: () => 'http://127.0.0.1:9',
    buildSessionInit: () => ({})
  };
}

describe('plugin manifest validation', () => {
  it('accepts a well-formed manifest and rejects broken ones', () => {
    const ok = validatePluginManifest({
      id: 'echo-backend',
      kind: 'backend',
      version: '1.0.0',
      entry: 'index.mjs',
      marimoApi: 1
    });
    assert.equal(ok.id, 'echo-backend');
    assert.equal(ok.marimoApi, 1);

    assert.throws(() => validatePluginManifest(null));
    assert.throws(() => validatePluginManifest({ id: 'bad id!', kind: 'backend', version: '1', entry: 'x.mjs', marimoApi: 1 }));
    assert.throws(() => validatePluginManifest({ id: 'x', kind: 'widget', version: '1', entry: 'x.mjs', marimoApi: 1 }));
    assert.throws(() => validatePluginManifest({ id: 'x', kind: 'backend', version: '1', entry: 'x.mjs', marimoApi: 99 }));
    assert.throws(() => validatePluginManifest({ id: 'x', kind: 'backend', version: '1', entry: '', marimoApi: 1 }));
  });
});

describe('PluginRegistry', () => {
  it('registers plugins, rejects duplicates, and resolves the active backend', () => {
    const registry = new PluginRegistry();
    registry.register(fakeBackend('alpha'), { builtin: true });
    registry.register(fakeBackend('beta'));
    assert.throws(() => registry.register(fakeBackend('alpha')), /already registered/);
    assert.equal(registry.backends().length, 2);
    assert.equal(registry.isBuiltin('alpha'), true);
    assert.equal(registry.isBuiltin('beta'), false);

    // No explicit selection: first enabled backend wins.
    assert.equal(registry.getActiveBackend()?.id, 'alpha');

    registry.setState({ activeBackend: 'beta', disabled: [] });
    assert.equal(registry.getActiveBackend()?.id, 'beta');

    // A disabled selection falls back to the next enabled backend.
    registry.setState({ activeBackend: 'beta', disabled: ['beta'] });
    assert.equal(registry.getActiveBackend()?.id, 'alpha');
    assert.equal(registry.isEnabled('beta'), false);

    const described = registry.describe();
    assert.equal(described.find((p) => p.id === 'alpha')?.active, true);
    assert.equal(described.find((p) => p.id === 'beta')?.enabled, false);
    assert.ok(described.find((p) => p.id === 'alpha')?.capabilities);
  });

  it('builds per-plugin contexts with sanitized settings slices', () => {
    const registry = new PluginRegistry();
    const backend = fakeBackend('alpha');
    backend.sanitizeSettings = (raw) => ({ port: typeof raw.port === 'number' ? raw.port : 1234 });
    registry.register(backend);

    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      plugins: { alpha: { port: 'not-a-number', extra: true } }
    };
    const ctx = registry.contextFor(backend, settings, 'http://127.0.0.1:19096');
    assert.equal(ctx.pluginSettings.port, 1234);
    assert.equal('extra' in ctx.pluginSettings, false);
    assert.equal(ctx.managedEngineUrl, 'http://127.0.0.1:19096');
    assert.equal(ctx.settings, settings);
  });

  it('loads external plugins from disk and skips broken ones', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-ext-plugins-'));
    try {
      const goodDir = path.join(root, 'ext-tools');
      await fs.mkdir(goodDir, { recursive: true });
      await fs.writeFile(
        path.join(goodDir, 'plugin.json'),
        JSON.stringify({ id: 'ext-tools', kind: 'tools', version: '1.0.0', entry: 'index.mjs', marimoApi: 1 })
      );
      await fs.writeFile(
        path.join(goodDir, 'index.mjs'),
        `export default { id: 'ext-tools', displayName: 'External Tools', version: '1.0.0', kind: 'tools', tools: () => [] };\n`
      );

      const badJsonDir = path.join(root, 'bad-json');
      await fs.mkdir(badJsonDir, { recursive: true });
      await fs.writeFile(path.join(badJsonDir, 'plugin.json'), '{ not json');

      const mismatchDir = path.join(root, 'mismatch');
      await fs.mkdir(mismatchDir, { recursive: true });
      await fs.writeFile(
        path.join(mismatchDir, 'plugin.json'),
        JSON.stringify({ id: 'mismatch', kind: 'tools', version: '1.0.0', entry: 'index.mjs', marimoApi: 1 })
      );
      await fs.writeFile(
        path.join(mismatchDir, 'index.mjs'),
        `export default { id: 'someone-else', displayName: 'Nope', version: '1.0.0', kind: 'tools' };\n`
      );

      const registry = new PluginRegistry();
      const result = await registry.loadExternalPlugins(root);
      assert.deepEqual(result.loaded, ['ext-tools']);
      assert.equal(result.errors.length, 2);
      assert.equal(registry.get('ext-tools')?.kind, 'tools');

      // Missing directory is not an error.
      const empty = await registry.loadExternalPlugins(path.join(root, 'does-not-exist'));
      assert.deepEqual(empty, { loaded: [], errors: [] });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('echo-backend example plugin', () => {
  it('loads through the external loader and answers a real text turn through the bridge', async () => {
    const examplesDir = new URL('../../plugins/examples', import.meta.url).pathname;
    const registry = new PluginRegistry();
    const loadResult = await registry.loadExternalPlugins(examplesDir);
    assert.deepEqual(loadResult.errors, []);
    assert.ok(loadResult.loaded.includes('echo-backend'));

    const echoServerUrl = new URL(
      '../../plugins/examples/echo-backend/echo-server.mjs',
      import.meta.url
    ).href;
    const { createEchoServer } = (await import(echoServerUrl)) as {
      createEchoServer: () => {
        listen: (port?: number) => Promise<number>;
        close: () => Promise<void>;
      };
    };
    const echo = createEchoServer();
    const port = await echo.listen();
    try {
      const { OmniBridgeManager } = await import('./omni-bridge.js');
      const { McpManager } = await import('./mcp.js');
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        plugins: { 'echo-backend': { url: `ws://127.0.0.1:${port}` } }
      };
      registry.setState({ activeBackend: 'echo-backend', disabled: [] });
      const bridge = new OmniBridgeManager({
        loadSettings: async () => settings,
        loadMcpConfig: async () => ({ servers: [] }),
        mcpManager: new McpManager(),
        getManagedEngineUrl: () => null,
        pluginRegistry: registry
      });
      const reply = await bridge.runTextTurn(
        [{ role: 'user', content: 'ping from the smoke test' }],
        { systemPrompt: 'You are an echo.' }
      );
      assert.equal(reply, 'ping from the smoke test');
    } finally {
      await echo.close();
    }
  });
});
