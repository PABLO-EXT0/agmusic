use std::collections::HashSet;

use agmusic_plugin_api::Track;

use crate::core::{CachedStreamMatch, Database};
use crate::error::AppResult;

const TITLE_WEIGHT: f32 = 0.50;
const ARTIST_WEIGHT: f32 = 0.35;
const DURATION_WEIGHT: f32 = 0.15;
const MAX_NON_ISRC_SCORE: f32 = 0.99;
const DURATION_EXACT_TOLERANCE_MS: u64 = 2_000;
const DURATION_MAX_DIFF_MS: u64 = 30_000;

/// Matches tracks across different catalog and stream-resolver plugins using ISRC,
/// normalized metadata similarity, and SQLite match caching.
pub struct TrackMatcher;

impl TrackMatcher {
    /// Normalizes text to lowercase alphanumeric tokens separated by single spaces.
    pub fn normalize(input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        let mut prev_space = true;

        for ch in input.chars() {
            if ch.is_alphanumeric() {
                for lower in ch.to_lowercase() {
                    out.push(lower);
                }
                prev_space = false;
            } else if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        }

        if out.ends_with(' ') {
            out.pop();
        }
        out
    }

    /// Computes a similarity score in `[0.0, 1.0]` between a source track and a candidate track.
    ///
    /// A case-insensitive non-empty ISRC match always yields `1.0`. Otherwise, a weighted
    /// combination of normalized title, artist, and duration proximity is returned.
    pub fn score_candidate(source: &Track, candidate: &Track) -> f32 {
        if let (Some(src_isrc), Some(cand_isrc)) = (&source.isrc, &candidate.isrc) {
            let src_trimmed = src_isrc.trim();
            let cand_trimmed = cand_isrc.trim();
            if !src_trimmed.is_empty() && src_trimmed.eq_ignore_ascii_case(cand_trimmed) {
                return 1.0;
            }
        }

        let title_score = text_similarity(&source.title, &candidate.title);
        let artist_score = artists_similarity(&source.artists, &candidate.artists);
        let duration_score = duration_proximity(source.duration_ms, candidate.duration_ms);

        let weighted =
            TITLE_WEIGHT * title_score + ARTIST_WEIGHT * artist_score + DURATION_WEIGHT * duration_score;
        weighted.clamp(0.0, MAX_NON_ISRC_SCORE)
    }

    /// Selects the highest-scoring candidate meeting `min_score`.
    pub fn select_best_match<'a>(
        source: &Track,
        candidates: &'a [Track],
        min_score: f32,
    ) -> Option<(&'a Track, f32)> {
        candidates
            .iter()
            .map(|candidate| (candidate, Self::score_candidate(source, candidate)))
            .filter(|(_, score)| *score >= min_score)
            .max_by(|(_, a), (_, b)| a.total_cmp(b))
    }

    /// Looks up a previously cached cross-plugin resolution in SQLite.
    pub fn get_cached_match(
        db: &Database,
        source: &Track,
        resolver_plugin_id: &str,
    ) -> AppResult<Option<CachedStreamMatch>> {
        db.get_stream_match(&source.plugin_id, &source.id, resolver_plugin_id)
    }

    /// Stores a verified cross-plugin resolution match in SQLite.
    pub fn cache_match(
        db: &Database,
        source: &Track,
        resolver_plugin_id: &str,
        resolved_track_id: &str,
        confidence: f32,
    ) -> AppResult<()> {
        db.save_stream_match(
            &source.plugin_id,
            &source.id,
            resolver_plugin_id,
            resolved_track_id,
            confidence,
        )
    }
}

fn text_similarity(a: &str, b: &str) -> f32 {
    let norm_a = TrackMatcher::normalize(a);
    let norm_b = TrackMatcher::normalize(b);

    if norm_a.is_empty() || norm_b.is_empty() {
        return 0.0;
    }
    if norm_a == norm_b {
        return 1.0;
    }

    let lev = normalized_levenshtein(&norm_a, &norm_b);
    let (jaccard, containment) = token_metrics(&norm_a, &norm_b);
    0.5 * lev + 0.3 * jaccard + 0.2 * containment
}

fn artists_similarity(source: &[String], candidate: &[String]) -> f32 {
    if source.is_empty() || candidate.is_empty() {
        return 0.0;
    }

    let joined_source = source.join(" ");
    let joined_candidate = candidate.join(" ");
    let joined_sim = text_similarity(&joined_source, &joined_candidate);

    let pairwise_sum: f32 = source
        .iter()
        .map(|src_artist| {
            candidate
                .iter()
                .map(|cand_artist| text_similarity(src_artist, cand_artist))
                .fold(0.0_f32, f32::max)
        })
        .sum();
    let pairwise_avg = pairwise_sum / source.len() as f32;

    joined_sim.max(pairwise_avg)
}

fn duration_proximity(source_ms: u64, candidate_ms: u64) -> f32 {
    if source_ms == 0 || candidate_ms == 0 {
        return 0.5;
    }
    let diff = source_ms.abs_diff(candidate_ms);
    if diff <= DURATION_EXACT_TOLERANCE_MS {
        return 1.0;
    }
    if diff >= DURATION_MAX_DIFF_MS {
        return 0.0;
    }
    let span = (DURATION_MAX_DIFF_MS - DURATION_EXACT_TOLERANCE_MS) as f32;
    (1.0 - (diff - DURATION_EXACT_TOLERANCE_MS) as f32 / span).clamp(0.0, 1.0)
}

/// Returns `(jaccard_similarity, containment_ratio)` over whitespace-delimited tokens.
fn token_metrics(a: &str, b: &str) -> (f32, f32) {
    let tokens_a: HashSet<&str> = a.split_whitespace().collect();
    let tokens_b: HashSet<&str> = b.split_whitespace().collect();
    if tokens_a.is_empty() || tokens_b.is_empty() {
        return (0.0, 0.0);
    }
    let intersection = tokens_a.intersection(&tokens_b).count() as f32;
    let union = tokens_a.union(&tokens_b).count() as f32;
    let min_len = tokens_a.len().min(tokens_b.len()) as f32;
    (intersection / union, intersection / min_len)
}

fn normalized_levenshtein(a: &str, b: &str) -> f32 {
    let chars_a: Vec<char> = a.chars().collect();
    let chars_b: Vec<char> = b.chars().collect();
    let max_len = chars_a.len().max(chars_b.len());
    if max_len == 0 {
        return 1.0;
    }

    let mut prev: Vec<usize> = (0..=chars_b.len()).collect();
    let mut curr = vec![0; chars_b.len() + 1];

    for (i, &ca) in chars_a.iter().enumerate() {
        curr[0] = i + 1;
        for (j, &cb) in chars_b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            curr[j + 1] = (prev[j + 1] + 1).min(curr[j] + 1).min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }

    let distance = prev[chars_b.len()];
    1.0 - (distance as f32 / max_len as f32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_track(
        plugin_id: &str,
        id: &str,
        title: &str,
        artists: &[&str],
        duration_ms: u64,
        isrc: Option<&str>,
    ) -> Track {
        Track {
            id: id.into(),
            plugin_id: plugin_id.into(),
            title: title.into(),
            artists: artists.iter().map(|s| (*s).to_string()).collect(),
            album: None,
            album_id: None,
            duration_ms,
            isrc: isrc.map(str::to_string),
            artwork_url: None,
            explicit: None,
        }
    }

    #[test]
    fn normalize_strips_punctuation_and_collapses_whitespace() {
        assert_eq!(
            TrackMatcher::normalize("  Midnight Signal (Feat. Nova) - 2024! "),
            "midnight signal feat nova 2024"
        );
        assert_eq!(TrackMatcher::normalize("AC/DC"), "ac dc");
        assert_eq!(TrackMatcher::normalize("   "), "");
    }

    #[test]
    fn isrc_match_is_case_insensitive_and_ignores_empty() {
        let src = make_track(
            "spotify",
            "s1",
            "Different Title",
            &["Other"],
            120_000,
            Some(" usrc17607839 "),
        );
        let cand = make_track(
            "ytmusic",
            "y1",
            "Midnight Signal",
            &["Signal Runner"],
            215_000,
            Some("USRC17607839"),
        );
        assert_eq!(TrackMatcher::score_candidate(&src, &cand), 1.0);

        let empty_a = make_track("spotify", "s2", "Alpha", &["Beta"], 200_000, Some("   "));
        let empty_b = make_track("ytmusic", "y2", "Gamma", &["Delta"], 200_000, Some(""));
        assert!(TrackMatcher::score_candidate(&empty_a, &empty_b) < 0.5);
    }

    #[test]
    fn fuzzy_scoring_and_threshold_selection() {
        let src = make_track("spotify", "s1", "Midnight Signal", &["Signal Runner"], 215_000, None);
        let good = make_track(
            "ytmusic",
            "y1",
            "Midnight Signal (Official Audio)",
            &["Signal Runner"],
            216_000,
            None,
        );
        let bad = make_track(
            "ytmusic",
            "y2",
            "Completely Unrelated Song",
            &["Another Band"],
            320_000,
            None,
        );

        let good_score = TrackMatcher::score_candidate(&src, &good);
        let bad_score = TrackMatcher::score_candidate(&src, &bad);
        assert!(good_score > 0.75, "expected high score, got {good_score}");
        assert!(bad_score < 0.4, "expected low score, got {bad_score}");

        let candidates = vec![bad.clone(), good.clone()];
        let (best, score) = TrackMatcher::select_best_match(&src, &candidates, 0.7).unwrap();
        assert_eq!(best.id, "y1");
        assert!((score - good_score).abs() < 1e-6);

        assert!(TrackMatcher::select_best_match(&src, &[bad], 0.7).is_none());
    }

    #[test]
    fn sqlite_cache_roundtrip() {
        let db = Database::open_in_memory().unwrap();
        let src = make_track("spotify", "s1", "Midnight Signal", &["Signal Runner"], 215_000, None);

        assert!(TrackMatcher::get_cached_match(&db, &src, "ytmusic")
            .unwrap()
            .is_none());

        TrackMatcher::cache_match(&db, &src, "ytmusic", "yt-42", 0.92).unwrap();
        let cached = TrackMatcher::get_cached_match(&db, &src, "ytmusic")
            .unwrap()
            .unwrap();
        assert_eq!(cached.resolved_track_id, "yt-42");
        assert!((cached.confidence - 0.92).abs() < 1e-5);
    }
}
