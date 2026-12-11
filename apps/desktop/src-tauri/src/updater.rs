//! Auto-update (#129), for a build where update_config.rs says the updater is on.
//!
//! A check runs once shortly after launch and again from "Check for Updates…" in the app menu (macOS). It never
//! installs silently: an available update is offered (Install / Later); Install downloads it and verifies its
//! signature against the build's public key (the plugin refuses a bundle that does not verify), installs it, and
//! then asks before restarting. On Windows the installer has to replace the running app, so Install says Inspa
//! will close, stops what Inspa runs, and the installer opens Inspa again when it is done.
//!
//! Driven from Rust only: the page (the launcher's loopback origin) gets no updater permission. It is told only that an
//! update is ready (SF-6, #1076, update_ready.rs): after Later on the offer, or Later on the restart once installed.

use crate::update_config::Settings;
use crate::update_ready;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

/// The app menu item's id (macOS).
pub const MENU_ID: &str = "inspa-check-for-updates";
/// How long after launch the first check waits, so it never competes with the launcher starting.
pub const LAUNCH_DELAY: Duration = Duration::from_secs(8);

/// The settings the app was started with, managed as state when the updater is on.
pub struct On(pub Settings);

/// One check at a time: a second "Check for Updates…" while one runs does nothing.
static CHECKING: AtomicBool = AtomicBool::new(false);

/// Who asked: the launch check stays quiet unless there is an update; a person asking always gets an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    OnLaunch,
    ByPerson,
}

/// What the shell provides: how to stop everything Inspa runs before the Windows installer takes over, and how to
/// quit and start again once an update is installed.
pub struct Hooks {
    pub before_install: fn(&AppHandle),
    pub restart: fn(&AppHandle),
}

/// The plugin, built with the key this build carries (the config's, or the compile-time one).
pub fn plugin(s: &Settings) -> tauri::plugin::TauriPlugin<tauri::Wry, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new().pubkey(s.pubkey.clone()).build()
}

/// Adds "Check for Updates…" under "About Inspa" in the app menu.
#[cfg(target_os = "macos")]
pub fn add_menu_item(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    let item = MenuItem::with_id(app, MENU_ID, "Check for Updates…", true, None::<&str>)?;
    if let Some(app_menu) = menu.items()?.first().and_then(|i| i.as_submenu()) {
        app_menu.insert(&item, 1)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

/// Check off the main thread; `delay` first (the launch check).
pub fn check(app: &AppHandle, asked: Asked, delay: Duration, hooks: Hooks) {
    let Some(settings) = app.try_state::<On>().map(|s| s.0.clone()) else { return };
    if CHECKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        let result = run(&app, &settings, asked, &hooks);
        CHECKING.store(false, Ordering::SeqCst);
        match result {
            Ok(()) => {}
            Err(e) => {
                eprintln!("[shell] update check failed: {e}");
                if asked == Asked::ByPerson {
                    app.dialog().message(format!("Inspa could not check for updates.\n\n{e}")).title("Inspa").kind(MessageDialogKind::Warning).show(|_| {});
                }
            }
        }
    });
}

fn run(app: &AppHandle, s: &Settings, asked: Asked, hooks: &Hooks) -> Result<(), String> {
    let e = |e: tauri_plugin_updater::Error| e.to_string();
    let updater = app.updater_builder().pubkey(s.pubkey.clone()).endpoints(s.endpoints.clone()).map_err(e)?.build().map_err(e)?;
    let Some(update) = tauri::async_runtime::block_on(updater.check()).map_err(e)? else {
        eprintln!("[shell] update check: up to date");
        tell_page(app, false);
        if asked == Asked::ByPerson {
            let v = app.package_info().version.to_string();
            app.dialog().message(format!("Inspa {v} is the latest version.")).title("Inspa").kind(MessageDialogKind::Info).show(|_| {});
        }
        return Ok(());
    };
    eprintln!("[shell] update check: {} is available (running {})", update.version, update.current_version);
    let closes = if cfg!(windows) { " Inspa closes to install it and opens again when it is done." } else { "" };
    let install = app
        .dialog()
        .message(format!("Inspa {} is available. You have {}.\n\nInstall it now? Inspa downloads it and checks its signature first.{closes}", update.version, update.current_version))
        .title("Update available")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Install".into(), "Later".into()))
        .blocking_show();
    if !install {
        eprintln!("[shell] update {} put off", update.version);
        tell_page(app, true);
        return Ok(());
    }
    tell_page(app, false);
    let installed = (|| -> Result<(), String> {
        // The download is verified against the public key before it is returned; a bad signature is an error here.
        let bytes = tauri::async_runtime::block_on(update.download(|_, _| {}, || {})).map_err(e)?;
        eprintln!("[shell] update {} downloaded and verified ({} bytes)", update.version, bytes.len());
        if cfg!(windows) {
            (hooks.before_install)(app);
        }
        // Windows: starts the installer and exits; the installer opens Inspa again.
        update.install(bytes).map_err(e)
    })();
    if let Err(err) = installed {
        // Not installed: the update is still there to have.
        tell_page(app, true);
        return Err(err);
    }
    eprintln!("[shell] update {} installed", update.version);
    let restart = app
        .dialog()
        .message(format!("Inspa {} is installed. Restart Inspa now to use it?", update.version))
        .title("Update installed")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Restart".into(), "Later".into()))
        .blocking_show();
    if restart {
        (hooks.restart)(app);
    } else {
        // Installed, waiting for a restart.
        tell_page(app, true);
    }
    Ok(())
}

/// Records whether an update is ready and, when that changed, tells the window's page now. A page that loads later
/// is told by [`page_loaded`].
fn tell_page(app: &AppHandle, ready: bool) {
    if !update_ready::READY.set(ready) {
        return;
    }
    eprintln!("[shell] update ready: {ready}");
    if let Some(w) = app.get_webview_window("main") {
        if let Err(err) = w.eval(update_ready::script(ready)) {
            eprintln!("[shell] could not tell the page about the update: {err}");
        }
    }
}

/// After each page load in the main window: a new page starts without the word, so it is told again while an update is
/// ready (the editor, a reload, the launcher page). Nothing is evaluated otherwise.
pub fn page_loaded(window: &tauri::WebviewWindow) {
    if let Some(js) = update_ready::on_page_load(update_ready::READY.get()) {
        if let Err(err) = window.eval(js) {
            eprintln!("[shell] could not tell the page about the update: {err}");
        }
    }
}
