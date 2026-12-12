//! The launcher child process: find the runtime, start `inspa desktop --json --no-open`, read its
//! one JSON line, and stop it (and everything it started) when the shell quits.
//!
//! How the child notices that the shell is gone when the shell cannot tell it (a crash, `kill -9`):
//! the shell starts Node with `--import <watch-parent.mjs>` (a data: URL, so no file has to ship) and
//! keeps the child's stdin open. The watcher sends the launcher SIGTERM, which is its normal "close and
//! stop every project session" path, as soon as stdin reaches end-of-file or `process.ppid` changes.
//! The kernel closes the pipe when the shell dies for any reason, so no polling of the shell is needed;
//! the ppid check is a second line of defence.

use serde::Deserialize;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::procs;

/// What `inspa desktop --json` prints, once, on stdout.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct LauncherInfo {
    pub url: String,
    pub token: String,
    pub pid: u32,
}

impl LauncherInfo {
    /// The token, for log lines: never the value itself.
    pub fn redacted(&self) -> String {
        format!("LauncherInfo {{ url: {}, token: <{} chars>, pid: {} }}", self.url, self.token.len(), self.pid)
    }
}

/// Parse the launcher's JSON line. The URL must be http on a loopback host, so a confused or hostile
/// child cannot point the window at a remote page.
pub fn parse_line(line: &str) -> Result<LauncherInfo, String> {
    let info: LauncherInfo = serde_json::from_str(line.trim()).map_err(|e| format!("the launcher printed something that is not its JSON line ({e})"))?;
    let url = url::Url::parse(&info.url).map_err(|e| format!("the launcher's url is not a URL ({e})"))?;
    if !is_loopback(&url) {
        return Err(format!("the launcher's url is not on this computer: {}", info.url));
    }
    if info.token.is_empty() {
        return Err("the launcher printed no token".into());
    }
    Ok(info)
}

/// http on 127.0.0.1, ::1 or localhost, any port: the launcher and every project session it opens.
pub fn is_loopback(url: &url::Url) -> bool {
    url.scheme() == "http"
        && match url.host() {
            Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
            Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
            Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
            None => false,
        }
}

/// Where Node and the CLI come from.
#[derive(Debug, Clone)]
pub struct Runtime {
    pub node: PathBuf,
    pub cli: PathBuf,
    /// Folder holding `node`, `npm`, `npx`, `corepack` for project commands, when the app ships one.
    pub bin_dir: Option<PathBuf>,
    pub bundled: bool,
}

impl Runtime {
    /// The bundled runtime under `resources` (`runtime/bin/node` and `app/node_modules/inspa`), else
    /// `INSPA_DESKTOP_NODE` / `INSPA_DESKTOP_CLI`, else (dev builds) `node` on PATH and the repo's CLI.
    pub fn locate(resources: Option<&Path>) -> Result<Runtime, String> {
        // Windows hands out the resource folder as a verbatim path (`\\?\C:\...`), which cmd.exe and the npm shims
        // do not take: use the plain form.
        #[cfg(windows)]
        let plain = resources.map(|res| match res.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
            Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
            _ => res.to_path_buf(),
        });
        #[cfg(windows)]
        let resources = plain.as_deref();
        if let Some(res) = resources {
            // Node's Windows zip has `node.exe` and the npm shims at its top level; the macOS tarball under `bin/`.
            let bin = if cfg!(windows) { res.join("runtime") } else { res.join("runtime/bin") };
            let node = bin.join(if cfg!(windows) { "node.exe" } else { "node" });
            let cli = res.join("app/node_modules/inspa/bin/inspa.js");
            if node.is_file() && cli.is_file() {
                return Ok(Runtime { node, cli, bin_dir: Some(bin), bundled: true });
            }
        }
        let node = std::env::var_os("INSPA_DESKTOP_NODE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("node"));
        let cli = match std::env::var_os("INSPA_DESKTOP_CLI") {
            Some(p) => PathBuf::from(p),
            None if cfg!(debug_assertions) => Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../packages/cli/bin/inspa.js"),
            None => return Err("this build has no bundled runtime (Resources/runtime and Resources/app are missing)".into()),
        };
        Ok(Runtime { node, cli, bin_dir: None, bundled: false })
    }

    /// PATH for the launcher and the project commands it runs (installs, `npm run dev`).
    /// With the bundled runtime: what the shell inherited, then the runtime last. The launcher owns the rest of the
    /// rule (packages/cli/src/launcher/runtime.ts, #1469): it adds the login shell's PATH (nvm, fnm, Volta) and
    /// Homebrew's folders, which a Finder-started app does not inherit, and per project puts the runtime first when
    /// the designer's Node does not satisfy the project. Without one (a dev build on the system Node), the usual
    /// install places are added here, since the launcher then leaves PATH alone.
    #[cfg(windows)]
    pub fn path_env(&self, inherited: Option<&str>) -> String {
        // `;`-separated and case-insensitive. An app started from the Start menu inherits the user's full PATH
        // (Node's installer, nvm-windows, fnm and Volta all put themselves there), so a dev build adds nothing.
        let mut parts: Vec<String> = inherited.unwrap_or("").split(';').filter(|p| !p.is_empty()).map(String::from).collect();
        if let Some(bin) = &self.bin_dir {
            let bin = bin.to_string_lossy().into_owned();
            parts.retain(|p| !p.eq_ignore_ascii_case(&bin));
            parts.push(bin);
        }
        parts.join(";")
    }

    #[cfg(not(windows))]
    pub fn path_env(&self, inherited: Option<&str>) -> String {
        let mut parts: Vec<String> = inherited.unwrap_or("/usr/bin:/bin:/usr/sbin:/sbin").split(':').filter(|p| !p.is_empty()).map(String::from).collect();
        match &self.bin_dir {
            Some(bin) => {
                let bin = bin.to_string_lossy().into_owned();
                parts.retain(|p| *p != bin);
                parts.push(bin);
            }
            None => {
                for extra in ["/opt/homebrew/bin", "/usr/local/bin"] {
                    if !parts.iter().any(|p| p == extra) {
                        parts.push(extra.into());
                    }
                }
            }
        }
        parts.join(":")
    }
}

/// The app's own `runtime/bin`, for the launcher (packages/cli/src/launcher/runtime.ts).
pub const BUNDLED_BIN_ENV: &str = "INSPA_BUNDLED_BIN";

/// Where the launcher finds the bundled sample app (#1396, ON-5): `<resources>/sample`, holding `sample.json`, the
/// template and `setup.mjs` (apps/desktop/scripts/sample.mjs and sample-setup.mjs say what each is).
pub const SAMPLE_ENV: &str = "INSPA_DESKTOP_SAMPLE";

/// The bundled sample's folder, when the bundle has one.
pub fn sample_dir(resources: Option<&Path>) -> Option<PathBuf> {
    let dir = resources?.join("sample");
    if dir.join("sample.json").is_file() {
        Some(dir)
    } else {
        None
    }
}

const WATCH_PARENT: &str = include_str!("watch-parent.mjs");

/// `data:` URL of the watcher, for `node --import`.
fn watcher_import() -> String {
    let mut out = String::from("data:text/javascript,");
    for b in WATCH_PARENT.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~ ();=,'".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A running launcher. Shared between the shell's threads: a watcher polls it, the quit path signals it.
pub struct Launcher {
    pub info: LauncherInfo,
    pid: i32,
    /// Locked for every signal: while it is held and `try_wait` says running, the pid cannot be reaped and reused.
    child: Mutex<Child>,
    /// Held open: its end-of-file tells the child the shell is gone.
    stdin: Mutex<Option<ChildStdin>>,
    /// Windows: the job holding the launcher and everything it starts (winjob.rs). None if it could not be made;
    /// the lifeline is then the only thing that stops the launcher's children.
    #[cfg(windows)]
    job: Option<crate::winjob::Job>,
}

/// How the shell starts the launcher.
#[derive(Debug, Clone, Default)]
pub struct StartOptions {
    /// This run's folder (procs.rs): passed as `INSPA_PROC_DIR`, and the launcher itself is recorded in it.
    pub proc_dir: Option<PathBuf>,
    /// This run's id (procs.rs): put in the launcher's environment, which everything it starts inherits; the proof
    /// that a process is the app's.
    pub run_id: Option<String>,
    /// Extra environment, for tests and the smoke build.
    pub env: Vec<(String, String)>,
}

/// Start the launcher and wait (up to `timeout`) for its JSON line. On failure the error carries the
/// launcher's stderr, for the dialog, and the launcher's process group is gone.
pub fn start(rt: &Runtime, timeout: Duration, opts: &StartOptions) -> Result<Launcher, String> {
    let mut cmd = Command::new(&rt.node);
    cmd.arg("--import").arg(watcher_import()).arg(&rt.cli).args(["desktop", "--port", "0", "--no-open", "--json"]);
    cmd.env("PATH", rt.path_env(std::env::var("PATH").ok().as_deref()));
    // The launcher's runtime.ts (#1469) reads the login shell's PATH and gives each project the designer's Node
    // when it fits the project, else this one; it needs to know which folder is the app's.
    match &rt.bin_dir {
        Some(bin) => cmd.env(BUNDLED_BIN_ENV, bin),
        None => cmd.env_remove(BUNDLED_BIN_ENV),
    };
    if let Some(dir) = &opts.proc_dir {
        cmd.env(procs::PROC_DIR_ENV, dir);
    }
    if let Some(id) = &opts.run_id {
        cmd.env(procs::RUN_ID_ENV, id);
    }
    for (k, v) in &opts.env {
        cmd.env(k, v);
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // Its own process group, so stopping it can sweep the group without touching the shell.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    // Windows: no console window for Node (what it starts shares its hidden console), and a job instead of a group.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000 /* CREATE_NO_WINDOW */);
    let after = procs::now_ms();
    let mut child = cmd.spawn().map_err(|e| format!("could not run {}: {e}", rt.node.display()))?;
    let pid = child.id() as i32;
    #[cfg(windows)]
    let job = {
        use std::os::windows::io::AsRawHandle;
        let job = crate::winjob::Job::new().and_then(|j| j.assign(child.as_raw_handle()).map(|_| j));
        if let Err(e) = &job {
            eprintln!("[shell] could not put the launcher in a job ({e}): its children are stopped only by their lifelines");
        }
        job.ok()
    };
    if let Some(dir) = &opts.proc_dir {
        let rec = procs::Record::new(pid, after, procs::now_ms(), "launcher");
        if let Err(e) = procs::write_record(dir, &format!("{pid}.json"), &rec) {
            eprintln!("[shell] could not record the launcher in {}: {e}", dir.display());
        }
    }

    let stderr_tail = Arc::new(Mutex::new(String::new()));
    {
        let mut err = child.stderr.take().expect("piped");
        let tail = stderr_tail.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = err.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buf[..n]);
                eprint!("[launcher] {text}");
                let mut t = tail.lock().unwrap();
                t.push_str(&text);
                if t.len() > 8192 {
                    let cut = t.len() - 8192;
                    let cut = (cut..t.len()).find(|i| t.is_char_boundary(*i)).unwrap_or(0);
                    t.drain(..cut);
                }
            }
        });
    }

    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    {
        let out = child.stdout.take().expect("piped");
        std::thread::spawn(move || {
            let mut lines = BufReader::new(out).lines();
            let first = match lines.next() {
                Some(Ok(l)) => Ok(l),
                Some(Err(e)) => Err(e.to_string()),
                None => Err("the launcher exited before it printed its address".into()),
            };
            let _ = tx.send(first);
            // Keep draining so the child never blocks on a full pipe; the rest is plain log text.
            for line in lines.map_while(Result::ok) {
                eprintln!("[launcher] {line}");
            }
        });
    }

    let first = match rx.recv_timeout(timeout) {
        Ok(r) => r,
        Err(_) => Err(format!("the launcher did not start within {}s", timeout.as_secs())),
    };
    let info = match first.and_then(|l| parse_line(&l)) {
        Ok(info) => info,
        Err(msg) => {
            #[cfg(unix)]
            unsafe {
                libc::kill(-pid, libc::SIGKILL)
            };
            #[cfg(windows)]
            if let Some(job) = &job {
                job.kill();
            }
            let _ = child.kill();
            let _ = child.wait();
            std::thread::sleep(Duration::from_millis(50));
            let tail = stderr_tail.lock().unwrap().clone();
            return Err(if tail.trim().is_empty() { msg } else { format!("{msg}\n\n{}", tail.trim()) });
        }
    };
    let stdin = child.stdin.take();
    Ok(Launcher {
        info,
        pid,
        child: Mutex::new(child),
        stdin: Mutex::new(stdin),
        #[cfg(windows)]
        job,
    })
}

/// How a child ended, in words.
#[cfg(not(unix))]
fn describe(status: std::process::ExitStatus) -> String {
    match status.code() {
        Some(c) => format!("it exited with code {c}"),
        None => "it stopped".into(),
    }
}

/// How a child ended, in words.
#[cfg(unix)]
fn describe(status: std::process::ExitStatus) -> String {
    use std::os::unix::process::ExitStatusExt;
    match (status.code(), status.signal()) {
        (Some(c), _) => format!("it exited with code {c}"),
        (_, Some(9)) => "it was killed (signal 9)".into(),
        (_, Some(s)) => format!("it stopped on signal {s}"),
        _ => "it stopped".into(),
    }
}

impl Launcher {
    pub fn pid(&self) -> i32 {
        self.pid
    }

    /// None while running, else how it ended. Never blocks.
    pub fn exited(&self) -> Option<String> {
        match self.child.lock().unwrap().try_wait() {
            Ok(Some(status)) => Some(describe(status)),
            Ok(None) => None,
            Err(e) => Some(format!("it could not be watched ({e})")),
        }
    }

    /// Call `on_exit` once, from a background thread, when the launcher process ends (for any reason).
    pub fn watch(self: &Arc<Self>, on_exit: impl FnOnce(String) + Send + 'static) {
        let me = self.clone();
        std::thread::spawn(move || loop {
            if let Some(how) = me.exited() {
                me.stdin.lock().unwrap().take();
                // Windows: whatever the launcher started goes with it, now (on Unix the sweep does this).
                #[cfg(windows)]
                if let Some(job) = &me.job {
                    job.kill();
                }
                on_exit(how);
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        });
    }

    /// Windows has no SIGTERM: closing the lifeline is the request to stop (watch-parent.mjs ends the launcher,
    /// and each session notices its own lifeline close the same way).
    #[cfg(windows)]
    pub fn terminate(&self) {
        self.drop_lifeline();
    }

    /// Windows: end the launcher and every process in its job.
    #[cfg(windows)]
    pub fn kill(&self) {
        if let Some(job) = &self.job {
            job.kill();
        }
        let mut child = self.child.lock().unwrap();
        if let Ok(None) = child.try_wait() {
            let _ = child.kill();
        }
    }

    #[cfg(unix)]
    fn signal_if_running(&self, sig: i32, group: bool) {
        let mut child = self.child.lock().unwrap();
        if let Ok(None) = child.try_wait() {
            unsafe {
                if group {
                    libc::kill(-self.pid, sig);
                }
                libc::kill(self.pid, sig);
            }
        }
    }

    /// SIGTERM, the way Ctrl+C stops it: it closes every project session and dev server it started.
    #[cfg(unix)]
    pub fn terminate(&self) {
        self.signal_if_running(libc::SIGTERM, false);
    }

    /// SIGKILL to the launcher's process group (what it started in groups of their own is the sweep's job).
    #[cfg(unix)]
    pub fn kill(&self) {
        self.signal_if_running(libc::SIGKILL, true);
    }

    /// Close the lifeline, as the kernel does when the shell dies (tests).
    pub fn drop_lifeline(&self) {
        self.stdin.lock().unwrap().take();
    }

    /// Terminate, wait up to `grace`, then kill. Blocks: tests and the last-resort path only.
    pub fn stop(&self, grace: Duration) -> String {
        self.terminate();
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            if let Some(how) = self.exited() {
                return how;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        self.kill();
        let how = self.child.lock().unwrap().wait().map(describe).unwrap_or_default();
        self.drop_lifeline();
        how
    }
}

// Unix only: the fake launcher is driven with signals and process groups (Windows: winjob.rs has its own tests).
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn parses_the_launcher_line() {
        let info = parse_line("{\"url\":\"http://127.0.0.1:51234/\",\"token\":\"abc\",\"pid\":42}\n").unwrap();
        assert_eq!(info, LauncherInfo { url: "http://127.0.0.1:51234/".into(), token: "abc".into(), pid: 42 });
    }

    #[test]
    fn rejects_a_remote_or_odd_url() {
        assert!(parse_line("{\"url\":\"https://example.com/\",\"token\":\"abc\",\"pid\":1}").is_err());
        assert!(parse_line("{\"url\":\"http://192.168.1.2:3000/\",\"token\":\"abc\",\"pid\":1}").is_err());
        assert!(parse_line("{\"url\":\"file:///etc/passwd\",\"token\":\"abc\",\"pid\":1}").is_err());
        assert!(parse_line("Inspa launcher is running at http://127.0.0.1:1/").is_err());
        assert!(parse_line("{\"url\":\"http://127.0.0.1:1/\",\"token\":\"\",\"pid\":1}").is_err());
    }

    #[test]
    fn loopback_hosts() {
        for ok in ["http://127.0.0.1:4555/", "http://localhost:5173/x", "http://[::1]:80/"] {
            assert!(is_loopback(&url::Url::parse(ok).unwrap()), "{ok}");
        }
        for no in ["https://127.0.0.1/", "http://localhost.evil.com/", "http://github.com/login/device"] {
            assert!(!is_loopback(&url::Url::parse(no).unwrap()), "{no}");
        }
    }

    #[test]
    fn redacted_never_prints_the_token() {
        let info = LauncherInfo { url: "http://127.0.0.1:1/".into(), token: "s3cr3t".into(), pid: 1 };
        assert!(!info.redacted().contains("s3cr3t"));
        assert!(!format!("{}", info.redacted()).contains("s3cr3t"));
    }

    #[test]
    fn sample_dir_only_when_the_bundle_has_one() {
        let res = std::env::temp_dir().join(format!("inspa-sample-dir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&res);
        assert_eq!(sample_dir(None), None);
        assert_eq!(sample_dir(Some(res.as_path())), None);
        std::fs::create_dir_all(res.join("sample")).unwrap();
        assert_eq!(sample_dir(Some(res.as_path())), None);
        std::fs::write(res.join("sample").join("sample.json"), "{}").unwrap();
        assert_eq!(sample_dir(Some(res.as_path())), Some(res.join("sample")));
        std::fs::remove_dir_all(&res).unwrap();
    }

    #[test]
    fn bundled_runtime_goes_last_on_path() {
        let rt = Runtime { node: "n".into(), cli: "c".into(), bin_dir: Some("/App/Resources/runtime/bin".into()), bundled: true };
        let path = rt.path_env(Some("/usr/bin:/App/Resources/runtime/bin:/bin"));
        assert_eq!(path, "/usr/bin:/bin:/App/Resources/runtime/bin");
        // A dev build on the system Node: the usual install places, since the launcher leaves PATH alone then.
        let dev = Runtime { node: "node".into(), cli: "c".into(), bin_dir: None, bundled: false };
        assert!(dev.path_env(Some("/usr/bin:/bin")).contains("/opt/homebrew/bin"));
    }

    #[test]
    fn watcher_is_a_data_url_without_raw_newlines() {
        let u = watcher_import();
        assert!(u.starts_with("data:text/javascript,"));
        assert!(!u.contains('\n') && !u.contains('#'));
    }

    // --- The launcher's whole life against a fake launcher (a Node script, so `node` must be on PATH) that
    // starts a grandchild in a process group of its own and records it, as the real launcher records a dev server.
    // On SIGTERM it exits WITHOUT stopping that grandchild, the worst case the sweep has to cover.

    const FAKE: &str = r#"const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const mode = process.env.FAKE_MODE || "ok";
if (mode === "garbage") { process.stderr.write("fake: cannot start\n"); process.stdout.write("not json\n"); setInterval(() => {}, 1000); }
else {
  const after = Date.now();
  // A node leader (its environment, with the run id, is readable) with an Apple sleep in its group.
  const g = spawn(process.execPath, ["-e", "require('child_process').spawn('/bin/sleep',['60'],{stdio:'ignore'}); setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
  const dir = process.env.INSPA_PROC_DIR;
  if (dir) fs.writeFileSync(path.join(dir, g.pid + ".json"), JSON.stringify({ pid: g.pid, after, before: Date.now(), what: "grandchild" }));
  fs.writeFileSync(process.env.FAKE_PIDS, String(g.pid));
  process.on("SIGTERM", () => { if (mode !== "stubborn") process.exit(0); });
  process.stdout.write(JSON.stringify({ url: "http://127.0.0.1:1/", token: "t", pid: process.pid }) + "\n");
  setInterval(() => {}, 1000);
}
"#;

    const RUN: &str = "abcdef0123456789abcdef0123456789";

    struct Fake {
        dir: PathBuf,
        launcher: Arc<Launcher>,
        grandchild: i32,
    }

    fn alive(pid: i32) -> bool {
        unsafe { libc::kill(pid, 0) == 0 }
    }

    fn wait_gone(pid: i32, within: Duration) -> bool {
        let end = Instant::now() + within;
        while alive(pid) {
            if Instant::now() > end {
                return false;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        true
    }

    fn start_fake(name: &str, mode: &str) -> Result<Fake, String> {
        let dir = std::env::temp_dir().join(format!("inspa-fake-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("run")).unwrap();
        let script = dir.join("fake-launcher.cjs");
        std::fs::write(&script, FAKE).unwrap();
        let rt = Runtime { node: "node".into(), cli: script, bin_dir: None, bundled: false };
        let pids = dir.join("pids");
        let opts = StartOptions {
            proc_dir: Some(dir.join("run")),
            run_id: Some(RUN.into()),
            env: vec![("FAKE_MODE".into(), mode.into()), ("FAKE_PIDS".into(), pids.to_string_lossy().into())],
        };
        let launcher = Arc::new(start(&rt, Duration::from_secs(20), &opts)?);
        let grandchild = std::fs::read_to_string(&pids).unwrap().trim().parse().unwrap();
        assert!(alive(grandchild));
        Ok(Fake { dir, launcher, grandchild })
    }

    impl Fake {
        fn run_dir(&self) -> PathBuf {
            self.dir.join("run")
        }
        fn nothing_left(&self) {
            assert!(wait_gone(self.launcher.pid(), Duration::from_secs(2)), "launcher left");
            assert!(wait_gone(self.grandchild, Duration::from_secs(2)), "grandchild left");
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn quit_stops_the_launcher_and_the_sweep_takes_what_it_left() {
        let f = start_fake("quit", "ok").unwrap();
        assert_eq!(f.launcher.info.token, "t");
        // The launcher recorded itself next to its grandchild.
        assert_eq!(procs::read_records(&f.run_dir()).len(), 2);
        let how = f.launcher.stop(Duration::from_secs(5));
        assert!(how.contains("code 0"), "{how}");
        assert!(alive(f.grandchild), "the fake leaves its grandchild, so the sweep is what removes it");
        let report = procs::sweep(&f.run_dir(), RUN, Duration::from_secs(2));
        assert_eq!(report.signalled.len(), 1, "{report:?}");
        f.nothing_left();
    }

    #[test]
    fn a_launcher_killed_with_sigkill_is_noticed_and_swept() {
        let f = start_fake("sigkill", "ok").unwrap();
        let (tx, rx) = mpsc::channel();
        f.launcher.watch(move |how| {
            let _ = tx.send(how);
        });
        unsafe { libc::kill(f.launcher.pid(), libc::SIGKILL) };
        let how = rx.recv_timeout(Duration::from_secs(2)).expect("the watcher noticed");
        assert!(how.contains("signal 9"), "{how}");
        procs::sweep(&f.run_dir(), RUN, Duration::from_secs(2));
        f.nothing_left();
    }

    #[test]
    fn a_launcher_that_ignores_sigterm_is_killed_after_the_grace() {
        let f = start_fake("stubborn", "stubborn").unwrap();
        let t = Instant::now();
        let how = f.launcher.stop(Duration::from_millis(800));
        assert!(how.contains("signal 9"), "{how}");
        procs::sweep(&f.run_dir(), RUN, Duration::from_millis(500));
        assert!(t.elapsed() < Duration::from_secs(4));
        f.nothing_left();
    }

    #[test]
    fn the_launcher_stops_itself_when_the_shell_goes_away() {
        // The kernel closes the stdin pipe when the shell dies, however it dies; dropping it here is the same.
        let f = start_fake("lifeline", "ok").unwrap();
        f.launcher.drop_lifeline();
        assert!(wait_gone(f.launcher.pid(), Duration::from_secs(3)) || f.launcher.exited().is_some());
        procs::sweep(&f.run_dir(), RUN, Duration::from_secs(2));
        f.nothing_left();
    }

    #[test]
    fn a_launcher_that_prints_garbage_fails_with_its_stderr_and_leaves_nothing() {
        let dir = std::env::temp_dir().join(format!("inspa-fake-{}-garbage", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-launcher.cjs");
        std::fs::write(&script, FAKE).unwrap();
        let rt = Runtime { node: "node".into(), cli: script, bin_dir: None, bundled: false };
        let opts = StartOptions { proc_dir: Some(dir.join("run")), run_id: Some(RUN.into()), env: vec![("FAKE_MODE".into(), "garbage".into())] };
        let err = start(&rt, Duration::from_secs(20), &opts).err().expect("must fail");
        assert!(err.contains("not its JSON line"), "{err}");
        assert!(err.contains("fake: cannot start"), "{err}");
        let recs = procs::read_records(&dir.join("run"));
        assert_eq!(recs.len(), 1);
        assert!(wait_gone(recs[0].1.pid, Duration::from_secs(2)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_runtime_fails_at_once() {
        let rt = Runtime { node: "/nonexistent/node".into(), cli: "x".into(), bin_dir: None, bundled: false };
        let err = start(&rt, Duration::from_secs(1), &StartOptions::default()).err().unwrap();
        assert!(err.contains("could not run"), "{err}");
    }
}
