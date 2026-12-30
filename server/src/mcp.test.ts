import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMcpStdioEnv } from './mcp.js';

describe('MCP stdio environment isolation', () => {
  const hostEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/tester',
    LANG: 'en_US.UTF-8',
    TMPDIR: '/tmp',
    OPENAI_API_KEY: 'sk-host-secret',
    HERMES_API_KEY: 'hermes-secret',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    DATABASE_URL: 'postgres://user:pass@host/db',
    LMSTUDIO_TOKEN: 'lm-token',
    CUSTOM_TOKEN: 'custom-secret'
  } as NodeJS.ProcessEnv;

  it('passes only the startup allowlist and explicit per-server overrides', () => {
    const env = buildMcpStdioEnv({ CUSTOM_TOKEN: 'mcp-only-token', EXTRA: '1' }, hostEnv);
    assert.equal(env.PATH, '/usr/bin:/bin');
    assert.equal(env.HOME, '/home/tester');
    assert.equal(env.TMPDIR, '/tmp');
    assert.equal(env.CUSTOM_TOKEN, 'mcp-only-token');
    assert.equal(env.EXTRA, '1');
    for (const leaked of ['OPENAI_API_KEY', 'HERMES_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'DATABASE_URL', 'LMSTUDIO_TOKEN']) {
      assert.equal(leaked in env, false, `${leaked} must not leak to MCP servers`);
    }
  });

  it('does not leak anything when no overrides are configured', () => {
    const env = buildMcpStdioEnv(undefined, hostEnv);
    assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'PATH', 'TMPDIR']);
  });
});
