/**
 * Direct edits, host side (E06 Overlay; classic useTextEditing.ts, useStructureEdits.tsx): in-place text, duplicate,
 * delete and reorder over the daemon's no-agent routes (`/api/text`, `/api/structure`, `/api/move`). Each takes the
 * frame's route so the daemon knows which page the designer is on, and resolves with the step's description.
 */
import type { DocStore, NoticeOffer, OverlayCommands } from "@inspa/editor";
import { useMemo } from "react";
import { ApiError, type InspaApi } from "../api.js";
import type { TextInfo } from "../api/text.js";
import { inTurn } from "./hostInspector.js";
import { fillSampleData, openInCodeEditor } from "./hostFrameMenu.js";

/**
 * OV-9's words for text that can't be typed in place. Text the daemon can't trace to one literal (`untraced`: it is
 * rendered from an expression over the app's data, `{formatAmount(inv.amountCents)}`) "comes from data" (E06).
 */
export function textRefusal(info: { reason?: string | undefined; message: string; expr?: string }): string {
  if (fromData(info)) return "This comes from data in the app, so it can't be typed over. Ask for the change in the chat.";
  return TEXT_WORDS[info.reason ?? ""] ?? info.message;
}

const LOST = "The page changed since. Reload it and try again.";
const ASK = "Inspa can't tell which words in the app to change. Ask for it in the chat.";
const TEXT_WORDS: Readonly<Record<string, string>> = {
  empty: "There are no words here to change.",
  mixed: "This is made of several parts. Click the one you want, or ask for the change in the chat.",
  expression: ASK,
  ambiguous: ASK,
  untraced: ASK,
  "not-found": LOST,
  stale: LOST,
  busy: "Another change is still being saved. Try again in a moment.",
};

/** A translation call (`t("delete")`, `i18n.t(...)`, `formatMessage(...)`) is locale text, not data. */
const LOCALE_CALL = /^(?:[\w$]+\.)?(?:t|\$t|formatMessage|translate)\(/;

/** Untraced text rendered from an expression that isn't a translation: it comes from the app's data. */
export function fromData(info: { reason?: string | undefined; expr?: string }): boolean {
  return info.reason === "untraced" && !(info.expr && LOCALE_CALL.test(info.expr.trim()));
}

const SAMPLE_FILE = "inspa/fixtures/sample.json";

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * OV-9: text that comes from data "offers the fixture" (master doc › E06). Only a file the frame's data is answered from
 * counts as the fixture, so editing it changes the words the person double-clicked: that is the sample data while the
 * app's proxy answers from it (`active`), offered as "Open the fixture" in the person's code editor. Otherwise it offers
 * "Fill with sample data" (Decisions > Sample data), which makes the sample and shows this frame with it (labelled
 * Sample), and says so plainly when the app isn't opened through the proxy and so still shows its own data. Recorded
 * fixtures aren't offered: `/api/fixtures` doesn't say whether the proxy is replaying them. Null when the daemon has no
 * sample-data route.
 */
export async function fixtureOffer(frameId: string, root: ParentNode): Promise<NoticeOffer | null> {
  const sample = await getJson<{ active?: boolean }>("/api/fixtures/sample");
  if (!sample) return null;
  if (sample.active)
    return {
      label: "Open the fixture",
      run: async () => {
        await openInCodeEditor(SAMPLE_FILE);
        return `Opened ${SAMPLE_FILE} in your code editor`;
      },
    };
  return {
    label: "Fill with sample data",
    run: async () => {
      const { active } = await fillSampleData(root, frameId);
      return active
        ? `This frame now shows sample data from ${SAMPLE_FILE}`
        : `Sample data saved in ${SAMPLE_FILE}, but this frame still shows your app's own data: the app isn't opened through the Inspa proxy.`;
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
      const offer = fromData(info) ? await fixtureOffer(frameId, document) : null;
      return { editable: false, message: textRefusal(info), ...(offer ? { offer } : {}) };
    };
    out.editText = async (frameId, req) =>
      (
        await inTurn(() =>
          api.editText!({
            src: req.src,
            ...(req.usage ? { usage: req.usage } : {}),
            text: req.text,
            expect: req.before,
            ...(req.at ? { at: req.at } : {}),
            ...route(frameId),
          }),
        ).catch((e: unknown) => {
          throw e instanceof ApiError ? new Error(textRefusal(e)) : e;
        })
      ).message;
  }
  if (api.structureEdit)
    out.structure = async (frameId, op, srcs) => (await inTurn(() => api.structureEdit!({ op, srcs: [...srcs], ...route(frameId) }))).message;
  if (api.moveElement)
    out.reorder = async (frameId, src, target, where) => (await inTurn(() => api.moveElement!({ src, target, where, ...route(frameId) }))).message;
  return { ...base, ...out };
}
