import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { APPROVALS_PATH } from './config.js';

export type ApprovalScope = 'once' | 'session' | 'always';

interface ApprovalsFile {
  version: 1;
  always: string[];
}

const TOOL_NAME_RE = /^[A-Za-z0-9_.:@-]{1,160}$/;

let chain: Promise<unknown> = Promise.resolve();

function withApprovalsLock<T>(task: () => Promise<T>): Promise<T> {
  const next = chain.then(task, task);
  chain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function normalizeToolName(toolName: string): string {
  const trimmed = toolName.trim();
  if (!trimmed || trimmed.length > 160 || !TOOL_NAME_RE.test(trimmed)) {
    throw new Error('Invalid tool name.');
  }
  return trimmed;
}

export async function loadAlwaysAllowedTools(): Promise<string[]> {
  try {
    const raw = JSON.parse(await fs.readFile(APPROVALS_PATH, 'utf8')) as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
    const list = (raw as { always?: unknown }).always;
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (trimmed && TOOL_NAME_RE.test(trimmed)) seen.add(trimmed);
    }
    return [...seen].sort();
  } catch {
    return [];
  }
}

async function saveAlwaysAllowedTools(tools: string[]): Promise<void> {
  await fs.mkdir(path.dirname(APPROVALS_PATH), { recursive: true });
  const payload: ApprovalsFile = {
    version: 1,
    always: [...new Set(tools)].sort()
  };
  const tmp = `${APPROVALS_PATH}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, APPROVALS_PATH);
}

export async function isToolAlwaysAllowed(toolName: string): Promise<boolean> {
  const list = await loadAlwaysAllowedTools();
  return list.includes(toolName);
}

export async function allowToolAlways(toolName: string): Promise<string[]> {
  const normalized = normalizeToolName(toolName);
  return withApprovalsLock(async () => {
    const tools = await loadAlwaysAllowedTools();
    if (!tools.includes(normalized)) tools.push(normalized);
    await saveAlwaysAllowedTools(tools);
    return tools.sort();
  });
}

export async function revokeToolAlways(toolName: string): Promise<string[]> {
  const normalized = normalizeToolName(toolName);
  return withApprovalsLock(async () => {
    const tools = await loadAlwaysAllowedTools();
    const next = tools.filter((item) => item !== normalized);
    await saveAlwaysAllowedTools(next);
    return next.sort();
  });
}
