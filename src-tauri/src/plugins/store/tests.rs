use std::cmp::Ordering;
use std::io::Write;

use agmusic_plugin_api::PluginPermissions;

use super::install;
use super::package::*;
use super::types::{IndexEntry, InstalledRecord};
use super::updates::*;

fn zip_with(files: &[(&str, &str)]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    for (name, body) in files {
        w.start_file(*name, opts).unwrap();
        w.write_all(body.as_bytes()).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn plugin_zip(id: &str, version: &str) -> Vec<u8> {
    let manifest = format!(
        r#"{{"id":"{id}","name":"T","version":"{version}","description":"d","author":"a",
        "capabilities":["lyrics"],"apiVersion":2,"entry":"main.js"}}"#
    );
    zip_with(&[("plugin.json", &manifest), ("main.js", "// js")])
}

fn tmp(name: &str) -> std::path::PathBuf {
    let p = std::env::temp_dir().join(format!("vstore-{name}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn entry(version: &str, perms: PluginPermissions) -> IndexEntry {
    IndexEntry {
        id: "p".into(),
        name: "P".into(),
        version: version.into(),
        description: String::new(),
        author: String::new(),
        capabilities: vec![],
        permissions: perms,
        min_app_version: None,
        download_url: "https://example.com/p.vplugin".into(),
        sha256: String::new(),
        signature: None,
        changelog: None,
    }
}

fn record(version: &str, perms: PluginPermissions) -> InstalledRecord {
    InstalledRecord {
        version: version.into(),
        repo_url: "r".into(),
        verified: true,
        permissions: perms,
        previous_version: None,
    }
}

#[test]
fn semver_compare() {
    assert_eq!(compare_versions("1.2.3", "1.2.4").unwrap(), Ordering::Less);
    assert_eq!(compare_versions("1.10.0", "1.9.9").unwrap(), Ordering::Greater);
    assert_eq!(compare_versions("v2.0.0", "2.0.0").unwrap(), Ordering::Equal);
    assert_eq!(compare_versions("1.0.0-beta.1", "1.0.0").unwrap(), Ordering::Less);
    assert!(compare_versions("nope", "1.0.0").is_err());
}

#[test]
fn hash_mismatch_rejected() {
    let data = plugin_zip("p", "1.0.0");
    assert!(verify_sha256(&data, &sha256_hex(&data)).is_ok());
    assert!(verify_sha256(&data, &"0".repeat(64)).is_err());
}

#[test]
fn zip_slip_rejected() {
    for name in ["../evil.txt", "a/../../evil.txt", "/etc/passwd", "a\\..\\b"] {
        assert!(safe_entry_path(name).is_err(), "{name}");
    }
    assert!(safe_entry_path("sub/dir/ok.js").is_ok());

    let evil = zip_with(&[("plugin.json", "{}"), ("../evil.txt", "x")]);
    let dest = tmp("slip");
    assert!(extract_package(&evil, &dest).is_err());
    assert!(!dest.parent().unwrap().join("evil.txt").exists());
    let _ = std::fs::remove_dir_all(&dest);
}

#[test]
fn official_requires_signature_third_party_unverified() {
    let data = b"data";
    assert!(check_trust_with(super::OFFICIAL_PUBKEY, true, None, data).is_err());
    assert!(check_trust_with(super::OFFICIAL_PUBKEY, true, Some("garbage"), data).is_err());
    assert_eq!(check_trust_with(super::OFFICIAL_PUBKEY, false, None, data).unwrap(), false);
}

#[test]
fn permission_increase_blocks_auto_update() {
    let base = PluginPermissions { network: vec!["a.com".into()], ..Default::default() };
    let rec = record("1.0.0", base.clone());

    // Same permissions: auto-applies when enabled, otherwise just available.
    assert_eq!(decide(&rec, &entry("1.1.0", base.clone()), true).unwrap(), Decision::AutoApply);
    assert_eq!(decide(&rec, &entry("1.1.0", base.clone()), false).unwrap(), Decision::Available);
    assert_eq!(decide(&rec, &entry("1.0.0", base.clone()), true).unwrap(), Decision::UpToDate);

    // New host or new flag: needs approval even with auto-update on.
    let more_net = PluginPermissions { network: vec!["a.com".into(), "b.com".into()], ..base.clone() };
    assert!(matches!(
        decide(&rec, &entry("1.1.0", more_net), true).unwrap(),
        Decision::NeedsApproval(a) if a == vec!["network:b.com".to_string()]
    ));
    let secrets = PluginPermissions { secrets: true, ..base.clone() };
    assert!(matches!(decide(&rec, &entry("1.1.0", secrets), true).unwrap(), Decision::NeedsApproval(_)));

    // Fewer permissions is fine.
    assert_eq!(
        decide(&rec, &entry("1.1.0", PluginPermissions::default()), true).unwrap(),
        Decision::AutoApply
    );
}

#[test]
fn stage_swap_and_rollback() {
    let root = tmp("swap");
    let (s1, _) = install::stage(&root, "p", "1.0.0", &plugin_zip("p", "1.0.0")).unwrap();
    install::swap_in(&root, "p", &s1).unwrap();
    let (s2, _) = install::stage(&root, "p", "2.0.0", &plugin_zip("p", "2.0.0")).unwrap();
    install::swap_in(&root, "p", &s2).unwrap();
    assert_eq!(install::read_manifest(&root, "p").unwrap().version, "2.0.0");
    install::rollback(&root, "p").unwrap();
    assert_eq!(install::read_manifest(&root, "p").unwrap().version, "1.0.0");
    // Mismatched manifest id is rejected and leaves no staging dir behind.
    assert!(install::stage(&root, "other", "1.0.0", &plugin_zip("p", "1.0.0")).is_err());
    assert!(std::fs::read_dir(&root)
        .unwrap()
        .flatten()
        .all(|e| !e.file_name().to_string_lossy().starts_with(".staging-other")));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn zip_entry_names_with_colon_rejected() {
    assert!(safe_entry_path("C:evil.js").is_err());
    assert!(safe_entry_path("dir/a:b").is_err());
    assert!(safe_entry_path("dir/ok.js").is_ok());
}

#[test]
fn install_requires_matching_permissions_and_same_repo() {
    use super::service::check_install_allowed;
    let declared = PluginPermissions { secrets: true, ..Default::default() };
    let e = entry("1.0.0", declared.clone());
    assert!(check_install_allowed(None, "https://a/", &e, &declared).is_ok());
    assert!(check_install_allowed(None, "https://a/", &e, &PluginPermissions::default()).is_err());
    let rec = InstalledRecord {
        version: "1.0.0".into(),
        repo_url: "https://a/".into(),
        verified: false,
        permissions: declared.clone(),
        previous_version: None,
    };
    assert!(check_install_allowed(Some(&rec), "https://a/", &e, &declared).is_ok());
    assert!(check_install_allowed(Some(&rec), "https://b/", &e, &declared).is_err());
}
