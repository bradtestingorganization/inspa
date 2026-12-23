/** The prototypes' surfaces over the canvas (Play, Add to app, how it works), their frames' headers, and the look at a new one. */
import { useEffect, useRef } from "react";
import type { Frame } from "../doc.js";
import { registerFrameChip } from "../frames/FrameHeader.js";
import { usePresence } from "../sheets/Sheet.js";
import { useDoc } from "../stores.js";
import { AddToApp } from "./AddToApp.js";
import { useLookAt } from "./lookAt.js";
import { Play } from "./Play.js";
import { StepTag } from "./PrototypeCard.js";
import { stepOfFrame, usePrototypes } from "./prototypes.js";
import { Stages } from "./Stages.js";
import "./prototypes.css";

export function PrototypeSurfaces() {
  const list = usePrototypes((s) => s.list);
  const adding = usePrototypes((s) => s.list.find((p) => p.slug === s.adding) ?? null);
  const stages = usePrototypes((s) => s.stages);
  const { shown, closing } = usePresence(adding);
  useLookAtNew();
  return (
    <>
      <Play />
      {shown && <AddToApp key={shown.slug} proto={list.find((p) => p.slug === shown.slug) ?? shown} closing={closing} />}
      {stages && <Stages />}
    </>
  );
}

/** A prototype made just now: the canvas goes to its steps once they are there. */
function useLookAtNew() {
  const look = useLookAt();
  const list = usePrototypes((s) => s.list);
  const frames = useDoc((s) => s.frames);
  const loaded = usePrototypes((s) => s.loaded);
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!loaded) return;
    // The ones there when the editor opened are not news.
    if (!seen.current) {
      seen.current = new Set(list.map((p) => p.slug));
      return;
    }
    for (const p of list) {
      if (seen.current.has(p.slug)) continue;
      if (look(p)) seen.current.add(p.slug);
    }
  }, [list, frames, loaded]);
}

function StepNumber({ frame }: { frame: Frame }) {
  const n = usePrototypes((s) => stepOfFrame(s.list, frame.id)?.n);
  return n === undefined ? null : (
    <span className="pt-n pt-n-frame" data-testid="prototype-frame-number">
      {n}
    </span>
  );
}

function StepKind({ frame }: { frame: Frame }) {
  const ours = usePrototypes((s) => {
    const on = stepOfFrame(s.list, frame.id);
    return on ? !!on.step.screen : null;
  });
  return ours === null ? null : (
    <>
      <StepNumber frame={frame} />
      <StepTag ours={ours} />
    </>
  );
}

registerFrameChip({ id: "prototype", order: 0, kind: "state", Chip: StepKind });
