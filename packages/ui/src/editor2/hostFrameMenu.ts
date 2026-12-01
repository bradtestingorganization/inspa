/**
 * The frame menu's host half (FR-11, #560): the `FrameCommands` slots the v2 editor's frame menu calls, added on top
 * of `useHostFrames`'s.
 *
 * - `copyUrl`: the frame's page URL (the `src` the host built for its route) on the clipboard.
 * - `reload`: this frame only. The app is on its own origin, so the host never reaches into the frame's window: it
 *   sets the iframe's `src` again, which loads the page afresh in that one frame.
 *
 * Lock from agents needs no slot here: the editor fills it from the overlay's lock path (`useHostLocks`), on the
 * frame's root element (packages/editor/src/overlay/frame-lock.ts). The other rows (Open in Chrome, Compare with main,
 * Duplicate as draft, Remove from canvas, Make it real) have no host path here yet, so the menu shows them disabled
 * with the "Coming in the new editor" tooltip.
 */
import { setSampleData, type DocStore, type FrameCommands, type FramesProp } from "@inspa/editor";
import { dataCommands } from "./hostDataGaps.js";
import { useMemo } from "react";

/** The live page of frame `id` in `root`, if it has one now. */
export function frameIframe(root: ParentNode, id: string): HTMLIFrameElement | null {
  // Matched by value, not a selector built from the id, so no id ever needs escaping.
  for (const el of root.querySelectorAll<HTMLElement>("[data-frame]")) if (el.dataset.frame === id) return el.querySelector("iframe");
  return null;
}

/** Load frame `id`'s page again in its own iframe; false when it has none. */
export function reloadFrame(root: ParentNode, id: string): boolean {
  const el = frameIframe(root, id);
  if (!el) return false;
  const src = el.getAttribute("src");
  if (!src) return false;
  el.setAttribute("src", src);
  return true;
}

/** Open `file` (absolute, or relative to the project) in the person's code editor, at `line` when given. */
export async function openInCodeEditor(file: string, line?: number): Promise<void> {
  const c = (await (await fetch("/api/config")).json()) as { root?: string };
  const abs = file.startsWith("/") || /^[A-Za-z]:/.test(file) ? file : `${c.root ?? ""}/${file}`;
  window.open(`vscode://file/${abs.split(String.fromCharCode(92)).join("/")}${line ? `:${line}` : ""}`, "_self");
}

/**
 * Fill with sample data (Decisions > Sample data): the daemon copies the recorded shapes (or the app's types) with
 * invented values into `inspa/fixtures/sample.json`, then frame `id` reloads on them. Resolves with whether the app's
 * proxy now answers from them (`active`); rejects with the daemon's words.
 */
export async function fillSampleData(root: ParentNode, id: string): Promise<{ active: boolean }> {
  const r = await fetch("/api/fixtures/sample", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const body = (await r.json().catch(() => ({}))) as { error?: string; active?: boolean };
  if (!r.ok) throw new Error(body.error ?? "Couldn't make sample data");
  const active = body.active === true;
  setSampleData({ empty: false, active });
  reloadFrame(root, id);
  return { active };
}

export function frameMenuCommands(doc: DocStore, clipboard: Pick<Clipboard, "writeText"> | undefined, root: ParentNode): FrameCommands {
  return {
    ...(clipboard
      ? {
          copyUrl: (id: string) => {
            const src = doc.getState().frames.find((f) => f.id === id)?.src;
            if (src) void clipboard.writeText(src).catch(() => undefined);
          },
        }
      : {}),
    reload: (id: string) => void reloadFrame(root, id),
    ...dataCommands(
      (id) => reloadFrame(root, id),
      undefined,
      (id) => frameIframe(root, id)?.contentWindow,
    ),
    // Fill with sample data: the daemon copies the recorded shapes with invented values, then the frame reloads on them.
    fillSampleData: (id: string) =>
      void fillSampleData(root, id).catch((e: unknown) => window.alert(e instanceof Error ? e.message : "Couldn't make sample data")),
  };
}

/** `frames` with the frame menu's slots merged into its commands. */
export function useHostFrameMenu(frames: FramesProp, doc: DocStore): FramesProp {
  return useMemo(
    () => ({
      ...frames,
      commands: {
        ...frames.commands,
        ...frameMenuCommands(doc, typeof navigator !== "undefined" ? navigator.clipboard : undefined, document),
      },
    }),
    [frames, doc],
  );
}
