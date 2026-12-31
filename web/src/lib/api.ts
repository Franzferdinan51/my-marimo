// Typed API client for My Marimo v0.5 (MiniCPM-o 5.5 omni-first assistant)

export function getApiBase(): string {
  const envUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (envUrl) return envUrl.replace(/\/+$/, '');
  // In production or LAN HTTPS, the Express server serves web/dist on the same origin.
  return window.location.origin;
}

export function getOmniWsUrl(params: { mode?: 'audio' | 'omni'; chatId?: string; takeover?: boolean } = {}): string {
  const base = getApiBase();
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws/omni';
  url.search = '';
  if (params.mode) url.searchParams.set('mode', params.mode);
  if (params.chatId) url.searchParams.set('chatId', params.chatId);
  if (params.takeover) url.searchParams.set('takeover', '1');
  return url.toString();
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${getApiBase()}${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    },
    ...init
  });
  if (!resp.ok) {
    const body = (await resp.json().catch(() => ({}))) as { error?: string; code?: string };
    const err = new Error(body.error || `Request failed (${resp.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = resp.status;
    err.code = body.code;
    throw err;
  }
  return resp.json() as Promise<T>;
}

export type RuntimeMode = 'managed' | 'external-engine' | 'external-gateway';

export interface AppInfo {
  ok: boolean;
  service?: string;
  version?: string;
  bundle?: string;
}

export function getAppInfo(): Promise<AppInfo> {
  return requestJson<AppInfo>('/api/health');
}
export type NotificationSound = 'chime' | 'bell' | 'soft-ping' | 'none';
export type GrowthFeedbackMode = 'review' | 'auto-summary' | 'quiet';
export type ReflectionDetailLevel = 'concise' | 'detailed';
export type OmniLanguage = 'en' | 'zh' | 'auto';
export type ChatMode = 'text' | 'voice' | 'omni';

export interface PublicAppSettings {
  runtimeMode: RuntimeMode;
  omniEngineUrl: string;
  omniGatewayUrl: string;
  omniModelDir: string;
  omniFcEnabled: boolean;
  omniVisionEnabled: boolean;
  omniStartMuted: boolean;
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
  agentMaxSteps: number;
  workspaceRoot: string;
  agentShellEnabled: boolean;
  agentComputerUseEnabled: boolean;
  agentAutonomousMode: boolean;
  uiAccent: 'moss' | 'amber' | 'ocean' | 'rose';
  uiFontScale: 'compact' | 'default' | 'large';
  uiReducedMotion: boolean;
  chatCompact: boolean;
  chatShowCaptions: boolean;
  omniCameraFacing: 'user' | 'environment';
  reminderPollSeconds: number;
  hasOmniApiKey: boolean;
  omniApiKeyPreview: string;
}

export interface UpdateSettingsPayload extends Partial<Omit<PublicAppSettings, 'hasOmniApiKey' | 'omniApiKeyPreview'>> {
  omniApiKey?: string;
  clearOmniApiKey?: boolean;
}

export interface ActiveOmniSessionInfo {
  id: string;
  chatId: string;
  modality: 'audio' | 'omni';
  source: 'local' | 'lan';
  startedAt: string;
  fcEnabled: boolean;
}

export interface DownloadProgress {
  active: boolean;
  phase: 'idle' | 'start' | 'transfer' | 'done' | 'error' | 'cancelled';
  provider?: 'huggingface' | 'modelscope';
  modelDir?: string;
  fileIndex: number;
  fileTotal: number;
  currentFile?: string;
  bytesDone: number;
  bytesTotal: number;
  error?: string;
}

export interface ManagedRuntimeStatus {
  phase: 'idle' | 'spawning' | 'initializing-omni' | 'ready' | 'error';
  running: boolean;
  pid: number | null;
  port: number | null;
  url: string | null;
  binaryPath: string | null;
  modelDir: string | null;
  fcMode: boolean;
  lastError?: string;
  download: DownloadProgress;
  logsTail: string[];
  activeSession?: ActiveOmniSessionInfo | null;
}

export interface OmniStatus {
  connected: boolean;
  mode: RuntimeMode;
  targetUrl: string;
  model: string;
  fcEnabled: boolean;
  activeSession: ActiveOmniSessionInfo | null;
  error?: string;
  runtime: ManagedRuntimeStatus;
  modelPack: {
    complete: boolean;
    presentFiles: number;
    totalFiles: number;
    bytesPresent: number;
    bytesTotal: number;
  };
}

export interface HardwareProfile {
  platform: string;
  arch: string;
  cpuCores: number;
  totalRamBytes: number;
  gpuName: string | null;
  vramBytes: number | null;
  accel: 'cuda' | 'metal' | 'cpu';
  recommendedMoeCpuLayers: number;
  recommendedContextSize: number;
  warnings: string[];
}

export interface EnvCheckResult {
  dataDir: string;
  dataDirWritable: boolean;
  freeBytes: number | null;
  enoughDiskSpace: boolean;
  omniBinaryFound: boolean;
  omniBinaryPath: string | null;
  hardware: HardwareProfile;
  modelPack: {
    modelDir: string;
    complete: boolean;
    totalFiles: number;
    presentFiles: number;
    missingFiles: string[];
    bytesPresent: number;
    bytesTotal: number;
    files: Array<{
      relPath: string;
      label: string;
      present: boolean;
      sizeBytes: number;
      approxBytes: number;
    }>;
  };
}

export interface LanSessionInfo {
  isLan: boolean;
  paired: boolean;
  device?: { id: string; name: string; createdAt: string; lastSeenAt: string } | null;
}

export interface LanStatus {
  enabled: boolean;
  configuredEnabled: boolean;
  port: number;
  urls: string[];
  tailscaleServe?: { enabled: boolean; url: string | null; target: string | null };
  activePin: { pin: string; expiresAt: string } | null;
  devices: Array<{ id: string; name: string; createdAt: string; lastSeenAt: string }>;
}

export interface MemoryFileEntry {
  path: string;
  label: string;
  kind: 'core' | 'note';
}

export interface ScheduledReminder {
  id: string;
  rawLine: string;
  task: string;
  dueLabel: string;
  dueTimestamp: number;
}

export interface AssistantStats {
  totalNotes: number;
  totalChats: number;
  memoryFactsCount: number;
  voiceCuesCount: number;
  daysActive: number;
}

export interface StoredChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatThread {
  id: string;
  title: string;
  mode?: ChatMode;
  createdAt: string;
  updatedAt: string;
  reflectedAt?: string;
  messages: StoredChatMessage[];
}

export interface ChatThreadSummary {
  id: string;
  title: string;
  mode?: ChatMode;
  createdAt: string;
  updatedAt: string;
  reflectedAt?: string;
  messageCount: number;
  preview: string;
}

export interface ChatSearchMatch {
  chatId: string;
  title: string;
  updatedAt: string;
  role: 'user' | 'assistant';
  snippet: string;
  score: number;
}

export interface ReflectionOutcome {
  mode: GrowthFeedbackMode;
  dailyNoteFile?: string;
  dailySummary: string[];
  proposedMemoryFacts: string[];
  proposedVoiceCues: string[];
  appliedMemoryFacts: string[];
  appliedVoiceCues: string[];
  previousMemoryContent?: string;
  previousVoiceContent?: string;
  usedFallback?: boolean;
  fallbackReason?: string;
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
  url?: string;
  headers?: Record<string, string>;
  enabledTools: Record<string, boolean>;
  toolConfirmOverrides: Record<string, boolean>;
}

export interface McpToolInfo {
  name: string;
  description: string;
  enabled: boolean;
  requireConfirm: boolean;
}

export interface McpServerStatus {
  id: string;
  name: string;
  enabled: boolean;
  requireConfirm: boolean;
  transport: 'stdio' | 'http';
  connected: boolean;
  instructions?: string;
  error?: string;
  tools: McpToolInfo[];
}

export interface McpConfig {
  servers: McpServerConfig[];
}

// ── Calls ──────────────────────────────────────────────────────────────────

export const getOmniStatus = () => requestJson<OmniStatus>('/api/omni/status');
export const forceCloseOmniSession = () =>
  requestJson<{ ok: boolean; closed: boolean }>('/api/omni/session/force-close', { method: 'POST' });

export const getEnvCheck = () => requestJson<EnvCheckResult>('/api/runtime/env-check');
export const getRuntimeStatus = () => requestJson<ManagedRuntimeStatus>('/api/runtime/status');
export const startManagedRuntime = () =>
  requestJson<ManagedRuntimeStatus>('/api/runtime/start', { method: 'POST' });
export const stopManagedRuntime = () =>
  requestJson<ManagedRuntimeStatus>('/api/runtime/stop', { method: 'POST' });
export const startModelDownload = (payload: { provider: 'huggingface' | 'modelscope'; modelDir?: string }) =>
  requestJson<{ ok: boolean; status: ManagedRuntimeStatus }>('/api/runtime/models/download', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
export const cancelModelDownload = () =>
  requestJson<{ ok: boolean; cancelled: boolean; status: ManagedRuntimeStatus }>(
    '/api/runtime/models/download/cancel',
    { method: 'POST' }
  );
export const completeOnboarding = () =>
  requestJson<PublicAppSettings>('/api/runtime/onboarding/complete', { method: 'POST' });
export const resetOnboarding = () =>
  requestJson<PublicAppSettings>('/api/runtime/onboarding/reset', { method: 'POST' });

export const getLanSession = () => requestJson<LanSessionInfo>('/api/lan/session');
export const getLanStatus = () => requestJson<LanStatus>('/api/lan/status');
export const toggleLanMode = (enabled: boolean, port?: number) =>
  requestJson<LanStatus>('/api/lan/toggle', {
    method: 'POST',
    body: JSON.stringify({ enabled, port })
  });
export const startLanPairing = () =>
  requestJson<{ pin: string; expiresAt: string }>('/api/lan/pair/start', { method: 'POST' });
export const verifyLanPin = (pin: string, deviceName: string) =>
  requestJson<{ ok: boolean; device: { id: string; name: string } }>('/api/lan/pair/verify', {
    method: 'POST',
    body: JSON.stringify({ pin, deviceName })
  });
export const revokeLanDevice = (id: string) =>
  requestJson<{ ok: boolean }>(`/api/lan/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const getSettings = () => requestJson<PublicAppSettings>('/api/settings');
export interface WorkspaceCheckpointSummary {
  id: string;
  createdAt: string;
  tool: string;
  root: string;
  status: 'pending' | 'applied' | 'undone';
  files: Array<{ relativePath: string; existed: boolean }>;
}

export const listCheckpoints = (limit = 50) =>
  requestJson<{ checkpoints: WorkspaceCheckpointSummary[] }>(
    `/api/checkpoints?limit=${encodeURIComponent(String(limit))}`
  );

export const undoCheckpoint = (id: string, force = false) =>
  requestJson<{ ok: true; restored: string[] }>(
    `/api/checkpoints/${encodeURIComponent(id)}/undo`,
    { method: 'POST', body: JSON.stringify({ force }) }
  );

export const updateSettings = (payload: UpdateSettingsPayload) =>
  requestJson<PublicAppSettings>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });

export const getMemoryFiles = () =>
  requestJson<{ files: MemoryFileEntry[]; corePromptTokens: number }>('/api/memory');
export const getMemoryFile = (filePath: string) =>
  requestJson<{ path: string; content: string; isDefault?: boolean }>(
    `/api/memory/file?path=${encodeURIComponent(filePath)}`
  );
export const saveMemoryFile = (filePath: string, content: string) =>
  requestJson<{ ok: boolean; path: string; isDefault?: boolean }>('/api/memory/file', {
    method: 'PUT',
    body: JSON.stringify({ path: filePath, content })
  });
export const restoreDefaultSoul = () =>
  requestJson<{ file: string; content: string }>('/api/soul/restore-default', { method: 'POST' });
export const clearCompletedReminders = () =>
  requestJson<{ removed: number; content: string }>('/api/reminders/clear-completed', { method: 'POST' });

export const getDueReminders = (peek = false) =>
  requestJson<{ due: ScheduledReminder[]; count: number }>(`/api/reminders/due${peek ? '?peek=1' : ''}`);
export const completeReminder = (query: string) =>
  requestJson<{ status: string; entry?: string }>('/api/reminders/complete', {
    method: 'POST',
    body: JSON.stringify({ query })
  });
export const snoozeReminder = (key: string, minutes = 15) =>
  requestJson<{ ok: boolean }>('/api/reminders/snooze', {
    method: 'POST',
    body: JSON.stringify({ key, minutes })
  });
export const getAssistantStats = () => requestJson<AssistantStats>('/api/assistant/stats');

export const sendTextChat = (payload: {
  chatId?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
}) =>
  requestJson<{ reply: string; chat: ChatThread }>('/api/chat/text', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

export const listChats = () => requestJson<{ chats: ChatThreadSummary[] }>('/api/chats');
export const getChat = (id: string) => requestJson<ChatThread>(`/api/chats/${encodeURIComponent(id)}`);
export const saveChat = (id: string, payload: Partial<ChatThread>) =>
  requestJson<ChatThread>(`/api/chats/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
export const deleteChat = (id: string) =>
  requestJson<{ ok: boolean; deleted: boolean }>(`/api/chats/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
export const searchChats = (q: string) =>
  requestJson<{ matches: ChatSearchMatch[] }>(`/api/chats/search?q=${encodeURIComponent(q)}`);

export const reflectChat = (payload: {
  chatId?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
}) =>
  requestJson<ReflectionOutcome>('/api/chat/reflect', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
export const applyReflection = (memoryFacts: string[], voiceCues: string[]) =>
  requestJson<{
    appliedMemoryFacts: string[];
    appliedVoiceCues: string[];
    previousMemoryContent: string;
    previousVoiceContent: string;
  }>('/api/reflection/apply', {
    method: 'POST',
    body: JSON.stringify({ memoryFacts, voiceCues })
  });
export const undoReflection = (previousMemoryContent?: string, previousVoiceContent?: string) =>
  requestJson<{ ok: boolean }>('/api/reflection/undo', {
    method: 'POST',
    body: JSON.stringify({ previousMemoryContent, previousVoiceContent })
  });

export const getMcpState = () =>
  requestJson<{ config?: McpConfig; statuses: McpServerStatus[] }>('/api/mcp');
export interface VoicePreset {
  file: string;
  name: string;
  description: string;
  language: 'en' | 'zh' | string;
}
export interface VoicesResponse {
  voices: string[];
  presets?: VoicePreset[];
  custom?: string[];
}
export const listVoices = () => requestJson<VoicesResponse>('/api/voices');
export const voicePreviewUrl = (name: string) =>
  `${getApiBase()}/api/voices/preview/${encodeURIComponent(name)}`;
export async function uploadVoiceFile(file: File): Promise<{ ok: boolean; filename: string; sizeBytes: number }> {
  const buf = await file.arrayBuffer();
  const resp = await fetch(`${getApiBase()}/api/voices`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'audio/wav',
      'X-Voice-Filename': file.name
    },
    body: buf
  });
  if (!resp.ok) {
    const body = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Upload failed (${resp.status})`);
  }
  return resp.json() as Promise<{ ok: boolean; filename: string; sizeBytes: number }>;
}
export const deleteVoiceFile = (name: string) =>
  requestJson<{ ok: boolean }>(`/api/voices/${encodeURIComponent(name)}`, { method: 'DELETE' });
export const saveMcpState = (config: McpConfig) =>
  requestJson<{ config: McpConfig; statuses: McpServerStatus[] }>('/api/mcp', {
    method: 'PUT',
    body: JSON.stringify(config)
  });
export const refreshMcpState = () =>
  requestJson<{ config?: McpConfig; statuses: McpServerStatus[] }>('/api/mcp/refresh', {
    method: 'POST'
  });
export const toggleMcpServer = (id: string, enabled: boolean) =>
  requestJson<{ config?: McpConfig; statuses: McpServerStatus[] }>(
    `/api/mcp/servers/${encodeURIComponent(id)}/toggle`,
    {
      method: 'POST',
      body: JSON.stringify({ enabled })
    }
  );

// ── Agent runs, skills, automations ─────────────────────────────────────────

export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface AgentStep {
  id: string;
  kind: 'tool_call' | 'tool_result' | 'approval' | 'answer' | 'error';
  at: string;
  name?: string;
  args?: Record<string, unknown>;
  content?: string;
  source?: 'builtin' | 'mcp';
  serverName?: string;
  stepNumber?: number;
}

export interface AgentPendingApproval {
  toolName: string;
  displayName: string;
  args: Record<string, unknown>;
  source: 'builtin' | 'mcp';
  serverName?: string;
  reason: string;
}

export interface AgentRun {
  id: string;
  title: string;
  goal: string;
  status: AgentRunStatus;
  createdAt: string;
  updatedAt: string;
  steps: AgentStep[];
  usedTools: Array<{ name: string; source: 'builtin' | 'mcp'; serverName?: string }>;
  modelSteps: number;
  source: 'ui' | 'automation' | 'api';
  automationId?: string;
  result?: string;
  error?: string;
  pendingApproval?: AgentPendingApproval;
  cancelRequested?: boolean;
}

export interface SkillRequirements {
  env: string[];
  bins: string[];
  anyBins: string[];
  config: string[];
  os: string[];
  always: boolean;
  primaryEnv?: string;
  envVars: Array<{ name: string; required: boolean; description?: string }>;
}

export interface SkillMetadata {
  name: string;
  description: string;
  dirName: string;
  filePath: string;
  updatedAt?: string;
  source?: 'local' | 'plugin';
  pluginName?: string;
  readOnly?: boolean;
  eligible?: boolean;
  missingRequirements?: string[];
  requirements?: SkillRequirements;
}

export interface SkillDetail {
  name: string;
  description: string;
  body: string;
  dirName?: string;
  filePath: string;
  source?: 'local' | 'plugin';
  pluginName?: string;
  readOnly?: boolean;
  eligible?: boolean;
  missingRequirements?: string[];
  requirements?: SkillRequirements;
}

export interface PluginMcpServerInfo {
  name: string;
  id: string;
  transport: 'stdio' | 'streamable-http';
  trust: 'full' | 'untrusted';
  command?: string;
  url?: string;
  mcpStatus: {
    id: string;
    name: string;
    enabled: boolean;
    requireConfirm: boolean;
    transport: 'stdio' | 'http';
    connected: boolean;
    error?: string;
    tools: Array<{ name: string; description: string; enabled: boolean; requireConfirm: boolean }>;
  } | null;
}

export interface InstalledPlugin {
  name: string;
  enabled: boolean;
  installedAt?: string;
  version?: string;
  description: string;
  author?: string;
  source?: { kind: 'catalog' | 'local' | 'git'; catalogName?: string; repo?: string; sha?: string; path?: string };
  path: string;
  skills: Array<{ name: string; qualifiedName: string; description: string }>;
  mcpServers: PluginMcpServerInfo[];
  hasLocalCommand?: boolean;
  error?: string;
  archivePath?: string;
}

export interface PluginCatalogEntry {
  name: string;
  repo: string;
  sha: string;
  description: string;
  category?: string;
  maintainer?: string;
  version?: string;
  docsUrl?: string;
  portable: boolean;
  removed?: boolean;
}

export interface PluginCatalogResult {
  entries: PluginCatalogEntry[];
  total: number;
  generatedAt?: string;
  sourceCommit?: string;
  fetchedAt?: string;
  cached: boolean;
  stale: boolean;
  catalogUrl: string;
}

export interface ClawHubSearchEntry {
  slug: string;
  owner: string;
  displayName: string;
  summary: string;
  version?: string;
  downloads?: number;
  official?: boolean;
  categories?: string[];
  canonicalUrl?: string;
  installReference?: string;
}

export interface ClawHubInstallResult {
  name: string;
  description: string;
  dirName: string;
  filePath: string;
  slug: string;
  owner: string;
  version?: string;
  sourceUrl?: string;
  archivedExisting?: string;
}

export type AutomationSchedule =
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; time: string }
  | { kind: 'once'; at: string }
  | { kind: 'cron'; expression: string };

export interface Automation {
  id: string;
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  nextRunAt: string;
  lastRunAt?: string;
  lastStatus?: 'ok' | 'error' | 'running';
  lastResult?: string;
  lastError?: string;
}

export const listAgentRuns = (limit = 30) =>
  requestJson<{ runs: AgentRun[] }>(`/api/agent/runs?limit=${limit}`);
export const createAgentRun = (goal: string, title?: string) =>
  requestJson<{ run: AgentRun }>('/api/agent/runs', {
    method: 'POST',
    body: JSON.stringify({ goal, title })
  });
export const getAgentRun = (id: string) =>
  requestJson<{ run: AgentRun }>(`/api/agent/runs/${encodeURIComponent(id)}`);
export const approveAgentRun = (
  id: string,
  approved: boolean,
  scope: 'once' | 'session' | 'always' = 'once'
) =>
  requestJson<{ run: AgentRun }>(`/api/agent/runs/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: JSON.stringify({ approved, scope })
  });
export const cancelAgentRun = (id: string) =>
  requestJson<{ run: AgentRun }>(`/api/agent/runs/${encodeURIComponent(id)}/cancel`, {
    method: 'POST'
  });
export const deleteAgentRun = (id: string) =>
  requestJson<{ deleted: boolean }>(`/api/agent/runs/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });

export const listSkills = () => requestJson<{ skills: SkillMetadata[] }>('/api/skills');
export const getSkill = (name: string) =>
  requestJson<{ skill: SkillDetail }>(`/api/skills/${encodeURIComponent(name)}`);
export const saveSkill = (name: string, description: string, body: string) =>
  requestJson<{ skill: SkillMetadata; created: boolean }>(
    `/api/skills/${encodeURIComponent(name)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ description, body })
    }
  );
export const deleteSkill = (name: string) =>
  requestJson<{ archived: boolean; archivePath?: string }>(
    `/api/skills/${encodeURIComponent(name)}`,
    { method: 'DELETE' }
  );

export const listPlugins = () =>
  requestJson<{ plugins: InstalledPlugin[]; approvals: { always: string[] }; catalogUrl: string }>(
    '/api/plugins'
  );
export const searchPluginCatalog = (params: {
  q?: string;
  category?: string;
  portable?: boolean;
  limit?: number;
  refresh?: boolean;
}) => {
  const query = new URLSearchParams();
  if (params.q) query.set('q', params.q);
  if (params.category) query.set('category', params.category);
  if (params.portable === false) query.set('portable', '0');
  if (params.limit) query.set('limit', String(params.limit));
  if (params.refresh) query.set('refresh', '1');
  return requestJson<PluginCatalogResult>(`/api/plugins/catalog?${query.toString()}`);
};
export const installPlugin = (payload: { catalogName?: string; localPath?: string }) =>
  requestJson<{ plugin: InstalledPlugin }>('/api/plugins/install', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
export const setPluginEnabled = (name: string, enabled: boolean) =>
  requestJson<{ plugin: InstalledPlugin }>(`/api/plugins/${encodeURIComponent(name)}/enable`, {
    method: 'POST',
    body: JSON.stringify({ enabled })
  });
export const removePlugin = (name: string) =>
  requestJson<{ removed: boolean; archivePath?: string }>(
    `/api/plugins/${encodeURIComponent(name)}`,
    { method: 'DELETE' }
  );
export const reloadPlugins = () =>
  requestJson<{ plugins: InstalledPlugin[] }>('/api/plugins/reload', { method: 'POST' });
export const searchClawHub = (q: string, limit = 20) =>
  requestJson<{ entries: ClawHubSearchEntry[]; query: string; source: string }>(
    `/api/clawhub/search?q=${encodeURIComponent(q)}&limit=${limit}`
  );
export const installClawHubSkill = (slug: string, owner: string) =>
  requestJson<{ skill: ClawHubInstallResult }>('/api/clawhub/install', {
    method: 'POST',
    body: JSON.stringify({ slug, owner })
  });
export const listApprovals = () => requestJson<{ always: string[] }>('/api/approvals');
export const revokeApproval = (toolName: string) =>
  requestJson<{ always: string[] }>(`/api/approvals/${encodeURIComponent(toolName)}`, {
    method: 'DELETE'
  });

export const listAutomations = () =>
  requestJson<{ automations: Automation[] }>('/api/automations');
export const createAutomation = (payload: {
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  enabled?: boolean;
}) =>
  requestJson<{ automation: Automation }>('/api/automations', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
export const updateAutomation = (
  id: string,
  patch: Partial<{ name: string; prompt: string; schedule: AutomationSchedule; enabled: boolean }>
) =>
  requestJson<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch)
  });
export const deleteAutomation = (id: string) =>
  requestJson<{ deleted: boolean }>(`/api/automations/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
export const runAutomationNow = (id: string) =>
  requestJson<{ run: AgentRun }>(`/api/automations/${encodeURIComponent(id)}/run`, {
    method: 'POST'
  });
