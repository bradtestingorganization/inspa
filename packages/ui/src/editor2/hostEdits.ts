/**
 * Direct edits, host side (E06 Overlay; classic useTextEditing.ts, useStructureEdits.tsx): in-place text, duplicate,
 * delete and reorder over the daemon's no-agent routes (`/api/text`, `/api/structure`, `/api/move`). Each takes the
 * frame's route so the daemon knows which page the designer is on, and resolves with the step's description.
 */
import type { DocStore, NoticeOffer, OverlayCommands } from "@inspa/editor";
import { useMemo } from "react";
import type { InspaApi } from "../api.js";
import { fillSampleData, openInCodeEditor } from "./hostFrameMenu.js";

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
 * OV-9: text that comes from data "offers the fixture" (master doc › E06). The fixture is the file a frame's data is
 * answered from: the sample data when the proxy answers from it, else this run's recorded fixtures
 * (`inspa/fixtures/<name>.json`), else an earlier sample, offered as "Open the fixture" in the person's code editor.
 * With no fixture yet it offers "Fill with sample data" (Decisions > Sample data), which makes one and shows this frame
 * with it, labelled Sample. Null when the daemon has no fixtures routes.
 */
export async function fixtureOffer(frameId: string, root: ParentNode): Promise<NoticeOffer | null> {
  const [sample, recorded] = await Promise.all([
    getJson<{ active?: boolean; exists?: boolean }>("/api/fixtures/sample"),
    getJson<{ name?: string; fixtures?: unknown[] }>("/api/fixtures"),
  ]);
  const open = (file: string): NoticeOffer => ({
    label: "Open the fixture",
    run: async () => {
      await openInCodeEditor(file);
      return `Opened ${file} in your code editor`;
    },
  });
  if (sample?.active) return open(SAMPLE_FILE);
  if (recorded?.name && recorded.fixtures?.length) return open(`inspa/fixtures/${recorded.name}.json`);
  if (sample?.exists) return open(SAMPLE_FILE);
  if (!sample) return null;
  return {
    label: "Fill with sample data",
    run: async () => {
      const { active } = await fillSampleData(root, frameId);
      return active ? `This frame now shows sample data from ${SAMPLE_FILE}` : `Sample data saved in ${SAMPLE_FILE}`;
    },
  };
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
      if (info.editable) return { editable: true, ...(info.at ? { at: info.at } : {}) };
      const offer = fromData(info) ? await fixtureOffer(frameId, document) : null;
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
