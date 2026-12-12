//! Installed (third-party) plugins: JavaScript executed in a QuickJS sandbox.

mod backend;
mod js_plugin;
mod loader;
pub mod sandbox;

pub use backend::AppHostBackend;
pub(crate) use backend::PublicOnlyResolver;
pub use js_plugin::JsPlugin;
pub use loader::{load_installed_plugins, LoadOutcome, LoadReport, MAX_ENTRY_BYTES};
pub use sandbox::{FetchRequest, FetchResponse, HostBackend};

#[cfg(test)]
mod tests;
