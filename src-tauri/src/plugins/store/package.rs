//! Package verification (sha256, minisign) and safe extraction of `.vplugin` zips.

use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};

use minisign_verify::{PublicKey, Signature};
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use super::{MAX_ARCHIVE_ENTRIES, MAX_ENTRY_FILE_BYTES, MAX_UNPACKED_BYTES, OFFICIAL_PUBKEY};
use crate::error::{AppError, AppResult};

fn bad(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn verify_sha256(data: &[u8], expected: &str) -> AppResult<()> {
    let actual = sha256_hex(data);
    if actual.eq_ignore_ascii_case(expected.trim()) {
        Ok(())
    } else {
        Err(bad(format!("sha256 mismatch: expected {}, got {actual}", expected.trim())))
    }
}

fn decode_minisign_text(raw: &str) -> AppResult<String> {
    use base64::Engine;
    let raw = raw.trim();
    if raw.starts_with("untrusted comment:") {
        return Ok(raw.to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| bad(format!("invalid base64 minisign data: {e}")))?;
    String::from_utf8(bytes).map_err(|e| bad(format!("invalid minisign data: {e}")))
}

/// Verifies `data` against a minisign signature with the given public key.
pub fn verify_signature_with(pubkey: &str, signature: &str, data: &[u8]) -> AppResult<()> {
    let pk = PublicKey::decode(&decode_minisign_text(pubkey)?)
        .map_err(|e| bad(format!("invalid public key: {e}")))?;
    let sig = Signature::decode(&decode_minisign_text(signature)?)
        .map_err(|e| bad(format!("invalid signature: {e}")))?;
    pk.verify(data, &sig, false)
        .map_err(|e| bad(format!("signature verification failed: {e}")))
}

/// Applies the trust policy. Official repo: signature mandatory and must verify (returns
/// `Ok(true)`). Third-party repo: allowed but never verified (`Ok(false)`).
pub fn check_trust(official: bool, signature: Option<&str>, data: &[u8]) -> AppResult<bool> {
    check_trust_with(OFFICIAL_PUBKEY, official, signature, data)
}

pub fn check_trust_with(
    pubkey: &str,
    official: bool,
    signature: Option<&str>,
    data: &[u8],
) -> AppResult<bool> {
    if !official {
        return Ok(false);
    }
    let sig = signature
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad("official registry packages must be signed"))?;
    verify_signature_with(pubkey, sig, data)?;
    Ok(true)
}

/// Maps an archive entry name to a relative path, rejecting anything that could escape the
/// extraction root (absolute paths, `..`, drive prefixes, backslashes, NUL).
pub fn safe_entry_path(name: &str) -> AppResult<PathBuf> {
    if name.is_empty() || name.contains('\0') || name.contains('\\') || name.contains(':') {
        return Err(bad(format!("unsafe archive entry name `{name}`")));
    }
    let mut out = PathBuf::new();
    for comp in Path::new(name).components() {
        match comp {
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            _ => return Err(bad(format!("unsafe archive entry path `{name}` (zip-slip)"))),
        }
    }
    if out.as_os_str().is_empty() {
        return Err(bad(format!("unsafe archive entry name `{name}`")));
    }
    Ok(out)
}

/// Extracts a `.vplugin` zip into `dest` (must exist and be empty), enforcing entry-count,
/// per-file and total size limits (measured on actual bytes, not declared sizes).
pub fn extract_package(data: &[u8], dest: &Path) -> AppResult<()> {
    let mut archive =
        ZipArchive::new(Cursor::new(data)).map_err(|e| bad(format!("invalid zip: {e}")))?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err(bad("archive has too many entries"));
    }
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| bad(format!("invalid zip entry: {e}")))?;
        let name = file
            .name()
            .map(|n| n.into_owned())
            .map_err(|e| bad(format!("unsafe archive entry name: {e}")))?;
        let rel = safe_entry_path(&name)?;
        if let Some(mode) = file.unix_mode() {
            if mode & 0o170000 == 0o120000 {
                return Err(bad(format!("symlink entry `{}` not allowed", name)));
            }
        }
        let target = dest.join(&rel);
        if file.is_dir() {
            fs::create_dir_all(&target).map_err(|e| bad(e.to_string()))?;
            continue;
        }
        if file.size() > MAX_ENTRY_FILE_BYTES {
            return Err(bad(format!("entry `{}` too large", name)));
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| bad(e.to_string()))?;
        }
        let mut buf = Vec::new();
        (&mut file)
            .take(MAX_ENTRY_FILE_BYTES + 1)
            .read_to_end(&mut buf)
            .map_err(|e| bad(format!("read `{}`: {e}", name)))?;
        if buf.len() as u64 > MAX_ENTRY_FILE_BYTES {
            return Err(bad(format!("entry `{}` too large", name)));
        }
        total += buf.len() as u64;
        if total > MAX_UNPACKED_BYTES {
            return Err(bad("archive unpacks to too much data"));
        }
        let mut out = fs::File::create(&target).map_err(|e| bad(e.to_string()))?;
        out.write_all(&buf).map_err(|e| bad(e.to_string()))?;
    }
    Ok(())
}
