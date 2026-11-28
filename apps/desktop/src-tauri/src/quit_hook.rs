//! macOS: route every "quit the app" through the shell's lifecycle (#1466).
//!
//! Cmd-Q (the default menu's Quit), the Dock's Quit, an AppleEvent quit, and logout, restart or shutdown all send the
//! application `terminate:`. The window library (tao) does not implement `applicationShouldTerminate:`, so AppKit
//! would go straight to `applicationWillTerminate:` and Tauri would see only `RunEvent::Exit`, which cannot be held
//! or waited for without freezing the app. This adds that one delegate method at run time:
//!
//! - it answers `NSTerminateLater` and hands the quit to the lifecycle (`decide`), which hides the window and stops
//!   the launcher off the main thread;
//! - when the lifecycle has finished (`Action::Exit`), `reply()` sends `replyToApplicationShouldTerminate:YES` on the
//!   main thread and AppKit completes the termination. So an AppleEvent quit succeeds (not "User canceled", -128),
//!   and a logout, restart or shutdown waits for the app and then goes on, instead of being cancelled;
//! - a hard deadline (`HARD_DEADLINE`) replies YES even if the lifecycle never finished, so the system is never
//!   left waiting; the reply is sent once, whatever calls it first;
//! - a second request while one is pending is answered `NSTerminateLater` again and changes nothing else.
//! Plain Objective-C runtime and libdispatch calls, no extra crate.

use std::ffi::{c_char, c_void, CStr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

/// Returns true when the app may terminate at once; false when it has started the quit itself (reply later).
type Decide = Box<dyn Fn() -> bool + Send + Sync>;
static DECIDE: OnceLock<Decide> = OnceLock::new();
/// Called at the hard deadline before the forced reply: stop what still runs, without waiting.
static LAST_RESORT: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
/// A `NSTerminateLater` is outstanding.
static PENDING: AtomicBool = AtomicBool::new(false);

/// The lifecycle's own bound is 12 s plus a short sweep; this is the backstop past it.
pub const HARD_DEADLINE: Duration = Duration::from_millis(14_500);

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend();
    fn object_getClass(obj: *mut c_void) -> *mut c_void;
    fn class_replaceMethod(cls: *mut c_void, name: *mut c_void, imp: *const c_void, types: *const c_char) -> *const c_void;
}

extern "C" {
    // libdispatch (libSystem): the main queue is drained in the run loop's common modes, which include the modal
    // mode AppKit runs while a NSTerminateLater is outstanding.
    static _dispatch_main_q: c_void;
    fn dispatch_async_f(queue: *const c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
}

const NS_TERMINATE_NOW: usize = 1;
const NS_TERMINATE_LATER: usize = 2;

fn sel(name: &CStr) -> *mut c_void {
    unsafe { sel_registerName(name.as_ptr()) }
}

fn ns_app() -> *mut c_void {
    unsafe {
        let send: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        send(objc_getClass(c"NSApplication".as_ptr()), sel(c"sharedApplication"))
    }
}

extern "C" fn should_terminate(_this: *mut c_void, _cmd: *mut c_void, _sender: *mut c_void) -> usize {
    if PENDING.load(Ordering::SeqCst) {
        // Already quitting: a second Cmd-Q or quit event still reaches the lifecycle (it skips to the kill).
        if let Some(decide) = DECIDE.get() {
            decide();
        }
        return NS_TERMINATE_LATER;
    }
    match DECIDE.get() {
        Some(decide) if !decide() => {
            PENDING.store(true, Ordering::SeqCst);
            std::thread::spawn(|| {
                std::thread::sleep(HARD_DEADLINE);
                if PENDING.load(Ordering::SeqCst) {
                    eprintln!("[shell] quit did not finish in {} ms: answering the system anyway", HARD_DEADLINE.as_millis());
                    if let Some(f) = LAST_RESORT.get() {
                        f();
                    }
                    reply();
                }
            });
            NS_TERMINATE_LATER
        }
        _ => NS_TERMINATE_NOW,
    }
}

extern "C" fn reply_on_main(_ctx: *mut c_void) {
    unsafe {
        let send: unsafe extern "C" fn(*mut c_void, *mut c_void, i8) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        send(ns_app(), sel(c"replyToApplicationShouldTerminate:"), 1);
    }
}

/// Let the pending termination go ahead (`replyToApplicationShouldTerminate:YES`, on the main thread). Sent once;
/// false when nothing was pending (the caller then exits by itself).
pub fn reply() -> bool {
    if !PENDING.swap(false, Ordering::SeqCst) {
        return false;
    }
    unsafe { dispatch_async_f(&_dispatch_main_q as *const c_void, std::ptr::null_mut(), reply_on_main) };
    true
}

/// Install the hook on the application's delegate. Call once, on the main thread, after the event loop exists.
pub fn install(decide: impl Fn() -> bool + Send + Sync + 'static, last_resort: impl Fn() + Send + Sync + 'static) -> bool {
    if DECIDE.set(Box::new(decide)).is_err() {
        return false;
    }
    let _ = LAST_RESORT.set(Box::new(last_resort));
    unsafe {
        let app = ns_app();
        if app.is_null() {
            return false;
        }
        let send: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        let delegate = send(app, sel(c"delegate"));
        if delegate.is_null() {
            return false;
        }
        let cls = object_getClass(delegate);
        // NSApplicationTerminateReply (NSUInteger) applicationShouldTerminate:(NSApplication *)sender
        class_replaceMethod(cls, sel(c"applicationShouldTerminate:"), should_terminate as *const c_void, c"Q@:@".as_ptr());
    }
    true
}
