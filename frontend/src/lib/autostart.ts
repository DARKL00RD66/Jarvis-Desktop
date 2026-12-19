/**
 * Small Tauri autostart adapter. The plugin is dynamically imported so web
 * previews and browser tests do not load native bindings.
 */
export interface AutostartPlugin {
  enable(): Promise<void>;
  disable(): Promise<void>;
  isEnabled(): Promise<boolean>;
}

export type AutostartPluginLoader = () => Promise<AutostartPlugin>;
export type AutostartStorage = Pick<Storage, 'getItem' | 'setItem'>;

const FIRST_RUN_KEY = 'jarvis-ai-autostart-initialized';

const loadPlugin: AutostartPluginLoader = async () =>
  import('@tauri-apps/plugin-autostart');

export async function getAutostartEnabled(
  load: AutostartPluginLoader = loadPlugin,
): Promise<boolean> {
  const plugin = await load();
  return plugin.isEnabled();
}

/**
 * Apply an explicit user choice and remember that first-run defaults must no
 * longer override it (including when the user chooses to disable autostart).
 */
export async function setAutostartEnabled(
  enabled: boolean,
  load: AutostartPluginLoader = loadPlugin,
  storage: AutostartStorage = window.localStorage,
): Promise<void> {
  const plugin = await load();
  if (enabled) {
    await plugin.enable();
  } else {
    await plugin.disable();
  }
  try {
    storage.setItem(FIRST_RUN_KEY, 'true');
  } catch {
    // The OS preference has already been applied; storage is only a marker.
  }
}

/**
 * Enable autostart once after the first successful setup. A later user choice
 * is authoritative and will never be silently changed by setup recovery.
 */
export async function enableAutostartOnFirstRun(
  load: AutostartPluginLoader = loadPlugin,
  storage: AutostartStorage = window.localStorage,
): Promise<boolean> {
  if (storage.getItem(FIRST_RUN_KEY) === 'true') return false;

  const plugin = await load();
  if (!(await plugin.isEnabled())) {
    await plugin.enable();
  }
  storage.setItem(FIRST_RUN_KEY, 'true');
  return true;
}
