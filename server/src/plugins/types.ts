import type { AppSettings } from '../config.js';
import type { UnifiedTool } from '../tools.js';

export type PluginKind = 'backend' | 'tools' | 'avatar';

/**
 * What a backend can actually do. Advertised on /api/omni/status and in
 * session.created so the client disables what the active backend cannot do
 * instead of failing mid-session.
 */
export interface BackendCapabilities {
  /** turn_based text turns (reflection, text chat) */
  textTurns: boolean;
  /** full-duplex streaming audio in + audio out */
  duplexAudio: boolean;
  /** camera/screen frames accepted inside the realtime session */
  visionDuplex: boolean;
  /** 'native' = model emits structured calls; 'text' = prompt-format calls; 'none' */
  functionCalling: 'native' | 'text' | 'none';
  /** model produces its own speech audio */
  modelTts: boolean;
  /** reference-audio voice cloning accepted at session init */
  refAudioVoice: boolean;
  inputAudio: { format: 'float32' | 'pcm16'; sampleRate: number };
  outputAudioSampleRate: number;
  maxContextTokens: number;
}

export interface SessionInitContext {
  systemPrompt: string;
  modality: 'audio' | 'omni';
  fcEnabled: boolean;
  tools: UnifiedTool[];
  generateAudio: boolean;
  refAudioBase64?: string;
  /** The client's own session.init payload, if it sent one. */
  rawPayload?: Record<string, unknown>;
}

export interface BackendPluginContext {
  settings: AppSettings;
  /** This plugin's namespaced slice (settings.plugins.<id>), already sanitized. */
  pluginSettings: Record<string, unknown>;
  managedEngineUrl: string | null;
}

/** The slice of a managed engine process a backend plugin may own. */
export interface ManagedRuntimeHooks {
  start: (settings: AppSettings) => Promise<unknown>;
  stop: () => Promise<void>;
  getStatus: () => unknown;
  getManagedUrl: () => string | null;
}

export interface MarimoPlugin {
  id: string;
  displayName: string;
  version: string;
  kind: PluginKind;
  /**
   * Extra tools contributed to the active tool set. They flow through the
   * identical confirmation gating as built-ins and MCP tools.
   */
  tools?: (ctx: BackendPluginContext) => UnifiedTool[] | Promise<UnifiedTool[]>;
}

export interface OmniBackendPlugin extends MarimoPlugin {
  kind: 'backend';
  capabilities: BackendCapabilities;
  /** Model id reported on /api/omni/status (defaults to the bridge's built-in id). */
  modelId?: string;

  resolveWsUrl: (ctx: BackendPluginContext) => string;
  resolveHttpBase: (ctx: BackendPluginContext) => string;
  authHeaders?: (ctx: BackendPluginContext) => Record<string, string>;

  /** Build the upstream session.init payload in this backend's own dialect. */
  buildSessionInit: (
    ctx: BackendPluginContext,
    init: SessionInitContext
  ) => Record<string, unknown>;

  /** Build the upstream session.init payload for a turn_based text turn. */
  buildTextTurnInit?: (
    ctx: BackendPluginContext,
    init: { systemPrompt: string }
  ) => Record<string, unknown>;

  /** Path probed by the backend status check (default '/health'). */
  statusProbePath?: (ctx: BackendPluginContext) => string;

  /** Translate one upstream event into the bridge's normalized dialect, or null to drop it. */
  translateUpstreamEvent?: (
    ctx: BackendPluginContext,
    event: Record<string, unknown>
  ) => Record<string, unknown> | null;

  /**
   * Repack one normalized client event for upstream, if the dialect needs it
   * (e.g. sample-format conversion or an append/commit/response cycle).
   * Return an empty array to swallow the event. When a plugin does not
   * implement this, the bridge forwards client units verbatim.
   */
  translateClientUnit?: (
    ctx: BackendPluginContext,
    unit: Record<string, unknown>
  ) => Record<string, unknown>[];

  /** Validate/sanitize this plugin's settings slice. */
  sanitizeSettings?: (raw: Record<string, unknown>) => Record<string, unknown>;

  /** Optional: a runtime the server manages for this backend (download/start/stop). */
  managedRuntime?: ManagedRuntimeHooks;
}

/** On-disk manifest for external plugins (data/plugins/<id>/plugin.json). */
export interface PluginManifest {
  id: string;
  kind: PluginKind;
  version: string;
  displayName?: string;
  /** Entry module path, relative to the plugin folder. */
  entry: string;
  /** Plugin API version this plugin was written against. */
  marimoApi: number;
}

/** Enable/disable + selection state persisted in data/plugins.json. */
export interface PluginsConfig {
  activeBackend: string;
  disabled: string[];
}

/** One row of GET /api/plugins. */
export interface RegisteredPluginInfo {
  id: string;
  kind: PluginKind;
  displayName: string;
  version: string;
  builtin: boolean;
  enabled: boolean;
  active: boolean;
  capabilities?: BackendCapabilities;
}

export const PLUGIN_API_VERSION = 1;
export const DEFAULT_BACKEND_PLUGIN_ID = 'minicpm-o-5_5';
