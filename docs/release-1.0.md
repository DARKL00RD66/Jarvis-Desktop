# Jarvis Desktop 1.0 — release plan

## Release objective

Ship a dependable Windows desktop assistant that can converse, accept voice input, and carry out explicitly requested, bounded actions in the user's existing Windows session. Version 1.0 is a usable first release, not a claim that every Windows application can be automated.

## Included in 1.0

- Desktop application startup, local AI service lifecycle, chat and model selection.
- Voice capture and wake-word monitoring, with clear enable/disable and pause behavior.
- Native Windows window inventory and on-demand UI Automation inspection.
- Confirmed, narrowly scoped UI Automation actions supported by the target control.
- Confirmed keyboard and pointer actions with bounds, focus checks and an immediate stop control.
- Confirmed application launching without shell command construction or caller-supplied arguments.
- Scoped local file and folder operations with path validation, size limits and no recursive deletion.
- A typed, auditable path from the AI planner to native desktop actions, with visible pending/running/completed/failed states.
- Clear failure reporting when an application does not expose the controls needed for safe automation.
- Installation/build validation, security review, and Windows 10 end-to-end testing.

## Explicitly deferred

- Running desktop automation independently while the user simultaneously operates the same mouse, keyboard or foreground window. This is a later milestone; 1.0 actions may require foreground focus and must not pretend otherwise.
- Unattended background screen observation or continuous screen recording.
- Arbitrary shell/PowerShell execution, privilege elevation, hidden remote access, or unrestricted recursive file operations.
- Universal automation of games, protected windows, elevated applications, or custom-rendered interfaces that do not expose usable Windows UI Automation metadata.
- Automatic approval of destructive or externally visible actions.

## Release gates

### Gate A — native capability
- [x] Window inventory and foreground-window metadata.
- [x] Bounded UI Automation inspection.
- [x] Confirmed focus and standard-button invocation.
- [x] Confirmed keyboard and pointer primitives with cancellation checks.
- [x] Confirmed window activation and shell-free executable launching.
- [x] Scoped file operations with path and symlink validation.
- [ ] Complete typed AI-to-native request/response bridge.
- [ ] Risk classification and explicit approval flow for every mutating/high-impact action.
- [ ] Consistent cancellation, timeout, disconnect and stale-request handling.

### Gate B — integration and reliability
- [ ] Automated tests for the native-action bridge and its security boundaries.
- [ ] End-to-end agent workflow tests covering success, rejection, failure and cancellation.
- [ ] Visible activity/status feedback in the main UI and widget.
- [ ] No false success reports when Windows rejects an operation.
- [ ] Repeated start/stop, server restart and application restart tests.

### Gate C — target-machine validation
- [ ] Build and package the Windows desktop application from a clean checkout.
- [ ] Install and launch on the target Windows 10 machine.
- [ ] Verify microphone and wake-word lifecycle on the actual audio device.
- [ ] Verify app launch, window selection, UIA inspection, input and file operations.
- [ ] Verify stop behavior and confirmation prompts during real tasks.
- [ ] Record known compatibility limitations and resolve release-blocking defects.

### Gate D — release
- [ ] Review permissions, data handling, logs and screen-capture behavior.
- [ ] Verify installer metadata, version, icons and clean upgrade/uninstall behavior.
- [ ] Run the complete CI suite on the exact release commit.
- [ ] Publish release notes and a reproducible Windows installer.
- [ ] Tag 1.0.0 only after Gates A–D pass.

## Current status

The native Windows foundation is implemented and its latest recorded Windows CI run passed. A typed Python/React/Tauri bridge and automated tests have been added for validation; the bridge is not considered complete until its CI checks pass. Multi-application task workflows and Windows 10 runtime validation remain outstanding. The overall project estimate remains 43%; that estimate is not a release-readiness score.

## Working rule

Do not mark a gate complete based only on code being present or CI compiling it. Require the relevant automated test or real Windows 10 validation, and distinguish those results in release notes.
