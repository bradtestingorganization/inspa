/**
 * What each island opens (master doc › E07 Islands), one at a time, as kit floating panels (`.e-panel`) under the
 * islands:
 *
 * - **inspa menu** (the mark, SH-8): Home, Connections, Settings, Keyboard shortcuts, What's new, Send feedback, the
 *   classic editor while the new one is behind its switch, Quit.
 * - **Project menu** (the name, V3-05 state 5): Home, Open project…, Copy link to this canvas, Settings, Hide chrome.
 * - **Project** (Open project…, SH-9): the client it runs under, if any (#278), the project's facts (Pro), then Switch
 *   to and Open a folder.
 * - **App status** (SH-10, V3-05's log): the dev server, Start when stopped, Restart and Open in terminal (a repo file
 *   with "I ship code").
 * - **Session** (the chip, SH-11): where it started, steps, ready, behind main; Catch up, Fork, Rename, Switch, and
 *   Reset to main, which asks first.
 * - **Share** (SH-16), under the people island: people by email, the Live, Snapshot and Private links (FR-17,
 *   share/ShareLinks.tsx), session rules, the local preview URL.
 *
 * A command the host doesn't have yet stays in place, `aria-disabled`, with a tooltip that says so.
 *
 * Motion (V3-05 MO-ISL-9 to 11, V3-01 recipes): it grows from its button on glide (the Popover primitive's liquid
 * mode; menus open 6 px below, dialogs 8), a menu's one highlight pill glides between rows on snap, and it leaves on
 * the 120 ms fade toward the button, inert, before it unmounts; a second popover while one is open takes its place at
 * once. Escape and a press anywhere outside close it; Escape gives focus back to the button that opened it.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Popover } from "./surfaces/Popover.js";
import { toast } from "./surfaces/toasts.js";
import { usePresence } from "./sheets/Sheet.js";
import { ShareLinks, shareWords } from "./share/ShareLinks.js";
import { appStatus, initials, personColor, type ProjectFacts } from "./session.js";
import { toolTargets } from "./present/targets.js";
import { useCommands, useDoc, useFileDepth, useSession, useView, useViewApi } from "./stores.js";
import type { Popover as PopoverName } from "./view.js";
import { exportMenuStore, exportTarget } from "./export/ExportMenu.js";
import { useStore } from "zustand";
import { guarded, MenuSlotItems, useSlot } from "./cloud/SlotHosts.js";

/** Which island button opens each popover, to give focus back to it. */
const TRIGGER: Record<PopoverName, string> = {
  menu: "editor-mark",
  "project-menu": "editor-project",
  project: "editor-project",
  status: "editor-app-state",
  session: "editor-session",
  share: "editor-share",
  export: "editor-export",
  zoom: "editor-zoom-pct",
  more: "editor-more",
};

/** The tooltip on a command the host doesn't have yet. */
const NOT_YET = "Not wired in this editor yet (#312)";
const CLOUD = "Needs inspa Cloud";

export function Popovers() {
  const open = useView((s) => s.popover);
  // V3-05 MO-ISL-11: a closing popover stays through its 120 ms exit fade (liquid.exit), inert, then unmounts.
  const { shown: popover, closing } = usePresence(open);
  /** The popover open before this one: a swap shows the new one in place, with no animation. */
  const last = useRef<PopoverName | null>(null);
  const swapped = popover !== null && last.current !== null && last.current !== popover;
  useEffect(() => {
    last.current = popover;
  }, [popover]);

  const animate = !swapped;
  return <ClosingContext.Provider value={closing}>{which(popover, animate)}</ClosingContext.Provider>;
}

/** Whether the popover on screen is leaving (its exit fade); every island popover reads it through Pop. */
const ClosingContext = createContext(false);

function which(popover: PopoverName | null, animate: boolean) {
  switch (popover) {
    case "menu":
      return <MainMenu animate={animate} />;
    case "project-menu":
      return <ProjectMenu animate={animate} />;
    case "project":
      return <ProjectPop animate={animate} />;
    case "status":
      return <StatusPop animate={animate} />;
    case "session":
      return <SessionPop animate={animate} />;
    case "share":
      return <SharePop animate={animate} />;
    case "export":
      return <ExportPop animate={animate} />;
    default:
      return null;
  }
}

/** An island's popover: the SF-2 primitive, anchored to the island button that opened it. */
function Pop({
  label,
  role,
  animate,
  testId,
  className,
  side = "l",
  children,
}: {
  label: string;
  role: "menu" | "dialog";
  animate: boolean;
  testId: string;
  className?: string;
  side?: "l" | "r";
  children: ReactNode;
}) {
  const open = useView((s) => s.popover);
  const closing = useContext(ClosingContext);
  // While it leaves, the view has no popover: it keeps its own anchor (the button it grew from).
  const [popover] = useState(open);
  const view = useViewApi();
  const anchor = useCallback(
    () =>
      popover
        ? (document.querySelector<HTMLElement>(`[data-testid="${TRIGGER[popover]}"]`) ??
          (popover === "share" ? document.querySelector<HTMLElement>('[data-testid="editor-more"]') : null))
        : null,
    [popover],
  );
  const onClose = useCallback(() => view.getState().open(null), [view]);
  // V3-05 › Menus: island menus open 6 px below their button (dialogs keep the kit's 8 px).
  return (
    <Popover
      anchor={anchor}
      label={label}
      role={role}
      animate={animate}
      onClose={onClose}
      side={side}
      testId={testId}
      {...(className ? { className } : {})}
      keepOpenOn=".ed-isl"
      gap={role === "menu" ? 6 : 8}
      liquid
      closing={closing}
    >
      {children}
    </Popover>
  );
}

/** A row that runs a host command and closes the popover; without the command it stays, aria-disabled, with why. */
function Item({
  cmd,
  children,
  kbd,
  right,
  role = "menuitem",
  testId,
  danger,
  title,
  keepOpen,
  icon,
}: {
  cmd: (() => void) | undefined;
  children: ReactNode;
  kbd?: string;
  right?: ReactNode;
  role?: "menuitem" | null;
  testId?: string;
  danger?: boolean;
  title?: string;
  keepOpen?: boolean;
  /** A 14 px icon's path, before the label. */
  icon?: string;
}) {
  const view = useViewApi();
  return (
    <button
      type="button"
      {...(role ? { role } : {})}
      className="ed-li ed-press"
      aria-disabled={!cmd || undefined}
      data-danger={danger ? "" : undefined}
      title={cmd ? title : (title ?? NOT_YET)}
      data-testid={testId}
      onClick={() => {
        if (!cmd) return;
        if (!keepOpen) view.getState().open(null);
        cmd();
      }}
    >
      {icon ? <RowIcon d={icon} /> : null}
      <span className="ed-li-t">{children}</span>
      {kbd ? <span className="ed-kbd">{kbd}</span> : null}
      {right ? <span className="ed-li-r">{right}</span> : null}
    </button>
  );
}

/** A 14 px menu-row icon (V3-05 › Menus), in --muted. */
function RowIcon({ d }: { d: string }) {
  return (
    <svg
      className="ed-li-ic"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

/**
 * The project menu (V3-05, state 5): it unfolds from the project's name. Home, Open project… (the project's facts,
 * its client and Switch to), Copy link to this canvas, Settings and Hide chrome.
 */
function ProjectMenu({ animate }: { animate: boolean }) {
  const view = useViewApi();
  const copy = () => {
    const url = window.location.href;
    void navigator.clipboard?.writeText(url).then(
      () => toast("Link copied"),
      () => toast("Couldn't copy the link"),
    );
  };
  return (
    <Pop label="Project" role="menu" animate={animate} testId="project-menu" className="ed-menu">
      <Item cmd={() => view.getState().openSheet("home")} kbd="⌘⇧H" testId="project-menu-home" icon="M2.5 7.5L8 3l5.5 4.5V13H2.5z">
        Home
      </Item>
      <Item cmd={() => view.getState().open("project")} kbd="⌘O" testId="project-menu-open" icon="M2 4.5h4l1.5 1.5H14V12.5H2z" keepOpen>
        Open project…
      </Item>
      <Item cmd={copy} testId="project-menu-copy" icon="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1">
        Copy link to this canvas
      </Item>
      <Item
        cmd={() => view.getState().openSheet("settings", "general")}
        kbd="⌘,"
        testId="project-menu-settings"
        icon="M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"
      >
        Settings
      </Item>
      <Item cmd={() => view.getState().toggleChrome()} kbd="⌘\" testId="project-menu-hide" icon="M2 3h12v10H2zM6 3v10">
        Hide chrome
      </Item>
    </Pop>
  );
}

function MainMenu({ animate }: { animate: boolean }) {
  const c = useCommands();
  const view = useViewApi();
  // Connections live in Settings (Decisions, 29 Nov): the editor opens its own sheet, on the right section.
  const sheet = (section: "general" | "connections" | "shortcuts") => () =>
    section === "shortcuts" ? view.getState().openSheet("shortcuts") : view.getState().openSheet("settings", section);
  return (
    <Pop label="inspa menu" role="menu" animate={animate} testId="editor-menu" className="ed-menu">
      <Item cmd={() => view.getState().openSheet("home")} kbd="⌘⇧H" testId="editor-menu-home">
        Home
      </Item>
      <Item cmd={() => view.getState().openSheet("system")} testId="editor-menu-system">
        Design system
      </Item>
      <Item cmd={sheet("connections")} testId="editor-menu-connections">
        Connections
      </Item>
      <Item cmd={sheet("general")} kbd="⌘," testId="editor-menu-settings">
        Settings
      </Item>
      <span className="ed-sep" role="separator" />
      <Item cmd={sheet("shortcuts")} testId="editor-menu-shortcuts">
        Keyboard shortcuts
      </Item>
      <Item cmd={c.whatsNew}>What's new</Item>
      <Item cmd={c.feedback}>Send feedback</Item>
      {/* SY-8: the Cloud bundle's menu items, when it is mounted (#953). */}
      <MenuSlotItems
        render={(m) => (
          <Item key={m.id} cmd={m.run} testId={`slot-menu-${m.id}`}>
            {m.label}
          </Item>
        )}
      />
      {c.quit ? (
        <>
          <span className="ed-sep" role="separator" />
          <Item cmd={c.quit} kbd="⌘Q">
            Quit inspa
          </Item>
        </>
      ) : null}
    </Pop>
  );
}

const FACTS: Array<{ key: keyof ProjectFacts; label: string; mono?: boolean }> = [
  { key: "framework", label: "Framework" },
  { key: "styling", label: "Styling" },
  { key: "tokens", label: "Tokens" },
  { key: "agent", label: "Agent" },
  { key: "devServer", label: "Dev server", mono: true },
  { key: "screens", label: "Screens" },
];

function ProjectPop({ animate }: { animate: boolean }) {
  const project = useSession((s) => s.project);
  const facts = useSession((s) => s.facts);
  const recent = useSession((s) => s.recent);
  const client = useSession((s) => s.client);
  const simple = useView((s) => s.depth === "draft");
  const { switchProject, openFolder } = useCommands();
  const view = useViewApi();
  return (
    <Pop label={project ?? "This project"} role="dialog" animate={animate} testId="editor-project-pop" className="ed-pop-w">
      {client && (
        <>
          <div className="ed-kv" data-testid="editor-project-client">
            <span className="ed-kv-row">
              <span className="k">Client</span>
              <span>{client.name}</span>
            </span>
            {client.agent ? (
              <span className="ed-kv-row">
                <span className="k">Agent</span>
                <span>{client.agent}</span>
              </span>
            ) : null}
            {client.rules ? (
              <span className="ed-kv-row">
                <span className="k">House rules</span>
                <span>{client.rules}</span>
              </span>
            ) : null}
          </div>
          <span className="ed-quiet">Runs here use {client.name}'s agent and house rules.</span>
          <span className="ed-hr" />
        </>
      )}
      {!simple && (
        <>
          <div className="ed-kv" data-testid="editor-facts">
            {/* A client that sets the agent says so above: one Agent row, not two that disagree. */}
            {FACTS.filter(({ key }) => !(key === "agent" && client?.agent)).map(({ key, label, mono }) => (
              <span key={key} className="ed-kv-row">
                <span className="k">{label}</span>
                {facts[key] ? <span className={mono ? "ed-mono" : undefined}>{facts[key]}</span> : <span className="ed-nf">not found</span>}
              </span>
            ))}
          </div>
          <span className="ed-hr" />
        </>
      )}
      <span className="ed-label">Switch to</span>
      {recent.length === 0 ? (
        <span className="ed-quiet">No other projects yet.</span>
      ) : (
        recent.map((p) => (
          <button
            key={p.id}
            type="button"
            className="ed-li ed-press"
            aria-disabled={!switchProject || undefined}
            title={switchProject ? undefined : NOT_YET}
            onClick={() => {
              if (!switchProject) return;
              view.getState().open(null);
              switchProject(p.id);
            }}
          >
            <span className="ed-thumb" aria-hidden="true" />
            <span className="ed-li-t">{p.name}</span>
            {p.kind ? <span className="ed-li-r">{p.kind}</span> : null}
          </button>
        ))
      )}
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--sm ed-self-start"
        aria-disabled={!openFolder || undefined}
        title={openFolder ? undefined : NOT_YET}
        onClick={() => {
          if (!openFolder) return;
          view.getState().open(null);
          openFolder();
        }}
      >
        Open a folder
      </button>
    </Pop>
  );
}

function StatusPop({ animate }: { animate: boolean }) {
  const app = useSession((s) => s.app);
  const depth = useView((s) => s.depth);
  // The terminal comes with "I ship code" in a repo file (Decisions › Files, not modes; MODE-Drafts › Terminal).
  const terminal = useFileDepth() === "repo+code";
  const { startApp, restartApp, openTerminal } = useCommands();
  const status = appStatus(app, depth);
  return (
    <Pop label="Dev server" role="dialog" animate={animate} testId="editor-status-pop" className="ed-pop-w">
      <span className="ed-t">{status.label}</span>
      {app.url ? <span className="ed-mono">{app.url}</span> : null}
      {status.hint ? <span className="ed-quiet">{status.hint}.</span> : null}
      <pre className="ed-log" data-testid="editor-status-log">
        The dev server's log shows here once the host streams it.
      </pre>
      <div className="ed-row">
        {status.state === "stopped" && <Btn cmd={startApp}>Start</Btn>}
        <Btn cmd={restartApp}>Restart</Btn>
        {terminal && <Btn cmd={openTerminal}>Open in terminal</Btn>}
      </div>
    </Pop>
  );
}

function Btn({ cmd, children }: { cmd: (() => void) | undefined; children: ReactNode }) {
  const view = useViewApi();
  return (
    <button
      type="button"
      className="ip-kit-btn ip-kit-btn--sm"
      aria-disabled={!cmd || undefined}
      title={cmd ? undefined : NOT_YET}
      onClick={() => {
        if (!cmd) return;
        view.getState().open(null);
        cmd();
      }}
    >
      {children}
    </button>
  );
}

function SessionPop({ animate }: { animate: boolean }) {
  const session = useSession((s) => s.session);
  const branch = useSession((s) => s.branch);
  const cur = useSession((s) => s.cur);
  const ready = useSession((s) => s.handoff.ready);
  const c = useCommands();
  const view = useViewApi();
  const ship = useView((s) => s.shipCode);
  const orig = ship ? "main" : "the original";
  const [confirming, setConfirming] = useState(false);
  const facts = [
    branch.from ? `Started from ${branch.from}.` : null,
    `${cur === 1 ? "1 step" : `${Math.max(0, cur)} steps`}, ${ready} ready to hand off.`,
    branch.behind > 0
      ? ship
        ? `main is ${branch.behind === 1 ? "1 commit" : `${branch.behind} commits`} ahead.`
        : `The original has ${branch.behind === 1 ? "1 change" : `${branch.behind} changes`} since.`
      : `Up to date with ${orig}.`,
    branch.conflict ? `It conflicts with ${orig}.` : null,
  ].filter(Boolean);
  return (
    <Pop label="Session" role="dialog" animate={animate} testId="editor-session-pop" className="ed-pop-w">
      <span className="ed-t ed-mono">{session ?? "No session"}</span>
      <span data-testid="editor-session-facts">{facts.join(" ")}</span>
      <div className="ed-col">
        <Item role={undefined} cmd={c.catchUp}>
          {ship ? "Catch up with main" : "Catch up with the latest"}
        </Item>
        <Item role={undefined} cmd={c.forkSession}>
          Fork this session
        </Item>
        <Item role={undefined} cmd={c.renameSession}>
          Rename
        </Item>
        <Item role={undefined} cmd={c.sessionCards ? () => view.getState().openSheet("sessions") : undefined} testId="editor-session-all">
          All sessions…
        </Item>
        {c.listSessions && c.switchSessionTo ? (
          <SessionList />
        ) : (
          <Item role={undefined} cmd={c.switchSession}>
            Switch session
          </Item>
        )}
        {confirming ? (
          <div className="ed-confirm" role="group" aria-label={ship ? "Reset to main?" : "Start over?"}>
            <span>
              {ship ? "Reset this session to main?" : "Start this session over from the original?"} Every file this session changed goes back to how it was when
              the session started, including edits that were never recorded as a step. A copy of what is discarded is kept in .inspa/recovered, and the steps
              stay in History. Drawings on the canvas are kept.
            </span>
            <div className="ed-row">
              <Btn cmd={c.resetToMain}>Reset</Btn>
              <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" data-autofocus onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <Item role={undefined} danger keepOpen cmd={c.resetToMain ? () => setConfirming(true) : undefined} testId="editor-session-reset">
            {ship ? "Reset to main…" : "Start over from the original…"}
          </Item>
        )}
      </div>
    </Pop>
  );
}

function SessionList() {
  const c = useCommands();
  const view = useViewApi();
  const [list, setList] = useState<Awaited<ReturnType<NonNullable<typeof c.listSessions>>> | null>(null);
  return (
    <div className="ed-col" data-testid="editor-session-list">
      {list === null ? (
        <button type="button" className="ed-li" onClick={() => void c.listSessions!().then(setList, () => setList([]))}>
          Switch session
        </button>
      ) : list.length === 0 ? (
        <span className="ed-quiet">No other sessions</span>
      ) : (
        list.map((s) => (
          <button
            key={s.id}
            type="button"
            className="ed-li"
            aria-current={s.current ? "true" : undefined}
            onClick={() => {
              if (s.current) return;
              view.getState().open(null);
              c.switchSessionTo!(s.id);
            }}
          >
            <span className="ed-grow">{s.name}</span>
            <span className="ed-small">{s.steps === 1 ? "1 step" : `${s.steps} steps`}</span>
          </button>
        ))
      )}
    </div>
  );
}

/** Export ▾ (C07): one row per target the server serves, then the Cloud line (with Cloud) and the no-CMS note. */
function ExportPop({ animate }: { animate: boolean }) {
  const menu = useStore(exportMenuStore, (s) => s.menu);
  const run = useCommands().runExport;
  if (!menu) return null;
  return (
    <Pop label="Export" role="menu" animate={animate} testId="editor-export-pop" className="ed-menu" side="r">
      {menu.items.map((it) => (
        <Item key={it.target} cmd={run ? () => void exportTarget(run, it.target) : undefined} title={it.detail} testId={`editor-export-${it.target}`}>
          {it.label}
        </Item>
      ))}
      <span className="ed-sep" role="separator" />
      {menu.cloud ? (
        <span className="ed-li ed-li--static">
          <span className="ed-small">{menu.cloud}</span>
        </span>
      ) : null}
      <span className="ed-li ed-li--static" data-testid="editor-export-note">
        <span className="ed-small">{menu.note}</span>
      </span>
    </Pop>
  );
}

function SharePop({ animate }: { animate: boolean }) {
  const project = useSession((s) => s.project);
  const you = useSession((s) => s.you);
  const people = useSession((s) => s.people);
  const c = useCommands();
  const view = useViewApi();
  const frames = useDoc((d) => d.frames);
  // A draft file's Share is a link only (SY-3): no Session rules row (shareWords).
  const words = shareWords(useView((v) => v.depth === "draft"));
  const [email, setEmail] = useState("");
  // SY-8: the Cloud bundle's Share button (Private link and the like), when it is mounted (#953).
  const shareSlot = useSlot("shareButton");
  const everyone = [...(you ? [you] : []), ...people.filter((p) => !p.agent)];
  const invite = c.invite && email.includes("@") ? () => c.invite!(email) : undefined;
  return (
    <Pop label={`Share ${project ?? "this project"}`} role="dialog" animate={animate} testId="editor-share-pop" className="ed-pop-w" side="r">
      <span className="ed-t">Share {project ?? "this project"}</span>
      <div className="ed-row">
        <input
          type="email"
          className="ip-kit-input ip-kit-input--sm ed-grow"
          placeholder="Add people by email"
          aria-label="Add people by email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          data-testid="editor-share-email"
        />
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm"
          aria-disabled={!invite || undefined}
          title={c.invite ? (invite ? undefined : "Type an email first") : CLOUD}
          onClick={() => invite?.()}
        >
          Invite
        </button>
      </div>
      {everyone.length > 0 && (
        <div className="ed-col">
          {everyone.map((p, i) => (
            <span key={p.id} className="ed-li ed-li--static">
              <span className="ed-av ed-av--sm" data-person={personColor(p, i)} aria-hidden="true">
                {initials(p.name)}
              </span>
              <span className="ed-li-t">{p === you ? `${p.name} (you)` : p.name}</span>
              {p.role ? <span className="ed-li-r">{p.role}</span> : null}
            </span>
          ))}
        </div>
      )}
      <span className="ed-hr" />
      <ShareLinks />
      <span className="ed-hr" />
      <div className="ed-share-group">
        <Item
          role={null}
          cmd={() =>
            view.getState().openTool({
              kind: "crit",
              ids: toolTargets(view.getState().selection, frames),
            })
          }
          testId="editor-share-crit"
        >
          Crit deck…
        </Item>
        <Item
          role={null}
          cmd={
            c.tools?.exportImage
              ? () =>
                  view.getState().openTool({
                    kind: "export",
                    ids: toolTargets(view.getState().selection, frames),
                  })
              : undefined
          }
          testId="editor-share-export"
          title="Needs the inspa CLI"
        >
          Export as PNG…
        </Item>
      </div>
      <span className="ed-hr" />
      <div className="ed-share-group">
        {words.sessionRules && (
          <Item role={null} cmd={c.sessionRules} title={CLOUD} right={<span className="ed-cloud">Cloud</span>} testId="editor-share-rules">
            Session rules
          </Item>
        )}
        <Item role={null} cmd={c.copyPreviewUrl} testId="editor-share-copy">
          Copy local preview URL
        </Item>
        {shareSlot && (
          <Item role={null} cmd={guarded(shareSlot.run)} testId="slot-share-button">
            {shareSlot.label}
          </Item>
        )}
      </div>
    </Pop>
  );
}
