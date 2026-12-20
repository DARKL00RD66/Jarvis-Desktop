//! Read-only inventory of windows in the current interactive Windows session.
//!
//! This deliberately starts with observation only. Input injection and UI
//! Automation will be added behind the cancellable desktop-action controller.

use serde::Serialize;
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW, IsIconic, IsWindow,
    GetWindowRect, IsWindowVisible, SetForegroundWindow, ShowWindow, SW_RESTORE,
};

#[derive(Debug, Clone, Serialize)]
pub struct DesktopWindow {
    pub handle: isize,
    pub title: String,
    pub is_foreground: bool,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

struct EnumContext {
    windows: Vec<DesktopWindow>,
    foreground: HWND,
}

unsafe extern "system" fn collect_window(hwnd: HWND, parameter: LPARAM) -> BOOL {
    let context = &mut *(parameter.0 as *mut EnumContext);
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }

    let length = GetWindowTextLengthW(hwnd);
    if length <= 0 {
        return BOOL(1);
    }

    let mut title = vec![0u16; length as usize + 1];
    let copied = GetWindowTextW(hwnd, &mut title);
    if copied <= 0 {
        return BOOL(1);
    }

    let title = String::from_utf16_lossy(&title[..copied as usize]);
    let mut bounds = RECT::default();
    if GetWindowRect(hwnd, &mut bounds).is_err() {
        return BOOL(1);
    }
    context.windows.push(DesktopWindow {
        handle: hwnd.0 as isize,
        title,
        is_foreground: hwnd == context.foreground,
        left: bounds.left,
        top: bounds.top,
        right: bounds.right,
        bottom: bounds.bottom,
    });
    BOOL(1)
}

/// Enumerate titled, visible top-level windows in the current user session.
pub fn list_windows() -> Result<Vec<DesktopWindow>, String> {
    let mut context = EnumContext {
        windows: Vec::new(),
        foreground: unsafe { GetForegroundWindow() },
    };
    unsafe {
        EnumWindows(
            Some(collect_window),
            LPARAM(&mut context as *mut EnumContext as isize),
        )
        .map_err(|error| format!("Could not enumerate desktop windows: {error}"))?;
    }
    Ok(context.windows)
}

/// Return the active top-level window, if it has a title.
pub fn foreground_window() -> Result<Option<DesktopWindow>, String> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return Ok(None);
    }
    let length = unsafe { GetWindowTextLengthW(hwnd) };
    if length <= 0 {
        return Ok(None);
    }
    let mut title = vec![0u16; length as usize + 1];
    let copied = unsafe { GetWindowTextW(hwnd, &mut title) };
    if copied <= 0 {
        return Ok(None);
    }
    let mut bounds = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut bounds) }
        .map_err(|error| format!("Could not read foreground window bounds: {error}"))?;
    Ok(Some(DesktopWindow {
        handle: hwnd.0 as isize,
        title: String::from_utf16_lossy(&title[..copied as usize]),
        is_foreground: true,
        left: bounds.left,
        top: bounds.top,
        right: bounds.right,
        bottom: bounds.bottom,
    }))
}

/// Restore and activate a visible top-level window in the current desktop session.
pub fn activate_window(
    handle: isize,
    action: &crate::desktop_control::ActionLease,
) -> Result<(), String> {
    action.ensure_active()?;
    let hwnd = HWND(handle as *mut std::ffi::c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err("The selected window no longer exists. Refresh the window list.".into());
        }
        if !IsWindowVisible(hwnd).as_bool() {
            return Err("The selected window is no longer visible.".into());
        }
        if IsIconic(hwnd).as_bool() {
            ShowWindow(hwnd, SW_RESTORE);
        }
        action.ensure_active()?;
        if !SetForegroundWindow(hwnd).as_bool() {
            return Err(
                "Windows refused to activate this window. Try selecting it manually first.".into(),
            );
        }
    }
    Ok(())
}
