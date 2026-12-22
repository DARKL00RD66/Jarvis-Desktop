import {
  activateDesktopWindow,
  copyDesktopFile,
  createDesktopDirectory,
  deleteDesktopFile,
  deleteEmptyDesktopDirectory,
  desktopClickPointer,
  desktopMovePointer,
  desktopTypeText,
  getDesktopControlStatus,
  getDesktopWindows,
  getForegroundDesktopWindow,
  inspectDesktopWindow,
  isTauri,
  launchDesktopApplication,
  listDesktopDirectory,
  moveDesktopFile,
  readDesktopTextFile,
  startDesktopControl,
  stopDesktopControl,
  writeDesktopTextFile,
  apiFetch,
} from './api';

export interface DesktopActionRequest {
  session_id: string;
  request_id: string;
  action: string;
  parameters: Record<string, unknown>;
  summary: string;
  requires_confirmation: boolean;
  expires_at_ms: number;
}

export interface DesktopActionOutcome {
  approved: boolean;
  success: boolean;
  error?: string;
}

async function submitResult(
  request: DesktopActionRequest,
  response: {
    approved: boolean;
    success: boolean;
    result?: unknown;
    error?: string;
  },
): Promise<void> {
  const http = await apiFetch('/v1/desktop/actions/result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: request.session_id,
      request_id: request.request_id,
      ...response,
    }),
  });
  if (!http.ok) {
    if (http.status === 409) return;
    const body = await http.text().catch(() => '');
    throw new Error(body || `Could not return desktop action result (${http.status}).`);
  }
}

function asInteger(parameters: Record<string, unknown>, key: string): number {
  const value = parameters[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`Invalid desktop action parameter: ${key}.`);
  }
  return value;
}

function asString(parameters: Record<string, unknown>, key: string): string {
  const value = parameters[key];
  if (typeof value !== 'string') {
    throw new Error(`Invalid desktop action parameter: ${key}.`);
  }
  return value;
}

async function executeNativeAction(
  action: string,
  parameters: Record<string, unknown>,
  confirmed: boolean,
): Promise<unknown> {
  switch (action) {
    case 'list_windows':
      return getDesktopWindows();
    case 'foreground_window':
      return getForegroundDesktopWindow();
    case 'inspect_window':
      return inspectDesktopWindow(asInteger(parameters, 'window_handle'));
    case 'activate_window':
      return activateDesktopWindow(asInteger(parameters, 'window_handle'));
    case 'launch_application':
      return launchDesktopApplication(asString(parameters, 'identifier'), confirmed);
    case 'list_directory':
      return listDesktopDirectory(asString(parameters, 'path'));
    case 'read_text_file':
      return readDesktopTextFile(asString(parameters, 'path'));
    case 'create_directory':
      return createDesktopDirectory(asString(parameters, 'path'), confirmed);
    case 'write_text_file':
      return writeDesktopTextFile(
        asString(parameters, 'path'),
        asString(parameters, 'content'),
        parameters.overwrite === true,
        confirmed,
      );
    case 'copy_file':
      return copyDesktopFile(
        asString(parameters, 'source'),
        asString(parameters, 'destination'),
        confirmed,
      );
    case 'move_file':
      return moveDesktopFile(
        asString(parameters, 'source'),
        asString(parameters, 'destination'),
        confirmed,
      );
    case 'delete_file':
      return deleteDesktopFile(asString(parameters, 'path'), confirmed);
    case 'delete_empty_directory':
      return deleteEmptyDesktopDirectory(asString(parameters, 'path'), confirmed);
    case 'focus_element':
    case 'invoke_button': {
      if (!isTauri()) throw new Error('Desktop control is available only in the desktop app.');
      const { invoke } = await import('@tauri-apps/api/core');
      const command = action === 'focus_element'
        ? 'focus_desktop_element'
        : 'invoke_desktop_button';
      return invoke(command, {
        windowHandle: asInteger(parameters, 'window_handle'),
        elementIndex: asInteger(parameters, 'element_index'),
        expectedName: asString(parameters, 'expected_name'),
        expectedAutomationId: asString(parameters, 'expected_automation_id'),
        expectedControlType: asInteger(parameters, 'expected_control_type'),
      });
    }

    case 'set_edit_value': {
      if (!isTauri()) throw new Error('Desktop control is available only in the desktop app.');
      const { invoke } = await import('@tauri-apps/api/core');
      return invoke('set_desktop_edit_value', {
        windowHandle: asInteger(parameters, 'window_handle'),
        elementIndex: asInteger(parameters, 'element_index'),
        expectedName: asString(parameters, 'expected_name'),
        expectedAutomationId: asString(parameters, 'expected_automation_id'),
        expectedControlType: asInteger(parameters, 'expected_control_type'),
        value: asString(parameters, 'value'),
      });
    }
    case 'type_text':
      return desktopTypeText(
        asInteger(parameters, 'window_handle'),
        asString(parameters, 'text'),
        confirmed,
      );
    case 'move_pointer':
      return desktopMovePointer(
        asInteger(parameters, 'window_handle'),
        asInteger(parameters, 'x'),
        asInteger(parameters, 'y'),
        confirmed,
      );
    case 'click_pointer':
      return desktopClickPointer(
        asInteger(parameters, 'window_handle'),
        asInteger(parameters, 'x'),
        asInteger(parameters, 'y'),
        confirmed,
      );
    default:
      throw new Error(`Unsupported desktop action: ${action}.`);
  }
}

/**
 * Ask for approval when required, invoke only the fixed native allowlist, and
 * return the result to the exact chat session that requested the action.
 */
export async function handleDesktopActionRequest(
  request: DesktopActionRequest,
  signal?: AbortSignal,
): Promise<DesktopActionOutcome> {
  if (
    !/^[a-f0-9]{32}$/i.test(request.session_id)
    || !/^[a-f0-9]{32}$/i.test(request.request_id)
    || typeof request.action !== 'string'
    || request.action.length === 0
    || request.action.length > 80
    || !request.parameters
    || typeof request.parameters !== 'object'
    || Array.isArray(request.parameters)
    || typeof request.summary !== 'string'
    || typeof request.requires_confirmation !== 'boolean'
    || !Number.isSafeInteger(request.expires_at_ms)
  ) {
    throw new Error('Invalid native desktop action request.');
  }

  // Convert the server's wall-clock deadline once, then use a monotonic
  // browser clock so manual/system clock changes cannot extend the action.
  const remainingAtReceipt = Math.max(0, request.expires_at_ms - Date.now());
  const deadline = performance.now() + remainingAtReceipt;
  const isExpired = () => performance.now() >= deadline;
  const expiredMessage = 'The desktop action request expired before execution.';

  if (isExpired()) {
    await submitResult(request, {
      approved: false,
      success: false,
      error: expiredMessage,
    });
    return { approved: false, success: false, error: expiredMessage };
  }

  if (!isTauri()) {
    await submitResult(request, {
      approved: false,
      success: false,
      error: 'Native desktop actions are available only in the Jarvis desktop app.',
    });
    return { approved: false, success: false };
  }

  if (signal?.aborted) {
    await submitResult(request, {
      approved: false,
      success: false,
      error: 'Chat was cancelled.',
    });
    return { approved: false, success: false, error: 'Chat was cancelled.' };
  }

  // Enforce confirmation in the desktop client as well as the Python
  // policy layer. A malformed or stale server request must not downgrade a
  // sensitive native action to an unconfirmed operation.
  const confirmationRequiredActions = new Set([
    'inspect_window', 'activate_window', 'launch_application', 'read_text_file',
    'create_directory', 'write_text_file', 'copy_file', 'move_file',
    'delete_file', 'delete_empty_directory', 'focus_element', 'invoke_button',
    'set_edit_value', 'type_text', 'move_pointer', 'click_pointer',
  ]);
  const requiresConfirmation = request.requires_confirmation
    || confirmationRequiredActions.has(request.action);
  let approved = !requiresConfirmation;
  let expiryTimer: number | undefined;
  let stopPromise: Promise<void> | undefined;
  const stopNativeWork = (): Promise<void> => {
    if (!stopPromise) {
      stopPromise = stopDesktopControl().then((stillActive) => {
        if (stillActive) {
          throw new Error(
            'Desktop control remained active after the stop request.',
          );
        }
      });
    }
    return stopPromise;
  };
  const handleAbort = () => {
    void stopNativeWork().catch(() => undefined);
  };
  signal?.addEventListener('abort', handleAbort, { once: true });

  const rejectPendingAction = async (
    reason: string,
  ): Promise<DesktopActionOutcome> => {
    let finalReason = reason;
    try {
      await stopNativeWork();
    } catch (stopError) {
      const detail = stopError instanceof Error
        ? stopError.message
        : String(stopError);
      finalReason = `${reason} Native stop could not be confirmed: ${detail}`;
    }
    await submitResult(request, {
      approved,
      success: false,
      error: finalReason,
    });
    return { approved, success: false, error: finalReason };
  };

  try {
    if (signal?.aborted) {
      return await rejectPendingAction('Chat was cancelled.');
    }
    if (isExpired()) {
      return await rejectPendingAction(expiredMessage);
    }

    // Folder inventory is read-only, but its Rust command still requires an
    // armed action lease. Arming is visible in the desktop-control status.
    const needsArmedControl =
      requiresConfirmation || request.action === 'list_directory';
    if (needsArmedControl) {
      const alreadyArmed = await getDesktopControlStatus();
      if (signal?.aborted) {
        return await rejectPendingAction('Chat was cancelled.');
      }
      if (isExpired()) {
        return await rejectPendingAction(expiredMessage);
      }

      if (requiresConfirmation) {
        const armNotice = alreadyArmed
          ? ''
          : '\n\nDesktop control is currently off. Approval will arm it for this task.';
        approved = window.confirm(
          `Jarvis requests permission to perform this action:\n\n${request.summary}${armNotice}`,
        );
        if (!approved) {
          await submitResult(request, {
            approved: false,
            success: false,
            error: 'The user declined this action.',
          });
          return { approved: false, success: false };
        }
        if (signal?.aborted) {
          return await rejectPendingAction('Chat was cancelled.');
        }
        if (isExpired()) {
          return await rejectPendingAction(expiredMessage);
        }
      }

      if (!alreadyArmed) {
        const armed = await startDesktopControl();
        if (!armed) throw new Error('Desktop control could not be enabled.');
      }
    }

    if (signal?.aborted) {
      return await rejectPendingAction('Chat was cancelled.');
    }
    if (isExpired()) {
      return await rejectPendingAction(expiredMessage);
    }

    expiryTimer = window.setTimeout(
      handleAbort,
      Math.max(0, deadline - performance.now()),
    );
    const result = await executeNativeAction(
      request.action,
      request.parameters ?? {},
      approved,
    );
    if (expiryTimer !== undefined) {
      window.clearTimeout(expiryTimer);
      expiryTimer = undefined;
    }

    if (signal?.aborted) {
      return await rejectPendingAction('Chat was cancelled.');
    }
    if (isExpired()) {
      return await rejectPendingAction(expiredMessage);
    }

    await submitResult(request, { approved, success: true, result });
    return { approved, success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (signal?.aborted) {
      return await rejectPendingAction('Chat was cancelled.');
    }
    if (isExpired()) {
      return await rejectPendingAction(expiredMessage);
    }
    await submitResult(request, {
      approved,
      success: false,
      error: message.slice(0, 2048),
    });
    return { approved, success: false, error: message };
  } finally {
    if (expiryTimer !== undefined) {
      window.clearTimeout(expiryTimer);
    }
    signal?.removeEventListener('abort', handleAbort);
  }
}