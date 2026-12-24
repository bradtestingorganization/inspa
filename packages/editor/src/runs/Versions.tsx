/**
 * The versions of a page on the canvas: "Keep this" beside each one's name, and the camera going to them when they are
 * made. The host draws the frames (hostRuns `versionFrames`); Chat lists them (cards.tsx `VersionsCard`).
 */
import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { fitFrames } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import type { Frame } from "../doc.js";
import { registerFrameChip } from "../frames/FrameHeader.js";
import { glide } from "../inspector/glide.js";
import { useDocApi, useView, useViewApi } from "../stores.js";
import type { RunsHost } from "./cards.js";
import { versionName } from "./chats.js";
import { optionsDecided } from "./store.js";

/** The runs, for the header chips, which are registered once for every frame. */
const link = createStore<{ host: RunsHost | null }>(() => ({ host: null }));

export function Versions({ host }: { host: RunsHost }) {
  const view = useViewApi();
  const doc = useDocApi();
  useEffect(() => {
    link.setState({ host });
    return () => link.setState({ host: null });
  }, [host]);
  // The versions waiting for a pick, by their ids: a new set takes the camera to it, once, and
  // the end of it takes it back.
  const ids = useStore(host.store, (s) => {
    const r = s.runs.find((x) => x.options && !optionsDecided(x));
    return r ? r.options!.items.map((i) => i.id).join(" ") : "";
  });
  const shown = useRef("");
  const routes = useRef<string[]>([]);
  useEffect(() => {
    if (ids === shown.current) return;
    shown.current = ids;
    const canvas = document.querySelector<HTMLElement>(".ed .ed-canvas");
    const all = doc.getState().frames;
    const versions = all.filter((f) => f.id.startsWith("option-"));
    // One was kept, or none: back to the pages they were versions of.
    const pages = all.filter((f) => !f.draft);
    const theirs = pages.filter((f) => routes.current.includes(f.route));
    const frames = ids ? versions : theirs.length ? theirs : pages;
    routes.current = versions.map((f) => f.route);
    if (!canvas?.clientWidth || !frames.length) return;
    const go = () => glide(view, fitFrames(frames, canvas.clientWidth, canvas.clientHeight, canvasSafeArea(canvas)), undefined, "focus");
    if (!view.getState().focusedFrame) return void go();
    // A page open alone hides every other one, the versions too: all pages again. Closing it flies back to where the
    // canvas was, so this goes after.
    view.getState().focusFrame(null);
    requestAnimationFrame(go);
  }, [ids, doc, view]);
  return null;
}

/** Deletes the version a canvas frame shows. */
export function deleteVersion(frameId: string): void {
  const host = link.getState().host;
  const holds = (i: { frameId: string; frameIds?: readonly string[] }) => (i.frameIds ?? [i.frameId]).includes(frameId);
  const run = host?.store.getState().runs.find((r) => r.options && !optionsDecided(r) && r.options.items.some(holds));
  const option = run?.options?.items.find(holds);
  if (run && option) host!.commands.drop?.(run.id, option.id);
}

function KeepChip({ frame }: { frame: Frame }) {
  const host = useStore(link, (s) => s.host);
  return frame.id.startsWith("option-") && host ? <Keep frame={frame} host={host} /> : null;
}

function Keep({ frame, host }: { frame: Frame; host: RunsHost }) {
  const run = useStore(host.store, (s) =>
    s.runs.find((r) => r.options && !optionsDecided(r) && r.options.items.some((i) => (i.frameIds ?? [i.frameId]).includes(frame.id))),
  );
  const selected = useView((s) => s.selected === frame.id);
  const option = run?.options?.items.find((i) => (i.frameIds ?? [i.frameId]).includes(frame.id));
  if (!run || !option || !host.commands.pick) return null;
  return (
    <button
      type="button"
      className={`v-act ed-keep${selected ? " v-act--primary" : ""}`}
      data-testid="run-pick"
      aria-label={`Keep ${versionName(option.letter).toLowerCase()}`}
      disabled={run.options!.busy}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        host.commands.pick!(run.id, option.id);
      }}
    >
      Keep this
    </button>
  );
}

registerFrameChip({ id: "keep", order: 100, kind: "state", Chip: KeepChip });
