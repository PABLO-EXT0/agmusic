use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use agmusic_plugin_api::PluginPermissions;
use reqwest::Client;
use tracing::{info, warn};

use super::install;
use super::package;
use super::registry;
use super::types::*;
use super::updates::{self, Decision};
use super::{
    DEFAULT_REGISTRY_URL, SETTING_AUTO_UPDATE_PREFIX, SETTING_INSTALLED, SETTING_REPOS,
    UPDATE_CHECK_INTERVAL_SECS,
};
use crate::core::Database;
use crate::error::{AppError, AppResult};

/// Install-time policy: the caller must have approved exactly the permissions the registry
/// entry declares, and an id installed from one repo cannot be replaced from another.
pub(crate) fn check_install_allowed(
    existing: Option<&InstalledRecord>,
    repo: &str,
    entry: &IndexEntry,
    approved: &PluginPermissions,
) -> AppResult<()> {
    if let Some(rec) = existing {
        if rec.repo_url != repo {
            return Err(AppError::InvalidInput(format!(
                "`{}` is already installed from a different repository",
                entry.id
            )));
        }
    }
    if *approved != entry.permissions {
        return Err(AppError::InvalidInput(
            "approved permissions do not match the plugin's declared permissions".into(),
        ));
    }
    Ok(())
}

pub struct StoreService {
    db: Arc<Database>,
    plugins_dir: PathBuf,
    app_version: String,
    client: Client,
    /// Serializes install/update/rollback/uninstall.
    lock: tokio::sync::Mutex<()>,
}

fn is_official(url: &str) -> bool {
    url == DEFAULT_REGISTRY_URL
}

impl StoreService {
    pub fn new(db: Arc<Database>, plugins_dir: PathBuf, app_version: &str) -> AppResult<Self> {
        let client = Client::builder()
            .timeout(Duration::from_secs(60))
            .redirect(registry::https_redirect_policy())
            .user_agent(concat!("vesper-plugin-store/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AppError::Download(e.to_string()))?;
        Ok(Self {
            db,
            plugins_dir,
            app_version: app_version.to_string(),
            client,
            lock: tokio::sync::Mutex::new(()),
        })
    }

    // ---- persisted state -------------------------------------------------------------

    pub fn user_repos(&self) -> AppResult<Vec<String>> {
        Ok(match self.db.get_setting(SETTING_REPOS)? {
            Some(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            None => Vec::new(),
        })
    }

    fn save_repos(&self, repos: &[String]) -> AppResult<()> {
        self.db.set_setting(SETTING_REPOS, &serde_json::to_string(repos).unwrap_or_default())
    }

    fn installed(&self) -> AppResult<BTreeMap<String, InstalledRecord>> {
        Ok(match self.db.get_setting(SETTING_INSTALLED)? {
            Some(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            None => BTreeMap::new(),
        })
    }

    fn save_installed(&self, map: &BTreeMap<String, InstalledRecord>) -> AppResult<()> {
        self.db.set_setting(SETTING_INSTALLED, &serde_json::to_string(map).unwrap_or_default())
    }

    /// Per-plugin auto-update flag; defaults to ON when never set.
    pub fn auto_update(&self, id: &str) -> bool {
        match self.db.get_setting(&format!("{SETTING_AUTO_UPDATE_PREFIX}{id}")) {
            Ok(Some(v)) => v != "false",
            _ => true,
        }
    }

    pub fn set_auto_update(&self, id: &str, enabled: bool) -> AppResult<()> {
        install::validate_id(id)?;
        self.db.set_setting(
            &format!("{SETTING_AUTO_UPDATE_PREFIX}{id}"),
            if enabled { "true" } else { "false" },
        )
    }

    // ---- repos -----------------------------------------------------------------------

    pub fn add_repo(&self, url: &str) -> AppResult<()> {
        let url = registry::require_https(url)?.to_string();
        if is_official(&url) {
            return Ok(());
        }
        let mut repos = self.user_repos()?;
        if !repos.contains(&url) {
            repos.push(url);
            self.save_repos(&repos)?;
        }
        Ok(())
    }

    pub fn remove_repo(&self, url: &str) -> AppResult<()> {
        let url = url.trim();
        if is_official(url) {
            return Err(AppError::InvalidInput("the official registry cannot be removed".into()));
        }
        let mut repos = self.user_repos()?;
        let norm = registry::require_https(url).map(|u| u.to_string()).unwrap_or_else(|_| url.to_string());
        repos.retain(|r| *r != norm && r != url);
        self.save_repos(&repos)
    }

    pub fn all_repos(&self) -> AppResult<Vec<String>> {
        let mut v = vec![DEFAULT_REGISTRY_URL.to_string()];
        v.extend(self.user_repos()?);
        Ok(v)
    }

    async fn fetch_all(&self) -> AppResult<Vec<(String, AppResult<Vec<IndexEntry>>)>> {
        let mut out = Vec::new();
        for repo in self.all_repos()? {
            let res = registry::fetch_index(&self.client, &repo).await;
            out.push((repo, res));
        }
        Ok(out)
    }

    // ---- listing ---------------------------------------------------------------------

    pub async fn list(&self) -> AppResult<StoreListing> {
        let installed = self.installed()?;
        let mut entries = Vec::new();
        let mut repos = Vec::new();
        for (repo, res) in self.fetch_all().await? {
            let official = is_official(&repo);
            match res {
                Ok(list) => {
                    for entry in list {
                        let rec = installed.get(&entry.id);
                        let auto = self.auto_update(&entry.id);
                        let (update_available, needs_approval) = match rec {
                            Some(r) if r.repo_url == repo => match updates::decide(r, &entry, auto) {
                                Ok(Decision::UpToDate) | Err(_) => (None, false),
                                Ok(Decision::NeedsApproval(_)) => (Some(entry.version.clone()), true),
                                Ok(_) => (Some(entry.version.clone()), false),
                            },
                            _ => (None, false),
                        };
                        entries.push(StoreEntry {
                            repo_url: repo.clone(),
                            verified: official,
                            installed: rec.is_some_and(|r| r.repo_url == repo),
                            installed_version: rec.map(|r| r.version.clone()),
                            auto_update: auto,
                            update_available,
                            needs_approval,
                            can_rollback: rec.is_some()
                                && install::prev_dir(&self.plugins_dir, &entry.id).is_dir(),
                            entry,
                        });
                    }
                    repos.push(RepoInfo { url: repo, official, verified: official, error: None });
                }
                Err(e) => repos.push(RepoInfo {
                    url: repo,
                    official,
                    verified: official,
                    error: Some(e.to_string()),
                }),
            }
        }
        Ok(StoreListing { entries, repos })
    }

    async fn find_entry(&self, id: &str, repo_url: Option<&str>) -> AppResult<(IndexEntry, String)> {
        for (repo, res) in self.fetch_all().await? {
            if repo_url.is_some_and(|r| r != repo) {
                continue;
            }
            if let Some(e) = res.unwrap_or_default().into_iter().find(|e| e.id == id) {
                return Ok((e, repo));
            }
        }
        Err(AppError::InvalidInput(format!("plugin `{id}` not found in registry")))
    }

    // ---- install / update ------------------------------------------------------------

    /// Downloads, verifies and swaps in `entry`. Caller must hold `lock`.
    async fn install_entry(&self, entry: &IndexEntry, repo: &str) -> AppResult<InstallResult> {
        install::validate_id(&entry.id)?;
        updates::parse_version(&entry.version)?;
        if let Some(min) = &entry.min_app_version {
            if updates::compare_versions(&self.app_version, min)? == Ordering::Less {
                return Err(AppError::InvalidInput(format!(
                    "`{}` requires app >= {min}, running {}",
                    entry.id, self.app_version
                )));
            }
        }
        let data = registry::download_package(&self.client, &entry.download_url).await?;
        package::verify_sha256(&data, &entry.sha256)?;
        let verified = package::check_trust(is_official(repo), entry.signature.as_deref(), &data)?;

        let (staging, manifest) = install::stage(&self.plugins_dir, &entry.id, &entry.version, &data)?;
        // The package must not request more than the index advertised to the user.
        if !updates::added_permissions(&entry.permissions, &manifest.permissions).is_empty() {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(AppError::InvalidInput(
                "package manifest requests permissions not declared in the registry index".into(),
            ));
        }
        let mut map = self.installed()?;
        let previous_version = map.get(&entry.id).map(|r| r.version.clone());
        install::swap_in(&self.plugins_dir, &entry.id, &staging)?;
        map.insert(
            entry.id.clone(),
            InstalledRecord {
                version: manifest.version.clone(),
                repo_url: repo.to_string(),
                verified,
                permissions: manifest.permissions.clone(),
                previous_version,
            },
        );
        self.save_installed(&map)?;
        info!(plugin = %entry.id, version = %entry.version, verified, "installed store plugin");
        Ok(InstallResult { id: entry.id.clone(), version: manifest.version, verified, restart_required: true })
    }

    pub async fn install(
        &self,
        id: &str,
        repo_url: Option<&str>,
        approved: &PluginPermissions,
    ) -> AppResult<InstallResult> {
        let _g = self.lock.lock().await;
        let (entry, repo) = self.find_entry(id, repo_url).await?;
        check_install_allowed(self.installed()?.get(id), &repo, &entry, approved)?;
        self.install_entry(&entry, &repo).await
    }

    /// Applies a pending update. A permission increase requires `approve_permissions`.
    pub async fn update(&self, id: &str, approve_permissions: bool) -> AppResult<InstallResult> {
        let _g = self.lock.lock().await;
        let rec = self
            .installed()?
            .remove(id)
            .ok_or_else(|| AppError::InvalidInput(format!("`{id}` is not installed from the store")))?;
        let (entry, repo) = self.find_entry(id, Some(&rec.repo_url)).await?;
        match updates::decide(&rec, &entry, true)? {
            Decision::UpToDate => Err(AppError::InvalidInput(format!("`{id}` is up to date"))),
            Decision::NeedsApproval(added) if !approve_permissions => Err(AppError::InvalidInput(
                format!("update needs approval for new permissions: {}", added.join(", ")),
            )),
            _ => self.install_entry(&entry, &repo).await,
        }
    }

    /// Checks all repos for updates; applies those allowed by policy when `apply` is set.
    pub async fn check_updates(&self, apply: bool) -> AppResult<Vec<UpdateInfo>> {
        let installed = self.installed()?;
        let mut found = Vec::new();
        if installed.is_empty() {
            return Ok(found);
        }
        let fetched = self.fetch_all().await?;
        for (id, rec) in &installed {
            let Some(entry) = fetched
                .iter()
                .filter(|(r, _)| *r == rec.repo_url)
                .filter_map(|(_, res)| res.as_ref().ok())
                .flatten()
                .find(|e| e.id == *id)
            else {
                continue;
            };
            let decision = match updates::decide(rec, entry, self.auto_update(id)) {
                Ok(d) => d,
                Err(e) => {
                    warn!(plugin = %id, error = %e, "update check skipped");
                    continue;
                }
            };
            let Some(mut status) = decision.status() else { continue };
            let added = match &decision {
                Decision::NeedsApproval(a) => a.clone(),
                _ => Vec::new(),
            };
            if apply && decision == Decision::AutoApply {
                let _g = self.lock.lock().await;
                // Re-read under the lock: the record may have changed since the snapshot.
                let current = self.installed()?;
                if current.get(id).map(|r| (&r.version, &r.repo_url)) != Some((&rec.version, &rec.repo_url)) {
                    continue;
                }
                match self.install_entry(entry, &rec.repo_url).await {
                    Ok(_) => {}
                    Err(e) => {
                        warn!(plugin = %id, error = %e, "auto-update failed");
                        status = UpdateStatus::Available;
                    }
                }
            } else if decision == Decision::AutoApply {
                status = UpdateStatus::Available;
            }
            found.push(UpdateInfo {
                id: id.clone(),
                from_version: rec.version.clone(),
                to_version: entry.version.clone(),
                status,
                added_permissions: added,
            });
        }
        Ok(found)
    }

    pub async fn uninstall(&self, id: &str) -> AppResult<()> {
        let _g = self.lock.lock().await;
        install::remove(&self.plugins_dir, id)?;
        let mut map = self.installed()?;
        map.remove(id);
        self.save_installed(&map)?;
        let _ = self.db.delete_setting(&format!("{SETTING_AUTO_UPDATE_PREFIX}{id}"));
        Ok(())
    }

    pub async fn rollback(&self, id: &str) -> AppResult<InstallResult> {
        let _g = self.lock.lock().await;
        install::rollback(&self.plugins_dir, id)?;
        let manifest = install::read_manifest(&self.plugins_dir, id)?;
        let mut map = self.installed()?;
        let prev_version = install::read_manifest_at(&install::prev_dir(&self.plugins_dir, id))
            .ok()
            .map(|m| m.version);
        let verified = map.get(id).is_some_and(|r| r.verified);
        if let Some(rec) = map.get_mut(id) {
            rec.version = manifest.version.clone();
            rec.permissions = manifest.permissions.clone();
            rec.previous_version = prev_version;
        }
        self.save_installed(&map)?;
        // Do not immediately re-update to the version just rolled back from.
        self.set_auto_update(id, false)?;
        Ok(InstallResult { id: id.to_string(), version: manifest.version, verified, restart_required: true })
    }

    /// Spawns the startup + every-6h background update check (auto-applies per policy).
    pub fn spawn_scheduler(self: &Arc<Self>) {
        let svc = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                match svc.check_updates(true).await {
                    Ok(v) if !v.is_empty() => info!(count = v.len(), "plugin store updates found"),
                    Ok(_) => {}
                    Err(e) => warn!(error = %e, "plugin update check failed"),
                }
                tokio::time::sleep(Duration::from_secs(UPDATE_CHECK_INTERVAL_SECS)).await;
            }
        });
    }
}
