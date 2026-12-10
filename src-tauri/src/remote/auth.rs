//! Pairing codes, device tokens, rate limiting and lockout for the remote control server.
//!
//! * Pairing codes are single-use, expire after [`PAIRING_TTL`], and are redeemed for a
//!   long-lived per-device token.
//! * Only the SHA-256 hash of a token is stored; comparisons are constant-time.
//! * Tokens and codes are never logged.

use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use rand::rngs::OsRng;
use rand::{Rng, RngCore};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use uuid::Uuid;

use crate::core::{Database, RemoteDevice};
use crate::error::{AppError, AppResult};

pub const PAIRING_TTL: Duration = Duration::from_secs(120);
/// Max `/pair` attempts per client IP per [`RATE_WINDOW`].
pub const MAX_ATTEMPTS_PER_WINDOW: usize = 5;
pub const RATE_WINDOW: Duration = Duration::from_secs(60);
/// Consecutive failed redemptions (any IP) before lockout.
pub const MAX_CONSECUTIVE_FAILURES: u32 = 10;
pub const LOCKOUT: Duration = Duration::from_secs(300);
const MAX_DEVICE_NAME_LEN: usize = 64;

/// Unambiguous alphabet (no 0/O/1/I/L) for human-typable codes.
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LEN: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairError {
    /// Too many attempts from this client or server temporarily locked.
    RateLimited { retry_after_secs: u64 },
    /// Code wrong, expired or already used.
    InvalidCode,
    Internal(String),
}

#[derive(Debug, Clone)]
pub struct PairingCode {
    pub code: String,
    pub expires_in_secs: u64,
}

/// Result of a successful pairing. `token` is shown to the client exactly once.
#[derive(Debug, Clone)]
pub struct PairedDevice {
    pub device: RemoteDevice,
    pub token: String,
}

struct ActiveCode {
    code: String,
    expires_at: Instant,
}

#[derive(Default)]
struct Guard {
    active: Option<ActiveCode>,
    attempts: HashMap<IpAddr, VecDeque<Instant>>,
    consecutive_failures: u32,
    locked_until: Option<Instant>,
}

pub struct AuthService {
    db: Arc<Database>,
    guard: Mutex<Guard>,
}

pub fn hash_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn generate_code() -> String {
    let mut rng = OsRng;
    (0..CODE_LEN)
        .map(|_| CODE_ALPHABET[rng.gen_range(0..CODE_ALPHABET.len())] as char)
        .collect()
}

fn normalize_code(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_ascii_uppercase()
}

fn ct_eq_str(a: &str, b: &str) -> bool {
    a.as_bytes().ct_eq(b.as_bytes()).into()
}

impl AuthService {
    pub fn new(db: Arc<Database>) -> Self {
        Self {
            db,
            guard: Mutex::new(Guard::default()),
        }
    }

    /// Creates a new single-use pairing code, replacing any previous one.
    pub fn create_pairing(&self) -> PairingCode {
        self.create_pairing_at(Instant::now())
    }

    pub fn create_pairing_at(&self, now: Instant) -> PairingCode {
        let code = generate_code();
        if let Ok(mut g) = self.guard.lock() {
            g.active = Some(ActiveCode {
                code: code.clone(),
                expires_at: now + PAIRING_TTL,
            });
        }
        PairingCode {
            code,
            expires_in_secs: PAIRING_TTL.as_secs(),
        }
    }

    /// Invalidates any outstanding pairing code (e.g. when the server stops).
    pub fn clear_pairing(&self) {
        if let Ok(mut g) = self.guard.lock() {
            g.active = None;
        }
    }

    pub fn redeem(&self, code: &str, device_name: &str, ip: IpAddr) -> Result<PairedDevice, PairError> {
        self.redeem_at(code, device_name, ip, Instant::now())
    }

    /// Redeems a pairing code for a device token, applying rate limiting and lockout.
    pub fn redeem_at(
        &self,
        code: &str,
        device_name: &str,
        ip: IpAddr,
        now: Instant,
    ) -> Result<PairedDevice, PairError> {
        {
            let mut g = self
                .guard
                .lock()
                .map_err(|_| PairError::Internal("auth lock poisoned".into()))?;

            if let Some(until) = g.locked_until {
                if now < until {
                    return Err(PairError::RateLimited {
                        retry_after_secs: (until - now).as_secs().max(1),
                    });
                }
                g.locked_until = None;
                g.consecutive_failures = 0;
            }

            let attempts = g.attempts.entry(ip).or_default();
            while attempts
                .front()
                .is_some_and(|t| now.saturating_duration_since(*t) >= RATE_WINDOW)
            {
                attempts.pop_front();
            }
            if attempts.len() >= MAX_ATTEMPTS_PER_WINDOW {
                let oldest = *attempts.front().expect("non-empty");
                let wait = RATE_WINDOW.saturating_sub(now.saturating_duration_since(oldest));
                return Err(PairError::RateLimited {
                    retry_after_secs: wait.as_secs().max(1),
                });
            }
            attempts.push_back(now);
            // Opportunistic cleanup of stale IP entries.
            if g.attempts.len() > 256 {
                g.attempts.retain(|_, q| {
                    q.back()
                        .is_some_and(|t| now.saturating_duration_since(*t) < RATE_WINDOW)
                });
            }

            let matched = match &g.active {
                Some(active) if now < active.expires_at => {
                    ct_eq_str(&active.code, &normalize_code(code))
                }
                _ => false,
            };
            if !matched {
                g.consecutive_failures += 1;
                if g.consecutive_failures >= MAX_CONSECUTIVE_FAILURES {
                    g.locked_until = Some(now + LOCKOUT);
                    // Burn the outstanding code: the operator must create a fresh one.
                    g.active = None;
                }
                return Err(PairError::InvalidCode);
            }
            // Single use.
            g.active = None;
            g.consecutive_failures = 0;
        }

        let name: String = device_name
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(MAX_DEVICE_NAME_LEN)
            .collect();
        let name = if name.is_empty() { "Remote device".to_string() } else { name };
        let token = generate_token();
        let device = RemoteDevice {
            id: Uuid::new_v4().to_string(),
            name,
            created_at: Utc::now().timestamp(),
            last_seen: None,
        };
        self.db
            .insert_remote_device(&device, &hash_token(&token))
            .map_err(|e| PairError::Internal(e.to_string()))?;
        Ok(PairedDevice { device, token })
    }

    /// Validates a device token in constant time per stored hash and records `last_seen`.
    pub fn validate_token(&self, token: &str) -> Option<RemoteDevice> {
        if token.is_empty() || token.len() > 256 {
            return None;
        }
        let presented = hash_token(token);
        let hashes = self.db.list_remote_token_hashes().ok()?;
        let mut found: Option<String> = None;
        for (id, stored) in &hashes {
            // No early exit so timing does not reveal the matching position.
            if ct_eq_str(stored, &presented) {
                found = Some(id.clone());
            }
        }
        let id = found?;
        let _ = self.db.touch_remote_device(&id, Utc::now().timestamp());
        self.db.get_remote_device(&id).ok().flatten()
    }

    pub fn list_devices(&self) -> AppResult<Vec<RemoteDevice>> {
        self.db.list_remote_devices()
    }

    pub fn revoke(&self, id: &str) -> AppResult<bool> {
        if id.is_empty() {
            return Err(AppError::InvalidInput("device id required".into()));
        }
        self.db.delete_remote_device(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn svc() -> AuthService {
        AuthService::new(Arc::new(Database::open_in_memory().unwrap()))
    }

    fn ip(n: u8) -> IpAddr {
        IpAddr::from([192, 168, 1, n])
    }

    #[test]
    fn code_is_single_use() {
        let a = svc();
        let c = a.create_pairing();
        let paired = a.redeem(&c.code, "Phone", ip(2)).unwrap();
        assert_eq!(paired.device.name, "Phone");
        assert_eq!(a.redeem(&c.code, "Phone", ip(2)).unwrap_err(), PairError::InvalidCode);
    }

    #[test]
    fn code_is_case_and_space_insensitive() {
        let a = svc();
        let c = a.create_pairing();
        let messy = format!(" {}-{} ", &c.code[..4].to_lowercase(), &c.code[4..]);
        assert!(a.redeem(&messy, "P", ip(2)).is_ok());
    }

    #[test]
    fn code_expires_after_ttl() {
        let a = svc();
        let t0 = Instant::now();
        let c = a.create_pairing_at(t0);
        let err = a
            .redeem_at(&c.code, "P", ip(2), t0 + PAIRING_TTL + Duration::from_secs(1))
            .unwrap_err();
        assert_eq!(err, PairError::InvalidCode);
        let c = a.create_pairing_at(t0);
        assert!(a.redeem_at(&c.code, "P", ip(2), t0 + PAIRING_TTL - Duration::from_secs(1)).is_ok());
    }

    #[test]
    fn new_pairing_replaces_old_code() {
        let a = svc();
        let c1 = a.create_pairing();
        let c2 = a.create_pairing();
        assert_ne!(c1.code, c2.code);
        assert_eq!(a.redeem(&c1.code, "P", ip(2)).unwrap_err(), PairError::InvalidCode);
        assert!(a.redeem(&c2.code, "P", ip(3)).is_ok());
    }

    #[test]
    fn token_validation_and_revocation() {
        let a = svc();
        let c = a.create_pairing();
        let p = a.redeem(&c.code, "Phone", ip(2)).unwrap();
        assert_eq!(p.token.len(), 64);
        let dev = a.validate_token(&p.token).expect("valid");
        assert_eq!(dev.id, p.device.id);
        assert!(a.validate_token("").is_none());
        assert!(a.validate_token("deadbeef").is_none());
        assert!(a.validate_token(&"0".repeat(64)).is_none());
        // Plain token is never stored.
        let hashes = a.db.list_remote_token_hashes().unwrap();
        assert!(hashes.iter().all(|(_, h)| h != &p.token));
        assert!(a.revoke(&p.device.id).unwrap());
        assert!(a.validate_token(&p.token).is_none());
    }

    #[test]
    fn rate_limit_per_ip_then_recovers() {
        let a = svc();
        let t0 = Instant::now();
        a.create_pairing_at(t0);
        for _ in 0..MAX_ATTEMPTS_PER_WINDOW {
            assert_eq!(a.redeem_at("WRONG", "P", ip(9), t0).unwrap_err(), PairError::InvalidCode);
        }
        assert!(matches!(
            a.redeem_at("WRONG", "P", ip(9), t0).unwrap_err(),
            PairError::RateLimited { .. }
        ));
        // A different client is not affected.
        assert_eq!(a.redeem_at("WRONG", "P", ip(10), t0).unwrap_err(), PairError::InvalidCode);
        // After the window the first client can try again.
        assert_eq!(
            a.redeem_at("WRONG", "P", ip(9), t0 + RATE_WINDOW + Duration::from_secs(1)).unwrap_err(),
            PairError::InvalidCode
        );
    }

    #[test]
    fn lockout_after_repeated_failures_burns_code() {
        let a = svc();
        let t0 = Instant::now();
        let c = a.create_pairing_at(t0);
        for i in 0..MAX_CONSECUTIVE_FAILURES {
            let r = a.redeem_at("WRONG", "P", ip(i as u8 + 20), t0);
            assert_eq!(r.unwrap_err(), PairError::InvalidCode);
        }
        // Even the correct code from a fresh IP is refused while locked out.
        assert!(matches!(
            a.redeem_at(&c.code, "P", ip(100), t0 + Duration::from_secs(1)).unwrap_err(),
            PairError::RateLimited { .. }
        ));
        // After lockout, the burned code is still invalid.
        let later = t0 + LOCKOUT + Duration::from_secs(1);
        assert_eq!(a.redeem_at(&c.code, "P", ip(100), later).unwrap_err(), PairError::InvalidCode);
        let c2 = a.create_pairing_at(later);
        assert!(a.redeem_at(&c2.code, "P", ip(100), later).is_ok());
    }

    #[test]
    fn device_name_is_sanitized() {
        let a = svc();
        let c = a.create_pairing();
        let p = a.redeem(&c.code, &format!("\n{}", "x".repeat(200)), ip(2)).unwrap();
        assert_eq!(p.device.name.len(), MAX_DEVICE_NAME_LEN);
        let c = a.create_pairing();
        let p = a.redeem(&c.code, "   ", ip(2)).unwrap();
        assert_eq!(p.device.name, "Remote device");
    }

    #[test]
    fn hash_is_stable_hex_sha256() {
        assert_eq!(
            hash_token("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
