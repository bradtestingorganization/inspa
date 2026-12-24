import { useEffect, useRef, useState } from "react";
import type { Layer } from "@inspa/protocol";
import type { Pt } from "./draw.js";
import { NOTE_FILL, noteLook, textLook } from "./SceneView.js";

/**
 * Type a text layer or a note where it sits, looking as it will when done and growing with the words. Enter is a new
 * line; ⌘Enter, Esc or a click away keeps what was typed, with the size it took. Empty words are the caller's to remove.
 */
export function TextEdit({
  layer,
  origin,
  onDone,
}: {
  layer: Extract<Layer, { kind: "text" | "note" }>;
  origin: Pt;
  onDone(text: string, size: { w: number; h: number }): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const [text, setText] = useState(layer.text);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.select();
  }, []);
  const finish = () => {
    const el = box.current;
    if (done.current || !el) return;
    done.current = true;
    onDone(ref.current?.value ?? text, { w: Math.ceil(el.offsetWidth), h: Math.ceil(el.offsetHeight) });
  };
  const note = layer.kind === "note";
  const hugs = !note && layer.sizing?.w === "hug";
  const { rotation, w, h } = layer.box;
  return (
    <div
      ref={box}
      className="ed-dc-edit"
      data-kind={layer.kind}
      style={{
        ...(note ? { ...noteLook(layer), background: NOTE_FILL[layer.color ?? "yellow"] } : textLook(layer)),
        left: origin.x,
        top: origin.y,
        width: hugs ? "max-content" : w,
        ...(note ? { minHeight: h } : {}),
        ...(rotation ? { transform: `rotate(${rotation}deg)` } : {}),
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* The words again, unseen: they give the field its size. */}
      <span aria-hidden="true">{`${text}\u200b`}</span>
      <textarea
        ref={ref}
        rows={1}
        aria-label={note ? "Note text" : "Text"}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            finish();
          }
        }}
        onBlur={finish}
      />
    </div>
  );
}
