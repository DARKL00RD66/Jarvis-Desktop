import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const desktop = vi.hoisted(() => ({
  activateDesktopWindow: vi.fn(),
  copyDesktopFile: vi.fn(),
  createDesktopDirectory: vi.fn(),
  deleteDesktopFile: vi.fn(),
  deleteEmptyDesktopDirectory: vi.fn(),
  desktopClickPointer: vi.fn(),
  desktopMovePointer: vi.fn(),
  desktopTypeText: vi.fn(),
  getDesktopControlStatus: vi.fn(),
  getDesktopWindows: vi.fn(),
  getForegroundDesktopWindow: vi.fn(),
  inspectDesktopWindow: vi.fn(),
  isTauri: vi.fn(),
  launchDesktopApplication: vi.fn(),
  listDesktopDirectory: vi.fn(),
  moveDesktopFile: vi.fn(),
  readDesktopTextFile: vi.fn(),
  startDesktopControl: vi.fn(),
  stopDesktopControl: vi.fn(),
  writeDesktopTextFile: vi.fn(),
  apiFetch: vi.fn(),
}));

vi.mock('./api', () => desktop);

import { handleDesktopActionRequest } from './desktop-action-bridge';

function request() {
  return {
    session_id: 'a'.repeat(32),
    request_id: 'b'.repeat(32),
    action: 'launch_application',
    parameters: { identifier: 'notepad' },
    summary: 'Launch application notepad',
    requires_confirmation: true,
    expires_at_ms: Date.now() + 60_000,
  };
}

function submittedBody(): Record<string, unknown> {
  const calls = desktop.apiFetch.mock.calls;
  const init = calls[calls.length - 1]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  desktop.isTauri.mockReturnValue(true);
  desktop.getDesktopControlStatus.mockResolvedValue(false);
  desktop.startDesktopControl.mockResolvedValue(true);
  desktop.launchDesktopApplication.mockResolvedValue({ launched: true });
  desktop.apiFetch.mockResolvedValue(new Response('', { status: 200 }));
  vi.stubGlobal('window', {
    confirm: vi.fn(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('native desktop action approval', () => {
  it('does not arm desktop control or execute an action after the user declines', async () => {
    vi.mocked(window.confirm).mockReturnValue(false);

    const outcome = await handleDesktopActionRequest(request());

    expect(outcome).toEqual({ approved: false, success: false });
    expect(desktop.startDesktopControl).not.toHaveBeenCalled();
    expect(desktop.launchDesktopApplication).not.toHaveBeenCalled();
    expect(submittedBody()).toMatchObject({
      approved: false,
      success: false,
      error: 'The user declined this action.',
    });
  });

  it('does not trust a server request that omits confirmation for a sensitive action', async () => {
    vi.mocked(window.confirm).mockReturnValue(true);
    const untrustedRequest = { ...request(), requires_confirmation: false };

    const outcome = await handleDesktopActionRequest(untrustedRequest);

    expect(outcome).toEqual({ approved: true, success: true });
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Launch application notepad'),
    );
    expect(desktop.launchDesktopApplication).toHaveBeenCalledWith('notepad', true);
  });

  it('requires approval before arming and executing a native action', async () => {
    vi.mocked(window.confirm).mockReturnValue(true);

    const outcome = await handleDesktopActionRequest(request());

    expect(outcome).toEqual({ approved: true, success: true });
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Launch application notepad'),
    );
    expect(desktop.startDesktopControl).toHaveBeenCalledOnce();
    expect(desktop.launchDesktopApplication).toHaveBeenCalledWith('notepad', true);
    expect(submittedBody()).toMatchObject({
      approved: true,
      success: true,
      result: { launched: true },
    });
  });

  it('stops before execution if the chat is cancelled while awaiting approval', async () => {
    const controller = new AbortController();
    vi.mocked(window.confirm).mockImplementation(() => {
      controller.abort();
      return true;
    });
    desktop.stopDesktopControl.mockResolvedValue(undefined);

    const outcome = await handleDesktopActionRequest(request(), controller.signal);

    expect(outcome).toMatchObject({ approved: true, success: false });
    expect(desktop.launchDesktopApplication).not.toHaveBeenCalled();
    expect(desktop.stopDesktopControl).toHaveBeenCalledOnce();
    expect(submittedBody()).toMatchObject({ success: false, error: 'Chat was cancelled.' });
  });
});
