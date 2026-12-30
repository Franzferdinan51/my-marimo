import fs from 'node:fs/promises';
import path from 'node:path';
import { SKILLS_DIR } from './config.js';
import {
  capSkillBody,
  MAX_SKILL_BODY_CHARS,
  MAX_SKILL_DESCRIPTION_CHARS,
  parseSkillMarkdown
} from './skill-format.js';
import { listPluginSkills, loadPluginSkill } from './plugins.js';
import { loadSettings } from './config.js';
import {
  evaluateSkillEligibility,
  parseSkillRequirements,
  type SkillRequirements
} from './skill-requirements.js';

export {
  capSkillBody,
  MAX_SKILL_BODY_CHARS,
  MAX_SKILL_DESCRIPTION_CHARS,
  parseSkillMarkdown
} from './skill-format.js';

export interface SkillMetadata {
  name: string;
  description: string;
  dirName: string;
  filePath: string;
  updatedAt?: string;
  source?: 'local' | 'plugin';
  pluginName?: string;
  readOnly?: boolean;
  eligible?: boolean;
  missingRequirements?: string[];
  requirements?: SkillRequirements;
}

export interface ParsedSkill extends SkillMetadata {
  body: string;
  truncated?: boolean;
}

function isSafeSkillSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
  return !trimmed.includes('..');
}

async function resolveContainedSkillPath(dirName: string): Promise<string | null> {
  if (!isSafeSkillSegment(dirName)) {
    return null;
  }

  let realSkillsDir: string;
  try {
    realSkillsDir = await fs.realpath(SKILLS_DIR);
  } catch {
    return null;
  }

  const candidateDir = path.join(SKILLS_DIR, dirName);
  const candidateFile = path.join(candidateDir, 'SKILL.md');

  try {
    const [dirStat, fileStat, realDir, realFile] = await Promise.all([
      fs.lstat(candidateDir),
      fs.lstat(candidateFile),
      fs.realpath(candidateDir),
      fs.realpath(candidateFile)
    ]);

    if (dirStat.isSymbolicLink() || fileStat.isSymbolicLink()) {
      return null;
    }

    const prefix = realSkillsDir.endsWith(path.sep) ? realSkillsDir : `${realSkillsDir}${path.sep}`;
    if (!realDir.startsWith(prefix) || !realFile.startsWith(prefix)) {
      return null;
    }

    return realFile;
  } catch {
    return null;
  }
}

export async function listSkills(): Promise<SkillMetadata[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(SKILLS_DIR, { withFileTypes: true });
  } catch {
    return [...(await listPluginSkills())];
  }

  const skills: SkillMetadata[] = [];
  const sortedDirs = entries
    .filter(
      (entry) =>
        entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.')
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const settings = await loadSettings().catch(() => ({}));
  for (const dirName of sortedDirs) {
    const skillPath = await resolveContainedSkillPath(dirName);
    if (!skillPath) continue;

    try {
      const [raw, stat] = await Promise.all([
        fs.readFile(skillPath, 'utf8'),
        fs.stat(skillPath)
      ]);
      const parsed = parseSkillMarkdown(raw, dirName);
      if (parsed) {
        const requirements = parseSkillRequirements(raw);
        const eligibility = await evaluateSkillEligibility(requirements, { settings });
        skills.push({
          name: parsed.name,
          description: parsed.description,
          dirName,
          filePath: `skills/${dirName}/SKILL.md`,
          updatedAt: stat.mtime.toISOString(),
          eligible: eligibility.eligible,
          ...(eligibility.missing.length > 0 ? { missingRequirements: eligibility.missing } : {}),
          ...(requirements.env.length > 0 ||
          requirements.bins.length > 0 ||
          requirements.anyBins.length > 0 ||
          requirements.config.length > 0 ||
          requirements.os.length > 0 ||
          requirements.envVars.length > 0
            ? { requirements }
            : {})
        });
      }
    } catch {
      // ignore missing or unreadable SKILL.md
    }
  }

  return [...skills, ...(await listPluginSkills())];
}

export async function loadSkillByName(
  name: string,
  options: { allowIneligible?: boolean } = {}
): Promise<ParsedSkill | null> {
  const trimmed = name.trim();
  if (!trimmed || /[/\\]|\.\./.test(trimmed) || trimmed.includes('\0')) {
    return null;
  }

  if (trimmed.includes(':')) {
    const pluginSkill = await loadPluginSkill(trimmed);
    if (pluginSkill) return pluginSkill;
  }

  const needle = trimmed.toLowerCase();
  const skills = await listSkills();
  const match = skills.find(
    (s) => s.name.toLowerCase() === needle || s.dirName.toLowerCase() === needle
  );
  if (!match) return null;
  if (match.eligible === false && !options.allowIneligible) return null;

  const containedPath = await resolveContainedSkillPath(match.dirName);
  if (!containedPath) return null;

  const raw = await fs.readFile(containedPath, 'utf8');
  const parsed = parseSkillMarkdown(raw, match.dirName);
  if (!parsed) return null;

  const capped = capSkillBody(parsed.body);
  return {
    ...match,
    body: capped.body,
    truncated: capped.truncated
  };
}

export function formatSkillCatalog(skills: SkillMetadata[]): string {
  const ready = skills.filter((skill) => skill.eligible !== false);
  if (ready.length === 0) return '';
  const lines = ready.map((s) => {
    const desc =
      s.description.length > MAX_SKILL_DESCRIPTION_CHARS
        ? `${s.description.slice(0, MAX_SKILL_DESCRIPTION_CHARS - 3).trimEnd()}...`
        : s.description;
    return `- ${s.name}: ${desc}`;
  });
  return [
    '## Skills (on demand)',
    'Call `load_skill` with a skill name only when the task matches:',
    ...lines
  ].join('\n');
}

export function normalizeSkillSlug(raw: string): string | null {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) return null;
  return slug;
}

export interface SaveSkillInput {
  name: string;
  description: string;
  body: string;
}

export interface SaveSkillResult {
  skill: SkillMetadata;
  created: boolean;
}

/**
 * Create or update a local Markdown skill under data/skills/<slug>/SKILL.md.
 * Writes atomically and rejects unsafe slugs, symlinked targets, and oversized bodies.
 */
export async function saveSkill(input: SaveSkillInput): Promise<SaveSkillResult> {
  const requested = input.name.trim();
  if (requested.includes(':')) {
    throw new Error('Plugin skills are read-only. Create a separate local skill instead.');
  }
  let dirName = normalizeSkillSlug(input.name);
  if (dirName && isSafeSkillSegment(requested)) {
    const existingPath = await resolveContainedSkillPath(requested);
    if (existingPath) dirName = requested;
  }
  if (!dirName) {
    throw new Error('Skill name must contain at least one letter or number (a-z, 0-9, hyphens).');
  }
  const description = input.description.replace(/\s+/g, ' ').trim();
  if (!description) {
    throw new Error('Skill description is required.');
  }
  if (description.length > MAX_SKILL_DESCRIPTION_CHARS) {
    throw new Error(`Skill description must be ${MAX_SKILL_DESCRIPTION_CHARS} characters or fewer.`);
  }
  const body = input.body.replace(/\r\n/g, '\n').trim();
  if (!body) {
    throw new Error('Skill instructions body is required.');
  }
  if (body.length > MAX_SKILL_BODY_CHARS) {
    throw new Error(`Skill body must be ${MAX_SKILL_BODY_CHARS} characters or fewer.`);
  }

  await fs.mkdir(SKILLS_DIR, { recursive: true });
  const skillDir = path.join(SKILLS_DIR, dirName);
  const skillFile = path.join(skillDir, 'SKILL.md');

  const dirStat = await fs.lstat(skillDir).catch(() => null);
  if (dirStat?.isSymbolicLink()) {
    throw new Error('Refusing to write through a symlinked skill directory.');
  }
  if (dirStat && !dirStat.isDirectory()) {
    throw new Error('A non-directory file already exists with that skill name.');
  }
  const existingStat = await fs.lstat(skillFile).catch(() => null);
  if (existingStat?.isSymbolicLink()) {
    throw new Error('Refusing to write through a symlinked SKILL.md.');
  }
  if (existingStat && !existingStat.isFile()) {
    throw new Error('SKILL.md exists but is not a regular file.');
  }

  await fs.mkdir(skillDir, { recursive: true });
  const content = `---\nname: ${dirName}\ndescription: ${description}\n---\n\n${body}\n`;
  const tmpFile = path.join(skillDir, `.SKILL.md.tmp-${process.pid}-${Date.now()}`);
  await fs.writeFile(tmpFile, content, { encoding: 'utf8', mode: 0o644 });
  await fs.rename(tmpFile, skillFile);
  const stat = await fs.stat(skillFile);

  return {
    created: !existingStat,
    skill: {
      name: dirName,
      description,
      dirName,
      filePath: `skills/${dirName}/SKILL.md`,
      updatedAt: stat.mtime.toISOString()
    }
  };
}

/** Archive a skill (never hard-deletes) so it is recoverable from data/skills/.archive/. */
export async function archiveSkill(name: string): Promise<{ archived: boolean; archivePath?: string }> {
  if (name.includes(':')) return { archived: false };
  let targetDir = isSafeSkillSegment(name) ? name.trim() : normalizeSkillSlug(name);
  let contained = targetDir ? await resolveContainedSkillPath(targetDir) : null;
  if (!contained) {
    const slug = normalizeSkillSlug(name);
    if (slug && slug !== targetDir) {
      targetDir = slug;
      contained = await resolveContainedSkillPath(slug);
    }
  }
  if (!contained || !targetDir) return { archived: false };
  const skillDir = path.dirname(contained);
  const archiveRoot = path.join(SKILLS_DIR, '.archive');
  const archiveDir = path.join(archiveRoot, `${targetDir}-${Date.now()}`);
  await fs.mkdir(archiveRoot, { recursive: true });
  await fs.rename(skillDir, archiveDir);
  return { archived: true, archivePath: `skills/.archive/${path.basename(archiveDir)}` };
}
