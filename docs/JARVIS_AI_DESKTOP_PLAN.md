# Jarvis AI Desktop — implementation plan

This fork is being developed as **Jarvis AI**, a Windows desktop assistant.
The upstream OpenJarvis project remains unchanged.

## Product decisions

- Windows 10 x64 is the initial target.
- The app starts with Windows and can remain in the system tray when its
  conversation window is closed.
- The compact widget is contextual: show it for conversations and relevant
  proactive notices, otherwise keep it hidden.
- Voice input supports push-to-talk and an optional wake-word mode.
- Jarvis speaks proactively for events it judges important, but ordinary
  information should remain quiet/visual.
- The default language is Brazilian Portuguese; additional languages can be
  added later.
- Voice direction: calm, polished, articulate British-assistant style inspired
  by the fictional J.A.R.V.I.S. character. Do not clone or imitate the actor's
  exact voice.
- Prefer Rust for always-on desktop services and Windows integration. Keep
  Python only where an existing AI integration materially benefits from it,
  until a tested Rust replacement exists.

## Resource principles

1. No tight polling loops. Prefer Windows event subscriptions and timers.
2. Keep the tray process idle when there is no work.
3. Load speech recognition and synthesis only when needed.
4. Use remote inference (NVIDIA API) for language-model work; never require a
   local GPU for the initial setup.
5. Measure idle and active RAM/CPU before claiming an optimization.
6. Do not silently launch heavyweight local models on this 16 GB, CPU-only PC.

## Architecture phases

### Phase 1 — desktop foundation
- [x] Add a platform-neutral Rust policy crate.
- [x] Define listening modes, preferences, event priorities, feedback, and
      notification deduplication.
- [x] Keep the main window in the tray when closed; support hidden autostart launches.
- [x] Enable start-on-login after first-run consent and expose an on/off control in Settings.
- [x] Add a Windows floating widget with the supplied Jarvix core artwork, lazy WebView2 creation, tray access, and Ctrl+Shift+Space toggle.
- [x] Show the floating widget when a new conversation starts from the main chat.
- [x] Hide the Windows widget after two minutes without interaction; preserve drafts and active responses.
- [x] Stop microphone capture, transcription requests, and audio playback whenever the widget is hidden by native window controls, tray, or shortcut.
- [x] Keep the widget visible during long main-window responses through a 30-second activity signal.
- [x] Add a Rust notification intake pipeline with confidence thresholds, 15-minute deduplication, native desktop alerts, and widget presentation for important events.
- [x] Subscribe to future Windows System/Application warnings and errors with the native Event Log push API; filter to known storage, DNS/network and application-failure event IDs.
- [ ] Add additional Windows event providers only after validating their event IDs and false-positive behavior.
- [x] Add Settings controls for enabling proactive notifications and adjusting the minimum confidence threshold; persist them in the app configuration folder.
- [x] Add widget feedback buttons (useful, unnecessary, too frequent) that adjust and persist the confidence threshold.
- [ ] Add more detailed notification history and feedback review controls.

### Phase 2 — voice and NVIDIA
- [ ] Add NVIDIA API provider with API key stored outside source control.
- [ ] Add speech-to-text and text-to-speech adapters with lazy initialization.
- [ ] Add a wake-word option that can be disabled at any time.
- [x] Connect the widget to existing speech-to-text and text-to-speech endpoints: push-to-talk fills the message draft for review; speech playback is manual or follows the saved auto-play preference.
- [ ] Add microphone permission and visible listening indicator.

### Phase 3 — Windows operator
- [ ] Add read-only system diagnostics and event subscriptions.
- [ ] Add screenshot/vision workflow with explicit user initiation.
- [ ] Add mouse/keyboard automation behind scoped permissions.
- [ ] Require confirmation for destructive, financial, security, and
      administrator-level actions.
- [ ] Keep a visible action log and a global pause/stop control.

### Phase 4 — memory and autonomy
- [ ] Store user feedback and notification preferences locally.
- [ ] Add schedules and reminders.
- [ ] Add bounded task plans, timeouts, and cancellation.
- [ ] Run tasks in a restricted workspace; request approval before changing
      important system settings or publishing code.

## Current implementation boundary

The Rust crate added in this branch is a deterministic policy layer only.
It does not yet capture the screen, listen to the microphone, speak, click,
type, monitor Windows, or call NVIDIA. Those integrations will be added and
tested in separate steps.


## Adaptive model selection

- Simple conversation and quick tasks use the ordered quick-fallback list (A).
- Programming, development, and high-complexity tasks use the ordered
  quality-fallback list first (B), then may downgrade to the quick list.
- Fallback is limited to explicitly configured NVIDIA NIM model IDs. Add only
  NVIDIA Build Free Endpoint IDs unless paid inference is separately approved.
- A stream can fail over only before any chunk has been delivered. After that,
  the error is surfaced instead of replaying a partial answer or tool call.
- Authentication failures do not trigger model switching.

- [x] Add a Settings editor for NVIDIA NIM quick and quality fallback lists.
