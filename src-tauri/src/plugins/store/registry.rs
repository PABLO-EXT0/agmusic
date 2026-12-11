//! Registry index and package downloads (https only, size-capped).

use reqwest::Client;

use super::types::{IndexEntry, IndexFile};
use super::{MAX_INDEX_BYTES, MAX_PACKAGE_BYTES};
use crate::error::{AppError, AppResult};

/// Reads a response body chunk by chunk, aborting once `max` bytes are exceeded.
async fn read_capped(mut resp: reqwest::Response, max: usize) -> AppResult<Vec<u8>> {
    if resp.content_length().is_some_and(|l| l > max as u64) {
        return Err(AppError::Download("response too large".into()));
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| AppError::Download(e.to_string()))? {
        if out.len() + chunk.len() > max {
            return Err(AppError::Download("response too large".into()));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

pub fn require_https(url: &str) -> AppResult<url::Url> {
    let parsed = url::Url::parse(url.trim())
        .map_err(|e| AppError::InvalidInput(format!("invalid url `{url}`: {e}")))?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err(AppError::InvalidInput("only https urls are allowed".into()));
    }
    Ok(parsed)
}

async fn get(client: &Client, url: &str, max: usize) -> AppResult<Vec<u8>> {
    let url = require_https(url)?;
    let resp = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| AppError::Download(e.to_string()))?;
    read_capped(resp, max).await
}

pub fn parse_index(bytes: &[u8]) -> AppResult<Vec<IndexEntry>> {
    let file: IndexFile = serde_json::from_slice(bytes)
        .map_err(|e| AppError::InvalidInput(format!("invalid registry index: {e}")))?;
    let entries = file.into_entries();
    for e in &entries {
        super::install::validate_id(&e.id)?;
    }
    Ok(entries)
}

pub async fn fetch_index(client: &Client, url: &str) -> AppResult<Vec<IndexEntry>> {
    parse_index(&get(client, url, MAX_INDEX_BYTES).await?)
}

pub async fn download_package(client: &Client, url: &str) -> AppResult<Vec<u8>> {
    get(client, url, MAX_PACKAGE_BYTES).await
}

/// Redirect policy for registry clients: follow a few redirects, but only to https.
pub fn https_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.url().scheme() != "https" {
            attempt.error("redirect to a non-https url")
        } else if attempt.previous().len() >= 5 {
            attempt.error("too many redirects")
        } else {
            attempt.follow()
        }
    })
}
