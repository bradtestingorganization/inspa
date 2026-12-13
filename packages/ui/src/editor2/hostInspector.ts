/**
 * The inspector's actions, host side (#547, master doc › E09 Inspector): Add label, Reset element, Create component,
 * Detach instance and the Code tab's diff, each over the daemon's direct-edit endpoints (no agent). Each is one History
 * step the daemon records itself; a refusal rejects with the daemon's own words.
 */
import type { DesignWrite, EditorCommands, MotionPatch } from "@inspa/editor";
import { ApiError, type InspaApi } from "../api.js";
import { designPrompt } from "../design.js";
import { directNeedsAgent } from "../directWrite.js";
import { editTarget, type Selection } from "../protocol.js";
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
  if (a.sessionDiff) {
    out.fileDiff = async (file) => {
      const diffs = await a.sessionDiff!({ exclude: [] });
      // The component's own files too: a style edit lands in `PageHeader.css` beside `PageHeader.tsx`.
      const stem = (f: string) => f.replace(/\.[^./]+$/, "");
      return diffs
        .filter((d) => stem(d.file) === stem(file))
        .map((d) => `# ${d.file}\n${d.diff}`)
        .join("\n");
    };
  }
  // MO-1 (#1507): the Motion section over MO-2's /api/motion. A refusal the agent can do (no rule it can find for
  // certain, an ambiguous one, a className it can't edit) goes to the agent as a motion instruction, as a style edit does.
  if (a.motionRead && a.motionWrite) {
    out.readMotion = (src) => a.motionRead!(src);
    out.writeMotion = async (req) => {
      try {
        return (
          await a.motionWrite!({
            sel: req.src,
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
  // MO-3 (#1754): an enter or exit animation.
  for (const kind of ["enter", "exit"] as const) {
    const a = patch[kind];
    if (!a) continue;
    const what = a.preset
      ? a.preset
      : `from ${[a.from?.opacity !== undefined ? `opacity ${a.from.opacity}` : "", a.from?.transform ?? ""].filter(Boolean).join(", ") || "hidden"}`;
    parts.push(`an ${kind} animation (${what}) of ${a.duration} ms, easing ${a.easing}${a.delay ? `, delay ${a.delay} ms` : ""}`);
  }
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
    prompt: motionPrompt(name, req.patch),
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

/** An edit the daemon can't write directly (an instance's, or a className it can't find): the agent makes it. */
function sendToAgent(req: DesignWrite): void {
  const name = req.name ?? "";
  const reach = req.appliesTo === "like" ? `Apply it to every <${name}> like this one on this screen (same props).` : null;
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
  const lead = [reach, scopeLine(req)].filter(Boolean).join(" ");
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
  const detail: PromptDetail = {
    prompt: designPrompt([group], {
      ...(req.appliesTo === "component" ? { component: { key: group.key } } : {}),
      ...(lead ? { lead } : {}),
    }),
    selection: editTarget(sel, req.appliesTo === "component" ? "component" : "instance"),
    ...(req.route ? { route: req.route } : {}),
  };
  window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
}

/**
 * IN-13's write (#547): the element's own style, no agent, as one History step (`/api/style-edit`, or
 * `/api/tailwind-edit` in a Tailwind project). An instance's edit (This one, Like this), or one the daemon refuses with a
 * reason the agent can take (`directNeedsAgent`: a className that isn't a plain string, a shared class), goes to the
 * agent as a run, as classic's Inspector did; the field then keeps its value while the run lands. Other refusals reject.
 */
export async function writeDesign(api: Pick<InspaApi, "styleEdit" | "tailwindEdit">, styling: string | null, req: DesignWrite): Promise<boolean> {
  if (req.appliesTo === "one" || req.appliesTo === "like") {
    sendToAgent(req);
    return true;
  }
  const tailwind = /tailwind/i.test(styling ?? "");
  try {
    if (tailwind && api.tailwindEdit) {
      await api.tailwindEdit({
        items: [{ src: req.src, changes: tailwindChanges(req) }],
        ...(req.route ? { route: req.route } : {}),
      });
    } else if (api.styleEdit) {
      // IN-3: the scope chip's media query and themes (#703); left out, the element's own rule.
      await api.styleEdit({
        src: req.src,
        changes: req.changes,
        ...(req.media ? { media: req.media } : {}),
        ...(req.themes?.length ? { themes: req.themes } : {}),
        ...(req.route ? { route: req.route } : {}),
      });
    } else return false;
    return true;
  } catch (e) {
    if (e instanceof ApiError && directNeedsAgent(e.reason)) {
      sendToAgent(req);
      return true;
    }
    throw e;
  }
}
