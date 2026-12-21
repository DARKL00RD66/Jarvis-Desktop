//! Bounded, read-only Windows UI Automation inspection.
//!
//! The caller must explicitly request inspection for a selected window. This
//! module never reads control values, invokes controls, or sends input.

use crate::desktop_control;
use serde::Serialize;
use std::collections::VecDeque;
use std::ffi::c_void;
use windows::core::{Interface, BSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern, IUIAutomationValuePattern,
    TreeScope_Children, UIA_PATTERN_ID,
};

const MAX_ELEMENTS: usize = 160;
const MAX_DEPTH: u8 = 4;
const UIA_INVOKE_PATTERN_ID: UIA_PATTERN_ID = UIA_PATTERN_ID(10000);
const UIA_BUTTON_CONTROL_TYPE_ID: i32 = 50000;
const UIA_EDIT_CONTROL_TYPE_ID: i32 = 50004;
const UIA_VALUE_PATTERN_ID: UIA_PATTERN_ID = UIA_PATTERN_ID(10002);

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

/// Move keyboard focus to a previously inspected element after validating its identity.
/// Only enabled, visible, non-password elements can receive focus.
pub fn focus_element(
    window_handle: isize,
    element_index: usize,
    expected_name: &str,
    expected_automation_id: &str,
    expected_control_type: i32,
    action: &desktop_control::ActionLease,
) -> Result<(), String> {
    if window_handle <= 0 {
        return Err("A valid desktop window handle is required".into());
    }
    if expected_name.is_empty() && expected_automation_id.is_empty() {
        return Err("The target must have a name or AutomationId".into());
    }
    if element_index >= MAX_ELEMENTS {
        return Err("The selected element is outside the inspection limit".into());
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
        .map_err(|error| format!("The selected window is no longer available: {error}"))?;
    let condition = unsafe { automation.CreateTrueCondition() }
        .map_err(|error| format!("Could not create UI Automation condition: {error}"))?;
    let mut pending = VecDeque::from([(root, 0u8)]);
    let mut current_index = 0usize;
    while let Some((parent, depth)) = pending.pop_front() {
        if depth >= MAX_DEPTH {
            continue;
        }
        let children = match unsafe { parent.FindAll(TreeScope_Children, &condition) } {
            Ok(children) => children,
            Err(_) => continue,
        };
        let length = unsafe { children.Length() }.unwrap_or_default().max(0) as usize;
        for child_index in 0..length {
            if current_index >= MAX_ELEMENTS {
                return Err("The target is no longer within the inspection limit".into());
            }
            let child = match unsafe { children.GetElement(child_index as i32) } {
                Ok(child) => child,
                Err(_) => {
                    current_index += 1;
                    continue;
                }
            };
            if current_index == element_index {
                let current = describe_element(&child, depth + 1);
                if current.name != expected_name
                    || current.automation_id != expected_automation_id
                    || current.control_type != expected_control_type
                {
                    return Err(
                        "The window changed since inspection. Refresh the controls and try again."
                            .into(),
                    );
                }
                if !current.is_enabled || current.is_offscreen || current.is_password {
                    return Err(
                        "This control is disabled, offscreen, or protected and cannot be focused."
                            .into(),
                    );
                }
                action.ensure_active()?;
                unsafe { child.SetFocus() }
                    .map_err(|error| format!("Windows could not focus this control: {error}"))?;
                return Ok(());
            }
            current_index += 1;
            pending.push_back((child, depth + 1));
        }
    }
    Err("The selected control could not be found. Refresh the inspection and try again.".into())
}

/// Invoke a standard Button after the caller obtains explicit user confirmation.
/// The target identity is revalidated and only visible, enabled, non-password buttons are eligible.
pub fn invoke_button(
    window_handle: isize,
    element_index: usize,
    expected_name: &str,
    expected_automation_id: &str,
    expected_control_type: i32,
    action: &desktop_control::ActionLease,
) -> Result<(), String> {
    action.ensure_active()?;
    if window_handle <= 0 {
        return Err("A valid desktop window handle is required".into());
    }
    if expected_name.is_empty() && expected_automation_id.is_empty() {
        return Err("The target must have a name or AutomationId".into());
    }
    if expected_control_type != UIA_BUTTON_CONTROL_TYPE_ID {
        return Err("Only standard Button controls can be activated in this step.".into());
    }
    if element_index >= MAX_ELEMENTS {
        return Err("The selected element is outside the inspection limit".into());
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
        .map_err(|error| format!("The selected window is no longer available: {error}"))?;
    let condition = unsafe { automation.CreateTrueCondition() }
        .map_err(|error| format!("Could not create UI Automation condition: {error}"))?;
    let mut pending = VecDeque::from([(root, 0u8)]);
    let mut current_index = 0usize;
    while let Some((parent, depth)) = pending.pop_front() {
        if depth >= MAX_DEPTH {
            continue;
        }
        let children = match unsafe { parent.FindAll(TreeScope_Children, &condition) } {
            Ok(children) => children,
            Err(_) => continue,
        };
        let length = unsafe { children.Length() }.unwrap_or_default().max(0) as usize;
        for child_index in 0..length {
            if current_index >= MAX_ELEMENTS {
                return Err("The target is no longer within the inspection limit".into());
            }
            let child = match unsafe { children.GetElement(child_index as i32) } {
                Ok(child) => child,
                Err(_) => {
                    current_index += 1;
                    continue;
                }
            };
            if current_index == element_index {
                let current = describe_element(&child, depth + 1);
                if current.name != expected_name
                    || current.automation_id != expected_automation_id
                    || current.control_type != expected_control_type
                {
                    return Err(
                        "The window changed since inspection. Refresh the controls and try again."
                            .into(),
                    );
                }
                if !current.is_enabled || current.is_offscreen || current.is_password {
                    return Err(
                        "This control is disabled, offscreen, or protected and cannot be activated."
                            .into(),
                    );
                }
                let pattern =
                    unsafe { child.GetCurrentPattern(UIA_INVOKE_PATTERN_ID) }.map_err(|error| {
                        format!("This button does not expose the Invoke pattern: {error}")
                    })?;
                let invoke: IUIAutomationInvokePattern = pattern
                    .cast()
                    .map_err(|error| format!("Could not access the button action: {error}"))?;
                action.ensure_active()?;
                unsafe { invoke.Invoke() }
                    .map_err(|error| format!("Windows could not activate this button: {error}"))?;
                return Ok(());
            }
            current_index += 1;
            pending.push_back((child, depth + 1));
        }
    }
    Err("The selected control could not be found. Refresh the inspection and try again.".into())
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


/// Set a confirmed value in a revalidated, standard editable UIA Edit control.
pub fn set_edit_value(
    window_handle: isize,
    element_index: usize,
    expected_name: &str,
    expected_automation_id: &str,
    expected_control_type: i32,
    value: &str,
    action: &desktop_control::ActionLease,
) -> Result<(), String> {
    action.ensure_active()?;
    if window_handle <= 0 {
        return Err("A valid desktop window handle is required".into());
    }
    if expected_name.is_empty() && expected_automation_id.is_empty() {
        return Err("The target must have a name or AutomationId".into());
    }
    if expected_control_type != UIA_EDIT_CONTROL_TYPE_ID {
        return Err("Only standard Edit controls can receive a value in this step.".into());
    }
    if value.is_empty()
        || value.chars().count() > 1000
        || value.chars().any(char::is_control)
    {
        return Err("The value must contain 1–1000 printable characters.".into());
    }
    if element_index >= MAX_ELEMENTS {
        return Err("The selected element is outside the inspection limit".into());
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
        .map_err(|error| format!("The selected window is no longer available: {error}"))?;
    let condition = unsafe { automation.CreateTrueCondition() }
        .map_err(|error| format!("Could not create UI Automation condition: {error}"))?;
    let mut pending = VecDeque::from([(root, 0u8)]);
    let mut current_index = 0usize;
    while let Some((parent, depth)) = pending.pop_front() {
        if depth >= MAX_DEPTH {
            continue;
        }
        let children = match unsafe { parent.FindAll(TreeScope_Children, &condition) } {
            Ok(children) => children,
            Err(_) => continue,
        };
        let length = unsafe { children.Length() }.unwrap_or_default().max(0) as usize;
        for child_index in 0..length {
            if current_index >= MAX_ELEMENTS {
                return Err("The target is no longer within the inspection limit".into());
            }
            let child = match unsafe { children.GetElement(child_index as i32) } {
                Ok(child) => child,
                Err(_) => {
                    current_index += 1;
                    continue;
                }
            };
            if current_index == element_index {
                let current = describe_element(&child, depth + 1);
                if current.name != expected_name
                    || current.automation_id != expected_automation_id
                    || current.control_type != expected_control_type
                {
                    return Err(
                        "The window changed since inspection. Refresh the controls and try again."
                            .into(),
                    );
                }
                if !current.is_enabled || current.is_offscreen || current.is_password {
                    return Err(
                        "This control is disabled, offscreen, or protected and cannot be changed."
                            .into(),
                    );
                }
                let pattern = unsafe { child.GetCurrentPattern(UIA_VALUE_PATTERN_ID) }
                    .map_err(|error| {
                        format!("This field does not expose the Value pattern: {error}")
                    })?;
                let value_pattern: IUIAutomationValuePattern = pattern
                    .cast()
                    .map_err(|error| format!("Could not access the field value pattern: {error}"))?;
                let read_only = unsafe { value_pattern.CurrentIsReadOnly() }.map_err(|error| {
                    format!("Could not check whether the field is read-only: {error}")
                })?;
                if read_only.as_bool() {
                    return Err("This field is read-only and cannot be changed.".into());
                }
                action.ensure_active()?;
                let new_value = BSTR::from(value);
                unsafe { value_pattern.SetValue(&new_value) }
                    .map_err(|error| format!("Windows could not set this field value: {error}"))?;
                return Ok(());
            }
            current_index += 1;
            pending.push_back((child, depth + 1));
        }
    }
    Err("The selected control could not be found. Refresh the inspection and try again.".into())
}
