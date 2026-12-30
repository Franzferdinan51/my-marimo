import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = process.env.MARIMO_DATA_DIR
  ? path.resolve(process.env.MARIMO_DATA_DIR)
  : path.resolve(__dirname, '../../data');

export const NOTES_DIR = path.join(DATA_DIR, 'notes');
export const PHOTOS_DIR = path.join(DATA_DIR, 'photos');
export const SKILLS_DIR = path.join(DATA_DIR, 'skills');
export const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
export const MCP_CONFIG_PATH = path.join(DATA_DIR, 'mcp.json');
export const CERTS_DIR = path.join(DATA_DIR, 'certs');
export const VOICES_DIR = path.join(DATA_DIR, 'voices');
export const LAN_DEVICES_PATH = path.join(DATA_DIR, 'lan-devices.json');
export const AGENT_DIR = path.join(DATA_DIR, 'agent');
export const AGENT_RUNS_DIR = path.join(AGENT_DIR, 'runs');
export const AUTOMATIONS_PATH = path.join(DATA_DIR, 'automations.json');
export const PLUGINS_DIR = path.join(DATA_DIR, 'plugins');
export const PLUGIN_DATA_DIR = path.join(DATA_DIR, 'plugin-data');
export const PLUGIN_STATE_PATH = path.join(DATA_DIR, 'plugins-state.json');
export const PLUGIN_CATALOG_CACHE_PATH = path.join(DATA_DIR, 'plugin-catalog-cache.json');
export const APPROVALS_PATH = path.join(DATA_DIR, 'approvals.json');

export type NotificationSound = 'chime' | 'bell' | 'soft-ping' | 'none';
export type GrowthFeedbackMode = 'review' | 'auto-summary' | 'quiet';
export type ReflectionDetailLevel = 'concise' | 'detailed';
export type RuntimeMode = 'managed' | 'external-engine' | 'external-gateway';
export type OmniLanguage = 'en' | 'zh' | 'auto';
export type UiAccent = 'moss' | 'amber' | 'ocean' | 'rose';
export type UiFontScale = 'compact' | 'default' | 'large';
export type CameraFacingSetting = 'user' | 'environment';

export const MIN_OMNI_CONTEXT_TOKENS = 4096;
export const DEFAULT_OMNI_CONTEXT_TOKENS = 16384;
export const MAX_OMNI_CONTEXT_TOKENS = 32768;

export const DEFAULT_MANAGED_ENGINE_PORT = 19096;
export const DEFAULT_LAN_PORT = 9530;

export interface AppSettings {
  runtimeMode: RuntimeMode;
  omniEngineUrl: string;
  omniGatewayUrl: string;
  omniApiKey: string;
  omniModelDir: string;
  omniFcEnabled: boolean;
  omniVisionEnabled: boolean;
  omniStartMuted: boolean;
  /** Optional input device id for the microphone ("" = system default). */
  omniInputDeviceId: string;
  omniUseTts: boolean;
  omniOutputVolume: number;
  omniConnectSound: boolean;
  omniVoiceFile: string;
  omniLanguage: OmniLanguage;
  omniMoeCpuLayers: number | null;
  omniContextSize: number;
  managedEnginePort: number;
  onboardingCompleted: boolean;
  theme: 'light' | 'dark-moss';
  growthFeedbackMode: GrowthFeedbackMode;
  reflectionDetail: ReflectionDetailLevel;
  reminderAlertsEnabled: boolean;
  muteReminderSound: boolean;
  notificationSound: NotificationSound;
  notificationVolume: number;
  lanModeEnabled: boolean;
  lanPort: number;
  /** Agent loop step budget per run (1-24). */
  agentMaxSteps: number;
  /** Optional Space/workspace folder for the confined file tools ("" = off). */
  workspaceRoot: string;
  /** Allow the approval-gated run_command shell tool inside the workspace. */
  agentShellEnabled: boolean;
  /** Allow the approval-gated computer_use desktop tool. */
  agentComputerUseEnabled: boolean;
  /** Skip approval prompts for agent runs and automations (unattended mode). */
  agentAutonomousMode: boolean;
  uiAccent: UiAccent;
  uiFontScale: UiFontScale;
  uiReducedMotion: boolean;
  chatCompact: boolean;
  chatShowCaptions: boolean;
  omniCameraFacing: CameraFacingSetting;
  reminderPollSeconds: number;
}

export interface PublicAppSettings extends Omit<AppSettings, 'omniApiKey'> {
  hasOmniApiKey: boolean;
  omniApiKeyPreview: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  enabled: boolean;
  requireConfirm: boolean;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  pluginName?: string;
  enabledTools: Record<string, boolean>;
  toolConfirmOverrides: Record<string, boolean>;
}

export interface McpConfig {
  servers: McpServerConfig[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  runtimeMode: 'external-gateway',
  omniEngineUrl: 'http://127.0.0.1:19095',
  omniGatewayUrl: 'ws://127.0.0.1:8066/v1/realtime',
  omniApiKey: '',
  omniModelDir: path.join(DATA_DIR, 'models', 'MiniCPM-o-5_5'),
  omniFcEnabled: false,
  omniVisionEnabled: false,
  omniStartMuted: false,
  omniInputDeviceId: '',
  omniUseTts: true,
  omniOutputVolume: 100,
  omniConnectSound: true,
  omniVoiceFile: '',
  omniLanguage: 'en',
  omniMoeCpuLayers: null,
  omniContextSize: DEFAULT_OMNI_CONTEXT_TOKENS,
  managedEnginePort: DEFAULT_MANAGED_ENGINE_PORT,
  onboardingCompleted: false,
  theme: 'light',
  growthFeedbackMode: 'review',
  reflectionDetail: 'concise',
  reminderAlertsEnabled: true,
  muteReminderSound: false,
  notificationSound: 'chime',
  notificationVolume: 70,
  lanModeEnabled: false,
  lanPort: DEFAULT_LAN_PORT,
  agentMaxSteps: 8,
  workspaceRoot: '',
  agentShellEnabled: false,
  agentComputerUseEnabled: false,
  agentAutonomousMode: false,
  uiAccent: 'moss',
  uiFontScale: 'default',
  uiReducedMotion: false,
  chatCompact: false,
  chatShowCaptions: true,
  omniCameraFacing: 'user',
  reminderPollSeconds: 5
};

export const DEFAULT_MCP_CONFIG: McpConfig = {
  servers: []
};

export function normalizeEndpoint(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed;
}

function sanitizeNotificationSound(value: unknown): NotificationSound {
  if (value === 'chime' || value === 'bell' || value === 'soft-ping' || value === 'none') {
    return value;
  }
  return DEFAULT_SETTINGS.notificationSound;
}

function sanitizeNotificationVolume(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(Math.min(100, Math.max(0, value)));
  }
  return DEFAULT_SETTINGS.notificationVolume;
}

function sanitizeGrowthFeedbackMode(value: unknown): GrowthFeedbackMode {
  if (value === 'review' || value === 'auto-summary' || value === 'quiet') {
    return value;
  }
  return DEFAULT_SETTINGS.growthFeedbackMode;
}

function sanitizeReflectionDetail(value: unknown): ReflectionDetailLevel {
  if (value === 'concise' || value === 'detailed') {
    return value;
  }
  return DEFAULT_SETTINGS.reflectionDetail;
}

function sanitizeRuntimeMode(value: unknown): RuntimeMode {
  if (value === 'managed' || value === 'external-engine' || value === 'external-gateway') {
    return value;
  }
  return DEFAULT_SETTINGS.runtimeMode;
}

function sanitizeOmniLanguage(value: unknown): OmniLanguage {
  if (value === 'en' || value === 'zh' || value === 'auto') {
    return value;
  }
  return DEFAULT_SETTINGS.omniLanguage;
}

function sanitizeUiAccent(value: unknown): UiAccent {
  if (value === 'moss' || value === 'amber' || value === 'ocean' || value === 'rose') {
    return value;
  }
  return DEFAULT_SETTINGS.uiAccent;
}

function sanitizeUiFontScale(value: unknown): UiFontScale {
  if (value === 'compact' || value === 'default' || value === 'large') {
    return value;
  }
  return DEFAULT_SETTINGS.uiFontScale;
}

function sanitizeCameraFacing(value: unknown): CameraFacingSetting {
  if (value === 'user' || value === 'environment') {
    return value;
  }
  return DEFAULT_SETTINGS.omniCameraFacing;
}

function sanitizeReminderPollSeconds(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(Math.min(60, Math.max(5, value)));
  }
  return DEFAULT_SETTINGS.reminderPollSeconds;
}

function sanitizePort(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535) {
    return value;
  }
  return fallback;
}

function sanitizeContextSize(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(
      Math.min(MAX_OMNI_CONTEXT_TOKENS, Math.max(MIN_OMNI_CONTEXT_TOKENS, value))
    );
  }
  return DEFAULT_SETTINGS.omniContextSize;
}

function sanitizeMoeLayers(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 64) {
    return value;
  }
  return null;
}

export function sanitizeSettings(raw: Partial<AppSettings> & Record<string, unknown>): AppSettings {
  return {
    runtimeMode: sanitizeRuntimeMode(raw.runtimeMode),
    omniEngineUrl:
      typeof raw.omniEngineUrl === 'string' && raw.omniEngineUrl.trim()
        ? normalizeEndpoint(raw.omniEngineUrl)
        : DEFAULT_SETTINGS.omniEngineUrl,
    omniGatewayUrl:
      typeof raw.omniGatewayUrl === 'string'
        ? normalizeEndpoint(raw.omniGatewayUrl)
        : DEFAULT_SETTINGS.omniGatewayUrl,
    omniApiKey: typeof raw.omniApiKey === 'string' ? raw.omniApiKey.trim() : '',
    omniModelDir:
      typeof raw.omniModelDir === 'string' && raw.omniModelDir.trim()
        ? raw.omniModelDir.trim()
        : DEFAULT_SETTINGS.omniModelDir,
    omniFcEnabled:
      typeof raw.omniFcEnabled === 'boolean' ? raw.omniFcEnabled : DEFAULT_SETTINGS.omniFcEnabled,
    omniVisionEnabled:
      typeof raw.omniVisionEnabled === 'boolean'
        ? raw.omniVisionEnabled
        : DEFAULT_SETTINGS.omniVisionEnabled,
    omniStartMuted:
      typeof raw.omniStartMuted === 'boolean'
        ? raw.omniStartMuted
        : DEFAULT_SETTINGS.omniStartMuted,
    omniInputDeviceId:
      typeof raw.omniInputDeviceId === 'string' &&
      /^[A-Za-z0-9_.:+\/=%-]{0,512}$/.test(raw.omniInputDeviceId.trim())
        ? raw.omniInputDeviceId.trim()
        : '',
    omniUseTts:
      typeof raw.omniUseTts === 'boolean' ? raw.omniUseTts : DEFAULT_SETTINGS.omniUseTts,
    omniOutputVolume: sanitizeNotificationVolume(
      raw.omniOutputVolume ?? DEFAULT_SETTINGS.omniOutputVolume
    ),
    omniConnectSound:
      typeof raw.omniConnectSound === 'boolean'
        ? raw.omniConnectSound
        : DEFAULT_SETTINGS.omniConnectSound,
    omniVoiceFile:
      typeof raw.omniVoiceFile === 'string'
        ? raw.omniVoiceFile.trim().replace(/[^a-zA-Z0-9_.-]/g, '')
        : '',
    omniLanguage: sanitizeOmniLanguage(raw.omniLanguage),
    omniMoeCpuLayers: sanitizeMoeLayers(raw.omniMoeCpuLayers),
    omniContextSize: sanitizeContextSize(raw.omniContextSize),
    managedEnginePort: sanitizePort(raw.managedEnginePort, DEFAULT_MANAGED_ENGINE_PORT),
    onboardingCompleted:
      typeof raw.onboardingCompleted === 'boolean'
        ? raw.onboardingCompleted
        : DEFAULT_SETTINGS.onboardingCompleted,
    theme: raw.theme === 'dark-moss' ? 'dark-moss' : 'light',
    growthFeedbackMode: sanitizeGrowthFeedbackMode(raw.growthFeedbackMode),
    reflectionDetail: sanitizeReflectionDetail(raw.reflectionDetail),
    reminderAlertsEnabled:
      typeof raw.reminderAlertsEnabled === 'boolean'
        ? raw.reminderAlertsEnabled
        : DEFAULT_SETTINGS.reminderAlertsEnabled,
    muteReminderSound:
      typeof raw.muteReminderSound === 'boolean'
        ? raw.muteReminderSound
        : DEFAULT_SETTINGS.muteReminderSound,
    notificationSound: sanitizeNotificationSound(raw.notificationSound),
    notificationVolume: sanitizeNotificationVolume(raw.notificationVolume),
    lanModeEnabled:
      typeof raw.lanModeEnabled === 'boolean'
        ? raw.lanModeEnabled
        : DEFAULT_SETTINGS.lanModeEnabled,
    lanPort: sanitizePort(raw.lanPort, DEFAULT_LAN_PORT),
    agentMaxSteps:
      typeof raw.agentMaxSteps === 'number' &&
      Number.isFinite(raw.agentMaxSteps)
        ? Math.round(Math.min(24, Math.max(1, raw.agentMaxSteps)))
        : DEFAULT_SETTINGS.agentMaxSteps,
    workspaceRoot:
      typeof raw.workspaceRoot === 'string' &&
      !raw.workspaceRoot.includes('\0') &&
      raw.workspaceRoot.length <= 1024
        ? raw.workspaceRoot.trim()
        : '',
    agentShellEnabled:
      typeof raw.agentShellEnabled === 'boolean'
        ? raw.agentShellEnabled
        : DEFAULT_SETTINGS.agentShellEnabled,
    agentComputerUseEnabled:
      typeof raw.agentComputerUseEnabled === 'boolean'
        ? raw.agentComputerUseEnabled
        : DEFAULT_SETTINGS.agentComputerUseEnabled,
    agentAutonomousMode:
      typeof raw.agentAutonomousMode === 'boolean'
        ? raw.agentAutonomousMode
        : DEFAULT_SETTINGS.agentAutonomousMode,
    uiAccent: sanitizeUiAccent(raw.uiAccent),
    uiFontScale: sanitizeUiFontScale(raw.uiFontScale),
    uiReducedMotion:
      typeof raw.uiReducedMotion === 'boolean'
        ? raw.uiReducedMotion
        : DEFAULT_SETTINGS.uiReducedMotion,
    chatCompact:
      typeof raw.chatCompact === 'boolean' ? raw.chatCompact : DEFAULT_SETTINGS.chatCompact,
    chatShowCaptions:
      typeof raw.chatShowCaptions === 'boolean'
        ? raw.chatShowCaptions
        : DEFAULT_SETTINGS.chatShowCaptions,
    omniCameraFacing: sanitizeCameraFacing(raw.omniCameraFacing),
    reminderPollSeconds: sanitizeReminderPollSeconds(raw.reminderPollSeconds)
  };
}

export function toPublicSettings(settings: AppSettings): PublicAppSettings {
  const { omniApiKey, ...rest } = settings;
  const trimmed = omniApiKey.trim();
  return {
    ...rest,
    hasOmniApiKey: trimmed.length > 0,
    omniApiKeyPreview:
      trimmed.length >= 8 ? `${trimmed.slice(0, 3)}…${trimmed.slice(-4)}` : trimmed ? '••••' : ''
  };
}

export function sanitizeMcpConfig(raw: Partial<McpConfig>): McpConfig {
  const rawServers = Array.isArray(raw.servers) ? raw.servers : [];
  const servers: McpServerConfig[] = rawServers
    .filter((s): s is McpServerConfig => Boolean(s && typeof s === 'object'))
    .map((s, idx) => {
      const id =
        typeof s.id === 'string' && s.id.trim()
          ? s.id.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
          : `mcp-${idx + 1}`;
      const transport = s.transport === 'http' ? 'http' : 'stdio';
      const enabledTools: Record<string, boolean> = {};
      if (s.enabledTools && typeof s.enabledTools === 'object') {
        for (const [k, v] of Object.entries(s.enabledTools)) {
          if (typeof v === 'boolean') {
            enabledTools[k] = v;
          }
        }
      }

      const toolConfirmOverrides: Record<string, boolean> = {};
      if (s.toolConfirmOverrides && typeof s.toolConfirmOverrides === 'object') {
        for (const [k, v] of Object.entries(s.toolConfirmOverrides)) {
          if (typeof v === 'boolean') {
            toolConfirmOverrides[k] = v;
          }
        }
      }

      const env: Record<string, string> | undefined =
        s.env && typeof s.env === 'object'
          ? Object.fromEntries(
              Object.entries(s.env)
                .filter(([, v]) => typeof v === 'string')
                .map(([k, v]) => [k, String(v)])
            )
          : undefined;

      const headers: Record<string, string> | undefined =
        s.headers && typeof s.headers === 'object'
          ? Object.fromEntries(
              Object.entries(s.headers)
                .filter(([, v]) => typeof v === 'string')
                .map(([k, v]) => [k, String(v)])
            )
          : undefined;

      return {
        id,
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : id,
        enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
        requireConfirm: typeof s.requireConfirm === 'boolean' ? s.requireConfirm : true,
        transport,
        command: typeof s.command === 'string' ? s.command.trim() : undefined,
        args: Array.isArray(s.args) ? s.args.map(String) : undefined,
        env,
        cwd: typeof s.cwd === 'string' ? s.cwd.trim() : undefined,
        url: typeof s.url === 'string' ? s.url.trim() : undefined,
        headers,
        ...(typeof s.pluginName === 'string' && s.pluginName.trim()
          ? { pluginName: s.pluginName.trim() }
          : {}),
        enabledTools,
        toolConfirmOverrides
      };
    });

  return { servers };
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const text = await fs.readFile(SETTINGS_PATH, 'utf8');
    const parsed = JSON.parse(text) as Partial<AppSettings> & Record<string, unknown>;
    return sanitizeSettings(parsed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeJsonAtomic(SETTINGS_PATH, DEFAULT_SETTINGS);
      return { ...DEFAULT_SETTINGS };
    }
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(next: Partial<AppSettings> & { clearOmniApiKey?: boolean }): Promise<AppSettings> {
  const current = await loadSettings();
  const nextApiKey = next.clearOmniApiKey
    ? ''
    : typeof next.omniApiKey === 'string'
      ? next.omniApiKey
      : current.omniApiKey;

  const merged = sanitizeSettings({
    ...current,
    ...next,
    omniApiKey: nextApiKey
  });
  await writeJsonAtomic(SETTINGS_PATH, merged);
  return merged;
}

export async function loadMcpConfig(): Promise<McpConfig> {
  try {
    const text = await fs.readFile(MCP_CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(text) as Partial<McpConfig>;
    return sanitizeMcpConfig(parsed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeJsonAtomic(MCP_CONFIG_PATH, DEFAULT_MCP_CONFIG);
      return { servers: [] };
    }
    return { servers: [] };
  }
}

export async function saveMcpConfig(next: Partial<McpConfig>): Promise<McpConfig> {
  const sanitized = sanitizeMcpConfig(next);
  await writeJsonAtomic(MCP_CONFIG_PATH, sanitized);
  return sanitized;
}

export async function setMcpServerEnabled(
  serverId: string,
  enabled: boolean
): Promise<McpConfig | null> {
  const config = await loadMcpConfig();
  const target = config.servers.find((s) => s.id === serverId);
  if (!target) {
    return null;
  }
  target.enabled = enabled;
  return saveMcpConfig(config);
}

export async function setMcpToolConfirmOverride(
  serverId: string,
  toolName: string,
  requireConfirm: boolean
): Promise<McpConfig> {
  const config = await loadMcpConfig();
  const target = config.servers.find((s) => s.id === serverId);
  if (!target) {
    throw new Error(`MCP server "${serverId}" not found.`);
  }
  target.toolConfirmOverrides[toolName] = requireConfirm;
  return saveMcpConfig(config);
}
