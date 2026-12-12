//! The Inspa desktop shell (#1462, #1466; design in the desktop-shell decision record).
//!
//! The shell does four things and nothing else:
//! 1. starts `inspa desktop --json --no-open` with the bundled Node (launcher.rs), off the main thread, and reads
//!    `{url, token, pid}`;
//! 2. opens one window on that loopback URL. The page comes from the Node server, so the server's own
//!    Host/Origin guard (packages/cli/src/guard.ts) works exactly as in a browser and the token stays in Rust;
//! 3. keeps the window on loopback: other http(s) links, and every `target="_blank"` link, go to the
//!    default browser instead;
//! 4. owns every process the app starts (procs.rs, lifecycle.rs): quitting stops the launcher off the main thread
//!    with a deadline, a launcher that dies is noticed and what it started is swept, and the next start sweeps
//!    what a crashed run left behind.
//!
//! The page gets three native permissions, the folder dialog (`dialog:allow-open`), Check in Chrome
//! (`open_in_chrome`, chrome.rs, #224) and system notifications (`notify`, notify.rs, #961), and only on the
//! launcher's own origin (a capability added at run time with the exact port).
//!
//! A release built with an updater key also checks for updates (updater.rs, #129); without one it never does. An update
//! the person put off is told to the editor for its update banner (update_ready.rs, #1076), with no permission.

pub mod chrome;
pub mod cli_shim;
pub mod deep_link;
pub mod launcher;
pub mod lifecycle;
pub mod notify;
pub mod procs;
#[cfg(target_os = "macos")]
mod quit_hook;
#[cfg(feature = "smoke")]
mod smoke;
pub mod system;
pub mod update_config;
pub mod update_ready;
mod updater;
#[cfg(windows)]
mod winjob;

use lifecycle::{Action, Event, Lifecycle, State};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::CapabilityBuilder;
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, Theme, WebviewUrl};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

const START_TIMEOUT: Duration = Duration::from_secs(30);

struct Shell {
    life: Mutex<Lifecycle>,
    launcher: Mutex<Option<Arc<launcher::Launcher>>>,
    run: Option<procs::RunDir>,
    exit_code: AtomicI32,
    started_at: Instant,
    /// An `inspa://` link that arrived before the window was there (#1669): the window opens on it.
    pending_link: Mutex<Option<deep_link::PullLink>>,
    link_limit: Mutex<deep_link::RateLimit>,
    /// Set when an installed update asked to restart: the next exit starts the app again instead (#129).
    relaunch: AtomicBool,
    /// The tags of the notifications shown (#961), so a click finds its place in the editor again.
    shown: Mutex<notify::Shown>,
}

/// An `inspa://` link (#1669), from a launch or while running. It is checked (deep_link.rs) and only then turned into
/// the launcher page's address, where the confirmation is shown; nothing is cloned or run from here.
fn on_link(app: &AppHandle, raw: &str) {
    let shell = app.state::<Shell>();
    if !shell.link_limit.lock().unwrap().allow(raw, Instant::now()) {
        eprintln!("[shell] inspa:// link dropped: too many links at once");
        return;
    }
    let link = match deep_link::parse(raw) {
        Ok(link) => link,
        Err(refusal) => {
            eprintln!("[shell] inspa:// link refused: {refusal}");
            #[cfg(feature = "smoke")]
            smoke::refused(&refusal.0);
            app.dialog().message(refusal.0).title("Inspa").kind(MessageDialogKind::Warning).show(|_| {});
            return;
        }
    };
    eprintln!("[shell] inspa:// link for {}/{} accepted; the confirmation decides", link.owner, link.repo);
    let launcher_url = shell.launcher.lock().unwrap().as_ref().and_then(|l| l.info.url.parse::<url::Url>().ok());
    match (app.get_webview_window("main"), launcher_url) {
        (Some(w), Some(base)) => {
            let to = link.launcher_url(&base);
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            if let Err(e) = w.navigate(to) {
                eprintln!("[shell] could not show the link's pull request: {e}");
            }
        }
        // Not started yet: the window opens on it.
        _ => *shell.pending_link.lock().unwrap() = Some(link),
    }
}

/// Open a non-loopback http(s) URL in the default browser. Anything else (file:, javascript:, custom
/// schemes) is dropped.
fn open_outside(app: &AppHandle, url: &url::Url) {
    if matches!(url.scheme(), "http" | "https") {
        #[cfg(feature = "smoke")]
        if smoke::outside(app, url) {
            return;
        }
        if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
            eprintln!("[shell] could not open {url} in the browser: {e}");
        }
    }
}

/// Check in Chrome (#224): open frame addresses in the person's Chrome (else Chromium, else the default browser).
/// chrome.rs decides which addresses may go; nothing reaches a shell. Answers
/// `{ opened: "chrome" | "chromium" | "default-browser" | null, refused: [{ url, reason }] }`; `opened` is null when
/// nothing was opened. Granted only on the launcher's origin (`open_window`).
#[tauri::command(async)]
fn open_in_chrome(app: AppHandle, urls: Vec<String>) -> serde_json::Value {
    let launcher_port = app.state::<Shell>().launcher.lock().unwrap().as_ref().and_then(|l| l.info.url.parse::<url::Url>().ok()).and_then(|u| u.port_or_known_default());
    let checked = chrome::check(&urls, launcher_port);
    let mut refused: Vec<serde_json::Value> = checked.refused.iter().map(|r| serde_json::json!({ "url": r.url, "reason": r.reason })).collect();
    let mut opened = None;
    if !checked.accepted.is_empty() {
        let os = chrome::Os::current();
        if let Some(found) = chrome::find(os, &|k: &str| std::env::var(k).ok(), &|p: &std::path::Path| p.exists()) {
            let mut cmd = chrome::command(os, &found, &checked.accepted);
            cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            match cmd.spawn() {
                Ok(mut child) => {
                    eprintln!("[shell] opened {} frame(s) in {}", checked.accepted.len(), found.browser.as_str());
                    // Reaped off this thread: `open` returns at once, but a browser started here may run for hours.
                    std::thread::spawn(move || {
                        let _ = child.wait();
                    });
                    opened = Some(found.browser.as_str());
                }
                Err(e) => eprintln!("[shell] could not start {}: {e}; using the default browser", found.path.display()),
            }
        }
        if opened.is_none() {
            for url in &checked.accepted {
                match app.opener().open_url(url.as_str(), None::<&str>) {
                    Ok(()) => opened = Some("default-browser"),
                    Err(e) => {
                        eprintln!("[shell] could not open {url} in the browser: {e}");
                        refused.push(serde_json::json!({ "url": url.as_str(), "reason": "the default browser could not open it" }));
                    }
                }
            }
        }
    }
    serde_json::json!({ "opened": opened, "refused": refused })
}

/// SF-9 (#961): the editor's `notify` host command. Shows a native notification; notify.rs checks the note first.
/// A click on it is reported by [`on_notification_click`]. Granted only on the launcher's origin (`open_window`).
#[tauri::command]
fn notify(app: AppHandle, title: String, body: String, tag: String) -> Result<(), String> {
    let note = notify::check(&title, &body, &tag).map_err(str::to_string)?;
    let id = app.state::<Shell>().shown.lock().unwrap().id_for(&note.tag);
    let mut builder = app.notification().builder().id(id).title(&note.title);
    if !note.body.is_empty() {
        builder = builder.body(&note.body);
    }
    builder.show().map_err(|e| {
        eprintln!("[shell] could not show a notification: {e}");
        "the system could not show the notification".to_string()
    })
}

/// A click on a notification this run showed: the window comes forward, then the page is told which one
/// (`window.__inspaNotificationClick(tag)`, notify.rs), so the editor returns to its place.
fn on_notification_click(app: &AppHandle, id: i32) {
    let tag = app.state::<Shell>().shown.lock().unwrap().tag_of(id).map(str::to_string);
    let Some(w) = app.get_webview_window("main") else { return };
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
    if let Some(tag) = tag {
        if let Err(e) = w.eval(notify::click_script(&tag)) {
            eprintln!("[shell] could not hand a notification click to the page: {e}");
        }
    }
}

/// Feed one event to the lifecycle and perform what it says. Returns true when an exit request must be prevented.
/// Safe from any thread; nothing here blocks.
fn dispatch(app: &AppHandle, event: Event) -> bool {
    let shell = app.state::<Shell>();
    let actions = {
        let mut life = shell.life.lock().unwrap();
        let from = life.state();
        let label = format!("{event:?}");
        let actions = life.on(event);
        if !actions.is_empty() || from != life.state() {
            eprintln!("[shell] {label}: {from:?} -> {:?} {actions:?}", life.state());
        }
        actions
    };
    let mut prevent = false;
    for action in actions {
        match action {
            Action::PreventExit => prevent = true,
            Action::OpenWindow => {
                let h = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Err(e) = open_window(&h) {
                        eprintln!("[shell] could not open the window: {e}");
                        let _ = h.exit(1);
                    }
                });
            }
            Action::HideWindow => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Action::Terminate => {
                if let Some(l) = shell.launcher.lock().unwrap().as_ref() {
                    eprintln!("[shell] stopping launcher pid {}", l.pid());
                    l.terminate();
                }
            }
            Action::ArmDeadline => {
                let h = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(lifecycle::STOP_GRACE_MS));
                    dispatch(&h, Event::StopDeadline);
                });
            }
            Action::KillLauncher => {
                if let Some(l) = shell.launcher.lock().unwrap().as_ref() {
                    eprintln!("[shell] killing launcher pid {} and its process group", l.pid());
                    l.kill();
                }
            }
            Action::Sweep(grace_ms) => {
                let h = app.clone();
                let dir = shell.run.clone();
                std::thread::spawn(move || {
                    if let Some(dir) = dir {
                        let t = Instant::now();
                        let r = dir.sweep(Duration::from_millis(grace_ms));
                        eprintln!("[shell] swept in {} ms: signalled {:?}, killed {:?}, unproven {:?}", t.elapsed().as_millis(), r.signalled, r.killed, r.unproven);
                        if !r.unproven.is_empty() {
                            // Not proven to be the app's, so not stopped: say so where the person is looking.
                            if let Some(w) = h.get_webview_window("main") {
                                let list = serde_json::to_string(&r.unproven.join(", ")).unwrap_or_default();
                                let _ = w.eval(format!("(() => {{ const p = document.createElement('p'); p.setAttribute('role','status'); p.textContent = 'These may still be running: ' + {list} + '. Inspa could not confirm they are its own, so it left them alone.'; (document.querySelector('[role=alert]') || document.body).append(p); }})();"));
                            }
                        }
                    }
                    dispatch(&h, Event::Swept);
                });
            }
            Action::ShowStartError(msg) => {
                shell.exit_code.store(1, Ordering::SeqCst);
                let h = app.clone();
                app.dialog()
                    .message(format!("Inspa could not start.\n\n{msg}"))
                    .title("Inspa")
                    .kind(MessageDialogKind::Error)
                    .show(move |_| h.exit(1));
            }
            Action::ShowDied(how) => {
                #[cfg(feature = "smoke")]
                smoke::died(app);
                match app.get_webview_window("main") {
                    // In the window, not a modal dialog: Cmd-Q and an AppleEvent quit keep working.
                    Some(w) => {
                        let _ = w.show();
                        let _ = w.eval(died_page(&how));
                    }
                    None => {
                        let h = app.clone();
                        app.dialog()
                            .message(format!("Inspa stopped unexpectedly: {how}."))
                            .title("Inspa stopped")
                            .kind(MessageDialogKind::Error)
                            .buttons(MessageDialogButtons::OkCancelCustom("Restart".into(), "Quit".into()))
                            .show(move |restart| if restart { dispatch(&h, Event::Restart); } else { h.exit(0); });
                    }
                }
            }
            Action::Relaunch => {
                eprintln!("[shell] restarting");
                if let Some(dir) = &shell.run {
                    dir.remove();
                }
                tauri_plugin_single_instance::destroy(app);
                app.restart();
            }
            Action::Exit => {
                if let Some(dir) = &shell.run {
                    if procs::read_records(&dir.path).is_empty() {
                        dir.remove();
                    }
                }
                if shell.relaunch.load(Ordering::SeqCst) {
                    eprintln!("[shell] restarting on the installed update");
                    tauri_plugin_single_instance::destroy(app);
                    app.restart();
                }
                eprintln!("[shell] exiting {} ms after start", shell.started_at.elapsed().as_millis());
                // A system quit (Cmd-Q, AppleEvent, logout) is waiting for our answer: let it go ahead, so AppKit
                // terminates the app and the quit (or the logout) succeeds. Otherwise exit by ourselves.
                #[cfg(target_os = "macos")]
                if quit_hook::reply() {
                    eprintln!("[shell] answered the pending terminate: go ahead");
                    return prevent;
                }
                app.exit(shell.exit_code.load(Ordering::SeqCst));
            }
        }
    }
    prevent
}

/// Paths the "Inspa stopped" panel navigates to; the navigation handler acts on them (only in that state) and cancels.
const SHELL_PATH: &str = "/__inspa-shell__/";

/// Replaces the dead page with "Inspa stopped" and Restart / Quit. The page's server is gone, but its document is
/// still loaded, so a script can redraw it; the buttons navigate to `SHELL_PATH`, which never leaves the window.
fn died_page(how: &str) -> String {
    let how = serde_json::to_string(how).unwrap_or_else(|_| "\"\"".into());
    format!(
        r#"(() => {{
  document.title = "Inspa stopped";
  const go = (what) => {{ location.href = location.origin + "{SHELL_PATH}" + what; }};
  document.documentElement.innerHTML = "<head><meta charset='utf-8'></head><body></body>";
  const b = document.body;
  b.style.cssText = "margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:15px/1.5 -apple-system,system-ui,sans-serif;background:Canvas;color:CanvasText";
  const box = document.createElement("div");
  box.setAttribute("role", "alert");
  box.style.cssText = "max-width:420px;padding:24px;text-align:left";
  const h = document.createElement("h1"); h.textContent = "Inspa stopped"; h.style.cssText = "font-size:20px;margin:0 0 8px";
  const p = document.createElement("p"); p.textContent = "Inspa stopped unexpectedly (" + {how} + "). The projects that were open have been closed; your files are as you left them.";
  const row = document.createElement("div"); row.style.cssText = "display:flex;gap:8px;margin-top:16px";
  const btn = (label, what, primary) => {{ const x = document.createElement("button"); x.textContent = label; x.onclick = () => go(what);
    x.style.cssText = "font:inherit;padding:6px 14px;border-radius:6px;border:1px solid #888;cursor:pointer;" + (primary ? "background:#2563eb;color:#fff;border-color:#2563eb" : "background:transparent;color:inherit"); return x; }};
  const restart = btn("Restart", "restart", true);
  row.append(restart, btn("Quit", "quit", false));
  box.append(h, p, row); b.append(box); restart.focus();
}})();"#
    )
}

/// A click on the "Inspa stopped" panel. True when the navigation was one of its buttons (and is cancelled).
fn shell_link(app: &AppHandle, url: &url::Url) -> bool {
    let Some(what) = url.path().strip_prefix(SHELL_PATH) else { return false };
    if !launcher::is_loopback(url) || app.state::<Shell>().life.lock().unwrap().state() != State::Died {
        return true;
    }
    let h = app.clone();
    match what {
        "restart" => {
            std::thread::spawn(move || dispatch(&h, Event::Restart));
        }
        "quit" => h.exit(0),
        _ => {}
    }
    true
}

/// The window, on the launcher's URL, with the folder dialog, Check in Chrome and notifications for the launcher's
/// exact origin and nothing else.
fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let shell = app.state::<Shell>();
    let Some(l) = shell.launcher.lock().unwrap().clone() else { return Ok(()) };
    let mut start_url: url::Url = l.info.url.parse().map_err(|e: url::ParseError| tauri::Error::AssetNotFound(e.to_string()))?;
    let origin_url = start_url.clone();
    let origin = format!("{}://{}:{}/*", origin_url.scheme(), origin_url.host_str().unwrap_or("127.0.0.1"), origin_url.port().unwrap_or(80));
    // An inspa:// link that started the app: the window opens on its pull request's confirmation.
    if let Some(link) = shell.pending_link.lock().unwrap().take() {
        start_url = link.launcher_url(&origin_url);
    }
    app.add_capability(
        CapabilityBuilder::new("launcher-origin")
            .remote(origin)
            .local(false)
            .window("main")
            .permission("dialog:allow-open")
            // The app's own command: build.rs declares it, so no origin reaches it without a capability naming it.
            .permission("allow-open-in-chrome")
            .permission("allow-notify")
            // The notification plugin puts its own `window.Notification` in every page. These three make that one
            // work too (the web API the editor falls back to without `notify`): it shows a native notification, and a
            // click brings the window forward. Nothing else of the plugin (listeners, actions) reaches the page.
            .permission("notification:allow-is-permission-granted")
            .permission("notification:allow-request-permission")
            .permission("notification:allow-notify"),
    )?;

    let started_at = shell.started_at;
    let first_load = std::sync::Once::new();
    let nav = app.clone();
    let popup = app.clone();
    // SY-5 (system.rs): 1280 × 820, clamped to a smaller screen, never under 1024 × 640.
    let work_area = app.primary_monitor().ok().flatten().map(|m| {
        let (size, scale) = (m.work_area().size, m.scale_factor());
        (f64::from(size.width) / scale, f64::from(size.height) / scale)
    });
    let (width, height) = system::initial_size(work_area);
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start_url))
        .title("Inspa")
        .inner_size(width, height)
        .min_inner_size(system::WINDOW_MIN.0, system::WINDOW_MIN.1)
        // SY-4: follow the system appearance, and paint the theme's ground before the page does. The window opens
        // hidden so its ground is the right one (only the built window knows the system theme) before it is seen.
        .theme(None)
        .background_color(color(system::background(false)))
        .visible(false)
        .on_page_load(move |window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                first_load.call_once(|| eprintln!("[shell] first page loaded {} ms after start", started_at.elapsed().as_millis()));
                #[cfg(feature = "smoke")]
                smoke::page_loaded(&window, payload.url());
                // SF-6 (#1076): a page loaded after the updater found an update reads it too.
                updater::page_loaded(&window);
            }
        })
        .on_navigation(move |url| {
            #[cfg(feature = "smoke")]
            if smoke::report(url) {
                return false;
            }
            if shell_link(&nav, url) {
                return false;
            }
            if launcher::is_loopback(url) {
                return true;
            }
            open_outside(&nav, url);
            false
        })
        .on_new_window(move |url, _features| {
            open_outside(&popup, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    if matches!(window.theme(), Ok(Theme::Dark)) {
        let _ = window.set_background_color(Some(color(system::background(true))));
    }
    window.show()?;
    Ok(())
}

fn color([r, g, b, a]: [u8; 4]) -> Color {
    Color(r, g, b, a)
}

/// Start the launcher off the main thread; the lifecycle hears `Started` or `StartFailed`, and later
/// `LauncherExited` from its watcher.
fn start_launcher(app: &AppHandle) {
    let h = app.clone();
    let resources = app.path().resource_dir().ok();
    std::thread::spawn(move || {
        let shell = h.state::<Shell>();
        // The bundled sample app (#1396): the launcher's Try it on a sample app reads it from here.
        let env = launcher::sample_dir(resources.as_deref())
            .map(|dir| vec![(launcher::SAMPLE_ENV.to_string(), dir.to_string_lossy().into_owned())])
            .unwrap_or_default();
        let opts = launcher::StartOptions { proc_dir: shell.run.as_ref().map(|r| r.path.clone()), run_id: shell.run.as_ref().map(|r| r.id.clone()), env };
        let started = launcher::Runtime::locate(resources.as_deref()).and_then(|rt| {
            eprintln!("[shell] runtime: node={} cli={} bundled={}", rt.node.display(), rt.cli.display(), rt.bundled);
            launcher::start(&rt, START_TIMEOUT, &opts)
        });
        match started {
            Ok(l) => {
                eprintln!("[shell] {} after {} ms", l.info.redacted(), shell.started_at.elapsed().as_millis());
                let l = Arc::new(l);
                *shell.launcher.lock().unwrap() = Some(l.clone());
                let w = h.clone();
                l.watch(move |how| {
                    eprintln!("[shell] launcher exited: {how}");
                    dispatch(&w, Event::LauncherExited(how));
                });
                dispatch(&h, Event::Started);
            }
            Err(msg) => {
                eprintln!("[shell] launcher failed: {msg}");
                dispatch(&h, Event::StartFailed(msg));
            }
        }
    });
}

/// Stop what runs in a bounded time, briefly blocking, so nothing outlives the app: for an exit that does not go
/// through the lifecycle (it cannot be held), and before the Windows update installer replaces the app.
fn stop_now(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    if let Some(l) = shell.launcher.lock().unwrap().as_ref() {
        l.stop(Duration::from_secs(2));
    }
    if let Some(dir) = &shell.run {
        dir.sweep(Duration::from_millis(500));
    }
}

/// An installed update's Restart: quit through the lifecycle (the launcher stops, the run is swept), then start
/// again from `Action::Exit`.
fn restart_for_update(app: &AppHandle) {
    app.state::<Shell>().relaunch.store(true, Ordering::SeqCst);
    dispatch(app, Event::QuitRequested);
}

const CLI_INSTALL_ID: &str = "inspa-install-command";
const CLI_REMOVE_ID: &str = "inspa-remove-command";

/// The app menu's Install / Remove the inspa command (#1670), under About (and Check for Updates when it is there).
#[cfg(target_os = "macos")]
fn add_cli_menu_items(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let menu = match app.menu() {
        Some(menu) => menu,
        None => Menu::default(app)?,
    };
    if let Some(app_menu) = menu.items()?.first().and_then(|i| i.as_submenu()) {
        let at = if app.try_state::<updater::On>().is_some() { 2 } else { 1 };
        app_menu.insert(&PredefinedMenuItem::separator(app)?, at)?;
        app_menu.insert(&MenuItem::with_id(app, CLI_INSTALL_ID, "Install the inspa command", true, None::<&str>)?, at + 1)?;
        app_menu.insert(&MenuItem::with_id(app, CLI_REMOVE_ID, "Remove the inspa command", true, None::<&str>)?, at + 2)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

/// Install or remove the `inspa` shim (cli_shim.rs) off the main thread (the macOS admin prompt blocks), then say
/// plainly what happened: where it went, or why not with the line to paste.
fn cli_command(app: &AppHandle, install: bool) {
    let h = app.clone();
    std::thread::spawn(move || {
        let resources = h.path().resource_dir().ok();
        let outcome = h
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())
            .and_then(cli_shim::Env::read)
            .and_then(|env| {
                let plan = cli_shim::plan(&env);
                if install {
                    let rt = launcher::Runtime::locate(resources.as_deref())?;
                    Ok(cli_shim::install(&plan, &rt.node, &rt.cli))
                } else {
                    Ok(cli_shim::remove(&plan))
                }
            })
            .unwrap_or_else(|e| cli_shim::Outcome { ok: false, message: format!("Could not {} the inspa command: {e}", if install { "install" } else { "remove" }), manual: None });
        eprintln!("[shell] inspa command {}: {}", if install { "install" } else { "remove" }, outcome.text().replace('\n', " "));
        let kind = if outcome.ok { MessageDialogKind::Info } else { MessageDialogKind::Warning };
        h.dialog().message(outcome.text()).title("Inspa").kind(kind).show(|_| {});
    });
}

const UPDATE_HOOKS: updater::Hooks = updater::Hooks { before_install: stop_now, restart: restart_for_update };

pub fn run() {
    let started_at = Instant::now();
    let context = tauri::generate_context!();
    // Auto-update (#129): on only for a release that carries an updater public key; off quietly otherwise.
    let update = update_config::decide(context.config().version.as_deref(), context.config().plugins.0.get("updater"), option_env!("INSPA_UPDATER_PUBKEY"))
        .map_err(|off| eprintln!("[shell] updater off: {off}"))
        .ok()
        .filter(|_| !cfg!(feature = "smoke"));
    let mut builder = tauri::Builder::default()
        // First, so a second launch exits before it starts anything; it focuses this window instead.
        // With its deep-link feature, a link that starts a second copy (Windows, Linux) reaches this one's handler.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // Notifications (#961): the app's `notify`, and the plugin's web `Notification` (see `open_window`).
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![open_in_chrome, notify])
        .on_menu_event(|app, event| {
            if event.id() == updater::MENU_ID {
                updater::check(app, updater::Asked::ByPerson, Duration::ZERO, UPDATE_HOOKS);
            } else if event.id() == CLI_INSTALL_ID {
                cli_command(app, true);
            } else if event.id() == CLI_REMOVE_ID {
                cli_command(app, false);
            }
        });
    if let Some(settings) = &update {
        builder = builder.plugin(updater::plugin(settings));
    }
    let app = builder
        .setup(move |app| {
            let base = app.path().app_data_dir().map(|d| d.join("runs"));
            let run = base.as_ref().ok().and_then(|b| procs::RunDir::create(b).map_err(|e| eprintln!("[shell] no run folder: {e}")).ok());
            if let (Ok(base), Some(run)) = (base, run.as_ref()) {
                let (base, current) = (base.clone(), run.path.clone());
                std::thread::spawn(move || {
                    let found = procs::sweep_stale(&base, &current, Duration::from_secs(2));
                    if !found.signalled.is_empty() {
                        eprintln!("[shell] stopped what an earlier run left running: {:?}", found.signalled);
                    }
                    if !found.unproven.is_empty() {
                        eprintln!("[shell] an earlier run may have left these running (not proven ours, left alone): {:?}", found.unproven);
                    }
                });
            }
            app.manage(Shell {
                life: Mutex::new(Lifecycle::default()),
                launcher: Mutex::new(None),
                run,
                exit_code: AtomicI32::new(0),
                started_at,
                pending_link: Mutex::new(None),
                link_limit: Mutex::new(deep_link::RateLimit::default()),
                relaunch: AtomicBool::new(false),
                shown: Mutex::new(notify::Shown::default()),
            });
            // A click on one of our notifications (`tap`; an action button would have another id, and we show none).
            let h = app.handle().clone();
            let listen = app.notification().on_action(move |performed| {
                if performed.action_id() == "tap" {
                    if let Some(n) = performed.notification() {
                        on_notification_click(&h, n.id());
                    }
                }
            });
            if let Err(e) = listen {
                eprintln!("[shell] notification clicks won't return to the editor: {e}");
            }
            if let Some(settings) = update {
                eprintln!("[shell] updater on: {}", settings.endpoints.iter().map(|u| u.as_str()).collect::<Vec<_>>().join(", "));
                app.manage(updater::On(settings));
                #[cfg(target_os = "macos")]
                if let Err(e) = updater::add_menu_item(app.handle()) {
                    eprintln!("[shell] no Check for Updates menu item: {e}");
                }
                updater::check(app.handle(), updater::Asked::OnLaunch, updater::LAUNCH_DELAY, UPDATE_HOOKS);
            }
            // inspa › Install / Remove the inspa command (#1670); after the updater's item, which sets the menu.
            #[cfg(target_os = "macos")]
            if let Err(e) = add_cli_menu_items(app.handle()) {
                eprintln!("[shell] no Install the inspa command menu items: {e}");
            }
            // inspa:// links (#1669): one that launched the app, and every one that arrives while it runs.
            // The plugin hands over URLs the `url` crate has already parsed; deep_link::parse checks them again.
            let h = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    on_link(&h, url.as_str());
                }
            });
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    on_link(app.handle(), url.as_str());
                }
            }
            // Cmd-Q, the Dock's Quit and an AppleEvent quit reach the lifecycle too, not only a closed window.
            #[cfg(target_os = "macos")]
            {
                let h = app.handle().clone();
                let last = app.handle().clone();
                quit_hook::install(
                    move || {
                        if h.state::<Shell>().life.lock().unwrap().state() == State::Done {
                            return true;
                        }
                        dispatch(&h, Event::QuitRequested);
                        false
                    },
                    // At the hard deadline, before the forced answer: nothing may outlive the app.
                    move || {
                        let shell = last.state::<Shell>();
                        if let Some(l) = shell.launcher.lock().unwrap().as_ref() {
                            l.kill();
                        }
                        if let Some(dir) = &shell.run {
                            dir.sweep(Duration::ZERO);
                        }
                    },
                );
            }
            start_launcher(app.handle());
            Ok(())
        })
        .build(context)
        .expect("error while building the Inspa shell");

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if dispatch(app, Event::QuitRequested) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            // Last resort, for an exit that did not go through the lifecycle (it cannot be held here): stop what
            // runs in a bounded time, briefly blocking, so nothing outlives the app.
            if app.state::<Shell>().life.lock().unwrap().state() != State::Done {
                eprintln!("[shell] exit outside the lifecycle: stopping the launcher now");
                stop_now(app);
            }
        }
        _ => {}
    });
}
