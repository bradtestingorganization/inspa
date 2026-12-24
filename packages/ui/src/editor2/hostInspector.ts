/**
 * The inspector's actions, host side (#547, master doc › E09 Inspector): Add label, Reset element, Create component,
 * Detach instance and the Code tab's diff, each over the daemon's direct-edit endpoints (no agent). Each is one History
 * step the daemon records itself; a refusal rejects with the daemon's own words.
 */
import { BY_HAND_NOTE, toast, undoRouter, type DesignWrite, type EditorCommands, type MotionPatch, type SessionData } from "@inspa/editor";
import { ApiError, type InspaApi } from "../api.js";
import { STALE_SOURCE } from "../api/http.js";
import { designHeadline, designPrompt } from "../design.js";
import { directNeedsAgent } from "../directWrite.js";
import { editTarget, type Selection } from "../protocol.js";
import { isReloadMessage } from "../reload-seen.js";
import { tailwindChanges } from "./designWrites.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

type InspectorHostApi = Pick<
  InspaApi,
  "attrInfo" | "setAttr" | "revertElementInfo" | "revertElement" | "createComponent" | "detachInstance" | "sessionDiff" | "motionRead" | "motionWrite"
>;

export function inspectorCommands(api: InspectorHostApi): Partial<EditorCommands> {
  const out: Partial<EditorCommands> = {};
  const a = api;
  if (a.attrInfo && a.setAttr) {
    out.attrInfo = async (target, name) => {
      const i = await a.attrInfo!(target, name);
      return {
        editable: i.editable,
        ...(i.reason ? { reason: i.reason } : {}),
        ...(i.suggestion ? { suggestion: i.suggestion } : {}),
        ...(i.current ? { current: i.current.value } : {}),
      };
    };
    out.setAttr = async (req) => void (await a.setAttr!(req));
  }
  if (a.revertElementInfo && a.revertElement) {
    out.revertInfo = async (target) => {
      const i = await a.revertElementInfo!(target);
      return { changed: i.changed, ...(i.error ? { error: i.error } : {}) };
    };
    out.revertElement = async (target, route) => {
      const r = await a.revertElement!({ target, ...(route ? { route } : {}) });
      return { message: r.message, src: r.src };
    };
  }
  if (a.createComponent) {
    out.createComponent = async (req) => {
      const r = await a.createComponent!(req);
      return { message: r.message, src: r.src };
    };
  }
  if (a.detachInstance) {
    out.detachInstance = async (req) => {
      const r = await a.detachInstance!(req);
      return { message: r.message, src: r.src };
    };
  }
  if (a.sessionDiff) out.sourceDiffs = () => a.sessionDiff!({ exclude: [] });
  // MO-1 (#1507): the Motion section over MO-2's /api/motion. A refusal the agent can do (no rule it can find for
  // certain, an ambiguous one, a className it can't edit) goes to the agent as a motion instruction, as a style edit does.
  if (a.motionRead && a.motionWrite) {
    out.readMotion = (target) => a.motionRead!(target);
    out.writeMotion = async (req) => {
      try {
        return (
          await a.motionWrite!({
            sel: req.src,
            ...(req.definition ? { definition: req.definition } : {}),
            ...(req.all ? { all: true } : {}),
            ...(req.title ? { title: req.title } : {}),
            patch: req.patch,
            ...(req.route ? { route: req.route } : {}),
          })
        ).motion;
      } catch (e) {
        if (e instanceof ApiError && (e.reason === "no-rule" || e.reason === "ambiguous" || e.reason === "unsupported")) {
          sendMotionToAgent(req);
          return null;
        }
        throw e;
      }
    };
  }
  return out;
}

/** MO-1: a motion change the daemon can't write for certain, as a prompt on the selection ("make this feel snappier" lands the same way). */
export function motionPrompt(name: string, patch: MotionPatch): string {
  const parts: string[] = [];
  for (const t of patch.transition ?? [])
    parts.push(`a transition on ${t.property} of ${t.durationMs} ms, easing ${t.easing}${t.delayMs ? `, delay ${t.delayMs} ms` : ""}`);
  const words = {
    hover: "on hover",
    active: "while pressed",
    focusVisible: "on keyboard focus",
  } as const;
  for (const [state, decls] of Object.entries(patch.states ?? {})) {
    for (const d of decls ?? [])
      parts.push(d.value ? `${d.prop}: ${d.value} ${words[state as keyof typeof words]}` : `no ${d.prop} ${words[state as keyof typeof words]}`);
  }
  for (const [kind, says] of [
    ["enter", "appears"],
    ["exit", "leaves"],
  ] as const) {
    const anim = patch[kind];
    if (anim === null) parts.push(`no animation when it ${says}`);
    else if (anim)
      parts.push(
        `${anim.preset ? `a ${anim.preset} animation` : "the same animation"} when it ${says}, ${anim.duration} ms, easing ${anim.easing}${anim.delay ? `, delay ${anim.delay} ms` : ""}`,
      );
  }
  if (patch.hover !== undefined) parts.push(patch.hover ? `a small ${patch.hover} effect on hover` : "no movement on hover");
  return `Give <${name || "this element"}> ${parts.join("; ")}. Write it in the styling this element already uses (its CSS rule, CSS module or Tailwind classes), and respect prefers-reduced-motion.`;
}

function sendMotionToAgent(req: { src: string; patch: MotionPatch; route?: string; name?: string; isComponent?: boolean }): void {
  const name = req.name ?? "";
  const sel = {
    src: req.src,
    source: null,
    component: req.isComponent ? name : "",
    tag: req.isComponent ? "" : name,
    props: {},
    rect: { x: 0, y: 0, width: 0, height: 0 },
    label: name,
    text: "",
  } as unknown as Selection;
  const detail: PromptDetail = {
    prompt: `${name || "Element"} · Motion`,
    context: `${BY_HAND_NOTE}${motionPrompt(name, req.patch)}`,
    selection: editTarget(sel, "instance"),
    ...(req.route ? { route: req.route } : {}),
  };
  window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
}

/** The scope chip's reach in words, for the agent (a Tailwind variant list or a CSS media query and themes). */
function scopeLine(req: DesignWrite): string | null {
  const states = (req.states ?? []).filter(Boolean);
  const parts = [
    ...(states.length ? [`Tailwind variants ${states.join(", ")}`] : []),
    ...(req.media ? [`media ${req.media}`] : []),
    ...(req.themes?.length ? [`themes ${req.themes.join(", ")}`] : []),
  ];
  return parts.length ? `Only at: ${parts.join("; ")}.` : null;
}

/**
 * An edit the daemon can't write directly (an instance's, or a className it can't find): the agent makes it. `here`:
 * what it is told to leave alone, for a change to one place of a part others use.
 */
export function sendToAgent(req: DesignWrite, here?: string): void {
  const name = req.name ?? "";
  const group = {
    key: `${req.src}|${req.usage ?? ""}`,
    src: req.src,
    ...(req.usage ? { usage: req.usage } : {}),
    component: req.isComponent ? name : "",
    tag: req.isComponent ? "" : name,
    changes: req.changes.map((c) => ({
      prop: c.prop,
      value: c.value,
      ...(c.token ? { token: c.token } : {}),
    })),
  };
  const lead = scopeLine(req);
  const sel = {
    src: req.src,
    source: null,
    component: group.component,
    tag: group.tag,
    props: {},
    rect: { x: 0, y: 0, width: 0, height: 0 },
    label: name,
    text: "",
    ...(req.usage ? { usage: req.usage } : {}),
  } as unknown as Selection;
  const what = designPrompt([group], {
    ...(req.appliesTo === "component" ? { component: { key: group.key } } : {}),
    ...(lead ? { lead } : {}),
  });
  const detail: PromptDetail = {
    prompt: req.title ?? designHeadline(what)?.text ?? "Change the look",
    context: `${BY_HAND_NOTE}${here ? `${here}\n\n` : ""}${what}`,
    selection: editTarget(sel, req.appliesTo === "component" ? "component" : "instance"),
    ...(req.route ? { route: req.route } : {}),
    reach: here ? "here" : "all",
  };
  window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
}

let last: Promise<unknown> = Promise.resolve();
/** Hand edits, undos and redos that are not in the code yet. */
const unsaved = new Set<Promise<unknown>>();
function track<T>(made: Promise<T>): Promise<T> {
  unsaved.add(made);
  const over = () => void unsaved.delete(made);
  made.then(over, over);
  return made;
}

/** The most a page is said to be on its way: a change can be to something no open page shows, and then nothing comes. */
const PAGE_WAIT_MS = 30_000;
type Progress = NonNullable<SessionData["saving"]> | null;
let progress: Progress = null;
let hears: ((now: Progress) => void) | undefined;
let writes = 0;
/** A page took new code since the write that is running, or ran last, began. */
let arrived = false;
let waiting: ReturnType<typeof setTimeout> | undefined;
function say(now: Progress): void {
  clearTimeout(waiting);
  if (now === "page") waiting = setTimeout(() => say(null), PAGE_WAIT_MS);
  if (now === progress) return;
  progress = now;
  hears?.(now);
}

export const progressNow = (): Progress => progress;

/** Tells `hear` how far what was done by hand is: on its way to the code, then to the page. Returns the unsubscribe. */
export function watchProgress(hear: (now: Progress) => void): () => void {
  hears = hear;
  const on = (e: MessageEvent) => {
    if (e.source === window || !(isReloadMessage(e.data) || (e.data as { type?: unknown } | null)?.type === "inspa:redrawn")) return;
    arrived = true;
    if (progress === "page") say(null);
  };
  window.addEventListener("message", on);
  return () => {
    window.removeEventListener("message", on);
    if (hears === hear) hears = undefined;
  };
}

/** The code has changed: the page shows it once the app has built it. */
let changed = false;
export const codeChanged = (): void => void (changed = true);

/** One write after another: the daemon refuses a write while one is running, and that edit would be lost. */
function oneByOne<T>(write: () => Promise<T>): Promise<T> {
  writes++;
  say("code");
  const next = last.then(() => {
    arrived = changed = false;
    return write();
  });
  const over = () => {
    if (--writes === 0) say(changed && !arrived ? "page" : null);
  };
  last = next.then(over, over);
  return track(next);
}

/** A write by hand, in its turn. */
export const inTurn = <T>(write: () => Promise<T>): Promise<T> =>
  oneByOne(async () => {
    const done = await write();
    codeChanged();
    return done;
  });

/** A hand edit from the moment it is made: it can look up how many places it changes, and ask about them, before its turn to write. */
export const handEdit = <T>(edit: () => Promise<T>): Promise<T> => {
  const made = track(edit());
  undoRouter.saving(made);
  return made;
};

/** A step back or forward, after every hand edit made before it, so it never takes back the edit before the one just made. */
export function afterEdits<T>(step: () => Promise<T>): Promise<T> {
  const before = [...unsaved];
  return track(Promise.allSettled(before).then(() => oneByOne(step)));
}

/** Whether something done by hand is still on its way to the code: leaving the page now would lose it. */
export const saving = (): boolean => unsaved.size > 0;

/** The most that leaving waits for: an edit can be waiting for an answer ("Only here, or everywhere?") that never comes. */
const LEAVE_WAIT_MS = 5000;
/** Before leaving the page: what was done by hand is in the code, or did not get there in time (the browser then asks). */
export async function saved(): Promise<void> {
  if (saving()) await Promise.race([Promise.allSettled([...unsaved]), new Promise((r) => setTimeout(r, LEAVE_WAIT_MS))]);
}

/** Why a change wasn't saved, where the refusal says what to do about it: the page changed since, or the design's app can't start. */
function whyNot(e: unknown): string {
  if (e instanceof ApiError && e.reason === STALE_SOURCE) return e.message;
  if (e instanceof ApiError && e.reason === "not-started") {
    // The first step of the start failure's own fix (cli attach/failure.ts), without the command and its output.
    const fix = /^Fix: (.+?[.!?])(?: |$)/m.exec(e.message)?.[1]?.replaceAll("`", "");
    return `The new design's app can't start. ${fix ?? "Open the app to see why."}`;
  }
  return "It's back as it was.";
}

/**
 * A Design-tab edit as one History step, with no agent: the element's own rule, or its Tailwind classes. "Only here" is
 * written where the component is used and never in the component. What the daemon refuses for a reason the agent can
 * take (`directNeedsAgent`) goes to the agent as a run; the field keeps its value while it lands. Other refusals reject.
 */
export async function writeDesign(api: Pick<InspaApi, "styleEdit" | "tailwindEdit">, styling: string | null, req: DesignWrite): Promise<boolean> {
  const tailwind = /tailwind/i.test(styling ?? "");
  const here = req.appliesTo === "one" && req.usage ? req.usage : null;
  // A drag on the canvas is about the one in hand too.
  const site = here ?? (req.callSite && req.usage ? req.usage : null);
  const width = req.width ? { width: req.width } : {};
  try {
    if (tailwind && api.tailwindEdit) {
      const changes = tailwindChanges(req);
      await inTurn(() =>
        api.tailwindEdit!({
          items: [site ? { src: site, definition: req.src, ...width, changes } : { src: req.src, ...width, changes }],
          ...(req.title ? { title: req.title } : {}),
          ...(req.route ? { route: req.route } : {}),
        }),
      );
    } else if (api.styleEdit) {
      await inTurn(() =>
        api.styleEdit!({
          src: req.src,
          // A resize on the canvas sends the call site too, for a component whose className is computed.
          ...(here ? { usage: here, only: true } : req.callSite && req.usage ? { usage: req.usage } : {}),
          changes: req.changes,
          ...(req.title ? { title: req.title } : {}),
          ...(req.media ? { media: req.media } : {}),
          ...(req.themes?.length ? { themes: req.themes } : {}),
          ...(req.route ? { route: req.route } : {}),
        }),
      );
    } else return false;
    return true;
  } catch (e) {
    // The code says so already: nothing to write, and nothing for an agent to do.
    if (e instanceof ApiError && e.reason === "unchanged") return true;
    if (e instanceof ApiError && directNeedsAgent(e.reason)) {
      sendToAgent(req);
      return true;
    }
    // What was picked can be gone by now, and the field that would say this with it.
    toast(`Couldn't save that change. ${whyNot(e)}`);
    throw e;
  }
}
