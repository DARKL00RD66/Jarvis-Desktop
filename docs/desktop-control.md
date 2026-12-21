# Jarvis desktop control

## Product decision

Jarvis operates in the user's existing, interactive Windows desktop session. It does not create a second desktop, log in as another Windows user, or expose a remote-control server. Concurrent operation while the user independently controls the same mouse, keyboard, or foreground window is explicitly deferred beyond version 1.0.

## Architecture

The native desktop-control layer belongs in the Tauri/Rust process and is Windows-first:

1. **Observe** — enumerate visible windows and inspect a selected window on demand. Do not poll or retain screen contents in the background.
2. **Understand** — use Windows UI Automation (UIA) to inspect accessible controls, names, identifiers, roles, and supported control patterns. Inspection is bounded. Before focusing or invoking a control, the native layer revalidates the selected window and control identity. Only visible, enabled, non-password controls may be focused; only standard Button controls may be invoked by the current implementation.
3. **Act** — prefer UIA control patterns over simulated input. The current input layer supports confirmed plain-text typing (up to 1,000 characters, no control characters/newlines/tabs), pointer movement, and a single left click. Pointer coordinates are bounded by the virtual desktop across all monitors. Typing captures the foreground window at operation start and checks that it remains foreground between small Unicode batches. Input runs through a FIFO native action queue with generation-based cancellation.
4. **Files and apps** — expose narrow native commands for launching a PATH-resolved executable or an absolute local `.exe`, and for scoped local file operations. No command shell, caller-supplied arguments, network paths, recursive deletion, or unrestricted path traversal is permitted. Mutations require explicit approval.
5. **Orchestration** — the configured agent receives one typed `desktop_action` tool. It plans one bounded operation at a time, waits for the native result, and then continues or revises its plan. The tool validates the operation name, exact parameter allowlist, parameter types, and size limits before requesting execution.

## Python ↔ React ↔ Rust action bridge

The bridge is enabled only when the Windows server is started by the Tauri desktop host through `JARVIS_DESKTOP_BRIDGE_ENABLED=1`.

- For each streaming chat turn, the Python server creates a short-lived, random session ID. Each pending native operation gets a separate one-time request ID.
- The agent's tool sends a typed request to a bounded per-session queue. The request is forwarded to React as the named SSE event `desktop_action_request`; it is not inferred from ordinary tool telemetry.
- React dispatches only the fixed allowlist of native Tauri commands. It never accepts shell text or arbitrary command names from the model.
- The user must approve operations that change the desktop, type, click, launch applications, create/move/copy/write/delete files, inspect window contents, or read local file contents into the active AI conversation. The confirmation shows a summary and previews supplied text where applicable. Copy confirmations explicitly warn that an existing destination will be replaced.
- A bounded folder listing is read-only inventory and does not require a separate approval. React arms the visible desktop-control session before the Rust listing command runs.
- React returns the result to `POST /v1/desktop/actions/result`. Python accepts it only for the matching live session and pending request, and only once. It then returns the result to the agent's tool loop.
- Requests and responses are size-bounded. Each session can have at most four pending operations. Every action has a 120-second deadline; React refuses expired requests, and Python rejects responses after the monotonic deadline. An ended chat closes the session and releases any waiting tool.
- Chat cancellation, request expiry, and the native stop control invalidate queued native work and block new work until re-armed. An OS call already in progress can stop only at its native cancellation checkpoints.
- React converts the server deadline to a monotonic browser countdown, promptly rejects requests delivered to an already-cancelled chat, and reports a native-stop failure instead of silently treating it as stopped.
- The tool execution context is propagated through the orchestrator's worker pool and the shared tool worker pool. Any model turn containing a native desktop action is serialized in the original tool-call order; other independent tools may still run in parallel.
- The result is reported to the agent only after the native command returns. An exception, rejection, expired session, or failed command must not be reported as success.

## Shared-desktop coordination

Version 1.0 uses the current interactive desktop and can take foreground focus or use the shared input devices. The following capability is deferred: the user continuing to operate the computer independently while Jarvis automates other applications in parallel. Do not imply that the current build can safely avoid conflicts with the user's manual mouse and keyboard input.

Keep a visible desktop-control status and immediate stop control. Never capture or retain screen contents in the background. If an application does not expose enough UIA information, report that limitation rather than pretending the requested action succeeded.

## Implementation order

- [x] Native window inventory and foreground-window metadata.
- [ ] On-demand screenshot capture.
- [x] Read-only UI Automation inspection of a bounded foreground-window subtree.
- [x] Safe UI Automation focus operation with stale-target validation.
- [x] Confirmed UI Automation Invoke for identified standard buttons only, with stale-target validation.
- [ ] UI Automation set value, select and expand/collapse patterns, each with risk classification and confirmation.
- [x] Confirmed plain-text keyboard input, pointer movement and single-click input, with a cancellable queue.
- [x] Explicit desktop-control session gate with visible armed/stopped state and a stop command in Settings and the widget.
- [x] FIFO native desktop-action queue with status and generation-based cancellation for queued work.
- [x] Confirmed switching/restoring an existing visible desktop window through the native action queue.
- [x] Confirmed application launching by PATH-resolved executable name or absolute local `.exe` path, without shell execution or caller-supplied arguments.
- [x] Scoped file operations with bounded reads/listing, path validation, symlink checks, explicit approval for mutations, and no recursive directory operations.
- [x] Python ↔ React ↔ Rust typed request/response bridge — automated cross-layer tests and Windows CI passed.
- [x] Automated multi-application workflow regression coverage — fake desktop session; not a substitute for live Windows testing.
- [ ] Broader end-to-end multi-application task workflows and task-level planning.
- [ ] Windows 10 runtime validation.

## Platform constraints

Windows UI Automation is the primary interaction interface. Some applications (especially games, protected surfaces, elevated windows, remote/streamed content and custom-rendered interfaces) may expose little or no UIA metadata. The application must surface this limitation. The first release targets the user's current Windows desktop session.
