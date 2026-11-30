/**
 * The inspector's actions, host side (#547, master doc › E09 Inspector): Add label, Reset element, Create component,
 * Detach instance and the Code tab's diff, each over the daemon's direct-edit endpoints (no agent). Each is one History
 * step the daemon records itself; a refusal rejects with the daemon's own words.
 */
import type { EditorCommands } from "@inspa/editor";
import type { InspaApi } from "../api.js";

type InspectorHostApi = Pick<InspaApi, "attrInfo" | "setAttr" | "revertElementInfo" | "revertElement" | "createComponent" | "detachInstance" | "sessionDiff">;

export function inspectorCommands(api: InspectorHostApi): Partial<EditorCommands> {
  const out: Partial<EditorCommands> = {};
  const a = api;
  if (a.attrInfo && a.setAttr) {
    out.attrInfo = async (target, name) => {
      const i = await a.attrInfo!(target, name);
      return { editable: i.editable, ...(i.reason ? { reason: i.reason } : {}), ...(i.suggestion ? { suggestion: i.suggestion } : {}), ...(i.current ? { current: i.current.value } : {}) };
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
  return out;
}
