import { useEffect, useRef } from "react";
import type { Layer } from "@inspa/protocol";
import type { Pt } from "./draw.js";

/**
 * Edit a text layer or a note where it sits, with the caret in it from the first frame. Enter is a new line; ⌘Enter, Esc
 * or a click away keeps what was typed. An empty one is the caller's to remove (`onDone("")`).
 */
export function TextEdit({ layer, origin, onDone }: { layer: Extract<Layer, { kind: "text" | "note" }>; origin: Pt; onDone(text: string): void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (text: string) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <textarea
      ref={ref}
      className="ed-dc-edit"
      aria-label={layer.kind === "note" ? "Note text" : "Text"}
      defaultValue={layer.text}
      style={{ left: origin.x, top: origin.y, width: Math.max(layer.box.w, 120), height: Math.max(layer.box.h, 28) }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          finish(e.currentTarget.value);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
