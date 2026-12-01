/**
 * The Comment tool (E13 People, PP-5; like a design tool's comment mode): with it on (C, or the composer's Comment
 * button) the canvas takes the pointer as a comment cursor, the element under it is outlined with its name as the Select
 * tool does, and a click on an element drops a pin anchored to exactly that element (its source and which of the elements
 * written there it is) with a small box right at the pin: Enter or Post keeps it, Esc or Cancel drops it. After a post
 * the tool is left (⇧ held at the Post keeps it on). The pins' threads open from the pin, as before; the Comments panel
 * is the list.
 *
 * Not here yet: a pin on a bare canvas point, with no element under it (a note is anchored to a source location).
 */
import { useContext, useEffect, useRef, useState } from "react";
import { OverlayContext, type ElementRef } from "../overlay/selection.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { isTextField } from "../keys.js";
import { cancelComment, clampOffset, useDragHandle } from "./dragPop.js";
import { peopleApi } from "./api.js";
import { frameOfNote, noteSpot, useFrameLoop } from "./place.js";
import { mentionsIn } from "./mentions.js";
import { authorsOf, useThreads } from "./threads.js";
import { useYou } from "./useRole.js";

const WIDTH = 280;

export function InlineComment() {
  const view = useViewApi();
  const on = useView((s) => s.commenting);
  const overlay = useContext(OverlayContext);
  const frames = useDoc((s) => s.frames);
  const you = useYou();
  const [target, setTarget] = useState<ElementRef | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const { off, handle } = useDragHandle();
  const came = useRef<HTMLElement | null>(null);

  // The comment cursor: the canvas shows it while the tool is on.
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    if (!el) return;
    if (on) el.dataset.commenting = "";
    else delete el.dataset.commenting;
    return () => void delete el.dataset.commenting;
  }, [on]);

  // A click on an element selects it (the overlay does that, with its hover outline and name); in this mode that is the pin.
  useEffect(() => {
    if (!on || !overlay) {
      setTarget(null);
      return;
    }
    overlay.getState().setSelection([]);
    return overlay.subscribe((s, p) => {
      if (s.selection === p.selection && s.selection[0]) return;
      const el = s.selection[0];
      if (el) {
        setTarget(el);
        setText("");
        setError(null);
      }
    });
  }, [on, overlay]);
  useEffect(() => {
    off.current = { x: 0, y: 0 }; // a new pin, a fresh window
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
    const f = frames.find((x) => x.id === t.frameId) ?? frameOfNote(frames, {});
    const spot = f ? noteSpot(view, f, t.src, overlay?.getState().srcs[f.id], 0, t.nth) : null;
    el.hidden = !spot;
    if (!spot) return;
    const host = el.parentElement;
    const left = Math.max(8, Math.min(spot.x + 30, (host?.clientWidth ?? 1200) - WIDTH - 8));
    const top = Math.max(8, Math.min(spot.y - 24, (host?.clientHeight ?? 800) - el.offsetHeight - 8));
    const d = clampOffset({ x: left, y: top }, off.current, { w: WIDTH, h: el.offsetHeight }, { w: host?.clientWidth ?? 1200, h: host?.clientHeight ?? 800 });
    el.style.transform = `translate(${Math.round(left + d.x)}px, ${Math.round(top + d.y)}px)`;
  }, on && !!target);

  const leave = () => {
    setTarget(null);
    setText("");
    view.getState().setCommenting(false);
    overlay?.getState().setSelection([]);
  };
  // Cancel and Esc: the draft and the pin go and the tool is left (⇧ keeps it); focus goes back to where it came from.
  const cancel = (keepTool: boolean) => {
    const next = cancelComment({ target: targetRef.current, text, commenting: on }, keepTool);
    const back = came.current?.isConnected ? came.current : document.querySelector<HTMLElement>('[data-testid="composer-tool-comment"]');
    setTarget(next.target);
    setText(next.text);
    setError(null);
    overlay?.getState().setSelection([]);
    view.getState().setCommenting(next.commenting);
    back?.focus();
  };
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (isTextField(e.target) && e.target !== field.current) return;
      e.preventDefault();
      e.stopPropagation();
      cancelRef.current(e.shiftKey);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [on]);

  if (!on || !target) return null;
  const frame = frames.find((x) => x.id === target.frameId);
  const post = (keep: boolean) => {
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
        ...(target.isComponent ? { component: target.name } : {}),
        ...(frame?.route ? { route: frame.route } : {}),
      })
      .then(
        (next) => {
          useThreads.getState().set(next);
          const made = next.reduce((m, x) => (x.n > m.n ? x : m), next[0]!);
          if (keep) {
            setTarget(null);
            setText("");
            overlay?.getState().setSelection([]);
          } else leave();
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
            post(false);
          }
        }}
      />
      {error && (
        <span className="ed-icom-err" role="alert">
          {error}
        </span>
      )}
      <div className="ed-icom-a">
        <button type="button" className="v-tb v-tb--sm" onClick={(e) => cancel(e.shiftKey)} data-testid="comment-inline-cancel">
          Cancel
        </button>
        <button
          type="button"
          className="v-tb v-tb--sm v-tb--primary"
          disabled={!text.trim() || busy}
          onClick={(e) => post(e.shiftKey)}
          data-testid="comment-inline-post"
        >
          Post
        </button>
      </div>
    </div>
  );
}
