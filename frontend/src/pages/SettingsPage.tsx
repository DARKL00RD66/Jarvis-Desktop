import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Palette,
  Globe,
  Cpu,
  Database,
  Info,
  Check,
  Sun,
  Moon,
  Monitor,
  Download,
  Upload,
  Trash2,
  Mic,
  Key,
  Search,
  Brain,
  RefreshCw,
} from 'lucide-react';
import { useAppStore, type ThemeMode } from '../lib/store';
import { useTtsStore } from '../lib/tts';
import { deviceTimeZone, listTimeZones, resolveTimeZone, utcOffsetLabel } from '../lib/timezone';
import {
  checkHealth,
  fetchSpeechHealth,
  fetchTtsHealth,
  fetchTtsVoices,
  getMemoryStats,
  getInferenceSource,
  setInferenceSource,
  getModelRoutingSettings,
  updateModelRoutingSettings,
  getProactiveNotificationPreferences,
  setProactiveNotificationPreferences,
  getWakeWordStatus,
  setWakeWordEnabled,
  focusDesktopElement,
  getDesktopControlStatus,
  startDesktopControl,
  stopDesktopControl,
  invokeDesktopButton,
  getDesktopWindows,
  activateDesktopWindow,
  launchDesktopApplication,
  listDesktopDirectory,
  readDesktopTextFile,
  createDesktopDirectory,
  writeDesktopTextFile,
  copyDesktopFile,
  moveDesktopFile,
  deleteDesktopFile,
  deleteEmptyDesktopDirectory,
  inspectDesktopWindow,
  type DesktopWindowInfo,
  type DesktopElementInfo,
  type WakeWordStatus,
  type ProactiveNotificationPreferences,
  type ModelRoutingSettings,
  getCloudKeyStatus,
  saveCloudKey,
  getVoiceSecurityQuestion,
  saveVoiceSecurityProfile,
  verifyVoiceSecurityAnswer,
  deleteVoiceSecurityProfile,
  fetchToolCredentialStatus,
  saveToolCredentials,
  deleteToolCredential,
  isTauri,
  type InferenceSource,
  type MemoryStats,
} from '../lib/api';
import { isAutoUpdateDisabled, setAutoUpdateDisabled } from '../components/Desktop/UpdateChecker';
import { getAutostartEnabled, setAutostartEnabled } from '../lib/autostart';

const CLOUD_KEY_STATUS_CHANGED = 'openjarvis-cloud-key-status-changed';

function OllamaModelList() {
  const [models, setModels] = useState<Array<{ name: string; size: number }>>([]);
  useEffect(() => {
    fetch('http://localhost:11434/api/tags')
      .then(r => r.json())
      .then(data => setModels((data.models || []).map((m: any) => ({ name: m.name, size: m.size }))))
      .catch(() => setModels([]));
  }, []);
  if (models.length === 0) return <span className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>No models loaded</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {models.map(m => (
        <span key={m.name} className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px]"
          style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--color-success)', display: 'inline-block' }} />
          {m.name} ({(m.size / 1e9).toFixed(1)} GB)
        </span>
      ))}
    </div>
  );
}

function ApiKeyInput({
  keyName,
  placeholder,
  toolName,
}: {
  keyName: string;
  placeholder: string;
  toolName?: string;
}) {
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [error, setError] = useState('');
  const desktopKeyStorage = isTauri();
  const serverToolStorage = !desktopKeyStorage && !!toolName;
  const canManage = desktopKeyStorage || serverToolStorage;

  const refresh = useCallback(async () => {
    if (!canManage) {
      setHasKey(false);
      return;
    }
    try {
      const status = desktopKeyStorage
        ? await getCloudKeyStatus()
        : await fetchToolCredentialStatus(toolName!);
      setHasKey(!!status[keyName]);
    } catch {
      setHasKey(false);
    }
  }, [canManage, desktopKeyStorage, keyName, toolName]);

  useEffect(() => {
    void refresh();
    window.addEventListener(CLOUD_KEY_STATUS_CHANGED, refresh);
    return () => window.removeEventListener(CLOUD_KEY_STATUS_CHANGED, refresh);
  }, [refresh]);

  const save = async (v: string) => {
    const next = v.trim();
    if (!next) return;
    setError('');
    try {
      if (desktopKeyStorage) {
        await saveCloudKey(keyName, next);
      } else if (toolName) {
        await saveToolCredentials(toolName, { [keyName]: next });
      } else {
        return;
      }
      setValue('');
      setHasKey(true);
      setSaved(true);
      window.dispatchEvent(new Event(CLOUD_KEY_STATUS_CHANGED));
      setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e?.message || 'Failed to save API key');
    }
  };

  const remove = async () => {
    setError('');
    try {
      if (desktopKeyStorage) {
        await saveCloudKey(keyName, '');
      } else if (toolName) {
        await deleteToolCredential(toolName, keyName);
      } else {
        return;
      }
      setValue('');
      setHasKey(false);
      setSaved(true);
      window.dispatchEvent(new Event(CLOUD_KEY_STATUS_CHANGED));
      setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e?.message || 'Failed to remove API key');
    }
  };

  return (
    <div className="flex items-center gap-2">
      <input
        type="password"
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={() => { if (value.trim()) void save(value); }}
        placeholder={hasKey ? (desktopKeyStorage ? 'Saved in secure storage' : 'Saved by local server') : placeholder}
        disabled={!canManage}
        className="w-48 px-2 py-1 rounded text-xs"
        style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-text)' }} />
      {hasKey && (
        <button
          onClick={() => void remove()}
          className="px-2 py-1 rounded text-[10px] cursor-pointer"
          style={{ color: 'var(--color-error)', border: '1px solid var(--color-error)' }}
        >
          Remove
        </button>
      )}
      {saved && <span className="text-[10px]" style={{ color: 'var(--color-success)' }}>Saved</span>}
      {error && <span className="text-[10px]" style={{ color: 'var(--color-error)' }}>{error}</span>}
    </div>
  );
}

function CloudProviderStatus({ label, keyName }: { label: string; keyName: string }) {
  const [hasKey, setHasKey] = useState(false);
  const desktopKeyStorage = isTauri();

  const refresh = useCallback(async () => {
    if (!desktopKeyStorage) {
      setHasKey(false);
      return;
    }
    try {
      const status = await getCloudKeyStatus();
      setHasKey(!!status[keyName]);
    } catch {
      setHasKey(false);
    }
  }, [desktopKeyStorage, keyName]);

  useEffect(() => {
    void refresh();
    window.addEventListener(CLOUD_KEY_STATUS_CHANGED, refresh);
    return () => window.removeEventListener(CLOUD_KEY_STATUS_CHANGED, refresh);
  }, [refresh]);

  return (
    <span className="flex items-center gap-1 text-xs" style={{ color: 'var(--color-text-secondary)' }}>
      <span style={{
        width: 6, height: 6, borderRadius: '50%', display: 'inline-block',
        background: hasKey ? 'var(--color-success)' : 'var(--color-text-tertiary)',
      }} />
      {label}
    </span>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div
      className="rounded-xl p-5"
      style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }}
    >
      <h3 className="text-sm font-semibold mb-4" style={{ color: 'var(--color-text)' }}>
        {title}
      </h3>
      {children}
    </div>
  );
}

function SettingRow({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-3" style={{ borderBottom: '1px solid var(--color-border-subtle)' }}>
      <div className="min-w-0">
        <div className="text-sm" style={{ color: 'var(--color-text)' }}>{label}</div>
        {description && (
          <div className="text-xs mt-0.5 break-words" style={{ color: 'var(--color-text-tertiary)' }}>{description}</div>
        )}
      </div>
      <div>{children}</div>
    </div>
  );
}


function DesktopInspectionSection() {
  const [windows, setWindows] = useState<DesktopWindowInfo[]>([]);
  const [selected, setSelected] = useState<DesktopWindowInfo | null>(null);
  const [elements, setElements] = useState<DesktopElementInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [focusBusy, setFocusBusy] = useState<number | null>(null);
  const [focusMessage, setFocusMessage] = useState('');
  const [invokeBusy, setInvokeBusy] = useState<number | null>(null);
  const [invokeMessage, setInvokeMessage] = useState('');
  const [activateBusy, setActivateBusy] = useState<number | null>(null);
  const [activateMessage, setActivateMessage] = useState('');
  const [controlActive, setControlActive] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [applicationIdentifier, setApplicationIdentifier] = useState('');
  const [applicationBusy, setApplicationBusy] = useState(false);
  const [applicationMessage, setApplicationMessage] = useState('');

  useEffect(() => {
    void getDesktopControlStatus().then(setControlActive).catch(() => setControlActive(false));
  }, []);

  const toggleControlSession = async () => {
    setControlBusy(true);
    setError('');
    try {
      const active = controlActive
        ? await stopDesktopControl()
        : await startDesktopControl();
      setControlActive(active);
      if (!active) {
        setFocusMessage('Desktop control stopped. No new focus or button actions can start.');
        setInvokeMessage('');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setControlBusy(false);
    }
  };

  const refreshWindows = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await getDesktopWindows();
      setWindows(next);
      setSelected((current) => current
        ? next.find((item) => item.handle === current.handle) ?? null
        : next.find((item) => item.is_foreground) ?? null);
      setElements([]);
      setLoaded(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const inspectSelected = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      setElements(await inspectDesktopWindow(selected.handle));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  if (!isTauri()) return null;

  return (
    <Section title="Desktop — inspection and control">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg p-3 mb-3" style={{ background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)' }}>
        <div className="min-w-0">
          <div className="text-xs font-semibold" style={{ color: controlActive ? 'var(--color-success)' : 'var(--color-text)' }}>
            {controlActive ? 'Jarvis desktop control is armed' : 'Jarvis desktop control is stopped'}
          </div>
          <p className="text-[11px] mt-1" style={{ color: 'var(--color-text-tertiary)' }}>
            {controlActive
              ? 'Confirmed Focus and Activate actions are enabled. Stop blocks new actions.'
              : 'Start this session before using Focus or Activate. Each action still requires its own confirmation.'}
          </p>
        </div>
        <button type="button" onClick={() => void toggleControlSession()} disabled={controlBusy}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
          style={{ background: controlActive ? 'var(--color-error)' : 'var(--color-accent)', color: 'white' }}>
          {controlBusy ? 'Please wait…' : controlActive ? 'Stop control' : 'Start control'}
        </button>
      </div>
      <div className="rounded-lg p-3 mb-3 grid gap-2" style={{ background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)' }}>
        <div className="text-xs font-semibold" style={{ color: 'var(--color-text)' }}>Open an application</div>
        <p className="text-[11px]" style={{ color: 'var(--color-text-tertiary)' }}>
          Enter an executable name available in Windows PATH (for example, notepad) or its full .exe path. Jarvis launches it without a shell or extra arguments.
        </p>
        <div className="flex flex-wrap gap-2">
          <input value={applicationIdentifier} onChange={(event) => setApplicationIdentifier(event.target.value)}
            placeholder="notepad or full path to app.exe" aria-label="Application name or executable path"
            className="min-w-0 flex-1 rounded-lg px-3 py-2 text-xs"
            style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
          <button type="button" disabled={!controlActive || applicationBusy || !applicationIdentifier.trim()}
            onClick={() => {
              const identifier = applicationIdentifier.trim();
              if (!window.confirm('Launch this executable in your current Windows session?\n\n' + identifier + '\n\nOnly this executable will be started; no command-line arguments will be passed.')) return;
              setApplicationBusy(true); setApplicationMessage('');
              void launchDesktopApplication(identifier, true)
                .then(setApplicationMessage)
                .catch((reason) => setApplicationMessage(reason instanceof Error ? reason.message : String(reason)))
                .finally(() => setApplicationBusy(false));
            }}
            className="px-3 py-2 rounded-lg text-xs font-semibold disabled:opacity-40"
            style={{ background: 'var(--color-accent)', color: 'white' }}>
            {applicationBusy ? 'Launching…' : 'Launch'}
          </button>
        </div>
        {applicationMessage && <p role="status" className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>{applicationMessage}</p>}
      </div>
      <p className="text-xs mb-3" style={{ color: 'var(--color-text-tertiary)' }}>
        Lists visible windows and reads control labels on request. Focus moves only after you press Focus and confirm; field values are never read and buttons are activated only after a separate confirmation.
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button
          type="button"
          onClick={() => void refreshWindows()}
          disabled={busy}
          className="px-3 py-1.5 rounded-lg text-xs disabled:opacity-50"
          style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}
        >
          {busy ? 'Working…' : 'Refresh windows'}
        </button>
        <button
          type="button"
          onClick={() => void inspectSelected()}
          disabled={busy || !selected}
          className="px-3 py-1.5 rounded-lg text-xs disabled:opacity-50"
          style={{ background: 'var(--color-accent)', color: 'white' }}
        >
          Inspect selected window
        </button>
        {loaded && (
          <span className="text-[11px]" style={{ color: 'var(--color-text-tertiary)' }}>
            {windows.length} visible windows
          </span>
        )}
      </div>
      {windows.length > 0 && (
        <div className="grid gap-1 mb-3">
          {windows.map((item) => (
            <div key={item.handle} className="flex items-center gap-2 px-2 py-1 rounded-lg"
              style={{
                background: selected?.handle === item.handle ? 'var(--color-bg-tertiary)' : 'transparent',
                border: selected?.handle === item.handle ? '1px solid var(--color-accent)' : '1px solid var(--color-border-subtle)',
              }}>
              <button type="button" onClick={() => { setSelected(item); setElements([]); }}
                className="min-w-0 flex-1 text-left py-1 text-xs" style={{ color: 'var(--color-text)' }}>
                <span className="block truncate">{item.title || '(Untitled window)'}</span>
                {item.is_foreground && (
                  <span className="text-[10px]" style={{ color: 'var(--color-success)' }}>Foreground window</span>
                )}
              </button>
              <button type="button" disabled={!controlActive || item.is_foreground || activateBusy !== null}
                onClick={() => {
                  const title = item.title || '(Untitled window)';
                  if (!window.confirm('Switch the shared desktop to “' + title + '”?')) return;
                  setActivateBusy(item.handle); setActivateMessage('');
                  void activateDesktopWindow(item.handle)
                    .then(() => {
                      setActivateMessage('Switched to ' + title + '.');
                      setWindows((current) => current.map((entry) => ({ ...entry, is_foreground: entry.handle === item.handle })));
                      setSelected(item);
                    })
                    .catch((reason) => setActivateMessage(reason instanceof Error ? reason.message : String(reason)))
                    .finally(() => setActivateBusy(null));
                }}
                className="shrink-0 px-2 py-1 rounded text-[11px] disabled:opacity-40"
                style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>
                {activateBusy === item.handle ? 'Switching…' : 'Switch'}
              </button>
            </div>
          ))}
        </div>
      )}
      {elements.length > 0 && (
        <div className="max-h-72 overflow-y-auto rounded-lg p-2 grid gap-1" style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)' }}>
          <div className="text-[10px] mb-1" style={{ color: 'var(--color-text-tertiary)' }}>{elements.length} elements found · labels only, no field values</div>
          {elements.map((element, index) => {
            const canFocus = !!(element.name || element.automation_id) && element.is_enabled && !element.is_offscreen && !element.is_password;
            return (
              <div key={index} className="px-2 py-1 rounded text-xs" style={{ opacity: element.is_offscreen ? 0.45 : 1, color: 'var(--color-text)' }}>
                <div className="flex items-center gap-2">
                  <span className="truncate flex-1">{element.name || element.automation_id || '(unnamed control)'}</span>
                  <span className="shrink-0 text-[10px]" style={{ color: 'var(--color-text-tertiary)' }}>{element.control_type_name || `Type ${element.control_type}`}</span>
                  <button type="button" disabled={!controlActive || !canFocus || focusBusy !== null || !selected}
                    onClick={() => {
                      if (!selected || !window.confirm(`Move keyboard focus to “${element.name || element.automation_id}” in “${selected.title}”?`)) return;
                      setFocusBusy(index); setFocusMessage('');
                      void focusDesktopElement(selected.handle, index, element)
                        .then(() => setFocusMessage(`Keyboard focus moved to ${element.name || element.automation_id}.`))
                        .catch((reason) => setFocusMessage(reason instanceof Error ? reason.message : String(reason)))
                        .finally(() => setFocusBusy(null));
                    }}
                    className="shrink-0 px-2 py-1 rounded disabled:opacity-40" style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>
                    {focusBusy === index ? 'Focusing…' : 'Focus'}
                  </button>
                  {element.control_type === 50000 && (
                    <button
                      type="button"
                      disabled={!controlActive || !canFocus || invokeBusy !== null || !selected}
                      onClick={() => {
                        if (!selected) return;
                        const label = element.name || element.automation_id;
                        const confirmed = window.confirm('Activate the button “' + label + '” in “' + selected.title + '”? This may submit, send, delete, purchase, or change something in that application. Continue only if you recognize this exact action.');
                        if (!confirmed) return;
                        setInvokeBusy(index); setInvokeMessage('');
                        void invokeDesktopButton(selected.handle, index, element)
                          .then(() => setInvokeMessage('Activated button: ' + label + '.'))
                          .catch((reason) => setInvokeMessage(reason instanceof Error ? reason.message : String(reason)))
                          .finally(() => setInvokeBusy(null));
                      }}
                      className="shrink-0 px-2 py-1 rounded disabled:opacity-40"
                      style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}
                    >
                      {invokeBusy === index ? 'Activating…' : 'Activate'}
                    </button>
                  )}
                </div>
                <div className="text-[10px]" style={{ color: 'var(--color-text-tertiary)' }}>
                  {element.is_enabled ? 'Enabled' : 'Disabled'} · depth {element.depth}
                  {element.is_password ? ' · password field (value not read)' : ''}
                  {element.is_offscreen ? ' · offscreen' : ''}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {activateMessage && <p role="status" className="text-xs mt-2" style={{ color: 'var(--color-text-secondary)' }}>{activateMessage}</p>}
      {focusMessage && <p role="status" className="text-xs mt-2" style={{ color: 'var(--color-text-secondary)' }}>{focusMessage}</p>}
      {invokeMessage && <p role="status" className="text-xs mt-2" style={{ color: 'var(--color-text-secondary)' }}>{invokeMessage}</p>}
      {loaded && windows.length === 0 && !error && (
        <p className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
          No titled visible windows were found.
        </p>
      )}
      {error && <p role="alert" className="text-xs mt-2" style={{ color: 'var(--color-error)' }}>{error}</p>}
    </Section>
  );
}


function DesktopFileOperations() {
  const [directory, setDirectory] = useState('');
  const [entries, setEntries] = useState<Array<{ name: string; path: string; is_directory: boolean; size: number }>>([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [content, setContent] = useState('');
  const [writePath, setWritePath] = useState('');
  const [overwriteFile, setOverwriteFile] = useState(false);
  const [folderPath, setFolderPath] = useState('');
  const [destination, setDestination] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  if (!isTauri()) return null;
  const run = async (task: () => Promise<unknown>) => {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await task();
      setMessage(typeof result === 'string' ? result : 'Operation completed.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const refresh = () => void run(async () => {
    const result = await listDesktopDirectory(directory);
    setEntries(result);
    return `Loaded ${result.length} entries (maximum 500).`;
  });

  return (
    <Section title="Desktop — local file operations">
      <p className="text-[11px] mb-2" style={{ color: 'var(--color-text-tertiary)' }}>
        Local absolute paths only. Reads are limited to UTF-8 text files up to 1 MiB. Folder listing is capped at 500 entries. Copy, move and delete affect individual files; folder deletion is allowed only when empty. No recursive operations.
      </p>
      <div className="flex gap-2 mb-2">
        <input value={directory} onChange={(e) => setDirectory(e.target.value)} placeholder="C:\\Users\\...\\Documents"
          aria-label="Folder path" className="min-w-0 flex-1 rounded-lg px-3 py-2 text-xs"
          style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
        <button type="button" disabled={busy || !directory.trim()} onClick={refresh}
          className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-accent)', color: 'white' }}>
          List
        </button>
      </div>
      {entries.length > 0 && <div className="max-h-44 overflow-y-auto rounded-lg p-2 mb-3 grid gap-1" style={{ background: 'var(--color-bg-tertiary)' }}>
        {entries.map((entry) => <button key={entry.path} type="button" onClick={() => { setSelectedPath(entry.path); if (!entry.is_directory) setWritePath(entry.path); }}
          className="text-left flex gap-2 items-center rounded px-2 py-1 text-xs" style={{ color: selectedPath === entry.path ? 'var(--color-accent)' : 'var(--color-text)' }}>
          <span>{entry.is_directory ? '📁' : '📄'}</span><span className="truncate flex-1">{entry.name}</span>
          {!entry.is_directory && <span className="text-[10px]" style={{ color: 'var(--color-text-tertiary)' }}>{entry.size} B</span>}
        </button>)}
      </div>}
      <div className="grid gap-2">
        <div className="flex flex-wrap gap-2">
          <input value={selectedPath} onChange={(e) => setSelectedPath(e.target.value)} placeholder="Full path to read or delete"
            className="min-w-0 flex-1 rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
          <button type="button" disabled={busy || !selectedPath.trim()} onClick={() => void run(async () => { const text = await readDesktopTextFile(selectedPath); setContent(text); setWritePath(selectedPath); return 'Text file loaded.'; })}
            className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>Read text</button>
          <button type="button" disabled={busy || !selectedPath.trim()} onClick={() => { if (!window.confirm('Permanently delete this individual file? This cannot be undone.\n\n' + selectedPath)) return; void run(() => deleteDesktopFile(selectedPath, true)); }}
            className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-error)', color: 'white' }}>Delete file</button>
          <button type="button" disabled={busy || !selectedPath.trim()} onClick={() => { if (!window.confirm('Delete this folder only if it is empty?\n\n' + selectedPath)) return; void run(() => deleteEmptyDesktopDirectory(selectedPath, true)); }}
            className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>Delete empty folder</button>
        </div>
        <input value={writePath} onChange={(e) => setWritePath(e.target.value)} placeholder="Full path for text file"
          className="w-full rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
        <textarea value={content} onChange={(e) => setContent(e.target.value)} rows={4} placeholder="Text file content (maximum 1 MiB)"
          className="w-full rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
        <div className="flex flex-wrap gap-2">
          <label className="flex items-center gap-1 text-xs" style={{ color: 'var(--color-text-secondary)' }}>
            <input type="checkbox" checked={overwriteFile} onChange={(e) => setOverwriteFile(e.target.checked)} /> Allow overwrite
          </label>
          <button type="button" disabled={busy || !writePath.trim()} onClick={() => { if (!window.confirm((overwriteFile ? 'Create or overwrite' : 'Create without replacing') + ' this text file?\n\n' + writePath)) return; void run(() => writeDesktopTextFile(writePath, content, overwriteFile, true)); }}
            className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-accent)', color: 'white' }}>Save text file</button>
          <input value={folderPath} onChange={(e) => setFolderPath(e.target.value)} placeholder="Full path for new folder"
            className="min-w-0 flex-1 rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
          <button type="button" disabled={busy || !folderPath.trim()} onClick={() => { if (!window.confirm('Create this folder?\n\n' + folderPath)) return; void run(() => createDesktopDirectory(folderPath, true)); }}
            className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>Create folder</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <input value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="Full destination file path"
            className="min-w-0 flex-1 rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
          <button type="button" disabled={busy || !selectedPath.trim() || !destination.trim()} onClick={() => { if (!window.confirm('Copy this individual file to the destination? An existing file may be overwritten.\n\n' + selectedPath + '\n→ ' + destination)) return; void run(() => copyDesktopFile(selectedPath, destination, true)); }}
            className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>Copy file</button>
          <button type="button" disabled={busy || !selectedPath.trim() || !destination.trim()} onClick={() => { if (!window.confirm('Move this individual file? Existing destinations are never replaced.\n\n' + selectedPath + '\n→ ' + destination)) return; void run(() => moveDesktopFile(selectedPath, destination, true)); }}
            className="px-3 py-2 rounded-lg text-xs disabled:opacity-40" style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)' }}>Move file</button>
        </div>
      </div>
      {busy && <p className="text-xs mt-2" style={{ color: 'var(--color-text-secondary)' }}>Working…</p>}
      {message && <p role="status" className="text-xs mt-2 break-all" style={{ color: 'var(--color-text-secondary)' }}>{message}</p>}
      {error && <p role="alert" className="text-xs mt-2" style={{ color: 'var(--color-error)' }}>{error}</p>}
    </Section>
  );
}

type MemoryStatus =
  | { kind: 'loading' }
  | { kind: 'ready'; stats: MemoryStats }
  | { kind: 'error'; message: string };

export function MemoryStatusRow({
  status,
  onRetry,
}: {
  status: MemoryStatus;
  onRetry: () => void;
}) {
  const stats = status.kind === 'ready' ? status.stats : null;
  const description = status.kind === 'error'
    ? status.message
    : status.kind === 'loading'
      ? 'Checking memory backend...'
      : stats?.backend === 'none'
        ? 'Memory is not configured'
        : `${stats?.backend} backend — ${stats?.entries} entries`;
  const label = status.kind === 'loading'
    ? 'Checking...'
    : stats?.backend === 'none'
      ? 'Not configured'
      : stats
        ? `${stats.entries} entries`
        : 'Unavailable';

  return (
    <SettingRow label="Memory status" description={description}>
      <div className="flex items-center gap-2">
        <Brain size={14} style={{ color: stats && stats.backend !== 'none' ? 'var(--color-accent)' : 'var(--color-text-tertiary)' }} />
        <span className="text-xs whitespace-nowrap" style={{ color: 'var(--color-text-secondary)' }}>
          {label}
        </span>
        {status.kind === 'error' && (
          <button
            type="button"
            onClick={onRetry}
            className="text-xs underline cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--color-accent)' }}
          >
            Retry
          </button>
        )}
      </div>
    </SettingRow>
  );
}

const themeOptions: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

function VoiceSecuritySettings() {
  const [savedQuestion, setSavedQuestion] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [testAnswer, setTestAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setSavedQuestion(await getVoiceSecurityQuestion());
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = async () => {
    if (!question.trim() || !answer.trim()) {
      setError('Enter both a question and its answer.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await saveVoiceSecurityProfile(question, answer);
      setSavedQuestion(question.trim());
      setQuestion('');
      setAnswer('');
      setMessage('Security question saved in this device’s secure credential store.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const testSavedAnswer = async () => {
    if (!testAnswer.trim()) {
      setError('Enter an answer to test the saved question.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const valid = await verifyVoiceSecurityAnswer(testAnswer);
      setTestAnswer('');
      setMessage(valid
        ? 'Security answer verified successfully.'
        : 'That answer did not match the saved response.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm('Remove the saved voice-security question from this device?')) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await deleteVoiceSecurityProfile();
      setSavedQuestion(null);
      setQuestion('');
      setAnswer('');
      setMessage('Security question removed.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  if (!isTauri()) return null;

  return (
    <div className="rounded-lg p-3 mt-3 mb-3" style={{ background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)' }}>
      <div className="text-xs font-semibold mb-1" style={{ color: 'var(--color-text)' }}>
        Fallback security question
      </div>
      <p className="text-[11px] mb-3" style={{ color: 'var(--color-text-tertiary)' }}>
        Register a question Jarvis can ask when speaker identification is inconclusive. The question and answer are stored in this device’s secure credential vault; the answer is never saved in chat history or app settings.
      </p>
      {savedQuestion ? (
        <p className="text-xs mb-2" style={{ color: 'var(--color-text-secondary)' }}>
          Registered question: {savedQuestion}
        </p>
      ) : (
        <p className="text-xs mb-2" style={{ color: 'var(--color-text-secondary)' }}>
          No security question registered.
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          aria-label="Security question"
          placeholder={savedQuestion ? 'Enter a replacement question' : 'Enter your security question'}
          maxLength={240}
          className="min-w-0 rounded-lg px-3 py-2 text-xs"
          style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
        />
        <input
          type="password"
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
          aria-label="Security answer"
          placeholder="Security answer"
          autoComplete="new-password"
          maxLength={128}
          className="min-w-0 rounded-lg px-3 py-2 text-xs"
          style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
        />
      </div>
      <div className="flex flex-wrap gap-2 mt-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || !question.trim() || !answer.trim()}
          className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40"
          style={{ background: 'var(--color-accent)', color: 'white' }}
        >
          {busy ? 'Saving…' : savedQuestion ? 'Replace question' : 'Save question'}
        </button>
        {savedQuestion && (
          <>
          <input
            type="password"
            value={testAnswer}
            onChange={(event) => setTestAnswer(event.target.value)}
            aria-label="Test security answer"
            placeholder="Test the saved answer"
            autoComplete="off"
            maxLength={128}
            className="min-w-0 rounded-lg px-3 py-2 text-xs"
            style={{ background: 'var(--color-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
          />
          <button
            type="button"
            onClick={() => void testSavedAnswer()}
            disabled={busy || !testAnswer.trim()}
            className="px-3 py-1.5 rounded-lg text-xs disabled:opacity-40"
            style={{ color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
          >
            Test answer
          </button>
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg text-xs disabled:opacity-40"
            style={{ color: 'var(--color-error)', border: '1px solid var(--color-error)' }}
          >
            Remove
          </button>
          </>
        )}
      </div>
      {message && <p role="status" className="text-[11px] mt-2" style={{ color: 'var(--color-success)' }}>{message}</p>}
      {error && <p role="alert" className="text-[11px] mt-2" style={{ color: 'var(--color-error)' }}>{error}</p>}
      <p className="text-[10px] mt-2" style={{ color: 'var(--color-text-tertiary)' }}>
        You can test the saved answer here. Automatic challenge handling will be connected when speaker verification is integrated.
      </p>
    </div>
  );
}

export function SettingsPage() {
  const settings = useAppStore((s) => s.settings);
  const timeZones = useMemo(listTimeZones, []);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const conversations = useAppStore((s) => s.conversations);
  const serverInfo = useAppStore((s) => s.serverInfo);
  const [healthy, setHealthy] = useState<boolean | null>(null);
  const [speechBackendAvailable, setSpeechBackendAvailable] = useState<boolean | null>(null);
  const [ttsBackend, setTtsBackend] = useState<{ available: boolean; backend?: string; voice_id?: string } | null>(null);
  const [ttsVoices, setTtsVoices] = useState<{ available: boolean; backend?: string; voice_id?: string; voices: string[] } | null>(null);
  const ttsPlaybackState = useTtsStore((state) => state.state);
  const ttsSpeakingId = useTtsStore((state) => state.speakingId);

  const [saved, setSaved] = useState(false);

  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState(() => !isAutoUpdateDisabled());
  const [startWithWindows, setStartWithWindows] = useState<boolean | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [autostartError, setAutostartError] = useState('');
  const [updateCheckState, setUpdateCheckState] = useState<'idle' | 'checking' | 'available' | 'latest'>('idle');

  const handleAutoUpdateToggle = useCallback((enabled: boolean) => {
    setAutoUpdateEnabled(enabled);
    setAutoUpdateDisabled(!enabled);
  }, []);

  const handleCheckNow = useCallback(async () => {
    if (!(window as any).__TAURI_INTERNALS__) return;
    setUpdateCheckState('checking');
    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();
      setUpdateCheckState(update ? 'available' : 'latest');
      setTimeout(() => setUpdateCheckState('idle'), 4000);
    } catch {
      setUpdateCheckState('idle');
    }
  }, []);

  const [memoryStatus, setMemoryStatus] = useState<MemoryStatus>({ kind: 'loading' });
  const memoryRequestId = useRef(0);
  const [memoryEnabled, setMemoryEnabled] = useState(() => {
    try { return localStorage.getItem('openjarvis-memory-enabled') !== 'false'; } catch { return true; }
  });
  const [memoryBackend, setMemoryBackend] = useState(() => {
    try { return localStorage.getItem('openjarvis-memory-backend') || 'sqlite'; } catch { return 'sqlite'; }
  });
  const [memoryTopK, setMemoryTopK] = useState(() => {
    try { return parseInt(localStorage.getItem('openjarvis-memory-top-k') || '5'); } catch { return 5; }
  });
  const [memoryMinScore, setMemoryMinScore] = useState(() => {
    try { return parseFloat(localStorage.getItem('openjarvis-memory-min-score') || '0.1'); } catch { return 0.1; }
  });
  const [memoryMaxTokens, setMemoryMaxTokens] = useState(() => {
    try { return parseInt(localStorage.getItem('openjarvis-memory-max-tokens') || '2048'); } catch { return 2048; }
  });

  const [srcKind, setSrcKind] = useState<InferenceSource['kind']>('ollama');
  const [customHost, setCustomHost] = useState('http://localhost:1234/v1');
  const [customModel, setCustomModel] = useState('');
  const [customEngine, setCustomEngine] = useState('lmstudio');
  const [customKey, setCustomKey] = useState('');
  const [srcMsg, setSrcMsg] = useState('');
  const [modelRouting, setModelRouting] = useState<ModelRoutingSettings | null>(null);
  const [quickFallbackText, setQuickFallbackText] = useState('');
  const [qualityFallbackText, setQualityFallbackText] = useState('');
  const [modelRoutingBusy, setModelRoutingBusy] = useState(false);
  const [freeEndpointConfirmed, setFreeEndpointConfirmed] = useState(false);
  const [modelRoutingMessage, setModelRoutingMessage] = useState('');
  const [modelRoutingError, setModelRoutingError] = useState('');
  const [proactivePreferences, setProactivePreferences] = useState<ProactiveNotificationPreferences | null>(null);
  const [proactiveBusy, setProactiveBusy] = useState(false);
  const [proactiveError, setProactiveError] = useState('');
  const [proactiveMessage, setProactiveMessage] = useState('');
  const [wakeWordStatus, setWakeWordStatus] = useState<WakeWordStatus | null>(null);
  const [wakeWordBusy, setWakeWordBusy] = useState(false);
  const [wakeWordError, setWakeWordError] = useState('');

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    getAutostartEnabled()
      .then((enabled) => {
        if (!cancelled) setStartWithWindows(enabled);
      })
      .catch((error) => {
        if (!cancelled) {
          setAutostartError(error instanceof Error ? error.message : String(error));
          setStartWithWindows(false);
        }
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    getWakeWordStatus()
      .then((status) => {
        if (!cancelled) setWakeWordStatus(status);
      })
      .catch((error) => {
        if (!cancelled) setWakeWordError(error instanceof Error ? error.message : String(error));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    getProactiveNotificationPreferences()
      .then((value) => {
        if (!cancelled) setProactivePreferences(value);
      })
      .catch((error) => {
        if (!cancelled) setProactiveError(error instanceof Error ? error.message : String(error));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    getModelRoutingSettings()
      .then((value) => {
        if (cancelled) return;
        setModelRouting(value);
        setQuickFallbackText(value.quick_fallback_models.join('\n'));
        setQualityFallbackText(value.quality_fallback_models.join('\n'));
      })
      .catch((error) => {
        if (!cancelled) setModelRoutingError(error instanceof Error ? error.message : String(error));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    getInferenceSource().then((s) => {
      setSrcKind(s.kind);
      if (s.host) setCustomHost(s.host);
      if (s.model) setCustomModel(s.model);
      if (s.engine) setCustomEngine(s.engine);
    }).catch(() => {});
  }, []);

  const saveWakeWordEnabled = async (enabled: boolean) => {
    setWakeWordBusy(true);
    setWakeWordError('');
    try {
      const status = await setWakeWordEnabled(enabled);
      setWakeWordStatus(status);
      if (status.lastError) setWakeWordError(status.lastError);
      showSaved();
    } catch (error) {
      setWakeWordError(error instanceof Error ? error.message : String(error));
      // Refresh the native state so the toggle reflects the actual listener
      // status after a microphone permission or model initialization failure.
      try { setWakeWordStatus(await getWakeWordStatus()); } catch {}
    } finally {
      setWakeWordBusy(false);
    }
  };

  const saveProactivePreferences = async () => {
    if (!proactivePreferences) return;
    setProactiveBusy(true);
    setProactiveError('');
    setProactiveMessage('');
    try {
      const saved = await setProactiveNotificationPreferences(proactivePreferences);
      setProactivePreferences(saved);
      setProactiveMessage('Notification preferences saved.');
      showSaved();
    } catch (error) {
      setProactiveError(error instanceof Error ? error.message : String(error));
    } finally {
      setProactiveBusy(false);
    }
  };

  const saveModelRouting = async () => {
    setModelRoutingBusy(true);
    setModelRoutingError('');
    setModelRoutingMessage('');
    try {
      const savedRouting = await updateModelRoutingSettings({
        quick_fallback_models: quickFallbackText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
        quality_fallback_models: qualityFallbackText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
        quality_fallback_to_quick: modelRouting?.quality_fallback_to_quick ?? true,
        fallback_max_attempts: modelRouting?.fallback_max_attempts ?? 3,
        free_endpoint_confirmed: freeEndpointConfirmed,
      });
      setModelRouting(savedRouting);
      setQuickFallbackText(savedRouting.quick_fallback_models.join('\n'));
      setQualityFallbackText(savedRouting.quality_fallback_models.join('\n'));
      setModelRoutingMessage('Saved. Automatic switching is active.');
      showSaved();
    } catch (error) {
      setModelRoutingError(error instanceof Error ? error.message : String(error));
    } finally {
      setModelRoutingBusy(false);
    }
  };

  const toggleQualityToQuick = () => {
    if (!modelRouting) return;
    setModelRouting({
      ...modelRouting,
      quality_fallback_to_quick: !modelRouting.quality_fallback_to_quick,
    });
  };

  const saveSource = useCallback(async () => {
    try {
      if (srcKind === 'custom') {
        await setInferenceSource({ kind: 'custom', host: customHost, model: customModel, engine: customEngine, apiKey: customKey || undefined });
      } else {
        await setInferenceSource({ kind: 'ollama' });
      }
      setSrcMsg('Saved — restart the app to apply.');
    } catch (e: any) {
      setSrcMsg(e?.message ?? 'Failed to save.');
    }
  }, [srcKind, customHost, customModel, customEngine, customKey]);

  const refreshMemoryStatus = useCallback(async () => {
    const requestId = ++memoryRequestId.current;
    setMemoryStatus({ kind: 'loading' });
    try {
      const stats = await getMemoryStats();
      if (requestId === memoryRequestId.current) {
        setMemoryStatus({ kind: 'ready', stats });
      }
    } catch (error) {
      if (requestId === memoryRequestId.current) {
        setMemoryStatus({
          kind: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }, []);

  useEffect(() => {
    void refreshMemoryStatus();
    const onFocus = () => { void refreshMemoryStatus(); };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      ++memoryRequestId.current;
    };
  }, [refreshMemoryStatus, settings.apiUrl]);

  useEffect(() => {
    checkHealth().then(setHealthy);
    fetchSpeechHealth()
      .then((h) => setSpeechBackendAvailable(h.available))
      .catch(() => setSpeechBackendAvailable(false));
    fetchTtsHealth()
      .then((h) => setTtsBackend(h))
      .catch(() => setTtsBackend({ available: false }));
    fetchTtsVoices()
      .then((result) => setTtsVoices(result))
      .catch(() => setTtsVoices({ available: false, voices: [] }));
  }, []);

  const showSaved = () => {
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const handleAutostartToggle = async () => {
    if (startWithWindows === null || autostartBusy) return;
    const next = !startWithWindows;
    setAutostartBusy(true);
    setAutostartError('');
    try {
      await setAutostartEnabled(next);
      setStartWithWindows(next);
      showSaved();
    } catch (error) {
      setAutostartError(error instanceof Error ? error.message : String(error));
    } finally {
      setAutostartBusy(false);
    }
  };

  const handleExport = () => {
    const data = localStorage.getItem('openjarvis-conversations') || '{}';
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openjarvis-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const data = JSON.parse(ev.target?.result as string);
          if (data.version === 1) {
            localStorage.setItem('openjarvis-conversations', JSON.stringify(data));
            useAppStore.getState().loadConversations();
            showSaved();
          }
        } catch {}
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const [confirmClear, setConfirmClear] = useState(false);
  const handleClear = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      setTimeout(() => setConfirmClear(false), 3000);
      return;
    }
    localStorage.removeItem('openjarvis-conversations');
    useAppStore.getState().loadConversations();
    setConfirmClear(false);
    showSaved();
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-10">
      <div className="max-w-2xl mx-auto">
        <header className="mb-6">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-lg font-semibold" style={{ color: 'var(--color-text)' }}>
              Settings
            </h1>
            {saved && (
              <span className="flex items-center gap-1 text-xs px-2 py-1 rounded-full" style={{
                background: 'var(--color-accent-subtle)',
                color: 'var(--color-success)',
              }}>
                <Check size={12} /> Saved
              </span>
            )}
          </div>
          <p className="text-sm mt-2 max-w-2xl" style={{ color: 'var(--color-text-secondary)' }}>
            App preferences — appearance, model defaults, keyboard shortcuts, and data management.
          </p>
        </header>

        <div className="flex flex-col gap-4">
          {/* Appearance */}
          <Section title="Appearance">
            <SettingRow label="Theme" description="Choose how OpenJarvis looks">
              <div className="flex gap-1 p-0.5 rounded-lg" style={{ background: 'var(--color-bg-secondary)' }}>
                {themeOptions.map((opt) => {
                  const isActive = settings.theme === opt.value;
                  return (
                    <button
                      key={opt.value}
                      onClick={() => { updateSettings({ theme: opt.value }); showSaved(); }}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
                      style={{
                        background: isActive ? 'var(--color-surface)' : 'transparent',
                        color: isActive ? 'var(--color-text)' : 'var(--color-text-tertiary)',
                        boxShadow: isActive ? 'var(--shadow-sm)' : 'none',
                      }}
                    >
                      <opt.icon size={14} />
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </SettingRow>
            <SettingRow label="Font size">
              <select
                value={settings.fontSize}
                onChange={(e) => { updateSettings({ fontSize: e.target.value as any }); showSaved(); }}
                className="text-sm px-3 py-1.5 rounded-lg outline-none cursor-pointer"
                style={{
                  background: 'var(--color-bg-secondary)',
                  color: 'var(--color-text)',
                  border: '1px solid var(--color-border)',
                }}
              >
                <option value="small">Small</option>
                <option value="default">Default</option>
                <option value="large">Large</option>
              </select>
            </SettingRow>
            <SettingRow
              label="Time zone"
              description={`Dates and times in answers use this zone. Now: ${resolveTimeZone(settings.timeZone)} (${utcOffsetLabel(resolveTimeZone(settings.timeZone))})`}
            >
              <select
                aria-label="Time zone"
                value={settings.timeZone}
                onChange={(e) => { updateSettings({ timeZone: e.target.value }); showSaved(); }}
                className="text-sm px-3 py-1.5 rounded-lg outline-none cursor-pointer max-w-[14rem]"
                style={{
                  background: 'var(--color-bg-secondary)',
                  color: 'var(--color-text)',
                  border: '1px solid var(--color-border)',
                }}
              >
                <option value="">Automatic ({deviceTimeZone()})</option>
                {timeZones.map((zone) => (
                  <option key={zone} value={zone}>{zone}</option>
                ))}
              </select>
            </SettingRow>
          </Section>

          {isTauri() && (
            <Section title="Windows integration">
              <SettingRow
                label="Start with Windows"
                description="Launch Jarvis AI quietly in the system tray when you sign in."
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={startWithWindows === true}
                  disabled={startWithWindows === null || autostartBusy}
                  onClick={() => void handleAutostartToggle()}
                  className="min-w-28 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    background: startWithWindows ? 'var(--color-accent)' : 'var(--color-bg-secondary)',
                    color: startWithWindows ? 'white' : 'var(--color-text-secondary)',
                    border: '1px solid var(--color-border)',
                  }}
                >
                  {autostartBusy ? 'Saving...' : startWithWindows === null ? 'Checking...' : startWithWindows ? 'Enabled' : 'Disabled'}
                </button>
              </SettingRow>
              {autostartError && (
                <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--color-error)' }}>
                  {autostartError}
                </p>
              )}
            </Section>
          )}

          {/* Connection */}
          <Section title="Connection">
            <SettingRow label="Server status" description={serverInfo ? `${serverInfo.engine} / ${serverInfo.model}` : 'Not connected'}>
              <div className="flex items-center gap-2">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ background: healthy === true ? 'var(--color-success)' : healthy === false ? 'var(--color-error)' : 'var(--color-text-tertiary)' }}
                />
                <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  {healthy === true ? 'Connected' : healthy === false ? 'Disconnected' : 'Checking...'}
                </span>
              </div>
            </SettingRow>
            <SettingRow label="API URL" description="Set if backend runs on a different port or host">
              <input
                type="text"
                value={settings.apiUrl}
                onChange={(e) => { updateSettings({ apiUrl: e.target.value }); showSaved(); }}
                placeholder="http://localhost:8000"
                className="text-sm px-3 py-1.5 rounded-lg outline-none w-56"
                style={{
                  background: 'var(--color-bg-secondary)',
                  color: 'var(--color-text)',
                  border: '1px solid var(--color-border)',
                }}
              />
            </SettingRow>
            <SettingRow label="API key" description="Required only if the server was started with an API key">
              <input
                type="password"
                value={settings.apiKey}
                onChange={(e) => { updateSettings({ apiKey: e.target.value }); showSaved(); }}
                placeholder="OPENJARVIS_API_KEY"
                autoComplete="off"
                className="text-sm px-3 py-1.5 rounded-lg outline-none w-56"
                style={{
                  background: 'var(--color-bg-secondary)',
                  color: 'var(--color-text)',
                  border: '1px solid var(--color-border)',
                }}
              />
            </SettingRow>
          </Section>

          {/* Inference source */}
          <Section title="Inference source">
            <SettingRow label="Source" description="Where the app runs models. Applies after restart.">
              <select
                value={srcKind}
                onChange={(e) => { setSrcKind(e.target.value as InferenceSource['kind']); setSrcMsg(''); }}
                className="text-sm px-3 py-1.5 rounded-lg outline-none w-56"
                style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
              >
                <option value="ollama">Bundled Ollama (default)</option>
                <option value="custom">Custom OpenAI-compatible server</option>
              </select>
            </SettingRow>
            {srcKind === 'custom' && (
              <>
                <SettingRow label="Server URL" description="e.g. LM Studio: http://localhost:1234/v1">
                  <input type="text" value={customHost} onChange={(e) => { setCustomHost(e.target.value); setSrcMsg(''); }} placeholder="http://localhost:1234/v1"
                    className="text-sm px-3 py-1.5 rounded-lg outline-none w-56"
                    style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
                </SettingRow>
                <SettingRow label="Model" description="Model id served by your endpoint">
                  <input type="text" value={customModel} onChange={(e) => { setCustomModel(e.target.value); setSrcMsg(''); }} placeholder="qwen2.5-7b-instruct"
                    className="text-sm px-3 py-1.5 rounded-lg outline-none w-56"
                    style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
                </SettingRow>
                <SettingRow label="Server type" description="OpenAI-compatible engine">
                  <select value={customEngine} onChange={(e) => {
                    const nextEngine = e.target.value;
                    setCustomEngine(nextEngine);
                    if (nextEngine === 'nim') setCustomHost('https://integrate.api.nvidia.com');
                    else if (customHost === 'https://integrate.api.nvidia.com') setCustomHost('http://localhost:1234/v1');
                    setSrcMsg('');
                  }}
                    className="text-sm px-3 py-1.5 rounded-lg outline-none w-56"
                    style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}>
                    <option value="nim">NVIDIA NIM</option>
                    <option value="lmstudio">LM Studio</option>
                    <option value="vllm">vLLM</option>
                    <option value="sglang">SGLang</option>
                    <option value="llamacpp">llama.cpp</option>
                    <option value="mlx">MLX</option>
                  </select>
                </SettingRow>
                <SettingRow label={customEngine === 'nim' ? 'NVIDIA API Key' : 'API key (optional)'} description={customEngine === 'nim' ? 'NVIDIA Build API key; stored securely.' : 'Only if your server requires one'}>
                  <input type="password" value={customKey} onChange={(e) => { setCustomKey(e.target.value); setSrcMsg(''); }} placeholder={customEngine === 'nim' ? 'nvapi-...' : 'leave blank if none'}
                    className="text-sm px-3 py-1.5 rounded-lg outline-none w-56"
                    style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }} />
                </SettingRow>
              </>
            )}
            <SettingRow label="" description={srcMsg}>
              <button onClick={saveSource}
                className="text-sm px-3 py-1.5 rounded-lg outline-none cursor-pointer"
                style={{ background: 'var(--color-accent, var(--color-bg-tertiary))', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}>
                Save inference source
              </button>
            </SettingRow>
          </Section>

          {/* Models */}
          <Section title="Models">
            <SettingRow label="Local models (Ollama)" description="Models available for local inference">
              <OllamaModelList />
            </SettingRow>
            <div className="text-xs mt-2 px-1" style={{ color: 'var(--color-text-tertiary)' }}>
              Run <code className="px-1 py-0.5 rounded text-[11px]" style={{ background: 'var(--color-bg-tertiary)' }}>ollama pull &lt;model-name&gt;</code> in your terminal to add more models
            </div>
            <SettingRow label="Cloud providers" description="Green dot means API key is configured">
              <div className="flex flex-wrap gap-3">
                <CloudProviderStatus label="NVIDIA NIM" keyName="NIM_API_KEY" />
                <CloudProviderStatus label="OpenAI" keyName="OPENAI_API_KEY" />
                <CloudProviderStatus label="Anthropic" keyName="ANTHROPIC_API_KEY" />
                <CloudProviderStatus label="Google" keyName="GEMINI_API_KEY" />
                <CloudProviderStatus label="OpenRouter" keyName="OPENROUTER_API_KEY" />
                <CloudProviderStatus label="Atlas Cloud" keyName="ATLASCLOUD_API_KEY" />
              </div>
            </SettingRow>
          </Section>

          {/* Proactive notifications */}
          {isTauri() && (
            <Section title="Proactive notifications">
              <p className="text-xs mb-3 leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
                Allow Jarvis to surface important Windows events. Repeated events are suppressed for 15 minutes, and low-confidence events are ignored.
              </p>
              <SettingRow
                label="Enable proactive notifications"
                description="Show important alerts in Windows and the Jarvis widget."
              >
                <input
                  type="checkbox"
                  aria-label="Enable proactive notifications"
                  checked={proactivePreferences?.enabled ?? false}
                  disabled={!proactivePreferences || proactiveBusy}
                  onChange={(event) => setProactivePreferences((current) => current ? { ...current, enabled: event.target.checked } : current)}
                  className="accent-[var(--color-accent)]"
                />
              </SettingRow>
              <div className="mt-3">
                <div className="flex items-center justify-between text-xs mb-2" style={{ color: 'var(--color-text-secondary)' }}>
                  <label htmlFor="proactive-confidence">Minimum event confidence</label>
                  <strong>{proactivePreferences?.confidenceThreshold ?? 70}%</strong>
                </div>
                <input
                  id="proactive-confidence"
                  type="range"
                  min={50}
                  max={100}
                  step={5}
                  value={proactivePreferences?.confidenceThreshold ?? 70}
                  disabled={!proactivePreferences?.enabled || proactiveBusy}
                  onChange={(event) => setProactivePreferences((current) => current ? { ...current, confidenceThreshold: Number(event.target.value) } : current)}
                  className="w-full accent-[var(--color-accent)]"
                />
                <div className="flex justify-between text-[10px]" style={{ color: 'var(--color-text-tertiary)' }}>
                  <span>More alerts</span>
                  <span>Only high-confidence alerts</span>
                </div>
              </div>
              {proactiveError && (
                <p role="alert" className="text-xs mt-3" style={{ color: 'var(--color-error)' }}>
                  {proactiveError}
                </p>
              )}
              {proactiveMessage && (
                <p className="text-xs mt-3" style={{ color: 'var(--color-success)' }}>
                  {proactiveMessage}
                </p>
              )}
              <button
                type="button"
                onClick={() => void saveProactivePreferences()}
                disabled={!proactivePreferences || proactiveBusy}
                className="mt-3 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
                style={{ background: 'var(--color-accent)', color: 'white' }}
              >
                {proactiveBusy ? 'Saving...' : 'Save notification preferences'}
              </button>
            </Section>
          )}

          {/* Automatic model fallback */}
          <Section title="Automatic model fallback">
            <p className="text-xs mb-3 leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
              Jarvis uses the quick list for normal conversation and the quality list for programming and complex projects.
              Add only NVIDIA NIM model IDs currently marked <strong>Free Endpoint</strong> in NVIDIA Build.
              The NIM API does not expose a reliable pricing flag, so Jarvis cannot verify free pricing automatically.
            </p>
            <label className="block text-xs font-medium mb-2" style={{ color: 'var(--color-text)' }}>
              Quick models — conversations and simple tasks
              <textarea
                aria-label="Quick fallback model IDs"
                rows={3}
                value={quickFallbackText}
                onChange={(event) => { setQuickFallbackText(event.target.value); setFreeEndpointConfirmed(false); setModelRoutingMessage(''); }}
                placeholder="model-id-from-nvidia-build"
                className="block w-full mt-1.5 px-3 py-2 rounded-lg text-xs outline-none font-mono"
                style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
              />
            </label>
            <label className="block text-xs font-medium mb-3" style={{ color: 'var(--color-text)' }}>
              Quality models — programming and complex projects
              <textarea
                aria-label="Quality fallback model IDs"
                rows={3}
                value={qualityFallbackText}
                onChange={(event) => { setQualityFallbackText(event.target.value); setFreeEndpointConfirmed(false); setModelRoutingMessage(''); }}
                placeholder="model-id-from-nvidia-build"
                className="block w-full mt-1.5 px-3 py-2 rounded-lg text-xs outline-none font-mono"
                style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
              />
            </label>
            <p className="text-[11px] mb-3" style={{ color: 'var(--color-text-tertiary)' }}>
              Enter one exact model ID per line. Put the fastest models first in the quick list and the strongest models first in the quality list.
            </p>
            <label className="flex items-start gap-2 mb-3 text-xs cursor-pointer" style={{ color: 'var(--color-text-secondary)' }}>
              <input
                type="checkbox"
                checked={freeEndpointConfirmed}
                onChange={(event) => setFreeEndpointConfirmed(event.target.checked)}
                className="mt-0.5 accent-[var(--color-accent)]"
              />
              I checked NVIDIA Build and confirm that every model ID in these lists is currently labeled Free Endpoint.
            </label>
            <label className="flex items-start gap-2 mb-3 text-xs cursor-pointer" style={{ color: 'var(--color-text-secondary)' }}>
              <input
                type="checkbox"
                checked={modelRouting?.quality_fallback_to_quick ?? true}
                onChange={toggleQualityToQuick}
                disabled={!modelRouting}
                className="mt-0.5 accent-[var(--color-accent)]"
              />
              After all quality models fail, allow the quick list as a last resort.
            </label>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
                Maximum fallback attempts
              </span>
              <select
                aria-label="Maximum fallback attempts"
                value={modelRouting?.fallback_max_attempts ?? 3}
                onChange={(event) => setModelRouting((current) => current ? { ...current, fallback_max_attempts: Number(event.target.value) } : current)}
                className="text-xs px-2 py-1.5 rounded-lg"
                style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
              >
                {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </div>
            {modelRoutingError && (
              <p role="alert" className="text-xs mt-3" style={{ color: 'var(--color-error)' }}>
                {modelRoutingError}
              </p>
            )}
            {modelRoutingMessage && (
              <p className="text-xs mt-3" style={{ color: 'var(--color-success)' }}>
                {modelRoutingMessage}
              </p>
            )}
            <button
              type="button"
              onClick={() => void saveModelRouting()}
              disabled={modelRoutingBusy || !modelRouting || (!!(quickFallbackText.trim() || qualityFallbackText.trim()) && !freeEndpointConfirmed)}
              className="mt-3 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
              style={{ background: 'var(--color-accent)', color: 'white' }}
            >
              {modelRoutingBusy ? 'Saving...' : 'Save fallback models'}
            </button>
          </Section>

          {/* API Keys */}
          <Section title="API Keys">
            <SettingRow label="NVIDIA NIM" description="NVIDIA Build model endpoints. Store your private API key here.">
              <ApiKeyInput keyName="NIM_API_KEY" placeholder="nvapi-..." toolName="nvidia_nim" />
            </SettingRow>
            <SettingRow label="OpenAI" description="GPT-4, GPT-3.5, etc.">
              <ApiKeyInput keyName="OPENAI_API_KEY" placeholder="sk-..." />
            </SettingRow>
            <SettingRow label="Anthropic" description="Claude models">
              <ApiKeyInput keyName="ANTHROPIC_API_KEY" placeholder="sk-ant-..." />
            </SettingRow>
            <SettingRow label="Google" description="Gemini models">
              <ApiKeyInput keyName="GEMINI_API_KEY" placeholder="AI..." />
            </SettingRow>
            <SettingRow label="OpenRouter" description="Multi-provider routing">
              <ApiKeyInput keyName="OPENROUTER_API_KEY" placeholder="sk-or-..." />
            </SettingRow>
            <SettingRow label="Atlas Cloud" description="Models routed through Atlas Cloud">
              <ApiKeyInput keyName="ATLASCLOUD_API_KEY" placeholder="Atlas Cloud API key" />
            </SettingRow>
          </Section>

          {/* Tools */}
          <Section title="Tools">
            <SettingRow label="Web Search" description="Tavily key for web search tool">
              <ApiKeyInput keyName="TAVILY_API_KEY" placeholder="tvly-..." toolName="web_search" />
            </SettingRow>
          </Section>

          {/* Memory */}
          <Section title="Memory">
            <MemoryStatusRow status={memoryStatus} onRetry={() => { void refreshMemoryStatus(); }} />
            <SettingRow label="Use memory context" description="Automatically inject relevant memories into conversations">
              <button
                onClick={() => {
                  const next = !memoryEnabled;
                  setMemoryEnabled(next);
                  try { localStorage.setItem('openjarvis-memory-enabled', String(next)); } catch {}
                  showSaved();
                }}
                className="relative w-11 h-6 rounded-full transition-colors cursor-pointer"
                style={{
                  background: memoryEnabled ? 'var(--color-accent)' : 'var(--color-bg-tertiary)',
                }}
              >
                <span
                  className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform bg-white"
                  style={{
                    transform: memoryEnabled ? 'translateX(20px)' : 'translateX(0)',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }}
                />
              </button>
            </SettingRow>
            <SettingRow label="Memory backend" description="Which retrieval engine to use">
              <select
                value={memoryBackend}
                onChange={(e) => {
                  setMemoryBackend(e.target.value);
                  try { localStorage.setItem('openjarvis-memory-backend', e.target.value); } catch {}
                  showSaved();
                }}
                className="text-sm px-3 py-1.5 rounded-lg outline-none cursor-pointer"
                style={{
                  background: 'var(--color-bg-secondary)',
                  color: 'var(--color-text)',
                  border: '1px solid var(--color-border)',
                }}
              >
                <option value="sqlite">sqlite</option>
                <option value="faiss">faiss</option>
                <option value="bm25">bm25</option>
                <option value="colbert">colbert</option>
                <option value="hybrid">hybrid</option>
              </select>
            </SettingRow>
            <SettingRow label="Results to inject" description={`${memoryTopK}`}>
              <input
                type="range"
                min="1"
                max="20"
                step="1"
                value={memoryTopK}
                onChange={(e) => {
                  const v = parseInt(e.target.value);
                  setMemoryTopK(v);
                  try { localStorage.setItem('openjarvis-memory-top-k', String(v)); } catch {}
                  showSaved();
                }}
                className="w-32 cursor-pointer accent-[var(--color-accent)]"
              />
            </SettingRow>
            <SettingRow label="Min relevance score" description={`${memoryMinScore}`}>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={memoryMinScore}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  setMemoryMinScore(v);
                  try { localStorage.setItem('openjarvis-memory-min-score', String(v)); } catch {}
                  showSaved();
                }}
                className="w-32 cursor-pointer accent-[var(--color-accent)]"
              />
            </SettingRow>
            <SettingRow label="Max context tokens" description={`${memoryMaxTokens}`}>
              <input
                type="range"
                min="256"
                max="8192"
                step="256"
                value={memoryMaxTokens}
                onChange={(e) => {
                  const v = parseInt(e.target.value);
                  setMemoryMaxTokens(v);
                  try { localStorage.setItem('openjarvis-memory-max-tokens', String(v)); } catch {}
                  showSaved();
                }}
                className="w-32 cursor-pointer accent-[var(--color-accent)]"
              />
            </SettingRow>
          </Section>

          {/* Model defaults */}
          <Section title="Model Defaults">
            <SettingRow label="Temperature" description={`${settings.temperature}`}>
              <input
                type="range"
                min="0"
                max="2"
                step="0.1"
                value={settings.temperature}
                onChange={(e) => { updateSettings({ temperature: parseFloat(e.target.value) }); showSaved(); }}
                className="w-32 cursor-pointer accent-[var(--color-accent)]"
              />
            </SettingRow>
            <SettingRow label="Max tokens" description={`${settings.maxTokens}`}>
              <input
                type="range"
                min="256"
                max="32768"
                step="256"
                value={settings.maxTokens}
                onChange={(e) => { updateSettings({ maxTokens: parseInt(e.target.value) }); showSaved(); }}
                className="w-32 cursor-pointer accent-[var(--color-accent)]"
              />
            </SettingRow>
          </Section>

          {/* Speech */}
          <DesktopInspectionSection />
          <DesktopFileOperations />
          <Section title="Speech">
            <SettingRow label="Speech-to-Text" description="Enable microphone input for voice dictation">
              <button
                onClick={() => {
                  const enabled = !settings.speechEnabled;
                  updateSettings({ speechEnabled: enabled });
                  showSaved();
                  if (!enabled && wakeWordStatus?.enabled) {
                    void saveWakeWordEnabled(false);
                  }
                }}
                className="relative w-11 h-6 rounded-full transition-colors cursor-pointer"
                style={{
                  background: settings.speechEnabled ? 'var(--color-accent)' : 'var(--color-bg-tertiary)',
                }}
              >
                <span
                  className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform bg-white"
                  style={{
                    transform: settings.speechEnabled ? 'translateX(20px)' : 'translateX(0)',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }}
                />
              </button>
            </SettingRow>
            <SettingRow
              label="Wake word — Hey Jarvis"
              description="Keep the microphone active for local wake-word detection. Disabled by default."
            >
              <button
                type="button"
                aria-label="Enable Hey Jarvis wake word"
                aria-pressed={wakeWordStatus?.enabled ?? false}
                disabled={
                  !wakeWordStatus?.supported ||
                  !settings.speechEnabled ||
                  !wakeWordStatus ||
                  wakeWordBusy
                }
                onClick={() => void saveWakeWordEnabled(!wakeWordStatus?.enabled)}
                className="relative w-11 h-6 rounded-full transition-colors cursor-pointer disabled:opacity-40"
                style={{
                  background: wakeWordStatus?.enabled ? 'var(--color-accent)' : 'var(--color-bg-tertiary)',
                  opacity: !settings.speechEnabled || !wakeWordStatus?.supported ? 0.4 : 1,
                  cursor: !settings.speechEnabled || !wakeWordStatus?.supported ? 'default' : 'pointer',
                }}
              >
                <span
                  className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform bg-white"
                  style={{
                    transform: wakeWordStatus?.enabled ? 'translateX(20px)' : 'translateX(0)',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }}
                />
              </button>
            </SettingRow>
            <p className="text-[11px] mt-1 mb-3 px-1" style={{ color: 'var(--color-text-tertiary)' }}>
              {wakeWordStatus?.supported === false
                ? 'Wake-word activation is currently available on Windows only.'
                : !settings.speechEnabled
                  ? 'Enable Speech-to-Text first.'
                  : wakeWordStatus?.listening
                    ? 'Microphone active: detecting Hey Jarvis locally. Audio is not sent to a server until the wake word is detected.'
                    : wakeWordStatus?.lastError || 'When detected, the widget opens and starts voice capture. Command transcription uses your configured speech backend. The model was trained for English, so recognition may vary with accent.'}
            </p>
            {wakeWordError && (
              <p role="alert" className="text-xs mb-3 px-1" style={{ color: 'var(--color-error)' }}>
                {wakeWordError}
              </p>
            )}
            <VoiceSecuritySettings />
            <SettingRow label="Text-to-Speech" description="Show a read-aloud button on assistant replies">
              <button
                onClick={() => { updateSettings({ voiceOutputEnabled: !settings.voiceOutputEnabled }); showSaved(); }}
                className="relative w-11 h-6 rounded-full transition-colors cursor-pointer"
                style={{
                  background: settings.voiceOutputEnabled ? 'var(--color-accent)' : 'var(--color-bg-tertiary)',
                }}
              >
                <span
                  className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform bg-white"
                  style={{
                    transform: settings.voiceOutputEnabled ? 'translateX(20px)' : 'translateX(0)',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }}
                />
              </button>
            </SettingRow>
            <SettingRow label="Speak replies automatically" description="Read every assistant reply aloud as soon as it finishes">
              <button
                onClick={() => { updateSettings({ voiceAutoplay: !settings.voiceAutoplay }); showSaved(); }}
                disabled={!settings.voiceOutputEnabled}
                className="relative w-11 h-6 rounded-full transition-colors cursor-pointer"
                style={{
                  background: settings.voiceAutoplay && settings.voiceOutputEnabled ? 'var(--color-accent)' : 'var(--color-bg-tertiary)',
                  opacity: settings.voiceOutputEnabled ? 1 : 0.4,
                  cursor: settings.voiceOutputEnabled ? 'pointer' : 'default',
                }}
              >
                <span
                  className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform bg-white"
                  style={{
                    transform: settings.voiceAutoplay && settings.voiceOutputEnabled ? 'translateX(20px)' : 'translateX(0)',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }}
                />
              </button>
            </SettingRow>
            <SettingRow
              label="Voice volume"
              description="Playback level for spoken replies"
            >
              <div className="flex items-center gap-3 w-56">
                <input
                  type="range"
                  aria-label="Voice volume"
                  min="0"
                  max="100"
                  step="5"
                  value={Math.round(settings.voiceVolume * 100)}
                  onChange={(e) => {
                    const volume = Number(e.target.value) / 100;
                    updateSettings({ voiceVolume: volume });
                    useTtsStore.getState().setVolume(volume);
                    showSaved();
                  }}
                  className="flex-1 cursor-pointer accent-[var(--color-accent)]"
                />
                <span className="w-10 text-right text-xs tabular-nums" style={{ color: 'var(--color-text-secondary)' }}>
                  {Math.round(settings.voiceVolume * 100)}%
                </span>
              </div>
            </SettingRow>
            <SettingRow
              label="Voice selection"
              description="Choose from voices supported by the active text-to-speech backend"
            >
              <div className="flex items-center gap-2">
                <select
                  aria-label="Speech voice"
                  value={
                    settings.voiceId && settings.voiceBackend === ttsVoices?.backend
                      ? settings.voiceId
                      : ''
                  }
                  disabled={!ttsVoices?.available || (ttsVoices?.voices.length ?? 0) === 0}
                  onChange={(e) => {
                    const voiceId = e.target.value;
                    updateSettings({
                      voiceId,
                      voiceBackend: voiceId ? (ttsVoices?.backend ?? '') : '',
                    });
                    showSaved();
                  }}
                  className="text-sm px-3 py-1.5 rounded-lg outline-none max-w-56 disabled:opacity-50"
                  style={{
                    background: 'var(--color-bg-secondary)',
                    color: 'var(--color-text)',
                    border: '1px solid var(--color-border)',
                  }}
                >
                  <option value="">
                    Use backend default{ttsVoices?.voice_id ? ` (${ttsVoices.voice_id})` : ''}
                  </option>
                  {settings.voiceId
                    && settings.voiceBackend === ttsVoices?.backend
                    && !ttsVoices.voices.includes(settings.voiceId) && (
                      <option value={settings.voiceId}>{settings.voiceId} (saved)</option>
                    )}
                  {ttsVoices?.voices.map((voiceId) => (
                    <option key={voiceId} value={voiceId}>{voiceId}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!ttsVoices?.available || !ttsBackend?.available}
                  onClick={() => {
                    const playback = useTtsStore.getState();
                    if (playback.speakingId === 'settings-voice-preview') {
                      playback.stop();
                      return;
                    }
                    const voiceId = settings.voiceId && settings.voiceBackend === ttsVoices?.backend
                      ? settings.voiceId
                      : undefined;
                    const sample = voiceId?.startsWith('p')
                      ? 'Olá. Como posso ajudar?'
                      : 'Good evening. How may I assist you?';
                    void playback.ensureHealth().then(() => playback.speak(
                      'settings-voice-preview',
                      sample,
                      voiceId,
                      voiceId ? ttsVoices?.backend : undefined,
                    ));
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40"
                  style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
                >
                  {ttsSpeakingId === 'settings-voice-preview' && ttsPlaybackState !== 'idle' ? 'Stop preview' : 'Preview voice'}
                </button>
              </div>
            </SettingRow>
            <SettingRow label="Voice" description="Backend and voice used for spoken replies">
              <div className="flex items-center gap-2">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{
                    background: ttsBackend?.available ? 'var(--color-success)' : 'var(--color-text-tertiary)',
                  }}
                />
                <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  {ttsBackend === null ? 'Checking...'
                    : ttsBackend.available ? `${ttsBackend.backend}${ttsBackend.voice_id ? ` / ${ttsBackend.voice_id}` : ''}`
                    : 'Not configured'}
                </span>
              </div>
            </SettingRow>
            <SettingRow label="Backend status" description="Requires Whisper, Deepgram, or another speech backend">
              <div className="flex items-center gap-2">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{
                    background: speechBackendAvailable === true ? 'var(--color-success)'
                      : speechBackendAvailable === false ? 'var(--color-text-tertiary)'
                      : 'var(--color-text-tertiary)',
                  }}
                />
                <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  {speechBackendAvailable === null ? 'Checking...'
                    : speechBackendAvailable ? 'Available'
                    : 'Not configured'}
                </span>
              </div>
            </SettingRow>
            {!speechBackendAvailable && speechBackendAvailable !== null && (
              <div className="text-xs mt-2 px-1" style={{ color: 'var(--color-text-tertiary)' }}>
                Set up a speech backend to use voice input.
                See the <a href="https://open-jarvis.github.io/OpenJarvis/user-guide/tools/" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--color-accent)' }}>documentation</a> for details.
              </div>
            )}
          </Section>

          {/* Data */}
          <Section title="Data">
            <SettingRow label="Conversations" description={`${conversations.length} stored locally`}>
              <div className="flex gap-2">
                <button
                  onClick={handleExport}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                  style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text-secondary)', border: '1px solid var(--color-border)' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--color-bg-tertiary)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--color-bg-secondary)')}
                >
                  <Download size={12} /> Export
                </button>
                <button
                  onClick={handleImport}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                  style={{ background: 'var(--color-bg-secondary)', color: 'var(--color-text-secondary)', border: '1px solid var(--color-border)' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--color-bg-tertiary)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--color-bg-secondary)')}
                >
                  <Upload size={12} /> Import
                </button>
              </div>
            </SettingRow>
            <SettingRow label="Clear all data" description="Permanently delete all conversations">
              <button
                onClick={handleClear}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                style={{
                  color: confirmClear ? 'white' : 'var(--color-error)',
                  background: confirmClear ? 'var(--color-error)' : 'transparent',
                  border: '1px solid var(--color-error)',
                }}
                onMouseEnter={(e) => { if (!confirmClear) e.currentTarget.style.background = 'rgba(220,38,38,0.1)'; }}
                onMouseLeave={(e) => { if (!confirmClear) e.currentTarget.style.background = 'transparent'; }}
              >
                <Trash2 size={12} /> {confirmClear ? 'Click again to confirm' : 'Clear'}
              </button>
            </SettingRow>
          </Section>

          {/* Updates */}
          <Section title="Updates">
            <SettingRow label="Auto-update" description="Check for new desktop builds automatically every 30 minutes">
              <button
                onClick={() => handleAutoUpdateToggle(!autoUpdateEnabled)}
                className="relative inline-flex h-5 w-9 items-center rounded-full transition-colors"
                style={{ background: autoUpdateEnabled ? 'var(--color-accent)' : 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)' }}
              >
                <span
                  className="inline-block h-3.5 w-3.5 rounded-full transition-transform"
                  style={{
                    background: 'white',
                    transform: autoUpdateEnabled ? 'translateX(18px)' : 'translateX(2px)',
                  }}
                />
              </button>
            </SettingRow>
            <SettingRow label="Check for updates" description="Manually check for a new version right now">
              <button
                onClick={handleCheckNow}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
                style={{ background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)', color: 'var(--color-text)', cursor: 'pointer' }}
                disabled={updateCheckState === 'checking'}
              >
                <RefreshCw size={12} className={updateCheckState === 'checking' ? 'animate-spin' : ''} />
                {updateCheckState === 'checking' && 'Checking...'}
                {updateCheckState === 'available' && 'Update available — see banner above'}
                {updateCheckState === 'latest' && 'Already up to date'}
                {updateCheckState === 'idle' && 'Check now'}
              </button>
            </SettingRow>
          </Section>

          {/* About */}
          <Section title="About">
            <div className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
              <p className="mb-2">
                <span className="font-semibold" style={{ color: 'var(--color-text)' }}>OpenJarvis</span> — Programming abstractions for on-device AI.
              </p>
              <p className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
                Part of Intelligence Per Watt, a research initiative at Stanford SAIL.
              </p>
              <div className="flex gap-3 mt-3 text-xs">
                <a
                  href="https://openjarvis.stanford.edu/"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'var(--color-accent)' }}
                >
                  Project site
                </a>
                <a
                  href="https://open-jarvis.github.io/OpenJarvis/"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'var(--color-accent)' }}
                >
                  Documentation
                </a>
              </div>
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}
