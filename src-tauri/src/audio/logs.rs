use std::collections::VecDeque;
use std::sync::Mutex;

use chrono::Utc;
use serde::{Deserialize, Serialize};

const MAX_LOG_ENTRIES: usize = 300;

/// Single structured diagnostic entry emitted by the playback engine.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackLogEntry {
    pub timestamp: i64,
    pub level: String,
    pub category: String,
    pub message: String,
}

/// Thread-safe bounded ring buffer holding up to 300 recent playback log entries.
#[derive(Debug, Default)]
pub struct PlaybackLogBuffer {
    entries: Mutex<VecDeque<PlaybackLogEntry>>,
}

impl PlaybackLogBuffer {
    /// Creates an empty [`PlaybackLogBuffer`].
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(VecDeque::with_capacity(MAX_LOG_ENTRIES)),
        }
    }

    /// Appends a timestamped log entry, evicting the oldest entry when full.
    pub fn push(
        &self,
        level: impl Into<String>,
        category: impl Into<String>,
        message: impl Into<String>,
    ) {
        let entry = PlaybackLogEntry {
            timestamp: Utc::now().timestamp(),
            level: level.into(),
            category: category.into(),
            message: message.into(),
        };
        if let Ok(mut guard) = self.entries.lock() {
            if guard.len() >= MAX_LOG_ENTRIES {
                guard.pop_front();
            }
            guard.push_back(entry);
        }
    }

    /// Returns all buffered log entries in chronological order.
    pub fn list(&self) -> Vec<PlaybackLogEntry> {
        self.entries
            .lock()
            .map(|guard| guard.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// Removes all buffered log entries.
    pub fn clear(&self) {
        if let Ok(mut guard) = self.entries.lock() {
            guard.clear();
        }
    }
}

/// Metadata describing an audio output device available on desktop or Android.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub is_default: bool,
    pub is_active: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buffer_caps_at_300_entries_and_clears() {
        let buf = PlaybackLogBuffer::new();
        for i in 0..350 {
            buf.push("info", "playback", format!("entry-{i}"));
        }
        let entries = buf.list();
        assert_eq!(entries.len(), MAX_LOG_ENTRIES);
        assert_eq!(entries.first().unwrap().message, "entry-50");
        assert_eq!(entries.last().unwrap().message, "entry-349");

        let json = serde_json::to_value(&entries[0]).unwrap();
        assert!(json.get("timestamp").is_some());
        assert_eq!(json["level"], "info");
        assert_eq!(json["category"], "playback");

        buf.clear();
        assert!(buf.list().is_empty());
    }
}
