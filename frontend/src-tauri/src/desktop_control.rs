//! Serialized, cancellable queue for actions in the shared desktop session.
//! Stop cancels queued work. An OS call already in progress cannot be forcibly interrupted.

use serde::Serialize;
use std::collections::VecDeque;
use std::sync::{Condvar, Mutex, OnceLock};

#[derive(Debug, Clone, Serialize)]
pub struct DesktopControlStatus {
    pub active: bool,
    pub action_running: bool,
    pub current_action: Option<String>,
    pub queued_actions: usize,
}

#[derive(Default)]
struct QueueState {
    armed: bool,
    generation: u64,
    next_ticket: u64,
    waiting: VecDeque<(u64, String)>,
    running: Option<(u64, String)>,
}

fn queue() -> &'static (Mutex<QueueState>, Condvar) {
    static QUEUE: OnceLock<(Mutex<QueueState>, Condvar)> = OnceLock::new();
    QUEUE.get_or_init(|| (Mutex::new(QueueState::default()), Condvar::new()))
}

pub struct ActionLease {
    ticket: u64,
    generation: u64,
}

impl ActionLease {
    pub fn ensure_active(&self) -> Result<(), String> {
        let (lock, _) = queue();
        let state = lock
            .lock()
            .map_err(|_| "The desktop action queue is unavailable.".to_string())?;
        if state.armed && state.generation == self.generation {
            Ok(())
        } else {
            Err("Desktop action cancelled because the control session was stopped.".into())
        }
    }
}

impl Drop for ActionLease {
    fn drop(&mut self) {
        let (lock, wake) = queue();
        if let Ok(mut state) = lock.lock() {
            if state
                .running
                .as_ref()
                .is_some_and(|(ticket, _)| *ticket == self.ticket)
            {
                state.running = None;
            } else {
                state.waiting.retain(|(ticket, _)| *ticket != self.ticket);
            }
            wake.notify_all();
        }
    }
}

pub fn status() -> DesktopControlStatus {
    let (lock, _) = queue();
    let state = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    DesktopControlStatus {
        active: state.armed,
        action_running: state.running.is_some(),
        current_action: state.running.as_ref().map(|(_, label)| label.clone()),
        queued_actions: state.waiting.len(),
    }
}

pub fn start() -> DesktopControlStatus {
    let (lock, wake) = queue();
    let mut state = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if !state.armed {
        state.generation = state.generation.wrapping_add(1);
        state.armed = true;
    }
    wake.notify_all();
    DesktopControlStatus {
        active: state.armed,
        action_running: state.running.is_some(),
        current_action: state.running.as_ref().map(|(_, label)| label.clone()),
        queued_actions: state.waiting.len(),
    }
}

pub fn stop() -> DesktopControlStatus {
    let (lock, wake) = queue();
    let mut state = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    state.armed = false;
    state.generation = state.generation.wrapping_add(1);
    state.waiting.clear();
    wake.notify_all();
    DesktopControlStatus {
        active: false,
        action_running: state.running.is_some(),
        current_action: state.running.as_ref().map(|(_, label)| label.clone()),
        queued_actions: 0,
    }
}

/// Add a task to the FIFO queue and wait until it is the only running action.
pub fn begin_action(label: &str) -> Result<ActionLease, String> {
    let (lock, wake) = queue();
    let mut state = lock
        .lock()
        .map_err(|_| "The desktop action queue is unavailable.".to_string())?;
    if !state.armed {
        return Err("Jarvis desktop control is stopped. Start the session before acting.".into());
    }

    let ticket = state.next_ticket;
    state.next_ticket = state.next_ticket.wrapping_add(1);
    let generation = state.generation;
    state.waiting.push_back((ticket, label.to_string()));

    loop {
        if !state.armed || state.generation != generation {
            state.waiting.retain(|(queued, _)| *queued != ticket);
            wake.notify_all();
            return Err("Desktop action cancelled because the control session was stopped.".into());
        }

        let is_next = state
            .waiting
            .front()
            .is_some_and(|(queued, _)| *queued == ticket);
        if is_next && state.running.is_none() {
            state.waiting.pop_front();
            state.running = Some((ticket, label.to_string()));
            return Ok(ActionLease { ticket, generation });
        }

        state = wake
            .wait(state)
            .map_err(|_| "The desktop action queue is unavailable.".to_string())?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_invalidates_running_lease_and_cancels_queued_work() {
        use std::thread;
        use std::time::{Duration, Instant};

        let _ = stop();
        assert!(!status().active);
        assert!(start().active);

        let lease = begin_action("running action").expect("session should be armed");
        assert!(lease.ensure_active().is_ok());

        let queued = thread::spawn(|| begin_action("queued action").map(|_| ()));
        let deadline = Instant::now() + Duration::from_secs(2);
        while status().queued_actions != 1 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            status().queued_actions,
            1,
            "second action should be waiting"
        );

        assert!(!stop().active);
        assert!(lease.ensure_active().is_err());
        assert!(queued.join().expect("queued worker should finish").is_err());

        drop(lease);
        assert!(!status().action_running);
        assert_eq!(status().queued_actions, 0);
        assert!(begin_action("must not run").is_err());
    }
}
