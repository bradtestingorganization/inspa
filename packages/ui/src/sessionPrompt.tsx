/**
 * Asking from the canvas home (#1358, ui-revamp §11.4): a session-level prompt plans first, then
 * runs one scoped edit per screen; a screen-level prompt (one screen selected) runs on that screen.
 * The model and how a run works are in `./sessionPlan.ts`; the bar that shows it is `./OmnibarBar.tsx`.
 *
 * - {@link LayerScan}: asks each page for its layers in one hidden frame (the file found).
 * - {@link SessionPlanSheet}: the plan list. A checkbox per screen (ticked) with its file; the
 *   designer unticks, then Run. "Make a new screen instead" is here too: it replaces the old
 *   + New screen form, and the words are never used to guess which of the two was meant (§11.3).
 * - {@link useSessionPrompt}: the plan, the run (one edit after the other, Cancel), what landed,
 *   and prompts queued while a run is going (#733).
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeEvent, type FileDiff, type InspaApi, parseDiffs, parseFindings } from "./api.js";
import type { Screen } from "./canvasModel.js";
import { DiffDialog } from "./DiffViewer.js";
import { Dialog } from "./kit/Dialog.js";
import type { OmnibarAsk, OmnibarLevel } from "./palette/omnibar.js";
import { type EditSelection, type LayerNode, PROTOCOL_VERSION } from "./protocol.js";
import { landedText, nearestPages, type PageTarget, pageTargets, type PlanPage, planPages, refreshTarget, type RunPage, runningText, workingScreens } from "./sessionPlan.js";
import { routePath } from "./sessionScreens.js";
import type { SketchAttachment } from "./sketchImage.js";

/** How long a page gets to load and answer before the scan moves on (ms). */
export const LAYER_SCAN_TIMEOUT_MS = 8000;
/** A page's layers are taken once they have been still this long (lists that render after a fetch are caught), in ms. */
export const LAYER_SCAN_SETTLE_MS = 350;
/** Most pages one plan lists. */
export const MAX_PLAN_PAGES = 24;
/** For a one-screen prompt: how many other pages are asked too, so the app's shell can be told from the page. */
const SCAN_NEIGHBOURS = 2;

function urlFor(appUrl: string, route: string): string {
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return appUrl;
  }
}

export type PageTrees = Record<string, LayerNode[] | undefined>;

/** Asks each page for its layers, one at a time, in one hidden frame. A page that doesn't answer is skipped. */
export function LayerScan({ appUrl, routes, onDone }: { appUrl: string; routes: readonly string[]; onDone: (trees: PageTrees) => void }) {
  const [at, setAt] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const trees = useRef<PageTrees>({});
  const done = useRef(onDone);
  done.current = onDone;
  const route = routes[at];
  useEffect(() => {
    if (route === undefined) {
      done.current(trees.current);
      return;
    }
    const path = routePath(route) ?? route;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const next = () => setAt((i) => i + 1);
    const giveUp = setTimeout(next, LAYER_SCAN_TIMEOUT_MS);
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown; nodes?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || e.source !== frame.current?.contentWindow) return;
      if (msg.type === "inspa:ready") frame.current?.contentWindow?.postMessage({ type: "inspa:get-tree", version: PROTOCOL_VERSION }, "*");
      else if (msg.type === "inspa:tree" && Array.isArray(msg.nodes)) {
        // The overlay sends the tree again after every DOM change: take it once it stops changing.
        if (msg.nodes.length) trees.current = { ...trees.current, [path]: msg.nodes as LayerNode[] };
        if (settle !== undefined) clearTimeout(settle);
        settle = setTimeout(() => {
          if (!trees.current[path]) return; // still empty: keep waiting, up to the timeout
          clearTimeout(giveUp);
          next();
        }, LAYER_SCAN_SETTLE_MS);
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(giveUp);
      if (settle !== undefined) clearTimeout(settle);
    };
  }, [route, at]);
  if (route === undefined) return null;
  return <iframe key={at} ref={frame} className="ip-canvas-scan" data-testid="canvas-layer-scan" data-route={route} src={urlFor(appUrl, route)} title="Finding the screen's file" aria-hidden="true" tabIndex={-1} />;
}

/**
 * A page of the plan with the file found for it (`null` = not found; `undefined` = still looking).
 * `sameAs`: an earlier page of the plan is written by the same code, so that page's edit changes this one too.
 */
export type PlannedPage = PlanPage & { target?: PageTarget | null; sameAs?: string };

export interface SessionPlanSheetProps {
  prompt: string;
  pages: readonly PlannedPage[];
  /** The files are still being looked for. */
  scanning: boolean;
  /** A run is going: this one will wait for it. */
  queued?: boolean;
  /** Offer "Make a new screen instead" (the agent can write a prototype page). */
  canNewScreen?: boolean;
  onRun: (paths: string[]) => void;
  onNewScreen?: () => void;
  onCancel: () => void;
}

/** The plan list (§11.4): the screens the prompt would change, a checkbox each (ticked), and the file found. */
export function SessionPlanSheet({ prompt, pages, scanning, queued, canNewScreen, onRun, onNewScreen, onCancel }: SessionPlanSheetProps) {
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const runnable = pages.filter((p) => p.target && !off.has(p.path));
  const run = useRef<HTMLButtonElement>(null);
  const n = runnable.length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={pages.length ? "Screens this would change" : "No screens to change yet"}
      description={
        <>
          <span className="ip-omni-quote" data-testid="plan-prompt">{`"${prompt}"`}</span>
          {pages.length ? " runs once on each ticked screen. Each is one change in the session, so each can be undone alone." : " has no screen to run on: the canvas is empty."}
        </>
      }
      className="ip-plan"
      initialFocus={run}
      onSubmit={(e) => {
        e.preventDefault();
        if (n && !scanning) onRun(runnable.map((p) => p.path));
      }}
      data-testid="session-plan"
    >
      {pages.length > 0 && (
        <ul className="ip-plan-list" aria-label="Screens to change">
          {pages.map((p) => {
            const found = p.target;
            return (
              <li key={p.path} className="ip-plan-row" data-testid="plan-row" data-path={p.path} data-state={found ? "found" : p.sameAs ? "same" : found === null ? "missing" : "looking"}>
                <label>
                  <input type="checkbox" checked={!!found && !off.has(p.path)} disabled={!found} onChange={(e) => setOff((cur) => new Set(e.target.checked ? [...cur].filter((x) => x !== p.path) : [...cur, p.path]))} />
                  <span className="ip-plan-title">{p.title}</span>
                  {p.screens.length > 1 && <span className="ip-plan-count">{p.screens.length} screens</span>}
                </label>
                <span className="ip-plan-file" data-testid="plan-file">
                  {found ? found.file : p.sameAs ? `The same code as ${p.sameAs}: it changes with it` : found === null ? "Its file wasn't found: open the screen and ask there" : "Looking for its file…"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="ip-create-component-actions">
        <button type="button" className="ip-cancel" onClick={onCancel}>
          Cancel
        </button>
        {canNewScreen && onNewScreen && (
          <button type="button" className="ip-toggle" data-testid="plan-new-screen" onClick={onNewScreen} title="Your agent writes a new page from this description, built from the app's components. It stays a prototype until you hand it off.">
            Make a new screen instead
          </button>
        )}
        <button ref={run} type="submit" className="ip-submit" data-testid="plan-run" disabled={!n || scanning}>
          {scanning ? "Finding the files…" : `${queued ? "Queue for" : "Run on"} ${n} ${n === 1 ? "screen" : "screens"}`}
        </button>
      </div>
    </Dialog>
  );
}

/** What the resting bar shows (./OmnibarBar.tsx). */
export type BarState =
  | { state: "rest" }
  /** Finding the file of a one-screen prompt, before it runs. */
  | { state: "finding"; text: string }
  | { state: "running"; text: string; canCancel: boolean; queued: number; /** A new screen built from a sketch: its picture. */ thumb?: string }
  | { state: "landed"; text: string; ok: boolean; canView: boolean };

export interface SessionPromptOptions {
  api: InspaApi;
  appUrl: string | null | undefined;
  /** The canvas's screens. */
  screens: readonly Screen[];
  /** The agent wrote a new prototype page: put a screen for `route` on the canvas. */
  onNewScreen: (route: string) => void;
  /** An edit landed: the files changed (reload the frames, read the session again). */
  onChanged: () => void;
}

export interface SessionPrompt {
  /** Build a draft or sketch (Ink v8): the agent writes a new screen from this prompt (`name` names its page; `sketch` is sent as its picture). */
  buildScreen: (prompt: string, name?: string, sketch?: SketchAttachment) => void;
  /** The omnibar's "Ask the agent" on the canvas home. */
  ask: (ask: OmnibarAsk, screen: Screen | null) => void;
  /** Why asking can't run at this level right now, or null. */
  blocked: (level: OmnibarLevel, options: number) => string | null;
  bar: BarState;
  cancel: () => void;
  dismiss: () => void;
  viewChanges: () => void;
  /** The step under each screen being edited, by screen id. */
  working: Record<string, string>;
  /** The plan sheet, the layer scan and the changes dialog. */
  ui: ReactNode;
}

interface Plan {
  id: number;
  prompt: string;
  pages: PlannedPage[];
  /** A one-screen prompt: no sheet, it runs as soon as its file is found. */
  auto: boolean;
  /** The routes the scan asks (the plan's pages, plus neighbours for a one-screen prompt). */
  scan: string[];
  scanning: boolean;
}

type Job = { prompt: string; pages: Array<PlanPage & { target: PageTarget }> } | { prompt: string; newScreen: true; name?: string; sketch?: SketchAttachment };

/** The request's `sketch` for a Build from a sketch (the picture as base64 and its numbered blocks), or undefined. */
export function sketchRequest(sketch: SketchAttachment | undefined) {
  const img = sketch?.image;
  if (!img?.data) return undefined;
  return { mediaType: img.mediaType, data: img.data, ...(img.name ? { name: img.name } : {}), blocks: sketch!.blocks };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useSessionPrompt({ api, appUrl, screens, onNewScreen, onChanged }: SessionPromptOptions): SessionPrompt {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [run, setRun] = useState<{ prompt: string; pages: RunPage[]; newScreen?: boolean; thumb?: string } | null>(null);
  const [landed, setLanded] = useState<{ text: string; ok: boolean; diffs: FileDiff[]; prompt: string } | null>(null);
  const [queue, setQueue] = useState<Job[]>([]);
  const [diffOpen, setDiffOpen] = useState(false);
  const seq = useRef(0);
  const running = useRef<AbortController | null>(null);
  /** One page being asked for its layers again, just before its edit (an earlier edit may have moved its code). */
  const [rescan, setRescan] = useState<{ id: number; route: string; done: (trees: PageTrees) => void } | null>(null);
  const layersNow = useCallback(
    (route: string) =>
      new Promise<LayerNode[] | undefined>((resolve) => {
        setRescan({
          id: ++seq.current,
          route,
          done: (trees) => {
            setRescan(null);
            resolve(trees[routePath(route) ?? route]);
          },
        });
      }),
    [],
  );
  const live = useRef({ api, onNewScreen, onChanged, screens });
  live.current = { api, onNewScreen, onChanged, screens };

  const execute = useCallback(async (job: Job) => {
    const ctl = new AbortController();
    running.current = ctl;
    setLanded(null);
    setDiffOpen(false);
    const { api: client } = live.current;
    if ("newScreen" in job) {
      const sketch = sketchRequest(job.sketch);
      setRun({
        prompt: job.prompt,
        newScreen: true,
        ...(sketch ? { thumb: job.sketch!.image.src } : {}),
        pages: [{ path: "", title: "New screen", screens: [], status: "running", note: sketch ? "Your agent is writing the page from your sketch…" : "Your agent is writing the page…" }],
      });
      try {
        const made = await client.newPrototype!({ prompt: job.prompt, ...(job.name ? { name: job.name } : {}), ...(sketch ? { sketch } : {}) });
        live.current.onNewScreen(made.route);
        live.current.onChanged();
        setLanded({ text: `Made a new screen · ${made.route}`, ok: true, diffs: [], prompt: job.prompt });
      } catch (e) {
        setLanded({ text: `The new screen wasn't made · ${errorText(e)}`, ok: false, diffs: [], prompt: job.prompt });
      }
    } else {
      let pages: RunPage[] = job.pages.map((p) => ({ path: p.path, title: p.title, screens: p.screens, status: "waiting" }));
      const set = (i: number, next: RunPage) => {
        pages = pages.map((p, j) => (j === i ? next : p));
        setRun({ prompt: job.prompt, pages });
      };
      setRun({ prompt: job.prompt, pages });
      const diffs: FileDiff[] = [];
      for (let i = 0; i < job.pages.length; i++) {
        const page = job.pages[i]!;
        const base: RunPage = { path: page.path, title: page.title, screens: page.screens, status: "waiting" };
        if (ctl.signal.aborted) {
          set(i, { ...base, status: "skipped" });
          continue;
        }
        set(i, { ...base, status: "running", note: i ? "Finding its file again…" : "Starting your agent…" });
        try {
          // After the first edit the code may have moved: take this page's layer as it is now.
          const target = i ? refreshTarget(page.target, await layersNow(page.route)) : page.target;
          if (ctl.signal.aborted) {
            set(i, { ...base, status: "skipped" });
            continue;
          }
          const { file: _file, key: _key, ...selection } = target;
          const res = await client.edit(
            { selection: selection as unknown as EditSelection, prompt: job.prompt, route: page.route, view: page.view },
            {
              signal: ctl.signal,
              onEvent: (e) => {
                const text = describeEvent(e);
                if (text) set(i, { ...base, status: "running", note: text });
              },
            },
          );
          const findings = parseFindings(res.findings);
          diffs.push(...parseDiffs(res.diffs));
          set(i, { ...base, status: "done", ...(findings ? { off: findings.filter((f) => f.kind !== "client-boundary").length } : {}) });
          live.current.onChanged();
        } catch (e) {
          const stopped = ctl.signal.aborted || (e as { reason?: string }).reason === "cancelled";
          set(i, stopped ? { ...base, status: "skipped" } : { ...base, status: "failed", note: errorText(e) });
        }
      }
      setLanded({ text: landedText(pages), ok: pages.some((p) => p.status === "done"), diffs, prompt: job.prompt });
    }
    running.current = null;
    setRun(null);
  }, [layersNow]);

  // Prompts confirmed while a run was going wait their turn (#733).
  useEffect(() => {
    if (run || running.current || !queue.length) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    void execute(next!);
  }, [run, queue, execute]);

  const start = useCallback(
    (job: Job) => {
      if (running.current) setQueue((q) => [...q, job]);
      else void execute(job);
    },
    [execute],
  );

  const ask = useCallback((a: OmnibarAsk, screen: Screen | null) => {
    const all = live.current.screens;
    const one = a.level === "screen" && screen ? planPages([screen]) : null;
    if (one && !one.length) return setLanded({ text: "That screen shows the main branch, which isn't changed from here", ok: false, diffs: [], prompt: a.text });
    const pages = (one ?? planPages(all)).slice(0, MAX_PLAN_PAGES);
    // A one-screen prompt also asks a couple of other pages, to tell the app's shell from the page: the nearest routes,
    // which most likely share its layout (pages of another layout are not compared with it, see pageTargets).
    const neighbours = one?.[0] ? nearestPages(planPages(all), one[0].path, SCAN_NEIGHBOURS) : [];
    setPlan({ id: ++seq.current, prompt: a.text, pages, auto: !!one, scan: [...pages, ...neighbours].map((p) => p.route), scanning: pages.length > 0 });
  }, []);

  const onScanned = (trees: PageTrees) => {
    if (!plan || !plan.scanning) return;
    const targets = pageTargets(trees);
    // Two pages whose own layer is the same code (one component behind two URLs) are one edit: the first keeps it.
    const seen = new Map<string, string>();
    const pages: PlannedPage[] = plan.pages.map((p) => {
      const t = targets[p.path] ?? null;
      const first = t ? seen.get(t.src) : undefined;
      if (t && first !== undefined) return { ...p, target: null, sameAs: first };
      if (t) seen.set(t.src, p.title);
      return { ...p, target: t };
    });
    if (!plan.auto) return setPlan({ ...plan, pages, scanning: false });
    setPlan(null);
    const page = pages[0];
    if (page?.target) start({ prompt: plan.prompt, pages: [{ ...page, target: page.target }] });
    else setLanded({ text: `${page?.title ?? "That screen"} didn't answer, so its file wasn't found. Open the screen and ask there.`, ok: false, diffs: [], prompt: plan.prompt });
  };

  const blocked = useCallback(
    (_level: OmnibarLevel, options: number): string | null => {
      if (options > 1) return "Options need one element: open a screen and select it";
      if (!appUrl) return "Your app isn't running yet";
      return null;
    },
    [appUrl],
  );
  const cancel = useCallback(() => {
    running.current?.abort();
    setQueue([]);
    void live.current.api.cancelEdit?.().catch(() => undefined);
  }, []);

  const bar: BarState = run
    ? {
        state: "running",
        text: run.newScreen ? (run.thumb ? "Your agent is writing the new screen from your sketch…" : "Your agent is writing the new screen…") : runningText(run.pages),
        canCancel: !run.newScreen,
        queued: queue.length,
        ...(run.thumb ? { thumb: run.thumb } : {}),
      }
    : plan?.auto
      ? { state: "finding", text: `Finding the file for ${plan.pages[0]?.title ?? "the screen"}…` }
      : landed
        ? { state: "landed", text: landed.text, ok: landed.ok, canView: landed.diffs.length > 0 }
        : { state: "rest" };
  const working = useMemo(() => workingScreens(run?.pages), [run]);

  const ui = (
    <>
      {plan && plan.scanning && appUrl && <LayerScan key={plan.id} appUrl={appUrl} routes={plan.scan} onDone={onScanned} />}
      {rescan && appUrl && <LayerScan key={`again-${rescan.id}`} appUrl={appUrl} routes={[rescan.route]} onDone={rescan.done} />}
      {plan && !plan.auto && (
        <SessionPlanSheet
          key={plan.id}
          prompt={plan.prompt}
          pages={plan.pages}
          scanning={plan.scanning && !!appUrl}
          queued={!!run}
          canNewScreen={!!api.newPrototype}
          onRun={(paths) => {
            const pages = plan.pages.filter((p): p is PlanPage & { target: PageTarget } => !!p.target && paths.includes(p.path));
            setPlan(null);
            if (pages.length) start({ prompt: plan.prompt, pages });
          }}
          onNewScreen={() => {
            setPlan(null);
            start({ prompt: plan.prompt, newScreen: true });
          }}
          onCancel={() => setPlan(null)}
        />
      )}
      {diffOpen && landed && landed.diffs.length > 0 && <DiffDialog diffs={landed.diffs} title={`Changes from "${landed.prompt}"`} onClose={() => setDiffOpen(false)} />}
    </>
  );

  /** Build a draft or sketch (Ink v8): the agent writes a new screen from its prompt (and picture), queued like any session prompt. */
  const buildScreen = useCallback(
    (text: string, name?: string, sketch?: SketchAttachment) => start({ prompt: text, newScreen: true, ...(name ? { name } : {}), ...(sketch ? { sketch } : {}) }),
    [start],
  );
  return { ask, blocked, bar, cancel, dismiss: () => setLanded(null), viewChanges: () => setDiffOpen(true), working, ui, buildScreen };
}
