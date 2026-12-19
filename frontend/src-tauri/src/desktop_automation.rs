//! Bounded, read-only Windows UI Automation inspection.
//!
//! The caller must explicitly request inspection for a selected window. This
//! module never reads control values, invokes controls, or sends input.

use serde::Serialize;
use std::collections::VecDeque;
use std::ffi::c_void;
use windows::core::{BSTR, HRESULT};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, TreeScope_Children,
};

const MAX_ELEMENTS: usize = 160;
const MAX_DEPTH: u8 = 4;

#[derive(Debug, Clone, Serialize)]
pub struct DesktopElement {
    pub name: String,
    pub automation_id: String,
    pub control_type: i32,
    pub control_type_name: String,
    pub is_enabled: bool,
    pub is_offscreen: bool,
    pub is_password: bool,
    pub depth: u8,
}

struct ComApartment;

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn bstr_to_string(value: BSTR) -> String {
    value.to_string()
}

fn describe_element(element: &IUIAutomationElement, depth: u8) -> DesktopElement {
    let name = unsafe { element.CurrentName() }
        .map(bstr_to_string)
        .unwrap_or_default();
    let automation_id = unsafe { element.CurrentAutomationId() }
        .map(bstr_to_string)
        .unwrap_or_default();
    let control_type = unsafe { element.CurrentControlType() }
        .map(|value| value.0)
        .unwrap_or_default();
    let control_type_name = unsafe { element.CurrentLocalizedControlType() }
        .map(bstr_to_string)
        .unwrap_or_default();
    let is_enabled = unsafe { element.CurrentIsEnabled() }
        .map(|value| value.as_bool())
        .unwrap_or(false);
    let is_offscreen = unsafe { element.CurrentIsOffscreen() }
        .map(|value| value.as_bool())
        .unwrap_or(false);
    let is_password = unsafe { element.CurrentIsPassword() }
        .map(|value| value.as_bool())
        .unwrap_or(false);

    DesktopElement {
        name,
        automation_id,
        control_type,
        control_type_name,
        is_enabled,
        is_offscreen,
        is_password,
        depth,
    }
}

/// Inspect at most 160 elements and four child levels of a selected window.
pub fn inspect_window(window_handle: isize) -> Result<Vec<DesktopElement>, String> {
    if window_handle <= 0 {
        return Err("A valid desktop window handle is required".into());
    }

    let initialization = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    initialization
        .ok()
        .map_err(|error| format!("Could not initialize UI Automation: {error}"))?;
    let _apartment = ComApartment;

    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
            .map_err(|error| format!("Could not create UI Automation client: {error}"))?;

    let hwnd = HWND(window_handle as *mut c_void);
    let root = unsafe { automation.ElementFromHandle(hwnd) }
        .map_err(|error| format!("Could not inspect the selected window: {error}"))?;
    let condition = unsafe { automation.CreateTrueCondition() }
        .map_err(|error| format!("Could not create UI Automation condition: {error}"))?;

    let mut pending = VecDeque::from([(root, 0u8)]);
    let mut elements = Vec::with_capacity(MAX_ELEMENTS);

    while let Some((parent, depth)) = pending.pop_front() {
        if depth >= MAX_DEPTH || elements.len() >= MAX_ELEMENTS {
            continue;
        }

        let children = match unsafe { parent.FindAll(TreeScope_Children, &condition) } {
            Ok(children) => children,
            Err(_) => continue,
        };
        let length = unsafe { children.Length() }.unwrap_or_default().max(0) as usize;
        for index in 0..length {
            if elements.len() >= MAX_ELEMENTS {
                break;
            }
            let child = match unsafe { children.GetElement(index as i32) } {
                Ok(child) => child,
                Err(_) => continue,
            };
            elements.push(describe_element(&child, depth + 1));
            pending.push_back((child, depth + 1));
        }
    }

    Ok(elements)
}
