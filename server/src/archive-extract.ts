import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export async function downloadToFile(url: string, destPath: string, maxBytes = MAX_DOWNLOAD_BYTES): Promise<number> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Download URL is not valid.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Download URL must be http or https.');
  }

  const response = await fetch(parsed, {
    redirect: 'follow',
    signal: AbortSignal.timeout(45_000),
    headers: { 'user-agent': 'my-marimo-agent/0.5' }
  });
  if (!response.ok) {
    throw new Error(`Download failed (HTTP ${response.status}).`);
  }
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) {
    throw new Error(`Download is too large (${declared} bytes, limit ${maxBytes}).`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) {
    throw new Error(`Download is too large (${bytes.byteLength} bytes, limit ${maxBytes}).`);
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, bytes);
  return bytes.byteLength;
}

function assertSafeArchiveEntry(entry: string): void {
  const name = entry.trim();
  if (!name) return;
  if (name.startsWith('/') || name.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(name)) {
    throw new Error(`Archive contains an absolute path: ${name}`);
  }
  if (name.includes('\0')) {
    throw new Error('Archive contains a path with a null byte.');
  }
  const parts = name.split(/[\\/]+/).filter((part) => part.length > 0 && part !== '.');
  if (parts.some((part) => part === '..')) {
    throw new Error(`Archive contains a path traversal entry: ${name}`);
  }
}

async function listEntries(archivePath: string, isZip: boolean): Promise<string[]> {
  const useTar = process.platform !== 'linux';
  const command = useTar ? 'tar' : 'unzip';
  const args = useTar ? (isZip ? ['-tf', archivePath] : ['-tzf', archivePath]) : ['-Z1', archivePath];
  const { stdout } = await execFileAsync(command, args, { maxBuffer: 8 * 1024 * 1024 });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function extractArchive(archivePath: string, destDir: string): Promise<void> {
  const lower = archivePath.toLowerCase();
  const isZip = lower.endsWith('.zip');
  const isTarGz = lower.endsWith('.tar.gz') || lower.endsWith('.tgz');
  if (!isZip && !isTarGz) {
    throw new Error('Unsupported archive type (expected .zip, .tar.gz, or .tgz).');
  }
  await fs.mkdir(destDir, { recursive: true });

  const entries = await listEntries(archivePath, isZip);
  if (entries.length > 5000) {
    throw new Error('Archive contains too many entries.');
  }
  for (const entry of entries) assertSafeArchiveEntry(entry);

  const useTar = process.platform !== 'linux';
  if (isTarGz) {
    await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir], { maxBuffer: 8 * 1024 * 1024 });
  } else if (useTar) {
    await execFileAsync('tar', ['-xf', archivePath, '-C', destDir], { maxBuffer: 8 * 1024 * 1024 });
  } else {
    await execFileAsync('unzip', ['-oq', archivePath, '-d', destDir], { maxBuffer: 8 * 1024 * 1024 });
  }
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}
