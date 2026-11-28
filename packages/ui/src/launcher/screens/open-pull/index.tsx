/**
 * Open a pull request (#1668): the confirmation, then the git part, then the usual set-up steps and the editor.
 *
 * The launcher page is opened with the pull request in its address, by the desktop app's `inspa://` link or by
 * `inspa open <pr url>`: `/?pull=1&owner=acme&repo=site&pr=12&branch=feature/x&sha=<40 hex>&headRepo=eve/site&from=<cloud origin>`.
 * Anything can make such an address, so this screen never acts on it by itself:
 *
 * 1. It asks the launcher what the pull request is (`POST /api/launcher/pull/describe`: GitHub's word on the
 *    author, the fork, the branch, the newest commit, and the clone it would use). That starts nothing.
 * 2. It shows a confirmation naming the repository, the branch, the newest commit, the author and whether it
 *    comes from a FORK, and saying that opening runs this project's code on this computer. **Cancel** has focus,
 *    not **Open**. Text GitHub or the link supplies (the title, names) is shown with control and bidirectional
 *    characters removed ({@link plain}), the title in a row of its own, and what only the link claims (`from=`)
 *    is worded as a claim.
 * 3. Only **Open** clones, fetches and checks out (`POST /api/launcher/pull/prepare`), by default in a folder of
 *    its own so the designer's own copy is never changed; then `open(path)` runs install, env, the dev server and
 *    the editor like any other project. Open sends the commit the confirmation showed (`confirmedSha`): when
 *    another commit was downloaded, the launcher's note is shown and nothing is installed until **Continue**.
 *
 * "Trust this repository" is a box that starts unticked, per repository, stored only when ticked and Open is
 * pressed. A trusted repository's confirmation is shorter, but only when GitHub confirmed the branch is in that
 * repository ({@link fullWarning}): a fork, and a pull request GitHub could not be asked about, always get the
 * full warning, and the second is not offered the box.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { NO_ANSWER } from "../../api.js";
import { useLauncher } from "../../context.js";
import type { LauncherScreen } from "../index.js";
import "./open-pull.css";

/** What the page's address asks for, or null when it asks for no pull request. Values are passed on as they are: the launcher checks them. */
export interface PullParams {
  owner: string;
  repo: string;
  pr?: string;
  branch?: string;
  headSha?: string;
  headRepo?: string;
  /** The site the link came from (an origin), only to say so. */
  from?: string;
}

const MAX = 300;

/**
 * Text from outside, made safe to show beside facts: control characters (Cc), format characters (Cf: the
 * bidirectional marks and overrides, zero-width characters) and line separators are removed, so a title or a
 * name cannot reorder the row it is in or pose as another row. The launcher cleans GitHub's text too; this is
 * the page's own check.
 */
export function plain(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function pullParamsOf(search: string): PullParams | null {
  const q = new URLSearchParams(search);
  if (q.get("pull") !== "1") return null;
  const get = (k: string) => {
    const v = q.get(k);
    return v && v.length <= MAX ? v : undefined;
  };
  const owner = get("owner");
  const repo = get("repo");
  if (!owner || !repo) return null;
  const out: PullParams = { owner, repo };
  for (const [key, field] of [["pr", "pr"], ["branch", "branch"], ["sha", "headSha"], ["headRepo", "headRepo"]] as const) {
    const v = get(key);
    if (v) out[field] = v;
  }
  const from = get("from");
  if (from) {
    try {
      const u = new URL(from);
      if (u.protocol === "https:" || u.protocol === "http:") out.from = plain(u.host);
    } catch {
      /* not shown */
    }
  }
  return out;
}

export interface Description {
  owner: string;
  repo: string;
  fullName: string;
  pr: number | null;
  url: string | null;
  title: string | null;
  author: string | null;
  fork: boolean;
  headRepo: string | null;
  branch: string | null;
  headSha: string | null;
  state: string | null;
  moved: boolean;
  canPush: boolean;
  checked: boolean;
  notice?: string;
  local: { path: string; dirty: boolean } | null;
  cloneTo: string;
  worktree: string;
  trusted: boolean;
  /** The launcher's own answer to which warning applies; the page never shows less than {@link fullWarning} says. */
  warning?: "full" | "short";
}

/**
 * The full warning ("its install scripts and its dev server. Only open it if you trust the people who wrote it")
 * unless ALL of: the person trusts the repository, GitHub answered, and GitHub said the branch is in that
 * repository. When GitHub could not be asked the author and the origin are unknown (what is fetched may be a
 * fork's commit), so trust in the repository does not apply.
 */
export function fullWarning(d: Pick<Description, "trusted" | "fork" | "checked" | "warning">): boolean {
  return !d.trusted || d.fork || !d.checked || d.warning === "full";
}

interface Step {
  phase: string;
  text: string;
  percent?: number;
  path?: string;
  sha?: string;
  moved?: boolean;
  notes?: string[];
  message?: string;
}

type Phase =
  | { kind: "describing" }
  | { kind: "confirm"; d: Description }
  | { kind: "preparing"; d: Description; text: string; percent?: number }
  | { kind: "ready"; path: string; notes: string[] }
  | { kind: "failed"; message: string; d?: Description }
  | { kind: "closed" };

const body = (p: PullParams) => ({ host: "github.com", owner: p.owner, repo: p.repo, ...(p.pr ? { pr: p.pr } : {}), ...(p.branch ? { branch: p.branch } : {}), ...(p.headSha ? { headSha: p.headSha } : {}), ...(p.headRepo ? { headRepo: p.headRepo } : {}) });

async function post(path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new Error(NO_ANSWER, { cause: e });
  }
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
    const said = typeof b?.message === "string" ? b.message : typeof b?.error === "string" ? b.error : null;
    throw new Error(said ?? `Something went wrong (${res.status}). Try again.`);
  }
  return res;
}

/** Read an ndjson stream, calling `onStep` per line; resolves with the last step. */
async function steps(res: Response, onStep: (s: Step) => void): Promise<Step | null> {
  let last: Step | null = null;
  let rest = "";
  const take = (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const s = JSON.parse(line) as Step;
        if (s && typeof s.phase === "string") onStep((last = s));
      } catch {
        /* not a step */
      }
    }
  };
  const reader = res.body?.getReader();
  if (!reader) take(`${await res.text()}\n`);
  else {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      take(decoder.decode(value, { stream: true }));
    }
    take("\n");
  }
  return last;
}

/** Take the pull request out of the page's address, so a reload or Back does not ask again. */
function forget(win: Window) {
  try {
    const u = new URL(win.location.href);
    if (!u.searchParams.has("pull")) return;
    win.history.replaceState(win.history.state, "", u.pathname);
  } catch {
    /* nothing to forget */
  }
}

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "");

export function OpenPull({ search = typeof window === "undefined" ? "" : window.location.search }: { search?: string }) {
  const { open, opening } = useLauncher();
  const [params] = useState(() => pullParamsOf(search));
  const [phase, setPhase] = useState<Phase>(params ? { kind: "describing" } : { kind: "closed" });
  const [ownCopy, setOwnCopy] = useState(false);
  const [trust, setTrust] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!params) return;
    let live = true;
    void (async () => {
      try {
        const d = (await (await post("/api/launcher/pull/describe", body(params))).json()) as Description;
        if (live) setPhase({ kind: "confirm", d });
      } catch (e) {
        if (live) setPhase({ kind: "failed", message: (e as Error).message });
      }
    })();
    return () => {
      live = false;
    };
  }, [params]);

  useEffect(() => {
    // The confirmation puts focus on its Cancel itself.
    if (phase.kind !== "closed" && phase.kind !== "confirm") heading.current?.focus();
  }, [phase.kind]);

  const close = useCallback(() => {
    abort.current?.abort();
    forget(window);
    setPhase({ kind: "closed" });
  }, []);

  const go = useCallback(
    (path: string) => {
      forget(window);
      setPhase({ kind: "closed" });
      open(path);
    },
    [open],
  );

  const confirm = useCallback(
    async (d: Description) => {
      if (!params) return;
      const controller = new AbortController();
      abort.current = controller;
      setPhase({ kind: "preparing", d, text: "Getting ready" });
      try {
        // Trust is only offered, and only stored, for a pull request GitHub answered about.
        if (trust && d.checked) await post("/api/launcher/pull/trust", { owner: d.owner, repo: d.repo, trusted: true });
        // What was confirmed is pinned: the commit this confirmation showed goes with Open.
        const pinned = d.headSha ? { confirmedSha: d.headSha } : {};
        const res = await post("/api/launcher/pull/prepare", { ...body(params), ...pinned, mode: ownCopy ? "checkout" : "worktree" }, controller.signal);
        const last = await steps(res, (s) => {
          if (s.phase !== "done" && s.phase !== "failed") setPhase({ kind: "preparing", d, text: s.text, ...(s.percent !== undefined ? { percent: s.percent } : {}) });
        });
        if (!last || last.phase === "failed" || !last.path) {
          setPhase({ kind: "failed", d, message: last?.message ?? NO_ANSWER });
          return;
        }
        // The moved-on sentence was on the confirmation already; anything else is said before the editor opens.
        const notes = (last.notes ?? []).filter((n) => !(d.moved && /new commits since the link/.test(n)));
        if (notes.length) setPhase({ kind: "ready", path: last.path, notes });
        else go(last.path);
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setPhase({ kind: "failed", d, message: (e as Error).message });
      }
    },
    [params, trust, ownCopy, go],
  );

  const stop = useCallback(async () => {
    const d = phase.kind === "preparing" ? phase.d : null;
    abort.current?.abort();
    // A download that was started is stopped and removed (routes/repos.ts).
    if (d) await fetch("/api/launcher/clone", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ fullName: d.fullName }) }).catch(() => undefined);
    close();
  }, [phase, close]);

  if (phase.kind === "closed" || opening) return null;

  return (
    <div className="ipl-open-pull" data-testid="open-pull">
      {phase.kind === "describing" ? (
        <>
          <h2 className="ipl-open-pull-title" tabIndex={-1} ref={heading}>
            Open a pull request
          </h2>
          <p className="ipl-open-pull-waiting" role="status">
            <span className="ip-live" data-state="busy" aria-hidden="true" />
            <span>Checking this pull request with GitHub. Nothing is downloaded or run yet.</span>
          </p>
          <div className="ipl-open-pull-actions">
            <button type="button" className="ip-cancel" onClick={close}>
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {phase.kind === "confirm" ? <Confirm d={phase.d} heading={heading} ownCopy={ownCopy} setOwnCopy={setOwnCopy} trust={trust} setTrust={setTrust} from={params?.from} onOpen={() => void confirm(phase.d)} onCancel={close} /> : null}

      {phase.kind === "preparing" ? (
        <>
          <h2 className="ipl-open-pull-title" tabIndex={-1} ref={heading}>
            Opening {phase.d.fullName}
            {phase.d.pr ? ` #${phase.d.pr}` : ""}
          </h2>
          <p className="ipl-open-pull-waiting" role="status" data-testid="open-pull-progress">
            <span className="ip-live" data-state="busy" aria-hidden="true" />
            <span>
              {phase.text}
              {phase.percent !== undefined && !/%/.test(phase.text) ? ` ${Math.round(phase.percent)}%` : ""}
            </span>
          </p>
          <div className="ipl-open-pull-actions">
            <button type="button" className="ip-cancel" onClick={() => void stop()}>
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {phase.kind === "ready" ? (
        <>
          <h2 className="ipl-open-pull-title" tabIndex={-1} ref={heading}>
            Before you start
          </h2>
          {phase.notes.map((n) => (
            <p key={n} className="ipl-open-pull-note" data-testid="open-pull-note">
              {n}
            </p>
          ))}
          <div className="ipl-open-pull-actions">
            <button type="button" className="ip-submit" onClick={() => go(phase.path)}>
              Continue
            </button>
            <button type="button" className="ip-cancel" onClick={close}>
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {phase.kind === "failed" ? (
        <>
          <h2 className="ipl-open-pull-title" tabIndex={-1} ref={heading}>
            Inspa could not open this pull request
          </h2>
          <p className="ipl-open-pull-failure" role="alert" data-testid="open-pull-error">
            {phase.message}
          </p>
          <div className="ipl-open-pull-actions">
            <button type="button" className="ip-cancel" onClick={close}>
              Close
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

interface ConfirmProps {
  d: Description;
  heading: React.RefObject<HTMLHeadingElement | null>;
  ownCopy: boolean;
  setOwnCopy(v: boolean): void;
  trust: boolean;
  setTrust(v: boolean): void;
  from?: string;
  onOpen(): void;
  onCancel(): void;
}

/** The confirmation. Cancel has focus; Open is never the default. */
function Confirm({ d, heading, ownCopy, setOwnCopy, trust, setTrust, from, onOpen, onCancel }: ConfirmProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  const full = fullWarning(d);
  const branch = d.branch ? plain(d.branch) : "(unknown branch)";
  const title = d.title ? plain(d.title) : "";
  const author = d.author ? plain(d.author) : "";
  const headRepo = d.headRepo ? plain(d.headRepo) : "";
  return (
    <div role="alertdialog" aria-labelledby="ipl-open-pull-title" aria-describedby="ipl-open-pull-warning" className="ipl-open-pull-confirm" data-testid="open-pull-confirm">
      <h2 className="ipl-open-pull-title" id="ipl-open-pull-title" tabIndex={-1} ref={heading}>
        Open this pull request?
      </h2>
      <dl className="ipl-open-pull-facts">
        <dt>Repository</dt>
        <dd data-testid="open-pull-repo">
          {d.fullName}
          {d.pr ? ` · pull request #${d.pr}` : ""}
        </dd>
        {title ? (
          <>
            <dt>Title</dt>
            <dd data-testid="open-pull-title" className="ipl-open-pull-quoted">
              “{title}”
            </dd>
          </>
        ) : null}
        <dt>Branch</dt>
        <dd data-testid="open-pull-branch">{branch}</dd>
        <dt>Commit</dt>
        <dd data-testid="open-pull-commit">{d.headSha ? short(d.headSha) : "Not known yet: Inspa shows it after the download, before anything is installed"}</dd>
        <dt>Author</dt>
        <dd data-testid="open-pull-author">{author ? `@${author}` : "Unknown: Inspa could not check with GitHub"}</dd>
        <dt>Comes from</dt>
        <dd data-testid="open-pull-fork">
          {d.fork ? (
            <strong className="ipl-open-pull-fork">A FORK: {headRepo || "a repository that was deleted"}, not {d.fullName}</strong>
          ) : d.checked ? (
            `${d.fullName} itself (not a fork)`
          ) : (
            "Not checked: Inspa could not ask GitHub whether this is a fork"
          )}
        </dd>
      </dl>
      {d.notice ? <p className="ipl-open-pull-note">{d.notice}</p> : null}
      {d.moved ? <p className="ipl-open-pull-note" data-testid="open-pull-moved">This pull request has new commits since the link was made. Inspa will open the newest one ({short(d.headSha)}).</p> : null}
      {d.state && d.state !== "open" ? <p className="ipl-open-pull-note">This pull request is {d.state}.</p> : null}
      <p id="ipl-open-pull-warning" className={full ? "ipl-open-pull-warning" : "ipl-open-pull-note"} data-testid="open-pull-warning">
        {full
          ? "Opening it runs this project's code on your computer: its install scripts and its dev server. Only open it if you trust the people who wrote it."
          : `You trust ${d.fullName}. Opening it runs this project's code on your computer.`}
      </p>
      <p className="ipl-open-pull-note" data-testid="open-pull-where">
        {d.local
          ? `Inspa opens it in a folder of its own, so your copy at ${d.local.path}${d.local.dirty ? ", which has changes that are not committed," : ""} is not changed.`
          : `Inspa will download ${d.fullName} into ${d.cloneTo}, then open the pull request in a folder of its own.`}
      </p>
      {from ? (
        <p className="ipl-open-pull-note ipl-open-pull-claim" data-testid="open-pull-from">
          This link says it came from {from}. Inspa cannot check that.
        </p>
      ) : null}
      {d.local && !d.local.dirty ? (
        <label className="ipl-open-pull-check">
          <input type="checkbox" checked={ownCopy} onChange={(e) => setOwnCopy(e.target.checked)} />
          <span>Switch my copy at {d.local.path} to this branch instead</span>
        </label>
      ) : null}
      {!d.trusted && d.checked ? (
        <label className="ipl-open-pull-check">
          <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} data-testid="open-pull-trust" />
          <span>Trust {d.fullName} on this computer</span>
        </label>
      ) : null}
      <div className="ipl-open-pull-actions">
        <button type="button" className="ip-cancel" ref={cancel} onClick={onCancel} data-testid="open-pull-cancel">
          Cancel
        </button>
        <button type="button" className="ip-submit" onClick={onOpen} data-testid="open-pull-open">
          Open
        </button>
      </div>
    </div>
  );
}

function Screen() {
  return <OpenPull />;
}

export const screen: LauncherScreen = { id: "open-pull", order: 1, Component: Screen };
