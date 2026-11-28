//! The shell's life, as a pure state machine (#1466): events in, actions out. lib.rs performs the actions;
//! nothing here touches a process or a window, so every death order is a unit test.
//!
//! The rules it encodes:
//! - Quitting (Cmd-Q, the last window closing, an AppleEvent) never blocks the main thread: the exit is
//!   prevented, the window hidden, the launcher sent SIGTERM, and a 12 s deadline armed; the app exits when
//!   the launcher is gone and the run's folder is swept, or at the deadline after SIGKILL. A second quit skips
//!   straight to SIGKILL.
//! - A launcher that dies while the shell lives (SIGKILL, a crash) is noticed; what it started is swept, and the
//!   window shows Restart / Quit instead of a dead page.
//! - The app exits only through `Action::Exit`, after a sweep.

/// How long the launcher gets to stop its project sessions (their own SIGTERM-to-SIGKILL wait is 10 s).
pub const STOP_GRACE_MS: u64 = 12_000;
/// How long a sweep waits after SIGTERM, by occasion. After a launcher death the sessions are stopping
/// themselves (their lifeline) and get the longest; at the quit deadline the 15 s budget is nearly spent.
pub const SWEEP_AFTER_DEATH_MS: u64 = 2_500;
pub const SWEEP_AFTER_STOP_MS: u64 = 1_500;
pub const SWEEP_AFTER_DEADLINE_MS: u64 = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// The launcher is being started (off the main thread).
    Starting,
    /// A quit came in while starting: stop the launcher as soon as it is known.
    QuitWhileStarting,
    Running,
    /// SIGTERM sent, waiting for the launcher (deadline armed).
    Quitting,
    /// The launcher died by itself; the Restart / Quit dialog is up.
    Died,
    /// The launcher could not start; the error dialog is up.
    Failed,
    /// Sweeping before the exit.
    Exiting,
    /// Swept: the next exit request is let through.
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Started,
    StartFailed(String),
    /// The launcher process exited; the text says how (for the dialog).
    LauncherExited(String),
    /// `RunEvent::ExitRequested`: Cmd-Q, the last window closed, an AppleEvent quit, or our own `Exit`.
    QuitRequested,
    StopDeadline,
    Swept,
    Restart,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Keep the app alive for now (only in answer to `QuitRequested`).
    PreventExit,
    OpenWindow,
    HideWindow,
    /// SIGTERM to the launcher.
    Terminate,
    /// Send `StopDeadline` after `STOP_GRACE_MS`.
    ArmDeadline,
    /// SIGKILL to the launcher's process group.
    KillLauncher,
    /// Sweep the run's folder off the main thread, waiting up to this many ms after SIGTERM, then send `Swept`.
    Sweep(u64),
    ShowStartError(String),
    /// Show "Inspa stopped" with Restart and Quit.
    ShowDied(String),
    /// Start the app again (a fresh process: a new launcher, port and capability).
    Relaunch,
    Exit,
}

#[derive(Debug)]
pub struct Lifecycle {
    state: State,
}

impl Default for Lifecycle {
    fn default() -> Self {
        Lifecycle { state: State::Starting }
    }
}

impl Lifecycle {
    pub fn state(&self) -> State {
        self.state
    }

    /// Apply one event; returns what to do. Unknown combinations do nothing.
    pub fn on(&mut self, event: Event) -> Vec<Action> {
        use Action::*;
        use State::*;
        let (next, actions) = match (self.state, event) {
            (Starting, Event::Started) => (Running, vec![OpenWindow]),
            (Starting, Event::StartFailed(msg)) => (Failed, vec![ShowStartError(msg)]),
            (Starting, Event::QuitRequested) => (QuitWhileStarting, vec![PreventExit]),

            (QuitWhileStarting, Event::Started) => (Quitting, vec![Terminate, ArmDeadline]),
            (QuitWhileStarting, Event::StartFailed(_)) => (Exiting, vec![Sweep(SWEEP_AFTER_STOP_MS)]),
            (QuitWhileStarting, Event::QuitRequested) => (QuitWhileStarting, vec![PreventExit]),

            (Running, Event::LauncherExited(how)) => (Died, vec![Sweep(SWEEP_AFTER_DEATH_MS), ShowDied(how)]),
            (Running, Event::QuitRequested) => (Quitting, vec![PreventExit, HideWindow, Terminate, ArmDeadline]),

            (Quitting, Event::QuitRequested) => (Quitting, vec![PreventExit, KillLauncher]),
            (Quitting, Event::LauncherExited(_)) => (Exiting, vec![Sweep(SWEEP_AFTER_STOP_MS)]),
            (Quitting, Event::StopDeadline) => (Exiting, vec![KillLauncher, Sweep(SWEEP_AFTER_DEADLINE_MS)]),

            (Died, Event::QuitRequested) => (Exiting, vec![PreventExit, HideWindow, Sweep(SWEEP_AFTER_STOP_MS)]),
            (Died, Event::Restart) => (Done, vec![Relaunch]),

            (Failed, Event::QuitRequested) => (Exiting, vec![PreventExit, Sweep(SWEEP_AFTER_STOP_MS)]),

            (Exiting, Event::QuitRequested) => (Exiting, vec![PreventExit]),
            (Exiting, Event::Swept) => (Done, vec![Exit]),

            // Our own exit (or the relaunch's) goes through.
            (Done, Event::QuitRequested) => (Done, vec![]),

            (s, _) => (s, vec![]),
        };
        self.state = next;
        actions
    }
}

#[cfg(test)]
mod tests {
    use super::Action::*;
    use super::*;

    fn run(events: Vec<Event>) -> (State, Vec<Vec<Action>>) {
        let mut l = Lifecycle::default();
        let out = events.into_iter().map(|e| l.on(e)).collect();
        (l.state(), out)
    }

    #[test]
    fn quitting_hides_the_window_and_waits_off_the_main_thread() {
        let (state, out) = run(vec![Event::Started, Event::QuitRequested, Event::LauncherExited("exit 0".into()), Event::Swept, Event::QuitRequested]);
        assert_eq!(out[0], vec![OpenWindow]);
        assert_eq!(out[1], vec![PreventExit, HideWindow, Terminate, ArmDeadline]);
        assert_eq!(out[2], vec![Sweep(SWEEP_AFTER_STOP_MS)]);
        assert_eq!(out[3], vec![Exit]);
        // The exit request that `Exit` causes is not prevented.
        assert_eq!(out[4], vec![]);
        assert_eq!(state, State::Done);
    }

    #[test]
    fn a_launcher_that_ignores_sigterm_is_killed_at_the_deadline() {
        let (state, out) = run(vec![Event::Started, Event::QuitRequested, Event::StopDeadline, Event::LauncherExited("signal 9".into()), Event::Swept]);
        assert_eq!(out[2], vec![KillLauncher, Sweep(SWEEP_AFTER_DEADLINE_MS)]);
        assert_eq!(out[3], vec![], "the exit after the kill changes nothing");
        assert_eq!(out[4], vec![Exit]);
        assert_eq!(state, State::Done);
        assert!(STOP_GRACE_MS + SWEEP_AFTER_DEADLINE_MS <= 13_000);
    }

    #[test]
    fn a_second_quit_skips_to_the_kill() {
        let (_, out) = run(vec![Event::Started, Event::QuitRequested, Event::QuitRequested]);
        assert_eq!(out[2], vec![PreventExit, KillLauncher]);
    }

    #[test]
    fn a_dead_launcher_is_swept_and_offers_restart() {
        let (state, out) = run(vec![Event::Started, Event::LauncherExited("killed by signal 9".into())]);
        assert_eq!(out[1], vec![Sweep(SWEEP_AFTER_DEATH_MS), ShowDied("killed by signal 9".into())]);
        assert_eq!(state, State::Died);
        // The sweep finishing does not quit the app: the dialog decides.
        let mut l = Lifecycle::default();
        l.on(Event::Started);
        l.on(Event::LauncherExited("x".into()));
        assert_eq!(l.on(Event::Swept), vec![]);
        assert_eq!(l.state(), State::Died);
        assert_eq!(l.on(Event::Restart), vec![Relaunch]);
        assert_eq!(l.on(Event::QuitRequested), vec![], "the relaunch's own exit goes through");
    }

    #[test]
    fn quit_from_the_dead_state_sweeps_then_exits() {
        let (state, out) = run(vec![Event::Started, Event::LauncherExited("x".into()), Event::QuitRequested, Event::Swept]);
        assert_eq!(out[2], vec![PreventExit, HideWindow, Sweep(SWEEP_AFTER_STOP_MS)]);
        assert_eq!(out[3], vec![Exit]);
        assert_eq!(state, State::Done);
    }

    #[test]
    fn deaths_during_a_quit_are_not_reported_as_crashes() {
        let (_, out) = run(vec![Event::Started, Event::QuitRequested, Event::LauncherExited("signal 15".into())]);
        assert!(!out[2].iter().any(|a| matches!(a, ShowDied(_))));
    }

    #[test]
    fn a_start_failure_shows_the_error_and_quits_after_a_sweep() {
        let (state, out) = run(vec![Event::StartFailed("no node".into()), Event::QuitRequested, Event::Swept]);
        assert_eq!(out[0], vec![ShowStartError("no node".into())]);
        assert_eq!(out[1], vec![PreventExit, Sweep(SWEEP_AFTER_STOP_MS)]);
        assert_eq!(out[2], vec![Exit]);
        assert_eq!(state, State::Done);
    }

    #[test]
    fn a_quit_while_starting_stops_the_launcher_once_it_is_known() {
        let (_, out) = run(vec![Event::QuitRequested, Event::QuitRequested, Event::Started]);
        assert_eq!(out[0], vec![PreventExit]);
        assert_eq!(out[1], vec![PreventExit]);
        assert_eq!(out[2], vec![Terminate, ArmDeadline]);
        let (_, out) = run(vec![Event::QuitRequested, Event::StartFailed("x".into()), Event::Swept]);
        assert_eq!(out[1], vec![Sweep(SWEEP_AFTER_STOP_MS)]);
        assert_eq!(out[2], vec![Exit]);
    }

    #[test]
    fn a_user_quit_during_the_final_sweep_waits_for_it() {
        let (_, out) = run(vec![Event::Started, Event::QuitRequested, Event::LauncherExited("x".into()), Event::QuitRequested]);
        assert_eq!(out[3], vec![PreventExit]);
    }

    #[test]
    fn stray_events_do_nothing() {
        let mut l = Lifecycle::default();
        assert_eq!(l.on(Event::Swept), vec![]);
        assert_eq!(l.on(Event::StopDeadline), vec![]);
        assert_eq!(l.on(Event::Restart), vec![]);
        assert_eq!(l.state(), State::Starting);
    }
}
