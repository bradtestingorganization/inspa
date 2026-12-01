/**
 * What each island opens (master doc › E07 Islands), one at a time, as kit floating panels (`.e-panel`) under the
 * islands:
 *
 * - **inspa menu** (the mark, SH-8): Home, Connections, Settings, Keyboard shortcuts, What's new, Send feedback, the
 *   classic editor while the new one is behind its switch, Quit.
 * - **Project** (the name, SH-9): the client it runs under, if any (#278), the project's facts (Pro), then Switch to
 *   and Open a folder.
 * - **App status** (SH-10): the dev server, Start when stopped, Restart and Open in terminal (a repo file with "I ship code").
 * - **Session** (the chip, SH-11): where it started, steps, ready, behind main; Catch up, Fork, Rename, Switch, and
 *   Reset to main, which asks first.
 * - **Share** (SH-16), under the people island: people by email, the Live, Snapshot and Private links (FR-17,
 *   share/ShareLinks.tsx), session rules, the local preview URL.
 *
 * A command the host doesn't have yet stays in place, `aria-disabled`, with a tooltip that says so.
 *
 * Motion (docs/polish.md, "Menus, popovers"): it comes in from the island's side (the kit's `[data-starting-style]`
 * pose, 140 ms ease-out); a second popover while one is open swaps with no animation. Escape and a press anywhere
 * outside close it at once; Escape gives focus back to the button that opened it.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Popover } from "./surfaces/Popover.js";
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
  project: "editor-project",
  status: "editor-app-state",
  session: "editor-session",
  share: "editor-share",
  export: "editor-export",
  zoom: "editor-zoom-pct",
};

/** The tooltip on a command the host doesn't have yet. */
const NOT_YET = "Not wired in this editor yet (#312)";
const CLOUD = "Needs inspa Cloud";

export function Popovers() {
  const popover = useView((s) => s.popover);
  /** The popover open before this one: a swap shows the new one in place, with no animation. */
  const last = useRef<PopoverName | null>(null);
  const swapped = popover !== null && last.current !== null && last.current !== popover;
  useEffect(() => {
    last.current = popover;
  }, [popover]);

  const animate = !swapped;
  switch (popover) {
    case "menu":
      return <MainMenu animate={animate} />;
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
  const popover = useView((s) => s.popover);
  const view = useViewApi();
  const anchor = useCallback(() => (popover ? document.querySelector<HTMLElement>(`[data-testid="${TRIGGER[popover]}"]`) : null), [popover]);
  const onClose = useCallback(() => view.getState().open(null), [view]);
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
}: {
  cmd: (() => void) | undefined;
  children: ReactNode;
  kbd?: string;
  right?: ReactNode;
  role?: "menuitem" | undefined;
  testId?: string;
  danger?: boolean;
  title?: string;
  keepOpen?: boolean;
}) {
  const view = useViewApi();
  return (
    <button
      type="button"
      role={role}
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
      <span className="ed-li-t">{children}</span>
      {kbd ? <span className="ed-kbd">{kbd}</span> : null}
      {right ? <span className="ed-li-r">{right}</span> : null}
    </button>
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
          role={undefined}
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
          role={undefined}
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
          <Item role={undefined} cmd={c.sessionRules} title={CLOUD} right={<span className="ed-cloud">Cloud</span>} testId="editor-share-rules">
            Session rules
          </Item>
        )}
        <Item role={undefined} cmd={c.copyPreviewUrl} testId="editor-share-copy">
          Copy local preview URL
        </Item>
        {shareSlot && (
          <Item role={undefined} cmd={guarded(shareSlot.run)} testId="slot-share-button">
            {shareSlot.label}
          </Item>
        )}
      </div>
    </Pop>
  );
}
