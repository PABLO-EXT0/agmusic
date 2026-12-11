//! Plugin store: registry client, verified install, rollback and auto-update for `.vplugin`
//! packages. Installed plugins live in `<app data>/plugins/<id>/` (see `plugins::js::loader`);
//! staging and rollback directories are dot-prefixed so the loader ignores them.
//! Newly installed or updated plugins are picked up by the loader on the next app start.

pub mod commands;
pub mod install;
pub mod package;
pub mod registry;
pub mod service;
pub mod types;
pub mod updates;

pub use service::StoreService;
pub use types::*;

/// Default (official) registry index. Entries from it must carry a valid signature.
pub const DEFAULT_REGISTRY_URL: &str =
    "https://raw.githubusercontent.com/PABLO-EXT0/vesper-plugins/main/index.json";

/// Minisign public key (base64 of the `.pub` file, same format as the Tauri updater key in
/// `tauri.conf.json`) that signs packages of the official registry. Currently the project's
/// updater key; swap for a dedicated registry key when one exists.
pub const OFFICIAL_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDE4MjZCNTE1REY1RjAxQUUKUldTdUFWL2ZGYlVtR0xBTnczQ3NvMEVaeSsvVFBzRnkzNmc0a3JkQ0FYRXdhVHFQQ0tIbjR4bmQK";

pub const MAX_INDEX_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_PACKAGE_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_UNPACKED_BYTES: u64 = 40 * 1024 * 1024;
pub const MAX_ENTRY_FILE_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_ARCHIVE_ENTRIES: usize = 512;
/// Background update check interval.
pub const UPDATE_CHECK_INTERVAL_SECS: u64 = 6 * 60 * 60;

pub const SETTING_REPOS: &str = "plugin_store.repos";
pub const SETTING_INSTALLED: &str = "plugin_store.installed";
pub const SETTING_AUTO_UPDATE_PREFIX: &str = "plugin_store.auto_update.";

#[cfg(test)]
mod tests;
