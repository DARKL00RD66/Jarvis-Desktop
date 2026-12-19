import { useEffect, useState, useCallback, useRef } from 'react';
import { Routes, Route } from 'react-router';
import { Layout } from './components/Layout';
import { ChatPage } from './pages/ChatPage';
import { DashboardPage } from './pages/DashboardPage';
import { SettingsPage } from './pages/SettingsPage';
import { GetStartedPage } from './pages/GetStartedPage';
import { AgentsPage } from './pages/AgentsPage';
import { DataSourcesPage } from './pages/DataSourcesPage';
import { LogsPage } from './pages/LogsPage';
import { CommandPalette } from './components/CommandPalette';
import { SetupScreen } from './components/SetupScreen';
import { Toaster } from './components/ui/sonner';
import { useAppStore } from './lib/store';
import {
  fetchModels,
  fetchServerInfo,
  fetchSavings,
  submitSavings,
  submitNotificationFeedback,
  isTauri,
} from './lib/api';
import { OptInModal } from './components/OptInModal';
import { UpdateChecker } from './components/Desktop/UpdateChecker';
import { track, hashId } from './lib/analytics';
import { offerAnalyticsChoice } from './lib/analytics-invitation';

const NOTIFICATION_FEEDBACK_STORAGE_KEY = 'jarvis-ai-notification-feedback';
const WAKE_WORD_COMMAND_STORAGE_KEY = 'jarvis-ai-wake-word-command';

export default function App() {
  const [setupDone, setSetupDone] = useState(!isTauri());
  const handleSetupReady = useCallback(() => {
    setSetupDone(true);
    // Only fire once per install — guard against setup screen re-appearing
    // on reinstalls or dev reloads.
    if (!localStorage.getItem('oj-setup-completed')) {
      localStorage.setItem('oj-setup-completed', '1');
      track('setup_completed', { preset: 'default' });
    }
  }, []);
  const prevModelRef = useRef<string>('');
  const setModels = useAppStore((s) => s.setModels);
  const setModelsLoading = useAppStore((s) => s.setModelsLoading);
  const selectedModel = useAppStore((s) => s.selectedModel);
  const setServerInfo = useAppStore((s) => s.setServerInfo);
  const setSavings = useAppStore((s) => s.setSavings);
  const settings = useAppStore((s) => s.settings);
  const commandPaletteOpen = useAppStore((s) => s.commandPaletteOpen);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const optInEnabled = useAppStore((s) => s.optInEnabled);
  const optInDisplayName = useAppStore((s) => s.optInDisplayName);
  const optInEmail = useAppStore((s) => s.optInEmail);
  const optInAnonId = useAppStore((s) => s.optInAnonId);
  const optInModalSeen = useAppStore((s) => s.optInModalSeen);
  const optInModalOpen = useAppStore((s) => s.optInModalOpen);
  const setOptInModalOpen = useAppStore((s) => s.setOptInModalOpen);
  const markOptInModalSeen = useAppStore((s) => s.markOptInModalSeen);
  const savings = useAppStore((s) => s.savings);

  // The compact widget stores feedback in shared WebView localStorage.
  // The main app forwards it to Rust, which tunes and persists the confidence
  // threshold. Removing the key before awaiting prevents duplicate ratings.
  useEffect(() => {
    if (!isTauri()) return;
    let mounted = true;

    const processFeedback = (raw: string | null) => {
      if (!raw) return;
      let payload: { feedback?: string; eventKey?: string; submittedAt?: number };
      try {
        payload = JSON.parse(raw);
      } catch {
        try { localStorage.removeItem(NOTIFICATION_FEEDBACK_STORAGE_KEY); } catch {}
        return;
      }
      if (!payload.feedback || !payload.submittedAt ||
          Date.now() - payload.submittedAt > 5 * 60_000) {
        try { localStorage.removeItem(NOTIFICATION_FEEDBACK_STORAGE_KEY); } catch {}
        return;
      }
      try { localStorage.removeItem(NOTIFICATION_FEEDBACK_STORAGE_KEY); } catch {}
      void submitNotificationFeedback(
        payload.feedback as 'useful' | 'unnecessary' | 'too_frequent' | 'should_have_been_reported',
      ).then((threshold) => {
        if (!mounted) return;
        useAppStore.getState().addLogEntry({
          timestamp: Date.now(),
          level: 'info',
          category: 'server',
          message: `Notification feedback saved; confidence threshold is now ${threshold}%.`,
        });
      }).catch((error) => {
        if (!mounted) return;
        useAppStore.getState().addLogEntry({
          timestamp: Date.now(),
          level: 'warn',
          category: 'server',
          message: `Could not save notification feedback: ${error instanceof Error ? error.message : String(error)}`,
        });
      });
    };

    let wakeCommandQueue = Promise.resolve();
    const processWakeWordCommand = (raw: string | null) => {
      if (!raw) return;
      let payload: { action?: string; issuedAt?: number };
      try {
        payload = JSON.parse(raw);
      } catch {
        try { localStorage.removeItem(WAKE_WORD_COMMAND_STORAGE_KEY); } catch {}
        return;
      }
      try { localStorage.removeItem(WAKE_WORD_COMMAND_STORAGE_KEY); } catch {}
      if (!payload.issuedAt || Date.now() - payload.issuedAt > 15_000) return;
      if (payload.action !== 'pause' && payload.action !== 'resume') return;

      const command = payload.action === 'pause'
        ? 'pause_wake_word_monitor'
        : 'resume_wake_word_monitor';
      wakeCommandQueue = wakeCommandQueue.then(async () => {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke(command);
      }).catch((error) => {
        useAppStore.getState().addLogEntry({
          timestamp: Date.now(),
          level: 'warn',
          category: 'server',
          message: `Could not update wake-word listener: ${error instanceof Error ? error.message : String(error)}`,
        });
      });
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === NOTIFICATION_FEEDBACK_STORAGE_KEY) {
        processFeedback(event.newValue);
      } else if (event.key === WAKE_WORD_COMMAND_STORAGE_KEY) {
        processWakeWordCommand(event.newValue);
      }
    };

    window.addEventListener('storage', handleStorage);
    try {
      processFeedback(localStorage.getItem(NOTIFICATION_FEEDBACK_STORAGE_KEY));
      processWakeWordCommand(localStorage.getItem(WAKE_WORD_COMMAND_STORAGE_KEY));
    } catch {
      // Storage may be unavailable in restricted WebView environments.
    }

    return () => {
      mounted = false;
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // Apply theme class to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'light');
    if (settings.theme === 'dark') root.classList.add('dark');
    else if (settings.theme === 'light') root.classList.add('light');
  }, [settings.theme]);

  // Sync overlay conversations into the main app
  const importOverlay = useAppStore((s) => s.importOverlayConversation);
  useEffect(() => {
    if (!isTauri()) return;
    importOverlay();
    const interval = setInterval(importOverlay, 5000);
    return () => clearInterval(interval);
  }, [importOverlay]);

  // Wait for desktop setup so a startup request cannot clear the models
  // SetupScreen loaded before handing off to chat.
  useEffect(() => {
    if (!setupDone) return;
    let cancelled = false;
    setModelsLoading(true);
    fetchModels()
      .then((m) => {
        if (!cancelled) setModels(m);
      })
      // Preserve models already loaded by setup if this refresh fails.
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setModelsLoading(false);
      });
    return () => { cancelled = true; };
  }, [setupDone, setModels, setModelsLoading]);

  // Fetch server info
  useEffect(() => {
    if (!setupDone) return;
    fetchServerInfo().then(setServerInfo).catch(() => {});
  }, [setupDone, setServerInfo]);

  // Poll savings and optionally share to Supabase
  useEffect(() => {
    const refresh = () =>
      fetchSavings()
        .then((data) => {
          setSavings(data);
          if (optInEnabled && optInDisplayName && data) {
            const claudeEntry = data.per_provider.find(
              (p) => p.provider === 'claude-fable-5',
            );
            const dollarSavings = claudeEntry ? claudeEntry.total_cost : 0;
            const energySaved = data.per_provider.reduce(
              (sum, p) => sum + (p.energy_wh || 0),
              0,
            );
            const flopsSaved = data.per_provider.reduce(
              (sum, p) => sum + (p.flops || 0),
              0,
            );
            submitSavings({
              anon_id: optInAnonId,
              display_name: optInDisplayName,
              email: optInEmail,
              total_calls: data.total_calls,
              total_tokens: data.total_tokens,
              dollar_savings: dollarSavings,
              energy_wh_saved: energySaved,
              flops_saved: flopsSaved,
              token_counting_version: data.token_counting_version ?? 1,
            });
          }
        })
        .catch(() => {});
    refresh();
    const interval = setInterval(refresh, 30000);
    return () => clearInterval(interval);
  }, [optInEnabled, optInDisplayName, optInEmail, optInAnonId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Wait for desktop setup before fetching identity or marking the dialog seen.
  useEffect(() => offerAnalyticsChoice({
    ready: setupDone,
    sharingModalSeen: optInModalSeen,
    open: () => setOptInModalOpen(true),
    markSharingModalSeen: markOptInModalSeen,
  }), [setupDone, optInModalSeen, setOptInModalOpen, markOptInModalSeen]);

  // Fire model_changed when the user switches models. First mount is
  // not a "change" — only emit when both prev and current are real and
  // differ.
  useEffect(() => {
    const prev = prevModelRef.current;
    const curr = selectedModel || '';
    prevModelRef.current = curr;
    if (!prev || !curr || prev === curr) return;
    void (async () => {
      const [fromHash, toHash] = await Promise.all([
        hashId(prev),
        hashId(curr),
      ]);
      track('model_changed', {
        from_model_hash: fromHash,
        to_model_hash: toHash,
      });
    })();
  }, [selectedModel]);

  // app_opened — one-shot per app launch, fires after analytics has had
  // a chance to initialize. platform + version are super-properties
  // registered in analytics.ts initAnalytics, so no per-call props needed.
  useEffect(() => {
    const t = setTimeout(() => {
      track('app_opened', {});
    }, 500);
    return () => clearTimeout(t);
  }, []);

  const toggleSystemPanel = useAppStore((s) => s.toggleSystemPanel);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'i') {
        e.preventDefault();
        toggleSystemPanel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen, toggleSystemPanel]);


  if (!setupDone) {
    return <SetupScreen onReady={handleSetupReady} />;
  }

  return (
    <>
      <UpdateChecker />
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<ChatPage />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="get-started" element={<GetStartedPage />} />
          <Route path="data-sources" element={<DataSourcesPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="logs" element={<LogsPage />} />
        </Route>
      </Routes>
      <Toaster position="bottom-right" />
      {commandPaletteOpen && <CommandPalette />}
      {optInModalOpen && (
        <OptInModal onClose={() => setOptInModalOpen(false)} />
      )}
    </>
  );
}
