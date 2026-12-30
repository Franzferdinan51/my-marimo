import fs from 'node:fs/promises';
import path from 'node:path';

export interface SkillRequirements {
  env: string[];
  bins: string[];
  anyBins: string[];
  config: string[];
  os: string[];
  always: boolean;
  primaryEnv?: string;
  envVars: Array<{ name: string; required: boolean; description?: string }>;
}

export interface SkillEligibility {
  eligible: boolean;
  missing: string[];
  requirements: SkillRequirements;
}

export interface EligibilityContext {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  hasBin?: (bin: string) => Promise<boolean>;
  settings?: unknown;
}

const EMPTY_REQUIREMENTS: SkillRequirements = {
  env: [],
  bins: [],
  anyBins: [],
  config: [],
  os: [],
  always: false,
  envVars: []
};

const binCache = new Map<string, { found: boolean; checkedAt: number }>();
const BIN_CACHE_MS = 30_000;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    return trimmed
      .split(/[,\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed.replace(/'/g, '"'));
    } catch {
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        return trimmed
          .slice(1, -1)
          .split(',')
          .map((item) => unquoteYaml(item))
          .filter(Boolean);
      }
      return trimmed;
    }
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null' || trimmed === '~') return null;
  return unquoteYaml(trimmed);
}

/** Minimal indentation-based YAML parser for skill frontmatter metadata. */
function parseYamlLines(lines: string[], start: number, baseIndent: number): unknown {
  let i = start;
  // Determine if this block is a sequence or mapping from the first content line.
  while (i < lines.length && !lines[i].trim()) i += 1;
  if (i >= lines.length) return undefined;
  const firstIndent = lines[i].search(/\S/);
  const isList = firstIndent >= baseIndent && lines[i].trimStart().startsWith('- ');
  if (isList) {
    const list: unknown[] = [];
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }
      const indent = line.search(/\S/);
      if (indent < firstIndent) break;
      const trimmedLine = line.trim();
      if (indent === firstIndent && trimmedLine.startsWith('-')) {
        const itemText = trimmedLine.replace(/^-\s*/, '').trim();
        if (!itemText) {
          const child = parseYamlLines(lines, i + 1, firstIndent + 2);
          list.push(child);
          i += 1;
        } else if (/^[A-Za-z0-9_-]+\s*:\s*/.test(itemText)) {
          // List of maps (e.g. envVars): parse this item's key plus deeper indented keys.
          const map: Record<string, unknown> = {};
          const colon = itemText.indexOf(':');
          const key = itemText.slice(0, colon).trim();
          const rest = itemText.slice(colon + 1).trim();
          map[key] = rest ? parseInlineValue(rest) : undefined;
          let j = i + 1;
          while (j < lines.length) {
            const next = lines[j];
            if (!next.trim()) {
              j += 1;
              continue;
            }
            const nextIndent = next.search(/\S/);
            if (nextIndent <= firstIndent) break;
            if (nextIndent === firstIndent + 2 && !next.trimStart().startsWith('-')) {
              const t = next.trim();
              const c = t.indexOf(':');
              if (c > 0) {
                const k = t.slice(0, c).trim();
                const v = t.slice(c + 1).trim();
                map[k] = v ? parseInlineValue(v) : parseYamlLines(lines, j + 1, nextIndent + 2);
              }
            }
            j += 1;
          }
          list.push(map);
          i = j;
          continue;
        } else {
          list.push(parseInlineValue(itemText));
        }
      }
      i += 1;
    }
    return list;
  }

  const map: Record<string, unknown> = {};
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) {
      i += 1;
      continue;
    }
    const indent = line.search(/\S/);
    if (indent < firstIndent) break;
    if (indent > firstIndent) {
      i += 1;
      continue;
    }
    const trimmedLine = line.trim();
    const colon = trimmedLine.indexOf(':');
    if (colon <= 0) {
      i += 1;
      continue;
    }
    const key = trimmedLine.slice(0, colon).trim();
    const rest = trimmedLine.slice(colon + 1).trim();
    if (rest) {
      map[key] = parseInlineValue(rest);
      i += 1;
    } else {
      // Find next content line; if it is deeper indented, parse child block.
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || lines[j].trimStart().startsWith('#'))) j += 1;
      if (j < lines.length && lines[j].search(/\S/) > firstIndent) {
        map[key] = parseYamlLines(lines, j, firstIndent + 1);
        // advance past child block
        let k = j;
        while (k < lines.length) {
          if (!lines[k].trim()) {
            k += 1;
            continue;
          }
          if (lines[k].search(/\S/) <= firstIndent) break;
          k += 1;
        }
        i = k;
      } else {
        map[key] = undefined;
        i += 1;
      }
    }
  }
  return map;
}

function extractFrontmatter(rawContent: string): string | null {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) return null;
  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith('\n')) return null;
  return normalized.slice(4, endIdx);
}

export function parseSkillRequirements(rawContent: string): SkillRequirements {
  const frontmatter = extractFrontmatter(rawContent);
  if (!frontmatter) return { ...EMPTY_REQUIREMENTS };

  const lines = frontmatter.split('\n');
  let metadata: unknown;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s/.test(line)) continue;
    const match = line.match(/^metadata\s*:\s*(.*)$/i);
    if (!match) continue;
    const rest = match[1].trim();
    if (rest.startsWith('{')) {
      // Inline JSON/YAML-flow metadata (may span multiple lines).
      let jsonText = rest;
      let depth = (jsonText.match(/\{/g) ?? []).length - (jsonText.match(/\}/g) ?? []).length;
      let j = i + 1;
      while (depth > 0 && j < lines.length) {
        jsonText += `\n${lines[j]}`;
        depth += (lines[j].match(/\{/g) ?? []).length - (lines[j].match(/\}/g) ?? []).length;
        j += 1;
      }
      try {
        metadata = JSON.parse(jsonText);
      } catch {
        try {
          metadata = JSON.parse(jsonText.replace(/'/g, '"'));
        } catch {
          metadata = undefined;
        }
      }
    } else {
      metadata = parseYamlLines(lines, i + 1, 1);
    }
    break;
  }

  if (!metadata || typeof metadata !== 'object') return { ...EMPTY_REQUIREMENTS };
  const meta = asRecord(metadata);
  const namespace =
    meta.openclaw && typeof meta.openclaw === 'object'
      ? asRecord(meta.openclaw)
      : meta.clawdbot && typeof meta.clawdbot === 'object'
        ? asRecord(meta.clawdbot)
        : meta.hermes && typeof meta.hermes === 'object'
          ? asRecord(meta.hermes)
          : meta;
  const requires = asRecord(namespace.requires ?? meta.requires);
  const envVarsRaw = Array.isArray(namespace.envVars) ? namespace.envVars : [];
  const envVars: SkillRequirements['envVars'] = [];
  for (const item of envVarsRaw) {
    const entry = asRecord(item);
    if (typeof entry.name !== 'string' || !entry.name.trim()) continue;
    envVars.push({
      name: entry.name.trim(),
      required: entry.required !== false,
      ...(typeof entry.description === 'string' ? { description: entry.description } : {})
    });
  }
  return {
    env: asStringList(requires.env ?? namespace.env),
    bins: asStringList(requires.bins ?? namespace.bins),
    anyBins: asStringList(requires.anyBins ?? namespace.anyBins),
    config: asStringList(requires.config ?? namespace.config),
    os: asStringList(namespace.os ?? requires.os),
    always: namespace.always === true,
    ...(typeof namespace.primaryEnv === 'string' && namespace.primaryEnv.trim()
      ? { primaryEnv: namespace.primaryEnv.trim() }
      : {}),
    envVars
  };
}

function normalizePlatformName(value: string): string {
  const lower = value.toLowerCase();
  if (lower === 'darwin' || lower === 'macos' || lower === 'mac' || lower === 'osx') return 'darwin';
  if (lower === 'win32' || lower === 'windows' || lower === 'win') return 'win32';
  if (lower === 'linux') return 'linux';
  return lower;
}

async function defaultHasBin(bin: string): Promise<boolean> {
  const cached = binCache.get(bin);
  if (cached && Date.now() - cached.checkedAt < BIN_CACHE_MS) return cached.found;
  let found = false;
  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  const candidates: string[] = [];
  if (bin.includes('/') || bin.includes('\\')) {
    candidates.push(bin);
  } else {
    for (const dir of pathEntries) {
      for (const ext of extensions) {
        candidates.push(path.join(dir, `${bin}${ext}`));
      }
    }
  }
  for (const candidate of candidates) {
    try {
      const stats = await fs.stat(candidate);
      if (!stats.isFile()) continue;
      if (process.platform !== 'win32') {
        try {
          await fs.access(candidate, fs.constants.X_OK);
        } catch {
          continue;
        }
      }
      found = true;
      break;
    } catch {
      // keep looking
    }
  }
  binCache.set(bin, { found, checkedAt: Date.now() });
  return found;
}

function resolveSettingPath(settings: unknown, dotted: string): boolean {
  let current: unknown = settings;
  for (const segment of dotted.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return false;
    current = (current as Record<string, unknown>)[segment];
  }
  if (current === undefined || current === null || current === '') return false;
  if (typeof current === 'boolean') return current;
  return true;
}

export function describeRequirements(req: SkillRequirements): SkillRequirements {
  return {
    env: [...req.env],
    bins: [...req.bins],
    anyBins: [...req.anyBins],
    config: [...req.config],
    os: [...req.os],
    always: req.always,
    ...(req.primaryEnv ? { primaryEnv: req.primaryEnv } : {}),
    envVars: req.envVars.map((item) => ({ ...item }))
  };
}

export async function evaluateSkillEligibility(
  requirements: SkillRequirements,
  context: EligibilityContext = {}
): Promise<SkillEligibility> {
  const req = requirements;
  const env = context.env ?? process.env;
  const platform = normalizePlatformName(context.platform ?? process.platform);
  const hasBin = context.hasBin ?? defaultHasBin;
  const missing: string[] = [];

  if (req.os.length > 0 && !req.os.map(normalizePlatformName).includes(platform)) {
    missing.push(`os: requires ${req.os.join(' or ')} (this is ${platform})`);
  }
  for (const name of req.env) {
    const value = env[name];
    if (typeof value !== 'string' || !value.trim()) {
      missing.push(`env ${name}`);
    }
  }
  for (const bin of req.bins) {
    if (!(await hasBin(bin))) missing.push(`binary ${bin}`);
  }
  // Required envVars count even if not listed in requires.env.
  for (const item of req.envVars) {
    if (!item.required) continue;
    if (req.env.includes(item.name)) continue;
    const value = env[item.name];
    if (typeof value !== 'string' || !value.trim()) missing.push(`env ${item.name}`);
  }
  if (req.anyBins.length > 0) {
    let found = false;
    for (const bin of req.anyBins) {
      if (await hasBin(bin)) {
        found = true;
        break;
      }
    }
    if (!found) missing.push(`one of binaries ${req.anyBins.join(', ')}`);
  }
  for (const key of req.config) {
    if (!resolveSettingPath(context.settings, key)) missing.push(`config ${key}`);
  }

  return { eligible: missing.length === 0, missing, requirements: describeRequirements(req) };
}
