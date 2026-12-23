/**
 * Direct edits, host side (E06 Overlay; classic useTextEditing.ts, useStructureEdits.tsx): in-place text, duplicate,
 * delete and reorder over the daemon's no-agent routes (`/api/text`, `/api/structure`, `/api/move`). Each takes the
 * frame's route so the daemon knows which page the designer is on, and resolves with the step's description.
 */
import { missesData, sampleData, setSampleData, type DocStore, type NoticeOffer, type OverlayCommands } from "@inspa/editor";
import { useMemo } from "react";
import type { InspaApi } from "../api.js";
import type { TextInfo } from "../api/text.js";
import { fillSampleData } from "./dataCommands.js";

/**
 * OV-9's words for text that can't be typed in place. Text the daemon can't trace to one literal (`untraced`: it is
 * rendered from an expression over the app's data, `{formatAmount(inv.amountCents)}`) "comes from data" (E06).
 * Every other refusal keeps the daemon's own message.
 */
export function textRefusal(info: { reason: string; message: string; expr?: string }): string {
  if (fromData(info)) return `This comes from data${info.expr ? ` ({${info.expr}})` : ""}: change the data, or ask in the prompt.`;
  return info.message;
}

/** A translation call (`t("delete")`, `i18n.t(...)`, `formatMessage(...)`) is locale text, not data. */
const LOCALE_CALL = /^(?:[\w$]+\.)?(?:t|\$t|formatMessage|translate)\(/;

/** Untraced text rendered from an expression that isn't a translation: it comes from the app's data. */
export function fromData(info: { reason: string; expr?: string }): boolean {
  return info.reason === "untraced" && !(info.expr && LOCALE_CALL.test(info.expr.trim()));
}

/**
 * OV-9: text that comes from data offers the data. Sample data can be changed; a page that is missing its data can be
 * filled. A page with its own data offers nothing: filling it would hide what is real.
 */
export function fixtureOffer(frameId: string, root: ParentNode): NoticeOffer | null {
  const { on, pages } = sampleData();
  const page = pages[frameId];
  if (on && page?.used.length)
    return {
      label: "Change sample data",
      run: async () => {
        setSampleData({ editing: page.used });
        return "Change it in the list";
      },
    };
  if (!missesData(page)) return null;
  return {
    label: "Fill with sample data",
    run: async () => {
      await fillSampleData(root);
      return "This app now shows sample data";
    },
  };
}

/** OV-9 (#1005): translated text edits its string in the locale file; the notice names it ("src/locales/en.json · invoices.title"). */
export function localeWhere(info: TextInfo): string | null {
  if (!info.editable || info.kind !== "locale" || !info.file) return null;
  return info.via ? `${info.file} · ${info.via}` : info.file;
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
      if (info.editable) {
        const where = localeWhere(info);
        return { editable: true, ...(info.at ? { at: info.at } : {}), ...(where ? { where } : {}) };
      }
      const offer = fromData(info) ? fixtureOffer(frameId, document) : null;
      return { editable: false, message: textRefusal(info), ...(offer ? { offer } : {}) };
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
