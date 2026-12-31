import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteChat,
  getChat,
  listChats,
  saveChat,
  searchChats,
  type StoredChatMessage
} from './chats.js';
import {
  VOICES_DIR,
  loadMcpConfig,
  loadSettings,
  saveMcpConfig,
  saveSettings,
  setMcpServerEnabled,
  setMcpToolConfirmOverride,
  toPublicSettings,
  type AppSettings,
  type McpConfig
} from './config.js';
import {
  isSafeVoiceFile,
  listAllVoices,
  presetForFile,
  resolveVoiceFile
} from './voices.js';
import tls from 'node:tls';
import {
  LAN_COOKIE_NAME,
  LanAuthManager,
  buildIosCaProfile,
  ensureLanCertificate,
  ensureTailscaleCertificate,
  ensureTailscaleServe,
  getTailscaleServeInfo,
  getAllowedLanOrigins,
  getLanIps,
  getTailscaleDnsName,
  isLanAdminRoute,
  readLanCaCertificate,
  refreshTailscaleInfo
} from './lan.js';
import { cleanupStaleLlamaServer } from './lifecycle.js';
import { McpManager } from './mcp.js';
import {
  buildOmniSystemPrompt,
  clearCompletedReminders,
  ensureDataDir,
  estimateCorePromptTokens,
  getAssistantStats,
  isDefaultSoulContent,
  listMemoryFiles,
  readMemoryFile,
  restoreDefaultSoul,
  setReminderCompleted,
  writeMemoryFile
} from './memory.js';
import {
  OMNI_WS_PATH,
  OmniBridgeManager,
  OmniBusyError,
  OmniUnreachableError,
  checkOmniBackendStatus
} from './omni-bridge.js';
import { isAllowedOrigin } from './origin.js';
import { resolveSafePhotoPath } from './photos.js';
import {
  applyReflectionSelections,
  generateReflection,
  ReflectionTimeoutError,
  undoReflectionSnapshot
} from './reflection.js';
import {
  buildGroundedGreeting,
  checkDueReminders,
  listDueReminders,
  snoozeReminder
} from './reminders.js';
import {
  DEFAULT_OMNI_MODEL_DIR,
  LlamaOmniManager,
  OMNI_MODEL_PACK,
  checkModelPack,
  runEnvCheck,
  type ModelProviderId
} from './runtime.js';
import { scheduleSelfRestart } from './restart.js';
import {
  formatMcpRoutingSection,
  formatTextToolPromptSection,
  getActiveTools,
  runTextChatWithTools,
  toOpenAiTools,
  type UnifiedTool
} from './tools.js';
import {
  AgentRunner,
  buildAgentSystemPrompt as composeAgentSystemPrompt,
  deleteAgentRun,
  getAgentRun,
  listAgentRuns,
  recoverInterruptedAgentRuns
} from './agent.js';
import {
  AutomationScheduler,
  createAutomation,
  deleteAutomation,
  loadAutomations,
  recoverStaleAutomationRuns,
  updateAutomation,
  type AutomationPatch
} from './automations.js';
import {
  archiveSkill,
  listSkills,
  loadSkillByName,
  saveSkill
} from './skills.js';
import {
  CATALOG_URL,
  getEffectiveMcpConfig,
  getInstalledPlugin,
  getPluginCatalogSearch,
  installPluginFromCatalog,
  installPluginFromLocalPath,
  listInstalledPlugins,
  removePlugin,
  setPluginEnabled,
  type InstalledPluginStatus
} from './plugins.js';
import { installClawHubSkill, searchClawHub } from './clawhub.js';
import { loadAlwaysAllowedTools, revokeToolAlways } from './approvals.js';
import {
  configuredWorkspaceRoot,
  listCheckpoints,
  prepareWorkspaceRoot,
  readWorkspaceInstructions,
  undoCheckpoint
} from './workspace.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIST_DIR = path.resolve(__dirname, '../../web/dist');
const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(WEB_DIST_DIR, '../../package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '';
  } catch {
    return '';
  }
})();

function currentWebBundle(): string {
  try {
    const html = fs.readFileSync(path.join(WEB_DIST_DIR, 'index.html'), 'utf8');
    const match = html.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
    return match ? match[0].replace('assets/', '') : '';
  } catch {
    return '';
  }
}

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3456);

const mcpManager = new McpManager();
const runtimeManager = new LlamaOmniManager();

async function loadEffectiveMcpConfig(): Promise<McpConfig> {
  return getEffectiveMcpConfig(await loadMcpConfig());
}

async function resyncEffectiveMcp(): Promise<McpConfig> {
  const effective = await loadEffectiveMcpConfig();
  await mcpManager.sync(effective);
  return effective;
}

async function listPluginsWithMcpStatus(): Promise<
  Array<InstalledPluginStatus & { mcpServers: Array<InstalledPluginStatus['mcpServers'][number] & { mcpStatus: ReturnType<McpManager['getStatuses']>[number] | null }> }>
> {
  const [plugins, effective] = await Promise.all([listInstalledPlugins(), loadEffectiveMcpConfig()]);
  const statuses = new Map(mcpManager.getStatuses(effective).map((status) => [status.id, status]));
  return plugins.map((plugin) => ({
    ...plugin,
    mcpServers: plugin.mcpServers.map((server) => ({
      ...server,
      mcpStatus: statuses.get(server.id) ?? null
    }))
  }));
}
const lanAuth = new LanAuthManager();
let lanServer: https.Server | null = null;
let activeLanPort: number | null = null;

const omniBridge = new OmniBridgeManager({
  loadSettings,
  loadMcpConfig: loadEffectiveMcpConfig,
  mcpManager,
  getManagedEngineUrl: () => runtimeManager.getManagedUrl(),
  setToolConfirmOverride: async (serverId, toolName, requireConfirm) => {
    await setMcpToolConfirmOverride(serverId, toolName, requireConfirm);
  }
});

const AGENT_MAX_STEPS = 8;

async function buildAgentPromptForTools(
  tools: UnifiedTool[],
  options?: { maxSteps?: number }
): Promise<string> {
  const [settings, mcpConfig, due] = await Promise.all([
    loadSettings(),
    loadEffectiveMcpConfig(),
    listDueReminders().catch(() => ({ due: [] }))
  ]);
  const dueLabels = due.due.map((r) => `${r.task} (due ${r.dueLabel})`);
  const routing = formatMcpRoutingSection(tools, mcpManager.getStatuses(mcpConfig));
  const workspaceRoot = configuredWorkspaceRoot(settings.workspaceRoot);
  const workspaceInstructions = workspaceRoot
    ? await readWorkspaceInstructions(workspaceRoot)
    : '';
  const base = await buildOmniSystemPrompt({
    mcpSection: routing || undefined,
    workspaceInstructions: workspaceInstructions || undefined,
    dueReminders: dueLabels,
    modality: 'text',
    fcEnabled: false,
    language: settings.omniLanguage
  });
  return composeAgentSystemPrompt(base, tools, {
    maxSteps: options?.maxSteps ?? settings.agentMaxSteps,
    toolCount: tools.length
  });
}

async function buildAgentAnswerPrompt(): Promise<string> {
  const [settings, due] = await Promise.all([
    loadSettings(),
    listDueReminders().catch(() => ({ due: [] }))
  ]);
  const dueLabels = due.due.map((r) => `${r.task} (due ${r.dueLabel})`);
  return buildOmniSystemPrompt({
    dueReminders: dueLabels,
    modality: 'text',
    fcEnabled: false,
    language: settings.omniLanguage
  });
}

const agentRunner = new AgentRunner({
  runTextTurn: (messages, options) =>
    omniBridge.runTextTurn(messages, {
      systemPrompt: options.systemPrompt,
      timeoutMs: options.timeoutMs,
      signal: options.signal
    }),
  buildTools: async (context) => {
    const [mcpConfig, settings] = await Promise.all([loadEffectiveMcpConfig(), loadSettings()]);
    const workspaceRoot = configuredWorkspaceRoot(settings.workspaceRoot);
    return getActiveTools(mcpManager, mcpConfig, {
      ...(context ?? {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(settings.agentShellEnabled ? { workspaceShellEnabled: true } : {}),
      ...(settings.agentComputerUseEnabled ? { computerUseEnabled: true } : {})
    });
  },
  buildSystemPrompt: (tools, options) => buildAgentPromptForTools(tools, options),
  buildAnswerSystemPrompt: () => buildAgentAnswerPrompt(),
  maxSteps: AGENT_MAX_STEPS,
  getMaxSteps: async () => (await loadSettings()).agentMaxSteps,
  isAutonomousMode: async () => (await loadSettings()).agentAutonomousMode,
  timeoutMs: 60_000
});

let automationScheduler: AutomationScheduler | null = null;

const app = express();

function isLanRequest(req: http.IncomingMessage): boolean {
  const localPort = req.socket.localPort;
  return activeLanPort !== null && localPort === activeLanPort;
}

const LAN_PUBLIC_PATHS = new Set([
  '/api/health',
  '/api/lan/pair/verify',
  '/api/lan/session',
  '/api/lan/ca.crt',
  '/api/lan/ca.mobileconfig'
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const extraOrigins =
    activeLanPort !== null ? getAllowedLanOrigins(activeLanPort) : new Set<string>();
  if (origin && !isAllowedOrigin(origin, extraOrigins)) {
    res.status(403).json({ error: 'Origin not allowed.' });
    return;
  }
  next();
});

app.use(
  cors({
    origin: (origin, callback) => {
      const extraOrigins =
        activeLanPort !== null ? getAllowedLanOrigins(activeLanPort) : new Set<string>();
      callback(null, !origin || isAllowedOrigin(origin, extraOrigins));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
  })
);
app.use(express.json({ limit: '2mb' }));

// Gate LAN HTTPS traffic behind paired device token; restrict admin routes to loopback.
app.use(async (req, res, next) => {
  if (!isLanRequest(req) || !req.path.startsWith('/api/')) {
    next();
    return;
  }
  if (LAN_PUBLIC_PATHS.has(req.path)) {
    next();
    return;
  }
  const device = await lanAuth.verifyRequestToken(req);
  if (!device) {
    res.status(401).json({ error: 'Device pairing required.', needsPairing: true });
    return;
  }
  if (isLanAdminRoute(req.method, req.path)) {
    res.status(403).json({ error: 'This setting can only be changed on the host machine.' });
    return;
  }
  res.locals.lanDevice = device;
  next();
});

// ── Health & Omni Status ───────────────────────────────────────────────────

// Public certificate downloads so phones can trust the local LAN HTTPS cert
// (needed before pairing and required by installed iOS Home Screen apps).
app.get('/api/lan/ca.crt', async (_req, res) => {
  try {
    const pem = await readLanCaCertificate();
    res.setHeader('Content-Type', 'application/x-x509-ca-cert');
    res.setHeader('Content-Disposition', 'attachment; filename="MyMarimoLocalCA.crt"');
    res.send(pem);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Certificate unavailable.' });
  }
});

app.get('/api/lan/ca.mobileconfig', async (_req, res) => {
  try {
    const pem = await readLanCaCertificate();
    res.setHeader('Content-Type', 'application/x-apple-aspen-config');
    res.setHeader('Content-Disposition', 'attachment; filename="MyMarimoLocalCA.mobileconfig"');
    res.send(buildIosCaProfile(pem));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Profile unavailable.' });
  }
});

app.post('/api/admin/restart', (req, res) => {
  if (isLanRequest(req)) {
    res.status(403).json({ error: 'Restart is only available on this host.' });
    return;
  }
  try {
    const info = scheduleSelfRestart();
    res.json({ ok: true, ...info });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/health', async (_req, res) => {
  const [mcpConfig, settings] = await Promise.all([loadEffectiveMcpConfig(), loadSettings()]);
  const workspaceRoot = configuredWorkspaceRoot(settings.workspaceRoot);
  const activeTools = settings.omniFcEnabled
    ? getActiveTools(
        mcpManager,
        mcpConfig,
        workspaceRoot
          ? {
              workspaceRoot,
              workspaceShellEnabled: settings.agentShellEnabled,
              computerUseEnabled: settings.agentComputerUseEnabled
            }
          : { computerUseEnabled: settings.agentComputerUseEnabled }
      )
    : [];
  const corePromptTokens = await estimateCorePromptTokens();
  const toolsChars =
    activeTools.length > 0 ? JSON.stringify(toOpenAiTools(activeTools)).length : 0;
  res.json({
    ok: true,
    service: 'my-marimo',
    edition: 'minicpm-o-5.5',
    version: APP_VERSION,
    bundle: currentWebBundle(),
    fcEnabled: settings.omniFcEnabled,
    activeToolCount: activeTools.length,
    promptOverheadTokens: corePromptTokens + Math.ceil(toolsChars / 4),
    corePromptTokens
  });
});

app.get('/api/omni/status', async (_req, res) => {
  const settings = await loadSettings();
  const backend = await checkOmniBackendStatus(settings, {
    managedEngineUrl: runtimeManager.getManagedUrl(),
    activeSession: omniBridge.getActiveSessionInfo()
  });
  const modelPack = await checkModelPack(settings.omniModelDir || DEFAULT_OMNI_MODEL_DIR);
  res.json({
    ...backend,
    runtime: runtimeManager.getStatus(),
    modelPack: {
      complete: modelPack.complete,
      presentFiles: modelPack.presentFiles,
      totalFiles: modelPack.totalFiles,
      bytesPresent: modelPack.bytesPresent,
      bytesTotal: modelPack.bytesTotal
    }
  });
});

app.post('/api/omni/session/force-close', async (_req, res) => {
  const closed = await omniBridge.forceCloseActive('force_closed_by_user');
  res.json({ ok: true, closed });
});

// ── Managed llama-omni-server runtime & model pack routes ──────────────────

app.get('/api/runtime/env-check', async (_req, res) => {
  try {
    const settings = await loadSettings();
    const result = await runEnvCheck(settings.omniModelDir || DEFAULT_OMNI_MODEL_DIR);
    res.json({ ...result, modelPackSpec: OMNI_MODEL_PACK });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/runtime/status', (_req, res) => {
  res.json({
    ...runtimeManager.getStatus(),
    activeSession: omniBridge.getActiveSessionInfo()
  });
});

app.post('/api/runtime/start', async (_req, res) => {
  try {
    const settings = await loadSettings();
    const status = await runtimeManager.start(settings);
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/runtime/stop', async (_req, res) => {
  try {
    await omniBridge.forceCloseActive('runtime_stopped');
    await runtimeManager.stop();
    res.json(runtimeManager.getStatus());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/runtime/models/download', async (req, res) => {
  try {
    const settings = await loadSettings();
    const body = (req.body ?? {}) as { provider?: ModelProviderId; modelDir?: string };
    const provider: ModelProviderId = body.provider === 'modelscope' ? 'modelscope' : 'huggingface';
    const modelDir =
      typeof body.modelDir === 'string' && body.modelDir.trim()
        ? body.modelDir.trim()
        : settings.omniModelDir || DEFAULT_OMNI_MODEL_DIR;

    if (modelDir !== settings.omniModelDir) {
      await saveSettings({ omniModelDir: modelDir });
    }
    void runtimeManager.startModelDownload(modelDir, provider);
    res.json({ ok: true, status: runtimeManager.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/runtime/models/download/cancel', (_req, res) => {
  const cancelled = runtimeManager.cancelDownload();
  res.json({ ok: true, cancelled, status: runtimeManager.getStatus() });
});

app.post('/api/runtime/onboarding/complete', async (_req, res) => {
  const saved = await saveSettings({ onboardingCompleted: true });
  res.json(toPublicSettings(saved));
});

app.post('/api/runtime/onboarding/reset', async (_req, res) => {
  const saved = await saveSettings({ onboardingCompleted: false });
  res.json(toPublicSettings(saved));
});

// ── Optional LAN HTTPS + Pairing Auth routes ───────────────────────────────

async function startLanServer(port: number): Promise<void> {
  if (lanServer && activeLanPort === port) return;
  await stopLanServer();
  const { cert, key } = await ensureLanCertificate();
  // Prefer a publicly trusted Tailscale (Let's Encrypt) certificate when the
  // client connects through the MagicDNS hostname; keep the local CA leaf for
  // LAN IPs and localhost via SNI.
  const tailscaleCert = await ensureTailscaleCertificate();
  const tlsOptions: https.ServerOptions = { cert, key };
  if (tailscaleCert) {
    const localContext = tls.createSecureContext({ cert, key });
    const tailscaleContext = tls.createSecureContext({
      cert: tailscaleCert.cert,
      key: tailscaleCert.key
    });
    const tailscaleHost = getTailscaleDnsName();
    tlsOptions.SNICallback = (servername, callback) => {
      if (tailscaleHost && servername.toLowerCase() === tailscaleHost) {
        callback(null, tailscaleContext);
      } else {
        callback(null, localContext);
      }
    };
  }
  const server = https.createServer(tlsOptions, app);
  server.on('upgrade', async (req, socket, head) => {
    const device = await lanAuth.verifyRequestToken(req);
    if (!device) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    omniBridge.handleUpgrade(req, socket, head, 'lan');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  lanServer = server;
  activeLanPort = port;
  try {
    await ensureTailscaleServe(port);
  } catch {
    // Tailscale Serve is optional; direct LAN HTTPS stays available.
  }
}

async function stopLanServer(): Promise<void> {
  if (!lanServer) return;
  const current = lanServer;
  lanServer = null;
  activeLanPort = null;
  await new Promise<void>((resolve) => current.close(() => resolve()));
}

app.get('/api/lan/session', async (req, res) => {
  const isLan = isLanRequest(req);
  if (!isLan) {
    res.json({ isLan: false, paired: true });
    return;
  }
  const device = await lanAuth.verifyRequestToken(req);
  res.json({ isLan: true, paired: Boolean(device), device: device ?? null });
});

app.get('/api/lan/status', async (_req, res) => {
  const settings = await loadSettings();
  await refreshTailscaleInfo();
  const ips = getLanIps();
  const urls = activeLanPort ? ips.map((ip) => `https://${ip}:${activeLanPort}/`) : [];
  const tailscaleDns = getTailscaleDnsName();
  if (activeLanPort && tailscaleDns) urls.push(`https://${tailscaleDns}:${activeLanPort}/`);
  const tailscaleServe = activeLanPort
    ? await getTailscaleServeInfo(activeLanPort)
    : { enabled: false, url: null, target: null };
  if (tailscaleServe.url && !urls.includes(`${tailscaleServe.url}/`)) {
    urls.push(`${tailscaleServe.url}/`);
  }
  res.json({
    enabled: activeLanPort !== null,
    configuredEnabled: settings.lanModeEnabled,
    port: activeLanPort ?? settings.lanPort,
    urls,
    tailscaleServe,
    activePin: lanAuth.getActivePin(),
    devices: await lanAuth.listDevices()
  });
});

app.post('/api/lan/toggle', async (req, res) => {
  const body = (req.body ?? {}) as { enabled?: boolean; port?: number };
  const settings = await loadSettings();
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : !settings.lanModeEnabled;
  const port =
    typeof body.port === 'number' && Number.isInteger(body.port) && body.port >= 1024 && body.port <= 65535
      ? body.port
      : settings.lanPort;

  try {
    if (enabled) {
      await startLanServer(port);
    } else {
      await stopLanServer();
    }
    await saveSettings({ lanModeEnabled: enabled, lanPort: port });
    const ips = getLanIps();
    const urls = activeLanPort ? ips.map((ip) => `https://${ip}:${activeLanPort}/`) : [];
    const tailscaleDns = getTailscaleDnsName();
    if (activeLanPort && tailscaleDns) urls.push(`https://${tailscaleDns}:${activeLanPort}/`);
    const tailscaleServe = activeLanPort
      ? await getTailscaleServeInfo(activeLanPort)
      : { enabled: false, url: null, target: null };
    if (tailscaleServe.url && !urls.includes(`${tailscaleServe.url}/`)) {
      urls.push(`${tailscaleServe.url}/`);
    }
    res.json({
      enabled: activeLanPort !== null,
      port: activeLanPort ?? port,
      urls,
      tailscaleServe,
      activePin: lanAuth.getActivePin(),
      devices: await lanAuth.listDevices()
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/lan/pair/start', (_req, res) => {
  const active = lanAuth.startPairing();
  res.json(active);
});

app.post('/api/lan/pair/verify', async (req, res) => {
  const body = (req.body ?? {}) as { pin?: string; deviceName?: string };
  const pin = typeof body.pin === 'string' ? body.pin : '';
  const deviceName = typeof body.deviceName === 'string' ? body.deviceName : 'Phone';
  const result = await lanAuth.verifyPin(pin, deviceName);
  if (!result.ok) {
    res.status(401).json({ error: result.error });
    return;
  }
  res.setHeader(
    'Set-Cookie',
    `${LAN_COOKIE_NAME}=${encodeURIComponent(result.token)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${60 * 60 * 24 * 90}`
  );
  res.json({ ok: true, device: result.device });
});

app.delete('/api/lan/devices/:id', async (req, res) => {
  const deleted = await lanAuth.revokeDevice(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }
  res.json({ ok: true });
});

// ── Reference voices (built-in presets in assets/voices/ + custom data/voices/) ──

app.get('/api/voices', async (_req, res) => {
  try {
    res.json(await listAllVoices());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/voices/preview/:name', async (req, res) => {
  try {
    const fullPath = await resolveVoiceFile(String(req.params.name ?? ''));
    if (!fullPath) {
      res.status(404).json({ error: 'Voice not found.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(fullPath, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ error: 'Voice not found.' });
      }
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post(
  '/api/voices',
  express.raw({ type: ['audio/wav', 'audio/x-wav', 'application/octet-stream'], limit: '5mb' }),
  async (req, res) => {
    try {
      const rawName = String(req.headers['x-voice-filename'] ?? 'custom-voice.wav');
      const cleaned = path.basename(rawName).replace(/[^a-zA-Z0-9_.-]/g, '_');
      const filename = cleaned.toLowerCase().endsWith('.wav') ? cleaned : `${cleaned}.wav`;
      if (!isSafeVoiceFile(filename)) {
        res.status(400).json({ error: 'Invalid voice filename. Use letters, numbers, dots, dashes or underscores.' });
        return;
      }
      if (presetForFile(filename)) {
        res.status(400).json({ error: 'That filename is reserved by a built-in preset. Rename your clip before uploading.' });
        return;
      }
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body) || body.length < 44 || body.subarray(0, 4).toString('ascii') !== 'RIFF') {
        res.status(400).json({ error: 'Please upload a valid .wav audio file (max 5 MB).' });
        return;
      }
      await fs.promises.mkdir(VOICES_DIR, { recursive: true });
      await fs.promises.writeFile(path.join(VOICES_DIR, filename), body);
      res.json({ ok: true, filename, sizeBytes: body.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
);

app.delete('/api/voices/:name', async (req, res) => {
  try {
    const safeName = path.basename(req.params.name).replace(/[^a-zA-Z0-9_.-]/g, '');
    if (!safeName.toLowerCase().endsWith('.wav')) {
      res.status(400).json({ error: 'Invalid voice filename.' });
      return;
    }
    if (presetForFile(safeName)) {
      res.status(400).json({ error: 'Preset voices cannot be removed. Pick another voice or upload a custom clip.' });
      return;
    }
    await fs.promises.unlink(path.join(VOICES_DIR, safeName)).catch(() => {});
    const settings = await loadSettings();
    if (settings.omniVoiceFile === safeName) {
      await saveSettings({ omniVoiceFile: '' });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Settings ───────────────────────────────────────────────────────────────

function redactLanSettings(publicSettings: ReturnType<typeof toPublicSettings>) {
  // Paired LAN clients cannot change host-only settings; don't disclose the
  // host's absolute workspace path, shell switch, or step budget in GET or PUT responses.
  const {
    workspaceRoot: _workspaceRoot,
    agentMaxSteps: _agentMaxSteps,
    agentShellEnabled: _agentShellEnabled,
    agentComputerUseEnabled: _agentComputerUseEnabled,
    agentAutonomousMode: _agentAutonomousMode,
    ...lanSettings
  } = publicSettings;
  return lanSettings;
}

app.get('/api/settings', async (req, res) => {
  const settings = await loadSettings();
  const publicSettings = toPublicSettings(settings);
  res.json(isLanRequest(req) ? redactLanSettings(publicSettings) : publicSettings);
});

app.put('/api/settings', async (req, res) => {
  try {
    const incoming = (req.body ?? {}) as Partial<AppSettings> & { clearOmniApiKey?: boolean };
    if (isLanRequest(req)) {
      delete incoming.omniApiKey;
      delete incoming.clearOmniApiKey;
      delete incoming.lanModeEnabled;
      delete incoming.lanPort;
      delete incoming.runtimeMode;
      delete incoming.omniModelDir;
      delete incoming.omniEngineUrl;
      delete incoming.omniGatewayUrl;
      delete incoming.workspaceRoot;
      delete incoming.agentMaxSteps;
      delete incoming.agentShellEnabled;
      delete incoming.agentComputerUseEnabled;
      delete incoming.agentAutonomousMode;
    }
    if (incoming.workspaceRoot !== undefined) {
      if (typeof incoming.workspaceRoot !== 'string') {
        res.status(400).json({ error: 'workspaceRoot must be a folder path string.' });
        return;
      }
      incoming.workspaceRoot = await prepareWorkspaceRoot(incoming.workspaceRoot);
    }
    const saved = await saveSettings(incoming);
    const publicSettings = toPublicSettings(saved);
    res.json(isLanRequest(req) ? redactLanSettings(publicSettings) : publicSettings);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/checkpoints', async (req, res) => {
  try {
    const limit = Number(req.query.limit ?? 50);
    res.json({ checkpoints: await listCheckpoints(Number.isFinite(limit) ? limit : 50) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/checkpoints/:id/undo', async (req, res) => {
  const id = String(req.params.id ?? '');
  const force = Boolean((req.body ?? {}).force);
  try {
    const result = await undoCheckpoint(id, { force });
    res.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message === 'Checkpoint not found.' ? 404 : /Undo blocked/.test(message) ? 409 : 400;
    res.status(status).json({ error: message });
  }
});

// ── Memory, Reminders & Assistant Stats ────────────────────────────────────

app.get('/api/memory', async (_req, res) => {
  try {
    const files = await listMemoryFiles();
    const corePromptTokens = await estimateCorePromptTokens();
    res.json({ files, corePromptTokens });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/memory/file', async (req, res) => {
  const relPath = typeof req.query.path === 'string' ? req.query.path : '';
  try {
    const content = await readMemoryFile(relPath);
    res.json({
      path: relPath,
      content,
      ...(relPath === 'SOUL.md' ? { isDefault: isDefaultSoulContent(content) } : {})
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/memory/file', async (req, res) => {
  const { path: relPath, content } = (req.body ?? {}) as { path?: string; content?: string };
  if (typeof relPath !== 'string' || typeof content !== 'string') {
    res.status(400).json({ error: 'Both "path" and "content" are required.' });
    return;
  }
  try {
    await writeMemoryFile(relPath, content);
    res.json({
      ok: true,
      path: relPath,
      ...(relPath === 'SOUL.md' ? { isDefault: isDefaultSoulContent(content) } : {})
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/soul/restore-default', async (_req, res) => {
  try {
    const restored = await restoreDefaultSoul();
    res.json(restored);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reminders/clear-completed', async (_req, res) => {
  try {
    const result = await clearCompletedReminders();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/reminders/due', async (req, res) => {
  try {
    const peek = req.query.peek === '1' || req.query.peek === 'true';
    const { due } = peek ? await listDueReminders() : await checkDueReminders();
    res.json({ due, count: due.length });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reminders/complete', async (req, res) => {
  const { query } = (req.body ?? {}) as { query?: string };
  if (typeof query !== 'string' || !query.trim()) {
    res.status(400).json({ error: '"query" is required.' });
    return;
  }
  try {
    const result = await setReminderCompleted(query, true);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reminders/snooze', async (req, res) => {
  const { key, minutes } = (req.body ?? {}) as { key?: string; minutes?: number };
  if (typeof key !== 'string' || !key.trim()) {
    res.status(400).json({ error: '"key" is required.' });
    return;
  }
  try {
    const result = await snoozeReminder(key, typeof minutes === 'number' ? minutes : 15);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/photos/:filename', async (req, res) => {
  let fullPath: string;
  try {
    fullPath = resolveSafePhotoPath(String(req.params.filename ?? ''));
  } catch {
    res.status(400).json({ error: 'Invalid photo filename.' });
    return;
  }
  try {
    await fs.promises.access(fullPath);
  } catch {
    res.status(404).json({ error: 'Photo not found.' });
    return;
  }
  const contentType = fullPath.endsWith('.png') ? 'image/png' : 'image/jpeg';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(fullPath);
});

app.get('/api/greeting', async (_req, res) => {
  try {
    const greeting = await buildGroundedGreeting();
    res.json({ greeting });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/assistant/stats', async (_req, res) => {
  try {
    res.json(await getAssistantStats());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Backwards-compatible alias
app.get('/api/companion/stats', async (_req, res) => {
  try {
    res.json(await getAssistantStats());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── MCP ────────────────────────────────────────────────────────────────────

app.get('/api/mcp', async (req, res) => {
  const config = await loadMcpConfig();
  const statuses = mcpManager.getStatuses(config);
  res.json(isLanRequest(req) ? { statuses } : { config, statuses });
});

app.put('/api/mcp', async (req, res) => {
  try {
    const incoming = (req.body ?? {}) as Partial<McpConfig>;
    const saved = await saveMcpConfig(incoming);
    const effective = await loadEffectiveMcpConfig();
    await mcpManager.sync(effective);
    res.json({ config: saved, statuses: mcpManager.getStatuses(saved) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/mcp/refresh', async (req, res) => {
  const effective = await resyncEffectiveMcp();
  const base = await loadMcpConfig();
  const statuses = mcpManager.getStatuses(base);
  res.json(isLanRequest(req) ? { statuses } : { config: base, statuses });
});

app.post('/api/mcp/servers/:id/toggle', async (req, res) => {
  const body = (req.body ?? {}) as { enabled?: unknown };
  if (typeof body.enabled !== 'boolean') {
    res.status(400).json({ error: '"enabled" boolean is required.' });
    return;
  }
  try {
    const saved = await setMcpServerEnabled(req.params.id, body.enabled);
    if (!saved) {
      res.status(404).json({ error: 'MCP server not found.' });
      return;
    }
    const effective = await loadEffectiveMcpConfig();
    await mcpManager.sync(effective);
    const statuses = mcpManager.getStatuses(saved);
    res.json(isLanRequest(req) ? { statuses } : { config: saved, statuses });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Plugins & Marketplace (Hermes catalog + ClawHub skills) ────────────────

app.get('/api/plugins', async (_req, res) => {
  try {
    const [plugins, always] = await Promise.all([listPluginsWithMcpStatus(), loadAlwaysAllowedTools()]);
    res.json({ plugins, approvals: { always }, catalogUrl: CATALOG_URL });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/plugins/catalog', async (req, res) => {
  try {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const category = typeof req.query.category === 'string' ? req.query.category : '';
    const portableParam = typeof req.query.portable === 'string' ? req.query.portable : '1';
    const portableOnly = !(portableParam === '0' || portableParam.toLowerCase() === 'false');
    const limit = Number(req.query.limit);
    const result = await getPluginCatalogSearch({
      query,
      category,
      portableOnly,
      limit: Number.isFinite(limit) ? limit : 40,
      refresh: req.query.refresh === '1' || req.query.refresh === 'true'
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/plugins/reload', async (_req, res) => {
  try {
    await resyncEffectiveMcp();
    res.json({ plugins: await listPluginsWithMcpStatus() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/plugins/install', async (req, res) => {
  const body = (req.body ?? {}) as { catalogName?: unknown; localPath?: unknown };
  const catalogName = typeof body.catalogName === 'string' ? body.catalogName.trim() : '';
  const localPath = typeof body.localPath === 'string' ? body.localPath.trim() : '';
  if (!catalogName && !localPath) {
    res.status(400).json({ error: 'Provide either "catalogName" or "localPath".' });
    return;
  }
  if (catalogName && localPath) {
    res.status(400).json({ error: 'Provide only one of "catalogName" or "localPath".' });
    return;
  }
  if (localPath && isLanRequest(req)) {
    res.status(403).json({ error: 'Local folder installs are host-only. Use the Hermes catalog on a paired device.' });
    return;
  }
  try {
    const installed = catalogName
      ? await installPluginFromCatalog(catalogName)
      : await installPluginFromLocalPath(localPath);
    await resyncEffectiveMcp();
    const enriched = (await listPluginsWithMcpStatus()).find((item) => item.name === installed.name) ?? installed;
    res.status(201).json({ plugin: enriched });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/plugins/:name/enable', async (req, res) => {
  const body = (req.body ?? {}) as { enabled?: unknown };
  if (typeof body.enabled !== 'boolean') {
    res.status(400).json({ error: '"enabled" boolean is required.' });
    return;
  }
  try {
    await setPluginEnabled(req.params.name, body.enabled);
    await resyncEffectiveMcp();
    const enriched = (await listPluginsWithMcpStatus()).find((item) => item.name === req.params.name);
    res.json({ plugin: enriched ?? (await getInstalledPlugin(req.params.name)) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/plugins/:name', async (req, res) => {
  try {
    const result = await removePlugin(req.params.name);
    await resyncEffectiveMcp();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/clawhub/search', async (req, res) => {
  try {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = Number(req.query.limit);
    res.json(await searchClawHub(query, Number.isFinite(limit) ? limit : 20));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/clawhub/install', async (req, res) => {
  const body = (req.body ?? {}) as { slug?: unknown; owner?: unknown };
  if (typeof body.slug !== 'string' || typeof body.owner !== 'string') {
    res.status(400).json({ error: '"slug" and "owner" strings are required.' });
    return;
  }
  try {
    const installed = await installClawHubSkill({ slug: body.slug, owner: body.owner });
    res.status(201).json({ skill: installed });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/approvals', async (_req, res) => {
  try {
    res.json({ always: await loadAlwaysAllowedTools() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/approvals/:toolName', async (req, res) => {
  try {
    const always = await revokeToolAlways(req.params.toolName);
    res.json({ always });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Agent Runs (Hermes-style goal loop with tools & approvals) ─────────────

app.get('/api/agent/runs', async (req, res) => {
  try {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 30;
    const runs = await listAgentRuns(limit);
    res.json({ runs });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/agent/runs', async (req, res) => {
  const body = (req.body ?? {}) as { goal?: unknown; title?: unknown };
  const goal = typeof body.goal === 'string' ? body.goal : '';
  const title = typeof body.title === 'string' ? body.title : undefined;
  if (!goal.trim()) {
    res.status(400).json({ error: '"goal" is required.' });
    return;
  }
  try {
    const run = await agentRunner.enqueuePrompt({ goal, title, source: 'ui' });
    res.status(202).json({ run });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/agent/runs/:id', async (req, res) => {
  try {
    const run = await getAgentRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Agent run not found.' });
      return;
    }
    res.json({ run });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/agent/runs/:id/approve', async (req, res) => {
  const body = (req.body ?? {}) as { approved?: unknown; scope?: unknown };
  if (typeof body.approved !== 'boolean') {
    res.status(400).json({ error: '"approved" boolean is required.' });
    return;
  }
  const scope = body.scope === undefined ? 'once' : body.scope;
  if (scope !== 'once' && scope !== 'session' && scope !== 'always') {
    res.status(400).json({ error: '"scope" must be "once", "session", or "always".' });
    return;
  }
  try {
    const run = await agentRunner.resolveApproval(req.params.id, body.approved, scope);
    if (!run) {
      res.status(404).json({ error: 'Agent run not found.' });
      return;
    }
    res.json({ run });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(message.includes('not waiting for approval') ? 409 : 400).json({ error: message });
  }
});

app.post('/api/agent/runs/:id/cancel', async (req, res) => {
  try {
    const run = await agentRunner.cancelRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Agent run not found.' });
      return;
    }
    res.json({ run });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/agent/runs/:id', async (req, res) => {
  try {
    const run = await getAgentRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Agent run not found.' });
      return;
    }
    if (run.status === 'queued' || run.status === 'running' || run.status === 'awaiting_approval') {
      res.status(409).json({ error: 'Cancel the run before deleting it.' });
      return;
    }
    const deleted = await deleteAgentRun(run.id);
    res.json({ deleted });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Skills (local Markdown skill CRUD) ────────────────────────────────────

app.get('/api/skills', async (_req, res) => {
  try {
    res.json({ skills: await listSkills() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/skills/:name', async (req, res) => {
  try {
    const skill = await loadSkillByName(req.params.name, { allowIneligible: true });
    if (!skill) {
      res.status(404).json({ error: 'Skill not found.' });
      return;
    }
    res.json({
      skill: {
        name: skill.name,
        description: skill.description,
        body: skill.body,
        dirName: skill.dirName ?? req.params.name,
        filePath: skill.filePath ?? `skills/${req.params.name}/SKILL.md`,
        ...(skill.source ? { source: skill.source } : {}),
        ...(skill.pluginName ? { pluginName: skill.pluginName } : {}),
        ...(skill.readOnly ? { readOnly: true } : {}),
        ...(skill.eligible !== undefined ? { eligible: skill.eligible } : {}),
        ...(skill.missingRequirements ? { missingRequirements: skill.missingRequirements } : {}),
        ...(skill.requirements ? { requirements: skill.requirements } : {})
      }
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/skills/:name', async (req, res) => {
  const body = (req.body ?? {}) as { description?: unknown; body?: unknown };
  if (typeof body.description !== 'string' || typeof body.body !== 'string') {
    res.status(400).json({ error: 'Both "description" and "body" strings are required.' });
    return;
  }
  try {
    const saved = await saveSkill({
      name: req.params.name,
      description: body.description,
      body: body.body
    });
    res.json({ skill: saved.skill, created: saved.created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/skills/:name', async (req, res) => {
  if (req.params.name.includes(':')) {
    res.status(400).json({ error: 'Plugin skills are read-only. Disable or remove the plugin instead.' });
    return;
  }
  try {
    const result = await archiveSkill(req.params.name);
    if (!result.archived) {
      res.status(404).json({ error: 'Skill not found.' });
      return;
    }
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Automations (scheduled autonomous agent runs) ─────────────────────────

app.get('/api/automations', async (_req, res) => {
  try {
    res.json({ automations: await loadAutomations() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/automations', async (req, res) => {
  const body = (req.body ?? {}) as {
    name?: unknown;
    prompt?: unknown;
    schedule?: unknown;
    enabled?: unknown;
  };
  try {
    const automation = await createAutomation({
      name: typeof body.name === 'string' ? body.name : '',
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      schedule: body.schedule as Parameters<typeof createAutomation>[0]['schedule'],
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined
    });
    res.status(201).json({ automation });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/automations/:id', async (req, res) => {
  const body = (req.body ?? {}) as {
    name?: unknown;
    prompt?: unknown;
    schedule?: unknown;
    enabled?: unknown;
  };
  const patch: AutomationPatch = {};
  if (typeof body.name === 'string') patch.name = body.name;
  if (typeof body.prompt === 'string') patch.prompt = body.prompt;
  if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
  if (body.schedule !== undefined) {
    patch.schedule = body.schedule as AutomationPatch['schedule'];
  }
  try {
    const automation = await updateAutomation(req.params.id, patch);
    if (!automation) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    res.json({ automation });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/automations/:id', async (req, res) => {
  try {
    const deleted = await deleteAutomation(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    res.json({ deleted });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/automations/:id/run', async (req, res) => {
  try {
    const automations = await loadAutomations();
    const automation = automations.find((item) => item.id === req.params.id);
    if (!automation) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    const run = await agentRunner.enqueuePrompt({
      goal: automation.prompt,
      title: automation.name,
      source: 'automation',
      automationId: automation.id
    });
    res.status(202).json({ run });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Typed text chat via turn_based WS mode ─────────────────────────────────

app.post('/api/chat/text', async (req, res) => {
  const body = (req.body ?? {}) as {
    chatId?: string;
    messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  };
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length === 0) {
    res.status(400).json({ error: 'At least one message is required.' });
    return;
  }

  try {
    const [settings, mcpConfig, due] = await Promise.all([
      loadSettings(),
      loadEffectiveMcpConfig(),
      listDueReminders().catch(() => ({ due: [] }))
    ]);
    const workspaceRoot = configuredWorkspaceRoot(settings.workspaceRoot);
    const workspaceInstructions =
      settings.omniFcEnabled && workspaceRoot
        ? await readWorkspaceInstructions(workspaceRoot)
        : '';
    const activeTools = settings.omniFcEnabled
      ? getActiveTools(
          mcpManager,
          mcpConfig,
          workspaceRoot
            ? {
                workspaceRoot,
                workspaceShellEnabled: settings.agentShellEnabled,
                computerUseEnabled: settings.agentComputerUseEnabled
              }
            : { computerUseEnabled: settings.agentComputerUseEnabled }
        )
      : [];
    const mcpSection = settings.omniFcEnabled
      ? [
          formatMcpRoutingSection(activeTools, mcpManager.getStatuses(mcpConfig)),
          formatTextToolPromptSection(activeTools)
        ]
          .filter(Boolean)
          .join('\n\n')
      : undefined;
    const dueLabels = due.due.map((r) => `${r.task} (due ${r.dueLabel})`);
    const [systemPrompt, answerSystemPrompt] = await Promise.all([
      buildOmniSystemPrompt({
        mcpSection,
        workspaceInstructions: workspaceInstructions || undefined,
        dueReminders: dueLabels,
        modality: 'text',
        fcEnabled: settings.omniFcEnabled,
        language: settings.omniLanguage
      }),
      settings.omniFcEnabled
        ? buildOmniSystemPrompt({
            dueReminders: dueLabels,
            modality: 'text',
            fcEnabled: false,
            language: settings.omniLanguage
          })
        : Promise.resolve(undefined)
    ]);

    const { reply, usedTools } = await runTextChatWithTools(messages, {
      tools: activeTools,
      systemPrompt,
      answerSystemPrompt,
      maxSteps: settings.agentMaxSteps,
      runTextTurn: (msgs, opts) =>
        omniBridge.runTextTurn(msgs, {
          systemPrompt: opts.systemPrompt,
          timeoutMs: opts.timeoutMs
        }),
      timeoutMs: 60_000
    });
    const stored: StoredChatMessage[] = [
      ...messages.map((m, idx) => ({
        id: `u-${Date.now()}-${idx}`,
        role: m.role,
        content: m.content
      })),
      {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: reply
      }
    ];
    const saved = await saveChat({
      id: body.chatId,
      mode: 'text',
      messages: stored
    });
    res.json({ reply, chat: saved, usedTools });
  } catch (err) {
    if (err instanceof OmniBusyError) {
      res.status(409).json({ error: err.message, code: 'session_busy' });
      return;
    }
    if (err instanceof OmniUnreachableError) {
      res.status(503).json({ error: err.message, code: 'backend_unreachable' });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Saved Sessions (Chats) ─────────────────────────────────────────────────

app.get('/api/chats', async (_req, res) => {
  try {
    const chats = await listChats();
    res.json({ chats });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/chats/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  try {
    const matches = await searchChats(q);
    res.json({ matches });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/chats/:id', async (req, res) => {
  try {
    const chat = await getChat(req.params.id);
    if (!chat) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    res.json(chat);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/chats/:id', async (req, res) => {
  const body = (req.body ?? {}) as {
    title?: string;
    mode?: 'text' | 'voice' | 'omni';
    messages?: StoredChatMessage[];
    reflectedAt?: string;
  };
  try {
    const saved = await saveChat({
      id: req.params.id,
      title: body.title,
      mode: body.mode,
      reflectedAt: body.reflectedAt,
      messages: Array.isArray(body.messages) ? body.messages : []
    });
    res.json(saved);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/chats/:id', async (req, res) => {
  try {
    const deleted = await deleteChat(req.params.id);
    res.json({ ok: true, deleted });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Reflection (with turn_based + deterministic fallback) ──────────────────

app.post('/api/chat/reflect', async (req, res) => {
  const body = (req.body ?? {}) as {
    chatId?: string;
    messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  };
  const messages = Array.isArray(body.messages) ? body.messages : [];
  try {
    const settings = await loadSettings();
    const outcome = await generateReflection(messages, settings, {
      runTextTurn: (msgs, opts) =>
        omniBridge.runTextTurn(msgs, {
          systemPrompt: opts.systemPrompt,
          timeoutMs: opts.timeoutMs,
          signal: opts.signal
        })
    });
    if (body.chatId) {
      const existing = await getChat(body.chatId).catch(() => null);
      if (existing) {
        await saveChat({
          ...existing,
          reflectedAt: new Date().toISOString()
        });
      }
    }
    res.json(outcome);
  } catch (err) {
    if (err instanceof ReflectionTimeoutError) {
      res.status(504).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reflection/apply', async (req, res) => {
  const { memoryFacts, voiceCues } = (req.body ?? {}) as {
    memoryFacts?: string[];
    voiceCues?: string[];
  };
  try {
    const applied = await applyReflectionSelections(
      Array.isArray(memoryFacts) ? memoryFacts : [],
      Array.isArray(voiceCues) ? voiceCues : []
    );
    res.json(applied);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reflection/undo', async (req, res) => {
  const { previousMemoryContent, previousVoiceContent } = (req.body ?? {}) as {
    previousMemoryContent?: string;
    previousVoiceContent?: string;
  };
  try {
    await undoReflectionSnapshot({ previousMemoryContent, previousVoiceContent });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ── Static SPA serving when web/dist is built ──────────────────────────────

if (fs.existsSync(WEB_DIST_DIR)) {
  app.use(
    express.static(WEB_DIST_DIR, {
      setHeaders: (res, filePath) => {
        // Icons and manifest should revalidate so cached HTML fallbacks or old
        // icon art don't stick after an upgrade.
        if (/\.(ico|png|json|js)$/i.test(filePath) && !filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      }
    })
  );
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === OMNI_WS_PATH) {
      next();
      return;
    }
    res.sendFile(path.join(WEB_DIST_DIR, 'index.html'));
  });
}

// ── Boot & Shutdown ────────────────────────────────────────────────────────

async function main(): Promise<void> {
  await ensureDataDir();
  await cleanupStaleLlamaServer();
  const recoveredRuns = await recoverInterruptedAgentRuns();
  if (recoveredRuns > 0) {
    console.log(`[my-marimo] Marked ${recoveredRuns} interrupted agent run(s) as failed`);
  }
  const recoveredAutomations = await recoverStaleAutomationRuns();
  if (recoveredAutomations > 0) {
    console.log(`[my-marimo] Marked ${recoveredAutomations} interrupted automation run(s) as errors`);
  }
  const [settings, mcpConfig] = await Promise.all([loadSettings(), loadEffectiveMcpConfig()]);
  void mcpManager.sync(mcpConfig);

  automationScheduler = new AutomationScheduler({
    tickMs: 30_000,
    runAutomation: async (automation) => {
      const run = await agentRunner.enqueuePrompt({
        goal: automation.prompt,
        title: automation.name,
        source: 'automation',
        automationId: automation.id
      });
      const finished = await agentRunner.waitForRun(run.id, 180_000);
      if (!finished) {
        return { error: 'Automation run timed out or disappeared.', runId: run.id };
      }
      if (finished.status === 'awaiting_approval') {
        await agentRunner.cancelRun(finished.id);
        return {
          error: 'Automation stopped: it requested tool approval, which automations cannot grant.',
          runId: run.id
        };
      }
      if (finished.status === 'failed') {
        return { error: finished.error ?? 'Agent run failed.', runId: run.id };
      }
      if (finished.status === 'cancelled') {
        return { error: finished.error ?? 'Agent run was cancelled.', runId: run.id };
      }
      if (finished.status !== 'done') {
        await agentRunner.cancelRun(finished.id);
        return {
          error: `Automation run did not finish within 180 seconds (status: ${finished.status}); it was cancelled.`,
          runId: run.id
        };
      }
      return { result: finished.result ?? 'Completed.', runId: run.id };
    },
    onError: (err) => {
      console.warn(`[my-marimo] Automation error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  automationScheduler.start();

  const server = http.createServer(app);
  server.on('upgrade', (req, socket, head) => {
    omniBridge.handleUpgrade(req, socket, head, 'local');
  });

  await new Promise<void>((resolve) => {
    server.listen(PORT, HOST, () => {
      console.log(`[my-marimo] Local server ready at http://${HOST}:${PORT}`);
      resolve();
    });
  });

  if (settings.lanModeEnabled) {
    try {
      await startLanServer(settings.lanPort);
      const ips = getLanIps();
      console.log(
        `[my-marimo] LAN HTTPS ready on ${ips.map((ip) => `https://${ip}:${settings.lanPort}/`).join(', ') || `port ${settings.lanPort}`}`
      );
    } catch (err) {
      console.warn(`[my-marimo] LAN HTTPS failed to start: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const shutdown = async () => {
    automationScheduler?.stop();
    automationScheduler = null;
    await omniBridge.forceCloseActive('server_shutdown');
    await runtimeManager.stop();
    await stopLanServer();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
