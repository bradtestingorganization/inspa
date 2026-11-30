/**
 * Direct edits, host side (E06 Overlay; classic useTextEditing.ts, useStructureEdits.tsx): in-place text, duplicate,
 * delete and reorder over the daemon's no-agent routes (`/api/text`, `/api/structure`, `/api/move`). Each takes the
 * frame's route so the daemon knows which page the designer is on, and resolves with the step's description.
 */
import type { DocStore, OverlayCommands } from "@inspa/editor";
import { useMemo } from "react";
import type { InspaApi } from "../api.js";

/**
 * OV-9's words for text that can't be typed in place. Text the daemon can't trace to one literal (`untraced`: it is
 * rendered from an expression over the app's data, `{formatAmount(inv.amountCents)}`) "comes from data" (E06).
 * Every other refusal keeps the daemon's own message.
 */
export function textRefusal(info: { reason: string; message: string; expr?: string }): string {
  if (info.reason === "untraced") return `This comes from data${info.expr ? ` ({${info.expr}})` : ""}: change the data, or ask in the prompt.`;
  return info.message;
}

export function useHostEdits<T extends OverlayCommands>(api: InspaApi, doc: DocStore, base: T): T {
  return useMemo(() => withEdits(api, doc, base), [api, doc, base]);
}

function withEdits<T extends OverlayCommands>(api: InspaApi, doc: DocStore, base: T): T {
  const route = (frameId: string) => {
    const r = doc.getState().frames.find((f) => f.id === frameId)?.route;
    return r ? { route: r } : {};
  };
  const out: OverlayCommands = {};
  if (api.readText && api.editText) {
    out.readText = async (frameId, src, usage, text) => {
      const info = await api.readText!(src, usage, text);
      return info.editable ? { editable: true, ...(info.at ? { at: info.at } : {}) } : { editable: false, message: textRefusal(info) };
    };
    out.editText = async (frameId, req) =>
      (
        await api.editText!({
          src: req.src,
          ...(req.usage ? { usage: req.usage } : {}),
          text: req.text,
          expect: req.before,
          ...(req.at ? { at: req.at } : {}),
          ...route(frameId),
        })
      ).message;
  }
  if (api.structureEdit) out.structure = async (frameId, op, srcs) => (await api.structureEdit!({ op, srcs: [...srcs], ...route(frameId) })).message;
  if (api.moveElement) out.reorder = async (frameId, src, target, where) => (await api.moveElement!({ src, target, where, ...route(frameId) })).message;
  return { ...base, ...out };
}
