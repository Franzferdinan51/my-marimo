import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Square,
  Trash2,
  X
} from 'lucide-react';
import { ModalDialog } from './ModalDialog';
import { encodeQr, qrToSvgPath } from '../lib/qrCode';
import {
  cancelModelDownload,
  deleteVoiceFile,
  getEnvCheck,
  getAppInfo,
  getLanStatus,
  getMcpState,
  listVoices,
  refreshMcpState,
  revokeLanDevice,
  startLanPairing,
  startManagedRuntime,
  startModelDownload,
  stopManagedRuntime,
  toggleLanMode,
  toggleMcpServer,
  updateSettings,
  uploadVoiceFile,
  voicePreviewUrl,
  type EnvCheckResult,
  type LanStatus,
  type McpServerStatus,
  type OmniStatus,
  type PublicAppSettings,
  type RuntimeMode,
  type VoicePreset
} from '../lib/api';
import { playConnectChime, previewReminderSound, unlockAudio } from '../lib/alerts';
import { OmniAudioCapture } from '../lib/omniAudio';

interface SettingsModalProps {
  open: boolean;
  isLanClient: boolean;
  settings: PublicAppSettings;
  omniStatus: OmniStatus | null;
  onSettingsChange: (next: PublicAppSettings) => void;
  onRefreshStatus: () => void;
  onClose: () => void;
}

type TabId = 'runtime' | 'live' | 'permissions' | 'lan' | 'workspace' | 'memory' | 'mcp' | 'appearance';
type BrowserPermissionName = 'microphone' | 'camera' | 'notifications';
type BrowserPermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported' | 'unknown';

function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  isLanClient,
  settings,
  omniStatus,
  onSettingsChange,
  onRefreshStatus,
  onClose
}) => {
  const [agentStepsInput, setAgentStepsInput] = useState(String(settings.agentMaxSteps ?? 8));
  const [workspaceInput, setWorkspaceInput] = useState(settings.workspaceRoot ?? '');
  const [tab, setTab] = useState<TabId>(isLanClient ? 'live' : 'runtime');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [env, setEnv] = useState<EnvCheckResult | null>(null);
  const [lan, setLan] = useState<LanStatus | null>(null);
  const [mcpStatuses, setMcpStatuses] = useState<McpServerStatus[]>([]);
  const [voices, setVoices] = useState<string[]>([]);
  const [voicePresets, setVoicePresets] = useState<VoicePreset[]>([]);
  const [customVoices, setCustomVoices] = useState<string[]>([]);
  const voicePreviewRef = useRef<HTMLAudioElement | null>(null);
  const [voicePreviewError, setVoicePreviewError] = useState('');
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [permissions, setPermissions] = useState<Record<BrowserPermissionName, BrowserPermissionState>>({
    microphone: 'unknown',
    camera: 'unknown',
    notifications: 'unknown'
  });
  const [micTest, setMicTest] = useState<{
    state: 'idle' | 'testing' | 'ok' | 'error';
    message: string;
    level: number;
  }>({ state: 'idle', message: '', level: 0 });
  const [cameraTest, setCameraTest] = useState<{
    state: 'idle' | 'testing' | 'ok' | 'error';
    message: string;
  }>({ state: 'idle', message: '' });
  const [copiedPermissionPath, setCopiedPermissionPath] = useState(false);
  const micTestRef = useRef<OmniAudioCapture | null>(null);
  const micTestTimerRef = useRef<number | null>(null);
  const [busyMsg, setBusyMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [pinSecondsLeft, setPinSecondsLeft] = useState<number | null>(null);
  const [appInfo, setAppInfo] = useState<{ version?: string; bundle?: string } | null>(null);

  const applyVoiceList = (res: Awaited<ReturnType<typeof listVoices>>) => {
    setVoices(res.voices);
    setVoicePresets(res.presets ?? []);
    setCustomVoices(
      res.custom ?? res.voices.filter((file) => !(res.presets ?? []).some((preset) => preset.file === file))
    );
  };

  const loadVoices = async () => {
    applyVoiceList(await listVoices());
  };

  const refreshMicDevices = () => {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) {
      setMicDevices([]);
      return;
    }
    void md
      .enumerateDevices()
      .then((devices) => setMicDevices(devices.filter((d) => d.kind === 'audioinput')))
      .catch(() => setMicDevices([]));
  };

  const refreshPermissions = async () => {
    const next: Record<BrowserPermissionName, BrowserPermissionState> = {
      microphone: 'unknown',
      camera: 'unknown',
      notifications: 'unknown'
    };
    for (const name of ['microphone', 'camera', 'notifications'] as BrowserPermissionName[]) {
      try {
        if (!navigator.permissions?.query) throw new Error('unsupported');
        const status = await navigator.permissions.query({ name: name as PermissionName });
        next[name] = status.state as BrowserPermissionState;
        status.onchange = () => {
          void refreshPermissions();
        };
      } catch {
        if (name === 'notifications' && typeof Notification !== 'undefined') {
          const state = Notification.permission;
          next[name] = state === 'default' ? 'prompt' : state === 'granted' ? 'granted' : 'denied';
        } else {
          next[name] = 'unsupported';
        }
      }
    }
    setPermissions(next);
  };

  const clearMicTestTimer = () => {
    if (micTestTimerRef.current !== null) {
      window.clearTimeout(micTestTimerRef.current);
      micTestTimerRef.current = null;
    }
  };

  const handleTestMicrophone = async () => {
    clearMicTestTimer();
    micTestRef.current?.stop();
    micTestRef.current = null;
    setMicTest({ state: 'testing', message: 'Requesting microphone…', level: 0 });
    const capture = new OmniAudioCapture({
      onUnit: () => {},
      onLevel: (rms) => {
        if (micTestRef.current === capture) {
          setMicTest((prev) => (prev.state === 'testing' ? { ...prev, level: rms } : prev));
        }
      }
    });
    micTestRef.current = capture;
    try {
      await capture.start(settings.omniInputDeviceId || '');
      const label = capture.getTrackLabel();
      setMicTest({
        state: 'testing',
        message: label
          ? `Listening — ${label}. Say something to watch the level move.`
          : 'Listening. Say something to watch the level move.',
        level: 0
      });
      refreshMicDevices();
      void refreshPermissions();
      micTestTimerRef.current = window.setTimeout(() => {
        micTestTimerRef.current = null;
        capture.stop();
        if (micTestRef.current === capture) micTestRef.current = null;
        setMicTest({
          state: 'ok',
          message: label ? `Microphone works: ${label}` : 'Microphone works.',
          level: 0
        });
        void refreshPermissions();
      }, 4000);
    } catch (err) {
      capture.stop();
      if (micTestRef.current === capture) micTestRef.current = null;
      setMicTest({
        state: 'error',
        message: err instanceof Error ? err.message : 'Could not start the microphone.',
        level: 0
      });
      void refreshPermissions();
    }
  };

  const handleTestCamera = async () => {
    setCameraTest({ state: 'testing', message: 'Requesting camera…' });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      const label = stream.getVideoTracks()[0]?.label ?? '';
      for (const track of stream.getTracks()) track.stop();
      setCameraTest({
        state: 'ok',
        message: label ? `Camera works: ${label}` : 'Camera works.'
      });
      void refreshPermissions();
    } catch (err) {
      const name =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
      const message =
        name === 'NotAllowedError' || name === 'PermissionDeniedError'
          ? "Camera permission was denied. Allow camera in Windows Settings and Chrome's site controls, then try again."
          : name === 'NotFoundError' || name === 'DevicesNotFoundError'
            ? 'No camera was found. Plug one in and try again.'
            : name === 'NotReadableError' || name === 'TrackStartError'
              ? 'The camera is busy or could not start. Close other apps using it and try again.'
              : err instanceof Error
                ? err.message
                : 'Could not start the camera.';
      setCameraTest({ state: 'error', message });
      void refreshPermissions();
    }
  };

  const handleRequestNotifications = async () => {
    if (typeof Notification === 'undefined') {
      setPermissions((prev) => ({ ...prev, notifications: 'unsupported' }));
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setPermissions((prev) => ({
        ...prev,
        notifications: result === 'default' ? 'prompt' : result
      }));
    } catch {
      void refreshPermissions();
    }
  };

  const handleCopyPermissionPath = async () => {
    try {
      await navigator.clipboard.writeText('chrome://settings/content/microphone');
      setCopiedPermissionPath(true);
      window.setTimeout(() => setCopiedPermissionPath(false), 2000);
    } catch {
      setErrMsg('Could not copy the Chrome settings link; type it into a new Chrome tab instead.');
    }
  };

  const permissionLabel = (state: BrowserPermissionState): string => {
    switch (state) {
      case 'granted':
        return 'Allowed';
      case 'denied':
        return 'Blocked';
      case 'prompt':
        return 'Ask when used';
      case 'unsupported':
        return 'Not available here';
      default:
        return 'Checking…';
    }
  };

  useEffect(() => {
    setWorkspaceInput(settings.workspaceRoot ?? '');
  }, [settings.workspaceRoot]);

  useEffect(() => {
    setAgentStepsInput(String(settings.agentMaxSteps ?? 8));
  }, [settings.agentMaxSteps]);

  useEffect(() => {
    const expiresAt = lan?.activePin?.expiresAt;
    if (!expiresAt) {
      setPinSecondsLeft(null);
      return;
    }
    const update = () => {
      const secs = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
      setPinSecondsLeft(secs);
      if (secs === 0) {
        setLan((prev) => (prev ? { ...prev, activePin: null } : prev));
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [lan?.activePin?.expiresAt]);

  useEffect(() => {
    if (!open) return;
    refreshMicDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshMicDevices);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refreshMicDevices);
  }, [open]);

  useEffect(() => {
    if (!open) {
      micTestRef.current?.stop();
      micTestRef.current = null;
      clearMicTestTimer();
      setMicTest({ state: 'idle', message: '', level: 0 });
      setCameraTest({ state: 'idle', message: '' });
      return;
    }
    return () => {
      micTestRef.current?.stop();
      micTestRef.current = null;
      clearMicTestTimer();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setErrMsg('');
    setBusyMsg('');
    void refreshPermissions();
    void getAppInfo().then(setAppInfo).catch(() => {});
    void getMcpState()
      .then((res) => {
        setMcpStatuses(res.statuses);
      })
      .catch(() => {});
    if (isLanClient) {
      setTab('live');
      return;
    }
    void getEnvCheck().then(setEnv).catch(() => {});
    void getLanStatus().then(setLan).catch(() => {});
    void loadVoices().catch(() => {});
  }, [open, isLanClient]);

  if (!open) return null;

  const patch = async (partial: Parameters<typeof updateSettings>[0]) => {
    setErrMsg('');
    try {
      const next = await updateSettings(partial);
      onSettingsChange(next);
      onRefreshStatus();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Could not save settings.');
    }
  };

  const handleStartRuntime = async () => {
    setErrMsg('');
    setBusyMsg('Starting llama-omni-server & initializing omni context (may take ~30-90s)…');
    try {
      await startManagedRuntime();
      onRefreshStatus();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to start engine.');
    } finally {
      setBusyMsg('');
    }
  };

  const handleStopRuntime = async () => {
    setErrMsg('');
    try {
      await stopManagedRuntime();
      onRefreshStatus();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to stop engine.');
    }
  };

  const handleDownloadPack = async (provider: 'huggingface' | 'modelscope') => {
    setErrMsg('');
    try {
      await startModelDownload({ provider, modelDir: settings.omniModelDir });
      onRefreshStatus();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Could not start download.');
    }
  };

  const handleToggleLan = async () => {
    setErrMsg('');
    try {
      const next = await toggleLanMode(!lan?.enabled, settings.lanPort);
      setLan(next);
      onSettingsChange({ ...settings, lanModeEnabled: next.enabled, lanPort: next.port });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Could not toggle LAN HTTPS.');
    }
  };

  const handleStartPairing = async () => {
    setErrMsg('');
    try {
      const pin = await startLanPairing();
      setLan((prev) => (prev ? { ...prev, activePin: pin } : prev));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Could not start pairing.');
    }
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const primaryLanUrl = lan?.urls?.[0] ?? '';
  const pairingQr = primaryLanUrl ? encodeQr(primaryLanUrl) : null;
  const pairingQrSvg = pairingQr ? qrToSvgPath(pairingQr, 4) : null;
  const pinCountdown =
    pinSecondsLeft !== null
      ? `${Math.floor(pinSecondsLeft / 60)}:${String(pinSecondsLeft % 60).padStart(2, '0')}`
      : null;

  const dl = omniStatus?.runtime.download;
  const dlPct =
    dl && dl.bytesTotal > 0 ? Math.min(100, Math.round((dl.bytesDone / dl.bytesTotal) * 100)) : 0;

  return (
    <ModalDialog open={open} onClose={onClose} ariaLabelledBy="settings-dialog-title" className="modal-dialog-panel">
      <div className="modal-card settings-card">
        <div className="modal-header">
          <div>
            <h2 id="settings-dialog-title">Settings</h2>
            <p className="muted-text">
              My Marimo · MiniCPM-o 5.5 Assistant
              {appInfo?.version ? ` · v${appInfo.version}` : ''}
              {appInfo?.bundle ? ` · ${appInfo.bundle}` : ''}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={18} />
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-tabs" aria-label="Settings sections">
            {!isLanClient && (
              <button
                type="button"
                className={`tab-btn${tab === 'runtime' ? ' active' : ''}`}
                aria-current={tab === 'runtime' ? 'page' : undefined}
                onClick={() => setTab('runtime')}
              >
                Connection
              </button>
            )}
            <button
              type="button"
              className={`tab-btn${tab === 'live' ? ' active' : ''}`}
              aria-current={tab === 'live' ? 'page' : undefined}
              onClick={() => setTab('live')}
            >
              Voice &amp; Camera
            </button>
            <button
              type="button"
              className={`tab-btn${tab === 'permissions' ? ' active' : ''}`}
              aria-current={tab === 'permissions' ? 'page' : undefined}
              onClick={() => setTab('permissions')}
            >
              Permissions
            </button>
            {!isLanClient && (
              <button
                type="button"
                className={`tab-btn${tab === 'lan' ? ' active' : ''}`}
                aria-current={tab === 'lan' ? 'page' : undefined}
                onClick={() => setTab('lan')}
              >
                Phone Access
              </button>
            )}
            {!isLanClient && (
              <button
                type="button"
                className={`tab-btn${tab === 'workspace' ? ' active' : ''}`}
                aria-current={tab === 'workspace' ? 'page' : undefined}
                onClick={() => setTab('workspace')}
              >
                Workspace
              </button>
            )}
            <button
              type="button"
              className={`tab-btn${tab === 'memory' ? ' active' : ''}`}
              aria-current={tab === 'memory' ? 'page' : undefined}
              onClick={() => setTab('memory')}
            >
              Memory &amp; Reminders
            </button>
            <button
              type="button"
              className={`tab-btn${tab === 'mcp' ? ' active' : ''}`}
              aria-current={tab === 'mcp' ? 'page' : undefined}
              onClick={() => setTab('mcp')}
            >
              Connected Tools
            </button>
            <button
              type="button"
              className={`tab-btn${tab === 'appearance' ? ' active' : ''}`}
              aria-current={tab === 'appearance' ? 'page' : undefined}
              onClick={() => setTab('appearance')}
            >
              Appearance
            </button>
          </nav>

          <div className="settings-content">
            {errMsg && <p className="form-error" role="alert">{errMsg}</p>}
            {busyMsg && <p className="inline-note">{busyMsg}</p>}

            {tab === 'runtime' && !isLanClient && (
              <div className="settings-section">
                <h3>Connection Mode</h3>
                <p className="muted-text">
                  All three modes connect to an OpenBMB <strong>MiniCPM-o 5.5</strong> backend (or a gateway using its <code>/v1/realtime</code> protocol).
                </p>
                <div className="segmented">
                  {(
                    [
                      ['external-gateway', 'Gateway / API'],
                      ['external-engine', 'External Engine'],
                      ['managed', 'Managed Local']
                    ] as Array<[RuntimeMode, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={settings.runtimeMode === val ? 'active' : ''}
                      onClick={() => void patch({ runtimeMode: val })}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {settings.runtimeMode === 'external-gateway' && (
                  <div className="field-stack">
                    <label className="field-label" htmlFor="st-gw">WebSocket Gateway URL</label>
                    <input
                      id="st-gw"
                      className="text-input"
                      defaultValue={settings.omniGatewayUrl}
                      onBlur={(e) => void patch({ omniGatewayUrl: e.target.value })}
                      placeholder="ws://127.0.0.1:8066/v1/realtime"
                    />
                    <label className="field-label" htmlFor="st-key">
                      API Key {settings.hasOmniApiKey ? `(saved: ${settings.omniApiKeyPreview})` : '(optional)'}
                    </label>
                    <div className="inline-row">
                      <input
                        id="st-key"
                        type="password"
                        className="text-input"
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        placeholder="Paste key to update"
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          if (!apiKeyInput.trim()) return;
                          await patch({ omniApiKey: apiKeyInput.trim() });
                          setApiKeyInput('');
                        }}
                      >
                        Save
                      </button>
                      {settings.hasOmniApiKey && (
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => void patch({ clearOmniApiKey: true })}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {settings.runtimeMode === 'external-engine' && (
                  <div className="field-stack">
                    <label className="field-label" htmlFor="st-eng">llama-omni-server URL</label>
                    <input
                      id="st-eng"
                      className="text-input"
                      defaultValue={settings.omniEngineUrl}
                      onBlur={(e) => void patch({ omniEngineUrl: e.target.value })}
                      placeholder="http://127.0.0.1:19095"
                    />
                  </div>
                )}

                {settings.runtimeMode === 'managed' && (
                  <div className="field-stack">
                    <label className="field-label" htmlFor="st-dir">Model pack directory (10 GGUF files)</label>
                    <input
                      id="st-dir"
                      className="text-input"
                      defaultValue={settings.omniModelDir}
                      onBlur={(e) => void patch({ omniModelDir: e.target.value })}
                    />

                    <div className="status-box">
                      <div>
                        <strong>{env?.omniBinaryFound ? 'llama-omni-server found' : 'llama-omni-server missing'}</strong>
                        <p className="muted-text">
                          {env?.omniBinaryPath || 'Run "npm run fetch:omni" to build/install.'}
                        </p>
                      </div>
                      <div className="inline-row">
                        {omniStatus?.runtime.running ? (
                          <button type="button" className="btn-secondary" onClick={handleStopRuntime}>
                            <Square size={14} /> Stop
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={handleStartRuntime}
                            disabled={!env?.omniBinaryFound || !omniStatus?.modelPack.complete}
                          >
                            <Play size={14} /> Start
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="status-box">
                      <div>
                        <strong>
                          Model pack: {omniStatus?.modelPack.presentFiles ?? 0}/{omniStatus?.modelPack.totalFiles ?? 10} files
                        </strong>
                        <p className="muted-text">
                          {fmtBytes(omniStatus?.modelPack.bytesPresent ?? 0)} / {fmtBytes(omniStatus?.modelPack.bytesTotal ?? 0)}
                        </p>
                        {dl?.active && (
                          <div className="progress-wrap">
                            <div className="progress-bar" style={{ width: `${dlPct}%` }} />
                            <span className="muted-text">
                              {dl.currentFile} ({dlPct}%)
                            </span>
                          </div>
                        )}
                      </div>
                      <div className="inline-row">
                        {dl?.active ? (
                          <button type="button" className="btn-secondary" onClick={() => void cancelModelDownload()}>
                            Cancel
                          </button>
                        ) : !omniStatus?.modelPack.complete ? (
                          <>
                            <button type="button" className="btn-primary" onClick={() => void handleDownloadPack('huggingface')}>
                              <Download size={14} /> HuggingFace
                            </button>
                            <button type="button" className="btn-secondary" onClick={() => void handleDownloadPack('modelscope')}>
                              ModelScope
                            </button>
                          </>
                        ) : (
                          <span className="ok-badge"><Check size={14} /> Complete</span>
                        )}
                      </div>
                    </div>

                    <details className="advanced-details">
                      <summary>Advanced engine settings</summary>
                      <div className="inline-grid-2">
                        <div>
                          <label className="field-label" htmlFor="st-ncmoe">CPU memory offload (-ncmoe)</label>
                          <input
                            id="st-ncmoe"
                            type="number"
                            min={0}
                            max={64}
                            className="text-input"
                            placeholder={String(env?.hardware.recommendedMoeCpuLayers ?? 35)}
                            defaultValue={settings.omniMoeCpuLayers ?? ''}
                            onBlur={(e) => {
                              const raw = e.target.value.trim();
                              void patch({ omniMoeCpuLayers: raw === '' ? null : Number(raw) });
                            }}
                          />
                        </div>
                        <div>
                          <label className="field-label" htmlFor="st-port">Local server port</label>
                          <input
                            id="st-port"
                            type="number"
                            min={1024}
                            max={65535}
                            className="text-input"
                            defaultValue={settings.managedEnginePort}
                            onBlur={(e) => void patch({ managedEnginePort: Number(e.target.value) })}
                          />
                        </div>
                      </div>
                      <div>
                        <label className="field-label" htmlFor="st-context">Context size (tokens)</label>
                        <select
                          id="st-context"
                          className="text-input"
                          value={settings.omniContextSize}
                          onChange={(e) => void patch({ omniContextSize: Number(e.target.value) })}
                        >
                          <option value={4096}>4096 — light</option>
                          <option value={8192}>8192 — balanced</option>
                          <option value={16384}>16384 — default</option>
                          <option value={32768}>32768 — large</option>
                        </select>
                        <p className="muted-text">Used when the managed engine starts.</p>
                      </div>
                    </details>
                  </div>
                )}
              </div>
            )}

            {tab === 'live' && (
              <div className="settings-section">
                <h3>Voice &amp; Speech</h3>
                <div className="field-stack">
                  <label className="field-label">Reply &amp; voice language</label>
                  <div className="segmented">
                    {(
                      [
                        ['en', 'English'],
                        ['zh', 'Chinese (中文)'],
                        ['auto', 'Auto-match']
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={(settings.omniLanguage ?? 'en') === val ? 'active' : ''}
                        onClick={() => void patch({ omniLanguage: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="muted-text">
                    Applies to new conversations. End and restart an active call after changing language.
                  </p>
                </div>

                <label className="toggle-row">
                  <div>
                    <strong>Speak replies aloud</strong>
                    <span className="muted-text">Turn off for silent live captions only.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.omniUseTts ?? true}
                    onChange={(e) => void patch({ omniUseTts: e.target.checked })}
                  />
                </label>

                <div className="field-stack">
                  <label className="field-label" htmlFor="st-vol">
                    Voice output volume ({settings.omniOutputVolume ?? 100}%)
                  </label>
                  <input
                    id="st-vol"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={settings.omniOutputVolume ?? 100}
                    onChange={(e) => void patch({ omniOutputVolume: Number(e.target.value) })}
                  />
                </div>

                <label className="toggle-row">
                  <div>
                    <strong>Connection ready sound</strong>
                    <span className="muted-text">Play a gentle chime once the live channel finishes opening.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.omniConnectSound ?? true}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      void patch({ omniConnectSound: enabled });
                      if (enabled) {
                        void unlockAudio().then((ok) => {
                          if (ok) void playConnectChime(settings.omniOutputVolume ?? 100);
                        });
                      }
                    }}
                  />
                </label>

                {!isLanClient && (
                  <div className="field-stack">
                    <label className="field-label" htmlFor="st-voice">Reference voice (.wav)</label>
                    <select
                      id="st-voice"
                      className="text-input"
                      value={settings.omniVoiceFile || ''}
                      onChange={(e) => void patch({ omniVoiceFile: e.target.value })}
                    >
                      <option value="">Default MiniCPM-o 5.5 voice</option>
                      {voicePresets.length > 0 && (
                        <optgroup label={`Preset voices (${voicePresets.length})`}>
                          {voicePresets.map((preset) => (
                            <option key={preset.file} value={preset.file}>
                              {preset.name} — {preset.description}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {customVoices.length > 0 && (
                        <optgroup label="Your uploads">
                          {customVoices.map((v) => (
                            <option key={v} value={v}>{v}</option>
                          ))}
                        </optgroup>
                      )}
                      {voicePresets.length === 0 && customVoices.length === 0 && voices.map((v) => (
                        <option key={v} value={v}>{v}</option>
                      ))}
                    </select>
                    {settings.omniVoiceFile && (
                      <div className="field-stack">
                        <div className="inline-row">
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => {
                              const audio = voicePreviewRef.current;
                              if (!audio) return;
                              setVoicePreviewError('');
                              audio.currentTime = 0;
                              void audio
                                .play()
                                .catch(() => setVoicePreviewError('Could not play the preview. Check that the voice file exists and your output is not muted.'));
                            }}
                          >
                            <Play size={14} /> Play voice sample
                          </button>
                          <span className="muted-text">
                            {voicePresets.find((p) => p.file === settings.omniVoiceFile)?.description ||
                              'Custom reference clip'}
                          </span>
                        </div>
                        <audio
                          key={settings.omniVoiceFile}
                          ref={voicePreviewRef}
                          src={voicePreviewUrl(settings.omniVoiceFile)}
                          preload="none"
                        />
                        {voicePreviewError && (
                          <p className="form-error" role="alert">
                            {voicePreviewError}
                          </p>
                        )}
                      </div>
                    )}
                    <div className="inline-row">
                      <label className="btn-secondary btn-sm">
                        Upload .wav sample
                        <input
                          type="file"
                          accept=".wav,audio/wav"
                          hidden
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setErrMsg('');
                            try {
                              const up = await uploadVoiceFile(file);
                              applyVoiceList(await listVoices());
                              await patch({ omniVoiceFile: up.filename });
                              setVoicePreviewError('');
                            } catch (err) {
                              setErrMsg(err instanceof Error ? err.message : 'Upload failed.');
                            }
                          }}
                        />
                      </label>
                      {settings.omniVoiceFile && !voicePresets.some((p) => p.file === settings.omniVoiceFile) && (
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          onClick={async () => {
                            await deleteVoiceFile(settings.omniVoiceFile);
                            applyVoiceList(await listVoices());
                            await patch({ omniVoiceFile: '' });
                            setVoicePreviewError('');
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <p className="muted-text">
                      Custom voice cloning works in <strong>External Engine</strong> (direct <code>:19095</code>) or <strong>Managed Local</strong> mode. External Python gateways (<code>:8066</code>) ignore custom voice clips and always use the built-in voice.
                    </p>
                  </div>
                )}

                <h3>Camera &amp; Screen</h3>
                <p className="muted-text">
                  Shares a snapshot every second so Marimo can see what you&apos;re looking at.
                </p>

                <label className="toggle-row">
                  <div>
                    <strong>Turn on camera by default</strong>
                    <span className="muted-text">Start new calls with camera enabled instead of voice-only.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.omniVisionEnabled}
                    onChange={(e) => void patch({ omniVisionEnabled: e.target.checked })}
                  />
                </label>

                <div className="field-stack">
                  <label className="field-label" htmlFor="marimo-mic-device">
                    Microphone
                  </label>
                  <div className="inline-row">
                    <select
                      id="marimo-mic-device"
                      value={settings.omniInputDeviceId || ''}
                      onChange={(e) => void patch({ omniInputDeviceId: e.target.value })}
                    >
                      <option value="">System default microphone</option>
                      {micDevices.map((device, index) => (
                        <option key={device.deviceId || `mic-${index}`} value={device.deviceId}>
                          {device.label || `Microphone ${index + 1}`}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        refreshMicDevices();
                        void refreshPermissions();
                      }}
                    >
                      <RefreshCw size={14} /> Refresh
                    </button>
                  </div>
                  <span className="muted-text">
                    Pick the headset or mic you want calls to use. Device names appear after you grant
                    microphone permission once; use the Permissions tab to request access and test the mic.
                  </span>
                </div>

                <label className="toggle-row">
                  <div>
                    <strong>Start calls muted</strong>
                    <span className="muted-text">Join with the microphone muted; unmute from the dock when ready.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.omniStartMuted)}
                    onChange={(e) => void patch({ omniStartMuted: e.target.checked })}
                  />
                </label>

                <div className="field-stack">
                  <label className="field-label">Default camera</label>
                  <div className="segmented">
                    <button
                      type="button"
                      className={settings.omniCameraFacing === 'user' ? 'active' : ''}
                      onClick={() => void patch({ omniCameraFacing: 'user' })}
                    >
                      Front camera
                    </button>
                    <button
                      type="button"
                      className={settings.omniCameraFacing === 'environment' ? 'active' : ''}
                      onClick={() => void patch({ omniCameraFacing: 'environment' })}
                    >
                      Rear camera
                    </button>
                  </div>
                  <span className="muted-text">Used when a camera session starts; you can still flip it in the dock.</span>
                </div>

                <label className="toggle-row">
                  <div>
                    <strong>Let Marimo use tools (beta)</strong>
                    <span className="muted-text">
                      Allows Marimo to check reminders, notes, and connected apps while talking. Best on faster GPUs or hosted servers.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.omniFcEnabled}
                    onChange={(e) => void patch({ omniFcEnabled: e.target.checked })}
                  />
                </label>
              </div>
            )}

            {tab === 'permissions' && (
              <div className="settings-section">
                <h3>Permissions &amp; Access</h3>
                <p className="muted-text">
                  Check what the browser allows, grant access, and test the microphone without starting
                  a call. A successful test shows the live input level so you can confirm Marimo hears you.
                </p>

                <div className="permission-card">
                  <div className="permission-row">
                    <div>
                      <strong>Microphone</strong>
                      <span className="muted-text">Required for Talk and voice conversations.</span>
                    </div>
                    <span className={`perm-badge ${permissions.microphone}`}>
                      {permissionLabel(permissions.microphone)}
                    </span>
                  </div>
                  <div className="permission-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={micTest.state === 'testing'}
                      onClick={() => void handleTestMicrophone()}
                    >
                      {micTest.state === 'testing' ? 'Testing microphone…' : 'Allow & test microphone'}
                    </button>
                    <span className="muted-text">
                      Using:{' '}
                      {micDevices.find((d) => d.deviceId === settings.omniInputDeviceId)?.label ||
                        (settings.omniInputDeviceId
                          ? 'saved microphone (not detected right now)'
                          : 'System default microphone')}
                    </span>
                  </div>
                  {micTest.state !== 'idle' && (
                    <div className={`perm-result ${micTest.state}`} role={micTest.state === 'error' ? 'alert' : 'status'}>
                      <p>{micTest.message}</p>
                      {micTest.state === 'testing' && (
                        <div className="mic-level" aria-label="Microphone input level">
                          <div style={{ width: `${Math.min(100, Math.round(micTest.level * 100))}%` }} />
                        </div>
                      )}
                    </div>
                  )}
                  <span className="muted-text">
                    Change the input device in <strong>Voice &amp; Camera → Microphone</strong>.
                  </span>
                </div>

                <div className="permission-card">
                  <div className="permission-row">
                    <div>
                      <strong>Camera</strong>
                      <span className="muted-text">Used when a call or tool asks for video.</span>
                    </div>
                    <span className={`perm-badge ${permissions.camera}`}>
                      {permissionLabel(permissions.camera)}
                    </span>
                  </div>
                  <div className="permission-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={cameraTest.state === 'testing'}
                      onClick={() => void handleTestCamera()}
                    >
                      {cameraTest.state === 'testing' ? 'Testing camera…' : 'Allow & test camera'}
                    </button>
                  </div>
                  {cameraTest.state !== 'idle' && (
                    <div
                      className={`perm-result ${cameraTest.state}`}
                      role={cameraTest.state === 'error' ? 'alert' : 'status'}
                    >
                      <p>{cameraTest.message}</p>
                    </div>
                  )}
                </div>

                <div className="permission-card">
                  <div className="permission-row">
                    <div>
                      <strong>Notifications</strong>
                      <span className="muted-text">Reminders and alerts when the app is open.</span>
                    </div>
                    <span className={`perm-badge ${permissions.notifications}`}>
                      {permissionLabel(permissions.notifications)}
                    </span>
                  </div>
                  <div className="permission-actions">
                    <button type="button" className="btn-secondary" onClick={() => void handleRequestNotifications()}>
                      Allow notifications
                    </button>
                  </div>
                </div>

                <h4>If Windows or Chrome blocks access</h4>
                <ol className="permission-help">
                  <li>
                    In Windows open <strong>Settings → Privacy &amp; security → Microphone</strong>, and turn
                    on both <em>Let apps access your microphone</em> and <em>Let desktop apps access your
                    microphone</em>. Do the same under <strong>Camera</strong>.
                  </li>
                  <li>
                    In Chrome, open the My Marimo URL and click the icon left of the address bar → Site
                    settings → Microphone/Camera → <strong>Allow</strong>. The installed app has no address
                    bar: use the three-dot menu → Site settings, or open{' '}
                    <code>http://127.0.0.1:3456</code> in Chrome, allow access there, then reopen the app.
                  </li>
                  <li>Come back here and press <strong>Allow &amp; test microphone</strong> again.</li>
                </ol>
                <div className="inline-row">
                  <button type="button" className="btn-secondary" onClick={() => void handleCopyPermissionPath()}>
                    <Copy size={14} /> {copiedPermissionPath ? 'Copied' : 'Copy Chrome mic settings link'}
                  </button>
                  <span className="muted-text">Open a new Chrome tab and paste it into the address bar.</span>
                </div>
              </div>
            )}

            {tab === 'lan' && !isLanClient && (
              <div className="settings-section">
                <h3>Use on your phone</h3>
                <p className="muted-text">
                  Lets your phone connect securely on the same Wi-Fi network so you can use its mic and camera.
                </p>

                <label className="toggle-row">
                  <div>
                    <strong>Allow phone connection on this Wi-Fi</strong>
                    <span className="muted-text">Protected with a one-time 6-digit code</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(lan?.enabled)}
                    onChange={() => void handleToggleLan()}
                  />
                </label>

                {lan?.enabled && (
                  <>
                    <div className="status-box lan-qr-box">
                      {pairingQrSvg && (
                        <div className="qr-frame" aria-label={`QR code for ${primaryLanUrl}`}>
                          <svg
                            viewBox={pairingQrSvg.viewBox}
                            width="116"
                            height="116"
                            shapeRendering="crispEdges"
                            role="img"
                            aria-label="Scan to open My Marimo on your phone"
                          >
                            <rect width="100%" height="100%" fill="#ffffff" />
                            <path d={pairingQrSvg.d} fill="#142318" />
                          </svg>
                        </div>
                      )}
                      <div className="lan-url-col">
                        <strong><Smartphone size={14} aria-hidden="true" /> Open on your phone</strong>
                        {lan.urls.map((u, idx) => (
                          <div key={u} className="inline-row">
                            <p className="mono-url">{u}</p>
                            {idx === 0 && (
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => void handleCopyUrl(u)}
                              >
                                {copiedUrl ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                                {copiedUrl ? 'Copied' : 'Copy'}
                              </button>
                            )}
                          </div>
                        ))}
                        <details className="advanced-details">
                          <summary>Why does my phone show a security warning?</summary>
                          <p className="muted-text">
                            Because My Marimo runs privately on your home Wi-Fi instead of the public internet, it creates a local certificate that your phone doesn&apos;t recognize yet. You only need to continue past it once:
                          </p>
                          <ul className="cert-steps">
                            <li><strong>iPhone / Safari:</strong> Tap <em>Show Details</em> → <em>visit this website</em> → <em>Visit Website</em>.</li>
                            <li><strong>Android / Chrome:</strong> Tap <em>Advanced</em> → <em>Proceed to address (unsafe)</em>.</li>
                          </ul>
                        </details>

                        <details className="advanced-details" open>
                          <summary>iPhone Home Screen app says &quot;untrusted&quot;?</summary>
                          <p className="muted-text">
                            An installed iPhone home screen app will not let you continue past an untrusted certificate. Install this trust profile once in Safari, then enable full trust:
                          </p>
                          <ol className="cert-steps">
                            <li>
                              On the iPhone, open{' '}
                              <a
                                className="mono-url"
                                href={`${primaryLanUrl.replace(/\/$/, '')}/api/lan/ca.mobileconfig`}
                              >
                                {primaryLanUrl.replace(/\/$/, '')}/api/lan/ca.mobileconfig
                              </a>{' '}
                              in Safari and allow the profile download.
                            </li>
                            <li>Open <strong>Settings → General → VPN &amp; Device Management → My Marimo Local CA</strong> and install it.</li>
                            <li>Go to <strong>Settings → General → About → Certificate Trust Settings</strong> and turn on full trust for <strong>My Marimo Local CA</strong>.</li>
                            <li>Reopen the My Marimo Home Screen app (you may need to pair it again with a fresh code).</li>
                          </ol>
                        </details>
                      </div>
                    </div>

                    <div className="status-box">
                      <div>
                        <strong><ShieldCheck size={14} aria-hidden="true" /> Pairing code</strong>
                        {lan.activePin ? (
                          <div className="inline-row">
                            <p className="big-pin">{lan.activePin.pin}</p>
                            {pinCountdown && (
                              <span className="muted-text tabular-nums">Expires in {pinCountdown}</span>
                            )}
                          </div>
                        ) : (
                          <p className="muted-text">Generate a one-time 6-digit code valid for 5 minutes.</p>
                        )}
                      </div>
                      <button type="button" className="btn-primary" onClick={handleStartPairing}>
                        {lan.activePin ? 'New code' : 'Start pairing'}
                      </button>
                    </div>

                    <h4>Paired Devices</h4>
                    {lan.devices.length === 0 ? (
                      <p className="muted-text">No phones or tablets paired yet.</p>
                    ) : (
                      <div className="device-list">
                        {lan.devices.map((d) => (
                          <div key={d.id} className="device-row">
                            <div>
                              <strong>{d.name}</strong>
                              <span className="muted-text">Last seen {new Date(d.lastSeenAt).toLocaleString()}</span>
                            </div>
                            <button
                              type="button"
                              className="icon-btn danger"
                              aria-label={`Revoke ${d.name}`}
                              onClick={async () => {
                                await revokeLanDevice(d.id);
                                setLan(await getLanStatus());
                              }}
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {tab === 'memory' && (
              <div className="settings-section">
                <h3>Reflection &amp; Reminders</h3>
                <label className="field-label">Learning update mode</label>
                <div className="segmented">
                  {(
                    [
                      ['review', 'Review first'],
                      ['auto-summary', 'Auto-apply'],
                      ['quiet', 'Quiet']
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={settings.growthFeedbackMode === val ? 'active' : ''}
                      onClick={() => void patch({ growthFeedbackMode: val })}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="toggle-row">
                  <div>
                    <strong>Reminder alerts</strong>
                    <span className="muted-text">Notify when a scheduled reminder is due.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.reminderAlertsEnabled}
                    onChange={(e) => void patch({ reminderAlertsEnabled: e.target.checked })}
                  />
                </label>

                <label className="toggle-row">
                  <div>
                    <strong>Mute alert chime</strong>
                    <span className="muted-text">Visual banner only (always silent during live voice calls).</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.muteReminderSound}
                    onChange={(e) => void patch({ muteReminderSound: e.target.checked })}
                  />
                </label>

                <div className="field-stack">
                  <label className="field-label" htmlFor="reminder-poll-seconds">Reminder check interval</label>
                  <select
                    id="reminder-poll-seconds"
                    className="text-input"
                    value={settings.reminderPollSeconds}
                    onChange={(e) => void patch({ reminderPollSeconds: Number(e.target.value) })}
                  >
                    <option value={5}>Every 5 seconds</option>
                    <option value={15}>Every 15 seconds</option>
                    <option value={30}>Every 30 seconds</option>
                    <option value={60}>Every minute</option>
                  </select>
                  <span className="muted-text">How often this device checks for due reminders while the app is open.</span>
                </div>

                <div className="field-stack">
                  <label className="field-label">Reflection detail</label>
                  <div className="segmented">
                    {(
                      [
                        ['concise', 'Concise'],
                        ['detailed', 'Detailed']
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={settings.reflectionDetail === val ? 'active' : ''}
                        onClick={() => void patch({ reflectionDetail: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="muted-text">How much reflection writes into memory after a conversation.</p>
                </div>

                <div className="field-stack">
                  <label className="field-label" htmlFor="st-notif-sound">Reminder sound</label>
                  <div className="inline-row">
                    <select
                      id="st-notif-sound"
                      className="text-input"
                      value={settings.notificationSound}
                      onChange={(e) =>
                        void patch({
                          notificationSound: e.target.value as PublicAppSettings['notificationSound']
                        })
                      }
                    >
                      <option value="chime">Chime</option>
                      <option value="bell">Bell</option>
                      <option value="soft-ping">Soft ping</option>
                      <option value="none">None (silent)</option>
                    </select>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() =>
                        void previewReminderSound(
                          settings.notificationSound,
                          settings.notificationVolume
                        )
                      }
                    >
                      <Play size={14} /> Preview
                    </button>
                  </div>
                </div>

                <div className="field-stack">
                  <label className="field-label" htmlFor="st-notif-vol">
                    Notification volume ({settings.notificationVolume}%)
                  </label>
                  <input
                    id="st-notif-vol"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={settings.notificationVolume}
                    onChange={(e) => void patch({ notificationVolume: Number(e.target.value) })}
                  />
                </div>
              </div>
            )}

            {tab === 'mcp' && (
              <div className="settings-section">
                <div className="section-head">
                  <h3>Connected Tools</h3>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={async () => {
                      setErrMsg('');
                      try {
                        const res = await refreshMcpState();
                        setMcpStatuses(res.statuses);
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : 'Could not refresh tools.');
                      }
                    }}
                  >
                    <RefreshCw size={14} /> Refresh
                  </button>
                </div>
                <p className="muted-text">
                  Toggle connected tool servers below. Active tools are available when <strong>Let Marimo use tools</strong> is enabled in Voice &amp; Camera.
                </p>
                <details className="advanced-details">
                  <summary>Advanced setup (MCP config)</summary>
                  <p className="muted-text">
                    {isLanClient ? (
                      <>
                        Adding or editing Model Context Protocol servers in <code>data/mcp.json</code> is done on the host machine. You can toggle and refresh existing servers here.
                      </>
                    ) : (
                      <>
                        Configure Model Context Protocol servers in <code>data/mcp.json</code>, then press Refresh.
                      </>
                    )}
                  </p>
                </details>
                {mcpStatuses.length === 0 ? (
                  <p className="muted-text">No connected tools configured yet.</p>
                ) : (
                  <div className="device-list">
                    {mcpStatuses.map((s) => (
                      <div key={s.id} className="device-row">
                        <div>
                          <strong>{s.name}</strong>
                          <span className="muted-text">
                            {s.connected
                              ? `${s.tools.length} ${s.tools.length === 1 ? 'tool' : 'tools'}`
                              : s.error || 'Disconnected'}
                          </span>
                        </div>
                        <input
                          type="checkbox"
                          aria-label={`Enable ${s.name}`}
                          checked={s.enabled}
                          onChange={async (e) => {
                            setErrMsg('');
                            try {
                              const res = await toggleMcpServer(s.id, e.target.checked);
                              setMcpStatuses(res.statuses);
                            } catch (err) {
                              setErrMsg(err instanceof Error ? err.message : 'Could not update tool server.');
                            }
                          }}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'workspace' && !isLanClient && (
              <div className="settings-section">
                <h3>Workspace folder (Space)</h3>
                <p className="muted-text">
                  Optional folder the agent may read and edit with its confined file tools
                  (<code>list_dir</code>, <code>read_file</code>, <code>search_files</code>,{' '}
                  <code>write_file</code>, <code>edit_file</code>, <code>move_file</code>,{' '}
                  <code>delete_file</code>). Leave empty to turn the tools off. Changes ask for
                  confirmation where needed and keep undo checkpoints.
                </p>
                <p className="muted-text">
                  An <code>AGENTS.md</code> in the folder root is automatically loaded as agent instructions.
                </p>
                <label className="field-label" htmlFor="workspace-root-input">
                  Folder path
                </label>
                <div className="inline-field">
                  <input
                    id="workspace-root-input"
                    type="text"
                    value={workspaceInput}
                    placeholder="/path/to/your/project (or ~/project)"
                    onChange={(e) => setWorkspaceInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void patch({ workspaceRoot: workspaceInput.trim() })}
                  >
                    Save
                  </button>
                </div>
                <p className="muted-text">
                  The folder is created if missing. Absolute paths (or paths starting with{' '}
                  <code>~/</code>) only; the filesystem root is refused.
                </p>
                {settings.workspaceRoot && (
                  <div className="workspace-current">
                    <span className="muted-text">Active workspace</span>
                    <code>{settings.workspaceRoot}</code>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => void patch({ workspaceRoot: '' })}
                    >
                      Turn off
                    </button>
                  </div>
                )}

                <h3>Agent behavior</h3>
                <label className="toggle-row">
                  <div>
                    <strong>Allow shell commands</strong>
                    <span className="muted-text">
                      Adds the <code>run_command</code> tool so the agent can run tests, builds, git, and local scripts inside the workspace folder. Every command asks for approval; approval lasts only for the current run. Host-only; not available to paired LAN devices.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.agentShellEnabled)}
                    disabled={!settings.workspaceRoot}
                    onChange={(e) => void patch({ agentShellEnabled: e.target.checked })}
                  />
                </label>
                <label className="toggle-row">
                  <div>
                    <strong>Allow computer use</strong>
                    <span className="muted-text">
                      Adds the <code>computer_use</code> tool for screenshots, listing windows, launching apps/URLs, moving/clicking/scrolling, and typing keys. Every action asks for approval unless unattended mode is on. Host-only.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.agentComputerUseEnabled)}
                    onChange={(e) => void patch({ agentComputerUseEnabled: e.target.checked })}
                  />
                </label>
                <label className="toggle-row">
                  <div>
                    <strong>Unattended mode (skip approvals)</strong>
                    <span className="muted-text">
                      Agent runs and scheduled automations execute shell, file, and computer tools without pausing for approval. Use only on this trusted host; it can change files and control the desktop unattended. Host-only.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.agentAutonomousMode)}
                    onChange={(e) => void patch({ agentAutonomousMode: e.target.checked })}
                  />
                </label>
                <div className="field-stack">
                  <label className="field-label" htmlFor="st-agent-steps">
                    Max model steps per agent run
                  </label>
                  <input
                    id="st-agent-steps"
                    type="number"
                    min={1}
                    max={24}
                    className="text-input"
                    value={agentStepsInput}
                    onChange={(e) => setAgentStepsInput(e.target.value)}
                    onBlur={(e) => {
                      const trimmed = e.target.value.trim();
                      const parsed = Number(trimmed);
                      if (!trimmed || !Number.isFinite(parsed)) {
                        setAgentStepsInput(String(settings.agentMaxSteps ?? 8));
                        return;
                      }
                      const clamped = Math.min(24, Math.max(1, Math.round(parsed)));
                      setAgentStepsInput(String(clamped));
                      if (clamped !== (settings.agentMaxSteps ?? 8)) {
                        void patch({ agentMaxSteps: clamped });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                  />
                  <p className="muted-text">
                    Higher lets the agent chain more tool calls per request (1–24, default 8). Applies to agent runs and typed chat with tools.
                  </p>
                </div>
              </div>
            )}

            {tab === 'appearance' && (
              <>
                <div className="settings-section">
                  <h3>Theme</h3>
                  <p className="muted-text">Choose the base surface, then pick an accent color for buttons, glows, and highlights.</p>
                  <div className="segmented">
                    <button
                      type="button"
                      className={settings.theme === 'light' ? 'active' : ''}
                      onClick={() => void patch({ theme: 'light' })}
                    >
                      Light Moss
                    </button>
                    <button
                      type="button"
                      className={settings.theme === 'dark-moss' ? 'active' : ''}
                      onClick={() => void patch({ theme: 'dark-moss' })}
                    >
                      Dark Moss
                    </button>
                  </div>
                </div>

                <div className="settings-section">
                  <h3>Accent color</h3>
                  <div className="accent-swatches" role="group" aria-label="Accent color">
                    {(
                      [
                        ['moss', 'Moss'],
                        ['amber', 'Amber'],
                        ['ocean', 'Ocean'],
                        ['rose', 'Rose']
                      ] as Array<[PublicAppSettings['uiAccent'], string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`accent-swatch${settings.uiAccent === val ? ' active' : ''}`}
                        data-accent={val}
                        aria-pressed={settings.uiAccent === val}
                        onClick={() => void patch({ uiAccent: val })}
                      >
                        <span className="accent-swatch-dot" aria-hidden="true" />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-section">
                  <h3>Text size</h3>
                  <div className="segmented">
                    {(
                      [
                        ['compact', 'Compact'],
                        ['default', 'Default'],
                        ['large', 'Large']
                      ] as Array<[PublicAppSettings['uiFontScale'], string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={settings.uiFontScale === val ? 'active' : ''}
                        onClick={() => void patch({ uiFontScale: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-section">
                  <h3>Feel</h3>
                  <label className="toggle-row">
                    <div>
                      <strong>Reduce motion</strong>
                      <span className="muted-text">Tone down water animation, orb movement, and transitions.</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.uiReducedMotion)}
                      onChange={(e) => void patch({ uiReducedMotion: e.target.checked })}
                    />
                  </label>

                  <label className="toggle-row">
                    <div>
                      <strong>Compact chat bubbles</strong>
                      <span className="muted-text">Tighter transcript spacing so more messages fit on screen.</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.chatCompact)}
                      onChange={(e) => void patch({ chatCompact: e.target.checked })}
                    />
                  </label>

                  <label className="toggle-row">
                    <div>
                      <strong>Start with live captions on</strong>
                      <span className="muted-text">Show the speech bubble while Marimo talks. You can still toggle it from the dock.</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.chatShowCaptions)}
                      onChange={(e) => void patch({ chatShowCaptions: e.target.checked })}
                    />
                  </label>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </ModalDialog>
  );
};
