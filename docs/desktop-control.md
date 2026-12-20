# Jarvis desktop control

## Product decision

Jarvis operates in the user's existing, interactive Windows desktop session. It does not create a second desktop, log in as another Windows user, or expose a remote-control server. The user and Jarvis share the same visible desktop, windows, focus, keyboard and pointer.

## Architecture

The native desktop-control layer belongs in the Tauri/Rust process and is Windows-first:

1. **Observe** — capture the active display/window and enumerate visible windows. Keep capture on demand rather than polling continuously to limit CPU, memory and privacy exposure.
2. **Understand** — use Windows UI Automation (UIA) to inspect accessible controls, names, roles, values and supported control patterns. Inspection is on demand and caps traversal depth and element count. An explicitly confirmed focus operation may move keyboard focus to a visible, enabled, non-password control after revalidating its identity. A separately confirmed activation may invoke only a standard Button control; both focus and activation require the explicit desktop-control session to be armed, run through a FIFO native queue, and revalidate identity. Stopping cancels queued operations and blocks new ones; a Windows UIA call already in progress may finish and refuses disabled, offscreen or password controls. The UI warns that activation can submit, send, delete, purchase or change data. Use screenshots/vision only when UIA cannot expose enough context.
3. **Act** — prefer UIA control patterns (invoke, set value, select, expand/collapse) over simulated input. Use native keyboard/pointer input only when necessary, with explicit bounds and a cancellable action queue. The first Windows input layer now supports confirmed plain-text typing (up to 1,000 characters, no control characters/newlines/tabs), pointer movement and a single left click. Pointer movement and a single left click can target any point on the full virtual desktop, including the taskbar, Start menu, desktop and any application window; coordinates are bounded only by the virtual desktop across all monitors. Text input captures whichever window is foreground when that typing operation begins, then rechecks it between small Unicode batches and cancels the remaining text if focus changes. Input runs in the same FIFO queue. Every input command requires an explicit `confirmed` flag, and clicking never generates a double-click or keyboard shortcut.
4. **Files and apps** — provide narrow native commands for opening an application and listing/reading/writing/moving files. Validate paths and keep destructive operations behind a confirmation step. Window switching is implemented: Jarvis can restore and activate a currently visible top-level window in the same interactive session, after explicit confirmation and through the cancellable queue. Application launching is implemented for executable names resolved only through absolute Windows PATH directories, or an absolute local .exe path. It uses the native process API directly, passes no command-line arguments, does not invoke cmd.exe, PowerShell or a shell, rejects network paths, and requires explicit confirmation plus an active desktop-control session. Scoped file operations are implemented in Settings with explicit local paths, bounded text/list sizes, confirmation for mutations, and no recursive directory operations.
5. **Orchestration** — the AI converts the user's request into a plan of typed actions. Rust validates every action, reports progress, and supports a global stop command.

## Shared-desktop coordination

- Show a visible "Jarvis is controlling the desktop" state while actions are running.
- Provide an immediate stop control.
- Avoid taking focus or sending input while the user is actively interacting, unless the user explicitly started an action that requires it.
- Re-check the target window/control immediately before acting; do not rely on stale screen coordinates.
- Ask before deleting/overwriting files, submitting forms, sending messages, making purchases, changing security settings, or running elevated commands.
- Do not capture or retain screen contents in the background. Capture only for an active user request and keep temporary frames in memory.

## Implementation order

- [x] Native window inventory and active-window metadata.
- [ ] On-demand screenshot capture.
- [x] Read-only UI Automation inspection of a bounded foreground-window subtree.
- [x] Safe UI Automation focus operation with stale-target validation.
- [x] Confirmed UI Automation Invoke for identified standard buttons only, with stale-target validation and a per-action warning/confirmation.
- [ ] UI Automation set value, select and expand/collapse patterns, each with risk classification and confirmation.\n- [x] Confirmed plain-text keyboard input, pointer movement and single-click input bound to the foreground window captured at operation start, plus desktop-wide pointer movement and single-click input bounded by the virtual desktop, with queue cancellation.
- [x] Explicit desktop-control session gate with visible armed/stopped state and a stop command in Settings and the widget.
- [x] FIFO native desktop-action queue with status, serialized execution, stop-generation cancellation for queued work, and a persistent widget start/stop indicator. An OS/UIA call already in progress cannot be forcibly terminated.
- [x] Confirmed switching/restoring an existing visible desktop window through the native action queue.\n- [x] Confirmed application launching by PATH-resolved executable name or absolute local .exe path, without shell execution or caller-supplied arguments.
- [x] Scoped file operations: list up to 500 entries, read/write UTF-8 text up to 1 MiB, create folders, copy/move individual files, delete individual files and empty folders. Absolute local paths only; network/device paths, parent traversal, symlink destinations and recursive directory operations are rejected. Mutations require confirmation.
- [ ] Vision fallback for controls that do not expose UIA metadata.

## Platform constraints

Windows UI Automation is the primary interaction interface. Some applications (especially games, protected surfaces, elevated windows, remote/streamed content and custom-rendered interfaces) may expose little or no UIA metadata. The fallback must report this limitation rather than pretending an action succeeded. The first implementation targets the user's current Windows desktop session.
