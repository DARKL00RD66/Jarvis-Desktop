//! Explicit, bounded keyboard and pointer input for the shared Windows desktop.
use crate::desktop_control::ActionLease;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_TYPE, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEINPUT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetSystemMetrics, SetCursorPos, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

const MAX_TEXT_CHARS: usize = 1000;
const TEXT_BATCH_UNITS: usize = 48;

fn require_confirmation(confirmed: bool) -> Result<(), String> {
    if confirmed {
        Ok(())
    } else {
        Err("This desktop input requires explicit user confirmation.".into())
    }
}

fn validate_screen_point(x: i32, y: i32) -> Result<(), String> {
    let left = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
    let top = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
    let width = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
    if width <= 0 || height <= 0 || x < left || y < top || x >= left + width || y >= top + height {
        return Err("Pointer coordinates are outside the current virtual desktop.".into());
    }
    Ok(())
}

pub fn move_pointer(x: i32, y: i32, confirmed: bool, action: &ActionLease) -> Result<(), String> {
    require_confirmation(confirmed)?;
    validate_screen_point(x, y)?;
    action.ensure_active()?;
    unsafe { SetCursorPos(x, y) }
        .map_err(|error| format!("Windows could not move the pointer: {error}"))
}

pub fn click_pointer(x: i32, y: i32, confirmed: bool, action: &ActionLease) -> Result<(), String> {
    require_confirmation(confirmed)?;
    validate_screen_point(x, y)?;
    action.ensure_active()?;
    unsafe { SetCursorPos(x, y) }
        .map_err(|error| format!("Windows could not position the pointer: {error}"))?;
    action.ensure_active()?;
    let inputs = [
        INPUT {
            r#type: INPUT_TYPE(0),
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: MOUSEEVENTF_LEFTDOWN,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        },
        INPUT {
            r#type: INPUT_TYPE(0),
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: MOUSEEVENTF_LEFTUP,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        },
    ];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent != inputs.len() as u32 {
        return Err("Windows did not accept the complete pointer click.".into());
    }
    Ok(())
}

pub fn type_text(text: &str, confirmed: bool, action: &ActionLease) -> Result<(), String> {
    require_confirmation(confirmed)?;
    if text.is_empty() || text.chars().count() > MAX_TEXT_CHARS {
        return Err(format!(
            "Text must contain between 1 and {MAX_TEXT_CHARS} characters."
        ));
    }
    if text.chars().any(char::is_control) {
        return Err("Text input cannot contain control characters, newlines, or tabs.".into());
    }
    let target = unsafe { GetForegroundWindow() };
    if target.0.is_null() {
        return Err("There is no active foreground window for text input.".into());
    }
    let units: Vec<u16> = text.encode_utf16().collect();
    for batch in units.chunks(TEXT_BATCH_UNITS) {
        action.ensure_active()?;
        if unsafe { GetForegroundWindow() } != target {
            return Err(
                "The foreground window changed; remaining text input was cancelled.".into(),
            );
        }
        let mut inputs = Vec::with_capacity(batch.len() * 2);
        for unit in batch {
            inputs.push(INPUT {
                r#type: INPUT_TYPE(1),
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY(0),
                        wScan: *unit,
                        dwFlags: KEYEVENTF_UNICODE,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
            inputs.push(INPUT {
                r#type: INPUT_TYPE(1),
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY(0),
                        wScan: *unit,
                        dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent != inputs.len() as u32 {
            return Err("Windows did not accept the complete text-input batch.".into());
        }
    }
    Ok(())
}
