import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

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
  // Run with the archive directory as cwd and pass the bare filename: GNU tar
  // on Windows treats `C:\...` as a remote host spec ("Cannot connect to C").
  const cwd = path.dirname(archivePath);
  const archiveArg = path.basename(archivePath);
  const args = useTar ? (isZip ? ['-tf', archiveArg] : ['-tzf', archiveArg]) : ['-Z1', archiveArg];
  const { stdout } = await execFileAsync(command, args, { cwd, maxBuffer: 8 * 1024 * 1024 });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

const MAX_TAR_DECOMPRESSED_BYTES = 128 * 1024 * 1024;
const MAX_ZIP_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_ARCHIVE_MEMBERS = 5000;

function cString(bytes: Buffer): string {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString('utf8');
}

function parseTarNumber(field: Buffer, label: string): number {
  // Base-256 encoding is rare and not emitted by our download paths; reject it
  // instead of guessing at a size that could be used to mis-frame entries.
  if (field[0] & 0x80) {
    throw new Error(`Archive has an unsupported ${label} encoding.`);
  }
  const text = field.toString('latin1').replace(/\0.*$/, '').trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) {
    throw new Error(`Archive has an invalid ${label} field.`);
  }
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Archive has an invalid ${label} field.`);
  }
  return value;
}

function parsePaxRecords(data: Buffer): Array<{ key: string; value: string }> {
  const records: Array<{ key: string; value: string }> = [];
  let cursor = 0;
  while (cursor < data.length) {
    const space = data.indexOf(0x20, cursor);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(cursor, space).toString('ascii'), 10);
    if (!Number.isFinite(length) || length <= space - cursor || cursor + length > data.length) {
      throw new Error('Archive has a malformed PAX header.');
    }
    const record = data.subarray(space + 1, cursor + length - 1).toString('utf8');
    const equals = record.indexOf('=');
    if (equals > 0) {
      records.push({ key: record.slice(0, equals), value: record.slice(equals + 1) });
    }
    cursor += length;
  }
  return records;
}

/**
 * Validate a gzip-compressed tar in memory BEFORE the system tar runs. The old
 * flow only scanned entry names after extraction, so a crafted archive could
 * create symlinks (or write through them) during unpacking.
 */
function preflightTarGz(buffer: Buffer): void {
  let tar: Buffer;
  try {
    tar = zlib.gunzipSync(buffer, { maxOutputLength: MAX_TAR_DECOMPRESSED_BYTES });
  } catch (err) {
    throw new Error(
      `Could not read tar.gz archive safely: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  let offset = 0;
  let members = 0;
  let pendingLongName: string | null = null;
  let pendingPaxPath: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const type = String.fromCharCode(header[156] || 0x30);
    const size = parseTarNumber(header.subarray(124, 136), 'tar entry size');
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error('Archive is truncated or has a malformed tar entry.');
    }

    if (type === 'L') {
      pendingLongName = cString(tar.subarray(dataStart, dataEnd));
    } else if (type === 'K') {
      // GNU long link name; only applies to the next entry, which will be
      // rejected unless it is a regular file or directory.
    } else if (type === 'x' || type === 'g') {
      const records = parsePaxRecords(tar.subarray(dataStart, dataEnd));
      for (const record of records) {
        // GNU tar/bsdtar override the next header's size/path/linkpath with
        // PAX records. A PAX `size` lets an attacker make preflight skip
        // padding that the real extractor treats as data (hiding a later
        // symlink header), so refuse size records outright and only honor
        // path on per-entry extended headers.
        if (record.key === 'size') {
          throw new Error('Archive contains a PAX size record; size overrides are not allowed.');
        }
        if (record.key === 'linkpath') {
          throw new Error('Archive contains a link entry; links are not allowed.');
        }
        if (/^(GNU\.sparse\.|SCHILY\.xattr\.|LIBARCHIVE)/i.test(record.key)) {
          throw new Error('Archive contains unsupported PAX metadata; extraction refused.');
        }
        if (type === 'x' && record.key === 'path') pendingPaxPath = record.value;
      }
    } else {
      const rawName = cString(header.subarray(0, 100));
      const prefix = cString(header.subarray(345, 500));
      const name = pendingLongName ?? pendingPaxPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
      assertSafeArchiveEntry(name);
      if (type !== '0' && type !== '\0' && type !== '5') {
        const label =
          type === '1' || type === '2'
            ? 'a link (symlink/hardlink)'
            : 'a special file (device, FIFO, or similar)';
        throw new Error(`Archive contains ${label}: ${name}. Only regular files and folders are allowed.`);
      }
      pendingLongName = null;
      pendingPaxPath = null;
      members += 1;
      if (members > MAX_ARCHIVE_MEMBERS) {
        throw new Error('Archive contains too many entries.');
      }
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
}

/**
 * Parse the ZIP central directory before extraction. Symlink entries are
 * represented there via Unix mode bits; rejecting them pre-extract prevents
 * the extractor from creating a link that later entries could write through.
 */
function preflightZip(buffer: Buffer): void {
  const minEocd = 22;
  if (buffer.length < minEocd) throw new Error('Archive is not a valid zip file.');
  const searchStart = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - minEocd; i >= searchStart; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Archive is not a valid zip file.');
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported for plugin extraction.');
  }
  if (entryCount > MAX_ARCHIVE_MEMBERS) {
    throw new Error('Archive contains too many entries.');
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new Error('Archive central directory is outside the file.');
  }

  let cursor = centralOffset;
  let totalUncompressed = 0;
  const centralEnd = centralOffset + centralSize;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Archive has a malformed zip central directory.');
    }
    const versionMadeBy = buffer.readUInt16LE(cursor + 4);
    const flags = buffer.readUInt16LE(cursor + 8);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const nameStart = cursor + 46;
    const next = nameStart + nameLength + extraLength + commentLength;
    if (next > buffer.length) {
      throw new Error('Archive has a truncated zip central directory entry.');
    }
    if (flags & 0x1) {
      throw new Error('Encrypted zip entries are not supported.');
    }
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8');
    assertSafeArchiveEntry(name);
    const hostOs = versionMadeBy >> 8;
    const unixMode = hostOs === 3 ? (externalAttributes >>> 16) & 0xffff : 0;
    if (unixMode !== 0) {
      const fileType = unixMode & 0xf000;
      if (fileType === 0xa000) {
        throw new Error(`Archive contains a symlink entry: ${name}. Links are not allowed.`);
      }
      if (fileType !== 0 && fileType !== 0x4000 && fileType !== 0x8000) {
        throw new Error(`Archive contains a special file entry: ${name}.`);
      }
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('Archive expands to more than the allowed size.');
    }
    cursor = next;
  }
  // Never trust the EOCD entry count alone: walk must consume the entire
  // declared central directory exactly, so hidden extra entries cannot hide
  // unvalidated symlinks/special files.
  if (cursor !== centralEnd) {
    throw new Error('Archive has a malformed or mismatched zip central directory.');
  }
}

async function verifyExtractedTree(root: string, maxBytes: number): Promise<void> {
  let entries = 0;
  let totalBytes = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 64) throw new Error('Archive extracted a directory tree that is too deep.');
    let dirents: import('node:fs').Dirent[];
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      const full = path.join(dir, dirent.name);
      const stat = await fs.lstat(full);
      entries += 1;
      if (entries > MAX_ARCHIVE_MEMBERS) {
        throw new Error('Archive extracted too many entries.');
      }
      if (stat.isSymbolicLink()) {
        throw new Error('Archive extraction produced a link; refusing the archive.');
      }
      if (stat.isDirectory()) {
        await walk(full, depth + 1);
      } else if (stat.isFile()) {
        totalBytes += stat.size;
        if (totalBytes > maxBytes) {
          throw new Error('Archive expands to more than the allowed size.');
        }
      } else {
        throw new Error('Archive extraction produced a special file; refusing the archive.');
      }
    }
  };
  await walk(root, 0);
}

export async function extractArchive(archivePath: string, destDir: string): Promise<void> {
  const lower = archivePath.toLowerCase();
  const isZip = lower.endsWith('.zip');
  const isTarGz = lower.endsWith('.tar.gz') || lower.endsWith('.tgz');
  if (!isZip && !isTarGz) {
    throw new Error('Unsupported archive type (expected .zip, .tar.gz, or .tgz).');
  }
  await fs.mkdir(destDir, { recursive: true });

  // Reject links / special files from the archive headers before any extractor
  // runs and has a chance to create them on disk.
  const archiveBytes = await fs.readFile(archivePath);
  if (isTarGz) preflightTarGz(archiveBytes);
  else preflightZip(archiveBytes);

  const entries = await listEntries(archivePath, isZip);
  if (entries.length > MAX_ARCHIVE_MEMBERS) {
    throw new Error('Archive contains too many entries.');
  }
  for (const entry of entries) assertSafeArchiveEntry(entry);

  const useTar = process.platform !== 'linux';
  const cwd = path.dirname(archivePath);
  const archiveArg = path.basename(archivePath);
  const relativeDest = path.relative(cwd, destDir) || '.';
  const destArg = path.isAbsolute(relativeDest) ? destDir : relativeDest;
  if (isTarGz) {
    await execFileAsync('tar', ['-xzf', archiveArg, '-C', destArg], {
      cwd,
      maxBuffer: 8 * 1024 * 1024
    });
  } else if (useTar) {
    await execFileAsync('tar', ['-xf', archiveArg, '-C', destArg], {
      cwd,
      maxBuffer: 8 * 1024 * 1024
    });
  } else {
    await execFileAsync('unzip', ['-oq', archiveArg, '-d', destArg], {
      cwd,
      maxBuffer: 8 * 1024 * 1024
    });
  }
  // Validate the actual extracted tree too: central-directory sizes can lie,
  // so a lying zip bomb must be caught on disk before callers use it (callers
  // extract into a temporary directory and remove it on failure).
  await verifyExtractedTree(
    destDir,
    isZip ? MAX_ZIP_UNCOMPRESSED_BYTES : MAX_TAR_DECOMPRESSED_BYTES
  );
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}
