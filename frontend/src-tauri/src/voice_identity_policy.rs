//! Fail-closed decision policy for local speaker verification.
//!
//! This module deliberately does not identify a person or process audio. It
//! converts scores from a future local embedding verifier into a safe verdict.
//! A low-confidence or ambiguous result must never authorize transcription.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpeakerVerdict {
    Match,
    Mismatch,
    Inconclusive,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpeakerScores {
    pub best_match: f32,
    pub second_best: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpeakerThresholds {
    pub minimum_match: f32,
    pub minimum_margin: f32,
}

impl SpeakerThresholds {
    pub fn validate(self) -> bool {
        self.minimum_match.is_finite()
            && (0.0..=1.0).contains(&self.minimum_match)
            && self.minimum_margin.is_finite()
            && (0.0..=1.0).contains(&self.minimum_margin)
    }
}

/// Classifies scores without ever treating missing, invalid, or ambiguous
/// evidence as an authorization. Thresholds must be calibrated against real
/// evaluation data before this policy is connected to microphone capture.
pub fn classify_speaker(
    scores: Option<SpeakerScores>,
    thresholds: SpeakerThresholds,
) -> SpeakerVerdict {
    if !thresholds.validate() {
        return SpeakerVerdict::Unavailable;
    }

    let Some(scores) = scores else {
        return SpeakerVerdict::Unavailable;
    };

    if !scores.best_match.is_finite()
        || !(0.0..=1.0).contains(&scores.best_match)
        || scores
            .second_best
            .is_some_and(|score| !score.is_finite() || !(0.0..=1.0).contains(&score))
    {
        return SpeakerVerdict::Unavailable;
    }

    if scores.best_match < thresholds.minimum_match {
        return SpeakerVerdict::Mismatch;
    }

    let Some(second_best) = scores.second_best else {
        return SpeakerVerdict::Inconclusive;
    };

    if scores.best_match - second_best < thresholds.minimum_margin {
        return SpeakerVerdict::Inconclusive;
    }

    SpeakerVerdict::Match
}

/// Only an unambiguous match may proceed to speech transcription.
pub fn may_transcribe(verdict: SpeakerVerdict) -> bool {
    verdict == SpeakerVerdict::Match
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thresholds() -> SpeakerThresholds {
        SpeakerThresholds {
            minimum_match: 0.82,
            minimum_margin: 0.12,
        }
    }

    #[test]
    fn accepts_only_a_confident_unambiguous_match() {
        let scores = SpeakerScores {
            best_match: 0.94,
            second_best: Some(0.61),
        };
        assert_eq!(
            classify_speaker(Some(scores), thresholds()),
            SpeakerVerdict::Match
        );
        assert!(may_transcribe(SpeakerVerdict::Match));
    }

    #[test]
    fn rejects_a_low_similarity_speaker() {
        let scores = SpeakerScores {
            best_match: 0.41,
            second_best: Some(0.20),
        };
        let verdict = classify_speaker(Some(scores), thresholds());
        assert_eq!(verdict, SpeakerVerdict::Mismatch);
        assert!(!may_transcribe(verdict));
    }

    #[test]
    fn ambiguous_scores_require_security_challenge() {
        let scores = SpeakerScores {
            best_match: 0.91,
            second_best: Some(0.85),
        };
        let verdict = classify_speaker(Some(scores), thresholds());
        assert_eq!(verdict, SpeakerVerdict::Inconclusive);
        assert!(!may_transcribe(verdict));
    }

    #[test]
    fn missing_or_invalid_scores_fail_closed() {
        assert_eq!(
            classify_speaker(None, thresholds()),
            SpeakerVerdict::Unavailable
        );
        let invalid = SpeakerScores {
            best_match: f32::NAN,
            second_best: Some(0.1),
        };
        assert_eq!(
            classify_speaker(Some(invalid), thresholds()),
            SpeakerVerdict::Unavailable
        );
        assert!(!may_transcribe(SpeakerVerdict::Unavailable));
    }

    #[test]
    fn missing_second_best_score_is_not_enough_to_authorize() {
        let scores = SpeakerScores {
            best_match: 0.99,
            second_best: None,
        };
        assert_eq!(
            classify_speaker(Some(scores), thresholds()),
            SpeakerVerdict::Inconclusive
        );
    }

    #[test]
    fn invalid_thresholds_fail_closed() {
        let invalid = SpeakerThresholds {
            minimum_match: 1.2,
            minimum_margin: 0.1,
        };
        assert_eq!(
            classify_speaker(
                Some(SpeakerScores {
                    best_match: 0.99,
                    second_best: Some(0.2),
                }),
                invalid
            ),
            SpeakerVerdict::Unavailable
        );
    }

    #[test]
    fn mismatch_and_inconclusive_never_allow_transcription() {
        assert!(!may_transcribe(SpeakerVerdict::Mismatch));
        assert!(!may_transcribe(SpeakerVerdict::Inconclusive));
        assert!(!may_transcribe(SpeakerVerdict::Unavailable));
    }
}
