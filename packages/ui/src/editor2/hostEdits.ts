/**
 * Direct edits, host side (E06 Overlay; classic useTextEditing.ts, useStructureEdits.tsx): in-place text, duplicate,
 * delete and reorder over the daemon's no-agent routes (`/api/text`, `/api/structure`, `/api/move`). Each takes the
 * frame's route so the daemon knows which page the designer is on, and resolves with the step's description.
 */
import {
  askReach,
  BY_HAND_NOTE,
  isShared,
  type DesignWrite,
  type DocStore,
  type NoticeOffer,
  type OverlayCommands,
  partName,
  type PartUse,
  reach,
} from "@inspa/editor";
import { useMemo } from "react";
import { ApiError, type InspaApi } from "../api.js";
import type { TextInfo } from "../api/text.js";
import { fillSampleData, openInCodeEditor } from "./hostFrameMenu.js";
import { inTurn, sendToAgent } from "./hostInspector.js";
import { hereNote, PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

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

/** They picked something else while the question waited: nothing was changed, and nothing went wrong. */
const NOT_ANSWERED = "Nothing was changed.";

/**
 * Before a hand edit writes at `src`: the part of the app that line belongs to, and whether to change it everywhere, when
 * other places show it too. Null: only this place shows it, so it is just written.
 */
async function reachOf(api: Pick<InspaApi, "partAt">, src: string): Promise<{ part: PartUse; to: "here" | "all" } | null> {
  const part = await api.partAt?.(src).catch(() => null);
  if (!part || !isShared(part)) return null;
  const to = await askReach(part);
  if (!to) throw new Error(NOT_ANSWERED);
  return { part, to };
}

/** The Design tab's writes and the handles on the page, asked about first when they would change more than what is picked. */
export function askedStyle(api: Pick<InspaApi, "partAt">, write: (req: DesignWrite) => Promise<boolean>): (req: DesignWrite) => Promise<boolean> {
  return async (req) => {
    const one = !!req.usage && !!req.isComponent;
    const appliesTo = one ? (req.appliesTo ?? (reach.getState().answers[req.name ?? ""] === "all" ? "component" : "one")) : undefined;
    if (appliesTo === "component") return write({ ...req, appliesTo });
    const asked = await reachOf(api, one ? req.usage! : req.src);
    if (asked?.to === "here") {
      sendToAgent(one ? { ...req, appliesTo: "one" } : req, hereNote([asked.part]));
      return true;
    }
    return write(appliesTo ? { ...req, appliesTo } : req);
  };
}

/** Another hand edit for one place of a shared part: no plain write can do that, so the agent makes it. */
function editHere(part: PartUse, src: string, prompt: string, what: string, route: string | undefined): string {
  const detail: PromptDetail = {
    prompt,
    context: `${BY_HAND_NOTE}${hereNote([part])}\n\n${what}`,
    selection: { src, source: null, component: "", tag: "", props: {}, rect: { x: 0, y: 0, width: 0, height: 0 }, label: part.name, text: "" },
    ...(route ? { route } : {}),
    reach: "here",
  };
  window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
  return "Your agent is changing only this place";
}

export function useHostEdits<T extends OverlayCommands>(api: InspaApi, doc: DocStore, base: T): T {
  return useMemo(() => withEdits(api, doc, base), [api, doc, base]);
}

export function withEdits<T extends OverlayCommands>(api: InspaApi, doc: DocStore, base: T): T {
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
    out.editText = async (frameId, req) => {
      const asked = await reachOf(api, req.at ?? req.src);
      if (asked?.to === "here")
        return editHere(
          asked.part,
          req.src,
          `${partName(asked.part.name)} · Text · ${req.before} → ${req.text}`,
          `Change the text ${JSON.stringify(req.before)} at ${req.at ?? req.src} to ${JSON.stringify(req.text)}.`,
          route(frameId).route,
        );
      return (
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
    };
  }
  if (api.structureEdit)
    out.structure = async (frameId, op, srcs) => {
      const asked = srcs[0] ? await reachOf(api, srcs[0]) : null;
      if (asked?.to === "here")
        return editHere(
          asked.part,
          srcs[0]!,
          `${partName(asked.part.name)} · ${op === "delete" ? "Removed a part of it" : "Added a copy of a part of it"}`,
          `${op === "delete" ? "Remove" : "Duplicate"} the elements at ${srcs.join(", ")}.`,
          route(frameId).route,
        );
      return (await inTurn(() => api.structureEdit!({ op, srcs: [...srcs], ...route(frameId) }))).message;
    };
  if (api.moveElement)
    out.reorder = async (frameId, src, target, where) => {
      const asked = await reachOf(api, src);
      if (asked?.to === "here")
        return editHere(
          asked.part,
          src,
          `${partName(asked.part.name)} · Moved a part of it`,
          `Move the element at ${src} ${where} the one at ${target}.`,
          route(frameId).route,
        );
      return (await inTurn(() => api.moveElement!({ src, target, where, ...route(frameId) }))).message;
    };
  return { ...base, ...out };
}
