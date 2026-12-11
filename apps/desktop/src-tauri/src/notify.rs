//! System notifications (master doc › E12 Surfaces SF-9, #961): the editor's `notify` host command on desktop.
//!
//! When a run lands or needs the person while Inspa is in the background, the editor asks the shell (`notify` in
//! lib.rs) to show a native notification. A click on it brings the window forward and tells the page which one was
//! clicked, so the editor returns to the exact place (the landed turn, or the run's card).
//!
//! This module decides what may be shown and remembers which notification is which. It holds no Tauri types and
//! starts nothing: lib.rs shows the notification (tauri-plugin-notification) and reports the click.
//!
//! - [`check`] trims the title and body, cuts them to [`MAX_TITLE`] and [`MAX_BODY`] characters, refuses an empty
//!   title, and accepts only a short tag of letters, digits and `-_.:/` (the editor's tags are `inspa-landed-<id>`,
//!   `inspa-needs-<id>` and `inspa-pr-<url>`).
//! - [`Shown`] gives each tag a notification id (the same tag keeps its id, so the system replaces the notification
//!   instead of stacking a second where it can) and finds the tag back from the id a click reports. It forgets the
//!   oldest tag past [`KEEP`].
//! - [`click_script`] is the one line of JavaScript the shell runs in the page on a click: the tag as a JSON string,
//!   handed to `window.__inspaNotificationClick` when the page set one.
//!
//! Uses only `std` and `serde_json`, so its tests run where Tauri cannot be built (README, Notifications).

use std::collections::VecDeque;

/// The longest title shown, in characters.
pub const MAX_TITLE: usize = 120;
/// The longest body shown, in characters.
pub const MAX_BODY: usize = 400;
/// The longest tag accepted, in bytes.
pub const MAX_TAG: usize = 512;
/// How many tags [`Shown`] remembers for clicks.
pub const KEEP: usize = 64;
/// The page function a click calls with the tag (lib.rs runs [`click_script`]).
pub const CLICK_HOOK: &str = "__inspaNotificationClick";

/// A note that may be shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    pub title: String,
    pub body: String,
    pub tag: String,
}

/// Collapses runs of whitespace (newlines included) to one space, trims, and cuts to `max` characters with an
/// ellipsis.
fn clean(s: &str, max: usize) -> String {
    let one_line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= max {
        return one_line;
    }
    let mut cut: String = one_line.chars().take(max - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

fn tag_ok(tag: &str) -> bool {
    !tag.is_empty() && tag.len() <= MAX_TAG && tag.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:/".contains(c))
}

/// The note to show, or why not in a sentence.
pub fn check(title: &str, body: &str, tag: &str) -> Result<Note, &'static str> {
    let title = clean(title, MAX_TITLE);
    if title.is_empty() {
        return Err("a notification needs a title");
    }
    if !tag_ok(tag) {
        return Err("a notification's tag is letters, digits and -_.:/ only, at most 512");
    }
    Ok(Note { title, body: clean(body, MAX_BODY), tag: tag.to_string() })
}

/// The tags of the notifications shown, each with its id, newest last.
#[derive(Debug, Default)]
pub struct Shown {
    tags: VecDeque<(i32, String)>,
    next: i32,
}

impl Shown {
    /// The id for `tag`: the one it had if it is still remembered, else a new one (positive, never reused while
    /// remembered).
    pub fn id_for(&mut self, tag: &str) -> i32 {
        if let Some(pos) = self.tags.iter().position(|(_, t)| t == tag) {
            let entry = self.tags.remove(pos).expect("position is in range");
            let id = entry.0;
            self.tags.push_back(entry);
            return id;
        }
        self.next = if self.next >= i32::MAX - 1 { 1 } else { self.next + 1 };
        let id = self.next;
        self.tags.push_back((id, tag.to_string()));
        while self.tags.len() > KEEP {
            self.tags.pop_front();
        }
        id
    }

    /// The tag a clicked notification was shown with; None for an id this run did not show or has forgotten.
    pub fn tag_of(&self, id: i32) -> Option<&str> {
        self.tags.iter().find(|(i, _)| *i == id).map(|(_, t)| t.as_str())
    }
}

/// The JavaScript run in the page for a click on the notification shown with `tag`. The tag goes in as a JSON
/// string literal, so nothing in it is read as code.
pub fn click_script(tag: &str) -> String {
    let tag = serde_json::to_string(tag).unwrap_or_else(|_| "\"\"".to_string());
    format!("typeof window.{CLICK_HOOK} === \"function\" && window.{CLICK_HOOK}({tag});")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_keeps_a_plain_note() {
        let n = check("Added the totals row", "See changes", "inspa-landed-r1").unwrap();
        assert_eq!(n, Note { title: "Added the totals row".into(), body: "See changes".into(), tag: "inspa-landed-r1".into() });
    }

    #[test]
    fn check_collapses_whitespace_and_cuts_long_text() {
        let n = check("  Two\n lines  ", &"word ".repeat(200), "inspa-needs-r2").unwrap();
        assert_eq!(n.title, "Two lines");
        assert_eq!(n.body.chars().count(), MAX_BODY);
        assert!(n.body.ends_with('…'));
        let t = check(&"é".repeat(500), "", "t").unwrap();
        assert_eq!(t.title.chars().count(), MAX_TITLE);
        assert_eq!(t.body, "");
    }

    #[test]
    fn check_refuses_an_empty_title_and_odd_tags() {
        assert!(check("   ", "body", "t").is_err());
        assert!(check("T", "", "").is_err());
        assert!(check("T", "", "has space").is_err());
        assert!(check("T", "", "quote\"").is_err());
        assert!(check("T", "", &"a".repeat(MAX_TAG + 1)).is_err());
        assert!(check("T", "", "inspa-pr-https://github.com/o/r/pull/12").is_ok());
    }

    #[test]
    fn the_same_tag_keeps_its_id_and_a_click_finds_the_tag() {
        let mut s = Shown::default();
        let a = s.id_for("inspa-landed-a");
        let b = s.id_for("inspa-needs-b");
        assert_ne!(a, b);
        assert!(a > 0 && b > 0);
        assert_eq!(s.id_for("inspa-landed-a"), a);
        assert_eq!(s.tag_of(a), Some("inspa-landed-a"));
        assert_eq!(s.tag_of(b), Some("inspa-needs-b"));
        assert_eq!(s.tag_of(999), None);
    }

    #[test]
    fn old_tags_are_forgotten_past_keep() {
        let mut s = Shown::default();
        let first = s.id_for("first");
        for i in 0..KEEP {
            s.id_for(&format!("t{i}"));
        }
        assert_eq!(s.tag_of(first), None);
        let again = s.id_for("first");
        assert_ne!(again, first, "a forgotten tag gets a new id");
    }

    #[test]
    fn a_reused_tag_is_kept_as_newest() {
        let mut s = Shown::default();
        let first = s.id_for("first");
        for i in 0..KEEP - 1 {
            s.id_for(&format!("t{i}"));
        }
        s.id_for("first");
        s.id_for("one-more");
        assert_eq!(s.tag_of(first), Some("first"));
    }

    #[test]
    fn click_script_passes_the_tag_as_a_string() {
        assert_eq!(
            click_script("inspa-landed-r1"),
            "typeof window.__inspaNotificationClick === \"function\" && window.__inspaNotificationClick(\"inspa-landed-r1\");"
        );
        // Never reached through check, but the script stays a string whatever it is given.
        assert!(click_script("\");alert(1);//").contains("(\"\\\");alert(1);//\")"));
    }
}
