import { PLUGINS_DIR, loadPluginsConfig, type AppSettings } from '../config.js';
import type { UnifiedTool } from '../tools.js';
import { createMiniCpmPlugin } from './builtin/minicpm.js';
import { PluginRegistry } from './registry.js';
import type { ManagedRuntimeHooks } from './types.js';

let defaultRegistry: PluginRegistry | null = null;

export function registerBuiltinPlugins(
  registry: PluginRegistry,
  options: { managedRuntime?: ManagedRuntimeHooks } = {}
): void {
  registry.register(createMiniCpmPlugin(options.managedRuntime), { builtin: true });
}

/** Process-wide registry with the built-in plugins registered. */
export function getPluginRegistry(
  options: { managedRuntime?: ManagedRuntimeHooks } = {}
): PluginRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new PluginRegistry();
    registerBuiltinPlugins(defaultRegistry, options);
  }
  return defaultRegistry;
}

/**
 * Load persisted plugin state (data/plugins.json) and external plugins
 * (data/plugins/<id>/) into the registry. Called once at server boot;
 * failures are logged and never fatal.
 */
export async function initPluginRegistry(registry: PluginRegistry): Promise<void> {
  try {
    registry.setState(await loadPluginsConfig());
  } catch (err) {
    console.warn(
      `[my-marimo] Could not load plugin config: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const { errors } = await registry.loadExternalPlugins(PLUGINS_DIR);
  for (const { dir, error } of errors) {
    console.warn(`[my-marimo] External plugin "${dir}" skipped: ${error}`);
  }
}

/**
 * Collect tools contributed by every enabled plugin. Returned tools are
 * tagged source 'plugin' with the plugin id as serverId; they merge into
 * getActiveTools() under the same confirmation gating as built-ins and MCP.
 */
export async function collectPluginTools(
  registry: PluginRegistry,
  settings: AppSettings,
  managedEngineUrl: string | null
): Promise<UnifiedTool[]> {
  const out: UnifiedTool[] = [];
  for (const plugin of registry.list()) {
    if (!plugin.tools || !registry.isEnabled(plugin.id)) continue;
    try {
      const ctx = registry.contextFor(plugin, settings, managedEngineUrl);
      const tools = await plugin.tools(ctx);
      for (const tool of tools) {
        out.push({
          ...tool,
          source: 'plugin',
          serverId: tool.serverId ?? plugin.id,
          serverName: tool.serverName ?? plugin.displayName
        });
      }
    } catch (err) {
      console.warn(
        `[my-marimo] Plugin "${plugin.id}" failed to provide tools: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
  return out;
}
