//! Lightweight, platform-neutral foundations for Jarvis AI desktop behavior.
//!
//! This crate deliberately contains no background threads, polling loops,
//! microphone capture, screen capture, or input injection. Platform adapters
//! will call these deterministic policies so the desktop app can stay idle
//! until an event or user action requires work.

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How Jarvis should receive voice input.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ListeningMode {
    /// Only listen after an explicit button or keyboard shortcut.
    #[default]
    PushToTalk,
    /// Listen for a local wake phrase, when the user enables it.
    WakeWord,
    /// Both modes are available and can be switched in settings.
    Hybrid,
}

/// The visual/audio urgency assigned to an event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum EventPriority {
    Background,
    Informational,
    Important,
    Critical,
}

/// User feedback used to adapt future notification decisions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Feedback {
    Useful,
    Unnecessary,
    TooFrequent,
    ShouldHaveBeenReported,
}

/// Runtime preferences. Defaults are conservative and inexpensive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JarvisPreferences {
    pub start_with_windows: bool,
    pub keep_running_in_tray: bool,
    pub listening_mode: ListeningMode,
    /// Whether Jarvis may speak proactively. Notifications remain available
    /// visually when this is disabled.
    pub proactive_voice: bool,
    /// Minimum confidence (0..=100) before an event is surfaced.
    pub notification_confidence: u8,
}

impl Default for JarvisPreferences {
    fn default() -> Self {
        Self {
            start_with_windows: true,
            keep_running_in_tray: true,
            listening_mode: ListeningMode::Hybrid,
            proactive_voice: true,
            notification_confidence: 70,
        }
    }
}

/// A normalized event from a future Windows monitor or scheduled task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedEvent {
    pub key: String,
    pub summary: String,
    pub priority: EventPriority,
    pub confidence: u8,
}

/// Decision returned to the UI/notification adapter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotificationDecision {
    Ignore,
    ShowQuietly,
    Notify,
    NotifyAndSpeak,
}

/// Stateful deduplication and notification policy.
///
/// This does not inspect Windows itself. It receives already-normalized
/// events, avoids repeating the same alert during a cooldown, and allows
/// later feedback to tune the confidence threshold.
#[derive(Debug)]
pub struct NotificationPolicy {
    confidence_threshold: u8,
    cooldown: Duration,
    last_seen: HashMap<String, Instant>,
}

impl NotificationPolicy {
    pub fn new(confidence_threshold: u8, cooldown: Duration) -> Self {
        Self {
            confidence_threshold: confidence_threshold.min(100),
            cooldown,
            last_seen: HashMap::new(),
        }
    }

    pub fn assess(
        &mut self,
        event: &ObservedEvent,
        proactive_voice: bool,
        now: Instant,
    ) -> NotificationDecision {
        if event.confidence < self.confidence_threshold {
            return NotificationDecision::Ignore;
        }

        if let Some(previous) = self.last_seen.get(&event.key) {
            if now.saturating_duration_since(*previous) < self.cooldown {
                return NotificationDecision::Ignore;
            }
        }
        self.last_seen.insert(event.key.clone(), now);

        match event.priority {
            EventPriority::Background => NotificationDecision::Ignore,
            EventPriority::Informational => NotificationDecision::ShowQuietly,
            EventPriority::Important | EventPriority::Critical if proactive_voice => {
                NotificationDecision::NotifyAndSpeak
            }
            EventPriority::Important | EventPriority::Critical => {
                NotificationDecision::Notify
            }
        }
    }

    /// Apply explicit user feedback. This is preference adaptation, not
    /// model fine-tuning; it is cheap, explainable, and reversible.
    pub fn apply_feedback(&mut self, feedback: Feedback) {
        self.confidence_threshold = match feedback {
            Feedback::Useful => self.confidence_threshold.saturating_sub(2),
            Feedback::Unnecessary | Feedback::TooFrequent => {
                self.confidence_threshold.saturating_add(5).min(100)
            }
            Feedback::ShouldHaveBeenReported => {
                self.confidence_threshold.saturating_sub(5)
            }
        };
    }

    pub fn set_confidence_threshold(&mut self, threshold: u8) {
        self.confidence_threshold = threshold.min(100);
    }

    pub fn confidence_threshold(&self) -> u8 {
        self.confidence_threshold
    }
}

impl Default for NotificationPolicy {
    fn default() -> Self {
        Self::new(70, Duration::from_secs(15 * 60))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(key: &str, priority: EventPriority, confidence: u8) -> ObservedEvent {
        ObservedEvent {
            key: key.to_owned(),
            summary: "Test event".to_owned(),
            priority,
            confidence,
        }
    }

    #[test]
    fn important_event_can_be_spoken_once() {
        let mut policy = NotificationPolicy::default();
        let now = Instant::now();
        let item = event("disk-warning", EventPriority::Important, 95);

        assert_eq!(
            policy.assess(&item, true, now),
            NotificationDecision::NotifyAndSpeak
        );
        assert_eq!(
            policy.assess(&item, true, now + Duration::from_secs(1)),
            NotificationDecision::Ignore
        );
    }

    #[test]
    fn low_confidence_event_is_ignored() {
        let mut policy = NotificationPolicy::default();
        assert_eq!(
            policy.assess(
                &event("minor-warning", EventPriority::Important, 30),
                true,
                Instant::now()
            ),
            NotificationDecision::Ignore
        );
    }

    #[test]
    fn informational_event_does_not_interrupt_with_voice() {
        let mut policy = NotificationPolicy::default();
        assert_eq!(
            policy.assess(
                &event("background-info", EventPriority::Informational, 90),
                true,
                Instant::now()
            ),
            NotificationDecision::ShowQuietly
        );
    }

    #[test]
    fn explicit_threshold_updates_are_bounded() {
        let mut policy = NotificationPolicy::default();
        policy.set_confidence_threshold(85);
        assert_eq!(policy.confidence_threshold(), 85);
        policy.set_confidence_threshold(255);
        assert_eq!(policy.confidence_threshold(), 100);
    }

    #[test]
    fn feedback_adjusts_threshold_without_retraining_a_model() {
        let mut policy = NotificationPolicy::default();
        policy.apply_feedback(Feedback::TooFrequent);
        assert_eq!(policy.confidence_threshold(), 75);
        policy.apply_feedback(Feedback::ShouldHaveBeenReported);
        assert_eq!(policy.confidence_threshold(), 70);
    }
}
