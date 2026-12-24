/** What the agent works with: the libraries it builds with the skills it follows and the MCP servers it can reach, all in one place. */
import "@inspa/kit/sheets.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { compose } from "../composer/compose.js";
import { useCommands, useSession } from "../stores.js";
import { KNOWN } from "../system/AddLibrary.js";
import type { KnownLibrary } from "../system/commands.js";
import { LibraryLogo } from "../system/LibraryLogo.js";
import { useLibrary, useLibraryApi } from "../system/libraryView.js";
import { AddServer } from "./AddServer.js";
import { AddSkill } from "./AddSkill.js";
import { createExtrasApi, type ExtrasApi, type McpServer, type Skill } from "./extrasApi.js";
import { ServerDialog } from "./ServerDetail.js";
import { SkillForm } from "./SkillForm.js";
import "./extras.css";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ExtrasPage({ api: given, onDone }: { api?: ExtrasApi; onDone: () => void }) {
  const api = useMemo(() => given ?? createExtrasApi(), [given]);
  const heading = useRef<HTMLHeadingElement>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A dialog over the page closes first.
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      e.stopPropagation();
      onDone();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onDone]);
  return (
    <div className="st-page" role="dialog" aria-label="Libraries, skills and MCP servers" data-testid="extras">
      <main>
        <h1 tabIndex={-1} ref={heading}>
          What your agent works with
        </h1>
        <p className="st-lede" role="status">
          {note ?? "The libraries it builds pages from, the skills that tell it how you like things done, and the other apps it can reach."}
        </p>
        <div className="st-two">
          <div className="ed-x-col">
            <Libraries onOpen={onDone} />
            <Servers api={api} />
          </div>
          <Skills api={api} onNote={setNote} onUse={onDone} />
        </div>
        <div className="st-go">
          <button type="button" className="st-btn st-btn--primary" onClick={onDone}>
            Go to the canvas
          </button>
        </div>
      </main>
    </div>
  );
}

function Libraries({ onOpen }: { onOpen: () => void }) {
  const { library, libraryEdits } = useCommands();
  const view = useLibraryApi();
  const adding = useLibrary((s) => s.adding);
  const project = useSession((s) => s.project);
  const cur = useSession((s) => s.cur);
  const [known, setKnown] = useState<{ libraries: KnownLibrary[]; newScreens: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => library?.libraries().then(setKnown, (e: unknown) => setFailed(said(e))), [library]);
  // Again when one was added, here or by an undo.
  useEffect(() => void (adding || read()), [read, adding, cur]);
  if (!library) return null;
  const use = (id: string | null) => {
    setBusy(true);
    setFailed(null);
    libraryEdits!
      .setNewScreens(id)
      .then(read, (e: unknown) => setFailed(said(e)))
      .finally(() => setBusy(false));
  };
  const row = (id: string | null, name: string, line: string) => {
    const on = known?.newScreens === id;
    return (
      <div className="st-agent" key={id ?? "own"} data-testid={`extras-library-${id ?? "own"}`}>
        {id ? <LibraryLogo id={id} size={22} /> : <i className="ed-x-own" aria-hidden="true" />}
        <div>
          <b>{name}</b>
          <br />
          <span className="st-muted">{line}</span>
        </div>
        {on ? (
          <span className="st-ok">For new screens</span>
        ) : known && libraryEdits ? (
          <button type="button" className="st-btn st-btn--sm" disabled={busy} onClick={() => use(id)} aria-label={`Use ${name} for new screens`}>
            Use for new screens
          </button>
        ) : null}
      </div>
    );
  };
  return (
    <section aria-busy={!known}>
      <h2 className="st-h3">Libraries</h2>
      {row(null, project ? `${project}'s own` : "Your own", "The components and styles in your code")}
      {known?.libraries.filter((l) => l.inUse).map((l) => row(l.id, l.name, KNOWN[l.id] ?? l.packages.join(", ")))}
      {failed && (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      )}
      <div className="st-line st-foot ed-x-foot">
        {libraryEdits && (
          <button type="button" className="st-btn" onClick={() => view.setState({ adding: true })}>
            Add a library
          </button>
        )}
        <button
          type="button"
          className="st-btn st-btn--ghost"
          onClick={() => {
            onOpen();
            view.getState().go({ at: "everything" });
          }}
        >
          See your components
        </button>
      </div>
    </section>
  );
}

/** What a row says about a server. */
function serverLine(s: McpServer): string {
  if (s.state === "sign-in") return "Sign in to use it";
  if (s.state === "problem") return s.problem!;
  const n = s.may === "all" ? s.tools.length : s.tools.filter((t) => t.reads).length;
  if (!n) return "The chat can't use it yet";
  return `${n} ${n === 1 ? "tool" : "tools"}, ${s.may === "all" ? "may change things" : "only reads"}`;
}

function Servers({ api }: { api: ExtrasApi }) {
  const canEdit = !!useCommands().libraryEdits;
  const [list, setList] = useState<McpServer[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const read = useCallback(() => void api.servers().then(setList, (e: unknown) => setFailed(said(e))), [api]);
  useEffect(read, [read]);
  const opened = list?.find((s) => s.id === open);
  const close = () => setOpen(null);
  return (
    <section aria-busy={!list} data-testid="extras-servers">
      <h2 className="st-h3">MCP servers</h2>
      {list?.map((s) => (
        <div className="st-agent" key={s.id}>
          <div>
            <b>{s.name}</b>
            <br />
            <span className={s.state === "problem" ? "st-bad" : "st-muted"}>{serverLine(s)}</span>
          </div>
          {canEdit && (
            <button type="button" className="st-btn st-btn--sm" onClick={() => setOpen(s.id)} aria-label={`Open ${s.name}`}>
              Open
            </button>
          )}
        </div>
      ))}
      {list?.length === 0 && <p className="st-muted st-foot ed-x-none">None yet. An MCP server lets the chat reach another app, like Notion or Linear.</p>}
      {failed && (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      )}
      {canEdit && (
        <div className="st-line st-foot ed-x-foot">
          <button type="button" className="st-btn" onClick={() => setOpen("+")} data-testid="extras-add-server">
            Add an MCP server
          </button>
        </div>
      )}
      {!!list?.length && <p className="st-muted st-small ed-x-hint">Used by Claude Code and Codex in the chat, in all your projects.</p>}
      {open === "+" ? (
        <AddServer api={api} have={list ?? []} onClose={close} onAdded={read} />
      ) : opened ? (
        <ServerDialog
          api={api}
          server={opened}
          onServer={(now) => setList((all) => all!.map((s) => (s.id === now.id ? now : s)))}
          onClose={close}
          onRemoved={() => {
            close();
            read();
          }}
        />
      ) : null}
    </section>
  );
}

function Skills({ api, onNote, onUse }: { api: ExtrasApi; onNote: (note: string) => void; onUse: () => void }) {
  // What writes is offered only to someone who can edit.
  const canEdit = !!useCommands().libraryEdits;
  const cur = useSession((s) => s.cur);
  const [list, setList] = useState<Skill[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<Skill | "find" | "write" | null>(null);
  const read = useCallback(() => void api.skills().then(setList, (e: unknown) => setFailed(said(e))), [api]);
  useEffect(read, [read, cur]);
  const close = () => setOpen(null);
  return (
    <section aria-busy={!list} data-testid="extras-skills">
      <h2 className="st-h3">Skills</h2>
      {list?.map((s) => (
        <div className="st-agent" key={s.dir}>
          <div>
            <b>{s.name}</b>
            <br />
            <span className="st-muted ed-x-two">{s.description || "No description"}</span>
          </div>
          {canEdit && (
            <span className="st-line">
              <button type="button" className="st-btn st-btn--sm" onClick={() => setOpen(s)} aria-label={`Open ${s.name}`}>
                Open
              </button>
              <button
                type="button"
                className="st-btn st-btn--sm"
                onClick={() => {
                  onUse();
                  compose({ skill: s.name });
                }}
                aria-label={`Use ${s.name} in the chat`}
              >
                Use
              </button>
            </span>
          )}
        </div>
      ))}
      {list?.length === 0 && (
        <p className="st-muted st-foot ed-x-none">
          No skills yet. A skill is a page of instructions your agent follows, like how your brand writes or how a form should behave.
        </p>
      )}
      {failed && (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      )}
      {canEdit && (
        <div className="st-line st-foot ed-x-foot">
          <button type="button" className="st-btn" onClick={() => setOpen("find")} data-testid="extras-find-skill">
            Find a skill
          </button>
          <button type="button" className="st-btn" onClick={() => setOpen("write")} data-testid="extras-write-skill">
            Write your own
          </button>
        </div>
      )}
      {!!list?.length && <p className="st-muted st-small ed-x-hint">You can also type / in the message box to use one.</p>}
      {open === "find" ? (
        <AddSkill api={api} have={list ?? []} onClose={close} onAdded={read} />
      ) : open ? (
        <SkillForm
          api={api}
          {...(open === "write" ? {} : { skill: open })}
          onClose={close}
          onChanged={(message) => {
            onNote(message);
            read();
          }}
        />
      ) : null}
    </section>
  );
}
