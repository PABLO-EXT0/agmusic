//! Scrobbler dispatch policy.

/// Standard scrobble rule: the track was played for at least half its length or 4 minutes,
/// and is longer than 30 seconds.
pub fn should_scrobble(duration_ms: u64, played_ms: u64) -> bool {
    duration_ms > 30_000 && played_ms >= (duration_ms / 2).min(240_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrobble_rule() {
        assert!(!should_scrobble(20_000, 20_000));
        assert!(!should_scrobble(200_000, 99_000));
        assert!(should_scrobble(200_000, 100_000));
        assert!(!should_scrobble(900_000, 200_000));
        assert!(should_scrobble(900_000, 240_000));
    }
}
