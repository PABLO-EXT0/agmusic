//! Host side of the `playlist_import` capability: pulls metadata from the plugin, matches every
//! track against the enabled catalog plugins (YouTube Music search by default) and creates local
//! user playlists. The plugin never touches the database and no audio is ever taken from the
//! source service.

use std::sync::Arc;

use agmusic_plugin_api::{ImportSource, SearchType, Track};
use serde::Serialize;
use tokio::task::JoinSet;

use crate::core::Database;
use crate::error::{AppError, AppResult};
use crate::plugins::matcher::TrackMatcher;
use crate::plugins::PluginHost;

pub const MIN_MATCH_SCORE: f32 = 0.7;
const MAX_TRACKS_PER_SOURCE: usize = 5_000;
const MAX_PAGES_PER_SOURCE: usize = 200;
const MAX_SOURCES_PER_RUN: usize = 50;
const MAX_LISTED_UNMATCHED: usize = 200;
const SEARCH_CONCURRENCY: usize = 4;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnmatchedTrack {
    pub title: String,
    pub artists: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSummary {
    pub source_id: String,
    pub name: String,
    pub playlist_id: Option<String>,
    pub total: u32,
    pub matched: u32,
    pub added: u32,
    pub duplicates: u32,
    pub unmatched_count: u32,
    /// First [`MAX_LISTED_UNMATCHED`] unmatched tracks.
    pub unmatched: Vec<UnmatchedTrack>,
    pub truncated: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub plugin_id: String,
    pub source_name: String,
    /// `fetching`, `matching` or `done`.
    pub phase: &'static str,
    pub done: u32,
    pub total: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub sources: Vec<SourceSummary>,
}

/// Search text for a source track: title plus the first artist.
pub fn match_query(t: &Track) -> String {
    match t.artists.first() {
        Some(a) => format!("{} {}", t.title, a),
        None => t.title.clone(),
    }
}

async fn match_one(host: &PluginHost, src: &Track) -> Option<Track> {
    let res = host.search(&match_query(src), SearchType::Track, None).await.ok()?;
    let candidates: Vec<Track> = res.tracks.into_iter().take(10).collect();
    TrackMatcher::select_best_match(src, &candidates, MIN_MATCH_SCORE).map(|(t, _)| t.clone())
}

/// Imports the requested `source_ids` of `plugin_id` into new local playlists.
pub async fn run_import(
    host: &Arc<PluginHost>,
    db: &Database,
    plugin_id: &str,
    source_ids: &[String],
    progress: &(dyn Fn(ImportProgress) + Send + Sync),
) -> AppResult<ImportSummary> {
    if source_ids.is_empty() || source_ids.len() > MAX_SOURCES_PER_RUN {
        return Err(AppError::InvalidInput(format!("choose between 1 and {MAX_SOURCES_PER_RUN} sources")));
    }
    let plugin = host.get_import_plugin(plugin_id)?;
    let importer = plugin.as_playlist_import().ok_or_else(|| AppError::InvalidInput("not an importer".into()))?;
    let plugin_name = plugin.manifest().name.clone();
    let available: Vec<ImportSource> = importer.list_sources().await?;

    let mut sources = Vec::new();
    for id in source_ids {
        match available.iter().find(|s| &s.id == id) {
            Some(s) => sources.push(s.clone()),
            None => return Err(AppError::InvalidInput(format!("unknown source: {id}"))),
        }
    }

    let emit = |name: &str, phase: &'static str, done: usize, total: usize| {
        progress(ImportProgress {
            plugin_id: plugin_id.to_string(),
            source_name: name.to_string(),
            phase,
            done: done as u32,
            total: total as u32,
        })
    };

    let mut out = Vec::new();
    for source in sources {
        let mut summary = SourceSummary {
            source_id: source.id.clone(),
            name: source.name.clone(),
            playlist_id: None,
            total: 0,
            matched: 0,
            added: 0,
            duplicates: 0,
            unmatched_count: 0,
            unmatched: Vec::new(),
            truncated: false,
            error: None,
        };

        // 1. Fetch all pages of metadata.
        let mut tracks: Vec<Track> = Vec::new();
        let mut cursor: Option<String> = None;
        let mut fetch_err = None;
        for _ in 0..MAX_PAGES_PER_SOURCE {
            emit(&source.name, "fetching", tracks.len(), source.track_count.unwrap_or(0) as usize);
            match importer.fetch_playlist(&source.id, cursor.as_deref()).await {
                Ok(page) => {
                    tracks.extend(page.tracks);
                    cursor = page.next;
                }
                Err(e) => {
                    fetch_err = Some(e.to_string());
                    break;
                }
            }
            if tracks.len() >= MAX_TRACKS_PER_SOURCE {
                summary.truncated = cursor.is_some() || tracks.len() > MAX_TRACKS_PER_SOURCE;
                tracks.truncate(MAX_TRACKS_PER_SOURCE);
                break;
            }
            if cursor.is_none() {
                break;
            }
        }
        if cursor.is_some() && tracks.len() < MAX_TRACKS_PER_SOURCE && fetch_err.is_none() {
            summary.truncated = true;
        }
        if let Some(e) = fetch_err {
            if tracks.is_empty() {
                summary.error = Some(e);
                out.push(summary);
                continue;
            }
            summary.truncated = true;
        }
        summary.total = tracks.len() as u32;

        // 2. Match against the catalog, a few searches at a time, keeping source order.
        let mut matched: Vec<Option<Track>> = vec![None; tracks.len()];
        let total = tracks.len();
        let mut done = 0usize;
        for chunk_start in (0..total).step_by(SEARCH_CONCURRENCY) {
            let mut set = JoinSet::new();
            for (i, src) in tracks.iter().enumerate().skip(chunk_start).take(SEARCH_CONCURRENCY) {
                let (h, src) = (Arc::clone(host), src.clone());
                set.spawn(async move { (i, match_one(&h, &src).await) });
            }
            while let Some(res) = set.join_next().await {
                if let Ok((i, m)) = res {
                    matched[i] = m;
                }
                done += 1;
            }
            emit(&source.name, "matching", done, total);
        }

        let mut resolved: Vec<Track> = Vec::new();
        for (src, m) in tracks.iter().zip(matched) {
            match m {
                Some(t) => resolved.push(t),
                None => {
                    summary.unmatched_count += 1;
                    if summary.unmatched.len() < MAX_LISTED_UNMATCHED {
                        summary.unmatched.push(UnmatchedTrack { title: src.title.clone(), artists: src.artists.clone() });
                    }
                }
            }
        }
        summary.matched = resolved.len() as u32;

        // 3. Create the local playlist (nothing is created when no track matched).
        if !resolved.is_empty() {
            let title: String = source.name.chars().take(100).collect();
            let desc = format!("Imported from {plugin_name}");
            let created = db.create_user_playlist(&title, Some(&desc))?;
            let (_, added, skipped) = db.add_tracks_to_user_playlist_dedup(&created.id, &resolved, None)?;
            summary.playlist_id = Some(created.id);
            summary.added = added;
            summary.duplicates = skipped;
        }
        emit(&source.name, "done", total, total);
        out.push(summary);
    }
    Ok(ImportSummary { sources: out })
}
