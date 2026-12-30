import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Bot,
  Check,
  Clock,
  Play,
  Plus,
  RefreshCw,
  Save,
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
  listAgentRuns,
  listAutomations,
  listSkills,
  runAutomationNow,
  saveSkill,
  updateAutomation,
  type AgentRun,
  type AgentRunStatus,
  type Automation,
  type AutomationSchedule,
  type SkillMetadata
} from '../lib/api';

interface AgentDrawerProps {
  open: boolean;
  onClose: () => void;
}

type AgentTab = 'runs' | 'skills' | 'automations';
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

  // Skills
  const [skills, setSkills] = useState<SkillMetadata[]>([]);
  const [skillEditing, setSkillEditing] = useState<string | null>(null);
  const [skillName, setSkillName] = useState('');
  const [skillDescription, setSkillDescription] = useState('');
  const [skillBody, setSkillBody] = useState('');
  const [skillBusy, setSkillBusy] = useState(false);

  // Automations
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [autoName, setAutoName] = useState('');
  const [autoPrompt, setAutoPrompt] = useState('');
  const [autoKind, setAutoKind] = useState<ScheduleKind>('interval');
  const [autoMinutes, setAutoMinutes] = useState('60');
  const [autoTime, setAutoTime] = useState('09:00');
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

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshRuns(), refreshSkills(), refreshAutomations()]).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  }, [refreshRuns, refreshSkills, refreshAutomations]);

  useEffect(() => {
    if (!open) return;
    setError('');
    setNotice('');
    void refreshAll();
  }, [open, refreshAll]);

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

  const handleApprove = async (runId: string, approved: boolean) => {
    clearFeedback();
    setBusyRunId(runId);
    try {
      const { run } = await approveAgentRun(runId, approved);
      setRuns((prev) => prev.map((item) => (item.id === run.id ? run : item)));
      setNotice(approved ? 'Tool approved; the agent is continuing.' : 'Tool denied; the agent is continuing without it.');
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
      setSkillName(skill.dirName);
      setSkillDescription(detail.description);
      setSkillBody(detail.body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  const handleSaveSkill = async () => {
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
              className="pill-btn"
              onClick={() => void refreshAll()}
              title="Refresh runs, skills, and automations"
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
                                onClick={() => void handleApprove(run.id, true)}
                              >
                                <Check size={12} aria-hidden="true" /> Allow
                              </button>
                              <button
                                type="button"
                                className="mini-action-btn btn-danger"
                                disabled={busyRunId === run.id}
                                onClick={() => void handleApprove(run.id, false)}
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
                              {run.steps.map((step) => (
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
                                </div>
                              ))}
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
                      <strong>{skill.name}</strong>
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
                    disabled={skillBusy}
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
                    disabled={skillBusy}
                  />
                  <div className="inline-row">
                    <button
                      type="button"
                      className="pill-btn active"
                      onClick={() => void handleSaveSkill()}
                      disabled={skillBusy || !skillName.trim() || !skillDescription.trim() || !skillBody.trim()}
                    >
                      <Save size={12} aria-hidden="true" /> Save skill
                    </button>
                    {skillEditing && (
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
                  <p className="agent-hint">
                    Skills are plain Markdown under <code>data/skills/</code>. The agent sees only the
                    name and description until it calls <code>load_skill</code>.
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
        </div>
      </div>
    </ModalDialog>
  );
};
