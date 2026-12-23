/**
 * The new editor's composer, from the host (#609, part 3; master doc › Canvas screens › E10 Composer, CM-8, CM-10,
 * CM-3c, state 5 "No agent yet"). It gives the composer what only the host knows:
 *
 * - `prompt` (CM-10), only while an agent is connected: the fake agent, or a signed-in one (EditorHost's `GET /api/setup`). Left
 *   out, the composer shows its no-agent state and commands and Go to still work.
 * - A selected element (CM-4) is edited where the overlay found it written (its `data-inspa-src`, or its use for a
 *   component instance). A frame is its page (SR-3, #1140): the route's page from discovery (`GET /api/routes`,
 *   `page`), else the first element the screen draws in a file of its own (not the shell every screen shares), sent
 *   with `screen` so the server scopes the run to that page. A screen with no page of its own fails visibly as its own
 *   run card that says so; no made-up location is ever sent.
 * - Each prompt goes to the runs queue as `inspa:prompt` (hostRuns.ts), one per target, so the runs pill shows it at
 *   once, with the frame's route. The screen's name and the picked mentions (CM-5) travel as context lines the agent
 *   reads after the prompt (the card shows only the prompt), until the edit request has fields for them.
 * - `mentionables` (CM-3c): the project's tokens and components, fetched once.
 * - `offline` (CM-1, CM-10): the browser's own online state (`navigator.onLine` and its `online` / `offline` events).
 *   While offline the composer queues prompts locally and sends them, in order, when the connection is back.
 *
 * The permission mode and ×3 ride with each prompt: hostRuns sends the mode as the run's leash in its own request
 * (`POST /api/edit` or `/api/variants { mode }`), never touching `.inspa/controls.json`; ×3 goes to `/api/variants` and
 * draws the options as frames.
 */
import {
  prototypeOfChat,
  prototypes,
  SOLO,
  toast,
  type ComposerCommands,
  type ComposerPrompt,
  type DocStore,
  type Mention,
  type RunsHost,
} from "@inspa/editor";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AppRoute, InspaApi } from "../api.js";
import { editTarget } from "../protocol.js";
import { makeScreenPage, type MadePage } from "../modes/screenPages.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

/** Whether the agent can take a prompt: the fake agent has no sign-in; a real one must be signed in. */
export function agentConnected(setup: AgentSetup | null): boolean {
  if (!setup?.agent) return false;
  return setup.signIn === null || setup.signIn.signedIn;
}

/** The composer's agent id for the server's agent ("openai" runs Codex); unknown agents are left to the picker. */
export function composerAgentOf(agent: string): string | undefined {
  if (agent === "claude") return "claude";
  if (agent === "openai" || agent === "codex") return "codex";
  if (agent === "cursor") return "cursor";
  return undefined;
}

/**
 * SR-3: where a screen's page is written, from route discovery (SR-1's `AppRoute.page`): `file:line` of the component
 * that draws the route, exact match. Never the line that declares the route (the router, usually App.tsx): an edit
 * anchored there changed the whole app. Null when discovery found no page (links-only routers).
 */
export function pageSrc(routes: readonly AppRoute[], route: string): string | null {
  const r = routes.find((x) => x.path === route && x.page?.file);
  return r?.page ? `${r.page.file}:${Math.max(1, r.page.line || 1)}` : null;
}

/** The file of a `data-inspa-src` (`src/a.tsx:12:5`, with or without a column or a `#token`). */
export function srcFile(src: string): string {
  return src.split("#")[0]!.replace(/:\d+(?::\d+)?$/, "");
}

/**
 * SR-3's runtime fallback (research screen-routing.md §3.2), for a route discovery gave no page: the screen's **shell**
 * is the files every live screen draws (with one screen, the files that declare routes and their layouts); its **own**
 * files are the rest of what it draws. Its page is the own file named for the screen (`/invoices` → InvoicesPage.tsx),
 * then one named as a page, then the first in document order (a component only this screen uses, such as a Button,
 * can come before the page's own markup). Null when the screen draws nothing of its own (a placeholder): it has no
 * page yet.
 */
export function ownPage(
  srcs: Readonly<Record<string, readonly string[]>>,
  frameId: string,
  liveIds: readonly string[],
  routes: readonly AppRoute[] = [],
  screen: { name: string; route: string } = { name: "", route: "" },
): { src: string; own: string[] } | null {
  const { name, route } = screen;
  const mine = srcs[frameId];
  if (!mine?.length) return null;
  const others = liveIds.filter((id) => id !== frameId && srcs[id]?.length);
  const shell = new Set<string>();
  for (const r of routes) {
    if (r.file && r.source !== "file") shell.add(r.file);
    for (const l of r.layouts ?? []) shell.add(l);
  }
  if (others.length) {
    const files = (id: string) => new Set(srcs[id]!.map(srcFile));
    const sets = others.map(files);
    for (const f of files(frameId)) if (sets.every((set) => set.has(f))) shell.add(f);
  }
  const own = [...new Set(mine.map(srcFile))].filter((f) => f && !shell.has(f));
  if (!own.length) return null;
  const words = [name, route.split("/").filter(Boolean).pop() ?? ""].map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "")).filter(Boolean);
  const rank = (f: string) => {
    const base = (f.split("/").pop() ?? f).toLowerCase().replace(/[^a-z0-9]/g, "");
    return (words.some((w) => base.includes(w)) ? 2 : 0) + (base.includes("page") ? 1 : 0);
  };
  const page = own.reduce((best, f) => (rank(f) > rank(best) ? f : best), own[0]!);
  return { src: mine.find((x) => srcFile(x) === page)!, own };
}

/** The run card's words for a screen with no page of its own (SR-3; SR-6 later offers Make it a page). */
export function noPageYet(screen: { name: string; route: string }): string {
  return `This screen has no page of its own yet: everything ${screen.name} (${screen.route}) shows is shared with the other screens, so nothing was changed.`;
}

/** SR-6, a hand-rolled router: the run the no-router toasts offer (Make it real, Make it a page), about the app's router and the new page only. */
export function askAgentForPage(name: string, route: string, target: EventTarget | undefined = globalThis.window): void {
  const detail: PromptDetail = {
    prompt: `Add a ${name} page at ${route || `/${name.toLowerCase()}`}, and show it at that route where this app switches its pages`,
    target: { kind: "open" },
    context: "Change only the file that switches between the app's pages and the new page's own file.",
  };
  target?.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
}

/**
 * SR-3 / SR-6 Make it a page (#1386) on run `id`'s no-page card: the daemon writes the screen's page and points its
 * declared route at it, one step (`POST /api/drafts/make-page` with `existing`, #1462). The card says it is busy while
 * asked; a refusal stays on the card in the daemon's own words (a hand-rolled router also offers the agent, as Make it
 * real does); done, the card goes and the toast says so, offering to send the prompt again (now about its page).
 */
export async function makeItAPage(
  id: string,
  store: RunsHost["store"],
  opts: { resend?: () => void; askAgent?: (name: string, route: string) => void; make?: typeof makeScreenPage } = {},
): Promise<MadePage | null> {
  const run = store.getState().runs.find((r) => r.id === id);
  const screen = run?.noPage;
  if (!screen || screen.busy) return null;
  store.getState().patch(id, { noPage: { ...screen, busy: true }, needsError: undefined });
  // `existing` (#1462): the route is declared already; the daemon points it at the new page instead of adding one.
  const input = { name: screen.name, route: screen.route, existing: true as const };
  const made = await (opts.make ?? makeScreenPage)(input);
  if (!made.ok) {
    store.getState().patch(id, { noPage: { name: screen.name, route: screen.route }, needsError: made.error });
    const ask = opts.askAgent;
    if (made.reason === "no-router" && ask) toast(made.error, { action: { label: "Ask the agent", run: () => ask(screen.name, screen.route) } });
    return made;
  }
  store.getState().remove(id);
  store.getState().say(made.message);
  const resend = opts.resend;
  toast(made.message, resend ? { action: { label: "Send it again", run: resend } } : undefined);
  return made;
}

/**
 * What the agent reads after the prompt (the run card shows only the prompt): the screen it is about, since the source
 * location is its page and the agent should know which screen that page draws, CM-5's picked mentions (not @agent) and CM-6's
 * (Drawn layers selected on the canvas are added to the prompt's text by the composer.)
 */
export function promptContext(screen: { name: string; route: string }, mentions: readonly Mention[]): string {
  const ctx = mentions.filter((m) => m.kind !== "agent");
  const lines = [`Screen: ${screen.name} (${screen.route})`];
  if (ctx.length) lines.push(`Context: ${ctx.map((m) => `${m.kind} ${m.id}`).join(", ")}`);
  return lines.join("\n");
}

/**
 * What an open run's agent reads after the prompt (#1134): only what the target can't say, the draft it was sent on and
 * the picked mentions. The screens go in the target and the daemon adds the project's, so they are not listed here (a
 * screen's name in the prompt is how the agent tells which one is meant).
 */
export function openContext(about: { name: string } | undefined, mentions: readonly Mention[]): { context?: string } {
  const ctx = mentions.filter((m) => m.kind !== "agent");
  const lines = [
    ...(about ? [`Selected: ${about.name} (a draft with no code yet).`] : []),
    ...(ctx.length ? [`Context: ${ctx.map((m) => `${m.kind} ${m.id}`).join(", ")}`] : []),
  ];
  return lines.length ? { context: lines.join("\n") } : {};
}

/** An open run's target (#1134): the routes of the screens on the canvas, in canvas order (drafts and options left out). */
export function openTargetFor(frames: ReadonlyArray<{ id: string; route: string; draft?: boolean }>): NonNullable<PromptDetail["target"]> {
  const visible = [
    ...new Set(frames.filter((f) => !f.draft && !f.id.startsWith("option-") && f.route.startsWith("/") && !f.route.startsWith("//")).map((f) => f.route)),
  ].slice(0, 40);
  return { kind: "open", ...(visible.length ? { visible } : {}) };
}

/** A whole screen as the edit's selection: its route's source location, no element (the server reads only `src`). */
export function screenSelection(src: string, screen: { name: string; w: number; h: number }): PromptDetail["selection"] {
  return {
    src,
    source: null,
    component: "",
    tag: "",
    props: {},
    rect: { x: 0, y: 0, width: screen.w, height: screen.h },
    label: screen.name,
    text: "",
  };
}

/**
 * CM-4: a selected element as the edit's selection, where the overlay found it written. A component instance the page
 * stamped with its use is edited at that use, this one only (`scope: "instance"`); the definition rides along.
 */
export function elementSelection(el: NonNullable<ComposerPrompt["target"]["element"]>): PromptDetail["selection"] {
  return editTarget(
    {
      src: el.src,
      source: null,
      component: el.isComponent ? el.name : "",
      tag: el.isComponent ? "" : el.name,
      props: {},
      rect: {
        x: el.box.x,
        y: el.box.y,
        width: el.box.width,
        height: el.box.height,
      },
      label: el.name,
      text: "",
      ...(el.usage ? { usage: el.usage } : {}),
    },
    "instance",
  );
}

/** What rides with a prompt beside its target: the leash, the reference images, the drawn marks and ×3. */
function promptExtras(p: ComposerPrompt): Partial<PromptDetail> {
  return {
    mode: p.mode,
    ...(p.images?.length ? { images: p.images as NonNullable<PromptDetail["images"]> } : {}),
    // CM-6 (#1515): the marks drawn over the target's screen, or over the live screens with nothing selected.
    ...(p.marks?.length ? { marks: p.marks } : {}),
    ...(p.x3 ? { x3: true } : {}),
    // RN-11: the frame the check pass renders the step in (its size, states and the screens Used on names).
    ...(p.view ? { view: p.view } : {}),
  };
}

/** The words ask for the prototype to go into the app, and nothing else. */
export const asksToAdd = (text: string): boolean =>
  /^\s*(ok(ay)?|yes|great|perfect)?[,. ]*(please )?(add|put) (it|this|the prototype)( (in|into|to) (the|my) app)?( now)?( please)?[.!]?\s*$/i.test(text);

let failSeq = 0;
/** The prompts the composer itself refused, by their failed card's id, so Retry can send them again (the host's retry event). */
const composerFailed = new Map<string, ComposerPrompt>();
export const RETRY_EVENT = "inspa:retry-prompt";
/** SR-3 / SR-6 Make it a page on a no-page card (hostRuns' `makePage` command): `{ id }` of the failed card. */
export const MAKE_PAGE_EVENT = "inspa:make-page";

export interface ComposerHostDeps {
  api: Pick<InspaApi, "getRoutes" | "getTokens" | "getComponents">;
  doc: Pick<DocStore, "getState">;
  runs: Pick<RunsHost, "store" | "chats">;
  /** Where a prompt goes; the window event hostRuns listens to unless a test says otherwise. */
  dispatch?: (d: PromptDetail) => void;
}

/** SR-3: how long a whole-screen prompt waits for its frames to report what they draw (`inspa:page-srcs`). */
export const SRCS_WAIT_MS = 3000;

const srcsOf = (p: ComposerPrompt): Readonly<Record<string, readonly string[]>> => p.pageSrcsNow?.() ?? p.pageSrcs ?? {};

/**
 * The page srcs for a whole-screen prompt: the live ones when the composer passed a reader, polled until each of `ids`
 * has reported (or `until`); else the snapshot the prompt was sent with.
 */
async function settledSrcs(p: ComposerPrompt, ids: readonly string[], until: number): Promise<Readonly<Record<string, readonly string[]>>> {
  let srcs = srcsOf(p);
  while (p.pageSrcsNow && Date.now() < until && ids.some((id) => !srcs[id]?.length)) {
    await new Promise((r) => setTimeout(r, 50));
    srcs = srcsOf(p);
  }
  return srcs;
}

/** The composer's `prompt` for a connected agent. */
export function createPrompt({ api, doc, runs, dispatch = sendEvent }: ComposerHostDeps): NonNullable<ComposerCommands["prompt"]> {
  let routes: Promise<readonly AppRoute[]> | null = null;
  const routeList = () =>
    (routes ??= (api.getRoutes?.() ?? Promise.resolve({ routes: [] as AppRoute[] })).then(
      (l) => l.routes,
      () => {
        routes = null;
        return [];
      },
    ));
  const freshRoutes = () => {
    routes = null;
    return routeList();
  };
  const fail = (prompt: string, error: string, from?: ComposerPrompt, noPage?: { name: string; route: string }) => {
    const id = `run-fail-${Date.now().toString(36)}-${++failSeq}`;
    if (from) composerFailed.set(id, from);
    runs.store.getState().add({
      id,
      prompt,
      state: "failed",
      by: SOLO,
      at: Date.now(),
      endedAt: Date.now(),
      error,
      ...(noPage ? { noPage } : {}),
    });
  };

  const send = async (p: ComposerPrompt): Promise<void> => {
    // "Add it to my app", said in a prototype's chat, is the button.
    const about = p.prototype && prototypeOfChat(prototypes.getState().list, runs.chats?.store.getState().openId ?? null);
    if (about && asksToAdd(p.text)) return prototypes.setState({ adding: about.slug });
    const frame = p.target.frameId ? doc.getState().frames.find((f) => f.id === p.target.frameId) : undefined;
    if (!frame || frame.draft || !frame.route) {
      // #1134: no screen to change (nothing selected, or a draft with no route) is an open run: the agent gets the
      // project's screens from the daemon, the ones on the canvas here, and plans what to change before it edits.
      // Never refused here: an app with no routes file still runs (the daemon scopes it to the app's entry).
      return dispatch({
        prompt: p.text,
        target: openTargetFor(doc.getState().frames),
        ...openContext(frame, p.mentions),
        ...(p.prototype ? { prototype: true } : {}),
        ...promptExtras(p),
      });
    }
    // A prototype changes no page: it is told which one it is about, and the agent writes a page of its own.
    if (p.prototype)
      return dispatch({
        prompt: p.text,
        target: openTargetFor(doc.getState().frames),
        context: [
          promptContext({ name: frame.name, route: frame.route }, p.mentions),
          ...(p.target.element ? [`Element: ${p.target.element.name} (${p.target.element.src.split("#")[0]})`] : []),
        ].join("\n"),
        route: frame.route,
        prototype: true,
        ...promptExtras(p),
      });
    // SR-3: the page the frame shows now (Interact followed a link): prompts are about it, until Keep makes it the route.
    const route = p.landed?.startsWith("/") ? p.landed : frame.route;
    const screen = { name: frame.name, route };
    // CM-4: an element is edited where it is written; no route lookup.
    const el = p.target.element;
    if (el)
      return dispatch({
        prompt: p.text,
        selection: elementSelection(el),
        context: promptContext(screen, p.mentions),
        route,
        ...promptExtras(p),
      });
    // SR-3: a whole screen is its page: where discovery says the route's component is written, else the runtime
    // fallback (its own files, past the shell every screen shares). The server scopes the run to it (`screen`).
    const live = doc
      .getState()
      .frames.filter((f) => !f.draft && f.route && !f.id.startsWith("option-"))
      .map((f) => f.id);
    // A frame reports what it draws a moment after it draws: a prompt sent before then waits for it (bounded), so it
    // is anchored on the page and not on where its component is declared, or on the shell every screen shares.
    const until = Date.now() + SRCS_WAIT_MS;
    const [all, mine] = await Promise.all([routeList(), settledSrcs(p, [frame.id], until)]);
    // The page's first element the frame draws (a JSX location the edit can anchor on), else where its component is declared.
    // A route the list had with no page may have one now (Make it a page, a run that wrote it): asked once more.
    const declared = pageSrc(all, route) ?? (all.some((r) => r.path === route) ? pageSrc(await freshRoutes(), route) : null);
    const pageFile = declared ? srcFile(declared) : null;
    const found = declared ? ((mine[frame.id] ?? []).find((x) => srcFile(x) === pageFile) ?? declared) : null;
    // The runtime fallback tells the screen's own files from the shell by the other screens': it needs theirs too.
    const fallback = found ? null : ownPage(await settledSrcs(p, live, until), frame.id, live, all, screen);
    const src = found ?? fallback?.src;
    // A page that is only its picture (zoomed out) says nothing about what it draws: the agent is told which page it is
    // and finds the file, as with nothing picked.
    if (!src && !srcsOf(p)[frame.id]?.length)
      return dispatch({ prompt: p.text, target: openTargetFor(doc.getState().frames), context: promptContext(screen, p.mentions), ...promptExtras(p) });
    if (!src) return fail(p.text, noPageYet(screen), p, screen);
    dispatch({
      prompt: p.text,
      selection: screenSelection(src, frame),
      context: promptContext(screen, p.mentions),
      route,
      screen: { route, page: srcFile(src), ...(fallback ? { own: fallback.own } : {}) },
      ...promptExtras(p),
    });
  };
  return send;
}

function sendEvent(detail: PromptDetail): void {
  window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
}

/** CM-8: today's agent spend, the dollars the session's steps recorded today (`usage.costUsd`); null when the agent reports none. */
export function spendToday(steps: ReadonlyArray<{ at?: string; usage?: { costUsd?: number } }>, now = new Date()): number | null {
  const day = now.toDateString();
  let sum = 0;
  let any = false;
  for (const s of steps) {
    const c = s.usage?.costUsd;
    if (typeof c === "number" && s.at && new Date(s.at).toDateString() === day) {
      sum += c;
      any = true;
    }
  }
  return any ? sum : null;
}

/** CM-11 / CM-3b: the project's skills (`GET /api/skills`), listed after the commands when / is typed. */
export async function hostSkills(
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): Promise<Array<{ name: string; description: string; source: "project" | "team" }>> {
  try {
    const res = await fetchImpl("/api/skills");
    if (!res.ok) return [];
    const body = (await res.json()) as {
      skills?: Array<{
        name: string;
        description: string;
        source: "project" | "team";
      }>;
    };
    return Array.isArray(body.skills) ? body.skills : [];
  } catch {
    return [];
  }
}

/** CM-3c: the project's tokens and components, for the @ list. */
export async function hostMentionables(api: ComposerHostDeps["api"]): Promise<Mention[]> {
  const [tokens, components] = await Promise.all([
    api.getTokens
      ? api.getTokens().then(
          (l) => l.tokens,
          () => [],
        )
      : Promise.resolve([]),
    api.getComponents ? api.getComponents().catch(() => []) : Promise.resolve([]),
  ]);
  return [
    ...tokens.map(
      (t): Mention => ({
        kind: "token",
        id: t.name,
        label: t.name,
      }),
    ),
    ...components.map(
      (c): Mention => ({
        kind: "component",
        id: c.name,
        label: c.name,
      }),
    ),
  ];
}

/** CM-1 / CM-10: whether the browser says it is offline. A host without `navigator` (tests, SSR) is online. */
export function isOffline(nav: { onLine?: boolean } | undefined = typeof navigator === "undefined" ? undefined : navigator): boolean {
  return nav?.onLine === false;
}

function subscribeOnline(cb: () => void): () => void {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

/** The browser's offline state, re-rendering only when it flips (rare, so the commands object may change then). */
export function useOffline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => isOffline(),
    () => false,
  );
}

/** What the composer needs from `GET /api/setup`: which agent, and whether it is signed in. */
export interface AgentSetup {
  agent: string;
  signIn: { signedIn: boolean; fix?: string } | null;
}

/**
 * The host's composer commands, spread into `<Editor commands>`. `setup` is EditorHost's own `GET /api/setup` answer
 * (null until it arrives): the hook never asks a second time, so the composer flips to connected in the render that
 * learns the agent, not in a later one of its own.
 */
export function useHostComposer(api: InspaApi, doc: DocStore, runs: RunsHost, setup: AgentSetup | null, recheck?: () => void): ComposerCommands {
  // Kept in a ref, read when the @ list opens: their arrival re-renders nothing (the editor's commands stay the same
  // object, so nothing under them churns while the canvas loads).
  // An @ list already open when they land is told (`onMentionables`), and re-reads them itself.
  const mentions = useRef<readonly Mention[]>([]);
  const mentionsLanded = useRef(new Set<() => void>());
  useEffect(() => {
    let live = true;
    void hostMentionables(api).then((m) => {
      if (!live) return;
      mentions.current = m;
      for (const on of [...mentionsLanded.current]) on();
    });
    return () => {
      live = false;
    };
  }, [api]);
  const connected = agentConnected(setup);
  const agent = setup ? composerAgentOf(setup.agent) : undefined;
  const prompt = useMemo(() => (connected ? createPrompt({ api, doc, runs }) : undefined), [connected, api, doc, runs]);
  const offline = useOffline();
  const [skills, setSkills] = useState<Awaited<ReturnType<typeof hostSkills>>>([]);
  const [spend, setSpend] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void hostSkills().then((l) => live && setSkills(l));
    return () => {
      live = false;
    };
  }, []);
  // Today's spend: read on open and again each time a run lands (its step carries the cost).
  const landed = useSyncExternalStore(
    runs.store.subscribe,
    () => runs.store.getState().runs.filter((r) => r.state === "landed").length,
    () => 0,
  );
  useEffect(() => {
    let live = true;
    void fetch("/api/session")
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { session?: { steps?: Parameters<typeof spendToday>[0] } } | null) => live && setSpend(spendToday(b?.session?.steps ?? [])))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [landed]);
  // Retry on a card for a prompt the composer itself refused (no screen, no source): send that prompt again.
  useEffect(() => {
    if (!prompt) return;
    const on = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id ?? "";
      const p = composerFailed.get(id);
      if (!p) return;
      composerFailed.delete(id);
      runs.store.getState().remove(id);
      void prompt(p);
    };
    window.addEventListener(RETRY_EVENT, on);
    return () => window.removeEventListener(RETRY_EVENT, on);
  }, [prompt, runs]);
  // SR-3 / SR-6 Make it a page on a no-page card; done, its toast sends the same prompt again (now about the new page).
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id ?? "";
      const p = composerFailed.get(id);
      void makeItAPage(id, runs.store, {
        askAgent: askAgentForPage,
        ...(p && prompt ? { resend: () => void prompt(p) } : {}),
      }).then((made) => {
        if (made?.ok) composerFailed.delete(id);
      });
    };
    window.addEventListener(MAKE_PAGE_EVENT, on);
    return () => window.removeEventListener(MAKE_PAGE_EVENT, on);
  }, [prompt, runs]);
  const signInFix = setup?.signIn && !setup.signIn.signedIn ? setup.signIn.fix : undefined;
  return useMemo<ComposerCommands>(
    () => ({
      ...(prompt ? { prompt } : {}),
      ...(prompt && agent ? { connectedAgents: [agent] } : {}),
      ...(offline ? { offline } : {}),
      ...(signInFix ? { signInFix } : {}),
      ...(skills.length ? { skills } : {}),
      ...(spend !== null ? { agentSpend: { today: spend } } : {}),
      ...(signInFix && recheck ? { recheckAgent: recheck } : {}),
      // #1442: Sign in runs the agent's own login through the daemon, then reads the sign-in again.
      ...(signInFix && setup?.agent && api.signInAgent
        ? {
            signIn: async (apiKey?: string) => {
              try {
                await api.signInAgent!(setup.agent!, apiKey);
              } finally {
                recheck?.();
              }
            },
          }
        : {}),
      mentionables: () => mentions.current,
      onMentionables: (changed: () => void) => {
        const set = mentionsLanded.current;
        set.add(changed);
        return () => {
          set.delete(changed);
        };
      },
      // CM-3a: the selection as rendered, shot by the daemon's screenshot browser (`POST /api/export-image`).
      ...(api.exportImage
        ? {
            screenshot: (t: { frameId: string | null; element?: { src: string; usage?: string } }) => {
              const f = t.frameId ? doc.getState().frames.find((x) => x.id === t.frameId) : undefined;
              return api.exportImage!({
                scale: 1,
                ...(f?.route ? { route: f.route } : {}),
                ...(t.element
                  ? {
                      src: t.element.src,
                      ...(t.element.usage ? { usage: t.element.usage } : {}),
                    }
                  : {}),
                ...(f ? { width: f.w, height: f.h } : {}),
              });
            },
          }
        : {}),
    }),
    [prompt, agent, offline, signInFix, recheck, skills, spend, api, doc, setup?.agent],
  );
}
