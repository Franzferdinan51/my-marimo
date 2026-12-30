import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Bot,
  Check,
  Clock,
  Download,
  Globe,
  Package,
  Play,
  Plus,
  Power,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X
} from 'lucide-react';
import { ModalDialog } from './ModalDialog';
import {
  approveAgentRun,
  cancelAgentRun,
  createAgentRun,
  createAutomation,
  deleteAgentRun,
  deleteAutomation,
  deleteSkill,
  getSkill,
  installClawHubSkill,
  installPlugin,
  listAgentRuns,
  listAutomations,
  listPlugins,
  listSkills,
  reloadPlugins,
  removePlugin,
  revokeApproval,
  runAutomationNow,
  saveSkill,
  searchClawHub,
  searchPluginCatalog,
  setPluginEnabled,
  undoCheckpoint,
  updateAutomation,
  type AgentRun,
  type AgentRunStatus,
  type Automation,
  type AutomationSchedule,
  type ClawHubSearchEntry,
  type InstalledPlugin,
  type PluginCatalogEntry,
  type SkillMetadata
} from '../lib/api';

interface AgentDrawerProps {
  open: boolean;
  onClose: () => void;
}

const WORKSPACE_FILE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'move_file',
  'delete_file',
  'run_command',
  'computer_use'
]);

type AgentTab = 'runs' | 'skills' | 'automations' | 'plugins';
type ScheduleKind = AutomationSchedule['kind'];

const STATUS_LABEL: Record<AgentRunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  awaiting_approval: 'Needs approval',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

function formatTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function describeSchedule(schedule: AutomationSchedule): string {
  if (schedule.kind === 'interval') {
    const m = schedule.minutes;
    if (m % 60 === 0 && m >= 60) {
      const h = m / 60;
      return `Every ${h} hour${h === 1 ? '' : 's'}`;
    }
    return `Every ${m} minute${m === 1 ? '' : 's'}`;
  }
  if (schedule.kind === 'daily') return `Daily at ${schedule.time}`;
  if (schedule.kind === 'cron') return `Cron ${schedule.expression}`;
  return `Once at ${formatTime(schedule.at)}`;
}

function stepLabel(step: AgentRun['steps'][number]): string {
  if (step.kind === 'tool_call') return `Tool call · ${step.name ?? 'tool'}`;
  if (step.kind === 'tool_result') return `Tool result · ${step.name ?? 'tool'}`;
  if (step.kind === 'approval') return 'Approval decision';
  if (step.kind === 'answer') return 'Final answer';
  return 'Error';
}

function truncate(text: string, max = 2400): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export const AgentDrawer: React.FC<AgentDrawerProps> = ({ open, onClose }) => {
  const [tab, setTab] = useState<AgentTab>('runs');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Runs
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [goal, setGoal] = useState('');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [startingRun, setStartingRun] = useState(false);
  const [busyRunId, setBusyRunId] = useState<string | null>(null);
  const [checkpointBusy, setCheckpointBusy] = useState<string | null>(null);
  const [undoConflicts, setUndoConflicts] = useState<Record<string, string>>({});
  const [undoneCheckpoints, setUndoneCheckpoints] = useState<Record<string, boolean>>({});

  // Skills
  const [skills, setSkills] = useState<SkillMetadata[]>([]);
  const [skillEditing, setSkillEditing] = useState<string | null>(null);
  const [skillName, setSkillName] = useState('');
  const [skillDescription, setSkillDescription] = useState('');
  const [skillBody, setSkillBody] = useState('');
  const [skillReadOnly, setSkillReadOnly] = useState(false);
  const [skillEligibility, setSkillEligibility] = useState<{
    eligible: boolean;
    missing: string[];
  } | null>(null);
  const [skillBusy, setSkillBusy] = useState(false);

  // Plugins & Marketplace
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const [approvedTools, setApprovedTools] = useState<string[]>([]);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogEntries, setCatalogEntries] = useState<PluginCatalogEntry[]>([]);
  const [catalogMeta, setCatalogMeta] = useState<{
    total: number;
    generatedAt?: string;
    fetchedAt?: string;
    cached?: boolean;
    stale?: boolean;
  } | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [pluginBusy, setPluginBusy] = useState<string | null>(null);
  const [clawQuery, setClawQuery] = useState('');
  const [clawEntries, setClawEntries] = useState<ClawHubSearchEntry[]>([]);
  const [clawLoading, setClawLoading] = useState(false);
  const [clawBusy, setClawBusy] = useState<string | null>(null);

  // Automations
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [autoName, setAutoName] = useState('');
  const [autoPrompt, setAutoPrompt] = useState('');
  const [autoKind, setAutoKind] = useState<ScheduleKind>('interval');
  const [autoMinutes, setAutoMinutes] = useState('60');
  const [autoTime, setAutoTime] = useState('09:00');
  const [autoCron, setAutoCron] = useState('0 9 * * *');
  const [autoOnce, setAutoOnce] = useState('');
  const [autoBusy, setAutoBusy] = useState(false);
  const [busyAutomationId, setBusyAutomationId] = useState<string | null>(null);

  const hasActiveRun = runs.some((run) => run.status === 'queued' || run.status === 'running');

  const refreshRuns = useCallback(async () => {
    const { runs: next } = await listAgentRuns(30);
    setRuns(next);
  }, []);

  const refreshSkills = useCallback(async () => {
    const { skills: next } = await listSkills();
    setSkills(next);
  }, []);

  const refreshAutomations = useCallback(async () => {
    const { automations: next } = await listAutomations();
    setAutomations(next);
  }, []);

  const refreshPlugins = useCallback(async () => {
    const data = await listPlugins();
    setPlugins(data.plugins);
    setApprovedTools(data.approvals.always);
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshRuns(), refreshSkills(), refreshAutomations(), refreshPlugins()]).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  }, [refreshRuns, refreshSkills, refreshAutomations, refreshPlugins]);

  const searchCatalog = useCallback(async (query: string, refresh = false) => {
    setCatalogLoading(true);
    setError('');
    try {
      const result = await searchPluginCatalog({ q: query, limit: 30, refresh });
      setCatalogEntries(result.entries);
      setCatalogMeta({
        total: result.total,
        generatedAt: result.generatedAt,
        fetchedAt: result.fetchedAt,
        cached: result.cached,
        stale: result.stale
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError('');
    setNotice('');
    void refreshAll();
  }, [open, refreshAll]);

  useEffect(() => {
    if (!open || tab !== 'plugins' || catalogLoaded) return;
    setCatalogLoaded(true);
    void searchCatalog('', false);
  }, [open, tab, catalogLoaded, searchCatalog]);

  useEffect(() => {
    if (!open || !hasActiveRun) return;
    const timer = window.setInterval(() => {
      void refreshRuns().catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [open, hasActiveRun, refreshRuns]);

  const clearFeedback = () => {
    setError('');
    setNotice('');
  };

  const handleUndoCheckpoint = async (id: string, force = false) => {
    setError('');
    setNotice('');
    setCheckpointBusy(id);
    try {
      const result = await undoCheckpoint(id, force);
      setNotice(`Restored ${result.restored.join(', ')} from the undo checkpoint.`);
      setUndoneCheckpoints((prev) => ({ ...prev, [id]: true }));
      setUndoConflicts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await refreshRuns();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      if (/Undo blocked/.test(message)) {
        setUndoConflicts((prev) => ({ ...prev, [id]: message }));
      }
    } finally {
      setCheckpointBusy(null);
    }
  };

  const checkpointIdForStep = (content?: string): string | null => {
    if (!content) return null;
    const match = content.match(/\[checkpoint:\s*(cp_[a-z0-9_]+)\]/);
    return match ? match[1] : null;
  };

  // ── Run actions ─────────────────────────────────────────────────────────

  const handleStartRun = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!goal.trim()) {
      setError('Describe the goal for the agent.');
      return;
    }
    clearFeedback();
    setStartingRun(true);
    try {
      const { run } = await createAgentRun(goal.trim());
      setRuns((prev) => [run, ...prev.filter((item) => item.id !== run.id)]);
      setSelectedRunId(run.id);
      setGoal('');
      setNotice('Agent run started. Tool calls and steps will appear here.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingRun(false);
    }
  };

  const handleApprove = async (
    runId: string,
    approved: boolean,
    scope: 'once' | 'session' | 'always' = 'once'
  ) => {
    clearFeedback();
    setBusyRunId(runId);
    try {
      const { run } = await approveAgentRun(runId, approved, scope);
      setRuns((prev) => prev.map((item) => (item.id === run.id ? run : item)));
      if (!approved) {
        setNotice('Tool denied; the agent is continuing without it.');
      } else if (scope === 'always') {
        setNotice('Tool approved and added to always-allowed tools. The agent is continuing.');
      } else if (scope === 'session') {
        setNotice('Tool approved for this server session. The agent is continuing.');
      } else {
        setNotice('Tool approved; the agent is continuing.');
      }
      if (scope === 'always') void refreshPlugins().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRunId(null);
    }
  };

  const handleCancelRun = async (runId: string) => {
    clearFeedback();
    setBusyRunId(runId);
    try {
      const { run } = await cancelAgentRun(runId);
      setRuns((prev) => prev.map((item) => (item.id === run.id ? run : item)));
      setNotice('Run cancelled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRunId(null);
    }
  };

  const handleDeleteRun = async (runId: string) => {
    if (!window.confirm('Delete this finished run record?')) return;
    clearFeedback();
    try {
      await deleteAgentRun(runId);
      setRuns((prev) => prev.filter((item) => item.id !== runId));
      if (selectedRunId === runId) setSelectedRunId(null);
      setNotice('Run record deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // ── Skill actions ───────────────────────────────────────────────────────

  const startNewSkill = () => {
    clearFeedback();
    setSkillEditing(null);
    setSkillReadOnly(false);
    setSkillEligibility(null);
    setSkillName('');
    setSkillDescription('');
    setSkillBody('');
  };

  const handleEditSkill = async (skill: SkillMetadata) => {
    clearFeedback();
    setSkillBusy(true);
    try {
      const { skill: detail } = await getSkill(skill.dirName);
      setSkillEditing(skill.dirName);
      setSkillReadOnly(Boolean(skill.readOnly || detail.readOnly));
      setSkillEligibility(
        detail.eligible === false
          ? { eligible: false, missing: detail.missingRequirements ?? [] }
          : { eligible: detail.eligible ?? true, missing: [] }
      );
      setSkillName(skill.readOnly ? detail.name : skill.dirName);
      setSkillDescription(detail.description);
      setSkillBody(detail.body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  const handleSaveSkill = async () => {
    if (skillReadOnly || skillEditing?.includes(':')) {
      setError('Plugin skills are read-only. Disable or remove the plugin instead.');
      return;
    }
    clearFeedback();
    if (!skillName.trim() || !skillDescription.trim() || !skillBody.trim()) {
      setError('Skill name, description, and instructions are required.');
      return;
    }
    setSkillBusy(true);
    try {
      const saved = await saveSkill(skillName, skillDescription, skillBody);
      await refreshSkills();
      setSkillEditing(saved.skill.dirName);
      setSkillName(saved.skill.name);
      setSkillDescription(saved.skill.description);
      setNotice(`${saved.created ? 'Created' : 'Updated'} skill "${saved.skill.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  const handleArchiveSkill = async () => {
    if (!skillEditing) return;
    if (!window.confirm(`Archive skill "${skillEditing}"? It moves to skills/.archive and can be restored from disk.`)) {
      return;
    }
    clearFeedback();
    setSkillBusy(true);
    try {
      const result = await deleteSkill(skillEditing);
      await refreshSkills();
      startNewSkill();
      setNotice(result.archivePath ? `Archived to ${result.archivePath}.` : 'Skill archived.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  // ── Automation actions ──────────────────────────────────────────────────

  const buildSchedule = (): AutomationSchedule | null => {
    if (autoKind === 'interval') {
      const minutes = Number(autoMinutes);
      if (!Number.isFinite(minutes) || minutes < 1) {
        setError('Interval must be at least 1 minute.');
        return null;
      }
      return { kind: 'interval', minutes: Math.round(minutes) };
    }
    if (autoKind === 'daily') {
      if (!/^\d{2}:\d{2}$/.test(autoTime)) {
        setError('Pick a daily time in HH:MM.');
        return null;
      }
      return { kind: 'daily', time: autoTime };
    }
    if (autoKind === 'cron') {
      const expression = autoCron.trim().replace(/\s+/g, ' ');
      if (expression.split(' ').length !== 5) {
        setError('Cron expression needs 5 fields: minute hour day-of-month month day-of-week.');
        return null;
      }
      return { kind: 'cron', expression };
    }
    const date = new Date(autoOnce);
    if (!autoOnce || Number.isNaN(date.getTime())) {
      setError('Pick a valid date and time for the one-time run.');
      return null;
    }
    if (date.getTime() <= Date.now()) {
      setError('One-time run must be in the future.');
      return null;
    }
    return { kind: 'once', at: date.toISOString() };
  };

  const handleCreateAutomation = async (event: React.FormEvent) => {
    event.preventDefault();
    clearFeedback();
    if (!autoName.trim() || !autoPrompt.trim()) {
      setError('Automation name and prompt are required.');
      return;
    }
    const schedule = buildSchedule();
    if (!schedule) return;
    setAutoBusy(true);
    try {
      const { automation } = await createAutomation({
        name: autoName.trim(),
        prompt: autoPrompt.trim(),
        schedule
      });
      setAutomations((prev) => [...prev.filter((item) => item.id !== automation.id), automation]);
      setAutoName('');
      setAutoPrompt('');
      setNotice(`Scheduled "${automation.name}" for ${formatTime(automation.nextRunAt)}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoBusy(false);
    }
  };

  const handleToggleAutomation = async (automation: Automation) => {
    clearFeedback();
    setBusyAutomationId(automation.id);
    try {
      const { automation: updated } = await updateAutomation(automation.id, {
        enabled: !automation.enabled
      });
      setAutomations((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAutomationId(null);
    }
  };

  const handleRunAutomationNow = async (automation: Automation) => {
    clearFeedback();
    setBusyAutomationId(automation.id);
    try {
      const { run } = await runAutomationNow(automation.id);
      setRuns((prev) => [run, ...prev.filter((item) => item.id !== run.id)]);
      setSelectedRunId(run.id);
      setTab('runs');
      setNotice(`Started "${automation.name}". Its run is open in the Runs tab.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAutomationId(null);
    }
  };

  const handleDeleteAutomation = async (automation: Automation) => {
    if (!window.confirm(`Delete automation "${automation.name}"?`)) return;
    clearFeedback();
    try {
      await deleteAutomation(automation.id);
      setAutomations((prev) => prev.filter((item) => item.id !== automation.id));
      setNotice('Automation deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // ── Plugin & marketplace actions ────────────────────────────────────────

  const handleInstallPlugin = async (name: string) => {
    clearFeedback();
    setPluginBusy(`install:${name}`);
    try {
      await installPlugin({ catalogName: name });
      await refreshPlugins();
      setNotice(`Installed "${name}". It is disabled by default — enable it when you are ready to load its skills and MCP servers.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPluginBusy(null);
    }
  };

  const handleTogglePlugin = async (plugin: InstalledPlugin) => {
    clearFeedback();
    setPluginBusy(`toggle:${plugin.name}`);
    try {
      await setPluginEnabled(plugin.name, !plugin.enabled);
      await Promise.all([refreshPlugins(), refreshSkills()]);
      setNotice(plugin.enabled ? `Disabled "${plugin.name}".` : `Enabled "${plugin.name}". Its skills and MCP servers are active.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPluginBusy(null);
    }
  };

  const handleRemovePlugin = async (plugin: InstalledPlugin) => {
    if (!window.confirm(`Archive plugin "${plugin.name}"? It moves under data/plugins/.archive and can be restored from disk.`)) {
      return;
    }
    clearFeedback();
    setPluginBusy(`remove:${plugin.name}`);
    try {
      const result = await removePlugin(plugin.name);
      await Promise.all([refreshPlugins(), refreshSkills()]);
      setNotice(result.archivePath ? `Archived to ${result.archivePath}.` : `Removed "${plugin.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPluginBusy(null);
    }
  };

  const handleReloadPlugins = async () => {
    clearFeedback();
    try {
      await reloadPlugins();
      await Promise.all([refreshPlugins(), refreshSkills()]);
      setNotice('Plugins reloaded and MCP servers resynced.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClawSearch = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!clawQuery.trim()) {
      setError('Enter a ClawHub skill search.');
      return;
    }
    setError('');
    setClawLoading(true);
    try {
      const result = await searchClawHub(clawQuery.trim(), 15);
      setClawEntries(result.entries);
      if (result.entries.length === 0) setNotice(`No ClawHub skills matched "${clawQuery.trim()}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setClawLoading(false);
    }
  };

  const handleClawInstall = async (entry: ClawHubSearchEntry) => {
    clearFeedback();
    setClawBusy(`${entry.owner}/${entry.slug}`);
    try {
      const { skill } = await installClawHubSkill(entry.slug, entry.owner);
      await refreshSkills();
      setNotice(`Installed ClawHub skill "${skill.name}" into Skills (${skill.filePath}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setClawBusy(null);
    }
  };

  const handleRevokeApproval = async (toolName: string) => {
    clearFeedback();
    try {
      const result = await revokeApproval(toolName);
      setApprovedTools(result.always);
      setNotice(`Revoked always-allow for ${toolName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      ariaLabelledBy="agent-drawer-title"
      className="modal-dialog-panel"
    >
      <div className="drawer-panel agent-drawer-panel">
        <div className="panel-header">
          <div className="modal-title-group">
            <div className="agent-mark" aria-hidden="true">
              <Bot size={17} />
            </div>
            <div>
              <h2 id="agent-drawer-title">Agent</h2>
              <p className="agent-subtitle">Goals, tools, skills, and scheduled runs</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close agent drawer">
            <X size={16} />
          </button>
        </div>

        <div className="panel-body agent-body">
          <div className="tabs-row">
            <button
              type="button"
              className={`pill-btn ${tab === 'runs' ? 'active' : ''}`}
              onClick={() => setTab('runs')}
            >
              Runs
            </button>
            <button
              type="button"
              className={`pill-btn ${tab === 'skills' ? 'active' : ''}`}
              onClick={() => setTab('skills')}
            >
              Skills ({skills.length})
            </button>
            <button
              type="button"
              className={`pill-btn ${tab === 'automations' ? 'active' : ''}`}
              onClick={() => setTab('automations')}
            >
              Automations ({automations.length})
            </button>
            <button
              type="button"
              className={`pill-btn ${tab === 'plugins' ? 'active' : ''}`}
              onClick={() => setTab('plugins')}
            >
              Plugins ({plugins.length})
            </button>
            <button
              type="button"
              className="pill-btn"
              onClick={() => void refreshAll()}
              title="Refresh runs, skills, automations, and plugins"
            >
              <RefreshCw size={12} aria-hidden="true" /> Refresh
            </button>
          </div>

          {error && (
            <div className="inline-error" role="alert">
              {error}
            </div>
          )}
          {notice && (
            <div className="inline-notice" role="status">
              {notice}
            </div>
          )}

          {tab === 'runs' && (
            <div className="agent-tab-panel">
              <form className="field-group" onSubmit={handleStartRun}>
                <label className="field-label" htmlFor="agent-goal-input">
                  Goal for a new agent run
                </label>
                <textarea
                  id="agent-goal-input"
                  className="code-textarea agent-goal-input"
                  rows={3}
                  placeholder="Example: Search my notes for what I said about the garden, then draft a short status summary."
                  value={goal}
                  onChange={(event) => setGoal(event.target.value)}
                  disabled={startingRun}
                />
                <div className="inline-row agent-form-row">
                  <button type="submit" className="pill-btn active" disabled={startingRun || !goal.trim()}>
                    <Play size={12} aria-hidden="true" />
                    {startingRun ? 'Starting…' : 'Start agent run'}
                  </button>
                  <span className="agent-hint">
                    Uses tools step by step on MiniCPM-o; confirmation-gated tools pause for your approval.
                  </span>
                </div>
              </form>

              {runs.length === 0 && (
                <p className="inline-note empty-note">
                  No agent runs yet. Start with a concrete goal; you will see every tool call and result.
                </p>
              )}

              <div className="agent-run-list">
                {runs.map((run) => {
                  const selected = selectedRunId === run.id;
                  const active = run.status === 'queued' || run.status === 'running';
                  return (
                    <article
                      key={run.id}
                      className={`agent-run-card${selected ? ' is-selected' : ''}`}
                    >
                      <div className="agent-run-head">
                        <button
                          type="button"
                          className="agent-run-toggle"
                          aria-expanded={selected}
                          onClick={() => setSelectedRunId(selected ? null : run.id)}
                        >
                          <span className="agent-run-title">{run.title}</span>
                          <span className={`agent-status is-${run.status}`}>{STATUS_LABEL[run.status]}</span>
                          <span className="agent-run-time">
                            {run.source === 'automation' ? 'Automation · ' : ''}
                            {formatTime(run.updatedAt)}
                          </span>
                        </button>
                        <div className="agent-run-actions">
                          {run.status === 'awaiting_approval' && (
                            <>
                              <button
                                type="button"
                                className="mini-action-btn"
                                disabled={busyRunId === run.id}
                                onClick={() => void handleApprove(run.id, true, 'once')}
                                title="Allow this one call only"
                              >
                                <Check size={12} aria-hidden="true" /> Allow once
                              </button>
                              <button
                                type="button"
                                className="mini-action-btn"
                                disabled={busyRunId === run.id}
                                onClick={() => void handleApprove(run.id, true, 'session')}
                                title="Allow this tool for the rest of this server session"
                              >
                                <ShieldCheck size={12} aria-hidden="true" /> Session
                              </button>
                              {!WORKSPACE_FILE_TOOLS.has(run.pendingApproval?.toolName ?? '') && (
                                <button
                                  type="button"
                                  className="mini-action-btn"
                                  disabled={busyRunId === run.id}
                                  onClick={() => void handleApprove(run.id, true, 'always')}
                                  title="Always allow this tool in future runs (manage in Plugins tab)"
                                >
                                  Always
                                </button>
                              )}
                              <button
                                type="button"
                                className="mini-action-btn btn-danger"
                                disabled={busyRunId === run.id}
                                onClick={() => void handleApprove(run.id, false, 'once')}
                              >
                                <X size={12} aria-hidden="true" /> Deny
                              </button>
                            </>
                          )}
                          {(active || run.status === 'awaiting_approval') && (
                            <button
                              type="button"
                              className="mini-action-btn"
                              disabled={busyRunId === run.id}
                              onClick={() => void handleCancelRun(run.id)}
                            >
                              <Square size={12} aria-hidden="true" /> Cancel
                            </button>
                          )}
                          {!active && run.status !== 'awaiting_approval' && (
                            <button
                              type="button"
                              className="mini-action-btn btn-danger"
                              onClick={() => void handleDeleteRun(run.id)}
                              title="Delete this run record"
                            >
                              <Trash2 size={12} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      {selected && (
                        <div className="agent-run-detail">
                          <div className="agent-goal-line">
                            <strong>Goal:</strong> {run.goal}
                          </div>
                          <div className="agent-run-meta">
                            <span>{run.modelSteps} model step{run.modelSteps === 1 ? '' : 's'}</span>
                            <span>{run.usedTools.length} tool{run.usedTools.length === 1 ? '' : 's'} used</span>
                            {run.usedTools.length > 0 && (
                              <span>{run.usedTools.map((tool) => tool.name).join(', ')}</span>
                            )}
                          </div>

                          {run.pendingApproval && (
                            <div className="agent-approval-box">
                              <div className="agent-approval-title">
                                Allow <code>{run.pendingApproval.displayName}</code>?
                              </div>
                              <p className="agent-hint">
                                {run.pendingApproval.reason} The run is paused until you choose.
                              </p>
                              <pre className="agent-step-pre">
                                {JSON.stringify(run.pendingApproval.args, null, 2)}
                              </pre>
                            </div>
                          )}

                          {run.steps.length > 0 && (
                            <div className="agent-steps">
                              {run.steps.map((step) => {
                                const checkpointId =
                                  step.kind === 'tool_result'
                                    ? checkpointIdForStep(step.content)
                                    : null;
                                const checkpointUndone = checkpointId
                                  ? Boolean(undoneCheckpoints[checkpointId])
                                  : false;
                                return (
                                  <div key={step.id} className={`agent-step is-${step.kind}`}>
                                    <div className="agent-step-head">
                                      <span>{stepLabel(step)}</span>
                                      <time>{formatTime(step.at)}</time>
                                    </div>
                                    {step.args && (
                                      <pre className="agent-step-pre">
                                        {truncate(JSON.stringify(step.args))}
                                      </pre>
                                    )}
                                    {step.content && (
                                      <pre className="agent-step-pre">{truncate(step.content)}</pre>
                                    )}
                                    {step.kind === 'tool_result' &&
                                      checkpointId &&
                                      !checkpointUndone && (
                                        <div className="agent-step-actions">
                                          <button
                                            type="button"
                                            className="btn btn-secondary btn-sm"
                                            disabled={checkpointBusy === checkpointId}
                                            onClick={() =>
                                              void handleUndoCheckpoint(checkpointId, false)
                                            }
                                          >
                                            {checkpointBusy === checkpointId
                                              ? 'Undoing…'
                                              : 'Undo file change'}
                                          </button>
                                          {undoConflicts[checkpointId] && (
                                            <button
                                              type="button"
                                              className="btn btn-secondary btn-sm"
                                              disabled={checkpointBusy === checkpointId}
                                              onClick={() =>
                                                void handleUndoCheckpoint(checkpointId, true)
                                              }
                                            >
                                              Force undo
                                            </button>
                                          )}
                                        </div>
                                      )}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {run.result && (
                            <div className="agent-result">
                              <div className="agent-result-label">Result</div>
                              <div className="agent-result-body">{run.result}</div>
                            </div>
                          )}
                          {run.error && !run.result && (
                            <div className="inline-error" role="alert">
                              {run.error}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'skills' && (
            <div className="agent-tab-panel agent-skills-panel">
              <div className="agent-split">
                <aside className="agent-list-col">
                  <button type="button" className="pill-btn active" onClick={startNewSkill}>
                    <Plus size={12} aria-hidden="true" /> New skill
                  </button>
                  {skills.length === 0 && (
                    <p className="inline-note">No skills installed yet.</p>
                  )}
                  {skills.map((skill) => (
                    <button
                      key={skill.dirName}
                      type="button"
                      className={`agent-list-item${skillEditing === skill.dirName ? ' active' : ''}`}
                      onClick={() => void handleEditSkill(skill)}
                    >
                      <strong>
                        {skill.name}
                        {skill.readOnly && <span className="plugin-badge">plugin</span>}
                        {skill.eligible === false && (
                          <span className="plugin-badge unavailable">unavailable</span>
                        )}
                      </strong>
                      <span>{skill.description}</span>
                    </button>
                  ))}
                </aside>

                <section className="agent-editor-col field-group">
                  <label className="field-label" htmlFor="skill-name-input">
                    Skill name <span className="agent-hint">(becomes a lowercase slug)</span>
                  </label>
                  <input
                    id="skill-name-input"
                    className="text-input"
                    value={skillName}
                    onChange={(event) => setSkillName(event.target.value)}
                    placeholder="daily-review"
                    disabled={skillBusy || skillEditing !== null}
                  />
                  <label className="field-label" htmlFor="skill-description-input">
                    When to load it
                  </label>
                  <input
                    id="skill-description-input"
                    className="text-input"
                    value={skillDescription}
                    onChange={(event) => setSkillDescription(event.target.value)}
                    placeholder="Use for an evening review of notes and reminders."
                    maxLength={200}
                    disabled={skillBusy || skillReadOnly}
                  />
                  <label className="field-label" htmlFor="skill-body-input">
                    Instructions (Markdown)
                  </label>
                  <textarea
                    id="skill-body-input"
                    className="code-textarea"
                    rows={12}
                    value={skillBody}
                    onChange={(event) => setSkillBody(event.target.value)}
                    placeholder="# Daily review&#10;&#10;1. Read today's note.&#10;2. Check open reminders.&#10;3. Summarize."
                    disabled={skillBusy || skillReadOnly}
                  />
                  <div className="inline-row">
                    {!skillReadOnly && (
                      <button
                        type="button"
                        className="pill-btn active"
                        onClick={() => void handleSaveSkill()}
                        disabled={skillBusy || !skillName.trim() || !skillDescription.trim() || !skillBody.trim()}
                      >
                        <Save size={12} aria-hidden="true" /> Save skill
                      </button>
                    )}
                    {skillEditing && !skillReadOnly && (
                      <button
                        type="button"
                        className="mini-action-btn btn-danger"
                        onClick={() => void handleArchiveSkill()}
                        disabled={skillBusy}
                      >
                        <Archive size={12} aria-hidden="true" /> Archive
                      </button>
                    )}
                  </div>
                  {skillEligibility && !skillEligibility.eligible && (
                    <div className="inline-error" role="alert">
                      Skill is unavailable on this machine — missing:{' '}
                      {skillEligibility.missing.join(', ') || 'requirements not met'}. It is hidden
                      from the agent prompt and <code>load_skill</code> refuses it until its{' '}
                      <code>metadata.openclaw.requires</code> are satisfied.
                    </div>
                  )}
                  <p className="agent-hint">
                    {skillReadOnly
                      ? 'This skill comes from an installed plugin and is read-only. Disable or remove the plugin in the Plugins tab to unload it.'
                      : 'Skills are plain Markdown under data/skills/. The agent sees only the name and description until it calls load_skill. Add metadata.openclaw.requires (env, bins, anyBins, config, os) to gate a skill to machines that can run it.'}
                  </p>
                </section>
              </div>
            </div>
          )}

          {tab === 'automations' && (
            <div className="agent-tab-panel">
              <form className="field-group agent-auto-form" onSubmit={handleCreateAutomation}>
                <div className="inline-grid-2">
                  <div className="field-group">
                    <label className="field-label" htmlFor="auto-name-input">
                      Automation name
                    </label>
                    <input
                      id="auto-name-input"
                      className="text-input"
                      value={autoName}
                      onChange={(event) => setAutoName(event.target.value)}
                      placeholder="Morning digest"
                      disabled={autoBusy}
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label" htmlFor="auto-kind-select">
                      Schedule
                    </label>
                    <select
                      id="auto-kind-select"
                      className="text-input"
                      value={autoKind}
                      onChange={(event) => setAutoKind(event.target.value as ScheduleKind)}
                      disabled={autoBusy}
                    >
                      <option value="interval">Every N minutes</option>
                      <option value="daily">Daily at a time</option>
                      <option value="cron">Cron expression</option>
                      <option value="once">Once at a date/time</option>
                    </select>
                  </div>
                </div>

                {autoKind === 'interval' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="auto-minutes-input">
                      Minutes
                    </label>
                    <input
                      id="auto-minutes-input"
                      className="text-input"
                      type="number"
                      min={1}
                      max={43200}
                      value={autoMinutes}
                      onChange={(event) => setAutoMinutes(event.target.value)}
                      disabled={autoBusy}
                    />
                  </div>
                )}
                {autoKind === 'daily' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="auto-time-input">
                      Local time
                    </label>
                    <input
                      id="auto-time-input"
                      className="text-input"
                      type="time"
                      value={autoTime}
                      onChange={(event) => setAutoTime(event.target.value)}
                      disabled={autoBusy}
                    />
                  </div>
                )}
                {autoKind === 'cron' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="auto-cron-input">
                      Cron expression
                    </label>
                    <input
                      id="auto-cron-input"
                      className="text-input"
                      value={autoCron}
                      onChange={(event) => setAutoCron(event.target.value)}
                      placeholder="0 9 * * 1-5"
                      disabled={autoBusy}
                    />
                    <p className="agent-hint">
                      Five fields in server local time: minute (0-59), hour (0-23), day of month
                      (1-31), month (1-12), day of week (0-7, Sunday is 0 or 7). Supports * lists
                      (1,15), ranges (1-5), and steps (*/15).
                    </p>
                  </div>
                )}
                {autoKind === 'once' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="auto-once-input">
                      Date &amp; time
                    </label>
                    <input
                      id="auto-once-input"
                      className="text-input"
                      type="datetime-local"
                      value={autoOnce}
                      onChange={(event) => setAutoOnce(event.target.value)}
                      disabled={autoBusy}
                    />
                  </div>
                )}

                <div className="field-group">
                  <label className="field-label" htmlFor="auto-prompt-input">
                    Agent prompt
                  </label>
                  <textarea
                    id="auto-prompt-input"
                    className="code-textarea agent-goal-input"
                    rows={2}
                    value={autoPrompt}
                    onChange={(event) => setAutoPrompt(event.target.value)}
                    placeholder="Review today's notes and open reminders, then save a concise digest to today's note."
                    disabled={autoBusy}
                  />
                </div>
                <div className="inline-row">
                  <button
                    type="submit"
                    className="pill-btn active"
                    disabled={autoBusy || !autoName.trim() || !autoPrompt.trim()}
                  >
                    <Clock size={12} aria-hidden="true" />
                    {autoBusy ? 'Scheduling…' : 'Schedule automation'}
                  </button>
                  <span className="agent-hint">
                    Scheduled runs use the same tool loop; prompts never run while the app is closed.
                  </span>
                </div>
              </form>

              {automations.length === 0 && (
                <p className="inline-note empty-note">
                  No automations yet. Schedule a recurring agent goal and see its last result here.
                </p>
              )}

              <div className="agent-run-list">
                {automations.map((automation) => (
                  <article key={automation.id} className="agent-run-card">
                    <div className="agent-run-head">
                      <div className="agent-run-toggle agent-auto-heading">
                        <span className="agent-run-title">{automation.name}</span>
                        <span className={`agent-status ${automation.enabled ? 'is-done' : 'is-cancelled'}`}>
                          {automation.enabled ? 'Enabled' : 'Paused'}
                        </span>
                        <span className="agent-run-time">{describeSchedule(automation.schedule)}</span>
                      </div>
                      <div className="agent-run-actions">
                        <button
                          type="button"
                          className="mini-action-btn"
                          disabled={busyAutomationId === automation.id}
                          onClick={() => void handleRunAutomationNow(automation)}
                          title="Run this automation now"
                        >
                          <Play size={12} aria-hidden="true" /> Run now
                        </button>
                        <button
                          type="button"
                          className="mini-action-btn"
                          disabled={busyAutomationId === automation.id}
                          onClick={() => void handleToggleAutomation(automation)}
                        >
                          {automation.enabled ? 'Pause' : 'Resume'}
                        </button>
                        <button
                          type="button"
                          className="mini-action-btn btn-danger"
                          disabled={busyAutomationId === automation.id}
                          onClick={() => void handleDeleteAutomation(automation)}
                          title="Delete automation"
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <div className="agent-auto-detail">
                      <div className="agent-goal-line">
                        <strong>Prompt:</strong> {automation.prompt}
                      </div>
                      <div className="agent-run-meta">
                        <span>Next: {formatTime(automation.nextRunAt)}</span>
                        {automation.lastRunAt && <span>Last: {formatTime(automation.lastRunAt)}</span>}
                        {automation.lastStatus && <span>Status: {automation.lastStatus}</span>}
                      </div>
                      {automation.lastResult && (
                        <pre className="agent-step-pre">{truncate(automation.lastResult, 1200)}</pre>
                      )}
                      {automation.lastError && (
                        <div className="inline-error" role="alert">
                          {automation.lastError}
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {tab === 'plugins' && (
            <div className="agent-tab-panel">
              <div className="inline-row plugin-section-head">
                <h3 className="agent-section-title">Installed plugins</h3>
                <button type="button" className="mini-action-btn" onClick={() => void handleReloadPlugins()}>
                  <RefreshCw size={12} aria-hidden="true" /> Reload
                </button>
              </div>
              <p className="agent-hint">
                Plugins follow Hermes's portable agent-plugin layout: a plugin.json manifest, optional MCP
                servers, and read-only skills. Installed plugins stay disabled until you enable them.
              </p>
              {plugins.length === 0 && (
                <p className="agent-empty">No plugins installed yet. Install one from the Hermes catalog below.</p>
              )}
              <div className="plugin-list">
                {plugins.map((plugin) => {
                  const busy = pluginBusy === `toggle:${plugin.name}` || pluginBusy === `remove:${plugin.name}`;
                  return (
                    <article key={plugin.name} className="plugin-card">
                      <div className="plugin-card-head">
                        <div className="plugin-card-title">
                          <Package size={14} aria-hidden="true" />
                          <strong>{plugin.name}</strong>
                          {plugin.version && <span className="plugin-meta">v{plugin.version}</span>}
                          <span className={`plugin-badge ${plugin.enabled ? 'enabled' : ''}`}>
                            {plugin.enabled ? 'enabled' : 'disabled'}
                          </span>
                        </div>
                        <div className="inline-row">
                          <button
                            type="button"
                            className="mini-action-btn"
                            disabled={busy}
                            onClick={() => void handleTogglePlugin(plugin)}
                          >
                            <Power size={12} aria-hidden="true" /> {plugin.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            className="mini-action-btn btn-danger"
                            disabled={busy}
                            onClick={() => void handleRemovePlugin(plugin)}
                            title="Archive plugin under data/plugins/.archive"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      {plugin.description && <p className="plugin-desc">{plugin.description}</p>}
                      <div className="agent-run-meta">
                        {plugin.author && <span>By {plugin.author}</span>}
                        {plugin.source?.catalogName && <span>Catalog: {plugin.source.catalogName}</span>}
                        {plugin.source?.kind === 'local' && <span>Local package</span>}
                        <span>{plugin.skills.length} skill{plugin.skills.length === 1 ? '' : 's'}</span>
                        <span>{plugin.mcpServers.length} MCP server{plugin.mcpServers.length === 1 ? '' : 's'}</span>
                      </div>
                      {plugin.error && (
                        <div className="inline-error" role="alert">
                          {plugin.error}
                        </div>
                      )}
                      {plugin.skills.length > 0 && (
                        <div className="plugin-detail">
                          {plugin.skills.map((skill) => (
                            <div key={skill.qualifiedName} className="plugin-skill-line">
                              <code>{skill.qualifiedName}</code> — {skill.description}
                            </div>
                          ))}
                        </div>
                      )}
                      {plugin.mcpServers.map((server) => (
                        <div key={server.id} className="plugin-server-line">
                          <div className="agent-run-meta">
                            <span>MCP: {server.name}</span>
                            <span>{server.transport}</span>
                            <span>trust: {server.trust}</span>
                            {server.mcpStatus && (
                              <span>
                                {server.mcpStatus.connected
                                  ? `connected (${server.mcpStatus.tools.length} tools)`
                                  : server.mcpStatus.error
                                    ? `error: ${server.mcpStatus.error}`
                                    : 'not connected'}
                              </span>
                            )}
                          </div>
                          {server.mcpStatus?.tools.length ? (
                            <div className="plugin-detail">
                              {server.mcpStatus.tools.map((tool) => (
                                <div key={tool.name} className="plugin-skill-line">
                                  <code>{tool.name}</code>
                                  {tool.requireConfirm ? ' (asks approval)' : ''} — {tool.description || 'MCP tool'}
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </article>
                  );
                })}
              </div>

              <h3 className="agent-section-title">Hermes plugin catalog</h3>
              <p className="agent-hint">
                Search the same public catalog Hermes uses (Generated from the Hermes plugin catalog; pinned
                commits, audited entries, and installs stay disabled until enabled).
              </p>
              <form
                className="inline-row plugin-search-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  void searchCatalog(catalogQuery, false);
                }}
              >
                <input
                  className="text-input"
                  value={catalogQuery}
                  onChange={(event) => setCatalogQuery(event.target.value)}
                  placeholder="Search Hermes catalog (e.g. weather, github, memory)"
                />
                <button type="submit" className="pill-btn active" disabled={catalogLoading}>
                  <Search size={12} aria-hidden="true" /> {catalogLoading ? 'Searching…' : 'Search'}
                </button>
                <button
                  type="button"
                  className="mini-action-btn"
                  disabled={catalogLoading}
                  onClick={() => void searchCatalog(catalogQuery, true)}
                  title="Refresh cached catalog from Hermes"
                >
                  <RefreshCw size={12} aria-hidden="true" /> Refresh
                </button>
              </form>
              {catalogMeta && (
                <p className="agent-hint">
                  Showing {catalogEntries.length} of {catalogMeta.total} matching entries
                  {catalogMeta.generatedAt ? ` · catalog generated ${catalogMeta.generatedAt}` : ''}
                  {catalogMeta.cached ? ' · cached' : ''}
                  {catalogMeta.stale ? ' · stale cache (upstream refresh failed)' : ''}
                </p>
              )}
              <div className="plugin-list">
                {catalogEntries.map((entry) => (
                  <article key={entry.name} className="plugin-card">
                    <div className="plugin-card-head">
                      <div className="plugin-card-title">
                        <Package size={14} aria-hidden="true" />
                        <strong>{entry.name}</strong>
                        {entry.portable && <span className="plugin-badge enabled">portable</span>}
                        {entry.removed && <span className="plugin-badge">removed</span>}
                        {entry.version && <span className="plugin-meta">v{entry.version}</span>}
                      </div>
                      <button
                        type="button"
                        className="mini-action-btn"
                        disabled={pluginBusy === `install:${entry.name}`}
                        onClick={() => void handleInstallPlugin(entry.name)}
                      >
                        <Download size={12} aria-hidden="true" />{' '}
                        {pluginBusy === `install:${entry.name}` ? 'Installing…' : 'Install'}
                      </button>
                    </div>
                    {entry.description && <p className="plugin-desc">{entry.description}</p>}
                    <div className="agent-run-meta">
                      {entry.category && <span>Category: {entry.category}</span>}
                      {entry.maintainer && <span>Maintainer: {entry.maintainer}</span>}
                      {entry.repo && <span>{entry.repo}</span>}
                      {entry.sha && <span>{entry.sha.slice(0, 10)}</span>}
                    </div>
                  </article>
                ))}
              </div>

              <h3 className="agent-section-title">ClawHub skill marketplace</h3>
              <p className="agent-hint">
                Search OpenClaw's ClawHub skills. Installing downloads the skill archive and saves it under
                data/skills/ as a normal local skill (existing local skill with the same name is archived first).
              </p>
              <form className="inline-row plugin-search-row" onSubmit={(event) => void handleClawSearch(event)}>
                <input
                  className="text-input"
                  value={clawQuery}
                  onChange={(event) => setClawQuery(event.target.value)}
                  placeholder="Search ClawHub skills (e.g. weather, github, todo)"
                />
                <button type="submit" className="pill-btn active" disabled={clawLoading}>
                  <Globe size={12} aria-hidden="true" /> {clawLoading ? 'Searching…' : 'Search ClawHub'}
                </button>
              </form>
              <div className="plugin-list">
                {clawEntries.map((entry) => {
                  const busyKey = `${entry.owner}/${entry.slug}`;
                  return (
                    <article key={busyKey} className="plugin-card">
                      <div className="plugin-card-head">
                        <div className="plugin-card-title">
                          <strong>{entry.displayName}</strong>
                          <span className="plugin-meta">{entry.owner}/{entry.slug}</span>
                          {entry.official && <span className="plugin-badge enabled">official</span>}
                          {entry.version && <span className="plugin-meta">v{entry.version}</span>}
                        </div>
                        <button
                          type="button"
                          className="mini-action-btn"
                          disabled={clawBusy === busyKey}
                          onClick={() => void handleClawInstall(entry)}
                        >
                          <Download size={12} aria-hidden="true" />{' '}
                          {clawBusy === busyKey ? 'Installing…' : 'Install skill'}
                        </button>
                      </div>
                      {entry.summary && <p className="plugin-desc">{entry.summary}</p>}
                      <div className="agent-run-meta">
                        {typeof entry.downloads === 'number' && <span>{entry.downloads.toLocaleString()} downloads</span>}
                        {entry.categories?.length ? <span>{entry.categories.join(', ')}</span> : null}
                      </div>
                    </article>
                  );
                })}
              </div>

              <h3 className="agent-section-title">Always-allowed tools</h3>
              <p className="agent-hint">
                Tools you approved with Always. Revoke any tool here to make the agent ask for approval again.
              </p>
              {approvedTools.length === 0 ? (
                <p className="agent-empty">No always-allowed tools yet.</p>
              ) : (
                <div className="plugin-list">
                  {approvedTools.map((toolName) => (
                    <div key={toolName} className="plugin-card plugin-approved-row">
                      <code>{toolName}</code>
                      <button
                        type="button"
                        className="mini-action-btn btn-danger"
                        onClick={() => void handleRevokeApproval(toolName)}
                      >
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalDialog>
  );
};
