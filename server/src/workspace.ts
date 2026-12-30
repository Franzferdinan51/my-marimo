import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import type { UnifiedTool } from './tools.js';

/**
 * Space-confined workspace tools + undo checkpoints, adapted from the useful
 * parts of DevTarlow/moss-agent. A workspace ("Space") is opt-in: when the user
 * has not configured one, none of these tools are added to the model at all.
 *
 * Every path goes through resolveInsideWorkspace(), which resolves symlinks
 * (including dangling links) and refuses anything outside the configured root.
 */

const CHECKPOINTS_DIR = path.join(DATA_DIR, 'workspace-checkpoints');
const MAX_READ_BYTES = 4 * 1024 * 1024;
const READ_MAX_LINES = 400;
const READ_MAX_CHARS = 12_000;
const MAX_LIST_ENTRIES = 200;
const MAX_SEARCH_RESULTS = 60;
const MAX_SEARCH_FILES = 500;
const MAX_SEARCH_DEPTH = 8;
const MAX_SEARCH_BYTES = 256 * 1024;
const MAX_WRITE_CHARS = 1024 * 1024;
const MAX_MUTATION_BYTES = 4 * 1024 * 1024;
const CHECKPOINT_ID_RE = /^cp_[a-z0-9_]{6,64}$/;
const SEARCH_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  'target'
]);

function expandHome(raw: string): string {
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(os.homedir(), raw.slice(2));
  return raw;
}

export function normalizeWorkspaceRoot(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('\0') || trimmed.length > 1024) {
    throw new Error('Workspace path is not valid.');
  }
  const expanded = expandHome(trimmed);
  if (!path.isAbsolute(expanded)) {
    throw new Error('Workspace folder must be an absolute path (or start with ~/).');
  }
  const normalized = path.normalize(expanded);
  const parsed = path.parse(normalized);
  if (normalized === parsed.root) {
    throw new Error('Workspace folder cannot be the filesystem root.');
  }
  return normalized;
}

export function configuredWorkspaceRoot(raw: string | undefined): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    return normalizeWorkspaceRoot(raw) ?? undefined;
  } catch {
    return undefined;
  }
}

export async function prepareWorkspaceRoot(raw: string): Promise<string> {
  if (!raw.trim()) return '';
  const normalized = normalizeWorkspaceRoot(raw);
  if (!normalized) return '';
  const existing = await fs.stat(normalized).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (existing && !existing.isDirectory()) {
    throw new Error('Workspace path exists but is not a folder.');
  }
  await fs.mkdir(normalized, { recursive: true });
  const real = await fs.realpath(normalized);
  const parsed = path.parse(real);
  if (real === parsed.root) {
    throw new Error('Workspace folder cannot be the filesystem root.');
  }
  return real;
}

export const MAX_WORKSPACE_INSTRUCTIONS_CHARS = 8000;

/**
 * Read the workspace's AGENTS.md instructions (if present) through the same
 * symlink-aware confinement as the file tools. Missing/unreadable/escaped files
 * return an empty string so callers can simply omit the section.
 */
export async function readWorkspaceInstructions(
  root: string,
  maxChars = MAX_WORKSPACE_INSTRUCTIONS_CHARS
): Promise<string> {
  if (!root || maxChars <= 0) return '';
  try {
    const resolved = await resolveInsideWorkspace(root, 'AGENTS.md');
    const stat = await fs.lstat(resolved.absPath);
    if (!stat.isFile() || stat.size > 1024 * 1024) return '';
    const raw = await fs.readFile(resolved.absPath, 'utf8');
    const cleaned = raw.replace(/\0/g, '').trim();
    if (!cleaned) return '';
    if (cleaned.length <= maxChars) return cleaned;
    return `${cleaned.slice(0, maxChars).trimEnd()}\n…[truncated]`;
  } catch {
    return '';
  }
}

async function realpathOrNearestAncestor(target: string, depth = 0): Promise<string> {
  if (depth > 64) throw new Error('Too many levels of symbolic links.');
  try {
    return await fs.realpath(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const parent = path.dirname(target);
    if (parent === target) return target;
    const resolvedParent = await realpathOrNearestAncestor(parent, depth + 1);
    let linkTarget: string | null = null;
    try {
      linkTarget = await fs.readlink(target);
    } catch {
      // Not a symlink; it simply does not exist yet.
    }
    if (linkTarget !== null) {
      const through = path.isAbsolute(linkTarget)
        ? path.normalize(linkTarget)
        : path.resolve(resolvedParent, linkTarget);
      return realpathOrNearestAncestor(through, depth + 1);
    }
    return path.join(resolvedParent, path.basename(target));
  }
}

export interface ResolvedWorkspacePath {
  absPath: string;
  relativePath: string;
  rootReal: string;
}

export async function resolveInsideWorkspace(
  root: string,
  candidate: string
): Promise<ResolvedWorkspacePath> {
  const normalizedRoot = normalizeWorkspaceRoot(root);
  if (!normalizedRoot) throw new Error('No workspace folder is configured.');
  if (typeof candidate !== 'string' || candidate.includes('\0')) {
    throw new Error('That path is not valid.');
  }
  await fs.mkdir(normalizedRoot, { recursive: true });
  const rootReal = await fs.realpath(normalizedRoot);
  const rawCandidate = candidate.trim() || '.';
  const expanded = expandHome(rawCandidate);
  const requested = path.isAbsolute(expanded)
    ? path.normalize(expanded)
    : path.resolve(rootReal, expanded);
  const resolved = await realpathOrNearestAncestor(requested);
  const rel = path.relative(rootReal, resolved);
  if (rel === '') {
    return { absPath: rootReal, relativePath: '.', rootReal };
  }
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `"${rawCandidate}" is outside the agent workspace. Only files inside it can be read or changed.`
    );
  }
  return {
    absPath: resolved,
    relativePath: rel.split(path.sep).join('/'),
    rootReal
  };
}

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function atomicWriteFile(
  absPath: string,
  data: Buffer,
  modeOverride?: number
): Promise<void> {
  const parent = path.dirname(absPath);
  await fs.mkdir(parent, { recursive: true });
  let mode = modeOverride;
  if (mode === undefined) {
    mode = 0o600;
    try {
      const existing = await fs.stat(absPath);
      if (existing.isFile()) mode = existing.mode & 0o777;
    } catch {
      // New file: keep the private 0600 default.
    }
  }
  const tmp = path.join(parent, `.${path.basename(absPath)}.tmp-${crypto.randomBytes(6).toString('hex')}`);
  try {
    await fs.writeFile(tmp, data, { mode });
    await fs.chmod(tmp, mode).catch(() => {});
    await fs.rename(tmp, absPath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

interface CheckpointFileSnapshot {
  relativePath: string;
  existed: boolean;
  mode?: number;
  dataBase64?: string;
  beforeSha256?: string;
  afterExisted?: boolean;
  afterSha256?: string;
}

interface WorkspaceCheckpoint {
  id: string;
  createdAt: string;
  tool: string;
  root: string;
  status: 'pending' | 'applied' | 'undone';
  files: CheckpointFileSnapshot[];
}

function checkpointPath(id: string): string {
  if (!CHECKPOINT_ID_RE.test(id)) throw new Error('Invalid checkpoint id.');
  return path.join(CHECKPOINTS_DIR, `${id}.json`);
}

const MAX_CHECKPOINT_RECORDS = 200;

async function saveCheckpoint(record: WorkspaceCheckpoint): Promise<void> {
  await fs.mkdir(CHECKPOINTS_DIR, { recursive: true, mode: 0o700 });
  await fs.chmod(CHECKPOINTS_DIR, 0o700).catch(() => {});
  const filePath = checkpointPath(record.id);
  const tmp = `${filePath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(tmp, 0o600).catch(() => {});
  await fs.rename(tmp, filePath);
  try {
    const names = (await fs.readdir(CHECKPOINTS_DIR)).filter(
      (name) => name.endsWith('.json') && CHECKPOINT_ID_RE.test(name.slice(0, -5))
    );
    if (names.length > MAX_CHECKPOINT_RECORDS) {
      const stats = await Promise.all(
        names.map(async (name) => {
          const stat = await fs.stat(path.join(CHECKPOINTS_DIR, name)).catch(() => null);
          return { name, mtime: stat?.mtimeMs ?? 0 };
        })
      );
      stats.sort((a, b) => b.mtime - a.mtime);
      for (const stale of stats.slice(MAX_CHECKPOINT_RECORDS)) {
        await fs.rm(path.join(CHECKPOINTS_DIR, stale.name), { force: true }).catch(() => {});
      }
    }
  } catch {
    // Retention cleanup is best-effort and must never fail a file mutation.
  }
}

async function readCheckpoint(id: string): Promise<WorkspaceCheckpoint> {
  const text = await fs.readFile(checkpointPath(id), 'utf8');
  return JSON.parse(text) as WorkspaceCheckpoint;
}

async function captureCheckpoint(
  root: string,
  tool: string,
  candidates: string[]
): Promise<string | null> {
  const rootReal = (await resolveInsideWorkspace(root, '.')).rootReal;
  const seen = new Set<string>();
  const files: CheckpointFileSnapshot[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = await resolveInsideWorkspace(rootReal, candidate);
    if (resolved.relativePath === '.' || seen.has(resolved.relativePath)) continue;
    seen.add(resolved.relativePath);
    const stat = await fs.lstat(resolved.absPath).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (!stat) {
      files.push({ relativePath: resolved.relativePath, existed: false });
      continue;
    }
    if (!stat.isFile()) {
      throw new Error(`"${resolved.relativePath}" is not a regular file.`);
    }
    if (stat.size > MAX_MUTATION_BYTES) {
      throw new Error(
        `"${resolved.relativePath}" is too large to checkpoint safely (limit ${MAX_MUTATION_BYTES} bytes).`
      );
    }
    const bytes = await fs.readFile(resolved.absPath);
    files.push({
      relativePath: resolved.relativePath,
      existed: true,
      mode: stat.mode & 0o777,
      dataBase64: bytes.toString('base64'),
      beforeSha256: sha256(bytes)
    });
  }
  if (files.length === 0) return null;
  const id = `cp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const record: WorkspaceCheckpoint = {
    id,
    createdAt: new Date().toISOString(),
    tool,
    root: rootReal,
    status: 'pending',
    files
  };
  await saveCheckpoint(record);
  return id;
}

async function finalizeCheckpoint(id: string | null): Promise<void> {
  if (!id) return;
  let record: WorkspaceCheckpoint;
  try {
    record = await readCheckpoint(id);
  } catch {
    return;
  }
  for (const file of record.files) {
    try {
      const resolved = await resolveInsideWorkspace(record.root, file.relativePath);
      const stat = await fs.lstat(resolved.absPath);
      if (stat.isFile()) {
        const bytes = await fs.readFile(resolved.absPath);
        file.afterExisted = true;
        file.afterSha256 = sha256(bytes);
      } else {
        file.afterExisted = true;
        file.afterSha256 = 'non-file';
      }
    } catch {
      file.afterExisted = false;
    }
  }
  record.status = 'applied';
  await saveCheckpoint(record);
}

export interface CheckpointSummary {
  id: string;
  createdAt: string;
  tool: string;
  root: string;
  status: WorkspaceCheckpoint['status'];
  files: Array<{ relativePath: string; existed: boolean }>;
}

export async function listCheckpoints(limit = 50): Promise<CheckpointSummary[]> {
  let names: string[];
  try {
    names = await fs.readdir(CHECKPOINTS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const records: CheckpointSummary[] = [];
  for (const name of names) {
    if (!name.endsWith('.json') || !CHECKPOINT_ID_RE.test(name.slice(0, -5))) continue;
    try {
      const record = await readCheckpoint(name.slice(0, -5));
      if (record.status === 'pending') continue;
      records.push({
        id: record.id,
        createdAt: record.createdAt,
        tool: record.tool,
        root: record.root,
        status: record.status,
        files: record.files.map((file) => ({
          relativePath: file.relativePath,
          existed: file.existed
        }))
      });
    } catch {
      // Ignore malformed checkpoint files.
    }
  }
  records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return records.slice(0, Math.max(1, Math.min(limit, 200)));
}

export async function undoCheckpoint(
  id: string,
  options: { force?: boolean } = {}
): Promise<{ restored: string[] }> {
  let record: WorkspaceCheckpoint;
  try {
    record = await readCheckpoint(id);
  } catch {
    throw new Error('Checkpoint not found.');
  }
  if (record.status === 'pending') {
    throw new Error('Checkpoint did not finish; nothing was changed to undo.');
  }
  if (record.status === 'undone') {
    throw new Error('Checkpoint was already undone.');
  }

  const conflicts: string[] = [];
  const currentStates: Array<{ file: CheckpointFileSnapshot; resolved: ResolvedWorkspacePath; exists: boolean }> = [];
  for (const file of record.files) {
    const resolved = await resolveInsideWorkspace(record.root, file.relativePath);
    const stat = await fs.lstat(resolved.absPath).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    const exists = Boolean(stat?.isFile());
    let currentSha: string | undefined;
    if (exists && stat) {
      const bytes = await fs.readFile(resolved.absPath);
      currentSha = sha256(bytes);
    }
    const expectedExisted = file.afterExisted ?? false;
    const expectedSha = file.afterSha256;
    if (exists !== expectedExisted || (exists && expectedSha && currentSha !== expectedSha)) {
      conflicts.push(file.relativePath);
    }
    currentStates.push({ file, resolved, exists });
  }

  if (conflicts.length > 0 && !options.force) {
    throw new Error(
      `Undo blocked: ${conflicts.join(', ')} changed since the agent edited it. Retry with force to overwrite.`
    );
  }

  const restored: string[] = [];
  for (const { file, resolved } of currentStates) {
    if (file.existed && file.dataBase64 !== undefined) {
      await atomicWriteFile(resolved.absPath, Buffer.from(file.dataBase64, 'base64'), file.mode);
    } else if (file.existed) {
      throw new Error(`Checkpoint is missing saved data for ${file.relativePath}.`);
    } else {
      await fs.rm(resolved.absPath, { force: true });
    }
    restored.push(file.relativePath);
  }
  record.status = 'undone';
  await saveCheckpoint(record);
  return { restored };
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') return '';
  return value;
}

function looksBinary(bytes: Buffer): boolean {
  const probe = bytes.subarray(0, Math.min(bytes.length, 8192));
  return probe.includes(0);
}

function checkpointSuffix(id: string | null): string {
  return id ? `\n[checkpoint: ${id}]` : '';
}

export interface WorkspaceToolOptions {
  /** Expose the approval-gated run_command tool (requires a configured workspace). */
  shellEnabled?: boolean;
}

const MAX_SHELL_OUTPUT_CHARS = 24_000;

function runShellCommand(root: string, command: string, timeoutSeconds: number): Promise<string> {
  return new Promise((resolvePromise) => {
    let output = '';
    let truncated = false;
    let settled = false;
    const child = spawn(command, {
      cwd: root,
      shell: true,
      windowsHide: true,
      env: process.env
    });
    const append = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
      if (output.length >= MAX_SHELL_OUTPUT_CHARS) {
        truncated = true;
        return;
      }
      const remaining = MAX_SHELL_OUTPUT_CHARS - output.length;
      const text = chunk.toString('utf8');
      output += text.length > remaining ? `${text.slice(0, remaining)}\n[output truncated]` : text;
      if (text.length > remaining) truncated = true;
      void stream;
    };
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const status =
        code !== null ? `Exit code: ${code}` : `Terminated by signal: ${signal ?? 'unknown'}`;
      resolvePromise(`${status}${truncated ? '\n[output truncated]' : ''}\n${output || '(no output)'}`);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore'
          });
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        child.kill();
      }
      output += `\n[command timed out after ${timeoutSeconds}s]`;
      finish(null, 'SIGTERM');
    }, timeoutSeconds * 1000);
    child.stdout?.on('data', (chunk: Buffer) => append(chunk, 'stdout'));
    child.stderr?.on('data', (chunk: Buffer) => append(chunk, 'stderr'));
    child.on('error', (err) => {
      output += `\n[spawn error: ${err.message}]`;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

export function getWorkspaceTools(root: string, options: WorkspaceToolOptions = {}): UnifiedTool[] {
  const resolve = (candidate: string) => resolveInsideWorkspace(root, candidate);
  const resolveIfPossible = async (candidate: string): Promise<ResolvedWorkspacePath | null> => {
    try {
      return await resolve(candidate);
    } catch {
      return null;
    }
  };

  return [
    {
      name: 'list_dir',
      displayName: 'list_dir',
      description:
        'List the entries in a folder inside the configured workspace (Space). Use "." for the workspace root.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Folder relative to the workspace.' }
        },
        required: ['path'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        try {
          const candidate = requireString(args, 'path') || '.';
          const resolved = await resolve(candidate);
          const stat = await fs.stat(resolved.absPath);
          if (!stat.isDirectory()) {
            return `Error: "${resolved.relativePath}" is a file, not a folder.`;
          }
          const entries = await fs.readdir(resolved.absPath, { withFileTypes: true });
          const sorted = entries
            .map((entry) => ({
              name: entry.name,
              kind: entry.isDirectory() ? 'dir ' : entry.isSymbolicLink() ? 'link' : 'file'
            }))
            .sort((a, b) => {
              if (a.kind !== b.kind) return a.kind === 'dir ' ? -1 : b.kind === 'dir ' ? 1 : 0;
              return a.name.localeCompare(b.name);
            });
          const shown = sorted.slice(0, MAX_LIST_ENTRIES);
          const more =
            sorted.length > shown.length
              ? `\n[${sorted.length - shown.length} more entries not shown]`
              : '';
          const label = resolved.relativePath === '.' ? 'Workspace root' : resolved.relativePath;
          return `${label}: ${sorted.length} ${sorted.length === 1 ? 'entry' : 'entries'}${
            shown.length ? `\n${shown.map((entry) => `${entry.kind} ${entry.name}`).join('\n')}` : ''
          }${more}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'read_file',
      displayName: 'read_file',
      description:
        'Read a UTF-8 text file inside the configured workspace. Large files are capped; use `from` (line number) to continue from the line a previous read named.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File to read, relative to the workspace.' },
          from: { type: 'number', description: 'Line to start at (1-based). Defaults to 1.' },
          lines: { type: 'number', description: 'How many lines to return (max 400).' }
        },
        required: ['path'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        try {
          const candidate = requireString(args, 'path');
          if (!candidate) return 'Error: "path" is required.';
          const resolved = await resolve(candidate);
          const stat = await fs.stat(resolved.absPath);
          if (!stat.isFile()) return `Error: "${resolved.relativePath}" is not a file.`;
          if (stat.size > MAX_READ_BYTES) {
            return `Error: "${resolved.relativePath}" is too large to read (limit ${MAX_READ_BYTES} bytes); use search_files.`;
          }
          const bytes = await fs.readFile(resolved.absPath);
          if (looksBinary(bytes)) {
            return `Error: "${resolved.relativePath}" appears to be a binary file.`;
          }
          if (bytes.length === 0) {
            return `Error: "${resolved.relativePath}" is empty.`;
          }
          const text = bytes.toString('utf8').replace(/\r\n/g, '\n');
          const rawLines = text.split('\n');
          if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') rawLines.pop();
          const totalLines = rawLines.length;
          const fromValue = typeof args.from === 'number' ? args.from : Number(args.from ?? 1);
          const startLine = Number.isFinite(fromValue) ? Math.max(1, Math.floor(fromValue)) : 1;
          if (startLine > totalLines) {
            return totalLines === 0
              ? `Error: "${resolved.relativePath}" is empty.`
              : `Error: from=${startLine} is past the end of "${resolved.relativePath}" (${totalLines} lines).`;
          }
          const linesValue = typeof args.lines === 'number' ? args.lines : Number(args.lines ?? READ_MAX_LINES);
          const maxLines = Number.isFinite(linesValue)
            ? Math.max(1, Math.min(READ_MAX_LINES, Math.floor(linesValue)))
            : READ_MAX_LINES;
          const out: string[] = [];
          let chars = 0;
          let lineNumber = startLine;
          for (; lineNumber <= totalLines && out.length < maxLines; lineNumber += 1) {
            const rawLine = rawLines[lineNumber - 1];
            const clipped = rawLine.length > 2000 ? `${rawLine.slice(0, 2000)} …` : rawLine;
            const line = `${lineNumber}| ${clipped}`;
            if (out.length > 0 && chars + line.length + 1 > READ_MAX_CHARS) break;
            out.push(line);
            chars += line.length + 1;
          }
          const lastShown = lineNumber - 1;
          const nextLine = lastShown + 1;
          const footer =
            nextLine <= totalLines
              ? `\n[Showing lines ${startLine}-${lastShown} of ${totalLines}. Call read_file again with from=${nextLine} to continue.]`
              : '';
          return `${out.join('\n')}${footer}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'search_files',
      displayName: 'search_files',
      description:
        'Search file names and text files inside the configured workspace. Returns up to 60 matches as `path:line: text`.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to search for (case-insensitive).' },
          path: { type: 'string', description: 'Optional folder or file to search under.' }
        },
        required: ['query'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        try {
          const query = requireString(args, 'query').trim();
          if (!query) return 'Error: "query" is required.';
          const needle = query.toLowerCase();
          const startResolved = await resolve(requireString(args, 'path') || '.');
          const results: string[] = [];
          let filesScanned = 0;
          let truncated = false;

          const scanFile = async (absPath: string, relPath: string): Promise<void> => {
            if (results.length >= MAX_SEARCH_RESULTS) {
              truncated = true;
              return;
            }
            if (relPath.toLowerCase().includes(needle)) {
              results.push(`${relPath} (file name matches)`);
            }
            const stat = await fs.lstat(absPath).catch(() => null);
            if (!stat || !stat.isFile() || stat.size > MAX_SEARCH_BYTES) return;
            const bytes = await fs.readFile(absPath).catch(() => null);
            if (!bytes || looksBinary(bytes)) return;
            const lines = bytes.toString('utf8').split(/\r?\n/);
            for (let index = 0; index < lines.length; index += 1) {
              if (lines[index].toLowerCase().includes(needle)) {
                const snippet = lines[index].trim().slice(0, 200);
                results.push(`${relPath}:${index + 1}: ${snippet}`);
                if (results.length >= MAX_SEARCH_RESULTS) {
                  truncated = true;
                  return;
                }
              }
            }
          };

          const walk = async (dirAbs: string, dirRel: string, depth: number): Promise<void> => {
            if (depth > MAX_SEARCH_DEPTH || filesScanned >= MAX_SEARCH_FILES || truncated) return;
            const entries = await fs.readdir(dirAbs, { withFileTypes: true }).catch(() => []);
            for (const entry of entries) {
              if (filesScanned >= MAX_SEARCH_FILES || results.length >= MAX_SEARCH_RESULTS) {
                truncated = true;
                return;
              }
              if (entry.isSymbolicLink()) continue;
              const abs = path.join(dirAbs, entry.name);
              const rel = dirRel === '.' ? entry.name : `${dirRel}/${entry.name}`;
              if (entry.isDirectory()) {
                if (SEARCH_SKIP_DIRS.has(entry.name)) continue;
                await walk(abs, rel, depth + 1);
              } else if (entry.isFile()) {
                filesScanned += 1;
                await scanFile(abs, rel);
              }
            }
          };

          const startStat = await fs.stat(startResolved.absPath);
          if (startStat.isFile()) {
            filesScanned = 1;
            await scanFile(startResolved.absPath, startResolved.relativePath);
          } else if (startStat.isDirectory()) {
            await walk(startResolved.absPath, startResolved.relativePath, 0);
          } else {
            return `Error: "${startResolved.relativePath}" is not a file or folder.`;
          }
          if (results.length === 0) return `No matches for "${query}".`;
          const footer = truncated ? '\n[Results capped; narrow the query or path.]' : '';
          return `${results.join('\n')}${footer}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'write_file',
      displayName: 'write_file',
      description:
        'Create or replace a UTF-8 text file inside the configured workspace. Creating a new file runs directly; overwriting an existing file asks for confirmation. Every change gets an undo checkpoint.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace.' },
          content: { type: 'string', description: 'Complete new contents of the file.' }
        },
        required: ['path', 'content'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: true,
      approvalReason: 'Overwriting an existing workspace file requires confirmation.',
      needsApproval: async (args) => {
        const candidate = requireString(args, 'path');
        if (!candidate) return true;
        const resolved = await resolveIfPossible(candidate);
        if (!resolved) return true;
        const stat = await fs.lstat(resolved.absPath).catch(() => null);
        return Boolean(stat);
      },
      execute: async (args) => {
        try {
          const candidate = requireString(args, 'path');
          const content = args.content;
          if (!candidate) return 'Error: "path" is required.';
          if (typeof content !== 'string') return 'Error: "content" is required.';
          if (content.length > MAX_WRITE_CHARS) {
            return `Error: content is too large (${content.length} chars; limit ${MAX_WRITE_CHARS}).`;
          }
          const resolved = await resolve(candidate);
          if (resolved.relativePath === '.') return 'Error: cannot write to the workspace root.';
          const existing = await fs.lstat(resolved.absPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return null;
            throw err;
          });
          if (existing?.isDirectory()) return `Error: "${resolved.relativePath}" is a folder.`;
          if (existing && existing.size > MAX_MUTATION_BYTES) {
            return `Error: "${resolved.relativePath}" is too large to overwrite safely; use edit_file.`;
          }
          const checkpointId = await captureCheckpoint(root, 'write_file', [resolved.relativePath]);
          const bytes = Buffer.from(content, 'utf8');
          const parentResolved = await resolve(path.posix.dirname(resolved.relativePath));
          await fs.mkdir(parentResolved.absPath, { recursive: true });
          await atomicWriteFile(resolved.absPath, bytes);
          await finalizeCheckpoint(checkpointId);
          return `Wrote ${resolved.relativePath} (${bytes.byteLength} bytes).${checkpointSuffix(checkpointId)}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'edit_file',
      displayName: 'edit_file',
      description:
        'Replace one exact, unique piece of text in a workspace file and leave the rest alone. Always asks for confirmation and records an undo checkpoint.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace.' },
          find: { type: 'string', description: 'Exact text to replace; must occur exactly once.' },
          replace: { type: 'string', description: 'Replacement text.' }
        },
        required: ['path', 'find', 'replace'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: true,
      approvalReason: 'Editing a workspace file always requires confirmation.',
      needsApproval: async () => true,
      execute: async (args) => {
        try {
          const candidate = requireString(args, 'path');
          const find = args.find;
          const replace = args.replace;
          if (!candidate) return 'Error: "path" is required.';
          if (typeof find !== 'string' || !find) return 'Error: "find" is required.';
          if (typeof replace !== 'string') return 'Error: "replace" is required.';
          if (find === replace) return 'Error: find and replace are identical; nothing to change.';
          const resolved = await resolve(candidate);
          const stat = await fs.stat(resolved.absPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return null;
            throw err;
          });
          if (!stat) return `Error: "${resolved.relativePath}" does not exist.`;
          if (!stat.isFile()) return `Error: "${resolved.relativePath}" is not a file.`;
          if (stat.size > MAX_MUTATION_BYTES) {
            return `Error: "${resolved.relativePath}" is too large to edit safely.`;
          }
          const bytes = await fs.readFile(resolved.absPath);
          if (looksBinary(bytes)) return `Error: "${resolved.relativePath}" appears to be binary.`;
          const text = bytes.toString('utf8');
          const first = text.indexOf(find);
          if (first === -1) return `Error: the text to replace was not found in ${resolved.relativePath}.`;
          if (text.indexOf(find, first + 1) !== -1) {
            return `Error: the text to replace appears more than once in ${resolved.relativePath}; include more surrounding context.`;
          }
          const updated = `${text.slice(0, first)}${replace}${text.slice(first + find.length)}`;
          const checkpointId = await captureCheckpoint(root, 'edit_file', [resolved.relativePath]);
          await atomicWriteFile(resolved.absPath, Buffer.from(updated, 'utf8'));
          await finalizeCheckpoint(checkpointId);
          return `Updated ${resolved.relativePath} (${bytes.byteLength} -> ${Buffer.byteLength(updated, 'utf8')} bytes).${checkpointSuffix(checkpointId)}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'move_file',
      displayName: 'move_file',
      description:
        'Move or rename one file inside the configured workspace. Replacing an existing destination asks for confirmation; records an undo checkpoint.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Existing file to move.' },
          to: { type: 'string', description: 'New path relative to the workspace.' }
        },
        required: ['path', 'to'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: true,
      approvalReason: 'Replacing an existing workspace file requires confirmation.',
      needsApproval: async (args) => {
        const destination = requireString(args, 'to');
        if (!destination) return true;
        const resolved = await resolveIfPossible(destination);
        if (!resolved) return true;
        const stat = await fs.lstat(resolved.absPath).catch(() => null);
        return Boolean(stat);
      },
      execute: async (args) => {
        try {
          const fromCandidate = requireString(args, 'path');
          const toCandidate = requireString(args, 'to');
          if (!fromCandidate || !toCandidate) return 'Error: both "path" and "to" are required.';
          const from = await resolve(fromCandidate);
          const to = await resolve(toCandidate);
          if (from.relativePath === '.' || to.relativePath === '.') {
            return 'Error: move_file works on files, not the workspace root.';
          }
          if (from.relativePath === to.relativePath) return 'Error: source and destination are the same file.';
          const fromStat = await fs.stat(from.absPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return null;
            throw err;
          });
          if (!fromStat) return `Error: "${from.relativePath}" does not exist.`;
          if (!fromStat.isFile()) return 'Error: only files are moved, not folders.';
          if (fromStat.size > MAX_MUTATION_BYTES) {
            return `Error: "${from.relativePath}" is too large to move safely.`;
          }
          const toStat = await fs.lstat(to.absPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return null;
            throw err;
          });
          if (toStat?.isDirectory()) return `Error: "${to.relativePath}" is a folder.`;
          if (toStat && toStat.size > MAX_MUTATION_BYTES) {
            return `Error: "${to.relativePath}" is too large to replace safely.`;
          }
          const checkpointId = await captureCheckpoint(root, 'move_file', [from.relativePath, to.relativePath]);
          const parent = await resolve(path.posix.dirname(to.relativePath));
          await fs.mkdir(parent.absPath, { recursive: true });
          try {
            await fs.rename(from.absPath, to.absPath);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
            await fs.copyFile(from.absPath, to.absPath);
            await fs.unlink(from.absPath);
          }
          await finalizeCheckpoint(checkpointId);
          return `Moved ${from.relativePath} to ${to.relativePath}.${checkpointSuffix(checkpointId)}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'delete_file',
      displayName: 'delete_file',
      description:
        'Delete one file inside the configured workspace. Always asks for confirmation and records an undo checkpoint before deleting.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File to delete, relative to the workspace.' }
        },
        required: ['path'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: true,
      approvalReason: 'Deleting a workspace file always requires confirmation.',
      needsApproval: async () => true,
      execute: async (args) => {
        try {
          const candidate = requireString(args, 'path');
          if (!candidate) return 'Error: "path" is required.';
          const resolved = await resolve(candidate);
          if (resolved.relativePath === '.') return 'Error: cannot delete the workspace root.';
          const stat = await fs.stat(resolved.absPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return null;
            throw err;
          });
          if (!stat) return `Error: "${resolved.relativePath}" does not exist.`;
          if (!stat.isFile()) return 'Error: delete_file removes one file, not a folder.';
          if (stat.size > MAX_MUTATION_BYTES) {
            return `Error: "${resolved.relativePath}" is too large to checkpoint before deleting.`;
          }
          const checkpointId = await captureCheckpoint(root, 'delete_file', [resolved.relativePath]);
          await fs.unlink(resolved.absPath);
          await finalizeCheckpoint(checkpointId);
          return `Deleted ${resolved.relativePath}.${checkpointSuffix(checkpointId)}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    ...(options.shellEnabled
      ? [
          {
            name: 'run_command',
            displayName: 'run_command',
            description:
              'Run a shell command in the configured workspace (Space) and return its exit code, stdout, and stderr. Use for builds, tests, git, scripts, and local computer tasks. Always asks for approval; approval lasts only for the current agent run.',
            inputSchema: {
              type: 'object',
              properties: {
                command: { type: 'string', description: 'Shell command to run in the workspace root.' },
                timeout_seconds: {
                  type: 'integer',
                  description: 'Maximum run time in seconds (1-120, default 60).'
                }
              },
              required: ['command'],
              additionalProperties: false
            },
            source: 'builtin' as const,
            requireConfirm: false,
            approvalReason: 'Running a shell command always requires confirmation.',
            needsApproval: async () => true,
            execute: async (args: Record<string, unknown>) => {
              const command = typeof args.command === 'string' ? args.command.trim() : '';
              if (!command) return 'Error: "command" is required.';
              if (command.length > 4000) return 'Error: command is too long (4000 chars max).';
              const rawTimeout =
                typeof args.timeout_seconds === 'number' && Number.isFinite(args.timeout_seconds)
                  ? args.timeout_seconds
                  : 60;
              const timeoutSeconds = Math.round(Math.min(120, Math.max(1, rawTimeout)));
              const result = await runShellCommand(root, command, timeoutSeconds);
              return result.length > 24_000 ? `${result.slice(0, 24_000)}\n[output truncated]` : result;
            }
          }
        ]
      : [])
  ];
}
