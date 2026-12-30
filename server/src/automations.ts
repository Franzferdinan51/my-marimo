import fs from 'node:fs/promises';
import path from 'node:path';
import { AUTOMATIONS_PATH, DATA_DIR } from './config.js';
import { nextCronRun, parseCronExpression, normalizeCronExpression } from './cron.js';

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

export interface AutomationInput {
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  enabled?: boolean;
}

const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 43_200;
const MAX_NAME_CHARS = 120;
const MAX_PROMPT_CHARS = 8_000;
const MAX_RESULT_CHARS = 2_000;

let mutationChain: Promise<void> = Promise.resolve();

function withAutomationsLock<T>(task: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(task, task);
  mutationChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function normalizeTimeOfDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

export function validateSchedule(raw: unknown, now: Date = new Date()): AutomationSchedule {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Schedule is required.');
  }
  const obj = raw as Record<string, unknown>;
  const kind = typeof obj.kind === 'string' ? obj.kind : '';
  if (kind === 'interval') {
    const minutes = Number(obj.minutes);
    if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > MAX_INTERVAL_MINUTES) {
      throw new Error(
        `Interval minutes must be between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}.`
      );
    }
    return { kind: 'interval', minutes: Math.round(minutes) };
  }
  if (kind === 'daily') {
    const time = normalizeTimeOfDay(obj.time);
    if (!time) throw new Error('Daily time must use HH:MM (24-hour).');
    return { kind: 'daily', time };
  }
  if (kind === 'once') {
    const atRaw = typeof obj.at === 'string' ? obj.at.trim() : '';
    const atDate = new Date(atRaw);
    if (!atRaw || Number.isNaN(atDate.getTime())) {
      throw new Error('One-time schedule needs a valid ISO date/time.');
    }
    if (atDate.getTime() <= now.getTime()) {
      throw new Error('One-time schedule must be in the future.');
    }
    return { kind: 'once', at: atDate.toISOString() };
  }
  if (kind === 'cron') {
    const expressionRaw = typeof obj.expression === 'string' ? obj.expression.trim() : '';
    if (!expressionRaw) {
      throw new Error('Cron schedule needs an expression (minute hour day-of-month month day-of-week).');
    }
    let parsed: ReturnType<typeof parseCronExpression>;
    try {
      parsed = parseCronExpression(expressionRaw);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : String(err));
    }
    const expression = normalizeCronExpression(parsed.expression);
    // Ensure the expression can actually fire within the next year.
    nextCronRun(expression, now);
    return { kind: 'cron', expression };
  }
  throw new Error('Schedule kind must be interval, daily, once, or cron.');
}

export function computeNextRun(schedule: AutomationSchedule, from: Date = new Date()): string {
  if (schedule.kind === 'interval') {
    return new Date(from.getTime() + schedule.minutes * 60_000).toISOString();
  }
  if (schedule.kind === 'once') {
    return new Date(schedule.at).toISOString();
  }
  if (schedule.kind === 'cron') {
    return nextCronRun(schedule.expression, from).toISOString();
  }
  const [hourRaw, minuteRaw] = schedule.time.split(':');
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  const next = new Date(from.getTime());
  next.setSeconds(0, 0);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= from.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

function sanitizeSchedule(raw: unknown): AutomationSchedule | null {
  try {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (obj.kind === 'interval') {
      const minutes = Number(obj.minutes);
      if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > MAX_INTERVAL_MINUTES) {
        return null;
      }
      return { kind: 'interval', minutes: Math.round(minutes) };
    }
    if (obj.kind === 'daily') {
      const time = normalizeTimeOfDay(obj.time);
      return time ? { kind: 'daily', time } : null;
    }
    if (obj.kind === 'once') {
      if (typeof obj.at !== 'string') return null;
      const date = new Date(obj.at);
      if (Number.isNaN(date.getTime())) return null;
      return { kind: 'once', at: date.toISOString() };
    }
    if (obj.kind === 'cron') {
      if (typeof obj.expression !== 'string') return null;
      try {
        const parsed = parseCronExpression(obj.expression);
        const expression = normalizeCronExpression(parsed.expression);
        nextCronRun(expression, new Date());
        return { kind: 'cron', expression };
      } catch {
        return null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeAutomation(raw: unknown): Automation | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
  const schedule = sanitizeSchedule(obj.schedule);
  if (!id || !name || !prompt || !schedule) return null;
  const createdAt = typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString();
  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : createdAt;
  const nextRunAt =
    typeof obj.nextRunAt === 'string' && !Number.isNaN(Date.parse(obj.nextRunAt))
      ? obj.nextRunAt
      : computeNextRun(schedule, new Date());
  const lastStatus =
    obj.lastStatus === 'ok' || obj.lastStatus === 'error' || obj.lastStatus === 'running'
      ? obj.lastStatus
      : undefined;
  return {
    id,
    name: name.slice(0, MAX_NAME_CHARS),
    prompt: prompt.slice(0, MAX_PROMPT_CHARS),
    schedule,
    enabled: obj.enabled !== false,
    createdAt,
    updatedAt,
    nextRunAt,
    ...(typeof obj.lastRunAt === 'string' ? { lastRunAt: obj.lastRunAt } : {}),
    ...(lastStatus ? { lastStatus } : {}),
    ...(typeof obj.lastResult === 'string' ? { lastResult: obj.lastResult.slice(0, MAX_RESULT_CHARS) } : {}),
    ...(typeof obj.lastError === 'string' ? { lastError: obj.lastError.slice(0, MAX_RESULT_CHARS) } : {})
  };
}

export async function loadAutomations(): Promise<Automation[]> {
  try {
    const raw = await fs.readFile(AUTOMATIONS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => sanitizeAutomation(entry))
      .filter((entry): entry is Automation => entry !== null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    // Corrupt file: do not destroy it; report empty list and let the next save replace it.
    return [];
  }
}

async function writeAutomationsFile(automations: Automation[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = path.join(
    DATA_DIR,
    `.automations.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  await fs.writeFile(tmp, `${JSON.stringify(automations, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, AUTOMATIONS_PATH);
}

export function saveAutomations(automations: Automation[]): Promise<void> {
  return withAutomationsLock(() => writeAutomationsFile(automations));
}

function newAutomationId(): string {
  return `auto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function createAutomation(
  input: AutomationInput,
  now: Date = new Date()
): Promise<Automation> {
  const name = input.name.trim().slice(0, MAX_NAME_CHARS);
  const prompt = input.prompt.trim();
  if (!name) throw new Error('Automation name is required.');
  if (!prompt) throw new Error('Automation prompt is required.');
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new Error(`Automation prompt must be ${MAX_PROMPT_CHARS} characters or fewer.`);
  }
  const schedule = validateSchedule(input.schedule, now);
  const timestamp = now.toISOString();
  const automation: Automation = {
    id: newAutomationId(),
    name,
    prompt,
    schedule,
    enabled: input.enabled !== false,
    createdAt: timestamp,
    updatedAt: timestamp,
    nextRunAt: computeNextRun(schedule, now)
  };
  return withAutomationsLock(async () => {
    const automations = await loadAutomations();
    automations.push(automation);
    await writeAutomationsFile(automations);
    return automation;
  });
}

export interface AutomationPatch {
  name?: string;
  prompt?: string;
  schedule?: AutomationSchedule;
  enabled?: boolean;
}

export function updateAutomation(
  id: string,
  patch: AutomationPatch,
  now: Date = new Date()
): Promise<Automation | null> {
  return withAutomationsLock(async () => {
    const automations = await loadAutomations();
    const index = automations.findIndex((item) => item.id === id);
    if (index === -1) return null;
    const current = automations[index];
    let name = current.name;
    if (patch.name !== undefined) {
      name = patch.name.trim().slice(0, MAX_NAME_CHARS);
      if (!name) throw new Error('Automation name is required.');
    }
    let prompt = current.prompt;
    if (patch.prompt !== undefined) {
      prompt = patch.prompt.trim();
      if (!prompt) throw new Error('Automation prompt is required.');
      if (prompt.length > MAX_PROMPT_CHARS) {
        throw new Error(`Automation prompt must be ${MAX_PROMPT_CHARS} characters or fewer.`);
      }
    }
    const schedule =
      patch.schedule !== undefined ? validateSchedule(patch.schedule, now) : current.schedule;
    const enabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
    const scheduleChanged = patch.schedule !== undefined;
    const nextRunAt =
      scheduleChanged || (!current.enabled && enabled) || !current.nextRunAt
        ? computeNextRun(schedule, now)
        : current.nextRunAt;
    const updated: Automation = {
      ...current,
      name,
      prompt,
      schedule,
      enabled,
      nextRunAt,
      updatedAt: now.toISOString()
    };
    automations[index] = updated;
    await writeAutomationsFile(automations);
    return updated;
  });
}

export function deleteAutomation(id: string): Promise<boolean> {
  return withAutomationsLock(async () => {
    const automations = await loadAutomations();
    const next = automations.filter((item) => item.id !== id);
    if (next.length === automations.length) return false;
    await writeAutomationsFile(next);
    return true;
  });
}

export interface AutomationRunRecord {
  lastStatus?: 'ok' | 'error' | 'running';
  lastResult?: string;
  lastError?: string;
  lastRunAt?: string;
}

function recordAutomationRun(id: string, record: AutomationRunRecord): Promise<void> {
  return withAutomationsLock(async () => {
    const automations = await loadAutomations();
    const index = automations.findIndex((item) => item.id === id);
    if (index === -1) return;
    const current = automations[index];
    automations[index] = {
      ...current,
      ...(record.lastStatus ? { lastStatus: record.lastStatus } : {}),
      ...(record.lastResult !== undefined
        ? { lastResult: record.lastResult.slice(0, MAX_RESULT_CHARS) }
        : {}),
      ...(record.lastError !== undefined
        ? { lastError: record.lastError.slice(0, MAX_RESULT_CHARS) }
        : {}),
      ...(record.lastRunAt ? { lastRunAt: record.lastRunAt } : {}),
      updatedAt: new Date().toISOString()
    };
    await writeAutomationsFile(automations);
  });
}

/** Mark runs left in "running" by a previous server process as errors instead of stale forever. */
export function recoverStaleAutomationRuns(): Promise<number> {
  return withAutomationsLock(async () => {
    const automations = await loadAutomations();
    let changed = 0;
    for (const automation of automations) {
      if (automation.lastStatus !== 'running') continue;
      automation.lastStatus = 'error';
      automation.lastError = 'Server restarted while this automation run was in progress.';
      automation.updatedAt = new Date().toISOString();
      changed += 1;
    }
    if (changed > 0) await writeAutomationsFile(automations);
    return changed;
  });
}

/** Claim one due automation: advance nextRunAt BEFORE invoking the runner (at-most-once). */
function claimDueAutomation(id: string, now: Date): Promise<Automation | null> {
  return withAutomationsLock(async () => {
    const automations = await loadAutomations();
    const index = automations.findIndex((item) => item.id === id);
    if (index === -1) return null;
    const current = automations[index];
    if (!current.enabled) return null;
    const due = Date.parse(current.nextRunAt);
    if (!Number.isFinite(due) || due > now.getTime()) return null;
    const nextRunAt =
      current.schedule.kind === 'once'
        ? current.nextRunAt
        : computeNextRun(current.schedule, now);
    const claimed: Automation = {
      ...current,
      enabled: current.schedule.kind === 'once' ? false : current.enabled,
      nextRunAt,
      lastRunAt: now.toISOString(),
      lastStatus: 'running',
      lastError: undefined,
      updatedAt: now.toISOString()
    };
    automations[index] = claimed;
    await writeAutomationsFile(automations);
    return claimed;
  });
}

export interface AutomationRunResult {
  result?: string;
  error?: string;
  runId?: string;
}

export interface AutomationSchedulerOptions {
  runAutomation: (automation: Automation) => Promise<AutomationRunResult>;
  tickMs?: number;
  now?: () => Date;
  maxPerTick?: number;
  onError?: (err: unknown) => void;
}

export class AutomationScheduler {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private readonly opts: AutomationSchedulerOptions;

  constructor(options: AutomationSchedulerOptions) {
    this.opts = options;
  }

  start(): void {
    if (this.timer) return;
    const tickMs = this.opts.tickMs ?? 30_000;
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    let fired = 0;
    try {
      const now = this.opts.now ? this.opts.now() : new Date();
      const automations = await loadAutomations();
      const maxPerTick = this.opts.maxPerTick ?? 5;
      for (const automation of automations) {
        if (fired >= maxPerTick) break;
        if (!automation.enabled) continue;
        if (Date.parse(automation.nextRunAt) > now.getTime()) continue;
        const claimed = await claimDueAutomation(automation.id, now);
        if (!claimed) continue;
        fired += 1;
        try {
          const outcome = await this.opts.runAutomation(claimed);
          await recordAutomationRun(claimed.id, {
            lastStatus: outcome.error ? 'error' : 'ok',
            lastResult: outcome.result ?? '',
            lastError: outcome.error ?? '',
            lastRunAt: now.toISOString()
          });
        } catch (err) {
          await recordAutomationRun(claimed.id, {
            lastStatus: 'error',
            lastError: err instanceof Error ? err.message : String(err),
            lastRunAt: now.toISOString()
          });
          this.opts.onError?.(err);
        }
      }
      return fired;
    } finally {
      this.ticking = false;
    }
  }
}

/** Build an AutomationSchedule from the flat arguments used by the schedule_automation tool. */
export function scheduleFromToolArgs(
  args: Record<string, unknown>,
  now: Date = new Date()
): AutomationSchedule {
  const kind = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : '';
  if (kind === 'interval') {
    return validateSchedule({ kind, minutes: args.minutes }, now);
  }
  if (kind === 'daily') {
    return validateSchedule({ kind, time: args.time }, now);
  }
  if (kind === 'once') {
    return validateSchedule({ kind, at: args.at }, now);
  }
  if (kind === 'cron') {
    const expression = typeof args.expression === 'string' ? args.expression : args.cron;
    return validateSchedule({ kind, expression }, now);
  }
  throw new Error('kind must be interval, daily, once, or cron.');
}
