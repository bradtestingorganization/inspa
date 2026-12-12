//! Install the inspa command (#1670, ON-7b platform half): a tiny `inspa` on PATH that runs the CLI bundled inside
//! the app with the person's arguments, like VS Code's `code`. Removing it takes it away again.
//!
//! Two files, so no Node on PATH is needed:
//! - the launcher, in the app's data folder: a shell script (`exec "<bundled node>" "<bundled bin/inspa.js>" "$@"`), or
//!   on Windows an `inspa.cmd` doing the same;
//! - on macOS and Linux a symlink named `inspa` in a folder on PATH, pointing at the launcher: `~/.local/bin` on Linux,
//!   on macOS `~/.local/bin` when that is on PATH, else `/usr/local/bin` (the only place that asks for an admin
//!   password). On Windows the launcher's folder itself is added to the user PATH (no admin).
//!
//! Std only (no Tauri): the path builders and the install/remove steps are tested on every OS's rules from any OS.

use std::path::{Path, PathBuf};
use std::process::Command;

/// The first line after the shebang of every launcher we write; remove only ever deletes a file that carries it.
pub const MARKER: &str = "inspa command, installed by the Inspa app";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Mac,
    Linux,
    Windows,
}

impl Os {
    pub fn current() -> Os {
        if cfg!(target_os = "macos") {
            Os::Mac
        } else if cfg!(windows) {
            Os::Windows
        } else {
            Os::Linux
        }
    }
    fn path_sep(self) -> char {
        if self == Os::Windows {
            ';'
        } else {
            ':'
        }
    }
}

/// What the machine looks like, read once by the caller (`Env::read`) so the plan itself is a pure function.
#[derive(Clone, Debug)]
pub struct Env {
    pub os: Os,
    pub home: PathBuf,
    /// The `PATH` the app sees (on Windows the user PATH plus the system one).
    pub path_var: String,
    /// The app's own data folder (Tauri's app data dir); the launcher lives in `<data>/bin`.
    pub data_dir: PathBuf,
}

impl Env {
    pub fn read(data_dir: PathBuf) -> Result<Env, String> {
        let os = Os::current();
        let home = std::env::var_os(if os == Os::Windows { "USERPROFILE" } else { "HOME" })
            .map(PathBuf::from)
            .ok_or("no home folder (HOME is not set)")?;
        let path_var = std::env::var("PATH").unwrap_or_default();
        Ok(Env { os, home, path_var, data_dir })
    }
}

/// Where the command goes, decided from `Env` alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub os: Os,
    /// The launcher script (`<data>/bin/inspa`, or `inspa.cmd` on Windows).
    pub launcher: PathBuf,
    /// The `inspa` the person types: a symlink on macOS and Linux; the launcher itself on Windows.
    pub command: PathBuf,
    /// The folder that must be on PATH for `inspa` to run.
    pub folder: PathBuf,
    /// Whether `folder` is on PATH already (Windows: we add it to the user PATH when it is not).
    pub on_path: bool,
    /// Only `/usr/local/bin` on macOS: writing there asks for an admin password.
    pub admin: bool,
}

/// True when `dir` is one of the entries of `path_var` (trailing separators ignored; case-insensitive on Windows).
pub fn on_path(os: Os, path_var: &str, dir: &Path) -> bool {
    let norm = |s: &str| {
        let t = s.trim_end_matches(['/', '\\']).to_string();
        if os == Os::Windows {
            t.to_lowercase()
        } else {
            t
        }
    };
    let want = norm(&dir.to_string_lossy());
    path_var.split(os.path_sep()).any(|p| !p.is_empty() && norm(p) == want)
}

pub fn plan(env: &Env) -> Plan {
    let bin = env.data_dir.join("bin");
    let user_bin = env.home.join(".local").join("bin");
    match env.os {
        Os::Linux => Plan {
            os: env.os,
            launcher: bin.join("inspa"),
            command: user_bin.join("inspa"),
            on_path: on_path(env.os, &env.path_var, &user_bin),
            folder: user_bin,
            admin: false,
        },
        Os::Mac => {
            if on_path(env.os, &env.path_var, &user_bin) {
                Plan { os: env.os, launcher: bin.join("inspa"), command: user_bin.join("inspa"), folder: user_bin, on_path: true, admin: false }
            } else {
                let sys = PathBuf::from("/usr/local/bin");
                Plan { os: env.os, launcher: bin.join("inspa"), command: sys.join("inspa"), on_path: true, folder: sys, admin: true }
            }
        }
        Os::Windows => Plan {
            os: env.os,
            launcher: bin.join("inspa.cmd"),
            command: bin.join("inspa.cmd"),
            on_path: on_path(env.os, &env.path_var, &bin),
            folder: bin,
            admin: false,
        },
    }
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The launcher's text: runs the bundled Node on the bundled CLI with every argument passed through.
pub fn launcher_text(os: Os, node: &Path, cli: &Path) -> String {
    match os {
        Os::Windows => format!("@echo off\r\nrem {MARKER}\r\n\"{}\" \"{}\" %*\r\n", node.display(), cli.display()),
        _ => format!("#!/bin/sh\n# {MARKER}\nexec {} {} \"$@\"\n", sh_quote(&node.to_string_lossy()), sh_quote(&cli.to_string_lossy())),
    }
}

/// The line a person pastes when we could not install it (or `folder` is not on their PATH).
pub fn manual_line(p: &Plan) -> String {
    match p.os {
        Os::Windows => format!("setx PATH \"%PATH%;{}\"", p.folder.display()),
        _ if !p.on_path => format!("export PATH=\"{}:$PATH\"", p.folder.display()),
        _ => format!("{}ln -sf {} {}", if p.admin { "sudo " } else { "" }, sh_quote(&p.launcher.to_string_lossy()), sh_quote(&p.command.to_string_lossy())),
    }
}

/// macOS `/usr/local/bin`: the command that asks for the admin password and runs `script` as root.
pub fn admin_command(script: &str) -> Vec<String> {
    let escaped = script.replace('\\', "\\\\").replace('"', "\\\"");
    vec!["osascript".into(), "-e".into(), format!("do shell script \"{escaped}\" with administrator privileges")]
}

/// Windows: PowerShell that adds (or removes) `dir` in the user PATH; SetEnvironmentVariable tells running Explorer,
/// so a new terminal sees it.
pub fn user_path_command(dir: &Path, add: bool) -> Vec<String> {
    let d = dir.to_string_lossy().replace('\'', "''");
    let body = if add {
        format!("$d='{d}'; $p=[Environment]::GetEnvironmentVariable('Path','User'); $e=@($p -split ';' | ? {{ $_ }}); if ($e -notcontains $d) {{ [Environment]::SetEnvironmentVariable('Path', (@($e) + $d) -join ';', 'User') }}")
    } else {
        format!("$d='{d}'; $p=[Environment]::GetEnvironmentVariable('Path','User'); $e=@($p -split ';' | ? {{ $_ -and $_ -ne $d }}); [Environment]::SetEnvironmentVariable('Path', $e -join ';', 'User')")
    };
    vec!["powershell.exe".into(), "-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), body]
}

/// What the person is told: one plain sentence, and the line to paste when there is something left to do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub ok: bool,
    pub message: String,
    pub manual: Option<String>,
}

impl Outcome {
    pub fn text(&self) -> String {
        match &self.manual {
            Some(m) => format!("{}\n\n{}", self.message, m),
            None => self.message.clone(),
        }
    }
}

fn is_ours(path: &Path) -> bool {
    std::fs::read_to_string(path).map(|t| t.contains(MARKER)).unwrap_or(false)
}

/// True when `command` is a symlink to `launcher`, or (Windows) is our launcher.
fn points_to(command: &Path, launcher: &Path) -> bool {
    if command == launcher {
        return is_ours(command);
    }
    std::fs::read_link(command).map(|t| t == launcher).unwrap_or(false)
}

fn run(argv: &[String]) -> Result<(), String> {
    let out = Command::new(&argv[0]).args(&argv[1..]).output().map_err(|e| format!("could not run {}: {e}", argv[0]))?;
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { format!("{} exited with {}", argv[0], out.status) } else { err })
    }
}

#[cfg(unix)]
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}
#[cfg(not(unix))]
fn symlink(_target: &Path, _link: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other("symlinks are only used on macOS and Linux"))
}

/// Write the launcher and put `inspa` on PATH. Never replaces an `inspa` that is not ours (an npm global, say).
pub fn install(p: &Plan, node: &Path, cli: &Path) -> Outcome {
    let fail = |why: String| Outcome { ok: false, message: format!("Could not install the inspa command: {why}. To install it by hand, run:"), manual: Some(manual_line(p)) };
    if !cli.is_file() {
        return fail(format!("the app's CLI is missing ({})", cli.display()));
    }
    if let Some(dir) = p.launcher.parent() {
        if let Err(e) = std::fs::create_dir_all(dir) {
            return fail(format!("{}: {e}", dir.display()));
        }
    }
    if let Err(e) = std::fs::write(&p.launcher, launcher_text(p.os, node, cli)) {
        return fail(format!("{}: {e}", p.launcher.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p.launcher, std::fs::Permissions::from_mode(0o755));
    }
    if p.command != p.launcher {
        let exists = std::fs::symlink_metadata(&p.command).is_ok();
        if exists && !points_to(&p.command, &p.launcher) {
            return Outcome {
                ok: false,
                message: format!("Did not install the inspa command: {} already exists and was not put there by Inspa. Remove it first, or run Inspa's CLI through it.", p.command.display()),
                manual: None,
            };
        }
        if !exists {
            let made = if p.admin {
                let script = format!("mkdir -p {} && ln -sf {} {}", sh_quote(&p.folder.to_string_lossy()), sh_quote(&p.launcher.to_string_lossy()), sh_quote(&p.command.to_string_lossy()));
                run(&admin_command(&script))
            } else {
                std::fs::create_dir_all(&p.folder).and_then(|_| symlink(&p.launcher, &p.command)).map_err(|e| format!("{}: {e}", p.command.display()))
            };
            if let Err(e) = made {
                return fail(e);
            }
        }
    }
    if p.os == Os::Windows && !p.on_path {
        if let Err(e) = run(&user_path_command(&p.folder, true)) {
            return fail(format!("could not add {} to your PATH: {e}", p.folder.display()));
        }
    }
    if p.os != Os::Windows && !p.on_path {
        return Outcome {
            ok: true,
            message: format!("Installed the inspa command at {}, but {} is not on your PATH. Add this line to your shell profile, then open a new terminal:", p.command.display(), p.folder.display()),
            manual: Some(manual_line(p)),
        };
    }
    Outcome { ok: true, message: format!("Installed the inspa command at {}. Open a new terminal and run: inspa --version", p.command.display()), manual: None }
}

/// Take `inspa` off PATH and delete the launcher. Leaves alone an `inspa` that is not ours.
pub fn remove(p: &Plan) -> Outcome {
    let fail = |why: String| Outcome { ok: false, message: format!("Could not remove the inspa command: {why}. To remove it by hand, run:"), manual: Some(format!("{}rm {}", if p.admin { "sudo " } else { "" }, sh_quote(&p.command.to_string_lossy()))) };
    let mut removed = false;
    if p.command != p.launcher && std::fs::symlink_metadata(&p.command).is_ok() {
        if !points_to(&p.command, &p.launcher) {
            return Outcome { ok: false, message: format!("Did not remove {}: it was not put there by Inspa.", p.command.display()), manual: None };
        }
        let gone = if p.admin {
            run(&admin_command(&format!("rm -f {}", sh_quote(&p.command.to_string_lossy()))))
        } else {
            std::fs::remove_file(&p.command).map_err(|e| format!("{}: {e}", p.command.display()))
        };
        if let Err(e) = gone {
            return fail(e);
        }
        removed = true;
    }
    if is_ours(&p.launcher) {
        if let Err(e) = std::fs::remove_file(&p.launcher) {
            return fail(format!("{}: {e}", p.launcher.display()));
        }
        removed = true;
    }
    if p.os == Os::Windows {
        if let Err(e) = run(&user_path_command(&p.folder, false)) {
            return fail(format!("could not take {} off your PATH: {e}", p.folder.display()));
        }
    }
    if removed {
        Outcome { ok: true, message: format!("Removed the inspa command from {}.", p.command.display()), manual: None }
    } else {
        Outcome { ok: true, message: "The inspa command was not installed.".into(), manual: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(os: Os, path_var: &str) -> Env {
        let (home, data) = match os {
            Os::Windows => (r"C:\Users\ada", r"C:\Users\ada\AppData\Roaming\app.inspa"),
            Os::Mac => ("/Users/ada", "/Users/ada/Library/Application Support/app.inspa"),
            Os::Linux => ("/home/ada", "/home/ada/.local/share/app.inspa"),
        };
        Env { os, home: home.into(), path_var: path_var.into(), data_dir: data.into() }
    }

    #[test]
    fn linux_uses_local_bin_and_never_admin() {
        let p = plan(&env(Os::Linux, "/usr/bin:/home/ada/.local/bin/"));
        assert_eq!(p.command, PathBuf::from("/home/ada/.local/bin/inspa"));
        assert_eq!(p.launcher, PathBuf::from("/home/ada/.local/share/app.inspa/bin/inspa"));
        assert!(p.on_path && !p.admin);
        let off = plan(&env(Os::Linux, "/usr/bin"));
        assert!(!off.on_path && !off.admin);
        assert_eq!(manual_line(&off), "export PATH=\"/home/ada/.local/bin:$PATH\"");
    }

    #[test]
    fn mac_prefers_local_bin_on_path_else_usr_local_bin_with_admin() {
        let p = plan(&env(Os::Mac, "/usr/bin:/Users/ada/.local/bin"));
        assert_eq!(p.command, PathBuf::from("/Users/ada/.local/bin/inspa"));
        assert!(!p.admin);
        let sys = plan(&env(Os::Mac, "/usr/bin:/bin"));
        assert_eq!(sys.command, PathBuf::from("/usr/local/bin/inspa"));
        assert!(sys.admin, "only /usr/local/bin asks for an admin password");
        assert!(manual_line(&sys).starts_with("sudo ln -sf '/Users/ada/Library/Application Support/app.inspa/bin/inspa' "));
        let argv = admin_command("rm -f '/usr/local/bin/inspa'");
        assert_eq!(argv[0], "osascript");
        assert_eq!(argv[2], "do shell script \"rm -f '/usr/local/bin/inspa'\" with administrator privileges");
    }

    #[test]
    fn windows_uses_a_cmd_in_a_per_user_folder_added_to_the_user_path() {
        let p = plan(&env(Os::Windows, r"C:\Windows;C:\Windows\System32"));
        assert_eq!(p.command, PathBuf::from(r"C:\Users\ada\AppData\Roaming\app.inspa").join("bin").join("inspa.cmd"));
        assert_eq!(p.command, p.launcher);
        assert!(!p.on_path && !p.admin);
        let dir = p.folder.to_string_lossy().to_uppercase();
        assert!(plan(&env(Os::Windows, &format!(r"C:\Windows;{dir}\"))).on_path, "PATH match is case-insensitive on Windows");
        let add = user_path_command(Path::new(r"C:\it's\bin"), true);
        assert_eq!(add[0], "powershell.exe");
        assert!(add[4].contains(r"$d='C:\it''s\bin'") && add[4].contains("'User'"));
    }

    #[test]
    fn launcher_passes_every_argument_through() {
        let sh = launcher_text(Os::Linux, Path::new("/a b/node"), Path::new("/it's/inspa.js"));
        assert_eq!(sh, format!("#!/bin/sh\n# {MARKER}\nexec '/a b/node' '/it'\\''s/inspa.js' \"$@\"\n"));
        let cmd = launcher_text(Os::Windows, Path::new(r"C:\a\node.exe"), Path::new(r"C:\a\inspa.js"));
        assert!(cmd.ends_with("\"C:\\a\\node.exe\" \"C:\\a\\inspa.js\" %*\r\n"));
    }

    /// The acceptance run on macOS and Linux: install, `inspa --version` in a new shell, remove, the command is gone.
    #[cfg(unix)]
    #[test]
    fn install_runs_in_a_new_shell_then_remove_takes_it_away() {
        let root = std::env::temp_dir().join(format!("inspa-shim-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let home = root.join("home");
        let cli = root.join("app/bin/inspa.js");
        std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
        std::fs::write(&cli, "process.stdout.write(process.argv.slice(2).includes('--version') ? '9.8.7\\n' : 'args:' + process.argv.slice(2).join('|') + '\\n')").unwrap();
        let node = PathBuf::from(String::from_utf8(Command::new("sh").args(["-c", "command -v node"]).output().unwrap().stdout).unwrap().trim());
        let local_bin = home.join(".local/bin");
        let path_var = format!("{}:/usr/bin:/bin", local_bin.display());
        let p = plan(&Env { os: Os::Linux, home: home.clone(), path_var: path_var.clone(), data_dir: root.join("data") });

        let shell = |cmd: &str| Command::new("/bin/sh").args(["-c", cmd]).env_clear().env("PATH", &path_var).env("HOME", &home).output().unwrap();
        assert!(!shell("command -v inspa").status.success(), "not installed yet");

        let done = install(&p, &node, &cli);
        assert!(done.ok, "{}", done.text());
        assert_eq!(done.message, format!("Installed the inspa command at {}. Open a new terminal and run: inspa --version", p.command.display()));
        assert_eq!(std::fs::read_link(&p.command).unwrap(), p.launcher);
        let out = shell("inspa --version");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(String::from_utf8_lossy(&out.stdout), "9.8.7\n");
        assert_eq!(String::from_utf8_lossy(&shell("inspa where 'a b' \"it's\"").stdout), "args:where|a b|it's\n");
        assert!(install(&p, &node, &cli).ok, "installing twice is fine");

        let gone = remove(&p);
        assert!(gone.ok, "{}", gone.text());
        assert!(std::fs::symlink_metadata(&p.command).is_err() && !p.launcher.exists());
        assert!(!shell("command -v inspa").status.success(), "the command is gone");
        assert_eq!(remove(&p).message, "The inspa command was not installed.");

        // Someone else's inspa (an npm global, say) is never replaced or deleted.
        std::fs::write(&p.command, "#!/bin/sh\necho theirs\n").unwrap();
        let refused = install(&p, &node, &cli);
        assert!(!refused.ok && refused.message.contains("was not put there by Inspa"), "{}", refused.text());
        assert!(!remove(&p).ok);
        assert_eq!(std::fs::read_to_string(&p.command).unwrap(), "#!/bin/sh\necho theirs\n");

        let missing = install(&p, &node, &root.join("nope.js"));
        assert!(!missing.ok && missing.manual.is_some());
        let _ = std::fs::remove_dir_all(&root);
    }
}
