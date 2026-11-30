/**
 * The new editor's composer, from the host (#609, part 3; master doc › Canvas screens › E10 Composer, CM-8, CM-10,
 * CM-3c, state 5 "No agent yet"). It gives the composer what only the host knows:
 *
 * - `prompt` (CM-10), only while an agent is connected: the fake agent, or a signed-in one (EditorHost's `GET /api/setup`). Left
 *   out, the composer shows its no-agent state and commands and Go to still work.
 * - A selected element (CM-4) is edited where the overlay found it written (its `data-inspa-src`, or its use for a
 *   component instance). A frame needs a source location for `POST /api/edit`, so its route is resolved to the file and
 *   line that declare it (`GET /api/routes`, exact match). A target that resolves to nothing fails visibly as its own
 *   run card with the reason; no made-up location is ever sent.
 * - Each prompt goes to the runs queue as `inspa:prompt` (hostRuns.ts), one per target, so the runs pill shows it at
 *   once, with the frame's route. The screen's name and the picked mentions (CM-5) travel as context lines the agent
 *   reads after the prompt (the card shows only the prompt), until the edit request has fields for them.
 * - `mentionables` (CM-3c): the project's tokens and components, fetched once.
 * - `offline` (CM-1, CM-10): the browser's own online state (`navigator.onLine` and its `online` / `offline` events).
 *   While offline the composer queues prompts locally and sends them, in order, when the connection is back.
 *
 * The permission mode and ×3 ride with each prompt: hostRuns sets `.inspa/controls.json` for the run (visualOnly,
 * approval.maxFiles) and puts the project's own back after; ×3 goes to `/api/variants` and draws the options as frames.
 */
import { SOLO, type ComposerCommands, type ComposerPrompt, type DocStore, type Mention, type RunsHost } from "@inspa/editor";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { AppRoute, InspaApi } from "../api.js";
import { editTarget } from "../protocol.js";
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
 * The source location `POST /api/edit` takes for a route: where the router or the file routes declare it. Exact match
 * only. A route known only from a link to it (`source: "link"`) gives nothing: that line is the link (a nav item), not
 * the screen, and an edit scoped to it would change the link.
 */
export function routeSrc(routes: readonly AppRoute[], route: string): string | null {
  const r = routes.find((x) => x.path === route && x.file && x.source !== "link");
  return r ? `${r.file}:${Math.max(1, r.line || 1)}` : null;
}

/**
 * What the agent reads after the prompt (the run card shows only the prompt): the screen it is about, since the source
 * location is where its route is declared and not the screen itself, and CM-5's picked mentions (not @agent).
 */
export function promptContext(screen: { name: string; route: string }, mentions: readonly Mention[]): string {
  const ctx = mentions.filter((m) => m.kind !== "agent");
  const lines = [`Screen: ${screen.name} (${screen.route})`];
  if (ctx.length) lines.push(`Context: ${ctx.map((m) => `${m.kind} ${m.id}`).join(", ")}`);
  return lines.join("\n");
}

/** A whole screen as the edit's selection: its route's source location, no element (the server reads only `src`). */
export function screenSelection(src: string, screen: { name: string; w: number; h: number }): PromptDetail["selection"] {
  return { src, source: null, component: "", tag: "", props: {}, rect: { x: 0, y: 0, width: screen.w, height: screen.h }, label: screen.name, text: "" };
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
      rect: { x: el.box.x, y: el.box.y, width: el.box.width, height: el.box.height },
      label: el.name,
      text: "",
      ...(el.usage ? { usage: el.usage } : {}),
    },
    "instance",
  );
}

/** What rides with a prompt beside its target: the leash, the reference images, ×3 and Plan first. */
function promptExtras(p: ComposerPrompt): Partial<PromptDetail> {
  return { mode: p.mode, ...(p.images?.length ? { images: p.images as NonNullable<PromptDetail["images"]> } : {}), ...(p.x3 ? { x3: true } : {}), ...(p.plan ? { plan: true } : {}) };
}

let failSeq = 0;

export interface ComposerHostDeps {
  api: Pick<InspaApi, "getRoutes" | "getTokens" | "getComponents">;
  doc: Pick<DocStore, "getState">;
  runs: Pick<RunsHost, "store">;
  /** Where a prompt goes; the window event hostRuns listens to unless a test says otherwise. */
  dispatch?: (d: PromptDetail) => void;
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
  const fail = (prompt: string, error: string) =>
    runs.store.getState().add({
      id: `run-fail-${Date.now().toString(36)}-${++failSeq}`,
      prompt,
      state: "failed",
      by: SOLO,
      at: Date.now(),
      endedAt: Date.now(),
      error,
    });

  return async (p: ComposerPrompt) => {
    const frame = p.target.frameId ? doc.getState().frames.find((f) => f.id === p.target.frameId) : undefined;
    if (!frame) return fail(p.text, "Select a screen to change first.");
    if (frame.draft || !frame.route) return fail(p.text, `${frame.name} isn't in the app yet, so there's no code to change.`);
    // CM-4: an element is edited where it is written; no route lookup.
    const el = p.target.element;
    if (el) return dispatch({ prompt: p.text, selection: elementSelection(el), context: promptContext(frame, p.mentions), route: frame.route, ...promptExtras(p) });
    const src = routeSrc(await routeList(), frame.route);
    if (!src) return fail(p.text, `Couldn't tell which file draws ${frame.name} (${frame.route}), so nothing was changed.`);
    dispatch({ prompt: p.text, selection: screenSelection(src, frame), context: promptContext(frame, p.mentions), route: frame.route, ...promptExtras(p) });
  };
}

function sendEvent(detail: PromptDetail): void {
  window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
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
    ...tokens.map((t): Mention => ({ kind: "token", id: t.name, label: t.name })),
    ...components.map((c): Mention => ({ kind: "component", id: c.name, label: c.name })),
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
export function useHostComposer(api: InspaApi, doc: DocStore, runs: RunsHost, setup: AgentSetup | null): ComposerCommands {
  // Kept in a ref, read when the @ list opens: their arrival re-renders nothing (the editor's commands stay the same
  // object, so nothing under them churns while the canvas loads).
  const mentions = useRef<readonly Mention[]>([]);
  useEffect(() => {
    let live = true;
    void hostMentionables(api).then((m) => {
      if (live) mentions.current = m;
    });
    return () => {
      live = false;
    };
  }, [api]);
  const connected = agentConnected(setup);
  const agent = setup ? composerAgentOf(setup.agent) : undefined;
  const prompt = useMemo(() => (connected ? createPrompt({ api, doc, runs }) : undefined), [connected, api, doc, runs]);
  const offline = useOffline();
  const signInFix = setup?.signIn && !setup.signIn.signedIn ? setup.signIn.fix : undefined;
  return useMemo<ComposerCommands>(
    () => ({
      ...(prompt ? { prompt } : {}),
      ...(prompt && agent ? { connectedAgents: [agent] } : {}),
      ...(offline ? { offline } : {}),
      ...(signInFix ? { signInFix } : {}),
      mentionables: () => mentions.current,
      // CM-3a: the selection as rendered, shot by the daemon's screenshot browser (`POST /api/export-image`).
      ...(api.exportImage
        ? {
            screenshot: (t: { frameId: string | null; element?: { src: string; usage?: string } }) => {
              const f = t.frameId ? doc.getState().frames.find((x) => x.id === t.frameId) : undefined;
              return api.exportImage!({
                scale: 1,
                ...(f?.route ? { route: f.route } : {}),
                ...(t.element ? { src: t.element.src, ...(t.element.usage ? { usage: t.element.usage } : {}) } : {}),
                ...(f ? { width: f.w, height: f.h } : {}),
              });
            },
          }
        : {}),
    }),
    [prompt, agent, offline, signInFix],
  );
}
