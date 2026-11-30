/**
 * Other people's pointers on the canvas and the follow camera (master doc › E13 People, PP-2 and PP-4). Each pointer
 * is the kit's .k-cursor in the person's colour, eased by the kit's spring follower and written to the DOM outside
 * React, so it never teleports. Your own pointer goes out through `commands.pointer`, at most every 50 ms, in canvas
 * px. Following a person (an avatar's click) keeps the camera on their pointer, same zoom, on the camera spring; any
 * input of yours or Esc stops it.
 */
import { useEffect, useRef } from "react";
import { createFollower, type Follower } from "@inspa/kit/follow";
import { toCanvas } from "./camera.js";
import { personColor, type Person } from "./session.js";
import { useCommands, useSession, useSessionApi, useView, useViewApi } from "./stores.js";

const SEND_MS = 50;

export function PeerCursors() {
  const people = useSession((s) => s.people);
  const view = useViewApi();
  const session = useSessionApi();
  const { pointer } = useCommands();
  const following = useSession((s) => s.following);
  const els = useRef(new Map<string, HTMLElement>());
  const followers = useRef(new Map<string, Follower>());

  // Your pointer, in canvas px.
  useEffect(() => {
    const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    if (!canvas || !pointer) return;
    let last = 0;
    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - last < SEND_MS) return;
      last = now;
      const r = canvas.getBoundingClientRect();
      pointer(toCanvas(view.getState().camera, e.clientX - r.left, e.clientY - r.top));
    };
    const onLeave = () => pointer(null);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    return () => {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, [pointer, view]);

  // Their pointers: each target eased by the spring.
  useEffect(() => {
    for (const p of people) {
      const el = els.current.get(p.id);
      if (!el || !p.cursor) continue;
      let f = followers.current.get(p.id);
      if (!f) {
        f = createFollower({ from: p.cursor, onFrame: (v) => (el.style.transform = `translate(${v.x}px, ${v.y}px)`) });
        followers.current.set(p.id, f);
        f.jump(p.cursor);
      } else f.set(p.cursor);
    }
  }, [people]);
  useEffect(() => () => followers.current.forEach((f) => f.stop()), []);

  // Follow: the camera centres on their pointer; your own input or Esc ends it.
  useEffect(() => {
    if (!following) return;
    const who = people.find((p) => p.id === following);
    const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    if (!who?.cursor || !canvas) return;
    const cam = view.getState().camera;
    view.getState().setCamera({ ...cam, x: canvas.clientWidth / 2 - who.cursor.x * cam.zoom, y: canvas.clientHeight / 2 - who.cursor.y * cam.zoom });
  }, [following, people, view]);
  useEffect(() => {
    if (!following) return;
    const stop = () => session.getState().mirror({ following: null });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && stop();
    const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
    document.addEventListener("keydown", onKey);
    canvas?.addEventListener("wheel", stop, { passive: true });
    canvas?.addEventListener("pointerdown", stop);
    return () => {
      document.removeEventListener("keydown", onKey);
      canvas?.removeEventListener("wheel", stop);
      canvas?.removeEventListener("pointerdown", stop);
    };
  }, [following, session]);

  const zoom = useView((s) => s.camera.zoom);
  return (
    <>
      {people.map((p: Person, i) =>
        p.cursor ? (
          <div
            key={p.id}
            ref={(el) => {
              if (el) els.current.set(p.id, el);
              else els.current.delete(p.id);
            }}
            className="k-cursor"
            data-person={personColor(p, i)}
            data-testid="editor-peer-cursor"
            aria-hidden="true"
            style={{ position: "absolute", pointerEvents: "none", zIndex: 4, scale: String(1 / zoom), transformOrigin: "0 0" }}
          >
            <svg viewBox="0 0 16 16">
              <path d="M2 1l11 6-5 1.5L6 14z" />
            </svg>
            <span>{p.name}</span>
          </div>
        ) : null,
      )}
    </>
  );
}
