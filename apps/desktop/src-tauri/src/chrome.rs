//! Check in Chrome (#224): open frames in the person's own Chrome, beside the canvas.
//!
//! On macOS the window is WebKit, so a designer needs a quick way to see a frame in Chromium. The page asks the
//! shell (`open_in_chrome` in lib.rs) to open a few frame addresses; this module decides which addresses may go
//! and which browser gets them. It holds no state and runs nothing on its own: lib.rs calls it.
//!
//! - [`check`] lets through only `http`/`https` addresses on this computer (127.0.0.0/8, `::1`, `localhost`),
//!   without a user name or password, never the launcher's own port (it is not a frame), and at most
//!   [`MAX_URLS`] in one call. Everything else is a [`Refused`] with a plain reason, and nothing is opened for it.
//!   Each accepted address is re-serialized by the `url` crate, so it always starts with `http://` or `https://`
//!   and can never be read as a flag.
//! - [`find`] looks for Chrome, then Chromium, in each system's usual places ([`candidates`] is the order); the
//!   file system and the environment are passed in, so the tests run on any computer.
//! - [`command`] starts it with each address as its own argv entry, never through a shell: on macOS
//!   `/usr/bin/open -a <the .app> <url>...` (Launch Services opens them in a running Chrome, or starts it, and
//!   Chrome is not our child); elsewhere the browser's executable with the addresses as arguments.
//!
//! When neither is installed, lib.rs opens the addresses in the default browser and says so in its answer.
//!
//! Uses only `std` and `url`, so its tests also run where Tauri cannot be built (README, Check in Chrome).

use std::path::{Path, PathBuf};
use std::process::Command;

/// The most frames opened in one call.
pub const MAX_URLS: usize = 12;
/// The longest address accepted, in bytes.
pub const MAX_URL: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    MacOs,
    Windows,
    Linux,
}

impl Os {
    /// The system this shell was built for.
    pub fn current() -> Os {
        if cfg!(target_os = "macos") {
            Os::MacOs
        } else if cfg!(windows) {
            Os::Windows
        } else {
            Os::Linux
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Browser {
    Chrome,
    Chromium,
}

impl Browser {
    /// What `open_in_chrome` answers in `opened`.
    pub fn as_str(self) -> &'static str {
        match self {
            Browser::Chrome => "chrome",
            Browser::Chromium => "chromium",
        }
    }
}

/// An installed browser: on macOS the `.app` bundle, elsewhere its executable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub browser: Browser,
    pub path: PathBuf,
}

/// An address that was not opened, and why, in a sentence the editor can show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub url: String,
    pub reason: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Checked {
    pub accepted: Vec<url::Url>,
    pub refused: Vec<Refused>,
}

/// `base` joined with `parts`, one component each (so a Windows path built on another system still compares
/// equal in the tests).
pub fn under(base: &str, parts: &[&str]) -> PathBuf {
    parts.iter().fold(PathBuf::from(base), |p, part| p.join(part))
}

/// Where to look, in order: every Chrome place before any Chromium place. `env` reads an environment variable
/// (`HOME`, `PATH`, `ProgramFiles`, `ProgramFiles(x86)`, `LOCALAPPDATA`); a missing or empty one is skipped.
pub fn candidates(os: Os, env: &dyn Fn(&str) -> Option<String>) -> Vec<(Browser, PathBuf)> {
    let var = |k: &str| env(k).filter(|v| !v.is_empty());
    let mut out = Vec::new();
    match os {
        Os::MacOs => {
            let home = var("HOME");
            for (browser, app) in [(Browser::Chrome, "Google Chrome.app"), (Browser::Chromium, "Chromium.app")] {
                out.push((browser, under("/Applications", &[app])));
                if let Some(home) = &home {
                    out.push((browser, under(home, &["Applications", app])));
                }
            }
        }
        Os::Windows => {
            let roots: Vec<String> = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(|k| var(k)).collect();
            for (browser, vendor) in [(Browser::Chrome, &["Google", "Chrome"][..]), (Browser::Chromium, &["Chromium"][..])] {
                for root in &roots {
                    let mut parts = vendor.to_vec();
                    parts.extend(["Application", "chrome.exe"]);
                    out.push((browser, under(root, &parts)));
                }
            }
        }
        Os::Linux => {
            let path = var("PATH").unwrap_or_default();
            let dirs: Vec<&str> = path.split(':').filter(|d| d.starts_with('/')).collect();
            for (browser, name) in [
                (Browser::Chrome, "google-chrome"),
                (Browser::Chrome, "google-chrome-stable"),
                (Browser::Chromium, "chromium"),
                (Browser::Chromium, "chromium-browser"),
            ] {
                for dir in &dirs {
                    out.push((browser, under(dir, &[name])));
                }
            }
        }
    }
    out
}

/// The first of [`candidates`] that `exists`, or None: then the default browser is used.
pub fn find(os: Os, env: &dyn Fn(&str) -> Option<String>, exists: &dyn Fn(&Path) -> bool) -> Option<Found> {
    candidates(os, env).into_iter().find(|(_, p)| exists(p)).map(|(browser, path)| Found { browser, path })
}

/// http or https on 127.0.0.0/8, `::1` or `localhost`.
fn on_this_computer(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

fn check_one(raw: &str, launcher_port: Option<u16>) -> Result<url::Url, &'static str> {
    if raw.len() > MAX_URL {
        return Err("the address is too long");
    }
    let url = url::Url::parse(raw).map_err(|_| "not a web address")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("only http and https frame addresses open in Chrome");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("the address carries a user name or password");
    }
    if !on_this_computer(&url) {
        return Err("not a frame on this computer (only 127.0.0.1, ::1 and localhost open)");
    }
    if launcher_port.is_some() && url.port_or_known_default() == launcher_port {
        return Err("that is Inspa's own launcher, not a frame");
    }
    Ok(url)
}

/// Which of `urls` may open. More than [`MAX_URLS`] refuses them all: the editor sends a selection, and a call
/// that big is a bug or abuse, not a person's click.
pub fn check(urls: &[String], launcher_port: Option<u16>) -> Checked {
    let mut out = Checked::default();
    if urls.len() > MAX_URLS {
        let reason = format!("more than {MAX_URLS} frames at once ({} sent)", urls.len());
        out.refused = urls.iter().map(|u| Refused { url: clip(u), reason: reason.clone() }).collect();
        return out;
    }
    for raw in urls {
        match check_one(raw, launcher_port) {
            Ok(url) => out.accepted.push(url),
            Err(reason) => out.refused.push(Refused { url: clip(raw), reason: reason.into() }),
        }
    }
    out
}

/// A refused address as echoed back: at most 200 characters, so a huge one is not sent back whole.
fn clip(raw: &str) -> String {
    raw.chars().take(200).collect()
}

/// The process that opens `urls` in `found`. No shell: the program and each argument are separate argv entries.
pub fn command(os: Os, found: &Found, urls: &[url::Url]) -> Command {
    let mut cmd = match os {
        Os::MacOs => {
            let mut c = Command::new("/usr/bin/open");
            c.arg("-a").arg(&found.path);
            c
        }
        Os::Windows | Os::Linux => Command::new(&found.path),
    };
    cmd.args(urls.iter().map(|u| u.as_str()));
    // A browser started from here is not one of the app's processes: it must not carry the run's markers
    // (procs.rs), so the sweep never mistakes it for something Inspa started.
    cmd.env_remove("INSPA_RUN_ID").env_remove("INSPA_PROC_DIR");
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};
    use std::ffi::OsStr;

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |k| map.get(k).cloned()
    }

    fn fs_of(paths: &[PathBuf]) -> impl Fn(&Path) -> bool {
        let set: HashSet<PathBuf> = paths.iter().cloned().collect();
        move |p| set.contains(p)
    }

    fn strings(urls: &[&str]) -> Vec<String> {
        urls.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn macos_lookup_order() {
        let env = env_of(&[("HOME", "/Users/d")]);
        let order: Vec<_> = candidates(Os::MacOs, &env).into_iter().map(|(_, p)| p).collect();
        assert_eq!(
            order,
            vec![
                PathBuf::from("/Applications/Google Chrome.app"),
                PathBuf::from("/Users/d/Applications/Google Chrome.app"),
                PathBuf::from("/Applications/Chromium.app"),
                PathBuf::from("/Users/d/Applications/Chromium.app"),
            ]
        );
        // Chrome in ~/Applications wins over Chromium in /Applications.
        let fs = fs_of(&[PathBuf::from("/Applications/Chromium.app"), PathBuf::from("/Users/d/Applications/Google Chrome.app")]);
        assert_eq!(find(Os::MacOs, &env, &fs), Some(Found { browser: Browser::Chrome, path: "/Users/d/Applications/Google Chrome.app".into() }));
        let fs = fs_of(&[PathBuf::from("/Users/d/Applications/Chromium.app")]);
        assert_eq!(find(Os::MacOs, &env, &fs).map(|f| f.browser), Some(Browser::Chromium));
        // No HOME: only /Applications is looked at.
        assert_eq!(candidates(Os::MacOs, &env_of(&[])).len(), 2);
    }

    #[test]
    fn windows_lookup_order() {
        let env = env_of(&[("ProgramFiles", r"C:\Program Files"), ("ProgramFiles(x86)", r"C:\Program Files (x86)"), ("LOCALAPPDATA", r"C:\Users\d\AppData\Local")]);
        let order: Vec<_> = candidates(Os::Windows, &env).into_iter().map(|(_, p)| p).collect();
        let chrome = |root| under(root, &["Google", "Chrome", "Application", "chrome.exe"]);
        let chromium = |root| under(root, &["Chromium", "Application", "chrome.exe"]);
        assert_eq!(
            order,
            vec![
                chrome(r"C:\Program Files"),
                chrome(r"C:\Program Files (x86)"),
                chrome(r"C:\Users\d\AppData\Local"),
                chromium(r"C:\Program Files"),
                chromium(r"C:\Program Files (x86)"),
                chromium(r"C:\Users\d\AppData\Local"),
            ]
        );
        // A per-user Chrome (LOCALAPPDATA) wins over a machine-wide Chromium.
        let fs = fs_of(&[chromium(r"C:\Program Files"), chrome(r"C:\Users\d\AppData\Local")]);
        assert_eq!(find(Os::Windows, &env, &fs), Some(Found { browser: Browser::Chrome, path: chrome(r"C:\Users\d\AppData\Local") }));
        let fs = fs_of(&[chromium(r"C:\Users\d\AppData\Local")]);
        assert_eq!(find(Os::Windows, &env, &fs).map(|f| f.browser), Some(Browser::Chromium));
        // An unset or empty variable is skipped, never turned into a relative path.
        let env = env_of(&[("ProgramFiles", ""), ("LOCALAPPDATA", r"C:\L")]);
        assert_eq!(candidates(Os::Windows, &env).into_iter().map(|(_, p)| p).collect::<Vec<_>>(), vec![chrome(r"C:\L"), chromium(r"C:\L")]);
    }

    #[test]
    fn linux_lookup_order() {
        let env = env_of(&[("PATH", "/usr/local/bin:relative/bin::/usr/bin")]);
        let order: Vec<_> = candidates(Os::Linux, &env).into_iter().map(|(_, p)| p).collect();
        assert_eq!(
            order,
            [
                "/usr/local/bin/google-chrome",
                "/usr/bin/google-chrome",
                "/usr/local/bin/google-chrome-stable",
                "/usr/bin/google-chrome-stable",
                "/usr/local/bin/chromium",
                "/usr/bin/chromium",
                "/usr/local/bin/chromium-browser",
                "/usr/bin/chromium-browser",
            ]
            .map(PathBuf::from)
        );
        let fs = fs_of(&[PathBuf::from("/usr/local/bin/chromium"), PathBuf::from("/usr/bin/google-chrome-stable")]);
        assert_eq!(find(Os::Linux, &env, &fs), Some(Found { browser: Browser::Chrome, path: "/usr/bin/google-chrome-stable".into() }));
        let fs = fs_of(&[PathBuf::from("/usr/bin/chromium")]);
        assert_eq!(find(Os::Linux, &env, &fs).map(|f| f.browser), Some(Browser::Chromium));
        // A relative PATH entry is never searched.
        let fs = fs_of(&[PathBuf::from("relative/bin/google-chrome")]);
        assert_eq!(find(Os::Linux, &env, &fs), None);
    }

    #[test]
    fn nothing_found_falls_back() {
        let none = |_: &Path| false;
        for os in [Os::MacOs, Os::Windows, Os::Linux] {
            let env = env_of(&[("HOME", "/Users/d"), ("PATH", "/usr/bin"), ("ProgramFiles", r"C:\P"), ("LOCALAPPDATA", r"C:\L")]);
            assert_eq!(find(os, &env, &none), None, "{os:?}");
            assert_eq!(find(os, &env_of(&[]), &none), None, "{os:?} with no environment");
        }
    }

    #[test]
    fn loopback_frames_accepted() {
        let ok = strings(&[
            "http://127.0.0.1:5174/",
            "http://127.0.0.1:5174/invoices?tab=open#top",
            "http://localhost:3001/settings",
            "http://LOCALHOST:3001/",
            "http://[::1]:5175/",
            "http://127.0.0.2:8080/",
            "https://localhost:8443/",
        ]);
        let c = check(&ok, Some(4100));
        assert!(c.refused.is_empty(), "{:?}", c.refused);
        assert_eq!(c.accepted.len(), ok.len());
        assert_eq!(c.accepted[1].as_str(), "http://127.0.0.1:5174/invoices?tab=open#top");
        // Each one starts with the scheme, so it can never be read as a flag.
        assert!(c.accepted.iter().all(|u| u.as_str().starts_with("http://") || u.as_str().starts_with("https://")));
    }

    #[test]
    fn everything_else_refused() {
        let no = [
            ("http://example.com/", "not a frame on this computer"),
            ("https://127.0.0.1.example.com/", "not a frame on this computer"),
            ("http://localhost.example.com:5174/", "not a frame on this computer"),
            ("http://192.168.1.10:5174/", "not a frame on this computer"),
            ("http://0.0.0.0:5174/", "not a frame on this computer"),
            ("file:///etc/passwd", "only http and https"),
            ("javascript:alert(1)", "only http and https"),
            ("JavaScript:alert(1)", "only http and https"),
            ("data:text/html,<script>alert(1)</script>", "only http and https"),
            ("chrome://settings", "only http and https"),
            ("ftp://127.0.0.1/", "only http and https"),
            ("--remote-debugging-port=9222", "not a web address"),
            ("127.0.0.1:5174", "not a web address"),
            ("localhost:5174", "only http and https"),
            ("", "not a web address"),
            ("http://user@localhost:5174/", "user name or password"),
            ("http://127.0.0.1:4100/", "Inspa's own launcher"),
            ("http://localhost:4100/api/launcher/open", "Inspa's own launcher"),
        ];
        // A user and password in the address, assembled at run time so no credential-shaped literal is committed
        // (the scan in scripts/credential-literals.test.mjs).
        let with_password = format!("http://user:{}@127.0.0.1:5174/", "pw");
        let no = no.iter().copied().chain([(with_password.as_str(), "user name or password")]);
        for (url, why) in no {
            let c = check(&strings(&[url]), Some(4100));
            assert!(c.accepted.is_empty(), "{url}: {:?}", c.accepted);
            assert_eq!(c.refused.len(), 1, "{url}");
            assert_eq!(c.refused[0].url, url);
            assert!(c.refused[0].reason.contains(why), "{url}: {}", c.refused[0].reason);
        }
        // A long address is refused, and not echoed back whole.
        let long = format!("http://127.0.0.1:5174/{}", "a".repeat(MAX_URL));
        let c = check(&[long], None);
        assert!(c.refused[0].reason.contains("too long"));
        assert_eq!(c.refused[0].url.chars().count(), 200);
    }

    #[test]
    fn mixed_call_keeps_the_good_ones() {
        let c = check(&strings(&["http://127.0.0.1:5174/", "file:///x", "http://127.0.0.1:5175/a"]), Some(4100));
        assert_eq!(c.accepted.iter().map(|u| u.as_str()).collect::<Vec<_>>(), vec!["http://127.0.0.1:5174/", "http://127.0.0.1:5175/a"]);
        assert_eq!(c.refused.len(), 1);
        // With no launcher port known, only the loopback rule applies.
        assert_eq!(check(&strings(&["http://127.0.0.1:4100/"]), None).accepted.len(), 1);
        // The default port counts as that port.
        assert!(!check(&strings(&["http://127.0.0.1/"]), Some(80)).refused.is_empty());
    }

    #[test]
    fn at_most_twelve() {
        let twelve: Vec<String> = (0..MAX_URLS).map(|i| format!("http://127.0.0.1:{}/", 5000 + i)).collect();
        assert_eq!(check(&twelve, None).accepted.len(), 12);
        let thirteen: Vec<String> = (0..=MAX_URLS).map(|i| format!("http://127.0.0.1:{}/", 5000 + i)).collect();
        let c = check(&thirteen, None);
        assert!(c.accepted.is_empty());
        assert_eq!(c.refused.len(), 13);
        assert!(c.refused.iter().all(|r| r.reason.contains("more than 12 frames")), "{:?}", c.refused[0]);
        assert_eq!(check(&[], None), Checked::default());
    }

    #[test]
    fn started_without_a_shell() {
        let urls: Vec<url::Url> = ["http://127.0.0.1:5174/a b", "http://localhost:5175/?q=$(rm -rf ~);x"].iter().map(|u| url::Url::parse(u).unwrap()).collect();
        let args = |c: &Command| c.get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();

        let mac = Found { browser: Browser::Chrome, path: "/Applications/Google Chrome.app".into() };
        let c = command(Os::MacOs, &mac, &urls);
        assert_eq!(c.get_program(), OsStr::new("/usr/bin/open"));
        assert_eq!(args(&c), vec!["-a", "/Applications/Google Chrome.app", "http://127.0.0.1:5174/a%20b", "http://localhost:5175/?q=$(rm%20-rf%20~);x"]);

        let linux = Found { browser: Browser::Chromium, path: "/usr/bin/chromium".into() };
        let c = command(Os::Linux, &linux, &urls);
        assert_eq!(c.get_program(), OsStr::new("/usr/bin/chromium"));
        assert_eq!(args(&c), vec!["http://127.0.0.1:5174/a%20b", "http://localhost:5175/?q=$(rm%20-rf%20~);x"]);

        let win = Found { browser: Browser::Chrome, path: under(r"C:\Program Files", &["Google", "Chrome", "Application", "chrome.exe"]) };
        let c = command(Os::Windows, &win, &urls[..1]);
        assert_eq!(c.get_program(), win.path.as_os_str());
        assert_eq!(args(&c), vec!["http://127.0.0.1:5174/a%20b"]);
        // The run's markers are taken out of the browser's environment.
        let removed: Vec<_> = c.get_envs().filter(|(_, v)| v.is_none()).map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        assert!(removed.contains(&"INSPA_RUN_ID".to_string()) && removed.contains(&"INSPA_PROC_DIR".to_string()), "{removed:?}");
    }

    #[test]
    fn answer_names() {
        assert_eq!(Browser::Chrome.as_str(), "chrome");
        assert_eq!(Browser::Chromium.as_str(), "chromium");
    }
}
