//! What the app started, and sweeping it (#1466).
//!
//! Every run of the shell gets a folder of its own, `<app data>/runs/<run id>/`, where the run id is 128 random
//! bits. The launcher gets `INSPA_PROC_DIR=<that folder>` and `INSPA_RUN_ID=<run id>`; every process started under
//! the app inherits both. Whatever starts a process group records it there, one JSON file per group:
//! `{pid, after, before, what}`, the leader's pid and the wall-clock window in ms in which it was spawned
//! (packages/cli/src/launcher/owned.ts). The shell records the launcher the same way, and itself in `shell.json`
//! with the run id and the machine's boot time; `shell.json` is never swept.
//!
//! **A process is signalled only when it is proven to be the app's, one process at a time**:
//! its environment, read from the kernel (`KERN_PROCARGS2`, same user only), holds `INSPA_RUN_ID=<this run's id>`.
//! 128 random bits cannot be in an unrelated process's environment. On top of that:
//! - a recorded leader must also have started inside its recorded spawn window (both bounds);
//! - a proven live leader's whole group is signalled with `kill(-pgid)`: while the leader lives its pgid cannot be
//!   reused, and nothing outside its session can join its group;
//! - a group whose leader is gone is never signalled as a group: each remaining member is signalled only if it,
//!   itself, carries the run id and started after the record's window opened;
//! - a process descending from a proven one (another group, say a dev server a session did not record) is
//!   signalled only if it carries the run id too.
//! A process whose environment cannot be read is never signalled by itself: it is left running and reported
//! (`SweepReport::unproven`), which is better than killing something that is not ours. Never by name.
//! Measured on macOS 26: node, npm, vite, esbuild and git expose their environment to the same user; Apple's own
//! binaries (`/bin/sh`, `/bin/sleep`) expose none. Those are still stopped when they sit in the group of a proven
//! leader (`npm run dev` leads the group that holds its `sh`), and otherwise reported, not killed. Not every Mac
//! hides them: CI's hosted macOS runner shows Apple binaries' environment too (#254), and there they prove
//! themselves like node does.
//!
//! A run folder from an earlier boot of the machine, one older than `MAX_AGE`, or one whose `shell.json` is
//! missing or malformed is deleted unread. Malformed records are deleted unread.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The folder for this run's records.
pub const PROC_DIR_ENV: &str = "INSPA_PROC_DIR";
/// This run's id, in the environment of every process started under the app: the proof of ownership.
pub const RUN_ID_ENV: &str = "INSPA_RUN_ID";
const SHELL_FILE: &str = "shell.json";
/// Date.now() rounds down to the ms, and the record's `before` is taken after spawn returns.
const SLACK_MS: f64 = 20.0;
/// An earlier run's folder older than this is deleted unread.
pub const MAX_AGE: Duration = Duration::from_secs(3 * 24 * 3600);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Record {
    pub pid: i32,
    pub after: u64,
    pub before: u64,
    #[serde(default)]
    pub what: String,
    /// shell.json only: the run id and the machine's boot time (s since the epoch).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boot: Option<u64>,
}

impl Record {
    pub fn new(pid: i32, after: u64, before: u64, what: &str) -> Record {
        Record { pid, after, before, what: what.into(), run: None, boot: None }
    }

    fn contains(&self, start_ms: f64) -> bool {
        start_ms >= self.after as f64 - SLACK_MS && start_ms <= self.before as f64 + SLACK_MS
    }

    /// A record that can name a process: a real pid, a window that is not reversed, not in the future, not huge.
    fn sane(&self, now: u64) -> bool {
        self.pid > 1 && self.after > 0 && self.before >= self.after && self.before - self.after <= 60_000 && self.before <= now + 60_000
    }
}

/// One process, as the kernel reports it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProcInfo {
    pub pid: i32,
    pub ppid: i32,
    pub pgid: i32,
    /// Start time, ms since the epoch (with the µs part).
    pub start_ms: f64,
}

/// What the kernel says about a process's environment and this run's id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Proof {
    /// `INSPA_RUN_ID=<id>` is in its environment.
    Ours,
    /// Its environment was read and the id is not there.
    NotOurs,
    /// Its environment could not be read (another user, a protected process, or it just exited).
    Unknown,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Every process on the machine (pid, group, start time). Empty where not implemented.
#[cfg(target_os = "macos")]
pub fn snapshot() -> Vec<ProcInfo> {
    use std::mem::size_of;
    unsafe {
        let n = libc::proc_listallpids(std::ptr::null_mut(), 0);
        if n <= 0 {
            return vec![];
        }
        let mut pids = vec![0i32; n as usize + 256];
        let got = libc::proc_listallpids(pids.as_mut_ptr() as *mut libc::c_void, (pids.len() * size_of::<i32>()) as libc::c_int);
        if got <= 0 {
            return vec![];
        }
        pids.truncate(got as usize);
        pids.into_iter().filter(|p| *p > 0).filter_map(info).collect()
    }
}

#[cfg(target_os = "macos")]
pub fn info(pid: i32) -> Option<ProcInfo> {
    use std::mem::{size_of, zeroed};
    unsafe {
        let mut bsd: libc::proc_bsdinfo = zeroed();
        let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
        let r = libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, &mut bsd as *mut _ as *mut libc::c_void, size);
        if r != size {
            return None;
        }
        Some(ProcInfo {
            pid,
            ppid: bsd.pbi_ppid as i32,
            pgid: bsd.pbi_pgid as i32,
            start_ms: bsd.pbi_start_tvsec as f64 * 1000.0 + bsd.pbi_start_tvusec as f64 / 1000.0,
        })
    }
}

/// The environment of `pid` (`KERN_PROCARGS2`: argc, the executable path, argv, then the environment).
#[cfg(target_os = "macos")]
pub fn environment(pid: i32) -> Option<Vec<String>> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut size: libc::size_t = 0;
    unsafe {
        if libc::sysctl(mib.as_mut_ptr(), 3, std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0) != 0 || size < 4 {
            return None;
        }
        let mut buf = vec![0u8; size];
        if libc::sysctl(mib.as_mut_ptr(), 3, buf.as_mut_ptr() as *mut libc::c_void, &mut size, std::ptr::null_mut(), 0) != 0 {
            return None;
        }
        buf.truncate(size);
        parse_procargs(&buf)
    }
}

/// Split a `KERN_PROCARGS2` buffer into the environment strings.
pub fn parse_procargs(buf: &[u8]) -> Option<Vec<String>> {
    if buf.len() < 4 {
        return None;
    }
    let argc = i32::from_ne_bytes(buf[..4].try_into().ok()?);
    if argc < 0 {
        return None;
    }
    let rest = &buf[4..];
    // The executable path, then NUL padding, then argc arguments, then the environment until an empty string.
    let mut i = rest.iter().position(|b| *b == 0)?;
    while i < rest.len() && rest[i] == 0 {
        i += 1;
    }
    let mut strings = rest[i..].split(|b| *b == 0);
    for _ in 0..argc {
        strings.next()?;
    }
    Some(strings.take_while(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).into_owned()).collect())
}

#[cfg(not(target_os = "macos"))]
pub fn snapshot() -> Vec<ProcInfo> {
    vec![]
}

#[cfg(not(target_os = "macos"))]
pub fn info(_pid: i32) -> Option<ProcInfo> {
    None
}

#[cfg(not(target_os = "macos"))]
pub fn environment(_pid: i32) -> Option<Vec<String>> {
    None
}

/// Does `pid` carry this run's id? Read from the kernel.
pub fn proof(pid: i32, run_id: &str) -> Proof {
    if run_id.len() < 16 {
        return Proof::Unknown;
    }
    let want = format!("{RUN_ID_ENV}={run_id}");
    match environment(pid) {
        Some(env) if env.iter().any(|e| *e == want) => Proof::Ours,
        // macOS hands out no environment at all for Apple's own binaries (`/bin/sh`, `/bin/sleep`), even to the
        // same user: that is "cannot tell", not "not ours".
        Some(env) if env.is_empty() => Proof::Unknown,
        Some(_) => Proof::NotOurs,
        None => Proof::Unknown,
    }
}

/// The machine's boot time, s since the epoch.
#[cfg(target_os = "macos")]
pub fn boot_time() -> Option<u64> {
    let mut mib = [libc::CTL_KERN, libc::KERN_BOOTTIME];
    let mut tv: libc::timeval = unsafe { std::mem::zeroed() };
    let mut size = std::mem::size_of::<libc::timeval>();
    let r = unsafe { libc::sysctl(mib.as_mut_ptr(), 2, &mut tv as *mut _ as *mut libc::c_void, &mut size, std::ptr::null_mut(), 0) };
    (r == 0 && tv.tv_sec > 0).then_some(tv.tv_sec as u64)
}

#[cfg(not(target_os = "macos"))]
pub fn boot_time() -> Option<u64> {
    None
}

/// What a sweep may signal, and what it must leave alone and report.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Plan {
    /// Proven live group leaders: `kill(-pgid)`.
    pub groups: Vec<i32>,
    /// Individually proven processes outside those groups: `kill(pid)`.
    pub pids: Vec<i32>,
    /// Processes that may be the app's but could not be proven (environment unreadable): left alone.
    pub unproven: Vec<i32>,
}

/// Decide, from the records, a snapshot of the machine and a proof for each pid, what to signal.
pub fn plan(records: &[Record], procs: &[ProcInfo], prove: &dyn Fn(i32) -> Proof) -> Plan {
    let mut out = Plan::default();
    let now = now_ms();
    let mut covered: Vec<i32> = vec![];
    let push_unproven = |out: &mut Plan, pid: i32| {
        if !out.unproven.contains(&pid) {
            out.unproven.push(pid);
        }
    };
    for r in records.iter().filter(|r| r.sane(now)) {
        match procs.iter().find(|p| p.pid == r.pid) {
            Some(leader) => {
                if !r.contains(leader.start_ms) || out.groups.contains(&r.pid) || out.pids.contains(&r.pid) {
                    continue;
                }
                match prove(leader.pid) {
                    Proof::Ours if leader.pgid == leader.pid => out.groups.push(leader.pid),
                    Proof::Ours => out.pids.push(leader.pid),
                    Proof::NotOurs => {}
                    Proof::Unknown => {
                        // Left alone, but its group's members may prove themselves (npm sets its process title, which
                        // overwrites the environment the kernel shows; its vite and esbuild do not).
                        push_unproven(&mut out, leader.pid);
                        for m in procs.iter().filter(|p| p.pgid == r.pid && p.pid != r.pid && p.pid > 1 && p.start_ms >= r.after as f64 - SLACK_MS) {
                            if out.pids.contains(&m.pid) {
                                continue;
                            }
                            match prove(m.pid) {
                                Proof::Ours => out.pids.push(m.pid),
                                Proof::NotOurs => {}
                                Proof::Unknown => push_unproven(&mut out, m.pid),
                            }
                        }
                    }
                }
            }
            None => {
                // The leader is gone: never the group, only members that prove themselves.
                for m in procs.iter().filter(|p| p.pgid == r.pid && p.pid > 1 && p.start_ms >= r.after as f64 - SLACK_MS) {
                    if out.pids.contains(&m.pid) {
                        continue;
                    }
                    match prove(m.pid) {
                        Proof::Ours => out.pids.push(m.pid),
                        Proof::NotOurs => {}
                        Proof::Unknown => push_unproven(&mut out, m.pid),
                    }
                }
            }
        }
    }
    // Everything already covered: the members of proven groups and the proven pids.
    covered.extend(procs.iter().filter(|p| out.groups.contains(&p.pgid)).map(|p| p.pid));
    covered.extend(out.pids.iter().copied());
    // Descendants in other groups, each proven by itself.
    let mut i = 0;
    while i < covered.len() {
        let parent = covered[i];
        let children: Vec<ProcInfo> = procs.iter().filter(|p| p.ppid == parent && p.pid > 1 && !covered.contains(&p.pid)).copied().collect();
        for c in children {
            match prove(c.pid) {
                Proof::Ours => {
                    if c.pgid == c.pid && !out.groups.contains(&c.pid) {
                        out.groups.push(c.pid);
                        covered.extend(procs.iter().filter(|p| p.pgid == c.pid && !covered.contains(&p.pid)).map(|p| p.pid).collect::<Vec<_>>());
                    } else {
                        out.pids.push(c.pid);
                    }
                    if !covered.contains(&c.pid) {
                        covered.push(c.pid);
                    }
                }
                Proof::NotOurs => {}
                Proof::Unknown => push_unproven(&mut out, c.pid),
            }
        }
        i += 1;
    }
    out.unproven.retain(|p| !covered.contains(p));
    out
}

/// The records in a run folder (not `shell.json`, not half-written files). Malformed ones are deleted unread.
pub fn read_records(dir: &Path) -> Vec<(PathBuf, Record)> {
    let Ok(entries) = fs::read_dir(dir) else { return vec![] };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json") && p.file_name().is_some_and(|n| n != SHELL_FILE))
        .filter_map(|p| match fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str::<Record>(&s).ok()) {
            Some(rec) => Some((p, rec)),
            None => {
                let _ = fs::remove_file(&p);
                None
            }
        })
        .collect()
}

pub fn write_record(dir: &Path, name: &str, rec: &Record) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("{name}.tmp"));
    fs::write(&tmp, serde_json::to_vec(rec)?)?;
    fs::rename(tmp, dir.join(name))
}

/// Signals, where there are any.
#[cfg(unix)]
mod signals {
    pub const TERM: i32 = libc::SIGTERM;
    pub const KILL: i32 = libc::SIGKILL;

    pub unsafe fn kill(pid: i32, sig: i32) -> i32 {
        libc::kill(pid, sig)
    }

    /// The last `kill` failed only because the process is not ours to signal: it exists.
    pub fn not_permitted() -> bool {
        std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
}

/// Windows has no signals and nothing is stopped from this file: `snapshot()` is empty there, so a plan never names
/// a process. The launcher's Job Object (winjob.rs) is what stops everything the app started.
#[cfg(not(unix))]
mod signals {
    pub const TERM: i32 = 15;
    pub const KILL: i32 = 9;

    pub unsafe fn kill(_pid: i32, _sig: i32) -> i32 {
        -1
    }

    pub fn not_permitted() -> bool {
        false
    }
}

/// Random bytes from the system, for the run id.
#[cfg(unix)]
fn random(bytes: &mut [u8]) -> io::Result<()> {
    fs::File::open("/dev/urandom").and_then(|mut f| io::Read::read_exact(&mut f, bytes))
}

#[cfg(windows)]
fn random(bytes: &mut [u8]) -> io::Result<()> {
    #[link(name = "advapi32")]
    extern "system" {
        // RtlGenRandom.
        fn SystemFunction036(buffer: *mut u8, len: u32) -> u8;
    }
    if unsafe { SystemFunction036(bytes.as_mut_ptr(), bytes.len() as u32) } == 0 {
        return Err(io::Error::other("the system gave no random bytes"));
    }
    Ok(())
}

fn group_alive(pgid: i32) -> bool {
    let r = unsafe { signals::kill(-pgid, 0) };
    r == 0 || signals::not_permitted()
}

fn alive(pid: i32) -> bool {
    unsafe { signals::kill(pid, 0) == 0 }
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct SweepReport {
    /// Groups and processes that were proven the app's and signalled.
    pub signalled: Vec<String>,
    /// Of those, the ones that needed SIGKILL.
    pub killed: Vec<String>,
    /// Processes that may be the app's but could not be proven: left running.
    pub unproven: Vec<String>,
}

/// Stop every proven process recorded in `dir` for run `run_id`: SIGTERM, up to `grace` for them to go, then
/// SIGKILL. Records of groups that are gone (or were never ours) are removed. Blocks up to `grace` plus a moment:
/// call it off the main thread.
pub fn sweep(dir: &Path, run_id: &str, grace: Duration) -> SweepReport {
    let records = read_records(dir);
    let recs: Vec<Record> = records.iter().map(|(_, r)| r.clone()).collect();
    let procs = snapshot();
    let p = plan(&recs, &procs, &|pid| proof(pid, run_id));
    let what = |pgid: i32| recs.iter().find(|r| r.pid == pgid).map(|r| format!("{} (pid {pgid})", r.what)).unwrap_or_else(|| format!("process group {pgid}"));
    let any_alive = || p.groups.iter().any(|g| group_alive(*g)) || p.pids.iter().any(|x| alive(*x));
    let signal = |sig: i32| unsafe {
        for g in &p.groups {
            signals::kill(-g, sig);
        }
        for x in &p.pids {
            signals::kill(*x, sig);
        }
    };
    let mut report = SweepReport {
        signalled: p.groups.iter().map(|g| what(*g)).chain(p.pids.iter().map(|x| format!("process {x}"))).collect(),
        unproven: p.unproven.iter().map(|x| format!("process {x}")).collect(),
        ..Default::default()
    };
    signal(signals::TERM);
    let deadline = Instant::now() + grace;
    while any_alive() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    if any_alive() {
        // Only what was proven above, and only while it is still the same process (same start time).
        report.killed = p.groups.iter().filter(|g| group_alive(**g)).map(|g| what(*g)).chain(p.pids.iter().filter(|x| alive(**x)).map(|x| format!("process {x}"))).collect();
        unsafe {
            for g in &p.groups {
                if procs.iter().find(|q| q.pid == *g).is_some_and(|q| info(*g).is_none_or(|now| now.start_ms == q.start_ms)) {
                    signals::kill(-g, signals::KILL);
                }
            }
            for x in &p.pids {
                if procs.iter().find(|q| q.pid == *x).is_some_and(|q| info(*x).is_some_and(|now| now.start_ms == q.start_ms)) {
                    signals::kill(*x, signals::KILL);
                }
            }
        }
    }
    for _ in 0..40 {
        if !any_alive() {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    // What could not be proven and is still there (an unproven npm usually exits once its proven vite has).
    report.unproven = p.unproven.iter().filter(|x| alive(**x)).map(|x| format!("process {x}")).collect();
    for (path, r) in &records {
        let still_ours = p.groups.contains(&r.pid) && group_alive(r.pid);
        if !still_ours && !p.unproven.iter().any(|u| procs.iter().any(|q| q.pid == *u && q.pgid == r.pid)) {
            let _ = fs::remove_file(path);
        }
    }
    report
}

/// This run's folder.
#[derive(Debug, Clone)]
pub struct RunDir {
    pub path: PathBuf,
    pub id: String,
}

impl RunDir {
    /// A new folder under `base` named by a fresh run id, holding `shell.json` for this process.
    pub fn create(base: &Path) -> io::Result<RunDir> {
        let mut bytes = [0u8; 16];
        random(&mut bytes)?;
        let id: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let path = base.join(&id);
        fs::create_dir_all(&path)?;
        let me = std::process::id() as i32;
        let start = info(me).map(|p| p.start_ms as u64).unwrap_or_else(now_ms);
        let rec = Record { run: Some(id.clone()), boot: boot_time(), ..Record::new(me, start, start + 1, "shell") };
        write_record(&path, SHELL_FILE, &rec)?;
        Ok(RunDir { path, id })
    }

    pub fn sweep(&self, grace: Duration) -> SweepReport {
        sweep(&self.path, &self.id, grace)
    }

    /// Remove the folder once nothing in it is running.
    pub fn remove(&self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// What to do with an earlier run's folder.
#[derive(Debug, Clone, PartialEq)]
pub enum Stale {
    /// Its shell still runs: leave it.
    Live,
    /// Delete it unread (another boot, too old, no or a bad `shell.json`).
    Discard(&'static str),
    /// Sweep it with this run id, then delete it.
    Sweep(String),
}

pub fn judge_stale(dir: &Path, boot: Option<u64>, now: u64) -> Stale {
    let Some(shell) = fs::read_to_string(dir.join(SHELL_FILE)).ok().and_then(|s| serde_json::from_str::<Record>(&s).ok()) else {
        return Stale::Discard("no shell.json");
    };
    let Some(run) = shell.run.clone().filter(|r| r.len() == 32 && dir.file_name().is_some_and(|n| n.to_string_lossy() == *r)) else {
        return Stale::Discard("no run id");
    };
    match (shell.boot, boot) {
        (Some(a), Some(b)) if a.abs_diff(b) <= 2 => {}
        _ => return Stale::Discard("another boot"),
    }
    if now.saturating_sub(shell.after) > MAX_AGE.as_millis() as u64 {
        return Stale::Discard("too old");
    }
    if info(shell.pid).is_some_and(|p| (p.start_ms - shell.after as f64).abs() <= 1000.0) {
        return Stale::Live;
    }
    Stale::Sweep(run)
}

/// Sweep and remove the folders of earlier runs whose shell is gone. Returns what was stopped and what could not
/// be proven (left running).
pub fn sweep_stale(base: &Path, current: &Path, grace: Duration) -> SweepReport {
    let Ok(entries) = fs::read_dir(base) else { return SweepReport::default() };
    let (boot, now) = (boot_time(), now_ms());
    let mut all = SweepReport::default();
    for dir in entries.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p != current) {
        match judge_stale(&dir, boot, now) {
            Stale::Live => continue,
            Stale::Discard(why) => eprintln!("[shell] discarding {} unread: {why}", dir.display()),
            Stale::Sweep(run) => {
                let r = sweep(&dir, &run, grace);
                all.signalled.extend(r.signalled);
                all.killed.extend(r.killed);
                all.unproven.extend(r.unproven);
            }
        }
        let _ = fs::remove_dir_all(&dir);
    }
    all
}

// Unix only: these drive real process groups with signals.
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command, Stdio};

    const RUN: &str = "0123456789abcdef0123456789abcdef";

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("inspa-procs-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    struct Reaped {
        pid: i32,
        done: std::sync::mpsc::Receiver<()>,
    }

    /// Reaped by a thread, as the launcher reaps its children, so a finished leader is not left as a zombie.
    fn reaped(mut child: Child) -> Reaped {
        let pid = child.id() as i32;
        let (tx, done) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = child.wait();
            let _ = tx.send(());
        });
        Reaped { pid, done }
    }

    impl Reaped {
        fn running(&self) -> bool {
            matches!(self.done.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty))
        }
    }

    fn reap(c: Reaped) {
        unsafe { libc::kill(-c.pid, libc::SIGKILL) };
        let _ = c.done.recv_timeout(Duration::from_secs(2));
    }

    fn node_bin() -> String {
        let out = Command::new("/bin/sh").args(["-c", "command -v node"]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// `node -e <js>` leading its own group (node, so the kernel shows its environment), with `run` as its run id
    /// (None: not the app's), recorded in `dir`.
    fn group(dir: &Path, js: &str, run: Option<&str>) -> (Reaped, Record) {
        let after = now_ms();
        let mut cmd = Command::new(node_bin());
        cmd.arg("-e").arg(js).stdin(Stdio::null()).process_group(0).env_remove(RUN_ID_ENV);
        if let Some(r) = run {
            cmd.env(RUN_ID_ENV, r);
        }
        let child = cmd.spawn().unwrap();
        let rec = Record::new(child.id() as i32, after, now_ms(), "test group");
        write_record(dir, &format!("{}.json", rec.pid), &rec).unwrap();
        (reaped(child), rec)
    }

    const IDLE: &str = "setInterval(()=>{},1000)";
    /// A node leader with an Apple `sleep` in its group: the sleep's environment is unreadable.
    const WITH_SLEEP: &str = "require('child_process').spawn('/bin/sleep',['30'],{stdio:'ignore'}); setInterval(()=>{},1000)";

    fn rec(pid: i32, after: u64, before: u64) -> Record {
        Record::new(pid, after, before, "x")
    }

    fn pi(pid: i32, ppid: i32, pgid: i32, start_ms: f64) -> ProcInfo {
        ProcInfo { pid, ppid, pgid, start_ms }
    }

    fn ours(list: &'static [i32]) -> impl Fn(i32) -> Proof {
        move |pid| if list.contains(&pid) { Proof::Ours } else { Proof::NotOurs }
    }

    /// Does the kernel hide this Apple binary's environment from us? It does on a Mac with System Integrity
    /// Protection on (measured on macOS 26) but not on CI's hosted macOS runner (#254), so the tests that start
    /// `/bin/sleep` check whichever rule applies where they run. The plan() tests above cover the unprovable
    /// rules with a fake kernel on every machine.
    fn apple_env_hidden(pid: i32) -> bool {
        environment(pid).is_none_or(|env| env.is_empty())
    }

    /// Wait until `pid` runs `exe` (the kernel's path of its executable). `sh` prints a background job's pid (`$!`)
    /// as soon as it has forked, before the child has exec'd its program.
    #[cfg(target_os = "macos")]
    fn wait_image(pid: i32, exe: &str) -> bool {
        let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        for _ in 0..200 {
            let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr() as *mut libc::c_void, buf.len() as u32) };
            if n > 0 && buf[..n as usize] == *exe.as_bytes() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    /// Elsewhere `snapshot()` is empty: nothing to wait for.
    #[cfg(not(target_os = "macos"))]
    fn wait_image(_pid: i32, _exe: &str) -> bool {
        true
    }

    /// `apple_env_hidden` once the kernel's answer has settled. While a child is still exec'ing, the kernel can
    /// show no environment even where it does show Apple binaries' (#316: on CI's runner the test read "hidden",
    /// then the sweep a moment later read the run id and signalled the sleep). So: wait for the exec, then call the
    /// environment hidden only if it stays hidden; where it is shown, it shows within microseconds of the exec.
    fn settled_env_hidden(pid: i32, exe: &str) -> bool {
        assert!(wait_image(pid, exe), "process {pid} never ran {exe}");
        let until = Instant::now() + Duration::from_millis(500);
        loop {
            if !apple_env_hidden(pid) {
                return false;
            }
            if Instant::now() >= until {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn wait_gone(pid: i32) -> bool {
        for _ in 0..100 {
            if !alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    // --- plan(): the rules, with a fake kernel.

    const T: u64 = 1_790_000_000_000;

    #[test]
    fn a_live_leader_needs_both_its_window_and_the_run_id() {
        let procs = [pi(100, 1, 100, T as f64 + 0.4)];
        assert_eq!(plan(&[rec(100, T, T + 1)], &procs, &ours(&[100])).groups, vec![100]);
        // In the window, without the id: a same-millisecond unrelated process.
        assert_eq!(plan(&[rec(100, T, T + 1)], &procs, &ours(&[])), Plan::default());
        // With the id but outside the window (both bounds).
        assert_eq!(plan(&[rec(100, T - 5_000, T - 4_999)], &procs, &ours(&[100])), Plan::default());
        assert_eq!(plan(&[rec(100, T + 5_000, T + 5_001)], &procs, &ours(&[100])), Plan::default());
    }

    #[test]
    fn a_reused_pgid_of_an_unrelated_leaderless_group_survives() {
        // QA's case: a crashed run recorded group 200; the id now names someone else's group whose leader exited.
        // Its members are all younger than the record (as after a reboot, or days later), but carry no run id.
        let procs = [pi(201, 1, 200, (T + 86_400_000) as f64), pi(202, 201, 200, (T + 86_400_001) as f64)];
        assert_eq!(plan(&[rec(200, T, T + 1)], &procs, &ours(&[])), Plan::default());
    }

    #[test]
    fn a_leaderless_group_is_signalled_member_by_member_never_as_a_group() {
        let procs = [pi(301, 1, 300, (T + 10) as f64), pi(302, 301, 300, (T + 20) as f64), pi(303, 1, 300, (T + 30) as f64)];
        let p = plan(&[rec(300, T, T + 1)], &procs, &ours(&[301, 302]));
        assert!(p.groups.is_empty());
        assert_eq!(p.pids, vec![301, 302], "303 has no run id: left alone");
        // A member that started before the record cannot be ours, whatever its environment says.
        let old = [pi(304, 1, 300, (T - 10_000) as f64)];
        assert_eq!(plan(&[rec(300, T, T + 1)], &old, &ours(&[304])), Plan::default());
    }

    #[test]
    fn under_an_unprovable_live_leader_each_member_proves_itself() {
        // `npm run dev` (100, environment hidden by its process title) leads vite (101) and esbuild (102); 103 joined
        // without the id.
        let procs = [pi(100, 1, 100, T as f64), pi(101, 100, 100, (T + 5) as f64), pi(102, 101, 100, (T + 6) as f64), pi(103, 100, 100, (T + 7) as f64)];
        let p = plan(&[rec(100, T, T + 1)], &procs, &|pid| match pid {
            100 => Proof::Unknown,
            101 | 102 => Proof::Ours,
            _ => Proof::NotOurs,
        });
        assert!(p.groups.is_empty(), "never the group on inference");
        assert_eq!(p.pids, vec![101, 102]);
        assert_eq!(p.unproven, vec![100]);
    }

    #[test]
    fn an_unreadable_environment_is_left_running_and_reported() {
        let procs = [pi(400, 1, 400, T as f64), pi(501, 1, 500, (T + 9) as f64)];
        let p = plan(&[rec(400, T, T + 1), rec(500, T, T + 1)], &procs, &|_| Proof::Unknown);
        assert!(p.groups.is_empty() && p.pids.is_empty());
        assert_eq!(p.unproven, vec![400, 501]);
    }

    #[test]
    fn descendants_in_other_groups_are_signalled_only_with_the_run_id() {
        // Session 100 (recorded) started 300 (its own group, unrecorded) and 303 (in someone's group 999).
        // 302 leads its own group under 300 but scrubbed its environment.
        let procs = [pi(100, 1, 100, T as f64), pi(300, 100, 300, T as f64 + 5.0), pi(301, 300, 300, T as f64 + 6.0), pi(302, 300, 302, T as f64 + 7.0), pi(303, 100, 999, T as f64 + 8.0), pi(400, 1, 400, T as f64)];
        let p = plan(&[rec(100, T, T + 1)], &procs, &ours(&[100, 300, 301, 303]));
        assert_eq!(p.groups, vec![100, 300]);
        assert_eq!(p.pids, vec![303]);
        let p = plan(&[rec(100, T, T + 1)], &procs, &|pid| if pid == 302 { Proof::Unknown } else { ours(&[100, 300, 301, 303])(pid) });
        assert_eq!(p.unproven, vec![302]);
    }

    #[test]
    fn malformed_and_impossible_records_name_nothing() {
        let procs = [pi(1, 0, 1, T as f64), pi(5, 1, 5, T as f64)];
        let everything = |_| Proof::Ours;
        for r in [rec(0, T, T + 1), rec(1, T, T + 1), rec(-1, T, T + 1), rec(5, T + 10, T), rec(5, 0, 0), rec(5, T, T + 3_600_000), rec(5, now_ms() + 3_600_000, now_ms() + 3_600_001)] {
            assert_eq!(plan(&[r.clone()], &procs, &everything), Plan::default(), "{r:?}");
        }
        let dir = temp("malformed");
        fs::write(dir.join("123.json"), "{\"pid\":\"123\"}").unwrap();
        fs::write(dir.join("124.json"), "not json").unwrap();
        assert!(read_records(&dir).is_empty());
        assert!(fs::read_dir(&dir).unwrap().next().is_none(), "deleted unread");
    }

    // --- the kernel side.

    #[test]
    fn procargs_parsing() {
        let mut b = 2i32.to_ne_bytes().to_vec();
        b.extend_from_slice(b"/bin/node\0\0\0\0node\0-e\0A=1\0INSPA_RUN_ID=x\0\0junk\0");
        assert_eq!(parse_procargs(&b).unwrap(), vec!["A=1".to_string(), "INSPA_RUN_ID=x".into()]);
        assert!(parse_procargs(&[1, 0]).is_none());
        let mut bad = 9i32.to_ne_bytes().to_vec();
        bad.extend_from_slice(b"/x\0a\0");
        assert!(parse_procargs(&bad).is_none());
    }

    #[test]
    fn the_run_id_is_read_from_real_processes_and_a_scrubbed_child_is_not_ours() {
        let node = node_bin();
        let spawn = |args: &[&str], env: bool| {
            let mut c = Command::new(args[0]);
            // A pipe nobody writes to: `git cat-file --batch` waits on it instead of exiting.
            c.args(&args[1..]).process_group(0).stdin(Stdio::piped());
            if env {
                c.env(RUN_ID_ENV, RUN);
            }
            let mut child = c.spawn().unwrap();
            std::mem::forget(child.stdin.take());
            reaped(child)
        };
        let with = spawn(&[&node, "-e", IDLE], true);
        let scrubbed = spawn(&["/usr/bin/env", "-u", RUN_ID_ENV, &node, "-e", IDLE], true);
        let apple = spawn(&["/bin/sleep", "30"], true);
        let git = spawn(&["/usr/bin/git", "cat-file", "--batch"], true);
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(proof(with.pid, RUN), Proof::Ours);
        assert_eq!(proof(with.pid, "ffffffffffffffffffffffffffffffff"), Proof::NotOurs);
        assert_eq!(proof(scrubbed.pid, RUN), Proof::NotOurs, "a child that drops the variable is not ours");
        // An Apple binary that carries the id is never "not ours". Where the kernel hides its environment (a Mac
        // with System Integrity Protection on, measured on macOS 26) that is "cannot tell"; where it shows it (CI's
        // hosted macOS runner, #254) the id is read like node's.
        let hidden = apple_env_hidden(apple.pid);
        assert_eq!(proof(apple.pid, RUN), if hidden { Proof::Unknown } else { Proof::Ours }, "Apple sleep, environment hidden: {hidden}");
        assert_eq!(proof(git.pid, RUN), Proof::Ours);
        // Not a process, or not ours to read: never "ours".
        assert_eq!(proof(999_999, RUN), Proof::Unknown);
        assert_ne!(proof(1, RUN), Proof::Ours);
        for c in [with, scrubbed, apple, git] {
            reap(c);
        }
    }

    #[test]
    fn the_kernel_start_time_falls_inside_the_recorded_window() {
        let dir = temp("window");
        let (c, r) = group(&dir, IDLE, Some(RUN));
        let p = info(r.pid).expect("proc_pidinfo");
        assert!(r.contains(p.start_ms), "{r:?} {p:?}");
        assert_eq!(p.pgid, r.pid);
        assert!(boot_time().is_some_and(|b| b * 1000 < now_ms()));
        reap(c);
    }

    // --- sweep() against real process groups.

    #[test]
    fn sweep_stops_a_whole_proven_group_including_a_grandchild() {
        let dir = temp("tree");
        let (_c, r) = group(&dir, WITH_SLEEP, Some(RUN));
        std::thread::sleep(Duration::from_millis(200));
        let report = sweep(&dir, RUN, Duration::from_secs(2));
        assert_eq!(report.signalled.len(), 1, "{report:?}");
        assert!(report.killed.is_empty(), "{report:?}");
        assert!(!group_alive(r.pid), "the node leader and its unreadable sleep are both gone");
        assert!(read_records(&dir).is_empty());
    }

    #[test]
    fn a_leaderless_member_that_cannot_be_proven_is_left_running_and_reported() {
        let dir = temp("unproven");
        let after = now_ms();
        // An Apple sleep started under the app (it has the id, but the kernel will not show it), whose leader exited.
        let leader = Command::new("/bin/sh").arg("-c").arg("/bin/sleep 30 >/dev/null 2>&1 & echo $!").env(RUN_ID_ENV, RUN).stdout(Stdio::piped()).process_group(0).spawn().unwrap();
        let pgid = leader.id() as i32;
        let member: i32 = String::from_utf8_lossy(&leader.wait_with_output().unwrap().stdout).trim().parse().unwrap();
        write_record(&dir, &format!("{pgid}.json"), &rec(pgid, after, now_ms())).unwrap();
        // Judged once the sleep has exec'd and the kernel's answer has settled, so the sweep below sees the same.
        let hidden = settled_env_hidden(member, "/bin/sleep");
        let report = sweep(&dir, RUN, Duration::from_millis(200));
        if hidden {
            // The rule under test: unprovable, so left running and reported, never signalled.
            assert!(report.signalled.is_empty(), "{report:?}");
            assert_eq!(report.unproven, vec![format!("process {member}")]);
            assert!(alive(member));
            unsafe { libc::kill(member, libc::SIGKILL) };
        } else {
            // This kernel shows the sleep's environment (CI's hosted macOS runner, #254), so it proves itself and is
            // stopped as a single process: still never the group, and nothing is left unproven.
            assert_eq!(report.signalled, vec![format!("process {member}")], "{report:?}");
            assert!(report.unproven.is_empty(), "{report:?}");
            assert!(wait_gone(member));
        }
    }

    #[test]
    fn sweep_kills_a_proven_group_that_ignores_sigterm_after_the_grace() {
        let dir = temp("stubborn");
        let marker = dir.join("ready");
        let js = format!("process.on('SIGTERM',()=>{{}}); require('fs').writeFileSync({:?}, ''); setInterval(()=>{{}},1000)", marker.to_string_lossy());
        let (_c, r) = group(&dir, &js, Some(RUN));
        // Only once its SIGTERM handler is in place.
        for _ in 0..250 {
            if marker.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let t = Instant::now();
        let report = sweep(&dir, RUN, Duration::from_millis(500));
        assert!(t.elapsed() < Duration::from_secs(3));
        assert_eq!(report.killed.len(), 1, "{report:?}");
        assert!(!group_alive(r.pid));
    }

    #[test]
    fn sweep_leaves_a_process_in_its_window_without_the_run_id() {
        // Recorded with a correct window (as a same-second unrelated process would be), but not started by the app.
        let dir = temp("same-second");
        let (c, _r) = group(&dir, IDLE, None);
        std::thread::sleep(Duration::from_millis(100));
        let report = sweep(&dir, RUN, Duration::from_millis(200));
        assert!(report.signalled.is_empty(), "{report:?}");
        assert!(c.running());
        reap(c);
    }

    #[test]
    fn sweep_leaves_a_leaderless_unrelated_group_whose_id_a_record_names() {
        // QA's scenario with real processes: a group whose leader exited, its member still running, no run id.
        let dir = temp("leaderless");
        let after = now_ms();
        let leader = Command::new("/bin/sh").arg("-c").arg("sleep 30 >/dev/null 2>&1 & echo $!").env_remove(RUN_ID_ENV).stdout(Stdio::piped()).process_group(0).spawn().unwrap();
        let pgid = leader.id() as i32;
        let out = leader.wait_with_output().unwrap();
        let member: i32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
        // A record from a day ago naming that pgid (as a crashed run's would after pid reuse).
        let day = 86_400_000;
        write_record(&dir, &format!("{pgid}.json"), &rec(pgid, after - day, after - day + 1)).unwrap();
        let report = sweep(&dir, RUN, Duration::from_millis(200));
        assert!(report.signalled.is_empty(), "{report:?}");
        assert!(alive(member), "the unrelated sleep must survive");
        unsafe { libc::kill(member, libc::SIGKILL) };
    }

    // --- earlier runs.

    fn stale_run(base: &Path, id: &str, shell: Record) -> PathBuf {
        let dir = base.join(id);
        fs::create_dir_all(&dir).unwrap();
        write_record(&dir, SHELL_FILE, &shell).unwrap();
        dir
    }

    #[test]
    fn earlier_runs_from_another_boot_too_old_or_malformed_are_discarded_unread() {
        let base = temp("judge");
        let (boot, now) = (boot_time(), now_ms());
        let dead_shell = |after: u64, boot: Option<u64>, run: &str| Record { run: Some(run.into()), boot, ..rec(999_998, after, after + 1) };
        let ok = stale_run(&base, RUN, dead_shell(now - 60_000, boot, RUN));
        assert_eq!(judge_stale(&ok, boot, now), Stale::Sweep(RUN.into()));
        let id2 = "1123456789abcdef0123456789abcdef";
        let before_reboot = stale_run(&base, id2, dead_shell(now - 60_000, boot.map(|b| b - 3600), id2));
        assert_eq!(judge_stale(&before_reboot, boot, now), Stale::Discard("another boot"));
        let id3 = "2123456789abcdef0123456789abcdef";
        let old = stale_run(&base, id3, dead_shell(now - 4 * 86_400_000, boot, id3));
        assert_eq!(judge_stale(&old, boot, now), Stale::Discard("too old"));
        let id4 = "3123456789abcdef0123456789abcdef";
        let mismatched = stale_run(&base, id4, dead_shell(now - 60_000, boot, RUN));
        assert_eq!(judge_stale(&mismatched, boot, now), Stale::Discard("no run id"));
        let empty = base.join("4123456789abcdef0123456789abcdef");
        fs::create_dir_all(&empty).unwrap();
        fs::write(empty.join(SHELL_FILE), "{").unwrap();
        assert_eq!(judge_stale(&empty, boot, now), Stale::Discard("no shell.json"));
    }

    #[test]
    fn a_proven_leftover_from_a_crashed_run_is_stopped_at_the_next_start_and_a_live_run_is_left_alone() {
        let base = temp("stale");
        let boot = boot_time();
        let now = now_ms();
        // A crashed run (dead shell) whose dev server, started with that run's id, still runs.
        let dead = stale_run(&base, RUN, Record { run: Some(RUN.into()), boot, ..rec(999_997, now - 60_000, now - 59_999) });
        let (_c, r) = group(&dead, IDLE, Some(RUN));
        // A run whose shell is this test process: left alone.
        let live = RunDir::create(&base).unwrap();
        let (c2, r2) = group(&live.path, IDLE, Some(&live.id.clone()));
        let found = sweep_stale(&base, &base.join("current"), Duration::from_secs(2));
        assert_eq!(found.signalled.len(), 1, "{found:?}");
        assert!(wait_gone(r.pid));
        assert!(!dead.exists());
        assert!(group_alive(r2.pid));
        assert!(live.path.exists());
        reap(c2);
        live.remove();
    }

    #[test]
    fn a_day_old_crashed_run_naming_an_unrelated_sleep_does_not_touch_it() {
        // QA's scenario at the level of the next start: plant a day-old record of a crashed run naming the pgid of an
        // unrelated leaderless `sleep`. Discarded as too old; and even within the age limit it lacks the run id.
        let base = temp("planted");
        let leader = Command::new("/bin/sh").arg("-c").arg("sleep 30 >/dev/null 2>&1 & echo $!").env_remove(RUN_ID_ENV).stdout(Stdio::piped()).process_group(0).spawn().unwrap();
        let pgid = leader.id() as i32;
        let member: i32 = String::from_utf8_lossy(&leader.wait_with_output().unwrap().stdout).trim().parse().unwrap();
        let now = now_ms();
        for (id, age) in [(RUN, 86_400_000u64 * 4), ("5123456789abcdef0123456789abcdef", 3_600_000)] {
            let dir = stale_run(&base, id, Record { run: Some(id.into()), boot: boot_time(), ..rec(999_996, now - age, now - age + 1) });
            write_record(&dir, &format!("{pgid}.json"), &rec(pgid, now - age + 10, now - age + 11)).unwrap();
        }
        let found = sweep_stale(&base, &base.join("current"), Duration::from_millis(300));
        assert!(found.signalled.is_empty(), "{found:?}");
        assert!(alive(member), "the unrelated sleep must survive");
        assert!(fs::read_dir(&base).unwrap().next().is_none(), "both folders are gone");
        unsafe { libc::kill(member, libc::SIGKILL) };
    }
}
