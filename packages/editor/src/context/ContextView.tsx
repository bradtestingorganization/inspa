/**
 * What is saved for the agent to know, and adding to it: in the editor's left panel, and on Home for each project. A
 * piece can be kept in Inspa Cloud too; nothing goes there unless it is picked here.
 */
import { type ContextCloud, MAX_CONTEXT_MEDIA_MB } from "@inspa/protocol";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { openOutside } from "../openOutside.js";
import { Segments } from "../settings/Dialog.js";
import { confirm } from "../surfaces/Confirm.js";
import { RowMenu, type RowMenuItem } from "../surfaces/RowMenu.js";
import {
  readContext,
  said,
  savedWords,
  saveFiles,
  type CloudChange,
  type ContextCommands,
  type ContextItem,
  type ContextList,
  type ContextPlace,
} from "./context.js";
import "./context.css";

const SIGN_IN_MS = 1500;
const MB = 1024 * 1024;
const KIND: Record<ContextItem["kind"], string> = {
  link: "Link",
  transcript: "Call transcript",
  doc: "Text",
  chat: "Chat with Inspa",
  picture: "Picture",
  video: "Video",
  audio: "Recording",
  file: "File",
};

const sizeText = (n: number) => (n < MB ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round((n / MB) * 10) / 10} MB`);

/** "Link · figma.com", "PDF · 1.2 MB". */
export function aboutItem(i: Pick<ContextItem, "kind" | "name" | "size" | "url">): string {
  if (i.url) return `Link · ${new URL(i.url).hostname.replace(/^www\./, "")}`;
  const ext = i.kind === "file" ? /\.([a-z0-9]+)$/i.exec(i.name)?.[1]?.toUpperCase() : undefined;
  return `${ext ?? KIND[i.kind]} · ${sizeText(i.size)}`;
}

/** Whether it can be shown here, or opened. */
const opens = (i: ContextItem) => i.kind !== "file";
export const canEdit = (i: ContextItem) => i.in !== "code" && (i.kind === "doc" || i.kind === "transcript");

type CloudItem = ContextCloud["items"][number];
const IN_CLOUD: Record<CloudItem["here"], string> = {
  same: "in Inspa Cloud",
  newer: "older copy in Inspa Cloud",
  older: "newer copy in Inspa Cloud",
  missing: "",
};

export interface ContextViewProps {
  cmd: ContextCommands;
  list: ContextList;
  /** What the open design is called. */
  design?: string | undefined;
  /** Shows a piece, to read or to change. */
  onOpen: (item: ContextItem, edit: boolean) => void;
  /** Names a piece in the next message. Not on Home, which has no chat. */
  onMention?: (item: ContextItem) => void;
  /** Says what was done. */
  tell: (text: string) => void;
}

export function ContextView({ cmd, list: { items, design, loaded, failed }, design: name, onOpen, onMention, tell }: ContextViewProps) {
  const [picked, setPicked] = useState<ContextPlace>("design");
  const place = design ? picked : "project";
  const [adding, setAdding] = useState<"link" | "text" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const cloud = useContextCloud(cmd, tell);

  const add = async (words: string, work: () => Promise<{ saved: ContextItem[]; failed: string | null }>) => {
    setBusy(words);
    setError(null);
    const { saved, failed } = await work();
    setBusy(null);
    if (saved.length) tell(savedWords(saved));
    if (failed) setError(failed);
    else setAdding(null);
  };
  const addFiles = (files: readonly File[]) =>
    files.length > 0 &&
    void add(files.length > 1 ? `Saving ${files.length} files…` : `Saving ${files[0]!.name}…`, () =>
      saveFiles(cmd, files, place, (file, part) => setBusy(`Saving ${file}… ${Math.round(part * 100)}%`)),
    );
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const word = (key: string) => String(f.get(key) ?? "");
    void add(adding === "link" ? "Reading the page…" : "Saving…", async () => {
      try {
        const one = await cmd.add(
          adding === "link" ? { kind: "link", in: place, url: word("url") } : { kind: "text", in: place, name: word("name"), content: word("text") },
        );
        await readContext(cmd);
        return { saved: [one], failed: null };
      } catch (err) {
        return { saved: [], failed: said(err) };
      }
    });
  };

  const change = (work: Promise<unknown>, done: string) =>
    work.then(
      async () => {
        tell(done);
        await Promise.all([readContext(cmd), cloud.read()]);
      },
      (e: unknown) => {
        setError(said(e));
        return readContext(cmd);
      },
    );
  const open = (i: ContextItem) => (i.url ? void openOutside(i.url) : onOpen(i, false));
  const kept = new Map(cloud.state?.items.map((i) => [i.name, i]));
  const copyOf = (i: ContextItem) => (i.in === "project" ? kept.get(i.name) : undefined);
  const actions = (i: ContextItem): RowMenuItem[] => {
    const copy = copyOf(i);
    const row = (id: string, label: string, run: RowMenuItem["run"], danger = false): RowMenuItem => ({ id, label, run, ...(danger ? { danger } : {}) });
    return [
      ...(opens(i) ? [row("open", i.url ? "Open the page" : "Open", () => open(i))] : []),
      ...(canEdit(i) ? [row("edit", "Edit", () => onOpen(i, true))] : []),
      ...(onMention ? [row("mention", "Mention in chat", () => onMention(i))] : []),
      ...(i.in === "design"
        ? [row("move", "Use in the whole project", () => void change(cmd.move(i, "project"), `${i.title} is for the whole project now`))]
        : design && i.in === "project"
          ? [row("move", "Use in this design only", () => void change(cmd.move(i, "design"), `${i.title} is only for this design now`))]
          : []),
      ...(i.in !== "project"
        ? []
        : !copy
          ? [row("keep", "Keep in Inspa Cloud", () => cloud.act("keep", i))]
          : [
              ...(copy.here === "newer" ? [row("keep", "Update the copy in Inspa Cloud", () => cloud.act("keep", i))] : []),
              ...(copy.here === "older" ? [row("bring", "Get the newer copy from Inspa Cloud", () => cloud.act("bring", i))] : []),
              row("take-out", "Take out of Inspa Cloud", () => cloud.act("take-out", i)),
            ]),
      ...(i.in !== "code"
        ? [
            row(
              "remove",
              "Remove",
              (opener) =>
                void confirm({
                  title: `Remove ${i.title}?`,
                  body: copy
                    ? "Your agent stops reading it and this copy is deleted. The one in Inspa Cloud stays until you take it out there."
                    : "Your agent stops reading it. This copy is deleted, and what was built with it stays.",
                  action: "Remove",
                  danger: true,
                  opener,
                }).then((ok) => void (ok && change(cmd.remove(i), `Removed ${i.title}`))),
              true,
            ),
          ]
        : []),
    ];
  };
  const group = (title: string, where: ContextItem["in"][]) => {
    const own = items.filter((i) => where.includes(i.in));
    if (!own.length) return null;
    return (
      <section>
        <h3>{title}</h3>
        <ul>
          {own.map((i) => {
            const copy = copyOf(i);
            const about = [aboutItem(i), i.in === "code" ? "comes with the code" : copy ? IN_CLOUD[copy.here] : ""].filter(Boolean).join(" · ");
            return (
              <li key={`${i.in}/${i.name}`} data-testid="context-item" data-in={i.in} data-cloud={copy?.here}>
                <button type="button" className="cx-row" disabled={!opens(i)} onClick={() => open(i)}>
                  <span className="cx-pic">{i.kind === "picture" ? <img src={cmd.fileUrl(i)} alt="" loading="lazy" /> : <Glyph kind={i.kind} />}</span>
                  <span className="cx-words">
                    <b title={i.title}>{i.title}</b>
                    <span>{cloud.busy === i.name ? "Sending to Inspa Cloud…" : about}</span>
                    {i.note ? <span className="cx-warn">{i.note}</span> : null}
                  </span>
                </button>
                <RowMenu label={`More for ${i.title}`} items={actions(i)} testId="context-more" className="ed-more--quiet" />
              </li>
            );
          })}
        </ul>
      </section>
    );
  };
  const away = cloud.state?.items.filter((i) => i.here === "missing") ?? [];
  const drop = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOver(true);
    },
    onDragEnter: (e: React.DragEvent) => e.stopPropagation(),
    onDragLeave: (e: React.DragEvent) => {
      e.stopPropagation();
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOver(false);
      addFiles([...e.dataTransfer.files]);
    },
  };
  const nothing = loaded && !items.length && !away.length;

  return (
    <div className="cx" data-testid="context" data-over={over ? "" : undefined} {...drop}>
      <div className="cx-add">
        <button
          type="button"
          className="st-btn"
          disabled={!!busy}
          title={`Pictures, videos, PDFs, transcripts, up to ${MAX_CONTEXT_MEDIA_MB} MB`}
          onClick={() => picker.current?.click()}
        >
          Add files
        </button>
        <button
          type="button"
          className="st-btn"
          disabled={!!busy}
          aria-expanded={adding === "link"}
          onClick={() => setAdding(adding === "link" ? null : "link")}
        >
          Add a link
        </button>
        <button
          type="button"
          className="st-btn"
          disabled={!!busy}
          aria-expanded={adding === "text"}
          onClick={() => setAdding(adding === "text" ? null : "text")}
        >
          Write a note
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-label="Files to save as context"
          data-testid="context-files"
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>
      {design && (
        <Segments
          label="Save it for"
          value={place}
          onChange={setPicked}
          choices={[
            { id: "design", label: "For this design" },
            { id: "project", label: "For the whole project" },
          ]}
        />
      )}
      {adding && (
        <form
          className="cx-form"
          onSubmit={submit}
          key={adding}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            setAdding(null);
          }}
        >
          {adding === "link" ? (
            <label className="st-lab">
              Web address
              {/* biome-ignore lint/a11y/noAutofocus: its button was just pressed */}
              <input className="st-in" name="url" required autoFocus autoComplete="off" placeholder="https://" />
            </label>
          ) : (
            <NoteFields />
          )}
          <div className="cx-end">
            <button type="button" className="st-btn st-btn--ghost" onClick={() => setAdding(null)}>
              Cancel
            </button>
            <button type="submit" className="st-btn st-btn--primary" disabled={!!busy}>
              Save
            </button>
          </div>
        </form>
      )}
      {busy && (
        <p className="cx-note" role="status">
          {busy}
        </p>
      )}
      {(error ?? failed) && (
        <p className="cx-note st-bad" role="alert">
          {error ?? failed}
        </p>
      )}
      <CloudAsk cloud={cloud} />
      {group(name ? `Only in ${name}` : "Only in this design", ["design"])}
      {group("In the whole project", ["project", "code"])}
      {away.length ? (
        <section>
          <h3>Only in Inspa Cloud</h3>
          <ul>
            {away.map((i) => (
              <li key={i.name} data-testid="context-away">
                <span className="cx-row">
                  <span className="cx-pic">
                    <Glyph kind={i.kind} />
                  </span>
                  <span className="cx-words">
                    <b title={i.title}>{i.title}</b>
                    <span>{cloud.busy === i.name ? "Getting it…" : aboutItem(i)}</span>
                  </span>
                </span>
                <RowMenu
                  label={`More for ${i.title}`}
                  testId="context-more"
                  className="ed-more--quiet"
                  items={[
                    { id: "bring", label: "Bring to this computer", run: () => cloud.act("bring", i) },
                    { id: "take-out", label: "Delete from Inspa Cloud", danger: true, run: () => cloud.act("take-out", i) },
                  ]}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {nothing && !adding && (
        <div className="cx-none">
          <b>Nothing saved yet</b>
          <p>Add the call where this was agreed, a page you like the look of, a screen recording or the brief. You can also drop files here.</p>
        </div>
      )}
      <footer className="cx-foot">
        {cloud.state?.account && cloud.state.limits && cloud.state.items.length ? (
          <label data-testid="context-cloud-room">
            {`${sizeText(cloud.state.used)} of ${cloud.state.limits.project / MB} MB in Inspa Cloud`}
            <meter max={cloud.state.limits.project} value={cloud.state.used} />
          </label>
        ) : null}
        <p>
          Your agent reads what it needs from it. It is kept on this computer, never in your code, a pull request or a shared link.
          {items.some((i) => i.in === "project") ? " Inspa Cloud gets only what you pick from a row's menu." : ""}
        </p>
      </footer>
    </div>
  );
}

function NoteFields({ name = "", text = "" }: { name?: string; text?: string }) {
  return (
    <>
      <label className="st-lab">
        Name
        {/* biome-ignore lint/a11y/noAutofocus: its button was just pressed */}
        <input className="st-in" name="name" maxLength={80} autoFocus={!text} autoComplete="off" defaultValue={name} placeholder="Kickoff call with Ana" />
      </label>
      <label className="st-lab">
        Text
        {/* biome-ignore lint/a11y/noAutofocus: its button was just pressed */}
        <textarea
          className="st-in cx-text"
          name="text"
          aria-label="Text"
          required
          autoFocus={!!text}
          defaultValue={text}
          placeholder="Notes, a call transcript or a brief"
        />
      </label>
    </>
  );
}

interface Cloud {
  state: ContextCloud | null;
  /** The piece on its way there or back. */
  busy: string | null;
  error: string | null;
  /** What waits for a sign-in. */
  wants: Pick<ContextItem, "name" | "title"> | null;
  read: () => Promise<void>;
  act: (what: "keep" | "bring" | "take-out", item: Pick<ContextItem, "name" | "title">) => void;
  signIn: () => void;
  cancel: () => void;
}

const DONE = {
  keep: (t: string) => `${t} is in Inspa Cloud too. Only you can see it there.`,
  bring: (t: string) => `${t} is on this computer now`,
  "take-out": (t: string) => `${t} is no longer in Inspa Cloud`,
};

function useContextCloud(cmd: ContextCommands, tell: (text: string) => void): Cloud {
  const [state, setState] = useState<ContextCloud | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wants, setWants] = useState<Cloud["wants"]>(null);
  // Not reached: the list is still what is on this computer.
  const read = () => cmd.cloud().then(setState, () => {});
  const send = async (change: CloudChange): Promise<ContextCloud | null> => {
    setError(null);
    try {
      const next = await cmd.changeCloud(change);
      setState(next);
      return next;
    } catch (e) {
      setError(said(e));
      return null;
    }
  };
  const go = async (what: "keep" | "bring" | "take-out", { name, title }: Pick<ContextItem, "name" | "title">) => {
    setBusy(name);
    const done = await send({ do: what, name });
    setBusy(null);
    if (!done) return;
    tell(DONE[what](title));
    if (what === "bring") await readContext(cmd);
  };
  const waiting = !!state?.waiting;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read is about cmd alone
  useEffect(() => {
    void read();
    if (!waiting) return;
    const timer = setInterval(() => void read(), SIGN_IN_MS);
    return () => clearInterval(timer);
  }, [cmd, waiting]);
  // Signed in: what was asked for goes on by itself.
  const signedIn = !!state?.account;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the sign-in went through
  useEffect(() => {
    if (!signedIn || !wants) return;
    setWants(null);
    void go("keep", wants);
  }, [signedIn, wants]);
  return {
    state,
    busy,
    error,
    wants,
    read,
    act: (what, item) => {
      setError(null);
      if (what === "keep" && !signedIn) setWants(item);
      else void go(what, item);
    },
    signIn: () => void send({ do: "sign-in" }).then((next) => next?.waiting && openOutside(next.waiting.url)),
    cancel: () => {
      setWants(null);
      setError(null);
      if (waiting) void send({ do: "cancel" });
    },
  };
}

/** Signing in when a piece is to be kept there, and what went wrong. */
function CloudAsk({ cloud: { state, error, wants, signIn, cancel } }: { cloud: Cloud }) {
  const problem = error ?? state?.problem;
  if (!wants)
    return problem ? (
      <p className="cx-note st-bad" role="alert">
        {problem}
      </p>
    ) : null;
  return (
    <div className="cx-form" data-testid="context-sign-in">
      <p>
        {state?.waiting ? (
          "Say yes on the page that opened in your browser. This then goes on by itself."
        ) : (
          <>
            <b>Sign in to keep {wants.title} in Inspa Cloud.</b> A copy goes to your own account, so you have it on your other computers. Only you can see it,
            and it is on none of your links.
          </>
        )}
      </p>
      {problem ? (
        <p className="st-bad" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="cx-end">
        <button type="button" className="st-btn st-btn--ghost" onClick={cancel}>
          Cancel
        </button>
        {state?.waiting ? (
          <a className="st-btn" href={state.waiting.url} target="_blank" rel="noreferrer">
            Open the page again
          </a>
        ) : (
          <button type="button" className="st-btn st-btn--primary" onClick={signIn}>
            Sign in
          </button>
        )}
      </div>
    </div>
  );
}

/** A saved chat without the title and the mark its file starts with. */
const chatWords = (text: string) => text.replace(/^# .*\s*(<!--.*-->\s*)?/, "");
const UNREADABLE = "This couldn't be read. It may have been removed.";

/** One piece, whole: to read, look at or play, and a note or a transcript to change. In a dialog, with its heading and buttons. */
export function ContextPiece({
  cmd,
  item,
  editing,
  onEdit,
  onSaved,
  onClose,
  close,
  children,
}: {
  cmd: ContextCommands;
  item: ContextItem;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onSaved: (item: ContextItem) => void;
  onClose: () => void;
  /** The word on the button that leaves it. */
  close: string;
  /** More to do with it. */
  children?: ReactNode;
}) {
  const url = cmd.fileUrl(item);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seen = item.kind === "picture" || item.kind === "video" || item.kind === "audio";
  useEffect(() => {
    if (seen) return;
    let live = true;
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error())))
      .then(
        (t) => live && setText(t),
        () => live && setError(UNREADABLE),
      );
    return () => {
      live = false;
    };
  }, [seen, url]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const saved = await cmd.add({
        kind: "text",
        in: item.in as ContextPlace,
        name: String(f.get("name")),
        content: String(f.get("text")),
        replace: item.name,
      });
      await readContext(cmd);
      onSaved(saved);
    } catch (err) {
      setError(said(err));
    }
    setBusy(false);
  };
  const head = (
    <div>
      <h2>{item.title}</h2>
      <p className="st-muted st-small">{aboutItem(item)}</p>
    </div>
  );
  const problem = error ? (
    <p className="st-bad" role="alert">
      {error}
    </p>
  ) : null;
  if (editing && text !== null)
    return (
      <form className="cx-piece" onSubmit={(e) => void submit(e)} data-testid="context-edit">
        {head}
        <NoteFields name={item.title} text={text} />
        {problem}
        <div className="cx-end">
          <button type="button" className="st-btn st-btn--ghost" onClick={() => onEdit(false)}>
            Cancel
          </button>
          <button type="submit" className="st-btn st-btn--primary" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    );
  return (
    <div className="cx-piece" data-testid="context-piece">
      {head}
      {item.note ? <p className="cx-warn">{item.note}</p> : null}
      {item.kind === "picture" ? (
        <img className="cx-big" src={url} alt={item.title} />
      ) : item.kind === "video" ? (
        // biome-ignore lint/a11y/useMediaCaption: a recording somebody saved, there are no captions to show
        <video className="cx-big" src={url} controls />
      ) : item.kind === "audio" ? (
        // biome-ignore lint/a11y/useMediaCaption: a recording somebody saved, there are no captions to show
        <audio src={url} controls />
      ) : error ? null : (
        <pre className="cx-read" tabIndex={0}>
          {text === null ? "Opening…" : item.kind === "chat" ? chatWords(text) : text}
        </pre>
      )}
      {problem}
      <div className="cx-end">
        {canEdit(item) && text !== null ? (
          <button type="button" className="st-btn" onClick={() => onEdit(true)}>
            Edit
          </button>
        ) : null}
        {children}
        <button type="button" className="st-btn st-btn--primary" onClick={onClose}>
          {close}
        </button>
      </div>
    </div>
  );
}

const PATHS: Record<Exclude<ContextItem["kind"], "picture">, ReactNode> = {
  link: <path d="M6.750 9.250l2.500-2.500M7.250 4.750l1-1a2.830 2.830 0 0 1 4 4l-1 1M8.750 11.250l-1 1a2.830 2.830 0 0 1-4-4l1-1" />,
  transcript: <path d="M3 6.500v3M5.500 4.500v7M8 3v10M10.500 5.500v5M13 7v2" />,
  audio: <path d="M3 6.500v3M5.500 4.500v7M8 3v10M10.500 5.500v5M13 7v2" />,
  chat: <path d="M3 4.500A1.500 1.500 0 0 1 4.500 3h7A1.500 1.500 0 0 1 13 4.500v5a1.500 1.500 0 0 1-1.500 1.500H7l-3 2.500V11A1 1 0 0 1 3 10z" />,
  doc: <path d="M3.500 4.500h9M3.500 8h9M3.500 11.500h5" />,
  video: <path d="M3.500 3.500h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM6.750 6v4l3.250-2z" />,
  file: <path d="M4.500 2.500h4.500l3 3v8h-7.500zM9 2.500v3h3" />,
};

function Glyph({ kind }: { kind: ContextItem["kind"] }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "picture" ? (
        <path d="M3.500 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM2.500 11l3-3 2.500 2.500 2-2 3.500 3.500M10.500 6v.01" />
      ) : (
        PATHS[kind]
      )}
    </svg>
  );
}
