/**
 * Create PR: the pop-up under the button. What goes into the pull request, the steps while it is being created, and
 * what came of it. The daemon does the work and keeps how far it is (`handoffStatus`), so closing this stops nothing
 * and opening it again shows where it is. An HTML/CSS project has no pull request of its own: it gets {@link ToEngineers}.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { HandoffStatus } from "@inspa/protocol";
import { useCommands, useDoc, useSession, useViewApi, type HandoffInfo, type HandoffRequest, type StaticHandoffSent } from "../stores.js";
import { browserNotify, inBackground, prNote, type NotifyCommand } from "../surfaces/notify.js";
import { toast } from "../surfaces/toasts.js";
import "@inspa/kit/handoff.css";

type Progress = NonNullable<HandoffStatus["progress"]>;

const GH_CLI = "https://cli.github.com";
const words = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const bare = (url: string) => url.replace(/^https?:\/\//, "");

/** How long the pull request waits for an edit still being made. */
const EDIT_WAIT_S = 60;

export function HandoffSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const c = useCommands();
  const view = useViewApi();
  const cur = useSession((s) => s.cur);
  const frames = useDoc((s) => s.frames);
  const [info, setInfo] = useState<HandoffInfo | null>(null);
  const [status, setStatus] = useState<HandoffStatus | null>(null);
  const [overlap, setOverlap] = useState<{ design: string; route: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Sent from here and not answered yet. */
  const [sending, setSending] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [pictures, setPictures] = useState(true);
  const [draft, setDraft] = useState(true);
  /** GitHub's sign-in was started here: once it is done, the pull request goes on. */
  const connecting = useRef(false);
  const open = useRef(true);
  const box = useRef<HTMLElement>(null);

  const page = (route: string) => frames.find((f) => f.route === route)?.name ?? route;
  const read = useCallback(async () => {
    const s = await c.handoffStatus!();
    if (open.current) setStatus(s);
    return s;
  }, [c]);

  useEffect(() => {
    open.current = true;
    let live = true;
    void (async () => {
      const next = await c.loadHandoff!();
      if (!next.engineers) await read();
      if (live) setInfo(next);
      const other = next.engineers ? null : await c.handoffOverlap!(next.routes).catch(() => null);
      if (live) setOverlap(other);
    })().catch((e) => live && setError(words(e, "Couldn't read your changes")));
    return () => {
      live = open.current = false;
    };
  }, [c, cur, read]);

  const busy = sending || status?.progress?.state === "running";
  const waiting = status?.connect?.state === "waiting";
  useEffect(() => {
    if (!busy && !waiting) return;
    const t = setInterval(() => void read().catch(() => undefined), 500);
    return () => clearInterval(t);
  }, [busy, waiting, read]);

  // The button that was pressed is gone once the next screen shows: focus stays in the pop-up, so Esc and Tab go on.
  const screen = !info ? "loading" : busy ? "sending" : (status?.progress?.state ?? "form");
  useEffect(() => {
    if (!closing && !box.current?.contains(document.activeElement)) box.current?.focus();
  }, [screen, closing]);

  const pages = info ? [...new Set(info.routes)] : [];
  const suggested = info ? (pages.length === 1 ? `${info.name} on ${page(pages[0]!)}` : info.name) : "";
  const send = async (over: Partial<HandoffRequest> = {}) => {
    if (sending) return;
    setSending(true);
    setError(null);
    let failed: string | null = null;
    try {
      const ask = { title: (title ?? suggested).trim() || suggested, notes: notes.trim(), pictures, draft, ...over };
      // An edit still being saved goes in too: it is waited for.
      for (let left = EDIT_WAIT_S; ; left--) {
        try {
          await c.sendHandoff!(ask);
          break;
        } catch (e) {
          if (!left || !open.current || !/An edit is still running/.test(words(e, ""))) throw e;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    } catch (e) {
      failed = words(e, "Creating the pull request didn't work");
    }
    const done = (await read().catch(() => null))?.progress;
    // The steps say why it stopped; this is for what never got that far.
    if (failed && !done && open.current) setError(failed);
    setSending(false);
    const note = prNote(done?.result?.prUrl);
    if (note && inBackground()) ((c as { notify?: NotifyCommand }).notify ?? browserNotify)(note, () => window.focus());
    if (!open.current) toast(note?.title ?? "The pull request wasn't created. Export › Create a pull request says why");
  };

  const connected = status?.connect?.state === "connected";
  useEffect(() => {
    if (!connected || !connecting.current) return;
    connecting.current = false;
    void send();
  }, [connected]);

  const connect = async () => {
    connecting.current = true;
    setError(null);
    await c.connectGithub!().then(read, (e) => setError(words(e, "Couldn't start the sign-in")));
  };

  const otherWays = () => {
    onClose();
    view.getState().open("export");
  };

  const into = status && [status.into, status.repo].filter(Boolean).join(" on ");
  const where = status && [status.repo, `into ${status.into}`].filter(Boolean).join(", ");
  const p = status?.progress;
  const changes = info?.changes.length ?? 0;
  const frame = (heading: string, sub: ReactNode, body: ReactNode) => (
    <section
      ref={box}
      className="v-pr"
      role="dialog"
      aria-label={heading}
      tabIndex={-1}
      data-testid="handoff"
      data-closing={closing || undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
    >
      <header className="v-pr-h">
        <div role="status">
          <h2>{heading}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <button type="button" className="v-pr-x" aria-label="Close" onClick={onClose} data-testid="handoff-close">
          <Icon d="M4 4l8 8M12 4l-8 8" />
        </button>
      </header>
      {body}
      {error && (
        <p className="v-pr-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );

  if (!info || (!status && !info.engineers)) return frame("Create a pull request", error ? null : "Reading your changes…", null);
  if (info.engineers) return <ToEngineers info={info} repo={info.engineers.repo} pages={pages.length} frame={frame} onError={setError} />;

  if (busy) {
    const now: Progress =
      p?.state === "running" ? p : { state: "running", step: "check", branch: "", draft, ...(pictures ? { pictures: { done: 0, total: 0 } } : {}) };
    return frame(
      "Creating your pull request",
      where,
      <>
        <Steps p={now} />
        <p>You can close this. It keeps going.</p>
      </>,
    );
  }

  if (status && !status.hosted && changes)
    return frame(
      "This project isn't on GitHub yet",
      null,
      <>
        <p>A pull request goes to a project's own page on GitHub, and this one has none. You can still send your changes to a developer as a file.</p>
        <button type="button" className="ip-kit-btn ip-kit-btn--primary v-pr-go" onClick={otherWays} data-testid="handoff-other-ways">
          Export the changes
        </button>
      </>,
    );

  if (p?.state === "failed" || (p?.result && !p.result.pushed)) {
    const r = p.result;
    const github = r?.needsGithub;
    const code = status!.connect;
    return frame(
      github ? "GitHub isn't connected" : "The pull request wasn't created",
      "Nothing has been sent.",
      <>
        <Steps p={p} bad={github ? "Connect GitHub and this carries on from here." : (p.error ?? r?.reason ?? "It stopped before it was sent.")} />
        {github === "sign-in" && code?.state === "waiting" ? (
          <div className="v-pr-code" role="status">
            {code.code ? (
              <>
                <span>Type this code on GitHub:</span>
                <span className="v-pr-row">
                  <b data-testid="handoff-code">{code.code}</b>
                  <Copy text={code.code} what="the code" />
                </span>
                <LinkButton href={code.url ?? "https://github.com/login/device"} primary>
                  Open GitHub
                </LinkButton>
              </>
            ) : (
              "Asking GitHub for a code…"
            )}
          </div>
        ) : github === "sign-in" ? (
          <>
            {code?.state === "failed" && <p className="v-pr-error">{code.message ?? "The sign-in didn't finish."}</p>}
            <button
              type="button"
              className="ip-kit-btn ip-kit-btn--primary v-pr-go"
              onClick={() => void (connected ? send() : connect())}
              data-testid="handoff-connect"
            >
              {connected ? "Create PR" : "Connect GitHub"}
            </button>
          </>
        ) : github === "install" ? (
          <>
            <p>Inspa connects with GitHub's own free tool, GitHub CLI, which isn't on this computer yet. Install it, then try again.</p>
            <LinkButton href={GH_CLI} primary>
              Get GitHub CLI
            </LinkButton>
            <button type="button" className="ip-kit-btn" onClick={() => void send()} data-testid="handoff-again">
              Try again
            </button>
          </>
        ) : (
          <button type="button" className="ip-kit-btn ip-kit-btn--primary v-pr-go" onClick={() => void send()} data-testid="handoff-again">
            Try again
          </button>
        )}
        {(r?.patch || github) && (
          <div className="v-pr-card" role="group" aria-label="Send it another way">
            <div className="h">Send it another way</div>
            {r?.patch && (
              <>
                <div className="r">
                  <span>Copy the changes as a patch</span>
                  <Copy text={r.patch} what="the patch" />
                </div>
                <div className="r">
                  <span>Save the patch as a file</span>
                  <button type="button" className="ip-kit-btn v-pr-sm" onClick={() => savePatch(p.branch, r.patch!)} data-testid="handoff-save">
                    Save
                  </button>
                </div>
              </>
            )}
            {c.exports && (
              <div className="r">
                <span>Save a picture or the code</span>
                <button type="button" className="ip-kit-btn v-pr-sm" onClick={otherWays} data-testid="handoff-other-ways">
                  Export
                </button>
              </div>
            )}
            {github && (
              <div className="r">
                <span>Only push the branch</span>
                <button type="button" className="ip-kit-btn v-pr-sm" onClick={() => void send({ push: true })} data-testid="handoff-push">
                  Push
                </button>
              </div>
            )}
          </div>
        )}
      </>,
    );
  }

  const pr = status!.pr;
  const url = p?.result?.prUrl ?? (pr?.open && !pr.changed ? pr.url : null);
  if (url) {
    const r = p?.result;
    const shots = !!(r?.before && r.after);
    const what = `${count(changes, "change")}${shots ? " and before and after pictures" : ""}`;
    return frame(
      `${prName(url)} is ready`,
      r?.added ? "The new changes are in it." : p?.draft ? `A draft, with ${what}.` : `With ${what}.`,
      <>
        {shots && (
          <div className="v-pr-shots">
            {(["before", "after"] as const).map((side) => (
              <figure key={side}>
                <img src={r![side]} alt="" />
                <figcaption>{side === "before" ? "Before" : "After"}</figcaption>
              </figure>
            ))}
          </div>
        )}
        {r && !shots && !r.added && p?.pictures && (
          <p>
            {r.picturesSkipped
              ? "The before and after pictures couldn't be taken, so it has none."
              : "Some of the before and after pictures couldn't be taken."}
          </p>
        )}
        {r?.warning && <p>{r.warning}</p>}
        <label className="v-pr-lab">
          Link
          <span className="v-pr-row">
            <input className="ip-kit-input v-pr-mono" readOnly value={bare(url)} onFocus={(e) => e.currentTarget.select()} data-testid="handoff-link" />
            <Copy text={url} what="the link" />
          </span>
        </label>
        <LinkButton href={url} primary>
          Open on GitHub
        </LinkButton>
        <p>Keep editing if you like. New changes can go to this same pull request. Inspa never merges it.</p>
      </>,
    );
  }

  if (p?.result) {
    const r = p.result;
    return frame(
      "Your branch is pushed",
      r.reason ?? "No pull request is open yet.",
      <>
        <p className="v-pr-mono">{p.branch}</p>
        {r.compareUrl && (
          <LinkButton href={r.compareUrl} primary>
            Open the pull request page
          </LinkButton>
        )}
      </>,
    );
  }

  const update = pr?.open ? pr : null;
  if (!changes)
    return frame(
      update ? `${prName(update.url)} is open` : "Nothing to send yet",
      update ? "Nothing in this design is changed any more." : null,
      <>
        <p>
          {update
            ? "You undid every change. Make a new one to send it here, or close the pull request on GitHub."
            : "Change a page and it shows up here. Prototypes stay in Inspa."}
        </p>
        {update && (
          <LinkButton href={update.url} primary>
            Open on GitHub
          </LinkButton>
        )}
      </>,
    );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(update ? { push: true } : {});
  };
  return frame(
    update ? `${prName(update.url)} is open` : "Create a pull request",
    update ? "This design has changed since it was created." : `${info.name}, into ${into}`,
    <form className="v-pr-form" onSubmit={submit}>
      {!update && (
        <>
          <label className="v-pr-lab">
            Title
            <input className="ip-kit-input" value={title ?? suggested} maxLength={200} onChange={(e) => setTitle(e.target.value)} data-testid="handoff-title" />
          </label>
          <label className="v-pr-lab">
            Note for reviewers
            <textarea
              className="ip-kit-input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Why you made these changes"
              data-testid="handoff-notes"
            />
          </label>
        </>
      )}
      <Changes info={info} pages={pages.length} />
      {!update && (
        <>
          <label className="v-pr-ck">
            <input type="checkbox" checked={pictures} onChange={(e) => setPictures(e.target.checked)} data-testid="handoff-pictures" />
            Add before and after pictures
          </label>
          <label className="v-pr-ck">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} data-testid="handoff-draft" />
            Open as a draft
          </label>
        </>
      )}
      {overlap && (
        <p className="v-pr-note" data-testid="handoff-overlap">
          {overlap.design} also changes {page(overlap.route)}. Whichever merges second may need a small fix.
        </p>
      )}
      <button type="submit" className="ip-kit-btn ip-kit-btn--primary v-pr-go" data-testid="handoff-send">
        {update ? "Send the new changes" : "Create PR"}
      </button>
      {update && <LinkButton href={update.url}>Open on GitHub</LinkButton>}
    </form>,
  );
}

function prName(url: string): string {
  const n = /\/pull\/(\d+)/.exec(url)?.[1];
  return n ? `Pull request ${n}` : "Your pull request";
}

const STEPS = ["check", "pictures", "push", "open"] as const;

/** The four steps, as far as they got. `bad`: why it stopped at the one it was on. */
function Steps({ p, bad }: { p: Progress; bad?: string }) {
  const at = STEPS.indexOf(p.step);
  const shots = p.pictures;
  const row = (step: (typeof STEPS)[number], label: string, value?: string, more?: ReactNode) => {
    const i = STEPS.indexOf(step);
    const state = i < at ? "ok" : i > at ? "no" : bad ? "bad" : "now";
    return (
      <li key={step} data-state={state} aria-current={state === "now" ? "step" : undefined}>
        <span className="v-pr-o" aria-hidden="true">
          {state === "ok" ? <Icon d="M3.500 8.500l3 3 6-7" /> : state === "bad" ? "!" : null}
        </span>
        <span>{label}</span>
        <span className="m">{value}</span>
        {state === "bad" ? <div className="b">{bad}</div> : more && <div className="b">{more}</div>}
      </li>
    );
  };
  return (
    <ol className="v-pr-steps" data-testid="handoff-steps">
      {row("check", "Checking your changes", p.lines === undefined ? undefined : count(p.lines, "line"))}
      {shots && row("pictures", "Taking pictures", shots.total ? `${shots.done} of ${shots.total}` : at > 1 ? "None" : undefined)}
      {row(
        "push",
        "Pushing the branch",
        undefined,
        at === 2 && (
          <div className="v-pr-term">
            <b>git push origin {p.branch}</b>
            {p.output && <div>{p.output}</div>}
          </div>
        ),
      )}
      {row("open", "Opening the pull request")}
    </ol>
  );
}

function Changes({ info, pages }: { info: HandoffInfo; pages: number }) {
  return (
    <div className="v-pr-card" role="group" aria-label="What is in it">
      <div className="h">
        {count(info.changes.length, "change")}
        {pages > 0 && <span className="m">{count(pages, "page")}</span>}
      </div>
      {/* A list longer than the card scrolls, so it is a Tab stop. */}
      <ul tabIndex={info.changes.length > 5 ? 0 : undefined} aria-label="Changes">
        {info.changes.map((x, i) => (
          <li key={i} className="r" title={x.value ? `${x.label}: ${x.value}` : x.label} data-testid="handoff-change">
            <span>{x.label}</span>
            {x.value && <span className="v-pr-mono">{x.value}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** An HTML/CSS project: its changes go to the engineers' own repository as an issue with the pages and pictures. */
function ToEngineers({
  info,
  repo,
  pages,
  frame,
  onError,
}: {
  info: HandoffInfo;
  repo: string;
  pages: number;
  frame: (heading: string, sub: ReactNode, body: ReactNode) => ReactNode;
  onError: (e: string | null) => void;
}) {
  const c = useCommands();
  const [title, setTitle] = useState(info.name);
  const [notes, setNotes] = useState("");
  const [to, setTo] = useState(repo);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<StaticHandoffSent | null>(null);
  if (sent) {
    return frame(
      sent.url ? "Your engineers have it" : "Your changes are ready to send",
      `The pages, their code and pictures are in ${sent.rel}.`,
      sent.url && (
        <LinkButton href={sent.url} primary>
          Open on GitHub
        </LinkButton>
      ),
    );
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      setSent(await c.sendToEngineers!({ title: title.trim(), notes: notes.trim(), to: to.trim() }));
    } catch (err) {
      onError(words(err, "Sending didn't work"));
    }
    setBusy(false);
  };
  return frame(
    "Send to your engineers",
    "These pages are plain HTML, so your engineers build them into their own app.",
    <form className="v-pr-form" onSubmit={(e) => void submit(e)}>
      <label className="v-pr-lab">
        Title
        <input className="ip-kit-input" required value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} data-testid="handoff-title" />
      </label>
      <label className="v-pr-lab">
        Note for your engineers
        <textarea className="ip-kit-input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} data-testid="handoff-notes" />
      </label>
      <label className="v-pr-lab">
        Their repository on GitHub
        <input
          className="ip-kit-input v-pr-mono"
          required
          value={to}
          placeholder="owner/name"
          spellCheck={false}
          onChange={(e) => setTo(e.target.value)}
          data-testid="handoff-to"
        />
      </label>
      <Changes info={info} pages={pages} />
      <button type="submit" className="ip-kit-btn ip-kit-btn--primary v-pr-go" aria-disabled={busy || undefined} data-testid="handoff-send">
        {busy ? "Sending…" : "Send"}
      </button>
    </form>,
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function LinkButton({ href, primary, children }: { href: string; primary?: boolean; children: ReactNode }) {
  return (
    <a className={`ip-kit-btn${primary ? " ip-kit-btn--primary v-pr-go" : ""}`} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function Copy({ text, what }: { text: string; what: string }) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 1500);
    return () => clearTimeout(t);
  }, [said]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setSaid("Copied"),
      () => setSaid("Couldn't copy"),
    );
  return (
    <button
      type="button"
      className="ip-kit-btn v-pr-sm"
      aria-label={said ?? `Copy ${what}`}
      aria-live="polite"
      onClick={() => void copy()}
      data-testid="handoff-copy"
    >
      {said ?? "Copy"}
    </button>
  );
}

function savePatch(branch: string, text: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/x-patch" }));
  a.download = `${branch.replace(/^.*\//, "")}.patch`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
