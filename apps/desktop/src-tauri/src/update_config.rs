//! Whether this build checks for updates (#129), decided from the bundled config alone, before the app starts.
//!
//! The updater is on only when all of these hold, and otherwise off without a word to the person (no check, no
//! dialog; one log line says why):
//! - the build is a release: its version is x.y.z and not 0.0.0 (a local `cargo tauri dev` / `build` is 0.0.0);
//! - `plugins.updater.pubkey` in the config, or else `INSPA_UPDATER_PUBKEY` when the shell was compiled, is a
//!   public key (`tauri signer generate` prints it: base64 text). The release workflow merges it into the config
//!   only when the signing key secret exists, so a build without the secret has no key and no updater;
//! - `plugins.updater.endpoints` lists at least one endpoint, each https, or http on loopback with
//!   `dangerousInsecureTransportProtocol` (a local `latest.json` for testing, apps/desktop/README.md).
//!
//! No Tauri types here, so `cargo test` covers it on any machine.

use serde_json::Value;

/// Where released builds look for the next version: the newest published (not draft) release's manifest.
pub const ENDPOINT: &str = "https://github.com/bradtestingorganization/inspa/releases/latest/download/latest.json";

/// What the updater plugin is built with when it is on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    pub pubkey: String,
    pub endpoints: Vec<url::Url>,
}

/// Why the updater is off. Logged once at start; never shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Off {
    /// Version 0.0.0, missing or not x.y.z: a local build, not a release.
    DevBuild(String),
    /// No public key in the config or the build environment: the release had no updater signing key.
    NoKey,
    /// A key is there but is not base64 text.
    BadKey,
    /// No usable endpoint.
    NoEndpoint(String),
}

impl std::fmt::Display for Off {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Off::DevBuild(v) => write!(f, "version {v:?} is not a release"),
            Off::NoKey => write!(f, "no updater public key in this build"),
            Off::BadKey => write!(f, "the updater public key is not base64 text"),
            Off::NoEndpoint(why) => write!(f, "no usable update endpoint: {why}"),
        }
    }
}

/// A released version: x.y.z, numbers only, not 0.0.0.
pub fn release_version(v: &str) -> Option<(u64, u64, u64)> {
    let mut parts = v.split('.');
    let mut next = || parts.next().filter(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())).and_then(|p| p.parse::<u64>().ok());
    let (a, b, c) = (next()?, next()?, next()?);
    if parts.next().is_some() || (a, b, c) == (0, 0, 0) {
        return None;
    }
    Some((a, b, c))
}

/// Base64 text, as `tauri signer generate` prints a public key (the minisign key file, base64-encoded).
fn is_key(k: &str) -> bool {
    k.len() >= 40 && k.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
}

fn endpoint(raw: &str, insecure_ok: bool) -> Result<url::Url, String> {
    let u = url::Url::parse(raw).map_err(|e| format!("{raw:?}: {e}"))?;
    match u.scheme() {
        "https" if u.host_str().is_some_and(|h| !h.is_empty()) => Ok(u),
        "http" if insecure_ok && is_loopback(&u) => Ok(u),
        "http" if insecure_ok => Err(format!("{raw:?}: http only on loopback")),
        "http" => Err(format!("{raw:?}: http needs dangerousInsecureTransportProtocol (loopback testing only)")),
        _ => Err(format!("{raw:?}: not https")),
    }
}

fn is_loopback(u: &url::Url) -> bool {
    match u.host() {
        Some(url::Host::Domain(d)) => d == "localhost",
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// On or off, from the app's version, its `plugins.updater` config and the compile-time `INSPA_UPDATER_PUBKEY`.
pub fn decide(version: Option<&str>, config: Option<&Value>, build_pubkey: Option<&str>) -> Result<Settings, Off> {
    let v = version.unwrap_or("");
    if release_version(v).is_none() {
        return Err(Off::DevBuild(v.to_owned()));
    }
    let cfg = config.and_then(Value::as_object);
    let from_config = cfg.and_then(|c| c.get("pubkey")).and_then(Value::as_str).map(str::trim).filter(|k| !k.is_empty());
    let pubkey = from_config.or_else(|| build_pubkey.map(str::trim).filter(|k| !k.is_empty())).ok_or(Off::NoKey)?;
    if !is_key(pubkey) {
        return Err(Off::BadKey);
    }
    let insecure_ok = cfg.and_then(|c| c.get("dangerousInsecureTransportProtocol")).and_then(Value::as_bool).unwrap_or(false);
    let list = cfg.and_then(|c| c.get("endpoints")).and_then(Value::as_array).ok_or_else(|| Off::NoEndpoint("plugins.updater.endpoints is missing".into()))?;
    if list.is_empty() {
        return Err(Off::NoEndpoint("plugins.updater.endpoints is empty".into()));
    }
    let endpoints = list
        .iter()
        .map(|e| e.as_str().ok_or_else(|| format!("{e} is not a string")).and_then(|s| endpoint(s, insecure_ok)))
        .collect::<Result<Vec<_>, _>>()
        .map_err(Off::NoEndpoint)?;
    Ok(Settings { pubkey: pubkey.to_owned(), endpoints })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Shaped like `tauri signer generate`'s output, made at run time: never a real key in the repo.
    fn key() -> String {
        "dW50cnVzdGVkIGNvbW1lbnQ6IG".to_owned() + &"QUJD".repeat(12)
    }

    fn cfg(pubkey: &str) -> Value {
        json!({ "pubkey": pubkey, "endpoints": [ENDPOINT] })
    }

    #[test]
    fn on_for_a_release_with_a_key_and_the_github_endpoint() {
        let s = decide(Some("1.2.3"), Some(&cfg(&key())), None).unwrap();
        assert_eq!(s.pubkey, key());
        assert_eq!(s.endpoints.iter().map(url::Url::as_str).collect::<Vec<_>>(), [ENDPOINT]);
    }

    #[test]
    fn off_without_a_key_which_is_what_the_repo_config_ships() {
        let shipped: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &shipped["plugins"]["updater"];
        assert_eq!(updater["endpoints"], json!([ENDPOINT]), "tauri.conf.json points at the latest release's latest.json");
        assert_eq!(decide(Some("1.2.3"), Some(updater), None), Err(Off::NoKey));
        assert_eq!(decide(Some("1.2.3"), Some(&cfg("  ")), Some("")), Err(Off::NoKey));
        assert_eq!(decide(Some("1.2.3"), None, None), Err(Off::NoKey));
    }

    #[test]
    fn the_build_time_key_fills_in_when_the_config_has_none() {
        assert_eq!(decide(Some("1.2.3"), Some(&cfg("")), Some(&key())).unwrap().pubkey, key());
        let other = key().replace('Q', "R");
        assert_eq!(decide(Some("1.2.3"), Some(&cfg(&other)), Some(&key())).unwrap().pubkey, other, "the config wins");
    }

    #[test]
    fn off_for_local_builds() {
        for v in [None, Some(""), Some("0.0.0"), Some("1.2"), Some("1.2.3.4"), Some("1.2.x"), Some("v1.2.3"), Some("1.2.3-beta")] {
            assert!(matches!(decide(v, Some(&cfg(&key())), None), Err(Off::DevBuild(_))), "{v:?}");
        }
        assert_eq!(release_version("0.4.0"), Some((0, 4, 0)));
        assert_eq!(release_version("10.0.12"), Some((10, 0, 12)));
    }

    #[test]
    fn off_for_a_key_that_is_not_base64_text() {
        for k in ["short", &format!("untrusted comment: {} public key\nRWQ", "minisign"), &format!("{}!", key())] {
            assert_eq!(decide(Some("1.0.0"), Some(&cfg(k)), None), Err(Off::BadKey), "{k:?}");
        }
    }

    #[test]
    fn endpoints_are_https_or_loopback_http_when_asked_for() {
        let with = |endpoints: Value, insecure: bool| decide(Some("1.0.0"), Some(&json!({ "pubkey": key(), "endpoints": endpoints, "dangerousInsecureTransportProtocol": insecure })), None);
        assert!(matches!(with(json!([]), false), Err(Off::NoEndpoint(_))));
        assert!(matches!(decide(Some("1.0.0"), Some(&json!({ "pubkey": key() })), None), Err(Off::NoEndpoint(_))));
        assert!(matches!(with(json!(["http://127.0.0.1:8123/latest.json"]), false), Err(Off::NoEndpoint(_))));
        assert!(matches!(with(json!(["http://example.com/latest.json"]), true), Err(Off::NoEndpoint(_))));
        assert!(matches!(with(json!(["file:///tmp/latest.json"]), true), Err(Off::NoEndpoint(_))));
        assert!(matches!(with(json!(["not a url"]), false), Err(Off::NoEndpoint(_))));
        assert!(matches!(with(json!([ENDPOINT, 7]), false), Err(Off::NoEndpoint(_))), "every endpoint must be usable");
        for local in ["http://127.0.0.1:8123/latest.json", "http://localhost:8123/latest.json", "http://[::1]:8123/latest.json"] {
            assert_eq!(with(json!([local]), true).unwrap().endpoints[0].as_str(), local);
        }
    }
}
