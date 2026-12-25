/** Context: what the agent should know while it builds. What is saved with this design and with the whole project, and adding to it. */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Seg } from "../designs/Seg.js";
import { openOutside } from "../openOutside.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useSession } from "../stores.js";
import { confirm } from "../surfaces/Confirm.js";
import { RowMenu, type RowMenuItem } from "../surfaces/RowMenu.js";
import { toast } from "../surfaces/toasts.js";
import { readContext, said, savedWords, saveFiles, useContextList, type ContextCommands, type ContextItem, type ContextPlace } from "./context.js";
import "../designs/designs.css";
import "./context.css";

const KIND: Record<ContextItem["kind"], string> = {
  link: "Link",
  transcript: "Call transcript",
  doc: "Text",
  chat: "Chat with Inspa",
  picture: "Picture",
  file: "File",
};

const sizeText = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** "Link · figma.com", "PDF · 1.2 MB". */
export function aboutItem(i: ContextItem): string {
  if (i.note) return i.note;
  if (i.url) return `Link · ${new URL(i.url).hostname.replace(/^www\./, "")}`;
  const ext = i.kind === "file" ? /\.([a-z0-9]+)$/i.exec(i.name)?.[1]?.toUpperCase() : undefined;
  return `${ext ?? KIND[i.kind]} · ${sizeText(i.size)}`;
}

/** Whether it can be shown here, or opened. */
const opens = (i: ContextItem) => i.kind !== "file";

export function ContextSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const { context } = useCommands();
  return context ? <Saved cmd={context} onClose={onClose} closing={closing} /> : null;
}

function Saved({ cmd, onClose, closing }: { cmd: ContextCommands; onClose: () => void; closing: boolean }) {
  const { items, design, loaded, failed } = useContextList();
  const name = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open)?.name);
  const [picked, setPicked] = useState<ContextPlace>("design");
  const place = design ? picked : "project";
  const [adding, setAdding] = useState<"link" | "text" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<ContextItem | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const add = async (work: () => Promise<{ saved: ContextItem[]; failed: string | null }>) => {
    setBusy(true);
    setError(null);
    const { saved, failed } = await work();
    setBusy(false);
    if (saved.length) toast(savedWords(saved));
    if (failed) setError(failed);
    else setAdding(null);
  };
  const addFiles = (files: readonly File[]) => files.length > 0 && void add(() => saveFiles(cmd, files, place));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const word = (key: string) => String(f.get(key) ?? "");
    void add(async () => {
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
      () => {
        toast(done);
        return readContext(cmd);
      },
      (e: unknown) => {
        toast(said(e));
        return readContext(cmd);
      },
    );
  const open = (i: ContextItem) => (i.url ? void openOutside(i.url) : setShown(i));
  const actions = (i: ContextItem): RowMenuItem[] => [
    ...(opens(i) ? [{ id: "open", label: i.url ? "Open the page" : "Open", run: () => open(i) }] : []),
    ...(i.in === "design"
      ? [{ id: "move", label: "Use in the whole project", run: () => void change(cmd.move(i, "project"), `${i.title} is for the whole project now`) }]
      : design && i.in === "project"
        ? [{ id: "move", label: "Use in this design only", run: () => void change(cmd.move(i, "design"), `${i.title} is only for this design now`) }]
        : []),
    ...(i.in !== "code"
      ? [
          {
            id: "remove",
            label: "Remove",
            danger: true,
            run: (opener: HTMLElement | null) =>
              void confirm({
                title: `Remove ${i.title}?`,
                body: "Your agent stops reading it. This copy is deleted, and what was built with it stays.",
                action: "Remove",
                danger: true,
                opener,
              }).then((ok) => void (ok && change(cmd.remove(i), `Removed ${i.title}`))),
          },
        ]
      : []),
  ];
  const group = (title: string, where: ContextItem["in"][]) => {
    const own = items.filter((i) => where.includes(i.in));
    if (!own.length) return null;
    return (
      <section>
        <h3>{title}</h3>
        <ul>
          {own.map((i) => (
            <li key={`${i.in}/${i.name}`} data-testid="context-item" data-in={i.in}>
              <button type="button" className="cx-row" disabled={!opens(i)} onClick={() => open(i)}>
                <span className="cx-pic">{i.kind === "picture" ? <img src={cmd.fileUrl(i)} alt="" loading="lazy" /> : <Glyph kind={i.kind} />}</span>
                <span className="ds-text">
                  <b>{i.title}</b>
                  <span className="ds-sub">
                    <span className="ds-line">{i.in === "code" ? `${aboutItem(i)} · comes with the code` : aboutItem(i)}</span>
                  </span>
                </span>
              </button>
              <RowMenu label={`More for ${i.title}`} items={actions(i)} testId="context-more" className="ed-more--quiet" />
            </li>
          ))}
        </ul>
      </section>
    );
  };
  const takesFiles = {
    onDragEnter: (e: React.DragEvent) => e.stopPropagation(),
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
    },
    onDragLeave: (e: React.DragEvent) => e.stopPropagation(),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      addFiles([...e.dataTransfer.files]);
    },
  };

  return (
    <Sheet
      size="md"
      title={shown ? shown.title : "Context"}
      subtitle={shown ? aboutItem(shown) : "What your agent should know while it builds: calls, references, briefs."}
      onClose={onClose}
      onEscape={() => {
        if (!shown && !adding) return false;
        setShown(null);
        setAdding(null);
        return true;
      }}
      closing={closing}
      testId="context"
      footer={
        shown ? (
          <button type="button" className="ip-kit-btn" onClick={() => setShown(null)}>
            Back
          </button>
        ) : (
          <span className="ds-note">
            Kept on this computer. It never goes into your code, a pull request or a shared link. Your agent reads what it needs from it.
          </span>
        )
      }
    >
      {shown ? (
        <Shown key={shown.name} item={shown} url={cmd.fileUrl(shown)} />
      ) : (
        <div className="cx" {...takesFiles}>
          <div className="cx-add">
            <button type="button" className="ip-kit-btn" disabled={busy} onClick={() => picker.current?.click()}>
              Add files
            </button>
            <button
              type="button"
              className="ip-kit-btn"
              disabled={busy}
              aria-expanded={adding === "link"}
              onClick={() => setAdding(adding === "link" ? null : "link")}
            >
              Add a link
            </button>
            <button
              type="button"
              className="ip-kit-btn"
              disabled={busy}
              aria-expanded={adding === "text"}
              onClick={() => setAdding(adding === "text" ? null : "text")}
            >
              Paste text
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
            {design && (
              <Seg
                label="Save it for"
                value={place}
                onPick={setPicked}
                options={[
                  ["design", "This design"],
                  ["project", "Whole project"],
                ]}
              />
            )}
          </div>
          {adding && (
            <form className="ds-form" onSubmit={submit} key={adding}>
              {adding === "link" ? (
                <label className="ds-lab">
                  Web address
                  <input className="ds-in" name="url" required autoFocus autoComplete="off" placeholder="https://" />
                </label>
              ) : (
                <>
                  <label className="ds-lab">
                    Name
                    <input className="ds-in" name="name" maxLength={80} autoFocus autoComplete="off" placeholder="Kickoff call with Ana" />
                  </label>
                  <label className="ds-lab">
                    Text
                    <textarea className="ds-in cx-text" name="text" required placeholder="Paste a call transcript, a brief or notes" />
                  </label>
                </>
              )}
              <div className="cx-end">
                <button type="button" className="ip-kit-btn" onClick={() => setAdding(null)}>
                  Cancel
                </button>
                <button type="submit" className="ip-kit-btn ip-kit-btn--primary" disabled={busy}>
                  {busy ? (adding === "link" ? "Reading the page…" : "Saving…") : "Save"}
                </button>
              </div>
            </form>
          )}
          {(error ?? failed) && (
            <p className="ds-note" data-error="" role="alert">
              {error ?? failed}
            </p>
          )}
          {group(name ? `Only in ${name}` : "Only in this design", ["design"])}
          {group("In the whole project", ["project", "code"])}
          {loaded && !items.length && !adding && (
            <div className="cx-none">
              <b>Nothing saved yet</b>
              <p>Add the call where this was agreed, a page you like the look of, or the brief. You can also drop files here.</p>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** A saved chat without the title and the mark its file starts with. */
const chatWords = (text: string) => text.replace(/^# .*\s*(<!--.*-->\s*)?/, "");

function Shown({ item, url }: { item: ContextItem; url: string }) {
  const [text, setText] = useState<string | null>(null);
  const picture = item.kind === "picture";
  useEffect(() => {
    if (picture) return;
    let live = true;
    fetch(url).then(
      async (r) => {
        const t = await r.text();
        if (live) setText(r.ok ? t : "This couldn't be read. It may have been removed.");
      },
      () => live && setText("This couldn't be read. Check that Inspa is still open."),
    );
    return () => {
      live = false;
    };
  }, [picture, url]);
  if (picture) return <img className="cx-big" src={url} alt={item.title} />;
  return (
    <pre className="cx-read" tabIndex={0}>
      {text === null ? "Opening…" : item.kind === "chat" ? chatWords(text) : text}
    </pre>
  );
}

const PATHS: Record<Exclude<ContextItem["kind"], "picture">, ReactNode> = {
  link: <path d="M6.750 9.250l2.500-2.500M7.250 4.750l1-1a2.830 2.830 0 0 1 4 4l-1 1M8.750 11.250l-1 1a2.830 2.830 0 0 1-4-4l1-1" />,
  transcript: <path d="M3 6.500v3M5.500 4.500v7M8 3v10M10.500 5.500v5M13 7v2" />,
  chat: <path d="M3 4.500A1.500 1.500 0 0 1 4.500 3h7A1.500 1.500 0 0 1 13 4.500v5a1.500 1.500 0 0 1-1.500 1.500H7l-3 2.500V11A1 1 0 0 1 3 10z" />,
  doc: <path d="M3.500 4.500h9M3.500 8h9M3.500 11.500h5" />,
  file: <path d="M4.500 2.500h4.500l3 3v8h-7.500zM9 2.500v3h3" />,
};

function Glyph({ kind }: { kind: Exclude<ContextItem["kind"], "picture"> }) {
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
      {PATHS[kind]}
    </svg>
  );
}

/** In the message box: how much the next message can draw on. Nothing until something is saved. */
export function ContextChip({ onOpen }: { onOpen: () => void }) {
  const { items } = useContextList();
  if (!items.length) return null;
  return (
    <button
      type="button"
      className="v-chip2 cx-chip"
      data-testid="composer-context"
      title={`Your agent can read: ${items.map((i) => i.title).join(", ")}`}
      onClick={onOpen}
    >
      Context · {items.length}
    </button>
  );
}
