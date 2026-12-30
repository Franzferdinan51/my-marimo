import {
  MAX_OMNI_CONTEXT_TOKENS,
  MIN_OMNI_CONTEXT_TOKENS,
  normalizeEndpoint,
  type AppSettings,
  type RuntimeMode
} from '../../config.js';
import { toOpenAiTools, type UnifiedTool } from '../../tools.js';
import type {
  BackendPluginContext,
  ManagedRuntimeHooks,
  OmniBackendPlugin,
  SessionInitContext
} from '../types.js';

export const MINICPM_PLUGIN_ID = 'minicpm-o-5_5';
export const MINICPM_MODEL_ID = 'MiniCPM-o-5.5';

const VOICE_KEYS = new Set([
  'voice',
  'ref_audio',
  'ref_audio_path',
  'ref_audio_base64',
  'prompt_wav_path',
  'tts_ref',
  'tts_ref_audio',
  'tts_ref_audio_base64',
  'tts_ref_audio_path'
]);
const FC_FORBIDDEN_LEGACY_KEYS = new Set([
  'system_prompt',
  'instructions',
  'tools',
  'use_tts',
  ...VOICE_KEYS
]);
const FC_UPSTREAM_TYPES = new Set([
  'tool_result',
  'tool_result.delta',
  'tool_result.done',
  'standalone_event'
]);

export function resolveBackendWsUrl(settings: AppSettings, managedEngineUrl?: string | null): string {
  if (settings.runtimeMode === 'external-gateway') {
    const raw = normalizeEndpoint(settings.omniGatewayUrl);
    if (!raw) throw new Error('Omni gateway URL is not configured.');
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
    if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
    return parsed.toString();
  }

  const engineBase =
    settings.runtimeMode === 'managed' && managedEngineUrl
      ? normalizeEndpoint(managedEngineUrl)
      : normalizeEndpoint(settings.omniEngineUrl);
  if (!engineBase) throw new Error('Omni engine URL is not configured.');
  const parsed = new URL(engineBase);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const nextPath = cleanPath.endsWith('/backend') ? cleanPath : `${cleanPath}/backend`;
  parsed.pathname = nextPath.replace(/\/{2,}/g, '/');
  parsed.search = '';
  return parsed.toString();
}

export function resolveBackendHttpBase(settings: AppSettings, managedEngineUrl?: string | null): string {
  if (settings.runtimeMode === 'external-gateway') {
    const raw = normalizeEndpoint(settings.omniGatewayUrl);
    if (!raw) return '';
    const parsed = new URL(raw);
    if (parsed.protocol === 'ws:') parsed.protocol = 'http:';
    if (parsed.protocol === 'wss:') parsed.protocol = 'https:';
    parsed.pathname = parsed.pathname.replace(/\/v1\/realtime\/?$/, '');
    parsed.search = '';
    return parsed.toString().replace(/\/+$/, '');
  }

  const base =
    settings.runtimeMode === 'managed' && managedEngineUrl
      ? normalizeEndpoint(managedEngineUrl)
      : normalizeEndpoint(settings.omniEngineUrl);
  return base.replace(/\/backend\/?$/, '');
}

export function buildNormalizedSessionInit(options: {
  rawPayload?: Record<string, unknown>;
  systemPrompt: string;
  modality: 'audio' | 'omni';
  fcEnabled: boolean;
  tools?: UnifiedTool[];
  generateAudio?: boolean;
  refAudioBase64?: string;
}): Record<string, unknown> {
  const base: Record<string, unknown> = options.rawPayload ? { ...options.rawPayload } : {};
  delete base.session_id;
  for (const key of Object.keys(base)) {
    if (VOICE_KEYS.has(key) || key.startsWith('ref_audio')) {
      delete base[key];
    }
  }

  base.mode = 'full_duplex';
  base.input_mode = options.modality;

  if (options.fcEnabled) {
    for (const key of Object.keys(base)) {
      if (FC_FORBIDDEN_LEGACY_KEYS.has(key) || key.startsWith('ref_audio')) {
        delete base[key];
      }
    }
    base.fc_duplex = true;
    base.generate_audio = options.generateAudio ?? true;
    if (options.refAudioBase64) {
      base.tts_prompt_audio = {
        source: 'base64',
        format: 'wav',
        data: options.refAudioBase64
      };
    }
    const openAiTools = options.tools && options.tools.length > 0 ? toOpenAiTools(options.tools) : [];
    base.system = {
      segments: [{ kind: 'text', text: options.systemPrompt }],
      tools: openAiTools
    };
  } else {
    base.fc_duplex = false;
    base.use_tts = options.generateAudio ?? true;
    base.system_prompt = options.systemPrompt;
    if (options.refAudioBase64) {
      base.ref_audio_base64 = options.refAudioBase64;
      base.tts_ref_audio_base64 = options.refAudioBase64;
    }
  }

  return base;
}

export function wrapFcUpstreamEvent(event: Record<string, unknown>): Record<string, unknown> | null {
  const rawType = typeof event.type === 'string' ? event.type : '';
  let bare = '';
  if (FC_UPSTREAM_TYPES.has(rawType)) {
    bare = rawType;
  } else if (rawType.startsWith('input.') && FC_UPSTREAM_TYPES.has(rawType.slice('input.'.length))) {
    bare = rawType.slice('input.'.length);
  } else {
    return null;
  }
  const input: Record<string, unknown> = { ...event, type: bare };
  return { type: 'input.append', input };
}

function sanitizeMode(value: unknown): RuntimeMode | undefined {
  return value === 'managed' || value === 'external-engine' || value === 'external-gateway'
    ? value
    : undefined;
}

function sanitizePortValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535
    ? value
    : undefined;
}

/** Whitelisted keys for settings.plugins.minicpm-o-5_5. Secrets never live here. */
export function sanitizeMiniCpmSettings(
  raw: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const mode = sanitizeMode(raw.mode);
  if (mode) out.mode = mode;
  if (typeof raw.engineUrl === 'string' && raw.engineUrl.trim()) {
    out.engineUrl = normalizeEndpoint(raw.engineUrl);
  }
  if (typeof raw.gatewayUrl === 'string' && raw.gatewayUrl.trim()) {
    out.gatewayUrl = normalizeEndpoint(raw.gatewayUrl);
  }
  if (typeof raw.modelDir === 'string' && raw.modelDir.trim()) {
    out.modelDir = raw.modelDir.trim();
  }
  const port = sanitizePortValue(raw.managedEnginePort);
  if (port !== undefined) out.managedEnginePort = port;
  if (
    typeof raw.moeCpuLayers === 'number' &&
    Number.isInteger(raw.moeCpuLayers) &&
    raw.moeCpuLayers >= 0 &&
    raw.moeCpuLayers <= 64
  ) {
    out.moeCpuLayers = raw.moeCpuLayers;
  }
  if (typeof raw.contextSize === 'number' && Number.isFinite(raw.contextSize)) {
    out.contextSize = Math.round(
      Math.min(MAX_OMNI_CONTEXT_TOKENS, Math.max(MIN_OMNI_CONTEXT_TOKENS, raw.contextSize))
    );
  }
  return out;
}

/**
 * Overlay the plugin's settings slice onto the legacy flat fields. The legacy
 * fields are the defaults; a key present in settings.plugins.minicpm-o-5_5
 * wins. This is the migration path: existing installs need no settings reset.
 */
export function effectiveMiniCpmSettings(
  settings: AppSettings,
  pluginSettings: Record<string, unknown>
): AppSettings {
  const slice = sanitizeMiniCpmSettings(pluginSettings);
  if (Object.keys(slice).length === 0) {
    return settings;
  }
  return {
    ...settings,
    ...(slice.mode ? { runtimeMode: slice.mode as RuntimeMode } : {}),
    ...(slice.engineUrl ? { omniEngineUrl: slice.engineUrl as string } : {}),
    ...(slice.gatewayUrl ? { omniGatewayUrl: slice.gatewayUrl as string } : {}),
    ...(slice.modelDir ? { omniModelDir: slice.modelDir as string } : {}),
    ...(slice.managedEnginePort
      ? { managedEnginePort: slice.managedEnginePort as number }
      : {}),
    ...(slice.moeCpuLayers !== undefined
      ? { omniMoeCpuLayers: slice.moeCpuLayers as number }
      : {}),
    ...(slice.contextSize ? { omniContextSize: slice.contextSize as number } : {})
  };
}

export function createMiniCpmPlugin(managedRuntime?: ManagedRuntimeHooks): OmniBackendPlugin {
  const effective = (ctx: BackendPluginContext): AppSettings =>
    effectiveMiniCpmSettings(ctx.settings, ctx.pluginSettings);

  return {
    id: MINICPM_PLUGIN_ID,
    displayName: 'MiniCPM-o 5.5',
    version: '1.0.0',
    kind: 'backend',
    modelId: MINICPM_MODEL_ID,
    capabilities: {
      textTurns: true,
      duplexAudio: true,
      visionDuplex: true,
      functionCalling: 'native',
      modelTts: true,
      refAudioVoice: true,
      inputAudio: { format: 'float32', sampleRate: 16000 },
      outputAudioSampleRate: 24000,
      maxContextTokens: MAX_OMNI_CONTEXT_TOKENS
    },
    resolveWsUrl: (ctx) => resolveBackendWsUrl(effective(ctx), ctx.managedEngineUrl),
    resolveHttpBase: (ctx) => resolveBackendHttpBase(effective(ctx), ctx.managedEngineUrl),
    authHeaders: (ctx): Record<string, string> => {
      const settings = effective(ctx);
      return settings.runtimeMode === 'external-gateway' && settings.omniApiKey
        ? { Authorization: `Bearer ${settings.omniApiKey}` }
        : {};
    },
    buildSessionInit: (_ctx, init: SessionInitContext) =>
      buildNormalizedSessionInit({
        rawPayload: init.rawPayload,
        systemPrompt: init.systemPrompt,
        modality: init.modality,
        fcEnabled: init.fcEnabled,
        tools: init.tools,
        generateAudio: init.generateAudio,
        refAudioBase64: init.refAudioBase64
      }),
    buildTextTurnInit: (_ctx, init) => ({
      mode: 'turn_based',
      use_tts: false,
      system_prompt: init.systemPrompt
    }),
    statusProbePath: (ctx) =>
      effective(ctx).runtimeMode === 'external-gateway' ? '/v1/models' : '/health',
    translateClientUnit: (_ctx, unit) => {
      const wrapped = wrapFcUpstreamEvent(unit);
      return wrapped ? [wrapped] : [];
    },
    sanitizeSettings: (raw) => sanitizeMiniCpmSettings(raw),
    ...(managedRuntime ? { managedRuntime } : {})
  };
}
