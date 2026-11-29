import { useState, type ReactNode } from "react";
import { applyChromeTheme, CHROME_THEMES, readChromeTheme, type ChromeTheme } from "../chromeTheme.js";
import { setupNotices, type SetupInfo } from "../api.js";
import { formatKeys, shortcutKeys } from "../commands.js";
import { InspaHome } from "./InspaHome.js";
import { Menu } from "./Menu.js";
import { Icon } from "../Icon.js";
import { statusOf } from "../Workspace.js";
import { AgentFailurePop, failureLabel, type LiveFailure } from "../AgentFailure.js";
import { DepthGate, DepthSwitch, MakeItReal } from "../modes/index.js";

export interface TopBarProps {
  /** The project's name, the first crumb (Ink v8). */
  project?: string | undefined;
  /** The client this project runs under (#278): its name goes in front of the project's (`Acme · Ledgerly / …`). */
  client?: string | undefined;
  /** Canvas home view (#327): back to the canvas. Omitted = no Canvas button. */
  onCanvas?: (() => void) | undefined;
  sessionName: string | null;
  /** Sessions view (#1378): a small button beside the session name opens it. Omitted = no button. */
  onSessions?: (() => void) | undefined;
  /** The app's URL; null = no app, undefined = still connecting. */
  appUrl: string | null | undefined;
  /** The canvas shows a component, not a page: no page chip, no back/forward. */
  componentView: boolean;
  route: string | null;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  /** The route chip opens the Pages tab. */
  onPages: () => void;
  setup: SetupInfo | null;
  history: {
    /** Session history is on: Undo steps back, Redo exists. */
    session: boolean;
    canUndo: boolean;
    canRedo: boolean;
    undoing: boolean;
    /** An edit or a history move is running. */
    busy: boolean;
    onUndo: () => void;
    onRedo: () => void;
  };
  /** The last part of the breadcrumb: the selected element or component. */
  selectionLabel?: string | undefined;
  /**
   * The selection already has a step in this session (#149, `selectionEdited`): an "Edited" badge after the
   * breadcrumb. It goes when Undo steps back past those steps.
   */
  edited?: boolean | undefined;
  /** How many changes Hand off will send (the session's steps). */
  changeCount?: number | undefined;
  /** Hand off: a picked option (board ready) or the session's steps. */
  boardReady: boolean;
  canHandoffSession: boolean;
  onHandOff: () => void;
  /** Settings (#524): the gear button that opens the provider/models sheet. */
  settings?: ReactNode;
  /** The last edit failed (#1509): the live mark shows it until the next successful edit or a dismiss. */
  failure?: LiveFailure | undefined;
  /** The main menu's items under the status (Ink v8): the command menu and the keyboard shortcuts. Omitted = none. */
  onPalette?: (() => void) | undefined;
  onShortcuts?: (() => void) | undefined;
  /** The agent's activity (Ink v8): the terminal button and whether the pane is open. Omitted = no button. */
  onActivity?: (() => void) | undefined;
  activityOpen?: boolean;
  /** Share and the "you" avatar (Ink v8, `<ShareMenu>`). */
  share?: ReactNode;
}

/**
 * The live mark (ui-revamp §10.4): the logo is the agent's status. Still when the agent is ready, stepping through
 * the spark colours while it works, amber when setup needs the designer, and failed (still, `--ip-danger`) after an
 * edit failed (#1509), until the next successful edit or a dismiss. Its name says the state in words.
 */
export function LiveMark({
  setup,
  busy,
  appUrl,
  failure,
  onPalette,
  onShortcuts,
}: {
  setup: SetupInfo | null;
  busy: boolean;
  appUrl: string | null | undefined;
  failure?: LiveFailure | undefined;
  onPalette?: (() => void) | undefined;
  onShortcuts?: (() => void) | undefined;
}) {
  const { state, text } = statusOf(setup);
  // A retry that is running steps like any edit; the failure is back (or gone) when it ends.
  const failed = failure && !busy ? failure.failure : undefined;
  const live = failed ? "error" : state === "warn" ? "warn" : busy || state === "busy" ? "busy" : state === "unknown" ? "unknown" : "ok";
  const url = appUrl ?? (appUrl === null ? "no app" : "connecting…");
  const label = failed ? failureLabel(failed) : busy && state !== "warn" ? `${text} · working` : text;
  const notices = setup ? setupNotices(setup) : [];
  return (
    <>
      {/* The mark is the agent's status (ui-revamp §10.4) and the way home: a click opens the Inspa launcher (the
          projects home), its tooltip says the state in words. The chevron beside it opens what the status knows: the
          state, the app's address, and when setup needs the designer, each thing with its fix; then the main menu. */}
      <InspaHome live={live} title={label} />
      <Menu
        label="Agent status"
        testId="live-mark"
        triggerClass="ip-live-more"
        title={`${label} · ${url}`}
        value={null}
      >
        <div className="ip-live-pop" data-testid="live-mark-pop">
          <div className="ip-live-pop-head">
            <span className="ip-live" data-state={live} aria-hidden="true" />
            <strong data-testid="live-mark-title">
              {failed ? failed.title : notices.length ? (notices.length === 1 ? "One thing needs you" : `${notices.length} things need you`) : label}
            </strong>
          </div>
          {failure && failed && <AgentFailurePop {...failure} />}
          {notices.map((n, i) => (
            <div key={i} className="ip-live-pop-row" data-kind={n.kind}>
              <span>{n.text}</span>
              {n.fix && (
                <button type="button" onClick={() => void navigator.clipboard?.writeText(n.fix!)} title={n.fix}>
                  Copy command
                </button>
              )}
              {setup?.browser.state === "downloading" && n.kind === "info" && <span className="ip-live" data-state="busy" aria-hidden="true" />}
            </div>
          ))}
          <div className="ip-live-pop-row ip-live-pop-url">
            <span>Your app</span>
            <code>{url}</code>
          </div>
          <ThemeChoice />
          {(onPalette || onShortcuts) && (
            <div className="ip-live-pop-menu" role="group" aria-label="Main menu">
              {onPalette && (
                <button type="button" className="ip-live-pop-item" data-menu-close="" onClick={onPalette}>
                  <Icon name="command" />
                  <span>Command menu</span>
                  <kbd className="ip-kbd">{formatKeys(shortcutKeys("palette"))}</kbd>
                </button>
              )}
              {onShortcuts && (
                <button type="button" className="ip-live-pop-item" data-menu-close="" onClick={onShortcuts}>
                  <Icon name="search" />
                  <span>Keyboard shortcuts</span>
                  <kbd className="ip-kbd">{formatKeys(shortcutKeys("cheatsheet"))}</kbd>
                </button>
              )}
            </div>
          )}
        </div>
      </Menu>
      <span className="ip-sr-only" role="img" aria-label={label} data-state={live} data-testid="agent-status" />
      <span className="ip-sr-only" data-testid="app-url">
        {url}
      </span>
    </>
  );
}

/** The chrome theme (Ink v8): System, Light or Dark for Inspa's own UI, in the main menu. */
export function ThemeChoice() {
  const [theme, setTheme] = useState<ChromeTheme>(readChromeTheme);
  return (
    <div className="ip-live-pop-theme" role="group" aria-label="Inspa theme">
      <span>Inspa theme</span>
      <span className="ip-seg ip-seg--sm">
        {CHROME_THEMES.map((t) => (
          <button
            key={t}
            type="button"
            className="ip-toggle"
            aria-pressed={theme === t}
            data-testid={`chrome-theme-${t}`}
            onClick={() => {
              applyChromeTheme(t);
              setTheme(t);
            }}
          >
            {t === "system" ? "System" : t === "light" ? "Light" : "Dark"}
          </button>
        ))}
      </span>
    </div>
  );
}

/**
 * The words of the breadcrumb (ui-revamp §10.1): session / screen / element. The bar draws them, and
 * the omnibar's chips (#1357, `targetChips`) are made from the same three, so the two always agree.
 */
export function crumbLabels(p: Pick<TopBarProps, "sessionName" | "componentView" | "route" | "selectionLabel">): { session: string; screen: string; element?: string } {
  return {
    session: p.sessionName ?? "Untitled session",
    screen: p.componentView ? "component view" : (p.route ?? "/"),
    ...(p.selectionLabel ? { element: p.selectionLabel } : {}),
  };
}

/**
 * The bar along the top (#895, ui-revamp §10.1): the live mark, then one breadcrumb (session / page / selection),
 * then the session's actions: the view menu and Hand off with the number of changes it will send. Undo and Redo sit
 * in the dock (`UndoRedo`).
 */
export function TopBar(p: TopBarProps) {
  const { appUrl, history } = p;
  const crumb = crumbLabels(p);
  const name = crumb.session;
  return (
    <header className="ip-topbar">
      <LiveMark setup={p.setup} busy={history.busy} appUrl={appUrl} failure={p.failure} onPalette={p.onPalette} onShortcuts={p.onShortcuts} />
      <nav className="ip-crumbs" aria-label="Where you are">
        {p.client && (
          <>
            <span className="ip-crumb ip-crumb--static ip-crumb-client" data-testid="client-name" title={`Client: runs use ${p.client}'s agent and house rules`}>
              {p.client}
            </span>
            <span className="ip-crumb-sep" aria-hidden="true">
              {p.project ? "·" : "/"}
            </span>
          </>
        )}
        {p.project && (
          <>
            <span className="ip-crumb ip-crumb--static ip-crumb-project" data-testid="project-name">
              {p.project}
            </span>
            <span className="ip-crumb-sep" aria-hidden="true">
              /
            </span>
          </>
        )}
        {p.onCanvas ? (
          <button type="button" className="ip-crumb" onClick={p.onCanvas} title="Back to the canvas (Esc)" aria-label={`${name}, back to the canvas`}>
            <span data-testid="session-name">{name}</span>
            <span className="ip-crumb-badge" aria-hidden="true">Draft</span>
          </button>
        ) : (
          <span className="ip-crumb ip-crumb--static" data-testid="session-name">
            {name}
          </span>
        )}
        {/* Sessions (#1378): the name still goes back to the canvas; this opens every session with its status. */}
        {p.onSessions && (
          <button
            type="button"
            className="ip-icon-btn ip-crumb-sessions"
            data-testid="sessions-open"
            aria-label="Sessions"
            aria-haspopup="dialog"
            title="All sessions and their status"
            onClick={p.onSessions}
          >
            <Icon name="chevron-down" />
          </button>
        )}
        <span className="ip-crumb-sep" aria-hidden="true">
          /
        </span>
        {/* Ink v8: where you are, not what is selected; the selection's name heads the Design tab. */}
        <button
          type="button"
          className="ip-crumb ip-route-path ip-crumb--current"
          data-testid="current-route"
          title="The screen in focus. Open Pages to go to another one."
          onClick={p.onPages}
        >
          {crumb.screen}
          <Icon name="chevron-down" />
        </button>
        {/* Master doc › C04 Inspect: the selection's source already has a change in this session (#149). */}
        {p.edited && (
          <span
            className="ip-crumb-badge ip-edited-badge"
            data-testid="edited-badge"
            title={`${p.selectionLabel ?? "The selection"} has changes in this session. Undo takes them back.`}
          >
            Edited
          </span>
        )}
      </nav>
      <span className="ip-topbar-spacer" />
      <DepthSwitch />
      <span id="ip-view-slot" className="ip-view-slot" />
      {p.settings}
      {p.onActivity && <TerminalButton open={!!p.activityOpen} onToggle={p.onActivity} />}
      {p.share}
      {/* Simple leaves by Make it real (#136), Pro by Hand off: the same hand-off flow either way. */}
      <MakeItReal testId="topbar-make-it-real" changeCount={p.changeCount} disabled={!p.boardReady && !p.canHandoffSession} onHandoff={p.onHandOff}>
      <button
        type="button"
        className="ip-handoff"
        data-testid="topbar-handoff"
        disabled={!p.boardReady && !p.canHandoffSession}
        title={
          p.boardReady
            ? "Pick an option on the board to hand it off as a branch and draft PR"
            : p.canHandoffSession
              ? "Review this session's steps and hand them off as one branch and draft PR"
              : "Make an edit (or ask for options), then hand it off as a branch and draft PR"
        }
        onClick={p.onHandOff}
      >
        Hand off
        {p.changeCount ? (
          <span className="ip-handoff-count" data-testid="handoff-count" aria-label={`${p.changeCount} ${p.changeCount === 1 ? "change" : "changes"}`}>
            {p.changeCount}
          </span>
        ) : null}
      </button>
      </MakeItReal>
    </header>
  );
}

/**
 * The agent's terminal (master doc, "Ask the agent": a "Terminal ⌃`" button): a quiet button before Share that shows or hides
 * the activity pane, as ⌘`/Ctrl+` does. Pro only (#53): Simple hides the terminal and its button
 * (`useDepthFlags().terminal`).
 */
export function TerminalButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const keys = formatKeys(shortcutKeys("activity"));
  return (
    <DepthGate flag="terminal">
      <button
        type="button"
        className="ip-toggle ip-topbar-terminal"
        data-testid="topbar-terminal"
        aria-pressed={open}
        title={`${open ? "Hide" : "Show"} the agent's activity (${keys})`}
        onClick={onToggle}
      >
        <Icon name="terminal" />
        <span>Terminal</span>
        <kbd className="ip-kbd" aria-hidden="true">{keys}</kbd>
      </button>
    </DepthGate>
  );
}

/**
 * The session's Undo and Redo (Ink v8): icon buttons at the end of the dock's tools, next to what made the change.
 * ⌘/Ctrl+Z and ⌘/Ctrl+Shift+Z do the same from anywhere.
 */
export function UndoRedo({ history }: { history: TopBarProps["history"] }) {
  return (
    <span className="ip-undo-redo" role="group" aria-label="History">
    <button
      type="button"
      className="ip-icon-btn"
      onClick={history.onUndo}
      disabled={!history.canUndo || history.busy || history.undoing}
      title={history.session ? "Go back one step (⌘/Ctrl+Z)" : "Put the files back the way they were before the last edit"}
    >
      <Icon name="undo" />
      <span className="ip-sr-only">{history.undoing ? "Undoing…" : "Undo"}</span>
    </button>
    <button
      type="button"
      className="ip-icon-btn"
      onClick={history.onRedo}
      disabled={!history.canRedo || history.busy}
      title={history.session ? "Go forward one step (⌘/Ctrl+Shift+Z)" : "Redo comes with session history"}
    >
      <Icon name="redo" />
      <span className="ip-sr-only">Redo</span>
    </button>
    </span>
  );
}
