import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AGENT_RUNS_DIR } from './config.js';
import { allowToolAlways, type ApprovalScope, isToolAlwaysAllowed } from './approvals.js';
import {
  formatTextToolPromptSection,
  parseTextToolCall,
  toolNeedsConfirmation,
  type BuiltinToolContext,
  type UnifiedTool
} from './tools.js';

export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'done'
  | 'failed'
  | 'cancelled';

export type AgentStepKind =
  | 'tool_call'
  | 'tool_result'
  | 'approval'
  | 'answer'
  | 'error';

export interface AgentStep {
  id: string;
  kind: AgentStepKind;
  at: string;
  name?: string;
  args?: Record<string, unknown>;
  content?: string;
  source?: 'builtin' | 'mcp';
  serverName?: string;
  stepNumber?: number;
}

export interface AgentModelMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentUsedTool {
  name: string;
  source: 'builtin' | 'mcp';
  serverName?: string;
}

export interface PendingApproval {
  toolName: string;
  displayName: string;
  args: Record<string, unknown>;
  source: 'builtin' | 'mcp';
  serverName?: string;
  reason: string;
  assistantReply: string;
}

export interface AgentRun {
  id: string;
  title: string;
  goal: string;
  status: AgentRunStatus;
  createdAt: string;
  updatedAt: string;
  steps: AgentStep[];
  messages: AgentModelMessage[];
  usedTools: AgentUsedTool[];
  modelSteps: number;
  source: 'ui' | 'automation' | 'api';
  automationId?: string;
  result?: string;
  error?: string;
  pendingApproval?: PendingApproval;
  cancelRequested?: boolean;
}

export interface CreateAgentRunInput {
  goal: string;
  title?: string;
  source?: 'ui' | 'automation' | 'api';
  automationId?: string;
}

const MAX_GOAL_CHARS = 6_000;
const MAX_TITLE_CHARS = 120;
const MAX_AGENT_TOOL_RESULT_CHARS = 4_000;
const DEFAULT_AGENT_MAX_STEPS = 8;
const DEFAULT_RUN_TIMEOUT_MS = 60_000;
const RUN_ID_RE = /^run_[a-z0-9_]+$/;

function newRunId(): string {
  return `run_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function newStepId(run: AgentRun): string {
  return `step_${Date.now().toString(36)}_${run.steps.length + 1}`;
}

function deriveTitle(goal: string): string {
  const single = goal.replace(/\s+/g, ' ').trim();
  if (single.length <= 60) return single;
  return `${single.slice(0, 57).trimEnd()}...`;
}

function resolveRunPath(id: string): string | null {
  if (!RUN_ID_RE.test(id)) return null;
  const candidate = path.join(AGENT_RUNS_DIR, `${id}.json`);
  const resolved = path.resolve(candidate);
  const base = path.resolve(AGENT_RUNS_DIR);
  if (!resolved.startsWith(`${base}${path.sep}`)) return null;
  return resolved;
}

async function ensureRunsDir(): Promise<void> {
  await fs.mkdir(AGENT_RUNS_DIR, { recursive: true });
}

export async function saveAgentRun(run: AgentRun): Promise<void> {
  await ensureRunsDir();
  const target = resolveRunPath(run.id);
  if (!target) throw new Error('Invalid agent run id.');
  const tmp = path.join(AGENT_RUNS_DIR, `.${run.id}.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, target);
}

export async function createAgentRun(
  input: CreateAgentRunInput,
  now: Date = new Date()
): Promise<AgentRun> {
  const goal = input.goal.trim();
  if (!goal) throw new Error('Goal is required.');
  if (goal.length > MAX_GOAL_CHARS) {
    throw new Error(`Goal must be ${MAX_GOAL_CHARS} characters or fewer.`);
  }
  const timestamp = now.toISOString();
  const title = (input.title?.trim() || deriveTitle(goal)).slice(0, MAX_TITLE_CHARS);
  const run: AgentRun = {
    id: newRunId(),
    title,
    goal,
    status: 'queued',
    createdAt: timestamp,
    updatedAt: timestamp,
    steps: [],
    messages: [{ role: 'user', content: goal }],
    usedTools: [],
    modelSteps: 0,
    source: input.source ?? 'ui',
    ...(input.automationId ? { automationId: input.automationId } : {})
  };
  await saveAgentRun(run);
  return run;
}

export async function getAgentRun(id: string): Promise<AgentRun | null> {
  const target = resolveRunPath(id);
  if (!target) return null;
  try {
    const raw = await fs.readFile(target, 'utf8');
    const parsed = JSON.parse(raw) as AgentRun;
    if (!parsed || typeof parsed.id !== 'string' || !Array.isArray(parsed.steps)) return null;
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function listAgentRuns(maxRuns = 30): Promise<AgentRun[]> {
  await ensureRunsDir();
  let entries: string[];
  try {
    entries = await fs.readdir(AGENT_RUNS_DIR);
  } catch {
    return [];
  }
  const runs: AgentRun[] = [];
  for (const file of entries) {
    if (!file.endsWith('.json') || file.startsWith('.')) continue;
    try {
      const raw = await fs.readFile(path.join(AGENT_RUNS_DIR, file), 'utf8');
      const parsed = JSON.parse(raw) as AgentRun;
      if (
        parsed &&
        typeof parsed.id === 'string' &&
        Array.isArray(parsed.steps) &&
        typeof parsed.updatedAt === 'string'
      ) {
        runs.push(parsed);
      }
    } catch {
      // ignore unreadable run files
    }
  }
  runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return runs.slice(0, Math.max(1, maxRuns));
}

export async function deleteAgentRun(id: string): Promise<boolean> {
  const target = resolveRunPath(id);
  if (!target) return false;
  try {
    await fs.unlink(target);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/** Mark runs left mid-flight by a previous server process as failed rather than orphaned 'running'. */
export async function recoverInterruptedAgentRuns(): Promise<number> {
  const runs = await listAgentRuns(200);
  let changed = 0;
  for (const run of runs) {
    if (run.status === 'running' || (run.status === 'queued' && !run.cancelRequested)) {
      run.status = 'failed';
      run.error = 'The server restarted before this run finished. Start a new run.';
      run.updatedAt = new Date().toISOString();
      await saveAgentRun(run);
      changed += 1;
    }
  }
  return changed;
}

export interface AgentPromptOptions {
  maxSteps?: number;
  toolCount?: number;
}

export function buildAgentPromptSection(options: AgentPromptOptions = {}): string {
  const maxSteps = options.maxSteps ?? DEFAULT_AGENT_MAX_STEPS;
  return [
    '## Agent Mode',
    'You are operating as an autonomous local agent for the user. Work through the goal step by step.',
    `You have at most ${maxSteps} model steps. Prefer the fewest tool calls that finish the job.`,
    'To call a tool, reply with ONLY: <tool_call>{"name":"TOOL","arguments":{}}</tool_call>',
    'After a tool result arrives, continue with another tool call if needed, or answer the user directly.',
    'Never claim a tool ran unless you saw its result. Do not repeat a successful tool call.',
    'If a tool asks for confirmation, the run pauses and the user decides; do not try to bypass it.',
    'When the goal is complete, give a concise, plain-text answer that states what you did and any real limits.',
    'Remember to use search_notes to recall earlier conversations, skills, and past runs, create_skill to preserve reusable procedures, schedule_automation for recurring tasks, delegate_task for a bounded side inquiry, and web_search/web_fetch for public web information when helpful.'
  ].join('\n');
}

export function buildAgentSystemPrompt(
  basePrompt: string,
  tools: UnifiedTool[],
  options: AgentPromptOptions = {}
): string {
  const parts = [basePrompt.trim(), '', '---', buildAgentPromptSection(options)];
  const toolSection = formatTextToolPromptSection(tools);
  if (toolSection) parts.push('', toolSection);
  return parts.join('\n');
}

const WORKSPACE_FILE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'move_file',
  'delete_file',
  'run_command',
  'computer_use'
]);

export interface AgentLoopOptions {
  tools: UnifiedTool[];
  systemPrompt: string;
  answerSystemPrompt?: string;
  runTextTurn: (
    messages: AgentModelMessage[],
    options: { systemPrompt: string; timeoutMs?: number; signal?: AbortSignal }
  ) => Promise<string>;
  maxSteps?: number;
  timeoutMs?: number;
  autoApprove?: boolean;
  onProgress?: (run: AgentRun) => Promise<void> | void;
  isCancelled?: () => boolean | Promise<boolean>;
  isToolPreApproved?: (toolName: string) => boolean | Promise<boolean>;
  isToolSessionApproved?: (toolName: string) => boolean | Promise<boolean>;
}

function pushStep(run: AgentRun, step: Omit<AgentStep, 'id' | 'at'>): void {
  run.steps.push({
    id: newStepId(run),
    at: new Date().toISOString(),
    ...step
  });
  run.updatedAt = new Date().toISOString();
}

async function isRunCancelled(run: AgentRun, options: AgentLoopOptions): Promise<boolean> {
  if (run.cancelRequested) return true;
  if (!options.isCancelled) return false;
  return Boolean(await options.isCancelled());
}

function truncateToolResult(text: string): string {
  if (text.length <= MAX_AGENT_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_AGENT_TOOL_RESULT_CHARS)}\n...(truncated)`;
}

function toolUserMessage(name: string, result: string): string {
  return `[Tool result for ${name}]\n${result}\n\nContinue the goal. Call another tool if needed, or give the final answer now.`;
}

async function runTool(tool: UnifiedTool, args: Record<string, unknown>): Promise<{ ok: boolean; result: string }> {
  try {
    const result = await tool.execute(args);
    return { ok: true, result: truncateToolResult(result) };
  } catch (err) {
    return { ok: false, result: `Tool error: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function notify(options: AgentLoopOptions, run: AgentRun): Promise<void> {
  if (options.onProgress) {
    await options.onProgress(run);
  }
}

/**
 * Run (or continue) an agent loop until the model answers, the step budget is hit,
 * a confirmation-required tool pauses the run, or the run is cancelled.
 */
export async function executeAgentRun(run: AgentRun, options: AgentLoopOptions): Promise<AgentRun> {
  const maxSteps = options.maxSteps ?? DEFAULT_AGENT_MAX_STEPS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
  const toolMap = new Map(options.tools.map((tool) => [tool.name, tool]));
  const usedKeys = new Set(run.usedTools.map((t) => t.name));

  if (run.cancelRequested) {
    run.status = 'cancelled';
    run.updatedAt = new Date().toISOString();
    await notify(options, run);
    return run;
  }
  if (run.status === 'awaiting_approval') return run;

  run.status = 'running';
  run.error = undefined;
  run.updatedAt = new Date().toISOString();
  await notify(options, run);

  while (run.modelSteps < maxSteps) {
    if (await isRunCancelled(run, options)) {
      run.status = 'cancelled';
      run.updatedAt = new Date().toISOString();
      await notify(options, run);
      return run;
    }

    let reply: string;
    try {
      reply = (
        await options.runTextTurn(run.messages, {
          systemPrompt: options.systemPrompt,
          timeoutMs
        })
      ).trim();
    } catch (err) {
      if (await isRunCancelled(run, options)) {
        run.status = 'cancelled';
        run.error = undefined;
        run.updatedAt = new Date().toISOString();
        await notify(options, run);
        return run;
      }
      run.status = 'failed';
      run.error = err instanceof Error ? err.message : String(err);
      pushStep(run, { kind: 'error', content: run.error });
      await notify(options, run);
      return run;
    }

    run.modelSteps += 1;
    run.updatedAt = new Date().toISOString();
    if (await isRunCancelled(run, options)) {
      run.status = 'cancelled';
      await notify(options, run);
      return run;
    }

    const call = options.tools.length > 0 ? parseTextToolCall(reply) : null;
    if (!call) {
      run.result = reply;
      run.status = 'done';
      pushStep(run, { kind: 'answer', content: reply, stepNumber: run.modelSteps });
      await notify(options, run);
      return run;
    }

    const tool = toolMap.get(call.name);
    if (!tool) {
      const validNames = options.tools.map((t) => t.name).join(', ');
      const result = `Error: Unknown tool "${call.name}". Available tools: ${validNames || '(none)'}.`;
      run.messages.push({ role: 'assistant', content: reply });
      run.messages.push({ role: 'user', content: toolUserMessage(call.name, result) });
      pushStep(run, {
        kind: 'tool_call',
        name: call.name,
        args: call.arguments,
        content: result,
        stepNumber: run.modelSteps
      });
      await notify(options, run);
      continue;
    }

    if (
      (await toolNeedsConfirmation(tool, call.arguments)) &&
      !options.autoApprove &&
      // Per-call approval predicates cannot be safely promoted to "Always"
      // by tool name alone; honor session approvals separately and let only
      // static confirmation tools use the persistent pre-approval list.
      (tool.needsApproval
        ? !(await options.isToolSessionApproved?.(tool.name))
        : !(await options.isToolPreApproved?.(tool.name)))
    ) {
      run.pendingApproval = {
        toolName: tool.name,
        displayName: tool.displayName,
        args: call.arguments,
        source: tool.source,
        ...(tool.serverName ? { serverName: tool.serverName } : {}),
        reason: tool.approvalReason ?? 'This tool is configured to require confirmation.',
        assistantReply: reply
      };
      run.status = 'awaiting_approval';
      pushStep(run, {
        kind: 'approval',
        name: tool.name,
        args: call.arguments,
        content: `Waiting for approval to run ${tool.displayName}.`,
        source: tool.source,
        ...(tool.serverName ? { serverName: tool.serverName } : {}),
        stepNumber: run.modelSteps
      });
      await notify(options, run);
      return run;
    }

    run.messages.push({ role: 'assistant', content: reply });
    pushStep(run, {
      kind: 'tool_call',
      name: tool.name,
      args: call.arguments,
      source: tool.source,
      ...(tool.serverName ? { serverName: tool.serverName } : {}),
      stepNumber: run.modelSteps
    });

    const outcome = await runTool(tool, call.arguments);
    if (outcome.ok) {
      if (!usedKeys.has(tool.name)) {
        usedKeys.add(tool.name);
        run.usedTools.push({
          name: tool.name,
          source: tool.source,
          ...(tool.serverName ? { serverName: tool.serverName } : {})
        });
      }
    }
    pushStep(run, {
      kind: 'tool_result',
      name: tool.name,
      content: outcome.result,
      source: tool.source,
      ...(tool.serverName ? { serverName: tool.serverName } : {}),
      stepNumber: run.modelSteps
    });
    run.messages.push({ role: 'user', content: toolUserMessage(tool.name, outcome.result) });
    await notify(options, run);
  }

  // Step budget exhausted: one final answer pass with tools removed from the prompt.
  if (await isRunCancelled(run, options)) {
    run.status = 'cancelled';
    await notify(options, run);
    return run;
  }
  try {
    const finalReply = (
      await options.runTextTurn(run.messages, {
        systemPrompt: options.answerSystemPrompt ?? options.systemPrompt,
        timeoutMs
      })
    ).trim();
    run.result = finalReply;
    run.status = 'done';
    pushStep(run, {
      kind: 'answer',
      content: finalReply,
      stepNumber: run.modelSteps
    });
  } catch (err) {
    run.status = 'failed';
    run.error = err instanceof Error ? err.message : String(err);
    pushStep(run, { kind: 'error', content: run.error });
  }
  await notify(options, run);
  return run;
}

/**
 * Apply a user's Allow/Deny decision to a paused run and append the tool result
 * so the next executeAgentRun() call can continue the loop.
 */
export async function resolveAgentApproval(
  run: AgentRun,
  approved: boolean,
  options: AgentLoopOptions
): Promise<AgentRun> {
  const pending = run.pendingApproval;
  if (!pending) return run;

  run.messages.push({ role: 'assistant', content: pending.assistantReply });
  run.pendingApproval = undefined;
  let result: string;
  if (approved) {
    const tool = options.tools.find((item) => item.name === pending.toolName);
    if (!tool) {
      result = `Tool error: "${pending.toolName}" is no longer available.`;
    } else {
      const outcome = await runTool(tool, pending.args);
      result = outcome.result;
      if (outcome.ok && !run.usedTools.some((item) => item.name === tool.name)) {
        run.usedTools.push({
          name: tool.name,
          source: tool.source,
          ...(tool.serverName ? { serverName: tool.serverName } : {})
        });
      }
    }
    pushStep(run, {
      kind: 'approval',
      name: pending.toolName,
      args: pending.args,
      content: `Approved ${pending.displayName}.`,
      source: pending.source,
      ...(pending.serverName ? { serverName: pending.serverName } : {})
    });
  } else {
    result = `User denied permission to run ${pending.displayName}. Do not retry it; continue without it or explain why it is required.`;
    pushStep(run, {
      kind: 'approval',
      name: pending.toolName,
      args: pending.args,
      content: `Denied ${pending.displayName}.`,
      source: pending.source,
      ...(pending.serverName ? { serverName: pending.serverName } : {})
    });
  }

  pushStep(run, {
    kind: 'tool_result',
    name: pending.toolName,
    content: result,
    source: pending.source,
    ...(pending.serverName ? { serverName: pending.serverName } : {})
  });
  run.messages.push({ role: 'user', content: toolUserMessage(pending.toolName, result) });
  run.status = 'queued';
  run.updatedAt = new Date().toISOString();
  await notify(options, run);
  return run;
}

export type AgentSubagentFn = (input: { goal: string; context?: string }) => Promise<string>;

export interface AgentRunnerDeps {
  runTextTurn: AgentLoopOptions['runTextTurn'];
  buildTools: (context?: BuiltinToolContext) => Promise<UnifiedTool[]>;
  buildSystemPrompt: (tools: UnifiedTool[], options?: { maxSteps?: number }) => Promise<string>;
  buildAnswerSystemPrompt?: (tools: UnifiedTool[]) => Promise<string>;
  maxSteps?: number;
  /** Dynamic per-run step budget; takes precedence over maxSteps when set. */
  getMaxSteps?: () => number | Promise<number>;
  /** When true, skip approval prompts for tool calls (unattended self-work mode). */
  isAutonomousMode?: () => boolean | Promise<boolean>;
  timeoutMs?: number;
  autoApprove?: boolean;
}

export class AgentRunner {
  private readonly deps: AgentRunnerDeps;
  private queue: string[] = [];
  private activeRunId: string | null = null;
  private draining = false;
  private runLocks = new Map<string, Promise<void>>();
  private sessionApproved = new Set<string>();
  private workspaceRunApprovals = new Map<string, Set<string>>();

  constructor(deps: AgentRunnerDeps) {
    this.deps = deps;
  }

  /** Serialize approval and cancel transitions for one run so concurrent requests cannot double-execute or clobber state. */
  private withRunLock<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.runLocks.get(runId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail: Promise<void> = run.then(
      () => undefined,
      () => undefined
    );
    this.runLocks.set(runId, tail);
    void tail.finally(() => {
      if (this.runLocks.get(runId) === tail) this.runLocks.delete(runId);
    });
    return run;
  }

  isActive(runId?: string): boolean {
    return runId ? this.activeRunId === runId : this.activeRunId !== null;
  }

  async enqueuePrompt(input: CreateAgentRunInput): Promise<AgentRun> {
    const run = await createAgentRun(input);
    this.enqueue(run.id);
    return run;
  }

  enqueue(runId: string): void {
    if (this.activeRunId === runId || this.queue.includes(runId)) return;
    this.queue.push(runId);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const runId = this.queue.shift();
        if (!runId) continue;
        this.activeRunId = runId;
        try {
          await this.processRun(runId);
        } catch (err) {
          await this.failRun(runId, err instanceof Error ? err.message : String(err));
        } finally {
          this.activeRunId = null;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async failRun(runId: string, message: string): Promise<void> {
    const run = await getAgentRun(runId).catch(() => null);
    if (!run || ['done', 'failed', 'cancelled'].includes(run.status)) return;
    run.status = 'failed';
    run.error = message;
    run.updatedAt = new Date().toISOString();
    await saveAgentRun(run).catch(() => undefined);
  }

  private async makeLoopOptions(runId?: string): Promise<AgentLoopOptions> {
    const tools = await this.deps.buildTools({
      runSubagent: (input) => this.runSubagentTask(input)
    });
    const systemPrompt = await this.deps.buildSystemPrompt(tools);
    const answerSystemPrompt = this.deps.buildAnswerSystemPrompt
      ? await this.deps.buildAnswerSystemPrompt(tools)
      : undefined;
    const maxSteps = this.deps.getMaxSteps
      ? await this.deps.getMaxSteps()
      : (this.deps.maxSteps ?? DEFAULT_AGENT_MAX_STEPS);
    const autonomous = this.deps.isAutonomousMode
      ? await Promise.resolve(this.deps.isAutonomousMode()).catch(() => false)
      : false;
    return {
      tools,
      systemPrompt,
      answerSystemPrompt,
      runTextTurn: this.deps.runTextTurn,
      maxSteps,
      timeoutMs: this.deps.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,
      autoApprove: autonomous || (this.deps.autoApprove ?? false),
      isToolPreApproved: async (toolName) =>
        autonomous || this.sessionApproved.has(toolName) || (await isToolAlwaysAllowed(toolName)),
      isToolSessionApproved: (toolName) =>
        autonomous ||
        (WORKSPACE_FILE_TOOLS.has(toolName)
          ? Boolean(runId && this.workspaceRunApprovals.get(runId)?.has(toolName))
          : this.sessionApproved.has(toolName)),
      onProgress: async (updated) => {
        const latest = await getAgentRun(updated.id).catch(() => null);
        if (latest?.cancelRequested) updated.cancelRequested = true;
        if (latest?.status === 'cancelled') {
          updated.status = 'cancelled';
          updated.cancelRequested = true;
        }
        await saveAgentRun(updated);
      }
    };
  }

  private async processRun(runId: string): Promise<void> {
    const run = await getAgentRun(runId);
    if (!run) return;
    if (run.status === 'cancelled' || run.status === 'done' || run.status === 'failed') return;
    if (run.status === 'awaiting_approval') return;
    if (run.cancelRequested) {
      run.status = 'cancelled';
      run.updatedAt = new Date().toISOString();
      await saveAgentRun(run);
      return;
    }

    const options = await this.makeLoopOptions(runId);
    // Check the persisted cancel flag after each awaited model/tool step.
    const baseIsCancelled = options.isCancelled;
    options.isCancelled = async () => {
      if (await baseIsCancelled?.()) return true;
      const latest = await getAgentRun(runId).catch(() => null);
      return Boolean(latest?.cancelRequested || latest?.status === 'cancelled');
    };
    const outcome = await executeAgentRun(run, options);
    await saveAgentRun(outcome);
    if (['done', 'failed', 'cancelled'].includes(outcome.status)) {
      this.workspaceRunApprovals.delete(runId);
    }
  }

  resolveApproval(
    runId: string,
    approved: boolean,
    scope: ApprovalScope = 'once'
  ): Promise<AgentRun | null> {
    return this.withRunLock(runId, async () => {
      const run = await getAgentRun(runId);
      if (!run) return null;
      if (run.status !== 'awaiting_approval' || !run.pendingApproval) {
        throw new Error('This run is not waiting for approval.');
      }
      if (approved) {
        if (scope === 'always') {
          if (WORKSPACE_FILE_TOOLS.has(run.pendingApproval.toolName)) {
            throw new Error(
              'Always allow is not available for workspace file, shell, or computer tools; choose Session or Once.'
            );
          }
          await allowToolAlways(run.pendingApproval.toolName);
        } else if (scope === 'session') {
          const toolName = run.pendingApproval.toolName;
          if (WORKSPACE_FILE_TOOLS.has(toolName)) {
            const approvedForRun = this.workspaceRunApprovals.get(runId) ?? new Set<string>();
            approvedForRun.add(toolName);
            this.workspaceRunApprovals.set(runId, approvedForRun);
          } else {
            this.sessionApproved.add(toolName);
          }
        }
      }
      const options = await this.makeLoopOptions(runId);
      const resolved = await resolveAgentApproval(run, approved, options);
      await saveAgentRun(resolved);
      if (resolved.status === 'queued') {
        this.enqueue(resolved.id);
      }
      return resolved;
    });
  }

  cancelRun(runId: string): Promise<AgentRun | null> {
    return this.withRunLock(runId, async () => {
      const run = await getAgentRun(runId);
      if (!run) return null;
      if (['done', 'failed', 'cancelled'].includes(run.status)) return run;
      run.cancelRequested = true;
      if (run.status === 'queued' || run.status === 'awaiting_approval') {
        run.status = 'cancelled';
        run.pendingApproval = undefined;
      }
      run.updatedAt = new Date().toISOString();
      await saveAgentRun(run);
      this.queue = this.queue.filter((id) => id !== runId);
      return run;
    });
  }

  async waitForRun(runId: string, timeoutMs = 180_000): Promise<AgentRun | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const run = await getAgentRun(runId);
      if (!run) return null;
      if (['done', 'failed', 'cancelled', 'awaiting_approval'].includes(run.status)) {
        return run;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return getAgentRun(runId);
  }

  private async runSubagentTask(input: { goal: string; context?: string }): Promise<string> {
    const goal = input.goal.trim();
    if (!goal) return 'Subagent error: goal is required.';
    const context = typeof input.context === 'string' ? input.context.trim() : '';
    const allTools = await this.deps.buildTools(undefined);
    const subTools = allTools.filter((tool) => !tool.requireConfirm && tool.name !== 'delegate_task');
    const parentMaxSteps = this.deps.getMaxSteps
      ? await this.deps.getMaxSteps()
      : (this.deps.maxSteps ?? DEFAULT_AGENT_MAX_STEPS);
    const subMaxSteps = Math.min(4, parentMaxSteps);
    const systemPrompt = await this.deps.buildSystemPrompt(subTools, { maxSteps: subMaxSteps });
    const answerSystemPrompt = this.deps.buildAnswerSystemPrompt
      ? await this.deps.buildAnswerSystemPrompt(subTools)
      : undefined;
    const now = new Date().toISOString();
    const subRun: AgentRun = {
      id: `sub_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      title: 'Subagent',
      goal,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      steps: [],
      messages: [{ role: 'user', content: context ? `${goal}\n\nContext:\n${context}` : goal }],
      usedTools: [],
      modelSteps: 0,
      source: 'api'
    };
    const outcome = await executeAgentRun(subRun, {
      tools: subTools,
      systemPrompt,
      answerSystemPrompt,
      runTextTurn: this.deps.runTextTurn,
      maxSteps: subMaxSteps,
      timeoutMs: this.deps.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,
      autoApprove: true
    });
    if (outcome.status === 'failed') {
      return `Subagent failed: ${outcome.error ?? 'unknown error'}`;
    }
    if (outcome.status !== 'done') {
      return `Subagent stopped with status ${outcome.status}.`;
    }
    const tools = outcome.usedTools.map((t) => t.name).join(', ');
    return `Subagent result:\n${outcome.result ?? '(no result)'}${tools ? `\nSubagent tools used: ${tools}` : ''}`;
  }
}
