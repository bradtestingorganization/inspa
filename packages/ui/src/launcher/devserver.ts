/** The project's dev server as the launcher runs it (packages/cli/src/launcher/routes/devserver.ts), asked while it is on screen. */
import { useCallback, useEffect, useState } from "react";
import { useLauncher } from "./context.js";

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
const POLL_MS = 1000;
const POLL_BUSY_MS = 400;

const query = (path: string, more = "") => `?path=${encodeURIComponent(path)}${more}`;

export interface DevServerState {
  view: DevServerView | null;
  /** The action in flight, else null. */
  acting: DevServerAction | null;
  /** Why the launcher could not be asked, or refused the last action. */
  error: string | null;
  act(action: DevServerAction): Promise<void>;
}

/** The dev server of `path`, kept fresh while mounted. */
export function useDevServer(path: string): DevServerState {
  const { api } = useLauncher();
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

/** The last of what the app printed, secrets left out by the server, followed while mounted. */
export function useDevServerLog(path: string): string[] {
  const { api } = useLauncher();
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    let after = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const got = await api.get<{ lines: string[]; next: number }>(`${DEVSERVER_API}/logs${query(path, `&after=${after}`)}`);
        if (!live) return;
        after = got.next;
        if (got.lines.length) setLines((old) => [...old, ...got.lines].slice(-200));
      } catch {
        // the state above says when the launcher is not answering
      }
      if (live) timer = setTimeout(() => void ask(), POLL_BUSY_MS);
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, path]);
  return lines;
}
