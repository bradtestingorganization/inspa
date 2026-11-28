/**
 * The project's dev server as one card (#1480): one status line ("Your app is running", "Starting your app…",
 * or why it stopped), Start / Stop / Restart, and what the app printed behind Details.
 *
 * `<DevServerCard path={folder} />` asks the launcher server (packages/cli/src/launcher/routes/devserver.ts) for
 * the project's dev server and keeps asking while it is on screen. `useDevServer(path)` is the same state without
 * the card, for a caller that draws its own.
 *
 * The output can hold secrets the app printed. It is fetched only while Details is open, kept only in this
 * component (capped at {@link MAX_SHOWN_LINES} lines), and leaves it only through Copy, which the person presses.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { LauncherApi } from "./api.js";
import { useLauncher } from "./context.js";
import "./DevServerCard.css";

/** What the launcher server says about one project's dev server. */
export interface DevServerView {
  path: string;
  state: "stopped" | "starting" | "running" | "crashed";
  /** Where the app answers; the same across restarts. */
  url: string | null;
  /** crashed: what is wrong, in one sentence. */
  reason: string | null;
  /** crashed: what to do about it, when known. */
  fix: string | null;
  /** The project's editor, when it is open. */
  editorUrl: string | null;
  /** crashed because settings are missing: the env step is the place to give them (#1484). */
  needsSettings?: boolean;
  /** Which Node.js and package manager run the app (#1469), and a sentence when that is not what the project asks for. */
  toolchain?: ToolchainView;
}

/** The launcher's `ToolchainView` (packages/cli/src/launcher/runtime.ts). */
export interface ToolchainView {
  node: string | null;
  nodeSource: "yours" | "inspa" | null;
  manager: string;
  managerVersion: string | null;
  note: string | null;
}

const MANAGER_LABELS: Readonly<Record<string, string>> = { npm: "npm", pnpm: "pnpm", yarn: "Yarn", bun: "Bun" };

/** "Node.js 24.22.2 (comes with Inspa) · npm 11.19.1", or null before the launcher has said. */
export function toolchainLine(t: ToolchainView | undefined): string | null {
  if (!t) return null;
  const node = t.node ? `Node.js ${t.node} (${t.nodeSource === "inspa" ? "comes with Inspa" : "on this computer"})` : "No Node.js";
  const manager = `${MANAGER_LABELS[t.manager] ?? t.manager}${t.managerVersion ? ` ${t.managerVersion}` : ""}`;
  return `${node} · ${manager}`;
}

export type DevServerAction = "start" | "stop" | "restart";

export const DEVSERVER_API = "/api/launcher/devserver";
/** Lines of output the Details view holds; older ones are dropped. */
export const MAX_SHOWN_LINES = 1000;
const POLL_MS = 1000;
const POLL_BUSY_MS = 400;

const query = (path: string, more = "") => `?path=${encodeURIComponent(path)}${more}`;

/** The one status line. */
export function statusLine(view: DevServerView | null): string {
  if (!view) return "Checking your app…";
  if (view.state === "running") return "Your app is running";
  if (view.state === "starting") return "Starting your app…";
  if (view.state === "crashed") return view.reason ?? "Your app stopped by itself.";
  return "Your app is stopped";
}

export interface DevServerState {
  view: DevServerView | null;
  /** The action in flight, else null. */
  acting: DevServerAction | null;
  /** Why the launcher could not be asked, or refused the last action. */
  error: string | null;
  act(action: DevServerAction): Promise<void>;
}

/** The dev server of `path`, kept fresh while mounted. */
export function useDevServer(path: string, given?: LauncherApi): DevServerState {
  const ctx = useLauncher();
  const api = given ?? ctx.api;
  const [view, setView] = useState<DevServerView | null>(null);
  const [acting, setActing] = useState<DevServerAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = view?.state === "starting";

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const next = await api.get<DevServerView>(DEVSERVER_API + query(path));
        if (!live) return;
        setView(next);
        setError(null);
      } catch (e) {
        if (!live) return;
        setError(e instanceof Error ? e.message : String(e));
      }
      if (live) timer = setTimeout(() => void ask(), busy ? POLL_BUSY_MS : POLL_MS);
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, path, busy]);

  const act = useCallback(
    async (action: DevServerAction) => {
      setActing(action);
      setError(null);
      try {
        setView(await api.post<DevServerView>(`${DEVSERVER_API}/${action}`, { path }));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setActing(null);
      }
    },
    [api, path],
  );

  return { view, acting, error, act };
}

/** What the app printed: fetched only while it is on screen, newest at the bottom, with Copy. */
function Log({ path, api }: { path: string; api: LauncherApi }) {
  const [lines, setLines] = useState<string[]>([]);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const box = useRef<HTMLPreElement>(null);
  // Follow the end of the log unless the person scrolled up to read.
  const follow = useRef(true);

  useEffect(() => {
    let live = true;
    let after = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const got = await api.get<{ lines: string[]; next: number }>(`${DEVSERVER_API}/logs${query(path, `&after=${after}`)}`);
        if (!live) return;
        after = got.next;
        if (got.lines.length) setLines((old) => [...old, ...got.lines].slice(-MAX_SHOWN_LINES));
      } catch {
        /* the status line above says when the launcher is not answering */
      }
      if (live) timer = setTimeout(() => void ask(), POLL_MS);
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, path]);

  useEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };

  return (
    <div className="ipl-dev-log">
      <pre
        ref={box}
        className="ipl-dev-log-text"
        tabIndex={0}
        aria-label="What your app printed"
        data-testid="devserver-log"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.length ? lines.join("\n") : "Nothing printed yet."}
      </pre>
      <div className="ipl-dev-log-actions">
        <button type="button" className="ip-toggle" onClick={() => void copy()} disabled={!lines.length}>
          Copy
        </button>
        <span className="ipl-dev-note" role="status">
          {copied === "yes" ? "Copied. It can contain passwords or keys your app printed: check before you share it." : copied === "no" ? "Could not copy. Select the text instead." : ""}
        </span>
      </div>
    </div>
  );
}

export interface DevServerCardProps {
  /** The project folder. */
  path: string;
  /** Default: the launcher's. */
  api?: LauncherApi;
  /** A caller that already holds the state (a set-up step) passes it, so there is one poll. */
  state?: DevServerState;
  /** A heading above the status line (the home lists several projects). */
  title?: string;
}

export function DevServerCard({ path, api: given, state: givenState, title }: DevServerCardProps) {
  const ctx = useLauncher();
  const api = given ?? ctx.api;
  return givenState ? <Card path={path} api={api} state={givenState} title={title} /> : <Polled path={path} api={api} title={title} />;
}

function Polled({ path, api, title }: { path: string; api: LauncherApi; title?: string }) {
  return <Card path={path} api={api} state={useDevServer(path, api)} title={title} />;
}

function Card({ path, api, state, title }: { path: string; api: LauncherApi; state: DevServerState; title?: string }) {
  const { view, acting, error, act } = state;
  const [open, setOpen] = useState(false);
  const logId = useId();
  const s = view?.state ?? "stopped";
  const crashed = s === "crashed";
  const mark = crashed ? "error" : s === "starting" || !view ? "busy" : s === "stopped" ? "unknown" : undefined;
  const idle = acting === null && view !== null;

  return (
    <div className="ipl-dev" data-state={view ? s : "unknown"} data-testid="devserver-card">
      {title ? <h3 className="ipl-dev-title">{title}</h3> : null}
      <div className="ipl-dev-line">
        <span className="ip-live" data-state={mark} aria-hidden="true" />
        {/* A crash is announced at once; the other states politely. */}
        <p className="ipl-dev-status" role={crashed ? "alert" : "status"} data-testid="devserver-status">
          {statusLine(view)}
        </p>
      </div>
      {crashed && view?.fix ? <p className="ipl-dev-note">{view.fix}</p> : null}
      {view?.toolchain && s !== "stopped" ? (
        <p className="ipl-dev-note" data-testid="devserver-toolchain">
          {toolchainLine(view.toolchain)}
          {view.toolchain.note ? <span data-testid="devserver-toolchain-note">. {view.toolchain.note}</span> : null}
        </p>
      ) : null}
      {s === "running" && view?.url ? (
        <a className="ipl-dev-url" href={view.url} target="_blank" rel="noreferrer" data-testid="devserver-url">
          {view.url}
        </a>
      ) : null}
      {error ? (
        <p className="ipl-dev-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="ipl-dev-actions">
        {s === "stopped" ? (
          <button type="button" className="ip-toggle" disabled={!idle} onClick={() => void act("start")}>
            Start
          </button>
        ) : null}
        {s === "starting" || s === "running" ? (
          <button type="button" className="ip-toggle" disabled={!idle} onClick={() => void act("stop")}>
            Stop
          </button>
        ) : null}
        {s !== "stopped" ? (
          <button type="button" className="ip-toggle" disabled={!idle} onClick={() => void act("restart")}>
            Restart
          </button>
        ) : null}
        <button type="button" className="ip-cancel ipl-dev-details" aria-expanded={open} aria-controls={logId} onClick={() => setOpen((o) => !o)}>
          Details
        </button>
      </div>
      <div id={logId} hidden={!open}>
        {open ? <Log path={path} api={api} /> : null}
      </div>
    </div>
  );
}
