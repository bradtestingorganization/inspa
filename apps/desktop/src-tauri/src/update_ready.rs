//! SF-6 (#1076): tells the editor an update is ready, for its "An update is ready" banner (master doc › E12 Surfaces:
//! banners by priority, update ready last).
//!
//! The page has no updater or event permission, so the shell tells it the one way that needs none: it evaluates
//! [`script`] in the main window, which sets `window.__INSPA_UPDATE_READY__` and fires `inspa:update-ready`
//! (packages/ui/src/editor2/hostUpdate.ts reads both). The flag covers a page that loads after the check; the event
//! covers one already open. Every page load in the window gets the script again while an update is ready
//! ([`on_page_load`]), since a new page starts without the flag.
//!
//! Ready means: an update the person chose Later on, or one installed that waits for a restart. Std only, so its
//! tests run without a window.

use std::sync::atomic::{AtomicBool, Ordering};

/// The window event hostUpdate.ts listens for (`UPDATE_READY_EVENT`).
pub const EVENT: &str = "inspa:update-ready";
/// The window flag hostUpdate.ts reads.
pub const FLAG: &str = "__INSPA_UPDATE_READY__";

/// Whether an update is ready, shared between the updater's thread and the window's page loads.
pub struct Flag(AtomicBool);

impl Flag {
    pub const fn new() -> Self {
        Flag(AtomicBool::new(false))
    }

    /// Sets the word; true when it changed (the page only needs telling then).
    pub fn set(&self, ready: bool) -> bool {
        self.0.swap(ready, Ordering::SeqCst) != ready
    }

    pub fn get(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

impl Default for Flag {
    fn default() -> Self {
        Flag::new()
    }
}

/// This run's word.
pub static READY: Flag = Flag::new();

/// What the shell evaluates in the window. Built from a bool only: nothing from outside reaches the page's script.
pub fn script(ready: bool) -> String {
    format!("window.{FLAG} = {ready}; window.dispatchEvent(new Event(\"{EVENT}\"));")
}

/// What to evaluate after a page finished loading: the script while an update is ready, nothing otherwise (a fresh
/// page has no flag, which already means no update).
pub fn on_page_load(ready: bool) -> Option<String> {
    ready.then(|| script(true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_is_the_contract_hostupdate_reads() {
        assert_eq!(script(true), r#"window.__INSPA_UPDATE_READY__ = true; window.dispatchEvent(new Event("inspa:update-ready"));"#);
        assert_eq!(script(false), r#"window.__INSPA_UPDATE_READY__ = false; window.dispatchEvent(new Event("inspa:update-ready"));"#);
    }

    #[test]
    fn a_page_load_is_told_only_while_an_update_is_ready() {
        assert_eq!(on_page_load(true), Some(script(true)));
        assert_eq!(on_page_load(false), None);
    }

    #[test]
    fn the_flag_reports_changes_only() {
        let f = Flag::new();
        assert!(!f.get());
        assert!(!f.set(false), "false to false is no change");
        assert!(f.set(true));
        assert!(f.get());
        assert!(!f.set(true), "a second Later changes nothing");
        assert!(f.set(false));
        assert!(!f.get());
    }
}
