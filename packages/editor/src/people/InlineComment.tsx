/**
 * The new-comment box (E13 People, PP-5): comments are added from the object they are about. Select an element, a frame
 * or a drawn layer and use the selection bar's Comment (or the frame menu's): the box opens at that object's top-left
 * (`view.commentTarget`, see `commentTargetOf`), Enter or Post keeps the comment as a pin there, Esc or Cancel drops
 * it. The C toggle only shows or hides the pins (`view.showComments`); the box never opens by a click on the canvas.
 *
 * Not here yet: a pin on a bare canvas point, with no object under it (a note is anchored to an object).
 */
import { useContext, useEffect, useRef, useState } from "react";
import { OverlayContext } from "../overlay/selection.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { isTextField } from "../keys.js";
import { clampOffset, useDragHandle } from "./dragPop.js";
import { peopleApi } from "./api.js";
import { noteRouteOf, spotOfNote, useFrameLoop } from "./place.js";
import { mentionsIn } from "./mentions.js";
import { authorsOf, useThreads } from "./threads.js";
import { useYou } from "./useRole.js";

const WIDTH = 280;

export function InlineComment() {
  const view = useViewApi();
  const target = useView((s) => s.commentTarget);
  const overlay = useContext(OverlayContext);
  const frames = useDoc((s) => s.frames);
  const you = useYou();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const { off, handle } = useDragHandle();
  const came = useRef<HTMLElement | null>(null);

  useEffect(() => {
    off.current = { x: 0, y: 0 }; // a new pin, a fresh window
    setText("");
    setError(null);
    if (!target) return;
    const a = document.activeElement;
    came.current = a instanceof HTMLElement && a !== document.body && !box.current?.contains(a) ? a : null;
    field.current?.focus();
    // The press that picked the element still has its mousedown to come, which moves focus to the canvas: take it back after.
    const t = window.setTimeout(() => field.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [target, off]);

  // The box sits at the pin: the top-left of the element, following the camera and the page.
  useFrameLoop(() => {
    const el = box.current;
    const t = targetRef.current;
    if (!el || !t) return;
    const at = frames.find((x) => x.id === t.frameId);
    const route = at ? noteRouteOf(at) : undefined;
    const spot = spotOfNote(view, frames, { src: t.src, nth: t.nth ?? 0, ...(route ? { route } : {}) }, overlay?.getState().srcs, 0);
    el.hidden = !spot;
    if (!spot) return;
    const host = el.parentElement;
    const left = Math.max(8, Math.min(spot.x + 30, (host?.clientWidth ?? 1200) - WIDTH - 8));
    const top = Math.max(8, Math.min(spot.y - 24, (host?.clientHeight ?? 800) - el.offsetHeight - 8));
    const d = clampOffset({ x: left, y: top }, off.current, { w: WIDTH, h: el.offsetHeight }, { w: host?.clientWidth ?? 1200, h: host?.clientHeight ?? 800 });
    el.style.transform = `translate(${Math.round(left + d.x)}px, ${Math.round(top + d.y)}px)`;
  }, !!target);

  const leave = () => view.getState().openComment(null);
  // Cancel and Esc: the draft goes; focus goes back to where it came from.
  const cancel = () => {
    const back = came.current?.isConnected ? came.current : document.querySelector<HTMLElement>('[data-testid="composer-tool-comment"]');
    leave();
    back?.focus();
  };
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  const open = !!target;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (isTextField(e.target) && e.target !== field.current) return;
      e.preventDefault();
      e.stopPropagation();
      cancelRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!target) return null;
  const frame = frames.find((x) => x.id === target.frameId);
  const post = () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    peopleApi
      .addNote({
        src: target.src,
        text: text.trim(),
        author: you,
        mentions: mentionsIn(text, authorsOf(useThreads.getState().notes)),
        ...(target.nth ? { nth: target.nth } : {}),
        ...(target.isComponent || /^(frame|layer):/.test(target.src) ? { component: target.name } : {}),
        ...(frame && noteRouteOf(frame) ? { route: noteRouteOf(frame) } : {}),
      })
      .then(
        (next) => {
          useThreads.getState().set(next);
          const made = next.reduce((m, x) => (x.n > m.n ? x : m), next[0]!);
          leave();
          if (made) useThreads.getState().openThread(made.id);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : "Could not add the comment"),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div
      ref={box}
      className="ed-icom"
      role="dialog"
      aria-label={`Comment on ${target.name}`}
      data-testid="comment-inline"
      style={{ width: WIDTH }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="ed-icom-h" role="group" aria-label="Move comment window" {...handle()}>
        <span className="ed-icom-grip" aria-hidden="true" />
        <span className="ed-icom-on">{target.name}</span>
      </div>
      <textarea
        ref={field}
        className="ed-icom-field"
        aria-label={`Comment on ${target.name}`}
        placeholder="Add a comment"
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            post();
          }
        }}
      />
      {error && (
        <span className="ed-icom-err" role="alert">
          {error}
        </span>
      )}
      <div className="ed-icom-a">
        <button type="button" className="v-tb v-tb--sm" onClick={cancel} data-testid="comment-inline-cancel">
          Cancel
        </button>
        <button type="button" className="v-tb v-tb--sm v-tb--primary" disabled={!text.trim() || busy} onClick={post} data-testid="comment-inline-post">
          Post
        </button>
      </div>
    </div>
  );
}
