//! Semver comparison and update policy.

use std::cmp::Ordering;

use agmusic_plugin_api::PluginPermissions;
use semver::Version;

use super::types::{IndexEntry, InstalledRecord, UpdateStatus};
use crate::error::{AppError, AppResult};

pub fn parse_version(v: &str) -> AppResult<Version> {
    Version::parse(v.trim().trim_start_matches('v'))
        .map_err(|e| AppError::InvalidInput(format!("invalid version `{v}`: {e}")))
}

/// Compares two semver strings.
pub fn compare_versions(a: &str, b: &str) -> AppResult<Ordering> {
    Ok(parse_version(a)?.cmp(&parse_version(b)?))
}

/// Lists permissions present in `new` but not granted by `old` (empty = no increase).
pub fn added_permissions(old: &PluginPermissions, new: &PluginPermissions) -> Vec<String> {
    let mut added = Vec::new();
    for host in &new.network {
        let h = host.trim().to_ascii_lowercase();
        if !old.network.iter().any(|o| o.trim().eq_ignore_ascii_case(&h)) {
            added.push(format!("network:{h}"));
        }
    }
    for (name, was, now) in [
        ("secrets", old.secrets, new.secrets),
        ("libraryRead", old.library_read, new.library_read),
        ("libraryWrite", old.library_write, new.library_write),
        ("playlistWrite", old.playlist_write, new.playlist_write),
        ("playbackControl", old.playback_control, new.playback_control),
    ] {
        if now && !was {
            added.push(name.to_string());
        }
    }
    added
}

/// Decision for one installed plugin against an index entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    UpToDate,
    /// Newer version exists but is not auto-applied (auto-update off).
    Available,
    /// Newer version needs permission re-approval.
    NeedsApproval(Vec<String>),
    /// Newer version may be applied automatically.
    AutoApply,
}

pub fn decide(
    installed: &InstalledRecord,
    entry: &IndexEntry,
    auto_update: bool,
) -> AppResult<Decision> {
    if compare_versions(&entry.version, &installed.version)? != Ordering::Greater {
        return Ok(Decision::UpToDate);
    }
    let added = added_permissions(&installed.permissions, &entry.permissions);
    if !added.is_empty() {
        return Ok(Decision::NeedsApproval(added));
    }
    Ok(if auto_update { Decision::AutoApply } else { Decision::Available })
}

impl Decision {
    pub fn status(&self) -> Option<UpdateStatus> {
        match self {
            Self::UpToDate => None,
            Self::Available => Some(UpdateStatus::Available),
            Self::NeedsApproval(_) => Some(UpdateStatus::NeedsApproval),
            Self::AutoApply => Some(UpdateStatus::Applied),
        }
    }
}

#[cfg(test)]
mod playlist_write_tests {
    use super::*;

    #[test]
    fn adding_playlist_write_is_a_permission_increase() {
        let old = PluginPermissions::default();
        let new = PluginPermissions { playlist_write: true, ..Default::default() };
        assert_eq!(added_permissions(&old, &new), vec!["playlistWrite".to_string()]);
        assert!(added_permissions(&new, &new).is_empty());
    }
}
