import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppSettings } from '../config.js';
import {
  PLUGIN_API_VERSION,
  type BackendPluginContext,
  type MarimoPlugin,
  type OmniBackendPlugin,
  type PluginKind,
  type PluginManifest,
  type PluginsConfig,
  type RegisteredPluginInfo
} from './types.js';

const PLUGIN_KINDS: PluginKind[] = ['backend', 'tools', 'avatar'];

export function validatePluginManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('plugin.json must contain a JSON object.');
  }
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(m.id)) {
    throw new Error('plugin.json "id" must be a short [a-zA-Z0-9_-] string.');
  }
  if (!PLUGIN_KINDS.includes(m.kind as PluginKind)) {
    throw new Error(`plugin.json "kind" must be one of: ${PLUGIN_KINDS.join(', ')}.`);
  }
  if (typeof m.version !== 'string' || !m.version.trim()) {
    throw new Error('plugin.json "version" must be a non-empty string.');
  }
  if (typeof m.entry !== 'string' || !m.entry.trim()) {
    throw new Error('plugin.json "entry" must be a non-empty string.');
  }
  if (m.marimoApi !== PLUGIN_API_VERSION) {
    throw new Error(
      `plugin.json "marimoApi" must be ${PLUGIN_API_VERSION} (got ${JSON.stringify(m.marimoApi)}).`
    );
  }
  return {
    id: m.id,
    kind: m.kind as PluginKind,
    version: m.version,
    ...(typeof m.displayName === 'string' && m.displayName.trim()
      ? { displayName: m.displayName.trim() }
      : {}),
    entry: m.entry,
    marimoApi: PLUGIN_API_VERSION
  };
}

function validatePluginObject(raw: unknown, manifest: PluginManifest): MarimoPlugin {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Plugin entry must default-export a plugin object.');
  }
  const plugin = raw as MarimoPlugin;
  if (plugin.id !== manifest.id) {
    throw new Error(
      `Plugin id mismatch: manifest says "${manifest.id}", module exports "${String(plugin.id)}".`
    );
  }
  if (plugin.kind !== manifest.kind) {
    throw new Error(
      `Plugin kind mismatch: manifest says "${manifest.kind}", module exports "${String(plugin.kind)}".`
    );
  }
  if (plugin.kind === 'backend') {
    const backend = plugin as OmniBackendPlugin;
    if (
      typeof backend.resolveWsUrl !== 'function' ||
      typeof backend.resolveHttpBase !== 'function' ||
      typeof backend.buildSessionInit !== 'function' ||
      !backend.capabilities ||
      typeof backend.capabilities !== 'object'
    ) {
      throw new Error('Backend plugin is missing resolveWsUrl/resolveHttpBase/buildSessionInit/capabilities.');
    }
  }
  return plugin;
}

export interface ExternalPluginLoadResult {
  loaded: string[];
  errors: Array<{ dir: string; error: string }>;
}

export class PluginRegistry {
  private readonly plugins = new Map<string, MarimoPlugin>();
  private readonly builtinIds = new Set<string>();
  private state: PluginsConfig = { activeBackend: '', disabled: [] };

  register(plugin: MarimoPlugin, options: { builtin?: boolean } = {}): void {
    if (!plugin || typeof plugin.id !== 'string' || !plugin.id) {
      throw new Error('Cannot register a plugin without an id.');
    }
    if (this.plugins.has(plugin.id)) {
      throw new Error(`Plugin "${plugin.id}" is already registered.`);
    }
    this.plugins.set(plugin.id, plugin);
    if (options.builtin) {
      this.builtinIds.add(plugin.id);
    }
  }

  get(id: string): MarimoPlugin | undefined {
    return this.plugins.get(id);
  }

  list(): MarimoPlugin[] {
    return [...this.plugins.values()];
  }

  backends(): OmniBackendPlugin[] {
    return this.list().filter((p): p is OmniBackendPlugin => p.kind === 'backend');
  }

  isBuiltin(id: string): boolean {
    return this.builtinIds.has(id);
  }

  setState(state: PluginsConfig): void {
    this.state = {
      activeBackend: typeof state.activeBackend === 'string' ? state.activeBackend : '',
      disabled: Array.isArray(state.disabled) ? [...state.disabled] : []
    };
  }

  getState(): PluginsConfig {
    return { activeBackend: this.state.activeBackend, disabled: [...this.state.disabled] };
  }

  isEnabled(id: string): boolean {
    return this.plugins.has(id) && !this.state.disabled.includes(id);
  }

  /**
   * The backend new sessions should use: the configured active backend when
   * it is registered and enabled, otherwise the first enabled backend.
   */
  getActiveBackend(): OmniBackendPlugin | null {
    const wanted = this.state.activeBackend
      ? this.backends().find((b) => b.id === this.state.activeBackend)
      : undefined;
    if (wanted && this.isEnabled(wanted.id)) {
      return wanted;
    }
    return this.backends().find((b) => this.isEnabled(b.id)) ?? null;
  }

  /** Build the context a plugin call receives, with its settings slice sanitized. */
  contextFor(
    plugin: MarimoPlugin,
    settings: AppSettings,
    managedEngineUrl: string | null
  ): BackendPluginContext {
    const rawSlice = settings.plugins?.[plugin.id];
    const slice =
      rawSlice && typeof rawSlice === 'object' && !Array.isArray(rawSlice) ? rawSlice : {};
    const sanitize = (plugin as OmniBackendPlugin).sanitizeSettings;
    return {
      settings,
      pluginSettings: sanitize ? sanitize({ ...slice }) : { ...slice },
      managedEngineUrl
    };
  }

  describe(): RegisteredPluginInfo[] {
    const activeBackend = this.getActiveBackend();
    return this.list().map((plugin) => ({
      id: plugin.id,
      kind: plugin.kind,
      displayName: plugin.displayName || plugin.id,
      version: plugin.version || '0.0.0',
      builtin: this.isBuiltin(plugin.id),
      enabled: this.isEnabled(plugin.id),
      active: plugin.kind === 'backend' && activeBackend?.id === plugin.id,
      ...(plugin.kind === 'backend'
        ? { capabilities: (plugin as OmniBackendPlugin).capabilities }
        : {})
    }));
  }

  /**
   * Load external plugins from <rootDir>/<id>/plugin.json folders. A bad
   * plugin is reported in the result and skipped — never fatal.
   */
  async loadExternalPlugins(rootDir: string): Promise<ExternalPluginLoadResult> {
    const result: ExternalPluginLoadResult = { loaded: [], errors: [] };
    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = await fs.readdir(rootDir, { withFileTypes: true });
    } catch {
      return result; // no external plugins directory yet — fine
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(rootDir, entry.name);
      try {
        const manifest = validatePluginManifest(
          JSON.parse(await fs.readFile(path.join(dir, 'plugin.json'), 'utf8')) as unknown
        );
        if (this.plugins.has(manifest.id)) {
          throw new Error(`Plugin "${manifest.id}" is already registered; skipping external copy.`);
        }
        const entryPath = path.resolve(dir, manifest.entry);
        if (!entryPath.startsWith(path.resolve(dir) + path.sep)) {
          throw new Error('plugin.json "entry" must stay inside the plugin folder.');
        }
        const mod = (await import(pathToFileURL(entryPath).href)) as {
          default?: unknown;
        };
        const plugin = validatePluginObject(mod.default ?? mod, manifest);
        this.register(plugin);
        result.loaded.push(manifest.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push({ dir: entry.name, error: message });
        console.warn(`[my-marimo] Skipping plugin in ${dir}: ${message}`);
      }
    }
    return result;
  }
}
