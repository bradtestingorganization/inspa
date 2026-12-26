/**
 * Put it in your app: the open design's changes, written into the person's own files. Says what happens to each file
 * first. A file both changed in the same place is theirs to settle, and nothing is picked for them. Once it is in, the
 * same sheet says so and undoes it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ORIGINAL_APP, type PutInPicks, type PutInPlan } from "@inspa/protocol";
import { relativeTime } from "../history/turns.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useSession } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { inApp, plural, why } from "./model.js";
import { Seg } from "./Seg.js";
import "./designs.css";

type File = PutInPlan["files"][number];
type Pick = NonNullable<PutInPicks>[string];

const CHANGE = { added: "New file", changed: "Changed", deleted: "Removed" } as const;
/** Why a file needs a pick, when it is not about single lines. */
const CLASH = {
  lines: "You and the design changed the same lines. The rest of your changes stay.",
  "both-added": "You and the design both made this file.",
  "deleted-here": "You deleted it, and the design changed it.",
  "deleted-in-design": "The design deletes it, and you changed it.",
  whole: "You and the design both changed it, and it can't be mixed.",
} as const;

export function PutIn({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const list = useSession((s) => s.designs);
  const project = useSession((s) => s.project);
  const { designs: cmd } = useCommands();
  // The one it was opened on: the list may change under it.
  const [design] = useState(() => list?.designs.find((d) => d.slug === list.open));
  const [plan, setPlan] = useState<PutInPlan | null>(null);
  const [picks, setPicks] = useState<Readonly<Record<string, Pick>>>({});
  const [busy, setBusy] = useState<"in" | "out" | "open" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notInstalled, setNotInstalled] = useState<string | null>(null);
  const open = useRef(true);
  const slug = design?.slug;

  const read = useCallback(async () => {
    if (!slug || !cmd) return;
    const next = await cmd.planPutIn(slug);
    if (open.current) setPlan(next);
  }, [slug, cmd]);
  // Opened again while it was still fading out, it is the same sheet: it looks at the files again.
  useEffect(() => {
    if (closing) return;
    open.current = true;
    setPlan(null);
    setPicks({});
    setError(null);
    read().catch((e: unknown) => open.current && setError(why(e, "Inspa couldn't read your app's files")));
    return () => {
      open.current = false;
    };
  }, [read, closing]);

  if (!design || !cmd) return null;
  const app = inApp(list);
  const files = plan?.files ?? [];
  const clashes = files.filter((f) => f.clash);
  const plain = files.filter((f) => !f.clash);
  const left = clashes.filter((f) => !picks[f.file]).length;

  const run = async (what: "in" | "out") => {
    setBusy(what);
    setError(null);
    setNotInstalled(null);
    let failed: string | null = null;
    try {
      const done = await (what === "in" ? cmd.putIn(design.slug, Object.fromEntries(clashes.map((f) => [f.file, picks[f.file]!]))) : cmd.takeOut(design.slug));
      if (open.current) setNotInstalled(done.notInstalled ?? null);
      if (!open.current) toast(what === "in" ? `${design.name} is in ${app}` : `${design.name} is out of ${app} again`);
    } catch (e) {
      failed = why(e, what === "in" ? "It wasn't put in" : "It wasn't undone");
      if (!open.current) toast(failed);
    }
    // Also after a failure: a file may have changed since the sheet was opened.
    await read().catch(() => undefined);
    if (!open.current) return;
    setPicks({});
    setError(failed);
    setBusy(null);
  };
  const openApp = async () => {
    setBusy("open");
    await cmd.open(ORIGINAL_APP).then(onClose, (e: unknown) => {
      setBusy(null);
      setError(why(e, "Your app didn't open"));
    });
  };

  const isIn = !!plan?.last && !files.length;
  const packages = notInstalled ? (
    <p className="ds-note" data-error="" role="alert">
      {`It changed which packages your app needs, and they couldn't be installed. ${notInstalled}`}
    </p>
  ) : null;
  const undo = (
    <button type="button" className="ip-kit-btn" disabled={busy !== null} onClick={() => void run("out")} data-testid="put-in-undo">
      {busy === "out" ? "Undoing…" : "Undo"}
    </button>
  );
  const note = (text: string) => (
    <span className="ds-note" role={error ? "alert" : undefined} data-error={error ? "" : undefined}>
      {error ?? text}
    </span>
  );
  const sheet = { size: "md" as const, onClose, closing, testId: "put-in" };

  if (isIn)
    return (
      <Sheet
        {...sheet}
        title={`${design.name} is in ${app}`}
        subtitle={`Put there ${relativeTime(Date.parse(plan.last!.at))}, in ${plan.folder}`}
        footer={
          <>
            {note(list?.original.direct ? "You can keep working on it in Main." : "Undo keeps what you changed since.")}
            {undo}
            <button type="button" className="ip-kit-btn ip-kit-btn--primary" disabled={busy !== null} onClick={() => void openApp()} data-testid="put-in-open">
              {busy === "open" ? "Opening…" : list?.original.direct ? "Open Main" : "Open your app"}
            </button>
          </>
        }
      >
        <div className="ds-put" data-testid="put-in-done">
          {packages}
          <ul>
            {plan.last!.files.map((f) => (
              <li key={f}>
                <Name file={f} />
              </li>
            ))}
          </ul>
          {list?.original.direct ? null : (
            <p className="ds-quiet">It isn't committed. New designs start from your last commit, so they start without it until you commit it.</p>
          )}
        </div>
      </Sheet>
    );

  return (
    <Sheet
      {...sheet}
      title={`Put ${design.name} in ${app}`}
      subtitle={plan ? `It becomes normal code in ${plan.folder}` : `It becomes normal code in ${project ?? "your app"}`}
      footer={
        <>
          {note(
            left
              ? `Pick what to keep in ${plural(left, "file")} first.`
              : list?.original.direct
                ? "You can undo it."
                : "Nothing is committed, and you can undo it.",
          )}
          <button type="button" className="ip-kit-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--primary"
            disabled={!files.length || left > 0 || busy !== null}
            onClick={() => void run("in")}
            data-testid="put-in-go"
          >
            {busy === "in" ? "Putting it in…" : `Put it in ${app}`}
          </button>
        </>
      }
    >
      <div className="ds-put">
        {packages}
        {!plan ? error ? null : <p className="ds-quiet">Looking at your files…</p> : null}
        {plan && !files.length ? <p className="ds-quiet">There is nothing new to put in. Your files already have what this design changes.</p> : null}
        {plan?.last ? (
          <div className="ds-box">
            <span>{`You put it in ${relativeTime(Date.parse(plan.last.at))}. These are the changes since.`}</span>
            {undo}
          </div>
        ) : null}
        {clashes.length ? (
          <section aria-labelledby="put-in-clash">
            <h3 id="put-in-clash">You changed {clashes.length === 1 ? "this file" : "these"} too</h3>
            <p className="ds-quiet">Pick which to keep. Nothing is written until you do.</p>
            <ul>
              {clashes.map((f) => (
                <li key={f.file} data-testid="put-in-clash">
                  <Name file={f.file}>{CLASH[f.clash!]}</Name>
                  <Seg
                    label={`What to keep in ${f.file}`}
                    value={picks[f.file] ?? null}
                    options={[
                      ["mine", "Keep mine"],
                      ["design", "Use the design's"],
                    ]}
                    onPick={(v: Pick) => setPicks((p) => ({ ...p, [f.file]: v }))}
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {plain.length ? (
          <ul aria-label="Files that change">
            {plain.map((f) => (
              <li key={f.file} data-testid="put-in-file">
                <Name file={f.file} />
                <span className="ds-what">{what(f)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {design.prototypes ? (
          <p className="ds-quiet">{`${plural(design.prototypes, "prototype")} ${design.prototypes === 1 ? "stays" : "stay"} in Inspa until you add ${design.prototypes === 1 ? "it" : "them"} to a page.`}</p>
        ) : null}
      </div>
    </Sheet>
  );
}

const what = (f: File) => (f.merged ? "Changed, and your own changes stay" : CHANGE[f.change]);

/** A file by its name, with where it is (or `children`) under it. */
function Name({ file, children }: { file: string; children?: string }) {
  const at = file.lastIndexOf("/");
  return (
    <span title={file}>
      <b>{file.slice(at + 1)}</b>
      {at > 0 ? <span className="ds-dir">{file.slice(0, at)}</span> : null}
      {children ? <span className="ds-dir">{children}</span> : null}
    </span>
  );
}
