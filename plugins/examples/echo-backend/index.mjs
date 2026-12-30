// Echo Backend — the example backend plugin from PLUGINS.md.
//
// A minimal OmniBackendPlugin: text turns only, no audio, no video, no
// tools. It talks to the tiny echo server in echo-server.mjs, which answers
// every text turn by echoing the user's words back. Use it to smoke-test
// the plugin path end to end, and as the starting point for a real backend.
//
// Settings (settings.plugins.echo-backend):
//   url — ws:// URL of the echo server (default ws://127.0.0.1:19097)

const DEFAULT_URL = 'ws://127.0.0.1:19097';

function baseUrl(ctx) {
  const slice = (ctx && ctx.pluginSettings) || {};
  const raw = typeof slice.url === 'string' && slice.url.trim() ? slice.url.trim() : DEFAULT_URL;
  return raw.replace(/\/+$/, '');
}

export default {
  id: 'echo-backend',
  displayName: 'Echo Backend (example)',
  version: '1.0.0',
  kind: 'backend',
  modelId: 'echo-1',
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
  resolveWsUrl: (ctx) => baseUrl(ctx),
  resolveHttpBase: (ctx) =>
    baseUrl(ctx).replace(/^ws:/, 'http:').replace(/^wss:/, 'https:'),
  buildSessionInit: (_ctx, init) => ({
    mode: 'turn_based',
    use_tts: false,
    system_prompt: init.systemPrompt
  }),
  buildTextTurnInit: (_ctx, init) => ({
    mode: 'turn_based',
    use_tts: false,
    system_prompt: init.systemPrompt
  }),
  sanitizeSettings: (raw) => {
    const out = {};
    if (raw && typeof raw.url === 'string' && raw.url.trim()) {
      out.url = raw.url.trim();
    }
    return out;
  }
};
