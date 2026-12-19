import { describe, expect, it, vi } from 'vitest';
import {
  enableAutostartOnFirstRun,
  setAutostartEnabled,
  type AutostartPlugin,
  type AutostartPluginLoader,
  type AutostartStorage,
} from './autostart';

function memoryStorage(): AutostartStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

function fakePlugin(enabled = false) {
  let current = enabled;
  const plugin: AutostartPlugin = {
    enable: vi.fn(async () => { current = true; }),
    disable: vi.fn(async () => { current = false; }),
    isEnabled: vi.fn(async () => current),
  };
  const load: AutostartPluginLoader = async () => plugin;
  return { plugin, load };
}

describe('Jarvis AI autostart', () => {
  it('enables startup once after a successful first setup', async () => {
    const storage = memoryStorage();
    const { plugin, load } = fakePlugin();

    await expect(enableAutostartOnFirstRun(load, storage)).resolves.toBe(true);
    await expect(enableAutostartOnFirstRun(load, storage)).resolves.toBe(false);

    expect(plugin.enable).toHaveBeenCalledTimes(1);
  });

  it('preserves a disabled user choice during later setup recovery', async () => {
    const storage = memoryStorage();
    const { plugin, load } = fakePlugin(true);

    await setAutostartEnabled(false, load, storage);
    await enableAutostartOnFirstRun(load, storage);

    expect(plugin.disable).toHaveBeenCalledTimes(1);
    expect(plugin.enable).not.toHaveBeenCalled();
  });

  it('does not mark first-run setup complete when enabling fails', async () => {
    const storage = memoryStorage();
    const plugin: AutostartPlugin = {
      enable: vi.fn(async () => { throw new Error('OS registration failed'); }),
      disable: vi.fn(async () => {}),
      isEnabled: vi.fn(async () => false),
    };
    const load: AutostartPluginLoader = async () => plugin;

    await expect(enableAutostartOnFirstRun(load, storage)).rejects.toThrow(
      'OS registration failed',
    );
    expect(storage.getItem('jarvis-ai-autostart-initialized')).toBeNull();
  });
});
