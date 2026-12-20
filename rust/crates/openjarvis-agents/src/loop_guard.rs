//! Loop guard — detect and prevent agent loops.

use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};

#[allow(dead_code)]
pub struct LoopGuard {
    call_counts: HashMap<String, usize>,
    recent_calls: VecDeque<String>,
    poll_budget: usize,
    per_tool_poll_counts: HashMap<String, usize>,
    max_identical: usize,
    max_ping_pong: usize,
}

impl LoopGuard {
    pub fn new(max_identical: usize, max_ping_pong: usize, poll_budget: usize) -> Self {
        Self {
            call_counts: HashMap::new(),
            recent_calls: VecDeque::new(),
            poll_budget,
            per_tool_poll_counts: HashMap::new(),
            max_identical,
            max_ping_pong,
        }
    }

    /// Check a tool call using the default per-tool poll budget.
    pub fn check(&mut self, tool_name: &str, arguments: &str) -> Option<String> {
        let poll_budget = self.poll_budget;
        self.check_with_budget(tool_name, arguments, poll_budget)
    }

    /// Check a tool call using an explicit per-tool poll budget.
    pub fn check_with_budget(
        &mut self,
        tool_name: &str,
        arguments: &str,
        poll_budget: usize,
    ) -> Option<String> {
        let hash = self.hash_call(tool_name, arguments);

        // Allow a small number of legitimate retries with identical arguments.
        let call_count = self.call_counts.entry(hash).or_insert(0);
        *call_count += 1;
        if *call_count > self.max_identical {
            return Some(format!(
                "Identical call to '{tool_name}' repeated {call_count} times (max {}).",
                self.max_identical
            ));
        }

        // Check ping-pong pattern (A-B-A-B)
        self.recent_calls.push_back(tool_name.to_string());
        if self.recent_calls.len() > self.max_ping_pong * 2 {
            self.recent_calls.pop_front();
        }

        if self.recent_calls.len() >= 4 {
            let len = self.recent_calls.len();
            let calls: Vec<&String> = self.recent_calls.iter().collect();
            if len >= 4
                && calls[len - 1] == calls[len - 3]
                && calls[len - 2] == calls[len - 4]
                && calls[len - 1] != calls[len - 2]
            {
                return Some(format!(
                    "Ping-pong loop detected between '{}' and '{}'",
                    calls[len - 1],
                    calls[len - 2]
                ));
            }
        }

        // Enforce a separate poll budget for each tool.
        let poll_count = self
            .per_tool_poll_counts
            .entry(tool_name.to_string())
            .or_insert(0);
        *poll_count += 1;
        if *poll_count > poll_budget {
            return Some(format!(
                "Tool '{tool_name}' exceeded poll budget ({poll_budget})."
            ));
        }

        None
    }

    pub fn reset(&mut self) {
        self.call_counts.clear();
        self.recent_calls.clear();
        self.per_tool_poll_counts.clear();
    }

    fn hash_call(&self, tool_name: &str, arguments: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(tool_name.as_bytes());
        hasher.update(b"|");
        hasher.update(arguments.as_bytes());
        let digest = hasher.finalize();
        let mut encoded = String::with_capacity(digest.len() * 2);
        const HEX: &[u8; 16] = b"0123456789abcdef";
        for byte in digest.iter().copied() {
            encoded.push(HEX[(byte >> 4) as usize] as char);
            encoded.push(HEX[(byte & 0x0f) as usize] as char);
        }
        encoded
    }
}

impl Default for LoopGuard {
    fn default() -> Self {
        Self::new(50, 4, 100)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_identical_call_detection_respects_configured_threshold() {
        let mut guard = LoopGuard::new(3, 100, 100);
        for _ in 0..3 {
            assert!(guard.check("list_windows", "{}").is_none());
        }
        let result = guard.check("list_windows", "{}").unwrap();
        assert!(result.contains("repeated 4 times"));
        assert!(result.contains("max 3"));
    }

    #[test]
    fn test_different_calls_ok() {
        let mut guard = LoopGuard::default();
        assert!(guard.check("calc", r#"{"expr":"2+2"}"#).is_none());
        assert!(guard.check("calc", r#"{"expr":"3+3"}"#).is_none());
    }

    #[test]
    fn test_ping_pong_detection() {
        let mut guard = LoopGuard::new(100, 4, 100);
        assert!(guard.check("tool_a", "1").is_none());
        assert!(guard.check("tool_b", "2").is_none());
        assert!(guard.check("tool_a", "3").is_none());
        let result = guard.check("tool_b", "4");
        assert!(result.is_some());
        assert!(result.unwrap().contains("Ping-pong"));
    }

    #[test]
    fn test_distinct_calls_to_one_tool_are_not_ping_pong() {
        let mut guard = LoopGuard::new(100, 2, 16);
        for index in 0..8 {
            assert!(
                guard
                    .check_with_budget("desktop_action", &format!("operation-{index}"), 16)
                    .is_none()
            );
        }
    }

    #[test]
    fn test_poll_budget_is_per_tool() {
        let mut guard = LoopGuard::new(1000, 100, 2);
        assert!(guard.check("tool_a", "a1").is_none());
        assert!(guard.check("tool_a", "a2").is_none());
        assert!(guard.check("tool_b", "b1").is_none());
        assert!(guard.check("tool_b", "b2").is_none());
        assert!(guard.check("tool_a", "a3").unwrap().contains("poll budget"));
        assert!(guard.check("tool_b", "b3").unwrap().contains("poll budget"));
    }

    #[test]
    fn test_tool_specific_poll_budget_override() {
        let mut guard = LoopGuard::new(1000, 100, 5);
        for index in 0..16 {
            assert!(
                guard
                    .check_with_budget("desktop_action", &index.to_string(), 16)
                    .is_none()
            );
        }
        assert!(
            guard
                .check_with_budget("desktop_action", "sixteen", 16)
                .unwrap()
                .contains("poll budget")
        );
        assert!(guard.check("search", "one").is_none());
        assert!(guard.check("search", "two").is_none());
        assert!(guard.check("search", "three").is_none());
        assert!(guard.check("search", "four").is_none());
        assert!(guard.check("search", "five").is_none());
        assert!(guard.check("search", "six").unwrap().contains("poll budget"));
    }
}
