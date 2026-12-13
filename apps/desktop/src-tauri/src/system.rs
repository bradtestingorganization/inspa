//! The E14 system rules that live in the native window, not in the editor (#723; master doc › Canvas screens ›
//! E14-System): the window sizes (SY-5), the keyboard map the native menu must leave to the editor (SY-1) and the
//! ground the window paints before the page does (SY-4). Plain data and pure functions, no Tauri, so `cargo test` (and
//! `rustc --test` on this file alone) checks them on any machine; lib.rs applies them to the window.

/// SY-5: "Under 1024: not supported. The window's minimum is 1024 × 640." Logical px.
pub const WINDOW_MIN: (f64, f64) = (1024.0, 640.0);
/// The window's size on first open, logical px (unchanged since the shell's first version).
pub const WINDOW_DEFAULT: (f64, f64) = (1280.0, 820.0);

/// The first size on a screen whose work area (logical px) is `work_area`: the default, clamped to the screen, never
/// under the minimum. Unknown screen: the default.
pub fn initial_size(work_area: Option<(f64, f64)>) -> (f64, f64) {
    let Some((w, h)) = work_area.filter(|(w, h)| w.is_finite() && h.is_finite() && *w > 0.0 && *h > 0.0) else { return WINDOW_DEFAULT };
    (WINDOW_DEFAULT.0.min(w).max(WINDOW_MIN.0), WINDOW_DEFAULT.1.min(h).max(WINDOW_MIN.1))
}

/// SY-4: the window's ground before the first paint, as RGBA. It is `--paper` of @inspa/kit/tokens.css, what the
/// first page's body paints (`--ip-bg`): Neutral light's in light, DS-Dark's in dark, so opening the app in dark never
/// flashes white. Written as numbers, never a colour literal; apps/desktop/test/system-tokens.test.ts fails when the
/// tokens change and these don't.
pub const LIGHT_BACKGROUND: [u8; 4] = [250, 250, 250, 255];
pub const DARK_BACKGROUND: [u8; 4] = [33, 31, 28, 255];

pub fn background(dark: bool) -> [u8; 4] {
    if dark {
        DARK_BACKGROUND
    } else {
        LIGHT_BACKGROUND
    }
}

/// One native menu item and the key it binds. Keys are written `Ctrl+Alt+Shift+Cmd+<key>`, modifiers in that order
/// (`Cmd` is ⌘ on macOS and Ctrl on Windows and Linux, as in SY-1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuKey {
    pub menu: &'static str,
    pub item: &'static str,
    pub key: Option<&'static str>,
}

const fn k(menu: &'static str, item: &'static str, key: Option<&'static str>) -> MenuKey {
    MenuKey { menu, item, key }
}

/// Every item of the shell's native menu on macOS and the key it binds: Tauri's default menu (tauri 2.12.5
/// `Menu::default`, with muda 0.20.0's `PredefinedMenuItemType::accelerator` for macOS) plus updater.rs's "Check for
/// Updates…" and lib.rs's "Install / Remove the inspa command" (#1670), none with a key, after a separator (which has
/// none either). The test below pins those crate versions: a bump means doing this audit again.
pub const MACOS_MENU: &[MenuKey] = &[
    k("Inspa", "About Inspa", None),
    k("Inspa", "Check for Updates…", None),
    k("Inspa", "Install the inspa command", None),
    k("Inspa", "Remove the inspa command", None),
    k("Inspa", "Services", None),
    k("Inspa", "Hide Inspa", Some("Cmd+H")),
    k("Inspa", "Hide Others", Some("Alt+Cmd+H")),
    k("Inspa", "Quit Inspa", Some("Cmd+Q")),
    k("File", "Close Window", Some("Cmd+W")),
    k("Edit", "Undo", Some("Cmd+Z")),
    k("Edit", "Redo", Some("Shift+Cmd+Z")),
    k("Edit", "Cut", Some("Cmd+X")),
    k("Edit", "Copy", Some("Cmd+C")),
    k("Edit", "Paste", Some("Cmd+V")),
    k("Edit", "Select All", Some("Cmd+A")),
    k("View", "Enter Full Screen", Some("Ctrl+Cmd+F")),
    k("Window", "Minimize", Some("Cmd+M")),
    k("Window", "Zoom", None),
    k("Window", "Close Window", Some("Cmd+W")),
];

/// Windows and Linux: no native menu. Tauri sets its default menu on macOS only, and the shell sets none, so no key
/// is taken before the webview sees it.
pub const OTHER_MENU: &[MenuKey] = &[];

/// SY-1's keys that carry a modifier (a menu key always does), in the same notation. `⌘+` is the `=` key, with or
/// without Shift.
pub const SY1_KEYS: &[(&str, &str)] = &[
    ("Cmd+K", "Composer"),
    ("Cmd+P", "Go to"),
    ("Cmd+Enter", "Send ×3"),
    ("Shift+Enter", "Parent, new line"),
    ("Cmd+J", "Runs tray"),
    ("Cmd+.", "Stop my runs"),
    ("Shift+Cmd+.", "Stop all (host)"),
    ("Shift+Cmd+Enter", "Send to dev"),
    ("Shift+Cmd+V", "Paste as a reference"),
    ("Cmd+\\", "Hide all chrome"),
    ("Cmd+1", "Rail panel 1"),
    ("Cmd+2", "Rail panel 2"),
    ("Cmd+3", "Rail panel 3"),
    ("Cmd+4", "Rail panel 4"),
    ("Cmd+5", "Rail panel 5"),
    ("Cmd+6", "Rail panel 6"),
    ("Shift+H", "History"),
    ("Shift+Cmd+H", "Home"),
    ("Cmd+,", "Settings"),
    ("Cmd+=", "Zoom in"),
    ("Shift+Cmd+=", "Zoom in"),
    ("Cmd+-", "Zoom out"),
    ("Cmd+0", "100%"),
    ("Shift+1", "Fit all"),
    ("Shift+2", "Fit selection"),
    ("Shift+S", "Spread"),
    ("Shift+Cmd+S", "Pin current state"),
    ("Shift+C", "All connectors"),
    ("Shift+F", "Fidelity"),
    ("Cmd+R", "Reload frame (never the whole window)"),
    ("Shift+Tab", "Previous sibling"),
    ("Shift+Cmd+A", "All like this"),
    ("Cmd+Up", "Move within parent"),
    ("Cmd+Down", "Move within parent"),
    ("Cmd+D", "Duplicate"),
    ("Alt+Cmd+K", "Make component"),
    ("Cmd+Z", "Undo"),
    ("Shift+Cmd+Z", "Redo"),
    ("Cmd+O", "Open in code editor"),
];

/// Menu keys that are also SY-1 keys and stay on purpose, with why. Undo and Redo are the Edit menu's: without them
/// macOS has no undo in a text field (WebKit's text undo is the responder chain's `undo:`, sent by this item). They
/// forward to the editor by AppKit's order: a key equivalent goes to the key window's views first, and WKWebView hands
/// it to the page, so the editor's ⌘Z handler runs first and, when it takes the key, the menu item never fires.
pub const FORWARDED: &[(&str, &str)] = &[
    ("Cmd+Z", "Edit › Undo: the page gets the key first (AppKit sends key equivalents to the web view before the menu)"),
    ("Shift+Cmd+Z", "Edit › Redo: as Undo"),
];

/// The menu keys that are SY-1 keys, as (item, key).
pub fn collisions(menu: &[MenuKey]) -> Vec<(&'static str, &'static str)> {
    menu.iter().filter_map(|m| m.key.filter(|key| SY1_KEYS.iter().any(|(s, _)| s == key)).map(|key| (m.item, key))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODIFIERS: [&str; 4] = ["Ctrl", "Alt", "Shift", "Cmd"];

    /// `Ctrl+Alt+Shift+Cmd+<key>`: known modifiers, each once, in that order, then one key.
    fn well_formed(key: &str) -> bool {
        let parts: Vec<&str> = key.split('+').collect();
        // `Cmd+=` and the like split cleanly; only the last part is the key.
        let (key, mods) = parts.split_last().unwrap();
        let mut at = 0;
        for m in mods {
            match MODIFIERS[at..].iter().position(|x| x == m) {
                Some(i) => at += i + 1,
                None => return false,
            }
        }
        !mods.is_empty() && !key.is_empty()
    }

    #[test]
    fn the_window_minimum_is_sy5s_1024_by_640() {
        assert_eq!(WINDOW_MIN, (1024.0, 640.0));
        assert_eq!(WINDOW_DEFAULT, (1280.0, 820.0));
    }

    #[test]
    fn the_first_size_is_the_default_clamped_to_the_screen_never_under_the_minimum() {
        assert_eq!(initial_size(None), (1280.0, 820.0));
        assert_eq!(initial_size(Some((2560.0, 1415.0))), (1280.0, 820.0));
        assert_eq!(initial_size(Some((1280.0, 800.0))), (1280.0, 800.0), "a 1280 × 800 laptop, less the menu bar");
        assert_eq!(initial_size(Some((1152.0, 700.0))), (1152.0, 700.0));
        assert_eq!(initial_size(Some((800.0, 600.0))), (1024.0, 640.0), "under the minimum: the minimum, SY-5 does not support it");
        assert_eq!(initial_size(Some((0.0, 0.0))), (1280.0, 820.0), "a monitor that reports nothing");
        assert_eq!(initial_size(Some((f64::NAN, 900.0))), (1280.0, 820.0));
    }

    #[test]
    fn the_background_is_paper_in_each_theme() {
        assert_eq!(background(false), LIGHT_BACKGROUND);
        assert_eq!(background(true), DARK_BACKGROUND);
        assert_eq!(LIGHT_BACKGROUND[3], 255);
        assert_eq!(DARK_BACKGROUND[3], 255);
        // Dark is dark and light is light, whatever the exact token (system-tokens.test.ts pins those).
        assert!(DARK_BACKGROUND[..3].iter().all(|c| *c < 64));
        assert!(LIGHT_BACKGROUND[..3].iter().all(|c| *c > 200));
    }

    #[test]
    fn every_key_is_written_one_way() {
        for m in MACOS_MENU.iter().chain(OTHER_MENU) {
            if let Some(key) = m.key {
                assert!(well_formed(key), "{}: {key}", m.item);
            }
        }
        for (key, what) in SY1_KEYS.iter().chain(FORWARDED) {
            assert!(well_formed(key), "{what}: {key}");
        }
    }

    #[test]
    fn the_native_menu_takes_no_sy1_key_except_the_forwarded_ones() {
        let found = collisions(MACOS_MENU);
        for (item, key) in &found {
            assert!(FORWARDED.iter().any(|(f, _)| f == key), "the macOS menu's {item} binds {key}, an SY-1 key: drop its key or forward it to the editor (and list it in FORWARDED)");
        }
        // And FORWARDED lists only keys the menu still binds, so it never hides a stale entry.
        for (key, why) in FORWARDED {
            assert!(found.iter().any(|(_, k)| k == key), "FORWARDED lists {key} ({why}), which no menu item binds any more");
        }
        assert_eq!(found, vec![("Undo", "Cmd+Z"), ("Redo", "Shift+Cmd+Z")]);
        assert!(collisions(OTHER_MENU).is_empty());
    }

    #[test]
    fn sy1s_reload_and_the_os_items_keep_their_place() {
        // ⌘R reloads the frame, never the whole window: no menu item may bind it.
        assert!(MACOS_MENU.iter().all(|m| m.key != Some("Cmd+R")));
        // The OS-standard items stay.
        for item in ["Quit Inspa", "Hide Inspa", "Close Window", "Minimize", "Cut", "Copy", "Paste", "Select All", "Enter Full Screen"] {
            assert!(MACOS_MENU.iter().any(|m| m.item == item && m.key.is_some()), "{item}");
        }
    }

    /// The table is a reading of Tauri's default menu and muda's keys at these versions; a bump redoes the audit.
    #[test]
    fn the_table_is_for_the_locked_tauri_and_muda() {
        let lock = include_str!("../Cargo.lock");
        assert!(lock.contains("name = \"tauri\"\nversion = \"2.12.5\"\n"), "tauri moved: re-read Menu::default and update MACOS_MENU");
        assert!(lock.contains("name = \"muda\"\nversion = \"0.20.0\"\n"), "muda moved: re-read PredefinedMenuItemType::accelerator and update MACOS_MENU");
    }

    /// The shell's own menu code adds only keyless items to the default menu: "Check for Updates…" (updater.rs) and
    /// "Install / Remove the inspa command" after a separator (lib.rs, #1670). A new item, or a key on one, has to come
    /// through MACOS_MENU.
    #[test]
    fn the_shell_adds_no_menu_key_of_its_own() {
        for (name, src) in [("lib.rs", include_str!("lib.rs")), ("updater.rs", include_str!("updater.rs"))] {
            // A separator binds no key; any other predefined item (Copy, Quit, ...) would.
            for (at, _) in src.match_indices("PredefinedMenuItem::") {
                assert!(src[at..].starts_with("PredefinedMenuItem::separator("), "{name} adds a predefined menu item: list it in MACOS_MENU");
            }
            assert!(!src.contains(".accelerator("), "{name} sets a menu key: list it in MACOS_MENU");
            for line in src.lines().filter(|l| l.contains("MenuItem::with_id(") || l.contains("MenuItem::new(")) {
                assert!(line.contains("None::<&str>"), "{name} adds a menu item with a key: list it in MACOS_MENU\n{line}");
                let label = line.split('"').nth(1).unwrap_or_else(|| panic!("{name}: a menu item's label is a literal\n{line}"));
                assert!(MACOS_MENU.iter().any(|m| m.item == label && m.key.is_none()), "{name} adds \"{label}\": list it in MACOS_MENU");
            }
        }
        assert_eq!(include_str!("updater.rs").matches("MenuItem::with_id(").count(), 1);
        assert_eq!(include_str!("lib.rs").matches("MenuItem::with_id(").count(), 2);
        for item in ["Check for Updates…", "Install the inspa command", "Remove the inspa command"] {
            assert!(MACOS_MENU.iter().any(|m| m.item == item && m.key.is_none()), "{item}");
        }
    }
}
