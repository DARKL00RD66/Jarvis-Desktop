//! Small process-wide gate for actions in the shared Windows desktop session.
//! Stopping prevents new actions; an OS/UI Automation call already in progress
//! may finish before Windows returns control to the caller.

use std::sync::atomic::{AtomicBool, Ordering};

static DESKTOP_CONTROL_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn is_active() -> bool {
    DESKTOP_CONTROL_ACTIVE.load(Ordering::Acquire)
}

pub fn start() -> bool {
    DESKTOP_CONTROL_ACTIVE.store(true, Ordering::Release);
    true
}

pub fn stop() -> bool {
    DESKTOP_CONTROL_ACTIVE.store(false, Ordering::Release);
    false
}

pub fn ensure_active() -> Result<(), String> {
    if is_active() {
        Ok(())
    } else {
        Err("Jarvis desktop control is stopped. Start the control session before acting.".into())
    }
}
