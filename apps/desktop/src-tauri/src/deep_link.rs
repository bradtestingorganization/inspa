//! The `inspa://` link (#1669): "Open in Inspa" on a pull request in Inspa Cloud.
//!
//! Any web page or email can fire an `inspa://` link, and opening a repository runs its install scripts and dev
//! server: arbitrary code. So this module trusts nothing in the link:
//!
//! - [`parse`] accepts exactly `inspa://open?v=1&host=github.com&owner=…&repo=…&pr=…&branch=…&sha=…&ws=…`:
//!   an allow-list of parameters, each at most once, each with its own length and character rules, github.com
//!   only, printable ASCII only in the raw link (no look-alike letters, no hidden whitespace). Anything else is a
//!   [`Refusal`] with a plain sentence, and nothing happens.
//! - A link can never choose the local folder, pass flags, env values, a dev command or a token: there is no
//!   parameter for any of them, and the values it does carry are names, a number and a commit id.
//! - What it carries becomes the launcher page's address ([`PullLink::launcher_query`]); that page shows the
//!   confirmation (repo, branch, author from GitHub, FORK or not, "runs this project's code on your computer",
//!   Cancel focused) and nothing is cloned, installed or run before the person presses Open
//!   (packages/ui/src/launcher/screens/open-pull/, #1668).
//! - [`RateLimit`] drops a burst of links: the same link again within 3 s, and more than 3 links in 30 s.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// The longest link accepted, in bytes.
pub const MAX_LINK: usize = 2048;
const MAX_BRANCH: usize = 200;
const MAX_WS: usize = 200;

/// A pull request to open, every field checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PullLink {
    pub owner: String,
    pub repo: String,
    pub pr: Option<u64>,
    pub branch: Option<String>,
    /// 40 lower-case hex characters.
    pub sha: Option<String>,
    /// The Inspa Cloud origin the link came from (`https://…`), only to say so on the confirmation.
    pub ws: Option<String>,
}

/// Why a link was refused, in words a person can read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal(pub String);

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn refuse<T>(why: &str) -> Result<T, Refusal> {
    Err(Refusal(format!("Inspa did not open this link: {why}")))
}

/// A GitHub account or organisation name: letters, digits and single hyphens, 1 to 39 characters.
fn is_owner(s: &str) -> bool {
    (1..=39).contains(&s.len()) && !s.starts_with('-') && !s.ends_with('-') && !s.contains("--") && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// A GitHub repository name: letters, digits, `.`, `_`, `-`; 1 to 100 characters; not `.`/`..` or hidden.
fn is_repo(s: &str) -> bool {
    (1..=100).contains(&s.len()) && !s.starts_with('.') && !s.starts_with('-') && !s.ends_with(".git") && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// A branch name git accepts that cannot be read as an option, a path out, or a revision expression.
/// The same rules as `isBranchName` in packages/cli/src/launcher/pull-request.ts.
pub fn is_branch(s: &str) -> bool {
    if s.is_empty() || s.len() > MAX_BRANCH || s == "HEAD" {
        return false;
    }
    if !s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'+' | b'-')) {
        return false;
    }
    if s.starts_with('-') || s.starts_with('/') || s.ends_with('/') || s.ends_with('.') || s.ends_with(".lock") || s.contains("..") || s.contains("//") {
        return false;
    }
    s.split('/').all(|part| !part.is_empty() && !part.starts_with('.'))
}

fn is_sha(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `https://host[:port]` with nothing else (no user, no path, no query); `http` only for this computer.
fn origin_of(s: &str) -> Option<String> {
    if s.len() > MAX_WS {
        return None;
    }
    let u = url::Url::parse(s).ok()?;
    if !u.username().is_empty() || u.password().is_some() || u.query().is_some() || u.fragment().is_some() || !matches!(u.path(), "" | "/") {
        return None;
    }
    let host = u.host_str()?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    if !(u.scheme() == "https" || (u.scheme() == "http" && local)) {
        return None;
    }
    if !host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'[' | b']' | b':')) || host.starts_with("xn--") || host.contains(".xn--") {
        return None;
    }
    Some(u.origin().ascii_serialization())
}

const PARAMS: [&str; 8] = ["v", "host", "owner", "repo", "pr", "branch", "sha", "ws"];

/// Check an `inspa://` link. Every rule is in the module comment.
pub fn parse(link: &str) -> Result<PullLink, Refusal> {
    if link.len() > MAX_LINK {
        return refuse("it is too long.");
    }
    // Printable ASCII only: a parser would quietly drop tabs and newlines, and a look-alike letter is not ASCII.
    if !link.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return refuse("it has characters an Inspa link never has.");
    }
    let Some(rest) = link.strip_prefix("inspa://") else {
        return refuse("it is not an Inspa link.");
    };
    // `open`, then the query: no user, no port, no path, no fragment.
    let Some(query) = rest.strip_prefix("open?").or_else(|| rest.strip_prefix("open/?")) else {
        return refuse("Inspa links can only open a pull request.");
    };
    if query.contains('#') {
        return refuse("it has a part Inspa links never have.");
    }
    let mut seen: Vec<(&str, String)> = Vec::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let Some(key) = PARAMS.iter().find(|p| **p == k) else {
            return refuse("it has a setting Inspa does not accept.");
        };
        if seen.iter().any(|(s, _)| s == key) {
            return refuse("it names the same setting twice.");
        }
        let value: String = url::form_urlencoded::parse(format!("x={v}").as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or_default();
        // Decoding must not bring back what the raw check kept out.
        if !value.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
            return refuse("it has characters an Inspa link never has.");
        }
        seen.push((key, value));
    }
    let get = |k: &str| seen.iter().find(|(s, _)| *s == k).map(|(_, v)| v.as_str());

    if get("v") != Some("1") {
        return refuse("it was made for another version of Inspa. Update Inspa and try again.");
    }
    if get("host") != Some("github.com") {
        return refuse("Inspa can open pull requests from github.com only.");
    }
    let owner = get("owner").filter(|s| is_owner(s));
    let repo = get("repo").filter(|s| is_repo(s));
    let (Some(owner), Some(repo)) = (owner, repo) else {
        return refuse("it does not name a GitHub repository.");
    };
    let pr = match get("pr") {
        None => None,
        Some(s) if (1..=9).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()) && !s.starts_with('0') => Some(s.parse::<u64>().map_err(|_| Refusal("Inspa did not open this link: its pull request number is not a number.".into()))?),
        Some(_) => return refuse("its pull request number is not a number GitHub uses."),
    };
    let branch = match get("branch") {
        None => None,
        Some(s) if is_branch(s) => Some(s.to_string()),
        Some(_) => return refuse("its branch name is not one Inspa can check out."),
    };
    let sha = match get("sha") {
        None => None,
        Some(s) if is_sha(s) => Some(s.to_string()),
        Some(_) => return refuse("its commit is not a full git commit id."),
    };
    let ws = match get("ws") {
        None => None,
        Some(s) => match origin_of(s) {
            Some(o) => Some(o),
            None => return refuse("it names an Inspa Cloud address Inspa does not accept."),
        },
    };
    if pr.is_none() && branch.is_none() {
        return refuse("it names neither a pull request nor a branch.");
    }
    Ok(PullLink { owner: owner.to_string(), repo: repo.to_string(), pr, branch, sha, ws })
}

impl PullLink {
    /// The launcher page's address for this link: `?pull=1&owner=…`, every value encoded again.
    pub fn launcher_query(&self) -> String {
        let mut q = url::form_urlencoded::Serializer::new(String::new());
        q.append_pair("pull", "1").append_pair("owner", &self.owner).append_pair("repo", &self.repo);
        if let Some(pr) = self.pr {
            q.append_pair("pr", &pr.to_string());
        }
        if let Some(b) = &self.branch {
            q.append_pair("branch", b);
        }
        if let Some(s) = &self.sha {
            q.append_pair("sha", s);
        }
        if let Some(w) = &self.ws {
            q.append_pair("from", w);
        }
        q.finish()
    }

    /// The launcher's page with this pull request in its address. `launcher` is the loopback URL the shell started.
    pub fn launcher_url(&self, launcher: &url::Url) -> url::Url {
        let mut u = launcher.clone();
        u.set_path("/");
        u.set_fragment(None);
        u.set_query(Some(&self.launcher_query()));
        u
    }
}

/// Drops a burst of links: the same link again within `same`, and more than `max` links within `window`.
pub struct RateLimit {
    max: usize,
    window: Duration,
    same: Duration,
    recent: VecDeque<(Instant, String)>,
}

impl Default for RateLimit {
    fn default() -> Self {
        RateLimit::new(3, Duration::from_secs(30), Duration::from_secs(3))
    }
}

impl RateLimit {
    pub fn new(max: usize, window: Duration, same: Duration) -> Self {
        RateLimit { max, window, same, recent: VecDeque::new() }
    }

    /// True when `link`, arriving at `now`, may be acted on. A dropped link is not counted.
    pub fn allow(&mut self, link: &str, now: Instant) -> bool {
        while self.recent.front().is_some_and(|(t, _)| now.duration_since(*t) > self.window) {
            self.recent.pop_front();
        }
        if self.recent.iter().any(|(t, l)| l == link && now.duration_since(*t) < self.same) {
            return false;
        }
        if self.recent.len() >= self.max {
            return false;
        }
        self.recent.push_back((now, link.to_string()));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

    /// A good link with one setting replaced (or added).
    fn with(key: &str, value: &str) -> String {
        let mut pairs = vec![("v", "1"), ("host", "github.com"), ("owner", "acme"), ("repo", "site"), ("pr", "1")];
        match pairs.iter_mut().find(|(k, _)| *k == key) {
            Some(p) => p.1 = value,
            None => pairs.push((key, value)),
        }
        format!("inspa://open?{}", pairs.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&"))
    }

    fn ok() -> String {
        format!("inspa://open?v=1&host=github.com&owner=acme&repo=site&pr=12&branch=feature%2Fbolder&sha={SHA}&ws=https%3A%2F%2Fcloud.inspa.example")
    }

    #[test]
    fn takes_a_well_formed_link() {
        let l = parse(&ok()).unwrap();
        assert_eq!(l, PullLink { owner: "acme".into(), repo: "site".into(), pr: Some(12), branch: Some("feature/bolder".into()), sha: Some(SHA.into()), ws: Some("https://cloud.inspa.example".into()) });
        assert!(parse("inspa://open?v=1&host=github.com&owner=acme&repo=site&pr=3").is_ok());
        assert!(parse("inspa://open?v=1&host=github.com&owner=acme&repo=site&branch=main").is_ok());
    }

    #[test]
    fn refuses_other_schemes_and_shapes() {
        for link in [
            "https://github.com/acme/site/pull/12",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "INSPA://open?v=1&host=github.com&owner=acme&repo=site&pr=1",
            "inspa:open?v=1&host=github.com&owner=acme&repo=site&pr=1",
            "inspa://evil?v=1&host=github.com&owner=acme&repo=site&pr=1",
            "inspa://open/../../etc?v=1&host=github.com&owner=acme&repo=site&pr=1",
            "inspa://open:8080?v=1&host=github.com&owner=acme&repo=site&pr=1",
            "inspa://open?v=1&host=github.com&owner=acme&repo=site&pr=1#frag",
            "inspa://open",
            "",
        ] {
            assert!(parse(link).is_err(), "{link}");
        }
        // A user and password before `open`, put together here so no credential-shaped literal is committed (#1578).
        let userinfo = ["someone", "x"].join(":");
        assert!(parse(&format!("inspa://{userinfo}@open?v=1&host=github.com&owner=acme&repo=site&pr=1")).is_err());
    }

    #[test]
    fn refuses_other_hosts_credentials_and_look_alikes() {
        for host in ["gitlab.com", "github.com.evil.example", "user%40github.com", "x%3Ay%40github.com", "github.com%2F..", "GITHUB.COM", "g%D1%96thub.com", "github.com%00", "github%E3%80%82com", "api.github.com", ""] {
            let link = format!("inspa://open?v=1&host={host}&owner=acme&repo=site&pr=1");
            assert!(parse(&link).is_err(), "{link}");
        }
        // A raw non-ASCII look-alike never gets as far as a decoder.
        assert!(parse("inspa://open?v=1&host=gіthub.com&owner=acme&repo=site&pr=1").is_err());
        assert!(parse("inspa://open?v=1&host=github.com&owner=аcme&repo=site&pr=1").is_err());
    }

    #[test]
    fn refuses_path_traversal_options_and_expressions() {
        for (key, value) in [
            ("owner", "..%2F..%2Fetc"),
            ("owner", "-rf"),
            ("owner", "a--b"),
            ("repo", ".."),
            ("repo", ".git"),
            ("repo", "site%2F..%2F..%2Fx"),
            ("repo", "site.git"),
            ("branch", "..%2F..%2F.ssh"),
            ("branch", "--upload-pack%3Dtouch%20x"),
            ("branch", "main..evil"),
            ("branch", "main%40%7B1%7D"),
            ("branch", "a%2F.hidden"),
            ("branch", "x.lock"),
            ("branch", "a%20b"),
            ("branch", "a%0Ab"),
            ("branch", "HEAD"),
            ("pr", "-1"),
            ("pr", "0"),
            ("pr", "012"),
            ("pr", "1e3"),
            ("pr", "1234567890"),
            ("sha", "abc123"),
            ("sha", "0123456789ABCDEF0123456789ABCDEF01234567"),
            ("ws", "javascript%3Aalert(1)"),
            ("ws", "http%3A%2F%2Fevil.example"),
            ("ws", "https%3A%2F%2Fuser%3Apass%40cloud.example"),
            ("ws", "https%3A%2F%2Fcloud.example%2Fpath"),
            ("ws", "https%3A%2F%2Fxn--80ak6aa92e.com"),
        ] {
            let link = with(key, value);
            assert!(parse(&link).is_err(), "{link}");
        }
    }

    #[test]
    fn refuses_unknown_repeated_and_missing_settings() {
        for link in [
            format!("{}&path=%2Ftmp", ok()),
            format!("{}&token=x", ok()),
            format!("{}&env=X%3D1", ok()),
            format!("{}&cmd=rm", ok()),
            format!("{}&dir=%2Ftmp", ok()),
            format!("{}&owner=other", ok()),
            format!("{}&pr=13", ok()),
            format!("{}&v=1", ok()),
            "inspa://open?v=2&host=github.com&owner=acme&repo=site&pr=1".to_string(),
            "inspa://open?host=github.com&owner=acme&repo=site&pr=1".to_string(),
            "inspa://open?v=1&owner=acme&repo=site&pr=1".to_string(),
            "inspa://open?v=1&host=github.com&repo=site&pr=1".to_string(),
            "inspa://open?v=1&host=github.com&owner=acme&repo=site".to_string(),
        ] {
            assert!(parse(&link).is_err(), "{link}");
        }
    }

    #[test]
    fn refuses_huge_values() {
        assert!(parse(&format!("{}&branch={}", "inspa://open?v=1&host=github.com&owner=acme&repo=site&pr=1", "b".repeat(201))).is_err());
        assert!(parse(&format!("inspa://open?v=1&host=github.com&owner={}&repo=site&pr=1", "a".repeat(40))).is_err());
        assert!(parse(&format!("inspa://open?v=1&host=github.com&owner=acme&repo={}&pr=1", "r".repeat(101))).is_err());
        assert!(parse(&format!("{}&x={}", ok(), "y".repeat(MAX_LINK))).is_err());
        assert!(parse(&"inspa://open?".repeat(1000)).is_err());
    }

    #[test]
    fn refusals_are_sentences() {
        let Refusal(why) = parse("inspa://open?v=1&host=gitlab.com&owner=acme&repo=site&pr=1").unwrap_err();
        assert_eq!(why, "Inspa did not open this link: Inspa can open pull requests from github.com only.");
    }

    #[test]
    fn the_launcher_address_carries_only_checked_values() {
        let l = parse(&ok()).unwrap();
        let u = l.launcher_url(&url::Url::parse("http://127.0.0.1:51234/some/page?x=1#y").unwrap());
        assert_eq!(u.as_str(), format!("http://127.0.0.1:51234/?pull=1&owner=acme&repo=site&pr=12&branch=feature%2Fbolder&sha={SHA}&from=https%3A%2F%2Fcloud.inspa.example"));
    }

    /// The contract with Inspa Cloud (tests/open-links.json, written from Cloud's real link builder by
    /// cloud/test/open-in-inspa-contract.test.ts): every link Cloud makes is accepted with exactly the pull
    /// request's values, also as the deep-link plugin hands it over (re-serialised by the `url` crate); everything Cloud
    /// holds back, and every hostile link, is refused.
    #[test]
    fn contract() {
        use serde_json::{json, Value};
        let c: Value = serde_json::from_str(include_str!("../tests/open-links.json")).expect("tests/open-links.json is JSON");
        let seen = |l: &PullLink| json!({ "owner": l.owner, "repo": l.repo, "pr": l.pr, "branch": l.branch, "sha": l.sha, "ws": l.ws });
        let list = |k: &str| c[k].as_array().unwrap_or_else(|| panic!("open-links.json has no {k} list")).clone();
        let str_of = |e: &Value, k: &str| e[k].as_str().map(str::to_string);
        let mut wrong: Vec<String> = Vec::new();
        let (mut made, mut refused) = (0, 0);
        for e in list("cloud") {
            let name = str_of(&e, "name").unwrap_or_default();
            if let Some(link) = str_of(&e, "link") {
                made += 1;
                match parse(&link) {
                    Err(r) => wrong.push(format!("{name}: Cloud makes {link} and the app refuses it: {r}")),
                    Ok(got) if seen(&got) != e["expect"] => wrong.push(format!("{name}: {link} read as {} instead of {}", seen(&got), e["expect"])),
                    Ok(got) => match url::Url::parse(&link) {
                        Err(err) => wrong.push(format!("{name}: the url crate cannot read {link}: {err}")),
                        Ok(handed) if parse(handed.as_str()).as_ref() != Ok(&got) => wrong.push(format!("{name}: as the deep-link plugin hands it over ({handed}), read differently")),
                        Ok(_) => {}
                    },
                }
            }
            if let Some(naive) = str_of(&e, "naive") {
                refused += 1;
                if parse(&naive).is_ok() {
                    wrong.push(format!("{name}: Cloud held something back from {naive}, and the app accepts it"));
                }
            }
        }
        for e in list("accepted") {
            let (name, link) = (str_of(&e, "name").unwrap_or_default(), str_of(&e, "link").unwrap_or_default());
            match parse(&link) {
                Err(r) => wrong.push(format!("{name}: {link} refused: {r}")),
                Ok(got) if seen(&got) != e["expect"] => wrong.push(format!("{name}: {link} read as {}", seen(&got))),
                Ok(_) => {}
            }
        }
        for e in list("refused") {
            let (name, link) = (str_of(&e, "name").unwrap_or_default(), str_of(&e, "link").unwrap_or_default());
            refused += 1;
            if parse(&link).is_ok() {
                wrong.push(format!("{name}: {link} accepted"));
            }
        }
        assert!(wrong.is_empty(), "{} disagreement(s) with tests/open-links.json:\n{}", wrong.len(), wrong.join("\n"));
        // An emptied or truncated file must not pass quietly.
        assert!(made >= 20 && refused >= 30, "open-links.json has {made} Cloud links and {refused} refusals");
    }

    #[test]
    fn rate_limit_drops_bursts_and_repeats() {
        let mut r = RateLimit::new(3, Duration::from_secs(30), Duration::from_secs(3));
        let t = Instant::now();
        assert!(r.allow("a", t));
        assert!(!r.allow("a", t + Duration::from_secs(1)), "the same link again at once");
        assert!(r.allow("b", t + Duration::from_secs(2)));
        assert!(r.allow("a", t + Duration::from_secs(4)), "the same link once the short wait is over");
        assert!(!r.allow("c", t + Duration::from_secs(5)), "a fourth link in 30 s");
        assert!(r.allow("c", t + Duration::from_secs(31)), "after the window");
    }
}
