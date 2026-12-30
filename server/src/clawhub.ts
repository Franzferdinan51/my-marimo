import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, SKILLS_DIR } from './config.js';
import { downloadToFile, extractArchive, pathExists } from './archive-extract.js';
import { parseSkillMarkdown } from './skill-format.js';
import { archiveSkill, listSkills } from './skills.js';

const CLAWHUB_API = 'https://clawhub.ai/api/v1';
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/;
const SKILL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/;
const MAX_SKILL_FILES = 300;
const MAX_SKILL_BYTES = 8 * 1024 * 1024;

export interface ClawHubSearchEntry {
  slug: string;
  owner: string;
  displayName: string;
  summary: string;
  version?: string;
  downloads?: number;
  official?: boolean;
  categories?: string[];
  canonicalUrl?: string;
  installReference?: string;
}

export interface ClawHubInstallResult {
  name: string;
  description: string;
  dirName: string;
  filePath: string;
  slug: string;
  owner: string;
  version?: string;
  sourceUrl?: string;
  archivedExisting?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function randomToken(): string {
  return crypto.randomBytes(5).toString('hex');
}

function normalizeSearchEntry(raw: unknown): ClawHubSearchEntry | null {
  if (!isRecord(raw)) return null;
  const slug = typeof raw.slug === 'string' ? raw.slug.trim().toLowerCase() : '';
  const owner = typeof raw.ownerHandle === 'string'
    ? raw.ownerHandle.trim()
    : isRecord(raw.owner) && typeof raw.owner.handle === 'string'
      ? raw.owner.handle.trim()
      : '';
  if (!slug || !owner) return null;
  const install = isRecord(raw.install) ? raw.install : {};
  const versionInfo = raw.version;
  const version = typeof versionInfo === 'string'
    ? versionInfo
    : isRecord(versionInfo) && typeof versionInfo.version === 'string'
      ? versionInfo.version
      : undefined;
  return {
    slug,
    owner,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : slug,
    summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
    ...(version ? { version } : {}),
    ...(typeof raw.downloads === 'number' ? { downloads: raw.downloads } : {}),
    ...(typeof raw.official === 'boolean' ? { official: raw.official } : {}),
    ...(Array.isArray(raw.categories) ? { categories: raw.categories.filter((item): item is string => typeof item === 'string') } : {}),
    ...(typeof raw.canonicalUrl === 'string' ? { canonicalUrl: raw.canonicalUrl } : {}),
    ...(typeof install.reference === 'string' ? { installReference: install.reference } : {})
  };
}

export async function searchClawHub(query: string, limit = 20): Promise<{
  entries: ClawHubSearchEntry[];
  query: string;
  source: string;
}> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { entries: [], query: '', source: CLAWHUB_API };
  }
  const bounded = Math.min(Math.max(Math.trunc(limit) || 20, 1), 50);
  const url = `${CLAWHUB_API}/search?q=${encodeURIComponent(trimmed)}&limit=${bounded}&nonSuspiciousOnly=true`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers: { 'user-agent': 'my-marimo-agent/0.5' }
  });
  if (!response.ok) {
    throw new Error(`ClawHub search failed (HTTP ${response.status}).`);
  }
  const raw = await response.json();
  const results = isRecord(raw) && Array.isArray(raw.results) ? raw.results : [];
  return {
    entries: results.map((entry) => normalizeSearchEntry(entry)).filter((entry): entry is ClawHubSearchEntry => Boolean(entry)),
    query: trimmed,
    source: 'https://clawhub.ai'
  };
}

async function inspectSkillTree(root: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  async function visit(current: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = path.join(current, entry.name);
      const stats = await fs.lstat(full);
      if (stats.isSymbolicLink()) {
        throw new Error(`Skill package contains a symbolic link: ${path.relative(root, full)}`);
      }
      if (stats.isDirectory()) await visit(full);
      else if (stats.isFile()) {
        files += 1;
        bytes += stats.size;
        if (files > MAX_SKILL_FILES) throw new Error(`Skill package contains too many files (limit ${MAX_SKILL_FILES}).`);
        if (bytes > MAX_SKILL_BYTES) throw new Error(`Skill package is too large (limit ${MAX_SKILL_BYTES} bytes).`);
      } else {
        throw new Error(`Skill package contains an unsupported file type: ${path.relative(root, full)}`);
      }
    }
  }
  const rootStats = await fs.lstat(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new Error('Skill package root must be a directory.');
  }
  await visit(root);
  return { files, bytes };
}

async function locateSkillDir(root: string, preferredSubpath?: string): Promise<string> {
  if (preferredSubpath) {
    if (path.isAbsolute(preferredSubpath) || preferredSubpath.split(/[\\/]+/).includes('..')) {
      throw new Error('Skill package subpath is invalid.');
    }
    const candidates = [path.resolve(root, preferredSubpath)];
    const children = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const child of children) {
      if (child.isDirectory()) candidates.push(path.resolve(root, child.name, preferredSubpath));
    }
    for (const candidate of candidates) {
      const relative = path.relative(root, candidate);
      if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
      if (await pathExists(path.join(candidate, 'SKILL.md'))) return candidate;
    }
    throw new Error('Downloaded skill package does not contain SKILL.md at the expected path.');
  }

  if (await pathExists(path.join(root, 'SKILL.md'))) return root;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  const matches: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    if (current.depth > 4) continue;
    const entries = await fs.readdir(current.dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === '.git' || entry.name === '__MACOSX') continue;
      const full = path.join(current.dir, entry.name);
      if (await pathExists(path.join(full, 'SKILL.md'))) {
        matches.push(full);
      } else {
        queue.push({ dir: full, depth: current.depth + 1 });
      }
    }
    if (matches.length > 1) break;
  }
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new Error('Downloaded archive contains multiple skills; use a zip download or specify a subpath.');
  throw new Error('Downloaded archive does not contain a SKILL.md.');
}

function githubArchiveFromHandoff(handoff: Record<string, unknown>): { url: string; subpath?: string } {
  const nested = isRecord(handoff.handoff) ? handoff.handoff : handoff;
  const kind = typeof nested.kind === 'string' ? nested.kind : typeof handoff.kind === 'string' ? handoff.kind : '';
  const repoRaw = typeof nested.repo === 'string' ? nested.repo : typeof nested.repository === 'string' ? nested.repository : '';
  const commitRaw = typeof nested.commit === 'string'
    ? nested.commit
    : typeof nested.sha === 'string'
      ? nested.sha
      : typeof handoff.commit === 'string'
        ? handoff.commit
        : '';
  const subpath = typeof nested.path === 'string' ? nested.path : typeof handoff.path === 'string' ? handoff.path : undefined;
  if (!/github/i.test(kind) && !/github\.com/i.test(repoRaw)) {
    throw new Error('Unsupported ClawHub handoff type.');
  }
  if (!/^[0-9a-f]{40}$/i.test(commitRaw)) {
    throw new Error('ClawHub handoff is missing a valid 40-character commit SHA.');
  }
  let parsed: URL;
  try {
    parsed = new URL(repoRaw);
  } catch {
    throw new Error('ClawHub handoff repository URL is invalid.');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
    throw new Error('ClawHub handoff must point at a GitHub https repository.');
  }
  const parts = parsed.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
  if (parts.length !== 2) throw new Error('ClawHub handoff repository must be GitHub owner/repo.');
  return {
    url: `https://codeload.github.com/${parts[0]}/${parts[1]}/tar.gz/${commitRaw.toLowerCase()}`,
    ...(subpath ? { subpath } : {})
  };
}

export async function installClawHubSkill(input: { slug: string; owner: string }): Promise<ClawHubInstallResult> {
  const slug = input.slug.trim().toLowerCase();
  const owner = input.owner.trim();
  if (!slug || slug.length > 64 || !SLUG_RE.test(slug)) {
    throw new Error('Invalid ClawHub skill slug.');
  }
  if (!owner || owner.length > 64 || !OWNER_RE.test(owner)) {
    throw new Error('Invalid ClawHub owner handle.');
  }

  const infoUrl = `${CLAWHUB_API}/skills/${encodeURIComponent(slug)}?owner=${encodeURIComponent(owner)}`;
  const infoResponse = await fetch(infoUrl, {
    signal: AbortSignal.timeout(20_000),
    headers: { 'user-agent': 'my-marimo-agent/0.5' }
  });
  if (!infoResponse.ok) {
    throw new Error(`ClawHub skill lookup failed (HTTP ${infoResponse.status}).`);
  }
  const infoRaw = await infoResponse.json();
  const infoSkill = isRecord(infoRaw) && isRecord(infoRaw.skill) ? infoRaw.skill : isRecord(infoRaw) ? infoRaw : {};
  if (infoSkill.isSuspicious === true) {
    throw new Error('ClawHub marks this skill as suspicious; install was refused.');
  }
  const version = isRecord(infoSkill.latestVersion) && typeof infoSkill.latestVersion.version === 'string'
    ? infoSkill.latestVersion.version
    : typeof infoSkill.version === 'string'
      ? infoSkill.version
      : undefined;
  const sourceUrl = typeof infoSkill.canonicalUrl === 'string'
    ? infoSkill.canonicalUrl
    : `https://clawhub.ai/${encodeURIComponent(owner)}/skills/${encodeURIComponent(slug)}`;

  const tempRoot = path.join(DATA_DIR, `.skill-install-${Date.now()}-${randomToken()}`);
  await fs.mkdir(tempRoot, { recursive: true });
  try {
    const downloadUrl = `${CLAWHUB_API}/download?slug=${encodeURIComponent(slug)}&owner=${encodeURIComponent(owner)}`;
    const response = await fetch(downloadUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(45_000),
      headers: { 'user-agent': 'my-marimo-agent/0.5' }
    });
    if (!response.ok) {
      throw new Error(`ClawHub download failed (HTTP ${response.status}).`);
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > 25 * 1024 * 1024) {
      throw new Error('ClawHub download is too large.');
    }

    let skillDir: string;
    if (contentType.includes('application/json')) {
      let handoff: unknown;
      try {
        handoff = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new Error('ClawHub returned invalid JSON handoff data.');
      }
      if (!isRecord(handoff)) throw new Error('ClawHub returned an unexpected handoff payload.');
      const github = githubArchiveFromHandoff(handoff);
      const archivePath = path.join(tempRoot, 'skill.tar.gz');
      await downloadToFile(github.url, archivePath);
      const extractDir = path.join(tempRoot, 'extract');
      await extractArchive(archivePath, extractDir);
      const found = await locateSkillDir(extractDir, github.subpath);
      skillDir = found;
    } else {
      const archivePath = path.join(tempRoot, 'skill.zip');
      await fs.writeFile(archivePath, bytes);
      const extractDir = path.join(tempRoot, 'extract');
      await extractArchive(archivePath, extractDir);
      skillDir = await locateSkillDir(extractDir);
    }

    await inspectSkillTree(skillDir);
    const skillFile = path.join(skillDir, 'SKILL.md');
    const rawSkill = await fs.readFile(skillFile, 'utf8');
    const parsed = parseSkillMarkdown(rawSkill, slug);
    if (!parsed) {
      throw new Error('Downloaded SKILL.md has invalid frontmatter (needs name and description).');
    }
    if (parsed.description.length > 1024) {
      throw new Error('Downloaded skill description is too long.');
    }
    if (!SKILL_RE.test(parsed.name)) {
      throw new Error(`Downloaded skill name is invalid for My Marimo: ${parsed.name}`);
    }

    // Archive any local skill with the same display name or target directory, never hard-delete.
    const existingSkills = await listSkills();
    let archivedExisting: string | undefined;
    for (const existing of existingSkills) {
      if (existing.source === 'plugin' || existing.readOnly) continue;
      if (existing.dirName === slug || existing.name.toLowerCase() === parsed.name.toLowerCase()) {
        const archived = await archiveSkill(existing.dirName);
        if (archived.archived) archivedExisting = archived.archivePath;
      }
    }

    const skillsRoot = path.resolve(SKILLS_DIR);
    const destination = path.resolve(skillsRoot, slug);
    const relative = path.relative(skillsRoot, destination);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Skill destination escapes the skills directory.');
    }
    if (await pathExists(destination)) {
      const archived = await archiveSkill(slug);
      if (!archived.archived) throw new Error('Target skill folder already exists and could not be archived.');
      archivedExisting = archived.archivePath;
    }
    await fs.mkdir(skillsRoot, { recursive: true });
    await fs.cp(skillDir, destination, { recursive: true, dereference: false });
    await fs.writeFile(
      path.join(destination, 'clawhub.json'),
      `${JSON.stringify(
        {
          slug,
          owner,
          version,
          source: sourceUrl,
          installedAt: new Date().toISOString()
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    return {
      name: parsed.name,
      description: parsed.description,
      dirName: slug,
      filePath: `skills/${slug}/SKILL.md`,
      slug,
      owner,
      ...(version ? { version } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(archivedExisting ? { archivedExisting } : {})
    };
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
