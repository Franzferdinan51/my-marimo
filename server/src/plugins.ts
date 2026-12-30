import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DATA_DIR,
  PLUGIN_CATALOG_CACHE_PATH,
  PLUGIN_DATA_DIR,
  PLUGIN_STATE_PATH,
  PLUGINS_DIR,
  type McpConfig,
  type McpServerConfig
} from './config.js';
import { downloadToFile, extractArchive, pathExists } from './archive-extract.js';
import {
  capSkillBody,
  MAX_SKILL_DESCRIPTION_CHARS,
  parseSkillMarkdown
} from './skill-format.js';

export const CATALOG_URL = 'https://hermes-agent.nousresearch.com/docs/api/plugin-catalog.json';
export const PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
export const MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
const HERMES_EXTENSION = 'com.nousresearch.hermes';

const PLUGIN_NAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const SKILL_DIR_RE = /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/;
const MCP_SERVER_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const SHA_RE = /^[0-9a-f]{40}$/i;
const MAX_PACKAGE_FILES = 2000;
const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;

export interface PluginSource {
  kind: 'catalog' | 'local' | 'git';
  catalogName?: string;
  repo?: string;
  sha?: string;
  path?: string;
}

interface PluginStateEntry {
  enabled: boolean;
  installedAt: string;
  source: PluginSource;
}

interface PluginsStateFile {
  version: 1;
  plugins: Record<string, PluginStateEntry>;
}

interface PluginManifest {
  schema: string;
  name: string;
  version?: string;
  description: string;
  author?: { name: string };
  homepage?: string;
  repository?: string;
  license?: string;
  extensions: Record<string, unknown>;
}

interface PluginSkillRecord {
  name: string;
  description: string;
  body: string;
  dirName: string;
}

interface PluginMcpRecord {
  name: string;
  transport: 'stdio' | 'streamable-http';
  command?: string;
  args?: string[];
  envTemplate?: Record<string, string>;
  cwdTemplate?: string;
  url?: string;
  headersTemplate?: Record<string, string>;
  trust: 'full' | 'untrusted';
}

export interface PluginPackage {
  root: string;
  manifest: PluginManifest;
  skills: PluginSkillRecord[];
  mcpServers: PluginMcpRecord[];
  fileCount: number;
  totalBytes: number;
  hasLocalCommand: boolean;
}

interface DiscoveredPlugin {
  status: InstalledPluginStatus;
  pkg?: PluginPackage;
  root?: string;
}

export interface PluginSkillInfo {
  name: string;
  qualifiedName: string;
  description: string;
}

export interface PluginMcpInfo {
  name: string;
  id: string;
  transport: 'stdio' | 'streamable-http';
  trust: 'full' | 'untrusted';
  command?: string;
  url?: string;
}

export interface InstalledPluginStatus {
  name: string;
  enabled: boolean;
  installedAt?: string;
  version?: string;
  description: string;
  author?: string;
  source?: PluginSource;
  path: string;
  skills: PluginSkillInfo[];
  mcpServers: PluginMcpInfo[];
  hasLocalCommand?: boolean;
  error?: string;
  archivePath?: string;
}

export interface CatalogEntry {
  name: string;
  repo: string;
  sha: string;
  description: string;
  category?: string;
  maintainer?: string;
  version?: string;
  docsUrl?: string;
  subdir?: string;
  portable: boolean;
  removed?: boolean;
}

export interface CatalogSearchResult {
  entries: CatalogEntry[];
  total: number;
  generatedAt?: string;
  sourceCommit?: string;
  fetchedAt?: string;
  cached: boolean;
  stale: boolean;
  catalogUrl: string;
}

interface CatalogData {
  entries: CatalogEntry[];
  removed: string[];
  generatedAt?: string;
  sourceCommit?: string;
  fetchedAt: string;
  fetchedFromNetwork: boolean;
  stale: boolean;
}

let mutationChain: Promise<unknown> = Promise.resolve();
let catalogMemoryCache: CatalogData | null = null;

function withPluginsLock<T>(task: () => Promise<T>): Promise<T> {
  const next = mutationChain.then(task, task);
  mutationChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isContained(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function randomToken(): string {
  return crypto.randomBytes(5).toString('hex');
}

async function writeJsonAtomic(targetPath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.${randomToken()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, targetPath);
}

async function readJsonFile(targetPath: string): Promise<unknown> {
  const raw = await fs.readFile(targetPath, 'utf8');
  return JSON.parse(raw);
}

function sanitizeSource(raw: unknown): PluginSource | undefined {
  if (!isRecord(raw)) return undefined;
  const kind = raw.kind === 'catalog' || raw.kind === 'git' || raw.kind === 'local' ? raw.kind : undefined;
  if (!kind) return undefined;
  return {
    kind,
    ...(typeof raw.catalogName === 'string' && raw.catalogName ? { catalogName: raw.catalogName } : {}),
    ...(typeof raw.repo === 'string' && raw.repo ? { repo: raw.repo } : {}),
    ...(typeof raw.sha === 'string' && SHA_RE.test(raw.sha) ? { sha: raw.sha } : {}),
    ...(typeof raw.path === 'string' && raw.path ? { path: raw.path } : {})
  };
}

async function loadState(): Promise<PluginsStateFile> {
  try {
    const raw = await readJsonFile(PLUGIN_STATE_PATH);
    if (!isRecord(raw) || !isRecord(raw.plugins)) {
      return { version: 1, plugins: {} };
    }
    const plugins: Record<string, PluginStateEntry> = {};
    for (const [name, entry] of Object.entries(raw.plugins)) {
      if (!PLUGIN_NAME_RE.test(name) || !isRecord(entry)) continue;
      const source = sanitizeSource(entry.source);
      plugins[name] = {
        enabled: entry.enabled === true,
        installedAt: typeof entry.installedAt === 'string' ? entry.installedAt : new Date().toISOString(),
        source: source ?? { kind: 'local' }
      };
    }
    return { version: 1, plugins };
  } catch {
    return { version: 1, plugins: {} };
  }
}

async function saveState(state: PluginsStateFile): Promise<void> {
  await writeJsonAtomic(PLUGIN_STATE_PATH, state);
}

function pluginDataPath(name: string): string {
  return path.join(PLUGIN_DATA_DIR, name);
}

export function pluginMcpServerId(pluginName: string, serverName: string): string {
  const slugPart = (input: string): string => input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `plugin__${slugPart(pluginName)}__${slugPart(serverName)}`;
}

function validatePluginName(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 64 || !PLUGIN_NAME_RE.test(raw)) {
    throw new Error('plugin.json name must be 1-64 lowercase letters, digits, or hyphens.');
  }
  return raw;
}

async function inspectTree(root: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;

  async function visit(current: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const stats = await fs.lstat(full);
      if (stats.isSymbolicLink()) {
        throw new Error(`Package contains a symbolic link: ${path.relative(root, full)}`);
      }
      if (stats.isDirectory()) {
        await visit(full);
      } else if (stats.isFile()) {
        files += 1;
        bytes += stats.size;
        if (files > MAX_PACKAGE_FILES) {
          throw new Error(`Package contains too many files (limit ${MAX_PACKAGE_FILES}).`);
        }
        if (bytes > MAX_PACKAGE_BYTES) {
          throw new Error(`Package is too large (limit ${MAX_PACKAGE_BYTES} bytes).`);
        }
      } else {
        throw new Error(`Package contains an unsupported file type: ${path.relative(root, full)}`);
      }
    }
  }

  const rootStats = await fs.lstat(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new Error('Plugin package path must be a directory (not a symlink).');
  }
  await visit(root);
  return { files, bytes };
}

function validateStdioCommand(raw: unknown, root: string): string {
  if (typeof raw !== 'string') {
    throw new Error('stdio MCP servers require a command string.');
  }
  const command = raw.trim();
  if (!command || command.includes('\0')) {
    throw new Error('stdio MCP server command is empty or invalid.');
  }
  if (command.startsWith('./')) {
    const resolved = path.resolve(root, command.slice(2));
    if (!isContained(root, resolved)) {
      throw new Error(`stdio command escapes the plugin root: ${command}`);
    }
    return command;
  }
  if (/[\s/\\]/.test(command)) {
    throw new Error(`stdio command must be a single executable token or a ./ path inside the plugin: ${command}`);
  }
  return command;
}

function validateCwdTemplate(raw: unknown, root: string, dataDir: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('MCP cwd must be a non-empty string.');
  }
  const value = raw.trim();
  if (!(value.startsWith('./') || value.startsWith('${PLUGIN_ROOT}') || value.startsWith('${PLUGIN_DATA}'))) {
    throw new Error('MCP cwd must start with ./, ${PLUGIN_ROOT}, or ${PLUGIN_DATA}.');
  }
  const resolved = expandPathTokens(value, root, dataDir);
  if (!isContained(root, resolved) && !isContained(dataDir, resolved)) {
    throw new Error(`MCP cwd escapes plugin directories: ${value}`);
  }
  return value;
}

function validateUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('streamable-http MCP servers require a url.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`MCP url is not valid: ${raw}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('MCP url must use https:// (or http:// on localhost).');
  }
  if (parsed.username || parsed.password) {
    throw new Error('MCP url must not contain credentials; use headers or environment variables.');
  }
  if (parsed.hash) {
    throw new Error('MCP url must not contain a fragment.');
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (!loopback) {
      throw new Error('Plain http:// MCP urls are only allowed on localhost.');
    }
  }
  return raw.trim();
}

function validateStringMap(raw: unknown, label: string): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    throw new Error(`${label} must be an object of string values.`);
  }
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!key || key.includes('\0') || typeof value !== 'string') {
      throw new Error(`${label} entries must be string key/value pairs.`);
    }
    output[key] = value;
  }
  return output;
}

function readTrust(extensions: Record<string, unknown>, serverName: string): 'full' | 'untrusted' {
  const hermes = extensions[HERMES_EXTENSION];
  if (!isRecord(hermes) || !isRecord(hermes.servers)) return 'untrusted';
  const serverMeta = hermes.servers[serverName];
  if (isRecord(serverMeta) && serverMeta.trust === 'full') return 'full';
  return 'untrusted';
}

function expandPathTokens(value: string, root: string, dataDir: string): string {
  return value.split('${PLUGIN_ROOT}').join(root).split('${PLUGIN_DATA}').join(dataDir);
}

function resolveEnvValue(value: string, root: string, dataDir: string): string | undefined {
  const expanded = expandPathTokens(value, root, dataDir);
  const ref = expanded.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/) ?? expanded.match(/^\$([A-Za-z_][A-Za-z0-9_]*)$/);
  if (ref) {
    const resolved = process.env[ref[1]];
    return resolved === undefined ? undefined : resolved;
  }
  return expanded;
}

function expandEnvMap(
  template: Record<string, string> | undefined,
  root: string,
  dataDir: string
): Record<string, string> | undefined {
  if (!template) return undefined;
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(template)) {
    const resolved = resolveEnvValue(value, root, dataDir);
    if (resolved !== undefined) output[key] = resolved;
  }
  return output;
}

export async function readPluginPackage(root: string): Promise<PluginPackage> {
  const { files, bytes } = await inspectTree(root);
  const pluginJsonPath = path.join(root, 'plugin.json');
  if (!(await pathExists(pluginJsonPath))) {
    throw new Error('Not an Agent Plugins v1 portable package: plugin.json is missing.');
  }
  let rawManifest: unknown;
  try {
    rawManifest = await readJsonFile(pluginJsonPath);
  } catch (error) {
    throw new Error(`plugin.json is not valid JSON: ${(error as Error).message}`);
  }
  if (!isRecord(rawManifest)) {
    throw new Error('plugin.json must be a JSON object.');
  }
  if (rawManifest.$schema !== PLUGIN_SCHEMA) {
    throw new Error(`plugin.json must declare $schema ${PLUGIN_SCHEMA}.`);
  }
  const name = validatePluginName(rawManifest.name);
  if (rawManifest.version !== undefined && (typeof rawManifest.version !== 'string' || rawManifest.version.length > 64)) {
    throw new Error('plugin.json version must be a string up to 64 characters.');
  }
  if (rawManifest.author !== undefined && !isRecord(rawManifest.author)) {
    throw new Error('plugin.json author must be an object.');
  }
  const authorName = isRecord(rawManifest.author) && typeof rawManifest.author.name === 'string' ? rawManifest.author.name.trim() : '';
  if (rawManifest.author !== undefined && !authorName) {
    throw new Error('plugin.json author.name is required when author is present.');
  }
  const description = typeof rawManifest.description === 'string' ? rawManifest.description.trim() : '';
  if (description.length > 1024) {
    throw new Error('plugin.json description must be at most 1024 characters.');
  }
  for (const field of ['homepage', 'repository', 'license'] as const) {
    if (rawManifest[field] !== undefined && typeof rawManifest[field] !== 'string') {
      throw new Error(`plugin.json ${field} must be a string.`);
    }
  }
  const extensions = rawManifest.extensions === undefined ? {} : rawManifest.extensions;
  if (!isRecord(extensions)) {
    throw new Error('plugin.json extensions must be an object.');
  }

  const manifest: PluginManifest = {
    schema: PLUGIN_SCHEMA,
    name,
    ...(typeof rawManifest.version === 'string' ? { version: rawManifest.version } : {}),
    description,
    ...(authorName ? { author: { name: authorName } } : {}),
    ...(typeof rawManifest.homepage === 'string' ? { homepage: rawManifest.homepage } : {}),
    ...(typeof rawManifest.repository === 'string' ? { repository: rawManifest.repository } : {}),
    ...(typeof rawManifest.license === 'string' ? { license: rawManifest.license } : {}),
    extensions
  };

  const skills: PluginSkillRecord[] = [];
  const skillsDir = path.join(root, 'skills');
  if (await pathExists(skillsDir)) {
    const skillsStats = await fs.lstat(skillsDir);
    if (skillsStats.isSymbolicLink() || !skillsStats.isDirectory()) {
      throw new Error('skills must be a directory, not a symlink or file.');
    }
    const dirs = await fs.readdir(skillsDir, { withFileTypes: true });
    for (const dir of dirs) {
      if (!dir.isDirectory() || dir.name.startsWith('.')) continue;
      if (!SKILL_DIR_RE.test(dir.name) || dir.name.length > 64) {
        throw new Error(`Invalid skill directory name: ${dir.name}`);
      }
      const skillRoot = path.join(skillsDir, dir.name);
      const skillFile = path.join(skillRoot, 'SKILL.md');
      let rawSkill: string;
      try {
        rawSkill = await fs.readFile(skillFile, 'utf8');
      } catch {
        throw new Error(`Skill ${dir.name} is missing SKILL.md.`);
      }
      const parsed = parseSkillMarkdown(rawSkill, dir.name);
      if (!parsed) {
        throw new Error(`Skill ${dir.name}/SKILL.md has invalid frontmatter (needs name and description).`);
      }
      if (parsed.name !== dir.name) {
        throw new Error(`Skill directory name "${dir.name}" must match SKILL.md name "${parsed.name}".`);
      }
      if (parsed.description.length > 1024) {
        throw new Error(`Skill ${dir.name} description is too long (max 1024).`);
      }
      skills.push({
        name: parsed.name,
        description: parsed.description,
        body: parsed.body,
        dirName: dir.name
      });
    }
  }

  const mcpServers: PluginMcpRecord[] = [];
  let hasLocalCommand = false;
  const mcpJsonPath = path.join(root, 'mcp.json');
  if (await pathExists(mcpJsonPath)) {
    let rawMcp: unknown;
    try {
      rawMcp = await readJsonFile(mcpJsonPath);
    } catch (error) {
      throw new Error(`mcp.json is not valid JSON: ${(error as Error).message}`);
    }
    if (!isRecord(rawMcp)) {
      throw new Error('mcp.json must be a JSON object.');
    }
    if (rawMcp.$schema !== MCP_SCHEMA) {
      throw new Error(`mcp.json must declare $schema ${MCP_SCHEMA}.`);
    }
    const rawServers = rawMcp.mcpServers ?? {};
    if (!isRecord(rawServers)) {
      throw new Error('mcp.json mcpServers must be an object.');
    }
    const serverNames = Object.keys(rawServers);
    if (serverNames.length > 32) {
      throw new Error('mcp.json can declare at most 32 servers.');
    }
    for (const serverName of serverNames) {
      if (!MCP_SERVER_NAME_RE.test(serverName) || serverName.length > 64) {
        throw new Error(`Invalid MCP server name: ${serverName}`);
      }
      const rawServer = rawServers[serverName];
      if (!isRecord(rawServer)) {
        throw new Error(`MCP server ${serverName} must be an object.`);
      }
      if (rawServer.timeout !== undefined) {
        const timeout = Number(rawServer.timeout);
        if (!Number.isFinite(timeout) || timeout < 100 || timeout > 600_000) {
          throw new Error(`MCP server ${serverName} timeout must be 100-600000 ms.`);
        }
      }
      const type = rawServer.type;
      if (type !== 'stdio' && type !== 'streamable-http') {
        throw new Error(`MCP server ${serverName} must use type stdio or streamable-http (sse is not supported).`);
      }
      const trust = readTrust(extensions, serverName);
      if (type === 'stdio') {
        const command = validateStdioCommand(rawServer.command, root);
        if (command.startsWith('./')) hasLocalCommand = true;
        const rawArgs = rawServer.args ?? [];
        if (!Array.isArray(rawArgs) || rawArgs.some((arg) => typeof arg !== 'string')) {
          throw new Error(`MCP server ${serverName} args must be an array of strings.`);
        }
        if (rawArgs.length > 128) {
          throw new Error(`MCP server ${serverName} declares too many args.`);
        }
        const envTemplate = validateStringMap(rawServer.env, `MCP server ${serverName} env`);
        const cwdTemplate = rawServer.cwd === undefined
          ? undefined
          : validateCwdTemplate(rawServer.cwd, root, pluginDataPath(name));
        mcpServers.push({
          name: serverName,
          transport: 'stdio',
          command,
          args: rawArgs as string[],
          ...(envTemplate ? { envTemplate } : {}),
          ...(cwdTemplate ? { cwdTemplate } : {}),
          trust
        });
      } else {
        const url = validateUrl(rawServer.url);
        const headersTemplate = validateStringMap(rawServer.headers, `MCP server ${serverName} headers`);
        mcpServers.push({
          name: serverName,
          transport: 'streamable-http',
          url,
          ...(headersTemplate ? { headersTemplate } : {}),
          trust
        });
      }
    }
  }

  return {
    root,
    manifest,
    skills,
    mcpServers,
    fileCount: files,
    totalBytes: bytes,
    hasLocalCommand
  };
}

async function findExtractedPackageRoot(extractDir: string, subdir?: string): Promise<string> {
  if (subdir) {
    if (path.isAbsolute(subdir) || subdir.split(/[\\/]+/).includes('..')) {
      throw new Error('Catalog subdir is invalid.');
    }
    const candidate = path.resolve(extractDir, subdir);
    if (!isContained(extractDir, candidate)) throw new Error('Catalog subdir escapes the archive.');
    if (await pathExists(path.join(candidate, 'plugin.json'))) return candidate;
    throw new Error(`Catalog subdir ${subdir} does not contain plugin.json.`);
  }
  if (await pathExists(path.join(extractDir, 'plugin.json'))) return extractDir;
  const children = await fs.readdir(extractDir, { withFileTypes: true });
  const dirs = children.filter((entry) => entry.isDirectory() && entry.name !== '__MACOSX');
  if (dirs.length === 1) {
    const single = path.join(extractDir, dirs[0].name);
    if (await pathExists(path.join(single, 'plugin.json'))) return single;
  }
  throw new Error('Downloaded archive does not contain a plugin.json at its package root.');
}

async function archiveExistingPluginDir(name: string): Promise<string | undefined> {
  const existing = path.join(PLUGINS_DIR, name);
  if (!(await pathExists(existing))) return undefined;
  const archiveRoot = path.join(PLUGINS_DIR, '.archive');
  await fs.mkdir(archiveRoot, { recursive: true });
  let destination = path.join(archiveRoot, `${name}-${Date.now()}`);
  if (await pathExists(destination)) destination = `${destination}-${randomToken()}`;
  await fs.rename(existing, destination);
  return `plugins/.archive/${path.basename(destination)}`;
}

async function finalizeInstall(
  pkg: PluginPackage,
  packageRoot: string,
  scratchRoot: string,
  source: PluginSource
): Promise<InstalledPluginStatus> {
  const name = pkg.manifest.name;
  const finalDir = path.join(PLUGINS_DIR, name);
  if (!isContained(PLUGINS_DIR, finalDir)) {
    throw new Error('Plugin destination escapes the plugins directory.');
  }
  const state = await loadState();
  const archivePath = await archiveExistingPluginDir(name);
  await fs.mkdir(path.dirname(finalDir), { recursive: true });
  try {
    await fs.rename(packageRoot, finalDir);
  } catch (error) {
    // Cross-device fallback: copy into a same-filesystem staging dir, then rename.
    const staging = path.join(PLUGINS_DIR, `.stage-${Date.now()}-${randomToken()}`);
    try {
      await fs.cp(packageRoot, staging, { recursive: true, dereference: false });
      await fs.rename(staging, finalDir);
    } catch (copyError) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw copyError instanceof Error ? copyError : error;
    }
  }
  await fs.mkdir(pluginDataPath(name), { recursive: true });
  state.plugins[name] = {
    enabled: false,
    installedAt: new Date().toISOString(),
    source
  };
  await saveState(state);
  await fs.rm(scratchRoot, { recursive: true, force: true }).catch(() => undefined);
  const status = await getInstalledPlugin(name);
  if (!status) throw new Error('Installed plugin could not be read back.');
  return { ...status, ...(archivePath ? { archivePath } : {}) };
}

function normalizeCatalogEntry(raw: unknown): CatalogEntry | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || typeof raw.repo !== 'string' || typeof raw.sha !== 'string') {
    return null;
  }
  const description = typeof raw.description === 'string' ? raw.description.trim() : '';
  const capabilities = raw.capabilities;
  const likelyPortable =
    /portable agent plugins?|agent plugins v1|plugin\.json/i.test(description) ||
    (isRecord(capabilities) &&
      Array.isArray(capabilities.provides_tools) &&
      capabilities.provides_tools.length === 0 &&
      Array.isArray(capabilities.provides_hooks) &&
      capabilities.provides_hooks.length === 0 &&
      /agent plugin/i.test(description));
  return {
    name: raw.name.trim(),
    repo: raw.repo.trim(),
    sha: raw.sha.trim(),
    description,
    ...(typeof raw.category === 'string' ? { category: raw.category } : {}),
    ...(typeof raw.maintainer === 'string' ? { maintainer: raw.maintainer } : {}),
    ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
    ...(typeof raw.docs_url === 'string' ? { docsUrl: raw.docs_url } : {}),
    ...(typeof raw.subdir === 'string' && raw.subdir.trim() ? { subdir: raw.subdir.trim() } : {}),
    portable: likelyPortable
  };
}

function removedNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') names.push(item);
    else if (isRecord(item) && typeof item.name === 'string') names.push(item.name);
  }
  return names;
}

async function writeCatalogCache(data: CatalogData): Promise<void> {
  try {
    await writeJsonAtomic(PLUGIN_CATALOG_CACHE_PATH, {
      url: CATALOG_URL,
      fetchedAt: data.fetchedAt,
      generatedAt: data.generatedAt,
      sourceCommit: data.sourceCommit,
      entries: data.entries,
      removed: data.removed
    });
  } catch {
    // Cache write failures should not break a live catalog response.
  }
}

async function readCatalogCache(): Promise<CatalogData | null> {
  try {
    const raw = await readJsonFile(PLUGIN_CATALOG_CACHE_PATH);
    if (!isRecord(raw) || !Array.isArray(raw.entries)) return null;
    const entries = raw.entries
      .map((entry) => normalizeCatalogEntry(entry))
      .filter((entry): entry is CatalogEntry => Boolean(entry));
    return {
      entries,
      removed: removedNames(raw.removed),
      generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : undefined,
      sourceCommit: typeof raw.sourceCommit === 'string' ? raw.sourceCommit : undefined,
      fetchedAt: typeof raw.fetchedAt === 'string' ? raw.fetchedAt : new Date(0).toISOString(),
      fetchedFromNetwork: false,
      stale: true
    };
  } catch {
    return null;
  }
}

async function loadCatalog(refresh = false): Promise<CatalogData> {
  const now = Date.now();
  if (!refresh && catalogMemoryCache && now - Date.parse(catalogMemoryCache.fetchedAt) < 5 * 60_000) {
    return catalogMemoryCache;
  }
  try {
    const response = await fetch(CATALOG_URL, {
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
      headers: { 'user-agent': 'my-marimo-agent/0.5' }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const raw = await response.json();
    if (!isRecord(raw) || !Array.isArray(raw.entries)) {
      throw new Error('unexpected catalog format');
    }
    const entries = raw.entries
      .map((entry) => normalizeCatalogEntry(entry))
      .filter((entry): entry is CatalogEntry => Boolean(entry));
    const removed = removedNames(raw.removed);
    const removedSet = new Set(removed);
    for (const entry of entries) {
      if (removedSet.has(entry.name)) entry.removed = true;
    }
    const data: CatalogData = {
      entries,
      removed,
      generatedAt: typeof raw.generated_at === 'string' ? raw.generated_at : undefined,
      sourceCommit: typeof raw.source_commit === 'string' ? raw.source_commit : undefined,
      fetchedAt: new Date().toISOString(),
      fetchedFromNetwork: true,
      stale: false
    };
    catalogMemoryCache = data;
    await writeCatalogCache(data);
    return data;
  } catch (networkError) {
    if (catalogMemoryCache) {
      catalogMemoryCache.stale = true;
      return catalogMemoryCache;
    }
    const cached = await readCatalogCache();
    if (cached) {
      catalogMemoryCache = cached;
      return cached;
    }
    throw new Error(`Could not load the Hermes plugin catalog (${(networkError as Error).message}) and no cache is available.`);
  }
}

export async function getPluginCatalogSearch(options: {
  query?: string;
  category?: string;
  portableOnly?: boolean;
  limit?: number;
  refresh?: boolean;
} = {}): Promise<CatalogSearchResult> {
  const data = await loadCatalog(options.refresh === true);
  const queryTokens = (options.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const portableOnly = options.portableOnly !== false;
  const category = options.category?.trim().toLowerCase() ?? '';
  const removedSet = new Set(data.removed);
  const filtered = data.entries.filter((entry) => {
    if (entry.removed || removedSet.has(entry.name)) return false;
    if (portableOnly && !entry.portable) return false;
    if (category && (entry.category ?? '').toLowerCase() !== category) return false;
    if (queryTokens.length === 0) return true;
    const haystack = `${entry.name} ${entry.description} ${entry.category ?? ''} ${entry.maintainer ?? ''}`.toLowerCase();
    return queryTokens.every((token) => haystack.includes(token));
  });
  const limit = Math.min(Math.max(options.limit ?? 40, 1), 100);
  return {
    entries: filtered.slice(0, limit),
    total: filtered.length,
    generatedAt: data.generatedAt,
    sourceCommit: data.sourceCommit,
    fetchedAt: data.fetchedAt,
    cached: !data.fetchedFromNetwork,
    stale: data.stale,
    catalogUrl: CATALOG_URL
  };
}

function parseGitHubRepo(repo: string): { owner: string; name: string } {
  let parsed: URL;
  try {
    parsed = new URL(repo);
  } catch {
    throw new Error(`Catalog repo URL is invalid: ${repo}`);
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
    throw new Error('Catalog installs currently support GitHub https repositories only.');
  }
  const parts = parsed.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
  if (parts.length !== 2) {
    throw new Error(`Catalog repo URL must point at a GitHub owner/repo: ${repo}`);
  }
  return { owner: parts[0], name: parts[1] };
}

export async function installPluginFromCatalog(catalogName: string, options: { allowNonPortable?: boolean } = {}): Promise<InstalledPluginStatus> {
  const wanted = catalogName.trim();
  if (!wanted) throw new Error('Catalog plugin name is required.');
  return withPluginsLock(async () => {
    const catalog = await loadCatalog(false);
    const entry = catalog.entries.find((item) => item.name === wanted);
    if (!entry) {
      throw new Error(`Plugin "${wanted}" was not found in the Hermes catalog. Refresh the catalog and try again.`);
    }
    if (entry.removed || catalog.removed.includes(entry.name)) {
      throw new Error(`Plugin "${wanted}" has been removed from the Hermes catalog and cannot be installed.`);
    }
    if (!entry.portable && !options.allowNonPortable) {
      throw new Error(
        `Plugin "${wanted}" is not advertised as an Agent Plugins v1 portable package. My Marimo runs portable packages (plugin.json + skills/ + mcp.json) and does not run Hermes Python plugins.`
      );
    }
    if (!SHA_RE.test(entry.sha)) {
      throw new Error(`Catalog entry "${wanted}" does not include a valid 40-character commit SHA.`);
    }
    const repo = parseGitHubRepo(entry.repo);
    const archiveUrl = `https://codeload.github.com/${repo.owner}/${repo.name}/tar.gz/${entry.sha.toLowerCase()}`;
    const tempRoot = path.join(PLUGINS_DIR, `.tmp-${Date.now()}-${randomToken()}`);
    await fs.mkdir(tempRoot, { recursive: true });
    try {
      const archivePath = path.join(tempRoot, 'package.tar.gz');
      await downloadToFile(archiveUrl, archivePath);
      const extractDir = path.join(tempRoot, 'extract');
      await extractArchive(archivePath, extractDir);
      const packageRoot = await findExtractedPackageRoot(extractDir, entry.subdir);
      const pkg = await readPluginPackage(packageRoot);
      if (pkg.manifest.name !== entry.name) {
        throw new Error(`Catalog entry name "${entry.name}" does not match plugin.json name "${pkg.manifest.name}".`);
      }
      return await finalizeInstall(pkg, packageRoot, tempRoot, {
        kind: 'catalog',
        catalogName: entry.name,
        repo: entry.repo,
        sha: entry.sha.toLowerCase()
      });
    } catch (error) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  });
}

export async function installPluginFromLocalPath(localPath: string): Promise<InstalledPluginStatus> {
  const sourcePath = path.resolve(localPath.trim());
  if (!localPath.trim()) throw new Error('A local plugin folder path is required.');
  return withPluginsLock(async () => {
    if (isContained(PLUGINS_DIR, sourcePath)) {
      throw new Error('Install from a folder outside data/plugins; that folder is the installed plugin store.');
    }
    let stats;
    try {
      stats = await fs.lstat(sourcePath);
    } catch {
      throw new Error(`Plugin folder does not exist: ${sourcePath}`);
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error('Plugin source must be a real directory (not a symlink).');
    }
    const sourcePkg = await readPluginPackage(sourcePath);
    const tempRoot = path.join(PLUGINS_DIR, `.tmp-${Date.now()}-${randomToken()}`);
    const staged = path.join(tempRoot, 'package');
    await fs.mkdir(tempRoot, { recursive: true });
    try {
      await fs.cp(sourcePath, staged, {
        recursive: true,
        dereference: false,
        filter: (src) => path.basename(src) !== '.git'
      });
      const copiedPkg = await readPluginPackage(staged);
      if (copiedPkg.manifest.name !== sourcePkg.manifest.name) {
        throw new Error('Staged plugin package changed unexpectedly.');
      }
      return await finalizeInstall(copiedPkg, staged, tempRoot, {
        kind: 'local',
        path: sourcePath
      });
    } catch (error) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  });
}

async function discoverInstalled(): Promise<DiscoveredPlugin[]> {
  const state = await loadState();
  const names = new Set<string>(Object.keys(state.plugins));
  try {
    const entries = await fs.readdir(PLUGINS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (PLUGIN_NAME_RE.test(entry.name)) names.add(entry.name);
    }
  } catch {
    // plugins directory not created yet
  }

  const discovered: DiscoveredPlugin[] = [];
  for (const name of [...names].sort()) {
    const root = path.join(PLUGINS_DIR, name);
    const stateEntry = state.plugins[name];
    const base: InstalledPluginStatus = {
      name,
      enabled: stateEntry?.enabled === true,
      installedAt: stateEntry?.installedAt,
      description: '',
      source: stateEntry?.source,
      path: `plugins/${name}`,
      skills: [],
      mcpServers: []
    };
    if (!(await pathExists(root))) {
      discovered.push({
        status: {
          ...base,
          enabled: false,
          error: 'Installed package directory is missing.'
        }
      });
      continue;
    }
    try {
      const pkg = await readPluginPackage(root);
      const skills: PluginSkillInfo[] = pkg.skills.map((skill) => ({
        name: skill.name,
        qualifiedName: `${name}:${skill.name}`,
        description: skill.description
      }));
      const mcpServers: PluginMcpInfo[] = pkg.mcpServers.map((server) => ({
        name: server.name,
        id: pluginMcpServerId(name, server.name),
        transport: server.transport,
        trust: server.trust,
        ...(server.command ? { command: server.command } : {}),
        ...(server.url ? { url: server.url } : {})
      }));
      discovered.push({
        pkg,
        root,
        status: {
          ...base,
          version: pkg.manifest.version,
          description: pkg.manifest.description,
          author: pkg.manifest.author?.name,
          skills,
          mcpServers,
          hasLocalCommand: pkg.hasLocalCommand
        }
      });
    } catch (error) {
      discovered.push({
        status: {
          ...base,
          enabled: false,
          error: (error as Error).message
        }
      });
    }
  }
  return discovered;
}

export async function listInstalledPlugins(): Promise<InstalledPluginStatus[]> {
  return (await discoverInstalled()).map((item) => item.status);
}

export async function getInstalledPlugin(name: string): Promise<InstalledPluginStatus | null> {
  const found = await listInstalledPlugins();
  return found.find((plugin) => plugin.name === name) ?? null;
}

export async function setPluginEnabled(name: string, enabled: boolean): Promise<InstalledPluginStatus> {
  if (!PLUGIN_NAME_RE.test(name)) throw new Error('Invalid plugin name.');
  return withPluginsLock(async () => {
    const root = path.join(PLUGINS_DIR, name);
    if (!(await pathExists(root))) {
      throw new Error(`Plugin "${name}" is not installed.`);
    }
    const pkg = await readPluginPackage(root);
    const state = await loadState();
    const existing = state.plugins[name];
    state.plugins[name] = {
      enabled,
      installedAt: existing?.installedAt ?? new Date().toISOString(),
      source: existing?.source ?? { kind: 'local' }
    };
    await saveState(state);
    if (enabled) await fs.mkdir(pluginDataPath(name), { recursive: true });
    const status = await getInstalledPlugin(name);
    if (!status) throw new Error('Plugin state could not be read back.');
    return status;
  });
}

export async function removePlugin(name: string): Promise<{ removed: boolean; archivePath?: string }> {
  if (!PLUGIN_NAME_RE.test(name)) throw new Error('Invalid plugin name.');
  return withPluginsLock(async () => {
    const state = await loadState();
    const root = path.join(PLUGINS_DIR, name);
    const exists = await pathExists(root);
    if (!exists && !state.plugins[name]) {
      throw new Error(`Plugin "${name}" is not installed.`);
    }
    let archivePath: string | undefined;
    if (exists) {
      const archiveRoot = path.join(PLUGINS_DIR, '.archive');
      await fs.mkdir(archiveRoot, { recursive: true });
      let destination = path.join(archiveRoot, `${name}-${Date.now()}`);
      if (await pathExists(destination)) destination = `${destination}-${randomToken()}`;
      await fs.rename(root, destination);
      archivePath = `plugins/.archive/${path.basename(destination)}`;
    }
    delete state.plugins[name];
    await saveState(state);
    return { removed: true, ...(archivePath ? { archivePath } : {}) };
  });
}

export async function getEffectiveMcpConfig(base: McpConfig): Promise<McpConfig> {
  const discovered = await discoverInstalled();
  const servers: McpServerConfig[] = [...base.servers];
  const usedIds = new Set(servers.map((server) => server.id));

  for (const item of discovered) {
    if (!item.status.enabled || item.status.error || !item.pkg || !item.root) continue;
    const pluginName = item.pkg.manifest.name;
    const root = item.root;
    const dataDir = pluginDataPath(pluginName);
    for (const server of item.pkg.mcpServers) {
      const id = pluginMcpServerId(pluginName, server.name);
      if (usedIds.has(id)) continue;
      usedIds.add(id);
      const common = {
        id,
        name: `${pluginName} / ${server.name}`,
        enabled: true,
        requireConfirm: server.trust === 'untrusted',
        pluginName,
        enabledTools: {},
        toolConfirmOverrides: {}
      };
      if (server.transport === 'stdio') {
        const commandRaw = server.command ?? '';
        const command = commandRaw.startsWith('./')
          ? path.resolve(root, commandRaw.slice(2))
          : commandRaw;
        const args = (server.args ?? []).map((arg) => expandPathTokens(arg, root, dataDir));
        const env = expandEnvMap(server.envTemplate, root, dataDir);
        const cwd = server.cwdTemplate ? expandPathTokens(server.cwdTemplate, root, dataDir) : undefined;
        servers.push({
          ...common,
          transport: 'stdio',
          command,
          args,
          ...(env ? { env } : {}),
          ...(cwd ? { cwd } : {})
        });
      } else {
        const url = expandPathTokens(server.url ?? '', root, dataDir);
        const headers = expandEnvMap(server.headersTemplate, root, dataDir);
        servers.push({
          ...common,
          transport: 'http',
          url,
          ...(headers ? { headers } : {})
        });
      }
    }
  }

  return { ...base, servers };
}

export async function listPluginSkills(): Promise<
  Array<{
    name: string;
    description: string;
    dirName: string;
    filePath: string;
    source: 'plugin';
    pluginName: string;
    readOnly: true;
  }>
> {
  const discovered = await discoverInstalled();
  const skills: Array<{
    name: string;
    description: string;
    dirName: string;
    filePath: string;
    source: 'plugin';
    pluginName: string;
    readOnly: true;
  }> = [];
  for (const item of discovered) {
    if (!item.status.enabled || item.status.error || !item.pkg) continue;
    const pluginName = item.pkg.manifest.name;
    for (const skill of item.pkg.skills) {
      skills.push({
        name: `${pluginName}:${skill.name}`,
        description: skill.description.slice(0, MAX_SKILL_DESCRIPTION_CHARS),
        dirName: `${pluginName}:${skill.name}`,
        filePath: `plugins/${pluginName}/skills/${skill.dirName}/SKILL.md`,
        source: 'plugin',
        pluginName,
        readOnly: true
      });
    }
  }
  return skills;
}

export async function loadPluginSkill(qualifiedName: string): Promise<
  | {
      name: string;
      description: string;
      dirName: string;
      filePath: string;
      source: 'plugin';
      pluginName: string;
      readOnly: true;
      body: string;
      truncated?: boolean;
    }
  | null
> {
  const index = qualifiedName.indexOf(':');
  if (index <= 0) return null;
  const pluginName = qualifiedName.slice(0, index);
  const skillName = qualifiedName.slice(index + 1);
  if (!PLUGIN_NAME_RE.test(pluginName) || !SKILL_DIR_RE.test(skillName)) return null;
  const discovered = await discoverInstalled();
  const match = discovered.find(
    (item) => item.pkg?.manifest.name === pluginName && item.status.enabled && !item.status.error
  );
  if (!match?.pkg) return null;
  const skill = match.pkg.skills.find((entry) => entry.name === skillName);
  if (!skill) return null;
  const capped = capSkillBody(skill.body);
  return {
    name: `${pluginName}:${skill.name}`,
    description: skill.description.slice(0, MAX_SKILL_DESCRIPTION_CHARS),
    dirName: `${pluginName}:${skill.name}`,
    filePath: `plugins/${pluginName}/skills/${skill.dirName}/SKILL.md`,
    source: 'plugin',
    pluginName,
    readOnly: true,
    body: capped.body,
    truncated: capped.truncated
  };
}

/** Test helper: clear module-level catalog cache without touching disk. */
export function resetPluginCatalogMemoryCache(): void {
  catalogMemoryCache = null;
}
