# Plugin support for My Marimo — design

Status: design (2026-12-30). Target repo: `Franzferdinan51/my-marimo`, branch
`feat/plugin-support` off `main`. This document is written to become the repo's
`PLUGINS.md` and to be implemented in the same pass that lands it.

## Why

Today the model backend is hardcoded around one model family. `server/src/config.ts`
exposes a flat `RuntimeMode = 'managed' | 'external-engine' | 'external-gateway'`
union, and `server/src/omni-bridge.ts` (~1,180 lines) mixes three jobs in one class:

1. the browser-facing session protocol on `/ws/omni` (single-session lock with
   takeover, `SOUL`/`MEMORY`/`VOICE` + due-reminder injection, tool-confirmation
   gating, transcript persistence, the `turn_based` text runner used by reflection);
2. upstream URL resolution for the two engine modes vs. the gateway mode
   (`resolveBackendWsUrl`, `resolveBackendHttpBase`);
3. the llama.cpp-omni session dialect itself (`buildNormalizedSessionInit`,
   `wrapFcUpstreamEvent`, `fc_duplex` legacy-key stripping).

The LFM3-Omni work (branch `feat/lfm3-omni-realtime`, PR #1) adds a third upstream
dialect — llama.cpp's OpenAI-flavored `/v1/realtime`, with PCM16 conversion and a
session.update / commit / response.create cycle (`llama-realtime.ts`) — and it is
text+audio only: the endpoint rejects image items, so it cannot do vision duplex.
Bolting a third dialect into the bridge the same way as the first two makes the
bridge the bottleneck for every future omni model.

The seam already exists, it just isn't named: the browser client
(`web/src/lib/omniClient.ts`) speaks a **normalized dialect** to the bridge —
`session.init` (`mode: 'full_duplex'`, `input_mode: 'audio' | 'omni'`,
`use_tts`), 1-second `input.append` units (16 kHz Float32 PCM, base64; exactly one
JPEG in `video_frames` per unit in omni mode), `marimo.tool_confirm`,
`marimo.photo_response`, `session.close` — and receives `session.created`,
`response.output.delta` (text/audio), tool-confirm and photo requests, and errors.
That normalized protocol stays fixed. Everything model-specific moves behind a
backend plugin interface.

## Plugin kinds

Three kinds, one registry. v1 implements **backend** plugins end to end; **tools**
and **avatar** plugins get their registration seams in v1 and implementations after.

| Kind      | Runs in | Contributes |
|-----------|---------|-------------|
| `backend` | server  | A model connector: upstream URL/headers, session-init dialect, event translation, capability flags, optional managed runtime |
| `tools`   | server  | Extra `UnifiedTool[]` merged alongside built-ins and MCP servers, under the same confirmation gating |
| `avatar`  | web     | A presence renderer component honouring the existing `MarimoOrb` props contract |

## The backend plugin interface

New file `server/src/plugins/types.ts`. TypeScript, ESM, matching the codebase's
existing style (interfaces in the module that owns them, `.js` import suffixes).

```ts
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
  rawPayload?: Record<string, unknown>; // client's session.init payload, if any
}

export interface BackendPluginContext {
  settings: AppSettings;
  pluginSettings: Record<string, unknown>; // this plugin's namespaced slice
  managedEngineUrl: string | null;
}

export interface OmniBackendPlugin {
  id: string;                 // 'minicpm-o-5_5', 'lfm3-omni-llama-realtime', ...
  displayName: string;
  version: string;
  kind: 'backend';
  capabilities: BackendCapabilities;

  resolveWsUrl(ctx: BackendPluginContext): string;
  resolveHttpBase(ctx: BackendPluginContext): string;
  authHeaders?(ctx: BackendPluginContext): Record<string, string>;

  /** Build the upstream session.init payload in this backend's own dialect. */
  buildSessionInit(ctx: BackendPluginContext, init: SessionInitContext): Record<string, unknown>;

  /** Translate one upstream event into the bridge's normalized dialect, or null to drop it. */
  translateUpstreamEvent?(event: Record<string, unknown>): Record<string, unknown> | null;

  /** Repack one normalized client unit for upstream, if the dialect needs it
      (e.g. sample-format conversion or an append/commit/response cycle). */
  translateClientUnit?(unit: Record<string, unknown>): Record<string, unknown>[];

  /** Optional: validate/sanitize this plugin's settings slice. */
  sanitizeSettings?(raw: Record<string, unknown>): Record<string, unknown>;

  /** Optional: a runtime the server manages for this backend (download/start/stop). */
  managedRuntime?: ManagedRuntimeHooks;
}
```

The bridge keeps everything that is *not* model-specific: the `/ws/omni` upgrade
and session lock, prompt assembly (`buildOmniSystemPrompt`), tool gating and
execution, photo relay, transcript persistence, and `runTextTurn()` (which asks the
active plugin for its turn-based init instead of hardcoding one). What moves out of
`omni-bridge.ts` into the MiniCPM plugin is exactly today's dialect code:
`resolveBackendWsUrl`, `resolveBackendHttpBase`, `buildNormalizedSessionInit`,
`wrapFcUpstreamEvent`, and the managed/external branching. `runtime.ts`'
`LlamaOmniManager` becomes the MiniCPM plugin's `managedRuntime` unchanged.

### Capability flags are load-bearing

The web client already keys behaviour off modality. With plugins, the *server*
advertises the active backend's capabilities (`GET /api/omni/status` gains a
`capabilities` field; `session.created` gains `marimo_backend` +
`marimo_capabilities`), and the client disables what the backend cannot do —
e.g. the LFM3 plugin declares `visionDuplex: false`, so omni/video mode is
greyed out for that backend instead of failing mid-session the way a raw
`unsupported content type: input_image` rejection does today.

## Registry, discovery, config

Mirrors patterns the codebase already has (`data/mcp.json` + `McpManager`,
`data/skills/*/SKILL.md` + `skills.ts`), so it feels native rather than imported:

- **Built-ins** register in code: `server/src/plugins/index.ts` exports
  `registerBuiltinPlugins(registry)` — v1 registers `minicpm-o-5_5` (covering all
  three current runtime modes; the mode becomes a plugin setting).
- **External plugins**: one folder per plugin under `data/plugins/<id>/` with a
  `plugin.json` manifest (`id`, `kind`, `version`, `entry`, `marimoApi: 1`) and an
  ESM entry module default-exporting the plugin object. Loaded with dynamic
  `import()` at server start; a bad plugin logs and is skipped, never fatal.
  `data/` is already gitignored runtime state, so user plugins are never committed —
  same rule as MCP configs and skills.
- **Enable/disable + selection** live in `data/plugins.json`
  (`{ "activeBackend": "minicpm-o-5_5", "disabled": [] }`), shaped like
  `McpConfig`. Per-plugin settings live namespaced at
  `settings.plugins.<id>` inside the existing `settings.json`, sanitized by the
  plugin's own `sanitizeSettings` when present. The legacy flat fields
  (`runtimeMode`, `omniEngineUrl`, ...) are read as the MiniCPM plugin's defaults
  on first load, so existing installs migrate without a settings reset.
- **API**: `GET /api/plugins` returns every registered plugin with kind,
  capabilities, enabled/active state. The Settings modal's Backend section and the
  onboarding backend step render from this list instead of hardcoding three modes.

## Avatar plugins (seam in v1, renderers after)

`MarimoOrb` already has a narrow contract — `state`
(`idle | connecting | listening | muted | speaking | thinking | sleepy`),
`inputLevel`, `outputLevel`, `hasDue`, `size`, `onClick`. v1 extracts that as
`AvatarRendererProps` in `web/src/lib/avatar.ts` with a tiny registry
(`registerAvatar(id, component)`, built-in: the orb), and `LiveStage` selects by
`settings.avatarPluginId` (default: orb). A future 3D avatar (Three.js/VRM) is
then a new avatar plugin, not surgery on `LiveStage`.

## Tool plugins (seam in v1, packs after)

`getActiveTools()` in `tools.ts` already merges built-ins + MCP into
`UnifiedTool[]`. v1 adds a third merge source: any enabled plugin (of any kind)
may implement `tools?(ctx): UnifiedTool[] | Promise<UnifiedTool[]>`. They flow
through the identical confirmation gating (`requireConfirm`) and FC/text
formatting as built-ins — no new trust path.

## Example plugin

`plugins/examples/echo-backend/` (tracked, outside `data/`): a minimal backend
plugin that points the bridge at a tiny bundled echo WebSocket server, answers
text turns by echoing, and declares `duplexAudio: false, visionDuplex: false`.
It exists so the registry, settings namespacing, and capability gating can be
smoke-tested with no model downloaded, and so third-party authors have a
copyable skeleton. Its `plugin.json` doubles as the manifest-format example for
external plugins.

## Implementation plan (one branch, reviewable steps)

1. `server/src/plugins/types.ts` + `registry.ts` + registry tests. No behaviour change.
2. Extract `plugins/builtin/minicpm.ts` from `omni-bridge.ts` / `runtime.ts`;
   bridge consumes the active plugin. Existing `omni-bridge.test.ts` must pass
   unmodified — it is the no-behaviour-change proof.
3. Settings migration (legacy fields → MiniCPM plugin defaults) + `data/plugins.json`
   load/save in `config.ts`; `/api/plugins` route; `capabilities` on `/api/omni/status`.
4. Web: backend picker + capability-driven modality gating from `/api/plugins`;
   avatar registry extraction (orb as built-in, no visual change).
5. Echo example plugin + a registry smoke test.
6. When PR #1 (`feat/lfm3-omni-realtime`) lands, port `llama-realtime.ts` onto
   the interface as the second built-in backend plugin — it is already ~90%
   shaped like one (pure translator functions + capability limits).

Checks per repo convention: `npm run typecheck`, `npm test`, `npm run build`.
Docs move with code: this file lands as `PLUGINS.md`, and README/AGENTS gain a
plugins section in the same commits that make them true.

## Implementation notes (as built on feat/plugin-support)

- **Settings migration is an overlay, not a rewrite.** The MiniCPM plugin
  resolves each of its settings as `settings.plugins.minicpm-o-5_5.<key>` when
  present, falling back to the legacy flat field (`runtimeMode`,
  `omniEngineUrl`, `omniGatewayUrl`, `omniModelDir`, `managedEnginePort`,
  `omniMoeCpuLayers`, `omniContextSize`). Existing installs keep working with
  untouched settings files; nothing is rewritten on first load. Plugin settings
  slices are visible through `toPublicSettings`, so a plugin must never store
  secrets in its slice — the MiniCPM API key stays in the dedicated masked
  `omniApiKey` field.
- **Active-backend selection** lives in `data/plugins.json` like the design
  says, and is writable through `POST /api/plugins/active-backend` (loopback
  only, like the other admin routes) so the Settings backend picker can use
  it. `GET /api/plugins` remains the read API.
- **Bridge boundary.** The bridge delegates URL resolution, auth headers,
  session-init construction (duplex and turn_based), the status probe path,
  and client-unit repacking to the active plugin. Session lifecycle concerns
  that are not dialect — the session lock, prompt assembly, tool gating,
  transcript persistence, and the engine session-close POST — stay in the
  bridge.
- **Tool plugins** merge inside `getActiveTools()` as a third source
  (`source: 'plugin'`, `serverId` = plugin id) after built-ins and MCP, with
  the same name-collision prefixing and confirmation gating.

## Reference: OpenBMB/CPM-o-Desktop

OpenBMB's official harness for the same model (github.com/OpenBMB/CPM-o-Desktop)
independently converged on the same shape this design uses, which is worth
recording:

- Its foreground **adapter** translates each voice provider's protocol into
  one internal event stream — the same normalized-dialect seam as
  `web/src/lib/omniClient.ts` + the bridge here.
- Its provider table (MiniCPM-o `semantic-v5`, OpenAI GPT-Live, MOSS Live,
  Gemini Live, Qwen-Omni Realtime) tracks per-provider tool support and
  **video support** (GPT-Live and Gemini Live: no video) — exactly the
  `functionCalling` and `visionDuplex` capability flags plugins declare here,
  and the reason the client must gate video mode off them.
- Its dynamic tools (`tools/dynamic/`, reviewed before enabling) parallel the
  external-plugin discovery + confirmation gating chosen here.
